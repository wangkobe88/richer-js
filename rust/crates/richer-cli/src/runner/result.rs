//! R2 task result parsing / done+summary protocol.
//!
//! Parallel result parsing is reused from `richer_backtest::task_result`
//! (`collect_task_result`). This module adds the serial shell runner's
//! equivalent (different done field set/order and failure note texts) and a
//! shared line-parsing helper used by both.

use richer_backtest::js_json::slice_utf16;
use richer_core::jsnum;

pub fn count_lines_with(lines: &[&str], sub: &str) -> usize {
    lines.iter().filter(|l| l.contains(sub)).count()
}

pub fn last_line_with<'a>(lines: &[&'a str], sub: &str) -> &'a str {
    for l in lines.iter().rev() {
        if l.contains(sub) {
            return l;
        }
    }
    ""
}

pub fn after_last_marker(line: &str, marker: &str) -> String {
    match line.rfind(marker) {
        Some(i) => line[i + marker.len()..].to_string(),
        None => line.to_string(),
    }
}

pub fn after_last_bracket(line: &str) -> String {
    match line.rfind("] ") {
        Some(i) => line[i + 2..].to_string(),
        None => line.to_string(),
    }
}

/// Shell `wait "$PID"; ERC=$?`: a signal-terminated child yields numeric
/// `128 + signal` (e.g. SIGTERM → 143, SIGKILL → 137, SIGINT → 130), whereas
/// JS parallel `code == null` formats `signal:<NAME>`. Used by serial only.
pub fn signal_wait_status(signal: Option<&str>) -> Option<i32> {
    let name = signal?.trim();
    let n = match name {
        "SIGHUP" => 1,
        "SIGINT" => 2,
        "SIGQUIT" => 3,
        "SIGABRT" => 6,
        "SIGFPE" => 8,
        "SIGKILL" => 9,
        "SIGSEGV" => 11,
        "SIGPIPE" => 13,
        "SIGALRM" => 14,
        "SIGTERM" => 15,
        "signal:SIGTERM" => 15,
        other => {
            if let Some(rest) = other.strip_prefix("SIG") {
                if !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()) {
                    rest.parse::<i32>().ok()?
                } else {
                    return None;
                }
            } else if let Some(rest) = other.strip_prefix("signal:") {
                rest.parse::<i32>().ok()?
            } else {
                return None;
            }
        }
    };
    Some(128 + n)
}

#[derive(Debug, Clone)]
pub struct SerialTaskResultInput {
    pub task_id: String,
    pub code: Option<i32>,
    pub elapsed_ms: f64,
    pub log_files: Vec<richer_backtest::task_result::TaskLogFile>,
    pub logs_dir: String,
    pub head: String,
    pub expect_pack: String,
    pub expect_pt: String,
    pub out_path: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SerialTaskResultOutput {
    pub ok: bool,
    pub done_text: String,
    pub log_path: Option<String>,
    pub note_lines: Vec<String>,
    pub summary_line: Option<String>,
}

fn pick_newest_log(
    log_files: &[richer_backtest::task_result::TaskLogFile],
    task_id: &str,
    logs_dir: &str,
) -> Option<(String, String)> {
    let prefix = format!("experiment-{}-", task_id);
    let mut newest_mtime = -1.0f64;
    let mut chosen: Option<(&str, &str)> = None;
    for f in log_files {
        if !f.name.starts_with(&prefix) || !f.name.ends_with(".log") {
            continue;
        }
        if f.mtime_ms >= newest_mtime {
            newest_mtime = f.mtime_ms;
            chosen = Some((f.name.as_str(), f.content.as_str()));
        }
    }
    let dir = logs_dir.trim_end_matches('/');
    chosen.map(|(name, content)| (format!("{}/{}", dir, name), content.to_string()))
}

/// Serial shell runner's per-task result (tmp-run-backtests-serial.sh).
/// The shell script parses `sed 's/^.*\] //'` + `cut`; the done fields equal
/// the parallel parser values but without MODE/SCOPE and with LOG after RC.
pub fn collect_serial_task_result(inp: &SerialTaskResultInput) -> SerialTaskResultOutput {
    let id = &inp.task_id;
    let elapsed_s = inp.elapsed_ms / 1000.0;
    let elapsed_floor = jsnum::floor(elapsed_s);
    let rc_str = match inp.code {
        Some(c) => c.to_string(),
        None => "signal:?".to_string(),
    };
    let head = inp.head.clone();
    let Some((log_path, content)) = pick_newest_log(&inp.log_files, id, &inp.logs_dir) else {
        return SerialTaskResultOutput {
            ok: false,
            done_text: String::new(),
            log_path: None,
            note_lines: vec![format!("FAIL {} 找不到日志", id)],
            summary_line: None,
        };
    };
    let lines: Vec<&str> = content.split('\n').collect();
    let e = count_lines_with(&lines, "[ERROR]");
    let w = count_lines_with(&lines, "落库失败");
    let g = count_lines_with(&lines, "因子门异常");
    let stats = after_last_marker(last_line_with(&lines, "收益统计已写入"), "📊 ");
    let replay = after_last_marker(last_line_with(&lines, "回放完成"), "✅ ");
    let pack_line = slice_utf16(&after_last_bracket(last_line_with(&lines, "策略包解析")), 260);
    let pt_line = slice_utf16(&after_last_bracket(last_line_with(&lines, "pointType 模块启用")), 200);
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
        "EXP={}\nHEAD={}\nRC={}\nLOG={}\nERROR={} WRITE_FAIL={} GATE_EXC={}\nREPLAY={}\nSTATS={}\nPACK={}\nPT={}\nTYPES={}\n",
        id,
        head,
        rc_str,
        log_path,
        e,
        w,
        g,
        replay,
        stats,
        pack_line,
        pt_line,
        type_lines
    );
    let mut ok = true;
    let mut note_lines = Vec::new();
    if inp.code != Some(0) {
        note_lines.push(format!(
            "FAIL {} 引擎退出码 {}（见 {} 尾部）",
            id, rc_str, inp.out_path
        ));
        ok = false;
    }
    if !(e == 0 && w == 0 && g == 0) {
        note_lines.push(format!("FAIL {} 完整性三条不为 0", id));
        ok = false;
    }
    if !content.contains("收益统计已写入") {
        note_lines.push(format!("FAIL {} 日志无「收益统计已写入」", id));
        ok = false;
    }
    if !content.contains(&inp.expect_pack) {
        note_lines.push(format!("FAIL {} 引擎横幅没有主包 {}", id, inp.expect_pack));
        ok = false;
    }
    if !content.contains(&inp.expect_pt) {
        note_lines.push(format!("FAIL {} 引擎横幅没有 {}", id, inp.expect_pt));
        ok = false;
    }
    let summary_line = if ok {
        Some(format!(
            "{} 跑批完成（用时 {}s）",
            id,
            jsnum::number_to_string(elapsed_floor)
        ))
    } else {
        None
    };
    SerialTaskResultOutput {
        ok,
        done_text,
        log_path: Some(log_path),
        note_lines,
        summary_line,
    }
}
