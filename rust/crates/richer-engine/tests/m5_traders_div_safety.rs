//! M5 safety divergences: DIV-M5-LIVE-001/002/003 focused anchors.

#[path = "m5_traders_common/mod.rs"]
mod common;

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use common::*;
use richer_core::decimal::{Decimal, DECIMAL20};
use richer_engine::r#abstract::live::adapters::{
    ChainRpc, LiveClock, ManualLiveClock, PureAddressCodec, RecordingLatencySink,
    RecordingLiveLogger, RpcError,
};
use richer_engine::r#abstract::live::live_record_trade;
use richer_engine::traders::flap::FlapPortalTrader;
use richer_engine::traders::fourmeme::FourMemeDirectTrader;
use richer_engine::traders::TraderDeps;
use richer_engine::traits::LogLevel;
use serde_json::json;

fn dec(s: &str) -> Decimal {
    Decimal::from_str_with(DECIMAL20, s).unwrap()
}

fn install_div002_race(
    rpc: &FakeRpc,
    clock: &Arc<ManualLiveClock>,
    hash: &str,
    block: i64,
) -> Arc<FakeTxSeen> {
    let seen_handle = Arc::new(richer_engine::r#abstract::live::adapters::PollSeenWait::new());
    seen_handle.resolve(true);
    let seen = FakeTxSeen::with_handle(true, seen_handle);
    let due = clock.now_ms() + 30.0;
    rpc.set_wait_handle(Some(GatedTxWait::new(
        clock.clone(),
        due,
        Ok(receipt_ok(hash, block, 21000, 1)),
    )));
    seen
}

fn run_record(
    direction: &str,
    amount: &str,
    held: Option<&str>,
    first_err: Option<&str>,
    reconcile_err: Option<&str>,
    second_err: Option<&str>,
) -> (Option<Decimal>, Vec<(LogLevel, String)>, Vec<(String, String)>, Vec<String>) {
    let mut logs = Vec::new();
    let mut alerts = Vec::new();
    let mut executed = Vec::new();
    let mut first = true;
    let mut reconcile_calls = 0usize;
    let pos = held.map(dec);
    let mut outcome = live_record_trade(
        direction,
        "0xtok",
        &dec(amount),
        1.0,
        &mut || pos.clone(),
        &mut |a| {
            executed.push(a.to_string());
            if first {
                first = false;
                if let Some(e) = first_err {
                    return Err(e.to_string());
                }
            } else if let Some(e) = second_err {
                return Err(e.to_string());
            }
            Ok(())
        },
        &mut || {
            reconcile_calls += 1;
            if let Some(e) = reconcile_err {
                Err(e.to_string())
            } else {
                Ok(())
            }
        },
        &mut |t, m| {
            alerts.push((t.to_string(), m.to_string()));
            Ok(())
        },
        &mut |lvl, m| logs.push((lvl, m.to_string())),
    );
    let _ = reconcile_calls;
    (outcome.take(), logs, alerts, executed)
}

#[test]
fn div_003_record_trade_normal_path() {
    let (out, logs, alerts, executed) = run_record("buy", "10", None, None, None, None);
    assert_eq!(out, Some(dec("10")));
    assert_eq!(executed, vec!["10"]);
    assert!(logs.is_empty());
    assert!(alerts.is_empty());
}

#[test]
fn div_003_sell_clamp_within_1e9_and_no_clamp_beyond() {
    // relative diff 1e-9 exactly → clamp to held (GROK 907/906 shape scaled)
    let (out, logs, alerts, executed) = run_record(
        "sell",
        "100.0000001",
        Some("100"),
        Some("Insufficient token balance"),
        None,
        None,
    );
    assert_eq!(out, Some(dec("100")));
    assert_eq!(executed, vec!["100.0000001", "100"]);
    assert!(alerts.is_empty());
    assert!(logs.iter().any(|(l, m)| *l == LogLevel::Warn
        && m == "卖出记账数量 100.0000001 略超账面 100（相对差≤1e-9），钳到账面持有量重试"));
    assert!(logs.iter().any(|(l, m)| *l == LogLevel::Warn
        && m == "记账失败（Insufficient token balance），对账修正 cash 后重试"));

    // relative diff 1.0000001e-9 → NOT clamped
    let (out, logs, _, executed) = run_record(
        "sell",
        "100.00000010000001",
        Some("100"),
        Some("Insufficient token balance"),
        None,
        None,
    );
    assert_eq!(out, Some(dec("100.00000010000001")));
    assert_eq!(executed, vec!["100.00000010000001", "100.00000010000001"]);
    assert!(!logs.iter().any(|(_, m)| m.contains("钳到账面持有量重试")));

    // true oversell 150 → 100 not clamped; retry fails → None + alert
    let (out, logs, alerts, executed) = run_record(
        "sell",
        "150",
        Some("100"),
        Some("Insufficient token balance"),
        None,
        Some("Insufficient token balance"),
    );
    assert_eq!(out, None);
    assert_eq!(executed, vec!["150", "150"]);
    assert_eq!(alerts.len(), 1);
    assert_eq!(alerts[0].0, "⚠️ live 记账失败（链上已成交）");
    assert!(logs.iter().any(|(l, m)| *l == LogLevel::Error
        && m == "记账失败（链上已成交，持仓账目待 _syncHoldings 对账）: Insufficient token balance"));
}

#[test]
fn div_003_reconcile_throw_isolated_and_retry() {
    // firstError → reconcile throws RPC error → isolated, retry succeeds
    let (out, logs, alerts, executed) = run_record(
        "sell",
        "10",
        Some("100"),
        Some("Insufficient token balance"),
        Some("RPC timeout during reconcile"),
        None,
    );
    assert_eq!(out, Some(dec("10")));
    assert_eq!(executed, vec!["10", "10"]);
    assert!(logs.iter().any(|(l, m)| *l == LogLevel::Error
        && m == "对账失败（不影响链上成交事实）: RPC timeout during reconcile"));
    assert_eq!(alerts.len(), 1);
    assert_eq!(alerts[0].0, "⚠️ live 记账/对账失败（链上已成交）");

    // second error after reconcile throw → still no throw; None + second alert/log
    let (out, logs, alerts, _) = run_record(
        "buy",
        "10",
        None,
        Some("Insufficient cash"),
        Some("RPC timeout during reconcile"),
        Some("Insufficient cash"),
    );
    assert_eq!(out, None);
    assert_eq!(alerts.len(), 2);
    assert_eq!(alerts[0].0, "⚠️ live 记账/对账失败（链上已成交）");
    assert_eq!(alerts[1].0, "⚠️ live 记账失败（链上已成交）");
    assert!(logs.iter().any(|(_, m)| m == "记账失败（Insufficient cash），对账修正 cash 后重试"));
    assert!(logs.iter().any(|(l, m)| *l == LogLevel::Error
        && m == "记账失败（链上已成交，持仓账目待 _syncHoldings 对账）: Insufficient cash"));

    // alert error must not escape
    let mut executed = 0;
    let mut logs = Vec::new();
    let outcome = live_record_trade(
        "buy",
        "0xtok",
        &dec("1"),
        1.0,
        &mut || None,
        &mut |_| {
            executed += 1;
            Err("first".to_string())
        },
        &mut || Err("second".to_string()),
        &mut |_, _| Err("alert down".to_string()),
        &mut |lvl, m| logs.push((lvl, m.to_string())),
    );
    assert!(outcome.is_none());
    assert_eq!(executed, 2);
    assert!(logs.iter().any(|(_, m)| m.contains("对账失败（不影响链上成交事实）: second")));
}

#[test]
fn div_002_both_traders_wss_receipt_error_falls_back_and_no_reset() {
    let pk = format!("0x{}", "11".repeat(32));
    // FourMeme
    {
        let rpc = FakeRpc::new();
        let clock = Arc::new(ManualLiveClock::new(1000.0));
        let factory = FakeWalletFactory::new("0x1111111111111111111111111111111111111111", 5);
        let logger = Arc::new(RecordingLiveLogger::new());
        let deps = TraderDeps::new(
            rpc.clone() as Arc<dyn ChainRpc>,
            clock.clone(),
            logger.clone(),
            Arc::new(RecordingLatencySink::new()),
            Arc::new(PureAddressCodec),
            factory.clone(),
        );
        let mut t = FourMemeDirectTrader::new(&json!({"network": {"rpcUrl": "http://rpc"}}), deps);
        t.set_wallet(&pk).unwrap();
        let seen = install_div002_race(&rpc, &clock, "0xw2", 31);
        t.base.tx_seen = Some(seen);
        t.base.tunables.seen_receipt_poll_ms = 1.0;
        t.base.tunables.seen_receipt_poll_max_ms = 1000.0;
        let receipt_calls = Arc::new(AtomicUsize::new(0));
        let rc = receipt_calls.clone();
        let rpc_h = rpc.clone();
        rpc_h.set_receipt(Box::new(move |_| {
            rc.fetch_add(1, Ordering::SeqCst);
            Err(RpcError::new("rpc transient receipt error"))
        }));
        let r = t.base.await_receipt("0xw2", "买入").unwrap();
        assert_eq!(r.hash, "0xw2");
        assert_eq!(r.block_number, 31);
        // WSS arm errored once (warn) and fastPoll kept racing (t=0 probe).
        assert_eq!(receipt_calls.load(Ordering::SeqCst), 2);
        assert_eq!(rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 0);
        assert_eq!(
            logger
                .messages()
                .iter()
                .filter(|m| *m == "⚡ WSS 快速回执轮询异常，回落 waitForTransaction: rpc transient receipt error")
                .count(),
            1
        );
        assert!(!logger.messages().iter().any(|m| m.contains("nonce 冲突拒收")));
    }
    // Flap
    {
        let rpc = FakeRpc::new();
        let clock = Arc::new(ManualLiveClock::new(1000.0));
        let factory = FakeWalletFactory::new("0x1111111111111111111111111111111111111111", 5);
        let logger = Arc::new(RecordingLiveLogger::new());
        let deps = TraderDeps::new(
            rpc.clone() as Arc<dyn ChainRpc>,
            clock.clone(),
            logger.clone(),
            Arc::new(RecordingLatencySink::new()),
            Arc::new(PureAddressCodec),
            factory.clone(),
        );
        let mut t = FlapPortalTrader::new(&json!({"network": {"rpcUrl": "http://rpc"}}), deps).unwrap();
        t.set_wallet(&pk).unwrap();
        let seen = install_div002_race(&rpc, &clock, "0xw3", 32);
        t.base.tx_seen = Some(seen);
        t.base.tunables.seen_receipt_poll_ms = 1.0;
        t.base.tunables.seen_receipt_poll_max_ms = 1000.0;
        let receipt_calls = Arc::new(AtomicUsize::new(0));
        let rc = receipt_calls.clone();
        let rpc_h = rpc.clone();
        rpc_h.set_receipt(Box::new(move |_| {
            rc.fetch_add(1, Ordering::SeqCst);
            Err(RpcError::new("rpc transient receipt error"))
        }));
        let r = t.base.await_receipt("0xw3", "买入").unwrap();
        assert_eq!(r.hash, "0xw3");
        assert_eq!(r.block_number, 32);
        assert_eq!(receipt_calls.load(Ordering::SeqCst), 2);
        assert_eq!(rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 0);
        assert_eq!(
            logger
                .messages()
                .iter()
                .filter(|m| *m == "⚡ WSS 快速回执轮询异常，回落 waitForTransaction: rpc transient receipt error")
                .count(),
            1
        );
        assert!(!logger.messages().iter().any(|m| m.contains("nonce 冲突拒收")));
    }
}
