//! M5 B-LIVE-1 residual: live engine FA roster initialization parity.
//!
//! JS live `FourMemeWssTradingEngine._initializeDataSources` step 3.1 loads
//! smart_bot/sniper (DB) + the static `config/rosters` files into the shared
//! FA. The Rust live wiring previously loaded neither, leaving famous/smart/
//! sybil/notorious/machine/gmgnProfiled/cheatCrew/copy factors at 0/null and
//! inflating holdersExSybil. This test drives `LiveFaRosterLoader` against the
//! repository roster files with a zero-network PostgREST transport.

use std::cell::RefCell;
use std::rc::Rc;
use std::sync::{Arc, Mutex};

use serde_json::json;

use richer_cli::engine_rosters::LiveFaRosterLoader;
use richer_engine::r#abstract::live::adapters::prod::{
    HttpRequest, PostgrestStore, RawHttpResponse, RawHttpTransport, SupabaseConfig,
};
use richer_engine::traits::{FaRosterLoader, RecordingLogger};
use richer_fa::{FaConfig, FactorAggregator, SharedFaState};

struct EmptyRowsTransport {
    requests: Arc<Mutex<Vec<HttpRequest>>>,
}

impl RawHttpTransport for EmptyRowsTransport {
    fn request(&mut self, req: &HttpRequest) -> Result<RawHttpResponse, String> {
        self.requests.lock().unwrap().push(req.clone());
        Ok(RawHttpResponse {
            status: 200,
            headers: vec![],
            body: b"[]".to_vec(),
        })
    }
}

fn make_fa() -> FactorAggregator {
    let cfg = FaConfig::from_json(&json!({
        "fourmemeWs": {},
        "maintainClassifierTracks": false
    }));
    FactorAggregator::new(cfg, Arc::new(Mutex::new(SharedFaState::default())))
}

#[test]
fn live_fa_roster_loader_populates_all_rosters_from_repo_files() {
    let roster_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../config/rosters");
    assert!(roster_dir.is_dir(), "repo config/rosters exists: {roster_dir:?}");

    let requests = Arc::new(Mutex::new(Vec::new()));
    let store = PostgrestStore::new(
        SupabaseConfig {
            url: "http://127.0.0.1:1".to_string(),
            service_key: "svc-test".to_string(),
        },
        Box::new(EmptyRowsTransport {
            requests: requests.clone(),
        }),
    );
    let fa = Rc::new(RefCell::new(make_fa()));
    let logger = Rc::new(RecordingLogger::new());
    let loader = LiveFaRosterLoader {
        store,
        fa: fa.clone(),
        logger: logger.clone(),
    };
    loader.load_rosters(
        roster_dir.to_str().unwrap(),
        &json!({"factorParams": {}}),
        Some("exp-live"),
    );

    let shared = fa.borrow().shared_handle();
    let g = shared.lock().unwrap();
    // 9 file rosters (all shipped in repo config/rosters, non-empty).
    assert!(g.copy_wallets.as_ref().map(|s| s.len()).unwrap_or(0) > 0, "copy roster");
    assert!(g.famous_copy_wallets.as_ref().map(|s| s.len()).unwrap_or(0) > 0, "famous");
    assert!(g
        .famous_behavior_groups
        .as_ref()
        .map(|m| m.len())
        .unwrap_or(0)
        > 0, "famous behavior groups");
    assert!(g.notorious_wallets.as_ref().map(|s| s.len()).unwrap_or(0) > 0, "notorious");
    assert!(g.smart_money_wallets.as_ref().map(|s| s.len()).unwrap_or(0) > 0, "smart money");
    assert!(g.machine_wallets.as_ref().map(|s| s.len()).unwrap_or(0) > 0, "machine");
    assert!(g.sybil_cluster_wallets.as_ref().map(|s| s.len()).unwrap_or(0) > 0, "sybil");
    assert!(g.cheat_crew_wallets.as_ref().map(|s| s.len()).unwrap_or(0) > 0, "cheat crew");
    assert!(g
        .gmgn_profiled_wallets
        .as_ref()
        .map(|s| s.len())
        .unwrap_or(0)
        > 0, "gmgn profiled");
    // DB rosters fail-open on the empty fake response but are still installed
    // (Some(empty)) and queried against the wallets table.
    assert!(g.smart_bot_wallets.is_some(), "smart_bot loaded (fail-open empty)");
    assert!(g.sniper_wallets.is_some(), "sniper loaded (fail-open empty)");
    drop(g);

    let reqs = requests.lock().unwrap();
    assert_eq!(reqs.len(), 2, "two wallets roster DB pagination queries");
    assert!(reqs.iter().all(|r| r.url.contains("/rest/v1/wallets")));
    drop(reqs);
    assert!(
        logger.contains_message("加载极著名钱包名单"),
        "buffered roster info logs replayed: {:?}",
        logger.messages()
    );
    assert!(logger.contains_message("加载 sybil 大簇名单"));
}

