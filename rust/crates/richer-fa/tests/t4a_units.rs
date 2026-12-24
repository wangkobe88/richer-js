//! Focused M1-T4a unit tests: lifecycle exactness, special boundaries, key
//! list hashes and zero-network cache behavior (spec §11.2/§11.5–§11.9).

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use indexmap::IndexSet;
use richer_core::jsnum::{number_to_string, JsValue};
use richer_core::launch_price::{FLAP_LAUNCH_PRICE_BNB, FOURMEME_LAUNCH_PRICE_BNB};
use richer_fa::encode::patch_state_field;
use richer_fa::flap_p0::{
    fit_flap_p0_pure, fit_flap_p0_with_cache, flap_p0_fingerprint_hex,
    flap_p0_fingerprint_text_ticks, js_dirname, load_flap_p0_cache, sha1_hex,
};
use richer_fa::shared::SharedFaState;
use richer_fa::state::TokenState;
use richer_fa::types::{
    EventTick, FactorMap, FactorValue, FaTick, ProcessOptions, TokenInfo, T4A_KEYS,
    GRADUAL_KEYS,
};
use richer_fa::{
    FactorAggregator, FlapFitTick,
};
use serde_json::{json, Value};

static TMP_SEQ: AtomicUsize = AtomicUsize::new(0);

struct TempDir {
    path: PathBuf,
}
impl TempDir {
    fn new() -> Self {
        let n = TMP_SEQ.fetch_add(1, Ordering::SeqCst);
        let path = std::env::temp_dir().join(format!(
            "fa-t4a-unit-{}-{}",
            std::process::id(),
            n
        ));
        let _ = fs::create_dir_all(&path);
        Self { path }
    }
    fn join(&self, rel: &str) -> PathBuf {
        self.path.join(rel)
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

struct CaptureLogger {
    warns: Rc<RefCell<Vec<String>>>,
}
impl richer_fa::FaLogger for CaptureLogger {
    fn warn(&self, message: &str) {
        self.warns.borrow_mut().push(message.to_string());
    }
}

fn make_fa(cfg: richer_fa::FaConfig) -> FactorAggregator {
    let shared = Arc::new(Mutex::new(SharedFaState::default()));
    FactorAggregator::new_simple(cfg, shared)
}

fn make_fa_logger(
    cfg: richer_fa::FaConfig,
    warns: Rc<RefCell<Vec<String>>>,
) -> FactorAggregator {
    let shared = Arc::new(Mutex::new(SharedFaState::default()));
    FactorAggregator::with_logger(
        cfg,
        shared,
        Some(Box::new(CaptureLogger { warns })),
    )
}

fn num(map: &FactorMap, key: &str) -> f64 {
    match map.get(key) {
        Some(FactorValue::Number(x)) => *x,
        other => panic!("factor {} not number: {:?}", key, other),
    }
}

fn tick(token: &str, trade: &str, ts: f64, price: f64) -> FaTick {
    FaTick {
        token_address: token.to_string(),
        trade_type: Some(JsValue::Str(trade.to_string())),
        trader_address: Some("0xtrader".to_string()),
        sender_address: Some("0xwallet".to_string()),
        price_bnb: price,
        price_usd: Some(price * 600.0),
        bnb_amount: 0.01,
        token_amount: 1000.0,
        offers: None,
        funds_bnb: None,
        block_number: Some(100),
        timestamp: Some(ts),
        tx_hash: Some(format!("0x{}", ts)),
        log_index: Some(1),
        platform: None,
        quote_token: None,
        price_outlier: None,
        price_accepted: None,
        vt: None,
    }
}

// ─────────────── SHA-256 test helper ───────────────

fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let ml = (data.len() as u64).wrapping_mul(8);
    let mut msg = data.to_vec();
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&ml.to_be_bytes());
    for chunk in msg.chunks(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[4 * i],
                chunk[4 * i + 1],
                chunk[4 * i + 2],
                chunk[4 * i + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let (mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh) =
            (h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7]);
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }
    h.iter().map(|x| format!("{:08x}", x)).collect()
}

#[test]
fn factor_param_defaults_are_exact_and_56() {
    let d = richer_fa::FactorParams::defaults_map();
    assert_eq!(d.len(), 56);
    let expected: BTreeMap<&str, f64> = [
        ("minPriceUpdateBnb", 0.002),
        ("firstBlockWindowMs", 3000.0),
        ("trendWindowMs", 30000.0),
        ("trendMinReliableTicks", 5.0),
        ("trendAbsMinTicks", 3.0),
        ("crashSpeedWindowMs", 10000.0),
        ("crashSpeedMinDtMs", 3000.0),
        ("flexFallSwingPct", 8.0),
        ("bigHolderMinCumBuyBnb", 1.0),
        ("secRsiMaxBars", 60.0),
        ("marketCohortWinMs", 2400000.0),
        ("marketMatureMs", 600000.0),
        ("marketMinCohort", 30.0),
        ("clsFirstWindowMs", 9000.0),
        ("clsBigTickBnb", 0.05),
        ("clsTicksWindowMs", 60000.0),
        ("clsTicksMaxPerToken", 1500.0),
        ("smartBotMinBuyBnb", 0.02),
        ("graduationAnchorBnb", 72.0),
        ("graduationFundsBnb", 15.99808481559237),
        ("graduationBuyKeep", 0.98),
        ("graduationSellTake", 1.0204),
        ("bar5mRsiMaxBars", 30.0),
        ("riseMinTicks", 8.0),
        ("riseMinElapsedMin", 0.1),
        ("activityWinMs", 10000.0),
        ("activityWinLongMs", 360000.0),
        ("machineFlowWinMs", 180000.0),
        ("machineFlowMarginMs", 60000.0),
        ("famousBigBuyBnb", 0.09),
        ("bigBuyerCohortMinBnb", 0.19),
        ("famousSellWinMs", 60000.0),
        ("smartBigBuyBnb", 0.02),
        ("smartSellWinMs", 60000.0),
        ("smartUnwindBigPosBnb", 0.1),
        ("inflowMinFirstBnb", 0.05),
        ("inflowWindowMs", 600000.0),
        ("inflowPriceTol", 0.02),
        ("inflowMaxChainBnb", 5.0),
        ("inflowReadyHoldMs", 60000.0),
        ("inflowMirrorAmtTol", 0.01),
        ("inflowPresenceMinRatio", 0.0),
        ("netBuyWinBlocks", 20.0),
        ("netBuyWinTrades", 20.0),
        ("bundlePumpMinWallets", 5.0),
        ("holderDustBnb", 0.015),
        ("netBuyWinLongTrades", 100.0),
        ("bundleWinMs", 10000.0),
        ("slowDevAvgWinMs", 300000.0),
        ("earlyUniformDustBnb", 0.01),
        ("launchBundleWinMs", 90000.0),
        ("quietThresholdMs", 60000.0),
        ("substantialTickBnb", 0.01),
        ("firstBigBuyerMinBnb", 0.3),
        ("quietExitActiveWinMs", 600000.0),
        ("quietExitTailWinMs", 180000.0),
    ]
    .into_iter()
    .collect();
    assert_eq!(d.len(), expected.len());
    for (k, v) in &expected {
        let got = d.get(k).unwrap_or_else(|| panic!("missing default {}", k));
        assert_eq!(got.to_bits(), v.to_bits(), "default mismatch for {}", k);
    }
}

#[test]
fn t4a_key_lists_hashes_and_probe() {
    assert_eq!(T4A_KEYS.len(), 38);
    assert_eq!(GRADUAL_KEYS.len(), 23);
    let mut sorted = T4A_KEYS.to_vec();
    sorted.sort();
    assert_eq!(
        sha256_hex(sorted.join("\n").as_bytes()),
        "241ae4193ef1fb1c104a6c97b99f105d0b265a8f433208b9add3af69ade605ba"
    );

    let shared = Arc::new(Mutex::new(SharedFaState::default()));
    let mut fa = FactorAggregator::new_simple(richer_fa::FaConfig::default(), shared);
    let keys = fa.get_factor_keys(1_700_000_000_000.0);
    assert_eq!(keys.len(), 38 + 82 + 57 + 23 + 75 + 81 + 36 + 31 + 67);
    for k in T4A_KEYS.iter().chain(GRADUAL_KEYS.iter()) {
        assert!(keys.contains(*k), "probe key missing {}", k);
    }
    assert_eq!(fa.get_pre_filter_skipped(), 0);
    assert!(fa.get_tracked_tokens().is_empty());

    fa.set_pre_filter(Some(vec![richer_fa::AgeRange {
        min_age_minutes: 5.0,
        max_age_minutes: 10.0,
    }]));
    let keys_out = fa.get_factor_keys(1_700_000_000_000.0);
    assert_eq!(keys_out.len(), 23);
    assert_eq!(fa.get_pre_filter_skipped(), 1);

    let shared2 = Arc::new(Mutex::new(SharedFaState::default()));
    let mut fa2 = FactorAggregator::new_simple(richer_fa::FaConfig::default(), shared2);
    fa2.set_pre_filter(Some(vec![richer_fa::AgeRange {
        min_age_minutes: -1.0,
        max_age_minutes: 10.0,
    }]));
    let keys_in = fa2.get_factor_keys(1_700_000_000_000.0);
    assert_eq!(keys_in.len(), 38 + 82 + 57 + 23 + 75 + 81 + 36 + 31 + 67);
    assert_eq!(fa2.get_pre_filter_skipped(), 0);
}

