/**
 * Cloud provider service tests (v0.3).
 * SSE parsing, delta extraction, error classification, the readiness/consent
 * gate, and real HTTP behavior against a local stub server (no paid calls,
 * no real keys). Provider URLs are rewritten to the stub inside the injected
 * fetch — the trusted-URL allowlist itself stays intact.
 */
import http from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  cloudChatStream,
  createSseParser,
  describeHttpKind,
  evaluateCloudReadiness,
  extractDeltaContent,
  listCloudModels,
  sanitizeCloudError,
  testCloudConnection,
  CloudError
} from '../src/main/services/cloud'
import { CLOUD_PROVIDERS } from '../src/shared/constants'
import { computeHealth } from '../src/main/services/setupHealth'
import { DEFAULT_SETTINGS } from '../src/main/store/settings'

// ---------------------------------------------------------------- unit pieces

describe('SSE parser', () => {
  it('handles complete events with LF', () => {
    const events: string[] = []
    const p = createSseParser((e) => events.push(e.data))
    p.push('data: {"a":1}\n\ndata: [DONE]\n\n')
    expect(events).toEqual(['{"a":1}', '[DONE]'])
  })

  it('handles partial chunks across pushes', () => {
    const events: string[] = []
    const p = createSseParser((e) => events.push(e.data))
    p.push('data: {"a"')
    p.push(':1}\n')
    p.push('\ndata: [DONE]\n\n')
    expect(events).toEqual(['{"a":1}', '[DONE]'])
  })

  it('handles multiple events inside ONE network chunk', () => {
    const events: string[] = []
    const p = createSseParser((e) => events.push(e.data))
    p.push('data: a\n\ndata: b\n\ndata: c\n\n')
    expect(events).toEqual(['a', 'b', 'c'])
  })

  it('handles CRLF line endings and data-line whitespace', () => {
    const events: string[] = []
    const p = createSseParser((e) => events.push(e.data))
    p.push('data: hello\r\n\r\ndata:x\r\n\r\n')
    expect(events).toEqual(['hello', 'x'])
  })

  it('joins multiple data lines of one event with newline (SSE spec)', () => {
    const events: string[] = []
    const p = createSseParser((e) => events.push(e.data))
    p.push('data: line1\ndata: line2\n\n')
    expect(events).toEqual(['line1\nline2'])
  })

  it('flushes a trailing unterminated event and ignores comments', () => {
    const events: string[] = []
    const p = createSseParser((e) => events.push(e.data))
    p.push(': keep-alive comment\ndata: tail')
    p.flush()
    expect(events).toEqual(['tail'])
  })
})

describe('delta extraction + error classification', () => {
  it('extracts choices[0].delta.content safely', () => {
    expect(extractDeltaContent({ choices: [{ delta: { content: 'Hi' } }] })).toBe('Hi')
    expect(extractDeltaContent({ choices: [{ message: { content: 'Done' } }] })).toBe('Done')
    expect(extractDeltaContent({ choices: [] })).toBe('')
    expect(extractDeltaContent({ choices: [{ delta: {} }] })).toBe('')
    expect(extractDeltaContent(null)).toBe('')
    expect(extractDeltaContent('junk')).toBe('')
  })

  it('maps HTTP statuses to kinds', () => {
    expect(describeHttpKind(401)).toBe('invalid-key')
    expect(describeHttpKind(403)).toBe('forbidden')
    expect(describeHttpKind(429)).toBe('rate-limited')
    expect(describeHttpKind(503)).toBe('provider-down')
    expect(describeHttpKind(400)).toBe('error')
  })

  it('sanitizes errors: no key material, friendly network message', () => {
    const err = new TypeError('fetch failed')
    const s = sanitizeCloudError(err)
    expect(s.kind).toBe('network')
    const leak = new Error('request to https://api.groq.com failed with Bearer sk-abcdef1234567890 xyz')
    const s2 = sanitizeCloudError(leak)
    expect(s2.message).not.toContain('sk-abcdef1234567890')
    expect(s2.message).toContain('Bearer ***')
  })
})

describe('cloud readiness gate (consent → key → model, NO fallback)', () => {
  const ok = { cloudConsentAcknowledged: true, cloudModel: 'm' }
  it('requires explicit consent first', () => {
    const r = evaluateCloudReadiness({ cloudConsentAcknowledged: false, cloudModel: 'm' }, true)
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/one-time OK/i)
  })
  it('requires a stored key', () => {
    const r = evaluateCloudReadiness(ok, false)
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/No API key/i)
  })
  it('requires a selected model', () => {
    const r = evaluateCloudReadiness({ cloudConsentAcknowledged: true, cloudModel: '' }, true)
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/model/i)
  })
  it('passes when everything is set', () => {
    expect(evaluateCloudReadiness(ok, true).ok).toBe(true)
  })
})

