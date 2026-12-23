import { useRef } from 'react'
import type { ActiveWindowContext, Settings } from '@shared/types'
import type { MicPhase } from '../../store'
import type { DictationSnapshot } from '../../services/speech/dictation'
import { composerBehavior } from '../../services/speech/composerActions'

/**
 * Composer (v0.5) — one clean input with separate, explicit callbacks:
 *
 *   onMicStart   — begin dictation
 *   onMicStop    — finalize dictation (final transcription; auto-sends when
 *                  the setting is on) — NOT the chat stop handler
 *   onMicCancel  — cancel the recording; never submits
 *   onChatStop   — stop the current AI response; never touches the mic
 *
 * (v0.4 wired the microphone Stop to the chat stop handler — this component
 * plus composerBehavior() is the regression-tested fix.)
 *
 * While recording, the LIVE transcript (stable + unstable words) is shown in
 * a dedicated area together with the elapsed time and an input-level meter.
 */
export interface ComposerProps {
  settings: Settings | null
  micPhase: MicPhase
  busy: boolean
  context: ActiveWindowContext | null
  dictation: DictationSnapshot | null
  onSend: (text: string) => void
  onChatStop: () => void
  onMicStart: () => void
  onMicStop: () => void
  onMicCancel: () => void
  onRemoveContext: () => void
}

export function Composer({
  settings,
  micPhase,
  busy,
  context,
  dictation,
  onSend,
  onChatStop,
  onMicStart,
  onMicStop,
  onMicCancel,
  onRemoveContext
}: ComposerProps): React.JSX.Element {
  const liveText = dictation ? `${dictation.stable} ${dictation.pending}`.trim() : ''
  const behavior = composerBehavior({
    micPhase,
    busy,
    sending: dictation?.phase === 'sending',
    hasLiveText: liveText.length > 0
  })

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

      {behavior.statusLine === 'recording' && (
        <DictationLive
          stable={dictation?.stable ?? ''}
          pending={dictation?.pending ?? ''}
          durationMs={dictation?.durationMs ?? 0}
          level={dictation?.level ?? 0}
          captureMode={dictation?.captureMode ?? null}
        />
      )}
      {behavior.statusLine === 'finalizing' && (
        <div className="dictation-live finalizing">
          <span className="dictation-status">Finalizing transcript…</span>
          {liveText.length > 0 && <div className="dictation-stable">{liveText}</div>}
        </div>
      )}
      {behavior.statusLine === 'sending' && (
        <div className="dictation-live finalizing">
          <span className="dictation-status">Sending dictated message…</span>
        </div>
      )}

      <ComposerInput
        micPhase={micPhase}
        behavior={behavior}
        onSend={onSend}
        onChatStop={onChatStop}
        onMicStart={onMicStart}
        onMicStop={onMicStop}
        onMicCancel={onMicCancel}
      />
    </div>
  )
}

/** Live transcript area: stable words + unstable tail + elapsed time + meter. */
function DictationLive(p: {
  stable: string
  pending: string
  durationMs: number
  level: number
  captureMode: 'worklet' | 'script-processor' | null
}): React.JSX.Element {
  const seconds = Math.floor(p.durationMs / 1000)
  const mm = Math.floor(seconds / 60)
  const ss = String(seconds % 60).padStart(2, '0')
  // 5-bar input level meter (buckets; respects reduced motion via CSS).
  const buckets = 5
  const active = Math.max(p.level > 0.004 ? 1 : 0, Math.min(buckets, Math.round(p.level * buckets * 2.5)))
  return (
    <div className="dictation-live" role="status" aria-label="Live dictation">
      <div className="dictation-head">
        <span className="rec-dot" aria-hidden />
        <span className="dictation-status">Recording {mm}:{ss}</span>
        <span className="level-meter" aria-hidden>
          {Array.from({ length: buckets }, (_, i) => (
            <i key={i} className={i < active ? 'on' : ''} />
          ))}
        </span>
        {p.captureMode && <span className="muted small-note">{p.captureMode === 'worklet' ? 'live' : 'compat'}</span>}
      </div>
      {(p.stable.length > 0 || p.pending.length > 0) && (
        <div className="dictation-text">
          {p.stable && <span className="dictation-stable">{p.stable} </span>}
          {p.pending && <span className="dictation-pending">{p.pending}</span>}
        </div>
      )}
    </div>
  )
}

function ComposerInput({
  micPhase,
  behavior,
  onSend,
  onChatStop,
  onMicStart,
  onMicStop,
  onMicCancel
}: {
  micPhase: MicPhase
  behavior: ReturnType<typeof composerBehavior>
  onSend: (text: string) => void
  onChatStop: () => void
  onMicStart: () => void
  onMicStop: () => void
  onMicCancel: () => void
}): React.JSX.Element {
  const ref = useRef<HTMLTextAreaElement>(null)
  const recording = behavior.micMode === 'stop'

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      const text = ref.current?.value.trim() ?? ''
      if (text.length > 0 && !behavior.sendDisabled) {
        onSend(text)
        if (ref.current) ref.current.value = ''
      }
    }
  }

  const micClick = (): void => {
    // THE FIX: the mic button toggles the DICTATION lifecycle only.
    if (behavior.micMode === 'stop') onMicStop()
    else if (behavior.micMode === 'start') onMicStart()
    // 'disabled' → no-op (requesting/finalizing)
  }

  return (
    <div className="composer-input">
      <button
        className={`mic-btn ${behavior.micMode === 'stop' ? 'recording' : behavior.micMode === 'disabled' ? 'busy' : 'ready'}`}
        onClick={micClick}
        disabled={behavior.micMode === 'disabled'}
        title={behavior.micTitle}
        aria-label={behavior.micTitle}
      >
        {recording ? '■' : '🎙'}
      </button>
      {behavior.showCancel && (
        <button className="small" onClick={onMicCancel} title="Cancel dictation (nothing is sent)" aria-label="Cancel dictation">
          ✕
        </button>
      )}
      <textarea
        ref={ref}
        rows={1}
        placeholder={behavior.placeholder}
        onKeyDown={handleKeyDown}
        aria-label="Message"
      />
      {behavior.showChatStop ? (
        <button className="danger" onClick={onChatStop} title="Stop the AI response (microphone is not affected)">
          Stop
        </button>
      ) : (
        <button
          className="primary"
          disabled={behavior.sendDisabled}
          onClick={() => {
            const text = ref.current?.value.trim() ?? ''
            if (text.length > 0 && !behavior.sendDisabled) {
              onSend(text)
              if (ref.current) ref.current.value = ''
            }
          }}
        >
          Send
        </button>
      )}
      {micPhase === 'transcript-ready' && (
        <span className="muted small-note">Review the transcript above before sending.</span>
      )}
    </div>
  )
}
