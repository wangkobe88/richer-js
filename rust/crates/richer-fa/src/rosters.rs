//! T4d roster file loaders / parsers and DB-loader contracts (spec §3.3).

use indexmap::{IndexMap, IndexSet};
use richer_core::jsnum::{self, json_parse_value, truthy, JsValue};

use crate::shared::SharedFaState;

pub const SNIPER_TOKEN_COUNT_THR: i64 = 50;
pub const SMART_BOT_DEFAULT_CATEGORY: &str = "smart_bot";
pub const COPY_ROSTER_FILE: &str = "copy-wallet-roster.json";
pub const FAMOUS_COPY_FILE: &str = "famous-copy-wallets.json";
pub const NOTORIOUS_FILE: &str = "notorious-wallets.json";
pub const SMART_MONEY_FILE: &str = "smartmoney-accum.json";
pub const MACHINE_FILE: &str = "machine-wallets.json";
pub const GMGN_PROFILED_FILE: &str = "gmgn-profiled-wallets.json";
pub const SYBIL_FILE: &str = "sybil-clusters.json";
pub const SYBIL_MANUAL_FILE: &str = "sybil-clusters-manual.json";
pub const CHEAT_CREW_FILE: &str = "cheat-crew-wallets.json";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RosterError {
    pub name: String,
    pub message: String,
}

impl RosterError {
    pub fn error(msg: impl Into<String>) -> Self {
        Self {
            name: "Error".to_string(),
            message: msg.into(),
        }
    }
    pub fn syntax(msg: impl Into<String>) -> Self {
        Self {
            name: "SyntaxError".to_string(),
            message: msg.into(),
        }
    }
}

impl std::fmt::Display for RosterError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.name, self.message)
    }
}

#[derive(Debug, Clone)]
pub enum RosterStub {
    Enoent,
    /// Raw file content (used both for `corrupt` payloads and `json` data).
    Text(String),
}

#[derive(Debug, Clone, Default)]
pub struct RosterLoader {
    pub dir: String,
    pub overrides: IndexMap<String, String>,
    pub stubs: IndexMap<String, RosterStub>,
}

impl RosterLoader {
    pub fn new(dir: impl Into<String>) -> Self {
        Self {
            dir: dir.into(),
            overrides: IndexMap::new(),
            stubs: IndexMap::new(),
        }
    }

    pub fn path(&self, file: &str) -> String {
        if let Some(p) = self.overrides.get(file) {
            return p.clone();
        }
        if self.dir.is_empty() {
            return file.to_string();
        }
        format!("{}/{}", self.dir.trim_end_matches('/'), file)
    }

    fn read_text(&self, file: &str) -> Result<String, RosterError> {
        let path = self.path(file);
        if let Some(stub) = self.stubs.get(file) {
            return match stub {
                RosterStub::Enoent => Err(enoent_error(&path)),
                RosterStub::Text(s) => Ok(s.clone()),
            };
        }
        match std::fs::read_to_string(&path) {
            Ok(s) => Ok(s),
            Err(e) => {
                if e.kind() == std::io::ErrorKind::NotFound {
                    Err(enoent_error(&path))
                } else {
                    Err(RosterError::error(format!(
                        "{}: {}",
                        e, path
                    )))
                }
            }
        }
    }

    fn read_json(&self, file: &str) -> Result<JsValue, RosterError> {
        let raw = self.read_text(file)?;
        parse_json_js(&raw)
    }
}

fn enoent_error(path: &str) -> RosterError {
    RosterError::error(format!(
        "ENOENT: no such file or directory, open '{}'",
        path
    ))
}

fn is_enoent(e: &RosterError) -> bool {
    e.message.starts_with("ENOENT:")
}

/// Parse JSON reproducing Node v23.4.0 `JSON.parse` error messages for the
/// fixed corruption payloads listed in spec §3.3.
pub fn parse_json_js(raw: &str) -> Result<JsValue, RosterError> {
    match json_parse_value(raw) {
        Ok(v) => Ok(v),
        Err(_) => Err(RosterError::syntax(js_json_parse_error_message(raw))),
    }
}

