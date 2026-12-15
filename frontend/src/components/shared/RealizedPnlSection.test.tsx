import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { RealizedPnlSection } from './RealizedPnlSection'
import type { RealizedPnlResponse } from '@/types/api'

let realizedData: RealizedPnlResponse | undefined

vi.mock('@/features/accounts/hooks', () => ({
  useRealizedPnl: () => ({ data: realizedData }),
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: unknown) => (typeof opts === 'string' ? opts : key),
    i18n: { language: 'en', resolvedLanguage: 'en' },
  }),
}))

function withData(partial: Partial<RealizedPnlResponse>): RealizedPnlResponse {
  return { currency: 'EUR', realizedTotal: 0, byTicker: [], lots: [], ...partial }
}

describe('RealizedPnlSection', () => {
  it('renders nothing when there are no closed lots', () => {
    realizedData = withData({ lots: [] })
    const { container } = render(<RealizedPnlSection accountId={2} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing when data is missing (demo empty-object fallback)', () => {
    realizedData = undefined
    const { container } = render(<RealizedPnlSection accountId={2} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows a green total and the closed lot when realized gains are positive', () => {
    realizedData = withData({
      realizedTotal: 512,
      lots: [{ ticker: 'AAPL', name: 'Apple', date: '2024-05-14', quantity: 8, avgCost: 125, proceeds: 1512, realized: 512 }],
    })
    const { container } = render(<RealizedPnlSection accountId={2} />)
    expect(screen.getByText('AAPL')).toBeInTheDocument()
    expect(container.querySelector('.text-gain')).toBeTruthy()
    expect(container.querySelector('.text-loss')).toBeFalsy()
  })

  it('shows a red total when realized P&L is negative', () => {
    realizedData = withData({
      realizedTotal: -90,
      lots: [{ ticker: 'TSLA', name: 'Tesla', date: '2024-09-02', quantity: 3, avgCost: 250, proceeds: 660, realized: -90 }],
    })
    const { container } = render(<RealizedPnlSection accountId={2} />)
    expect(container.querySelector('.text-loss')).toBeTruthy()
  })

  describe('west of UTC', () => {
    beforeEach(() => { vi.stubEnv('TZ', 'America/New_York') })
    afterEach(() => { vi.unstubAllEnvs() })

    it('keeps a date-only lot sale on its calendar day', () => {
      realizedData = withData({
        realizedTotal: 100,
        lots: [{ ticker: 'AAPL', name: 'Apple', date: '2026-07-01', quantity: 1, avgCost: 100, proceeds: 200, realized: 100 }],
      })
      render(<RealizedPnlSection accountId={2} />)
      expect(screen.getByText('7/1/2026')).toBeInTheDocument()
    })
  })
})
