//! The lines a brokerage sidecar returns for one account, turned into its holdings with the rules
//! the Bourse Direct sync applies to its own: an ISIN resolves to a ticker, two lines resolving
//! to one ticker merge, a quote needs its currency, and anything unreadable refuses the whole
//! account (`INVALID_DATA`) rather than dropping a line. Written for the CIC securities
//! portfolios; Bourse Direct and BoursoBank keep their own copies.

use std::collections::BTreeMap;
use std::sync::LazyLock;

use chrono::{DateTime, Utc};
use regex::Regex;
use rust_decimal::Decimal;
use serde::Deserialize;

use super::SyncError;
use super::template::error;
use crate::AppState;
use crate::ledger::model::{HoldingDraft, normalize_isin};
use crate::ledger::sidecar::SidecarErrorCode;
use crate::ledger::sync_values::{clean, limit, sum_complete, weighted_average};

const MAX_TICKER_LENGTH: usize = 30;

static ISIN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new("^[A-Z]{2}[A-Z0-9]{10}$").expect("regex"));
static CURRENCY: LazyLock<Regex> = LazyLock::new(|| Regex::new("^[A-Z]{3}$").expect("regex"));

/// One line as the sidecar sends it.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawPosition {
    isin: Option<String>,
    symbol: Option<String>,
    label: Option<String>,
    quantity: Option<Decimal>,
    buying_price_eur: Option<Decimal>,
    current_price: Option<Decimal>,
    quote_currency: Option<String>,
    current_value_eur: Option<Decimal>,
    pnl_eur: Option<Decimal>,
}

/// One line ready to store, keyed by its resolved ticker.
#[derive(Debug, Clone, PartialEq)]
pub struct Position {
    ticker: String,
    isin: Option<String>,
    name: String,
    quantity: Decimal,
    average_buy_in_eur: Option<Decimal>,
    current_price: Option<Decimal>,
    quote_currency: Option<String>,
    current_value_eur: Decimal,
    pnl_eur: Option<Decimal>,
}

impl Position {
    pub fn draft(&self, synced_at: DateTime<Utc>) -> HoldingDraft {
        HoldingDraft {
            ticker: self.ticker.clone(),
            isin: self.isin.clone(),
            name: Some(self.name.clone()),
            quantity: self.quantity,
            average_buy_in: self.average_buy_in_eur,
            current_price: self.current_price,
            quote_currency: self.quote_currency.clone(),
            provider_value_eur: Some(self.current_value_eur),
            provider_pnl_eur: self.pnl_eur,
            last_synced_at: Some(synced_at),
            ..HoldingDraft::default()
        }
    }
}

/// Validates and resolves the lines of one account: network (ISIN lookup) work, so call it before
/// the transaction that stores the account. `bank` names the bank in the error messages.
pub async fn prepare(
    state: &AppState,
    raw: Vec<Option<RawPosition>>,
    bank: &str,
) -> Result<Vec<Position>, SyncError> {
    let mut positions: Vec<Position> = Vec::new();
    let mut isin_by_ticker = BTreeMap::new();
    for position in raw {
        let Some((position, quantity, current_value_eur)) = position.and_then(|p| {
            let (quantity, value) = (p.quantity?, p.current_value_eur?);
            Some((p, quantity, value))
        }) else {
            return Err(invalid(bank, "an incomplete position"));
        };
        if quantity.is_zero() {
            continue;
        }
        let currency = checked(position.quote_currency.as_deref(), &CURRENCY)
            .map_err(|()| invalid(bank, "an invalid quote currency"))?;
        if position.current_price.is_some() && currency.is_none() {
            return Err(invalid(bank, "a quote without its currency"));
        }
        let isin = checked(position.isin.as_deref(), &ISIN)
            .map_err(|()| invalid(bank, "an invalid ISIN"))?;
        let ticker = resolve_ticker(state, position.symbol.as_deref(), isin.as_deref())
            .await
            .ok_or_else(|| invalid(bank, "an invalid instrument identifier"))?;
        if let Some(isin) = &isin {
            isin_by_ticker.insert(ticker.clone(), isin.clone());
        }
        let resolved = Position {
            name: limit(position.label.as_deref(), 100, &ticker),
            ticker: ticker.clone(),
            isin: normalize_isin(isin.as_deref()),
            quantity,
            average_buy_in_eur: position.buying_price_eur,
            current_price: position.current_price,
            quote_currency: currency,
            current_value_eur,
            pnl_eur: position.pnl_eur,
        };
        match positions.iter_mut().find(|p| p.ticker == ticker) {
            Some(existing) => *existing = merge(existing, resolved, bank)?,
            None => positions.push(resolved),
        }
    }
    state
        .connectors
        .seams
        .security_identities
        .record(&isin_by_ticker, state.clock.now())
        .await;
    positions.retain(|p| !p.quantity.is_zero());
    Ok(positions)
}

