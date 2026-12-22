/**
 * Conversation persistence — strictly optional (Settings > Privacy, default OFF).
 * Nothing is written to disk unless the user enables "Remember Conversations".
 */
import fs from 'node:fs'
import path from 'node:path'
import type { ChatMessage } from '@shared/types'

export interface StoredConversation {
  startedAt: number
  messages: ChatMessage[]
}

export class ConversationStore {
  private file: string

  constructor(dir: string) {
    this.file = path.join(dir, 'conversations.json')
  }

  get path(): string {
    return this.file
  }

  /** Returns the saved conversation or null. */
  load(): StoredConversation | null {
    try {
      const raw = fs.readFileSync(this.file, 'utf-8')
      const parsed = JSON.parse(raw) as StoredConversation
      if (!Array.isArray(parsed.messages)) return null
      return { startedAt: parsed.startedAt ?? Date.now(), messages: parsed.messages }
    } catch {
      return null
    }
  }

  save(messages: ChatMessage[]): boolean {
    const clean = messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({ id: m.id, role: m.role, content: m.content }))
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.writeFileSync(this.file, JSON.stringify({ startedAt: Date.now(), messages: clean }, null, 2), 'utf-8')
      return true
    } catch {
      return false
    }
  }

  /** Returns true when a file existed and was deleted. */
  delete(): boolean {
    try {
      fs.rmSync(this.file, { force: false })
      return true
    } catch {
      return false
    }
  }
}
