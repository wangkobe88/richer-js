//! `token-lifecycle-backfill` — 代币生命周期分类离线回填（只产出派生 run，不改
//! 实验配置/信号/成交；实体表 `token_lifecycle_runs` / `token_lifecycle_segments`）。
//!
//! 用法：
//!   richer-cli token-lifecycle-backfill --experiment <id> --token <addr>
//!        [--config <lifecycle.json>] [--from ISO --to ISO] [--commit]
//!
//! 分类定义来源：`--config` 文件 > 实验 `config.tokenLifecycle`。
//! 回放走与 BacktestEngine 同款链上真序与 FA.processTick；区块 N 的类别在进入 N 时
//! 用截至 N-1 的因子快照确定（首块用首笔 tick 后已知因子播种，同引擎）。

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use richer_engine::r#abstract::live::adapters::prod::{
    PgFilter, PostgrestStore, SelectSpec, StdEnvConfig,
};
use richer_engine::traits::TokenLifecycleRepo;
use richer_fa::types::{FaTick, ProcessOptions, TokenInfo};
use richer_fa::{FaConfig, FactorAggregator, SharedFaState};
use richer_strategy::strategy::token_lifecycle::{
    compile_token_lifecycle_config, validate_token_type_refs_against, LifecycleSegmentBuilder,
    LifecycleSegment, TokenLifecycleTracker,
};
use serde_json::{json, Value};

fn arg<'a>(args: &'a [String], name: &str) -> Option<&'a str> {
    args.iter()
        .position(|a| a == name)
        .and_then(|i| args.get(i + 1))
        .map(|s| s.as_str())
}

fn flag(args: &[String], name: &str) -> bool {
    args.iter().any(|a| a == name)
}

fn block_ms(row: &Value) -> Option<f64> {
    let jv = richer_backtest::js_json::from_serde_value(row);
    let bt = jv.get("block_time")?;
    if !bt.truthy() {
        return None;
    }
    let ms = richer_backtest::time_iso::js_date_value_ms(Some(bt));
    if ms.is_finite() {
        Some(ms)
    } else {
        None
    }
}

fn fetch_ticks(
    store: &PostgrestStore,
    token: &str,
    from: Option<&str>,
    to: Option<&str>,
) -> Result<Vec<Value>, String> {
    const PAGE: usize = 5000;
    let mut rows: Vec<Value> = Vec::new();
    let mut offset = 0usize;
    loop {
        let mut spec = SelectSpec::new()
            .columns(
                "block_time, block_number, log_index, trade_type, price_bnb, bnb_amount, token_amount, sender_address, trader_address, tx_hash, price_outlier",
            )
            .eq("token_address", token)
            .order("block_time", true)
            .limit(PAGE)
            .offset(offset);
        if let Some(f) = from {
            spec = spec.filter(PgFilter::gte("block_time", f));
        }
        if let Some(t) = to {
            spec = spec.filter(PgFilter::lte("block_time", t));
        }
        let page = store
            .select_rows("wss_price_ticks", &spec)
            .map_err(|e| format!("ticks 查询失败: {}", e.message))?;
        let n = page.len();
        rows.extend(page);
        offset += n;
        if n < PAGE {
            break;
        }
    }
    rows.sort_by(|a, b| {
        let ba = a.get("block_number").and_then(|v| v.as_i64()).unwrap_or(0);
        let bb = b.get("block_number").and_then(|v| v.as_i64()).unwrap_or(0);
        let la = a.get("log_index").and_then(|v| v.as_i64()).unwrap_or(0);
        let lb = b.get("log_index").and_then(|v| v.as_i64()).unwrap_or(0);
        ba.cmp(&bb).then_with(|| la.cmp(&lb))
    });
    Ok(rows)
}

