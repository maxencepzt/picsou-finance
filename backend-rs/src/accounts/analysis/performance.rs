//! InvestmentPerformanceService: how the investment accounts performed (TWR, XIRR, volatility,
//! drawdown), against which index, and at what cost (`docs/features/investment-performance.md`).
//!
//! The metrics are statistics, not ledger amounts: like Java's PerformanceCalculator and Xirr
//! they run on f64 (sqrt, pow), and every figure that leaves is rounded back into a Decimal.

use std::collections::{BTreeSet, HashMap};
use std::str::FromStr;

use chrono::NaiveDate;
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use serde::Serialize;

use super::math::scale2;
use crate::AppState;
use crate::accounts::history::{self, minus_months};
use crate::accounts::holdings;
use crate::db;
use crate::error::{AppError, AppResult};
use crate::ledger::access::{self, weigh};
use crate::ledger::decimal::{HALF_UP, divide, set_scale};
use crate::ledger::model::{Account, AccountType, AssetClass};

/// The windows the page offers, in months; 0 is all available history.
const WINDOWS: [i32; 6] = [0, 3, 6, 12, 36, 60];
/// What "all" means to build_history, as the dashboard's ALL range passes it.
const ALL_HISTORY_MONTHS: i32 = 1200;

/// "All history" as a query bound: older than any row this app can hold.
fn beginning() -> NaiveDate {
    NaiveDate::from_ymd_opt(1900, 1, 1).expect("valid date")
}

const MIN_DAYS_ANNUALISED: i64 = 365;
const MIN_RETURNS_VOLATILITY: usize = 20;
const MIN_DAYS_XIRR: i64 = 30;

/// The indices the performance chart can be compared with, each tracked by a EUR-quoted UCITS
/// ETF the Yahoo adapter prices daily. A whitelist on purpose, and the only list of these
/// tickers: the price jobs read it to keep the series filled, and no request ever names a ticker.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum BenchmarkKey {
    MsciWorld,
    Sp500,
    Cac40,
}

impl BenchmarkKey {
    pub const ALL: [BenchmarkKey; 3] = [Self::MsciWorld, Self::Sp500, Self::Cac40];

    pub fn ticker(self) -> &'static str {
        match self {
            Self::MsciWorld => "IWDA.AS",
            Self::Sp500 => "SXR8.DE",
            Self::Cac40 => "C40.PA",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::MsciWorld => "MSCI World",
            Self::Sp500 => "S&P 500",
            Self::Cac40 => "CAC 40",
        }
    }

    /// Enum.valueOf: the constant's exact name.
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "MSCI_WORLD" => Some(Self::MsciWorld),
            "SP500" => Some(Self::Sp500),
            "CAC40" => Some(Self::Cac40),
            _ => None,
        }
    }

    /// Every benchmark ticker, for the jobs that keep their price_snapshot rows current.
    pub fn tickers() -> BTreeSet<String> {
        Self::ALL.iter().map(|k| k.ticker().to_owned()).collect()
    }
}

// --- Xirr --------------------------------------------------------------------------------------

/// One cash flow; negative = money put in, positive = money taken out (or the final value).
#[derive(Debug, Clone, Copy)]
pub struct CashFlow {
    pub date: NaiveDate,
    pub amount: f64,
}

/// -99.99 %/yr: at -100 % every discount factor is a division by zero.
const LOWEST_RATE: f64 = -0.9999;
/// +1 000 000 %/yr. A bracket that still has no sign change there has no credible root.
const HIGHEST_RATE: f64 = 10_000.0;
const TOLERANCE: f64 = 1e-10;
const MAX_ITERATIONS: usize = 300;

