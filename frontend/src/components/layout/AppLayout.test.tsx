import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/stores/app-store', () => ({
  useAppStore: (select: (s: { hasSeenSidebarStylePrompt: boolean; hideAmounts: boolean }) => unknown) =>
    select({ hasSeenSidebarStylePrompt: true, hideAmounts: false }),
}))
vi.mock('./AppSidebar', () => ({ AppSidebar: () => null }))
vi.mock('./AppTopBar', () => ({
  AppTopBar: ({ onSyncAll }: { onSyncAll: () => void }) => <button type="button" onClick={onSyncAll}>sync-all</button>,
}))
vi.mock('./CommandPalette', () => ({ CommandPalette: () => null }))
vi.mock('./MobileBottomNav', () => ({ MobileBottomNav: () => null }))
vi.mock('./SidebarStylePromptModal', () => ({ SidebarStylePromptModal: () => null }))
vi.mock('@/components/shared/DegradedModeBanner', () => ({ DegradedModeBanner: () => null }))
vi.mock('@/components/shared/TelemetryRuntime', () => ({ TelemetryRuntime: () => null }))
vi.mock('@/components/shared/InstanceStatusDialog', () => ({ InstanceStatusDialog: () => null }))
vi.mock('@/components/shared/TelemetryConsentDialog', () => ({ TelemetryConsentDialog: () => null }))
vi.mock('@/components/sync/SyncAllModal', () => ({
  SyncAllModal: (props: { open: boolean; onOpenChange: (o: boolean) => void; onActiveSyncChange?: (a: boolean) => void }) => (
    <div data-testid="sync-all-modal" data-open={String(props.open)}>
      <button type="button" onClick={() => props.onOpenChange(false)}>close-sync</button>
      <button type="button" onClick={() => props.onActiveSyncChange?.(true)}>start-sync</button>
      <button type="button" onClick={() => props.onActiveSyncChange?.(false)}>finish-sync</button>
    </div>
  ),
}))

const { AppLayout } = await import('./AppLayout')

describe('AppLayout sync modal', () => {
  it('unmounts the sync modal on an idle close but keeps it mounted while a sync runs', () => {
    render(<MemoryRouter><AppLayout /></MemoryRouter>)
    expect(screen.queryByTestId('sync-all-modal')).not.toBeInTheDocument()

    fireEvent.click(screen.getByText('sync-all'))
    fireEvent.click(screen.getByText('close-sync'))
    expect(screen.queryByTestId('sync-all-modal')).not.toBeInTheDocument()

    fireEvent.click(screen.getByText('sync-all'))
    fireEvent.click(screen.getByText('start-sync'))
    fireEvent.click(screen.getByText('close-sync'))
    // Closed but still mounted, so the in-flight requests keep their callbacks.
    expect(screen.getByTestId('sync-all-modal')).toHaveAttribute('data-open', 'false')

    fireEvent.click(screen.getByText('finish-sync'))
    expect(screen.queryByTestId('sync-all-modal')).not.toBeInTheDocument()
  })
})
