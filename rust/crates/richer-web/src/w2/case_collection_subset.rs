//! Temporary W2 read-only subset of the W4 `CaseCollectionService` owner.
//!
//! W2 backtest creation (`POST /api/experiments` case channel) must validate a
//! case collection and its member sync states before an experiment row exists.
//! Full collection management (routes, copy chain, leases, sweep) is owned by
//! W4 (`CaseCollectionService.js`). This module mirrors only the two methods
//! W2 needs (`_ensureSweep` + `getDetail`) with the same SQL shapes/order/error
//! text so W2 fixtures stay valid; **W4 must replace this module** with the
//! shared `CaseCollectionService` implementation and reuse the same sweep state
//! (`WebAppState::case_collections_swept` / `case_collections_boot_at`) instead
//! of adding a second sweep lifecycle.

use std::sync::atomic::Ordering;

use serde_json::Value;

use crate::app::WebAppState;
use crate::js;
use crate::repo::{self, Query};

/// `CaseCollectionService._ensureSweep()` one-shot restart sweep.
pub fn ensure_sweep(state: &WebAppState) {
    let swept = state.case_collections_swept.swap(true, Ordering::SeqCst);
    if !swept {
        let sweep_q = Query::update(
            "case_collection_tokens",
            super::obj_req(vec![
                ("sync_state", Value::String("failed".to_string())),
                (
                    "sync_error",
                    Value::String("web-server 重启中断（可重试）".to_string()),
                ),
            ]),
        )
        .eq_str("sync_state", "syncing")
        .lt(
            "sync_started_at",
            Value::String(state.case_collections_boot_at.clone()),
        );
        if repo::exec(state.db.as_ref(), sweep_q).is_err() {
            state
                .case_collections_swept
                .store(false, Ordering::SeqCst);
        }
    }
}

/// `CaseCollectionService.getDetail(id)` subset (collection + ordered tokens).
pub fn get_detail(state: &WebAppState, id: &Value) -> Result<Value, String> {
    ensure_sweep(state);
    let id_str = js::to_string_js(id);
    let col_q = Query::select(
        "case_collections",
        "id, name, description, created_at, updated_at",
    )
    .eq("id", id.clone())
    .single();
    let mut col = match repo::exec(state.db.as_ref(), col_q) {
        Ok(mut r) => match r.rows.pop() {
            Some(row) if js::truthy(&row) => row,
            _ => return Err(format!("集合不存在: {id_str}")),
        },
        Err(_) => return Err(format!("集合不存在: {id_str}")),
    };
    let tok_q = Query::select(
        "case_collection_tokens",
        "id, token_address, platform, note, token_meta, sync_state, sync_error, sync_started_at, tick_count, event_count, tick_watermark_id, event_watermark_id, last_synced_at, added_at",
    )
    .eq("collection_id", id.clone())
    .order("added_at", true)
    .limit(10000);
    let tokens = match repo::rows(state.db.as_ref(), tok_q) {
        Ok(rows) => rows,
        Err(err) => return Err(format!("读取集合成员失败: {}", err.message)),
    };
    if let Some(map) = col.as_object_mut() {
        map.insert("tokens".to_string(), Value::Array(tokens));
    }
    Ok(col)
}
