/**
 * Ollama service — the only place Blob talks to the local LLM runtime.
 *
 * API shapes verified against the official docs on 2026-12-22:
 *  - https://docs.ollama.com/api/chat   (POST /api/chat, NDJSON stream)
 *  - https://docs.ollama.com/api/pull   (POST /api/pull, NDJSON progress)
 *  - https://docs.ollama.com/api/tags   (GET /api/tags)
 */

export interface OllamaChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface OllamaTagModel {
  name: string
  size?: number
  families?: string[]
}

export interface PullEvent {
  status?: string
  digest?: string
  total?: number
  completed?: number
  error?: string
}

export interface ChatStreamEvent {
  model?: string
  created_at?: string
  message?: { role: string; content?: string }
  done?: boolean
  done_reason?: string
}

const CONNECT_TIMEOUT_MS = 4000

export class OllamaUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OllamaUnavailableError'
  }
}

export function ollamaBaseUrl(override?: string): string {
  return override ?? process.env.BLOB_OLLAMA_URL ?? 'http://127.0.0.1:11434'
}

/** Parse a buffered NDJSON chunk into complete JSON lines. Handles partial lines. */
export function parseNdjson(buffer: string): { events: unknown[]; rest: string } {
  const events: unknown[] = []
  const lines = buffer.split('\n')
  const rest = lines.pop() ?? ''
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    try {
      events.push(JSON.parse(trimmed))
    } catch {
      // A malformed line must never crash the stream; skip it.
    }
  }
  return { events, rest }
}

/** GET /api/tags — null when the service is unreachable. */
export async function listModels(baseUrl?: string): Promise<OllamaTagModel[] | null> {
  try {
    const res = await fetch(`${ollamaBaseUrl(baseUrl)}/api/tags`, {
      signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS)
    })
    if (!res.ok) return null
    const data = (await res.json()) as { models?: OllamaTagModel[] }
    return Array.isArray(data.models) ? data.models : []
  } catch {
    return null
  }
}

export type OllamaStatusResult =
  | { status: 'ready'; models: OllamaTagModel[] }
  | { status: 'not-installed' }
  | { status: 'error' }

/** Connection probe used by onboarding and settings. */
export async function checkStatus(baseUrl?: string): Promise<OllamaStatusResult> {
  const models = await listModels(baseUrl)
  if (models === null) return { status: 'not-installed' }
  return { status: 'ready', models }
}

/**
 * POST /api/pull — streams real progress events from Ollama.
 * `onEvent` receives every parsed line (status / digest / total / completed).
 * Throws OllamaUnavailableError on connection failure and Error with the
 * server-provided message when the pull fails.
 */
export async function pullModel(
  model: string,
  onEvent: (event: PullEvent) => void,
  signal: AbortSignal,
  baseUrl?: string
): Promise<void> {
  let res: Response
  try {
    res = await fetch(`${ollamaBaseUrl(baseUrl)}/api/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, stream: true }),
      signal
    })
  } catch (err) {
    if (signal.aborted) return
    throw new OllamaUnavailableError(
      err instanceof Error ? `Cannot reach Ollama at ${ollamaBaseUrl(baseUrl)}: ${err.message}` : 'Cannot reach Ollama'
    )
  }
  if (!res.ok || res.body === null) {
    let detail = ''
    try {
      detail = await res.text()
    } catch { /* ignore */ }
    throw new Error(`Ollama pull failed (HTTP ${res.status})${detail ? `: ${detail.slice(0, 200)}` : ''}`)
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const { events, rest } = parseNdjson(buffer)
      buffer = rest
      for (const raw of events) {
        const event = raw as PullEvent
        if (typeof event.error === 'string' && event.error.length > 0) {
          throw new Error(event.error)
        }
        onEvent(event)
      }
    }
    const { events } = parseNdjson(`${buffer}\n`)
    for (const raw of events) {
      const event = raw as PullEvent
      if (typeof event.error === 'string' && event.error.length > 0) throw new Error(event.error)
      onEvent(event)
    }
  } finally {
    try {
      await reader.cancel()
    } catch { /* stream may already be closed */ }
  }
}

export interface ChatCallbacks {
  onChunk: (text: string) => void
  /** Called exactly once when the model reports done:true with its final stats. */
  onDone?: (info: { doneReason?: string; evalCount?: number; totalDurationMs?: number }) => void
}

/**
 * POST /api/chat with stream:true — progressive NDJSON parsing.
 * Aborting `signal` stops generation (fetch cancel closes the connection,
 * which makes Ollama stop the generation).
 */
export async function chatStream(
  model: string,
  messages: OllamaChatMessage[],
  cb: ChatCallbacks,
  signal: AbortSignal,
  baseUrl?: string
): Promise<void> {
  let res: Response
  try {
    res = await fetch(`${ollamaBaseUrl(baseUrl)}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages, stream: true }),
      signal
    })
  } catch (err) {
    if (signal.aborted) return
    throw new OllamaUnavailableError(
      err instanceof Error ? `Cannot reach Ollama at ${ollamaBaseUrl(baseUrl)}: ${err.message}` : 'Cannot reach Ollama'
    )
  }
  if (!res.ok || res.body === null) {
    let detail = ''
    try {
      detail = await res.text()
    } catch { /* ignore */ }
    throw new Error(`Ollama chat failed (HTTP ${res.status})${detail ? `: ${detail.slice(0, 200)}` : ''}`)
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const started = Date.now()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const { events, rest } = parseNdjson(buffer)
      buffer = rest
      for (const raw of events) {
        const event = raw as ChatStreamEvent & { error?: string }
        if (typeof event.error === 'string' && event.error.length > 0) throw new Error(event.error)
        const text = event.message?.content ?? ''
        if (text.length > 0) cb.onChunk(text)
        if (event.done === true) {
          cb.onDone?.({
            doneReason: event.done_reason,
            evalCount: (event as { eval_count?: number }).eval_count,
            totalDurationMs: Date.now() - started
          })
        }
      }
    }
  } catch (err) {
    // An intentional cancel (user pressed Stop) is not an error: stop quietly.
    if (signal.aborted || (err instanceof Error && err.name === 'AbortError')) return
    throw err
  } finally {
    try {
      await reader.cancel()
    } catch { /* already closed */ }
  }
}
