mod support;

use richer_collector::abi::{is_address_shaped_word, keccak256_hex};
use richer_collector::config::*;
use richer_collector::quote_rate::*;
use richer_collector::router_events::*;
use richer_collector::tick_ring::*;
use richer_collector::token_create_backfill::*;
use richer_collector::topic0::*;
use richer_core::launch_price::{FLAP_LAUNCH_PRICE_BNB, FOURMEME_LAUNCH_PRICE_BNB};
use richer_collector::types::*;
use serde_json::json;

fn mk_row(tx: &str, bn: f64, li: f64) -> TickRow {
    TickRow {
        experiment_id: None,
        token_address: "0xtok".into(),
        tx_hash: tx.into(),
        log_index: li,
        trade_type: "buy".into(),
        trader_address: "0xtrader".into(),
        sender_address: None,
        price_bnb: 1.0,
        price_usd: None,
        bnb_amount: 1.0,
        token_amount: 1.0,
        price_outlier: false,
        block_number: bn,
        block_time: "1970-01-01T00:00:00.000Z".into(),
        received_at: "1970-01-01T00:00:00.000Z".into(),
        platform: "fourmeme".into(),
        quote_token: None,
    }
}

#[test]
fn topic0_keccak_matches_ethers_constants() {
    assert_eq!(keccak256_hex(b""), "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470");
    assert_eq!(keccak256_hex(b"Transfer(address,address,uint256)"),
        "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef");
    for (name, sig) in FM_EVENT_SIGS.iter() {
        let computed = topic0_of(sig);
        match *name {
            "TokenCreate" => assert_eq!(computed, FM_TOKEN_CREATE_TOPIC0),
            "TokenPurchase" => assert_eq!(computed, FM_TOKEN_PURCHASE_TOPIC0),
            "TokenSale" => assert_eq!(computed, FM_TOKEN_SALE_TOPIC0),
            "LiquidityAdded" => assert_eq!(computed, FM_LIQUIDITY_ADDED_TOPIC0),
            "TradeStop" => assert_eq!(computed, FM_TRADE_STOP_TOPIC0),
            _ => panic!("unknown"),
        }
        assert_eq!(fm_topic0_lookup(&computed).map(fm_event_name), Some(*name));
    }
    for (name, sig) in FL_EVENT_SIGS.iter() {
        let computed = topic0_of(sig);
        match *name {
            "TokenCreated" => assert_eq!(computed, FL_TOKEN_CREATED_TOPIC0),
            "TokenBought" => assert_eq!(computed, FL_TOKEN_BOUGHT_TOPIC0),
            "TokenSold" => assert_eq!(computed, FL_TOKEN_SOLD_TOPIC0),
            "LaunchedToDEX" => assert_eq!(computed, FL_LAUNCHED_TO_DEX_TOPIC0),
            "TokenQuoteSet" => assert_eq!(computed, FL_TOKEN_QUOTE_SET_TOPIC0),
            _ => panic!("unknown"),
        }
        assert_eq!(fl_topic0_lookup(&computed).map(fl_event_name), Some(*name));
    }
    assert_eq!(fl_whitelist_topics().len(), 5);
    assert_eq!(fm_whitelist_topics().len(), 5);
}

