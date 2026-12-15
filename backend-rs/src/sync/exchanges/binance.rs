//! BinanceAdapter: HMAC-SHA256 signed GETs over the query string. Positions are spot
//! (/api/v3/account) plus Simple Earn (flexible as LENDING, locked as STAKING); rewards are the
//! Simple Earn and ETH staking histories.

use std::collections::{BTreeMap, HashSet};
use std::time::Duration;

use async_trait::async_trait;
use chrono::{DateTime, TimeDelta, Utc};
use hmac::{Hmac, KeyInit, Mac};
use rust_decimal::Decimal;
use serde_json::Value;
use sha2::Sha256;

use super::model::{ExchangeCredentials, ExchangePosition, ExchangeReward, ExchangeType, Product};
use super::port::{
    ExchangePort, FetchError, checked_quantity_sum, describe, invalid_response, is_blank, is_json,
    parse_big_decimal, scalar_text, truncate,
};
use crate::AppState;
use crate::clock::AppClock;
use crate::native_sidecars::common::{ReadBodyError, read_capped_bytes};

const TIMEOUT: Duration = Duration::from_secs(10);
const ACCOUNT_PATH: &str = "/api/v3/account";
const FLEXIBLE_POSITIONS: &str = "/sapi/v1/simple-earn/flexible/position";
const LOCKED_POSITIONS: &str = "/sapi/v1/simple-earn/locked/position";
const FLEXIBLE_REWARDS: &str = "/sapi/v1/simple-earn/flexible/history/rewardsRecord";
const LOCKED_REWARDS: &str = "/sapi/v1/simple-earn/locked/history/rewardsRecord";
const ETH_STAKING_REWARDS: &str = "/sapi/v1/eth-staking/eth/history/rewardsHistory";
const MAX_RESPONSE_BYTES: usize = 256 * 1024;
/// Simple Earn lists and histories cap a page at 100 rows.
const PAGE_SIZE: usize = 100;
/// The flexible rewards history refuses a range over 30 days ({"code":-6021,"msg":"Query time
/// range too large"} on 89 days), whatever its docs say; 30 days suits all four histories.
const REWARD_WINDOW: TimeDelta = TimeDelta::days(30);

pub struct Binance<'a> {
    http: &'a reqwest::Client,
    base_url: &'a str,
    clock: &'a AppClock,
}

impl<'a> Binance<'a> {
    pub fn new(state: &'a AppState) -> Self {
        Self {
            http: &state.http,
            base_url: state.config.sync_url("binance"),
            clock: &state.clock,
        }
    }

    /// One signed GET: Ok(None) for an empty body.
    async fn signed_get(
        &self,
        path: &str,
        params: &str,
        credentials: &ExchangeCredentials,
    ) -> Result<Option<Value>, FetchError> {
        let secret = credentials.api_secret.as_deref().ok_or_else(|| {
            FetchError::Unexpected("HMAC-SHA256 signing failed: no API secret".into())
        })?;
        let timestamp = format!("timestamp={}", self.clock.now().timestamp_millis());
        let query = if params.is_empty() {
            timestamp
        } else {
            format!("{params}&{timestamp}")
        };
        let signature = sign(secret, &query);
        let url = format!(
            "{}{path}?{query}&signature={signature}",
            self.base_url.trim_end_matches('/')
        );
        let response = self
            .http
            .get(url)
            .header("X-MBX-APIKEY", &credentials.api_key)
            .timeout(TIMEOUT)
            .send()
            .await
            .map_err(|e| FetchError::Unexpected(describe(&e)))?;
        let status = response.status();
        let json = is_json(&response);
        let body = read_capped_bytes(response, MAX_RESPONSE_BYTES).await;
        if !status.is_success() {
            // Binance names what it refused in the body; without it a bare 400 says nothing.
            let reason = body
                .ok()
                .and_then(|body| refusal(&body, &credentials.api_key, &signature));
            return Err(match reason {
                Some(reason) => FetchError::Sync(format!(
                    "Binance answered {} for {path}: {reason}",
                    status.as_u16()
                )),
                None => FetchError::Unexpected(format!("{status} from GET {path}")),
            });
        }
        let body = body.map_err(|e| match e {
            ReadBodyError::Transport(err) => FetchError::Unexpected(describe(&err)),
            ReadBodyError::TooLarge { .. } => {
                FetchError::Unexpected(format!("unreadable body from GET {path}"))
            }
        })?;
        if is_blank(&body) {
            return Ok(None);
        }
        if !json {
            return Err(FetchError::Unexpected(format!(
                "unsupported content type from GET {path}"
            )));
        }
        serde_json::from_slice(&body)
            .map(Some)
            .map_err(|_| FetchError::Unexpected(format!("unreadable body from GET {path}")))
    }

