/**
 * Central renderer store (dependency-free external store).
 */
import { createStore } from '@shared/state'
import { canTransition } from '@shared/constants'
import type {
  ActiveWindowContext,
  ChatMessage,
  CompanionState,
  DownloadProgressInfo,
  HealthReport,
  LlmStateInfo,
  OllamaStatus,
  PullProgress,
  Settings
} from '@shared/types'
import type { TagModelLite } from '@preload/api-types'

export type MicPhase =
  | 'ready'
  | 'requesting'
  | 'listening'
  | 'recording'
  | 'transcribing'
  | 'transcript-ready'
  | 'error'

export interface AppState {
  screen: 'companion' | 'dashboard' | 'smoke'
  companionState: CompanionState
  expanded: boolean
  paused: boolean
  settings: Settings | null
  context: ActiveWindowContext | null
  ollamaStatus: OllamaStatus
  models: TagModelLite[]
  messages: ChatMessage[]
  activeRequestId: string | null
  error: string | null
  micPhase: MicPhase
  micError: string | null
  transcript: string | null
  pullProgress: Record<string, PullProgress>
  speaking: boolean
  // v0.2
  dashboardTab: 'home' | 'chat' | 'setup' | 'settings'
  llm: LlmStateInfo | null
  llmDownload: DownloadProgressInfo | null
  health: HealthReport | null
  ramWarned: boolean
}

export const store = createStore<AppState>({
  screen: 'companion',
  companionState: 'idle',
  expanded: false,
  paused: false,
  settings: null,
  context: null,
  ollamaStatus: 'checking',
  models: [],
  messages: [],
  activeRequestId: null,
  error: null,
  micPhase: 'ready',
  micError: null,
  transcript: null,
  pullProgress: {},
  speaking: false,
  dashboardTab: 'home',
  llm: null,
  llmDownload: null,
  health: null,
  ramWarned: false
})

/** Detect joke-y replies so the mascot can laugh (Playful personality). */
export function isJokeReply(text: string): boolean {
  return /(\bhaha\b|\blol\b|\blmao\b|😂|🤣|😄|😆)/i.test(text)
}

/** Guarded state change (illegal transitions are rejected, returning false). */
export function setCompanionState(next: CompanionState): boolean {
  const current = store.get().companionState
  if (!canTransition(current, next)) return false
  store.set({ companionState: next })
  return true
}

export function newRequestId(): string {
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

/** Pure message-list reducer used by the chat UI. */
export function appendMessage(messages: ChatMessage[], msg: ChatMessage): ChatMessage[] {
  return [...messages, msg]
}

export function patchMessage(
  messages: ChatMessage[],
  id: string,
  patch: Partial<ChatMessage>
): ChatMessage[] {
  return messages.map((m) => (m.id === id ? { ...m, ...patch } : m))
}

export function clearMessages(): ChatMessage[] {
  return []
}

/** Merge one pull progress event into the progress map. */
export function mergePullProgress(
  map: Record<string, PullProgress>,
  event: PullProgress
): Record<string, PullProgress> {
  const prev = map[event.requestId]
  const merged: PullProgress = { ...(prev ?? {}), ...event }
  // Do not let a later non-percent line erase an earlier percent.
  if (merged.percent === undefined && prev?.percent !== undefined && !event.done && !event.error) {
    merged.percent = prev.percent
  }
  return { ...map, [event.requestId]: merged }
}
