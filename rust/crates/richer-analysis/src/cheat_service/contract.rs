//! Active service DB I/O seam implementations (pull ticks / shadow audit /
//! load create meta / write row) with injected `CheatDb`/`SleepSink`.

use std::collections::HashMap;

use richer_core::jsnum;
use richer_strategy::JsVal;

use crate::engine_contract::JsThrowError;
use crate::jsutil::{js_lt, prop};
use crate::jstime::to_iso_string;

use super::pull::{
    build_digest, build_row, latest_quote_token, normalize_meta, shadow_align, shadow_digest,
    watermark_of,
};
use super::types::CheatCheckService;

impl CheatCheckService {
    /// `_pullTicks(token, anchorMs = null)`.
    pub fn pull_ticks(
        &mut self,
        token: &str,
        anchor_ms: Option<f64>,
    ) -> Result<JsVal, JsThrowError> {
        let has_pull = self.deps.pull_ticks.is_some();
        if has_pull {
            let mem = match self.deps.pull_ticks.as_mut() {
                Some(src) => src
                    .pull_ticks(token, anchor_ms)
                    .map_err(JsThrowError::error)?,
                None => JsVal::Undefined,
            };
            let rows = prop(&mem, "rows");
            let is_hit = mem.js_truthy()
                && matches!(&rows, JsVal::Array(a) if !a.is_empty());
            if is_hit {
                let capped = JsVal::Bool(prop(&mem, "capped").js_truthy());
                return Ok(JsVal::object_pairs([
                    ("rows", rows.clone()),
                    ("anchorTickCount", prop(&mem, "anchorTickCount")),
                    ("capped", capped),
                    ("watermark", watermark_of(&rows)),
                    ("quoteToken", latest_quote_token(&rows)),
                    ("fromMem", JsVal::Bool(true)),
                ]));
            }
            let anchor_txt = match anchor_ms {
                Some(v) => jsnum::number_to_string(v),
                None => "无".to_string(),
            };
            self.log(
                "info",
                &format!(
                    "mem拉数miss（600ms+DB 兜底）| {} anchor={}",
                    token, anchor_txt
                ),
            );
            let flush = self.cfg.settle_flush_ms;
            self.sleep_ms(flush);
        }
        self.pull_ticks_db(token, anchor_ms)
    }

    /// `_pullTicksDb(token, anchorMs = null)`.
    pub fn pull_ticks_db(
        &mut self,
        token: &str,
        anchor_ms: Option<f64>,
    ) -> Result<JsVal, JsThrowError> {
        let anchor_iso = match anchor_ms {
            Some(ms) => match to_iso_string(ms) {
                Ok(s) => Some(s),
                Err(m) => {
                    return Err(JsThrowError {
                        name: "RangeError",
                        message: m,
                    })
                }
            },
            None => None,
        };
        let pull_limit = self.cfg.pull_limit;
        let tail_rows = {
            let db = self.deps.db.as_mut().ok_or_else(|| {
                JsThrowError::error("dbClient missing (inject CheatDb seam)")
            })?;
            db.pull_ticks_tail(token, anchor_iso.as_deref(), pull_limit)
                .map_err(|m| JsThrowError::error(format!("ticks 拉取失败: {}", m)))?
        };
        if tail_rows.is_empty() {
            return Ok(JsVal::object_pairs([
                ("rows", JsVal::array(Vec::new())),
                ("anchorTickCount", JsVal::Number(0.0)),
                ("capped", JsVal::Bool(false)),
                ("watermark", JsVal::Null),
                ("quoteToken", JsVal::Null),
            ]));
        }
        if (tail_rows.len() as f64) < pull_limit {
            let mut rows = tail_rows.clone();
            rows.reverse();
            let rows_arr = JsVal::array(rows);
            return Ok(JsVal::object_pairs([
                ("rows", rows_arr.clone()),
                (
                    "anchorTickCount",
                    JsVal::Number(tail_rows.len() as f64),
                ),
                ("capped", JsVal::Bool(false)),
                ("watermark", watermark_of(&rows_arr)),
                ("quoteToken", latest_quote_token(&rows_arr)),
            ]));
        }
        // Full cap: fetch head, dedupe by block:log, concat head + reversed tail.
        let head_limit = self.cfg.head_limit;
        let head_rows = {
            let db = self.deps.db.as_mut().ok_or_else(|| {
                JsThrowError::error("dbClient missing (inject CheatDb seam)")
            })?;
            db.pull_ticks_head(token, anchor_iso.as_deref(), head_limit)
                .map_err(|m| JsThrowError::error(format!("ticks 首段拉取失败: {}", m)))?
        };
        let key_of = |r: &JsVal| -> String {
            format!(
                "{}:{}",
                prop(r, "block_number").js_to_string(),
                prop(r, "log_index").js_to_string()
            )
        };
        let mut seen: Vec<String> = tail_rows.iter().map(key_of).collect();
        let mut merged: Vec<JsVal> = Vec::with_capacity(head_rows.len() + tail_rows.len());
        for r in head_rows.iter() {
            let k = key_of(r);
            if !seen.iter().any(|x| x == &k) {
                seen.push(k);
                merged.push(r.clone());
            }
        }
        let mut tail_rev = tail_rows.clone();
        tail_rev.reverse();
        merged.extend(tail_rev);
        let rows_arr = JsVal::array(merged);
        Ok(JsVal::object_pairs([
            ("rows", rows_arr.clone()),
            ("anchorTickCount", JsVal::Number(tail_rows.len() as f64)),
            ("capped", JsVal::Bool(true)),
            ("watermark", watermark_of(&rows_arr)),
            ("quoteToken", latest_quote_token(&rows_arr)),
        ]))
    }

