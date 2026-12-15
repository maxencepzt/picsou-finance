import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Account, GoalProgress } from '@/types/api'
import type { AllocationDraft } from './plan-math'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { name?: string }) => (opts?.name ? `${key}:${opts.name}` : key),
    i18n: { resolvedLanguage: 'en', language: 'en' },
  }),
}))

const plan: GoalProgress = {
  id: 1,
  name: 'PEA plan',
  type: 'RECURRING_INVESTMENT',
  createdAt: '2026-01-01T00:00:00Z',
  historyStartMonth: null,
  accounts: [{ id: 2, name: 'PEA', color: '#1' } as Account],
  currentTotal: 1000,
  targetAmount: null,
  deadline: null,
  percentComplete: null,
  monthlyNeeded: null,
  avgMonthlyContribution: null,
  surplus: null,
  monthsLeft: 0,
  isOnTrack: true,
  monthlyAmount: 200,
  expectedReturn: null,
  startDate: null,
  endDate: null,
  allocations: [],
}

const savingsGoal: GoalProgress = {
  ...plan,
  id: 5,
  name: 'New car',
  type: 'SAVINGS_TARGET',
  accounts: [],
  targetAmount: 10000,
  deadline: '2027-12-31',
  percentComplete: 10,
  monthlyNeeded: 600,
  monthsLeft: 15,
  isOnTrack: false,
  monthlyAmount: null,
}

// Dates far from any real "today", so the plan statuses below hold whatever day the suite runs.
const runningPlan: GoalProgress = { ...plan, id: 3, name: 'Monthly ETF', startDate: '2000-01-01', endDate: '2999-12-01' }
const endedPlan: GoalProgress = { ...plan, id: 4, name: 'Old PEA plan', startDate: '2019-11-29', endDate: '2019-11-30' }

const defaultAccounts = [{ id: 2, name: 'PEA Synthetic', type: 'PEA', color: '#6366f1', currentBalanceEur: 5000 }]

const goalsData = vi.fn<() => GoalProgress[]>()
const useAccounts = vi.fn<() => { data: typeof defaultAccounts | undefined }>()
const allocationPicker = vi.fn()
const mutation = { mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }
vi.mock('@/features/goals/hooks', () => ({
  useGoals: () => ({ data: goalsData(), isLoading: false, isError: false, refetch: vi.fn() }),
  useCreateGoal: () => mutation,
  useUpdateGoal: () => mutation,
  useDeleteGoal: () => mutation,
  useGoalHistory: () => ({ data: undefined }),
}))
vi.mock('@/features/accounts/hooks', () => ({ useAccounts: () => useAccounts() }))
vi.mock('@/features/profile/hooks', () => ({ useMemberProfile: () => ({ data: undefined, isPending: false }) }))
vi.mock('./SavingsRateCard', () => ({ SavingsRateCard: () => null }))
vi.mock('./GoalDetailModal', () => ({ GoalDetailModal: () => null }))
vi.mock('./RecurringPlanStats', () => ({ RecurringPlanStats: () => null }))
// jsdom has no matchMedia; the date fields' touch check is not what this test is about.
vi.mock('@/hooks/use-touch-device', () => ({ useIsTouchDevice: () => false }))
// The picker's own rendering is covered by AllocationPicker.test; here it only hands lines back.
vi.mock('./AllocationPicker', () => ({
  AllocationPicker: (props: { accountId: number | null; onChange: (next: AllocationDraft[]) => void }) => {
    allocationPicker(props)
    return (
      <>
        <button type="button" onClick={() => props.onChange([{ ticker: 'CW8', amount: '' }])}>tick</button>
        <button type="button" onClick={() => props.onChange([{ ticker: 'CW8', amount: '100' }])}>fill</button>
      </>
    )
  },
}))

const { GoalsPage } = await import('./GoalsPage')

beforeEach(() => {
  useAccounts.mockReturnValue({ data: defaultAccounts })
  goalsData.mockReturnValue([plan])
  allocationPicker.mockClear()
  mutation.mutateAsync.mockReset()
})

