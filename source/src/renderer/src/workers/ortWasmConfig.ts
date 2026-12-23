/**
 * Shared ONNX Runtime wasm configuration (v0.5.1).
 *
 * The v0.3.1 fix (PR #1) pointed ORT at same-origin, Vite-resolved
 * `.wasm`/`.mjs` assets. In v0.5.1 the TTS worker additionally discovered
 * that kokoro-js re-exports its OWN `env` — a proxy over the transformers
 * copy that KokoroTTS ACTUALLY uses. Configuring only the app's copy left
 * Kokoro's runtime on default paths → fetch of a missing asset (the server
 * answered without content-length) → "No available backend found".
 *
 * Both workers now funnel their env objects through this one function so
 * every transformers instance in the bundle gets the same, correct paths.
 */
import { ORT_WASM_PATHS } from './ortWasmUrls'

/** Minimal shape of transformers.js `env.backends.onnx.wasm` we configure. */
export interface OrtWasmEnv {
  backends: {
    onnx: {
      wasm?: {
        wasmPaths?: { wasm?: string; mjs?: string } | string
      }
    }
  }
}

/** Apply the same-origin wasm/mjs asset URLs to one env instance. */
export function applyOrtWasmPaths(envLike: OrtWasmEnv | undefined | null, paths = ORT_WASM_PATHS): void {
  const wasm = envLike?.backends?.onnx?.wasm
  if (!wasm) return
  wasm.wasmPaths = { wasm: paths.wasm, mjs: paths.mjs }
}
