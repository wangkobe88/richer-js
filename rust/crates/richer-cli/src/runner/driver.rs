//! R4 parallel runner process orchestration (run-backtests-parallel.cjs).
//!
//! Pure event-driven core: fs/clock/spawner/git are injected; tests drive
//! `begin_gate_parallel()` -> `start_parallel_tasks()` -> `step(now_ms)` with
//! fake children and verify notes/summary/done files, timeout SIGTERM->10s
//! SIGKILL, signal stop-dispatch and exit codes.

use std::collections::BTreeMap;

use richer_backtest::parallel_plan::{FrozenMode, Planner, RawTask};
use richer_backtest::task_result::{collect_task_result, TaskLogFile, TaskResultInput};
use richer_backtest::time_iso;

use crate::runner::dispatch::{
    build_engine_command, build_task_env, should_fallback_to_js, EngineFallback, EngineKind,
};
use crate::runner::gate::{self, GateMode, RunnerTask};
use crate::runner::traits::{
    ChildExit, ChildHandle, ExperimentQuery, GitOps, KillSignal, ProcessSpawner, RunnerClock,
    RunnerFs, SpawnSpec, VersionProbe,
};

#[derive(Debug, Clone)]
pub struct RunnerConfig {
    pub ancestor: String,
    pub tag: String,
    pub timeout_s: f64,
    pub expect_pt: String,
    pub expect_pack: String,
    pub expect_fp: String,
    pub max_concurrent: usize,
    pub frozen_mode: FrozenMode,
    pub work_tree: String,
    pub log_dir: String,
    pub engine: EngineKind,
    pub engine_fallback: EngineFallback,
    pub node_bin: String,
    pub richer_bin: String,
    pub base_env: BTreeMap<String, String>,
}

impl RunnerConfig {
    pub fn summary_path(&self) -> String {
        format!(
            "{}/run-parallel-{}-summary.txt",
            self.log_dir.trim_end_matches('/'),
            self.tag
        )
    }

    pub fn done_path(&self, task_id: &str) -> String {
        format!(
            "{}/run-parallel-{}-{}-done.txt",
            self.log_dir.trim_end_matches('/'),
            self.tag,
            task_id
        )
    }

    pub fn out_path(&self, task_id: &str) -> String {
        format!(
            "{}/run-parallel-{}-{}.out",
            self.log_dir.trim_end_matches('/'),
            self.tag,
            task_id
        )
    }
}

pub struct DriverDeps<'a> {
    pub fs: &'a dyn RunnerFs,
    pub clock: &'a dyn RunnerClock,
    pub spawner: &'a dyn ProcessSpawner,
    pub git: &'a dyn GitOps,
}

struct ActiveTask {
    task_id: String,
    planner_index: usize,
    frozen: bool,
    t0_ms: f64,
    timed_out: bool,
    kill_deadline_ms: Option<f64>,
    sigkill_sent: bool,
    handle: Box<dyn ChildHandle>,
    out_path: String,
}

pub struct ParallelDriver<'a> {
    pub config: RunnerConfig,
    deps: DriverDeps<'a>,
    tasks: Vec<RunnerTask>,
    planner: Option<Planner>,
    active: Vec<ActiveTask>,
    rc: i32,
    finished: bool,
    stopping: bool,
    pumping: bool,
    pump_again: bool,
    pub exit_code: Option<i32>,
    pub head: String,
}

fn iso_second(now_ms: f64) -> String {
    let iso = time_iso::to_iso_string(now_ms).unwrap_or_else(|_| "1970-01-01T00:00:00.000Z".to_string());
    if iso.len() > 5 && iso.ends_with('Z') {
        format!("{}Z", &iso[..iso.len() - 5])
    } else {
        iso
    }
}

