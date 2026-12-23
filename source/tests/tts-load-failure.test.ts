/**
 * v0.5.1 — TTS load failure and error propagation tests.
 *
 * The old load() rejected with a generic "TTS failed to load", hiding the
 * real cause ("No available backend found"). These tests pin: the ORIGINAL
 * worker error survives to the caller, the state resets so a retry starts a
 * FRESH worker, no false Ready/Speaking is reported, and successful
 * readiness still works.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { TextToSpeech } from '../src/renderer/src/services/speech/TextToSpeech'

interface FakeWorker {
  onmessage: ((e: { data: unknown }) => void) | null
  onerror: ((e: { message: string }) => void) | null
  postMessage: (msg: unknown) => void
  terminate: () => void
  sent: unknown[]
  terminated: boolean
}

/**
 * Worker factory that creates a NEW fake worker per construction and counts
 * instances — the retry test relies on getting a fresh worker after failure.
 */
function makeWorkerFactory() {
  const workers: FakeWorker[] = []
  vi.stubGlobal(
    'Worker',
    function () {
      const worker: FakeWorker = {
        onmessage: null,
        onerror: null,
        sent: [],
        terminated: false,
        postMessage(msg: unknown) {
          worker.sent.push(msg)
        },
        terminate() {
          worker.terminated = true
        }
      }
      workers.push(worker)
      return worker
    } as unknown as new (url: URL, opts: { type: string }) => Worker
  )
  vi.stubGlobal('window', {
    setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
    clearInterval: (id: number) => clearInterval(id),
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: number) => clearTimeout(id)
  })
  return workers
}

describe('TextToSpeech — load failures keep the original error (v0.5.1)', () => {
  let workers: FakeWorker[]
  beforeEach(() => {
    vi.useFakeTimers()
    workers = makeWorkerFactory()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('load() rejects with the ORIGINAL worker message, not a generic one', async () => {
    const engine = new TextToSpeech()
    const stateErrors: string[] = []
    engine.configure({ onState: (_s, err) => err && stateErrors.push(err) })
    const loading = engine.load()
    const worker = workers[0]
    worker.onmessage?.({
      data: { type: 'error', message: 'Kokoro could not initialize (wasm backend): No available backend found' }
    })
    await vi.advanceTimersByTimeAsync(200)
    await expect(loading).rejects.toThrow('No available backend found')
    await expect(loading).rejects.not.toThrow(/^TTS failed to load$/)
    expect(engine.state).toBe('error')
    expect(stateErrors).toContain('Kokoro could not initialize (wasm backend): No available backend found')
    expect(engine.isModelReady()).toBe(false) // no false Ready
  })

  it('a failed load terminates the worker; retry starts a FRESH one and can succeed', async () => {
    const engine = new TextToSpeech()
    const first = engine.load()
    const worker1 = workers[0]
    worker1.onmessage?.({ data: { type: 'error', message: 'wasm backend unavailable' } })
    await vi.advanceTimersByTimeAsync(200)
    await expect(first).rejects.toThrow('wasm backend unavailable')
    expect(worker1.terminated).toBe(true) // clean slate for retry

    // Retry: a NEW worker is created and this one succeeds.
    const retry = engine.load()
    expect(workers.length).toBe(2)
    const worker2 = workers[1]
    worker2.onmessage?.({
      data: { type: 'ready', voices: ['af_heart'], device: 'wasm' }
    })
    await vi.advanceTimersByTimeAsync(200)
    await expect(retry).resolves.toEqual(['af_heart'])
    expect(engine.state).toBe('ready')
    expect(engine.isModelReady()).toBe(true)
  })

  it('worker crash (onerror) during load rejects with the crash message', async () => {
    const engine = new TextToSpeech()
    const loading = engine.load()
    workers[0].onerror?.({ message: 'TTS worker crashed: out of memory' })
    await vi.advanceTimersByTimeAsync(200)
    await expect(loading).rejects.toThrow('TTS worker crashed: out of memory')
    expect(engine.isModelReady()).toBe(false)
    expect(workers[0].terminated).toBe(true)
  })

  it('never reports Speaking when the model is unavailable', async () => {
    const engine = new TextToSpeech()
    const signals: Array<[boolean, boolean]> = []
    engine.configure({ onSpeechSignals: (g, p) => signals.push([g, p]) })
    const loading = engine.load()
    workers[0].onmessage?.({ data: { type: 'error', message: 'kokoro init failed' } })
    await vi.advanceTimersByTimeAsync(200)
    await expect(loading).rejects.toThrow('kokoro init failed')
    // A rejected session error during failure does not flip speaking signals.
    expect(signals.every(([g, p]) => !g && !p)).toBe(true)
  })

  it('successful readiness still resolves with voices and device (baseline)', async () => {
    const engine = new TextToSpeech()
    const loading = engine.load()
    workers[0].onmessage?.({
      data: { type: 'ready', voices: ['af_heart', 'am_fable'], device: 'wasm' }
    })
    await vi.advanceTimersByTimeAsync(200)
    await expect(loading).resolves.toEqual(['af_heart', 'am_fable'])
    expect(engine.isModelReady()).toBe(true)
    expect(engine.diagnostics().modelState).toBe('ready')
  })
})
