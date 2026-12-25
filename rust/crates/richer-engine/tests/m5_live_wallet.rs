//! M5 live wallet/trader initialization matrix (traders-live §4.8.1).

mod m5_orchestration_support;

use m5_orchestration_support::*;
use richer_engine::config::apply_ws_config;
use richer_engine::r#abstract::lifecycle::EngineMode;
use serde_json::{json, Value};

fn live_world() -> World {
    World::new(WorldOpts {
        mode: EngineMode::Live,
        ..WorldOpts::default()
    })
}

fn wallet_engine(config: Value) -> World {
    let mut w = live_world();
    w.engine.experiment_config = config;
    w
}

#[test]
fn missing_wallet_config_throws_exact_message() {
    let mut w = wallet_engine(json!({}));
    let err = w.engine.initialize_live_trader().unwrap_err();
    assert_eq!(err.message(), "live 实验缺少钱包配置 (config.wallet)");
    let mut w = wallet_engine(json!({"wallet": null}));
    let err = w.engine.initialize_live_trader().unwrap_err();
    assert_eq!(err.message(), "live 实验缺少钱包配置 (config.wallet)");
    // JS falsy wallet values ("" / 0 / false) also hit the outer guard.
    for falsy in [json!(""), json!(0), json!(false)] {
        let mut w = wallet_engine(json!({"wallet": falsy}));
        let err = w.engine.initialize_live_trader().unwrap_err();
        assert_eq!(err.message(), "live 实验缺少钱包配置 (config.wallet)");
    }
}

#[test]
fn executor_and_private_key_mutually_exclusive() {
    let mut w = wallet_engine(json!({
        "wallet": {"executorId": "ex1", "address": FAKE_WALLET_ADDRESS, "privateKey": "enc:pk"}
    }));
    let err = w.engine.initialize_live_trader().unwrap_err();
    assert_eq!(
        err.message(),
        "config.wallet.executorId 与 privateKey 互斥（钱包双源只能选一）"
    );
}

#[test]
fn config_private_key_path_success_and_missing_fields() {
    let mut w = wallet_engine(json!({
        "wallet": {"address": FAKE_WALLET_ADDRESS, "privateKey": format!("enc:{FAKE_PRIVATE_KEY}")}
    }));
    w.engine.initialize_live_trader().unwrap();
    assert_eq!(w.engine.wallet_address.as_deref(), Some(FAKE_WALLET_ADDRESS));
    assert_eq!(w.engine.wallet_source.as_deref(), Some("config"));
    assert_eq!(w.engine.live_traders.len(), 1);
    assert_eq!(w.engine.live_primary_platform.as_deref(), Some("fourmeme"));
    {
        let hub = w.live.lock().unwrap();
        assert_eq!(hub.created.len(), 1);
        assert_eq!(hub.created[0].0, "fourmeme");
        assert_eq!(hub.decrypt_calls.len(), 1);
        let d = hub.domains.get("fourmeme").unwrap();
        assert_eq!(d.set_wallet_calls, vec![FAKE_PRIVATE_KEY.to_string()]);
        assert_eq!(d.share_calls, 0);
        assert_eq!(d.get_native_balance_calls, 1);
        assert_eq!(d.prefetch_calls, 1);
        assert_eq!(d.tx_wait_timeout_ms, Some(120000.0));
    }
    assert!(w.logger.contains("✅ live 交易器就绪 | 钱包 0x1111111111111111111111111111111111111111 链上 1.0 BNB（reserve 0.01） BNB/USD≈300 滑点 5% gas≤10gwei"));
    assert!(w
        .logger
        .contains("⛽ live 执行层 | gas 竞价=4×/最低 0.2 gwei/上限 10 gwei | 高税拒买阈值=300 bps"));

    // missing address
    let mut w = wallet_engine(json!({"wallet": {"privateKey": "enc:pk"}}));
    let err = w.engine.initialize_live_trader().unwrap_err();
    assert_eq!(
        err.message(),
        "live 实验缺少钱包配置 (config.wallet.address / config.wallet.privateKey 或 config.wallet.executorId)"
    );
    // missing privateKey
    let mut w = wallet_engine(json!({"wallet": {"address": FAKE_WALLET_ADDRESS}}));
    let err = w.engine.initialize_live_trader().unwrap_err();
    assert_eq!(
        err.message(),
        "live 实验缺少钱包配置 (config.wallet.address / config.wallet.privateKey 或 config.wallet.executorId)"
    );
    // decrypt failure
    let mut w = wallet_engine(json!({
        "wallet": {"address": FAKE_WALLET_ADDRESS, "privateKey": "corrupt"}
    }));
    let err = w.engine.initialize_live_trader().unwrap_err();
    assert_eq!(err.message(), "钱包私钥解密失败: 数据解密失败");
}

