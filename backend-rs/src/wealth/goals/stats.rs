//! What a recurring investment plan actually bought: the BUY rows of its allocation tickers on its
//! accounts, over the last twelve calendar months (the current one included) intersected with the
//! plan's own start and end dates.

use std::collections::{HashMap, HashSet};

use axum::extract::State;
use chrono::{Datelike, Months, NaiveDate};
use rust_decimal::Decimal;
use serde::Serialize;

use super::dto::GoalType;
use super::get_or_throw;
use crate::AppState;
use crate::accounts::jdecimal;
use crate::auth::Auth;
use crate::error::{AppError, AppResult};
use crate::http::json::Path;
use crate::ledger::decimal::{HALF_UP, divide, set_scale};
use crate::ledger::model::{AccountType, Transaction, TransactionType};
use crate::ledger::prices::Quote;
use crate::ledger::{access, holdings, transactions, valuation};

const WINDOW_MONTHS: u32 = 12;

/// Every key is always written. `currentValueEur` and the gains are null when a bought ticker has
/// no price; the gains are also null when nothing was bought.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecurringStatsResponse {
    from: NaiveDate,
    to: NaiveDate,
    #[serde(with = "jdecimal")]
    invested_eur: Decimal,
    purchases: usize,
    months_with_purchase: usize,
    months_elapsed: i32,
    #[serde(with = "jdecimal::option")]
    current_value_eur: Option<Decimal>,
    #[serde(with = "jdecimal::option")]
    gain_eur: Option<Decimal>,
    #[serde(with = "jdecimal::option")]
    gain_percent: Option<Decimal>,
}

impl RecurringStatsResponse {
    fn empty(from: NaiveDate, to: NaiveDate, months_elapsed: i32) -> Self {
        Self {
            from,
            to,
            invested_eur: Decimal::ZERO,
            purchases: 0,
            months_with_purchase: 0,
            months_elapsed,
            current_value_eur: Some(Decimal::ZERO),
            gain_eur: None,
            gain_percent: None,
        }
    }
}

/// The plan's window: the 1st of the month eleven months back, or its start date when later, to
/// today, or its end date when earlier.
fn window(
    today: NaiveDate,
    start: Option<NaiveDate>,
    end: Option<NaiveDate>,
) -> (NaiveDate, NaiveDate) {
    let first = today
        .with_day(1)
        .and_then(|d| d.checked_sub_months(Months::new(WINDOW_MONTHS - 1)))
        .unwrap_or(today);
    let from = start.map_or(first, |s| s.max(first));
    let to = end.map_or(today, |e| e.min(today));
    (from, to)
}

/// Calendar months the window touches, both ends included.
fn months_elapsed(from: NaiveDate, to: NaiveDate) -> i32 {
    (to.year() - from.year()) * 12 + to.month() as i32 - from.month() as i32 + 1
}

/// What a purchase cost, the cost-basis rule of the holdings: |qty| x unit price + |fees|, or
/// the booked amount when the row carries no unit price.
fn cost(tx: &Transaction) -> Decimal {
    match (tx.price_per_unit, tx.quantity) {
        (Some(unit), Some(qty)) => qty.abs() * unit + tx.fees.unwrap_or_default().abs(),
        _ => tx.amount.abs(),
    }
}

