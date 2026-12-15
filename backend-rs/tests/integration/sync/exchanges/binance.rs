//! Binance Simple Earn positions, staking and Earn rewards, and refusal reasons, against
//! synthetic upstream replies.

use std::collections::BTreeSet;

use wiremock::Respond;

use super::*;

const FLEXIBLE_REWARDS: &str = "/sapi/v1/simple-earn/flexible/history/rewardsRecord";
const LOCKED_REWARDS: &str = "/sapi/v1/simple-earn/locked/history/rewardsRecord";
const ETH_REWARDS: &str = "/sapi/v1/eth-staking/eth/history/rewardsHistory";

fn ms(at: &str) -> i64 {
    chrono::DateTime::parse_from_rfc3339(at)
        .expect("instant")
        .timestamp_millis()
}

/// A recorded price on one day.
async fn price_on(app: &TestApp, ticker: &str, date: &str, eur: &str) {
    picsou::db::query("INSERT INTO price_snapshot (ticker, date, price_eur, created_at) VALUES ($1, $2, $3, now())")
        .bind(ticker)
        .bind(date.parse::<NaiveDate>().unwrap())
        .bind(d(eur))
        .execute(&app.state.db)
        .await
        .unwrap();
}

fn query(request: &Request, name: &str) -> Option<String> {
    request
        .url
        .query_pairs()
        .find(|(k, _)| k == name)
        .map(|(_, v)| v.into_owned())
}

/// The signature is the HMAC of everything before it in the query.
fn assert_signed(request: &Request) {
    let query = request.url.query().unwrap_or_default();
    let (signed, signature) = query.split_once("&signature=").expect("signed query");
    assert_eq!(exchanges::binance_signature(SECRET, signed), signature);
}

/// A reward history that answers each window with the credits inside it, both ends included,
/// as Binance does.
struct History(Vec<Value>);

impl Respond for History {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        let bound = |name| query(request, name).unwrap().parse::<i64>().unwrap();
        let (start, end) = (bound("startTime"), bound("endTime"));
        let kind = query(request, "type");
        let rows: Vec<&Value> = if query(request, "current").as_deref() == Some("1") {
            self.0
                .iter()
                .filter(|row| (start..=end).contains(&row["time"].as_i64().unwrap()))
                .filter(|row| row.get("type").and_then(Value::as_str) == kind.as_deref())
                .collect()
        } else {
            Vec::new()
        };
        page(json!(rows), rows.len() as i64)
    }
}

async fn history(server: &MockServer, endpoint: &str, rows: Value) {
    let Value::Array(rows) = rows else {
        panic!("rows")
    };
    Mock::given(method("GET"))
        .and(path(endpoint))
        .and(header("X-MBX-APIKEY", KEY))
        .respond_with(History(rows))
        .mount(server)
        .await;
}

/// The four reward histories, with the flexible credits carrying their type.
async fn rewards(server: &MockServer, flexible: Value, locked: Value, eth: Value) {
    history(server, FLEXIBLE_REWARDS, flexible).await;
    history(server, LOCKED_REWARDS, locked).await;
    history(server, ETH_REWARDS, eth).await;
}

async fn reward_rows(
    app: &TestApp,
    account_id: i64,
) -> Vec<(String, String, Decimal, Decimal, NaiveDate)> {
    picsou::db::query_as(
        "SELECT external_id, ticker, quantity, amount, date FROM \"transaction\" \
         WHERE account_id = $1 AND tx_type = 'DIVIDEND' AND budget_neutral ORDER BY external_id",
    )
    .bind(account_id)
    .fetch_all(&app.state.db)
    .await
    .unwrap()
}

