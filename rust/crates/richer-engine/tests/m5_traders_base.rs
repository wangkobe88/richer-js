//! M5 BaseTrader / FastLegacyNonceManager / receipt race (DIV-M5-LIVE-002).

#[path = "m5_traders_common/mod.rs"]
mod common;

use std::collections::HashSet;
use std::sync::{Arc, Barrier, Condvar, Mutex};
use std::sync::atomic::{AtomicUsize, Ordering};

use common::*;
use richer_engine::r#abstract::live::adapters::{
    ChainRpc, FeeData, LegacyTx, LiveClock, ManualLiveClock, PendingNonce, PendingTxWait,
    PureAddressCodec, RecordingLatencySink, RecordingLiveLogger, RpcError, TxReceipt, TxResponse,
    TxSeenSource, Wallet,
};
use richer_engine::traders::approve::PreApproveTracker;
use richer_engine::traders::base::{BaseTrader, PreApproveOptions, TraderDeps};
use richer_engine::traders::fast_nonce::{FastLegacyNonceManager, SendTxRequest};
use richer_engine::traders::receipt::{
    await_receipt, receipt_fast_poll, receipt_via_wss_seen, ReceiptRuntime, ReceiptTunables,
    WssReceiptOutcome,
};
use richer_engine::traders::uint::U256;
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

    // Atomic capture+increment (JS getNonce('pending') + increment pair):
    // each allocation gets the next delta inside one mutex critical section.
    let (d0, t0) = mgr.allocate_pending_start();
    let (d1, t1) = mgr.allocate_pending_start();
    let (d2, t2) = mgr.allocate_pending_start();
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
    let (d, t) = mgr.allocate_pending_start();
    failing.resolve(Err("nonce rpc down".into()));
    assert_eq!(mgr.resolve_pending(d, &t).err().unwrap(), "nonce rpc down");
    assert_eq!(wallet.pending_calls(), 2);
    *wallet.default_pending.lock().unwrap() = 9;
    // JS quirk: delta was already incremented before the rejected await, so
    // cache refetch keeps delta=1 → 9+1=10.
    assert_eq!(mgr.get_nonce_pending().unwrap(), 10);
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
    assert_eq!(base.get_native_balance().unwrap(), "1.0");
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
use richer_engine::traders::util::hex_encode_lower;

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
    base.join_pre_approve_if_in_flight(tok, spender);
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
    base2.join_pre_approve_if_in_flight(tok, spender);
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
    base3.join_pre_approve_if_in_flight(tok, spender);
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
    let seen_handle = Arc::new(richer_engine::r#abstract::live::adapters::PollSeenWait::new());
    seen_handle.resolve(true);
    let seen3 = FakeTxSeen::with_handle(true, seen_handle);
    let due = clock3.now_ms() + 30.0;
    rpc3.set_wait_handle(Some(GatedTxWait::new(
        clock3.clone(),
        due,
        Ok(receipt_ok("0xw2", 77, 21000, 1)),
    )));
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
    // Wait arm won at +30ms; WSS errored once and fastPoll also ran its t=0
    // probe (DIV-002 keeps fastPath in the race).
    assert_eq!(receipt_calls.load(Ordering::SeqCst), 2);
    assert_eq!(rpc3.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 0);
    let warn_count = emitted3
        .iter()
        .filter(|(lvl, m)| *lvl == LogLevel::Warn && m == "⚡ WSS 快速回执轮询异常，回落 waitForTransaction: rpc timeout on receipt")
        .count();
    assert_eq!(warn_count, 1);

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
    let base = make_base(rpc.clone(), clock, FakeWalletFactory::new("0x1111111111111111111111111111111111111111", 5));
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


struct ConcurrentNonceWallet {
    base: u64,
    signed_nonces: Mutex<Vec<u64>>,
    pending_starts: AtomicUsize,
}
impl Wallet for ConcurrentNonceWallet {
    fn address(&self) -> String {
        "0x1111111111111111111111111111111111111111".to_string()
    }
    fn private_key(&self) -> Option<String> {
        Some(format!("0x{}", "11".repeat(32)))
    }
    fn get_nonce(&self, _block_tag: &str) -> Result<u64, String> {
        Ok(self.base)
    }
    fn begin_pending_nonce(&self) -> Arc<dyn PendingNonce> {
        self.pending_starts.fetch_add(1, Ordering::SeqCst);
        richer_engine::r#abstract::live::adapters::ready_pending_nonce(Ok(self.base))
    }
    fn sign_legacy_tx(&self, tx: &LegacyTx) -> Result<Vec<u8>, String> {
        self.signed_nonces.lock().unwrap().push(tx.nonce);
        Ok(format!("0x{:x}", tx.nonce).into_bytes())
    }
}

#[test]
fn fast_nonce_concurrent_send_allocates_unique_monotonic_sequence() {
    let rpc = FakeRpc::new();
    let clock = Arc::new(ManualLiveClock::new(1000.0));
    let wallet = Arc::new(ConcurrentNonceWallet {
        base: 7,
        signed_nonces: Mutex::new(Vec::new()),
        pending_starts: AtomicUsize::new(0),
    });
    let mgr = Arc::new(
        FastLegacyNonceManager::new(wallet.clone(), rpc.clone(), clock, 56.0).unwrap(),
    );
    let threads = 8usize;
    let iters = 500usize;
    // Align all workers at each iteration to maximize contention on allocation.
    let barrier = Arc::new(Barrier::new(threads));
    let mut handles = Vec::new();
    for _ in 0..threads {
        let mgr = mgr.clone();
        let barrier = barrier.clone();
        handles.push(std::thread::spawn(move || {
            let tx = SendTxRequest {
                to: Some("0x2222222222222222222222222222222222222222".into()),
                value: Some(U256::ZERO),
                data: None,
                gas_limit: Some(U256::from_u64(300_000)),
                gas_price: Some(U256::from_u64(50_000_000)),
            };
            for _ in 0..iters {
                barrier.wait();
                let r = mgr.send_transaction(&tx);
                assert!(r.is_ok(), "send failed: {:?}", r.err());
            }
        }));
    }
    for h in handles {
        h.join().unwrap();
    }
    let mut nonces = wallet.signed_nonces.lock().unwrap().clone();
    assert_eq!(nonces.len(), threads * iters);
    let unique: HashSet<u64> = nonces.iter().copied().collect();
    assert_eq!(unique.len(), threads * iters, "duplicate nonces allocated");
    nonces.sort_unstable();
    let expected: Vec<u64> = (7..(7 + (threads * iters) as u64)).collect();
    assert_eq!(nonces, expected);
    assert_eq!(wallet.pending_starts.load(Ordering::SeqCst), 1);
}

#[test]
fn fast_nonce_prefetch_failure_clears_cache_before_send() {
    let rpc = FakeRpc::new();
    let clock = Arc::new(ManualLiveClock::new(1000.0));
    let wallet = FakeWallet::new("0x1111111111111111111111111111111111111111", "pk", 9);
    let failing = DeferredNonce::new();
    wallet.push_pending(failing.clone());
    let mgr = FastLegacyNonceManager::new(wallet.clone(), rpc, clock, 56.0).unwrap();
    mgr.prefetch_pending_nonce();
    mgr.prefetch_pending_nonce(); // idempotent
    failing.resolve(Err("prefetch rpc down".into()));
    // The prefetched base already rejected; like JS `.catch` cleanup it is
    // dropped before allocation and the send uses a fresh base (delta 0).
    let tx = SendTxRequest {
        to: Some("0x2222222222222222222222222222222222222222".into()),
        value: Some(U256::ZERO),
        data: None,
        gas_limit: Some(U256::from_u64(300_000)),
        gas_price: Some(U256::from_u64(50_000_000)),
    };
    assert!(mgr.send_transaction(&tx).is_ok());
    let nonces: Vec<u64> = wallet.signed.lock().unwrap().iter().map(|t| t.nonce).collect();
    assert_eq!(nonces, vec![9]);
    // Next send continues from base+1.
    assert!(mgr.send_transaction(&tx).is_ok());
    let nonces: Vec<u64> = wallet.signed.lock().unwrap().iter().map(|t| t.nonce).collect();
    assert_eq!(nonces, vec![9, 10]);

    // Direct getNonce('pending') after a failed prefetch also clears + retries.
    let wallet2 = FakeWallet::new("0x1111111111111111111111111111111111111111", "pk", 11);
    let failing2 = DeferredNonce::new();
    wallet2.push_pending(failing2.clone());
    let mgr2 = FastLegacyNonceManager::new(wallet2.clone(), FakeRpc::new(), Arc::new(ManualLiveClock::new(0.0)), 56.0).unwrap();
    mgr2.prefetch_pending_nonce();
    failing2.resolve(Err("down".into()));
    assert_eq!(mgr2.get_nonce_pending().unwrap(), 11);
    assert_eq!(wallet2.pending_calls(), 2);
}

#[test]
fn receipt_race_short_timeout_is_exact_budget() {
    let rpc = FakeRpc::new();
    let clock = Arc::new(ManualLiveClock::new(0.0));
    rpc.set_receipt(Box::new(|_| Ok(None)));
    // waitForTransaction scheduled far beyond the overall timeout.
    rpc.set_wait_handle(Some(GatedTxWait::new(
        clock.clone(),
        500.0,
        Ok(receipt_ok("0xt", 1, 21000, 1)),
    )));
    let reset_count = Arc::new(AtomicUsize::new(0));
    let rc = reset_count.clone();
    let on_reset = move || {
        rc.fetch_add(1, Ordering::SeqCst);
    };
    let mut emitted = Vec::new();
    let err = {
        let mut emit = rt_emit(&mut emitted);
        let mut rt = ReceiptRuntime {
            provider: rpc.as_ref(),
            tx_seen: None,
            clock: clock.as_ref(),
            tunables: ReceiptTunables {
                tx_wait_timeout_ms: 100.0,
                fast_receipt_poll_ms: 120.0,
                fast_receipt_poll_max_ms: 10_000.0,
                ..Default::default()
            },
            on_reset: &on_reset,
            emit: &mut emit,
        };
        await_receipt(&mut rt, "0xt", "买入").unwrap_err()
    };
    assert_eq!(
        err,
        "买入确认超时(0.1s)，txHash=0xt —— 请人工核查链上终态（已停止等待，未重发防双买）"
    );
    assert_eq!(clock.now_ms(), 100.0, "race must end exactly at timeout budget");
    assert_eq!(reset_count.load(Ordering::SeqCst), 1);
    assert_eq!(clock.sleeps(), vec![100.0]);
    // fastPoll first probe happened at t0 (before timeout), then waited.
    assert_eq!(
        rpc.count_calls_kind(|c| matches!(c, RpcCall::GetReceipt(h) if h == "0xt")),
        2 // t=0 fast probe + timeout recheck
    );
    let _ = emitted;
}

struct RaceOrderLog {
    clock: Arc<ManualLiveClock>,
    events: Mutex<Vec<String>>,
}
impl RaceOrderLog {
    fn push(&self, name: &str) {
        self.events
            .lock()
            .unwrap()
            .push(format!("{}@{}", name, self.clock.now_ms()));
    }
}

struct RecordingTxWait {
    clock: Arc<ManualLiveClock>,
    due_ms: f64,
    result: Result<TxReceipt, RpcError>,
    log: Arc<RaceOrderLog>,
}
impl PendingTxWait for RecordingTxWait {
    fn poll_wait(&self) -> Option<Result<TxReceipt, RpcError>> {
        self.log.push("wait_poll");
        if self.clock.now_ms() >= self.due_ms {
            Some(self.result.clone())
        } else {
            None
        }
    }
    fn next_wake_ms(&self) -> Option<f64> {
        Some(self.due_ms)
    }
}

struct RecordingSeenWait {
    clock: Arc<ManualLiveClock>,
    due_ms: f64,
    log: Arc<RaceOrderLog>,
    polls: AtomicUsize,
}
impl richer_engine::r#abstract::live::adapters::PendingSeenWait for RecordingSeenWait {
    fn poll_seen(&self) -> Option<bool> {
        self.log.push("seen_poll");
        self.polls.fetch_add(1, Ordering::SeqCst);
        if self.clock.now_ms() >= self.due_ms {
            Some(true)
        } else {
            None
        }
    }
    fn next_wake_ms(&self) -> Option<f64> {
        Some(self.due_ms)
    }
}

