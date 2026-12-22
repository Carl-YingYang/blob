/**
 * AppController — central coordinator of the main process (v0.2).
 * Owns stores, windows (dashboard + notch), tray, hotkey, context capture,
 * the embedded LLM engine, model downloads and the Setup & Health state.
 */
import { app, BrowserWindow, globalShortcut, safeStorage } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { IPC } from '@shared/ipc'
import {
  LLM_MODELS,
  buildSystemPrompt,
  canTransition,
  computeTargets,
  llmModelById
} from '@shared/constants'
import type {
  ActiveWindowContext,
  ChatMessage,
  CloudCredentialInfo,
  CloudModelInfo,
  CloudProviderId,
  CloudTestResult,
  CompanionState,
  NotchPosition,
  Settings
} from '@shared/types'
import { SettingsStore } from './store/settings'
import { ConversationStore } from './store/conversations'
import { CloudCredentialStore } from './store/cloudCredentials'
import { chatStream, checkStatus, listModels, OllamaUnavailableError, pullModel } from './services/ollama'
import type { OllamaTagModel } from './services/ollama'
import { cloudChatStream, listCloudModels as fetchCloudModels, sanitizeCloudError, testCloudConnection, evaluateCloudReadiness } from './services/cloud'
import { cloudProviderById } from '@shared/constants'
import { buildChatMessages } from './services/prompt'
import { LlmEngine } from './llm/engine'
import { getActiveWindow } from './services/activeWindow'
import { hardwareInfo } from './services/hardware'
import { downloadFile, sha256File } from './services/downloader'
import { computeHealth } from './services/setupHealth'
import type { HealthFix } from './services/setupHealth'
import { normalizeHotkey, validateHotkey } from './shortcuts/hotkey'
import { DisplayManager, NotchDisplay, DeviceDisplay } from './display/DisplayTarget'
import {
  applyNotchPreferences,
  collapseOverlay,
  createOverlay,
  expandOverlay,
  getOverlay,
  isOverlayExpanded,
  isOverlayVisible,
  setClickThrough,
  setOverlayVisible
} from './windows/overlay'
import { applyDashboardAlwaysOnTop, closeDashboardForQuit, createDashboard, getDashboard, showDashboard } from './windows/dashboard'

interface PullRequest {
  model: string
  controller: AbortController
}
interface ChatRequest {
  controller: AbortController
}

export class AppController {
  readonly settingsStore: SettingsStore
  readonly conversations: ConversationStore
  readonly engine = new LlmEngine()
  /** Encrypted provider API keys (safeStorage) — main process only. */
  readonly cloudCredentials: CloudCredentialStore
  private pulls = new Map<string, PullRequest>()
  private chats = new Map<string, ChatRequest>()
  private getReadyAbort: AbortController | null = null
  private latestContext: ActiveWindowContext | null = null
  private lastState: CompanionState | undefined
  private paused = false
  private hotkeyRegistered = false
  private micKnown = false
  private micOk = false
  private ollamaStatus: 'ready' | 'not-installed' | 'error' | 'checking' | 'starting' = 'checking'
  private uiListeners = new Set<() => void>()
  private userDataDir: string
  private rendererUrl: string

  constructor(userDataDir: string, rendererUrl: string) {
    this.userDataDir = userDataDir
    this.rendererUrl = rendererUrl
    this.settingsStore = new SettingsStore(userDataDir)
    this.conversations = new ConversationStore(userDataDir)
    const notch = new NotchDisplay(() => getOverlay())
    const device = new DeviceDisplay()
    this.display = new DisplayManager(notch, device)
    // Dashboard always-on-top reads the current setting (avoids a cycle).
    ;(globalThis as { __BLOB_SETTINGS_GET__?: () => boolean }).__BLOB_SETTINGS_GET__ = () =>
      this.settingsStore.get().dashboardAlwaysOnTop
    this.engine.onState(() => {
      this.broadcast(IPC.LlmStatePush, this.llmState())
      this.notifyUi()
    })
    // Encrypted cloud API keys: one file per app, OS-backed encryption.
    this.cloudCredentials = new CloudCredentialStore(
      path.join(userDataDir, 'cloud-credentials.enc'),
      safeStorage
    )
  }

