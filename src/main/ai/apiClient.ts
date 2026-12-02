import { OpenAICompatibleClient } from './OpenAICompatibleClient'
import type { ApiConfigManager } from './apiConfigManager'
import type { ChatProvider, EmbeddingProvider, StoredApiConfig } from './types'
import type { ApiTestResult, EmbeddingTestResult } from '../../shared/types/api'
import { REQUIRED_EMBEDDING_DIMENSIONS } from '../../shared/types/knowledge'
import { assertLoopbackHttpUrl } from '../security/guards'
import Logger from '../../shared/utils/logger'

type ClientKind = 'chat' | 'embedding'

interface CachedClient {
  key: string
  client: OpenAICompatibleClient
}

interface DiscoveryEntry {
  model: string | null
  lastGood: string | null
  expiresAt: number
}

interface ReadinessEntry {
  result: EmbeddingTestResult
  expiresAt: number
}

const MODEL_DISCOVERY_TTL_MS = 60_000
const MODEL_DISCOVERY_FAILURE_TTL_MS = 15_000
const EMBEDDING_PROBE_TIMEOUT_MS = 10_000
const EMBEDDING_READY_TTL_MS = 60_000
const EMBEDDING_FAILURE_TTL_MS = 15_000
const EMBEDDING_DETAIL_MAX = 240
const EMBEDDING_PROBE_INPUT = 'michat embedding probe'
// A hostile loopback process must not be able to OOM the main process by
// streaming an unbounded /models or /embeddings body.
const EMBEDDING_BODY_MAX_BYTES = 1_048_576
const EMBEDDING_ERROR_BODY_MAX_BYTES = 65_536

function normalizeBaseUrl(value: string, label: string): string {
  return assertLoopbackHttpUrl(value, label).toString().replace(/\/$/, '')
}

interface ModelPayload {
  data?: Array<{ id?: string; name?: string }>
  models?: Array<{ id?: string; name?: string }>
}

function modelIdsFrom(payload: ModelPayload): string[] {
  // Some servers return an empty `data` array alongside `models`. Prefer
  // whichever list actually contains entries.
  const entries =
    Array.isArray(payload.data) && payload.data.length > 0
      ? payload.data
      : Array.isArray(payload.models)
        ? payload.models
        : []
  return entries.map((entry) => (entry.id ?? entry.name ?? '').trim()).filter(Boolean)
}

/** Server-controlled strings must not forge log lines with newlines or tabs. */
function logSafe(value: string): string {
  return value.replace(/[\r\n\t]+/g, ' ').slice(0, 200)
}

/**
 * Upstream error text used in an IPC-visible message. Collapse whitespace so a
 * multi-line llama-server body cannot forge UI lines, then truncate.
 */
function sanitizeEmbeddingDetail(value: string): string {
  const collapsed = value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!collapsed) return 'no details'
  return collapsed.length > EMBEDDING_DETAIL_MAX
    ? `${collapsed.slice(0, EMBEDDING_DETAIL_MAX - 1)}…`
    : collapsed
}

/** Server-controlled model ids are shown in messages and logs. */
function labelSafe(value: string | undefined): string {
  const cleaned = (value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
  return cleaned || 'unknown'
}

/**
 * Read a response body with a hard byte cap. `AbortSignal.timeout` only bounds
 * time; a loopback server can still stream gigabytes in ten seconds.
 */
async function readResponseTextCapped(response: Response, maxBytes: number): Promise<string> {
  const lengthHeader =
    response.headers && typeof response.headers.get === 'function'
      ? response.headers.get('content-length')
      : null
  const declared = lengthHeader ? Number(lengthHeader) : NaN
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error('response body too large')
  }
  if (!response.body) {
    // Test doubles may provide only text(); real responses always stream.
    return await response.text()
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let total = 0
  let text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new Error('response body too large')
      }
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
  } finally {
    reader.releaseLock()
  }
  return text
}

function embeddingNoModelMessage(endpoint: string): string {
  return (
    `No embedding model is advertised at ${endpoint}. Load an embedding model ` +
    '(for example bge-m3) or set "Embedding API base URL" in Settings > API to a ' +
    'server that advertises one.'
  )
}

