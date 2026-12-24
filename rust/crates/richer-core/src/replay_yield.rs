//! `core/replay-yield.js` — replay main-loop event-loop yield observation (T253).
//!
//! Rust single-threaded replay has no microtask starvation, so no real yielding
//! happens; this module preserves the slice decision + observation statistics with
//! two-phase `tick`/`complete` semantics (gap measured at request time, anchor
//! advanced at completion time).

use crate::error::{RicherError, RicherResult};
use crate::js;
use crate::time::TimeMs;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;

pub const REPLAY_YIELD_SLICE_MS: f64 = 8.0;

#[derive(Debug, Clone, PartialEq)]
pub struct ReplayYieldStats {
    pub slice_ms: f64,
    pub yields: u64,
    pub max_gap_ms: f64,
}

impl Serialize for ReplayYieldStats {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeMap;
        let mut map = serializer.serialize_map(Some(3))?;
        map.serialize_entry("sliceMs", &js::encode_number_value(self.slice_ms))?;
        map.serialize_entry("yields", &self.yields)?;
        map.serialize_entry("maxGapMs", &js::encode_number_value(self.max_gap_ms))?;
        map.end()
    }
}

impl<'de> Deserialize<'de> for ReplayYieldStats {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        use serde::de::Error;
        let v = Value::deserialize(deserializer)?;
        let get_num = |k: &str| -> Result<f64, D::Error> {
            v.get(k)
                .map(js::js_number_parse)
                .ok_or_else(|| D::Error::custom(format!("缺少 {k}")))
        };
        let slice_ms = get_num("sliceMs")?;
        let max_gap_ms = get_num("maxGapMs")?;
        let yields = v
            .get("yields")
            .and_then(Value::as_u64)
            .ok_or_else(|| D::Error::custom("缺少 yields"))?;
        Ok(Self {
            slice_ms,
            yields,
            max_gap_ms,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PendingYield {
    pub gap_ms: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ReplayYielder {
    slice_ms: f64,
    last_yield_ms: Option<f64>,
    yields: u64,
    max_gap_ms: f64,
}

impl ReplayYielder {
    /// `slice_ms: None` = JS `undefined` -> default 8.0; invalid (non-finite or
    /// `<= 0`) -> Err with the verbatim JS message.
    pub fn new(slice_ms: Option<f64>) -> RicherResult<Self> {
        let v = slice_ms.unwrap_or(REPLAY_YIELD_SLICE_MS);
        if !(v.is_finite() && v > 0.0) {
            return Err(RicherError::Js(format!(
                "createReplayYielder: sliceMs 须为正数（收到 {}）",
                js::js_number_to_string(v)
            )));
        }
        Ok(Self {
            slice_ms: v,
            last_yield_ms: None,
            yields: 0,
            max_gap_ms: 0.0,
        })
    }

    /// JS-shaped opts adapter: `createReplayYielder({ sliceMs = 8 } = {})`.
    /// `Number.isFinite` strictness: only finite numbers (or `$jsNumber` finite)
    /// pass; strings/bools/null/non-finite throw. Missing/undefined -> default 8.
    pub fn from_value(opts: Option<&Value>) -> RicherResult<Self> {
        let raw = match opts {
            None => return Self::new(None),
            Some(Value::Object(m)) => match m.get("sliceMs") {
                None => return Self::new(None),
                Some(v) if js::is_js_undefined(v) => return Self::new(None),
                Some(v) => v,
            },
            Some(Value::Null) => {
                return Err(RicherError::JsTypeError(
                    "Cannot read properties of null (reading 'sliceMs')".to_string(),
                ));
            }
            Some(_) => return Self::new(None),
        };
        let num = match raw {
            Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
            Value::Object(m) if m.len() == 1 && m.contains_key("$jsNumber") => {
                js::decode_js_number_encoding(raw).unwrap_or(f64::NAN)
            }
            Value::Object(m) if js::is_js_undefined(raw) => {
                let _ = m;
                return Self::new(None);
            }
            other => {
                return Err(RicherError::Js(format!(
                    "createReplayYielder: sliceMs 须为正数（收到 {}）",
                    js::js_to_string_value(other)
                )))
            }
        };
        if !(num.is_finite() && num > 0.0) {
            return Err(RicherError::Js(format!(
                "createReplayYielder: sliceMs 须为正数（收到 {}）",
                js::js_to_string_value(raw)
            )));
        }
        Self::new(Some(num))
    }

    pub fn slice_ms(&self) -> f64 {
        self.slice_ms
    }

    /// Main-loop top-of-tick call. Returns `Some(gap)` when the slice elapsed
    /// (JS would yield); does not advance the anchor or counts until `complete`.
    pub fn tick(&mut self, now_ms: TimeMs) -> Option<PendingYield> {
        let t = now_ms;
        if let Some(last) = self.last_yield_ms {
            if t - last < self.slice_ms {
                return None;
            }
        }
        let gap_ms = match self.last_yield_ms {
            None => 0.0,
            Some(last) => t - last,
        };
        Some(PendingYield { gap_ms })
    }

    /// Completion callback: anchor = completion time; increment yields; update
    /// maxGap from the request-time gap.
    pub fn complete(&mut self, pending: PendingYield, completion_now_ms: TimeMs) {
        self.last_yield_ms = Some(completion_now_ms);
        self.yields += 1;
        if pending.gap_ms > self.max_gap_ms {
            self.max_gap_ms = pending.gap_ms;
        }
    }

    /// Convenience for callers that complete at the same instant.
    pub fn maybe_yield(&mut self, now_ms: TimeMs) -> bool {
        if let Some(p) = self.tick(now_ms) {
            self.complete(p, now_ms);
            true
        } else {
            false
        }
    }

    pub fn stats(&self) -> ReplayYieldStats {
        ReplayYieldStats {
            slice_ms: self.slice_ms,
            yields: self.yields,
            max_gap_ms: self.max_gap_ms,
        }
    }

    /// Finish log tail metric: `事件循环让出=N次(最长占用Xms)`.
    pub fn format_yield_log(&self) -> String {
        format_yield_log(&self.stats())
    }
}

pub fn format_yield_log(stats: &ReplayYieldStats) -> String {
    format!(
        "事件循环让出={}次(最长占用{}ms)",
        js::js_number_to_string(stats.yields as f64),
        js::js_number_to_string(stats.max_gap_ms)
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn replay_yield_validation() {
        assert_eq!(REPLAY_YIELD_SLICE_MS, 8.0);
        assert_eq!(ReplayYielder::new(None).unwrap().stats().slice_ms, 8.0);
        assert_eq!(ReplayYielder::new(Some(2.5)).unwrap().stats().slice_ms, 2.5);
        for bad in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            let err = ReplayYielder::new(Some(bad)).unwrap_err();
            assert!(err.to_string().starts_with("createReplayYielder: sliceMs 须为正数（收到 "));
        }
        assert_eq!(
            ReplayYielder::new(Some(0.0)).unwrap_err().to_string(),
            "createReplayYielder: sliceMs 须为正数（收到 0）"
        );
        assert_eq!(
            ReplayYielder::new(Some(f64::NAN)).unwrap_err().to_string(),
            "createReplayYielder: sliceMs 须为正数（收到 NaN）"
        );
        // Value adapter: string '8', null -> error; missing/undefined -> default; $jsNumber NaN -> error
        assert_eq!(
            ReplayYielder::from_value(Some(&json!({"sliceMs": "8"}))).unwrap_err().to_string(),
            "createReplayYielder: sliceMs 须为正数（收到 8）"
        );
        assert_eq!(
            ReplayYielder::from_value(Some(&json!({"sliceMs": null}))).unwrap_err().to_string(),
            "createReplayYielder: sliceMs 须为正数（收到 null）"
        );
        assert_eq!(
            ReplayYielder::from_value(Some(&json!({"sliceMs": {"$jsNumber": "Infinity"}}))).unwrap_err().to_string(),
            "createReplayYielder: sliceMs 须为正数（收到 Infinity）"
        );
        assert_eq!(ReplayYielder::from_value(Some(&json!({}))).unwrap().stats().slice_ms, 8.0);
        assert_eq!(
            ReplayYielder::from_value(Some(&json!({"sliceMs": {"$jsUndefined": true}}))).unwrap().stats().slice_ms,
            8.0
        );
        assert_eq!(ReplayYielder::from_value(None).unwrap().stats().slice_ms, 8.0);
    }

    #[test]
    fn replay_yield_first_and_slice_boundaries() {
        let mut y = ReplayYielder::new(Some(8.0)).unwrap();
        // First tick always yields, independent of now.
        let p1 = y.tick(1000.0).unwrap();
        assert_eq!(p1.gap_ms, 0.0);
        assert_eq!(y.stats().yields, 0); // not completed yet
        y.complete(p1, 1000.0);
        assert_eq!(
            y.stats(),
            ReplayYieldStats { slice_ms: 8.0, yields: 1, max_gap_ms: 0.0 }
        );
        assert!(y.tick(1000.0).is_none());
        assert!(y.tick(1007.0).is_none());
        let p2 = y.tick(1008.0).unwrap(); // exactly +8 yields
        assert_eq!(p2.gap_ms, 8.0);
        y.complete(p2, 1008.0);
        assert_eq!(
            y.stats(),
            ReplayYieldStats { slice_ms: 8.0, yields: 2, max_gap_ms: 8.0 }
        );
    }

    #[test]
    fn replay_yield_gap_measured_at_request_completed_at_resume() {
        let mut y = ReplayYielder::new(Some(8.0)).unwrap();
        let p = y.tick(1000.0).unwrap();
        y.complete(p, 1000.0);
        let p2 = y.tick(1008.0).unwrap();
        y.complete(p2, 1008.0);
        // B4: request at 1028 (gap=20), completion at 1400 -> anchor=1400.
        assert!(y.tick(1015.0).is_none());
        let p3 = y.tick(1028.0).unwrap();
        assert_eq!(p3.gap_ms, 20.0);
        y.complete(p3, 1400.0);
        assert_eq!(y.stats().yields, 3);
        assert_eq!(y.stats().max_gap_ms, 20.0);
        assert!(y.tick(1407.0).is_none());
        let p4 = y.tick(1408.0).unwrap();
        assert_eq!(p4.gap_ms, 8.0);
        y.complete(p4, 1408.0);
        assert_eq!(y.stats().yields, 4);
        // stats returns fresh values each call
        let mut s = y.stats();
        s.yields = 999;
        assert_eq!(s.yields, 999);
        assert_eq!(y.stats().yields, 4);
    }

    #[test]
    fn replay_yield_stats_fresh_and_log_format() {
        let mut y = ReplayYielder::new(Some(8.0)).unwrap();
        let p = y.tick(1000.0).unwrap();
        y.complete(p, 1000.0);
        let log = y.format_yield_log();
        assert_eq!(log, "事件循环让出=1次(最长占用0ms)");
        let json_stats = serde_json::to_value(y.stats()).unwrap();
        assert_eq!(json_stats, json!({"sliceMs": 8, "yields": 1, "maxGapMs": 0}));
        // maybe_yield convenience
        assert!(!y.maybe_yield(1005.0));
        assert!(y.maybe_yield(1008.0));
        assert_eq!(y.stats().yields, 2);
    }

    #[test]
    fn replay_yield_decision_neutral_sequence() {
        // 4000 ticks with deterministic timestamps; toggling yields must not alter
        // the processed event sequence or virtual clock (observation only).
        fn run(with_yield: bool) -> (Vec<String>, u64) {
            let mut y = ReplayYielder::new(Some(1.0)).unwrap();
            let mut log = Vec::new();
            for i in 0..4000 {
                let ts = 1_700_000_000_000.0 + (i as f64) * 37.0;
                let pending = y.tick(ts);
                if with_yield {
                    if let Some(p) = pending {
                        y.complete(p, ts);
                    }
                }
                if i % 50 == 37 {
                    log.push(format!("eval@{ts}"));
                }
                log.push(format!("tick@{ts}"));
            }
            (log, y.stats().yields)
        }
        let (log_off, yields_off) = run(false);
        let (log_on, yields_on) = run(true);
        assert_eq!(log_off, log_on);
        assert_eq!(log_on.len(), 4080);
        assert_eq!(yields_off, 0);
        assert!(yields_on > 0);
        assert_eq!(log_on.last().unwrap(), "tick@1700000147963");
    }

    #[test]
    fn replay_yield_boundaries_nonfinite_and_null() {
        // clock regression: negative diff < slice -> None, no throw, maxGap unchanged.
        let mut y = ReplayYielder::new(Some(8.0)).unwrap();
        let p = y.tick(1000.0).unwrap();
        y.complete(p, 1000.0);
        assert!(y.tick(900.0).is_none());
        assert_eq!(y.stats().max_gap_ms, 0.0);
        // NaN / -Infinity tick now: NaN comparison false -> pending with NaN gap;
        // -Infinity - 1000 < 8 -> None.
        let mut y2 = ReplayYielder::new(Some(8.0)).unwrap();
        let first_p = y2.tick(1000.0).unwrap();
        y2.complete(first_p, 1000.0);
        let nan_p = y2.tick(f64::NAN).unwrap();
        assert!(nan_p.gap_ms.is_nan());
        y2.complete(nan_p, 1000.0);
        assert_eq!(y2.stats().yields, 2);
        assert_eq!(y2.stats().max_gap_ms, 0.0); // NaN > 0 false
        assert!(y2.tick(f64::NEG_INFINITY).is_none());
        // completion earlier than request time: anchor follows completion time.
        let mut y3 = ReplayYielder::new(Some(8.0)).unwrap();
        let p1 = y3.tick(1000.0).unwrap();
        y3.complete(p1, 1000.0);
        let p2 = y3.tick(1010.0).unwrap();
        y3.complete(p2, 1005.0);
        assert_eq!(y3.stats().max_gap_ms, 10.0);
        assert!(y3.tick(1012.0).is_none());
        assert!(y3.tick(1013.0).is_some());
    }
    #[test]
    fn replay_yield_opts_null_undefined() {
        let err = ReplayYielder::from_value(Some(&json!(null))).unwrap_err();
        assert_eq!(err.js_name(), "TypeError");
        assert_eq!(
            err.to_string(),
            "Cannot read properties of null (reading 'sliceMs')"
        );
        assert_eq!(ReplayYielder::from_value(None).unwrap().stats().slice_ms, 8.0);
        for v in [
            json!({"$jsUndefined": true}),
            json!(5),
            json!("x"),
            json!(true),
            json!([]),
        ] {
            let y = ReplayYielder::from_value(Some(&v)).unwrap();
            assert_eq!(y.stats().slice_ms, 8.0);
        }
    }
}
