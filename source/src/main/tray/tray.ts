/**
 * System tray icon + menu. Closing the settings window hides the app to the
 * tray; only explicit Quit terminates everything.
 */
import { app, Menu, nativeImage, Tray } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import type { AppController } from '../controller'

let tray: Tray | null = null

/** Find tray icon: packaged resources first, then project resources (dev). */
function trayIconPath(): string | null {
  const candidates = process.resourcesPath
    ? [path.join(process.resourcesPath, 'tray.png'), path.join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'tray.png')]
    : []
  const dev = path.join(__dirname, '../../resources/tray.png')
  const dev2 = path.join(__dirname, '../../../resources/tray.png')
  for (const p of [...candidates, dev, dev2]) {
    if (p && fs.existsSync(p)) return p
  }
  return null
}

export function createTray(controller: AppController): Tray | null {
  const iconPath = trayIconPath()
  if (!iconPath) {
    console.error('[blob] tray icon not found; tray disabled')
    return null
  }
  const icon = nativeImage.createFromPath(iconPath)
  tray = new Tray(icon)
  const rebuild = (): void => {
    if (!tray) return
    const menu = Menu.buildFromTemplate([
      { label: 'Open Blob', click: () => controller.openDashboard('home') },
      {
        label: controller.isOverlayVisible() ? 'Hide Companion' : 'Show Companion',
        click: () => void controller.toggleOverlayVisible()
      },
      { label: 'Chat', click: () => controller.openDashboard('chat') },
      { label: 'Setup & Health', click: () => controller.openDashboard('setup') },
      { label: 'Settings', click: () => controller.openDashboard('settings') },
      {
        label: controller.isPaused() ? 'Unpause Blob' : 'Pause Blob',
        click: () => controller.togglePause()
      },
      { type: 'separator' },
      { label: 'Quit Blob', click: () => void controller.quit() }
    ])
    tray.setToolTip(`Blob${controller.isPaused() ? ' (paused)' : ''}`)
    tray.setContextMenu(menu)
  }
  rebuild()
  controller.onUiChanged(rebuild)
  return tray
}

export function destroyTray(): void {
  tray?.destroy()
  tray = null
}

/** Icon used by app.dock / taskbar contexts if needed (unused on win so far). */
export function appIconPath(): string | null {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'icon.png') : '',
    path.join(__dirname, '../../resources/icon.png'),
    path.join(__dirname, '../../../resources/icon.png')
  ]
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p
  }
  return null
}

export function quitRequestedGuard(onQuit: () => void): void {
  // macOS-style guard: keep app alive when windows close (no-op on Windows,
  // where we always keep the tray alive until explicit Quit).
  app.on('window-all-closed', () => {
    onQuit()
  })
}
