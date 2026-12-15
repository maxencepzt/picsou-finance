import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import {
  useBankSyncStatus,
  useProviderStatus,
  useProviderSync,
  useCryptoExchangeStatuses,
  useCryptoWallets,
  useTrSessionStatus,
  useRevolutStatus,
  useStartRevolutSync,
  useSyncProgress,
  useConfirmRevolutSync,
  useFinaryConnectionStatus,
  useRetryBankSync,
  useReconnectBankSync,
  useSyncCryptoExchange,
  useSyncCryptoWallet,
  useSyncTradeRepublic,
  useDegiroSessionStatus,
  useSyncDegiro,
  useIbkrStatus,
  useSyncIbkr,
  useSimplefinStatus,
  useSyncSimplefin,
  useWiseStatus,
  useSyncWise,
  useYomoniStatus,
  useSyncYomoni,
  useLouveStatus,
  useSyncLouve,
} from '@/features/sync/hooks'
import { useAccounts } from '@/features/accounts/hooks'
import { syncKeys } from '@/features/sync/keys'
import { revolutErrorLabel } from '@/features/sync/revolut-phase'
import {
  formatApiError,
  formatCryptoExchangeError,
  formatTrAuthError,
  formatYomoniError,
  getErrorCode,
  isTrSessionDeadError,
} from '@/lib/errors'
import { isHttpUrl } from '@/lib/utils'
import { logoKeyUrl, providerLogoUrl } from '@/lib/provider-logos'
import type { Account, SidecarSessionStatus } from '@/types/api'
import { catalogEntry, type ProviderCategory } from './catalog'

export const REVOLUT_CONNECTION_ID = 'revolut'

/**
 * The provider labels the Banque Populaire sync stamps: the official name of the regional bank the
 * session was opened at (`BanquePopulaireRegion.institutionName()` on the backend), one per region.
 */
const BANQUE_POPULAIRE_PROVIDERS: ReadonlySet<string> = new Set([
  'Banque Populaire Alsace Lorraine Champagne',
  'Banque Populaire Aquitaine Centre Atlantique',
  'Banque Populaire Auvergne Rhône Alpes',
  'Banque Populaire Bourgogne Franche-Comté',
  'BRED Banque Populaire',
  'Banque Populaire Grand Ouest',
  'Banque Populaire Méditerranée',
  'Banque Populaire du Nord',
  'Banque Populaire Occitane',
  'Banque Populaire Rives de Paris',
  'Banque Populaire du Sud',
  'Banque Populaire Val de France',
])

/**
 * A sidecar sync is asynchronous: the request is accepted at once and the job runs on the
 * server, so the row's spinner follows the polled job state rather than the request.
 */
function isJobRunning(syncStatus: string | undefined): boolean {
  return syncStatus === 'QUEUED' || syncStatus === 'RUNNING'
}

type SidecarStatus = SidecarSessionStatus & { savedIdentifier?: string | null }

/**
 * A browser-sidecar connector's row. Its date is the last *successful* import: a later failed
 * attempt must not read as a recent sync. Older servers only send the completion time, which
 * proves a success only when that job succeeded.
 */
function sidecarRow<T extends ProviderType>(type: T, name: string, provider: string | undefined, status: SidecarStatus | undefined) {
  return {
    type, name, provider,
    active: status?.isActive ?? false,
    lastSyncedAt: status?.lastSuccessfulSyncAt
      ?? (status?.syncStatus === 'SUCCESS' ? status.lastSyncCompletedAt : null) ?? null,
    // A first import can fail before the connector created a single account: keep the row.
    hasSession: status != null && (status.isActive || status.syncStatus !== 'IDLE' || status.savedIdentifier != null),
    failed: status?.syncStatus === 'FAILED',
    running: isJobRunning(status?.syncStatus),
    canReconnect: status?.canReconnect === true,
  }
}

export type ProviderType = 'bank' | 'exchange' | 'wallet' | 'tr' | 'finary' | 'bourso' | 'revolut'
  | 'amundi' | 'fortuneo' | 'bourse-direct' | 'degiro' | 'ibkr' | 'simplefin' | 'wise'
  | 'amex' | 'corum' | 'sofidy' | 'louve' | 'caisse-epargne' | 'banque-populaire' | 'lbp' | 'bnp' | 'cmes' | 'natixis' | 'cic'
  | 'yomoni' | 'premiere-brique'

