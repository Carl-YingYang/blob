import { useEffect, useState } from 'react'
import { store } from '../store'
import { MODEL_LIMITS_NOTE } from '@shared/constants'
import type { ChatMessage } from '@shared/types'
import { ChatList } from '../components/Chat/ChatList'
import { Composer } from '../components/Chat/Composer'
import { TranscriptReviewInline } from '../components/Chat/TranscriptReview'
import { useChat, getStt, getTts } from '../hooks/chat'
import { useFace } from '../hooks/face'
import { BlobFace } from '../components/BlobFace/BlobFace'
import { describeProviderStatus } from '@shared/providerStatus'

/**
 * Main conversation screen (v0.5).
 * Dark, minimal, focused: the Blob companion with an HONEST status line for
 * the active provider, the streamed response as hero content, live dictation
 * in the composer, and per-message Read Aloud. Thinking (text) and speaking
 * (audio) remain independent signals.
 */
export default function ChatScreen(): React.JSX.Element {
  const [, render] = useState(0)
  const chat = useChat()
  const face = useFace()

  useEffect(() => store.subscribe(() => render((n) => n + 1)), [])

  // Restore a saved conversation only when the user enabled it.
  useEffect(() => {
    const s = store.get().settings
    if (s?.rememberConversations && store.get().messages.length === 0) {
      void window.blob.loadConversation().then((saved) => {
        if (saved && store.get().messages.length === 0) store.set({ messages: saved.messages })
      })
    }
  }, [])

  // Cloud credential statuses for an honest provider readiness line.
  useEffect(() => {
    const refresh = (): void => {
      const s = store.get().settings
      if (s?.backend === 'cloud') {
        void window.blob.cloudCredentialStatus(s.cloudProvider).then((creds) => {
          store.set({ cloudCredentials: creds })
        })
      }
    }
    refresh()
    const unsub = store.subscribe(() => {
      if (store.get().settings?.backend === 'cloud' && store.get().cloudCredentials === null) refresh()
    })
    return unsub
  }, [])

  const messages: ChatMessage[] = store.get().messages
  const busy = store.get().activeRequestId !== null
  const micPhase = store.get().micPhase
  const transcript = store.get().transcript
  const settings = store.get().settings
  const context = store.get().context
  const llm = store.get().llm
  const paused = store.get().paused
  const speechGenerating = store.get().speechGenerating
  const speechPlaying = store.get().speechPlaying
  const speechPaused = store.get().speechPaused
  const speakingMessageId = store.get().speakingMessageId
  const dictation = store.get().dictation
  const hasError = store.get().error !== null || store.get().micError !== null

  // Provider-aware readiness (fixes the misleading "no brain yet" while on cloud AI).
  const provider = describeProviderStatus({
    settings,
    llm,
    cloudCredentials: store.get().cloudCredentials
  })

  type StatusKey = 'idle' | 'thinking' | 'voice' | 'speaking' | 'listening' | 'paused' | 'offline' | 'error'
  let statusKey: StatusKey = 'idle'
  let statusLabel = provider.label
  if (paused) {
    statusKey = 'paused'
    statusLabel = 'Paused. Open the tray menu to resume.'
  } else if (hasError) {
    statusKey = 'error'
    statusLabel = 'Something went wrong — check the message below.'
  } else if (micPhase === 'recording' || micPhase === 'listening' || micPhase === 'requesting') {
    statusKey = 'listening'
    statusLabel = 'Listening…'
  } else if (micPhase === 'transcribing') {
    statusKey = 'listening'
    statusLabel = 'Finalizing transcript…'
  } else if (dictation?.phase === 'sending') {
    statusKey = 'listening'
    statusLabel = 'Sending dictated message…'
  } else if (speechPlaying) {
    statusKey = 'speaking'
    statusLabel = 'Speaking…'
  } else if (speechGenerating || busy) {
    statusKey = busy ? 'thinking' : 'voice'
    statusLabel = busy ? 'Thinking…' : 'Generating voice…'
  } else if (face === 'sleepy') {
    statusLabel = 'Zzz… say something!'
  }

  const voiceReady = getTts().isModelReady()
  const sttReady = getStt().isModelReady()

  return (
    <div className="companion-chat">
      {/* 1. Companion area */}
      <div className="cc-companion">
        <BlobFace state={face} size={86} />
        <div className={`cc-status cc-${statusKey}`} title={provider.detail}>
          <span className="cc-status-dot" aria-hidden />
          <span>{statusLabel}</span>
          {speechPlaying && (
            <span className="cc-speaking-indicator" aria-hidden>
              <i />
              <i />
              <i />
            </span>
          )}
        </div>
      </div>

      {/* 2. Response area — the streamed reply is the hero content */}
      <div className="cc-response">
        <ChatList
          messages={messages}
          statusLabel={messages.length === 0 ? statusLabel : undefined}
          speakingMessageId={speakingMessageId}
          speechPaused={speechPaused}
          onReadAloud={(id) => void chat.readAloud(id)}
          onPauseSpeech={() => void chat.pauseSpeech()}
          onResumeSpeech={() => void chat.resumeSpeech()}
          onStopSpeech={chat.stopSpeech}
        />
        {micPhase === 'transcript-ready' && transcript !== null && (
          <TranscriptReviewInline
            text={transcript}
            onChange={(t) => store.set({ transcript: t })}
            onSend={chat.sendTranscript}
            onDiscard={chat.discardTranscript}
          />
        )}
        {store.get().micError && (
          <div className="cc-error">
            <span className="msg error">{store.get().micError}</span>
          </div>
        )}
        {store.get().error && (
          <div className="cc-error">
            <span className="msg error">{store.get().error}</span>
          </div>
        )}
      </div>

      {/* 3. Composer — mic Stop ≠ chat Stop (v0.5 fix) */}
      <Composer
        settings={settings}
        micPhase={micPhase}
        busy={busy || speechPlaying}
        context={context}
        dictation={dictation}
        onSend={(t) => void chat.send(t)}
        onChatStop={chat.stop}
        onMicStart={() => void chat.startDictation()}
        onMicStop={chat.finishRecording}
        onMicCancel={chat.cancelRecording}
        onRemoveContext={() => void window.blob.clearContext()}
      />

      {/* 4. Minimal footer actions */}
      <div className="cc-footer">
        <button className="cc-ghost" onClick={chat.retry} disabled={busy || messages.length === 0}>
          Retry
        </button>
        <button className="cc-ghost" onClick={() => void window.blob.refreshContext()}>
          Refresh context
        </button>
        <button className="cc-ghost" onClick={chat.clear} disabled={messages.length === 0}>
          Clear
        </button>
        <span className="cc-modes" title={paused ? 'Paused' : 'Voice and ear readiness'}>
          {voiceReady ? '🗣' : '🔇'} {sttReady ? '👂' : '·'}
        </span>
        <span className="cc-note">{MODEL_LIMITS_NOTE}</span>
      </div>
    </div>
  )
}
