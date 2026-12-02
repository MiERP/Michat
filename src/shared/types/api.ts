/** Renderer-safe configuration for the external local API. */
export interface PublicApiConfig {
  baseUrl: string
  embeddingBaseUrl?: string
  contextWindow: number
  hasApiKey: boolean
  /** True when a separate embedding endpoint has its own credential. */
  hasEmbeddingApiKey?: boolean
}

export interface SaveApiConfigInput {
  baseUrl?: string
  embeddingBaseUrl?: string
  contextWindow?: number
  apiKey?: string
  clearApiKey?: boolean
  /** Optional credential for a distinct embedding endpoint. */
  embeddingApiKey?: string
  clearEmbeddingApiKey?: boolean
}

/** Result of verifying the effective embedding endpoint. */
export interface EmbeddingTestResult {
  ok: boolean
  /** Effective embedding endpoint (separate URL when configured, else the chat URL). */
  endpoint: string
  model?: string
  dimensions?: number
  /** Actionable, sanitized explanation (English, rendered under a localized label). */
  message: string
}

export interface ApiTestResult {
  /** Overall: the chat check and the embedding readiness check both passed. */
  ok: boolean
  message: string
  status?: number
  models?: string[]
  chat?: {
    ok: boolean
    message: string
  }
  embedding?: EmbeddingTestResult
}
