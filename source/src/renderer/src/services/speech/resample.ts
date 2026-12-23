/**
 * Band-limited audio resampling for speech recognition (v0.5).
 *
 * The old recorder picked every Nth sample ("linear sample selection"),
 * which aliases everything above the output Nyquist straight into the
 * transcript. This module implements proper windowed-sinc interpolation:
 * a low-pass at the target Nyquist happens naturally as part of the
 * interpolation kernel, so 48 kHz and 44.1 kHz microphone input can be
 * downsampled to Whisper's 16 kHz without aliasing.
 *
 * Pure function — no browser APIs — so it is fully unit-testable.
 */

/** Kernel half-width in source samples (16 taps/window ≈ good ASR quality). */
const HALF_TAPS = 12

/** Blackman–Hann window: strong sidelobe suppression for clean downsampling. */
function window(x: number): number {
  const pi = Math.PI
  return 0.42 + 0.5 * Math.cos(pi * x) + 0.08 * Math.cos(2 * pi * x)
}

/** Normalized sinc. */
function sinc(x: number): number {
  if (x === 0) return 1
  const px = Math.PI * x
  return Math.sin(px) / px
}

/**
 * Resample mono PCM from `fromRate` to `toRate` Hz.
 * Output length is exactly round(input.length * toRate / fromRate).
 * Edge handling clamps to the first/last sample (no dropped or duplicated
 * samples in the interior).
 */
export function resampleAudio(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (!Number.isFinite(fromRate) || !Number.isFinite(toRate) || fromRate <= 0 || toRate <= 0) {
    throw new Error(`Invalid sample rates: ${fromRate} → ${toRate}`)
  }
  if (input.length === 0) return new Float32Array(0)
  if (fromRate === toRate) return new Float32Array(input)

  const ratio = fromRate / toRate
  const outLen = Math.round(input.length / ratio)
  const out = new Float32Array(outLen)
  const last = input.length - 1

  for (let i = 0; i < outLen; i++) {
    const t = i * ratio // exact source position for this output sample
    const center = Math.floor(t)
    let acc = 0
    let norm = 0
    for (let k = -HALF_TAPS + 1; k <= HALF_TAPS; k++) {
      // Sample index relative to the center; the fractional part shifts the kernel.
      const pos = center + k
      const idx = pos < 0 ? 0 : pos > last ? last : pos
      const dx = t - pos
      const cutoff = dx / ratio // scale kernel to the target Nyquist when downsampling
      const w = sinc(cutoff) * window(cutoff / (HALF_TAPS + 0.5))
      acc += input[idx] * w
      norm += w
    }
    // Normalize to preserve DC and small-signal amplitude at the edges.
    out[i] = norm !== 0 ? acc / norm : 0
  }
  return out
}

/** Root-mean-square amplitude — used by tests and PCM diagnostics. */
export function rms(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sum = 0
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i]
    if (!Number.isFinite(v)) continue
    sum += v * v
  }
  return Math.sqrt(sum / samples.length)
}

/** Count positive-going zero crossings per second ≈ dominant frequency (Hz). */
export function zeroCrossings(samples: Float32Array, rate: number): number {
  let count = 0
  for (let i = 1; i < samples.length; i++) {
    if (samples[i - 1] <= 0 && samples[i] > 0) count++
  }
  return Math.round((count * rate) / Math.max(1, samples.length))
}
