//! `core/BuySignalThrottle.js` — T110 buy-signal emission throttle.
//!
//! Per-token emission cap + dual cooldown gates (time + tick count), check order
//! cap -> time -> ticks -> record. Blocked admissions never record state/counters
//! beyond the drop counter. `unanchor` retracts only the most recent emission's
//! cooldown anchor within [lastFireAt, lastFireAt + 2000] ms.

use crate::js;
use crate::ordered::OrderedMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdmitResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub fire_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub reason: Option<String>,
}

impl AdmitResult {
    pub fn allowed(fire_count: u64) -> Self {
        Self {
            ok: true,
            fire_count: Some(fire_count),
            reason: None,
        }
    }

    pub fn blocked(reason: String) -> Self {
        Self {
            ok: false,
            fire_count: None,
            reason: Some(reason),
        }
    }
}

#[derive(Debug, Clone)]
struct BstState {
    /// None represents JS `-Infinity`.
    last_fire_at: Option<f64>,
    /// None represents JS `-Infinity`.
    last_fire_ticks: Option<f64>,
    fire_count: u64,
    /// None = JS property `undefined` (missing/deleted);
    /// Some(None) = JS `prevFireAt = -Infinity`; Some(Some(x)) = x.
    prev_fire_at: Option<Option<f64>>,
    prev_fire_ticks: Option<Option<f64>>,
}