describe('GoalsPage plan form', () => {
  it('refuses to save a ticked holding with no amount instead of silently dropping it', () => {
    render(<MemoryRouter><GoalsPage /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'common.edit' }))
    const save = screen.getByRole('button', { name: 'common.save' })
    expect(save).toBeEnabled()

    fireEvent.click(screen.getByRole('button', { name: 'tick' }))
    expect(save).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'fill' }))
    expect(save).toBeEnabled()
  })

  it('opens a prefilled recurring investment creation dialog from query parameters', () => {
    render(<MemoryRouter initialEntries={['/goals?create=recurring&amount=200&accountId=2']}><GoalsPage /></MemoryRouter>)

    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByLabelText('goals.monthlyAmount')).toHaveValue('200')
    expect(within(dialog).getByRole('checkbox', { name: /PEA Synthetic/ })).toBeChecked()
    expect(within(dialog).getByRole('button', { name: 'common.save' })).toBeEnabled()
    expect(allocationPicker).toHaveBeenLastCalledWith(expect.objectContaining({ accountId: 2 }))
  })

  it('drops an unknown accountId from URL prefill so AllocationPicker stays idle and Save stays disabled', () => {
    render(<MemoryRouter initialEntries={['/goals?create=recurring&amount=200&accountId=999']}><GoalsPage /></MemoryRouter>)

    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByRole('checkbox', { name: /PEA Synthetic/ })).not.toBeChecked()
    expect(within(dialog).getByRole('button', { name: 'common.save' })).toBeDisabled()
    expect(allocationPicker).toHaveBeenLastCalledWith(expect.objectContaining({ accountId: null }))
  })

  it('opens the plan named by ?edit= and warns that its end date has passed', () => {
    goalsData.mockReturnValue([runningPlan, endedPlan])
    render(<MemoryRouter initialEntries={['/goals?edit=4']}><GoalsPage /></MemoryRouter>)

    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByLabelText('goals.nameLabel')).toHaveValue('Old PEA plan')
    expect(within(dialog).getByText('goals.endDatePast')).toBeInTheDocument()
  })

  it('shows an error alert inside the form dialog when saving a goal fails', async () => {
    mutation.mutateAsync.mockRejectedValueOnce(new Error('Goal update failed'))
    render(<MemoryRouter initialEntries={['/goals?edit=1']}><GoalsPage /></MemoryRouter>)

    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.save' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Goal update failed')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('ignores a late failure from a dismissed form when another form is opened', async () => {
    let rejectSave: ((err: Error) => void) | undefined
    mutation.mutateAsync.mockImplementationOnce(() => new Promise<void>((_, reject) => { rejectSave = reject }))
    render(<MemoryRouter initialEntries={['/goals?edit=1']}><GoalsPage /></MemoryRouter>)

    const editDialog = screen.getByRole('dialog')
    fireEvent.click(within(editDialog).getByRole('button', { name: 'common.save' }))
    fireEvent.click(within(editDialog).getByRole('button', { name: 'common.cancel' }))
    fireEvent.click(screen.getAllByRole('button', { name: 'goals.addGoal' })[0])
    const createDialog = screen.getByRole('dialog')

    rejectSave?.(new Error('Stale failure'))
    await Promise.resolve()
    await Promise.resolve()
    expect(within(createDialog).queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('GoalsPage cards', () => {
  // A plan past its end date pays nothing and drops out of the projection: it stays listed as a
  // record, after the running ones.
  it('lists an ended plan after the running ones and marks it done', () => {
    goalsData.mockReturnValue([endedPlan, runningPlan])
    render(<MemoryRouter><GoalsPage /></MemoryRouter>)

    const names = screen.getAllByText(/Monthly ETF|Old PEA plan/).map((el) => el.textContent)
    expect(names).toEqual(['Monthly ETF', 'Old PEA plan'])
    expect(screen.getByText('common.done')).toBeInTheDocument()
  })

  it('names the goal in the delete confirmation', () => {
    goalsData.mockReturnValue([savingsGoal])
    render(<MemoryRouter><GoalsPage /></MemoryRouter>)

    fireEvent.click(screen.getByRole('button', { name: 'goals.deleteGoal' }))
    const confirm = screen.getByRole('dialog')
    expect(within(confirm).getByText('goals.deleteGoalConfirm:New car')).toBeInTheDocument()
  })
})