    /// `_shadowAudit(token, memPull)` — fire-and-forget audit (sync here), never throws.
    pub fn shadow_audit(&mut self, token: &str, mem_pull: &JsVal) {
        let wait = self.cfg.settle_delay_ms + 2000.0;
        self.sleep_ms(wait);
        let db_pull = match self.pull_ticks_db(token, None) {
            Ok(v) => v,
            Err(_) => {
                self.stats.shadow_errors += 1;
                return;
            }
        };
        self.stats.shadow_audits += 1;
        let wm = prop(mem_pull, "watermark");
        if !wm.js_truthy() {
            return;
        }
        let db_rows = prop(&db_pull, "rows");
        let db_aligned = shadow_align(&db_rows, &wm);
        let mem_rows = prop(mem_pull, "rows");
        let mem_digest = shadow_digest(&mem_rows);
        let db_digest = shadow_digest(&db_aligned);
        if db_digest != mem_digest {
            self.stats.shadow_mismatches += 1;
            let mem_n = match &mem_rows {
                JsVal::Array(a) => a.len().to_string(),
                _ => "undefined".to_string(),
            };
            let aligned_n = match &db_aligned {
                JsVal::Array(a) => a.len().to_string(),
                _ => "undefined".to_string(),
            };
            let msg = format!(
                "memSource 对拍不一致 | {} mem={}行 capped={}锚={} db对齐={}行（DB 侧缺行=flush 故障信号；mem 多行未落库=瞬态）",
                token,
                mem_n,
                prop(mem_pull, "capped").js_to_string(),
                prop(mem_pull, "anchorTickCount").js_to_string(),
                aligned_n
            );
            self.log("warn", &msg);
        }
    }

    /// `_normalizeMeta(token, tokenMeta, pull, createMeta = null)`.
    pub fn normalize_meta_op(
        &self,
        token: &str,
        token_meta: &JsVal,
        pull: &JsVal,
        create_meta: &JsVal,
    ) -> Result<JsVal, JsThrowError> {
        normalize_meta(token, token_meta, pull, create_meta)
    }

    /// `_loadCreateMeta(token)` — token-level lifetime cache, fail-open `{}`.
    pub fn load_create_meta(&mut self, token: &str) -> JsVal {
        if let Some(cache) = &self.create_meta_cache {
            if let Some(v) = cache.get(token) {
                return v.clone();
            }
        }
        let mut out = JsVal::object();
        if let Some(db) = self.deps.db.as_mut() {
            if let Ok(rows) = db.load_create_event_rows(token) {
                if let Some(row) = rows.first() {
                    let p = prop(row, "payload");
                    if p.js_truthy() {
                        let creator = prop(&p, "creator");
                        let tx_hash = prop(&p, "txHash");
                        let tx_snake = prop(&p, "tx_hash");
                        let tx = if tx_hash.js_truthy() {
                            tx_hash
                        } else if tx_snake.js_truthy() {
                            tx_snake
                        } else {
                            JsVal::Null
                        };
                        out = JsVal::object_pairs([
                            (
                                "creator",
                                if creator.js_truthy() { creator } else { JsVal::Null },
                            ),
                            ("txHash", tx),
                        ]);
                    }
                }
            }
        }
        let cache = self.create_meta_cache.get_or_insert_with(HashMap::new);
        cache.insert(token.to_string(), out.clone());
        out
    }

    /// `_writeRow(token, meta, pull, mapped, raw, context, derived)`.
    pub fn write_row(
        &mut self,
        token: &str,
        meta: &JsVal,
        pull: &JsVal,
        mapped: &JsVal,
        raw: &JsVal,
        context: &JsVal,
        derived: &JsVal,
    ) {
        if !self.cfg.persist {
            self.stats.persist_skipped += 1;
            return;
        }
        let prompt_key = format!("{}\0{}", token, self.version_key_str());
        let is_first = !self.prompt_written.contains(&prompt_key);
        let strong = self.strongbacker_like.contains(token);
        let digest = match build_digest(pull, mapped, derived, strong) {
            Ok(d) => d,
            Err(e) => {
                self.stats.write_failed += 1;
                self.log(
                    "error",
                    &format!("落库失败（行丢，loud 留痕） | {} {}", token, e.message),
                );
                return;
            }
        };
        let version = self.version_js();
        let row = build_row(
            token, meta, pull, mapped, raw, context, digest, version, is_first,
        );
        let res = match self.deps.db.as_mut() {
            Some(db) => db.insert_cheat_detection(row),
            None => Err("dbClient missing".to_string()),
        };
        match res {
            Ok(()) => {
                if raw.js_truthy() && is_first {
                    self.prompt_written.insert(prompt_key);
                }
                self.stats.rows_written += 1;
            }
            Err(e) => {
                self.stats.write_failed += 1;
                self.log(
                    "error",
                    &format!("落库失败（行丢，loud 留痕） | {} {}", token, e),
                );
            }
        }
    }

    pub fn _unused_js_lt(&self, a: &JsVal, b: &JsVal) -> bool {
        js_lt(a, b)
    }
}
