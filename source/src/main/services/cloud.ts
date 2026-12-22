/**
 * Cloud AI service (v0.3) — OpenAI-compatible Chat Completions for the three
 * trusted presets (Groq / OpenAI / OpenRouter).
 *
 * Security: the API key stays in the main process (decrypted from
 * cloudCredentials.ts on demand). Errors are SANITIZED before they reach the
 * renderer: no headers, no key material, no raw response bodies.
 */

import type { CloudModelInfo, CloudProviderId, CloudTestResult } from '@shared/types'
import { cloudProviderById } from '@shared/constants'

export type CloudErrorKind = CloudTestResult['kind']

export class CloudError extends Error {
  constructor(
    readonly kind: CloudErrorKind,
    message: string
  ) {
    super(message)
    this.name = 'CloudError'
  }
}

export interface CloudChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface CloudChatParams {
  provider: CloudProviderId
  apiKey: string
  model: string
  messages: CloudChatMessage[]
  maxTokens?: number
  temperature?: number
}

export interface CloudChatHandlers {
  onChunk: (text: string) => void
  onDone: (info: { doneReason?: string }) => void
}

export const CHAT_TIMEOUT_MS = 120_000
export const MODELS_TIMEOUT_MS = 30_000

/**
 * Pre-flight gate for cloud chat. Pure + unit-tested.
 * Enforces (in order): explicit first-use consent → stored API key →
 * selected model. There is NO automatic fallback to local engines — the
 * user gets a clear error instead.
 */
export function evaluateCloudReadiness(
  settings: { cloudConsentAcknowledged: boolean; cloudModel: string },
  hasKey: boolean
): { ok: boolean; error?: string } {
  if (!settings.cloudConsentAcknowledged) {
    return {
      ok: false,
      error:
        'Cloud AI needs your one-time OK first: your messages would leave this PC. Open Settings → AI Provider and read the notice.'
    }
  }
  if (!hasKey) {
    return {
      ok: false,
      error: 'No API key is saved for this provider yet. Add one in Settings → AI Provider (it is stored encrypted).'
    }
  }
  if (!settings.cloudModel || settings.cloudModel.trim().length === 0) {
    return {
      ok: false,
      error: 'No cloud model selected yet. Fetch the model list or type a model ID in Settings → AI Provider.'
    }
  }
  return { ok: true }
}

// ---------------------------------------------------------------- errors

export function describeHttpKind(status: number): CloudErrorKind {
  if (status === 401) return 'invalid-key'
  if (status === 403) return 'forbidden'
  if (status === 429) return 'rate-limited'
  if (status >= 500) return 'provider-down'
  return 'error'
}

const KIND_MESSAGES: Record<CloudErrorKind, string> = {
  connected: 'Connected.',
  'missing-key': 'No API key is saved for this provider yet — add one in Settings.',
  'invalid-key': 'The provider rejected the API key (invalid, expired, or typo). Check it and save again.',
  forbidden: 'The API key does not have permission for this action (or this model).',
  'rate-limited': 'The provider is limiting requests right now (rate limit or quota). Try again in a bit.',
  'provider-down': 'The provider is having trouble on its side. Try again later.',
  network: 'Blob cannot reach the internet right now. Cloud AI needs a connection; the built-in engine does not.',
  timeout: 'The provider took too long to answer.',
  'no-models': 'Connected, but the provider returned no models. You can still enter a model ID manually.',
  error: 'The provider gave an unexpected response.'
}

export function messageForKind(kind: CloudErrorKind): string {
  return KIND_MESSAGES[kind] ?? KIND_MESSAGES.error
}

/**
 * Map any thrown error to a sanitized, user-facing CloudError.
 * Never includes headers, the API key, or raw response text.
 */
export function sanitizeCloudError(err: unknown): CloudError {
  if (err instanceof CloudError) return err
  if (err instanceof Error) {
    if (err.name === 'AbortError') {
      return new CloudError('error', 'Stopped.')
    }
    if (err.name === 'TimeoutError') {
      return new CloudError('timeout', messageForKind('timeout'))
    }
    const msg = String(err.message ?? '')
    // fetch() network failures surface as TypeError with fetch failed / ENOTFOUND etc.
    // undici reports a cut response body as "terminated".
    if (
      /fetch failed|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|network|ERR_INTERNET|ECONNRESET|EPIPE|terminated|socket hang up|other side closed/i.test(
        msg
      )
    ) {
      return new CloudError('network', messageForKind('network'))
    }
    // Defensive: strip anything that smells like key material from the message.
    const stripped = msg
      .replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***')
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer ***')
      .slice(0, 300)
    return new CloudError('error', stripped || messageForKind('error'))
  }
  return new CloudError('error', messageForKind('error'))
}

