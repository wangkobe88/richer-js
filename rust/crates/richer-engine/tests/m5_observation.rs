//! M5 ObservationSignalService (support::observation, default-off, in-scope).

use std::cell::{Cell, RefCell};

use richer_engine::support::observation::*;
use richer_engine::traits::{Clock, IdGenerator, ObservationRepo, RepoError, RepoResult};
use serde_json::{json, Value};

struct FixedClock(f64);
impl Clock for FixedClock {
    fn now_ms(&self) -> f64 {
        self.0
    }
}

struct SeqIds(Cell<u64>);
impl SeqIds {
    fn new() -> Self {
        Self(Cell::new(1))
    }
}
impl IdGenerator for SeqIds {
    fn uuid_v4(&self) -> String {
        let i = self.0.get();
        self.0.set(i + 1);
        format!("obs-{}", i)
    }
    fn portfolio_id(&self, _n: u64, _now: f64) -> String {
        "p".into()
    }
    fn trade_id(&self, _now: f64) -> String {
        "t".into()
    }
    fn engine_id(&self, _c: &str, _now: f64) -> String {
        "e".into()
    }
}

struct FakeObservationRepo {
    rows: Vec<Value>,
    calls: RefCell<Vec<(String, usize, usize)>>,
    fail: bool,
}

impl ObservationRepo for FakeObservationRepo {
    fn list_observe_signals(
        &self,
        experiment_id: &str,
        offset: usize,
        limit: usize,
    ) -> RepoResult<Vec<Value>> {
        self.calls
            .borrow_mut()
            .push((experiment_id.to_string(), offset, limit));
        if self.fail {
            return Err(RepoError::Db("db down".into()));
        }
        let end = (offset + limit).min(self.rows.len());
        if offset >= self.rows.len() {
            return Ok(Vec::new());
        }
        Ok(self.rows[offset..end].to_vec())
    }
}

#[test]
fn config_validation_defaults_ranges_and_messages() {
    // absent section → defaults
    let cfg = ObservationConfig::from_ws_merged(&json!({})).unwrap();
    assert_eq!(cfg.max_per_token, 3);
    assert_eq!(cfg.interval_ms, 60000);
    assert_eq!(cfg.market_cap_threshold, 16);
    assert!(!observation_enabled(&json!({})));
    assert!(!observation_enabled(&json!({"observationSignals": {}})));
    assert!(!observation_enabled(&json!({"observationSignals": {"enabled": "true"}})));
    assert!(observation_enabled(&json!({"observationSignals": {"enabled": true}})));

    // boundaries inclusive
    let cfg = ObservationConfig::from_ws_merged(&json!({
        "observationSignals": {"maxPerToken": 1, "intervalMs": 5000, "marketCapThreshold": 0}
    }))
    .unwrap();
    assert_eq!(cfg.max_per_token, 1);
    assert_eq!(cfg.interval_ms, 5000);
    assert_eq!(cfg.market_cap_threshold, 0);
    let cfg = ObservationConfig::from_ws_merged(&json!({
        "observationSignals": {"maxPerToken": 10, "intervalMs": 3600000, "marketCapThreshold": 1000000}
    }))
    .unwrap();
    assert_eq!(cfg.max_per_token, 10);
    assert_eq!(cfg.interval_ms, 3600000);
    assert_eq!(cfg.market_cap_threshold, 1000000);

    // invalid values → exact messages
    assert_eq!(
        ObservationConfig::from_ws_merged(&json!({"observationSignals": {"maxPerToken": 0}})).unwrap_err(),
        "observationSignals.maxPerToken 非法: 0（须整数 [1,10]）"
    );
    assert_eq!(
        ObservationConfig::from_ws_merged(&json!({"observationSignals": {"maxPerToken": 11}})).unwrap_err(),
        "observationSignals.maxPerToken 非法: 11（须整数 [1,10]）"
    );
    assert_eq!(
        ObservationConfig::from_ws_merged(&json!({"observationSignals": {"maxPerToken": 3.5}})).unwrap_err(),
        "observationSignals.maxPerToken 非法: 3.5（须整数 [1,10]）"
    );
    assert_eq!(
        ObservationConfig::from_ws_merged(&json!({"observationSignals": {"maxPerToken": "3"}})).unwrap_err(),
        "observationSignals.maxPerToken 非法: 3（须整数 [1,10]）"
    );
    assert_eq!(
        ObservationConfig::from_ws_merged(&json!({"observationSignals": {"maxPerToken": null}})).unwrap_err(),
        "observationSignals.maxPerToken 非法: null（须整数 [1,10]）"
    );
    assert_eq!(
        ObservationConfig::from_ws_merged(&json!({"observationSignals": {"intervalMs": 4999}})).unwrap_err(),
        "observationSignals.intervalMs 非法: 4999（须整数 [5000,3600000]）"
    );
    assert_eq!(
        ObservationConfig::from_ws_merged(&json!({"observationSignals": {"marketCapThreshold": 1000001}})).unwrap_err(),
        "observationSignals.marketCapThreshold 非法: 1000001（须整数 [0,1000000]）"
    );
    assert_eq!(
        observation_init_error_log("observationSignals.maxPerToken 非法: 0（须整数 [1,10]）"),
        "观察信号机制启用失败，本次不启用: observationSignals.maxPerToken 非法: 0（须整数 [1,10]）"
    );
    assert_eq!(
        observation_enabled_log(&cfg),
        "👁 观察信号已启用 | maxPerToken=10 intervalMs=3600000 marketCapThreshold=1000000"
    );
}

