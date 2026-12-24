//! Filesystem injection surface for templates / static assets / rosters / sets.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FsError {
    NotFound,
    Io(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FsKind {
    File,
    Dir,
    NotFound,
    Error(String),
}

pub trait WebFs: Send + Sync {
    fn read(&self, path: &Path) -> Result<Vec<u8>, FsError>;
    fn kind(&self, path: &Path) -> FsKind;
}

#[derive(Debug, Clone, Copy, Default)]
pub struct RealFs;

impl WebFs for RealFs {
    fn read(&self, path: &Path) -> Result<Vec<u8>, FsError> {
        match std::fs::read(path) {
            Ok(bytes) => Ok(bytes),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Err(FsError::NotFound),
            Err(err) => Err(FsError::Io(err.to_string())),
        }
    }

    fn kind(&self, path: &Path) -> FsKind {
        match std::fs::metadata(path) {
            Ok(meta) => {
                if meta.is_dir() {
                    FsKind::Dir
                } else {
                    FsKind::File
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => FsKind::NotFound,
            Err(err) => FsKind::Error(err.to_string()),
        }
    }
}

/// In-memory filesystem for zero-DB / temp-root tests.
#[derive(Debug, Clone, Default)]
pub struct MemoryFs {
    files: BTreeMap<PathBuf, Vec<u8>>,
    dirs: BTreeSet<PathBuf>,
}

impl MemoryFs {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_file(mut self, path: impl Into<PathBuf>, data: impl Into<Vec<u8>>) -> Self {
        self.files.insert(path.into(), data.into());
        self
    }

    pub fn with_dir(mut self, path: impl Into<PathBuf>) -> Self {
        self.dirs.insert(path.into());
        self
    }

    pub fn insert_dir(&mut self, path: impl Into<PathBuf>) {
        self.dirs.insert(path.into());
    }

    pub fn insert_file(&mut self, path: impl Into<PathBuf>, data: impl Into<Vec<u8>>) {
        self.files.insert(path.into(), data.into());
    }
}

impl WebFs for MemoryFs {
    fn read(&self, path: &Path) -> Result<Vec<u8>, FsError> {
        match self.files.get(path) {
            Some(data) => Ok(data.clone()),
            None => Err(FsError::NotFound),
        }
    }

    fn kind(&self, path: &Path) -> FsKind {
        if self.files.contains_key(path) {
            FsKind::File
        } else if self.dirs.contains(path)
            || self
                .files
                .keys()
                .any(|p| p.starts_with(path) && p != path)
        {
            FsKind::Dir
        } else {
            FsKind::NotFound
        }
    }
}

/// Repository-relative roots used by static/template/roster handlers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WebRoots {
    pub repo_root: PathBuf,
    pub static_root: PathBuf,
    pub template_root: PathBuf,
}

impl WebRoots {
    pub fn from_repo_root(repo_root: impl Into<PathBuf>) -> Self {
        let repo_root = repo_root.into();
        let static_root = repo_root.join("src").join("web").join("static");
        let template_root = repo_root.join("src").join("web").join("templates");
        Self {
            repo_root,
            static_root,
            template_root,
        }
    }

    pub fn default_repo_root() -> Self {
        Self::from_repo_root(crate::config::default_repo_root())
    }
}
