//! TPA gate service memory state + DB adapter contracts (`TpaGateService`).

use indexmap::{IndexMap, IndexSet};
use richer_core::jsnum;
use richer_core::Clock;
use richer_strategy::JsVal;
use serde_json::Value;

use crate::jstime::{date_ms_of, date_parse_ms, to_iso_string};
use crate::jsutil::*;
use crate::tpa_conviction::{
    aggregate_wallet_history_quality, compute_conviction, compute_wallet_history_quality_with,
    resolve_conviction_config, ConvictionConfig, DEFAULT_CONVICTION_LINES,
};
use crate::tpa_gate::{
    build_tpa_factors_snapshot_val, evaluate_tpa_gate_val, merge_config_val, resolve_tpa_lines,
    TpaLines,
};
use crate::tpa_io::*;


#[derive(Debug, Clone)]
pub struct GmgnFilter {
    pub exempt_pct: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TrimResult {
    pub rows: f64,
    pub wallets: f64,
}

/// `faState` view consumed by the TPA service (FA fields subset).
#[derive(Debug, Clone, Default)]
pub struct FaStateView {
    pub wallet_net_tokens: Option<IndexMap<String, JsVal>>,
    pub wallet_routed_buy_bnb: Option<IndexMap<String, JsVal>>,
    pub creator_address: Option<String>,
    pub total_supply: Option<JsVal>,
    pub total_buy_tokens: Option<JsVal>,
    pub total_sell_tokens: Option<JsVal>,
}

fn index_map_from_js(v: &JsVal) -> Option<IndexMap<String, JsVal>> {
    if v.is_nullish() {
        return None;
    }
    let mut m = IndexMap::new();
    if let Some(pairs) = as_map_entries(v) {
        for (k, val) in pairs {
            let key = match k {
                JsVal::String(s) => s,
                other => other.js_to_string(),
            };
            m.insert(key, val);
        }
        return Some(m);
    }
    if let JsVal::Object(entries) = v {
        for (k, val) in entries.iter() {
            m.insert(k.clone(), val.clone());
        }
        return Some(m);
    }
    if let JsVal::Array(items) = v {
        for it in items.iter() {
            if let JsVal::Array(pair) = it {
                if pair.len() >= 2 {
                    let key = match &pair[0] {
                        JsVal::String(s) => s.clone(),
                        other => other.js_to_string(),
                    };
                    m.insert(key, pair[1].clone());
                }
            }
        }
        return Some(m);
    }
    None
}

impl FaStateView {
    pub fn from_jsval(fa: &JsVal) -> Self {
        let net = prop(fa, "_walletNetTokens");
        let routed = prop(fa, "_walletRoutedBuyBnb");
        let creator_raw = prop(fa, "creatorAddress");
        let creator_address = if creator_raw.js_truthy() {
            Some(creator_raw.js_to_string())
        } else {
            None
        };
        let opt_nonnull = |k: &str| -> Option<JsVal> {
            let v = prop(fa, k);
            if v.is_nullish() {
                None
            } else {
                Some(v)
            }
        };
        Self {
            wallet_net_tokens: index_map_from_js(&net),
            wallet_routed_buy_bnb: index_map_from_js(&routed),
            creator_address,
            total_supply: opt_nonnull("totalSupply"),
            total_buy_tokens: opt_nonnull("totalBuyTokens"),
            total_sell_tokens: opt_nonnull("totalSellTokens"),
        }
    }
}

struct Metrics {
    wallet_profiles: Vec<JsVal>,
    float_total: JsVal,
    wallet_score_summary: JsVal,
    zhuang_retail: JsVal,
    zhuang_retail_ratio: JsVal,
    wallet_holding_pct: JsVal,
}

pub struct TpaGateService {
    pub lines: TpaLines,
    _lines_jsval: JsVal,
    pub conviction_config: ConvictionConfig,
    _conviction_config_jsval: JsVal,
    profile_lookback_days: f64,
    cache_ttl_ms: f64,
    max_holders: JsVal,
    wallet_score: JsVal,
    wallet_score_params: JsVal,
    pub gmgn_filter: Option<GmgnFilter>,
    pub wallet_profile_cache: IndexMap<String, (f64, JsVal)>,
    pub token_profile_cache: IndexMap<String, JsVal>,
    pub wallet_ticks_preloaded: Option<IndexMap<String, Vec<JsVal>>>,
    pub token_ticks_preloaded: Option<IndexMap<String, Vec<JsVal>>>,
    pub live_ticks_buffer_start_ms: Option<f64>,
    live_ticks_preload_minutes: f64,
    live_ticks_preload_max_minutes: f64,
    live_ticks_retain_hours: Option<f64>,
    pub live_ticks_trimmed_rows: f64,
    pub fetch_ticks_pre_buffer_n: f64,
    pub align_classified_as_of: bool,
    pub clock: Box<dyn Clock>,
    pub logger: Box<dyn Logger>,
    pub profile_builder: Box<dyn WalletProfileBuilder>,
    pub scorer: Box<dyn WalletScorer>,
    pub client_provider: Option<Box<dyn ClientProvider>>,
}

fn conviction_config_to_jsval(c: &ConvictionConfig) -> JsVal {
    JsVal::object_pairs([
        ("enabled", JsVal::Bool(c.enabled)),
        ("zhuangTopN", JsVal::Number(c.zhuang_top_n)),
        ("bigSharePct", JsVal::Number(c.big_share_pct)),
        ("retailCountRef", JsVal::Number(c.retail_count_ref)),
        ("top3BuyBnbRef", JsVal::Number(c.top3_buy_bnb_ref)),
        ("recentWindowSec", JsVal::Number(c.recent_window_sec)),
        ("minTickBnb", JsVal::Number(c.min_tick_bnb)),
        (
            "lines",
            JsVal::object_pairs([
                ("zhuangStrengthThr", JsVal::Number(c.lines.zhuang_strength_thr)),
                (
                    "retailWillingnessThr",
                    JsVal::Number(c.lines.retail_willingness_thr),
                ),
                ("convictionThr", JsVal::Number(c.lines.conviction_thr)),
                ("zhuangDumpLine", JsVal::Number(c.lines.zhuang_dump_line)),
            ]),
        ),
        (
            "walletHistory",
            JsVal::object_pairs([
                ("enabled", JsVal::Bool(c.wallet_history.enabled)),
                (
                    "excludeCategories",
                    JsVal::array(
                        c.wallet_history
                            .exclude_categories
                            .iter()
                            .map(|s| JsVal::String(s.clone()))
                            .collect(),
                    ),
                ),
            ]),
        ),
    ])
}

fn lines_to_jsval(l: &TpaLines) -> JsVal {
    JsVal::object_pairs([
        ("scoreThr", JsVal::Number(l.score_thr)),
        ("ratioThr", JsVal::Number(l.ratio_thr)),
    ])
}

impl TpaGateService {
    pub fn new(exp_config: &JsVal, deps: TpaDeps) -> Result<Self, String> {
        let config = merge_config_val(exp_config);
        let lines = resolve_tpa_lines(&config)?;
        let conviction_cfg_raw = prop(&config, "conviction");
        let conviction_config = resolve_conviction_config(&conviction_cfg_raw)?;
        let profile_lookback_days = to_num(&prop(&config, "profileLookbackDays"));
        let cache_ttl_ms = to_num(&prop(&config, "walletProfileCacheTtlMs"));
        let max_holders = prop(&config, "maxHoldersToAnalyze");
        let wallet_score = prop(&config, "walletScore");
        let wallet_score_enabled = wallet_score.js_truthy()
            && prop(&wallet_score, "enabled").js_truthy();
        let wallet_score_params = if wallet_score_enabled {
            prop(&wallet_score, "params")
        } else {
            JsVal::Null
        };
        let mut gmgn_filter = None;
        let gf_raw = prop(&config, "gmgnFilter");
        if gf_raw.js_truthy() && matches!(prop(&gf_raw, "enabled"), JsVal::Bool(true)) {
            let pct_raw = prop(&gf_raw, "exemptPct");
            let pct = to_num(&pct_raw);
            if !pct.is_finite() || pct < 0.0 || pct > 100.0 {
                return Err(format!(
                    "[TpaGate] tpaGate.gmgnFilter.exemptPct 非法（={}，须 0-100）",
                    str_of(&pct_raw)
                ));
            }
            gmgn_filter = Some(GmgnFilter { exempt_pct: pct });
        }
        let preload_min_raw = prop(&config, "liveTicksPreloadMinutes");
        let live_ticks_preload_minutes = if preload_min_raw.is_nullish() {
            0.0
        } else {
            to_num(&preload_min_raw)
        };
        let preload_max_raw = prop(&config, "liveTicksPreloadMaxMinutes");
        let live_ticks_preload_max_minutes = if preload_max_raw.is_nullish() {
            1440.0
        } else {
            to_num(&preload_max_raw)
        };
        let retain_raw = prop(&config, "liveTicksRetainHours");
        let live_ticks_retain_hours = if retain_raw.is_nullish() {
            None
        } else {
            Some(to_num(&retain_raw))
        };
        if let Some(h) = live_ticks_retain_hours {
            if !h.is_finite() || h <= 0.0 {
                return Err(format!(
                    "[TpaGate] tpaGate.liveTicksRetainHours 非法（={}，须正数小时或 null 不裁）",
                    str_of(&retain_raw)
                ));
            }
        }
        Ok(Self {
            lines,
            _lines_jsval: lines_to_jsval(&lines),
            _conviction_config_jsval: conviction_config_to_jsval(&conviction_config),
            conviction_config,
            profile_lookback_days,
            cache_ttl_ms,
            max_holders,
            wallet_score,
            wallet_score_params,
            gmgn_filter,
            wallet_profile_cache: IndexMap::new(),
            token_profile_cache: IndexMap::new(),
            wallet_ticks_preloaded: None,
            token_ticks_preloaded: None,
            live_ticks_buffer_start_ms: None,
            live_ticks_preload_minutes,
            live_ticks_preload_max_minutes,
            live_ticks_retain_hours,
            live_ticks_trimmed_rows: 0.0,
            fetch_ticks_pre_buffer_n: 0.0,
            align_classified_as_of: deps.align_classified_as_of,
            clock: deps.clock,
            logger: deps.logger,
            profile_builder: deps.profile_builder,
            scorer: deps.scorer,
            client_provider: deps.client_provider,
        })
    }

