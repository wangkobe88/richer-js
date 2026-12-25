//! Web environment / configuration loading (spec §2.1, §2.2, OQ-20).
//!
//! Mirrors `process.env` semantics used by `src/web-server.js`:
//! - `WEB_PORT || 3000`
//! - `ALLOWED_ORIGINS?.split(',') || ['http://localhost:3000']` (no trim)
//! - optional `API_TOKEN` (empty/falsy = no auth middleware)
//! - service-key red line: DB key = `SUPABASE_SERVICE_KEY || SUPABASE_ANON_KEY`
//! - `/api/supabase-config` exposes only `SUPABASE_URL` + `SUPABASE_ANON_KEY`

use std::collections::BTreeMap;
use std::fmt;
use std::path::{Path, PathBuf};

use serde_json::{Map as JsonMap, Value};

pub const DEFAULT_WEB_PORT: u16 = 3000;
pub const DEFAULT_ALLOWED_ORIGIN: &str = "http://localhost:3000";
pub const DB_TIMEOUT_MS: u64 = 72_000;
pub const DEFAULT_WEB_BASE_URL: &str = "http://localhost:3010";

/// Keys whose values must never be printed by `Debug`/logs.
const SENSITIVE_SUBSTRINGS: &[&str] = &["KEY", "TOKEN", "SECRET", "PASSWORD"];

fn is_sensitive_key(key: &str) -> bool {
    let upper = key.to_ascii_uppercase();
    SENSITIVE_SUBSTRINGS.iter().any(|needle| upper.contains(needle))
}

/// Parsed environment map (process env + optional dotenv file).
#[derive(Clone, Default)]
pub struct WebEnv {
    map: BTreeMap<String, String>,
}

impl fmt::Debug for WebEnv {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut redacted = BTreeMap::new();
        for (k, v) in &self.map {
            if is_sensitive_key(k) {
                redacted.insert(k.clone(), "<redacted>".to_string());
            } else {
                redacted.insert(k.clone(), v.clone());
            }
        }
        f.debug_struct("WebEnv").field("map", &redacted).finish()
    }
}

/// Source of the DB access key (service-key red line).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeySource {
    ServiceKey,
    /// Fallback to anon key exactly like JS `SUPABASE_SERVICE_KEY || SUPABASE_ANON_KEY`.
    AnonFallback,
}

#[derive(Clone, PartialEq, Eq)]
pub struct DbConfig {
    pub url: String,
    pub key: String,
    pub key_source: KeySource,
}

impl fmt::Debug for DbConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DbConfig")
            .field("url", &self.url)
            .field("key", &"<redacted>")
            .field("key_source", &self.key_source)
            .finish()
    }
}

/// JS truthiness for environment string values: only the empty string is falsy.
pub fn js_truthy(opt: Option<&str>) -> bool {
    match opt {
        Some(v) => !v.is_empty(),
        None => false,
    }
}

/// Parse dotenv text following `dotenv@16.6.1` semantics.
///
/// Delegates to the single shared implementation in `richer_core::dotenv`
/// (BOM/CRLF, `export ` prefix, `=` / `: ` separators, single/double/backtick
/// quotes, multiline quoted values, unclosed quotes, inline/trailing `#`
/// comments, JS whitespace trim, `\n`/`\r` expansion only inside double
/// quotes, later duplicate keys win). Returns `(key, value)` pairs in
/// first-insertion order; this `Vec` order is NOT JS `Object.keys` order for
/// integer-index-like keys (see `richer_core::dotenv::parse`), and callers
/// here fill a map via `set_if_absent`, so order is not observable.
pub fn parse_dotenv(src: &str) -> Vec<(String, String)> {
    richer_core::dotenv::parse(src)
}

