import { beforeEach, describe, expect, it, vi } from 'vitest'

const createOpenAICompatible = vi.hoisted(() => vi.fn())

vi.mock('@ai-sdk/openai-compatible', () => ({
  createOpenAICompatible
}))

import { OpenAICompatibleClient } from '../src/main/ai/OpenAICompatibleClient'

function createClient(): OpenAICompatibleClient {
  return new OpenAICompatibleClient({
    name: 'michat-api',
    defaultBaseUrl: 'http://127.0.0.1:8080/v1',
    defaultChatModel: 'chat-model',
    defaultEmbeddingModel: 'embed-model',
    capabilities: { chat: true, embedding: true }
  })
}

describe('OpenAICompatibleClient credentials', () => {
  beforeEach(() => {
    createOpenAICompatible.mockReset()
    createOpenAICompatible.mockReturnValue({})
  })

  it('uses a dedicated key for a distinct embedding endpoint', () => {
    const client = createClient()
    client.configure({
      baseUrl: 'http://127.0.0.1:8080/v1',
      embeddingBaseUrl: 'http://127.0.0.1:8081/v1',
      apiKey: 'chat-key',
      embeddingApiKey: 'embed-key',
      model: 'chat-model'
    })

    expect(createOpenAICompatible).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ apiKey: 'chat-key' })
    )
    expect(createOpenAICompatible).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ apiKey: 'embed-key' })
    )
  })

  it('does not forward the chat key to a distinct embedding endpoint', () => {
    const client = createClient()
    client.configure({
      baseUrl: 'http://127.0.0.1:8080/v1',
      embeddingBaseUrl: 'http://127.0.0.1:8081/v1',
      apiKey: 'chat-key',
      model: 'chat-model'
    })

    expect(createOpenAICompatible).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ apiKey: '' })
    )
  })
})
