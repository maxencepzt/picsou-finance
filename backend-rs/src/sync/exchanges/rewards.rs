//! ExchangeRewardSync: an exchange's yield rewards as one passive-income row per month and asset.
//!
//! Each row is a budget-neutral DIVIDEND on the exchange account, keyed in external_id by
//! `<exchange>-reward:<accountId>:<yyyy-MM>:<ASSET>`. A sync re-reads the months the last 180
//! days cover whole and upserts them, so a missed sync catches up and nothing counts twice;
//! older months are never touched. Each credit is valued at its own day's price (at most 7 days
//! older). A month with an unpriced credit is skipped, a new month worth under a cent adds no
//! row, and a month is never rewritten downward: rewards only add up, so a lower total is a
//! short read.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use chrono::{DateTime, Datelike, Days, Months, NaiveDate, NaiveTime, Utc};
use rust_decimal::Decimal;

use super::model::{ExchangeCredentials, ExchangeReward, ExchangeType};
use super::port::{ExchangePort, fits_numeric_20_8};
use crate::AppState;
use crate::db::DbTx;
use crate::ledger::decimal::{HALF_UP, set_scale};
use crate::ledger::model::{NewTransaction, TransactionType};
use crate::ledger::{prices, transactions};

const LOOKBACK_DAYS: u64 = 180;
const MAX_PRICE_AGE_DAYS: u64 = 7;

/// Runs once the balance sync has committed and only logs a failure: rewards must never cost
/// the user a balance update, and the next sync re-reads the whole window.
pub(super) async fn sync(
    state: &AppState,
    adapter: &dyn ExchangePort,
    exchange: ExchangeType,
    credentials: &ExchangeCredentials,
    account_id: i64,
) {
    if let Err(e) = try_sync(state, adapter, exchange, credentials, account_id).await {
        tracing::warn!(
            "{exchange} reward sync failed for account {account_id} -- the next sync retries it: {e}"
        );
    }
}

/// The first month the lookback covers whole: the month it starts in is only partly read.
pub(super) fn first_whole_month(today: NaiveDate) -> NaiveDate {
    let start = today - Days::new(LOOKBACK_DAYS);
    start.with_day(1).expect("day 1 exists") + Months::new(1)
}

async fn try_sync(
    state: &AppState,
    adapter: &dyn ExchangePort,
    exchange: ExchangeType,
    credentials: &ExchangeCredentials,
    account_id: i64,
) -> anyhow::Result<()> {
    let from = first_whole_month(state.clock.today());
    let since = from.and_time(NaiveTime::MIN).and_utc();
    let rewards = adapter
        .fetch_rewards(credentials, since)
        .await
        .map_err(|e| anyhow::anyhow!("{e:?}"))?;
    if rewards.is_empty() {
        return Ok(());
    }
    let assets: BTreeSet<String> = rewards.iter().map(|r| r.asset.clone()).collect();
    // Written and committed on its own before the prices are read.
    state
        .market
        .prices()
        .backfill_historical_prices(&assets, from, true)
        .await;
    let rows = month_rows(state, &rewards, exchange).await?;
    let now = state.clock.now();
    let mut tx = state.db.begin().await?;
    let mut written = 0;
    for row in &rows {
        if upsert(&mut tx, exchange, account_id, row, now).await? {
            written += 1;
        }
    }
    tx.commit().await?;
    tracing::info!("{exchange} rewards: {written} month rows written for account {account_id}");
    Ok(())
}

struct MonthRow {
    month: String,
    asset: String,
    date: NaiveDate,
    quantity: Decimal,
    eur: Decimal,
}

