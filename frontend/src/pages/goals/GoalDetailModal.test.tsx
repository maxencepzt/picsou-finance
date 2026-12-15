import '@testing-library/jest-dom/vitest'
import { render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const netWorthChartSpy = vi.hoisted(() => vi.fn<(props: { target?: { startValue: number } }) => null>(() => null))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/components/shared/NetWorthChart', () => ({ NetWorthChart: netWorthChartSpy }))
vi.mock('@/components/shared/CurrencyDisplay', () => ({ CurrencyDisplay: () => null }))
vi.mock('@/features/goals/hooks', () => ({
  useGoal: () => ({
    isLoading: false,
    data: {
      id: 1, name: 'Flat', type: 'SAVINGS_TARGET', accounts: [{ id: 1 }],
      // 21:00 on 2 March in New York, already 3 March in UTC.
      createdAt: '2026-03-03T02:00:00Z',
      currentTotal: 400, targetAmount: 1000, deadline: '2027-03-01',
      avgMonthlyContribution: null, monthsLeft: 12, percentage: 40,
    },
  }),
}))
vi.mock('@/features/history/hooks', () => ({
  useHistory: () => ({
    isLoading: false,
    data: [
      { date: '2026-03-02', total: 200 },
      { date: '2026-03-03', total: 300 },
      { date: '2026-03-04', total: 400 },
    ],
  }),
}))

const { GoalDetailModal } = await import('./GoalDetailModal')

describe('GoalDetailModal baseline', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('anchors the target line on the first snapshot of the local day after creation', () => {
    vi.stubEnv('TZ', 'America/New_York')
    render(<GoalDetailModal goalId={1} onClose={() => {}} />)

    // A date-only snapshot is a local calendar day: 3 March is the first one after the creation.
    expect(netWorthChartSpy.mock.calls.at(-1)?.[0].target?.startValue).toBe(300)
  })
})
