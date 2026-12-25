//! `gmgn-token-forensics` CLI (M3-T7, `scripts/gmgn-token-forensics.cjs`,
//! baseline 093732b3). Read-only per-token participant forensics (optional
//! `--fetch-miss` writes `gmgn_wallet_profiles`).
//!
//! Contract (spec `analysis-tools.md` §2.7.2):
//! - `--token <0x40hex>` required (lowercased; invalid → top-level `Error:` exit 1)
//! - `--anchor <ISO>` + `--window <sec>`: anchor-window filter [hi - w*1000, hi]
//!   only when BOTH anchor truthy AND window > 0 (`--anchor` without `--window`
//!   does NOT filter — JS quirk preserved)
//! - `--fetch-miss` boolean flag (only bare flag; `--fetch-miss true` is false)
//! - queries: `wss_events` (limit 10, no order), `wss_price_ticks` (order
//!   block_time asc, range 1000/页, no cap), `gmgn_wallet_profiles` (50/batch).
//!   Query errors are swallowed exactly like JS (data null → missing/empty).
//! - outputs: 票/盘面/参与者/分布/top15/锚窗 topN 聚合 JSON (PP1 via
//!   `richer_analysis::participant_profile`)
//! - exit: 0 normal; 1 no ticks / top-level throw / runtime throw.

use std::rc::Rc;

use indexmap::IndexMap;
use richer_analysis::jstime::{date_ms_of, to_iso_string};
use richer_analysis::jsutil::{
    js_lt, obj_set, prop, to_fixed_str, to_fixed_value,
};
use richer_analysis::participant_profile::{
    aggregate_participant_profile, select_top_buyers, BOT_TAGS,
};
use richer_analysis::v8_sort::v8_sort_by;
use richer_core::jsnum;
use richer_core::Clock;
use richer_strategy::JsVal;

use crate::gmgn_client::{
    js_arg_raw, resolve_gmgn_base_url, CurlGmgnTransport, GmgnClient, RealSleeper, Sleeper,
    SystemUuid, WalletStatsCall, WalletStatsProvider,
};
use crate::tools_json::compact_stringify;

/// Injected DB gateway for `gmgn-token-forensics`.
pub trait GmgnForensicsGateway {
    /// `wss_events` select `kind,block_time,payload,platform` eq token_address limit 10.
    fn events(&mut self, token: &str) -> Result<Vec<JsVal>, String>;
    /// `wss_price_ticks` select
    /// `block_time,trade_type,sender_address,trader_address,bnb_amount,price_bnb`
    /// eq token_address order block_time asc range(from, to) inclusive.
    fn ticks_page(&mut self, token: &str, from: usize, to: usize)
        -> Result<Vec<JsVal>, String>;
    /// `gmgn_wallet_profiles` select
    /// `address,tags,created_at_sec,token_num,realized_profit,winrate,last_active_sec`
    /// `.in('address', batch)`.
    fn profiles_batch(&mut self, batch: &[String]) -> Result<Vec<JsVal>, String>;
    /// `gmgn_wallet_profiles` upsert row with `onConflict: 'address'`.
    fn upsert_profile(&mut self, row: &JsVal) -> Result<(), String>;
}

/// Fail-loud placeholder gateway for the binary.
pub struct UnavailableGmgnForensicsGateway;
impl GmgnForensicsGateway for UnavailableGmgnForensicsGateway {
    fn events(&mut self, _token: &str) -> Result<Vec<JsVal>, String> {
        Err("gmgn-token-forensics: 真实 DB 网关未接线（需宿主注入 GmgnForensicsGateway）"
            .to_string())
    }
    fn ticks_page(&mut self, _token: &str, _from: usize, _to: usize) -> Result<Vec<JsVal>, String> {
        Err("gmgn-token-forensics: 真实 DB 网关未接线".to_string())
    }
    fn profiles_batch(&mut self, _batch: &[String]) -> Result<Vec<JsVal>, String> {
        Err("gmgn-token-forensics: 真实 DB 网关未接线".to_string())
    }
    fn upsert_profile(&mut self, _row: &JsVal) -> Result<(), String> {
        Err("gmgn-token-forensics: 真实 DB 网关未接线".to_string())
    }
}

