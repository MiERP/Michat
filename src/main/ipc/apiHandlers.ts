import { BrowserWindow } from 'electron'
import type { ApiClient } from '../ai/apiClient'
import type { ApiConfigManager } from '../ai/apiConfigManager'
import { isEncryptionAvailable } from '../config/secureStorage'
import { registerNoArgHandler, registerValidatedHandler } from './handlerRegistry'
import { ApiSchemas } from './validation'
import Logger from '../../shared/utils/logger'

function notifyConfigChanged(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('api:config-changed')
  }
}

export function registerApiHandlers(
  apiClient: ApiClient,
  configManager: ApiConfigManager,
  onApiConfigSaved?: () => void
): void {
  registerNoArgHandler('api:get-config', async () => {
    return configManager.getPublicConfig()
  })

  registerValidatedHandler('api:save-config', ApiSchemas.saveConfig, async (args) => {
    const saved = await configManager.saveConfig(args)
    apiClient.clearCache()
    notifyConfigChanged()
    // The embedding endpoint/model may have changed. The callback checks the
    // stored vectors and rebuilds only when their model no longer matches.
    onApiConfigSaved?.()
    return saved
  })

  registerValidatedHandler('api:test-connection', ApiSchemas.testConnection, async (args) => {
    return apiClient.testConnection({
      baseUrl: args.baseUrl,
      embeddingBaseUrl: args.embeddingBaseUrl,
      apiKey: args.apiKey,
      clearApiKey: args.clearApiKey,
      embeddingApiKey: args.embeddingApiKey,
      clearEmbeddingApiKey: args.clearEmbeddingApiKey
    })
  })

  registerNoArgHandler('api:check-encryption', async () => {
    return { encrypted: isEncryptionAvailable() }
  })

  Logger.info('ApiHandlers', 'API configuration handlers registered')
}