#[test]
fn register_token_field_rules_and_counting() {
    let mut fa = make_fa(richer_fa::FaConfig::default());
    // Empty token address no-op.
    fa.register_token("", &TokenInfo::default(), 1000.0);
    assert_eq!(fa.get_tracked_tokens().len(), 0);
    assert_eq!(fa.stats_ref().tokens_registered, 0);

    let info = TokenInfo {
        created_at_ms: None,
        total_supply: Some(1_000_000_000.0),
        name: Some("N".to_string()),
        symbol: Some("S".to_string()),
        creator_address: Some("0xDEV_UPPER".to_string()),
        create_tx_hash: Some("0xcreate1".to_string()),
        platform: Some("flap".to_string()),
        launch_price_bnb: Some(5e-9),
        graduation_threshold_bnb: Some(12.0),
    };
    fa.register_token("0xT", &info, 2_000.0);
    {
        let st = fa.get_token_state("0xT").expect("state");
        assert!(st.registered);
        assert_eq!(st.created_at_ms, 2_000.0);
        assert_eq!(st.name.as_deref(), Some("N"));
        assert_eq!(st.creator_address.as_deref(), Some("0xDEV_UPPER"));
        assert!(st._dev_wallets.contains("0xdev_upper"));
        assert_eq!(st.launch_price_bnb, 5e-9);
        assert_eq!(st.graduation_threshold_bnb, Some(12.0));
    }
    assert_eq!(fa.stats_ref().tokens_registered, 1);

    // Earlier createdAt overwrites, later does not; empty names do not overwrite.
    let info2 = TokenInfo {
        created_at_ms: Some(1_500.0),
        total_supply: Some(0.0),
        name: Some(String::new()),
        symbol: Some(String::new()),
        creator_address: Some("0xOTHER".to_string()),
        create_tx_hash: Some("0xcreate2".to_string()),
        platform: Some("fourmeme".to_string()),
        launch_price_bnb: Some(6e-9),
        graduation_threshold_bnb: Some(20.0),
    };
    fa.register_token("0xT", &info2, 9_999.0);
    {
        let st = fa.get_token_state("0xT").expect("state");
        assert_eq!(st.created_at_ms, 1_500.0);
        assert_eq!(st.total_supply, 1_000_000_000.0);
        assert_eq!(st.name.as_deref(), Some("N"));
        assert_eq!(st.symbol.as_deref(), Some("S"));
        assert_eq!(st.creator_address.as_deref(), Some("0xOTHER"));
        assert_eq!(st.create_tx_hash.as_deref(), Some("0xcreate1"));
        assert!(st._dev_wallets.contains("0xother"));
        assert_eq!(st.platform.as_deref(), Some("fourmeme"));
        assert_eq!(st.launch_price_bnb, 5e-9);
        assert_eq!(st.graduation_threshold_bnb, Some(12.0));
    }
    assert_eq!(fa.stats_ref().tokens_registered, 2);

    // Later createdAt does not shrink; positive set-once graduation threshold.
    let info3 = TokenInfo {
        created_at_ms: Some(3_000.0),
        total_supply: Some(2_000_000_000.0),
        name: Some("NEW".to_string()),
        graduation_threshold_bnb: Some(50.0),
        ..Default::default()
    };
    fa.register_token("0xT", &info3, 10_000.0);
    {
        let st = fa.get_token_state("0xT").expect("state");
        assert_eq!(st.created_at_ms, 1_500.0);
        assert_eq!(st.total_supply, 2_000_000_000.0);
        assert_eq!(st.name.as_deref(), Some("NEW"));
        assert_eq!(st.graduation_threshold_bnb, Some(12.0));
    }
    assert_eq!(fa.stats_ref().tokens_registered, 3);
    assert_eq!(fa.get_tracked_tokens(), vec!["0xT".to_string()]);
}

#[test]
fn per_token_launch_and_set_launch_price() {
    let mut fa = make_fa(richer_fa::FaConfig::default());
    fa.register_token(
        "0xflap",
        &TokenInfo {
            created_at_ms: Some(1_000.0),
            platform: Some("flap".to_string()),
            ..Default::default()
        },
        1_000.0,
    );
    let launch = fa.per_token_launch(fa.get_token_state("0xflap").expect("state"));
    assert_eq!(launch, Some(FLAP_LAUNCH_PRICE_BNB));
    fa.register_token(
        "0xflap",
        &TokenInfo {
            launch_price_bnb: Some(7.97e-9),
            ..Default::default()
        },
        1_000.0,
    );
    assert_eq!(
        fa.per_token_launch(fa.get_token_state("0xflap").expect("state")),
        Some(7.97e-9)
    );
    fa.register_token(
        "0xfm",
        &TokenInfo {
            created_at_ms: Some(1_000.0),
            platform: Some("fourmeme".to_string()),
            ..Default::default()
        },
        1_000.0,
    );
    assert_eq!(
        fa.per_token_launch(fa.get_token_state("0xfm").expect("state")),
        Some(FOURMEME_LAUNCH_PRICE_BNB)
    );
    fa.register_token(
        "0xunk",
        &TokenInfo {
            created_at_ms: Some(1_000.0),
            ..Default::default()
        },
        1_000.0,
    );
    assert_eq!(
        fa.per_token_launch(fa.get_token_state("0xunk").expect("state")),
        None
    );

    // ignoreLaunchPriceBnb=true ignores state.launchPriceBnb.
    let mut cfg = richer_fa::FaConfig::default();
    cfg.ignore_launch_price_bnb = true;
    let mut fa_ignore = make_fa(cfg);
    fa_ignore.register_token(
        "0xign",
        &TokenInfo {
            created_at_ms: Some(1_000.0),
            platform: Some("flap".to_string()),
            launch_price_bnb: Some(7.97e-9),
            ..Default::default()
        },
        1_000.0,
    );
    assert_eq!(
        fa_ignore.per_token_launch(fa_ignore.get_token_state("0xign").expect("state")),
        Some(FLAP_LAUNCH_PRICE_BNB)
    );

    // setLaunchPriceBnb write-once / invalid no-op.
    fa.set_launch_price_bnb("", 1e-9);
    fa.set_launch_price_bnb("0xmissing", 1e-9);
    assert!(fa.get_token_state("0xmissing").is_none());
    fa.set_launch_price_bnb("0xflap", 8e-9);
    assert_eq!(
        fa.get_token_state("0xflap").expect("state").launch_price_bnb,
        7.97e-9
    );
    fa.set_launch_price_bnb("0xunk", 0.0);
    fa.set_launch_price_bnb("0xunk", -1.0);
    fa.set_launch_price_bnb("0xunk", f64::NAN);
    assert_eq!(fa.get_token_state("0xunk").expect("state").launch_price_bnb, 0.0);
    fa.set_launch_price_bnb("0xunk", 4e-9);
    fa.set_launch_price_bnb("0xunk", 9e-9);
    assert_eq!(fa.get_token_state("0xunk").expect("state").launch_price_bnb, 4e-9);
}

