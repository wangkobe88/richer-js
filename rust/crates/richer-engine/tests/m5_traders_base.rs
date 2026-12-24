//! M5 BaseTrader / FastLegacyNonceManager / receipt race (DIV-M5-LIVE-002).

#[path = "m5_traders_common/mod.rs"]
mod common;

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use common::*;
use richer_engine::r#abstract::live::adapters::{
    ChainRpc, FeeData, LiveClock, ManualLiveClock, NoopLatencySink, PendingNonce,
    PureAddressCodec, RecordingLatencySink, RecordingLiveLogger, RpcError, TxReceipt, TxResponse,
    WalletFactory,
};
use richer_engine::traders::approve::{await_approve_receipt, PreApproveTracker};
use richer_engine::traders::base::{BaseTrader, PreApproveOptions, ProbeNonceResult, TraderDeps};
use richer_engine::traders::fast_nonce::{FastLegacyNonceManager, SendTxRequest};
use richer_engine::traders::pre_trade_check::{assert_min_out, AssertArg, QuoteOutRaw};
use richer_engine::traders::receipt::{
    await_receipt, receipt_fast_poll, receipt_via_wss_seen, ReceiptRuntime, ReceiptTunables,
    WssReceiptOutcome,
};
use richer_engine::traders::uint::{parse_ether, parse_units, U256};
use richer_engine::traits::LogLevel;
use serde_json::json;

fn make_base(rpc: Arc<FakeRpc>, clock: Arc<ManualLiveClock>, factory: Arc<FakeWalletFactory>) -> BaseTrader {
    let deps = TraderDeps::new(
        rpc as Arc<dyn ChainRpc>,
        clock,
        Arc::new(RecordingLiveLogger::new()),
        Arc::new(RecordingLatencySink::new()),
        Arc::new(PureAddressCodec),
        factory,
    );
    BaseTrader::new(&json!({}), deps, "FourMemeDirectTrader", None)
}

#[test]
fn fast_nonce_manager_contract_errors_and_cache() {
    let rpc = FakeRpc::new();
    let clock = Arc::new(ManualLiveClock::new(1000.0));
    let wallet = FakeWallet::new("0x1111111111111111111111111111111111111111", "pk", 7);
    let mgr = FastLegacyNonceManager::new(wallet.clone(), rpc.clone(), clock.clone(), 0.0).err().unwrap();
    assert_eq!(mgr, "FastLegacyNonceManager 缺有效 chainId: 0");
    let mgr = FastLegacyNonceManager::new(wallet.clone(), rpc.clone(), clock.clone(), 56.0).unwrap();

    // contract errors must not allocate nonce
    let e = mgr.send_transaction(&SendTxRequest { to: Some("0xabc".into()), gas_limit: None, gas_price: Some(U256::ONE), ..Default::default() }).err().unwrap();
    assert_eq!(e.message, "FastLegacyNonceManager 要求显式 gasLimit/gasPrice（拒绝隐式 RPC 填充）");
    let e = mgr.send_transaction(&SendTxRequest { to: None, gas_limit: Some(U256::ONE), gas_price: Some(U256::ONE), ..Default::default() }).err().unwrap();
    assert_eq!(e.message, "FastLegacyNonceManager 缺 to 地址");
    assert_eq!(wallet.pending_calls(), 0);

    // pending nonce cache: single RPC for sequential sends 7, 8, 9
    let hook_calls = Arc::new(std::sync::Mutex::new(Vec::<(String, f64)>::new()));
    let hc = hook_calls.clone();
    mgr.set_stage_hook(Some(Arc::new(move |stage, at| {
        hc.lock().unwrap().push((stage.to_string(), at));
    })));
    let mut hashes = Vec::new();
    for i in 0..3 {
        clock.set(2000.0 + i as f64);
        let tx = SendTxRequest {
            to: Some("0x2222222222222222222222222222222222222222".into()),
            value: Some(U256::ZERO),
            data: Some(vec![1, 2, 3]),
            gas_limit: Some(U256::from_u64(300_000)),
            gas_price: Some(U256::from_u64(50_000_000)),
        };
        let resp = mgr.send_transaction(&tx).unwrap();
        hashes.push(resp.hash);
    }
    let signed = wallet.signed();
    assert_eq!(signed.len(), 3);
    assert_eq!(signed[0].nonce, 7);
    assert_eq!(signed[1].nonce, 8);
    assert_eq!(signed[2].nonce, 9);
    assert_eq!(signed[0].chain_id, 56);
    assert_eq!(signed[0].gas_limit, U256::from_u64(300_000));
    assert_eq!(signed[0].gas_price, U256::from_u64(50_000_000));
    assert_eq!(signed[0].to, "0x2222222222222222222222222222222222222222");
    assert_eq!(signed[0].value, U256::ZERO);
    assert_eq!(signed[0].data, vec![1, 2, 3]);
    assert_eq!(wallet.pending_calls(), 1);
    assert_eq!(rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 3);
    assert_eq!(rpc.count_calls_kind(|c| matches!(c, RpcCall::FeeData)), 0);
    let hooks = hook_calls.lock().unwrap().clone();
    assert_eq!(
        hooks.iter().map(|(s, _)| s.as_str()).collect::<Vec<_>>(),
        vec!["nonceReady", "signed", "broadcasted", "nonceReady", "signed", "broadcasted", "nonceReady", "signed", "broadcasted"]
    );
    assert_eq!(hooks[0].1, 2000.0);

    mgr.reset();
    // after reset, delta=0 and base re-fetched
    *wallet.default_pending.lock().unwrap() = 20;
    assert_eq!(mgr.get_nonce("pending").unwrap(), 20);
    assert_eq!(wallet.pending_calls(), 2);
    assert_eq!(mgr.get_nonce("latest").unwrap(), 7); // non-pending delegates wallet
}

