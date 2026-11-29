# VERIFICATION CONTRACT — MiChat embedding readiness

Every UI criterion is verified by the independent `desktop-verifier` using
Playwright Electron CDP against the app built from this tree. No OS mouse,
keyboard, or screen capture is used. Each scenario gets a fresh temp
`--user-data-dir` and `MICHAT_E2E_OFFSCREEN=1` **unless the AC explicitly says it
reuses the previous scenario's profile**.

Real services present on the verification machine:

- `http://127.0.0.1:8080/v1` — chat `llama-server` (no `--embeddings`, alias
  `qwen3.5-4b`): `/v1/embeddings` returns HTTP 501.
- `http://127.0.0.1:8081/v1` — `bge-m3` embedding `llama-server` (alias
  `qwen3-embedding-0.6b`): `/v1/embeddings` returns 1024 dimensions.

**Run directory:** `.opencode/evidence/<run-id>/`

## Global checks

| Check      | Command                                     | Pass condition                   |
| ---------- | ------------------------------------------- | -------------------------------- |
| Unit tests | `pnpm test`                                 | exit 0, no skipped target specs  |
| Lint       | `pnpm lint`                                 | exit 0, zero warnings            |
| Typecheck  | `pnpm typecheck`                            | exit 0                           |
| Build      | `pnpm build`                                | exit 0                           |
| E2E        | `pnpm test:e2e` (or documented equivalent)  | exit 0, no console errors        |

---

## AC-01 — Chat-only endpoint fails the embedding half with actionable guidance

**Given:** Fresh temp profile. Settings → API chat base URL is
`http://127.0.0.1:8080/v1`, embedding URL **blank**. `:8080` runs without
`--embeddings`.

**User action:** Open Settings → API, click **Test Connection** (nothing saved).

**Expected UI & deterministic reaction:** Failure card. Chat row shows the chat
endpoint was reached. Embedding row shows the localized
`connectionEmbeddingFailed` label followed by a message containing all of:
`cannot create embeddings`, `--embeddings`, and `Embedding API base URL`.
`window.api.api.testConnection({ baseUrl: 'http://127.0.0.1:8080/v1',
embeddingBaseUrl: '' })` resolves with `ok: false`, `embedding.ok: false`,
`embedding.endpoint === 'http://127.0.0.1:8080/v1'`, and a non-empty
`embedding.message`; no HTML tags, newlines, `Headers:`, or `set-cookie` text in
the DOM. No renderer `console.error`/`pageerror`.

**Screenshot:** `ac-01-chat-only-embedding-fail.png` (captured after the test
result renders, before any Save).

**Isolated method:** Playwright Electron CDP; real `:8080`; offscreen.

---

## AC-02 — Separate embedding endpoint passes both halves

**Given:** Reuse the AC-01 profile. In Settings → API set embedding URL to
`http://127.0.0.1:8081/v1` (still unsaved).

**User action:** Click **Test Connection**, then **Save API settings**.

**Expected UI & deterministic reaction:** Immediately after Test, both rows are
healthy; embedding row shows `qwen3-embedding-0.6b`, `1024`, and
`http://127.0.0.1:8081/v1`; success header appears. The in-page call
`window.api.api.testConnection({ baseUrl: 'http://127.0.0.1:8080/v1',
embeddingBaseUrl: 'http://127.0.0.1:8081/v1' })` returns `ok: true`,
`embedding.ok: true`, `embedding.dimensions: 1024`,
`embedding.model === 'qwen3-embedding-0.6b'`. After Save,
`window.api.api.getConfig().embeddingBaseUrl === 'http://127.0.0.1:8081/v1'` and
the saved card still reads saved. No console errors.

**Screenshot:** `ac-02-both-endpoints-ok.png` (after Save).

**Isolated method:** Playwright Electron CDP; real `:8080` + `:8081`; offscreen.

---

## AC-03 — Adding a source is gated on real embedding readiness

**Given:** Fresh temp profile configured chat-only (`:8080`, embedding URL blank,
saved) and `:8080` cannot embed. A notebook is open.

**User action:** Open the source panel and inspect the **Add source** (`+`)
control. Then open Settings → API, set embedding URL to
`http://127.0.0.1:8081/v1`, Save, close Settings, and inspect the control again.

**Expected UI & deterministic reaction:** Before the fix the `+` button is
`disabled` and its `title` contains `Embedding API is not ready`. After Save the
config-change event triggers a re-probe and the `+` button is `enabled` with
title `Add source`. `window.api.knowledge.probeEmbeddingDimensions()` returns
`{ success: false, error: <message containing "cannot create embeddings"> }`
before, and `{ success: true, dimensions: 1024 }` after. The disabled path
completes within 15 s (readiness failure cache) and creates no document.

