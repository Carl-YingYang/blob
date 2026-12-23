/**
 * TTS worker (v0.4 streaming architecture) — runs ONE reusable Kokoro-82M
 * instance via kokoro-js and produces audio per sentence while the chat text
 * is still streaming in.
 *
 * Session model: the renderer opens a stream session per assistant response
 * (start-stream), feeds text chunks (push-text), closes it (finish-stream)
 * or cancels it (cancel-stream). The worker normalizes and segments the text
 * itself (see services/speech/normalizeSpeech.ts — kokoro's TextSplitterStream
 * has an infinite-loop bug with URLs/mentions + newlines, hexgrad/kokoro#343,
 * so it is deliberately NOT used) and synthesizes each sentence with
 * kokoro-js' `stream()` (verified: stream(text: string, {voice, speed})).
 *
 * Cancellation is best-effort at the ONNX layer: a sentence already running
 * cannot be aborted, but its result is discarded and never reaches the
 * renderer (sessions are keyed by requestId, renderer drops stale ids).
 */
import { KokoroTTS, env as kokoroEnv } from 'kokoro-js'
import { env } from '@huggingface/transformers'
import { SPEECH_MODELS } from '@shared/constants'
import { ORT_WASM_PATHS } from './ortWasmUrls'
import { applyOrtWasmPaths } from './ortWasmConfig'
import { detectWebGpuAdapter } from './gpuDetect'
import type { TtsDevice, TtsWorkerInbound, TtsWorkerOutbound } from './ttsProtocol'
import { extractSentences, normalizeForSpeech } from '../services/speech/normalizeSpeech'

/** Diagnostics prefix — magnitudes and errors only, never audio or text. */
const logTts = (...parts: unknown[]): void => {
  console.log('[blob-tts]', ...parts)
}

// v0.5.1 ROOT-CAUSE FIX: kokoro-js re-exports its OWN `env` (a proxy over
// the transformers copy that KokoroTTS actually uses). The old code only
// configured the app's copy — under Vite pre-bundling/bundling those can be
// two separate instances, so Kokoro's ORT kept its DEFAULT wasm paths,
// fetched a missing asset ("Unable to determine content-length...") and died
// with "No available backend found". Configure BOTH instances: the one
// KokoroTTS uses via kokoro-js' re-export, and the app's copy (same module
// in the common hoisted case; also the one STT uses).
applyOrtWasmPaths(kokoroEnv as unknown as Parameters<typeof applyOrtWasmPaths>[0])
applyOrtWasmPaths(env as unknown as Parameters<typeof applyOrtWasmPaths>[0])
logTts('worker init — wasm paths:', ORT_WASM_PATHS.wasm.split('/').pop(), '+', ORT_WASM_PATHS.mjs.split('/').pop())

function post(msg: TtsWorkerOutbound, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) self.postMessage(msg, transfer)
  else self.postMessage(msg)
}

interface WorkerSession {
  requestId: string
  voice: string
  speed: number
  /** Normalized text that has not formed a complete sentence yet. */
  pending: string
  /** Ready-to-speak sentences waiting for generation. */
  queue: string[]
  /** Resolves the generator-loop wait when new sentences arrive. */
  notify: (() => void) | null
  /** finish-stream received — flush pending and stop after the queue drains. */
  closed: boolean
  cancelled: boolean
  seq: number
  task: Promise<void>
}

let tts: KokoroTTS | null = null
let device: TtsDevice = 'wasm'
const sessions = new Map<string, WorkerSession>()

function progressListener(msg: { status?: string; file?: string; loaded?: number; total?: number }): void {
  if (msg.status === 'progress' && msg.file && typeof msg.loaded === 'number' && typeof msg.total === 'number') {
    post({ type: 'load-progress', file: msg.file, loaded: msg.loaded, total: msg.total })
  }
}

/**
 * WebGPU is only used when the runtime ACTUALLY provides a GPU adapter
 * (v0.5.1: we request one instead of trusting `navigator.gpu` to exist —
 * that presence check caused transformers' "No available adapters." noise
 * on Windows). WASM stays the dependable fallback either way.
 */
async function preferWebGpu(): Promise<boolean> {
  const hasAdapter = await detectWebGpuAdapter()
  if (!hasAdapter) logTts('webgpu: no usable adapter — going straight to wasm')
  return hasAdapter
}

async function loadModel(): Promise<void> {
  const opts = { dtype: SPEECH_MODELS.kokoro.dtype, progress_callback: progressListener } as const
  if (await preferWebGpu()) {
    logTts('webgpu adapter available — attempting Kokoro with device=webgpu')
    try {
      tts = await KokoroTTS.from_pretrained(SPEECH_MODELS.kokoro.id, { ...opts, device: 'webgpu' })
      device = 'webgpu'
      logTts('kokoro ready on webgpu')
    } catch (err) {
      // WebGPU unusable with this runtime/model — fall back, never fail the load.
      logTts('webgpu load failed — falling back to wasm:', err instanceof Error ? err.message : err)
      tts = null
    }
  }
  if (!tts) {
    try {
      tts = await KokoroTTS.from_pretrained(SPEECH_MODELS.kokoro.id, { ...opts, device: 'wasm' })
      device = 'wasm'
      logTts('kokoro ready on wasm')
    } catch (err) {
      // Propagate the REAL failure — the old generic message hid the cause.
      const reason = err instanceof Error ? err.message : String(err)
      logTts('kokoro wasm load FAILED:', reason)
      post({
        type: 'error',
        message: `Kokoro could not initialize (wasm backend): ${reason}`
      })
      return
    }
  }
  post({ type: 'ready', voices: Object.keys(tts.voices), device })
}

