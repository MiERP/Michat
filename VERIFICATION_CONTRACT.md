# VERIFICATION CONTRACT — MiChat local text-to-speech

Every UI criterion is verified by the independent `desktop-verifier` with
Playwright Electron CDP against the app built from this tree. No OS mouse,
keyboard, or screen capture is used. Each scenario gets a fresh temp
`--user-data-dir` and `MICHAT_E2E_OFFSCREEN=1` unless an AC says it reuses the
previous profile.

**Run directory:** `.opencode/evidence/<run-id>/`

## Test service

A loopback OpenAI-compatible TTS stub is available at
`http://127.0.0.1:8082/v1` (`.scratch/tts-stub.cjs`):

- `POST /v1/audio/speech` returns a valid WAV (`audio/wav`).
- `GET /v1/audio/voices` returns four preset voices.
- `GET /health` returns `{"status":"ok"}`; `GET /v1/models` returns one model.

MiChat must never call any host other than the loopback endpoint.

## Global checks

| Check      | Command                          | Pass condition |
| ---------- | -------------------------------- | -------------- |
| Unit tests | `npm test`                       | exit 0         |
| Lint       | `npm run lint`                   | exit 0, 0 warnings |
| Typecheck  | `npm run typecheck`              | exit 0         |
| Build      | `npm run build`                  | exit 0         |
| Encoding   | `npm run check:encoding`         | exit 0         |

---

## AC-01 — TTS settings section and defaults

**Given:** Fresh temp profile, TTS stub running.

**User action:** Open Settings and select **Đọc câu trả lời**.

**Expected UI & deterministic reaction:** The section shows a speaker icon,
the auto-read switch (off by default), and a TTS base URL input whose value is
`http://127.0.0.1:8082/v1`. Voice and speed controls are not shown before a
successful test or a saved voice. No renderer error.

**Screenshot:** `ac-01-tts-settings-default.png`.

---

## AC-02 — Test voice reveals voice list and speed

**Given:** AC-01 profile, stub running.

**User action:** Click **Kiểm tra giọng đọc**.

**Expected UI & deterministic reaction:** Success card contains
`Đã tạo` and `byte âm thanh`; the voice select lists the server default plus
four stub voices; the speed slider is visible and editable (0.5–2.0). No
console/page error. Calling the same test from the page resolves with
`ok: true`, `voices.length === 4`, and an audio content type.

**Screenshot:** `ac-02-tts-test-voices.png`.

---

## AC-03 — Composer toggle, settings persistence, onboarding preserved

**Given:** AC-02 profile with a saved TTS config.

**User action:** Open a notebook. Click the speaker toggle next to the chat
composer. Reopen Settings → **Đọc câu trả lời**; change speed to `1.35`, Save,
close and reopen Settings.

**Expected UI & deterministic reaction:** The composer toggle changes
`aria-pressed` from `false` to `true` (icon changes to the unmuted speaker) and
`ttsAutoRead` is persisted. On the first reopen the Settings switch is already
ON (no stale snapshot). After Save and reopen the switch is ON and speed reads
`1.35`. `hasCompletedOnboarding` stays `true`; closing Settings keeps the app on
the notebook view and a restart does not return to onboarding.

**Screenshots:** `ac-03-settings-auto-read-on.png`,
`ac-03-reopen-speed-persisted.png`, `onboarding-not-reset-after-save.png`.

---

## AC-04 — Per-message read/stop and mute stops audio

**Given:** A profile containing one persisted assistant answer (seeding the
SQLite DB is allowed) and the TTS stub running.

**User action:** Hover the assistant answer and click **Đọc to câu trả lời**;
click again. Then enable the composer toggle, start playback, and click the
composer toggle to mute.

**Expected UI & deterministic reaction:** The message button switches to
**Dừng đọc** while audio plays and back to **Đọc to câu trả lời** after it ends
or stops. Playback uses a blob WAV from the stub (no external request). Muting
from the composer immediately stops playback and sets the toggle to
`aria-pressed=false`. No console/page error.

**Screenshot:** `ac-04-speak-stop-state.png`.

---

## AC-05 — Runtime hygiene and suites

**Given:** The final tree, stub running.

**User action:** Run the global checks; launch the app offscreen and exercise
AC-01..AC-04.

**Expected result:** All global commands exit 0. The renderer produces zero
`console.error`, zero `pageerror`, zero CSP violations and no unhandled
rejection during the run. The main process does not log transcript text. The
TTS `POST` targets only `http://127.0.0.1:8082/v1/audio/speech`.

**Screenshot:** `ac-05-runtime-clean.png`.

---

## Human approval gate

The verifier writes `.opencode/evidence/<run-id>/report.md` containing every AC
ID, a non-empty `## Interactive Action Log` recording each click and observed
reaction, the screenshot list, and command results. `product_verify_pass` is
called only after every AC passes. No commit, tag, push, or release happens
without explicit user approval.