#[test]
fn evaluate_core_truth_table() {
    let cfg = ObservationConfig::default();
    let state0 = ObservationState { count: 0, last_at: 0.0 };
    // bought / cap
    assert_eq!(
        evaluate_core(&json!({"narrativeRating": 2}), &state0, &cfg, 1000.0, true),
        ObservationVerdict::Skip { reason: "bought" }
    );
    let capped = ObservationState { count: 3, last_at: 0.0 };
    assert_eq!(
        evaluate_core(&json!({"narrativeRating": 2}), &capped, &cfg, 1000.0, false),
        ObservationVerdict::Skip { reason: "cap" }
    );
    // conditions: rating 1/9/null/string; marketCap strict > 16 finite
    for factors in [
        json!({}),
        json!({"narrativeRating": 1, "marketCap": 16}),
        json!({"narrativeRating": 9, "marketCap": 16}),
        json!({"narrativeRating": "2", "marketCap": 16}),
        json!({"marketCap": null}),
        json!({"marketCap": "20"}),
    ] {
        assert_eq!(
            evaluate_core(&factors, &state0, &cfg, 1000.0, false),
            ObservationVerdict::Skip { reason: "conditions" },
            "factors {factors}"
        );
    }
    // narrative only (rating 2/3 strict numbers)
    assert_eq!(
        evaluate_core(&json!({"narrativeRating": 2, "marketCap": 10}), &state0, &cfg, 1000.0, false),
        ObservationVerdict::Record {
            trigger: "narrative",
            rating: Some(2),
            market_cap: Some(10.0),
            index: 1
        }
    );
    // marketcap only (strict >, 16.000001 hits)
    assert_eq!(
        evaluate_core(&json!({"narrativeRating": 1, "marketCap": 16.000001}), &state0, &cfg, 1000.0, false),
        ObservationVerdict::Record {
            trigger: "marketcap",
            rating: None,
            market_cap: Some(16.000001),
            index: 1
        }
    );
    // both
    assert_eq!(
        evaluate_core(&json!({"narrativeRating": 3, "marketCap": 20}), &state0, &cfg, 1000.0, false),
        ObservationVerdict::Record {
            trigger: "both",
            rating: Some(3),
            market_cap: Some(20.0),
            index: 1
        }
    );
    // interval: count>0 and now-lastAt < intervalMs → skip; boundary == interval → record
    let state1 = ObservationState { count: 1, last_at: 10_000.0 };
    assert_eq!(
        evaluate_core(&json!({"narrativeRating": 2}), &state1, &cfg, 69_999.0, false),
        ObservationVerdict::Skip { reason: "interval" }
    );
    assert_eq!(
        evaluate_core(&json!({"narrativeRating": 2}), &state1, &cfg, 70_000.0, false),
        ObservationVerdict::Record {
            trigger: "narrative",
            rating: Some(2),
            market_cap: None,
            index: 2
        }
    );
    // first line (count==0) ignores interval even if lastAt is in the future
    let state0_future = ObservationState { count: 0, last_at: 999_999.0 };
    assert!(evaluate_core(&json!({"narrativeRating": 2}), &state0_future, &cfg, 0.0, false).should_record());
}