**Screenshots:** `ac-03-add-source-disabled.png`, `ac-03-add-source-enabled.png`.

**Isolated method:** Playwright Electron CDP; real servers; offscreen.

---

## AC-04 — Real document import embeds end-to-end

**Given:** Reuse the AC-03 profile after Save (chat `:8080`, embedding `:8081`,
both healthy). A notebook is open.

**User action:** Add a short text source through the source panel ("Add text",
paste a two-sentence Vietnamese text, confirm).

**Expected UI & deterministic reaction:** The document reaches a ready/complete
state with no error banner. The source-panel knowledge stats show
`documentCount === 1` and `embeddingCount > 0`. A read-only SQLite query against
the temp profile's `michat.db` (`<temp-user-data-dir>/michat.db`) confirms one
`documents` row with `status = 'ready'` (or the app's completed status) and at
least one `embeddings` row; the query and its output are recorded in
`report.md`. No `console.error`/`pageerror`.

**Screenshot:** `ac-04-import-embedded.png` (document list + stats visible).

**Isolated method:** Playwright Electron CDP; real `:8080` + `:8081`; offscreen;
read-only DB inspection.

---

## AC-05 — Shared gateway and multi-model guard still behave

**Given:** Two local fake OpenAI-compatible servers on random loopback ports:

- **Shared gateway:** advertises exactly one model id `text-embedding-bge-m3`
  (embedding-like), serves chat completions, and `POST /embeddings` returns a
  1024-element vector.
- **Multi-model gateway:** advertises `chat-a` and `chat-b` (no embedding-like
  id), serves chat, and returns HTTP 400 for `/embeddings`.

**User action:** For each server, start a fresh profile, set the chat base URL to
that server, leave embedding URL blank, click **Test Connection**.

**Expected UI & deterministic reaction:** Shared gateway: both rows healthy,
`ok: true`, `embedding.dimensions: 1024`. Multi-model gateway: chat row healthy,
embedding row failed with a message containing
`No embedding model is advertised` and `Embedding API base URL`; overall
`ok: false`; `/embeddings` was never called (the fixture records zero POSTs).
No console errors.

**Screenshots:** `ac-05-shared-gateway-ok.png`, `ac-05-no-embedding-model.png`.

**Isolated method:** Playwright Electron CDP; local fixture servers; offscreen.

---

## AC-06 — Runtime fast-fail, probe cost, and suite are green

**Given:** `pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm test:e2e` on the final
tree, plus a main-process integration test with a local server that returns 501
for `/embeddings`.

**User action:** Run the commands; run the main-process test; then launch the app
with both real endpoints saved and open Settings → API.

**Expected UI & deterministic reaction:** Every command exits 0. The 501 case
records **exactly one** `/embeddings` request (no retry loop) and its thrown
message contains `cannot create embeddings` and `Embedding API base URL`.
`EmbeddingService.assertReady()` throws the readiness message (not "not
configured"). `probeDimensions()` returns readiness dimensions without issuing a
second `/embeddings` request. Locale parity passes. The final screen shows both
rows healthy for `:8080` + `:8081`. No leftover app process for the temp
`--user-data-dir`.

**Screenshot:** `ac-06-settings-api-healthy.png` (Settings → API, both healthy).

**Isolated method:** suites + offscreen Playwright; process list filtered by temp
`--user-data-dir`.

---

## AC-07 — Reporter's installed configuration is repaired

**Given:** The installed MiChat profile at `%APPDATA%\michat`. The installed app may
still be running; `conf`/electron-store reads the JSON from disk on each access and
`saveConfig` merges the existing `api` object, so the edit must survive without a
restart and without being clobbered.

**User action:** Inspect the profile after the fix (no source rebuild).

**Expected result:** `michat-config.json` parses as JSON and contains
`"embeddingBaseUrl": "http://127.0.0.1:8081/v1"`; a `michat-config.json.bak` of
the prior file exists; the value is still present after a 5-second settle window
(proving a running app did not overwrite it); the effective embedding endpoint
`:8081` returns 1024 dimensions. The report records the before/after key diff, the
JSON round-trip parse, the settle-window re-read, and the probe output. No UI
screenshot is required because the installed 2.2.4 build is not rebuilt in this
task.

**Isolated method:** file read + loopback HTTP probe; no app relaunch required.

---

## Human approval gate

The independent verifier writes `.opencode/evidence/<run-id>/report.md` with all
AC IDs, a non-empty `## Interactive Action Log` recording every click and observed
reaction, the screenshot list, and command results. `product_verify_pass` is called
only after every AC passes. No commit, tag, push, or release happens without
explicit user approval.