#[test]
fn config_defaults_and_two_layer_flush_interval() {
    let env = EnvConfig::new();
    // default.json section -> flushIntervalMs 500
    let fm_default = CollectorConfig::default_json_section(Platform::Fourmeme);
    let cfg = CollectorConfig::from_full_config(Platform::Fourmeme, &json!({"fourmemeWs": fm_default}), &env).unwrap();
    assert_eq!(cfg.tick_buffer.flush_interval_ms, 500.0);
    assert_eq!(cfg.tick_buffer.raw_flush_interval_ms, Some(500.0));
    assert_eq!(cfg.tick_buffer.flush_threshold, 100.0);
    assert_eq!(cfg.tick_buffer.batch_size, 500.0);
    assert_eq!(cfg.tick_buffer.alert_threshold_rows, 100000.0);
    assert_eq!(cfg.tick_buffer.alert_re_alert_ms, 600000.0);
    assert_eq!(cfg.min_tick_bnb, 0.001);
    assert_eq!(cfg.ping_interval_ms, 10000.0);
    assert_eq!(cfg.reconnect.min_delay_ms, 2000.0);
    assert_eq!(cfg.reconnect.max_delay_ms, 60000.0);
    assert_eq!(cfg.bnb_usd_refresh_ms, 60000.0);
    assert_eq!(cfg.quote_rate.ttl_ms, 30000.0);
    assert_eq!(cfg.quote_rate.retry_delay_ms, 1000.0);
    assert_eq!(cfg.quote_rate.retry_max_attempts, 3.0);
    assert_eq!(cfg.token_manager_v2, "0x5c952063c7fc8610ffdb798152d69f0b9550762b");
    assert_eq!(cfg.token_manager_v1, "0xec4549cadce5da21df6e6422d448034b5233bfbc");
    assert_eq!(cfg.subscribe_v1, false);
    assert_eq!(cfg.token_create_backfill, BackfillConfig::defaults());

    // missing section -> code fallback flushIntervalMs 2000
    let cfg2 = CollectorConfig::from_full_config(Platform::Fourmeme, &json!({"fourmemeWs": {}}), &env).unwrap();
    assert_eq!(cfg2.tick_buffer.flush_interval_ms, 2000.0);
    assert_eq!(cfg2.tick_buffer.raw_flush_interval_ms, None);
    assert_eq!(cfg2.tick_buffer.flush_threshold, 100.0);
    assert_eq!(cfg2.min_tick_bnb, 0.001);
    assert_eq!(cfg2.quote_rate.retry_delay_ms, 1000.0);

    // || vs ?? boundaries
    let cfg3 = CollectorConfig::from_full_config(
        Platform::Flap,
        &json!({"flapWs": {
            "tickBuffer": {"flushIntervalMs": 0, "flushThreshold": 0, "batchSize": 0, "alertThresholdRows": 0, "alertReAlertMs": 0},
            "minTickBnb": 0,
            "quoteRate": {"ttlMs": 0, "staleMaxMs": null, "negTtlMs": 0, "backfillRpcUrl": null, "fullBackfillMinutes": 0, "pendingBackfillMax": 0},
            "pingIntervalMs": 0,
            "reconnect": {"minDelayMs": 0, "maxDelayMs": 0},
            "bnbUsd": {"refreshMs": 0}
        }}),
        &env,
    ).unwrap();
    assert_eq!(cfg3.tick_buffer.flush_interval_ms, 2000.0); // || fallback
    assert_eq!(cfg3.tick_buffer.flush_threshold, 100.0);
    assert_eq!(cfg3.tick_buffer.batch_size, 500.0);
    assert_eq!(cfg3.tick_buffer.alert_threshold_rows, 0.0); // ?? keeps 0
    assert_eq!(cfg3.tick_buffer.alert_re_alert_ms, 0.0);
    assert_eq!(cfg3.min_tick_bnb, 0.0);
    assert_eq!(cfg3.quote_rate.ttl_ms, 0.0); // ?? keeps 0
    assert_eq!(cfg3.quote_rate.stale_max_ms, 300000.0); // null -> fallback
    assert_eq!(cfg3.quote_rate.neg_ttl_ms, 0.0);
    assert_eq!(cfg3.quote_rate.full_backfill_minutes, 0.0);
    assert_eq!(cfg3.quote_rate.pending_backfill_max, 0.0);
    assert_eq!(cfg3.quote_rate.backfill_rpc_url, None);
    assert_eq!(cfg3.ping_interval_ms, 10000.0);
    assert_eq!(cfg3.reconnect.min_delay_ms, 2000.0);
    assert_eq!(cfg3.bnb_usd_refresh_ms, 60000.0);
    assert_eq!(cfg3.portal, "");

    let flap_default = CollectorConfig::default_json_section(Platform::Flap);
    let cf = CollectorConfig::from_full_config(Platform::Flap, &json!({"flapWs": flap_default}), &env).unwrap();
    assert_eq!(cf.quote_rate.backfill_rpc_url.as_deref(), Some("ankrFromEnv"));
    assert_eq!(cf.quote_rate.full_backfill_minutes, 43200.0);
    assert_eq!(cf.quote_rate.pending_backfill_max, 50000.0);
    assert_eq!(cf.tick_buffer.flush_interval_ms, 500.0);
}

