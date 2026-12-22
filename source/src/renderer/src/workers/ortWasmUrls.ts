/**
 * Source-managed URLs for the ONNX Runtime wasm files (v0.3.1 fix).
 *
 * The runtime files are copied by scripts/copy-wasm.mjs into this directory
 * and imported with Vite's `?url` suffix, so BOTH the dev server and the
 * production build resolve real, same-origin asset URLs.
 *
 * Why: the previous approach stored the files in /public and pointed ORT at
 * the prefix '/wasm/'. That works for plain fetches, but ONNX Runtime
 * dynamically IMPORTS the .mjs loader as an ES module. In Vite development,
 * importing a file from /public (with or without ?import) answers HTTP 500 —
 * "should not be imported from source code" — so ORT failed with
 * "no available backend found". Source-managed files imported via `?url` are
 * part of the module graph instead: Vite serves/transforms them in dev and
 * emits hashed assets in the production build.
 *
 * `?url` yields a base-relative URL; resolving it against `import.meta.url`
 * produces the ABSOLUTE URL that ORT's `wasmPaths` object override requires
 * (`{ wasm?: URL | string; mjs?: URL | string }` in onnxruntime-common ≥ 1.19).
 * This works in workers, in dev, and in the packaged build (which is served
 * over the local http origin by src/main/windows/server.ts).
 */
import wasmUrl from './wasm/ort-wasm-simd-threaded.jsep.wasm?url'
import mjsUrl from './wasm/ort-wasm-simd-threaded.jsep.mjs?url'

export const ORT_WASM_PATHS: { wasm: string; mjs: string } = {
  wasm: new URL(wasmUrl, import.meta.url).href,
  mjs: new URL(mjsUrl, import.meta.url).href
}
