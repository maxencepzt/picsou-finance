import { useMemo, useState, type ReactNode } from 'react'
import { Pencil, X } from 'lucide-react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { CartesianGrid, Line, LineChart, XAxis, YAxis, usePlotArea, useXAxisScale, useYAxisScale } from 'recharts'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { CurrencyDisplay } from '@/components/shared/CurrencyDisplay'
import { Delta } from '@/components/shared/Delta'
import { SegmentedControl } from '@/components/shared/SegmentedControl'
import { AllocationTrajectory } from './AllocationTrajectory'
import { RiskOutlook } from './RiskOutlook'
import {
  ChartContainer,
  ChartTooltip,
  type ChartConfig,
} from '@/components/ui/chart'
import { useProjection, useProjectionDateLabel } from '@/features/analysis/hooks'
import { useGoals } from '@/features/goals/hooks'
import { planStatus } from '@/pages/goals/plan-math'
import { useMoney } from '@/hooks/use-money'
import { useIsMobile } from '@/hooks/use-mobile'
import { MONEY_AXIS_WIDTH } from '@/lib/money'
import { MoneyChartTooltip } from '@/components/shared/MoneyChartTooltip'
import { cn, formatDate, formatPercent, toLocalIsoDate } from '@/lib/utils'
import type { ProjectionScenario } from '@/types/api'
import { AXIS_PROPS, AXIS_PROPS_FLUSH } from '@/lib/chart-axis'
import { labelGutter, spreadLabels } from './projection-labels'
import { parseCustomRate, projectCustomRate } from './custom-projection'
import {
  buildGoalEditUrl,
  buildRecurringGoalUrl,
  shouldSuggestDetectedInflow,
} from './projection-inflow'

/** The backend clamps the horizon to this range; the field says so rather than being silently corrected. */
const MIN_YEARS = 1
const MAX_YEARS = 40

type ProjectionViewKey = 'wealth' | 'risk' | 'allocation'

/** The body of the selected tab. Only the selected one is mounted, so the risk tab fetches on demand. */
function ProjectionView({ view, wealth, risk, allocation }: Readonly<{
  view: ProjectionViewKey
  wealth: ReactNode
  risk: ReactNode
  allocation: ReactNode
}>) {
  if (view === 'allocation') return allocation
  if (view === 'risk') return risk
  return wealth
}

/**
 * The horizon, from 1 to 40 years, typed in place. Applied on Enter or when the field loses focus
 * — not on every keystroke, which would project 2 years on the way to 25.
 */
function HorizonField({ years, onChange }: Readonly<{ years: number; onChange: (years: number) => void }>) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState(String(years))
  const commit = () => {
    const parsed = Number.parseInt(draft, 10)
    if (Number.isNaN(parsed)) {
      setDraft(String(years))
      return
    }
    const clamped = Math.min(MAX_YEARS, Math.max(MIN_YEARS, parsed))
    setDraft(String(clamped))
    if (clamped !== years) onChange(clamped)
  }
  return (
    <label className="flex h-8 cursor-text items-center gap-1.5 rounded-md bg-muted px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-within:ring-2 focus-within:ring-ring">
      <span className="sr-only">{t('analysis.projection.customHorizon', { min: MIN_YEARS, max: MAX_YEARS })}</span>
      <input
        type="text"
        inputMode="numeric"
        value={draft}
        onChange={(e) => setDraft(e.target.value.replace(/\D/g, '').slice(0, 2))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
        }}
        className="w-5 bg-transparent text-right font-semibold tabular-nums text-foreground outline-none focus-visible:outline-none focus-visible:ring-0"
      />
      <span aria-hidden="true">{t('analysis.projection.yearsUnit')}</span>
      <Pencil className="size-3" aria-hidden="true" />
    </label>
  )
}