impl BstState {
    fn fresh() -> Self {
        Self {
            last_fire_at: None,
            last_fire_ticks: None,
            fire_count: 0,
            prev_fire_at: None,
            prev_fire_ticks: None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct BuySignalThrottle {
    cooldown_ms: f64,
    max_per_token: f64,
    cooldown_ticks: f64,
    states: OrderedMap<BstState>,
    pub cooldown_dropped: u64,
    pub tick_dropped: u64,
    pub cap_dropped: u64,
}

fn normalize_param(v: Option<f64>, default: f64) -> f64 {
    match v {
        Some(x) if x.is_finite() => js::js_math_max(0.0, js::js_math_floor(x)),
        _ => default,
    }
}

fn normalize_param_value(v: Option<&Value>, default: f64) -> f64 {
    // Number.isFinite is strict: only JSON numbers (or decoded $jsNumber) count.
    let n = match v {
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::Object(m)) if m.len() == 1 && m.contains_key("$jsNumber") => {
            js::decode_js_number_encoding(v.unwrap())
        }
        _ => None,
    };
    normalize_param(n, default)
}

impl Default for BuySignalThrottle {
    fn default() -> Self {
        Self::new(None, None, None)
    }
}

impl BuySignalThrottle {
    /// Positional JS constructor (`undefined` = None). Defaults: 3000 / 5 / 0.
    pub fn new(
        cooldown_ms: Option<f64>,
        max_per_token: Option<f64>,
        cooldown_ticks: Option<f64>,
    ) -> Self {
        Self {
            cooldown_ms: normalize_param(cooldown_ms, 3000.0),
            max_per_token: normalize_param(max_per_token, 5.0),
            cooldown_ticks: normalize_param(cooldown_ticks, 0.0),
            states: OrderedMap::new(),
            cooldown_dropped: 0,
            tick_dropped: 0,
            cap_dropped: 0,
        }
    }

    /// Value adapter for arbitrary JS positional args (strings/null/bool/NaN/Infinity
    /// are non-finite per `Number.isFinite` -> defaults; numbers floor/clamp).
    pub fn from_values(
        cooldown_ms: Option<&Value>,
        max_per_token: Option<&Value>,
        cooldown_ticks: Option<&Value>,
    ) -> Self {
        Self {
            cooldown_ms: normalize_param_value(cooldown_ms, 3000.0),
            max_per_token: normalize_param_value(max_per_token, 5.0),
            cooldown_ticks: normalize_param_value(cooldown_ticks, 0.0),
            states: OrderedMap::new(),
            cooldown_dropped: 0,
            tick_dropped: 0,
            cap_dropped: 0,
        }
    }

    pub fn cooldown_ms(&self) -> f64 {
        self.cooldown_ms
    }

    pub fn max_per_token(&self) -> f64 {
        self.max_per_token
    }

    pub fn cooldown_ticks(&self) -> f64 {
        self.cooldown_ticks
    }

    pub fn size(&self) -> usize {
        self.states.len()
    }

    /// Admission check + accounting in one call (JS `admit(token, now, tickCount?)`).
    pub fn admit(&mut self, token: &str, now: f64, tick_count: Option<f64>) -> AdmitResult {
        let st = self
            .states
            .get(token)
            .cloned()
            .unwrap_or_else(BstState::fresh);
        // 1. Emission cap.
        if self.max_per_token > 0.0 && (st.fire_count as f64) >= self.max_per_token {
            self.cap_dropped += 1;
            return AdmitResult::blocked(format!(
                "买信号次数上限（已发 {}/{}）",
                js::js_number_to_string(st.fire_count as f64),
                js::js_number_to_string(self.max_per_token)
            ));
        }
        // 2. Time cooldown.
        let last_at = st.last_fire_at.unwrap_or(f64::NEG_INFINITY);
        if self.cooldown_ms > 0.0 && now - last_at < self.cooldown_ms {
            self.cooldown_dropped += 1;
            let wait = js::js_math_max(0.0, js::js_math_round(now - last_at));
            return AdmitResult::blocked(format!(
                "买信号冷却中（距上次发射 {}ms < {}ms）",
                js::js_number_to_string(wait),
                js::js_number_to_string(self.cooldown_ms)
            ));
        }
        // 3. Tick cooldown (non-finite tickCount -> fail-open skip, no drop count).
        let tc_finite = tick_count.map_or(false, |x| x.is_finite());
        let last_ticks = st.last_fire_ticks.unwrap_or(f64::NEG_INFINITY);
        if self.cooldown_ticks > 0.0 && tc_finite {
            let tc = tick_count.unwrap();
            if tc - last_ticks < self.cooldown_ticks {
                self.tick_dropped += 1;
                let diff = js::js_math_max(0.0, js::js_math_round(tc - last_ticks));
                return AdmitResult::blocked(format!(
                    "买信号冷却中（距上次发射仅 {} ticks < {}）",
                    js::js_number_to_string(diff),
                    js::js_number_to_string(self.cooldown_ticks)
                ));
            }
        }
        // 4. Success: save previous anchors (for unanchor), record current.
        let mut st = st;
        st.prev_fire_at = Some(st.last_fire_at);
        st.prev_fire_ticks = Some(st.last_fire_ticks);
        st.last_fire_at = Some(now);
        if tc_finite {
            st.last_fire_ticks = tick_count;
        }
        st.fire_count += 1;
        let count = st.fire_count;
        self.states.insert(token.to_string(), st);
        AdmitResult::allowed(count)
    }

    /// Retract only the most recent emission anchor.
    pub fn unanchor(&mut self, token: &str, emission_ms: f64) -> bool {
        // typeof emissionMs !== 'number' || !Number.isFinite(emissionMs)
        if !emission_ms.is_finite() {
            return false;
        }
        let Some(st) = self.states.get_mut(token) else {
            return false;
        };
        if st.fire_count == 0 || st.prev_fire_at.is_none() {
            return false;
        }
        let last_at = st.last_fire_at.unwrap_or(f64::NEG_INFINITY);
        if last_at > emission_ms || emission_ms - last_at > 2000.0 {
            return false;
        }
        st.last_fire_at = st.prev_fire_at.take().unwrap();
        st.last_fire_ticks = st.prev_fire_ticks.take().unwrap();
        true
    }

    /// Value adapter preserving JS `typeof emissionMs === 'number'` strictness:
    /// strings/bools/null are not numbers -> false.
    pub fn unanchor_value(&mut self, token: &str, emission_ms: &Value) -> bool {
        let n = match emission_ms {
            Value::Number(n) => n.as_f64(),
            Value::Object(m) if m.len() == 1 && m.contains_key("$jsNumber") => {
                js::decode_js_number_encoding(emission_ms)
            }
            _ => None,
        };
        match n {
            Some(x) if x.is_finite() => self.unanchor(token, x),
            _ => false,
        }
    }

    /// Clear per-token states; observation counters are retained (JS semantics).
    pub fn clear(&mut self) {
        self.states.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn bst_defaults_clamp_and_getters() {
        let t = BuySignalThrottle::new(None, None, None);
        assert_eq!((t.cooldown_ms(), t.max_per_token(), t.cooldown_ticks()), (3000.0, 5.0, 0.0));
        let t2 = BuySignalThrottle::new(Some(f64::NAN), Some(f64::INFINITY), None);
        assert_eq!((t2.cooldown_ms(), t2.max_per_token(), t2.cooldown_ticks()), (3000.0, 5.0, 0.0));
        let t3 = BuySignalThrottle::new(Some(-1.0), Some(0.0), Some(0.0));
        assert_eq!((t3.cooldown_ms(), t3.max_per_token(), t3.cooldown_ticks()), (0.0, 0.0, 0.0));
        let t4 = BuySignalThrottle::new(Some(0.9), Some(2.9), Some(3.9));
        assert_eq!((t4.cooldown_ms(), t4.max_per_token(), t4.cooldown_ticks()), (0.0, 2.0, 3.0));
        let t5 = BuySignalThrottle::new(Some(-0.5), Some(-0.5), Some(-0.5));
        assert_eq!((t5.cooldown_ms(), t5.max_per_token(), t5.cooldown_ticks()), (0.0, 0.0, 0.0));
        // Value adapter: strings/null/true/NaN/Infinity/undefined -> defaults
        assert_eq!(
            BuySignalThrottle::from_values(Some(&json!("3000")), Some(&json!(null)), None).cooldown_ms(),
            3000.0
        );
        assert_eq!(
            BuySignalThrottle::from_values(Some(&json!("3000")), Some(&json!(true)), Some(&json!({"$jsNumber": "NaN"}))).max_per_token(),
            5.0
        );
        assert_eq!(
            BuySignalThrottle::from_values(
                Some(&json!({"$jsNumber": "Infinity"})),
                Some(&json!({"$jsUndefined": true})),
                Some(&json!({"$jsNumber": "NaN"}))
            )
            .cooldown_ticks(),
            0.0
        );
        assert_eq!(
            BuySignalThrottle::from_values(Some(&json!(0.9)), Some(&json!(2.9)), Some(&json!(3.9))).cooldown_ticks(),
            3.0
        );
        assert_eq!(BuySignalThrottle::default().cooldown_ms(), 3000.0);
    }

    #[test]
    fn bst_cooldown_half_open_boundary() {
        let mut t = BuySignalThrottle::new(Some(3000.0), Some(5.0), Some(0.0));
        assert_eq!(t.admit("0xa", 1_000_000.0, None), AdmitResult::allowed(1));
        assert_eq!(t.admit("0xa", 1_002_999.0, None).ok, false);
        assert_eq!(t.admit("0xa", 1_003_000.0, None), AdmitResult::allowed(2));
        assert_eq!(t.admit("0xa", 1_003_001.0, None).ok, false);
        assert_eq!(t.cooldown_dropped, 2);
        // first offer passes (anchor -Infinity)
        let mut t2 = BuySignalThrottle::new(Some(3000.0), Some(5.0), None);
        assert_eq!(t2.admit("x", 0.0, None), AdmitResult::allowed(1));
    }

    #[test]
    fn bst_blocked_does_not_record() {
        let mut t = BuySignalThrottle::new(Some(3000.0), Some(5.0), None);
        t.admit("0xa", 1000.0, None);
        t.admit("0xa", 1500.0, None);
        t.admit("0xa", 2500.0, None);
        assert_eq!(t.admit("0xa", 3500.0, None).ok, false); // 2500 < 3000 from 1000
        assert_eq!(t.admit("0xa", 4000.0, None), AdmitResult::allowed(2));
    }

    #[test]
    fn bst_cap_and_clear_keeps_counters() {
        let mut t = BuySignalThrottle::new(Some(0.0), Some(5.0), None);
        let mut last = 0;
        for i in 0..5 {
            let r = t.admit("0xb", i as f64, None);
            last = r.fire_count.unwrap();
        }
        assert_eq!(last, 5);
        assert_eq!(t.admit("0xb", 9999.0, None).ok, false);
        assert_eq!(t.admit("0xb", 99999.0, None).ok, false);
        assert_eq!(t.cap_dropped, 2);
        // disabled both 0/0
        let mut t4 = BuySignalThrottle::new(Some(0.0), Some(0.0), None);
        for i in 0..20 {
            assert!(t4.admit("0xc", i as f64, None).ok);
        }
        // negative cooldown -> disabled
        let mut t4b = BuySignalThrottle::new(Some(-1.0), Some(5.0), None);
        assert!(t4b.admit("0xd", 1.0, None).ok && t4b.admit("0xd", 1.0, None).ok);
        // token isolation + blocked token no state
        let mut t6 = BuySignalThrottle::new(Some(3000.0), Some(5.0), None);
        t6.admit("0xf1", 1000.0, None);
        assert!(t6.admit("0xf2", 1000.0, None).ok);
        assert_eq!(t6.size(), 2);
        let mut t7 = BuySignalThrottle::new(Some(3000.0), Some(5.0), None);
        t7.admit("a", 1000.0, None);
        let _ = t7.admit("b", 1000.0, None); // passes creates b
        let mut t8 = BuySignalThrottle::new(Some(3000.0), Some(5.0), Some(10.0));
        t8.admit("a", 0.0, Some(0.0));
        assert!(!t8.admit("a", 0.0, Some(1.0)).ok); // tick gate blocks same token
        assert_eq!(t8.size(), 1); // blocked admission keeps size/state only
        // clear resets states but keeps counters
        let cd = t.cooldown_dropped;
        let capd = t.cap_dropped;
        t.clear();
        assert_eq!(t.size(), 0);
        assert_eq!(t.cooldown_dropped, cd);
        assert_eq!(t.cap_dropped, capd);
        assert_eq!(t.admit("0xb", 100000.0, None), AdmitResult::allowed(1));
        assert_eq!(t.size(), 1);
    }

    #[test]
    fn bst_tick_gate_and_missing_tickcount_fail_open() {
        let mut t = BuySignalThrottle::new(Some(3000.0), Some(0.0), Some(10.0));
        assert_eq!(t.admit("0xa", 0.0, Some(100.0)), AdmitResult::allowed(1));
        assert_eq!(t.admit("0xa", 4000.0, Some(105.0)).ok, false); // time ok, tick not
        assert_eq!(t.admit("0xa", 2000.0, Some(200.0)).ok, false); // tick ok, time not
        assert_eq!(t.admit("0xa", 3000.0, Some(110.0)), AdmitResult::allowed(2));
        assert_eq!((t.tick_dropped, t.cooldown_dropped), (1, 1));
        // tick half-open boundaries
        let mut t2 = BuySignalThrottle::new(Some(0.0), Some(0.0), Some(10.0));
        t2.admit("0xb", 0.0, Some(100.0));
        assert_eq!(t2.admit("0xb", 999999.0, Some(109.0)).ok, false);
        assert_eq!(t2.admit("0xb", 999999.0, Some(110.0)), AdmitResult::allowed(2));
        // blocked does not record tick anchor
        let mut t3 = BuySignalThrottle::new(Some(0.0), Some(0.0), Some(10.0));
        t3.admit("0xc", 0.0, Some(100.0));
        t3.admit("0xc", 500.0, Some(105.0));
        t3.admit("0xc", 6000.0, Some(108.0));
        assert_eq!(t3.admit("0xc", 6000.0, Some(110.0)), AdmitResult::allowed(2));
        // first emission tc=0 passes (-inf anchor)
        assert_eq!(BuySignalThrottle::new(Some(0.0), Some(0.0), Some(10.0)).admit("0xd", 0.0, Some(0.0)), AdmitResult::allowed(1));
        // missing/NaN/Infinity skip fail-open without tickDropped
        let mut t5 = BuySignalThrottle::new(Some(0.0), Some(0.0), Some(10.0));
        t5.admit("0xe", 0.0, Some(100.0));
        assert!(t5.admit("0xe", 1.0, None).ok);
        assert!(t5.admit("0xe", 2.0, Some(f64::NAN)).ok);
        assert!(t5.admit("0xe", 3.0, Some(f64::INFINITY)).ok);
        assert_eq!(t5.tick_dropped, 0);
        // cooldownTicks=0 disabled: same/unordered tc allowed
        let mut t6 = BuySignalThrottle::new(Some(0.0), Some(0.0), Some(0.0));
        t6.admit("0xf", 0.0, Some(100.0));
        assert!(t6.admit("0xf", 1.0, Some(100.0)).ok);
        assert!(t6.admit("0xf", 2.0, Some(50.0)).ok);
    }

    #[test]
    fn bst_reason_strings_exact() {
        let mut t = BuySignalThrottle::new(Some(3000.0), Some(2.0), Some(10.0));
        t.admit("x", 1000.0, Some(100.0));
        let r = t.admit("x", 1000.4, Some(105.0));
        assert_eq!(
            r.reason.as_deref(),
            Some("买信号冷却中（距上次发射 0ms < 3000ms）")
        );
        let r2 = t.admit("x", 1001.0, Some(105.0));
        assert_eq!(
            r2.reason.as_deref(),
            Some("买信号冷却中（距上次发射 1ms < 3000ms）")
        );
        // time ok but tick gate fails
        let r3 = t.admit("x", 4000.0, Some(105.0));
        assert_eq!(
            r3.reason.as_deref(),
            Some("买信号冷却中（距上次发射仅 5 ticks < 10）")
        );
        // cap reason exact
        t.admit("x", 4000.0, Some(110.0)); // fireCount 2
        let r4 = t.admit("x", 99999.0, Some(999.0));
        assert_eq!(r4.reason.as_deref(), Some("买信号次数上限（已发 2/2）"));
        // JSON shapes: ok true no reason; ok false no fireCount
        assert_eq!(serde_json::to_value(AdmitResult::allowed(1)).unwrap(), json!({"ok": true, "fireCount": 1}));
        assert_eq!(serde_json::to_value(r4).unwrap(), json!({"ok": false, "reason": "买信号次数上限（已发 2/2）"}));
    }

    #[test]
    fn bst_unanchor_rules_and_edge_window() {
        let mut t = BuySignalThrottle::new(Some(3000.0), Some(5.0), None);
        assert!(!t.unanchor("none", 1000.0));
        t.admit("x", 1000.0, None);
        // emission earlier than anchor rejected
        assert!(!t.unanchor("x", 999.0));
        // diff 2001 rejected
        assert!(!t.unanchor("x", 3001.0));
        // non-finite rejected
        assert!(!t.unanchor("x", f64::NAN));
        assert!(!t.unanchor("x", f64::INFINITY));
        // anchor unchanged -> cooldown still blocks; full window passes
        assert!(!t.admit("x", 2500.0, None).ok);
        assert!(t.admit("x", 4000.0, None).ok);
        // diff 2000 allowed; restores prev anchor; fireCount unchanged
        let mut t2 = BuySignalThrottle::new(Some(3000.0), Some(5.0), None);
        assert_eq!(t2.admit("x", 1000.0, None), AdmitResult::allowed(1));
        assert!(t2.unanchor("x", 3000.0)); // diff exactly 2000
        // restored -inf anchor + fireCount stays 1 -> next admit immediately allowed fireCount 2
        assert_eq!(t2.admit("x", 1001.0, None), AdmitResult::allowed(2));
        // multiple admits: only latest retractable
        let mut t3 = BuySignalThrottle::new(Some(3000.0), Some(5.0), None);
        t3.admit("x", 0.0, None);
        t3.admit("x", 3000.0, None);
        assert!(t3.unanchor("x", 3000.0)); // restores anchor to 0
        assert!(!t3.unanchor("x", 0.0)); // prev deleted
        // after restoring to 0, admit at 1000 blocked (<3000 from 0)
        assert!(!t3.admit("x", 1000.0, None).ok);
        assert!(t3.admit("x", 3000.0, None).ok);
        // undo first emission -> anchor -Infinity, next admit immediately allowed; prev becomes Some(None)
        let mut t4 = BuySignalThrottle::new(Some(3000.0), Some(5.0), None);
        t4.admit("x", 1000.0, None);
        assert!(t4.unanchor("x", 1000.0));
        assert!(!t4.unanchor("x", 1000.0)); // prev missing
        assert_eq!(t4.admit("x", 1001.0, None), AdmitResult::allowed(2));
        assert!(!t4.admit("x", 1002.0, None).ok);
        assert_eq!(t4.admit("x", 4001.0, None), AdmitResult::allowed(3));
    }

    #[test]
    fn bst_unanchor_entry_premise_oracle() {
        // J1
        let mut t = BuySignalThrottle::new(Some(3000.0), Some(5.0), Some(0.0));
        assert_eq!(t.admit("ADDR", 1000.0, None), AdmitResult::allowed(1));
        assert!(t.unanchor("ADDR", 1000.0));
        assert_eq!(t.admit("ADDR", 1500.0, None), AdmitResult::allowed(2));
        assert!(!t.admit("ADDR", 2000.0, None).ok);
        assert!(!t.unanchor("ADDR", 1000.0));
        let mut c = BuySignalThrottle::new(Some(3000.0), Some(2.0), Some(0.0));
        assert_eq!(c.admit("ADDR", 0.0, None), AdmitResult::allowed(1));
        assert!(c.unanchor("ADDR", 0.0));
        assert_eq!(c.admit("ADDR", 1.0, None), AdmitResult::allowed(2));
        assert!(!c.admit("ADDR", 99999.0, None).ok);
        // J2
        let mut bad = BuySignalThrottle::new(Some(3000.0), Some(5.0), Some(0.0));
        bad.admit("ADDR", 1000.0, None);
        let r = bad.admit("ADDR", 1600.0, None);
        assert!(!r.ok);
        assert!(r.reason.unwrap().contains("冷却中"));
        let mut good = BuySignalThrottle::new(Some(3000.0), Some(5.0), Some(0.0));
        good.admit("ADDR", 1000.0, None);
        good.unanchor("ADDR", 1000.0);
        assert!(good.admit("ADDR", 1600.0, None).ok);
        // J2b
        let mut t = BuySignalThrottle::new(Some(3000.0), Some(5.0), Some(0.0));
        assert!(!t.unanchor("0xnone", 1000.0));
        t.admit("ADDR", 1000.0, None);
        assert!(!t.unanchor("ADDR", 999.0));
        assert!(!t.unanchor("ADDR", 3001.0));
        assert!(!t.unanchor("ADDR", f64::NAN));
        assert!(!t.unanchor_value("ADDR", &json!({"$jsUndefined": true})));
        assert!(!t.unanchor_value("ADDR", &json!("1000")));
        assert!(!t.admit("ADDR", 2500.0, None).ok);
        assert!(t.admit("ADDR", 4000.0, None).ok);
    }
}
