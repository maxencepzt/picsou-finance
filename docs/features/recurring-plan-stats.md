# Feature: Recurring plan stats

> Last updated: 2026-12-15

## Context

A recurring investment plan says "500 € a month into CW8 and BTC" but nothing showed whether the
member actually bought, how regularly, and what those purchases are worth today. This endpoint
measures the plan against the `BUY` rows it describes.

## How it works

`GET /api/goals/{id}/recurring-stats` — `wealth::goals::stats::recurring_stats`, today from the app clock.

1. **Scope**: the member-scoped goal lookup → 404 "Goal not found" for another member's goal or
   an unknown id. A `SAVINGS_TARGET` → 400.
2. **Window**: the last 12 calendar months, the current one included — from the 1st of the month
   11 months back — intersected with `[startDate, endDate ?? today]`.
   `monthsElapsed` = calendar months the window touches.
3. **Purchases**: `transactions::find_by_accounts_between` on the goal's accounts, kept
   when `txType = BUY`, the ticker (case-insensitive) is one of the goal's allocation tickers, and
   the quantity is non-zero. `monthsWithPurchase` = distinct months among them.
4. **Invested**: per purchase, `|qty| × pricePerUnit + |fees|` (the holdings' cost-basis rule), or `|amount|` when the row has no
   unit price; weighted by the member's ownership share.
5. **Value**: Σ `|qty| × today's EUR price`, share-weighted. The price of a ticker
   the account still holds is read as valuation reads that line (`valuation::quotes_for`, by ISIN
   when the line has one, #706); a ticker no longer held is asked by ticker (`PriceRead::quote`,
   crypto-only on a CRYPTO account). Both fall back to the last snapshot of the last 7 days.
6. **Gain**: `currentValueEur − investedEur`, and `/ investedEur × 100` (2 dp).

```json
{ "from": "2026-01-15", "to": "2026-11-03",
  "investedEur": 1887.0, "purchases": 4, "monthsWithPurchase": 3, "monthsElapsed": 11,
  "currentValueEur": 2200.0, "gainEur": 313.0, "gainPercent": 16.59 }
```

Null rules: `currentValueEur`, `gainEur` and `gainPercent` are null when any purchased ticker has
no price (a partial sum would read as a loss). With no purchase, `currentValueEur` is 0 and both
gains are null: there is nothing to measure. Every key is always present (no `skip_serializing_none`).

**Frontend.** `RecurringPlanStats` (`frontend/src/pages/goals/RecurringPlanStats.tsx`, hook `useRecurringStats`, key `['goals', id, 'recurring-stats']`) sits on each recurring-plan card. It shows "Purchases since <from>" (it quotes `from`, because the window starts on the 1st of the month 11 months back and is cut to the plan's dates), then the amount invested, the months with a purchase as "11 / 12", the current value, and the gain as a `Delta`. A null value means a price is missing: value and gain read "—" and a line gives that reason. No purchase also reads "—", with its own line. A plan with no split shows a hint, because purchases are matched on its tickers. A plan whose window has not started shows nothing.

### Key files

- `backend-rs/src/wealth/goals/stats.rs` — `GET /api/goals/{id}/recurring-stats`

## Technical choices

| Choice | Why | Rejected alternative |
|--------|-----|----------------------|
| Calendar-month window ending in the current month | `monthsWithPurchase ≤ monthsElapsed` always, so "11 / 12 months" reads right | `today − 12 months`, which touches 13 calendar months |
| Value = bought quantity × today's price | Measures the plan's own purchases, not the whole account (which may hold older lines) | The account's live balance |
| A separate module (`stats.rs`) | `progress.rs` stays about progress; this needs prices and transactions it does not use | Growing `progress.rs` |

## Gotchas / Pitfalls

- The current month counts as elapsed even before its purchase day, so a perfectly regular plan
  reads 11 / 12 until the month's buy lands.
- A plan with no allocation lines (the member never detailed the split) has no ticker to match:
  0 purchases.
- A `BUY` without quantity is skipped (it cannot be valued), so it is not counted either.
- `from` can be after `to` when the plan starts in the future or ended before the window; the
  response then has zero counts and `monthsElapsed: 0`.
- Sales are ignored: the value is what the plan bought, even if some was sold since.

## Tests

- `stats.rs` unit test — window intersection (start and end), months elapsed.
- `tests/integration/wealth/goals.rs` (`recurring_stats_*`) — window, months with a purchase,
  non-allocation tickers / SELL / zero quantity ignored, cost with fees and without unit price,
  share weighting, unknown price → null value and gains, savings target → 400, another member's
  goal → 404.

## Links

- [goal-recurring-investment.md](./goal-recurring-investment.md), [goals.md](./goals.md),
  [price-service.md](./price-service.md)
