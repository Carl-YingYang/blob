/**
 * Minimal, privacy-safe speech performance diagnostics (v0.4).
 *
 * Collects timing-only metrics per speech session. NEVER logs API keys,
 * tokens, conversation content or raw personal data — only request ids,
 * lengths and durations. Debug output is disabled by default and enabled
 * with `localStorage.setItem('blobDebugPerf', '1')` (easy to disable:
 * delete the key or set it to '0').
 */
export interface SpeechPerfSummary {
  requestId: string
  /** Session start → first complete sentence flushed to the worker. */
  firstSentenceMs: number | null
  /** Session start → first audio chunk received from the worker. */
  firstChunkMs: number | null
  /** Session start → first chunk actually scheduled for playback. */
  firstPlayMs: number | null
  /** Number of audio chunks produced for this session. */
  chunks: number
  /** Σ worker-reported generation time across chunks. */
  totalGenMs: number
  /** Σ audio duration across chunks. */
  totalAudioMs: number
  /** Real-time factor: generation time / audio duration (<1 = faster than playback). */
  rtf: number | null
  /** Silence between consecutive chunk arrivals beyond the previous chunk's duration. */
  avgGapMs: number | null
  maxGapMs: number | null
  /** Wall time from first audible chunk to drained queue. */
  totalPlaybackMs: number | null
}

export function perfEnabled(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem('blobDebugPerf') === '1'
  } catch {
    return false
  }
}

export function logPerf(summary: SpeechPerfSummary): void {
  if (!perfEnabled()) return
  console.info('[blob-perf]', {
    requestId: summary.requestId,
    firstSentenceMs: summary.firstSentenceMs,
    firstChunkMs: summary.firstChunkMs,
    firstPlayMs: summary.firstPlayMs,
    chunks: summary.chunks,
    totalGenMs: Math.round(summary.totalGenMs),
    totalAudioMs: Math.round(summary.totalAudioMs),
    rtf: summary.rtf === null ? null : Number(summary.rtf.toFixed(2)),
    avgGapMs: summary.avgGapMs === null ? null : Math.round(summary.avgGapMs),
    maxGapMs: summary.maxGapMs === null ? null : Math.round(summary.maxGapMs),
    totalPlaybackMs: summary.totalPlaybackMs === null ? null : Math.round(summary.totalPlaybackMs)
  })
}

/** Log a single timing event (e.g. LLM first token) when perf debug is on. */
export function logEvent(name: string, requestId: string, atMs: number): void {
  if (!perfEnabled()) return
  console.info('[blob-perf]', { event: name, requestId, atMs: Math.round(atMs) })
}