/// One row per month and asset; a month whose credits cannot all be valued is left out.
async fn month_rows(
    state: &AppState,
    rewards: &[ExchangeReward],
    exchange: ExchangeType,
) -> anyhow::Result<Vec<MonthRow>> {
    let mut groups: BTreeMap<(String, String), Vec<&ExchangeReward>> = BTreeMap::new();
    for reward in rewards {
        let month = reward.time.format("%Y-%m").to_string();
        groups
            .entry((month, reward.asset.clone()))
            .or_default()
            .push(reward);
    }
    let mut price_cache: HashMap<(String, NaiveDate), Option<Decimal>> = HashMap::new();
    let mut rows = Vec::new();
    'month: for ((month, asset), credits) in groups {
        let (mut quantity, mut eur, mut date) = (Decimal::ZERO, Decimal::ZERO, NaiveDate::MIN);
        for credit in credits {
            let day = credit.time.date_naive();
            let key = (asset.clone(), day);
            let price = match price_cache.get(&key) {
                Some(price) => *price,
                None => {
                    // A provider failure leaves an old snapshot as the latest one: refuse it.
                    let price = prices::latest_price_on_or_before(&state.db, &asset, day)
                        .await?
                        .filter(|s| s.date >= day - Days::new(MAX_PRICE_AGE_DAYS))
                        .map(|s| s.price_eur);
                    price_cache.insert(key, price);
                    price
                }
            };
            let valued = price
                .and_then(|p| credit.amount.checked_mul(p))
                .and_then(|value| eur.checked_add(value));
            let (Some(valued), Some(summed)) = (valued, quantity.checked_add(credit.amount)) else {
                tracing::warn!(
                    "{exchange} rewards {month}:{asset}: no EUR price for every credit -- month left as it was"
                );
                continue 'month;
            };
            eur = valued;
            quantity = summed;
            date = date.max(day);
        }
        let eur = set_scale(eur, 2, HALF_UP);
        if !fits_numeric_20_8(quantity) || !fits_numeric_20_8(eur) {
            tracing::warn!("{exchange} rewards {month}:{asset}: outside the supported range");
            continue;
        }
        rows.push(MonthRow {
            month,
            asset,
            date,
            quantity,
            eur,
        });
    }
    Ok(rows)
}

/// False when nothing is written: dust under a cent with no row yet, or a total below the
/// stored one.
async fn upsert(
    tx: &mut DbTx<'_>,
    exchange: ExchangeType,
    account_id: i64,
    row: &MonthRow,
    now: DateTime<Utc>,
) -> sqlx::Result<bool> {
    let external_id = format!(
        "{}-reward:{account_id}:{}:{}",
        exchange.as_str().to_ascii_lowercase(),
        row.month,
        row.asset
    );
    let stored =
        transactions::find_by_account_and_external_id(&mut *tx, account_id, &external_id).await?;
    if stored.is_none() && row.eur.is_zero() {
        return Ok(false);
    }
    if let Some(stored_quantity) = stored.as_ref().and_then(|t| t.quantity)
        && row.quantity < stored_quantity
    {
        tracing::warn!(
            "{exchange} rewards {}:{}: read {} below the stored {stored_quantity} -- keeping the stored row",
            row.month,
            row.asset,
            row.quantity
        );
        return Ok(false);
    }
    let description = format!("{} rewards {}", capitalized(exchange), row.asset);
    match stored {
        Some(mut existing) => {
            existing.tx_type = Some(TransactionType::Dividend);
            existing.ticker = Some(row.asset.clone());
            existing.name = Some(row.asset.clone());
            existing.budget_neutral = true;
            existing.date = row.date;
            existing.quantity = Some(row.quantity);
            existing.amount = row.eur;
            existing.merchant_label = Some(description.clone());
            existing.description = description;
            transactions::update(&mut *tx, &existing).await?;
        }
        None => {
            let mut new = NewTransaction::new(account_id, row.date, description.clone(), row.eur);
            new.external_id = Some(external_id);
            new.tx_type = Some(TransactionType::Dividend);
            new.ticker = Some(row.asset.clone());
            new.name = Some(row.asset.clone());
            new.budget_neutral = true;
            new.quantity = Some(row.quantity);
            new.merchant_label = Some(description);
            transactions::insert(&mut *tx, &new, now).await?;
        }
    }
    Ok(true)
}

/// BINANCE as Binance.
fn capitalized(exchange: ExchangeType) -> String {
    let name = exchange.as_str().to_ascii_lowercase();
    let mut chars = name.chars();
    chars
        .next()
        .map(|first| first.to_ascii_uppercase().to_string() + chars.as_str())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_starts_on_the_first_month_it_covers_whole() {
        let day = |y, m, d| NaiveDate::from_ymd_opt(y, m, d).unwrap();
        // 180 days before 2026-01-15 is 2025-07-19: July is only partly read.
        assert_eq!(first_whole_month(day(2026, 1, 15)), day(2025, 8, 1));
        assert_eq!(first_whole_month(day(2026, 6, 29)), day(2026, 1, 1));
    }

    #[test]
    fn the_description_names_the_exchange_as_a_word() {
        assert_eq!(capitalized(ExchangeType::Binance), "Binance");
    }
}
