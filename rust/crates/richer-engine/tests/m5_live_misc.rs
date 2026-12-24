//! M5 QA non-blocking fixes: N1 EnginePullTicks multi-collector, N2 both-platform
//! per-collector callbacks, N3 one-online-one-stalled WSS guard.

mod m5_orchestration_support;

use std::cell::Cell;
use std::collections::HashMap;
use std::rc::Rc;

use m5_orchestration_support::*;
use richer_collector::sinks::Callbacks;
use richer_engine::engine::fourmeme::{both_platform_callbacks, PlatformCallbacks};
use richer_engine::r#abstract::gate_orchestrator::{GateLayerContext, GateServices};
use richer_engine::traits::PulledTicks;
use richer_strategy::strategy::value::JsVal;
use serde_json::json;

// ───────────────────────────── N1: multi-collector platform pull ─────────────────────────────

type PullResult = Result<JsVal, String>;

struct RecordingGateServices {
    bp_pull: Option<Box<dyn richer_analysis::buy_point::service::PullTicks>>,
    cheat_pull: Option<Box<dyn richer_analysis::cheat_service::types::PullTicksSource>>,
    recorded: Rc<std::cell::RefCell<Vec<(String, PullResult, PullResult)>>>,
}

impl GateServices for RecordingGateServices {
    fn prepare_gate_layer(
        &mut self,
        token_address: &str,
        _meta: &JsVal,
        _context: &JsVal,
        opts: &JsVal,
    ) -> JsVal {
        let anchor = match opts.prop("anchorMs") {
            JsVal::Number(n) if n.is_finite() => Some(n),
            _ => None,
        };
        let bp = match self.bp_pull.as_mut() {
            Some(p) => p.pull(token_address, anchor),
            None => Ok(JsVal::Null),
        };
        let cheat = match self.cheat_pull.as_mut() {
            Some(p) => p.pull_ticks(token_address, anchor),
            None => Ok(JsVal::Null),
        };
        self.recorded
            .borrow_mut()
            .push((token_address.to_string(), bp, cheat));
        JsVal::object_pairs([
            ("ok", JsVal::Bool(false)),
            ("status", JsVal::str("error")),
            ("reason", JsVal::str("probe")),
        ])
    }
    fn evaluate_factor_pre_buy(&mut self, _t: &str, _m: &JsVal, _c: &JsVal, _o: &JsVal) -> Result<JsVal, String> {
        Err("unused".into())
    }
    fn evaluate_act_front(&mut self, _t: &str, _m: &JsVal, _c: &JsVal, _o: &JsVal) -> JsVal {
        JsVal::object()
    }
    fn gate_buy_point(&mut self, _t: &str, _a: &JsVal, _b: &JsVal, _c: &JsVal) -> Result<JsVal, String> {
        Ok(JsVal::object())
    }
    fn tpa_evaluate(&mut self, _input: &JsVal) -> Result<JsVal, String> {
        Err("unused".into())
    }
    fn evaluate_factor_bp(&mut self, _p: &JsVal, _c: &JsVal, _o: &JsVal) -> Result<JsVal, String> {
        Err("unused".into())
    }
    fn has_tpa_service(&self) -> bool {
        false
    }
    fn set_pull_ticks(&mut self, pull: Option<Box<dyn richer_analysis::buy_point::service::PullTicks>>) {
        self.bp_pull = pull;
    }
    fn set_cheat_pull_ticks(
        &mut self,
        pull: Option<Box<dyn richer_analysis::cheat_service::types::PullTicksSource>>,
    ) {
        self.cheat_pull = pull;
    }
}

fn pulled_row(tx: &str) -> PulledTicks {
    PulledTicks {
        rows: vec![json!({"tx_hash": tx, "block_number": 1, "price_bnb": 0.1})],
        anchor_tick_count: 1,
        capped: false,
        partial: false,
    }
}