/// Xirr.solve: the annual rate (0.1 = 10 %/yr) at which the flows' NPV is zero, 365-day year, by
/// bisection; None when the flows have no root.
pub fn xirr(flows: &[CashFlow]) -> Option<f64> {
    let origin = flows.iter().map(|f| f.date).min()?;
    let npv = |rate: f64| -> f64 {
        flows
            .iter()
            .map(|f| f.amount / (1.0 + rate).powf((f.date - origin).num_days() as f64 / 365.0))
            .sum()
    };
    let same_sign = |a: f64, b: f64| (a > 0.0 && b > 0.0) || (a < 0.0 && b < 0.0);

    let mut low = LOWEST_RATE;
    let mut npv_low = npv(low);
    let mut high = 1.0;
    let mut npv_high = npv(high);
    while same_sign(npv_low, npv_high) && high < HIGHEST_RATE {
        high *= 10.0;
        npv_high = npv(high);
    }
    if !npv_low.is_finite() || !npv_high.is_finite() || same_sign(npv_low, npv_high) {
        return None;
    }
    let mut i = 0;
    while i < MAX_ITERATIONS && high - low > TOLERANCE {
        let mid = (low + high) / 2.0;
        let npv_mid = npv(mid);
        if npv_mid == 0.0 {
            return Some(mid);
        }
        if same_sign(npv_mid, npv_low) {
            low = mid;
            npv_low = npv_mid;
        } else {
            high = mid;
        }
        i += 1;
    }
    Some((low + high) / 2.0)
}

// --- PerformanceCalculator ---------------------------------------------------------------------

/// One day of the series. `invested` None means the cost basis is unknown that day.
#[derive(Debug, Clone, Copy)]
pub struct Sample {
    pub date: NaiveDate,
    pub value: f64,
    pub invested: Option<f64>,
}

/// Every metric that cannot be measured honestly is None, never 0.
#[derive(Debug, Default)]
pub struct Metrics {
    /// Base-100 running product of the returns, one per sample.
    pub index: Vec<f64>,
    pub twr_percent: Option<f64>,
    pub annualized_percent: Option<f64>,
    pub xirr_percent: Option<f64>,
    pub volatility_percent: Option<f64>,
    pub max_drawdown_percent: Option<f64>,
    pub max_drawdown_from: Option<NaiveDate>,
    pub max_drawdown_to: Option<NaiveDate>,
}

/// NaN or infinity would serialise as an invalid JSON token; it is no answer either.
fn finite(value: f64) -> Option<f64> {
    value.is_finite().then_some(value)
}

/// PerformanceCalculator.compute, with flow F_t = I_t - I_{t-1}.
pub fn compute(samples: &[Sample]) -> Metrics {
    let n = samples.len();
    let mut index = Vec::with_capacity(n);
    let mut returns = Vec::new();
    let mut product = 1.0;
    let mut return_days = 0_i64;
    for t in 0..n {
        if t > 0 {
            let (prev, cur) = (samples[t - 1], samples[t]);
            // An unknown basis on either side makes the day's flow unknown: skip the return
            // rather than book a deposit as a gain.
            if let (true, Some(pi), Some(ci)) = (prev.value > 0.0, prev.invested, cur.invested) {
                let flow = ci - pi;
                let r = (cur.value - flow) / prev.value - 1.0;
                product *= 1.0 + r;
                returns.push(r);
                return_days += (cur.date - prev.date).num_days();
            }
        }
        index.push(100.0 * product);
    }
    let span_days = if n == 0 {
        0
    } else {
        (samples[n - 1].date - samples[0].date).num_days()
    };

    let twr = if returns.is_empty() {
        None
    } else {
        finite((product - 1.0) * 100.0)
    };
    let annualized = if twr.is_none() || span_days < MIN_DAYS_ANNUALISED || product <= 0.0 {
        None
    } else {
        finite((product.powf(365.0 / span_days as f64) - 1.0) * 100.0)
    };
    let volatility = if returns.len() < MIN_RETURNS_VOLATILITY {
        None
    } else {
        let mean_gap = return_days as f64 / returns.len() as f64;
        finite(stdev(&returns) * (365.0 / mean_gap).sqrt() * 100.0)
    };

    // Worst peak-to-trough of the index. Zero with no dates when it never fell.
    let mut metrics = Metrics::default();
    if n > 0 {
        let mut peak = index[0];
        let mut peak_date = samples[0].date;
        let mut worst = 0.0;
        for t in 1..n {
            let level = index[t];
            if level > peak {
                peak = level;
                peak_date = samples[t].date;
            } else if peak > 0.0 && level / peak - 1.0 < worst {
                worst = level / peak - 1.0;
                metrics.max_drawdown_from = Some(peak_date);
                metrics.max_drawdown_to = Some(samples[t].date);
            }
        }
        metrics.max_drawdown_percent = finite(worst * 100.0);
    }
    metrics.xirr_percent = xirr_of(samples, span_days);
    metrics.index = index;
    metrics.twr_percent = twr;
    metrics.annualized_percent = annualized;
    metrics.volatility_percent = volatility;
    metrics
}

