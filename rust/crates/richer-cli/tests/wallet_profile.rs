//! W6 `richer-cli::wallet_profiles` tests + JS oracle fixture parity
//! (`rust/fixtures/analysis/wallet-profile-scoring.json`: cliFixtures + tickCacheFixtures).

use std::cell::RefCell;
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use richer_analysis::jstime::to_iso_string;
use richer_analysis::jsutil::*;
use richer_analysis::wallet::cli_pure::{
    self, bucket_of, normalize_token_profile_row, wallet_key, Visitor,
};
use richer_backtest::gzip::{gunzip, gzip, GzipWriter};
use richer_cli::wallet_profiles::{
    parse_cli_args, run_with_env, CliEnv, CliObserver, GlobalTickCache, Sleeper, TickGateway,
    SELECT_COLS,
};
use richer_core::compare::{compare_json, CompareOptions};
use richer_core::{Clock, FixedClock};
use richer_strategy::JsVal;
use serde_json::{json, Value};

const FROZEN: f64 = 1_760_000_000_000.0;

fn fixture_root() -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/analysis/wallet-profile-scoring.json");
    let text = fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {:?}: {}", path, e));
    serde_json::from_str(&text).expect("parse fixture")
}

fn decode_v(v: &Value) -> JsVal {
    decode_fixture(v).unwrap_or(JsVal::Undefined)
}

fn tmp_dir(tag: &str) -> PathBuf {
    let base = std::env::temp_dir();
    let uniq = format!(
        "richer-wallet-{}-{}-{}",
        tag,
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );
    let p = base.join(uniq);
    fs::create_dir_all(&p).expect("mk tmp");
    p
}

fn rm_rf(p: &Path) {
    let _ = fs::remove_dir_all(p);
}

fn compare_and_report(label: &str, expected: &Value, got: &Value) -> Result<(), String> {
    let opts = CompareOptions {
        max_diffs: 30,
        ..CompareOptions::default()
    };
    let diffs = compare_json(expected, got, &opts);
    if diffs.is_empty() {
        return Ok(());
    }
    let mut s = format!("{}: {} diffs:", label, diffs.len());
    for d in diffs.iter().take(15) {
        s.push_str(&format!(
            "\n  path={} reason={} js={} rust={}",
            d.path,
            d.reason,
            d.js.as_deref().unwrap_or("<missing>"),
            d.rust.as_deref().unwrap_or("<missing>")
        ));
    }
    Err(s)
}

// ───────────────────────── CLI fakes ─────────────────────────

struct FakeSleeper {
    slept: Rc<RefCell<Vec<f64>>>,
}
impl Sleeper for FakeSleeper {
    fn sleep_ms(&mut self, ms: f64) {
        self.slept.borrow_mut().push(ms);
    }
}

fn fail_spec(spec: &Value, key: &str) -> (i64, String) {
    if let Some(f) = spec.get("failures").and_then(|v| v.get(key)) {
        (
            f.get("failTimes").and_then(|v| v.as_i64()).unwrap_or(0),
            f.get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("injected failure")
                .to_string(),
        )
    } else {
        (0, "injected failure".to_string())
    }
}

struct FakeGateway {
    ticks: Vec<JsVal>,
    token_profiles: Vec<JsVal>,
    fail_ticks_left: i64,
    fail_ticks_msg: String,
    fail_maxid_left: i64,
    fail_maxid_msg: String,
    fail_tp_left: i64,
    fail_tp_msg: String,
    fail_upsert_left: i64,
    fail_upsert_msg: String,
    attempts_ticks: usize,
    attempts_maxid: usize,
    attempts_tp: usize,
    attempts_upsert: usize,
    page_after_ids: Vec<Value>,
    upserts: Vec<JsVal>,
}

impl FakeGateway {
    fn from_spec(spec: &Value) -> Self {
        let rows = |key: &str| -> Vec<JsVal> {
            spec.get(key)
                .and_then(|v| v.as_array())
                .map(|a| a.iter().map(decode_v).collect())
                .unwrap_or_default()
        };
        let (ft, ftm) = fail_spec(spec, "ticksPage");
        let (fm, fmm) = fail_spec(spec, "maxId");
        let (fp, fpm) = fail_spec(spec, "tokenProfiles");
        let (fu, fum) = fail_spec(spec, "upsert");
        Self {
            ticks: rows("ticks"),
            token_profiles: rows("tokenProfiles"),
            fail_ticks_left: ft,
            fail_ticks_msg: ftm,
            fail_maxid_left: fm,
            fail_maxid_msg: fmm,
            fail_tp_left: fp,
            fail_tp_msg: fpm,
            fail_upsert_left: fu,
            fail_upsert_msg: fum,
            attempts_ticks: 0,
            attempts_maxid: 0,
            attempts_tp: 0,
            attempts_upsert: 0,
            page_after_ids: Vec::new(),
            upserts: Vec::new(),
        }
    }
}

