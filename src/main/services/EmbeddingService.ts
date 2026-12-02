/**
 * EmbeddingService
 * Đóng gói logic tạo vector embedding, hỗ trợ xử lý theo lô và thử lại khi lỗi
 */

import { createHash } from 'crypto'
import { ApiClient } from '../ai/apiClient'
import type { EmbeddingResult, EmbeddingConfig } from '../ai/types'
import Logger from '../../shared/utils/logger'

/**
 * Texts longer than this are split before hitting the embedding server. The
 * local API embedding batch must hold a whole input; splitting here avoids
 * a failed round-trip for documents, enrichment summaries, etc.
 */
const MAX_EMBED_TEXT_CHARS = 1200

/**
 * Cấu hình dịch vụ Embedding
 */
export interface EmbeddingServiceConfig {
  batchSize?: number // Kích thước mỗi lô, mặc định 20
  maxRetries?: number // Số lần thử lại tối đa, mặc định 3
  retryDelay?: number // Độ trễ giữa các lần thử (ms), mặc định 1000
  rateLimit?: number // Khoảng chờ giữa các request (ms), mặc định 100
  cacheEnabled?: boolean // Bật/tắt cache embedding (mặc định true)
  cacheMaxEntries?: number // Số entry tối đa của LRU cache, mặc định 4096
}

/**
 * Dịch vụ Embedding
 * Đóng gói logic tạo vector embedding, hỗ trợ xử lý theo lô, retry và kiểm soát tốc độ
 */
export class EmbeddingService {
  private apiClient: ApiClient
  private config: Required<EmbeddingServiceConfig>
  private cache = new Map<string, EmbeddingResult>()
  private cacheHits = 0
  private cacheMisses = 0
  private probedDimensions: number | null = null

  constructor(apiClient: ApiClient, config?: EmbeddingServiceConfig) {
    this.apiClient = apiClient
    this.config = {
      batchSize: config?.batchSize ?? 20,
      maxRetries: config?.maxRetries ?? 3,
      retryDelay: config?.retryDelay ?? 1000,
      rateLimit: config?.rateLimit ?? 100,
      cacheEnabled: config?.cacheEnabled ?? true,
      cacheMaxEntries: config?.cacheMaxEntries ?? 4096
    }
  }

  /**
   * Fail early with an actionable message when the embedding API is missing.
   */
  async assertReady(): Promise<void> {
    const provider = await this.apiClient.getEmbeddingProvider()
    if (!provider) {
      // The readiness probe knows whether the endpoint is unreachable, chat-only,
      // dimension-incompatible, or unconfigured; surface its exact guidance.
      const readiness = await this.apiClient.getEmbeddingReadiness()
      throw new Error(readiness.message)
    }
  }

  /**
   * Xóa toàn bộ cache embedding (gọi khi đổi model hoặc muốn ép tính lại)
   */
  clearCache(): void {
    const size = this.cache.size
    this.cache.clear()
    this.probedDimensions = null
    Logger.info('EmbeddingService', `Embedding cache cleared (${size} entries)`)
  }

  /**
   * Số chiều vector thực tế của model embedding đang cấu hình.
   * Kết quả được cache cho tới khi cache bị xoá (đổi model).
   */
  async probeDimensions(): Promise<number> {
    if (this.probedDimensions !== null) return this.probedDimensions
    // Readiness already POSTs a tiny embedding and validates the vector size, so
    // reusing it avoids a second 10–120 s round-trip from the UI gate.
    const readiness = await this.apiClient.getEmbeddingReadiness()
    if (!readiness.ok || !readiness.dimensions) {
      throw new Error(readiness.message)
    }
    this.probedDimensions = readiness.dimensions
    return readiness.dimensions
  }

  getCacheStats(): { entries: number; hits: number; misses: number } {
    return { entries: this.cache.size, hits: this.cacheHits, misses: this.cacheMisses }
  }

  private normalizeText(text: string): string {
    return text.trim().replace(/\s+/g, ' ')
  }

  private buildCacheKey(scope: string, model: string, dims: string, text: string): string {
    const hash = createHash('md5').update(this.normalizeText(text)).digest('hex')
    return `${scope}|${model}|${dims}|${hash}`
  }

  private cacheGet(key: string): EmbeddingResult | undefined {
    if (!this.config.cacheEnabled) return undefined
    const entry = this.cache.get(key)
    if (!entry) return undefined

    // LRU: đẩy entry vừa truy cập xuống cuối
    this.cache.delete(key)
    this.cache.set(key, entry)
    this.cacheHits++
    return entry
  }

  private cacheSet(key: string, result: EmbeddingResult): void {
    if (!this.config.cacheEnabled) return
    if (this.cache.size >= this.config.cacheMaxEntries) {
      const oldestKey = this.cache.keys().next().value
      if (oldestKey !== undefined) this.cache.delete(oldestKey)
    }
    this.cache.set(key, result)
  }

