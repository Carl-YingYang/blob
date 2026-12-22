import { useEffect, useState } from 'react'
import { faceFor, canTransition } from '@shared/constants'
import { store, setCompanionState } from '../store'
import type { CompanionState, FaceState } from '@shared/types'

const SLEEPY_AFTER_MS = 5 * 60_000

/** Face state derived from the companion state machine + idle sleepiness. */
export function useFace(): FaceState {
  const [, render] = useState(0)
  const [sleepy, setSleepy] = useState(false)

  useEffect(() => store.subscribe(() => render((n) => n + 1)), [])

  useEffect(() => {
    const timer = window.setInterval(() => {
      setSleepy(store.get().companionState === 'idle' && Date.now() - lastActivity() > SLEEPY_AFTER_MS)
    }, 15_000)
    return () => window.clearInterval(timer)
  }, [])

  const state: CompanionState = store.get().companionState
  const face = faceFor(state)
  if (sleepy && face === 'idle') return 'sleepy'
  return face
}

let lastActivityAt = Date.now()
export function touchActivity(): void {
  lastActivityAt = Date.now()
  if (store.get().companionState === 'idle') {
    // waking up from sleepiness is idle -> idle (allowed by identity)
    void canTransition('idle', 'idle')
  }
}

function lastActivity(): number {
  return lastActivityAt
}

/** Guarded state setter with wake-up convenience for UI events. */
export function useWake(): () => void {
  return () => {
    touchActivity()
    const s = store.get().companionState
    if (s === 'idle') setCompanionState('idle')
  }
}