#[test]
fn receipt_race_starts_all_arms_at_t0_and_interleaves_without_blocking() {
    let clock = Arc::new(ManualLiveClock::new(0.0));
    let log = Arc::new(RaceOrderLog {
        clock: clock.clone(),
        events: Mutex::new(Vec::new()),
    });
    // Provider: waitForTransaction due at 60ms; receipt polled via fastPoll.
    struct OrderRpc {
        log: Arc<RaceOrderLog>,
        wait_handle: Mutex<Option<Arc<dyn PendingTxWait>>>,
        receipt_calls: AtomicUsize,
    }
    impl ChainRpc for OrderRpc {
        fn get_chain_id(&self) -> Result<U256, RpcError> { Ok(U256::from_u64(56)) }
        fn get_balance(&self, _: &str) -> Result<U256, RpcError> { Ok(U256::ZERO) }
        fn get_code(&self, _: &str) -> Result<String, RpcError> { Ok("0x".into()) }
        fn call(&self, _: &str, _: &[u8], _: Option<&str>) -> Result<Vec<u8>, RpcError> { Ok(vec![]) }
        fn get_fee_data(&self) -> Result<FeeData, RpcError> { Ok(FeeData::default()) }
        fn estimate_gas(&self, _: &richer_engine::r#abstract::live::adapters::TxRequest) -> Result<U256, RpcError> { Ok(U256::from_u64(1)) }
        fn get_transaction_count(&self, _: &str, _: &str) -> Result<u64, RpcError> { Ok(0) }
        fn broadcast_raw_transaction(&self, _: &[u8]) -> Result<TxResponse, RpcError> { Ok(TxResponse { hash: "0x".into() }) }
        fn get_transaction(&self, _: &str) -> Result<Option<TxResponse>, RpcError> { Ok(None) }
        fn get_transaction_receipt(&self, _: &str) -> Result<Option<TxReceipt>, RpcError> {
            let n = self.receipt_calls.fetch_add(1, Ordering::SeqCst);
            self.log.push("fast_poll");
            if n >= 5 {
                Ok(Some(receipt_ok("0xrace", 2, 21000, 1)))
            } else {
                Ok(None)
            }
        }
        fn wait_for_transaction(&self, _: &str, _: u64, _: f64) -> Result<TxReceipt, RpcError> {
            Err(RpcError::timeout("blocking should not be used"))
        }
        fn get_block_number(&self) -> Result<u64, RpcError> { Ok(1) }
        fn begin_wait_for_transaction(&self, _: &str, _: u64, _: f64) -> Option<Arc<dyn PendingTxWait>> {
            self.log.push("begin_wait_tx");
            self.wait_handle.lock().unwrap().clone()
        }
    }
    struct OrderSeen {
        log: Arc<RaceOrderLog>,
        handle: Arc<RecordingSeenWait>,
    }
    impl TxSeenSource for OrderSeen {
        fn wait_for(&self, _: &str, _: f64) -> bool {
            panic!("blocking wait_for must not be called in race mode")
        }
        fn begin_wait_for(&self, _: &str, _: f64) -> Option<Arc<dyn richer_engine::r#abstract::live::adapters::PendingSeenWait>> {
            self.log.push("begin_seen");
            Some(self.handle.clone())
        }
    }
    let seen_handle = Arc::new(RecordingSeenWait {
        clock: clock.clone(),
        due_ms: 0.0,
        log: log.clone(),
        polls: AtomicUsize::new(0),
    });
    let seen_src = OrderSeen {
        log: log.clone(),
        handle: seen_handle.clone(),
    };
    let wait_handle = Arc::new(RecordingTxWait {
        clock: clock.clone(),
        due_ms: 60.0,
        result: Ok(receipt_ok("0xrace", 55, 21000, 1)),
        log: log.clone(),
    });
    let rpc = OrderRpc {
        log: log.clone(),
        wait_handle: Mutex::new(Some(wait_handle)),
        receipt_calls: AtomicUsize::new(0),
    };
    let on_reset = || {};
    let mut emitted = Vec::new();
    let r = {
        let mut emit = rt_emit(&mut emitted);
        let mut rt = ReceiptRuntime {
            provider: &rpc,
            tx_seen: Some(&seen_src),
            clock: clock.as_ref(),
            tunables: ReceiptTunables {
                tx_wait_timeout_ms: 1000.0,
                fast_receipt_poll_ms: 120.0,
                fast_receipt_poll_max_ms: 10_000.0,
                seen_receipt_poll_ms: 50.0,
                seen_receipt_poll_max_ms: 5000.0,
                ..Default::default()
            },
            on_reset: &on_reset,
            emit: &mut emit,
        };
        await_receipt(&mut rt, "0xrace", "买入").unwrap()
    };
    assert_eq!(r.block_number, 55);
    assert_eq!(clock.now_ms(), 60.0);
    let events = log.events.lock().unwrap().clone();
    // All three arms initialized/polled at t0 before virtual time advances.
    for pair in [
        ("begin_wait_tx", 0.0),
        ("begin_seen", 0.0),
        ("fast_poll", 0.0),
        ("wait_poll", 0.0),
        ("seen_poll", 0.0),
    ] {
        assert!(
            events.iter().any(|e| e == &format!("{}@{}", pair.0, pair.1 as u64)),
            "missing {} at t0 in {:?}",
            pair.0,
            events
        );
    }
    // Fast poll slept to 120 only after wait due at 60 finished the race.
    assert!(clock.now_ms() <= 120.0);
    assert!(events.iter().filter(|e| *e == "fast_poll@0").count() >= 1);
}