  readonly display: DisplayManager

  // ------------------------------------------------------------- paths

  get modelsDir(): string {
    return path.join(this.userDataDir, 'models')
  }

  private llmModelPath(): string | null {
    const model = llmModelById(this.settingsStore.get().llmModelId)
    if (!model) return null
    return path.join(this.modelsDir, model.file)
  }

  private llmVerified(): boolean {
    const p = this.llmModelPath()
    if (!p) return false
    try {
      const meta = JSON.parse(fs.readFileSync(`${p}.verified.json`, 'utf-8')) as { sha256?: string }
      return typeof meta.sha256 === 'string' && meta.sha256.length === 64
    } catch {
      return false
    }
  }

  llmState(): { state: string; modelId: string; error?: string; verified: boolean; fileExists: boolean } {
    const p = this.llmModelPath()
    return {
      state: this.engine.state,
      modelId: this.settingsStore.get().llmModelId,
      error: this.engine.lastError ?? undefined,
      verified: this.llmVerified(),
      fileExists: p ? fs.existsSync(p) : false
    }
  }

  // ------------------------------------------------------------- lifecycle

  initialize(): void {
    const settings = this.settingsStore.get()
    const targets = computeTargets(settings.displayMode)
    if (targets.notch) {
      createOverlay(this.rendererUrl, preloadPath(), {
        position: settings.notchPosition,
        alwaysOnTop: settings.notchAlwaysOnTop,
        visibleByDefault: settings.defaultOverlayVisible
      })
    }
    if (targets.dashboard) {
      createDashboard(this.rendererUrl, preloadPath())
    }
    this.registerHotkey(settings.hotkey)
    this.setupPermissionHandlers()
    applyDashboardAlwaysOnTop()
    app.on('second-instance', () => {
      showDashboard(true)
    })
  }

  private setupPermissionHandlers(): void {
    // Microphone access is requested explicitly from the renderer when the
    // user presses the mic button. Everything else is denied.
    const allowed = new Set(['media', 'audioCapture'])
    app.whenReady().then(() => {
      const win = getDashboard() ?? getOverlay()
      const ses = win?.webContents.session
      if (!ses) return
      ses.setPermissionRequestHandler((_wc, permission, callback) => {
        callback(allowed.has(permission))
      })
      ses.setPermissionCheckHandler((_wc, permission) => allowed.has(permission))
    })
  }

  onUiChanged(cb: () => void): void {
    this.uiListeners.add(cb)
  }

  private notifyUi(): void {
    for (const cb of this.uiListeners) cb()
  }