#[test]
fn executor_path_loading_validation_and_reserve_native_shapes() {
    // success: executor reserve_native applies when ws.live has no own key
    let mut w = wallet_engine(json!({"wallet": {"executorId": "ex1"}}));
    w.executors.0.borrow_mut().rows.insert(
        "ex1".into(),
        json!({
            "name": "Executor One",
            "address": FAKE_WALLET_ADDRESS,
            "auth_token": "enc:pk-executor",
            "blockchain": "bsc",
            "reserve_native": 0.25
        }),
    );
    w.engine.initialize_live_trader().unwrap();
    assert_eq!(w.engine.wallet_source.as_deref(), Some("executor:Executor One"));
    assert_eq!(w.engine.reserve_native.value_of(), "0.25");
    assert_eq!(w.engine.wallet_address.as_deref(), Some(FAKE_WALLET_ADDRESS));
    {
        let hub = w.live.lock().unwrap();
        assert_eq!(
            hub.calls.iter().filter(|c| matches!(c, LiveCall::SetWallet { private_key, .. } if private_key == "pk-executor")).count(),
            1
        );
    }

    // O-23 accepted parity: merged ws.live own reserveNative shadows executor value
    let mut w = wallet_engine(json!({"wallet": {"executorId": "ex1"}}));
    w.engine.ws_merged = json!({"live": {"reserveNative": 0.01}});
    w.engine.ws = apply_ws_config(&w.engine.ws_merged);
    w.executors.0.borrow_mut().rows.insert(
        "ex1".into(),
        json!({
            "name": "Executor One",
            "address": FAKE_WALLET_ADDRESS,
            "auth_token": "enc:pk",
            "blockchain": "bsc",
            "reserve_native": 0.25
        }),
    );
    w.engine.initialize_live_trader().unwrap();
    assert_eq!(w.engine.reserve_native.value_of(), "0.01");

    // experiment live object without reserveNative key → executor value applies
    let mut w = wallet_engine(json!({"wallet": {"executorId": "ex1"}}));
    w.engine.ws_merged = json!({"live": {"gasStrategy": "dynamic"}});
    w.engine.ws = apply_ws_config(&w.engine.ws_merged);
    w.executors.0.borrow_mut().rows.insert(
        "ex1".into(),
        json!({
            "name": "Executor One",
            "address": FAKE_WALLET_ADDRESS,
            "auth_token": "enc:pk",
            "blockchain": "bsc",
            "reserve_native": "0.4"
        }),
    );
    w.engine.initialize_live_trader().unwrap();
    assert_eq!(w.engine.reserve_native.value_of(), "0.4");

    // executor not found
    let mut w = wallet_engine(json!({"wallet": {"executorId": "missing"}}));
    let err = w.engine.initialize_live_trader().unwrap_err();
    assert_eq!(err.message(), "执行器加载失败: missing 不存在");

    // executor db error
    let mut w = wallet_engine(json!({"wallet": {"executorId": "ex1"}}));
    w.executors.0.borrow_mut().fail.insert("ex1".into(), "db down".into());
    let err = w.engine.initialize_live_trader().unwrap_err();
    assert_eq!(err.message(), "执行器加载失败: ex1 db down");

    // blockchain mismatch
    let mut w = wallet_engine(json!({"wallet": {"executorId": "ex1"}}));
    w.executors.0.borrow_mut().rows.insert(
        "ex1".into(),
        json!({
            "name": "E", "address": FAKE_WALLET_ADDRESS, "auth_token": "enc:pk",
            "blockchain": "eth", "reserve_native": 0.1
        }),
    );
    let err = w.engine.initialize_live_trader().unwrap_err();
    assert_eq!(err.message(), "执行器区块链不符: eth（BSC-only）");

    // blockchain null → JS template renders `null` (not `undefined`)
    let mut w = wallet_engine(json!({"wallet": {"executorId": "ex1"}}));
    w.executors.0.borrow_mut().rows.insert(
        "ex1".into(),
        json!({
            "name": "E", "address": FAKE_WALLET_ADDRESS, "auth_token": "enc:pk",
            "blockchain": null, "reserve_native": 0.1
        }),
    );
    let err = w.engine.initialize_live_trader().unwrap_err();
    assert_eq!(err.message(), "执行器区块链不符: null（BSC-only）");

    // decrypt failure
    let mut w = wallet_engine(json!({"wallet": {"executorId": "ex1"}}));
    w.executors.0.borrow_mut().rows.insert(
        "ex1".into(),
        json!({
            "name": "E", "address": FAKE_WALLET_ADDRESS, "auth_token": "bad-token",
            "blockchain": "bsc", "reserve_native": 0.1
        }),
    );
    let err = w.engine.initialize_live_trader().unwrap_err();
    assert_eq!(
        err.message(),
        "执行器私钥解密失败（auth_token 可能损坏）: 数据解密失败"
    );
}

