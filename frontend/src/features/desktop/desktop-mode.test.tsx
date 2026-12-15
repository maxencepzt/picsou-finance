import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

function memoryStorage(): Storage {
  const m = new Map<string, string>()
  return {
    getItem: (key) => m.get(key) ?? null,
    setItem: (key, value) => void m.set(key, String(value)),
    removeItem: (key) => void m.delete(key),
    clear: () => m.clear(),
    key: (index) => [...m.keys()][index] ?? null,
    get length() { return m.size },
  } as Storage
}

vi.stubGlobal('localStorage', memoryStorage())
vi.stubGlobal('sessionStorage', memoryStorage())
vi.stubGlobal('matchMedia', () => ({
  matches: false,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'fr', changeLanguage: vi.fn() },
  }),
}))

const { refresh, desktopAutologin } = vi.hoisted(() => ({
  refresh: vi.fn(),
  desktopAutologin: vi.fn(),
}))

vi.mock('@/features/auth/api', () => ({
  authApi: { refresh, desktopAutologin, logout: vi.fn() },
}))
const { RequireAuth } = await import('@/features/auth/guards')
const { useAuthStore } = await import('@/stores/auth-store')
const { useAppStore, selectIsAdvancedMode } = await import('@/stores/app-store')

const LOCAL_ADMIN = {
  username: 'camille',
  role: 'ADMIN' as const,
  memberId: 1,
  displayName: 'Camille',
}

function makeClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  })
}

describe('Desktop Mode auto-login & Advanced Mode plumbing', () => {
  beforeEach(() => {
    refresh.mockReset()
    desktopAutologin.mockReset()
    localStorage.clear()
    sessionStorage.clear()
    useAuthStore.setState({ user: null, isAuthenticated: false })
    useAppStore.setState({
      demoMode: false,
      desktopMode: false,
      desktopLockEnabled: false,
      advancedMode: false,
    })
  })

  it('auto-logs in seamlessly on Desktop when lock is disabled without flashing /login', async () => {
    useAppStore.setState({ desktopMode: true, desktopLockEnabled: false })
    refresh.mockRejectedValue(new Error('401'))
    desktopAutologin.mockResolvedValue(LOCAL_ADMIN)

    render(
      <QueryClientProvider client={makeClient()}>
        <MemoryRouter initialEntries={['/']}>
          <Routes>
            <Route path="/login" element={<div>login-screen</div>} />
            <Route path="/" element={<RequireAuth><div>desktop-app</div></RequireAuth>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    expect(await screen.findByText('desktop-app')).toBeInTheDocument()
    expect(screen.queryByText('login-screen')).not.toBeInTheDocument()
    expect(desktopAutologin).toHaveBeenCalledTimes(1)
    expect(useAuthStore.getState().user).toEqual(LOCAL_ADMIN)
  })

  it('does not auto-login when Desktop password lock is enabled', async () => {
    useAppStore.setState({ desktopMode: true, desktopLockEnabled: true })
    refresh.mockRejectedValue(new Error('401'))

    render(
      <QueryClientProvider client={makeClient()}>
        <MemoryRouter initialEntries={['/']}>
          <Routes>
            <Route path="/login" element={<div>login-screen</div>} />
            <Route path="/" element={<RequireAuth><div>desktop-app</div></RequireAuth>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    expect(await screen.findByText('login-screen')).toBeInTheDocument()
    expect(desktopAutologin).not.toHaveBeenCalled()
  })

  it('always enables effective advanced mode outside Desktop Mode, and gates it inside Desktop Mode', () => {
    expect(selectIsAdvancedMode({ desktopMode: false, advancedMode: false })).toBe(true)
    expect(selectIsAdvancedMode({ desktopMode: true, advancedMode: false })).toBe(false)
    expect(selectIsAdvancedMode({ desktopMode: true, advancedMode: true })).toBe(true)
  })
})
