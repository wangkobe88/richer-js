//! Production `StrategyLibraryRepo` for `strategy deploy` / `derive-pack` /
//! `migrate-debounce` (mirrors `src/web/services/StrategyLibraryService.js`).
//!
//! Wire shapes:
//! - `list()`: `strategy_library` select
//!   `id, name, description, definition, version, created_at, updated_at`
//!   order created_at asc; then `experiments` select `id, config` (no
//!   order/limit) for `usageCount`; rows gain `buyLegCount` / `sellLegCount`.
//! - `getById(id)`: same 7 columns eq id `.single()` (Accept object).
//! - `get_by_key`: `id, name, version, definition` limit 1 eq id (UUID) or name.
//! - `create`: POST `strategy_library?select=id,name,version` body object
//!   `{name, description, definition}` (`Prefer: return=representation`,
//!   `.single()`), 23505 → `条目名已存在: <name>`.
//! - `update`: getById → validatePack → PATCH
//!   `strategy_library?id=eq.<id>&version=eq.<expected>&select=id,name,version`
//!   body `{name, description, definition, version: expected+1, updated_at}`
//!   (`Prefer: return=representation`, `.single()`).
//!
//! Validation mirrors `StrategyLibraryService.create/update` (`validatePack`
//! errors joined with `"; "`) as a defense-in-depth layer in addition to the
//! CLI pre-validation.

use std::collections::BTreeMap;
use std::rc::Rc;

use richer_analysis::jsutil::prop;
use richer_analysis::jstime::to_iso_string;
use richer_core::Clock;
use richer_core::SystemClock;
use richer_engine::r#abstract::live::adapters::prod::{PgFilter, SelectSpec};
use richer_strategy::numeric::js_trim;
use richer_strategy::strategy::constants::FactorKeySets;
use richer_strategy::strategy::validate::validate_pack;
use richer_strategy::JsVal;

use super::{
    build_js_mutation_request, build_js_select_request, fetch_js_rows, jsval_to_json_value,
    mutation_accept_for, validate_fetch_rows, JsFetchMode, JsMutationRequest, ProdStore,
    SINGLE_ACCEPT,
};
use richer_analysis::strategy_library::StrategyLibraryRepo;

const PACK_LIST_COLUMNS: &str = "id, name, description, definition, version, created_at, updated_at";

pub struct ProdStrategyLibraryRepo {
    store: ProdStore,
    clock: Rc<dyn Clock>,
}

impl ProdStrategyLibraryRepo {
    pub fn new(store: ProdStore) -> Self {
        Self::with_clock(store, Rc::new(SystemClock))
    }

    pub fn with_clock(store: ProdStore, clock: Rc<dyn Clock>) -> Self {
        Self { store, clock }
    }

    fn validate_or_err(definition: &JsVal) -> Result<(), String> {
        let check = validate_pack(definition, &FactorKeySets::baseline());
        if !check.valid {
            return Err(check.errors.join("; "));
        }
        Ok(())
    }
}

fn is_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36
        && b.iter().enumerate().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => *c == b'-',
            _ => c.is_ascii_hexdigit(),
        })
}

fn js_string_or_empty(v: &JsVal) -> String {
    if v.js_truthy() {
        v.js_to_string()
    } else {
        String::new()
    }
}

fn js_filter_value(v: &JsVal) -> String {
    match v {
        JsVal::Undefined => "undefined".to_string(),
        other => other.js_to_string(),
    }
}

fn append_or_set(entries: &mut Vec<(String, JsVal)>, key: &str, value: JsVal) {
    if let Some(pos) = entries.iter().position(|(k, _)| k == key) {
        entries[pos].1 = value;
    } else {
        entries.push((key.to_string(), value));
    }
}

