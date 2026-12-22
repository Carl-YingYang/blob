/**
 * TTS worker — runs Kokoro-82M locally via kokoro-js (WASM CPU).
 * Voice data (.bin) and model files come from Hugging Face on first use and
 * are cached locally; afterwards it works offline.
 */
import { KokoroTTS } from 'kokoro-js'
import { env } from '@huggingface/transformers'
import { SPEECH_MODELS } from '@shared/constants'
import { ORT_WASM_PATHS } from './ortWasmUrls'

// kokoro-js re-exports transformers.js' env singleton (its wasmPaths setter
// writes to env.backends.onnx.wasm.wasmPaths). Configuring the same singleton
// through transformers' typed surface avoids a cast and one code path.
// Object form = absolute URLs for both .wasm and the dynamically imported
// .mjs — a /public prefix makes Vite dev answer 500 for the module import.
if (env.backends.onnx.wasm) {
  env.backends.onnx.wasm.wasmPaths = { wasm: ORT_WASM_PATHS.wasm, mjs: ORT_WASM_PATHS.mjs }
}

export interface TtsWorkerOutbound {
  type: 'load-progress' | 'ready' | 'error' | 'audio'
  file?: string
  loaded?: number
  total?: number
  percent?: number
  message?: string
  requestId?: string
  voices?: string[]
  wav?: ArrayBuffer
}

let tts: KokoroTTS | null = null

function progressListener(msg: { status?: string; file?: string; loaded?: number; total?: number }): void {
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

async function load(): Promise<void> {
  tts = await KokoroTTS.from_pretrained(SPEECH_MODELS.kokoro.id, {
    dtype: SPEECH_MODELS.kokoro.dtype,
    device: 'wasm',
    progress_callback: progressListener
  })
  const voices = Object.keys(tts.voices)
  self.postMessage({ type: 'ready', voices })
}

async function generate(requestId: string, text: string, voice: string, speed: number): Promise<void> {
  if (!tts) throw new Error('Kokoro model is not loaded')
  const audio = await tts.generate(text, { voice, speed } as unknown as Parameters<KokoroTTS['generate']>[1])
  const wav = audio.toWav() as ArrayBuffer
  self.postMessage({ type: 'audio', requestId, wav }, [wav])
}

self.onmessage = (e: MessageEvent): void => {
  const msg = e.data as { type: string; requestId?: string; text?: string; voice?: string; speed?: number }
  if (msg.type === 'load') {
    load().catch((err: Error) => {
      self.postMessage({ type: 'error', message: err.message })
    })
  } else if (msg.type === 'generate' && msg.requestId && msg.text) {
    generate(msg.requestId, msg.text, msg.voice ?? 'af_heart', msg.speed ?? 1).catch((err: Error) => {
      self.postMessage({ type: 'error', message: err.message, requestId: msg.requestId })
    })
  }
}
