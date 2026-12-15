import '@testing-library/jest-dom/vitest'
import { act, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AMOUNT_MASK } from '@/lib/money'
import { useAppStore } from '@/stores/app-store'
import { CurrencyDisplay } from './CurrencyDisplay'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { resolvedLanguage: 'fr', language: 'fr' },
  }),
}))

describe('CurrencyDisplay', () => {
  beforeEach(() => {
    useAppStore.getState().setHideAmounts(false)
    useAppStore.getState().setReferenceCurrency('EUR')
  })

  it('formats an amount without a currency in the instance reference currency', () => {
    const { container } = render(<CurrencyDisplay value={1250} />)
    const span = () => container.querySelector('span')!
    const eur = span().textContent
    expect(eur).not.toContain('CHF')

    act(() => useAppStore.getState().setReferenceCurrency('CHF'))
    expect(span().textContent).toContain('CHF')
    expect(span().textContent).not.toBe(eur)
  })

  it('leaves unsigned amounts neutral by default with DM Sans tabular numerals', () => {
    const { container } = render(<CurrencyDisplay value={3884.37} />)
    const el = container.querySelector('span')!
    expect(el.textContent).toContain('3\u00a0884,37')
    expect(el.className).toBe('font-sans tabular-nums')
  })

  it('allows caller className to override the default font class', () => {
    const { container } = render(<CurrencyDisplay value={3884.37} className="font-heading" />)
    const el = container.querySelector('span')!
    expect(el).toHaveClass('font-heading', 'tabular-nums')
    expect(el).not.toHaveClass('font-sans')
  })

  it('masks digits in privacy mode while preserving the sign', () => {
    const { container, rerender } = render(<CurrencyDisplay value={110} showSign />)
    const span = () => container.querySelector('span')!

    act(() => { useAppStore.getState().setHideAmounts(true) })

    expect(span().textContent).toContain(AMOUNT_MASK)
    expect(span().textContent).not.toMatch(/\d/)
    expect(span().textContent).toMatch(/^\+/)

    rerender(<CurrencyDisplay value={-351.92} showSign />)
    expect(span().textContent).toContain(AMOUNT_MASK)
    expect(span().textContent).not.toMatch(/\d/)
    expect(span().textContent).toMatch(/^-/)

    rerender(<CurrencyDisplay value={0} showSign />)
    expect(span().textContent).toContain(AMOUNT_MASK)
    expect(span().textContent).not.toMatch(/\d/)
    expect(span().textContent).not.toMatch(/^[+-]/)
    expect(span().className).toBe('font-sans tabular-nums')
  })
})
