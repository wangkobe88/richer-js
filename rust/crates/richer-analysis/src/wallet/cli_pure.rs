//! Pure functions extracted from `scripts/build-wallet-profiles.cjs`
//! (`bucketOf`, `walletKey`, `makeVisitor`, `normalizeTokenProfileRow`).
//!
//! Spec: `wallet-profile-scoring.md` §7.2 / §12.2 W6. Zero DB / zero network /
//! no implicit clock (visitor receives `sinceMs` from caller).

use richer_core::jsnum;
use richer_strategy::JsVal;

use crate::jstime::{date_ms_of, date_parse_ms};
use crate::jsutil::*;

/// Spill bucket count (`BUCKETS = 64`).
pub const BUCKETS: usize = 64;
/// Global scan row guard (`MAX_TOTAL_TICKS = 20000000`, counted before filters).
pub const MAX_TOTAL_TICKS: f64 = 20_000_000.0;
/// Progress log cadence (`PROGRESS_EVERY = 1000000`).
pub const PROGRESS_EVERY: u64 = 1_000_000;

/// `bucketOf(addr)`: JS 32-bit rolling hash `(h*31 + charCodeAt(i)) | 0`,
/// `Math.abs(h) % 64` (UTF-16 code units; `abs(INT32_MIN) = 2147483648`).
pub fn bucket_of(addr: &str) -> usize {
    let mut h: i32 = 0;
    for unit in addr.encode_utf16() {
        h = h.wrapping_mul(31).wrapping_add(unit as i32);
    }
    ((h as i64).abs() % BUCKETS as i64) as usize
}

/// `walletKey(t) = t.sender_address || t.trader_address`.
pub fn wallet_key(t: &JsVal) -> JsVal {
    let sender = prop(t, "sender_address");
    if sender.js_truthy() {
        sender
    } else {
        prop(t, "trader_address")
    }
}

/// `normalizeTokenProfileRow(r)` — snake_case DB row → builder camelCase shape.
pub fn normalize_token_profile_row(r: &JsVal) -> Result<JsVal, String> {
    match r {
        JsVal::Null => {
            return Err("Cannot read properties of null (reading 'profile')".to_string());
        }
        JsVal::Undefined => {
            return Err("Cannot read properties of undefined (reading 'profile')".to_string());
        }
        _ => {}
    }
    let profile_raw = prop(r, "profile");
    let p = if profile_raw.js_truthy() && is_object_like(&profile_raw) {
        profile_raw
    } else {
        JsVal::object()
    };
    let category = {
        let top = prop(r, "category");
        if top.js_truthy() {
            top
        } else {
            let inner = prop(&p, "category");
            if inner.js_truthy() {
                inner
            } else {
                JsVal::Null
            }
        }
    };
    let flash_raw = prop(&p, "flash_crash_period");
    let flash_crash_period = if flash_raw.js_truthy() {
        flash_raw
    } else {
        JsVal::Null
    };
    let vcb_raw = prop(&p, "violent_crash_blocks");
    let violent_crash_blocks = if vcb_raw.js_truthy() {
        vcb_raw
    } else {
        JsVal::array(vec![])
    };
    let ft_raw = prop(&p, "first_tick_time");
    let first_tick_time = if ft_raw.is_nullish() {
        JsVal::Null
    } else if let JsVal::String(s) = &ft_raw {
        JsVal::Number(date_parse_ms(s))
    } else {
        ft_raw
    };
    Ok(JsVal::object_pairs([
        ("category", category),
        ("flashCrashPeriod", flash_crash_period),
        ("violentCrashBlocks", violent_crash_blocks),
        ("firstTickTime", first_tick_time),
    ]))
}

/// `makeVisitor(sinceMs, onTick, label)` state.
pub struct Visitor {
    pub since_ms: Option<f64>,
    pub label: String,
    pub seen: u64,
}

impl Visitor {
    pub fn new(since_ms: Option<f64>, label: &str) -> Self {
        Self {
            since_ms,
            label: label.to_string(),
            seen: 0,
        }
    }

    /// One `visit(t)` call. Returns Err on the `MAX_TOTAL_TICKS` guard
    /// (fail-loud; `logs` receives progress lines at `PROGRESS_EVERY`).
    pub fn visit(
        &mut self,
        t: &JsVal,
        on_tick: &mut dyn FnMut(&JsVal, f64, &JsVal),
        logs: &mut Vec<String>,
    ) -> Result<(), String> {
        self.seen += 1;
        if self.seen as f64 > MAX_TOTAL_TICKS {
            return Err(format!(
                "护栏触发：{} 遍历读到 {} 行 > MAX_TOTAL_TICKS=20000000 —— 全表体量超预期，中止（优化方案见脚本头注 R2）",
                self.label, self.seen
            ));
        }
        if self.seen % PROGRESS_EVERY == 0 {
            logs.push(format!(
                "  [{}] 已读 {} 万行…",
                self.label,
                jsnum::number_to_string(self.seen as f64 / 10000.0)
            ));
        }
        let w = wallet_key(t);
        if !w.js_truthy() || !prop(t, "token_address").js_truthy() || prop(t, "price_outlier").js_truthy() {
            return Ok(());
        }
        let bt_ms = date_ms_of(&prop(t, "block_time"));
        if let Some(since) = self.since_ms {
            if bt_ms < since {
                return Ok(());
            }
        }
        on_tick(t, bt_ms, &w);
        Ok(())
    }
}
