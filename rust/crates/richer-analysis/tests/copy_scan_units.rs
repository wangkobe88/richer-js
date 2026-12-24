//! Unit tests for `richer_analysis::copy_scan` (M3-T13 scan-copy pure functions).
//! Zero DB/network/clock.

use richer_analysis::copy_scan::{
    dump_pairs_payload, fly_buyers_from_meta, format_load_cache_line, normalize_tick_row,
    parse_pairs_cache, pass1, pass2, to_locale_string, PairStat, ScanRow, ANCHORS, FLY_TOKEN,
};
use richer_analysis::jsutil::prop;
use richer_strategy::JsVal;

fn row(v: JsVal) -> JsVal {
    v
}

fn tick_json(sender: Option<&str>, trader: Option<&str>, token: &str, bnb: &str, trade: &str, blk: JsVal, time: &str) -> JsVal {
    JsVal::object_pairs([
        ("token_address", JsVal::str(token)),
        ("trade_type", JsVal::str(trade)),
        ("sender_address", sender.map(JsVal::str).unwrap_or(JsVal::Null)),
        ("trader_address", trader.map(JsVal::str).unwrap_or(JsVal::Null)),
        ("bnb_amount", JsVal::str(bnb)),
        ("block_number", blk),
        ("block_time", JsVal::str(time)),
    ])
}

