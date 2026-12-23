/**
 * AudioQueue tests — sequential gapless scheduling, cancellation, stale
 * chunk rejection, cleanup. Uses a scripted fake AudioContext (no hardware).
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { AudioQueue } from '../src/renderer/src/services/speech/AudioQueue'
import type { QueueAudioContext, ScheduledSource } from '../src/renderer/src/services/speech/AudioQueue'

interface FakeSource extends ScheduledSource {
  startedAt: number | null
  stopped: boolean
  fireEnded: () => void
}

function makeFakeContext(): { ctx: QueueAudioContext; sources: FakeSource[]; now: () => number } {
  let currentTime = 0
  const sources: FakeSource[] = []
  const ctx: QueueAudioContext = {
    get currentTime() {
      return currentTime
    },
    set currentTime(value: number) {
      currentTime = value
    },
    state: 'running',
    resume: async () => undefined,
    createBuffer: (_channels: number, length: number, sampleRate: number) => ({
      duration: length / sampleRate,
      copyToChannel: vi.fn()
    }),
    createBufferSource: () => {
      const src: FakeSource = {
        startedAt: null,
        stopped: false,
        onended: null,
        start: (when?: number) => {
          src.startedAt = when ?? currentTime
        },
        stop: () => {
          src.stopped = true
          src.onended?.()
        },
        fireEnded: () => {
          src.onended?.()
        }
      }
      sources.push(src)
      return src
    }
  }
  return { ctx, sources, now: () => currentTime }
}

function chunk(requestId: string, seq: number, seconds: number, rate = 24000) {
  // Audible PCM (constant 0.5) — v0.5 validates chunks and rejects silence.
  const samples = new Float32Array(Math.round(seconds * rate)).fill(0.5)
  return { requestId, seq, samples, sampleRate: rate }
}

describe('AudioQueue — sequential gapless playback', () => {
  let fake: ReturnType<typeof makeFakeContext>
  beforeEach(() => {
    fake = makeFakeContext()
  })

  it('schedules chunks back to back with no overlap and no gap', () => {
    const q = new AudioQueue(() => fake.ctx)
    q.begin('r1')
    expect(q.enqueue(chunk('r1', 0, 2))).toBe(true)
    expect(q.enqueue(chunk('r1', 1, 3))).toBe(true)
    // sources[0] starts ~now+lead; sources[1] starts exactly at its end.
    const [a, b] = fake.sources
    expect(b.startedAt).toBeCloseTo(a.startedAt! + 2, 5)
    expect(q.queuedSeconds()).toBeCloseTo(5, 5)
  })

  it('keeps monotonic start times when several chunks arrive at once', () => {
    const q = new AudioQueue(() => fake.ctx)
    q.begin('r1')
    for (let i = 0; i < 6; i++) q.enqueue(chunk('r1', i, 1))
    for (let i = 1; i < fake.sources.length; i++) {
      expect(fake.sources[i].startedAt!).toBeGreaterThanOrEqual(fake.sources[i - 1].startedAt! + 1 - 1e-6)
    }
  })

  it('schedules a late chunk immediately instead of in the past', () => {
    const q = new AudioQueue(() => fake.ctx)
    q.begin('r1')
    q.enqueue(chunk('r1', 0, 2))
    // Simulate real time passing beyond the scheduled window.
    fake.ctx.currentTime = 50
    q.enqueue(chunk('r1', 1, 1))
    expect(fake.sources[1].startedAt!).toBeGreaterThanOrEqual(50)
  })

  it('drops chunks from a stale request id', () => {
    const q = new AudioQueue(() => fake.ctx)
    q.begin('r1')
    expect(q.enqueue(chunk('r0', 0, 1))).toBe(false)
    expect(q.pendingCount()).toBe(0)
  })

  it('fires onPlaybackStart once for the first chunk and onDrained when done', () => {
    const start = vi.fn()
    const drained = vi.fn()
    const q = new AudioQueue(() => fake.ctx)
    q.configure({ onPlaybackStart: start, onDrained: drained })
    q.begin('r1')
    q.enqueue(chunk('r1', 0, 1))
    q.enqueue(chunk('r1', 1, 1))
    expect(start).toHaveBeenCalledTimes(1)
    // Play both chunks to completion.
    fake.sources[0].onended?.()
    fake.sources[1].onended?.()
    expect(drained).toHaveBeenCalledWith('r1')
    expect(drained).toHaveBeenCalledTimes(1)
  })

  it('stopAll stops sources immediately, clears buffers and notifies drain once', () => {
    const drained = vi.fn()
    const q = new AudioQueue(() => fake.ctx)
    q.configure({ onDrained: drained })
    q.begin('r1')
    q.enqueue(chunk('r1', 0, 2))
    q.enqueue(chunk('r1', 1, 2))
    q.stopAll()
    expect(fake.sources.every((s) => s.stopped)).toBe(true)
    expect(q.pendingCount()).toBe(0)
    expect(q.queuedSeconds()).toBe(0)
    expect(drained).toHaveBeenCalledTimes(1)
    // A late stale chunk must be rejected after stopAll.
    expect(q.enqueue(chunk('r1', 2, 1))).toBe(false)
  })

  it('begin() starts a fresh session and discards previous audio', () => {
    const q = new AudioQueue(() => fake.ctx)
    q.begin('r1')
    q.enqueue(chunk('r1', 0, 2))
    q.begin('r2')
    expect(q.enqueue(chunk('r1', 1, 1))).toBe(false)
    expect(q.enqueue(chunk('r2', 0, 1))).toBe(true)
    expect(q.pendingCount()).toBe(1)
  })

  it('handles a chunk that arrives after the previous one already started', () => {
    const q = new AudioQueue(() => fake.ctx)
    q.begin('r1')
    q.enqueue(chunk('r1', 0, 1))
    fake.ctx.currentTime = 0.5 // mid-first-chunk
    q.enqueue(chunk('r1', 1, 1))
    // Chunk 0 started at 0.02 (schedule lead) and ends at 1.02 → chunk 1 there.
    expect(fake.sources[1].startedAt!).toBeCloseTo(1.02, 5)
  })
})
