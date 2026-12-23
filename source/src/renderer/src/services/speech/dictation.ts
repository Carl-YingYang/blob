/**
 * DictationController (v0.5) — the live dictation pipeline.
 *
 * Flow: microphone → continuous raw PCM (recorder, device rate) →
 * rolling 16 kHz windows (band-limited resampler) → serialized Whisper
 * jobs → stable-prefix reconciliation → live visible transcript →
 * explicit Stop → full-utterance final pass → reconcile → auto-send
 * (exactly once) or manual review.
 *
 * Design guarantees:
 * - Words appear WHILE the user speaks (first partial well before Stop).
 * - Partial hypotheses never append duplicated text (word-level
 *   stable-prefix reconciliation in reconcile.ts).
 * - Inference is serialized with bounded backpressure (dropped windows are
 *   re-covered by later windows or the final pass — nothing is lost).
 * - Finalization is idempotent; auto-submit fires exactly once per session
 *   and NEVER for empty/cancelled/failed transcripts.
 * - Stale sessions cannot submit or render anything.
 * - All recorder/STT deps are injected → fully unit-testable.
 */
import { WHISPER_SAMPLE_RATE } from '@shared/constants'
import type { SttLanguage } from '@shared/types'
import { resampleAudio } from './resample'
import { startRecording } from './recorder'
import type { Recorder, RecorderStopResult } from './recorder'
import { EMPTY_TRANSCRIPT, finalizeTranscript, reconcilePartial, transcriptText } from './reconcile'
import type { TranscriptState } from './reconcile'
import { logEvent } from './perfDebug'

export type DictationPhase = 'idle' | 'requesting' | 'recording' | 'finalizing' | 'sending' | 'error'

export interface DictationSnapshot {
  sessionId: string
  phase: DictationPhase
  /** Confirmed words (never rewritten). */
  stable: string
  /** Latest unstable tail (re-rendered in place). */
  pending: string
  durationMs: number
  level: number
  captureMode: 'worklet' | 'script-processor' | null
  /** Text submitted automatically (null until it happens). */
  sentText: string | null
  error: string | null
}

export interface DictationCallbacks {
  /** Snapshot updates for the UI (partial text, level, phase). */
  onUpdate: (snapshot: DictationSnapshot) => void
  /** Fired EXACTLY once per session when auto-send is enabled and valid. */
  onAutoSubmit: (sessionId: string, text: string) => void
  /** Fired when auto-send is off: final text for the editable composer draft. */
  onManualReview: (sessionId: string, text: string) => void
  onError: (sessionId: string, message: string) => void
}

export interface DictationDeps {
  stt: {
    transcribeWindow: (sessionId: string, seq: number, samples: Float32Array) => Promise<string>
    setLanguage: (language: SttLanguage) => void
    load: () => Promise<void>
    isModelReady: () => boolean
  }
  /** Returns false when the Whisper model was never downloaded (no surprise downloads). */
  allowModelUse: () => boolean
  /** Live settings accessors — the user can change them mid-session. */
  language: () => SttLanguage
  autoSend: () => boolean
  silenceDetection: () => boolean
  /** Optional tick override (tests); default TICK_MS. */
  tickMs?: number
  startRecording?: typeof startRecording
  now?: () => number
}

/** New speech required before a partial hypothesis is produced. */
const WINDOW_SEC = 3
/** Hard cap for one window's audio (bounds inference time). */
const MAX_WINDOW_SEC = 8
/** Context carried into the next window so boundaries stay continuous. */
const WINDOW_CONTEXT_SEC = 0.5
/** Scheduler tick. */
const TICK_MS = 350
/** Energy VAD thresholds (device-level RMS before resampling). */
const SILENCE_RMS = 0.015
const MIN_SPEECH_FOR_SILENCE_END = 0.9 // seconds of speech before silence can finalize
const SILENCE_END_MS = 1600

