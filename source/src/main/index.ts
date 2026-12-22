/**
 * Blob main-process entry point.
 * Lifecycle, single-instance lock, tray, smoke-test mode.
 */
import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { startRendererServer } from './windows/server'
import { AppController } from './controller'
import { createTray, destroyTray } from './tray/tray'
import { registerIpcHandlers } from './ipc/handlers'
import { IPC } from '@shared/ipc'

// Stable userData for tests / portable runs: BLOB_USERDATA overrides default.
const SMOKE = process.env.BLOB_SMOKE === '1'
const SMOKE_SPEECH = process.env.BLOB_SMOKE_SPEECH === '1'

app.disableHardwareAcceleration()

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  void main()
}

async function main(): Promise<void> {
  // Portable/test override for the entire user-data tree (settings, caches).
  if (process.env.BLOB_USERDATA) {
    app.setPath('userData', process.env.BLOB_USERDATA)
  }
  await app.whenReady()

  // Renderer URL: vite dev server in dev, local static server when packaged.
  let rendererUrl: string
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) {
    rendererUrl = devUrl
  } else {
    const rendererDir = path.join(__dirname, '../renderer')
    const { url } = await startRendererServer(rendererDir)
    rendererUrl = url
  }

  const userDataDir = process.env.BLOB_USERDATA ?? app.getPath('userData')
  const controller = new AppController(userDataDir, rendererUrl)
  registerIpcHandlers(controller)
  controller.initialize()
  createTray(controller)

  app.on('before-quit', () => {
    ;(globalThis as { __BLOB_QUITTING__?: boolean }).__BLOB_QUITTING__ = true
  })
  app.on('will-quit', () => {
    controller.unregisterHotkey()
    destroyTray()
  })

  if (SMOKE) {
    await runSmoke(controller, rendererUrl, SMOKE_SPEECH)
  }
}

/** Hidden self-check used by the build pipeline. Exits the app when done. */
async function runSmoke(controller: AppController, rendererUrl: string, withSpeech: boolean): Promise<void> {
  const results: Record<string, unknown> = {}
  try {
    results.platform = process.platform
    results.rendererUrl = rendererUrl
    results.settings = controller.getSettings()
    // settings round-trip
    controller.updateSettings({ buddyName: 'Blob' })
    results.settingsPersist = controller.getSettings().buddyName
    results.hardware = controller.hardwareInfo()
    const ollama = await controller.ollamaStatusList()
    results.ollamaStatus = ollama.status
    results.displayActive = controller.display.active.name
    results.statePush = controller.pushState('idle')
    results.hotkey = controller.registerHotkey('Control+Alt+Space')
    controller.unregisterHotkey()

    // Visual self-check: capture EVERY window so the build pipeline can
    // actually look at the UI (BLOB_SMOKE_SHOT=<prefix>, e.g. /tmp/shot).
    const shotPrefix = process.env.BLOB_SMOKE_SHOT
    if (shotPrefix) {
      const { BrowserWindow } = await import('electron')
      await new Promise((r) => setTimeout(r, 3000))
      const wins = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed())
      const shots: string[] = []
      for (let i = 0; i < wins.length; i++) {
        try {
          const img = await wins[i].webContents.capturePage()
          const p = `${shotPrefix}-${i}.png`
          fs.writeFileSync(p, img.toPNG())
          shots.push(p)
        } catch (err) {
          shots.push(`capture failed: ${String(err)}`)
        }
      }
      results.windows = shots
    }

    if (withSpeech) {
      // Open a hidden window and let the renderer run the model self-test.
      const { BrowserWindow } = await import('electron')
      const win = new BrowserWindow({
        show: false,
        width: 800,
        height: 600,
        webPreferences: {
          preload: path.join(__dirname, '../preload/index.js'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: false, // smoke only: the worker needs to run in this window
          webSecurity: true
        }
      })
      const speechDone = new Promise<void>((resolve) => {
        ipcOnce('blob:smoke:speech', (payload: unknown) => {
          console.log('SMOKE_SPEECH_REPORT ' + JSON.stringify(payload))
          resolve()
        })
      })
      void win.loadURL(`${rendererUrl}/index.html#/smoke`)
      const timeout = new Promise<void>((resolve) => setTimeout(resolve, 8 * 60 * 1000))
      await Promise.race([speechDone, timeout])
      win.destroy()
    }

    // FIRST-TASK proof (R1): embedded llama.cpp engine inside Electron's
    // utilityProcess, CPU-only, streaming a real reply from a GGUF model.
    if (process.env.BLOB_SMOKE_LLM === '1') {
      const modelPath = process.env.BLOB_LLM_MODEL_PATH ?? ''
      if (!modelPath) throw new Error('BLOB_LLM_MODEL_PATH not set')
      results.llmModel = path.basename(modelPath)
      const started = Date.now()
      await controller.engine.load(modelPath, 0)
      results.llmLoadMs = Date.now() - started
      const reply = await new Promise<string>((resolve, reject) => {
        let text = ''
        const timeout = setTimeout(() => reject(new Error('LLM reply timeout')), 240_000)
        void controller.engine.chat(
          'smoke-llm',
          'You are Blob, a small desktop buddy. Reply in one short sentence.',
          [],
          'Say hello in one short sentence.',
          (chunk) => {
            if (chunk.error) {
              clearTimeout(timeout)
              reject(new Error(chunk.error))
              return
            }
            text += chunk.text
            if (chunk.done) {
              clearTimeout(timeout)
              resolve(text)
            }
          }
        )
      })
      results.llmReply = reply.trim().slice(0, 200)
      controller.engine.unload()
    }

    console.log('SMOKE_RESULT ' + JSON.stringify(results))
    console.log('SMOKE_OK')
    setTimeout(() => app.exit(0), 250)
  } catch (err) {
    console.error('SMOKE_FAIL', err)
    setTimeout(() => app.exit(1), 250)
  }
}

function ipcOnce(channel: string, cb: (payload: unknown) => void): void {
  void import('electron').then(({ ipcMain }) => {
    ipcMain.once(channel, (_e, payload: unknown) => cb(payload))
  })
}

// Keep the exported IPC referenced so tree-shaking never drops the constants.
void IPC
