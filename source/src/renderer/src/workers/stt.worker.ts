/**
 * STT worker — runs Transformers.js Whisper entirely locally (WASM CPU).
 * The model is downloaded from Hugging Face ONLY when the user first asks
 * for it, then cached by the browser Cache API (offline after that).
 */
import { env, pipeline } from '@huggingface/transformers'
import { SPEECH_MODELS } from '@shared/constants'
import type { AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers'
import { ORT_WASM_PATHS } from './ortWasmUrls'

// Serve the ONNX runtime wasm files from our own origin (works offline).
// Object form = absolute URLs for BOTH the .wasm binary and the dynamically
// imported .mjs loader (see ortWasmUrls.ts — a /public prefix makes Vite
// answer 500 for the module import in dev, which killed the wasm backend).
if (env.backends.onnx.wasm) {
  env.backends.onnx.wasm.wasmPaths = { wasm: ORT_WASM_PATHS.wasm, mjs: ORT_WASM_PATHS.mjs }
}
env.allowLocalModels = false

type LanguageCode = 'auto' | 'en' | 'tl'

let asr: AutomaticSpeechRecognitionPipeline | null = null
let language: LanguageCode = 'auto'

function progressListener(msg: {
  status?: string
  file?: string
  loaded?: number
  total?: number
}): void {
  if (msg.status === 'progress' && msg.file && typeof msg.loaded === 'number' && typeof msg.total === 'number') {
    self.postMessage({
      type: 'load-progress',
      file: msg.file,
      loaded: msg.loaded,
      total: msg.total,
      percent: msg.total > 0 ? Math.round((msg.loaded / msg.total) * 100) : 0
    })
  }
}

async function load(requestedLanguage: LanguageCode): Promise<void> {
  language = requestedLanguage
  // @ts-expect-error transformers.js typing explodes on task/dtype unions;
  // the runtime call shape below matches the documented v3 API.
  asr = (await pipeline('automatic-speech-recognition', SPEECH_MODELS.whisper.id as string, {
    dtype: 'q8',
    device: 'wasm',
    progress_callback: progressListener
  })) as AutomaticSpeechRecognitionPipeline
  self.postMessage({ type: 'ready' })
}

async function transcribe(samples: Float32Array): Promise<void> {
  if (!asr) throw new Error('Whisper pipeline is not loaded')
  const options: Record<string, unknown> = { chunk_length_s: 30, stride_length_s: 5 }
  if (language !== 'auto') options.language = language
  const output = await (asr as unknown as (audio: Float32Array, opts?: unknown) => Promise<{ text: string } | { text: string }[]>)(
    samples,
    options
  )
  const text = Array.isArray(output) ? output.map((o) => o.text).join(' ') : output.text
  self.postMessage({ type: 'transcript', text: text.trim() })
}

self.onmessage = (e: MessageEvent): void => {
  const msg = e.data as { type: string; language?: LanguageCode; audio?: Float32Array }
  if (msg.type === 'load') {
    load(msg.language ?? 'auto').catch((err: Error) => {
      self.postMessage({ type: 'error', message: err.message })
    })
  } else if (msg.type === 'transcribe') {
    if (!msg.audio) {
      self.postMessage({ type: 'error', message: 'No audio data received' })
      return
    }
    transcribe(msg.audio).catch((err: Error) => {
      self.postMessage({ type: 'error', message: err.message })
    })
  }
}
