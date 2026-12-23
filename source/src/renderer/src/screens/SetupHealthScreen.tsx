import { useCallback, useEffect, useState } from 'react'
import { formatBytes } from '@shared/constants'
import { store } from '../store'
import type { HealthComponent } from '@shared/types'
import { getStt, getTts } from '../hooks/chat'

/**
 * Setup & Health (R2) — permanent page. Every component has a status pill and
 * a Fix button. "Get Blob ready" downloads the brain with real progress.
 */
export default function SetupHealthScreen(): React.JSX.Element {
  const [, render] = useState(0)
  const [micTest, setMicTest] = useState<string | null>(null)

  useEffect(() => store.subscribe(() => render((n) => n + 1)), [])
  useEffect(() => {
    void refresh()
    const unsubs = [
      window.blob.onDownloadProgress((p) => {
        store.set({ llmDownload: p })
        if (p.done) void refresh()
      }),
      window.blob.onLlmState((llm) => {
        store.set({ llm })
      })
    ]
    return () => unsubs.forEach((u) => u())
  }, [])

  const refresh = useCallback(async (): Promise<void> => {
    const health = await window.blob.health()
    store.set({ health })
    store.set({ llm: await window.blob.llmState() })
  }, [])

  const health = store.get().health
  const llm = store.get().llm
  const dl = store.get().llmDownload
  const downloading = dl !== null && dl.done !== true

  const overallPercent =
    dl?.percent !== undefined
      ? dl.percent
      : llm?.verified
        ? 100
        : 0

  const runFix = async (c: HealthComponent): Promise<void> => {
    if (c.fix === 'download-llm') {
      await window.blob.getReady(`fix-${Date.now()}`)
      return
    }
    if (c.fix === 'download-stt') {
      await downloadStt()
      return
    }
    if (c.fix === 'download-tts') {
      await downloadTts()
      return
    }
    if (c.fix === 'test-mic') {
      await testMic()
      return
    }
    if (c.fix === 'open-ai-settings') {
      store.set({ dashboardTab: 'settings' })
      return
    }
    await window.blob.fixHealth(c.fix!)
    await refresh()
  }

  const downloadStt = async (): Promise<void> => {
    const engine = getStt()
    engine.configure({
      onProgress: (_files, pct) => setSttPct(pct),
      onState: (s) => {
        if (s === 'ready') {
          void window.blob.setSettings({ whisperDownloaded: true })
          void refresh()
        }
      }
    })
    try {
      await engine.load()
      await window.blob.setSettings({ whisperDownloaded: true })
    } finally {
      await refresh()
    }
  }

  const downloadTts = async (): Promise<void> => {
    const engine = getTts()
    try {
      await engine.load()
      await window.blob.setSettings({ kokoroDownloaded: true })
    } finally {
      await refresh()
    }
  }

  const testMic = async (): Promise<void> => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      for (const t of stream.getTracks()) t.stop()
      setMicTest('Microphone is working.')
      void window.blob.reportMic(true)
    } catch (err) {
      setMicTest(`Microphone problem: ${err instanceof Error ? err.message : 'unknown'}`)
      void window.blob.reportMic(false)
    }
    await refresh()
  }

  const [sttPct, setSttPct] = useState<number | null>(null)
  const [ttsPct, setTtsPct] = useState<number | null>(null)

  // v0.4: the shared TTS engine accumulates listeners, so subscribe ONCE per
  // mount (not per download click) and unsubscribe on unmount.
  useEffect(() => {
    return getTts().configure({
      onProgress: (pct) => setTtsPct(pct),
      onState: (s) => {
        if (s === 'ready') {
          void window.blob.setSettings({ kokoroDownloaded: true })
          void refresh()
        }
      }
    })
  }, [refresh])

  const loadNow = async (): Promise<void> => {
    await window.blob.loadLlmNow()
    await refresh()
  }

  if (!health) return <p className="muted">Checking Blob's health…</p>

  return (
    <div>
      <h1>Setup &amp; Health</h1>
      <p className="page-sub">
        Everything Blob needs, with honest status. Nothing downloads until you press a button.
      </p>

      {!health.ready && (
        <div className="setup-banner">
          <span>⚠️ Blob isn't ready yet — the brain is missing, so chat is disabled.</span>
        </div>
      )}

      <div className="card">
        <div className="row spread">
          <h3 style={{ margin: 0 }}>🧠 Get Blob ready</h3>
          {llm?.verified && <span className="pill ready">Brain ready</span>}
        </div>
        <p className="muted">
          Downloads the built-in language model (about {formatBytes(397_705_472)} for the small one), checks it, and
          prepares chat. One tap — no other program needed.
        </p>
        {downloading ? (
          <div className="gap-col">
            <div className="progress">
              <div className="progress-bar" style={{ width: `${Math.max(2, overallPercent)}%` }} />
            </div>
            <div className="row spread">
              <span className="muted">
                Downloading… {overallPercent.toFixed(1)}%{dl?.resumed ? ' (resumed)' : ''}
              </span>
              <button className="small danger" onClick={() => void window.blob.cancelGetReady()}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="row wrap">
            {!llm?.verified && (
              <button className="primary big" onClick={() => void window.blob.getReady(`ready-${Date.now()}`)}>
                Get Blob ready
              </button>
            )}
            {llm?.verified && llm?.state !== 'ready' && (
              <button className="primary" onClick={() => void loadNow()}>
                Load now
              </button>
            )}
            {llm?.state === 'ready' && (
              <button onClick={() => void window.blob.unloadLlm()}>Unload model (free memory)</button>
            )}
            {dl?.error && <span className="msg error">{dl.error}</span>}
            {llm?.error && <span className="msg error">{llm.error}</span>}
          </div>
        )}
        {llm?.verified && (
          <p className="muted" style={{ marginTop: 6 }}>
            Model verified on disk (checksum checked). You can pick a bigger model in Settings → AI.
          </p>
        )}
      </div>

      <div className="card">
        <h3>Components</h3>
        {health.components.map((c) => (
          <div key={c.id} className="health-row">
            <span className="health-emoji">{c.emoji}</span>
            <div className="health-label">
              <b>{c.label}</b>
              {c.optional && <span className="muted"> · optional</span>}
              <div className="muted">{c.detail}</div>
              {c.id === 'ears' && sttPct !== null && sttPct < 100 && (
                <div className="progress" style={{ marginTop: 6 }}>
                  <div className="progress-bar" style={{ width: `${Math.max(2, sttPct)}%` }} />
                </div>
              )}
              {c.id === 'voice' && ttsPct !== null && ttsPct < 100 && (
                <div className="progress" style={{ marginTop: 6 }}>
                  <div className="progress-bar" style={{ width: `${Math.max(2, ttsPct)}%` }} />
                </div>
              )}
            </div>
            <span className={`pill ${c.status}`}>
              {c.status === 'ready' ? 'Ready' : c.status === 'off' ? 'Off' : c.status === 'warning' ? 'Warning' : 'Missing'}
            </span>
            {c.fix && (
              <button className="small" onClick={() => void runFix(c)}>
                {c.fixLabel ?? 'Fix'}
              </button>
            )}
          </div>
        ))}
        {micTest && <p className="muted" style={{ marginTop: 8 }}>{micTest}</p>}
      </div>

      <div className="card">
        <h3>Run setup again</h3>
        <p className="muted">
          You can always come back to this page from Settings or the tray menu. Nothing here is one-time; "Skip" never
          locks you out.
        </p>
      </div>
    </div>
  )
}