impl TickGateway for FakeGateway {
    fn fetch_ticks_page_after(&mut self, after_id: Option<f64>) -> Result<Vec<JsVal>, String> {
        self.attempts_ticks += 1;
        self.page_after_ids.push(match after_id {
            Some(v) => jnum(v),
            None => Value::Null,
        });
        if self.fail_ticks_left > 0 {
            self.fail_ticks_left -= 1;
            return Err(self.fail_ticks_msg.clone());
        }
        let mut rows: Vec<JsVal> = self
            .ticks
            .iter()
            .filter(|t| match after_id {
                Some(a) => to_num(&prop(t, "id")) > a,
                None => true,
            })
            .cloned()
            .collect();
        rows.sort_by(|a, b| {
            let x = to_num(&prop(a, "id"));
            let y = to_num(&prop(b, "id"));
            x.partial_cmp(&y).unwrap_or(std::cmp::Ordering::Equal)
        });
        rows.truncate(1000);
        Ok(rows)
    }
    fn fetch_max_tick_id(&mut self) -> Result<Option<f64>, String> {
        self.attempts_maxid += 1;
        if self.fail_maxid_left > 0 {
            self.fail_maxid_left -= 1;
            return Err(self.fail_maxid_msg.clone());
        }
        let mut mx: Option<f64> = None;
        for t in self.ticks.iter() {
            let id = to_num(&prop(t, "id"));
            if id.is_finite() && mx.map(|m| id > m).unwrap_or(true) {
                mx = Some(id);
            }
        }
        Ok(mx)
    }
    fn query_token_profiles_batch(&mut self, batch: &[String]) -> Result<Vec<JsVal>, String> {
        self.attempts_tp += 1;
        if self.fail_tp_left > 0 {
            self.fail_tp_left -= 1;
            return Err(self.fail_tp_msg.clone());
        }
        let rows: Vec<JsVal> = self
            .token_profiles
            .iter()
            .filter(|r| {
                let a = str_of(&prop(r, "token_address"));
                batch.iter().any(|b| *b == a)
            })
            .cloned()
            .collect();
        Ok(rows)
    }
    fn upsert_wallet_profiles_batch(&mut self, batch: &[JsVal]) -> Result<(), String> {
        self.attempts_upsert += 1;
        if self.fail_upsert_left > 0 {
            self.fail_upsert_left -= 1;
            return Err(self.fail_upsert_msg.clone());
        }
        self.upserts.extend(batch.iter().cloned());
        Ok(())
    }
}

#[derive(Clone)]
struct SharedGateway {
    inner: Rc<RefCell<FakeGateway>>,
}
impl SharedGateway {
    fn new(g: FakeGateway) -> Self {
        Self {
            inner: Rc::new(RefCell::new(g)),
        }
    }
}
impl TickGateway for SharedGateway {
    fn fetch_ticks_page_after(&mut self, after_id: Option<f64>) -> Result<Vec<JsVal>, String> {
        self.inner.borrow_mut().fetch_ticks_page_after(after_id)
    }
    fn fetch_max_tick_id(&mut self) -> Result<Option<f64>, String> {
        self.inner.borrow_mut().fetch_max_tick_id()
    }
    fn query_token_profiles_batch(&mut self, batch: &[String]) -> Result<Vec<JsVal>, String> {
        self.inner.borrow_mut().query_token_profiles_batch(batch)
    }
    fn upsert_wallet_profiles_batch(&mut self, batch: &[JsVal]) -> Result<(), String> {
        self.inner.borrow_mut().upsert_wallet_profiles_batch(batch)
    }
}

#[derive(Default)]
struct CaptureData {
    buckets: Vec<(String, Vec<String>)>,
    checkpoint_removed: Option<Vec<JsVal>>,
    offline_cache_removed: bool,
}

struct SharedObserver {
    data: Rc<RefCell<CaptureData>>,
}
impl CliObserver for SharedObserver {
    fn bucket_lines(&mut self, name: &str, lines: &[String]) {
        self.data
            .borrow_mut()
            .buckets
            .push((name.to_string(), lines.to_vec()));
    }
    fn checkpoint_removed(&mut self, rows: &[JsVal]) {
        self.data.borrow_mut().checkpoint_removed = Some(rows.to_vec());
    }
    fn offline_cache_removed(&mut self, existed: bool) {
        self.data.borrow_mut().offline_cache_removed = existed;
    }
}

fn write_gz(path: &Path, text: &str) {
    if let Some(p) = path.parent() {
        fs::create_dir_all(p).expect("mkdir gz");
    }
    let f = fs::File::create(path).expect("create gz");
    let mut w = GzipWriter::new(f);
    w.write_bytes(text.as_bytes()).expect("gz write");
    let (mut f, _) = w.finish().expect("gz finish");
    use std::io::Write;
    let _ = f.flush();
}

fn parse_int_prefix(s: &str) -> Option<i64> {
    let digits: String = s.chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse::<i64>().ok()
}

fn parse_wallet_profiles_run(lines: &[String]) -> Value {
    let mut cache_source: Option<String> = None;
    let mut rows_scanned: Option<i64> = None;
    let mut threshold: i64 = 3;
    let mut high_freq_found: Option<i64> = None;
    let mut tp_tokens: Option<i64> = None;
    let mut tp_hit: Option<i64> = None;
    let mut hf_profiles: Option<i64> = None;
    let mut upserted: Option<i64> = None;
    for line in lines {
        if let Some(rest) = line.strip_prefix("[阶段1] ") {
            if !rest.contains("HF(count≥") {
                continue;
            }
            let toks: Vec<&str> = rest.split_whitespace().collect();
            if toks.len() >= 2 {
                cache_source = Some(toks[0].to_string());
                rows_scanned = toks[1].parse::<i64>().ok();
            }
            if let Some(pos) = rest.find("HF(count≥") {
                let after = &rest[pos + "HF(count≥".len()..];
                if let Some(end) = after.find(')') {
                    threshold = parse_int_prefix(&after[..end]).unwrap_or(0);
                    if let Some(v) = after[end + 1..].strip_prefix('=') {
                        high_freq_found = parse_int_prefix(v);
                    }
                }
            }
        } else if let Some(rest) = line.strip_prefix("[阶段3] ") {
            let toks: Vec<&str> = rest.split_whitespace().collect();
            if toks.len() >= 5 {
                tp_tokens = toks[0].parse::<i64>().ok();
                tp_hit = parse_int_prefix(toks[4]);
            }
        } else if let Some(rest) = line.strip_prefix("[阶段4] ") {
            if let Some(first) = rest.split_whitespace().next() {
                hf_profiles = first.parse::<i64>().ok();
            }
        } else if let Some(rest) = line.strip_prefix("=== 完成 === upsert ") {
            upserted = parse_int_prefix(rest);
        }
    }
    json!({
        "cache_source": cache_source,
        "rows_scanned": rows_scanned,
        "threshold": threshold,
        "high_freq_found": high_freq_found,
        "tp_tokens": tp_tokens,
        "tp_hit": tp_hit,
        "hf_profiles": hf_profiles,
        "upserted": upserted,
    })
}

