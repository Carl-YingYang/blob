import { useEffect, useRef } from 'react'
import type { ChatMessage } from '@shared/types'

interface ChatListProps {
  messages: ChatMessage[]
  statusLabel?: string
  /** The assistant message currently being spoken (auto or Read Aloud). */
  speakingMessageId?: string | null
  /** Actual pause state of audio playback. */
  speechPaused?: boolean
  /** Read Aloud handlers (shared engine — never constructs new workers). */
  onReadAloud?: (messageId: string) => void
  onPauseSpeech?: () => void
  onResumeSpeech?: () => void
  onStopSpeech?: () => void
}

/**
 * v0.5: completed assistant messages get subtle Read Aloud controls
 * (Read / Pause / Resume / Replay / Stop). Actions on the message that is
 * CURRENTLY speaking control that playback; actions on another message
 * replace the current speech safely (engine guarantees).
 */
export function ChatList({
  messages,
  statusLabel,
  speakingMessageId,
  speechPaused,
  onReadAloud,
  onPauseSpeech,
  onResumeSpeech,
  onStopSpeech
}: ChatListProps): React.JSX.Element {
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages])

  return (
    <div className="chat-list">
      {messages.length === 0 && statusLabel && <div className="muted">{statusLabel}</div>}
      {messages.map((m) =>
        m.error ? (
          <div key={m.id} className="msg error">
            {m.error}
          </div>
        ) : (
          <div key={m.id} className={`msg ${m.role}`}>
            {m.content || (m.streaming ? '…' : '')}
            {m.streaming && <span className="stream-cursor">▍</span>}
            {m.role === 'assistant' && !m.streaming && !m.error && m.content && onReadAloud && (
              <MessageActions
                message={m}
                active={speakingMessageId === m.id}
                playing={Boolean(speakingMessageId && !speechPaused)}
                paused={Boolean(speechPaused && speakingMessageId === m.id)}
                onReadAloud={onReadAloud}
                onPause={onPauseSpeech}
                onResume={onResumeSpeech}
                onStop={onStopSpeech}
              />
            )}
          </div>
        )
      )}
      <div ref={endRef} />
    </div>
  )
}

function MessageActions(p: {
  message: ChatMessage
  active: boolean
  playing: boolean
  paused: boolean
  onReadAloud: (messageId: string) => void
  onPause?: () => void
  onResume?: () => void
  onStop?: () => void
}): React.JSX.Element {
  return (
    <div className="msg-actions" aria-label="Read aloud controls">
      {!p.active && (
        <button
          className="msg-action"
          title="Read this reply aloud"
          aria-label="Read aloud"
          onClick={() => p.onReadAloud(p.message.id)}
        >
          ▶ Read aloud
        </button>
      )}
      {p.active && p.playing && p.onPause && (
        <button className="msg-action" title="Pause playback" aria-label="Pause" onClick={p.onPause}>
          ⏸ Pause
        </button>
      )}
      {p.active && p.paused && p.onResume && (
        <button className="msg-action" title="Resume playback" aria-label="Resume" onClick={p.onResume}>
          ▶ Resume
        </button>
      )}
      {p.active && p.onStop && (
        <button className="msg-action" title="Stop playback" aria-label="Stop" onClick={p.onStop}>
          ■ Stop
        </button>
      )}
      {!p.active && (
        <span className="muted small-note">
          {p.paused ? '' : ''}
        </span>
      )}
    </div>
  )
}
