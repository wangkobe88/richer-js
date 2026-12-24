#![allow(dead_code)]
pub mod buy_point_ops;
pub mod fake_db;
pub mod ops;
pub mod sha256;

use std::cell::RefCell;
use std::rc::Rc;

use richer_analysis::jsutil::{decode_fixture, jval, num_or_zero, prop, to_num, str_of};
use richer_analysis::tpa_io::{Logger, WalletProfileBuilder, WalletScorer};
use richer_core::Clock;
use richer_strategy::JsVal;
use serde_json::Value;

pub fn js(v: Value) -> JsVal {
    decode_fixture(&v).unwrap_or(JsVal::Undefined)
}

pub fn js_undef() -> JsVal {
    JsVal::Undefined
}

pub fn js_obj(entries: Vec<(&str, JsVal)>) -> JsVal {
    JsVal::object_pairs(entries)
}

#[derive(Debug, Clone)]
pub enum OpErr {
    Error(String),
    TypeError(String),
}

impl OpErr {
    pub fn to_fixture(&self) -> Value {
        let (name, msg) = match self {
            OpErr::Error(m) => ("Error", m),
            OpErr::TypeError(m) => ("TypeError", m),
        };
        serde_json::json!({"$jsThrow": {"name": name, "message": msg}})
    }
    pub fn from_string(s: String) -> Self {
        if let Some(rest) = s.strip_prefix("TypeError: ") {
            OpErr::TypeError(rest.to_string())
        } else {
            OpErr::Error(s)
        }
    }
}

#[derive(Clone)]
pub struct ClockState {
    pub mode: String,
    pub value: f64,
    pub values: Vec<f64>,
    pub idx: usize,
}

#[derive(Clone)]
pub struct SharedClock(Rc<RefCell<ClockState>>);

impl SharedClock {
    pub fn new(spec: &Value) -> Self {
        let mode = spec
            .get("mode")
            .and_then(|v| v.as_str())
            .unwrap_or("fixed")
            .to_string();
        let value = spec.get("value").and_then(|v| v.as_f64()).unwrap_or(1760000000000.0);
        let values = spec
            .get("values")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_f64()).collect())
            .unwrap_or_default();
        SharedClock(Rc::new(RefCell::new(ClockState {
            mode,
            value,
            values,
            idx: 0,
        })))
    }
    pub fn set_now(&self, v: f64) {
        let mut st = self.0.borrow_mut();
        st.mode = "fixed".to_string();
        st.value = v;
    }
    pub fn now(&self) -> f64 {
        self.0.borrow().value
    }
}

impl Clock for SharedClock {
    fn now_ms(&self) -> f64 {
        let mut st = self.0.borrow_mut();
        if st.mode == "seq" && !st.values.is_empty() {
            let i = st.idx.min(st.values.len() - 1);
            let v = st.values[i];
            st.idx += 1;
            return v;
        }
        st.value
    }
}

#[derive(Clone)]
pub struct SharedLogger(pub Rc<RefCell<Vec<(String, String)>>>);

impl SharedLogger {
    pub fn new() -> Self {
        SharedLogger(Rc::new(RefCell::new(Vec::new())))
    }
    pub fn logs(&self) -> Vec<Value> {
        self.0
            .borrow()
            .iter()
            .map(|(lv, msg)| Value::String(format!("{}:{}", lv, msg)))
            .collect()
    }
}

impl Logger for SharedLogger {
    fn log(&mut self, level: &str, message: &str) {
        self.0
            .borrow_mut()
            .push((level.to_string(), message.to_string()));
    }
}

/// Placeholder O-2 scorer stub for parity runs (wallet-scorer公式未迁，O-2 seam).
pub struct StubScorer;

impl WalletScorer for StubScorer {
    fn score_token_from_holders(
        &mut self,
        wallet_profiles: &mut Vec<JsVal>,
        _wallet_holding_pct: &JsVal,
        _wallet_score: &JsVal,
        _params_override: &JsVal,
    ) -> Result<JsVal, String> {
        for p in wallet_profiles.iter_mut() {
            richer_analysis::jsutil::obj_set(p, "score", JsVal::Number(0.0));
        }
        Ok(JsVal::object_pairs([
            ("totalScore", JsVal::Number(0.0)),
            ("totalScoreAll", JsVal::Number(0.0)),
            ("totalScoreTopN", JsVal::Number(0.0)),
            ("penalized", JsVal::Bool(false)),
            ("penaltyReason", JsVal::Null),
            ("holderCount", JsVal::Number(wallet_profiles.len() as f64)),
            ("scoredHolderCount", JsVal::Number(wallet_profiles.len() as f64)),
            ("sampleApproxCount", JsVal::Number(0.0)),
            ("fallbackCount", JsVal::Number(wallet_profiles.len() as f64)),
        ]))
    }
    fn compute_zhuang_retail(&mut self, _wallet_profiles: &[JsVal]) -> JsVal {
        JsVal::object_pairs([
            ("retailPct", JsVal::Number(0.0)),
            ("newWalletPct", JsVal::Number(0.0)),
            ("zhuangPct", JsVal::Number(0.0)),
            ("neutralPct", JsVal::Number(0.0)),
            ("holderCount", JsVal::Number(0.0)),
            ("zhuangScore", JsVal::Null),
            ("retailScore", JsVal::Null),
            ("newWalletScore", JsVal::Null),
            ("neutralScore", JsVal::Null),
            ("minZR", JsVal::Null),
            ("gapZR", JsVal::Null),
        ])
    }
    fn compute_zhuang_retail_ratio(&mut self, _zhuang_retail: &JsVal) -> JsVal {
        JsVal::Null
    }
}