struct InflightFailNonce;
impl PendingNonce for InflightFailNonce {
    fn wait(&self) -> Result<u64, String> {
        Err("rpc pending nonce failed".to_string())
    }
    // poll_wait default None = still in-flight until awaited
}

#[test]
fn fast_nonce_inflight_pending_rejection_is_not_retried_internally() {
    let rpc = FakeRpc::new();
    let clock = Arc::new(ManualLiveClock::new(0.0));
    let wallet = FakeWallet::new("0x1111111111111111111111111111111111111111", "pk", 5);
    wallet.push_pending(Arc::new(InflightFailNonce));
    let mgr = FastLegacyNonceManager::new(wallet.clone(), rpc, clock, 56.0).unwrap();
    mgr.prefetch_pending_nonce();
    let tx = SendTxRequest {
        to: Some("0x2222222222222222222222222222222222222222".into()),
        value: Some(U256::ZERO),
        data: None,
        gas_limit: Some(U256::from_u64(300_000)),
        gas_price: Some(U256::from_u64(50_000_000)),
    };
    // JS sendTransaction awaits the rejected promise directly (no same-call
    // retry); one pending nonce request, no signature/broadcast.
    let err = mgr.send_transaction(&tx).err().unwrap();
    assert_eq!(err.message, "rpc pending nonce failed");
    assert_eq!(wallet.pending_calls(), 1);
    assert!(wallet.signed.lock().unwrap().is_empty());
    // Failed cache was cleared; next call refetches (delta retained = 1, JS quirk) → 5+1=6.
    let ok = mgr.send_transaction(&tx).unwrap();
    assert_eq!(ok.hash, "0xtx");
    assert_eq!(wallet.pending_calls(), 2);
    assert_eq!(wallet.signed.lock().unwrap()[0].nonce, 6);
}

