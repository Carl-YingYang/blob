/**
 * Blob LLM worker — runs in an Electron utilityProcess.
 * Owns the llama.cpp engine (node-llama-cpp, MIT) so the model NEVER lives in
 * the renderer. Talks to the main process over a small JSON message protocol.
 *
 * Protocol (main -> worker):
 *   { type: 'load', modelPath, gpuLayers? }
 *   { type: 'prompt', id, systemPrompt, history: [{role, content}][], text, personality }
 *   { type: 'stop', id }
 *   { type: 'unload' }
 *   { type: 'ping' }
 * Protocol (worker -> main):
 *   { type: 'loading', stage, statusText? }
 *   { type: 'ready', contextSize }
 *   { type: 'chunk', id, text }
 *   { type: 'done', id, tokensPerSecond? }
 *   { type: 'error', id?, message }
 *   { type: 'unloaded' }
 *   { type: 'pong', info }
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

type Outbound = Record<string, unknown>

let llama: any = null
let model: any = null
let context: any = null
let session: any = null
const activeRequests = new Map<string, AbortController>()

function send(msg: Outbound): void {
  ;(process as any).parentPort.postMessage(msg)
}

/** Qwen3 hybrid reasoning: force the fast non-thinking mode for chat replies. */
export const NO_THINK_SUFFIX = '/no_think'

/**
 * Defensive filter: even with /no_think some prompts leak <think> blocks.
 * Strips them from the visible stream (buffered until the tag closes).
 */
export class ThinkFilter {
  private buffer = ''
  private inThink = false

  /** If the buffer ends with a PREFIX of a tag, hold it back for the next chunk. */
  private static holdbackTail(buf: string): { emit: string; keep: string } {
    for (const tag of ['<think>', '</think>']) {
      for (let len = Math.min(tag.length - 1, buf.length); len > 0; len--) {
        if (buf.endsWith(tag.slice(0, len))) {
          return { emit: buf.slice(0, buf.length - len), keep: buf.slice(buf.length - len) }
        }
      }
    }
    return { emit: buf, keep: '' }
  }

  push(chunk: string): string {
    this.buffer += chunk
    let out = ''
    for (;;) {
      if (!this.inThink) {
        const open = this.buffer.indexOf('<think>')
        if (open === -1) break
        out += this.buffer.slice(0, open)
        this.buffer = this.buffer.slice(open + 7)
        this.inThink = true
      } else {
        const close = this.buffer.indexOf('</think>')
        if (close === -1) {
          // Still inside a think block; keep buffering (bounded).
          if (this.buffer.length > 16384) this.buffer = ''
          return out
        }
        this.buffer = this.buffer.slice(close + 8)
        this.inThink = false
      }
    }
    const { emit, keep } = ThinkFilter.holdbackTail(this.buffer)
    this.buffer = keep
    return out + emit
  }

  flush(): string {
    const rest = this.inThink ? '' : this.buffer
    this.buffer = ''
    return rest
  }
}

async function ensureLlama(): Promise<any> {
  if (llama) return llama
  const mod: any = await import('node-llama-cpp')
  llama = await mod.getLlama({ logLevel: mod.LogLevel?.error ?? 'error' })
  return llama
}

async function loadModel(modelPath: string, gpuLayers: number | 'auto'): Promise<void> {
  const l = await ensureLlama()
  send({ type: 'loading', stage: 'model' })
  model = await l.loadModel({ modelPath, gpuLayers })
  send({ type: 'loading', stage: 'context' })
  context = await model.createContext({ contextSize: 4096 })
  const mod: any = await import('node-llama-cpp')
  session = new mod.LlamaChatSession({ contextSequence: context.getSequence() })
  send({ type: 'ready', contextSize: 4096 })
}

/**
 * Stateless prompting: rebuild the chat history from scratch for every
 * request so Stop/Retry/Clear never leave stale state in the engine.
 */
async function runPrompt(msg: {
  id: string
  systemPrompt: string
  history: { role: 'user' | 'assistant'; content: string }[]
  text: string
  maxTokens?: number
}): Promise<void> {
  if (!session) {
    send({ type: 'error', id: msg.id, message: 'The language model is not loaded yet.' })
    return
  }
  const mod: any = await import('node-llama-cpp')
  const history: any[] = [{ type: 'system', text: msg.systemPrompt }]
  for (const m of msg.history.slice(-20)) {
    history.push(m.role === 'user' ? { type: 'user', text: m.content } : { type: 'model', response: [m.content] })
  }
  session.setChatHistory(history)

  const controller = new AbortController()
  activeRequests.set(msg.id, controller)
  const filter = new ThinkFilter()
  const started = Date.now()
  let produced = 0
  try {
    await session.prompt(`${msg.text} ${NO_THINK_SUFFIX}`.trim(), {
      signal: controller.signal,
      maxTokens: msg.maxTokens ?? 512,
      temperature: 0.7,
      onTextChunk: (chunk: string) => {
        const visible = filter.push(chunk)
        if (visible.length > 0) {
          produced += visible.length
          send({ type: 'chunk', id: msg.id, text: visible })
        }
      }
    })
    const tail = filter.flush()
    if (tail.length > 0) send({ type: 'chunk', id: msg.id, text: tail })
    const elapsed = (Date.now() - started) / 1000
    send({
      type: 'done',
      id: msg.id,
      tokensPerSecond: elapsed > 0.5 && produced > 0 ? Math.round((produced / 4) / elapsed * 10) / 10 : undefined
    })
  } catch (err) {
    if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
      const tail = filter.flush()
      if (tail.length > 0) send({ type: 'chunk', id: msg.id, text: tail })
      send({ type: 'done', id: msg.id, aborted: true })
      return
    }
    send({ type: 'error', id: msg.id, message: err instanceof Error ? err.message : String(err) })
  } finally {
    activeRequests.delete(msg.id)
    void mod
  }
}

async function unload(): Promise<void> {
  try {
    for (const c of activeRequests.values()) c.abort()
    activeRequests.clear()
    session?.dispose?.()
    await context?.dispose?.()
    await model?.dispose?.()
  } catch {
    /* already disposed */
  }
  session = null
  context = null
  model = null
  send({ type: 'unloaded' })
}

if (process.parentPort) {
process.parentPort.on('message', (e: any) => {
  const msg = e.data ?? e
  switch (msg.type) {
    case 'ping':
      send({ type: 'pong', loaded: Boolean(model) })
      break
    case 'load':
      loadModel(msg.modelPath, msg.gpuLayers ?? 0).catch((err: Error) => {
        send({ type: 'error', message: `Could not load the model: ${err.message}` })
      })
      break
    case 'prompt':
      void runPrompt(msg)
      break
    case 'stop':
      activeRequests.get(msg.id)?.abort()
      break
    case 'unload':
      void unload()
      break
  }
})

send({ type: 'boot' })
}
