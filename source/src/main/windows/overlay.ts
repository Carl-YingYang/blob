/**
 * Floating companion overlay ("notch").
 * Collapsed: face only. Expanded: face + quick input.
 * Position/always-on-top are USER CHOICES (R4, defaults: top-center, OFF).
 * Per-monitor aware: it lives on the display that currently holds the mouse.
 */
import { BrowserWindow, screen } from 'electron'
import { computeNotchBounds } from './notchPosition'
import type { NotchPosition } from '@shared/types'

export const COLLAPSED_SIZE = { width: 360, height: 148 }
export const EXPANDED_SIZE = { width: 430, height: 660 }

let overlay: BrowserWindow | null = null
let expanded = false
let visible = false
let position: NotchPosition = 'top-center'
let alwaysOnTop = false
let clickThrough = false

export interface NotchOptions {
  position: NotchPosition
  alwaysOnTop: boolean
  visibleByDefault: boolean
}

export function createOverlay(rendererUrl: string, preloadPath: string, options: NotchOptions): BrowserWindow {
  position = options.position
  alwaysOnTop = options.alwaysOnTop
  overlay = new BrowserWindow({
    ...computeNotchBounds(position, screen.getPrimaryDisplay().workArea),
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    show: false,
    alwaysOnTop,
    hasShadow: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  })
  if (alwaysOnTop) overlay.setAlwaysOnTop(true, 'screen-saver')
  overlay.webContents.on('before-input-event', (_event, input) => {
    // Escape collapses the expanded overlay (main-process side).
    if (input.type === 'keyDown' && input.key === 'Escape') {
      collapseOverlay()
    }
  })
  void overlay.loadURL(`${rendererUrl}/index.html#/companion`)
  expanded = false
  visible = options.visibleByDefault
  if (visible) overlay.showInactive()
  return overlay
}

export function getOverlay(): BrowserWindow | null {
  if (overlay && !overlay.isDestroyed()) return overlay
  overlay = null
  return null
}

export function isOverlayExpanded(): boolean {
  return expanded
}

/** The display the mouse pointer is on (per-monitor aware), else primary. */
function targetDisplay(): Electron.Display {
  try {
    const p = screen.getCursorScreenPoint()
    const d = screen.getDisplayNearestPoint(p)
    if (d) return d
  } catch {
    /* fall through */
  }
  return screen.getPrimaryDisplay()
}

function reposition(): void {
  const win = getOverlay()
  if (!win) return
  const { workArea } = targetDisplay()
  const size = expanded ? EXPANDED_SIZE : COLLAPSED_SIZE
  win.setBounds(computeNotchBounds(position, workArea, size))
}

/** Apply the user's always-on-top + position choices after settings change. */
export function applyNotchPreferences(next: { position: NotchPosition; alwaysOnTop: boolean }): void {
  position = next.position
  alwaysOnTop = next.alwaysOnTop
  const win = getOverlay()
  if (!win) return
  win.setAlwaysOnTop(alwaysOnTop, alwaysOnTop ? 'screen-saver' : 'floating')
  reposition()
}

export function expandOverlay(focus: boolean): void {
  const win = getOverlay()
  if (!win) return
  expanded = true
  reposition()
  if (focus) {
    win.show()
    win.focus()
  } else {
    win.showInactive()
  }
  setClickThrough(false)
  win.webContents.send('blob:overlay:expanded-changed', { expanded: true })
}

export function collapseOverlay(): void {
  const win = getOverlay()
  if (!win) return
  expanded = false
  reposition()
  win.blur()
  win.webContents.send('blob:overlay:expanded-changed', { expanded: false })
}

export function toggleOverlay(focus: boolean): void {
  if (expanded) collapseOverlay()
  else expandOverlay(focus)
}

export function setOverlayVisible(show: boolean, focus = false): void {
  const win = getOverlay()
  if (!win) return
  visible = show
  if (show) {
    if (focus) win.show()
    else win.showInactive()
  } else {
    win.hide()
  }
}

export function isOverlayVisible(): boolean {
  return visible
}

/**
 * R4: the notch must never block clicks outside its visible shapes. The
 * renderer reports whether the cursor is over a real UI element; when it is
 * not, the whole window passes clicks through to whatever is behind it.
 */
export function setClickThrough(enabled: boolean): void {
  const win = getOverlay()
  if (!win) return
  if (clickThrough === enabled) return
  clickThrough = enabled
  win.setIgnoreMouseEvents(enabled, { forward: true })
}
