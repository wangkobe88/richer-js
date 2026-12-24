//! `AveKlineAPI` mapping (`src/core/ave-api/kline-api.js:10-122`).

use serde_json::{Map, Value};

use super::base::{
    field_or, js_rel_gt, js_truthy_opt, obj_req, prop_of, require_trimmed_string,
};
use super::{arg_or_default, data_or, AveClient, AveError};
use richer_strategy::strategy::value::JsVal;

fn is_valid_interval(v: &JsVal) -> bool {
    match v {
        JsVal::Number(n) => [1.0, 5.0, 15.0, 30.0, 60.0]
            .iter()
            .any(|valid| *valid == *n),
        _ => false,
    }
}

fn value_length(v: &Value) -> Option<f64> {
    match v {
        Value::Array(items) => Some(items.len() as f64),
        Value::String(s) => Some(s.encode_utf16().count() as f64),
        Value::Object(map) => map.get("length").and_then(|l| match l {
            Value::Number(n) => n.as_f64(),
            Value::String(s) => s.parse::<f64>().ok(),
            _ => None,
        }),
        _ => None,
    }
}

fn index_value(target: &Value, idx: usize) -> Result<Option<Value>, AveError> {
    match target {
        Value::Array(items) => Ok(items.get(idx).cloned()),
        Value::String(s) => {
            let units: Vec<u16> = s.encode_utf16().collect();
            Ok(units
                .get(idx)
                .map(|u| Value::String(String::from_utf16_lossy(&[*u]))))
        }
        Value::Object(map) => Ok(map.get(&idx.to_string()).cloned()),
        Value::Null => Err(AveError::type_error(format!(
            "Cannot read properties of null (reading '{idx}')"
        ))),
        _ => Ok(None),
    }
}

impl AveClient {
    /// `getKlineDataByToken(tokenId, interval=1, limit=100)`.
    pub fn get_kline_data_by_token(
        &self,
        token_id: &JsVal,
        interval: Option<&JsVal>,
        limit: Option<&JsVal>,
    ) -> Result<Value, AveError> {
        let raw_token = require_trimmed_string(token_id, "tokenId必须是非空字符串")?;
        // raw path uses original tokenId (not trimmed)
        let original_token = match token_id {
            JsVal::String(s) => s.clone(),
            _ => raw_token.clone(),
        };
        let interval = arg_or_default(interval, JsVal::Number(1.0));
        let limit = arg_or_default(limit, JsVal::Number(100.0));
        if !is_valid_interval(&interval) {
            return Err(AveError::plain(
                "interval必须是以下值之一: 1, 5, 15, 30, 60",
            ));
        }
        if js_rel_gt(&limit, &JsVal::Number(1000.0)) {
            return Err(AveError::plain("limit不能超过1000"));
        }
        let params = vec![
            ("interval".to_string(), interval.clone()),
            ("limit".to_string(), limit),
        ];
        let path = format!("/v2/klines/token/{original_token}");
        let result = self.execute("GET", &path, &params, None)?;
        let data = data_or(&result, obj_req(vec![]))?;
        let points = field_or(&data, "points", Value::Array(Vec::new()))?;
        let total_count = field_or(&data, "total_count", Value::from(0))?;
        let interval_out = field_or(
            &data,
            "interval",
            crate::js::jsval_to_value(&interval).unwrap_or(Value::Null),
        )?;
        let target_token_id = field_or(&data, "target_token_id", Value::String(original_token))?;
        Ok(obj_req(vec![
            ("points", points),
            ("total_count", total_count),
            ("interval", interval_out),
            ("target_token_id", target_token_id),
        ]))
    }

    /// `getLatestPriceByToken(tokenId)`.
    pub fn get_latest_price_by_token(&self, token_id: &JsVal) -> Result<Value, AveError> {
        let raw_token = require_trimmed_string(token_id, "tokenId必须是非空字符串")?;
        let original_token = match token_id {
            JsVal::String(s) => s.clone(),
            _ => raw_token.clone(),
        };
        let kline = self.get_kline_data_by_token(
            token_id,
            Some(&JsVal::Number(1.0)),
            Some(&JsVal::Number(1.0)),
        )?;
        let points = prop_of(&kline, "points")?.unwrap_or(Value::Array(Vec::new()));
        let has_points = js_truthy_opt(Some(&points))
            && value_length(&points).map(|n| n > 0.0).unwrap_or(false);
        if !has_points {
            return Err(AveError::plain(format!(
                "无法获取代币 {original_token} 的价格数据"
            )));
        }
        let latest = index_value(&points, 0)?.ok_or_else(|| {
            AveError::type_error("Cannot read properties of undefined (reading '4')")
        })?;
        if latest.is_null() {
            return Err(AveError::type_error(
                "Cannot read properties of null (reading '4')",
            ));
        }
        let mut out = Map::new();
        out.insert("token_id".to_string(), Value::String(original_token));
        let insert_idx = |key: &str, idx: usize, out: &mut Map<String, Value>| -> Result<(), AveError> {
            if let Some(v) = index_value(&latest, idx)? {
                out.insert(key.to_string(), v);
            }
            Ok(())
        };
        let price = index_value(&latest, 4)?;
        if let Some(v) = price.clone() {
            out.insert("price".to_string(), v);
        }
        insert_idx("timestamp", 0, &mut out)?;
        insert_idx("open", 1, &mut out)?;
        insert_idx("high", 2, &mut out)?;
        insert_idx("low", 3, &mut out)?;
        if let Some(v) = price {
            out.insert("close".to_string(), v);
        }
        insert_idx("volume", 5, &mut out)?;
        Ok(Value::Object(out))
    }
}
