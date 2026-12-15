import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/stores/app-store'
import { AMOUNT_MASK } from '@/lib/money'
import type { Account } from '@/types/api'

const hooks = vi.hoisted(() => ({
  useAccount: vi.fn(),
  useAccountHistory: vi.fn(),
  useHoldingsWithLivePrices: vi.fn(),
  useAccountPositions: vi.fn(),
  useAccountTransactions: vi.fn(),
  useAddTransaction: vi.fn(),
  useDeleteTransaction: vi.fn(),
  useUpdateTransaction: vi.fn(),
  useUpdateHolding: vi.fn(),
  useDeleteHolding: vi.fn(),
  useImportTRTransactions: vi.fn(),
  useHistory: vi.fn(),
  useSavingsSuggestions: vi.fn(),
  useCategories: vi.fn(),
  useCategorize: vi.fn(),
  useMerchantLogoUrl: vi.fn(),
  useLoanSummary: vi.fn(),
  useOwnership: vi.fn(),
  useUpdateOwnership: vi.fn(),
}))

vi.mock('@/features/accounts/hooks', () => ({
  useAccount: hooks.useAccount,
  useAccountHistory: hooks.useAccountHistory,
  useHoldingsWithLivePrices: hooks.useHoldingsWithLivePrices,
  useAccountPositions: hooks.useAccountPositions,
  useAccountTransactions: hooks.useAccountTransactions,
  useAddTransaction: hooks.useAddTransaction,
  useDeleteTransaction: hooks.useDeleteTransaction,
  useUpdateTransaction: hooks.useUpdateTransaction,
  useUpdateHolding: hooks.useUpdateHolding,
  useDeleteHolding: hooks.useDeleteHolding,
  useImportTRTransactions: hooks.useImportTRTransactions,
  useLoanSummary: hooks.useLoanSummary,
  useOwnership: hooks.useOwnership,
  useUpdateOwnership: hooks.useUpdateOwnership,
}))

vi.mock('@/features/history/hooks', () => ({ useHistory: hooks.useHistory }))
vi.mock('@/features/family/hooks', () => ({
  useFamilyMembers: () => ({ data: [] }),
}))
vi.mock('@/features/savings/hooks', () => ({
  useSavingsSuggestions: hooks.useSavingsSuggestions,
  useSetSavingsConfig: () => mutation(),
  useDeleteSavingsConfig: () => mutation(),
  useSavingsInterest: () => ({ data: undefined, isLoading: false }),
}))
vi.mock('@/features/budget/hooks', () => ({
  useCategories: hooks.useCategories,
  useCategorize: hooks.useCategorize,
  useMerchantLogoUrl: hooks.useMerchantLogoUrl,
}))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { label?: string; name?: string }) =>
      opts?.label ? `${opts.label}:` : opts?.name ? `${key}:${opts.name}` : key === 'accounts.perEuroFundBalance' ? 'Fonds euro' : key,
    i18n: { resolvedLanguage: 'fr', language: 'fr' },
  }),
}))

