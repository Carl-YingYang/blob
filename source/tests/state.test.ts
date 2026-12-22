import { describe, expect, it } from 'vitest'
import { appendMessage, createStore, mergePullProgress, patchMessage, setCompanionStateSafe } from './helpers'
import { DEFAULT_SYSTEM_PROMPT, MODEL_CATALOG, SPEECH_MODELS, STATE_TRANSITIONS, canTransition, faceFor, suggestModel } from '../src/shared/constants'

describe('companion state machine', () => {
  it('allows the documented happy path', () => {
    const path = ['listening', 'recording', 'transcribing', 'transcript-ready', 'thinking', 'speaking', 'idle'] as const
    let ok = true
    // direct graph check
    for (let i = 0; i < path.length - 1; i++) {
      ok = ok && canTransition(path[i], path[i + 1])
    }
    expect(ok).toBe(true)
  })

  it('rejects impossible jumps (idle -> speaking without a turn)', () => {
    expect(canTransition('idle', 'speaking')).toBe(false)
    expect(canTransition('recording', 'speaking')).toBe(false)
  })

  it('error and offline are reachable from the right states', () => {
    expect(STATE_TRANSITIONS.idle).toContain('error')
    expect(STATE_TRANSITIONS.idle).toContain('offline')
    expect(STATE_TRANSITIONS.thinking).toContain('offline')
  })

  it('setCompanionStateSafe refuses illegal transitions on the store', () => {
    expect(setCompanionStateSafe('idle', 'speaking')).toBe(false)
    expect(setCompanionStateSafe('idle', 'listening')).toBe(true)
    expect(setCompanionStateSafe('listening', 'idle')).toBe(true)
  })

  it('maps every companion state to a face state', () => {
    expect(faceFor('recording')).toBe('listening')
    expect(faceFor('thinking')).toBe('thinking')
    expect(faceFor('speaking')).toBe('speaking')
    expect(faceFor('offline')).toBe('offline')
    expect(faceFor('error')).toBe('error')
    expect(faceFor('transcript-ready')).toBe('idle')
  })
})

describe('chat message helpers', () => {
  it('append + patch keep list identity sane', () => {
    let messages = appendMessage([], { id: 'a', role: 'user', content: 'hi' })
    messages = appendMessage(messages, { id: 'b', role: 'assistant', content: '', streaming: true })
    messages = patchMessage(messages, 'b', { content: 'hello!' })
    expect(messages[1].content).toBe('hello!')
    messages = patchMessage(messages, 'b', { streaming: false })
    expect(messages[1].streaming).toBe(false)
    expect(messages[0].content).toBe('hi')
  })
})

describe('pull progress merging', () => {
  it('keeps the latest percent and marks done', () => {
    let map = mergePullProgress({}, { requestId: 'r1', model: 'm', status: 'downloading', total: 1000, completed: 250, percent: 25, done: false })
    map = mergePullProgress(map, { requestId: 'r1', model: 'm', status: 'downloading', total: 1000, completed: 500, percent: 50, done: false })
    expect(map.r1?.percent).toBe(50)
    map = mergePullProgress(map, { requestId: 'r1', model: 'm', status: 'success', done: true })
    expect(map.r1?.done).toBe(true)
  })
})

describe('generic store', () => {
  it('set accepts objects and updater functions, notifies subscribers', () => {
    const s = createStore<{ n: number }>({ n: 0 })
    let calls = 0
    const unsub = s.subscribe(() => calls++)
    s.set({ n: 1 })
    s.set((prev) => ({ n: prev.n + 1 }))
    expect(s.get().n).toBe(2)
    expect(calls).toBe(2)
    unsub()
    s.set({ n: 3 })
    expect(calls).toBe(2)
    expect(s.get().n).toBe(3)
  })
})

describe('verified model catalog', () => {
  it('matches the officially verified listings (2026-12-22)', () => {
    const q60 = MODEL_CATALOG.find((m) => m.tag === 'qwen3:0.6b')
    expect(q60?.approxSize).toBe('523 MB')
    expect(q60?.license).toBe('Apache-2.0')
    expect(MODEL_CATALOG.every((m) => m.license === 'Apache-2.0')).toBe(true)
    expect(SPEECH_MODELS.whisper.id).toBe('onnx-community/whisper-base')
    expect(SPEECH_MODELS.kokoro.id).toBe('onnx-community/Kokoro-82M-v1.0-ONNX')
    expect(SPEECH_MODELS.whisper.dtype).toBe('q8')
    expect(SPEECH_MODELS.kokoro.dtype).toBe('q8')
  })

  it('recommends a small model for small RAM', () => {
    expect(suggestModel(8)).toBe('qwen3:0.6b')
    expect(suggestModel(16)).toBe('qwen3:1.7b')
  })

  it('has a non-empty default personality prompt', () => {
    expect(DEFAULT_SYSTEM_PROMPT.length).toBeGreaterThan(200)
    expect(DEFAULT_SYSTEM_PROMPT).toContain('companion, not an autonomous agent')
  })
})
