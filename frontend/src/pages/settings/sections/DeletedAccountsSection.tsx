import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import { AlertBanner } from '@/components/shared/AlertBanner'
import { ErrorState } from '@/components/shared/ErrorState'
import { Button } from '@/components/ui/button'
import { useDeletedAccounts, useRestoreAccount } from '@/features/accounts/hooks'
import { formatApiError, getErrorCode } from '@/lib/errors'
import { formatDate, getLocale } from '@/lib/utils'
import { ROW_BUTTON } from '../SettingRow'
import type { DeletedAccount } from '@/types/api'

function sourceLabel(account: DeletedAccount, manualFallback: string): string {
  const institution = account.institutionName?.trim()
  if (institution) return institution
  const provider = account.provider?.trim()
  if (provider) return provider
  return manualFallback
}

export function DeletedAccountsSection() {
  const { t } = useTranslation()
  const { data: accounts, isLoading, isError, refetch } = useDeletedAccounts()
  const restoreAccount = useRestoreAccount()
  const [restoringId, setRestoringId] = useState<number | null>(null)
  const [restoreError, setRestoreError] = useState<string | null>(null)

  function handleRestore(account: DeletedAccount) {
    setRestoreError(null)
    setRestoringId(account.id)
    restoreAccount.mutate(account.id, {
      onSuccess: () => {
        setRestoringId(null)
        toast.success(t('settings.deletedAccounts.restored', { name: account.name }))
      },
      onError: (err: unknown) => {
        setRestoringId(null)
        setRestoreError(
          getErrorCode(err) === 'ACCOUNT_RESTORE_DUPLICATE'
            ? t('settings.deletedAccounts.duplicateError')
            : getErrorCode(err) === 'ACCOUNT_RESTORE_WALLET_REMOVED'
              ? t('settings.deletedAccounts.walletRemovedError')
              : formatApiError(err, t, 'settings.deletedAccounts.restoreError'),
        )
      },
    })
  }

  if (isLoading) {
    return <p className="text-sm text-muted-foreground">{t('settings.deletedAccounts.loading')}</p>
  }

  if (isError) {
    return <ErrorState
        messageOnly
        message={t('settings.deletedAccounts.loadError')}
        onRetry={() => void refetch()}
      />
  }

  if (!Array.isArray(accounts) || accounts.length === 0) {
    return <p className="text-sm text-muted-foreground">{t('settings.deletedAccounts.empty')}</p>
  }

  const locale = getLocale()

  return (
    <div className="space-y-4">
      {restoreError && (
        <AlertBanner variant="inline" role="alert" onDismiss={() => setRestoreError(null)}>
          {restoreError}
        </AlertBanner>
      )}

      <ul className="divide-y divide-border">
        {accounts.map((account) => {
          const isRestoring = restoreAccount.isPending && restoringId === account.id
          return (
            <li key={account.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 first:pt-0 last:pb-0">
              <div className="min-w-48 flex-1 space-y-0.5">
                <p className="truncate text-sm font-medium text-foreground">{account.name}</p>
                <p className="text-xs text-muted-foreground">
                  <span>{sourceLabel(account, t('settings.deletedAccounts.manual'))}</span>
                  <span className="mx-1.5" aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    {t('settings.deletedAccounts.deletedOn', {
                      date: formatDate(account.deletedAt, locale),
                    })}
                  </span>
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="xs"
                className={`${ROW_BUTTON} ml-auto shrink-0`}
                disabled={restoreAccount.isPending}
                onClick={() => handleRestore(account)}
              >
                {isRestoring ? (
                  <Loader2 className="animate-spin" aria-hidden="true" />
                ) : (
                  <RotateCcw aria-hidden="true" />
                )}
                {isRestoring
                  ? t('settings.deletedAccounts.restoring')
                  : t('settings.deletedAccounts.restore')}
              </Button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