export interface SyncConnection {
  /** The connector's server-side job is queued or running. */
  running?: boolean
  id: string
  providerType: ProviderType
  name: string
  status: string
  lastSyncedAt: string | null
  syncId?: number
  /** Session-based providers open their view to re-authenticate instead of firing a doomed sync. */
  needsReauth?: boolean
  /** Its view can log in again from stored credentials, so the row asks it to start at once. */
  canReconnect?: boolean
  /** The `?tab=` key of the provider's view on /sync. */
  viewKey: string
  /** The family it belongs to in the catalog, shown as the row's kind. */
  category: ProviderCategory
  logo: string | null
}

const VIEW_KEY: Partial<Record<ProviderType, string>> = { bank: 'banks', exchange: 'exchanges', wallet: 'wallets' }

/** The other providers are named like their view. */
function viewKeyOf(type: ProviderType): string {
  return VIEW_KEY[type] ?? type
}

/** connected / never synced / to reconnect / last run failed: the four states a row shows. */
export type ConnectionState = 'connected' | 'never' | 'expired' | 'error'

export function connectionState(c: SyncConnection): ConnectionState {
  switch (c.status) {
    case 'FAILED':
    case 'ERROR':
      return 'error'
    case 'SESSION_EXPIRED':
    case 'EXPIRED':
    case 'TOTP_REQUIRED':
    case 'NO_ACCOUNTS': // Enable Banking authorised the consent but shared no account (restricted mode).
      return 'expired'
    default:
      return c.lastSyncedAt ? 'connected' : 'never'
  }
}

/**
 * The Sync-page view a row's button opens instead of syncing in place, or undefined when the
 * row syncs inline. Single source of truth for both the row button and the batch filter
 * (`isBatchSyncable`) so the two cannot disagree about who navigates:
 * - Finary is a manual two-phase import;
 * - an expired session re-authenticates through its own view's form;
 * - Revolut without remembered credentials needs the phone+passcode form (and a mobile approval).
 */
export function ownTab(c: SyncConnection, revolutRemembered: boolean): string | undefined {
  if (c.providerType === 'finary') return 'finary'
  if (c.needsReauth) return c.viewKey
  if (c.providerType === 'revolut' && !revolutRemembered) return 'revolut'
  return undefined
}

/** The link a row opens: its view, asking it to reconnect at once when credentials are stored. */
export function ownTabHref(c: SyncConnection, tab: string): string {
  return `/sync?tab=${tab}${c.needsReauth && c.canReconnect ? '&reconnect=1' : ''}`
}

/**
 * The rows that cannot sync until the user does something: a lapsed session, a Trade Republic
 * without a session, a Revolut without remembered credentials, a dead bank consent. Finary
 * is not one of them: it is connected, its sync merely runs from its own view.
 */
export function needsReconnect(c: SyncConnection, trActive: boolean, revolutRemembered: boolean): boolean {
  if (c.providerType === 'finary') return c.status === 'TOTP_REQUIRED'
  if (c.providerType === 'tr') return !trActive
  if (c.providerType === 'revolut') return !revolutRemembered
  if (c.providerType === 'bank') return c.status === 'EXPIRED' || c.status === 'FAILED' || c.status === 'NO_ACCOUNTS'
  return c.needsReauth === true
}