#[test]
fn sha1_dirname_and_flap_p0_cache() {
    assert_eq!(sha1_hex(b""), "da39a3ee5e6b4b0d3255bfef95601890afd80709");
    assert_eq!(
        sha1_hex(b"abc"),
        "a9993e364706816aba3e25717850c26c9cd0d89d"
    );
    assert_eq!(
        sha1_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
        "84983e441c3bd26ebaae4aa1f95129e5e54670f1"
    );
    let dirname_cases = [
        ("//a", "//"),
        ("///a", "//"),
        ("////a", "///"),
        ("/", "/"),
        ("//", "/"),
        ("///", "/"),
        ("a", "."),
        ("a/", "."),
        ("./a", "."),
        ("/a", "/"),
        ("/a/", "/"),
        ("/a//b", "/a/"),
        ("/a/b/", "/a"),
        (".", "."),
        ("..", "."),
        ("a//b", "a/"),
        ("a///b/", "a//"),
        ("__TMP__", "."),
        ("file.txt", "."),
        ("/a/b/c", "/a/b"),
        ("", "."),
    ];
    for (input, expected) in dirname_cases {
        assert_eq!(js_dirname(input), expected, "dirname({:?})", input);
    }

    let ticks = vec![
        FlapFitTick::new(Some("buy"), 0.1, 10_000_000.0, 5e-9),
        FlapFitTick::new(Some("buy"), 0.2, 20_000_000.0, 5.2e-9),
    ];
    let pure = fit_flap_p0_pure(&ticks);
    assert!(pure.is_some());
    let p0 = pure.unwrap_or(f64::NAN);
    assert!(p0 > 0.0);

    let tmp = TempDir::new();
    let cache_path = tmp.join("p0.cache").to_string_lossy().to_string();
    let mut cache = None;
    let first = fit_flap_p0_with_cache(&ticks, Some(&cache_path), &mut cache, None);
    assert_eq!(first.map(f64::to_bits), pure.map(f64::to_bits));
    let text = fs::read_to_string(&cache_path).expect("cache file");
    let fp = flap_p0_fingerprint_hex(&ticks);
    assert_eq!(text, format!("{} {}\n", fp, number_to_string(p0)));
    let cache_entries_len = cache.as_ref().map(|m| m.len()).unwrap_or(0);
    assert_eq!(cache_entries_len, 1);
    // Second call hits cache; file unchanged.
    let second = fit_flap_p0_with_cache(&ticks, Some(&cache_path), &mut cache, None);
    assert_eq!(second.map(f64::to_bits), pure.map(f64::to_bits));
    assert_eq!(fs::read_to_string(&cache_path).expect("cache file"), text);

    // Pre-seeded cache hit returns cached value without rewriting.
    let hit_path = tmp.join("hit.cache").to_string_lossy().to_string();
    let seeded = format!("{} 9.99\n", fp);
    fs::write(&hit_path, &seeded).expect("seed");
    let mut cache2 = None;
    let hit = fit_flap_p0_with_cache(&ticks, Some(&hit_path), &mut cache2, None);
    assert_eq!(hit, Some(9.99));
    assert_eq!(fs::read_to_string(&hit_path).expect("read"), seeded);

    // Empty/single tick return None and do not write.
    assert_eq!(fit_flap_p0_pure(&[]), None);
    assert_eq!(fit_flap_p0_pure(&ticks[..1]), None);
    let empty_path = tmp.join("empty.cache").to_string_lossy().to_string();
    let mut cache3 = None;
    assert_eq!(
        fit_flap_p0_with_cache(&[], Some(&empty_path), &mut cache3, None),
        None
    );
    assert!(!PathBuf::from(&empty_path).exists());

    // Invalid cache lines parsed per JS rules.
    let parse_path = tmp.join("parse.cache").to_string_lossy().to_string();
    let mut content = String::new();
    content.push_str("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 2.5\n");
    content.push_str("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb 5\n"); // len 42 -> skip
    content.push_str("cccccccccccccccccccccccccccccccccccccccc\t5.5\n"); // tab -> skip
    content.push_str("dddddddddddddddddddddddddddddddddddddddd NaN\n");
    content.push_str("eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee 0.0\n");
    content.push_str("ffffffffffffffffffffffffffffffffffffffff 0x10\n");
    content.push_str("gggggggggggggggggggggggggggggggggggggggg Infinity\n");
    content.push_str("hhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhh 2.5\n");
    content.push_str("hhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhh 3.5\n");
    content.push_str("iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii 1e-3\n");
    fs::write(&parse_path, content).expect("write parse");
    let map = load_flap_p0_cache(&parse_path, None);
    assert_eq!(map.len(), 4);
    assert_eq!(map.get("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"), Some(&2.5));
    assert_eq!(map.get("ffffffffffffffffffffffffffffffffffffffff"), Some(&16.0));
    assert_eq!(map.get("hhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhh"), Some(&3.5));
    assert_eq!(map.get("iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii"), Some(&0.001));

    // Write failure warns; cache still set and p0 returned.
    let warns = Rc::new(RefCell::new(Vec::new()));
    let blocker = tmp.join("afile");
    fs::write(&blocker, "not a dir").expect("blocker");
    let bad_path = tmp
        .join("afile")
        .join("p0.cache")
        .to_string_lossy()
        .to_string();
    let mut cfg = richer_fa::FaConfig::default();
    cfg.flap_p0_cache_path = Some(bad_path.clone());
    let mut fa_bad = make_fa_logger(cfg, Rc::clone(&warns));
    let got = fa_bad.fit_flap_p0_ticks(&ticks);
    assert_eq!(got.map(f64::to_bits), pure.map(f64::to_bits));
    assert!(warns.borrow().len() >= 1);
}

#[test]
fn note_graduation_and_graduation_progress() {
    let mut fa = make_fa(richer_fa::FaConfig::default());
    fa.register_token(
        "0xflap",
        &TokenInfo {
            created_at_ms: Some(1_000.0),
            platform: Some("flap".to_string()),
            total_supply: Some(1000.0),
            ..Default::default()
        },
        1_000.0,
    );
    // Buy 10 BNB => pool inflow 9.8 (0.98).
    let mut tk = tick("0xflap", "buy", 2_000.0, 5e-9);
    tk.bnb_amount = 10.0;
    let res = fa
        .process_tick(&tk, ProcessOptions::js_default()).expect("tick")
        .expect("tick");
    assert!(res.price_accepted);
    assert_eq!(fa.get_token_state("0xflap").expect("state").pool_inflow_bnb, 9.8);
    let expected_default = 9.8 / 15.99808481559237;
    let f = fa.build_factor_map("0xflap", 3_000.0).expect("factors");
    assert_eq!(num(&f, "graduationProgress"), expected_default);

    fa.note_graduation(Some("0xflap"), Some(16.2), Some("0xQUOTE_Q"));
    {
        let st = fa.get_token_state("0xflap").expect("state");
        assert!(st.graduated);
    }
    // Same lowercase key write-once; other quote independent; null key separate.
    fa.note_graduation(Some("0xflap"), Some(25.0), Some("0xquote_q"));
    fa.note_graduation(Some("0xflap"), Some(20.0), None);
    fa.note_graduation(Some("0xflap"), Some(30.0), Some(""));
    fa.note_graduation(Some("0xflap"), Some(0.0), Some("0xquote_zero"));
    fa.note_graduation(Some("0xflap"), Some(-1.0), Some("0xquote_neg"));
    fa.note_graduation(Some("0xflap"), None, Some("0xquote_null"));
    assert_eq!(
        fa.grad_funds_thresholds_ref()
            .iter()
            .map(|(k, v)| (k.clone(), *v))
            .collect::<Vec<_>>(),
        vec![
            (Some("0xquote_q".to_string()), 16.2),
            (None, 20.0),
        ]
    );

    // Non-flap graduated=true but no threshold learning.
    fa.register_token(
        "0xfm",
        &TokenInfo {
            created_at_ms: Some(1_000.0),
            platform: Some("fourmeme".to_string()),
            total_supply: Some(1_000_000_000.0),
            ..Default::default()
        },
        1_000.0,
    );
    fa.note_graduation(Some("0xfm"), Some(99.0), Some("0xq"));
    assert!(fa.get_token_state("0xfm").expect("state").graduated);
    assert_eq!(fa.grad_funds_thresholds_ref().len(), 2);
    fa.note_graduation(None, Some(1.0), None);
    fa.note_graduation(Some("0xmissing"), Some(1.0), None);

    // four.meme graduationProgress via _relPriceBnb and totalSupply.
    {
        let st = fa.get_token_state_mut("0xfm").expect("state");
        st._rel_price_bnb = 1e-8;
    }
    let f = fa.build_factor_map("0xfm", 3_000.0).expect("factors");
    assert_eq!(num(&f, "graduationProgress"), 10.0 / 72.0);
    {
        let st = fa.get_token_state_mut("0xfm").expect("state");
        st._rel_price_bnb = 0.0;
    }
    let f = fa.build_factor_map("0xfm", 3_000.0).expect("factors");
    assert!(matches!(f.get("graduationProgress"), Some(FactorValue::Null)));

    // gang threshold ?? 15 and custom set-once.
    fa.register_token(
        "0xgang",
        &TokenInfo {
            created_at_ms: Some(1_000.0),
            platform: Some("gang".to_string()),
            total_supply: Some(1000.0),
            ..Default::default()
        },
        1_000.0,
    );
    assert_eq!(
        fa.graduation_funds_threshold(fa.get_token_state("0xgang").expect("state")),
        15.0
    );
    fa.register_token(
        "0xgang",
        &TokenInfo {
            graduation_threshold_bnb: Some(50.0),
            ..Default::default()
        },
        1_000.0,
    );
    let f = fa.build_factor_map("0xgang", 3_000.0).expect("factors");
    // poolInflow 0 / 50 = 0
    assert_eq!(num(&f, "graduationProgress"), 0.0);
    fa.register_token(
        "0xgang",
        &TokenInfo {
            graduation_threshold_bnb: Some(15.0),
            ..Default::default()
        },
        1_000.0,
    );
    assert_eq!(
        fa.get_token_state("0xgang")
            .expect("state")
            .graduation_threshold_bnb,
        Some(50.0)
    );
}