#[test]
fn normalize_tick_row_filters_dust_time_and_wallet_fallback() {
    let token = "0xAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAa";
    let since = 1766016000000.0;
    let time_ok = "2025-12-20T12:00:00.000Z";
    let old = "2025-01-01T00:00:00.000Z";
    // dust boundary
    let dust = tick_json(Some("0xSENDER"), None, token, "0.000999", "buy", JsVal::Number(10.0), time_ok);
    assert!(normalize_tick_row(&dust, true, since).unwrap().is_none());
    let exact = tick_json(Some("0xSENDER"), None, token, "0.001", "buy", JsVal::Number(10.0), time_ok);
    let sr = normalize_tick_row(&exact, true, since).unwrap().unwrap();
    assert_eq!(sr.w, "0xsender");
    assert_eq!(sr.t, "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    assert!(sr.buy);
    assert_eq!(sr.bnb, 0.001);
    assert_eq!(sr.blk, JsVal::Number(10.0));
    // trade_type strict lowercase
    let upper = tick_json(Some("0xA"), None, token, "1", "BUY", JsVal::Number(1.0), time_ok);
    assert!(!normalize_tick_row(&upper, true, since).unwrap().unwrap().buy);
    // sender null → trader fallback; both falsy → filtered
    let fallback = tick_json(None, Some("0xTRADER"), token, "1", "sell", JsVal::Number(2.0), time_ok);
    let sr2 = normalize_tick_row(&fallback, true, since).unwrap().unwrap();
    assert_eq!(sr2.w, "0xtrader");
    assert!(!sr2.buy);
    let none = tick_json(Some(""), Some(""), token, "1", "buy", JsVal::Number(3.0), time_ok);
    assert!(normalize_tick_row(&none, true, since).unwrap().is_none());
    // time window only applied when !withTimeFilter
    let old_row = tick_json(Some("0xA"), None, token, "1", "buy", JsVal::Number(4.0), old);
    assert!(normalize_tick_row(&old_row, true, since).unwrap().is_some());
    assert!(normalize_tick_row(&old_row, false, since).unwrap().is_none());
    // invalid token_address → TypeError-like error (never panic)
    let bad = row(JsVal::object_pairs([
        ("token_address", JsVal::Null),
        ("trade_type", JsVal::str("buy")),
        ("sender_address", JsVal::str("0xA")),
        ("bnb_amount", JsVal::Number(1.0)),
        ("block_number", JsVal::Number(1.0)),
        ("block_time", JsVal::str(time_ok)),
    ]));
    let err = normalize_tick_row(&bad, true, since).unwrap_err();
    assert!(err.contains("toLowerCase"), "{err}");
}

fn mk_rows() -> Vec<ScanRow> {
    let a = "0xaa";
    let b = "0xbb";
    let c = "0xcc";
    vec![
        ScanRow::new(a, "t1", true, 1.0, 10.0),
        ScanRow::new(a, "t1", true, 5.0, 10.0), // tie blk keeps first bnb
        ScanRow::new(a, "t1", true, 2.0, 5.0),  // earlier blk replaces
        ScanRow::new(b, "t1", true, 2.0, 6.0),
        ScanRow::new(a, "t1", false, 1.0, 20.0),
        ScanRow::new(a, "t1", false, 1.0, 30.0), // max sell
        ScanRow::new(b, "t1", false, 1.0, 25.0),
        ScanRow::new(b, "t1", false, 1.0, 33.0),
        ScanRow::new(c, "t1", true, 3.0, 7.0), // inactive (1 token)
        ScanRow::new(a, "t2", true, 1.0, 100.0),
        ScanRow::new(b, "t2", true, 1.0, 200.0),
    ]
}

#[test]
fn pass1_pass2_first_buy_min_tie_and_last_sell_max() {
    let rows = mk_rows();
    let p1 = pass1(&rows, 2.0);
    assert_eq!(p1.wallet_count, 3);
    assert_eq!(p1.active, vec!["0xaa".to_string(), "0xbb".to_string()]);
    let p2 = pass2(&rows, &p1.active, 5.0, 8.0);
    assert_eq!(p2.token_index_count, 2);
    assert_eq!(p2.pair_eval, 1.0);
    assert_eq!(p2.pairs.len(), 1);
    let (k, st) = &p2.pairs[0];
    assert_eq!(k, "0xaa|0xbb");
    assert_eq!(st.co, 1.0);
    // a blk=5 bnb=2 (replaced); b blk=6 bnb=2 → even; a<b → laterB
    assert_eq!(st.even, 1.0);
    assert_eq!(st.later_a, 0.0);
    assert_eq!(st.later_b, 1.0);
    // last sells 30 vs 33 diff 3 <= 8
    assert_eq!(st.sell_sync, 1.0);
}

#[test]
fn dump_payload_meta_order_fly_buyers_and_wallet_stats() {
    let meta = JsVal::object_pairs([
        ("days", JsVal::Number(14.0)),
        ("minTokens", JsVal::Number(2.0)),
        ("blockWin", JsVal::Number(5.0)),
        ("sellWin", JsVal::Number(8.0)),
    ]);
    let rows = vec![
        ScanRow::new("0xb", FLY_TOKEN, true, 1.0, 1.0),
        ScanRow::new("0xa", FLY_TOKEN, true, 1.0, 2.0),
        ScanRow::new("0xb", FLY_TOKEN, true, 1.0, 3.0),
        ScanRow::new("0xb", "t2", true, 1.0, 4.0),
        ScanRow::new("0xc", "t3", true, 1.0, 5.0),
    ];
    let pairs = vec![(
        "0xa|0xb".to_string(),
        PairStat { co: 2.0, sell_sync: 1.0, even: 2.0, later_a: 0.0, later_b: 1.0 },
    )];
    let d = dump_pairs_payload(&meta, &pairs, &rows, 2.0);
    assert_eq!(d.fly_buyers, vec!["0xb".to_string(), "0xa".to_string()]);
    assert_eq!(d.wallet_count, 1); // only 0xb has >= 2 distinct tokens
    let text = d.payload.js_json_stringify();
    assert_eq!(
        text,
        r#"{"meta":{"days":14,"minTokens":2,"blockWin":5,"sellWin":8,"flyBuyers":["0xb","0xa"],"walletCount":1,"pairCount":1,"wallets":{"0xb":{"tokens":2,"buys":3,"sells":0}}},"pairs":[{"k":"0xa|0xb","co":2,"sellSync":1,"even":2,"laterA":0,"laterB":1}]}"#
    );
}

#[test]
fn parse_cache_dedupes_order_and_formats_load_line() {
    let parsed = JsVal::object_pairs([
        (
            "meta",
            JsVal::object_pairs([
                ("days", JsVal::Number(14.0)),
                ("flyBuyers", JsVal::array(vec![JsVal::str("0xa"), JsVal::str("0xb")])),
            ]),
        ),
        (
            "pairs",
            JsVal::array(vec![
                JsVal::object_pairs([
                    ("k", JsVal::str("a|b")),
                    ("co", JsVal::Number(1.0)),
                    ("sellSync", JsVal::Number(0.0)),
                ]),
                JsVal::object_pairs([
                    ("k", JsVal::str("a|b")),
                    ("co", JsVal::Number(3.0)),
                    ("sellSync", JsVal::Number(2.0)),
                ]),
                JsVal::object_pairs([("k", JsVal::str("a|c")), ("co", JsVal::Number(2.0))]),
            ]),
        ),
    ]);
    let loaded = parse_pairs_cache(&parsed).unwrap();
    // Map.set existing key keeps position, updates value
    assert_eq!(loaded.pairs.len(), 2);
    assert_eq!(loaded.pairs[0].0, "a|b");
    assert_eq!(prop(&loaded.pairs[0].1, "co").js_to_string(), "3");
    assert!(matches!(prop(&loaded.pairs[0].1, "k"), JsVal::Undefined));
    assert_eq!(loaded.pairs[1].0, "a|c");
    let line = format_load_cache_line(&parsed, 2).unwrap();
    assert_eq!(
        line,
        r#"[缓存] 读回 pair 统计 2 对（meta={"days":14,"flyBuyers":"2 个 FLY 买家"}）"#
    );
    // missing flyBuyers → undefined length string; missing meta → TypeError
    let old = JsVal::object_pairs([
        ("meta", JsVal::object_pairs([("days", JsVal::Number(14.0))])),
        ("pairs", JsVal::array(vec![])),
    ]);
    assert_eq!(
        format_load_cache_line(&old, 0).unwrap(),
        r#"[缓存] 读回 pair 统计 0 对（meta={"days":14,"flyBuyers":"undefined 个 FLY 买家"}）"#
    );
    assert!(format_load_cache_line(&JsVal::object_from(vec![]), 0)
        .unwrap_err()
        .contains("flyBuyers"));
    assert!(fly_buyers_from_meta(&old).unwrap().is_empty());
}

#[test]
fn locale_string_and_anchor_list() {
    assert_eq!(to_locale_string(827188.0), "827,188");
    assert_eq!(to_locale_string(0.0), "0");
    assert_eq!(to_locale_string(12.5), "12.5");
    assert_eq!(ANCHORS.len(), 3);
    assert_eq!(ANCHORS[0], "0xbf004bff64725914ee36d03b87d6965b0ced4903");
}
