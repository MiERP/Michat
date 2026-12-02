import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  Menu: { setApplicationMenu: vi.fn() }
}))

import { ShortcutManager } from '../src/main/services/ShortcutManager'

class FakeWebContents extends EventEmitter {
  loading = true
  isLoading(): boolean {
    return this.loading
  }
}

function createStore() {
  let shortcuts = [
    {
      action: 'newChat',
      accelerator: 'CommandOrControl+N',
      enabled: true
    }
  ]
  return {
    get: (key: string) => (key === 'shortcuts' ? shortcuts : undefined),
    set: (key: string, value: unknown) => {
      if (key === 'shortcuts') shortcuts = value as typeof shortcuts
    }
  }
}

describe('ShortcutManager registration', () => {
  let webContents: FakeWebContents
  let manager: ShortcutManager

  beforeEach(() => {
    webContents = new FakeWebContents()
    manager = new ShortcutManager(createStore() as never)
    manager.setMainWindow({ webContents, isDestroyed: () => false } as never)
  })

  it('attaches only one keyboard handler when shortcuts change during load', () => {
    manager.registerShortcuts()
    manager.registerShortcuts()
    manager.registerShortcuts()

    expect(webContents.listenerCount('before-input-event')).toBe(0)
    webContents.loading = false
    webContents.emit('did-finish-load')
    expect(webContents.listenerCount('before-input-event')).toBe(1)
  })

  it('re-arms shortcuts on a replacement window after a mid-load close', () => {
    manager.registerShortcuts()
    const replacement = new FakeWebContents()
    manager.setMainWindow({ webContents: replacement, isDestroyed: () => false } as never)
    manager.registerShortcuts()

    replacement.loading = false
    replacement.emit('did-finish-load')
    expect(replacement.listenerCount('before-input-event')).toBe(1)
    expect(webContents.listenerCount('did-finish-load')).toBe(0)
  })

  it('does not touch webContents of a destroyed window during quit', () => {
    manager.registerShortcuts()
    const destroyedWindow = {
      isDestroyed: () => true,
      get webContents(): never {
        throw new Error('Object has been destroyed')
      }
    }
    manager.setMainWindow(destroyedWindow as never)

    expect(() => manager.unregisterShortcuts()).not.toThrow()
  })

  it('removes the active keyboard handler on unregister', () => {
    webContents.loading = false
    manager.registerShortcuts()
    expect(webContents.listenerCount('before-input-event')).toBe(1)

    manager.unregisterShortcuts()
    expect(webContents.listenerCount('before-input-event')).toBe(0)
  })
})
