import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Loader2, Lock, Mail, RefreshCw } from 'lucide-react'
import { PanelDisconnect, PanelError, PanelField, PanelForm, PanelIntro, PanelLoading, PanelStatus } from '@/components/sync/ProviderPanel'
import { PANEL_ACTION, PANEL_INPUT } from '@/components/sync/panel-styles'
import {
  useYomoniStatus,
  useConnectYomoni,
  useSyncYomoni,
  useDisconnectYomoni,
} from '@/features/sync/hooks'
import { formatYomoniError } from '@/lib/errors'
import { formatDateTime } from '@/lib/utils'

const STATUS_ERROR = 'ERROR'
const STATUS_REAUTH_REQUIRED = 'REAUTH_REQUIRED'

interface YomoniPanelProps {
  onConnected?: () => void
}

/** Yomoni (Suravenir life insurance): e-mail and password, then the contracts and their funds. */
export function YomoniPanel({ onConnected }: YomoniPanelProps = {}) {
  const { t } = useTranslation()

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)

  const { data: status, isLoading: statusLoading, error: statusError, refetch } = useYomoniStatus()

  const isConnected = status?.connected ?? false
  const needsReauth = status?.status === STATUS_REAUTH_REQUIRED
  const lastSyncFailed = status?.status === STATUS_ERROR

  const connectMutation = useConnectYomoni()
  const syncMutation = useSyncYomoni()
  const disconnectMutation = useDisconnectYomoni()

  function handleConnect(e: React.FormEvent) {
    e.preventDefault()
    if (!email.trim() || !password) return
    setError(null)
    connectMutation.mutate({ username: email.trim(), password }, {
      onSuccess: (result) => {
        setPassword('')
        toast.success(t('sync.yomoni.syncedToast', { count: result.contracts }))
        onConnected?.()
      },
      onError: (err) => setError(formatYomoniError(err, t, 'sync.yomoni.errors.connectFailed')),
    })
  }

  if (statusLoading) return <PanelLoading />
  if (!status && statusError) {
    return (
      <PanelError onRetry={() => void refetch()}>
        {formatYomoniError(statusError, t, 'sync.yomoni.errors.statusFailed')}
      </PanelError>
    )
  }

  const disconnect = (
    <PanelDisconnect
      label={t('sync.yomoni.disconnect')}
      provider={t('sync.yomoni.title')}
      description={t('sync.yomoni.disconnectConfirm')}
      confirmLabel={t('common.delete')}
      pending={disconnectMutation.isPending}
      onConfirm={() => disconnectMutation.mutate(undefined, {
        onSuccess: () => setError(null),
        onError: (err: unknown) => setError(formatYomoniError(err, t, 'sync.yomoni.errors.disconnectFailed')),
      })}
    />
  )

  return (
    <div className="space-y-4">
      <PanelIntro>{t('sync.yomoni.intro')}</PanelIntro>

      {isConnected && status && (
        <PanelStatus
          tone={needsReauth ? 'warning' : lastSyncFailed ? 'error' : syncMutation.isPending ? 'busy' : 'ok'}
          label={t(needsReauth ? 'sync.yomoni.statusReauth' : lastSyncFailed ? 'sync.yomoni.statusError' : 'sync.yomoni.connected')}
          meta={[
            status.lastSyncedAt
              ? `${t('common.labelColon', { label: t('sync.yomoni.lastSync') })} ${formatDateTime(status.lastSyncedAt)}`
              : t('sync.yomoni.neverSynced'),
          ]}
          actions={
            <>
              {disconnect}
              {!needsReauth && (
                <Button
                  size="xs"
                  className={PANEL_ACTION}
                  onClick={() => syncMutation.mutate(undefined, {
                    onSuccess: (result) => {
                      setError(null)
                      toast.success(t('sync.yomoni.syncedToast', { count: result.contracts }))
                    },
                    onError: (err: unknown) => setError(formatYomoniError(err, t, 'sync.yomoni.errors.syncFailed')),
                  })}
                  disabled={syncMutation.isPending}
                >
                  {syncMutation.isPending ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                  {syncMutation.isPending ? t('sync.yomoni.syncing') : t('sync.yomoni.sync')}
                </Button>
              )}
            </>
          }
        />
      )}

      {error && <PanelError>{error}</PanelError>}

      {(!isConnected || needsReauth) && (
        <>
          <PanelIntro>{t(needsReauth ? 'sync.yomoni.reauthHint' : 'sync.yomoni.setupHint')}</PanelIntro>
          <PanelForm
            onSubmit={handleConnect}
            actions={
              <Button
                type="submit"
                size="xs"
                disabled={connectMutation.isPending || !email.trim() || !password}
                className={PANEL_ACTION}
              >
                {connectMutation.isPending && <Loader2 className="animate-spin" />}
                {t(needsReauth ? 'sync.yomoni.reconnect' : 'sync.yomoni.connect')}
              </Button>
            }
          >
            <PanelField id="yomoni-email" label={t('sync.yomoni.email')} icon={Mail}>
              <Input
                id="yomoni-email"
                className={PANEL_INPUT}
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t('sync.yomoni.emailPlaceholder')}
                autoComplete="username"
                required
              />
            </PanelField>
            <PanelField id="yomoni-password" label={t('sync.yomoni.password')} icon={Lock}>
              <Input
                id="yomoni-password"
                className={PANEL_INPUT}
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                required
              />
            </PanelField>
          </PanelForm>
        </>
      )}

      <p className="text-xs text-pretty text-muted-foreground">{t('sync.yomoni.scopeNote')}</p>
    </div>
  )
}