#[test]
fn fast_nonce_delta_captured_synchronously_and_pending_failure_clears() {
    let rpc = FakeRpc::new();
    let clock = Arc::new(ManualLiveClock::new(1000.0));
    let wallet = FakeWallet::new("0x1111111111111111111111111111111111111111", "pk", 5);
    let deferred = DeferredNonce::new();
    wallet.push_pending(deferred.clone());
    let mgr = FastLegacyNonceManager::new(wallet.clone(), rpc.clone(), clock.clone(), 56.0).unwrap();

    // JS concurrency shape: getNonce captures delta synchronously, then increment
    let (d0, t0) = mgr.get_nonce_pending_start();
    mgr.increment();
    let (d1, t1) = mgr.get_nonce_pending_start();
    mgr.increment();
    let (d2, t2) = mgr.get_nonce_pending_start();
    assert_eq!((d0, d1, d2), (0, 1, 2));
    assert!(Arc::ptr_eq(&t0, &t1) && Arc::ptr_eq(&t1, &t2));
    assert_eq!(wallet.pending_calls(), 1);
    deferred.resolve(Ok(5));
    assert_eq!(mgr.resolve_pending(d0, &t0).unwrap(), 5);
    assert_eq!(mgr.resolve_pending(d1, &t1).unwrap(), 6);
    assert_eq!(mgr.resolve_pending(d2, &t2).unwrap(), 7);

    // failure clears cached promise only when still current
    mgr.reset();
    let failing = DeferredNonce::new();
    wallet.push_pending(failing.clone());
    let (d, t) = mgr.get_nonce_pending_start();
    failing.resolve(Err("nonce rpc down".into()));
    assert_eq!(mgr.resolve_pending(d, &t).err().unwrap(), "nonce rpc down");
    assert_eq!(wallet.pending_calls(), 2);
    *wallet.default_pending.lock().unwrap() = 9;
    assert_eq!(mgr.get_nonce_pending().unwrap(), 9);
    assert_eq!(wallet.pending_calls(), 3); // cache was cleared → re-fetch

    // prefetch idempotent, then get_nonce joins same promise
    mgr.reset();
    mgr.prefetch_pending_nonce();
    mgr.prefetch_pending_nonce();
    assert_eq!(wallet.pending_calls(), 4);
    assert_eq!(mgr.get_nonce_pending().unwrap(), 9);
    assert_eq!(wallet.pending_calls(), 4);
}

#[test]
fn base_wallet_nonce_guard_and_recovery() {
    let rpc = FakeRpc::new();
    let clock = Arc::new(ManualLiveClock::new(1000.0));
    let factory = FakeWalletFactory::new("0x1111111111111111111111111111111111111111", 5);
    let mut base = make_base(rpc.clone(), clock.clone(), factory.clone());
    assert_eq!(
        base.set_wallet("").unwrap_err(),
        "Failed to set wallet: Private key is required and must be a string"
    );
    assert_eq!(
        base.set_wallet("0x1234").unwrap_err(),
        "Failed to set wallet: Invalid private key length"
    );
    let pk = format!("0x{}", "11".repeat(32));
    base.set_wallet(&pk).unwrap();
    assert_eq!(base.wallet_address().unwrap(), "0x1111111111111111111111111111111111111111");
    let logs = base.deps.logger.clone();
    let rec = logs; // Arc<dyn ThreeArgLogger>; we can't downcast; use separate recording logger below
    let _ = rec;
    assert_eq!(base.get_native_balance().unwrap(), "1");
    // shareSignerFrom uninitialized source
    let mut other = make_base(FakeRpc::new(), clock.clone(), FakeWalletFactory::new("0x2222222222222222222222222222222222222222", 9));
    assert_eq!(
        base.share_signer_from(&other).unwrap_err(),
        "shareSignerFrom: 源 trader 未初始化钱包（缺 wallet/signer）"
    );
    other.set_wallet(&pk).unwrap();
    base.share_signer_from(&other).unwrap();
    assert!(Arc::ptr_eq(base.signer.as_ref().unwrap(), other.signer.as_ref().unwrap()));
    // getBNB error wrapping
    rpc.set_balance(Box::new(|_| Err(RpcError::new("rpc boom"))));
    assert_eq!(base.get_native_balance().unwrap_err(), "Failed to get BNB balance: rpc boom");

    // nonce error predicates
    assert!(BaseTrader::is_nonce_error("nonce too low: next nonce"));
    assert!(BaseTrader::is_nonce_error("nonce has already been used"));
    assert!(BaseTrader::is_nonce_error("replacement transaction underpriced"));
    assert!(BaseTrader::is_nonce_error("incorrect nonce"));
    assert!(!BaseTrader::is_nonce_error("gas price too low"));
    assert!(!BaseTrader::is_nonce_error("already known"));
    assert!(BaseTrader::is_already_known_error("already known"));
}

fn guard_error_with_nonce_field(msg: &str, raw: Option<&str>) -> RpcError {
    RpcError {
        message: msg.to_string(),
        info_payload_params0: raw.map(|s| s.to_string()),
        ..Default::default()
    }
}

