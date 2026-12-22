import { useEffect, useState } from 'react'
import { store } from '../store'
import { MODEL_LIMITS_NOTE } from '@shared/constants'
import type { ChatMessage } from '@shared/types'
import { ChatList } from '../components/Chat/ChatList'
import { Composer } from '../components/Chat/Composer'
import { TranscriptReviewInline } from '../components/Chat/TranscriptReview'
import { useChat } from '../hooks/chat'
import { getStt, getTts } from '../hooks/chat'

export default function ChatScreen(): React.JSX.Element {
  const [, render] = useState(0)
  const chat = useChat()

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

  const statusLabel = paused
    ? 'Blob is paused. Open the tray menu to resume.'
    : llm && !llm.fileExists
      ? 'Blob has no brain yet — open Setup & Health and press the big button.'
      : busy
        ? 'Blob is thinking…'
        : 'Say hi to your buddy. You can joke around!'

  return (
    <div className="chat-wrap">
      <div className="card" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <ChatList messages={messages} statusLabel={statusLabel} />
        {micPhase === 'transcript-ready' && transcript !== null && (
          <TranscriptReviewInline
            text={transcript}
            onChange={(t) => store.set({ transcript: t })}
            onSend={chat.sendTranscript}
            onDiscard={chat.discardTranscript}
          />
        )}
        {store.get().micError && (
          <div style={{ padding: '0 6px 6px' }}>
            <span className="msg error">{store.get().micError}</span>
          </div>
        )}
        {store.get().error && (
          <div style={{ padding: '0 6px 6px' }}>
            <span className="msg error">{store.get().error}</span>
          </div>
        )}
        <Composer
          settings={settings}
          micPhase={micPhase}
          busy={busy || store.get().speaking}
          context={context}
          onSend={(t) => void chat.send(t)}
          onStop={chat.stop}
          onMic={() => void chat.toggleMic()}
          onRemoveContext={() => void window.blob.clearContext()}
        />
        <div className="limits-note">{MODEL_LIMITS_NOTE}</div>
      </div>
      <div className="row wrap" style={{ marginTop: 8 }}>
        <button className="small" onClick={chat.retry} disabled={busy || messages.length === 0}>
          Retry last
        </button>
        <button className="small" onClick={() => void window.blob.refreshContext()}>
          Refresh context
        </button>
        <button className="small" onClick={chat.clear} disabled={messages.length === 0}>
          Clear chat
        </button>
        <span className="muted" style={{ marginLeft: 'auto' }}>
          {getStt().isModelReady() ? '👂 ready' : '👂 not loaded'} ·{' '}
          {getTts().isModelReady() ? '🗣 ready' : '🗣 not loaded'}
        </span>
      </div>
    </div>
  )
}
