/**
 * Downloader tests: allowlist, disk-space check, resume (Range), checksum
 * verification, cancel — all against a stub HTTP server.
 */
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import type { StatsFs } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertAllowedUrl, checkFreeDisk, downloadFile } from '../src/main/services/downloader'

let server: http.Server
let baseUrl = ''
let dir = ''
const PAYLOAD = 'A'.repeat(50_000) + 'B'.repeat(30_000) // 80 KB
const PAYLOAD_SHA = crypto.createHash('sha256').update(PAYLOAD).digest('hex')

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blob-dl-'))
  server = http.createServer((req, res) => {
    const range = req.headers.range as string | undefined
    const url = req.url ?? ''
    if (url.startsWith('/bad')) {
      res.writeHead(404)
      res.end()
      return
    }
    if (url.startsWith('/slow')) {
      // Stream in 10 KB chunks with small delays so mid-download cancel works.
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(PAYLOAD.length) })
      let sent = 0
      const timer = setInterval(() => {
        const chunk = PAYLOAD.slice(sent, sent + 10_000)
        res.write(chunk)
        sent += 10_000
        if (sent >= PAYLOAD.length) {
          clearInterval(timer)
          res.end()
        }
      }, 25)
      req.on('close', () => clearInterval(timer))
      return
    }
    if (range) {
      const m = /bytes=(\d+)-/.exec(range)
      const start = m ? Number(m[1]) : 0
      res.writeHead(206, { 'Content-Type': 'application/octet-stream' })
      res.end(PAYLOAD.slice(start))
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(PAYLOAD.length) })
    res.end(PAYLOAD)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`
})

afterAll(() => {
  server.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('download allowlist', () => {
  it('allows the official hosts', () => {
    expect(() =>
      assertAllowedUrl('https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/main/Qwen3-0.6B-Q4_K_M.gguf')
    ).not.toThrow()
    expect(() => assertAllowedUrl('https://us.aws.cdn.hf.co/xet-bridge/file')).not.toThrow()
    expect(() => assertAllowedUrl('https://cdn-lfs-us-1.huggingface.co/f')).not.toThrow()
  })

  it('blocks everything else, non-https and garbage', () => {
    expect(() => assertAllowedUrl('https://evil.example.com/model.gguf')).toThrow(/allowlist/)
    expect(() => assertAllowedUrl('http://huggingface.co/f')).toThrow(/HTTPS/)
    expect(() => assertAllowedUrl('not a url')).toThrow()
    expect(() => assertAllowedUrl('https://sub.evil.huggingface.co.attacker.com/f')).toThrow(/allowlist/)
  })
})

describe('free disk check', () => {
  const fakeStats = (free: number) => (_dir: string, cb: (e: null, s: StatsFs) => void) =>
    cb(null, { bavail: free / 4096, bsize: 4096 } as unknown as StatsFs)

  it('passes with plenty of space', async () => {
    const r = await checkFreeDisk('/tmp', 1000, fakeStats(1_000_000))
    expect(r.ok).toBe(true)
  })

  it('fails when space is short', async () => {
    const r = await checkFreeDisk('/tmp', 1000, fakeStats(500))
    expect(r.ok).toBe(false)
  })

  it('treats statfs errors as unknown (allowed, honest download errors later)', async () => {
    const r = await checkFreeDisk('/tmp', 1000, (_dir, cb) => cb(new Error('no statfs') as never, null as never))
    expect(r.ok).toBe(true)
  })
})

describe('downloadFile', () => {
  it('downloads a full file and verifies the checksum', async () => {
    const dest = path.join(dir, 'model.gguf')
    const result = await downloadFile({
      fileId: 't1',
      url: `${baseUrl}/ok.gguf`,
      dest,
      sha256: PAYLOAD_SHA,
      expectedSize: PAYLOAD.length
    })
    expect(result.bytes).toBe(PAYLOAD.length)
    expect(fs.readFileSync(dest, 'utf-8')).toBe(PAYLOAD)
  })

  it('rejects a wrong checksum and removes the partial file', async () => {
    const dest = path.join(dir, 'bad-checksum.gguf')
    await expect(
      downloadFile({ fileId: 't2', url: `${baseUrl}/ok.gguf`, dest, sha256: 'f'.repeat(64) })
    ).rejects.toThrow(/integrity/)
    expect(fs.existsSync(dest)).toBe(false)
  })

  it('resumes from a partial .part file using Range', async () => {
    const dest = path.join(dir, 'resume.gguf')
    const partPath = `${dest}.part`
    fs.writeFileSync(partPath, PAYLOAD.slice(0, 10_000), 'utf-8')
    const result = await downloadFile({ fileId: 't3', url: `${baseUrl}/resume.gguf`, dest })
    expect(result.resumed).toBe(true)
    expect(fs.readFileSync(dest, 'utf-8')).toBe(PAYLOAD)
    expect(fs.existsSync(partPath)).toBe(false)
  })

  it('keeps the .part file when cancelled, so retry resumes', async () => {
    const dest = path.join(dir, 'cancel.gguf')
    const controller = new AbortController()
    const promise = downloadFile({
      fileId: 't4',
      url: `${baseUrl}/slow-cancel.gguf`,
      dest,
      signal: controller.signal
    })
    await new Promise((r) => setTimeout(r, 150)) // let some bytes land
    controller.abort()
    await expect(promise).rejects.toThrow(/Cancelled/)
    expect(fs.existsSync(`${dest}.part`)).toBe(true)
    // Retry: resume to completion.
    const result = await downloadFile({ fileId: 't5', url: `${baseUrl}/slow-cancel.gguf`, dest })
    expect(result.resumed).toBe(true)
    expect(fs.readFileSync(dest, 'utf-8')).toBe(PAYLOAD)
  })

  it('reports honest failure for HTTP errors', async () => {
    await expect(downloadFile({ fileId: 't6', url: `${baseUrl}/bad`, dest: path.join(dir, 'x.gguf') })).rejects.toThrow(
      /HTTP 404/
    )
  })

  it('emits progress with percent', async () => {
    const events: { loaded: number; total: number; percent: number }[] = []
    await downloadFile({
      fileId: 't7',
      url: `${baseUrl}/progress.gguf`,
      dest: path.join(dir, 'progress.gguf'),
      onProgress: (p) => events.push({ loaded: p.loaded, total: p.total, percent: p.percent })
    })
    expect(events.length).toBeGreaterThan(0)
    expect(events[events.length - 1].percent).toBe(100)
    expect(events[0].total).toBe(PAYLOAD.length)
  })
})
