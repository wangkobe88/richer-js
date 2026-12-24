//! Scripted method-level RPC provider + pool-discovery fixture op runner.

use std::cell::RefCell;
use std::sync::Arc;

use indexmap::IndexMap;
use richer_collector::external_market::chain_configs::{self, ChainConfig};
use richer_collector::external_market::pool_discovery::*;
use richer_collector::external_market::swap_decoder::{human_raw_str, js_string_value, PoolInfo};
use richer_collector::external_market::u256::U256;
use richer_core::decimal::{Decimal, DECIMAL60};
use serde_json::{json, Map, Value};

use super::*;

#[derive(Clone, Debug)]
pub struct ProviderCall {
    pub to: Option<String>,
    pub method: String,
    pub args: Vec<Value>,
    pub block: Option<Value>,
}

fn normalize_arg_value(v: &Value) -> Value {
    match v {
        Value::Number(n) => {
            let f = n.as_f64().unwrap_or(0.0);
            Value::String(richer_core::jsnum::number_to_string(f))
        }
        Value::Bool(b) => Value::Bool(*b),
        Value::String(s) => {
            if s.len() == 42 && s.starts_with("0x") && s[2..].chars().all(|c| c.is_ascii_hexdigit()) {
                Value::String(s.to_lowercase())
            } else {
                Value::String(s.clone())
            }
        }
        Value::Array(a) => Value::Array(a.iter().map(normalize_arg_value).collect()),
        Value::Object(m) => {
            let mut out = Map::new();
            for (k, v) in m {
                out.insert(k.clone(), normalize_arg_value(v));
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

fn block_to_value(block: BlockTag) -> Value {
    match block {
        BlockTag::Latest => Value::String("latest".to_string()),
        BlockTag::Number(n) => Value::from(n),
    }
}

fn block_matches(r_block: Option<&Value>, call_block: &Value) -> bool {
    match r_block {
        None => call_block == &Value::String("latest".to_string()),
        Some(v) if v == &Value::String("*".to_string()) => true,
        Some(v) => json_eq(v, call_block),
    }
}

fn throw_spec_error(entry: &Value, key: &str) -> RpcError {
    let err = entry.get(key).unwrap_or(&Value::Null);
    let msg_val = err.get("message").unwrap_or(err);
    let message = js_string_value(msg_val);
    let code = err.get("code").and_then(|v| v.as_str()).map(|s| s.to_string());
    RpcError { message, code }
}

pub struct ScriptedProvider {
    script: Value,
    calls: RefCell<Vec<ProviderCall>>,
}

impl ScriptedProvider {
    pub fn new(script: &Value) -> Self {
        Self {
            script: script.clone(),
            calls: RefCell::new(Vec::new()),
        }
    }

    pub fn calls(&self) -> Vec<ProviderCall> {
        self.calls.borrow().clone()
    }

    fn record(&self, to: Option<String>, method: &str, args: Vec<Value>, block: Option<Value>) {
        self.calls.borrow_mut().push(ProviderCall {
            to,
            method: method.to_string(),
            args,
            block,
        });
    }

    fn result_first(v: &Value) -> Value {
        match v {
            Value::Array(a) => a.first().cloned().unwrap_or(Value::Null),
            other => other.clone(),
        }
    }

    fn respond(&self, method: &str, to: Option<String>, raw_args: Vec<Value>, block: Option<Value>) -> Result<Value, RpcError> {
        let args: Vec<Value> = raw_args.iter().map(normalize_arg_value).collect();
        self.record(to.clone(), method, args.clone(), block.clone());
        let responses = self
            .script
            .get("responses")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        for r in &responses {
            let r_method = r.get("method").and_then(|v| v.as_str()).unwrap_or("");
            if r_method != method {
                continue;
            }
            if let Some(rt) = r.get("to").and_then(|v| v.as_str()) {
                if to.as_deref().map(|t| t != rt.to_lowercase()).unwrap_or(true) {
                    continue;
                }
            }
            let r_args: Vec<Value> = r
                .get("args")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().map(normalize_arg_value).collect())
                .unwrap_or_default();
            if r_args.len() != args.len()
                || !r_args.iter().zip(args.iter()).all(|(a, b)| json_eq(a, b))
            {
                continue;
            }
            let call_block = block.clone().unwrap_or(Value::Null);
            if !block_matches(r.get("block"), &call_block) {
                continue;
            }
            if r.get("error").is_some() {
                return Err(throw_spec_error(r, "error"));
            }
            if r.get("throw").is_some() {
                return Err(throw_spec_error(r, "throw"));
            }
            return Ok(r.get("result").cloned().unwrap_or(Value::Null));
        }
        if let Some(defaults) = self.script.get("defaults").and_then(|v| v.as_object()) {
            if let Some(d) = defaults.get(method) {
                if d.is_object() && (d.get("error").is_some() || d.get("throw").is_some()) {
                    let key = if d.get("error").is_some() { "error" } else { "throw" };
                    return Err(throw_spec_error(d, key));
                }
                return Ok(d.clone());
            }
        }
        let block_disp = block
            .map(|v| js_string_value(&v))
            .unwrap_or_else(|| "null".to_string());
        let to_disp = to.unwrap_or_else(|| "null".to_string());
        let args_disp: Vec<String> = args.iter().map(js_string_value).collect();
        Err(RpcError::new(format!(
            "fixture provider: no response for {method}({}) to={to_disp} block={block_disp}",
            args_disp.join(",")
        )))
    }

    fn parse_u256_value(v: &Value) -> Result<U256, RpcError> {
        match v {
            Value::String(s) => {
                if let Some(rest) = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
                    U256::from_hex_str(rest).ok_or_else(|| RpcError::new(format!("bad uint {s}")))
                } else {
                    U256::from_dec_str(s).ok_or_else(|| RpcError::new(format!("bad uint {s}")))
                }
            }
            Value::Number(n) => {
                let f = n.as_f64().unwrap_or(0.0);
                U256::from_dec_str(&richer_core::jsnum::number_to_string(f))
                    .ok_or_else(|| RpcError::new("bad uint number"))
            }
            Value::Object(m) => {
                if let Some(s) = m.get("$jsBigInt").and_then(|x| x.as_str()) {
                    U256::from_dec_str(s).ok_or_else(|| RpcError::new("bad bigint"))
                } else {
                    Err(RpcError::new("bad uint value"))
                }
            }
            _ => Err(RpcError::new("bad uint value")),
        }
    }

    fn parse_i64_value(v: &Value) -> i64 {
        match v {
            Value::Number(n) => n.as_i64().unwrap_or(0),
            Value::String(s) => s.parse::<i64>().unwrap_or_else(|_| {
                richer_core::jsnum::string_to_number(s) as i64
            }),
            Value::Object(m) => {
                if let Some(s) = m.get("$jsBigInt").and_then(|x| x.as_str()) {
                    s.parse::<i64>().unwrap_or(0)
                } else {
                    0
                }
            }
            _ => 0,
        }
    }

    fn parse_f64_value(v: &Value) -> f64 {
        f64_from_fixture(v).unwrap_or(0.0)
    }

    fn parse_bool_value(v: &Value) -> bool {
        match v {
            Value::Bool(b) => *b,
            Value::String(s) => s == "true" || s == "1",
            Value::Number(n) => n.as_f64().unwrap_or(0.0) != 0.0,
            _ => false,
        }
    }

    fn addr_result(&self, result: Value) -> Result<String, RpcError> {
        let first = Self::result_first(&result);
        match first {
            Value::String(s) => Ok(s),
            _ => Err(RpcError::new("bad address result")),
        }
    }
}

impl EvmRpc for ScriptedProvider {
    fn block_number(&self) -> Result<u64, RpcError> {
        self.record(None, "getBlockNumber", Vec::new(), None);
        if let Some(err) = self.script.get("blockNumberError") {
            let msg_val = err.get("message").unwrap_or(err);
            let code = err.get("code").and_then(|v| v.as_str()).map(|s| s.to_string());
            return Err(RpcError::with_code(js_string_value(msg_val), code));
        }
        Ok(self.script.get("blockNumber").and_then(|v| v.as_u64()).unwrap_or(0))
    }

    fn get_pair(&self, token_a: &str, token_b: &str, block: BlockTag) -> Result<String, RpcError> {
        let result = self.respond(
            "getPair",
            Some(chain_configs::BSC.v2_factory.to_string()),
            vec![Value::String(token_a.to_lowercase()), Value::String(token_b.to_lowercase())],
            Some(block_to_value(block)),
        )?;
        self.addr_result(result)
    }

    fn get_pool(&self, factory: &str, token_a: &str, token_b: &str, fee: u32, block: BlockTag) -> Result<String, RpcError> {
        let result = self.respond(
            "getPool",
            Some(factory.to_lowercase()),
            vec![
                Value::String(token_a.to_lowercase()),
                Value::String(token_b.to_lowercase()),
                Value::String(fee.to_string()),
            ],
            Some(block_to_value(block)),
        )?;
        self.addr_result(result)
    }

    fn get_reserves(&self, pair: &str, block: BlockTag) -> Result<(U256, U256, u32), RpcError> {
        let result = self.respond(
            "getReserves",
            Some(pair.to_lowercase()),
            Vec::new(),
            Some(block_to_value(block)),
        )?;
        let arr = result.as_array().cloned().unwrap_or_default();
        if arr.len() < 3 {
            return Err(RpcError::new("bad getReserves result"));
        }
        let r0 = Self::parse_u256_value(&arr[0])?;
        let r1 = Self::parse_u256_value(&arr[1])?;
        let ts = Self::parse_f64_value(&arr[2]) as u64;
        Ok((r0, r1, ts as u32))
    }

    fn token0(&self, pool: &str, block: BlockTag) -> Result<String, RpcError> {
        let result = self.respond(
            "token0",
            Some(pool.to_lowercase()),
            Vec::new(),
            Some(block_to_value(block)),
        )?;
        self.addr_result(result)
    }

    fn token1(&self, pool: &str, block: BlockTag) -> Result<String, RpcError> {
        let result = self.respond(
            "token1",
            Some(pool.to_lowercase()),
            Vec::new(),
            Some(block_to_value(block)),
        )?;
        self.addr_result(result)
    }

    fn decimals(&self, token: &str, block: BlockTag) -> Result<u64, RpcError> {
        let result = self.respond(
            "decimals",
            Some(token.to_lowercase()),
            Vec::new(),
            Some(block_to_value(block)),
        )?;
        let first = Self::result_first(&result);
        Ok(Self::parse_f64_value(&first) as u64)
    }

    fn symbol(&self, token: &str, block: BlockTag) -> Result<String, RpcError> {
        let result = self.respond(
            "symbol",
            Some(token.to_lowercase()),
            Vec::new(),
            Some(block_to_value(block)),
        )?;
        let first = Self::result_first(&result);
        match first {
            Value::String(s) => Ok(s),
            _ => Err(RpcError::new("bad symbol")),
        }
    }

    fn balance_of(&self, token: &str, owner: &str, block: BlockTag) -> Result<U256, RpcError> {
        let result = self.respond(
            "balanceOf",
            Some(token.to_lowercase()),
            vec![Value::String(owner.to_lowercase())],
            Some(block_to_value(block)),
        )?;
        let first = Self::result_first(&result);
        Self::parse_u256_value(&first)
    }

    fn slot0(&self, pool: &str, block: BlockTag) -> Result<Slot0, RpcError> {
        let result = self.respond(
            "slot0",
            Some(pool.to_lowercase()),
            Vec::new(),
            Some(block_to_value(block)),
        )?;
        let arr = result.as_array().cloned().unwrap_or_default();
        if arr.len() < 7 {
            return Err(RpcError::new("bad slot0"));
        }
        Ok(Slot0 {
            sqrt_price_x96: Self::parse_u256_value(&arr[0])?,
            tick: Self::parse_i64_value(&arr[1]),
            observation_index: Self::parse_f64_value(&arr[2]) as u16,
            observation_cardinality: Self::parse_f64_value(&arr[3]) as u16,
            observation_cardinality_next: Self::parse_f64_value(&arr[4]) as u16,
            fee_protocol: Self::parse_f64_value(&arr[5]) as u8,
            unlocked: Self::parse_bool_value(&arr[6]),
        })
    }

    fn liquidity(&self, pool: &str, block: BlockTag) -> Result<U256, RpcError> {
        let result = self.respond(
            "liquidity",
            Some(pool.to_lowercase()),
            Vec::new(),
            Some(block_to_value(block)),
        )?;
        let first = Self::result_first(&result);
        Self::parse_u256_value(&first)
    }

    fn observations(&self, pool: &str, index: u16, block: BlockTag) -> Result<Observations, RpcError> {
        let result = self.respond(
            "observations",
            Some(pool.to_lowercase()),
            vec![Value::String(index.to_string())],
            Some(block_to_value(block)),
        )?;
        let arr = result.as_array().cloned().unwrap_or_default();
        if arr.len() < 4 {
            return Err(RpcError::new("bad observations"));
        }
        Ok(Observations {
            block_timestamp: Self::parse_f64_value(&arr[0]) as u32,
            tick_cumulative: Self::parse_f64_value(&arr[1]) as u64,
            seconds_per_liquidity_cumulative_x128: Self::parse_f64_value(&arr[2]) as u64,
            initialized: Self::parse_bool_value(&arr[3]),
        })
    }
}

// ── encoding helpers ──────────────────────────────────────────────────

pub fn encode_call(c: &ProviderCall) -> Value {
    json!({
        "to": match &c.to { Some(t) => Value::String(t.clone()), None => Value::Null },
        "method": c.method,
        "args": c.args,
        "block": match &c.block { Some(b) => b.clone(), None => Value::Null },
    })
}

pub fn summarize_calls(calls: &[ProviderCall]) -> Value {
    let mut by_method: Map<String, Value> = Map::new();
    for c in calls {
        let entry = by_method.entry(c.method.clone()).or_insert_with(|| {
            json!({"count": 0, "targets": [], "blockTags": [], "argsList": []})
        });
        if let Some(obj) = entry.as_object_mut() {
            let count = obj.get("count").and_then(|v| v.as_u64()).unwrap_or(0) + 1;
            obj.insert("count".to_string(), Value::from(count));
            if let Some(t) = &c.to {
                let targets = obj.entry("targets").or_insert_with(|| Value::Array(Vec::new()));
                if let Some(arr) = targets.as_array_mut() {
                    if !arr.iter().any(|x| x.as_str() == Some(t.as_str())) {
                        arr.push(Value::String(t.clone()));
                    }
                }
            }
            let bt = match &c.block {
                None => "null".to_string(),
                Some(Value::String(s)) => s.clone(),
                Some(v) => js_string_value(v),
            };
            let block_tags = obj.entry("blockTags").or_insert_with(|| Value::Array(Vec::new()));
            if let Some(arr) = block_tags.as_array_mut() {
                if !arr.iter().any(|x| x.as_str() == Some(bt.as_str())) {
                    arr.push(Value::String(bt));
                }
            }
            if count <= 5 {
                let args_list = obj.entry("argsList").or_insert_with(|| Value::Array(Vec::new()));
                if let Some(arr) = args_list.as_array_mut() {
                    arr.push(Value::Array(c.args.clone()));
                }
            }
        }
    }
    json!({"total": calls.len(), "byMethod": Value::Object(by_method)})
}

pub fn encode_pool_meta(pool: &PoolInfo) -> Value {
    json!({
        "address": pool.address,
        "version": pool.version,
        "quote": pool.quote,
        "token": pool.token,
        "feeTier": match pool.fee_tier { Some(f) => Value::from(f), None => Value::Null },
        "token0": pool.token0,
        "token1": pool.token1,
        "decimals0": pool.decimals0,
        "decimals1": pool.decimals1,
    })
}

pub fn encode_quote_rate_pool(pool: &QuoteRatePool) -> Value {
    json!({
        "address": match &pool.address { Some(a) => Value::String(a.clone()), None => Value::Null },
        "version": pool.version,
        "token0": pool.token0,
        "token1": pool.token1,
        "decimals0": pool.decimals0,
        "decimals1": pool.decimals1,
        "token": pool.token,
        "quote": pool.quote,
        "feeTier": match pool.fee_tier { Some(f) => Value::from(f), None => Value::Null },
    })
}

pub fn encode_quote_entry(entry: &QuoteRateEntry) -> Value {
    json!({
        "pool": encode_quote_rate_pool(&entry.pool),
        "rate": enc_dec(&entry.rate),
    })
}

pub fn encode_candidate(c: &Candidate) -> Value {
    let mut m = Map::new();
    m.insert("version".to_string(), Value::from(c.version));
    m.insert("address".to_string(), Value::String(c.address.clone()));
    m.insert("quote".to_string(), Value::String(c.quote.clone()));
    m.insert(
        "feeTier".to_string(),
        match c.fee_tier { Some(f) => Value::from(f), None => Value::Null },
    );
    if let Some(f) = &c.factory {
        m.insert("factory".to_string(), Value::String(f.clone()));
    }
    m.insert(
        "reason".to_string(),
        match &c.reason { Some(r) => Value::String(r.clone()), None => Value::Null },
    );
    if let Some(pm) = &c.pool_meta {
        m.insert("poolMeta".to_string(), encode_pool_meta(pm));
    }
    if let Some(last) = c.last_activity_ts {
        m.insert(
            "lastActivityTs".to_string(),
            match last { Some(v) => enc_num(v as f64), None => Value::Null },
        );
    }
    if let Some(s) = &c.spot {
        m.insert("spot".to_string(), enc_dec(s));
    }
    if let Some(b) = &c.bnb_per_quote {
        m.insert("bnbPerQuote".to_string(), enc_dec(b));
    }
    if let Some(t) = &c.tvl_bnb {
        m.insert("tvlBnb".to_string(), enc_dec(t));
    }
    if c.stale_exempt {
        m.insert("staleExempt".to_string(), Value::Bool(true));
    }
    if let Some(u) = &c.tvl_usd {
        m.insert("tvlUsd".to_string(), enc_dec(u));
    }
    if let Some(e) = &c.error {
        m.insert("error".to_string(), Value::String(e.clone()));
    }
    Value::Object(m)
}

pub fn encode_discovery_result(r: &DiscoveryResult) -> Value {
    json!({
        "token": {
            "address": r.token.address,
            "decimals": r.token.decimals,
            "symbol": match &r.token.symbol { Some(s) => Value::String(s.clone()), None => Value::Null },
        },
        "candidates": r.candidates.iter().map(encode_candidate).collect::<Vec<_>>(),
        "chosen": match &r.chosen { Some(c) => encode_candidate(c), None => Value::Null },
        "uncoveredReason": match &r.uncovered_reason { Some(s) => Value::String(s.clone()), None => Value::Null },
    })
}

fn parse_block_tag(input: &Value) -> BlockTag {
    match input.get("blockTag") {
        None | Some(Value::Null) => BlockTag::Latest,
        Some(Value::Number(n)) => n
            .as_u64()
            .map(BlockTag::Number)
            .unwrap_or(BlockTag::Latest),
        Some(Value::String(s)) => s
            .parse::<u64>()
            .map(BlockTag::Number)
            .unwrap_or(BlockTag::Latest),
        _ => BlockTag::Latest,
    }
}

fn cache_from_seed(seed: Option<&Value>) -> Option<IndexMap<String, u32>> {
    seed.map(|s| {
        let mut m = IndexMap::new();
        if let Some(obj) = s.as_object() {
            for (k, v) in obj {
                let d = f64_from_fixture(v).unwrap_or(0.0) as u32;
                m.insert(k.to_lowercase(), d);
            }
        }
        m
    })
}

fn cache_to_json(cache: &Option<IndexMap<String, u32>>) -> Value {
    match cache {
        None => Value::Null,
        Some(m) => Value::Array(
            m.iter()
                .map(|(k, v)| json!([k, v]))
                .collect(),
        ),
    }
}

fn pool_from_input(pool_val: &Value) -> PoolInfo {
    let gs = |k: &str| pool_val.get(k).and_then(|x| x.as_str()).unwrap_or("").to_lowercase();
    let gn = |k: &str| pool_val.get(k).and_then(|x| x.as_u64()).unwrap_or(0) as u32;
    PoolInfo {
        address: gs("address"),
        version: pool_val.get("version").and_then(|x| x.as_u64()).unwrap_or(0) as u32,
        token: gs("token"),
        quote: gs("quote"),
        token0: gs("token0"),
        token1: gs("token1"),
        decimals0: gn("decimals0"),
        decimals1: gn("decimals1"),
        fee_tier: pool_val.get("feeTier").and_then(|x| x.as_u64()).map(|x| x as u32),
        ..Default::default()
    }
}

fn parse_quote_cache_seed(seed: Option<&Value>) -> (IndexMap<String, Arc<QuoteRateEntry>>, Vec<(String, Value)>) {
    let mut map: IndexMap<String, Arc<QuoteRateEntry>> = IndexMap::new();
    let mut markers: Vec<(String, Value)> = Vec::new();
    if let Some(s) = seed {
        if let Some(obj) = s.as_object() {
            for (k, spec) in obj {
                let q = k.to_lowercase();
                let rate_str = spec.get("rateStr").and_then(|x| x.as_str()).unwrap_or("0");
                let rate = Decimal::from_str_with(DECIMAL60, rate_str)
                    .unwrap_or_else(|_| Decimal::nan(DECIMAL60));
                let entry = QuoteRateEntry {
                    pool: QuoteRatePool {
                        address: None,
                        version: 2,
                        token0: String::new(),
                        token1: String::new(),
                        decimals0: 0,
                        decimals1: 0,
                        token: q.clone(),
                        quote: String::new(),
                        fee_tier: None,
                    },
                    rate,
                };
                map.insert(q.clone(), Arc::new(entry));
                let marker = spec.get("marker").cloned().unwrap_or_else(|| Value::String("seeded".to_string()));
                markers.push((q, json!({"marker": marker})));
            }
        }
    }
    (map, markers)
}

pub fn run_pool_op(op: &str, input: &Value) -> Result<Value, String> {
    let chain: &ChainConfig = &chain_configs::BSC;
    match op {
        "pool.constants" => Ok(json!({
            "DEFAULTS": {
                "minTvlUsd": DEFAULTS_MIN_TVL_USD,
                "minNativeTvlBnb": DEFAULTS_MIN_NATIVE_TVL_BNB,
                "maxStaleSec": DEFAULTS_MAX_STALE_SEC,
                "quoteRateMinWbnb": DEFAULTS_QUOTE_RATE_MIN_WBNB,
            },
            "DEFAULTS_FROZEN": false,
            "REASONS": {
                "NO_POOL": REASONS_NO_POOL,
                "ZERO_LIQUIDITY": REASONS_ZERO_LIQUIDITY,
                "NO_QUOTE_RATE": REASONS_NO_QUOTE_RATE,
                "STALE_POOL": REASONS_STALE_POOL,
                "TVL_TOO_LOW": REASONS_TVL_TOO_LOW,
                "READ_ERROR": REASONS_READ_ERROR,
            },
            "REASONS_FROZEN": true,
            "ZERO": ZERO,
            "CHAINS_SAME_REF": true,
            "exportedKeys": [
                "CHAINS","DEFAULTS","REASONS","ZERO","anchorPool","createProvider",
                "discoverMainPool","discoverNativeRate","enumerateCandidates","human","lc",
                "readDecimals","readPoolSpot","readV2State","readV3State","resolveQuoteRateBnb",
                "resolveQuoteRatePool","sortTokens"
            ],
        })),
        "js.callExport" => {
            let fn_name = input.get("fn").and_then(|v| v.as_str()).unwrap_or("");
            let args = input.get("args").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            match fn_name {
                "sortTokens" => {
                    let a = args.first().map(js_string_value).unwrap_or_default();
                    let b = args.get(1).map(js_string_value).unwrap_or_default();
                    let r = sort_tokens(&a, &b);
                    Ok(json!(r))
                }
                "lc" => {
                    let a = args.first().cloned().unwrap_or(Value::Null);
                    Ok(Value::String(js_string_value(&a).to_lowercase()))
                }
                "human" => {
                    let raw = bigint_string_fixture(args.first().unwrap_or(&Value::Null));
                    let dec = f64_from_fixture(args.get(1).unwrap_or(&Value::Null)).unwrap_or(0.0) as u32;
                    Ok(enc_dec(&human_raw_str(&raw, dec)))
                }
                other => Err(format!("unknown pool fn {other}")),
            }
        }
        "pool.readDecimals" => {
            let script = input.get("providerScript").cloned().unwrap_or(Value::Null);
            let provider = ScriptedProvider::new(&script);
            let address = input.get("address").and_then(|v| v.as_str()).unwrap_or("");
            let mut cache = cache_from_seed(input.get("cacheSeed"));
            let block = parse_block_tag(input);
            let first = read_decimals_opt(&provider, address, cache.as_mut(), block)?;
            let mut out = Map::new();
            out.insert("first".to_string(), Value::from(first));
            if input.get("callTwice").and_then(|v| v.as_bool()).unwrap_or(false) {
                let second = read_decimals_opt(&provider, address, cache.as_mut(), block)?;
                out.insert("second".to_string(), Value::from(second));
            }
            out.insert("cache".to_string(), cache_to_json(&cache));
            out.insert(
                "calls".to_string(),
                Value::Array(provider.calls().iter().map(encode_call).collect()),
            );
            Ok(Value::Object(out))
        }
        "pool.readV2State" => {
            let script = input.get("providerScript").cloned().unwrap_or(Value::Null);
            let provider = ScriptedProvider::new(&script);
            let pair = input.get("pairAddress").and_then(|v| v.as_str()).unwrap_or("");
            let block = parse_block_tag(input);
            let r = read_v2_state(&provider, pair, block)?;
            Ok(json!({
                "result": {
                    "reserve0": enc_big_u(&r.reserve0),
                    "reserve1": enc_big_u(&r.reserve1),
                    "blockTimestampLast": enc_num(r.block_timestamp_last as f64),
                    "token0": r.token0,
                    "token1": r.token1,
                },
                "calls": provider.calls().iter().map(encode_call).collect::<Vec<_>>(),
            }))
        }
        "pool.readV3State" => {
            let script = input.get("providerScript").cloned().unwrap_or(Value::Null);
            let provider = ScriptedProvider::new(&script);
            let pool = input.get("poolAddress").and_then(|v| v.as_str()).unwrap_or("");
            let block = parse_block_tag(input);
            let r = read_v3_state(&provider, pool, block)?;
            Ok(json!({
                "result": {
                    "sqrtPriceX96": enc_big_u(&r.sqrt_price_x96),
                    "liquidity": enc_big_u(&r.liquidity),
                    "token0": r.token0,
                    "token1": r.token1,
                    "lastActivityTs": match r.last_activity_ts { Some(v) => enc_num(v as f64), None => Value::Null },
                },
                "calls": provider.calls().iter().map(encode_call).collect::<Vec<_>>(),
            }))
        }
        "pool.anchorPool" => {
            let script = input.get("providerScript").cloned().unwrap_or(Value::Null);
            let provider = ScriptedProvider::new(&script);
            let pool_val = input.get("pool").cloned().unwrap_or(Value::Null);
            let mut pool = pool_from_input(&pool_val);
            let mut cache = cache_from_seed(input.get("cacheSeed")).unwrap_or_default();
            let block = parse_block_tag(input);
            anchor_pool(&provider, &mut pool, &mut cache, block)?;
            let mut out_pool = pool_val.as_object().cloned().unwrap_or_default();
            out_pool.insert("token0".to_string(), Value::String(pool.token0.clone()));
            out_pool.insert("token1".to_string(), Value::String(pool.token1.clone()));
            out_pool.insert("decimals0".to_string(), Value::from(pool.decimals0));
            out_pool.insert("decimals1".to_string(), Value::from(pool.decimals1));
            match pool.version {
                2 => {
                    if let Some(r0) = &pool.reserve0 {
                        out_pool.insert("reserve0".to_string(), enc_big_u(r0));
                    }
                    if let Some(r1) = &pool.reserve1 {
                        out_pool.insert("reserve1".to_string(), enc_big_u(r1));
                    }
                    out_pool.insert("spot".to_string(), enc_dec_opt(pool.spot.as_ref()));
                    out_pool.insert(
                        "lastActivityTs".to_string(),
                        match pool.last_activity_ts {
                            Some(v) => enc_num(v as f64),
                            None => Value::Null,
                        },
                    );
                }
                _ => {
                    if let Some(sq) = &pool.sqrt_price_x96 {
                        out_pool.insert("sqrtPriceX96".to_string(), enc_big_u(sq));
                    }
                    if let Some(lq) = &pool.liquidity {
                        out_pool.insert("liquidity".to_string(), enc_big_u(lq));
                    }
                    out_pool.insert("spot".to_string(), enc_dec_opt(pool.spot.as_ref()));
                    out_pool.insert(
                        "lastActivityTs".to_string(),
                        match pool.last_activity_ts {
                            Some(v) => enc_num(v as f64),
                            None => Value::Null,
                        },
                    );
                }
            }
            let cache_val: Vec<Value> = cache.iter().map(|(k, v)| json!([k, v])).collect();
            Ok(json!({
                "pool": Value::Object(out_pool),
                "sameRef": true,
                "cache": cache_val,
                "calls": provider.calls().iter().map(encode_call).collect::<Vec<_>>(),
            }))
        }
        "pool.readPoolSpot" => {
            let script = input.get("providerScript").cloned().unwrap_or(Value::Null);
            let provider = ScriptedProvider::new(&script);
            let pool = pool_from_input(input.get("pool").unwrap_or(&Value::Null));
            let block = parse_block_tag(input);
            let (spot, state) = read_pool_spot(&provider, &pool, block)?;
            let state_val = match state {
                PoolSpotState::V2 {
                    reserve0,
                    reserve1,
                    block_timestamp_last,
                } => json!({
                    "reserve0": enc_big_u(&reserve0),
                    "reserve1": enc_big_u(&reserve1),
                    "blockTimestampLast": enc_num(block_timestamp_last as f64),
                }),
                PoolSpotState::V3 { sqrt_price_x96 } => {
                    json!({"sqrtPriceX96": enc_big_u(&sqrt_price_x96)})
                }
            };
            Ok(json!({
                "result": {"spot": enc_dec_opt(spot.as_ref()), "state": state_val},
                "calls": provider.calls().iter().map(encode_call).collect::<Vec<_>>(),
            }))
        }
        "pool.resolveQuoteRatePool" => {
            let script = input.get("providerScript").cloned().unwrap_or(Value::Null);
            let provider = ScriptedProvider::new(&script);
            let quote = input.get("quote").and_then(|v| v.as_str()).unwrap_or("");
            let (mut cache, markers) = parse_quote_cache_seed(input.get("cacheSeed"));
            let mut quote_decimals = QuoteDecimalsCache::new();
            let first = resolve_quote_rate_pool(&provider, chain, quote, &mut cache, &mut quote_decimals)?;
            let encode_entry = |entry: &Option<Arc<QuoteRateEntry>>| -> Value {
                match entry {
                    None => Value::Null,
                    Some(e) => {
                        for (q, marker_pool) in &markers {
                            if q == &e.pool.token && e.pool.quote.is_empty() {
                                return json!({"pool": marker_pool, "rate": enc_dec(&e.rate)});
                            }
                        }
                        encode_quote_entry(e)
                    }
                }
            };
            let mut out = Map::new();
            out.insert("first".to_string(), encode_entry(&first));
            let repeat = input.get("repeatCalls").and_then(|v| v.as_u64()).unwrap_or(0);
            let reload = input.get("reloadBetween").and_then(|v| v.as_bool()).unwrap_or(false);
            if repeat > 1 {
                let second = resolve_quote_rate_pool(&provider, chain, quote, &mut cache, &mut quote_decimals)?;
                let same_ref = match (&first, &second) {
                    (Some(a), Some(b)) => Arc::ptr_eq(a, b),
                    (None, None) => true,
                    _ => false,
                };
                out.insert("second".to_string(), encode_entry(&second));
                out.insert("sameRef".to_string(), Value::Bool(same_ref));
            }
            if reload {
                let mut cache2 = QuoteRateCache::new();
                let mut qd2 = QuoteDecimalsCache::new();
                let second = resolve_quote_rate_pool(&provider, chain, quote, &mut cache2, &mut qd2)?;
                out.insert("second".to_string(), encode_entry(&second));
                out.insert("reloaded".to_string(), Value::Bool(true));
            }
            let keys: Vec<Value> = cache.keys().map(|k| Value::String(k.clone())).collect();
            out.insert("cacheKeys".to_string(), Value::Array(keys));
            out.insert("cacheSize".to_string(), Value::from(cache.len()));
            out.insert(
                "calls".to_string(),
                Value::Array(provider.calls().iter().map(encode_call).collect()),
            );
            Ok(Value::Object(out))
        }
        "pool.resolveQuoteRateBnb" => {
            let script = input.get("providerScript").cloned().unwrap_or(Value::Null);
            let provider = ScriptedProvider::new(&script);
            let quote = input.get("quote").and_then(|v| v.as_str()).unwrap_or("");
            let mut cache = QuoteRateCache::new();
            let mut quote_decimals = QuoteDecimalsCache::new();
            let rate = resolve_quote_rate_bnb(&provider, chain, quote, &mut cache, &mut quote_decimals)?;
            let keys: Vec<Value> = cache.keys().map(|k| Value::String(k.clone())).collect();
            Ok(json!({
                "rate": enc_dec_opt(rate.as_ref()),
                "cacheKeys": keys,
                "calls": provider.calls().iter().map(encode_call).collect::<Vec<_>>(),
            }))
        }
        "pool.enumerateCandidates" => {
            let script = input.get("providerScript").cloned().unwrap_or(Value::Null);
            let provider = ScriptedProvider::new(&script);
            let token = input.get("token").and_then(|v| v.as_str()).unwrap_or("");
            let is_native = input.get("isNative").and_then(|v| v.as_bool()).unwrap_or(false);
            let extra_quotes: Option<Vec<String>> = input
                .get("extraQuotes")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect());
            let cands = enumerate_candidates(&provider, chain, token, is_native, extra_quotes.as_deref())?;
            Ok(json!({
                "candidates": cands.iter().map(|c| {
                    let mut m = Map::new();
                    m.insert("version".to_string(), Value::from(c.version));
                    m.insert("address".to_string(), Value::String(c.address.clone()));
                    m.insert("quote".to_string(), Value::String(c.quote.clone()));
                    m.insert("feeTier".to_string(), match c.fee_tier { Some(f) => Value::from(f), None => Value::Null });
                    if let Some(f) = &c.factory { m.insert("factory".to_string(), Value::String(f.clone())); }
                    m.insert("reason".to_string(), Value::Null);
                    Value::Object(m)
                }).collect::<Vec<_>>(),
                "calls": provider.calls().iter().map(encode_call).collect::<Vec<_>>(),
            }))
        }
        "pool.discoverMainPool" | "pool.discoverNativeRate" => {
            let script = input.get("providerScript").cloned().unwrap_or(Value::Null);
            let provider = ScriptedProvider::new(&script);
            let opts_val = input.get("options").cloned().unwrap_or_else(|| json!({}));
            let mut opts = DiscoverOptions::default();
            if let Some(s) = opts_val.get("bnbUsdStr").and_then(|x| x.as_str()) {
                opts.bnb_usd = Some(Decimal::from_str_with(DECIMAL60, s).unwrap_or_else(|_| Decimal::nan(DECIMAL60)));
            }
            opts.decimals_cache = cache_from_seed(opts_val.get("decimalsCacheSeed"));
            let (rates, _markers) = parse_quote_cache_seed(opts_val.get("quoteRatesSeed"));
            if opts_val.get("quoteRatesSeed").is_some() {
                opts.quote_rates = Some(rates);
            }
            opts.is_native = opts_val.get("isNative").and_then(|v| v.as_bool()).unwrap_or(false);
            opts.min_tvl_usd = opts_val.get("minTvlUsd").and_then(|v| f64_from_fixture(v));
            opts.min_native_tvl_bnb = opts_val.get("minNativeTvlBnb").and_then(|v| f64_from_fixture(v));
            opts.max_stale_sec = opts_val.get("maxStaleSec").and_then(|v| f64_from_fixture(v));
            opts.covered_pool_address = opts_val
                .get("coveredPoolAddress")
                .and_then(|v| v.as_str())
                .map(|s| s.to_lowercase());
            opts.extra_quotes = opts_val.get("extraQuotes").and_then(|v| v.as_array()).map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect()
            });
            let now_ms = input
                .get("nowMs")
                .and_then(|v| f64_from_fixture(v))
                .unwrap_or(0.0);
            let now_sec = (now_ms / 1000.0).floor() as i64;
            let mut quote_decimals = QuoteDecimalsCache::new();
            let result = if op == "pool.discoverMainPool" {
                let token = input.get("tokenAddress").and_then(|v| v.as_str()).unwrap_or("");
                discover_main_pool(&provider, chain, token, &mut opts, &mut quote_decimals, now_sec)?
            } else {
                discover_native_rate(&provider, chain, &mut opts, &mut quote_decimals, now_sec)?
            };
            let calls = provider.calls();
            let full = input.get("fullCalls").and_then(|v| v.as_bool()).unwrap_or(false);
            let calls_val = if full {
                json!({"calls": calls.iter().map(encode_call).collect::<Vec<_>>()})
            } else {
                json!({"callsSummary": summarize_calls(&calls)})
            };
            let mut out = json!({"result": encode_discovery_result(&result)});
            if let (Some(o), Some(cv)) = (out.as_object_mut(), calls_val.as_object()) {
                for (k, v) in cv {
                    o.insert(k.clone(), v.clone());
                }
            }
            Ok(out)
        }
        "pool.createProvider" => {
            let http_url = input
                .get("httpUrl")
                .and_then(|v| v.as_str())
                .unwrap_or("http://127.0.0.1:8545");
            let opts_val = input.get("opts").cloned().unwrap_or_else(|| json!({}));
            let custom_timeout = opts_val.get("fetchTimeoutMs").and_then(|v| f64_from_fixture(v));
            let p = create_provider(http_url, chain, custom_timeout);
            let p_default = create_provider(http_url, chain, None);
            let src_text = read_repo("src/collectors/external-market/pool-discovery.js");
            let has_ws = |prefix: &str, suffix: &str| -> bool {
                let mut rest = src_text.as_str();
                while let Some(pos) = rest.find(prefix) {
                    let after = &rest[pos + prefix.len()..];
                    let trimmed = after.trim_start();
                    if trimmed.starts_with(suffix) {
                        return true;
                    }
                    rest = &rest[pos + prefix.len()..];
                }
                false
            };
            Ok(json!({
                "timeoutMs": enc_num(p.timeout_ms as f64),
                "connTimeout": enc_num(p.conn_timeout_ms as f64),
                "defaultTimeoutMs": enc_num(p_default.timeout_ms as f64),
                "defaultConnTimeout": enc_num(p_default.conn_timeout_ms as f64),
                "ctorName": p.ctor_name,
                "ownKeyHasTimeout": p.own_key_has_timeout,
                "sourceLocks": {
                    "batchMaxCount1": has_ws("batchMaxCount:", "1") && p.batch_max_count == 1,
                    "staticNetworkTrue": has_ws("staticNetwork:", "true") && p.static_network,
                    "createsTimeoutClass": src_text.contains("new TimedJsonRpcProvider("),
                },
                "networkCalls": "none (staticNetwork:true constructor only)",
            }))
        }
        other => Err(format!("未知 pool op: {other}")),
    }
}
