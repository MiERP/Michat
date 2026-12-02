import { describe, expect, it } from 'vitest'
import { SessionAutoSwitchService } from '../src/main/services/SessionAutoSwitchService'

describe('SessionAutoSwitchService token estimate', () => {
  it('does not underestimate Vietnamese diacritics as ASCII', () => {
    const accented = SessionAutoSwitchService.estimateTokens('Tiếng Việt có nhiều dấu')
    const unaccented = SessionAutoSwitchService.estimateTokens('Tieng Viet co nhieu dau')
    expect(accented).toBeGreaterThan(unaccented)
  })
})
