import { useCallback, useEffect, useState, type ReactElement } from 'react'
import { CheckCircle2, Loader2, PlugZap, Save, XCircle } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { EmbeddingTestResult, PublicApiConfig } from '../../../../shared/types/api'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSet
} from '../ui/field'

interface TestState {
  status: 'idle' | 'testing' | 'ok' | 'error'
  message?: string
  chat?: { ok: boolean; message: string }
  embedding?: EmbeddingTestResult
}

export default function ApiSettings(): ReactElement {
  const { t } = useTranslation('settings')
  const [config, setConfig] = useState<PublicApiConfig | null>(null)
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [embeddingBaseUrl, setEmbeddingBaseUrl] = useState('')
  const [embeddingApiKey, setEmbeddingApiKey] = useState('')
  const [contextWindow, setContextWindow] = useState('8192')
  const [clearApiKey, setClearApiKey] = useState(false)
  const [clearEmbeddingApiKey, setClearEmbeddingApiKey] = useState(false)
  const [encryptionAvailable, setEncryptionAvailable] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [testState, setTestState] = useState<TestState>({ status: 'idle' })

  const applyConfig = useCallback((value: PublicApiConfig) => {
    setConfig(value)
    setBaseUrl(value.baseUrl)
    setEmbeddingBaseUrl(value.embeddingBaseUrl ?? '')
    setContextWindow(String(value.contextWindow))
    setApiKey('')
    setEmbeddingApiKey('')
    setClearApiKey(false)
    setClearEmbeddingApiKey(false)
  }, [])

  useEffect(() => {
    void window.api.api.getConfig().then(applyConfig)
    void window.api.api.checkEncryption().then((result) => {
      setEncryptionAvailable(result.encrypted)
    })
  }, [applyConfig])

  const handleTest = async (): Promise<void> => {
    setTestState({ status: 'testing' })
    try {
      const result = await window.api.api.testConnection({
        baseUrl,
        embeddingBaseUrl,
        apiKey: apiKey || undefined,
        clearApiKey,
        embeddingApiKey: embeddingApiKey || undefined,
        clearEmbeddingApiKey
      })
      setTestState({
        status: result.ok ? 'ok' : 'error',
        message: result.message,
        chat: result.chat,
        embedding: result.embedding
      })
    } catch (error) {
      setTestState({
        status: 'error',
        message: error instanceof Error ? error.message : String(error)
      })
    }
  }

  const handleSave = async (): Promise<void> => {
    setIsSaving(true)
    setSaved(false)
    try {
      const next = await window.api.api.saveConfig({
        baseUrl,
        embeddingBaseUrl,
        contextWindow: Number(contextWindow) || 8192,
        apiKey: apiKey || undefined,
        clearApiKey,
        embeddingApiKey: embeddingApiKey || undefined,
        clearEmbeddingApiKey
      })
      applyConfig(next)
      setSaved(true)
      setTestState({ status: 'idle' })
    } catch (error) {
      setTestState({
        status: 'error',
        message: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <FieldSet>
      <FieldGroup>
        <Field>
          <FieldContent>
            <FieldLabel htmlFor="api-base-url">{t('apiBaseUrl')}</FieldLabel>
            <FieldDescription>{t('apiBaseUrlDesc')}</FieldDescription>
          </FieldContent>
          <Input
            id="api-base-url"
            value={baseUrl}
            onChange={(event) => {
              setBaseUrl(event.target.value)
              setSaved(false)
            }}
            placeholder="http://127.0.0.1:8080/v1"
            spellCheck={false}
          />
        </Field>

        <Field>
          <FieldContent>
            <FieldLabel htmlFor="api-key">{t('apiKey')}</FieldLabel>
            <FieldDescription>
              {config?.hasApiKey && !clearApiKey ? t('apiKeyStored') : t('apiKeyDesc')}
            </FieldDescription>
          </FieldContent>
          <Input
            id="api-key"
            type="password"
            value={apiKey}
            onChange={(event) => {
              setApiKey(event.target.value)
              setClearApiKey(false)
              setSaved(false)
            }}
            placeholder={config?.hasApiKey ? '••••••••' : t('apiKeyPlaceholder')}
            autoComplete="off"
            spellCheck={false}
          />
          {config?.hasApiKey && (
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={clearApiKey}
                onChange={(event) => {
                  setClearApiKey(event.target.checked)
                  setApiKey('')
                  setSaved(false)
                }}
              />
              {t('clearApiKey')}
            </label>
          )}
        </Field>

        <p className="text-xs text-muted-foreground">{t('apiModelsAuto')}</p>

        <Field>
          <FieldContent>
            <FieldLabel htmlFor="api-embedding-base-url">{t('apiEmbeddingBaseUrl')}</FieldLabel>
            <FieldDescription>{t('apiEmbeddingBaseUrlDesc')}</FieldDescription>
          </FieldContent>
          <Input
            id="api-embedding-base-url"
            value={embeddingBaseUrl}
            onChange={(event) => {
              setEmbeddingBaseUrl(event.target.value)
              setSaved(false)
            }}
            placeholder="http://127.0.0.1:8081/v1"
            spellCheck={false}
          />
        </Field>

        <Field>
          <FieldContent>
            <FieldLabel htmlFor="api-embedding-key">{t('apiEmbeddingApiKey')}</FieldLabel>
            <FieldDescription>
              {config?.hasEmbeddingApiKey && !clearEmbeddingApiKey
                ? t('apiEmbeddingApiKeyStored')
                : t('apiEmbeddingApiKeyDesc')}
            </FieldDescription>
          </FieldContent>
          <Input
            id="api-embedding-key"
            type="password"
            value={embeddingApiKey}
            onChange={(event) => {
              setEmbeddingApiKey(event.target.value)
              setClearEmbeddingApiKey(false)
              setSaved(false)
            }}
            placeholder={
              config?.hasEmbeddingApiKey ? '••••••••' : t('apiEmbeddingApiKeyPlaceholder')
            }
            autoComplete="off"
            spellCheck={false}
          />
          {config?.hasEmbeddingApiKey && (
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={clearEmbeddingApiKey}
                onChange={(event) => {
                  setClearEmbeddingApiKey(event.target.checked)
                  setEmbeddingApiKey('')
                  setSaved(false)
                }}
              />
              {t('clearEmbeddingApiKey')}
            </label>
          )}
        </Field>

        <Field>
          <FieldContent>
            <FieldLabel htmlFor="api-context-window">{t('apiContextWindow')}</FieldLabel>
            <FieldDescription>{t('apiContextWindowDesc')}</FieldDescription>
          </FieldContent>
          <Input
            id="api-context-window"
            type="number"
            min={2048}
            max={1000000}
            value={contextWindow}
            onChange={(event) => {
              setContextWindow(event.target.value)
              setSaved(false)
            }}
          />
        </Field>

        {!encryptionAvailable && (
          <p className="text-xs text-destructive">{t('apiEncryptionUnavailable')}</p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void handleTest()}>
            {testState.status === 'testing' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <PlugZap className="w-3.5 h-3.5" />
            )}
            {t('testConnection')}
          </Button>
          <Button size="sm" onClick={() => void handleSave()} disabled={isSaving}>
            <Save className="w-3.5 h-3.5" />
            {isSaving ? t('saving') : t('saveApiConfig')}
          </Button>
          {saved && (
            <span className="flex items-center gap-1 text-xs text-emerald-500">
              <CheckCircle2 className="w-3.5 h-3.5" /> {t('apiSaved')}
            </span>
          )}
        </div>

        {testState.status !== 'idle' && testState.status !== 'testing' && (
          <div
            className={`rounded-md border p-3 text-sm ${
              testState.status === 'ok'
                ? 'border-emerald-500/40 bg-emerald-500/10 text-foreground'
                : 'border-destructive/40 bg-destructive/10 text-foreground'
            }`}
          >
            <div className="flex items-center gap-2 font-medium">
              {testState.status === 'ok' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-500" />
              ) : (
                <XCircle className="w-4 h-4 text-destructive" />
              )}
              {testState.status === 'ok' ? t('connectionSuccessful') : t('connectionFailed')}
            </div>
            <div className="mt-2 space-y-1 text-xs text-muted-foreground">
              <p>
                <span className="font-medium text-foreground">{t('connectionChat')}:</span>{' '}
                {testState.chat?.message ?? testState.message}
              </p>
              <p>
                <span className="font-medium text-foreground">{t('connectionEmbedding')}:</span>{' '}
                {testState.embedding?.ok
                  ? t('connectionEmbeddingReady', {
                      model: testState.embedding.model,
                      dimensions: testState.embedding.dimensions,
                      endpoint: testState.embedding.endpoint
                    })
                  : `${t('connectionEmbeddingFailed')} ${
                      testState.embedding?.message ?? ''
                    }`.trim()}
              </p>
            </div>
          </div>
        )}
      </FieldGroup>
    </FieldSet>
  )
}
