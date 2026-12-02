import { describe, expect, it } from 'vitest'
import { isOriginalLegalDocument } from '../../src/shared/legalMetadata'

describe('isOriginalLegalDocument', () => {
  it('returns false for empty content (the unhydrated list projection)', () => {
    expect(isOriginalLegalDocument('')).toBe(false)
  })

  it('recognises an official header carrying a Vietnamese document number', () => {
    const content = [
      'CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM',
      'Số: 123/2024/NĐ-CP',
      'Điều 1. Quy định chung.'
    ].join('\n')

    expect(isOriginalLegalDocument(content)).toBe(true)
  })

  it('recognises the Party header with a "Luật số" document number', () => {
    const content = [
      'ĐẢNG CỘNG SẢN VIỆT NAM',
      'Luật số: 45/2019/QH14',
      'Điều 1. Phạm vi điều chỉnh.'
    ].join('\n')

    expect(isOriginalLegalDocument(content)).toBe(true)
  })

  it('returns false for ordinary prose without a legal header', () => {
    expect(isOriginalLegalDocument('Hôm nay trời đẹp, tôi đi dạo trong công viên.')).toBe(false)
  })
})