/// Result of reading an env file: missing file is a no-op (dotenv behavior).
/// Bytes are decoded lossily as UTF-8 (`richer_core::dotenv::read_utf8_lossy`)
/// so invalid byte sequences become U+FFFD like Node `fs.readFileSync(path,
/// 'utf8')` (QA N-d).
pub fn load_env_file_into(path: &Path, env: &mut WebEnv) -> Result<(), String> {
    match richer_core::dotenv::read_utf8_lossy(path) {
        Ok(content) => {
            for (k, v) in parse_dotenv(&content) {
                env.set_if_absent(k, v);
            }
            Ok(())
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(format!("读取 env 文件失败 {}: {}", path.display(), err)),
    }
}

impl WebEnv {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn from_map(map: BTreeMap<String, String>) -> Self {
        Self { map }
    }

    pub fn from_pairs<I, K, V>(pairs: I) -> Self
    where
        I: IntoIterator<Item = (K, Option<V>)>,
        K: Into<String>,
        V: Into<String>,
    {
        let mut map = BTreeMap::new();
        for (k, v) in pairs {
            if let Some(val) = v {
                map.insert(k.into(), val.into());
            }
        }
        Self { map }
    }

    /// Read the current process environment (deterministic map copy).
    pub fn from_process_env() -> Self {
        let mut map = BTreeMap::new();
        for (k, v) in std::env::vars() {
            map.insert(k, v);
        }
        Self { map }
    }

    /// Build from process env, then fill missing keys from `<config/.env>`.
    pub fn from_process_env_and_file(path: &Path) -> Result<Self, String> {
        let mut env = Self::from_process_env();
        load_env_file_into(path, &mut env)?;
        Ok(env)
    }

    pub fn insert(&mut self, key: impl Into<String>, value: impl Into<String>) {
        self.map.insert(key.into(), value.into());
    }

    pub fn remove(&mut self, key: &str) {
        self.map.remove(key);
    }

    /// Set only when the key is absent (dotenv does not override existing env).
    pub fn set_if_absent(&mut self, key: impl Into<String>, value: impl Into<String>) {
        let key = key.into();
        if !self.map.contains_key(&key) {
            self.map.insert(key, value.into());
        }
    }

    pub fn contains_key(&self, key: &str) -> bool {
        self.map.contains_key(key)
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        self.map.get(key).map(|s| s.as_str())
    }

    pub fn as_map(&self) -> &BTreeMap<String, String> {
        &self.map
    }

    /// `process.env.WEB_PORT || 3000` (a set but empty value falls back to 3000).
    pub fn web_port(&self) -> Result<u16, String> {
        match self.get("WEB_PORT") {
            None => Ok(DEFAULT_WEB_PORT),
            Some(v) if v.is_empty() => Ok(DEFAULT_WEB_PORT),
            Some(v) => v
                .parse::<u16>()
                .map_err(|_| format!("WEB_PORT 非法（须为 0-65535 整数）: {v}")),
        }
    }

    /// `ALLOWED_ORIGINS?.split(',') || ['http://localhost:3000']` (raw split, no trim).
    pub fn allowed_origins(&self) -> Vec<String> {
        match self.map.get("ALLOWED_ORIGINS") {
            None => vec![DEFAULT_ALLOWED_ORIGIN.to_string()],
            Some(v) => v.split(',').map(|s| s.to_string()).collect(),
        }
    }

    /// Optional auth token; falsy (missing/empty) means the auth middleware is not mounted.
    pub fn api_token(&self) -> Option<&str> {
        match self.get("API_TOKEN") {
            Some(v) if !v.is_empty() => Some(v),
            _ => None,
        }
    }

    pub fn encryption_key(&self) -> Option<&str> {
        self.get("ENCRYPTION_KEY").filter(|v| !v.is_empty())
    }

    pub fn ave_api_key(&self) -> Option<&str> {
        self.get("AVE_API_KEY").filter(|v| !v.is_empty())
    }

    pub fn web_base_url(&self) -> &str {
        match self.get("WEB_BASE_URL") {
            Some(v) if !v.is_empty() => v,
            _ => DEFAULT_WEB_BASE_URL,
        }
    }

    pub fn log_level(&self) -> Option<&str> {
        self.get("LOG_LEVEL").filter(|v| !v.is_empty())
    }

    /// Service-key red line: `SUPABASE_URL` required; key = SERVICE || ANON.
    /// Error texts match `src/services/dbManager.js` verbatim.
    pub fn db_config(&self) -> Result<DbConfig, String> {
        let url = match self.get("SUPABASE_URL") {
            Some(v) if !v.is_empty() => v.to_string(),
            _ => return Err("SUPABASE_URL 环境变量未设置".to_string()),
        };
        let service = self.get("SUPABASE_SERVICE_KEY").filter(|v| !v.is_empty());
        let anon = self.get("SUPABASE_ANON_KEY").filter(|v| !v.is_empty());
        match (service, anon) {
            (Some(k), _) => Ok(DbConfig {
                url,
                key: k.to_string(),
                key_source: KeySource::ServiceKey,
            }),
            (None, Some(k)) => Ok(DbConfig {
                url,
                key: k.to_string(),
                key_source: KeySource::AnonFallback,
            }),
            (None, None) => Err("SUPABASE_ANON_KEY 或 SUPABASE_SERVICE_KEY 环境变量未设置".to_string()),
        }
    }

    /// `/api/supabase-config` payload. Keys are omitted when env vars are undefined
    /// (JSON.stringify of `{supabaseUrl: undefined, supabaseAnonKey: undefined}`).
    /// Never exposes the service key.
    pub fn supabase_config_json(&self) -> Value {
        let mut obj = JsonMap::new();
        if let Some(url) = self.get("SUPABASE_URL") {
            obj.insert("supabaseUrl".to_string(), Value::String(url.to_string()));
        }
        if let Some(anon) = self.get("SUPABASE_ANON_KEY") {
            obj.insert(
                "supabaseAnonKey".to_string(),
                Value::String(anon.to_string()),
            );
        }
        Value::Object(obj)
    }

    /// Load `config/default.json` (startup dependency of JS web-server).
    pub fn load_default_config(&self, repo_root: &Path) -> Result<Value, String> {
        let path = repo_root.join("config/default.json");
        let content = std::fs::read_to_string(&path)
            .map_err(|err| format!("读取 config/default.json 失败 {}: {}", path.display(), err))?;
        serde_json::from_str(&content)
            .map_err(|err| format!("解析 config/default.json 失败: {}", err))
    }
}

/// CLI arguments for the `richer-web` binary (`--env-file`/dotenv contract).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CliArgs {
    pub env_file: Option<PathBuf>,
    pub repo_root: Option<PathBuf>,
    pub host: String,
    pub help: bool,
}

