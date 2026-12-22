/** Shared types for Blob main / preload / renderer. */

export type CompanionState =
  | 'idle'
  | 'listening'
  | 'recording'
  | 'transcribing'
  | 'transcript-ready'
  | 'thinking'
  | 'speaking'
  | 'error'
  | 'offline'

export type FaceState =
  | 'idle'
  | 'listening'
  | 'transcribing'
  | 'thinking'
  | 'speaking'
  | 'laughing'
  | 'sleepy'
  | 'error'
  | 'offline'

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  /** While streaming, the assistant message is incomplete. */
  streaming?: boolean
  /** Wall-clock ms of the request, if known. */
  durationMs?: number
  error?: string
}

export interface ActiveWindowContext {
  appName: string
  processName: string
  windowTitle: string
  capturedAt: number
}

export interface ModelInfo {
  name: string
  sizeBytes?: number
  families?: string[]
}

export interface HardwareInfo {
  os: string
  osVersion: string
  arch: string
  cpuModel: string
  cpuCores: number
  totalMemGB: number
  freeMemGB: number
  platform: NodeJS.Platform
}

export interface PullProgress {
  requestId: string
  model: string
  status: string
  digest?: string
  total?: number
  completed?: number
  /** 0..100 when total is known, else undefined. */
  percent?: number
  error?: string
  done?: boolean
}

export type OllamaStatus =
  | 'checking'
  | 'not-installed'   // nothing answered on the port
  | 'starting'        // answered with an error mid-startup (rare)
  | 'ready'
  | 'error'           // reachable but unexpected response

export interface ChatChunk {
  requestId: string
  content: string
  done: boolean
  doneReason?: string
  error?: string
}

export type ThemeMode = 'light' | 'dark' | 'system'
export type SttLanguage = 'auto' | 'en' | 'tl'
export type Personality = 'playful' | 'chill' | 'professional'
export type BackendKind = 'embedded' | 'ollama'
export type DisplayMode = 'dashboard' | 'both' | 'notch'
export type NotchPosition = 'top-center' | 'top-left' | 'top-right' | 'bottom-center'

export interface Settings {
  buddyName: string
  systemPrompt: string
  theme: ThemeMode
  startMinimized: boolean
  defaultOverlayVisible: boolean
  selectedModel: string | null // Ollama backend model tag
  hotkey: string
  shareContext: boolean
  rememberConversations: boolean
  voiceEnabled: boolean
  ttsEnabled: boolean
  autoSendTranscript: boolean
  sttLanguage: SttLanguage
  ttsVoice: string | null
  speechRate: number
  whisperDownloaded: boolean
  kokoroDownloaded: boolean
  // v0.2 additions
  backend: BackendKind
  llmModelId: string
  personality: Personality
  displayMode: DisplayMode
  notchPosition: NotchPosition
  notchAlwaysOnTop: boolean
  dashboardAlwaysOnTop: boolean
  setupDismissed: boolean
}

export interface SavedConversation {
  id: string
  startedAt: number
  messages: ChatMessage[]
}

// ---------------- Setup & Health (v0.2) ----------------

export type HealthStatus = 'ready' | 'missing' | 'warning' | 'off'

export type HealthFixId =
  | 'download-llm'
  | 'download-stt'
  | 'download-tts'
  | 'test-mic'
  | 'fix-hotkey'
  | 'toggle-context'
  | 'enable-mic'
  | 'open-ai-settings'
  | 'install-ollama'

export interface HealthComponent {
  id: string
  label: string
  emoji: string
  status: HealthStatus
  detail: string
  fix?: HealthFixId
  fixLabel?: string
  optional: boolean
}

export interface HealthReport {
  components: HealthComponent[]
  /** True when chat can work (a brain is available). */
  ready: boolean
  /** True when everything is green. */
  allReady: boolean
}

export interface DownloadProgressInfo {
  fileId: string
  url?: string
  dest?: string
  loaded?: number
  total?: number
  percent?: number
  resumed?: boolean
  done?: boolean
  error?: string
}

export interface LlmStateInfo {
  state: 'idle' | 'loading' | 'ready'
  modelId: string
  error?: string
  verified: boolean
  fileExists: boolean
}

export interface LlmCatalogItem {
  id: string
  label: string
  repo: string
  file: string
  sizeBytes: number
  license: string
  minRamGB: number
  recommended: boolean
  note: string
}
