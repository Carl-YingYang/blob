/**
 * Cloud credential store tests (v0.3).
 * Verifies: encrypted-at-rest roundtrip, per-provider isolation, removal,
 * missing/corrupt file handling, plaintext refusal when encryption is
 * unavailable, atomic writes, and that settings.json NEVER contains a key.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CloudCredentialStore, type SafeStorageLike } from '../src/main/store/cloudCredentials'
import { SettingsStore } from '../src/main/store/settings'

/** Reversible fake so the store logic can be tested without Electron. */
function fakeSafeStorage(available = true): SafeStorageLike & { corruptDecryption: () => void } {
  let breakDecryption = false
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain: string) => Buffer.from(`ENC[${Buffer.from(plain, 'utf-8').toString('base64')}]`),
    decryptString: (enc: Buffer) => {
      const s = enc.toString('utf-8')
      if (breakDecryption || !s.startsWith('ENC[')) throw new Error('cannot decrypt')
      return Buffer.from(s.slice(4, -1), 'base64').toString('utf-8')
    },
    corruptDecryption: () => {
      breakDecryption = true
    }
  }
}

let dir = ''
let file = ''

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blob-creds-'))
  file = path.join(dir, 'cloud-credentials.enc')
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('cloud credential store — encryption + persistence', () => {
  it('saves, reloads and decrypts a key inside the main process only', () => {
    const storage = fakeSafeStorage()
    const store = new CloudCredentialStore(file, storage)
    expect(store.set('groq', 'sk-test-abc123').ok).toBe(true)
    // A NEW instance (fresh read from disk) still decrypts.
    const reopened = new CloudCredentialStore(file, storage)
    expect(reopened.get('groq')).toBe('sk-test-abc123')
    expect(reopened.has('groq')).toBe(true)
  })

  it('never writes plaintext to disk', () => {
    const store = new CloudCredentialStore(file, fakeSafeStorage())
    store.set('openai', 'sk-super-secret-value-42')
    const raw = fs.readFileSync(file, 'utf-8')
    expect(raw).not.toContain('sk-super-secret-value-42')
    expect(raw).toContain('cipher') // encrypted blob present instead
    expect(raw).not.toMatch(/ENC\[[A-Za-z0-9+/]*sk-super/)
  })

  it('keeps providers isolated from each other', () => {
    const storage = fakeSafeStorage()
    const store = new CloudCredentialStore(file, storage)
    store.set('groq', 'groq-key-1')
    store.set('openai', 'openai-key-2')
    store.set('openrouter', 'openrouter-key-3')
    const reopened = new CloudCredentialStore(file, storage)
    expect(reopened.get('groq')).toBe('groq-key-1')
    expect(reopened.get('openai')).toBe('openai-key-2')
    expect(reopened.get('openrouter')).toBe('openrouter-key-3')
    expect(reopened.status()).toEqual({ groq: true, openai: true, openrouter: true })
  })

  it('replaces an existing key and reports removal', () => {
    const store = new CloudCredentialStore(file, fakeSafeStorage())
    store.set('groq', 'old-key')
    store.set('groq', 'new-key')
    expect(store.get('groq')).toBe('new-key')
    expect(store.remove('groq')).toBe(true)
    expect(store.has('groq')).toBe(false)
    expect(store.remove('groq')).toBe(false)
  })

  it('writes atomically (no .tmp leftovers) and handles a missing file as empty', () => {
    const store = new CloudCredentialStore(file, fakeSafeStorage())
    expect(store.has('groq')).toBe(false)
    expect(store.get('groq')).toBeNull()
    store.set('groq', 'k1')
    expect(fs.existsSync(`${file}.tmp`)).toBe(false)
    expect(fs.existsSync(file)).toBe(true)
  })

  it('treats a corrupted file safely and preserves it for forensics', () => {
    fs.writeFileSync(file, '{ this is not json !!!', 'utf-8')
    const store = new CloudCredentialStore(file, fakeSafeStorage())
    expect(store.has('groq')).toBe(false)
    expect(store.get('groq')).toBeNull()
    // The bad file was moved aside, not silently destroyed.
    expect(fs.existsSync(`${file}.corrupt`)).toBe(true)
    // And the store keeps working afterwards.
    expect(store.set('groq', 'fresh-key').ok).toBe(true)
    expect(store.get('groq')).toBe('fresh-key')
  })

  it('REFUSES plaintext fallback when encryption is unavailable', () => {
    const store = new CloudCredentialStore(file, fakeSafeStorage(false))
    const res = store.set('groq', 'should-not-be-saved')
    expect(res.ok).toBe(false)
    expect(res.message).toMatch(/never save API keys as plain text/i)
    expect(fs.existsSync(file)).toBe(false)
    expect(store.has('groq')).toBe(false)
  })

  it('returns null instead of crashing when decryption fails (e.g. OS user changed)', () => {
    const storage = fakeSafeStorage()
    const store = new CloudCredentialStore(file, storage)
    store.set('groq', 'k')
    storage.corruptDecryption()
    expect(store.get('groq')).toBeNull()
    expect(store.has('groq')).toBe(false)
  })

  it('rejects empty and oversized keys', () => {
    const store = new CloudCredentialStore(file, fakeSafeStorage())
    expect(store.set('groq', '   ').ok).toBe(false)
    expect(store.set('groq', 'x'.repeat(501)).ok).toBe(false)
  })
})

describe('cloud credentials never leak into settings', () => {
  it('settings.json contains cloud preferences but never any API key', () => {
    const storage = fakeSafeStorage()
    const credFile = path.join(dir, 'cloud-credentials.enc')
    const credStore = new CloudCredentialStore(credFile, storage)
    const secret = 'sk-settings-leak-check-9876'
    credStore.set('groq', secret)

    const settings = new SettingsStore(dir)
    settings.set({ backend: 'cloud', cloudProvider: 'groq', cloudModel: 'test-model', cloudConsentAcknowledged: true })
    const onDisk = fs.readFileSync(path.join(dir, 'settings.json'), 'utf-8')
    expect(onDisk).toContain('"cloudProvider": "groq"')
    expect(onDisk).toContain('"cloudModel": "test-model"')
    expect(onDisk).toContain('"cloudConsentAcknowledged": true')
    expect(onDisk).not.toContain(secret)
    // And the settings API surface never returns a key either:
    const s = settings.get() as unknown as Record<string, unknown>
    for (const v of Object.values(s)) {
      expect(typeof v !== 'string' || !v.includes('sk-settings-leak-check')).toBe(true)
    }
    // The only copy is in the encrypted credential file.
    expect(new CloudCredentialStore(credFile, storage).get('groq')).toBe(secret)
  })

  it('migrates old v0.2 settings files without losing data (backend preserved)', () => {
    fs.writeFileSync(
      path.join(dir, 'settings.json'),
      JSON.stringify({ version: 2, settings: { backend: 'ollama', selectedModel: 'qwen3:0.6b', buddyName: 'Blob' } }),
      'utf-8'
    )
    const s = new SettingsStore(dir).get()
    expect(s.backend).toBe('ollama')
    expect(s.selectedModel).toBe('qwen3:0.6b')
    // New cloud fields get safe defaults.
    expect(s.cloudProvider).toBe('groq')
    expect(s.cloudConsentAcknowledged).toBe(false)
  })

  it('sanitizes invalid cloud settings values', () => {
    const s = new SettingsStore(dir)
    const out = s.set({
      backend: 'cloud' as never,
      cloudProvider: 'evil-provider' as never,
      cloudModel: '  model-x  '
    })
    expect(out.backend).toBe('cloud')
    expect(out.cloudProvider).toBe('groq') // invalid value → default
    expect(out.cloudModel).toBe('model-x') // trimmed
  })
})