    /// A signed GET that must answer: an empty body read as "no coins" would write a EUR 0
    /// cliff into the net-worth history.
    async fn signed_json(
        &self,
        path: &str,
        params: &str,
        credentials: &ExchangeCredentials,
    ) -> Result<Value, FetchError> {
        self.signed_get(path, params, credentials)
            .await?
            .ok_or_else(|| {
                FetchError::Sync(format!("Binance returned an empty response for {path}."))
            })
    }

    /// Every row of a paged list (current, size = 100 until total is read). A page without
    /// total fails rather than stop at the first one: a short list would be written as complete.
    async fn paged_rows(
        &self,
        path: &str,
        params: &str,
        credentials: &ExchangeCredentials,
    ) -> Result<Vec<Value>, FetchError> {
        let mut all = Vec::new();
        for page in 1.. {
            let paging = format!("current={page}&size={PAGE_SIZE}");
            let query = if params.is_empty() {
                paging
            } else {
                format!("{params}&{paging}")
            };
            let mut body = self.signed_json(path, &query, credentials).await?;
            let total = body.get("total").and_then(Value::as_i64);
            let rows = match body.get_mut("rows").map(Value::take) {
                Some(Value::Array(rows)) if !rows.is_empty() => rows,
                _ => break,
            };
            all.extend(rows);
            let Some(total) = total.filter(|t| i32::try_from(*t).is_ok()) else {
                return Err(FetchError::Sync(format!(
                    "Binance returned no row count for {path}."
                )));
            };
            if all.len() as i64 >= total {
                break;
            }
        }
        Ok(all)
    }

    /// One Simple Earn position list, summed per asset: several locked positions in one coin
    /// (different durations) are one line, as positions are unique on (account, product, ticker).
    async fn earn_positions(
        &self,
        path: &str,
        amount_field: &str,
        product: Product,
        credentials: &ExchangeCredentials,
    ) -> Result<Vec<ExchangePosition>, FetchError> {
        let mut per_asset: BTreeMap<String, Decimal> = BTreeMap::new();
        for row in self.paged_rows(path, "", credentials).await? {
            let quantity = amount(row.get(amount_field))?;
            if quantity > Decimal::ZERO {
                let total = per_asset
                    .entry(as_text(row.get("asset"), "").to_uppercase())
                    .or_insert(Decimal::ZERO);
                *total = checked_quantity_sum(ExchangeType::Binance, *total, quantity)?;
            }
        }
        Ok(per_asset
            .into_iter()
            .map(|(symbol, quantity)| ExchangePosition {
                product,
                symbol,
                quantity,
                principal: None,
                interest: None,
            })
            .collect())
    }

    async fn reward_rows(
        &self,
        path: &str,
        params: &str,
        amount_field: &str,
        credentials: &ExchangeCredentials,
    ) -> Result<Vec<ExchangeReward>, FetchError> {
        let mut rewards = Vec::new();
        for row in self.paged_rows(path, params, credentials).await? {
            let amount = amount(row.get(amount_field))?;
            if amount > Decimal::ZERO {
                let time = as_text(row.get("time"), "0")
                    .parse::<i64>()
                    .ok()
                    .and_then(DateTime::from_timestamp_millis)
                    .ok_or_else(|| {
                        invalid_response(ExchangeType::Binance, "A reward time is not a date.")
                    })?;
                rewards.push(ExchangeReward {
                    asset: reward_asset(&as_text(row.get("asset"), "")),
                    amount,
                    time,
                });
            }
        }
        Ok(rewards)
    }
}

/// The reason of a refusal ({"code":-1102,"msg":"..."}): msg and code only, never the request,
/// with the API key and the signature masked should Binance ever echo them.
fn refusal(body: &[u8], api_key: &str, signature: &str) -> Option<String> {
    let value: Value = serde_json::from_slice(body).ok()?;
    let mut msg = truncate(value.get("msg")?.as_str()?.as_bytes());
    for secret in [api_key, signature] {
        if !secret.is_empty() {
            msg = msg.replace(secret, "[redacted]");
        }
    }
    Some(match value.get("code").and_then(Value::as_i64) {
        Some(code) => format!("{msg} (code {code})"),
        None => msg,
    })
}

/// ETH staking pays in BETH or WBETH, Binance's receipts for staked ETH, counted as ETH 1:1
/// (as the history import keyed them); on a few thousandths of an ether a month, WBETH's
/// premium stays under a cent.
fn reward_asset(asset: &str) -> String {
    let upper = asset.to_uppercase();
    if upper == "BETH" || upper == "WBETH" {
        "ETH".to_owned()
    } else {
        upper
    }
}