#[test]
fn n1_multi_collector_unknown_or_mismatched_platform_pulls_null() {
    let recorded = Rc::new(std::cell::RefCell::new(Vec::new()));
    let mut w = World::new(WorldOpts {
        with_gate: false,
        with_collector: false,
        ..WorldOpts::default()
    });
    let fm_pulled = Rc::new(std::cell::RefCell::new(HashMap::new()));
    fm_pulled.borrow_mut().insert("0xunk".into(), pulled_row("0xfourmeme"));
    fm_pulled.borrow_mut().insert("0xother".into(), pulled_row("0xfourmeme-other"));
    fm_pulled.borrow_mut().insert("0xflap".into(), pulled_row("0xfourmeme-flap"));
    let fl_pulled = Rc::new(std::cell::RefCell::new(HashMap::new()));
    fl_pulled.borrow_mut().insert("0xunk".into(), pulled_row("0xflap"));
    fl_pulled.borrow_mut().insert("0xflap".into(), pulled_row("0xflap-token"));
    w.engine.collectors_rc.borrow_mut().push(Box::new(FakeCollector {
        label: "fourmeme".into(),
        stops: w.stops.clone(),
        bnb_usd: 600.0,
        last_msg: w.collector_last_msg.clone(),
        start_time: w.collector_start_time.clone(),
        pulled: fm_pulled,
        reconnect_calls: w.collector_reconnect.clone(),
        fail_stop: false,
        start_calls: w.collector_starts.clone(),
    }));
    w.engine.collectors_rc.borrow_mut().push(Box::new(FakeCollector {
        label: "flap".into(),
        stops: w.stops.clone(),
        bnb_usd: 600.0,
        last_msg: w.collector_last_msg.clone(),
        start_time: w.collector_start_time.clone(),
        pulled: fl_pulled,
        reconnect_calls: w.collector_reconnect.clone(),
        fail_stop: false,
        start_calls: w.collector_starts.clone(),
    }));
    w.engine.ports.gate_services = Some(Box::new(RecordingGateServices {
        bp_pull: None,
        cheat_pull: None,
        recorded: recorded.clone(),
    }));
    w.init_simple().unwrap();

    let pull_for = |w: &mut World, token: &str, platform: &str| -> Vec<(PullResult, PullResult)> {
        w.seed_token(token, "TOK", "monitoring", None, None);
        if let Some(t) = w.engine.token_pool.get_token_mut(token, Some("bsc")) {
            t.platform = platform.to_string();
        }
        let tok = w.engine.get_token(token).cloned().unwrap();
        let ctx = GateLayerContext::new(jsv(json!({})), jsv(json!({})));
        let _ = w.engine.evaluate_gate_layer(
            token,
            &tok,
            &jsv(json!({})),
            None,
            &jsv(json!({})),
            &jsv(json!({})),
            &ctx,
        );
        let r = recorded.borrow().last().cloned().unwrap();
        assert_eq!(r.0, token);
        vec![(r.1, r.2)]
    };

    // platform unknown (empty in pool, no FA state) → Null (no fallback to first)
    let res = pull_for(&mut w, "0xunk", "");
    for (bp, cheat) in res {
        assert!(matches!(bp, Ok(JsVal::Null)), "unknown platform must be null: {bp:?}");
        assert!(matches!(cheat, Ok(JsVal::Null)));
    }
    // platform mismatch (not in collector map) → Null
    let res = pull_for(&mut w, "0xother", "gang");
    for (bp, cheat) in res {
        assert!(matches!(bp, Ok(JsVal::Null)));
        assert!(matches!(cheat, Ok(JsVal::Null)));
    }
    // matching flap platform → flap collector ring
    let res = pull_for(&mut w, "0xflap", "flap");
    for (bp, cheat) in res {
        let v = bp.unwrap();
        assert_eq!(v.prop("rows").prop("0").prop("tx_hash").js_to_string(), "0xflap-token");
        let c = cheat.unwrap();
        assert_eq!(c.prop("rows").prop("0").prop("tx_hash").js_to_string(), "0xflap-token");
    }
    // single-collector engine keeps first-collector fallback even when platform unknown
    let recorded2 = Rc::new(std::cell::RefCell::new(Vec::new()));
    let mut s = World::new(WorldOpts {
        with_gate: false,
        with_collector: true,
        ..WorldOpts::default()
    });
    s.collector_pulled.borrow_mut().insert("0xunk".into(), pulled_row("0xsingle"));
    s.engine.ports.gate_services = Some(Box::new(RecordingGateServices {
        bp_pull: None,
        cheat_pull: None,
        recorded: recorded2.clone(),
    }));
    s.init_simple().unwrap();
    s.seed_token("0xunk", "TOK", "monitoring", None, None);
    if let Some(t) = s.engine.token_pool.get_token_mut("0xunk", Some("bsc")) {
        t.platform = String::new();
    }
    let tok = s.engine.get_token("0xunk").cloned().unwrap();
    let _ = s.engine.evaluate_gate_layer(
        "0xunk",
        &tok,
        &jsv(json!({})),
        None,
        &jsv(json!({})),
        &jsv(json!({})),
        &GateLayerContext::new(jsv(json!({})), jsv(json!({}))),
    );
    let r = recorded2.borrow().last().cloned().unwrap();
    assert_eq!(r.1.unwrap().prop("rows").prop("0").prop("tx_hash").js_to_string(), "0xsingle");
}

