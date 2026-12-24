//! TickCache state machine (`getOrFetch`): MISS / FRESH / STALE / bypass /
//! 回缩 / frozen / forceRefresh / delta sidecar / compaction.
//!
//! Pure synchronous core with injected `TickSource`, `Logger`, `Clock`.
//! In-process pending-request dedup (`_pendingWrites`) is an async concurrency
//! concern of the engine loader layer (see crate report).

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};

use richer_core::jsnum::{self, JsValue};
use richer_core::Clock;

use crate::js_json;
use crate::logging::{LogLevel, Logger};

use super::codec::{self, TickCacheError, TickRow};
use super::store;

pub const TAG: &str = "BacktestTickCache";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CacheSource {
    Miss,
    Fresh,
    Stale,
    Bypass,
    Frozen,
}

impl CacheSource {
    pub fn as_str(self) -> &'static str {
        match self {
            CacheSource::Miss => "miss",
            CacheSource::Fresh => "fresh",
            CacheSource::Stale => "stale",
            CacheSource::Bypass => "bypass",
            CacheSource::Frozen => "frozen",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct FetchOutcome {
    pub rows: Vec<TickRow>,
    pub source: CacheSource,
}

/// Injected data source callbacks (engine loader provides DB-backed impl).
pub trait TickSource {
    fn fetch_rows(&mut self, after_id: f64) -> Result<Vec<TickRow>, TickCacheError>;
    fn probe_max_id(&mut self, anchor: f64) -> Result<Option<f64>, TickCacheError>;
    fn anchor_exists(&mut self, id: f64) -> Result<bool, TickCacheError>;
}

pub struct GetOrFetchArgs<'a> {
    pub source_experiment_id: &'a str,
    pub platform: &'a str,
    pub addresses: Option<&'a [String]>,
    pub columns_tag: Option<&'a str>,
    pub force_refresh: bool,
    pub frozen: bool,
}

struct PendingSlot {
    /// TC-OQ-3: same-key waiters clone the shared `Arc`, so `r1 === r2` and
    /// `r1.rows === r2.rows` hold as real pointer identity (not value equality).
    state: Mutex<Option<Result<Arc<FetchOutcome>, TickCacheError>>>,
    cv: Condvar,
}

impl PendingSlot {
    fn new() -> Self {
        Self {
            state: Mutex::new(None),
            cv: Condvar::new(),
        }
    }
}

pub struct TickCache<'c> {
    pub cache_dir: PathBuf,
    pub experiment_id: Option<String>,
    pub delta_compaction_rows: usize,
    logger: &'c dyn Logger,
    clock: &'c (dyn Clock + Sync),
    /// In-process pending dedup keyed `sourceExperimentId::platform`
    /// (TC-OQ-3 default: same key shares the first call's result/error).
    pending: Mutex<HashMap<String, Arc<PendingSlot>>>,
}

impl<'c> TickCache<'c> {
    pub fn new(
        cache_dir: impl Into<PathBuf>,
        experiment_id: Option<String>,
        delta_compaction_rows: Option<usize>,
        logger: &'c dyn Logger,
        clock: &'c (dyn Clock + Sync),
    ) -> Self {
        // JS `opts.deltaCompactionRows || 300000`: 0 -> default.
        let compaction = match delta_compaction_rows {
            Some(v) if v != 0 => v,
            _ => codec::DELTA_COMPACTION_ROWS,
        };
        Self {
            cache_dir: cache_dir.into(),
            experiment_id,
            delta_compaction_rows: compaction,
            logger,
            clock,
            pending: Mutex::new(HashMap::new()),
        }
    }

    pub fn default_cache_dir() -> PathBuf {
        PathBuf::from(codec::DEFAULT_REL_CACHE_DIR)
    }

    pub fn dir_for(&self, source_experiment_id: &str) -> PathBuf {
        self.cache_dir.join(source_experiment_id)
    }
    pub fn data_path(&self, scope: &str, platform: &str) -> PathBuf {
        self.dir_for(scope).join(format!("{}.jsonl.gz", platform))
    }
    pub fn meta_path(&self, scope: &str, platform: &str) -> PathBuf {
        self.dir_for(scope).join(format!("{}.meta.json", platform))
    }
    pub fn delta_path(&self, scope: &str, platform: &str) -> PathBuf {
        self.dir_for(scope).join(format!("{}.delta.jsonl", platform))
    }