pub async fn recurring_stats(
    State(state): State<AppState>,
    auth: Auth,
    Path(id): Path<i64>,
) -> AppResult<axum::Json<RecurringStatsResponse>> {
    let today = state.clock.today();
    let mut conn = state.db.pool_handle();
    let goal = get_or_throw(&mut conn, id, auth.member_id).await?;
    if goal.goal_type != GoalType::RecurringInvestment {
        return Err(AppError::BadRequest(
            "Recurring stats exist only for a recurring investment plan".to_owned(),
        ));
    }
    let (from, to) = window(today, goal.start_date, goal.end_date);
    if from > to {
        // The plan starts after today or ended before the window: nothing has elapsed.
        return Ok(axum::Json(RecurringStatsResponse::empty(from, to, 0)));
    }
    let elapsed = months_elapsed(from, to);
    let tickers: HashSet<String> = goal
        .allocations
        .iter()
        .map(|a| a.ticker.trim().to_uppercase())
        .collect();
    // Goal accounts are the member's own: apply_request attaches them through a member-scoped lookup.
    let ids: Vec<i64> = goal.accounts.iter().map(|a| a.id).collect();
    let buys: Vec<Transaction> = if tickers.is_empty() || ids.is_empty() {
        Vec::new()
    } else {
        transactions::find_by_accounts_between(&mut conn, &ids, from, to)
            .await?
            .into_iter()
            .filter(|tx| {
                tx.tx_type == Some(TransactionType::Buy)
                    && tx
                        .ticker
                        .as_deref()
                        .is_some_and(|t| tickers.contains(&t.trim().to_uppercase()))
                    && tx.quantity.is_some_and(|q| !q.is_zero())
            })
            .collect()
    };
    if buys.is_empty() {
        return Ok(axum::Json(RecurringStatsResponse::empty(from, to, elapsed)));
    }

    let shares = access::shares_for(&mut conn, &goal.accounts, auth.member_id).await?;
    let prices = &*state.ledger.prices;
    // Today's EUR price of each (account, ticker) bought, read as valuation reads the line it
    // became (by ISIN when it has one, #706); a ticker no longer held is asked by ticker.
    let mut unit_prices: HashMap<(i64, String), Option<Quote>> = HashMap::new();
    for account in &goal.accounts {
        let wanted: HashSet<String> = buys
            .iter()
            .filter(|tx| tx.account_id == account.id)
            .filter_map(|tx| tx.ticker.as_deref().map(|t| t.trim().to_uppercase()))
            .collect();
        if wanted.is_empty() {
            continue;
        }
        let lines = holdings::find_by_account(&mut conn, account.id).await?;
        let quotes = valuation::quotes_for(prices, account, &lines, today).await;
        for ticker in wanted {
            let line = lines
                .iter()
                .find(|h| h.ticker.trim().to_uppercase() == ticker);
            let quote = match line {
                Some(h) => valuation::price_key(account, h).and_then(|k| quotes.get(&k).copied()),
                None => {
                    let crypto = account.account_type == AccountType::Crypto;
                    prices.quote(&ticker, crypto, today).await
                }
            };
            unit_prices.insert((account.id, ticker), quote);
        }
    }

    let mut invested = Decimal::ZERO;
    let mut value = Decimal::ZERO;
    let mut priced = true;
    let mut months = HashSet::new();
    for tx in &buys {
        let share = shares.get(&tx.account_id).copied().unwrap_or(Decimal::ZERO);
        invested += access::weigh(cost(tx), share);
        let ticker = tx
            .ticker
            .as_deref()
            .unwrap_or_default()
            .trim()
            .to_uppercase();
        match unit_prices.get(&(tx.account_id, ticker)).copied().flatten() {
            Some(quote) => {
                let qty = tx.quantity.unwrap_or_default().abs();
                value += access::weigh(qty * quote.price, share);
            }
            None => priced = false,
        }
        months.insert((tx.date.year(), tx.date.month()));
    }
    let invested = set_scale(invested, 2, HALF_UP);
    // A partial sum would read as a loss the size of the unpriced lines: unknown, not lower.
    let current_value = priced.then(|| set_scale(value, 2, HALF_UP));
    let gain = current_value.map(|v| v - invested);
    let gain_percent = gain
        .filter(|_| !invested.is_zero())
        .map(|g| divide(g * Decimal::ONE_HUNDRED, invested, 2, HALF_UP));
    Ok(axum::Json(RecurringStatsResponse {
        from,
        to,
        invested_eur: invested,
        purchases: buys.len(),
        months_with_purchase: months.len(),
        months_elapsed: elapsed,
        current_value_eur: current_value,
        gain_eur: gain,
        gain_percent,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(s: &str) -> NaiveDate {
        s.parse().unwrap()
    }

    #[test]
    fn the_window_is_the_last_twelve_calendar_months_cut_by_the_plan_dates() {
        let today = day("2026-11-03");
        assert_eq!(window(today, None, None), (day("2025-12-01"), today));
        let (from, to) = window(today, Some(day("2026-01-15")), Some(day("2026-06-30")));
        assert_eq!((from, to), (day("2026-01-15"), day("2026-06-30")));
        assert_eq!(months_elapsed(from, to), 6);
        assert_eq!(months_elapsed(day("2025-12-01"), today), 12);
    }
}