/**
 * The theme's chart tokens are a single-hue ramp, not five distinct hues — which suits ordered
 * data exactly. Spread across it darkest-to-lightest so "more optimistic" reads as "brighter";
 * chart-5 is the app's "invested" reference, kept for the contributions.
 */
const SCENARIO_COLORS: Record<ProjectionScenario['key'], string> = {
  PESSIMISTIC: 'var(--chart-3)',
  CAUTIOUS: 'var(--chart-1)',
  REFERENCE: 'var(--chart-2)',
  OPTIMISTIC: 'var(--chart-4)',
}

/** Contributions are drawn beneath every scenario, so they read as the floor the gain sits on. */
const CONTRIBUTED_COLOR = 'var(--chart-5)'

/** The series the legend can toggle: contributions first, then the scenarios in payload order. */
const CONTRIBUTED_KEY = 'contributed'

/** The reader's own rate, drawn in ink so it never passes for a step of the scenario ramp. */
const CUSTOM_KEY = 'CUSTOM'
const CUSTOM_COLOR = 'var(--foreground)'

/** A user-chosen annual rate, typed in place and drawn live next to the scenarios. */
function CustomRateField({ value, onChange }: Readonly<{ value: string; onChange: (value: string) => void }>) {
  const { t } = useTranslation()
  return (
    <div className="flex h-8 items-center gap-1.5 rounded-md bg-muted px-2.5 text-xs font-medium text-muted-foreground focus-within:ring-2 focus-within:ring-ring">
      <label htmlFor="projection-custom-rate" className="cursor-text">
        {t('analysis.projection.customRateLabel')}
      </label>
      <input
        id="projection-custom-rate"
        type="text"
        inputMode="decimal"
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/[^\d.,]/g, '').slice(0, 5))}
        className="w-9 bg-transparent text-right font-semibold tabular-nums text-foreground outline-none focus-visible:outline-none focus-visible:ring-0"
      />
      <span aria-hidden="true">%</span>
      {value !== '' && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label={t('analysis.projection.customRateClear')}
          className="-mr-1 rounded-sm p-0.5 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

/** Vertical room per end label: 11px text plus air. */
const LABEL_GAP = 14

interface ScenarioEnd {
  key: string
  date: string
  value: number
  text: string
  color: string
}

/**
 * The final value of each visible scenario, written at the right end of its line and spread so
 * no two overlap. A dot marks the line's real end and a short leader joins it to a label that
 * had to move. Rendered inside the chart, where Recharts' hooks give the scales.
 */
function ScenarioEndLabels({ ends }: { ends: ScenarioEnd[] }) {
  const xScale = useXAxisScale()
  const yScale = useYAxisScale()
  const plot = usePlotArea()
  if (!xScale || !yScale || !plot) return null
  const anchored = ends.flatMap((end) => {
    const x = xScale(end.date)
    const y = yScale(end.value)
    return x == null || y == null ? [] : [{ ...end, x, y }]
  })
  const placed = spreadLabels(anchored, LABEL_GAP, plot.y + LABEL_GAP / 2, plot.y + plot.height - LABEL_GAP / 2)
  return (
    <g aria-hidden="true">
      {placed.map((end) => (
        <g key={end.key}>
          <circle cx={end.x} cy={end.y} r={2.5} fill={end.color} />
          {Math.abs(end.labelY - end.y) > 1 && (
            <line x1={end.x + 2} y1={end.y} x2={end.x + 6} y2={end.labelY} stroke={end.color} strokeWidth={1} />
          )}
          <text
            x={end.x + 8}
            y={end.labelY}
            dominantBaseline="central"
            className="fill-foreground text-[11px] font-semibold tabular-nums"
          >
            {end.text}
          </text>
        </g>
      ))}
    </g>
  )
}

/**
 * The next round number at or above a value — 1, 2, 2.5 or 5 times a power of ten.
 *
 * <p>Needed because the Y domain is pinned rather than derived from what is on screen (see below),
 * and a hard-coded maximum of, say, 1 284 617 would put its ticks at 256 923 intervals.
 */
function niceCeiling(value: number): number {
  if (value <= 0) return 1
  const magnitude = 10 ** Math.floor(Math.log10(value))
  const scaled = value / magnitude
  const step = [1, 2, 2.5, 5, 10].find((candidate) => scaled <= candidate) ?? 10
  return step * magnitude
}

export function ProjectionSection({ className }: { className?: string }) {
  const { t } = useTranslation()
  const dateLabel = useProjectionDateLabel()
  const [years, setYears] = useState<number>(10)
  // Two questions, one card: how much, and in what. Tabs rather than two cards because they
  // share a horizon — switching view must not lose it.
  const [view, setView] = useState<ProjectionViewKey>('wealth')
  // Everything visible until the reader says otherwise. Hidden rather than shown, so a scenario
  // added later to the payload appears without anyone remembering to opt it in.
  const [hidden, setHidden] = useState<Set<string>>(() => new Set())
  const [customRateRaw, setCustomRateRaw] = useState('')
  const money = useMoney()
  // A phone's chart has no room beside the lines; the legend and the tooltip still carry the values.
  const showEndLabels = !useIsMobile()
  const projection = useProjection(years)
  const goals = useGoals()
  // Lazy, like the goals page: the React Compiler forbids reading the clock while rendering.
  const [today] = useState(() => toLocalIsoDate())

  const customRate = parseCustomRate(customRateRaw)
  const customRateLabel =
    customRate == null ? null : formatPercent(customRate, { fractionDigits: Number.isInteger(customRate) ? 0 : 1 })

  // Compounded client-side on the backend's contribution schedule, so plan dates and joint-account
  // shares carry over without a round trip per keystroke.
  const customPoints = useMemo(() => {
    const first = projection.data?.scenarios?.[0]
    return first && customRate != null ? projectCustomRate(first.points, customRate) : null
  }, [projection.data, customRate])

  const customFinal = useMemo(() => {
    const last = customPoints?.at(-1)
    if (!last) return null
    return { valueEur: last.valueEur, gainEur: Math.round((last.valueEur - last.contributedEur) * 100) / 100 }
  }, [customPoints])

  const config = useMemo<ChartConfig>(() => {
    const entries: Array<[string, { label: string; color: string }]> = (projection.data?.scenarios ?? []).map((s) => [
      s.key,
      {
        // The rate comes from the payload, never restated here: a label that disagrees with the
        // curve that produced it is worse than no label.
        label: t(`analysis.projection.scenarios.${s.key}`, {
          value: formatPercent(s.annualPercent),
        }),
        color: SCENARIO_COLORS[s.key],
      },
    ])
    if (customRateLabel != null) {
      entries.push([CUSTOM_KEY, { label: t('analysis.projection.scenarios.CUSTOM', { value: customRateLabel }), color: CUSTOM_COLOR }])
    }
    return Object.fromEntries(entries) as ChartConfig
  }, [projection.data, customRateLabel, t])

  // Recharts wants one row per x value with a column per series.
  const rows = useMemo(() => {
    const scenarios = projection.data?.scenarios ?? []
    const first = scenarios[0]
    if (!first) return []
    return first.points.map((point, i) => {
      // The same for every scenario — it is capital in, not a return — so it is read off the
      // first and drawn once. The gap above it is the gain, which is the figure this chart was
      // computing all along and never showed.
      const row: Record<string, string | number> = {
        date: point.date,
        contributed: point.contributedEur,
      }
      for (const scenario of scenarios) {
        row[scenario.key] = scenario.points[i]?.valueEur ?? 0
      }
      if (customPoints) row[CUSTOM_KEY] = customPoints[i]?.valueEur ?? 0
      return row
    })
  }, [projection.data, customPoints])

  /**
   * Pinned to the full set of series, not to the visible ones.
   *
   * <p>Letting the axis breathe when a curve is hidden makes every remaining curve jump to a new
   * scale — so the act of hiding the optimistic line appears to move the pessimistic one, which
   * is the opposite of what the reader clicked for.
   */
  const yMax = useMemo(() => {
    let max = 0
    for (const row of rows) {
      for (const [key, value] of Object.entries(row)) {
        if (key !== 'date' && typeof value === 'number') max = Math.max(max, value)
      }
    }
    return niceCeiling(max)
  }, [rows])

  const legend = useMemo(
    () => [
      { key: CONTRIBUTED_KEY, label: t('analysis.projection.contributed'), color: CONTRIBUTED_COLOR },
      ...(projection.data?.scenarios ?? []).map((scenario) => ({
        key: scenario.key,
        label: t(`analysis.projection.scenarios.${scenario.key}`, {
          value: formatPercent(scenario.annualPercent),
        }),
        color: SCENARIO_COLORS[scenario.key],
      })),
      ...(CUSTOM_KEY in config
        ? [{ key: CUSTOM_KEY, label: String(config[CUSTOM_KEY].label), color: CUSTOM_COLOR }]
        : []),
    ],
    [projection.data, config, t],
  )

  const ends = useMemo<ScenarioEnd[]>(() => {
    const last = rows.at(-1)
    if (!last) return []
    return Object.keys(config)
      .filter((key) => !hidden.has(key))
      .map((key) => ({
        key,
        date: String(last.date),
        value: Number(last[key] ?? 0),
        text: money.compact(Number(last[key] ?? 0)),
        color: config[key]?.color ?? CUSTOM_COLOR,
      }))
  }, [rows, config, hidden, money])

  const toggle = (key: string) =>
    setHidden((previous) => {
      const next = new Set(previous)
      if (!next.delete(key)) next.add(key)
      return next
    })

  const hasSomethingToProject =
    (projection.data?.baseValueEur ?? 0) > 0 || (projection.data?.monthlyInflowEur ?? 0) > 0
  const detectedAmount = projection.data?.detectedMonthlyInflowEur ?? null
  const detectedPrefillAmount =
    projection.data?.detectedInflowPrefillAmountEur ?? detectedAmount
  const detectedActiveMonths = projection.data?.detectedInflowActiveMonths ?? null
  const showDetectedSuggestion =
    projection.data != null &&
    shouldSuggestDetectedInflow(
      projection.data.monthlyInflowEur,
      detectedAmount,
      detectedActiveMonths,
    )
  // A plan that exists but pays nothing this month: name it, and point at it instead of
  // inviting a second plan for the same money.
  // Only when no plan is running: beside a running one, an old plan is a record, not the reason
  // the projection is empty.
  const plans = (goals.data ?? [])
    .filter((g) => g.type === 'RECURRING_INVESTMENT')
    .map((goal) => ({ goal, status: planStatus(goal, today) }))
  const idlePlan = plans.some(({ status }) => status === 'active')
    ? undefined
    : plans.sort((a, b) => (a.status === b.status ? 0 : a.status === 'ended' ? -1 : 1))[0]
  const idlePlanNote = idlePlan ? (
    <>
      {idlePlan.status === 'ended' && idlePlan.goal.endDate
        ? t('analysis.projection.planEnded', {
            name: idlePlan.goal.name,
            date: formatDate(idlePlan.goal.endDate),
          })
        : t('analysis.projection.planUpcoming', {
            name: idlePlan.goal.name,
            date: formatDate(idlePlan.goal.startDate ?? ''),
          })}{' '}
      <Link
        to={buildGoalEditUrl(idlePlan.goal.id)}
        className="font-medium text-primary underline-offset-4 hover:underline"
      >
        {t('analysis.projection.editPlanLink')}
      </Link>
    </>
  ) : null
  const detectedCreateUrl = idlePlan
    ? buildGoalEditUrl(idlePlan.goal.id)
    : buildRecurringGoalUrl({
        amount: detectedPrefillAmount,
        accountId: projection.data?.detectedInflowAccountId ?? null,
      })

  const detectedSuggestionBanner =
    showDetectedSuggestion && detectedAmount != null && detectedActiveMonths != null ? (
      <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl bg-muted p-3 text-[13px] text-muted-foreground">
        <span>
          {t('analysis.projection.detectedPrefix')}{' '}
          <span className="font-medium tabular-nums text-foreground">
            {money.amount(detectedAmount, undefined, { maximumFractionDigits: 0 })}
          </span>
          {t('analysis.projection.detectedSuffix')}
        </span>
        <span aria-hidden="true">·</span>
        <Link
          to={detectedCreateUrl}
          className="font-medium text-primary underline-offset-4 hover:underline"
        >
          {idlePlan
            ? t('analysis.projection.editPlanLink')
            : t('analysis.projection.detectedAction')}
        </Link>
      </div>
    ) : null

  const viewOptions = (['wealth', 'risk', 'allocation'] as const).map((key) => ({
    value: key,
    label: t(`analysis.projection.views.${key}`),
  }))

  return (
    <Card className={cn('min-w-0', className)}>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="flex min-w-0 flex-col gap-1">
          <CardTitle>{t('analysis.projection.title')}</CardTitle>
          {/* The base is stated because it is not the net worth on the dashboard: property,
              loans and alternative assets are out, and a reader has to know that. */}
          {projection.data && hasSomethingToProject && (
            <CardDescription>
              {t('analysis.projection.basis')}{' '}
              <CurrencyDisplay value={projection.data.baseValueEur} className="text-foreground" />
              {projection.data.monthlyInflowEur > 0 && (
                <>
                  {' · '}
                  {t('analysis.projection.monthly')}{' '}
                  <CurrencyDisplay value={projection.data.monthlyInflowEur} className="text-foreground" />
                </>
              )}
            </CardDescription>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            options={viewOptions}
            value={view}
            onChange={setView}
            ariaLabel={t('analysis.projection.viewLabel')}
          />
          <HorizonField years={years} onChange={setYears} />
        </div>
      </CardHeader>
      <CardContent>
        {!projection.data ? null : !hasSomethingToProject ? (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {idlePlanNote ?? (
                <>
                  {t('analysis.projection.nothingToProject')}{' '}
                  <Link
                    to={buildRecurringGoalUrl()}
                    className="font-medium text-primary underline-offset-4 hover:underline"
                  >
                    {t('analysis.projection.createRecurringLink')}
                  </Link>
                </>
              )}
            </p>
            {detectedSuggestionBanner}
          </div>
        ) : (
          <>
            {/* Only the empty case needs words: it says where the monthly figure comes from and how to set it. */}
            {projection.data.monthlyInflowEur <= 0 && (
              <p className="mb-3 text-[13px] text-muted-foreground">
                {idlePlanNote ?? (
                  <>
                    {t('analysis.projection.monthlySource')}{' '}
                    <Link
                      to={buildRecurringGoalUrl()}
                      className="font-medium text-primary underline-offset-4 hover:underline"
                    >
                      {t('analysis.projection.createRecurringLink')}
                    </Link>
                  </>
                )}
              </p>
            )}
            {detectedSuggestionBanner}
            <ProjectionView
              view={view}
              allocation={<AllocationTrajectory allocation={projection.data.allocation} />}
              risk={<RiskOutlook years={years} />}
              wealth={
              <>
            <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
              <CustomRateField value={customRateRaw} onChange={setCustomRateRaw} />
              {customFinal && customRateLabel != null ? (
                <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
                  {t('analysis.projection.customRateResult', { count: years, value: customRateLabel })}
                  <CurrencyDisplay value={customFinal.valueEur} className="text-sm font-semibold text-foreground" />
                  {customFinal.gainEur > 0 && (
                    <Delta amount={customFinal.gainEur}>{t('analysis.projection.customRateGains')}</Delta>
                  )}
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">{t('analysis.projection.customRateHint')}</p>
              )}
            </div>
            <ChartContainer
              config={config}
              className="h-[300px] w-full"
              role="img"
              aria-label={t('analysis.projection.chartLabel', {
                years,
                values: ends.map((end) => `${config[end.key]?.label ?? end.key} ${end.text}`).join(', '),
              })}
            >
              <LineChart
                data={rows}
                margin={{ left: 4, right: showEndLabels && ends.length > 0 ? labelGutter(ends.map((end) => end.text)) : 8, top: 8, bottom: 0 }}
              >
                <CartesianGrid vertical={false} />
                <XAxis
                  dataKey="date"
                  {...AXIS_PROPS}
                  tickFormatter={(value: string) => value.slice(0, 4)}
                />
                <YAxis
                  {...AXIS_PROPS_FLUSH}
                  width={MONEY_AXIS_WIDTH}
                  domain={[0, yMax]}
                  tickFormatter={money.tick}
                />
                <ChartTooltip
                  content={
                    <MoneyChartTooltip
                      config={config}
                      indicator="line"
                      labelFormatter={(value) => dateLabel(String(value))}
                    />
                  }
                />
                {!hidden.has(CONTRIBUTED_KEY) && (
                  <Line
                    type="monotone"
                    dataKey="contributed"
                    stroke={CONTRIBUTED_COLOR}
                    strokeWidth={1.5}
                    strokeDasharray="4 4"
                    dot={false}
                    name={t('analysis.projection.contributed')}
                  />
                )}
                {Object.keys(config)
                  .filter((key) => !hidden.has(key))
                  .map((key) => (
                    <Line
                      key={key}
                      type="monotone"
                      dataKey={key}
                      stroke={`var(--color-${key})`}
                      // The reference scenario is the one to read; the others frame it.
                      strokeWidth={key === 'REFERENCE' ? 3 : 2}
                      dot={false}
                    />
                  ))}
                {showEndLabels && <ScenarioEndLabels ends={ends} />}
              </LineChart>
            </ChartContainer>

            {/* Rendered here rather than through Recharts' <Legend>, which sorts alphabetically
                and so scrambles a series whose whole meaning is its order. Each entry is also the
                control for its curve: four scenarios plus contributions is more than a 320px
                chart can separate, and comparing two of them means removing the other three. */}
            <ul className="mt-2 flex flex-wrap gap-x-4">
              {legend.map((entry) => {
                const shown = !hidden.has(entry.key)
                return (
                  <li key={entry.key}>
                    <button
                      type="button"
                      aria-pressed={shown}
                      onClick={() => toggle(entry.key)}
                      className={cn(
                        // The row is dense; the padding gives each toggle a finger-sized target.
                        '-mx-1 flex min-h-8 items-center gap-1.5 rounded-md px-1 text-xs font-medium transition-[color] hover:text-foreground',
                        shown ? 'text-foreground' : 'text-muted-foreground line-through',
                      )}
                    >
                      {/* A stroke swatch, since the series are lines. */}
                      <span
                        className={cn('h-0.5 w-3.5 shrink-0 rounded-full', !shown && 'opacity-40')}
                        style={{ backgroundColor: entry.color }}
                        aria-hidden="true"
                      />
                      {entry.label}
                    </button>
                  </li>
                )
              })}
            </ul>
            <p className="mt-2 text-xs text-muted-foreground">
              {t('analysis.projection.blendNote')}
            </p>
              </>
              }
            />

            <p className="mt-3 text-xs text-muted-foreground">
              {t('analysis.projection.disclaimer')}
            </p>
          </>
        )}
      </CardContent>
    </Card>
  )
}
