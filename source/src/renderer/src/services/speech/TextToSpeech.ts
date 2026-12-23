/**
 * Text-to-speech service (v0.4 streaming architecture).
 *
 * Owns: the TTS worker lifecycle (ONE Kokoro instance per window), streaming
 * speech sessions, bounded text feeding (backpressure), the playback queue
 * (gapless WebAudio scheduling), speech state signals, error handling and
 * cleanup. A session = one assistant response: text is fed as it arrives and
 * audio starts playing as soon as the first chunk is ready — the old
 * "generate the whole WAV, then play" flow is gone.
 */
import type { TtsDevice, TtsWorkerInbound, TtsWorkerOutbound } from '../../workers/ttsProtocol'
import { AudioQueue } from './AudioQueue'
import type { QueueAudioContext } from './AudioQueue'
import { logPerf } from './perfDebug'
import type { SpeechPerfSummary } from './perfDebug'

export interface TtsProgress {
  file: string
  loaded: number
  total: number
  percent: number
}

type TtsState = 'idle' | 'loading' | 'ready' | 'error'

export interface TtsEvents {
  onState?: (state: TtsState, error?: string) => void
  onProgress?: (overallPercent: number) => void
  /** Legacy single play/stop signal (kept for existing screens). */
  onSpeakingChange?: (speaking: boolean) => void
  /** Independent streaming signals (v0.4): generation and playback. */
  onSpeechSignals?: (generating: boolean, playing: boolean) => void
  onPerf?: (summary: SpeechPerfSummary) => void
  /** Per-session failure; the full assistant text stays visible. */
  onSessionError?: (requestId: string, message: string) => void
}

/** Backpressure gate: at most this many unplayed audio chunks ahead. */
const MAX_QUEUED_CHUNKS = 4

interface RendererSession {
  requestId: string
  startedAt: number
  /** Text held back while the audio queue is full (never dropped). */
  bufferedText: string
  sentAny: boolean
  sentFinish: boolean
  finishRequested: boolean
  streamFinished: boolean
  cancelled: boolean
  chunksQueued: number
  firstSentenceMs: number | null
  firstChunkMs: number | null
  firstPlayMs: number | null
  firstPlayAt: number | null
  genMsTotal: number
  audioMsTotal: number
  gapSumMs: number
  gapMaxMs: number
  gapCount: number
  lastChunkAt: number | null
  lastAudioMs: number
  done: Promise<void>
  resolveDone: () => void
}

export class TextToSpeech {
  state: TtsState = 'idle'
  voices: string[] = []
  device: TtsDevice | null = null

  private worker: Worker | null = null
  private files = new Map<string, TtsProgress>()
  private listeners: TtsEvents[] = []
  private loadWaiter: Promise<string[]> | null = null

  private sessions = new Map<string, RendererSession>()
  private queue = new AudioQueue()
  private generating = false
  private playing = false
  private pendingGenerate = new Map<string, (wav: ArrayBuffer | Error) => void>()
  /** Text that arrived before startStream finished (race-free feeding). */
  private pendingIntro = new Map<string, string>()

  constructor(audioContextFactory?: () => QueueAudioContext | null) {
    this.queue = new AudioQueue(audioContextFactory)
    this.queue.configure({
      onPlaybackStart: (requestId) => {
        const session = this.sessions.get(requestId)
        if (session && session.firstPlayMs === null) {
          session.firstPlayMs = Date.now() - session.startedAt
          session.firstPlayAt = Date.now()
        }
        this.setPlaying(true)
      },
      onChunkPlayed: (requestId) => {
        const session = this.sessions.get(requestId)
        if (session) {
          session.chunksQueued = Math.max(0, session.chunksQueued - 1)
          // Release backpressure and check completion now that headroom opened.
          this.pump(requestId)
          this.maybeComplete(requestId)
        }
      },
      onDrained: (requestId) => {
        this.maybeComplete(requestId)
      }
    })
  }

  /** Register event handlers; returns an unsubscribe function. */
  configure(events: TtsEvents): () => void {
    this.listeners.push(events)
    return () => {
      this.listeners = this.listeners.filter((l) => l !== events)
    }
  }