#[test]
fn init_paginates_1000_and_rebuilds_states() {
    let mut rows: Vec<Value> = Vec::new();
    // token A: 2 rows at t=1000 and t=5000; token B: 1 row at t=3000
    rows.push(json!({"token_address": "0xA", "created_at": "1970-01-01T00:00:01.000Z"}));
    rows.push(json!({"token_address": "0xA", "created_at": "1970-01-01T00:00:05.000Z"}));
    rows.push(json!({"token_address": "0xB", "created_at": "1970-01-01T00:00:03.000Z"}));
    // fill to 1001 rows to force a second page
    for i in 0..998 {
        rows.push(json!({"token_address": format!("0xF{}", i), "created_at": "1970-01-01T00:00:00.000Z"}));
    }
    assert_eq!(rows.len(), 1001);
    let repo = FakeObservationRepo {
        rows,
        calls: RefCell::new(Vec::new()),
        fail: false,
    };
    let mut svc = ObservationSignalService::new("exp-1", ObservationConfig::default());
    svc.init(&repo).unwrap();
    let calls = repo.calls.borrow();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0], ("exp-1".to_string(), 0, 1000));
    assert_eq!(calls[1], ("exp-1".to_string(), 1000, 1000));
    assert_eq!(svc.states()["0xA"].count, 2);
    assert_eq!(svc.states()["0xA"].last_at, 5000.0);
    assert_eq!(svc.states()["0xB"].count, 1);
    assert_eq!(svc.states()["0xB"].last_at, 3000.0);
    assert_eq!(svc.states().len(), 1000);

    // error propagates with exact prefix
    let repo = FakeObservationRepo {
        rows: Vec::new(),
        calls: RefCell::new(Vec::new()),
        fail: true,
    };
    let mut svc = ObservationSignalService::new("exp-1", ObservationConfig::default());
    assert_eq!(
        svc.init(&repo).unwrap_err(),
        "观察信号状态重建查询失败: db down"
    );
}