/// What the account cost: its cash plus each line's cost basis (unit cost times quantity, else
/// value minus latent gain). One line with neither makes the basis unknowable: the balance stands
/// in, so the account shows no gain rather than an invented one.
pub fn invested_amount(
    balance_eur: Decimal,
    cash_balance: Decimal,
    positions: &[Position],
) -> Decimal {
    let mut invested = cash_balance;
    for position in positions {
        let cost_basis = match (position.average_buy_in_eur, position.pnl_eur) {
            (Some(average), _) => average * position.quantity,
            (None, Some(pnl)) => position.current_value_eur - pnl,
            (None, None) => return balance_eur,
        };
        invested += cost_basis;
    }
    invested
}

/// The ISIN's ticker, else the bank's symbol, else the ISIN itself; None when nothing fits.
async fn resolve_ticker(
    state: &AppState,
    symbol: Option<&str>,
    isin: Option<&str>,
) -> Option<String> {
    let mut ticker = clean(symbol);
    if let Some(isin) = isin {
        let resolved = state.connectors.seams.isin.resolve(isin).await;
        if !resolved.ticker.trim().is_empty() {
            ticker = Some(resolved.ticker.trim().to_owned());
        }
    }
    let fits = |t: &String| t.encode_utf16().count() <= MAX_TICKER_LENGTH;
    ticker
        .filter(fits)
        .or_else(|| isin.map(str::to_owned).filter(fits))
}

/// The value cleaned and upper-cased; Err when present but not of the expected shape.
fn checked(raw: Option<&str>, shape: &Regex) -> Result<Option<String>, ()> {
    match clean(raw).map(|value| value.to_uppercase()) {
        Some(value) if !shape.is_match(&value) => Err(()),
        value => Ok(value),
    }
}

fn merge(left: &Position, right: Position, bank: &str) -> Result<Position, SyncError> {
    if left.quote_currency != right.quote_currency {
        return Err(invalid(bank, "conflicting quote currencies"));
    }
    let quantity = left.quantity + right.quantity;
    Ok(Position {
        ticker: left.ticker.clone(),
        isin: left.isin.clone().or(right.isin),
        name: right.name,
        quantity,
        average_buy_in_eur: weighted_average(
            left.average_buy_in_eur,
            left.quantity,
            right.average_buy_in_eur,
            right.quantity,
            quantity,
        ),
        current_price: weighted_average(
            left.current_price,
            left.quantity,
            right.current_price,
            right.quantity,
            quantity,
        ),
        quote_currency: left.quote_currency.clone(),
        current_value_eur: left.current_value_eur + right.current_value_eur,
        pnl_eur: sum_complete(left.pnl_eur, right.pnl_eur),
    })
}

fn invalid(bank: &str, what: &str) -> SyncError {
    error(
        SidecarErrorCode::InvalidData,
        format!("{bank} returned {what}"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(quantity: &str, average: Option<&str>, value: &str, pnl: Option<&str>) -> Position {
        let d = |s: &str| s.parse::<Decimal>().unwrap();
        Position {
            ticker: "T".into(),
            isin: None,
            name: "T".into(),
            quantity: d(quantity),
            average_buy_in_eur: average.map(d),
            current_price: None,
            quote_currency: None,
            current_value_eur: d(value),
            pnl_eur: pnl.map(d),
        }
    }

    #[test]
    fn the_invested_amount_is_the_cash_plus_each_cost_basis_or_the_balance_when_one_is_unknown() {
        let d = |s: &str| s.parse::<Decimal>().unwrap();
        let known = [
            line("10", Some("80"), "1000", None),
            line("2", None, "300", Some("50")),
        ];
        assert_eq!(invested_amount(d("1300"), d("0"), &known), d("1050"));
        assert_eq!(invested_amount(d("1310"), d("10"), &known), d("1060"));
        let unknown = [
            line("10", Some("80"), "1000", None),
            line("1", None, "5", None),
        ];
        assert_eq!(invested_amount(d("1005"), d("0"), &unknown), d("1005"));
    }

    #[test]
    fn a_code_is_cleaned_upper_cased_and_checked_against_its_shape() {
        assert_eq!(checked(Some(" eur "), &CURRENCY), Ok(Some("EUR".into())));
        assert_eq!(checked(Some("  "), &CURRENCY), Ok(None));
        assert_eq!(checked(None, &ISIN), Ok(None));
        assert_eq!(checked(Some("euro"), &CURRENCY), Err(()));
        assert_eq!(checked(Some("FR00"), &ISIN), Err(()));
    }
}