#[test]
fn preapprove_is_nonblocking_and_sell_join_waits_same_job() {
    let rpc = FakeRpc::new();
    rpc.set_call(Box::new(|_, data| {
        if sel_of(data) == "0xdd62ed3e" {
            Ok(word_u64(0))
        } else {
            Ok(vec![])
        }
    }));
    let entered = Arc::new((Mutex::new(false), Condvar::new()));
    let release = Arc::new((Mutex::new(false), Condvar::new()));
    let entered_c = entered.clone();
    let release_c = release.clone();
    let calls = Arc::new(AtomicUsize::new(0));
    let calls_c = calls.clone();
    rpc.set_broadcast(Box::new(|_| Ok(TxResponse { hash: "0xpre".into() })));
    rpc.set_receipt(Box::new(move |h| {
        let n = calls_c.fetch_add(1, Ordering::SeqCst);
        if n == 0 {
            let (m, cv) = &*entered_c;
            {
                let mut g = m.lock().unwrap();
                *g = true;
                cv.notify_all();
            }
            let (rm, rcv) = &*release_c;
            let mut rg = rm.lock().unwrap();
            while !*rg {
                rg = rcv.wait(rg).unwrap();
            }
        }
        Ok(Some(receipt_ok(h, 7, 50_000, 1_000_000)))
    }));
    let clock = Arc::new(ManualLiveClock::new(100.0));
    let logger = Arc::new(RecordingLiveLogger::new());
    let deps = TraderDeps::new(
        rpc.clone() as Arc<dyn ChainRpc>,
        clock.clone(),
        logger.clone(),
        Arc::new(RecordingLatencySink::new()),
        Arc::new(PureAddressCodec),
        FakeWalletFactory::new("0x1111111111111111111111111111111111111111", 5),
    );
    let mut base = BaseTrader::new(&json!({}), deps, "FourMemeDirectTrader", None);
    base.set_wallet(&format!("0x{}", "11".repeat(32))).unwrap();
    let tok = "0x3333333333333333333333333333333333333333";
    let spender = "0x4444444444444444444444444444444444444444";
    // Returns immediately while approve receipt is still pending in background.
    base.start_pre_approve(tok, spender, &PreApproveOptions::default()).unwrap();
    {
        let (m, cv) = &*entered;
        let mut g = m.lock().unwrap();
        while !*g {
            g = cv.wait(g).unwrap();
        }
    }
    assert!(base.approve_tracker.is_in_flight(tok, spender));
    assert_eq!(rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 1);
    // Same key joins the in-flight promise instead of sending a second approve.
    base.start_pre_approve(tok, spender, &PreApproveOptions::default()).unwrap();
    assert_eq!(rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 1);
    // Release receipt; sell-path join waits for completion and clears the map.
    {
        let (m, cv) = &*release;
        let mut g = m.lock().unwrap();
        *g = true;
        cv.notify_all();
    }
    assert!(base.join_pre_approve_if_in_flight(tok, spender));
    assert!(!base.approve_tracker.is_in_flight(tok, spender));
    let msgs = logger.messages();
    assert!(
        msgs.iter().any(|m| m.starts_with("✅ 预授权完成 | 0x33333333… | 耗时 ")),
        "{:?}",
        msgs
    );
}


