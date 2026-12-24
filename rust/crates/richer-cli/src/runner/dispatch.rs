//! `ENGINE` / `ENGINE_FALLBACK` / `RICHER_BIN` dispatch contract
//! (tick-cache-writebuffer-stats.md §5.4.2).
//!
//! Default ENGINE remains `js` (safety rollback). Any `ENGINE=rust` failure is
//! a task failure (fail-loud); automatic fallback to JS is only permitted for
//! spawn-level failures (missing binary/ENOENT/EACCES) and only when
//! `ENGINE_FALLBACK=js` is explicitly set, because mid-run fallback would
//! double-write DB rows and invalidate the frozen tick-cache snapshot.

use std::collections::BTreeMap;

pub const DEFAULT_RICHER_BIN: &str = "rust/target/release/richer-cli";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EngineKind {
    Js,
    Rust,
}

impl EngineKind {
    pub fn as_str(self) -> &'static str {
        match self {
            EngineKind::Js => "js",
            EngineKind::Rust => "rust",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EngineFallback {
    Off,
    Js,
}

pub fn parse_engine(value: Option<&str>) -> Result<EngineKind, String> {
    match value {
        None | Some("") | Some("js") => Ok(EngineKind::Js),
        Some("rust") => Ok(EngineKind::Rust),
        Some(other) => Err(format!("ENGINE 仅支持 js|rust（当前 {other}）")),
    }
}

pub fn parse_fallback(value: Option<&str>) -> Result<EngineFallback, String> {
    match value {
        None | Some("") | Some("off") => Ok(EngineFallback::Off),
        Some("js") => Ok(EngineFallback::Js),
        Some(other) => Err(format!("ENGINE_FALLBACK 仅支持 off|js（当前 {other}）")),
    }
}

pub fn resolve_richer_bin(env_value: Option<&str>) -> String {
    match env_value {
        Some(v) if !v.is_empty() => v.to_string(),
        _ => DEFAULT_RICHER_BIN.to_string(),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EngineCommand {
    pub program: String,
    pub args: Vec<String>,
}

/// Build the child command for a task. Both forms include the experiment id in
/// argv so JS/Rust cross-engine instance-lock cmdline checks interoperate.
pub fn build_engine_command(
    engine: EngineKind,
    node_bin: &str,
    richer_bin: &str,
    task_id: &str,
) -> EngineCommand {
    match engine {
        EngineKind::Js => EngineCommand {
            program: node_bin.to_string(),
            args: vec![
                "main.js".to_string(),
                "start-experiment".to_string(),
                "-e".to_string(),
                task_id.to_string(),
                "--force".to_string(),
            ],
        },
        EngineKind::Rust => EngineCommand {
            program: richer_bin.to_string(),
            args: vec![
                "backtest".to_string(),
                "-e".to_string(),
                task_id.to_string(),
                "--force".to_string(),
            ],
        },
    }
}

/// Task environment: inherit base env, set/remove frozen flag exactly like JS
/// (`frozen ? env.X='1' : delete env.X`).
pub fn build_task_env(
    base_env: &BTreeMap<String, String>,
    frozen: bool,
    engine: EngineKind,
) -> BTreeMap<String, String> {
    let mut env = base_env.clone();
    if frozen {
        env.insert("BACKTEST_TICK_CACHE_FROZEN".to_string(), "1".to_string());
    } else {
        env.remove("BACKTEST_TICK_CACHE_FROZEN");
    }
    // ENGINE is an ordinary inherited env var (not stripped/rewritten here);
    // keep the caller's env value so the child can log it for audit.
    let _ = engine;
    env
}

/// Only spawn-level failures may fall back to JS, and only with explicit
/// `ENGINE_FALLBACK=js`. Mid-run failures never fall back.
pub fn should_fallback_to_js(
    engine: EngineKind,
    fallback: EngineFallback,
    error: &crate::runner::traits::SpawnError,
) -> bool {
    engine == EngineKind::Rust && fallback == EngineFallback::Js && error.spawn_level
}
