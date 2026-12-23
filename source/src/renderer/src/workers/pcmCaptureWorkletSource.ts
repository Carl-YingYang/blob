/**
 * Source code for the PCM capture AudioWorkletProcessor (v0.5).
 *
 * Shipped as a string and loaded via a Blob URL — this avoids every bundler
 * edge case around AudioWorklet modules (dev vs prod URLs, worker-format
 * wrappers) while staying reviewable and testable (syntax-checked in tests).
 * The processor runs on the audio render thread, buffers mono frames into
 * ~1024-sample blocks (keeps message traffic low) and reports an RMS level
 * per block for the input meter.
 *
 * IMPORTANT: this string must be plain JavaScript with NO imports and no
 * references to anything outside the AudioWorklet global scope.
 */
export const PCM_CAPTURE_WORKLET_SOURCE = `
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super()
    this._blockSize = (options && options.processorOptions && options.processorOptions.blockSize) || 1024
    this._buf = new Float32Array(this._blockSize)
    this._filled = 0
    this._sumSquares = 0
    this._count = 0
  }

  process(inputs) {
    const input = inputs[0]
    if (!input || input.length === 0) return true
    const channel = input[0]
    if (!channel) return true
    for (let i = 0; i < channel.length; i++) {
      const v = channel[i]
      this._buf[this._filled++] = v
      this._sumSquares += v * v
      this._count++
      if (this._filled === this._blockSize) this._flush()
    }
    return true
  }

  _flush() {
    const block = this._buf.slice(0, this._filled)
    const rms = this._count > 0 ? Math.sqrt(this._sumSquares / this._count) : 0
    this.port.postMessage({ type: 'pcm-block', block, rms, rate: sampleRate }, [block.buffer])
    this._filled = 0
    this._sumSquares = 0
    this._count = 0
  }
}

registerProcessor('pcm-capture', PcmCaptureProcessor)
`