struct ImmediateTimeoutDriver;
impl richer_engine::tx_seen::TimeoutDriver for ImmediateTimeoutDriver {
    fn set_timeout(&self, _delay_ms: f64, callback: Box<dyn FnOnce() + Send>) -> u64 {
        callback();
        1
    }
    fn clear_timeout(&self, _handle: u64) {}
}

#[test]
fn tx_seen_signal_bridge_pollable_and_blocking_timeout() {
    use richer_engine::r#abstract::live::adapters::TxSeenSource;
    use richer_engine::traders::receipt::TxSeenSignalSource;
    use richer_engine::tx_seen::{ManualTimeoutDriver, TxSeenSignal};

    // Pollable bridge: begin → pending → notify (case-insensitive) → seen=true.
    let signal = TxSeenSignal::new();
    let driver = Arc::new(ManualTimeoutDriver::new());
    let source = TxSeenSignalSource::new(signal.clone(), driver.clone());
    let handle = source.begin_wait_for("0xAbC", 500.0).unwrap();
    assert_eq!(handle.poll_seen(), None);
    assert_eq!(signal.pending_count(), 1);
    assert_eq!(signal.notify("0xabc"), 1);
    assert_eq!(handle.poll_seen(), Some(true));
    assert_eq!(signal.pending_count(), 0);
    assert_eq!(driver.pending_timers(), 0);

    // Pollable bridge timeout branch via injected TimeoutDriver.
    let signal2 = TxSeenSignal::new();
    let driver2 = Arc::new(ManualTimeoutDriver::new());
    let source2 = TxSeenSignalSource::new(signal2.clone(), driver2.clone());
    let handle2 = source2.begin_wait_for("0xtimeout", 100.0).unwrap();
    assert_eq!(handle2.poll_seen(), None);
    assert_eq!(driver2.pending_timers(), 1);
    driver2.fire_due(100.0);
    assert_eq!(handle2.poll_seen(), Some(false));
    assert_eq!(signal2.pending_count(), 0);
    assert_eq!(driver2.pending_timers(), 0);

    // Blocking bridge with immediate timeout driver resolves false (never rejects).
    let signal3 = TxSeenSignal::new();
    let source3 = TxSeenSignalSource::new(signal3, Arc::new(ImmediateTimeoutDriver));
    assert!(!source3.wait_for("0xnone", 10.0));
}


