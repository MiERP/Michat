import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  available: true,
  backend: 'gnome_libsecret',
  failDecrypt: false
}))

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => state.available,
    getSelectedStorageBackend: () => state.backend,
    // Mirrors production: encryptString returns a base64 string.
    encryptString: (value: string) => Buffer.from(`enc:${value}`, 'utf8').toString('base64'),
    decryptString: (value: string) => {
      if (state.failDecrypt) throw new Error('keyring unavailable')
      return Buffer.from(value, 'base64').toString('utf8').replace(/^enc:/, '')
    }
  }
}))

import {
  decryptObjectFields,
  decryptString,
  encryptObjectFields,
  encryptString,
  isEncryptionAvailable,
  isSecureStorageBackend
} from '../../src/main/config/secureStorage'

describe('secure storage', () => {
  beforeEach(() => {
    state.available = true
    state.backend = 'gnome_libsecret'
    state.failDecrypt = false
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('rejects reversible Linux backends', () => {
    expect(isSecureStorageBackend('gnome_libsecret')).toBe(true)
    expect(isSecureStorageBackend('basic_text')).toBe(false)
    expect(isSecureStorageBackend('unknown')).toBe(false)
  })

  it('treats the Linux basic_text backend as unavailable', () => {
    const originalPlatform = process.platform
    try {
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
      state.backend = 'basic_text'
      expect(isEncryptionAvailable()).toBe(false)
      state.backend = 'gnome_libsecret'
      expect(isEncryptionAvailable()).toBe(true)
    } finally {
      Object.defineProperty(process, 'platform', {
        value: originalPlatform,
        configurable: true
      })
    }
  })

  it('returns null instead of plaintext when encryption is unavailable', () => {
    state.available = false
    expect(isEncryptionAvailable()).toBe(false)
    expect(encryptString('secret')).toBeNull()
  })

  it('round-trips encrypted values', () => {
    const encrypted = encryptString('secret')
    expect(encrypted).not.toBeNull()
    expect(decryptString(encrypted!)).toBe('secret')
  })

  it('drops a credential instead of handing back ciphertext when decryption fails', () => {
    const encrypted = encryptString('secret')
    expect(encrypted).not.toBeNull()
    state.failDecrypt = true

    const result = decryptObjectFields({ apiKey: encrypted, __encrypted_apiKey: true }, ['apiKey'])

    expect(result.apiKey).toBeUndefined()
    expect('__encrypted_apiKey' in result).toBe(false)
  })

  it('does not double-encrypt a field saved by an earlier pass', () => {
    const first = encryptObjectFields({ apiKey: 'chat', embeddingApiKey: 'embed' }, [
      'apiKey',
      'embeddingApiKey'
    ])
    const second = encryptObjectFields(
      { ...first, apiKey: 'new-chat', __encrypted_apiKey: false },
      ['apiKey', 'embeddingApiKey']
    )

    expect(second.embeddingApiKey).toBe(first.embeddingApiKey)
    expect(decryptString(String(second.embeddingApiKey))).toBe('embed')
    expect(decryptString(String(second.apiKey))).toBe('new-chat')
  })
})