#[test]
fn wallet_address_mismatch_suffixes() {
    // config source
    let mut w = wallet_engine(json!({
        "wallet": {"address": FAKE_WALLET_ADDRESS, "privateKey": "enc:pk"}
    }));
    w.live.lock().unwrap().wallet_address_override =
        Some("0xdeadbeef00000000000000000000000000000000".into());
    let err = w.engine.initialize_live_trader().unwrap_err();
    assert_eq!(
        err.message(),
        "钱包地址不一致: 私钥推导 0xdeadbeef00000000000000000000000000000000 ≠ 配置 0x1111111111111111111111111111111111111111（检查 config.wallet）"
    );
    // executor source
    let mut w = wallet_engine(json!({"wallet": {"executorId": "ex1"}}));
    w.executors.0.borrow_mut().rows.insert(
        "ex1".into(),
        json!({
            "name": "E", "address": FAKE_WALLET_ADDRESS, "auth_token": "enc:pk",
            "blockchain": "bsc", "reserve_native": 0.1
        }),
    );
    w.live.lock().unwrap().wallet_address_override =
        Some("0xdeadbeef00000000000000000000000000000000".into());
    let err = w.engine.initialize_live_trader().unwrap_err();
    assert_eq!(
        err.message(),
        "钱包地址不一致: 私钥推导 0xdeadbeef00000000000000000000000000000000 ≠ 配置 0x1111111111111111111111111111111111111111（执行器表数据损坏，检查 executors 行）"
    );
}

fn init_with_env(env: &[(&str, &str)]) -> World {
    let mut w = wallet_engine(json!({
        "wallet": {"address": FAKE_WALLET_ADDRESS, "privateKey": "enc:pk"}
    }));
    {
        let mut m = w.env_map.borrow_mut();
        for (k, v) in env {
            m.insert((*k).to_string(), (*v).to_string());
        }
    }
    w.engine.initialize_live_trader().unwrap();
    w
}

