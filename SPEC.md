# SPEC — MiChat embedding readiness: detect a chat-only endpoint and guide the user

## Problem

On a machine running the recommended two-server setup — a chat `llama-server` on
`:8080` (no `--embeddings`) and an embedding `llama-server` on `:8081` (`bge-m3`,
1024 dims) — MiChat embeds with the chat endpoint and fails.

Observed on the reporter's machine (2026-11-29):

- `POST http://127.0.0.1:8080/v1/embeddings` → `501` "This server does not
  support embeddings. Start it with `--embeddings`".
- `POST http://127.0.0.1:8081/v1/embeddings` → `200`, 1024 dimensions.
- Saved `michat-config.json`: `baseUrl = http://127.0.0.1:8080/v1`,
  `embeddingBaseUrl` absent.

Root causes in the app:

1. `ApiClient.fetchModel(..., 'embedding')` falls back to the **only** advertised
   model id when a server advertises exactly one model, even if that id is a chat
   model. `createClient` then constructs a provider with hard-coded
   `capabilities.embedding = true`, so `hasEmbeddingCapability()` is true for a
   server that cannot embed.
2. `ApiClient.testConnection()` only calls `GET /models` on the chat base URL and
   ignores `embeddingBaseUrl`. The Settings card therefore reports "Connection
   successful" for a configuration whose embeddings are broken.
3. Nothing probes the actual `/v1/embeddings` capability, so the first failure is
   a raw upstream `501` surfaced only when importing a document or retrieving
   context, after three retry attempts.
4. The source panel gates "Add source" on `Boolean(config.baseUrl)` instead of a
   working embedding model, so the UI invites an action that cannot succeed.

## Solution

### 1. A real embedding readiness probe (main process)

Add to `ApiClient` a cached readiness check for the **effective embedding
endpoint** (the separate `embeddingBaseUrl` when set, otherwise `baseUrl`):

1. Discover the embedding model at that endpoint (`GET /models`, existing rules).
2. `POST {endpoint}/embeddings` with `{ model, input: "michat embedding probe" }`
   (`redirect: 'error'`, 10 s timeout, bearer key when configured).
3. Validate `data[0].embedding` is a numeric array.
4. Require exactly `REQUIRED_EMBEDDING_DIMENSIONS` (1024). A different size fails
   with an explicit message naming the model and the actual dimension.

Readiness result shape (internal + IPC-safe): `{ ok, endpoint, model?, dimensions?,
message }`. Cache successes for 60 s and failures for 15 s, keyed by endpoint +
API key + model; `clearCache()` drops it. `getEmbeddingProvider()` returns `null`
when readiness fails, and `EmbeddingService.assertReady()` throws the readiness
`message` instead of the generic "not configured" sentence.

`createClient` keeps `capabilities: { chat: true, embedding: true }`; readiness is
the **sole** gate for embedding capability. Do not change descriptor capability
semantics (chat-path tests and `hasEmbeddingCapability()` depend on them).

Message templates (English in the main process; the UI renders the message as-is
under a localized label). `${endpoint}` is the actual effective endpoint — never a
hard-coded `:8080`:

| Case                                    | Message (exact)                                                                                                                                                                                                                                   |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Discovery found no embedding model      | `No embedding model is advertised at ${endpoint}. Load an embedding model (for example bge-m3) or set "Embedding API base URL" in Settings > API to a server that advertises one.`                                                                |
| Server rejects `/embeddings` (501 etc.) | `The API at ${endpoint} cannot create embeddings (start llama-server with --embeddings). Run a separate embedding server (for example bge-m3 on http://127.0.0.1:8081/v1) and set "Embedding API base URL" in Settings > API.`                    |
| Wrong vector size                       | `Embedding model "${model}" at ${endpoint} returns ${dimensions}-dimensional vectors, but MiChat requires 1024. Load a 1024-dimension embedding model (for example bge-m3).`                                                                       |
| Network/timeout                         | `Embedding API at ${endpoint} is unreachable: ${detail}. Check that the embedding server is running and the URL is correct.`                                                                                                                      |
| Empty response vector                   | `The API at ${endpoint} returned no embedding vector for model "${model}". Check that an embedding model is loaded.`                                                                                                                              |

