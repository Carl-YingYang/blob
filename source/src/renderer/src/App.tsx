import { useEffect } from 'react'
import { store, mergePullProgress, setCompanionState } from './store'
import Dashboard from './screens/Dashboard'
import NotchScreen from './screens/Notch'
import SmokeScreen from './screens/Smoke'
import { wireChatChunks, stopEverything, getTts } from './hooks/chat'
import type { PullProgress, Settings } from '@shared/types'
import type { TagModelLite } from '@preload/api-types'

function currentScreen(): 'companion' | 'dashboard' | 'smoke' {
  const hash = window.location.hash.replace(/^#\//, '')
  if (hash === 'dashboard') return 'dashboard'
  if (hash === 'smoke') return 'smoke'
  return 'companion'
}

export default function App(): React.JSX.Element {
  const screen = currentScreen()

  useEffect(() => {
    let disposed = false
    // Initial fetches
    void window.blob.getSettings().then((settings: Settings) => {
      if (!disposed) store.set({ settings })
    })
    void window.blob.ollamaStatus().then((res) => {
      if (!disposed) store.set({ ollamaStatus: res.status, models: res.models as TagModelLite[] })
    })
    void window.blob.getContext().then((ctx) => {
      if (!disposed) store.set({ context: ctx })
    })
    void window.blob.llmState().then((llm) => {
      if (!disposed) store.set({ llm })
    })
    void window.blob.health().then((health) => {
      if (!disposed) store.set({ health })
    })

    // Live pushes
    const unsubs = [
      window.blob.onSettingsChanged(({ settings }: { settings: Settings }) => {
        const prevTts = store.get().settings?.ttsEnabled
        store.set({ settings })
        // Disabling speech mid-response must stop audio immediately.
        if (prevTts && settings && !settings.ttsEnabled) getTts().stopPlayback()
      }),
      window.blob.onModelsChanged(({ models }) => store.set({ models: models as TagModelLite[] })),
      window.blob.onContextChanged((ctx) => store.set({ context: ctx })),
      window.blob.onExpandedChanged(({ expanded }) => store.set({ expanded })),
      window.blob.onPauseChanged(({ paused }) => {
        store.set({ paused })
        if (paused) stopEverything()
      }),
      window.blob.onPullProgress((p: PullProgress) => {
        store.set((prev) => ({ pullProgress: mergePullProgress(prev.pullProgress, p) }))
      }),
      window.blob.onCompanionState(({ state }) => {
        // Main always pushes legal transitions; mirror it into the store.
        setCompanionState(state)
        store.set({ companionState: state })
      }),
      window.blob.onLlmState((llm) => store.set({ llm })),
      window.blob.onDownloadProgress((p) => {
        store.set({ llmDownload: p })
        if (p.done) void window.blob.health().then((health) => store.set({ health }))
      }),
      // v0.4: speech is driven live by the chunk handler (no post-done speak).
      wireChatChunks()
    ]
    return () => {
      disposed = true
      for (const u of unsubs) u()
    }
  }, [])

  if (screen === 'dashboard') return <Dashboard />
  if (screen === 'smoke') return <SmokeScreen />
  return <NotchScreen />
}