export class DictationController {
  private deps: DictationDeps
  private cb: DictationCallbacks
  private recorder: Recorder | null = null
  private sessionId: string | null = null
  private seq = 0
  private phase: DictationPhase = 'idle'
  private state: TranscriptState = EMPTY_TRANSCRIPT
  /** First raw sample index not yet covered by stable text. */
  private windowStart = 0
  private jobInFlight = false
  private finalized = false
  private submitted = false
  private tickTimer: number | null = null
  private startedAt = 0
  private level = 0
  private speechSeenSec = 0
  private silenceSince = 0
  private firstPartialAt: number | null = null
  private captureMode: 'worklet' | 'script-processor' | null = null
  private snapshot: DictationSnapshot
  /** Level-only updates are throttled so the UI never re-renders per audio block. */
  private lastLevelEmitAt = 0

  constructor(deps: DictationDeps, callbacks: DictationCallbacks) {
    this.deps = deps
    this.cb = callbacks
    this.snapshot = {
      sessionId: '',
      phase: 'idle',
      stable: '',
      pending: '',
      durationMs: 0,
      level: 0,
      captureMode: null,
      sentText: null,
      error: null
    }
  }

  /**
   * Reliable internal clock (v0.5.1 regression fix): deps.now is OPTIONAL —
   * the production wiring in hooks/chat.ts does not supply it, and calling
   * `this.deps.now!()` crashed dictation startup with
   * "TypeError: this.deps.now is not a function". Defaults to Date.now()
   * while keeping injection for unit tests.
   */
  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  get currentSessionId(): string | null {
    return this.sessionId
  }

  private setPhase(phase: DictationPhase, error?: string): void {
    this.phase = phase
    this.emit(error)
  }

  private emit(error?: string, opts?: { levelOnly?: boolean }): void {
    if (!this.sessionId) return
    // Throttle: level meter updates at most ~8/s; text/phase changes always emit.
    if (opts?.levelOnly && this.now() - this.lastLevelEmitAt < 120) return
    if (opts?.levelOnly) this.lastLevelEmitAt = this.now()
    this.snapshot = {
      sessionId: this.sessionId,
      phase: this.phase,
      stable: this.state.stable,
      pending: this.state.pending,
      durationMs: this.startedAt ? Math.max(0, this.now() - this.startedAt) : 0,
      level: this.level,
      captureMode: this.captureMode,
      sentText: this.snapshot.sentText,
      error: error ?? this.snapshot.error
    }
    this.cb.onUpdate(this.snapshot)
  }