    fn log(&mut self, level: &str, msg: &str) {
        self.logger.log(level, &format!("[TpaGate] {}", msg));
    }

    /// JS `_getClient()` seam — unconditionally invoked by `_computeWalletProfilesBatch`
    /// (even when all holders are cache hits) and `_fetchAndBuildProfile`.
    fn get_client(&mut self) -> Result<(), String> {
        match self.client_provider.as_mut() {
            Some(p) => p.get_client(),
            None => Err(
                "TpaGateService client_provider is not configured (inject a ClientProvider such as ZeroDbClientProvider for zero-DB paths)".to_string(),
            ),
        }
    }

    /// Explicit `bad_action_by_human` snapshot injection (`None` ≡ JS `null`,
    /// `Some(empty)` ≡ JS empty `Set`). Shared by scoreV1 cap and classifyHolder.
    pub fn set_bad_human_snapshot(&mut self, snapshot: Option<std::collections::HashSet<String>>) {
        self.scorer.set_bad_human_snapshot(snapshot);
    }

    /// `setWalletTicksIndex(ticks)`.
    pub fn set_wallet_ticks_index(&mut self, ticks: &JsVal) -> usize {
        let arr = match ticks {
            JsVal::Array(a) if !a.is_empty() => a.as_slice(),
            _ => {
                self.wallet_ticks_preloaded = None;
                self.token_ticks_preloaded = None;
                return 0;
            }
        };
        let mut idx: IndexMap<String, Vec<JsVal>> = IndexMap::new();
        let mut tidx: IndexMap<String, Vec<JsVal>> = IndexMap::new();
        let mut no_block_time = 0usize;
        for t in arr {
            // Fast path for plain-object tick rows (no JsVal::prop clone +
            // linear scan per field); other value kinds keep the generic path.
            if let JsVal::Object(entries) = t {
                let get_ref = |key: &str| entries.iter().find(|(k, _)| k == key).map(|(_, v)| v);
                if get_ref("block_time").map(|v| v.is_nullish()).unwrap_or(true) {
                    no_block_time += 1;
                }
                if let Some(tok) = get_ref("token_address") {
                    if tok.js_truthy() {
                        let key = match tok {
                            JsVal::String(s) => s.clone(),
                            other => other.js_to_string(),
                        };
                        tidx.entry(key).or_default().push(t.clone());
                    }
                }
                let w = match get_ref("sender_address") {
                    Some(v) if v.js_truthy() => Some(v),
                    _ => get_ref("trader_address").filter(|v| v.js_truthy()),
                };
                if let Some(w) = w {
                    let key = match w {
                        JsVal::String(s) => s.clone(),
                        other => other.js_to_string(),
                    };
                    idx.entry(key).or_default().push(t.clone());
                }
                continue;
            }
            if prop(t, "block_time").is_nullish() {
                no_block_time += 1;
            }
            let tok = prop(t, "token_address");
            if tok.js_truthy() {
                let key = match tok {
                    JsVal::String(s) => s,
                    other => other.js_to_string(),
                };
                tidx.entry(key).or_default().push(t.clone());
            }
            let mut w = prop(t, "sender_address");
            if !w.js_truthy() {
                w = prop(t, "trader_address");
            }
            if !w.js_truthy() {
                continue;
            }
            let key = match w {
                JsVal::String(s) => s,
                other => other.js_to_string(),
            };
            idx.entry(key).or_default().push(t.clone());
        }
        if no_block_time > 0 {
            self.log(
                "warn",
                &format!(
                    "setWalletTicksIndex: {}/{} 行 tick 缺 block_time——这些行会被钱包画像的 as-of 截窗全部过滤（T266 事故形状；回测引擎须先 ensureTicksBlockTime）",
                    no_block_time,
                    arr.len()
                ),
            );
        }
        let n = idx.len();
        self.wallet_ticks_preloaded = Some(idx);
        self.token_ticks_preloaded = Some(tidx);
        n
    }

    /// `initWalletTicksBuffer()`.
    pub fn init_wallet_ticks_buffer(&mut self) {
        self.wallet_ticks_preloaded = Some(IndexMap::new());
        self.token_ticks_preloaded = Some(IndexMap::new());
        self.live_ticks_buffer_start_ms = Some(self.clock.now_ms());
    }

    /// `ingestWalletTick(tick)`.
    pub fn ingest_wallet_tick(&mut self, tick: &JsVal) {
        if self.wallet_ticks_preloaded.is_none() {
            return;
        }
        let tick_truthy = tick.js_truthy();
        if tick_truthy {
            let tok = prop(tick, "token_address");
            if tok.js_truthy() {
                if self.token_ticks_preloaded.is_none() {
                    self.token_ticks_preloaded = Some(IndexMap::new());
                }
                let key = match tok {
                    JsVal::String(s) => s,
                    other => other.js_to_string(),
                };
                if let Some(m) = self.token_ticks_preloaded.as_mut() {
                    m.entry(key).or_default().push(tick.clone());
                }
            }
        }
        let w = if tick_truthy {
            let a = prop(tick, "sender_address");
            if a.js_truthy() {
                a
            } else {
                prop(tick, "trader_address")
            }
        } else {
            JsVal::Undefined
        };
        if !w.js_truthy() {
            return;
        }
        let key = match w {
            JsVal::String(s) => s,
            ref other => other.js_to_string(),
        };
        if let Some(m) = self.wallet_ticks_preloaded.as_mut() {
            m.entry(key).or_default().push(tick.clone());
        }
    }

    fn ts_of_tick(t: &JsVal) -> f64 {
        if t.is_nullish() {
            return f64::NAN;
        }
        let ts = prop(t, "timestamp");
        if let JsVal::Number(n) = ts {
            if n.is_finite() {
                return n;
            }
        }
        date_ms_of(&prop(t, "block_time"))
    }

    /// `trimWalletTicksBuffer(nowMs = Date.now())`.
    pub fn trim_wallet_ticks_buffer(&mut self, now_ms: Option<f64>) -> Option<TrimResult> {
        let retain = self.live_ticks_retain_hours?;
        if self.wallet_ticks_preloaded.is_none() {
            return None;
        }
        let start = self.live_ticks_buffer_start_ms?;
        let now = now_ms.unwrap_or_else(|| self.clock.now_ms());
        let cutoff_ms = now - retain * 3600000.0;
        if cutoff_ms <= start {
            return Some(TrimResult {
                rows: 0.0,
                wallets: 0.0,
            });
        }
        let mut removed_rows = 0.0f64;
        let mut removed_wallets = 0.0f64;
        if let Some(map) = self.wallet_ticks_preloaded.take() {
            let mut new_map: IndexMap<String, Vec<JsVal>> = IndexMap::new();
            for (w, arr) in map.into_iter() {
                let kept: Vec<JsVal> = arr
                    .iter()
                    .filter(|t| Self::ts_of_tick(t) >= cutoff_ms)
                    .cloned()
                    .collect();
                let removed = arr.len() - kept.len();
                if removed == 0 {
                    new_map.insert(w, arr);
                    continue;
                }
                removed_rows += removed as f64;
                if !kept.is_empty() {
                    new_map.insert(w, kept);
                } else {
                    removed_wallets += 1.0;
                }
            }
            self.wallet_ticks_preloaded = Some(new_map);
        }
        if let Some(map) = self.token_ticks_preloaded.take() {
            let mut new_map: IndexMap<String, Vec<JsVal>> = IndexMap::new();
            for (tok, arr) in map.into_iter() {
                let kept: Vec<JsVal> = arr
                    .iter()
                    .filter(|t| Self::ts_of_tick(t) >= cutoff_ms)
                    .cloned()
                    .collect();
                if kept.len() == arr.len() {
                    new_map.insert(tok, arr);
                } else if !kept.is_empty() {
                    new_map.insert(tok, kept);
                }
            }
            self.token_ticks_preloaded = Some(new_map);
        }
        let new_start = match self.live_ticks_buffer_start_ms {
            Some(s) => max2(s, cutoff_ms),
            None => f64::NAN,
        };
        self.live_ticks_buffer_start_ms = Some(new_start);
        self.live_ticks_trimmed_rows += removed_rows;
        if removed_rows > 0.0 || removed_wallets > 0.0 {
            let iso = to_iso_string(cutoff_ms).unwrap_or_else(|e| e);
            self.log(
                "info",
                &format!(
                    "trimWalletTicksBuffer: 删 {} 行 / 清 {} 空钱包，缓冲起点推进至 {}（累计删 {} 行）",
                    num_str(removed_rows),
                    num_str(removed_wallets),
                    iso,
                    num_str(self.live_ticks_trimmed_rows)
                ),
            );
        }
        Some(TrimResult {
            rows: removed_rows,
            wallets: removed_wallets,
        })
    }

    /// `query_token_profile_chunk(batch, supabase)`.
    pub fn query_token_profile_chunk(
        &mut self,
        batch: &[String],
        repo: &mut dyn TokenProfileRepo,
    ) -> Option<IndexMap<String, JsVal>> {
        match repo.query_token_profile_chunk(batch) {
            Err(msg) => {
                self.log(
                    "warn",
                    &format!("token_profiles 批量查询失败（{} token）: {}", batch.len(), msg),
                );
                None
            }
            Ok(rows) => {
                let mut resolved: IndexMap<String, JsVal> = IndexMap::new();
                for r in rows {
                    if !r.js_truthy() {
                        continue;
                    }
                    let addr = prop(&r, "token_address");
                    let key = match addr {
                        JsVal::String(s) => s,
                        other => other.js_to_string(),
                    };
                    if !resolved.contains_key(&key) {
                        resolved.insert(key, r);
                    }
                }
                Some(resolved)
            }
        }
    }

