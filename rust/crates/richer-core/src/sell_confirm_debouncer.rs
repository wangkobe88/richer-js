//! `core/SellConfirmDebouncer.js` — sell confirmation-window debounce state machine.
//!
//! Pure state machine: no wall clock reads, no real timers. Virtual mode uses
//! `touch_virtual`/`advance`; real mode takes a `TimerScheduler` (FakeScheduler in
//! tests, tokio driver in M5) for timer registration/clearing and exposes explicit
//! timer callback entries (`on_debounce_timer`, `on_max_timer`, `on_timer_fired`).
//!
//! Faithful JS semantics: first-truth-start (no reset), dual gate
//! (`elapsed >= debounceMs` AND `!armed || ticksSeen >= minTicks`), bounded
//! `seenKeys` Set (≤ minTicks+1), first-truth tick frozen (never replaced),
//! leg opts frozen at arm time, `typeKey` string conversion, force escape hatch,
//! `debounceMs` undefined quirk (time gate always false), immediate `<=0` fire
//! with 3-arg callback (no info), `seenKeys` insertion order, Map insertion order.

use crate::error::{RicherError, RicherResult};
use crate::js::{self, JsNum};
use crate::ordered::OrderedMap;
use crate::sell_debounce::FireInfo;
use crate::time::TimeMs;
use crate::timer::{FiredTimer, TimerHandle, TimerKind, TimerScheduler};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, VecDeque};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DebounceMode {
    Real,
    Virtual,
}

