import { describe, expect, it } from 'vitest'
import { normalizeHotkey, validateHotkey } from '../src/main/shortcuts/hotkey'
import { DEFAULT_HOTKEY } from '../src/shared/constants'

describe('hotkey validation', () => {
  it('accepts the default shortcut', () => {
    expect(validateHotkey(DEFAULT_HOTKEY)).toEqual({ ok: true })
  })

  it('accepts other valid combos', () => {
    expect(validateHotkey('Control+Shift+B').ok).toBe(true)
    expect(validateHotkey('Alt+F2').ok).toBe(true)
    expect(validateHotkey('Ctrl+Alt+K').ok).toBe(true)
  })

  it('rejects a bare key with no modifier', () => {
    expect(validateHotkey('Space').ok).toBe(false)
    expect(validateHotkey('B').ok).toBe(false)
  })

  it('rejects garbage and overlong input', () => {
    expect(validateHotkey('').ok).toBe(false)
    expect(validateHotkey('Not+A+Real+Thing+Here+X').ok).toBe(false)
    expect(validateHotkey('F1+F2+F3+F4+F5').ok).toBe(false)
  })

  it('rejects unknown modifiers', () => {
    expect(validateHotkey('CapsLock+B').ok).toBe(false)
  })
})

describe('hotkey normalization', () => {
  it('maps Ctrl to Control and lowercases keys', () => {
    expect(normalizeHotkey('ctrl+alt+space')).toBe('Control+Alt+Space')
    expect(normalizeHotkey(' CommandOrControl + b ')).toBe('CommandOrControl+B')
    expect(normalizeHotkey('meta+shift+f2')).toBe('Super+Shift+F2')
  })
})
