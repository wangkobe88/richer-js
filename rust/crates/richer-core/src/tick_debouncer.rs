//! `core/TickDebouncer.js` — buy-evaluation slot debounce state machine.
//!
//! Burst tail debounce: every tick in a burst resets `lastTouch`/`tick`
//! (`burstStart` stays); `maxWait` armed from first touch. Virtual `advance`
//! settles at the entry's **actual due time** (`fireTs = min(lastTouch +
//! debounceMs, burstStart + maxWaitMs)` — T208), not the advance time.
//! Real mode uses an injected `TimerScheduler`; its `fire` closure reads the
//! current `pending.get(token)` at callback time and uses the latest `e.tick`.

use crate::error::{RicherError, RicherResult};
use crate::js::{self, JsNum};
use crate::ordered::OrderedMap;
use crate::sell_confirm_debouncer::DebounceMode;
use crate::time::TimeMs;
use crate::timer::{FiredTimer, TimerHandle, TimerKind, TimerScheduler};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TickDebouncerStats {
    #[serde(default)]
    pub fired: u64,
    #[serde(default)]
    pub suppressed: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TickEntrySnapshot {
    pub burst_start: JsNum,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub last_touch: Option<JsNum>,
    pub tick: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TickFireEvent {
    pub token: String,
    pub tick: Option<Value>,
    pub fire_ts: JsNum,
}

#[derive(Debug, Clone)]
struct TdEntry {
    burst_start: JsNum,
    last_touch: JsNum,
    tick: Option<Value>,
    timer: Option<TimerHandle>,
    max_timer: Option<TimerHandle>,
}

#[derive(Debug, Clone)]
pub struct TickDebouncer {
    debounce_ms: JsNum,
    max_wait_ms: JsNum,
    mode: DebounceMode,
    pending: OrderedMap<TdEntry>,
    stats: TickDebouncerStats,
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

fn touch_ts_is_undefined(touch_ts: Option<&JsNum>) -> bool {
    match touch_ts {
        None => true,
        Some(JsNum::Undefined) => true,
        _ => false,
    }
}

impl TickDebouncer {
    /// Typed constructor (no validation). `None` = JS `undefined` (so
    /// `debounceMs` is not immediate and never expires by the silent gate).
    pub fn new(debounce_ms: Option<f64>, max_wait_ms: Option<f64>, mode: DebounceMode) -> Self {
        Self::from_js_num(
            JsNum::from(debounce_ms),
            JsNum::from(max_wait_ms),
            mode,
        )
    }

    fn from_js_num(debounce_ms: JsNum, max_wait_ms: JsNum, mode: DebounceMode) -> Self {
        Self {
            debounce_ms,
            max_wait_ms,
            mode,
            pending: OrderedMap::new(),
            stats: TickDebouncerStats {
                fired: 0,
                suppressed: 0,
            },
        }
    }

    /// JS-shaped constructor `new TickDebouncer({...})`.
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
        let get = |k: &str| -> Option<Value> { opts.and_then(|o| js::js_get_prop(o, k)).cloned() };
        let debounce = match get("debounceMs") {
            None => JsNum::Undefined,
            Some(v) if js::is_js_undefined(&v) => JsNum::Undefined,
            Some(v) => JsNum::from_value(&v),
        };
        let max_wait = match get("maxWaitMs") {
            None => JsNum::Undefined,
            Some(v) if js::is_js_undefined(&v) => JsNum::Undefined,
            Some(v) => JsNum::from_value(&v),
        };
        let mode = match get("mode") {
            Some(Value::String(s)) if s == "virtual" => DebounceMode::Virtual,
            _ => DebounceMode::Real,
        };
        Ok(Self::from_js_num(debounce, max_wait, mode))
    }

    pub fn mode(&self) -> DebounceMode {
        self.mode
    }

    pub fn size(&self) -> usize {
        self.pending.len()
    }

    pub fn stats(&self) -> TickDebouncerStats {
        self.stats.clone()
    }

    /// Whether `token` currently has a pending debounce slot (`pending.has(token)`).
    pub fn is_pending(&self, token: &str) -> bool {
        self.pending.position(token).is_some()
    }

    pub fn pending_snapshot(&self) -> Vec<(String, TickEntrySnapshot)> {
        let real = self.mode == DebounceMode::Real;
        self.pending
            .iter()
            .map(|(tok, e)| {
                (
                    tok.clone(),
                    TickEntrySnapshot {
                        burst_start: e.burst_start.clone(),
                        last_touch: if real { None } else { Some(e.last_touch.clone()) },
                        tick: e.tick.clone(),
                    },
                )
            })
            .collect()
    }

    /// Virtual touch. `touch_ts: None` or `Some(Undefined)` = JS `undefined`
    /// (falls back to `tick.timestamp`); `Some(Null)` does NOT fall back.
    pub fn touch_virtual(
        &mut self,
        token: &str,
        tick: Option<&Value>,
        touch_ts: Option<&JsNum>,
    ) -> RicherResult<Vec<TickFireEvent>> {
        let debounce_num = self.debounce_ms.to_number();
        if debounce_num <= 0.0 {
            self.stats.fired += 1;
            let fire_ts = if touch_ts_is_undefined(touch_ts) {
                tick_timestamp(tick)?
            } else {
                touch_ts.unwrap().clone()
            };
            return Ok(vec![TickFireEvent {
                token: token.to_string(),
                tick: normalize_tick(tick),
                fire_ts,
            }]);
        }
        let ts = if touch_ts_is_undefined(touch_ts) {
            tick_timestamp(tick)?
        } else {
            touch_ts.unwrap().clone()
        };
        if let Some(pos) = self.pending.position(token) {
            self.stats.suppressed += 1;
            let e = self.pending.entry_mut(pos);
            e.last_touch = ts;
            e.tick = normalize_tick(tick);
        } else {
            let entry = TdEntry {
                burst_start: ts.clone(),
                last_touch: ts,
                tick: normalize_tick(tick),
                timer: None,
                max_timer: None,
            };
            self.pending.insert(token.to_string(), entry);
        }
        Ok(Vec::new())
    }

    /// Real touch: timer driven (`touchTs` ignored). First touch registers the
    /// debounce timer and (when `maxWaitMs > 0`) the max timer; later touches only
    /// reset the debounce timer and keep `maxTimer`/`burstStart`.
    pub fn touch_real(
        &mut self,
        scheduler: &mut dyn TimerScheduler,
        token: &str,
        tick: Option<&Value>,
        now_ms: TimeMs,
    ) -> Vec<TickFireEvent> {
        if self.debounce_ms.to_number() <= 0.0 {
            self.stats.fired += 1;
            return vec![TickFireEvent {
                token: token.to_string(),
                tick: normalize_tick(tick),
                fire_ts: JsNum::Number(now_ms),
            }];
        }
        let delay = self.debounce_ms.to_number();
        let max_wait_num = self.max_wait_ms.to_number();
        if let Some(pos) = self.pending.position(token) {
            if let Some(old) = self.pending.entry_mut(pos).timer {
                scheduler.clear_timeout(old);
            }
            self.stats.suppressed += 1;
            let new_handle = scheduler.set_timeout(delay, token.to_string(), TimerKind::Debounce);
            let e = self.pending.entry_mut(pos);
            e.tick = normalize_tick(tick);
            e.timer = Some(new_handle);
            if max_wait_num > 0.0 && e.max_timer.is_none() {
                let mh = scheduler.set_timeout(
                    max_wait_num,
                    token.to_string(),
                    TimerKind::MaxWait,
                );
                e.max_timer = Some(mh);
            }
            return Vec::new();
        }
        let mut entry = TdEntry {
            burst_start: JsNum::Number(now_ms),
            last_touch: JsNum::Undefined,
            tick: normalize_tick(tick),
            timer: None,
            max_timer: None,
        };
        let dh = scheduler.set_timeout(delay, token.to_string(), TimerKind::Debounce);
        entry.timer = Some(dh);
        if max_wait_num > 0.0 && entry.max_timer.is_none() {
            let mh = scheduler.set_timeout(max_wait_num, token.to_string(), TimerKind::MaxWait);
            entry.max_timer = Some(mh);
        }
        self.pending.insert(token.to_string(), entry);
        Vec::new()
    }

    /// Virtual clock advance: fire due entries in Map insertion order with
    /// `fireTs = min(lastTouch + debounceMs, burstStart + maxWaitMs)`.
    pub fn advance(&mut self, now_ts: TimeMs) -> Vec<TickFireEvent> {
        if self.mode != DebounceMode::Virtual {
            return Vec::new();
        }
        let debounce_num = self.debounce_ms.to_number();
        let max_wait_num = self.max_wait_ms.to_number();
        // Move entries out (no per-entry tick/string clone for non-due slots);
        // due entries fire in original insertion order and are omitted from
        // the rebuilt map — identical to snapshot + remove loop.
        let entries = std::mem::take(&mut self.pending).into_entries();
        let mut keep: Vec<(String, TdEntry)> = Vec::with_capacity(entries.len());
        let mut out = Vec::new();
        for (token, e) in entries {
            let silent = now_ts - e.last_touch.to_number();
            let since_burst = now_ts - e.burst_start.to_number();
            let due = (silent >= debounce_num) || (max_wait_num > 0.0 && since_burst >= max_wait_num);
            if !due {
                keep.push((token, e));
                continue;
            }
            let due_silent = js::js_plus_then_to_number(&e.last_touch, &self.debounce_ms);
            let due_burst = if max_wait_num > 0.0 {
                js::js_plus_then_to_number(&e.burst_start, &self.max_wait_ms)
            } else {
                f64::INFINITY
            };
            let fire_ts = js::js_math_min(due_silent, due_burst);
            self.stats.fired += 1;
            out.push(TickFireEvent {
                token,
                tick: e.tick,
                fire_ts: JsNum::Number(fire_ts),
            });
        }
        self.pending = OrderedMap::from_entries(keep);
        out
    }

    fn real_fire(
        &mut self,
        scheduler: &mut dyn TimerScheduler,
        token: &str,
        now_ms: TimeMs,
    ) -> Option<TickFireEvent> {
        let e = self.pending.get(token)?.clone();
        if let Some(h) = e.timer {
            scheduler.clear_timeout(h);
        }
        if let Some(h) = e.max_timer {
            scheduler.clear_timeout(h);
        }
        self.pending.remove(token);
        self.stats.fired += 1;
        Some(TickFireEvent {
            token: token.to_string(),
            tick: e.tick.clone(),
            fire_ts: JsNum::Number(now_ms),
        })
    }

    /// Real timer callback (debounce and max share the same JS `fire` closure).
    pub fn on_debounce_timer(
        &mut self,
        scheduler: &mut dyn TimerScheduler,
        token: &str,
        now_ms: TimeMs,
    ) -> Option<TickFireEvent> {
        if self.mode != DebounceMode::Real {
            return None;
        }
        self.real_fire(scheduler, token, now_ms)
    }

    pub fn on_max_timer(
        &mut self,
        scheduler: &mut dyn TimerScheduler,
        token: &str,
        now_ms: TimeMs,
    ) -> Option<TickFireEvent> {
        if self.mode != DebounceMode::Real {
            return None;
        }
        self.real_fire(scheduler, token, now_ms)
    }

    /// FiredTimer-based callback helper.
    pub fn on_timer_fired(
        &mut self,
        scheduler: &mut dyn TimerScheduler,
        fired: &FiredTimer,
    ) -> Option<TickFireEvent> {
        if self.mode != DebounceMode::Real {
            return None;
        }
        self.real_fire(scheduler, &fired.token, fired.fired_at)
    }

    pub fn clear(&mut self, token: &str) -> Vec<TimerHandle> {
        let Some(entry) = self.pending.remove(token) else {
            return Vec::new();
        };
        let mut handles = Vec::new();
        if let Some(h) = entry.timer {
            handles.push(h);
        }
        if let Some(h) = entry.max_timer {
            handles.push(h);
        }
        handles
    }

    pub fn clear_with_scheduler(&mut self, scheduler: &mut dyn TimerScheduler, token: &str) {
        if let Some(entry) = self.pending.get(token).cloned() {
            if let Some(h) = entry.timer {
                scheduler.clear_timeout(h);
            }
            if let Some(h) = entry.max_timer {
                scheduler.clear_timeout(h);
            }
            self.pending.remove(token);
        }
    }

    pub fn clear_all(&mut self) -> Vec<TimerHandle> {
        let entries = std::mem::take(&mut self.pending).into_entries();
        let mut handles = Vec::new();
        for (_, entry) in entries {
            if let Some(h) = entry.timer {
                handles.push(h);
            }
            if let Some(h) = entry.max_timer {
                handles.push(h);
            }
        }
        handles
    }

    pub fn clear_all_with_scheduler(&mut self, scheduler: &mut dyn TimerScheduler) {
        let entries = self.pending.entries_snapshot();
        for (_, entry) in entries {
            if let Some(h) = entry.timer {
                scheduler.clear_timeout(h);
            }
            if let Some(h) = entry.max_timer {
                scheduler.clear_timeout(h);
            }
        }
        self.pending.clear();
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

    #[test]
    fn td_virtual_due_time_settlement() {
        let mut d = TickDebouncer::new(Some(200.0), Some(1000.0), DebounceMode::Virtual);
        d.touch_virtual("0x76b0", Some(&tick(25000.0)), None).unwrap();
        assert_eq!(d.size(), 1);
        assert!(d.advance(25100.0).is_empty());
        assert_eq!(d.size(), 1);
        let f = d.advance(35000.0);
        assert_eq!(f.len(), 1);
        assert_eq!(f[0].fire_ts, JsNum::Number(25200.0)); // due time, not 35000
        assert_eq!(f[0].tick, Some(tick(25000.0)));
        assert_eq!(d.size(), 0);
        assert_eq!(d.stats().fired, 1);
    }

    #[test]
    fn td_burst_reset_and_maxwait_min_due() {
        let mut d = TickDebouncer::new(Some(200.0), Some(1000.0), DebounceMode::Virtual);
        d.touch_virtual("0xa", Some(&tick(25000.0)), None).unwrap();
        d.touch_virtual("0xa", Some(&tick(25100.0)), None).unwrap();
        assert!(d.advance(25250.0).is_empty());
        let f = d.advance(25300.0);
        assert_eq!(f.len(), 1);
        assert_eq!(f[0].fire_ts, JsNum::Number(25300.0));
        assert_eq!(f[0].tick, Some(tick(25100.0)));
        assert_eq!(d.stats().suppressed, 1);

        // C: touch 0/300/600/900, debounce 200 maxWait 1000 -> advance 1200 -> fireTs 1000
        let mut d2 = TickDebouncer::new(Some(200.0), Some(1000.0), DebounceMode::Virtual);
        for ts in [0.0, 300.0, 600.0, 900.0] {
            d2.touch_virtual("0xa", Some(&tick(ts)), None).unwrap();
        }
        let f2 = d2.advance(1200.0);
        assert_eq!(f2.len(), 1);
        assert_eq!(f2[0].fire_ts, JsNum::Number(1000.0));
        // C3: touch 0/990 debounce 500 maxWait 1000 -> advance 1001 -> fireTs 1000
        let mut d3 = TickDebouncer::new(Some(500.0), Some(1000.0), DebounceMode::Virtual);
        d3.touch_virtual("0xa", Some(&tick(0.0)), None).unwrap();
        d3.touch_virtual("0xa", Some(&tick(990.0)), None).unwrap();
        let f3 = d3.advance(1001.0);
        assert_eq!(f3[0].fire_ts, JsNum::Number(1000.0));
    }

    #[test]
    fn td_multi_token_and_tail_drain() {
        let mut d = TickDebouncer::new(Some(200.0), Some(0.0), DebounceMode::Virtual);
        d.touch_virtual("0xa", Some(&tick(1000.0)), None).unwrap();
        d.touch_virtual("0xb", Some(&tick(5000.0)), None).unwrap();
        let f = d.advance(10000.0);
        assert_eq!(f.len(), 2);
        assert_eq!(f[0].token, "0xa");
        assert_eq!(f[0].fire_ts, JsNum::Number(1200.0));
        assert_eq!(f[1].token, "0xb");
        assert_eq!(f[1].fire_ts, JsNum::Number(5200.0));

        // F: tail drain lastTickTs 60000, advance(660000) -> fireTs 60200
        let mut d2 = TickDebouncer::new(Some(200.0), Some(1000.0), DebounceMode::Virtual);
        d2.touch_virtual("0xa", Some(&tick(60000.0)), None).unwrap();
        let f2 = d2.advance(60000.0 + 10.0 * 60.0 * 1000.0);
        assert_eq!(f2.len(), 1);
        assert_eq!(f2[0].fire_ts, JsNum::Number(60200.0));
        assert_eq!(f2[0].tick.as_ref().unwrap()["timestamp"].as_f64(), Some(60000.0));
        assert_eq!(d2.size(), 0);
    }

    #[test]
    fn td_immediate_real_noop_clear() {
        let mut d0 = TickDebouncer::new(Some(0.0), Some(0.0), DebounceMode::Virtual);
        let f = d0.touch_virtual("0xa", Some(&tick(77000.0)), None).unwrap();
        assert_eq!(f.len(), 1);
        assert_eq!(f[0].fire_ts, JsNum::Number(77000.0));
        // real advance is no-op
        let mut dr = TickDebouncer::new(Some(200.0), Some(0.0), DebounceMode::Real);
        let mut s = FakeScheduler::at(0.0);
        dr.touch_real(&mut s, "0xb", Some(&tick(1.0)), 0.0);
        assert!(dr.advance(999999.0).is_empty());
        assert_eq!(dr.size(), 1);
        // clear does not fire
        let mut dv = TickDebouncer::new(Some(200.0), Some(0.0), DebounceMode::Virtual);
        dv.touch_virtual("0xc", Some(&tick(1000.0)), None).unwrap();
        dv.clear("0xc");
        assert!(dv.advance(999999.0).is_empty());
        assert_eq!(dv.stats().fired, 0);
        assert_eq!(dv.stats().suppressed, 0);
    }

    #[test]
    fn td_touch_ts_third_arg() {
        // touchTs=999999 overrides tick.timestamp
        let mut d = TickDebouncer::new(Some(200.0), Some(0.0), DebounceMode::Virtual);
        d.touch_virtual("a", Some(&tick(1.0)), Some(&JsNum::Number(999999.0))).unwrap();
        let snap = d.pending_snapshot();
        assert_eq!(snap[0].1.burst_start, JsNum::Number(999999.0));
        assert_eq!(snap[0].1.last_touch, Some(JsNum::Number(999999.0)));
        assert!(d.advance(999999.0).is_empty());
        let f = d.advance(1000199.0);
        assert_eq!(f[0].fire_ts, JsNum::Number(1000199.0));
        // touchTs=0 does not fall back
        let mut d0 = TickDebouncer::new(Some(200.0), Some(0.0), DebounceMode::Virtual);
        d0.touch_virtual("a", Some(&tick(5.0)), Some(&JsNum::Number(0.0))).unwrap();
        assert_eq!(d0.pending_snapshot()[0].1.burst_start, JsNum::Number(0.0));
        // touchTs=null does not fall back; fireTs = debounceMs
        let mut dn = TickDebouncer::new(Some(200.0), Some(0.0), DebounceMode::Virtual);
        dn.touch_virtual("a", Some(&tick(5.0)), Some(&JsNum::Null)).unwrap();
        assert_eq!(dn.pending_snapshot()[0].1.burst_start, JsNum::Null);
        assert_eq!(dn.pending_snapshot()[0].1.last_touch, Some(JsNum::Null));
        let fn_ = dn.advance(1e9);
        assert_eq!(fn_[0].fire_ts, JsNum::Number(200.0));
        // fractional touchTs preserved
        let mut df = TickDebouncer::new(Some(200.0), Some(0.0), DebounceMode::Virtual);
        df.touch_virtual("a", Some(&tick(5.0)), Some(&JsNum::Number(10.5))).unwrap();
        let ff = df.advance(300.0);
        assert_eq!(ff[0].fire_ts, JsNum::Number(210.5));
        // real ignores touchTs: two touches merge into one fire (C9b)
        let mut dr = TickDebouncer::new(Some(200.0), Some(1000.0), DebounceMode::Real);
        let mut s = FakeScheduler::at(0.0);
        dr.touch_real(&mut s, "a", Some(&tick(1.0)), 0.0);
        dr.touch_real(&mut s, "a", Some(&tick(2.0)), 100.0);
        assert_eq!(dr.stats().suppressed, 1);
        s.advance_clock(300.0);
        let fired = s.run_until_idle();
        assert_eq!(fired.len(), 1); // debounce timer due 300; max timer 1000 still pending? debounce fire clears max
        let ev = dr.on_timer_fired(&mut s, &fired[0]).unwrap();
        assert_eq!(ev.tick, Some(tick(2.0))); // latest tick
        assert_eq!(ev.fire_ts, JsNum::Number(300.0));
        assert!(s.pending().is_empty());
    }

    #[test]
    fn td_boundary_null_and_nonfinite() {
        // virtual tick=null throws (normal and immediate)
        let mut d = TickDebouncer::new(Some(200.0), Some(0.0), DebounceMode::Virtual);
        assert_eq!(
            d.touch_virtual("T", None, None).unwrap_err().to_string(),
            "Cannot read properties of null (reading 'timestamp')"
        );
        let mut d0 = TickDebouncer::new(Some(0.0), Some(0.0), DebounceMode::Virtual);
        assert_eq!(
            d0.touch_virtual("T", None, None).unwrap_err().to_string(),
            "Cannot read properties of null (reading 'timestamp')"
        );
        // debounceMs<=0 and touchTs=null -> fireTs null
        let f = d0.touch_virtual("T", Some(&tick(5.0)), Some(&JsNum::Null)).unwrap();
        assert_eq!(f[0].fire_ts, JsNum::Null);
        // real tick=null is legal passthrough
        let mut dr = TickDebouncer::new(Some(0.0), Some(0.0), DebounceMode::Real);
        let mut s = FakeScheduler::at(42.0);
        let ev = dr.touch_real(&mut s, "T", None, 42.0);
        assert_eq!(ev[0].tick, None);
        assert_eq!(ev[0].fire_ts, JsNum::Number(42.0));
        let mut dr2 = TickDebouncer::new(Some(100.0), Some(0.0), DebounceMode::Real);
        dr2.touch_real(&mut s, "T", None, 42.0);
        assert_eq!(dr2.pending_snapshot()[0].1.tick, None);
        // debounceMs undefined: not immediate, advance never expires by silent gate
        let mut du = TickDebouncer::from_opts_value(Some(&json!({"mode": "virtual"}))).unwrap();
        du.touch_virtual("T", Some(&tick(100.0)), None).unwrap();
        assert_eq!(du.size(), 1);
        assert!(du.advance(1e9).is_empty());
        // maxWaitMs 0/negative/NaN/undefined disable maxWait
        for mw in [Some(0.0), Some(-1.0), Some(f64::NAN), None] {
            let mut dm = TickDebouncer::new(Some(100.0), mw, DebounceMode::Virtual);
            dm.touch_virtual("T", Some(&tick(0.0)), None).unwrap();
            let fm = dm.advance(100.0);
            assert_eq!(fm.len(), 1);
            assert_eq!(fm[0].fire_ts, JsNum::Number(100.0));
        }
        // debounce undefined + positive maxWait: burst gate due but dueSilent NaN -> Math.min NaN
        let mut dmg = TickDebouncer::new(None, Some(100.0), DebounceMode::Virtual);
        dmg.touch_virtual("T", Some(&tick(0.0)), None).unwrap();
        let fm = dmg.advance(200.0);
        assert_eq!(fm.len(), 1);
        assert!(matches!(fm[0].fire_ts.to_number(), x if x.is_nan()));
    }

    #[test]
    fn td_reentrancy_and_clear_keeps_stats() {
        // Multi-token insertion order snapshot; new touch after fire appends at end.
        let mut d = TickDebouncer::new(Some(100.0), Some(0.0), DebounceMode::Virtual);
        d.touch_virtual("A", Some(&tick(0.0)), None).unwrap();
        d.touch_virtual("B", Some(&tick(0.0)), None).unwrap();
        let f1 = d.advance(100.0);
        assert_eq!(f1.iter().map(|e| e.token.as_str()).collect::<Vec<_>>(), vec!["A", "B"]);
        d.touch_virtual("A", Some(&tick(100.0)), None).unwrap();
        d.touch_virtual("C", Some(&tick(100.0)), None).unwrap();
        let snap = d.pending_snapshot();
        assert_eq!(snap.iter().map(|(k, _)| k.as_str()).collect::<Vec<_>>(), vec!["A", "C"]);
        // clear/clearAll keep stats
        let before = d.stats();
        d.clear("A");
        assert_eq!(d.stats(), before);
        d.clear_all();
        assert_eq!(d.stats(), before);
        assert_eq!(d.size(), 0);
        // advance callback new token ordering: entry added after snapshot not processed same pass
        let mut d2 = TickDebouncer::new(Some(10.0), Some(0.0), DebounceMode::Virtual);
        d2.touch_virtual("X", Some(&tick(0.0)), None).unwrap();
        let _ = d2.advance(10.0);
        d2.touch_virtual("Y", Some(&tick(10.0)), None).unwrap();
        assert!(d2.advance(15.0).is_empty());
        assert_eq!(d2.advance(20.0).len(), 1);
    }

    #[test]
    fn td_maxwait_boundary() {
        // exact silent == debounceMs -> due; fireTs = lastTouch + debounceMs
        let mut d = TickDebouncer::new(Some(100.0), Some(0.0), DebounceMode::Virtual);
        d.touch_virtual("T", Some(&tick(50.0)), None).unwrap();
        assert!(d.advance(149.0).is_empty());
        let f = d.advance(150.0);
        assert_eq!(f[0].fire_ts, JsNum::Number(150.0));
        // exact sinceBurst == maxWaitMs -> due; min(dueSilent, dueBurst) picks earlier
        let mut d2 = TickDebouncer::new(Some(500.0), Some(200.0), DebounceMode::Virtual);
        d2.touch_virtual("T", Some(&tick(100.0)), None).unwrap();
        d2.touch_virtual("T", Some(&tick(180.0)), None).unwrap();
        assert!(d2.advance(299.0).is_empty());
        let f2 = d2.advance(300.0); // sinceBurst 200 >= maxWait 200; dueSilent 680; dueBurst 300
        assert_eq!(f2[0].fire_ts, JsNum::Number(300.0));
        // both due equal -> fireTs equal either way
        let mut d3 = TickDebouncer::new(Some(100.0), Some(100.0), DebounceMode::Virtual);
        d3.touch_virtual("T", Some(&tick(0.0)), None).unwrap();
        let f3 = d3.advance(100.0);
        assert_eq!(f3[0].fire_ts, JsNum::Number(100.0));
        // burstStart not reset by later touch, lastTouch is
        let mut d4 = TickDebouncer::new(Some(50.0), Some(100.0), DebounceMode::Virtual);
        d4.touch_virtual("T", Some(&tick(0.0)), None).unwrap();
        d4.touch_virtual("T", Some(&tick(80.0)), None).unwrap();
        let snap = d4.pending_snapshot()[0].1.clone();
        assert_eq!(snap.burst_start, JsNum::Number(0.0));
        assert_eq!(snap.last_touch, Some(JsNum::Number(80.0)));
        let f4 = d4.advance(100.0); // burst gate at 100; dueSilent 130; dueBurst 100 -> 100
        assert_eq!(f4[0].fire_ts, JsNum::Number(100.0));
    }

    #[test]
    fn td_real_mode_with_fake_timer() {
        let mut d = TickDebouncer::new(Some(200.0), Some(1000.0), DebounceMode::Real);
        let mut s = FakeScheduler::at(10_000.0);
        d.touch_real(&mut s, "A", Some(&tick(1.0)), 10_000.0);
        assert_eq!(s.scheduled().len(), 2);
        assert_eq!(s.scheduled()[0].kind, TimerKind::Debounce);
        assert_eq!(s.scheduled()[0].due_ms, 10_200.0);
        assert_eq!(s.scheduled()[1].kind, TimerKind::MaxWait);
        assert_eq!(s.scheduled()[1].due_ms, 11_000.0);
        // second touch at +100 clears debounce timer, sets new due 10300, keeps maxTimer 11000
        s.advance_clock(10_100.0);
        d.touch_real(&mut s, "A", Some(&tick(2.0)), 10_100.0);
        assert_eq!(s.scheduled().len(), 3);
        assert_eq!(s.scheduled()[2].kind, TimerKind::Debounce);
        assert_eq!(s.scheduled()[2].due_ms, 10_300.0);
        assert_eq!(s.cleared().iter().map(|t| t.handle).collect::<Vec<_>>(), vec![s.scheduled()[0].handle]);
        assert_eq!(s.pending().len(), 2);
        s.advance_clock(10_300.0);
        let fired = s.fire_next_due().unwrap();
        assert_eq!(fired.kind, TimerKind::Debounce);
        let ev = d.on_timer_fired(&mut s, &fired).unwrap();
        assert_eq!(ev.tick, Some(tick(2.0))); // latest e.tick
        assert_eq!(ev.fire_ts, JsNum::Number(10_300.0));
        assert_eq!(d.size(), 0);
        assert!(s.pending().is_empty()); // max timer cleared
        assert_eq!(d.stats().fired, 1);
        // clear clears timers
        d.touch_real(&mut s, "B", Some(&tick(5.0)), 10_300.0);
        assert_eq!(s.pending().len(), 2);
        d.clear_with_scheduler(&mut s, "B");
        assert!(s.pending().is_empty());
        assert_eq!(d.size(), 0);
        // clearAll across tokens
        d.touch_real(&mut s, "X", None, 10_300.0);
        d.touch_real(&mut s, "Y", None, 10_300.0);
        assert_eq!(s.pending().len(), 4);
        d.clear_all_with_scheduler(&mut s);
        assert!(s.pending().is_empty());
        assert_eq!(d.size(), 0);
        // same-due debounce first (seq order), max timer cancelled on fire
        let mut d2 = TickDebouncer::new(Some(100.0), Some(100.0), DebounceMode::Real);
        let mut s2 = FakeScheduler::at(0.0);
        d2.touch_real(&mut s2, "T", Some(&tick(0.0)), 0.0);
        s2.advance_clock(100.0);
        let f0 = s2.fire_next_due().unwrap();
        assert_eq!(f0.kind, TimerKind::Debounce);
        let ev2 = d2.on_timer_fired(&mut s2, &f0).unwrap();
        assert_eq!(ev2.fire_ts, JsNum::Number(100.0));
        assert!(s2.fire_next_due().is_none());
        assert_eq!(d2.stats().fired, 1);
    }
    #[test]
    fn td_block_clock_integration_sats_shape() {
        // sats shape: block 1000 has 3 ticks at vt=S; block 1001 at S+450; block 1002 at S+1000.
        const S: f64 = 1_700_000_000_000.0;
        let tick = |blk: i64, ts: f64, vt: f64| -> Value {
            json!({"block_number": blk, "timestamp": ts, "vt": vt})
        };
        let ticks = vec![
            (tick(1000, S, S), S),
            (tick(1000, S, S), S),
            (tick(1000, S, S), S),
            (tick(1001, S, S + 450.0), S + 450.0),
            (tick(1002, S + 1000.0, S + 1000.0), S + 1000.0),
        ];
        let run = |debounce: f64| -> Vec<(f64, i64)> {
            let mut d = TickDebouncer::new(Some(debounce), Some(1000.0), DebounceMode::Virtual);
            let mut fires: Vec<(f64, i64)> = Vec::new();
            // emitted fire records carry token/tick/fireTs; we record them as events
            let mut all: Vec<TickFireEvent> = Vec::new();
            for (t, vt) in &ticks {
                all.extend(d.advance(*vt));
                d.touch_virtual("0xsats", Some(t), Some(&JsNum::Number(*vt))).unwrap();
            }
            all.extend(d.advance(S + 1000.0 + 10.0 * 60.0 * 1000.0)); // tail drain
            for ev in all {
                fires.push((
                    ev.fire_ts.to_number(),
                    ev.tick.as_ref().unwrap()["block_number"].as_i64().unwrap(),
                ));
            }
            fires
        };
        // debounce 200 -> per-block evaluation: 3 fires at S+200 (block1000), S+650 (block1001), S+1200 (block1002)
        let f200 = run(200.0);
        assert_eq!(
            f200,
            vec![(S + 200.0, 1000), (S + 650.0, 1001), (S + 1200.0, 1002)]
        );
        // debounce 600 > block interval -> cross-block merge: first fire at min(450+600, 0+1000)=1000
        let f600 = run(600.0);
        assert_eq!(f600.len(), 2);
        assert_eq!(f600[0], (S + 1000.0, 1001));
        assert_eq!(f600[1], (S + 1600.0, 1002));
    }
    #[test]
    fn td_tail_drain() {
        let mut d = TickDebouncer::new(Some(200.0), Some(1000.0), DebounceMode::Virtual);
        let last_tick_ts = 60000.0;
        d.touch_virtual("0xa", Some(&tick(last_tick_ts)), None).unwrap();
        let f = d.advance(last_tick_ts + 10.0 * 60.0 * 1000.0);
        assert_eq!(f.len(), 1);
        assert_eq!(f[0].fire_ts, JsNum::Number(60200.0));
        assert_eq!(f[0].tick.as_ref().unwrap()["timestamp"].as_f64(), Some(60000.0));
        assert_eq!(d.size(), 0);
    }

    #[test]
    fn td_virtual_tick_null_throws() {
        let mut d = TickDebouncer::new(Some(200.0), Some(0.0), DebounceMode::Virtual);
        let e = d.touch_virtual("T", None, None).unwrap_err();
        assert_eq!(e.to_string(), "Cannot read properties of null (reading 'timestamp')");
        assert_eq!(e.js_name(), "TypeError");
        // touchTs=null bypasses tick.timestamp read -> no throw
        let mut d2 = TickDebouncer::new(Some(200.0), Some(0.0), DebounceMode::Virtual);
        assert!(d2.touch_virtual("T", None, Some(&JsNum::Null)).unwrap().is_empty());
        assert_eq!(d2.pending_snapshot()[0].1.tick, None);
    }
    #[test]
    fn td_ctor_value_adapter_null_undefined_type_errors() {
        // JS has no `= {}` default: no arg / explicit undefined -> same TypeError;
        // null -> 'object null' wording (Node 23.4 verbatim).
        let u = json!({"$jsUndefined": true});
        for opts in [None, Some(&u)] {
            let err = TickDebouncer::from_opts_value(opts).unwrap_err();
            assert_eq!(err.js_name(), "TypeError");
            assert_eq!(
                err.to_string(),
                "Cannot destructure property 'debounceMs' of 'undefined' as it is undefined."
            );
        }
        let err = TickDebouncer::from_opts_value(Some(&json!(null))).unwrap_err();
        assert_eq!(err.js_name(), "TypeError");
        assert_eq!(
            err.to_string(),
            "Cannot destructure property 'debounceMs' of 'object null' as it is null."
        );
        // Primitive/array opts box with undefined properties -> defaults (no throw)
        for v in [json!(5), json!("x"), json!(true), json!([])] {
            let d = TickDebouncer::from_opts_value(Some(&v)).unwrap();
            assert_eq!(d.mode(), DebounceMode::Real);
        }
        // Empty object is valid (defaults: debounce/maxWait undefined -> real mode)
        let d = TickDebouncer::from_opts_value(Some(&json!({}))).unwrap();
        assert_eq!(d.mode(), DebounceMode::Real);
    }
    #[test]
    fn td_undefined_tick_distinct_from_null() {
        let undef = json!({"$jsUndefined": true});
        // virtual immediate: undefined tick TypeError message says undefined
        let mut d0 = TickDebouncer::new(Some(0.0), Some(0.0), DebounceMode::Virtual);
        let e = d0.touch_virtual("T", Some(&undef), None).unwrap_err();
        assert_eq!(
            e.to_string(),
            "Cannot read properties of undefined (reading 'timestamp')"
        );
        // real stores/snapshots/emits tick as $jsUndefined (not null)
        let mut dr = TickDebouncer::new(Some(100.0), Some(0.0), DebounceMode::Real);
        let mut s = FakeScheduler::at(0.0);
        dr.touch_real(&mut s, "T", Some(&undef), 0.0);
        let snap = dr.pending_snapshot();
        assert_eq!(snap[0].1.tick, Some(json!({"$jsUndefined": true})));
        s.advance_clock(100.0);
        let fired = s.fire_next_due().unwrap();
        let ev = dr.on_timer_fired(&mut s, &fired).unwrap();
        assert_eq!(ev.tick, Some(json!({"$jsUndefined": true})));
        // virtual with touchTs=null does not read tick.timestamp; entry keeps undefined
        let mut dv = TickDebouncer::new(Some(100.0), Some(0.0), DebounceMode::Virtual);
        dv.touch_virtual("T", Some(&undef), Some(&JsNum::Null)).unwrap();
        let snap_v = dv.pending_snapshot();
        assert_eq!(snap_v[0].1.tick, Some(json!({"$jsUndefined": true})));
        assert_eq!(snap_v[0].1.burst_start, JsNum::Null);
    }
}
