//! `backfill-token-creates` CLI contract (spec §10.6).

use serde_json::{json, Map, Value};

use crate::config::{
    EnvConfig, Platform, FM_DEFAULT_TOKEN_MANAGER_V2,
    FL_DEFAULT_PORTAL,
};
use crate::event_decode::{parse_fl_token_created_info, parse_fm_token_create_info};
use crate::sinks::{Callbacks, ChainRpc, DbClient, Logger, RawLog, SelectQuery};
use crate::token_create_backfill::{
    backfill_missed_token_creates, BackfillConfig, BackfillOpts,
};
use crate::topic0::{FL_TOKEN_CREATED_TOPIC0, FM_TOKEN_CREATE_TOPIC0};
use crate::types::{iso_from_ms, js_number_of, parse_int_hex, truthy};

#[derive(Debug, Clone, PartialEq)]
pub struct CliArgs {
    pub from_block: u64,
    pub to_block: u64,
    pub platforms: Vec<Platform>,
    pub dry: bool,
}

pub fn parse_args(args: &[String]) -> Result<CliArgs, String> {
    // Mirror scripts/backfill-token-creates.cjs:
    //   const argVal = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
    //   const DRY = args.includes('--dry');
    //   const PLATFORMS = (argVal('--platforms') || 'fourmeme,flap').split(',').map(s=>s.trim()).filter(Boolean);
    let arg_val = |k: &str| -> Option<String> {
        args.iter()
            .position(|a| a == k)
            .and_then(|i| args.get(i + 1).cloned())
    };
    let from = arg_val("--from-block");
    let to = arg_val("--to-block");
    let dry = args.iter().any(|a| a == "--dry");
    if from.is_none() || to.is_none() {
        return Err(
            "用法: node scripts/backfill-token-creates.cjs --from-block <n> --to-block <n> [--platforms fourmeme,flap] [--dry]"
                .to_string(),
        );
    }
    let from_s = from.unwrap_or_default();
    let to_s = to.unwrap_or_default();
    // JS: const FROM_BLOCK = Number(FROM); const TO_BLOCK = Number(TO);
    //     if (!Number.isInteger(FROM_BLOCK) || !Number.isInteger(TO_BLOCK) || FROM_BLOCK < 0 || FROM_BLOCK > TO_BLOCK)
    let from_num = richer_core::jsnum::string_to_number(&from_s);
    let to_num = richer_core::jsnum::string_to_number(&to_s);
    let valid = |x: f64| x.is_finite() && x.fract() == 0.0 && x >= 0.0 && x <= u64::MAX as f64;
    if !valid(from_num) || !valid(to_num) || from_num > to_num {
        return Err(format!(
            "FATAL --from-block/--to-block 非法: {} ~ {}",
            from_s, to_s
        ));
    }
    let plat_str = arg_val("--platforms")
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "fourmeme,flap".to_string());
    let mut platforms: Vec<Platform> = Vec::new();
    for part in plat_str.split(',') {
        let p = part.trim();
        if p.is_empty() {
            continue;
        }
        match p {
            "fourmeme" => platforms.push(Platform::Fourmeme),
            "flap" => platforms.push(Platform::Flap),
            other => {
                return Err(format!(
                    "FATAL 未知平台: {}（仅支持 fourmeme/flap）",
                    other
                ))
            }
        }
    }
    Ok(CliArgs {
        from_block: from_num as u64,
        to_block: to_num as u64,
        platforms,
        dry,
    })
}

#[derive(Debug, Clone)]
pub struct CliOutcome {
    pub head: u64,
    pub rows: Vec<Value>,
    pub summaries: Vec<Value>,
    pub wrote: usize,
    pub readback: usize,
    pub dry: bool,
}

struct CollectCallbacks {
    rows: Vec<Value>,
    platform: Platform,
}

impl Callbacks for CollectCallbacks {
    fn has_on_backfill_token_create(&self) -> bool {
        true
    }
    fn on_backfill_token_create(&mut self, info: &Value) {
        let token_address = if truthy(info.get("token")) {
            info.get("token").cloned().unwrap_or(Value::Null)
        } else {
            Value::Null
        };
        let block_time = if truthy(info.get("blockTimeMs")) {
            Value::String(iso_from_ms(js_number_of(info.get("blockTimeMs"))))
        } else {
            Value::Null
        };
        let mut m = Map::new();
        m.insert("kind".into(), Value::String("token_create".into()));
        m.insert(
            "platform".into(),
            Value::String(self.platform.as_str().into()),
        );
        m.insert("token_address".into(), token_address);
        m.insert("block_time".into(), block_time);
        m.insert("payload".into(), info.clone());
        self.rows.push(Value::Object(m));
    }
}

fn fixed_config() -> BackfillConfig {
    BackfillConfig {
        enabled: true,
        max_blocks: 20000.0,
        overlap_blocks: 0.0,
        chunk_blocks: 5000.0,
        rpc_url: None,
    }
}

