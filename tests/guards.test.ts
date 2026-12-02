import { describe, it, expect } from 'vitest'
import {
  normalizeFsPath,
  isPathInsideDirectory,
  assertLoopbackHttpUrl,
  assertSafePublicHttpUrl,
  isAllowedExternalOpenUrl,
  type HostLookup
} from '../src/main/security/guards'

const publicLookup: HostLookup = async () => [{ address: '93.184.216.34', family: 4 }]
const loopbackLookup: HostLookup = async () => [{ address: '127.0.0.1', family: 4 }]

describe('guards', () => {
  describe('assertLoopbackHttpUrl', () => {
    it('accepts localhost', () => {
      const result = assertLoopbackHttpUrl('http://localhost:11434/v1', 'test')
      expect(result.hostname).toBe('localhost')
    })

    it('accepts 127.0.0.1', () => {
      const result = assertLoopbackHttpUrl('http://127.0.0.1:8000', 'test')
      expect(result.hostname).toBe('127.0.0.1')
    })

    it('rejects external URLs', () => {
      expect(() => assertLoopbackHttpUrl('http://example.com', 'test')).toThrow()
    })

    it('rejects ftp', () => {
      expect(() => assertLoopbackHttpUrl('ftp://localhost', 'test')).toThrow()
    })
  })

  describe('isAllowedExternalOpenUrl', () => {
    it('allows public URLs after DNS resolution', async () => {
      await expect(isAllowedExternalOpenUrl('http://example.com', publicLookup)).resolves.toBe(true)
    })

    it('blocks a public-looking hostname that resolves to loopback', async () => {
      await expect(
        isAllowedExternalOpenUrl('http://127.0.0.1.nip.io', loopbackLookup)
      ).resolves.toBe(false)
    })

    it('blocks localhost', async () => {
      await expect(isAllowedExternalOpenUrl('http://localhost')).resolves.toBe(false)
    })

    it('blocks private IPs', async () => {
      await expect(isAllowedExternalOpenUrl('http://192.168.1.1')).resolves.toBe(false)
    })

    it('blocks invalid URLs', async () => {
      await expect(isAllowedExternalOpenUrl('not-a-url')).resolves.toBe(false)
    })
  })

  describe('normalizeFsPath', () => {
    it('resolves relative paths', () => {
      const result = normalizeFsPath('./foo')
      expect(result).toContain('foo')
    })
  })

  describe('isPathInsideDirectory', () => {
    it('returns true for paths inside directory', () => {
      expect(isPathInsideDirectory('/base/child', '/base')).toBe(true)
    })

    it('returns false for paths outside directory', () => {
      expect(isPathInsideDirectory('/base/../../etc', '/base')).toBe(false)
    })
  })

  describe('assertSafePublicHttpUrl', () => {
    it('rejects IPv4-mapped IPv6 loopback addresses', async () => {
      await expect(
        assertSafePublicHttpUrl('http://[::ffff:127.0.0.1]:8000/v1/models', 'test')
      ).rejects.toThrow(/private network address/i)
    })

    it('rejects the unspecified IPv6 address', async () => {
      await expect(assertSafePublicHttpUrl('http://[::]:8000', 'test')).rejects.toThrow(
        /private network address/i
      )
    })

    it('rejects multicast and reserved IPv4 ranges', async () => {
      await expect(assertSafePublicHttpUrl('http://224.0.0.1', 'test')).rejects.toThrow(
        /private network address/i
      )
      await expect(assertSafePublicHttpUrl('http://240.0.0.1', 'test')).rejects.toThrow(
        /private network address/i
      )
    })

    it('rejects plain loopback and link-local addresses', async () => {
      await expect(assertSafePublicHttpUrl('http://127.0.0.1', 'test')).rejects.toThrow(
        /private network address/i
      )
      await expect(assertSafePublicHttpUrl('http://169.254.1.1', 'test')).rejects.toThrow(
        /private network address/i
      )
    })
  })
})
