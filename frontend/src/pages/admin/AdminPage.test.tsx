import '@testing-library/jest-dom/vitest'
import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AdminPage } from './AdminPage'

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en', resolvedLanguage: 'en' } }) }))
const settings = vi.hoisted(() => ({ value: { data: {} as object | undefined, isLoading: false, isError: false, refetch: () => {} } }))
vi.mock('@/features/admin/hooks', () => ({ useAdminSettings: () => settings.value }))
vi.mock('./sections/MembersSection', () => ({ MembersSection: () => null }))
vi.mock('./sections/SecuritySection', () => ({ SecuritySection: () => null }))
vi.mock('./sections/EnableBankingSection', () => ({ EnableBankingSection: () => null }))
vi.mock('./sections/EnableBankingDebugSection', () => ({ EnableBankingDebugSection: () => null }))
vi.mock('./sections/AiCategorizationSection', () => ({ AiCategorizationSection: () => null }))
vi.mock('./sections/AiActivitySection', () => ({ AiActivitySection: () => null }))
vi.mock('./sections/SyncScheduleSection', () => ({ SyncScheduleSection: () => null }))
vi.mock('./sections/TelemetrySection', () => ({ TelemetrySection: () => null }))

describe('AdminPage', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/')
    settings.value = { data: {}, isLoading: false, isError: false, refetch: () => {} }
  })

  it('scrolls to the section named in the address once the sections exist', () => {
    window.history.replaceState(null, '', '/admin#enable-banking')
    const scrolled: string[] = []
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this.id) }

    render(<AdminPage />)

    expect(scrolled).toEqual(['enable-banking'])
  })

  it('leaves the scroll alone without a known section in the address', () => {
    window.history.replaceState(null, '', '/admin#nowhere')
    const scrolled: string[] = []
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this.id) }

    render(<AdminPage />)

    expect(scrolled).toEqual([])
  })

  it('offers a retry when the settings fail to load', () => {
    settings.value = { data: undefined, isLoading: false, isError: true, refetch: () => {} }

    render(<AdminPage />)

    expect(screen.getByText('common.error')).toBeInTheDocument()
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
  })
})
