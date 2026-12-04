import { describe, expect, it } from 'vitest'
import { toSpeakableText, TTS_MAX_INPUT_CHARS } from '../../src/shared/utils/ttsText'

describe('toSpeakableText', () => {
  it('removes markdown, citations, URLs, and code before reading', () => {
    const markdown = [
      '## Tiêu đề',
      '',
      'Đây là **câu trả lời** [1](citation:1) và [2].',
      '',
      'Xem thêm tại https://example.com/tai-lieu.',
      '',
      '```ts',
      'const secret = 1',
      '```',
      '',
      '| Mục | Giá trị |',
      '| --- | --- |',
      '| A | 1 |'
    ].join('\n')

    const text = toSpeakableText(markdown)

    expect(text).toContain('Tiêu đề')
    expect(text).toContain('câu trả lời')
    expect(text).not.toContain('**')
    expect(text).not.toContain('[1]')
    expect(text).not.toContain('[2]')
    expect(text).not.toContain('https://')
    expect(text).not.toContain('```')
    expect(text).not.toContain('const secret')
    expect(text).not.toContain('|')
    expect(text).toContain('Mục, Giá trị')
  })

  it('returns an empty string for empty input', () => {
    expect(toSpeakableText('')).toBe('')
    expect(toSpeakableText('   ')).toBe('')
  })

  it('truncates long answers at a sentence boundary', () => {
    const sentence = 'Đây là một câu trả lời đủ dài để kiểm tra việc cắt bớt. '
    const text = toSpeakableText(sentence.repeat(200), { maxChars: 500 })

    expect(text.length).toBeLessThanOrEqual(501)
    expect(text.endsWith('.') || text.endsWith('…')).toBe(true)
  })

  it('caps the default input below the IPC limit', () => {
    const text = toSpeakableText('a '.repeat(TTS_MAX_INPUT_CHARS))
    expect(text.length).toBeLessThanOrEqual(TTS_MAX_INPUT_CHARS)
  })
})
