/**
 * Band-limited resampler tests (v0.5) — the replacement for the aliasing
 * every-Nth-sample downsampling. Verifies lengths, tone preservation,
 * alias attenuation, DC response and finiteness for 48 kHz and 44.1 kHz
 * microphone input downsampled to Whisper's 16 kHz.
 */
import { describe, expect, it } from 'vitest'
import { resampleAudio, rms, zeroCrossings } from '../src/renderer/src/services/speech/resample'

function sine(freqHz: number, seconds: number, rate: number, amp = 0.5): Float32Array {
  const n = Math.round(seconds * rate)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * freqHz * i) / rate)
  return out
}

describe('resampleAudio — lengths', () => {
  it('returns identity for equal rates', () => {
    const input = sine(440, 0.5, 16000)
    const out = resampleAudio(input, 16000, 16000)
    expect(out.length).toBe(input.length)
    expect(out[100]).toBeCloseTo(input[100], 5)
  })

  it('48 kHz → 16 kHz has exactly 1/3 the samples', () => {
    const input = sine(440, 1, 48000)
    const out = resampleAudio(input, 48000, 16000)
    expect(out.length).toBe(Math.round(input.length / 3))
  })

  it('44.1 kHz → 16 kHz length matches the rate ratio', () => {
    const input = sine(440, 1, 44100)
    const out = resampleAudio(input, 44100, 16000)
    expect(out.length).toBe(Math.round((input.length * 16000) / 44100))
  })

  it('empty input stays empty; invalid rates throw', () => {
    expect(resampleAudio(new Float32Array(0), 48000, 16000).length).toBe(0)
    expect(() => resampleAudio(new Float32Array(10), 0, 16000)).toThrow()
    expect(() => resampleAudio(new Float32Array(10), 48000, -1)).toThrow()
  })
})

describe('resampleAudio — signal quality', () => {
  it('preserves a 440 Hz tone through 48k → 16k (no dropped/duplicated cycles)', () => {
    const out = resampleAudio(sine(440, 1, 48000), 48000, 16000)
    expect(zeroCrossings(out, 16000)).toBeGreaterThan(380)
    expect(zeroCrossings(out, 16000)).toBeLessThan(500)
    expect(rms(out)).toBeGreaterThan(0.3)
  })

  it('preserves a 440 Hz tone through 44.1k → 16k', () => {
    const out = resampleAudio(sine(440, 1, 44100), 44100, 16000)
    expect(zeroCrossings(out, 16000)).toBeGreaterThan(380)
    expect(rms(out)).toBeGreaterThan(0.3)
  })

  it('attenuates a 12 kHz tone that would alias at 16 kHz (the old bug)', () => {
    // 12 kHz is above the 16 kHz Nyquist (8 kHz). The old sample-picking code
    // aliased it into low-frequency garbage; the resampler must kill it.
    const out = resampleAudio(sine(12000, 0.5, 48000, 0.8), 48000, 16000)
    expect(rms(out)).toBeLessThan(0.05)
  })

  it('keeps DC levels (no amplitude drift from the kernel normalization)', () => {
    const input = new Float32Array(48000).fill(0.25)
    const out = resampleAudio(input, 48000, 16000)
    const mean = out.reduce((a, b) => a + b, 0) / out.length
    expect(mean).toBeCloseTo(0.25, 1)
  })

  it('never produces NaN or Infinity for real-world input', () => {
    const mixed = new Float32Array(24000)
    for (let i = 0; i < mixed.length; i++) {
      mixed[i] = 0.4 * Math.sin(i / 9) + (i % 100 === 0 ? 0.2 : 0)
    }
    const out = resampleAudio(mixed, 24000, 16000)
    for (const v of out) expect(Number.isFinite(v)).toBe(true)
  })
})