// ---------------------------------------------------------------- SSE parser

export interface SseEvent {
  data: string
}

/**
 * Incremental Server-Sent-Events parser. Pure and unit-testable:
 * handles partial network chunks, multiple events in one chunk, CRLF and LF,
 * multiple data lines per event, and keeps the remainder in the buffer.
 */
export function createSseParser(onEvent: (event: SseEvent) => void): {
  push: (text: string) => void
  flush: () => void
} {
  let buffer = ''
  const processEventBlock = (block: string): void => {
    const dataLines: string[] = []
    for (const rawLine of block.split(/\r?\n/)) {
      if (rawLine.startsWith('data:')) {
        dataLines.push(rawLine.slice(5).replace(/^ /, ''))
      }
      // event:, id:, retry:, comments (:) — ignored on purpose.
    }
    if (dataLines.length > 0) onEvent({ data: dataLines.join('\n') })
  }
  const push = (text: string): void => {
    buffer += text
    for (;;) {
      const idx = buffer.search(/\r?\n\r?\n/)
      if (idx === -1) break
      const match = /\r?\n\r?\n/.exec(buffer) as RegExpExecArray
      const block = buffer.slice(0, match.index)
      buffer = buffer.slice(match.index + match[0].length)
      processEventBlock(block)
    }
  }
  const flush = (): void => {
    if (buffer.trim().length > 0) processEventBlock(buffer)
    buffer = ''
  }
  return { push, flush }
}

/** Safe extraction of choices[0].delta.content (and message.content fallback). */
export function extractDeltaContent(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return ''
  const choices = (payload as { choices?: unknown }).choices
  if (!Array.isArray(choices) || choices.length === 0) return ''
  const first = choices[0] as { delta?: { content?: unknown }; message?: { content?: unknown } }
  const delta = first.delta?.content
  if (typeof delta === 'string') return delta
  const message = first.message?.content
  if (typeof message === 'string') return message
  return ''
}

/** Extract an error message from a provider error payload without echoing secrets. */
function providerErrorHint(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: unknown; code?: unknown } }
    const m = parsed.error?.message
    if (typeof m === 'string' && m.length > 0) {
      return m.replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***').slice(0, 200)
    }
    if (typeof parsed.error?.code === 'string') return `code: ${parsed.error.code}`
  } catch {
    /* not JSON */
  }
  return null
}

// ---------------------------------------------------------------- API calls

function assertTrustedUrl(baseUrl: string): string {
  const provider = CLOUD_PROVIDER_URLS.find((p) => baseUrl === p)
  if (!provider) throw new CloudError('error', 'Only the trusted provider endpoints are supported.')
  return baseUrl.replace(/\/+$/, '')
}

const CLOUD_PROVIDER_URLS = [
  'https://api.groq.com/openai/v1',
  'https://api.openai.com/v1',
  'https://openrouter.ai/api/v1'
]

export interface CloudCallOptions {
  fetchFn?: typeof fetch
  signal?: AbortSignal
}