    /// `_normalizeTokenProfile(r)`.
    pub fn normalize_token_profile(r: &JsVal) -> JsVal {
        if !r.js_truthy() {
            return JsVal::Null;
        }
        let p_raw = prop(r, "profile");
        let p = if p_raw.js_truthy() && is_object_like(&p_raw) {
            p_raw
        } else {
            JsVal::object()
        };
        let mut cat = prop(r, "category");
        if !cat.js_truthy() {
            cat = prop(&p, "category");
        }
        if !cat.js_truthy() {
            cat = JsVal::Null;
        }
        let mut fcp = prop(&p, "flash_crash_period");
        if !fcp.js_truthy() {
            fcp = JsVal::Null;
        }
        let mut vcb = prop(&p, "violent_crash_blocks");
        if !vcb.js_truthy() {
            vcb = JsVal::array(vec![]);
        }
        let ft_raw = prop(&p, "first_tick_time");
        let first_tick_time = if ft_raw.is_nullish() {
            JsVal::Null
        } else {
            match ft_raw {
                JsVal::String(s) => JsVal::Number(date_parse_ms(&s)),
                other => other,
            }
        };
        let mut cls_raw = prop(r, "classified_at");
        if !cls_raw.js_truthy() {
            cls_raw = prop(&p, "classified_at");
        }
        let classified_at_ms = if cls_raw.js_truthy() {
            JsVal::Number(date_parse_value_coerced(&cls_raw))
        } else {
            JsVal::Null
        };
        let mut vis_raw = prop(r, "category_visible_at");
        if !vis_raw.js_truthy() {
            vis_raw = prop(&p, "category_visible_at");
        }
        let category_visible_at_ms = if vis_raw.js_truthy() {
            JsVal::Number(date_parse_value_coerced(&vis_raw))
        } else {
            JsVal::Null
        };
        JsVal::object_pairs([
            ("category", cat),
            ("flashCrashPeriod", fcp),
            ("violentCrashBlocks", vcb),
            ("firstTickTime", first_tick_time),
            ("classifiedAtMs", classified_at_ms),
            ("categoryVisibleAtMs", category_visible_at_ms),
        ])
    }

    /// `_fetchTokenProfiles(tokenAddrs, supabase)`.
    pub fn fetch_token_profiles(
        &mut self,
        token_addrs: &[String],
        repo: &mut dyn TokenProfileRepo,
    ) -> IndexMap<String, JsVal> {
        let missing: Vec<String> = token_addrs
            .iter()
            .filter(|a| !self.token_profile_cache.contains_key(a.as_str()))
            .cloned()
            .collect();
        if !missing.is_empty() {
            let mut i = 0usize;
            while i < missing.len() {
                let end = (i + 100).min(missing.len());
                let batch = &missing[i..end];
                let resolved = self.query_token_profile_chunk(batch, repo);
                let empty: IndexMap<String, JsVal> = IndexMap::new();
                let resolved_ref = resolved.as_ref().unwrap_or(&empty);
                for a in batch {
                    let row = resolved_ref
                        .get(a)
                        .filter(|v| v.js_truthy())
                        .cloned()
                        .unwrap_or(JsVal::Null);
                    let norm = Self::normalize_token_profile(&row);
                    self.token_profile_cache.insert(a.clone(), norm);
                }
                i = end;
            }
        }
        let mut map = IndexMap::new();
        for a in token_addrs {
            let v = self
                .token_profile_cache
                .get(a)
                .filter(|v| v.js_truthy())
                .cloned()
                .unwrap_or(JsVal::Null);
            map.insert(a.clone(), v);
        }
        map
    }

    /// `preloadTokenProfiles(tokenAddrs, supabase)`.
    pub fn preload_token_profiles(
        &mut self,
        token_addrs: &[String],
        repo: &mut dyn TokenProfileRepo,
    ) -> usize {
        if token_addrs.is_empty() {
            return self.token_profile_cache.len();
        }
        let missing: Vec<String> = token_addrs
            .iter()
            .filter(|a| !self.token_profile_cache.contains_key(a.as_str()))
            .cloned()
            .collect();
        if missing.is_empty() {
            return self.token_profile_cache.len();
        }
        let t0 = self.clock.now_ms();
        let mut chunks: Vec<Vec<String>> = Vec::new();
        let mut i = 0usize;
        while i < missing.len() {
            let end = (i + 100).min(missing.len());
            chunks.push(missing[i..end].to_vec());
            i = end;
        }
        // Bounded 8-worker pool equivalent: up to `min(8, chunks.len())` batches in flight
        // (JS `preloadTokenProfiles` worker pool; failed batch → warn + skip cache write).
        let results = repo.query_token_profile_chunks(&chunks, 8);
        for (batch, result) in chunks.iter().zip(results.into_iter()) {
            let rows = match result {
                Ok(rows) => rows,
                Err(msg) => {
                    self.log(
                        "warn",
                        &format!(
                            "token_profiles 批量查询失败（{} token）: {}",
                            batch.len(),
                            msg
                        ),
                    );
                    continue;
                }
            };
            let mut resolved: IndexMap<String, JsVal> = IndexMap::new();
            for r in rows.into_iter() {
                if !r.js_truthy() {
                    continue;
                }
                let addr = prop(&r, "token_address");
                let key = match addr {
                    JsVal::String(s) => s,
                    other => other.js_to_string(),
                };
                if !resolved.contains_key(&key) {
                    resolved.insert(key, r);
                }
            }
            for a in batch {
                let row = resolved
                    .get(a)
                    .filter(|v| v.js_truthy())
                    .cloned()
                    .unwrap_or(JsVal::Null);
                let norm = Self::normalize_token_profile(&row);
                self.token_profile_cache.insert(a.clone(), norm);
            }
        }
        let secs = (self.clock.now_ms() - t0) / 1000.0;
        self.log(
            "info",
            &format!(
                "preloadTokenProfiles: {} token（{} 批）/ {}s",
                missing.len(),
                chunks.len(),
                to_fixed_str(secs, 1)
            ),
        );
        self.token_profile_cache.len()
    }

    /// `prewarmTokenProfiles(supabase)`.
    pub fn prewarm_token_profiles(
        &mut self,
        repo: &mut dyn TokenProfileRepo,
    ) -> Result<Option<Value>, String> {
        let empty = match &self.wallet_ticks_preloaded {
            Some(m) if !m.is_empty() => false,
            _ => true,
        };
        if empty {
            return Ok(None);
        }
        let mut tokens: Vec<String> = Vec::new();
        if let Some(m) = &self.wallet_ticks_preloaded {
            for ticks in m.values() {
                for t in ticks {
                    let tok = prop(t, "token_address");
                    if tok.js_truthy() {
                        let key = match tok {
                            JsVal::String(s) => s,
                            other => other.js_to_string(),
                        };
                        if !tokens.contains(&key) {
                            tokens.push(key);
                        }
                    }
                }
            }
        }
        if tokens.is_empty() {
            return Ok(None);
        }
        let t0 = self.clock.now_ms();
        let cached = self.preload_token_profiles(&tokens, repo);
        let ms = self.clock.now_ms() - t0;
        Ok(Some(jobj(vec![
            ("tokens", jnum(tokens.len() as f64)),
            ("cached", jnum(cached as f64)),
            ("ms", jnum(ms)),
        ])))
    }

    /// `preloadRecentWalletTicks(supabase)`.
    pub fn preload_recent_wallet_ticks(
        &mut self,
        store: &mut dyn TickStore,
    ) -> Result<Option<Value>, String> {
        if self.live_ticks_preload_minutes < 0.0 {
            return Ok(None);
        }
        if self.wallet_ticks_preloaded.is_none() {
            return Err("preloadRecentWalletTicks: 缓冲未初始化（须先 initWalletTicksBuffer）".to_string());
        }
        let t0 = self.clock.now_ms();
        let now_ms = self.clock.now_ms();
        let mut since_ms = if self.live_ticks_preload_minutes > 0.0 {
            now_ms - self.live_ticks_preload_minutes * 60000.0
        } else {
            now_ms - self.live_ticks_preload_max_minutes * 60000.0
        };
        let floor_ms = now_ms - self.live_ticks_preload_max_minutes * 60000.0;
        if since_ms < floor_ms {
            since_ms = floor_ms;
        }
        let since_iso = to_iso_string(since_ms)?;
        let mut rows: Vec<JsVal> = Vec::new();
        let mut pages: f64 = 0.0;
        const MAX_PAGES: usize = 4000;
        let latest = store.select_latest_tick_id()?;
        let mut last_id = match latest {
            Some(id) => id,
            None => {
                let ms = self.clock.now_ms() - t0;
                return Ok(Some(jobj(vec![
                    ("rows", jnum(0.0)),
                    ("pages", jnum(0.0)),
                    ("ms", jnum(ms)),
                    ("sinceIso", Value::String(since_iso)),
                ])));
            }
        };
        let mut oldest_covered_ms = now_ms;
        while (pages as usize) < MAX_PAGES {
            let data = store.select_ticks_before_id(last_id, 1000)?;
            if data.is_empty() {
                break;
            }
            pages += 1.0;
            let last_row = data.last();
            if let Some(lr) = last_row {
                if let JsVal::Number(n) = prop(lr, "id") {
                    last_id = n;
                } else {
                    last_id = to_num(&prop(lr, "id"));
                }
            }
            let mut page_oldest = f64::INFINITY;
            for r in data.iter() {
                let bt = date_ms_of(&prop(r, "block_time"));
                if bt < page_oldest {
                    page_oldest = bt;
                }
                if bt >= since_ms {
                    rows.push(r.clone());
                }
            }
            if page_oldest != f64::INFINITY && page_oldest < oldest_covered_ms {
                oldest_covered_ms = page_oldest;
            }
            if page_oldest < since_ms {
                break;
            }
        }
        if (pages as usize) >= MAX_PAGES {
            let iso = to_iso_string(oldest_covered_ms).unwrap_or_else(|e| e);
            self.log(
                "warn",
                &format!(
                    "preloadRecentWalletTicks: 触顶 MAX_PAGES={}，窗口收缩到实际覆盖 {}（如实记录不静默）",
                    MAX_PAGES, iso
                ),
            );
            since_ms = oldest_covered_ms;
        }
        rows.sort_by(|a, b| {
            let diff = date_ms_of(&prop(a, "block_time")) - date_ms_of(&prop(b, "block_time"));
            if diff.is_nan() || diff == 0.0 {
                std::cmp::Ordering::Equal
            } else if diff < 0.0 {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Greater
            }
        });
        for r in rows.iter() {
            self.ingest_wallet_tick(r);
        }
        let cur_start = self.live_ticks_buffer_start_ms;
        let new_start = match cur_start {
            Some(s) => min2(s, since_ms),
            None => min2(to_num(&JsVal::Null), since_ms),
        };
        self.live_ticks_buffer_start_ms = Some(new_start);
        let ms = self.clock.now_ms() - t0;
        let iso_since = to_iso_string(since_ms)?;
        self.log(
            "info",
            &format!(
                "preloadRecentWalletTicks: {} 行 / {} 页 / {}s（窗口自 {}）",
                rows.len(),
                num_str(pages),
                to_fixed_str(ms / 1000.0, 1),
                iso_since
            ),
        );
        Ok(Some(jobj(vec![
            ("rows", jnum(rows.len() as f64)),
            ("pages", jnum(pages)),
            ("ms", jnum(ms)),
            ("sinceIso", Value::String(to_iso_string(since_ms)?)),
        ])))
    }

