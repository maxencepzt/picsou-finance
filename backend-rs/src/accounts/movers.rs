//! The dashboard's movers: how much each held security moved between its two most recent
//! price_snapshot days. Reads stored prices and stored logos only, never a provider.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use axum::extract::{RawQuery, State};
use chrono::{Days, NaiveDate};
use rust_decimal::Decimal;
use serde::Serialize;

use super::instrument_logo;
use super::jdecimal;
use super::query::Params;
use crate::AppState;
use crate::auth::Auth;
use crate::error::AppResult;
use crate::ledger::decimal::{HALF_UP, divide, set_scale};
use crate::ledger::model::{Account, AccountType, PriceSnapshot};
use crate::ledger::{access, holdings, prices, valuation};

const MIN_LIMIT: i32 = 1;
const MAX_LIMIT: i32 = 10;
// shortcut: a fixed 10-day lookback, so a ticker no longer priced drops out instead of showing a
// month-old move; widen it if instances that sleep for weeks need movers on wake-up.
const LOOKBACK_DAYS: u64 = 10;
const HUNDRED: Decimal = Decimal::from_parts(100, 0, 0, false, 0);

/// Every key is always written: the frontend reads `date: null` as "nothing to compare".
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoversResponse {
    date: Option<NaiveDate>,
    previous_date: Option<NaiveDate>,
    gainers: Vec<Mover>,
    losers: Vec<Mover>,
}

/// One security merged across the member's accounts, its value at the member's share.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Mover {
    ticker: String,
    name: String,
    logo_url: Option<String>,
    #[serde(with = "jdecimal")]
    price_eur: Decimal,
    #[serde(with = "jdecimal")]
    previous_price_eur: Decimal,
    #[serde(with = "jdecimal")]
    change_percent: Decimal,
    #[serde(with = "jdecimal")]
    value_eur: Decimal,
    #[serde(with = "jdecimal")]
    value_change_eur: Decimal,
}

/// One instrument merged across accounts: share-weighted quantity, first ticker and name seen.
struct Position {
    ticker: String,
    quantity: Decimal,
    name: Option<String>,
    crypto: bool,
}

pub async fn get_movers(
    State(state): State<AppState>,
    auth: Auth,
    RawQuery(query): RawQuery,
) -> AppResult<axum::Json<MoversResponse>> {
    let limit = Params::parse(query.as_deref()).int("limit", 5)?;
    let today = state.clock.today();
    let mut conn = state.db.pool_handle();
    // The dashboard's perimeter (readable, not hidden), restricted to the types holding positions.
    let mut accounts = access::readable_accounts(&mut conn, auth.member_id).await?;
    accounts.retain(|a| {
        !a.hidden
            && (a.account_type.is_investment() || a.account_type == AccountType::EmployeeSavings)
    });
    let shares = access::shares_for(&mut conn, &accounts, auth.member_id).await?;
    let by_id: HashMap<i64, &Account> = accounts.iter().map(|a| (a.id, a)).collect();
    let ids: Vec<i64> = by_id.keys().copied().collect();
    let lines = if ids.is_empty() {
        Vec::new()
    } else {
        holdings::find_positive_by_accounts(&mut conn, &ids).await?
    };

    // Keyed as valuation reads a line's quote: its ISIN when it has one, else its ticker (#706).
    let mut positions: BTreeMap<String, Position> = BTreeMap::new();
    for h in &lines {
        let Some(account) = by_id.get(&h.account_id) else {
            continue;
        };
        let Some(key) = valuation::price_key(account, h) else {
            continue;
        };
        let share = shares.get(&account.id).copied().unwrap_or(Decimal::ZERO);
        let p = positions.entry(key).or_insert_with(|| Position {
            ticker: h.ticker.trim().to_uppercase(),
            quantity: Decimal::ZERO,
            name: None,
            crypto: true,
        });
        p.quantity += access::weigh(h.quantity, share);
        if p.name.is_none() {
            p.name = h.name.clone().filter(|n| !n.trim().is_empty());
        }
        // A ticker held on any non-crypto account is a share or a fund and may have a stored mark.
        p.crypto &= account.account_type == AccountType::Crypto;
    }
    positions.retain(|_, p| p.quantity > Decimal::ZERO);

    let keys: BTreeSet<String> = positions.keys().cloned().collect();
    let from = today
        .checked_sub_days(Days::new(LOOKBACK_DAYS))
        .unwrap_or(today);
    let mut snapshots: HashMap<String, Vec<PriceSnapshot>> = HashMap::new();
    for s in prices::two_latest_prices(&mut conn, &keys, from, today).await? {
        snapshots.entry(s.ticker.clone()).or_default().push(s);
    }
    // Crypto marks come from CoinGecko over the network; stored marks are shares and funds only.
    let mark_tickers: BTreeSet<String> = positions
        .values()
        .filter(|p| !p.crypto)
        .map(|p| p.ticker.clone())
        .collect();
    let marks = instrument_logo::stored_urls(&mut conn, &mark_tickers).await?;

    let (mut date, mut previous_date) = (None, None);
    let (mut gainers, mut losers) = (Vec::new(), Vec::new());
    for (key, p) in positions {
        let Some([latest, previous, ..]) = snapshots.get(&key).map(Vec::as_slice) else {
            continue;
        };
        if previous.price_eur <= Decimal::ZERO {
            continue;
        }
        date = date.max(Some(latest.date));
        previous_date = previous_date.max(Some(previous.date));
        let (price, before) = (latest.price_eur, previous.price_eur);
        let change = divide((price - before) * HUNDRED, before, 2, HALF_UP);
        let logo_url = if p.crypto {
            None
        } else {
            marks.get(&p.ticker).and_then(|m| m.light.clone())
        };
        let mover = Mover {
            name: p.name.unwrap_or_else(|| p.ticker.clone()),
            ticker: p.ticker,
            logo_url,
            price_eur: price,
            previous_price_eur: before,
            change_percent: change,
            value_eur: set_scale(p.quantity * price, 2, HALF_UP),
            value_change_eur: set_scale(p.quantity * (price - before), 2, HALF_UP),
        };
        if change > Decimal::ZERO {
            gainers.push(mover);
        } else if change < Decimal::ZERO {
            losers.push(mover);
        }
    }
    gainers.sort_by(|a, b| {
        b.change_percent
            .cmp(&a.change_percent)
            .then_with(|| a.ticker.cmp(&b.ticker))
    });
    losers.sort_by(|a, b| {
        a.change_percent
            .cmp(&b.change_percent)
            .then_with(|| a.ticker.cmp(&b.ticker))
    });
    let max = limit.clamp(MIN_LIMIT, MAX_LIMIT) as usize;
    gainers.truncate(max);
    losers.truncate(max);
    Ok(axum::Json(MoversResponse {
        date,
        previous_date,
        gainers,
        losers,
    }))
}
