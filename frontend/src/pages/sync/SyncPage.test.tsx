import '@testing-library/jest-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

// The connection statuses never answer: these tests are about which view opens, not about rows.
vi.mock('@/lib/api-client', () => ({ api: { get: () => new Promise(() => {}) } }))

vi.mock('@/components/shared/PageHeader', () => ({
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}))

vi.mock('./LouveTab', () => ({ LouveTab: () => <div>louve-panel</div> }))
vi.mock('./BankSyncTab', () => ({ BankSyncTab: () => <div>banks-panel</div> }))
vi.mock('./YomoniTab', () => ({ YomoniTab: () => <div>yomoni-panel</div> }))
vi.mock('./PremiereBriqueTab', () => ({ PremiereBriqueTab: () => <div>premiere-brique-panel</div> }))
const ibkrTabLoaded = vi.hoisted(() => vi.fn())
vi.mock('./IbkrTab', () => {
  ibkrTabLoaded()
  return { IbkrTab: () => <div>ibkr-panel</div> }
})

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

const { SyncPage } = await import('./SyncPage')

function renderAt(entry: string) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/sync" element={<SyncPage />} />
          <Route path="/sync/louve/callback" element={<SyncPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('SyncPage Louve Invest entry points', () => {
  it('opens the Louve Invest panel on its OAuth callback path', async () => {
    renderAt('/sync/louve/callback?code=c&state=s&iss=i')
    expect(await screen.findByText('louve-panel')).toBeInTheDocument()
    expect(screen.queryByText('banks-panel')).not.toBeInTheDocument()
  })

  it('opens the Louve Invest panel from ?tab=louve, as the sync-all reconnect link does', async () => {
    renderAt('/sync?tab=louve')
    expect(await screen.findByText('louve-panel')).toBeInTheDocument()
  })

  it('lists Louve Invest in the catalog and opens its view from the tile', async () => {
    renderAt('/sync')
    expect(screen.queryByText('louve-panel')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^sync\.louve\.title/ }))
    expect(await screen.findByText('louve-panel')).toBeInTheDocument()
  })
})

describe('SyncPage provider views', () => {
  it('loads a panel module only when its view opens', async () => {
    renderAt('/sync')
    expect(ibkrTabLoaded).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /^sync\.ibkr\.title/ }))
    expect(await screen.findByText('ibkr-panel')).toBeInTheDocument()
    expect(ibkrTabLoaded).toHaveBeenCalledOnce()
  })

  it.each(['ibkr', 'IBKR', 'boursorama', 'transferwise'])('finds a provider by its alias "%s"', (query) => {
    renderAt('/sync')
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: query } })
    const expected = { ibkr: 'ibkr', IBKR: 'ibkr', boursorama: 'bourso', transferwise: 'wise' }[query]
    expect(screen.getByRole('button', { name: new RegExp(`^sync\\.${expected}\\.title`) })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^sync\.degiro\.title/ })).not.toBeInTheDocument()
  })

  it.each([['yomoni', 'yomoni-panel'], ['premiere-brique', 'premiere-brique-panel']])(
    'opens the %s view from ?tab=',
    async (key, panel) => {
      renderAt(`/sync?tab=${key}`)
      expect(await screen.findByText(panel)).toBeInTheDocument()
    },
  )
})