vi.mock('@/components/accounts/PinToDashboardButton', () => ({ PinToDashboardButton: () => null }))
vi.mock('@/components/shared/AccountTypeBadge', () => ({ AccountTypeBadge: () => null }))
vi.mock('@/components/shared/CurrencyDisplay', () => ({
  CurrencyDisplay: ({ value }: { value: number }) => <span>{value}</span>,
}))
vi.mock('@/components/shared/BalanceHistoryChart', () => ({ BalanceHistoryChart: () => null }))
vi.mock('@/components/shared/NetWorthChart', () => ({
  NetWorthChart: ({
    ranges,
    onRangeChange,
  }: {
    ranges?: string[]
    onRangeChange?: (r: '7D' | '1M' | '3M' | 'YTD' | '1Y' | 'ALL') => void
  }) => (
    <div data-testid="account-net-worth-chart" data-ranges={ranges?.join(',') ?? ''}>
      <button type="button" onClick={() => onRangeChange?.('ALL')}>switch-all</button>
    </div>
  ),
}))
vi.mock('@/components/shared/HoldingsTable', () => ({
  HoldingsTable: ({
    holdings,
    onDelete,
  }: {
    holdings: Array<{ ticker: string; name: string | null }>
    onDelete?: (h: { ticker: string; name: string | null }) => void
  }) => (
    <div data-testid="holdings-table">
      {holdings.map((h) => (
        <div key={h.ticker}>
          <button type="button" onClick={() => onDelete?.(h)}>{`delete-${h.ticker}`}</button>
        </div>
      ))}
    </div>
  ),
}))
vi.mock('@/components/shared/PositionsByProduct', () => ({ PositionsByProduct: () => null }))
vi.mock('@/components/shared/RealizedPnlSection', () => ({ RealizedPnlSection: () => null }))
const transactionsListProps = vi.hoisted(() => ({
  last: null as {
    accountProvider?: string | null
    logoUrlFor?: (brandId: number | null | undefined) => string | null
    onCategorize?: (txId: number, categoryId: number) => void
  } | null,
}))
vi.mock('@/components/shared/TransactionsList', () => ({
  TransactionsList: (props: {
    accountProvider?: string | null
    logoUrlFor?: (brandId: number | null | undefined) => string | null
    onCategorize?: (txId: number, categoryId: number) => void
  }) => {
    transactionsListProps.last = props
    return null
  },
}))
vi.mock('@/components/shared/AddTransactionModal', () => ({ AddTransactionModal: () => null }))
// Their own queries are not what these cases are about.
vi.mock('@/components/peer-loan/PeerLoanDetailSection', () => ({ PeerLoanDetailSection: () => null }))
vi.mock('@/components/property/PropertyDetailSection', () => ({ PropertyDetailSection: () => null }))
vi.mock('@/components/property/PropertyValuationChart', () => ({ PropertyValuationChart: () => null }))
vi.mock('@/components/shared/ImportTransactionsModal', () => ({
  ImportTransactionsModal: ({ accountId }: { accountId: number }) => (
    <div data-testid={`import-transactions-modal-${accountId}`} />
  ),
}))
vi.mock('@/components/shared/EditHoldingModal', () => ({ EditHoldingModal: () => null }))
vi.mock('@/components/shared/MonthEndBalanceModal', () => ({ MonthEndBalanceModal: () => null }))

const { AccountDetailPage } = await import('./AccountDetailPage')

const PER_ACCOUNT: Account = {
  id: 42,
  name: 'My PER',
  type: 'PER',
  provider: 'Example insurer',
  currency: 'EUR',
  currentBalance: 9987,
  currentBalanceEur: 9987,
  cashBalance: 1234,
  lastSyncedAt: null,
  isManual: false,
  color: '#000000',
  ticker: null,
  logoUrl: null,
  logoKey: null,
  createdAt: '2026-08-01T00:00:00Z',
  hidden: false,
  listPosition: null,
  listCollapsed: false,
}

function mutation() {
  return { mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }
}