    /// `_fetchWalletTicks(supabase, address, sinceIso, asOfIso)`.
    pub fn fetch_wallet_ticks(
        &mut self,
        store: &mut dyn TickStore,
        address: &str,
        since_iso: &str,
        as_of_iso: &str,
    ) -> Result<Vec<JsVal>, String> {
        let mut rows: Vec<JsVal> = Vec::new();
        let mut last_id = 0.0f64;
        let mut guard = 0usize;
        while guard < 200 {
            guard += 1;
            let data = store
                .fetch_wallet_ticks(address, last_id, since_iso, as_of_iso, 1000)
                .map_err(|msg| {
                    format!(
                        "fetchWalletTicks 失败 {}: {}",
                        js_slice_prefix(address, 10),
                        msg
                    )
                })?;
            if data.is_empty() {
                break;
            }
            for r in data.iter() {
                rows.push(r.clone());
            }
            if let Some(last) = data.last() {
                last_id = to_num(&prop(last, "id"));
            }
            if data.len() < 1000 {
                break;
            }
        }
        Ok(rows)
    }

    /// `_fetchWalletTicksBatch(supabase, addresses, sinceIso, asOfIso)`.
    pub fn fetch_wallet_ticks_batch(
        &mut self,
        store: Option<&mut dyn TickStore>,
        addresses: &[String],
        since_iso: &str,
        as_of_iso: &str,
    ) -> Result<IndexMap<String, Vec<JsVal>>, String> {
        if self.wallet_ticks_preloaded.is_some() {
            let since_ms = date_parse_ms(since_iso);
            if let Some(start) = self.live_ticks_buffer_start_ms {
                if since_ms < start {
                    self.fetch_ticks_pre_buffer_n += 1.0;
                    let n = self.fetch_ticks_pre_buffer_n;
                    if n <= 5.0 || (n % 100.0) == 0.0 {
                        let start_iso = to_iso_string(start).unwrap_or_else(|e| e);
                        self.log(
                            "warn",
                            &format!(
                                "_fetchWalletTicksBatch: 请求窗口起点 {} 早于缓冲覆盖起点 {}，缺口段被截断（第 {} 次）",
                                since_iso,
                                start_iso,
                                num_str(n)
                            ),
                        );
                    }
                }
            }
            let as_of_ms = date_parse_ms(as_of_iso);
            let mut by_addr: IndexMap<String, Vec<JsVal>> = IndexMap::new();
            if let Some(map) = &self.wallet_ticks_preloaded {
                for a in addresses {
                    if let Some(all) = map.get(a) {
                        let f: Vec<JsVal> = all
                            .iter()
                            .filter(|t| {
                                let ms = date_ms_of(&prop(t, "block_time"));
                                ms > since_ms && ms < as_of_ms
                            })
                            .cloned()
                            .collect();
                        if !f.is_empty() {
                            by_addr.insert(a.clone(), f);
                        }
                    }
                }
            }
            return Ok(by_addr);
        }
        let store = match store {
            Some(s) => s,
            None => return Err("DB client unavailable (memory path)".to_string()),
        };
        let mut by_addr: IndexMap<String, Vec<JsVal>> = IndexMap::new();
        let mut i = 0usize;
        while i < addresses.len() {
            let end = (i + 100).min(addresses.len());
            let batch = &addresses[i..end];
            let mut last_id = 0.0f64;
            let mut guard = 0usize;
            while guard < 200 {
                guard += 1;
                let data = store
                    .fetch_wallet_ticks_batch(batch, last_id, since_iso, as_of_iso, 1000)
                    .map_err(|msg| {
                        format!(
                            "fetchWalletTicksBatch 失败 batch@{}: {}",
                            num_str(last_id),
                            msg
                        )
                    })?;
                if data.is_empty() {
                    break;
                }
                for r in data.iter() {
                    let mut w = prop(r, "sender_address");
                    if !w.js_truthy() {
                        w = prop(r, "trader_address");
                    }
                    if !w.js_truthy() {
                        continue;
                    }
                    let key = match w {
                        JsVal::String(s) => s,
                        other => other.js_to_string(),
                    };
                    by_addr.entry(key).or_default().push(r.clone());
                }
                if let Some(last) = data.last() {
                    last_id = to_num(&prop(last, "id"));
                }
                if data.len() < 1000 {
                    break;
                }
            }
            i = end;
        }
        Ok(by_addr)
    }

    /// `_packProfile(built, runtime = {})` (30 keys). JS reads `built.tokenCount` first
    /// → null/undefined built throws TypeError with exact message (N1).
    pub fn pack_profile(
        built: &JsVal,
        runtime_source: Option<&JsVal>,
    ) -> Result<JsVal, String> {
        match built {
            JsVal::Null => {
                return Err("Cannot read properties of null (reading 'tokenCount')".to_string())
            }
            JsVal::Undefined => {
                return Err(
                    "Cannot read properties of undefined (reading 'tokenCount')".to_string(),
                )
            }
            _ => {}
        }
        let b = built;
        let nn = |a: JsVal, b_: JsVal| -> JsVal {
            if a.is_nullish() {
                b_
            } else {
                a
            }
        };
        let token_count = nn(prop(b, "tokenCount"), nn(prop(b, "rawTotal"), JsVal::Number(0.0)));
        let is_high_freq = js_gte(
            &token_count,
            &JsVal::Number(richer_core::wallet_profile::HIGH_FREQ_THRESHOLD as f64),
        );
        let raw_total = nn(prop(b, "rawTotal"), token_count.clone());
        let buckets = if is_high_freq {
            JsVal::Null
        } else {
            nn(prop(b, "buckets"), JsVal::Null)
        };
        let ratio_or_zero = |k: &str| -> JsVal {
            if is_high_freq {
                JsVal::Number(0.0)
            } else {
                nn(prop(b, k), JsVal::Number(0.0))
            }
        };
        let src = match runtime_source {
            Some(v) if v.js_truthy() => v.clone(),
            _ => JsVal::Null,
        };
        Ok(JsVal::object_pairs([
            ("rawTotal", raw_total),
            ("tokenCount", token_count),
            ("buckets", buckets),
            ("dustRatio", ratio_or_zero("dustRatio")),
            ("lowRatio", ratio_or_zero("lowRatio")),
            ("lowTinyRatio", ratio_or_zero("lowTinyRatio")),
            ("badAction", JsVal::Bool(prop(b, "badAction").js_truthy())),
            ("totalBnb", nn(prop(b, "totalBnb"), JsVal::Number(0.0))),
            ("tickCount", nn(prop(b, "tickCount"), JsVal::Number(0.0))),
            (
                "aggregatedTradeCount",
                nn(prop(b, "aggregatedTradeCount"), JsVal::Null),
            ),
            ("avgBnb", nn(prop(b, "avgBnb"), JsVal::Number(0.0))),
            ("buyCount", nn(prop(b, "buyCount"), JsVal::Number(0.0))),
            ("sellCount", nn(prop(b, "sellCount"), JsVal::Number(0.0))),
            (
                "largeTradeCount",
                nn(prop(b, "largeTradeCount"), JsVal::Number(0.0)),
            ),
            (
                "effectiveTradeCount",
                nn(prop(b, "effectiveTradeCount"), JsVal::Number(0.0)),
            ),
            (
                "tier2CrashBlockSellCount",
                nn(prop(b, "tier2CrashBlockSellCount"), JsVal::Number(0.0)),
            ),
            ("tier2Ratio", nn(prop(b, "tier2Ratio"), JsVal::Null)),
            (
                "badCount14d",
                nn(prop(b, "badCount14d"), JsVal::Number(0.0)),
            ),
            ("badRatio", nn(prop(b, "badRatio"), JsVal::Number(0.0))),
            (
                "earlyLargeBuyCount",
                nn(prop(b, "earlyLargeBuyCount"), JsVal::Number(0.0)),
            ),
            (
                "crashLargeSellCount",
                nn(prop(b, "crashLargeSellCount"), JsVal::Number(0.0)),
            ),
            (
                "badBuyCount",
                nn(prop(b, "badBuyCount"), JsVal::Number(0.0)),
            ),
            (
                "badSellCount",
                nn(prop(b, "badSellCount"), JsVal::Number(0.0)),
            ),
            (
                "badBuyRatio",
                nn(prop(b, "badBuyRatio"), JsVal::Number(0.0)),
            ),
            (
                "badSellRatio",
                nn(prop(b, "badSellRatio"), JsVal::Number(0.0)),
            ),
            (
                "avgHoldSeconds",
                nn(prop(b, "avgHoldSeconds"), JsVal::Number(0.0)),
            ),
            (
                "medianHoldSeconds",
                nn(prop(b, "medianHoldSeconds"), JsVal::Null),
            ),
            ("firstSeenMs", nn(prop(b, "firstSeenMs"), JsVal::Null)),
            ("source", src),
            ("dataThroughMs", JsVal::Null),
        ]))
    }

