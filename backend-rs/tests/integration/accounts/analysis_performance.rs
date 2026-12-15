//! The investment performance, benchmark and fees endpoints, and the projection's Monte-Carlo
//! risk fan (`docs/features/investment-performance.md`, `goal-recurring-investment.md`).

use picsou::testing::TestApp;
use serde_json::{Value, json};

use super::analysis_support::{
    Acct, account, d, dec, get_json, holding, num, price, share, signed_in, simple, sql,
};

#[tokio::test]
async fn performance_reads_the_non_hidden_investment_accounts_and_sends_its_nulls() {
    let app = TestApp::with_admin().await;
    let (alice, client) = signed_in(&app, "alice").await;
    let pea = simple(&app, alice, "PEA", "1100").await;
    let checking = simple(&app, alice, "CHECKING", "5000").await;
    let hidden = account(
        &app,
        Acct {
            hidden: true,
            ..Acct::new(alice, "COMPTE_TITRES", "9000")
        },
    )
    .await;
    sql(
        &app,
        &format!(
            "INSERT INTO balance_snapshot (account_id, date, balance, invested_amount, source) VALUES \
             ({pea}, '2026-01-13', 1000, 1000, 'DERIVED'), ({pea}, '2026-01-14', 1100, 1000, 'DERIVED'), \
             ({checking}, '2026-01-13', 5000, 5000, 'DERIVED'), ({hidden}, '2026-01-13', 9000, 9000, 'DERIVED')"
        ),
    )
    .await;

    let body = get_json(&client, "/api/analysis/performance?months=12").await;
    assert_eq!(body["from"], "2026-01-13");
    assert_eq!(body["to"], "2026-01-15");
    let points = body["points"].as_array().unwrap();
    assert_eq!(num(&points[0]["valueEur"]), "1000.00");
    assert_eq!(num(&points[0]["index"]), "100.0");
    assert_eq!(num(&points[1]["valueEur"]), "1100.00");
    assert_eq!(num(&points[1]["index"]), "110.0");
    // Two days: no annualisation, no volatility, no XIRR, and the keys are still sent.
    for key in ["annualizedPercent", "volatilityPercent", "xirrPercent"] {
        assert_eq!(body[key], Value::Null, "{key}: {body}");
    }
    assert!(body.get("maxDrawdownFrom").is_some(), "{body}");

    for bad in ["7", "abc"] {
        let r = client
            .get(&format!("/api/analysis/performance?months={bad}"))
            .send()
            .await;
        assert_eq!(r.status, 400, "{bad}");
    }
}

#[tokio::test]
async fn performance_without_investment_accounts_is_zeros_and_nulls() {
    let app = TestApp::with_admin().await;
    let (bob, client) = signed_in(&app, "bob").await;
    simple(&app, bob, "CHECKING", "100").await;
    let body = get_json(&client, "/api/analysis/performance?months=6").await;
    assert_eq!(
        body,
        json!({
            "from": "2025-07-15", "to": "2026-01-15", "valueEur": 0, "investedEur": 0,
            "twrPercent": null, "annualizedPercent": null, "xirrPercent": null,
            "volatilityPercent": null, "maxDrawdownPercent": null,
            "maxDrawdownFrom": null, "maxDrawdownTo": null, "points": []
        })
    );
}

#[tokio::test]
async fn the_benchmark_serves_the_cached_window_and_rejects_unknown_keys() {
    let app = TestApp::with_admin().await;
    let (_, client) = signed_in(&app, "alice").await;
    sql(
        &app,
        "INSERT INTO price_snapshot (ticker, date, price_eur) VALUES \
         ('IWDA.AS', '2026-01-14', 101.5), ('IWDA.AS', '2025-06-02', 98.12), ('IWDA.AS', '2024-12-31', 90)",
    )
    .await;

    let body = get_json(&client, "/api/analysis/benchmark").await;
    assert_eq!(body["key"], "MSCI_WORLD");
    assert_eq!(body["ticker"], "IWDA.AS");
    assert_eq!(body["label"], "MSCI World");
    let dates: Vec<&str> = body["points"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["date"].as_str().unwrap())
        .collect();
    assert_eq!(dates, ["2025-06-02", "2026-01-14"]);
    assert_eq!(dec(&body["points"][0]["priceEur"]), d("98.12"));

    let all = get_json(&client, "/api/analysis/benchmark?key=MSCI_WORLD&months=0").await;
    assert_eq!(all["points"].as_array().unwrap().len(), 3);

    let cac = get_json(&client, "/api/analysis/benchmark?key=CAC40&months=3").await;
    assert_eq!(cac["ticker"], "C40.PA");
    assert_eq!(cac["points"], json!([]));

    for bad in ["key=FOO", "key=sp500", "months=7"] {
        let r = client
            .get(&format!("/api/analysis/benchmark?{bad}"))
            .send()
            .await;
        assert_eq!(r.status, 400, "{bad}");
    }
}

