import { useState, type ReactElement } from 'react'
import { CheckCircle2, Loader2, PlugZap, XCircle } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AppSettings } from '../../../../shared/types'
import type { TtsTestResult } from '../../../../shared/types/tts'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Switch } from '../ui/switch'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSet
} from '../ui/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'

interface TtsSettingsProps {
  settings: AppSettings
  onSettingsChange: (updates: Partial<AppSettings>) => void
}

interface TestState {
  status: 'idle' | 'testing' | 'ok' | 'error'
  result?: TtsTestResult
}

const DEFAULT_VOICE = '__default__'

export default function TtsSettings({
  settings,
  onSettingsChange
}: TtsSettingsProps): ReactElement {
  const { t } = useTranslation('settings')
  const [testState, setTestState] = useState<TestState>({ status: 'idle' })

  const baseUrl = settings.ttsBaseUrl ?? ''
  const voice = settings.ttsVoice ?? ''
  const speed = settings.ttsSpeed ?? 1
  const showVoiceConfig = testState.status === 'ok' || Boolean(voice)

  const handleTest = async (): Promise<void> => {
    setTestState({ status: 'testing' })
    try {
      const result = await window.api.tts.test({ baseUrl, voice, speed })
      setTestState({ status: result.ok ? 'ok' : 'error', result })
    } catch (error) {
      setTestState({
        status: 'error',
        result: {
          ok: false,
          message: error instanceof Error ? error.message : String(error)
        }
      })
    }
  }

  return (
    <FieldSet>
      <FieldGroup>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor="tts-auto-read">{t('ttsAutoRead')}</FieldLabel>
            <FieldDescription>{t('ttsAutoReadDesc')}</FieldDescription>
          </FieldContent>
          <Switch
            id="tts-auto-read"
            checked={Boolean(settings.ttsAutoRead)}
            onCheckedChange={(checked) => onSettingsChange({ ttsAutoRead: checked })}
          />
        </Field>

        <Field>
          <FieldContent>
            <FieldLabel htmlFor="tts-base-url">{t('ttsBaseUrl')}</FieldLabel>
            <FieldDescription>{t('ttsBaseUrlDesc')}</FieldDescription>
          </FieldContent>
          <Input
            id="tts-base-url"
            value={baseUrl}
            onChange={(event) => {
              onSettingsChange({ ttsBaseUrl: event.target.value })
              setTestState({ status: 'idle' })
            }}
            placeholder="http://127.0.0.1:8082/v1"
            spellCheck={false}
          />
        </Field>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void handleTest()}
            disabled={testState.status === 'testing' || !baseUrl.trim()}
          >
            {testState.status === 'testing' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <PlugZap className="w-3.5 h-3.5" />
            )}
            {testState.status === 'testing' ? t('ttsTesting') : t('ttsTest')}
          </Button>
        </div>

        {testState.status === 'ok' && testState.result?.ok && (
          <div className="flex items-center gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm text-foreground">
            <CheckCircle2 className="w-4 h-4 text-emerald-500" />
            {t('ttsTestOk', {
              bytes: testState.result.bytes ?? 0,
              contentType: testState.result.contentType ?? 'audio'
            })}
          </div>
        )}

        {testState.status === 'error' && (
          <div className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-foreground">
            <div className="flex items-center gap-2 font-medium">
              <XCircle className="w-4 h-4 text-destructive" />
              {t('ttsTestFailed')}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              {testState.result?.message || t('ttsTestHint')}
            </p>
          </div>
        )}

        {showVoiceConfig ? (
          <>
            <Field>
              <FieldContent>
                <FieldLabel htmlFor="tts-voice">{t('ttsVoice')}</FieldLabel>
                <FieldDescription>{t('ttsVoiceDesc')}</FieldDescription>
              </FieldContent>
              {(testState.result?.voices?.length ?? 0) > 0 ? (
                <Select
                  value={voice || DEFAULT_VOICE}
                  onValueChange={(value) =>
                    onSettingsChange({ ttsVoice: value === DEFAULT_VOICE ? '' : value })
                  }
                >
                  <SelectTrigger id="tts-voice">
                    <SelectValue placeholder={t('ttsVoiceDefault')} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={DEFAULT_VOICE}>{t('ttsVoiceDefault')}</SelectItem>
                    {testState.result?.voices?.map((id) => (
                      <SelectItem key={id} value={id}>
                        {id}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  id="tts-voice"
                  value={voice}
                  onChange={(event) => onSettingsChange({ ttsVoice: event.target.value })}
                  placeholder={t('ttsVoiceDefault')}
                  spellCheck={false}
                />
              )}
            </Field>

            <Field>
              <FieldContent>
                <FieldLabel htmlFor="tts-speed">{t('ttsSpeed')}</FieldLabel>
                <FieldDescription>{t('ttsSpeedDesc')}</FieldDescription>
              </FieldContent>
              <div className="flex items-center gap-3">
                <input
                  id="tts-speed"
                  type="range"
                  min={0.5}
                  max={2}
                  step={0.05}
                  value={speed}
                  onChange={(event) =>
                    onSettingsChange({ ttsSpeed: Number(event.target.value) || 1 })
                  }
                  className="w-48 accent-primary"
                />
                <span className="w-12 text-xs tabular-nums text-muted-foreground">
                  {speed.toFixed(2)}×
                </span>
              </div>
            </Field>
          </>
        ) : (
          <p className="text-xs text-muted-foreground">{t('ttsTestHint')}</p>
        )}
      </FieldGroup>
    </FieldSet>
  )
}