`${detail}` is the sanitized upstream error: control characters and newlines
collapsed to spaces, trimmed, truncated to 240 UTF-16 code units with `…`. Log
lines continue to use the existing 200-char `logSafe`. The loopback guard error
(`Embedding API base URL must point to localhost or 127.0.0.1`) is unchanged.

### 2. Test Connection verifies chat **and** embeddings

Thread the unsaved draft through every layer:

- `ApiSettings.handleTest` sends `{ baseUrl, embeddingBaseUrl, apiKey, clearApiKey,
  embeddingApiKey, clearEmbeddingApiKey }`.
- `apiHandlers.testConnection` forwards `embeddingBaseUrl` and the embedding key
  to `apiClient.testConnection`.
- `ApiClient.testConnection(draft)` draft type gains `embeddingBaseUrl?: string`,
  `embeddingApiKey?: string`, and `clearEmbeddingApiKey?: boolean`.
- If `draft.apiKey` is absent but a stored key exists, the stored chat key is used
  for the chat check. A distinct embedding origin uses `embeddingApiKey` when
  configured and never inherits the chat key; `clearApiKey` /
  `clearEmbeddingApiKey` remove their respective keys.

The chat check stays `GET /models` on `draft.baseUrl`. The embedding check runs the
same readiness probe against `draft.embeddingBaseUrl?.trim() || draft.baseUrl`
(loopback guard applied). A loopback violation is **not thrown**: it becomes
`embedding.ok: false` with the guard message, while chat still reports normally.

`ApiTestResult` gains:

```ts
embedding?: {
  ok: boolean
  endpoint: string
  model?: string
  dimensions?: number
  message: string
}
```

`ApiTestResult.ok` is the overall result: chat **and** embedding must both pass.
`ApiTestResult.message` is the chat message on chat failure, otherwise the
embedding message on embedding failure, otherwise the existing success sentence.
`status` and `models` keep their chat values whenever the chat check ran.

### 3. Settings shows both halves

`ApiSettings` renders, after a test (namespace `settings`):

- a chat row: `connectionChat` label + chat message;
- an embedding row: label `connectionEmbedding`; on success
  `connectionEmbeddingReady` with `{ model, dimensions, endpoint }`; on failure the
  localized label `connectionEmbeddingFailed` **followed by** `embedding.message`
  (the actionable English sentence, rendered verbatim).

The success header (`connectionSuccessful`) appears only when `result.ok` is true.
The existing red/green card styling is kept. New i18n keys exist in both `en-US`
and `vi-VN`:

| Key                         | en-US                                                | vi-VN                                            |
| --------------------------- | ---------------------------------------------------- | ------------------------------------------------ |
| `connectionChat`            | Chat                                                 | Trò chuyện                                       |
| `connectionEmbedding`       | Embeddings                                           | Embedding                                        |
| `connectionEmbeddingReady`  | {{model}} · {{dimensions}} dimensions · {{endpoint}} | {{model}} · {{dimensions}} chiều · {{endpoint}}  |
| `connectionEmbeddingFailed` | Embeddings are not available.                        | Embedding chưa sẵn sàng.                         |

### 4. Source panel gates on real readiness

`SourcePanel` replaces `Boolean(config.baseUrl)` with
`window.api.knowledge.probeEmbeddingDimensions()`: `success === true` enables
"Add source"; a failure disables it and the title explains that the embedding API
must be configured. Re-probe on `api:config-changed`.

To keep the gate fast, `EmbeddingService.probeDimensions()` uses the cached
readiness result: if readiness is `ok` return its `dimensions`; otherwise throw
its `message`. It no longer issues its own 120-second, 3-retry embed. The memoized
`probedDimensions` is still cleared on save through `clearEmbeddingCache()`
(`main/index.ts` already wires `onApiConfigSaved`); do not remove that hook.

Update `noEmbeddingModelConfigured` / `noEmbeddingModelConfiguredDesc` (namespace
`ui`) to point at the embedding URL:

