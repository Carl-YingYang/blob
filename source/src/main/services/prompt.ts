/**
 * Pure chat-prompt builder. The active-window context is ONLY included when
 * the user has enabled context sharing — enforced here and unit-tested.
 */
import type { OllamaChatMessage } from './ollama'
import type { ActiveWindowContext, ChatMessage } from '@shared/types'

export function formatContext(context: ActiveWindowContext): string {
  return `Application: ${context.appName}\nProcess: ${context.processName}\nWindow title: ${context.windowTitle}`
}

export function buildChatMessages(
  systemPrompt: string,
  history: ChatMessage[],
  userText: string,
  context: ActiveWindowContext | null,
  shareContext: boolean
): OllamaChatMessage[] {
  const messages: OllamaChatMessage[] = [{ role: 'system', content: systemPrompt }]
  if (shareContext && context) {
    messages.push({
      role: 'system',
      content: `The user is currently using this application (the only screen information you have):\n${formatContext(context)}`
    })
  }
  for (const m of history.slice(-20)) {
    if (m.error) continue
    messages.push({ role: m.role, content: m.content })
  }
  messages.push({ role: 'user', content: userText })
  return messages
}
