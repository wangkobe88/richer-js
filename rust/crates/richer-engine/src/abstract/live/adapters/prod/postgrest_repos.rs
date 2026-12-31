//! Repository trait implementations backed by `PostgrestStore`.
//!
//! Covers the engine persistence seams (`traits::{ExperimentRepo,
//! StrategyPackRepo, SignalRepo, TradeRepo, TokenRepo, ExecutorRepo,
//! ManualTradeRepo, WssEventRepo, SnapshotRepo, MarketRegimeRepo,
//! ObservationRepo, FreshWalletProfilesLoader, TpaPreloadRepo}`) and the live
//! execution/support stores (`adapters::{ExecutorStore, ManualTradeStore,
//! EventStore, TokenDiscoveryStore}`). All calls use PostgREST service-key
//! semantics through `PostgrestStore`.

use std::collections::BTreeMap;

use serde_json::{json, Map, Value};

use crate::r#abstract::live::adapters::prod::postgrest::{
    PgFilter, PostgrestStore, SelectSpec,
};
use crate::r#abstract::live::adapters::{
    EventStore, ExecutorStore, ManualTradeStore, StoreError, TokenDiscoveryStore,
};
use crate::traits::{
    DbRow, ExecutorRepo, ExperimentRepo, FreshWalletProfilesLoader, MarketRegimeRepo,
    ObservationRepo, RepoError, RepoResult, SignalRepo, SnapshotRepo, StrategyPackRepo,
    TokenRepo, TpaPreloadRepo, TradeRepo, WssEventRepo,
};

const SAFE_EXECUTOR_COLUMNS: &str = "id,name,address,blockchain,reserve_native,created_at,updated_at";

fn db_err(e: StoreError) -> RepoError {
    RepoError::Db(e.message)
}

fn value_id_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        other => crate::entities::js_to_string(other),
    }
}

fn row_id_string(row: &Value) -> Option<String> {
    match row.get("id") {
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    }
}

fn value_to_f64_js_or_zero(v: Option<&Value>) -> f64 {
    let n = match v {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) => richer_core::jsnum::string_to_number(s),
        Some(Value::Bool(b)) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        Some(Value::Null) | None => 0.0,
        Some(other) => richer_core::jsnum::string_to_number(&other.to_string()),
    };
    if n.is_nan() {
        0.0
    } else {
        n
    }
}

// ───────────────────────────── Engine repositories ─────────────────────────────

impl ExperimentRepo for PostgrestStore {
    fn load(&self, experiment_id: &str) -> RepoResult<DbRow> {
        let spec = SelectSpec::new().eq("id", experiment_id).limit(1);
        match self.select_single("experiments", &spec).map_err(db_err)? {
            Some(row) => Ok(row),
            None => Err(RepoError::NotFound),
        }
    }

    fn update_config(
        &self,
        experiment_id: &str,
        config: &Value,
        updated_at: &str,
    ) -> RepoResult<()> {
        let patch = json!({ "config": config, "updated_at": updated_at });
        self.update_rows(
            "experiments",
            &[PgFilter::eq("id", experiment_id)],
            &patch,
            false,
        )
        .map(|_| ())
        .map_err(db_err)
    }

    fn update_status(&self, experiment_id: &str, patch: &Value) -> RepoResult<()> {
        self.update_rows(
            "experiments",
            &[PgFilter::eq("id", experiment_id)],
            patch,
            false,
        )
        .map(|_| ())
        .map_err(db_err)
    }

    fn update_stats(&self, experiment_id: &str, stats: &Value) -> RepoResult<()> {
        let patch = json!({ "stats": stats });
        self.update_rows(
            "experiments",
            &[PgFilter::eq("id", experiment_id)],
            &patch,
            false,
        )
        .map(|_| ())
        .map_err(db_err)
    }
}

impl StrategyPackRepo for PostgrestStore {
    fn find_by_id(&self, id: &str) -> RepoResult<Option<DbRow>> {
        let spec = SelectSpec::new().eq("id", id).limit(1);
        self.select_single("strategy_library", &spec).map_err(db_err)
    }
}

