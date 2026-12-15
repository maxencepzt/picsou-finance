import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { useAccounts } from '@/features/accounts/hooks'
import { usePnl } from '@/features/dashboard/hooks'
import { orderAccountsForList } from '@/features/accounts/display'
import { CurrencyDisplay } from '@/components/shared/CurrencyDisplay'
import { Delta } from '@/components/shared/Delta'
import { ErrorState } from '@/components/shared/ErrorState'
import { Skeleton } from '@/components/ui/skeleton'
import { formatPercent } from '@/lib/utils'
import type { Account } from '@/types/api'

interface Props {
  /** Accounts the dashboard knows carry holdings: only these get a performance line. */
  holdingAccountIds: ReadonlySet<number>
  /** Start of the selected range, `yyyy-MM-dd`; undefined for ALL (live PnL). */
  pnlFromDate?: string
}

/** The viewer's pinned accounts (issue #805), one compact tile each. Renders nothing when none is pinned. */
export function FavouriteAccounts({ holdingAccountIds, pnlFromDate }: Props) {
  const { t } = useTranslation()
  const { data: accounts, isError, refetch } = useAccounts()

  if (isError && !accounts) {
    return <ErrorState title={t('common.error')} onRetry={() => void refetch()} />
  }

  const pinned = orderAccountsForList(accounts?.filter(a => a.dashboardPinned && !a.hidden) ?? [])
  if (pinned.length === 0) return null

  return (
    <section aria-label={t('dashboard.favouriteAccounts')} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {pinned.map(account => (
        <FavouriteAccountTile
          key={account.id}
          account={account}
          withPerformance={holdingAccountIds.has(account.id)}
          pnlFromDate={pnlFromDate}
        />
      ))}
    </section>
  )
}

function FavouriteAccountTile({
  account,
  withPerformance,
  pnlFromDate,
}: {
  account: Account
  withPerformance: boolean
  pnlFromDate?: string
}) {
  const { t } = useTranslation()
  const { data: pnlData, isLoading: isPnlLoading } = usePnl(withPerformance ? [account.id] : [], pnlFromDate)
  const allTime = pnlFromDate === undefined
  const pnl = allTime ? (pnlData?.pnl ?? null) : (pnlData?.rangePnl ?? null)
  const pnlPct = allTime ? (pnlData?.pnlPercent ?? null) : (pnlData?.rangePnlPercent ?? null)
  // The dashboard weights every figure by the viewer's share, matching the PnL line below.
  const shareRatio = account.sharePercent != null ? Number(account.sharePercent) / 100 : 1
  const weightedBalance = account.currentBalanceEur * shareRatio
  const displayBalance = account.type === 'LOAN' ? -weightedBalance : weightedBalance

  return (
    // Same tile as KpiTile, made a link: a pinned account is a shortcut to its page.
    <Link
      to={`/accounts/${account.id}`}
      className="flex min-w-0 flex-col gap-1 rounded-2xl bg-card p-4 ring-1 ring-foreground/10 transition-[background-color] hover:bg-muted/40"
    >
      <span className="flex min-w-0 items-center justify-between gap-2">
        <span className="truncate text-[13px] font-medium text-muted-foreground">{account.name}</span>
        {account.sharePercent != null && (
          <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-xs tabular-nums text-muted-foreground">
            {formatPercent(Number(account.sharePercent), { fractionDigits: 0 })}
          </span>
        )}
      </span>
      <CurrencyDisplay
        value={displayBalance}
        className="text-[22px] leading-tight font-semibold tracking-tight tabular-nums text-foreground"
      />
      {withPerformance && (
        <span className="min-w-0 text-xs text-muted-foreground" data-testid={`favourite-performance-${account.id}`}>
          <span className="sr-only">{t('dashboard.portfolioPerformance')}</span>
          {isPnlLoading
            ? <Skeleton className="h-4 w-24" />
            // Unknown is not zero: a range without a known P&L reads as a dash.
            : pnl != null ? <Delta amount={pnl} percent={pnlPct} /> : t('goals.noData')}
        </span>
      )}
    </Link>
  )
}
