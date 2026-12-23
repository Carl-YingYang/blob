/**
 * Spoken-text normalization and incremental sentence extraction (v0.4).
 *
 * This layer is SEPARATE from the displayed response: the chat text is never
 * modified, only what is fed to the TTS engine.
 *
 * Why it exists:
 * 1. kokoro-js 1.2.1's TextSplitterStream can enter an infinite loop when a
 *    URL or @mention word is directly followed by a newline
 *    (https://github.com/hexgrad/kokoro/issues/343 — statically confirmed in
 *    the installed dist: `_process` re-lands `r` on the same '\n' index). We
 *    therefore never feed raw URLs/emails/mentions to Kokoro at all.
 * 2. Markdown, code and emoji are noise for speech.
 * 3. The worker owns incremental segmentation so each completed sentence can
 *    be synthesized immediately (fast time-to-first-audio).
 */

/** A sentence is cut before it can exceed Kokoro's ~510-phoneme context. */
export const MAX_SENTENCE_CHARS = 280

/** Tokens whose trailing dot must not end a sentence. */
const ABBREV_TOKENS = new Set([
  'no',
  'approx',
  'min',
  'max',
  'inc',
  'ltd',
  'dept',
  'univ',
  'fig',
  'sec',
  'ch',
  'pp',
  'ed',
  'al'
])

const ABBREV_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\be\.g\.(?=\s)/gi, 'for example,'],
  [/\bi\.e\.(?=\s)/gi, 'that is,'],
  [/\betc\.(?=\s|$)/gi, 'and so on'],
  [/\bvs\.?(?=\s)/gi, 'versus'],
  [/\bDr\.(?=\s)/g, 'Doctor'],
  [/\bMr\.(?=\s)/g, 'Mister'],
  [/\bMrs\.(?=\s)/g, 'Missus'],
  [/\bMs\.(?=\s)/g, 'Miss'],
  [/\bProf\.(?=\s)/g, 'Professor'],
  [/\bSt\.(?=\s)/g, 'Street']
]

const EMOJI_RE =
  /[\u{1F000}-\u{1FAFF}\u{1F900}-\u{1F9FF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}\u{200D}\u{2190}-\u{21FF}\u{2B00}-\u{2BFF}]/gu

/** Symbols that read as noise; also strips the zero-width family. */
function stripNoise(text: string): string {
  return text.replace(EMOJI_RE, ' ').replace(/[\u200B-\u200F\uFEFF]/g, '')
}

/**
 * Turn raw assistant text into TTS-friendly text. Pure function — the
 * displayed response is never touched.
 */