#[test]
fn config_endpoint_and_ankr_url_resolution() {
    let env = EnvConfig::from_pairs(&[("ANKR_API_KEY", "k123456789012345678901")]);
    let cfg = CollectorConfig::from_section(Platform::Fourmeme, &json!({"endpointFrom": "env"}), &env).unwrap();
    assert_eq!(cfg.ws_url.as_deref(), Some("wss://rpc.ankr.com/bsc/ws/k123456789012345678901"));
    let env2 = EnvConfig::from_pairs(&[("ANKR_WS_URL", "wss://rpc.ankr.com/bsc/ws/abc123456789012345678901")]);
    let cfg2 = CollectorConfig::from_section(Platform::Flap, &json!({"endpointFrom": "env"}), &env2).unwrap();
    assert_eq!(cfg2.ws_url.as_deref(), Some("wss://rpc.ankr.com/bsc/ws/abc123456789012345678901"));
    assert_eq!(
        resolve_ankr_http_from_env(&env2).as_deref(),
        Some("https://rpc.ankr.com/bsc/abc123456789012345678901")
    );
    // tail 'ws' not key
    let env3 = EnvConfig::from_pairs(&[("ANKR_WS_URL", "wss://rpc.ankr.com/bsc/ws")]);
    assert_eq!(resolve_ankr_http_from_env(&env3), None);
    // explicit endpoint
    let cfg3 = CollectorConfig::from_section(Platform::Fourmeme, &json!({"endpoint": "wss://x"}), &EnvConfig::new()).unwrap();
    assert_eq!(cfg3.ws_url.as_deref(), Some("wss://x"));
    let cfg4 = CollectorConfig::from_section(Platform::Fourmeme, &json!({"endpointFrom": "env"}), &EnvConfig::new()).unwrap();
    assert_eq!(cfg4.ws_url, None);
}

#[test]
fn sender_resolve_config_defaults_and_barriers() {
    let cfg = SenderResolveConfig::from_json(None);
    assert_eq!(cfg.enabled, false);
    assert_eq!(cfg.rpc_mode, "urls");
    assert_eq!(cfg.concurrency, 4.0);
    assert_eq!(cfg.backlog_limit, 20000.0);
    assert_eq!(cfg.retry_limit, 2.0);
    assert_eq!(cfg.retry_delay_ms, 3000.0);
    assert_eq!(cfg.kind_cache_limit, 200000.0);
    assert_eq!(cfg.tx_from_cache_limit, 50000.0);
    assert_eq!(cfg.log_every, 10000.0);
    assert_eq!(cfg.call_timeout_ms, 0.0);
    assert_eq!(cfg.block_cache_limit, 16.0);
    assert_eq!(cfg.router_event_map_limit, 50000.0);
    assert_eq!(cfg.router_event_map, true);
    assert_eq!(cfg.seq_cache_limit, 100000.0);
    assert_eq!(cfg.shape_breaker_threshold, 10.0);
    assert_eq!(cfg.shape_breaker_pause_ms, 600000.0);
    assert_eq!(cfg.wss_inflight_limit, 32.0);
    assert_eq!(cfg.wss_request_timeout_ms, 8000.0);
    assert_eq!(cfg.wss_error_breaker_threshold, 5.0);
    assert_eq!(cfg.wss_cooldown_ms, 600000.0);

    let c = SenderResolveConfig::from_json(Some(&json!({"enabled": true, "concurrency": 8, "routerEventMap": false})));
    assert!(c.enabled);
    assert_eq!(c.concurrency, 8.0);
    assert_eq!(c.router_event_map, false);
    let urls = c.resolve_rpc_urls(&EnvConfig::new()).unwrap();
    assert_eq!(urls.len(), 5);
    let mut c2 = SenderResolveConfig::default_config();
    c2.rpc_mode = "ankrFromEnv".into();
    assert!(c2.resolve_rpc_urls(&EnvConfig::new()).is_err());
    c2.resolve_rpc_urls(&EnvConfig::from_pairs(&[("ANKR_API_KEY", "k123456789012345678901")])).unwrap();
}