#[test]
fn rpc_resolution_priority_and_public_fallback() {
    // ANKR_HTTP_RPC_URL highest
    let w = init_with_env(&[
        ("ANKR_HTTP_RPC_URL", "https://ankr-http"),
        ("ANKR_API_KEY", "key"),
        ("ANKR_WS_URL", "wss://rpc.ankr.com/bsc/ws/abcdef/"),
    ]);
    assert_eq!(
        w.live.lock().unwrap().created[0].1.as_deref(),
        Some("https://ankr-http")
    );
    assert!(w.logger.contains("发单 RPC: ANKR HTTP（与 WSS 同源账号）"));

    // ANKR_API_KEY second
    let w = init_with_env(&[("ANKR_API_KEY", "key123")]);
    assert_eq!(
        w.live.lock().unwrap().created[0].1.as_deref(),
        Some("https://rpc.ankr.com/bsc/key123")
    );

    // ANKR_WS_URL key extraction
    let w = init_with_env(&[("ANKR_WS_URL", "wss://rpc.ankr.com/bsc/ws/abcdef0123/")]);
    assert_eq!(
        w.live.lock().unwrap().created[0].1.as_deref(),
        Some("https://rpc.ankr.com/bsc/abcdef0123")
    );

    // no env → public node fallback (no rpc url passed)
    let w = init_with_env(&[]);
    assert_eq!(w.live.lock().unwrap().created[0].1, None);
    assert!(w
        .logger
        .contains("发单 RPC: 公共节点（未配置 ANKR_HTTP_RPC_URL/ANKR_API_KEY/ANKR_WS_URL，有限流风险）"));

    // malformed ws url is not extracted
    let w = init_with_env(&[("ANKR_WS_URL", "wss://rpc.ankr.com/bsc/ws/XYZ/")]);
    assert_eq!(w.live.lock().unwrap().created[0].1, None);
}

#[test]
fn trader_config_forwards_gas_tax_rpc_and_network() {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        ..WorldOpts::default()
    });
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(
        pack,
        json!({
            "tradeAmount": 0.1,
            "fourmemeWs": {"live": {
                "gasStrategy": "pinned",
                "gasBidMultiplier": 3,
                "gasBidMinGwei": 0.5,
                "maxTaxBps": 250
            }}
        }),
    )
    .unwrap();
    let cfgs = w.live.lock().unwrap().trader_configs.clone();
    assert_eq!(cfgs.len(), 1);
    assert_eq!(cfgs[0].0, "fourmeme");
    let c = &cfgs[0].1;
    assert_eq!(c["blockchain"], "bsc");
    assert_eq!(c["chain"], "bsc");
    assert_eq!(c["gasStrategy"], "pinned");
    assert_eq!(c["gasBidMultiplier"], 3);
    assert_eq!(c["gasBidMinGwei"], 0.5);
    assert_eq!(c["maxTaxBps"], 250);
    assert!(c.get("network").is_none()); // no ANKR env → public fallback
}

#[test]
fn dual_platform_traders_set_wallet_then_share_signer_and_single_platform_no_share() {
    let mut w = wallet_engine(json!({
        "wallet": {"address": FAKE_WALLET_ADDRESS, "privateKey": "enc:pk"}
    }));
    w.engine.platforms = vec!["fourmeme".into(), "flap".into()];
    w.engine.initialize_live_trader().unwrap();
    assert_eq!(w.engine.live_traders.len(), 2);
    assert_eq!(w.engine.live_primary_platform.as_deref(), Some("fourmeme"));
    {
        let hub = w.live.lock().unwrap();
        assert_eq!(
            hub.created.iter().map(|(k, _)| k.as_str()).collect::<Vec<_>>(),
            vec!["fourmeme", "flap"]
        );
        let f = hub.domains.get("fourmeme").unwrap();
        let p = hub.domains.get("flap").unwrap();
        assert_eq!(f.set_wallet_calls, vec!["pk".to_string()]);
        assert_eq!(p.set_wallet_calls, vec!["pk".to_string()]);
        assert_eq!(f.share_calls, 0);
        assert_eq!(p.share_calls, 1);
        assert_eq!(p.share_from, vec![FAKE_WALLET_ADDRESS.to_string()]);
        // shared signer: flap domain now has same private key from first trader
        assert_eq!(p.wallet_pk.as_deref(), Some("pk"));
    }
    // single platform never calls shareSignerFrom
    let w = init_with_env(&[]);
    assert_eq!(w.live.lock().unwrap().domains.get("fourmeme").unwrap().share_calls, 0);
}

#[test]
fn unknown_platform_fails_closed_without_creating_trader() {
    let mut w = wallet_engine(json!({
        "wallet": {"address": FAKE_WALLET_ADDRESS, "privateKey": "enc:pk"}
    }));
    w.engine.platforms = vec!["gang".into()];
    let err = w.engine.initialize_live_trader().unwrap_err();
    assert!(err.message().contains("live trader 平台映射失败: gang"));
    assert!(w.live.lock().unwrap().created.is_empty());
}