export function normalizeForSpeech(input: string): string {
  if (!input) return ''
  let t = input

  // Code blocks and inline code.
  t = t.replace(/```[\s\S]*?(```|$)/g, ' Code block omitted. ')
  t = t.replace(/`([^`\n]+)`/g, '$1')
  // Images and links: keep alt/text, drop the URL.
  t = t.replace(/!\[[^\]]*\]\([^)\s]*\)/g, ' ')
  t = t.replace(/\[([^\]]+)\]\([^)\s]*\)/g, '$1')
  // Bare URLs — the kokoro #343 trigger and unspeakable anyway.
  t = t.replace(/\bhttps?:\/\/\S+/gi, 'link')
  t = t.replace(/\bwww\.\S+/gi, 'link')
  // Emails and mentions.
  t = t.replace(/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/gi, 'email')
  t = t.replace(/\B@([A-Za-z0-9_]+)/g, '$1')
  // Any leftover '@' (e.g. 'weird@word') would still trigger the #343 loop —
  // make it impossible by speaking it as "at".
  t = t.replace(/@/g, ' at ')
  // Markdown decorations.
  t = t.replace(/^#{1,6}\s+/gm, '')
  t = t.replace(/^(\s*)([-*_]\s*){3,}\s*$/gm, ' ')
  t = t.replace(/\*\*([^*]+)\*\*/g, '$1')
  t = t.replace(/__([^_]+)__/g, '$1')
  t = t.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1$2')
  t = t.replace(/~~([^~]+)~~/g, '$1')
  // Table rows: keep cell text, drop pipes and separator rows.
  t = t.replace(/^\s*\|?[-:\s|]+\|[-:\s|]*\|?\s*$/gm, ' ')
  t = t.replace(/^\s*\|(.*)\|\s*$/gm, (_m, cells: string) => ' ' + cells.replace(/\|/g, ' ') + ' ')
  t = t.replace(/^\s*\|(.*)$/gm, (_m, cells: string) => ' ' + cells.replace(/\|/g, ' '))
  // Blockquotes and list markers (ordered lists keep their number — it speaks fine).
  t = t.replace(/^\s*>\s?/gm, '')
  t = t.replace(/^\s*[-*+]\s+/gm, '')
  // Abbreviations speak better expanded.
  for (const [re, spoken] of ABBREV_REPLACEMENTS) t = t.replace(re, spoken)
  stripNoise(t)
  t = stripNoise(t)
  // Newlines become sentence boundaries (paragraph) or plain spaces.
  t = t.replace(/\r/g, '')
  t = t.replace(/\n{2,}/g, '. ')
  t = t.replace(/\n/g, ' ')
  // Clean up doubled punctuation from the newline substitution.
  t = t.replace(/([.!?])\s*\.(?=\s|$)/g, '$1')
  t = t.replace(/[ \t]{2,}/g, ' ')
  return t.trim()
}

/**
 * Incrementally pull complete sentences out of a growing text buffer.
 * Returns the ready sentences and whatever must wait for more text.
 * Abbreviations ("no. 4"), decimals ("3.5") and trailing quotes are handled;
 * over-long sentences are split at a soft break so Kokoro never truncates.
 */
export function extractSentences(buffer: string): { sentences: string[]; rest: string } {
  const sentences: string[] = []
  let start = 0
  let i = 0
  const pushSentence = (endInclusive: number): void => {
    const raw = buffer.slice(start, endInclusive).trim()
    start = endInclusive
    if (raw.length > 0) sentences.push(raw)
  }

  while (i < buffer.length) {
    const ch = buffer[i]
    if (!'.!?…'.includes(ch)) {
      i++
      continue
    }
    // Consume a run of enders ("!!", "?!...", "…") as one boundary.
    let end = i + 1
    while (end < buffer.length && '.!?…'.includes(buffer[end])) end++
    // Look past closing quotes/brackets so they stay inside the sentence.
    while (end < buffer.length && '"\'")]”’'.includes(buffer[end])) end++
    const next = end < buffer.length ? buffer[end] : ''
    const prevNonSpace = buffer.slice(0, i).trimEnd().slice(-1) ?? ''
    if (ch === '.' && !dotEndsSentence(buffer, i, prevNonSpace, next)) {
      i = end
      continue
    }
    if (next === '' || /\s/.test(next) || /[\w"']/.test(next)) {
      // Boundary needs whitespace or end-of-buffer (closed elsewhere), except
      // "Hello!How" style runs which we still split on ! and ?.
      if (next === '' || /\s/.test(next) || ch !== '.') {
        pushSentence(end)
        i = end
        continue
      }
    }
    i = end
  }

  // Over-long tail without any sentence ender: split at a soft break so the
  // engine is never stuck waiting and Kokoro never truncates. `rest` keeps its
  // original spacing — trimming would eat the separator between chunks.
  let rest = buffer.slice(start)
  while (rest.length > MAX_SENTENCE_CHARS) {
    const cut = softBreakIndex(rest, MAX_SENTENCE_CHARS)
    const piece = rest.slice(0, cut).trim()
    if (piece.length > 0) sentences.push(piece)
    rest = rest.slice(cut)
  }
  return { sentences, rest }
}

function dotEndsSentence(buffer: string, dotIndex: number, prevChar: string, nextChar: string): boolean {
  const after = nextChar
  // Decimal or version-like numbers: 3.5, v1.2, 10.0.1
  if (/\d/.test(prevChar) && (/\d/.test(after) || after === '')) return false
  if (/\d/.test(after)) return false
  // Abbreviation token directly before the dot ("no. 4", "approx. 2s").
  const before = buffer.slice(0, dotIndex)
  const word = (before.match(/([A-Za-z]+)$/) ?? [])[1]?.toLowerCase() ?? ''
  if (word.length > 0 && ABBREV_TOKENS.has(word)) return false
  return true
}

function softBreakIndex(text: string, max: number): number {
  const window = text.slice(0, max)
  for (const sep of [', ', '; ', ': ', ' — ', ' ']) {
    const idx = window.lastIndexOf(sep)
    if (idx >= Math.floor(max * 0.5)) return idx + sep.length
  }
  return max
}
