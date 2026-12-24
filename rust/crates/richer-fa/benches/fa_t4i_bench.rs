//! M1-T4i Rust hot-path benchmark (harness=false, offline, zero DB/network).
//!
//! Fixed deterministic state (120 ticks, 7 wallets, full rosters) mirroring
//! `benches/fa_t4i_js_bench.cjs`. Prints median/p95 microseconds for:
//!   - full build_factor_map (490-key rich state)
//!   - trigger fast list (176 keys, subset fast path)
//!   - cheap list (108 requested -> 110 emitted)
//!   - 8-key subset
//!   - full build vs FactorMap clone / JSON parse reference ratios
//!
//! Run:
//!   node rust/crates/richer-fa/benches/fa_t4i_js_bench.cjs
//!   cargo bench --manifest-path rust/Cargo.toml -p richer-fa --bench fa_t4i_bench --offline

use std::sync::{Arc, Mutex};
use std::time::Instant;

use richer_fa::types::{FactorMap, FactorValue};
use richer_fa::{
    FaConfig, FaTick, FactorAggregator, ProcessOptions, SharedFaState, TokenInfo,
    SUBSET_FAST_KEYS, TRIGGER_CHEAP_KEYS,
};
use serde_json::json;

const T0: f64 = 1_700_000_000_000.0;

fn tick(token: &str, is_buy: bool, wallet: &str, price: f64, bnb: f64, ts: f64, blk: i64, li: i64) -> FaTick {
    FaTick::from_json(&json!({
        "token_address": token,
        "trade_type": if is_buy { "buy" } else { "sell" },
        "trader_address": wallet,
        "sender_address": wallet,
        "price_bnb": price,
        "price_usd": price * 600.0,
        "bnb_amount": bnb,
        "token_amount": 100000.0 + (li as f64) * 1000.0,
        "offers": 0.0,
        "funds_bnb": 0.0,
        "block_number": blk,
        "timestamp": ts,
        "tx_hash": format!("0x{}{}", token.trim_start_matches("0x"), li),
        "log_index": li,
        "price_outlier": false
    }))
}

fn build_rich() -> FactorAggregator {
    let shared = Arc::new(Mutex::new(SharedFaState::default()));
    {
        let mut g = shared.lock().unwrap();
        let w = |i: usize| format!("0xa{:x}", i);
        g.set_fresh_wallet_profiles_values(Some(vec![(w(0), 0.8), (w(1), 0.0), (w(2), 0.0)]));
        g.set_sybil_clusters_for_test(Some(vec![w(2), w(3)]));
        g.set_smart_bot_wallets_for_test(Some(vec![w(0), w(1)]));
        g.set_sniper_wallets_for_test(Some(vec![w(2)]));
        g.set_copy_wallets_for_test(Some(vec![w(1), w(3)]));
        g.set_famous_copy_wallets_for_test(Some(vec![w(0), w(1), w(2), w(3)]));
        g.set_notorious_wallets_for_test(Some(vec![w(4)]));
        g.set_smart_money_wallets_for_test(Some(vec![w(0), w(5)]));
        g.set_machine_wallets_for_test(Some(vec![w(6)]));
        g.set_cheat_crew_wallets_for_test(Some(vec![w(5), w(6)]));
        g.set_famous_behavior_groups_for_test(Some(vec![
            (w(0), "scalper".to_string()),
            (w(1), "swing".to_string()),
            (w(2), "holder".to_string()),
            (w(3), "partial".to_string()),
        ]));
    }
    let cfg = FaConfig::from_json(&json!({
        "fourmemeWs": {"maxTrackedTokens": 400, "factorParams": {}},
        "maintainClassifierTracks": true,
        "ignoreLaunchPriceBnb": false,
        "flapP0CachePath": null
    }));
    let mut fa = FactorAggregator::new_simple(cfg, shared);
    let token = "0xrich";
    fa.register_token(
        token,
        &TokenInfo {
            created_at_ms: Some(T0),
            total_supply: Some(1_000_000_000.0),
            platform: Some("fourmeme".to_string()),
            launch_price_bnb: Some(4.496173469e-9),
            ..Default::default()
        },
        T0,
    );
    let wallets = ["0xa0", "0xa1", "0xa2", "0xa3", "0xa4", "0xa5", "0xa6"];
    let mut prev_price = 5e-9f64;
    for i in 0..120usize {
        let wallet = wallets[i % wallets.len()];
        let is_buy = !(i % 5 == 3 || i % 11 == 7);
        let base = 5e-9 * (1.0 + (((i * 7) % 31) as f64) * 0.01);
        let price = prev_price * 0.95 + base * 0.05;
        prev_price = price;
        let bnb = 0.01 + ((i % 6) as f64) * 0.01;
        let blk = 100 + (i / 2) as i64;
        let ts = T0 + 1000.0 + (i as f64) * 1000.0;
        let t = tick(token, is_buy, wallet, price, bnb, ts, blk, i as i64);
        fa.process_tick(
            &t,
            ProcessOptions {
                emit_factors: false,
                defer_wallet: false,
            },
        )
        .unwrap();
    }
    fa
}