#[test]
fn live_fa_roster_loader_missing_dir_is_fail_open_tamper() {
    // Tamper/negative: with a missing roster directory the loader must not
    // panic; fail-open file semantics leave famous/sybil as Some(empty) (the
    // exact pre-fix observable symptom) while other roster loads warn.
    let store = PostgrestStore::new(
        SupabaseConfig {
            url: "http://127.0.0.1:1".to_string(),
            service_key: "svc-test".to_string(),
        },
        Box::new(EmptyRowsTransport {
            requests: Arc::new(Mutex::new(Vec::new())),
        }),
    );
    let fa = Rc::new(RefCell::new(make_fa()));
    let logger = Rc::new(RecordingLogger::new());
    let loader = LiveFaRosterLoader {
        store,
        fa: fa.clone(),
        logger: logger.clone(),
    };
    loader.load_rosters(
        "/nonexistent/rosters-dir-for-test",
        &json!({}),
        Some("exp-live"),
    );
    let shared = fa.borrow().shared_handle();
    let g = shared.lock().unwrap();
    assert_eq!(
        g.famous_copy_wallets.as_ref().map(|s| s.len()),
        Some(0),
        "missing file -> Some(empty) fail-open"
    );
    assert_eq!(
        g.sybil_cluster_wallets.as_ref().map(|s| s.len()),
        Some(0)
    );
    // Copy roster is fail-closed (None) when missing.
    assert!(g.copy_wallets.is_none());
    drop(g);
    assert!(logger.contains_message("跟单簇名单加载失败"));
}