#[tokio::test]
async fn fees_merge_tickers_at_the_members_share_and_weigh_the_ter() {
    let app = TestApp::with_admin().await;
    let (alice, client) = signed_in(&app, "alice").await;
    let (bob, _) = signed_in(&app, "bob").await;
    let pea = simple(&app, alice, "PEA", "0").await;
    let cto = simple(&app, bob, "COMPTE_TITRES", "0").await;
    share(&app, cto, alice, "50").await;
    share(&app, cto, bob, "50").await;
    let wallet = simple(&app, alice, "CRYPTO", "0").await;
    let checking = simple(&app, alice, "CHECKING", "0").await;
    holding(&app, pea, "IWDA.AS", "100", None).await;
    holding(&app, cto, "IWDA.AS", "40", None).await;
    holding(&app, cto, "AAPL", "30", None).await;
    holding(&app, wallet, "BTC", "1", None).await;
    for (ticker, eur) in [("IWDA.AS", "100"), ("AAPL", "100"), ("BTC", "1000")] {
        price(&app, ticker, eur).await;
    }
    sql(
        &app,
        &format!(
            "INSERT INTO security_profile (id, ticker, asset_type, status, ter_percent) VALUES \
             (1, 'IWDA.AS', 'ETF', 'OK', 0.20), (2, 'AAPL', 'STOCK', 'OK', NULL), (3, 'BTC', 'ETF', 'OK', 1.00); \
             INSERT INTO transaction (account_id, date, description, amount, tx_type, fees) VALUES \
             ({pea}, '2026-01-12', 't', -500, 'BUY', 2.50), ({cto}, '2026-01-12', 't', -10, 'FEE', NULL), \
             ({pea}, '2026-01-12', 't', -500, 'BUY', NULL), ({checking}, '2026-01-12', 't', -99, 'FEE', NULL), \
             ({pea}, '2024-03-01', 't', -1, 'FEE', NULL)"
        ),
    )
    .await;

    let body = get_json(&client, "/api/analysis/fees?months=12").await;
    // IWDA: 10000 + 50 % of 4000; AAPL: 50 % of 3000; BTC whole, a coin never has a TER.
    let lines: Vec<(&str, String, Value)> = body["lines"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| {
            (
                l["ticker"].as_str().unwrap(),
                num(&l["valueEur"]),
                l["terPercent"].clone(),
            )
        })
        .collect();
    assert_eq!(lines[0].0, "IWDA.AS");
    assert_eq!(lines[0].1, "12000.00");
    assert_eq!(dec(&lines[0].2), d("0.20"));
    assert_eq!(
        (lines[1].0, lines[1].1.as_str(), &lines[1].2),
        ("AAPL", "1500.00", &Value::Null)
    );
    assert_eq!(
        (lines[2].0, lines[2].1.as_str(), &lines[2].2),
        ("BTC", "1000.00", &Value::Null)
    );
    assert_eq!(num(&body["coveredValueEur"]), "12000.00");
    assert_eq!(num(&body["totalValueEur"]), "14500.00");
    assert_eq!(num(&body["weightedTerPercent"]), "0.200");
    assert_eq!(num(&body["annualCostEur"]), "24.00");
    // 2.50 on a buy plus half of a 10 EUR custody fee; the fee-less buy, the current account and
    // the fee older than the window do not count.
    assert_eq!(num(&body["brokerFeesEur"]), "7.50");
    assert_eq!(body["brokerFeesCount"], 2);
    assert_eq!(body["from"], "2025-01-15");

    // All history starts at the earliest transaction found.
    let all = get_json(&client, "/api/analysis/fees?months=0").await;
    assert_eq!(all["from"], "2024-03-01");
    assert_eq!(all["brokerFeesCount"], 3);
}

#[tokio::test]
async fn fees_without_any_ter_are_null_not_zero() {
    let app = TestApp::with_admin().await;
    let (alice, client) = signed_in(&app, "alice").await;
    let pea = simple(&app, alice, "PEA", "0").await;
    holding(&app, pea, "AAPL", "30", None).await;
    price(&app, "AAPL", "100").await;
    let body = get_json(&client, "/api/analysis/fees?months=3").await;
    assert_eq!(body["weightedTerPercent"], Value::Null);
    assert_eq!(body["annualCostEur"], Value::Null);
    assert_eq!(num(&body["coveredValueEur"]), "0.00");
    assert_eq!(num(&body["totalValueEur"]), "3000.00");
    assert_eq!(num(&body["brokerFeesEur"]), "0.00");
    assert_eq!(body["brokerFeesCount"], 0);
}

