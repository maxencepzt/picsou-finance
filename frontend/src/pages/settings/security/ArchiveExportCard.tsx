import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { Archive } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/stores/app-store'
import { useAuthStore } from '@/stores/auth-store'
import { ROW_BUTTON, SettingRow } from '../SettingRow'
import { ExportArchiveDialog } from './ExportArchiveDialog'

/**
 * Admin-only row of the Security section's data card: the encrypted archive that moves the whole
 * instance (data, settings, bank connections, encryption key) to another Picsou install. Not
 * offered in demo mode, where there is no server to build it.
 */
export function ArchiveExportRow() {
  const { t } = useTranslation()
  const isAdmin = useAuthStore((s) => s.user?.role === 'ADMIN')
  const demoMode = useAppStore((s) => s.demoMode)
  const [searchParams] = useSearchParams()
  // Back from the IdP re-authentication: reopen on the passphrase form, already confirmed.
  const [dialog, setDialog] = useState<'closed' | 'open' | 'resumed'>(() =>
    searchParams.get('resume') === 'archive' ? 'resumed' : 'closed',
  )

  if (!isAdmin || demoMode) return null

  return (
    <SettingRow label={t('settings.archive.cardTitle')} description={t('settings.archive.cardDescription')}>
      <Button variant="outline" size="xs" className={ROW_BUTTON} onClick={() => setDialog('open')}>
        <Archive aria-hidden="true" />
        {t('settings.archive.button')}
      </Button>
      <ExportArchiveDialog
        open={dialog !== 'closed'}
        onOpenChange={open => setDialog(open ? 'open' : 'closed')}
        resumed={dialog === 'resumed'}
      />
    </SettingRow>
  )
}