    /// `_packProfile(built, runtime = {})` with JS default-param semantics
    /// (only `undefined` defaults; explicit `null` throws reading `source`).
    /// Body reads `built.tokenCount` before `runtime.source`, so null built wins.
    pub fn pack_profile_with_runtime(built: &JsVal, runtime: &JsVal) -> Result<JsVal, String> {
        match built {
            JsVal::Null => {
                return Err("Cannot read properties of null (reading 'tokenCount')".to_string())
            }
            JsVal::Undefined => {
                return Err(
                    "Cannot read properties of undefined (reading 'tokenCount')".to_string(),
                )
            }
            _ => {}
        }
        let runtime_v = match runtime {
            JsVal::Undefined => JsVal::object(),
            JsVal::Null => {
                return Err("Cannot read properties of null (reading 'source')".to_string())
            }
            other => other.clone(),
        };
        let src = prop(&runtime_v, "source");
        Self::pack_profile(built, Some(&src))
    }

    /// `_computeFloatStats(holders)` — JS `+` accumulation.
    pub fn compute_float_stats(holders: &[(String, JsVal)]) -> JsVal {
        let mut acc = JsVal::Number(0.0);
        for (_, net) in holders {
            acc = js_add(&acc, net);
        }
        acc
    }

    /// `_buildHoldingFactors(faState)`.
    pub fn build_holding_factors(fa_state: &FaStateView) -> JsVal {
        let supply_raw = fa_state.total_supply.clone().unwrap_or(JsVal::Undefined);
        let supply = if supply_raw.js_truthy() {
            supply_raw
        } else {
            JsVal::Number(0.0)
        };
        let truthy_or_zero = |v: &Option<JsVal>| -> f64 {
            match v {
                Some(x) if x.js_truthy() => to_num(x),
                _ => 0.0,
            }
        };
        let net_tokens =
            truthy_or_zero(&fa_state.total_buy_tokens) - truthy_or_zero(&fa_state.total_sell_tokens);
        let pct = if js_gt(&supply, &JsVal::Number(0.0)) {
            let v = net_tokens / to_num(&supply) * 100.0;
            JsVal::Number(to_fixed_num(v, 2))
        } else {
            JsVal::Null
        };
        JsVal::object_pairs([("TPAPre_walletHoldingPct", pct)])
    }

    /// `_gmgnShareStats(faState)`.
    pub fn gmgn_share_stats(fa_state: &FaStateView) -> Option<JsVal> {
        let net_map = fa_state.wallet_net_tokens.as_ref()?;
        let routed_map = fa_state.wallet_routed_buy_bnb.as_ref()?;
        let mut pos_total = JsVal::Number(0.0);
        let mut gmgn_pos = JsVal::Number(0.0);
        let mut non_gmgn_count = 0.0f64;
        for (addr, net) in net_map.iter() {
            if js_lte(net, &JsVal::Number(0.0)) {
                continue;
            }
            pos_total = js_add(&pos_total, net);
            let routed_val = routed_map.get(addr).cloned().unwrap_or(JsVal::Undefined);
            let routed = if routed_val.js_truthy() {
                routed_val
            } else {
                JsVal::Number(0.0)
            };
            if js_gt(&routed, &JsVal::Number(0.0)) {
                gmgn_pos = js_add(&gmgn_pos, net);
            } else {
                non_gmgn_count += 1.0;
            }
        }
        let pct = if js_gt(&pos_total, &JsVal::Number(0.0)) {
            let v = (to_num(&gmgn_pos) / to_num(&pos_total)) * 100.0;
            to_fixed_num(v, 2)
        } else {
            0.0
        };
        Some(JsVal::object_pairs([
            ("nonGmgnCount", JsVal::Number(non_gmgn_count)),
            ("gmgnUserPct", JsVal::Number(pct)),
        ]))
    }

    pub fn is_gmgn_user(&self, fa_state: &FaStateView, addr: &str) -> bool {
        if self.gmgn_filter.is_none() || addr.is_empty() {
            return false;
        }
        let routed_map = match &fa_state.wallet_routed_buy_bnb {
            Some(m) => m,
            None => return false,
        };
        let routed_val = routed_map.get(addr).cloned().unwrap_or(JsVal::Undefined);
        let routed = if routed_val.js_truthy() {
            routed_val
        } else {
            JsVal::Number(0.0)
        };
        js_gt(&routed, &JsVal::Number(0.0))
    }

    /// `_collectTopHolders(faState)`.
    pub fn collect_top_holders(
        &self,
        fa_state: &FaStateView,
    ) -> Vec<(String, JsVal)> {
        let mut holders: Vec<(String, JsVal)> = Vec::new();
        if let Some(map) = &fa_state.wallet_net_tokens {
            for (addr, net) in map.iter() {
                if js_gt(net, &JsVal::Number(0.0)) && !self.is_gmgn_user(fa_state, addr) {
                    holders.push((addr.clone(), net.clone()));
                }
            }
        }
        holders.sort_by(|a, b| {
            let av = to_num(&a.1);
            let bv = to_num(&b.1);
            bv.partial_cmp(&av).unwrap_or(std::cmp::Ordering::Equal)
        });
        let take = crate::wallet::scorer::slice_end(&self.max_holders, holders.len());
        holders.into_iter().take(take).collect()
    }

    /// Pure `_alignClassifiedAsOf` filter over tokenProfiles map.
    pub fn align_classified_as_of_token_profiles(
        token_profiles: &mut IndexMap<String, JsVal>,
        as_of_ms: f64,
    ) {
        for (_, p) in token_profiles.iter_mut() {
            if !p.js_truthy() {
                continue;
            }
            let vis = prop(p, "categoryVisibleAtMs");
            let vis = if vis.is_nullish() {
                prop(p, "classifiedAtMs")
            } else {
                vis
            };
            if !vis.is_nullish() && js_gt(&vis, &JsVal::Number(as_of_ms)) {
                *p = JsVal::Null;
            }
        }
    }

    /// `_buildProfileFromTicks(ticks, supabase, asOfMs, {cachedOnly})`.
    pub fn build_profile_from_ticks(
        &mut self,
        ticks: &[JsVal],
        as_of_ms: f64,
        cached_only: bool,
        repo: Option<&mut dyn TokenProfileRepo>,
    ) -> Result<JsVal, String> {
        let mut tokens: Vec<String> = Vec::new();
        for t in ticks {
            // JS `(ticks || []).map(t => t.token_address)` throws on null/undefined rows.
            let tok = match t {
                JsVal::Null => {
                    return Err("Cannot read properties of null (reading 'token_address')".to_string())
                }
                JsVal::Undefined => {
                    return Err(
                        "Cannot read properties of undefined (reading 'token_address')".to_string(),
                    )
                }
                _ => prop(t, "token_address"),
            };
            if tok.js_truthy() {
                let key = match tok {
                    JsVal::String(s) => s,
                    other => other.js_to_string(),
                };
                if !tokens.contains(&key) {
                    tokens.push(key);
                }
            }
        }
        let token_profiles: IndexMap<String, JsVal> = if cached_only {
            let mut m = IndexMap::new();
            for a in tokens.iter() {
                let v = self
                    .token_profile_cache
                    .get(a)
                    .filter(|v| v.js_truthy())
                    .cloned()
                    .unwrap_or(JsVal::Null);
                m.insert(a.clone(), v);
            }
            m
        } else {
            match repo {
                Some(r) => self.fetch_token_profiles(&tokens, r),
                None => {
                    // JS `_fetchTokenProfiles(tokens, supabase)` queries only cache misses;
                    // with no repo injected, a cache miss must fail loudly (never silently
                    // fill null and zero bad_action).
                    let missing: Vec<&String> = tokens
                        .iter()
                        .filter(|a| !self.token_profile_cache.contains_key(a.as_str()))
                        .collect();
                    if !missing.is_empty() {
                        return Err(
                            "DB token_profiles repo unavailable (memory path)".to_string()
                        );
                    }
                    let mut m = IndexMap::new();
                    for a in tokens.iter() {
                        let v = self
                            .token_profile_cache
                            .get(a)
                            .filter(|v| v.js_truthy())
                            .cloned()
                            .unwrap_or(JsVal::Null);
                        m.insert(a.clone(), v);
                    }
                    m
                }
            }
        };
        let mut token_profiles = token_profiles;
        if self.align_classified_as_of && as_of_ms != 0.0 && !as_of_ms.is_nan() {
            Self::align_classified_as_of_token_profiles(&mut token_profiles, as_of_ms);
        }
        let large_trade_bnb = if self.wallet_score_params.js_truthy() {
            let lt = prop(&self.wallet_score_params, "largeTradeBnb");
            if lt.is_nullish() { 1.0 } else { to_num(&lt) }
        } else {
            1.0
        };
        let pairs: Vec<(String, JsVal)> = token_profiles.into_iter().collect();
        self.profile_builder
            .build_profile_from_ticks(ticks, &pairs, large_trade_bnb, as_of_ms)
    }

    /// `_computeWalletProfilesBatch(holders, asOfTime)` (memory path; DB store absent).
    pub fn compute_wallet_profiles_batch_for_fixture(
        &mut self,
        holders: &[(String, JsVal)],
        as_of_time: f64,
    ) -> Result<Vec<JsVal>, String> {
        self.compute_wallet_profiles_batch(holders, as_of_time, false, None, None)
    }

    /// `_computeWalletProfilesBatch(holders, asOfTime)` with injected DB adapters.
    pub fn compute_wallet_profiles_batch_with_sources(
        &mut self,
        holders: &[(String, JsVal)],
        as_of_time: f64,
        tick_store: Option<&mut dyn TickStore>,
        profile_repo: Option<&mut dyn TokenProfileRepo>,
    ) -> Result<Vec<JsVal>, String> {
        let allow_db = tick_store.is_some() || profile_repo.is_some();
        self.compute_wallet_profiles_batch(holders, as_of_time, allow_db, tick_store, profile_repo)
    }