fn norm_cwd(s: &str, dirs: &[String]) -> String {
    let mut out = s.to_string();
    for d in dirs {
        out = out.replace(d, "<CWD>");
    }
    out
}

fn run_cli_scenario(fx: &Value) -> Value {
    let spec = &fx["spec"];
    let workdir = tmp_dir("cli");
    let canonical = fs::canonicalize(&workdir)
        .map(|p| p.display().to_string())
        .unwrap_or_else(|_| workdir.display().to_string());
    let dirs = vec![workdir.display().to_string(), canonical];
    let offline_dir = workdir.join("data").join("offline-cache");
    let spill_dir = offline_dir.join("_spill");
    let ckpt = offline_dir.join("_build_rows_checkpoint.jsonl.gz");
    if let Some(rows) = spec.get("existingCheckpoint").and_then(|v| v.as_array()) {
        let body: String = rows
            .iter()
            .map(|r| format!("{}\n", decode_v(r).js_json_stringify()))
            .collect();
        write_gz(&ckpt, &body);
    }
    if spec
        .get("existingOfflineCache")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        fs::create_dir_all(&offline_dir).expect("mkdir offline");
        write_gz(
            &offline_dir.join("wallet_offline_profiles.jsonl.gz"),
            "{\"dummy\":1}\n",
        );
    }
    if spec
        .get("existingSpillStale")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        fs::create_dir_all(&spill_dir).expect("mkdir spill");
        fs::write(spill_dir.join("stale.txt"), "stale").expect("stale");
    }
    if let Some(etc) = spec.get("existingTickCache").and_then(|v| v.as_object()) {
        let rows: Vec<JsVal> = etc
            .get("rows")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().map(decode_v).collect())
            .unwrap_or_default();
        let body: String = rows
            .iter()
            .map(|r| format!("{}\n", r.js_json_stringify()))
            .collect();
        let bytes = gzip(body.as_bytes());
        let cache_dir = workdir.join("data").join("tick-cache");
        fs::create_dir_all(&cache_dir).expect("mkdir cache");
        fs::write(cache_dir.join("global-wallet-profiles.jsonl.gz"), &bytes).expect("write data");
        let max_id = etc.get("maxId").and_then(|v| v.as_f64()).unwrap_or_else(|| {
            rows.iter()
                .map(|r| to_num(&prop(r, "id")))
                .fold(0.0, f64::max)
        });
        let col_tag = etc
            .get("columnsTag")
            .map(decode_v)
            .unwrap_or_else(|| JsVal::String(SELECT_COLS.to_string()));
        let saved = to_iso_string(FROZEN).unwrap_or_default();
        let meta = JsVal::object_pairs([
            ("maxId", JsVal::Number(max_id)),
            ("rows", JsVal::Number(rows.len() as f64)),
            ("gzipBytes", JsVal::Number(bytes.len() as f64)),
            ("savedAt", JsVal::String(saved)),
            ("columnsTag", col_tag),
        ]);
        fs::write(
            cache_dir.join("global-wallet-profiles.meta.json"),
            meta.js_json_stringify(),
        )
        .expect("write meta");
    }
    let args: Vec<String> = spec
        .get("args")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();
    let clock: Rc<dyn Clock> = Rc::new(FixedClock::new(FROZEN));
    let obs_data = Rc::new(RefCell::new(CaptureData::default()));
    let slept = Rc::new(RefCell::new(Vec::new()));
    let gateway = SharedGateway::new(FakeGateway::from_spec(spec));
    let mut env = CliEnv {
        workdir: workdir.clone(),
        clock,
        sleeper: Box::new(FakeSleeper {
            slept: slept.clone(),
        }),
        gateway: Box::new(gateway.clone()),
        logs: Vec::new(),
        errors: Vec::new(),
        observer: Some(Box::new(SharedObserver {
            data: obs_data.clone(),
        })),
    };
    let res = run_with_env(&args, &mut env);
    let (exit_code, error_message) = match &res {
        Ok(_) => (0i64, Value::Null),
        Err(e) => (1i64, Value::String(norm_cwd(e, &dirs))),
    };
    let stdout: Vec<Value> = env
        .logs
        .iter()
        .map(|l| Value::String(norm_cwd(l, &dirs)))
        .collect();
    let parsed = parse_wallet_profiles_run(&env.logs);
    let gw = gateway.inner.borrow();
    let attempts = jobj(vec![
        ("ticksPage", jnum(gw.attempts_ticks as f64)),
        ("maxId", jnum(gw.attempts_maxid as f64)),
        ("tokenProfiles", jnum(gw.attempts_tp as f64)),
        ("upsert", jnum(gw.attempts_upsert as f64)),
    ]);
    let upserts = jval(&JsVal::array(gw.upserts.clone()));
    let page_after_ids = Value::Array(gw.page_after_ids.clone());
    drop(gw);
    let sleeps = Value::Array(slept.borrow().iter().map(|v| jnum(*v)).collect());
    let obs = obs_data.borrow();
    let bucket_files: Vec<Value> = obs
        .buckets
        .iter()
        .map(|(name, lines)| {
            jobj(vec![
                ("name", Value::String(name.clone())),
                (
                    "lines",
                    Value::Array(lines.iter().cloned().map(Value::String).collect()),
                ),
            ])
        })
        .collect();
    let checkpoint_removed = match &obs.checkpoint_removed {
        Some(rows) => {
            let round_tripped: Vec<JsVal> = rows
                .iter()
                .map(|r| {
                    let s = r.js_json_stringify();
                    serde_json::from_str::<Value>(&s)
                        .map(|v| decode_v(&v))
                        .unwrap_or(JsVal::Null)
                })
                .collect();
            jval(&JsVal::array(round_tripped))
        }
        None => Value::Null,
    };
    let offline_cache_removed = obs.offline_cache_removed;
    drop(obs);
    let spill_dir_exists_after = spill_dir.exists();
    let checkpoint_exists_after = ckpt.exists();
    rm_rf(&workdir);
    jobj(vec![
        ("exitCode", jnum(exit_code as f64)),
        ("stdout", Value::Array(stdout)),
        ("errorMessage", error_message),
        ("upserts", upserts),
        ("attempts", attempts),
        ("sleeps", sleeps),
        ("pageAfterIds", page_after_ids),
        ("bucketFiles", Value::Array(bucket_files)),
        ("checkpointRemoved", checkpoint_removed),
        ("offlineCacheRemoved", Value::Bool(offline_cache_removed)),
        ("spillDirExistsAfter", Value::Bool(spill_dir_exists_after)),
        ("checkpointExistsAfter", Value::Bool(checkpoint_exists_after)),
        ("parsed", parsed),
    ])
}

