/**
 * Streaming TTS session tests (v0.4 + v0.5) — TextToSpeech service driven by
 * a fake worker. Covers: live text feeding, audio before the response
 * finishes, ordered chunks, final flush, backpressure, cancellation, stale
 * results, session errors, empty responses, speech-speed pass-through,
 * race-safe feeding, finish-before-start, single-flight startup, Read Aloud
 * replay, pause/resume, silent/invalid PCM diagnostics and held chunks.
 * Mocked worker/audio — real hardware playback is NOT claimed here.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { TextToSpeech } from '../src/renderer/src/services/speech/TextToSpeech'
import type { QueueAudioContext, ScheduledSource } from '../src/renderer/src/services/speech/AudioQueue'
import type { TtsWorkerOutbound } from '../src/renderer/src/workers/ttsProtocol'

interface FakeWorker {
  onmessage: ((e: { data: unknown }) => void) | null
  onerror: ((e: { message: string }) => void) | null
  postMessage: (msg: unknown) => void
  terminate: () => void
  sent: unknown[]
}

function installFakeWorker(): FakeWorker {
  const worker: FakeWorker = {
    onmessage: null,
    onerror: null,
    sent: [],
    postMessage(msg: unknown) {
      worker.sent.push(msg)
    },
    terminate: () => undefined
  }
  vi.stubGlobal(
    'Worker',
    function () {
      return worker
    } as unknown as new (url: URL, opts: { type: string }) => Worker
  )
  vi.stubGlobal('window', {
    setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
    clearInterval: (id: number) => clearInterval(id),
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: number) => clearTimeout(id)
  })
  return worker
}

/** Fake AudioContext whose sources can be told they finished playing. */
function makeFakeAudio(): { ctx: QueueAudioContext; sources: Array<ScheduledSource & { fireEnded: () => void }> } {
  let currentTime = 0
  const sources: Array<ScheduledSource & { fireEnded: () => void }> = []
  const ctx: QueueAudioContext = {
    get currentTime() {
      return currentTime
    },
    state: 'running',
    resume: async () => undefined,
    suspend: async () => undefined,
    close: async () => undefined,
    createBuffer: (_c: number, length: number, sampleRate: number) => ({
      duration: length / sampleRate,
      copyToChannel: vi.fn()
    }),
    createBufferSource: () => {
      const src = {
        onended: null as (() => void) | null,
        start: (when?: number) => {
          void when
        },
        stop: () => {
          src.onended?.()
        },
        fireEnded: () => {
          src.onended?.()
        }
      }
      sources.push(src)
      return src
    }
  }
  return { ctx, sources }
}

const pcm = (seconds: number, rate = 24000): Float32Array =>
  // Audible PCM (constant 0.5) — v0.5 validates chunks and diagnoses silence.
  new Float32Array(Math.round(seconds * rate)).fill(0.5)

function readyMsg(): { data: TtsWorkerOutbound } {
  return { data: { type: 'ready', voices: ['af_heart'], device: 'wasm' } }
}

function chunkMsg(requestId: string, seq: number, seconds: number): { data: TtsWorkerOutbound } {
  return {
    data: { type: 'audio-chunk', requestId, seq, samples: pcm(seconds), sampleRate: 24000, genMs: 420 }
  }
}

let worker: FakeWorker

function makeEngine(): TextToSpeech {
  const audio = makeFakeAudio()
  return new TextToSpeech(() => audio.ctx)
}

function makeEngineWithAudio(): { engine: TextToSpeech; audio: ReturnType<typeof makeFakeAudio> } {
  const audio = makeFakeAudio()
  return { engine: new TextToSpeech(() => audio.ctx), audio }
}

/** Deliver 'ready' and let the load poller resolve. */
function flushLoad(): void {
  worker.onmessage?.(readyMsg())
  vi.advanceTimersByTime(200)
}

async function startSession(engine: TextToSpeech, id = 'r1', voice = 'af_heart', speed = 1): Promise<void> {
  const p = engine.startStream(id, voice, speed)
  flushLoad()
  await p
}