#[test]
fn backfill_normalize_plan_and_errors() {
    assert_eq!(normalize_token_create_backfill_config(None).unwrap(), BackfillConfig::defaults());
    assert_eq!(normalize_token_create_backfill_config(Some(&json!(true))).unwrap(), BackfillConfig::defaults());
    assert_eq!(normalize_token_create_backfill_config(Some(&json!(false))).unwrap().enabled, false);
    assert_eq!(normalize_token_create_backfill_config(Some(&json!(null))).unwrap(), BackfillConfig::defaults());
    assert_eq!(
        normalize_token_create_backfill_config(Some(&json!([]))).unwrap_err(),
        "tokenCreateBackfill 配置须为对象、boolean 或 false"
    );
    assert_eq!(
        normalize_token_create_backfill_config(Some(&json!("x"))).unwrap_err(),
        "tokenCreateBackfill 配置须为对象、boolean 或 false"
    );
    let c = normalize_token_create_backfill_config(Some(&json!({"enabled": false, "maxBlocks": 10, "overlapBlocks": 0, "chunkBlocks": 5, "rpcUrl": "http://r"}))).unwrap();
    assert_eq!(c.enabled, false);
    assert_eq!(c.max_blocks, 10.0);
    assert_eq!(c.overlap_blocks, 0.0);
    assert_eq!(c.chunk_blocks, 5.0);
    assert_eq!(c.rpc_url.as_deref(), Some("http://r"));
    assert_eq!(
        normalize_token_create_backfill_config(Some(&json!({"enabled": 1}))).unwrap_err(),
        "tokenCreateBackfill.enabled 须为 boolean，实际 1"
    );
    assert_eq!(
        normalize_token_create_backfill_config(Some(&json!({"maxBlocks": 0}))).unwrap_err(),
        "tokenCreateBackfill.maxBlocks 须为正整数，实际 0"
    );
    assert_eq!(
        normalize_token_create_backfill_config(Some(&json!({"chunkBlocks": 1.5}))).unwrap_err(),
        "tokenCreateBackfill.chunkBlocks 须为正整数，实际 1.5"
    );
    assert_eq!(
        normalize_token_create_backfill_config(Some(&json!({"overlapBlocks": -1}))).unwrap_err(),
        "tokenCreateBackfill.overlapBlocks 须为非负整数，实际 -1"
    );
    assert_eq!(
        normalize_token_create_backfill_config(Some(&json!({"rpcUrl": 1}))).unwrap_err(),
        "tokenCreateBackfill.rpcUrl 须为字符串或 null"
    );

    let p = |wm, head, ov, mb| plan_token_create_backfill_range(wm, head, ov, mb).map(|r| (r.from_block, r.to_block, r.truncated));
    assert_eq!(p(1000.0, 1100.0, 50.0, 20000.0), Some((950, 1100, false)));
    assert_eq!(p(1000.0, 1100.0, 50.0, 100.0), Some((1001, 1100, true)));
    assert_eq!(p(5.0, 1100.0, 50.0, 20000.0), Some((0, 1100, false)));
    assert_eq!(p(1200.0, 1100.0, 10.0, 20000.0), None);
    assert_eq!(p(f64::NAN, 1.0, 1.0, 10.0), None);
    assert_eq!(p(1.0, -1.0, 1.0, 10.0), None);
}

