import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlignJustify, ChevronRight, Info, LayoutGrid, Pencil, PieChart, RefreshCw } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { badgeVariants } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { SegmentedControl } from '@/components/shared/SegmentedControl'
import { CurrencyDisplay } from '@/components/shared/CurrencyDisplay'
import { OTHERS_SLICE_COLOR, SLICE_PALETTE } from '@/lib/chart-palette'
import { cn, formatDecimal, formatPercent, translateInsightLabel } from '@/lib/utils'
import { useRefreshSecurityProfiles } from '@/features/analysis/hooks'
import { HoldingClassificationModal } from './HoldingClassificationModal'
import { UnclassifiedBreakdownDialog } from './UnclassifiedBreakdownDialog'
import {
  axisUnclassifiedValue,
  headlineAxis as resolveHeadlineAxis,
  isIncompleteCompositionOnly,
  type DiversificationAxis,
} from './unclassified'
import { SliceContributors } from './SliceContributors'
import { BreakdownDonut, BreakdownTreemap, type BreakdownView } from '@/components/shared/BreakdownChart'
import type {
  Diversification,
  DiversificationBreakdown,
  DiversificationSecurity,
  DiversificationSlice,
  UnclassifiedLine,
} from '@/types/api'

/** Longest list shown before it is cut; the rest are reachable from the holdings table. */
const MAX_UNCLASSIFIED_SHOWN = 8

const VIEWS: { value: BreakdownView; icon: LucideIcon; labelKey: string }[] = [
  { value: 'bar', icon: AlignJustify, labelKey: 'analysis.diversification.views.bar' },
  { value: 'donut', icon: PieChart, labelKey: 'analysis.diversification.views.donut' },
  { value: 'treemap', icon: LayoutGrid, labelKey: 'analysis.diversification.views.treemap' },
]

/**
 * Remembered locally: how someone likes to look at a chart is not worth a round trip, and a
 * server-side preference would have to be migrated, synced and shared across members who may
 * well disagree.
 */
const VIEW_STORAGE_KEY = 'picsou.diversification.view'

function storedView(): BreakdownView {
  if (typeof window === 'undefined') return 'bar'
  const saved = window.localStorage.getItem(VIEW_STORAGE_KEY)
  return saved === 'donut' || saved === 'treemap' ? saved : 'bar'
}

/** Below this a slice is thinner than a hairline; it joins the remainder instead. */
const MIN_VISIBLE_PERCENT = 0.5

function scoreTone(score: number): string {
  if (score >= 75) return 'text-gain'
  if (score >= 50) return 'text-warning'
  return 'text-loss'
}

/** The unclassified amount, openable: it lists the positions behind it and how to classify them. */
function UnclassifiedBadgeButton({
  amountEur,
  ariaLabel,
  onClick,
}: {
  amountEur: number
  ariaLabel: string
  onClick: () => void
}) {
  const { t } = useTranslation()
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={ariaLabel}
      className={cn(badgeVariants({ variant: 'outline' }), 'cursor-pointer gap-1 tabular-nums hover:bg-muted')}
    >
      <CurrencyDisplay value={amountEur} className="text-foreground" />{' '}
      <span>{t('analysis.diversification.unclassified')}</span>
      <ChevronRight className="size-3 text-muted-foreground" aria-hidden="true" />
    </button>
  )
}

/** Merges hairline slices into an explicit `other` slice so legend and drill-down stay aligned. */
function mergeOtherSlice(
  base: DiversificationSlice,
  hairlines: DiversificationSlice[],
  mergedPercent: number,
): DiversificationSlice {
  const all = [base, ...hairlines]
  const valueEur = Math.round(all.reduce((acc, s) => acc + s.valueEur, 0) * 100) / 100
  const byTicker = new Map<string, number>()
  let foldedEur = 0
  let foldedCount = 0
  for (const slice of all) {
    let namedInSlice = 0
    for (const c of slice.contributors) {
      if (c.ticker == null) {
        foldedEur += c.valueEur
        foldedCount += Math.max(1, slice.contributorCount - (slice.contributors.length - 1))
      } else {
        namedInSlice += 1
        byTicker.set(c.ticker, (byTicker.get(c.ticker) ?? 0) + c.valueEur)
      }
    }
    if (namedInSlice === 0 && slice.contributors.length === 0 && slice.contributorCount > 0) {
      foldedCount += slice.contributorCount
    }
  }
  const contributors: DiversificationSlice['contributors'] = [...byTicker.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([ticker, val]) => ({
      ticker,
      valueEur: Math.round(val * 100) / 100,
      sharePercent: valueEur > 0 ? Math.round((val / valueEur) * 10000) / 100 : 0,
    }))
  if (foldedEur > 0) {
    contributors.push({
      ticker: null,
      valueEur: Math.round(foldedEur * 100) / 100,
      sharePercent: valueEur > 0 ? Math.round((foldedEur / valueEur) * 10000) / 100 : 0,
    })
  }
  return {
    label: base.label,
    percent: mergedPercent,
    valueEur,
    contributorCount: byTicker.size + foldedCount,
    contributors,
  }
}

