/**
 * AudioQueue (v0.4) — sequential, gapless playback of streamed speech chunks
 * via the Web Audio API.
 *
 * Chunks arrive as raw mono PCM (Float32Array + sampleRate) from the TTS
 * worker and are scheduled on ONE AudioContext: each chunk starts exactly
 * when the previous one ends (no per-sentence HTMLAudio lifecycle, no gaps,
 * no overlap). Stale chunks (wrong requestId) are dropped; stopAll() kills
 * everything immediately and releases buffers.
 */
export interface AudioChunkInput {
  requestId: string
  seq: number
  samples: Float32Array
  sampleRate: number
}

export interface AudioQueueEvents {
  /** Fired when the first chunk of a session is scheduled (mouth on). */
  onPlaybackStart?: (requestId: string) => void
  /** Fired each time one queued chunk finished playing (backpressure release). */
  onChunkPlayed?: (requestId: string) => void
  /** Fired when the session's queued audio has fully finished playing. */
  onDrained?: (requestId: string) => void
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
  createBuffer: (channels: number, length: number, sampleRate: number) => {
    copyToChannel: (source: Float32Array, channel: number) => void
    duration: number
  }
  createBufferSource: () => ScheduledSource
}

const SCHEDULE_LEAD_S = 0.02

interface QueuedChunk {
  seq: number
  buffer: { copyToChannel: (source: Float32Array, channel: number) => void; duration: number }
  source: ScheduledSource | null
  duration: number
}

export class AudioQueue {
  private ctx: QueueAudioContext | null = null
  private chunks: QueuedChunk[] = []
  private requestId: string | null = null
  private nextStartTime = 0
  private sources = new Set<ScheduledSource>()
  private events: AudioQueueEvents = {}
  private drainedNotified = false

  constructor(private readonly contextFactory?: () => QueueAudioContext | null) {}

  configure(events: AudioQueueEvents): void {
    this.events = events
  }

  /** Lazily create/resume the shared context (safe without a user gesture —
   * session start is always triggered by a user action upstream). */
  private ensureContext(): QueueAudioContext | null {
    if (!this.ctx) {
      this.ctx = this.contextFactory
        ? this.contextFactory()
        : typeof AudioContext === 'function'
          ? (new AudioContext() as unknown as QueueAudioContext)
          : null
    }
    if (this.ctx && this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined)
    return this.ctx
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

  /** Add a chunk to the active session. Returns false when it was stale. */
  enqueue(chunk: AudioChunkInput): boolean {
    if (this.requestId !== chunk.requestId) return false // stale from an old/cancelled response
    const ctx = this.ensureContext()
    if (!ctx) return false
    const buffer = ctx.createBuffer(1, Math.max(1, chunk.samples.length), chunk.sampleRate)
    buffer.copyToChannel(chunk.samples, 0)
    const wasEmpty = this.chunks.length === 0
    this.chunks.push({ seq: chunk.seq, buffer, source: null, duration: buffer.duration })
    this.drainedNotified = false
    if (wasEmpty) this.events.onPlaybackStart?.(chunk.requestId)
    // Schedule immediately — cheap, order-safe and keeps handlers consistent.
    this.pump()
    return true
  }

  /** Schedule every not-yet-scheduled chunk; never overlaps (monotonic times). */
  private pump(): void {
    const ctx = this.ctx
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
    if (this.chunks.length === 0 && this.requestId !== null && !this.drainedNotified) {
      this.drainedNotified = true
      this.nextStartTime = 0
      const id = this.requestId
      this.events.onDrained?.(id)
    }
  }

  /** Stop all playback and drop every buffered chunk immediately. */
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
  }
}