impl SignalRepo for PostgrestStore {
    fn insert_signal(&self, row: &Value) -> RepoResult<Value> {
        let rows = self
            .insert_row("strategy_signals", row, true, false, None)
            .map_err(db_err)?;
        Ok(rows.into_iter().next().unwrap_or(Value::Null))
    }

    fn select_metadata(&self, signal_id: &str) -> RepoResult<Value> {
        let spec = SelectSpec::new()
            .columns("metadata")
            .eq("id", signal_id)
            .limit(1);
        match self.select_single("strategy_signals", &spec).map_err(db_err)? {
            Some(row) => Ok(row.get("metadata").cloned().unwrap_or(Value::Null)),
            None => Err(RepoError::NotFound),
        }
    }

    fn update_metadata(&self, signal_id: &str, metadata: &Value) -> RepoResult<()> {
        let patch = json!({ "metadata": metadata });
        self.update_rows(
            "strategy_signals",
            &[PgFilter::eq("id", signal_id)],
            &patch,
            false,
        )
        .map(|_| ())
        .map_err(db_err)
    }

    fn update_status(&self, signal_id: &str, patch: &Value) -> RepoResult<()> {
        self.update_rows(
            "strategy_signals",
            &[PgFilter::eq("id", signal_id)],
            patch,
            false,
        )
        .map(|_| ())
        .map_err(db_err)
    }

    fn select_full(&self, signal_id: &str) -> RepoResult<Option<DbRow>> {
        let spec = SelectSpec::new().eq("id", signal_id).limit(1);
        self.select_single("strategy_signals", &spec).map_err(db_err)
    }
}

impl crate::traits::TokenLifecycleRepo for PostgrestStore {
    fn ensure_lifecycle_run(
        &self,
        experiment_id: &str,
        classifier_version: &str,
        definitions: &Value,
        source: &str,
    ) -> RepoResult<i64> {
        let spec = SelectSpec::new()
            .columns("id")
            .eq("experiment_id", experiment_id)
            .eq("classifier_version", classifier_version)
            .eq("source", source)
            .limit(1);
        let parse_id = |row: &Value| -> RepoResult<i64> {
            match row.get("id") {
                Some(Value::Number(n)) => n
                    .as_i64()
                    .ok_or_else(|| RepoError::Db("token_lifecycle_runs.id 非整数".into())),
                Some(Value::String(s)) => s
                    .parse::<i64>()
                    .map_err(|_| RepoError::Db("token_lifecycle_runs.id 非整数".into())),
                _ => Err(RepoError::Db("token_lifecycle_runs.id 缺失".into())),
            }
        };
        if let Some(row) = self
            .select_single("token_lifecycle_runs", &spec)
            .map_err(db_err)?
        {
            return parse_id(&row);
        }
        let row = serde_json::json!({
            "experiment_id": experiment_id,
            "classifier_version": classifier_version,
            "definitions": definitions,
            "source": source,
            "status": "active",
        });
        match self.insert_row("token_lifecycle_runs", &row, true, false, None) {
            Ok(rows) => {
                if let Some(r) = rows.first() {
                    return parse_id(r);
                }
                Err(RepoError::Db("token_lifecycle_runs 插入无返回".into()))
            }
            Err(e) => {
                // 23505 = unique_violation：并发建 run 时回读既有行。
                if e.code.as_deref() == Some("23505") {
                    if let Some(row) = self
                        .select_single("token_lifecycle_runs", &spec)
                        .map_err(db_err)?
                    {
                        return parse_id(&row);
                    }
                }
                Err(db_err(e))
            }
        }
    }

    fn upsert_lifecycle_segments(&self, _run_id: i64, rows: &[Value]) -> RepoResult<()> {
        if rows.is_empty() {
            return Ok(());
        }
        let payload = Value::Array(rows.to_vec());
        self.upsert_row(
            "token_lifecycle_segments",
            &payload,
            Some("run_id,token_address,start_block"),
            false,
            false,
        )
        .map(|_| ())
        .map_err(db_err)
    }
}

