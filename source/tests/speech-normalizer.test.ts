/**
 * Speech-text normalizer tests (v0.4).
 * Covers URLs, emails, @mentions, newlines, markdown, abbreviations,
 * numbers and the reported kokoro-js #343 infinite-loop regression:
 * a newline directly after a URL/mention must never reach Kokoro.
 */
import { describe, expect, it } from 'vitest'
import { TextSplitterStream } from 'kokoro-js'
import { normalizeForSpeech, extractSentences } from '../src/renderer/src/services/speech/normalizeSpeech'

/** Feed text to kokoro's REAL splitter with a watchdog (the #343 hang guard). */
async function splitterCompletes(text: string, timeoutMs = 1500): Promise<boolean> {
  const splitter = new TextSplitterStream()
  const consumed = (async () => {
    const chunks: string[] = []
    for await (const seg of splitter) {
      chunks.push(String(seg))
      if (chunks.length > 200) break
    }
    return chunks
  })()
  splitter.push(text)
  splitter.close()
  const result = await Promise.race([
    consumed.then(() => true),
    new Promise<false>((resolve) => setTimeout(() => resolve(false), timeoutMs))
  ])
  return result === true
}

describe('normalizeForSpeech — URLs, emails, mentions', () => {
  it('replaces bare http(s) URLs with the word link', () => {
    const out = normalizeForSpeech('see https://example.com/a?b=1 now')
    expect(out).toContain('link')
    expect(out).not.toContain('http')
    expect(out).not.toContain('://')
  })

  it('replaces www URLs', () => {
    const out = normalizeForSpeech('visit www.example.org/x today')
    expect(out).toContain('link')
    expect(out).not.toContain('www.')
  })

  it('keeps the readable text of markdown links, drops the URL', () => {
    const out = normalizeForSpeech('read [the docs](https://docs.example.com/x) first')
    expect(out).toContain('the docs')
    expect(out).not.toContain('docs.example.com')
  })

  it('drops markdown images', () => {
    const out = normalizeForSpeech('look ![alt text](https://img.example.com/a.png) here')
    expect(out).not.toContain('img.example.com')
    expect(out).toContain('look')
    expect(out).toContain('here')
  })

  it('replaces email addresses with the word email', () => {
    const out = normalizeForSpeech('write me at first.last@example.com please')
    expect(out).toContain('email')
    expect(out).not.toContain('@')
  })

  it('speaks @mentions as plain names', () => {
    const out = normalizeForSpeech('thanks @Alice_B for the note')
    expect(out).toContain('Alice_B')
    expect(out).not.toContain('@')
  })

  it('converts any leftover @ so the #343 loop is impossible', () => {
    const out = normalizeForSpeech('reach me weird@word\nlater')
    expect(out).not.toContain('@')
  })
})

describe('normalizeForSpeech — markdown and noise', () => {
  it('replaces fenced code blocks with a spoken placeholder', () => {
    const out = normalizeForSpeech('like this:\n```js\nconst x = 1\n```\nend')
    expect(out).toContain('Code block omitted')
    expect(out).not.toContain('const x')
  })

  it('keeps inline code content', () => {
    expect(normalizeForSpeech('use `npm run build` now')).toContain('npm run build')
  })

  it('unwraps bold, italic and strikethrough', () => {
    const out = normalizeForSpeech('**bold** and *italic* and ~~gone~~')
    expect(out).toContain('bold and italic and gone')
    expect(out).not.toContain('**')
    expect(out).not.toContain('~~')
  })

  it('strips headings, bullets, blockquotes and separators', () => {
    const out = normalizeForSpeech('# Title\n- item one\n- item two\n> quoted\n---\ntext')
    expect(out).not.toContain('#')
    expect(out).not.toMatch(/(^|\s)-\s/)
    expect(out).not.toContain('>')
    expect(out).toContain('item one')
    expect(out).toContain('text')
  })

  it('strips emoji but keeps surrounding words', () => {
    const out = normalizeForSpeech('great 😄 job 🎉 done ✅')
    expect(out).toContain('great')
    expect(out).toContain('done')
    expect(out).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2705}]/u)
  })
})

