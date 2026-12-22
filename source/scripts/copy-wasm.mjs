/**
 * Copies the ONNX Runtime wasm runtime files from node_modules into the
 * renderer's public dir so inference works offline (no CDN at runtime).
 * Run automatically before builds: node scripts/copy-wasm.mjs
 */
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
// onnxruntime-web does not export ./package.json, resolve directly.
const src = path.join(root, 'node_modules', 'onnxruntime-web', 'dist')
const dest = path.join(root, 'src/renderer/public/wasm')

fs.mkdirSync(dest, { recursive: true })
const files = fs.readdirSync(src).filter((f) => f.endsWith('.wasm') || (f.startsWith('ort-') && f.endsWith('.mjs')))
for (const f of files) {
  fs.copyFileSync(path.join(src, f), path.join(dest, f))
}
console.log(`copied ${files.length} ORT runtime files -> ${dest}`)
