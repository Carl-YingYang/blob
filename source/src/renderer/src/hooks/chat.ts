/**
 * useChat — the shared chat controller used by BOTH the dashboard Chat tab
 * and the compact notch. Streaming, Stop, Retry, Clear, transcript review.
 * Module-level singletons keep one recorder + one speech engine per window.
 *
 * v0.4 live voice: assistant text chunks are fed to a streaming speech
 * session WHILE the reply is still generating, so the first sentence starts
 * speaking long before the full response finishes. Speech never blocks the
 * text path (feeding is fire-and-forget; backpressure lives in the engine).
 */
import { useCallback, useRef } from 'react'
import { store, setCompanionState, syncCompanionForSpeech, newRequestId, isJokeReply } from '../store'
import { SpeechToText } from '../services/speech/SpeechToText'
import { TextToSpeech } from '../services/speech/TextToSpeech'
import { startRecording } from '../services/speech/recorder'
import { decideVoiceLoad } from '@shared/constants'
import { logEvent } from '../services/speech/perfDebug'
import type { ChatMessage } from '@shared/types'
import type { Recorder } from '../services/speech/recorder'

let stt: SpeechToText | null = null
let tts: TextToSpeech | null = null
let ttsConfigured = false
const recorderRef: { current: Recorder | null } = { current: null }
const autoStopRef: { current: number | null } = { current: null }
/** Requests whose voice was refused by the RAM gate (skip re-checking). */
const speechBlockedRequests = new Set<string>()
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
      onSessionError: (_requestId, message) => {
        // The full assistant text stays visible; surface a useful error.
        store.set({ error: `Speech failed: ${message}` })
      }
    })
  }
  return tts
}

/** Stop everything: generation, playback, recording. Used by Pause too. */
export function stopEverything(): void {
  recorderRef.current?.cancel()
  recorderRef.current = null
  if (autoStopRef.current) window.clearTimeout(autoStopRef.current)
  autoStopRef.current = null
  const active = store.get().activeRequestId
  if (active) void window.blob.cancelChat(active)
  getTts().stopPlayback()
  store.set({ speaking: false, micPhase: 'ready' })
  setCompanionState('idle')
}

/**
 * RAM safety gate (once per response). Returns false when the voice must not
 * load; the reply continues as text.
 */
