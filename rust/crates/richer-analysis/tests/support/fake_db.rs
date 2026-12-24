use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Barrier, Mutex};

use richer_analysis::jstime::{date_ms_of, to_iso_string};
use richer_analysis::jsutil::{decode_fixture, prop, str_of, to_num};
use richer_analysis::tpa_io::{TickStore, TokenProfileRepo};
use richer_strategy::JsVal;
use serde_json::{json, Value};

const COLS_RECENT: &str = "id,trader_address,sender_address,token_address,bnb_amount,price_usd,trade_type,block_time,block_number";
const COLS_FETCH: &str = "id,token_address,bnb_amount,price_usd,trade_type,block_time,block_number";

#[derive(Clone)]
enum QOp {
    Or(String),
    In(String, Vec<String>),
    Gt(String, Value),
    Lt(String, Value),
    Eq(String, Value),
}

#[derive(Clone)]
struct Query {
    table: String,
    select: Option<String>,
    ops: Vec<QOp>,
    order: Option<(String, bool)>,
    limit: Option<f64>,
}

impl Query {
    fn summary(&self) -> Value {
        let ops: Vec<Value> = self
            .ops
            .iter()
            .map(|o| match o {
                QOp::Or(e) => json!({"m": "or", "expr": e}),
                QOp::In(c, vals) => json!({"m": "in", "col": c, "vals": vals}),
                QOp::Gt(c, v) => json!({"m": "gt", "col": c, "val": v}),
                QOp::Lt(c, v) => json!({"m": "lt", "col": c, "val": v}),
                QOp::Eq(c, v) => json!({"m": "eq", "col": c, "val": v}),
            })
            .collect();
        json!({
            "table": self.table,
            "select": self.select,
            "ops": ops,
            "order": self.order.as_ref().map(|(c, asc)| json!({"col": c, "ascending": *asc})),
            "limit": self.limit.map(num_value).unwrap_or(Value::Null),
        })
    }
}

fn num_value(x: f64) -> Value {
    if x.fract() == 0.0 && x.abs() <= 9_007_199_254_740_991.0 {
        Value::Number(serde_json::Number::from(x as i64))
    } else {
        serde_json::Number::from_f64(x)
            .map(Value::Number)
            .unwrap_or(Value::Null)
    }
}

struct FakeState {
    queries: Vec<(usize, Value)>,
    q_index: usize,
    max_active: usize,
    active: usize,
}

pub struct FakeDb {
    spec: Value,
    state: Mutex<FakeState>,
}

pub fn decode_row(v: &Value) -> JsVal {
    decode_fixture(v).unwrap_or(JsVal::Null)
}

fn js_string(v: &JsVal) -> String {
    str_of(v)
}

fn split_top_level(expr: &str, sep: char) -> Vec<String> {
    let mut out = Vec::new();
    let mut depth = 0i32;
    let mut cur = String::new();
    for ch in expr.chars() {
        if ch == '(' {
            depth += 1;
        } else if ch == ')' {
            depth -= 1;
        }
        if ch == sep && depth == 0 {
            out.push(cur.trim().to_string());
            cur = String::new();
        } else {
            cur.push(ch);
        }
    }
    out.push(cur.trim().to_string());
    out
}

fn eval_or_atom(atom: &str, row: &JsVal) -> bool {
    let a = atom.trim();
    if a.starts_with("and(") && a.ends_with(')') {
        return split_top_level(&a[4..a.len() - 1], ',').iter().all(|x| eval_or_atom(x, row));
    }
    // <col>.is.null
    if let Some(rest) = a.strip_suffix(".is.null") {
        if !rest.is_empty() && !rest.contains('.') {
            return prop(row, rest).is_nullish();
        }
    }
    if let Some(idx) = a.find(".eq.") {
        let col = &a[..idx];
        let val = &a[idx + 4..];
        return js_string(&prop(row, col)) == val;
    }
    if let Some(idx) = a.find(".in.(") {
        let col = &a[..idx];
        if a.ends_with(')') {
            let inner = &a[idx + 5..a.len() - 1];
            let list: Vec<String> = if inner.is_empty() {
                Vec::new()
            } else {
                inner.split(',').map(|s| s.trim().to_string()).collect()
            };
            let cur = js_string(&prop(row, col));
            return list.iter().any(|x| x == &cur);
        }
    }
    false
}

fn eval_or_expr(expr: &str, row: &JsVal) -> bool {
    split_top_level(expr, ',').iter().any(|atom| eval_or_atom(atom, row))
}

