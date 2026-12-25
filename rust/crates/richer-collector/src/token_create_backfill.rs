//! Port of `src/collectors/token-create-backfill.js` (spec §10).

use std::cell::Cell;
use std::collections::{HashMap, HashSet, VecDeque};
use std::rc::Rc;

use richer_core::jsnum;
use serde_json::{Map, Value};

use crate::config::{resolve_ankr_http_from_env, EnvConfig};
use crate::sinks::{Callbacks, ChainRpc, Clock, DbClient, Logger, RawLog, SelectQuery, Sleeper};
use crate::types::{format_ether_f64, js_number_of, js_number_to_hex, js_string_of, truthy};

#[derive(Debug, Clone, PartialEq)]
pub struct BackfillConfig {
    pub enabled: bool,
    pub max_blocks: f64,
    pub overlap_blocks: f64,
    pub chunk_blocks: f64,
    pub rpc_url: Option<String>,
}

impl BackfillConfig {
    pub fn defaults() -> Self {
        Self {
            enabled: true,
            max_blocks: 20000.0,
            overlap_blocks: 50.0,
            chunk_blocks: 5000.0,
            rpc_url: None,
        }
    }
}

fn is_number_integer(v: &Value) -> bool {
    match v {
        Value::Number(n) => match n.as_f64() {
            Some(x) => x.is_finite() && x.fract() == 0.0,
            None => false,
        },
        _ => false,
    }
}

fn json_stringify(v: &Value) -> String {
    serde_json::to_string(v).unwrap_or_else(|_| "null".to_string())
}

/// `normalizeTokenCreateBackfillConfig(raw)` (spec §10.1).
pub fn normalize_token_create_backfill_config(raw: Option<&Value>) -> Result<BackfillConfig, String> {
    match raw {
        None | Some(Value::Null) => Ok(BackfillConfig::defaults()),
        Some(Value::Bool(false)) => {
            let mut c = BackfillConfig::defaults();
            c.enabled = false;
            Ok(c)
        }
        Some(Value::Bool(true)) => Ok(BackfillConfig::defaults()),
        Some(Value::Array(_)) => Err("tokenCreateBackfill 配置须为对象、boolean 或 false".to_string()),
        Some(Value::Object(map)) => {
            let mut cfg = BackfillConfig::defaults();
            if let Some(v) = map.get("enabled") {
                match v {
                    Value::Bool(b) => cfg.enabled = *b,
                    other => {
                        return Err(format!(
                            "tokenCreateBackfill.enabled 须为 boolean，实际 {}",
                            json_stringify(other)
                        ))
                    }
                }
            }
            if let Some(v) = map.get("maxBlocks") {
                if !is_number_integer(v) || v.as_f64().unwrap_or(0.0) <= 0.0 {
                    return Err(format!(
                        "tokenCreateBackfill.maxBlocks 须为正整数，实际 {}",
                        json_stringify(v)
                    ));
                }
                cfg.max_blocks = v.as_f64().unwrap_or(0.0);
            }
            if let Some(v) = map.get("chunkBlocks") {
                if !is_number_integer(v) || v.as_f64().unwrap_or(0.0) <= 0.0 {
                    return Err(format!(
                        "tokenCreateBackfill.chunkBlocks 须为正整数，实际 {}",
                        json_stringify(v)
                    ));
                }
                cfg.chunk_blocks = v.as_f64().unwrap_or(0.0);
            }
            if let Some(v) = map.get("overlapBlocks") {
                if !is_number_integer(v) || v.as_f64().unwrap_or(-1.0) < 0.0 {
                    return Err(format!(
                        "tokenCreateBackfill.overlapBlocks 须为非负整数，实际 {}",
                        json_stringify(v)
                    ));
                }
                cfg.overlap_blocks = v.as_f64().unwrap_or(0.0);
            }
            if let Some(v) = map.get("rpcUrl") {
                match v {
                    Value::Null => cfg.rpc_url = None,
                    Value::String(s) => cfg.rpc_url = Some(s.clone()),
                    _ => return Err("tokenCreateBackfill.rpcUrl 须为字符串或 null".to_string()),
                }
            }
            Ok(cfg)
        }
        Some(Value::Number(_)) | Some(Value::String(_)) => {
            Err("tokenCreateBackfill 配置须为对象、boolean 或 false".to_string())
        }
    }
}