// ───────────────────────── tick cache fixture interpreter (#19) ─────────────────────────

fn is_io_err_msg(msg: &str) -> bool {
    let low = msg.to_lowercase();
    [
        "gzip",
        "zlib",
        "header check",
        "unexpected end",
        "incorrect data check",
        "json.parse",
        "unexpected token",
        "expected value",
        "invalid",
        "not valid json",
    ]
    .iter()
    .any(|k| low.contains(k))
}

fn norm_cache_err(e: &str) -> String {
    const WRAP: &str = "global tick cache 读失败已删除，请重跑: ";
    if let Some(inner) = e.strip_prefix(WRAP) {
        let n = if is_io_err_msg(inner) { "<io-error>" } else { inner };
        return format!("{}{}", WRAP, n);
    }
    if is_io_err_msg(e) {
        "<io-error>".to_string()
    } else {
        e.to_string()
    }
}

fn state_of(workdir: &Path, compact: bool) -> Value {
    let cache_dir = workdir.join("data").join("tick-cache");
    let data_path = cache_dir.join("global-wallet-profiles.jsonl.gz");
    let meta_path = cache_dir.join("global-wallet-profiles.meta.json");
    let meta_val: Value = if meta_path.exists() {
        match fs::read_to_string(&meta_path)
            .ok()
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        {
            None => Value::String("malformed".to_string()),
            Some(parsed) => {
                let obj = parsed.as_object();
                let get_or_missing = |k: &str| -> Value {
                    match obj.and_then(|m| m.get(k)) {
                        Some(v) => v.clone(),
                        None => Value::String("__MISSING__".to_string()),
                    }
                };
                let gzip_matches = obj
                    .and_then(|m| m.get("gzipBytes"))
                    .and_then(|v| v.as_f64())
                    .map(|n| {
                        data_path
                            .metadata()
                            .map(|md| n == md.len() as f64)
                            .unwrap_or(false)
                    })
                    .unwrap_or(false);
                jobj(vec![
                    ("maxId", get_or_missing("maxId")),
                    ("rows", get_or_missing("rows")),
                    ("savedAt", get_or_missing("savedAt")),
                    ("columnsTag", get_or_missing("columnsTag")),
                    ("gzipBytesMatches", Value::Bool(gzip_matches)),
                ])
            }
        }
    } else {
        Value::Null
    };
    let data_rows: Value = if data_path.exists() {
        match fs::read(&data_path).ok().and_then(|b| gunzip(&b).ok()) {
            None => Value::String("corrupt".to_string()),
            Some(bytes) => {
                let text = String::from_utf8_lossy(&bytes);
                let mut rows: Vec<Value> = Vec::new();
                let mut bad = false;
                for line in text.split('\n') {
                    if line.is_empty() {
                        continue;
                    }
                    match serde_json::from_str::<Value>(line) {
                        Ok(v) => rows.push(v),
                        Err(_) => {
                            bad = true;
                            break;
                        }
                    }
                }
                if bad {
                    Value::String("corrupt".to_string())
                } else if compact {
                    let first_id = rows
                        .first()
                        .and_then(|r| r.as_object())
                        .map(|m| m.get("id").cloned().unwrap_or(Value::Null))
                        .unwrap_or(Value::Null);
                    let last_id = rows
                        .last()
                        .and_then(|r| r.as_object())
                        .map(|m| m.get("id").cloned().unwrap_or(Value::Null))
                        .unwrap_or(Value::Null);
                    jobj(vec![
                        ("count", jnum(rows.len() as f64)),
                        ("firstId", first_id),
                        ("lastId", last_id),
                    ])
                } else {
                    Value::Array(rows)
                }
            }
        }
    } else {
        Value::Null
    };
    jobj(vec![
        ("dataExists", Value::Bool(data_path.exists())),
        ("metaExists", Value::Bool(meta_path.exists())),
        ("meta", meta_val),
        ("dataRows", data_rows),
    ])
}

struct ScenarioSource {
    pages: Vec<Vec<JsVal>>,
    idx: usize,
    fail_at: Option<usize>,
    page_err: String,
    dbmax_kind: String,
    dbmax_value: Option<f64>,
    dbmax_msg: String,
    dbmax_calls: usize,
    fetch_calls: Vec<Value>,
}