#[test]
fn prune_stale_tokens_boundary_capacity_and_reflow() {
    let mut cfg = richer_fa::FaConfig::default();
    cfg.max_tracked_tokens = 2.0;
    let mut fa = make_fa(cfg);
    fa.register_token(
        "0xh1",
        &TokenInfo {
            created_at_ms: Some(1000.0),
            ..Default::default()
        },
        1000.0,
    );
    fa.register_token(
        "0xh2",
        &TokenInfo {
            created_at_ms: Some(1000.0),
            ..Default::default()
        },
        1000.0,
    );
    let held: IndexSet<String> = ["0xh1", "0xh2"].iter().map(|s| (*s).to_string()).collect();
    assert_eq!(fa.prune_stale_tokens(1.0, &held, 100_000.0), 0);
    // Protected tokens occupy capacity: new token is not deleted.
    fa.register_token(
        "0xh3",
        &TokenInfo {
            created_at_ms: Some(2000.0),
            ..Default::default()
        },
        1000.0,
    );
    assert_eq!(fa.prune_stale_tokens(1.0, &held, 100_000.0), 1);
    assert_eq!(fa.get_tracked_tokens(), vec!["0xh1", "0xh2"]);
    // Capacity tie: stable order removes earliest inserted.
    assert_eq!(fa.prune_stale_tokens(1.0, &IndexSet::new(), 100_000.0), 2);
    assert!(fa.get_tracked_tokens().is_empty());

    // Strict > boundary and case-sensitive held set.
    let mut cfg2 = richer_fa::FaConfig::default();
    cfg2.max_tracked_tokens = 10.0;
    let mut fa2 = make_fa(cfg2);
    fa2.register_token(
        "0xexact",
        &TokenInfo {
            created_at_ms: Some(1_000.0),
            ..Default::default()
        },
        1_000.0,
    );
    let t = tick("0xexact", "buy", 2_000.0, 1e-5);
    fa2.process_tick(&t, ProcessOptions::js_default()).expect("tick");
    // lastTickAt=2000, now=5000, maxAge=3000 => equal, not pruned.
    assert_eq!(fa2.prune_stale_tokens(3000.0, &IndexSet::new(), 5_000.0), 0);
    assert_eq!(fa2.prune_stale_tokens(3000.0, &IndexSet::new(), 5_001.0), 1);

    fa2.register_token(
        "0xHOLD",
        &TokenInfo {
            created_at_ms: Some(1_000.0),
            ..Default::default()
        },
        1_000.0,
    );
    let lower: IndexSet<String> = ["0xhold".to_string()].into_iter().collect();
    assert_eq!(fa2.prune_stale_tokens(1.0, &lower, 10_000.0), 1);
    assert!(fa2.get_tracked_tokens().is_empty());

    // Reflow quirk (Q16): auto-created state chain is overwritten on register;
    // counts map was updated by auto-state push; lifetime volumes survive.
    let mut fa3 = make_fa(richer_fa::FaConfig::default());
    fa3.register_token(
        "0xref",
        &TokenInfo {
            created_at_ms: Some(1_000.0),
            total_supply: Some(1_000_000_000.0),
            ..Default::default()
        },
        1_000.0,
    );
    let t1 = tick("0xref", "buy", 2_000.0, 1e-5);
    let mut t2 = tick("0xref", "buy", 3_000.0, 1.1e-5);
    t2.block_number = Some(101);
    fa3.process_tick(&t1, ProcessOptions::js_default()).expect("tick");
    fa3.process_tick(&t2, ProcessOptions::js_default()).expect("tick");
    assert_eq!(
        fa3.get_token_state("0xref")
            .expect("state")
            ._traded_block_prices
            .len(),
        2
    );
    assert_eq!(fa3.prune_stale_tokens(1.0, &IndexSet::new(), 1_000_000.0), 1);
    let mut t3 = tick("0xref", "buy", 5_000.0, 1.2e-5);
    t3.block_number = Some(200);
    let res = fa3.process_tick(&t3, ProcessOptions::js_default()).expect("tick").expect("tick");
    assert!(res.price_accepted);
    {
        let st = fa3.get_token_state("0xref").expect("state");
        assert!(!st.registered);
        assert_eq!(st.created_at_ms, 5_000.0);
        assert_eq!(st._traded_block_prices.len(), 1);
        assert_eq!(st._traded_block_prices[0].block_number, Some(200));
        assert_eq!(st._traded_block_count, 1);
    }
    fa3.register_token(
        "0xref",
        &TokenInfo {
            created_at_ms: Some(1_000.0),
            total_supply: Some(1_000_000_000.0),
            ..Default::default()
        },
        6_000.0,
    );
    {
        let st = fa3.get_token_state("0xref").expect("state");
        assert!(st.registered);
        assert_eq!(st.created_at_ms, 1_000.0);
        assert_eq!(st._traded_block_prices.len(), 2);
        assert_eq!(st._traded_block_prices[0].block_number, Some(100));
        assert_eq!(st._traded_block_count, 1);
    }
    assert_eq!(
        fa3.lifetime_volumes_ref()
            .get("0xref")
            .map(|v| (v.buy, v.sell)),
        Some((0.03, 0.0))
    );
}

#[test]
fn accept_price_outlier_boundaries_and_chainlate_flags() {
    // Exactly 1000x is accepted (strict >); 1000x + eps rejected.
    let mut fa = make_fa(richter_default());
    fa.register_token(
        "0xa",
        &TokenInfo {
            created_at_ms: Some(1_000.0),
            total_supply: Some(1_000_000_000.0),
            ..Default::default()
        },
        1_000.0,
    );
    for (i, ts) in [2_000.0f64, 3_000.0, 4_000.0].iter().enumerate() {
        let mut t = tick("0xa", "buy", *ts, 1e-5);
        t.block_number = Some(100 + i as i64);
        t.log_index = Some(1);
        let r = fa.process_tick(&t, ProcessOptions::js_default()).expect("tick").expect("tick");
        assert!(r.price_accepted && !r.price_outlier);
    }
    let mut exact = tick("0xa", "buy", 5_000.0, 1e-2);
    exact.block_number = Some(104);
    exact.log_index = Some(1);
    let r = fa.process_tick(&exact, ProcessOptions::js_default()).expect("tick").expect("tick");
    assert!(r.price_accepted && !r.price_outlier);

    // Reject > 1000x and < mid/1000.
    let mut fa2 = make_fa(richter_default());
    fa2.register_token(
        "0xb",
        &TokenInfo {
            created_at_ms: Some(1_000.0),
            ..Default::default()
        },
        1_000.0,
    );
    for i in 0..3 {
        let mut t = tick("0xb", "buy", 2_000.0 + (i as f64) * 1000.0, 1e-5);
        t.block_number = Some(100 + i);
        fa2.process_tick(&t, ProcessOptions::js_default()).expect("tick");
    }
    let mut over = tick("0xb", "buy", 6_000.0, 0.01000001);
    over.block_number = Some(104);
    let r = fa2.process_tick(&over, ProcessOptions::js_default()).expect("tick").expect("tick");
    assert!(!r.price_accepted && r.price_outlier);
    let mut under = tick("0xb", "buy", 7_000.0, 9e-9);
    under.block_number = Some(105);
    let r = fa2.process_tick(&under, ProcessOptions::js_default()).expect("tick").expect("tick");
    assert!(!r.price_accepted && r.price_outlier);
    // Rejected prices are not pushed into _recentPrices (3 entries processed + none added).
    assert_eq!(
        fa2.get_token_state("0xb").expect("state")._recent_prices,
        vec![1e-5, 1e-5, 1e-5]
    );

    // chainLate skips price acceptance but counts flow/counts.
    let mut late = tick("0xb", "buy", 8_000.0, 2e-5);
    late.block_number = Some(101);
    late.log_index = Some(1);
    let r = fa2.process_tick(&late, ProcessOptions::js_default()).expect("tick").expect("tick");
    assert!(!r.price_accepted && !r.price_outlier);
    let st = fa2.get_token_state("0xb").expect("state");
    assert_eq!(st.trade_count, 6);
    assert_eq!(st._last_chain_block, Some(105));
    assert_eq!(fa2.stats_ref().chain_late_ticks, Some(1));
    assert_eq!(st.current_price_bnb, 1e-5);
}

fn richter_default() -> richer_fa::FaConfig {
    richer_fa::FaConfig::default()
}