  /** Begin a new dictation session. Rejected while one is already active. */
  async start(): Promise<void> {
    if (this.sessionId) return
    const doStart = this.deps.startRecording ?? startRecording
    const sessionId = `dict-${this.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    this.sessionId = sessionId
    this.seq = 0
    this.state = EMPTY_TRANSCRIPT
    this.windowStart = 0
    this.jobInFlight = false
    this.finalized = false
    this.submitted = false
    this.level = 0
    this.speechSeenSec = 0
    this.silenceSince = 0
    this.firstPartialAt = null
    this.snapshot = {
      sessionId,
      phase: 'requesting',
      stable: '',
      pending: '',
      durationMs: 0,
      level: 0,
      captureMode: null,
      sentText: null,
      error: null
    }
    this.cb.onUpdate(this.snapshot)

    let recorder: Recorder
    try {
      recorder = await doStart({
        onLevel: (rms) => {
          this.level = rms
          this.trackSilence(rms)
          this.emit(undefined, { levelOnly: true })
        },
        onDeviceEnded: () => void this.stop('device-ended')
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'MIC_UNKNOWN_ERROR'
      const friendly =
        message === 'MIC_PERMISSION_DENIED'
          ? 'Microphone permission was denied. Enable it in Windows settings, or type instead.'
          : message === 'MIC_DEVICE_MISSING'
            ? 'No microphone was found. You can type instead.'
            : 'Microphone problem: ' + message
      this.setPhase('error', friendly)
      this.cb.onError(sessionId, friendly)
      this.sessionId = null
      return
    }

    if (this.sessionId !== sessionId) return // cancelled while requesting
    this.recorder = recorder
    this.captureMode = recorder.mode
    this.startedAt = this.now()
    this.setPhase('recording')

    // Warm the ASR model in the background — audio accumulates meanwhile.
    void this.ensureModel()

    this.tickTimer = window.setInterval(() => this.tick(), this.deps.tickMs ?? TICK_MS)
  }

  private async ensureModel(): Promise<void> {
    if (this.deps.stt.isModelReady()) return
    if (!this.deps.allowModelUse()) {
      this.setPhase('error', 'The speech model has not been downloaded yet. Open Setup & Health to get it.')
      return
    }
    this.deps.stt.setLanguage(this.deps.language())
    try {
      await this.deps.stt.load()
    } catch {
      /* handled at window time */
    }
  }

  private trackSilence(rms: number): void {
    if (!this.deps.silenceDetection() || this.phase !== 'recording') return
    const now = this.now()
    const recordedSec = (this.recorder?.length ?? 0) / (this.recorder?.sampleRate || 1)
    if (rms >= SILENCE_RMS) {
      this.silenceSince = 0
      this.speechSeenSec = recordedSec
      return
    }
    if (this.silenceSince === 0) {
      this.silenceSince = now
      this.speechSeenSec = recordedSec
      return
    }
    const speechAtSilenceStart = this.speechSeenSec
    const recordedSecNow = recordedSec
    if (
      now - this.silenceSince >= SILENCE_END_MS &&
      speechAtSilenceStart >= MIN_SPEECH_FOR_SILENCE_END &&
      recordedSecNow - speechAtSilenceStart <= 0.6 // silence started right after speech
    ) {
      // Natural end-of-utterance pause → finalize (explicit Stop still exists).
      void this.stop('silence')
    }
  }

  /** Scheduler tick: launch the next rolling window when headroom exists. */
  private tick(): void {
    if (this.phase !== 'recording' || !this.recorder || this.jobInFlight) return
    const rate = this.recorder.sampleRate
    const available = this.recorder.length - this.windowStart
    const availableSec = available / rate
    if (availableSec < WINDOW_SEC) return
    const spanSec = Math.min(availableSec, MAX_WINDOW_SEC)
    const spanSamples = Math.floor(spanSec * rate)
    // Context tail from the previous window keeps boundaries continuous;
    // reconciliation deduplicates the repeated context words.
    const contextSamples = Math.min(this.windowStart, Math.floor(WINDOW_CONTEXT_SEC * rate))
    const raw = this.recorder.range(this.windowStart - contextSamples, this.windowStart + spanSamples)
    const samples = resampleAudio(raw, rate, WHISPER_SAMPLE_RATE)
    const seq = this.seq++
    const t0 = performance.now()
    this.jobInFlight = true
    void this.deps.stt
      .transcribeWindow(this.sessionId!, seq, samples)
      .then((text) => {
        this.jobInFlight = false
        if (this.sessionId === null || this.phase !== 'recording') return // stale/cancelled
        logEvent('stt-window', this.sessionId, performance.now() - t0)
        if (this.firstPartialAt === null && text.trim().length > 0) {
          this.firstPartialAt = this.now()
          logEvent('stt-first-partial', this.sessionId, this.firstPartialAt - this.startedAt)
        }
        const before = splitWordCount(this.state.stable)
        const next = reconcilePartial(this.state, text)
        const confirmed = splitWordCount(next.stable) - before
        this.state = next
        // Advance the window past the confirmed words' share of the span
        // (keep the confirmed tail as context for the next window).
        const hypWords = text.trim().length === 0 ? 1 : text.trim().split(/\s+/).length
        const ratio = Math.max(0, Math.min(0.9, confirmed / hypWords))
        this.windowStart += Math.max(
          Math.floor((spanSec - 0.4) * rate * Math.max(0.35, ratio)),
          Math.floor(0.5 * rate)
        )
        if (this.windowStart > this.recorder!.length) this.windowStart = this.recorder!.length
        this.emit()
      })
      .catch((err: Error) => {
        this.jobInFlight = false
        if (err.message === 'window-dropped-backpressure') return // span re-covered later
        if (this.phase === 'recording') {
          // Keep recording; the final pass will still produce a transcript.
          this.setPhase('recording', `Live transcription hiccup: ${err.message}`)
        }
      })
  }

  /** Explicit Stop (or silence/device end): finalize → reconcile → submit. */
  async stop(_reason: 'manual' | 'silence' | 'device-ended' = 'manual'): Promise<void> {
    const sessionId = this.sessionId
    if (!sessionId || this.finalized) return
    this.finalized = true // idempotent: double-stop is a no-op
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer)
      this.tickTimer = null
    }
    const recorder = this.recorder
    if (!recorder) {
      this.setPhase('error', 'Recording never started.')
      return
    }
    this.setPhase('finalizing')
    let result: RecorderStopResult
    try {
      result = await recorder.stop()
    } catch (err) {
      this.fail(sessionId, `Recording failed: ${err instanceof Error ? err.message : 'unknown'}`)
      return
    }
    this.recorder = null
    const finalizationStart = this.now()

    if (result.samples.length === 0) {
      // Empty recording — never auto-send, never submit.
      this.finishIdle(sessionId)
      this.cb.onError(sessionId, 'The recording was empty — nothing was sent.')
      return
    }

    const samples = resampleAudio(result.samples, result.sampleRate, WHISPER_SAMPLE_RATE)
    try {
      if (!this.deps.stt.isModelReady()) await this.deps.stt.load()
    } catch (err) {
      this.fail(sessionId, `Transcription failed: ${err instanceof Error ? err.message : 'unknown'}`)
      return
    }

    try {
      const seq = this.seq++
      const finalText = await this.deps.stt.transcribeWindow(sessionId, seq, samples)
      if (this.sessionId !== sessionId) return // session replaced meanwhile
      logEvent('stt-finalized', sessionId, this.now() - finalizationStart)
      const before = this.state
      this.state = finalizeTranscript(before, finalText)
      const text = transcriptText(this.state).trim()
      if (text.length === 0) {
        // Whisper produced nothing usable — fall back to the partial view.
        this.state = before
        const fallback = transcriptText(before).trim()
        if (fallback.length === 0) {
          this.finishIdle(sessionId)
          this.cb.onError(sessionId, 'Blob could not hear anything — nothing was sent.')
          return
        }
        this.deliver(sessionId, fallback)
        return
      }
      this.deliver(sessionId, text)
    } catch (err) {
      // Final pass failed: use the best partial view rather than losing speech.
      const fallback = transcriptText(this.state).trim()
      if (fallback.length > 0) {
        this.deliver(sessionId, fallback)
        return
      }
      this.fail(sessionId, `Transcription failed: ${err instanceof Error ? err.message : 'unknown'}`)
    }
  }

  private deliver(sessionId: string, text: string): void {
    if (this.deps.autoSend()) {
      if (this.submitted) return // exactly once per session
      this.submitted = true
      this.setPhase('sending')
      this.snapshot = { ...this.snapshot, sentText: text }
      this.cb.onAutoSubmit(sessionId, text)
      this.finishIdle(sessionId)
    } else {
      this.cb.onManualReview(sessionId, text)
      this.finishIdle(sessionId)
    }
  }

  private finishIdle(sessionId: string): void {
    if (this.sessionId !== sessionId) return
    this.setPhase('idle')
    this.sessionId = null
    this.recorder = null
  }

  private fail(sessionId: string, message: string): void {
    if (this.sessionId !== sessionId) return
    this.setPhase('error', message)
    this.cb.onError(sessionId, message)
    // Error state is displayed; session becomes inert (never submits).
    this.sessionId = null
    this.recorder?.cancel()
    this.recorder = null
  }

  /** Cancel: discard everything, release the mic, never submit. */
  cancel(): void {
    const sessionId = this.sessionId
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer)
      this.tickTimer = null
    }
    if (!sessionId) return
    this.finalized = true
    this.submitted = true // belt & braces: cancelled sessions can never submit
    this.recorder?.cancel()
    this.recorder = null
    this.sessionId = null
    this.phase = 'idle'
    this.emit()
    this.state = EMPTY_TRANSCRIPT
  }
}

function splitWordCount(text: string): number {
  const t = text.trim()
  return t.length === 0 ? 0 : t.split(/\s+/).length
}
