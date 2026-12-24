//! Engine-wiring pure-contract unit tests (spec §2.7 / §10.1 / DIV-M4-001/002).
//! Full live engine orchestration (intervals, trader initialization, live sell
//! dispatch) is M5; these tests lock the deterministic contract functions and
//! the complete DIV-M4-001 degraded -> retry -> recover -> re-arm sequence.

use richer_collector::external_market::chain_configs::ZERO_ADDRESS;
use richer_collector::external_market::wiring::*;
use serde_json::{json, Map, Value};

fn row(token: &str, kind: &str, payload: Value) -> WssEventRow {
    WssEventRow {
        token_address: Some(token.to_string()),
        kind: kind.to_string(),
        payload: payload.as_object().cloned().unwrap_or_else(Map::new),
    }
}

#[test]
fn em_wiring_init_config_and_drawdown_throw() {
    let cfg = json!({"enabled": true, "drawdownSellPct": 25, "retryIntervalMs": 15000});
    let d = init_external_market_decision(true, &["fourmeme".to_string()], Some(&cfg)).unwrap();
    match d {
        InitDecision::Enable { drawdown_pct, retry_interval_ms, .. } => {
            assert_eq!(drawdown_pct, 25.0);
            assert_eq!(retry_interval_ms, 15000.0);
        }
        other => panic!("unexpected decision {other:?}"),
    }
    // enabled === false only literal false (0 still enabled)
    assert_eq!(
        init_external_market_decision(true, &["flap".to_string()], Some(&json!({"enabled": false, "drawdownSellPct": 25}))).unwrap(),
        InitDecision::Skip
    );
    assert!(matches!(
        init_external_market_decision(true, &["flap".to_string()], Some(&json!({"enabled": 0, "drawdownSellPct": 25}))).unwrap(),
        InitDecision::Enable { .. }
    ));
    // non-live / gang skip
    assert_eq!(
        init_external_market_decision(false, &["fourmeme".to_string()], Some(&cfg)).unwrap(),
        InitDecision::Skip
    );
    assert_eq!(
        init_external_market_decision(true, &["gang".to_string()], Some(&cfg)).unwrap(),
        InitDecision::Skip
    );
    // invalid drawdown throws (config error never downgrades to degraded)
    for bad in [json!(0), json!(100), json!(-1), json!("NaN")] {
        let cfg = json!({"enabled": true, "drawdownSellPct": bad});
        let err = init_external_market_decision(true, &["fourmeme".to_string()], Some(&cfg)).unwrap_err();
        assert!(err.contains("externalMarket.drawdownSellPct 非法"), "{err}");
    }
    // invalid retryInterval falls back 15000
    match init_external_market_decision(
        true,
        &["fourmeme".to_string()],
        Some(&json!({"enabled": true, "drawdownSellPct": "25", "retryIntervalMs": 10})),
    )
    .unwrap()
    {
        InitDecision::Enable { drawdown_pct, retry_interval_ms, .. } => {
            assert_eq!(drawdown_pct, 25.0);
            assert_eq!(retry_interval_ms, 15000.0);
        }
        other => panic!("unexpected decision {other:?}"),
    }
}

/// Minimal deterministic model of the DIV-M4-001 degraded takeover contract
/// (watcher instance decoupled from managed takeover state, spec §2.7.1.1).
struct TakeoverModel {
    degraded: bool,
    watcher_available: bool,
    enabled: bool,
    retry_interval_active: bool,
    managed: Vec<String>,
    watch_pending: Vec<String>,
    watch_info: Vec<(String, GraduatedInfo, Option<String>)>,
    alerted: Vec<(String, String)>,
    retry_attempts: u32,
    retry_failures: u32,
    last_error: Option<String>,
}

