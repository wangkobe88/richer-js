//! W6 buy-point set routes (spec §8.4; JS baseline `src/web-server.js:2772-2790`
//! + `src/web/services/BuyPointSetService.js`).

use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::app::WebAppState;
use crate::fs::{FsError, FsKind};
use crate::http::{Request, Response};
use crate::js;
use crate::services::buy_point_sets::{
    apply_signals, apply_token_filter, built_at_sort_key, list_entry, list_error_entry,
    valid_set_name,
};
use crate::services::parse_json_js;
use crate::w2::{error_json, ok_data, qv};

fn sets_dir(state: &WebAppState) -> PathBuf {
    state
        .roots
        .repo_root
        .join("scripts")
        .join("buy-point")
        .join("sets")
}

fn path_exists(state: &WebAppState, path: &Path) -> bool {
    !matches!(state.fs.kind(path), FsKind::NotFound)
}

fn read_text(state: &WebAppState, path: &Path) -> Result<String, String> {
    match state.fs.read(path) {
        Ok(bytes) => Ok(String::from_utf8_lossy(&bytes).into_owned()),
        Err(FsError::NotFound) => Err(format!(
            "ENOENT: no such file or directory, open '{}'",
            path.display()
        )),
        Err(FsError::Io(message)) => Err(message),
    }
}

/// `GET /api/buy-point-sets` (web-server.js:2772-2779).
pub fn list_sets(state: &WebAppState) -> Response {
    let result: Result<Vec<Value>, String> = (|| {
        let dir = sets_dir(state);
        if !path_exists(state, &dir) {
            return Ok(Vec::new());
        }
        let entries = match state.fs.read_dir(&dir) {
            Ok(v) => v,
            Err(FsError::NotFound) => return Ok(Vec::new()),
            Err(FsError::Io(message)) => return Err(message),
        };
        let mut items: Vec<(String, Value)> = Vec::new();
        for f in entries {
            if !f.ends_with(".json") {
                continue;
            }
            let name = &f[..f.len() - 5];
            if name.ends_with("-ticks") {
                continue;
            }
            if name.ends_with("-signals") {
                let base = &name[..name.len() - 8];
                let base_file = dir.join(format!("{base}.json"));
                if path_exists(state, &base_file) {
                    continue;
                }
            }
            let path = dir.join(&f);
            let text = match read_text(state, &path) {
                Ok(t) => t,
                Err(message) => {
                    items.push((String::new(), list_error_entry(name, &message)));
                    continue;
                }
            };
            let doc = match parse_json_js(&text) {
                Ok(d) => d,
                Err(message) => {
                    items.push((String::new(), list_error_entry(name, &message)));
                    continue;
                }
            };
            match list_entry(name, &doc) {
                Ok(entry) => {
                    let key = built_at_sort_key(entry.get("builtAt"));
                    items.push((key, entry));
                }
                Err(message) => {
                    items.push((String::new(), list_error_entry(name, &message)));
                }
            }
        }
        // JS `String(b.builtAt||'').localeCompare(String(a.builtAt||''))` —
        // deterministic UTF-16 code-unit order (DIV-M1-T3-001 precedent).
        items.sort_by(|a, b| js::string_cmp_js(&b.0, &a.0));
        Ok(items.into_iter().map(|(_, entry)| entry).collect())
    })();
    match result {
        Ok(data) => ok_data(Value::Array(data)),
        Err(message) => error_json(500, &message),
    }
}

/// `GET /api/buy-point-set` (web-server.js:2781-2790 + `BuyPointSetService.getSet`).
pub fn get_set(state: &WebAppState, req: &Request) -> Response {
    let set_val = qv(req, "set");
    if !set_val.as_ref().map(js::truthy).unwrap_or(false) {
        return error_json(400, "缺少必需参数: set");
    }
    let set_val = set_val.unwrap_or(Value::Null);
    let name_js = js::to_string_js(&set_val);
    if !valid_set_name(&name_js) {
        return error_json(400, &format!("set 名非法: {name_js}"));
    }
    let token_val = qv(req, "token").filter(js::truthy);
    let dir = sets_dir(state);
    let file = dir.join(format!("{name_js}.json"));
    if !path_exists(state, &file) {
        return error_json(404, &format!("set 不存在: {name_js}"));
    }
    let text = match read_text(state, &file) {
        Ok(t) => t,
        Err(message) => return error_json(500, &message),
    };
    let mut doc = match parse_json_js(&text) {
        Ok(d) => d,
        Err(message) => return error_json(500, &message),
    };
    if let Some(token) = token_val {
        let token_js = js::to_string_js(&token);
        let k = match apply_token_filter(&mut doc, &token_js) {
            Ok(k) => k,
            Err(message) => return error_json(500, &message),
        };
        let sig_file = dir.join(format!("{name_js}-signals.json"));
        if path_exists(state, &sig_file) {
            let sig_text = match read_text(state, &sig_file) {
                Ok(t) => t,
                Err(message) => return error_json(500, &message),
            };
            let sig_doc = match parse_json_js(&sig_text) {
                Ok(d) => d,
                Err(message) => return error_json(500, &message),
            };
            if let Err(message) = apply_signals(&mut doc, &sig_doc, &k) {
                return error_json(500, &message);
            }
        }
    }
    ok_data(doc)
}