function embeddingUnsupportedMessage(endpoint: string): string {
  return (
    `The API at ${endpoint} cannot create embeddings (start llama-server with ` +
    '--embeddings). Run a separate embedding server (for example bge-m3 on ' +
    'http://127.0.0.1:8081/v1) and set "Embedding API base URL" in Settings > API.'
  )
}

function embeddingWrongDimensionsMessage(
  model: string | undefined,
  endpoint: string,
  dimensions: number
): string {
  return (
    `Embedding model "${labelSafe(model)}" at ${endpoint} returns ` +
    `${dimensions}-dimensional vectors, but MiChat requires ` +
    `${REQUIRED_EMBEDDING_DIMENSIONS}. Load a ${REQUIRED_EMBEDDING_DIMENSIONS}-dimension ` +
    'embedding model (for example bge-m3).'
  )
}

function embeddingUnreachableMessage(endpoint: string, detail: string): string {
  return (
    `Embedding API at ${endpoint} is unreachable: ${sanitizeEmbeddingDetail(detail)}. ` +
    'Check that the embedding server is running and the URL is correct.'
  )
}

function embeddingEmptyVectorMessage(endpoint: string, model: string | undefined): string {
  return (
    `The API at ${endpoint} returned no embedding vector for model ` +
    `"${labelSafe(model)}". Check that an embedding model is loaded.`
  )
}

function isEmbeddingUnsupported(status: number, detail: string): boolean {
  return (
    status === 501 ||
    /not_supported_error|does not support embeddings|not support embeddings/i.test(detail)
  )
}

function embeddingLikeId(id: string): boolean {
  return /embed|bge|e5|gte/i.test(id)
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return 'Unknown error'
}

/** Defense in depth: no probe helper fetches an unvalidated URL. */
function loopbackEmbeddingEndpoint(endpoint: string): string {
  return assertLoopbackHttpUrl(endpoint, 'Embedding API base URL').toString().replace(/\/$/, '')
}

class ApiClient {
  /**
   * One reusable client per capability. Rebuilding the Vercel AI SDK provider
   * on every query/embedding call was pure overhead; the cache key includes
   * every setting that changes the client, so a saved configuration is picked
   * up on the next call without a stale provider.
   */
  private readonly clients = new Map<ClientKind, CachedClient>()
  private readonly discoveredModels = new Map<string, DiscoveryEntry>()
  private readonly discoveryInFlight = new Map<string, Promise<string | null>>()
  private readonly embeddingReadiness = new Map<string, ReadinessEntry>()
  private readonly embeddingReadinessInFlight = new Map<string, Promise<EmbeddingTestResult>>()

  constructor(private readonly configManager: ApiConfigManager) {}

  private cacheKey(kind: ClientKind, config: StoredApiConfig, model: string): string {
    return [
      kind,
      config.baseUrl,
      model,
      config.embeddingBaseUrl ?? '',
      config.apiKey ?? '',
      config.embeddingApiKey ?? ''
    ].join('\u0000')
  }

  /** A distinct embedding origin gets its own credential, never the chat key. */
  private embeddingApiKeyFor(config: StoredApiConfig): string | undefined {
    if (!config.embeddingBaseUrl) return config.apiKey
    const base = config.baseUrl.replace(/\/$/, '')
    const embedding = config.embeddingBaseUrl.replace(/\/$/, '')
    return embedding === base ? config.apiKey : config.embeddingApiKey
  }

  /**
   * The server owns model selection. If the user did not pin a model id,
   * use the first model advertised by its OpenAI-compatible `/models` endpoint.
   */
  private async discoverModel(
    baseUrl: string,
    apiKey: string | undefined,
    kind: ClientKind
  ): Promise<string | null> {
    const cacheKey = `${kind}\u0000${baseUrl}\u0000${apiKey ?? ''}`
    const cached = this.discoveredModels.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) return cached.model

    const inFlight = this.discoveryInFlight.get(cacheKey)
    if (inFlight) return inFlight