    fn compute_wallet_profiles_batch(
        &mut self,
        holders: &[(String, JsVal)],
        as_of_time: f64,
        allow_db: bool,
        tick_store: Option<&mut dyn TickStore>,
        profile_repo: Option<&mut dyn TokenProfileRepo>,
    ) -> Result<Vec<JsVal>, String> {
        // JS L1085: `const supabase = this._getClient();` — unconditional, before any
        // cache check (cache all-hit still invokes getter; throwing getter fails fast).
        self.get_client()?;
        let mut results: Vec<Option<JsVal>> = vec![None; holders.len()];
        let mut uncached_idx: Vec<usize> = Vec::new();
        for (i, (addr, net)) in holders.iter().enumerate() {
            if let Some((ts, profile)) = self.wallet_profile_cache.get(addr) {
                if (as_of_time - *ts) < self.cache_ttl_ms {
                    let mut p = profile.clone();
                    obj_set(&mut p, "address", JsVal::String(addr.clone()));
                    obj_set(&mut p, "netTokens", net.clone());
                    results[i] = Some(p);
                    continue;
                }
            }
            uncached_idx.push(i);
        }
        if uncached_idx.is_empty() {
            return Ok(results.into_iter().flatten().collect());
        }
        let uncached_addrs: Vec<String> = uncached_idx
            .iter()
            .map(|i| holders[*i].0.clone())
            .collect();
        let as_of_iso = to_iso_string(as_of_time)?;
        let lookback_iso = to_iso_string(as_of_time - self.profile_lookback_days * 86400000.0)?;
        let ticks_map = if self.wallet_ticks_preloaded.is_some() {
            self.fetch_wallet_ticks_batch(None, &uncached_addrs, &lookback_iso, &as_of_iso)?
        } else if allow_db {
            match tick_store {
                Some(store) => self.fetch_wallet_ticks_batch(
                    Some(store),
                    &uncached_addrs,
                    &lookback_iso,
                    &as_of_iso,
                )?,
                None => return Err("DB tick store unavailable (memory path)".to_string()),
            }
        } else {
            return Err("DB tick store unavailable (memory path)".to_string());
        };
        let mut all_tick_tokens: Vec<String> = Vec::new();
        for ticks in ticks_map.values() {
            for t in ticks {
                let tok = prop(t, "token_address");
                if tok.js_truthy() {
                    let key = match tok {
                        JsVal::String(s) => s,
                        other => other.js_to_string(),
                    };
                    if !all_tick_tokens.contains(&key) {
                        all_tick_tokens.push(key);
                    }
                }
            }
        }
        if !all_tick_tokens.is_empty() {
            let missing = all_tick_tokens
                .iter()
                .any(|a| !self.token_profile_cache.contains_key(a.as_str()));
            if missing {
                if allow_db {
                    match profile_repo {
                        Some(repo) => {
                            // JS `await _fetchTokenProfiles([...allTickTokens], supabase)`
                            self.fetch_token_profiles(&all_tick_tokens, repo);
                        }
                        None => {
                            return Err(
                                "DB token_profiles repo unavailable (memory path)".to_string()
                            )
                        }
                    }
                } else {
                    // JS would query DB; memory path without cache prefill fails the pipeline.
                    return Err("DB token_profiles repo unavailable (memory path)".to_string());
                }
            }
        }
        for i in uncached_idx {
            let addr = holders[i].0.clone();
            let ticks = ticks_map.get(&addr).cloned().unwrap_or_default();
            let built = self.build_profile_from_ticks(&ticks, as_of_time, true, None)?;
            let profile = Self::pack_profile(&built, Some(&JsVal::str("realtime")))?;
            self.wallet_profile_cache
                .insert(addr.clone(), (as_of_time, profile.clone()));
            let mut p = profile;
            obj_set(&mut p, "address", JsVal::String(addr));
            obj_set(&mut p, "netTokens", holders[i].1.clone());
            results[i] = Some(p);
        }
        if self.wallet_profile_cache.len() > 200000 {
            self.wallet_profile_cache.clear();
        }
        Ok(results.into_iter().flatten().collect())
    }

    fn compute_holder_metrics(
        &mut self,
        top_holders: &[(String, JsVal)],
        fa_state: &FaStateView,
        as_of: f64,
        tick_store: Option<&mut dyn TickStore>,
        profile_repo: Option<&mut dyn TokenProfileRepo>,
    ) -> Result<Metrics, String> {
        let allow_db = tick_store.is_some() || profile_repo.is_some();
        let mut wallet_profiles = self.compute_wallet_profiles_batch(
            top_holders,
            as_of,
            allow_db,
            tick_store,
            profile_repo,
        )?;
        let float_total = Self::compute_float_stats(top_holders);
        let holding_factors = Self::build_holding_factors(fa_state);
        let wallet_holding_pct = prop(&holding_factors, "TPAPre_walletHoldingPct");
        let creator = fa_state
            .creator_address
            .clone()
            .map(JsVal::String)
            .unwrap_or(JsVal::Null);
        let creator_truthy = creator.js_truthy();
        let float_positive = js_gt(&float_total, &JsVal::Number(0.0));
        for p in wallet_profiles.iter_mut() {
            let net = prop(p, "netTokens");
            let fp = if float_positive {
                let v = to_num(&net) / to_num(&float_total) * 100.0;
                JsVal::Number(to_fixed_num(v, 2))
            } else {
                JsVal::Number(0.0)
            };
            obj_set(p, "floatPct", fp);
            let addr = prop(p, "address");
            let is_creator = creator_truthy && addr.js_truthy() && strict_eq(&addr, &creator);
            obj_set(p, "isCreator", JsVal::Bool(is_creator));
        }
        // O-3: walletScore === null → JS scoreTokenFromHolders reads null.strategy → TypeError.
        if matches!(self.wallet_score, JsVal::Null) {
            return Err("Cannot read properties of null (reading 'strategy')".to_string());
        }
        let summary = self.scorer.score_token_from_holders(
            &mut wallet_profiles,
            &wallet_holding_pct,
            &self.wallet_score,
            &self.wallet_score_params,
        )?;
        let zhuang_retail = self.scorer.compute_zhuang_retail(&wallet_profiles)?;
        let ratio = self.scorer.compute_zhuang_retail_ratio(&zhuang_retail);
        Ok(Metrics {
            wallet_profiles,
            float_total,
            wallet_score_summary: summary,
            zhuang_retail,
            zhuang_retail_ratio: ratio,
            wallet_holding_pct,
        })
    }

    /// `_computeHolderMetrics(topHolders, faState, asOfTime)` (direct fixture entry).
    pub fn compute_holder_metrics_with_sources(
        &mut self,
        top_holders: &[(String, JsVal)],
        fa_state: &FaStateView,
        as_of: f64,
        tick_store: Option<&mut dyn TickStore>,
        profile_repo: Option<&mut dyn TokenProfileRepo>,
    ) -> Result<JsVal, String> {
        let m = self.compute_holder_metrics(top_holders, fa_state, as_of, tick_store, profile_repo)?;
        Ok(JsVal::object_pairs([
            ("walletProfiles", JsVal::array(m.wallet_profiles)),
            ("floatTotal", m.float_total),
            ("walletHoldingPct", m.wallet_holding_pct),
            ("walletScoreSummary", m.wallet_score_summary),
            ("zhuangRetail", m.zhuang_retail),
            ("zhuangRetailRatio", m.zhuang_retail_ratio),
        ]))
    }

    /// `_computeWalletScores(walletProfiles, holdingFactors)` (direct fixture entry).
    pub fn compute_wallet_scores(
        &mut self,
        wallet_profiles: &mut Vec<JsVal>,
        holding_factors: &JsVal,
    ) -> Result<JsVal, String> {
        let holding_pct = prop(holding_factors, "TPAPre_walletHoldingPct");
        self.scorer.score_token_from_holders(
            wallet_profiles,
            &holding_pct,
            &self.wallet_score,
            &self.wallet_score_params,
        )
    }

    /// `evaluate({tokenAddress, faState, asOfMs})` — memory-only (no DB round-trips).
    pub fn evaluate_memory(
        &mut self,
        token_address: &str,
        fa_state: &FaStateView,
        as_of_ms: Option<f64>,
    ) -> Value {
        self.evaluate_memory_with_sources(token_address, fa_state, as_of_ms, None, None)
    }

    /// `evaluate` with optional DB adapters for cache misses (`_computeWalletProfilesBatch`
    /// tick fetch / `_fetchTokenProfiles` prewarm). Mirrors JS when `_walletTicksPreloaded`
    /// is absent and a Supabase client is available; `None` keeps the memory-only contract.
    pub fn evaluate_memory_with_sources(
        &mut self,
        token_address: &str,
        fa_state: &FaStateView,
        as_of_ms: Option<f64>,
        tick_store: Option<&mut dyn TickStore>,
        profile_repo: Option<&mut dyn TokenProfileRepo>,
    ) -> Value {
        let t0 = self.clock.now_ms();
        let as_of = match as_of_ms {
            Some(v) if v.is_finite() && v > 0.0 => v,
            _ => self.clock.now_ms(),
        };
        let lines_js = self._lines_jsval.clone();
        let res = self.evaluate_memory_inner(
            token_address,
            fa_state,
            as_of,
            t0,
            tick_store,
            profile_repo,
        );
        match res {
            Ok(v) => v,
            Err(reason) => {
                let duration = self.clock.now_ms() - t0;
                jobj(vec![
                    ("status", Value::String("fail".into())),
                    ("reason", Value::String(reason)),
                    ("lines", jval(&lines_js)),
                    ("durationMs", jnum(duration)),
                ])
            }
        }
    }

