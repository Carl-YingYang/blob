/**
 * useChat — the shared chat controller used by BOTH the dashboard Chat tab
 * and the compact notch. Streaming, Stop, Retry, Clear, live dictation,
 * transcript review, Read Aloud.
 * Module-level singletons keep one STT + one TTS engine per window.
 *
 * v0.5:
 * - Per-request SERIALIZED speech feed: every chunk passes through a promise
 *   chain so text order is preserved even while the model is still loading;
 *   finish-before-start is preserved by the engine's request records.
 * - Provider-aware RAM gate: the local-LLM memory term only applies when
 *   built-in AI is actually the active backend (not with cloud providers).
 * - Live dictation via DictationController (rolling windows, stabilization,
 *   auto-submit with exactly-once semantics, cancel-safe).
 * - Read Aloud / pause / resume / stop via the shared engine.
 */
import { useCallback, useRef } from 'react'
import { store, setCompanionState, syncCompanionForSpeech, newRequestId, isJokeReply } from '../store'
import { SpeechToText } from '../services/speech/SpeechToText'
import { TextToSpeech } from '../services/speech/TextToSpeech'
import { DictationController } from '../services/speech/dictation'
import type { DictationSnapshot } from '../services/speech/dictation'
import { decideVoiceLoad } from '@shared/constants'
import { logEvent } from '../services/speech/perfDebug'
import type { ChatMessage } from '@shared/types'

let stt: SpeechToText | null = null
let tts: TextToSpeech | null = null
let ttsConfigured = false
let dictation: DictationController | null = null
/** Dictation auto-submit calls the CURRENT hook's send — wired by useChat. */
const sendRef: { current: ((text: string) => Promise<void>) | null } = { current: null }
/** Per-request serialized feed chains (chunk order preserved). */
const speechFeeds = new Map<string, Promise<void>>()
/** When each request was sent — used for the first-token perf event. */
const sentAt = new Map<string, number>()

export function getStt(): SpeechToText {
  stt ??= new SpeechToText()
  return stt
}

export function getTts(): TextToSpeech {
  tts ??= new TextToSpeech()
  if (!ttsConfigured) {
    ttsConfigured = true
    tts.configure({
      onSpeechSignals: (generating, playing) => {
        store.set({ speechGenerating: generating, speechPlaying: playing })
        syncCompanionForSpeech()
      },
      onPausedChange: (paused) => store.set({ speechPaused: paused }),
      onActiveMessage: (messageId) => store.set({ speakingMessageId: messageId }),
      onSessionError: (_requestId, message) => {
        // The full assistant text stays visible; surface a useful error.
        store.set({ error: `Speech failed: ${message}` })
      },
      onAudioIssue: (_requestId, reason, message) => {
        store.set({ error: `Audio (${reason}): ${message}` })
      }
    })
  }
  return tts
}

function getDictation(): DictationController {
  if (!dictation) {
    dictation = new DictationController(
      {
        stt: {
          transcribeWindow: (sessionId, seq, samples) => getStt().transcribeWindow(sessionId, seq, samples),
          setLanguage: (lang) => getStt().setLanguage(lang),
          load: () => getStt().load(),
          isModelReady: () => getStt().isModelReady()
        },
        allowModelUse: () => store.get().settings?.whisperDownloaded === true,
        language: () => store.get().settings?.sttLanguage ?? 'auto',
        autoSend: () => store.get().settings?.autoSendTranscript ?? true,
        silenceDetection: () => store.get().settings?.silenceDetection ?? false
      },
      {
        onUpdate: (snapshot: DictationSnapshot) => store.set({ dictation: snapshot }),
        onAutoSubmit: (sessionId, text) => {
          // Auto-send fires exactly once per session (controller guarantees).
          if (store.get().activeRequestId !== null) {
            // Chat is busy — never queue a duplicate; fall back to review.
            store.set({ transcript: text, micPhase: 'transcript-ready' })
            setCompanionState('transcript-ready')
            return
          }
          logEvent('dictation-auto-submit', sessionId, 0)
          void sendRef.current?.(text)
        },
        onManualReview: (sessionId, text) => {
          void sessionId
          store.set({ transcript: text, micPhase: 'transcript-ready' })
          setCompanionState('transcript-ready')
        },
        onError: (_sessionId, message) => {
          store.set({ micError: message })
        }
      }
    )
  }
  return dictation
}

/** Stop everything: generation, playback, recording. Used by Pause too. */
export function stopEverything(): void {
  dictation?.cancel()
  if (store.get().dictation) store.set({ dictation: null })
  const active = store.get().activeRequestId
  if (active) void window.blob.cancelChat(active)
  getTts().stopPlayback()
  store.set({ speaking: false, micPhase: 'ready', transcript: null })
  setCompanionState('idle')
}

/** The local-LLM memory term only applies when built-in AI is ACTIVE. */
function activeLlmLoaded(): boolean {
  const s = store.get()
  if (s.settings?.backend === 'cloud') return false // cloud inference, nothing local resident
  return s.llm?.state === 'ready'
}

/**
 * RAM safety gate (once per response). Returns false when the voice must not
 * load; the reply continues as text and the user is told why.
 */
