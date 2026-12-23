/**
 * PCM validation and diagnostics (v0.5).
 *
 * Every TTS audio chunk is validated BEFORE scheduling so a broken or silent
 * generation is surfaced instead of producing a "Speaking" state with no
 * sound. Stats contain magnitudes only — never speech content.
 */
import { rms } from './resample'

export interface PcmStats {
  sampleCount: number
  sampleRate: number
  durationSec: number
  /** Largest absolute sample (0..1+). */
  peak: number
  /** Root-mean-square amplitude. */
  rms: number
  /** True when every sample is exactly zero. */
  allZero: boolean
  /** True when every sample is a finite number. */
  finite: boolean
}

export interface PcmValidation {
  ok: boolean
  /** Machine-readable reason when not ok: 'empty' | 'bad-rate' | 'non-finite' | 'too-short' | 'silent'. */
  reason?: 'empty' | 'bad-rate' | 'non-finite' | 'too-short' | 'silent'
  stats: PcmStats
}

export function pcmStats(samples: Float32Array | null | undefined, sampleRate: number): PcmStats {
  const count = samples?.length ?? 0
  let peak = 0
  let allZero = count > 0
  let finite = true
  for (let i = 0; i < count; i++) {
    const v = samples![i]
    if (!Number.isFinite(v)) {
      finite = false
      allZero = false
      continue
    }
    const a = Math.abs(v)
    if (a > peak) peak = a
    if (v !== 0) allZero = false
  }
  return {
    sampleCount: count,
    sampleRate,
    durationSec: sampleRate > 0 ? count / sampleRate : 0,
    peak,
    rms: rms(samples ?? new Float32Array(0)),
    allZero,
    finite
  }
}

/**
 * Validate a generated PCM chunk. `minDurationSec` defaults to 20 ms —
 * shorter chunks carry no speakable content.
 */
export function validatePcm(
  samples: Float32Array | null | undefined,
  sampleRate: number,
  opts?: { minDurationSec?: number; allowSilent?: boolean }
): PcmValidation {
  const stats = pcmStats(samples, sampleRate)
  if (!samples || samples.length === 0) {
    return { ok: false, reason: 'empty', stats }
  }
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    return { ok: false, reason: 'bad-rate', stats }
  }
  if (!stats.finite) {
    return { ok: false, reason: 'non-finite', stats }
  }
  const minDur = opts?.minDurationSec ?? 0.02
  if (stats.durationSec < minDur) {
    return { ok: false, reason: 'too-short', stats }
  }
  if (stats.allZero && !opts?.allowSilent) {
    return { ok: false, reason: 'silent', stats }
  }
  return { ok: true, stats }
}
