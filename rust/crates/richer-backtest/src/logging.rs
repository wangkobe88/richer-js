//! Minimal logger abstraction matching the JS engine Logger call shape
//! `(experimentId, tag, msg)` at four levels.

use std::sync::Mutex;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogLevel {
    Debug,
    Info,
    Warn,
    Error,
}

impl LogLevel {
    pub fn label(self) -> &'static str {
        match self {
            LogLevel::Debug => "DEBUG",
            LogLevel::Info => "INFO",
            LogLevel::Warn => "WARN",
            LogLevel::Error => "ERROR",
        }
    }
}

pub trait Logger: Send + Sync {
    fn log(&self, level: LogLevel, experiment_id: Option<&str>, tag: &str, msg: &str);
}

/// Drops all log lines.
pub struct NullLogger;

impl Logger for NullLogger {
    fn log(&self, _level: LogLevel, _experiment_id: Option<&str>, _tag: &str, _msg: &str) {}
}

pub type LogEntry = (LogLevel, Option<String>, String, String);

/// Captures log lines `(level, experiment_id, tag, msg)` for deterministic tests.
#[derive(Default)]
pub struct RecordingLogger {
    entries: Mutex<Vec<LogEntry>>,
}

impl RecordingLogger {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn entries(&self) -> Vec<LogEntry> {
        self.entries.lock().map(|g| g.clone()).unwrap_or_default()
    }

    pub fn lines(&self) -> Vec<(LogLevel, String)> {
        self.entries()
            .into_iter()
            .map(|(lvl, _, tag, msg)| (lvl, format!("[{}][{}] {}", lvl.label(), tag, msg)))
            .collect()
    }

    pub fn messages(&self) -> Vec<(LogLevel, String)> {
        self.entries()
            .into_iter()
            .map(|(lvl, _, _, msg)| (lvl, msg))
            .collect()
    }
}

impl Logger for RecordingLogger {
    fn log(&self, level: LogLevel, experiment_id: Option<&str>, tag: &str, msg: &str) {
        if let Ok(mut g) = self.entries.lock() {
            g.push((
                level,
                experiment_id.map(|s| s.to_string()),
                tag.to_string(),
                msg.to_string(),
            ));
        }
    }
}