#[test]
fn live_fa_roster_loader_makes_roster_factors_nonzero() {
    use richer_fa::types::{FaTick, ProcessOptions, TokenInfo};

    let roster_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../config/rosters");
    let read_first = |file: &str, extract: &dyn Fn(&serde_json::Value) -> Option<String>| -> String {
        let v: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(roster_dir.join(file)).unwrap()).unwrap();
        extract(&v).expect("wallet in roster file").to_lowercase()
    };
    let famous = read_first("famous-copy-wallets.json", &|v| {
        v.get("wallets")?.as_array()?.first()?.as_str().map(|s| s.to_string())
    });
    let smart = read_first("smartmoney-accum.json", &|v| {
        v.get("sources")?
            .get("smartmoney")?
            .as_object()?
            .keys()
            .next()
            .cloned()
    });
    let machine = read_first("machine-wallets.json", &|v| {
        v.get("wallets")?.as_array()?.first()?.as_str().map(|s| s.to_string())
    });
    let sybil = read_first("sybil-clusters.json", &|v| {
        v.get("wallets")?.as_array()?.first()?.as_str().map(|s| s.to_string())
    });
    let notorious = read_first("notorious-wallets.json", &|v| {
        v.get("wallets")?.as_array()?.first()?.as_str().map(|s| s.to_string())
    });
    let gmgn = read_first("gmgn-profiled-wallets.json", &|v| {
        v.get("wallets")?.as_array()?.first()?.get("address")?.as_str().map(|s| s.to_string())
    });
    let cheat = read_first("cheat-crew-wallets.json", &|v| {
        v.get("wallets")?.as_array()?.first()?.get("address")?.as_str().map(|s| s.to_string())
    });

    let store = PostgrestStore::new(
        SupabaseConfig {
            url: "http://127.0.0.1:1".to_string(),
            service_key: "svc-test".to_string(),
        },
        Box::new(EmptyRowsTransport {
            requests: Arc::new(Mutex::new(Vec::new())),
        }),
    );
    let fa = Rc::new(RefCell::new(make_fa()));
    let logger = Rc::new(RecordingLogger::new());
    let loader = LiveFaRosterLoader {
        store,
        fa: fa.clone(),
        logger,
    };
    loader.load_rosters(
        roster_dir.to_str().unwrap(),
        &json!({"factorParams": {}}),
        Some("exp-live"),
    );

    let token = "0x0000000000000000000000000000000000000301";
    let t0 = 1_700_000_000_000.0_f64;
    {
        let mut f = fa.borrow_mut();
        f.register_token(
            token,
            &TokenInfo {
                created_at_ms: Some(t0),
                total_supply: Some(1_000_000_000.0),
                name: Some("T".into()),
                symbol: Some("T".into()),
                creator_address: Some("0x1111111111111111111111111111111111111111".into()),
                create_tx_hash: Some("0xcreate".into()),
                platform: Some("flap".into()),
                launch_price_bnb: None,
                graduation_threshold_bnb: None,
            },
            t0,
        );
        for (i, wallet) in [&famous, &smart, &machine, &sybil, &notorious, &gmgn, &cheat]
            .iter()
            .enumerate()
        {
            let tick = FaTick::from_json(&json!({
                "token_address": token,
                "trade_type": "buy",
                "trader_address": wallet,
                "sender_address": wallet,
                "price_bnb": 1e-5,
                "bnb_amount": 0.5,
                "token_amount": 1_000_000.0,
                "block_number": 100 + i as i64,
                "timestamp": t0 + 1000.0 + i as f64 * 10.0,
                "tx_hash": format!("0xtx{i}"),
                "log_index": i as i64,
                "platform": "flap"
            }));
            let _ = f.process_tick(&tick, ProcessOptions::default());
        }
    }
    let map = fa
        .borrow_mut()
        .build_factor_map(token, t0 + 2000.0)
        .expect("factor map");
    let num = |k: &str| map.get(k).and_then(|v| v.as_f64()).unwrap_or(-1.0);
    assert!(num("famousLifetimeBuyN") >= 1.0, "famousLifetimeBuyN");
    assert!(num("famousBuySharePct") > 0.0, "famousBuySharePct");
    assert!(num("famousCopyWalletCircPct") > 0.0, "famousCopyWalletCircPct");
    assert!(num("smartLifetimeBuyN") >= 1.0, "smartLifetimeBuyN");
    assert!(num("machineNetBuy180") > 0.0, "machineNetBuy180");
    assert!(num("sybilClusterHolderCircPct") > 0.0, "sybilClusterHolderCircPct");
    assert!(num("notoriousWalletCircPct") > 0.0, "notoriousWalletCircPct");
    assert!(num("gmgnProfiledBuyerPct") > 0.0, "gmgnProfiledBuyerPct");
    assert!(num("cheatCrewBuyBnb") > 0.0, "cheatCrewBuyBnb");

    // Tamper反证: identical ticks on an FA with NO roster loader keep every
    // roster-derived factor at 0 (the pre-fix live symptom).
    let fa_plain = Rc::new(RefCell::new(make_fa()));
    {
        let mut f = fa_plain.borrow_mut();
        f.register_token(
            token,
            &TokenInfo {
                created_at_ms: Some(t0),
                total_supply: Some(1_000_000_000.0),
                name: Some("T".into()),
                symbol: Some("T".into()),
                creator_address: Some("0x1111111111111111111111111111111111111111".into()),
                create_tx_hash: Some("0xcreate".into()),
                platform: Some("flap".into()),
                launch_price_bnb: None,
                graduation_threshold_bnb: None,
            },
            t0,
        );
        for (i, wallet) in [&famous, &smart, &machine, &sybil, &notorious, &gmgn, &cheat]
            .iter()
            .enumerate()
        {
            let tick = FaTick::from_json(&json!({
                "token_address": token,
                "trade_type": "buy",
                "trader_address": wallet,
                "sender_address": wallet,
                "price_bnb": 1e-5,
                "bnb_amount": 0.5,
                "token_amount": 1_000_000.0,
                "block_number": 100 + i as i64,
                "timestamp": t0 + 1000.0 + i as f64 * 10.0,
                "tx_hash": format!("0xtx{i}"),
                "log_index": i as i64,
                "platform": "flap"
            }));
            let _ = f.process_tick(&tick, ProcessOptions::default());
        }
    }
    let plain = fa_plain
        .borrow_mut()
        .build_factor_map(token, t0 + 2000.0)
        .expect("factor map");
    let pnum = |k: &str| plain.get(k).and_then(|v| v.as_f64()).unwrap_or(-1.0);
    assert_eq!(pnum("famousLifetimeBuyN"), 0.0, "tamper famous");
    assert_eq!(pnum("famousBuySharePct"), 0.0, "tamper famous share");
    assert_eq!(pnum("smartLifetimeBuyN"), 0.0, "tamper smart");
    assert_eq!(pnum("machineNetBuy180"), 0.0, "tamper machine");
    assert_eq!(pnum("sybilClusterHolderCircPct"), 0.0, "tamper sybil");
    assert_eq!(pnum("notoriousWalletCircPct"), 0.0, "tamper notorious");
    assert_eq!(pnum("gmgnProfiledBuyerPct"), 0.0, "tamper gmgn");
    assert_eq!(pnum("cheatCrewBuyBnb"), 0.0, "tamper cheat");
}