/** GET /models — returns only id/ownedBy metadata to the caller (main process). */
export async function listCloudModels(params: {
  provider: CloudProviderId
  apiKey: string
  fetchFn?: typeof fetch
  signal?: AbortSignal
}): Promise<CloudModelInfo[]> {
  const preset = cloudProviderById(params.provider)
  if (!preset) throw new CloudError('error', 'Unknown provider.')
  if (!params.apiKey) throw new CloudError('missing-key', messageForKind('missing-key'))
  const baseUrl = assertTrustedUrl(preset.baseUrl)
  const fetchFn = params.fetchFn ?? fetch
  const timeout = AbortSignal.timeout(MODELS_TIMEOUT_MS)
  const signal = params.signal ? AbortSignal.any([params.signal, timeout]) : timeout
  let res: Response
  try {
    res = await fetchFn(`${baseUrl}/models`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${params.apiKey}` },
      signal
    })
  } catch (err) {
    throw sanitizeCloudError(err)
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    const hint = providerErrorHint(body)
    throw new CloudError(
      describeHttpKind(res.status),
      hint ? `${messageForKind(describeHttpKind(res.status))} (${hint})` : messageForKind(describeHttpKind(res.status))
    )
  }
  let payload: unknown
  try {
    payload = await res.json()
  } catch {
    throw new CloudError('error', messageForKind('error'))
  }
  const raw = (payload as { data?: unknown }).data
  if (!Array.isArray(raw)) throw new CloudError('error', messageForKind('error'))
  const models: CloudModelInfo[] = []
  for (const item of raw) {
    if (item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string') {
      const ownedBy = (item as { owned_by?: unknown }).owned_by
      models.push({
        id: (item as { id: string }).id,
        ownedBy: typeof ownedBy === 'string' ? ownedBy : undefined
      })
    }
  }
  models.sort((a, b) => a.id.localeCompare(b.id))
  return models
}

/** Connection test = a real GET /models with the stored key. */
export async function testCloudConnection(params: {
  provider: CloudProviderId
  apiKey: string | null
  fetchFn?: typeof fetch
  signal?: AbortSignal
}): Promise<CloudTestResult> {
  if (!params.apiKey) {
    return { ok: false, message: messageForKind('missing-key'), kind: 'missing-key' }
  }
  try {
    const models = await listCloudModels({ ...params, apiKey: params.apiKey })
    if (models.length === 0) {
      return { ok: true, message: messageForKind('no-models'), kind: 'no-models' }
    }
    return {
      ok: true,
      message: `Connected. ${models.length} model${models.length === 1 ? '' : 's'} available.`,
      kind: 'connected'
    }
  } catch (err) {
    const cloudErr = sanitizeCloudError(err)
    return { ok: false, message: cloudErr.message, kind: cloudErr.kind }
  }
}

/**
 * POST /chat/completions with stream:true. Streams delta.content chunks to
 * handlers.onChunk; ends with handlers.onDone. AbortSignal cancels cleanly.
 */
export async function cloudChatStream(
  params: CloudChatParams,
  handlers: CloudChatHandlers,
  options?: CloudCallOptions
): Promise<void> {
  const preset = cloudProviderById(params.provider)
  if (!preset) throw new CloudError('error', 'Unknown provider.')
  if (!params.apiKey) throw new CloudError('missing-key', messageForKind('missing-key'))
  if (!params.model || params.model.trim().length === 0) {
    throw new CloudError('error', 'No model selected. Pick one in Settings or type a model ID.')
  }
  const baseUrl = assertTrustedUrl(preset.baseUrl)
  const fetchFn = options?.fetchFn ?? fetch

  const timeout = AbortSignal.timeout(CHAT_TIMEOUT_MS)
  const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout

  let res: Response
  try {
    res = await fetchFn(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: params.model.trim(),
        messages: params.messages,
        stream: true,
        ...(params.maxTokens ? { max_tokens: params.maxTokens } : {}),
        ...(typeof params.temperature === 'number' ? { temperature: params.temperature } : {})
      }),
      signal
    })
  } catch (err) {
    throw sanitizeCloudError(err)
  }

  if (!res.ok) {
    const body = await res.text().catch(() => '')
    const hint = providerErrorHint(body)
    throw new CloudError(
      describeHttpKind(res.status),
      hint ? `${messageForKind(describeHttpKind(res.status))} (${hint})` : messageForKind(describeHttpKind(res.status))
    )
  }
  if (!res.body) {
    throw new CloudError('error', messageForKind('error'))
  }

  const parser = createSseParser((event) => {
    const data = event.data.trim()
    if (data.length === 0) return
    if (data === '[DONE]') return
    try {
      const payload = JSON.parse(data)
      const content = extractDeltaContent(payload)
      if (content.length > 0) {
        delivered = true
        handlers.onChunk(content)
      }
    } catch {
      // Malformed JSON in one event: skip it rather than corrupting the reply.
    }
  })
  let delivered = false

  const reader = (res.body as ReadableStream).getReader()
  const decoder = new TextDecoder('utf-8')
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      parser.push(decoder.decode(value, { stream: true }))
    }
    parser.push(decoder.decode())
    parser.flush()
    handlers.onDone({ doneReason: 'stop' })
  } catch (err) {
    if (options?.signal?.aborted) {
      handlers.onDone({ doneReason: 'aborted' })
      return
    }
    const cloudErr = sanitizeCloudError(err)
    // Mid-stream network/provider failure: if some text already reached the
    // user, end honestly as a truncated answer; otherwise surface the error.
    if (
      delivered &&
      (cloudErr.kind === 'network' || cloudErr.kind === 'timeout' || cloudErr.kind === 'provider-down')
    ) {
      handlers.onDone({ doneReason: 'stream-ended' })
      return
    }
    throw cloudErr
  }
}