    fn log(&self, level: LogLevel, msg: &str) {
        self.logger
            .log(level, self.experiment_id.as_deref(), TAG, msg);
    }

    /// Number of in-flight pending getOrFetch calls (parity/debug).
    pub fn pending_len(&self) -> usize {
        self.pending
            .lock()
            .map(|m| m.len())
            .unwrap_or(0)
    }

    pub fn has(&self, scope: &str, platform: &str) -> bool {
        store::has_base(&self.cache_dir, scope, platform)
    }

    pub fn clear(&self, scope: &str, platform: Option<&str>) {
        store::clear(&self.cache_dir, scope, platform);
    }

    pub fn read_meta_json(&self, scope: &str, filename: &str) -> Result<Option<js_json::JsonValue>, TickCacheError> {
        store::read_meta_json(&self.cache_dir, scope, filename)
    }

    pub fn write_meta_json(
        &self,
        scope: &str,
        filename: &str,
        obj: &js_json::JsonValue,
    ) -> Result<PathBuf, TickCacheError> {
        store::write_meta_json(&self.cache_dir, scope, filename, obj)
    }

    fn saved_at(&self) -> String {
        codec::iso_from_clock(self.clock.now_ms())
    }

    fn secs_since(&self, t0: f64) -> String {
        let sec = (self.clock.now_ms() - t0) / 1000.0;
        jsnum::to_fixed(sec, Some(&JsValue::Number(1.0)))
            .unwrap_or_else(|_| codec::iso_from_clock(0.0).chars().take(0).collect())
    }

    /// Raw pre-I/O guard matching JS `getOrFetch` checks for untyped callers.
    #[allow(clippy::too_many_arguments)]
    pub fn validate_get_or_fetch_raw(
        is_object: bool,
        source_experiment_id: Option<&str>,
        platform: Option<&str>,
        has_fetch_rows: bool,
        has_probe_max_id: bool,
        has_anchor_exists: bool,
        frozen: bool,
        force_refresh: bool,
    ) -> Result<(), TickCacheError> {
        if !is_object {
            return Err(TickCacheError::new(
                "BacktestTickCache.getOrFetch: 参数必传",
            ));
        }
        let bad_str = |v: Option<&str>| v.map(|s| s.is_empty()).unwrap_or(true);
        if bad_str(source_experiment_id) || bad_str(platform) {
            return Err(TickCacheError::new(
                "BacktestTickCache.getOrFetch: sourceExperimentId/platform 必传",
            ));
        }
        if !has_fetch_rows || !has_probe_max_id || !has_anchor_exists {
            return Err(TickCacheError::new(
                "BacktestTickCache.getOrFetch: fetchRows/probeMaxId/anchorExists 必传",
            ));
        }
        if frozen && force_refresh {
            return Err(TickCacheError::new(
                "BacktestTickCache.getOrFetch: frozen 与 forceRefresh 互斥（只读冻结模式不能重建缓存）",
            ));
        }
        Ok(())
    }

    /// Validate the argument surface (JS `getOrFetch` pre-I/O guards).
    pub fn validate_args(args: &GetOrFetchArgs) -> Result<(), TickCacheError> {
        if args.source_experiment_id.is_empty() || args.platform.is_empty() {
            return Err(TickCacheError::new(
                "BacktestTickCache.getOrFetch: sourceExperimentId/platform 必传",
            ));
        }
        if args.frozen && args.force_refresh {
            return Err(TickCacheError::new(
                "BacktestTickCache.getOrFetch: frozen 与 forceRefresh 互斥（只读冻结模式不能重建缓存）",
            ));
        }
        Ok(())
    }