#[test]
fn prune_helpers_exact_boundaries() {
    let mut st = TokenState::new("0xph".to_string(), 1_000.0);
    // _pruneRecentTicks: needs len > 64 and head older than 300000 (strict >).
    let mut ticks = Vec::new();
    for i in 0..65 {
        let ts = if i == 0 { 700_000 } else { 900_000 };
        ticks.push(json!({"ts": ts, "isBuy": true, "bnb": 0.01, "priceBnb": 1e-5, "priceReliable": true, "blockNumber": i}));
    }
    st._recent_ticks = ticks.clone();
    // now - ts0 = 300000 exactly -> retained.
    st.prune_recent_ticks_at(1_000_000.0);
    assert_eq!(st._recent_ticks.len(), 65);
    // 300001 -> first pruned.
    st.prune_recent_ticks_at(1_000_001.0);
    assert_eq!(st._recent_ticks.len(), 64);

    // _pruneActivityEvents floor & strict cutoff.
    let fp = richer_fa::FactorParams::default();
    let mut events = Vec::new();
    for i in 0..100 {
        events.push(json!({"ts": 100_000, "w": "wa", "buy": true, "bnb": 0.01, "bn": i, "li": 1}));
    }
    for i in 0..40 {
        events.push(json!({"ts": 900_000, "w": "wc", "buy": true, "bnb": 0.01, "bn": 200 + i, "li": 1}));
    }
    st._activity_events = events; // len 140 > floor(100)+32
    st.prune_activity_events_at(1_000_000.0, &fp);
    // cutoff = 1_000_000 - max(20000,360000)=640000; maxCut=40; all 40 old removed.
    assert_eq!(st._activity_events.len(), 100);
    // Floor protection: len 132 (floor+32) is not <= floor+32? equal -> skip.
    let mut events2 = Vec::new();
    for i in 0..132 {
        events2.push(json!({"ts": 0, "w": "w", "buy": true, "bnb": 0.01, "bn": i, "li": 1}));
    }
    st._activity_events = events2;
    st.prune_activity_events_at(1_000_000.0, &fp);
    assert_eq!(st._activity_events.len(), 132);
    // Boundary: ts == cutoff retained.
    let mut events3 = Vec::new();
    for i in 0..40 {
        events3.push(json!({"ts": 640_000, "w": "w", "buy": true, "bnb": 0.01, "bn": 100 + i, "li": 1}));
    }
    for i in 0..100 {
        events3.push(json!({"ts": 0, "w": "w", "buy": true, "bnb": 0.01, "bn": i, "li": 1}));
    }
    st._activity_events = events3;
    st.prune_activity_events_at(1_000_000.0, &fp);
    // cutoff == 640000, first element ts == cutoff -> strict '<' keeps all.
    assert_eq!(st._activity_events.len(), 140);

    // _pruneBundleEvents: events and blockBuyAgg independent.
    let mut be = Vec::new();
    for i in 0..70 {
        let ts = if i < 10 { 970_000.0 } else { 990_000.0 };
        be.push(richer_fa::types::BundleEvent {
            ts,
            blk: None,
            li: None,
            w: "w1".to_string(),
            bnb: 0.01,
            trader: None,
            raw: None,
        });
    }
    st._bundle_events = be;
    let mut agg: indexmap::IndexMap<i64, richer_fa::types::BlockBuyAgg> =
        indexmap::IndexMap::new();
    for i in 0..70 {
        let t = if i < 10 { 970_000.0 } else { 990_000.0 };
        let mut wallets = IndexSet::new();
        wallets.insert("w".to_string());
        agg.insert(
            100 + i,
            richer_fa::types::BlockBuyAgg {
                t,
                b: 1000.0,
                bnb_b: 0.01,
                wallets: Rc::new(RefCell::new(wallets)),
            },
        );
    }
    st._block_buy_agg = agg;
    st.prune_bundle_events_at(1_000_000.0, &fp);
    assert_eq!(st._bundle_events.len(), 60);
    assert_eq!(st._block_buy_agg.len(), 60);
    assert_eq!(st._block_buy_agg.keys().next().copied(), Some(110));
}

#[test]
fn prefilter_errors_and_emit_off() {
    let mut fa = make_fa(richter_default());
    // Invalid processTick does not count ticksProcessed.
    let mut bad_ts = tick("0xe", "buy", 0.0, 1e-5);
    assert!(fa.process_tick(&bad_ts, ProcessOptions::js_default()).expect("tick").is_none());
    bad_ts.timestamp = None;
    assert!(fa.process_tick(&bad_ts, ProcessOptions::js_default()).expect("tick").is_none());
    let bad_token = tick("", "buy", 2_000.0, 1e-5);
    assert!(fa.process_tick(&bad_token, ProcessOptions::js_default()).expect("tick").is_none());
    assert_eq!(fa.stats_ref().ticks_processed, 0);

    // applyWalletTick invalid token/timestamp returns null before state check.
    let aw_bad = tick("0xmissing", "buy", 0.0, 1e-5);
    assert!(fa.apply_wallet_tick(&aw_bad, ProcessOptions::js_default()).is_ok());
    assert_eq!(fa.stats_ref().wallet_deferred_applied, None);
    let aw = tick("0xmissing", "buy", 2_000.0, 1e-5);
    let err = fa
        .apply_wallet_tick(&aw, ProcessOptions::js_default())
        .expect_err("missing state must fail loud");
    assert_eq!(
        err.message(),
        "[FA] applyWalletTick: token 0xmissing 无 state——价格段必须先行（processTick deferWallet）"
    );
    assert_eq!(fa.stats_ref().wallet_deferred_applied, None);

    // buildTriggerFactorMap façade.
    assert!(fa.build_factor_map("0xmissing", 1000.0).is_none());
    assert!(fa
        .build_trigger_factor_map("0xmissing", 1000.0, None)
        .expect("missing state")
        .is_none());
    let needed = vec!["age".to_string()];
    assert!(matches!(
        fa.build_trigger_factor_map("0xmissing", 1000.0, Some(&needed)),
        Ok(None)
    ));

    fa.register_token(
        "0xe",
        &TokenInfo {
            created_at_ms: Some(1_000.0),
            total_supply: Some(1_000_000_000.0),
            ..Default::default()
        },
        1_000.0,
    );
    // T4d: neededKeys outside the T4d 23-key fast subset falls back to the
    // slow `opts.neededKeys` full build (T4i completes the remaining JS fast
    // list keys such as `age`).
    let mapped = fa
        .build_trigger_factor_map("0xe", 1000.0, Some(&needed))
        .expect("neededKeys fallback")
        .expect("state exists");
    assert!(mapped.get("age").is_some());
    let mut t = tick("0xe", "buy", 2_000.0, 1e-5);
    t.platform = None;
    let opts = ProcessOptions {
        emit_factors: false,
        defer_wallet: false,
    };
    let res = fa.process_tick(&t, opts).expect("tick").expect("tick");
    assert!(res.factors.is_none());
    assert!(res.price_accepted);
    assert_eq!(fa.stats_ref().factors_emitted, 0);
    assert_eq!(fa.stats_ref().ticks_processed, 1);

    // emitFactors default emits event and increments factorsEmitted.
    let res2 = fa
        .process_tick(&t, ProcessOptions::js_default()).expect("tick")
        .expect("tick");
    assert!(res2.factors.is_some());
    assert_eq!(fa.stats_ref().factors_emitted, 1);
    assert_eq!(fa.drain_events().len(), 1);

    // preFilter boundary equality does not skip; NaN bounds never skip; negative age.
    fa.set_pre_filter(Some(vec![richer_fa::AgeRange {
        min_age_minutes: 2.0,
        max_age_minutes: 10.0,
    }]));
    // createdAt=1000 => age at 60_000+1000=2min exactly => in range.
    let f = fa.build_factor_map("0xe", 121_000.0);
    assert!(f.is_some());
    assert_eq!(fa.get_pre_filter_skipped(), 0);
    let f = fa.build_factor_map("0xe", 120_940.0); // age 1.999 -> skip
    assert!(f.is_none());
    assert_eq!(fa.get_pre_filter_skipped(), 1);
    fa.set_pre_filter(Some(vec![richer_fa::AgeRange {
        min_age_minutes: f64::NAN,
        max_age_minutes: 10.0,
    }]));
    // age 5min: !(5 < NaN || 5 > 10) = true -> not skipped.
    assert!(fa.build_factor_map("0xe", 301_000.0).is_some());
    // age 11min with NaN lower bound still skips via max bound.
    assert!(fa.build_factor_map("0xe", 661_000.0).is_none());
    assert_eq!(fa.get_pre_filter_skipped(), 2);
    fa.set_pre_filter(None);
    assert!(fa.get_pre_filter().is_none());
    fa.set_pre_filter(Some(vec![]));
    assert!(fa.get_pre_filter().is_none());
    // shouldSkipTickBuild shares predicate and count.
    fa.set_pre_filter(Some(vec![richer_fa::AgeRange {
        min_age_minutes: 5.0,
        max_age_minutes: 10.0,
    }]));
    assert!(fa.should_skip_tick_build("0xe", 121_000.0));
    assert_eq!(fa.get_pre_filter_skipped(), 3);
    assert!(!fa.should_skip_tick_build("0xmissing", 121_000.0));
}

#[test]
fn fresh_profiles_and_sybil_roster() {
    let mut shared = SharedFaState::default();
    assert!(!shared.is_fresh_wallet("0xabc"));
    shared.set_fresh_wallet_profiles_values(Some(vec![("0xABC".to_string(), 0.5)]));
    assert!(shared.fresh_profiles_injected);
    // Raw lookup quirk: lowercase key is not found; uppercase key is not in map.
    assert!(shared.is_fresh_wallet("0xABC"));
    assert!(!shared.is_fresh_wallet("0xabc"));
    assert!(!shared.is_fresh_wallet(""));
    shared.set_fresh_wallet_profiles_values(Some(vec![("0x2222".to_string(), 0.0)]));
    assert!(shared.is_fresh_wallet("0x2222"));
    shared.set_fresh_wallet_profiles_values(None);
    assert!(shared.fresh_profiles_injected);
    assert!(shared.is_fresh_wallet("anything"));
    shared.reset_for_test();
    assert!(!shared.fresh_profiles_injected);
    assert!(!shared.is_fresh_wallet("anything"));

    shared.set_sybil_clusters_for_test(Some(vec!["0xAAA".to_string(), "0xbbb".to_string()]));
    let set = shared.sybil_cluster_wallets.as_ref().expect("sybil set");
    assert!(set.contains("0xaaa") && set.contains("0xbbb"));
    shared.set_sybil_clusters_for_test(None);
    assert!(shared.sybil_cluster_wallets.is_none());

    // Factor-level holdersExSybil with case-insensitive positive net match.
    let shared_arc = Arc::new(Mutex::new(SharedFaState::default()));
    let mut fa = FactorAggregator::new_simple(richter_default(), Arc::clone(&shared_arc));
    fa.register_token(
        "0xsyb",
        &TokenInfo {
            created_at_ms: Some(1_000.0),
            total_supply: Some(1_000_000_000.0),
            ..Default::default()
        },
        1_000.0,
    );
    let mut t1 = tick("0xsyb", "buy", 2_000.0, 1e-5);
    t1.sender_address = Some("0xAAA".to_string());
    t1.token_amount = 1000.0;
    let mut t2 = tick("0xsyb", "buy", 3_000.0, 1e-5);
    t2.sender_address = Some("0xbbb".to_string());
    t2.token_amount = 2000.0;
    let mut t3 = tick("0xsyb", "buy", 4_000.0, 1e-5);
    t3.sender_address = Some("0xccc".to_string());
    t3.token_amount = 3000.0;
    t3.block_number = Some(102);
    fa.process_tick(&t1, ProcessOptions::js_default()).expect("tick");
    fa.process_tick(&t2, ProcessOptions::js_default()).expect("tick");
    fa.process_tick(&t3, ProcessOptions::js_default()).expect("tick");
    let f0 = fa.build_factor_map("0xsyb", 5_000.0).expect("f");
    assert_eq!(num(&f0, "holders"), 3.0);
    assert_eq!(num(&f0, "holdersExSybil"), 3.0);
    fa.set_sybil_clusters_for_test(Some(vec!["0xaaa".to_string(), "0xbbb".to_string()]));
    let f1 = fa.build_factor_map("0xsyb", 5_000.0).expect("f");
    assert_eq!(num(&f1, "holdersExSybil"), 1.0);
}