    fn evaluate_memory_inner(
        &mut self,
        token_address: &str,
        fa_state: &FaStateView,
        as_of: f64,
        t0: f64,
        tick_store: Option<&mut dyn TickStore>,
        profile_repo: Option<&mut dyn TokenProfileRepo>,
    ) -> Result<Value, String> {
        let top_holders = self.collect_top_holders(fa_state);
        if top_holders.is_empty() {
            return Ok(jobj(vec![
                ("status", Value::String("insufficient_data".into())),
                ("reason", Value::String("no_positive_holders".into())),
                ("lines", jval(&self._lines_jsval)),
                ("durationMs", jnum(self.clock.now_ms() - t0)),
            ]));
        }
        let metrics = self.compute_holder_metrics(
            &top_holders,
            fa_state,
            as_of,
            tick_store,
            profile_repo,
        )?;
        let wallet_profiles = metrics.wallet_profiles;

        // gmgn
        let gmgn_user_pct: JsVal = if self.gmgn_filter.is_some() {
            match Self::gmgn_share_stats(fa_state) {
                Some(st) => {
                    let p = prop(&st, "gmgnUserPct");
                    if p.is_nullish() { JsVal::Null } else { p }
                }
                None => JsVal::Null,
            }
        } else {
            JsVal::Null
        };
        let gmgn_exempt = match (&self.gmgn_filter, &gmgn_user_pct) {
            (Some(f), JsVal::Number(n)) if !gmgn_user_pct.is_nullish() => {
                n.is_finite() && *n >= f.exempt_pct
            }
            (Some(f), v) if !v.is_nullish() => js_gte(v, &JsVal::Number(f.exempt_pct)),
            _ => false,
        };

        // top5 summary
        let summary_items: Vec<Value> = wallet_profiles
            .iter()
            .take(5)
            .map(|p| {
                let address = prop(p, "address");
                let net = prop(p, "netTokens");
                let float_pct = prop(p, "floatPct");
                let score = prop(p, "score");
                let class_name = prop(p, "className");
                let is_creator = prop(p, "isCreator");
                jobj(vec![
                    (
                        "address",
                        if address.is_nullish() { Value::Null } else { jval(&address) },
                    ),
                    (
                        "netTokens",
                        if net.is_nullish() { Value::Null } else { jval(&net) },
                    ),
                    (
                        "floatPct",
                        if float_pct.is_nullish() { Value::Null } else { jval(&float_pct) },
                    ),
                    (
                        "score",
                        if score.is_nullish() { Value::Null } else { jval(&score) },
                    ),
                    (
                        "className",
                        if class_name.is_nullish() { Value::Null } else { jval(&class_name) },
                    ),
                    ("isCreator", Value::Bool(is_creator.js_truthy())),
                ])
            })
            .collect();
        let holders_analyzed = wallet_profiles.len() as f64;

        // conviction
        let conviction_val: JsVal = {
            let tok_ticks: Option<Vec<JsVal>> = self
                .token_ticks_preloaded
                .as_ref()
                .and_then(|m| m.get(token_address).cloned());
            match tok_ticks {
                None => JsVal::object_pairs([
                    ("model", JsVal::str("conviction-v1")),
                    ("available", JsVal::Bool(false)),
                    ("reason", JsVal::str("no_token_ticks")),
                ]),
                Some(ticks) if ticks.is_empty() => JsVal::object_pairs([
                    ("model", JsVal::str("conviction-v1")),
                    ("available", JsVal::Bool(false)),
                    ("reason", JsVal::str("no_token_ticks")),
                ]),
                Some(ticks) => {
                    let net_tokens: JsVal = match &fa_state.wallet_net_tokens {
                        Some(m) => {
                            let pairs: Vec<JsVal> = m
                                .iter()
                                .map(|(k, v)| JsVal::array(vec![JsVal::String(k.clone()), v.clone()]))
                                .collect();
                            JsVal::object_from(vec![("$jsMap".to_string(), JsVal::array(pairs))])
                        }
                        None => JsVal::Undefined,
                    };
                    let input = JsVal::object_pairs([
                        ("tokenTicks", JsVal::array(ticks)),
                        ("netTokens", net_tokens),
                        ("asOfMs", JsVal::Number(as_of)),
                        ("config", self._conviction_config_jsval.clone()),
                    ]);
                    match compute_conviction(&input) {
                        Ok(v) => decode_to_jsval(&v),
                        Err(e) => JsVal::object_pairs([
                            ("model", JsVal::str("conviction-v1")),
                            ("available", JsVal::Bool(false)),
                            (
                                "reason",
                                JsVal::String(format!("conviction_error:{}", e)),
                            ),
                        ]),
                    }
                }
            }
        };

        // walletHistory
        let wallet_history: JsVal = {
            let wh_cfg = self.conviction_config.wallet_history.clone();
            let has_index = self.wallet_ticks_preloaded.is_some()
                && self.token_ticks_preloaded.is_some();
            if !wh_cfg.enabled || !has_index {
                JsVal::object_pairs([
                    ("available", JsVal::Bool(false)),
                    ("reason", JsVal::str("disabled_or_no_index")),
                    ("score", JsVal::Null),
                ])
            } else {
                let mut all_h: Vec<(String, f64)> = Vec::new();
                if let Some(m) = &fa_state.wallet_net_tokens {
                    for (addr, net_raw) in m.iter() {
                        let net = to_num(net_raw);
                        if net.is_finite() && net > 0.0 {
                            all_h.push((addr.clone(), net));
                        }
                    }
                }
                all_h.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
                let take = crate::wallet::scorer::slice_end(&self.max_holders, all_h.len());
                let wh_cfg_js = JsVal::object_pairs([
                    ("enabled", JsVal::Bool(wh_cfg.enabled)),
                    (
                        "excludeCategories",
                        JsVal::array(
                            wh_cfg
                                .exclude_categories
                                .iter()
                                .map(|s| JsVal::String(s.clone()))
                                .collect(),
                        ),
                    ),
                ]);
                let config_wrap = JsVal::object_pairs([("walletHistory", wh_cfg_js)]);
                let mut items: Vec<JsVal> = Vec::new();
                let mut wh_err: Option<String> = None;
                for (addr, net) in all_h.into_iter().take(take) {
                    let w_ticks = self
                        .wallet_ticks_preloaded
                        .as_ref()
                        .and_then(|m| m.get(&addr).cloned());
                    let (score, counted) = match w_ticks {
                        None => (0.0, 0.0),
                        Some(ticks) if ticks.is_empty() => (0.0, 0.0),
                        Some(ticks) => {
                            let token_ticks = self.token_ticks_preloaded.clone();
                            let token_profiles = self.token_profile_cache.clone();
                            let get_ticks = |tok: &str| -> Result<Option<Vec<JsVal>>, String> {
                                Ok(token_ticks.as_ref().and_then(|m| m.get(tok).cloned()))
                            };
                            let get_cat = |tok: &str| -> Result<Option<String>, String> {
                                let tp = token_profiles.get(tok);
                                match tp {
                                    Some(JsVal::Object(_)) => {
                                        let c = prop(tp.unwrap_or(&JsVal::Null), "category");
                                        if c.js_truthy() {
                                            Ok(Some(c.js_to_string()))
                                        } else {
                                            Ok(None)
                                        }
                                    }
                                    _ => Ok(None),
                                }
                            };
                            let q = compute_wallet_history_quality_with(
                                &JsVal::array(ticks),
                                Some(&get_ticks),
                                Some(&get_cat),
                                &JsVal::Number(as_of),
                                Some(&JsVal::String(token_address.to_string())),
                                &config_wrap,
                            );
                            match q {
                                Ok(v) => {
                                    let s = v.get("score").and_then(|x| x.as_f64()).unwrap_or(0.0);
                                    let c = v.get("counted").and_then(|x| x.as_f64()).unwrap_or(0.0);
                                    (s, c)
                                }
                                Err(e) => {
                                    wh_err = Some(e);
                                    (0.0, 0.0)
                                }
                            }
                        }
                    };
                    if wh_err.is_some() {
                        break;
                    }
                    items.push(JsVal::object_pairs([
                        ("netTokens", JsVal::Number(net)),
                        ("score", JsVal::Number(score)),
                        ("counted", JsVal::Number(counted)),
                    ]));
                }
                if let Some(e) = wh_err {
                    JsVal::object_pairs([
                        ("available", JsVal::Bool(false)),
                        (
                            "reason",
                            JsVal::String(format!("wallet_history_error:{}", e)),
                        ),
                        ("score", JsVal::Null),
                    ])
                } else {
                    let agg_v = aggregate_wallet_history_quality(&JsVal::array(items));
                    let get_f = |k: &str| agg_v.get(k).and_then(|x| x.as_f64());
                    let get_v = |k: &str| -> JsVal {
                        match agg_v.get(k) {
                            Some(v) if v.is_null() => JsVal::Null,
                            Some(v) => JsVal::Number(v.as_f64().unwrap_or(f64::NAN)),
                            None => JsVal::Null,
                        }
                    };
                    let _ = get_f;
                    JsVal::object_pairs([
                        ("available", JsVal::Bool(true)),
                        ("score", get_v("score")),
                        ("top3Score", get_v("top3Score")),
                        ("holderCount", get_v("holderCount")),
                        ("holdersWithHistory", get_v("holdersWithHistory")),
                    ])
                }
            }
        };

        let ratio_inf = !matches!(metrics.zhuang_retail_ratio, JsVal::Number(n) if n.is_finite());
        let ratio_val = if ratio_inf {
            JsVal::Null
        } else {
            metrics.zhuang_retail_ratio.clone()
        };
        let summary_score: JsVal = if metrics.wallet_score_summary.js_truthy() {
            let v = prop(&metrics.wallet_score_summary, "totalScore");
            if v.is_nullish() { JsVal::Null } else { v }
        } else {
            JsVal::Null
        };
        let duration_ms = self.clock.now_ms() - t0;
        let input = JsVal::object_pairs([
            ("lines", self._lines_jsval.clone()),
            ("score", summary_score),
            ("ratio", ratio_val),
            ("ratioInfinite", JsVal::Bool(ratio_inf)),
            ("zhuang", metrics.zhuang_retail.clone()),
            ("walletHoldingPct", metrics.wallet_holding_pct.clone()),
            ("gmgnUserPct", gmgn_user_pct),
            ("gmgnExempt", JsVal::Bool(gmgn_exempt)),
            ("holdersAnalyzed", JsVal::Number(holders_analyzed)),
            (
                "topHoldersSummary",
                JsVal::array(summary_items.into_iter().map(decoded_to_jsval).collect()),
            ),
            ("durationMs", JsVal::Number(duration_ms)),
            ("asOfMs", JsVal::Number(as_of)),
            ("conviction", conviction_val),
            (
                "convictionLines",
                JsVal::object_pairs([
                    (
                        "zhuangStrengthThr",
                        JsVal::Number(self.conviction_config.lines.zhuang_strength_thr),
                    ),
                    (
                        "retailWillingnessThr",
                        JsVal::Number(self.conviction_config.lines.retail_willingness_thr),
                    ),
                    (
                        "convictionThr",
                        JsVal::Number(self.conviction_config.lines.conviction_thr),
                    ),
                    (
                        "zhuangDumpLine",
                        JsVal::Number(self.conviction_config.lines.zhuang_dump_line),
                    ),
                ]),
            ),
            ("convictionEnabled", JsVal::Bool(self.conviction_config.enabled)),
            ("walletHistory", wallet_history),
        ]);
        let out = evaluate_tpa_gate_val(&input)?;
        Ok(jval(&out))
    }

