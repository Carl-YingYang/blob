/**
 * Integration tests against a stub Ollama HTTP server (no real model needed).
 * Verifies: status detection, tags parsing, chat streaming, cancel, pull
 * progress parsing and error propagation.
 */
import http from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  chatStream,
  checkStatus,
  listModels,
  OllamaUnavailableError,
  pullModel
} from '../src/main/services/ollama'

let server: http.Server
let baseUrl = ''
let mode: 'ok' | 'error-pull' | 'slow-chat' = 'ok'

beforeAll(async () => {
  server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/api/tags') {
      res.end(JSON.stringify({ models: [{ name: 'qwen3:0.6b', size: 523_000_000 }] }))
      return
    }
    if (req.url === '/api/pull' && req.method === 'POST') {
      if (mode === 'error-pull') {
        res.write(JSON.stringify({ status: 'pulling manifest' }) + '\n')
        res.end(JSON.stringify({ error: 'model "nope" not found' }) + '\n')
        return
      }
      res.write(JSON.stringify({ status: 'pulling manifest' }) + '\n')
      res.write(JSON.stringify({ status: 'downloading sha256-abc', digest: 'sha256-abc', total: 1000, completed: 250 }) + '\n')
      res.write(JSON.stringify({ status: 'downloading sha256-abc', digest: 'sha256-abc', total: 1000, completed: 1000 }) + '\n')
      res.end(JSON.stringify({ status: 'success' }) + '\n')
      return
    }
    if (req.url === '/api/chat' && req.method === 'POST') {
      if (mode === 'slow-chat') {
        res.write(JSON.stringify({ message: { role: 'assistant', content: 'Hel' }, done: false }) + '\n')
        // Keep the response open; the client will abort.
        return
      }
      res.write(JSON.stringify({ message: { role: 'assistant', content: 'Hello' }, done: false }) + '\n')
      res.write(JSON.stringify({ message: { role: 'assistant', content: ' there' }, done: false }) + '\n')
      res.end(JSON.stringify({ message: { content: '' }, done: true, done_reason: 'stop', eval_count: 7 }) + '\n')
      return
    }
    res.statusCode = 404
    res.end('{}')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  baseUrl = `http://127.0.0.1:${port}`
  process.env.BLOB_OLLAMA_URL = baseUrl
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe('Ollama service against stub server', () => {
  it('detects a ready service and parses tags', async () => {
    const status = await checkStatus(baseUrl)
    expect(status.status).toBe('ready')
    if (status.status === 'ready') {
      expect(status.models[0].name).toBe('qwen3:0.6b')
    }
  })

  it('reports not-installed when nothing answers', async () => {
    const status = await checkStatus('http://127.0.0.1:9') // nothing listens there
    expect(status.status).toBe('not-installed')
  })

  it('listModels returns the parsed array', async () => {
    const models = await listModels(baseUrl)
    expect(models?.length).toBe(1)
    expect(models?.[0].size).toBe(523_000_000)
  })

  it('streams chat chunks in order and reports done', async () => {
    const chunks: string[] = []
    let doneInfo: { doneReason?: string; evalCount?: number } | undefined
    await chatStream(
      'qwen3:0.6b',
      [{ role: 'user', content: 'hi' }],
      {
        onChunk: (t) => chunks.push(t),
        onDone: (info) => {
          doneInfo = info
        }
      },
      new AbortController().signal,
      baseUrl
    )
    expect(chunks).toEqual(['Hello', ' there'])
    expect(doneInfo?.doneReason).toBe('stop')
    expect(doneInfo?.evalCount).toBe(7)
  })

  it('stops consuming when the request is aborted', async () => {
    mode = 'slow-chat'
    const controller = new AbortController()
    const chunks: string[] = []
    const promise = chatStream(
      'qwen3:0.6b',
      [{ role: 'user', content: 'hi' }],
      { onChunk: (t) => chunks.push(t) },
      controller.signal,
      baseUrl
    )
    await new Promise((r) => setTimeout(r, 150))
    controller.abort()
    // Must resolve (not hang) and must not throw for an intentional abort.
    await expect(promise).resolves.toBeUndefined()
    expect(chunks).toEqual(['Hel'])
    mode = 'ok'
  })

  it('emits pull progress with totals and completion', async () => {
    const events: { completed?: number; total?: number; status?: string }[] = []
    await pullModel('qwen3:0.6b', (e) => events.push(e), new AbortController().signal, baseUrl)
    expect(events.some((e) => e.completed === 250 && e.total === 1000)).toBe(true)
    expect(events[events.length - 1].status).toBe('success')
  })

  it('surfaces pull errors from the server', async () => {
    mode = 'error-pull'
    await expect(
      pullModel('nope', () => undefined, new AbortController().signal, baseUrl)
    ).rejects.toThrow('model "nope" not found')
    mode = 'ok'
  })

  it('throws OllamaUnavailableError when the server is unreachable', async () => {
    await expect(
      chatStream('m', [{ role: 'user', content: 'x' }], { onChunk: () => undefined }, new AbortController().signal, 'http://127.0.0.1:9')
    ).rejects.toBeInstanceOf(OllamaUnavailableError)
  })
})
