/**
 * LlmEngine — main-process wrapper around the LLM utility process.
 * The renderer never touches the model; it only sees chunks and states.
 */
import { utilityProcess } from 'electron'
import type { UtilityProcess } from 'electron'
import path from 'node:path'

export type LlmEngineState = 'idle' | 'loading' | 'ready'

export interface LlmChunk {
  requestId: string
  text: string
  done: boolean
  aborted?: boolean
  error?: string
  tokensPerSecond?: number
}

type ChunkHandler = (chunk: LlmChunk) => void

interface PendingPrompt {
  handler: ChunkHandler
}

export class LlmEngine {
  private proc: UtilityProcess | null = null
  private pending = new Map<string, PendingPrompt>()
  private readyWaiters: (() => void)[] = []
  private loadError: string | null = null
  state: LlmEngineState = 'idle'
  private stateListeners = new Set<(s: LlmEngineState, error?: string) => void>()

  onState(cb: (s: LlmEngineState, error?: string) => void): () => void {
    this.stateListeners.add(cb)
    return () => this.stateListeners.delete(cb)
  }

  private setState(s: LlmEngineState, error?: string): void {
    this.state = s
    if (error) this.loadError = error
    for (const cb of this.stateListeners) cb(s, error)
  }

  get lastError(): string | null {
    return this.loadError
  }

  get isLoaded(): boolean {
    return this.state === 'ready'
  }

  /** Resolve the worker script so it works both inside app.asar (dev + unpacked). */
  private workerPath(): string {
    const dev = path.join(__dirname, 'llm-worker.js')
    // Packaged: the worker is asar-unpacked so its ESM imports resolve on disk.
    const unpacked = dev.replace(`${path.sep}app.asar`, `${path.sep}app.asar.unpacked`)
    // eslint-disable-next-line no-constant-condition
    return require('fs').existsSync(unpacked) ? unpacked : dev
  }

  async load(modelPath: string, gpuLayers: number | 'auto' = 0): Promise<void> {
    if (this.state === 'ready') return
    if (this.state === 'loading') {
      await this.waitReady()
      return
    }
    this.setState('loading')
    this.loadError = null
    this.proc = utilityProcess.fork(this.workerPath(), [], {
      serviceName: 'blob-llm',
      stdio: 'ignore'
    })
    this.proc.on('message', (msg: Record<string, unknown>) => this.handleMessage(msg))
    this.proc.on('exit', () => {
      this.proc = null
      if (this.state !== 'idle') this.setState('idle')
    })
    this.proc.postMessage({ type: 'load', modelPath, gpuLayers })
    await this.waitReady()
  }

  private waitReady(): Promise<void> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('The language model took too long to load.'))
      }, 180_000)
      this.readyWaiters.push(() => {
        clearTimeout(timeout)
        if (this.state === 'ready') resolve()
        else reject(new Error(this.loadError ?? 'Model load failed'))
      })
    })
  }

  private handleMessage(msg: Record<string, unknown>): void {
    const type = msg.type as string
    if (type === 'boot') return
    if (type === 'ready') {
      this.setState('ready')
      const waiters = this.readyWaiters
      this.readyWaiters = []
      for (const w of waiters) w()
      return
    }
    if (type === 'loading') return // future: forward load progress to UI
    if (type === 'error') {
      const message = String(msg.message ?? 'Unknown model error')
      const id = msg.id as string | undefined
      if (id && this.pending.has(id)) {
        const p = this.pending.get(id)
        this.pending.delete(id)
        p?.handler({ requestId: id, text: '', done: true, error: message })
      } else {
        this.setState(this.state === 'loading' ? 'idle' : this.state, message)
        const waiters = this.readyWaiters
        this.readyWaiters = []
        for (const w of waiters) w()
      }
      return
    }
    if (type === 'chunk' || type === 'done') {
      const id = msg.id as string
      const p = this.pending.get(id)
      if (!p) return
      const text = type === 'chunk' ? String(msg.text ?? '') : ''
      const done = type === 'done'
      const aborted = done && msg.aborted === true
      p.handler({
        requestId: id,
        text,
        done,
        aborted,
        tokensPerSecond: msg.tokensPerSecond as number | undefined
      })
      if (done) this.pending.delete(id)
    }
  }

  async chat(
    requestId: string,
    systemPrompt: string,
    history: { role: 'user' | 'assistant'; content: string }[],
    text: string,
    handler: ChunkHandler,
    maxTokens?: number
  ): Promise<void> {
    if (this.state !== 'ready' || !this.proc) {
      handler({
        requestId,
        text: '',
        done: true,
        error: 'The language model is not ready yet. Open Setup & Health and download it.'
      })
      return
    }
    this.pending.set(requestId, { handler })
    this.proc.postMessage({ type: 'prompt', id: requestId, systemPrompt, history, text, maxTokens })
  }

  stop(requestId: string): void {
    this.proc?.postMessage({ type: 'stop', id: requestId })
  }

  unload(): void {
    if (this.proc) {
      this.proc.postMessage({ type: 'unload' })
      // Give the worker a moment to dispose, then hard-kill.
      setTimeout(() => {
        this.proc?.kill()
        this.proc = null
        this.setState('idle')
      }, 1500)
    }
  }
}