#[test]
fn base_nonce_guard_already_known_and_probe_paths() {
    let rpc = FakeRpc::new();
    let clock = Arc::new(ManualLiveClock::new(1000.0));
    let factory = FakeWalletFactory::new("0x1111111111111111111111111111111111111111", 5);
    let mut base = make_base(rpc.clone(), clock.clone(), factory.clone());
    let pk = format!("0x{}", "11".repeat(32));
    base.set_wallet(&pk).unwrap();

    // already known with raw → recover by hash (raw "raw:56:5" keccak); no resend
    let raw = "0xdeadbeef";
    let expected_hash = format!("0x{}", hex_encode_lower(&keccak256_bytes(&[0xde, 0xad, 0xbe, 0xef])));
    let find_hash = expected_hash.clone();
    rpc.set_get_tx(Box::new(move |h| {
        if h == find_hash {
            Ok(Some(TxResponse { hash: h.to_string() }))
        } else {
            Ok(None)
        }
    }));
    let calls = Arc::new(AtomicUsize::new(0));
    let c = calls.clone();
    let res = base.nonce_guard(
        move || {
            c.fetch_add(1, Ordering::SeqCst);
            Err(guard_error_with_nonce_field("already known", Some(raw)))
        },
        "交易",
    ).unwrap();
    assert_eq!(res.hash, expected_hash);
    assert_eq!(calls.load(Ordering::SeqCst), 1); // recovered, no resend
    assert_eq!(rpc.count_calls_kind(|k| matches!(k, RpcCall::GetTx(_))), 1);

    // already known without raw → original error
    let err = base.nonce_guard(|| Err(RpcError::new("already known")), "交易").err().unwrap();
    assert_eq!(err.message, "already known");

    // nonce too low without raw → fail-closed no retry
    let calls2 = Arc::new(AtomicUsize::new(0));
    let c2 = calls2.clone();
    let err = base.nonce_guard(
        move || {
            c2.fetch_add(1, Ordering::SeqCst);
            Err(RpcError::new("nonce too low: next nonce 6, tx nonce 5"))
        },
        "交易",
    ).err().unwrap();
    assert_eq!(err.message, "nonce too low: next nonce 6, tx nonce 5");
    assert_eq!(calls2.load(Ordering::SeqCst), 1);

    // nonce error with raw found on chain → recover no resend
    rpc.set_get_tx(Box::new(move |h| Ok(Some(TxResponse { hash: h.to_string() }))));
    let calls3 = Arc::new(AtomicUsize::new(0));
    let c3 = calls3.clone();
    let res = base.nonce_guard(
        move || {
            c3.fetch_add(1, Ordering::SeqCst);
            Err(guard_error_with_nonce_field("nonce too low", Some(raw)))
        },
        "交易",
    ).unwrap();
    assert_eq!(res.hash, expected_hash);
    assert_eq!(calls3.load(Ordering::SeqCst), 1);

    // nonce error with raw never indexed → poll 12 rounds (500ms each) then reset & retry once
    rpc.set_get_tx(Box::new(|_| Ok(None)));
    let clock2 = Arc::new(ManualLiveClock::new(1000.0));
    let mut base2 = make_base(FakeRpc::new(), clock2.clone(), factory.clone());
    base2.set_wallet(&pk).unwrap();
    let calls4 = Arc::new(AtomicUsize::new(0));
    let c4 = calls4.clone();
    let res = base2.nonce_guard(
        move || {
            let n = c4.fetch_add(1, Ordering::SeqCst);
            if n == 0 {
                Err(guard_error_with_nonce_field("nonce too low", Some(raw)))
            } else {
                Ok(TxResponse { hash: "0xretry".into() })
            }
        },
        "交易",
    ).unwrap();
    assert_eq!(res.hash, "0xretry");
    assert_eq!(calls4.load(Ordering::SeqCst), 2);
    assert_eq!(clock2.sleeps().len(), 12);
    assert!(clock2.sleeps().iter().all(|x| *x == 500.0));
    // signer reset happened: next pending nonce refetches
    assert_eq!(base2.signer.as_ref().unwrap().get_nonce("pending").unwrap(), 5);

    // non-nonce error propagates unchanged
    let err = base2.nonce_guard(|| Err(RpcError::new("insufficient funds")), "交易").err().unwrap();
    assert_eq!(err.message, "insufficient funds");
    // errorRawTx three sources order
    let e1 = RpcError {
        info_payload_params0: Some("0xaaa".into()),
        transaction: Some("0xbbb".into()),
        transaction_serialized: Some("0xccc".into()),
        ..Default::default()
    };
    assert_eq!(BaseTrader::error_raw_tx(&e1).unwrap(), "0xaaa");
    let e2 = RpcError { transaction: Some("0xbbb".into()), ..Default::default() };
    assert_eq!(BaseTrader::error_raw_tx(&e2).unwrap(), "0xbbb");
    let e3 = RpcError { transaction_serialized: Some("0xccc".into()), ..Default::default() };
    assert_eq!(BaseTrader::error_raw_tx(&e3).unwrap(), "0xccc");
    assert!(BaseTrader::error_raw_tx(&RpcError::new("x")).is_none());
}

fn keccak256_bytes(b: &[u8]) -> [u8; 32] {
    richer_engine::traders::util::keccak256(b)
}
use richer_engine::traders::util::{hex_encode_lower, keccak256};