#[test]
fn live_trader_for_routes_by_token_platform_and_fails_closed_when_unknown() {
    let mut w = wallet_engine(json!({
        "wallet": {"address": FAKE_WALLET_ADDRESS, "privateKey": "enc:pk"}
    }));
    w.engine.platforms = vec!["fourmeme".into(), "flap".into()];
    w.engine.initialize_live_trader().unwrap();
    // unknown token in dual platform → throw
    let err = w.engine.live_trader_key_for("0xzzz").unwrap_err();
    assert_eq!(
        err.message(),
        "live trader 分派失败: 0xzzz platform=null（token 池/FA 均无平台标记，拒绝跨协议盲发）"
    );
    // token pool platform decides
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    assert_eq!(w.engine.live_trader_key_for("0xaaa").unwrap(), "fourmeme");
    w.seed_token("0xbbb", "BBB", "monitoring", None, None);
    if let Some(t) = w.engine.token_pool.get_token_mut("0xbbb", Some("bsc")) {
        t.platform = "flap".into();
    }
    assert_eq!(w.engine.live_trader_key_for("0xbbb").unwrap(), "flap");
    // FA snapshot platform fallback when token pool platform is empty
    w.seed_token("0xccc", "CCC", "monitoring", None, None);
    if let Some(t) = w.engine.token_pool.get_token_mut("0xccc", Some("bsc")) {
        t.platform = String::new();
    }
    w.fa.snapshot(
        "0xccc",
        richer_engine::r#abstract::lifecycle::FaTokenSnapshot {
            last_tick_at: None,
            last_substantial_tick_at: None,
            graduated: false,
            last_funds_bnb: 0.0,
            current_price_bnb: 0.0,
            platform: Some("flap".into()),
            symbol: Some("CCC".into()),
            total_supply: 1e9,
            creator_address: None,
            quote_token: None,
            tick_count: 0,
        },
    );
    assert_eq!(w.engine.live_trader_key_for("0xccc").unwrap(), "flap");
    // single-platform engine directly returns the only trader
    let w = init_with_env(&[]);
    assert_eq!(w.engine.live_trader_key_for("0xzzz").unwrap(), "fourmeme");
}