/// HMAC-SHA256 of data under the secret, lower-case hex.
pub fn sign(secret: &str, data: &str) -> String {
    let mut mac =
        Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC takes any key length");
    mac.update(data.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

/// JsonNode.asText(default): a missing or null node reads as the default, a container as "".
fn as_text(node: Option<&Value>, default: &str) -> String {
    match node {
        None | Some(Value::Null) => default.to_owned(),
        Some(value) => scalar_text(value).ok().flatten().unwrap_or_default(),
    }
}

fn amount(node: Option<&Value>) -> Result<Decimal, FetchError> {
    let text = as_text(node, "0");
    parse_big_decimal(&text).ok_or_else(|| {
        FetchError::Unexpected("Binance returned a balance that is not a number".into())
    })
}

#[async_trait]
impl ExchangePort for Binance<'_> {
    /// Spot plus Simple Earn. All or nothing: a failed Earn call fails the sync rather than
    /// return spot alone, which would write a balance short by the whole Earn amount.
    async fn fetch_positions(
        &self,
        credentials: &ExchangeCredentials,
    ) -> Result<Vec<ExchangePosition>, FetchError> {
        let response = self.signed_json(ACCOUNT_PATH, "", credentials).await?;
        let mut holdings = Vec::new();
        if let Some(Value::Array(balances)) = response.get("balances") {
            for balance in balances {
                let asset = as_text(balance.get("asset"), "");
                let total = checked_quantity_sum(
                    ExchangeType::Binance,
                    amount(balance.get("free"))?,
                    amount(balance.get("locked"))?,
                )?;
                if total > Decimal::ZERO {
                    holdings.push(ExchangePosition::spot(asset.to_uppercase(), total));
                }
            }
        }
        let flexible = self
            .earn_positions(
                FLEXIBLE_POSITIONS,
                "totalAmount",
                Product::Lending,
                credentials,
            )
            .await?;
        // Spot may also list flexible Earn as LD<asset> (LDUSDT): drop it only when that
        // flexible position exists, since a bare "LD" prefix would also drop LDO.
        let mirrored: HashSet<String> =
            flexible.iter().map(|p| format!("LD{}", p.symbol)).collect();
        holdings.retain(|p| !mirrored.contains(&p.symbol));
        holdings.extend(flexible);
        holdings.extend(
            self.earn_positions(LOCKED_POSITIONS, "amount", Product::Staking, credentials)
                .await?,
        );
        tracing::info!(
            "Binance: fetched {} non-zero positions across spot and Simple Earn",
            holdings.len()
        );
        Ok(holdings)
    }

    async fn test_connection(&self, credentials: &ExchangeCredentials) -> Result<bool, FetchError> {
        match self.signed_get(ACCOUNT_PATH, "", credentials).await {
            Ok(_) => Ok(true),
            Err(FetchError::Sync(message) | FetchError::Unexpected(message)) => {
                tracing::warn!("Binance connection test failed: {message}");
                Ok(false)
            }
            Err(error @ FetchError::Coded { .. }) => Err(error),
        }
    }

    /// Flexible products pay two kinds (BONUS and REALTIME, each its own query), locked
    /// products and ETH staking one each; read in 30-day windows.
    async fn fetch_rewards(
        &self,
        credentials: &ExchangeCredentials,
        since: DateTime<Utc>,
    ) -> Result<Vec<ExchangeReward>, FetchError> {
        let now = self.clock.now();
        let mut rewards = Vec::new();
        let mut start = since;
        while start < now {
            // Binance ranges include both ends: stop 1 ms short of the next window, or a credit
            // stamped on the boundary (daily credits often land at 00:00Z) is read twice.
            let next = start + REWARD_WINDOW;
            let end = if next > now {
                now
            } else {
                next - TimeDelta::milliseconds(1)
            };
            let range = format!(
                "startTime={}&endTime={}",
                start.timestamp_millis(),
                end.timestamp_millis()
            );
            for kind in ["BONUS", "REALTIME"] {
                let params = format!("type={kind}&{range}");
                rewards.extend(
                    self.reward_rows(FLEXIBLE_REWARDS, &params, "rewards", credentials)
                        .await?,
                );
            }
            for path in [LOCKED_REWARDS, ETH_STAKING_REWARDS] {
                rewards.extend(
                    self.reward_rows(path, &range, "amount", credentials)
                        .await?,
                );
            }
            start = next;
        }
        tracing::info!(
            "Binance: fetched {} reward credits since {since}",
            rewards.len()
        );
        Ok(rewards)
    }
}
