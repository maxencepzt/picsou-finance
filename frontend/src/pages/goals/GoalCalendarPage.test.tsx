import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GoalMonthEntry, GoalProgress } from '@/types/api'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    // Keys stay readable, except the objective caption, whose amount format is what is under test.
    t: (key: string, opts?: { value?: string }) =>
      key === 'goals.objectiveShort' ? `obj.\u00a0${opts?.value}` : key,
    i18n: { resolvedLanguage: 'fr', language: 'fr' },
  }),
}))

const goal = {
  id: 2,
  type: 'SAVINGS_TARGET',
  name: 'Apport immobilier',
  monthlyNeeded: 1373.33,
} as GoalProgress

function month(yearMonth: string, effective: number | null): GoalMonthEntry {
  return { yearMonth, objective: 1373.33, actual: effective, manualActual: null, override: null, effective }
}

const months: GoalMonthEntry[] = [
  month('2026-08', 1373.33),
  month('2026-09', 984.72),
  month('2026-10', 1490),
  month('2026-11', null),
]

const hooks = vi.hoisted(() => ({
  useGoalMonths: vi.fn(),
  useSetMonthOverride: vi.fn(),
  useDeleteMonthOverride: vi.fn(),
}))

const mutation = () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false })

vi.mock('@/features/goals/hooks', () => ({
  useGoal: () => ({ data: goal, isLoading: false, error: null }),
  useGoalMonths: hooks.useGoalMonths,
  useSetMonthOverride: hooks.useSetMonthOverride,
  useDeleteMonthOverride: hooks.useDeleteMonthOverride,
  useSetManualContribution: mutation,
  useDeleteManualContribution: mutation,
  useExtendGoalHistory: mutation,
  useExtendGoalHistoryByMonth: mutation,
}))

const { GoalCalendarPage } = await import('./GoalCalendarPage')

const scrolledIntoView: Element[] = []

beforeEach(() => {
  hooks.useGoalMonths.mockReturnValue({ data: months, isLoading: false })
  hooks.useSetMonthOverride.mockReturnValue(mutation())
  hooks.useDeleteMonthOverride.mockReturnValue(mutation())
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 9, 31, 12))
  window.matchMedia = vi.fn().mockReturnValue({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolledIntoView.push(this)
  }
})

afterEach(() => {
  vi.useRealTimers()
  scrolledIntoView.length = 0
})

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/goals/2/calendar']}>
      <Routes>
        <Route path="/goals/:id/calendar" element={<GoalCalendarPage />} />
      </Routes>
    </MemoryRouter>,
  )
}

function monthButton(abbr: string): HTMLElement {
  return screen.getAllByRole('button').find((b) => b.textContent?.startsWith(abbr))!
}

describe('GoalCalendarPage year grid', () => {
  it('titles the page with the goal name rather than a sentence built around it', () => {
    renderPage()

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Apport immobilier$/)
    expect(screen.getByText('goals.calendar')).toBeInTheDocument()
  })

  it('writes every ring amount and objective in whole euros, never mixing in thousands', () => {
    renderPage()

    const september = monthButton('sept.')
    expect(september).toHaveTextContent(/985\s/)
    expect(september).toHaveTextContent(/72\s%/)
    expect(september).toHaveTextContent(/obj.\s1\s373\s/)

    const october = monthButton('oct.')
    expect(october).toHaveTextContent(/1\s490\s/)
    expect(october).toHaveTextContent(/\+8\s%/)
    expect(october).toHaveTextContent(/obj.\s1\s373\s/)

    for (const label of ['août', 'sept.', 'oct.']) {
      expect(monthButton(label).textContent).not.toMatch(/\bk\b|,\d/)
    }
  })

  it('scrolls the current month into view', () => {
    renderPage()

    const october = monthButton('oct.')
    expect(october).toHaveAttribute('aria-current', 'date')
    expect(scrolledIntoView).toContain(october)
  })

  it('explains progress and overshoot percentages in a legend', () => {
    renderPage()

    const legend = screen.getByText('goals.legendProgress').parentElement!
    expect(within(legend).getByText('goals.legendOvershoot')).toBeInTheDocument()
  })

  it('treats negative savings on a zero-objective month as 0% rather than achieved', () => {
    hooks.useGoalMonths.mockReturnValue({
      data: [{ yearMonth: '2026-10', objective: 0, actual: -200, manualActual: null, override: 0, effective: -200 }],
      isLoading: false,
    })
    renderPage()

    expect(within(monthButton('oct.')).getByText(/0\s%/).style.color).toBe('var(--loss)')
  })

  it('resets the side panel override input when switching to another month', () => {
    hooks.useGoalMonths.mockReturnValue({
      data: [
        { yearMonth: '2026-08', objective: 1000, actual: 1000, manualActual: null, override: 500, effective: 1000 },
        { yearMonth: '2026-09', objective: 1000, actual: 900, manualActual: null, override: 800, effective: 900 },
      ],
      isLoading: false,
    })
    renderPage()

    fireEvent.click(monthButton('août'))
    expect(screen.getByDisplayValue('500')).toBeInTheDocument()

    fireEvent.click(monthButton('sept.'))
    expect(screen.getByDisplayValue('800')).toBeInTheDocument()
    expect(screen.queryByDisplayValue('500')).not.toBeInTheDocument()
  })

  it('rejects non-finite override amounts, surfaces save errors, and clears sibling mutation errors', () => {
    const setOverride = { mutate: vi.fn(), reset: vi.fn(), isPending: false, error: new Error('Override failed') }
    const deleteOverride = { mutate: vi.fn(), reset: vi.fn(), isPending: false, error: null }
    hooks.useSetMonthOverride.mockReturnValue(setOverride)
    hooks.useDeleteMonthOverride.mockReturnValue(deleteOverride)
    hooks.useGoalMonths.mockReturnValue({
      data: [{ yearMonth: '2026-08', objective: 1000, actual: 1000, manualActual: null, override: 500, effective: 1000 }],
      isLoading: false,
    })
    renderPage()

    fireEvent.click(monthButton('août'))
    expect(screen.getByRole('alert')).toHaveTextContent('Override failed')

    fireEvent.click(screen.getByRole('button', { name: 'goals.resetOverride' }))
    expect(setOverride.reset).toHaveBeenCalledTimes(1)
    expect(deleteOverride.mutate).toHaveBeenCalledWith({ id: 2, ym: '2026-08' })

    fireEvent.change(screen.getByDisplayValue('500'), { target: { value: '9'.repeat(400) } })
    fireEvent.click(screen.getByRole('button', { name: 'goals.saveOverride' }))
    expect(setOverride.mutate).not.toHaveBeenCalled()

    deleteOverride.reset.mockClear()
    fireEvent.change(screen.getByDisplayValue('9'.repeat(400)), { target: { value: '600' } })
    fireEvent.click(screen.getByRole('button', { name: 'goals.saveOverride' }))
    expect(deleteOverride.reset).toHaveBeenCalled()
    expect(setOverride.mutate).toHaveBeenCalledWith({ id: 2, ym: '2026-08', amount: 600 })
  })
})
