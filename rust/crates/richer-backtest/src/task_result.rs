//! Pure port of `collectTaskResult` log parsing / doneText protocol
//! (`scripts/run-backtests-parallel.cjs`, spec §5.2.4). Filesystem/process
//! dependencies are injected as plain data so tests stay zero-DB/zero-IO.

use richer_core::jsnum;

#[derive(Debug, Clone)]
pub struct TaskLogFile {
    pub name: String,
    pub content: String,
    pub mtime_ms: f64,
}

#[derive(Debug, Clone)]
pub struct TaskResultInput {
    pub task_id: String,
    pub scope: String,
    pub frozen: bool,
    pub code: Option<i64>,
    pub signal: Option<String>,
    pub timed_out: bool,
    pub elapsed_ms: f64,
    pub log_files: Vec<TaskLogFile>,
    pub logs_dir: String,
    /// Runner batch tag (`TAG` argv); real runner names the child output file
    /// `logs/run-parallel-<TAG>-<task_id>.out`.
    pub tag: String,
    /// Optional explicit absolute outPath (takes precedence over tag formula).
    pub out_path: Option<String>,
    pub timeout_s: f64,
    pub expect_pack: String,
    pub expect_pt: String,
    pub head: String,
    pub now_ms: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TaskResultOutput {
    pub ok: bool,
    pub done_text: String,
    pub log_path: Option<String>,
    pub summary_line: Option<String>,
    pub note_lines: Vec<String>,
}

fn count_lines_with(lines: &[&str], sub: &str) -> usize {
    lines.iter().filter(|l| l.contains(sub)).count()
}

fn last_line_with<'a>(lines: &[&'a str], sub: &str) -> &'a str {
    for l in lines.iter().rev() {
        if l.contains(sub) {
            return l;
        }
    }
    ""
}

fn after_last_marker(line: &str, marker: &str) -> String {
    match line.rfind(marker) {
        Some(i) => line[i + marker.len()..].to_string(),
        None => line.to_string(),
    }
}

fn after_last_bracket(line: &str) -> String {
    match line.rfind("] ") {
        Some(i) => line[i + 2..].to_string(),
        None => line.to_string(),
    }
}

fn slice_utf16(s: &str, n: usize) -> String {
    crate::js_json::slice_utf16(s, n)
}

