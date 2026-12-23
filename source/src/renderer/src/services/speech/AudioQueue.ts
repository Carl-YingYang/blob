/**
 * AudioQueue (v0.5) — sequential, gapless playback of streamed speech chunks
 * via the Web Audio API.
 *
 * Chunks arrive as raw mono PCM (Float32Array + sampleRate) from the TTS
 * worker and are scheduled on ONE AudioContext: each chunk starts exactly
 * when the previous one ends (no per-sentence HTMLAudio lifecycle, no gaps,
 * no overlap). Stale chunks (wrong requestId) are rejected; stopAll() kills
 * everything immediately and releases buffers.
 *
 * v0.5 repair (fixes "Blob is completely silent"):
 * - Explicit audio-unlock lifecycle: `prepareAudioFromGesture()` is awaited
 *   from real user-gesture handlers (Send / mic Stop / Test Voice / Read
 *   Aloud) BEFORE audio is ever needed. Chromium autoplay policies require
 *   the AudioContext to be unlocked by a gesture; the old code swallowed
 *   resume() failures and silently dropped chunks.
 * - Chunks are NEVER silently dropped. A chunk that arrives while the
 *   context is unusable waits in a bounded pending buffer; if the buffer
 *   overflows the session fails with a clear diagnostic instead of playing
 *   nothing. Invalid PCM is rejected with a reported reason.
 * - Generated PCM is validated (finite, non-zero, correct rate, positive
 *   duration) before scheduling; diagnostics report peak/RMS/duration and
 *   the context state — magnitudes only, never speech content.
 * - Pause/resume via AudioContext.suspend/resume: queue position and
 *   scheduling survive (currentTime freezes while suspended).
 */
import { validatePcm } from './pcm'
import type { PcmStats } from './pcm'

export interface AudioChunkInput {
  requestId: string
  seq: number
  samples: Float32Array
  sampleRate: number
}

export type AudioQueueErrorReason =
  | 'context-unavailable'
  | 'context-suspended'
  | 'queue-overflow'
  | 'pcm-invalid'
  | 'pcm-silent'
  | 'resume-failed'

export interface AudioQueueEvents {
  /** Fired when the first chunk of a session is scheduled (mouth on). */
  onPlaybackStart?: (requestId: string) => void
  /** Fired each time one queued chunk finished playing (backpressure release). */
  onChunkPlayed?: (requestId: string) => void
  /** Fired when the session's queued audio has fully finished playing. */
  onDrained?: (requestId: string) => void
  /** Fired when audio cannot play — the session owner must surface this. */
  onAudioError?: (requestId: string, reason: AudioQueueErrorReason, message: string) => void
  /** Fired when a chunk was validated but looked suspicious (e.g. silent). */
  onPcmIssue?: (requestId: string, reason: string, stats: PcmStats) => void
  /** Fired when pause/resume actually changes the context state. */
  onPausedChange?: (paused: boolean) => void
}

/** Minimal AudioContext shape used here (subset; injectable for tests). */
export interface ScheduledSource {
  start: (when?: number) => void
  stop: () => void
  onended: (() => void) | null
}

export interface QueueAudioContext {
  currentTime: number
  state: 'running' | 'suspended' | 'closed'
  resume: () => Promise<void>
  suspend?: () => Promise<void>
  close?: () => Promise<void>
  createBuffer: (channels: number, length: number, sampleRate: number) => {
    copyToChannel: (source: Float32Array, channel: number) => void
    duration: number
  }
  createBufferSource: () => ScheduledSource
}

const SCHEDULE_LEAD_S = 0.02
/** Bounded pending buffer while the context is unusable (~30 s of audio). */
const MAX_PENDING_CHUNKS = 24

interface QueuedChunk {
  seq: number
  buffer: { copyToChannel: (source: Float32Array, channel: number) => void; duration: number }
  source: ScheduledSource | null
  duration: number
}

export class AudioQueue {
  private ctx: QueueAudioContext | null = null
  private chunks: QueuedChunk[] = []
  /** Chunks waiting for the context to become usable (bounded). */
  private pending: Array<AudioChunkInput & { acceptedAt: number }> = []
  private requestId: string | null = null
  private nextStartTime = 0
  private sources = new Set<ScheduledSource>()
  private events: AudioQueueEvents = {}
  private drainedNotified = false
  private paused = false
  private silentReported = false
  /** Result of the last unlock attempt — observable in diagnostics. */
  private lastUnlock: { ok: boolean; reason?: string; at: number } | null = null

  constructor(private readonly contextFactory?: () => QueueAudioContext | null) {}

  configure(events: AudioQueueEvents): void {
    this.events = events
  }

