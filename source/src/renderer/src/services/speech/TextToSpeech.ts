/**
 * Text-to-speech service (v0.5).
 *
 * Owns: the TTS worker lifecycle (ONE Kokoro instance per window), streaming
 * speech sessions, bounded text feeding (backpressure), the playback queue
 * (gapless WebAudio scheduling), speech state signals, error handling and
 * cleanup.
 *
 * v0.5 hardening:
 * - Request lifecycle records: text and finish requests that arrive BEFORE
 *   the session exists (model loading, RAM gate) are stored per request and
 *   consumed at startup — a finish event can never be lost, no chunk is
 *   dropped or duplicated.
 * - Single-flight startup: concurrent startStream calls for the same request
 *   share one initialization promise; a newer request supersedes the older.
 * - Audio-unlock passthrough: prepareAudioFromGesture() is called from user
 *   gestures BEFORE responses begin (Chromium autoplay policy).
 * - AudioQueue errors surface as session errors; silent/invalid PCM is
 *   diagnosed. "Speaking" only ever reflects actual scheduled playback.
 * - Manual Read Aloud: readAloud(messageId, …) replaces the current speech,
 *   with real pause/resume (AudioContext suspend) and per-message state.
 */
import type { TtsDevice, TtsWorkerInbound, TtsWorkerOutbound } from '../../workers/ttsProtocol'
import { AudioQueue } from './AudioQueue'
import type { QueueAudioContext, AudioQueueErrorReason } from './AudioQueue'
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
  /** Independent streaming signals: audio generating vs actually playing. */
  onSpeechSignals?: (generating: boolean, playing: boolean) => void
  onPausedChange?: (paused: boolean) => void
  /** The message currently being spoken (manual or automatic), or null. */
  onActiveMessage?: (messageId: string | null) => void
  onPerf?: (summary: SpeechPerfSummary) => void
  /** Per-session failure; the full assistant text stays visible. */
  onSessionError?: (requestId: string, message: string) => void
  /** Audio pipeline problems (unlock, silent PCM, overflow). */
  onAudioIssue?: (requestId: string, reason: AudioQueueErrorReason | 'load', message: string) => void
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
  manual: boolean
  done: Promise<void>
  resolveDone: () => void
}

/**
 * Lifecycle record for a request whose session has not started yet (model
 * loading / RAM gate in flight). Text and finish requests are preserved in
 * arrival order and consumed when the session starts.
 */
interface PendingRequest {
  requestId: string
  bufferedText: string
  finishRequested: boolean
  cancelled: boolean
  startPromise: Promise<void> | null
}

export class TextToSpeech {
  state: TtsState = 'idle'
  voices: string[] = []
  device: TtsDevice | null = null

  private worker: Worker | null = null
  private files = new Map<string, TtsProgress>()
  private listeners: TtsEvents[] = []
  private loadWaiter: Promise<string[]> | null = null
  /** Last FATAL worker/load error message — load() rejects with it verbatim. */
  private lastLoadError: string | null = null