    pub fn get_or_fetch(
        &self,
        args: &GetOrFetchArgs,
        source: &mut dyn TickSource,
    ) -> Result<Arc<FetchOutcome>, TickCacheError> {
        Self::validate_args(args)?;
        let key = format!("{}::{}", args.source_experiment_id, args.platform);
        let (slot, is_owner) = {
            let mut map = self
                .pending
                .lock()
                .map_err(|_| TickCacheError::new("pending writes lock poisoned"))?;
            if let Some(existing) = map.get(&key) {
                (existing.clone(), false)
            } else {
                let slot = Arc::new(PendingSlot::new());
                map.insert(key.clone(), slot.clone());
                (slot, true)
            }
        };
        if !is_owner {
            let mut guard = slot
                .state
                .lock()
                .map_err(|_| TickCacheError::new("pending writes lock poisoned"))?;
            loop {
                if let Some(res) = guard.as_ref() {
                    return res.clone();
                }
                guard = slot
                    .cv
                    .wait(guard)
                    .map_err(|_| TickCacheError::new("pending writes lock poisoned"))?;
            }
        }
        let result = self.get_or_fetch_inner(args, source).map(Arc::new);
        {
            let mut guard = slot
                .state
                .lock()
                .map_err(|_| TickCacheError::new("pending writes lock poisoned"))?;
            *guard = Some(result.clone());
            slot.cv.notify_all();
            if let Ok(mut map) = self.pending.lock() {
                map.remove(&key);
            }
        }
        result
    }

