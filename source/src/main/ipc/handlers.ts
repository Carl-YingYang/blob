/**
 * Typed IPC handler registry — the complete renderer<->main surface.
 * Only the channels listed in @shared/ipc are registered; everything else
 * is ignored (strict allowlist).
 */
import { BrowserWindow, ipcMain } from 'electron'
import type { IpcMainInvokeEvent } from 'electron'
import { IPC } from '@shared/ipc'
import type { ChatMessage, NotchPosition, Settings } from '@shared/types'
import type { AppController } from '../controller'
import type { HealthFix } from '../services/setupHealth'

export function registerIpcHandlers(controller: AppController): void {
  // ---------------- settings
  ipcMain.handle(IPC.SettingsGet, () => controller.getSettings())

  ipcMain.handle(IPC.SettingsSet, (_e: IpcMainInvokeEvent, patch: Partial<Settings>) => {
    return controller.updateSettings(patch ?? {})
  })

  ipcMain.handle(IPC.SettingsResetPrivacy, () => controller.resetPrivacy())

  // ---------------- app / hardware
  ipcMain.handle(IPC.AppInfo, () => ({
    version: process.env.BLOB_VERSION ?? '0.2.0',
    platform: process.platform
  }))

  ipcMain.handle(IPC.HardwareInfo, () => controller.hardwareInfo())

  ipcMain.handle(IPC.Quit, () => void controller.quit())

  // ---------------- windows
  ipcMain.handle(IPC.OverlayCollapse, () => {
    controller.broadcast('blob:overlay:expanded-changed', { expanded: false })
    return true
  })

  ipcMain.handle(IPC.OverlayExpand, () => {
    void controller.activateOverlay(true)
    return true
  })

  ipcMain.handle(IPC.OverlayToggle, () => {
    void controller.activateOverlay(true)
    return true
  })

  ipcMain.handle('blob:notch:mouse-shape', (_e: IpcMainInvokeEvent, overShape: boolean) => {
    controller.setNotchMouseShape(Boolean(overShape))
    return true
  })

  ipcMain.handle(IPC.DashboardShow, (_e: IpcMainInvokeEvent, tab?: string) => {
    controller.openDashboard(tab)
    return true
  })

  // ---------------- ollama (Advanced backend)
  ipcMain.handle(IPC.OllamaStatus, () => controller.ollamaStatusList())

  ipcMain.handle(IPC.OllamaListModels, async () => {
    const status = await controller.ollamaStatusList()
    return status.models
  })

  ipcMain.handle(IPC.OllamaPull, (e: IpcMainInvokeEvent, args: { requestId: string; model: string }) => {
    if (!args || typeof args.model !== 'string') return false
    void controller.pullModel(args.requestId, args.model, e.sender)
    return true
  })

  ipcMain.handle(IPC.OllamaPullCancel, (_e: IpcMainInvokeEvent, requestId: string) => {
    controller.cancelPull(requestId)
    return true
  })

  ipcMain.handle(IPC.OllamaChat, (e: IpcMainInvokeEvent, args: { requestId: string; text: string; history: ChatMessage[] }) => {
    if (!args || typeof args.text !== 'string' || !Array.isArray(args.history)) return false
    void controller.chat(args.requestId, args.text, args.history, e.sender)
    return true
  })

  ipcMain.handle(IPC.OllamaChatCancel, (_e: IpcMainInvokeEvent, requestId: string) => {
    controller.cancelChat(requestId)
    return true
  })

  // ---------------- embedded LLM engine (v0.2)
  ipcMain.handle(IPC.LlmState, () => controller.llmState())

  ipcMain.handle(IPC.LlmModels, () => controller.availableLlmModels())

  ipcMain.handle(IPC.LlmGetReady, (e: IpcMainInvokeEvent, args: { requestId: string; modelId?: string }) => {
    const modelId = args?.modelId ?? controller.getSettings().llmModelId
    void controller.downloadLlmModel(args?.requestId ?? 'get-ready', modelId, e.sender)
    return true
  })

  ipcMain.handle(IPC.LlmGetReadyCancel, () => {
    controller.cancelGetReady()
    return true
  })

  ipcMain.handle(IPC.LlmLoadNow, () => controller.loadLlmNow())

  ipcMain.handle(IPC.LlmUnload, () => {
    controller.unloadLlm()
    return true
  })

  // ---------------- setup & health (v0.2)
  ipcMain.handle(IPC.HealthGet, () => controller.health())

  ipcMain.handle(IPC.HealthMicResult, (_e: IpcMainInvokeEvent, ok: boolean) => {
    controller.reportMic(Boolean(ok))
    return true
  })

  ipcMain.handle(IPC.HealthFix, (_e: IpcMainInvokeEvent, fix: HealthFix) => {
    return controller.fix(fix)
  })

  // ---------------- cloud AI (v0.3) — keys never cross IPC as plaintext
  ipcMain.handle(IPC.CloudSaveCredential, (_e: IpcMainInvokeEvent, args: { provider: string; apiKey: string }) => {
    if (!args || typeof args.provider !== 'string' || typeof args.apiKey !== 'string') {
      return { ok: false, message: 'Invalid request.' }
    }
    return controller.saveCloudCredential(args.provider, args.apiKey)
  })

  ipcMain.handle(IPC.CloudRemoveCredential, (_e: IpcMainInvokeEvent, provider: string) => {
    if (typeof provider !== 'string') return false
    return controller.removeCloudCredential(provider)
  })

  ipcMain.handle(IPC.CloudCredentialStatus, (_e: IpcMainInvokeEvent, provider?: string) => {
    return controller.cloudCredentialStatus(provider)
  })

  ipcMain.handle(IPC.CloudListModels, (e: IpcMainInvokeEvent, provider: string) => {
    if (typeof provider !== 'string') {
      return { ok: false, models: [], message: 'Invalid request.', kind: 'error' }
    }
    return controller.listCloudModels(provider, e.sender)
  })

  ipcMain.handle(IPC.CloudTestConnection, (e: IpcMainInvokeEvent, provider: string) => {
    if (typeof provider !== 'string') {
      return { ok: false, message: 'Invalid request.', kind: 'error' }
    }
    return controller.testCloudConnection(provider, e.sender)
  })

  // ---------------- context
  ipcMain.handle(IPC.ContextGet, () => controller.getContext())
  ipcMain.handle(IPC.ContextRefresh, () => controller.refreshContext())
  ipcMain.handle(IPC.ContextClear, () => controller.clearContext())

  // ---------------- conversations
  ipcMain.handle(IPC.ConversationSave, (_e: IpcMainInvokeEvent, messages: ChatMessage[]) => {
    if (!Array.isArray(messages)) return false
    return controller.conversations.save(messages)
  })
  ipcMain.handle(IPC.ConversationLoad, () => controller.conversations.load())
  ipcMain.handle(IPC.ConversationDelete, () => controller.conversations.delete())
}

export function senderWindow(e: IpcMainInvokeEvent): BrowserWindow | null {
  return BrowserWindow.fromWebContents(e.sender)
}

// Keep NotchPosition type referenced for the preload typing surface.
export type { NotchPosition }