impl StrategyLibraryRepo for ProdStrategyLibraryRepo {
    fn list(&mut self) -> Result<Vec<JsVal>, String> {
        let store = self.store.client()?;
        let spec = SelectSpec::new()
            .columns(PACK_LIST_COLUMNS)
            .order("created_at", true);
        let req = build_js_select_request(store, "strategy_library", &spec, false, false, JsFetchMode::Many);
        let (rows, _) = fetch_js_rows(store, &req, false)
            .map_err(|e| format!("策略库列表查询失败: {}", e.message))?;
        let usage_spec = SelectSpec::new().columns("id, config");
        let usage_req =
            build_js_select_request(store, "experiments", &usage_spec, false, false, JsFetchMode::Many);
        let (usage_rows, _) = fetch_js_rows(store, &usage_req, false)
            .map_err(|e| format!("被引用统计查询失败: {}", e.message))?;
        let mut counts: BTreeMap<String, f64> = BTreeMap::new();
        for row in &usage_rows {
            let cfg = prop(row, "config");
            let sid = prop(&cfg, "strategyId");
            if let JsVal::String(s) = &sid {
                if !s.is_empty() {
                    *counts.entry(s.clone()).or_insert(0.0) += 1.0;
                }
            }
        }
        let mut out: Vec<JsVal> = Vec::with_capacity(rows.len());
        for row in rows {
            let def = prop(&row, "definition");
            let buy_n = match prop(&def, "buyLegs") {
                JsVal::Array(a) => a.len(),
                _ => 0,
            };
            let sell_n = match prop(&def, "sellLegs") {
                JsVal::Array(a) => a.len(),
                _ => 0,
            };
            let id = prop(&row, "id").js_to_string();
            let usage = counts.get(&id).copied().unwrap_or(0.0);
            let mut entries: Vec<(String, JsVal)> = match &row {
                JsVal::Object(a) => (**a).clone(),
                _ => Vec::new(),
            };
            append_or_set(&mut entries, "buyLegCount", JsVal::Number(buy_n as f64));
            append_or_set(&mut entries, "sellLegCount", JsVal::Number(sell_n as f64));
            append_or_set(&mut entries, "usageCount", JsVal::Number(usage));
            out.push(JsVal::object_from(entries));
        }
        Ok(out)
    }

    fn get_by_id(&mut self, id: &str) -> Result<Option<JsVal>, String> {
        let store = self.store.client()?;
        let spec = SelectSpec::new()
            .columns(PACK_LIST_COLUMNS)
            .eq("id", id);
        let req =
            build_js_select_request(store, "strategy_library", &spec, false, false, JsFetchMode::Single);
        let rows = match fetch_js_rows(store, &req, false) {
            Ok((rows, _)) => rows,
            Err(e) if e.is_pgrst116() => return Ok(None),
            Err(e) => return Err(format!("策略库条目查询失败: {}", e.message)),
        };
        match validate_fetch_rows(rows, JsFetchMode::Single) {
            Ok(mut rows) => Ok(rows.pop()),
            Err(e) if e.is_pgrst116() => Ok(None),
            Err(e) => Err(format!("策略库条目查询失败: {}", e.message)),
        }
    }

    fn get_by_key(&mut self, key: &str) -> Result<Option<JsVal>, String> {
        let store = self.store.client()?;
        let mut spec = SelectSpec::new()
            .columns("id,name,version,definition")
            .limit(1);
        spec = if is_uuid(key) {
            spec.eq("id", key)
        } else {
            spec.eq("name", key)
        };
        let req =
            build_js_select_request(store, "strategy_library", &spec, false, false, JsFetchMode::Many);
        let (rows, _) = fetch_js_rows(store, &req, false).map_err(|e| e.message)?;
        Ok(rows.into_iter().next())
    }