#[test]
fn event_shape_and_first_price_fallback() {
    let mut fa = make_fa(richter_default());
    fa.register_token(
        "0xev",
        &TokenInfo {
            created_at_ms: Some(1_000.0),
            total_supply: Some(1_000_000_000.0),
            ..Default::default()
        },
        1_000.0,
    );
    // No accepted price yet: firstPrice falls back to currentPriceBnb (0).
    let f = fa.build_factor_map("0xev", 2_000.0).expect("f");
    assert_eq!(num(&f, "firstPriceBnb"), 0.0);
    // Manually setting only currentPriceBnb exercises the fallback.
    {
        let st = fa.get_token_state_mut("0xev").expect("state");
        st.current_price_bnb = 1e-5;
        st.last_implied_bnb_usd = 600.0;
    }
    let f = fa.build_factor_map("0xev", 2_000.0).expect("f");
    assert_eq!(num(&f, "firstPriceBnb"), 1e-5);
    assert_eq!(num(&f, "firstPrice"), 0.006);
    assert_eq!(num(&f, "collectionPrice"), 0.006);
    assert_eq!(num(&f, "launchPrice"), 0.006);
    assert_eq!(num(&f, "marketCap"), 10000.0);
    assert_eq!(num(&f, "fdv"), 10000.0);

    let mut t = tick("0xev", "buy", 3_000.0, 2e-5);
    t.price_usd = Some(0.012);
    t.tx_hash = Some("0xabc".to_string());
    t.log_index = Some(7);
    t.block_number = Some(105);
    let res = fa.process_tick(&t, ProcessOptions::js_default()).expect("tick").expect("tick");
    assert!(res.price_accepted);
    // Drawdown/earlyReturn exact binary cases.
    let mut t_down = tick("0xev", "sell", 4_000.0, 1e-5);
    t_down.block_number = Some(106);
    t_down.tx_hash = Some("0xdef".to_string());
    fa.process_tick(&t_down, ProcessOptions::js_default()).expect("tick");
    let f = fa.build_factor_map("0xev", 5_000.0).expect("f");
    assert_eq!(num(&f, "drawdownFromHighest"), -50.0);
    assert_eq!(num(&f, "earlyReturn"), -50.0);

    let events = fa.drain_events();
    assert_eq!(events.len(), 2);
    let ev: &EventTick = &events[0].tick;
    assert_eq!(ev.token_address, "0xev");
    assert_eq!(ev.trade_type, Some(JsValue::Str("buy".to_string())));
    assert_eq!(ev.price_bnb, 2e-5);
    assert_eq!(ev.price_usd, Some(0.012));
    assert_eq!(ev.block_number, Some(105));
    assert_eq!(ev.timestamp, 3_000.0);
    assert_eq!(ev.tx_hash.as_deref(), Some("0xabc"));
    assert_eq!(ev.log_index, Some(7));
    assert_eq!(events[0].factors.len(), 38 + 82 + 57 + 75 + 81 + 36 + 31 + 67);
}

#[test]
fn rounding_keys_use_js_to_fixed_and_wash_edges() {
    let mut fa = make_fa(richter_default());
    fa.register_token(
        "0xrnd",
        &TokenInfo {
            created_at_ms: Some(1_000.0),
            total_supply: Some(1_000_000_000.0),
            ..Default::default()
        },
        1_000.0,
    );
    // Two buys, one sell => 2/3 ratio -> 66.67.
    let mut b1 = tick("0xrnd", "buy", 2_000.0, 1e-5);
    b1.sender_address = Some("0xw1".to_string());
    b1.bnb_amount = 0.019999;
    let mut b2 = tick("0xrnd", "buy", 3_000.0, 1e-5);
    b2.sender_address = Some("0xw1".to_string());
    b2.bnb_amount = 0.02;
    b2.block_number = Some(101);
    let mut s1 = tick("0xrnd", "sell", 4_000.0, 1e-5);
    s1.sender_address = Some("0xw1".to_string());
    s1.bnb_amount = 0.02;
    s1.block_number = Some(102);
    fa.process_tick(&b1, ProcessOptions::js_default()).expect("tick");
    fa.process_tick(&b2, ProcessOptions::js_default()).expect("tick");
    fa.process_tick(&s1, ProcessOptions::js_default()).expect("tick");
    let f = fa.build_factor_map("0xrnd", 5_000.0).expect("f");
    assert_eq!(num(&f, "buyCountRatioPct"), 66.67);
    assert_eq!(num(&f, "washWalletCount"), 1.0);
    // age = 4s; trades = 3 => 0.75
    assert_eq!(num(&f, "tradesPerSecSinceLaunch"), 0.75);
    // fresh not injected -> null
    assert!(matches!(f.get("freshWalletHoldPct"), Some(FactorValue::Null)));

    // fresh injection + toFixed(2): previous ticks happened before injection
    // (freshHoldTokens stayed 0); a new buy accrues fresh holdings.
    fa.set_fresh_wallet_profiles(Some(vec![("0xw1".to_string(), 0.0)]));
    let mut b3 = tick("0xrnd", "buy", 4_500.0, 1e-5);
    b3.sender_address = Some("0xw1".to_string());
    b3.token_amount = 1000.0;
    b3.block_number = Some(103);
    fa.process_tick(&b3, ProcessOptions::js_default()).expect("tick");
    let f = fa.build_factor_map("0xrnd", 5_000.0).expect("f");
    // allHold=2000 (net w1=2000), freshHold=1000 -> 50%
    assert_eq!(num(&f, "freshWalletHoldPct"), 50.0);

    // token age <= 0 => tradesPerSec null.
    let mut neg = make_fa(richter_default());
    neg.register_token(
        "0xneg",
        &TokenInfo {
            created_at_ms: Some(5_000.0),
            ..Default::default()
        },
        1_000.0,
    );
    let f = neg.build_factor_map("0xneg", 1_000.0).expect("f");
    assert!(matches!(
        f.get("tradesPerSecSinceLaunch"),
        Some(FactorValue::Null)
    ));
    assert_eq!(num(&f, "age"), -4.0 / 60.0);
}

#[test]
fn shared_instance_isolation_and_roster_defaults() {
    let shared = Arc::new(Mutex::new(SharedFaState::default()));
    let mut fa_a = FactorAggregator::new_simple(richter_default(), Arc::clone(&shared));
    let mut fa_b = FactorAggregator::new_simple(richter_default(), Arc::clone(&shared));
    for fa in [&mut fa_a, &mut fa_b] {
        fa.register_token(
            "0xiso",
            &TokenInfo {
                created_at_ms: Some(1_000.0),
                total_supply: Some(1_000_000_000.0),
                ..Default::default()
            },
            1_000.0,
        );
    }
    let ta = tick("0xiso", "buy", 2_000.0, 1e-5);
    fa_a.process_tick(&ta, ProcessOptions::js_default()).expect("tick");
    let mut tb = tick("0xiso", "buy", 2_000.0, 2e-5);
    tb.bnb_amount = 0.05;
    fa_b.process_tick(&tb, ProcessOptions::js_default()).expect("tick");
    let fa_map = fa_a.build_factor_map("0xiso", 3_000.0).expect("a");
    let fb_map = fa_b.build_factor_map("0xiso", 3_000.0).expect("b");
    assert_eq!(num(&fa_map, "lifetimeBuyVolumeBnb"), 0.01);
    assert_eq!(num(&fb_map, "lifetimeBuyVolumeBnb"), 0.05);

    // Shared fresh/sybil injection is visible to both instances.
    shared
        .lock()
        .expect("lock")
        .set_sybil_clusters_for_test(Some(vec!["0xwallet".to_string()]));
    let fa_map = fa_a.build_factor_map("0xiso", 3_000.0).expect("a");
    assert_eq!(num(&fa_map, "holders"), 1.0);
    assert_eq!(num(&fa_map, "holdersExSybil"), 0.0);
}

