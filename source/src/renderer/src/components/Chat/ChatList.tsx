import { useEffect, useRef } from 'react'
import type { ChatMessage } from '@shared/types'

interface ChatListProps {
  messages: ChatMessage[]
  statusLabel?: string
}

export function ChatList({ messages, statusLabel }: ChatListProps): React.JSX.Element {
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
          </div>
        )
      )}
      <div ref={endRef} />
    </div>
  )
}
