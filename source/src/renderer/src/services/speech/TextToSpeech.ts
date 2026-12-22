/**
 * Text-to-speech service. Wraps a Web Worker running kokoro-js.
 * Lazy loading, replaceable interface, local playback only.
 */
import type { TtsWorkerOutbound } from '../../workers/tts.worker'

export interface TtsProgress {
  file: string
  loaded: number
  total: number
  percent: number
}

type TtsState = 'idle' | 'loading' | 'ready' | 'error'

export interface TtsEvents {
  onState?: (state: TtsState, error?: string) => void
  onProgress?: (overallPercent: number) => void
  onSpeakingChange?: (speaking: boolean) => void
}

export class TextToSpeech {
  private worker: Worker | null = null
  private files = new Map<string, TtsProgress>()
  private events: TtsEvents = {}
  private audio: HTMLAudioElement | null = null
  private currentUrl: string | null = null
  private pendingGenerate: Map<string, (wav: ArrayBuffer | Error) => void> = new Map()
  state: TtsState = 'idle'
  voices: string[] = []

  configure(events: TtsEvents): void {
    this.events = events
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker
    const worker = new Worker(new URL('../../workers/tts.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent) => this.handleMessage(e.data as TtsWorkerOutbound)
    worker.onerror = (err) => {
      this.state = 'error'
      this.events.onState?.('error', err.message || 'TTS worker crashed')
    }
    this.worker = worker
    return worker
  }

  private handleMessage(msg: TtsWorkerOutbound): void {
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
          this.events.onProgress?.(allTotal > 0 ? Math.round((allLoaded / allTotal) * 100) : 0)
        }
        break
      }
      case 'ready': {
        this.state = 'ready'
        this.voices = msg.voices ?? []
        this.events.onState?.('ready')
        break
      }
      case 'error': {
        const id = msg.requestId
        const pending = id ? this.pendingGenerate.get(id) : undefined
        if (pending && id) {
          this.pendingGenerate.delete(id)
          pending(new Error(msg.message ?? 'Unknown TTS error'))
        } else {
          this.state = 'error'
          this.events.onState?.('error', msg.message)
        }
        break
      }
      case 'audio': {
        if (!msg.requestId || !msg.wav) break
        const resolve = this.pendingGenerate.get(msg.requestId)
        this.pendingGenerate.delete(msg.requestId)
        resolve?.(msg.wav)
        break
      }
    }
  }

  /** Preload the model (user-initiated). */
  async load(): Promise<string[]> {
    if (this.state === 'ready') return this.voices
    const worker = this.ensureWorker()
    if (this.state === 'loading') {
      // Wait for the same load to finish.
      return new Promise((resolve, reject) => {
        const timer = window.setInterval(() => {
          if (this.state === 'ready') {
            window.clearInterval(timer)
            resolve(this.voices)
          } else if (this.state === 'error') {
            window.clearInterval(timer)
            reject(new Error('TTS failed to load'))
          }
        }, 200)
      })
    }
    this.state = 'loading'
    this.events.onState?.('loading')
    return new Promise((resolve, reject) => {
      const onMsg = (e: MessageEvent): void => {
        const msg = e.data as TtsWorkerOutbound
        if (msg.type === 'ready') {
          worker.removeEventListener('message', onMsg)
          resolve(msg.voices ?? [])
        } else if (msg.type === 'error') {
          worker.removeEventListener('message', onMsg)
          this.state = 'error'
          this.events.onState?.('error', msg.message)
          reject(new Error(msg.message))
        }
      }
      worker.addEventListener('message', onMsg)
      worker.postMessage({ type: 'load' })
    })
  }

  /** Generate speech locally and play it. Resolves when playback ends. */
  async speak(text: string, voice: string, speed: number, requestId: string): Promise<void> {
    const wav = await this.generateWav(text, voice, speed, requestId)
    await this.playWav(wav)
  }

  /** Generate speech locally WITHOUT playing it (returns WAV bytes). */
  async generateWav(text: string, voice: string, speed: number, requestId: string): Promise<ArrayBuffer> {
    const worker = this.ensureWorker()
    return new Promise<ArrayBuffer>((resolve, reject) => {
      this.pendingGenerate.set(requestId, (result) => {
        if (result instanceof Error) reject(result)
        else resolve(result)
      })
      worker.postMessage({ type: 'generate', requestId, text, voice, speed })
    })
  }

  private playWav(wav: ArrayBuffer): Promise<void> {
    return new Promise((resolve) => {
      this.stopPlayback()
      const blob = new Blob([wav], { type: 'audio/wav' })
      this.currentUrl = URL.createObjectURL(blob)
      const audio = new Audio(this.currentUrl)
      this.audio = audio
      this.events.onSpeakingChange?.(true)
      const done = (): void => {
        this.events.onSpeakingChange?.(false)
        URL.revokeObjectURL(this.currentUrl ?? '')
        this.currentUrl = null
        this.audio = null
        resolve()
      }
      audio.onended = done
      audio.onerror = done
      void audio.play()
    })
  }

  stopPlayback(): void {
    if (this.audio) {
      this.audio.pause()
      this.audio.onended = null
      this.audio.onerror = null
    }
    if (this.currentUrl) {
      URL.revokeObjectURL(this.currentUrl)
      this.currentUrl = null
    }
    this.audio = null
    this.events.onSpeakingChange?.(false)
  }

  isModelReady(): boolean {
    return this.state === 'ready'
  }

  dispose(): void {
    this.stopPlayback()
    this.worker?.terminate()
    this.worker = null
    this.state = 'idle'
  }
}