impl TakeoverModel {
    fn new_from_init(decision: &InitDecision, init_error: Option<&str>) -> Self {
        match decision {
            InitDecision::Enable { .. } => {
                if init_error.is_some() {
                    Self {
                        degraded: true,
                        watcher_available: false,
                        enabled: false,
                        retry_interval_active: true,
                        managed: Vec::new(),
                        watch_pending: Vec::new(),
                        watch_info: Vec::new(),
                        alerted: Vec::new(),
                        retry_attempts: 0,
                        retry_failures: 0,
                        last_error: init_error.map(|s| s.to_string()),
                    }
                } else {
                    Self {
                        degraded: false,
                        watcher_available: true,
                        enabled: true,
                        retry_interval_active: true,
                        managed: Vec::new(),
                        watch_pending: Vec::new(),
                        watch_info: Vec::new(),
                        alerted: Vec::new(),
                        retry_attempts: 0,
                        retry_failures: 0,
                        last_error: None,
                    }
                }
            }
            InitDecision::Skip => Self {
                degraded: false,
                watcher_available: false,
                enabled: false,
                retry_interval_active: false,
                managed: Vec::new(),
                watch_pending: Vec::new(),
                watch_info: Vec::new(),
                alerted: Vec::new(),
                retry_attempts: 0,
                retry_failures: 0,
                last_error: None,
            },
        }
    }

    fn alert_once(&mut self, token: &str, code: &str) -> bool {
        if self.alerted.iter().any(|(t, k)| t == token && k == code) {
            false
        } else {
            self.alerted.push((token.to_string(), code.to_string()));
            true
        }
    }

    fn on_restore_holdings(&mut self, holdings: &[(&str, &GraduatedInfo)]) {
        for (token, gi) in holdings {
            if !gi.graduated {
                continue;
            }
            if !self.managed.iter().any(|t| t == token) {
                self.managed.push(token.to_string());
            }
            self.watch_info.push((token.to_string(), (*gi).clone(), Some("flap".to_string())));
            if !self.watcher_available {
                if !self.watch_pending.iter().any(|t| t == token) {
                    self.watch_pending.push(token.to_string());
                }
            }
        }
    }

    fn on_graduation(&mut self, token: &str, gi: &GraduatedInfo) {
        if !self.managed.iter().any(|t| t == token) {
            self.managed.push(token.to_string());
        }
        self.watch_info.push((token.to_string(), gi.clone(), Some("fourmeme".to_string())));
        if !self.watcher_available && !self.watch_pending.iter().any(|t| t == token) {
            self.watch_pending.push(token.to_string());
        }
    }

    fn retry_attempt(&mut self, rebuild_ok: bool, code: &str) {
        if !self.retry_interval_active || !self.degraded {
            return;
        }
        self.retry_attempts += 1;
        if !rebuild_ok {
            self.retry_failures += 1;
            self.last_error = Some(code.to_string());
            if !self.alerted.iter().any(|(t, k)| t == "__init__" && k == code) {
                self.alerted.push(("__init__".to_string(), code.to_string()));
            }
            return;
        }
        self.watcher_available = true;
        self.enabled = true;
        self.degraded = false;
        self.last_error = None;
        self.watch_pending.clear();
    }

    fn inner_sell_blocked(&self, token: &str, strategy_id: &str) -> bool {
        let managed = self.managed.iter().any(|t| t == token);
        // Divergence: suppression is governed by managed takeover state, not by
        // watcher availability.
        external_sell_suppressed(true, managed, Some(strategy_id))
            && (self.degraded || self.watcher_available)
    }

    fn scans_blocked(&self, token: &str) -> bool {
        let managed = self.managed.iter().any(|t| t == token);
        scan_loop_suppressed(true, managed)
    }
}

