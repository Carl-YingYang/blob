/**
 * Display target seam — prepares Blob for a future physical device.
 * The device is NOT an AI processor; it only receives display information.
 *
 * NotchDisplay   -> the software floating overlay (current prototype)
 * DeviceDisplay  -> future hardware (stub; reports connected:false)
 */
import type { BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import type { ChatChunk, CompanionState } from '@shared/types'

export interface DisplayTarget {
  readonly name: string
  readonly connected: boolean
  render(state: CompanionState, caption?: string): void
  showAnswerStream(chunk: string): void
}

export class NotchDisplay implements DisplayTarget {
  readonly name = 'notch'
  readonly connected = true

  constructor(private readonly window: () => BrowserWindow | null) {}

  render(state: CompanionState, caption?: string): void {
    const win = this.window()
    if (!win || win.isDestroyed()) return
    win.webContents.send(IPC.CompanionStatePush, { state, caption })
  }

  showAnswerStream(chunk: string): void {
    const win = this.window()
    if (!win || win.isDestroyed()) return
    win.webContents.send(IPC.ChatChunkPush, {
      requestId: 'stream',
      content: chunk,
      done: false
    } satisfies ChatChunk)
  }
}

export class DeviceDisplay implements DisplayTarget {
  readonly name = 'device'
  readonly connected = false

  render(_state: CompanionState, _caption?: string): void {
    // Future hardware integration point. Intentionally inert in v0.1.0.
  }

  showAnswerStream(_chunk: string): void {
    // Intentionally inert in v0.1.0.
  }
}

export class DisplayManager {
  private notch: DisplayTarget
  private device: DisplayTarget

  constructor(notch: DisplayTarget, device: DisplayTarget) {
    this.notch = notch
    this.device = device
  }

  get active(): DisplayTarget {
    return this.device.connected ? this.device : this.notch
  }

  /** Explicit switch used by tests / future hardware detection. */
  get notchDisplay(): DisplayTarget {
    return this.notch
  }

  get deviceDisplay(): DisplayTarget {
    return this.device
  }

  render(state: CompanionState, caption?: string): void {
    this.active.render(state, caption)
  }

  showAnswerStream(chunk: string): void {
    this.active.showAnswerStream(chunk)
  }
}