impl TradeRepo for PostgrestStore {
    fn get_trades(&self, experiment_id: &str, limit: usize) -> RepoResult<Vec<DbRow>> {
        let max_limit = limit.min(10_000);
        let mut all: Vec<DbRow> = Vec::new();
        let mut offset = 0usize;
        while all.len() < max_limit {
            let page_size = (max_limit - all.len()).min(1000);
            let spec = SelectSpec::new()
                .eq("experiment_id", experiment_id)
                .order("created_at", false)
                .offset(offset)
                .limit(page_size);
            let page = self.select_rows("trades", &spec).map_err(db_err)?;
            let got = page.len();
            all.extend(page);
            offset += got;
            if got < page_size || got == 0 {
                break;
            }
        }
        Ok(all)
    }

    fn insert_trade(&self, row: &Value) -> RepoResult<String> {
        let rows = self
            .insert_row("trades", row, true, false, None)
            .map_err(db_err)?;
        match rows.first().and_then(row_id_string) {
            Some(id) => Ok(id),
            None => Err(RepoError::Db("trades 插入未返回 id".to_string())),
        }
    }
}

impl TokenRepo for PostgrestStore {
    fn save_token(&self, _experiment_id: &str, insert_data: &Value) -> RepoResult<bool> {
        // JS `ExperimentDataService.saveToken`: 23505 (unique violation) is
        // tolerated as success; any other DB/transport error is caught and
        // reported as false (never throws).
        match self.insert_row("experiment_tokens", insert_data, false, false, None) {
            Ok(_) => Ok(true),
            Err(e) if e.is_23505() => Ok(true),
            Err(_) => Ok(false),
        }
    }

    fn update_token_status(
        &self,
        experiment_id: &str,
        token_address: &str,
        status: &str,
    ) -> RepoResult<()> {
        let patch = json!({ "status": status });
        self.update_rows(
            "experiment_tokens",
            &[
                PgFilter::eq("experiment_id", experiment_id),
                PgFilter::eq("token_address", token_address),
            ],
            &patch,
            false,
        )
        .map(|_| ())
        .map_err(db_err)
    }

    fn get_tokens_meta_for_restore(
        &self,
        experiment_id: &str,
        token_addresses: &[String],
    ) -> RepoResult<Vec<DbRow>> {
        let mut all: Vec<DbRow> = Vec::new();
        for chunk in token_addresses.chunks(200) {
            if chunk.is_empty() {
                continue;
            }
            let spec = SelectSpec::new()
                .columns(
                    "token_address,token_symbol,created_at,raw_api_data,creator_address,platform",
                )
                .eq("experiment_id", experiment_id)
                .filter(PgFilter::in_("token_address", chunk.to_vec()));
            let mut rows = self.select_rows("experiment_tokens", &spec).map_err(db_err)?;
            all.append(&mut rows);
        }
        Ok(all)
    }

    fn load_token_tax(&self, token_address: &str) -> RepoResult<Option<DbRow>> {
        let spec = SelectSpec::new()
            .columns("token_address,buy_tax_bps,sell_tax_bps,is_tax_token,protocol_fee_bps,read_status")
            .eq("token_address", token_address.to_lowercase())
            .limit(1);
        self.select_single("token_tax_profiles", &spec).map_err(db_err)
    }

    fn load_token_tax_batch(&self, token_addresses: &[String]) -> RepoResult<Vec<DbRow>> {
        let mut all: Vec<DbRow> = Vec::new();
        for chunk in token_addresses.chunks(100) {
            if chunk.is_empty() {
                continue;
            }
            let lowered: Vec<String> = chunk.iter().map(|a| a.to_lowercase()).collect();
            let spec = SelectSpec::new()
                .columns("token_address,buy_tax_bps,sell_tax_bps,is_tax_token,protocol_fee_bps,read_status")
                .filter(PgFilter::in_("token_address", lowered));
            let mut rows = self.select_rows("token_tax_profiles", &spec).map_err(db_err)?;
            all.append(&mut rows);
        }
        Ok(all)
    }
}

