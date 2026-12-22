/**
 * Smoke self-test screen (used only by the build pipeline with
 * BLOB_SMOKE_SPEECH=1). True round trip:
 *   Kokoro generates speech -> Whisper transcribes it -> result reported.
 * Proves both local models download and run on CPU WASM inside Blob.
 */
import { useEffect, useState } from 'react'
import { WHISPER_SAMPLE_RATE } from '@shared/constants'

export default function SmokeScreen(): React.JSX.Element {
  const [log, setLog] = useState<string[]>(['smoke: starting'])

  useEffect(() => {
    const lines: string[] = ['smoke: starting']
    const push = (line: string): void => {
      lines.push(line)
      setLog([...lines])
      console.log(line)
    }

    const run = async (): Promise<void> => {
      try {
        const { TextToSpeech } = await import('../services/speech/TextToSpeech')
        const { SpeechToText } = await import('../services/speech/SpeechToText')

        const tts = new TextToSpeech()
        tts.configure({ onProgress: (pct) => push(`tts download ${pct}%`) })
        push('tts: loading Kokoro (q8)')
        const voices = await tts.load()
        push(`tts: ready with ${voices.length} voices`)

        push('tts: generating speech (no playback)')
        const wav = await tts.generateWav(
          'Hello, I am Blob and I am running on your computer.',
          voices[0] ?? 'af_heart',
          1,
          'smoke'
        )
        push(`tts: wav ${wav.byteLength} bytes`)
        tts.dispose()

        const stt = new SpeechToText()
        stt.configure({ onProgress: (_f, pct) => push(`whisper download ${pct}%`) })
        push('whisper: loading base (q8)')
        await stt.load()
        push('whisper: ready')

        const samples = await wavToMono16k(wav)
        push(`audio: ${samples.length} samples @16kHz`)
        const text = await stt.transcribe(samples)
        push(`whisper heard: "${text}"`)
        stt.dispose()
        window.blob.smokeSpeechReport({ ok: true, text })
        push('SMOKE_SPEECH_OK')
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        push(`SMOKE_SPEECH_FAIL ${message}`)
        window.blob.smokeSpeechReport({ ok: false, error: message })
      }
    }

    void run()
  }, [])

  return (
    <div className="page">
      <h1>Smoke test</h1>
      <div className="smoke-log">{log.join('\n')}</div>
    </div>
  )
}

/** Decode WAV bytes to mono 16 kHz Float32 (Whisper input format). */
async function wavToMono16k(wav: ArrayBuffer): Promise<Float32Array> {
  const ctx = new AudioContext({ sampleRate: WHISPER_SAMPLE_RATE })
  try {
    const buffer = await ctx.decodeAudioData(wav)
    const channel = buffer.getChannelData(0)
    return channel.slice()
  } finally {
    void ctx.close()
  }
}
