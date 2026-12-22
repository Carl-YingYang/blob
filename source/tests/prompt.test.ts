import { describe, expect, it } from 'vitest'
import { buildChatMessages, formatContext } from '../src/main/services/prompt'
import type { ActiveWindowContext, ChatMessage } from '../src/shared/types'

const SYSTEM = 'You are Blob.'
const CTX: ActiveWindowContext = {
  appName: 'Firefox',
  processName: 'firefox.exe',
  windowTitle: 'Claude - Conversation',
  capturedAt: 42
}
const HISTORY: ChatMessage[] = [
  { id: '1', role: 'user', content: 'hello' },
  { id: '2', role: 'assistant', content: 'hi!' },
  { id: '3', role: 'assistant', content: '', error: 'boom' }
]

describe('context sharing (privacy gating)', () => {
  it('never includes the context when sharing is disabled', () => {
    const messages = buildChatMessages(SYSTEM, HISTORY, 'what am I doing?', CTX, false)
    expect(messages).toEqual([
      { role: 'system', content: SYSTEM },
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi!' },
      { role: 'user', content: 'what am I doing?' }
    ])
    expect(JSON.stringify(messages)).not.toContain('Firefox')
  })

  it('includes the context as a system line when enabled', () => {
    const messages = buildChatMessages(SYSTEM, [], 'what am I doing?', CTX, true)
    expect(messages[1].role).toBe('system')
    expect(messages[1].content).toContain('Firefox')
    expect(messages[1].content).toContain('Claude - Conversation')
    expect(messages[1].content).not.toContain('http')
  })

  it('omits context silently when none was captured', () => {
    const messages = buildChatMessages(SYSTEM, [], 'hey', null, true)
    expect(messages).toEqual([
      { role: 'system', content: SYSTEM },
      { role: 'user', content: 'hey' }
    ])
  })

  it('caps history at 20 messages and skips error rows', () => {
    const long: ChatMessage[] = Array.from({ length: 30 }, (_, i) => ({
      id: String(i),
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `m${i}`
    }))
    const messages = buildChatMessages(SYSTEM, long, 'final', null, false)
    // 1 system + 20 history + 1 user
    expect(messages.length).toBe(22)
    expect(messages[1].content).toBe('m10')
  })
})

describe('formatContext', () => {
  it('matches the documented format', () => {
    expect(formatContext(CTX)).toBe(
      'Application: Firefox\nProcess: firefox.exe\nWindow title: Claude - Conversation'
    )
  })
})