impl Default for CliArgs {
    fn default() -> Self {
        Self {
            env_file: None,
            repo_root: None,
            host: "127.0.0.1".to_string(),
            help: false,
        }
    }
}

pub fn default_repo_root() -> PathBuf {
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    manifest_dir
        .join("..")
        .join("..")
        .join("..")
        .to_path_buf()
}

pub fn parse_cli_args<I, S>(args: I) -> Result<CliArgs, String>
where
    I: IntoIterator<Item = S>,
    S: Into<String>,
{
    let mut parsed = CliArgs::default();
    let mut iter = args.into_iter().map(Into::into);
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--help" | "-h" => parsed.help = true,
            "--env-file" => {
                let val = iter
                    .next()
                    .ok_or_else(|| "--env-file 需要一个路径参数".to_string())?;
                parsed.env_file = Some(PathBuf::from(val));
            }
            "--repo-root" => {
                let val = iter
                    .next()
                    .ok_or_else(|| "--repo-root 需要一个路径参数".to_string())?;
                parsed.repo_root = Some(PathBuf::from(val));
            }
            "--host" => {
                let val = iter
                    .next()
                    .ok_or_else(|| "--host 需要一个地址参数".to_string())?;
                parsed.host = val;
            }
            other => return Err(format!("未知参数: {other}")),
        }
    }
    Ok(parsed)
}

/// Resolve the env file path: explicit `--env-file` wins; otherwise
/// `<repo_root>/config/.env` (deterministic, independent of cwd).
pub fn resolve_env_file(args: &CliArgs, repo_root: &Path) -> PathBuf {
    match &args.env_file {
        Some(path) => path.clone(),
        None => repo_root.join("config/.env"),
    }
}
