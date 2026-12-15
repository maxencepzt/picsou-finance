import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { withPrivacyDial } from '@/lib/privacy-dial'

export type DateFormat = 'locale' | 'iso'
export type SidebarStyle = 'current' | 'classic'

interface AppState {
  sidebarCollapsed: boolean
  demoMode: boolean
  /** True when the backend runs inside the local Desktop app (APP_DESKTOP_MODE=true). Runtime only. */
  desktopMode: boolean
  /** True when Desktop password lock is enabled on the backend. Runtime only. */
  desktopLockEnabled: boolean
  /** True when Desktop detected an untouched legacy postgres/ folder alongside a fresh SQLite DB. Runtime only. */
  legacyPostgresDetected: boolean
  /** ISO 4217 code every converted total is expressed in, from `GET /api/setup/status`. Runtime only. */
  referenceCurrency: string
  /**
   * Reveals server/developer controls in Desktop Mode (Admin, MCP keys, OAuth apps, raw debug logs).
   * Persisted in localStorage; ignored outside Desktop Mode where all controls are always visible.
   */
  advancedMode: boolean
  dateFormat: DateFormat
  sidebarStyle: SidebarStyle
  hasSeenSidebarStylePrompt: boolean
  dismissedInstanceStatusFingerprint: string | null
  /** Desktop update version dismissed from the top banner. Reappears only for a newer version. */
  dismissedDesktopUpdateVersion: string | null
  /** The telemetry consent dialog was closed unanswered. Page-load only, never persisted. */
  telemetryConsentDismissed: boolean
  /**
   * Privacy mode: every amount on screen is replaced by a fixed-length mask, chart scales
   * included, so Picsou can be demoed without disclosing what it is worth.
   */
  hideAmounts: boolean
  toggleSidebar: () => void
  setDemoMode: (enabled: boolean) => void
  setDesktopStatus: (desktopMode: boolean, desktopLockEnabled: boolean, legacyPostgresDetected?: boolean) => void
  setDesktopLockEnabled: (enabled: boolean) => void
  setReferenceCurrency: (currency: string) => void
  setAdvancedMode: (enabled: boolean) => void
  setDateFormat: (format: DateFormat) => void
  setSidebarStyle: (style: SidebarStyle) => void
  setHasSeenSidebarStylePrompt: (seen: boolean) => void
  setDismissedInstanceStatusFingerprint: (fingerprint: string | null) => void
  setDismissedDesktopUpdateVersion: (version: string | null) => void
  dismissTelemetryConsent: () => void
  toggleHideAmounts: () => void
  setHideAmounts: (hidden: boolean) => void
}

/**
 * Effective advanced mode: always true on Web/Docker (!desktopMode),
 * opt-in via Settings on Desktop Mode.
 */
export function selectIsAdvancedMode(
  state: Pick<AppState, 'desktopMode' | 'advancedMode'>,
): boolean {
  return !state.desktopMode || Boolean(state.advancedMode)
}

export const useAppStore = create<AppState>()(
  persist(
    (set) => ({
      sidebarCollapsed: false,
      demoMode: import.meta.env.VITE_DEMO_MODE === 'true',
      desktopMode: false,
      desktopLockEnabled: false,
      legacyPostgresDetected: false,
      referenceCurrency: 'EUR',
      advancedMode: false,
      dateFormat: 'locale',
      sidebarStyle: 'current',
      hasSeenSidebarStylePrompt: false,
      dismissedInstanceStatusFingerprint: null,
      dismissedDesktopUpdateVersion: null,
      telemetryConsentDismissed: false,
      hideAmounts: false,
      toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
      setDemoMode: (enabled) => set({ demoMode: enabled }),
      setDesktopStatus: (desktopMode, desktopLockEnabled, legacyPostgresDetected) =>
        set((s) => ({
          desktopMode,
          desktopLockEnabled,
          legacyPostgresDetected: legacyPostgresDetected ?? s.legacyPostgresDetected,
        })),
      setDesktopLockEnabled: (desktopLockEnabled) => set({ desktopLockEnabled }),
      setReferenceCurrency: (referenceCurrency) => set({ referenceCurrency }),
      setAdvancedMode: (advancedMode) => set({ advancedMode }),
      setDateFormat: (format) => set({ dateFormat: format }),
      setSidebarStyle: (style) => set({ sidebarStyle: style }),
      setHasSeenSidebarStylePrompt: (seen) => set({ hasSeenSidebarStylePrompt: seen }),
      setDismissedInstanceStatusFingerprint: (fingerprint) =>
        set({ dismissedInstanceStatusFingerprint: fingerprint }),
      setDismissedDesktopUpdateVersion: (version) =>
        set({ dismissedDesktopUpdateVersion: version }),
      dismissTelemetryConsent: () => set({ telemetryConsentDismissed: true }),
      // Both go through the dial so every entry point (eye, palette, settings) rolls the figures.
      toggleHideAmounts: () => withPrivacyDial(() => set((s) => ({ hideAmounts: !s.hideAmounts }))),
      setHideAmounts: (hidden) => withPrivacyDial(() => set({ hideAmounts: hidden })),
    }),
    {
      name: 'picsou-app',
      partialize: (s) => ({
        sidebarCollapsed: s.sidebarCollapsed,
        advancedMode: s.advancedMode,
        dateFormat: s.dateFormat,
        sidebarStyle: s.sidebarStyle,
        hasSeenSidebarStylePrompt: s.hasSeenSidebarStylePrompt,
        dismissedInstanceStatusFingerprint: s.dismissedInstanceStatusFingerprint,
        dismissedDesktopUpdateVersion: s.dismissedDesktopUpdateVersion,
        // An allowlist: a field left out here is silently not persisted -- no type error, no
        // runtime error, the setting simply does not survive a reload. Mid-demo, that would be
        // a refresh away from showing everything.
        hideAmounts: s.hideAmounts,
      }),
    }
  )
)
