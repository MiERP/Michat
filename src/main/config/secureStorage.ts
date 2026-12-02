/**
 * Secure storage utilities
 * Uses the Electron safeStorage API to encrypt sensitive data
 */

import { safeStorage } from 'electron'
import Logger from '../../shared/utils/logger'

/**
 * Encrypts text data
 * @param plainText plain text
 * @returns Base64-encoded encrypted data, or null if encryption fails
 */
export function encryptString(plainText: string): string | null {
  try {
    // Check whether encryption is available
    if (!isEncryptionAvailable()) {
      Logger.warn('SecureStorage', 'Encryption not available on this platform')
      return null
    }

    const encrypted = safeStorage.encryptString(plainText)
    return encrypted.toString('base64')
  } catch (error) {
    Logger.error('SecureStorage', 'Failed to encrypt string:', error)
    return null
  }
}

/**
 * Decrypts text data
 * @param encryptedBase64 Base64-encoded encrypted data
 * @returns decrypted plain text, or null if decryption fails
 */
export function decryptString(encryptedBase64: string): string | null {
  try {
    if (!encryptedBase64) {
      return null
    }

    const buffer = Buffer.from(encryptedBase64, 'base64')
    const decrypted = safeStorage.decryptString(buffer)
    return decrypted
  } catch (error) {
    Logger.error('SecureStorage', 'Failed to decrypt string:', error)
    return null
  }
}

/** Electron's Linux `basic_text` backend is reversible with a hard-coded key. */
export function isSecureStorageBackend(backend: string): boolean {
  return backend !== 'basic_text' && backend !== 'unknown'
}

/**
 * Checks whether encryption is available and uses a meaningful OS backend.
 * Electron's Linux `basic_text` backend is reversible with a hard-coded key,
 * so it must not be treated as secure storage for API credentials.
 */
export function isEncryptionAvailable(): boolean {
  try {
    if (!safeStorage.isEncryptionAvailable()) return false
    if (process.platform === 'linux') {
      if (!isSecureStorageBackend(safeStorage.getSelectedStorageBackend())) return false
    }
    return true
  } catch {
    return false
  }
}

/**
 * Encrypts the sensitive fields of an object
 * @param obj object containing sensitive data
 * @param sensitiveFields array of field names to encrypt
 * @returns a copy of the object with the sensitive fields encrypted
 */
export function encryptObjectFields<T extends Record<string, unknown>>(
  obj: T,
  sensitiveFields: string[]
): T {
  const result: Record<string, unknown> = { ...obj }

  for (const field of sensitiveFields) {
    const value = result[field]
    // Never double-encrypt a field saved by an earlier pass.
    if (result[`__encrypted_${field}`]) continue
    if (field in result && typeof value === 'string') {
      const encrypted = encryptString(value)
      if (encrypted) {
        result[field] = encrypted
        // Add a marker indicating the field is encrypted
        result[`__encrypted_${field}`] = true
      }
    }
  }

  return result as T
}

/**
 * Decrypts the sensitive fields of an object
 * @param obj object containing encrypted data
 * @param sensitiveFields array of field names to decrypt
 * @returns a copy of the object with the sensitive fields decrypted
 */
export function decryptObjectFields<T extends Record<string, unknown>>(
  obj: T,
  sensitiveFields: string[]
): T {
  const result: Record<string, unknown> = { ...obj }

  for (const field of sensitiveFields) {
    // Check whether the encryption marker is present
    const encryptedMarker = `__encrypted_${field}`
    const value = result[field]
    if (result[encryptedMarker] && field in result && typeof value === 'string') {
      const decrypted = decryptString(value)
      if (decrypted) {
        result[field] = decrypted
      } else {
        // Never hand a ciphertext blob to callers as if it were the secret
        // (for example when the OS keyring is unavailable after a restore).
        delete result[field]
        Logger.warn('SecureStorage', `Failed to decrypt ${field}; the credential was dropped`)
      }
      // Remove the encryption marker
      delete result[encryptedMarker]
    }
  }

  return result as T
}
