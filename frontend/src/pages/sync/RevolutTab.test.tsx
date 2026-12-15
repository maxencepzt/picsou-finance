import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
})

const { apiGet, apiPost, apiDelete } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiDelete: vi.fn(),
}))

vi.mock('@/lib/api-client', () => ({
  api: { get: apiGet, post: apiPost, delete: apiDelete },
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

const { RevolutTab } = await import('./RevolutTab')

const DISCONNECTED = {
  connected: false,
  remembered: false,
  lastSyncedAt: null,
}

function renderTab() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  }
  return render(<RevolutTab />, { wrapper: Wrapper })
}

describe('RevolutTab', () => {
  beforeEach(() => {
    apiGet.mockReset()
    apiPost.mockReset()
    apiDelete.mockReset()
    apiGet.mockResolvedValue({ data: DISCONNECTED })
  })

  it('shows the phone and passcode form in Web/Docker mode', async () => {
    renderTab()
    expect(await screen.findByLabelText(/sync\.revolut\.phone/)).toBeInTheDocument()
    const passcode = screen.getByLabelText(/sync\.revolut\.passcode/)
    expect(passcode).toBeInTheDocument()
    expect(passcode).toHaveAttribute('type', 'password')
    expect(passcode).toHaveAttribute('inputmode', 'numeric')
    fireEvent.change(passcode, { target: { value: '00x12' } })
    expect(passcode).toHaveValue('0012')
    expect(screen.queryByText('sync.revolut.webview.connect')).toBeNull()
  })

  it('shows why forgetting a remembered session failed', async () => {
    apiGet.mockResolvedValue({ data: { ...DISCONNECTED, connected: true, remembered: true } })
    apiDelete.mockRejectedValueOnce({ response: { status: 500, data: { detail: 'Forget failed' } } })
    renderTab()

    fireEvent.click(await screen.findByRole('button', { name: 'sync.revolut.forget' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'sync.revolut.forget' }))

    await waitFor(() => expect(apiDelete).toHaveBeenCalled())
    expect(await screen.findByText('common.errors.serverError')).toBeInTheDocument()
  })
})