  private copyResult(result: EmbeddingResult): EmbeddingResult {
    return { ...result, embedding: new Float32Array(result.embedding) }
  }

  /**
   * Tạo embedding cho một đoạn văn bản
   */
  async embed(text: string, config?: EmbeddingConfig): Promise<EmbeddingResult> {
    const provider = await this.apiClient.getEmbeddingProvider()

    if (!provider) {
      const readiness = await this.apiClient.getEmbeddingReadiness()
      throw new Error(readiness.message)
    }

    const model = provider.getDefaultEmbeddingModel()
    const dims = String(config?.dimensions ?? '*')
    const scope = provider.getSignature?.() ?? (await this.getSignature()) ?? provider.name
    const cacheKey = this.buildCacheKey(scope, model, dims, text)
    const cached = this.cacheGet(cacheKey)
    if (cached) {
      Logger.debug('EmbeddingService', `Cache hit for query text (${text.length} chars)`)
      return this.copyResult(cached)
    }
    this.cacheMisses++

    const result = await this.withRetry(() => provider.createEmbedding(text, config))
    const scoped = { ...result, signature: scope }
    this.cacheSet(cacheKey, scoped)
    return this.copyResult(scoped)
  }

  /**
   * Tạo embedding theo lô
   * Tự động chia lô khi có nhiều văn bản
   */
  async embedBatch(
    texts: string[],
    config?: EmbeddingConfig,
    onProgress?: (completed: number, total: number) => void
  ): Promise<EmbeddingResult[]> {
    if (texts.length === 0) {
      return []
    }

    const provider = await this.apiClient.getEmbeddingProvider()

    if (!provider) {
      const readiness = await this.apiClient.getEmbeddingReadiness()
      throw new Error(readiness.message)
    }

    // 1. Kiểm tra cache cho từng text
    const model = provider.getDefaultEmbeddingModel()
    const dims = String(config?.dimensions ?? '*')
    const scope = provider.getSignature?.() ?? (await this.getSignature()) ?? provider.name
    const results: (EmbeddingResult | undefined)[] = new Array(texts.length).fill(undefined)
    const missIndexes: number[] = []

    for (let i = 0; i < texts.length; i++) {
      const cacheKey = this.buildCacheKey(scope, model, dims, texts[i])
      const cached = this.cacheGet(cacheKey)
      if (cached) {
        results[i] = cached
      } else {
        this.cacheMisses++
        missIndexes.push(i)
      }
    }

    const totalMisses = missIndexes.length
    if (totalMisses === 0) {
      Logger.debug('EmbeddingService', `Batch cache: ${texts.length}/${texts.length} hits`)
      onProgress?.(texts.length, texts.length)
      return results.map((r) => this.copyResult(r!))
    }

    Logger.info(
      'EmbeddingService',
      `Batch cache: ${texts.length - totalMisses}/${texts.length} hits, embedding ${totalMisses} missing`
    )

    // 2. Chỉ embed những text chưa có trong cache
    const missTexts = missIndexes.map((i) => texts[i])
    const cachedCount = texts.length - totalMisses
    const missProgress = onProgress
      ? (completed: number) => {
          onProgress(cachedCount + completed, texts.length)
        }
      : undefined
    const missResults = await this.embedBatchUncached(provider, missTexts, config, missProgress)

    for (let i = 0; i < missIndexes.length; i++) {
      const originalIndex = missIndexes[i]
      const scoped = { ...missResults[i], signature: scope }
      results[originalIndex] = scoped
      this.cacheSet(this.buildCacheKey(scope, model, dims, texts[originalIndex]), scoped)
    }

    return results.map((r) => this.copyResult(r!))
  }

  /**
   * Embed lô text chưa có trong cache (giữ nguyên hành vi batch/retry cũ)
   */
  private async embedBatchUncached(
    provider: NonNullable<Awaited<ReturnType<ApiClient['getEmbeddingProvider']>>>,
    texts: string[],
    config?: EmbeddingConfig,
    onProgress?: (completed: number, total: number) => void
  ): Promise<EmbeddingResult[]> {
    const results: EmbeddingResult[] = []
    const batches = this.chunk(texts, this.config.batchSize)

    Logger.info('EmbeddingService', `Processing ${texts.length} texts in ${batches.length} batches`)

    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i]