// ───────────────────────────── N2: both-platform callbacks ─────────────────────────────

#[test]
fn n2_both_platform_callbacks_tag_events_per_collector_and_keep_quote_set() {
    let w = World::new(WorldOpts {
        with_writer: true,
        ..WorldOpts::default()
    });
    let engine = w.engine;
    let rc = Rc::new(std::cell::RefCell::new(engine));
    let mut cbs = both_platform_callbacks(rc.clone());
    assert_eq!(cbs.len(), 2);
    let (fm_platform, mut fm) = cbs.remove(0);
    let (fl_platform, mut fl) = cbs.remove(0);
    assert_eq!(fm_platform, "fourmeme");
    assert_eq!(fl_platform, "flap");
    assert!(!fm.has_on_quote_set());
    assert!(fl.has_on_quote_set());
    assert!(fm.has_on_backfill_token_create());
    assert!(fl.has_on_backfill_token_create());

    let info_a = json!({
        "token": "0xnewa", "symbol": "NEWA", "name": "New A", "creator": "0xcreator",
        "blockTimeMs": 1_700_000_000_000i64, "txHash": "0xcta", "totalSupply": 1e9
    });
    let info_b = json!({
        "token": "0xnewb", "symbol": "NEWB", "name": "New B", "creator": "0xcreator",
        "blockTimeMs": 1_700_000_000_500i64, "txHash": "0xctb", "totalSupply": 1e9
    });
    let info_c = json!({
        "token": "0xnewc", "symbol": "NEWC", "name": "New C", "creator": "0xcreator",
        "blockTimeMs": 1_700_000_001_000i64, "txHash": "0xctc"
    });
    fm.on_token_create(&info_a);
    fl.on_token_create(&info_b);
    fl.on_quote_set(&info_a);
    fl.on_backfill_token_create(&info_c);

    let events = w.event_writer_events.borrow().clone();
    assert_eq!(events.len(), 4);
    assert_eq!(events[0], ("token_create".to_string(), "fourmeme".to_string(), info_a.clone()));
    assert_eq!(events[1], ("token_create".to_string(), "flap".to_string(), info_b.clone()));
    assert_eq!(events[2], ("token_quote_set".to_string(), "flap".to_string(), info_a.clone()));
    assert_eq!(events[3], ("token_create".to_string(), "flap".to_string(), info_c.clone()));

    let saved = w.tokens.0.borrow().saved.clone();
    assert_eq!(saved.len(), 2);
    assert_eq!(saved[0]["token_address"], "0xnewa");
    assert_eq!(saved[0]["platform"], "fourmeme");
    assert_eq!(saved[1]["token_address"], "0xnewb");
    assert_eq!(saved[1]["platform"], "flap");
}