async function voiceLoadGate(_requestId: string): Promise<boolean> {
  try {
    const hw = await window.blob.hardwareInfo()
    const decision = decideVoiceLoad({
      totalMemGB: hw.totalMemGB,
      freeMemGB: hw.freeMemGB,
      llmLoaded: activeLlmLoaded()
    })
    if (decision === 'block') {
      store.set({
        error:
          'Not enough free memory to load the voice right now — speech is skipped for this reply. The text response continues; try again later or use a smaller model.'
      })
      return false
    }
    if (decision === 'warn') store.set({ ramWarned: true })
  } catch {
    /* hardware info unavailable — try anyway */
  }
  return true
}

/**
 * Feed one incoming assistant chunk to the streaming speech session —
 * SERIALIZED per request so chunk order is preserved even when the model
 * load is still in flight. Never awaited by the text path.
 */
function enqueueSpeechFeed(requestId: string, content: string): void {
  const prev = speechFeeds.get(requestId) ?? Promise.resolve()
  const next = prev
    .then(() => feedSpeech(requestId, content))
    .catch(() => undefined)
  speechFeeds.set(requestId, next)
}

/** End-of-response flush — runs AFTER every queued feed step of the request. */
function enqueueSpeechFinish(requestId: string): void {
  const prev = speechFeeds.get(requestId) ?? Promise.resolve()
  const next = prev
    .then(() => {
      getTts().finishStream(requestId)
      speechFeeds.delete(requestId)
    })
    .catch(() => {
      speechFeeds.delete(requestId)
    })
  speechFeeds.set(requestId, next)
}

async function feedSpeech(requestId: string, content: string): Promise<void> {
  const settings = store.get().settings
  if (!settings?.ttsEnabled || content.length === 0) return
  const engine = getTts()
  if (!engine.isModelReady()) {
    // Only (re)load when the user already consented to the model download;
    // otherwise keep text-only and let the UI show the voice-not-ready state.
    if (!settings.kokoroDownloaded) return
    try {
      await engine.load()
    } catch {
      return
    }
  }
  try {
    if (!engine.isStreaming(requestId)) {
      if (store.get().activeRequestId !== requestId) return // response changed meanwhile
      if (!(await voiceLoadGate(requestId))) return
      await engine.startStream(requestId, settings.ttsVoice ?? 'af_heart', settings.speechRate ?? 1)
    }
    engine.pushText(requestId, content)
  } catch (err) {
    store.set({ error: `Speech failed: ${err instanceof Error ? err.message : 'unknown error'}` })
  }
}

/**
 * Subscribe once (App-level) to chat chunks from main. Patches the message
 * list, feeds the speech stream live (serialized), saves history, and
 * reports completion. Only the window that SENT the request drives speech
 * (the notch mirrors the same events — this prevents double audio).
 */
export function wireChatChunks(onReplyDone?: (requestId: string, joke: boolean) => void): () => void {
  return window.blob.onChatChunk((p) => {
    const ownsRequest = store.get().activeRequestId === p.requestId
    if (p.error) {
      if (ownsRequest) getTts().stopPlayback()
      store.set({
        messages: store
          .get()
          .messages.map((m) => (m.id === p.requestId ? { ...m, streaming: false, error: p.error } : m)),
        activeRequestId: null
      })
      setCompanionState('error')
      return
    }
    if (p.content.length > 0) {
      const sent = sentAt.get(p.requestId)
      if (sent !== undefined) {
        logEvent('llm-first-token', p.requestId, Date.now() - sent)
        sentAt.delete(p.requestId)
      }
      store.set({
        messages: store
          .get()
          .messages.map((m) => (m.id === p.requestId ? { ...m, content: m.content + p.content } : m))
      })
      if (ownsRequest) enqueueSpeechFeed(p.requestId, p.content)
    }
    if (p.done) {
      store.set({
        messages: store
          .get()
          .messages.map((m) => (m.id === p.requestId ? { ...m, streaming: false } : m)),
        activeRequestId: null
      })
      if (ownsRequest) enqueueSpeechFinish(p.requestId)
      const s = store.get().settings
      if (s?.rememberConversations) {
        void window.blob.saveConversation(store.get().messages.filter((m) => !m.streaming && !m.error))
      }
      const finished = store.get().messages.find((m) => m.id === p.requestId)
      onReplyDone?.(p.requestId, Boolean(finished && isJokeReply(finished.content)))
    }
  })
}

export interface ChatController {
  send: (text: string, replaceHistory?: ChatMessage[]) => Promise<void>
  /** Stop the CURRENT AI RESPONSE (never touches the microphone). */
  stop: () => void
  retry: () => void
  clear: () => void
  /** Microphone lifecycle — separate from chat Stop (v0.5 bug fix). */
  startDictation: () => Promise<void>
  /** Stop recording and finalize transcription (auto-sends when enabled). */
  finishRecording: () => void
  /** Cancel the active recording; never submits. */
  cancelRecording: () => void
  toggleMic: () => Promise<void>
  finishRecordingTranscript: () => void
  sendTranscript: () => void
  discardTranscript: () => void
  /** Read Aloud controls (shared engine, per-message). */
  readAloud: (messageId: string) => Promise<void>
  pauseSpeech: () => Promise<void>
  resumeSpeech: () => Promise<void>
  stopSpeech: () => void
}

