import { createHash } from 'node:crypto'
import type { TtsTestResult } from '../../shared/types/tts'
import { assertLoopbackHttpUrl } from '../security/guards'

/**
 * Client for an OpenAI-compatible `POST /v1/audio/speech` endpoint.
 *
 * MiChat never owns the TTS runtime: the user runs a local server (for example
 * VieNeu-TTS) and this module only speaks HTTP to a loopback address. Audio is
 * cached in memory for the current session so replaying the same answer does
 * not synthesize it again.
 */
export const TTS_MAX_AUDIO_BYTES = 25 * 1024 * 1024
export const TTS_MAX_TEXT_CHARS = 6000
const TTS_REQUEST_TIMEOUT_MS = 90_000
const TTS_TEST_TIMEOUT_MS = 60_000
const TTS_VOICES_TIMEOUT_MS = 3_000
const CACHE_MAX_ENTRIES = 24
const CACHE_MAX_BYTES = 48 * 1024 * 1024

export interface TtsVoiceConfig {
  baseUrl: string
  voice?: string
  speed?: number
}

export interface TtsAudioResult {
  audio: Uint8Array
  contentType: string
  cached: boolean
}

export type TtsProbeResult = TtsTestResult

interface CachedAudio {
  audio: Uint8Array
  contentType: string
}

const cache = new Map<string, CachedAudio>()
let cacheBytes = 0

function sanitizeMessage(value: string): string {
  return value
    .replace(/[\p{Cc}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)
}

function cacheKey(text: string, config: TtsVoiceConfig): string {
  return createHash('sha256')
    .update(
      [config.baseUrl.replace(/\/$/, ''), config.voice ?? '', String(config.speed ?? 1), text].join(
        '\u0000'
      )
    )
    .digest('hex')
}

function readCached(key: string): CachedAudio | null {
  const hit = cache.get(key)
  if (!hit) return null
  // Refresh LRU position.
  cache.delete(key)
  cache.set(key, hit)
  return hit
}

function writeCached(key: string, value: CachedAudio): void {
  const existing = cache.get(key)
  if (existing) {
    cacheBytes -= existing.audio.byteLength
    cache.delete(key)
  }
  cache.set(key, value)
  cacheBytes += value.audio.byteLength

  while (cache.size > CACHE_MAX_ENTRIES || cacheBytes > CACHE_MAX_BYTES) {
    const oldestKey = cache.keys().next().value
    if (oldestKey === undefined) break
    const oldest = cache.get(oldestKey)
    if (oldest) cacheBytes -= oldest.audio.byteLength
    cache.delete(oldestKey)
  }
}

/** Test-only hook; production code never needs to clear the cache. */
export function clearTtsCache(): void {
  cache.clear()
  cacheBytes = 0
}

export function resolveTtsEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim()
  if (!trimmed) {
    throw new Error('TTS API base URL is empty. Set it in Settings > Speech.')
  }
  const url = assertLoopbackHttpUrl(trimmed, 'TTS API base URL')
  return `${url.toString().replace(/\/$/, '')}/audio/speech`
}

function combineSignals(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

function isAudioContentType(value: string): boolean {
  const type = value.toLowerCase().split(';')[0].trim()
  return type.startsWith('audio/') || type === 'application/octet-stream'
}

async function readErrorBody(response: Response): Promise<string> {
  try {
    const bytes = await readBodyWithLimit(response, 4096, () => undefined)
    const raw = new TextDecoder().decode(bytes)
    if (!raw) return ''
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>
      const error = parsed.error
      if (typeof error === 'string') return sanitizeMessage(error)
      if (error && typeof error === 'object') {
        const message = (error as Record<string, unknown>).message
        if (typeof message === 'string') return sanitizeMessage(message)
      }
      if (typeof parsed.message === 'string') return sanitizeMessage(parsed.message)
    } catch {
      // Plain-text error body.
    }
    return sanitizeMessage(raw)
  } catch {
    return ''
  }
}

/**
 * Reads a response body while enforcing a hard cap. `Response.arrayBuffer()`
 * buffers the entire stream before the caller can check its size, so a
 * misbehaving local server could exhaust main-process memory. The reader stops
 * as soon as the cap is crossed.
 */
async function readBodyWithLimit(
  response: Response,
  limit: number,
  onOverflow: () => void = () => {
    throw new Error('TTS audio exceeds the response size limit')
  }
): Promise<Uint8Array> {
  if (!response.body) {
    const buffer = new Uint8Array(await response.arrayBuffer())
    if (buffer.byteLength > limit) onOverflow()
    return buffer
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > limit) {
        await reader.cancel().catch(() => undefined)
        onOverflow()
        return new Uint8Array(0)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  const result = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.byteLength
  }
  return result
}