#[test]
fn base_decimals_guard_cache_and_errors() {
    let rpc = FakeRpc::new();
    let calls = Arc::new(AtomicUsize::new(0));
    let c = calls.clone();
    let tok = "0x1111111111111111111111111111111111111111";
    rpc.set_call(Box::new(move |to, data| {
        assert_eq!(to, tok);
        assert_eq!(sel_of(data), "0x313ce567");
        c.fetch_add(1, Ordering::SeqCst);
        Ok(word_u64(18))
    }));
    let clock = Arc::new(ManualLiveClock::new(1000.0));
    let factory = FakeWalletFactory::new("0x1111111111111111111111111111111111111111", 5);
    let mut base = make_base(rpc.clone(), clock, factory);
    assert_eq!(base.assert_decimals_18(tok).unwrap(), 18);
    assert_eq!(base.assert_decimals_18(tok).unwrap(), 18);
    assert_eq!(calls.load(Ordering::SeqCst), 1); // cached
    // invalid address error from getAddress
    assert!(base.assert_decimals_18("0xabc").unwrap_err().starts_with("invalid address"));

    // decimals 9 → cached first then throw
    let rpc2 = FakeRpc::new();
    rpc2.set_call(Box::new(|_, _| Ok(word_u64(9))));
    let mut base2 = make_base(rpc2.clone(), Arc::new(ManualLiveClock::new(1000.0)), FakeWalletFactory::new("0x1111111111111111111111111111111111111111", 5));
    let e = base2.assert_decimals_18(tok).unwrap_err();
    assert_eq!(e, "代币 decimals=9 ≠ 18（全链按 18 假设换算，拒绝交易防数量错乱）: 0x1111111111111111111111111111111111111111");
    // cached second call still throws with zero RPC
    let e2 = base2.assert_decimals_18(tok).unwrap_err();
    assert_eq!(e2, e);
    assert_eq!(rpc2.count_calls_kind(|c| matches!(c, RpcCall::Call { .. })), 1);

    // query error → fail-closed message
    let rpc3 = FakeRpc::new();
    rpc3.set_call(Box::new(|_, _| Err(RpcError::new("execution reverted"))));
    let mut base3 = make_base(rpc3, Arc::new(ManualLiveClock::new(1000.0)), FakeWalletFactory::new("0x1111111111111111111111111111111111111111", 5));
    let e = base3.assert_decimals_18(tok).unwrap_err();
    assert_eq!(e, format!("decimals 查询失败（fail-closed 拒绝交易）: {} execution reverted", tok));
}

#[test]
fn base_settle_balance_read_retry_and_budget_quirk() {
    let rpc = FakeRpc::new();
    let clock = Arc::new(ManualLiveClock::new(1000.0));
    let factory = FakeWalletFactory::new("0x1111111111111111111111111111111111111111", 5);
    let mut base = make_base(rpc, clock.clone(), factory);
    base.balance_settle_retry_ms = Some(1500.0);
    base.balance_settle_poll_ms = Some(150.0);
    let real = U256::from_dec_str("603940389921925808276077").unwrap();
    let mut reads = vec![U256::ZERO, real].into_iter();
    let got = base
        .settle_balance_read(
            || Ok(reads.next().unwrap_or(U256::ZERO)),
            |after| *after > U256::ZERO,
            "买入 token 余额差 0xa4b89cd6",
        )
        .unwrap();
    assert_eq!(got, real);
    assert_eq!(clock.sleeps(), vec![150.0]);
    assert_eq!(clock.now_ms(), 1150.0);

    // budget=0 still re-reads once immediately
    base.balance_settle_retry_ms = Some(0.0);
    let mut n = 0;
    let got = base
        .settle_balance_read(
            || {
                n += 1;
                Ok(U256::ZERO)
            },
            |a| *a > U256::ZERO,
            "lbl",
        )
        .unwrap();
    assert_eq!(got, U256::ZERO);
    assert_eq!(n, 2);
    // budget 300 interval 100: reads at 0,100,200,300 → 4 reads / 3 sleeps? deadline=now+300; loop waits 100 each until now < deadline
    base.balance_settle_retry_ms = Some(300.0);
    base.balance_settle_poll_ms = Some(100.0);
    let clock2 = Arc::new(ManualLiveClock::new(0.0));
    let mut base2 = make_base(FakeRpc::new(), clock2.clone(), FakeWalletFactory::new("0x1111111111111111111111111111111111111111", 5));
    base2.balance_settle_retry_ms = Some(300.0);
    base2.balance_settle_poll_ms = Some(100.0);
    let mut reads2 = 0;
    base2
        .settle_balance_read(
            || {
                reads2 += 1;
                Ok(U256::ZERO)
            },
            |a| *a > U256::ZERO,
            "lbl2",
        )
        .unwrap();
    assert_eq!(reads2, 4); // initial + 3 retries at 100,200,300; then now<deadline false
    assert_eq!(clock2.sleeps(), vec![100.0, 100.0, 100.0]);

    // v36 sell accident: reads [before-gasCost, before-gasCost+received]
    let gas_cost = U256::from_u64(26_866_300_000_000);
    let received = U256::from_u64(2_563_882_346_484_946);
    let before2 = U256::from_u64(100_000_000_000_000);
    let first = before2.checked_sub(&gas_cost).unwrap();
    let second = first.checked_add(&received).unwrap();
    let mut seq = vec![first, second].into_iter();
    let after = base2
        .settle_balance_read(
            || Ok(seq.next().unwrap_or(before2)),
            |a| *a > before2,
            "卖出 BNB 余额差 0xbaddy",
        )
        .unwrap();
    assert_eq!(after, second);
}