impl ExecutorRepo for PostgrestStore {
    fn load(&self, executor_id: &str) -> RepoResult<DbRow> {
        let spec = SelectSpec::new()
            .columns("name,address,auth_token,blockchain,reserve_native")
            .eq("id", executor_id)
            .limit(1);
        match self.select_single("executors", &spec).map_err(db_err)? {
            Some(row) => Ok(row),
            None => Err(RepoError::NotFound),
        }
    }
}

impl crate::traits::ManualTradeRepo for PostgrestStore {
    fn list_open_requests(&self, experiment_id: &str) -> RepoResult<Vec<DbRow>> {
        let spec = SelectSpec::new()
            .columns("id,token_address,direction,amount_bnb,sell_pct,cards,status,requested_at")
            .eq("experiment_id", experiment_id)
            .filter(PgFilter::in_(
                "status",
                vec!["pending".to_string(), "executing".to_string()],
            ))
            .order("requested_at", true)
            .limit(10);
        self.select_rows("manual_trade_requests", &spec)
            .map_err(db_err)
    }

    fn claim_request(&self, request_id: &str) -> RepoResult<bool> {
        let patch = json!({ "status": "executing" });
        let rows = self
            .update_rows(
                "manual_trade_requests",
                &[
                    PgFilter::eq("id", request_id),
                    PgFilter::eq("status", "pending"),
                ],
                &patch,
                true,
            )
            .map_err(db_err)?;
        Ok(!rows.is_empty())
    }

    fn update_request(&self, request_id: &str, patch: &Value) -> RepoResult<()> {
        self.update_rows(
            "manual_trade_requests",
            &[PgFilter::eq("id", request_id)],
            patch,
            false,
        )
        .map(|_| ())
        .map_err(db_err)
    }

    fn token_locks(&self, experiment_id: &str, column: &str) -> RepoResult<Vec<String>> {
        if column != "manual_sell_locked" && column != "manual_buy_locked" {
            return Err(RepoError::Db(format!("非法锁列名: {column}")));
        }
        let spec = SelectSpec::new()
            .columns("token_address")
            .eq("experiment_id", experiment_id)
            .eq(column, "true");
        let rows = self
            .select_rows("experiment_tokens", &spec)
            .map_err(db_err)?;
        Ok(rows
            .into_iter()
            .filter_map(|r| r.get("token_address").and_then(|v| v.as_str()).map(str::to_string))
            .collect())
    }
}

impl WssEventRepo for PostgrestStore {
    fn find_events(
        &self,
        token_address: &str,
        kinds: &[&str],
        limit: usize,
    ) -> RepoResult<Vec<DbRow>> {
        let spec = SelectSpec::new()
            .columns("kind,payload")
            .eq("token_address", token_address)
            .filter(PgFilter::in_(
                "kind",
                kinds.iter().map(|s| s.to_string()).collect(),
            ))
            .limit(limit);
        self.select_rows("wss_events", &spec).map_err(db_err)
    }
}

impl SnapshotRepo for PostgrestStore {
    fn insert_portfolio_snapshot(&self, row: &Value) -> RepoResult<()> {
        self.insert_row("portfolio_snapshots", row, false, false, None)
            .map(|_| ())
            .map_err(db_err)
    }
}

impl MarketRegimeRepo for PostgrestStore {
    fn upsert_market_regime(&self, row: &Value) -> RepoResult<()> {
        self.upsert_row("market_regime_snapshots", row, None, false, false)
            .map(|_| ())
            .map_err(db_err)
    }
}

impl ObservationRepo for PostgrestStore {
    fn list_observe_signals(
        &self,
        experiment_id: &str,
        offset: usize,
        limit: usize,
    ) -> RepoResult<Vec<DbRow>> {
        let spec = SelectSpec::new()
            .columns("token_address,created_at")
            .eq("experiment_id", experiment_id)
            .eq("signal_type", "OBSERVE")
            .order("created_at", true)
            .offset(offset)
            .limit(limit);
        self.select_rows("strategy_signals", &spec).map_err(db_err)
    }
}