/**
 * A colour-only proportional bar over a wrapping legend — the same "line" rendering the holding
 * modal uses, from the same palette, so one ETF's sectors and the whole portfolio's read as the
 * same chart at two scales.
 */
function BreakdownBar({
  breakdown,
  labelNs,
  title,
  securities,
  view,
  unclassifiedValueEur,
  onOpenUnclassified,
}: {
  breakdown: DiversificationBreakdown
  labelNs: string
  title: string
  securities: DiversificationSecurity[]
  view: BreakdownView
  unclassifiedValueEur: number
  onOpenUnclassified: () => void
}) {
  const { t, i18n } = useTranslation()
  const language = i18n?.resolvedLanguage ?? i18n?.language
  // Which slice is opened. Kept per bar, so opening a sector does not close a country.
  const [selected, setSelected] = useState<string | null>(null)

  const visible = breakdown.slices.filter((s) => s.percent >= MIN_VISIBLE_PERCENT)
  const hairlines = breakdown.slices.filter((s) => s.percent < MIN_VISIBLE_PERCENT)
  const remainder = hairlines.reduce((acc, s) => acc + s.percent, 0)

  // `key` is the backend's stable label and identifies the slice; `label` is what the user
  // reads. The remainder has no key because there is no single slice behind it.
  const items: { key: string | null; label: string; percent: number; color: string }[] =
    visible.map((slice, i) => ({
      key: slice.label,
      // The backend sends stable keys for sectors and countries; an unmapped label falls through
      // verbatim, so the raw value is the fallback rather than the key.
      label: translateInsightLabel(t, labelNs, slice.label, language),
      percent: slice.percent,
      color: slice.label === 'other' ? OTHERS_SLICE_COLOR : SLICE_PALETTE[i % SLICE_PALETTE.length],
    }))
  // The backend may already send an `other` slice: the hairlines join it rather than add a second one.
  let mergedOtherPercent: number | null = null
  if (remainder >= MIN_VISIBLE_PERCENT) {
    const existingOther = items.find((item) => item.key === 'other')
    if (existingOther) {
      mergedOtherPercent = Math.round((existingOther.percent + remainder) * 100) / 100
      existingOther.percent = mergedOtherPercent
    } else {
      items.push({
        key: null,
        label: t('holdings.insight.others'),
        percent: Math.round(remainder * 100) / 100,
        color: OTHERS_SLICE_COLOR,
      })
    }
  }

  const rawOpenSlice = selected === null ? null : breakdown.slices.find((s) => s.label === selected)
  const openSlice =
    rawOpenSlice != null && rawOpenSlice.label === 'other' && mergedOtherPercent !== null
      ? mergeOtherSlice(rawOpenSlice, hairlines, mergedOtherPercent)
      : rawOpenSlice
  const openColor = items.find((i) => i.key === selected)?.color ?? OTHERS_SLICE_COLOR

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-foreground">{title}</span>
          {unclassifiedValueEur > 0 && (
            <UnclassifiedBadgeButton
              amountEur={unclassifiedValueEur}
              ariaLabel={t('analysis.diversification.unclassifiedAxisAria', { dimension: title })}
              onClick={onOpenUnclassified}
            />
          )}
        </div>
        <div className="flex items-baseline gap-2">
          <span className={cn('text-sm', scoreTone(breakdown.score))}>
            {breakdown.score} / 100
          </span>
          <span className="text-xs text-muted-foreground">
            {t('analysis.diversification.effective', {
              value: formatDecimal(breakdown.effectiveCount, 1),
              target: breakdown.targetCount,
            })}
          </span>
        </div>
      </div>

      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('analysis.diversification.noData')}</p>
      ) : (
        <>
          {view === 'bar' && (
            <div className="flex h-2 w-full overflow-hidden rounded-full">
              {items.map((item, i) => (
                <div
                  key={`${item.label}-${i}`}
                  style={{ width: `${item.percent}%`, backgroundColor: item.color }}
                  aria-hidden="true"
                />
              ))}
            </div>
          )}
          {view === 'donut' && (
            <BreakdownDonut items={items} selected={selected} onSelect={setSelected} />
          )}
          {view === 'treemap' && (
            <BreakdownTreemap items={items} selected={selected} onSelect={setSelected} />
          )}
          <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
            {items.map((item, i) => (
              <li key={`${item.label}-${i}`}>
                <button
                  type="button"
                  // The remainder is an aggregate of slices too small to name, so there is
                  // nothing behind it to open.
                  disabled={item.key === null}
                  onClick={() => setSelected(selected === item.key ? null : item.key)}
                  aria-pressed={selected === item.key}
                  className={cn(
                    'flex items-center gap-1.5 rounded-md px-1 py-0.5 text-xs transition-colors',
                    item.key !== null && 'hover:bg-muted',
                    selected === item.key && 'bg-muted',
                  )}
                >
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: item.color }}
                    aria-hidden="true"
                  />
                  <span className="text-foreground">{item.label}</span>
                  <span className="text-muted-foreground">{formatPercent(item.percent)}</span>
                </button>
              </li>
            ))}
          </ul>

          {openSlice != null && (
            <div className="mt-3">
              <SliceContributors
                slice={openSlice}
                securities={securities}
                labelNs={labelNs}
                color={openColor}
              />
            </div>
          )}
        </>
      )}
    </div>
  )
}

