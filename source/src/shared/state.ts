/**
 * Minimal dependency-free external store for React (useSyncExternalStore).
 * Keeps all app state in one plain object with a pure-ish update helper.
 */
export type Listener = () => void

export function createStore<T>(initial: T) {
  let state: T = initial
  const listeners = new Set<Listener>()

  const get = (): T => state

  const set = (next: Partial<T> | ((prev: T) => Partial<T>)): void => {
    const patch = typeof next === 'function' ? next(state) : next
    state = { ...state, ...patch }
    for (const l of listeners) l()
  }

  const subscribe = (listener: Listener): (() => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  return { get, set, subscribe }
}
