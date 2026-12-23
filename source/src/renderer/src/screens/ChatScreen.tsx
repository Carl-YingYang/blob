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

/**
 * Main conversation screen (v0.4 clean redesign).
 * Dark, minimal, focused: the Blob companion up top with one honest status
 * line, the progressively-streamed response as the hero content, one composer.
 * No cluttered cards; thinking (text) and speaking (audio) are independent.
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
  const hasError = store.get().error !== null || store.get().micError !== null

  type StatusKey = 'idle' | 'thinking' | 'voice' | 'speaking' | 'listening' | 'paused' | 'offline' | 'error'
  let statusKey: StatusKey = 'idle'
  let statusLabel = 'Idle — say hi to your buddy.'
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
    statusLabel = 'Transcribing…'
  } else if (llm && !llm.fileExists) {
    statusKey = 'offline'
    statusLabel = 'Blob has no brain yet — open Setup & Health.'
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
        <div className={`cc-status cc-${statusKey}`}>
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
        <ChatList messages={messages} statusLabel={messages.length === 0 ? statusLabel : undefined} />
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

      {/* 3. Composer */}
      <Composer
        settings={settings}
        micPhase={micPhase}
        busy={busy || speechPlaying}
        context={context}
        onSend={(t) => void chat.send(t)}
        onStop={chat.stop}
        onMic={() => void chat.toggleMic()}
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