  private emit<K extends keyof TtsEvents>(
    key: K,
    ...args: Parameters<NonNullable<TtsEvents[K]>>
  ): void {
    for (const l of this.listeners) {
      const fn = l[key] as ((...a: unknown[]) => void) | undefined
      fn?.(...(args as unknown[]))
    }
  }

  private setSignals(): void {
    const generating = this.generating
    const playing = this.playing
    this.emit('onSpeechSignals', generating, playing)
    this.emit('onSpeakingChange', playing)
  }

  private setGenerating(value: boolean): void {
    if (this.generating !== value) {
      this.generating = value
      this.setSignals()
    }
  }

  private setPlaying(value: boolean): void {
    if (this.playing !== value) {
      this.playing = value
      this.setSignals()
    }
  }

  // ------------------------------------------------------------------ worker

  private ensureWorker(): Worker {
    if (this.worker) return this.worker
    const worker = new Worker(new URL('../../workers/tts.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent) => this.handleMessage(e.data as TtsWorkerOutbound)
    worker.onerror = (err) => {
      this.state = 'error'
      this.loadWaiter = null
      this.cancelAll('worker-crashed')
      this.emit('onState', 'error', err.message || 'TTS worker crashed')
    }
    this.worker = worker
    return worker
  }

  private send(msg: TtsWorkerInbound): void {
    this.ensureWorker().postMessage(msg)
  }

  private handleMessage(msg: TtsWorkerOutbound): void {
    switch (msg.type) {
      case 'load-progress': {
        if (msg.total > 0) {
          this.files.set(msg.file, {
            file: msg.file,
            loaded: msg.loaded,
            total: msg.total,
            percent: Math.round((msg.loaded / msg.total) * 100)
          })
          let allLoaded = 0
          let allTotal = 0
          for (const f of this.files.values()) {
            allLoaded += f.loaded
            allTotal += f.total
          }
          this.emit('onProgress', allTotal > 0 ? Math.round((allLoaded / allTotal) * 100) : 0)
        }
        break
      }
      case 'ready': {
        this.state = 'ready'
        this.voices = msg.voices
        this.device = msg.device
        this.loadWaiter = null
        this.emit('onState', 'ready')
        break
      }
      case 'error': {
        if (msg.requestId) {
          const session = this.sessions.get(msg.requestId)
          if (session && !session.cancelled) {
            this.completeSession(msg.requestId)
            this.emit('onSessionError', msg.requestId, msg.message)
            this.emit('onState', 'error', msg.message)
          }
        } else {
          this.state = 'error'
          this.loadWaiter = null
          this.emit('onState', 'error', msg.message)
        }
        break
      }
      case 'audio-chunk': {
        this.handleChunk(msg.requestId, msg.seq, msg.samples, msg.sampleRate, msg.genMs)
        break
      }
      case 'stream-finished': {
        const session = this.sessions.get(msg.requestId)
        if (session) {
          session.streamFinished = true
          this.maybeComplete(msg.requestId)
        }
        break
      }
      case 'audio': {
        // Legacy single-shot result (smoke screen).
        const resolve = msg.requestId ? this.pendingGenerate.get(msg.requestId) : undefined
        if (msg.requestId) this.pendingGenerate.delete(msg.requestId)
        resolve?.(msg.wav)
        break
      }
    }
  }

  private handleChunk(
    requestId: string,
    seq: number,
    samples: Float32Array,
    sampleRate: number,
    genMs: number
  ): void {
    const session = this.sessions.get(requestId)
    if (!session || session.cancelled) return // stale result — dropped, never played
    const now = Date.now()
    const audioMs = (samples.length / sampleRate) * 1000
    if (session.firstChunkMs === null) session.firstChunkMs = now - session.startedAt
    session.chunksQueued += 1
    session.genMsTotal += genMs
    session.audioMsTotal += audioMs
    if (session.lastChunkAt !== null) {
      const gap = Math.max(0, now - session.lastChunkAt - session.lastAudioMs)
      session.gapSumMs += gap
      session.gapMaxMs = Math.max(session.gapMaxMs, gap)
      session.gapCount += 1
    }
    session.lastChunkAt = now
    session.lastAudioMs = audioMs
    const accepted = this.queue.enqueue({ requestId, seq, samples, sampleRate })
    if (!accepted) session.chunksQueued -= 1
    this.pump(requestId)
  }

  // ------------------------------------------------------------------- load

  /** Preload the model (user-initiated). Safe to call concurrently. */
  async load(): Promise<string[]> {
    if (this.state === 'ready') return this.voices
    if (this.loadWaiter) return this.loadWaiter
    this.state = 'loading'
    this.emit('onState', 'loading')
    this.files.clear()
    const worker = this.ensureWorker()
    this.loadWaiter = new Promise<string[]>((resolve, reject) => {
      const timer = window.setInterval(() => {
        if (this.state === 'ready') {
          window.clearInterval(timer)
          resolve(this.voices)
        } else if (this.state === 'error') {
          window.clearInterval(timer)
          reject(new Error('TTS failed to load'))
        }
      }, 150)
      // Safety timeout: never hang forever.
      window.setTimeout(() => {
        if (this.state === 'loading') {
          window.clearInterval(timer)
          this.state = 'error'
          this.loadWaiter = null
          this.emit('onState', 'error', 'TTS load timed out')
          reject(new Error('TTS load timed out'))
        }
      }, 300_000)
    })
    worker.postMessage({ type: 'load' })
    return this.loadWaiter
  }

  /** Ensure the engine is loaded before streaming (cached loads are fast). */
  async ensureLoaded(): Promise<void> {
    if (this.state === 'ready') return
    await this.load()
  }

  isModelReady(): boolean {
    return this.state === 'ready'
  }

  // -------------------------------------------------------------- streaming

  /**
   * Start a speech session for one assistant response. Cancels any previous
   * session first (a new response always wins). Idempotent per requestId.
   * Resolves once the session is registered — NOT when speech finishes
   * (never blocks the text path).
   */
  async startStream(requestId: string, voice: string, speed: number): Promise<void> {
    if (this.isStreaming(requestId)) return
    this.cancelAll('new-response')
    await this.ensureLoaded()
    if (this.state !== 'ready') throw new Error('Voice engine is not ready')
    if (this.isStreaming(requestId)) return // raced with a concurrent start
    let resolveDone = (): void => undefined
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve
    })
    const session: RendererSession = {
      requestId,
      startedAt: Date.now(),
      bufferedText: this.pendingIntro.get(requestId) ?? '',
      sentAny: false,
      sentFinish: false,
      finishRequested: false,
      streamFinished: false,
      cancelled: false,
      chunksQueued: 0,
      firstSentenceMs: null,
      firstChunkMs: null,
      firstPlayMs: null,
      firstPlayAt: null,
      genMsTotal: 0,
      audioMsTotal: 0,
      gapSumMs: 0,
      gapMaxMs: 0,
      gapCount: 0,
      lastChunkAt: null,
      lastAudioMs: 0,
      done,
      resolveDone
    }
    this.sessions.set(requestId, session)
    this.pendingIntro.delete(requestId)
    this.queue.begin(requestId)
    this.send({ type: 'start-stream', requestId, voice, speed })
    this.setGenerating(true)
  }

