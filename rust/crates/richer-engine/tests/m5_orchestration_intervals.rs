//! M5 orchestration intervals & timer dispatch (§2.4 `_runMainLoop`,
//! §6.6 scan drivers, §6.8 external retry).

mod m5_orchestration_support;

use m5_orchestration_support::*;
use richer_core::timer::FiredTimer;
use serde_json::json;

fn pending_tokens(w: &World) -> Vec<(String, f64)> {
    w.scheduler
        .0
        .borrow()
        .pending()
        .iter()
        .map(|t| (t.token.clone(), t.due_ms - w.clock.now()))
        .collect()
}

fn interval_delay(w: &World, name: &str) -> Option<f64> {
    let token = format!("interval:{name}");
    pending_tokens(w)
        .into_iter()
        .find(|(t, _)| *t == token)
        .map(|(_, due)| due)
}

#[test]
fn second_level_drivers_registered_only_when_pack_enables_them() {
    // plain pack: none of the 1s drivers
    let mut plain = World::virtual_default();
    plain.init_simple().unwrap();
    for name in ["stalledSellLegs", "burstCooldown", "premiseExit"] {
        assert!(!plain.engine.intervals.contains_key(name), "unexpected {name}");
    }

    // stall leg + burstCooldown {} → both registered at initialize with 1000ms
    let pack = json!({
        "id": "pack-drivers",
        "name": "drivers",
        "version": 1,
        "definition": {
            "buyLegs": [{"condition": "tokenAgeSec >= 3"}],
            "sellLegs": [{
                "condition": "idleSecSinceLastSubstantialTick >= 55",
                "priority": 0,
                "cards": "all",
                "bypassDebounce": true,
                "cooldownSec": 10
            }],
            "burstCooldown": {}
        }
    });
    let mut w = World::virtual_default();
    w.init(pack, json!({"tradeAmount": 0.1})).unwrap();
    assert!(w.engine.intervals.contains_key("stalledSellLegs"));
    assert!(w.engine.intervals.contains_key("burstCooldown"));
    assert!(!w.engine.intervals.contains_key("premiseExit"));
    assert_eq!(interval_delay(&w, "stalledSellLegs"), Some(1000.0));
    assert_eq!(interval_delay(&w, "burstCooldown"), Some(1000.0));
}

#[test]
fn run_main_loop_default_interval_set_and_delays() {
    let mut w = World::virtual_default();
    w.init_simple().unwrap();
    assert!(w.engine.intervals.is_empty(), "intervals only registered on start");
    w.engine.start().unwrap();

    let mut names: Vec<String> = w.engine.intervals.keys().cloned().collect();
    names.sort();
    assert_eq!(
        names,
        vec![
            "manualTrade",
            "marketRegime",
            "portfolioSnapshot",
            "prune",
            "stats",
            "stopLossScan",
            "wssDownGuard",
        ]
    );
    assert_eq!(interval_delay(&w, "manualTrade"), Some(2000.0));
    assert_eq!(interval_delay(&w, "portfolioSnapshot"), Some(30_000.0));
    assert_eq!(interval_delay(&w, "stats"), Some(1_800_000.0));
    assert_eq!(interval_delay(&w, "wssDownGuard"), Some(60_000.0));
    assert_eq!(interval_delay(&w, "prune"), Some(300_000.0));
    assert_eq!(interval_delay(&w, "marketRegime"), Some(60_000.0));
    assert_eq!(interval_delay(&w, "stopLossScan"), Some(30_000.0));
    assert!(!w.engine.intervals.contains_key("externalMarketRetry"));
}

#[test]
fn zero_ws_intervals_disable_snapshot_and_prune_but_stats_still_registered() {
    let mut w = World::virtual_default();
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(
        pack,
        json!({
            "tradeAmount": 0.1,
            "strategiesConfig": {"stats": {"enabled": false, "interval": 12345}},
            "fourmemeWs": {"portfolioSnapshotIntervalMs": 0, "pruneIntervalMs": 0}
        }),
    )
    .unwrap();
    w.engine.start().unwrap();
    assert!(!w.engine.intervals.contains_key("portfolioSnapshot"));
    assert!(!w.engine.intervals.contains_key("prune"));
    // stats registered regardless; enabled flag gates execution only
    assert_eq!(interval_delay(&w, "stats"), Some(12345.0));
    assert!(!w.engine.stats_enabled);
}

