import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_HOTKEY, DEFAULT_PERSONALITY, DEFAULT_SYSTEM_PROMPT, llmModelById } from '@shared/constants'
import type { Settings } from '@shared/types'

const SETTINGS_VERSION = 3

export const DEFAULT_SETTINGS: Settings = {
  buddyName: 'Blob',
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  theme: 'system',
  startMinimized: false,
  defaultOverlayVisible: true,
  selectedModel: null,
  hotkey: DEFAULT_HOTKEY,
  shareContext: false, // OFF until the user enables it
  rememberConversations: false,
  voiceEnabled: false,
  ttsEnabled: false,
  // v0.5: dictation auto-sends after explicit finalization by default
  // (safety conditions still apply: never empty/cancelled/failed audio).
  autoSendTranscript: true,
  sttLanguage: 'auto',
  silenceDetection: false, // optional energy-based endpointing; explicit Stop always exists
  ttsVoice: null,
  speechRate: 1,
  whisperDownloaded: false,
  kokoroDownloaded: false,
  // v0.2
  backend: 'embedded',
  llmModelId: 'qwen3-0.6b-q4',
  personality: DEFAULT_PERSONALITY,
  displayMode: 'both',
  notchPosition: 'top-center',
  notchAlwaysOnTop: false,
  dashboardAlwaysOnTop: false,
  setupDismissed: false,
  // v0.3 — Cloud AI. NEVER store API keys here; they live encrypted in
  // cloud-credentials.enc (see cloudCredentials.ts).
  cloudProvider: 'groq',
  cloudModel: '',
  cloudConsentAcknowledged: false
}

function isThemeMode(v: unknown): v is Settings['theme'] {
  return v === 'light' || v === 'dark' || v === 'system'
}

function isSttLanguage(v: unknown): v is Settings['sttLanguage'] {
  return v === 'auto' || v === 'en' || v === 'tl'
}

/** Clamp + fix any setting that is present but invalid. */
export function sanitizeSettings(raw: unknown): Settings {
  const src = (raw ?? {}) as Record<string, unknown>
  const out: Settings = { ...DEFAULT_SETTINGS }

  if (typeof src.buddyName === 'string' && src.buddyName.trim().length > 0 && src.buddyName.length <= 40) {
    out.buddyName = src.buddyName.trim()
  }
  if (typeof src.systemPrompt === 'string' && src.systemPrompt.trim().length > 0 && src.systemPrompt.length <= 4000) {
    out.systemPrompt = src.systemPrompt
  }
  if (isThemeMode(src.theme)) out.theme = src.theme
  if (typeof src.startMinimized === 'boolean') out.startMinimized = src.startMinimized
  if (typeof src.defaultOverlayVisible === 'boolean') out.defaultOverlayVisible = src.defaultOverlayVisible
  if (typeof src.selectedModel === 'string' && src.selectedModel.length <= 200) out.selectedModel = src.selectedModel
  if (typeof src.hotkey === 'string' && src.hotkey.length > 0 && src.hotkey.length <= 64) out.hotkey = src.hotkey
  if (typeof src.shareContext === 'boolean') out.shareContext = src.shareContext
  if (typeof src.rememberConversations === 'boolean') out.rememberConversations = src.rememberConversations
  if (typeof src.voiceEnabled === 'boolean') out.voiceEnabled = src.voiceEnabled
  if (typeof src.ttsEnabled === 'boolean') out.ttsEnabled = src.ttsEnabled
  if (typeof src.autoSendTranscript === 'boolean') out.autoSendTranscript = src.autoSendTranscript
  if (isSttLanguage(src.sttLanguage)) out.sttLanguage = src.sttLanguage
  if (typeof src.silenceDetection === 'boolean') out.silenceDetection = src.silenceDetection
  if (typeof src.ttsVoice === 'string' && src.ttsVoice.length <= 64) out.ttsVoice = src.ttsVoice
  if (typeof src.speechRate === 'number' && src.speechRate >= 0.5 && src.speechRate <= 2) {
    out.speechRate = src.speechRate
  }
  if (typeof src.whisperDownloaded === 'boolean') out.whisperDownloaded = src.whisperDownloaded
  if (typeof src.kokoroDownloaded === 'boolean') out.kokoroDownloaded = src.kokoroDownloaded
  // v0.2 fields
  if (src.backend === 'embedded' || src.backend === 'ollama' || src.backend === 'cloud') out.backend = src.backend
  if (typeof src.llmModelId === 'string' && llmModelById(src.llmModelId)) out.llmModelId = src.llmModelId
  if (src.personality === 'playful' || src.personality === 'chill' || src.personality === 'professional') {
    out.personality = src.personality
  }
  if (src.displayMode === 'dashboard' || src.displayMode === 'both' || src.displayMode === 'notch') {
    out.displayMode = src.displayMode
  }
  if (
    src.notchPosition === 'top-center' ||
    src.notchPosition === 'top-left' ||
    src.notchPosition === 'top-right' ||
    src.notchPosition === 'bottom-center'
  ) {
    out.notchPosition = src.notchPosition
  }
  if (typeof src.notchAlwaysOnTop === 'boolean') out.notchAlwaysOnTop = src.notchAlwaysOnTop
  if (typeof src.dashboardAlwaysOnTop === 'boolean') out.dashboardAlwaysOnTop = src.dashboardAlwaysOnTop
  if (typeof src.setupDismissed === 'boolean') out.setupDismissed = src.setupDismissed
  // v0.3 fields
  if (src.cloudProvider === 'groq' || src.cloudProvider === 'openai' || src.cloudProvider === 'openrouter') {
    out.cloudProvider = src.cloudProvider
  }
  if (typeof src.cloudModel === 'string' && src.cloudModel.length <= 200) {
    out.cloudModel = src.cloudModel.trim()
  }
  if (typeof src.cloudConsentAcknowledged === 'boolean') out.cloudConsentAcknowledged = src.cloudConsentAcknowledged
  return out
}

export class SettingsStore {
  private file: string
  private cache: Settings

  constructor(dir: string) {
    this.file = path.join(dir, 'settings.json')
    this.cache = this.load()
  }

  get path(): string {
    return this.file
  }

  get(): Settings {
    return { ...this.cache }
  }

  set(patch: Partial<Settings>): Settings {
    this.cache = sanitizeSettings({ ...this.cache, ...patch })
    this.save()
    return this.get()
  }

  private load(): Settings {
    try {
      const text = fs.readFileSync(this.file, 'utf-8')
      const parsed: unknown = JSON.parse(text)
      return sanitizeSettings((parsed as Record<string, unknown>)?.settings ?? parsed)
    } catch {
      return { ...DEFAULT_SETTINGS }
    }
  }

  private save(): void {
    const payload = JSON.stringify({ version: SETTINGS_VERSION, settings: this.cache }, null, 2)
    const tmp = `${this.file}.tmp`
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    fs.writeFileSync(tmp, payload, 'utf-8')
    fs.renameSync(tmp, this.file)
  }
}