pub struct GmgnForensicsEnv {
    pub clock: Rc<dyn Clock>,
    pub sleeper: Box<dyn Sleeper>,
    pub gateway: Box<dyn GmgnForensicsGateway>,
    pub api: Box<dyn WalletStatsProvider>,
    pub stdout: String,
    pub stderr: String,
    pub sleeps: Vec<f64>,
    pub api_calls: Vec<WalletStatsCall>,
}

impl GmgnForensicsEnv {
    fn log(&mut self, msg: &str) {
        self.stdout.push_str(msg);
        self.stdout.push('\n');
    }

    fn sleep(&mut self, ms: f64) {
        self.sleeps.push(ms);
        self.sleeper.sleep_ms(ms);
    }

    fn call_api(&mut self, chain: &str, wallet: &str, period: &str) -> Result<JsVal, crate::gmgn_client::GmgnError> {
        self.api_calls.push(WalletStatsCall {
            chain: chain.to_string(),
            wallet: wallet.to_string(),
            period: period.to_string(),
        });
        self.api.get_wallet_stats(chain, wallet, period)
    }
}

#[derive(Debug, Clone)]
pub struct RunErr {
    pub name: &'static str,
    pub message: String,
}

impl RunErr {
    fn type_error(message: impl Into<String>) -> Self {
        Self {
            name: "TypeError",
            message: message.into(),
        }
    }
    fn range_error(message: impl Into<String>) -> Self {
        Self {
            name: "RangeError",
            message: message.into(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct ForensicsArgs {
    pub token: String,
    pub anchor: JsVal,
    pub window_sec: f64,
    pub fetch_miss: bool,
}

fn valid_token(token: &str) -> bool {
    let bytes = token.as_bytes();
    if bytes.len() != 42 || bytes[0] != b'0' || bytes[1] != b'x' {
        return false;
    }
    bytes[2..]
        .iter()
        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(b))
}

fn parse_args(args: &[String]) -> Result<ForensicsArgs, String> {
    let token_raw = js_arg_raw(args, "token").unwrap_or(JsVal::str(""));
    let token = token_raw.js_to_string().to_lowercase();
    if !valid_token(&token) {
        return Err("--token <0x…40hex> 必填".to_string());
    }
    let anchor = js_arg_raw(args, "anchor").unwrap_or(JsVal::Null);
    let window_raw = js_arg_raw(args, "window")
        .unwrap_or(JsVal::str("0"))
        .js_to_string();
    let parsed_window = jsnum::parse_float(&window_raw);
    let window_sec = if parsed_window == 0.0 || parsed_window.is_nan() {
        0.0
    } else {
        parsed_window
    };
    let fetch_miss = matches!(js_arg_raw(args, "fetch-miss"), Some(JsVal::Bool(true)));
    Ok(ForensicsArgs {
        token,
        anchor,
        window_sec,
        fetch_miss,
    })
}

fn utf16_slice(s: &str, start: usize, end: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    let a = start.min(units.len());
    let b = end.min(units.len());
    if b <= a {
        return String::new();
    }
    String::from_utf16_lossy(&units[a..b])
}

fn block_time_slice(v: &JsVal, start: usize, end: usize, expr: &str) -> Result<String, RunErr> {
    match v {
        JsVal::String(s) => Ok(utf16_slice(s, start, end)),
        JsVal::Null => Err(RunErr::type_error(
            "Cannot read properties of null (reading 'slice')",
        )),
        JsVal::Undefined => Err(RunErr::type_error(
            "Cannot read properties of undefined (reading 'slice')",
        )),
        _ => Err(RunErr::type_error(format!("{}.slice is not a function", expr))),
    }
}

fn bnb_or_zero(t: &JsVal) -> f64 {
    let v = prop(t, "bnb_amount");
    if v.js_truthy() {
        v.js_to_number()
    } else {
        0.0
    }
}

fn forensics_wallet_of(t: &JsVal) -> String {
    let s = prop(t, "sender_address");
    let tr = prop(t, "trader_address");
    if s.js_truthy() {
        s.js_to_string().to_lowercase()
    } else if tr.js_truthy() {
        tr.js_to_string().to_lowercase()
    } else {
        String::new()
    }
}

fn num_field(v: JsVal) -> JsVal {
    let n = v.js_to_number();
    if n.is_finite() {
        JsVal::Number(n)
    } else {
        JsVal::Null
    }
}

fn optional_section(data: &JsVal, key: &str) -> JsVal {
    let object_like = matches!(data, JsVal::Object(_) | JsVal::Array(_));
    let v = if object_like {
        prop(data, key)
    } else {
        JsVal::Undefined
    };
    if v.js_truthy() {
        v
    } else {
        JsVal::object()
    }
}

/// `--fetch-miss` row constructor (`scripts/gmgn-token-forensics.cjs:113-120`):
/// `tags` raw array (not String-mapped), `fund_from_address` NOT lowercased,
/// `fetch_count: 1`, `stats_period: '30d'`, `num(null)=0 / num(undefined)=null`.
pub fn fetch_miss_row(w: &str, data: &JsVal, now_ms: f64) -> Result<JsVal, RunErr> {
    let fetched_at = to_iso_string(now_ms).map_err(RunErr::range_error)?;
    let common = optional_section(data, "common");
    let pnl = optional_section(data, "pnl_stat");
    let tags_v = prop(&common, "tags");
    let tags = match tags_v {
        JsVal::Array(items) => JsVal::array(items.iter().cloned().collect()),
        _ => JsVal::array(Vec::new()),
    };
    let fund_v = prop(&common, "fund_from_address");
    let fund = if fund_v.js_truthy() {
        fund_v
    } else {
        JsVal::Null
    };
    Ok(JsVal::object_pairs([
        ("address", JsVal::String(w.to_string())),
        ("tags", tags),
        ("created_at_sec", num_field(prop(&common, "created_at"))),
        ("fund_from_address", fund),
        ("stats_period", JsVal::str("30d")),
        ("buy_count", num_field(prop(data, "buy"))),
        ("sell_count", num_field(prop(data, "sell"))),
        ("token_num", num_field(prop(&pnl, "token_num"))),
        ("realized_profit", num_field(prop(data, "realized_profit"))),
        ("winrate", num_field(prop(&pnl, "winrate"))),
        ("last_active_sec", num_field(prop(data, "last_timestamp"))),
        ("native_balance_bnb", num_field(prop(data, "native_balance_bnb"))),
        ("fetched_at", JsVal::String(fetched_at)),
        ("fetch_count", JsVal::Number(1.0)),
    ]))
}

fn finite_num(v: &JsVal) -> Option<f64> {
    match v {
        JsVal::Number(n) if n.is_finite() => Some(*n),
        _ => None,
    }
}

fn row_is_bot(r: &JsVal) -> Result<bool, RunErr> {
    let tags = prop(r, "tags");
    match tags {
        JsVal::Null | JsVal::Undefined => Ok(false),
        JsVal::Array(items) => Ok(items.iter().any(|t| match t {
            JsVal::String(s) => BOT_TAGS.iter().any(|b| *b == s.as_str()),
            _ => false,
        })),
        v if !v.js_truthy() => Ok(false),
        _ => Err(RunErr::type_error("(r.tags || []).some is not a function")),
    }
}

fn join_tags(r: &JsVal) -> Result<String, RunErr> {
    let tags = prop(r, "tags");
    match tags {
        JsVal::Null | JsVal::Undefined => Ok(String::new()),
        JsVal::Array(items) => {
            let parts: Vec<String> = items
                .iter()
                .map(|t| match t {
                    JsVal::Null | JsVal::Undefined => String::new(),
                    other => other.js_to_string(),
                })
                .collect();
            Ok(parts.join("/"))
        }
        v if !v.js_truthy() => Ok(String::new()),
        _ => Err(RunErr::type_error("(p.tags || []).join is not a function")),
    }
}

fn to_exp_str(x: f64) -> String {
    let dv = jsnum::JsValue::Number(2.0);
    match jsnum::to_exponential(x, Some(&dv)) {
        Ok(s) => s,
        Err(_) => jsnum::number_to_string(x),
    }
}

fn median_opt(toks: &[f64]) -> Option<f64> {
    if toks.is_empty() {
        None
    } else {
        toks.get((toks.len() - 1) / 2).copied()
    }
}

fn null_display(v: Option<f64>) -> String {
    match v {
        Some(x) => jsnum::number_to_string(x),
        None => "null".to_string(),
    }
}

fn dash_display(v: Option<f64>) -> String {
    match v {
        Some(x) => jsnum::number_to_string(x),
        None => "-".to_string(),
    }
}

struct WsEntry {
    buy: f64,
    sell: f64,
    buy_n: f64,
    sell_n: f64,
    first: JsVal,
}

fn cmp_desc_from_diff(d: f64) -> std::cmp::Ordering {
    if d.is_nan() || d == 0.0 {
        std::cmp::Ordering::Equal
    } else if d < 0.0 {
        std::cmp::Ordering::Less
    } else {
        std::cmp::Ordering::Greater
    }
}

fn cmp_asc_from_diff(d: f64) -> std::cmp::Ordering {
    if d.is_nan() || d == 0.0 {
        std::cmp::Ordering::Equal
    } else if d < 0.0 {
        std::cmp::Ordering::Less
    } else {
        std::cmp::Ordering::Greater
    }
}

fn run_main(a: &ForensicsArgs, env: &mut GmgnForensicsEnv) -> Result<i32, RunErr> {
    // ── 票事件与 ticks ──
    let evs = match env.gateway.events(&a.token) {
        Ok(v) => v,
        Err(_) => Vec::new(),
    };
    if let Some(create) = evs
        .iter()
        .find(|e| matches!(prop(e, "kind"), JsVal::String(s) if s == "token_create"))
    {
        let payload = prop(create, "payload");
        let name_v = prop(&payload, "name");
        let name = if name_v.js_truthy() {
            name_v.js_to_string()
        } else {
            String::new()
        };
        let sym_v = prop(&payload, "symbol");
        let symbol = if sym_v.js_truthy() {
            sym_v.js_to_string()
        } else {
            String::new()
        };
        env.log(&format!(
            "票：{}({}) {} 创建 {}",
            name,
            symbol,
            prop(create, "platform").js_to_string(),
            prop(create, "block_time").js_to_string()
        ));
    }

    let mut ticks: Vec<JsVal> = Vec::new();
    let mut off = 0usize;
    loop {
        let page = match env.gateway.ticks_page(&a.token, off, off + 999) {
            Ok(p) => p,
            Err(_) => Vec::new(),
        };
        let n = page.len();
        ticks.extend(page);
        if n < 1000 {
            break;
        }
        off += 1000;
    }
    if ticks.is_empty() {
        env.log("无 ticks");
        return Ok(1);
    }
    if a.anchor.js_truthy() && a.window_sec > 0.0 {
        let hi = date_ms_of(&a.anchor);
        let lo = hi - a.window_sec * 1000.0;
        let mut filtered: Vec<JsVal> = Vec::with_capacity(ticks.len());
        for t in ticks {
            let ts = date_ms_of(&prop(&t, "block_time"));
            if ts >= lo && ts <= hi {
                filtered.push(t);
            }
        }
        ticks = filtered;
        let lo_iso = to_iso_string(lo).map_err(RunErr::range_error)?;
        env.log(&format!(
            "锚窗 [{} ~ {}]：{} 行",
            lo_iso,
            a.anchor.js_to_string(),
            ticks.len()
        ));
    }

    // ── 盘面形状 ──
    let mut buys = 0usize;
    let mut sells = 0usize;
    let mut buy_sum = 0.0f64;
    let mut sell_sum = 0.0f64;
    for t in &ticks {
        match prop(t, "trade_type") {
            JsVal::String(s) if s == "buy" => {
                buys += 1;
                buy_sum += bnb_or_zero(t);
            }
            JsVal::String(s) if s == "sell" => {
                sells += 1;
                sell_sum += bnb_or_zero(t);
            }
            _ => {}
        }
    }
    env.log(&format!(
        "\n== 盘面 == {} 笔 | 买 {}/{}B 卖 {}/{}B",
        ticks.len(),
        buys,
        to_fixed_str(buy_sum, 2),
        sells,
        to_fixed_str(sell_sum, 2)
    ));
    if ticks.is_empty() {
        // JS `ticks[0].block_time.slice(...)` throws reading 'block_time' on undefined.
        return Err(RunErr::type_error(
            "Cannot read properties of undefined (reading 'block_time')",
        ));
    }
    let first_v = prop(&ticks[0], "block_time");
    let last_v = prop(&ticks[ticks.len() - 1], "block_time");
    let first_bt = block_time_slice(&first_v, 5, 19, "ticks[0].block_time")?;
    let last_bt = block_time_slice(
        &last_v,
        5,
        19,
        "ticks[ticks.length - 1].block_time",
    )?;
    env.log(&format!("   首 {} 末 {}", first_bt, last_bt));

    let mut px_prices: Vec<f64> = Vec::new();
    for t in &ticks {
        let v = prop(t, "price_bnb");
        if v.js_truthy() {
            let n = v.js_to_number();
            if n > 0.0 {
                px_prices.push(n);
            }
        }
    }
    if px_prices.len() > 1 {
        let mut mx = px_prices[0];
        let mut mn = px_prices[0];
        for &p in &px_prices[1..] {
            if p > mx {
                mx = p;
            }
            if p < mn {
                mn = p;
            }
        }
        let last = px_prices.last().copied().unwrap_or(0.0);
        let pct = to_fixed_str((mx / mn - 1.0) * 100.0, 0);
        env.log(&format!(
            "   价 min={} max={}（{}%） last={}",
            to_exp_str(mn),
            to_exp_str(mx),
            pct,
            to_exp_str(last)
        ));
    }

    // ── 参与钱包汇总 + 查库画像 ──
    let mut ws: IndexMap<String, WsEntry> = IndexMap::new();
    for t in &ticks {
        let w = forensics_wallet_of(t);
        if w.is_empty() {
            continue;
        }
        let bt = prop(t, "block_time");
        if !ws.contains_key(&w) {
            ws.insert(
                w.clone(),
                WsEntry {
                    buy: 0.0,
                    sell: 0.0,
                    buy_n: 0.0,
                    sell_n: 0.0,
                    first: bt.clone(),
                },
            );
        }
        let amt = bnb_or_zero(t);
        let is_buy = matches!(prop(t, "trade_type"), JsVal::String(ref s) if s == "buy");
        if let Some(e) = ws.get_mut(&w) {
            if is_buy {
                e.buy += amt;
                e.buy_n += 1.0;
            } else {
                e.sell += amt;
                e.sell_n += 1.0;
            }
            if js_lt(&bt, &e.first) {
                e.first = bt;
            }
        }
    }
    let wallets: Vec<String> = ws.keys().cloned().collect();
    let mut prof: IndexMap<String, JsVal> = IndexMap::new();
    for batch in wallets.chunks(50) {
        if let Ok(rows) = env.gateway.profiles_batch(batch) {
            for r in rows {
                let key = prop(&r, "address").js_to_string().to_lowercase();
                prof.insert(key, r);
            }
        }
    }
    let miss: Vec<String> = wallets
        .iter()
        .filter(|w| !prof.contains_key(*w))
        .cloned()
        .collect();
    let hint = if a.fetch_miss {
        "补拉中"
    } else {
        "可 --fetch-miss 补"
    };
    env.log(&format!(
        "\n== 参与者 == {} 钱包 | 库内命中 {}（miss {}——离线库未覆盖，{}）",
        wallets.len(),
        wallets.len() - miss.len(),
        miss.len(),
        hint
    ));

    // ── --fetch-miss top20 补拉 ──
    if a.fetch_miss && !miss.is_empty() {
        let mut miss_sorted = miss.clone();
        v8_sort_by(&mut miss_sorted, |x, y| {
            let sx = match ws.get(x) {
                Some(e) => e.buy + e.sell,
                None => f64::NAN,
            };
            let sy = match ws.get(y) {
                Some(e) => e.buy + e.sell,
                None => f64::NAN,
            };
            cmp_desc_from_diff(sy - sx)
        });
        let miss_top: Vec<String> = miss_sorted.into_iter().take(20).collect();
        env.log(&format!(
            "[fetch-miss] 补拉 {} 个（案内成交额 top20）…",
            miss_top.len()
        ));
        for w in &miss_top {
            match env.call_api("bsc", w, "30d") {
                Ok(data) => {
                    let row_res = fetch_miss_row(w, &data, env.clock.now_ms());
                    match row_res {
                        Ok(row) => match env.gateway.upsert_profile(&row) {
                            Ok(()) => {
                                prof.insert(w.clone(), row);
                            }
                            Err(msg) => {
                                env.log(&format!(
                                    "  [fail] {} {}",
                                    utf16_slice(w, 0, 12),
                                    utf16_slice(&msg, 0, 60)
                                ));
                            }
                        },
                        Err(e) => {
                            env.log(&format!(
                                "  [fail] {} {}",
                                utf16_slice(w, 0, 12),
                                utf16_slice(&e.message, 0, 60)
                            ));
                        }
                    }
                }
                Err(e) => {
                    env.log(&format!(
                        "  [fail] {} {}",
                        utf16_slice(w, 0, 12),
                        utf16_slice(&e.message(), 0, 60)
                    ));
                }
            }
            env.sleep(400.0);
        }
    }

    // ── 分布聚合（全参与者口径）──
    let hit_rows: Vec<JsVal> = wallets
        .iter()
        .filter_map(|w| prof.get(w).cloned())
        .filter(|r| r.js_truthy())
        .collect();
    let hit_len = hit_rows.len();
    let mut bot_n = 0usize;
    let mut toks: Vec<f64> = Vec::new();
    let mut rps: Vec<f64> = Vec::new();
    let now_sec = env.clock.now_ms() / 1000.0;
    let mut young_n = 0usize;
    let mut with_age = 0usize;
    let mut last_sec_map: Vec<(f64, f64)> = Vec::new();
    for r in &hit_rows {
        if row_is_bot(r)? {
            bot_n += 1;
        }
        if let Some(t) = finite_num(&prop(r, "token_num")) {
            toks.push(t);
        }
        if let Some(rp) = finite_num(&prop(r, "realized_profit")) {
            rps.push(rp);
        }
        if let Some(c) = finite_num(&prop(r, "created_at_sec")) {
            if c > 0.0 {
                with_age += 1;
                if now_sec - c <= 30.0 * 86400.0 {
                    young_n += 1;
                }
            }
        }
        if let Some(ts) = finite_num(&prop(r, "last_active_sec")) {
            if ts > 0.0 {
                let mut found = false;
                for entry in last_sec_map.iter_mut() {
                    if entry.0 == ts {
                        entry.1 += 1.0;
                        found = true;
                        break;
                    }
                }
                if !found {
                    last_sec_map.push((ts, 1.0));
                }
            }
        }
    }
    v8_sort_by(&mut toks, |x, y| cmp_asc_from_diff(x - y));
    let loser_n = rps.iter().filter(|v| **v < 0.0).count();
    let small_loser_n = rps
        .iter()
        .filter(|v| **v <= 0.0 && **v > -2000.0)
        .count();
    let mut rp_sum = 0.0f64;
    for v in &rps {
        rp_sum += *v;
    }
    let bot_pct = to_fixed_str(
        bot_n as f64 / hit_len.max(1) as f64 * 100.0,
        0,
    );
    let small_pct = to_fixed_str(
        small_loser_n as f64 / rps.len().max(1) as f64 * 100.0,
        0,
    );
    let p50 = median_opt(&toks);
    let p90_idx = (toks.len() as f64 * 0.9).floor() as usize;
    let p90 = toks.get(p90_idx).copied();
    let max_tok = toks.last().copied();
    env.log(&format!(
        "\n== 参与者画像（全口径 {} 命中）==",
        hit_len
    ));
    env.log(&format!(
        "   bot 标签 {}/{}（{}%） | 30d 票数 p50={} p90={} max={}",
        bot_n,
        hit_len,
        bot_pct,
        null_display(p50),
        dash_display(p90),
        dash_display(max_tok)
    ));
    env.log(&format!(
        "   亏损 {}/{} | 小亏打工带(-2000~0$) {}（{}%） | 盈亏Σ={}$",
        loser_n,
        rps.len(),
        small_loser_n,
        small_pct,
        to_fixed_str(rp_sum, 0)
    ));
    env.log(&format!("   ≤30d 新号 {}/{}", young_n, with_age));
    let mut sync_groups: Vec<(f64, f64)> = last_sec_map
        .into_iter()
        .filter(|(_, c)| *c >= 3.0)
        .collect();
    v8_sort_by(&mut sync_groups, |x, y| cmp_desc_from_diff(y.1 - x.1));
    let mut sync_parts: Vec<String> = Vec::new();
    for (ts, c) in sync_groups {
        let iso = to_iso_string(ts * 1000.0).map_err(RunErr::range_error)?;
        sync_parts.push(format!(
            "{}×{}",
            utf16_slice(&iso, 5, 16),
            jsnum::number_to_string(c)
        ));
    }
    let sync_disp = if sync_parts.is_empty() {
        "无".to_string()
    } else {
        sync_parts.join(", ")
    };
    env.log(&format!("   同秒停机组(≥3): {}", sync_disp));

    // ── top15 钱包明细 ──
    let mut sorted_wallets = wallets.clone();
    v8_sort_by(&mut sorted_wallets, |x, y| {
        let sx = match ws.get(x) {
            Some(e) => e.buy + e.sell,
            None => f64::NAN,
        };
        let sy = match ws.get(y) {
            Some(e) => e.buy + e.sell,
            None => f64::NAN,
        };
        cmp_desc_from_diff(sy - sx)
    });
    env.log("\n== top15 钱包（案内行为 | 画像）==");
    for w in sorted_wallets.iter().take(15) {
        let e = match ws.get(w) {
            Some(e) => e,
            None => continue,
        };
        let p = prof.get(w).filter(|v| v.js_truthy());
        let tag_str = match p {
            Some(row) => {
                let joined = join_tags(row)?;
                if joined.is_empty() {
                    "—".to_string()
                } else {
                    joined
                }
            }
            None => "MISS".to_string(),
        };
        let tok_disp = match p {
            Some(row) => {
                let v = prop(row, "token_num");
                if v.is_nullish() {
                    "?".to_string()
                } else {
                    v.js_to_string()
                }
            }
            None => "?".to_string(),
        };
        let rp_field = match p {
            Some(row) => {
                let v = prop(row, "realized_profit");
                if v.is_nullish() {
                    "?".to_string()
                } else {
                    let fixed = to_fixed_value(&v, 0)
                        .map_err(|m| RunErr::type_error(format!("p.realized_profit.{}", m)))?;
                    format!("{}$", fixed)
                }
            }
            None => "?".to_string(),
        };
        let wr_field = match p {
            Some(row) => {
                let v = prop(row, "winrate");
                if v.is_nullish() {
                    "?".to_string()
                } else {
                    format!("{}%", to_fixed_str(v.js_to_number() * 100.0, 0))
                }
            }
            None => "?".to_string(),
        };
        let last_part = match p {
            Some(row) => {
                let v = prop(row, "last_active_sec");
                if v.js_truthy() {
                    let iso = to_iso_string(v.js_to_number() * 1000.0)
                        .map_err(RunErr::range_error)?;
                    format!(" last:{}", utf16_slice(&iso, 5, 16))
                } else {
                    String::new()
                }
            }
            None => String::new(),
        };
        let first_hms = block_time_slice(&e.first, 11, 19, "e.first")?;
        env.log(&format!(
            "{} 案内买{}B/{} 卖{}B/{} net={} 首现{} | 30d票={} 盈亏={} wr={} [{}]{}",
            w,
            to_fixed_str(e.buy, 2),
            jsnum::number_to_string(e.buy_n),
            to_fixed_str(e.sell, 2),
            jsnum::number_to_string(e.sell_n),
            to_fixed_str(e.buy - e.sell, 3),
            first_hms,
            tok_disp,
            rp_field,
            wr_field,
            tag_str,
            last_part
        ));
    }

    // ── 锚窗 top-N 聚合键（与 T193 观察段同源）──
    let top = select_top_buyers(&ticks, None, None);
    let top_arr: Vec<JsVal> = match &top {
        JsVal::Array(items) => items.iter().cloned().collect(),
        _ => Vec::new(),
    };
    let profiles_vec: Vec<(String, JsVal)> = prof
        .iter()
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    let now_floor = jsnum::floor(now_sec);
    let seg = aggregate_participant_profile(&top_arr, &profiles_vec, Some(now_floor));
    let selected = prop(&seg, "selected").js_to_string();
    let seg_wallets = prop(&seg, "wallets");
    let mut short_wallets: Vec<JsVal> = Vec::new();
    if let JsVal::Array(items) = seg_wallets {
        for w in items.iter() {
            let wallet_v = prop(w, "wallet");
            let sliced = match &wallet_v {
                JsVal::String(s) => utf16_slice(s, 0, 10),
                JsVal::Null => {
                    return Err(RunErr::type_error(
                        "Cannot read properties of null (reading 'slice')",
                    ))
                }
                JsVal::Undefined => {
                    return Err(RunErr::type_error(
                        "Cannot read properties of undefined (reading 'slice')",
                    ))
                }
                other => {
                    return Err(RunErr::type_error(format!(
                        "{}.slice is not a function",
                        other.js_to_string()
                    )))
                }
            };
            let miss_flag = prop(w, "miss").js_truthy();
            short_wallets.push(JsVal::String(format!(
                "{}{}",
                sliced,
                if miss_flag { ":miss" } else { ":" }
            )));
        }
    }
    let mut seg_short = seg.clone();
    obj_set(&mut seg_short, "wallets", JsVal::array(short_wallets));
    env.log(&format!(
        "\n== 锚窗 top{} 买家聚合键（PP1 观察段口径）==",
        selected
    ));
    env.log(&compact_stringify(&seg_short));
    Ok(0)
}

/// `gmgn-token-forensics <args...>` → exit code.
pub fn run_gmgn_token_forensics(argv: &[String], env: &mut GmgnForensicsEnv) -> i32 {
    let args = match parse_args(argv) {
        Ok(a) => a,
        Err(msg) => {
            env.stderr.push_str(&format!("Error: {}\n", msg));
            return 1;
        }
    };
    match run_main(&args, env) {
        Ok(code) => code,
        Err(e) => {
            env.stderr.push_str(&format!("{}: {}\n", e.name, e.message));
            1
        }
    }
}

pub fn run_cli_subcommand(args: &[String]) -> i32 {
    use std::io::Write;
    let clock: Rc<dyn Clock> = Rc::new(richer_core::SystemClock);
    let api_key = crate::gmgn_wallet_profiles::resolve_gmgn_api_key().unwrap_or_default();
    let client = GmgnClient::new(
        resolve_gmgn_base_url(),
        api_key,
        15000,
        Box::new(CurlGmgnTransport::new()),
        clock.clone(),
        Box::new(RealSleeper),
        Box::new(SystemUuid::new()),
    );
    let store = crate::prod_gateways::ProdStore::from_env();
    let mut env = GmgnForensicsEnv {
        clock,
        sleeper: Box::new(RealSleeper),
        gateway: Box::new(crate::prod_gateways::ProdGmgnForensicsGateway::new(store)),
        api: Box::new(client),
        stdout: String::new(),
        stderr: String::new(),
        sleeps: Vec::new(),
        api_calls: Vec::new(),
    };
    let code = run_gmgn_token_forensics(args, &mut env);
    print!("{}", env.stdout);
    eprint!("{}", env.stderr);
    let _ = std::io::stdout().flush();
    let _ = std::io::stderr().flush();
    code
}