      try {
        const batchResults = await this.embedBatchWithAdaptiveSplit(provider, batch, config)
        results.push(...batchResults)

        if (onProgress) {
          onProgress(results.length, texts.length)
        }

        Logger.debug('EmbeddingService', `Batch ${i + 1}/${batches.length} completed`)

        // Tránh bị giới hạn tần suất request
        if (i < batches.length - 1) {
          await this.sleep(this.config.rateLimit)
        }
      } catch (error) {
        Logger.error('EmbeddingService', `Batch ${i + 1} failed:`, error)
        throw error
      }
    }

    return results
  }

  /**
   * Lấy mô hình Embedding mặc định của provider hiện tại
   */
  async getDefaultModel(): Promise<string | undefined> {
    const provider = await this.apiClient.getEmbeddingProvider()
    return provider?.getDefaultEmbeddingModel()
  }

  /** Model + endpoint identity used for cache keys and stale-vector checks. */
  async getSignature(): Promise<string | null> {
    const provider = await this.apiClient.getEmbeddingProvider()
    return provider?.getSignature?.() ?? (await this.apiClient.getEmbeddingSignature?.()) ?? null
  }

  /**
   * Kiểm tra provider hiện tại có hỗ trợ Embedding hay không
   */
  async isAvailable(): Promise<boolean> {
    const provider = await this.apiClient.getEmbeddingProvider()
    return provider !== null
  }

  /**
   * Cập nhật cấu hình
   */
  updateConfig(config: Partial<EmbeddingServiceConfig>): void {
    this.config = { ...this.config, ...config }
  }

  /**
   * Chia mảng thành các lô nhỏ
   */
  private chunk<T>(array: T[], size: number): T[][] {
    const chunks: T[][] = []
    for (let i = 0; i < array.length; i += size) {
      chunks.push(array.slice(i, i + size))
    }
    return chunks
  }

  /**
   * Tách thích ứng cho embedding server cục bộ.
   * Nếu lỗi do một input vượt giới hạn token, sẽ đệ quy tách nhỏ và tạo embedding,
   * sau đó gộp vector bằng trung bình đơn giản.
   */
  private async embedBatchWithAdaptiveSplit(
    provider: NonNullable<Awaited<ReturnType<ApiClient['getEmbeddingProvider']>>>,
    texts: string[],
    config?: EmbeddingConfig
  ): Promise<EmbeddingResult[]> {
    try {
      return await this.withRetry(() => provider.createEmbeddings(texts, config))
    } catch (error) {
      if (!this.isInputTooLargeError(error)) {
        throw error
      }

      Logger.warn(
        'EmbeddingService',
        'Embedding batch contains oversized input. Falling back to per-text adaptive embedding.'
      )

      const fallbackResults: EmbeddingResult[] = []
      for (const text of texts) {
        fallbackResults.push(await this.embedSingleWithAdaptiveSplit(provider, text, config))
      }
      return fallbackResults
    }
  }

  private async embedSingleWithAdaptiveSplit(
    provider: NonNullable<Awaited<ReturnType<ApiClient['getEmbeddingProvider']>>>,
    text: string,
    config?: EmbeddingConfig,
    depth = 0
  ): Promise<EmbeddingResult> {
    const maxDepth = 6

    // Split proactively: a failed request costs a round-trip even with retries
    // disabled, and long document-level texts are common.
    if (text.length > MAX_EMBED_TEXT_CHARS && depth < maxDepth) {
      const proactive = this.splitTextForEmbedding(text)
      if (proactive) return this.poolEmbeddings(provider, proactive, config, depth)
    }

    try {
      return await this.withRetry(() => provider.createEmbedding(text, config))
    } catch (error) {
      if (!this.isInputTooLargeError(error) || text.length < 40 || depth >= maxDepth) {
        throw error
      }

      const split = this.splitTextForEmbedding(text)
      if (!split) throw error
      return this.poolEmbeddings(provider, split, config, depth)
    }
  }

  /** Split a text near the middle, preferring paragraph/sentence boundaries. */
  private splitTextForEmbedding(text: string): [string, string] | null {
    const middle = Math.floor(text.length / 2)
    const separators = ['\n\n', '\n', '. ', ' ']

    for (const separator of separators) {
      const before = text.lastIndexOf(separator, middle)
      const after = text.indexOf(separator, middle)
      const index = before >= 0 && (after < 0 || middle - before <= after - middle) ? before : after
      if (index > 40 && index < text.length - 40) {
        const left = text.slice(0, index).trim()
        const right = text.slice(index + separator.length).trim()
        if (left && right) return [left, right]
      }
    }

    const left = text.slice(0, middle).trim()
    const right = text.slice(middle).trim()
    return left && right ? [left, right] : null
  }

  private async poolEmbeddings(
    provider: NonNullable<Awaited<ReturnType<ApiClient['getEmbeddingProvider']>>>,
    parts: [string, string],
    config: EmbeddingConfig | undefined,
    depth: number
  ): Promise<EmbeddingResult> {
    const [leftEmbedding, rightEmbedding] = await Promise.all([
      this.embedSingleWithAdaptiveSplit(provider, parts[0], config, depth + 1),
      this.embedSingleWithAdaptiveSplit(provider, parts[1], config, depth + 1)
    ])

    if (leftEmbedding.embedding.length !== rightEmbedding.embedding.length) {
      throw new Error('Embedding model returned inconsistent vector dimensions for split text')
    }

    // This remains an approximation: an average vector is not identical to the
    // embedding of the concatenated text. Weight by text length and normalize
    // so cosine similarity is less distorted than a plain 50/50 mean.
    const pooled = new Float32Array(leftEmbedding.embedding.length)
    const leftWeight = parts[0].length
    const rightWeight = parts[1].length
    const totalWeight = Math.max(1, leftWeight + rightWeight)
    let norm = 0
    for (let i = 0; i < pooled.length; i++) {
      pooled[i] =
        (leftEmbedding.embedding[i] * leftWeight + rightEmbedding.embedding[i] * rightWeight) /
        totalWeight
      norm += pooled[i] * pooled[i]
    }
    norm = Math.sqrt(norm)
    if (norm > 0) {
      for (let i = 0; i < pooled.length; i++) pooled[i] /= norm
    }

    return {
      embedding: pooled,
      model: leftEmbedding.model,
      dimensions: pooled.length,
      tokensUsed: (leftEmbedding.tokensUsed || 0) + (rightEmbedding.tokensUsed || 0)
    }
  }

  private isInputTooLargeError(error: unknown): boolean {
    const messages = this.extractErrorMessages(error)
    return messages.some(
      (message) =>
        /input\s*\(\d+\s*tokens\)\s*is too large to process/i.test(message) ||
        /increase the physical batch size/i.test(message)
    )
  }

  /**
   * A server started without `--embeddings` returns a deterministic rejection;
   * retrying the same request only triples the latency before the same error.
   */
  private isEndpointUnsupportedError(error: unknown): boolean {
    const messages = this.extractErrorMessages(error)
    return messages.some((message) =>
      /does not support embeddings|not_supported_error|start it with\s+`?--embeddings|HTTP\s*501|status(?:Code)?\s*[:=]\s*501/i.test(
        message
      )
    )
  }

  private extractErrorMessages(error: unknown, visited = new WeakSet<object>()): string[] {
    if (error === null || error === undefined) return []

    if (typeof error === 'string') return [error]
    if (typeof error === 'number' || typeof error === 'boolean') return [String(error)]

    if (error instanceof Error) {
      const messages: string[] = [error.message]
      const maybeObject = error as unknown as Record<string, unknown>
      messages.push(...this.extractErrorMessages(maybeObject.cause, visited))
      messages.push(...this.extractErrorMessages(maybeObject.errors, visited))
      messages.push(...this.extractErrorMessages(maybeObject.lastError, visited))
      return messages
    }

    if (typeof error === 'object') {
      const obj = error as Record<string, unknown>
      if (visited.has(obj)) return []
      visited.add(obj)

      const messages: string[] = []
      if (typeof obj.message === 'string') messages.push(obj.message)
      if (typeof obj.responseBody === 'string') messages.push(obj.responseBody)
      if (typeof obj.stack === 'string') messages.push(obj.stack)

      messages.push(...this.extractErrorMessages(obj.cause, visited))
      messages.push(...this.extractErrorMessages(obj.errors, visited))
      messages.push(...this.extractErrorMessages(obj.lastError, visited))

      if (Array.isArray(obj.data)) {
        for (const item of obj.data) {
          messages.push(...this.extractErrorMessages(item, visited))
        }
      } else if (obj.data && typeof obj.data === 'object') {
        messages.push(...this.extractErrorMessages(obj.data, visited))
      }

      return messages
    }

    return [String(error)]
  }

  /**
   * Thực thi có retry
   */
  private async withRetry<T>(fn: () => Promise<T>): Promise<T> {
    let lastError: Error | null = null

    for (let attempt = 1; attempt <= this.config.maxRetries; attempt++) {
      try {
        return await fn()
      } catch (error) {
        lastError = error as Error
        Logger.warn('EmbeddingService', `Attempt ${attempt} failed:`, error)

        // Deterministic errors will not recover with retries.
        if (this.isInputTooLargeError(error)) {
          throw lastError
        }
        if (this.isEndpointUnsupportedError(error)) {
          // A cached client can survive a server restart without --embeddings.
          // Re-read readiness so the user sees the actionable message, not the
          // raw upstream rejection.
          const readiness = await this.apiClient.getEmbeddingReadiness()
          throw readiness.ok ? lastError : new Error(readiness.message)
        }

        if (attempt < this.config.maxRetries) {
          // Backoff theo cấp số nhân
          const delay = this.config.retryDelay * Math.pow(2, attempt - 1)
          await this.sleep(delay)
        }
      }
    }

    throw lastError
  }

  /**
   * Tạm dừng
   */
  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms))
  }
}
