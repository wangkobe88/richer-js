//! TickCache atomic file layer: tmp+rename, gzip JSONL streaming read/write,
//! delta plain JSONL, meta, sidecar JSON, cleanup.

use std::fs;
use std::fs::File;
use std::io::{self, Read};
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
        // Streaming gzip write: rows are compressed incrementally and compressed
        // bytes are staged/flushed via DRAIN_THRESHOLD_BYTES (bounded memory; no
        // full payload or full gzip buffer copy).
        let file = File::create(&tmp)
            .map_err(|e| TickCacheError(format!("write base tmp {}: {}", tmp.display(), e)))?;
        let mut writer = gzip::GzipWriter::new(file);
        let write_ctx = |e: gzip::GzipError| {
            TickCacheError(format!("write base tmp {}: {}", tmp.display(), e.0))
        };
        for row in rows.iter() {
            writer
                .write_bytes(row.raw.as_bytes())
                .map_err(&write_ctx)?;
            if !row.raw.ends_with('\n') {
                writer.write_bytes(b"\n").map_err(&write_ctx)?;
            }
        }
        let (_file, size) = writer.finish().map_err(&write_ctx)?;
        let size = size as usize;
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

/// Process one raw line (without trailing `\n`); empty (`""` / `"\r"`) lines
/// are skipped. Returns `true` when a row was parsed.
fn process_raw_line(raw: &[u8], file: &Path, rows: &mut Vec<TickRow>) -> Result<bool, TickCacheError> {
    let text = std::str::from_utf8(raw)
        .map_err(|e| TickCacheError(format!("invalid UTF-8 in {}: {}", file.display(), e)))?;
    let line = text.strip_suffix('\r').unwrap_or(text);
    if line.is_empty() {
        return Ok(false);
    }
    let parsed = js_json::parse_json(line).map_err(TickCacheError::new)?;
    rows.push(TickRow::from_parsed_parts(line.to_string(), &parsed));
    Ok(true)
}

fn read_lines_streaming(
    file: &Path,
    max_rows: Option<f64>,
    mut next_chunk: impl FnMut(&mut [u8]) -> Result<usize, TickCacheError>,
) -> Result<Vec<TickRow>, TickCacheError> {
    let mut rows: Vec<TickRow> = Vec::new();
    let mut n = 0usize;
    let mut pending: Vec<u8> = Vec::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let got = next_chunk(&mut buf)?;
        if got == 0 {
            if !pending.is_empty() {
                let empty = pending.is_empty() || (pending.len() == 1 && pending[0] == b'\r');
                if !empty {
                    if let Some(mr) = max_rows {
                        if n as f64 >= mr {
                            return Ok(rows);
                        }
                    }
                    let _ = process_raw_line(&pending, file, &mut rows)?;
                }
            }
            break;
        }
        pending.extend_from_slice(&buf[..got]);
        let mut start = 0usize;
        loop {
            let pos = match pending[start..].iter().position(|&b| b == b'\n') {
                Some(p) => start + p,
                None => break,
            };
            let raw = &pending[start..pos];
            let empty = raw.is_empty() || (raw.len() == 1 && raw[0] == b'\r');
            if !empty {
                if let Some(mr) = max_rows {
                    if n as f64 >= mr {
                        return Ok(rows);
                    }
                }
                if process_raw_line(raw, file, &mut rows)? {
                    n += 1;
                }
            }
            start = pos + 1;
            if let Some(mr) = max_rows {
                if n as f64 >= mr {
                    return Ok(rows);
                }
            }
        }
        if start > 0 {
            pending.drain(..start);
        }
    }
    Ok(rows)
}

/// `_streamRead`: gzip (unless `plain`) JSONL reader; chunked UTF-8 bytes,
/// skips empty lines, stops at `max_rows` without parsing trailing lines,
/// propagates gzip/JSON errors. No full-file read / full decompressed copy.
pub fn stream_read(
    file: &Path,
    plain: bool,
    max_rows: Option<f64>,
) -> Result<Vec<TickRow>, TickCacheError> {
    let f = File::open(file)
        .map_err(|e| TickCacheError(format!("read {}: {}", file.display(), e)))?;
    if plain {
        let mut f = f;
        read_lines_streaming(file, max_rows, |buf| {
            f.read(buf)
                .map_err(|e| TickCacheError(format!("read {}: {}", file.display(), e)))
        })
    } else {
        let mut gr = gzip::GzipReader::new(f).map_err(|e| TickCacheError(e.0))?;
        read_lines_streaming(file, max_rows, |buf| {
            gr.read_chunk(buf).map_err(|e| TickCacheError(e.0))
        })
    }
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