    const request = this.fetchModel(
      baseUrl,
      apiKey,
      cacheKey,
      cached?.lastGood ?? null,
      kind
    ).finally(() => this.discoveryInFlight.delete(cacheKey))
    this.discoveryInFlight.set(cacheKey, request)
    return request
  }

  private async fetchModel(
    baseUrl: string,
    apiKey: string | undefined,
    cacheKey: string,
    lastGood: string | null,
    kind: ClientKind
  ): Promise<string | null> {
    try {
      const headers: Record<string, string> = { Accept: 'application/json' }
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`
      const response = await fetch(`${baseUrl}/models`, {
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(EMBEDDING_PROBE_TIMEOUT_MS)
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)

      const raw = await readResponseTextCapped(response, EMBEDDING_BODY_MAX_BYTES)
      const payload = JSON.parse(raw) as ModelPayload
      const ids = modelIdsFrom(payload)
      // A single OpenAI-compatible gateway may advertise both a chat model and
      // an embedding model. Pick a plausible id for each capability; fall back
      // to the first id when the server uses neutral names.
      let model: string | null
      if (kind === 'embedding') {
        model = this.chooseEmbeddingModel(ids)
      } else {
        model = ids.find((id) => !embeddingLikeId(id)) ?? ids[0] ?? null
      }

      // An empty list often means the external server is still loading. Keep
      // the last model that worked, and retry on the short failure TTL.
      const effectiveModel = model ?? lastGood
      const ttl = model ? MODEL_DISCOVERY_TTL_MS : MODEL_DISCOVERY_FAILURE_TTL_MS
      this.discoveredModels.set(cacheKey, {
        model: effectiveModel,
        lastGood: model ?? lastGood,
        expiresAt: Date.now() + ttl
      })
      if (model) Logger.info('ApiClient', `Discovered model: ${logSafe(model)}`)
      else Logger.warn('ApiClient', `Model discovery for ${logSafe(baseUrl)} returned no model`)
      return effectiveModel
    } catch (error) {
      // An unreachable local server is expected on first launch/CI. Log only a
      // one-line message: passing the Error object prints a multi-line stack
      // that trips "no main-process errors" checks and adds no local detail.
      Logger.warn(
        'ApiClient',
        `Model discovery failed for ${logSafe(baseUrl)}: ${logSafe(errorMessage(error))}`
      )
      // A transient /models failure must not tear down a provider that was
      // already working; fall back to the last successfully discovered id.
      this.discoveredModels.set(cacheKey, {
        model: lastGood,
        lastGood,
        expiresAt: Date.now() + MODEL_DISCOVERY_FAILURE_TTL_MS
      })
      return lastGood
    }
  }

  /**
   * GET /models without touching the discovery cache. Used by Test Connection
   * so an unsaved draft can never poison the saved configuration's cache.
   */
  private async fetchModelIdsFor(
    endpoint: string,
    apiKey: string | undefined
  ): Promise<{ ids: string[] } | { error: string }> {
    try {
      const safeEndpoint = loopbackEmbeddingEndpoint(endpoint)
      const headers: Record<string, string> = { Accept: 'application/json' }
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`
      const response = await fetch(`${safeEndpoint}/models`, {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(EMBEDDING_PROBE_TIMEOUT_MS)
      })
      if (!response.ok) {
        return { error: `HTTP ${response.status}: ${response.statusText}` }
      }
      const raw = await readResponseTextCapped(response, EMBEDDING_BODY_MAX_BYTES)
      return { ids: modelIdsFrom(JSON.parse(raw) as ModelPayload) }
    } catch (error) {
      return { error: errorMessage(error) }
    }
  }

  private chooseEmbeddingModel(ids: string[]): string | null {
    const embeddingModel = ids.find(embeddingLikeId)
    if (embeddingModel) return embeddingModel
    // A single-model server (for example bge-m3 behind a neutral alias) owns
    // the only advertised id. Several ids with none embedding-like must not
    // silently embed with a chat model.
    return ids.length === 1 ? ids[0] : null
  }

  /** POST a tiny input and validate the returned vector size. */
  private async probeEmbeddingAt(
    endpoint: string,
    model: string,
    apiKey: string | undefined
  ): Promise<EmbeddingTestResult> {
    let safeEndpoint: string
    try {
      safeEndpoint = loopbackEmbeddingEndpoint(endpoint)
    } catch (error) {
      return { ok: false, endpoint, model, message: errorMessage(error) }
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    }
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`

    try {
      const response = await fetch(`${safeEndpoint}/embeddings`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model, input: EMBEDDING_PROBE_INPUT }),
        redirect: 'error',
        signal: AbortSignal.timeout(EMBEDDING_PROBE_TIMEOUT_MS)
      })

      if (!response.ok) {
        let detail = ''
        try {
          detail = await readResponseTextCapped(response, EMBEDDING_ERROR_BODY_MAX_BYTES)
        } catch {
          detail = 'response body too large'
        }
        const parsedDetail = (() => {
          try {
            const payload = JSON.parse(detail) as { error?: { message?: unknown } }
            return typeof payload.error?.message === 'string' ? payload.error.message : detail
          } catch {
            return detail
          }
        })()
        if (isEmbeddingUnsupported(response.status, parsedDetail)) {
          return {
            ok: false,
            endpoint: safeEndpoint,
            model,
            message: embeddingUnsupportedMessage(safeEndpoint)
          }
        }
        return {
          ok: false,
          endpoint: safeEndpoint,
          model,
          message:
            `The API at ${safeEndpoint} rejected the embedding probe with HTTP ` +
            `${response.status}: ${sanitizeEmbeddingDetail(parsedDetail)}`
        }
      }

      const raw = await readResponseTextCapped(response, EMBEDDING_BODY_MAX_BYTES)
      const payload = JSON.parse(raw) as {
        data?: Array<{ embedding?: unknown }>
      }
      const vector = payload?.data?.[0]?.embedding
      if (!Array.isArray(vector) || vector.length === 0) {
        return {
          ok: false,
          endpoint: safeEndpoint,
          model,
          message: embeddingEmptyVectorMessage(safeEndpoint, model)
        }
      }

      if (vector.length !== REQUIRED_EMBEDDING_DIMENSIONS) {
        return {
          ok: false,
          endpoint: safeEndpoint,
          model,
          dimensions: vector.length,
          message: embeddingWrongDimensionsMessage(model, safeEndpoint, vector.length)
        }
      }

      if (!vector.every((value) => typeof value === 'number' && Number.isFinite(value))) {
        return {
          ok: false,
          endpoint: safeEndpoint,
          model,
          message: embeddingEmptyVectorMessage(safeEndpoint, model)
        }
      }

      return {
        ok: true,
        endpoint: safeEndpoint,
        model,
        dimensions: vector.length,
        message: 'Embedding API is ready.'
      }
    } catch (error) {
      return {
        ok: false,
        endpoint: safeEndpoint,
        model,
        message: embeddingUnreachableMessage(safeEndpoint, errorMessage(error))
      }
    }
  }

  /** Cached readiness for a concrete endpoint + model (probe once per TTL). */
  private async readinessFor(
    endpoint: string,
    apiKey: string | undefined,
    model: string
  ): Promise<EmbeddingTestResult> {
    const key = [endpoint, apiKey ?? '', model].join('\u0000')
    const cached = this.embeddingReadiness.get(key)
    if (cached && cached.expiresAt > Date.now()) return cached.result

    const inFlight = this.embeddingReadinessInFlight.get(key)
    if (inFlight) return inFlight

    const request = this.probeEmbeddingAt(endpoint, model, apiKey)
      .then((result) => {
        this.embeddingReadiness.set(key, {
          result,
          expiresAt: Date.now() + (result.ok ? EMBEDDING_READY_TTL_MS : EMBEDDING_FAILURE_TTL_MS)
        })
        return result
      })
      .finally(() => this.embeddingReadinessInFlight.delete(key))
    this.embeddingReadinessInFlight.set(key, request)
    return request
  }

  /**
   * Readiness of the currently saved embedding configuration. Every ingestion,
   * retrieval and maintenance path goes through this before embedding.
   */
  async getEmbeddingReadiness(): Promise<EmbeddingTestResult> {
    const config = await this.configManager.getConfig()
    if (!config.baseUrl) {
      return {
        ok: false,
        endpoint: '',
        message: 'API base URL is empty. Set it in Settings > API.'
      }
    }

    let baseUrl: string
    try {
      baseUrl = normalizeBaseUrl(config.baseUrl, 'API base URL')
    } catch (error) {
      return { ok: false, endpoint: config.baseUrl, message: errorMessage(error) }
    }

    let endpoint = baseUrl
    if (config.embeddingBaseUrl) {
      try {
        endpoint = normalizeBaseUrl(config.embeddingBaseUrl, 'Embedding API base URL')
      } catch (error) {
        return { ok: false, endpoint: config.embeddingBaseUrl, message: errorMessage(error) }
      }
    }

    const embeddingApiKey = this.embeddingApiKeyFor(config)
    const model = await this.discoverModel(endpoint, embeddingApiKey, 'embedding')
    if (!model) return { ok: false, endpoint, message: embeddingNoModelMessage(endpoint) }
    return this.readinessFor(endpoint, embeddingApiKey, model)
  }

  /** Readiness for an unsaved Test Connection draft. Does not touch the cache. */
  private async readinessForDraft(
    endpoint: string,
    embeddingApiKey: string | undefined
  ): Promise<EmbeddingTestResult> {
    const discovery = await this.fetchModelIdsFor(endpoint, embeddingApiKey)
    if ('error' in discovery) {
      return {
        ok: false,
        endpoint,
        message: embeddingUnreachableMessage(endpoint, discovery.error)
      }
    }
    const model = this.chooseEmbeddingModel(discovery.ids)
    if (!model) return { ok: false, endpoint, message: embeddingNoModelMessage(endpoint) }
    return this.probeEmbeddingAt(endpoint, model, embeddingApiKey)
  }

  private async createClient(
    kind: ClientKind,
    config: StoredApiConfig
  ): Promise<OpenAICompatibleClient | null> {
    if (!config.baseUrl) return null

    const baseUrl = normalizeBaseUrl(config.baseUrl, 'API base URL')
    // A separate embedding endpoint is optional, but must obey the same
    // loopback-only rule as the chat endpoint. Validate legacy stored values
    // here too, not just when the renderer saves a new configuration.
    const embeddingBaseUrl =
      kind === 'embedding' && config.embeddingBaseUrl
        ? normalizeBaseUrl(config.embeddingBaseUrl, 'Embedding API base URL')
        : undefined
    const endpoint = kind === 'embedding' ? (embeddingBaseUrl ?? baseUrl) : baseUrl
    const endpointApiKey = kind === 'embedding' ? this.embeddingApiKeyFor(config) : config.apiKey
    // Model choice belongs to the external server. Legacy saved ids are
    // intentionally ignored so upgrading does not keep a stale alias alive.
    const model = await this.discoverModel(endpoint, endpointApiKey, kind)
    if (!model) return null

    const key = this.cacheKey(kind, config, model)
    const cached = this.clients.get(kind)
    if (cached?.key === key) return cached.client

    // A discovered model is not proof that the endpoint can embed: llama-server
    // advertises its chat model even when it was started without --embeddings.
    // Readiness is the sole embedding-capability gate.
    if (kind === 'embedding') {
      const readiness = await this.readinessFor(endpoint, endpointApiKey, model)
      if (!readiness.ok) {
        Logger.warn(
          'ApiClient',
          `Embedding readiness failed for ${logSafe(endpoint)}: ${logSafe(readiness.message)}`
        )
        return null
      }
    }

    const client = new OpenAICompatibleClient({
      name: 'michat-api',
      defaultBaseUrl: baseUrl,
      defaultChatModel: model,
      defaultEmbeddingModel: model,
      capabilities: { chat: true, embedding: true }
    })
    client.configure({
      baseUrl,
      apiKey: config.apiKey,
      embeddingApiKey: config.embeddingApiKey,
      model,
      embeddingBaseUrl
    })
    this.clients.set(kind, { key, client })
    return client
  }

  /** Drop cached providers after a configuration or server-model change. */
  clearCache(): void {
    this.clients.clear()
    this.discoveredModels.clear()
    this.discoveryInFlight.clear()
    this.embeddingReadiness.clear()
    this.embeddingReadinessInFlight.clear()
  }

  async getChatProvider(): Promise<ChatProvider | null> {
    const client = await this.createClient('chat', await this.configManager.getConfig())
    if (!client || !client.hasChatCapability()) {
      Logger.warn('ApiClient', 'Chat API is not configured')
      return null
    }
    return client
  }

  async getEmbeddingProvider(): Promise<EmbeddingProvider | null> {
    const client = await this.createClient('embedding', await this.configManager.getConfig())
    if (!client || !client.hasEmbeddingCapability()) {
      Logger.warn('ApiClient', 'Embedding API is not configured')
      return null
    }
    return client
  }

  async getContextWindow(): Promise<number> {
    return (await this.configManager.getConfig()).contextWindow
  }

  /**
   * Model + effective embedding endpoint. Vectors are only comparable when
   * both parts match, so this is persisted per notebook after a full embed.
   */
  async getEmbeddingSignature(): Promise<string | null> {
    const provider = await this.getEmbeddingProvider()
    return provider?.getSignature?.() ?? null
  }

  async testConnection(draft?: {
    baseUrl?: string
    embeddingBaseUrl?: string
    apiKey?: string
    clearApiKey?: boolean
    embeddingApiKey?: string
    clearEmbeddingApiKey?: boolean
  }): Promise<ApiTestResult> {
    const config = await this.configManager.getConfig()
    const baseUrlRaw = (draft?.baseUrl ?? config.baseUrl).trim()
    if (!baseUrlRaw) {
      return {
        ok: false,
        message: 'API base URL is empty',
        embedding: {
          ok: false,
          endpoint: '',
          message: 'API base URL is empty. Set it in Settings > API.'
        }
      }
    }

    let apiKey = draft?.apiKey?.trim() || config.apiKey
    if (draft?.clearApiKey) apiKey = undefined

    let embeddingApiKey = draft?.embeddingApiKey?.trim() || config.embeddingApiKey
    if (draft?.clearEmbeddingApiKey) embeddingApiKey = undefined

    const embeddingBaseRaw = draft
      ? (draft.embeddingBaseUrl ?? '').trim()
      : (config.embeddingBaseUrl ?? '').trim()

    let baseUrl: string
    try {
      baseUrl = assertLoopbackHttpUrl(baseUrlRaw, 'API base URL').toString().replace(/\/$/, '')
    } catch (error) {
      const message = errorMessage(error)
      return {
        ok: false,
        message,
        embedding: { ok: false, endpoint: baseUrlRaw, message }
      }
    }

    let embeddingEndpoint = baseUrl
    let endpointError: string | null = null
    if (embeddingBaseRaw) {
      try {
        embeddingEndpoint = assertLoopbackHttpUrl(embeddingBaseRaw, 'Embedding API base URL')
          .toString()
          .replace(/\/$/, '')
      } catch (error) {
        endpointError = errorMessage(error)
      }
    }

    const usesSeparateEmbeddingEndpoint = Boolean(embeddingBaseRaw) && embeddingEndpoint !== baseUrl
    const effectiveEmbeddingKey = usesSeparateEmbeddingEndpoint ? embeddingApiKey : apiKey

    // Both halves are independent; run them concurrently so a slow chat check
    // cannot stack on top of the embedding probe beyond the IPC timeout.
    const chatPromise = (async (): Promise<{
      ok: boolean
      status?: number
      models: string[]
      message: string
    }> => {
      try {
        const headers: Record<string, string> = { Accept: 'application/json' }
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`

        const response = await fetch(`${baseUrl}/models`, {
          method: 'GET',
          headers,
          redirect: 'error',
          signal: AbortSignal.timeout(EMBEDDING_PROBE_TIMEOUT_MS)
        })
        if (!response.ok) {
          return {
            ok: false,
            status: response.status,
            models: [],
            message: `HTTP ${response.status}: ${response.statusText}`
          }
        }
        const raw = await readResponseTextCapped(response, EMBEDDING_BODY_MAX_BYTES)
        const models = modelIdsFrom(JSON.parse(raw) as ModelPayload)
        if (models.length === 0) {
          return {
            ok: false,
            status: response.status,
            models,
            message:
              'Connected, but the server advertises no model. Load a model in the external server and retry.'
          }
        }
        return {
          ok: true,
          status: response.status,
          models,
          message: `Connected. ${models.length} model(s) available.`
        }
      } catch (error) {
        return { ok: false, models: [], message: errorMessage(error) }
      }
    })()

    const embeddingPromise = endpointError
      ? Promise.resolve({
          ok: false,
          endpoint: embeddingBaseRaw || baseUrl,
          message: endpointError
        })
      : this.readinessForDraft(embeddingEndpoint, effectiveEmbeddingKey)

    const [chatResult, embedding] = await Promise.all([chatPromise, embeddingPromise])

    let message: string
    if (!chatResult.ok) {
      message = chatResult.message
    } else if (!embedding.ok) {
      message = embedding.message
    } else {
      message = chatResult.message
    }

    return {
      ok: chatResult.ok && embedding.ok,
      message,
      ...(chatResult.status !== undefined && { status: chatResult.status }),
      models: chatResult.models,
      chat: { ok: chatResult.ok, message: chatResult.message },
      embedding
    }
  }
}

export { ApiClient }