#[tokio::test]
async fn simple_earn_counts_beside_spot_and_its_ld_mirror_is_dropped() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/v3/account"))
        .respond_with(balances(json!([
            {"asset": "BTC", "free": "0.5", "locked": "0"},
            {"asset": "LDUSDT", "free": "100", "locked": "0"},
            {"asset": "LDO", "free": "3", "locked": "0"}
        ])))
        .mount(&server)
        .await;
    for (current, rows) in [
        ("1", json!([{"asset": "usdt", "totalAmount": "100"}])),
        ("2", json!([{"asset": "ETH", "totalAmount": "1"}])),
    ] {
        Mock::given(method("GET"))
            .and(path(FLEXIBLE_POSITIONS))
            .and(query_param("current", current))
            .and(query_param("size", "100"))
            .respond_with(page(rows, 2))
            .mount(&server)
            .await;
    }
    binance_path(
        &server,
        LOCKED_POSITIONS,
        page(
            json!([{"asset": "ETH", "amount": "2"}, {"asset": "ETH", "amount": "0.5"}]),
            2,
        ),
    )
    .await;
    let app = app_with(&server).await;
    for (ticker, eur) in [
        ("BTC", "40000"),
        ("USDT", "1"),
        ("ETH", "2000"),
        ("LDO", "2"),
    ] {
        price(&app, ticker, eur).await;
    }
    let client = app.login_admin().await;

    let response = add_binance(&client).await;

    assert_eq!(response.status, 200, "{}", response.text());
    assert_eq!(response.json()["currentBalance"].to_string(), "27106.00");
    let account_id = response.json()["id"].as_i64().unwrap();
    assert_eq!(
        holdings(&app, account_id).await,
        vec![
            ("BTC".to_owned(), d("0.5")),
            ("ETH".to_owned(), d("3.5")),
            ("LDO".to_owned(), d("3")),
            ("USDT".to_owned(), d("100")),
        ]
    );
    let member_id = admin_member(&app).await;
    let mut positions: Vec<(String, String, Decimal)> =
        exchanges::get_positions(&app.state, account_id, member_id)
            .await
            .unwrap()
            .into_iter()
            .map(|p| (p.product, p.ticker, p.quantity))
            .collect();
    positions.sort();
    assert_eq!(
        positions,
        vec![
            ("LENDING".to_owned(), "ETH".to_owned(), d("1")),
            ("LENDING".to_owned(), "USDT".to_owned(), d("100")),
            ("SPOT".to_owned(), "BTC".to_owned(), d("0.5")),
            ("SPOT".to_owned(), "LDO".to_owned(), d("3")),
            ("STAKING".to_owned(), "ETH".to_owned(), d("2.5")),
        ]
    );
    let requests = server.received_requests().await.unwrap();
    let earn: Vec<&Request> = requests
        .iter()
        .filter(|r| {
            r.url.path().starts_with("/sapi/v1/simple-earn/") && r.url.path().ends_with("/position")
        })
        .collect();
    assert_eq!(earn.len(), 3, "two flexible pages and one locked page");
    for request in earn {
        assert_eq!(
            request
                .headers
                .get("X-MBX-APIKEY")
                .unwrap()
                .to_str()
                .unwrap(),
            KEY
        );
        assert_signed(request);
    }
}

#[tokio::test]
async fn an_earn_page_without_a_row_count_fails_the_sync_and_writes_nothing() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/v3/account"))
        .respond_with(balances(json!([])))
        .mount(&server)
        .await;
    binance_path(
        &server,
        FLEXIBLE_POSITIONS,
        ResponseTemplate::new(200)
            .set_body_json(json!({"rows": [{"asset": "USDT", "totalAmount": "1"}]})),
    )
    .await;
    binance_path(&server, LOCKED_POSITIONS, page(json!([]), 0)).await;
    let app = app_with(&server).await;
    let client = app.login_admin().await;

    let response = add_binance(&client).await;

    assert_eq!(response.status, 422, "{}", response.text());
    assert_eq!(
        detail(&response),
        format!("Binance returned no row count for {FLEXIBLE_POSITIONS}.")
    );
    assert_no_exchange_writes(&app).await;
}

