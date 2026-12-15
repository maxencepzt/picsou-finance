import { Suspense, useState, type ComponentType } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { lazyWithRetry } from '@/lib/chunk-reload'
import { cn } from '@/lib/utils'
import { PanelLoading } from '@/components/sync/ProviderPanel'
import { VISIBILITY_VIEW, catalogEntry, type ViewKey } from './catalog'
import { SyncLine } from './ConnectionRow'
import { ProviderMark } from '@/components/shared/ProviderMark'
import { needsReconnect, useSyncConnections } from './use-sync-connections'

// Each panel is its own chunk: opening /sync loads the overview, not thirty connectors.
const BankSyncTab = lazyWithRetry(() => import('./BankSyncTab').then((m) => ({ default: m.BankSyncTab })))
const CryptoExchangeTab = lazyWithRetry(() => import('./CryptoExchangeTab').then((m) => ({ default: m.CryptoExchangeTab })))
const CryptoWalletTab = lazyWithRetry(() => import('./CryptoWalletTab').then((m) => ({ default: m.CryptoWalletTab })))
const TradeRepublicTab = lazyWithRetry(() => import('./TradeRepublicTab').then((m) => ({ default: m.TradeRepublicTab })))
const RevolutTab = lazyWithRetry(() => import('./RevolutTab').then((m) => ({ default: m.RevolutTab })))
const IbkrTab = lazyWithRetry(() => import('./IbkrTab').then((m) => ({ default: m.IbkrTab })))
const SimplefinTab = lazyWithRetry(() => import('./SimplefinTab').then((m) => ({ default: m.SimplefinTab })))
const YomoniTab = lazyWithRetry(() => import('./YomoniTab').then((m) => ({ default: m.YomoniTab })))
const FinaryTab = lazyWithRetry(() => import('./FinaryTab').then((m) => ({ default: m.FinaryTab })))
const HomeBankTab = lazyWithRetry(() => import('./HomeBankTab').then((m) => ({ default: m.HomeBankTab })))
const BourseDirectTab = lazyWithRetry(() => import('./BourseDirectTab').then((m) => ({ default: m.BourseDirectTab })))
const AccountsVisibilityTab = lazyWithRetry(() => import('./AccountsVisibilityTab').then((m) => ({ default: m.AccountsVisibilityTab })))
const DegiroTab = lazyWithRetry(() => import('./DegiroTab').then((m) => ({ default: m.DegiroTab })))
const AmundiTab = lazyWithRetry(() => import('./AmundiTab').then((m) => ({ default: m.AmundiTab })))
const CmesTab = lazyWithRetry(() => import('./CmesTab').then((m) => ({ default: m.CmesTab })))
const CicTab = lazyWithRetry(() => import('./CicTab').then((m) => ({ default: m.CicTab })))
const LbpTab = lazyWithRetry(() => import('./LbpTab').then((m) => ({ default: m.LbpTab })))
const BnpTab = lazyWithRetry(() => import('./BnpTab').then((m) => ({ default: m.BnpTab })))
const NatixisTab = lazyWithRetry(() => import('./NatixisTab').then((m) => ({ default: m.NatixisTab })))
const AmexTab = lazyWithRetry(() => import('./AmexTab').then((m) => ({ default: m.AmexTab })))
const CorumTab = lazyWithRetry(() => import('./CorumTab').then((m) => ({ default: m.CorumTab })))
const SofidyTab = lazyWithRetry(() => import('./SofidyTab').then((m) => ({ default: m.SofidyTab })))
const PremiereBriqueTab = lazyWithRetry(() => import('./PremiereBriqueTab').then((m) => ({ default: m.PremiereBriqueTab })))
const LouveTab = lazyWithRetry(() => import('./LouveTab').then((m) => ({ default: m.LouveTab })))
const BoursoTab = lazyWithRetry(() => import('./BoursoTab').then((m) => ({ default: m.BoursoTab })))
const CaisseEpargneTab = lazyWithRetry(() => import('./CaisseEpargneTab').then((m) => ({ default: m.CaisseEpargneTab })))
const BanquePopulaireTab = lazyWithRetry(() => import('./BanquePopulaireTab').then((m) => ({ default: m.BanquePopulaireTab })))
const WiseTab = lazyWithRetry(() => import('./WiseTab').then((m) => ({ default: m.WiseTab })))
const FortuneoTab = lazyWithRetry(() => import('./FortuneoTab').then((m) => ({ default: m.FortuneoTab })))
const ActualBudgetTab = lazyWithRetry(() => import('./ActualBudgetTab').then((m) => ({ default: m.ActualBudgetTab })))