/**
 * The lines the breakdown could not place, each openable in the editor.
 *
 * <p>Listing them is the point. A bare "40 978 € unclassified" tells someone their score is
 * wrong without telling them what to do about it, and the securities that land here are exactly
 * the ones no provider will ever resolve — employee-savings FCPEs, unlisted funds — so waiting
 * does not help.
 */
function UnclassifiedList({
  data,
  onEdit,
}: {
  data: Diversification
  onEdit: (line: UnclassifiedLine) => void
}) {
  const { t } = useTranslation()
  const refresh = useRefreshSecurityProfiles()

  const lines = data.unclassified
  const shown = lines.slice(0, MAX_UNCLASSIFIED_SHOWN)
  const hidden = lines.length - shown.length
  // Never looked up is a different problem from looked up and unknown: the first is fixed by a
  // refresh, the second only by hand. Offering the button when nothing is pending would promise
  // a fix that cannot come.
  const anyPending = lines.some((line) => !line.profileLooked)

  return (
    <div className="space-y-3 border-t border-border pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm text-foreground">
          {t('analysis.classification.listTitle')}
        </span>
        {anyPending && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={refresh.isPending}
            onClick={() =>
              refresh.mutate(undefined, {
                onSuccess: (result) =>
                  toast.success(
                    result.alreadyRunning
                      ? t('analysis.classification.refreshAlready')
                      : t('analysis.classification.refreshQueued', {
                          count: result.queuedTickers,
                        }),
                  ),
              })
            }
          >
            <RefreshCw
              className={cn('size-4', refresh.isPending && 'animate-spin')}
              aria-hidden="true"
            />
            {t('analysis.classification.refresh')}
          </Button>
        )}
      </div>

      <ul className="space-y-1">
        {shown.map((line) => {
          // A published composition that stops short is not fixable by hand: no pencil for it.
          const isIncomplete = isIncompleteCompositionOnly(data, line.ticker)
          return (
            <li
              key={line.ticker}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted px-3 py-2"
            >
              <div className="min-w-0">
                <div>
                  <span className="text-sm text-foreground">{line.name ?? line.ticker}</span>
                  <span className="ml-2 text-xs text-muted-foreground">{line.ticker}</span>
                </div>
                {isIncomplete && (
                  <p className="mt-1 text-sm text-muted-foreground">
                    {t('analysis.diversification.incompleteCompositionHint')}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-3">
                <span className="text-xs text-muted-foreground">
                  {line.profileLooked
                    ? t('analysis.classification.missing', {
                        fields: [
                          line.sectorMissing && t('analysis.classification.sector'),
                          line.countryMissing && t('analysis.classification.country'),
                        ]
                          .filter(Boolean)
                          .join(', '),
                      })
                    : t('analysis.classification.notLookedUp')}
                </span>
                <CurrencyDisplay value={line.valueEur} className="text-sm text-foreground" />
                {/* accountId is what authorises the write; without one there is nothing to open. */}
                {line.accountId != null && !isIncomplete && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => onEdit(line)}
                    aria-label={t('analysis.classification.editAria', { ticker: line.ticker })}
                  >
                    <Pencil className="size-4" aria-hidden="true" />
                  </Button>
                )}
              </div>
            </li>
          )
        })}
      </ul>

      {hidden > 0 && (
        <p className="text-xs text-muted-foreground">
          {t('analysis.classification.andMore', { count: hidden })}
        </p>
      )}
    </div>
  )
}

