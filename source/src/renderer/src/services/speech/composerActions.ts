/**
 * Composer behavior mapping (v0.5) — the pure decision layer behind the
 * composer buttons.
 *
 * This exists to fix and REGRESSION-TEST the v0.4 bug where the microphone
 * button reused the chat-Stop callback (`onStop={chat.stop}`), so a second
 * mic click cancelled the AI response instead of finalizing dictation.
 * The Composer component renders exactly what this function decides.
 */
import type { MicPhase } from '../../store'

export type MicButtonMode = 'start' | 'stop' | 'disabled'

export interface ComposerBehavior {
  /** What the microphone button does right now. */
  micMode: MicButtonMode
  micTitle: string
  /** Cancel (✕) button is shown while a recording is active. */
  showCancel: boolean
  /** Chat Stop button replaces Send while a response is generating. */
  showChatStop: boolean
  sendDisabled: boolean
  /** Which status strip to render under the input. */
  statusLine: 'recording' | 'finalizing' | 'sending' | null
  placeholder: string
}

const MIC_TITLES: Record<MicPhase, string> = {
  ready: 'Record voice',
  requesting: 'Requesting microphone…',
  listening: 'Listening…',
  recording: 'Stop recording and transcribe',
  transcribing: 'Finalizing transcript…',
  'transcript-ready': 'Record again',
  error: 'Try recording again'
}

export function composerBehavior(input: {
  micPhase: MicPhase
  /** AI response is generating (chat-level busy). */
  busy: boolean
  /** Dictation final transcript is being auto-submitted. */
  sending: boolean
  /** Live partial/stable dictation text is displayed. */
  hasLiveText: boolean
}): ComposerBehavior {
  const { micPhase, busy, sending, hasLiveText } = input
  const recording = micPhase === 'recording' || micPhase === 'listening'
  const finalizing = micPhase === 'transcribing'
  const requesting = micPhase === 'requesting'

  let micMode: MicButtonMode
  if (recording) micMode = 'stop'
  else if (requesting || finalizing) micMode = 'disabled'
  else micMode = 'start'

  return {
    micMode,
    micTitle: MIC_TITLES[micPhase],
    showCancel: recording || requesting,
    showChatStop: busy,
    sendDisabled: busy || recording || finalizing || sending || requesting,
    statusLine: sending ? 'sending' : finalizing ? 'finalizing' : recording ? 'recording' : null,
    placeholder: recording
      ? hasLiveText
        ? 'Listening… your words appear here'
        : 'Listening… start speaking'
      : finalizing
        ? 'Finalizing transcript…'
        : busy
          ? 'Blob is thinking…'
          : 'Type or dictate a message — Enter to send, Shift+Enter for a new line'
  }
}
