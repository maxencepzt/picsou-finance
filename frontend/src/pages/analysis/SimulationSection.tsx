import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/components/shared/ErrorState'
import { CurrencyDisplay } from '@/components/shared/CurrencyDisplay'
import { Delta } from '@/components/shared/Delta'
import { KpiTile } from '@/components/shared/KpiTile'
import { useAllocationTargets, useProjection } from '@/features/analysis/hooks'
import { useGoals } from '@/features/goals/hooks'
import { cn, localeFromLanguage, toDate, toLocalIsoDate } from '@/lib/utils'
import type { WealthPyramid } from '@/types/api'
import {
  EMPTY_DRAFT,
  PRESETS,
  parseDraft,
  simulate,
  type AccountImpact,
  type Assumptions,
  type CustomDraft,
  type SimulationResult,
} from './simulation'
import { CustomScenarioForm } from './CustomScenarioForm'

const CUSTOM = 'custom'

/** Cents, so a difference smaller than what the amounts show never colours a figure. */
function changeEur(before: number, after: number): number {
  return Math.round((after - before) * 100) / 100
}

function Row({ label, before, after }: { label: string; before: number; after: number }) {
  // Only the lines the scenario moves take a colour: the rest stay in ink.
  const change = changeEur(before, after)
  const changed = change > 0 ? 'text-gain' : change < 0 ? 'text-loss' : ''
  return (
    <div className="flex items-baseline justify-between gap-3 py-2 text-sm">
      <span className="min-w-0 truncate text-foreground">{label}</span>
      <span className="flex shrink-0 items-baseline gap-2 tabular-nums">
        <CurrencyDisplay value={before} className="text-xs" />
        <span aria-hidden="true" className="text-muted-foreground">›</span>
        <CurrencyDisplay value={after} className={cn('font-semibold', changed || 'text-foreground')} />
      </span>
    </div>
  )
}

