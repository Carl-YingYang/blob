/**
 * Setup & Health (R2) — a permanent, always-reachable page listing every
 * component with status and a Fix action. "Ready" means: chat works
 * (a brain is available); everything else is recommended but optional.
 */
import type { HealthComponent, HealthFixId, HealthReport, Personality, Settings } from '@shared/types'

export type HealthFix = HealthFixId
export type { HealthFixId }

export interface HealthInput {
  settings: Settings
  llmModelFileExists: boolean
  llmVerified: boolean
  ollamaStatus: 'ready' | 'not-installed' | 'error' | 'checking' | 'starting'
  hotkeyRegistered: boolean
  micKnown: boolean
  micOk: boolean
  /** v0.3: true when the selected cloud provider has a stored (encrypted) key. */
  cloudKeyConfigured?: boolean
}

/** Pure health computation — unit tested. */
export function computeHealth(input: HealthInput): HealthReport {
  const s = input.settings
  const components: HealthComponent[] = []

  // Brain
  if (s.backend === 'embedded') {
    const ready = input.llmModelFileExists && input.llmVerified
    components.push({
      id: 'brain',
      label: 'Brain (local language model)',
      emoji: '🧠',
      status: ready ? 'ready' : 'missing',
      detail: ready
        ? `${s.llmModelId} is downloaded and verified.`
        : 'Not downloaded yet. Blob needs it for chat.',
      fix: ready ? undefined : 'download-llm',
      fixLabel: ready ? undefined : 'Download',
      optional: false
    })
  } else if (s.backend === 'cloud') {
    const ready =
      input.cloudKeyConfigured === true && s.cloudConsentAcknowledged && s.cloudModel.trim().length > 0
    components.push({
      id: 'brain-cloud',
      label: 'Brain (Cloud AI — sends messages to the provider)',
      emoji: '☁️',
      status: ready ? 'ready' : 'missing',
      detail: ready
        ? `${s.cloudProvider} with model "${s.cloudModel}". Messages leave this PC when you chat.`
        : 'Cloud AI needs: a saved API key, a chosen model, and your one-time OK in Settings.',
      fix: ready ? undefined : 'open-ai-settings',
      fixLabel: ready ? undefined : 'Open AI settings',
      optional: false
    })
  } else {
    const ready = input.ollamaStatus === 'ready'
    components.push({
      id: 'brain-ollama',
      label: 'Brain (Ollama — advanced)',
      emoji: '🦙',
      status: ready ? 'ready' : 'missing',
      detail: ready ? 'Ollama is running and reachable.' : 'Ollama is not detected. Install it or switch back to the built-in engine.',
      fix: ready ? undefined : 'install-ollama',
      fixLabel: ready ? undefined : 'How to install',
      optional: false
    })
  }

  // Ears / STT
  components.push({
    id: 'ears',
    label: 'Ears (speech-to-text)',
    emoji: '👂',
    status: s.whisperDownloaded ? 'ready' : 'missing',
    detail: s.whisperDownloaded
      ? 'Whisper model downloaded. Works offline.'
      : 'Optional: lets Blob understand your voice.',
    fix: s.whisperDownloaded ? undefined : 'download-stt',
    fixLabel: s.whisperDownloaded ? undefined : 'Download',
    optional: true
  })

  // Voice / TTS
  components.push({
    id: 'voice',
    label: 'Voice (text-to-speech)',
    emoji: '🗣',
    status: s.kokoroDownloaded ? 'ready' : 'missing',
    detail: s.kokoroDownloaded
      ? 'Kokoro voice downloaded. English voices only.'
      : 'Optional: lets Blob speak its replies (English voices).',
    fix: s.kokoroDownloaded ? undefined : 'download-tts',
    fixLabel: s.kokoroDownloaded ? undefined : 'Download',
    optional: true
  })

  // Microphone
  components.push({
    id: 'mic',
    label: 'Microphone',
    emoji: '🎤',
    status: !s.voiceEnabled ? 'off' : !input.micKnown ? 'warning' : input.micOk ? 'ready' : 'missing',
    detail: !s.voiceEnabled
      ? 'Voice input is turned off. Typing always works.'
      : input.micKnown
        ? input.micOk
          ? 'Microphone permission granted.'
          : 'Permission denied or no microphone found.'
        : 'Not tested yet.',
    fix: !s.voiceEnabled ? 'enable-mic' : 'test-mic',
    fixLabel: !s.voiceEnabled ? 'Enable voice input' : 'Test microphone',
    optional: true
  })

  // Hotkey
  components.push({
    id: 'hotkey',
    label: 'Global hotkey',
    emoji: '⌨️',
    status: input.hotkeyRegistered ? 'ready' : 'warning',
    detail: input.hotkeyRegistered
      ? `${s.hotkey} summons Blob from anywhere.`
      : `${s.hotkey} is not registered (another app may own it). The dashboard still works.`,
    fix: input.hotkeyRegistered ? undefined : 'fix-hotkey',
    fixLabel: input.hotkeyRegistered ? undefined : 'Change hotkey',
    optional: true
  })

  // Window context
  components.push({
    id: 'context',
    label: 'Window context',
    emoji: '🪟',
    status: s.shareContext ? 'ready' : 'off',
    detail: s.shareContext
      ? 'Allowed: Blob sees the active app name + window title only.'
      : 'Blocked (default): Blob is not told what app you use.',
    fix: 'toggle-context',
    fixLabel: s.shareContext ? 'Turn off' : 'Allow',
    optional: true
  })

  const brainReady = components.some((c) => c.id.startsWith('brain') && c.status === 'ready')
  const allReady = components.every((c) => c.status === 'ready')
  return { components, ready: brainReady, allReady }
}

/** Personality options for the Settings UI. */
export const PERSONALITY_OPTIONS: { id: Personality; label: string; blurb: string }[] = [
  { id: 'playful', label: 'Playful', blurb: 'Jokes, puns and gentle banter.' },
  { id: 'chill', label: 'Chill', blurb: 'Warm and easy-going, light humor.' },
  { id: 'professional', label: 'Professional', blurb: 'Focused and efficient.' }
]
