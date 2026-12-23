/**
 * DictationController tests (v0.5) — the live dictation pipeline with fully
 * injected recorder/STT fakes (10 ms ticks). Covers: mic lifecycle
 * (start/stop/cancel, idempotent double-stop), serialized rolling windows
 * (no inference overlap), stable-prefix display without duplicated words,
 * auto-send exactly-once semantics, and every safety condition
 * (empty/cancelled/failed/stale sessions never submit). Levels reach the
 * controller through the REAL recorder-events path.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { DictationController } from '../src/renderer/src/services/speech/dictation'
import type { DictationSnapshot } from '../src/renderer/src/services/speech/dictation'
import type { Recorder, RecorderEvents, RecorderStopResult } from '../src/renderer/src/services/speech/recorder'

/** Growable fake recorder at a fixed device rate, with level events. */
function makeFakeRecorder(rate = 16000) {
  const data: number[] = []
  let cancelled = false
  let stopCount = 0
  let events: RecorderEvents | null = null
  const recorder: Recorder = {
    stop(): Promise<RecorderStopResult> {
      stopCount++
      const samples = new Float32Array(data)
      const result: RecorderStopResult = {
        samples,
        sampleCount: samples.length,
        sampleRate: rate,
        durationMs: Math.round((samples.length / rate) * 1000),
        reason: 'manual'
      }
      return Promise.resolve(result)
    },
    cancel(): void {
      cancelled = true
      data.length = 0
    },
    range(start, end): Float32Array {
      const s = Math.max(0, Math.min(start, data.length))
      const e = Math.max(s, Math.min(end, data.length))
      const out = new Float32Array(e - s)
      for (let i = s; i < e; i++) out[i - s] = data[i]
      return out
    },
    get length(): number {
      return data.length
    },
    get sampleRate(): number {
      return rate
    },
    get level(): number {
      return 0
    },
    get mode(): 'worklet' | 'script-processor' {
      return 'worklet'
    }
  }
  return {
    recorder,
    attach(nextEvents: RecorderEvents | null | undefined): void {
      events = nextEvents ?? null
    },
    /** Drive the controller through the real recorder-events path. */
    emitLevel(rms: number): void {
      events?.onLevel?.(rms)
    },
    push(seconds: number, amp = 0.4): void {
      const n = Math.round(seconds * rate)
      for (let i = 0; i < n; i++) data.push(amp * Math.sin(i / 7))
    },
    wasCancelled: () => cancelled,
    get stopCount(): number {
      return stopCount
    }
  }
}

interface WindowCall {
  sessionId: string
  seq: number
  sampleCount: number
}

/** STT fake: every window lands in a programmatic resolver queue. */
function makeFakeStt(ready = true) {
  const calls: WindowCall[] = []
  const resolvers: Array<(text: string) => void> = []
  let loadCalls = 0
  return {
    stt: {
      transcribeWindow(sessionId: string, seq: number, samples: Float32Array): Promise<string> {
        calls.push({ sessionId, seq, sampleCount: samples.length })
        return new Promise<string>((resolve) => resolvers.push(resolve))
      },
      setLanguage: vi.fn(),
      load: async () => {
        loadCalls++
      },
      isModelReady: () => ready
    },
    calls,
    resolveNext(text: string): void {
      const resolve = resolvers.shift()
      resolve?.(text)
    },
    resolveAll(text: string): void {
      while (resolvers.length > 0) resolvers.shift()?.(text)
    },
    get pendingCount(): number {
      return resolvers.length
    },
    get loadCalls(): number {
      return loadCalls
    }
  }
}

/** Controllable clock for silence-detection timing. */
function makeClock() {
  let t = 1_000_000
  return { now: () => t, advance: (ms: number) => (t += ms) }
}