async fn plan(app: &TestApp, member: i64, account: i64, id: i64, monthly: &str, rate: &str) {
    sql(
        app,
        &format!(
            "INSERT INTO goal (id, member_id, name, type, monthly_amount, expected_return) VALUES \
             ({id}, {member}, 'DCA', 'RECURRING_INVESTMENT', {monthly}, {rate}); \
             INSERT INTO goal_account (goal_id, account_id) VALUES ({id}, {account})"
        ),
    )
    .await;
}

#[tokio::test]
async fn the_risk_outlook_starts_from_the_projection_base_and_orders_its_percentiles() {
    let app = TestApp::with_admin().await;
    let (alice, client) = signed_in(&app, "alice").await;
    let pea = simple(&app, alice, "PEA", "50000").await;
    simple(&app, alice, "LIVRET_A", "6000").await;
    simple(&app, alice, "REAL_ESTATE", "300000").await;
    plan(&app, alice, pea, 1, "500", "7.5").await;

    let outlook = get_json(&client, "/api/analysis/projection/risk?years=15").await;
    let projection = get_json(&client, "/api/analysis/projection?years=15").await;
    assert_eq!(outlook["baseValueEur"], projection["baseValueEur"]);
    assert_eq!(num(&outlook["baseValueEur"]), "56000.00");
    assert_eq!(outlook["years"], 15);
    assert_eq!(outlook["paths"], 4000);
    let points = outlook["points"].as_array().unwrap();
    assert_eq!(points.len(), 16);
    assert_eq!(points[0]["date"], "2026-01-31");
    assert_eq!(points[15]["date"], "2041-01-31");
    assert_eq!(num(&points[0]["p50Eur"]), "56000.00");
    let last = &points[15];
    assert_eq!(num(&last["contributedEur"]), "146000.00");
    let bands: Vec<_> = ["p10Eur", "p25Eur", "p50Eur", "p75Eur", "p90Eur"]
        .iter()
        .map(|k| dec(&last[*k]))
        .collect();
    assert!(bands.windows(2).all(|w| w[0] < w[1]), "{bands:?}");
    assert!(dec(&outlook["summary"]["p5Eur"]) < bands[0]);
    assert_eq!(num(&outlook["summary"]["drawdownThresholdPercent"]), "20.0");
    assert_eq!(
        outlook["assumptions"],
        json!([
            {"tier": "SAFETY_NET", "expectedPercent": 2.0, "volatilityPercent": 0.0},
            {"tier": "EQUITY", "expectedPercent": 7.5, "volatilityPercent": 16.0},
            {"tier": "CRYPTO", "expectedPercent": 7.5, "volatilityPercent": 60.0}
        ])
    );
    // A fixed seed: the same portfolio gives the same odds on every load.
    assert_eq!(
        get_json(&client, "/api/analysis/projection/risk?years=15").await,
        outlook
    );
    // Clamped to 1..40 years like the projection; junk is a 400.
    let short = get_json(&client, "/api/analysis/projection/risk?years=0").await;
    assert_eq!(short["years"], 1);
    let long = get_json(&client, "/api/analysis/projection/risk?years=99").await;
    assert_eq!(long["years"], 40);
    assert_eq!(
        client
            .get("/api/analysis/projection/risk?years=abc")
            .send()
            .await
            .status,
        400
    );
}

#[tokio::test]
async fn the_risk_outlook_floors_a_negative_risky_rate_like_the_reference_curve() {
    let app = TestApp::with_admin().await;
    let (alice, client) = signed_in(&app, "alice").await;
    let (bob, bob_client) = signed_in(&app, "bob").await;
    let alice_pea = simple(&app, alice, "PEA", "0").await;
    let bob_pea = simple(&app, bob, "PEA", "0").await;
    plan(&app, alice, alice_pea, 1, "1000", "-20").await;
    plan(&app, bob, bob_pea, 2, "1000", "0").await;
    let negative = get_json(&client, "/api/analysis/projection/risk?years=5").await;
    let zero = get_json(&bob_client, "/api/analysis/projection/risk?years=5").await;
    assert_eq!(negative["points"], zero["points"]);
}