impl richer_cli::wallet_profiles::CacheSource for ScenarioSource {
    fn fetch_page(&mut self, after_id: Option<f64>) -> Result<Vec<JsVal>, String> {
        self.idx += 1;
        self.fetch_calls.push(jobj(vec![(
            "afterId",
            match after_id {
                Some(v) => jnum(v),
                None => Value::Null,
            },
        )]));
        if self.fail_at == Some(self.idx) {
            return Err(self.page_err.clone());
        }
        Ok(self.pages.get(self.idx - 1).cloned().unwrap_or_default())
    }
    fn db_max_id(&mut self) -> Result<Option<f64>, String> {
        self.dbmax_calls += 1;
        if self.dbmax_kind == "err" {
            return Err(self.dbmax_msg.clone());
        }
        Ok(self.dbmax_value)
    }
}

fn run_tick_cache_scenario(fx: &Value) -> Value {
    let spec = &fx["spec"];
    let workdir = tmp_dir("tc");
    let clock: Rc<dyn Clock> = Rc::new(FixedClock::new(FROZEN));
    let log_buf: Rc<RefCell<Vec<String>>> = Rc::new(RefCell::new(Vec::new()));
    let mut cache = GlobalTickCache::new(workdir.clone(), clock, log_buf.clone());
    let cache_dir = workdir.join("data").join("tick-cache");
    let data_path = cache_dir.join("global-wallet-profiles.jsonl.gz");
    let meta_path = cache_dir.join("global-wallet-profiles.meta.json");
    let steps = spec["steps"].as_array().cloned().unwrap_or_default();
    let mut out_steps: Vec<Value> = Vec::new();
    for step_v in steps.iter() {
        let step = decode_v(step_v);
        let op = str_of(&prop(&step, "op"));
        match op.as_str() {
            "writeCache" | "writeCorrupt" => {
                fs::create_dir_all(&cache_dir).expect("mkdir cache");
                let corrupt = op == "writeCorrupt" || prop(&step, "corruptData").js_truthy();
                let rows: Vec<JsVal> = match prop(&step, "rows") {
                    JsVal::Array(a) => a.to_vec(),
                    _ => Vec::new(),
                };
                let bytes: Vec<u8> = if corrupt {
                    let cb = prop(&step, "corruptBytes");
                    let s = if cb.is_nullish() {
                        "not gzip data".to_string()
                    } else {
                        str_of(&cb)
                    };
                    s.into_bytes()
                } else if !prop(&step, "rawBody").is_nullish() {
                    gzip(str_of(&prop(&step, "rawBody")).as_bytes())
                } else {
                    let body: String = rows
                        .iter()
                        .map(|r| format!("{}\n", r.js_json_stringify()))
                        .collect();
                    gzip(body.as_bytes())
                };
                fs::write(&data_path, &bytes).expect("write data");
                let meta = prop(&step, "meta");
                let malformed = prop(&meta, "malformed");
                if malformed.js_truthy() {
                    fs::write(&meta_path, str_of(&malformed).as_bytes()).expect("write malformed");
                } else if !prop(&meta, "skip").js_truthy() {
                    let mut entries: Vec<(String, JsVal)> = Vec::new();
                    let max_raw = prop(&meta, "maxId");
                    if !(matches!(&max_raw, JsVal::String(s) if s == "__missing__")) {
                        let val = if max_raw.is_nullish() {
                            let mx = rows
                                .iter()
                                .map(|r| {
                                    let n = to_num(&prop(r, "id"));
                                    if n.is_finite() { n } else { 0.0 }
                                })
                                .fold(0.0, f64::max);
                            JsVal::Number(mx)
                        } else {
                            max_raw
                        };
                        entries.push(("maxId".to_string(), val));
                    }
                    let rows_raw = prop(&meta, "rows");
                    if !(matches!(&rows_raw, JsVal::String(s) if s == "__missing__")) {
                        let val = if rows_raw.is_nullish() {
                            JsVal::Number(rows.len() as f64)
                        } else {
                            rows_raw
                        };
                        entries.push(("rows".to_string(), val));
                    }
                    let gz_raw = prop(&meta, "gzipBytes");
                    let gz_val = if has_prop(&meta, "gzipBytes") && !gz_raw.is_nullish() {
                        JsVal::Number(to_num(&gz_raw))
                    } else {
                        let d_raw = prop(&meta, "sizeDelta");
                        let delta = if d_raw.js_truthy() { to_num(&d_raw) } else { 0.0 };
                        JsVal::Number(bytes.len() as f64 + delta)
                    };
                    entries.push(("gzipBytes".to_string(), gz_val));
                    let saved_raw = prop(&meta, "savedAt");
                    let saved_val = if saved_raw.is_nullish() {
                        JsVal::String(to_iso_string(FROZEN).unwrap_or_default())
                    } else {
                        saved_raw
                    };
                    entries.push(("savedAt".to_string(), saved_val));
                    let ct_raw = prop(&meta, "columnsTag");
                    if !(matches!(&ct_raw, JsVal::String(s) if s == "__missing__")) {
                        let val = if matches!(&ct_raw, JsVal::Undefined) {
                            JsVal::String("tag".to_string())
                        } else {
                            ct_raw
                        };
                        entries.push(("columnsTag".to_string(), val));
                    }
                    fs::write(&meta_path, JsVal::object_from(entries).js_json_stringify())
                        .expect("write meta");
                }
                if prop(&step, "removeData").js_truthy() {
                    let _ = fs::remove_file(&data_path);
                }
                if prop(&step, "removeMeta").js_truthy() {
                    let _ = fs::remove_file(&meta_path);
                }
                let compact = prop(&step, "compact").js_truthy();
                out_steps.push(jobj(vec![
                    ("op", Value::String(op)),
                    ("state", state_of(&workdir, compact)),
                ]));
            }
            "removeFile" => {
                let which = str_of(&prop(&step, "file"));
                if which == "data" {
                    let _ = fs::remove_file(&data_path);
                } else if which == "meta" {
                    let _ = fs::remove_file(&meta_path);
                }
                out_steps.push(jobj(vec![
                    ("op", Value::String(op)),
                    ("state", state_of(&workdir, prop(&step, "compact").js_truthy())),
                ]));
            }
            "state" => {
                out_steps.push(jobj(vec![
                    ("op", Value::String(op)),
                    ("state", state_of(&workdir, prop(&step, "compact").js_truthy())),
                ]));
            }
            "clear" => {
                cache.clear();
                out_steps.push(jobj(vec![
                    ("op", Value::String(op)),
                    ("state", state_of(&workdir, prop(&step, "compact").js_truthy())),
                ]));
            }
            "forEachTick" => {
                let log_start = log_buf.borrow().len();
                let pages: Vec<Vec<JsVal>> = match prop(&step, "pages") {
                    JsVal::Array(ps) => ps
                        .iter()
                        .map(|p| match p {
                            JsVal::Array(a) => a.to_vec(),
                            _ => Vec::new(),
                        })
                        .collect(),
                    _ => Vec::new(),
                };
                let dbmax = prop(&step, "dbMax");
                let kind = str_of(&prop(&dbmax, "kind"));
                let dbmax_value = match prop(&dbmax, "value") {
                    JsVal::Number(n) => Some(n),
                    _ => None,
                };
                let dbmax_msg = {
                    let m = prop(&dbmax, "message");
                    if m.is_nullish() { "dbmax boom".to_string() } else { str_of(&m) }
                };
                let fail_at = match prop(&step, "failPageAt") {
                    JsVal::Number(n) => Some(n as usize),
                    _ => None,
                };
                let page_err = {
                    let m = prop(&step, "pageErrorMessage");
                    if m.is_nullish() { "page boom".to_string() } else { str_of(&m) }
                };
                let mut source = ScenarioSource {
                    pages,
                    idx: 0,
                    fail_at,
                    page_err,
                    dbmax_kind: kind,
                    dbmax_value,
                    dbmax_msg,
                    dbmax_calls: 0,
                    fetch_calls: Vec::new(),
                };
                let mut visited: Vec<JsVal> = Vec::new();
                let visit_throw_raw = prop(&step, "visitThrowAtId");
                let visit_throw_at = if visit_throw_raw.is_nullish() { None } else { Some(visit_throw_raw) };
                let visit_err = {
                    let m = prop(&step, "visitErrorMessage");
                    if m.is_nullish() { "visit boom".to_string() } else { str_of(&m) }
                };
                let mut visit = |row: &JsVal| -> Result<(), String> {
                    let id = prop(row, "id");
                    visited.push(id.clone());
                    if let Some(t) = &visit_throw_at {
                        let same = match (t, &id) {
                            (JsVal::Number(a), JsVal::Number(b)) => a == b,
                            _ => false,
                        };
                        if same {
                            return Err(visit_err.clone());
                        }
                    }
                    Ok(())
                };
                let observe_gap = prop(&step, "observeGap").js_truthy();
                let gap_throw_at = match prop(&step, "gapThrowAt") {
                    JsVal::Number(n) => Some(n as usize),
                    _ => None,
                };
                let gap_err = {
                    let m = prop(&step, "gapErrorMessage");
                    if m.is_nullish() { "gap boom".to_string() } else { str_of(&m) }
                };
                let mut gap_calls: usize = 0;
                let mut gap_closure = || -> Result<(), String> {
                    gap_calls += 1;
                    if gap_throw_at == Some(gap_calls) {
                        return Err(gap_err.clone());
                    }
                    Ok(())
                };
                let gap_opt: Option<&mut dyn FnMut() -> Result<(), String>> = if observe_gap {
                    Some(&mut gap_closure)
                } else {
                    None
                };
                let columns_tag_raw = prop(&step, "columnsTag");
                let columns_tag = match &columns_tag_raw {
                    JsVal::String(s) => Some(s.clone()),
                    _ => None,
                };
                let res = cache.for_each_tick(
                    &mut source,
                    &mut visit,
                    gap_opt,
                    columns_tag.as_deref(),
                );
                let (result_val, error_val) = match res {
                    Ok(r) => (
                        jval(&JsVal::object_pairs([
                            ("source", JsVal::str(r.source.as_str())),
                            ("rows", JsVal::Number(r.rows as f64)),
                            ("maxId", JsVal::Number(r.max_id)),
                        ])),
                        Value::Null,
                    ),
                    Err(e) => (Value::Null, Value::String(norm_cache_err(&e))),
                };
                let logs_all: Vec<String> = log_buf.borrow().clone();
                let logs: Vec<Value> = logs_all[log_start..]
                    .iter()
                    .map(|m| {
                        let lvl = if m.starts_with("[GlobalTickCache] FRESH 读失败") {
                            "error"
                        } else {
                            "info"
                        };
                        let norm = {
                            const P: &str = "[GlobalTickCache] FRESH 读失败(";
                            if let Some(rest) = m.strip_prefix(P) {
                                if let Some(end) = rest.find(") →") {
                                    let inner = &rest[..end];
                                    if is_io_err_msg(inner) {
                                        format!("{}<io-error>) → 删缓存（下次重拉），本次中止", P)
                                    } else {
                                        m.clone()
                                    }
                                } else {
                                    m.clone()
                                }
                            } else {
                                m.clone()
                            }
                        };
                        Value::String(format!("{}:{}", lvl, norm))
                    })
                    .collect();
                out_steps.push(jobj(vec![
                    ("op", Value::String("forEachTick".to_string())),
                    ("result", result_val),
                    ("error", error_val),
                    ("visited", jval(&JsVal::array(visited))),
                    ("fetchCalls", Value::Array(source.fetch_calls.clone())),
                    ("dbMaxCalls", jnum(source.dbmax_calls as f64)),
                    ("gapCalls", jnum(gap_calls as f64)),
                    ("logs", Value::Array(logs)),
                ]));
            }
            other => panic!("unknown tick-cache step {}", other),
        }
    }
    rm_rf(&workdir);
    jobj(vec![("steps", Value::Array(out_steps))])
}

