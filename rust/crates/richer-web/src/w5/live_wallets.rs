//! `GET /api/live-wallets` (web-server.js:609-634; spec §7.3 / M5 §4.10.3):
//! historical live experiment wallets for the wallet-reuse dropdown. Never
//! returns private keys / ciphertext.

use std::collections::HashSet;

use serde_json::{Map, Value};

use crate::app::WebAppState;
use crate::http::Response;
use crate::js;
use crate::w2::ok_data;
use crate::w5::obj_pairs;

pub fn list_live_wallets(state: &WebAppState) -> Response {
    let filters = Value::Object({
        let mut m = Map::new();
        m.insert("tradingMode".to_string(), Value::String("live".to_string()));
        m
    });
    let experiments =
        crate::w2::experiments::factory_list(state, Some(&filters), Some(200.0), None);
    let mut seen: HashSet<String> = HashSet::new();
    let mut wallets: Vec<Value> = Vec::new();
    for exp in experiments {
        let wallet = match &exp.config {
            Value::Object(cmap) => match cmap.get("wallet") {
                Some(Value::Object(wmap)) => wmap,
                _ => continue,
            },
            _ => continue,
        };
        let address = match wallet.get("address") {
            Some(v) if js::truthy(v) => v,
            _ => continue,
        };
        if wallet.get("executorId").map(js::truthy).unwrap_or(false) {
            continue;
        }
        let addr_str = match address {
            Value::String(s) => s.clone(),
            _ => {
                return crate::w2::error_json(
                    500,
                    "wallet.address.toLowerCase is not a function",
                );
            }
        };
        let addr_lower = addr_str.to_ascii_lowercase();
        if seen.contains(&addr_lower) {
            continue;
        }
        seen.insert(addr_lower);
        let config_name = match &exp.config {
            Value::Object(cmap) => cmap.get("name").cloned(),
            _ => None,
        };
        let experiment_name = if exp.experiment_name.as_ref().map(js::truthy).unwrap_or(false) {
            exp.experiment_name.clone().unwrap_or(Value::Null)
        } else if config_name.as_ref().map(js::truthy).unwrap_or(false) {
            config_name.unwrap_or(Value::Null)
        } else {
            exp.id.clone()
        };
        let source = if wallet.get("privateKey").map(js::truthy).unwrap_or(false) {
            "eoa"
        } else {
            "baw"
        };
        wallets.push(obj_pairs(vec![
            ("experimentId", exp.id.clone()),
            ("experimentName", experiment_name),
            ("address", address.clone()),
            ("source", Value::String(source.to_string())),
        ]));
    }
    ok_data(Value::Array(wallets))
}
