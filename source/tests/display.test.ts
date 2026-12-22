import { describe, expect, it } from 'vitest'
import { DeviceDisplay, DisplayManager, NotchDisplay } from '../src/main/display/DisplayTarget'

describe('display targets (future hardware seam)', () => {
  it('NotchDisplay forwards rendered state to its window sender', () => {
    const sent: unknown[] = []
    const fakeWindow = {
      isDestroyed: () => false,
      webContents: { send: (_ch: string, payload: unknown) => sent.push(payload) }
    }
    const notch = new NotchDisplay(() => fakeWindow as never)
    notch.render('thinking', 'caption')
    notch.showAnswerStream('hello')
    expect(sent.length).toBe(2)
    expect((sent[0] as { state: string }).state).toBe('thinking')
    expect((sent[0] as { caption?: string }).caption).toBe('caption')
    expect((sent[1] as { content: string }).content).toBe('hello')
  })

  it('DeviceDisplay is an inert, disconnected stub', () => {
    const device = new DeviceDisplay()
    expect(device.connected).toBe(false)
    expect(device.render('idle')).toBeUndefined()
    expect(device.showAnswerStream('x')).toBeUndefined()
  })

  it('DisplayManager picks the notch while no hardware is connected', () => {
    const fakeWindow = {
      isDestroyed: () => false,
      webContents: { send: () => undefined }
    }
    const manager = new DisplayManager(
      new NotchDisplay(() => fakeWindow as never),
      new DeviceDisplay()
    )
    expect(manager.active.name).toBe('notch')
    expect(manager.deviceDisplay.connected).toBe(false)
  })
})
