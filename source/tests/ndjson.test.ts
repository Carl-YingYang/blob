import { describe, expect, it } from 'vitest'
import { parseNdjson } from '../src/main/services/ollama'

describe('parseNdjson', () => {
  it('parses complete lines and keeps the remainder', () => {
    const buffer = '{"a":1}\n{"b":2}\n{"c"'
    const { events, rest } = parseNdjson(buffer)
    expect(events).toEqual([{ a: 1 }, { b: 2 }])
    expect(rest).toBe('{"c"')
  })

  it('skips empty lines and malformed lines without crashing', () => {
    const { events } = parseNdjson('\nnot json\n{"ok":true}\n\n')
    expect(events).toEqual([{ ok: true }])
  })

  it('handles multiple events in one chunk', () => {
    const { events } = parseNdjson('{"x":1}\n{"x":2}\n{"x":3}\n')
    expect(events.length).toBe(3)
  })

  it('returns empty for an empty buffer', () => {
    const { events, rest } = parseNdjson('')
    expect(events).toEqual([])
    expect(rest).toBe('')
  })
})
