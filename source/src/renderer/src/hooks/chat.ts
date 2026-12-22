/**
 * useChat — the shared chat controller used by BOTH the dashboard Chat tab
 * and the compact notch. Streaming, Stop, Retry, Clear, transcript review.
 * Module-level singletons keep one recorder + one speech engine per window.
 */
import { useCallback, useRef } from 'react'
import { store, setCompanionState, newRequestId, isJokeReply } from '../store'
import { SpeechToText } from '../services/speech/SpeechToText'
import { TextToSpeech } from '../services/speech/TextToSpeech'
import { startRecording } from '../services/speech/recorder'
import { decideVoiceLoad } from '@shared/constants'
import type { ChatMessage } from '@shared/types'
import type { Recorder } from '../services/speech/recorder'

let stt: SpeechToText | null = null
let tts: TextToSpeech | null = null
const recorderRef: { current: Recorder | null } = { current: null }
const autoStopRef: { current: number | null } = { current: null }

export function getStt(): SpeechToText {
  stt ??= new SpeechToText()
  return stt
}

export function getTts(): TextToSpeech {
  tts ??= new TextToSpeech()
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

/** Speak a finished reply (RAM-gated). Falls back to text-only politely. */
export async function speakReply(requestId: string): Promise<void> {
  const settings = store.get().settings
  const message = store.get().messages.find((m) => m.id === requestId)
  if (!settings?.ttsEnabled || !message?.content) {
    setCompanionState('idle')
    return
  }
  try {
    const hw = await window.blob.hardwareInfo()
    const decision = decideVoiceLoad({
      totalMemGB: hw.totalMemGB,
      freeMemGB: hw.freeMemGB,
      llmLoaded: store.get().llm?.state === 'ready'
    })
    if (decision === 'block') {
      store.set({
        error:
          'Not enough free memory to load the voice right now. The reply is shown as text; try again later or use a smaller model.'
      })
      setCompanionState('idle')
      return
    }
    if (decision === 'warn') store.set({ ramWarned: true })
  } catch {
    /* hardware info unavailable — try anyway */
  }
  const engine = getTts()
  if (!engine.isModelReady()) {
    setCompanionState('idle')
    return
  }
  setCompanionState('speaking')
  store.set({ speaking: true })
  try {
    const voice = settings.ttsVoice ?? 'af_heart'
    await engine.speak(message.content, voice, settings.speechRate, requestId)
  } catch (err) {
    store.set({ error: `Speech failed: ${err instanceof Error ? err.message : 'unknown error'}` })
  } finally {
    store.set({ speaking: false })
    setCompanionState('idle')
  }
}

/**
 * Subscribe once (App-level) to chat chunks from main. Patches the message
 * list, detects jokes (laughing face), saves history, and hands the final
 * reply to onReplyDone for speech.
 */
export function wireChatChunks(onReplyDone?: (requestId: string, joke: boolean) => void): () => void {
  return window.blob.onChatChunk((p) => {
    if (p.error) {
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
      store.set({
        messages: store
          .get()
          .messages.map((m) => (m.id === p.requestId ? { ...m, content: m.content + p.content } : m))
      })
    }
    if (p.done) {
      store.set({
        messages: store
          .get()
          .messages.map((m) => (m.id === p.requestId ? { ...m, streaming: false } : m)),
        activeRequestId: null
      })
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
    getTts().stopPlayback()
    store.set({ speaking: false })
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