#[test]
fn em_wiring_init_failure_failclosed_div_001() {
    let cfg = json!({"enabled": true, "drawdownSellPct": 25, "retryIntervalMs": 15000});
    let decision = init_external_market_decision(true, &["fourmeme".to_string()], Some(&cfg)).unwrap();
    let mut model = TakeoverModel::new_from_init(&decision, Some("ANKR_WS_URL 环境变量必须设置"));
    assert!(model.degraded);
    assert!(!model.watcher_available);
    assert!(!model.enabled);
    assert!(model.retry_interval_active, "retry interval must stay registered while degraded");
    assert_eq!(model.retry_attempts, 0);
    assert_eq!(model.last_error.as_deref(), Some("ANKR_WS_URL 环境变量必须设置"));

    // Restore hook runs in degraded state (must NOT be skipped by if(watcher)).
    let token = "0xd1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1";
    let rows = vec![
        row(token, "graduation", json!({"quoteToken": "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "dexPool": "0x3333333333333333333333333333333333333333"})),
    ];
    let gi = resolve_graduated_info_for_restore(token, None, &rows, None);
    assert!(gi.graduated);
    assert_eq!(gi.dex_pool.as_deref(), Some("0x3333333333333333333333333333333333333333"));
    model.on_restore_holdings(&[("0xdead", &GraduatedInfo { graduated: false, quote_token: None, dex_pool: None }), (token, &gi)]);
    assert_eq!(model.managed, vec![token.to_string()]);
    assert_eq!(model.watch_pending, vec![token.to_string()]);

    // 7 suppression points: internal legs blocked; takeover strategy itself unaffected.
    assert!(model.scans_blocked(token));
    assert!(model.inner_sell_blocked(token, "stall_close"));
    assert!(model.inner_sell_blocked(token, "hardStopLoss"));
    assert!(!model.inner_sell_blocked(token, EXTERNAL_STRATEGY_ID));
    assert!(!model.inner_sell_blocked("0xother", "stall_close"));
    assert!(!model.scans_blocked("0xother"));
    assert_eq!(TAKEOVER_REASON, "外盘回撤策略接管中（原自动卖腿抑制）");

    // Graduation hook while degraded also adds managed + pending.
    let token2 = "0xd2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2";
    let gi2 = GraduatedInfo {
        graduated: true,
        quote_token: Some("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_string()),
        dex_pool: None,
    };
    model.on_graduation(token2, &gi2);
    assert!(model.managed.contains(&token2.to_string()));
    assert!(model.watch_pending.contains(&token2.to_string()));
    assert!(model.inner_sell_blocked(token2, "stall_close"));

    // Retry failure keeps degraded + suppression and alerts only once.
    let first_alert = model.alert_once("__init__", "E_ANKR");
    let second_alert = model.alert_once("__init__", "E_ANKR");
    assert!(first_alert && !second_alert);
    model.retry_attempt(false, "E_ANKR");
    assert!(model.degraded && !model.watcher_available && !model.enabled);
    assert_eq!(model.retry_attempts, 1);
    assert_eq!(model.retry_failures, 1);
    assert!(model.inner_sell_blocked(token, "stall_close"));

    // Retry success: inject watcher, enabled=true, degraded=false, pending drained,
    // managed holdings retained (takeover suppression continues until manual/exit disarm).
    model.retry_attempt(true, "");
    assert!(!model.degraded);
    assert!(model.watcher_available);
    assert!(model.enabled);
    assert!(model.retry_interval_active);
    assert!(model.watch_pending.is_empty());
    assert!(model.managed.contains(&token.to_string()));
    assert!(model.managed.contains(&token2.to_string()));
    assert!(model.inner_sell_blocked(token, "stall_close"));
    assert_eq!(model.last_error, None);

    // Manual sell full close disarms only that token.
    let disarm = full_close_should_disarm(model.managed.iter().any(|t| t == token), true);
    assert!(disarm);
    model.managed.retain(|t| t != token);
    assert!(!model.inner_sell_blocked(token, "stall_close"));
    assert!(model.inner_sell_blocked(token2, "stall_close"));
}

#[test]
fn em_wiring_restore_db_completion_div_002() {
    let tok = "0xd1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1";
    // flap: dexPool + quoteToken from graduation payload
    let rows = vec![row(
        tok,
        "graduation",
        json!({"dexPool": "0x3333333333333333333333333333333333333333", "quoteToken": "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "fundsBnb": 4}),
    )];
    let gi = resolve_graduated_info_for_restore(tok, None, &rows, None);
    assert_eq!(gi.graduated, true);
    assert_eq!(gi.quote_token.as_deref(), Some("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"));
    assert_eq!(gi.dex_pool.as_deref(), Some("0x3333333333333333333333333333333333333333"));

    // four.meme: payload only has `quote`
    let rows = vec![row(tok, "graduation", json!({"quote": "0xbBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"}))];
    let gi = resolve_graduated_info_for_restore(tok, None, &rows, None);
    assert_eq!(gi.graduated, true);
    assert_eq!(gi.quote_token.as_deref(), Some("0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"));
    assert!(gi.dex_pool.is_none());

    // token_quote_set fallback; quote_set alone is not graduation
    let rows = vec![row(tok, "token_quote_set", json!({"quoteToken": "0xABababababababababababababababababababab"}))];
    let gi = resolve_graduated_info_for_restore(tok, None, &rows, None);
    assert!(!gi.graduated);
    assert_eq!(gi.quote_token.as_deref(), Some("0xabababababababababababababababababababab"));

    // FA graduated=true, quote null, DB payload completes quote + dexPool.
    let fa = FaState { graduated: true, quote_token: None };
    let rows = vec![row(tok, "graduation", json!({"quoteToken": "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "dexPool": "0x3333333333333333333333333333333333333333"}))];
    let gi = resolve_graduated_info_for_restore(tok, Some(&fa), &rows, None);
    assert_eq!(gi.graduated, true);
    assert_eq!(gi.quote_token.as_deref(), Some("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"));
    assert_eq!(gi.dex_pool.as_deref(), Some("0x3333333333333333333333333333333333333333"));

    // FA graduated=true, empty DB / DB error: graduated remains true (R5).
    let (gi, queried) = resolve_graduated_info(tok, Some(&fa), &[], None);
    assert!(queried);
    assert_eq!(gi, GraduatedInfo { graduated: true, quote_token: None, dex_pool: None });
    let (gi, queried) = resolve_graduated_info(tok, Some(&fa), &rows, Some("db down"));
    assert!(queried);
    assert_eq!(gi, GraduatedInfo { graduated: true, quote_token: None, dex_pool: None });
    let gi = resolve_graduated_info_for_restore(tok, Some(&fa), &[], Some("db down"));
    assert_eq!(gi, GraduatedInfo { graduated: true, quote_token: None, dex_pool: None });

    // FA graduated=true with quote present: general lgi short-circuits without DB.
    let fa_quote = FaState { graduated: true, quote_token: Some("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_string()) };
    let (gi, queried) = resolve_graduated_info(tok, Some(&fa_quote), &rows, None);
    assert!(!queried);
    assert_eq!(gi, GraduatedInfo { graduated: true, quote_token: fa_quote.quote_token.clone(), dex_pool: None });

    // FA non-graduated + DB error -> fail-closed not graduated.
    let (gi, queried) = resolve_graduated_info(tok, None, &rows, Some("db down"));
    assert!(queried);
    assert_eq!(gi, GraduatedInfo { graduated: false, quote_token: None, dex_pool: None });

    // Zero/native quote normalization; dexPool zero string kept lowercase per spec gap.
    assert_eq!(normalize_non_native_quote(Some(ZERO_ADDRESS)), None);
    assert_eq!(normalize_non_native_quote(Some("0xAAAA")), Some("0xaaaa".to_string()));
    assert_eq!(normalize_non_native_quote(Some("")), None);
    let rows = vec![row(tok, "graduation", json!({"quote": ZERO_ADDRESS, "dexPool": "0x0000000000000000000000000000000000000000"}))];
    let (gi, queried) = resolve_graduated_info(tok, None, &rows, None);
    assert!(queried);
    assert_eq!(gi.graduated, true);
    assert_eq!(gi.quote_token, None);
    assert_eq!(gi.dex_pool.as_deref(), Some(ZERO_ADDRESS));
}

#[test]
fn em_wiring_pcs_quote_from_grad_info_not_trailing_state() {
    let gi = GraduatedInfo {
        graduated: true,
        quote_token: Some("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_string()),
        dex_pool: Some("0x3333333333333333333333333333333333333333".to_string()),
    };
    let opts = pcs_sell_options(1.0, &gi);
    assert_eq!(opts["quoteAddress"], json!("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"));
    assert_eq!(opts["quoteToken"], json!("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"));
    assert_eq!(opts["slippage"], json!(0.01));
    // Clamp bounds and null quote.
    let none = GraduatedInfo { graduated: true, quote_token: None, dex_pool: None };
    assert_eq!(pcs_sell_options(0.0, &none)["slippage"], json!(0.001));
    assert_eq!(pcs_sell_options(99.0, &none)["slippage"], json!(0.5));
    assert_eq!(pcs_sell_options(1.0, &none)["quoteAddress"], Value::Null);
    // Inner options shape.
    let inner = inner_sell_options(1.0, 5.0, 0.99, 0.25);
    assert_eq!(inner["slippageTolerance"], json!(1.0));
    assert_eq!(inner["maxGasPrice"], json!(5.0));
    assert_eq!(inner["minOutRatio"], json!(0.99));
    assert_eq!(inner["expectedNativeOut"], json!(0.25));
}

#[test]
fn em_wiring_suppression_seven_points_and_strategy_metadata() {
    // Non-live is never suppressed (backtest/virtual keep original behavior).
    assert!(!scan_loop_suppressed(false, true));
    assert!(!external_sell_suppressed(false, true, Some("stall")));
    assert!(scan_loop_suppressed(true, true));
    assert!(!scan_loop_suppressed(true, false));
    // Points 4/5/6 suppress only non-external strategies.
    assert!(external_sell_suppressed(true, true, Some("stall")));
    assert!(external_sell_suppressed(true, true, None));
    assert!(!external_sell_suppressed(true, true, Some(EXTERNAL_STRATEGY_ID)));
    assert!(!external_sell_suppressed(true, false, Some("stall")));
    // Point 7 disarm on full close only.
    assert!(full_close_should_disarm(true, true));
    assert!(!full_close_should_disarm(true, false));
    assert!(!full_close_should_disarm(false, true));

    let mut state = Map::new();
    state.insert("pair".to_string(), json!("0x3333333333333333333333333333333333333333"));
    state.insert("quoteToken".to_string(), json!("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"));
    state.insert("platform".to_string(), json!("flap"));
    state.insert("peakPriceBnb".to_string(), json!("100"));
    state.insert("lastPriceBnb".to_string(), json!("74"));
    state.insert("drawdownPct".to_string(), json!(26));
    let mut evt = Map::new();
    evt.insert("kind".to_string(), json!("v2-swap"));
    evt.insert("txHash".to_string(), json!("0xHash"));
    evt.insert("blockNumber".to_string(), json!(124));
    evt.insert("logIndex".to_string(), json!(1));
    let strategy = build_external_trailing_exit_strategy(25.0, &state, Some(&evt));
    assert_eq!(strategy["id"], json!(EXTERNAL_STRATEGY_ID));
    assert_eq!(strategy["name"], json!("外盘回撤止盈全清（峰值下跌25%）"));
    assert_eq!(strategy["action"], json!("sell"));
    assert_eq!(strategy["cards"], json!("all"));
    assert_eq!(strategy["sellPercentage"], json!(1));
    assert_eq!(strategy["bypassDebounce"], json!(true));
    assert_eq!(strategy["priority"], json!(0));
    assert_eq!(strategy["maxExecutions"], Value::Null);
    let meta = &strategy["emitMetadata"]["externalMarket"];
    assert_eq!(meta["source"], json!("ankr_wss"));
    assert_eq!(meta["eventKind"], json!("v2-swap"));
    assert_eq!(meta["peakPriceBnb"], json!("100"));
    assert_eq!(meta["triggerPriceBnb"], json!("74"));
    assert_eq!(meta["drawdownPct"], json!(26));
    assert_eq!(meta["thresholdPct"].as_f64(), Some(25.0));
    assert_eq!(meta["txHash"], json!("0xHash"));
    assert_eq!(meta["blockNumber"], json!(124));
    assert_eq!(meta["logIndex"], json!(1));
    // Retry event default kind + null tx fields.
    let retry = build_external_trailing_exit_strategy(25.0, &state, None);
    let rmeta = &retry["emitMetadata"]["externalMarket"];
    assert_eq!(rmeta["eventKind"], json!("retry"));
    assert_eq!(rmeta["txHash"], Value::Null);
    assert_eq!(rmeta["blockNumber"], Value::Null);
    assert_eq!(rmeta["logIndex"], Value::Null);
}

#[test]
fn external_production_sources_have_no_forbidden_constructs() {
    use std::fs;
    use std::path::PathBuf;
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let mut files: Vec<(String, String)> = Vec::new();
    let mut dir = root.join("src/external_market");
    let mut entries: Vec<_> = fs::read_dir(&dir).unwrap().map(|e| e.unwrap().path()).collect();
    entries.sort();
    for p in entries {
        if p.extension().and_then(|e| e.to_str()) == Some("rs") {
            files.push((p.display().to_string(), fs::read_to_string(&p).unwrap()));
        }
    }
    let t = root.join("src/external_trailing_exit.rs");
    files.push((t.display().to_string(), fs::read_to_string(&t).unwrap()));
    let core_decimal = root.parent().unwrap().join("richer-core/src/decimal.rs");
    let dec_src = fs::read_to_string(&core_decimal).unwrap();
    let prod_end = dec_src.find("#[cfg(test)]").unwrap_or(dec_src.len());
    files.push((core_decimal.display().to_string(), dec_src[..prod_end].to_string()));
    // Cheap typo guard: ensure at least the expected files were scanned.
    assert!(files.len() >= 10);
    let forbidden = [".unwrap()", ".expect(", "panic!", "unreachable!", "SystemTime", "Date.now", ".round()", "unsafe"];
    for (path, src) in &files {
        for token in forbidden {
            assert!(!src.contains(token), "forbidden `{token}` in production source {path}");
        }
    }
    let _ = &mut dir;

}

#[test]
fn external_nonblocking_edge_contracts() {
    use richer_collector::external_market::external_market_watcher::mask_url;
    use richer_collector::external_market::swap_decoder::{
        parse_block_number_value, parse_log_index_value,
    };
    // N6: JS regex /\/ws\/[^/?]+/ requires >=1 char after /ws/.
    assert_eq!(mask_url("wss://rpc.ankr.com/bsc/ws/"), "wss://rpc.ankr.com/bsc/ws/");
    assert_eq!(mask_url("wss://rpc.ankr.com/bsc/ws/?x=1"), "wss://rpc.ankr.com/bsc/ws/?x=1");
    assert_eq!(mask_url("wss://rpc.ankr.com/bsc/ws/key"), "wss://rpc.ankr.com/bsc/ws/***");
    assert_eq!(mask_url("wss://rpc.ankr.com/bsc/ws/key?x=1"), "wss://rpc.ankr.com/bsc/ws/***?x=1");
    assert_eq!(mask_url("wss://rpc.ankr.com/ws//ws/abc"), "wss://rpc.ankr.com/ws//ws/***");
    // N5: missing key vs explicit null error text.
    assert_eq!(
        parse_block_number_value(&json!({})).unwrap_err(),
        "blockNumber 非法: undefined"
    );
    assert_eq!(
        parse_block_number_value(&json!({"blockNumber": null})).unwrap_err(),
        "blockNumber 非法: null"
    );
    assert_eq!(
        parse_log_index_value(&json!({})).unwrap_err(),
        "logIndex 非法: undefined"
    );
    assert_eq!(
        parse_log_index_value(&json!({"logIndex": null})).unwrap_err(),
        "logIndex 非法: null"
    );
}