fn median_us(mut v: Vec<f64>) -> (f64, f64, f64) {
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let n = v.len();
    let mean = v.iter().sum::<f64>() / n as f64;
    let median = if n % 2 == 1 {
        v[n / 2]
    } else {
        (v[n / 2 - 1] + v[n / 2]) / 2.0
    };
    let p95 = v[((n as f64 * 0.95) as usize).min(n - 1)];
    (mean, median, p95)
}

fn bench<F: FnMut()>(label: &str, warmup: usize, iters: usize, mut f: F) -> f64 {
    for _ in 0..warmup {
        f();
    }
    let mut samples = Vec::with_capacity(iters);
    for _ in 0..iters {
        let t = Instant::now();
        f();
        samples.push(t.elapsed().as_nanos() as f64 / 1000.0);
    }
    let (mean, median, p95) = median_us(samples);
    println!(
        "{:<28} mean={:>9.2}us median={:>9.2}us p95={:>9.2}us (warmup={}, N={})",
        label, mean, median, p95, warmup, iters
    );
    median
}

fn main() {
    let token = "0xrich";
    let now = T0 + 1000.0 + 120.0 * 1000.0 + 5000.0;
    let mut fa = build_rich();
    let full = fa.build_factor_map(token, now).expect("full map");
    println!(
        "state: 120 ticks, full keys={} env={}/{}",
        full.len(),
        std::env::consts::OS,
        std::env::consts::ARCH
    );

    let fast_req: Vec<String> = SUBSET_FAST_KEYS.iter().map(|s| (*s).to_string()).collect();
    let cheap_req: Vec<String> = TRIGGER_CHEAP_KEYS.iter().map(|s| (*s).to_string()).collect();
    let small_req: Vec<String> = [
        "age",
        "tokenAgeSec",
        "currentPriceBnb",
        "marketCap",
        "tradesPerSecSinceLaunch",
        "actTotalBnb30s",
        "chg5Pct",
        "max10sDropPct",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();

    let full_med = bench("full build_factor_map", 200, 1000, || {
        let _ = fa.build_factor_map(token, now);
    });
    let fast_med = bench("trigger fast(176)", 500, 3000, || {
        let _ = fa.build_trigger_factor_map(token, now, Some(&fast_req));
    });
    let cheap_med = bench("trigger cheap(108->110)", 500, 3000, || {
        let _ = fa.build_trigger_factor_map(token, now, Some(&cheap_req));
    });
    let small_med = bench("trigger subset(8)", 1000, 5000, || {
        let _ = fa.build_trigger_factor_map(token, now, Some(&small_req));
    });

    // Structural reference ratios (A2 analogue): full build / FactorMap clone
    // and full build / serde_json parse of the same 490-key map.
    let clone_src = full.clone();
    let clone_med = bench("FactorMap clone ref", 500, 3000, || {
        let c: FactorMap = clone_src.clone();
        std::hint::black_box(c);
    });
    let json_text = serde_json::to_string(&full.to_json()).expect("serialize");
    let parse_med = bench("serde_json parse ref", 500, 3000, || {
        let v: serde_json::Value = serde_json::from_str(&json_text).expect("parse");
        std::hint::black_box(v);
    });
    // Keep FactorValue referenced (type-level check).
    let _ = FactorValue::Null;

    println!(
        "ratios: fast/full={:.2}x cheap/full={:.2}x small/full={:.2}x | full/clone={:.2} full/parse={:.2}",
        full_med / fast_med,
        full_med / cheap_med,
        full_med / small_med,
        full_med / clone_med,
        full_med / parse_med
    );
    println!(
        "subsection speedups vs full: fast {:.2}x, cheap {:.2}x, small {:.2}x",
        full_med / fast_med,
        full_med / cheap_med,
        full_med / small_med
    );
}