fn jsonval_str(v: Option<&richer_backtest::js_json::JsonValue>) -> Option<String> {
    match v {
        Some(richer_backtest::js_json::JsonValue::String(s)) if !s.is_empty() => Some(s.clone()),
        Some(other) if other.truthy() => Some(other.js_to_string()),
        _ => None,
    }
}

fn jsonval_num(v: Option<&richer_backtest::js_json::JsonValue>) -> Option<f64> {
    let n = v?.js_to_number();
    if n.is_finite() && n > 0.0 {
        Some(n)
    } else {
        None
    }
}

fn segment_row(run_id: i64, seg: &LifecycleSegment) -> Value {
    let mut ev = serde_json::Map::new();
    for (k, v) in &seg.evidence {
        ev.insert(k.clone(), v.clone());
    }
    json!({
        "run_id": run_id,
        "token_address": seg.token_address,
        "token_type": seg.token_type,
        "label": seg.label,
        "family": seg.family,
        "start_block": seg.start_block,
        "start_time": richer_engine::traits::iso_from_ms(seg.start_time as f64),
        "end_block": seg.end_block,
        "end_time": richer_engine::traits::iso_from_ms(seg.end_time as f64),
        "rule": seg.rule,
        "evidence": Value::Object(ev),
    })
}

fn run(args: &[String]) -> Result<i32, String> {
    let experiment_id = arg(args, "--experiment")
        .ok_or("用法: token-lifecycle-backfill --experiment <id> --token <addr> [--config <json>] [--from ISO --to ISO] [--commit]")?;
    let token = arg(args, "--token")
        .ok_or("用法: token-lifecycle-backfill --experiment <id> --token <addr> [--config <json>] [--from ISO --to ISO] [--commit]")?;

    let env = StdEnvConfig::from_process().with_dotenv_file("config/.env");
    let store = PostgrestStore::from_env_concurrent(&env)
        .map_err(|e| format!("DB 配置错误: {e}"))?;

    // 1. 实验配置
    let exp_row = store
        .select_single(
            "experiments",
            &SelectSpec::new()
                .columns("id,config")
                .eq("id", experiment_id)
                .limit(1),
        )
        .map_err(|e| format!("实验读取失败: {}", e.message))?
        .ok_or_else(|| format!("实验不存在: {experiment_id}"))?;
    let lifecycle_raw: Value = match arg(args, "--config") {
        Some(path) => {
            let text = std::fs::read_to_string(path)
                .map_err(|e| format!("读取分类配置失败 {path}: {e}"))?;
            serde_json::from_str(&text).map_err(|e| format!("分类配置 JSON 解析失败: {e}"))?
        }
        None => exp_row
            .get("config")
            .and_then(|c| c.get("tokenLifecycle"))
            .cloned()
            .ok_or("实验 config.tokenLifecycle 不存在，且未提供 --config")?,
    };

    let known_keys: std::collections::HashSet<String> = richer_strategy::FactorKeySets::baseline()
        .fa
        .iter()
        .filter_map(|v| match v {
            richer_strategy::js_value::JsValue::String(s) => Some(s.to_string()),
            _ => None,
        })
        .collect();
    let cfg = compile_token_lifecycle_config(&lifecycle_raw, Some(&known_keys))?
        .ok_or("tokenLifecycle 配置为关闭")?;
    for t in richer_strategy::strategy::point_types() {
        if let Some(expr) = &t.condition_v2 {
            validate_token_type_refs_against(&cfg, &t.id, expr)?;
        }
    }

    // 2. token_create → 派生 meta
    let create_row = store
        .select_single(
            "wss_events",
            &SelectSpec::new()
                .columns("block_time,platform,payload")
                .eq("kind", "token_create")
                .eq("token_address", token)
                .order("block_time", true)
                .limit(1),
        )
        .map_err(|e| format!("token_create 查询失败: {}", e.message))?
        .ok_or_else(|| format!("找不到 token_create: {token}"))?;
    let payload_js = create_row
        .get("payload")
        .map(|v| richer_backtest::js_json::from_serde_value(v))
        .unwrap_or(richer_backtest::js_json::JsonValue::Null);
    let block_time_js = create_row
        .get("block_time")
        .map(|v| richer_backtest::js_json::from_serde_value(v))
        .unwrap_or(richer_backtest::js_json::JsonValue::Null);
    let platform_js = create_row
        .get("platform")
        .map(|v| richer_backtest::js_json::from_serde_value(v))
        .unwrap_or(richer_backtest::js_json::JsonValue::Null);
    let meta = richer_backtest::pure::token_meta_from_create_payload(
        Some(&platform_js),
        Some(&payload_js),
        Some(&block_time_js),
    );

    // 3. FA 注册
    let fa_cfg = FaConfig::from_json(&json!({
        "fourmemeWs": {},
        "maintainClassifierTracks": false,
    }));
    let mut fa = FactorAggregator::new(fa_cfg, Arc::new(Mutex::new(SharedFaState::default())));
    let create_ms = block_ms(&create_row).unwrap_or(0.0);
    let created_at_ms = jsonval_num(meta.get("createdAtSec"))
        .map(|s| s * 1000.0)
        .unwrap_or(create_ms);
    let token_info = TokenInfo {
        created_at_ms: Some(created_at_ms),
        total_supply: jsonval_num(meta.get("totalSupply")),
        name: jsonval_str(meta.get("name")),
        symbol: jsonval_str(meta.get("symbol")),
        creator_address: jsonval_str(meta.get("creator")),
        create_tx_hash: jsonval_str(meta.get("createTxHash")),
        platform: jsonval_str(meta.get("platform")),
        launch_price_bnb: jsonval_num(meta.get("launchPriceBnb")),
        graduation_threshold_bnb: jsonval_num(meta.get("graduationThresholdBnb")),
    };
    fa.register_token(token, &token_info, created_at_ms);

    // 4. ticks
    let rows = fetch_ticks(&store, token, arg(args, "--from"), arg(args, "--to"))?;
    if rows.is_empty() {
        return Err(format!("窗口内无 tick: {token}"));
    }
    // 按区块分组（链上真序）
    struct Block {
        bn: i64,
        time: f64,
        ticks: Vec<Value>,
    }
    let mut blocks: Vec<Block> = Vec::new();
    for r in &rows {
        let bn = match r.get("block_number") {
            Some(Value::Number(n)) => n.as_i64(),
            Some(Value::String(s)) => s.parse::<i64>().ok(),
            _ => None,
        };
        let Some(bn) = bn else { continue };
        let Some(ts) = block_ms(r) else { continue };
        let last_same = blocks.last().map(|b| b.bn == bn).unwrap_or(false);
        if !last_same {
            blocks.push(Block {
                bn,
                time: ts,
                ticks: Vec::new(),
            });
        }
        blocks.last_mut().unwrap().ticks.push(r.clone());
    }
    if blocks.is_empty() {
        return Err(format!("窗口内无有效区块: {token}"));
    }

    let mut tracker = TokenLifecycleTracker::default();
    let mut builder = LifecycleSegmentBuilder::default();
    let process_row = |r: &Value, fa: &mut FactorAggregator| -> Result<(), String> {
        let outlier = matches!(r.get("price_outlier"), Some(Value::Bool(true)));
        if outlier {
            return Ok(());
        }
        let ts = block_ms(r).unwrap_or(0.0);
        let bnb = r.get("bnb_amount").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let price = r.get("price_bnb").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let ta = r
            .get("token_amount")
            .and_then(|v| v.as_f64())
            .filter(|v| v.is_finite() && *v != 0.0)
            .unwrap_or_else(|| if price != 0.0 { bnb / price } else { 0.0 });
        let mut tick_val = r.clone();
        if let Some(o) = tick_val.as_object_mut() {
            o.insert("timestamp".into(), json!(ts));
            o.insert("token_amount".into(), json!(ta));
            o.insert("price_usd".into(), Value::Null);
        }
        let fa_tick = FaTick::from_json(&tick_val);
        fa.process_tick(
            &fa_tick,
            ProcessOptions {
                emit_factors: false,
                defer_wallet: false,
            },
        )
        .map(|_| ())
        .map_err(|e| format!("processTick 失败: {}", e.message()))
    };

    let mut prev_block_time: Option<f64> = None;
    let mut last_time: f64 = 0.0;
    for (bi, blk) in blocks.iter().enumerate() {
        if bi == 0 {
            // 首块：先喂首笔 tick，再播种创建区块
            process_row(&blk.ticks[0], &mut fa)?;
            let fr = fa
                .build_factor_map(token, blk.time)
                .map(|m| richer_engine::factor_adapter::adapter_for_frame(&m))
                .unwrap_or(richer_strategy::js_value::FactorResults::empty_object());
            let st = tracker.observe(token, &cfg, blk.bn, &fr);
            builder.observe(token, blk.bn, blk.time.round() as i64, &st);
            for r in blk.ticks.iter().skip(1) {
                process_row(r, &mut fa)?;
            }
        } else {
            let prev_t = prev_block_time.unwrap_or(blk.time);
            let fr = fa
                .build_factor_map(token, prev_t)
                .map(|m| richer_engine::factor_adapter::adapter_for_frame(&m))
                .unwrap_or(richer_strategy::js_value::FactorResults::empty_object());
            let st = tracker.observe(token, &cfg, blk.bn, &fr);
            builder.observe(token, blk.bn, blk.time.round() as i64, &st);
            for r in &blk.ticks {
                process_row(r, &mut fa)?;
            }
        }
        prev_block_time = Some(blk.time);
        last_time = blk.time;
    }

    let mut segments = builder.close_all();
    segments.retain(|s| s.token_address == token);
    // 仅末段（未闭合段）end 取最后观察时刻 +1ms；已闭合段保留各自切换时刻。
    if let Some(last) = segments.last_mut() {
        last.end_time = last_time.round() as i64 + 1;
    }
    println!(
        "回填 {}: {} 区块 → {} 段（{}）",
        token,
        blocks.len(),
        segments.len(),
        cfg.version
    );
    for s in &segments {
        println!(
            "  #{}-{} {} ({}) {}",
            s.start_block, s.end_block, s.token_type, s.label, s.rule
        );
    }
    if !flag(args, "--commit") {
        println!("dry-run：未写库（加 --commit 写入派生 run）");
        return Ok(0);
    }
    let run_id = store
        .ensure_lifecycle_run(experiment_id, &cfg.version, &lifecycle_raw, "backfill")
        .map_err(|e| format!("ensure_lifecycle_run 失败: {e}"))?;
    let seg_rows: Vec<Value> = segments.iter().map(|s| segment_row(run_id, s)).collect();
    store
        .upsert_lifecycle_segments(run_id, &seg_rows)
        .map_err(|e| format!("write lifecycle segments 失败: {e}"))?;
    store
        .update_rows(
            "token_lifecycle_runs",
            &[PgFilter::eq("id", run_id.to_string())],
            &json!({"status": "completed"}),
            false,
        )
        .map_err(|e| format!("标记 run completed 失败: {}", e.message))?;
    println!("已写入 run={run_id} version={}", cfg.version);
    Ok(0)
}

pub fn run_cli_subcommand(args: &[String]) -> i32 {
    if args.iter().any(|a| a == "--help" || a == "-h") {
        println!(
            "用法: richer-cli token-lifecycle-backfill --experiment <id> --token <addr> [--config <json>] [--from ISO --to ISO] [--commit]"
        );
        return 0;
    }
    match run(args) {
        Ok(code) => code,
        Err(e) => {
            eprintln!("FAIL: {e}");
            1
        }
    }
}

#[allow(dead_code)]
fn _unused(_: BTreeMap<String, String>) {}
