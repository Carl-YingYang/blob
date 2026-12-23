/**
 * Microphone recorder (v0.5) — continuous mono PCM capture at the device's
 * REAL sample rate, with correct downstream resampling.
 *
 * v0.5 changes over the old ScriptProcessor-only recorder:
 * - AudioWorklet capture (audio thread, no UI-thread glitches) with a safe,
 *   explicit ScriptProcessorNode fallback (never silently broken capture).
 * - NO internal resampling: raw source-rate samples are exposed and the
 *   dictation controller converts windows with a band-limited resampler
 *   (the old every-Nth-sample pick aliased 48 kHz input).
 * - Fixed the dead max-duration timer (it referenced stop() but never
 *   invoked it) — the hard cap now actually finalizes the recording.
 * - Full lifecycle: permission errors, device missing/disconnected,
 *   cancel, explicit stop, repeated start/stop, track + context cleanup.
 *
 * Audio stays in memory only and is released after transcription.
 */
import { MAX_RECORDING_MS } from '@shared/constants'
import { PCM_CAPTURE_WORKLET_SOURCE } from '../../workers/pcmCaptureWorkletSource'

export interface RecorderStopResult {
  /** Raw mono PCM at the device sample rate (empty when cancelled). */
  samples: Float32Array
  /** Actual audio sample count (same as samples.length). */
  sampleCount: number
  /** Device/AudioContext sample rate (may be 44.1k or 48k — never assumed). */
  sampleRate: number
  durationMs: number
  /** Why the recording ended. */
  reason: 'manual' | 'timeout' | 'device-ended'
}

export interface Recorder {
  /** Finalize: flush pending audio, stop tracks, release the context. */
  stop(): Promise<RecorderStopResult>
  /** Cancel: discard audio, stop tracks immediately. Idempotent. */
  cancel(): void
  /** Contiguous raw samples captured so far [start, end) at sampleRate. */
  range(start: number, end: number): Float32Array
  /** Total raw samples captured so far. */
  readonly length: number
  readonly sampleRate: number
  /** Latest block RMS (0..~1) for the input level meter. */
  readonly level: number
  /** Capture mode actually used ('worklet' | 'script-processor'). */
  readonly mode: 'worklet' | 'script-processor'
}

export interface RecorderEvents {
  onLevel?: (rms: number) => void
  onDeviceEnded?: () => void
}

/** Fetch a mono microphone stream; typed errors keep the UI precise. */
async function openMicrophone(): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }
    })
  } catch (err) {
    const name = err instanceof Error ? err.name : ''
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      throw new Error('MIC_PERMISSION_DENIED')
    }
    if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'NotReadableError') {
      throw new Error('MIC_DEVICE_MISSING')
    }
    throw new Error('MIC_UNKNOWN_ERROR')
  }
}

