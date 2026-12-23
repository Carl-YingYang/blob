/**
 * Live transcript stabilization (v0.5).
 *
 * Whisper windows produce HYPOTHESES that can revise earlier words. Naively
 * appending them produces the classic broken dictation output
 * ("Hello Hello Blob Hello Blob how …"). This module implements a
 * word-level stable-prefix reconciliation:
 *
 *   stable  — words confirmed across consecutive hypotheses (never rewritten)
 *   pending — the latest unstable tail (re-rendered in place each update)
 *
 * The final full-utterance transcription replaces everything unstable while
 * preserving earlier confirmed words when the final result is unusable.
 * Pure functions only.
 */

const TRAILING_PUNCT = /[.,;:!?…"'“”‘’()\[\]]+$/u

/** Compare words case-insensitively, ignoring trailing punctuation. */
export function normalizeWord(word: string): string {
  return word.toLowerCase().replace(TRAILING_PUNCT, '').trim()
}

export function splitWords(text: string): string[] {
  return text.trim().length === 0 ? [] : text.trim().split(/\s+/)
}

export function joinWords(words: string[]): string {
  return words.join(' ')
}

/**
 * Word-level longest common prefix between two hypotheses (normalized).
 */
export function commonPrefixCount(a: string[], b: string[]): number {
  const n = Math.min(a.length, b.length)
  let i = 0
  while (i < n && normalizeWord(a[i]) === normalizeWord(b[i])) i++
  return i
}

export interface TranscriptState {
  /** Confirmed words — never rewritten by later partial hypotheses. */
  stable: string
  /** Latest unstable tail — replaced in place on every update. */
  pending: string
}

export const EMPTY_TRANSCRIPT: TranscriptState = { stable: '', pending: '' }

/** Minimum words that must agree before part of a hypothesis is confirmed. */
export const MIN_STABLE_WORDS = 2

/**
 * Fold a new partial hypothesis for the currently-recorded span into the
 * transcript state.
 *
 * `hypothesis` is Whisper's view of the audio SINCE the last stable point
 * (including the previously-pending words). Words that repeat from the
 * previous hypothesis become stable; the rest stays pending and is displayed
 * as unstable text.
 */
export function reconcilePartial(state: TranscriptState, hypothesis: string): TranscriptState {
  const stableWords = splitWords(state.stable)
  let hypWords = splitWords(hypothesis)
  if (hypWords.length === 0) return state

  // Rolling windows re-include the confirmed tail as CONTEXT, so hypotheses
  // usually start with an echo of the stable prefix — strip it first, or the
  // display would duplicate confirmed words.
  const echo = commonPrefixCount(stableWords, hypWords)
  if (echo > 0 && echo === Math.min(stableWords.length, hypWords.length)) {
    hypWords = hypWords.slice(echo)
  }
  if (hypWords.length === 0) return state

  const prevWords = splitWords(state.pending)
  // How much of the previous pending tail does the new hypothesis reproduce?
  const agree = commonPrefixCount(prevWords, hypWords)
  // Confirm at least MIN_STABLE_WORDS, or everything if the hypothesis fully
  // repeated the previous one (it has converged).
  const confirmed = agree >= MIN_STABLE_WORDS || (agree === prevWords.length && agree > 0) ? agree : 0

  const newStable = [...stableWords, ...hypWords.slice(0, confirmed)]
  const newPending = hypWords.slice(confirmed)
  return { stable: joinWords(newStable), pending: joinWords(newPending) }
}

/**
 * Merge a FINAL full-utterance transcription.
 * The final pass re-transcribed everything, so it replaces the whole state
 * — unless it is empty (failed/blank), in which case the best partial view
 * is kept. Returns null when the caller must not touch the state.
 */
export function finalizeTranscript(state: TranscriptState, finalText: string): TranscriptState {
  const finalWords = splitWords(finalText)
  if (finalWords.length === 0) return state
  // Guard against a degenerate final result that would LOSE confirmed words
  // (e.g. Whisper returned one word for a 20-word utterance): keep partials.
  const stableCount = splitWords(state.stable).length
  if (stableCount >= 4 && finalWords.length < Math.floor(stableCount / 2)) return state
  // Dedup: if the final result repeats the stable prefix verbatim at its head
  // (a hypothesis echo), drop the echo.
  const stableWords = splitWords(state.stable)
  const echo = commonPrefixCount(stableWords, finalWords)
  if (echo > 0 && echo === stableWords.length && finalWords.length > echo) {
    // Check it is a true echo: final = stable words + repeats of stable words.
    const rest = finalWords.slice(echo)
    if (rest.length > 0 && commonPrefixCount(stableWords, rest) > 0) {
      return { stable: joinWords(finalWords.slice(0, echo)), pending: joinWords(rest) }
    }
  }
  return { stable: finalText.trim(), pending: '' }
}

/** Full visible transcript (stable + unstable, clearly ordered). */
export function transcriptText(state: TranscriptState): string {
  const stable = state.stable.trim()
  const pending = state.pending.trim()
  if (stable.length === 0) return pending
  if (pending.length === 0) return stable
  return `${stable} ${pending}`
}