| Key                            | en-US                                                                                                              | vi-VN                                                                                                     |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `noEmbeddingModelConfigured`   | Embedding API is not ready                                                                                         | API embedding chưa sẵn sàng                                                                               |
| `noEmbeddingModelConfiguredDesc` | Set the Embedding API base URL in Settings > API (for example http://127.0.0.1:8081/v1) and load an embedding model. | Đặt địa chỉ API embedding trong Cài đặt > API (ví dụ http://127.0.0.1:8081/v1) và nạp model embedding. |

### 5. Fast-fail on deterministic embedding rejections

`EmbeddingService.withRetry` does not retry deterministic rejections only:
HTTP 501, `not_supported_error`, or "does not support embeddings". Network errors
(`ECONNREFUSED`, `ETIMEDOUT`, `EAI_AGAIN`) and 5xx keep the existing 3-attempt
retry. Readiness should prevent most deterministic rejections, but a server
restarting between probe and request must not cost three round-trips.

Accepted restart behavior: while the 15 s failure cache is warm, an in-flight
import aborts with the readiness message instead of riding out the restart; the
user retries after the server is back. AC-04 runs against continuously healthy
servers, so it is not raced by this behavior.

### 6. Fix the reporter's installed configuration

After the code gate, add
`"embeddingBaseUrl": "http://127.0.0.1:8081/v1"` to
`%APPDATA%\michat\michat-config.json` (keeping a `.bak` copy, validating the JSON
parses) so the installed 2.2.4 build also works with the already-running
chat/embedding servers. MiChat must be closed while the file is edited, otherwise
the running electron-store can overwrite it on save/quit. The user restarts MiChat
to load the edited store.

## User stories

- **US-1** As a user with a chat-only endpoint and no embedding URL, pressing
  **Test Connection** tells me chat is fine but embeddings are not, and names the
  exact setting and example URL to fix.
- **US-2** As a user with a separate embedding server, pressing **Test Connection**
  confirms both halves and shows the embedding model and 1024 dimensions.
- **US-3** As a user, I cannot start adding sources until the embedding endpoint
  actually returns 1024-dimension vectors; the button explains why it is disabled.
- **US-4** As a user importing a document after the fix, indexing completes and
  vectors are stored, with no raw `501` retry loop.
- **US-5** As the reporter, my installed app uses `:8081` for embeddings after a
  restart, without me editing JSON.

## Implementation decisions

| Area            | Decision                                                                 |
| --------------- | ------------------------------------------------------------------------ |
| Probe transport | Plain `fetch` POST to `/embeddings` (not the AI SDK) for precise status. |
| Cache           | 60 s success / 15 s failure, keyed by endpoint + key + model.            |
| Capability      | `getEmbeddingProvider()` returns `null` when the probe fails.            |
| Test result     | `ApiTestResult.ok` = chat AND embedding; `embedding` sub-result added.   |
| Draft           | `embeddingBaseUrl` threaded through UI → IPC → `testConnection`.          |
| UI              | Two status rows; no native dialogs; message is the actionable string.    |
| Gate            | Source panel probes dimensions; probe uses cached readiness.             |
| Retry           | Deterministic unsupported errors are not retried; network/5xx are.       |
| Scope           | No new IPC channel; only `ApiTestResult` and its draft input grow.        |
| Version         | 2.2.5 patch release (see `CHANGELOG.md` and `README.md`).                 |

## Testing seams

- `ApiClient` unit tests with a stubbed `fetch`: update the shared stub so
  `POST /embeddings` returns a 1024-dim payload by default (otherwise every
  existing `getEmbeddingProvider()`/`testConnection()` assertion fails). Add
  chat-only (501 → provider `null`, message substrings `cannot create embeddings`,
  `--embeddings`, `Embedding API base URL`), separate endpoint success, 768-dim
  failure (`returns 768-dimensional vectors`, `requires 1024`), multi-model
  gateway with no embedding-like id (`No embedding model is advertised`),
  unreachable endpoint (`is unreachable`), non-loopback draft
  (`embedding.ok: false`, promise resolves), and `testConnection` overall `ok`
  plus both sub-results.
- `EmbeddingService` unit tests: `assertReady` surfaces the readiness message;
  `probeDimensions` returns readiness dimensions without a second embed; a
  deterministic 501 is attempted once, a network error still retries.
- `tests/e2e/app.spec.ts` fake API answers `POST /embeddings` (1024 dims) so the
  existing test/save flow stays green; add a chat-only fake variant.
- Real servers `127.0.0.1:8080` (chat) and `127.0.0.1:8081` (bge-m3) are used for
  the end-to-end acceptance screenshots.

## Out of scope

- Auto-scanning loopback ports for an embedding server.
- Changing the 1024-dimension vector schema or adding dimension migration.
- Changing chat/RAG retrieval behavior when embeddings are healthy.
- Supporting non-loopback OpenAI endpoints.
