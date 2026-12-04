import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import {
  clearTtsCache,
  listTtsVoices,
  resolveTtsEndpoint,
  synthesizeSpeech,
  testTtsConnection
} from '../src/main/ai/ttsClient'

interface CapturedRequest {
  url: string
  body: Record<string, unknown>
}

const WAV_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x01, 0x02])

async function startServer(
  handler: (request: CapturedRequest, response: import('node:http').ServerResponse) => void
): Promise<{ baseUrl: string; requests: CapturedRequest[]; close: () => Promise<void> }> {
  const requests: CapturedRequest[] = []
  const server = createServer((request, response) => {
    let raw = ''
    request.on('data', (chunk) => {
      raw += chunk
    })
    request.on('end', () => {
      const captured: CapturedRequest = {
        url: request.url ?? '',
        body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
      }
      requests.push(captured)
      handler(captured, response)
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

afterEach(() => clearTtsCache())

describe('ttsClient', () => {
  it('posts an OpenAI-compatible speech request and returns audio', async () => {
    const server = await startServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'audio/wav' })
      response.end(Buffer.from(WAV_BYTES))
    })

    try {
      const result = await synthesizeSpeech('Xin chào', {
        baseUrl: server.baseUrl,
        voice: 'Minh Quân',
        speed: 1.25
      })

      expect(result.contentType).toBe('audio/wav')
      expect(Array.from(result.audio)).toEqual(Array.from(WAV_BYTES))
      expect(result.cached).toBe(false)

      expect(server.requests).toHaveLength(1)
      expect(server.requests[0].url).toBe('/v1/audio/speech')
      expect(server.requests[0].body).toMatchObject({
        input: 'Xin chào',
        voice: 'Minh Quân',
        speed: 1.25,
        response_format: 'wav'
      })
    } finally {
      await server.close()
    }
  })

  it('serves a repeated answer from the in-memory cache', async () => {
    const server = await startServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'audio/wav' })
      response.end(Buffer.from(WAV_BYTES))
    })

    try {
      const config = { baseUrl: server.baseUrl, voice: 'Minh Quân' }
      const first = await synthesizeSpeech('Câu trả lời', config)
      const second = await synthesizeSpeech('Câu trả lời', config)

      expect(first.cached).toBe(false)
      expect(second.cached).toBe(true)
      expect(server.requests).toHaveLength(1)
    } finally {
      await server.close()
    }
  })

  it('rejects a non-loopback endpoint before any network call', async () => {
    await expect(
      synthesizeSpeech('Xin chào', { baseUrl: 'http://10.0.0.5:8082/v1' })
    ).rejects.toThrow(/localhost/)
  })

  it('reports the server error message without leaking the body', async () => {
    const server = await startServer((_request, response) => {
      response.writeHead(503, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ error: { message: 'model not loaded' } }))
    })

    try {
      await expect(synthesizeSpeech('Xin chào', { baseUrl: server.baseUrl })).rejects.toThrow(
        /HTTP 503: model not loaded/
      )
    } finally {
      await server.close()
    }
  })

  it('rejects a non-audio content type', async () => {
    const server = await startServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ ok: true }))
    })

    try {
      await expect(synthesizeSpeech('Xin chào', { baseUrl: server.baseUrl })).rejects.toThrow(
        /unexpected content type/
      )
    } finally {
      await server.close()
    }
  })

  it('builds the speech endpoint from a /v1 base URL', () => {
    expect(resolveTtsEndpoint('http://127.0.0.1:8082/v1')).toBe(
      'http://127.0.0.1:8082/v1/audio/speech'
    )
    expect(() => resolveTtsEndpoint('https://example.com/v1')).toThrow(/localhost/)
  })

  it('reads voice ids from a server that exposes them', async () => {
    const server = await startServer((request, response) => {
      if (request.url === '/v1/audio/voices') {
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ voices: [{ id: 'minh-quan' }, 'Mai Anh'] }))
        return
      }
      response.writeHead(404)
      response.end()
    })

    try {
      await expect(listTtsVoices(server.baseUrl)).resolves.toEqual(['minh-quan', 'Mai Anh'])
    } finally {
      await server.close()
    }
  })

  it('ignores a malformed voice payload instead of iterating a string', async () => {
    const server = await startServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ voices: 'minh-quan' }))
    })

    try {
      await expect(listTtsVoices(server.baseUrl)).resolves.toEqual([])
    } finally {
      await server.close()
    }
  })

  it('rejects empty audio', async () => {
    const server = await startServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'audio/wav' })
      response.end()
    })

    try {
      await expect(synthesizeSpeech('Xin chào', { baseUrl: server.baseUrl })).rejects.toThrow(
        /empty audio/
      )
    } finally {
      await server.close()
    }
  })

  it('rejects a response that declares more than 25 MB', async () => {
    const server = await startServer((_request, response) => {
      response.writeHead(200, {
        'Content-Type': 'audio/wav',
        'Content-Length': String(25 * 1024 * 1024 + 1)
      })
      response.end()
    })

    try {
      await expect(synthesizeSpeech('Xin chào', { baseUrl: server.baseUrl })).rejects.toThrow(
        /size limit/
      )
    } finally {
      server.close()
    }
  })

  it('stops reading a chunked body once it crosses the cap', async () => {
    const server = await startServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'audio/wav' })
      response.write(Buffer.from(WAV_BYTES))
      response.end(Buffer.from(WAV_BYTES))
    })

    try {
      await expect(
        synthesizeSpeech('Xin chào', { baseUrl: server.baseUrl }, { maxAudioBytes: 5 })
      ).rejects.toThrow(/size limit/)
    } finally {
      await server.close()
    }
  })

  it('times out a server that never answers', async () => {
    const server = await startServer((_request, response) => {
      setTimeout(() => {
        response.writeHead(200, { 'Content-Type': 'audio/wav' })
        response.end(Buffer.from(WAV_BYTES))
      }, 500)
    })

    try {
      await expect(
        synthesizeSpeech('Xin chào', { baseUrl: server.baseUrl }, { timeoutMs: 20 })
      ).rejects.toThrow(/Cannot reach the TTS server/)
    } finally {
      server.close()
    }
  })

  it('reports a loopback violation from the probe instead of throwing', async () => {
    await expect(
      testTtsConnection({ baseUrl: 'http://192.168.1.10:8082/v1' })
    ).resolves.toMatchObject({ ok: false })
  })
})