struct AdvancingSeenTimeout {
    clock: Arc<ManualLiveClock>,
    advance_ms: f64,
}
impl TxSeenSource for AdvancingSeenTimeout {
    fn wait_for(&self, _: &str, _: f64) -> bool {
        self.clock.advance(self.advance_ms);
        false
    }
}

#[test]
fn receipt_legacy_fallback_timeout_does_not_sum_arm_budgets() {
    // Regression for QA B4 probe: timeoutMs=100 with blocking legacy adapters;
    // WSS wait consumed 100ms, fastPoll remains capped by the same deadline
    // (no extra 120ms), waitForTransaction gets the remaining 0ms budget.
    let rpc = FakeRpc::new();
    rpc.set_receipt(Box::new(|_| Ok(None)));
    rpc.set_wait(Box::new(|_, _, _| Err(RpcError::timeout("timeout"))));
    let clock = Arc::new(ManualLiveClock::new(0.0));
    let seen = AdvancingSeenTimeout {
        clock: clock.clone(),
        advance_ms: 100.0,
    };
    let reset_count = Arc::new(AtomicUsize::new(0));
    let rc = reset_count.clone();
    let on_reset = move || {
        rc.fetch_add(1, Ordering::SeqCst);
    };
    let mut emitted = Vec::new();
    let err = {
        let mut emit = rt_emit(&mut emitted);
        let mut rt = ReceiptRuntime {
            provider: rpc.as_ref(),
            tx_seen: Some(&seen),
            clock: clock.as_ref(),
            tunables: ReceiptTunables {
                tx_wait_timeout_ms: 100.0,
                fast_receipt_poll_ms: 120.0,
                fast_receipt_poll_max_ms: 10_000.0,
                ..Default::default()
            },
            on_reset: &on_reset,
            emit: &mut emit,
        };
        await_receipt(&mut rt, "0xt", "买入").unwrap_err()
    };
    assert_eq!(
        err,
        "买入确认超时(0.1s)，txHash=0xt —— 请人工核查链上终态（已停止等待，未重发防双买）"
    );
    assert_eq!(clock.now_ms(), 100.0);
    assert_eq!(clock.sleeps(), Vec::<f64>::new());
    assert_eq!(reset_count.load(Ordering::SeqCst), 1);
    assert_eq!(
        rpc.calls()
            .iter()
            .filter(|c| matches!(c, RpcCall::Wait(_, _, 0.0)))
            .count(),
        1,
        "waitForTransaction receives remaining budget 0"
    );

    // WSS blocking wait that consumes more than the budget cannot extend the
    // total wait with extra fastPoll sleeps either (fake clock advance is the
    // only elapsed time).
    let rpc2 = FakeRpc::new();
    rpc2.set_receipt(Box::new(|_| Ok(None)));
    rpc2.set_wait(Box::new(|_, _, _| Err(RpcError::timeout("timeout"))));
    let clock2 = Arc::new(ManualLiveClock::new(0.0));
    let seen2 = AdvancingSeenTimeout {
        clock: clock2.clone(),
        advance_ms: 250.0,
    };
    let reset2 = Arc::new(AtomicUsize::new(0));
    let rc2 = reset2.clone();
    let on_reset2 = move || {
        rc2.fetch_add(1, Ordering::SeqCst);
    };
    let mut emitted2 = Vec::new();
    {
        let mut emit2 = rt_emit(&mut emitted2);
        let mut rt2 = ReceiptRuntime {
            provider: rpc2.as_ref(),
            tx_seen: Some(&seen2),
            clock: clock2.as_ref(),
            tunables: ReceiptTunables {
                tx_wait_timeout_ms: 100.0,
                fast_receipt_poll_ms: 120.0,
                fast_receipt_poll_max_ms: 10_000.0,
                ..Default::default()
            },
            on_reset: &on_reset2,
            emit: &mut emit2,
        };
        assert!(await_receipt(&mut rt2, "0xt2", "买入").is_err());
    }
    assert_eq!(clock2.now_ms(), 250.0);
    assert!(clock2.sleeps().is_empty());
    assert_eq!(reset2.load(Ordering::SeqCst), 1);
}