/** Each `?tab=` key and the panel its view renders; the type makes a catalog entry without one a compile error. */
const VIEW_PANELS: Record<ViewKey, ComponentType> = {
  banks: BankSyncTab,
  exchanges: CryptoExchangeTab,
  wallets: CryptoWalletTab,
  tr: TradeRepublicTab,
  revolut: RevolutTab,
  bourso: BoursoTab,
  'caisse-epargne': CaisseEpargneTab,
  'banque-populaire': BanquePopulaireTab,
  wise: WiseTab,
  'bourse-direct': BourseDirectTab,
  degiro: DegiroTab,
  ibkr: IbkrTab,
  simplefin: SimplefinTab,
  yomoni: YomoniTab,
  amundi: AmundiTab,
  cmes: CmesTab,
  natixis: NatixisTab,
  cic: CicTab,
  lbp: LbpTab,
  bnp: BnpTab,
  fortuneo: FortuneoTab,
  amex: AmexTab,
  corum: CorumTab,
  sofidy: SofidyTab,
  'premiere-brique': PremiereBriqueTab,
  louve: LouveTab,
  actual: ActualBudgetTab,
  finary: FinaryTab,
  homebank: HomeBankTab,
  [VISIBILITY_VIEW.key]: AccountsVisibilityTab,
}

const DOT = 'size-1.5 shrink-0 rounded-full'

/** Where the provider stands: not connected, its one connection's state, or how many it holds. */
function ViewStatus({ viewKey }: { viewKey: string }) {
  const { t } = useTranslation()
  const [now] = useState(() => Date.now())
  const { connections, isLoading, trActive, revolutRemembered } = useSyncConnections()
  if (isLoading) return null
  const mine = connections.filter((c) => c.viewKey === viewKey)
  if (mine.length === 1) {
    return <SyncLine connection={mine[0]!} now={now} />
  }
  const toReconnect = mine.filter((c) => needsReconnect(c, trActive, revolutRemembered)).length
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 text-xs font-medium text-muted-foreground">
      <span className="inline-flex items-center gap-1.5">
        <span className={cn(DOT, mine.length ? 'bg-gain' : 'bg-muted-foreground')} aria-hidden />
        {mine.length ? t('sync.all.connectionCount', { count: mine.length }) : t('sync.view.notConnected')}
      </span>
      {toReconnect > 0 && (
        <span className="inline-flex items-center gap-1.5 text-warning">
          <span aria-hidden>·</span>
          {t('sync.view.toReconnect', { count: toReconnect })}
        </span>
      )}
    </p>
  )
}

/**
 * One provider's page: a back link, a header (mark, name, what it syncs, where it stands)
 * and the provider's own panel as the body, about 760px wide. Panels render no page header
 * of their own; this frame is the contract they rely on.
 */
export function ProviderView({ viewKey, onBack }: { viewKey: string; onBack: () => void }) {
  const { t } = useTranslation()
  const entry = catalogEntry(viewKey)
  const isVisibility = viewKey === VISIBILITY_VIEW.key
  const Panel = (VIEW_PANELS as Record<string, ComponentType | undefined>)[viewKey]
  if (!Panel || (!entry && !isVisibility)) return null
  const name = t(entry?.labelKey ?? VISIBILITY_VIEW.labelKey)
  // File imports hold no connection; the visibility switches are not a provider at all.
  const hasStatus = entry !== undefined && (entry.category !== 'files' || entry.key === 'finary')

  return (
    <div className="max-w-[47.5rem] space-y-5">
      <Button variant="ghost" size="xs" className="-ml-3 px-3 text-muted-foreground" onClick={onBack}>
        <ArrowLeft />
        {t('sync.title')}
      </Button>
      <header className={cn('flex gap-4', entry ? 'items-start' : 'items-center')}>
        <ProviderMark size="lg" name={name} logo={entry?.logo} icon={entry ? entry.icon : VISIBILITY_VIEW.icon} />
        <div className="min-w-0 space-y-1">
          <h1 className="text-2xl leading-tight font-bold tracking-tight text-balance text-foreground">{name}</h1>
          {entry && <p className="text-sm text-muted-foreground">{t(entry.descKey)}</p>}
          {hasStatus && <ViewStatus viewKey={viewKey} />}
        </div>
      </header>
      <section aria-label={name}>
        <Suspense fallback={<PanelLoading />}>
          <Panel />
        </Suspense>
      </section>
    </div>
  )
}
