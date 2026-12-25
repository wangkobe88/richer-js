//! File logger mirroring `src/services/logger.js` line format and console echo
//! quirk (tick-cache-writebuffer-stats.md §5.4.3 #4).
//!
//! Line format: `[ISO-Z-ms] [LEVEL][module][expId] message[ | json]`.
//! File: `logs/experiment-<expId>-<UTC YYYY-MM-DD>.log` (append UTF-8).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use richer_backtest::logging::{LogLevel, Logger as BacktestLogger};
use richer_backtest::time_iso;

pub trait LogOutput: Send + Sync {
    fn ensure_dir(&self, dir: &str) -> Result<(), String>;
    fn append_log(&self, path: &str, content: &str) -> Result<(), String>;
    fn print_stdout(&self, text: &str);
    fn print_stderr(&self, text: &str);
    /// `_consoleEchoDisabledFor`: true when stdout or stderr is redirected to
    /// the exact same inode as the target log file.
    fn same_inode_as_stdio(&self, path: &str) -> bool;
}

pub trait LogClock: Send + Sync {
    fn now_ms(&self) -> i64;
}

fn level_weight(level: &str) -> u8 {
    match level.to_ascii_uppercase().as_str() {
        "DEBUG" => 10,
        "INFO" => 20,
        "WARN" => 30,
        "ERROR" => 40,
        _ => 0,
    }
}

pub enum LogClockRef<'a> {
    Borrowed(&'a dyn LogClock),
    Owned(Arc<dyn LogClock>),
}

impl LogClockRef<'_> {
    fn get(&self) -> &dyn LogClock {
        match self {
            LogClockRef::Borrowed(c) => *c,
            LogClockRef::Owned(c) => &**c,
        }
    }
}

pub enum LogOutputRef<'a> {
    Borrowed(&'a dyn LogOutput),
    Owned(Arc<dyn LogOutput>),
}

impl LogOutputRef<'_> {
    fn get(&self) -> &dyn LogOutput {
        match self {
            LogOutputRef::Borrowed(o) => *o,
            LogOutputRef::Owned(o) => &**o,
        }
    }
}

pub struct FileLogger<'a> {
    pub dir: String,
    pub experiment_id: String,
    clock: LogClockRef<'a>,
    output: LogOutputRef<'a>,
    min_level: Option<u8>,
    echo_cache: Mutex<HashMap<String, bool>>,
}