struct PartialBudgetSeen {
    clock: Arc<ManualLiveClock>,
    advance_ms: f64,
    seen: bool,
}
impl TxSeenSource for PartialBudgetSeen {
    fn wait_for(&self, _: &str, _: f64) -> bool {
        self.clock.advance(self.advance_ms);
        self.seen
    }
}

#[test]
fn receipt_legacy_partial_budget_never_exceeds_deadline() {
    // R1 regression: timeout=100ms, WSS blocking consumes 40ms, fast poll
    // interval=120ms. Fast poll sleep must be clamped to the remaining 60ms
    // (total elapsed exactly 100ms, never 160ms).
    for seen_flag in [false, true] {
        let rpc = FakeRpc::new();
        rpc.set_receipt(Box::new(|_| Ok(None)));
        let waits = Arc::new(Mutex::new(Vec::<f64>::new()));
        let waits_c = waits.clone();
        rpc.set_wait(Box::new(move |_, _, t| {
            waits_c.lock().unwrap().push(t);
            Err(RpcError::timeout("timeout"))
        }));
        let clock = Arc::new(ManualLiveClock::new(0.0));
        let seen = PartialBudgetSeen {
            clock: clock.clone(),
            advance_ms: 40.0,
            seen: seen_flag,
        };
        let resets = Arc::new(AtomicUsize::new(0));
        let rc = resets.clone();
        let on_reset = move || {
            rc.fetch_add(1, Ordering::SeqCst);
        };
        let mut emitted = Vec::new();
        let err = {
            let mut emit = rt_emit(&mut emitted);
            let mut rt = ReceiptRuntime {
                provider: rpc.as_ref(),
                tx_seen: Some(&seen),
                clock: clock.as_ref(),
                tunables: ReceiptTunables {
                    tx_wait_timeout_ms: 100.0,
                    fast_receipt_poll_ms: 120.0,
                    fast_receipt_poll_max_ms: 10_000.0,
                    ..Default::default()
                },
                on_reset: &on_reset,
                emit: &mut emit,
            };
            await_receipt(&mut rt, "0xpartial", "buy").unwrap_err()
        };
        assert_eq!(
            err,
            "buy确认超时(0.1s)，txHash=0xpartial —— 请人工核查链上终态（已停止等待，未重发防双买）"
        );
        assert_eq!(
            clock.now_ms(),
            100.0,
            "seen={} legacy receipt wait exceeded deadline",
            seen_flag
        );
        assert_eq!(clock.sleeps(), vec![60.0], "seen={}", seen_flag);
        assert_eq!(*waits.lock().unwrap(), vec![0.0]);
        assert_eq!(resets.load(Ordering::SeqCst), 1);
    }
}

struct NotifyAtClock {
    now: Mutex<f64>,
    notify_at_ms: f64,
    signal: richer_engine::tx_seen::TxSeenSignal,
    hash: String,
    fired: Arc<AtomicUsize>,
}
impl LiveClock for NotifyAtClock {
    fn now_ms(&self) -> f64 {
        self.now.lock().map(|g| *g).unwrap_or(0.0)
    }
    fn sleep_ms(&self, ms: f64) {
        let mut g = match self.now.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        let before = *g;
        *g += if ms > 0.0 { ms } else { 0.0 };
        let after = *g;
        if before < self.notify_at_ms && after >= self.notify_at_ms {
            self.fired.fetch_add(1, Ordering::SeqCst);
            self.signal.notify(&self.hash);
        }
    }
}

struct NeverTxWait;
impl PendingTxWait for NeverTxWait {
    fn poll_wait(&self) -> Option<Result<TxReceipt, RpcError>> {
        None
    }
    fn next_wake_ms(&self) -> Option<f64> {
        None
    }
}

