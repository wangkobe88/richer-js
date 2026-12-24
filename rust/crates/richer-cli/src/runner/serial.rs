//! R4 serial runner process orchestration (tmp-run-backtests-serial.sh).
//! Strictly one task at a time; timeout kills SIGTERM and fails immediately
//! (no SIGKILL, no waiting; later tasks are NOT started); a missing log notes
//! FAIL and continues to the next task (no done file). Signals have no trap
//! (OS default terminates), matching the shell script.

use richer_backtest::task_result::TaskLogFile;
use richer_core::jsnum;

use crate::runner::dispatch::{
    build_engine_command, should_fallback_to_js, EngineKind,
};
use crate::runner::gate::{self, GateMode};
use crate::runner::result::{
    collect_serial_task_result, signal_wait_status, SerialTaskResultInput,
};
use crate::runner::traits::{ChildExit, ChildHandle, ExperimentQuery, SpawnSpec, VersionProbe};
use crate::runner::driver::{DriverDeps, RunnerConfig};

fn iso_second(now_ms: f64) -> String {
    let iso = richer_backtest::time_iso::to_iso_string(now_ms)
        .unwrap_or_else(|_| "1970-01-01T00:00:00.000Z".to_string());
    if iso.len() > 5 && iso.ends_with('Z') {
        format!("{}Z", &iso[..iso.len() - 5])
    } else {
        iso
    }
}

struct SerialActive {
    task_id: String,
    t0_ms: f64,
    timed_out: bool,
    handle: Box<dyn ChildHandle>,
}

pub struct SerialDriver<'a> {
    pub config: RunnerConfig,
    deps: DriverDeps<'a>,
    pub ids: Vec<String>,
    next_index: usize,
    active: Option<SerialActive>,
    rc: i32,
    finished: bool,
    pub exit_code: Option<i32>,
    pub head: String,
}