describe('AccountDetailPage PER balance', () => {
  beforeEach(() => {
    hooks.useAccount.mockReturnValue({ data: PER_ACCOUNT, isLoading: false })
    hooks.useAccountHistory.mockReturnValue({ data: [] })
    hooks.useHoldingsWithLivePrices.mockReturnValue({ data: [] })
    hooks.useAccountPositions.mockReturnValue({ data: [] })
    hooks.useAccountTransactions.mockReturnValue({ data: [] })
    hooks.useAddTransaction.mockReturnValue(mutation())
    hooks.useDeleteTransaction.mockReturnValue(mutation())
    hooks.useUpdateTransaction.mockReturnValue(mutation())
    hooks.useUpdateHolding.mockReturnValue(mutation())
    hooks.useDeleteHolding.mockReturnValue(mutation())
    hooks.useImportTRTransactions.mockReturnValue(mutation())
    hooks.useHistory.mockReturnValue({
      data: [{ date: '2026-08-19', total: 9987, invested: null, pnl: null }],
    })
    hooks.useSavingsSuggestions.mockReturnValue({ data: [] })
    hooks.useCategories.mockReturnValue({ data: [] })
    hooks.useCategorize.mockReturnValue(mutation())
    hooks.useMerchantLogoUrl.mockReset().mockReturnValue(() => null)
    transactionsListProps.last = null
  })

  it('renders the euro-fund balance without implying zero PnL when basis is unknown', () => {
    hooks.useHistory.mockReturnValue({
      data: [{ date: '2026-08-19', total: 9987, invested: 10000, pnl: null }],
    })
    const client = new QueryClient()
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/accounts/42']}>
          <Routes>
            <Route path="/accounts/:id" element={<AccountDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    expect(screen.getByText('Fonds euro')).toBeInTheDocument()
    expect(screen.getByText('1234')).toBeInTheDocument()
    expect(screen.queryByText('dashboard.portfolioPerformance')).not.toBeInTheDocument()
    expect(screen.queryByText('0')).not.toBeInTheDocument()
  })

  it('keeps the assurance-vie euro-fund label when a synced insurer contract provider was renamed, not on a manual one', () => {
    const renderAccount = (account: Account) => {
      hooks.useAccount.mockReturnValue({ data: account, isLoading: false })
      return render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter initialEntries={['/accounts/42']}>
            <Routes>
              <Route path="/accounts/:id" element={<AccountDetailPage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      )
    }

    const { unmount } = renderAccount({
      ...PER_ACCOUNT,
      type: 'ASSURANCE_VIE',
      provider: 'Renamed bank',
      isManual: false,
      isInsurerContract: true,
      cashBalance: 350,
    })
    expect(screen.getByText('accounts.lifeEuroFundBalance')).toBeInTheDocument()
    expect(screen.getByText('350')).toBeInTheDocument()
    unmount()

    renderAccount({
      ...PER_ACCOUNT,
      type: 'ASSURANCE_VIE',
      provider: "Caisse d'Epargne",
      isManual: true,
      cashBalance: 350,
    })
    expect(screen.getByText('accounts.cashBalance')).toBeInTheDocument()
    expect(screen.queryByText('accounts.lifeEuroFundBalance')).not.toBeInTheDocument()
  })

  it('shows the insurer-reported contract figures on a synced assurance-vie', () => {
    hooks.useAccount.mockReturnValue({
      data: {
        ...PER_ACCOUNT,
        type: 'ASSURANCE_VIE',
        provider: 'CORUM',
        cashBalance: null,
        openedAt: '2020-03-12',
        contract: { paidInEur: 10200, netInvestedEur: 9000, scheduledPaymentEur: 150, scheduledPaymentCadence: 'MONTHLY' },
      } satisfies Account,
      isLoading: false,
    })
    const client = new QueryClient()
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/accounts/42']}>
          <Routes>
            <Route path="/accounts/:id" element={<AccountDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    expect(screen.getByText('accounts.lifeContract.title')).toBeInTheDocument()
    expect(screen.getByText('accounts.lifeContract.taxAdvantageFrom')).toBeInTheDocument()
    expect(screen.getByText('accounts.lifeContract.scheduledPayment')).toBeInTheDocument()
    // The ledger knows its account is CORUM's, so it can label the contract's payments.
    expect(transactionsListProps.last?.accountProvider).toBe('CORUM')
  })

  it('leaves the contract section off an account without contract figures', () => {
    const client = new QueryClient()
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/accounts/42']}>
          <Routes>
            <Route path="/accounts/:id" element={<AccountDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    expect(screen.queryByText('accounts.lifeContract.title')).not.toBeInTheDocument()
  })

  it('draws the deposit-ceiling gauge of a PEA jeune from its invested capital', () => {
    hooks.useAccount.mockReturnValue({
      data: { ...PER_ACCOUNT, type: 'PEA', cashBalance: null, depositCeiling: 20000, investedEur: 4000 } satisfies Account,
      isLoading: false,
    })
    hooks.useHistory.mockReturnValue({
      data: [{ date: '2026-08-19', total: 9987, invested: 5000, pnl: 4987 }],
    })
    const client = new QueryClient()
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/accounts/42']}>
          <Routes>
            <Route path="/accounts/:id" element={<AccountDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    // 5 000 € of the 20 000 € ceiling: the page's own "Capital investi" wins over the list figure.
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuenow', '25')
    expect(screen.getByText('accounts.ceiling.deposits')).toBeInTheDocument()
  })

  it('forwards logoUrlFor from useMerchantLogoUrl to TransactionsList', () => {
    const logoUrlFor = (brandId: number | null | undefined) =>
      brandId != null ? `/api/merchants/${brandId}/logo` : null
    hooks.useMerchantLogoUrl.mockReturnValue(logoUrlFor)

    const client = new QueryClient()
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/accounts/42']}>
          <Routes>
            <Route path="/accounts/:id" element={<AccountDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    expect(hooks.useMerchantLogoUrl).toHaveBeenCalledTimes(1)
    expect(transactionsListProps.last?.logoUrlFor).toBe(logoUrlFor)
    expect(transactionsListProps.last?.logoUrlFor?.(17)).toBe('/api/merchants/17/logo')
  })

  it('leaves the refresh after categorizing to the hook', () => {
    const categorize = mutation()
    hooks.useCategorize.mockReturnValue(categorize)
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/accounts/42']}>
          <Routes>
            <Route path="/accounts/:id" element={<AccountDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    transactionsListProps.last?.onCategorize?.(7, 3)
    // No caller-side onSuccess: the hook already invalidates the transactions.
    expect(categorize.mutate.mock.calls).toEqual([[{ id: 7, data: { categoryId: 3, createRule: false } }]])
  })
})

const LOAN_ACCOUNT: Account = {
  ...PER_ACCOUNT,
  id: 7,
  name: 'Mortgage',
  type: 'LOAN',
  isOwner: true,
}

const LOAN_OWNERSHIP = {
  shares: [
    { memberId: 1, displayName: 'Alice', avatarColor: '#6366f1', sharePercent: 50, isOwner: true },
  ],
  totalAssigned: 50,
  unassigned: 50,
}

function renderLoanPage() {
  const client = new QueryClient()
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/accounts/7']}>
        <Routes>
          <Route path="/accounts/:id" element={<AccountDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('AccountDetailPage card statement', () => {
  beforeEach(() => {
    hooks.useAccountHistory.mockReturnValue({ data: [] })
    hooks.useHoldingsWithLivePrices.mockReturnValue({ data: [] })
    hooks.useAccountPositions.mockReturnValue({ data: [] })
    hooks.useAccountTransactions.mockReturnValue({ data: [] })
    hooks.useAddTransaction.mockReturnValue(mutation())
    hooks.useDeleteTransaction.mockReturnValue(mutation())
    hooks.useUpdateTransaction.mockReturnValue(mutation())
    hooks.useUpdateHolding.mockReturnValue(mutation())
    hooks.useDeleteHolding.mockReturnValue(mutation())
    hooks.useImportTRTransactions.mockReturnValue(mutation())
    hooks.useHistory.mockReturnValue({ data: [] })
    hooks.useSavingsSuggestions.mockReturnValue({ data: [] })
    hooks.useCategories.mockReturnValue({ data: [] })
    hooks.useCategorize.mockReturnValue(mutation())
    hooks.useMerchantLogoUrl.mockReset().mockReturnValue(() => null)
  })

  const card = (cardNature: Account['cardNature'], paymentDueDate: string): Account => ({
    ...PER_ACCOUNT,
    type: 'CREDIT_CARD',
    name: 'Card',
    currentBalance: 0,
    currentBalanceEur: 0,
    cashBalance: null,
    cardNature,
    paymentDueAmount: 120,
    paymentDueDate,
  })

  const renderCard = (account: Account) => {
    hooks.useAccount.mockReturnValue({ data: account, isLoading: false })
    return render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/accounts/42']}>
          <Routes>
            <Route path="/accounts/:id" element={<AccountDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    )
  }

  it('calls a deferred-debit statement already debited the last statement', () => {
    renderCard(card('DEFERRED_DEBIT', '2000-01-01'))
    expect(screen.getByText('accounts.amex.lastStatement')).toBeInTheDocument()
    expect(screen.getByText('accounts.amex.debitedOn')).toBeInTheDocument()
  })

  it('keeps an amount due on a deferred-debit statement still to come', () => {
    renderCard(card('DEFERRED_DEBIT', '2999-01-01'))
    expect(screen.getByText('accounts.amex.amountDue')).toBeInTheDocument()
  })

  it('keeps an amount due on another card whose due date has passed', () => {
    renderCard(card('CREDIT', '2000-01-01'))
    expect(screen.getByText('accounts.amex.amountDue')).toBeInTheDocument()
  })
})

describe('AccountDetailPage loan ownership editor', () => {
  beforeEach(() => {
    hooks.useAccount.mockReturnValue({ data: LOAN_ACCOUNT, isLoading: false })
    hooks.useAccountHistory.mockReturnValue({ data: [] })
    hooks.useHoldingsWithLivePrices.mockReturnValue({ data: [] })
    hooks.useAccountPositions.mockReturnValue({ data: [] })
    hooks.useAccountTransactions.mockReturnValue({ data: [] })
    hooks.useAddTransaction.mockReturnValue(mutation())
    hooks.useDeleteTransaction.mockReturnValue(mutation())
    hooks.useUpdateTransaction.mockReturnValue(mutation())
    hooks.useUpdateHolding.mockReturnValue(mutation())
    hooks.useDeleteHolding.mockReturnValue(mutation())
    hooks.useImportTRTransactions.mockReturnValue(mutation())
    hooks.useHistory.mockReturnValue({ data: [] })
    hooks.useSavingsSuggestions.mockReturnValue({ data: [] })
    hooks.useCategories.mockReturnValue({ data: [] })
    hooks.useCategorize.mockReturnValue(mutation())
    hooks.useMerchantLogoUrl.mockReset().mockReturnValue(() => null)
    // No debt details: the summary call answers 404 (issue #550).
    hooks.useLoanSummary.mockReturnValue({ data: undefined, isLoading: false, isError: true })
    hooks.useOwnership.mockReturnValue({ data: LOAN_OWNERSHIP, isLoading: false })
    hooks.useUpdateOwnership.mockReturnValue({ mutate: vi.fn(), isPending: false, isError: false })
  })

  it('still renders the editor for an owner when the debt details fail', () => {
    renderLoanPage()

    expect(hooks.useOwnership).toHaveBeenCalledWith(7)
    expect(screen.getByText('property.ownership.title')).toBeInTheDocument()
    expect(screen.getByText('Alice')).toBeInTheDocument()
    expect(screen.getByText('common.save')).toBeInTheDocument()
  })

  it('renders the editor read-only for a co-owner when the debt details fail', () => {
    hooks.useAccount.mockReturnValue({ data: { ...LOAN_ACCOUNT, isOwner: false }, isLoading: false })
    renderLoanPage()

    expect(screen.getByText('property.ownership.title')).toBeInTheDocument()
    expect(screen.queryByText('common.save')).not.toBeInTheDocument()
  })
})

describe('AccountDetailPage savings tab query param', () => {
  const SAVINGS_ACCOUNT: Account = {
    ...PER_ACCOUNT,
    id: 99,
    name: 'Livret A',
    type: 'SAVINGS',
  }

  beforeEach(() => {
    hooks.useAccount.mockReturnValue({ data: SAVINGS_ACCOUNT, isLoading: false })
    hooks.useAccountHistory.mockReturnValue({ data: [] })
    hooks.useHoldingsWithLivePrices.mockReturnValue({ data: [] })
    hooks.useAccountPositions.mockReturnValue({ data: [] })
    hooks.useAccountTransactions.mockReturnValue({ data: [] })
    hooks.useAddTransaction.mockReturnValue(mutation())
    hooks.useDeleteTransaction.mockReturnValue(mutation())
    hooks.useUpdateTransaction.mockReturnValue(mutation())
    hooks.useUpdateHolding.mockReturnValue(mutation())
    hooks.useDeleteHolding.mockReturnValue(mutation())
    hooks.useImportTRTransactions.mockReturnValue(mutation())
    hooks.useHistory.mockReturnValue({ data: [] })
    hooks.useSavingsSuggestions.mockReturnValue({ data: [] })
    hooks.useCategories.mockReturnValue({ data: [] })
    hooks.useCategorize.mockReturnValue(mutation())
    hooks.useMerchantLogoUrl.mockReset().mockReturnValue(() => null)
    transactionsListProps.last = null
  })

  it('opens directly on the savings configuration tab when ?tab=config is present', () => {
    const client = new QueryClient()
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/accounts/99?tab=config']}>
          <Routes>
            <Route path="/accounts/:id" element={<AccountDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    expect(screen.getByRole('tab', { name: 'savings.configSection' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'accounts.tabOverview' })).toHaveAttribute('aria-selected', 'false')
  })

  it('defaults to the overview tab when no tab query param is provided', () => {
    const client = new QueryClient()
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/accounts/99']}>
          <Routes>
            <Route path="/accounts/:id" element={<AccountDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    expect(screen.getByRole('tab', { name: 'accounts.tabOverview' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'savings.configSection' })).toHaveAttribute('aria-selected', 'false')
  })
})

describe('AccountDetailPage CSV import eligibility', () => {
  beforeEach(() => {
    hooks.useAccountHistory.mockReturnValue({ data: [] })
    hooks.useHoldingsWithLivePrices.mockReturnValue({ data: [] })
    hooks.useAccountPositions.mockReturnValue({ data: [] })
    hooks.useAccountTransactions.mockReturnValue({ data: [] })
    hooks.useAddTransaction.mockReturnValue(mutation())
    hooks.useDeleteTransaction.mockReturnValue(mutation())
    hooks.useUpdateTransaction.mockReturnValue(mutation())
    hooks.useUpdateHolding.mockReturnValue(mutation())
    hooks.useDeleteHolding.mockReturnValue(mutation())
    hooks.useImportTRTransactions.mockReturnValue(mutation())
    hooks.useHistory.mockReturnValue({ data: [] })
    hooks.useSavingsSuggestions.mockReturnValue({ data: [] })
    hooks.useCategories.mockReturnValue({ data: [] })
    hooks.useCategorize.mockReturnValue(mutation())
    hooks.useMerchantLogoUrl.mockReset().mockReturnValue(() => null)
    hooks.useLoanSummary.mockReturnValue({ data: undefined, isLoading: false, isError: true })
    hooks.useOwnership.mockReturnValue({ data: LOAN_OWNERSHIP, isLoading: false })
    hooks.useUpdateOwnership.mockReturnValue({ mutate: vi.fn(), isPending: false, isError: false })
  })

  function renderAccount(account: Account) {
    hooks.useAccount.mockReturnValue({ data: account, isLoading: false })
    const client = new QueryClient()
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/accounts/${account.id}`]}>
          <Routes>
            <Route path="/accounts/:id" element={<AccountDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }

  it.each([
    ['LOAN', { ...LOAN_ACCOUNT, id: 7, type: 'LOAN' as const, isManual: true }],
    ['PEER_LOAN', { ...LOAN_ACCOUNT, id: 8, name: 'Loan to friend', type: 'PEER_LOAN' as const, isManual: true }],
    ['synced investment account', { ...PER_ACCOUNT, id: 42, type: 'PER' as const, isManual: false }],
  ])('does not mount ImportTransactionsModal for %s', (_label, account) => {
    renderAccount(account)
    expect(screen.queryByTestId(`import-transactions-modal-${account.id}`)).not.toBeInTheDocument()
  })

  it.each([
    ['synced CHECKING', { ...PER_ACCOUNT, id: 10, type: 'CHECKING' as const, isManual: false }],
    ['manual PER', { ...PER_ACCOUNT, id: 11, type: 'PER' as const, isManual: true }],
  ])('mounts ImportTransactionsModal for %s', (_label, account) => {
    renderAccount(account)
    expect(screen.getByTestId(`import-transactions-modal-${account.id}`)).toBeInTheDocument()
  })
})

describe('AccountDetailPage holdings and route-id query gating', () => {
  beforeEach(() => {
    hooks.useAccount.mockReset()
    hooks.useAccountHistory.mockReset().mockReturnValue({ data: [] })
    hooks.useHoldingsWithLivePrices.mockReset().mockReturnValue({ data: [] })
    hooks.useAccountPositions.mockReset().mockReturnValue({ data: [] })
    hooks.useAccountTransactions.mockReset().mockReturnValue({ data: [] })
    hooks.useAddTransaction.mockReturnValue(mutation())
    hooks.useDeleteTransaction.mockReturnValue(mutation())
    hooks.useUpdateTransaction.mockReturnValue(mutation())
    hooks.useUpdateHolding.mockReturnValue(mutation())
    hooks.useDeleteHolding.mockReturnValue(mutation())
    hooks.useImportTRTransactions.mockReturnValue(mutation())
    hooks.useHistory.mockReset().mockReturnValue({ data: [] })
    hooks.useSavingsSuggestions.mockReturnValue({ data: [] })
    hooks.useCategories.mockReturnValue({ data: [] })
    hooks.useCategorize.mockReturnValue(mutation())
    hooks.useMerchantLogoUrl.mockReset().mockReturnValue(() => null)
    hooks.useLoanSummary.mockReturnValue({ data: undefined, isLoading: false, isError: false })
    hooks.useOwnership.mockReturnValue({ data: undefined, isLoading: false })
    hooks.useUpdateOwnership.mockReturnValue({ mutate: vi.fn(), isPending: false, isError: false })
  })

  function renderPath(path: string) {
    const client = new QueryClient()
    return render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/accounts/:id" element={<AccountDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }

  it.each(['CHECKING', 'SAVINGS', 'LOAN', 'REAL_ESTATE'] as const)(
    'disables holdings polling and positions queries on non-holding %s accounts',
    (type) => {
      hooks.useAccount.mockReturnValue({
        data: { ...PER_ACCOUNT, id: 15, type },
        isLoading: false,
      })

      renderPath('/accounts/15')

      expect(hooks.useHoldingsWithLivePrices).toHaveBeenCalledWith(15, false)
      expect(hooks.useAccountPositions).toHaveBeenCalledWith(15, false)
    },
  )

  it.each(['PER', 'PEA', 'CRYPTO'] as const)(
    'enables holdings and positions queries on holding %s accounts',
    (type) => {
      hooks.useAccount.mockReturnValue({
        data: { ...PER_ACCOUNT, id: 42, type },
        isLoading: false,
      })

      renderPath('/accounts/42')

      expect(hooks.useHoldingsWithLivePrices).toHaveBeenCalledWith(42, true)
      expect(hooks.useAccountPositions).toHaveBeenCalledWith(42, true)
    },
  )

  it('disables holdings, positions and history queries on an invalid route id', () => {
    hooks.useAccount.mockReturnValue({ data: undefined, isLoading: false, isError: false, refetch: vi.fn() })

    renderPath('/accounts/invalid')

    expect(hooks.useHoldingsWithLivePrices).toHaveBeenCalledWith(Number.NaN, false)
    expect(hooks.useAccountPositions).toHaveBeenCalledWith(Number.NaN, false)
    expect(hooks.useHistory).toHaveBeenCalledWith([], 12)
    expect(screen.getByText('common.notFound')).toBeInTheDocument()
  })

  it('hides holding write actions for co-owners who do not own the account', () => {
    hooks.useAccount.mockReturnValue({
      data: { ...PER_ACCOUNT, id: 42, type: 'PEA', name: 'Shared PEA', isOwner: false },
      isLoading: false,
    })
    hooks.useHoldingsWithLivePrices.mockReturnValue({
      data: [{
        ticker: 'CW8',
        name: 'Amundi MSCI World',
        logoUrl: null,
        quantity: 2,
        averageBuyIn: 450,
        currentPrice: 500,
        quoteCurrency: 'EUR',
        currentValueEur: 1000,
        costBasisEur: 900,
        pnlEur: 100,
        pnlPercent: 11.1,
        priceUpdatedAt: '2026-01-14T08:00:00Z',
        priceAsOf: null,
        priceStale: false,
      }],
    })

    const mutateAsync = vi.fn()
    hooks.useDeleteHolding.mockReturnValue({ mutate: vi.fn(), mutateAsync, isPending: false })
    renderPath('/accounts/42')

    fireEvent.click(screen.getByRole('button', { name: 'delete-CW8' }))
    expect(mutateAsync).not.toHaveBeenCalled()
    expect(hooks.useDeleteHolding.mock.results.at(-1)?.value.mutate).not.toHaveBeenCalled()
  })

  it('masks credit card reward points when privacy mode hides amounts', () => {
    try {
      useAppStore.getState().setHideAmounts(true)
      hooks.useAccount.mockReturnValue({
        data: {
          ...PER_ACCOUNT,
          type: 'CREDIT_CARD',
          name: 'Gold Card',
          rewardPoints: 14500,
          rewardUnit: 'POINTS',
        },
        isLoading: false,
      })
      renderPath('/accounts/42')

      const label = screen.getByText('accounts.amex.miles')
      const valueEl = label.nextElementSibling
      expect(valueEl?.textContent).toBe(AMOUNT_MASK)
      expect(valueEl?.textContent).not.toMatch(/\d/)
    } finally {
      cleanup()
      useAppStore.getState().setHideAmounts(false)
    }
  })

  it('omits 24H from account history chart ranges and fetches 1200 months when switching to ALL', () => {
    hooks.useAccount.mockReturnValue({ data: PER_ACCOUNT, isLoading: false })
    hooks.useHistory.mockReturnValue({
      data: [
        { date: '2025-01-01', total: 8000, invested: 7000, pnl: 1000 },
        { date: '2026-01-01', total: 9987, invested: 8000, pnl: 1987 },
      ],
    })
    renderPath('/accounts/42')

    const chart = screen.getByTestId('account-net-worth-chart')
    expect(chart.getAttribute('data-ranges')).not.toContain('24H')
    expect(hooks.useHistory).toHaveBeenCalledWith([42], 12)

    fireEvent.click(screen.getByRole('button', { name: 'switch-all' }))
    expect(hooks.useHistory).toHaveBeenCalledWith([42], 1200)
  })
})
