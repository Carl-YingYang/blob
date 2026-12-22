/**
 * Hotkey accelerator validation. Only modifiers + a key are accepted so a
 * stray single-key shortcut (e.g. "Space") can never hijack normal typing.
 */
import { HOTKEY_MAX_LENGTH, HOTKEY_MODIFIERS } from '@shared/constants'

export function validateHotkey(accelerator: string): { ok: true } | { ok: false; reason: string } {
  if (typeof accelerator !== 'string' || accelerator.trim().length === 0) {
    return { ok: false, reason: 'Shortcut is empty.' }
  }
  if (accelerator.length > HOTKEY_MAX_LENGTH) {
    return { ok: false, reason: 'Shortcut is too long.' }
  }
  const parts = accelerator.split('+').map((p) => p.trim()).filter((p) => p.length > 0)
  if (parts.length < 2) {
    return { ok: false, reason: 'Use at least one modifier (Ctrl/Alt/Shift) plus a key.' }
  }
  if (parts.length > 4) {
    return { ok: false, reason: 'Too many keys in the shortcut.' }
  }
  const modifiers = parts.slice(0, -1)
  const key = parts[parts.length - 1]
  if (!modifiers.every((m) => HOTKEY_MODIFIERS.includes(m))) {
    return { ok: false, reason: `Unknown modifier: ${modifiers.filter((m) => !HOTKEY_MODIFIERS.includes(m)).join(', ')}` }
  }
  if (!/^[A-Za-z0-9]$/.test(key) && !/^(F\d{1,2}|Space|Tab|Enter|Escape|PageUp|PageDown|Home|End|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Backspace|Delete|Insert)$/.test(key)) {
    return { ok: false, reason: `Unsupported key: ${key}` }
  }
  if (key.toLowerCase() === 'space' && modifiers.length === 1 && /ctrl|control|commandorcontrol/i.test(modifiers[0]) === false && !/alt|shift|super|meta/i.test(modifiers[0])) {
    return { ok: false, reason: 'Space needs at least one modifier.' }
  }
  return { ok: true }
}

/** Normalize common spellings so settings round-trips are stable. */
export function normalizeHotkey(accelerator: string): string {
  return accelerator
    .split('+')
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
    .map((p) => {
      const lower = p.toLowerCase()
      if (lower === 'ctrl') return 'Control'
      if (lower === 'cmdorctrl' || lower === 'commandorcontrol') return 'CommandOrControl'
      if (lower === 'meta' || lower === 'cmd') return 'Super'
      return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase()
    })
    .join('+')
}