impl<'a> ParallelDriver<'a> {
    pub fn new(config: RunnerConfig, deps: DriverDeps<'a>) -> ParallelDriver<'a> {
        let _ = deps.fs.mkdir_p(&config.log_dir);
        let _ = deps.fs.write_file(&config.summary_path(), "");
        ParallelDriver {
            config,
            deps,
            tasks: Vec::new(),
            planner: None,
            active: Vec::new(),
            rc: 0,
            finished: false,
            stopping: false,
            pumping: false,
            pump_again: false,
            exit_code: None,
            head: String::new(),
        }
    }

    fn now_ms(&self) -> f64 {
        self.deps.clock.now_ms()
    }

    /// Emit `[ISO-second] msg` to stdout and append to summary.
    pub fn note(&self, msg: &str) {
        let line = format!("[{}] {}", iso_second(self.now_ms()), msg);
        self.deps.fs.print_stdout(&format!("{}\n", line));
        let _ = self
            .deps
            .fs
            .append_file(&self.config.summary_path(), &format!("{}\n", line));
    }

    fn emit_prefixed_line(&self, line: &str) {
        self.deps.fs.print_stdout(&format!("{}\n", line));
        let _ = self
            .deps
            .fs
            .append_file(&self.config.summary_path(), &format!("{}\n", line));
    }

    fn append_summary_raw(&self, text: &str) {
        let _ = self.deps.fs.append_file(&self.config.summary_path(), text);
    }

    pub fn finalize(&mut self, rc: i32) {
        if self.finished {
            return;
        }
        self.note(&format!("并行回测结束 rc={}", rc));
        self.append_summary_raw(&format!("PARALLEL_DONE {} rc={}\n", self.config.tag, rc));
        self.finished = true;
        self.exit_code = Some(rc);
    }

    pub fn fail(&mut self, msg: &str) {
        if self.finished {
            return;
        }
        self.note(&format!("FAIL {}", msg));
        self.append_summary_raw(&format!("PARALLEL_DONE {} rc=1\n", self.config.tag));
        self.finished = true;
        self.exit_code = Some(1);
    }

    /// Gate stage: emits gate notes and on success stores tasks + head.
    pub fn begin_gate_parallel(
        &mut self,
        probe: &dyn VersionProbe,
        db: &dyn ExperimentQuery,
    ) -> bool {
        let ids: Vec<String> = Vec::new();
        self.begin_gate_parallel_with_ids(probe, db, &ids)
    }

    pub fn begin_gate_parallel_with_ids(
        &mut self,
        probe: &dyn VersionProbe,
        db: &dyn ExperimentQuery,
        ids: &[String],
    ) -> bool {
        match gate::run_gate(
            GateMode::Parallel,
            &self.config.ancestor,
            &self.config.expect_pt,
            &self.config.expect_fp,
            ids,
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
                self.tasks = success.tasks;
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
                self.append_summary_raw(&format!("PARALLEL_DONE {} rc=1\n", self.config.tag));
                self.finished = true;
                self.exit_code = Some(1);
                false
            }
        }
    }

    /// Start parallel scheduling: header notes + initial pump.
    pub fn start_parallel_tasks(&mut self) {
        let raw: Vec<RawTask> = self
            .tasks
            .iter()
            .map(|t| RawTask {
                id: t.id.as_str(),
                scope: t.scope.as_str(),
                freezable: t.freezable,
            })
            .collect();
        let planner = Planner::new(&raw, self.config.frozen_mode);
        self.planner = Some(planner);
        self.note(&format!(
            "◆ 并行跑批标签={} | MAX_CONCURRENT={} | FROZEN_MODE={} | 任务 {} 个",
            self.config.tag,
            self.config.max_concurrent,
            match self.config.frozen_mode {
                FrozenMode::Auto => "auto",
                FrozenMode::All => "all",
                FrozenMode::Off => "off",
            },
            self.tasks.len()
        ));
        for t in &self.tasks {
            let suffix = if t.freezable {
                ""
            } else {
                "（不可冻结：cacheEnabled=false）"
            };
            self.note(&format!(
                "  · {} scope={}{} name={}",
                t.id, t.scope, suffix, t.name
            ));
        }
        self.pump();
    }

