//! Pure parallel backtest scheduling (`scripts/lib/backtest-parallel-plan.cjs`,
//! spec §5.1 R1): scope derivation + warm/frozen planner state machine.

use crate::js_json::JsonValue;
use crate::time_iso;

/// `windowScopeKey(startMs, endMs)` — identical to engine cache scope key.
pub fn window_scope_key(start_ms: f64, end_ms: f64) -> Result<String, String> {
    time_iso::window_scope_key(start_ms, end_ms)
}

#[derive(Debug, Clone, PartialEq)]
pub struct TaskScope {
    pub scope: String,
    pub freezable: bool,
}

/// `computeTaskScope(experimentId, config)`:
/// sourceExperimentId > caseCollectionId > valid window > `exp:<id>`.
/// NOTE: planner scopes (`src:`/`case:`/`exp:`) are grouping keys, NOT engine
/// cache directory names (only `win-...` is identical).
pub fn compute_task_scope(experiment_id: &str, config: Option<&JsonValue>) -> TaskScope {
    let bt = config.and_then(|c| c.get("backtest"));
    let freezable = !matches!(bt.and_then(|b| b.get("cacheEnabled")), Some(JsonValue::Bool(false)));
    if let Some(b) = bt {
        if let Some(src) = b.get("sourceExperimentId") {
            if src.truthy() {
                return TaskScope {
                    scope: format!("src:{}", src.js_to_string()),
                    freezable,
                };
            }
        }
        if let Some(case) = b.get("caseCollectionId") {
            if case.truthy() {
                return TaskScope {
                    scope: format!("case:{}", case.js_to_string().to_lowercase()),
                    freezable,
                };
            }
        }
        let start_v = b.get("startTime");
        let end_v = b.get("endTime");
        let both_truthy = start_v.map(|v| v.truthy()).unwrap_or(false)
            && end_v.map(|v| v.truthy()).unwrap_or(false);
        if both_truthy {
            let s = time_iso::js_date_value_ms(start_v);
            let e = time_iso::js_date_value_ms(end_v);
            if s.is_finite() && e.is_finite() {
                if let Ok(scope) = window_scope_key(s, e) {
                    return TaskScope { scope, freezable };
                }
            }
        }
    }
    TaskScope {
        scope: format!("exp:{}", experiment_id),
        freezable,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FrozenMode {
    Auto,
    All,
    Off,
}

impl FrozenMode {
    pub fn parse(mode: &str) -> Result<FrozenMode, String> {
        match mode {
            "auto" => Ok(FrozenMode::Auto),
            "all" => Ok(FrozenMode::All),
            "off" => Ok(FrozenMode::Off),
            other => Err(format!("未知 FROZEN_MODE: {}", other)),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskStatus {
    Pending,
    Running,
    Done,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PlannerTask {
    pub id: String,
    pub scope: String,
    pub freezable: bool,
    pub index: usize,
    pub status: TaskStatus,
    pub frozen: Option<bool>,
    pub ok: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ScopeState {
    pub snapshot_ready: bool,
    pub normal_running: bool,
    pub frozen_running: usize,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Runnable {
    pub task_index: usize,
    pub frozen: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RawTask<'a> {
    pub id: &'a str,
    pub scope: &'a str,
    pub freezable: bool,
}

pub struct Planner {
    pub mode: FrozenMode,
    pub tasks: Vec<PlannerTask>,
    pub scope_states: Vec<(String, ScopeState)>,
}

impl Planner {
    pub fn new(raw_tasks: &[RawTask], mode: FrozenMode) -> Planner {
        let tasks = raw_tasks
            .iter()
            .enumerate()
            .map(|(i, t)| PlannerTask {
                id: t.id.to_string(),
                scope: t.scope.to_string(),
                freezable: t.freezable,
                index: i,
                status: TaskStatus::Pending,
                frozen: None,
                ok: None,
            })
            .collect();
        Planner {
            mode,
            tasks,
            scope_states: Vec::new(),
        }
    }

    pub fn from_owned_tasks(raw_tasks: Vec<PlannerTask>, mode: FrozenMode) -> Planner {
        let tasks = raw_tasks
            .into_iter()
            .enumerate()
            .map(|(i, mut t)| {
                t.index = i;
                t
            })
            .collect();
        Planner {
            mode,
            tasks,
            scope_states: Vec::new(),
        }
    }

    fn state_for(&mut self, scope: &str) -> ScopeState {
        if let Some((_, st)) = self.scope_states.iter().find(|(s, _)| s == scope) {
            *st
        } else {
            self.scope_states
                .push((scope.to_string(), ScopeState::default()));
            ScopeState::default()
        }
    }

    fn state_index(&mut self, scope: &str) -> usize {
        if let Some(idx) = self.scope_states.iter().position(|(s, _)| s == scope) {
            idx
        } else {
            self.scope_states
                .push((scope.to_string(), ScopeState::default()));
            self.scope_states.len() - 1
        }
    }

    pub fn scope_state(&self, scope: &str) -> Option<ScopeState> {
        self.scope_states
            .iter()
            .find(|(s, _)| s == scope)
            .map(|(_, st)| *st)
    }

    pub fn next_runnable(&mut self) -> Option<Runnable> {
        let n = self.tasks.len();
        for i in 0..n {
            if self.tasks[i].status != TaskStatus::Pending {
                continue;
            }
            let scope = self.tasks[i].scope.clone();
            let _ = self.state_for(&scope);
            let si = self.state_index(&scope);
            let ss = self.scope_states[si].1;
            match self.mode {
                FrozenMode::All => {
                    if self.tasks[i].freezable {
                        return Some(Runnable {
                            task_index: i,
                            frozen: true,
                        });
                    }
                    if !ss.normal_running && ss.frozen_running == 0 {
                        return Some(Runnable {
                            task_index: i,
                            frozen: false,
                        });
                    }
                }
                FrozenMode::Off => {
                    if !ss.normal_running && ss.frozen_running == 0 {
                        return Some(Runnable {
                            task_index: i,
                            frozen: false,
                        });
                    }
                }
                FrozenMode::Auto => {
                    if self.tasks[i].freezable && ss.snapshot_ready && !ss.normal_running {
                        return Some(Runnable {
                            task_index: i,
                            frozen: true,
                        });
                    }
                    if !ss.normal_running && ss.frozen_running == 0 {
                        return Some(Runnable {
                            task_index: i,
                            frozen: false,
                        });
                    }
                }
            }
        }
        None
    }

    pub fn on_start(&mut self, task_index: usize, frozen: bool) -> Result<(), String> {
        let task = self
            .tasks
            .get(task_index)
            .ok_or_else(|| format!("任务不存在: {}", task_index))?;
        if task.status != TaskStatus::Pending {
            return Err(format!("onStart 非 pending 任务: {}", task.id));
        }
        let scope = task.scope.clone();
        let task = &mut self.tasks[task_index];
        task.status = TaskStatus::Running;
        task.frozen = Some(frozen);
        let si = self.state_index(&scope);
        if frozen {
            self.scope_states[si].1.frozen_running += 1;
        } else {
            self.scope_states[si].1.normal_running = true;
            self.scope_states[si].1.snapshot_ready = false;
        }
        Ok(())
    }

    pub fn on_finish(&mut self, task_index: usize, ok: bool) -> Result<(), String> {
        let (status, id, scope, frozen) = {
            let task = self
                .tasks
                .get(task_index)
                .ok_or_else(|| format!("任务不存在: {}", task_index))?;
            (
                task.status,
                task.id.clone(),
                task.scope.clone(),
                task.frozen.unwrap_or(false),
            )
        };
        if status != TaskStatus::Running {
            return Err(format!("onFinish 非 running 任务: {}", id));
        }
        self.tasks[task_index].status = TaskStatus::Done;
        self.tasks[task_index].ok = Some(ok);
        let si = self.state_index(&scope);
        if frozen {
            let cur = self.scope_states[si].1.frozen_running;
            if cur == 0 {
                return Err("frozenRunning 计数异常".to_string());
            }
            self.scope_states[si].1.frozen_running = cur - 1;
            if !ok {
                self.scope_states[si].1.snapshot_ready = false;
            }
        } else {
            self.scope_states[si].1.normal_running = false;
            self.scope_states[si].1.snapshot_ready = ok;
        }
        Ok(())
    }

    pub fn all_done(&self) -> bool {
        self.tasks.iter().all(|t| t.status == TaskStatus::Done)
    }

    pub fn active_count(&self) -> usize {
        self.tasks
            .iter()
            .filter(|t| t.status == TaskStatus::Running)
            .count()
    }
}