impl<'a> SerialDriver<'a> {
    pub fn new(config: RunnerConfig, deps: DriverDeps<'a>, ids: Vec<String>) -> SerialDriver<'a> {
        let _ = deps.fs.mkdir_p(&config.log_dir);
        let _ = deps.fs.write_file(&Self::summary_path(&config), "");
        SerialDriver {
            config,
            deps,
            ids,
            next_index: 0,
            active: None,
            rc: 0,
            finished: false,
            exit_code: None,
            head: String::new(),
        }
    }

    pub fn summary_path(config: &RunnerConfig) -> String {
        format!(
            "{}/run-serial-{}-summary.txt",
            config.log_dir.trim_end_matches('/'),
            config.tag
        )
    }

    fn done_path(&self, id: &str) -> String {
        format!(
            "{}/run-serial-{}-{}-done.txt",
            self.config.log_dir.trim_end_matches('/'),
            self.config.tag,
            id
        )
    }

    fn actual_out_path(&self, id: &str) -> String {
        format!(
            "{}/run-serial-{}-{}.out",
            self.config.log_dir.trim_end_matches('/'),
            self.config.tag,
            id
        )
    }

    fn relative_out_path(&self, id: &str) -> String {
        format!("logs/run-serial-{}-{}.out", self.config.tag, id)
    }

    fn now_ms(&self) -> f64 {
        self.deps.clock.now_ms()
    }

    pub fn note(&self, msg: &str) {
        let line = format!("[{}] {}", iso_second(self.now_ms()), msg);
        self.deps.fs.print_stdout(&format!("{}\n", line));
        let _ = self
            .deps
            .fs
            .append_file(&Self::summary_path(&self.config), &format!("{}\n", line));
    }

    fn append_summary_raw(&self, text: &str) {
        let _ = self
            .deps
            .fs
            .append_file(&Self::summary_path(&self.config), text);
    }

    pub fn fail(&mut self, msg: &str) {
        if self.finished {
            return;
        }
        self.note(&format!("FAIL {}", msg));
        self.append_summary_raw(&format!("SERIAL_DONE {} rc=1\n", self.config.tag));
        self.finished = true;
        self.exit_code = Some(1);
    }

    pub fn finalize(&mut self, rc: i32) {
        if self.finished {
            return;
        }
        self.note(&format!("串行回测结束 rc={}", rc));
        self.append_summary_raw(&format!("SERIAL_DONE {} rc={}\n", self.config.tag, rc));
        self.finished = true;
        self.exit_code = Some(rc);
    }

    pub fn begin_gate_serial(
        &mut self,
        probe: &dyn VersionProbe,
        db: &dyn ExperimentQuery,
    ) -> bool {
        match gate::run_gate(
            GateMode::Serial,
            &self.config.ancestor,
            &self.config.expect_pt,
            &self.config.expect_fp,
            &self.ids,
            self.deps.git,
            probe,
            db,
        ) {
            Ok(success) => {
                for (i, n) in success.notes.iter().enumerate() {
                    if i == success.raw_stdout_after_notes && !success.raw_stdout.is_empty() {
                        self.deps.fs.print_stdout(&success.raw_stdout);
                    }
                    self.note(n);
                }
                if success.raw_stdout_after_notes >= success.notes.len()
                    && !success.raw_stdout.is_empty()
                {
                    self.deps.fs.print_stdout(&success.raw_stdout);
                }
                self.head = success.head;
                true
            }
            Err(failure) => {
                let mut emitted_fail = false;
                for (i, n) in failure.notes.iter().enumerate() {
                    if i == failure.raw_stdout_after_notes && !failure.raw_stdout.is_empty() {
                        self.deps.fs.print_stdout(&failure.raw_stdout);
                    }
                    self.note(n);
                    if n.starts_with("FAIL ") {
                        emitted_fail = true;
                    }
                }
                if failure.raw_stdout_after_notes >= failure.notes.len()
                    && !failure.raw_stdout.is_empty()
                {
                    self.deps.fs.print_stdout(&failure.raw_stdout);
                }
                if !emitted_fail {
                    self.note(&format!("FAIL {}", failure.message));
                }
                self.append_summary_raw(&format!("SERIAL_DONE {} rc=1\n", self.config.tag));
                self.finished = true;
                self.exit_code = Some(1);
                false
            }
        }
    }

    fn launch_next(&mut self) {
        if self.active.is_some() || self.next_index >= self.ids.len() {
            return;
        }
        let id = self.ids[self.next_index].clone();
        self.note(&format!("━━ {} 开始", id));
        let out_path = self.actual_out_path(&id);
        let _ = self.deps.fs.write_file(&out_path, "");
        let cmd = build_engine_command(
            self.config.engine,
            &self.config.node_bin,
            &self.config.richer_bin,
            &id,
        );
        // Serial script does not set/delete BACKTEST_TICK_CACHE_FROZEN: inherit env.
        let spec = SpawnSpec {
            program: cmd.program,
            args: cmd.args,
            cwd: self.config.work_tree.clone(),
            env: self.config.base_env.clone(),
            out_path: out_path.clone(),
        };
        let spawned = match self.deps.spawner.spawn(&spec) {
            Ok(h) => Ok(h),
            Err(err) => {
                if should_fallback_to_js(self.config.engine, self.config.engine_fallback, &err) {
                    self.note(&format!(
                        "▷ {} ENGINE=rust spawn 级故障，按 ENGINE_FALLBACK=js 回退: {}",
                        id, err.message
                    ));
                    let js_cmd = build_engine_command(
                        EngineKind::Js,
                        &self.config.node_bin,
                        &self.config.richer_bin,
                        &id,
                    );
                    let js_spec = SpawnSpec {
                        program: js_cmd.program,
                        args: js_cmd.args,
                        cwd: self.config.work_tree.clone(),
                        env: self.config.base_env.clone(),
                        out_path: out_path.clone(),
                    };
                    self.deps.spawner.spawn(&js_spec).map_err(|e2| e2.message)
                } else {
                    Err(err.message)
                }
            }
        };
        let t0_ms = self.now_ms();
        match spawned {
            Ok(handle) => {
                self.active = Some(SerialActive {
                    task_id: id,
                    t0_ms,
                    timed_out: false,
                    handle,
                });
            }
            Err(msg) => {
                self.note(&format!("FAIL {} spawn 失败: {}", id, msg));
                // Treat as failed task (rc=1): continue to the next id, or finalize.
                self.next_index += 1;
                self.rc = 1;
                if self.next_index >= self.ids.len() {
                    self.finalize(self.rc);
                } else {
                    self.launch_next();
                }
            }
        }
    }

    pub fn start_serial(&mut self) {
        self.launch_next();
    }

    fn finish_current(&mut self, exit: ChildExit) {
        let Some(active) = self.active.take() else {
            return;
        };
        let id = active.task_id.clone();
        let now_ms = self.now_ms();
        let elapsed_sec = jsnum::floor(now_ms / 1000.0) - jsnum::floor(active.t0_ms / 1000.0);
        let elapsed_ms = elapsed_sec * 1000.0;
        let entries = self
            .deps
            .fs
            .read_dir(&self.config.log_dir)
            .unwrap_or_default();
        let prefix = format!("experiment-{}-", id);
        let log_files: Vec<TaskLogFile> = entries
            .into_iter()
            .filter(|e| e.name.starts_with(&prefix) && e.name.ends_with(".log"))
            .map(|e| {
                let path = format!("{}/{}", self.config.log_dir.trim_end_matches('/'), e.name);
                let content = self.deps.fs.read_file(&path).unwrap_or_default();
                TaskLogFile {
                    name: e.name,
                    content,
                    mtime_ms: e.mtime_ms,
                }
            })
            .collect();
        let head = self
            .deps
            .git
            .rev_parse_short_head()
            .unwrap_or_else(|_| self.head.clone());
        // Shell `wait` reports signal termination as numeric 128+N (e.g. 143
        // for SIGTERM), not JS parallel's `signal:SIGTERM` string.
        let exit_code = exit
            .code
            .or_else(|| signal_wait_status(exit.signal.as_deref()));
        let input = SerialTaskResultInput {
            task_id: id.clone(),
            code: exit_code,
            elapsed_ms,
            log_files,
            logs_dir: self.config.log_dir.clone(),
            head,
            expect_pack: self.config.expect_pack.clone(),
            expect_pt: self.config.expect_pt.clone(),
            out_path: self.relative_out_path(&id),
        };
        let res = collect_serial_task_result(&input);
        self.next_index += 1;
        if res.log_path.is_none() {
            self.note(&format!("FAIL {} 找不到日志", id));
            self.rc = 1;
            self.launch_next();
            if self.next_index >= self.ids.len() {
                self.finalize(self.rc);
            }
            return;
        }
        // Shell order: `{ echo ... } | tee done.txt | tee -a summary` FIRST,
        // then per-check `note "FAIL ..."` lines, then success summary note.
        let _ = self
            .deps
            .fs
            .write_file(&self.done_path(&id), &res.done_text);
        self.deps.fs.print_stdout(&res.done_text);
        self.append_summary_raw(&res.done_text);
        for line in &res.note_lines {
            self.note(line);
        }
        if let Some(summary_line) = &res.summary_line {
            self.note(summary_line);
        }
        if !res.ok {
            self.rc = 1;
        }
        self.launch_next();
        if self.active.is_none() && self.next_index >= self.ids.len() {
            self.finalize(self.rc);
        }
    }

    /// Drive one polling cycle. Serial timeout uses strict `>` and only kills
    /// SIGTERM then fails immediately (shell `[ elapsed -gt TIMEOUT_S ]`).
    pub fn step(&mut self, now_ms: f64) {
        if self.finished {
            return;
        }
        if let Some(active) = self.active.as_mut() {
            // Shell: `[ $(( $(date +%s) - T0 )) -gt TIMEOUT_S ]` — difference of
            // floored epoch seconds (not floor of elapsed ms).
            let elapsed_sec = jsnum::floor(now_ms / 1000.0) - jsnum::floor(active.t0_ms / 1000.0);
            if !active.timed_out
                && elapsed_sec > jsnum::floor(self.config.timeout_s)
            {
                active.timed_out = true;
                let _ = active.handle.kill(crate::runner::traits::KillSignal::SigTerm);
                let id = active.task_id.clone();
                let timeout_s = jsnum::number_to_string(self.config.timeout_s);
                self.fail(&format!("{} 超时 {}s，已 kill", id, timeout_s));
                return;
            }
        }
        let exit = if let Some(active) = self.active.as_mut() {
            match active.handle.try_wait() {
                Ok(Some(e)) => Some(e),
                _ => None,
            }
        } else {
            None
        };
        if let Some(exit) = exit {
            self.finish_current(exit);
        } else if self.active.is_none() && self.next_index < self.ids.len() && !self.finished {
            self.launch_next();
        }
    }

    pub fn is_finished(&self) -> bool {
        self.finished
    }

    pub fn engine_label(&self) -> &'static str {
        match self.config.engine {
            EngineKind::Js => "js",
            EngineKind::Rust => "rust",
        }
    }
}
