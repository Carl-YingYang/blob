/**
 * Provider status tests (v0.5) — REGRESSION for the misleading
 * "Blob has no brain yet" shown while Groq cloud AI was the ACTIVE provider.
 * Readiness must describe the active backend only.
 */
import { describe, expect, it } from 'vitest'
import { describeProviderStatus } from '../src/shared/providerStatus'
import type { Settings } from '../src/shared/types'

function settings(patch: Partial<Settings>): Settings {
  return {
    buddyName: 'Blob',
    systemPrompt: '',
    theme: 'system',
    startMinimized: false,
    defaultOverlayVisible: true,
    selectedModel: null,
    hotkey: 'Ctrl+Alt+Space',
    shareContext: false,
    rememberConversations: false,
    voiceEnabled: true,
    ttsEnabled: false,
    autoSendTranscript: true,
    sttLanguage: 'auto',
    silenceDetection: false,
    ttsVoice: null,
    speechRate: 1,
    whisperDownloaded: false,
    kokoroDownloaded: false,
    backend: 'embedded',
    llmModelId: 'qwen3-0.6b-q4',
    personality: 'playful',
    displayMode: 'both',
    notchPosition: 'top-center',
    notchAlwaysOnTop: false,
    dashboardAlwaysOnTop: false,
    setupDismissed: false,
    cloudProvider: 'groq',
    cloudModel: '',
    cloudConsentAcknowledged: false,
    ...patch
  }
}

describe('describeProviderStatus — cloud AI active', () => {
  it('never claims a missing local brain when cloud is selected (THE BUG)', () => {
    const status = describeProviderStatus({
      settings: settings({ backend: 'cloud', cloudConsentAcknowledged: true }),
      llm: { state: 'idle', modelId: 'qwen3-0.6b-q4', verified: false, fileExists: false }
    })
    expect(status.label.toLowerCase()).not.toContain('no brain')
    expect(status.label.toLowerCase()).toContain('groq')
    expect(status.tone).toBe('ok')
  })

  it('shows consent is required first', () => {
    const status = describeProviderStatus({
      settings: settings({ backend: 'cloud', cloudConsentAcknowledged: false }),
      llm: null
    })
    expect(status.tone).toBe('warn')
    expect(status.label).toMatch(/consent/i)
  })

  it('shows a missing API key', () => {
    const status = describeProviderStatus({
      settings: settings({ backend: 'cloud', cloudConsentAcknowledged: true, cloudProvider: 'groq' }),
      llm: null,
      cloudCredentials: [{ provider: 'groq', status: 'missing' }]
    })
    expect(status.tone).toBe('warn')
    expect(status.label).toMatch(/key missing/i)
  })

  it('includes the selected cloud model when configured', () => {
    const status = describeProviderStatus({
      settings: settings({ backend: 'cloud', cloudConsentAcknowledged: true, cloudModel: 'llama-3.3-70b' }),
      llm: null,
      cloudCredentials: [{ provider: 'groq', status: 'configured' }]
    })
    expect(status.tone).toBe('ok')
    expect(status.label).toContain('llama-3.3-70b')
  })

  it('does not silently fall back to local when cloud creds are unavailable', () => {
    const status = describeProviderStatus({
      settings: settings({ backend: 'cloud', cloudConsentAcknowledged: true }),
      llm: { state: 'ready', modelId: 'q', verified: true, fileExists: true },
      cloudCredentials: [{ provider: 'groq', status: 'unavailable' }]
    })
    expect(status.tone).toBe('warn')
    expect(status.label.toLowerCase()).toContain('groq')
  })
})

describe('describeProviderStatus — built-in AI active', () => {
  it('reports a missing local brain honestly', () => {
    const status = describeProviderStatus({
      settings: settings({ backend: 'embedded' }),
      llm: { state: 'idle', modelId: 'qwen3-0.6b-q4', verified: false, fileExists: false }
    })
    expect(status.tone).toBe('warn')
    expect(status.label.toLowerCase()).toContain('no brain')
  })

  it('reports loading and ready states', () => {
    const loading = describeProviderStatus({
      settings: settings({ backend: 'embedded' }),
      llm: { state: 'loading', modelId: 'q', verified: false, fileExists: true }
    })
    expect(loading.tone).toBe('neutral')
    const ready = describeProviderStatus({
      settings: settings({ backend: 'embedded' }),
      llm: { state: 'ready', modelId: 'qwen3-0.6b-q4', verified: true, fileExists: true }
    })
    expect(ready.tone).toBe('ok')
    expect(ready.label).toContain('ready')
  })
})