#[test]
fn quote_math_numeric_examples() {
    assert_eq!(p0_bnb("14100000000000000000", 1.0).unwrap(), 4.496208e-9);
    assert_eq!(p0_bnb("14100000000000000000", 0.01).unwrap(), 4.4962080000000004e-11);
    assert_eq!(FOURMEME_LAUNCH_PRICE_BNB, 4.496173469e-9);
    assert_eq!(FLAP_LAUNCH_PRICE_BNB, 5.546337995470633e-9);
    assert!(is_dust_v2_wbnb_reserve("9999999999999999", 0.01));
    assert!(!is_dust_v2_wbnb_reserve("10000000000000000", 0.01));
    assert!(is_dust_v2_wbnb_reserve("14201060353170", 0.01));
    assert!(!is_dust_v2_wbnb_reserve("500000000000000000", 0.5));
    assert!(is_dust_v2_wbnb_reserve("499999999999999999", 0.5));

    // V2: quote 6dec, token0=quote, r0=1000e6, r1=2e18 => 0.002
    let q = "0xq";
    let rate = v2_rate("1000000000", "2000000000000000000", q, q, 6.0).unwrap().unwrap();
    assert!((rate - 0.002).abs() < 1e-12);
    let rate_rev = v2_rate("2000000000000000000", "1000000000", "0xwbnb", q, 6.0).unwrap().unwrap();
    assert!((rate_rev - 0.002).abs() < 1e-12);
    assert!(v2_rate("0", "1", q, q, 6.0).unwrap().is_none());

    // V3 sqrtP = floor(2^96 * sqrt(2))
    let sqrtp = "112045541949572279837463876454";
    let r18 = v3_other_per_quote(sqrtp, q, q, 18.0).unwrap();
    assert!((r18 - 2.0000000000000004).abs() < 1e-12);
    let r6 = v3_other_per_quote(sqrtp, q, q, 6.0).unwrap();
    assert!((r6 - 2.0000000000000004e-12).abs() < 1e-18);
    let r6_rev = v3_other_per_quote(sqrtp, "0xwbnb", q, 6.0).unwrap();
    assert!((r6_rev - 4.999999999999999e-13).abs() < 1e-20);
    assert!(v3_other_per_quote("0", q, q, 18.0).is_none());
}

#[test]
fn quote_rate_cache_ttl_swr_negative_decisions() {
    let mut c = QuoteRateCache::new(30000.0, 300000.0, 60000.0);
    assert_eq!(c.decide("q", 1000.0), ConversionDecision::Refresh);
    c.set_result("q", Some(0.5), 1000.0);
    assert_eq!(c.decide("q", 2000.0), ConversionDecision::PositiveFresh(0.5));
    assert_eq!(c.decide("q", 30999.0), ConversionDecision::PositiveFresh(0.5));
    assert_eq!(c.decide("q", 31000.0), ConversionDecision::StaleUseOld(0.5));
    assert_eq!(c.decide("q", 300999.0), ConversionDecision::StaleUseOld(0.5));
    assert_eq!(c.decide("q", 301000.0), ConversionDecision::Refresh);
    c.set_result("q", None, 1000.0);
    assert_eq!(c.decide("q", 60999.0), ConversionDecision::NegativeFresh);
    assert_eq!(c.decide("q", 61000.0), ConversionDecision::Refresh);
    c.set_negative("q2", 500.0);
    assert_eq!(c.decide("q2", 500.0), ConversionDecision::NegativeFresh);
}

