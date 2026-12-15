import { useEffect, useEffectEvent, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/shared/NativeSelect'
import { extractErrorMessage } from '@/lib/errors'
import { useUpdateAi, useTestAi, useListAiModels } from '@/features/admin/hooks'
import type { AdminAiSettings } from '@/features/admin/api'
import { SettingRow, SettingsCard, StatusText } from '../components/SettingsBlocks'

const schema = z.object({
  provider: z.string().min(1),
  model: z.string(),
  baseUrl: z.string(),
  apiKey: z.string(),
  maxConcurrency: z.number().int().min(1).max(16).optional(),
})

type FormValues = z.infer<typeof schema>

type ApiKeyRequirement = 'required' | 'optional' | 'none'

interface ProviderSpec {
  value: string
  label?: string
  labelKey?: string
  baseUrl: string
  model: string
  maxConcurrency: number
  apiKey: ApiKeyRequirement
}

const PROVIDERS: readonly ProviderSpec[] = [
  { value: 'anthropic', label: 'Anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-haiku-4-5', maxConcurrency: 8, apiKey: 'required' },
  { value: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com', model: 'gpt-4o-mini', maxConcurrency: 8, apiKey: 'required' },
  { value: 'gemini', label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-flash-latest', maxConcurrency: 4, apiKey: 'required' },
  { value: 'mistral', label: 'Mistral', baseUrl: 'https://api.mistral.ai', model: 'mistral-small-latest', maxConcurrency: 4, apiKey: 'required' },
  { value: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', model: 'anthropic/claude-3.5-haiku', maxConcurrency: 8, apiKey: 'required' },
  { value: 'ollama', label: 'Ollama', baseUrl: 'http://ollama:11434', model: 'qwen3:0.6b', maxConcurrency: 4, apiKey: 'none' },
  { value: 'custom', labelKey: 'admin.ai.providerCustom', baseUrl: '', model: '', maxConcurrency: 4, apiKey: 'optional' },
]

function getProviderSpec(value: string): ProviderSpec | undefined {
  return PROVIDERS.find((p) => p.value === value)
}

function urlOrigin(raw: string): string | null {
  try {
    const { origin } = new URL(raw.trim())
    return origin === 'null' ? null : origin
  } catch {
    return null
  }
}

/** The saved values, with the provider's defaults where a field was saved blank. */
function formValuesFromSettings(settings: AdminAiSettings): FormValues {
  const spec = getProviderSpec(settings.provider)
  return {
    provider: settings.provider,
    model: settings.model || spec?.model || '',
    baseUrl: settings.baseUrl || spec?.baseUrl || '',
    apiKey: '',
    maxConcurrency: settings.maxConcurrency ?? spec?.maxConcurrency ?? 4,
  }
}

export function AiCategorizationSection({ settings }: { settings: AdminAiSettings }) {
  const { t } = useTranslation()
  const update = useUpdateAi()
  const testAi = useTestAi()
  const listModels = useListAiModels()
  const lastModelsRequestRef = useRef<string | null>(null)

  const { register, handleSubmit, reset, control, getValues, setValue, setError, clearErrors, formState } =
    useForm<FormValues>({
      resolver: zodResolver(schema),
      defaultValues: formValuesFromSettings(settings),
    })

  // A background refetch only refreshes a pristine form: unsaved edits stay.
  const syncIfClean = useEffectEvent((next: AdminAiSettings) => {
    if (formState.isDirty) return
    reset(formValuesFromSettings(next))
  })

  useEffect(() => {
    syncIfClean(settings)
  }, [settings])

  const provider = useWatch({ control, name: 'provider' })
  const currentSpec = getProviderSpec(provider)
  const keyKept = settings.apiKeyPresent && provider === settings.provider
  const modelSuggestions = listModels.data?.ok ? listModels.data.models : []
  const modelsFailed = listModels.isError || listModels.data?.ok === false

  const canFetchModelsFor = (targetProvider: string, targetBaseUrl: string, targetApiKey: string): boolean => {
    const spec = getProviderSpec(targetProvider)
    if (!spec) return false
    if (spec.apiKey === 'required') {
      // The saved key may only go to the origin it was saved for; a blank URL means the default.
      const savedOrigin = urlOrigin(settings.baseUrl.trim() || getProviderSpec(settings.provider)?.baseUrl || '')
      const kept =
        settings.apiKeyPresent &&
        targetProvider === settings.provider &&
        savedOrigin !== null &&
        savedOrigin === urlOrigin(targetBaseUrl.trim() || spec.baseUrl)
      return Boolean(targetApiKey.trim() || kept)
    }
    if (targetProvider === 'custom') return Boolean(targetBaseUrl.trim())
    return true
  }

  const requestModelList = (targetProvider: string, targetBaseUrl: string, targetApiKey: string, force = false) => {
    if (!canFetchModelsFor(targetProvider, targetBaseUrl, targetApiKey)) return
    const payload = {
      provider: targetProvider,
      baseUrl: targetBaseUrl.trim(),
      apiKey: targetProvider === 'ollama' ? '' : targetApiKey,
    }
    const requestKey = `${payload.provider}\0${payload.baseUrl}\0${payload.apiKey}`
    // Skip duplicate fetches while the same request is in flight or already loaded.
    if (!force && lastModelsRequestRef.current === requestKey && (listModels.isPending || listModels.data?.ok)) return
    lastModelsRequestRef.current = requestKey
    listModels.mutate(payload)
  }

  const fetchModelsFromForm = () => {
    const { provider: formProvider, baseUrl, apiKey } = getValues()
    requestModelList(formProvider, baseUrl, apiKey)
  }

  const handleProviderChange = (nextProvider: string) => {
    const nextSpec = getProviderSpec(nextProvider)
    // A URL or a model typed for one provider is wrong for another: each provider starts from its
    // defaults, and the saved provider from its saved values.
    const saved = nextProvider === settings.provider ? settings : null
    const nextBaseUrl = saved?.baseUrl.trim() || nextSpec?.baseUrl || ''

    setValue('baseUrl', nextBaseUrl, { shouldDirty: true })
    setValue('model', saved?.model.trim() || nextSpec?.model || '', { shouldDirty: true })
    setValue('apiKey', '', { shouldDirty: true })
    setValue('maxConcurrency', saved?.maxConcurrency ?? nextSpec?.maxConcurrency ?? 4, { shouldDirty: true })
    clearErrors(['apiKey', 'baseUrl', 'model', 'maxConcurrency'])
    testAi.reset()
    listModels.reset()
    lastModelsRequestRef.current = null

    if (nextProvider === 'ollama' || (settings.apiKeyPresent && nextProvider === settings.provider)) {
      requestModelList(nextProvider, nextBaseUrl, '', true)
    }
  }

  const onSubmit = handleSubmit(async (values) => {
    const spec = getProviderSpec(values.provider)
    if (values.provider === 'custom' && !values.baseUrl.trim()) {
      setError('baseUrl', { type: 'manual', message: t('admin.ai.baseUrlRequired') })
      return
    }
    if (values.provider === 'custom' && !values.model.trim()) {
      setError('model', { type: 'manual', message: t('admin.ai.modelRequired') })
      return
    }
    if (spec?.apiKey === 'required' && !keyKept && !values.apiKey.trim()) {
      setError('apiKey', { type: 'manual', message: t('admin.ai.apiKeyRequired') })
      return
    }
    const body = {
      provider: values.provider,
      model: values.model,
      baseUrl: values.baseUrl,
      apiKey: values.provider === 'ollama' ? '' : values.apiKey,
      maxConcurrency: values.maxConcurrency,
    }
    try {
      await update.mutateAsync({ ...body })
    } catch {
      // update.error feeds the inline alert; the form keeps the edits.
      return
    }
    reset({ ...body, apiKey: '' })
  })

  const handleTest = () => {
    const { provider: formProvider, model, baseUrl, apiKey } = getValues()
    testAi.mutate({ provider: formProvider, model, baseUrl, apiKey: formProvider === 'ollama' ? '' : apiKey })
  }

  const clearOnChange = (field: 'baseUrl' | 'model' | 'apiKey') => ({
    onChange: () => {
      if (formState.errors[field]) clearErrors(field)
    },
  })

  const providerField = register('provider')

  return (
    <form onSubmit={onSubmit} noValidate>
      <SettingsCard
        title={t('admin.ai.title')}
        description={t('admin.ai.description')}
        footer={
          <>
            {/* Test result and save outcome, left of the buttons */}
            <div className="flex min-w-0 flex-col gap-1 sm:mr-auto">
              {provider !== 'none' && testAi.data?.ok === true && (
                <StatusText tone="ok" className="whitespace-normal">{testAi.data.message}</StatusText>
              )}
              {provider !== 'none' && (testAi.isError || testAi.data?.ok === false) && (
                <p role="alert" className="text-[13px] text-destructive">
                  {testAi.data?.message ?? extractErrorMessage(testAi.error)}
                </p>
              )}
              {update.error && (
                <p role="alert" className="text-[13px] text-destructive">
                  {extractErrorMessage(update.error)}
                </p>
              )}
              {update.isSuccess && !formState.isDirty && <StatusText tone="ok">{t('admin.ai.saved')}</StatusText>}
            </div>
            {provider !== 'none' && (
              <Button type="button" variant="outline" size="xs" disabled={testAi.isPending} onClick={handleTest}>
                {testAi.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                {testAi.isPending ? t('admin.ai.testing') : t('admin.ai.test')}
              </Button>
            )}
            <Button type="submit" size="xs" disabled={update.isPending}>
              {update.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
              {update.isPending ? t('admin.ai.saving') : t('admin.ai.save')}
            </Button>
          </>
        }
      >
        <SettingRow
          htmlFor="admin-ai-provider"
          label={t('admin.ai.provider')}
          description={provider === 'none' ? t('admin.ai.disabledHint') : undefined}
        >
          <NativeSelect
            id="admin-ai-provider"
            className="h-9"
            {...providerField}
            onChange={(e) => {
              void providerField.onChange(e)
              handleProviderChange(e.target.value)
            }}
          >
            <option value="none">{t('admin.ai.providerNone')}</option>
            {PROVIDERS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.labelKey ? t(opt.labelKey) : opt.label}
              </option>
            ))}
          </NativeSelect>
        </SettingRow>

        {provider !== 'none' && (
          <>
            <SettingRow htmlFor="admin-ai-baseUrl" label={t('admin.ai.baseUrl')}>
              <Input
                id="admin-ai-baseUrl"
                spellCheck={false}
                aria-invalid={!!formState.errors.baseUrl}
                className="h-9 font-mono text-[13px]"
                onBlurCapture={fetchModelsFromForm}
                {...register('baseUrl', clearOnChange('baseUrl'))}
              />
              {formState.errors.baseUrl && (
                <p role="alert" className="mt-1.5 text-[13px] text-destructive">{formState.errors.baseUrl.message}</p>
              )}
            </SettingRow>

            <SettingRow htmlFor="admin-ai-model" label={t('admin.ai.model')}>
              <Input
                id="admin-ai-model"
                spellCheck={false}
                list={modelSuggestions.length > 0 ? 'admin-ai-model-suggestions' : undefined}
                aria-describedby={modelsFailed ? 'admin-ai-models-error' : undefined}
                aria-invalid={!!formState.errors.model}
                className="h-9 font-mono text-[13px]"
                // The form is always open: suggestions load when the reader reaches the field.
                onFocus={fetchModelsFromForm}
                {...register('model', clearOnChange('model'))}
              />
              {modelSuggestions.length > 0 && (
                <datalist id="admin-ai-model-suggestions">
                  {modelSuggestions.map((modelId) => (
                    <option key={modelId} value={modelId} />
                  ))}
                </datalist>
              )}
              {listModels.isPending && (
                <p role="status" className="mt-1.5 inline-flex items-center gap-1.5 text-[13px] text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  {t('admin.ai.modelsLoading')}
                </p>
              )}
              {modelsFailed && (
                <p id="admin-ai-models-error" aria-live="polite" className="mt-1.5 text-[13px] text-muted-foreground">
                  {t('admin.ai.modelsLoadFailed')}
                </p>
              )}
              {formState.errors.model && (
                <p role="alert" className="mt-1.5 text-[13px] text-destructive">{formState.errors.model.message}</p>
              )}
            </SettingRow>

            <SettingRow
              htmlFor="admin-ai-maxConcurrency"
              label={t('admin.ai.maxConcurrency')}
              description={t('admin.ai.maxConcurrencyHint')}
            >
              <Input
                id="admin-ai-maxConcurrency"
                type="number"
                min={1}
                max={16}
                aria-invalid={!!formState.errors.maxConcurrency}
                className="h-9 tabular-nums"
                {...register('maxConcurrency', { valueAsNumber: true })}
              />
              {formState.errors.maxConcurrency && (
                <p role="alert" className="mt-1.5 text-[13px] text-destructive">{t('admin.ai.maxConcurrencyRange')}</p>
              )}
            </SettingRow>

            {/* API Key — hidden for Ollama */}
            {currentSpec?.apiKey !== 'none' && (
              <SettingRow
                htmlFor="admin-ai-apiKey"
                label={t('admin.ai.apiKey')}
                description={keyKept ? t('admin.ai.apiKeyHintPresent') : undefined}
              >
                <Input
                  id="admin-ai-apiKey"
                  type="password"
                  autoComplete="off"
                  aria-invalid={!!formState.errors.apiKey}
                  placeholder={keyKept ? '••••••••' : undefined}
                  className="h-9"
                  onBlurCapture={fetchModelsFromForm}
                  {...register('apiKey', clearOnChange('apiKey'))}
                />
                {formState.errors.apiKey && (
                  <p role="alert" className="mt-1.5 text-[13px] text-destructive">
                    {formState.errors.apiKey.message}
                  </p>
                )}
              </SettingRow>
            )}
          </>
        )}
      </SettingsCard>
    </form>
  )
}