function wake(session: WorkerSession): void {
  const notify = session.notify
  session.notify = null
  notify?.()
}

/** Wait until the queue has something, or the session is closed/cancelled. */
function nextSentence(session: WorkerSession): Promise<boolean> {
  if (session.queue.length > 0 || session.closed || session.cancelled) return Promise.resolve(true)
  return new Promise((resolve) => {
    session.notify = () => resolve(true)
  })
}

type KokoroVoiceId = NonNullable<Parameters<KokoroTTS['generate']>[1]>['voice']

/**
 * kokoro-js types the voice as the literal union of its bundled voices map;
 * at runtime any valid voice id string is accepted (the union exists only
 * because `voices` is a frozen literal). Cast once.
 */
function asVoice(v: string): KokoroVoiceId {
  return v as KokoroVoiceId
}

async function runSession(session: WorkerSession): Promise<void> {
  try {
    for (;;) {
      await nextSentence(session)
      if (session.cancelled) return
      const sentence = session.queue.shift()
      if (sentence === undefined) {
        if (session.closed) break
        continue
      }
      const engine = tts
      if (!engine) throw new Error('Kokoro model is not loaded')
      const t0 = Date.now()
      const stream = engine.stream(sentence, { voice: asVoice(session.voice), speed: session.speed })
      for await (const result of stream) {
        if (session.cancelled) return
        const raw = result.audio.audio
        // Copy into an owned buffer so it can be transferred zero-copy.
        const samples = new Float32Array(raw)
        const seq = session.seq++
        post(
          {
            type: 'audio-chunk',
            requestId: session.requestId,
            seq,
            samples,
            sampleRate: result.audio.sampling_rate,
            genMs: Date.now() - t0
          },
          [samples.buffer]
        )
      }
    }
    post({ type: 'stream-finished', requestId: session.requestId, chunks: session.seq })
  } catch (err) {
    if (!session.cancelled) {
      post({
        type: 'error',
        requestId: session.requestId,
        message: err instanceof Error ? err.message : 'Unknown TTS error'
      })
    }
  } finally {
    sessions.delete(session.requestId)
  }
}

function startSession(requestId: string, voice: string, speed: number): void {
  const session: WorkerSession = {
    requestId,
    voice,
    speed,
    pending: '',
    queue: [],
    notify: null,
    closed: false,
    cancelled: false,
    seq: 0,
    task: Promise.resolve()
  }
  sessions.set(requestId, session)
  session.task = runSession(session)
}

function pushText(requestId: string, text: string): void {
  const session = sessions.get(requestId)
  if (!session || session.cancelled) return
  session.pending += normalizeForSpeech(text)
  const { sentences, rest } = extractSentences(session.pending)
  session.pending = rest
  if (sentences.length > 0) {
    session.queue.push(...sentences)
    wake(session)
  }
}

function finishSession(requestId: string): void {
  const session = sessions.get(requestId)
  if (!session || session.cancelled) return
  // Flush whatever text is left as the final sentence.
  const tail = session.pending.trim()
  session.pending = ''
  if (tail.length > 0) session.queue.push(tail)
  session.closed = true
  wake(session)
}

function cancelSession(requestId: string): void {
  const session = sessions.get(requestId)
  if (!session) return
  session.cancelled = true
  session.closed = true
  session.queue.length = 0
  wake(session)
  // The running sentence may still finish on-device; its result is dropped
  // (runSession returns before posting) and the session is removed.
}

/** Legacy single-shot generation (smoke screen) — full text → one WAV. */
async function generate(requestId: string, text: string, voice: string, speed: number): Promise<void> {
  const engine = tts
  if (!engine) throw new Error('Kokoro model is not loaded')
  const audio = await engine.generate(normalizeForSpeech(text), { voice: asVoice(voice), speed })
  const wav = audio.toWav() as ArrayBuffer
  post({ type: 'audio', requestId, wav }, [wav])
}

self.onmessage = (e: MessageEvent): void => {
  const msg = e.data as TtsWorkerInbound
  switch (msg.type) {
    case 'load':
      void loadModel().catch((err: Error) => {
        post({ type: 'error', message: err.message })
      })
      break
    case 'start-stream':
      startSession(msg.requestId, msg.voice ?? 'af_heart', msg.speed ?? 1)
      break
    case 'push-text':
      pushText(msg.requestId, msg.text)
      break
    case 'finish-stream':
      finishSession(msg.requestId)
      break
    case 'cancel-stream':
      cancelSession(msg.requestId)
      break
    case 'generate':
      void generate(msg.requestId, msg.text ?? '', msg.voice ?? 'af_heart', msg.speed ?? 1).catch((err: Error) => {
        post({ type: 'error', message: err.message, requestId: msg.requestId })
      })
      break
    case 'dispose':
      for (const id of [...sessions.keys()]) cancelSession(id)
      break
  }
}