  /** Whether a live streaming session exists for this response id. */
  isStreaming(requestId: string): boolean {
    return this.sessions.has(requestId)
  }

  /**
   * Feed an incoming text chunk. Non-blocking and order-preserving: text is
   * buffered when the audio queue is full (backpressure) — nothing is ever
   * dropped or spoken out of order.
   */
  pushText(requestId: string, text: string): void {
    const session = this.sessions.get(requestId)
    if (!session || session.cancelled) {
      if (!session) {
        // Text arrived before startStream completed — keep it, never drop it.
        this.pendingIntro.set(requestId, (this.pendingIntro.get(requestId) ?? '') + text)
      }
      return
    }
    session.bufferedText += text
    this.pump(requestId)
  }

  /** Flush the remaining text and let the worker end the stream. */
  finishStream(requestId: string): void {
    const session = this.sessions.get(requestId)
    if (!session || session.cancelled) return
    session.finishRequested = true
    this.pump(requestId)
  }

  /** Promise that resolves when the session fully finished (or was cancelled). */
  sessionDone(requestId: string): Promise<void> {
    return this.sessions.get(requestId)?.done ?? Promise.resolve()
  }

  /** Bounded feed: send buffered text only while the queue has headroom. */
  private pump(requestId: string): void {
    const session = this.sessions.get(requestId)
    if (!session || session.cancelled) return
    const headroom = session.chunksQueued < MAX_QUEUED_CHUNKS
    if (session.bufferedText.length > 0 && headroom) {
      this.send({ type: 'push-text', requestId, text: session.bufferedText })
      if (session.firstSentenceMs === null) {
        session.firstSentenceMs = Date.now() - session.startedAt
      }
      session.sentAny = true
      session.bufferedText = ''
    }
    if (session.finishRequested && !session.sentFinish && session.bufferedText.length === 0 && headroom) {
      session.sentFinish = true
      this.send({ type: 'finish-stream', requestId })
    }
    this.maybeComplete(requestId)
  }