impl FreshWalletProfilesLoader for PostgrestStore {
    fn load_fresh_wallet_winrates(&self) -> Result<BTreeMap<String, f64>, String> {
        let mut map: BTreeMap<String, f64> = BTreeMap::new();
        let mut last: Option<String> = None;
        loop {
            let mut spec = SelectSpec::new()
                .columns("address,winrate")
                .order("address", true)
                .limit(1000);
            if let Some(l) = &last {
                spec = spec.filter(PgFilter::gt("address", l.clone()));
            }
            let rows = self
                .select_rows("gmgn_wallet_profiles", &spec)
                .map_err(|e| format!("gmgn_wallet_profiles 加载失败: {}", e.message))?;
            let got = rows.len();
            for r in &rows {
                if let Some(addr) = r.get("address").and_then(|v| v.as_str()) {
                    let wr = value_to_f64_js_or_zero(r.get("winrate"));
                    map.insert(addr.to_lowercase(), wr);
                }
            }
            if got < 1000 {
                break;
            }
            let next = rows
                .last()
                .and_then(|r| r.get("address").and_then(|v| v.as_str()))
                .map(str::to_string);
            match next {
                Some(n) => last = Some(n),
                None => break,
            }
        }
        Ok(map)
    }
}

impl TpaPreloadRepo for PostgrestStore {
    fn load_recent_wallet_ticks(&self, since_ms: f64) -> Result<Vec<Value>, String> {
        const COLS: &str =
            "id,trader_address,sender_address,token_address,bnb_amount,price_usd,trade_type,block_time,block_number";
        const MAX_PAGES: usize = 4000;
        let head = self
            .select_rows(
                "wss_price_ticks",
                &SelectSpec::new()
                    .columns("id")
                    .order("id", false)
                    .limit(1),
            )
            .map_err(|e| e.message)?;
        if head.is_empty() {
            return Ok(Vec::new());
        }
        let mut last_id = head
            .first()
            .and_then(|r| r.get("id"))
            .map(value_id_string)
            .unwrap_or_else(|| "0".to_string());
        let mut out: Vec<Value> = Vec::new();
        for _ in 0..MAX_PAGES {
            let spec = SelectSpec::new()
                .columns(COLS)
                .filter(PgFilter::Lt("id".to_string(), last_id.clone()))
                .order("id", false)
                .limit(1000);
            let rows = self
                .select_rows("wss_price_ticks", &spec)
                .map_err(|e| e.message)?;
            if rows.is_empty() {
                break;
            }
            let next_last = rows
                .last()
                .and_then(|r| r.get("id"))
                .map(value_id_string)
                .unwrap_or_else(|| last_id.clone());
            let mut page_oldest = f64::INFINITY;
            for r in rows {
                let bt = r
                    .get("block_time")
                    .and_then(crate::entities::parse_date_ms)
                    .unwrap_or(f64::NAN);
                if bt.is_finite() && bt < page_oldest {
                    page_oldest = bt;
                }
                if bt.is_finite() && bt >= since_ms {
                    out.push(r);
                }
            }
            last_id = next_last;
            if page_oldest.is_finite() && page_oldest < since_ms {
                break;
            }
        }
        out.sort_by(|a, b| {
            let ta = a
                .get("block_time")
                .and_then(|v| crate::entities::parse_date_ms(v))
                .unwrap_or(0.0);
            let tb = b
                .get("block_time")
                .and_then(|v| crate::entities::parse_date_ms(v))
                .unwrap_or(0.0);
            ta.partial_cmp(&tb).unwrap_or(std::cmp::Ordering::Equal)
        });
        Ok(out)
    }

    fn load_token_profiles(&self) -> Result<BTreeMap<String, Value>, String> {
        let mut map: BTreeMap<String, Value> = BTreeMap::new();
        let mut offset = 0usize;
        loop {
            let rows = self
                .select_rows(
                    "token_profiles",
                    &SelectSpec::new().limit(1000).offset(offset),
                )
                .map_err(|e| e.message)?;
            let got = rows.len();
            for r in &rows {
                if let Some(addr) = r.get("token_address").and_then(|v| v.as_str()) {
                    map.insert(addr.to_lowercase(), r.clone());
                }
            }
            offset += got;
            if got < 1000 || got == 0 {
                break;
            }
        }
        Ok(map)
    }
}

// ───────────────────────────── live execution / support stores ─────────────────────────────

