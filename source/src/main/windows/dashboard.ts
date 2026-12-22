/**
 * Dashboard (R3) — the main app window: Home / Chat / Setup & Health /
 * Settings. Closing it hides to tray; the app stays alive until Quit.
 */
import { BrowserWindow } from 'electron'

let dashboard: BrowserWindow | null = null

export function createDashboard(rendererUrl: string, preloadFile: string): BrowserWindow {
  if (dashboard && !dashboard.isDestroyed()) return dashboard
  dashboard = new BrowserWindow({
    width: 1020,
    height: 700,
    minWidth: 760,
    minHeight: 560,
    title: 'Blob',
    show: false,
    backgroundColor: '#00000000',
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadFile,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  })
  dashboard.once('ready-to-show', () => dashboard?.show())
  // Close-to-tray: only Quit (tray menu) really exits.
  dashboard.on('close', (event) => {
    if ((globalThis as { __BLOB_QUITTING__?: boolean }).__BLOB_QUITTING__ !== true) {
      event.preventDefault()
      dashboard?.hide()
    }
  })
  dashboard.on('closed', () => {
    dashboard = null
  })
  dashboard.on('focus', () => applyDashboardAlwaysOnTop())
  void dashboard.loadURL(`${rendererUrl}/index.html#/dashboard`)
  return dashboard
}

export function getDashboard(): BrowserWindow | null {
  if (dashboard && !dashboard.isDestroyed()) return dashboard
  dashboard = null
  return null
}

export function showDashboard(focus = true): void {
  const win = getDashboard()
  if (!win) return
  if (focus) {
    win.show()
    win.focus()
  } else {
    win.showInactive()
  }
}

/** Always-on-top is the user's choice (R4, default OFF). */
export function applyDashboardAlwaysOnTop(): void {
  const win = getDashboard()
  if (!win) return
  // Read from the controller via a global set at startup to avoid a cycle.
  const get = (globalThis as { __BLOB_SETTINGS_GET__?: () => boolean }).__BLOB_SETTINGS_GET__
  win.setAlwaysOnTop(get ? Boolean(get()) : false)
}

export function closeDashboardForQuit(): void {
  dashboard?.destroy()
  dashboard = null
}