  private sessions = new Map<string, RendererSession>()
  private pendingRequests = new Map<string, PendingRequest>()
  private queue: AudioQueue
  private generating = false
  private playing = false
  private paused = false
  private activeMessageId: string | null = null
  private pendingGenerate = new Map<string, (wav: ArrayBuffer | Error) => void>()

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
      },
      onPausedChange: (paused) => {
        this.paused = paused
        this.emit('onPausedChange', paused)
      },
      onAudioError: (requestId, reason, message) => {
        this.emit('onAudioIssue', requestId, reason, message)
        if (reason === 'queue-overflow' || reason === 'pcm-silent') {
          // The playback session is broken — fail it clearly instead of
          // leaving a stuck "generating" state.
          if (this.sessions.has(requestId)) {
            this.completeSession(requestId)
            this.emit('onSessionError', requestId, message)
          }
        }
      },
      onPcmIssue: (requestId, reason) => {
        // Silent PCM is surfaced via onAudioError('pcm-silent') — don't double-emit.
        if (reason === 'silent') return
        this.emit('onAudioIssue', requestId, 'pcm-invalid', `PCM issue: ${reason}`)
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

  private emit<K extends keyof TtsEvents>(key: K, ...args: Parameters<NonNullable<TtsEvents[K]>>): void {
    for (const l of this.listeners) {
      const fn = l[key] as ((...a: unknown[]) => void) | undefined
      fn?.(...(args as unknown[]))
    }
  }

  private setSignals(): void {
    this.emit('onSpeechSignals', this.generating, this.playing)
    this.emit('onSpeakingChange', this.playing)
    this.emit('onActiveMessage', this.activeMessageId)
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

  private setActiveMessage(id: string | null): void {
    if (this.activeMessageId !== id) {
      this.activeMessageId = id
      this.setSignals()
    }
  }

  // ------------------------------------------------------------------ worker

  private ensureWorker(): Worker {
    if (this.worker) return this.worker
    const worker = new Worker(new URL('../../workers/tts.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent) => this.handleMessage(e.data as TtsWorkerOutbound)
    worker.onerror = (err) => {
      // v0.5.1: keep the REAL error for load() to reject with, and reset the
      // worker so a retry starts from a clean instance.
      this.lastLoadError = err.message || 'TTS worker crashed'
      this.state = 'error'
      this.loadWaiter = null
      this.cancelAll('worker-crashed')
      this.terminateWorker()
      this.emit('onState', 'error', this.lastLoadError)
    }
    this.worker = worker
    return worker
  }

  /** Tear down the worker so the next load attempt starts fresh. */
  private terminateWorker(): void {
    try {
      this.worker?.terminate()
    } catch {
      /* already gone */
    }
    this.worker = null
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
          // Fatal load error from the worker — keep the ORIGINAL message.
          this.lastLoadError = msg.message ?? 'Unknown TTS load failure'
          this.state = 'error'
          this.loadWaiter = null
          this.terminateWorker() // retry starts a clean worker
          this.emit('onState', 'error', this.lastLoadError)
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
    if (!accepted) session.chunksQueued -= 1 // rejected with a diagnostic (invalid PCM)
    this.pump(requestId)
  }

  // ------------------------------------------------------------------- load

  /** Preload the model (user-initiated). Safe to call concurrently. Retry resets state. */
  async load(): Promise<string[]> {
    if (this.state === 'ready') return this.voices
    if (this.loadWaiter) return this.loadWaiter
    this.lastLoadError = null // fresh attempt — a previous failure must not leak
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
          // v0.5.1: reject with the ORIGINAL worker error, not a generic one.
          window.clearInterval(timer)
          const message = this.lastLoadError ?? 'TTS failed to load'
          this.loadWaiter = null
          reject(new Error(message))
        }
      }, 150)
      // Safety timeout: never hang forever.
      window.setTimeout(() => {
        if (this.state === 'loading') {
          window.clearInterval(timer)
          this.state = 'error'
          this.lastLoadError = 'TTS load timed out (the voice model download did not complete)'
          this.loadWaiter = null
          this.terminateWorker()
          this.emit('onState', 'error', this.lastLoadError)
          reject(new Error(this.lastLoadError))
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

  // ------------------------------------------------------- audio unlock

  /**
   * USER-GESTURE AUDIO UNLOCK — call from real interaction handlers (Send,
   * mic Stop, Test Voice, Read Aloud) BEFORE the async response begins.
   * Returns whether playback can actually start.
   */
  async prepareAudioFromGesture(): Promise<boolean> {
    return this.queue.prepareAudioFromGesture()
  }

  // -------------------------------------------------------------- streaming

  /**
   * Start a speech session for one assistant response. Idempotent per
   * requestId (single-flight: concurrent calls share one startup promise).
   * Any pending text/finish recorded before startup is consumed here.
   */
  async startStream(requestId: string, voice: string, speed: number): Promise<void> {
    const existing = this.sessions.get(requestId)
    if (existing) return
    const inFlight = this.pendingRequests.get(requestId)
    if (inFlight?.startPromise) return inFlight.startPromise

    const record: PendingRequest = inFlight ?? {
      requestId,
      bufferedText: '',
      finishRequested: false,
      cancelled: false,
      startPromise: null
    }
    const promise = this.doStartStream(record, voice, speed)
    record.startPromise = promise
    this.pendingRequests.set(requestId, record)
    try {
      await promise
    } finally {
      const current = this.pendingRequests.get(requestId)
      if (current && current.startPromise === promise) {
        current.startPromise = null
        if (this.sessions.has(requestId)) this.pendingRequests.delete(requestId)
      }
    }
  }

  private async doStartStream(record: PendingRequest, voice: string, speed: number): Promise<void> {
    this.cancelAll('new-response', { keepRecordFor: record.requestId })
    await this.ensureLoaded()
    if (this.state !== 'ready') throw new Error('Voice engine is not ready')
    if (record.cancelled || this.sessions.has(record.requestId)) return // superseded meanwhile
    let resolveDone = (): void => undefined
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve
    })
    const session: RendererSession = {
      requestId: record.requestId,
      startedAt: Date.now(),
      bufferedText: record.bufferedText,
      sentAny: false,
      sentFinish: false,
      finishRequested: record.finishRequested,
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
      manual: false,
      done,
      resolveDone
    }
    this.sessions.set(record.requestId, session)
    this.queue.begin(record.requestId)
    this.send({ type: 'start-stream', requestId: record.requestId, voice, speed })
    this.setActiveMessage(record.requestId)
    this.setGenerating(true)
    // Text/finish that arrived while loading is processed now, in order.
    if (session.bufferedText.length > 0) this.pump(record.requestId)
    if (session.finishRequested) this.finishStream(record.requestId)
  }

  /** Whether a live streaming session exists for this response id. */
  isStreaming(requestId: string): boolean {
    return this.sessions.has(requestId)
  }

  /**
   * Feed an incoming text chunk. Non-blocking and order-preserving: text is
   * buffered (here before startup, in the session afterwards) when the audio
   * queue is full — nothing is ever dropped or spoken out of order.
   */
  pushText(requestId: string, text: string): void {
    const session = this.sessions.get(requestId)
    if (!session) {
      // Text arrived before startStream completed — keep it in order.
      const record = this.getOrCreateRecord(requestId)
      record.bufferedText += text
      return
    }
    if (session.cancelled) return
    session.bufferedText += text
    this.pump(requestId)
  }

  private getOrCreateRecord(requestId: string): PendingRequest {
    let record = this.pendingRequests.get(requestId)
    if (!record) {
      record = { requestId, bufferedText: '', finishRequested: false, cancelled: false, startPromise: null }
      this.pendingRequests.set(requestId, record)
    }
    return record
  }

  /** Flush the remaining text and let the worker end the stream. */
  finishStream(requestId: string): void {
    const session = this.sessions.get(requestId)
    if (!session) {
      // Finish BEFORE startup: preserve it — the session finishes as soon as
      // it starts (final partial sentence is flushed by the worker).
      const record = this.getOrCreateRecord(requestId)
      record.finishRequested = true
      return
    }
    if (session.cancelled) return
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
      this.setActiveMessage(null)
    }
    session.resolveDone()
  }

  /**
   * Cancel every active session: stops audio immediately, clears pending
   * playback buffers and buffered text, and tells the worker to stop
   * generating. Stale chunks that finish after this call are dropped by
   * requestId (both here and in the queue).
   */
  cancelAll(_reason = 'cancel', opts?: { keepRecordFor?: string }): void {
    const hadSessions = this.sessions.size > 0
    for (const [id, session] of this.sessions) {
      session.cancelled = true
      if (!session.sentFinish) this.send({ type: 'cancel-stream', requestId: id })
      session.resolveDone()
    }
    this.sessions.clear()
    for (const [id, record] of [...this.pendingRequests]) {
      if (id !== opts?.keepRecordFor) {
        record.cancelled = true
        this.pendingRequests.delete(id)
      }
    }
    this.queue.stopAll()
    if (hadSessions) {
      this.setPlaying(false)
      this.setGenerating(false)
      this.setActiveMessage(null)
    }
  }

  /** Legacy name kept for existing call sites (chat stop / pause). */
  stopPlayback(): void {
    this.cancelAll('stop-playback')
  }

  // ---------------------------------------------------------- read aloud

  /**
   * Manual Read Aloud for a COMPLETED assistant message. Replaces whatever
   * is currently spoken (automatic or another manual session) and plays the
   * selected message from the beginning, using the shared engine.
   */
  async readAloud(messageId: string, text: string, voice: string, speed: number): Promise<void> {
    if (text.trim().length === 0) return
    // Always restart from the beginning — including replays of the message
    // that is currently being spoken automatically.
    this.cancelAll('read-aloud')
    await this.startStream(messageId, voice, speed)
    const session = this.sessions.get(messageId)
    if (session) session.manual = true
    this.pushText(messageId, text)
    this.finishStream(messageId)
    return this.sessionDone(messageId)
  }

  /** Actual pause via AudioContext suspend — queue position is preserved. */
  async pausePlayback(): Promise<boolean> {
    return this.queue.pausePlayback()
  }

  /** Resume after pause. */
  async resumePlayback(): Promise<boolean> {
    return this.queue.resumePlayback()
  }

  isPaused(): boolean {
    return this.paused
  }

  /** The message currently being spoken (manual or automatic). */
  get speakingMessageId(): string | null {
    return this.activeMessageId
  }

  isMessagePlaying(messageId: string): boolean {
    return this.activeMessageId === messageId && this.playing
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

  /** Observable diagnostics for Test Voice and dev tools (magnitudes only). */
  diagnostics(): {
    modelState: TtsState
    device: TtsDevice | null
    generating: boolean
    playing: boolean
    paused: boolean
    activeMessageId: string | null
    audio: ReturnType<AudioQueue['diagnostics']>
  } {
    return {
      modelState: this.state,
      device: this.device,
      generating: this.generating,
      playing: this.playing,
      paused: this.paused,
      activeMessageId: this.activeMessageId,
      audio: this.queue.diagnostics()
    }
  }

  dispose(): void {
    this.cancelAll('dispose')
    this.send({ type: 'dispose' })
    this.worker?.terminate()
    this.worker = null
    this.state = 'idle'
    void this.queue.close()
  }
}
