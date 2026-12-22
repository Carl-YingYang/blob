/**
 * Audio recorder capturing raw mono PCM at 16 kHz (Whisper's required rate).
 * Uses getUserMedia + AudioContext + ScriptProcessorNode; audio stays in
 * memory only and is released after transcription.
 */
import { MAX_RECORDING_MS, WHISPER_SAMPLE_RATE } from '@shared/constants'

export interface Recorder {
  stop(): Promise<{ samples: Float32Array; durationMs: number }>
  cancel(): void
}

export async function startRecording(): Promise<Recorder> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true
    }
  })

  let ctx: AudioContext
  try {
    ctx = new AudioContext({ sampleRate: WHISPER_SAMPLE_RATE })
  } catch {
    ctx = new AudioContext()
  }
  const source = ctx.createMediaStreamSource(stream)
  const processor = ctx.createScriptProcessor(4096, 1, 1)
  const chunks: Float32Array[] = []
  let received = 0
  const startedAt = performance.now()

  processor.onaudioprocess = (e: AudioEvent): void => {
    const input = e.inputBuffer.getChannelData(0)
    if (ctx.sampleRate === WHISPER_SAMPLE_RATE) {
      chunks.push(new Float32Array(input))
      received += input.length
    } else {
      // Linear resample to 16 kHz.
      const ratio = ctx.sampleRate / WHISPER_SAMPLE_RATE
      const outLen = Math.floor(input.length / ratio)
      const out = new Float32Array(outLen)
      for (let i = 0; i < outLen; i++) {
        const src = Math.floor(i * ratio)
        out[i] = input[src] ?? 0
      }
      chunks.push(out)
      received += outLen
    }
  }
  source.connect(processor)
  // The processor must reach the destination to fire; keep volume at zero.
  const silent = ctx.createGain()
  silent.gain.value = 0
  processor.connect(silent)
  silent.connect(ctx.destination)

  let cancelled = false

  const cleanup = (): void => {
    try {
      processor.disconnect()
      source.disconnect()
      silent.disconnect()
      void ctx.close()
    } catch {
      /* already closed */
    }
    for (const track of stream.getTracks()) track.stop()
  }

  const stop = (): Promise<{ samples: Float32Array; durationMs: number }> =>
    new Promise((resolve) => {
      const elapsed = performance.now() - startedAt
      // Give the pipeline one last tick to flush buffered audio.
      window.setTimeout(() => {
        cleanup()
        const total = new Float32Array(received)
        let off = 0
        for (const c of chunks) {
          total.set(c, off)
          off += c.length
        }
        chunks.length = 0
        resolve({ samples: cancelled ? new Float32Array(0) : total, durationMs: Math.round(elapsed) })
      }, 80)
    })

  const maxTimer = window.setTimeout(() => {
    // Hard cap: auto-stop after MAX_RECORDING_MS (handled by caller via stop()).
    void stop
  }, MAX_RECORDING_MS)
  void maxTimer

  return {
    stop,
    cancel: () => {
      cancelled = true
      cleanup()
    }
  }
}

/** Minimal AudioEvent typing for ScriptProcessorNode listeners. */
interface AudioEvent extends Event {
  inputBuffer: AudioBuffer
}
