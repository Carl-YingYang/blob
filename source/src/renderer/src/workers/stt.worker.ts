/**
 * STT worker (v0.5) — runs Transformers.js Whisper entirely locally (WASM
 * CPU). The model is downloaded from Hugging Face ONLY when the user first
 * asks for it, then cached by the browser Cache API (offline after that).
 *
 * v0.5: live dictation support — `transcribe-window` handles one rolling
 * window of a recording session (sessionId + seq travel with every result so
 * stale windows from a cancelled/old session are dropped). Inference jobs
 * run strictly serially inside the worker: messages are queued and each job
 * awaits the previous one, so the model is never overloaded.
 */
import { env, pipeline } from '@huggingface/transformers'
import { SPEECH_MODELS } from '@shared/constants'
import type { AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers'
import { ORT_WASM_PATHS } from './ortWasmUrls'
import { applyOrtWasmPaths } from './ortWasmConfig'
import type { SttLanguageCode, SttWorkerInbound, SttWorkerOutbound } from './sttProtocol'

/** Diagnostics prefix — magnitudes and errors only, never audio or transcripts. */
const logStt = (...parts: unknown[]): void => {
  console.log('[blob-stt]', ...parts)
}

// Serve the ONNX runtime wasm files from our own origin (works offline).
// Object form = absolute URLs for BOTH the .wasm binary and the dynamically
// imported .mjs loader (see ortWasmUrls.ts — a /public prefix makes Vite
// answer 500 for the module import in dev, which killed the wasm backend).
// v0.5.1: routed through the shared applyOrtWasmPaths helper (same function
// the TTS worker uses for BOTH transformers instances).
applyOrtWasmPaths(env as unknown as Parameters<typeof applyOrtWasmPaths>[0])
env.allowLocalModels = false
logStt('worker init — wasm paths:', ORT_WASM_PATHS.wasm.split('/').pop(), '+', ORT_WASM_PATHS.mjs.split('/').pop())

let asr: AutomaticSpeechRecognitionPipeline | null = null
let language: SttLanguageCode = 'auto'
/** Serialized job queue — Whisper inference must never overlap itself. */
let queueTail: Promise<void> = Promise.resolve()

function post(msg: SttWorkerOutbound, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) self.postMessage(msg, transfer)
  else self.postMessage(msg)
}

function progressListener(msg: {
  status?: string
  file?: string
  loaded?: number
  total?: number
}): void {
  if (msg.status === 'progress' && msg.file && typeof msg.loaded === 'number' && typeof msg.total === 'number') {
    post({
      type: 'load-progress',
      file: msg.file,
      loaded: msg.loaded,
      total: msg.total
    })
  }
}

async function load(requestedLanguage: SttLanguageCode): Promise<void> {
  language = requestedLanguage
  logStt('loading Whisper', SPEECH_MODELS.whisper.id.split('/').pop(), 'language:', requestedLanguage, 'device: wasm')
  // @ts-expect-error transformers.js typing explodes on task/dtype unions;
  // the runtime call shape below matches the documented v3 API.
  asr = (await pipeline('automatic-speech-recognition', SPEECH_MODELS.whisper.id as string, {
    dtype: 'q8',
    device: 'wasm',
    progress_callback: progressListener
  })) as AutomaticSpeechRecognitionPipeline
  logStt('whisper pipeline ready')
  post({ type: 'ready' })
}

/** Run one Whisper pass; returns trimmed text. Shared by both request kinds. */
async function runWhisper(samples: Float32Array): Promise<string> {
  if (!asr) throw new Error('Whisper pipeline is not loaded')
  const options: Record<string, unknown> = { chunk_length_s: 30, stride_length_s: 5 }
  if (language !== 'auto') options.language = language
  const output = await (
    asr as unknown as (
      audio: Float32Array,
      opts?: unknown
    ) => Promise<{ text: string } | { text: string }[]>
  )(samples, options)
  const text = Array.isArray(output) ? output.map((o) => o.text).join(' ') : output.text
  return text.trim()
}

async function transcribeWindow(sessionId: string, seq: number, samples: Float32Array): Promise<void> {
  const t0 = Date.now()
  try {
    const text = await runWhisper(samples)
    post({ type: 'window-transcript', sessionId, seq, text, asrMs: Date.now() - t0 })
  } catch (err) {
    logStt('window transcription failed:', err instanceof Error ? err.message : err)
    post({
      type: 'error',
      message: err instanceof Error ? err.message : 'Unknown speech error',
      sessionId,
      seq
    })
  }
}

async function transcribe(samples: Float32Array): Promise<void> {
  const text = await runWhisper(samples)
  post({ type: 'transcript', text })
}

self.onmessage = (e: MessageEvent): void => {
  const msg = e.data as SttWorkerInbound
  switch (msg.type) {
    case 'load':
      void load(msg.language ?? 'auto').catch((err: Error) => {
        post({ type: 'error', message: err.message })
      })
      break
    case 'transcribe-window': {
      if (!msg.audio) {
        post({ type: 'error', message: 'No audio data received', sessionId: msg.sessionId, seq: msg.seq })
        return
      }
      // Serialize: each job chains onto the previous one.
      const samples = new Float32Array(msg.audio) // own copy for the transfer-free path
      queueTail = queueTail
        .then(() => transcribeWindow(msg.sessionId, msg.seq, samples))
        .catch(() => undefined)
      break
    }
    case 'transcribe': {
      if (!msg.audio) {
        post({ type: 'error', message: 'No audio data received' })
        return
      }
      const samples = new Float32Array(msg.audio)
      queueTail = queueTail
        .then(() => transcribe(samples))
        .catch((err: Error) => {
          post({ type: 'error', message: err.message })
        })
      break
    }
  }
}