// ───────────────────────── tests ─────────────────────────

#[test]
fn wallet_cli_bucket_hash_and_wallet_key() {
    assert_eq!(bucket_of("0x0000000000000000000000000000000000000000"), 8);
    assert_eq!(bucket_of("0x1111111111111111111111111111111111111111"), 8);
    assert_eq!(bucket_of("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"), 56);
    assert_eq!(bucket_of("0xffffffffffffffffffffffffffffffffffffffff"), 56);
    assert_eq!(bucket_of("0x1de460f363af910f51726def188f9004276bf4bc"), 9);
    let t = JsVal::object_pairs([
        ("sender_address", JsVal::str("0xS")),
        ("trader_address", JsVal::str("0xT")),
    ]);
    assert_eq!(str_of(&wallet_key(&t)), "0xS");
    let t2 = JsVal::object_pairs([
        ("sender_address", JsVal::Null),
        ("trader_address", JsVal::str("0xT")),
    ]);
    assert_eq!(str_of(&wallet_key(&t2)), "0xT");
    let t3 = JsVal::object_pairs([
        ("sender_address", JsVal::str("")),
        ("trader_address", JsVal::Null),
    ]);
    assert!(wallet_key(&t3).is_nullish());
}

#[test]
fn wallet_cli_visitor_filters_nan_days_guard() {
    let ticks = JsVal::array(vec![
        JsVal::object_pairs([
            ("sender_address", JsVal::str("0xW")),
            ("token_address", JsVal::str("TOK")),
            ("block_time", JsVal::Number(FROZEN)),
        ]),
        JsVal::object_pairs([
            ("sender_address", JsVal::Null),
            ("trader_address", JsVal::Null),
            ("token_address", JsVal::str("TOK")),
            ("block_time", JsVal::Number(FROZEN)),
        ]),
        JsVal::object_pairs([
            ("sender_address", JsVal::str("0xW")),
            ("token_address", JsVal::Null),
            ("block_time", JsVal::Number(FROZEN)),
        ]),
        JsVal::object_pairs([
            ("sender_address", JsVal::str("0xW")),
            ("token_address", JsVal::str("TOK")),
            ("price_outlier", JsVal::Bool(true)),
            ("block_time", JsVal::Number(FROZEN)),
        ]),
        JsVal::object_pairs([
            ("sender_address", JsVal::str("0xW")),
            ("token_address", JsVal::str("TOK")),
            ("block_time", JsVal::str("bad")),
        ]),
    ]);
    let mut v = Visitor::new(Some(FROZEN + 1000.0), "count");
    let mut calls: Vec<(f64, String)> = Vec::new();
    let mut logs = Vec::new();
    if let JsVal::Array(arr) = ticks {
        for t in arr.iter() {
            let mut cb = |_t: &JsVal, bt: f64, w: &JsVal| calls.push((bt, str_of(w)));
            v.visit(t, &mut cb, &mut logs).expect("visit");
        }
    }
    assert_eq!(calls.len(), 1);
    assert!(calls[0].0.is_nan());
    assert_eq!(calls[0].1, "0xW");
    let mut g = Visitor::new(None, "guard");
    g.seen = 20_000_000;
    let mut cb = |_t: &JsVal, _bt: f64, _w: &JsVal| {};
    let err = g
        .visit(&JsVal::object(), &mut cb, &mut Vec::new())
        .expect_err("guard");
    assert_eq!(
        err,
        "护栏触发：guard 遍历读到 20000001 行 > MAX_TOTAL_TICKS=20000000 —— 全表体量超预期，中止（优化方案见脚本头注 R2）"
    );
}

