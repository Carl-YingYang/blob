/**
 * Test helpers: a store-based companion-state guard that mirrors the
 * renderer's setCompanionState without importing Electron-dependent code.
 */
import { canTransition } from '../src/shared/constants'
import type { CompanionState } from '../src/shared/types'
import { createStore } from '../src/shared/state'
import { appendMessage, mergePullProgress, patchMessage } from '../src/renderer/src/store'

export function setCompanionStateSafe(current: CompanionState, next: CompanionState): boolean {
  if (!canTransition(current, next)) return false
  return true
}

export { appendMessage, createStore, mergePullProgress, patchMessage }