    fn create(&mut self, payload: &JsVal) -> Result<JsVal, String> {
        let raw_name = prop(payload, "name").js_to_string();
        let name = js_trim(&raw_name).to_string();
        let description = js_string_or_empty(&prop(payload, "description"));
        let definition = prop(payload, "definition");
        Self::validate_or_err(&definition)?;
        let body_val = JsVal::object_pairs([
            ("name", JsVal::String(name.clone())),
            ("description", JsVal::String(description)),
            ("definition", definition),
        ]);
        let body = jsval_to_json_value(&body_val, "strategy_library insert row")?;
        let store = self.store.client()?;
        let req = build_js_mutation_request(
            store,
            &JsMutationRequest {
                method: "POST",
                table: "strategy_library",
                filters: &[],
                body: Some(&body),
                on_conflict: None,
                columns_param: None,
                select: Some("id,name,version"),
                prefer: vec!["return=representation".to_string()],
                accept: Some(SINGLE_ACCEPT),
            },
        );
        let rows = match fetch_js_rows(store, &req, false) {
            Ok((rows, _)) => rows,
            Err(e) if e.is_23505() => return Err(format!("条目名已存在: {}", raw_name)),
            Err(e) => return Err(format!("策略库条目创建失败: {}", e.message)),
        };
        match validate_fetch_rows(rows, JsFetchMode::Single) {
            Ok(mut rows) => rows
                .pop()
                .ok_or_else(|| "策略库条目创建失败: JSON object requested, multiple (or no) rows returned".to_string()),
            Err(e) if e.is_23505() => Err(format!("条目名已存在: {}", raw_name)),
            Err(e) => Err(format!("策略库条目创建失败: {}", e.message)),
        }
    }

    fn update(&mut self, id: &str, payload: &JsVal) -> Result<JsVal, String> {
        // JS `StrategyLibraryService.update` starts with `await this.getById(id)`.
        if self.get_by_id(id)?.is_none() {
            return Err(
                "策略库条目查询失败: JSON object requested, multiple (or no) rows returned"
                    .to_string(),
            );
        }
        let raw_name = prop(payload, "name").js_to_string();
        let name = js_trim(&raw_name).to_string();
        let description = js_string_or_empty(&prop(payload, "description"));
        let definition = prop(payload, "definition");
        Self::validate_or_err(&definition)?;
        let expected_v = prop(payload, "expectedVersion");
        let expected_num = expected_v.js_to_number();
        let next_version = expected_num + 1.0;
        let now_iso = to_iso_string(self.clock.now_ms())?;
        let body_val = JsVal::object_pairs([
            ("name", JsVal::String(name)),
            ("description", JsVal::String(description)),
            ("definition", definition),
            ("version", JsVal::Number(next_version)),
            ("updated_at", JsVal::String(now_iso)),
        ]);
        let body = jsval_to_json_value(&body_val, "strategy_library update patch")?;
        let filters = [
            PgFilter::eq("id", id),
            PgFilter::eq("version", js_filter_value(&expected_v)),
        ];
        let store = self.store.client()?;
        let req = build_js_mutation_request(
            store,
            &JsMutationRequest {
                method: "PATCH",
                table: "strategy_library",
                filters: &filters,
                body: Some(&body),
                on_conflict: None,
                columns_param: None,
                select: Some("id,name,version"),
                prefer: vec!["return=representation".to_string()],
                accept: mutation_accept_for(JsFetchMode::Single),
            },
        );
        let rows = match fetch_js_rows(store, &req, false) {
            Ok((rows, _)) => rows,
            Err(e) if e.is_23505() => return Err(format!("条目名已存在: {}", raw_name)),
            Err(e) => return Err(format!("策略库条目更新失败: {}", e.message)),
        };
        match validate_fetch_rows(rows, JsFetchMode::Single) {
            Ok(mut rows) => rows
                .pop()
                .ok_or_else(|| "策略库条目更新失败: JSON object requested, multiple (or no) rows returned".to_string()),
            Err(e) if e.is_23505() => Err(format!("条目名已存在: {}", raw_name)),
            Err(e) => Err(format!("策略库条目更新失败: {}", e.message)),
        }
    }
}
