//! TickCache atomic file layer: tmp+rename, gzip JSONL streaming read/write,
//! delta plain JSONL, meta, sidecar JSON, cleanup.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use crate::gzip;
use crate::js_json::{self, JsonValue};

use super::codec::{self, TickCacheError, TickRow};

pub fn ensure_dir(dir: &Path) -> Result<(), TickCacheError> {
    if !dir.exists() {
        fs::create_dir_all(dir).map_err(|e| TickCacheError(format!("mkdir {}: {}", dir.display(), e)))?;
    }
    Ok(())
}

pub fn tmp_path(final_path: &Path) -> PathBuf {
    let pid = std::process::id();
    let mut s = final_path.as_os_str().to_os_string();
    s.push(format!(".{}.tmp", pid));
    PathBuf::from(s)
}

/// Read and validate `<scope>/<platform>.meta.json`; any error/invalid -> None.
pub fn read_meta(path: &Path, columns_tag: Option<&str>) -> Option<codec::TickCacheMeta> {
    let text = fs::read_to_string(path).ok()?;
    codec::read_meta_str(&text, columns_tag)
}

/// `_writeMetaAtomic`: tmp + rename; matches JS quirk (no tmp cleanup on error).
pub fn write_meta_atomic(meta_path: &Path, meta: &JsonValue) -> Result<(), TickCacheError> {
    let tmp = tmp_path(meta_path);
    let text = meta.stringify();
    fs::write(&tmp, text.as_bytes())
        .map_err(|e| TickCacheError(format!("write meta tmp {}: {}", tmp.display(), e)))?;
    fs::rename(&tmp, meta_path).map_err(|e| {
        TickCacheError(format!(
            "rename meta {} -> {}: {}",
            tmp.display(),
            meta_path.display(),
            e
        ))
    })
}