#[test]
fn malformed_private_key_echo_is_redacted_at_engine_boundary_n1_r() {
    use richer_engine::r#abstract::live::redact_private_key_echo;
    use richer_engine::traders::util::{get_address, validate_private_key_hex};
    let bad = format!("0x{}g", "1".repeat(63));
    let raw_signer = validate_private_key_hex(&bad).unwrap_err();
    // Signer library layer keeps ethers v6 parity: malformed hex echoes input.
    assert!(raw_signer.contains(&bad), "{raw_signer}");
    assert!(
        raw_signer.starts_with("invalid BytesLike value (argument=\"value\", value=\""),
        "{raw_signer}"
    );

    // Boundary helper: only the echoed value is redacted; message stays clear
    // and idempotent; unrelated errors are untouched.
    let wrapped = format!("Failed to set wallet: {raw_signer}");
    let redacted = redact_private_key_echo(&wrapped);
    assert!(!redacted.contains(&bad), "{redacted}");
    assert!(redacted.contains("Failed to set wallet: invalid BytesLike value"), "{redacted}");
    assert!(redacted.contains("value=\"[REDACTED]\""), "{redacted}");
    assert!(redacted.contains("code=INVALID_ARGUMENT"), "{redacted}");
    assert_eq!(redact_private_key_echo(&redacted), redacted);
    let length_err = "Failed to set wallet: Invalid private key length";
    assert_eq!(redact_private_key_echo(length_err), length_err);
    let range_err = "Failed to set wallet: Expected valid bigint: 0 < bigint < curve.n";
    assert_eq!(redact_private_key_echo(range_err), range_err);
    let addr_err = get_address("0xbad").unwrap_err();
    assert_eq!(redact_private_key_echo(&addr_err), addr_err);
    // A malformed input containing the suffix-like text (or a truncated
    // message without the suffix) must never leak its remainder.
    let tricky = "invalid BytesLike value (argument=\"value\", value=\"SECRET\", code=INVALID_ARGUMENT, version=6.16.0)LEAK\", code=INVALID_ARGUMENT, version=6.16.0)";
    let tricky_safe = redact_private_key_echo(tricky);
    assert!(!tricky_safe.contains("SECRET"), "{tricky_safe}");
    assert!(!tricky_safe.contains("LEAK"), "{tricky_safe}");
    assert!(tricky_safe.contains("value=\"[REDACTED]\""), "{tricky_safe}");
    let truncated = "invalid BytesLike value (argument=\"value\", value=\"SECRET\", code=NO_SUFFIX";
    let truncated_safe = redact_private_key_echo(truncated);
    assert!(!truncated_safe.contains("SECRET"), "{truncated_safe}");
    assert_eq!(truncated_safe, "invalid BytesLike value (argument=\"value\", value=\"[REDACTED]");

    // initialize_live_trader: surfaced EngineError is redacted.
    let mut w = wallet_engine(json!({
        "wallet": {"address": FAKE_WALLET_ADDRESS, "privateKey": "enc:bad"}
    }));
    w.live
        .lock()
        .unwrap()
        .domains
        .entry("fourmeme".into())
        .or_default()
        .fail_set_wallet = Some(format!(
            "Failed to set wallet: Failed to set wallet: {raw_signer}"
        ));
    let err = w.engine.initialize_live_trader().unwrap_err();
    let msg = err.message();
    assert!(!msg.contains(&bad), "engine error leaked malformed key: {msg}");
    assert!(msg.contains("invalid BytesLike value"), "{msg}");
    assert!(msg.contains("value=\"[REDACTED]\""), "{msg}");
    assert!(msg.contains("code=INVALID_ARGUMENT"), "{msg}");
    assert!(msg.contains("Failed to set wallet"), "{msg}");
    assert!(w.engine.live_traders.is_empty());

    // ensure_pcs_trader redacts its set_wallet failure path too.
    let mut w = init_with_env(&[]);
    {
        let mut hub = w.live.lock().unwrap();
        hub.domains
            .entry("pancakeswap-v2".into())
            .or_default()
            .fail_set_wallet = Some(format!("Failed to set wallet: {raw_signer}"));
    }
    let err = w.engine.ensure_pcs_trader().unwrap_err();
    let msg = err.message();
    assert!(!msg.contains(&bad), "pcs error leaked malformed key: {msg}");
    assert!(msg.contains("value=\"[REDACTED]\""), "{msg}");
    assert!(msg.contains("code=INVALID_ARGUMENT"), "{msg}");
}

#[test]
fn ensure_pcs_trader_lazy_singleton_shares_wallet_and_rpc() {
    let w = init_with_env(&[("ANKR_HTTP_RPC_URL", "https://ankr-http")]);
    let mut w = w;
    assert!(w.engine.pcs_trader.is_none());
    w.engine.ensure_pcs_trader().unwrap();
    w.engine.ensure_pcs_trader().unwrap();
    assert!(w.engine.pcs_trader.is_some());
    {
        let hub = w.live.lock().unwrap();
        let pcs_created: Vec<_> = hub
            .created
            .iter()
            .filter(|(k, _)| k == "pancakeswap-v2")
            .collect();
        assert_eq!(pcs_created.len(), 1);
        assert_eq!(pcs_created[0].1.as_deref(), Some("https://ankr-http"));
        let d = hub.domains.get("pancakeswap-v2").unwrap();
        assert_eq!(d.set_wallet_calls, vec!["pk".to_string()]);
        assert_eq!(d.share_calls, 1);
        assert_eq!(d.share_from, vec![FAKE_WALLET_ADDRESS.to_string()]);
    }
    assert!(w.logger.contains("PCS V2 trader 就绪（毕业票外盘卖）: 0x1111111111111111111111111111111111111111"));
}