#[test]
fn stop_loss_scan_interval_uses_stop_loss_scan_interval_or_sell_scan_interval() {
    let mut w = World::virtual_default();
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(
        pack.clone(),
        json!({
            "tradeAmount": 0.1,
            "stopLoss": {"timeStopMinutes": 5, "scanIntervalSec": 12}
        }),
    )
    .unwrap();
    w.engine.start().unwrap();
    assert_eq!(interval_delay(&w, "stopLossScan"), Some(12_000.0));

    let mut w2 = World::virtual_default();
    w2.init(pack, json!({"tradeAmount": 0.1, "sellScanIntervalSec": 7}))
        .unwrap();
    w2.engine.start().unwrap();
    assert_eq!(interval_delay(&w2, "stopLossScan"), Some(7_000.0));
}

#[test]
fn external_market_retry_registered_when_degraded_or_watcher_present() {
    // degraded uses configured retry ms (>=1000)
    let mut w = World::virtual_default();
    w.init_simple().unwrap();
    w.engine.external_market_degraded = true;
    w.engine.external_market_retry_ms = 2500.0;
    w.engine.start().unwrap();
    assert_eq!(interval_delay(&w, "externalMarketRetry"), Some(2500.0));

    // sub-1000 retry falls back to 15000
    let mut w2 = World::virtual_default();
    w2.init_simple().unwrap();
    w2.engine.external_market_degraded = true;
    w2.engine.external_market_retry_ms = 500.0;
    w2.engine.start().unwrap();
    assert_eq!(interval_delay(&w2, "externalMarketRetry"), Some(15_000.0));

    // watcher present in normal state registers too (DIV-M4-001)
    let mut w3 = World::new(WorldOpts {
        with_external: true,
        ..WorldOpts::default()
    });
    w3.init_simple().unwrap();
    w3.engine.external_market_retry_ms = 4000.0;
    w3.engine.start().unwrap();
    assert_eq!(interval_delay(&w3, "externalMarketRetry"), Some(4000.0));
}

#[test]
fn interval_fire_rearms_with_same_delay_and_stale_handle_is_ignored() {
    let mut w = World::virtual_default();
    w.init_simple().unwrap();
    w.engine.start().unwrap();
    let old_handle = *w.engine.intervals.get("portfolioSnapshot").unwrap();
    w.clock.set(w.clock.now() + 30_000.0);
    w.scheduler.advance_clock(w.clock.now());
    let fired = w.fire_next_timer().expect("interval timer due");
    // first due token is portfolioSnapshot or stopLossScan (same due); loop until snapshot
    let mut fired = fired;
    let mut saw_snapshot = w.engine.loop_count == 1;
    while !saw_snapshot {
        fired = w.fire_next_timer().expect("next timer due");
        saw_snapshot = w.engine.loop_count == 1;
    }
    let new_handle = *w.engine.intervals.get("portfolioSnapshot").unwrap();
    assert_ne!(new_handle, old_handle);
    assert_eq!(interval_delay(&w, "portfolioSnapshot"), Some(30_000.0));

    // replaying the old handle is a no-op: no loop count increment, no re-arm
    let stale = FiredTimer {
        handle: old_handle,
        token: "interval:portfolioSnapshot".into(),
        kind: fired.kind,
        fired_at: w.clock.now(),
    };
    w.engine.on_engine_timer(&stale);
    assert_eq!(w.engine.loop_count, 1);
    assert_eq!(
        *w.engine.intervals.get("portfolioSnapshot").unwrap(),
        new_handle
    );

    // stop clears re-armed timer and task map
    w.engine.stop();
    assert!(w.engine.intervals.is_empty());
    assert!(w.engine.engine_tasks.is_empty());
    assert!(w.scheduler.cleared().iter().any(|t| *t == new_handle));
}

#[test]
fn unknown_interval_callback_noop_and_rearms() {
    let mut w = World::virtual_default();
    w.init_simple().unwrap();
    w.engine.start().unwrap();
    let h = w.engine.register_interval("customNoop", 2000.0);
    // re-registering same name clears the old handle
    let h2 = w.engine.register_interval("customNoop", 3000.0);
    assert_ne!(h, h2);
    assert!(w.scheduler.cleared().iter().any(|t| *t == h));
    assert_eq!(interval_delay(&w, "customNoop"), Some(3000.0));
    w.advance_and_fire(3000.0);
    let h3 = *w.engine.intervals.get("customNoop").unwrap();
    assert_ne!(h3, h2);
    assert_eq!(interval_delay(&w, "customNoop"), Some(3000.0));
}
