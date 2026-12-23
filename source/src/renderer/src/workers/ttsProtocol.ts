/**
 * Typed TTS worker protocol (v0.4 streaming architecture).
 *
 * One reusable Kokoro model instance lives in the worker. A "session" is one
 * assistant response: the renderer feeds text incrementally, the worker
 * segments it into speakable sentences (normalizeForSpeech + extractSentences),
 * generates audio per sentence with kokoro-js `stream()`, and ships raw
 * Float32Array PCM chunks back for gapless WebAudio scheduling.
 *
 * Every session message carries the chat `requestId` so stale results from a
 * cancelled/previous response can never enter the playback queue.
 */

export type TtsDevice = 'wasm' | 'webgpu'

/** Renderer → worker */
export interface TtsLoadMsg {
  type: 'load'
}
export interface TtsStartStreamMsg {
  type: 'start-stream'
  requestId: string
  voice: string
  speed: number
}
export interface TtsPushTextMsg {
  type: 'push-text'
  requestId: string
  text: string
}
export interface TtsFinishStreamMsg {
  type: 'finish-stream'
  requestId: string
}
export interface TtsCancelStreamMsg {
  type: 'cancel-stream'
  requestId: string
}
/** Legacy single-shot generation (smoke tests) — full text → one WAV. */
export interface TtsGenerateMsg {
  type: 'generate'
  requestId: string
  text: string
  voice: string
  speed: number
}
export interface TtsDisposeMsg {
  type: 'dispose'
}
export type TtsWorkerInbound =
  | TtsLoadMsg
  | TtsStartStreamMsg
  | TtsPushTextMsg
  | TtsFinishStreamMsg
  | TtsCancelStreamMsg
  | TtsGenerateMsg
  | TtsDisposeMsg

/** Worker → renderer */
export interface TtsLoadProgressMsg {
  type: 'load-progress'
  file: string
  loaded: number
  total: number
}
export interface TtsReadyMsg {
  type: 'ready'
  voices: string[]
  device: TtsDevice
}
export interface TtsAudioChunkMsg {
  type: 'audio-chunk'
  requestId: string
  seq: number
  /** Raw mono PCM samples, transferred (zero-copy) from the worker. */
  samples: Float32Array
  sampleRate: number
  /** Worker-side wall time spent between the previous chunk and this one (ms). */
  genMs: number
}
export interface TtsStreamFinishedMsg {
  type: 'stream-finished'
  requestId: string
  chunks: number
}
export interface TtsErrorMsg {
  type: 'error'
  message: string
  /** Session errors carry the requestId; load errors are fatal (no id). */
  requestId?: string
}
/** Legacy single-shot result (smoke tests). */
export interface TtsAudioWavMsg {
  type: 'audio'
  requestId: string
  wav: ArrayBuffer
}
export type TtsWorkerOutbound =
  | TtsLoadProgressMsg
  | TtsReadyMsg
  | TtsAudioChunkMsg
  | TtsStreamFinishedMsg
  | TtsErrorMsg
  | TtsAudioWavMsg

export const isSessionError = (msg: TtsErrorMsg): boolean => typeof msg.requestId === 'string'
