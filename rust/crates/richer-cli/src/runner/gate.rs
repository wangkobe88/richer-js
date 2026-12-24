//! R3 runner gates (tick-cache-writebuffer-stats.md §5.2.2 / §5.3):
//! git tracked-clean + ancestor, tree version probe, no running backtest,
//! target experiment row validation.

use richer_backtest::parallel_plan::{compute_task_scope, FrozenMode};
use richer_backtest::js_json::JsonValue;

use crate::runner::traits::{ExperimentQuery, ExperimentRow, GitOps, VersionProbe};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GateMode {
    Parallel,
    Serial,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RunnerTask {
    pub id: String,
    pub scope: String,
    pub freezable: bool,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GateSuccess {
    /// Full note message texts (without the `[timestamp] ` prefix).
    pub notes: Vec<String>,
    pub raw_stdout: String,
    /// Number of leading notes to emit before writing `raw_stdout`
    /// (probe stdout appears after gate② note and before gate③ note).
    pub raw_stdout_after_notes: usize,
    pub head: String,
    pub tasks: Vec<RunnerTask>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GateFailure {
    pub notes: Vec<String>,
    pub raw_stdout: String,
    pub raw_stdout_after_notes: usize,
    pub message: String,
}

fn fail(notes: Vec<String>, raw_stdout: String, message: String) -> GateFailure {
    GateFailure {
        notes,
        raw_stdout,
        raw_stdout_after_notes: 2,
        message,
    }
}

fn push_fail(mut notes: Vec<String>, raw_stdout: String, message: String) -> GateFailure {
    notes.push(format!("FAIL {message}"));
    fail(notes, raw_stdout, message)
}

pub const PARALLEL_USAGE: &str = "用法：node scripts/run-backtests-parallel.cjs <ancestor提交> <标签> <超时秒> <期望PT> <期望主包版本> <实验id> [<实验id>…]";
pub const SERIAL_USAGE: &str = "用法：tmp-run-backtests-serial.sh <须是 HEAD 祖先的提交> <标签> <超时秒> <期望 PT> <期望主包版本> <实验id>…";

#[derive(Debug, Clone, PartialEq)]
pub struct RunnerCliArgs {
    pub ancestor: String,
    pub tag: String,
    pub timeout_s: f64,
    pub expect_pt: String,
    pub expect_pack: String,
    pub ids: Vec<String>,
}

/// `scripts/run-backtests-parallel.cjs` argv parsing (`argv.length < 6` usage;
/// empty fields -> 参数不合法; duplicate ids rejected).
pub fn parse_parallel_argv(argv: &[String]) -> Result<RunnerCliArgs, String> {
    if argv.len() < 6 {
        return Err(PARALLEL_USAGE.to_string());
    }
    let ancestor = argv[0].clone();
    let tag = argv[1].clone();
    let timeout_s = richer_core::jsnum::string_to_number(&argv[2]);
    let expect_pt = argv[3].clone();
    let expect_pack = argv[4].clone();
    let ids: Vec<String> = argv[5..].to_vec();
    validate_runner_args(
        &ancestor,
        &tag,
        timeout_s,
        &expect_pt,
        &expect_pack,
        &ids,
        GateMode::Parallel,
    )?;
    Ok(RunnerCliArgs {
        ancestor,
        tag,
        timeout_s,
        expect_pt,
        expect_pack,
        ids,
    })
}

/// `scripts/tmp-run-backtests-serial.sh` argv parsing (timeout defaults 3600
/// when argument 3 is empty; serial does not reject duplicate ids).
pub fn parse_serial_argv(argv: &[String]) -> Result<RunnerCliArgs, String> {
    if argv.len() < 5 {
        return Err(SERIAL_USAGE.to_string());
    }
    let ancestor = argv[0].clone();
    let tag = argv[1].clone();
    let timeout_raw = if argv[2].is_empty() { "3600" } else { argv[2].as_str() };
    let timeout_s = richer_core::jsnum::string_to_number(timeout_raw);
    let expect_pt = argv[3].clone();
    let expect_pack = argv[4].clone();
    let ids: Vec<String> = if argv.len() > 5 {
        argv[5..].to_vec()
    } else {
        Vec::new()
    };
    validate_runner_args(
        &ancestor,
        &tag,
        timeout_s,
        &expect_pt,
        &expect_pack,
        &ids,
        GateMode::Serial,
    )?;
    Ok(RunnerCliArgs {
        ancestor,
        tag,
        timeout_s,
        expect_pt,
        expect_pack,
        ids,
    })
}

/// CLI argument validation (parallel and serial input shapes).
pub fn validate_runner_args(
    ancestor: &str,
    tag: &str,
    timeout_s: f64,
    expect_pt: &str,
    expect_pack: &str,
    ids: &[String],
    mode: GateMode,
) -> Result<(), String> {
    let finite_timeout = timeout_s.is_finite() && timeout_s > 0.0;
    let invalid = ancestor.is_empty()
        || tag.is_empty()
        || !finite_timeout
        || expect_pt.is_empty()
        || expect_pack.is_empty()
        || ids.is_empty();
    if invalid {
        return match mode {
            GateMode::Parallel => Err(
                "参数不合法（ancestor/标签/超时秒/期望PT/期望主包版本/实验id 必填）".to_string(),
            ),
            GateMode::Serial => Err(
                "用法：tmp-run-backtests-serial.sh <须是 HEAD 祖先的提交> <标签> <超时秒> <期望 PT> <期望主包版本> <实验id>…"
                    .to_string(),
            ),
        };
    }
    if mode == GateMode::Parallel {
        let mut seen = std::collections::BTreeSet::new();
        for id in ids {
            if !seen.insert(id.clone()) {
                return Err(
                    "实验 id 列表含重复：拒绝启动（避免同实验并发互相覆盖数据）".to_string(),
                );
            }
        }
    }
    Ok(())
}

pub fn parse_frozen_mode(raw: Option<&str>) -> Result<FrozenMode, String> {
    // JS: `const FROZEN_MODE = process.env.FROZEN_MODE || 'auto'` — empty string
    // falls back to auto exactly like unset.
    let mode = match raw {
        None | Some("") => "auto",
        Some(v) => v,
    };
    FrozenMode::parse(mode).map_err(|_| format!("FROZEN_MODE 仅支持 auto|all|off（当前 {mode}）"))
}

/// JS `Math.max(1, Number.parseInt(env.MAX_CONCURRENT || '2', 10) || 2)`:
/// leading whitespace/sign/digits parsed (trailing garbage ignored); NaN/0 -> 2;
/// negative -> clamped to 1.
pub fn parse_max_concurrent(raw: Option<&str>) -> usize {
    let text = match raw {
        Some(s) if !s.is_empty() => s,
        _ => "2",
    };
    let trimmed = text.trim_start();
    let bytes = trimmed.as_bytes();
    let mut i = 0usize;
    let mut sign: i64 = 1;
    if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
        if bytes[i] == b'-' {
            sign = -1;
        }
        i += 1;
    }
    let start = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    let parsed = if i == start {
        None
    } else {
        trimmed[start..i].parse::<i64>().ok().map(|v| v * sign)
    };
    let n = match parsed {
        Some(v) if v != 0 => v,
        _ => 2,
    };
    if n < 1 {
        1
    } else {
        n as usize
    }
}

/// Resolve `EXPECT_FP`: env value or stale parity default `FP75` (spec §5.2.1).
pub fn resolve_expect_fp(env_value: Option<&str>) -> String {
    match env_value {
        Some(v) if !v.is_empty() => v.to_string(),
        _ => "FP75".to_string(),
    }
}

/// Run the pre-launch gates. Global HEAD/timestamp notes are returned as note
/// texts; the driver prefixes timestamps and appends to the summary file.
pub fn run_gate(
    mode: GateMode,
    ancestor: &str,
    expect_pt: &str,
    expect_fp: &str,
    ids: &[String],
    git: &dyn GitOps,
    probe: &dyn VersionProbe,
    db: &dyn ExperimentQuery,
) -> Result<GateSuccess, GateFailure> {
    let mut notes: Vec<String> = Vec::new();
    notes.push(format!(
        "━━ 闸门① 工作树已跟踪文件干净；HEAD 含指定提交 {ancestor}"
    ));
    let status = match git.status_short() {
        Ok(s) => s,
        Err(e) => {
            return Err(push_fail(
                notes,
                String::new(),
                format!("工作树状态读取失败: {e}"),
            ))
        }
    };
    let tracked_dirty: Vec<&str> = status
        .split('\n')
        .filter(|l| !l.is_empty() && !l.starts_with("??"))
        .collect();
    if !tracked_dirty.is_empty() {
        return Err(push_fail(
            notes,
            String::new(),
            format!("工作树有已跟踪文件改动: {}", tracked_dirty.join(" ; ")),
        ));
    }
    let head = git.rev_parse_short_head().unwrap_or_default();
    let ancestor_ok = match git.is_ancestor(ancestor) {
        Ok(v) => v,
        Err(_) => false,
    };
    if !ancestor_ok {
        let display_head = if head.is_empty() { "?" } else { head.as_str() };
        return Err(push_fail(
            notes,
            String::new(),
            format!("HEAD {} 不含指定提交 {}", display_head, ancestor),
        ));
    }

    notes.push("━━ 闸门② 树内版本断言".to_string());
    let mut raw_stdout = String::new();
    let probe_res = if mode == GateMode::Serial {
        probe.probe_serial(expect_pt, expect_fp)
    } else {
        probe.probe(expect_pt, expect_fp)
    };
    let probe_ok = match probe_res {
        Ok(out) => {
            raw_stdout.push_str(&out.stdout);
            out.exit_code == 0
        }
        Err(_) => false,
    };
    if !probe_ok {
        let msg = match mode {
            GateMode::Parallel => format!(
                "树内版本断言不过（期望 {} / {} / 普通做市币激活；T362 起强势做市币可激活，不再要求其停用）",
                expect_pt, expect_fp
            ),
            GateMode::Serial => format!(
                "树内版本断言不过（期望 {} / {} / 普通做市币激活 / 强势做市币不激活）",
                expect_pt, expect_fp
            ),
        };
        return Err(push_fail(notes, raw_stdout, msg));
    }

    if mode == GateMode::Parallel {
        notes.push("━━ 闸门③ 无其它回测在跑（DB running/initializing backtest）".to_string());
    }
    match db.running_backtests() {
        Ok(rows) => {
            if !rows.is_empty() {
                let msg = match mode {
                    GateMode::Parallel => {
                        let list = rows
                            .iter()
                            .map(|r| format!("{} {}", r.id, r.experiment_name))
                            .collect::<Vec<_>>()
                            .join(" ; ");
                        format!(
                            "有别的回测在跑（本跑批器只在无其它回测时启动，避免 DB/缓存争用）：{}",
                            list
                        )
                    }
                    GateMode::Serial => {
                        let list = rows
                            .iter()
                            .map(|r| format!("{} {}", r.id, r.experiment_name))
                            .collect::<Vec<_>>()
                            .join("\n");
                        format!("有别的回测在跑（同一时间只跑一个回测）：{}", list)
                    }
                };
                return Err(push_fail(notes, raw_stdout, msg));
            }
        }
        Err(e) => {
            match mode {
                GateMode::Parallel => {
                    return Err(push_fail(
                        notes,
                        raw_stdout,
                        format!("查询运行中回测失败: {e}"),
                    ))
                }
                GateMode::Serial => {
                    // serial parity: `tmp-check-running-backtest.cjs 2>/dev/null || true`
                    // silently passes when the query fails (stale behavior, documented).
                }
            }
        }
    }
    notes.push(format!("闸门通过：HEAD={}", head));

    if mode == GateMode::Parallel {
        let rows = match db.load_experiments(ids) {
            Ok(rows) => rows,
            Err(e) => {
                return Err(push_fail(
                    notes,
                    raw_stdout,
                    format!("读取实验行失败: {e}"),
                ))
            }
        };
        let mut tasks = Vec::new();
        for id in ids {
            let Some(row) = rows.iter().find(|r| &r.id == id) else {
                return Err(push_fail(
                    notes,
                    raw_stdout,
                    format!("实验不存在: {id}"),
                ));
            };
            let trading_mode = row.trading_mode.as_deref();
            if trading_mode != Some("backtest") {
                let display = trading_mode.unwrap_or("undefined");
                return Err(push_fail(
                    notes,
                    raw_stdout,
                    format!("实验 {} 不是 backtest 模式（trading_mode={}）", id, display),
                ));
            }
            let sc = compute_task_scope(id, Some(&row.config));
            tasks.push(RunnerTask {
                id: id.clone(),
                scope: sc.scope,
                freezable: sc.freezable,
                name: row.experiment_name.clone().unwrap_or_default(),
            });
        }
        return Ok(GateSuccess {
            notes,
            raw_stdout,
            raw_stdout_after_notes: 2,
            head,
            tasks,
        });
    }
    Ok(GateSuccess {
        notes,
        raw_stdout,
        raw_stdout_after_notes: 2,
        head,
        tasks: Vec::new(),
    })
}

/// Helper to build an `ExperimentRow` for tests.
pub fn experiment_row(
    id: &str,
    name: Option<&str>,
    trading_mode: Option<&str>,
    config_json: &str,
) -> ExperimentRow {
    ExperimentRow {
        id: id.to_string(),
        experiment_name: name.map(|s| s.to_string()),
        config: richer_backtest::js_json::parse_json(config_json).unwrap_or(JsonValue::Null),
        trading_mode: trading_mode.map(|s| s.to_string()),
    }
}
