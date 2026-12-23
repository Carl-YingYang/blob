/**
 * PCM validation tests (v0.5) — every generated speech chunk must have an
 * observable outcome: accepted, rejected with a reason, or diagnosed as
 * silent. Nothing may disappear silently.
 */
import { describe, expect, it } from 'vitest'
import { pcmStats, validatePcm } from '../src/renderer/src/services/speech/pcm'

describe('pcmStats', () => {
  it('computes peak, rms, duration and silence flags', () => {
    const samples = new Float32Array([0.5, -0.5, 0.25, -0.25])
    const stats = pcmStats(samples, 24000)
    expect(stats.sampleCount).toBe(4)
    expect(stats.durationSec).toBeCloseTo(4 / 24000, 8)
    expect(stats.peak).toBeCloseTo(0.5, 5)
    expect(stats.rms).toBeGreaterThan(0)
    expect(stats.allZero).toBe(false)
    expect(stats.finite).toBe(true)
  })

  it('detects all-zero and non-finite content', () => {
    expect(pcmStats(new Float32Array(100), 24000).allZero).toBe(true)
    const bad = new Float32Array([0.1, Number.NaN, 0.2])
    const stats = pcmStats(bad, 24000)
    expect(stats.finite).toBe(false)
    expect(stats.allZero).toBe(false)
  })

  it('handles null/undefined safely', () => {
    const stats = pcmStats(null, 24000)
    expect(stats.sampleCount).toBe(0)
    expect(stats.allZero).toBe(false) // nothing to call silent
  })
})

describe('validatePcm', () => {
  it('accepts real audio', () => {
    const samples = new Float32Array(24000).fill(0.3)
    expect(validatePcm(samples, 24000).ok).toBe(true)
  })

  it('rejects empty audio as empty', () => {
    expect(validatePcm(new Float32Array(0), 24000).reason).toBe('empty')
    expect(validatePcm(null, 24000).reason).toBe('empty')
  })

  it('rejects a bad sample rate', () => {
    expect(validatePcm(new Float32Array(100).fill(0.2), 0).reason).toBe('bad-rate')
  })

  it('rejects NaN/Infinity samples as non-finite', () => {
    const bad = new Float32Array(1000).fill(0.2)
    bad[500] = Number.POSITIVE_INFINITY
    expect(validatePcm(bad, 24000).reason).toBe('non-finite')
  })

  it('rejects too-short chunks', () => {
    expect(validatePcm(new Float32Array(10).fill(0.2), 24000).reason).toBe('too-short')
  })

  it('diagnoses all-zero audio as silent instead of pretending it speaks', () => {
    const result = validatePcm(new Float32Array(24000), 24000)
    expect(result.ok).toBe(false)
    expect(result.reason).toBe('silent')
    expect(result.stats.allZero).toBe(true)
  })

  it('allows silence when explicitly requested (bookkeeping paths)', () => {
    expect(validatePcm(new Float32Array(24000), 24000, { allowSilent: true }).ok).toBe(true)
  })
})