#[test]
fn router_events_table_and_shape_gate() {
    let pad_aa = format!("{:0>64}", "aa".repeat(20));
    let pad_bb = format!("{:0>64}", "bb".repeat(20));
    let log = json!({
        "address": GMGN_ROUTER_ADDRESS,
        "topics": [ROUTER_SWAP_TOPIC0, format!("0x{}", pad_aa), format!("0x{}", pad_bb)],
        "transactionHash": "0x1212121212121212121212121212121212121212121212121212121212121212",
        "data": "0x"
    });
    let r = extract_router_event_users(&log).unwrap().unwrap();
    assert_eq!(r.tx_hash, "0x1212121212121212121212121212121212121212121212121212121212121212");
    assert_eq!(r.users, vec![format!("0x{}", "aa".repeat(20)), format!("0x{}", "bb".repeat(20))]);
    // Fee only slot 2
    let fee = json!({
        "address": GMGN_ROUTER_ADDRESS,
        "topics": [ROUTER_FEE_TOPIC0, format!("0x{}", pad_aa), format!("0x{}", pad_bb)],
        "transactionHash": "0xAB",
        "data": "0x"
    });
    let r = extract_router_event_users(&fee).unwrap().unwrap();
    assert_eq!(r.tx_hash, "0xab");
    assert_eq!(r.users, vec![format!("0x{}", "bb".repeat(20))]);

    // 01a2 three topics
    for t in [R01A2_EVT1_TOPIC0, R01A2_EVT2_TOPIC0, R01A2_EVT3_TOPIC0] {
        let l = json!({"address": R01A2_ROUTER_ADDRESS, "topics": [t, format!("0x{}", pad_aa)], "transactionHash": "0x1"});
        assert_eq!(extract_router_event_users(&l).unwrap().unwrap().users.len(), 1);
    }
    // d36b data words [0,3]
    let data = format!("0x{}{}{}{}{}", pad_aa, "11".repeat(32), "22".repeat(32), pad_bb, "33".repeat(32));
    let dlog = json!({"address": RD36B_ROUTER_ADDRESS, "topics": [ANON_SWAP_TOPIC0], "transactionHash": "0x2", "data": data});
    let r = extract_router_event_users(&dlog).unwrap().unwrap();
    assert_eq!(r.users, vec![format!("0x{}", "aa".repeat(20))]);
    // word0 sentinel Eeee skipped, word2 user (5994)
    let eeee = "e".repeat(40);
    let front_data = format!("0x{}{}{}", pad_bb, "22".repeat(32), pad_aa);
    let flog = json!({"address": FRONT5994_ADDRESS, "topics": [FRONT5994_TOPIC0], "transactionHash": "0x3", "data": front_data});
    assert_eq!(extract_router_event_users(&flog).unwrap().unwrap().users, vec![format!("0x{}", "aa".repeat(20))]);
    // all-zero excluded
    assert!(!is_address_shaped_word(&format!("{:0>64}", "0")));
    assert!(!is_address_shaped_word(&eeee));
    let short = json!({"address": GMGN_ROUTER_ADDRESS, "topics": [ANON_SWAP_TOPIC0], "transactionHash": "0x4", "data": "0x1234"});
    // unknown combo for GMGN anon topic -> null
    assert!(extract_router_event_users(&short).unwrap().is_none());

    // malformed topics: TypeError exact
    let l = json!({"address": GMGN_ROUTER_ADDRESS, "topics": [null], "transactionHash": "0x1"});
    let e = extract_router_event_users(&l).unwrap_err();
    assert_eq!(e.name(), "TypeError");
    assert_eq!(e.message(), "Cannot read properties of null (reading 'toLowerCase')");
    let l = json!({"address": GMGN_ROUTER_ADDRESS, "topics": [123], "transactionHash": "0x1"});
    let e = extract_router_event_users(&l).unwrap_err();
    assert_eq!(e.message(), "topics[0].toLowerCase is not a function");
    let l = json!({"address": GMGN_ROUTER_ADDRESS, "topics": [ROUTER_SWAP_TOPIC0, null], "transactionHash": "0x1"});
    let r = extract_router_event_users(&l).unwrap();
    assert!(r.is_none()); // topics[1] null skipped, topics[2] missing -> no users -> null
    // unknown address + [null] -> null no throw
    let l = json!({"address": "0xdeadbeef", "topics": [null], "transactionHash": "0x1"});
    assert!(extract_router_event_users(&l).unwrap().is_none());
    let l = json!({"address": GMGN_ROUTER_ADDRESS, "topics": [], "transactionHash": "0x1"});
    assert!(extract_router_event_users(&l).unwrap().is_none());
    let l = json!({"address": GMGN_ROUTER_ADDRESS, "topics": [ROUTER_SWAP_TOPIC0], "transactionHash": ""});
    assert!(extract_router_event_users(&l).unwrap().is_none());
    let l = json!({"topics": [ROUTER_SWAP_TOPIC0], "transactionHash": "0x1"});
    assert!(extract_router_event_users(&l).unwrap().is_none());

    // subscription exact
    let sub = router_event_subscription();
    assert_eq!(sub["address"].as_array().unwrap().len(), 6);
    assert_eq!(sub["address"][0], GMGN_ROUTER_ADDRESS);
    assert_eq!(sub["topics"][0].as_array().unwrap().len(), 7);
}

