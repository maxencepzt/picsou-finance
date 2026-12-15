import '@testing-library/jest-dom/vitest'
import { useRef, useState } from 'react'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import type { AdminAiModelsRequest, AdminAiRequest, AiModelsResult } from '@/features/admin/api'
import { AiCategorizationSection } from './AiCategorizationSection'

// Mutable state the mocked hooks read, so each test can vary returned data.
const state = vi.hoisted(() => ({
  testAiData: undefined as { ok: boolean; message: string } | undefined,
  testAiIsError: false,
  testAiError: null as Error | null,
  testAiMutate: vi.fn(),
  updateMutateAsync: vi.fn(),
  updateIsSuccess: false,
  updateError: null as Error | null,
  listModelsFn: vi.fn<(body: AdminAiModelsRequest) => Promise<AiModelsResult>>(),
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock('@/features/admin/hooks', () => ({
  useUpdateAi: () => ({
    mutateAsync: state.updateMutateAsync,
    isPending: false,
    isError: !!state.updateError,
    isSuccess: state.updateIsSuccess,
    error: state.updateError,
  }),
  useTestAi: () => {
    const [cleared, setCleared] = useState(false)
    return {
      mutate: (body: AdminAiRequest) => {
        setCleared(false)
        state.testAiMutate(body)
      },
      reset: () => setCleared(true),
      isPending: false,
      isError: cleared ? false : state.testAiIsError,
      data: cleared ? undefined : state.testAiData,
      error: cleared ? null : state.testAiError,
    }
  },
  useListAiModels: () => {
    const [result, setResult] = useState<{
      isPending: boolean
      isError: boolean
      data: AiModelsResult | undefined
    }>({ isPending: false, isError: false, data: undefined })
    const seqRef = useRef(0)
    const mutate = (body: AdminAiModelsRequest) => {
      const seq = ++seqRef.current
      setResult({ isPending: true, isError: false, data: undefined })
      void Promise.resolve(state.listModelsFn(body)).then(
        (data) => { if (seq === seqRef.current) setResult({ isPending: false, isError: false, data }) },
        () => { if (seq === seqRef.current) setResult({ isPending: false, isError: true, data: undefined }) },
      )
    }
    const reset = () => {
      seqRef.current += 1
      setResult({ isPending: false, isError: false, data: undefined })
    }
    return { ...result, mutate, reset }
  },
}))

const DEFAULT_SETTINGS = {
  provider: 'none',
  model: '',
  baseUrl: '',
  apiKeyPresent: false,
  maxConcurrency: 4,
}

const providerSelect = () => screen.getByRole('combobox', { name: 'admin.ai.provider' }) as HTMLSelectElement
const chooseProvider = (value: string) => fireEvent.change(providerSelect(), { target: { value } })

function datalistValues(): string[] {
  const datalist = document.getElementById('admin-ai-model-suggestions')
  if (!datalist) return []
  return Array.from(datalist.querySelectorAll('option')).map((o) => o.getAttribute('value') ?? '')
}

describe('AiCategorizationSection', () => {
  beforeEach(() => {
    state.testAiData = undefined
    state.testAiIsError = false
    state.testAiError = null
    state.testAiMutate = vi.fn()
    state.updateMutateAsync = vi.fn().mockResolvedValue(undefined)
    state.updateIsSuccess = false
    state.updateError = null
    state.listModelsFn = vi.fn().mockResolvedValue({ ok: true, models: [] })
  })

  it('offers Disabled, then the seven providers in order', () => {
    render(<AiCategorizationSection settings={DEFAULT_SETTINGS} />)

    const options = Array.from(providerSelect().options)
    expect(options.map((o) => o.value)).toEqual([
      'none', 'anthropic', 'openai', 'gemini', 'mistral', 'openrouter', 'ollama', 'custom',
    ])
    expect(options.map((o) => o.textContent)).toEqual([
      'admin.ai.providerNone', 'Anthropic', 'OpenAI', 'Google Gemini', 'Mistral', 'OpenRouter', 'Ollama',
      'admin.ai.providerCustom',
    ])
  })

  it('fills base URL, model and parallel requests with each provider defaults when chosen', () => {
    render(<AiCategorizationSection settings={DEFAULT_SETTINGS} />)

    const cases = [
      { provider: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-haiku-4-5', maxConcurrency: 8 },
      { provider: 'openai', baseUrl: 'https://api.openai.com', model: 'gpt-4o-mini', maxConcurrency: 8 },
      { provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-flash-latest', maxConcurrency: 4 },
      { provider: 'mistral', baseUrl: 'https://api.mistral.ai', model: 'mistral-small-latest', maxConcurrency: 4 },
      { provider: 'openrouter', baseUrl: 'https://openrouter.ai/api', model: 'anthropic/claude-3.5-haiku', maxConcurrency: 8 },
      { provider: 'ollama', baseUrl: 'http://ollama:11434', model: 'qwen3:0.6b', maxConcurrency: 4 },
      { provider: 'custom', baseUrl: '', model: '', maxConcurrency: 4 },
    ]
    for (const c of cases) {
      chooseProvider(c.provider)
      expect(screen.getByLabelText('admin.ai.baseUrl')).toHaveValue(c.baseUrl)
      expect(screen.getByLabelText('admin.ai.model')).toHaveValue(c.model)
      expect(screen.getByLabelText('admin.ai.maxConcurrency')).toHaveValue(c.maxConcurrency)
    }
  })

  it('starts each provider from its default base URL, even after the URL was edited', () => {
    render(<AiCategorizationSection settings={DEFAULT_SETTINGS} />)

    chooseProvider('openai')
    fireEvent.change(screen.getByLabelText('admin.ai.baseUrl'), { target: { value: 'https://proxy.example.com/v1' } })
    chooseProvider('mistral')
    expect(screen.getByLabelText('admin.ai.baseUrl')).toHaveValue('https://api.mistral.ai')
  })

  it('restores the saved base URL and model when the user comes back to the saved provider', () => {
    render(
      <AiCategorizationSection
        settings={{ provider: 'custom', model: 'local-model', baseUrl: 'http://localhost:1234/v1', apiKeyPresent: false, maxConcurrency: 2 }}
      />,
    )

    chooseProvider('ollama')
    expect(screen.getByLabelText('admin.ai.baseUrl')).toHaveValue('http://ollama:11434')
    chooseProvider('custom')
    expect(screen.getByLabelText('admin.ai.baseUrl')).toHaveValue('http://localhost:1234/v1')
    expect(screen.getByLabelText('admin.ai.model')).toHaveValue('local-model')
  })

  it('fills the provider default base URL and model when they were saved blank', () => {
    render(<AiCategorizationSection settings={{ ...DEFAULT_SETTINGS, provider: 'openai', apiKeyPresent: true }} />)
    expect(screen.getByLabelText('admin.ai.baseUrl')).toHaveValue('https://api.openai.com')
    expect(screen.getByLabelText('admin.ai.model')).toHaveValue('gpt-4o-mini')
  })

  it('does not render an API key input when provider is ollama', () => {
    render(<AiCategorizationSection settings={{ ...DEFAULT_SETTINGS, provider: 'ollama' }} />)
    expect(screen.queryByLabelText('admin.ai.apiKey')).not.toBeInTheDocument()
  })

  it('renders a password input for API key when provider is anthropic', () => {
    render(<AiCategorizationSection settings={{ ...DEFAULT_SETTINGS, provider: 'anthropic' }} />)
    expect(screen.getByLabelText('admin.ai.apiKey')).toHaveAttribute('type', 'password')
  })

  it('clicking Test calls testAi.mutate with current form values', () => {
    render(<AiCategorizationSection settings={{ ...DEFAULT_SETTINGS, provider: 'anthropic', model: 'claude-haiku-4-5' }} />)
    fireEvent.click(screen.getByText('admin.ai.test'))
    expect(state.testAiMutate).toHaveBeenCalledWith({
      provider: 'anthropic',
      model: 'claude-haiku-4-5',
      baseUrl: 'https://api.anthropic.com',
      apiKey: '',
    })
  })

  it('renders the success message when testAi returns ok: true', () => {
    state.testAiData = { ok: true, message: 'Connected.' }
    render(<AiCategorizationSection settings={{ ...DEFAULT_SETTINGS, provider: 'anthropic' }} />)
    expect(screen.getByText('Connected.')).toBeInTheDocument()
  })

  it('renders an error alert when testAi returns ok: false', () => {
    state.testAiData = { ok: false, message: 'Invalid API key.' }
    render(<AiCategorizationSection settings={{ ...DEFAULT_SETTINGS, provider: 'anthropic' }} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Invalid API key.')
  })

  it('clears a shown connection test result after changing provider', () => {
    state.testAiData = { ok: true, message: 'Connected.' }
    render(<AiCategorizationSection settings={{ ...DEFAULT_SETTINGS, provider: 'anthropic' }} />)
    expect(screen.getByText('Connected.')).toBeInTheDocument()

    chooseProvider('openai')
    expect(screen.queryByText('Connected.')).not.toBeInTheDocument()
  })

  it('hides all fields and shows only the hint when provider is none', () => {
    render(<AiCategorizationSection settings={DEFAULT_SETTINGS} />)
    expect(screen.getByText('admin.ai.disabledHint')).toBeInTheDocument()
    expect(screen.queryByLabelText('admin.ai.model')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('admin.ai.baseUrl')).not.toBeInTheDocument()
    expect(screen.queryByText('admin.ai.test')).not.toBeInTheDocument()
  })

  it('shows the apiKeyHintPresent hint when apiKeyPresent is true and provider unchanged', () => {
    render(<AiCategorizationSection settings={{ ...DEFAULT_SETTINGS, provider: 'openai', apiKeyPresent: true }} />)
    expect(screen.getByText('admin.ai.apiKeyHintPresent')).toBeInTheDocument()
  })

  it('blocks save and shows apiKeyRequired error when provider changed and api key is blank', async () => {
    render(<AiCategorizationSection settings={{ provider: 'anthropic', model: '', baseUrl: '', apiKeyPresent: true, maxConcurrency: 4 }} />)
    chooseProvider('openai')
    fireEvent.click(screen.getByText('admin.ai.save'))

    await waitFor(() => expect(screen.getByText('admin.ai.apiKeyRequired')).toBeInTheDocument())
    expect(state.updateMutateAsync).not.toHaveBeenCalled()
  })

  it('requires a base URL and a model for a custom provider, and saves it without an API key', async () => {
    render(<AiCategorizationSection settings={DEFAULT_SETTINGS} />)
    chooseProvider('custom')

    fireEvent.click(screen.getByRole('button', { name: 'admin.ai.save' }))
    await waitFor(() => expect(screen.getByText('admin.ai.baseUrlRequired')).toBeInTheDocument())

    const baseUrlInput = screen.getByLabelText('admin.ai.baseUrl')
    fireEvent.change(baseUrlInput, { target: { value: 'https://vllm.example.com/v1' } })
    fireEvent.blur(baseUrlInput)
    expect(state.listModelsFn).toHaveBeenCalledWith({ provider: 'custom', baseUrl: 'https://vllm.example.com/v1', apiKey: '' })

    fireEvent.click(screen.getByRole('button', { name: 'admin.ai.save' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('admin.ai.modelRequired'))
    expect(state.updateMutateAsync).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('admin.ai.model'), { target: { value: 'local-model-id' } })
    expect(screen.queryByText('admin.ai.modelRequired')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'admin.ai.save' }))

    await waitFor(() =>
      expect(state.updateMutateAsync).toHaveBeenCalledWith({
        provider: 'custom',
        model: 'local-model-id',
        baseUrl: 'https://vllm.example.com/v1',
        apiKey: '',
        maxConcurrency: 4,
      }),
    )
  })

  it('clears a typed API key when switching provider, and never sends one for Ollama', async () => {
    render(<AiCategorizationSection settings={DEFAULT_SETTINGS} />)
    chooseProvider('anthropic')
    fireEvent.change(screen.getByLabelText('admin.ai.apiKey'), { target: { value: 'sk-test-key' } })
    chooseProvider('custom')
    expect(screen.getByLabelText('admin.ai.apiKey')).toHaveValue('')

    chooseProvider('ollama')
    fireEvent.click(screen.getByRole('button', { name: 'admin.ai.test' }))
    expect(state.testAiMutate).toHaveBeenCalledWith({
      provider: 'ollama',
      model: 'qwen3:0.6b',
      baseUrl: 'http://ollama:11434',
      apiKey: '',
    })
  })

  it('keeps the edits without an unhandled rejection when saving fails', async () => {
    state.updateMutateAsync.mockRejectedValueOnce(new Error('Server error'))
    render(<AiCategorizationSection settings={DEFAULT_SETTINGS} />)
    chooseProvider('anthropic')
    fireEvent.change(screen.getByLabelText('admin.ai.apiKey'), { target: { value: 'sk-test-key' } })
    fireEvent.click(screen.getByRole('button', { name: 'admin.ai.save' }))

    await waitFor(() => expect(state.updateMutateAsync).toHaveBeenCalledOnce())
    expect(screen.getByLabelText('admin.ai.apiKey')).toHaveValue('sk-test-key')
  })

  it('shows a range error and blocks save when parallel requests is 0', async () => {
    render(<AiCategorizationSection settings={DEFAULT_SETTINGS} />)
    chooseProvider('anthropic')
    fireEvent.change(screen.getByLabelText('admin.ai.apiKey'), { target: { value: 'sk-test-key' } })
    fireEvent.change(screen.getByLabelText('admin.ai.maxConcurrency'), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: 'admin.ai.save' }))

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('admin.ai.maxConcurrencyRange'))
    expect(state.updateMutateAsync).not.toHaveBeenCalled()
  })

  it('loads model suggestions after leaving the API key field, once, with a loading indicator', async () => {
    let resolveList!: (value: AiModelsResult) => void
    state.listModelsFn = vi.fn().mockImplementation(() => new Promise<AiModelsResult>((resolve) => { resolveList = resolve }))
    render(<AiCategorizationSection settings={DEFAULT_SETTINGS} />)
    chooseProvider('anthropic')

    // Without a key, nothing is asked of Anthropic.
    fireEvent.blur(screen.getByLabelText('admin.ai.baseUrl'))
    expect(state.listModelsFn).not.toHaveBeenCalled()

    const apiKeyInput = screen.getByLabelText('admin.ai.apiKey')
    fireEvent.change(apiKeyInput, { target: { value: 'sk-test-key' } })
    fireEvent.blur(apiKeyInput)
    fireEvent.blur(screen.getByLabelText('admin.ai.baseUrl'))
    expect(state.listModelsFn).toHaveBeenCalledTimes(1)
    expect(state.listModelsFn).toHaveBeenCalledWith({ provider: 'anthropic', baseUrl: 'https://api.anthropic.com', apiKey: 'sk-test-key' })
    expect(screen.getByRole('status')).toHaveTextContent('admin.ai.modelsLoading')

    resolveList({ ok: true, models: ['claude-haiku-4-5', 'claude-sonnet-4-5'] })
    await waitFor(() => expect(datalistValues()).toEqual(['claude-haiku-4-5', 'claude-sonnet-4-5']))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('loads model suggestions immediately after choosing ollama', async () => {
    state.listModelsFn = vi.fn().mockResolvedValue({ ok: true, models: ['qwen3:0.6b', 'llama3.2:3b'] })
    render(<AiCategorizationSection settings={DEFAULT_SETTINGS} />)
    chooseProvider('ollama')

    await waitFor(() => expect(datalistValues()).toEqual(['qwen3:0.6b', 'llama3.2:3b']))
    expect(state.listModelsFn).toHaveBeenCalledWith({ provider: 'ollama', baseUrl: 'http://ollama:11434', apiKey: '' })
  })

  it('loads suggestions with the kept key when the model field is reached, only for the saved origin', async () => {
    render(<AiCategorizationSection settings={{ provider: 'anthropic', model: 'claude-custom-snapshot', baseUrl: '', apiKeyPresent: true, maxConcurrency: 8 }} />)

    fireEvent.focus(screen.getByLabelText('admin.ai.model'))
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument())
    expect(state.listModelsFn).toHaveBeenCalledWith({ provider: 'anthropic', baseUrl: 'https://api.anthropic.com', apiKey: '' })
    expect(screen.getByLabelText('admin.ai.model')).toHaveValue('claude-custom-snapshot')

    state.listModelsFn.mockClear()
    const baseUrlInput = screen.getByLabelText('admin.ai.baseUrl')
    fireEvent.change(baseUrlInput, { target: { value: 'https://other.example.com/v1' } })
    fireEvent.blur(baseUrlInput)
    expect(state.listModelsFn).not.toHaveBeenCalled()
  })

  it('shows a muted hint and keeps the model editable when model listing fails', async () => {
    state.listModelsFn = vi.fn().mockResolvedValue({ ok: false, message: 'Unauthorized', models: [] })
    render(<AiCategorizationSection settings={DEFAULT_SETTINGS} />)
    chooseProvider('anthropic')

    const apiKeyInput = screen.getByLabelText('admin.ai.apiKey')
    fireEvent.change(apiKeyInput, { target: { value: 'sk-bad-key' } })
    fireEvent.blur(apiKeyInput)

    await waitFor(() => expect(screen.getByText('admin.ai.modelsLoadFailed')).toBeInTheDocument())
    const modelInput = screen.getByLabelText('admin.ai.model')
    expect(modelInput).toHaveAttribute('aria-describedby', 'admin-ai-models-error')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    fireEvent.change(modelInput, { target: { value: 'my-manual-model' } })
    expect(modelInput).toHaveValue('my-manual-model')
  })

  it('keeps unsaved edits when the settings refetch', () => {
    const settings = { provider: 'openai', model: 'gpt-4o-mini', baseUrl: '', apiKeyPresent: true, maxConcurrency: 8 }
    const { rerender } = render(<AiCategorizationSection settings={settings} />)
    fireEvent.change(screen.getByLabelText('admin.ai.model'), { target: { value: 'gpt-draft' } })

    rerender(<AiCategorizationSection settings={{ ...settings, model: 'gpt-from-server' }} />)
    expect(screen.getByLabelText('admin.ai.model')).toHaveValue('gpt-draft')
  })
})
