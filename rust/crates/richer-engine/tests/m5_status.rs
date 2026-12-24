//! M5 status/metadata/notification payload semantics (§5.6, §5.7, §8.5).

use std::cell::Cell;
use std::collections::HashMap;

use richer_engine::r#abstract::status::*;
use richer_engine::traits::Clock;
use serde_json::{json, Value};

struct SeqClock {
    values: Vec<f64>,
    idx: Cell<usize>,
}

impl SeqClock {
    fn new(values: &[f64]) -> Self {
        Self {
            values: values.to_vec(),
            idx: Cell::new(0),
        }
    }
}

impl Clock for SeqClock {
    fn now_ms(&self) -> f64 {
        let i = self.idx.get();
        let v = self.values.get(i).copied().unwrap_or(*self.values.last().unwrap_or(&0.0));
        self.idx.set(i + 1);
        v
    }
}

#[test]
fn parse_signal_indices_semantics() {
    assert_eq!(parse_signal_indices(None), default_signal_indices());
    assert_eq!(parse_signal_indices(Some(&json!(""))), default_signal_indices());
    assert_eq!(parse_signal_indices(Some(&json!(123))), default_signal_indices());
    let set = parse_signal_indices(Some(&json!("2/5/10")));
    assert_eq!(set.len(), 3);
    assert!(set.contains(&2) && set.contains(&5) && set.contains(&10));
    // parseInt prefix + non-positive filtered
    let set = parse_signal_indices(Some(&json!(" 3abc / 0 / -2 / x ")));
    assert_eq!(set.len(), 1);
    assert!(set.contains(&3));
    // all invalid → default [1,3]
    assert_eq!(parse_signal_indices(Some(&json!("0/x/-1"))), default_signal_indices());
}

#[test]
fn event_recording_config_only_reads_engine_config_quirk() {
    let defaults = event_recording_config(None);
    assert!(defaults.enabled);
    assert_eq!(defaults.buy_signal_indices, default_signal_indices());
    assert!(!defaults.sell_signals_none);
    assert!(!defaults.only_executed);

    let cfg = json!({
        "strategiesConfig": {
            "eventRecording": {
                "enabled": false,
                "buySignalIndices": "2/4",
                "sellSignals": "none",
                "onlyExecuted": true
            }
        }
    });
    let er = event_recording_config(Some(&cfg));
    assert!(!er.enabled);
    assert!(er.buy_signal_indices.contains(&2) && er.buy_signal_indices.contains(&4));
    assert!(er.sell_signals_none);
    assert!(er.only_executed);

    // `enabled !== false` keeps true for null/other; sellSignals only exact 'none'
    let er = event_recording_config(Some(&json!({
        "strategiesConfig": { "eventRecording": { "enabled": null, "sellSignals": "NONE" } }
    })));
    assert!(er.enabled);
    assert!(!er.sell_signals_none);
}

#[test]
fn signal_row_cache_fifo_eviction_and_commit() {
    let mut cache = SignalRowCache::new();
    assert_eq!(cache.len(), 0);
    // non-object row / empty id → no-op
    cache.register("", Some(&json!({"metadata": {}})));
    cache.register("a", Some(&json!("not-object")));
    cache.register("a", None);
    assert_eq!(cache.len(), 0);

    cache.register("s1", Some(&json!({"id": "s1", "metadata": {"k": 1}, "executed": false})));
    assert_eq!(cache.len(), 1);
    assert!(cache.get("s1").is_some());
    cache.commit_metadata(
        "s1",
        &json!({"k": 2}),
        &[("gmgn_security_raw_data".to_string(), json!(42))],
    );
    let row = cache.get("s1").unwrap();
    assert_eq!(row["metadata"]["k"], json!(2));
    assert_eq!(row["gmgn_security_raw_data"], json!(42));
    assert!(cache.delete("s1").is_some());
    assert!(cache.get("s1").is_none());

    // FIFO capacity 1024: oldest evicted
    for i in 0..1024 {
        cache.register(&format!("s{i}"), Some(&json!({"metadata": {}})));
    }
    assert_eq!(cache.len(), 1024);
    assert!(cache.get("s0").is_some());
    cache.register("overflow", Some(&json!({"metadata": {}})));
    assert_eq!(cache.len(), 1024);
    assert!(cache.get("s0").is_none());
    assert!(cache.get("s1").is_some());
    assert!(cache.get("overflow").is_some());
}

