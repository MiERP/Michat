import type { AppSettings } from '../../../../shared/types'

/**
 * Returns only the settings that differ between the pending draft and the
 * snapshot loaded when the dialog opened.
 *
 * Saving the whole draft would also write back fields that changed elsewhere
 * (for example the composer's auto-read toggle) and, because the dialog is
 * mounted at app start, could persist a stale `hasCompletedOnboarding` value.
 */
export function changedSettings(next: AppSettings, previous: AppSettings): Partial<AppSettings> {
  const changed: Record<string, unknown> = {}
  for (const key of Object.keys(next) as Array<keyof AppSettings>) {
    if (JSON.stringify(next[key]) !== JSON.stringify(previous[key])) {
      changed[key] = next[key]
    }
  }
  return changed as Partial<AppSettings>
}
