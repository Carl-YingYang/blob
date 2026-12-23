/**
 * Companion-state sync tests (v0.4): thinking (LLM) and speaking (audio)
 * must be able to overlap, states must reset after completion/cancellation,
 * and errors must never leave Blob stuck in speaking mode.
 */
import { describe, expect, it, beforeEach } from 'vitest'
import { store, syncCompanionForSpeech, setCompanionState } from '../src/renderer/src/store'

function reset(): void {
  store.set({
    companionState: 'idle',
    speechGenerating: false,
    speechPlaying: false,
    activeRequestId: null,
    speaking: false,
    error: null
  })
}

describe('syncCompanionForSpeech — independent text/voice states', () => {
  beforeEach(reset)

  it('audio starting while thinking moves the mascot to speaking', () => {
    setCompanionState('thinking')
    store.set({ speechPlaying: true })
    syncCompanionForSpeech()
    expect(store.get().companionState).toBe('speaking')
  })

  it('audio can start from idle too (e.g. Test Voice)', () => {
    store.set({ speechPlaying: true })
    syncCompanionForSpeech()
    expect(store.get().companionState).toBe('speaking')
  })

  it('audio stopping while text still generates goes back to thinking', () => {
    setCompanionState('thinking')
    store.set({ speechPlaying: true, activeRequestId: 'r1' })
    syncCompanionForSpeech() // → speaking
    store.set({ speechPlaying: false, speechGenerating: true })
    syncCompanionForSpeech()
    expect(store.get().companionState).toBe('thinking')
  })

  it('audio stopping after everything is done returns to idle', () => {
    setCompanionState('thinking')
    store.set({ speechPlaying: true, activeRequestId: 'r1' })
    syncCompanionForSpeech()
    store.set({ speechPlaying: false, speechGenerating: false, activeRequestId: null })
    syncCompanionForSpeech()
    expect(store.get().companionState).toBe('idle')
  })

  it('does not hijack listening/recording/error states', () => {
    setCompanionState('listening')
    store.set({ speechPlaying: true })
    syncCompanionForSpeech()
    expect(store.get().companionState).toBe('listening')
    setCompanionState('recording')
    syncCompanionForSpeech()
    expect(store.get().companionState).toBe('recording')
    setCompanionState('error')
    syncCompanionForSpeech()
    expect(store.get().companionState).toBe('error')
  })

  it('does not move out of speaking unless audio actually stopped', () => {
    setCompanionState('thinking')
    store.set({ speechPlaying: true })
    syncCompanionForSpeech()
    store.set({ speechPlaying: true })
    syncCompanionForSpeech()
    expect(store.get().companionState).toBe('speaking')
  })
})
