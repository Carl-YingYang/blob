import { useEffect, useRef, useState } from 'react'
import { store } from '../store'
import { useChat } from '../hooks/chat'
import { useFace, touchActivity } from '../hooks/face'
import { BlobFace } from '../components/BlobFace/BlobFace'
import { TranscriptReviewInline } from '../components/Chat/TranscriptReview'
import { describeProviderStatus } from '@shared/providerStatus'

/**
 * Compact companion notch (R3/R4): face + one-line status + quick input.
 * Lives in a small always-available window; click-through outside shapes is
 * handled by main (setIgnoreMouseEvents) based on the mouse-shape reports.
 */
export default function NotchScreen(): React.JSX.Element {
  const [, render] = useState(0)
  const chat = useChat()
  const face = useFace()
  const rootRef = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const lastReport = useRef(0)

  useEffect(() => store.subscribe(() => render((n) => n + 1)), [])
  useEffect(() => {
    const unsubs = [
      window.blob.onExpandedChanged(({ expanded }) => setExpanded(expanded)),
      window.blob.onCompanionState(({ state }) => store.set({ companionState: state })),
      window.blob.onContextChanged((ctx) => store.set({ context: ctx })),
      window.blob.onLlmState((llm) => store.set({ llm })),
      window.blob.onPauseChanged(({ paused }) => store.set({ paused }))
    ]
    return () => unsubs.forEach((u) => u())
  }, [])

  // R4: report whether the cursor is over a real shape (face/panel/input),
  // so main can pass clicks through the transparent zones.
  const reportShape = (e: React.MouseEvent): void => {
    const now = Date.now()
    if (now - lastReport.current < 120) return
    lastReport.current = now
    const target = e.target as HTMLElement
    const overShape = Boolean(target.closest('svg, .overlay-panel, .notch-status, textarea, button, input'))
    void window.blob.notchMouseShape(overShape)
  }

  const paused = store.get().paused
  const settings = store.get().settings
  const llm = store.get().llm
  const busy = store.get().activeRequestId !== null
  const micPhase = store.get().micPhase
  const transcript = store.get().transcript
  const messages = store.get().messages.slice(-2)
  const speechPlaying = store.get().speechPlaying
  const speechGenerating = store.get().speechGenerating
  // v0.5: honest provider status — never claims a missing local brain when
  // cloud AI is the active backend.
  const provider = describeProviderStatus({
    settings,
    llm,
    cloudCredentials: store.get().cloudCredentials
  })
  const providerOff = provider.tone !== 'ok'

  const statusText = paused
    ? 'Paused'
    : providerOff && provider.tone === 'warn' && settings?.backend !== 'cloud'
      ? 'Not set up — open the dashboard'
      : settings?.backend === 'cloud'
        ? `Cloud AI · ${settings.cloudProvider}`
        : llm?.state === 'loading'
          ? 'Waking my brain up…'
          : speechPlaying
            ? 'Speaking…'
            : busy
              ? 'Thinking…'
              : speechGenerating
                ? 'Generating voice…'
                : face === 'sleepy'
                  ? 'Zzz… click me!'
                  : 'Press Ctrl+Alt+Space anytime'

  return (
    <div
      ref={rootRef}
      className={`overlay-shell ${expanded ? '' : 'overlay-collapsed'}`}
      onMouseMove={reportShape}
      onMouseLeave={() => {
        lastReport.current = 0
        void window.blob.notchMouseShape(false)
      }}
    >
      <div className="overlay-face-zone">
        <div onClick={() => { touchActivity(); void window.blob.expandOverlay() }} title="Open Blob">
          <BlobFace state={face} size={expanded ? 108 : 100} />
        </div>
      </div>
      <div className="notch-status">
        <span className={`status-dot ${llm?.state === 'ready' ? 'ok' : llm && !llm.fileExists ? 'err' : 'warn'}`} />
        <span>{statusText}</span>
        {speechPlaying && (
          <span className="cc-speaking-indicator" aria-hidden>
            <i />
            <i />
            <i />
          </span>
        )}
        <button
          className="small"
          style={{ marginLeft: 'auto' }}
          onClick={() => void window.blob.showDashboard('chat')}
        >
          Dashboard
        </button>
      </div>
      <div className="overlay-panel">
        <div className="chat-scroll" style={{ minHeight: 60 }}>
          {messages.length === 0 && <div className="muted">Quick chat — for the full experience open the dashboard.</div>}
          {messages.map((m) => (
            <div key={m.id} className={`msg ${m.role}`}>
              {m.content || (m.streaming ? '…' : '')}
              {m.streaming && <span className="stream-cursor">▍</span>}
            </div>
          ))}
        </div>
        {micPhase === 'transcript-ready' && transcript !== null && (
          <TranscriptReviewInline
            text={transcript}
            onChange={(t) => store.set({ transcript: t })}
            onSend={chat.sendTranscript}
            onDiscard={chat.discardTranscript}
          />
        )}
        <div className="composer">
          <ComposerRow chat={chat} busy={busy || store.get().speaking} />
        </div>
        <div className="row" style={{ padding: '0 12px 8px' }}>
          <button className="small" onClick={() => void window.blob.collapseOverlay()}>
            Collapse
          </button>
          <span className="muted" style={{ marginLeft: 'auto' }}>
            {settings?.buddyName ?? 'Blob'} · local only
          </span>
        </div>
      </div>
    </div>
  )
}

function ComposerRow(p: { chat: ReturnType<typeof useChat>; busy: boolean }): React.JSX.Element {
  const ref = useRef<HTMLTextAreaElement>(null)
  const micPhase = store.get().micPhase
  const recording = micPhase === 'recording' || micPhase === 'listening'

  return (
    <div className="composer-input">
      <button
        className={`mic-btn ${recording ? 'recording' : micPhase === 'transcribing' || micPhase === 'requesting' ? 'busy' : 'ready'}`}
        onClick={recording ? p.chat.finishRecording : () => void p.chat.startDictation()}
        disabled={p.busy || micPhase === 'transcribing' || micPhase === 'requesting'}
        title={recording ? 'Stop recording and transcribe' : 'Push to talk'}
        aria-label={recording ? 'Stop recording and transcribe' : 'Push to talk'}
      >
        {recording ? '■' : '🎙'}
      </button>
      {recording && (
        <button className="small" onClick={p.chat.cancelRecording} title="Cancel dictation (nothing is sent)" aria-label="Cancel dictation">
          ✕
        </button>
      )}
      <textarea
        ref={ref}
        rows={1}
        placeholder="Type a message…"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            const text = ref.current?.value.trim() ?? ''
            if (text.length > 0 && !p.busy) {
              void p.chat.send(text)
              if (ref.current) ref.current.value = ''
            }
          }
        }}
      />
      <button
        className="primary"
        disabled={p.busy}
        onClick={() => {
          const text = ref.current?.value.trim() ?? ''
          if (text.length > 0) {
            void p.chat.send(text)
            if (ref.current) ref.current.value = ''
          }
        }}
      >
        Send
      </button>
    </div>
  )
}