export async function synthesizeSpeech(
  text: string,
  config: TtsVoiceConfig,
  options: {
    signal?: AbortSignal
    bypassCache?: boolean
    timeoutMs?: number
    maxAudioBytes?: number
  } = {}
): Promise<TtsAudioResult> {
  const input = text.trim()
  if (!input) throw new Error('Cannot synthesize empty text')
  if (input.length > TTS_MAX_TEXT_CHARS) {
    throw new Error(`Text is too long for one synthesis request (${TTS_MAX_TEXT_CHARS} char limit)`)
  }

  const endpoint = resolveTtsEndpoint(config.baseUrl)
  const key = cacheKey(input, config)

  if (!options.bypassCache) {
    const cached = readCached(key)
    if (cached) return { ...cached, cached: true }
  }

  const body: Record<string, unknown> = {
    input,
    response_format: 'wav'
  }
  if (config.voice) body.voice = config.voice
  if (config.speed) body.speed = config.speed

  let response: Response
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: combineSignals(options.signal, options.timeoutMs ?? TTS_REQUEST_TIMEOUT_MS)
    })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`Cannot reach the TTS server: ${sanitizeMessage(reason)}`)
  }

  if (!response.ok) {
    const detail = await readErrorBody(response)
    throw new Error(`TTS server returned HTTP ${response.status}${detail ? `: ${detail}` : ''}`)
  }

  const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
  if (!isAudioContentType(contentType)) {
    throw new Error(`TTS server returned an unexpected content type (${contentType || 'missing'})`)
  }

  const maxAudioBytes = options.maxAudioBytes ?? TTS_MAX_AUDIO_BYTES
  const contentLength = Number(response.headers.get('content-length') ?? '0')
  if (Number.isFinite(contentLength) && contentLength > maxAudioBytes) {
    throw new Error('TTS audio exceeds the response size limit')
  }

  const buffer = await readBodyWithLimit(response, maxAudioBytes)
  if (buffer.byteLength === 0) throw new Error('TTS server returned empty audio')

  const audio = { audio: buffer, contentType }
  writeCached(key, audio)
  return { ...audio, cached: false }
}

/**
 * Synthesizes one short sentence to prove the endpoint works, then asks the
 * server for its voice list. A server that does not expose `/audio/voices` is
 * still considered healthy; the UI then falls back to its default voice.
 */
export async function testTtsConnection(config: TtsVoiceConfig): Promise<TtsProbeResult> {
  try {
    const result = await synthesizeSpeech(
      'Xin chào, đây là bài kiểm tra giọng đọc của MiChat.',
      config,
      { bypassCache: true, timeoutMs: TTS_TEST_TIMEOUT_MS }
    )
    const voices = await listTtsVoices(config.baseUrl).catch(() => [])
    return {
      ok: true,
      message: `Synthesized ${result.audio.byteLength} bytes of ${result.contentType}.`,
      contentType: result.contentType,
      bytes: result.audio.byteLength,
      voices
    }
  } catch (error) {
    return {
      ok: false,
      message: sanitizeMessage(error instanceof Error ? error.message : String(error))
    }
  }
}

function pickVoiceArray(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload
  if (!payload || typeof payload !== 'object') return []
  const record = payload as Record<string, unknown>
  if (Array.isArray(record.voices)) return record.voices
  if (Array.isArray(record.data)) return record.data
  return []
}

export async function listTtsVoices(baseUrl: string): Promise<string[]> {
  const endpoint = resolveTtsEndpoint(baseUrl).replace(/\/audio\/speech$/, '/audio/voices')
  const response = await fetch(endpoint, {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(TTS_VOICES_TIMEOUT_MS)
  })
  if (!response.ok) return []

  const payload = (await response.json()) as unknown
  const voices: string[] = []
  for (const candidate of pickVoiceArray(payload)) {
    if (typeof candidate === 'string') {
      voices.push(candidate)
      continue
    }
    if (candidate && typeof candidate === 'object') {
      const record = candidate as Record<string, unknown>
      const value = record.id ?? record.name ?? record.voice
      if (typeof value === 'string' && value.trim()) voices.push(value.trim())
    }
  }
  return [...new Set(voices)].slice(0, 100)
}

/** Resolves the voice/speed settings into a client config. */
export function toTtsVoiceConfig(input: {
  baseUrl: string
  voice?: string
  speed?: number
}): TtsVoiceConfig {
  return {
    baseUrl: input.baseUrl,
    voice: input.voice?.trim() || undefined,
    speed: typeof input.speed === 'number' ? input.speed : undefined
  }
}