describe('TextToSpeech streaming sessions (v0.4 behavior preserved)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    worker = installFakeWorker()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('feeds text to the worker while generation is running (non-blocking)', async () => {
    const engine = makeEngine()
    await startSession(engine)
    engine.pushText('r1', 'First sentence. ') // returns immediately
    engine.pushText('r1', 'Second sentence. ')
    const pushes = worker.sent.filter((m) => (m as { type: string }).type === 'push-text')
    expect(pushes).toHaveLength(2)
    expect((pushes[0] as { text: string }).text).toBe('First sentence. ')
  })

  it('buffers text when the audio queue is full (bounded backpressure, no drops)', async () => {
    const { engine, audio } = makeEngineWithAudio()
    await startSession(engine)
    for (let i = 0; i < 6; i++) engine.pushText('r1', `Sentence number ${i}. `)
    const before = worker.sent.filter((m) => (m as { type: string }).type === 'push-text').length
    // Queue 4 unplayed chunks → headroom gone.
    for (let i = 0; i < 4; i++) worker.onmessage?.(chunkMsg('r1', i, 1))
    engine.pushText('r1', 'This one waits. ')
    const buffered = worker.sent.filter((m) => (m as { type: string }).type === 'push-text').length
    expect(buffered).toBe(before) // nothing extra sent while queue is full
    // One chunk finishes playing → headroom → buffered text is flushed.
    audio.sources[0].fireEnded()
    const after = worker.sent.filter((m) => (m as { type: string }).type === 'push-text').length
    expect(after).toBeGreaterThan(buffered)
    const last = [...worker.sent].reverse().find((m) => (m as { type: string }).type === 'push-text') as {
      text: string
    }
    expect(last.text).toContain('This one waits')
  })

  it('starts playback before the whole response arrives (audio before done)', async () => {
    const engine = makeEngine()
    const signals: Array<[boolean, boolean]> = []
    engine.configure({ onSpeechSignals: (g, p) => signals.push([g, p]) })
    await startSession(engine)
    engine.pushText('r1', 'Hello there. ')
    worker.onmessage?.(chunkMsg('r1', 0, 2)) // first audio chunk ready
    expect(engine.isStreaming('r1')).toBe(true)
    expect(signals.some(([, playing]) => playing)).toBe(true)
    expect(worker.sent.some((m) => (m as { type: string }).type === 'finish-stream')).toBe(false)
  })

  it('flushes the final incomplete sentence on finishStream', async () => {
    const engine = makeEngine()
    await startSession(engine)
    engine.pushText('r1', 'This is the whole tail')
    engine.finishStream('r1')
    const finish = worker.sent.find((m) => (m as { type: string }).type === 'finish-stream')
    expect(finish).toBeTruthy()
    const lastPush = [...worker.sent].reverse().find((m) => (m as { type: string }).type === 'push-text') as {
      text: string
    }
    expect(lastPush.text).toBe('This is the whole tail')
  })

  it('passes voice and speech speed through to the worker', async () => {
    const engine = makeEngine()
    await startSession(engine, 'r1', 'am_fable', 1.25)
    const start = worker.sent.find((m) => (m as { type: string }).type === 'start-stream') as {
      voice: string
      speed: number
    }
    expect(start.voice).toBe('am_fable')
    expect(start.speed).toBe(1.25)
  })

  it('completes the session only after all queued audio has played', async () => {
    const { engine, audio } = makeEngineWithAudio()
    const perf = vi.fn()
    engine.configure({ onPerf: perf })
    await startSession(engine)
    engine.pushText('r1', 'One. ')
    worker.onmessage?.(chunkMsg('r1', 0, 1))
    worker.onmessage?.({ data: { type: 'stream-finished', requestId: 'r1', chunks: 1 } })
    // The chunk is still "playing" (queue pending) → session stays open.
    expect(engine.isStreaming('r1')).toBe(true)
    audio.sources[0].fireEnded()
    expect(engine.isStreaming('r1')).toBe(false)
    expect(perf).toHaveBeenCalledTimes(1)
    const summary = perf.mock.calls[0][0]
    expect(summary.chunks).toBe(1)
    expect(summary.rtf).toBeCloseTo(0.42, 1) // genMs 420 / audioMs 1000
    expect(summary.firstPlayMs).not.toBeNull()
  })

  it('ignores stale audio chunks after cancellation (no replay of old audio)', async () => {
    const engine = makeEngine()
    await startSession(engine)
    engine.cancelAll('test')
    expect(worker.sent.some((m) => (m as { type: string }).type === 'cancel-stream')).toBe(true)
    worker.onmessage?.(chunkMsg('r1', 0, 2)) // late result from the cancelled session
    expect(engine.isStreaming('r1')).toBe(false)
    await expect(engine.sessionDone('r1')).resolves.toBeUndefined()
  })

  it('a new response cancels the previous one (old audio cannot play)', async () => {
    const engine = makeEngine()
    await startSession(engine, 'r1')
    engine.pushText('r1', 'Old response. ')
    await startSession(engine, 'r2')
    const cancels = worker.sent.filter((m) => (m as { type: string }).type === 'cancel-stream')
    expect(cancels).toHaveLength(1)
    expect(engine.isStreaming('r1')).toBe(false)
    expect(engine.isStreaming('r2')).toBe(true)
    worker.onmessage?.(chunkMsg('r1', 0, 2)) // stale chunk from r1
    expect(engine.isStreaming('r2')).toBe(true)
  })

  it('keeps text working when TTS reports a session error', async () => {
    const engine = makeEngine()
    const errors: string[] = []
    engine.configure({ onSessionError: (_id, m) => errors.push(m) })
    await startSession(engine)
    engine.pushText('r1', 'Hello. ')
    worker.onmessage?.({ data: { type: 'error', requestId: 'r1', message: 'kokoro exploded' } })
    expect(errors).toEqual(['kokoro exploded'])
    expect(engine.isStreaming('r1')).toBe(false)
  })

  it('empty responses produce no audio and complete immediately', async () => {
    const engine = makeEngine()
    await startSession(engine)
    engine.finishStream('r1')
    await engine.sessionDone('r1')
    expect(engine.isStreaming('r1')).toBe(false)
    expect(worker.sent.filter((m) => (m as { type: string }).type === 'push-text')).toHaveLength(0)
  })

  it('text pushed before startStream completes is never dropped (race-safe)', async () => {
    const engine = makeEngine()
    const p = engine.startStream('r1', 'af_heart', 1) // awaits internal load
    engine.pushText('r1', 'Early chunk. ') // arrives BEFORE startStream resolves
    flushLoad()
    await p
    engine.pushText('r1', '') // triggers the pump
    const pushes = worker.sent.filter((m) => (m as { type: string }).type === 'push-text')
    expect((pushes[0] as { text: string }).text).toBe('Early chunk. ')
  })
})