#[test]
fn encode_patch_roundtrip_helpers() {
    let mut st = TokenState::new("0xe".to_string(), 1_000.0);
    patch_state_field(
        &mut st,
        "_walletNetTokens",
        &json!({"$jsMap": [["0xw1", 100], ["0xw2", -5]]}),
    )
    .expect("patch map");
    patch_state_field(
        &mut st,
        "_washDirs",
        &json!({"$jsMap": [["0xw1", {"b": true, "s": true}]]}),
    )
    .expect("patch wash");
    patch_state_field(&mut st, "_devWallets", &json!({"$jsSet": ["0xdevx"]})).expect("patch set");
    patch_state_field(&mut st, "lastImpliedBnbUsd", &json!({"$jsNumber": "NaN"})).expect("NaN");
    patch_state_field(&mut st, "lastOffers", &json!({"$jsNumber": "-0"})).expect("-0");
    assert_eq!(st._wallet_net_tokens.len(), 2);
    assert!(st._wash_dirs.get("0xw1").map(|d| d.b && d.s).unwrap_or(false));
    assert!(st._dev_wallets.contains("0xdevx"));
    assert!(st.last_implied_bnb_usd.is_nan());
    assert!(st.last_offers == 0.0 && st.last_offers.is_sign_negative());
    let enc = richer_fa::encode::encode_state_field(&st, "lastOffers").expect("enc");
    assert_eq!(enc, json!({"$jsNumber": "-0"}));
    let enc_nan = richer_fa::encode::encode_state_field(&st, "lastImpliedBnbUsd").expect("enc");
    assert_eq!(enc_nan, json!({"$jsNumber": "NaN"}));
    let lazy = richer_fa::encode::encode_state_field(&st, "_bcRing").expect("enc");
    assert_eq!(lazy, json!({"$jsUndefined": true}));
}



#[test]
fn js_math_max_semantics_no_expect() {
    use richer_fa::util::{js_math_max_values, js_max2};
    assert!(js_max2(f64::NAN, 1.0).is_nan());
    assert!(js_max2(1.0, f64::NAN).is_nan());
    assert_eq!(js_max_values_sign(js_max2(-0.0, 0.0)), 1);
    assert_eq!(js_max_values_sign(js_max2(0.0, -0.0)), 1);
    assert_eq!(js_max_values_sign(js_max2(-0.0, -0.0)), -1);
    assert_eq!(js_max2(f64::NEG_INFINITY, 3.0), 3.0);
    assert_eq!(js_max2(f64::INFINITY, 3.0), f64::INFINITY);
    assert_eq!(js_math_max_values(&[]), f64::NEG_INFINITY);
    assert!(js_math_max_values(&[1.0, f64::NAN, 5.0]).is_nan());
    assert_eq!(js_max_values_sign(js_math_max_values(&[-0.0, 0.0])), 1);
    assert_eq!(js_max_values_sign(js_math_max_values(&[-0.0, -0.0])), -1);
    assert_eq!(js_math_max_values(&[-5.0, -1.0, -3.0]), -1.0);
}

fn js_max_values_sign(x: f64) -> i32 {
    if x == 0.0 {
        if x.is_sign_negative() { -1 } else { 1 }
    } else {
        0
    }
}

#[test]
fn factor_params_substantial_tick_bnb_requires_js_number() {
    let cases: Vec<(Value, Value)> = vec![
        (json!("0.5"), Value::Null),
        (json!(true), Value::Null),
        (json!(false), Value::Null),
        (Value::Null, Value::Null),
        (json!({"$jsUndefined": true}), Value::Null),
        (json!(0), Value::Null),
        (json!(-1), Value::Null),
        (json!({"$jsNumber": "NaN"}), Value::Null),
        (json!({"$jsNumber": "Infinity"}), Value::Null),
        (json!(""), Value::Null),
        (json!(0.5), json!(0.5)),
        (json!(0.0001), json!(0.0001)),
    ];
    for (input, expected) in cases {
        let cfg_json = json!({
            "fourmemeWs": { "maxTrackedTokens": 300, "factorParams": { "substantialTickBnb": input } }
        });
        let fa = make_fa(richer_fa::FaConfig::from_json(&cfg_json));
        let snap = fa.instance_snapshot_encoded();
        assert_eq!(
            snap.get("substantialTickBnb").cloned().unwrap_or(Value::Null),
            expected,
            "substantialTickBnb for input {:?}",
            input
        );
    }
    // absent key keeps default 0.01
    let fa = make_fa(richer_fa::FaConfig::from_json(&json!({
        "fourmemeWs": { "factorParams": {} }
    })));
    assert_eq!(
        fa.instance_snapshot_encoded().get("substantialTickBnb").cloned(),
        Some(json!(0.01))
    );
}

#[test]
fn flap_p0_fingerprint_missing_null_and_cache_hash() {
    // Expected values computed by real Node 23.4 JS:
    //   fp = 'flap-fit-v1|' + len + '|' + each trade_type+','+bnb+','+token+','+price+'|'
    //   hash = sha1(fp); p0 = fitFlapP0Bnb(ticks)
    let case_a: Vec<Value> = vec![
        json!({"trade_type": "buy", "token_amount": 100, "price_bnb": 0.00001}),
        json!({"trade_type": "buy", "bnb_amount": 0.1, "token_amount": 200, "price_bnb": 0.000011}),
    ];
    let case_b: Vec<Value> = vec![
        json!({"trade_type": null, "bnb_amount": null, "token_amount": "300", "price_bnb": "0.00002"}),
        json!({"trade_type": "sell", "bnb_amount": 0.2, "token_amount": 250, "price_bnb": 0.000013}),
    ];
    let case_c: Vec<Value> = vec![
        json!({}),
        json!({"trade_type": true, "bnb_amount": "0.3", "token_amount": null, "price_bnb": 0.00001}),
    ];
    let expected = [
        (
            "flap-fit-v1|2|buy,undefined,100,0.00001|buy,0.1,200,0.000011|",
            "9e2d18a2b1d5d0258916d0431a399defd64002ae",
            0x3e37_d243_5bac_bcee_u64,
        ),
        (
            "flap-fit-v1|2|null,null,300,0.00002|sell,0.2,250,0.000013|",
            "6d99328f050bf2d586b8e0777ed0bb3c849e4a33",
            0x3e37_d243_5bac_bcee_u64,
        ),
        (
            "flap-fit-v1|2|undefined,undefined,undefined,undefined|true,0.3,null,0.00001|",
            "dbed04c47476e65503c7c8c3d1979b2f79bf7a64",
            0x3e37_d243_5bac_bcee_u64,
        ),
    ];
    let cases = [case_a, case_b, case_c];
    for (ticks_json, (exp_fp, exp_hash, exp_p0_bits)) in cases.iter().zip(expected.iter()) {
        let ticks: Vec<FlapFitTick> = ticks_json.iter().map(FlapFitTick::from_json).collect();
        assert_eq!(flap_p0_fingerprint_text_ticks(&ticks), *exp_fp);
        assert_eq!(flap_p0_fingerprint_hex(&ticks), *exp_hash);
        let p0 = fit_flap_p0_pure(&ticks);
        assert_eq!(p0.map(f64::to_bits), Some(*exp_p0_bits));
        // Cache line uses the exact JS hash/fingerprint.
        let tmp = TempDir::new();
        let cache_path = tmp.join("fp.cache").to_string_lossy().to_string();
        let mut cache = None;
        let cached = fit_flap_p0_with_cache(&ticks, Some(&cache_path), &mut cache, None);
        assert_eq!(cached.map(f64::to_bits), Some(*exp_p0_bits));
        let text = fs::read_to_string(&cache_path).expect("cache file");
        assert_eq!(
            text,
            format!("{} {}\n", exp_hash, number_to_string(f64::from_bits(*exp_p0_bits)))
        );
    }
    // Missing vs null fingerprints must differ.
    let missing: Vec<FlapFitTick> = vec![
        FlapFitTick::from_json(&json!({"trade_type": "buy", "token_amount": 100, "price_bnb": 1e-5})),
        FlapFitTick::from_json(&json!({"trade_type": "buy", "bnb_amount": 0.1, "token_amount": 200, "price_bnb": 1.1e-5})),
    ];
    let mut null_ticks = missing.clone();
    null_ticks[0] = FlapFitTick::from_json(&json!({"trade_type": "buy", "bnb_amount": null, "token_amount": 100, "price_bnb": 1e-5}));
    assert_ne!(
        flap_p0_fingerprint_text_ticks(&missing),
        flap_p0_fingerprint_text_ticks(&null_ticks)
    );
    assert!(flap_p0_fingerprint_text_ticks(&null_ticks).contains(",null,100,"));
    // processTick-shaped raw null trade_type is preserved as "null".
    let null_trade = vec![
        FlapFitTick::from_js_values(JsValue::Null, 0.1, 100.0, 1e-5),
        FlapFitTick::from_js_values(JsValue::Str("buy".into()), 0.2, 200.0, 1.1e-5),
    ];
    assert!(flap_p0_fingerprint_text_ticks(&null_trade).starts_with("flap-fit-v1|2|null,0.1,100,0.00001|"));
}