/// -V_0 at the start, -F_t on each flow day, +V_T at the end.
fn xirr_of(samples: &[Sample], span_days: i64) -> Option<f64> {
    if span_days < MIN_DAYS_XIRR {
        return None;
    }
    let invested: Vec<f64> = samples.iter().map(|s| s.invested).collect::<Option<_>>()?;
    let first = samples.first()?;
    let last = samples.last()?;
    let mut flows = vec![CashFlow {
        date: first.date,
        amount: -first.value,
    }];
    for t in 1..samples.len() {
        let flow = invested[t] - invested[t - 1];
        if flow != 0.0 {
            flows.push(CashFlow {
                date: samples[t].date,
                amount: -flow,
            });
        }
    }
    flows.push(CashFlow {
        date: last.date,
        amount: last.value,
    });
    xirr(&flows).and_then(|rate| finite(rate * 100.0))
}

fn stdev(values: &[f64]) -> f64 {
    let mean = values.iter().sum::<f64>() / values.len() as f64;
    let squares: f64 = values.iter().map(|v| (v - mean) * (v - mean)).sum();
    (squares / (values.len() - 1) as f64).sqrt()
}

/// BigDecimal.valueOf(double): the shortest decimal that reads back as the same double.
pub fn value_of(value: f64) -> Option<Decimal> {
    if value == 0.0 {
        // BigDecimal has no negative zero.
        return Some(Decimal::ZERO);
    }
    if !value.is_finite() {
        return None;
    }
    Decimal::from_str(&format!("{value}"))
        .or_else(|_| Decimal::from_scientific(&format!("{value:e}")))
        .ok()
}

/// BigDecimal.valueOf(value).setScale(digits, HALF_UP), sent as the double Java sent.
fn round(value: Option<f64>, digits: u32) -> Option<Decimal> {
    value
        .and_then(value_of)
        .map(|d| set_scale(d, digits, HALF_UP))
}

// --- responses ---------------------------------------------------------------------------------

/// Null metrics are sent as null, never omitted (Java's @JsonInclude(ALWAYS)).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PerformanceResponse {
    from: NaiveDate,
    to: NaiveDate,
    #[serde(with = "crate::accounts::jdecimal")]
    value_eur: Decimal,
    #[serde(with = "crate::accounts::jdecimal::option")]
    invested_eur: Option<Decimal>,
    #[serde(with = "crate::accounts::jdecimal::double::option")]
    twr_percent: Option<Decimal>,
    #[serde(with = "crate::accounts::jdecimal::double::option")]
    annualized_percent: Option<Decimal>,
    #[serde(with = "crate::accounts::jdecimal::double::option")]
    xirr_percent: Option<Decimal>,
    #[serde(with = "crate::accounts::jdecimal::double::option")]
    volatility_percent: Option<Decimal>,
    #[serde(with = "crate::accounts::jdecimal::double::option")]
    max_drawdown_percent: Option<Decimal>,
    max_drawdown_from: Option<NaiveDate>,
    max_drawdown_to: Option<NaiveDate>,
    points: Vec<PerformancePoint>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PerformancePoint {
    date: NaiveDate,
    #[serde(with = "crate::accounts::jdecimal")]
    value_eur: Decimal,
    #[serde(with = "crate::accounts::jdecimal::option")]
    invested_eur: Option<Decimal>,
    #[serde(with = "crate::accounts::jdecimal::double")]
    index: Decimal,
}

