//! Logging injection surface + production stdout/file logger.

use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use crate::time_fmt::{iso_now, WebClock};

pub trait Log: Send + Sync {
    fn info(&self, component: &str, message: &str);
    fn error(&self, component: &str, message: &str);
    /// Non-fatal warning (JS `console.warn` counterpart).
    fn warn(&self, component: &str, message: &str) {
        self.info(component, message);
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogRecord {
    pub level: &'static str,
    pub component: String,
    pub message: String,
}

/// Test logger capturing every call (zero I/O).
#[derive(Default)]
pub struct MemoryLogger {
    records: Mutex<Vec<LogRecord>>,
}

impl MemoryLogger {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn records(&self) -> Vec<LogRecord> {
        match self.records.lock() {
            Ok(guard) => guard.clone(),
            Err(poisoned) => poisoned.into_inner().clone(),
        }
    }

    pub fn clear(&self) {
        match self.records.lock() {
            Ok(mut guard) => guard.clear(),
            Err(poisoned) => poisoned.into_inner().clear(),
        }
    }

    fn push(&self, level: &'static str, component: &str, message: &str) {
        let record = LogRecord {
            level,
            component: component.to_string(),
            message: message.to_string(),
        };
        match self.records.lock() {
            Ok(mut guard) => guard.push(record),
            Err(poisoned) => poisoned.into_inner().push(record),
        }
    }
}

impl Log for MemoryLogger {
    fn info(&self, component: &str, message: &str) {
        self.push("INFO", component, message);
    }

    fn error(&self, component: &str, message: &str) {
        self.push("ERROR", component, message);
    }

    fn warn(&self, component: &str, message: &str) {
        self.push("WARN", component, message);
    }
}

/// Production logger mirroring `Logger({dir:'./logs', experimentId:'web-server'})`:
/// creates the logs directory and appends `experiment-web-server-<YYYY-MM-DD>.log`
/// plus a stdout echo. Timestamp comes from the injected Clock (never system time).
pub struct StdLogger {
    dir: PathBuf,
    clock: Arc<dyn WebClock>,
}

impl StdLogger {
    pub fn new(dir: impl Into<PathBuf>, clock: Arc<dyn WebClock>) -> Result<Self, String> {
        let dir = dir.into();
        std::fs::create_dir_all(&dir)
            .map_err(|err| format!("创建日志目录失败 {}: {}", dir.display(), err))?;
        Ok(Self { dir, clock })
    }

    pub fn log_dir(&self) -> &Path {
        &self.dir
    }

    fn write(&self, level: &'static str, component: &str, message: &str) {
        let stamp = match iso_now(self.clock.as_ref()) {
            Ok(s) => s,
            Err(_) => "Invalid Date".to_string(),
        };
        let date: String = stamp.chars().take(10).collect();
        let file_name = format!("experiment-web-server-{date}.log");
        let path = self.dir.join(file_name);
        let line = format!("[{stamp}] [{level}][{component}][web-server] {message}\n");
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
            let _ = file.write_all(line.as_bytes());
        }
        if level == "ERROR" {
            eprint!("{line}");
        } else {
            print!("{line}");
        }
    }
}

impl Log for StdLogger {
    fn info(&self, component: &str, message: &str) {
        self.write("INFO", component, message);
    }

    fn error(&self, component: &str, message: &str) {
        self.write("ERROR", component, message);
    }

    fn warn(&self, component: &str, message: &str) {
        self.write("WARN", component, message);
    }
}
