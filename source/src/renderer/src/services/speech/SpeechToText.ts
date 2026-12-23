/**
 * Speech-to-text service (v0.5 live dictation). Wraps a Web Worker running
 * Transformers.js Whisper. Lazy: the model loads only when the user first
 * needs transcription or explicitly downloads the model.
 *
 * v0.5 additions:
 * - `transcribeWindow(sessionId, seq, samples)` — one rolling window of a
 *   live dictation session. Results travel back with sessionId+seq so stale
 *   results are dropped. A bounded internal queue (max 2 waiting jobs) keeps
 *   inference from accumulating a backlog: when full, the OLDEST queued
 *   window is dropped (its span is re-covered by the next window or the
 *   final pass) and a `onWindowDropped` diagnostic fires.
 * - Legacy `transcribe()` (full recording) kept for the smoke screen.
 */
import type { SttLanguage } from '@shared/types'
import type { SttWorkerOutbound } from '../../workers/sttProtocol'

export interface SttProgress {
  file: string
  loaded: number
  total: number
  percent: number
}

type SttState = 'idle' | 'loading' | 'ready' | 'error'

export interface SttEvents {
  onState?: (state: SttState, error?: string) => void
  onProgress?: (files: Map<string, SttProgress>, overallPercent: number) => void
  /** Bounded-queue backpressure fired for each dropped window. */
  onWindowDropped?: (sessionId: string, seq: number) => void
}

/** Max windows waiting while one inference runs (incl. the running one). */
const MAX_QUEUED_WINDOWS = 2

interface WindowJob {
  sessionId: string
  seq: number
  samples: Float32Array
  resolve: (text: string) => void
  reject: (err: Error) => void
}

export class SpeechToText {
  private worker: Worker | null = null
  private pending: ((result: string | Error) => void) | null = null
  private windowJobs: WindowJob[] = []
  private files = new Map<string, SttProgress>()
  private events: SttEvents = {}
  private language: SttLanguage = 'auto'
  state: SttState = 'idle'

  configure(events: SttEvents): () => void {
    this.events = events
    return () => {
      this.events = {}
    }
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker
    const worker = new Worker(new URL('../../workers/stt.worker.ts', import.meta.url), {
      type: 'module'
    })
    worker.onmessage = (e: MessageEvent) => {
      this.handleMessage(e.data as SttWorkerOutbound)
    }
    worker.onerror = (err) => {
      this.state = 'error'
      this.events.onState?.('error', err.message || 'Speech worker crashed')
      const resolve = this.pending
      this.pending = null
      resolve?.(new Error(err.message || 'Speech worker crashed'))
      const jobs = this.windowJobs
      this.windowJobs = []
      for (const job of jobs) job.reject(new Error(err.message || 'Speech worker crashed'))
    }
    this.worker = worker
    return worker
  }

  private handleMessage(msg: SttWorkerOutbound): void {
    switch (msg.type) {
      case 'load-progress': {
        const file = msg.file
        const loaded = msg.loaded ?? 0
        const total = msg.total ?? 0
        if (file && total > 0) {
          this.files.set(file, { file, loaded, total, percent: Math.round((loaded / total) * 100) })
          let allLoaded = 0
          let allTotal = 0
          for (const f of this.files.values()) {
            allLoaded += f.loaded
            allTotal += f.total
          }
          this.events.onProgress?.(this.files, allTotal > 0 ? Math.round((allLoaded / allTotal) * 100) : 0)
        }
        break
      }
      case 'ready': {
        this.state = 'ready'
        this.events.onState?.('ready')
        break
      }
      case 'error': {
        if (msg.sessionId) {
          const idx = this.windowJobs.findIndex(
            (j) => j.sessionId === msg.sessionId && (msg.seq === undefined || j.seq === msg.seq)
          )
          if (idx >= 0) {
            const [job] = this.windowJobs.splice(idx, 1)
            job.reject(new Error(msg.message ?? 'Unknown speech error'))
          }
          break
        }
        if (this.pending) {
          const resolve = this.pending
          this.pending = null
          resolve(new Error(msg.message ?? 'Unknown speech error'))
        } else {
          this.state = 'error'
          this.events.onState?.('error', msg.message)
        }
        break
      }
      case 'window-transcript': {
        const idx = this.windowJobs.findIndex((j) => j.sessionId === msg.sessionId && j.seq === msg.seq)
        if (idx >= 0) {
          const [job] = this.windowJobs.splice(idx, 1)
          job.resolve(msg.text ?? '')
        }
        // Unknown sessionId/seq → stale result from a cancelled session: dropped.
        break
      }
      case 'transcript': {
        const resolve = this.pending
        this.pending = null
        resolve?.(msg.text ?? '')
        break
      }
    }
  }

  setLanguage(language: SttLanguage): void {
    this.language = language
    if (this.state === 'ready') {
      // Language applies per inference call; nothing to reload.
    }
  }

  /** Preload the model (user-initiated). Resolves when ready. Safe to call twice. */
  async load(): Promise<void> {
    const worker = this.ensureWorker()
    if (this.state === 'ready') return
    if (this.state !== 'loading') {
      this.state = 'loading'
      this.events.onState?.('loading')
      worker.postMessage({ type: 'load', language: this.language })
    }
    // Wait (shared by concurrent callers) for the state to settle.
    await new Promise<void>((resolve, reject) => {
      const timer = window.setInterval(() => {
        if (this.state === 'ready') {
          window.clearInterval(timer)
          resolve()
        } else if (this.state === 'error') {
          window.clearInterval(timer)
          reject(new Error('Speech model failed to load'))
        }
      }, 150)
    })
  }

  /**
   * Transcribe one live-dictation window. Serialized + backpressured:
   * at most MAX_QUEUED_WINDOWS jobs exist; when full the OLDEST is dropped
   * (never the newest — recent audio matters more).
   */
  async transcribeWindow(sessionId: string, seq: number, samples: Float32Array): Promise<string> {
    if (this.state !== 'ready') await this.load()
    const worker = this.ensureWorker()
    if (this.windowJobs.length >= MAX_QUEUED_WINDOWS) {
      const [dropped] = this.windowJobs.splice(0, 1)
      this.events.onWindowDropped?.(dropped.sessionId, dropped.seq)
      dropped.reject(new Error('window-dropped-backpressure'))
    }
    return new Promise<string>((resolve, reject) => {
      this.windowJobs.push({ sessionId, seq, samples, resolve, reject })
      worker.postMessage({ type: 'transcribe-window', sessionId, seq, audio: samples.slice() })
    })
  }

  /** Legacy: transcribe a complete recording. Rejects with Error on failure. */
  async transcribe(samples: Float32Array): Promise<string> {
    if (this.state !== 'ready') await this.load()
    const worker = this.ensureWorker()
    return new Promise<string>((resolve, reject) => {
      this.pending = (result) => {
        if (result instanceof Error) reject(result)
        else resolve(result)
      }
      // Copy: transfer would detach the caller's buffer mid-UI.
      worker.postMessage({ type: 'transcribe', audio: samples.slice() })
    })
  }

  isModelReady(): boolean {
    return this.state === 'ready'
  }

  dispose(): void {
    this.worker?.terminate()
    this.worker = null
    this.state = 'idle'
    const jobs = this.windowJobs
    this.windowJobs = []
    for (const job of jobs) job.reject(new Error('Speech worker disposed'))
  }
}
