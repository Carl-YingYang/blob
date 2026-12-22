/**
 * Downloader — user-initiated model/asset downloads with:
 * resume (HTTP Range on a .part file), SHA-256 checksum verification,
 * per-file + overall progress, cancel, retry, free-disk-space check and a
 * strict host allowlist (local-only network guard).
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { StatsFs } from 'node:fs'

/** Hosts Blob is allowed to download from (model/asset downloads only). */
export const ALLOWED_HOSTS = [
  'huggingface.co',
  'cdn-lfs.huggingface.co',
  'cdn-lfs-us-1.huggingface.co',
  'cdn-lfs-us-2.huggingface.co',
  // HF's xet storage CDN (large LFS files redirect here):
  'us.aws.cdn.hf.co',
  'eu.aws.cdn.hf.co',
  'cas-bridge.xethub.hf.co',
  'transfer.xethub.hf.co',
  'cas-server.xethub.hf.co',
  'ollama.com',
  'registry.ollama.ai',
  'github.com',
  'objects.githubusercontent.com'
]

export function assertAllowedUrl(rawUrl: string): void {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new Error(`Invalid download URL: ${rawUrl}`)
  }
  const host = url.hostname.toLowerCase()
  const isLoopback = host === '127.0.0.1' || host === 'localhost'
  // Loopback (dev/test stubs and local servers) is exempt; everything remote
  // must be HTTPS AND on the allowlist.
  if (isLoopback) return
  if (url.protocol !== 'https:') throw new Error('Only HTTPS downloads are allowed.')
  const ok = ALLOWED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))
  if (!ok) throw new Error(`Blocked download host (not in the allowlist): ${url.hostname}`)
}

/** Free-disk check with an injectable statfs so tests can fake it. */
export function checkFreeDisk(
  dir: string,
  neededBytes: number,
  statfsFn: (p: string, cb: (err: NodeJS.ErrnoException | null, stats: StatsFs) => void) => void = fs.statfs
): Promise<{ ok: boolean; freeBytes: number }> {
  return new Promise((resolve) => {
    statfsFn(dir, (err, stats) => {
      if (err || typeof stats.bavail !== 'number' || typeof stats.bsize !== 'number') {
        // Cannot know — allow but treat as unlimited (download will fail honestly if disk fills).
        resolve({ ok: true, freeBytes: Number.MAX_SAFE_INTEGER })
        return
      }
      const free = stats.bavail * stats.bsize
      resolve({ ok: free >= neededBytes, freeBytes: free })
    })
  })
}

export interface DownloadProgress {
  fileId: string
  url: string
  dest: string
  loaded: number
  total: number
  percent: number
  resumed?: boolean
}

export interface DownloadOptions {
  fileId: string
  url: string
  dest: string
  sha256?: string
  expectedSize?: number
  onProgress?: (p: DownloadProgress) => void
  signal?: AbortSignal
  fetchFn?: typeof fetch
  statfsFn?: (p: string, cb: (err: NodeJS.ErrnoException | null, stats: StatsFs) => void) => void
}

export interface DownloadResult {
  fileId: string
  dest: string
  bytes: number
  resumed: boolean
  sha256: string
}