pub fn js_json_parse_error_message(raw: &str) -> String {
    match raw {
        "" | "{ \"wallets\": [" => "Unexpected end of JSON input".to_string(),
        "{bad}" => {
            "Expected property name or '}' in JSON at position 1 (line 1 column 2)".to_string()
        }
        "{\"wallets\": [}" => {
            "Unexpected token '}', \"{\"wallets\": [}\" is not valid JSON".to_string()
        }
        "{\"wallets\": [1,}" => {
            "Unexpected token '}', \"{\"wallets\": [1,}\" is not valid JSON".to_string()
        }
        "not json" => "Unexpected token 'o', \"not json\" is not valid JSON".to_string(),
        other => {
            let trimmed = other.trim();
            if trimmed.is_empty() {
                return "Unexpected end of JSON input".to_string();
            }
            let first = trimmed.chars().next().unwrap_or(' ');
            if !matches!(first, '{' | '[' | '"' | '-' | '0'..='9' | 't' | 'f' | 'n') {
                return format!(
                    "Unexpected token '{}', \"{}\" is not valid JSON",
                    first, trimmed
                );
            }
            "Unexpected end of JSON input".to_string()
        }
    }
}

fn obj_get<'a>(entries: &'a [(String, JsValue)], key: &str) -> Option<&'a JsValue> {
    // JS JSON.parse keeps last value for duplicate keys.
    entries.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v)
}

fn as_object(v: &JsValue) -> Option<&[(String, JsValue)]> {
    match v {
        JsValue::Object(entries) => Some(entries),
        _ => None,
    }
}

fn as_array(v: &JsValue) -> Option<&[JsValue]> {
    match v {
        JsValue::Array(items) => Some(items),
        _ => None,
    }
}

fn is_object_type(v: &JsValue) -> bool {
    matches!(v, JsValue::Object(_) | JsValue::Array(_))
}

/// JS `String(v)` for error interpolation.
fn js_string(v: &JsValue) -> String {
    jsnum::to_string_value(v)
}

/// JS `JSON.stringify(v)` (for cheatCrew element error message).
pub fn js_json_stringify(v: &JsValue) -> Option<String> {
    match v {
        JsValue::Undefined => None,
        JsValue::Null => Some("null".to_string()),
        JsValue::Bool(b) => Some(if *b { "true" } else { "false" }.to_string()),
        JsValue::Number(x) => Some(jsnum::json_stringify_number(*x)),
        JsValue::Str(s) => Some(json_quote(s)),
        JsValue::BigInt(s) => Some(s.clone()),
        JsValue::Array(items) => {
            let mut parts = Vec::with_capacity(items.len());
            for it in items {
                parts.push(js_json_stringify(it).unwrap_or_else(|| "null".to_string()));
            }
            Some(format!("[{}]", parts.join(",")))
        }
        JsValue::Object(entries) => {
            let mut parts = Vec::new();
            for (k, val) in entries {
                let vs = match js_json_stringify(val) {
                    Some(s) => s,
                    None => continue,
                };
                parts.push(format!("{}:{}", json_quote(k), vs));
            }
            Some(format!("{{{}}}", parts.join(",")))
        }
    }
}

fn json_quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn take_utf16(s: &str, n: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().take(n).collect();
    String::from_utf16_lossy(&units)
}

fn lower_string_values_from_wallets_array(
    parsed: &JsValue,
    extract: fn(&JsValue) -> Option<String>,
) -> Option<IndexSet<String>> {
    let entries = as_object(parsed)?;
    let wallets = obj_get(entries, "wallets")?;
    let arr = as_array(wallets)?;
    let mut set = IndexSet::new();
    for item in arr {
        if let Some(s) = extract(item) {
            set.insert(s.to_lowercase());
        }
    }
    Some(set)
}

fn extract_nonempty_string(v: &JsValue) -> Option<String> {
    match v {
        JsValue::Str(s) if !s.is_empty() => Some(s.clone()),
        _ => None,
    }
}

fn extract_address_field(v: &JsValue) -> Option<String> {
    if !truthy(v) {
        return None;
    }
    let entries = as_object(v)?;
    match obj_get(entries, "address") {
        Some(JsValue::Str(s)) if !s.is_empty() => Some(s.clone()),
        _ => None,
    }
}

// ─────────────────────────── 9 file loaders ───────────────────────────

pub fn load_copy_wallet_roster(shared: &mut SharedFaState) -> Result<IndexSet<String>, RosterError> {
    if let Some(existing) = &shared.copy_wallets {
        return Ok(existing.clone());
    }
    let path = shared.roster_loader.path(COPY_ROSTER_FILE);
    let parsed = shared.roster_loader.read_json(COPY_ROSTER_FILE)?;
    let set = lower_string_values_from_wallets_array(&parsed, extract_address_field).ok_or_else(
        || {
            RosterError::error(format!(
                "[FourMemeFA] loadCopyWalletRoster: 名单 schema 不符（{}）",
                path
            ))
        },
    )?;
    shared.copy_wallets = Some(set.clone());
    Ok(set)
}