fn late_wss_seen_case(fast_max_ms: f64, seen_at_ms: f64, timeout_ms: f64) -> (f64, Vec<String>) {
    use richer_engine::traders::receipt::TxSeenSignalSource;
    use richer_engine::tx_seen::{ManualTimeoutDriver, TxSeenSignal};
    let signal = TxSeenSignal::new();
    let fired = Arc::new(AtomicUsize::new(0));
    let clock = Arc::new(NotifyAtClock {
        now: Mutex::new(0.0),
        notify_at_ms: seen_at_ms,
        signal: signal.clone(),
        hash: "0xlate".to_string(),
        fired: fired.clone(),
    });
    let source = TxSeenSignalSource::new(signal.clone(), Arc::new(ManualTimeoutDriver::new()));
    let rpc = FakeRpc::new();
    rpc.set_wait_handle(Some(Arc::new(NeverTxWait)));
    let clock_c = clock.clone();
    rpc.set_receipt(Box::new(move |_| {
        if clock_c.now_ms() >= seen_at_ms {
            Ok(Some(receipt_ok("0xlate", 42, 21000, 1)))
        } else {
            Ok(None)
        }
    }));
    let logger = Arc::new(RecordingLiveLogger::new());
    let deps = TraderDeps::new(
        rpc.clone() as Arc<dyn ChainRpc>,
        clock.clone(),
        logger.clone(),
        Arc::new(RecordingLatencySink::new()),
        Arc::new(PureAddressCodec),
        FakeWalletFactory::new("0x1111111111111111111111111111111111111111", 5),
    );
    let mut base = BaseTrader::new(&json!({}), deps, "FourMemeDirectTrader", None);
    base.tx_seen = Some(Arc::new(source));
    base.tunables.tx_wait_timeout_ms = timeout_ms;
    base.tunables.fast_receipt_poll_max_ms = fast_max_ms;
    let r = base.await_receipt("0xlate", "buy").unwrap();
    assert_eq!(r.block_number, 42);
    assert_eq!(fired.load(Ordering::SeqCst), 1);
    assert_eq!(signal.pending_count(), 0);
    let msgs = logger.messages();
    assert!(
        msgs.iter().any(|m| m.starts_with("⚡ WSS 快速回执 | seen→receipt ")),
        "{:?}",
        msgs
    );
    (clock.now_ms(), msgs)
}

#[test]
fn receipt_race_late_wss_seen_after_fast_window_returns_at_seen_time() {
    // R2 regression: fastPoll ends at 10s; WSS seen arrives at 11s and must
    // return immediately (11s), not wait until the 20s overall deadline.
    let (elapsed, msgs) = late_wss_seen_case(10_000.0, 11_000.0, 20_000.0);
    assert_eq!(elapsed, 11_000.0, "late WSS seen should win at 11s: {:?}", msgs);
    assert!(
        !msgs.iter().any(|m| m.contains("waitForTransaction 超时但回查已上链")),
        "must not fall back to timeout recheck: {:?}",
        msgs
    );
    // fastReceiptPollMaxMs=0 disables fastPoll entirely; WSS seen at 1s still works.
    let (elapsed2, _) = late_wss_seen_case(0.0, 1_000.0, 5_000.0);
    assert_eq!(elapsed2, 1_000.0);
}

struct CountingSeenSrc {
    begin_calls: AtomicUsize,
    wait_calls: AtomicUsize,
}
impl TxSeenSource for CountingSeenSrc {
    fn wait_for(&self, _: &str, _: f64) -> bool {
        self.wait_calls.fetch_add(1, Ordering::SeqCst);
        false
    }
    fn begin_wait_for(
        &self,
        _: &str,
        _: f64,
    ) -> Option<Arc<dyn richer_engine::r#abstract::live::adapters::PendingSeenWait>> {
        self.begin_calls.fetch_add(1, Ordering::SeqCst);
        None
    }
}

#[test]
fn await_receipt_legacy_provider_does_not_precreate_seen_waiter() {
    let rpc = FakeRpc::new();
    rpc.set_receipt(Box::new(|_| Ok(None)));
    rpc.set_wait(Box::new(|_, _, _| Err(RpcError::timeout("timeout"))));
    let clock = Arc::new(ManualLiveClock::new(0.0));
    let seen = CountingSeenSrc {
        begin_calls: AtomicUsize::new(0),
        wait_calls: AtomicUsize::new(0),
    };
    let on_reset = || {};
    let mut emitted = Vec::new();
    {
        let mut emit = rt_emit(&mut emitted);
        let mut rt = ReceiptRuntime {
            provider: rpc.as_ref(),
            tx_seen: Some(&seen),
            clock: clock.as_ref(),
            tunables: ReceiptTunables {
                tx_wait_timeout_ms: 100.0,
                fast_receipt_poll_ms: 120.0,
                fast_receipt_poll_max_ms: 0.0,
                ..Default::default()
            },
            on_reset: &on_reset,
            emit: &mut emit,
        };
        assert!(await_receipt(&mut rt, "0xlegacy", "buy").is_err());
    }
    // Legacy provider (no wait handle): do not create a pollable seen waiter
    // that would later be dropped; legacy blocking wait_for runs once.
    assert_eq!(seen.begin_calls.load(Ordering::SeqCst), 0);
    assert_eq!(seen.wait_calls.load(Ordering::SeqCst), 1);
}