describe('TextToSpeech v0.5 — races, Read Aloud, audio issues', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    worker = installFakeWorker()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('finish-before-start is preserved: buffered text + finish flush in order', async () => {
    const engine = makeEngine()
    const p = engine.startStream('r1', 'af_heart', 1) // load in flight
    engine.pushText('r1', 'A') // arrives BEFORE startup
    engine.pushText('r1', ' B.')
    engine.finishStream('r1') // arrives BEFORE startup
    flushLoad()
    await p
    const pushes = worker.sent.filter((m) => (m as { type: string }).type === 'push-text') as Array<{ text: string }>
    expect(pushes).toHaveLength(1)
    expect(pushes[0].text).toBe('A B.')
    expect(worker.sent.some((m) => (m as { type: string }).type === 'finish-stream')).toBe(true)
    // Order: text before finish.
    const pushIdx = worker.sent.findIndex((m) => (m as { type: string }).type === 'push-text')
    const finishIdx = worker.sent.findIndex((m) => (m as { type: string }).type === 'finish-stream')
    expect(pushIdx).toBeLessThan(finishIdx)
  })

  it('single-flight startup: concurrent startStream calls share one initialization', async () => {
    const engine = makeEngine()
    const a = engine.startStream('r1', 'af_heart', 1)
    const b = engine.startStream('r1', 'af_heart', 1) // same request, concurrent
    flushLoad()
    await Promise.all([a, b])
    const starts = worker.sent.filter((m) => (m as { type: string }).type === 'start-stream')
    expect(starts).toHaveLength(1)
    expect(engine.isStreaming('r1')).toBe(true)
  })

  it('Read Aloud replays from the beginning and replaces the current speech', async () => {
    const { engine, audio } = makeEngineWithAudio()
    await startSession(engine)
    engine.pushText('r1', 'One. ')
    worker.onmessage?.(chunkMsg('r1', 0, 1))
    // Replay the same message via Read Aloud:
    const replay = engine.readAloud('r1', 'Hello there. ', 'af_heart', 1)
    flushLoad()
    await vi.advanceTimersByTimeAsync(50)
    expect(worker.sent.some((m) => (m as { type: string }).type === 'cancel-stream')).toBe(true)
    const starts = worker.sent.filter((m) => (m as { type: string }).type === 'start-stream')
    expect(starts.length).toBe(2) // original + replay
    const pushes = worker.sent.filter((m) => (m as { type: string }).type === 'push-text') as Array<{ text: string }>
    expect(pushes.at(-1)?.text).toBe('Hello there. ')
    // Drive the replay session to completion so sessionDone resolves.
    worker.onmessage?.(chunkMsg('r1', 5, 1))
    worker.onmessage?.({ data: { type: 'stream-finished', requestId: 'r1', chunks: 1 } })
    audio.sources.at(-1)!.fireEnded()
    await replay
    expect(engine.speakingMessageId).toBeNull()
  })

  it('pause/resume suspend the shared context and emit state changes', async () => {
    const engine = makeEngine()
    const pausedEvents: boolean[] = []
    engine.configure({ onPausedChange: (p) => pausedEvents.push(p) })
    await startSession(engine)
    engine.pushText('r1', 'Hello. ')
    worker.onmessage?.(chunkMsg('r1', 0, 2))
    expect(await engine.pausePlayback()).toBe(true)
    expect(engine.isPaused()).toBe(true)
    expect(await engine.resumePlayback()).toBe(true)
    expect(engine.isPaused()).toBe(false)
    expect(pausedEvents).toEqual([true, false])
  })

  it('silent PCM is diagnosed once, never scheduled, and never shows "playing"', async () => {
    const { engine, audio } = makeEngineWithAudio()
    const issues: string[] = []
    const signals: Array<[boolean, boolean]> = []
    engine.configure({
      onAudioIssue: (_id, reason) => issues.push(reason),
      onSpeechSignals: (g, p) => signals.push([g, p])
    })
    await startSession(engine)
    engine.pushText('r1', 'Hello. ')
    // All-zero PCM from the worker:
    worker.onmessage?.({
      data: { type: 'audio-chunk', requestId: 'r1', seq: 0, samples: new Float32Array(24000), sampleRate: 24000, genMs: 10 }
    })
    expect(issues.filter((r) => r === 'pcm-silent')).toHaveLength(1)
    expect(audio.sources).toHaveLength(0) // never scheduled
    expect(signals.some(([, playing]) => playing)).toBe(false) // no fake "Speaking"
    worker.onmessage?.({ data: { type: 'stream-finished', requestId: 'r1', chunks: 1 } })
    // Bookkeeping stays consistent → the session completes.
    await expect(engine.sessionDone('r1')).resolves.toBeUndefined()
    expect(engine.isStreaming('r1')).toBe(false)
  })

  it('NaN PCM is rejected with a diagnostic (never scheduled, never dropped silently)', async () => {
    const { engine, audio } = makeEngineWithAudio()
    const issues: string[] = []
    engine.configure({ onAudioIssue: (_id, reason) => issues.push(reason) })
    await startSession(engine)
    const bad = new Float32Array(24000).fill(0.5)
    bad[10] = Number.NaN
    worker.onmessage?.({
      data: { type: 'audio-chunk', requestId: 'r1', seq: 0, samples: bad, sampleRate: 24000, genMs: 10 }
    })
    expect(issues).toContain('pcm-invalid')
    expect(audio.sources).toHaveLength(0)
    engine.stopPlayback()
  })

  it('chunks arriving before the audio context is usable are HELD, not dropped', async () => {
    let usable = false
    const good = makeFakeAudio()
    const engine = new TextToSpeech(() => (usable ? good.ctx : null))
    const issues: string[] = []
    engine.configure({ onAudioIssue: (_id, reason) => issues.push(reason) })
    await startSession(engine)
    engine.pushText('r1', 'Hello. ')
    worker.onmessage?.(chunkMsg('r1', 0, 1))
    expect(issues).toContain('context-unavailable')
    expect(good.sources).toHaveLength(0) // nothing scheduled yet
    expect(engine.diagnostics().audio.pendingChunks).toBe(1)
    // The device unlocks → held chunk is flushed and scheduled.
    usable = true
    worker.onmessage?.(chunkMsg('r1', 1, 1))
    expect(good.sources.length).toBeGreaterThanOrEqual(2)
    expect(engine.diagnostics().audio.pendingChunks).toBe(0)
    engine.stopPlayback()
  })

  it('activeMessageId tracks the spoken message and resets after completion', async () => {
    const { engine, audio } = makeEngineWithAudio()
    const active: Array<string | null> = []
    engine.configure({ onActiveMessage: (id) => active.push(id) })
    await startSession(engine, 'm1')
    expect(engine.speakingMessageId).toBe('m1')
    engine.pushText('m1', 'Hi. ')
    worker.onmessage?.(chunkMsg('m1', 0, 1))
    worker.onmessage?.({ data: { type: 'stream-finished', requestId: 'm1', chunks: 1 } })
    audio.sources[0].fireEnded()
    await engine.sessionDone('m1')
    expect(active.at(-1)).toBeNull()
    expect(engine.speakingMessageId).toBeNull()
  })
})
