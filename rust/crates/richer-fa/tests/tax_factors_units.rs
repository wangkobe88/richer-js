//! 代币税率因子（Rust-only 扩展）单测：零 DB 零网络。

use std::sync::{Arc, Mutex};

use richer_fa::tax_factors::TAX_FACTOR_KEYS;
use richer_fa::{effective_fee_rate, fee_rates_from_snapshot, snapshot_from_tax_row, FactorAggregator, FactorValue, FaConfig, SharedFaState, TokenInfo};
use serde_json::{json, Value};

fn row(buy: i64, sell: i64, ok: bool) -> Value {
    json!({
        "token_address": "0xabc",
        "read_status": if ok { "ok" } else { "failed" },
        "buy_tax_bps": buy,
        "sell_tax_bps": sell,
        "is_tax_token": buy > 0 || sell > 0,
        "protocol_fee_bps": 100,
    })
}

fn make_fa() -> FactorAggregator {
    let shared = Arc::new(Mutex::new(SharedFaState::default()));
    FactorAggregator::new_simple(
        FaConfig::from_json(&json!({"fourmemeWs": {}, "maintainClassifierTracks": false})),
        shared,
    )
}

#[test]
fn snapshot_from_row_ok_and_failed() {
    let s = snapshot_from_tax_row(&row(300, 500, true)).expect("snapshot");
    assert_eq!(s.get("buyTaxBps").and_then(|v| v.as_f64()), Some(300.0));
    assert_eq!(s.get("sellTaxBps").and_then(|v| v.as_f64()), Some(500.0));
    assert_eq!(s.get("taxRoundTripBps").and_then(|v| v.as_f64()), Some(800.0));
    assert_eq!(s.get("isTaxToken").and_then(|v| v.as_f64()), Some(1.0));
    assert_eq!(s.get("protocolFeeBps").and_then(|v| v.as_f64()), Some(100.0));

    let z = snapshot_from_tax_row(&row(0, 0, true)).expect("zero snapshot");
    assert_eq!(z.get("isTaxToken").and_then(|v| v.as_f64()), Some(0.0));
    assert_eq!(z.get("taxRoundTripBps").and_then(|v| v.as_f64()), Some(0.0));

    // failed row / null rate -> None (绝不冒充 0)
    assert!(snapshot_from_tax_row(&row(0, 0, false)).is_none());
    let mut bad = row(0, 0, true);
    bad["sell_tax_bps"] = Value::Null;
    assert!(snapshot_from_tax_row(&bad).is_none());
}

#[test]
fn factors_emitted_only_with_profile_and_follow_values() {
    let mut fa = make_fa();
    let info = TokenInfo {
        created_at_ms: Some(1_700_000_000_000.0),
        total_supply: Some(1e9),
        name: Some("T".into()),
        symbol: Some("T".into()),
        creator_address: Some("0xcreator".into()),
        create_tx_hash: None,
        platform: Some("fourmeme".into()),
        launch_price_bnb: None,
        graduation_threshold_bnb: None,
    };
    fa.register_token("0xabc", &info, 1_700_000_000_000.0);
    let now = 1_700_000_005_000.0;
    let before = fa.build_factor_map("0xabc", now).expect("build before");
    for k in TAX_FACTOR_KEYS {
        assert!(!before.contains_key(k), "absent profile must omit {k}");
    }

    assert!(fa.set_token_tax_factors(
        Some("0xabc"),
        snapshot_from_tax_row(&row(300, 500, true)).expect("snap")
    ));
    let after = fa.build_factor_map("0xabc", now).expect("build after");
    let num = |k: &str| -> f64 {
        match after.get(k) {
            Some(FactorValue::Number(n)) => *n,
            other => {
                assert!(false, "{k} not number: {:?}", other);
                0.0
            }
        }
    };
    assert_eq!(num("buyTaxBps"), 300.0);
    assert_eq!(num("sellTaxBps"), 500.0);
    assert_eq!(num("taxRoundTripBps"), 800.0);
    assert_eq!(num("isTaxToken"), 1.0);
    assert_eq!(num("protocolFeeBps"), 100.0);

    // non-tax token profile: 0/0 emitted explicitly
    assert!(fa.set_token_tax_factors(
        Some("0xabc"),
        snapshot_from_tax_row(&row(0, 0, true)).expect("snap")
    ));
    let zero = fa.build_factor_map("0xabc", now).expect("build zero");
    assert_eq!(
        match zero.get("buyTaxBps") {
            Some(FactorValue::Number(n)) => *n,
            _ => 0.0,
        },
        0.0
    );
    assert_eq!(
        match zero.get("isTaxToken") {
            Some(FactorValue::Number(n)) => *n,
            _ => 0.0,
        },
        0.0
    );
    // probe key universe unaffected (no profile on probe state)
    let probe = fa.get_factor_keys(now);
    for k in TAX_FACTOR_KEYS {
        assert!(!probe.contains(k), "probe must not include {k}");
    }
}


#[test]
fn effective_fee_rate_includes_protocol_plus_side_tax() {
    let s = snapshot_from_tax_row(&row(300, 500, true)).expect("snap");
    assert!((effective_fee_rate(&s, true).unwrap() - 0.04).abs() < 1e-12);
    assert!((effective_fee_rate(&s, false).unwrap() - 0.06).abs() < 1e-12);
    let (b, se) = fee_rates_from_snapshot(&s).unwrap();
    assert!((b - 0.04).abs() < 1e-12);
    assert!((se - 0.06).abs() < 1e-12);
    // zero-tax token still pays protocol fee 1%
    let z = snapshot_from_tax_row(&row(0, 0, true)).expect("zero");
    assert!((effective_fee_rate(&z, true).unwrap() - 0.01).abs() < 1e-12);
    // missing side tax -> None
    let mut bad = row(0, 0, true);
    bad["sell_tax_bps"] = Value::Null;
    assert!(snapshot_from_tax_row(&bad).is_none());
}