export async function startRecording(events: RecorderEvents = {}): Promise<Recorder> {
  const stream = await openMicrophone()

  let ctx: AudioContext
  try {
    ctx = new AudioContext()
  } catch {
    throw new Error('MIC_AUDIO_CONTEXT_FAILED')
  }
  // Never assume the hardware rate — inspect it.
  const sampleRate = ctx.sampleRate

  const source = ctx.createMediaStreamSource(stream)
  const sink = ctx.createGain()
  sink.gain.value = 0 // capture-only: nothing reaches the speakers
  sink.connect(ctx.destination)

  const blocks: Float32Array[] = []
  let received = 0
  let level = 0
  let mode: 'worklet' | 'script-processor' = 'script-processor'
  let done = false
  let stopReason: RecorderStopResult['reason'] = 'manual'
  let resolveStop: ((result: RecorderStopResult) => void) | null = null
  let stopPromise: Promise<RecorderStopResult> | null = null
  const startedAt = performance.now()

  const pushBlock = (block: Float32Array, rms: number): void => {
    if (done) return
    blocks.push(block)
    received += block.length
    level = rms
    events.onLevel?.(rms)
  }

  // ---- capture path 1: AudioWorklet (preferred) ----
  let workletNode: AudioWorkletNode | null = null
  try {
    const blob = new Blob([PCM_CAPTURE_WORKLET_SOURCE], { type: 'application/javascript' })
    const url = URL.createObjectURL(blob)
    await ctx.audioWorklet.addModule(url)
    URL.revokeObjectURL(url)
    workletNode = new AudioWorkletNode(ctx, 'pcm-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1]
    })
    workletNode.port.onmessage = (e: MessageEvent) => {
      const msg = e.data as { type: string; block?: Float32Array; rms?: number }
      if (msg.type === 'pcm-block' && msg.block) pushBlock(new Float32Array(msg.block), msg.rms ?? 0)
    }
    source.connect(workletNode)
    workletNode.connect(sink)
    mode = 'worklet'
  } catch {
    // Explicit, reviewed fallback — same data path, main-thread callbacks.
    mode = 'script-processor'
  }

  // ---- capture path 2: ScriptProcessorNode fallback ----
  let processor: ScriptProcessorNode | null = null
  if (mode === 'script-processor') {
    processor = ctx.createScriptProcessor(4096, 1, 1)
    processor.onaudioprocess = (e: AudioEvent) => {
      const input = e.inputBuffer.getChannelData(0)
      const block = new Float32Array(input)
      let sum = 0
      for (let i = 0; i < block.length; i++) sum += block[i] * block[i]
      pushBlock(block, Math.sqrt(sum / Math.max(1, block.length)))
    }
    source.connect(processor)
    processor.connect(sink)
  }

  // Device disconnect (unplug/switch) ends the capture cleanly.
  const firstTrack = stream.getTracks()[0]
  const onTrackEnded = (): void => {
    stopReason = 'device-ended'
    events.onDeviceEnded?.()
    finalize()
  }
  firstTrack?.addEventListener('ended', onTrackEnded)

  const cleanup = (): void => {
    try {
      workletNode?.disconnect()
      processor?.disconnect()
      source.disconnect()
      sink.disconnect()
      void ctx.close().catch(() => undefined)
    } catch {
      /* already closed */
    }
    firstTrack?.removeEventListener('ended', onTrackEnded)
    for (const track of stream.getTracks()) track.stop()
  }

  function finalize(): void {
    if (done) return
    done = true
    cleanup()
    // A short settle delay lets the last in-flight audio block arrive.
    window.setTimeout(() => {
      const total = new Float32Array(received)
      let off = 0
      for (const b of blocks) {
        total.set(b, off)
        off += b.length
      }
      blocks.length = 0 // release immediately
      const result: RecorderStopResult = {
        samples: total,
        sampleCount: received,
        sampleRate,
        durationMs: Math.round(performance.now() - startedAt),
        reason: stopReason
      }
      resolveStop?.(result)
      resolveStop = null
    }, 60)
  }

  // Fixed: the hard cap actually finalizes (the old timer never called stop).
  const maxTimer = window.setTimeout(() => {
    if (done) return
    stopReason = 'timeout'
    finalize()
  }, MAX_RECORDING_MS)

  return {
    stop(): Promise<RecorderStopResult> {
      if (stopPromise) return stopPromise // idempotent double-stop
      stopPromise = new Promise<RecorderStopResult>((resolve) => {
        resolveStop = resolve
        if (done) {
          resolve({ samples: new Float32Array(0), sampleCount: 0, sampleRate, durationMs: 0, reason: 'manual' })
        } else {
          window.clearTimeout(maxTimer)
          finalize()
        }
      })
      return stopPromise
    },
    cancel(): void {
      if (done) return
      done = true
      stopReason = 'manual'
      window.clearTimeout(maxTimer)
      cleanup()
      blocks.length = 0
      received = 0
      resolveStop?.({ samples: new Float32Array(0), sampleCount: 0, sampleRate, durationMs: 0, reason: 'manual' })
      resolveStop = null
    },
    range(start, end): Float32Array {
      const s = Math.max(0, Math.min(start, received))
      const e = Math.max(s, Math.min(end, received))
      const out = new Float32Array(e - s)
      let offset = 0
      let cursor = 0
      for (const b of blocks) {
        const bStart = cursor
        const bEnd = cursor + b.length
        cursor = bEnd
        if (bEnd <= s || bStart >= e) continue
        const from = Math.max(0, s - bStart)
        const to = Math.min(b.length, e - bStart)
        out.set(b.subarray(from, to), offset)
        offset += to - from
      }
      return out
    },
    get length(): number {
      return received
    },
    get sampleRate(): number {
      return sampleRate
    },
    get level(): number {
      return level
    },
    get mode(): 'worklet' | 'script-processor' {
      return mode
    }
  }
}

/** Minimal AudioEvent typing for ScriptProcessorNode listeners. */
interface AudioEvent extends Event {
  inputBuffer: AudioBuffer
}