function makeController(overrides?: {
  autoSend?: boolean
  silenceDetection?: boolean
  allowModelUse?: boolean
  sttReady?: boolean
  startRecordingError?: string
  /** v0.5.1 regression: production wiring supplies NO clock — default must apply. */
  omitClock?: boolean
}) {
  const recorderFake = makeFakeRecorder()
  const sttFake = makeFakeStt(overrides?.sttReady ?? true)
  const clock = makeClock()
  const snapshots: DictationSnapshot[] = []
  const autoSubmits: Array<{ sessionId: string; text: string }> = []
  const reviews: Array<{ sessionId: string; text: string }> = []
  const errors: Array<{ sessionId: string; message: string }> = []

  const deps = {
    stt: sttFake.stt,
    allowModelUse: () => overrides?.allowModelUse ?? true,
    language: () => 'auto' as const,
    autoSend: () => overrides?.autoSend ?? true,
    silenceDetection: () => overrides?.silenceDetection ?? false,
    tickMs: 10,
    startRecording: async (events?: RecorderEvents) => {
      recorderFake.attach(events)
      if (overrides?.startRecordingError) throw new Error(overrides.startRecordingError)
      return recorderFake.recorder
    },
    // Omitted entirely for the no-clock regression test: the controller must
    // fall back to Date.now() instead of crashing with
    // "TypeError: this.deps.now is not a function".
    ...(overrides?.omitClock ? {} : { now: clock.now })
  }
  const controller = new DictationController(deps, {
    onUpdate: (s) => snapshots.push(s),
    onAutoSubmit: (sessionId, text) => autoSubmits.push({ sessionId, text }),
    onManualReview: (sessionId, text) => reviews.push({ sessionId, text }),
    onError: (sessionId, message) => errors.push({ sessionId, message })
  })
  return { controller, recorderFake, sttFake, clock, snapshots, autoSubmits, reviews, errors }
}

/** Flush microtasks a few rounds so chained promise steps settle. */
async function settle(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve()
}

