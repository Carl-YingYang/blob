/**
 * Central renderer store (dependency-free external store).
 */
import { createStore } from '@shared/state'
import { canTransition } from '@shared/constants'
import type {
  ActiveWindowContext,
  ChatMessage,
  CloudCredentialInfo,
  CompanionState,
  DownloadProgressInfo,
  HealthReport,
  LlmStateInfo,
  OllamaStatus,
  PullProgress,
  Settings
} from '@shared/types'
import type { TagModelLite } from '@preload/api-types'
import type { DictationSnapshot } from './services/speech/dictation'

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
  /** v0.4: independent speech signals (audio streaming vs playback). */
  speechGenerating: boolean
  speechPlaying: boolean
  /** v0.5: actual pause state of audio playback (context suspend). */
  speechPaused: boolean
  /** v0.5: the assistant message currently being spoken (auto or Read Aloud). */
  speakingMessageId: string | null
  /** v0.5: live dictation snapshot (partial/stable transcript, level, phase). */
  dictation: DictationSnapshot | null
  /** v0.5: fetched cloud credential statuses for provider-aware status lines. */
  cloudCredentials: CloudCredentialInfo[] | null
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
  speechGenerating: false,
  speechPlaying: false,
  speechPaused: false,
  speakingMessageId: null,
  dictation: null,
  cloudCredentials: null,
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

/**
 * v0.4: keep the mascot state in sync with ACTUAL speech playback.
 * Thinking (LLM generating) and speaking (audio playing) overlap freely;
 * the mouth follows real audio, not the fact that text is still streaming.
 */
export function syncCompanionForSpeech(): void {
  const s = store.get()
  if (s.speechPlaying) {
    // idle→speaking is intentionally not a legal direct jump (state machine
    // contract); route through thinking, which is legal from both idle and
    // thinking, then speaking.
    if (s.companionState === 'thinking' || s.companionState === 'idle') {
      setCompanionState('thinking')
      setCompanionState('speaking')
    }
    return
  }
  if (s.companionState === 'speaking') {
    // Audio stopped: back to thinking while text is still generating, else idle.
    if (s.speechGenerating || s.activeRequestId !== null) setCompanionState('thinking')
    else setCompanionState('idle')
  }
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