describe('normalizeForSpeech — abbreviations, numbers, layout', () => {
  it('expands common abbreviations', () => {
    expect(normalizeForSpeech('e.g. cats')).toContain('for example')
    expect(normalizeForSpeech('Dr. Smith')).toContain('Doctor Smith')
  })

  it('keeps decimals and versions intact', () => {
    const out = normalizeForSpeech('version 3.5.1 weighs 2.4 GB')
    expect(out).toContain('3.5.1')
    expect(out).toContain('2.4 GB')
  })

  it('turns paragraphs into sentence boundaries', () => {
    const out = normalizeForSpeech('first paragraph\n\nsecond paragraph')
    expect(out).toMatch(/first paragraph\. second paragraph/)
  })

  it('collapses single newlines to spaces', () => {
    const out = normalizeForSpeech('line one\nline two')
    expect(out).toBe('line one line two')
  })
})

describe('kokoro #343 regression — normalized text never hangs the real splitter', () => {
  const offending = [
    'check https://example.com\nHow are you today?',
    'ping @alice\nThanks for the note.',
    'visit www.site.org/files\nbye now',
    'mail me at a@b.com\ntoday',
    'https://x.com\n',
    '@bob\n'
  ]
  for (const input of offending) {
    it(`completes for: ${JSON.stringify(input)}`, async () => {
      const normalized = normalizeForSpeech(input)
      expect(await splitterCompletes(normalized)).toBe(true)
    })
  }

  it('also completes for long multi-paragraph markdown with links', async () => {
    const md = [
      '# Notes',
      '',
      'See [docs](https://docs.example.com) and https://example.com/a?b=c.',
      '',
      '- point @one',
      '- point two',
      '',
      '```js',
      'const x = 1',
      '```',
      '',
      'Done! 🎉'
    ].join('\n')
    expect(await splitterCompletes(normalizeForSpeech(md))).toBe(true)
  })
})

describe('extractSentences — incremental segmentation', () => {
  it('returns complete sentences and keeps the incomplete tail', () => {
    const r = extractSentences('Hello there. And how')
    expect(r.sentences).toEqual(['Hello there.'])
    expect(r.rest.trim()).toBe('And how')
  })

  it('handles questions, exclamations and ellipses', () => {
    const r = extractSentences('Really? Yes! Wait… okay.')
    expect(r.sentences).toEqual(['Really?', 'Yes!', 'Wait…', 'okay.'])
  })

  it('does not split decimals or versions', () => {
    const r = extractSentences('It costs 3.5 dollars (v1.2.3). Done.')
    expect(r.sentences).toEqual(['It costs 3.5 dollars (v1.2.3).', 'Done.'])
  })

  it('does not split abbreviation-number patterns like "no. 4"', () => {
    const r = extractSentences('See no. 4 below. End.')
    expect(r.sentences).toEqual(['See no. 4 below.', 'End.'])
  })

  it('keeps trailing quotes inside the sentence', () => {
    const r = extractSentences('He said "Stop." Then left.')
    expect(r.sentences).toEqual(['He said "Stop."', 'Then left.'])
  })

  it('splits over-long sentences at a soft break instead of truncating', () => {
    const long = 'word '.repeat(120).trim() // 600 chars, no punctuation
    const r = extractSentences(long)
    expect(r.sentences.length).toBeGreaterThan(1)
    for (const s of r.sentences) expect(s.length).toBeLessThanOrEqual(280)
  })

  it('handles multiple paragraphs as separate sentences', () => {
    const r = extractSentences('One. Two.\n\nThree.')
    expect(r.sentences).toEqual(['One.', 'Two.', 'Three.'])
  })

  it('never produces empty sentences', () => {
    const r = extractSentences('... !!! ...')
    expect(r.sentences.every((s) => s.length > 0)).toBe(true)
  })
})