/** Every connection of the member, from the status of each connector. */
export function useSyncConnections() {
  const { data: banks, isLoading: banksLoading } = useBankSyncStatus()
  const { data: exchanges, isLoading: exchangesLoading } = useCryptoExchangeStatuses()
  const { data: wallets, isLoading: walletsLoading } = useCryptoWallets()
  const { data: trStatus } = useTrSessionStatus()
  const { data: boursoStatus } = useProviderStatus('bourso')
  const { data: caisseEpargneStatus } = useProviderStatus('caisseEpargne')
  const { data: banquePopulaireStatus } = useProviderStatus('banquePopulaire')
  const { data: lbpStatus } = useProviderStatus('lbp')
  const { data: bnpStatus } = useProviderStatus('bnp')
  const { data: revolutStatus } = useRevolutStatus()
  const { data: finaryStatus } = useFinaryConnectionStatus()
  const { data: amundiStatus } = useProviderStatus('amundi')
  const { data: fortuneoStatus } = useProviderStatus('fortuneo')
  const { data: bourseDirectStatus } = useProviderStatus('bourseDirect')
  const { data: degiroStatus } = useDegiroSessionStatus()
  const { data: ibkrStatus } = useIbkrStatus()
  const { data: simplefinStatus } = useSimplefinStatus()
  const { data: wiseStatus } = useWiseStatus()
  const { data: yomoniStatus } = useYomoniStatus()
  const { data: amexStatus } = useProviderStatus('amex')
  const { data: corumStatus } = useProviderStatus('corum')
  const { data: sofidyStatus } = useProviderStatus('sofidy')
  const { data: premiereBriqueStatus } = useProviderStatus('premiereBrique')
  const { data: louveStatus } = useLouveStatus()
  const { data: cmesStatus } = useProviderStatus('cmes')
  const { data: natixisStatus } = useProviderStatus('natixis')
  const { data: cicStatus } = useProviderStatus('cic')
  const { data: accounts } = useAccounts()

  const trActive = trStatus?.isActive === true
  const revolutRemembered = revolutStatus?.remembered === true

  // Show TR if: there are active TR accounts, the session is active, or the session
  // is deactivated but a sync once ran on it. This keeps TR visible even when accounts were
  // soft-deleted — the session still exists and the user can reconnect from here.
  // isActive=false + no sync ever started means no session has ever been created → hide TR.
  const hasTrSession = trStatus?.isActive === true
    || trStatus?.lastSyncStartedAt != null
    || trStatus?.lastSyncCompletedAt != null
  const hasTrAccount = (accounts?.some(a => a.provider === 'Trade Republic') ?? false) || hasTrSession
  // Same "keep visible across soft-delete" rule as TR — see comment above.
  // Remembered credentials play the role expiresAt played for TR: they mean
  // a Revolut connection exists even if every synced account was soft-deleted.
  const hasRevolutSession = revolutStatus?.connected === true || revolutStatus?.remembered === true
  const hasRevolutAccount = (accounts?.some(a => a.provider === 'Revolut') ?? false) || hasRevolutSession

  /**
   * The connectors that hold one session per member. Each is listed when its session is live
   * *or* the user still has accounts from it — a dead session must stay visible and
   * re-authenticatable rather than disappear from the list, the same rule Trade Republic
   * already followed. `provider` is the exact string the connector stamps on the accounts it
   * creates (see each service's PROVIDER constant). CORUM, Sofidy and Louve Invest also match an
   * account through its SCPI fund code: a manual SCPI they adopted keeps the provider the user typed.
   * Banque Populaire stamps its regional bank's name, so it matches any of those labels.
   */
  const sessionProviders = useMemo(() => [
    sidecarRow('amundi', 'Amundi', 'Amundi Épargne Salariale', amundiStatus),
    sidecarRow('fortuneo', 'Fortuneo', 'Fortuneo', fortuneoStatus),
    sidecarRow('bourso', 'BoursoBank', 'BoursoBank', boursoStatus),
    sidecarRow('caisse-epargne', "Caisse d'Epargne", "Caisse d'Epargne", caisseEpargneStatus),
    {
      // No exact `provider`: every Banque Populaire label goes through `ownsAccount`, so a
      // manual account carrying one (picked from the bank catalog or typed) never shows a
      // session row: this connector never synced it.
      ...sidecarRow('banque-populaire', 'Banque Populaire', undefined, banquePopulaireStatus),
      ownsAccount: (a: Account) =>
        !a.isManual && a.provider != null && BANQUE_POPULAIRE_PROVIDERS.has(a.provider),
    },
    sidecarRow('lbp', 'La Banque Postale', 'La Banque Postale', lbpStatus),
    sidecarRow('bnp', 'BNP Paribas / Hello bank!', 'BNP Paribas', bnpStatus),
    sidecarRow('bourse-direct', 'Bourse Direct', 'Bourse Direct', bourseDirectStatus),
    {
      type: 'degiro' as const, name: 'DEGIRO', provider: 'DEGIRO',
      active: degiroStatus?.isActive ?? false, lastSyncedAt: degiroStatus?.lastSyncedAt ?? null,
      failed: degiroStatus?.status === 'FAILED',
      // DEGIRO says so explicitly; the others only ever report an inactive session.
      reauth: degiroStatus?.status === 'REAUTH_REQUIRED',
    },
    {
      // `connected` stays true through a failed sync -- the Flex connection exists, it is the
      // last run that broke -- so without `failed` an errored IBKR row would read as healthy.
      type: 'ibkr' as const, name: 'Interactive Brokers', provider: 'Interactive Brokers',
      active: ibkrStatus?.connected ?? false, lastSyncedAt: ibkrStatus?.lastSyncedAt ?? null,
      failed: ibkrStatus?.status === 'ERROR',
    },
    {
      type: 'simplefin' as const, name: 'SimpleFIN', provider: 'SimpleFIN',
      active: simplefinStatus?.connected ?? false, lastSyncedAt: simplefinStatus?.lastSyncedAt ?? null,
      failed: simplefinStatus?.status === 'ERROR',
    },
    {
      type: 'wise' as const, name: 'Wise Jars', provider: 'Wise Jars',
      active: wiseStatus?.connected ?? false, lastSyncedAt: wiseStatus?.lastSyncedAt ?? null,
      failed: wiseStatus?.status === 'ERROR' || wiseStatus?.status === 'REAUTH_REQUIRED',
      // A refused token only clears with a new one, pasted on the Wise view.
      reauth: wiseStatus?.status === 'REAUTH_REQUIRED',
    },
    {
      type: 'yomoni' as const, name: 'Yomoni', provider: 'Yomoni',
      active: yomoniStatus?.connected ?? false, lastSyncedAt: yomoniStatus?.lastSyncedAt ?? null,
      failed: yomoniStatus?.status === 'ERROR' || yomoniStatus?.status === 'REAUTH_REQUIRED',
      // Rejected credentials only clear with a new login, on the Yomoni view.
      reauth: yomoniStatus?.status === 'REAUTH_REQUIRED',
    },
    sidecarRow('amex', 'American Express', 'American Express', amexStatus),
    {
      ...sidecarRow('corum', 'CORUM', 'CORUM', corumStatus),
      ownsAccount: (a: Account) => a.scpi?.corumFundCode != null,
    },
    {
      ...sidecarRow('sofidy', 'Sofidy', 'Sofidy', sofidyStatus),
      ownsAccount: (a: Account) => a.scpi?.sofidyFundCode != null,
    },
    sidecarRow('premiere-brique', 'La Première Brique', 'La Première Brique', premiereBriqueStatus),
    {
      type: 'louve' as const, name: 'Louve Invest', provider: 'Louve Invest',
      ownsAccount: (a: Account) => a.scpi?.louveFundCode != null,
      active: louveStatus?.connected ?? false, lastSyncedAt: louveStatus?.lastSyncedAt ?? null,
      failed: louveStatus?.status === 'ERROR' || louveStatus?.status === 'REAUTH_REQUIRED',
      // A refused grant only clears with a new consent, given from the Louve Invest view.
      reauth: louveStatus?.status === 'REAUTH_REQUIRED',
    },
    sidecarRow('cmes', 'Crédit Mutuel / CIC Épargne Salariale', 'Crédit Mutuel Épargne Salariale', cmesStatus),
    sidecarRow('natixis', 'Natixis Interépargne', 'Natixis Interépargne', natixisStatus),
    // Crédit Mutuel also names Enable Banking accounts: only match CIC by name.
    sidecarRow('cic', 'CIC / Crédit Mutuel (livrets)', 'CIC', cicStatus),
  ], [cicStatus, cmesStatus, natixisStatus, amexStatus, corumStatus, sofidyStatus, premiereBriqueStatus, louveStatus, amundiStatus, fortuneoStatus, boursoStatus, caisseEpargneStatus, banquePopulaireStatus, lbpStatus, bnpStatus, bourseDirectStatus, degiroStatus, ibkrStatus, simplefinStatus, wiseStatus, yomoniStatus])

  // Memoized so its identity is stable across renders — the sync callbacks depend on it.
  const connections = useMemo<SyncConnection[]>(() => {
    const list: SyncConnection[] = []
    const push = (c: Omit<SyncConnection, 'viewKey' | 'category' | 'logo'> & { logo?: string | null }) => {
      const viewKey = viewKeyOf(c.providerType)
      const entry = catalogEntry(viewKey)
      list.push({ ...c, viewKey, category: entry?.category ?? 'banks', logo: c.logo ?? entry?.logo ?? null })
    }
    banks?.filter(b => b.status !== 'CREATED').forEach(b => push({
      id: `bank-${b.id}`, providerType: 'bank', name: b.institutionName,
      status: b.errorCode === 'ENABLE_BANKING_NO_ACCOUNTS' ? 'NO_ACCOUNTS' : b.status,
      lastSyncedAt: b.lastSyncedAt, syncId: b.id,
      // The connection carries no logo; the accounts it created do (Enable Banking catalog).
      logo: accounts?.find(a => a.provider === b.institutionName && a.logoUrl)?.logoUrl ?? null,
    }))
    exchanges?.forEach(e => push({
      id: `exchange-${e.id}`, providerType: 'exchange', name: e.exchangeType, status: e.status,
      lastSyncedAt: e.lastSyncedAt, syncId: e.id, logo: providerLogoUrl(e.exchangeType),
    }))
    wallets?.forEach(w => push({
      id: `wallet-${w.id}`, providerType: 'wallet', name: w.label || `${w.chain} - ${w.address.slice(0, 8)}...`,
      status: 'CONNECTED', lastSyncedAt: w.lastSyncedAt, syncId: w.id, logo: logoKeyUrl('blockchain'),
    }))
    // Show TR when user has a TR account, regardless of session status
    if (hasTrAccount) {
      const trAccount = accounts?.find(a => a.provider === 'Trade Republic')
      push({
        id: 'tr', providerType: 'tr', name: 'Trade Republic',
        status: trActive ? 'active' : 'SESSION_EXPIRED',
        lastSyncedAt: trAccount?.lastSyncedAt ?? null,
        running: isJobRunning(trStatus?.syncStatus),
      })
    }
    for (const provider of sessionProviders) {
      const hasAccount = accounts?.some(a =>
        (provider.provider !== undefined && a.provider === provider.provider)
        || ('ownsAccount' in provider && provider.ownsAccount?.(a) === true)) ?? false
      const hasSession = 'hasSession' in provider && provider.hasSession === true
      if (!provider.active && !hasSession && !hasAccount) continue
      push({
        id: provider.type,
        providerType: provider.type,
        name: provider.name,
        // A failed run is reported as such rather than as "active": the session may well still
        // be live, but a row that reads healthy while its last sync errored is the state a
        // user never thinks to look into.
        status: provider.failed ? 'FAILED' : provider.active ? 'active' : 'SESSION_EXPIRED',
        lastSyncedAt: provider.lastSyncedAt,
        // A failure is not automatically a credential problem -- a Flex outage or a rate limit
        // clears on its own -- so a failed-but-live session keeps its retry button. Only a
        // session that is gone, or one the provider explicitly flags, goes to its view.
        needsReauth: !provider.active || ('reauth' in provider && provider.reauth === true),
        canReconnect: 'canReconnect' in provider && provider.canReconnect,
        running: 'running' in provider && provider.running === true,
        logo: providerLogoUrl(provider.provider),
      })
    }
    if (hasRevolutAccount) {
      const revolutAccount = accounts?.find(a => a.provider === 'Revolut')
      push({
        id: REVOLUT_CONNECTION_ID, providerType: 'revolut', name: 'Revolut',
        status: revolutRemembered ? 'active' : 'SESSION_EXPIRED',
        lastSyncedAt: revolutAccount?.lastSyncedAt ?? revolutStatus?.lastSyncedAt ?? null,
      })
    }
    if (finaryStatus?.connected) {
      push({
        id: 'finary', providerType: 'finary', name: 'Finary',
        status: finaryStatus.status || 'CONNECTED',
        lastSyncedAt: finaryStatus.lastSyncedAt,
      })
    }
    return list
  }, [banks, exchanges, wallets, hasTrAccount, accounts, trActive, trStatus?.syncStatus, hasRevolutAccount, revolutRemembered, revolutStatus?.lastSyncedAt, finaryStatus, sessionProviders])

  return {
    connections,
    isLoading: banksLoading || exchangesLoading || walletsLoading,
    trActive,
    /** Phone stored with an ended Trade Republic session: its login then asks for the PIN only. */
    trMaskedPhone: trStatus?.maskedPhone ?? null,
    revolutRemembered,
  }
}