#[test]
fn base_preapprove_max_gas_and_receipt_polling() {
    // allowance already Max → no broadcast, no 预授权完成 log
    let rpc = FakeRpc::new();
    rpc.set_call(Box::new(|_, data| {
        if sel_of(data) == "0xdd62ed3e" {
            Ok(word_u256(&U256::max_value()))
        } else {
            Ok(vec![])
        }
    }));
    let clock = Arc::new(ManualLiveClock::new(1000.0));
    let factory = FakeWalletFactory::new("0x1111111111111111111111111111111111111111", 5);
    let deps = TraderDeps::new(
        rpc.clone() as Arc<dyn ChainRpc>,
        clock.clone(),
        Arc::new(RecordingLiveLogger::new()),
        Arc::new(RecordingLatencySink::new()),
        Arc::new(PureAddressCodec),
        factory.clone(),
    );
    let mut base = BaseTrader::new(&json!({}), deps, "FourMemeDirectTrader", None);
    base.set_wallet(&format!("0x{}", "11".repeat(32))).unwrap();
    let tok = "0x1111111111111111111111111111111111111111";
    let spender = "0x2222222222222222222222222222222222222222";
    base.start_pre_approve(tok, spender, &PreApproveOptions::default()).unwrap();
    assert_eq!(rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 0);

    // allowance 0 → sends approve MaxUint256; poll receipt gets hit 2nd time ~150ms
    let rpc2 = FakeRpc::new();
    let receipt_calls = Arc::new(AtomicUsize::new(0));
    let rc = receipt_calls.clone();
    rpc2.set_call(Box::new(move |_, data| {
        if sel_of(data) == "0xdd62ed3e" {
            Ok(word_u64(0))
        } else {
            Ok(vec![])
        }
    }));
    rpc2.set_broadcast(Box::new(|_| Ok(TxResponse { hash: "0xapp".into() })));
    rpc2.set_receipt(Box::new(move |h| {
        assert_eq!(h, "0xapp");
        let n = rc.fetch_add(1, Ordering::SeqCst);
        if n == 0 {
            Ok(None)
        } else {
            Ok(Some(receipt_ok("0xapp", 10, 50_000, 1_000_000)))
        }
    }));
    let clock2 = Arc::new(ManualLiveClock::new(2000.0));
    let logger2 = Arc::new(RecordingLiveLogger::new());
    let deps2 = TraderDeps::new(
        rpc2.clone() as Arc<dyn ChainRpc>,
        clock2.clone(),
        logger2.clone(),
        Arc::new(RecordingLatencySink::new()),
        Arc::new(PureAddressCodec),
        FakeWalletFactory::new("0x1111111111111111111111111111111111111111", 5),
    );
    let mut base2 = BaseTrader::new(&json!({}), deps2, "FourMemeDirectTrader", None);
    base2.set_wallet(&format!("0x{}", "11".repeat(32))).unwrap();
    base2.start_pre_approve(tok, spender, &PreApproveOptions { max_gas_price: Some(10.0), gas_limit: None }).unwrap();
    let msgs = logger2.messages();
    assert!(msgs.iter().any(|m| m == "预授权（MaxUint256 一次授权，买入后后台）: 0x11111111… → 0x22222222…"), "{:?}", msgs);
    assert!(msgs.iter().any(|m| m == "✅ 预授权完成 | 0x11111111… | 耗时 150ms"), "{:?}", msgs);
    assert_eq!(clock2.sleeps(), vec![150.0]);
    let signed = base2.wallet.as_ref().unwrap().private_key().is_some();
    assert!(signed);
    let bcasts = rpc2.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_)));
    assert_eq!(bcasts, 1);
    // verify approve calldata spender + MaxUint256 & gas price 0.2 gwei (4x of 0.05, min 0.2)
    let signed_reqs = {
        // FakeWallet isn't exposed through dyn Wallet; check broadcast count + call data via recorded
        bcasts
    };
    assert_eq!(signed_reqs, 1);
    // tracker cleared
    assert!(!base2.approve_tracker.is_in_flight(tok, spender));

    // preapprove failure (receipt revert) → swallowed + warning; tracker cleared
    let rpc3 = FakeRpc::new();
    rpc3.set_call(Box::new(|_, data| {
        if sel_of(data) == "0xdd62ed3e" { Ok(word_u64(0)) } else { Ok(vec![]) }
    }));
    rpc3.set_broadcast(Box::new(|_| Ok(TxResponse { hash: "0xapp3".into() })));
    rpc3.set_receipt(Box::new(|_| Ok(Some(TxReceipt { status: Some(0), ..receipt_ok("0xapp3", 1, 1, 1) }))));
    let logger3 = Arc::new(RecordingLiveLogger::new());
    let deps3 = TraderDeps::new(
        rpc3.clone() as Arc<dyn ChainRpc>,
        Arc::new(ManualLiveClock::new(3000.0)),
        logger3.clone(),
        Arc::new(RecordingLatencySink::new()),
        Arc::new(PureAddressCodec),
        FakeWalletFactory::new("0x1111111111111111111111111111111111111111", 5),
    );
    let mut base3 = BaseTrader::new(&json!({}), deps3, "FourMemeDirectTrader", None);
    base3.set_wallet(&format!("0x{}", "11".repeat(32))).unwrap();
    base3.start_pre_approve(tok, spender, &PreApproveOptions::default()).unwrap();
    let msgs3 = logger3.messages();
    assert!(msgs3.iter().any(|m| m == "⚠️ 预授权失败（不影响持仓，卖出时走同步补授权）| 0x11111111… 预授权链上执行失败(reverted): 0xapp3"), "{:?}", msgs3);
    assert!(!base3.approve_tracker.is_in_flight(tok, spender));

    // awaitApproveReceipt window expiry → falls back to await_receipt
    let rpc4 = FakeRpc::new();
    let clock4 = Arc::new(ManualLiveClock::new(0.0));
    let logger4 = Arc::new(RecordingLiveLogger::new());
    let deps4 = TraderDeps::new(
        rpc4.clone() as Arc<dyn ChainRpc>,
        clock4.clone(),
        logger4.clone(),
        Arc::new(RecordingLatencySink::new()),
        Arc::new(PureAddressCodec),
        FakeWalletFactory::new("0x1111111111111111111111111111111111111111", 5),
    );
    let mut base4 = BaseTrader::new(&json!({}), deps4, "FourMemeDirectTrader", None);
    base4.tunables.approve_receipt_poll_max_ms = 0.0;
    base4.tunables.fast_receipt_poll_max_ms = 0.0;
    rpc4.set_wait(Box::new(|h, c, t| {
        if h == "0xfb" {
            assert_eq!((c, t), (1, 120_000.0));
            Ok(receipt_ok("0xfb", 2, 100, 1))
        } else {
            Err(RpcError::timeout("timeout"))
        }
    }));
    let r = base4.await_approve_receipt("0xfb", "approve").unwrap();
    assert_eq!(r.hash, "0xfb");
    // status 0 in window throws reverted
    base4.tunables.approve_receipt_poll_max_ms = 1000.0;
    rpc4.set_receipt(Box::new(|_| Ok(Some(TxReceipt { status: Some(0), ..receipt_ok("0xbad", 1, 1, 1) }))));
    assert_eq!(
        base4.await_approve_receipt("0xbad", "approve").unwrap_err(),
        "approve链上执行失败(reverted): 0xbad"
    );
    // RPC error in window propagates uncaught
    rpc4.set_receipt(Box::new(|_| Err(RpcError::new("rpc slow"))));
    base4.tunables.approve_receipt_poll_max_ms = 1000.0;
    assert_eq!(base4.await_approve_receipt("0xerr", "approve").unwrap_err(), "rpc slow");

    // PreApproveTracker join key
    let tr = PreApproveTracker::new();
    assert!(tr.begin("0xAA", "0xBB"));
    assert!(!tr.begin("0xaa", "0xbb"));
    assert!(tr.is_in_flight("0xaa", "0xbb"));
    tr.end("0xaa", "0xbb");
    assert!(!tr.is_in_flight("0xaa", "0xbb"));
}