  private maybeComplete(requestId: string): void {
    const session = this.sessions.get(requestId)
    if (!session || session.cancelled) return
    const audioIdle = session.chunksQueued === 0 && this.queue.pendingCount() === 0
    const textDone = session.streamFinished || (!session.sentAny && session.finishRequested)
    if (textDone && audioIdle) this.completeSession(requestId)
  }

  private completeSession(requestId: string): void {
    const session = this.sessions.get(requestId)
    if (!session) return
    this.sessions.delete(requestId)
    const summary: SpeechPerfSummary = {
      requestId,
      firstSentenceMs: session.firstSentenceMs,
      firstChunkMs: session.firstChunkMs,
      firstPlayMs: session.firstPlayMs,
      chunks: session.gapCount + (session.lastChunkAt !== null ? 1 : 0),
      totalGenMs: session.genMsTotal,
      totalAudioMs: session.audioMsTotal,
      rtf: session.audioMsTotal > 0 ? session.genMsTotal / session.audioMsTotal : null,
      avgGapMs: session.gapCount > 0 ? session.gapSumMs / session.gapCount : null,
      maxGapMs: session.gapCount > 0 ? session.gapMaxMs : null,
      totalPlaybackMs: session.firstPlayAt !== null ? Date.now() - session.firstPlayAt : null
    }
    logPerf(summary)
    this.emit('onPerf', summary)
    if (this.sessions.size === 0) {
      this.setPlaying(false)
      this.setGenerating(false)
    }
    session.resolveDone()
  }

  /**
   * Cancel every active session: stops audio immediately, clears pending
   * playback buffers and buffered text, and tells the worker to stop
   * generating. Stale chunks that finish after this call are dropped by
   * requestId (both here and in the queue).
   */
  cancelAll(_reason = 'cancel'): void {
    const hadSessions = this.sessions.size > 0
    for (const [id, session] of this.sessions) {
      session.cancelled = true
      if (!session.sentFinish) this.send({ type: 'cancel-stream', requestId: id })
      session.resolveDone()
    }
    this.sessions.clear()
    for (const id of [...this.pendingIntro.keys()]) this.pendingIntro.delete(id)
    this.queue.stopAll()
    if (hadSessions) {
      this.setPlaying(false)
      this.setGenerating(false)
    }
  }

  /** Legacy name kept for existing call sites (chat stop / pause). */
  stopPlayback(): void {
    this.cancelAll('stop-playback')
  }

  // ------------------------------------------------------------ convenience

  /** One-shot speak for Test Voice: streams and waits for playback to end. */
  async speakOnce(text: string, voice: string, speed: number, requestId: string): Promise<void> {
    await this.startStream(requestId, voice, speed)
    this.pushText(requestId, text)
    this.finishStream(requestId)
    return this.sessionDone(requestId)
  }

  /** Generate speech WITHOUT playing it (returns WAV bytes; smoke screen). */
  async generateWav(text: string, voice: string, speed: number, requestId: string): Promise<ArrayBuffer> {
    const worker = this.ensureWorker()
    return new Promise<ArrayBuffer>((resolve, reject) => {
      this.pendingGenerate.set(requestId, (result) => {
        if (result instanceof Error) reject(result)
        else resolve(result)
      })
      worker.postMessage({ type: 'generate', requestId, text, voice, speed })
    })
  }

  dispose(): void {
    this.cancelAll('dispose')
    this.send({ type: 'dispose' })
    this.worker?.terminate()
    this.worker = null
    this.state = 'idle'
  }
}