/// `_writeDeltaAtomic`: plain JSONL (empty file for 0 parts), tmp+rename,
/// cleanup tmp + rethrow on failure; returns final file byte size.
pub fn write_delta_atomic(delta_path: &Path, parts: &[String]) -> Result<u64, TickCacheError> {
    if let Some(parent) = delta_path.parent() {
        ensure_dir(parent)?;
    }
    let tmp = tmp_path(delta_path);
    let mut content = String::new();
    if !parts.is_empty() {
        content.push_str(&parts.join("\n"));
        content.push('\n');
    }
    let result = (|| -> Result<u64, TickCacheError> {
        fs::write(&tmp, content.as_bytes())
            .map_err(|e| TickCacheError(format!("write delta tmp {}: {}", tmp.display(), e)))?;
        fs::rename(&tmp, delta_path).map_err(|e| {
            TickCacheError(format!(
                "rename delta {} -> {}: {}",
                tmp.display(),
                delta_path.display(),
                e
            ))
        })?;
        let size = fs::metadata(delta_path)
            .map_err(|e| TickCacheError(format!("stat delta {}: {}", delta_path.display(), e)))?
            .len();
        Ok(size)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

pub struct WriteSortedResult {
    pub rows: usize,
    pub max_id: f64,
}

/// `_writeSorted`: sort rows by JS id, validate, stream-write gzip tmp, rename,
/// write meta, remove delta sidecar. On failure removes tmp and propagates.
#[allow(clippy::too_many_arguments)]
pub fn write_sorted(
    data_path: &Path,
    meta_path: &Path,
    rows: &mut Vec<TickRow>,
    addresses: Option<&[String]>,
    columns_tag: Option<&str>,
    delta_path: Option<&Path>,
    saved_at: &str,
) -> Result<WriteSortedResult, TickCacheError> {
    if let Some(parent) = data_path.parent() {
        ensure_dir(parent)?;
    }
    let tmp = tmp_path(data_path);
    let result = (|| -> Result<WriteSortedResult, TickCacheError> {
        // JS sorts in place before validating each row (TC-OQ-5).
        codec::sort_rows_by_id_js(rows);
        let mut max_id = 0.0f64;
        for row in rows.iter() {
            let id = codec::validate_row_id(row)?;
            if id > max_id {
                max_id = id;
            }
        }
        let payload = codec::build_jsonl_payload(rows);
        let gz = gzip::gzip(&payload);
        let size = gz.len();
        fs::write(&tmp, &gz)
            .map_err(|e| TickCacheError(format!("write base tmp {}: {}", tmp.display(), e)))?;
        fs::rename(&tmp, data_path).map_err(|e| {
            TickCacheError(format!(
                "rename base {} -> {}: {}",
                tmp.display(),
                data_path.display(),
                e
            ))
        })?;
        let n = rows.len();
        let meta = codec::meta_base_json(
            max_id,
            n as f64,
            size as f64,
            saved_at,
            addresses.map(|a| a.len()),
            columns_tag,
        );
        write_meta_atomic(meta_path, &meta)?;
        if let Some(dp) = delta_path {
            let _ = fs::remove_file(dp);
        }
        Ok(WriteSortedResult {
            rows: n,
            max_id,
        })
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

/// `_streamRead`: gzip (unless `plain`) JSONL reader; skips empty lines; stops
/// at `max_rows` without parsing trailing lines; propagates gzip/JSON errors.
pub fn stream_read(
    file: &Path,
    plain: bool,
    max_rows: Option<f64>,
) -> Result<Vec<TickRow>, TickCacheError> {
    let bytes = fs::read(file)
        .map_err(|e| TickCacheError(format!("read {}: {}", file.display(), e)))?;
    let payload = if plain {
        bytes
    } else {
        gzip::gunzip(&bytes).map_err(|e| TickCacheError(e.0))?
    };
    let text = String::from_utf8(payload)
        .map_err(|e| TickCacheError(format!("invalid UTF-8 in {}: {}", file.display(), e)))?;
    let mut rows = Vec::new();
    let mut n = 0usize;
    for raw_line in text.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if line.is_empty() {
            continue;
        }
        if let Some(mr) = max_rows {
            if n as f64 >= mr {
                break;
            }
        }
        let parsed = js_json::parse_json(line).map_err(TickCacheError::new)?;
        let row = TickRow::from_parsed_parts(line.to_string(), &parsed);
        rows.push(row);
        n += 1;
        if let Some(mr) = max_rows {
            if n as f64 >= mr {
                break;
            }
        }
    }
    Ok(rows)
}

/// `_readBaseAndDelta`: full base gzip + delta plain up to meta.deltaRows.
/// If delta reads fewer rows than declared -> `delta 行数不足` error.
pub fn read_base_and_delta(
    data_path: &Path,
    delta_path: &Path,
    delta_rows: f64,
) -> Result<(Vec<TickRow>, Vec<TickRow>), TickCacheError> {
    let base = stream_read(data_path, false, None)?;
    let mut delta = Vec::new();
    if delta_rows > 0.0 {
        delta = stream_read(delta_path, true, Some(delta_rows))?;
        if (delta.len() as f64) < delta_rows {
            return Err(TickCacheError(format!(
                "delta 行数不足（实际 {} < meta {}）",
                delta.len(),
                crate::js_json::json_number_display(delta_rows)
            )));
        }
    }
    Ok((base, delta))
}

/// `_dropCache`: remove data/meta/delta ignoring errors.
pub fn drop_cache(data_path: &Path, meta_path: &Path, delta_path: &Path) {
    let _ = fs::remove_file(data_path);
    let _ = fs::remove_file(meta_path);
    let _ = fs::remove_file(delta_path);
}

/// `readMetaJson`: ENOENT -> None; other read errors propagate; corrupt JSON
/// -> `装载元数据缓存损坏（path）: msg`.
pub fn read_meta_json(cache_dir: &Path, scope: &str, filename: &str) -> Result<Option<JsonValue>, TickCacheError> {
    let p = cache_dir.join(scope).join(filename);
    let text = match fs::read_to_string(&p) {
        Ok(t) => t,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(TickCacheError(format!("read {}: {}", p.display(), e))),
    };
    js_json::parse_json(&text)
        .map(Some)
        .map_err(|e| TickCacheError(format!("装载元数据缓存损坏（{}）: {}", p.display(), e)))
}

/// `writeMetaJson`: ensure dir, tmp+rename, cleanup tmp on failure, returns path.
pub fn write_meta_json(
    cache_dir: &Path,
    scope: &str,
    filename: &str,
    obj: &JsonValue,
) -> Result<PathBuf, TickCacheError> {
    let dir = cache_dir.join(scope);
    ensure_dir(&dir)?;
    let final_path = dir.join(filename);
    let tmp = tmp_path(&final_path);
    let result = (|| -> Result<(), TickCacheError> {
        fs::write(&tmp, obj.stringify().as_bytes())
            .map_err(|e| TickCacheError(format!("write {}: {}", tmp.display(), e)))?;
        fs::rename(&tmp, &final_path).map_err(|e| {
            TickCacheError(format!(
                "rename {} -> {}: {}",
                tmp.display(),
                final_path.display(),
                e
            ))
        })
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result.map(|_| final_path)
}

/// `has(sourceExperimentId, platform)`: base file existence only.
pub fn has_base(cache_dir: &Path, scope: &str, platform: &str) -> bool {
    cache_dir
        .join(scope)
        .join(format!("{}.jsonl.gz", platform))
        .exists()
}

/// `clear(scope, platform?)`: platform given -> three artifacts; else whole dir.
pub fn clear(cache_dir: &Path, scope: &str, platform: Option<&str>) {
    if let Some(p) = platform {
        let dir = cache_dir.join(scope);
        drop_cache(
            &dir.join(format!("{}.jsonl.gz", p)),
            &dir.join(format!("{}.meta.json", p)),
            &dir.join(format!("{}.delta.jsonl", p)),
        );
    } else {
        let _ = fs::remove_dir_all(cache_dir.join(scope));
    }
}