    fn launch(&mut self, task_index: usize, frozen: bool) {
        let task_id = self.tasks[task_index].id.clone();
        let scope = self.tasks[task_index].scope.clone();
        let out_path = self.config.out_path(&task_id);
        let _ = self.deps.fs.write_file(&out_path, "");
        let env = build_task_env(&self.config.base_env, frozen, self.config.engine);
        let mut cmd = build_engine_command(
            self.config.engine,
            &self.config.node_bin,
            &self.config.richer_bin,
            &task_id,
        );
        let spec = SpawnSpec {
            program: cmd.program.clone(),
            args: cmd.args.clone(),
            cwd: self.config.work_tree.clone(),
            env: env.clone(),
            out_path: out_path.clone(),
        };
        // JS launch(): spawn() returns synchronously, then `note("━━ id 开始…")`
        // runs, then the child's async 'error' event emits `FAIL ... spawn 失败`.
        // Emit the start line before handling any synchronous spawn error so
        // output order matches JS.
        let t0_ms = self.now_ms();
        self.note(&format!(
            "━━ {} 开始（MODE={}，scope={}）",
            task_id,
            if frozen { "frozen 只读快照" } else { "warm 正常预热" },
            scope
        ));
        let spawned = self.deps.spawner.spawn(&spec);
        let handle = match spawned {
            Ok(h) => Ok(h),
            Err(err) => {
                if should_fallback_to_js(self.config.engine, self.config.engine_fallback, &err) {
                    self.note(&format!(
                        "▷ {} ENGINE=rust spawn 级故障，按 ENGINE_FALLBACK=js 回退: {}",
                        task_id, err.message
                    ));
                    let js_cmd = build_engine_command(
                        EngineKind::Js,
                        &self.config.node_bin,
                        &self.config.richer_bin,
                        &task_id,
                    );
                    // Spec §5.4.2: env is inherited identically (ENGINE stays an
                    // ordinary inherited env var, not stripped/rewritten).
                    let js_env = build_task_env(
                        &self.config.base_env,
                        frozen,
                        EngineKind::Js,
                    );
                    cmd = js_cmd;
                    let js_spec = SpawnSpec {
                        program: cmd.program.clone(),
                        args: cmd.args.clone(),
                        cwd: self.config.work_tree.clone(),
                        env: js_env,
                        out_path: out_path.clone(),
                    };
                    self.deps.spawner.spawn(&js_spec).map_err(|e2| e2.message)
                } else {
                    Err(err.message)
                }
            }
        };
        match handle {
            Ok(h) => {
                self.active.push(ActiveTask {
                    task_id: task_id.clone(),
                    planner_index: task_index,
                    frozen,
                    t0_ms,
                    timed_out: false,
                    kill_deadline_ms: None,
                    sigkill_sent: false,
                    handle: h,
                    out_path: out_path.clone(),
                });
            }
            Err(msg) => {
                self.note(&format!("FAIL {} spawn 失败: {}", task_id, msg));
                self.finish_task(task_index, frozen, Some(1), None, false, t0_ms, &out_path);
            }
        }
    }

    fn collect_task_result(
        &self,
        task_id: &str,
        scope: &str,
        frozen: bool,
        code: Option<i32>,
        signal: Option<String>,
        timed_out: bool,
        t0_ms: f64,
        out_path: &str,
    ) -> richer_backtest::task_result::TaskResultOutput {
        let now = self.now_ms();
        let entries = self
            .deps
            .fs
            .read_dir(&self.config.log_dir)
            .unwrap_or_default();
        let prefix = format!("experiment-{}-", task_id);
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
        let input = TaskResultInput {
            task_id: task_id.to_string(),
            scope: scope.to_string(),
            frozen,
            code: code.map(|c| c as i64),
            signal,
            timed_out,
            elapsed_ms: now - t0_ms,
            log_files,
            logs_dir: self.config.log_dir.clone(),
            tag: self.config.tag.clone(),
            out_path: Some(out_path.to_string()),
            timeout_s: self.config.timeout_s,
            expect_pack: self.config.expect_pack.clone(),
            expect_pt: self.config.expect_pt.clone(),
            head,
            now_ms: now,
        };
        collect_task_result(&input)
    }

    fn finish_task(
        &mut self,
        task_index: usize,
        frozen: bool,
        code: Option<i32>,
        signal: Option<String>,
        timed_out: bool,
        t0_ms: f64,
        out_path: &str,
    ) {
        let task_id = self.tasks[task_index].id.clone();
        let scope = self.tasks[task_index].scope.clone();
        let res = self.collect_task_result(
            &task_id,
            &scope,
            frozen,
            code,
            signal,
            timed_out,
            t0_ms,
            out_path,
        );
        for line in &res.note_lines {
            self.emit_prefixed_line(line);
        }
        let _ = self
            .deps
            .fs
            .write_file(&self.config.done_path(&task_id), &res.done_text);
        let trimmed = res.done_text.trim_end_matches(|c| c == '\n' || c == '\r');
        let indented = trimmed.replace('\n', "\n    ");
        self.note(&indented);
        self.append_summary_raw(&res.done_text);
        if let Some(planner) = self.planner.as_mut() {
            let _ = planner.on_finish(task_index, res.ok);
        }
        if !res.ok {
            self.rc = 1;
        } else if let Some(line) = &res.summary_line {
            self.note(&format!("{} 跑批完成（{}）", task_id, line));
        }
        self.pump();
    }