interface ConnectionSyncOptions {
  connections: SyncConnection[]
  trActive: boolean
  revolutRemembered: boolean
  /** The Trade Republic session turned out dead mid-sync: the caller offers a login. */
  onTrSessionDead?: () => void
}

/**
 * Syncs connections in place: one row, or every row a click can complete ("Sync all"),
 * with each row's spinner, error and success tracked by connection id.
 */
export function useConnectionSync({ connections, trActive, revolutRemembered, onTrSessionDead }: ConnectionSyncOptions) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()

  const retryBankMutation = useRetryBankSync()
  const reconnectBankMutation = useReconnectBankSync()
  const syncExchangeMutation = useSyncCryptoExchange()
  const syncWalletMutation = useSyncCryptoWallet()
  const syncTrMutation = useSyncTradeRepublic()
  const syncBoursoMutation = useProviderSync('bourso')
  const syncCaisseEpargneMutation = useProviderSync('caisseEpargne')
  const syncBanquePopulaireMutation = useProviderSync('banquePopulaire')
  const syncLbpMutation = useProviderSync('lbp')
  const syncBnpMutation = useProviderSync('bnp')
  const syncAmundiMutation = useProviderSync('amundi')
  const syncFortuneoMutation = useProviderSync('fortuneo')
  const syncBourseDirectMutation = useProviderSync('bourseDirect')
  const syncDegiroMutation = useSyncDegiro()
  const syncIbkrMutation = useSyncIbkr()
  const syncSimplefinMutation = useSyncSimplefin()
  const syncWiseMutation = useSyncWise()
  const syncYomoniMutation = useSyncYomoni()
  const startRevolutMutation = useStartRevolutSync()
  const confirmRevolutMutation = useConfirmRevolutSync()
  const syncAmexMutation = useProviderSync('amex')
  const syncCorumMutation = useProviderSync('corum')
  const syncSofidyMutation = useProviderSync('sofidy')
  const syncPremiereBriqueMutation = useProviderSync('premiereBrique')
  const syncLouveMutation = useSyncLouve()
  const syncCmesMutation = useProviderSync('cmes')
  const syncNatixisMutation = useProviderSync('natixis')
  const syncCicMutation = useProviderSync('cic')

  const [syncingIds, setSyncingIds] = useState<Set<string>>(() => new Set())
  /** Rows whose last sync from here succeeded, for the in-row confirmation. */
  const [syncedIds, setSyncedIds] = useState<Set<string>>(() => new Set())
  /** The rows the last "Sync all" started, to count its progress. */
  const [batchIds, setBatchIds] = useState<string[]>([])
  // Per-connection sync/retry errors, keyed by connection id
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})

  // Remembered-Revolut in-place sync: a discovery job runs in the background (202 + progress),
  // polled until it finishes, then everything found is confirmed. Mirrors RevolutTab's quick sync.
  const [revolutPolling, setRevolutPolling] = useState(false)
  const revolutProgress = useSyncProgress('revolut', revolutPolling)
  const prevRevolutRunningRef = useRef<boolean | undefined>(undefined)

  const setRowError = useCallback((id: string, message: string) => {
    setRowErrors(prev => ({ ...prev, [id]: message }))
  }, [])
  const clearRowError = useCallback((id: string) => setRowErrors(prev => {
    if (!(id in prev)) return prev
    const next = { ...prev }
    delete next[id]
    return next
  }), [])
  const clearSyncing = useCallback((id: string) => setSyncingIds(prev => {
    const next = new Set(prev)
    next.delete(id)
    return next
  }), [])
  const markSynced = useCallback((id: string) => {
    clearRowError(id)
    setSyncedIds(prev => new Set(prev).add(id))
  }, [clearRowError])

  /**
   * Fires the in-place sync of one row. Never navigates: callers must have routed rows that
   * own a surface (`ownTab`) beforehand, which is why the batch path calls this directly.
   */
  const syncInPlace = useCallback((connection: SyncConnection) => {
    const id = connection.id
    setSyncingIds(prev => new Set(prev).add(id))
    setSyncedIds(prev => {
      if (!prev.has(id)) return prev
      const next = new Set(prev)
      next.delete(id)
      return next
    })

    /** Row-scoped mutation callbacks: clear the spinner, and show the row's error on failure. */
    const rowCallbacks = (formatError: (err: unknown) => string) => ({
      onSettled: () => clearSyncing(id),
      onSuccess: () => markSynced(id),
      onError: (err: unknown) => setRowError(id, formatError(err)),
    })
    const generic = rowCallbacks((err: unknown) => formatApiError(err, t, 'common.errors.serverError'))

    switch (connection.providerType) {
      case 'bank':
        if (connection.syncId !== undefined) retryBankMutation.mutate(connection.syncId, {
          ...generic,
          onError: (err: unknown) => {
            // The refetched status turns the row NO_ACCOUNTS, which explains itself.
            if (getErrorCode(err) === 'ENABLE_BANKING_NO_ACCOUNTS') clearRowError(id)
            else generic.onError(err)
          },
        })
        break
      case 'exchange':
        if (connection.syncId !== undefined) {
          syncExchangeMutation.mutate(connection.syncId,
            rowCallbacks(err => formatCryptoExchangeError(err, t, 'common.errors.serverError')))
        }
        break
      case 'wallet':
        if (connection.syncId !== undefined) syncWalletMutation.mutate(connection.syncId, generic)
        break
      case 'tr':
        syncTrMutation.mutate(undefined, {
          onSettled: () => clearSyncing(id),
          onSuccess: () => markSynced(id),
          onError: (err: unknown) => {
            setRowError(id, formatTrAuthError(err, t))
            // Session truly dead (refresh rejected or session cleared): refetch
            // the now-inactive status and let the caller offer the phone/PIN form.
            if (isTrSessionDeadError(err)) {
              queryClient.invalidateQueries({ queryKey: syncKeys.tr() })
              onTrSessionDead?.()
            }
          },
        })
        break
      case 'bourso': syncBoursoMutation.mutate(undefined, generic); break
      case 'caisse-epargne': syncCaisseEpargneMutation.mutate(undefined, generic); break
      case 'banque-populaire': syncBanquePopulaireMutation.mutate(undefined, generic); break
      case 'lbp': syncLbpMutation.mutate(undefined, generic); break
      case 'bnp': syncBnpMutation.mutate(undefined, generic); break
      case 'amundi': syncAmundiMutation.mutate(undefined, generic); break
      case 'fortuneo': syncFortuneoMutation.mutate(undefined, generic); break
      case 'bourse-direct': syncBourseDirectMutation.mutate(undefined, generic); break
      case 'degiro': syncDegiroMutation.mutate(undefined, generic); break
      case 'ibkr': syncIbkrMutation.mutate(undefined, generic); break
      case 'simplefin': syncSimplefinMutation.mutate(undefined, generic); break
      case 'wise': syncWiseMutation.mutate(undefined, generic); break
      case 'yomoni':
        syncYomoniMutation.mutate(undefined, rowCallbacks(err => formatYomoniError(err, t, 'sync.yomoni.errors.syncFailed')))
        break
      case 'amex': syncAmexMutation.mutate(undefined, generic); break
      case 'corum': syncCorumMutation.mutate(undefined, generic); break
      case 'sofidy': syncSofidyMutation.mutate(undefined, generic); break
      case 'premiere-brique': syncPremiereBriqueMutation.mutate(undefined, generic); break
      case 'louve': syncLouveMutation.mutate(undefined, generic); break
      case 'cmes': syncCmesMutation.mutate(undefined, generic); break
      case 'natixis': syncNatixisMutation.mutate(undefined, generic); break
      case 'cic': syncCicMutation.mutate(undefined, generic); break
      case 'revolut':
        // Remembered credentials: a blank body makes the backend fall back to them. The spinner
        // stays on until the discover → confirm effect below finishes or fails.
        clearRowError(id)
        prevRevolutRunningRef.current = undefined
        startRevolutMutation.mutate({}, {
          onSuccess: () => {
            // The hook caches the start response before this callback. Arm the transition
            // explicitly so a discovery that already finished is handled on the next effect.
            prevRevolutRunningRef.current = true
            setRevolutPolling(true)
          },
          onError: (err: unknown) => {
            setRowError(id, formatApiError(err, t, 'common.errors.serverError'))
            queryClient.invalidateQueries({ queryKey: syncKeys.revolut() })
            prevRevolutRunningRef.current = undefined
            setRevolutPolling(false)
            clearSyncing(id)
          },
        })
        break
      case 'finary':
        // Unreachable: Finary always owns its view (see `ownTab`). Kept so the switch stays exhaustive.
        clearSyncing(id)
        break
    }
  }, [
    retryBankMutation, syncExchangeMutation, syncWalletMutation, syncTrMutation, syncBoursoMutation,
    syncCaisseEpargneMutation, syncBanquePopulaireMutation, syncLbpMutation, syncBnpMutation, syncAmundiMutation, syncFortuneoMutation, syncBourseDirectMutation,
    syncDegiroMutation, syncIbkrMutation, syncSimplefinMutation, syncWiseMutation, syncYomoniMutation, startRevolutMutation, syncAmexMutation,
    syncCorumMutation, syncSofidyMutation, syncPremiereBriqueMutation, syncLouveMutation, syncCmesMutation, syncNatixisMutation, syncCicMutation, queryClient, t,
    clearSyncing, markSynced, setRowError, clearRowError, onTrSessionDead,
  ])

  // Revolut discovery job finished: surface its error, or confirm everything
  // it found. remember=true because confirmSync clears the stored credentials otherwise — this
  // row only syncs in place *because* the session is remembered. voluntary=false keeps accounts
  // the user deleted from coming back.
  useEffect(() => {
    const running = revolutProgress.data?.running
    if (revolutPolling && prevRevolutRunningRef.current === true && running === false) {
      setRevolutPolling(false)
      const data = revolutProgress.data
      const stopSpinner = () => setSyncingIds(prev => {
        const next = new Set(prev)
        next.delete(REVOLUT_CONNECTION_ID)
        return next
      })
      const setError = (message: string) => setRowErrors(prev => ({ ...prev, [REVOLUT_CONNECTION_ID]: message }))
      if (data?.error) {
        setError(revolutErrorLabel(t, data))
        queryClient.invalidateQueries({ queryKey: syncKeys.revolut() })
        stopSpinner()
      } else if (data && data.discovered.length > 0) {
        confirmRevolutMutation.mutate(
          { selectedExternalIds: data.discovered.map(d => d.externalId), remember: true, voluntary: false },
          {
            onSuccess: () => markSynced(REVOLUT_CONNECTION_ID),
            onError: (err: unknown) => setError(formatApiError(err, t, 'common.errors.serverError')),
            onSettled: stopSpinner,
          },
        )
      } else {
        stopSpinner()
      }
    }
    prevRevolutRunningRef.current = running
    // revolutProgress.data/confirmRevolutMutation/t are read through the running dep on purpose
    // (same pattern as RevolutTab) — the mutation object is a fresh one every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revolutPolling, revolutProgress.data?.running])

  // "Sync all" only fires what a single click can actually complete in place: every row that
  // owns a surface (`ownTab`) is excluded, as is TR without a session (inline auth). Those rows
  // keep their own button. The batch calls `syncInPlace` directly, so it can never navigate.
  const isBatchSyncable = useCallback((c: SyncConnection) =>
    !ownTab(c, revolutRemembered) && !(c.providerType === 'tr' && !trActive)
    // Only a new consent can share accounts with an empty Enable Banking session.
    && c.status !== 'NO_ACCOUNTS'
  , [trActive, revolutRemembered])

  const batchable = useMemo(() => connections.filter((c) => isBatchSyncable(c)), [connections, isBatchSyncable])

  const syncAll = useCallback(() => {
    // A row whose server-side job is already queued or running is left alone.
    const started = batchable.filter(c => !syncingIds.has(c.id) && !c.running)
    setBatchIds(started.map(c => c.id))
    started.forEach(syncInPlace)
  }, [batchable, syncingIds, syncInPlace])

  /** Starts the bank's OAuth flow again (dead requisition, expired consent), then leaves the app. */
  const reconnectBank = useCallback((connection: SyncConnection) => {
    if (connection.syncId === undefined) return
    reconnectBankMutation.mutate(connection.syncId, {
      onSuccess: (data) => {
        clearRowError(connection.id)
        if (!data.authLink) return
        // Never follow a non-HTTP link (javascript:, data:) the server would hand back.
        if (!isHttpUrl(data.authLink)) {
          setRowError(connection.id, t('sync.banks.initiateError'))
          return
        }
        window.location.href = data.authLink
      },
      onError: (err: unknown) => setRowError(connection.id, formatApiError(err, t, 'sync.banks.initiateError')),
    })
  }, [reconnectBankMutation, setRowError, clearRowError, t])

  const batchDone = batchIds.filter(id => !syncingIds.has(id)).length
  // A row also spins while its server-side job is queued or running, whoever started it.
  const busyIds = useMemo(() => {
    const running = connections.filter(c => c.running).map(c => c.id)
    return running.length ? new Set([...syncingIds, ...running]) : syncingIds
  }, [connections, syncingIds])
  return {
    /** A sync or a bank reconnect is in flight: the modal must stay mounted until it ends. */
    active: busyIds.size > 0 || reconnectBankMutation.isPending,
    syncingIds: busyIds,
    syncedIds,
    rowErrors,
    syncInPlace,
    isBatchSyncable,
    batchableCount: batchable.length,
    /** Every row "Sync all" could start is already syncing, from here or on the server. */
    batchBusy: batchable.length > 0 && batchable.every(c => busyIds.has(c.id)),
    syncAll,
    /** Progress of the last "Sync all" while it runs, else null. */
    batchProgress: batchDone < batchIds.length ? { done: batchDone, total: batchIds.length } : null,
    reconnectBank,
    /** Pending state scoped to one bank row — the mutation is shared across rows. */
    isReconnectingBank: (c: SyncConnection) =>
      reconnectBankMutation.isPending && reconnectBankMutation.variables === c.syncId,
  }
}