/// `resolveAnkrHttpFromEnv()` (BF:76-82).
pub fn resolve_ankr_http_from_env_compat(env: &EnvConfig) -> Option<String> {
    resolve_ankr_http_from_env(env)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PlannedRange {
    pub from_block: i64,
    pub to_block: i64,
    pub truncated: bool,
}

/// `planTokenCreateBackfillRange` (BF:61-73).
pub fn plan_token_create_backfill_range(
    watermark_block: f64,
    head_block: f64,
    overlap_blocks: f64,
    max_blocks: f64,
) -> Option<PlannedRange> {
    if !watermark_block.is_finite() || watermark_block < 0.0 {
        return None;
    }
    if !head_block.is_finite() || head_block < 0.0 {
        return None;
    }
    let from0 = crate::types::js_max2(0.0, jsnum::floor(watermark_block) - overlap_blocks);
    let mut from_block = from0;
    let to_block = jsnum::floor(head_block);
    if from_block > to_block {
        return None;
    }
    let mut truncated = false;
    if to_block - from_block + 1.0 > max_blocks {
        from_block = to_block - max_blocks + 1.0;
        truncated = true;
    }
    Some(PlannedRange {
        from_block: from_block as i64,
        to_block: to_block as i64,
        truncated,
    })
}

/// `loadTokenCreateWatermark(supabase, platform)` (BF:85-98).
/// Query orders by `block_time` desc (not blockNumber); null block_time ordering
/// mirrors JS/PostgREST semantics (OQ Q10 — unchanged).
pub fn load_token_create_watermark<D: DbClient + ?Sized>(
    db: &mut D,
    platform: &str,
) -> Result<Option<f64>, String> {
    let query = SelectQuery::new("wss_events", &["payload", "block_time"])
        .eq("kind", Value::String("token_create".to_string()))
        .eq("platform", Value::String(platform.to_string()))
        .order("block_time", false)
        .limit(1);
    let data = db
        .select(&query)
        .map_err(|e| format!("读取 token_create 水位失败: {}", e.message))?;
    let row = match data.first() {
        Some(r) => r,
        None => return Ok(None),
    };
    let payload = row.get("payload");
    let bn_val = payload.and_then(|p| p.get("blockNumber"));
    let bn = js_number_of(bn_val);
    if !bn.is_finite() || bn <= 0.0 {
        return Ok(None);
    }
    Ok(Some(jsnum::floor(bn)))
}

pub struct BackfillOpts<'a, 'r, R, D, C, L, F>
where
    R: ChainRpc + ?Sized,
    D: DbClient + ?Sized,
    C: Callbacks + ?Sized,
    L: Logger + ?Sized,
    F: FnMut(&Value, f64) -> Result<Option<Value>, String>,
{
    pub platform: String,
    pub module_name: String,
    pub addresses: Vec<String>,
    pub topic0: String,
    pub decode_log: &'a mut F,
    pub callbacks: &'a mut C,
    pub logger: &'a L,
    pub config: BackfillConfig,
    pub rpc: Option<&'r mut R>,
    pub db: Option<&'a mut D>,
    pub dry_run: bool,
    pub range_override: Option<Value>,
}

fn skipped(kind: &str) -> Value {
    let mut m = Map::new();
    m.insert("skipped".to_string(), Value::String(kind.to_string()));
    Value::Object(m)
}

fn number_json(x: f64) -> Value {
    if x.is_finite() {
        if x.fract() == 0.0 && x.abs() <= 9007199254740991.0 {
            Value::from(x as i64)
        } else {
            Value::from(x)
        }
    } else {
        Value::Null
    }
}

fn fmt_num(x: f64) -> String {
    jsnum::number_to_string(x)
}

/// `backfillMissedTokenCreates(opts)` (BF:131-279).
fn backfill_missed_token_creates_inner<'a, 'r, R, D, C, L, F>(
    opts: BackfillOpts<'a, 'r, R, D, C, L, F>,
    sleeper: &dyn Sleeper,
    clock: &dyn Clock,
) -> Result<Value, String>
where
    R: ChainRpc + ?Sized,
    D: DbClient + ?Sized,
    C: Callbacks + ?Sized,
    L: Logger + ?Sized,
    F: FnMut(&Value, f64) -> Result<Option<Value>, String>,
{
    if opts.dry_run {
        return Ok(skipped("dry_run"));
    }
    let cfg = &opts.config;
    if !cfg.enabled {
        return Ok(skipped("disabled"));
    }
    if opts.addresses.is_empty() {
        return Ok(skipped("no_address"));
    }
    if !opts.callbacks.has_on_backfill_token_create() {
        return Ok(skipped("no_callback"));
    }
    let rpc = match opts.rpc {
        Some(r) => r,
        None => return Err("TokenCreate 回填缺少 provider".to_string()),
    };
    let db = match opts.db {
        Some(d) => d,
        None => return Err("TokenCreate 回填缺少 supabase client".to_string()),
    };

    let mut watermark: Option<f64> = None;
    let head: f64;
    let range: PlannedRange;
    if let Some(ro) = &opts.range_override {
        let from_raw = ro.get("fromBlock");
        let to_raw = ro.get("toBlock");
        let from_block = jsnum::floor(js_number_of(from_raw));
        let to_block = jsnum::floor(js_number_of(to_raw));
        if !from_block.is_finite()
            || !to_block.is_finite()
            || from_block < 0.0
            || from_block > to_block
        {
            return Err(format!(
                "TokenCreate 回填 rangeOverride 非法: {}",
                json_stringify(ro)
            ));
        }
        head = to_block;
        range = PlannedRange {
            from_block: from_block as i64,
            to_block: to_block as i64,
            truncated: false,
        };
    } else {
        let wm = load_token_create_watermark(db, &opts.platform)?;
        match wm {
            None => {
                opts.logger.info("TokenCreate 启动回填跳过：DB 无历史 token_create 水位");
                return Ok(skipped("no_watermark"));
            }
            Some(w) => {
                watermark = Some(w);
                head = rpc.token_create_backfill_block_number()? as f64;
                match plan_token_create_backfill_range(
                    w,
                    head,
                    cfg.overlap_blocks,
                    cfg.max_blocks,
                ) {
                    None => {
                        opts.logger.info(&format!(
                            "TokenCreate 启动回填跳过：无回填区间（水位={} head={}）",
                            fmt_num(w),
                            fmt_num(head)
                        ));
                        let mut m = Map::new();
                        m.insert("skipped".to_string(), Value::String("empty_range".to_string()));
                        m.insert("watermark".to_string(), number_json(w));
                        m.insert("head".to_string(), number_json(head));
                        return Ok(Value::Object(m));
                    }
                    Some(r) => range = r,
                }
            }
        }
    }

    if range.truncated {
        opts.logger.warn(&format!(
            "TokenCreate 启动回填区间超过 maxBlocks={}，已截断: blocks {}→{}（水位={} head={}）",
            fmt_num(cfg.max_blocks),
            range.from_block,
            range.to_block,
            match watermark {
                Some(w) => fmt_num(w),
                None => "null".to_string(),
            },
            fmt_num(head)
        ));
    }

    // getLogs chunked: all chunks must succeed before any write.
    let mut logs: Vec<RawLog> = Vec::new();
    let chunk = cfg.chunk_blocks.max(1.0) as i64;
    let mut s = range.from_block;
    while s <= range.to_block {
        let e = std::cmp::min(range.to_block, s + chunk - 1);
        let mut chunk_res: Option<Vec<RawLog>> = None;
        let mut last_err: Option<String> = None;
        for attempt in 1..=3 {
            match rpc.token_create_backfill_get_logs(
                &opts.addresses,
                s as u64,
                e as u64,
                &opts.topic0,
            ) {
                Ok(ch) => {
                    chunk_res = Some(ch);
                    last_err = None;
                    break;
                }
                Err(err) => {
                    last_err = Some(err);
                    if attempt < 3 {
                        sleeper.sleep_ms(250.0 * attempt as f64);
                    }
                }
            }
        }
        if let Some(err) = last_err {
            return Err(format!("getLogs {}-{} 失败: {}", s, e, err));
        }
        if let Some(ch) = chunk_res {
            if !ch.is_empty() {
                logs.extend(ch);
            }
        }
        s = e + 1;
    }

    let watermark_json = match watermark {
        Some(w) => number_json(w),
        None => Value::Null,
    };

    if logs.is_empty() {
        opts.logger.info(&format!(
            "TokenCreate 启动回填完成: blocks {}→{}{} {} 链上事件=0 回填补写=0",
            range.from_block,
            range.to_block,
            if range.truncated { "（截断）" } else { "" },
            match watermark {
                Some(w) => format!("水位={}", fmt_num(w)),
                None => "区间覆写".to_string(),
            }
        ));
        let mut m = Map::new();
        m.insert("fromBlock".to_string(), Value::from(range.from_block));
        m.insert("toBlock".to_string(), Value::from(range.to_block));
        m.insert("truncated".to_string(), Value::Bool(range.truncated));
        m.insert("watermark".to_string(), watermark_json);
        m.insert("logs".to_string(), Value::from(0));
        m.insert("decoded".to_string(), Value::from(0));
        m.insert("existing".to_string(), Value::from(0));
        m.insert("inserted".to_string(), Value::from(0));
        m.insert("decodeFailed".to_string(), Value::from(0));
        return Ok(Value::Object(m));
    }

    // Block timestamps: unique block numbers (insertion order), getBlock attempt x3.
    let mut block_numbers: Vec<f64> = Vec::new();
    let mut seen_bn: HashSet<i64> = HashSet::new();
    for l in &logs {
        let bn_val = l.block_number.as_ref().map(|s| Value::String(s.clone()));
        let bn = js_number_of(bn_val.as_ref());
        if bn.is_finite() {
            let key = bn as i64;
            if seen_bn.insert(key) {
                block_numbers.push(bn);
            }
        }
    }
    let mut block_ts: HashMap<i64, f64> = HashMap::new();
    // JS mapWithConcurrency(8): up to 8 workers, each runs its block through
    // up to 3 attempts (retry sleeps 200ms/400ms) and then takes the next block.
    let total_blocks = block_numbers.len();
    let workers = std::cmp::min(8usize, total_blocks);
    let mut next_idx = 0usize;
    let mut outcomes: VecDeque<(usize, usize, i32, Result<Option<f64>, String>)> = VecDeque::new();
    // (due_ms, seq, slot, task_idx, attempt_to_run)
    let mut timers: Vec<(f64, u64, usize, usize, i32)> = Vec::new();
    let mut timer_seq = 0u64;
    let mut fatal: Option<String> = None;
    for slot in 0..workers {
        if next_idx >= total_blocks {
            break;
        }
        let task_idx = next_idx;
        next_idx += 1;
        let bn_i = block_numbers[task_idx] as i64;
        let res = rpc.token_create_backfill_block_timestamp_sec(bn_i as u64);
        outcomes.push_back((slot, task_idx, 1, res));
    }
    while fatal.is_none() {
        if let Some((slot, task_idx, attempt, res)) = outcomes.pop_front() {
            let bn = block_numbers[task_idx];
            let bn_i = bn as i64;
            match res {
                Ok(Some(ts)) => {
                    block_ts.insert(bn_i, ts);
                    if next_idx < total_blocks {
                        let next_task = next_idx;
                        next_idx += 1;
                        let nbn = block_numbers[next_task] as i64;
                        let nres = rpc.token_create_backfill_block_timestamp_sec(nbn as u64);
                        outcomes.push_back((slot, next_task, 1, nres));
                    }
                }
                Ok(None) => {
                    fatal = Some(format!("getBlock {} 失败: empty", fmt_num(bn)));
                }
                Err(err) => {
                    if attempt < 3 {
                        let due = clock.now_ms() + 200.0 * attempt as f64;
                        timer_seq += 1;
                        timers.push((due, timer_seq, slot, task_idx, attempt + 1));
                    } else {
                        fatal = Some(format!("getBlock {} 失败: {}", fmt_num(bn), err));
                    }
                }
            }
            continue;
        }
        if timers.is_empty() {
            break;
        }
        let earliest = timers
            .iter()
            .map(|x| x.0)
            .fold(f64::INFINITY, f64::min);
        let now = clock.now_ms();
        if earliest > now {
            sleeper.sleep_ms(earliest - now);
        }
        let now2 = clock.now_ms().max(earliest);
        timers.sort_by(|a, b| {
            a.0.partial_cmp(&b.0)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then(a.1.cmp(&b.1))
        });
        let mut fire: Vec<(f64, u64, usize, usize, i32)> = Vec::new();
        let mut remain: Vec<(f64, u64, usize, usize, i32)> = Vec::new();
        for t in timers.drain(..) {
            if t.0 <= now2 {
                fire.push(t);
            } else {
                remain.push(t);
            }
        }
        timers = remain;
        for (_due, _seq, slot, task_idx, attempt) in fire {
            let bn_i = block_numbers[task_idx] as i64;
            let res = rpc.token_create_backfill_block_timestamp_sec(bn_i as u64);
            outcomes.push_back((slot, task_idx, attempt, res));
        }
    }
    if let Some(e) = fatal {
        return Err(e);
    }

    // Decode
    let mut decoded: Vec<Value> = Vec::new();
    let mut seen_token: HashSet<String> = HashSet::new();
    let mut decode_failed = 0i64;
    for raw in &logs {
        // JS `Number(raw.blockNumber)`: missing -> undefined -> NaN (not Number("")=0)
        let bn = match &raw.block_number {
            Some(s) => js_number_of(Some(&Value::String(s.clone()))),
            None => f64::NAN,
        };
        let ts = if bn.is_finite() {
            block_ts.get(&(bn as i64)).copied()
        } else {
            None
        };
        let ts = match ts {
            Some(t) if t.is_finite() => t,
            _ => {
                decode_failed += 1;
                continue;
            }
        };
        let li_num = match &raw.log_index {
            Some(s) if !s.is_empty() => jsnum::string_to_number(s),
            _ => 0.0,
        };
        let log_like = {
            let mut m = Map::new();
            m.insert("address".to_string(), Value::String(raw.address.clone()));
            m.insert(
                "topics".to_string(),
                Value::Array(
                    raw.topics
                        .iter()
                        .map(|t| Value::String(t.clone()))
                        .collect(),
                ),
            );
            m.insert("data".to_string(), Value::String(raw.data.clone()));
            m.insert(
                "blockNumber".to_string(),
                Value::String(format!("0x{}", js_number_to_hex(bn))),
            );
            m.insert(
                "logIndex".to_string(),
                Value::String(format!("0x{}", js_number_to_hex(li_num))),
            );
            m.insert(
                "transactionHash".to_string(),
                Value::String(raw.transaction_hash.clone()),
            );
            Value::Object(m)
        };
        let info = match (opts.decode_log)(&log_like, ts * 1000.0) {
            Ok(Some(info)) => info,
            Ok(None) => {
                decode_failed += 1;
                continue;
            }
            Err(err) => {
                decode_failed += 1;
                opts.logger.warn(&format!(
                    "TokenCreate 回填解码失败 block={} tx={}: {}",
                    fmt_num(bn),
                    raw.transaction_hash,
                    err
                ));
                continue;
            }
        };
        let token_v = info.get("token");
        if !truthy(token_v) {
            decode_failed += 1;
            continue;
        }
        let key = js_string_of(token_v).to_lowercase();
        if seen_token.contains(&key) {
            continue;
        }
        seen_token.insert(key);
        decoded.push(info);
    }

    // DB dedupe by token_address (not filtered by platform).
    let mut existing: HashSet<String> = HashSet::new();
    let token_list: Vec<String> = decoded
        .iter()
        .map(|i| js_string_of(i.get("token")).to_lowercase())
        .collect();
    let mut i = 0usize;
    while i < token_list.len() {
        let end = std::cmp::min(i + 50, token_list.len());
        let batch: Vec<Value> = token_list[i..end]
            .iter()
            .map(|t| Value::String(t.clone()))
            .collect();
        let q = SelectQuery::new("wss_events", &["token_address"])
            .eq("kind", Value::String("token_create".to_string()))
            .r#in("token_address", batch);
        let data = db
            .select(&q)
            .map_err(|e| format!("查询已有 token_create 失败: {}", e.message))?;
        for row in data {
            existing.insert(js_string_of(row.get("token_address")).to_lowercase());
        }
        i = end;
    }
    let total_decoded = decoded.len();
    let missing: Vec<Value> = decoded
        .into_iter()
        .filter(|info| {
            let k = js_string_of(info.get("token")).to_lowercase();
            !existing.contains(&k)
        })
        .collect();
    let inserted = missing.len();
    let existing_count = total_decoded - inserted;
    for info in &missing {
        opts.callbacks.on_backfill_token_create(info);
    }
    let summary_existing = existing_count;
    opts.logger.info(&format!(
        "TokenCreate 启动回填完成: blocks {}→{}{} {} 链上事件={} 已存在={} 回填补写={} 解码失败={}",
        range.from_block,
        range.to_block,
        if range.truncated { "（截断）" } else { "" },
        match watermark {
            Some(w) => format!("水位={}", fmt_num(w)),
            None => "区间覆写".to_string(),
        },
        logs.len(),
        summary_existing,
        inserted,
        decode_failed
    ));

    let mut m = Map::new();
    m.insert("fromBlock".to_string(), Value::from(range.from_block));
    m.insert("toBlock".to_string(), Value::from(range.to_block));
    m.insert("truncated".to_string(), Value::Bool(range.truncated));
    m.insert("watermark".to_string(), watermark_json);
    m.insert("logs".to_string(), Value::from(logs.len()));
    m.insert("decoded".to_string(), Value::from(total_decoded));
    m.insert("existing".to_string(), Value::from(existing_count));
    m.insert("inserted".to_string(), Value::from(inserted));
    m.insert("decodeFailed".to_string(), Value::from(decode_failed));
    Ok(Value::Object(m))
}


struct BackfillAdvClock {
    now: Cell<f64>,
}
impl Clock for BackfillAdvClock {
    fn now_ms(&self) -> f64 {
        self.now.get()
    }
}
impl BackfillAdvClock {
    fn new() -> Self {
        Self { now: Cell::new(0.0) }
    }
    fn advance(&self, ms: f64) {
        self.now.set(self.now.get() + ms);
    }
}
struct BackfillThreadSleeper {
    clock: Rc<BackfillAdvClock>,
}
impl Sleeper for BackfillThreadSleeper {
    fn sleep_ms(&self, ms: f64) {
        if ms.is_finite() && ms > 0.0 {
            std::thread::sleep(std::time::Duration::from_secs_f64(ms / 1000.0));
            self.clock.advance(ms);
        }
    }
}

/// Backwards-compatible entry using a blocking sleeper + stepping clock.
/// Production adapters/collector/CLI should call
/// [`backfill_missed_token_creates_with`] with injected Clock/Sleeper.
pub fn backfill_missed_token_creates<'a, 'r, R, D, C, L, F>(
    opts: BackfillOpts<'a, 'r, R, D, C, L, F>,
) -> Result<Value, String>
where
    R: ChainRpc + ?Sized,
    D: DbClient + ?Sized,
    C: Callbacks + ?Sized,
    L: Logger + ?Sized,
    F: FnMut(&Value, f64) -> Result<Option<Value>, String>,
{
    let clock = Rc::new(BackfillAdvClock::new());
    let sleeper = BackfillThreadSleeper {
        clock: clock.clone(),
    };
    backfill_missed_token_creates_inner(opts, &sleeper, clock.as_ref())
}

/// Run TokenCreate backfill with injected Clock/Sleeper (core production path).
pub fn backfill_missed_token_creates_with<'a, 'r, R, D, C, L, F>(
    opts: BackfillOpts<'a, 'r, R, D, C, L, F>,
    sleeper: &dyn Sleeper,
    clock: &dyn Clock,
) -> Result<Value, String>
where
    R: ChainRpc + ?Sized,
    D: DbClient + ?Sized,
    C: Callbacks + ?Sized,
    L: Logger + ?Sized,
    F: FnMut(&Value, f64) -> Result<Option<Value>, String>,
{
    backfill_missed_token_creates_inner(opts, sleeper, clock)
}

/// Decode-log helper for tests / CLI: fourmeme TokenCreate from logLike (unused
/// format_ether_f64 import kept for decode callbacks).
pub fn decode_ether_amount(wei_hex: &str) -> f64 {
    format_ether_f64(wei_hex)
}