/// Daily EUR closes of a benchmark ETF, oldest first.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkResponse {
    key: BenchmarkKey,
    ticker: &'static str,
    label: &'static str,
    points: Vec<BenchmarkPoint>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct BenchmarkPoint {
    date: NaiveDate,
    #[serde(with = "crate::accounts::jdecimal")]
    price_eur: Decimal,
}

/// What the member's investments cost: the funds' ongoing charges, and the broker fees paid.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeesResponse {
    from: NaiveDate,
    to: NaiveDate,
    #[serde(with = "crate::accounts::jdecimal::option")]
    weighted_ter_percent: Option<Decimal>,
    #[serde(with = "crate::accounts::jdecimal::option")]
    annual_cost_eur: Option<Decimal>,
    #[serde(with = "crate::accounts::jdecimal")]
    covered_value_eur: Decimal,
    #[serde(with = "crate::accounts::jdecimal")]
    total_value_eur: Decimal,
    lines: Vec<FeeLine>,
    #[serde(with = "crate::accounts::jdecimal")]
    broker_fees_eur: Decimal,
    broker_fees_count: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct FeeLine {
    ticker: String,
    name: Option<String>,
    #[serde(with = "crate::accounts::jdecimal")]
    value_eur: Decimal,
    #[serde(with = "crate::accounts::jdecimal::option")]
    ter_percent: Option<Decimal>,
}

// --- the service -------------------------------------------------------------------------------

pub fn require_window(months: i32) -> AppResult<()> {
    if WINDOWS.contains(&months) {
        Ok(())
    } else {
        Err(AppError::BadRequest(
            "months must be one of 0, 3, 6, 12, 36, 60".to_owned(),
        ))
    }
}

/// The member's non-hidden accounts of the INVESTMENT class. Pocket sub-accounts are left out
/// like the dashboard leaves them out: their balance is already counted in the parent wallet.
async fn investment_accounts(
    conn: &mut db::DbHandle<'_>,
    member_id: i64,
) -> sqlx::Result<Vec<Account>> {
    Ok(access::readable_accounts(conn, member_id)
        .await?
        .into_iter()
        .filter(|a| !a.hidden && a.parent_account_id.is_none())
        .filter(|a| AssetClass::of(a.account_type) == AssetClass::Investment)
        .collect())
}

pub async fn performance(
    state: &AppState,
    member_id: i64,
    months: i32,
) -> AppResult<PerformanceResponse> {
    require_window(months)?;
    let today = state.clock.today();
    let mut conn = state.db.pool_handle();
    let ids: Vec<i64> = investment_accounts(&mut conn, member_id)
        .await?
        .iter()
        .map(|a| a.id)
        .collect();
    // build_history already sums balance + invested snapshots at the member's share and swaps
    // today's point for a live valuation: the same series the dashboard chart shows.
    let series = if ids.is_empty() {
        Vec::new()
    } else {
        let window = if months == 0 {
            ALL_HISTORY_MONTHS
        } else {
            months
        };
        history::build_history(state, &mut conn, &ids, window, false, member_id).await?
    };
    let samples: Vec<Sample> = series
        .iter()
        .map(|p| Sample {
            date: p.date,
            value: p.total.to_f64().unwrap_or_default(),
            invested: p.invested.and_then(|i| i.to_f64()),
        })
        .collect();
    let metrics = compute(&samples);
    let points = series
        .iter()
        .zip(&metrics.index)
        .map(|(p, index)| PerformancePoint {
            date: p.date,
            value_eur: scale2(p.total),
            invested_eur: p.invested.map(scale2),
            index: round(Some(*index), 4).unwrap_or_default(),
        })
        .collect();
    let (first, last) = (series.first(), series.last());
    Ok(PerformanceResponse {
        from: match first {
            Some(p) => p.date,
            None if months == 0 => today,
            None => minus_months(today, months),
        },
        to: last.map_or(today, |p| p.date),
        value_eur: last.map_or(Decimal::ZERO, |p| scale2(p.total)),
        invested_eur: match last {
            Some(p) => p.invested.map(scale2),
            None => Some(Decimal::ZERO),
        },
        twr_percent: round(metrics.twr_percent, 2),
        annualized_percent: round(metrics.annualized_percent, 2),
        xirr_percent: round(metrics.xirr_percent, 2),
        volatility_percent: round(metrics.volatility_percent, 2),
        max_drawdown_percent: round(metrics.max_drawdown_percent, 2),
        max_drawdown_from: metrics.max_drawdown_from,
        max_drawdown_to: metrics.max_drawdown_to,
        points,
    })
}