/** Download one file to dest with resume + checksum. Throws on failure/cancel. */
export async function downloadFile(opts: DownloadOptions): Promise<DownloadResult> {
  assertAllowedUrl(opts.url)
  const { fileId, url, dest, onProgress, signal, sha256, expectedSize } = opts
  const fetchFn = opts.fetchFn ?? fetch
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  const partPath = `${dest}.part`

  let existing = 0
  let resumed = false
  try {
    existing = fs.statSync(partPath).size
  } catch {
    existing = 0
  }

  // If a finished file is already there with the right checksum, skip.
  if (fs.existsSync(dest)) {
    if (sha256) {
      const existingHash = await sha256File(dest)
      if (existingHash === sha256) {
        return { fileId, dest, bytes: fs.statSync(dest).size, resumed: false, sha256: existingHash }
      }
    } else if (expectedSize && fs.statSync(dest).size === expectedSize) {
      return { fileId, dest, bytes: expectedSize, resumed: false, sha256: '' }
    }
    // Wrong file: start over.
    fs.rmSync(dest, { force: true })
  }

  // Disk space check: needed = remaining + headroom.
  if (expectedSize) {
    const { ok, freeBytes } = await checkFreeDisk(path.dirname(dest), expectedSize, opts.statfsFn)
    if (!ok) {
      throw new Error(
        `Not enough free disk space. Blob needs about ${Math.ceil(expectedSize / 1e6)} MB and only ${Math.floor(freeBytes / 1e6)} MB is free.`
      )
    }
  }

  if (signal?.aborted) throw new Error('Cancelled')

  const headers: Record<string, string> = {}
  if (existing > 0) {
    headers.Range = `bytes=${existing}-`
    resumed = true
  }
  let res: Response
  try {
    res = await fetchFn(url, { headers, redirect: 'follow', signal })
  } catch (err) {
    if (signal?.aborted) throw new Error('Cancelled')
    throw err
  }
  if (!res.ok || !res.body) {
    // A 416 with a finished .part file means it is complete.
    if (res.status === 416 && existing > 0 && (!expectedSize || existing === expectedSize)) {
      return finalize(partPath, dest, fileId, sha256)
    }
    fs.rmSync(partPath, { force: true })
    throw new Error(`Download failed (HTTP ${res.status})`)
  }

  const canResume = resumed && (res.status === 206 || res.headers.get('content-range'))
  if (!canResume && res.status === 206) {
    // Server ignored Range and returned 206 without content-range — treat as full.
    existing = 0
    resumed = false
  }
  const contentLength = Number(res.headers.get('content-length') ?? 0)
  const total = canResume && contentLength > 0 ? existing + contentLength : expectedSize || contentLength || 0
  let loaded = canResume ? existing : 0

  const hash = crypto.createHash('sha256')
  const file = fs.openSync(partPath, canResume ? 'a' : 'w')
  try {
    const reader = (res.body as ReadableStream).getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        const buf = Buffer.from(value)
        fs.writeSync(file, buf, 0, buf.length)
        hash.update(buf)
        loaded += buf.length
        onProgress?.({
          fileId,
          url,
          dest,
          loaded,
          total: total || loaded,
          percent: total > 0 ? Math.min(100, Math.round((loaded / total) * 1000) / 10) : 0,
          resumed
        })
      }
    } catch (err) {
      if (signal?.aborted) throw new Error('Cancelled')
      throw err
    }
  } finally {
    fs.closeSync(file)
  }

  if (signal?.aborted) throw new Error('Cancelled') // .part stays for resume
  const actualSize = fs.statSync(partPath).size
  if (expectedSize && actualSize !== expectedSize) {
    throw new Error(`Download is incomplete (${actualSize} of ${expectedSize} bytes). Press retry to resume.`)
  }
  return finalize(partPath, dest, fileId, sha256, loaded, resumed)
}

async function finalize(
  partPath: string,
  dest: string,
  fileId: string,
  sha256?: string,
  loaded?: number,
  resumed?: boolean
): Promise<DownloadResult> {
  const digest = await sha256File(partPath)
  if (sha256 && digest !== sha256) {
    fs.rmSync(partPath, { force: true })
    throw new Error('The downloaded file failed its integrity check (checksum mismatch). Press retry to download again.')
  }
  fs.renameSync(partPath, dest)
  return {
    fileId,
    dest,
    bytes: loaded ?? fs.statSync(dest).size,
    resumed: resumed ?? false,
    sha256: digest
  }
}

export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256')
    fs.createReadStream(file)
      .on('data', (d: unknown) => h.update(d as Buffer))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')))
  })
}