#[test]
fn metadata_merge_preserves_key_order_and_direct_fields_whitelist() {
    let current = json!({"a": 1, "b": 2});
    let additional = json!({"b": 3, "c": 4});
    let merged = merge_metadata(Some(&current), &additional);
    let keys: Vec<&String> = merged.as_object().unwrap().keys().collect();
    assert_eq!(keys, vec!["a", "b", "c"]);
    assert_eq!(merged["b"], json!(3));

    let update = build_metadata_update(
        Some(&current),
        &additional,
        Some(&json!({
            "gmgn_security_raw_data": null,
            "gmgn_token_info_raw_data": {"x": 1},
            "other": 1
        })),
    )
    .unwrap();
    let obj = update.as_object().unwrap();
    let keys: Vec<&String> = obj.keys().collect();
    assert_eq!(keys, vec!["metadata", "gmgn_security_raw_data", "gmgn_token_info_raw_data"]);
    assert_eq!(obj["gmgn_security_raw_data"], Value::Null);
    assert_eq!(obj["gmgn_token_info_raw_data"], json!({"x": 1}));
    assert!(obj.get("other").is_none());
    assert!(build_metadata_update(Some(&current), &json!("bad"), None).is_err());
}

#[test]
fn status_update_payload_reason_override_trade_result_and_clock() {
    let clock = SeqClock::new(&[1_700_000_000_000.0]);
    let current = json!({"pointType": {"type": "normal"}, "execution_status": "blocked"});
    let result = json!({
        "success": true,
        "message": "msg-reason",
        "reason": "reason-overrides-message",
        "error": "some-error",
        "tradeId": "t-1",
        "trade": {
            "id": "tr-1",
            "tokenSymbol": "TKN",
            "tradeDirection": "buy",
            "inputAmount": "1.5",
            "outputAmount": "100",
            "unitPrice": "0.015",
            "success": true
        }
    });
    let upd = build_status_update(Some(&current), "executed", Some(&result), &clock);
    assert!(upd.executed);
    assert_eq!(upd.metadata["execution_reason"], json!("reason-overrides-message"));
    assert_eq!(upd.metadata["execution_error"], json!("some-error"));
    assert_eq!(upd.metadata["executed_at"], json!("2023-11-14T22:13:20.000Z"));
    assert_eq!(upd.metadata["execution_status"], json!("executed"));
    let tr = &upd.metadata["tradeResult"];
    assert_eq!(tr["success"], json!(true));
    assert_eq!(tr["tradeId"], json!("t-1"));
    assert_eq!(tr["reason"], json!("reason-overrides-message"));
    assert_eq!(tr["trade"]["id"], json!("tr-1"));
    assert_eq!(tr["trade"]["tokenSymbol"], json!("TKN"));
    assert_eq!(tr["trade"]["tradeDirection"], json!("buy"));
    assert_eq!(tr["trade"]["inputAmount"], json!("1.5"));
    assert_eq!(tr["trade"]["outputAmount"], json!("100"));
    assert_eq!(tr["trade"]["unitPrice"], json!("0.015"));
    assert_eq!(tr["trade"]["success"], json!(true));
    assert_eq!(upd.update_data["executed"], json!(true));
    assert_eq!(upd.update_data["metadata"], upd.metadata);
    // existing metadata keys preserved and new appended
    assert_eq!(upd.metadata["pointType"]["type"], json!("normal"));

    // message only (no reason) → execution_reason = message; no trade→tradeResult absent
    let clock = SeqClock::new(&[0.0]);
    let upd = build_status_update(None, "failed", Some(&json!({"success": false, "message": "boom"})), &clock);
    assert!(!upd.executed);
    assert_eq!(upd.metadata["execution_reason"], json!("boom"));
    assert!(upd.metadata.get("tradeResult").is_some());
    assert_eq!(upd.metadata["tradeResult"]["trade"], Value::Null);
    assert_eq!(upd.metadata["tradeResult"]["tradeId"], Value::Null);
    assert_eq!(upd.metadata["tradeResult"]["reason"], Value::Null);
    assert_eq!(upd.metadata["tradeResult"]["success"], json!(false));

    // no success field and no trade → no tradeResult; invalid result coerced
    let clock = SeqClock::new(&[0.0]);
    let upd = build_status_update(None, "failed", Some(&json!({"message": "only msg"})), &clock);
    assert!(upd.metadata.get("tradeResult").is_none());
    assert_eq!(upd.metadata["execution_reason"], json!("only msg"));

    let clock = SeqClock::new(&[0.0]);
    let upd = build_status_update(None, "failed", Some(&json!(null)), &clock);
    assert_eq!(upd.metadata["execution_reason"], json!("Invalid result object"));
    assert_eq!(upd.metadata["tradeResult"]["success"], json!(false));
    assert_eq!(upd.metadata["tradeResult"]["trade"], Value::Null);

    // trade defaults
    let clock = SeqClock::new(&[0.0]);
    let upd = build_status_update(
        None,
        "executed",
        Some(&json!({"success": true, "trade": {"success": null, "inputAmount": 0}})),
        &clock,
    );
    let t = &upd.metadata["tradeResult"]["trade"];
    assert_eq!(t["id"], Value::Null);
    assert_eq!(t["tokenSymbol"], json!("UNKNOWN"));
    assert_eq!(t["tradeDirection"], json!("unknown"));
    assert_eq!(t["inputAmount"], json!("0"));
    assert_eq!(t["outputAmount"], json!("0"));
    assert_eq!(t["unitPrice"], json!("0"));
    assert_eq!(t["success"], json!(false));
}

