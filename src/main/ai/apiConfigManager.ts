import type Store from 'electron-store'
import type { StoreSchema } from '../config/types'
import type { PublicApiConfig } from '../../shared/types/api'
import type { StoredApiConfig } from '../ai/types'
import {
  encryptObjectFields,
  decryptObjectFields,
  isEncryptionAvailable
} from '../config/secureStorage'
import { assertLoopbackHttpUrl } from '../security/guards'
import Logger from '../../shared/utils/logger'

const SENSITIVE_FIELDS = ['apiKey', 'embeddingApiKey']

export const DEFAULT_API_CONFIG: StoredApiConfig = {
  // llama-server's default port. Existing installs keep their saved URL.
  baseUrl: 'http://127.0.0.1:8080/v1',
  contextWindow: 8192
}

export interface SaveApiConfigInput {
  baseUrl?: string
  embeddingBaseUrl?: string
  contextWindow?: number
  apiKey?: string
  clearApiKey?: boolean
  embeddingApiKey?: string
  clearEmbeddingApiKey?: boolean
}

function normalizeBaseUrl(value: string, label = 'API base URL'): string {
  const trimmed = value.trim()
  if (!trimmed) return ''
  const url = assertLoopbackHttpUrl(trimmed, label)
  return url.toString().replace(/\/$/, '')
}

function normalizeOptionalBaseUrl(value: string, label: string): string | undefined {
  const normalized = normalizeBaseUrl(value, label)
  return normalized || undefined
}

function toPublic(config: StoredApiConfig): PublicApiConfig {
  const hasApiKey = typeof config.apiKey === 'string' && config.apiKey.length > 0
  const hasEmbeddingApiKey =
    typeof config.embeddingApiKey === 'string' && config.embeddingApiKey.length > 0
  return {
    baseUrl: config.baseUrl,
    embeddingBaseUrl: config.embeddingBaseUrl,
    contextWindow: config.contextWindow,
    hasApiKey,
    hasEmbeddingApiKey
  }
}

/**
 * Stores the single external API configuration. The API key is encrypted at
 * rest when the platform supports it and is never returned to the renderer.
 */
export class ApiConfigManager {
  private getStore: () => Promise<Store<StoreSchema>>
  private cachedContextWindow = DEFAULT_API_CONFIG.contextWindow

  constructor(getStore: () => Promise<Store<StoreSchema>>) {
    this.getStore = getStore
  }

  getContextWindowSync(): number {
    return this.cachedContextWindow
  }

  async getConfig(): Promise<StoredApiConfig> {
    const store = await this.getStore()
    const stored = store.get('api', DEFAULT_API_CONFIG)
    const hadLegacyModels =
      Object.prototype.hasOwnProperty.call(stored, 'chatModel') ||
      Object.prototype.hasOwnProperty.call(stored, 'embeddingModel')
    const decrypted = decryptObjectFields(
      { ...DEFAULT_API_CONFIG, ...stored } as Record<string, unknown>,
      SENSITIVE_FIELDS
    ) as unknown as StoredApiConfig
    delete decrypted.__encrypted_apiKey
    delete decrypted.__encrypted_embeddingApiKey
    // Model ids from older installs are not part of MiChat's contract.
    delete decrypted.chatModel
    delete decrypted.embeddingModel

    const storedRecord = stored as unknown as Record<string, unknown>
    const legacyPlaintextFields = SENSITIVE_FIELDS.filter((field) => {
      const value = storedRecord[field]
      return typeof value === 'string' && value.length > 0 && !storedRecord[`__encrypted_${field}`]
    })

    if (hadLegacyModels || legacyPlaintextFields.length > 0) {
      // Persist one-time cleanup/upgrade without touching an already encrypted
      // field. A legacy plaintext key is encrypted in place when possible.
      let migrated = { ...stored } as Record<string, unknown>
      delete migrated.chatModel
      delete migrated.embeddingModel
      if (legacyPlaintextFields.length > 0) {
        if (isEncryptionAvailable()) {
          migrated = encryptObjectFields(migrated, legacyPlaintextFields)
          for (const field of legacyPlaintextFields) {
            if (migrated[`__encrypted_${field}`] !== true) {
              // Never persist a key that the credential store failed to encrypt.
              delete migrated[field]
              delete decrypted[field]
              Logger.error('ApiConfig', `Failed to encrypt legacy ${field}; it was removed`)
            }
          }
        } else {
          // The plaintext value is already on disk. Remove it rather than
          // rewriting it; the user can re-enter it once a keyring is available.
          for (const field of legacyPlaintextFields) {
            delete migrated[field]
            delete decrypted[field]
          }
          Logger.warn(
            'ApiConfig',
            'Legacy plaintext API key removed because OS encryption is unavailable; re-enter it after configuring a keyring'
          )
        }
      }
      store.set('api', migrated as unknown as StoredApiConfig)
    }
    this.cachedContextWindow = decrypted.contextWindow
    return decrypted
  }