    fn get_or_fetch_inner(
        &self,
        args: &GetOrFetchArgs,
        source: &mut dyn TickSource,
    ) -> Result<FetchOutcome, TickCacheError> {
        let scope = args.source_experiment_id;
        let platform = args.platform;
        let data_path = self.data_path(scope, platform);
        let meta_path = self.meta_path(scope, platform);
        let delta_path = self.delta_path(scope, platform);

        // ① consistency validation
        let meta = store::read_meta(&meta_path, args.columns_tag);
        let data_exists = data_path.exists();
        let size_ok = match (&meta, fs::metadata(&data_path)) {
            (Some(m), Ok(md)) => m.gzip_bytes == Some(md.len() as f64),
            _ => false,
        };
        let delta_ok = !meta.as_ref().map(|m| m.delta_rows > 0.0).unwrap_or(false)
            || delta_path.exists();
        if !data_exists || meta.is_none() || !size_ok || !delta_ok {
            if args.frozen {
                return Err(TickCacheError(format!(
                    "frozen tick cache 不可用（{}: data={}, meta={}, sizeOk={}, deltaOk={}）——只读冻结模式不重建缓存，请先用正常模式跑一次预热",
                    platform, data_exists, meta.is_some(), size_ok, delta_ok
                )));
            }
            if data_exists || meta.is_some() {
                self.log(
                    LogLevel::Info,
                    &format!(
                        "{}: 缓存失配（data={}, meta={}, sizeOk={}, deltaOk={}）→ 删除全量重拉",
                        platform, data_exists, meta.is_some(), size_ok, delta_ok
                    ),
                );
                store::drop_cache(&data_path, &meta_path, &delta_path);
            }
            return self.miss(args, source, &data_path, &meta_path, &delta_path);
        }
        let meta = match meta {
            Some(m) => m,
            None => return Err(TickCacheError::new("meta vanished after validation")),
        };
        if args.force_refresh {
            store::drop_cache(&data_path, &meta_path, &delta_path);
            return self.miss(args, source, &data_path, &meta_path, &delta_path);
        }

        if args.frozen {
            let t0 = self.clock.now_ms();
            let (base, delta) = match store::read_base_and_delta(&data_path, &delta_path, meta.delta_rows)
            {
                Ok(v) => v,
                Err(e) => {
                    return Err(TickCacheError(format!(
                        "frozen tick cache 读取失败（{}: {}）——缓存文件损坏；清掉该目录后用正常模式重拉",
                        platform, e
                    )))
                }
            };
            if base.len() as f64 != meta.base_rows {
                return Err(TickCacheError(format!(
                    "frozen tick cache base 行数不符（{}: 实际 {} ≠ meta.baseRows {}）",
                    platform,
                    base.len(),
                    js_json::json_number_display(meta.base_rows)
                )));
            }
            let mut rows = base;
            for r in delta {
                rows.push(r);
            }
            if rows.len() as f64 != meta.rows {
                return Err(TickCacheError(format!(
                    "frozen tick cache 总行数不符（{}: 实际 {} ≠ meta.rows {}）",
                    platform,
                    rows.len(),
                    js_json::json_number_display(meta.rows)
                )));
            }
            let delta_note = if meta.delta_rows > 0.0 {
                format!("，含 delta {} 行", js_json::json_number_display(meta.delta_rows))
            } else {
                String::new()
            };
            self.log(
                LogLevel::Info,
                &format!(
                    "{}: frozen → {} 行 / maxId={} / {}s（只读快照，零探针/零拉取{}）",
                    platform,
                    rows.len(),
                    js_json::json_number_display(meta.max_id),
                    self.secs_since(t0),
                    delta_note
                ),
            );
            return Ok(FetchOutcome {
                rows,
                source: CacheSource::Frozen,
            });
        }

        // ①.5 speculative read before the probe (FRESH/STALE need base+delta)
        let base_read = store::read_base_and_delta(&data_path, &delta_path, meta.delta_rows);

        // ② freshness probe
        let probe_max = match source.probe_max_id(meta.max_id) {
            Ok(v) => v,
            Err(e) => {
                self.log(
                    LogLevel::Warn,
                    &format!(
                        "{}: 锚定探针失败({}) → 绕过缓存直拉（缓存原状）",
                        platform, e
                    ),
                );
                let rows = source.fetch_rows(0.0)?;
                return Ok(FetchOutcome {
                    rows,
                    source: CacheSource::Bypass,
                });
            }
        };

        match probe_max {
            None => {
                if meta.max_id == 0.0 && meta.rows == 0.0 {
                    return Ok(FetchOutcome {
                        rows: Vec::new(),
                        source: CacheSource::Fresh,
                    });
                }
                let alive = match source.anchor_exists(meta.max_id) {
                    Ok(v) => v,
                    Err(e) => {
                        self.log(
                            LogLevel::Warn,
                            &format!(
                                "{}: 锚行核验失败({}) → 绕过缓存直拉（缓存原状）",
                                platform, e
                            ),
                        );
                        let rows = source.fetch_rows(0.0)?;
                        return Ok(FetchOutcome {
                            rows,
                            source: CacheSource::Bypass,
                        });
                    }
                };
                if !alive {
                    self.log(
                        LogLevel::Info,
                        &format!(
                            "{}: 锚行 id={} 不存在（表空/回缩/删行）→ 删除缓存全量重拉",
                            platform,
                            js_json::json_number_display(meta.max_id)
                        ),
                    );
                    store::drop_cache(&data_path, &meta_path, &delta_path);
                    return self.miss(args, source, &data_path, &meta_path, &delta_path);
                }
                // FRESH
                let t0 = self.clock.now_ms();
                match base_read {
                    Ok((base, delta)) => {
                        let mut rows = base;
                        for r in delta {
                            rows.push(r);
                        }
                        let delta_note = if meta.delta_rows > 0.0 {
                            format!(
                                "，含 delta {} 行",
                                js_json::json_number_display(meta.delta_rows)
                            )
                        } else {
                            String::new()
                        };
                        self.log(
                            LogLevel::Info,
                            &format!(
                                "{}: fresh → {} 行 / maxId={} / {}s（零 DB 拉取{}）",
                                platform,
                                rows.len(),
                                js_json::json_number_display(meta.max_id),
                                self.secs_since(t0),
                                delta_note
                            ),
                        );
                        Ok(FetchOutcome {
                            rows,
                            source: CacheSource::Fresh,
                        })
                    }
                    Err(e) => {
                        self.log(
                            LogLevel::Info,
                            &format!(
                                "{}: 缓存读损坏({}) → 删除缓存，本次全量重拉",
                                platform, e
                            ),
                        );
                        store::drop_cache(&data_path, &meta_path, &delta_path);
                        self.miss(args, source, &data_path, &meta_path, &delta_path)
                    }
                }
            }
            Some(probe_observed) => self.stale(
                args,
                source,
                &data_path,
                &meta_path,
                &delta_path,
                meta,
                probe_observed,
                base_read,
            ),
        }
    }

