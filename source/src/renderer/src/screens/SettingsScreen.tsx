import { useCallback, useEffect, useState } from 'react'
import { DEFAULT_HOTKEY, DEFAULT_SYSTEM_PROMPT, MODEL_LIMITS_NOTE, formatBytes } from '@shared/constants'
import type { DisplayMode, NotchPosition, OllamaStatus, Personality, Settings, SttLanguage } from '@shared/types'
import type { LlmCatalogItem, TagModelLite } from '@preload/api-types'
import { store } from '../store'
import { BlobFace } from '../components/BlobFace/BlobFace'

/** Settings (v0.2) — display modes, notch behavior, personality, AI, voice, privacy. */
export default function SettingsScreen(): React.JSX.Element {
  const [settings, setSettingsState] = useState<Settings | null>(store.get().settings)
  const [llmModels, setLlmModels] = useState<LlmCatalogItem[]>([])
  const [ollamaModels, setOllamaModels] = useState<TagModelLite[]>([])
  const [status, setStatus] = useState<OllamaStatus>(store.get().ollamaStatus)
  const [pulls, setPulls] = useState<Record<string, { percent?: number; done?: boolean }>>({})
  const [hotkeyError, setHotkeyError] = useState<string | null>(null)
  const [systemPrompt, setSystemPrompt] = useState<string>(store.get().settings?.systemPrompt ?? DEFAULT_SYSTEM_PROMPT)
  const [ttsVoices, setTtsVoices] = useState<string[]>([])
  const [voiceTestBusy, setVoiceTestBusy] = useState(false)
  const [newHotkey, setNewHotkey] = useState<string>(DEFAULT_HOTKEY)
  const [paused, setPaused] = useState(store.get().paused)

  const update = useCallback((patch: Partial<Settings>): void => {
    void window.blob.setSettings(patch).then((next) => setSettingsState(next))
  }, [])

  useEffect(() => {
    void window.blob.llmModels().then(setLlmModels)
    void window.blob.ollamaStatus().then((r) => {
      setStatus(r.status)
      setOllamaModels(r.models)
    })
    const unsubs = [
      window.blob.onSettingsChanged(({ settings: s, hotkeyError }) => {
        setSettingsState(s)
        setHotkeyError(hotkeyError ?? null)
      }),
      window.blob.onModelsChanged(({ models }) => setOllamaModels(models)),
      window.blob.onPullProgress((p) => setPulls((prev) => ({ ...prev, [p.requestId]: p }))),
      window.blob.onPauseChanged(({ paused }) => setPaused(paused))
    ]
    return () => unsubs.forEach((u) => u())
  }, [])

  if (!settings) return <p className="muted">Loading…</p>

  return (
    <div>
      <div className="row spread">
        <div>
          <h1 style={{ margin: 0 }}>Settings</h1>
          <p className="page-sub" style={{ marginBottom: 0 }}>
            Every control here is real. Jargon lives under "Advanced".
          </p>
        </div>
        <div className="row">
          <BlobFace state={paused ? 'offline' : 'idle'} size={46} />
        </div>
      </div>

      <h2 style={{ marginTop: 18 }}>Windows on screen</h2>
      <div className="card">
        <div className="row spread" style={{ padding: '4px 0' }}>
          <span>Show me</span>
          <select
            value={settings.displayMode}
            onChange={(e) => update({ displayMode: e.target.value as DisplayMode })}
          >
            <option value="both">Dashboard + companion notch (recommended)</option>
            <option value="dashboard">Dashboard only</option>
            <option value="notch">Notch only</option>
          </select>
        </div>
        <div className="row spread" style={{ padding: '4px 0' }}>
          <span>Notch position</span>
          <select
            value={settings.notchPosition}
            onChange={(e) => update({ notchPosition: e.target.value as NotchPosition })}
            disabled={computeTargetsDisabled(settings)}
          >
            <option value="top-center">Top center</option>
            <option value="top-left">Top left</option>
            <option value="top-right">Top right</option>
            <option value="bottom-center">Bottom center</option>
          </select>
        </div>
        <Toggle
          label="Notch stays on top of other windows (default OFF)"
          checked={settings.notchAlwaysOnTop}
          onChange={(v) => update({ notchAlwaysOnTop: v })}
        />
        <Toggle
          label="Dashboard stays on top of other windows (default OFF)"
          checked={settings.dashboardAlwaysOnTop}
          onChange={(v) => update({ dashboardAlwaysOnTop: v })}
        />
        <p className="muted">
          The notch never blocks clicks outside its shape and never steals focus unless you summon it with the hotkey.
        </p>
      </div>

      <h2>AI (built-in brain)</h2>
      <div className="card">
        {llmModels.map((m) => (
          <div key={m.id} className="row spread" style={{ padding: '6px 0' }}>
            <span>
              <b>{m.label}</b>{' '}
              <span className="muted">
                ~{formatBytes(m.sizeBytes)} · {m.license} · {m.note}
              </span>
            </span>
            <button
              className={settings.llmModelId === m.id ? 'small primary' : 'small'}
              disabled={settings.llmModelId === m.id}
              onClick={() => update({ llmModelId: m.id })}
            >
              {settings.llmModelId === m.id ? 'Selected' : 'Use'}
            </button>
          </div>
        ))}
        <p className="muted">
          Switching models: download happens in Setup &amp; Health (one tap, with progress + resume).
        </p>
        <p className="muted" style={{ marginTop: 6 }}>
          {MODEL_LIMITS_NOTE}
        </p>
      </div>

      <h2>Personality</h2>
      <div className="card">
        <div className="row wrap">
          {(['playful', 'chill', 'professional'] as Personality[]).map((p) => (
            <button
              key={p}
              className={settings.personality === p ? 'primary' : ''}
              style={{ textTransform: 'capitalize' }}
              onClick={() => update({ personality: p })}
            >
              {p}
            </button>
          ))}
        </div>
        <p className="muted" style={{ marginTop: 8 }}>
          Playful jokes around; Chill keeps it warm and easy; Professional stays focused. All modes stay kind, short
          (1-3 sentences unless asked) and honest.
        </p>
        <p className="muted" style={{ marginTop: 10 }}>
          <b>Advanced:</b> editable system prompt (Blob's personality instructions):
        </p>
        <textarea
          rows={4}
          value={systemPrompt}
          onChange={(e) => setSystemPrompt(e.target.value)}
          onBlur={() => update({ systemPrompt })}
          style={{ marginTop: 4, fontSize: 13 }}
        />
        <button
          className="small"
          style={{ marginTop: 6 }}
          onClick={() => {
            setSystemPrompt(DEFAULT_SYSTEM_PROMPT)
            update({ systemPrompt: DEFAULT_SYSTEM_PROMPT })
          }}
        >
          Restore default
        </button>
      </div>

      <h2>Voice</h2>
      <div className="card">
        <Toggle
          label="Enable microphone input (push-to-talk)"
          checked={settings.voiceEnabled}
          onChange={(v) => update({ voiceEnabled: v })}
        />
        <Toggle
          label="Speak replies aloud (Kokoro — English voices)"
          checked={settings.ttsEnabled}
          onChange={(v) => update({ ttsEnabled: v })}
        />
        <div className="row spread" style={{ marginTop: 6 }}>
          <span>Speech language (Whisper)</span>
          <select value={settings.sttLanguage} onChange={(e) => update({ sttLanguage: e.target.value as SttLanguage })}>
            <option value="auto">Auto-detect</option>
            <option value="en">English</option>
            <option value="tl">Tagalog / Filipino</option>
          </select>
        </div>
        <div className="row spread" style={{ marginTop: 8 }}>
          <span>Speech speed</span>
          <input
            type="range"
            min={0.6}
            max={1.6}
            step={0.1}
            value={settings.speechRate}
            onChange={(e) => update({ speechRate: Number(e.target.value) })}
          />
          <span className="muted">{settings.speechRate.toFixed(1)}×</span>
        </div>
        <VoiceButtons
          settings={settings}
          ttsVoices={ttsVoices}
          setTtsVoices={setTtsVoices}
          voiceTestBusy={voiceTestBusy}
          setVoiceTestBusy={setVoiceTestBusy}
          update={update}
        />
        <p className="muted" style={{ marginTop: 8 }}>
          Note: Kokoro speaks English only — no Tagalog voice exists yet. Filipino/Tagalog speech can be transcribed
          (Whisper) but replies are spoken in English.
        </p>
      </div>

      <h2>Global hotkey</h2>
      <div className="card">
        <p className="muted">
          Current: <span className="kbd">{settings.hotkey}</span>
          {hotkeyError && <span className="pill missing"> {hotkeyError}</span>}
        </p>
        <div className="row">
          <input type="text" value={newHotkey} onChange={(e) => setNewHotkey(e.target.value)} style={{ width: 220 }} aria-label="New shortcut" />
          <button
            className="small"
            onClick={() => {
              update({ hotkey: newHotkey })
              setTimeout(() => setNewHotkey(store.get().settings?.hotkey ?? newHotkey), 300)
            }}
          >
            Change shortcut
          </button>
        </div>
        <p className="muted">Examples: Control+Alt+Space, Control+Shift+B, Alt+F2. Win-key combos are often reserved by Windows.</p>
      </div>

      <h2>Privacy</h2>
      <div className="card">
        <Toggle
          label="Share active application context (app name + window title only)"
          checked={settings.shareContext}
          onChange={(v) => update({ shareContext: v })}
        />
        <Toggle
          label="Remember conversations on this PC (default OFF — memory only)"
          checked={settings.rememberConversations}
          onChange={(v) => update({ rememberConversations: v })}
        />
        <div className="row" style={{ marginTop: 8 }}>
          <button className="small danger" onClick={() => void window.blob.deleteConversation()}>
            Delete saved conversations
          </button>
          <button className="small danger" onClick={() => void window.blob.resetPrivacy()}>
            Reset privacy settings
          </button>
        </div>
        <p className="muted" style={{ marginTop: 8 }}>
          Nothing leaves your PC: chat runs inside Blob, speech runs inside Blob, and only model downloads (which you
          click) touch the internet from a fixed allowlist of hosts.
        </p>
      </div>

      <h2>Advanced: use my own Ollama</h2>
      <div className="card">
        <Toggle
          label="Use Ollama instead of the built-in engine (for experts)"
          checked={settings.backend === 'ollama'}
          onChange={(v) => update({ backend: v ? 'ollama' : 'embedded' })}
        />
        {settings.backend === 'ollama' && (
          <div>
            <p className="muted">
              Ollama service: <b>{status === 'ready' ? 'Ready' : status === 'checking' ? 'Checking…' : 'Not detected'}</b> ·{' '}
              <button
                className="small"
                onClick={() =>
                  void window.blob.ollamaStatus().then((r) => {
                    setStatus(r.status)
                    setOllamaModels(r.models)
                  })
                }
              >
                Refresh
              </button>
            </p>
            {ollamaModels.map((m) => (
              <div key={m.name} className="row spread" style={{ padding: '5px 0' }}>
                <span>{m.name}</span>
                <button
                  className={settings.selectedModel === m.name ? 'small primary' : 'small'}
                  disabled={settings.selectedModel === m.name}
                  onClick={() => update({ selectedModel: m.name })}
                >
                  {settings.selectedModel === m.name ? 'Selected' : 'Select'}
                </button>
              </div>
            ))}
            {Object.entries(pulls)
              .filter(([, p]) => !p.done && p.percent !== undefined)
              .map(([id, p]) => (
                <div key={id} className="gap-col" style={{ marginTop: 6 }}>
                  <div className="progress">
                    <div className="progress-bar" style={{ width: `${Math.max(2, p.percent ?? 0)}%` }} />
                  </div>
                </div>
              ))}
            <p className="muted" style={{ marginTop: 6 }}>
              Pull new models with <span className="kbd">ollama pull qwen3:0.6b</span> (or any tag), then press Refresh.
            </p>
          </div>
        )}
      </div>
    </div>
  )
}

function computeTargetsDisabled(settings: Settings): boolean {
  return computeTargetsSafe(settings).notch === false
}

function computeTargetsSafe(settings: Settings): { dashboard: boolean; notch: boolean } {
  switch (settings.displayMode) {
    case 'dashboard':
      return { dashboard: true, notch: false }
    case 'notch':
      return { dashboard: false, notch: true }
    default:
      return { dashboard: true, notch: true }
  }
}

function Toggle(p: { label: string; checked: boolean; onChange: (v: boolean) => void }): React.JSX.Element {
  return (
    <div className="row spread" style={{ padding: '6px 0' }}>
      <span>{p.label}</span>
      <input type="checkbox" checked={p.checked} onChange={(e) => p.onChange(e.target.checked)} />
    </div>
  )
}

function VoiceButtons(p: {
  settings: Settings
  ttsVoices: string[]
  setTtsVoices: (v: string[]) => void
  voiceTestBusy: boolean
  setVoiceTestBusy: (v: boolean) => void
  update: (patch: Partial<Settings>) => void
}): React.JSX.Element {
  const [micTest, setMicTest] = useState<string | null>(null)
  const listVoices = async (): Promise<void> => {
    const { TextToSpeech } = await import('../services/speech/TextToSpeech')
    const engine = new TextToSpeech()
    try {
      p.setTtsVoices(await engine.load())
    } catch (err) {
      p.setTtsVoices([`Failed: ${err instanceof Error ? err.message : 'unknown'}`])
    } finally {
      engine.dispose()
    }
  }
  const testVoice = async (): Promise<void> => {
    p.setVoiceTestBusy(true)
    try {
      const { TextToSpeech } = await import('../services/speech/TextToSpeech')
      const engine = new TextToSpeech()
      await engine.load()
      await engine.speak('Hello! I am Blob, your desktop buddy.', p.settings.ttsVoice ?? 'af_heart', p.settings.speechRate, `t-${Date.now()}`)
      engine.dispose()
    } finally {
      p.setVoiceTestBusy(false)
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
  }
  return (
    <div>
      <div className="row spread" style={{ marginTop: 8 }}>
        <span>Voice</span>
        <select
          value={p.settings.ttsVoice ?? 'af_heart'}
          onChange={(e) => p.update({ ttsVoice: e.target.value })}
          disabled={p.ttsVoices.length === 0}
        >
          {p.ttsVoices.length === 0 && <option value="af_heart">af_heart (default)</option>}
          {p.ttsVoices.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
      </div>
      <div className="row wrap" style={{ marginTop: 10 }}>
        <button className="small" onClick={() => void listVoices()}>
          List available voices
        </button>
        <button className="small primary" onClick={() => void testVoice()} disabled={p.voiceTestBusy}>
          {p.voiceTestBusy ? 'Speaking…' : 'Test voice'}
        </button>
        <button className="small" onClick={() => void testMic()}>
          Test microphone
        </button>
        {micTest && <span className="muted">{micTest}</span>}
      </div>
    </div>
  )
}