    /// Value-level `evaluate({tokenAddress, faState, asOfMs})`.
    pub fn evaluate_value(&mut self, input: &JsVal) -> Value {
        let token_raw = prop(input, "tokenAddress");
        let token_address = token_raw.js_to_string();
        let fa = prop(input, "faState");
        let fa_state = FaStateView::from_jsval(&fa);
        let as_of_raw = prop(input, "asOfMs");
        let as_of = match as_of_raw {
            JsVal::Number(n) if n.is_finite() && n > 0.0 => Some(n),
            _ => None,
        };
        self.evaluate_memory(&token_address, &fa_state, as_of)
    }

    /// `destroy()`.
    pub fn destroy(&mut self) {
        self.wallet_profile_cache.clear();
        self.token_profile_cache.clear();
        self.wallet_ticks_preloaded = None;
        self.token_ticks_preloaded = None;
        self.live_ticks_buffer_start_ms = None;
    }

    /// `_fetchAndBuildProfile(address, asOfTime, opts)` — unconditional `_getClient()`,
    /// fetch ticks, real builder, pack; `collectBreakdown` returns the wrapper
    /// `{profile, breakdown:{offline:null, inc:built}}`.
    pub fn fetch_and_build_profile(
        &mut self,
        store: &mut dyn TickStore,
        repo: &mut dyn TokenProfileRepo,
        address: &str,
        as_of_time: f64,
        collect_breakdown: bool,
    ) -> Result<JsVal, String> {
        self.get_client()?;
        let as_of_iso = to_iso_string(as_of_time)?;
        let lookback_iso = to_iso_string(as_of_time - self.profile_lookback_days * 86400000.0)?;
        let ticks = self.fetch_wallet_ticks(store, address, &lookback_iso, &as_of_iso)?;
        let built = self.build_profile_from_ticks(&ticks, as_of_time, false, Some(repo))?;
        let profile = Self::pack_profile(&built, Some(&JsVal::str("realtime")))?;
        if collect_breakdown {
            Ok(JsVal::object_pairs([
                ("profile", profile),
                (
                    "breakdown",
                    JsVal::object_pairs([("offline", JsVal::Null), ("inc", built)]),
                ),
            ]))
        } else {
            Ok(profile)
        }
    }

    /// `_computeWalletProfile(address, asOfTime, opts)` (web single holder path).
    ///
    /// Bit-exact quirk (spec §6.6 / DIV-M3-WALLET-005): with `collectBreakdown:true`
    /// `_fetchAndBuildProfile` returns the `{profile, breakdown}` wrapper and JS
    /// caches that wrapper verbatim; subsequent cache hits return `{...wrapper, address}`.
    pub fn compute_wallet_profile(
        &mut self,
        store: &mut dyn TickStore,
        repo: &mut dyn TokenProfileRepo,
        address: &str,
        as_of_time: f64,
        collect_breakdown: bool,
    ) -> Result<JsVal, String> {
        if let Some((ts, profile)) = self.wallet_profile_cache.get(address) {
            if (as_of_time - *ts) < self.cache_ttl_ms {
                let mut p = profile.clone();
                obj_set(&mut p, "address", JsVal::String(address.to_string()));
                return Ok(p);
            }
        }
        let entry = self.fetch_and_build_profile(
            store,
            repo,
            address,
            as_of_time,
            collect_breakdown,
        )?;
        self.wallet_profile_cache
            .insert(address.to_string(), (as_of_time, entry.clone()));
        if self.wallet_profile_cache.len() > 200000 {
            self.wallet_profile_cache.clear();
        }
        let mut p = entry;
        obj_set(&mut p, "address", JsVal::String(address.to_string()));
        Ok(p)
    }
}

/// Decode fixture-encoded output Value back into JsVal (handles nested markers).
fn decode_to_jsval(v: &Value) -> JsVal {
    decode_fixture(v).unwrap_or(JsVal::Null)
}

fn decoded_to_jsval(v: Value) -> JsVal {
    decode_to_jsval(&v)
}

/// `new Date(Date.parse(v))` coercion helper for `_normalizeTokenProfile`
/// (`Date.parse(r.classified_at || p.classified_at)`).
fn date_parse_value_coerced(v: &JsVal) -> f64 {
    crate::jstime::date_parse_value(v)
}

/// Fixture helper: `_packProfile` JSON.
pub fn pack_profile_json(built: &JsVal, runtime_source: Option<&JsVal>) -> Result<Value, String> {
    TpaGateService::pack_profile(built, runtime_source).map(|v| jval(&v))
}

/// Fixture helper: `_normalizeTokenProfile` JSON.
pub fn normalize_token_profile_json(r: &JsVal) -> Value {
    jval(&TpaGateService::normalize_token_profile(r))
}

/// Fixture helper: `_buildHoldingFactors` JSON.
pub fn build_holding_factors_json(fa: &JsVal) -> Value {
    let st = FaStateView::from_jsval(fa);
    jval(&TpaGateService::build_holding_factors(&st))
}

/// Fixture helper: `_gmgnShareStats` JSON (null when either map absent).
pub fn gmgn_share_stats_json(fa: &JsVal) -> Value {
    let st = FaStateView::from_jsval(fa);
    match TpaGateService::gmgn_share_stats(&st) {
        Some(v) => jval(&v),
        None => Value::Null,
    }
}

/// Fixture helper: `_collectTopHolders` JSON with given gmgnFilter/maxHolders.
pub fn collect_top_holders_json(fa: &JsVal, gmgn_filter: Option<&JsVal>, max_holders: &JsVal) -> Value {
    let st = FaStateView::from_jsval(fa);
    let svc = TpaGateService::stub_for_helpers(gmgn_filter, max_holders);
    let holders = svc.collect_top_holders(&st);
    Value::Array(
        holders
            .into_iter()
            .map(|(addr, net)| {
                jobj(vec![
                    ("address", Value::String(addr)),
                    ("net", jval(&net)),
                ])
            })
            .collect(),
    )
}

/// Fixture helper: `_computeFloatStats` JSON.
pub fn compute_float_stats_json(holders: &JsVal) -> Value {
    let arr: &[JsVal] = match holders {
        JsVal::Array(a) => a.as_slice(),
        _ => &[],
    };
    let pairs: Vec<(String, JsVal)> = arr
        .iter()
        .enumerate()
        .map(|(i, h)| (i.to_string(), prop(h, "net")))
        .collect();
    jval(&TpaGateService::compute_float_stats(&pairs))
}

/// Fixture helper: `_alignClassifiedAsOf` on a tokenProfiles map.
pub fn align_token_profiles_json(token_profiles: &JsVal, as_of_ms: &JsVal) -> Value {
    let mut map = index_map_from_js(token_profiles).unwrap_or_default();
    let as_of = to_num(as_of_ms);
    TpaGateService::align_classified_as_of_token_profiles(&mut map, as_of);
    let entries: Vec<(String, JsVal)> = map.into_iter().collect();
    jval(&JsVal::object_from(entries))
}

impl TpaGateService {
    pub fn stub_for_helpers(gmgn_filter: Option<&JsVal>, max_holders: &JsVal) -> Self {
        let gf = match gmgn_filter {
            Some(v) if v.js_truthy() && matches!(prop(v, "enabled"), JsVal::Bool(true)) => {
                Some(GmgnFilter {
                    exempt_pct: to_num(&prop(v, "exemptPct")),
                })
            }
            _ => None,
        };
        Self {
            lines: crate::tpa_gate::DEFAULT_TPA_LINES,
            _lines_jsval: crate::tpa_gate::default_lines_jsval(),
            conviction_config: resolve_conviction_config(&JsVal::object())
                .unwrap_or_else(|_| ConvictionConfig::default()),
            _conviction_config_jsval: conviction_config_to_jsval(&ConvictionConfig::default()),
            profile_lookback_days: 14.0,
            cache_ttl_ms: 600000.0,
            max_holders: max_holders.clone(),
            wallet_score: JsVal::Null,
            wallet_score_params: JsVal::Null,
            gmgn_filter: gf,
            wallet_profile_cache: IndexMap::new(),
            token_profile_cache: IndexMap::new(),
            wallet_ticks_preloaded: None,
            token_ticks_preloaded: None,
            live_ticks_buffer_start_ms: None,
            live_ticks_preload_minutes: 0.0,
            live_ticks_preload_max_minutes: 1440.0,
            live_ticks_retain_hours: None,
            live_ticks_trimmed_rows: 0.0,
            fetch_ticks_pre_buffer_n: 0.0,
            align_classified_as_of: false,
            clock: Box::new(richer_core::FixedClock::new(0.0)),
            logger: Box::new(NoopLogger),
            profile_builder: Box::new(crate::wallet::tpa_adapter::RealWalletProfileBuilder),
            scorer: Box::new(crate::wallet::tpa_adapter::RealWalletScorer::default()),
            client_provider: Some(Box::new(crate::tpa_io::ZeroDbClientProvider)),
        }
    }
}

// keep imports used
#[allow(dead_code)]
fn _keep_default_lines() -> f64 {
    let _ = DEFAULT_CONVICTION_LINES.zhuang_strength_thr;
    let _ = jsnum::round(0.0);
    let _ = build_tpa_factors_snapshot_val(&JsVal::Null);
    let _ = IndexSet::<String>::new();
    0.0
}