#[test]
fn normal_drop_metadata_and_compose_row() {
    let md = normal_blocked_metadata();
    assert_eq!(md["execution_status"], json!("blocked"));
    assert_eq!(md["execution_reason"], json!("未归入任何点位类型（丢弃不交易）"));
    assert_eq!(NORMAL_DROP_EXECUTION_REASON, "未归入任何点位类型（丢弃不交易）");

    let base = json!({"id": "s1", "action": "buy", "executed": false, "metadata": {"x": 1}});
    let composed = compose_signal_row(Some(&base), &json!({"y": 2}), true).unwrap();
    assert_eq!(composed["metadata"], json!({"y": 2}));
    assert_eq!(composed["executed"], json!(true));
    assert_eq!(composed["action"], json!("buy"));
    assert!(compose_signal_row(None, &json!({}), false).is_none());
}

#[test]
fn notification_filter_buy_indices_cap50_and_sell_none() {
    let cfg = EventRecordingConfig::default(); // indices {1,3}, sell all
    let mut states = HashMap::new();
    // count increments BEFORE membership test: 1st → true, 2nd → false, 3rd → true
    assert!(should_send_buy_notification(&mut states, "0xAbC", &cfg));
    assert!(!should_send_buy_notification(&mut states, "0xabc", &cfg));
    assert!(should_send_buy_notification(&mut states, "0xABC", &cfg));
    assert_eq!(states["0xabc"].buy_signal_count, 3);
    assert!(!should_send_buy_notification(&mut states, "", &cfg));

    // cap 50: preload count 49 → 50 not in {1,3} → false; count 50 → false without increment
    let mut states = HashMap::new();
    states.insert("t".to_string(), BuyNotificationState { buy_signal_count: 49 });
    assert!(!should_send_buy_notification(&mut states, "t", &cfg));
    assert_eq!(states["t"].buy_signal_count, 50);
    assert!(!should_send_buy_notification(&mut states, "t", &cfg));
    assert_eq!(states["t"].buy_signal_count, 50);

    let mut buy_states = HashMap::new();
    let buy_sig = json!({"action": "buy", "executed": true, "token_address": "0xT"});
    assert_eq!(
        signal_notification_decision("backtest", &cfg, &buy_sig, &mut buy_states),
        NotificationDecision::SkipBacktest
    );
    assert_eq!(
        signal_notification_decision("virtual", &cfg, &buy_sig, &mut buy_states),
        NotificationDecision::Send
    );
    let run = signal_notification_decision("virtual", &cfg, &buy_sig, &mut buy_states);
    assert_eq!(run, NotificationDecision::SkipBuyFilter);

    let mut cfg_none = EventRecordingConfig::default();
    cfg_none.sell_signals_none = true;
    let sell_sig = json!({"action": "sell", "executed": false});
    assert_eq!(
        signal_notification_decision("live", &cfg_none, &sell_sig, &mut buy_states),
        NotificationDecision::SkipSellNone
    );
    let mut cfg_only = EventRecordingConfig::default();
    cfg_only.only_executed = true;
    assert_eq!(
        signal_notification_decision("live", &cfg_only, &sell_sig, &mut buy_states),
        NotificationDecision::SkipOnlyExecuted
    );
    cfg_only.enabled = false;
    assert_eq!(
        signal_notification_decision("live", &cfg_only, &sell_sig, &mut buy_states),
        NotificationDecision::SkipDisabled
    );
}