impl<'a> FileLogger<'a> {
    /// Mirrors JS `Logger` constructor: `experimentId = config.experimentId || 'main'`
    /// (empty id falls back to `'main'`) and `ensureLogDirectory()` throws on
    /// `mkdirSync` failure (propagated as `Err`).
    pub fn new(
        dir: impl Into<String>,
        experiment_id: impl Into<String>,
        clock: &'a dyn LogClock,
        output: &'a dyn LogOutput,
    ) -> Result<FileLogger<'a>, String> {
        let dir = dir.into();
        output.ensure_dir(&dir)?;
        let experiment_id = experiment_id.into();
        let experiment_id = if experiment_id.is_empty() {
            "main".to_string()
        } else {
            experiment_id
        };
        Ok(FileLogger {
            dir,
            experiment_id,
            clock: LogClockRef::Borrowed(clock),
            output: LogOutputRef::Borrowed(output),
            min_level: None,
            echo_cache: Mutex::new(HashMap::new()),
        })
    }

    /// Owned-dependency constructor (`FileLogger<'static>`, usable behind Arc
    /// for the production backtest engine which stores `Arc<dyn Logger>`).
    pub fn new_owned(
        dir: impl Into<String>,
        experiment_id: impl Into<String>,
        clock: Arc<dyn LogClock>,
        output: Arc<dyn LogOutput>,
    ) -> Result<FileLogger<'static>, String> {
        let dir = dir.into();
        output.ensure_dir(&dir)?;
        let experiment_id = experiment_id.into();
        let experiment_id = if experiment_id.is_empty() {
            "main".to_string()
        } else {
            experiment_id
        };
        Ok(FileLogger {
            dir,
            experiment_id,
            clock: LogClockRef::Owned(clock),
            output: LogOutputRef::Owned(output),
            min_level: None,
            echo_cache: Mutex::new(HashMap::new()),
        })
    }

    pub fn with_min_level(mut self, level: Option<&str>) -> Self {
        self.min_level = level.filter(|s| !s.is_empty()).and_then(|s| {
            let w = level_weight(s);
            if w == 0 {
                None
            } else {
                Some(w)
            }
        });
        self
    }

    pub fn log_path_for(&self, experiment_id: &str, now_ms: i64) -> String {
        let iso = time_iso::to_iso_string(now_ms as f64)
            .unwrap_or_else(|_| "1970-01-01T00:00:00.000Z".to_string());
        let date: String = iso.chars().take(10).collect();
        format!(
            "{}/experiment-{}-{}.log",
            self.dir.trim_end_matches('/'),
            experiment_id,
            date
        )
    }

    fn echo_disabled(&self, path: &str) -> bool {
        if let Ok(cache) = self.echo_cache.lock() {
            if let Some(v) = cache.get(path) {
                return *v;
            }
        }
        let disabled = self.output.get().same_inode_as_stdio(path);
        if let Ok(mut cache) = self.echo_cache.lock() {
            cache.insert(path.to_string(), disabled);
        }
        disabled
    }

    /// Full JS `Logger.log(level, experimentId, module, message, data)` shape.
    pub fn log_line(
        &self,
        level: &str,
        experiment_id: Option<&str>,
        module: &str,
        message: &str,
        data_json: Option<&str>,
    ) {
        let lvl = level.to_ascii_uppercase();
        if let Some(min) = self.min_level {
            if level_weight(&lvl) < min {
                return;
            }
        }
        let exp = match experiment_id {
            Some(e) if !e.is_empty() => e,
            _ => self.experiment_id.as_str(),
        };
        let now_ms = self.clock.get().now_ms();
        let timestamp = time_iso::to_iso_string(now_ms as f64)
            .unwrap_or_else(|_| "1970-01-01T00:00:00.000Z".to_string());
        let module_info = if module.is_empty() {
            String::new()
        } else {
            format!("[{}]", module)
        };
        let exp_info = if exp.is_empty() {
            String::new()
        } else {
            format!("[{}]", exp)
        };
        let data_str = match data_json {
            Some(d) if !d.is_empty() && d != "null" => format!(" | {}", d),
            _ => String::new(),
        };
        let line = format!(
            "[{}] [{}]{}{} {}{}",
            timestamp, lvl, module_info, exp_info, message, data_str
        );
        let path = self.log_path_for(exp, now_ms);
        let output = self.output.get();
        if let Err(e) = output.append_log(&path, &format!("{}\n", line)) {
            output.print_stderr(&format!("Failed to write log: {}\n", e));
        }
        if self.echo_disabled(&path) {
            return;
        }
        match lvl.as_str() {
            "ERROR" | "WARN" => output.print_stderr(&format!("{}\n", line)),
            _ => output.print_stdout(&format!("{}\n", line)),
        }
    }

    pub fn info(&self, exp: Option<&str>, module: &str, msg: &str) {
        self.log_line("INFO", exp, module, msg, None);
    }
    pub fn warn(&self, exp: Option<&str>, module: &str, msg: &str) {
        self.log_line("WARN", exp, module, msg, None);
    }
    pub fn error(&self, exp: Option<&str>, module: &str, msg: &str) {
        self.log_line("ERROR", exp, module, msg, None);
    }
    pub fn debug(&self, exp: Option<&str>, module: &str, msg: &str) {
        self.log_line("DEBUG", exp, module, msg, None);
    }
}

impl<'a> BacktestLogger for FileLogger<'a> {
    fn log(&self, level: LogLevel, experiment_id: Option<&str>, tag: &str, msg: &str) {
        self.log_line(level.label(), experiment_id, tag, msg, None);
    }
}

pub struct SystemLogClock;

impl LogClock for SystemLogClock {
    fn now_ms(&self) -> i64 {
        richer_core::Clock::now_ms(&richer_core::SystemClock) as i64
    }
}

pub struct StdLogOutput;

impl LogOutput for StdLogOutput {
    fn ensure_dir(&self, dir: &str) -> Result<(), String> {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())
    }

    fn append_log(&self, path: &str, content: &str) -> Result<(), String> {
        use std::io::Write;
        let mut f = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .map_err(|e| e.to_string())?;
        f.write_all(content.as_bytes()).map_err(|e| e.to_string())
    }

    fn print_stdout(&self, text: &str) {
        print!("{}", text);
    }

    fn print_stderr(&self, text: &str) {
        eprint!("{}", text);
    }

    fn same_inode_as_stdio(&self, path: &str) -> bool {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let Ok(file_meta) = std::fs::metadata(path) else {
                return false;
            };
            for fd_path in ["/dev/fd/1", "/dev/fd/2"] {
                if let Ok(fd_meta) = std::fs::metadata(fd_path) {
                    if fd_meta.dev() == file_meta.dev() && fd_meta.ino() == file_meta.ino() {
                        return true;
                    }
                }
            }
            false
        }
        #[cfg(not(unix))]
        {
            let _ = path;
            false
        }
    }
}
