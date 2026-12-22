import { contextBridge, ipcRenderer } from 'electron'
import type { IpcRendererEvent } from 'electron'
import { IPC } from '../shared/ipc'
import type { BlobApi, TagModelLite, Unsubscribe } from './api-types'
import type {
  ActiveWindowContext,
  ChatChunk,
  ChatMessage,
  CompanionState,
  DownloadProgressInfo,
  HealthFixId,
  LlmStateInfo,
  PullProgress,
  Settings
} from '@shared/types'

function subscribe<T>(channel: string, cb: (payload: T) => void): Unsubscribe {
  const listener = (_e: IpcRendererEvent, payload: T): void => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: BlobApi = {
  // settings
  getSettings: () => ipcRenderer.invoke(IPC.SettingsGet),
  setSettings: (patch) => ipcRenderer.invoke(IPC.SettingsSet, patch),
  resetPrivacy: () => ipcRenderer.invoke(IPC.SettingsResetPrivacy),
  onSettingsChanged: (cb) => subscribe<{ settings: Settings; hotkeyError?: string }>(IPC.SettingsChangedPush, cb),

  // app
  appInfo: () => ipcRenderer.invoke(IPC.AppInfo),
  hardwareInfo: () => ipcRenderer.invoke(IPC.HardwareInfo),
  quit: () => ipcRenderer.invoke(IPC.Quit),

  // overlay
  collapseOverlay: () => ipcRenderer.invoke(IPC.OverlayCollapse),
  expandOverlay: () => ipcRenderer.invoke(IPC.OverlayExpand),
  onExpandedChanged: (cb) => subscribe<{ expanded: boolean }>('blob:overlay:expanded-changed', cb),

  // ollama
  ollamaStatus: () => ipcRenderer.invoke(IPC.OllamaStatus),
  listModels: () => ipcRenderer.invoke(IPC.OllamaListModels),
  pullModel: (requestId, model) => ipcRenderer.invoke(IPC.OllamaPull, { requestId, model }),
  cancelPull: (requestId) => ipcRenderer.invoke(IPC.OllamaPullCancel, requestId),
  onPullProgress: (cb) => subscribe<PullProgress>(IPC.PullProgressPush, cb),
  onModelsChanged: (cb) => subscribe<{ models: TagModelLite[] }>(IPC.ModelsChangedPush, cb),
  chat: (requestId, text, history) => ipcRenderer.invoke(IPC.OllamaChat, { requestId, text, history }),
  cancelChat: (requestId) => ipcRenderer.invoke(IPC.OllamaChatCancel, requestId),
  onChatChunk: (cb) => subscribe<ChatChunk>(IPC.ChatChunkPush, cb),

  // context
  getContext: () => ipcRenderer.invoke(IPC.ContextGet),
  refreshContext: () => ipcRenderer.invoke(IPC.ContextRefresh),
  clearContext: () => ipcRenderer.invoke(IPC.ContextClear),
  onContextChanged: (cb) => subscribe<ActiveWindowContext | null>(IPC.ContextChangedPush, (p) => cb(p)),

  // state pushes
  onCompanionState: (cb) => subscribe<{ state: CompanionState; caption?: string }>(IPC.CompanionStatePush, cb),
  onPauseChanged: (cb) => subscribe<{ paused: boolean }>(IPC.PauseChangedPush, cb),

  // conversations
  saveConversation: (messages: ChatMessage[]) => ipcRenderer.invoke(IPC.ConversationSave, messages),
  loadConversation: () => ipcRenderer.invoke(IPC.ConversationLoad),
  deleteConversation: () => ipcRenderer.invoke(IPC.ConversationDelete),

  // v0.2 — embedded LLM engine
  llmState: () => ipcRenderer.invoke(IPC.LlmState),
  llmModels: () => ipcRenderer.invoke(IPC.LlmModels),
  getReady: (requestId, modelId) => ipcRenderer.invoke(IPC.LlmGetReady, { requestId, modelId }),
  cancelGetReady: () => ipcRenderer.invoke(IPC.LlmGetReadyCancel),
  loadLlmNow: () => ipcRenderer.invoke(IPC.LlmLoadNow),
  unloadLlm: () => ipcRenderer.invoke(IPC.LlmUnload),
  onLlmState: (cb) => subscribe<LlmStateInfo>(IPC.LlmStatePush, cb),
  onDownloadProgress: (cb) => subscribe<DownloadProgressInfo>(IPC.DownloadProgressPush, cb),

  // v0.2 — setup & health
  health: () => ipcRenderer.invoke(IPC.HealthGet),
  reportMic: (ok) => ipcRenderer.invoke(IPC.HealthMicResult, ok),
  fixHealth: (fix: HealthFixId) => ipcRenderer.invoke(IPC.HealthFix, fix),

  // v0.2 — windows
  showDashboard: (tab) => ipcRenderer.invoke(IPC.DashboardShow, tab),
  notchMouseShape: (overShape) => ipcRenderer.invoke(IPC.NotchMouseShape, overShape),
  onNavigate: (cb) => subscribe<{ tab: string }>('blob:dashboard:navigate', (p) => cb(p.tab)),

  // v0.3 — cloud AI (the API key is typed once and sent to main for
  // encryption; nothing sensitive is ever returned across this bridge)
  cloudSaveCredential: (provider, apiKey) => ipcRenderer.invoke(IPC.CloudSaveCredential, { provider, apiKey }),
  cloudRemoveCredential: (provider) => ipcRenderer.invoke(IPC.CloudRemoveCredential, provider),
  cloudCredentialStatus: (provider) => ipcRenderer.invoke(IPC.CloudCredentialStatus, provider),
  cloudListModels: (provider) => ipcRenderer.invoke(IPC.CloudListModels, provider),
  cloudTestConnection: (provider) => ipcRenderer.invoke(IPC.CloudTestConnection, provider),

  // smoke self-test hook (no-op in normal runs)
  smokeSpeechReport: (payload) => ipcRenderer.send('blob:smoke:speech', payload)
}

contextBridge.exposeInMainWorld('blob', api)