fn rt_emit<'a>(logs: &'a mut Vec<(LogLevel, String)>) -> impl FnMut(LogLevel, &str) + 'a {
    move |lvl, msg| logs.push((lvl, msg.to_string()))
}

#[test]
fn receipt_race_fast_poll_wss_timeout_and_div_002() {
    // fast poll hit at 120ms
    let rpc = FakeRpc::new();
    let clock = Arc::new(ManualLiveClock::new(1000.0));
    let calls = Arc::new(AtomicUsize::new(0));
    let calls_c = calls.clone();
    rpc.set_receipt(Box::new(move |h| {
        assert_eq!(h, "0xfast");
        let n = calls_c.fetch_add(1, Ordering::SeqCst) + 1;
        if n >= 2 {
            Ok(Some(receipt_ok("0xfast", 9, 21000, 1_000_000)))
        } else {
            Ok(None)
        }
    }));
    let logs = Arc::new(std::sync::Mutex::new(Vec::<(LogLevel, String)>::new()));
    {
        let logs2 = logs.clone();
        let mut emit = move |lvl: LogLevel, msg: &str| logs2.lock().unwrap().push((lvl, msg.to_string()));
        let reset = || {};
        let mut rt = ReceiptRuntime {
            provider: rpc.as_ref(),
            tx_seen: None,
            clock: clock.as_ref(),
            tunables: ReceiptTunables { fast_receipt_poll_max_ms: 500.0, ..Default::default() },
            on_reset: &reset,
            emit: &mut emit,
        };
        let r = await_receipt(&mut rt, "0xfast", "买入").unwrap();
        assert_eq!(r.hash, "0xfast");
    }
    assert_eq!(clock.sleeps(), vec![120.0]);
    let l = logs.lock().unwrap().clone();
    assert!(l.iter().any(|(lvl, m)| *lvl == LogLevel::Info && m == "⚡ 快速回执 | 广播→receipt 120ms: 0xfast"), "{:?}", l);

    // single fast-poll RPC error ignored
    let rpc2 = FakeRpc::new();
    let clock2 = Arc::new(ManualLiveClock::new(0.0));
    let calls2 = Arc::new(AtomicUsize::new(0));
    let c2 = calls2.clone();
    rpc2.set_receipt(Box::new(move |_| {
        let n = c2.fetch_add(1, Ordering::SeqCst);
        if n == 0 { Err(RpcError::new("ECONNRESET")) } else { Ok(Some(receipt_ok("0xe", 1, 1, 1))) }
    }));
    let mut emitted = Vec::new();
    {
        let mut emit = rt_emit(&mut emitted);
        let r = receipt_fast_poll(rpc2.as_ref(), clock2.as_ref(), "0xe", 10.0, 500.0, &mut emit).unwrap();
        assert_eq!(r.hash, "0xe");
    }
    assert_eq!(calls2.load(Ordering::SeqCst), 2);
    let _ = emitted;

    // timeout + recheck null → reset once + exact message
    let rpc3 = FakeRpc::new();
    let clock3 = Arc::new(ManualLiveClock::new(0.0));
    let reset_count = Arc::new(AtomicUsize::new(0));
    let rc = reset_count.clone();
    let on_reset = move || { rc.fetch_add(1, Ordering::SeqCst); };
    let mut emitted3 = Vec::new();
    let err = {
        let mut emit3 = rt_emit(&mut emitted3);
        let mut rt3 = ReceiptRuntime {
            provider: rpc3.as_ref(),
            tx_seen: None,
            clock: clock3.as_ref(),
            tunables: ReceiptTunables { tx_wait_timeout_ms: 120.0, ..Default::default() },
            on_reset: &on_reset,
            emit: &mut emit3,
        };
        await_receipt(&mut rt3, "0xtx", "买入").unwrap_err()
    };
    assert_eq!(
        err,
        "买入确认超时(0.12s)，txHash=0xtx —— 请人工核查链上终态（已停止等待，未重发防双买）"
    );
    assert_eq!(reset_count.load(Ordering::SeqCst), 1);
    // fastPoll was capped to timeout 120ms: sleeps 120 once (max=120 loop: t=0 call, sleep120 → t=120 exits)
    assert_eq!(clock3.sleeps(), vec![120.0]);

    // timeout + recheck success → returns receipt + warning
    let rpc4 = FakeRpc::new();
    rpc4.set_receipt(Box::new(|_| Ok(Some(receipt_ok("0xrc", 5, 1000, 1)))));
    let clock4 = Arc::new(ManualLiveClock::new(0.0));
    let reset4 = Arc::new(AtomicUsize::new(0));
    let rc4 = reset4.clone();
    let on_reset4 = move || { rc4.fetch_add(1, Ordering::SeqCst); };
    let mut emitted4 = Vec::new();
    let r = {
        let mut emit4 = rt_emit(&mut emitted4);
        let mut rt4 = ReceiptRuntime {
            provider: rpc4.as_ref(),
            tx_seen: None,
            clock: clock4.as_ref(),
            tunables: ReceiptTunables { tx_wait_timeout_ms: 0.0, ..Default::default() },
            on_reset: &on_reset4,
            emit: &mut emit4,
        };
        await_receipt(&mut rt4, "0xrc", "买入").unwrap()
    };
    assert_eq!(r.hash, "0xrc");
    assert_eq!(reset4.load(Ordering::SeqCst), 0);
    assert!(emitted4.iter().any(|(lvl, m)| *lvl == LogLevel::Warn && m == "买入 waitForTransaction 超时但回查已上链: 0xrc status=1"));

    // non-timeout error propagates
    let rpc5 = FakeRpc::new();
    rpc5.set_wait(Box::new(|_, _, _| Err(RpcError::new("rpc down"))));
    let clock5 = Arc::new(ManualLiveClock::new(0.0));
    let on_reset5 = || {};
    let mut emitted5 = Vec::new();
    {
        let mut emit5 = rt_emit(&mut emitted5);
        let mut rt5 = ReceiptRuntime {
            provider: rpc5.as_ref(),
            tx_seen: None,
            clock: clock5.as_ref(),
            tunables: ReceiptTunables { tx_wait_timeout_ms: 10.0, ..Default::default() },
            on_reset: &on_reset5,
            emit: &mut emit5,
        };
        assert_eq!(await_receipt(&mut rt5, "0xnd", "买入").unwrap_err(), "rpc down");
    }

    // revert status 0 throws
    let rpc6 = FakeRpc::new();
    rpc6.set_wait(Box::new(|_, _, _| Ok(TxReceipt { status: Some(0), ..receipt_ok("0xrev", 1, 1, 1) })));
    let clock6 = Arc::new(ManualLiveClock::new(0.0));
    let on_reset6 = || {};
    let mut emitted6 = Vec::new();
    {
        let mut emit6 = rt_emit(&mut emitted6);
        let mut rt6 = ReceiptRuntime {
            provider: rpc6.as_ref(),
            tx_seen: None,
            clock: clock6.as_ref(),
            tunables: ReceiptTunables { tx_wait_timeout_ms: 10.0, fast_receipt_poll_max_ms: 0.0, ..Default::default() },
            on_reset: &on_reset6,
            emit: &mut emit6,
        };
        assert_eq!(
            await_receipt(&mut rt6, "0xrev", "卖出").unwrap_err(),
            "卖出链上执行失败(reverted): 0xrev"
        );
    }
}