#[test]
fn ensure_pcs_trader_errors_when_primary_missing_key_or_factory_fails() {
    let mut w = init_with_env(&[]);
    w.live
        .lock()
        .unwrap()
        .domains
        .get_mut("fourmeme")
        .unwrap()
        .wallet_pk = None;
    let err = w.engine.ensure_pcs_trader().unwrap_err();
    assert!(err.message().contains("主 trader 缺少钱包私钥"));

    let mut w = init_with_env(&[]);
    w.live.lock().unwrap().fail_create = Some("factory boom".into());
    let err = w.engine.ensure_pcs_trader().unwrap_err();
    assert_eq!(err.message(), "factory boom");
    assert!(w.engine.pcs_trader.is_none());
}

#[test]
fn initialize_data_sources_runs_live_init_before_recovery_and_honours_ws_live_reserve() {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        ..WorldOpts::default()
    });
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(pack.clone(), json!({
        "tradeAmount": 0.1,
        "fourmemeWs": {"live": {"reserveNative": 0.3}}
    }))
    .unwrap();
    assert_eq!(w.engine.reserve_native.value_of(), "0.3");
    assert!(w.engine.live_traders.contains_key("fourmeme"));
    assert!(w.logger.contains("📦 live 持仓恢复完成: 0 个代币"));
    assert!(w.logger.contains("✅ live 交易器就绪"));
    assert!(w.engine.restore_anchors.is_empty());

    // bad wallet config fails initialize (init trader precedes recovery, throws up)
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        ..WorldOpts::default()
    });
    w.inject_live_wallet = false;
    let err = w
        .init(pack, json!({"tradeAmount": 0.1}))
        .unwrap_err();
    assert_eq!(err, "live 实验缺少钱包配置 (config.wallet)");
}


#[test]
fn set_wallet_and_share_signer_errors_pass_through_single_wrapped() {
    // Production BaseTrader already wraps setWallet as `Failed to set wallet: ...`.
    // The engine must forward it verbatim (no second prefix).
    let mut w = wallet_engine(json!({
        "wallet": {"address": FAKE_WALLET_ADDRESS, "privateKey": "enc:bad"}
    }));
    w.live
        .lock()
        .unwrap()
        .domains
        .entry("fourmeme".into())
        .or_default()
        .fail_set_wallet = Some("Failed to set wallet: Invalid private key length".into());
    let err = w.engine.initialize_live_trader().unwrap_err();
    assert_eq!(err.message(), "Failed to set wallet: Invalid private key length");
    assert!(w.engine.live_traders.is_empty());

    // shareSignerFrom error is forwarded verbatim (no `shareSignerFrom 失败:` prefix).
    let mut w = wallet_engine(json!({
        "wallet": {"address": FAKE_WALLET_ADDRESS, "privateKey": "enc:pk"}
    }));
    w.engine.platforms = vec!["fourmeme".into(), "flap".into()];
    w.live
        .lock()
        .unwrap()
        .domains
        .entry("flap".into())
        .or_default()
        .fail_share = Some("shareSignerFrom: 源 trader 未初始化钱包（缺 wallet/signer）".into());
    let err = w.engine.initialize_live_trader().unwrap_err();
    assert_eq!(
        err.message(),
        "shareSignerFrom: 源 trader 未初始化钱包（缺 wallet/signer）"
    );
    assert!(w.engine.live_traders.is_empty());

    // ensure_pcs_trader forwards set_wallet / share_signer_from errors verbatim too.
    let mut w = init_with_env(&[]);
    {
        let mut hub = w.live.lock().unwrap();
        let d = hub.domains.entry("pancakeswap-v2".into()).or_default();
        d.fail_set_wallet = Some("Failed to set wallet: Invalid private key length".into());
    }
    let err = w.engine.ensure_pcs_trader().unwrap_err();
    assert_eq!(err.message(), "Failed to set wallet: Invalid private key length");
    assert!(w.engine.pcs_trader.is_none());

    let mut w = init_with_env(&[]);
    {
        let mut hub = w.live.lock().unwrap();
        let d = hub.domains.entry("pancakeswap-v2".into()).or_default();
        d.fail_share = Some("shareSignerFrom: 源 trader 未初始化钱包（缺 wallet/signer）".into());
    }
    let err = w.engine.ensure_pcs_trader().unwrap_err();
    assert_eq!(
        err.message(),
        "shareSignerFrom: 源 trader 未初始化钱包（缺 wallet/signer）"
    );
    assert!(w.engine.pcs_trader.is_none());
}
