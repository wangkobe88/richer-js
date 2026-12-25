//! Abstract engine shared modules (frozen paths per abstract-engine-mechanisms.md §15.1).
//!
//! M2/M5 shared:
//! - `strategy_pack` — Gate 0 fail-fast (E1/E5–E8, E2b U1/U2/U3, E3/E4), pack resolution, leg assembly
//! - `gate_orchestrator` — unified v2 gate-layer orchestration (service call order / usage pruning / metadata payload)
//! - `premise` — buy-premise confirmation glue
//! - `hard_exit` — hard exits, stop-loss legs, strategy constructors, exit-kind classifier
//! - `sell_gate_wrapper` — sell-gate wrapper over `richer-analysis::engine_contract`
//! - `status` — signal status/metadata/notification/experiment-status payload semantics
//!
//! M5 modules landed: `lifecycle`, `signals`, `buy_path`, `fp_retry`, `sell_path`,
//! `scans`, `intervals`, `virtual`, `recover` (virtual + live `_loadHoldingsLive`),
//! `external` (watcher wiring / DIV-M4-001 factory + degraded / DIV-M4-002),
//! `manual` (manual_trade_requests 2s consumer), `live` (wallet/trader init,
//! per-platform routing, PCS V2 graduated routing, `_executeBuyLive` /
//! `_executeSellLive` / `_closeDustPosition` / `_liveRecordTrade` DIV-M5-LIVE-003 /
//! circuit breakers / `_syncHoldings` / `_reconcileLiveCash`).
//! Production adapters (safe curl PostgREST/RPC/Telegram, trader factory, gate
//! services, OS seams) live in `live::adapters::prod`; collector WSS and
//! secp256k1 signing remain explicit fail-loud gaps.

pub mod buy_path;
pub mod collector_bridge;
pub mod external;
pub mod fp_retry;
pub mod gate_orchestrator;
pub mod hard_exit;
pub mod intervals;
pub mod lifecycle;
pub mod manual;
pub mod live;
pub mod premise;
pub mod recover;
pub mod scans;
pub mod sell_gate_wrapper;
pub mod sell_path;
pub mod signals;
pub mod status;
pub mod strategy_pack;
pub mod r#virtual;
