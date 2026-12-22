/**
 * Copies the ONNX Runtime wasm runtime files from node_modules into the
 * renderer's SOURCE tree (src/renderer/src/workers/wasm/) so the workers can
 * import them with Vite `?url` (see src/renderer/src/workers/ortWasmUrls.ts).
 *
 * Why source-managed instead of /public: Vite refuses to serve /public files
 * as ES modules (HTTP 500 "should not be imported from source code"), which
 * broke ONNX's dynamic import of the .mjs loader in dev. Source-managed
 * `?url` assets work in dev, in the production build, and in the packaged app.
 * Run automatically on postinstall: node scripts/copy-wasm.mjs
 */
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
// onnxruntime-web does not export ./package.json, resolve directly.
const src = path.join(root, 'node_modules', 'onnxruntime-web', 'dist')
const dest = path.join(root, 'src/renderer/src/workers/wasm')
const legacyPublicWasm = path.join(root, 'src/renderer/public/wasm')
const legacyPublicDir = path.join(root, 'src/renderer/public')

fs.mkdirSync(dest, { recursive: true })
const files = fs.readdirSync(src).filter((f) => f.endsWith('.wasm') || (f.startsWith('ort-') && f.endsWith('.mjs')))
for (const f of files) {
  fs.copyFileSync(path.join(src, f), path.join(dest, f))
}
// v0.2 kept the files under public/ — clean that up when present (best effort).
try {
  if (fs.existsSync(legacyPublicWasm)) {
    fs.rmSync(legacyPublicWasm, { recursive: true, force: true })
  }
  if (fs.existsSync(legacyPublicDir) && fs.readdirSync(legacyPublicDir).length === 0) {
    fs.rmdirSync(legacyPublicDir)
  }
} catch {
  /* cleanup is best-effort; never fail the install over it */
}
console.log(`copied ${files.length} ORT runtime files -> ${dest}`)