/// Whatever price_snapshot holds for the benchmark over the window, empty until the jobs have
/// filled it. Never fetches: a GET does not change state, so the rows come from the startup
/// backfill (5 years) and the hourly price refresh (one a day).
pub async fn benchmark(
    state: &AppState,
    key: BenchmarkKey,
    months: i32,
) -> AppResult<BenchmarkResponse> {
    require_window(months)?;
    let to = state.clock.today();
    let from = if months == 0 {
        beginning()
    } else {
        minus_months(to, months)
    };
    let rows: Vec<(NaiveDate, Decimal)> = db::query_as(
        "SELECT date, price_eur FROM price_snapshot WHERE ticker = $1 AND date BETWEEN $2 AND $3 \
         ORDER BY date",
    )
    .bind(key.ticker())
    .bind(from)
    .bind(to)
    .fetch_all(&state.db)
    .await?;
    Ok(BenchmarkResponse {
        key,
        ticker: key.ticker(),
        label: key.label(),
        points: rows
            .into_iter()
            .map(|(date, price_eur)| BenchmarkPoint { date, price_eur })
            .collect(),
    })
}

/// account_id, date, amount, fees, tx_type.
type FeeRow = (i64, NaiveDate, Decimal, Option<Decimal>, Option<String>);

pub async fn fees(state: &AppState, member_id: i64, months: i32) -> AppResult<FeesResponse> {
    require_window(months)?;
    let today = state.clock.today();
    let prices = &*state.ledger.prices;
    let mut conn = state.db.pool_handle();
    let accounts = investment_accounts(&mut conn, member_id).await?;
    let shares = access::shares_for(&mut conn, &accounts, member_id).await?;
    let share = |id: i64| shares.get(&id).copied().unwrap_or_default();

    // A coin and a listed fund can share a symbol; keep them apart, as the price paths do.
    // In first-seen order, (ticker, crypto) -> (value, name).
    let mut lines_by_key: Vec<((String, bool), Decimal, Option<String>)> = Vec::new();
    for account in &accounts {
        let crypto = account.account_type == AccountType::Crypto;
        let lines = holdings::holdings_of(
            &mut conn,
            prices,
            &*state.accounts.crypto_logos,
            account,
            today,
        )
        .await?;
        for holding in lines {
            let Some(value_eur) = holding.current_value_eur else {
                continue;
            };
            let value = weigh(value_eur, share(account.id));
            if value <= Decimal::ZERO {
                continue;
            }
            let key = (holding.ticker.to_uppercase(), crypto);
            match lines_by_key.iter_mut().find(|(k, ..)| *k == key) {
                Some((_, sum, _)) => *sum += value,
                None => lines_by_key.push((key, value, holding.name)),
            }
        }
    }

    let listed: Vec<String> = lines_by_key
        .iter()
        .filter(|((_, crypto), ..)| !crypto)
        .map(|((ticker, _), ..)| ticker.clone())
        .collect();
    let ter_by_ticker: HashMap<String, Option<Decimal>> = if listed.is_empty() {
        HashMap::new()
    } else {
        db::query_as::<(String, Option<Decimal>)>(
            "SELECT ticker, ter_percent FROM security_profile WHERE upper(ticker) = ANY($1)",
        )
        .bind(&listed)
        .fetch_all(&mut conn)
        .await?
        .into_iter()
        .map(|(ticker, ter)| (ticker.to_uppercase(), ter))
        .collect()
    };

    let mut lines = Vec::with_capacity(lines_by_key.len());
    let mut covered = Decimal::ZERO;
    let mut total = Decimal::ZERO;
    let mut weighted = Decimal::ZERO; // sum of value x TER
    for ((ticker, crypto), value, name) in lines_by_key {
        // A share's profile has no TER, so it falls out here with the coins.
        let ter = if crypto {
            None
        } else {
            ter_by_ticker.get(&ticker).copied().flatten()
        };
        total += value;
        if let Some(ter) = ter {
            covered += value;
            weighted += value * ter;
        }
        lines.push(FeeLine {
            ticker,
            name,
            value_eur: scale2(value),
            ter_percent: ter,
        });
    }
    lines.sort_by_key(|line| std::cmp::Reverse(line.value_eur));
    let any_ter = covered > Decimal::ZERO;

    let from = (months != 0).then(|| minus_months(today, months));
    let by_id: HashMap<i64, &Account> = accounts.iter().map(|a| (a.id, a)).collect();
    let ids: Vec<i64> = by_id.keys().copied().collect();
    let transactions: Vec<FeeRow> = if ids.is_empty() {
        Vec::new()
    } else {
        db::query_as(
            "SELECT account_id, date, amount, fees, tx_type FROM transaction \
                 WHERE account_id = ANY($1) AND date BETWEEN $2 AND $3 ORDER BY date",
        )
        .bind(&ids)
        .bind(from.unwrap_or_else(beginning))
        .bind(today)
        .fetch_all(&mut conn)
        .await?
    };
    let mut broker_fees = Decimal::ZERO;
    let mut broker_fees_count = 0;
    let mut earliest = today;
    for (account_id, date, amount, tx_fees, tx_type) in transactions {
        earliest = earliest.min(date);
        let mut fee = tx_fees.map_or(Decimal::ZERO, |f| f.abs());
        if tx_type.as_deref() == Some("FEE") {
            fee += amount.abs();
        }
        if fee.is_zero() {
            continue;
        }
        let Some(account) = by_id.get(&account_id) else {
            continue;
        };
        // shortcut: converted at today's FX rate, not the trade date's; exact for EUR accounts.
        let fee_eur = prices
            .to_eur(Some(fee), &account.currency, None, today)
            .await;
        broker_fees += weigh(fee_eur, share(account_id));
        broker_fees_count += 1;
    }

    Ok(FeesResponse {
        from: from.unwrap_or(earliest),
        to: today,
        weighted_ter_percent: any_ter.then(|| divide(weighted, covered, 3, HALF_UP)),
        annual_cost_eur: any_ter.then(|| divide(weighted, Decimal::ONE_HUNDRED, 2, HALF_UP)),
        covered_value_eur: scale2(covered),
        total_value_eur: scale2(total),
        lines,
        broker_fees_eur: scale2(broker_fees),
        broker_fees_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(y: i32, m: u32, d: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, d).unwrap()
    }

    fn d0() -> NaiveDate {
        day(2025, 1, 1)
    }

    fn daily(values: &[f64], invested: &[f64]) -> Vec<Sample> {
        values
            .iter()
            .zip(invested)
            .enumerate()
            .map(|(i, (v, inv))| Sample {
                date: d0() + chrono::Days::new(i as u64),
                value: *v,
                invested: Some(*inv),
            })
            .collect()
    }

    fn close(a: f64, b: f64, within: f64) -> bool {
        (a - b).abs() <= within
    }

    // --- XirrTest ---

    #[test]
    fn xirr_matches_excels_documented_example() {
        // Microsoft's XIRR reference example, documented result 0.373362535.
        let rate = xirr(&[
            CashFlow {
                date: day(2008, 1, 1),
                amount: -10000.0,
            },
            CashFlow {
                date: day(2008, 3, 1),
                amount: 2750.0,
            },
            CashFlow {
                date: day(2008, 10, 30),
                amount: 4250.0,
            },
            CashFlow {
                date: day(2009, 2, 15),
                amount: 3250.0,
            },
            CashFlow {
                date: day(2009, 4, 1),
                amount: 2750.0,
            },
        ])
        .unwrap();
        assert!(close(rate, 0.373362535, 1e-8), "{rate}");
    }

    #[test]
    fn xirr_solves_a_loss() {
        let rate = xirr(&[
            CashFlow {
                date: day(2025, 1, 1),
                amount: -1000.0,
            },
            CashFlow {
                date: day(2026, 1, 1),
                amount: 800.0,
            },
        ])
        .unwrap();
        assert!(close(rate, -0.2, 1e-8), "{rate}");
    }

    #[test]
    fn xirr_flows_of_one_sign_have_no_root() {
        assert!(
            xirr(&[
                CashFlow {
                    date: day(2025, 1, 1),
                    amount: -1000.0,
                },
                CashFlow {
                    date: day(2026, 1, 1),
                    amount: -500.0,
                },
            ])
            .is_none()
        );
        assert!(xirr(&[]).is_none());
    }

    // --- PerformanceCalculatorTest ---

    #[test]
    fn empty_series_every_metric_is_none() {
        let r = compute(&[]);
        assert!(r.index.is_empty());
        assert!(r.twr_percent.is_none());
        assert!(r.annualized_percent.is_none());
        assert!(r.xirr_percent.is_none());
        assert!(r.volatility_percent.is_none());
        assert!(r.max_drawdown_percent.is_none());
        assert!(r.max_drawdown_from.is_none());
    }

    #[test]
    fn single_point_has_no_return_but_a_zero_drawdown() {
        let r = compute(&daily(&[1000.0], &[1000.0]));
        assert_eq!(r.index, vec![100.0]);
        assert!(r.twr_percent.is_none());
        assert_eq!(r.max_drawdown_percent, Some(0.0));
        assert!(r.max_drawdown_from.is_none());
    }

    #[test]
    fn flat_series_is_zero_everywhere_it_can_be_measured() {
        // 40 days at 1000 with 1000 invested: 39 returns of exactly 0, span 39 days.
        let flat = [1000.0; 40];
        let r = compute(&daily(&flat, &flat));
        assert_eq!(r.index.len(), 40);
        assert!(r.index.iter().all(|i| *i == 100.0));
        assert_eq!(r.twr_percent, Some(0.0));
        assert_eq!(r.volatility_percent, Some(0.0));
        assert_eq!(r.max_drawdown_percent, Some(0.0));
        assert!(close(r.xirr_percent.unwrap(), 0.0, 1e-6));
        // 39 days cannot be annualised.
        assert!(r.annualized_percent.is_none());
    }

    #[test]
    fn a_deposit_is_a_flow_not_a_gain() {
        let r = compute(&daily(&[1000.0, 2000.0], &[1000.0, 2000.0]));
        assert!(close(r.twr_percent.unwrap(), 0.0, 1e-9));
        assert!(close(r.index[1], 100.0, 1e-9));
    }

    #[test]
    fn returns_from_an_empty_portfolio_are_skipped() {
        let r = compute(&daily(&[0.0, 0.0, 1000.0], &[0.0, 0.0, 1000.0]));
        assert!(r.twr_percent.is_none());
        assert_eq!(r.index, vec![100.0, 100.0, 100.0]);
    }

    #[test]
    fn known_drawdown_is_peak_to_trough_with_dates() {
        // 100 -> 120 -> 90 -> 110 -> 130, nothing deposited: the trough is 90 after the 120 peak.
        let r = compute(&daily(&[100.0, 120.0, 90.0, 110.0, 130.0], &[100.0; 5]));
        for (got, want) in r.index.iter().zip([100.0, 120.0, 90.0, 110.0, 130.0]) {
            assert!(close(*got, want, 1e-9), "{got}");
        }
        assert!(close(r.twr_percent.unwrap(), 30.0, 1e-9));
        assert!(close(r.max_drawdown_percent.unwrap(), -25.0, 1e-9));
        assert_eq!(r.max_drawdown_from, Some(day(2025, 1, 2)));
        assert_eq!(r.max_drawdown_to, Some(day(2025, 1, 3)));
        // Four returns are not a volatility.
        assert!(r.volatility_percent.is_none());
    }

    #[test]
    fn one_year_at_ten_percent_annualises_and_xirrs_to_ten() {
        let r = compute(&[
            Sample {
                date: d0(),
                value: 1000.0,
                invested: Some(1000.0),
            },
            Sample {
                date: d0() + chrono::Days::new(365),
                value: 1100.0,
                invested: Some(1000.0),
            },
        ]);
        assert!(close(r.twr_percent.unwrap(), 10.0, 1e-9));
        assert!(close(r.annualized_percent.unwrap(), 10.0, 1e-9));
        assert!(close(r.xirr_percent.unwrap(), 10.0, 1e-6));
    }

    #[test]
    fn xirr_weighs_a_mid_year_deposit_by_the_time_it_was_invested() {
        // 1000 for a year, +1000 deposited at day 182, ends at 2150. Hand-solved:
        // 1000(1+r) + 1000(1+r)^(183/365) = 2150 -> r = 10.0713 %.
        let r = compute(&[
            Sample {
                date: d0(),
                value: 1000.0,
                invested: Some(1000.0),
            },
            Sample {
                date: d0() + chrono::Days::new(182),
                value: 1000.0,
                invested: Some(2000.0),
            },
            Sample {
                date: d0() + chrono::Days::new(365),
                value: 2150.0,
                invested: Some(2000.0),
            },
        ]);
        let rate = r.xirr_percent.unwrap() / 100.0;
        assert!(close(
            1000.0 * (1.0 + rate) + 1000.0 * (1.0 + rate).powf(183.0 / 365.0),
            2150.0,
            1e-4
        ));
        assert!(close(r.xirr_percent.unwrap(), 10.0713, 1e-4));
    }

    #[test]
    fn volatility_annualises_the_stdev_of_daily_returns() {
        // Alternating +1 % / -1 %, 20 returns: sample stdev 0.01 sqrt(20/19), times sqrt(365).
        let mut values = [0.0; 21];
        values[0] = 1000.0;
        for i in 1..21 {
            values[i] = values[i - 1] * if i % 2 == 1 { 1.01 } else { 0.99 };
        }
        let r = compute(&daily(&values, &[1000.0; 21]));
        let expected = 0.01 * (20.0_f64 / 19.0).sqrt() * 365.0_f64.sqrt() * 100.0;
        assert!(close(r.volatility_percent.unwrap(), expected, 1e-9));
    }

    #[test]
    fn an_unknown_basis_skips_the_return_and_the_xirr() {
        let r = compute(&[
            Sample {
                date: d0(),
                value: 1000.0,
                invested: Some(1000.0),
            },
            Sample {
                date: d0() + chrono::Days::new(40),
                value: 1500.0,
                invested: None,
            },
            Sample {
                date: d0() + chrono::Days::new(80),
                value: 1650.0,
                invested: Some(1000.0),
            },
        ]);
        assert!(r.twr_percent.is_none());
        assert!(r.xirr_percent.is_none());
    }

    #[test]
    fn rounding_is_big_decimal_value_of_then_half_up() {
        assert_eq!(round(Some(110.00004), 4).unwrap().to_string(), "110.0000");
        assert_eq!(round(Some(8.425), 2).unwrap().to_string(), "8.43");
        assert_eq!(round(Some(-0.0), 2).unwrap().to_string(), "0.00");
        assert!(round(Some(f64::NAN), 2).is_none());
    }

    #[test]
    fn benchmark_keys_parse_their_exact_names_only() {
        assert_eq!(BenchmarkKey::parse("SP500"), Some(BenchmarkKey::Sp500));
        assert_eq!(BenchmarkKey::parse("sp500"), None);
        assert_eq!(
            serde_json::to_string(&BenchmarkKey::MsciWorld).unwrap(),
            "\"MSCI_WORLD\""
        );
        assert_eq!(
            BenchmarkKey::tickers().into_iter().collect::<Vec<_>>(),
            vec!["C40.PA", "IWDA.AS", "SXR8.DE"]
        );
    }
}
