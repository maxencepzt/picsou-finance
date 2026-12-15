import { ArrowLeftRight, Eye, FileSpreadsheet, Landmark, type LucideIcon } from 'lucide-react'
import { logoKeyUrl, providerLogoUrl } from '@/lib/provider-logos'
import { normalizeSearch } from '@/lib/utils'

/** The families the "Add a connection" catalog filters on, in display order. */
export const PROVIDER_CATEGORIES = ['banks', 'brokers', 'crypto', 'savings', 'scpi', 'files'] as const
export type ProviderCategory = (typeof PROVIDER_CATEGORIES)[number]

export interface CatalogProvider {
  /**
   * The `?tab=` key of the provider's view on /sync. Never rename one: the Sync-all modal,
   * the bank OAuth callback, `?reconnect=1` and the e2e specs all link to these keys.
   */
  key: string
  labelKey: string
  descKey: string
  category: ProviderCategory
  /** A bundled brand logo; a brand without one falls back to its monogram. */
  logo?: string | null
  /** A generic entry (any bank, any exchange) shows an icon rather than a brand. */
  icon?: LucideIcon
  /** Aliases the search also matches ("ibkr", "boursorama", "transferwise"), lowercase and unaccented. */
  keywords?: string
}

export const CATALOG = [
  { key: 'banks', labelKey: 'sync.banks.title', descKey: 'addAccount.desc.banks', category: 'banks', keywords: 'enable banking psd2 open banking', icon: Landmark },
  { key: 'bourso', labelKey: 'sync.bourso.title', descKey: 'addAccount.desc.bourso', category: 'banks', keywords: 'boursobank boursorama', logo: providerLogoUrl('BoursoBank') },
  { key: 'caisse-epargne', labelKey: 'sync.caisseEpargne.title', descKey: 'addAccount.desc.caisseEpargne', category: 'banks', keywords: 'caisse epargne' },
  { key: 'banque-populaire', labelKey: 'sync.banquePopulaire.title', descKey: 'addAccount.desc.banquePopulaire', category: 'banks', keywords: 'banque populaire' },
  { key: 'cic', labelKey: 'sync.cic.title', descKey: 'addAccount.desc.cic', category: 'banks', keywords: 'cic credit mutuel' },
  { key: 'lbp', labelKey: 'sync.lbp.title', descKey: 'addAccount.desc.lbp', category: 'banks', keywords: 'lbp la banque postale livret', logo: providerLogoUrl('La Banque Postale') },
  { key: 'bnp', labelKey: 'sync.bnp.title', descKey: 'addAccount.desc.bnp', category: 'banks', keywords: 'bnp paribas hello bank' },
  { key: 'fortuneo', labelKey: 'sync.fortuneo.title', descKey: 'addAccount.desc.fortuneo', category: 'banks', keywords: 'fortuneo pea' },
  { key: 'revolut', labelKey: 'sync.revolut.title', descKey: 'addAccount.desc.revolut', category: 'banks', keywords: 'revolut neobanque' },
  { key: 'amex', labelKey: 'sync.amex.title', descKey: 'addAccount.desc.amex', category: 'banks', keywords: 'amex american express carte' },
  { key: 'simplefin', labelKey: 'sync.simplefin.title', descKey: 'addAccount.desc.simplefin', category: 'banks', keywords: 'simplefin us' },
  { key: 'wise', labelKey: 'sync.wise.title', descKey: 'addAccount.desc.wise', category: 'banks', keywords: 'wise jars transferwise' },
  { key: 'yomoni', labelKey: 'sync.yomoni.title', descKey: 'addAccount.desc.yomoni', category: 'brokers', keywords: 'yomoni suravenir assurance vie gestion pilotee' },
  { key: 'tr', labelKey: 'sync.tr.title', descKey: 'addAccount.desc.tr', category: 'brokers', keywords: 'trade republic etf', logo: providerLogoUrl('Trade Republic') },
  { key: 'bourse-direct', labelKey: 'sync.bourseDirect.title', descKey: 'addAccount.desc.bourseDirect', category: 'brokers', keywords: 'bourse direct pea cto' },
  { key: 'degiro', labelKey: 'sync.degiro.title', descKey: 'addAccount.desc.degiro', category: 'brokers', keywords: 'degiro courtier' },
  { key: 'ibkr', labelKey: 'sync.ibkr.title', descKey: 'addAccount.desc.ibkr', category: 'brokers', keywords: 'ibkr interactive brokers flex' },
  { key: 'exchanges', labelKey: 'sync.exchanges.title', descKey: 'addAccount.desc.exchanges', category: 'crypto', keywords: 'binance meria okx kraken crypto exchange', icon: ArrowLeftRight },
  { key: 'wallets', labelKey: 'sync.wallets.title', descKey: 'addAccount.desc.wallets', category: 'crypto', keywords: 'bitcoin ethereum solana evm wallet', logo: logoKeyUrl('blockchain') },
  { key: 'amundi', labelKey: 'sync.amundi.title', descKey: 'addAccount.desc.amundi', category: 'savings', keywords: 'amundi epargne salariale pee per', logo: providerLogoUrl('Amundi Épargne Salariale') },
  { key: 'cmes', labelKey: 'sync.cmes.title', descKey: 'addAccount.desc.cmes', category: 'savings', keywords: 'cmes credit mutuel cic epargne salariale' },
  { key: 'natixis', labelKey: 'sync.natixis.title', descKey: 'addAccount.desc.natixis', category: 'savings', keywords: 'natixis interepargne pee per' },
  { key: 'corum', labelKey: 'sync.corum.title', descKey: 'addAccount.desc.corum', category: 'scpi', keywords: 'corum scpi assurance vie' },
  { key: 'sofidy', labelKey: 'sync.sofidy.title', descKey: 'addAccount.desc.sofidy', category: 'scpi', keywords: 'sofidy scpi immobilier' },
  { key: 'premiere-brique', labelKey: 'sync.premiereBrique.title', descKey: 'addAccount.desc.premiereBrique', category: 'scpi', keywords: 'la premiere brique lpb crowdfunding crowdlending immobilier pret' },
  { key: 'louve', labelKey: 'sync.louve.title', descKey: 'addAccount.desc.louve', category: 'scpi', keywords: 'louve invest scpi immobilier', logo: providerLogoUrl('Louve Invest') },
  { key: 'finary', labelKey: 'sync.finary.title', descKey: 'addAccount.desc.finary', category: 'files', keywords: 'finary agregateur patrimoine' },
  { key: 'actual', labelKey: 'sync.actual.title', descKey: 'addAccount.desc.actual', category: 'files', keywords: 'actual budget import sqlite', icon: FileSpreadsheet },
  { key: 'homebank', labelKey: 'sync.homebank.title', descKey: 'addAccount.desc.homebank', category: 'files', keywords: 'homebank import xhb', icon: FileSpreadsheet },
] as const satisfies readonly CatalogProvider[]

/** Not a provider: the account-visibility switches, reached from the page header. */
export const VISIBILITY_VIEW = { key: 'visibility', labelKey: 'sync.visibility.title', icon: Eye } as const

/** Every `?tab=` key /sync answers to. */
export type ViewKey = (typeof CATALOG)[number]['key'] | typeof VISIBILITY_VIEW.key

export function isViewKey(key: string | null | undefined): key is ViewKey {
  return key === VISIBILITY_VIEW.key || catalogEntry(key) !== undefined
}

export function catalogEntry(key: string | null | undefined): CatalogProvider | undefined {
  return (CATALOG as readonly CatalogProvider[]).find((p) => p.key === key)
}

/**
 * The providers matching a search and a category, in catalog order. The search runs on the
 * translated name, description and aliases, accent- and case-insensitive.
 */
export function filterCatalog(
  providers: readonly CatalogProvider[],
  query: string,
  category: ProviderCategory | 'all',
  t: (key: string) => string,
): CatalogProvider[] {
  const needle = normalizeSearch(query)
  return providers.filter((p) =>
    (category === 'all' || p.category === category)
    && (!needle || normalizeSearch(`${t(p.labelKey)} ${t(p.descKey)} ${p.keywords ?? ''}`).includes(needle)))
}