  broadcast(channel: string, payload: unknown): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(channel, payload)
    }
  }

  // ------------------------------------------------------------- hotkey

  registerHotkey(accelerator: string): { ok: boolean; reason?: string } {
    const check = validateHotkey(accelerator)
    if (!check.ok) {
      this.hotkeyRegistered = false
      return { ok: false, reason: check.reason }
    }
    const normalized = normalizeHotkey(accelerator)
    const ok = globalShortcut.register(normalized, () => {
      void this.activateOverlay(true)
    })
    this.hotkeyRegistered = ok
    if (!ok) {
      globalShortcut.unregister(normalized)
      return { ok: false, reason: 'Another application already owns this shortcut.' }
    }
    return { ok: true }
  }

  unregisterHotkey(): void {
    globalShortcut.unregisterAll()
    this.hotkeyRegistered = false
  }

  // ------------------------------------------------------- overlay + context

  /**
   * Hotkey activation: capture the previous foreground window BEFORE the
   * notch appears, then open/expand (or collapse if already expanded).
   */
  async activateOverlay(focus: boolean): Promise<void> {
    const overlay = getOverlay()
    if (overlay && overlay.isVisible() && isOverlayExpanded()) {
      collapseOverlay()
      return
    }
    // Capture first (Windows may otherwise report Blob itself as active).
    const ctx = await getActiveWindow(this.userDataDir)
    if (ctx) this.setContext(ctx, false)
    expandOverlay(focus)
  }

  setContext(ctx: ActiveWindowContext | null, broadcast = true): void {
    this.latestContext = ctx
    if (broadcast) this.broadcast(IPC.ContextChangedPush, { context: ctx })
    this.notifyUi()
  }

  async refreshContext(): Promise<ActiveWindowContext | null> {
    const ctx = await getActiveWindow(this.userDataDir)
    this.setContext(ctx)
    return ctx
  }

  getContext(): ActiveWindowContext | null {
    return this.latestContext
  }

  clearContext(): void {
    this.setContext(null)
  }

  toggleOverlayVisible(): void {
    setOverlayVisible(!isOverlayVisible())
    this.notifyUi()
  }

  isOverlayVisible(): boolean {
    return isOverlayVisible()
  }

  openDashboard(tab?: string): void {
    showDashboard(true)
    if (tab) this.broadcast('blob:dashboard:navigate', { tab })
    this.notifyUi()
  }

  // ------------------------------------------------------------- display modes

  /** Apply the display mode + notch preferences from settings (R3/R4). */
  applyDisplayMode(): void {
    const settings = this.settingsStore.get()
    const targets = computeTargets(settings.displayMode)
    // Dashboard
    if (targets.dashboard) {
      createDashboard(this.rendererUrl, preloadPath())
      showDashboard(false)
    } else {
      getDashboard()?.hide()
    }
    // Notch
    if (targets.notch) {
      const overlay = getOverlay()
      if (!overlay) {
        createOverlay(this.rendererUrl, preloadPath(), {
          position: settings.notchPosition,
          alwaysOnTop: settings.notchAlwaysOnTop,
          visibleByDefault: true
        })
      } else {
        applyNotchPreferences({
          position: settings.notchPosition,
          alwaysOnTop: settings.notchAlwaysOnTop
        })
        setOverlayVisible(true)
      }
    } else {
      setOverlayVisible(false)
    }
    applyDashboardAlwaysOnTop()
  }

  setNotchPreferences(position: NotchPosition, alwaysOnTop: boolean): void {
    applyNotchPreferences({ position, alwaysOnTop })
  }

  setNotchMouseShape(overShape: boolean): void {
    setClickThrough(!overShape)
  }

  // ------------------------------------------------------------- pause

  isPaused(): boolean {
    return this.paused
  }

  togglePause(): void {
    this.paused = !this.paused
    if (this.paused) {
      this.unregisterHotkey()
      setOverlayVisible(false)
      getDashboard()?.hide()
      this.lastState = 'offline'
      this.broadcast(IPC.CompanionStatePush, { state: 'offline' satisfies CompanionState })
    } else {
      this.registerHotkey(this.settingsStore.get().hotkey)
      this.applyDisplayMode()
      this.lastState = 'idle'
      this.broadcast(IPC.CompanionStatePush, { state: 'idle' satisfies CompanionState })
    }
    this.broadcast(IPC.PauseChangedPush, { paused: this.paused })
    this.notifyUi()
  }

  // ------------------------------------------------------------- state

  /** Broadcast a companion state, enforcing the documented transition graph. */
  pushState(state: CompanionState): boolean {
    if (this.lastState !== undefined && !canTransition(this.lastState, state)) {
      return false
    }
    this.lastState = state
    this.broadcast(IPC.CompanionStatePush, { state })
    return true
  }

  // ------------------------------------------------------------- settings

  getSettings(): Settings {
    return this.settingsStore.get()
  }

  updateSettings(patch: Partial<Settings>): Settings {
    const before = this.settingsStore.get()
    const next = this.settingsStore.set(patch)
    if (patch.hotkey !== undefined && patch.hotkey !== before.hotkey && !this.paused) {
      this.unregisterHotkey()
      const res = this.registerHotkey(next.hotkey)
      if (!res.ok) {
        // Roll back to the previous working hotkey.
        this.settingsStore.set({ hotkey: before.hotkey })
        this.registerHotkey(before.hotkey)
        this.broadcast(IPC.SettingsChangedPush, {
          settings: this.settingsStore.get(),
          hotkeyError: res.reason
        })
        return this.settingsStore.get()
      }
    }
    if (patch.displayMode !== undefined && patch.displayMode !== before.displayMode) {
      this.applyDisplayMode()
    }
    if (
      (patch.notchPosition !== undefined && patch.notchPosition !== before.notchPosition) ||
      (patch.notchAlwaysOnTop !== undefined && patch.notchAlwaysOnTop !== before.notchAlwaysOnTop)
    ) {
      this.setNotchPreferences(next.notchPosition, next.notchAlwaysOnTop)
    }
    if (patch.dashboardAlwaysOnTop !== undefined) applyDashboardAlwaysOnTop()
    this.broadcast(IPC.SettingsChangedPush, { settings: this.settingsStore.get() })
    this.notifyUi()
    return next
  }

  resetPrivacy(): void {
    this.settingsStore.set({ rememberConversations: false })
    this.conversations.delete()
    this.broadcast(IPC.SettingsChangedPush, { settings: this.settingsStore.get() })
  }

  // ------------------------------------------------------- setup & health

  health(): ReturnType<typeof computeHealth> {
    const settings = this.settingsStore.get()
    void this.refreshOllamaStatus()
    const input = {
      settings,
      llmModelFileExists: Boolean(this.llmModelPath() && fs.existsSync(this.llmModelPath() as string)),
      llmVerified: this.llmVerified(),
      ollamaStatus: this.ollamaStatus,
      hotkeyRegistered: this.hotkeyRegistered,
      micKnown: this.micKnown,
      micOk: this.micOk,
      cloudKeyConfigured: this.cloudCredentials.has(settings.cloudProvider)
    }
    return computeHealth(input)
  }

  reportMic(ok: boolean): void {
    this.micKnown = true
    this.micOk = ok
    this.notifyUi()
  }

  /** Execute a Fix action from the Setup & Health page. */
  fix(component: HealthFix): { ok: boolean; message?: string } {
    switch (component) {
      case 'toggle-context': {
        const next = !this.settingsStore.get().shareContext
        this.updateSettings({ shareContext: next })
        return { ok: true }
      }
      case 'enable-mic':
        this.updateSettings({ voiceEnabled: true })
        return { ok: true }
      case 'fix-hotkey':
        this.unregisterHotkey()
        return this.registerHotkey(this.settingsStore.get().hotkey)
      default:
        return { ok: true, message: 'Handled in the renderer.' }
    }
  }

  // ------------------------------------------------------- embedded LLM

  async refreshOllamaStatus(): Promise<void> {
    const result = await checkStatus()
    this.ollamaStatus = result.status === 'ready' ? 'ready' : result.status
  }

  async ollamaStatusResult(): Promise<{ status: string; models: OllamaTagModel[] }> {
    const result = await checkStatus()
    this.ollamaStatus = result.status === 'ready' ? 'ready' : result.status
    if (result.status === 'ready') return { status: 'ready', models: result.models }
    return { status: result.status, models: [] }
  }

  /**
   * One-tap "Get Blob ready" (R1): download the LLM GGUF (resume + checksum +
   * disk check), verify it, then auto-load the engine. STT/TTS downloads are
   * user-triggered in the renderer; this endpoint covers the brain.
   */
  async downloadLlmModel(requestId: string, modelId: string, sender: Electron.WebContents): Promise<void> {
    const model = llmModelById(modelId)
    if (!model) {
      sender.send(IPC.DownloadProgressPush, {
        fileId: 'llm',
        requestId,
        error: `Unknown model: ${modelId}`,
        done: true
      })
      return
    }
    // Switch the selected model if asked.
    if (this.settingsStore.get().llmModelId !== modelId) {
      this.settingsStore.set({ llmModelId: modelId })
    }
    this.getReadyAbort?.abort()
    const abort = new AbortController()
    this.getReadyAbort = abort
    this.broadcast(IPC.LlmStatePush, { ...this.llmState(), state: 'loading' })
    try {
      await downloadFile({
        fileId: 'llm',
        url: model.url,
        dest: path.join(this.modelsDir, model.file),
        sha256: model.sha256,
        expectedSize: model.sizeBytes,
        signal: abort.signal,
        onProgress: (p) => {
          sender.send(IPC.DownloadProgressPush, { ...p, requestId, done: false })
        }
      })
      // Mark verified with the actual checksum.
      const digest = await sha256File(path.join(this.modelsDir, model.file))
      fs.writeFileSync(
        path.join(this.modelsDir, `${model.file}.verified.json`),
        JSON.stringify({ sha256: digest, modelId, checkedAt: new Date().toISOString() }, null, 2),
        'utf-8'
      )
      sender.send(IPC.DownloadProgressPush, { fileId: 'llm', requestId, dest: model.file, loaded: model.sizeBytes, total: model.sizeBytes, percent: 100, done: true })
      this.broadcast(IPC.LlmStatePush, this.llmState())
      // Auto-load so chat works right after "Get Blob ready".
      await this.engine.load(path.join(this.modelsDir, model.file), 0)
      this.broadcast(IPC.LlmStatePush, this.llmState())
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Download failed'
      sender.send(IPC.DownloadProgressPush, { fileId: 'llm', requestId, error: message, done: true })
      this.broadcast(IPC.LlmStatePush, this.llmState())
    } finally {
      this.getReadyAbort = null
      this.notifyUi()
    }
  }

  cancelGetReady(): void {
    this.getReadyAbort?.abort()
    this.getReadyAbort = null
  }

  async loadLlmNow(): Promise<{ ok: boolean; message?: string }> {
    const p = this.llmModelPath()
    if (!p || !fs.existsSync(p)) {
      return { ok: false, message: 'The model is not downloaded yet. Open Setup & Health.' }
    }
    try {
      await this.engine.load(p, 0)
      return { ok: true }
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : 'Load failed' }
    }
  }

  unloadLlm(): void {
    this.engine.unload()
  }

  // ------------------------------------------------------- unified chat

  async chat(
    requestId: string,
    userText: string,
    history: ChatMessage[],
    sender: Electron.WebContents
  ): Promise<void> {
    const settings = this.settingsStore.get()
    const context = settings.shareContext ? this.latestContext : null

    if (settings.backend === 'embedded') {
      const p = this.llmModelPath()
      if (!p || !fs.existsSync(p)) {
        sender.send(IPC.ChatChunkPush, {
          requestId,
          content: '',
          done: true,
          error: 'Blob has no brain yet. Open Setup & Health and press "Download" — it is one tap.'
        })
        return
      }
      if (this.engine.state !== 'ready') {
        sender.send(IPC.ChatChunkPush, {
          requestId,
          content: '',
          done: true,
          error: 'The model is still loading (or was unloaded to save memory). Wait a moment and try again, or press "Load now" in Setup & Health.'
        })
        void this.loadLlmNow()
        return
      }
      const systemPrompt = buildSystemPrompt(settings.personality, settings.systemPrompt)
      const messages = buildChatMessages(systemPrompt, history, userText, context, settings.shareContext)
      const sys = messages[0].content
      const convo = messages.slice(1)
      const last = convo[convo.length - 1]
      const prior = convo.slice(0, -1).filter((m): m is { role: 'user' | 'assistant'; content: string } => m.role !== 'system')
      await this.engine.chat(
        requestId,
        sys,
        prior.map((m) => ({ role: m.role === 'user' ? ('user' as const) : ('assistant' as const), content: m.content })),
        last?.content ?? userText,
        (chunk) => {
          sender.send(IPC.ChatChunkPush, {
            requestId,
            content: chunk.text,
            done: chunk.done,
            error: chunk.error,
            doneReason: chunk.aborted ? 'aborted' : undefined
          })
        }
      )
      return
    }

    // Cloud AI (v0.3): explicit user choice; NEVER a silent fallback.
    if (settings.backend === 'cloud') {
      const gate = evaluateCloudReadiness(settings, this.cloudCredentials.has(settings.cloudProvider))
      if (!gate.ok) {
        sender.send(IPC.ChatChunkPush, { requestId, content: '', done: true, error: gate.error })
        return
      }
      const apiKey = this.cloudCredentials.get(settings.cloudProvider)
      if (!apiKey) {
        sender.send(IPC.ChatChunkPush, {
          requestId,
          content: '',
          done: true,
          error: 'No API key is saved for this provider yet. Add one in Settings → AI Provider.'
        })
        return
      }
      const messages = buildChatMessages(
        buildSystemPrompt(settings.personality, settings.systemPrompt),
        history,
        userText,
        context,
        settings.shareContext
      )
      const abort = new AbortController()
      this.chats.set(requestId, { controller: abort })
      try {
        await cloudChatStream(
          {
            provider: settings.cloudProvider,
            apiKey,
            model: settings.cloudModel,
            messages: messages.map((m) => ({ role: m.role, content: m.content })),
            temperature: 0.7
          },
          {
            onChunk: (text) => {
              sender.send(IPC.ChatChunkPush, { requestId, content: text, done: false })
            },
            onDone: (info) => {
              sender.send(IPC.ChatChunkPush, { requestId, content: '', done: true, doneReason: info.doneReason })
            }
          },
          { signal: abort.signal }
        )
      } catch (err) {
        if (abort.signal.aborted) {
          sender.send(IPC.ChatChunkPush, { requestId, content: '', done: true, doneReason: 'aborted' })
          return
        }
        const cloudErr = sanitizeCloudError(err)
        sender.send(IPC.ChatChunkPush, { requestId, content: '', done: true, error: cloudErr.message })
      } finally {
        this.chats.delete(requestId)
      }
      return
    }

    // Advanced: user-provided Ollama backend.
    if (!settings.selectedModel) {
      sender.send(IPC.ChatChunkPush, {
        requestId,
        content: '',
        done: true,
        error: 'No Ollama model selected. Open Settings > AI (Advanced) or switch back to the built-in engine.'
      })
      return
    }
    const messages = buildChatMessages(
      buildSystemPrompt(settings.personality, settings.systemPrompt),
      history,
      userText,
      context,
      settings.shareContext
    )
    const abort = new AbortController()
    this.chats.set(requestId, { controller: abort })
    try {
      await chatStream(
        settings.selectedModel,
        messages,
        {
          onChunk: (text) => {
            sender.send(IPC.ChatChunkPush, { requestId, content: text, done: false })
            this.display.showAnswerStream(text)
          },
          onDone: (info) => {
            sender.send(IPC.ChatChunkPush, {
              requestId,
              content: '',
              done: true,
              doneReason: info.doneReason
            })
          }
        },
        abort.signal
      )
    } catch (err) {
      if (err instanceof OllamaUnavailableError) {
        sender.send(IPC.ChatChunkPush, {
          requestId,
          content: '',
          done: true,
          error: 'Blob cannot reach Ollama. Is Ollama installed and running? (Advanced setting.)'
        })
        return
      }
      if (err instanceof Error && err.name === 'AbortError') {
        sender.send(IPC.ChatChunkPush, { requestId, content: '', done: true, doneReason: 'aborted' })
        return
      }
      const message = err instanceof Error ? err.message : 'Chat failed'
      sender.send(IPC.ChatChunkPush, { requestId, content: '', done: true, error: message })
    } finally {
      this.chats.delete(requestId)
    }
  }

  cancelChat(requestId: string): void {
    if (this.settingsStore.get().backend === 'embedded') {
      this.engine.stop(requestId)
      return
    }
    this.chats.get(requestId)?.controller.abort()
    this.chats.delete(requestId)
  }

  // ------------------------------------------------------- cloud AI (v0.3)

  /**
   * Encrypt + persist a provider API key. The renderer only ever gets a
   * boolean + message — never the key, never key material.
   */
  saveCloudCredential(provider: string, apiKey: string): { ok: boolean; message?: string } {
    if (!cloudProviderById(provider)) return { ok: false, message: 'Unknown provider.' }
    const res = this.cloudCredentials.set(provider, apiKey)
    if (res.ok) this.notifyUi()
    return res
  }

  removeCloudCredential(provider: string): boolean {
    if (!cloudProviderById(provider)) return false
    const removed = this.cloudCredentials.remove(provider)
    if (removed) this.notifyUi()
    return removed
  }

  /**
   * Per-provider credential status for the UI. Returns only booleans —
   * no key material of any kind.
   */
  cloudCredentialStatus(provider?: string): CloudCredentialInfo[] {
    const all = cloudProviderById(provider ?? '') ? [provider as CloudProviderId] : null
    const providers = all ?? (['groq', 'openai', 'openrouter'] as CloudProviderId[])
    return providers.map((p) => ({
      provider: p,
      status: this.cloudCredentials.has(p) ? 'configured' : this.cloudCredentials.isEncryptionAvailable() ? 'missing' : 'unavailable'
    }))
  }

  /** GET /models via the stored key; only id/ownedBy metadata goes to the UI. */
  async listCloudModels(
    provider: string,
    _sender: Electron.WebContents
  ): Promise<{ ok: boolean; models: CloudModelInfo[]; message?: string; kind?: string }> {
    const preset = cloudProviderById(provider)
    if (!preset) return { ok: false, models: [], message: 'Unknown provider.', kind: 'error' }
    const apiKey = this.cloudCredentials.get(preset.id)
    if (!apiKey) {
      return { ok: false, models: [], message: 'No API key saved for this provider yet.', kind: 'missing-key' }
    }
    try {
      const models = await fetchCloudModels({ provider: preset.id, apiKey })
      return { ok: true, models }
    } catch (err) {
      const cloudErr = sanitizeCloudError(err)
      return { ok: false, models: [], message: cloudErr.message, kind: cloudErr.kind }
    }
  }

  /** Real connectivity test (GET /models) with the stored key. */
  async testCloudConnection(provider: string, _sender: Electron.WebContents): Promise<CloudTestResult> {
    const preset = cloudProviderById(provider)
    if (!preset) return { ok: false, message: 'Unknown provider.', kind: 'error' }
    const apiKey = this.cloudCredentials.get(preset.id)
    return testCloudConnection({ provider: preset.id, apiKey })
  }

  // ------------------------------------------------------------- ollama

  async ollamaStatusList(): Promise<{ status: string; models: OllamaTagModel[] }> {
    return this.ollamaStatusResult()
  }

  async pullModel(requestId: string, model: string, sender: Electron.WebContents): Promise<void> {
    if (this.pulls.has(requestId)) return
    const abort = new AbortController()
    this.pulls.set(requestId, { model, controller: abort })
    let sawSuccess = false
    try {
      await pullModel(
        model,
        (event) => {
          if (event.status === 'success') sawSuccess = true
          const { total, completed } = event
          sender.send(IPC.PullProgressPush, {
            requestId,
            model,
            status: event.status ?? '',
            digest: event.digest,
            total,
            completed,
            percent:
              typeof total === 'number' && typeof completed === 'number' && total > 0
                ? Math.min(100, Math.round((completed / total) * 1000) / 10)
                : undefined,
            error: undefined,
            done: false
          })
        },
        abort.signal
      )
      sender.send(IPC.PullProgressPush, {
        requestId,
        model,
        status: sawSuccess ? 'success' : 'completed',
        done: true
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Model download failed'
      sender.send(IPC.PullProgressPush, { requestId, model, status: 'error', error: message, done: true })
    } finally {
      this.pulls.delete(requestId)
      const models = await listModels()
      if (models) this.broadcast(IPC.ModelsChangedPush, { models })
    }
  }

  cancelPull(requestId: string): void {
    this.pulls.get(requestId)?.controller.abort()
    this.pulls.delete(requestId)
  }

  // ------------------------------------------------------------- misc

  hardwareInfo(): ReturnType<typeof hardwareInfo> {
    return hardwareInfo()
  }

  availableLlmModels(): typeof LLM_MODELS {
    return LLM_MODELS
  }

  async quit(): Promise<void> {
    this.unregisterHotkey()
    this.engine.unload()
    closeDashboardForQuit()
    ;(globalThis as { __BLOB_QUITTING__?: boolean }).__BLOB_QUITTING__ = true
    app.exit(0)
  }
}

function preloadPath(): string {
  return path.join(__dirname, '../preload/index.js')
}