// ───────────────────────────── N3: one online one stalled WSS guard ─────────────────────────────

#[test]
fn n3_wss_guard_multi_collector_one_online_one_stalled() {
    let mut w = World::new(WorldOpts {
        with_collector: true,
        ..WorldOpts::default()
    });
    let t0 = w.clock.now();
    let stalled_last = Rc::new(Cell::new(Some(t0)));
    let stalled_start = Rc::new(Cell::new(Some(t0)));
    let stalled_reconnect = Rc::new(Cell::new(0u32));
    let stalled_starts = Rc::new(Cell::new(0u32));
    let stalled_pulled = Rc::new(std::cell::RefCell::new(HashMap::new()));
    w.engine.collectors_rc.borrow_mut().push(Box::new(FakeCollector {
        label: "flap".into(),
        stops: w.stops.clone(),
        bnb_usd: 600.0,
        last_msg: stalled_last.clone(),
        start_time: stalled_start.clone(),
        pulled: stalled_pulled,
        reconnect_calls: stalled_reconnect.clone(),
        fail_stop: false,
        start_calls: stalled_starts.clone(),
    }));
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(pack, json!({"tradeAmount": 0.1})).unwrap();
    w.engine.start().unwrap();
    // online collector (fourmeme) has received messages; stalled (flap) silent.
    w.collector_last_msg.set(Some(t0));
    w.collector_start_time.set(Some(t0));
    // t0: both fresh → nothing
    w.engine.check_wss_down_guard();
    assert_eq!(w.collector_reconnect.get(), 0);
    assert_eq!(stalled_reconnect.get(), 0);
    assert!(!w.engine.wss_down_flagged);

    // t0+100s: stalled silent 100s < 300s self-heal; no flag
    w.clock.set(t0 + 100_000.0);
    w.collector_last_msg.set(Some(t0 + 100_000.0));
    w.engine.check_wss_down_guard();
    assert_eq!(w.collector_reconnect.get(), 0);
    assert_eq!(stalled_reconnect.get(), 0);
    assert!(!w.engine.wss_down_flagged);

    // t0+350s: stalled 350s ≥ 300s → only stalled forceReconnect; online 0; not down yet
    w.clock.set(t0 + 350_000.0);
    w.collector_last_msg.set(Some(t0 + 350_000.0));
    w.engine.check_wss_down_guard();
    assert_eq!(w.collector_reconnect.get(), 0);
    assert_eq!(stalled_reconnect.get(), 1);
    assert!(!w.engine.wss_down_flagged);

    // t0+950s: stalled 950s ≥ 900s threshold → worst wins (JS worstSilentMs = max)
    w.clock.set(t0 + 950_000.0);
    w.collector_last_msg.set(Some(t0 + 950_000.0));
    w.engine.check_wss_down_guard();
    assert_eq!(stalled_reconnect.get(), 2);
    assert_eq!(w.collector_reconnect.get(), 0);
    assert!(w.engine.wss_down_flagged);
    assert!(w.logger.contains("WSS 断流（无消息心跳）超过阈值"));
    assert_eq!(
        w.exps.0.borrow().status_updates.last().unwrap().1["status"],
        "wss_down"
    );

    // recovery: stalled resumes (last fresh) and online continues → flagged clears
    stalled_last.set(Some(t0 + 950_000.0));
    w.engine.check_wss_down_guard();
    assert!(!w.engine.wss_down_flagged);
    assert!(w.logger.contains("WSS 已恢复收数，实验状态回写 running"));
    assert_eq!(
        w.exps.0.borrow().status_updates.last().unwrap().1["status"],
        "running"
    );
}

#[allow(dead_code)]
fn _anchor_callbacks(_c: PlatformCallbacks) {}
