import type { CloudProviderPreset, CompanionState, DisplayMode, FaceState, Personality } from './types'

/** Default personality system prompt (editable in Settings). */
export const DEFAULT_SYSTEM_PROMPT = `You are Blob, a friendly and approachable AI desktop buddy.

You are a companion, not an autonomous agent.

Speak naturally and conversationally.

Prefer short, useful answers.

You may communicate in Filipino, English, or natural Taglish depending on the user's language and settings.

You cannot see the entire computer screen.

You only know the information explicitly provided to you, such as the active application name and active window title.

Never pretend to see browser contents, files, images, or other information that has not been shared.

Never claim to have performed an action on the user's computer.

Never execute commands, automate applications, or initiate tasks.

Your purpose is to converse, explain, answer questions, and keep the user company.`

export const DEFAULT_HOTKEY = 'Control+Alt+Space'
/** Maximum recording length in milliseconds. */
export const MAX_RECORDING_MS = 45_000
/** Whisper sample rate required by the ASR pipeline. */
export const WHISPER_SAMPLE_RATE = 16_000
/** Kokoro voice used until the user picks another one. */
export const DEFAULT_TTS_VOICE = 'af_heart'
/** STT/TTS workers unload after this much idle time (RAM discipline). */
export const SPEECH_IDLE_UNLOAD_MS = 120_000

/**
 * Personality directives (composed with the base prompt at chat time).
 * All modes stay kind, concise (1-3 sentences unless asked) and honest.
 */
export const PERSONALITY_DIRECTIVES: Record<Personality, string> = {
  playful:
    'Personality: playful. Light jokes, puns and gentle teasing are welcome when it fits the moment. Keep it kind and never mean-spirited.',
  chill:
    'Personality: chill. Warm, relaxed, easy-going; humor is fine but understated.',
  professional:
    'Personality: professional. Polite, focused, minimal humor. Be efficient and clear.'
}

/** Honest limits note shown in the UI (never pretend Blob is a big model). */
export const MODEL_LIMITS_NOTE =
  'Blob runs a small model on your own PC. It is great for chatting and quick questions, but it has limits: it can be wrong, it cannot browse the web or run anything, and it does not know recent events.'

export const DEFAULT_PERSONALITY: Personality = 'chill'

/** Compose the full system prompt from base + personality. */
export function buildSystemPrompt(personality: Personality, customPrompt?: string): string {
  const base = customPrompt && customPrompt.trim().length > 0 ? customPrompt : DEFAULT_SYSTEM_PROMPT
  return `${base}\n\n${PERSONALITY_DIRECTIVES[personality]}\n\nKeep answers short (1-3 sentences) unless the user explicitly asks for more. Be honest about uncertainty.`
}

/**
 * Embedded engine models (llama.cpp GGUF). Sizes, file names, SHA-256 and
 * licenses verified against the official Hugging Face repos on 2026-12-22:
 *  - https://huggingface.co/unsloth/Qwen3-0.6B-GGUF  (Apache-2.0)
 *  - https://huggingface.co/unsloth/Qwen3-1.7B-GGUF  (Apache-2.0)
 * Qwen3 itself is Apache-2.0. Qwen3 is a hybrid reasoning model: Blob always
 * appends /no_think so replies stay fast (non-thinking mode).
 */
export interface LlmCatalogModel {
  id: string
  label: string
  repo: string
  file: string
  url: string
  sha256: string
  sizeBytes: number
  license: string
  minRamGB: number
  recommended: boolean
  note: string
}

export const LLM_MODELS: LlmCatalogModel[] = [
  {
    id: 'qwen3-0.6b-q4',
    label: 'Qwen3 0.6B (Q4)',
    repo: 'unsloth/Qwen3-0.6B-GGUF',
    file: 'Qwen3-0.6B-Q4_K_M.gguf',
    url: 'https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/main/Qwen3-0.6B-Q4_K_M.gguf',
    sha256: 'ac2d97712095a558e31573f62f466a3f9d93990898b0ec79d7c974c1780d524a',
    sizeBytes: 396_705_472,
    license: 'Apache-2.0',
    minRamGB: 4,
    recommended: true,
    note: 'Small and fast. Works on modest PCs; casual-chat quality.'
  },
  {
    id: 'qwen3-1.7b-q4',
    label: 'Qwen3 1.7B (Q4)',
    repo: 'unsloth/Qwen3-1.7B-GGUF',
    file: 'Qwen3-1.7B-Q4_K_M.gguf',
    url: 'https://huggingface.co/unsloth/Qwen3-1.7B-GGUF/resolve/main/Qwen3-1.7B-Q4_K_M.gguf',
    sha256: 'b139949c5bd74937ad8ed8c8cf3d9ffb1e99c866c823204dc42c0d91fa181897',
    sizeBytes: 1_107_409_472,
    license: 'Apache-2.0',
    minRamGB: 8,
    recommended: false,
    note: 'Noticeably better answers. Recommended for 8 GB+ machines.'
  }
]

export function llmModelById(id: string): LlmCatalogModel | undefined {
  return LLM_MODELS.find((m) => m.id === id)
}

/** Choose the default embedded model by total RAM (<=4GB: 0.6B, >=8GB: 1.7B). */
export function suggestLlmModel(totalMemGB: number): string {
  return totalMemGB >= 8 ? 'qwen3-1.7b-q4' : 'qwen3-0.6b-q4'
}

/** Display modes (R3): which windows exist. Default is 'both'. */
export function computeTargets(mode: DisplayMode): { dashboard: boolean; notch: boolean } {
  switch (mode) {
    case 'dashboard':
      return { dashboard: true, notch: false }
    case 'notch':
      return { dashboard: false, notch: true }
    case 'both':
    default:
      return { dashboard: true, notch: true }
  }
}