fn cmp_col(a: &JsVal, b: &JsVal, col: &str) -> f64 {
    if col == "id" {
        return to_num(a) - to_num(b);
    }
    if col == "block_time" {
        return date_ms_of(a) - date_ms_of(b);
    }
    if let (JsVal::Number(x), JsVal::Number(y)) = (a, b) {
        return x - y;
    }
    let sa = js_string(a);
    let sb = js_string(b);
    if sa < sb {
        -1.0
    } else if sa > sb {
        1.0
    } else {
        0.0
    }
}

impl FakeDb {
    pub fn new(spec: &Value) -> Self {
        FakeDb {
            spec: spec.clone(),
            state: Mutex::new(FakeState {
                queries: Vec::new(),
                q_index: 0,
                max_active: 0,
                active: 0,
            }),
        }
    }

    fn lock_state(&self) -> std::sync::MutexGuard<'_, FakeState> {
        match self.state.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        }
    }

    fn error_for(&self, table: &str, idx: usize, q: &Query) -> Option<String> {
        if let Some(errors) = self.spec.get("errors").and_then(|v| v.as_array()) {
            for e in errors {
                if let Some(qi) = e.get("queryIndex").and_then(|v| v.as_u64()) {
                    if qi as usize != idx {
                        continue;
                    }
                }
                if let Some(t) = e.get("table").and_then(|v| v.as_str()) {
                    if t != table {
                        continue;
                    }
                }
                if let Some(m) = e.get("method").and_then(|v| v.as_str()) {
                    let has = q.ops.iter().any(|o| match o {
                        QOp::Or(_) => m == "or",
                        QOp::In(_, _) => m == "in",
                        QOp::Gt(_, _) => m == "gt",
                        QOp::Lt(_, _) => m == "lt",
                        QOp::Eq(_, _) => m == "eq",
                    });
                    if !has {
                        continue;
                    }
                }
                return Some(
                    e.get("message")
                        .and_then(|v| v.as_str())
                        .unwrap_or("db error")
                        .to_string(),
                );
            }
        }
        None
    }

    fn materialize(&self, q: &Query) -> Vec<JsVal> {
        let table_spec = self
            .spec
            .get("tables")
            .and_then(|t| t.get(&q.table))
            .cloned()
            .unwrap_or(Value::Null);
        let mut rows: Vec<JsVal> = if let Some(g) = table_spec.get("generate") {
            if g.get("kind").and_then(|v| v.as_str()) == Some("descStream") {
                let count = g.get("count").and_then(|v| v.as_f64()).unwrap_or(0.0) as i64;
                let start_id = g.get("startId").and_then(|v| v.as_f64()).unwrap_or(0.0);
                if q.select.as_deref() == Some("id") {
                    if count > 0 {
                        vec![JsVal::object_pairs([("id", JsVal::Number(start_id))])]
                    } else {
                        Vec::new()
                    }
                } else {
                    let limit = q.limit.unwrap_or(1000.0) as usize;
                    let page_size = g
                        .get("pageSize")
                        .and_then(|v| v.as_f64())
                        .map(|x| x as usize)
                        .unwrap_or(limit);
                    let upper = q
                        .ops
                        .iter()
                        .find_map(|o| match o {
                            QOp::Lt(c, v) if c == "id" => Some(decode_row(v)),
                            _ => None,
                        })
                        .map(|v| to_num(&v))
                        .unwrap_or(start_id + 1.0);
                    let id_step = g.get("idStep").and_then(|v| v.as_f64()).unwrap_or(1.0);
                    let bt_start = g
                        .get("blockTimeStartMs")
                        .and_then(|v| v.as_f64())
                        .unwrap_or(0.0);
                    let bt_step = g
                        .get("blockTimeStepMs")
                        .and_then(|v| v.as_f64())
                        .unwrap_or(0.0);
                    let mut out = Vec::new();
                    let mut i: i64 = 0;
                    while i < count && out.len() < page_size {
                        let id = start_id - (i as f64) * id_step;
                        i += 1;
                        if id >= upper {
                            continue;
                        }
                        let bt_ms = bt_start - (i as f64 - 1.0) * bt_step;
                        let bt = to_iso_string(bt_ms).unwrap_or_else(|e| e);
                        out.push(JsVal::object_pairs([
                            ("id", JsVal::Number(id)),
                            ("trade_type", JsVal::str("buy")),
                            ("sender_address", JsVal::str("0xws")),
                            ("trader_address", JsVal::str("0xws")),
                            ("token_address", JsVal::str("0xtok")),
                            ("bnb_amount", JsVal::Number(0.1)),
                            ("price_usd", JsVal::Number(0.5)),
                            ("block_time", JsVal::String(bt)),
                            ("block_number", JsVal::Number(100.0 + i as f64)),
                        ]));
                    }
                    out
                }
            } else {
                Vec::new()
            }
        } else if let Some(arr) = table_spec.get("rows").and_then(|v| v.as_array()) {
            arr.iter().map(decode_row).collect()
        } else {
            Vec::new()
        };
        for op in q.ops.iter() {
            rows.retain(|r| match op {
                QOp::Or(expr) => eval_or_expr(expr, r),
                QOp::Gt(col, val) => {
                    let v = decode_row(val);
                    cmp_col(&prop(r, col), &v, col) > 0.0
                }
                QOp::Lt(col, val) => {
                    let v = decode_row(val);
                    cmp_col(&prop(r, col), &v, col) < 0.0
                }
                QOp::Eq(col, val) => {
                    let v = decode_row(val);
                    js_string(&prop(r, col)) == js_string(&v)
                }
                QOp::In(col, vals) => {
                    let cur = js_string(&prop(r, col));
                    vals.iter().any(|x| x == &cur)
                }
            });
        }
        if let Some((col, asc)) = &q.order {
            let dir = if *asc { 1.0 } else { -1.0 };
            rows.sort_by(|a, b| {
                let d = dir * cmp_col(&prop(a, col), &prop(b, col), col);
                if d.is_nan() || d == 0.0 {
                    std::cmp::Ordering::Equal
                } else if d < 0.0 {
                    std::cmp::Ordering::Less
                } else {
                    std::cmp::Ordering::Greater
                }
            });
        }
        if let Some(limit) = q.limit {
            let lim = if limit < 0.0 { 0 } else { limit as usize };
            rows.truncate(lim);
        }
        rows
    }

    fn run_query(&self, q: Query) -> Result<Vec<JsVal>, String> {
        let idx = {
            let mut st = self.lock_state();
            st.q_index += 1;
            st.q_index
        };
        self.run_query_at(idx, q)
    }

    fn run_query_at(&self, idx: usize, q: Query) -> Result<Vec<JsVal>, String> {
        {
            let mut st = self.lock_state();
            st.active += 1;
            if st.active > st.max_active {
                st.max_active = st.active;
            }
        }
        let err = self.error_for(&q.table, idx, &q);
        let res = if let Some(msg) = err {
            Err(msg)
        } else {
            Ok(self.materialize(&q))
        };
        {
            let mut st = self.lock_state();
            st.active -= 1;
            st.queries.push((idx, q.summary()));
        }
        res
    }

    pub fn query_count(&self) -> usize {
        self.lock_state().q_index
    }

    pub fn stats(&self, max_queries: Option<usize>) -> Value {
        let cap = max_queries.unwrap_or(8);
        let st = self.lock_state();
        let max_active = st.max_active;
        let q_index = st.q_index;
        let mut qs = st.queries.clone();
        qs.sort_by_key(|(idx, _)| *idx);
        let queries: Vec<Value> = qs.iter().take(cap).map(|(_, v)| v.clone()).collect();
        json!({
            "queryCount": q_index,
            "maxActive": max_active,
            "queries": queries,
            "queriesTruncated": qs.len() > cap,
        })
    }
}