export function useChat(): ChatController {
  const finishRecordingRef = useRef<() => void>(() => undefined)

  const send = useCallback(async (text: string, replaceHistory?: ChatMessage[]): Promise<void> => {
    const trimmed = text.trim()
    if (trimmed.length === 0 || store.get().activeRequestId) return
    // Audio unlock MUST happen inside the user-gesture call stack (Chromium
    // autoplay policy) — before the async response begins.
    void getTts().prepareAudioFromGesture()
    const requestId = newRequestId()
    sentAt.set(requestId, Date.now())
    const base = replaceHistory ?? store.get().messages
    const userMsg: ChatMessage = { id: requestId + '-u', role: 'user', content: trimmed }
    const assistantMsg: ChatMessage = { id: requestId, role: 'assistant', content: '', streaming: true }
    store.set({ messages: [...base, userMsg, assistantMsg], activeRequestId: requestId, error: null })
    setCompanionState('thinking')
    await window.blob.chat(
      requestId,
      trimmed,
      [...base, userMsg].map((m) => ({ id: m.id, role: m.role, content: m.content }))
    )
  }, [])

  const stop = useCallback((): void => {
    const active = store.get().activeRequestId
    if (active) void window.blob.cancelChat(active)
    // Cancels the RESPONSE speech session AND playback immediately; stale
    // chunks are dropped by request id. The microphone is NOT touched.
    getTts().stopPlayback()
    store.set({ speaking: false, speechGenerating: false, speechPlaying: false })
  }, [])

  const retry = useCallback((): void => {
    const messages = store.get().messages
    const lastUser = [...messages].reverse().find((m) => m.role === 'user')
    if (!lastUser) return
    const idx = messages.findIndex((m) => m.id === lastUser.id)
    void send(lastUser.content, messages.slice(0, idx))
  }, [send])

  const clear = useCallback((): void => {
    stop()
    dictation?.cancel()
    store.set({ messages: [], error: null, transcript: null, micPhase: 'ready', dictation: null })
    setCompanionState('idle')
    void window.blob.deleteConversation().catch(() => undefined)
  }, [stop])

  const startDictation = useCallback(async (): Promise<void> => {
    const settings = store.get().settings
    if (!settings?.voiceEnabled) {
      store.set({
        micError: 'Microphone input is disabled — enable it in Settings → Voice.'
      })
      return
    }
    store.set({ micError: null, transcript: null, micPhase: 'requesting' })
    setCompanionState('listening')
    await getDictation().start()
  }, [])

  const finishRecording = useCallback((): void => {
    // Finalize dictation (final full pass → auto-send or review). NOT the
    // chat stop handler — this was the v0.4 wiring bug.
    const controller = getDictation()
    if (controller.currentSessionId) void controller.stop('manual')
    else store.set({ micPhase: 'ready' })
  }, [])

  const cancelRecording = useCallback((): void => {
    dictation?.cancel()
    store.set({ transcript: null, micPhase: 'ready', dictation: null })
    setCompanionState('idle')
  }, [])

  const toggleMic = useCallback(async (): Promise<void> => {
    const controller = getDictation()
    if (controller.currentSessionId) finishRecording()
    else await startDictation()
  }, [finishRecording, startDictation])

  const finishRecordingTranscript = useCallback((): void => {
    const text = store.get().transcript ?? ''
    store.set({ transcript: null, micPhase: 'ready' })
    setCompanionState('idle')
    void send(text)
  }, [send])

  const sendTranscript = finishRecordingTranscript

  const discardTranscript = useCallback((): void => {
    store.set({ transcript: null, micPhase: 'ready' })
    setCompanionState('idle')
  }, [])

  const readAloud = useCallback(async (messageId: string): Promise<void> => {
    const settings = store.get().settings
    const message = store.get().messages.find((m) => m.id === messageId)
    if (!settings || !message?.content) return
    try {
      await getTts().prepareAudioFromGesture()
      await getTts().readAloud(messageId, message.content, settings.ttsVoice ?? 'af_heart', settings.speechRate ?? 1)
    } catch (err) {
      store.set({ error: `Speech failed: ${err instanceof Error ? err.message : 'unknown error'}` })
    }
  }, [])

  const pauseSpeech = useCallback(async (): Promise<void> => {
    await getTts().pausePlayback()
  }, [])

  const resumeSpeech = useCallback(async (): Promise<void> => {
    await getTts().resumePlayback()
  }, [])

  const stopSpeech = useCallback((): void => {
    getTts().stopPlayback()
  }, [])

  finishRecordingRef.current = finishRecording
  sendRef.current = send

  return {
    send,
    stop,
    retry,
    clear,
    startDictation,
    finishRecording,
    cancelRecording,
    toggleMic,
    finishRecordingTranscript,
    sendTranscript,
    discardTranscript,
    readAloud,
    pauseSpeech,
    resumeSpeech,
    stopSpeech
  }
}