  async getPublicConfig(): Promise<PublicApiConfig> {
    const store = await this.getStore()
    const stored = { ...DEFAULT_API_CONFIG, ...store.get('api', DEFAULT_API_CONFIG) }
    return toPublic(stored)
  }

  async saveConfig(input: SaveApiConfigInput): Promise<PublicApiConfig> {
    const store = await this.getStore()
    const existing = { ...DEFAULT_API_CONFIG, ...store.get('api', DEFAULT_API_CONFIG) }
    const next: StoredApiConfig = {
      ...existing,
      baseUrl: input.baseUrl === undefined ? existing.baseUrl : normalizeBaseUrl(input.baseUrl),
      embeddingBaseUrl:
        input.embeddingBaseUrl === undefined
          ? existing.embeddingBaseUrl
          : normalizeOptionalBaseUrl(input.embeddingBaseUrl, 'Embedding API base URL'),
      contextWindow:
        input.contextWindow === undefined
          ? existing.contextWindow
          : Math.min(Math.max(Math.round(input.contextWindow), 2048), 1_000_000),
      updatedAt: Date.now()
    }
    delete next.chatModel
    delete next.embeddingModel

    if (input.clearApiKey) {
      delete next.apiKey
      delete next.__encrypted_apiKey
    } else if (input.apiKey !== undefined) {
      if (input.apiKey.trim() === '') {
        delete next.apiKey
        delete next.__encrypted_apiKey
      } else {
        next.apiKey = input.apiKey.trim()
        delete next.__encrypted_apiKey
      }
    }

    if (input.clearEmbeddingApiKey) {
      delete next.embeddingApiKey
      delete next.__encrypted_embeddingApiKey
    } else if (input.embeddingApiKey !== undefined) {
      if (input.embeddingApiKey.trim() === '') {
        delete next.embeddingApiKey
        delete next.__encrypted_embeddingApiKey
      } else {
        next.embeddingApiKey = input.embeddingApiKey.trim()
        delete next.__encrypted_embeddingApiKey
      }
    }

    let persisted = next as unknown as Record<string, unknown>
    const hasNewPlaintextSecret =
      (typeof next.apiKey === 'string' && next.apiKey && !next.__encrypted_apiKey) ||
      (typeof next.embeddingApiKey === 'string' &&
        next.embeddingApiKey &&
        !next.__encrypted_embeddingApiKey)

    if (hasNewPlaintextSecret) {
      if (!isEncryptionAvailable()) {
        throw new Error(
          'OS credential encryption is unavailable; refusing to store API keys in plain text. Configure a system keyring or leave the key field empty.'
        )
      }
      persisted = encryptObjectFields(persisted, SENSITIVE_FIELDS)
      persisted.__encrypted_apiKey = persisted.__encrypted_apiKey === true
      persisted.__encrypted_embeddingApiKey = persisted.__encrypted_embeddingApiKey === true
      const plaintextRemains =
        (typeof next.apiKey === 'string' &&
          next.apiKey.length > 0 &&
          persisted.__encrypted_apiKey !== true) ||
        (typeof next.embeddingApiKey === 'string' &&
          next.embeddingApiKey.length > 0 &&
          persisted.__encrypted_embeddingApiKey !== true)
      if (plaintextRemains) {
        throw new Error('Failed to encrypt API key with the OS credential store')
      }
    }

    store.set('api', persisted as unknown as StoredApiConfig)
    this.cachedContextWindow = next.contextWindow
    return toPublic(next)
  }
}
