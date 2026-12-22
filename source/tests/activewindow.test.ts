import { describe, expect, it } from 'vitest'
import { parseActiveWindowLine } from '../src/main/services/activeWindow'

describe('active window output parser', () => {
  it('parses a normal line', () => {
    const ctx = parseActiveWindowLine('BLOB|||Claude - Conversation|||firefox|||firefox.exe', 1234)
    expect(ctx).toEqual({
      appName: 'firefox',
      processName: 'firefox',
      windowTitle: 'Claude - Conversation',
      capturedAt: 1234
    })
  })

  it('strips .exe from the app name but keeps the process', () => {
    const ctx = parseActiveWindowLine('BLOB|||Untitled - Notepad|||notepad|||Notepad.exe')
    expect(ctx?.appName).toBe('Notepad')
    expect(ctx?.processName).toBe('notepad')
  })

  it('falls back to the process name when the exe is unknown', () => {
    const ctx = parseActiveWindowLine('BLOB|||Some Window|||brave|||unknown')
    expect(ctx?.appName).toBe('brave')
  })

  it('returns null for no-window and malformed input', () => {
    expect(parseActiveWindowLine('BLOB|||no-window|||no-window|||no-window')).toBeNull()
    expect(parseActiveWindowLine('BLOB|||only-two|||parts')).toBeNull()
    expect(parseActiveWindowLine('random output line')).toBeNull()
    expect(parseActiveWindowLine('')).toBeNull()
  })

  it('never treats a pipe character inside titles as a separator', () => {
    const ctx = parseActiveWindowLine('BLOB|||Docs | page 1|||chrome|||chrome.exe')
    expect(ctx?.windowTitle).toBe('Docs | page 1')
  })
})
