import { registerValidatedHandler } from './handlerRegistry'
import { TtsSchemas } from './validation'
import { settingsManager } from '../config'
import { synthesizeSpeech, testTtsConnection, toTtsVoiceConfig } from '../ai/ttsClient'
import type { TtsSynthesizeResult, TtsTestResult } from '../../shared/types/tts'
import Logger from '../../shared/utils/logger'

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Text-to-speech IPC. The endpoint always comes from the saved loopback
 * settings (or the explicit probe draft); the renderer can never point the main
 * process at an arbitrary host.
 */
export function registerTtsHandlers(): void {
  registerValidatedHandler(
    'tts:synthesize',
    TtsSchemas.synthesize,
    async (args): Promise<TtsSynthesizeResult> => {
      try {
        const settings = await settingsManager.getAllSettings()
        const config = toTtsVoiceConfig({
          baseUrl: settings.ttsBaseUrl ?? '',
          voice: settings.ttsVoice,
          speed: settings.ttsSpeed
        })
        const result = await synthesizeSpeech(args.text, config)
        return {
          success: true,
          audio: result.audio,
          contentType: result.contentType
        }
      } catch (error) {
        Logger.warn('TtsHandlers', `Synthesis failed: ${errorMessage(error)}`)
        return { success: false, error: errorMessage(error) }
      }
    }
  )

  registerValidatedHandler('tts:test', TtsSchemas.test, async (args): Promise<TtsTestResult> => {
    const settings = await settingsManager.getAllSettings()
    const config = toTtsVoiceConfig({
      baseUrl: args.baseUrl?.trim() || settings.ttsBaseUrl || '',
      voice: args.voice ?? settings.ttsVoice,
      speed: args.speed ?? settings.ttsSpeed
    })
    return testTtsConnection(config)
  })

  Logger.info('TtsHandlers', 'Text-to-speech handlers registered')
}