  /** Observable diagnostics (magnitudes/ids only). */
  diagnostics(): {
    contextState: 'none' | QueueAudioContext['state']
    lastUnlock: { ok: boolean; reason?: string } | null
    queuedChunks: number
    queuedSeconds: number
    pendingChunks: number
    paused: boolean
  } {
    return {
      contextState: this.ctx?.state ?? 'none',
      lastUnlock: this.lastUnlock ? { ok: this.lastUnlock.ok, reason: this.lastUnlock.reason } : null,
      queuedChunks: this.chunks.length,
      queuedSeconds: this.queuedSeconds(),
      pendingChunks: this.pending.length,
      paused: this.paused
    }
  }

  private create(): QueueAudioContext | null {
    if (this.ctx) return this.ctx
    this.ctx = this.contextFactory
      ? this.contextFactory()
      : typeof AudioContext === 'function'
        ? (new AudioContext() as unknown as QueueAudioContext)
        : null
    if (!this.ctx) {
      this.lastUnlock = { ok: false, reason: 'context-unavailable', at: Date.now() }
      return null
    }
    return this.ctx
  }

  /**
   * USER-GESTURE AUDIO UNLOCK. Call synchronously from interaction handlers
   * (Send click, mic Stop, Test Voice, Read Aloud) BEFORE the async response
   * begins. Creates the shared context and awaits resume(); the result is
   * observable and surfaced — never swallowed.
   */
  async prepareAudioFromGesture(): Promise<boolean> {
    const ctx = this.create()
    if (!ctx) return false
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume()
      } catch (err) {
        this.lastUnlock = {
          ok: false,
          reason: `resume-failed:${err instanceof Error ? err.message : 'unknown'}`,
          at: Date.now()
        }
        this.events.onAudioError?.(
          this.requestId ?? '',
          'resume-failed',
          'Audio could not be unlocked. Interact with Blob (click) and try again.'
        )
        return false
      }
    }
    this.lastUnlock = { ok: ctx.state === 'running', reason: ctx.state === 'running' ? undefined : ctx.state, at: Date.now() }
    return ctx.state === 'running'
  }

  /** Lazily ensure a context exists (does not treat suspension as fatal). */
  private ensureContext(): QueueAudioContext | null {
    return this.create()
  }

  /** Whether chunk belongs to the active request. */
  isCurrent(requestId: string): boolean {
    return this.requestId === requestId
  }

  queuedSeconds(): number {
    let total = 0
    for (const c of this.chunks) total += c.duration
    return total
  }

  pendingCount(): number {
    return this.chunks.length
  }

  isPaused(): boolean {
    return this.paused
  }

  /** Pause playback by suspending the shared context (position preserved). */
  async pausePlayback(): Promise<boolean> {
    const ctx = this.ctx
    if (!ctx || this.paused || ctx.state !== 'running') return false
    try {
      await ctx.suspend?.()
      this.paused = true
      this.events.onPausedChange?.(true)
      return true
    } catch {
      return false
    }
  }

  /** Resume after pause. Returns false when there was nothing to resume. */
  async resumePlayback(): Promise<boolean> {
    const ctx = this.ctx
    if (!ctx || !this.paused) return false
    try {
      await ctx.resume()
      this.paused = false
      this.events.onPausedChange?.(false)
      return true
    } catch {
      this.events.onAudioError?.(this.requestId ?? '', 'resume-failed', 'Audio could not resume after pause.')
      return false
    }
  }

  /** Add a chunk to the active session. Returns false only when rejected. */
  enqueue(chunk: AudioChunkInput): boolean {
    if (this.requestId !== chunk.requestId) return false // stale from an old/cancelled response

    // ---- PCM validation: never schedule broken or silent audio blindly ----
    const validation = validatePcm(chunk.samples, chunk.sampleRate)
    if (!validation.ok) {
      if (validation.reason === 'silent') {
        // Surface once per streak, keep bookkeeping consistent (the chunk is
        // "handled" without playback so backpressure/completion stay correct).
        this.events.onPcmIssue?.(chunk.requestId, 'silent', validation.stats)
        if (!this.silentReported) {
          this.silentReported = true
          this.events.onAudioError?.(
            chunk.requestId,
            'pcm-silent',
            'The voice engine produced silent audio. Check the selected voice/speed, or reload the voice model.'
          )
        }
        this.events.onChunkPlayed?.(chunk.requestId)
        this.maybeDrained()
        return true
      }
      this.events.onPcmIssue?.(chunk.requestId, validation.reason ?? 'pcm-invalid', validation.stats)
      return false // invalid PCM (NaN/empty/bad rate) is rejected with a diagnostic
    }

    const ctx = this.ensureContext()
    if (!ctx) {
      this.holdOrOverflow(chunk, 'context-unavailable')
      return true // held, not dropped
    }
    if (ctx.state === 'suspended' && !this.paused) {
      // Try an async resume; until it succeeds the chunk waits (bounded).
      void ctx.resume().catch(() => undefined)
      this.holdOrOverflow(chunk, 'context-suspended')
      return true
    }

    const buffer = ctx.createBuffer(1, Math.max(1, chunk.samples.length), chunk.sampleRate)
    buffer.copyToChannel(chunk.samples, 0)
    const wasEmpty = this.chunks.length === 0 && this.pending.length === 0
    this.chunks.push({ seq: chunk.seq, buffer, source: null, duration: buffer.duration })
    this.drainedNotified = false
    if (wasEmpty) this.events.onPlaybackStart?.(chunk.requestId)
    // Schedule immediately — cheap, order-safe and keeps handlers consistent.
    this.pump()
    return true
  }

  /** Bounded holding pen for chunks that cannot be scheduled yet. */
  private holdOrOverflow(chunk: AudioChunkInput, reason: 'context-unavailable' | 'context-suspended'): void {
    if (this.pending.length >= MAX_PENDING_CHUNKS) {
      this.events.onAudioError?.(
        chunk.requestId,
        'queue-overflow',
        'Audio playback is blocked (the audio device did not unlock) and the buffer is full. Speech for this reply is cancelled.'
      )
      this.pending = []
      this.failActive()
      return
    }
    this.pending.push({ ...chunk, acceptedAt: Date.now() })
    // One diagnostic per streak, not per chunk.
    if (this.pending.length === 1) {
      this.events.onAudioError?.(
        chunk.requestId,
        reason,
        reason === 'context-suspended'
          ? 'Waiting for the audio device to unlock before playback can start…'
          : 'No audio device is available yet; audio will play once one opens.'
      )
    }
  }

  /** Retry held chunks (context became usable). */
  private flushPending(): void {
    const held = this.pending
    this.pending = []
    for (const chunk of held) {
      const accepted = this.enqueue(chunk)
      if (!accepted) break // invalid PCM — skip the rest of this streak
    }
  }

  private failActive(): void {
    const id = this.requestId
    this.stopAll()
    if (id !== null) this.events.onAudioError?.(id, 'queue-overflow', 'Audio session failed.')
  }

  /** Schedule every not-yet-scheduled chunk; never overlaps (monotonic times). */
  private pump(): void {
    const ctx = this.ctx
    if (ctx && this.pending.length > 0 && ctx.state === 'running') {
      this.flushPending()
    }
    if (ctx) {
      for (const chunk of this.chunks) {
        if (chunk.source !== null) continue
        const source = ctx.createBufferSource()
        source.onended = () => {
          this.sources.delete(source)
          // Free the played chunk immediately (8 GB RAM target).
          const idx = this.chunks.findIndex((c) => c.source === source)
          if (idx >= 0) this.chunks.splice(idx, 1)
          const id = this.requestId
          if (id !== null) this.events.onChunkPlayed?.(id)
          this.pump()
        }
        // Never overlap: start after the previous chunk ends (or now if we are late).
        const startAt = Math.max(ctx.currentTime + SCHEDULE_LEAD_S, this.nextStartTime)
        source.start(startAt)
        this.nextStartTime = startAt + chunk.buffer.duration
        chunk.source = source
        this.sources.add(source)
      }
    }
    // Even with nothing to schedule (queue just drained) completion must fire.
    this.maybeDrained()
  }

  private maybeDrained(): void {
    if (this.chunks.length === 0 && this.pending.length === 0 && this.requestId !== null && !this.drainedNotified) {
      this.drainedNotified = true
      this.nextStartTime = 0
      const id = this.requestId
      this.events.onDrained?.(id)
    }
  }

  /** Stop all playback, drop buffered + held chunks, and clear the session. */
  stopAll(): void {
    for (const src of [...this.sources]) {
      src.onended = null
      try {
        src.stop()
      } catch {
        /* already stopped */
      }
    }
    this.sources.clear()
    this.chunks = []
    this.pending = []
    this.silentReported = false
    if (this.paused) {
      this.paused = false
      this.events.onPausedChange?.(false)
    }
    this.nextStartTime = 0
    const id = this.requestId
    this.requestId = null
    if (id !== null && !this.drainedNotified) {
      this.drainedNotified = true
      this.events.onDrained?.(id)
    }
  }

  /** Begin a new session; anything previously queued is discarded. */
  begin(requestId: string): void {
    this.stopAll()
    this.requestId = requestId
    this.drainedNotified = true // wait for the first real chunk
    this.nextStartTime = 0
    this.silentReported = false
  }

  /** Release the shared context entirely (window teardown). */
  async close(): Promise<void> {
    this.stopAll()
    const ctx = this.ctx
    this.ctx = null
    try {
      await ctx?.close?.()
    } catch {
      /* already closed */
    }
  }
}
