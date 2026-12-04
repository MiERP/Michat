import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTtsStore } from '../../src/renderer/src/store/ttsStore'

function stubWindow(overrides: Record<string, unknown> = {}): void {
  vi.stubGlobal('window', {
    api: {
      settings: {
        getAll: vi.fn(async () => ({
          theme: 'light',
          language: 'vi-VN',
          ttsAutoRead: true,
          ttsBaseUrl: 'http://127.0.0.1:8082/v1',
          ttsVoice: 'Minh Quân',
          ttsSpeed: 1.2
        })),
        update: vi.fn(async () => ({})),
        onSettingsChange: vi.fn(() => () => {})
      },
      tts: {
        synthesize: vi.fn(async () => ({ success: false, error: 'server offline' }))
      },
      ...overrides
    }
  })
}

beforeEach(() => {
  useTtsStore.setState({
    autoRead: false,
    baseUrl: '',
    voice: '',
    speed: 1,
    speakingMessageId: null,
    phase: 'idle',
    error: null
  })
})

afterEach(() => vi.unstubAllGlobals())

class FakeAudio {
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  play = vi.fn(async () => {})
  pause = vi.fn()
  removeAttribute = vi.fn()
  load = vi.fn()
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function stubAudioGlobals(): void {
  vi.stubGlobal('Audio', FakeAudio)
  vi.stubGlobal('URL', {
    createObjectURL: vi.fn(() => 'blob:test-audio'),
    revokeObjectURL: vi.fn()
  })
}

const AUDIO = { success: true, audio: new Uint8Array([1, 2, 3]), contentType: 'audio/wav' }

describe('ttsStore', () => {
  it('loads speech preferences from settings', async () => {
    stubWindow()
    await useTtsStore.getState().init()

    expect(useTtsStore.getState()).toMatchObject({
      autoRead: true,
      baseUrl: 'http://127.0.0.1:8082/v1',
      voice: 'Minh Quân',
      speed: 1.2
    })
  })

  it('persists the auto-read toggle and stops playback when disabled', async () => {
    stubWindow()
    await useTtsStore.getState().setAutoRead(false)

    expect(useTtsStore.getState().autoRead).toBe(false)
    expect(window.api.settings.update).toHaveBeenCalledWith({ ttsAutoRead: false })
    expect(useTtsStore.getState().speakingMessageId).toBeNull()
  })

  it('reports a synthesis failure without starting audio', async () => {
    stubWindow()
    await useTtsStore.getState().speak('message-1', '**Xin chào** [1](citation:1)')

    expect(useTtsStore.getState().phase).toBe('error')
    expect(useTtsStore.getState().error).toContain('server offline')
    expect(useTtsStore.getState().speakingMessageId).toBeNull()
    expect(window.api.tts.synthesize).toHaveBeenCalledWith('Xin chào')
  })

  it('ignores a stale response that resolves after a newer request', async () => {
    stubAudioGlobals()
    const first = deferred<typeof AUDIO>()
    const second = deferred<typeof AUDIO>()
    stubWindow({
      tts: {
        synthesize: vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
      }
    })

    const firstPlay = useTtsStore.getState().speak('message-a', 'Câu A')
    const secondPlay = useTtsStore.getState().speak('message-b', 'Câu B')

    first.resolve(AUDIO)
    await firstPlay
    expect(useTtsStore.getState().speakingMessageId).toBe('message-b')
    expect(useTtsStore.getState().phase).toBe('loading')

    second.resolve(AUDIO)
    await secondPlay
    expect(useTtsStore.getState().speakingMessageId).toBe('message-b')
    expect(useTtsStore.getState().phase).toBe('playing')
  })

  it('stops the same message instead of synthesizing it twice', async () => {
    stubAudioGlobals()
    const synthesize = vi.fn(async () => AUDIO)
    stubWindow({ tts: { synthesize } })

    await useTtsStore.getState().speak('message-1', 'Xin chào')
    expect(useTtsStore.getState().phase).toBe('playing')

    await useTtsStore.getState().speak('message-1', 'Xin chào')
    expect(useTtsStore.getState().speakingMessageId).toBeNull()
    expect(useTtsStore.getState().phase).toBe('idle')
    expect(synthesize).toHaveBeenCalledTimes(1)
  })

  it('reverts the toggle when persisting it fails', async () => {
    stubWindow()
    vi.mocked(window.api.settings.update).mockRejectedValueOnce(new Error('storage unavailable'))

    await useTtsStore.getState().setAutoRead(true)

    expect(useTtsStore.getState().autoRead).toBe(false)
  })
})