/**
 * Voice-model load decision (RAM discipline, R1). Returns 'load', 'warn'
 * (load but show a friendly RAM warning) or 'block' (refuse politely).
 */
export function decideVoiceLoad(input: {
  totalMemGB: number
  freeMemGB: number
  llmLoaded: boolean
}): 'load' | 'warn' | 'block' {
  const { totalMemGB, freeMemGB, llmLoaded } = input
  if (totalMemGB >= 16) return 'load'
  if (!llmLoaded) return totalMemGB >= 4 ? 'load' : 'warn'
  if (freeMemGB >= 2.5) return 'load'
  if (totalMemGB >= 8 && freeMemGB >= 1.5) return 'warn'
  if (totalMemGB >= 4 && freeMemGB >= 1) return 'warn'
  return 'block'
}

/**
 * Verified model catalog.
 * Sizes and licenses verified against the official listings on 2026-12-22:
 *  - https://ollama.com/library/qwen3:0.6b  (~523 MB, Apache-2.0)
 *  - https://ollama.com/library/qwen3:1.7b  (~1.4 GB, Apache-2.0)
 *  - https://ollama.com/library/qwen3:4b    (~2.5 GB, Apache-2.0)
 */
export interface CatalogModel {
  tag: string
  approxSize: string
  license: string
  minRamGB: number
  note: string
  recommended: boolean
}

export const MODEL_CATALOG: CatalogModel[] = [
  {
    tag: 'qwen3:0.6b',
    approxSize: '523 MB',
    license: 'Apache-2.0',
    minRamGB: 8,
    note: 'Fast, small. Best first model for casual chat.',
    recommended: true
  },
  {
    tag: 'qwen3:1.7b',
    approxSize: '1.4 GB',
    license: 'Apache-2.0',
    minRamGB: 8,
    note: 'Better answers, still light. Good for 8-16 GB machines.',
    recommended: false
  },
  {
    tag: 'qwen3:4b',
    approxSize: '2.5 GB',
    license: 'Apache-2.0',
    minRamGB: 16,
    note: 'Noticeably better quality. Needs a 16 GB+ machine.',
    recommended: false
  }
]

/** Speech models used by the renderer workers (Transformers.js / kokoro-js). */
export const SPEECH_MODELS = {
  whisper: {
    id: 'onnx-community/whisper-base',
    dtype: 'q8',
    license: 'Apache-2.0',
    note: 'Multilingual Whisper (not the English-only .en variant).'
  },
  kokoro: {
    id: 'onnx-community/Kokoro-82M-v1.0-ONNX',
    dtype: 'q8',
    license: 'Apache-2.0',
    note: 'English voices only - no Tagalog voice exists.'
  }
} as const

/** Allowed hotkey accelerator pattern: 1+ modifiers plus one final key. */
export const HOTKEY_MODIFIERS = ['Control', 'Ctrl', 'Alt', 'Shift', 'Super', 'Meta', 'CommandOrControl']
export const HOTKEY_MAX_LENGTH = 64

/** Legal companion state transitions. */
export const STATE_TRANSITIONS: Record<CompanionState, CompanionState[]> = {
  idle: ['listening', 'thinking', 'offline', 'error'],
  listening: ['recording', 'idle', 'error', 'offline'],
  recording: ['transcribing', 'listening', 'idle', 'error'],
  transcribing: ['transcript-ready', 'idle', 'error'],
  'transcript-ready': ['thinking', 'idle', 'error'],
  thinking: ['speaking', 'idle', 'error', 'offline'],
  speaking: ['idle', 'error', 'thinking'],
  error: ['idle', 'listening', 'thinking', 'offline'],
  offline: ['idle', 'thinking']
}

export function faceFor(state: CompanionState): FaceState {
  switch (state) {
    case 'listening':
    case 'recording':
      return 'listening'
    case 'transcribing':
      return 'transcribing'
    case 'transcript-ready':
      return 'idle'
    case 'thinking':
      return 'thinking'
    case 'speaking':
      return 'speaking'
    case 'error':
      return 'error'
    case 'offline':
      return 'offline'
    default:
      return 'idle'
  }
}

export function canTransition(from: CompanionState, to: CompanionState): boolean {
  if (from === to) return true
  return STATE_TRANSITIONS[from].includes(to)
}

/** Maps detected RAM to a suggested starting model tag. */
export function suggestModel(totalMemGB: number): string {
  if (totalMemGB >= 16) return 'qwen3:1.7b'
  return 'qwen3:0.6b'
}

/** Format bytes as a human readable size. */
export function formatBytes(n: number | undefined): string {
  if (n === undefined || Number.isNaN(n)) return '?'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

// ---------------- Cloud AI providers (v0.3) ----------------
// Trusted presets only — no arbitrary user-supplied URLs in this version.

export const CLOUD_PROVIDERS: CloudProviderPreset[] = [
  {
    id: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    signupUrl: 'https://console.groq.com/keys',
    note: 'Very fast replies; has a generous free tier.'
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    signupUrl: 'https://platform.openai.com/api-keys',
    note: 'The well-known option; paid usage.'
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    signupUrl: 'https://openrouter.ai/keys',
    note: 'One key, many models from different companies.'
  }
]

export function cloudProviderById(id: string): CloudProviderPreset | undefined {
  return CLOUD_PROVIDERS.find((p) => p.id === id)
}

/** First-use consent text (shown in Settings before cloud can be used). */
export const CLOUD_CONSENT_TEXT =
  'I understand that when Cloud AI is selected, my messages (plus the conversation history in the prompt, and active-app context only if that setting is on) are sent to the selected provider over the internet, that the provider handles them under its own privacy policy, that it may charge for usage, and that Blob stays fully usable offline with its built-in engine.'