async function voiceLoadGate(requestId: string): Promise<boolean> {
  if (speechBlockedRequests.has(requestId)) return false
  try {
    const hw = await window.blob.hardwareInfo()
    const decision = decideVoiceLoad({
      totalMemGB: hw.totalMemGB,
      freeMemGB: hw.freeMemGB,
      llmLoaded: store.get().llm?.state === 'ready'
    })
    if (decision === 'block') {
      speechBlockedRequests.add(requestId)
      if (speechBlockedRequests.size > 64) speechBlockedRequests.clear()
      store.set({
        error:
          'Not enough free memory to load the voice right now. The reply is shown as text; try again later or use a smaller model.'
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
 * Feed one incoming assistant chunk to the streaming speech session.
 * NEVER awaited by the text path — a slow TTS cannot delay text rendering.
 */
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
      if (!(await voiceLoadGate(requestId))) return
      if (store.get().activeRequestId !== requestId) return // response changed meanwhile
      await engine.startStream(requestId, settings.ttsVoice ?? 'af_heart', settings.speechRate ?? 1)
    }
    engine.pushText(requestId, content)
  } catch (err) {
    store.set({ error: `Speech failed: ${err instanceof Error ? err.message : 'unknown error'}` })
  }
}

/** End-of-response flush: let the worker synthesize the final partial sentence. */
function finishSpeech(requestId: string): void {
  getTts().finishStream(requestId)
}

/**
 * Subscribe once (App-level) to chat chunks from main. Patches the message
 * list, feeds the speech stream live, saves history, and reports completion.
 * Only the window that SENT the request drives speech (the notch mirrors the
 * same events — this prevents double audio).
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
      if (ownsRequest) void feedSpeech(p.requestId, p.content)
    }
    if (p.done) {
      store.set({
        messages: store
          .get()
          .messages.map((m) => (m.id === p.requestId ? { ...m, streaming: false } : m)),
        activeRequestId: null
      })
      if (ownsRequest) finishSpeech(p.requestId)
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
  stop: () => void
  retry: () => void
  clear: () => void
  finishRecording: () => void
  sendTranscript: () => void
  discardTranscript: () => void
  toggleMic: () => Promise<void>
}

export function useChat(): ChatController {
  const finishRecordingRef = useRef<() => void>(() => undefined)

  const send = useCallback(async (text: string, replaceHistory?: ChatMessage[]): Promise<void> => {
    const trimmed = text.trim()
    if (trimmed.length === 0 || store.get().activeRequestId) return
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
    // Cancels streaming speech AND playback immediately; stale chunks are
    // dropped by request id.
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
    store.set({ messages: [], error: null, transcript: null, micPhase: 'ready' })
    setCompanionState('idle')
    void window.blob.deleteConversation().catch(() => undefined)
  }, [stop])

  const startVoiceCapture = useCallback(async (): Promise<void> => {
    store.set({ micError: null, transcript: null })
    setCompanionState('listening')
    store.set({ micPhase: 'requesting' })
    try {
      const recorder = await startRecording()
      recorderRef.current = recorder
      store.set({ micPhase: 'recording' })
      setCompanionState('recording')
      autoStopRef.current = window.setTimeout(() => finishRecordingRef.current(), 45_000)
    } catch (err) {
      const name = err instanceof Error ? err.name : ''
      const missing = name === 'NotFoundError' || name === 'OverconstrainedError'
      store.set({
        micPhase: 'error',
        micError: missing
          ? 'No microphone was found. You can type instead.'
          : 'Microphone permission was denied. Enable it in Windows settings, or type instead.'
      })
      void window.blob.reportMic(false)
      setCompanionState('idle')
    }
  }, [])

  const finishRecording = useCallback((): void => {
    if (autoStopRef.current) window.clearTimeout(autoStopRef.current)
    autoStopRef.current = null
    const recorder = recorderRef.current
    recorderRef.current = null
    if (!recorder) return
    store.set({ micPhase: 'transcribing' })
    setCompanionState('transcribing')
    void recorder
      .stop()
      .then(async ({ samples }) => {
        if (samples.length === 0) {
          store.set({ micPhase: 'error', micError: 'The recording was empty. Try again.' })
          store.set({ companionState: 'idle' })
          return
        }
        const engine = getStt()
        try {
          const text = await engine.transcribe(samples)
          if (text.length === 0) {
            store.set({ micPhase: 'error', micError: 'Blob could not hear anything. Try again or type instead.' })
            store.set({ companionState: 'idle' })
            return
          }
          void window.blob.reportMic(true)
          const settings = store.get().settings
          if (settings?.autoSendTranscript) {
            store.set({ micPhase: 'ready' })
            void send(text)
          } else {
            store.set({ micPhase: 'transcript-ready', transcript: text })
            setCompanionState('transcript-ready')
          }
        } catch (err) {
          store.set({
            micPhase: 'error',
            micError: `Transcription failed: ${err instanceof Error ? err.message : 'unknown error'}`
          })
          store.set({ companionState: 'idle' })
        }
      })
      .catch(() => {
        store.set({ micPhase: 'ready' })
        store.set({ companionState: 'idle' })
      })
  }, [send])

  finishRecordingRef.current = finishRecording

  const sendTranscript = useCallback((): void => {
    const text = store.get().transcript ?? ''
    store.set({ transcript: null, micPhase: 'ready' })
    setCompanionState('idle')
    void send(text)
  }, [send])

  const discardTranscript = useCallback((): void => {
    store.set({ transcript: null, micPhase: 'ready' })
    setCompanionState('idle')
  }, [])

  const toggleMic = useCallback(async (): Promise<void> => {
    const phase = store.get().micPhase
    if (phase === 'ready' || phase === 'transcript-ready' || phase === 'error') {
      await startVoiceCapture()
    } else {
      finishRecordingRef.current()
    }
  }, [startVoiceCapture])

  return { send, stop, retry, clear, finishRecording, sendTranscript, discardTranscript, toggleMic }
}
