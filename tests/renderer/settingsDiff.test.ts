import { describe, expect, it } from 'vitest'
import { changedSettings } from '../../src/renderer/src/components/settings/settingsDiff'
import type { AppSettings } from '../../src/shared/types'

const BASE: AppSettings = {
  theme: 'light',
  language: 'vi-VN',
  autoLaunch: false,
  hasCompletedOnboarding: true,
  ttsAutoRead: false,
  ttsBaseUrl: 'http://127.0.0.1:8082/v1',
  ttsVoice: '',
  ttsSpeed: 1
}

describe('changedSettings', () => {
  it('returns only fields edited in the dialog', () => {
    const next: AppSettings = { ...BASE, ttsAutoRead: true, ttsSpeed: 1.2 }

    expect(changedSettings(next, BASE)).toEqual({ ttsAutoRead: true, ttsSpeed: 1.2 })
  })

  it('never persists the onboarding flag when it did not change', () => {
    const dirty: AppSettings = { ...BASE, ttsAutoRead: true }

    const updates = changedSettings(dirty, BASE)

    expect(updates).toEqual({ ttsAutoRead: true })
    expect(updates).not.toHaveProperty('hasCompletedOnboarding')
    expect(updates).not.toHaveProperty('theme')
    expect(updates).not.toHaveProperty('ttsBaseUrl')
  })

  it('detects nested prompt edits', () => {
    const next: AppSettings = {
      ...BASE,
      prompts: { chat: { 'vi-VN': 'Mới' } }
    }

    expect(changedSettings(next, BASE)).toHaveProperty('prompts')
  })

  it('returns an empty object when nothing changed', () => {
    expect(changedSettings({ ...BASE }, { ...BASE })).toEqual({})
  })
})