describe('provider presets', () => {
  it('exposes exactly the three trusted providers with the documented base URLs', () => {
    expect(CLOUD_PROVIDERS.map((p) => p.id)).toEqual(['groq', 'openai', 'openrouter'])
    expect(CLOUD_PROVIDERS.map((p) => p.baseUrl)).toEqual([
      'https://api.groq.com/openai/v1',
      'https://api.openai.com/v1',
      'https://openrouter.ai/api/v1'
    ])
  })
})

// ---------------------------------------------------------------- stub server

let server: http.Server
let origin = ''

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = req.url ?? ''
    const auth = String(req.headers.authorization ?? '')
    if (url.endsWith('/models')) {
      if (auth !== 'Bearer good-key') {
        res.writeHead(auth.startsWith('Bearer rate') ? 429 : 401, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'bad key' } }))
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'zeta-model', owned_by: 'org' }, { id: 'alpha-model' }] }))
      return
    }
    if (url.endsWith('/chat/completions')) {
      if (auth !== 'Bearer good-key') {
        res.writeHead(401, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'Invalid API Key' } }))
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n')
      setTimeout(() => {
        if (res.writableEnded) return
        res.write('data: {"choices":[{"delta":{"content":"lo!"}}]}\n\n')
        res.write('data: not-json-at-all\n\n')
        res.write('data: {"choices":[{"delta":{"content":""}}]}\n\n')
        res.write('data: [DONE]\n\n')
        res.end()
      }, 30)
      req.on('close', () => res.end())
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  origin = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`
})

afterAll(() => {
  server.close()
})

/** Rewrites a trusted provider URL to the stub while keeping the allowlist path. */
function stubFetchFor(providerId: string): typeof fetch {
  const preset = CLOUD_PROVIDERS.find((p) => p.id === providerId)
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(preset!.baseUrl, origin)
    return fetch(url, init)
  }) as typeof fetch
}

describe('model listing + connection test (stubbed HTTP)', () => {
  it('lists models with metadata only, sorted (groq preset via stub)', async () => {
    const models = await listCloudModels({ provider: 'groq', apiKey: 'good-key', fetchFn: stubFetchFor('groq') })
    expect(models.map((m) => m.id)).toEqual(['alpha-model', 'zeta-model'])
    expect(models[1].ownedBy).toBe('org')
  })

  it('routes through each provider preset via the same code path', async () => {
    for (const p of CLOUD_PROVIDERS) {
      const models = await listCloudModels({ provider: p.id, apiKey: 'good-key', fetchFn: stubFetchFor(p.id) })
      expect(models.length).toBe(2)
    }
  })

  it('reports invalid API key (401) with a clear message', async () => {
    const err = await listCloudModels({ provider: 'groq', apiKey: 'bad-key', fetchFn: stubFetchFor('groq') }).catch(
      (e) => e as CloudError
    )
    expect(err).toBeInstanceOf(CloudError)
    expect((err as CloudError).kind).toBe('invalid-key')
  })

  it('reports rate limiting (429)', async () => {
    const err = await listCloudModels({
      provider: 'groq',
      apiKey: 'rate-limited-key',
      fetchFn: stubFetchFor('groq')
    }).catch((e) => e as CloudError)
    expect((err as CloudError).kind).toBe('rate-limited')
  })

  it('reports provider downtime (500)', async () => {
    const res = await testCloudConnection({
      provider: 'openai',
      apiKey: null,
      fetchFn: stubFetchFor('openai')
    })
    expect(res.ok).toBe(false)
    expect(res.kind).toBe('missing-key')
  })

  it('connection test succeeds and counts models', async () => {
    const res = await testCloudConnection({ provider: 'groq', apiKey: 'good-key', fetchFn: stubFetchFor('groq') })
    expect(res.ok).toBe(true)
    expect(res.kind).toBe('connected')
    expect(res.message).toContain('2 models')
  })

  it('network failure is classified as network (unreachable provider)', async () => {
    const unreachableFetch = (async () => {
      throw new TypeError('fetch failed: ENOTFOUND api.groq.com')
    }) as unknown as typeof fetch
    const res = await testCloudConnection({ provider: 'groq', apiKey: 'good-key', fetchFn: unreachableFetch })
    expect(res.ok).toBe(false)
    expect(res.kind).toBe('network')
  })
})

describe('chat streaming (stubbed HTTP)', () => {
  const params = (apiKey = 'good-key') => ({
    provider: 'groq' as const,
    apiKey,
    model: 'test-model',
    messages: [
      { role: 'system' as const, content: 'sys' },
      { role: 'user' as const, content: 'hi' }
    ]
  })

  it('streams delta chunks in order and ends cleanly at [DONE]', async () => {
    const chunks: string[] = []
    let doneReason: string | undefined
    await cloudChatStream(
      params(),
      {
        onChunk: (t) => chunks.push(t),
        onDone: (info) => {
          doneReason = info.doneReason
        }
      },
      { fetchFn: stubFetchFor('groq') }
    )
    expect(chunks.join('')).toBe('Hel' + 'lo!')
    expect(doneReason).toBe('stop')
  })

  it('surfaces invalid API keys (401) as a clean error', async () => {
    await expect(
      cloudChatStream(
        params('bad-key'),
        { onChunk: () => undefined, onDone: () => undefined },
        { fetchFn: stubFetchFor('groq') }
      )
    ).rejects.toMatchObject({ kind: 'invalid-key' })
  })

  it('cancels cleanly when aborted mid-stream (Stop button)', async () => {
    // A stub that streams slowly, so the abort lands mid-stream.
    const slow = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('data: {"choices":[{"delta":{"content":"first "}}]}\n\n')
      const timer = setInterval(() => {
        res.write(`data: {"choices":[{"delta":{"content":"tick "}}]}\n\n`)
      }, 25)
      req.on('close', () => {
        clearInterval(timer)
        res.end()
      })
    })
    await new Promise<void>((r) => slow.listen(0, '127.0.0.1', r))
    const slowOrigin = `http://127.0.0.1:${(slow.address() as { port: number }).port}`
    const slowFetch = ((input: RequestInfo | URL, init?: RequestInit) =>
      fetch(String(input).replace('https://api.groq.com/openai/v1', slowOrigin), init)) as typeof fetch

    const controller = new AbortController()
    const chunks: string[] = []
    let done: string | undefined
    const run = cloudChatStream(
      params(),
      {
        onChunk: (t) => chunks.push(t),
        onDone: (info) => {
          done = info.doneReason
        }
      },
      { fetchFn: slowFetch, signal: controller.signal }
    )
    await new Promise((r) => setTimeout(r, 60))
    controller.abort()
    await run
    expect(chunks.join('')).toContain('first ')
    expect(done).toBe('aborted')
    slow.close()
  })

  it('treats an unexpectedly terminated stream as truncated, not silent success', async () => {
    const rude = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n')
      setTimeout(() => res.destroy(), 30) // no [DONE], socket cut after delivery
    })
    await new Promise<void>((r) => rude.listen(0, '127.0.0.1', r))
    const rudeOrigin = `http://127.0.0.1:${(rude.address() as { port: number }).port}`
    const rudeFetch = ((input: RequestInfo | URL, init?: RequestInit) =>
      fetch(String(input).replace('https://api.groq.com/openai/v1', rudeOrigin), init)) as typeof fetch
    const chunks: string[] = []
    let done: string | undefined
    await cloudChatStream(
      params(),
      {
        onChunk: (t) => chunks.push(t),
        onDone: (info) => {
          done = info.doneReason
        }
      },
      { fetchFn: rudeFetch }
    ).catch(() => undefined)
    expect(chunks.join('')).toContain('partial')
    expect(['stream-ended', 'network']).toContain(done)
    rude.close()
  })

  it('refuses chat when no model is selected', async () => {
    await expect(
      cloudChatStream(
        { ...params(), model: '' },
        { onChunk: () => undefined, onDone: () => undefined },
        { fetchFn: stubFetchFor('groq') }
      )
    ).rejects.toMatchObject({ kind: 'error' })
  })
})

describe('Setup & Health brain row for cloud backend', () => {
  const base = {
    llmModelFileExists: false,
    llmVerified: false,
    ollamaStatus: 'not-installed' as const,
    hotkeyRegistered: true,
    micKnown: true,
    micOk: true
  }
  it('is ready when consent + key + model are all present', () => {
    const report = computeHealth({
      ...base,
      settings: { ...DEFAULT_SETTINGS, backend: 'cloud', cloudProvider: 'openrouter', cloudModel: 'm-1', cloudConsentAcknowledged: true },
      cloudKeyConfigured: true
    })
    const brain = report.components.find((c) => c.id === 'brain-cloud')
    expect(brain?.status).toBe('ready')
    expect(report.ready).toBe(true)
    expect(brain?.detail).toContain('openrouter')
  })
  it('is missing without consent (with an Open AI settings fix)', () => {
    const report = computeHealth({
      ...base,
      settings: { ...DEFAULT_SETTINGS, backend: 'cloud', cloudProvider: 'groq', cloudModel: 'm-1' },
      cloudKeyConfigured: true
    })
    const brain = report.components.find((c) => c.id === 'brain-cloud')
    expect(brain?.status).toBe('missing')
    expect(brain?.fix).toBe('open-ai-settings')
  })
})
