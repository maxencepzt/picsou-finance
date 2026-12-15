//! GET /api/dashboard/movers: day-over-day moves of the held securities, from stored prices.

use picsou::testing::TestApp;
use serde_json::{Value, json};

use super::support::{PASSWORD, account, admin_member, d, exec, share};

fn dec(v: &Value) -> rust_decimal::Decimal {
    d(&v.to_string())
}

async fn holding(app: &TestApp, account: i64, ticker: &str, quantity: &str, isin: Option<&str>) {
    picsou::db::query(
        "INSERT INTO account_holding (account_id, ticker, name, quantity, isin, created_at, updated_at) \
         VALUES ($1, $2, $2 || ' name', $3, $4, now(), now())",
    )
    .bind(account)
    .bind(ticker)
    .bind(d(quantity))
    .bind(isin)
    .execute(&app.state.db)
    .await
    .expect("holding");
}

async fn price(app: &TestApp, key: &str, date: &str, eur: &str) {
    picsou::db::query("INSERT INTO price_snapshot (ticker, date, price_eur) VALUES ($1, $2, $3)")
        .bind(key)
        .bind(date.parse::<chrono::NaiveDate>().unwrap())
        .bind(d(eur))
        .execute(&app.state.db)
        .await
        .expect("price");
}

#[tokio::test]
async fn movers_merge_lines_at_the_members_share_and_split_gainers_from_losers() {
    let app = TestApp::with_admin().await;
    let me = admin_member(&app).await;
    let (_, bob) = app.create_member("bob", PASSWORD).await;
    let pea = account(&app, me, "PEA", "PEA", "0").await;
    let cto = account(&app, me, "CTO", "COMPTE_TITRES", "0").await;
    share(&app, cto, me, "50").await;
    share(&app, cto, bob, "50").await;
    let wallet = account(&app, me, "Wallet", "CRYPTO", "0").await;
    let hidden = account(&app, me, "Caché", "PEA", "0").await;
    exec(
        &app,
        &format!("UPDATE account SET hidden = true WHERE id = {hidden}"),
    )
    .await;

    holding(&app, pea, "AAPL", "10", None).await;
    holding(&app, cto, "aapl", "20", None).await;
    price(&app, "AAPL", "2026-01-13", "185.00").await;
    price(&app, "AAPL", "2026-01-14", "190.10").await;
    holding(&app, wallet, "BTC", "0.5", None).await;
    price(&app, "BTC", "2026-01-12", "63000").await;
    price(&app, "BTC", "2026-01-14", "60000").await;
    // An ISIN line is priced by its ISIN, never by its ticker (#706).
    holding(&app, pea, "MC.PA", "4", Some("FR0000121014")).await;
    price(&app, "FR0000121014", "2026-01-13", "612").await;
    price(&app, "FR0000121014", "2026-01-14", "600").await;
    price(&app, "MC.PA", "2026-01-13", "100").await;
    price(&app, "MC.PA", "2026-01-14", "200").await;
    // One snapshot only, a hidden account, a move older than the lookback: none of them listed.
    holding(&app, pea, "ONE", "1", None).await;
    price(&app, "ONE", "2026-01-14", "10").await;
    holding(&app, hidden, "HID", "1", None).await;
    price(&app, "HID", "2026-01-13", "10").await;
    price(&app, "HID", "2026-01-14", "20").await;
    holding(&app, pea, "OLD", "1", None).await;
    price(&app, "OLD", "2025-12-01", "10").await;
    price(&app, "OLD", "2026-01-04", "20").await;
    for ticker in ["AAPL", "BTC"] {
        picsou::db::query(
            "INSERT INTO instrument_logo (ticker, status, image, content_type, fetched_at, attempted_at) \
             VALUES ($1, 'STORED', $2, 'image/png', $3, $3)",
        )
        .bind(ticker)
        .bind(vec![1u8, 2, 3])
        .bind(picsou::testing::epoch())
        .execute(&app.state.db)
        .await
        .expect("logo");
    }

    let body = app
        .login_admin()
        .await
        .get("/api/dashboard/movers")
        .send()
        .await
        .json();
    assert_eq!(body["date"], "2026-01-14");
    assert_eq!(body["previousDate"], "2026-01-13");
    let gainers = body["gainers"].as_array().unwrap();
    assert_eq!(gainers.len(), 1, "{body}");
    let apple = &gainers[0];
    assert_eq!(apple["ticker"], "AAPL");
    assert_eq!(apple["name"], "AAPL name");
    assert_eq!(
        apple["logoUrl"],
        json!(format!(
            "/api/instrument-logos/AAPL?v={}",
            picsou::testing::epoch().timestamp()
        ))
    );
    assert_eq!(dec(&apple["priceEur"]), d("190.10"));
    assert_eq!(dec(&apple["previousPriceEur"]), d("185"));
    assert_eq!(dec(&apple["changePercent"]), d("2.76"));
    assert_eq!(dec(&apple["valueEur"]), d("3802.00"), "10 + 20 x 50%");
    assert_eq!(dec(&apple["valueChangeEur"]), d("102.00"));

    let losers = body["losers"].as_array().unwrap();
    let tickers: Vec<&str> = losers
        .iter()
        .map(|m| m["ticker"].as_str().unwrap())
        .collect();
    assert_eq!(tickers, ["BTC", "MC.PA"]);
    assert_eq!(dec(&losers[0]["changePercent"]), d("-4.76"));
    assert_eq!(dec(&losers[0]["valueEur"]), d("30000.00"));
    assert_eq!(dec(&losers[0]["valueChangeEur"]), d("-1500.00"));
    assert_eq!(
        losers[0]["logoUrl"],
        Value::Null,
        "crypto marks are never stored ones"
    );
    assert_eq!(dec(&losers[1]["changePercent"]), d("-1.96"));
    assert_eq!(dec(&losers[1]["valueEur"]), d("2400.00"));
    assert_eq!(dec(&losers[1]["valueChangeEur"]), d("-48.00"));
    assert_eq!(losers[1]["logoUrl"], Value::Null);
}

#[tokio::test]
async fn movers_clamp_the_limit_and_write_null_dates_when_nothing_compares() {
    let app = TestApp::with_admin().await;
    let me = admin_member(&app).await;
    let admin = app.login_admin().await;
    let empty = admin.get("/api/dashboard/movers").send().await.json();
    assert_eq!(
        empty,
        json!({"date": null, "previousDate": null, "gainers": [], "losers": []})
    );

    let pea = account(&app, me, "PEA", "PEA", "0").await;
    for i in 1..=12 {
        let ticker = format!("T{i:02}");
        holding(&app, pea, &ticker, "1", None).await;
        price(&app, &ticker, "2026-01-13", "100").await;
        price(&app, &ticker, "2026-01-14", &(100 + i).to_string()).await;
    }
    let many = admin
        .get("/api/dashboard/movers?limit=50")
        .send()
        .await
        .json();
    let gainers = many["gainers"].as_array().unwrap();
    assert_eq!(gainers.len(), 10);
    assert_eq!(gainers[0]["ticker"], "T12");
    assert_eq!(gainers[9]["ticker"], "T03");
    let one = admin
        .get("/api/dashboard/movers?limit=0")
        .send()
        .await
        .json();
    assert_eq!(one["gainers"].as_array().unwrap().len(), 1);
    assert_eq!(one["gainers"][0]["ticker"], "T12");
    assert_eq!(one["losers"], json!([]));
    let bad = admin.get("/api/dashboard/movers?limit=x").send().await;
    assert_eq!(bad.status, 400);
}
