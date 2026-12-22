import { useRef } from 'react'
import type { ActiveWindowContext, Settings } from '@shared/types'
import type { MicPhase } from '../../store'

interface ComposerProps {
  settings: Settings | null
  micPhase: MicPhase
  busy: boolean
  context: ActiveWindowContext | null
  onSend: (text: string) => void
  onStop: () => void
  onMic: () => void
  onRemoveContext: () => void
}

const MIC_TITLES: Record<MicPhase, string> = {
  ready: 'Record voice',
  requesting: 'Requesting microphone…',
  listening: 'Listening…',
  recording: 'Stop recording and transcribe',
  transcribing: 'Transcribing…',
  'transcript-ready': 'Record again',
  error: 'Try recording again'
}

export function Composer({
  settings,
  micPhase,
  busy,
  context,
  onSend,
  onStop,
  onMic,
  onRemoveContext
}: ComposerProps): React.JSX.Element {
  return (
    <div className="composer">
      {settings?.shareContext && context && (
        <div className="context-chip">
          Sharing: {context.appName} · {context.windowTitle}
          <button className="small" onClick={onRemoveContext} title="Remove context from the next message">
            ✕
          </button>
        </div>
      )}
      <ComposerInput
        micPhase={micPhase}
        busy={busy}
        onSend={onSend}
        onStop={onStop}
        onMic={onMic}
      />
    </div>
  )
}

function ComposerInput({
  micPhase,
  busy,
  onSend,
  onStop,
  onMic
}: Omit<ComposerProps, 'settings' | 'context' | 'onRemoveContext'>): React.JSX.Element {
  const ref = useRef<HTMLTextAreaElement>(null)
  const recording = micPhase === 'recording' || micPhase === 'listening'
  const transcribing = micPhase === 'transcribing'

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      const text = ref.current?.value.trim() ?? ''
      if (text.length > 0 && !busy) {
        onSend(text)
        if (ref.current) ref.current.value = ''
      }
    }
  }

  return (
    <div className="composer-input">
      <button
        className={`mic-btn ${recording ? 'recording' : transcribing || micPhase === 'requesting' ? 'busy' : 'ready'}`}
        onClick={recording ? onStop : onMic}
        disabled={busy || transcribing || micPhase === 'requesting'}
        title={MIC_TITLES[micPhase]}
        aria-label={MIC_TITLES[micPhase]}
      >
        {recording ? '■' : '🎙'}
      </button>
      <textarea
        ref={ref}
        rows={1}
        placeholder={busy ? 'Blob is thinking…' : 'Type a message — Enter to send, Shift+Enter for a new line'}
        onKeyDown={handleKeyDown}
      />
      {busy ? (
        <button className="danger" onClick={onStop}>
          Stop
        </button>
      ) : (
        <button
          className="primary"
          onClick={() => {
            const text = ref.current?.value.trim() ?? ''
            if (text.length > 0) {
              onSend(text)
              if (ref.current) ref.current.value = ''
            }
          }}
        >
          Send
        </button>
      )}
    </div>
  )
}
