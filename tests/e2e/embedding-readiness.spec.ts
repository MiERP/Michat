import { createServer, type Server } from 'http'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { _electron as electron, expect, test } from '@playwright/test'

interface FakeApi {
  server: Server
  baseUrl: string
}

async function startChatOnlyApi(): Promise<FakeApi> {
  const server = createServer((request, response) => {
    if (request.url?.endsWith('/embeddings')) {
      response.writeHead(501, { 'Content-Type': 'application/json' })
      response.end(
        JSON.stringify({
          error: {
            code: 501,
            message: 'This server does not support embeddings. Start it with `--embeddings`',
            type: 'not_supported_error'
          }
        })
      )
      return
    }
    if (request.url?.endsWith('/models')) {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ data: [{ id: 'chat-only-model' }] }))
      return
    }
    response.writeHead(404)
    response.end()
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Failed to start fake API')
  return { server, baseUrl: `http://127.0.0.1:${address.port}/v1` }
}

async function startEmbeddingApi(): Promise<FakeApi> {
  const server = createServer((request, response) => {
    if (request.url?.endsWith('/embeddings')) {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(
        JSON.stringify({
          data: [{ embedding: Array.from({ length: 1024 }, () => 0.01) }],
          usage: { prompt_tokens: 1 }
        })
      )
      return
    }
    if (request.url?.endsWith('/models')) {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ data: [{ id: 'qwen3-embedding-0.6b' }] }))
      return
    }
    response.writeHead(404)
    response.end()
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Failed to start fake API')
  return { server, baseUrl: `http://127.0.0.1:${address.port}/v1` }
}

test('Test Connection separates chat from a chat-only endpoint and accepts a real embedding server', async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), 'michat-embedding-e2e-'))
  const chat = await startChatOnlyApi()
  const embedding = await startEmbeddingApi()

  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    env: { ...process.env, MICHAT_E2E_OFFSCREEN: '1' } as Record<string, string>
  })

  try {
    const page = await app.firstWindow()
    const consoleErrors: string[] = []
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text())
    })
    page.on('pageerror', (error) => consoleErrors.push(error.message))
    await page.waitForLoadState('domcontentloaded')

    await page.getByRole('button', { name: /get started|bắt đầu/i }).click()
    await page.getByRole('button', { name: /settings|cài đặt/i }).click()
    await page.getByRole('button', { name: /local api|api cục bộ/i }).click()

    await page.getByRole('textbox', { name: /^(api base url|địa chỉ api)$/i }).fill(chat.baseUrl)
    await page.getByRole('button', { name: /test connection|kiểm tra kết nối/i }).click()

    await expect(page.getByText(/cannot create embeddings/i)).toBeVisible()
    await expect(page.getByText(/--embeddings/)).toBeVisible()

    const failed = await page.evaluate(
      (baseUrl) => window.api.api.testConnection({ baseUrl, embeddingBaseUrl: '' }),
      chat.baseUrl
    )
    expect(failed.ok).toBe(false)
    expect(failed.embedding?.ok).toBe(false)
    expect(failed.embedding?.endpoint).toBe(chat.baseUrl)
    expect(failed.embedding?.message).toContain('Embedding API base URL')

    await page
      .getByRole('textbox', { name: /embedding api base url|địa chỉ api embedding/i })
      .fill(embedding.baseUrl)
    await page.getByRole('button', { name: /test connection|kiểm tra kết nối/i }).click()

    await expect(page.getByText(/connection successful|kết nối thành công/i)).toBeVisible()
    await expect(page.getByText(/1024/)).toBeVisible()

    const healthy = await page.evaluate(
      ({ baseUrl, embeddingBaseUrl }) =>
        window.api.api.testConnection({ baseUrl, embeddingBaseUrl }),
      { baseUrl: chat.baseUrl, embeddingBaseUrl: embedding.baseUrl }
    )
    expect(healthy.ok).toBe(true)
    expect(healthy.embedding).toMatchObject({
      ok: true,
      endpoint: embedding.baseUrl,
      model: 'qwen3-embedding-0.6b',
      dimensions: 1024
    })

    await page.getByRole('button', { name: /save api settings|lưu cấu hình api/i }).click()
    await expect(page.getByText(/saved|đã lưu/iu)).toBeVisible()

    const saved = await page.evaluate(() => window.api.api.getConfig())
    expect(saved.embeddingBaseUrl).toBe(embedding.baseUrl)

    const probe = await page.evaluate(() => window.api.knowledge.probeEmbeddingDimensions())
    expect(probe).toMatchObject({ success: true, dimensions: 1024 })

    expect(consoleErrors).toEqual([])
  } finally {
    await app.close()
    await new Promise<void>((resolve) => chat.server.close(() => resolve()))
    await new Promise<void>((resolve) => embedding.server.close(() => resolve()))
    rmSync(userDataDir, { recursive: true, force: true })
  }
})