/** Real-time wait — lets the 10 ms scheduler ticks actually fire. */
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe('DictationController — microphone lifecycle', () => {
  beforeEach(() => {
    vi.stubGlobal('window', {
      setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
      clearInterval: (id: number) => clearInterval(id),
      setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
      clearTimeout: (id: number) => clearTimeout(id)
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('start → requesting → recording with snapshots and a session id', async () => {
    const t = makeController()
    await t.controller.start()
    expect(t.controller.currentSessionId).toMatch(/^dict-/)
    const phases = t.snapshots.map((s) => s.phase)
    expect(phases).toContain('requesting')
    expect(phases).toContain('recording')
    expect(t.snapshots.at(-1)?.captureMode).toBe('worklet')
  })

  it('stop() finalizes, auto-sends EXACTLY ONCE, and resets to idle', async () => {
    const t = makeController()
    await t.controller.start()
    const sessionId = t.controller.currentSessionId!
    t.recorderFake.push(1.2)
    // stop() awaits the final transcription — start it, then resolve.
    const stopping = t.controller.stop('manual')
    await settle()
    // Final pass happened (audio ~1.2s → 16k samples); no window jobs (1.2s < 3s).
    expect(t.sttFake.calls.length).toBe(1)
    t.sttFake.resolveNext('Hello Blob, how are you today?')
    await stopping
    await settle()
    expect(t.autoSubmits).toHaveLength(1)
    expect(t.autoSubmits[0].text).toBe('Hello Blob, how are you today?')
    expect(t.autoSubmits[0].sessionId).toBe(sessionId)
    // Idempotent double-stop: no second submit, no second final pass.
    const callsBefore = t.sttFake.calls.length
    await t.controller.stop('manual')
    expect(t.sttFake.calls.length).toBe(callsBefore)
    expect(t.autoSubmits).toHaveLength(1)
    expect(t.controller.currentSessionId).toBeNull()
  })

  it('cancel() releases the mic, NEVER submits, and stale results are ignored', async () => {
    const t = makeController()
    await t.controller.start()
    t.recorderFake.push(4) // enough for a window job to start
    await wait(60) // let a 10 ms scheduler tick fire
    await settle()
    expect(t.sttFake.calls.length).toBe(1)
    // Cancel while the window is in flight.
    t.controller.cancel()
    expect(t.recorderFake.wasCancelled()).toBe(true)
    expect(t.controller.currentSessionId).toBeNull()
    // The stale window resolves afterwards — it must not submit anything.
    t.sttFake.resolveAll('late stale text')
    await settle()
    expect(t.autoSubmits).toHaveLength(0)
    expect(t.reviews).toHaveLength(0)
  })

  it('permission failure surfaces a precise error and resets the session', async () => {
    const t = makeController({ startRecordingError: 'MIC_PERMISSION_DENIED' })
    await t.controller.start()
    expect(t.errors).toHaveLength(1)
    expect(t.errors[0].message).toMatch(/permission was denied/i)
    expect(t.controller.currentSessionId).toBeNull()
  })

  it('empty recording is never auto-sent', async () => {
    const t = makeController()
    await t.controller.start()
    await t.controller.stop('manual') // no audio pushed
    expect(t.autoSubmits).toHaveLength(0)
    expect(t.errors.some((e) => e.message.toLowerCase().includes('empty'))).toBe(true)
  })

  it('auto-send OFF delivers the final text to manual review instead', async () => {
    const t = makeController({ autoSend: false })
    await t.controller.start()
    t.recorderFake.push(0.8)
    const stopping = t.controller.stop('manual')
    await settle()
    t.sttFake.resolveNext('edited draft text')
    await stopping
    await settle()
    expect(t.reviews).toHaveLength(1)
    expect(t.reviews[0].text).toBe('edited draft text')
    expect(t.autoSubmits).toHaveLength(0)
  })

  it('failed final transcription is not submitted and errors clearly', async () => {
    const t = makeController()
    t.sttFake.stt.transcribeWindow = async () => {
      throw new Error('whisper exploded')
    }
    await t.controller.start()
    t.recorderFake.push(0.9)
    await t.controller.stop('manual')
    await settle()
    expect(t.autoSubmits).toHaveLength(0) // failure → never submitted
    expect(t.errors.some((e) => e.message.includes('whisper exploded'))).toBe(true)
  })

  it('model-use gate blocks without a surprise download', async () => {
    const t = makeController({ allowModelUse: false, sttReady: false })
    await t.controller.start()
    expect(t.sttFake.loadCalls).toBe(0)
    expect(t.snapshots.some((s) => s.error?.includes('Setup'))).toBe(true)
  })
})

describe('DictationController — rolling windows', () => {
  beforeEach(() => {
    vi.stubGlobal('window', {
      setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
      clearInterval: (id: number) => clearInterval(id),
      setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
      clearTimeout: (id: number) => clearTimeout(id)
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('produces a partial hypothesis WHILE still recording (before Stop)', async () => {
    const t = makeController()
    await t.controller.start()
    t.recorderFake.push(3.5) // ≥ WINDOW_SEC
    await wait(60) // let 10 ms scheduler ticks fire
    await settle()
    expect(t.sttFake.calls.length).toBeGreaterThanOrEqual(1)
    t.sttFake.resolveNext('hello blob how')
    await settle()
    const last = t.snapshots.at(-1)!
    expect(last.stable.length + last.pending.length).toBeGreaterThan(0)
    // Still recording — no submission happened.
    expect(t.autoSubmits).toHaveLength(0)
    expect(t.controller.currentSessionId).not.toBeNull()
  })

  it('serializes inference: no second window job while one is in flight', async () => {
    const t = makeController()
    await t.controller.start()
    t.recorderFake.push(10) // plenty of audio for several windows
    await wait(60)
    await settle()
    // Only ONE job may exist (serialized); later audio waits.
    expect(t.sttFake.calls.length).toBe(1)
    t.sttFake.resolveNext('first partial words here')
    await settle()
    await wait(60) // next tick may start the next window
    await settle()
    // After the first resolves, the next window may start.
    expect(t.sttFake.calls.length).toBe(2)
    t.sttFake.resolveAll('')
  })

  it('window audio is 16 kHz mono sized from the device rate', async () => {
    const t = makeController()
    await t.controller.start()
    t.recorderFake.push(3.2)
    await wait(60)
    await settle()
    const call = t.sttFake.calls[0]
    // 3.2 s + up to 0.5 s context at 16 kHz.
    expect(call.sampleCount).toBeGreaterThan(40000)
    expect(call.sampleCount).toBeLessThan(70000)
    t.sttFake.resolveAll('')
  })
})

describe('DictationController — silence detection (optional, hysteresis)', () => {
  beforeEach(() => {
    vi.stubGlobal('window', {
      setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
      clearInterval: (id: number) => clearInterval(id),
      setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
      clearTimeout: (id: number) => clearTimeout(id)
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('finalizes after sustained silence following real speech', async () => {
    const t = makeController({ silenceDetection: true })
    await t.controller.start()
    t.recorderFake.push(1.5, 0.5) // speech audio present
    t.recorderFake.emitLevel(0.5) // speech above threshold
    t.clock.advance(2000) // silence period elapses
    t.recorderFake.emitLevel(0.001) // silence begins
    t.clock.advance(2000) // > SILENCE_END_MS
    t.recorderFake.emitLevel(0.001) // hysteresis met → auto-finalize
    await settle()
    expect(t.sttFake.calls.length).toBeGreaterThanOrEqual(1)
    t.sttFake.resolveNext('after silence')
    await settle()
    expect(t.autoSubmits).toHaveLength(1)
  })

  it('does not finalize when silence detection is off', async () => {
    const t = makeController({ silenceDetection: false })
    await t.controller.start()
    t.recorderFake.push(1.5, 0.5)
    t.recorderFake.emitLevel(0.001)
    t.clock.advance(5000)
    t.recorderFake.emitLevel(0.001)
    await settle()
    expect(t.sttFake.calls.length).toBe(0) // no finalization triggered
    expect(t.controller.currentSessionId).not.toBeNull()
  })
})

describe('DictationController — clock injection (v0.5.1 regressions)', () => {
  beforeEach(() => {
    vi.stubGlobal('window', {
      setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
      clearInterval: (id: number) => clearInterval(id),
      setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
      clearTimeout: (id: number) => clearTimeout(id)
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('starts, records and finalizes WITHOUT an injected clock (no TypeError)', async () => {
    // Production wiring (hooks/chat.ts getDictation) supplies no `now` —
    // the old `this.deps.now!()` crashed startup with
    // "TypeError: this.deps.now is not a function" at dictation.ts:161.
    const t = makeController({ omitClock: true })
    await expect(t.controller.start()).resolves.toBeUndefined() // must not throw
    expect(t.controller.currentSessionId).toMatch(/^dict-/)
    expect(t.snapshots.at(-1)?.phase).toBe('recording')
    t.recorderFake.push(0.9)
    const stopping = t.controller.stop('manual')
    await settle()
    expect(t.sttFake.calls.length).toBe(1)
    t.sttFake.resolveNext('no clock needed')
    await stopping
    await settle()
    expect(t.autoSubmits).toHaveLength(1)
    expect(t.autoSubmits[0].text).toBe('no clock needed')
    // durationMs path also uses the default clock without throwing.
    expect(t.snapshots.every((s) => s.durationMs >= 0)).toBe(true)
  })

  it('uses the INJECTED clock for durations, silence detection and finalization', async () => {
    const t = makeController({ silenceDetection: true })
    await t.controller.start()
    const t0 = t.clock.now()
    t.recorderFake.push(1.2, 0.5)
    t.recorderFake.emitLevel(0.5) // speech begins
    t.clock.advance(1500)
    // Emit AFTER advancing: the emitted snapshot must carry the advanced
    // duration — proving the INJECTED clock (not Date.now) drives durations.
    t.recorderFake.emitLevel(0.5)
    const snapDuring = t.snapshots.at(-1)
    expect(snapDuring?.durationMs).toBe(t.clock.now() - t0)
    t.clock.advance(2200)
    t.recorderFake.emitLevel(0.001) // silence begins (clock read through deps.now)
    t.clock.advance(2000) // hysteresis elapses
    t.recorderFake.emitLevel(0.001) // sustained silence → auto-finalize
    await settle()
    expect(t.sttFake.calls.length).toBeGreaterThanOrEqual(1)
    t.sttFake.resolveNext('injected clock ok')
    await settle()
    expect(t.autoSubmits).toHaveLength(1)
  })
})
