/**
 * Speech-to-text service. Wraps a Web Worker running Transformers.js Whisper.
 * Lazy: the model loads only when the user first needs transcription or
 * explicitly downloads the model.
 */
import type { SttLanguage } from '@shared/types'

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
}

export class SpeechToText {
  private worker: Worker | null = null
  private pending: ((result: string | Error) => void) | null = null
  private files = new Map<string, SttProgress>()
  private events: SttEvents = {}
  private language: SttLanguage = 'auto'
  state: SttState = 'idle'

  configure(events: SttEvents): void {
    this.events = events
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker
    const worker = new Worker(new URL('../../workers/stt.worker.ts', import.meta.url), {
      type: 'module'
    })
    worker.onmessage = (e: MessageEvent) => {
      const msg = e.data as SttWorkerMessage
      this.handleMessage(msg)
    }
    worker.onerror = (err) => {
      this.state = 'error'
      this.events.onState?.('error', err.message || 'Speech worker crashed')
      const resolve = this.pending
      this.pending = null
      resolve?.(new Error(err.message || 'Speech worker crashed'))
    }
    this.worker = worker
    return worker
  }

  private handleMessage(msg: SttWorkerMessage): void {
    switch (msg.type) {
      case 'load-progress': {
        const file = msg.file
        const loaded = msg.loaded ?? 0
        const total = msg.total ?? 0
        if (file && total > 0) {
          this.files.set(file, {
            file,
            loaded,
            total,
            percent: Math.round((loaded / total) * 100)
          })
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
  }

  /** Preload the model (user-initiated). Resolves when ready. */
  async load(): Promise<void> {
    const worker = this.ensureWorker()
    if (this.state === 'ready') return
    this.state = 'loading'
    this.events.onState?.('loading')
    return new Promise((resolve, reject) => {
      const onMsg = (e: MessageEvent): void => {
        const msg = e.data as SttWorkerMessage
        if (msg.type === 'ready') {
          worker.removeEventListener('message', onMsg)
          resolve()
        } else if (msg.type === 'error') {
          worker.removeEventListener('message', onMsg)
          this.state = 'error'
          this.events.onState?.('error', msg.message)
          reject(new Error(msg.message))
        }
      }
      worker.addEventListener('message', onMsg)
      worker.postMessage({ type: 'load', language: this.language })
    })
  }

  /** Transcribe mono 16 kHz Float32 PCM. Rejects with Error on failure. */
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
  }
}

export interface SttWorkerMessage {
  type: 'load-progress' | 'ready' | 'error' | 'transcript'
  file?: string
  loaded?: number
  total?: number
  percent?: number
  message?: string
  text?: string
}
