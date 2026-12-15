import '@testing-library/jest-dom/vitest'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import type { SessionItem } from '@/features/mfa/api'

const mocks = vi.hoisted(() => ({
  revokeOthersMutateAsync: vi.fn(),
}))

const sessions: SessionItem[] = [
  {
    id: 1,
    current: true,
    trustedFor2fa: true,
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15',
    ipPrefix: '192.0.2.',
    createdAt: '2026-12-01T10:00:00Z',
    lastUsedAt: '2026-12-02T10:00:00Z',
    expiresAt: '2027-01-01T10:00:00Z',
  },
  {
    id: 2,
    current: false,
    trustedFor2fa: false,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Safari/604.1',
    ipPrefix: '198.51.100.',
    createdAt: '2026-12-01T08:00:00Z',
    lastUsedAt: '2026-12-02T09:00:00Z',
    expiresAt: '2027-01-01T08:00:00Z',
  },
]

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}))

vi.mock('@/features/auth/hooks', () => ({
  useLogout: () => ({ mutate: vi.fn(), isPending: false }),
}))

vi.mock('@/features/mfa/hooks', () => ({
  useSessions: () => ({ data: sessions, isLoading: false }),
  useRevokeAllSessionsExceptCurrent: () => ({
    mutateAsync: mocks.revokeOthersMutateAsync,
    isPending: false,
  }),
}))

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector: (s: unknown) => unknown) =>
    selector({ user: { username: 'sample', role: 'USER' }, setUsername: vi.fn() }),
}))

vi.mock('./DeletedAccountsSection', () => ({ DeletedAccountsSection: () => null }))

const { AccountSection } = await import('./AccountSection')

describe('AccountSection', () => {
  beforeEach(() => {
    mocks.revokeOthersMutateAsync.mockReset().mockResolvedValue(undefined)
  })

  it('requires confirmation before signing out the other devices', async () => {
    render(<MemoryRouter><AccountSection /></MemoryRouter>)

    fireEvent.click(screen.getByRole('button', { name: 'settings.sessionsRevokeAllOthers' }))
    expect(mocks.revokeOthersMutateAsync).not.toHaveBeenCalled()
    expect(screen.getByText('settings.sessionsRevokeAllOthersTitle')).toBeInTheDocument()

    const confirmButtons = screen.getAllByRole('button', { name: 'settings.sessionsRevokeAllOthers' })
    fireEvent.click(confirmButtons[confirmButtons.length - 1])
    await waitFor(() => expect(mocks.revokeOthersMutateAsync).toHaveBeenCalledTimes(1))
  })
})