interface ClassificationTarget {
  accountId: number | null
  ticker: string
  name: string | null
}

export function DiversificationSection({ data }: { data: Diversification }) {
  const { t } = useTranslation()
  const [editing, setEditing] = useState<ClassificationTarget | null>(null)
  const [dialogAxis, setDialogAxis] = useState<DiversificationAxis | null>(null)
  // Lazy initializer rather than an effect: reading localStorage during render is fine, and
  // seeding state from an effect is what docs/conventions/frontend.md forbids.
  const [view, setView] = useState<BreakdownView>(storedView)

  function chooseView(next: BreakdownView) {
    setView(next)
    window.localStorage.setItem(VIEW_STORAGE_KEY, next)
  }

  const hasHoldings = data.totalValueEur > 0
  const headlineAxis = resolveHeadlineAxis(data)

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <CardTitle>{t('analysis.diversification.title')}</CardTitle>
        {hasHoldings && (
          <SegmentedControl
            ariaLabel={t('breakdown.view')}
            value={view}
            onChange={chooseView}
            options={VIEWS.map(({ value, icon, labelKey }) => ({ value, icon, label: t(labelKey) }))}
          />
        )}
      </CardHeader>
      <CardContent>
        {!hasHoldings ? (
          <p className="text-sm text-muted-foreground">
            {t('analysis.diversification.noHoldings')}
          </p>
        ) : (
          <div className="space-y-6">
            <BreakdownBar
              breakdown={data.sectors}
              labelNs="holdings.insight.sectorNames"
              title={t('analysis.diversification.sectors')}
              securities={data.securities}
              view={view}
              unclassifiedValueEur={axisUnclassifiedValue(data, 'sectors')}
              onOpenUnclassified={() => setDialogAxis('sectors')}
            />
            <BreakdownBar
              breakdown={data.countries}
              labelNs="holdings.insight.countryNames"
              title={t('analysis.diversification.countries')}
              securities={data.securities}
              view={view}
              unclassifiedValueEur={axisUnclassifiedValue(data, 'countries')}
              onOpenUnclassified={() => setDialogAxis('countries')}
            />

            {/* Coverage is stated, never renormalised away: a bar computed over 60% of the
                portfolio must not look like one computed over all of it. */}
            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4 text-xs text-muted-foreground">
              <span>
                {t('analysis.diversification.coverage', {
                  value: formatPercent(data.coveragePercent, { fractionDigits: 0 }),
                })}
              </span>
              {data.unclassifiedValueEur > 0 && (
                <UnclassifiedBadgeButton
                  amountEur={data.unclassifiedValueEur}
                  ariaLabel={t('analysis.diversification.unclassifiedAria')}
                  onClick={() => setDialogAxis(headlineAxis)}
                />
              )}
            </div>

            {data.unclassified.length > 0 && (
              <UnclassifiedList
                data={data}
                onEdit={(line) =>
                  setEditing({ accountId: line.accountId ?? null, ticker: line.ticker, name: line.name })
                }
              />
            )}

            {data.countries.basis === 'MIXED' && (
              <p className="flex gap-2 rounded-lg bg-muted p-3 text-xs text-muted-foreground">
                <Info className="mt-px size-4 shrink-0" aria-hidden="true" />
                {t('analysis.diversification.basisNote')}
              </p>
            )}
          </div>
        )}
      </CardContent>

      {/* Siblings, not nested: two Dialogs in one subtree fight over the focus trap. While the
          classification modal is open, hide the breakdown list and restore it on close. */}
      <UnclassifiedBreakdownDialog
        open={dialogAxis !== null && editing === null}
        axis={dialogAxis ?? headlineAxis}
        data={data}
        onAxisChange={setDialogAxis}
        onClassify={(item) =>
          setEditing({ accountId: item.accountId ?? null, ticker: item.ticker, name: item.name })
        }
        onClose={() => setDialogAxis(null)}
      />

      <HoldingClassificationModal
        open={editing !== null}
        accountId={editing?.accountId ?? null}
        ticker={editing?.ticker ?? null}
        name={editing?.name}
        onClose={() => setEditing(null)}
      />
    </Card>
  )
}
