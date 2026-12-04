/** Renderer-safe request for probing an OpenAI-compatible TTS endpoint. */
export interface TtsTestInput {
  baseUrl?: string
  voice?: string
  speed?: number
}

/** Result of synthesizing a short probe through the TTS endpoint. */
export interface TtsTestResult {
  ok: boolean
  /** Actionable, sanitized explanation (English, rendered under a localized label). */
  message: string
  contentType?: string
  bytes?: number
  /** Voice ids/names advertised by the server, when it exposes them. */
  voices?: string[]
}

/** Binary speech returned by the main process to the renderer. */
export interface TtsSynthesizeResult {
  success: boolean
  audio?: Uint8Array
  contentType?: string
  error?: string
}

/** TTS preferences persisted with the rest of the app settings. */
export interface TtsSettings {
  /** Read new assistant answers aloud automatically. */
  autoRead: boolean
  /** Loopback OpenAI-compatible TTS endpoint, normally ending in /v1. */
  baseUrl: string
  /** Server-provided voice id. Empty means "server default". */
  voice: string
  /** Playback speed multiplier accepted by the server (0.5 - 2.0). */
  speed: number
}