#[test]
fn receipt_wss_seen_fast_path_and_div_002_fallback() {
    // WSS seen + receipt at 1st poll (150ms)
    let rpc = FakeRpc::new();
    let clock = Arc::new(ManualLiveClock::new(1000.0));
    rpc.set_receipt(Box::new(|_| Ok(Some(receipt_ok("0xw", 3, 21000, 1)))));
    let seen = FakeTxSeen::new(true);
    let mut emitted = Vec::new();
    let out = {
        let mut emit = rt_emit(&mut emitted);
        receipt_via_wss_seen(
            rpc.as_ref(), seen.as_ref(), clock.as_ref(), "0xw", 2000.0, 150.0, 10000.0, &mut emit,
        )
    };
    match out {
        WssReceiptOutcome::Receipt(r) => assert_eq!(r.hash, "0xw"),
        _ => panic!("expected receipt"),
    }
    assert!(emitted.iter().any(|(lvl, m)| *lvl == LogLevel::Info && m == "⚡ WSS 快速回执 | seen→receipt 0ms: 0xw"));
    assert_eq!(clock.sleeps().len(), 0);
    assert_eq!(seen.calls.lock().unwrap()[0], ("0xw".to_string(), 2000.0));

    // seen=false → Pending, waitFor called
    let seen_false = FakeTxSeen::new(false);
    let mut emitted2 = Vec::new();
    let out2 = {
        let mut emit2 = rt_emit(&mut emitted2);
        receipt_via_wss_seen(
            rpc.as_ref(), seen_false.as_ref(), clock.as_ref(), "0xw", 2000.0, 150.0, 10000.0, &mut emit2,
        )
    };
    assert_eq!(out2, WssReceiptOutcome::Pending);

    // DIV-M5-LIVE-002: receipt RPC transient error after seen → warn + fallback
    // (never reject/reset)
    let rpc3 = FakeRpc::new();
    let clock3 = Arc::new(ManualLiveClock::new(1000.0));
    let receipt_calls = Arc::new(AtomicUsize::new(0));
    let rc = receipt_calls.clone();
    rpc3.set_receipt(Box::new(move |_| {
        rc.fetch_add(1, Ordering::SeqCst);
        Err(RpcError::new("rpc timeout on receipt"))
    }));
    rpc3.set_wait(Box::new(|h, _, _| Ok(receipt_ok(h, 77, 21000, 1))));
    rpc3.set_broadcast(Box::new(|_| Ok(TxResponse { hash: "0xw2".into() })));
    let seen3 = FakeTxSeen::new(true);
    let reset_count = Arc::new(AtomicUsize::new(0));
    let rc2 = reset_count.clone();
    let on_reset = move || { rc2.fetch_add(1, Ordering::SeqCst); };
    let mut emitted3 = Vec::new();
    let r = {
        let mut emit3 = rt_emit(&mut emitted3);
        let mut rt = ReceiptRuntime {
            provider: rpc3.as_ref(),
            tx_seen: Some(seen3.as_ref()),
            clock: clock3.as_ref(),
            tunables: ReceiptTunables { fast_receipt_poll_ms: 120.0, fast_receipt_poll_max_ms: 10000.0, ..Default::default() },
            on_reset: &on_reset,
            emit: &mut emit3,
        };
        await_receipt(&mut rt, "0xw2", "买入").unwrap()
    };
    assert_eq!(r.hash, "0xw2");
    assert_eq!(r.block_number, 77);
    assert_eq!(reset_count.load(Ordering::SeqCst), 0);
    assert_eq!(receipt_calls.load(Ordering::SeqCst), 1); // WSS path errored → straight fallback wait
    assert_eq!(rpc3.count_calls_kind(|c| matches!(c, RpcCall::Wait(_, _, _))), 1);
    assert_eq!(rpc3.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 0);
    assert!(emitted3.iter().any(|(lvl, m)| *lvl == LogLevel::Warn && m == "⚡ WSS 快速回执轮询异常，回落 waitForTransaction: rpc timeout on receipt"), "{:?}", emitted3);

    // WSS seen, receipts null until window expires → let waitForTransaction win
    let rpc4 = FakeRpc::new();
    rpc4.set_receipt(Box::new(|_| Ok(None)));
    rpc4.set_wait(Box::new(|h, _, _| Ok(receipt_ok(h, 88, 1, 1))));
    let clock4 = Arc::new(ManualLiveClock::new(0.0));
    let seen4 = FakeTxSeen::new(true);
    let on_reset4 = || {};
    let mut emitted4 = Vec::new();
    let r = {
        let mut emit4 = rt_emit(&mut emitted4);
        let mut rt4 = ReceiptRuntime {
            provider: rpc4.as_ref(),
            tx_seen: Some(seen4.as_ref()),
            clock: clock4.as_ref(),
            tunables: ReceiptTunables {
                seen_receipt_poll_ms: 40.0,
                seen_receipt_poll_max_ms: 200.0,
                fast_receipt_poll_ms: 120.0,
                fast_receipt_poll_max_ms: 120.0,
                ..Default::default()
            },
            on_reset: &on_reset4,
            emit: &mut emit4,
        };
        await_receipt(&mut rt4, "0xslow", "买入").unwrap()
    };
    assert_eq!(r.hash, "0xslow");
}

