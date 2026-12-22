/**
 * Local static server for the packaged renderer.
 *
 * In production the UI is served from http://127.0.0.1:<random> instead of
 * file:// so that Web Workers, WASM (Transformers.js), the Cache API (model
 * files) and blob: audio all behave like a normal secure web origin.
 * The server binds to 127.0.0.1 only, serves only files below out/renderer,
 * and sets a restrictive CSP on every response.
 */
import http from 'node:http'
import { createReadStream, existsSync, statSync } from 'node:fs'
import path from 'node:path'
import type { Server } from 'node:http'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json'
}

export const RENDERER_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "connect-src 'self' blob: data: https://huggingface.co https://*.hf.co https://us.aws.cdn.hf.co https://eu.aws.cdn.hf.co https://cdn-lfs.huggingface.co https://cdn-lfs-us-1.huggingface.co https://cas-bridge.xethub.hf.co https://transfer.xethub.hf.co https://xetlint-test.xethub.hf.co",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "frame-src 'none'",
  'base-uri https://huggingface.co'
].join('; ')

export function startRendererServer(rendererDir: string): Promise<{ server: Server; url: string }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain' })
        res.end('Method not allowed')
        return
      }
      const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0])
      const safe = path.normalize(urlPath).replace(/^([/\\])+/, '')
      let filePath = path.join(rendererDir, safe)
      if (!filePath.startsWith(rendererDir)) {
        res.writeHead(403, { 'Content-Type': 'text/plain' })
        res.end('Forbidden')
        return
      }
      try {
        if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
          // SPA-ish fallback: unknown paths get index.html
          filePath = path.join(rendererDir, 'index.html')
        }
        const ext = path.extname(filePath).toLowerCase()
        const mime = MIME[ext] ?? 'application/octet-stream'
        res.writeHead(200, {
          'Content-Type': mime,
          'Content-Security-Policy': RENDERER_CSP,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-cache'
        })
        if (req.method === 'HEAD') {
          res.end()
          return
        }
        createReadStream(filePath)
          .on('error', () => {
            res.destroy()
          })
          .pipe(res)
      } catch {
        res.writeHead(500, { 'Content-Type': 'text/plain' })
        res.end('Internal error')
      }
    })
    server.on('error', reject)
    // Bind localhost only, random free port.
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr !== null ? addr.port : 0
      resolve({ server, url: `http://127.0.0.1:${port}` })
    })
  })
}