pub fn load_famous_copy_wallets(
    shared: &mut SharedFaState,
) -> Result<IndexSet<String>, RosterError> {
    if let Some(existing) = &shared.famous_copy_wallets {
        return Ok(existing.clone());
    }
    let path = shared.roster_loader.path(FAMOUS_COPY_FILE);
    let parsed = match shared.roster_loader.read_json(FAMOUS_COPY_FILE) {
        Ok(v) => v,
        Err(e) => {
            if is_enoent(&e) {
                let empty = IndexSet::new();
                shared.famous_copy_wallets = Some(empty.clone());
                return Ok(empty);
            }
            return Err(e);
        }
    };
    let set = lower_string_values_from_wallets_array(&parsed, extract_nonempty_string).ok_or_else(
        || {
            RosterError::error(format!(
                "[FourMemeFA] loadFamousCopyWallets: 名单 schema 不符（{}）",
                path
            ))
        },
    )?;
    shared.famous_copy_wallets = Some(set.clone());
    Ok(set)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedBehaviorSection {
    pub map: IndexMap<String, String>,
    pub warns: Vec<String>,
}

/// JS `_parseFamousBehaviorSection(raw, {rosterPath, famousWallets, log, warn})`
/// including warn collection for out-of-roster keys.
pub fn parse_famous_behavior_section_full(
    raw: Option<&JsValue>,
    roster_path: &str,
    famous_wallets: Option<&IndexSet<String>>,
) -> Result<ParsedBehaviorSection, RosterError> {
    let raw = match raw {
        None => {
            return Ok(ParsedBehaviorSection {
                map: IndexMap::new(),
                warns: Vec::new(),
            })
        }
        Some(JsValue::Null) | Some(JsValue::Undefined) => {
            return Ok(ParsedBehaviorSection {
                map: IndexMap::new(),
                warns: Vec::new(),
            })
        }
        Some(v) => v,
    };
    if !is_object_type(raw) || matches!(raw, JsValue::Array(_)) {
        return Err(RosterError::error(format!(
            "[FourMemeFA] loadFamousBehaviorGroups: behavior 段 schema 不符（须为 {{钱包: 分组id}}，{}）",
            roster_path
        )));
    }
    let entries = match as_object(raw) {
        Some(e) => e,
        None => {
            return Err(RosterError::error(format!(
                "[FourMemeFA] loadFamousBehaviorGroups: behavior 段 schema 不符（须为 {{钱包: 分组id}}，{}）",
                roster_path
            )))
        }
    };
    let known = ["scalper", "swing", "holder", "partial", "unknown"];
    let mut m = IndexMap::new();
    let mut warns = Vec::new();
    for (addr, gv) in entries {
        let g = match gv {
            JsValue::Str(s) if known.contains(&s.as_str()) => s.as_str(),
            other => {
                let gs = match other {
                    JsValue::Str(s) => s.clone(),
                    _ => js_string(other),
                };
                return Err(RosterError::error(format!(
                    "[FourMemeFA] loadFamousBehaviorGroups: 钱包 {} 的分组 \"{}\" 不在定义里（{}；已定义：scalper/swing/holder/partial/unknown）",
                    addr, gs, roster_path
                )));
            }
        };
        if g == "unknown" {
            continue;
        }
        let a = addr.to_lowercase();
        if let Some(fw) = famous_wallets {
            if !fw.is_empty() && !fw.contains(&a) {
                warns.push(format!(
                    "famous 行为分组：behavior 段里的 {} 不在名单 wallets 里（忽略）",
                    a
                ));
                continue;
            }
        }
        m.insert(a, g.to_string());
    }
    Ok(ParsedBehaviorSection { map: m, warns })
}

/// JS `_parseFamousBehaviorSection(raw, {rosterPath, famousWallets, ...})`.
pub fn parse_famous_behavior_section(
    raw: Option<&JsValue>,
    roster_path: &str,
    famous_wallets: Option<&IndexSet<String>>,
) -> Result<IndexMap<String, String>, RosterError> {
    parse_famous_behavior_section_full(raw, roster_path, famous_wallets).map(|p| p.map)
}

pub fn load_famous_behavior_groups_with_warnings(
    shared: &mut SharedFaState,
) -> Result<ParsedBehaviorSection, RosterError> {
    if let Some(existing) = &shared.famous_behavior_groups {
        return Ok(ParsedBehaviorSection {
            map: existing.clone(),
            warns: Vec::new(),
        });
    }
    let path = shared.roster_loader.path(FAMOUS_COPY_FILE);
    let parsed = match shared.roster_loader.read_json(FAMOUS_COPY_FILE) {
        Ok(v) => v,
        Err(e) => {
            if is_enoent(&e) {
                let empty = IndexMap::new();
                shared.famous_behavior_groups = Some(empty.clone());
                return Ok(ParsedBehaviorSection {
                    map: empty,
                    warns: Vec::new(),
                });
            }
            return Err(e);
        }
    };
    let raw: Option<&JsValue> = if truthy(&parsed) {
        match &parsed {
            JsValue::Object(entries) => obj_get(entries, "behavior"),
            _ => None,
        }
    } else {
        None
    };
    let famous = shared.famous_copy_wallets.as_ref();
    let parsed = parse_famous_behavior_section_full(raw, &path, famous)?;
    shared.famous_behavior_groups = Some(parsed.map.clone());
    Ok(parsed)
}

pub fn load_famous_behavior_groups(
    shared: &mut SharedFaState,
) -> Result<IndexMap<String, String>, RosterError> {
    load_famous_behavior_groups_with_warnings(shared).map(|p| p.map)
}

pub fn load_notorious_wallets(
    shared: &mut SharedFaState,
) -> Result<IndexSet<String>, RosterError> {
    if let Some(existing) = &shared.notorious_wallets {
        return Ok(existing.clone());
    }
    let path = shared.roster_loader.path(NOTORIOUS_FILE);
    let parsed = match shared.roster_loader.read_json(NOTORIOUS_FILE) {
        Ok(v) => v,
        Err(e) => {
            if is_enoent(&e) {
                let empty = IndexSet::new();
                shared.notorious_wallets = Some(empty.clone());
                return Ok(empty);
            }
            return Err(e);
        }
    };
    let set = lower_string_values_from_wallets_array(&parsed, extract_nonempty_string).ok_or_else(
        || {
            RosterError::error(format!(
                "[FourMemeFA] loadNotoriousWallets: 名单 schema 不符（{}）",
                path
            ))
        },
    )?;
    shared.notorious_wallets = Some(set.clone());
    Ok(set)
}

pub fn load_smart_money_wallets(
    shared: &mut SharedFaState,
) -> Result<IndexSet<String>, RosterError> {
    if let Some(existing) = &shared.smart_money_wallets {
        return Ok(existing.clone());
    }
    let path = shared.roster_loader.path(SMART_MONEY_FILE);
    let parsed = match shared.roster_loader.read_json(SMART_MONEY_FILE) {
        Ok(v) => v,
        Err(e) => {
            if is_enoent(&e) {
                let empty = IndexSet::new();
                shared.smart_money_wallets = Some(empty.clone());
                return Ok(empty);
            }
            return Err(e);
        }
    };
    let src: Option<&JsValue> = if truthy(&parsed) && is_object_type(&parsed) {
        match &parsed {
            JsValue::Object(entries) => match obj_get(entries, "sources") {
                Some(v) if truthy(v) && is_object_type(v) => Some(v),
                _ => None,
            },
            _ => None,
        }
    } else {
        None
    };
    let src = match src {
        Some(v) => v,
        None => {
            return Err(RosterError::error(format!(
                "[FourMemeFA] loadSmartMoneyWallets: 名单 schema 不符（{} 无 sources 段）",
                path
            )))
        }
    };
    let sm: Option<&JsValue> = match src {
        JsValue::Object(entries) => match obj_get(entries, "smartmoney") {
            Some(v) if truthy(v) && is_object_type(v) => Some(v),
            _ => None,
        },
        _ => None,
    };
    let mut set = IndexSet::new();
    match sm {
        Some(JsValue::Object(entries)) => {
            for (k, _) in entries {
                if !k.is_empty() {
                    set.insert(k.to_lowercase());
                }
            }
        }
        Some(JsValue::Array(items)) => {
            for i in 0..items.len() {
                set.insert(i.to_string());
            }
        }
        _ => {}
    }
    shared.smart_money_wallets = Some(set.clone());
    Ok(set)
}

pub fn load_machine_wallets(shared: &mut SharedFaState) -> Result<IndexSet<String>, RosterError> {
    if let Some(existing) = &shared.machine_wallets {
        return Ok(existing.clone());
    }
    let path = shared.roster_loader.path(MACHINE_FILE);
    let parsed = match shared.roster_loader.read_json(MACHINE_FILE) {
        Ok(v) => v,
        Err(e) => {
            if is_enoent(&e) {
                let empty = IndexSet::new();
                shared.machine_wallets = Some(empty.clone());
                return Ok(empty);
            }
            return Err(e);
        }
    };
    let set = lower_string_values_from_wallets_array(&parsed, extract_nonempty_string).ok_or_else(
        || {
            RosterError::error(format!(
                "[FourMemeFA] loadMachineWallets: 名单 schema 不符（{} 无 wallets 数组）",
                path
            ))
        },
    )?;
    shared.machine_wallets = Some(set.clone());
    Ok(set)
}

pub fn load_gmgn_profiled_wallets(
    shared: &mut SharedFaState,
) -> Result<IndexSet<String>, RosterError> {
    if let Some(existing) = &shared.gmgn_profiled_wallets {
        return Ok(existing.clone());
    }
    let path = shared.roster_loader.path(GMGN_PROFILED_FILE);
    let parsed = match shared.roster_loader.read_json(GMGN_PROFILED_FILE) {
        Ok(v) => v,
        Err(e) => {
            if is_enoent(&e) {
                let empty = IndexSet::new();
                shared.gmgn_profiled_wallets = Some(empty.clone());
                return Ok(empty);
            }
            return Err(e);
        }
    };
    let set = lower_string_values_from_wallets_array(&parsed, extract_address_field).ok_or_else(
        || {
            RosterError::error(format!(
                "[FourMemeFA] loadGmgnProfiledWallets: 名单 schema 不符（{} 无 wallets 数组）",
                path
            ))
        },
    )?;
    shared.gmgn_profiled_wallets = Some(set.clone());
    Ok(set)
}

pub fn load_sybil_clusters(shared: &mut SharedFaState) -> Result<IndexSet<String>, RosterError> {
    if let Some(existing) = &shared.sybil_cluster_wallets {
        return Ok(existing.clone());
    }
    let path = shared.roster_loader.path(SYBIL_FILE);
    let parsed = match shared.roster_loader.read_json(SYBIL_FILE) {
        Ok(v) => v,
        Err(e) => {
            if is_enoent(&e) {
                let empty = IndexSet::new();
                shared.sybil_cluster_wallets = Some(empty.clone());
                return Ok(empty);
            }
            return Err(e);
        }
    };
    let mut set = lower_string_values_from_wallets_array(&parsed, extract_nonempty_string)
        .ok_or_else(|| {
            RosterError::error(format!(
                "[FourMemeFA] loadSybilClusters: 名单 schema 不符（{}）",
                path
            ))
        })?;
    // Main roster is assigned to the module slot before reading manual (spec §3.3).
    shared.sybil_cluster_wallets = Some(set.clone());
    let manual_path = shared.roster_loader.path(SYBIL_MANUAL_FILE);
    match shared.roster_loader.read_json(SYBIL_MANUAL_FILE) {
        Ok(manual) => {
            let manual_set = lower_string_values_from_wallets_array(
                &manual,
                extract_nonempty_string,
            )
            .ok_or_else(|| {
                RosterError::error(format!(
                    "[FourMemeFA] loadSybilClusters: manual 名单 schema 不符（{}）",
                    manual_path
                ))
            })?;
            for w in manual_set {
                set.insert(w);
            }
            shared.sybil_cluster_wallets = Some(set.clone());
        }
        Err(e) => {
            if !is_enoent(&e) {
                return Err(e);
            }
        }
    }
    Ok(set)
}

fn cheat_crew_addr_of(w: &JsValue) -> Result<String, RosterError> {
    match w {
        JsValue::Str(s) => Ok(s.clone()),
        JsValue::Object(entries) => match obj_get(entries, "address") {
            Some(JsValue::Str(s)) => Ok(s.clone()),
            _ => Err(cheat_crew_shape_error(w)),
        },
        JsValue::Array(_) => {
            // Arrays are objects; with no address property they are invalid.
            Err(cheat_crew_shape_error(w))
        }
        _ => Err(cheat_crew_shape_error(w)),
    }
}

fn cheat_crew_shape_error(w: &JsValue) -> RosterError {
    let shown = js_json_stringify(w).unwrap_or_default();
    let truncated = take_utf16(&shown, 80);
    RosterError::error(format!(
        "[FourMemeFA] loadCheatCrewWallets: 名单元素形状非法（{}，须 string 或 {{address, role}}）",
        truncated
    ))
}

pub fn load_cheat_crew_wallets(
    shared: &mut SharedFaState,
) -> Result<IndexSet<String>, RosterError> {
    if let Some(existing) = &shared.cheat_crew_wallets {
        return Ok(existing.clone());
    }
    let path = shared.roster_loader.path(CHEAT_CREW_FILE);
    let parsed = match shared.roster_loader.read_json(CHEAT_CREW_FILE) {
        Ok(v) => v,
        Err(e) => {
            if is_enoent(&e) {
                let empty = IndexSet::new();
                shared.cheat_crew_wallets = Some(empty.clone());
                return Ok(empty);
            }
            return Err(e);
        }
    };
    let entries = match as_object(&parsed) {
        Some(e) => e,
        None => {
            return Err(RosterError::error(format!(
                "[FourMemeFA] loadCheatCrewWallets: 名单 schema 不符（{}）",
                path
            )))
        }
    };
    let wallets_val = match obj_get(entries, "wallets") {
        Some(v) => v,
        None => {
            return Err(RosterError::error(format!(
                "[FourMemeFA] loadCheatCrewWallets: 名单 schema 不符（{}）",
                path
            )))
        }
    };
    let arr = match as_array(wallets_val) {
        Some(a) => a,
        None => {
            return Err(RosterError::error(format!(
                "[FourMemeFA] loadCheatCrewWallets: 名单 schema 不符（{}）",
                path
            )))
        }
    };
    let mut set = IndexSet::new();
    for w in arr {
        let addr = cheat_crew_addr_of(w)?;
        set.insert(addr.to_lowercase());
    }
    shared.cheat_crew_wallets = Some(set.clone());
    Ok(set)
}

// ─────────────────────────── DB loader contract ───────────────────────────

/// Row shape returned by `wallets` DB pagination (engine/config layer).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WalletRosterRow {
    pub id: i64,
    pub address: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WalletRosterQuery {
    pub chain: &'static str,
    pub category: Option<String>,
    pub min_token_count: Option<i64>,
    pub after_id: i64,
    pub limit: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RosterDbError {
    pub message: String,
}

/// Injected DB query interface; engine/config layer provides the Supabase
/// implementation (this crate is zero-DB / zero-network).
pub trait WalletRosterDb {
    fn fetch_wallets_page(
        &self,
        query: &WalletRosterQuery,
    ) -> Result<Vec<WalletRosterRow>, RosterDbError>;
}

pub fn load_smart_bot_missing_client_error() -> RosterError {
    RosterError::error("[FourMemeFA] loadSmartBotWallets: 缺少 supabase client")
}

pub fn load_sniper_missing_client_error() -> RosterError {
    RosterError::error("[FourMemeFA] loadSniperWallets: 缺少 supabase client")
}

/// Pure pagination helper mirroring the JS loader's id-cursor loop. Query/retry
/// timing lives at the engine layer; rows are kept in page order (raw addresses,
/// no lowercase / empty filtering).
pub fn paginate_wallet_rows(
    db: &dyn WalletRosterDb,
    category: Option<String>,
    min_token_count: Option<i64>,
) -> Result<Vec<WalletRosterRow>, RosterDbError> {
    let page_size = 1000usize;
    let mut last_id = 0i64;
    let mut rows: Vec<WalletRosterRow> = Vec::new();
    loop {
        let query = WalletRosterQuery {
            chain: "bsc",
            category: category.clone(),
            min_token_count,
            after_id: last_id,
            limit: page_size,
        };
        let data = db.fetch_wallets_page(&query)?;
        if data.is_empty() {
            break;
        }
        let len = data.len();
        let last = data.last().map(|r| r.id).unwrap_or(last_id);
        rows.extend(data);
        last_id = last;
        if len < page_size {
            break;
        }
    }
    Ok(rows)
}

pub fn wallet_rows_to_set(rows: &[WalletRosterRow]) -> IndexSet<String> {
    rows.iter().map(|r| r.address.clone()).collect()
}
