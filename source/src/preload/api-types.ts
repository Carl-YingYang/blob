/**
 * The typed contract of the preload bridge (`window.blob`).
 * The renderer may ONLY use these functions — no raw Node APIs.
 */
import type {
  ActiveWindowContext,
  ChatChunk,
  ChatMessage,
  CompanionState,
  HardwareInfo,
  OllamaStatus,
  PullProgress,
  SavedConversation,
  Settings
} from '@shared/types'

export interface TagModelLite {
  name: string
  size?: number
  families?: string[]
}

export interface AppInfo {
  version: string
  platform: NodeJS.Platform
  quitUrl: string
}

export type Unsubscribe = () => void

export interface BlobApi {
  // settings
  getSettings(): Promise<Settings>
  setSettings(patch: Partial<Settings>): Promise<Settings>
  resetPrivacy(): Promise<void>
  onSettingsChanged(cb: (payload: { settings: Settings; hotkeyError?: string }) => void): Unsubscribe

  // app
  appInfo(): Promise<AppInfo>
  hardwareInfo(): Promise<HardwareInfo>
  quit(): Promise<void>

  // overlay
  collapseOverlay(): Promise<boolean>
  expandOverlay(): Promise<boolean>
  onExpandedChanged(cb: (payload: { expanded: boolean }) => void): Unsubscribe

  // ollama
  ollamaStatus(): Promise<{ status: OllamaStatus; models: TagModelLite[] }>
  listModels(): Promise<TagModelLite[]>
  pullModel(requestId: string, model: string): Promise<boolean>
  cancelPull(requestId: string): Promise<boolean>
  onPullProgress(cb: (p: PullProgress) => void): Unsubscribe
  onModelsChanged(cb: (p: { models: TagModelLite[] }) => void): Unsubscribe
  chat(requestId: string, text: string, history: ChatMessage[]): Promise<boolean>
  cancelChat(requestId: string): Promise<boolean>
  onChatChunk(cb: (p: ChatChunk) => void): Unsubscribe

  // context
  getContext(): Promise<ActiveWindowContext | null>
  refreshContext(): Promise<ActiveWindowContext | null>
  clearContext(): Promise<void>
  onContextChanged(cb: (context: ActiveWindowContext | null) => void): Unsubscribe

  // state pushes
  onCompanionState(cb: (p: { state: CompanionState; caption?: string }) => void): Unsubscribe
  onPauseChanged(cb: (p: { paused: boolean }) => void): Unsubscribe

  // conversations
  saveConversation(messages: ChatMessage[]): Promise<boolean>
  loadConversation(): Promise<SavedConversation | null>
  deleteConversation(): Promise<boolean>

  // v0.2 — embedded LLM engine
  llmState(): Promise<LlmStateInfo>
  llmModels(): Promise<LlmCatalogItem[]>
  getReady(requestId: string, modelId?: string): Promise<boolean>
  cancelGetReady(): Promise<boolean>
  loadLlmNow(): Promise<{ ok: boolean; message?: string }>
  unloadLlm(): Promise<boolean>
  onLlmState(cb: (state: LlmStateInfo) => void): Unsubscribe
  onDownloadProgress(cb: (p: DownloadProgressInfo) => void): Unsubscribe

  // v0.2 — setup & health
  health(): Promise<import('@shared/types').HealthReport>
  reportMic(ok: boolean): Promise<boolean>
  fixHealth(fix: import('@shared/types').HealthFixId): Promise<{ ok: boolean; message?: string }>

  // v0.2 — windows
  showDashboard(tab?: string): Promise<boolean>
  notchMouseShape(overShape: boolean): Promise<boolean>
  onNavigate(cb: (tab: string) => void): Unsubscribe

  // v0.3 — cloud AI (keys NEVER cross IPC; only booleans/status come back)
  cloudSaveCredential(provider: string, apiKey: string): Promise<{ ok: boolean; message?: string }>
  cloudRemoveCredential(provider: string): Promise<boolean>
  cloudCredentialStatus(provider?: string): Promise<import('@shared/types').CloudCredentialInfo[]>
  cloudListModels(provider: string): Promise<{ ok: boolean; models: import('@shared/types').CloudModelInfo[]; message?: string; kind?: string }>
  cloudTestConnection(provider: string): Promise<import('@shared/types').CloudTestResult>

  // smoke self-test (used only by the build pipeline)
  smokeSpeechReport(payload: unknown): void
}



import type { DownloadProgressInfo, LlmCatalogItem, LlmStateInfo } from '@shared/types'
export type { DownloadProgressInfo, LlmCatalogItem, LlmStateInfo }
