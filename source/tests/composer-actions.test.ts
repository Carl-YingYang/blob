/**
 * Composer behavior tests (v0.5) — REGRESSION TESTS for the confirmed v0.4
 * bug: the microphone button reused the chat-Stop callback, so a second mic
 * click cancelled the AI response instead of finalizing dictation.
 *
 * The Composer renders exactly what composerBehavior() decides; these tests
 * pin the mic lifecycle to dictation-only actions and keep chat Stop
 * strictly separate.
 */
import { describe, expect, it } from 'vitest'
import { composerBehavior } from '../src/renderer/src/services/speech/composerActions'

const base = { busy: false, sending: false, hasLiveText: false }

describe('composerBehavior — microphone lifecycle is dictation-only', () => {
  it('first mic click starts recording (mode start)', () => {
    expect(composerBehavior({ ...base, micPhase: 'ready' }).micMode).toBe('start')
  })

  it('second mic click STOPS the dictation — never the chat', () => {
    const behavior = composerBehavior({ ...base, micPhase: 'recording' })
    expect(behavior.micMode).toBe('stop')
    // The mic stop action is dictation-specific: there is no 'chat-stop'
    // mic mode, and chat Stop is a separate flag.
    expect(behavior.micMode).not.toBe('chat-stop')
    expect(behavior.showCancel).toBe(true)
  })

  it('mic is disabled while requesting or finalizing (no double starts)', () => {
    expect(composerBehavior({ ...base, micPhase: 'requesting' }).micMode).toBe('disabled')
    expect(composerBehavior({ ...base, micPhase: 'transcribing' }).micMode).toBe('disabled')
    expect(composerBehavior({ ...base, micPhase: 'transcribing' }).statusLine).toBe('finalizing')
  })

  it('stopping an AI response never submits microphone audio (separate flag)', () => {
    const behavior = composerBehavior({ ...base, micPhase: 'ready', busy: true })
    expect(behavior.showChatStop).toBe(true)
    // Chat busy does NOT affect the microphone lifecycle:
    expect(behavior.micMode).toBe('start')
  })

  it('cancel is offered during recording and requesting only', () => {
    expect(composerBehavior({ ...base, micPhase: 'recording' }).showCancel).toBe(true)
    expect(composerBehavior({ ...base, micPhase: 'requesting' }).showCancel).toBe(true)
    expect(composerBehavior({ ...base, micPhase: 'ready' }).showCancel).toBe(false)
    expect(composerBehavior({ ...base, micPhase: 'transcript-ready' }).showCancel).toBe(false)
  })

  it('auto-sending state disables duplicate sends and shows the strip', () => {
    const behavior = composerBehavior({ ...base, micPhase: 'ready', sending: true })
    expect(behavior.statusLine).toBe('sending')
    expect(behavior.sendDisabled).toBe(true)
  })

  it('Send is blocked while recording or finalizing', () => {
    expect(composerBehavior({ ...base, micPhase: 'recording' }).sendDisabled).toBe(true)
    expect(composerBehavior({ ...base, micPhase: 'transcribing' }).sendDisabled).toBe(true)
    expect(composerBehavior({ ...base, micPhase: 'ready', busy: true }).sendDisabled).toBe(true)
    expect(composerBehavior({ ...base, micPhase: 'ready' }).sendDisabled).toBe(false)
  })

  it('shows the live-transcript hint while listening', () => {
    const withText = composerBehavior({ ...base, micPhase: 'recording', hasLiveText: true })
    expect(withText.statusLine).toBe('recording')
    expect(withText.placeholder).toContain('your words appear here')
    const withoutText = composerBehavior({ ...base, micPhase: 'recording', hasLiveText: false })
    expect(withoutText.placeholder).toContain('start speaking')
  })

  it('idle placeholder invites typing or dictating', () => {
    expect(composerBehavior({ ...base, micPhase: 'ready' }).placeholder).toContain('Type or dictate')
  })
})