fn filter_safe_executor_row(row: Value) -> Value {
    let mut out = Map::new();
    if let Some(obj) = row.as_object() {
        for key in SAFE_EXECUTOR_COLUMNS.split(',') {
            let k = key.trim();
            if let Some(v) = obj.get(k) {
                out.insert(k.to_string(), v.clone());
            }
        }
    }
    Value::Object(out)
}

impl ExecutorStore for PostgrestStore {
    fn list_executors(&self) -> Result<Vec<Value>, StoreError> {
        let rows = self.select_rows(
            "executors",
            &SelectSpec::new()
                .columns(SAFE_EXECUTOR_COLUMNS)
                .order("created_at", false),
        )?;
        Ok(rows.into_iter().map(filter_safe_executor_row).collect())
    }

    fn get_executor(&self, id: &str) -> Result<Option<Value>, StoreError> {
        let spec = SelectSpec::new()
            .columns(SAFE_EXECUTOR_COLUMNS)
            .eq("id", id)
            .limit(1);
        let rows = self.select_rows("executors", &spec)?;
        match rows.into_iter().next() {
            Some(r) => Ok(Some(filter_safe_executor_row(r))),
            None => Err(StoreError::with_code(
                "PGRST116",
                "JSON object requested, multiple (or no) rows returned",
            )),
        }
    }

    fn insert_executor(&self, row: &Value) -> Result<Value, StoreError> {
        let rows = self.insert_row("executors", row, true, false, None)?;
        match rows.into_iter().next() {
            Some(r) => Ok(filter_safe_executor_row(r)),
            None => Err(StoreError::new("executors 插入未返回行")),
        }
    }

    fn update_executor(&self, id: &str, patch: &Value) -> Result<Value, StoreError> {
        let rows = self.update_rows(
            "executors",
            &[PgFilter::eq("id", id)],
            patch,
            true,
        )?;
        match rows.into_iter().next() {
            Some(r) => Ok(filter_safe_executor_row(r)),
            None => Err(StoreError::with_code(
                "PGRST116",
                "JSON object requested, multiple (or no) rows returned",
            )),
        }
    }

    fn delete_executor(&self, id: &str) -> Result<(), StoreError> {
        self.delete_rows("executors", &[PgFilter::eq("id", id)])
    }

    fn list_live_experiments(&self) -> Result<Vec<Value>, StoreError> {
        self.select_rows(
            "experiments",
            &SelectSpec::new()
                .columns("id,experiment_name,config")
                .eq("trading_mode", "live"),
        )
    }

    fn list_live_experiments_for_wallets(&self, limit: usize) -> Result<Vec<Value>, StoreError> {
        self.select_rows(
            "experiments",
            &SelectSpec::new()
                .columns("id,experiment_name,config")
                .eq("trading_mode", "live")
                .order("created_at", false)
                .limit(limit),
        )
    }
}

impl ManualTradeStore for PostgrestStore {
    fn list_open_manual_requests(
        &self,
        experiment_id: &str,
        statuses: &[&str],
        limit: usize,
    ) -> Result<Vec<Value>, StoreError> {
        let spec = SelectSpec::new()
            .eq("experiment_id", experiment_id)
            .filter(PgFilter::in_(
                "status",
                statuses.iter().map(|s| s.to_string()).collect(),
            ))
            .order("requested_at", true)
            .limit(limit);
        self.select_rows("manual_trade_requests", &spec)
    }

    fn claim_manual_request(&self, request_id: &str) -> Result<bool, StoreError> {
        let patch = json!({ "status": "executing" });
        let rows = self.update_rows(
            "manual_trade_requests",
            &[
                PgFilter::eq("id", request_id),
                PgFilter::eq("status", "pending"),
            ],
            &patch,
            true,
        )?;
        Ok(!rows.is_empty())
    }

    fn finalize_manual_request(&self, request_id: &str, patch: &Value) -> Result<(), StoreError> {
        self.update_rows(
            "manual_trade_requests",
            &[PgFilter::eq("id", request_id)],
            patch,
            false,
        )
        .map(|_| ())
    }