#[derive(Clone, Debug)]
pub struct BuilderCall {
    pub ticks: Vec<JsVal>,
    pub token_profiles: Vec<(String, JsVal)>,
    pub large_trade_bnb: f64,
    pub as_of_ms: f64,
}

pub struct StubBuilder {
    pub calls: Rc<RefCell<Vec<BuilderCall>>>,
    pub marker: bool,
}

impl WalletProfileBuilder for StubBuilder {
    fn build_profile_from_ticks(
        &mut self,
        ticks: &[JsVal],
        token_profiles: &[(String, JsVal)],
        large_trade_bnb: f64,
        as_of_ms: f64,
    ) -> Result<JsVal, String> {
        self.calls.borrow_mut().push(BuilderCall {
            ticks: ticks.to_vec(),
            token_profiles: token_profiles.to_vec(),
            large_trade_bnb,
            as_of_ms,
        });
        let mut entries = vec![
            ("rawTotal", JsVal::Number(1.0)),
            ("tokenCount", JsVal::Number(1.0)),
            ("tickCount", JsVal::Number(ticks.len() as f64)),
            ("totalBnb", JsVal::Number(0.0)),
            ("buyCount", JsVal::Number(0.0)),
            ("sellCount", JsVal::Number(0.0)),
            ("badAction", JsVal::Bool(false)),
            ("badBuyCount", JsVal::Number(0.0)),
            ("badSellCount", JsVal::Number(0.0)),
            ("badCount14d", JsVal::Number(0.0)),
        ];
        if self.marker {
            entries.push(("marker", JsVal::str("builder-stub")));
        }
        Ok(JsVal::object_from(
            entries.into_iter().map(|(k, v)| (k.to_string(), v)).collect(),
        ))
    }
}

pub fn encode_map(entries: Vec<(String, Value)>) -> Value {
    let pairs: Vec<Value> = entries
        .into_iter()
        .map(|(k, v)| Value::Array(vec![Value::String(k), v]))
        .collect();
    serde_json::json!({"$jsMap": pairs})
}

pub fn encode_map_js(entries: Vec<(String, JsVal)>) -> Value {
    encode_map(entries.into_iter().map(|(k, v)| (k, jval(&v))).collect())
}

/// Used by evaluate ops to filter O-2 scorer-derived paths (documented seam).
pub fn strip_o2_fields(v: &Value, op: &str, expect_id: &str) -> Value {
    let mut out = v.clone();
    if !op.contains("evaluate") && op != "tpaGate.service" {
        return out;
    }
    // Only strip for service evaluate steps.
    fn strip_eval_result(v: &mut Value) {
        if let Value::Object(m) = v {
            if m.contains_key("status") && m.contains_key("asOfMs") {
                for k in [
                    "score",
                    "ratio",
                    "ratioInfinite",
                    "legacyHit",
                    "legacyCode",
                    "zhuangScore",
                    "retailScore",
                    "newWalletScore",
                    "neutralScore",
                    "minZR",
                    "gapZR",
                    "zhuangPct",
                    "newWalletPct",
                    "retailPct",
                    "neutralPct",
                    "zhuangHolderCount",
                ] {
                    m.remove(k);
                }
                // hit/pass/code may depend on legacy score when conviction disabled
                m.remove("hit");
                m.remove("pass");
                m.remove("code");
                if let Some(Value::Array(items)) = m.get_mut("topHoldersSummary") {
                    for it in items.iter_mut() {
                        if let Value::Object(im) = it {
                            im.remove("score");
                        }
                    }
                }
            }
        }
    }
    fn walk(v: &mut Value) {
        match v {
            Value::Object(m) => {
                for (_, val) in m.iter_mut() {
                    strip_eval_result(val);
                    walk(val);
                }
            }
            Value::Array(a) => {
                for val in a.iter_mut() {
                    strip_eval_result(val);
                    walk(val);
                }
            }
            _ => {}
        }
    }
    walk(&mut out);
    let _ = expect_id;
    out
}

pub fn unused_helpers() {
    let _ = js_undef();
    let _ = js_obj(vec![]);
    let _ = num_or_zero(&JsVal::Null);
    let _ = prop(&JsVal::Null, "x");
    let _ = to_num(&JsVal::Null);
    let _ = str_of(&JsVal::Null);
}
