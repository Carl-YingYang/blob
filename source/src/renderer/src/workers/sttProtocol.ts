/**
 * Typed STT worker protocol (v0.5 live dictation).
 *
 * Two request kinds:
 * - `transcribe-window`: one rolling window of a live dictation session
 *   (sessionId + seq so stale results are dropped; the controller serializes
 *   jobs, the service adds a bounded queue as backpressure).
 * - `transcribe`: legacy full-recording request (smoke screen / final pass
 *   helpers that do not need session bookkeeping).
 */

export type SttLanguageCode = 'auto' | 'en' | 'tl'

/** Renderer → worker */
export interface SttLoadMsg {
  type: 'load'
  language: SttLanguageCode
}
export interface SttTranscribeWindowMsg {
  type: 'transcribe-window'
  sessionId: string
  seq: number
  /** Mono 16 kHz Float32 PCM for this window. */
  audio: Float32Array
}
export interface SttTranscribeMsg {
  type: 'transcribe'
  audio: Float32Array
}
export type SttWorkerInbound = SttLoadMsg | SttTranscribeWindowMsg | SttTranscribeMsg

/** Worker → renderer */
export interface SttLoadProgressMsg {
  type: 'load-progress'
  file: string
  loaded: number
  total: number
}
export interface SttReadyMsg {
  type: 'ready'
}
export interface SttErrorMsg {
  type: 'error'
  message: string
  /** Session errors carry sessionId+seq; load errors are fatal (no id). */
  sessionId?: string
  seq?: number
}
export interface SttWindowTranscriptMsg {
  type: 'window-transcript'
  sessionId: string
  seq: number
  text: string
  asrMs: number
}
export interface SttTranscriptMsg {
  type: 'transcript'
  text: string
}
export type SttWorkerOutbound =
  | SttLoadProgressMsg
  | SttReadyMsg
  | SttErrorMsg
  | SttWindowTranscriptMsg
  | SttTranscriptMsg