#[test]
fn tick_ring_pull_and_ordering() {
    let mut ring = TokenRing::new();
    // unsown 10 rows -> partial
    for i in 0..10 {
        let mut r = mk_row(&format!("0x{}", i), 100.0, i as f64);
        r.token_address = "0xt".into();
        ring.push(&r, 1000.0);
    }
    let p = ring.pull("0xt", 3000, 300).unwrap();
    assert_eq!(p.rows.len(), 10);
    assert_eq!(p.anchor_tick_count, 10);
    assert!(!p.capped);
    assert!(p.partial);
    assert_eq!(ring.stats.ring_partial_pulls, 1);

    // disorder sort: (5,2,'z'),(5,1,'a'),(4,9,'b') -> ['b','a','z']
    let mut ring2 = TokenRing::new();
    ring2.seed("0xd", 0.0);
    for (bn, li, tx) in [(5.0, 2.0, "z"), (5.0, 1.0, "a"), (4.0, 9.0, "b")] {
        let mut r = mk_row(tx, bn, li);
        r.token_address = "0xd".into();
        ring2.push(&r, 10.0);
    }
    let rows: Vec<String> = ring2.pull("0xd", 3000, 300).unwrap().rows.into_iter().map(|r| r.tx_hash).collect();
    assert_eq!(rows, vec!["b", "a", "z"]);
    assert!(!ring2.entries.get("0xd").unwrap().partial);
    assert_eq!(ring2.stats.ring_partial_pulls, 0);

    // 3500 rows seeded partial false -> 3300 rows capped
    let mut ring3 = TokenRing::new();
    ring3.seed("0xbig", 0.0);
    for i in 0..3500 {
        let mut r = mk_row(&format!("0x{}", i), i as f64, 0.0);
        r.token_address = "0xbig".into();
        ring3.push(&r, 10.0);
    }
    let p = ring3.pull("0xbig", 3000, 300).unwrap();
    assert_eq!(p.rows.len(), 3300);
    assert_eq!(p.anchor_tick_count, 3000);
    assert!(p.capped);
    assert!(!p.partial);
    assert_eq!(p.rows[0].tx_hash, "0x0");
    assert_eq!(p.rows[299].tx_hash, "0x299");
    assert_eq!(p.rows[300].tx_hash, "0x500");
    assert_eq!(p.rows[3299].tx_hash, "0x3499");

    // 3200 overlap dedupe
    let mut ring4 = TokenRing::new();
    ring4.seed("0xo", 0.0);
    for i in 0..3200 {
        let mut r = mk_row(&format!("0x{}", i), i as f64, 0.0);
        r.token_address = "0xo".into();
        ring4.push(&r, 10.0);
    }
    let p = ring4.pull("0xo", 3000, 300).unwrap();
    assert_eq!(p.rows.len(), 3200);
    assert_eq!(p.rows[0].tx_hash, "0x0");
    assert_eq!(p.rows[299].tx_hash, "0x299");
    assert_eq!(p.rows[300].tx_hash, "0x300");

    // sweep 59 vs 61 min
    ring3.sweep(10.0 + 59.0 * 60_000.0);
    assert_eq!(ring3.len(), 1);
    ring3.sweep(10.0 + 61.0 * 60_000.0);
    assert_eq!(ring3.len(), 0);
    assert_eq!(ring3.stats.ring_swept, 1);
    assert!(ring3.pull("0xbig", 3000, 300).is_none());
    assert!(ring.pull("missing", 3000, 300).is_none());

    // seed does not upgrade partial
    let mut ring5 = TokenRing::new();
    let mut r = mk_row("x", 1.0, 0.0);
    r.token_address = "0xp".into();
    ring5.push(&r, 1.0);
    ring5.seed("0xp", 2.0);
    assert!(ring5.entries.get("0xp").unwrap().partial);
    assert_eq!(ring5.entries.get("0xp").unwrap().total, 1);
}

#[test]
fn router_non_ascii_malformed_data_no_panic() {
    use richer_collector::router_events::*;
    // 63 'a' + 'é' (2 UTF-8 bytes, 1 UTF-16 unit) + 10 'b': JS data.length=76,
    // slice(2,66) yields 64 chars starting with 'a' -> shape gate false -> null.
    let data = format!("0x{}{}{}", "a".repeat(63), "é", "b".repeat(10));
    let log = serde_json::json!({
        "address": RD36B_ROUTER_ADDRESS,
        "topics": [ANON_SWAP_TOPIC0, RD36B_ROUTER_ADDRESS],
        "data": data,
        "transactionHash": "0xdeadbeef",
    });
    assert_eq!(extract_router_event_users(&log), Ok(None));
    assert!(!richer_collector::abi::is_address_shaped_word(&"é".repeat(64)));
    let word = format!("{}{}", "0".repeat(24), "a".repeat(38) + "é");
    assert!(!richer_collector::abi::is_address_shaped_word(&word));
}
