/**
 * Converts an assistant answer written in Markdown into plain text that a
 * text-to-speech model can read naturally.
 *
 * The transform is intentionally conservative: it removes markup that would be
 * spoken as noise (code fences, citation markers, URLs) and keeps the words the
 * reader expects to hear. It never throws and never returns more than
 * `maxChars` characters.
 */
export const TTS_MAX_INPUT_CHARS = 6000

export interface SpeakableTextOptions {
  maxChars?: number
}

function truncateAtSentence(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text

  const window = text.slice(0, maxChars)
  const lastStop = Math.max(
    window.lastIndexOf('. '),
    window.lastIndexOf('! '),
    window.lastIndexOf('? '),
    window.lastIndexOf('\n')
  )
  if (lastStop > maxChars * 0.5) return window.slice(0, lastStop + 1).trim()

  return `${window.trim()}…`
}

export function toSpeakableText(markdown: string, options: SpeakableTextOptions = {}): string {
  const maxChars = Math.max(200, options.maxChars ?? TTS_MAX_INPUT_CHARS)
  if (!markdown) return ''

  let text = markdown.replace(/\r\n?/g, '\n')

  // Fenced code blocks are not meaningful when read aloud.
  text = text.replace(/```[\s\S]*?```/g, ' ')
  text = text.replace(/~~~[\s\S]*?~~~/g, ' ')

  // Images carry no readable content; keep link labels only.
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
  text = text.replace(/\[([^\]]+)\]\((?!citation:)[^)]*\)/g, '$1')

  // Inline citation links and bare markers such as [1] / [^2].
  text = text.replace(/\[(\d+)\]\(citation:[^)]*\)/g, ' ')
  text = text.replace(/\[\^?\d+\]/g, ' ')

  // Raw HTML, inline code markers, and bare URLs.
  text = text.replace(/<[^>]+>/g, ' ')
  text = text.replace(/`([^`]*)`/g, '$1')
  text = text.replace(/https?:\/\/\S+/gi, ' ')

  // Line-level Markdown markers.
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, '')
  text = text.replace(/^\s{0,3}>\s?/gm, '')
  text = text.replace(/^\s{0,3}([-*+]|\d+[.)])\s+/gm, '')
  text = text.replace(/^\s*([-*_])\1{2,}\s*$/gm, ' ')

  // Table separators disappear; cell boundaries become short pauses.
  text = text.replace(/^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/gm, ' ')
  text = text.replace(/\s*\|\s*/g, ', ')

  // Emphasis markers.
  text = text.replace(/[*_~]{1,3}/g, '')

  // Normalize whitespace so the model gets clean sentences.
  text = text
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return truncateAtSentence(text, maxChars)
}
