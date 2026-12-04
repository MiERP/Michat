import { beforeEach, describe, expect, it, vi } from 'vitest'
import { registerTtsHandlers } from '../src/main/ipc/ttsHandlers'

const state = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
  settings: {} as Record<string, unknown>,
  synthesize: vi.fn(),
  test: vi.fn(),
  toConfig: vi.fn((input: unknown) => input)
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (
      channel: string,
      handler: (event: unknown, ...args: unknown[]) => Promise<unknown>
    ) => {
      state.handlers.set(channel, handler)
    }
  }
}))

vi.mock('../src/main/config', () => ({
  settingsManager: {
    getAllSettings: async () => state.settings
  }
}))

vi.mock('../src/main/ai/ttsClient', () => ({
  synthesizeSpeech: state.synthesize,
  testTtsConnection: state.test,
  toTtsVoiceConfig: state.toConfig
}))

const event = { senderFrame: { url: 'file:///app/index.html' } }
const AUDIO = { audio: new Uint8Array([1, 2]), contentType: 'audio/wav', cached: false }

describe('TTS IPC handlers', () => {
  beforeEach(() => {
    state.handlers.clear()
    state.settings = {
      ttsBaseUrl: 'http://127.0.0.1:8082/v1',
      ttsVoice: 'Minh Quân',
      ttsSpeed: 1.2
    }
    state.synthesize.mockReset().mockResolvedValue(AUDIO)
    state.test.mockReset().mockResolvedValue({ ok: true, message: 'ready', voices: ['Minh Quân'] })
    state.toConfig.mockClear()
    registerTtsHandlers()
  })

  it('synthesizes with the endpoint and voice from saved settings', async () => {
    const handler = state.handlers.get('tts:synthesize')
    expect(handler).toBeTypeOf('function')

    const result = await handler!(event, { text: 'Xin chào' })

    expect(result).toMatchObject({ success: true, contentType: 'audio/wav' })
    expect(state.synthesize).toHaveBeenCalledWith('Xin chào', {
      baseUrl: 'http://127.0.0.1:8082/v1',
      voice: 'Minh Quân',
      speed: 1.2
    })
  })

  it('returns a sanitized failure object instead of throwing to the renderer', async () => {
    state.synthesize.mockRejectedValueOnce(new Error('TTS server returned HTTP 503'))
    const handler = state.handlers.get('tts:synthesize')!

    const result = await handler(event, { text: 'Xin chào' })

    expect(result).toEqual({ success: false, error: 'TTS server returned HTTP 503' })
  })

  it('probes the saved endpoint and returns the voice list', async () => {
    const handler = state.handlers.get('tts:test')!

    const result = await handler(event, {})

    expect(result).toMatchObject({ ok: true, voices: ['Minh Quân'] })
    expect(state.test).toHaveBeenCalledWith({
      baseUrl: 'http://127.0.0.1:8082/v1',
      voice: 'Minh Quân',
      speed: 1.2
    })
  })

  it('rejects a renderer-supplied base URL at synthesis time', async () => {
    const handler = state.handlers.get('tts:synthesize')!
    await expect(
      handler(event, { text: 'Xin chào', baseUrl: 'http://10.0.0.5/v1' })
    ).rejects.toThrow(/Validation failed/)
    expect(state.synthesize).not.toHaveBeenCalled()
  })
})
