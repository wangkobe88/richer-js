//! collector tax_profile 纯函数单测（零 DB 零网络）。

use richer_collector::tax_profile::{
    hex_decode, normalize_fourmeme_tax_bps, parse_flap_v8, tax_snapshot_json, LiveTokenTaxProfile,
    ZERO_ADDRESS,
};
use serde_json::json;

fn word_u64(v: u64) -> Vec<u8> {
    let mut w = vec![0u8; 32];
    w[24..].copy_from_slice(&v.to_be_bytes());
    w
}

fn word_addr(a: &str) -> Vec<u8> {
    let t = a.strip_prefix("0x").unwrap_or(a);
    let mut w = vec![0u8; 32];
    w[12..].copy_from_slice(&hex_decode(t).unwrap_or_default());
    w
}

#[test]
fn flap_v8_parse_rates_and_snapshot() {
    let mut data = Vec::new();
    data.extend(word_u64(1));
    data.extend(word_u64(1000));
    data.extend(word_u64(2000));
    data.extend(word_u64(0));
    data.extend(word_u64(6));
    for _ in 5..9 {
        data.extend(word_u64(0));
    }
    data.extend(word_addr(ZERO_ADDRESS));
    data.extend(word_u64(0));
    data.extend(word_u64(0));
    data.extend(word_u64(300));
    data.extend(word_u64(500));
    data.extend(word_addr(ZERO_ADDRESS));
    data.extend(word_u64(123456));
    data.extend(word_u64(0));
    data.extend(word_u64(0));
    let p = parse_flap_v8(&data).expect("parse");
    assert_eq!(p.buy_tax_bps, 300);
    assert_eq!(p.sell_tax_bps, 500);
    let snap = tax_snapshot_json(300, 500, true, Some(100));
    assert_eq!(snap["buyTaxBps"], 300.0);
    assert_eq!(snap["taxRoundTripBps"], 800.0);
    assert_eq!(snap["isTaxToken"], 1.0);
    assert_eq!(snap["protocolFeeBps"], 100.0);
}

#[test]
fn live_profile_factor_snapshot_and_db_row_shape() {
    let prof = LiveTokenTaxProfile {
        buy_tax_bps: 200,
        sell_tax_bps: 300,
        is_tax_token: true,
        protocol_fee_bps: Some(100),
        raw_version: Some("6".into()),
        creator_type: None,
        template: None,
        x_mode: Some(false),
        lp_fee_profile: Some(0),
        dex_id: Some(0),
        quote_token: None,
        raw: json!({"call": "getTokenV8Safe"}),
    };
    let snap = prof.factor_snapshot();
    assert_eq!(snap["buyTaxBps"], 200.0);
    assert_eq!(snap["sellTaxBps"], 300.0);
    assert_eq!(snap["taxRoundTripBps"], 500.0);
    assert_eq!(snap["isTaxToken"], 1.0);
    assert_eq!(snap["protocolFeeBps"], 100.0);
    let row = prof.db_row("0xABC", "flap", None, "2026-12-31T12:00:00.000Z");
    assert_eq!(row["token_address"], "0xabc");
    assert_eq!(row["platform"], "flap");
    assert_eq!(row["buy_tax_bps"], 200);
    assert_eq!(row["sell_tax_bps"], 300);
    assert_eq!(row["is_tax_token"], true);
    assert_eq!(row["read_status"], "ok");
    assert_eq!(row["source"], "onchain_live");
    assert_eq!(row["schema_version"], 1);
    assert_eq!(row["raw_version"], "6");
}

#[test]
fn fourmeme_units_and_template_bits() {
    assert_eq!(normalize_fourmeme_tax_bps(0, "x", None), Ok((0, 0)));
    assert_eq!(normalize_fourmeme_tax_bps(5, "300", None), Ok((300, 300)));
    assert_eq!(
        normalize_fourmeme_tax_bps(8, "3", Some("5")),
        Ok((300, 500))
    );
    assert_eq!(
        normalize_fourmeme_tax_bps(9, "10", Some("2")),
        Ok((1000, 200))
    );
    assert!(normalize_fourmeme_tax_bps(9, "101", Some("2")).is_err());
    assert!(normalize_fourmeme_tax_bps(7, "0", None).is_err());
}