    fn pump(&mut self) {
        if self.finished {
            return;
        }
        if self.pumping {
            self.pump_again = true;
            return;
        }
        self.pumping = true;
        loop {
            self.pump_again = false;
            if self.finished {
                break;
            }
            if self.stopping {
                if self.active.is_empty() {
                    self.pumping = false;
                    self.finalize(1);
                    return;
                }
                break;
            }
            while self.active.len() < self.config.max_concurrent {
                let next = match self.planner.as_mut() {
                    Some(p) => p.next_runnable(),
                    None => None,
                };
                let Some(run) = next else { break };
                if let Some(p) = self.planner.as_mut() {
                    let _ = p.on_start(run.task_index, run.frozen);
                }
                self.launch(run.task_index, run.frozen);
                if self.finished {
                    break;
                }
            }
            let all_done = self
                .planner
                .as_ref()
                .map(|p| p.all_done())
                .unwrap_or(false);
            if all_done && self.active.is_empty() {
                let rc = self.rc;
                self.pumping = false;
                if !self.finished {
                    self.finalize(rc);
                }
                return;
            }
            if self.active.is_empty() && !self.stopping {
                let pending: Vec<String> = self
                    .planner
                    .as_ref()
                    .map(|p| {
                        p.tasks
                            .iter()
                            .filter(|t| t.status == richer_backtest::parallel_plan::TaskStatus::Pending)
                            .map(|t| t.id.clone())
                            .collect()
                    })
                    .unwrap_or_default();
                self.pumping = false;
                self.fail(&format!(
                    "调度器无活跃任务但仍有未完成任务: {}",
                    pending.join(",")
                ));
                return;
            }
            if self.pump_again {
                continue;
            }
            break;
        }
        self.pumping = false;
    }

    /// Poll timeout timers. Returns true if any kill was issued.
    pub fn poll_timers(&mut self, now_ms: f64) -> bool {
        let timeout_ms = self.config.timeout_s * 1000.0;
        let mut killed = false;
        for task in self.active.iter_mut() {
            if !task.timed_out && now_ms - task.t0_ms >= timeout_ms {
                task.timed_out = true;
                task.kill_deadline_ms = Some(now_ms + 10_000.0);
                let _ = task.handle.kill(KillSignal::SigTerm);
                killed = true;
            } else if task.timed_out
                && !task.sigkill_sent
                && task.kill_deadline_ms.map(|d| now_ms >= d).unwrap_or(false)
            {
                let _ = task.handle.kill(KillSignal::SigKill);
                task.sigkill_sent = true;
                killed = true;
            }
        }
        killed
    }

    pub fn on_child_exit(&mut self, task_id: &str, exit: ChildExit, now_ms: f64) {
        let Some(pos) = self.active.iter().position(|a| a.task_id == task_id) else {
            return;
        };
        let task = self.active.remove(pos);
        let _ = now_ms;
        let t0 = task.t0_ms;
        self.finish_task(
            task.planner_index,
            task.frozen,
            exit.code,
            exit.signal,
            task.timed_out,
            t0,
            &task.out_path,
        );
    }

    /// Drive one polling cycle: timers -> child exits -> pump.
    pub fn step(&mut self, now_ms: f64) {
        self.poll_timers(now_ms);
        let mut exited: Vec<(String, ChildExit)> = Vec::new();
        for task in self.active.iter_mut() {
            match task.handle.try_wait() {
                Ok(Some(exit)) => exited.push((task.task_id.clone(), exit)),
                Ok(None) => {}
                Err(_) => {}
            }
        }
        for (id, exit) in exited {
            self.on_child_exit(&id, exit, now_ms);
        }
        if !self.finished && !self.stopping {
            self.pump();
        }
    }

    pub fn on_signal(&mut self, signal: &str, _now_ms: f64) {
        if self.stopping || self.finished {
            return;
        }
        self.stopping = true;
        self.note(&format!(
            "收到 {}：停止派发新任务，终止 {} 个在跑任务",
            signal,
            self.active.len()
        ));
        for task in self.active.iter_mut() {
            let _ = task.handle.kill(KillSignal::SigTerm);
        }
        if self.active.is_empty() {
            self.finalize(1);
        }
    }

    /// Poll the injected signal source and dispatch delivered signals. Second
    /// signals while stopping are ignored (JS parity, no SIGKILL escalation).
    pub fn poll_signal(&mut self, signal: &dyn crate::runner::traits::Signal, now_ms: f64) {
        while let Some(sig) = signal.try_recv() {
            self.on_signal(&sig, now_ms);
        }
    }

    /// Drive one cycle including injected signal polling.
    pub fn step_with_signal(
        &mut self,
        now_ms: f64,
        signal: &dyn crate::runner::traits::Signal,
    ) {
        self.poll_signal(signal, now_ms);
        self.step(now_ms);
    }

    pub fn is_finished(&self) -> bool {
        self.finished
    }

    pub fn active_count(&self) -> usize {
        self.active.len()
    }
}