impl TickStore for FakeDb {
    fn select_latest_tick_id(&mut self) -> Result<Option<f64>, String> {
        let rows = self.run_query(Query {
            table: "wss_price_ticks".to_string(),
            select: Some("id".to_string()),
            ops: Vec::new(),
            order: Some(("id".to_string(), false)),
            limit: Some(1.0),
        })?;
        if let Some(first) = rows.first() {
            Ok(Some(to_num(&prop(first, "id"))))
        } else {
            Ok(None)
        }
    }

    fn select_ticks_before_id(
        &mut self,
        last_id: f64,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        self.run_query(Query {
            table: "wss_price_ticks".to_string(),
            select: Some(COLS_RECENT.to_string()),
            ops: vec![QOp::Lt("id".to_string(), num_value(last_id))],
            order: Some(("id".to_string(), false)),
            limit: Some(limit as f64),
        })
    }

    fn fetch_wallet_ticks(
        &mut self,
        address: &str,
        after_id: f64,
        since_iso: &str,
        as_of_iso: &str,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        let expr = format!(
            "and(sender_address.is.null,trader_address.eq.{}),sender_address.eq.{}",
            address, address
        );
        self.run_query(Query {
            table: "wss_price_ticks".to_string(),
            select: Some(COLS_FETCH.to_string()),
            ops: vec![
                QOp::Or(expr),
                QOp::Gt("block_time".to_string(), Value::String(since_iso.to_string())),
                QOp::Lt("block_time".to_string(), Value::String(as_of_iso.to_string())),
                QOp::Gt("id".to_string(), num_value(after_id)),
            ],
            order: Some(("id".to_string(), true)),
            limit: Some(limit as f64),
        })
    }