#[tokio::test]
async fn a_refusal_names_binances_reason_and_never_the_credentials() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/v3/account"))
        .respond_with(balances(json!([])))
        .mount(&server)
        .await;
    binance_path(
        &server,
        FLEXIBLE_POSITIONS,
        ResponseTemplate::new(400).set_body_json(
            json!({"code": -1102, "msg": format!("Mandatory parameter 'current' was not sent ({KEY}).")}),
        ),
    )
    .await;
    let app = app_with(&server).await;
    let client = app.login_admin().await;

    let response = add_binance(&client).await;

    assert_eq!(response.status, 422, "{}", response.text());
    assert_eq!(
        detail(&response),
        format!(
            "Binance answered 400 for {FLEXIBLE_POSITIONS}: Mandatory parameter 'current' was not sent \
             ([redacted]). (code -1102)"
        )
    );
    let text = response.text();
    assert!(!text.contains(KEY) && !text.contains(SECRET) && !text.contains("signature"));
}

#[tokio::test]
async fn rewards_become_one_budget_neutral_dividend_per_month_and_coin() {
    let server = MockServer::start().await;
    binance(&server, balances(json!([]))).await;
    // The clock reads 2026-01-15: 180 days back is 2025-07-19, so August is the first whole month.
    rewards(
        &server,
        json!([
            {"asset": "USDT", "rewards": "0.5", "time": ms("2025-09-10T08:00:00Z"), "type": "BONUS"},
            {"asset": "USDT", "rewards": "0.25", "time": ms("2025-09-20T08:00:00Z"), "type": "REALTIME"},
            // On the boundary between two 30-day windows: read once.
            {"asset": "USDT", "rewards": "0.25", "time": ms("2025-09-30T00:00:00Z"), "type": "BONUS"},
            // Worth 0.002 EUR: dust adds no row.
            {"asset": "EGLD", "rewards": "0.0002", "time": ms("2025-11-05T08:00:00Z"), "type": "BONUS"},
            // Its only price is 30 days older than the credit: the month is skipped.
            {"asset": "SOL", "rewards": "1", "time": ms("2025-12-01T08:00:00Z"), "type": "BONUS"}
        ]),
        json!([{"asset": "ETH", "amount": "0.001", "time": ms("2025-10-05T08:00:00Z")}]),
        json!([{"asset": "BETH", "amount": "0.002", "time": ms("2025-10-06T08:00:00Z")}]),
    )
    .await;
    let app = app_with(&server).await;
    for (ticker, date, eur) in [
        ("USDT", "2025-09-10", "0.9"),
        ("USDT", "2025-09-20", "0.9"),
        ("USDT", "2025-09-30", "1"),
        ("ETH", "2025-10-05", "2000"),
        ("EGLD", "2025-11-05", "10"),
        ("SOL", "2025-11-01", "150"),
    ] {
        price_on(&app, ticker, date, eur).await;
    }
    let client = app.login_admin().await;

    let response = add_binance(&client).await;

    assert_eq!(response.status, 200, "{}", response.text());
    let account_id = response.json()["id"].as_i64().unwrap();
    let expected = vec![
        (
            format!("binance-reward:{account_id}:2025-09:USDT"),
            "USDT".to_owned(),
            d("1"),
            d("0.93"),
            "2025-09-30".parse().unwrap(),
        ),
        (
            format!("binance-reward:{account_id}:2025-10:ETH"),
            "ETH".to_owned(),
            d("0.003"),
            d("6"),
            "2025-10-06".parse().unwrap(),
        ),
    ];
    assert_eq!(reward_rows(&app, account_id).await, expected);
    let description: String = picsou::db::query_scalar(
        "SELECT description FROM \"transaction\" WHERE ticker = 'ETH' AND account_id = $1",
    )
    .bind(account_id)
    .fetch_one(&app.state.db)
    .await
    .unwrap();
    assert_eq!(description, "Binance rewards ETH");

    // Six 30-day windows from 2025-08-01, each ending 1 ms short of the next, the last at now.
    let requests = server.received_requests().await.unwrap();
    let windows: BTreeSet<(i64, i64)> = requests
        .iter()
        .filter(|r| {
            r.url.path() == FLEXIBLE_REWARDS && query(r, "type").as_deref() == Some("BONUS")
        })
        .map(|r| {
            assert_signed(r);
            let bound = |name| query(r, name).unwrap().parse::<i64>().unwrap();
            (bound("startTime"), bound("endTime"))
        })
        .collect();
    assert_eq!(windows.len(), 6);
    assert_eq!(
        windows.first(),
        Some(&(ms("2025-08-01T00:00:00Z"), ms("2025-08-31T00:00:00Z") - 1))
    );
    assert_eq!(windows.last().unwrap().1, epoch().timestamp_millis());

    // The rewards are served as dividends of a crypto account, out of the budget.
    let received = client.get("/api/dividends/received?days=366").send().await;
    assert_eq!(received.status, 200, "{}", received.text());
    let received = received.json();
    let received = received.as_array().unwrap();
    assert_eq!(received.len(), 2);
    for row in received {
        assert_eq!(row["accountType"], "CRYPTO");
        assert_eq!(row["accountId"].as_i64(), Some(account_id));
        assert_eq!(row["countsInBudget"], false);
    }

    // A re-sync rewrites the same rows: nothing counts twice.
    let session_id: i64 = picsou::db::query_scalar("SELECT id FROM crypto_exchange_session")
        .fetch_one(&app.state.db)
        .await
        .unwrap();
    let again = client
        .post(&format!("{EXCHANGE}/{session_id}/sync"))
        .send()
        .await;
    assert_eq!(again.status, 200, "{}", again.text());
    assert_eq!(reward_rows(&app, account_id).await, expected);

    // A month that grew is rewritten; one read short keeps its stored row.
    server.reset().await;
    binance(&server, balances(json!([]))).await;
    rewards(
        &server,
        json!([{"asset": "USDT", "rewards": "0.5", "time": ms("2025-09-10T08:00:00Z"), "type": "BONUS"}]),
        json!([{"asset": "ETH", "amount": "0.004", "time": ms("2025-10-07T08:00:00Z")}]),
        json!([{"asset": "BETH", "amount": "0.002", "time": ms("2025-10-06T08:00:00Z")}]),
    )
    .await;
    let grown = client
        .post(&format!("{EXCHANGE}/{session_id}/sync"))
        .send()
        .await;
    assert_eq!(grown.status, 200, "{}", grown.text());
    let rows = reward_rows(&app, account_id).await;
    assert_eq!(rows[0], expected[0]);
    assert_eq!(
        rows[1],
        (
            format!("binance-reward:{account_id}:2025-10:ETH"),
            "ETH".to_owned(),
            d("0.006"),
            d("12"),
            "2025-10-07".parse().unwrap(),
        )
    );
}

#[tokio::test]
async fn a_failed_reward_read_never_fails_the_balance_sync() {
    let server = MockServer::start().await;
    binance(
        &server,
        balances(json!([{"asset": "BTC", "free": "1", "locked": "0"}])),
    )
    .await;
    binance_path(
        &server,
        FLEXIBLE_REWARDS,
        ResponseTemplate::new(400)
            .set_body_json(json!({"code": -6021, "msg": "Query time range too large"})),
    )
    .await;
    let app = app_with(&server).await;
    price(&app, "BTC", "40000").await;
    let client = app.login_admin().await;

    let response = add_binance(&client).await;

    assert_eq!(response.status, 200, "{}", response.text());
    assert_eq!(response.json()["currentBalance"].to_string(), "40000.00");
    let account_id = response.json()["id"].as_i64().unwrap();
    assert!(reward_rows(&app, account_id).await.is_empty());
    let session_id: i64 = picsou::db::query_scalar("SELECT id FROM crypto_exchange_session")
        .fetch_one(&app.state.db)
        .await
        .unwrap();
    assert_eq!(session_status(&app, session_id).await, "CONNECTED");
}