#[test]
fn lazy_state_fields_preserve_null_vs_undefined() {
    let lazy_fields = ["_recentCumBnb", "_recentCumStartTs", "_rtArrivalSeq", "_bcRing", "_bcArm"];
    let mut st = TokenState::new("0xL".to_string(), 1_000.0);
    for f in lazy_fields {
        assert_eq!(
            richer_fa::encode::encode_state_field(&st, f),
            Some(json!({"$jsUndefined": true})),
            "initial {}",
            f
        );
        patch_state_field(&mut st, f, &Value::Null).expect("patch null");
        assert_eq!(
            richer_fa::encode::encode_state_field(&st, f),
            Some(Value::Null),
            "null {}",
            f
        );
    }
    patch_state_field(&mut st, "_recentCumBnb", &json!(1.5)).expect("patch num");
    assert_eq!(
        richer_fa::encode::encode_state_field(&st, "_recentCumBnb"),
        Some(json!(1.5))
    );
    patch_state_field(&mut st, "_recentCumStartTs", &json!(1234)).expect("patch ts");
    assert_eq!(
        richer_fa::encode::encode_state_field(&st, "_recentCumStartTs"),
        Some(json!(1234))
    );
    patch_state_field(&mut st, "_rtArrivalSeq", &json!(7)).expect("patch seq");
    assert_eq!(
        richer_fa::encode::encode_state_field(&st, "_rtArrivalSeq"),
        Some(json!(7))
    );
    patch_state_field(&mut st, "_bcRing", &json!([{"ms": 1, "side": "buy"}])).expect("patch ring");
    assert_eq!(
        richer_fa::encode::encode_state_field(&st, "_bcRing"),
        Some(json!([{"ms": 1, "side": "buy"}]))
    );
    // Explicit $jsUndefined patch returns to undefined encoding.
    for f in lazy_fields {
        patch_state_field(&mut st, f, &json!({"$jsUndefined": true})).expect("patch undef");
        assert_eq!(
            richer_fa::encode::encode_state_field(&st, f),
            Some(json!({"$jsUndefined": true})),
            "undefined {}",
            f
        );
    }
    // Through the aggregator patch path too.
    let mut fa = make_fa(richter_default());
    fa.register_token(
        "0xl",
        &TokenInfo {
            created_at_ms: Some(1_000.0),
            ..Default::default()
        },
        1_000.0,
    );
    let entries = vec![
        ("_recentCumBnb".to_string(), Value::Null),
        ("_recentCumStartTs".to_string(), Value::Null),
        ("_rtArrivalSeq".to_string(), Value::Null),
        ("_bcRing".to_string(), Value::Null),
    ];
    assert!(fa.patch_state_encoded("0xl", &entries).expect("patch"));
    let snap = fa
        .snapshot_state_encoded("0xl", Some(&["_recentCumBnb".to_string()]))
        .expect("snap");
    assert_eq!(snap.get("_recentCumBnb"), Some(&Value::Null));
}

#[test]
fn lifetime_volume_uses_state_token_address_after_patch() {
    let mut fa = make_fa(richter_default());
    fa.register_token(
        "0xold",
        &TokenInfo {
            created_at_ms: Some(1_000.0),
            total_supply: Some(1_000_000_000.0),
            ..Default::default()
        },
        1_000.0,
    );
    assert!(fa
        .patch_state_encoded(
            "0xold",
            &[("tokenAddress".to_string(), json!("0xnew"))]
        )
        .expect("patch"));
    let t = tick("0xold", "buy", 2_000.0, 1e-5);
    let res = fa.process_tick(&t, ProcessOptions::js_default()).expect("tick").expect("tick");
    let f = res.factors.expect("factors");
    assert_eq!(num(&f, "lifetimeBuyVolumeBnb"), 0.01);
    assert_eq!(num(&f, "lifetimeTradeVolumeBnb"), 0.01);
    let built = fa.build_factor_map("0xold", 3_000.0).expect("build");
    assert_eq!(num(&built, "lifetimeBuyVolumeBnb"), 0.01);
    let inst = fa.instance_snapshot_encoded();
    let lv = inst
        .get("lifetimeVolumes")
        .and_then(|v| v.get("$jsMap"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    assert_eq!(lv.len(), 1);
    assert_eq!(lv[0][0], json!("0xnew"));
    assert_eq!(lv[0][1].get("buy").and_then(|v| v.as_f64()), Some(0.01));
    assert_eq!(lv[0][1].get("sell").and_then(|v| v.as_f64()), Some(0.0));
    // tradedBlockCountsByToken still keyed by the processTick argument (JS L2879).
    let counts = inst
        .get("tradedBlockCountsByToken")
        .and_then(|v| v.get("$jsMap"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    assert_eq!(counts, vec![json!(["0xold", 1])]);
}

#[test]
fn event_tick_trade_type_null_vs_missing() {
    let mut fa = make_fa(richter_default());
    fa.register_token(
        "0xnt",
        &TokenInfo {
            created_at_ms: Some(1_000.0),
            total_supply: Some(1_000_000_000.0),
            ..Default::default()
        },
        1_000.0,
    );
    let mut t_null = tick("0xnt", "buy", 2_000.0, 1e-5);
    t_null.trade_type = Some(JsValue::Null);
    let r = fa.process_tick(&t_null, ProcessOptions::js_default()).expect("tick").expect("tick");
    assert!(r.price_accepted);
    let mut t_missing = tick("0xnt", "sell", 3_000.0, 1e-5);
    t_missing.trade_type = None;
    fa.process_tick(&t_missing, ProcessOptions::js_default()).expect("tick");
    let evs = fa.drain_events();
    assert_eq!(evs.len(), 2);
    let j0 = evs[0].tick.to_json();
    assert_eq!(j0.get("trade_type"), Some(&Value::Null));
    let j1 = evs[1].tick.to_json();
    assert_eq!(j1.get("trade_type"), Some(&json!({"$jsUndefined": true})));
    let st = fa.get_token_state("0xnt").expect("state");
    // null and missing trade_type are both non-'buy' -> counted as sell.
    assert_eq!(st.buy_count, 0);
    assert_eq!(st.sell_count, 2);
}

#[test]
fn lazy_holder_tokens_undefined_until_wallet_segment() {
    use richer_fa::encode::encode_state_field;
    let mut fa = make_fa(richter_default());
    fa.register_token(
        "0xht",
        &TokenInfo {
            created_at_ms: Some(1_000.0),
            total_supply: Some(1_000_000_000.0),
            ..Default::default()
        },
        1_000.0,
    );
    let st = fa.get_token_state("0xht").expect("state");
    assert_eq!(
        encode_state_field(st, "_allHoldTokens"),
        Some(json!({"$jsUndefined": true}))
    );
    assert_eq!(
        encode_state_field(st, "_freshHoldTokens"),
        Some(json!({"$jsUndefined": true}))
    );
    let t = tick("0xht", "buy", 2_000.0, 1e-5);
    fa.process_tick(&t, ProcessOptions::js_default()).expect("tick").expect("tick");
    let st = fa.get_token_state("0xht").expect("state");
    assert_eq!(
        encode_state_field(st, "_allHoldTokens"),
        Some(json!(1000))
    );
    assert_eq!(
        encode_state_field(st, "_freshHoldTokens"),
        Some(json!(0))
    );
}


#[test]
fn lazy_holder_tokens_initialize_independently() {
    use richer_fa::encode::{encode_state_field, patch_state_field};
    let mut fa = make_fa(richter_default());
    fa.register_token(
        "0xht2",
        &TokenInfo {
            created_at_ms: Some(1_000.0),
            total_supply: Some(1_000_000_000.0),
            ..Default::default()
        },
        1_000.0,
    );
    // Patch only _freshHoldTokens=50 (all undefined, non-fresh wallet).
    {
        let st = fa.get_token_state_mut("0xht2").expect("state");
        patch_state_field(st, "_freshHoldTokens", &json!(50.0)).expect("patch");
    }
    let mut t = tick("0xht2", "buy", 2_000.0, 1e-5);
    t.sender_address = Some("0xtrader".to_string());
    fa.process_tick(&t, ProcessOptions::js_default()).expect("tick").expect("tick");
    let cur = fa.get_token_state("0xht2").expect("state");
    assert_eq!(encode_state_field(cur, "_allHoldTokens"), Some(json!(1000)));
    assert_eq!(encode_state_field(cur, "_freshHoldTokens"), Some(json!(50)));

    // Patch only _allHoldTokens=null; fresh undefined should independently init to 0.
    let mut fa = make_fa(richter_default());
    fa.register_token(
        "0xht3",
        &TokenInfo {
            created_at_ms: Some(1_000.0),
            total_supply: Some(1_000_000_000.0),
            ..Default::default()
        },
        1_000.0,
    );
    {
        let st = fa.get_token_state_mut("0xht3").expect("state");
        patch_state_field(st, "_allHoldTokens", &Value::Null).expect("patch");
    }
    let mut t = tick("0xht3", "buy", 2_000.0, 1e-5);
    t.sender_address = Some("0xtrader".to_string());
    fa.process_tick(&t, ProcessOptions::js_default()).expect("tick").expect("tick");
    let cur = fa.get_token_state("0xht3").expect("state");
    assert_eq!(encode_state_field(cur, "_allHoldTokens"), Some(json!(1000)));
    assert_eq!(encode_state_field(cur, "_freshHoldTokens"), Some(json!(0)));
}