function Result({ result }: { result: SimulationResult }) {
  const { t, i18n } = useTranslation()
  const change = changeEur(result.beforeEur, result.afterEur)
  const changePercent = result.beforeEur > 0 ? (change / result.beforeEur) * 100 : null
  const locale = localeFromLanguage(i18n.resolvedLanguage ?? i18n.language)

  const month = (yearMonth: string | null) =>
    yearMonth == null
      ? t('analysis.simulation.unreachable')
      : new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(toDate(`${yearMonth}-01`))

  const accountLabel = (row: AccountImpact) =>
    row.kind === 'account' ? row.name ?? '' : t(`analysis.simulation.rows.${row.kind}`)

  return (
    <>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <KpiTile label={t('analysis.simulation.before')} value={<CurrencyDisplay value={result.beforeEur} />} />
        <KpiTile
          label={t('analysis.simulation.after')}
          value={<CurrencyDisplay value={result.afterEur} />}
          footer={
            <span data-testid="simulation-change">
              <Delta amount={change} percent={changePercent} />
            </span>
          }
        />
        <KpiTile
          label={t('analysis.simulation.recovery')}
          value={
            result.recoveryMonths == null
              ? t('analysis.simulation.unreachable')
              : t('analysis.simulation.months', { count: result.recoveryMonths })
          }
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t('analysis.simulation.byClass')}</CardTitle>
          </CardHeader>
          <CardContent className="divide-y divide-border/60">
            {result.byClass.map((c) => (
              <Row key={c.cls} label={t(`analysis.simulation.classes.${c.cls}`)} before={c.beforeEur} after={c.afterEur} />
            ))}
            {result.incomeLossEur > 0 && (
              <Row label={t('analysis.simulation.rows.incomeLoss')} before={0} after={-result.incomeLossEur} />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('analysis.simulation.byAccount')}</CardTitle>
          </CardHeader>
          <CardContent className="divide-y divide-border/60">
            {result.byAccount.map((row) => (
              <Row key={`${row.kind}-${row.accountId ?? ''}`} label={accountLabel(row)} before={row.beforeEur} after={row.afterEur} />
            ))}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('analysis.simulation.goals')}</CardTitle>
        </CardHeader>
        <CardContent>
          {result.goals.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('analysis.simulation.noGoals')}</p>
          ) : (
            <ul className="divide-y divide-border/60">
              {result.goals.map((g) => (
                <li key={g.goalId} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2 text-sm">
                  <span className="font-medium text-foreground">{g.name}</span>
                  <span className="tabular-nums text-muted-foreground">
                    {month(g.beforeMonth)} › <span className="text-foreground">{month(g.afterMonth)}</span>
                    {g.slipMonths != null && g.slipMonths > 0 && (
                      <> ({t('analysis.simulation.slip', { count: g.slipMonths })})</>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </>
  )
}

export function SimulationSection({
  pyramid,
  onConfigureExpenses,
}: {
  pyramid: WealthPyramid
  onConfigureExpenses?: () => void
}) {
  const { t } = useTranslation()
  const [presetId, setPresetId] = useState(PRESETS[0].id)
  const [draft, setDraft] = useState<CustomDraft>(EMPTY_DRAFT)
  const goals = useGoals()
  const projection = useProjection(20)
  const targets = useAllocationTargets()
  const loading = goals.isLoading || projection.isLoading || targets.isLoading
  // A failed query must not pass for an empty answer: no goals, no return, no expenses.
  const failed = [goals, projection, targets].filter((q) => q.isError)

  const defaults = useMemo<Assumptions>(() => ({
    annualReturnPercent:
      projection.data?.scenarios.find((s) => s.key === 'REFERENCE')?.annualPercent ?? 0,
    monthlySavingsEur: projection.data?.monthlyInflowEur ?? 0,
    monthlyExpensesEur: targets.data?.monthlyEssentialExpenses ?? 0,
  }), [projection.data, targets.data])

  // An invalid custom field shows no result rather than a figure computed from half the input.
  const active = useMemo(() => {
    if (presetId === CUSTOM) return parseDraft(draft, defaults)
    return { scenario: (PRESETS.find((p) => p.id === presetId) ?? PRESETS[0]).scenario, assumptions: defaults }
  }, [presetId, draft, defaults])

  const result = useMemo(
    () => active && simulate(pyramid, goals.data ?? [], active.scenario, active.assumptions, toLocalIsoDate()),
    [pyramid, goals.data, active],
  )

  // Without stated expenses a loss of income would read as "no impact": ask for them instead.
  // A custom expenses field the member filled in, zero included, states the figure: it is not missing.
  const expensesStated = presetId === CUSTOM && draft.monthlyExpenses.trim() !== ''
  const expensesMissing =
    active != null &&
    active.scenario.incomeLossMonths > 0 &&
    active.assumptions.monthlyExpensesEur <= 0 &&
    !expensesStated

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>{t('analysis.simulation.title')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('analysis.simulation.presetsLabel')}>
            {[...PRESETS.map((p) => p.id), CUSTOM].map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={id === presetId}
                onClick={() => setPresetId(id)}
                className={cn(
                  'inline-flex h-8 items-center rounded-md px-2.5 text-xs font-semibold whitespace-nowrap transition-[background-color,color]',
                  id === presetId
                    ? 'bg-card text-foreground ring-1 ring-border'
                    : 'bg-muted text-muted-foreground hover:text-foreground',
                )}
              >
                {t(`analysis.simulation.presets.${id}`)}
              </button>
            ))}
          </div>

          {presetId === CUSTOM && (
            <CustomScenarioForm draft={draft} defaults={defaults} onChange={setDraft} />
          )}

          {expensesMissing && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-muted p-3 text-[13px] text-muted-foreground">
              <span>{t('analysis.simulation.expensesMissing')}</span>
              {onConfigureExpenses && (
                <Button variant="outline" size="xs" onClick={onConfigureExpenses}>
                  {t('analysis.simulation.configureExpenses')}
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {loading ? (
        <Skeleton className="h-48 w-full rounded-2xl" />
      ) : failed.length > 0 ? (
        <ErrorState title={t('analysis.error')} onRetry={() => failed.forEach((q) => void q.refetch())} />
      ) : (
        active && result && !expensesMissing && <Result result={result} />
      )}
    </div>
  )
}