#[test]
fn wallet_cli_normalize_token_profile_row() {
    let r = JsVal::object_pairs([
        ("category", JsVal::str("")),
        (
            "profile",
            JsVal::object_pairs([
                ("category", JsVal::str("quality")),
                ("first_tick_time", JsVal::str("2025-09-22T00:00:00.000Z")),
            ]),
        ),
    ]);
    let n = normalize_token_profile_row(&r).expect("norm");
    assert_eq!(str_of(&prop(&n, "category")), "quality");
    assert_eq!(to_num(&prop(&n, "firstTickTime")), 1_758_499_200_000.0);
    let bad = JsVal::object_pairs([(
        "profile",
        JsVal::object_pairs([("first_tick_time", JsVal::str("bad"))]),
    )]);
    let b = normalize_token_profile_row(&bad).expect("norm");
    assert!(to_num(&prop(&b, "firstTickTime")).is_nan());
}

#[test]
fn wallet_cli_dryrun_arg_quirks() {
    let p = |a: &[&str]| parse_cli_args(&a.iter().map(|s| s.to_string()).collect::<Vec<_>>());
    let d = p(&["--dry-run", "false"]).expect("parse");
    assert!(!d.dry_run);
    assert!(p(&["--dry-run"]).expect("parse").dry_run);
    assert!(p(&["--dry-run", "true"]).expect("parse").dry_run);
    assert!(!p(&["--resume", "false"]).expect("parse").resume);
    assert_eq!(
        p(&["--threshold", "abc"]).unwrap_err(),
        "--threshold 非法: abc"
    );
    assert_eq!(p(&["--threshold"]).unwrap_err(), "--threshold 非法: true");
    assert_eq!(p(&["--threshold", "0"]).unwrap_err(), "--threshold 非法: 0");
    assert_eq!(p(&["--days", "0"]).unwrap_err(), "--days 非法: 0");
    assert_eq!(p(&["--days", "abc"]).unwrap_err(), "--days 非法: abc");
    assert!(p(&["--days", "--threshold", "1"]).expect("parse").days.is_none());
    assert_eq!(p(&["--threshold", "3.9"]).expect("parse").threshold, 3.0);
}

