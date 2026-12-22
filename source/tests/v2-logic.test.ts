import { describe, expect, it } from 'vitest'
import { computeHealth } from '../src/main/services/setupHealth'
import { DEFAULT_SETTINGS } from '../src/main/store/settings'
import { computeTargets, decideVoiceLoad, buildSystemPrompt, suggestLlmModel } from '../src/shared/constants'
import { computeNotchBounds } from '../src/main/windows/notchPosition'
import { ThinkFilter } from '../src/main/llm/worker'

const WORK: { x: number; y: number; width: number; height: number } = { x: 0, y: 0, width: 1920, height: 1040 }

describe('setup & health state (R2)', () => {
  const readyInput = {
    settings: {
      ...DEFAULT_SETTINGS,
      whisperDownloaded: true,
      kokoroDownloaded: true,
      voiceEnabled: true,
      shareContext: true // the user allowed context -> that row is green
    },
    llmModelFileExists: true,
    llmVerified: true,
    ollamaStatus: 'ready' as const,
    hotkeyRegistered: true,
    micKnown: true,
    micOk: true
  }

  it('is fully green when everything is downloaded and enabled', () => {
    const r = computeHealth(readyInput)
    expect(r.ready).toBe(true)
    expect(r.allReady).toBe(true)
  })

  it('reports missing brain and not-ready without the model', () => {
    const r = computeHealth({ ...readyInput, llmModelFileExists: false, llmVerified: false })
    expect(r.ready).toBe(false)
    const brain = r.components.find((c) => c.id === 'brain')
    expect(brain?.status).toBe('missing')
    expect(brain?.fix).toBe('download-llm')
  })

  it('marks optional components without blocking ready', () => {
    const r = computeHealth({ ...readyInput, settings: { ...DEFAULT_SETTINGS } })
    expect(r.ready).toBe(true) // brain ready via llm
    expect(r.allReady).toBe(false)
    const ears = r.components.find((c) => c.id === 'ears')
    expect(ears?.optional).toBe(true)
    expect(ears?.fix).toBe('download-stt')
  })

  it('context is OFF (privacy default) with an Allow fix', () => {
    const r = computeHealth({
      ...readyInput,
      settings: { ...readyInput.settings, shareContext: false }
    })
    const ctx = r.components.find((c) => c.id === 'context')
    expect(ctx?.status).toBe('off')
    expect(ctx?.fix).toBe('toggle-context')
  })

  it('ollama backend uses the ollama service status', () => {
    const r = computeHealth({
      ...readyInput,
      settings: { ...DEFAULT_SETTINGS, backend: 'ollama' },
      ollamaStatus: 'not-installed'
    })
    const brain = r.components.find((c) => c.id === 'brain-ollama')
    expect(brain?.status).toBe('missing')
    expect(brain?.fix).toBe('install-ollama')
    expect(r.ready).toBe(false)
  })
})

describe('display mode logic (R3)', () => {
  it('dashboard+notch is the default', () => {
    expect(computeTargets('both')).toEqual({ dashboard: true, notch: true })
  })
  it('dashboard only hides the notch', () => {
    expect(computeTargets('dashboard')).toEqual({ dashboard: true, notch: false })
  })
  it('notch only hides the dashboard', () => {
    expect(computeTargets('notch')).toEqual({ dashboard: false, notch: true })
  })
})

describe('notch position math (R4)', () => {
  it('centers horizontally at the top by default', () => {
    const b = computeNotchBounds('top-center', WORK, { width: 360, height: 148 })
    expect(b.x).toBe(Math.round((1920 - 360) / 2))
    expect(b.y).toBe(8)
  })
  it('snaps to corners', () => {
    const tl = computeNotchBounds('top-left', WORK, { width: 360, height: 148 })
    expect(tl.x).toBe(8)
    const tr = computeNotchBounds('top-right', WORK, { width: 360, height: 148 })
    expect(tr.x).toBe(1920 - 360 - 8)
  })
  it('supports bottom-center', () => {
    const b = computeNotchBounds('bottom-center', WORK, { width: 360, height: 148 })
    expect(b.y).toBe(1040 - 148 - 8)
  })
})

describe('voice load decision (RAM discipline, R1)', () => {
  it('loads freely on big machines', () => {
    expect(decideVoiceLoad({ totalMemGB: 16, freeMemGB: 6, llmLoaded: true })).toBe('load')
  })
  it('warns when the LLM occupies memory on 8GB machines', () => {
    expect(decideVoiceLoad({ totalMemGB: 8, freeMemGB: 1.8, llmLoaded: true })).toBe('warn')
    expect(decideVoiceLoad({ totalMemGB: 8, freeMemGB: 3, llmLoaded: true })).toBe('load')
  })
  it('blocks instead of crashing tiny setups', () => {
    expect(decideVoiceLoad({ totalMemGB: 4, freeMemGB: 0.6, llmLoaded: true })).toBe('block')
  })
})

describe('default model by RAM (R1)', () => {
  it('picks 0.6B for small RAM and 1.7B for 8GB+', () => {
    expect(suggestLlmModel(4)).toBe('qwen3-0.6b-q4')
    expect(suggestLlmModel(8)).toBe('qwen3-1.7b-q4')
    expect(suggestLlmModel(16)).toBe('qwen3-1.7b-q4')
  })
})

describe('personality prompts (R5)', () => {
  it('composes base + personality and keeps the safety core', () => {
    const p = buildSystemPrompt('playful')
    expect(p).toContain('companion, not an autonomous agent')
    expect(p).toContain('playful')
    expect(p).toContain('1-3 sentences')
  })
  it('uses the custom prompt when provided', () => {
    const p = buildSystemPrompt('professional', 'You are Grumpy Blob.')
    expect(p).toContain('Grumpy Blob')
    expect(p).toContain('professional')
  })
  it('all three personalities exist', () => {
    for (const p of ['playful', 'chill', 'professional'] as const) {
      expect(buildSystemPrompt(p)).toContain(`Personality: ${p}`)
    }
  })
})

describe('ThinkFilter (Qwen3 /no_think safety net)', () => {
  it('strips a complete think block and keeps visible text', () => {
    const f = new ThinkFilter()
    expect(f.push('Hello <think>reasoning</think> world!')).toBe('Hello  world!')
    expect(f.flush()).toBe('')
  })
  it('buffers partial think blocks across chunks', () => {
    const f = new ThinkFilter()
    expect(f.push('Hi <thi')).toBe('Hi ')
    expect(f.push('nk>hidden')).toBe('')
    expect(f.push('</think>!')).toBe('!')
  })
  it('emits text without think tags immediately and flush is empty', () => {
    const f = new ThinkFilter()
    expect(f.push('abc ')).toBe('abc ')
    expect(f.flush()).toBe('')
  })
})
