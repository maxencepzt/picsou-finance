import '@testing-library/jest-dom/vitest'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Budget } from '@/types/api'

const deleteMutateAsync = vi.fn()
const budgetsData: Budget[] = [
  {
    id: 1,
    categoryId: 10,
    categoryName: 'Abonnements',
    categoryKind: 'EXPENSE',
    categoryColor: '#6366f1',
    categoryIcon: null,
    monthlyLimit: 100,
    spent: 120,
    remaining: -20,
    percent: 120,
    overBudget: true,
    rollup: false,
    cycleStart: '2026-11-01',
    cycleEnd: '2026-11-30',
  },
]

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && 'name' in opts ? `${key}:${String(opts.name)}` : key,
    i18n: { resolvedLanguage: 'fr', language: 'fr' },
  }),
}))

vi.mock('@/hooks/use-money', () => ({
  useMoney: () => ({ amount: (v: number) => `${v} EUR` }),
}))

vi.mock('@/components/shared/CurrencyDisplay', () => ({
  CurrencyDisplay: ({ value }: { value: number }) => <span>{value} EUR</span>,
}))

vi.mock('@/features/budget/hooks', () => ({
  useBudgets: () => ({ data: budgetsData, isLoading: false, isError: false, refetch: vi.fn() }),
  useCategories: () => ({
    data: [{ id: 10, name: 'Abonnements', kind: 'EXPENSE', archived: false }],
  }),
  useCreateBudget: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  useUpdateBudget: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  useDeleteBudget: () => ({ mutateAsync: deleteMutateAsync, isPending: false }),
}))

const { EnvelopesTab } = await import('./EnvelopesTab')

function renderTab() {
  return render(<EnvelopesTab />)
}

function openEdit() {
  fireEvent.click(screen.getByRole('button', { name: 'budget.a11y.edit:Abonnements' }))
}

describe('EnvelopesTab', () => {
  it('confirms a deletion before calling the API', async () => {
    deleteMutateAsync.mockReset().mockResolvedValue(undefined)
    renderTab()

    fireEvent.click(screen.getByRole('button', { name: 'budget.a11y.delete:Abonnements' }))
    expect(deleteMutateAsync).not.toHaveBeenCalled()
    expect(screen.getByText('budget.envelope.deleteTitle')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'common.delete' }))
    await waitFor(() => expect(deleteMutateAsync).toHaveBeenCalledWith(1))
  })

  it('shows the API error inside the confirmation when a deletion fails', async () => {
    deleteMutateAsync.mockReset().mockRejectedValue(new Error('boom'))
    renderTab()

    fireEvent.click(screen.getByRole('button', { name: 'budget.a11y.delete:Abonnements' }))
    fireEvent.click(screen.getByRole('button', { name: 'common.delete' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.getByText('budget.envelope.deleteTitle')).toBeInTheDocument()
  })

  it('blocks non-finite or zero envelope limits from submitting', () => {
    renderTab()
    openEdit()

    const input = screen.getByLabelText('budget.envelope.monthlyLimit')
    const save = screen.getByRole('button', { name: 'common.save' })

    fireEvent.change(input, { target: { value: '.' } })
    expect(save).toBeDisabled()

    fireEvent.change(input, { target: { value: '0' } })
    expect(save).toBeDisabled()

    fireEvent.change(input, { target: { value: '250,5' } })
    expect(save).toBeEnabled()
  })
})