    fn expire_or_fail_crashed(
        &self,
        request_id: &str,
        from_status: &str,
        patch: &Value,
    ) -> Result<bool, StoreError> {
        let rows = self.update_rows(
            "manual_trade_requests",
            &[
                PgFilter::eq("id", request_id),
                PgFilter::eq("status", from_status),
            ],
            patch,
            true,
        )?;
        Ok(!rows.is_empty())
    }

    fn insert_manual_request(&self, row: &Value) -> Result<Value, StoreError> {
        let rows = self.insert_row("manual_trade_requests", row, true, false, None)?;
        rows.into_iter()
            .next()
            .ok_or_else(|| StoreError::new("manual_trade_requests 插入未返回行"))
    }

    fn list_recent_manual_requests(
        &self,
        experiment_id: &str,
        limit: usize,
    ) -> Result<Vec<Value>, StoreError> {
        let spec = SelectSpec::new()
            .eq("experiment_id", experiment_id)
            .order("requested_at", false)
            .limit(limit);
        self.select_rows("manual_trade_requests", &spec)
    }

    fn get_experiment(&self, id: &str) -> Result<Option<Value>, StoreError> {
        let spec = SelectSpec::new().eq("id", id).limit(1);
        self.select_single("experiments", &spec)
    }

    fn count_experiment_tokens(
        &self,
        experiment_id: &str,
        token_address: &str,
    ) -> Result<i64, StoreError> {
        let filters = [
            PgFilter::eq("experiment_id", experiment_id),
            PgFilter::eq("token_address", token_address),
        ];
        self.count_head("experiment_tokens", &filters)
    }

    fn list_manual_locks(
        &self,
        experiment_id: &str,
        column: &str,
    ) -> Result<Vec<String>, StoreError> {
        if column != "manual_sell_locked" && column != "manual_buy_locked" {
            return Err(StoreError::new(format!("非法锁列名: {column}")));
        }
        let spec = SelectSpec::new()
            .columns("token_address")
            .eq("experiment_id", experiment_id)
            .eq(column, "true");
        let rows = self.select_rows("experiment_tokens", &spec)?;
        Ok(rows
            .into_iter()
            .filter_map(|r| r.get("token_address").and_then(|v| v.as_str()).map(str::to_string))
            .collect())
    }

    fn update_manual_lock(
        &self,
        experiment_id: &str,
        token_address: &str,
        column: &str,
        locked: bool,
    ) -> Result<Option<Value>, StoreError> {
        if column != "manual_sell_locked" && column != "manual_buy_locked" {
            return Err(StoreError::new(format!("非法锁列名: {column}")));
        }
        let mut patch = Map::new();
        patch.insert(column.to_string(), Value::Bool(locked));
        let rows = self.update_rows(
            "experiment_tokens",
            &[
                PgFilter::eq("experiment_id", experiment_id),
                PgFilter::eq("token_address", token_address),
            ],
            &Value::Object(patch),
            true,
        )?;
        Ok(rows.into_iter().next())
    }
}

impl EventStore for PostgrestStore {
    fn insert_experiment_event(&self, row: &Value) -> Result<(), StoreError> {
        self.insert_row("experiment_events", row, false, false, None)
            .map(|_| ())
    }

    fn count_buy_signals(
        &self,
        token_address: &str,
        experiment_id: &str,
        created_at: &str,
    ) -> Result<Option<i64>, StoreError> {
        let filters = [
            PgFilter::eq("token_address", token_address),
            PgFilter::eq("experiment_id", experiment_id),
            PgFilter::eq("action", "buy"),
            PgFilter::lte("created_at", created_at),
        ];
        self.count_head("strategy_signals", &filters).map(Some)
    }
}

impl TokenDiscoveryStore for PostgrestStore {
    fn get_token_discovery(
        &self,
        token_address: &str,
        experiment_id: &str,
    ) -> Result<Option<Value>, StoreError> {
        let spec = SelectSpec::new()
            .columns("discovered_at,raw_api_data")
            .eq("token_address", token_address)
            .eq("experiment_id", experiment_id)
            .limit(1);
        self.select_single("experiment_tokens", &spec)
    }
}
