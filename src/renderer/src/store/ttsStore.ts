import { create } from 'zustand'
import type { AppSettings } from '../../../shared/types'
import { toSpeakableText } from '../../../shared/utils/ttsText'

type TtsPhase = 'idle' | 'loading' | 'playing' | 'error'

interface TtsState {
  /** Read new assistant answers aloud automatically. */
  autoRead: boolean
  baseUrl: string
  voice: string
  speed: number
  speakingMessageId: string | null
  phase: TtsPhase
  error: string | null

  init: () => Promise<void>
  setAutoRead: (value: boolean) => Promise<void>
  speak: (messageId: string, content: string) => Promise<void>
  stop: () => void
}

let audioElement: HTMLAudioElement | null = null
let objectUrl: string | null = null
let requestToken = 0
let subscribedToSettings = false

function fromSettings(
  settings: AppSettings
): Pick<TtsState, 'autoRead' | 'baseUrl' | 'voice' | 'speed'> {
  return {
    autoRead: Boolean(settings.ttsAutoRead),
    baseUrl: settings.ttsBaseUrl ?? '',
    voice: settings.ttsVoice ?? '',
    speed: settings.ttsSpeed ?? 1
  }
}

function releaseAudio(): void {
  if (audioElement) {
    audioElement.onended = null
    audioElement.onerror = null
    audioElement.pause()
    audioElement.removeAttribute('src')
    audioElement.load()
    audioElement = null
  }
  if (objectUrl) {
    URL.revokeObjectURL(objectUrl)
    objectUrl = null
  }
}

export const useTtsStore = create<TtsState>()((set, get) => ({
  autoRead: false,
  baseUrl: '',
  voice: '',
  speed: 1,
  speakingMessageId: null,
  phase: 'idle',
  error: null,

  init: async () => {
    if (!window.api?.settings) return
    try {
      const settings = await window.api.settings.getAll()
      set(fromSettings(settings))
    } catch {
      // Settings are optional for speech; a failed read keeps the disabled state.
    }

    if (!subscribedToSettings) {
      subscribedToSettings = true
      window.api.settings.onSettingsChange((next) => {
        set(fromSettings(next))
      })
    }
  },

  setAutoRead: async (value) => {
    set({ autoRead: value })
    if (!value) get().stop()
    try {
      await window.api.settings.update({ ttsAutoRead: value })
    } catch {
      set({ autoRead: !value })
    }
  },

  speak: async (messageId, content) => {
    if (!window.api?.tts) return

    // Clicking the same message again stops playback.
    if (get().speakingMessageId === messageId && get().phase !== 'error') {
      get().stop()
      return
    }

    const text = toSpeakableText(content)
    if (!text) return

    get().stop()
    const token = ++requestToken
    set({ speakingMessageId: messageId, phase: 'loading', error: null })

    try {
      const result = await window.api.tts.synthesize(text)
      if (token !== requestToken) return

      if (!result.success || !result.audio) {
        throw new Error(result.error ?? 'Text-to-speech failed')
      }

      const bytes = new Uint8Array(result.audio)
      const blob = new Blob([bytes.buffer as ArrayBuffer], {
        type: result.contentType || 'audio/wav'
      })
      objectUrl = URL.createObjectURL(blob)

      const element = new Audio(objectUrl)
      audioElement = element
      element.onended = () => {
        if (token !== requestToken) return
        releaseAudio()
        set({ speakingMessageId: null, phase: 'idle', error: null })
      }
      element.onerror = () => {
        if (token !== requestToken) return
        releaseAudio()
        set({
          speakingMessageId: null,
          phase: 'error',
          error: 'The audio could not be played'
        })
      }

      await element.play()
      if (token !== requestToken) return
      set({ phase: 'playing' })
    } catch (error) {
      if (token !== requestToken) return
      releaseAudio()
      set({
        speakingMessageId: null,
        phase: 'error',
        error: error instanceof Error ? error.message : String(error)
      })
    }
  },

  stop: () => {
    requestToken += 1
    releaseAudio()
    set({ speakingMessageId: null, phase: 'idle', error: null })
  }
}))
