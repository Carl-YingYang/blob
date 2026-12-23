/**
 * Live transcript stabilization tests (v0.5) — the guard against the classic
 * "Hello Hello Blob Hello Blob how…" duplicated-partial bug, plus the
 * final-pass reconciliation rules.
 */
import { describe, expect, it } from 'vitest'
import {
  commonPrefixCount,
  EMPTY_TRANSCRIPT,
  finalizeTranscript,
  normalizeWord,
  reconcilePartial,
  transcriptText
} from '../src/renderer/src/services/speech/reconcile'

describe('normalizeWord / commonPrefixCount', () => {
  it('ignores case and trailing punctuation', () => {
    expect(normalizeWord('Hello,')).toBe('hello')
    expect(normalizeWord('YOU?')).toBe('you')
  })

  it('counts the longest common word prefix', () => {
    const a = 'hello blob how are you'.split(' ')
    const b = 'hello blob how'.split(' ')
    expect(commonPrefixCount(a, b)).toBe(3)
    expect(commonPrefixCount(a, 'different words entirely'.split(' '))).toBe(0)
  })
})

describe('reconcilePartial — no duplicated visible words', () => {
  it('turns successive hypotheses into ONE growing sentence', () => {
    let state = EMPTY_TRANSCRIPT
    state = reconcilePartial(state, 'Hello')
    state = reconcilePartial(state, 'Hello Blob')
    state = reconcilePartial(state, 'Hello Blob how')
    state = reconcilePartial(state, 'Hello Blob how are you')
    // Displayed text must never contain repeated hypothesis prefixes.
    expect(transcriptText(state)).not.toContain('Hello Hello')
    expect(transcriptText(state).toLowerCase()).toBe('hello blob how are you')
  })

  it('keeps confirmed words stable while the tail stays pending', () => {
    let state = EMPTY_TRANSCRIPT
    // First hypothesis: nothing has repeated yet → everything stays pending.
    state = reconcilePartial(state, 'Hello Blob how')
    expect(state.stable).toBe('')
    expect(state.pending).toBe('Hello Blob how')
    // The next hypothesis (with window context) confirms the repeated prefix:
    state = reconcilePartial(state, 'Hello Blob how are you')
    expect(state.stable).toBe('Hello Blob how')
    expect(state.pending).toBe('are you')
  })

  it('strips the stable-prefix echo that rolling windows re-include', () => {
    let state: { stable: string; pending: string } = { stable: 'Hello Blob', pending: '' }
    state = reconcilePartial(state, 'Hello Blob how are you')
    // The echo is stripped; the unseen tail stays pending (no repetition
    // evidence yet) — and the DISPLAY never duplicates confirmed words.
    expect(state.stable).toBe('Hello Blob')
    expect(state.pending).toBe('how are you')
    expect(transcriptText(state).toLowerCase()).toBe('hello blob how are you')
  })

  it('does not confirm a single unstable word too eagerly', () => {
    const state = reconcilePartial(EMPTY_TRANSCRIPT, 'maybe')
    expect(state.stable).toBe('')
    expect(state.pending).toBe('maybe')
  })

  it('confirms everything when the hypothesis fully repeats (converged)', () => {
    let state = reconcilePartial(EMPTY_TRANSCRIPT, 'good morning everyone')
    state = reconcilePartial(state, 'good morning everyone')
    expect(transcriptText(state).toLowerCase()).toBe('good morning everyone')
  })

  it('preserves punctuation of confirmed words', () => {
    let state = reconcilePartial(EMPTY_TRANSCRIPT, 'Is it working? Yes!')
    expect(transcriptText(state)).toMatch(/\?|!/)
  })

  it('ignores empty hypotheses', () => {
    const state = reconcilePartial({ stable: 'hi', pending: '' }, '')
    expect(state.stable).toBe('hi')
  })
})

describe('finalizeTranscript', () => {
  it('replaces unstable text with the final full-utterance result', () => {
    let state = EMPTY_TRANSCRIPT
    state = reconcilePartial(state, 'hello blob how are')
    const final = finalizeTranscript(state, 'Hello Blob, how are you today?')
    expect(final.pending).toBe('')
    expect(final.stable).toBe('Hello Blob, how are you today?')
  })

  it('keeps the partial view when the final result is empty', () => {
    let state = reconcilePartial(EMPTY_TRANSCRIPT, 'hello blob how are you')
    const final = finalizeTranscript(state, '')
    expect(transcriptText(final).toLowerCase()).toContain('hello')
  })

  it('rejects a degenerate final that would lose confirmed words', () => {
    let state = { stable: 'one two three four five six words here', pending: '' }
    const final = finalizeTranscript(state, 'one')
    expect(transcriptText(final)).toBe('one two three four five six words here')
  })
})