    fn fetch_wallet_ticks_batch(
        &mut self,
        addresses: &[String],
        after_id: f64,
        since_iso: &str,
        as_of_iso: &str,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        let list = addresses.join(",");
        let expr = format!(
            "and(sender_address.is.null,trader_address.in.({})),sender_address.in.({})",
            list, list
        );
        self.run_query(Query {
            table: "wss_price_ticks".to_string(),
            select: Some(COLS_RECENT.to_string()),
            ops: vec![
                QOp::Or(expr),
                QOp::Gt("block_time".to_string(), Value::String(since_iso.to_string())),
                QOp::Lt("block_time".to_string(), Value::String(as_of_iso.to_string())),
                QOp::Gt("id".to_string(), num_value(after_id)),
            ],
            order: Some(("id".to_string(), true)),
            limit: Some(limit as f64),
        })
    }
}


impl TokenProfileRepo for FakeDb {
    fn query_token_profile_chunk(&self, batch: &[String]) -> Result<Vec<JsVal>, String> {
        self.run_query(Query {
            table: "token_profiles".to_string(),
            select: Some(
                "token_address,category,profile,classified_at,category_visible_at".to_string(),
            ),
            ops: vec![QOp::In("token_address".to_string(), batch.to_vec())],
            order: None,
            limit: None,
        })
    }

    /// JS fake-supabase semantics: deterministic queryIndex = base + chunk index + 1
    /// (JS single-threaded workers start in chunk order), while requests genuinely
    /// overlap (real worker threads + barrier → observable `maxActive`).
    fn query_token_profile_chunks(
        &self,
        batches: &[Vec<String>],
        max_workers: usize,
    ) -> Vec<Result<Vec<JsVal>, String>> {
        if batches.is_empty() {
            return Vec::new();
        }
        let workers = max_workers.max(1).min(batches.len());
        let base = {
            let mut st = self.lock_state();
            let b = st.q_index;
            st.q_index += batches.len();
            b
        };
        let next = AtomicUsize::new(0);
        let barrier = Barrier::new(workers);
        let results: Vec<Mutex<Option<Result<Vec<JsVal>, String>>>> =
            (0..batches.len()).map(|_| Mutex::new(None)).collect();
        std::thread::scope(|scope| {
            for _ in 0..workers {
                let next_ref = &next;
                let barrier_ref = &barrier;
                let results_ref = &results;
                scope.spawn(move || {
                    let mut first = true;
                    loop {
                        let i = next_ref.fetch_add(1, Ordering::SeqCst);
                        if i >= batches.len() {
                            break;
                        }
                        let idx = base + i + 1;
                        {
                            let mut st = self.lock_state();
                            st.active += 1;
                            if st.active > st.max_active {
                                st.max_active = st.active;
                            }
                        }
                        if first {
                            barrier_ref.wait();
                            first = false;
                        }
                        std::thread::yield_now();
                        let q = Query {
                            table: "token_profiles".to_string(),
                            select: Some(
                                "token_address,category,profile,classified_at,category_visible_at"
                                    .to_string(),
                            ),
                            ops: vec![QOp::In("token_address".to_string(), batches[i].clone())],
                            order: None,
                            limit: None,
                        };
                        let err = self.error_for(&q.table, idx, &q);
                        let res = if let Some(msg) = err {
                            Err(msg)
                        } else {
                            Ok(self.materialize(&q))
                        };
                        {
                            let mut st = self.lock_state();
                            st.active -= 1;
                            st.queries.push((idx, q.summary()));
                        }
                        match results_ref[i].lock() {
                            Ok(mut g) => *g = Some(res),
                            Err(p) => *p.into_inner() = Some(res),
                        }
                    }
                });
            }
        });
        results
            .into_iter()
            .map(|m| match m.into_inner() {
                Ok(Some(r)) => r,
                Ok(None) => Ok(Vec::new()),
                Err(p) => match p.into_inner() {
                    Some(r) => r,
                    None => Ok(Vec::new()),
                },
            })
            .collect()
    }
}
