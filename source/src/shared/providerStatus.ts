/**
 * Active-provider readiness status (v0.5).
 *
 * Fixes the misleading "Blob has no brain yet" message shown while Cloud AI
 * (Groq) was the selected provider: readiness is now described for the
 * ACTIVE backend, never for the inactive one. Pure function — testable.
 */
import type { CloudCredentialInfo, CloudProviderId, LlmStateInfo, Settings } from './types'

export type ProviderTone = 'ok' | 'warn' | 'error' | 'neutral'

export interface ProviderStatus {
  /** Short status-line label. */
  label: string
  /** One-line detail for tooltips / subtitles. */
  detail: string
  tone: ProviderTone
}

const CLOUD_LABELS: Record<CloudProviderId, string> = {
  groq: 'Groq',
  openai: 'OpenAI',
  openrouter: 'OpenRouter'
}

export function describeProviderStatus(input: {
  settings: Settings | null
  llm: LlmStateInfo | null
  /** Credential statuses for the selected provider, when already fetched. */
  cloudCredentials?: CloudCredentialInfo[] | null
}): ProviderStatus {
  const { settings, llm, cloudCredentials } = input
  const backend = settings?.backend ?? 'embedded'

  if (backend === 'cloud') {
    const provider = settings?.cloudProvider ?? 'groq'
    const name = CLOUD_LABELS[provider]
    if (!settings?.cloudConsentAcknowledged) {
      return {
        label: `${name} needs your consent`,
        detail: 'Open Settings → Cloud AI and acknowledge the privacy notice to use cloud responses.',
        tone: 'warn'
      }
    }
    const cred = cloudCredentials?.find((c) => c.provider === provider)
    if (cred && cred.status === 'missing') {
      return {
        label: `${name} key missing`,
        detail: 'Add your API key in Settings → Cloud AI to use cloud responses.',
        tone: 'warn'
      }
    }
    if (cred && cred.status === 'unavailable') {
      return {
        label: `${name} unavailable`,
        detail: 'The key exists but the provider could not be reached yet.',
        tone: 'warn'
      }
    }
    const model = settings?.cloudModel
    return {
      label: model ? `Cloud AI · ${name} · ${model}` : `Cloud AI · ${name}`,
      detail: 'Responses come from the configured cloud provider.',
      tone: 'ok'
    }
  }

  // Built-in (embedded) local AI — describe the local brain honestly.
  if (!llm || !llm.fileExists) {
    return {
      label: 'Built-in AI has no brain yet',
      detail: 'Open Setup & Health and press the big button to download it.',
      tone: 'warn'
    }
  }
  if (llm.state === 'loading') {
    return { label: 'Waking my brain up…', detail: 'The local model is loading.', tone: 'neutral' }
  }
  if (llm.state === 'ready' && llm.verified) {
    return { label: 'Built-in AI ready', detail: `Local model ${llm.modelId} is ready.`, tone: 'ok' }
  }
  if (llm.state === 'ready') {
    return { label: 'Built-in AI ready (unverified)', detail: 'The local model loaded but is not verified yet.', tone: 'warn' }
  }
  return { label: 'Built-in AI idle', detail: 'The local model will load on first use.', tone: 'neutral' }
}