    fn miss(
        &self,
        args: &GetOrFetchArgs,
        source: &mut dyn TickSource,
        data_path: &Path,
        meta_path: &Path,
        delta_path: &Path,
    ) -> Result<FetchOutcome, TickCacheError> {
        let t0 = self.clock.now_ms();
        let mut rows = source.fetch_rows(0.0)?;
        let saved_at = self.saved_at();
        let out = store::write_sorted(
            data_path,
            meta_path,
            &mut rows,
            args.addresses,
            args.columns_tag,
            Some(delta_path),
            &saved_at,
        )?;
        self.log(
            LogLevel::Info,
            &format!(
                "{}: miss → 全量拉取 {} 行 / maxId={} / {}s → 缓存落盘",
                args.platform,
                out.rows,
                js_json::json_number_display(out.max_id),
                self.secs_since(t0)
            ),
        );
        Ok(FetchOutcome {
            rows,
            source: CacheSource::Miss,
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn stale(
        &self,
        args: &GetOrFetchArgs,
        source: &mut dyn TickSource,
        data_path: &Path,
        meta_path: &Path,
        delta_path: &Path,
        meta: codec::TickCacheMeta,
        probe_observed: f64,
        base_read: Result<(Vec<TickRow>, Vec<TickRow>), TickCacheError>,
    ) -> Result<FetchOutcome, TickCacheError> {
        let t0 = self.clock.now_ms();
        let platform = args.platform;
        let (base, delta) = match base_read {
            Ok(v) => v,
            Err(e) => {
                self.log(
                    LogLevel::Info,
                    &format!("{}: STALE 旧缓存读损坏({}) → 删除缓存全量重拉", platform, e),
                );
                store::drop_cache(data_path, meta_path, delta_path);
                return self.miss(args, source, data_path, meta_path, delta_path);
            }
        };
        let old_count = base.len() + delta.len();
        let inc_rows = source.fetch_rows(meta.max_id)?;
        let inc_len = inc_rows.len();
        let mut delta_batch = delta;
        for r in inc_rows {
            delta_batch.push(r);
        }
        codec::sort_rows_by_id_js(&mut delta_batch);

        if delta_batch.len() >= self.delta_compaction_rows {
            let delta_len = delta_batch.len();
            let mut rows = base;
            for r in delta_batch {
                rows.push(r);
            }
            let saved_at = self.saved_at();
            let out = store::write_sorted(
                data_path,
                meta_path,
                &mut rows,
                args.addresses,
                args.columns_tag,
                Some(delta_path),
                &saved_at,
            )?;
            self.log(
                LogLevel::Info,
                &format!(
                    "{}: stale→compact（delta {} 行 ≥ 阈值 {}）| cacheMax={} → probeObserved={} | 旧行 {} + 增量 {} = {} 行 / maxId={} / {}s",
                    platform,
                    delta_len,
                    self.delta_compaction_rows,
                    js_json::json_number_display(meta.max_id),
                    js_json::json_number_display(probe_observed),
                    old_count,
                    inc_len,
                    out.rows,
                    js_json::json_number_display(out.max_id),
                    self.secs_since(t0)
                ),
            );
            return Ok(FetchOutcome {
                rows,
                source: CacheSource::Stale,
            });
        }

        let mut max_id = meta.max_id;
        let mut parts: Vec<String> = Vec::with_capacity(delta_batch.len());
        for row in &delta_batch {
            let id = codec::validate_row_id(row)?;
            if id > max_id {
                max_id = id;
            }
            parts.push(row.raw.clone());
        }
        let delta_bytes = store::write_delta_atomic(delta_path, &parts)? as f64;
        let saved_at = self.saved_at();
        let token_count = args.addresses.map(|a| a.len());
        let meta_json = codec::meta_delta_json(
            max_id,
            (base.len() + delta_batch.len()) as f64,
            meta.gzip_bytes.unwrap_or(f64::NAN),
            &saved_at,
            token_count,
            args.columns_tag,
            meta.base_max_id,
            meta.base_rows,
            delta_batch.len() as f64,
            delta_bytes,
        );
        store::write_meta_atomic(meta_path, &meta_json)?;
        let total = base.len() + delta_batch.len();
        self.log(
            LogLevel::Info,
            &format!(
                "{}: stale → cacheMax={} → probeObserved={} | 旧行 {} + 增量 {} = {} 行 / maxId={} / {}s（增量走 delta 侧车 {} 行，base 未重压缩）",
                platform,
                js_json::json_number_display(meta.max_id),
                js_json::json_number_display(probe_observed),
                old_count,
                inc_len,
                total,
                js_json::json_number_display(max_id),
                self.secs_since(t0),
                delta_batch.len()
            ),
        );
        let mut rows = base;
        for r in delta_batch {
            rows.push(r);
        }
        Ok(FetchOutcome {
            rows,
            source: CacheSource::Stale,
        })
    }
}
