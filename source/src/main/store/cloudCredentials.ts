/**
 * Cloud credential store (v0.3) — the ONLY place provider API keys live.
 *
 * Security properties:
 * - Keys are encrypted with Electron `safeStorage` (OS-backed on Windows:
 *   DPAPI). Plaintext never touches disk.
 * - Stored in a dedicated file (`cloud-credentials.enc`), separate from
 *   settings.json, inside Electron's userData folder — never in the repo.
 * - Atomic writes (temp file + rename) so a crash cannot leave a half file.
 * - Decryption happens ONLY in the main process, only when a cloud request
 *   needs the key. The decrypted key is never returned over IPC and never
 *   enters settings.
 * - If `safeStorage.isEncryptionAvailable()` is false, saving REFUSES
 *   (no plaintext fallback).
 * - Missing/malformed files are handled safely (treated as empty; the
 *   corrupted file is preserved beside the original for recovery).
 */

/** Minimal surface of Electron's safeStorage, injectable for tests. */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean
  encryptString(plainText: string): Buffer
  decryptString(encrypted: Buffer): string
}

const FILE_VERSION = 1

interface StoredCredential {
  cipher: string // base64(safeStorage ciphertext)
  savedAt: string // ISO timestamp
}

interface CredentialFile {
  version: number
  credentials: Record<string, StoredCredential>
}

export type CloudProviderKey = string

export class CloudCredentialStore {
  private cache: CredentialFile | null = null
  private cacheLoaded = false

  constructor(
    private readonly file: string,
    private readonly safeStorage: SafeStorageLike,
    private readonly fsMod: {
      readFileSync: (p: string, enc: string) => string
      writeFileSync: (p: string, data: string, enc?: string) => void
      existsSync: (p: string) => boolean
      renameSync: (a: string, b: string) => void
      unlinkSync: (p: string) => void
      mkdirSync: (p: string, opts: { recursive: boolean }) => void
    } = require('node:fs')
  ) {}

  /** True when the OS backend can encrypt. Saving refuses otherwise. */
  isEncryptionAvailable(): boolean {
    try {
      return this.safeStorage.isEncryptionAvailable() === true
    } catch {
      return false
    }
  }

  private load(): CredentialFile {
    if (this.cacheLoaded && this.cache) return this.cache
    this.cacheLoaded = true
    const empty: CredentialFile = { version: FILE_VERSION, credentials: {} }
    try {
      if (!this.fsMod.existsSync(this.file)) {
        this.cache = empty
        return this.cache
      }
      const raw = this.fsMod.readFileSync(this.file, 'utf-8')
      const parsed = JSON.parse(raw) as CredentialFile
      if (!parsed || typeof parsed !== 'object' || typeof parsed.credentials !== 'object') {
        throw new Error('bad shape')
      }
      this.cache = {
        version: typeof parsed.version === 'number' ? parsed.version : FILE_VERSION,
        credentials: parsed.credentials
      }
      return this.cache
    } catch {
      // Malformed/corrupted: keep the bad file for forensics, start clean.
      try {
        if (this.fsMod.existsSync(this.file)) {
          this.fsMod.renameSync(this.file, `${this.file}.corrupt`)
        }
      } catch {
        /* nothing more we can do */
      }
      this.cache = empty
      return this.cache
    }
  }

  private persist(data: CredentialFile): void {
    // Atomic: write temp then rename over the target.
    const tmp = `${this.file}.tmp`
    this.fsMod.mkdirSync(this.file.replace(/[/\\][^/\\]+$/, ''), { recursive: true })
    this.fsMod.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8')
    this.fsMod.renameSync(tmp, this.file)
    this.cache = data
    this.cacheLoaded = true
  }

  /** Encrypt + persist one provider key. Refuses when encryption is unavailable. */
  set(provider: CloudProviderKey, apiKey: string): { ok: boolean; message?: string } {
    const trimmed = apiKey.trim()
    if (trimmed.length === 0) return { ok: false, message: 'The API key is empty.' }
    if (trimmed.length > 500) return { ok: false, message: 'That does not look like a valid API key.' }
    if (!this.isEncryptionAvailable()) {
      return {
        ok: false,
        message:
          'Secure encryption is not available on this system, so Blob refuses to store the key (it will never save API keys as plain text).'
      }
    }
    let cipher: string
    try {
      cipher = this.safeStorage.encryptString(trimmed).toString('base64')
    } catch (err) {
      return { ok: false, message: `Blob could not encrypt the key safely: ${err instanceof Error ? err.name : 'error'}` }
    }
    const data = this.load()
    data.credentials[provider] = { cipher, savedAt: new Date().toISOString() }
    try {
      this.persist(data)
      return { ok: true }
    } catch (err) {
      return { ok: false, message: `Blob could not save the key file: ${err instanceof Error ? err.message : 'error'}` }
    }
  }

  /** Decrypt for MAIN-PROCESS USE ONLY. Never send this over IPC. */
  get(provider: CloudProviderKey): string | null {
    const data = this.load()
    const entry = data.credentials[provider]
    if (!entry || typeof entry.cipher !== 'string') return null
    try {
      const plain = this.safeStorage.decryptString(Buffer.from(entry.cipher, 'base64'))
      return plain.length > 0 ? plain : null
    } catch {
      // Wrong OS user / corrupted entry: treat as missing (do not crash).
      return null
    }
  }

  has(provider: CloudProviderKey): boolean {
    return this.get(provider) !== null
  }

  remove(provider: CloudProviderKey): boolean {
    const data = this.load()
    if (!(provider in data.credentials)) return false
    delete data.credentials[provider]
    try {
      this.persist(data)
      return true
    } catch {
      return false
    }
  }

  /** Status map for the UI: which providers have a stored key. */
  status(): Record<string, boolean> {
    const data = this.load()
    const out: Record<string, boolean> = {}
    for (const [k, v] of Object.entries(data.credentials)) {
      out[k] = Boolean(v && typeof v.cipher === 'string')
    }
    return out
  }
}