#[test]
fn experiment_info_and_status_payload_clock_call_order() {
    let exp = json!({"experimentName": "Exp A", "config": {"name": "cfg"}, "blockchain": "bsc"});
    let info = build_experiment_info(Some("exp1"), "live", Some("all"), Some(&exp));
    assert_eq!(info["id"], json!("exp1"));
    assert_eq!(info["mode"], json!("live"));
    assert_eq!(info["name"], json!("Exp A"));
    assert_eq!(info["blockchain"], json!("bsc"));
    let info = build_experiment_info(Some("exp1"), "virtual", None, Some(&json!({"config": {"name": "cfg"}})));
    assert_eq!(info["name"], json!("cfg"));
    assert_eq!(info["blockchain"], json!("bsc"));

    // running: updated_at → started_at → stopped_at=null (two Date calls)
    let clock = SeqClock::new(&[1000.0, 2000.0]);
    let patch = build_experiment_status_patch("running", &clock);
    assert_eq!(patch["status"], json!("running"));
    assert_eq!(patch["updated_at"], json!("1970-01-01T00:00:01.000Z"));
    assert_eq!(patch["started_at"], json!("1970-01-01T00:00:02.000Z"));
    assert_eq!(patch["stopped_at"], Value::Null);
    assert_eq!(clock.idx.get(), 2);

    let clock = SeqClock::new(&[1000.0, 2000.0]);
    let patch = build_experiment_status_patch("stopped", &clock);
    assert_eq!(patch["updated_at"], json!("1970-01-01T00:00:01.000Z"));
    assert_eq!(patch["stopped_at"], json!("1970-01-01T00:00:02.000Z"));
    assert_eq!(clock.idx.get(), 2);

    // failed inside replay does NOT write stopped_at; initializing/wss_down unchanged
    let clock = SeqClock::new(&[1000.0]);
    let patch = build_experiment_status_patch("failed", &clock);
    assert!(patch.get("stopped_at").is_none());
    let patch = build_experiment_status_patch("wss_down", &clock);
    assert!(patch.get("stopped_at").is_none());
    let patch = build_experiment_status_patch("completed", &SeqClock::new(&[1.0, 2.0]));
    assert_eq!(patch["stopped_at"], json!("1970-01-01T00:00:00.002Z"));

    // startup failed path: two Date calls, no updated_at, second wins
    let clock = SeqClock::new(&[1000.0, 5000.0]);
    let patch = build_startup_failed_patch(&clock);
    assert_eq!(patch["status"], json!("failed"));
    assert_eq!(patch["stopped_at"], json!("1970-01-01T00:00:05.000Z"));
    assert!(patch.get("updated_at").is_none());
    assert_eq!(clock.idx.get(), 2);
}

#[test]
fn portfolio_snapshot_row_shape_and_stats_due() {
    let clock = SeqClock::new(&[1000.0, 2500.0]);
    let pf = json!({"totalValue": "105.5", "cashBalance": "50.5", "positions": {}});
    let row = build_portfolio_snapshot_row("exp-1", &pf, 2, 7, &clock);
    let keys: Vec<&String> = row.as_object().unwrap().keys().collect();
    assert_eq!(
        keys,
        vec![
            "experiment_id", "snapshot_time", "total_value", "total_value_change",
            "total_value_change_percent", "cash_balance", "cash_native_balance",
            "total_portfolio_value_native", "token_positions", "positions_count", "metadata"
        ]
    );
    assert_eq!(row["experiment_id"], json!("exp-1"));
    assert_eq!(row["snapshot_time"], json!("1970-01-01T00:00:01.000Z"));
    assert_eq!(row["total_value"], json!("105.5"));
    assert_eq!(row["cash_balance"], json!("50.5"));
    assert_eq!(row["cash_native_balance"], json!("50.5"));
    assert_eq!(row["total_portfolio_value_native"], json!("105.5"));
    assert_eq!(row["positions_count"], json!(2));
    let meta: Value = serde_json::from_str(row["metadata"].as_str().unwrap()).unwrap();
    assert_eq!(meta["loop_count"], json!(7));
    assert_eq!(meta["availableBalance"], json!("0"));
    assert_eq!(meta["timestamp"], json!("1970-01-01T00:00:02.500Z"));
    assert_eq!(clock.idx.get(), 2);

    assert!(stats_check_due(true, 1000.0, None, 0.0));
    assert!(!stats_check_due(false, 1000.0, None, 0.0));
    assert!(stats_check_due(true, 0.0, None, 0.0)); // !last → due (JS); last=0 falsy
    assert!(stats_check_due(true, 1000.0, Some(0.0), 0.0));
    assert!(stats_check_due(true, 1000.0, Some(f64::NAN), 5000.0)); // NaN falsy → due
    assert!(stats_check_due(true, f64::INFINITY, None, 0.0));
    assert!(!stats_check_due(true, f64::INFINITY, Some(100.0), 5000.0));
    assert!(!stats_check_due(true, 1000.0, Some(100.0), 1099.0));
    assert!(stats_check_due(true, 1000.0, Some(100.0), 1100.0));
}