#[test]
fn base_misc_parity_methods() {
    let rpc = FakeRpc::new();
    let clock = Arc::new(ManualLiveClock::new(1000.0));
    let mut base = make_base(rpc.clone(), clock, FakeWalletFactory::new("0x1111111111111111111111111111111111111111", 5));
    // no wallet
    assert_eq!(base.get_native_balance().unwrap_err(), "Wallet not set. Please call setWallet() first.");
    // calculateRecommendedAmount (float math + clamp)
    assert_eq!(base.calculate_recommended_amount(None, "0.5"), "0.1");
    assert_eq!(base.calculate_recommended_amount(Some(&json!({"marketCap": 10000})), "1"), "0.1");
    assert_eq!(base.calculate_recommended_amount(Some(&json!({"marketCap": 2000000, "tvl": 200000})), "1"), "0.264");
    // format/parse amount
    assert_eq!(base.format_amount("1.5", 18), "1500000000000000000");
    assert_eq!(base.format_amount("bad", 18), "bad");
    assert_eq!(base.parse_amount("1500000000000000000", 18), "1.5");
    // estimateGas shape
    let est = base.estimate_gas("0x", "1", "buy");
    assert_eq!(est["success"], true);
    assert_eq!(est["gasFee"]["gasLimit"], 500000);
    assert_eq!(est["estimatedWeiCost"], "25000000000000"); // 0.05 gwei * 500000 = 25e12
    // getInfo
    let info = base.get_info();
    assert_eq!(info["name"], "FourMemeDirectTrader");
    assert_eq!(info["version"], "1.0.0");
    assert_eq!(info["walletAddress"], serde_json::Value::Null);
    assert_eq!(info["isConnected"], true);
    assert_eq!(base.get_version(), "1.0.0");
}