#[test]
fn evaluate_mutates_state_and_builds_observe_row_shape() {
    let cfg = ObservationConfig::default();
    let mut svc = ObservationSignalService::new("exp-1", cfg);
    let ids = SeqIds::new();
    let clock = FixedClock(1000.0);
    let token = json!({"token": "0xTok", "symbol": "TKN", "chain": "flap", "status": "monitoring"});
    let factors = json!({"narrativeRating": 3, "marketCap": 20.0});
    let trend = json!({"tokenAgeSec": 20, "narrativeRating": 3});

    // conditions fail → None, state untouched
    assert!(svc
        .evaluate(&token, &json!({"narrativeRating": 1}), 1000.0, trend.clone(), &ids, &clock)
        .is_none());
    assert!(svc.states().get("0xTok").is_none());

    let sig = svc
        .evaluate(&token, &factors, 1000.0, trend.clone(), &ids, &clock)
        .expect("record");
    assert_eq!(svc.states()["0xTok"].count, 1);
    assert_eq!(svc.states()["0xTok"].last_at, 1000.0);
    assert_eq!(sig.id, "obs-1");
    assert_eq!(sig.signal_type, json!("OBSERVE"));
    assert_eq!(sig.action, json!("hold"));
    assert_eq!(sig.confidence, Value::Null);
    assert_eq!(sig.chain, json!("flap"));
    assert_eq!(sig.reason, json!("观察信号·未交易代币（叙事评级 3 + 市值 > $16）"));
    // metadata key order: observation / strategyId / strategyName / trendFactors
    let md_keys: Vec<&String> = sig.metadata.as_object().unwrap().keys().collect();
    assert_eq!(md_keys, vec!["observation", "strategyId", "strategyName", "trendFactors"]);
    let obs_keys: Vec<&String> = sig.metadata["observation"].as_object().unwrap().keys().collect();
    assert_eq!(
        obs_keys,
        vec!["index", "maxPerToken", "trigger", "rating", "marketCap", "marketCapThreshold"]
    );
    let obs = &sig.metadata["observation"];
    assert_eq!(obs["index"], json!(1));
    assert_eq!(obs["maxPerToken"], json!(3));
    assert_eq!(obs["trigger"], json!("both"));
    assert_eq!(obs["rating"], json!(3));
    assert_eq!(obs["marketCap"], json!(20.0));
    assert_eq!(obs["marketCapThreshold"], json!(16));
    assert_eq!(sig.metadata["strategyId"], Value::Null);
    assert_eq!(sig.metadata["strategyName"], json!("观察信号"));
    assert_eq!(sig.metadata["trendFactors"], trend);
    // never writes execution_status
    assert!(sig.metadata.get("execution_status").is_none());
    let row = sig.to_database_format().unwrap();
    assert!(row.get("execution_status").is_none());
    assert!(row["metadata"].get("execution_status").is_none());
    assert_eq!(row["signal_type"], json!("OBSERVE"));
    assert_eq!(row["action"], json!("hold"));
    assert_eq!(row["executed"], json!(false));

    // within interval (now-last < 60000) → None
    assert!(svc
        .evaluate(&token, &factors, 60_999.0, trend.clone(), &ids, &clock)
        .is_none());
    // at +60000 → index 2; marketcap-only reason
    let sig2 = svc
        .evaluate(
            &token,
            &json!({"marketCap": 20.0}),
            61_000.0,
            trend.clone(),
            &ids,
            &clock,
        )
        .expect("record 2");
    assert_eq!(sig2.id, "obs-2");
    assert_eq!(sig2.reason, json!("观察信号·未交易代币（市值 > $16）"));
    assert_eq!(sig2.metadata["observation"]["index"], json!(2));
    assert_eq!(sig2.metadata["observation"]["trigger"], json!("marketcap"));
    assert_eq!(sig2.metadata["observation"]["rating"], Value::Null);
    // cap reached (3) → None
    let _ = svc.evaluate(&token, &factors, 200_000.0, trend.clone(), &ids, &clock);
    assert_eq!(svc.states()["0xTok"].count, 3);
    assert!(svc
        .evaluate(&token, &factors, 999_999.0, trend.clone(), &ids, &clock)
        .is_none());
    // bought token → None even when conditions hit (different token)
    let bought = json!({"token": "0xBuy", "symbol": "B", "status": "bought"});
    assert!(svc
        .evaluate(&bought, &factors, 1000.0, trend, &ids, &clock)
        .is_none());

    assert!(validate_observation_row(&sig).is_ok());
    let mut bad = sig.clone();
    bad.token_symbol = Value::Null;
    let err = validate_observation_row(&bad).unwrap_err();
    assert!(err.starts_with("观察信号行校验失败:"));
    assert!(err.contains("tokenSymbol is required"));
}
