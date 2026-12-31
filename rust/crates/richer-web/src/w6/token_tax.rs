//! `GET /api/tokens/tax?addresses=a,b,c` — 代币税率信息批量查询（展示用）。
//! 数据源：全局表 `token_tax_profiles`（链上实时采集 + 历史回填）。
//! 返回 `{ success: true, data: { token_address: row }, count }`；
//! 查询失败返回空 map（fail-open，不阻断页面展示）。

use serde_json::{Map, Value};

use crate::app::WebAppState;
use crate::http::{Request, Response};
use crate::repo::{self, Query};

use crate::w2::qv;

const COLS: &str = "token_address,buy_tax_bps,sell_tax_bps,is_tax_token,protocol_fee_bps,raw_version,creator_type,x_mode,lp_fee_profile,dex_id,read_status,source,last_verified_at";
const MAX_ADDRS: usize = 500;

fn qs_value(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Null => None,
        other => Some(crate::js::to_string_js(other)),
    }
}

pub fn tokens_tax(state: &WebAppState, req: &Request) -> Response {
    let raw = qv(req, "addresses").or_else(|| qv(req, "address"));
    let mut addrs: Vec<String> = Vec::new();
    if let Some(v) = raw {
        if let Some(s) = qs_value(&v) {
            for part in s.split(',') {
                let a = part.trim().to_lowercase();
                if !a.is_empty() && !addrs.contains(&a) {
                    addrs.push(a);
                }
                if addrs.len() >= MAX_ADDRS {
                    break;
                }
            }
        }
    }
    let mut data = Map::new();
    for chunk in addrs.chunks(200) {
        let q = Query::select("token_tax_profiles", COLS).in_list(
            "token_address",
            chunk.iter().map(|a| Value::String(a.clone())).collect(),
        );
        match repo::rows(state.db.as_ref(), q) {
            Ok(rows) => {
                for r in rows {
                    if let Some(addr) = r.get("token_address").and_then(Value::as_str) {
                        data.insert(addr.to_lowercase(), r);
                    }
                }
            }
            Err(_) => {
                return obj_json(vec![
                    ("success", Value::Bool(true)),
                    ("data", Value::Object(Map::new())),
                    ("count", Value::from(0)),
                ]);
            }
        }
    }
    let count = data.len();
    obj_json(vec![
        ("success", Value::Bool(true)),
        ("data", Value::Object(data)),
        ("count", Value::from(count)),
    ])
}

fn obj_json(pairs: Vec<(&str, Value)>) -> Response {
    let mut m = Map::new();
    for (k, v) in pairs {
        m.insert(k.to_string(), v);
    }
    crate::w2::json_response(200, &Value::Object(m))
}