/// `collectTaskResult(task, frozen, code, signal, timedOut, t0, outPath)`.
pub fn collect_task_result(inp: &TaskResultInput) -> TaskResultOutput {
    let id = &inp.task_id;
    let frozen_mode = if inp.frozen { "frozen" } else { "warm" };
    let elapsed = jsnum::round(inp.elapsed_ms / 1000.0);
    let elapsed_str = jsnum::number_to_string(elapsed);
    let iso_now = crate::time_iso::to_iso_string(inp.now_ms)
        .unwrap_or_else(|_| "1970-01-01T00:00:00.000Z".to_string());
    let iso_sec = if iso_now.len() > 5 && iso_now.ends_with('Z') {
        format!("{}Z", &iso_now[..iso_now.len() - 5])
    } else {
        iso_now
    };
    let note = |msg: String| format!("[{}] {}", iso_sec, msg);
    let mut note_lines: Vec<String> = Vec::new();
    if inp.timed_out {
        note_lines.push(note(format!(
            "FAIL {} 超时 {}s，已 kill",
            id,
            jsnum::number_to_string(inp.timeout_s)
        )));
    }
    let rc_str = match inp.code {
        Some(c) => c.to_string(),
        None => format!(
            "signal:{}",
            match inp.signal.as_deref() {
                Some(s) if !s.is_empty() => s,
                _ => "?",
            }
        ),
    };
    // Real runner: `const outPath = path.join(LOG_DIR, \`run-parallel-${TAG}-${task.id}.out\`)`
    // (`scripts/run-backtests-parallel.cjs:270`).
    let logs_dir = inp.logs_dir.trim_end_matches('/').to_string();
    let out_path = inp.out_path.clone().unwrap_or_else(|| {
        format!(
            "{}/run-parallel-{}-{}.out",
            logs_dir, inp.tag, inp.task_id
        )
    });
    // Newest log by mtime among files matching experiment-<id>-*.log
    let prefix = format!("experiment-{}-", id);
    let mut log_path: Option<String> = None;
    let mut newest_mtime = -1.0f64;
    for f in &inp.log_files {
        if !f.name.starts_with(&prefix) || !f.name.ends_with(".log") {
            continue;
        }
        if f.mtime_ms >= newest_mtime {
            newest_mtime = f.mtime_ms;
            log_path = Some(format!("{}/{}", logs_dir, f.name));
        }
    }
    let Some(log_path) = log_path else {
        note_lines.push(note(format!(
            "FAIL {} 找不到日志（out: {}）",
            id, out_path
        )));
        let done_text = format!(
            "EXP={}\nHEAD={}\nRC={}\nMODE={}\nSCOPE={}\nLOG=NONE\n",
            id, inp.head, rc_str, frozen_mode, inp.scope
        );
        return TaskResultOutput {
            ok: false,
            done_text,
            log_path: None,
            summary_line: None,
            note_lines,
        };
    };
    let content = inp
        .log_files
        .iter()
        .find(|f| format!("{}/{}", logs_dir, f.name) == log_path)
        .map(|f| f.content.clone())
        .unwrap_or_default();
    let lines: Vec<&str> = content.split('\n').collect();
    let e = count_lines_with(&lines, "[ERROR]") as f64;
    let w = count_lines_with(&lines, "落库失败") as f64;
    let g = count_lines_with(&lines, "因子门异常") as f64;
    let stats = after_last_marker(last_line_with(&lines, "收益统计已写入"), "📊 ");
    let replay = after_last_marker(last_line_with(&lines, "回放完成"), "✅ ");
    let pack_line = slice_utf16(&after_last_bracket(last_line_with(&lines, "策略包解析")), 260);
    let pt_line = slice_utf16(
        &after_last_bracket(last_line_with(&lines, "pointType 模块启用")),
        200,
    );
    let type_lines = lines
        .iter()
        .filter(|l| {
            (l.contains("点位类型") || l.contains("pointType"))
                && (l.contains("激活") || l.contains("不激活") || l.contains("停用"))
        })
        .take(4)
        .map(|l| slice_utf16(&after_last_bracket(l), 300))
        .collect::<Vec<_>>()
        .join("\n");
    let done_text = format!(
        "EXP={}\nHEAD={}\nRC={}\nMODE={}\nSCOPE={}\nLOG={}\nERROR={} WRITE_FAIL={} GATE_EXC={}\nREPLAY={}\nSTATS={}\nPACK={}\nPT={}\nTYPES={}\n",
        id,
        inp.head,
        rc_str,
        frozen_mode,
        inp.scope,
        log_path,
        jsnum::number_to_string(e),
        jsnum::number_to_string(w),
        jsnum::number_to_string(g),
        replay,
        stats,
        pack_line,
        pt_line,
        type_lines
    );
    let mut ok = true;
    if inp.code != Some(0) || inp.timed_out {
        // path.relative(WT, outPath): WT is the parent of logs_dir.
        let wt_prefix = match logs_dir.rfind('/') {
            Some(pos) => format!("{}/", &logs_dir[..pos]),
            None => String::new(),
        };
        let rel_out = if !wt_prefix.is_empty() && out_path.starts_with(&wt_prefix) {
            out_path[wt_prefix.len()..].to_string()
        } else {
            out_path.clone()
        };
        note_lines.push(note(format!(
            "FAIL {} 引擎退出码 {}（见 {} 尾部）",
            id, rc_str, rel_out
        )));
        ok = false;
    }
    if !(e == 0.0 && w == 0.0 && g == 0.0) {
        note_lines.push(note(format!(
            "FAIL {} 完整性三条不为 0（ERROR={} WRITE_FAIL={} GATE_EXC={}）",
            id,
            jsnum::number_to_string(e),
            jsnum::number_to_string(w),
            jsnum::number_to_string(g)
        )));
        ok = false;
    }
    if !content.contains("收益统计已写入") {
        note_lines.push(note(format!("FAIL {} 日志无「收益统计已写入」", id)));
        ok = false;
    }
    if !content.contains(&inp.expect_pack) {
        note_lines.push(note(format!(
            "FAIL {} 引擎横幅没有主包 {}",
            id, inp.expect_pack
        )));
        ok = false;
    }
    if !content.contains(&inp.expect_pt) {
        note_lines.push(note(format!(
            "FAIL {} 引擎横幅没有 {}",
            id, inp.expect_pt
        )));
        ok = false;
    }
    let summary_line = format!("用时 {}s | MODE={} | {}", elapsed_str, frozen_mode, stats);
    TaskResultOutput {
        ok,
        done_text,
        log_path: Some(log_path),
        summary_line: Some(summary_line),
        note_lines,
    }
}
