import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, sanitizeSettings, SettingsStore } from '../src/main/store/settings'

let dir = ''

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blob-settings-'))
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('SettingsStore', () => {
  it('returns defaults when no file exists', () => {
    const store = new SettingsStore(dir)
    expect(store.get().hotkey).toBe(DEFAULT_SETTINGS.hotkey)
    expect(store.get().shareContext).toBe(false)
    expect(store.get().rememberConversations).toBe(false)
    expect(store.get().autoSendTranscript).toBe(true) // v0.5: auto-send is the default
    expect(store.get().ttsEnabled).toBe(false)
  })

  it('persists a change and reloads it', () => {
    const store = new SettingsStore(dir)
    store.set({ buddyName: 'Goo', selectedModel: 'qwen3:0.6b' })
    const reloaded = new SettingsStore(dir)
    expect(reloaded.get().buddyName).toBe('Goo')
    expect(reloaded.get().selectedModel).toBe('qwen3:0.6b')
  })

  it('falls back to defaults on a corrupt file', () => {
    fs.writeFileSync(path.join(dir, 'settings.json'), '{oops', 'utf-8')
    const store = new SettingsStore(dir)
    expect(store.get().hotkey).toBe(DEFAULT_SETTINGS.hotkey)
  })

  it('sanitize fixes invalid values instead of storing them', () => {
    const cleaned = sanitizeSettings({
      buddyName: '   ',
      theme: 'rainbow',
      hotkey: 'x'.repeat(200),
      speechRate: 99,
      shareContext: 'yes',
      sttLanguage: 'klingon',
      unknownExtra: 'dropped'
    })
    expect(cleaned.buddyName).toBe('Blob')
    expect(cleaned.theme).toBe('system')
    expect(cleaned.hotkey).toBe(DEFAULT_SETTINGS.hotkey)
    expect(cleaned.speechRate).toBe(1)
    expect(cleaned.shareContext).toBe(false)
    expect(cleaned.sttLanguage).toBe('auto')
    expect((cleaned as unknown as Record<string, unknown>).unknownExtra).toBeUndefined()
  })
})