/// Run the CLI flow with injected transports (zero network in tests).
pub fn run_backfill_cli(
    args: &CliArgs,
    rpc: &mut dyn ChainRpc,
    db: &mut dyn DbClient,
    _env: &EnvConfig,
    logger: &dyn Logger,
) -> Result<CliOutcome, String> {
    // JS main(): const head = await provider.getBlockNumber(); prints block range/head.
    let head = rpc.get_block_number()?;
    logger.info(&format!(
        "块区间 {}→{}（当前 head={}，dry={}，platforms={}）",
        args.from_block,
        args.to_block,
        head,
        args.dry,
        args.platforms
            .iter()
            .map(|p| p.as_str())
            .collect::<Vec<_>>()
            .join(",")
    ));
    let mut rows: Vec<Value> = Vec::new();
    let mut summaries: Vec<Value> = Vec::new();
    // JS runs fourmeme block first, then flap block (order fixed regardless of
    // --platforms order).
    let mut order: Vec<Platform> = Vec::new();
    if args.platforms.contains(&Platform::Fourmeme) {
        order.push(Platform::Fourmeme);
    }
    if args.platforms.contains(&Platform::Flap) {
        order.push(Platform::Flap);
    }
    for platform in &order {
        let (addresses, topic0, platform_str) = match platform {
            Platform::Fourmeme => (
                vec![FM_DEFAULT_TOKEN_MANAGER_V2.to_string()],
                FM_TOKEN_CREATE_TOPIC0.to_string(),
                "fourmeme".to_string(),
            ),
            Platform::Flap => (
                vec![FL_DEFAULT_PORTAL.to_string()],
                FL_TOKEN_CREATED_TOPIC0.to_string(),
                "flap".to_string(),
            ),
        };
        let plat = *platform;
        let mut decode_log = move |log_like: &Value, block_time_ms: f64| -> Result<Option<Value>, String> {
            let data = match log_like.get("data") {
                Some(Value::String(s)) if !s.is_empty() => s.clone(),
                _ => "0x".to_string(),
            };
            let bn = parse_int_hex(log_like.get("blockNumber"));
            let tx_hash = log_like.get("transactionHash").and_then(|v| v.as_str());
            match plat {
                Platform::Fourmeme => {
                    parse_fm_token_create_info(&data, bn, block_time_ms, tx_hash).map(Some)
                }
                Platform::Flap => {
                    parse_fl_token_created_info(&data, bn, block_time_ms, tx_hash).map(Some)
                }
            }
        };
        let mut callbacks = CollectCallbacks {
            rows: Vec::new(),
            platform: plat,
        };
        let range_override = json!({
            "fromBlock": args.from_block,
            "toBlock": args.to_block
        });
        let opts = BackfillOpts {
            platform: platform_str,
            module_name: "backfill-token-creates".to_string(),
            addresses,
            topic0,
            decode_log: &mut decode_log,
            callbacks: &mut callbacks,
            logger,
            config: fixed_config(),
            rpc: Some(rpc),
            db: Some(db),
            dry_run: false,
            range_override: Some(range_override),
        };
        let summary = backfill_missed_token_creates(opts)?;
        summaries.push(summary);
        rows.extend(callbacks.rows);
    }
    if args.dry {
        return Ok(CliOutcome {
            head,
            rows,
            summaries,
            wrote: 0,
            readback: 0,
            dry: true,
        });
    }
    let mut wrote = 0usize;
    if !rows.is_empty() {
        let mut i = 0usize;
        while i < rows.len() {
            let end = std::cmp::min(i + 100, rows.len());
            db.insert("wss_events", &rows[i..end])
                .map_err(|e| format!("wss_events 写入失败: {}", e.message))?;
            wrote += end - i;
            i = end;
        }
    }
    let mut readback = 0usize;
    if !rows.is_empty() {
        // JS: const addrs = rows.map((r) => r.token_address); (no dedupe)
        let addrs: Vec<String> = rows
            .iter()
            .map(|r| match r.get("token_address") {
                Some(Value::String(s)) => s.clone(),
                Some(Value::Null) | None => "null".to_string(),
                Some(other) => other.to_string(),
            })
            .collect();
        let mut i = 0usize;
        while i < addrs.len() {
            let end = std::cmp::min(i + 50, addrs.len());
            let batch: Vec<Value> = addrs[i..end]
                .iter()
                .map(|a| Value::String(a.clone()))
                .collect();
            let q = SelectQuery::new("wss_events", &["token_address"])
                .eq("kind", Value::String("token_create".to_string()))
                .r#in("token_address", batch);
            let data = db
                .select(&q)
                .map_err(|e| format!("回读失败: {}", e.message))?;
            readback += data.len();
            i = end;
        }
    }
    let _: &dyn Fn(&RawLog) = &|_| {};
    Ok(CliOutcome {
        head,
        rows,
        summaries,
        wrote,
        readback,
        dry: false,
    })
}
