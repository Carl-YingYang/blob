import { useEffect, useState } from 'react'
import { faceFor, MODEL_LIMITS_NOTE } from '@shared/constants'
import { store } from '../store'
import { BlobFace } from '../components/BlobFace/BlobFace'

export default function HomeScreen({ onNavigate }: { onNavigate: (tab: 'chat' | 'setup' | 'settings') => void }): React.JSX.Element {
  const [, render] = useState(0)
  useEffect(() => store.subscribe(() => render((n) => n + 1)), [])

  const state = store.get().companionState
  const face = faceFor(state)
  const llm = store.get().llm
  const health = store.get().health
  const paused = store.get().paused
  const settings = store.get().settings

  const brainOk = health?.ready === true
  const statusText = paused
    ? 'Paused — open the tray menu to wake me up.'
    : llm?.state === 'ready'
      ? 'Ready to chat!'
      : brainOk
        ? 'Brain downloaded — loading…'
        : 'Not set up yet.'

  return (
    <div>
      {health && !health.ready && (
        <div className="setup-banner">
          <span>⚠️ Blob isn't ready yet — finish setup so I can think.</span>
          <button className="primary small" onClick={() => onNavigate('setup')}>
            Finish setup
          </button>
        </div>
      )}

      <div className="hero">
        <BlobFace state={face} size={190} />
        <div className="hero-status">{statusText}</div>
        <div className="hero-sub">
          {settings ? (
            <>
              I'm <b>{settings.buddyName}</b> — a small, local AI buddy. I run on your PC, I can chat and joke around,
              and I never send anything to the internet. {MODEL_LIMITS_NOTE}
            </>
          ) : (
            'Loading…'
          )}
        </div>
        <div className="quick-actions">
          <button className="primary big" onClick={() => onNavigate('chat')}>
            Chat with me
          </button>
          {!brainOk && (
            <button className="big" onClick={() => onNavigate('setup')}>
              Get Blob ready
            </button>
          )}
          <button onClick={() => onNavigate('setup')}>Setup &amp; Health</button>
          <button onClick={() => onNavigate('settings')}>Settings</button>
        </div>
      </div>

      {store.get().ramWarned && (
        <div className="card">
          <h3>Memory note</h3>
          <p className="muted">
            Your PC is running low on free RAM, so Blob may keep voice features unloaded until memory frees up. Text
            chat always works.
          </p>
        </div>
      )}
    </div>
  )
}