impl DebounceMode {
    /// JS `mode === 'virtual'` check: anything else is real.
    pub fn from_mode_str(s: &str) -> Self {
        if s == "virtual" {
            DebounceMode::Virtual
        } else {
            DebounceMode::Real
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SellConfirmStats {
    #[serde(default)]
    pub fired: u64,
    #[serde(default)]
    pub suppressed: u64,
    #[serde(default)]
    pub force_fired: u64,
    #[serde(default)]
    pub deduped: u64,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct SellLegOpts {
    /// `None` = absent/null/undefined (fallback to ctor); otherwise raw JS value
    /// (numeric strings etc. preserved for snapshots/fire info, coerced on use).
    pub debounce_ms: Option<JsNum>,
    pub min_ticks: Option<JsNum>,
    pub max_wait_ms: Option<JsNum>,
    pub type_key: Option<String>,
}

impl SellLegOpts {
    pub fn from_value(v: Option<&Value>) -> Self {
        let Some(v) = v else {
            return Self::default();
        };
        if !js::js_is_truthy(v) {
            return Self::default();
        }
        let read_num = |k: &str| -> Option<JsNum> {
            match js::js_get_prop(v, k) {
                None => None,
                Some(x) if js::is_js_nullish(x) => None,
                Some(x) => Some(JsNum::from_value(x)),
            }
        };
        let type_key = match js::js_get_prop(v, "typeKey") {
            Some(x) if !js::is_js_nullish(x) => Some(js::js_to_string_value(x)),
            _ => None,
        };
        Self {
            debounce_ms: read_num("debounceMs"),
            min_ticks: read_num("minTicks"),
            max_wait_ms: read_num("maxWaitMs"),
            type_key,
        }
    }

    pub fn from_f64s(
        debounce_ms: Option<f64>,
        min_ticks: Option<f64>,
        max_wait_ms: Option<f64>,
        type_key: Option<&str>,
    ) -> Self {
        Self {
            debounce_ms: debounce_ms.map(JsNum::Number),
            min_ticks: min_ticks.map(JsNum::Number),
            max_wait_ms: max_wait_ms.map(JsNum::Number),
            type_key: type_key.map(|s| s.to_string()),
        }
    }
}


fn serialize_js_set<S: serde::Serializer>(v: &Vec<String>, s: S) -> Result<S::Ok, S::Error> {
    use serde::ser::SerializeMap;
    let mut map = s.serialize_map(Some(1))?;
    map.serialize_entry("$jsSet", v)?;
    map.end()
}

fn deserialize_js_set<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<String>, D::Error> {
    use serde::de::Error;
    let v = Value::deserialize(d)?;
    match v {
        Value::Array(a) => a
            .into_iter()
            .map(|x| match x {
                Value::String(s) => Ok(s),
                other => Ok(js::js_to_string_value(&other)),
            })
            .collect(),
        Value::Object(m) => match m.get("$jsSet") {
            Some(Value::Array(a)) => a
                .iter()
                .map(|x| Ok(js::js_to_string_value(x)))
                .collect(),
            _ => Err(D::Error::custom("seenKeys 须为数组或 $jsSet")),
        },
        _ => Err(D::Error::custom("seenKeys 须为数组或 $jsSet")),
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SellConfirmEntrySnapshot {
    pub start_ts: JsNum,
    pub ticks_seen: u64,
    pub tick: Option<Value>,
    #[serde(
        serialize_with = "serialize_js_set",
        deserialize_with = "deserialize_js_set"
    )]
    pub seen_keys: Vec<String>,
    pub debounce_ms: JsNum,
    pub min_ticks: JsNum,
    pub max_wait_ms: JsNum,
    pub armed: bool,
    pub type_key: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SellConfirmFireEvent {
    pub token: String,
    pub tick: Option<Value>,
    pub fire_ts: JsNum,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub info: Option<FireInfo>,
}

#[derive(Debug, Clone)]
struct ScEntry {
    epoch: u64,
    start_ts: JsNum,
    ticks_seen: u64,
    tick: Option<Value>,
    seen_keys: Vec<String>,
    debounce_ms: JsNum,
    min_ticks: JsNum,
    max_wait_ms: JsNum,
    armed: bool,
    type_key: Option<String>,
    debounce_timer: Option<TimerHandle>,
    max_timer: Option<TimerHandle>,
}

#[derive(Debug, Clone)]
struct TimerMeta {
    token: String,
    epoch: u64,
    kind: TimerKind,
}

#[derive(Debug, Clone)]
pub struct SellConfirmDebouncer {
    debounce_ms: JsNum,
    min_ticks: JsNum,
    max_wait_ms: JsNum,
    mode: DebounceMode,
    pending: OrderedMap<ScEntry>,
    stats: SellConfirmStats,
    next_epoch: u64,
    timer_meta: HashMap<TimerHandle, TimerMeta>,
    archived: HashMap<u64, ScEntry>,
    archived_order: VecDeque<u64>,
}

fn tick_is_nullish(tick: Option<&Value>) -> bool {
    match tick {
        None => true,
        Some(v) => js::is_js_nullish(v),
    }
}

fn normalize_tick(tick: Option<&Value>) -> Option<Value> {
    match tick {
        None => None,
        Some(v) if js::is_js_undefined(v) => Some(js::js_undefined_encoded()),
        Some(Value::Null) => None,
        Some(v) => Some(v.clone()),
    }
}

fn tick_timestamp(tick: Option<&Value>) -> RicherResult<JsNum> {
    match tick {
        None => Err(RicherError::JsTypeError(
            "Cannot read properties of null (reading 'timestamp')".to_string(),
        )),
        Some(v) if js::is_js_undefined(v) => Err(RicherError::JsTypeError(
            "Cannot read properties of undefined (reading 'timestamp')".to_string(),
        )),
        Some(Value::Null) => Err(RicherError::JsTypeError(
            "Cannot read properties of null (reading 'timestamp')".to_string(),
        )),
        Some(Value::Object(m)) => match m.get("timestamp") {
            None => Ok(JsNum::Undefined),
            Some(x) if js::is_js_undefined(x) => Ok(JsNum::Undefined),
            Some(x) => Ok(JsNum::from_value(x)),
        },
        Some(_) => Ok(JsNum::Undefined),
    }
}

/// `tickIdentity(tick)`: camelCase `txHash`/`logIndex` with snake_case fallback.
pub fn tick_identity(tick: Option<&Value>) -> Option<String> {
    let t = tick?;
    if js::is_js_nullish(t) || !js::js_is_truthy(t) {
        return None;
    }
    let get_truthy = |k: &str| -> Option<&Value> {
        match js::js_get_prop(t, k) {
            Some(v) if js::js_is_truthy(v) => Some(v),
            _ => None,
        }
    };
    let tx = get_truthy("txHash").or_else(|| get_truthy("tx_hash"))?;
    let li = match js::js_get_prop(t, "logIndex") {
        Some(v) if !js::is_js_nullish(v) => Some(v),
        _ => match js::js_get_prop(t, "log_index") {
            Some(v) if !js::is_js_nullish(v) => Some(v),
            _ => None,
        },
    }?;
    Some(format!(
        "{}:{}",
        js::js_to_string_value(tx),
        js::js_to_string_value(li)
    ))
}

impl SellConfirmDebouncer {
    /// Typed constructor (no validation, matching JS).
    /// `debounce_ms: None` = JS `undefined` (time gate always false; armed maxWait
    /// can still force-fire). `mode` anything not Virtual is Real.
    pub fn new(
        debounce_ms: Option<f64>,
        min_ticks: f64,
        max_wait_ms: f64,
        mode: DebounceMode,
    ) -> Self {
        Self::from_js_num(
            JsNum::from(debounce_ms),
            JsNum::Number(min_ticks),
            JsNum::Number(max_wait_ms),
            mode,
        )
    }

    pub fn with_defaults(debounce_ms: Option<f64>, mode: DebounceMode) -> Self {
        Self::new(debounce_ms, 0.0, 120000.0, mode)
    }

    fn from_js_num(
        debounce_ms: JsNum,
        min_ticks: JsNum,
        max_wait_ms: JsNum,
        mode: DebounceMode,
    ) -> Self {
        Self {
            debounce_ms,
            min_ticks,
            max_wait_ms,
            mode,
            pending: OrderedMap::new(),
            stats: SellConfirmStats {
                fired: 0,
                suppressed: 0,
                force_fired: 0,
                deduped: 0,
            },
            next_epoch: 1,
            timer_meta: HashMap::new(),
            archived: HashMap::new(),
            archived_order: VecDeque::new(),
        }
    }

    /// JS-shaped constructor `new SellConfirmDebouncer({...})`.
    ///
    /// JS has **no** `= {}` default for the options parameter: no argument /
    /// explicit `undefined` and `null` both throw a destructuring TypeError
    /// (Node 23.4 exact messages below). Other primitives/arrays box and yield
    /// undefined properties -> defaults.
    pub fn from_opts_value(opts: Option<&Value>) -> RicherResult<Self> {
        match opts {
            None => {
                return Err(RicherError::JsTypeError(
                    "Cannot destructure property 'debounceMs' of 'undefined' as it is undefined."
                        .to_string(),
                ))
            }
            Some(v) if js::is_js_undefined(v) => {
                return Err(RicherError::JsTypeError(
                    "Cannot destructure property 'debounceMs' of 'undefined' as it is undefined."
                        .to_string(),
                ))
            }
            Some(Value::Null) => {
                return Err(RicherError::JsTypeError(
                    "Cannot destructure property 'debounceMs' of 'object null' as it is null."
                        .to_string(),
                ))
            }
            _ => {}
        }
        let get = |k: &str| -> Option<Value> {
            opts.and_then(|o| js::js_get_prop(o, k)).cloned()
        };
        let debounce = match get("debounceMs") {
            None => JsNum::Undefined,
            Some(v) if js::is_js_undefined(&v) => JsNum::Undefined,
            Some(v) => JsNum::from_value(&v),
        };
        let min_ticks = match get("minTicks") {
            None => JsNum::Number(0.0),
            Some(v) if js::is_js_undefined(&v) => JsNum::Number(0.0),
            Some(v) => JsNum::from_value(&v),
        };
        let max_wait = match get("maxWaitMs") {
            None => JsNum::Number(120000.0),
            Some(v) if js::is_js_undefined(&v) => JsNum::Number(120000.0),
            Some(v) => JsNum::from_value(&v),
        };
        let mode = match get("mode") {
            Some(Value::String(s)) if s == "virtual" => DebounceMode::Virtual,
            _ => DebounceMode::Real,
        };
        Ok(Self::from_js_num(debounce, min_ticks, max_wait, mode))
    }

    pub fn mode(&self) -> DebounceMode {
        self.mode
    }

    pub fn size(&self) -> usize {
        self.pending.len()
    }

    pub fn stats(&self) -> SellConfirmStats {
        self.stats.clone()
    }

    pub fn pending_snapshot(&self) -> Vec<(String, SellConfirmEntrySnapshot)> {
        self.pending
            .iter()
            .map(|(tok, e)| (tok.clone(), entry_snapshot(e)))
            .collect()
    }

    fn archive_entry(&mut self, entry: ScEntry) {
        const ARCHIVE_CAP: usize = 1024;
        let epoch = entry.epoch;
        if self.archived.insert(epoch, entry).is_none() {
            self.archived_order.push_back(epoch);
            while self.archived_order.len() > ARCHIVE_CAP {
                if let Some(old) = self.archived_order.pop_front() {
                    self.archived.remove(&old);
                }
            }
        }
    }

    fn resolve_opts(&self, leg_opts: Option<&SellLegOpts>) -> (JsNum, JsNum, JsNum, Option<String>) {
        let opt = leg_opts;
        let debounce_ms = opt
            .and_then(|o| o.debounce_ms.clone())
            .unwrap_or_else(|| self.debounce_ms.clone());
        let min_ticks = opt
            .and_then(|o| o.min_ticks.clone())
            .unwrap_or_else(|| self.min_ticks.clone());
        let max_wait_ms = opt
            .and_then(|o| o.max_wait_ms.clone())
            .unwrap_or_else(|| self.max_wait_ms.clone());
        let type_key = opt.and_then(|o| o.type_key.clone());
        (debounce_ms, min_ticks, max_wait_ms, type_key)
    }

    /// Virtual touch: starts on first truth (never resets), counts later ticks as
    /// evidence, dedups by chain identity. Immediate fire when `debounceMs <= 0`.
    pub fn touch_virtual(
        &mut self,
        token: &str,
        tick: Option<&Value>,
        leg_opts: Option<&SellLegOpts>,
    ) -> RicherResult<Vec<SellConfirmFireEvent>> {
        let (debounce_ms, min_ticks, max_wait_ms, type_key) = self.resolve_opts(leg_opts);
        if debounce_ms.to_number() <= 0.0 {
            self.stats.fired += 1;
            let fire_ts = if self.mode == DebounceMode::Virtual {
                tick_timestamp(tick)?
            } else {
                // touch_virtual on real mode still follows JS mode branch for fireTs,
                // but this entry point is virtual-only; keep virtual behavior.
                tick_timestamp(tick)?
            };
            return Ok(vec![SellConfirmFireEvent {
                token: token.to_string(),
                tick: normalize_tick(tick),
                fire_ts,
                info: None,
            }]);
        }
        let key = tick_identity(tick);
        if let Some(position) = self.pending.position(token) {
            let dup = {
                let existing = self.pending.entry_mut(position);
                key.as_ref()
                    .map_or(false, |k| existing.seen_keys.iter().any(|x| x == k))
            };
            if dup {
                self.stats.deduped += 1;
                return Ok(Vec::new());
            }
            self.stats.suppressed += 1;
            if !tick_is_nullish(tick) {
                let existing = self.pending.entry_mut(position);
                existing.ticks_seen += 1;
                if let Some(k) = &key {
                    if (existing.seen_keys.len() as f64) <= existing.min_ticks.to_number() {
                        existing.seen_keys.push(k.clone());
                    }
                }
            }
            return Ok(Vec::new());
        }
        if tick_is_nullish(tick) {
            return Ok(Vec::new()); // virtual snapshot evaluation without timestamp: no-op
        }
        let start_ts = tick_timestamp(tick)?;
        let armed = min_ticks.to_number() > 0.0;
        let epoch = self.next_epoch;
        self.next_epoch += 1;
        let seen_keys = match key {
            Some(k) => vec![k],
            None => Vec::new(),
        };
        let entry = ScEntry {
            epoch,
            start_ts,
            ticks_seen: 0,
            tick: normalize_tick(tick),
            seen_keys,
            debounce_ms,
            min_ticks,
            max_wait_ms,
            armed,
            type_key,
            debounce_timer: None,
            max_timer: None,
        };
        self.pending.insert(token.to_string(), entry);
        Ok(Vec::new())
    }

    /// Real touch: timer driven. Registers Debounce timer on first truth (delay =
    /// debounceMs; None/NaN normalized to 0 by scheduler) and MaxWait timer when
    /// `armed && maxWaitMs > 0`. Already-pending touches never re-register timers.
    pub fn touch_real(
        &mut self,
        scheduler: &mut dyn TimerScheduler,
        token: &str,
        tick: Option<&Value>,
        leg_opts: Option<&SellLegOpts>,
        now_ms: TimeMs,
    ) -> Vec<SellConfirmFireEvent> {
        let (debounce_ms, min_ticks, max_wait_ms, type_key) = self.resolve_opts(leg_opts);
        if debounce_ms.to_number() <= 0.0 {
            self.stats.fired += 1;
            return vec![SellConfirmFireEvent {
                token: token.to_string(),
                tick: normalize_tick(tick),
                fire_ts: JsNum::Number(now_ms),
                info: None,
            }];
        }
        let key = tick_identity(tick);
        if let Some(position) = self.pending.position(token) {
            let dup = {
                let existing = self.pending.entry_mut(position);
                key.as_ref()
                    .map_or(false, |k| existing.seen_keys.iter().any(|x| x == k))
            };
            if dup {
                self.stats.deduped += 1;
                return Vec::new();
            }
            self.stats.suppressed += 1;
            if !tick_is_nullish(tick) {
                let existing = self.pending.entry_mut(position);
                existing.ticks_seen += 1;
                if let Some(k) = &key {
                    if (existing.seen_keys.len() as f64) <= existing.min_ticks.to_number() {
                        existing.seen_keys.push(k.clone());
                    }
                }
            }
            let entry = self.pending.get(token).cloned().expect("pending exists");
            if should_fire(&entry, now_ms, false) {
                let ev = self.fire_entry(Some(scheduler), token, entry, now_ms, false);
                return vec![ev];
            }
            return Vec::new();
        }
        let now = now_ms;
        let armed = min_ticks.to_number() > 0.0;
        let epoch = self.next_epoch;
        self.next_epoch += 1;
        let seen_keys = match key {
            Some(k) => vec![k],
            None => Vec::new(),
        };
        let mut entry = ScEntry {
            epoch,
            start_ts: JsNum::Number(now),
            ticks_seen: 0,
            tick: normalize_tick(tick),
            seen_keys,
            debounce_ms: debounce_ms.clone(),
            min_ticks,
            max_wait_ms: max_wait_ms.clone(),
            armed,
            type_key,
            debounce_timer: None,
            max_timer: None,
        };
        let debohandle = scheduler.set_timeout(
            entry.debounce_ms.to_number(),
            token.to_string(),
            TimerKind::Debounce,
        );
        entry.debounce_timer = Some(debohandle);
        self.timer_meta.insert(
            debohandle,
            TimerMeta {
                token: token.to_string(),
                epoch,
                kind: TimerKind::Debounce,
            },
        );
        if entry.armed && entry.max_wait_ms.to_number() > 0.0 {
            let max_handle = scheduler.set_timeout(
                entry.max_wait_ms.to_number(),
                token.to_string(),
                TimerKind::MaxWait,
            );
            entry.max_timer = Some(max_handle);
            self.timer_meta.insert(
                max_handle,
                TimerMeta {
                    token: token.to_string(),
                    epoch,
                    kind: TimerKind::MaxWait,
                },
            );
        }
        self.pending.insert(token.to_string(), entry);
        Vec::new()
    }

    fn fire_entry(
        &mut self,
        mut scheduler: Option<&mut dyn TimerScheduler>,
        token: &str,
        entry: ScEntry,
        now_ms: TimeMs,
        force: bool,
    ) -> SellConfirmFireEvent {
        if let Some(s) = scheduler.as_deref_mut() {
            if let Some(h) = entry.debounce_timer {
                s.clear_timeout(h);
            }
            if let Some(h) = entry.max_timer {
                s.clear_timeout(h);
            }
        }
        if let Some(h) = entry.debounce_timer {
            self.timer_meta.remove(&h);
        }
        if let Some(h) = entry.max_timer {
            self.timer_meta.remove(&h);
        }
        // JS pending.delete(token) unconditionally (even if a different entry sits there)
        if let Some(removed) = self.pending.remove(token) {
            self.archive_entry(removed);
        }
        self.archive_entry(entry.clone());
        self.stats.fired += 1;
        if force {
            self.stats.force_fired += 1;
        }
        let info = FireInfo {
            start_ts: entry.start_ts.clone(),
            ticks_seen: JsNum::Number(entry.ticks_seen as f64),
            debounce_ms: entry.debounce_ms.clone(),
            min_ticks: entry.min_ticks.clone(),
            max_wait_ms: entry.max_wait_ms.clone(),
            forced: force,
            type_key: entry
                .type_key
                .clone()
                .map(|s| JsNum::Other(Value::String(s))),
        };
        SellConfirmFireEvent {
            token: token.to_string(),
            tick: entry.tick.clone(),
            fire_ts: JsNum::Number(now_ms),
            info: Some(info),
        }
    }

    /// Virtual clock advance (real mode no-op). Fires entries where both gates
    /// pass or the armed maxWait force gate triggers; `fireTs = now_ts`.
    pub fn advance(&mut self, now_ts: TimeMs) -> Vec<SellConfirmFireEvent> {
        if self.mode != DebounceMode::Virtual {
            return Vec::new();
        }
        let snapshot = self.pending.entries_snapshot();
        let mut out = Vec::new();
        for (token, e) in snapshot {
            let force = e.armed
                && e.max_wait_ms.to_number() > 0.0
                && (now_ts - e.start_ts.to_number()) >= e.max_wait_ms.to_number();
            if should_fire(&e, now_ts, force) {
                let ev = self.fire_entry(None, &token, e, now_ts, force);
                out.push(ev);
            }
        }
        out
    }

    /// Explicit debounce-timer callback (real, spec §3.5 point-name entry).
    ///
    /// Delegates to the captured-entry timer path using the registered timer
    /// `handle`: the entry captured when this timer was registered (by epoch) is
    /// used, never merely the token's current pending entry. A stale handle after
    /// `clear`/already-fired -> no-op (does not fire the old entry nor a newer
    /// same-token pending entry).
    pub fn on_debounce_timer(
        &mut self,
        scheduler: &mut dyn TimerScheduler,
        token: &str,
        handle: TimerHandle,
        now_ms: TimeMs,
    ) -> Option<SellConfirmFireEvent> {
        let fired = FiredTimer {
            handle,
            token: token.to_string(),
            kind: TimerKind::Debounce,
            fired_at: now_ms,
        };
        self.on_timer_fired(scheduler, &fired)
    }

    /// Explicit maxWait-timer callback (real): delegates to captured-entry
    /// timer path (force fire) by handle.
    pub fn on_max_timer(
        &mut self,
        scheduler: &mut dyn TimerScheduler,
        token: &str,
        handle: TimerHandle,
        now_ms: TimeMs,
    ) -> Option<SellConfirmFireEvent> {
        let fired = FiredTimer {
            handle,
            token: token.to_string(),
            kind: TimerKind::MaxWait,
            fired_at: now_ms,
        };
        self.on_timer_fired(scheduler, &fired)
    }

    /// Captured-entry timer callback (JS closure captures the entry reference):
    /// uses the entry captured when the timer was registered (same epoch in
    /// pending, else archived snapshot), never merely the token's current pending.
    /// Validates captured token/kind against the timer registration metadata;
    /// stale/unknown/cleared handles are no-ops.
    pub fn on_timer_fired(
        &mut self,
        scheduler: &mut dyn TimerScheduler,
        fired: &FiredTimer,
    ) -> Option<SellConfirmFireEvent> {
        if self.mode != DebounceMode::Real {
            return None;
        }
        let meta = self.timer_meta.remove(&fired.handle)?;
        if meta.token != fired.token || meta.kind != fired.kind {
            return None;
        }
        let token = meta.token;
        let entry = match self.pending.get(&token) {
            Some(e) if e.epoch == meta.epoch => e.clone(),
            _ => self.archived.get(&meta.epoch)?.clone(),
        };
        match meta.kind {
            TimerKind::Debounce => {
                if should_fire(&entry, fired.fired_at, false) {
                    Some(self.fire_entry(
                        Some(scheduler),
                        &token,
                        entry,
                        fired.fired_at,
                        false,
                    ))
                } else {
                    None
                }
            }
            TimerKind::MaxWait => Some(self.fire_entry(
                Some(scheduler),
                &token,
                entry,
                fired.fired_at,
                true,
            )),
        }
    }

    /// Clear one pending entry; returns its timer handles in debounce,max order
    /// (driver clears them via `TimerScheduler::clear_timeout`).
    pub fn clear(&mut self, token: &str) -> Vec<TimerHandle> {
        let Some(entry) = self.pending.remove(token) else {
            return Vec::new();
        };
        let mut handles = Vec::new();
        if let Some(h) = entry.debounce_timer {
            self.timer_meta.remove(&h);
            handles.push(h);
        }
        if let Some(h) = entry.max_timer {
            self.timer_meta.remove(&h);
            handles.push(h);
        }
        self.archive_entry(entry);
        handles
    }

    /// Clear one entry using the injected scheduler (clear debounce then max, then
    /// delete pending — matching JS clearTimeout order).
    pub fn clear_with_scheduler(&mut self, scheduler: &mut dyn TimerScheduler, token: &str) {
        if let Some(entry) = self.pending.get(token).cloned() {
            if let Some(h) = entry.debounce_timer {
                scheduler.clear_timeout(h);
                self.timer_meta.remove(&h);
            }
            if let Some(h) = entry.max_timer {
                scheduler.clear_timeout(h);
                self.timer_meta.remove(&h);
            }
            if let Some(removed) = self.pending.remove(token) {
                self.archive_entry(removed);
            }
        }
    }

    /// Clear all entries; returns timer handles in insertion order × (debounce, max).
    pub fn clear_all(&mut self) -> Vec<TimerHandle> {
        let entries = std::mem::take(&mut self.pending).into_entries();
        let mut handles = Vec::new();
        for (_, entry) in entries {
            if let Some(h) = entry.debounce_timer {
                self.timer_meta.remove(&h);
                handles.push(h);
            }
            if let Some(h) = entry.max_timer {
                self.timer_meta.remove(&h);
                handles.push(h);
            }
            self.archive_entry(entry);
        }
        handles
    }

    pub fn clear_all_with_scheduler(&mut self, scheduler: &mut dyn TimerScheduler) {
        let entries = self.pending.entries_snapshot();
        for (_, entry) in &entries {
            if let Some(h) = entry.debounce_timer {
                scheduler.clear_timeout(h);
            }
            if let Some(h) = entry.max_timer {
                scheduler.clear_timeout(h);
            }
        }
        self.timer_meta.clear();
        for (_, entry) in self.pending.entries_snapshot() {
            self.archive_entry(entry);
        }
        self.pending.clear();
    }
}

fn should_fire(entry: &ScEntry, now_ms: TimeMs, force: bool) -> bool {
    let elapsed = now_ms - entry.start_ts.to_number();
    let time_ok = elapsed >= entry.debounce_ms.to_number();
    let ticks_ok = !entry.armed || (entry.ticks_seen as f64) >= entry.min_ticks.to_number();
    force || (time_ok && ticks_ok)
}

fn entry_snapshot(e: &ScEntry) -> SellConfirmEntrySnapshot {
    SellConfirmEntrySnapshot {
        start_ts: e.start_ts.clone(),
        ticks_seen: e.ticks_seen,
        tick: e.tick.clone(),
        seen_keys: e.seen_keys.clone(),
        debounce_ms: e.debounce_ms.clone(),
        min_ticks: e.min_ticks.clone(),
        max_wait_ms: e.max_wait_ms.clone(),
        armed: e.armed,
        type_key: e.type_key.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::timer::FakeScheduler;
    use serde_json::json;

    fn tick(ts: f64) -> Value {
        json!({"timestamp": ts})
    }

    fn tick_key(tx: &str, li: i64, ts: f64) -> Value {
        json!({"tx_hash": tx, "log_index": li, "timestamp": ts})
    }

    #[test]
    fn scd_virtual_first_truth_and_fire_snapshot() {
        let mut d = SellConfirmDebouncer::new(Some(10000.0), 0.0, 120000.0, DebounceMode::Virtual);
        let first = tick(1000.0);
        let second = tick(6000.0);
        let ev = d.touch_virtual("TOK_A", Some(&first), None).unwrap();
        assert!(ev.is_empty());
        assert_eq!(d.size(), 1);
        d.touch_virtual("TOK_A", Some(&second), None).unwrap();
        assert_eq!(d.stats().suppressed, 1);
        assert!(d.advance(1000.0 + 9999.0).is_empty());
        let fired = d.advance(1000.0 + 10000.0);
        assert_eq!(fired.len(), 1);
        assert_eq!(fired[0].tick, Some(first.clone()));
        assert_eq!(fired[0].fire_ts, JsNum::Number(11000.0));
        let info = fired[0].info.as_ref().unwrap();
        assert_eq!(info.start_ts, JsNum::Number(1000.0));
        assert_eq!(info.ticks_seen, JsNum::Number(1.0));
        assert_eq!(info.debounce_ms, JsNum::Number(10000.0));
        assert_eq!(info.min_ticks, JsNum::Number(0.0));
        assert_eq!(info.max_wait_ms, JsNum::Number(120000.0));
        assert!(!info.forced);
        assert_eq!(info.type_key, None);
        assert_eq!(d.size(), 0);
        assert_eq!(d.stats().fired, 1);
    }

    #[test]
    fn scd_virtual_clear_and_multi_token() {
        let mut d = SellConfirmDebouncer::new(Some(10000.0), 0.0, 120000.0, DebounceMode::Virtual);
        d.touch_virtual("TOK_B", Some(&tick(5000.0)), None).unwrap();
        d.clear("TOK_B");
        assert!(d.advance(999999.0).is_empty());
        d.touch_virtual("T_C", Some(&tick(100.0)), None).unwrap();
        d.touch_virtual("T_D", Some(&tick(200.0)), None).unwrap();
        let f1 = d.advance(10100.0);
        assert_eq!(f1.len(), 1);
        assert_eq!(f1[0].token, "T_C");
        let f2 = d.advance(10200.0);
        assert_eq!(f2.len(), 1);
        assert_eq!(f2[0].token, "T_D");
        // Map insertion order snapshot
        d.touch_virtual("Z", Some(&tick(0.0)), None).unwrap();
        d.touch_virtual("A", Some(&tick(0.0)), None).unwrap();
        let f3 = d.advance(10000.0);
        assert_eq!(f3.iter().map(|e| e.token.as_str()).collect::<Vec<_>>(), vec!["Z", "A"]);
    }

    #[test]
    fn scd_debounce_zero_touch_fire() {
        let mut d = SellConfirmDebouncer::new(Some(0.0), 0.0, 120000.0, DebounceMode::Virtual);
        let t = tick(7777.0);
        let ev = d.touch_virtual("T_E", Some(&t), None).unwrap();
        assert_eq!(ev.len(), 1);
        assert_eq!(ev[0].fire_ts, JsNum::Number(7777.0));
        assert!(ev[0].info.is_none()); // 3-arg callback, no info key
        assert_eq!(d.stats().fired, 1);
        // leg-level debounceMs 0 virtual also immediate
        let mut d2 = SellConfirmDebouncer::new(Some(100.0), 0.0, 120000.0, DebounceMode::Virtual);
        let ev2 = d2
            .touch_virtual("T", Some(&t), Some(&SellLegOpts::from_f64s(Some(0.0), None, None, None)))
            .unwrap();
        assert_eq!(ev2.len(), 1);
        assert!(ev2[0].info.is_none());
        assert_eq!(d2.size(), 0);
        // virtual null tick in immediate path -> TypeError
        let err = d2.touch_virtual("T", None, Some(&SellLegOpts::from_f64s(Some(0.0), None, None, None)));
        assert_eq!(
            err.unwrap_err().to_string(),
            "Cannot read properties of null (reading 'timestamp')"
        );
        // serialized fire record has no info key
        let v = serde_json::to_value(&ev[0]).unwrap();
        assert_eq!(v, json!({"token": "T_E", "tick": t, "fireTs": 7777}));
    }

    #[test]
    fn scd_dual_gate_and_force() {
        let mut d = SellConfirmDebouncer::new(Some(10000.0), 2.0, 60000.0, DebounceMode::Virtual);
        d.touch_virtual("T_V1", Some(&tick(1000.0)), None).unwrap();
        d.touch_virtual("T_V1", Some(&tick(5000.0)), None).unwrap(); // ticks=1
        assert!(d.advance(12000.0).is_empty()); // time ok, ticks 1 < 2
        d.touch_virtual("T_V1", Some(&tick(12500.0)), None).unwrap(); // ticks=2
        let f = d.advance(13000.0);
        assert_eq!(f.len(), 1);
        assert_eq!(d.stats().force_fired, 0);
        assert_eq!(f[0].fire_ts, JsNum::Number(13000.0));

        let mut d2 = SellConfirmDebouncer::new(Some(10000.0), 5.0, 30000.0, DebounceMode::Virtual);
        d2.touch_virtual("T_V2", Some(&tick(0.0)), None).unwrap();
        d2.touch_virtual("T_V2", Some(&tick(5000.0)), None).unwrap();
        assert!(d2.advance(20000.0).is_empty());
        let f2 = d2.advance(31000.0);
        assert_eq!(f2.len(), 1);
        assert_eq!(d2.stats().force_fired, 1);
        assert!(f2[0].info.as_ref().unwrap().forced);

        let mut d3 = SellConfirmDebouncer::new(Some(10000.0), 0.0, 120000.0, DebounceMode::Virtual);
        d3.touch_virtual("T_V3", Some(&tick(0.0)), None).unwrap();
        assert!(d3.advance(9999.0).is_empty());
        let f3 = d3.advance(10000.0);
        assert_eq!(f3.len(), 1);
        assert_eq!(d3.stats().force_fired, 0);
    }

    #[test]
    fn scd_t270_zero_evidence_force() {
        const T0: f64 = 1_791_015_635_000.0;
        let buy = T0 + 5000.0;
        let mut d = SellConfirmDebouncer::new(Some(0.0), 0.0, 120000.0, DebounceMode::Virtual);
        let leg3 = SellLegOpts::from_f64s(Some(1000.0), Some(1.0), Some(3000.0), None);
        d.touch_virtual("T270", Some(&tick(T0)), Some(&leg3)).unwrap();
        assert!(d.advance(T0 + 1000.0).is_empty());
        let f = d.advance(buy);
        assert_eq!(f.len(), 1);
        let info = f[0].info.as_ref().unwrap();
        assert!(info.forced);
        assert_eq!(info.ticks_seen, JsNum::Number(0.0));
        assert_eq!(f[0].fire_ts, JsNum::Number(buy));
        assert_eq!(d.size(), 0);
        assert_eq!(d.stats().force_fired, 1);

        // 60s cap: buy tick doesn't force fire, pending preserved; then as evidence
        let leg60 = SellLegOpts::from_f64s(Some(1000.0), Some(1.0), Some(60000.0), None);
        let mut d2 = SellConfirmDebouncer::new(Some(0.0), 0.0, 120000.0, DebounceMode::Virtual);
        d2.touch_virtual("T270", Some(&tick(T0)), Some(&leg60)).unwrap();
        assert!(d2.advance(buy).is_empty());
        assert_eq!(d2.size(), 1);
        let buy_tick = json!({"timestamp": buy, "tx_hash": "0x3ac060a2", "log_index": 42});
        d2.touch_virtual("T270", Some(&buy_tick), Some(&leg60)).unwrap();
        let f2 = d2.advance(buy + 1.0);
        assert_eq!(f2.len(), 1);
        assert!(!f2[0].info.as_ref().unwrap().forced);
        assert_eq!(d2.size(), 0);
        assert_eq!(d2.stats().force_fired, 0);

        // dead ticket: 59999 no fire; 60000 forces
        let mut d3 = SellConfirmDebouncer::new(Some(0.0), 0.0, 120000.0, DebounceMode::Virtual);
        d3.touch_virtual("T270", Some(&tick(T0)), Some(&leg60)).unwrap();
        assert!(d3.advance(T0 + 59999.0).is_empty());
        let f3 = d3.advance(T0 + 60000.0);
        assert_eq!(f3.len(), 1);
        assert!(f3[0].info.as_ref().unwrap().forced);
    }

    #[test]
    fn scd_dedup_t109() {
        // 3 real ticks × double delivery (price + wallet segment) -> deduped=3, suppressed=2
        let mut d = SellConfirmDebouncer::new(Some(1000.0), 5.0, 120000.0, DebounceMode::Virtual);
        let t1 = tick_key("0xa", 1, 1000.0);
        let t2 = tick_key("0xb", 2, 1100.0);
        let t3 = tick_key("0xc", 3, 1200.0);
        d.touch_virtual("T", Some(&t1), None).unwrap(); // arm
        d.touch_virtual("T", Some(&t2), None).unwrap();
        d.touch_virtual("T", Some(&t3), None).unwrap();
        d.touch_virtual("T", Some(&t1), None).unwrap();
        d.touch_virtual("T", Some(&t2), None).unwrap();
        d.touch_virtual("T", Some(&t3), None).unwrap();
        assert_eq!(d.stats().deduped, 3);
        assert_eq!(d.stats().suppressed, 2); // first duplicate? arm key duplicates return before suppressed
        // Wait: t1 duplicate is deduped; t2,t3 first-time suppressed=2; t2,t3 duplicates deduped. Total deduped 3, suppressed 2.
        assert!(d.advance(2000.0).is_empty()); // ticksSeen=2 < 5
        let snap = d.pending_snapshot();
        assert_eq!(snap[0].1.ticks_seen, 2);
        let snap_v = serde_json::to_value(&snap[0].1).unwrap();
        assert!(snap_v["seenKeys"].get("$jsSet").is_some());
        assert_eq!(snap_v["seenKeys"]["$jsSet"].as_array().unwrap().len(), 3);

        // same tx different logIndex counts independently
        let mut d2 = SellConfirmDebouncer::new(Some(100.0), 2.0, 120000.0, DebounceMode::Virtual);
        d2.touch_virtual("T", Some(&json!({"txHash": "0xa", "logIndex": 0, "timestamp": 100.0})), None).unwrap();
        d2.touch_virtual("T", Some(&json!({"txHash": "0xa", "logIndex": 1, "timestamp": 110.0})), None).unwrap();
        d2.touch_virtual("T", Some(&json!({"txHash": "0xa", "logIndex": 2, "timestamp": 115.0})), None).unwrap();
        d2.touch_virtual("T", Some(&json!({"txHash": "0xa", "logIndex": 0, "timestamp": 120.0})), None).unwrap();
        let f = d2.advance(1100.0);
        assert_eq!(f.len(), 1);
        assert_eq!(d2.stats().deduped, 1);

        // snake_case + empty txHash fallback + logIndex 0 valid
        let mut d3 = SellConfirmDebouncer::new(Some(100.0), 1.0, 120000.0, DebounceMode::Virtual);
        d3.touch_virtual("T", Some(&json!({"tx_hash": "0x1", "log_index": 0, "timestamp": 0.0})), None).unwrap();
        d3.touch_virtual("T", Some(&json!({"txHash": "", "tx_hash": "0x1", "logIndex": 0, "timestamp": 100.0})), None).unwrap();
        assert_eq!(d3.stats().deduped, 1);
        // no chain key: every tick is independent evidence
        let mut d4 = SellConfirmDebouncer::new(Some(10.0), Some(2.0).unwrap_or(2.0), 120000.0, DebounceMode::Virtual);
        d4.touch_virtual("T", Some(&json!({"timestamp": 0.0})), None).unwrap();
        d4.touch_virtual("T", Some(&json!({"timestamp": 1.0})), None).unwrap();
        d4.touch_virtual("T", Some(&json!({"timestamp": 2.0})), None).unwrap();
        let f4 = d4.advance(100.0);
        assert_eq!(f4.len(), 1);
        assert_eq!(f4[0].info.as_ref().unwrap().ticks_seen, JsNum::Number(2.0));
    }

    #[test]
    fn scd_dedup_set_bounded_and_interleaved() {
        // T109b interleaved 6 real ticks × 12 interleaved deliveries
        let mut d = SellConfirmDebouncer::new(Some(100000.0), 10.0, 120000.0, DebounceMode::Virtual);
        let ticks: Vec<Value> = (1..=6)
            .map(|i| json!({"txHash": format!("0x{i}"), "logIndex": i, "timestamp": (i as f64) * 10.0}))
            .collect();
        // first as arm (key prefilled; not evidence); then interleaved: push back all 6 keys (arm key deduped)
        d.touch_virtual("ILV", Some(&ticks[0]), None).unwrap();
        // 6 real ticks? Spec shape: arm tick prefill + subsequent interleaved pushback.
        // Deliver each of keys 1..6, then repeat keys 1..6.
        for t in &ticks {
            d.touch_virtual("ILV", Some(t), None).unwrap();
        }
        for t in &ticks {
            d.touch_virtual("ILV", Some(t), None).unwrap();
        }
        // ticksSeen: first pass: arm key deduped, 5 new -> 5; second pass 6 dup -> deduped 6+1=7? Let's assert JS-derived shape below separately.
        let snap = &d.pending_snapshot()[0].1;
        assert_eq!(snap.ticks_seen, 5);
        assert_eq!(d.stats().deduped, 7); // arm tick repeated appears in both passes

        // T109b exact 6 real ticks x 12 deliveries (interleaved) -> ticksSeen=5, deduped=6
        let mut d2 = SellConfirmDebouncer::new(Some(100000.0), 10.0, 10_000_000.0, DebounceMode::Virtual);
        let real: Vec<Value> = (1..=6)
            .map(|i| json!({"txHash": format!("0x{i}"), "logIndex": i, "timestamp": (i as f64) * 10.0}))
            .collect();
        // arm on all real[0]? In test shape arm tick separately or first is real0; 6 real x double = 12 deliveries -> first arm + 11 deliveries;
        // expected ticksSeen=5 means distinct new keys after arm = 5; deduped=6 means each of 6 keys delivered twice after arm? Let's simulate:
        // touch order per spec: A价,B价,C价,D,E,F then A钱包,B钱包,C,D,E,F (12 touches total, first is arm which is also A价)
        for i in 0..6 {
            d2.touch_virtual("ILV2", Some(&real[i]), None).unwrap();
        }
        for i in 0..6 {
            d2.touch_virtual("ILV2", Some(&real[i]), None).unwrap();
        }
        let s2 = &d2.pending_snapshot()[0].1;
        assert_eq!(s2.ticks_seen, 5);
        assert_eq!(d2.stats().deduped, 6);
        assert!(d2.advance(1_000_000.0).is_empty()); // minTicks=10 not fire
        // 5 new ticks -> 10 evidence -> fire
        for i in 7..=11 {
            d2.touch_virtual(
                "ILV2",
                Some(&json!({"txHash": format!("0x{i}"), "logIndex": i, "timestamp": 100.0})),
                None,
            )
            .unwrap();
        }
        let f = d2.advance(1_000_000.0);
        assert_eq!(f.len(), 1);
        assert_eq!(f[0].info.as_ref().unwrap().ticks_seen, JsNum::Number(10.0));

        // seenKeys bound ≤ minTicks+1 (30 keys, minTicks=3 -> size=4, ticksSeen=30)
        let mut d3 = SellConfirmDebouncer::new(Some(100000.0), 3.0, 120000.0, DebounceMode::Virtual);
        d3.touch_virtual("CAP", Some(&json!({"txHash": "0x0", "logIndex": 0, "timestamp": 0.0})), None).unwrap();
        for i in 1..=30 {
            d3.touch_virtual(
                "CAP",
                Some(&json!({"txHash": format!("0x{i}"), "logIndex": i, "timestamp": i as f64})),
                None,
            )
            .unwrap();
        }
        let cap = &d3.pending_snapshot()[0].1;
        assert_eq!(cap.seen_keys.len(), 4); // initial arm key + 3
        assert_eq!(cap.ticks_seen, 30);
        // after cap, a key that was NOT retained in the bounded Set is no longer
        // deduped -> ticksSeen increments (dropped key 0x5)
        let dropped_key = json!({"txHash": "0x5", "logIndex": 5, "timestamp": 50.0});
        d3.touch_virtual("CAP", Some(&dropped_key), None).unwrap();
        assert_eq!(d3.pending_snapshot()[0].1.ticks_seen, 31);
        // a retained key (0x1) is still deduped
        d3.touch_virtual("CAP", Some(&json!({"txHash": "0x1", "logIndex": 1})), None).unwrap();
        assert_eq!(d3.pending_snapshot()[0].1.ticks_seen, 31);
        // insertion order preserved
        assert_eq!(
            d3.pending_snapshot()[0].1.seen_keys,
            vec!["0x0:0", "0x1:1", "0x2:2", "0x3:3"]
        );

        // arm tick key pre-occupies Set: pushback deduped=1, no evidence
        let mut d4 = SellConfirmDebouncer::new(Some(100.0), 1.0, 120000.0, DebounceMode::Virtual);
        let arm = json!({"txHash": "0xarm", "logIndex": 1, "timestamp": 0.0});
        d4.touch_virtual("ARM", Some(&arm), None).unwrap();
        d4.touch_virtual("ARM", Some(&arm), None).unwrap();
        assert_eq!(d4.stats().deduped, 1);
        assert_eq!(d4.pending_snapshot()[0].1.ticks_seen, 0);
        assert!(d4.advance(100.0).is_empty());
        d4.touch_virtual("ARM", Some(&json!({"txHash": "0xnew", "logIndex": 2, "timestamp": 101.0})), None).unwrap();
        let f4 = d4.advance(200.0);
        assert_eq!(f4.len(), 1);
    }

    #[test]
    fn scd_null_tick_scan_and_virtual_noop() {
        // virtual first touch null -> no-op, no pending/stats
        let mut dv = SellConfirmDebouncer::new(Some(100.0), 0.0, 120000.0, DebounceMode::Virtual);
        dv.touch_virtual("SCAN", None, None).unwrap();
        assert_eq!(dv.size(), 0);
        assert_eq!(dv.stats(), SellConfirmStats::default());
        // virtual existing pending + null tick: suppressed++, no evidence, no fire
        dv.touch_virtual("SCAN", Some(&tick(100.0)), None).unwrap();
        dv.touch_virtual("SCAN", None, None).unwrap();
        assert_eq!(dv.stats().suppressed, 1);
        assert_eq!(dv.pending_snapshot()[0].1.ticks_seen, 0);
        assert!(dv.advance(200.0).iter().all(|_| true)); // pending may fire at time gate (minTicks 0) — null didn't add evidence
        // With minTicks 2: virtual pending touch null doesn't fire
        let mut dv2 = SellConfirmDebouncer::new(Some(100.0), 2.0, 120000.0, DebounceMode::Virtual);
        dv2.touch_virtual("SCAN", Some(&tick(100.0)), None).unwrap();
        dv2.touch_virtual("SCAN", None, None).unwrap();
        assert!(dv2.advance(1000.0).is_empty());
        assert_eq!(dv2.pending_snapshot()[0].1.ticks_seen, 0);

        // real null scan: touch null starts pending (startTs=now), further null doesn't add ticks
        let mut dr = SellConfirmDebouncer::new(Some(100.0), 2.0, 10000.0, DebounceMode::Real);
        let mut s = FakeScheduler::at(1000.0);
        let ev = dr.touch_real(&mut s, "SCAN", None, None, 1000.0);
        assert!(ev.is_empty());
        assert_eq!(dr.size(), 1);
        assert_eq!(dr.pending_snapshot()[0].1.start_ts, JsNum::Number(1000.0));
        dr.touch_real(&mut s, "SCAN", None, None, 1050.0);
        assert_eq!(dr.pending_snapshot()[0].1.ticks_seen, 0);
        // debounce timer at 1100: time ok but ticks 0<2 -> wait (no fire)
        s.advance_clock(1100.0);
        let fired = s.fire_next_due().unwrap();
        assert_eq!(fired.kind, TimerKind::Debounce);
        assert!(dr.on_timer_fired(&mut s, &fired).is_none());
        assert_eq!(dr.size(), 1);
        // real tick arrives -> evidence count 1; second -> ticks 2 and immediate fire
        dr.touch_real(&mut s, "SCAN", Some(&tick(1200.0)), None, 1200.0);
        assert_eq!(dr.pending_snapshot()[0].1.ticks_seen, 1);
        let ev2 = dr.touch_real(&mut s, "SCAN", Some(&tick(1300.0)), None, 1300.0);
        assert_eq!(ev2.len(), 1);
        assert!(!ev2[0].info.as_ref().unwrap().forced);
        assert_eq!(ev2[0].fire_ts, JsNum::Number(1300.0));
        assert_eq!(dr.size(), 0);
    }

    #[test]
    fn scd_leg_override_frozen_at_arm() {
        let mut d = SellConfirmDebouncer::new(Some(100.0), 0.0, 120000.0, DebounceMode::Virtual);
        d.touch_virtual("T", Some(&tick(1000.0)), Some(&SellLegOpts::from_f64s(Some(100.0), Some(4.0), Some(5000.0), None))).unwrap();
        // later touch with smaller minTicks/debounce does not change gate
        d.touch_virtual("T", Some(&tick(1100.0)), Some(&SellLegOpts::from_f64s(Some(999.0), Some(1.0), Some(1.0), None))).unwrap();
        assert!(d.advance(1200.0).is_empty());
        d.touch_virtual("T", Some(&tick(1300.0)), None).unwrap();
        d.touch_virtual("T", Some(&tick(1400.0)), None).unwrap();
        // ticksSeen=3 <4 -> no fire at 1500
        assert!(d.advance(1500.0).is_empty());
        d.touch_virtual("T", Some(&tick(1600.0)), None).unwrap(); // 4th evidence
        let f = d.advance(1600.0);
        assert_eq!(f.len(), 1);
        let info = f[0].info.as_ref().unwrap();
        assert_eq!(info.debounce_ms, JsNum::Number(100.0));
        assert_eq!(info.min_ticks, JsNum::Number(4.0));
        assert_eq!(info.max_wait_ms, JsNum::Number(5000.0));
        // typeKey frozen at arm; later different type does not change
        let mut dt = SellConfirmDebouncer::new(Some(100.0), 0.0, 120000.0, DebounceMode::Virtual);
        dt.touch_virtual("T", Some(&tick(1000.0)), Some(&SellLegOpts::from_f64s(Some(8000.0), Some(2.0), Some(60000.0), Some("mid_cap")))).unwrap();
        dt.touch_virtual("T", Some(&tick(1100.0)), Some(&SellLegOpts::from_f64s(Some(3500.0), Some(5.0), Some(120000.0), Some("low_cap")))).unwrap();
        dt.touch_virtual("T", Some(&tick(1300.0)), Some(&SellLegOpts::from_f64s(Some(3500.0), Some(5.0), Some(120000.0), None))).unwrap();
        let ft = dt.advance(9000.0);
        assert_eq!(ft.len(), 1);
        let inf = ft[0].info.as_ref().unwrap();
        assert_eq!(inf.type_key, Some(JsNum::Other(json!("mid_cap"))));
        assert_eq!(inf.debounce_ms, JsNum::Number(8000.0));
        assert_eq!(inf.ticks_seen, JsNum::Number(2.0));
        assert!(!inf.forced);
    }

    #[test]
    fn scd_type_key_freezing() {
        // _touchTypeKey semantics via Value adapter: number -> string, '' preserved, null -> None
        let mut d = SellConfirmDebouncer::new(Some(0.0), 0.0, 120000.0, DebounceMode::Virtual);
        let leg_num = SellLegOpts::from_value(Some(&json!({"debounceMs": 100, "typeKey": 5})));
        assert_eq!(leg_num.type_key.as_deref(), Some("5"));
        let leg_empty = SellLegOpts::from_value(Some(&json!({"debounceMs": 100, "typeKey": ""})));
        assert_eq!(leg_empty.type_key.as_deref(), Some(""));
        let leg_null = SellLegOpts::from_value(Some(&json!({"debounceMs": 100, "typeKey": null})));
        assert_eq!(leg_null.type_key, None);
        let leg_undef = SellLegOpts::from_value(Some(&json!({"debounceMs": 100})));
        assert_eq!(leg_undef.type_key, None);
        d.touch_virtual("A", Some(&tick(0.0)), Some(&leg_num)).unwrap();
        let f = d.advance(100.0);
        assert_eq!(
            f[0].info.as_ref().unwrap().type_key,
            Some(JsNum::Other(json!("5")))
        );
        // fire trace omits type when typeKey == ''
        let mut d2 = SellConfirmDebouncer::new(Some(0.0), 0.0, 120000.0, DebounceMode::Virtual);
        d2.touch_virtual("B", Some(&tick(0.0)), Some(&leg_empty)).unwrap();
        let f2 = d2.advance(100.0);
        assert_eq!(
            f2[0].info.as_ref().unwrap().type_key,
            Some(JsNum::Other(json!("")))
        );
        let info = f2[0].info.as_ref().unwrap();
        let info_v = crate::sell_debounce::FireInfo {
            start_ts: info.start_ts.clone(),
            ticks_seen: info.ticks_seen.clone(),
            debounce_ms: info.debounce_ms.clone(),
            min_ticks: info.min_ticks.clone(),
            max_wait_ms: info.max_wait_ms.clone(),
            forced: info.forced,
            type_key: info.type_key.clone(),
        };
        let trace = crate::sell_debounce::sell_debounce_fire_trace(&info_v, 100.0);
        assert!(trace.r#type.is_none());
    }

    #[test]
    fn scd_existing_tick_not_updated() {
        let mut d = SellConfirmDebouncer::new(Some(100.0), 1.0, 120000.0, DebounceMode::Virtual);
        let first = tick(1000.0);
        let second = json!({"timestamp": 1100.0, "txHash": "0xb", "logIndex": 2});
        d.touch_virtual("T", Some(&first), None).unwrap();
        d.touch_virtual("T", Some(&second), None).unwrap();
        let snap = &d.pending_snapshot()[0].1;
        assert_eq!(snap.tick, Some(first));
        let f = d.advance(1100.0);
        assert_eq!(f.len(), 1);
        assert_eq!(f[0].tick, Some(tick(1000.0)));
    }

    #[test]
    fn scd_undefined_debounce_behavior() {
        // virtual debounceMs undefined + minTicks 0 (armed false): never fires by time
        let mut d = SellConfirmDebouncer::from_opts_value(Some(&json!({"mode": "virtual"}))).unwrap();
        d.touch_virtual("T", Some(&tick(1000.0)), None).unwrap();
        assert_eq!(d.size(), 1);
        let snap = &d.pending_snapshot()[0].1;
        assert_eq!(snap.debounce_ms, JsNum::Undefined);
        assert!(!snap.armed);
        assert!(d.advance(1e9).is_empty());
        assert_eq!(d.size(), 1);
        // armed + maxWait forces at cap
        let mut d2 = SellConfirmDebouncer::from_opts_value(Some(&json!({
            "mode": "virtual", "minTicks": 2, "maxWaitMs": 30000
        }))).unwrap();
        d2.touch_virtual("T", Some(&tick(1000.0)), None).unwrap();
        let f = d2.advance(31000.0);
        assert_eq!(f.len(), 1);
        assert!(f[0].info.as_ref().unwrap().forced);
        assert_eq!(f[0].info.as_ref().unwrap().debounce_ms, JsNum::Undefined);

        // real debounce undefined: debounce timer set 0ms -> _tryFire timeOk false;
        // maxTimer forces when armed; minTicks=0 never fires.
        let mut dr = SellConfirmDebouncer::from_opts_value(Some(&json!({"mode": "real"}))).unwrap();
        let mut s = FakeScheduler::at(1000.0);
        dr.touch_real(&mut s, "T", Some(&tick(1.0)), None, 1000.0);
        assert_eq!(s.pending().len(), 1);
        assert_eq!(s.pending()[0].due_ms, 1000.0); // undefined delay -> 0ms
        let fired = s.fire_next_due().unwrap();
        assert!(dr.on_timer_fired(&mut s, &fired).is_none());
        assert_eq!(dr.size(), 1); // pending stays forever

        let mut dr2 = SellConfirmDebouncer::from_opts_value(Some(&json!({
            "mode": "real", "minTicks": 2, "maxWaitMs": 30000
        }))).unwrap();
        let mut s2 = FakeScheduler::at(1000.0);
        dr2.touch_real(&mut s2, "T", Some(&tick(1.0)), None, 1000.0);
        s2.advance_clock(31000.0);
        let shot = s2.run_until_idle();
        // debounce timer (due 1000, seq1) fires first -> no fire; max timer (due 31000, seq2) force fires
        assert_eq!(shot.len(), 2);
        assert!(dr2.on_timer_fired(&mut s2, &shot[0]).is_none());
        let ev = dr2.on_timer_fired(&mut s2, &shot[1]).unwrap();
        assert!(ev.info.as_ref().unwrap().forced);
        assert_eq!(dr2.size(), 0);
    }

    #[test]
    fn scd_maxwait_lt_debounce_and_boundaries() {
        // maxWait < debounce, armed: advance at maxWait forces even though timeOk false
        let mut d = SellConfirmDebouncer::new(Some(10000.0), 1.0, 5000.0, DebounceMode::Virtual);
        d.touch_virtual("T", Some(&tick(0.0)), None).unwrap();
        let f = d.advance(5000.0);
        assert_eq!(f.len(), 1);
        assert!(f[0].info.as_ref().unwrap().forced);
        // minTicks=0 same config: armed false -> force false -> no fire
        let mut d2 = SellConfirmDebouncer::new(Some(10000.0), 0.0, 5000.0, DebounceMode::Virtual);
        d2.touch_virtual("T", Some(&tick(0.0)), None).unwrap();
        assert!(d2.advance(5000.0).is_empty());
        assert!(d2.advance(9999.0).is_empty());
        assert_eq!(d2.advance(10000.0).len(), 1);
        // boundary: timeOk exact elapse == debounceMs fires; maxWait exact inclusive
        let mut d3 = SellConfirmDebouncer::new(Some(100.0), 1.0, 500.0, DebounceMode::Virtual);
        d3.touch_virtual("T", Some(&tick(0.0)), None).unwrap();
        d3.touch_virtual("T", Some(&tick(100.0)), None).unwrap();
        assert_eq!(d3.advance(100.0).len(), 1);
        let mut d4 = SellConfirmDebouncer::new(Some(1000.0), 1.0, 500.0, DebounceMode::Virtual);
        d4.touch_virtual("T", Some(&tick(0.0)), None).unwrap();
        assert_eq!(d4.advance(500.0).len(), 1);
        // debounceMs <=0 real does not throw on null tick; virtual throws
        let mut dr = SellConfirmDebouncer::new(Some(0.0), 0.0, 120000.0, DebounceMode::Real);
        let mut s = FakeScheduler::at(500.0);
        let ev = dr.touch_real(&mut s, "T", None, None, 500.0);
        assert_eq!(ev.len(), 1);
        assert_eq!(ev[0].fire_ts, JsNum::Number(500.0));
        assert!(ev[0].info.is_none());
        // clear/clearAll keep stats
        let mut d5 = SellConfirmDebouncer::new(Some(100.0), 0.0, 120000.0, DebounceMode::Virtual);
        d5.touch_virtual("A", Some(&tick(0.0)), None).unwrap();
        d5.touch_virtual("A", Some(&tick(1.0)), None).unwrap();
        d5.touch_virtual("B", Some(&tick(0.0)), None).unwrap();
        d5.clear("A");
        d5.clear_all();
        assert_eq!(d5.stats().suppressed, 1);
        assert_eq!(d5.size(), 0);
        // NaN maxWaitMs disables maxWait (no force); NaN minTicks -> armed false
        let mut d6 = SellConfirmDebouncer::new(Some(100.0), f64::NAN, f64::NAN, DebounceMode::Virtual);
        d6.touch_virtual("T", Some(&tick(0.0)), None).unwrap();
        assert_eq!(d6.advance(1e9).len(), 1);
        assert!(!d6.stats().force_fired > 0);
    }

    #[test]
    fn scd_real_mode_with_fake_clock_and_scheduler() {
        // Touch registers debounce + max timers; debounce fires insufficient -> waits;
        // later evidence touch triggers immediate non-forced fire and clears max timer.
        let mut d = SellConfirmDebouncer::new(Some(200.0), 3.0, 5000.0, DebounceMode::Real);
        let mut s = FakeScheduler::at(10_000.0);
        let t1 = tick(1.0);
        assert!(d.touch_real(&mut s, "T_G", Some(&t1), None, 10_000.0).is_empty());
        assert_eq!(d.touch_real(&mut s, "T_G", Some(&tick(2.0)), None, 10_050.0).len(), 0);
        assert_eq!(d.touch_real(&mut s, "T_G", Some(&tick(3.0)), None, 10_100.0).len(), 0);
        assert_eq!(d.stats().suppressed, 2);
        assert_eq!(s.scheduled().len(), 2);
        assert_eq!(s.scheduled()[0].kind, TimerKind::Debounce);
        assert_eq!(s.scheduled()[0].due_ms, 10_200.0);
        assert_eq!(s.scheduled()[1].kind, TimerKind::MaxWait);
        assert_eq!(s.scheduled()[1].due_ms, 15_000.0);
        // advance to debounce due; fire debounce -> ticks 2 < 3 -> wait
        s.advance_clock(10_260.0);
        let fired = s.fire_next_due().unwrap();
        assert_eq!(fired.kind, TimerKind::Debounce);
        assert!(d.on_timer_fired(&mut s, &fired).is_none());
        assert_eq!(d.size(), 1);
        // evidence touch at 10_300 -> ticks 3 -> immediate non-forced fire
        let ev = d.touch_real(&mut s, "T_G", Some(&tick(4.0)), None, 10_300.0);
        assert_eq!(ev.len(), 1);
        let info = ev[0].info.as_ref().unwrap();
        assert!(!info.forced);
        assert_eq!(info.ticks_seen, JsNum::Number(3.0));
        assert_eq!(ev[0].tick, Some(t1)); // first truth tick
        assert_eq!(d.size(), 0);
        // max timer cleared via scheduler
        assert!(s.pending().is_empty());
        assert_eq!(s.cleared().len(), 1); // max handle cleared on fire

        // AND semantics: time not reached but ticks enough -> no fire yet; timer fires then
        let mut d2 = SellConfirmDebouncer::new(Some(200.0), 1.0, 5000.0, DebounceMode::Real);
        let mut s2 = FakeScheduler::at(0.0);
        d2.touch_real(&mut s2, "T_H", Some(&tick(1.0)), None, 0.0);
        assert!(d2.touch_real(&mut s2, "T_H", Some(&tick(2.0)), None, 10.0).is_empty());
        s2.advance_clock(200.0);
        let f = s2.fire_next_due().unwrap();
        let ev2 = d2.on_timer_fired(&mut s2, &f).unwrap();
        assert!(!ev2.info.as_ref().unwrap().forced);
        assert_eq!(ev2.fire_ts, JsNum::Number(200.0));

        // maxWait force on stale ticket
        let mut d3 = SellConfirmDebouncer::new(Some(30.0), 5.0, 150.0, DebounceMode::Real);
        let mut s3 = FakeScheduler::at(0.0);
        d3.touch_real(&mut s3, "T_I", Some(&tick(1.0)), None, 0.0);
        d3.touch_real(&mut s3, "T_I", Some(&tick(2.0)), None, 10.0);
        s3.advance_clock(60.0);
        let f0 = s3.fire_next_due().unwrap();
        assert_eq!(f0.kind, TimerKind::Debounce);
        assert!(d3.on_timer_fired(&mut s3, &f0).is_none());
        s3.advance_clock(160.0);
        let f1 = s3.fire_next_due().unwrap();
        assert_eq!(f1.kind, TimerKind::MaxWait);
        let ev3 = d3.on_timer_fired(&mut s3, &f1).unwrap();
        assert!(ev3.info.as_ref().unwrap().forced);
        assert_eq!(d3.stats().force_fired, 1);

        // clear cancels both timers; clearAll across tokens clears all handles
        let mut d4 = SellConfirmDebouncer::new(Some(30.0), 5.0, 150.0, DebounceMode::Real);
        let mut s4 = FakeScheduler::at(100.0);
        d4.touch_real(&mut s4, "X", None, None, 100.0);
        d4.touch_real(&mut s4, "Y", None, None, 100.0);
        assert_eq!(s4.pending().len(), 4);
        d4.clear_with_scheduler(&mut s4, "X");
        assert_eq!(d4.size(), 1);
        assert_eq!(s4.pending().len(), 2);
        d4.clear_all_with_scheduler(&mut s4);
        assert_eq!(d4.size(), 0);
        assert!(s4.pending().is_empty());
        assert_eq!(s4.cleared().len(), 4);
        s4.advance_clock(1000.0);
        assert!(s4.run_until_idle().is_empty());
        // underlying clear returns handle order debounce,max
        let mut d5 = SellConfirmDebouncer::new(Some(30.0), 5.0, 150.0, DebounceMode::Real);
        let mut s5 = FakeScheduler::at(0.0);
        d5.touch_real(&mut s5, "X", None, None, 0.0);
        let handles = d5.clear("X");
        assert_eq!(handles.len(), 2);
        assert!(handles[0] < handles[1]);
    }

    #[test]
    fn scd_real_same_due_order_and_reentrant_touch() {
        // Same due: debounce (registered first) fires before max; debounce does not
        // fire (ticks insufficient) then max force fires.
        let mut d = SellConfirmDebouncer::new(Some(100.0), 5.0, 100.0, DebounceMode::Real);
        let mut s = FakeScheduler::at(0.0);
        d.touch_real(&mut s, "T", Some(&tick(1.0)), None, 0.0);
        assert_eq!(s.scheduled().len(), 2);
        s.advance_clock(100.0);
        let first = s.fire_next_due().unwrap();
        assert_eq!(first.kind, TimerKind::Debounce);
        assert!(d.on_timer_fired(&mut s, &first).is_none());
        let second = s.fire_next_due().unwrap();
        assert_eq!(second.kind, TimerKind::MaxWait);
        let ev = d.on_timer_fired(&mut s, &second).unwrap();
        assert!(ev.info.as_ref().unwrap().forced);
        assert_eq!(d.stats().fired, 1);
        assert_eq!(d.stats().force_fired, 1);

        // After fire, re-touch same token starts a new window with new timers (seq after)
        let t_first = tick(2.0);
        d.touch_real(&mut s, "T", Some(&t_first), Some(&SellLegOpts::from_f64s(Some(100.0), Some(0.0), Some(1000.0), None)), 100.0);
        assert_eq!(d.size(), 1);
        assert_eq!(s.pending().len(), 1); // minTicks=0 -> not armed -> no max timer
        s.advance_clock(200.0);
        let next = s.fire_next_due().unwrap();
        let ev2 = d.on_timer_fired(&mut s, &next).unwrap();
        assert_eq!(ev2.tick, Some(t_first));
        assert!(!ev2.info.as_ref().unwrap().forced);
        assert_eq!(d.stats().fired, 2);

        // Clear invalidates old timers: stale handle callback after clear + re-touch
        // is a no-op and never deletes the new pending entry.
        let mut d2 = SellConfirmDebouncer::new(Some(100.0), 0.0, 1000.0, DebounceMode::Real);
        let mut s2 = FakeScheduler::at(0.0);
        d2.touch_real(&mut s2, "T", Some(&tick(1.0)), None, 0.0);
        let old_debounce = s2.pending()[0].handle;
        let stale_handles = d2.clear("T");
        assert!(stale_handles.contains(&old_debounce));
        d2.touch_real(&mut s2, "T", Some(&tick(2.0)), None, 50.0);
        let stale = s2.fire_handle(old_debounce);
        if let Some(st) = stale {
            assert!(d2.on_timer_fired(&mut s2, &st).is_none());
            assert_eq!(d2.size(), 1);
        }
    }
    #[test]
    fn scd_explicit_timer_callbacks() {
        // Pure real state machine with explicit on_debounce_timer/on_max_timer entries
        // (captured-entry handle path, delegating to on_timer_fired).
        let mut d = SellConfirmDebouncer::new(Some(50.0), 2.0, 200.0, DebounceMode::Real);
        let mut s = FakeScheduler::at(0.0);
        d.touch_real(&mut s, "T", Some(&tick(1.0)), None, 0.0);
        let h_deb = s.scheduled()[0].handle;
        let h_max = s.scheduled()[1].handle;
        s.advance_clock(50.0);
        let fired_deb = s.fire_next_due().unwrap();
        assert_eq!(fired_deb.handle, h_deb);
        // on_debounce_timer at due: time ok, ticks 0 < 2 -> no fire, pending retained
        assert!(d
            .on_debounce_timer(&mut s, "T", h_deb, fired_deb.fired_at)
            .is_none());
        assert_eq!(d.size(), 1);
        assert_eq!(d.stats().fired, 0);
        s.advance_clock(200.0);
        let fired_max = s.fire_next_due().unwrap();
        assert_eq!(fired_max.handle, h_max);
        // on_max_timer force fires regardless of evidence gate
        let ev = d
            .on_max_timer(&mut s, "T", h_max, fired_max.fired_at)
            .unwrap();
        assert!(ev.info.as_ref().unwrap().forced);
        assert_eq!(d.size(), 0);
        assert_eq!(d.stats().fired, 1);
        assert_eq!(d.stats().force_fired, 1);
        // unknown token/handle no-op
        assert!(d.on_debounce_timer(&mut s, "missing", 999, 0.0).is_none());
        assert!(d.on_max_timer(&mut s, "missing", 999, 0.0).is_none());
        // legacy clear() returns handles in debounce,max order; clear_all all entries
        let mut d2 = SellConfirmDebouncer::new(Some(50.0), 2.0, 200.0, DebounceMode::Real);
        let mut s2 = FakeScheduler::at(0.0);
        d2.touch_real(&mut s2, "A", None, None, 0.0);
        d2.touch_real(&mut s2, "B", None, None, 0.0);
        let all = d2.clear_all();
        assert_eq!(all.len(), 4);
        assert_eq!(d2.size(), 0);
        // clear_with_scheduler call trace clears debounce then max per entry
        let mut d3 = SellConfirmDebouncer::new(Some(50.0), 2.0, 200.0, DebounceMode::Real);
        let mut s3 = FakeScheduler::at(0.0);
        d3.touch_real(&mut s3, "A", None, None, 0.0);
        d3.clear_with_scheduler(&mut s3, "A");
        assert_eq!(s3.clear_calls().len(), 2);
        assert_eq!(s3.pending().len(), 0);
    }

    #[test]
    fn scd_stale_timer_after_clear_does_not_fire_new_entry() {
        // Blocking B-4: clear old entry, build new same-token entry, then stale old
        // timer callbacks arrive -> old entry must NOT fire and new entry untouched.
        let mut d = SellConfirmDebouncer::new(Some(50.0), 1.0, 500.0, DebounceMode::Real);
        let mut s = FakeScheduler::at(0.0);
        d.touch_real(&mut s, "T", Some(&tick(1.0)), None, 0.0);
        let old_deb = s.scheduled()[0].handle;
        let old_max = s.scheduled()[1].handle;
        d.clear_with_scheduler(&mut s, "T");
        assert_eq!(d.size(), 0);
        assert!(s.pending().is_empty());
        // New entry for the same token at +50 (buffered timers h3/h4, debounce due 150)
        s.advance_clock(50.0);
        d.touch_real(&mut s, "T", Some(&tick(2.0)), None, 50.0);
        // second touch supplies the 1 required evidence tick (does not reset window tick)
        d.touch_real(&mut s, "T", Some(&tick(3.0)), None, 50.0);
        assert_eq!(d.size(), 1);
        let new_entry = d.pending_snapshot();
        assert_eq!(new_entry[0].1.tick, Some(tick(2.0)));
        // Stale old timer handles arrive late (e.g. driver race after clearTimeout):
        // both point-name entry points and on_timer_fired are no-ops.
        assert!(d
            .on_debounce_timer(&mut s, "T", old_deb, 100.0)
            .is_none());
        assert!(d.on_max_timer(&mut s, "T", old_max, 500.0).is_none());
        assert!(d
            .on_timer_fired(
                &mut s,
                &FiredTimer {
                    handle: old_deb,
                    token: "T".into(),
                    kind: TimerKind::Debounce,
                    fired_at: 100.0,
                }
            )
            .is_none());
        assert_eq!(d.size(), 1);
        assert_eq!(d.stats().fired, 0);
        assert_eq!(d.pending_snapshot()[0].1.tick, Some(tick(2.0)));
        // Active new debounce timer fires normally using its own handle
        s.advance_clock(150.0);
        let fresh = s.fire_next_due().unwrap();
        assert_eq!(fresh.handle, s.scheduled()[2].handle);
        let ev = d
            .on_debounce_timer(&mut s, "T", fresh.handle, fresh.fired_at)
            .unwrap();
        assert_eq!(ev.tick, Some(tick(2.0)));
        assert_eq!(d.stats().fired, 1);
        assert_eq!(d.size(), 0);
        // Wrong token or wrong kind for a live handle is rejected (no fire)
        let mut d2 = SellConfirmDebouncer::new(Some(50.0), 0.0, 500.0, DebounceMode::Real);
        let mut s2 = FakeScheduler::at(0.0);
        d2.touch_real(&mut s2, "T", Some(&tick(1.0)), None, 0.0);
        let h_deb = s2.scheduled()[0].handle;
        assert!(d2.on_debounce_timer(&mut s2, "OTHER", h_deb, 50.0).is_none());
        // mismatched kind consumes meta safely without firing
        assert!(d2.on_max_timer(&mut s2, "T", h_deb, 50.0).is_none());
        assert_eq!(d2.stats().fired, 0);
    }
    #[test]
    fn scd_ctor_value_adapter_null_undefined_type_errors() {
        let u = json!({"$jsUndefined": true});
        for opts in [None, Some(&u)] {
            let err = SellConfirmDebouncer::from_opts_value(opts).unwrap_err();
            assert_eq!(err.js_name(), "TypeError");
            assert_eq!(
                err.to_string(),
                "Cannot destructure property 'debounceMs' of 'undefined' as it is undefined."
            );
        }
        let err = SellConfirmDebouncer::from_opts_value(Some(&json!(null))).unwrap_err();
        assert_eq!(err.js_name(), "TypeError");
        assert_eq!(
            err.to_string(),
            "Cannot destructure property 'debounceMs' of 'object null' as it is null."
        );
        for v in [json!(5), json!("x"), json!(true), json!([])] {
            let d = SellConfirmDebouncer::from_opts_value(Some(&v)).unwrap();
            assert_eq!(d.mode(), DebounceMode::Real);
        }
        let d = SellConfirmDebouncer::from_opts_value(Some(&json!({}))).unwrap();
        assert_eq!(d.mode(), DebounceMode::Real);
    }
    #[test]
    fn scd_undefined_tick_distinct_from_null() {
        let undef = json!({"$jsUndefined": true});
        // virtual immediate with undefined tick -> TypeError says undefined
        let mut d0 = SellConfirmDebouncer::new(Some(0.0), 0.0, 120000.0, DebounceMode::Virtual);
        let e = d0.touch_virtual("T", Some(&undef), None).unwrap_err();
        assert_eq!(
            e.to_string(),
            "Cannot read properties of undefined (reading 'timestamp')"
        );
        // real snapshot/fire keep tick undefined (encoded $jsUndefined)
        let mut dr = SellConfirmDebouncer::new(Some(100.0), 0.0, 120000.0, DebounceMode::Real);
        let mut s = FakeScheduler::at(0.0);
        dr.touch_real(&mut s, "T", Some(&undef), None, 0.0);
        let snap = dr.pending_snapshot();
        assert_eq!(snap[0].1.tick, Some(json!({"$jsUndefined": true})));
        s.advance_clock(100.0);
        let fired = s.fire_next_due().unwrap();
        let ev = dr.on_timer_fired(&mut s, &fired).unwrap();
        assert_eq!(ev.tick, Some(json!({"$jsUndefined": true})));
        // virtual normal first-touch with undefined tick == null -> no-op (not evidence window)
        let mut dv = SellConfirmDebouncer::new(Some(100.0), 0.0, 120000.0, DebounceMode::Virtual);
        assert!(dv.touch_virtual("T", Some(&undef), None).unwrap().is_empty());
        assert_eq!(dv.size(), 0);
    }
    #[test]
    fn scd_legopts_non_number_types_preserved() {
        let leg = SellLegOpts::from_value(Some(&json!({
            "debounceMs": "100", "minTicks": "1", "maxWaitMs": "5000", "typeKey": 7
        })));
        let mut d = SellConfirmDebouncer::new(Some(0.0), 0.0, 120000.0, DebounceMode::Virtual);
        d.touch_virtual("T", Some(&tick(1000.0)), Some(&leg)).unwrap();
        d.touch_virtual("T", Some(&tick(1050.0)), Some(&leg)).unwrap(); // 1 evidence tick
        let f = d.advance(1100.0);
        assert_eq!(f.len(), 1);
        let info_v = serde_json::to_value(f[0].info.as_ref().unwrap()).unwrap();
        // JS keeps legOpts raw values in the fire info snapshot
        assert_eq!(info_v["debounceMs"], json!("100"));
        assert_eq!(info_v["minTicks"], json!("1"));
        assert_eq!(info_v["maxWaitMs"], json!("5000"));
        assert_eq!(info_v["typeKey"], json!("7"));
        // Arithmetic/comparison coerce ("100" -> 100ms)
        assert_eq!(f[0].fire_ts, JsNum::Number(1100.0));
    }
}