fn run_cli_fixture_by_id(id: &str) -> Value {
    let root = fixture_root();
    let list = root["cliFixtures"].as_array().expect("cliFixtures");
    let fx = list
        .iter()
        .find(|f| f["id"].as_str() == Some(id))
        .unwrap_or_else(|| panic!("cli fixture {} not found", id));
    let got = run_cli_scenario(fx);
    if let Err(msg) = compare_and_report(id, &fx["expect"], &got) {
        panic!("{}", msg);
    }
    got
}

#[test]
fn wallet_cli_pipeline_stage_protocol() {
    run_cli_fixture_by_id("wallet-cli-pipeline-001");
    run_cli_fixture_by_id("wallet-cli-pipeline-days-window-001");
    run_cli_fixture_by_id("wallet-cli-pipeline-dryrun-001");
}

#[test]
fn wallet_cli_spill_buckets_64() {
    run_cli_fixture_by_id("wallet-cli-spill-buckets-001");
}

#[test]
fn wallet_cli_checkpoint_resume_roundtrip() {
    run_cli_fixture_by_id("wallet-cli-pipeline-resume-001");
    run_cli_fixture_by_id("wallet-cli-pipeline-stale-cache-001");
}

#[test]
fn wallet_cli_retry_3_vs_6() {
    run_cli_fixture_by_id("wallet-cli-retry-001");
    run_cli_fixture_by_id("wallet-cli-retry-final-fail-001");
    run_cli_fixture_by_id("wallet-cli-upsert-retry-fail-001");
    run_cli_fixture_by_id("wallet-cli-dbmax-retry-fresh-001");
}

#[test]
fn wallet_cli_fixtures_parity() {
    let root = fixture_root();
    let list = root["cliFixtures"].as_array().expect("cliFixtures");
    assert_eq!(list.len(), 21, "cli fixture count drift");
    for fx in list {
        let id = fx["id"].as_str().unwrap_or("?");
        let got = run_cli_scenario(fx);
        if let Err(msg) = compare_and_report(id, &fx["expect"], &got) {
            panic!("{}", msg);
        }
    }
}

#[test]
fn wallet_cli_tick_cache_state_machine() {
    let root = fixture_root();
    let list = root["tickCacheFixtures"].as_array().expect("tickCacheFixtures");
    assert_eq!(list.len(), 20, "tick cache fixture count drift");
    for fx in list {
        let id = fx["id"].as_str().unwrap_or("?");
        let got = run_tick_cache_scenario(fx);
        if let Err(msg) = compare_and_report(id, &fx["expect"], &got) {
            panic!("{}", msg);
        }
    }
}

#[test]
fn wallet_cli_visitor_guard_fixture_matches_pure() {
    let mut g = Visitor::new(None, "guard");
    g.seen = 20_000_000;
    let err = g
        .visit(&JsVal::object(), &mut |_, _, _| {}, &mut Vec::new())
        .unwrap_err();
    assert!(err.contains("MAX_TOTAL_TICKS=20000000"));
    let _ = cli_pure::BUCKETS;
}


#[test]
fn wallet_cli_fresh_corrupt_cache_logs_to_errors_stream() {
    // QA N3: JS GlobalTickCache default logger `error: console.error` → FRESH
    // read failure goes to stderr, not stdout. `run_with_env` exposes it in
    // `env.errors` (binary prints those with eprintln).
    let workdir = tmp_dir("fresh-corrupt");
    let cache_dir = workdir.join("data").join("tick-cache");
    fs::create_dir_all(&cache_dir).expect("mkdir cache");
    let data = cache_dir.join(format!("{}.jsonl.gz", richer_cli::wallet_profiles::CACHE_KEY));
    let meta = cache_dir.join(format!("{}.meta.json", richer_cli::wallet_profiles::CACHE_KEY));
    let corrupt = b"not-a-gzip-stream";
    fs::write(&data, corrupt).expect("write corrupt");
    fs::write(
        &meta,
        json!({
            "maxId": 1, "rows": 1, "gzipBytes": corrupt.len(),
            "savedAt": "2025-10-09T00:00:00.000Z", "columnsTag": SELECT_COLS
        })
        .to_string(),
    )
    .expect("write meta");
    let spec = json!({
        "args": ["--threshold", "1"],
        "ticks": [{
            "id": 1, "token_address": "0xT", "sender_address": "0xW",
            "trader_address": null, "trade_type": "buy", "bnb_amount": 1.0,
            "price_usd": 0.5, "token_amount": 100.0, "block_time": "2025-10-09T00:00:00.000Z",
            "block_number": 1, "experiment_id": null
        }],
        "tokenProfiles": []
    });
    let clock: Rc<dyn Clock> = Rc::new(FixedClock::new(FROZEN));
    let gateway = SharedGateway::new(FakeGateway::from_spec(&spec));
    let mut env = CliEnv {
        workdir: workdir.clone(),
        clock,
        sleeper: Box::new(FakeSleeper {
            slept: Rc::new(RefCell::new(Vec::new())),
        }),
        gateway: Box::new(gateway),
        logs: Vec::new(),
        errors: Vec::new(),
        observer: None,
    };
    let args: Vec<String> = vec!["--threshold".into(), "1".into()];
    let res = run_with_env(&args, &mut env);
    if res.is_ok() { panic!("expected error, got {:?}; logs={:?} errors={:?}", res, env.logs, env.errors); }
    let err = res.unwrap_err();
    assert!(err.contains("global tick cache 读失败已删除"), "{}", err);
    assert!(
        env.errors.iter().any(|l| l.contains("[GlobalTickCache] FRESH 读失败")),
        "errors={:?}",
        env.errors
    );
    assert!(
        !env.logs.iter().any(|l| l.contains("FRESH 读失败")),
        "log stream must not carry error line: {:?}",
        env.logs
    );
    assert!(!data.exists() && !meta.exists(), "corrupt cache should be dropped");
    rm_rf(&workdir);
}
