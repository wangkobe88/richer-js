//! Unit tests for `cheat_state_builder` (formatting quirks, section layout,
//! truncation caps, hard cap and forbidden legacy sections).

use richer_analysis::cheat_snapshot::try_build_snapshot_from_rows;
use richer_analysis::cheat_state_builder::*;
use richer_analysis::jsutil::{decode_fixture, prop};
use richer_strategy::JsVal;
use serde_json::{json, Value};

fn d(v: Value) -> JsVal {
    decode_fixture(&v).unwrap()
}

fn state_text(state_val: &JsVal) -> String {
    prop(state_val, "state").js_to_string()
}

fn row(sec: f64, block: u64, log: u64, ty: &str, bnb: f64, trader: &str, sender: Option<&str>) -> Value {
    json!({
        "block_time": format!("2026-10-30T00:{:02}:{:05.2}Z", (sec / 60.0) as i64, sec % 60.0),
        "block_number": block,
        "log_index": log,
        "trade_type": ty,
        "bnb_amount": bnb,
        "price_bnb": 1e-9,
        "price_outlier": false,
        "trader_address": trader,
        "sender_address": sender,
        "token_amount": null,
        "quote_token": null,
    })
}

fn build(rows: Vec<Value>, meta: Value, opts: Value) -> JsVal {
    let rows_js = d(Value::Array(rows));
    let meta_js = d(meta);
    let opts_js = d(opts);
    try_build_snapshot_from_rows(&rows_js, &meta_js, &opts_js).unwrap()
}

fn base_meta() -> Value {
    json!({
        "address": "0xdead", "symbol": "T", "name": "T", "platform": "flap",
        "quoteToken": null, "createdAt": "2026-10-30T00:00:00.000Z",
        "creatorAddress": null, "totalSupply": 1e9,
    })
}

#[test]
fn state_fmt_table_quirks() {
    assert_eq!(fmt_bnb(&JsVal::Null), "?");
    assert_eq!(fmt_bnb(&JsVal::Undefined), "?");
    assert_eq!(fmt_bnb(&JsVal::Number(0.1)), "0.100");
    assert_eq!(fmt_bnb(&JsVal::Number(0.01)), "0.010");
    assert_eq!(fmt_bnb(&JsVal::Number(0.009999)), "0.0100");
    assert_eq!(fmt_bnb(&JsVal::Number(0.0001)), "0.0001");
    assert_eq!(fmt_bnb(&JsVal::Number(0.0)), "0.0000");
    assert_eq!(fmt_bnb(&JsVal::Number(-1.0)), "-1.0000");
    assert_eq!(fmt_bnb(&JsVal::Number(f64::NAN)), "NaN");

    assert_eq!(fmt_bnb_fine(&JsVal::Null), "?");
    assert_eq!(fmt_bnb_fine(&JsVal::Undefined), "?");
    assert_eq!(fmt_bnb_fine(&JsVal::Number(0.0001)), "0.0001");
    assert_eq!(fmt_bnb_fine(&JsVal::Number(0.00009999)), "1.0e-4");
    assert_eq!(fmt_bnb_fine(&JsVal::Number(0.5)), "0.5000");
    assert_eq!(fmt_bnb_fine(&JsVal::Number(0.0)), "0.0e+0");
    assert_eq!(fmt_bnb_fine(&JsVal::Number(f64::NAN)), "NaN");

    assert_eq!(fmt_price(&JsVal::Null), "?");
    assert_eq!(fmt_price(&JsVal::Undefined), "?");
    assert_eq!(fmt_price(&JsVal::Number(2e-9)), "2.00e-9");
    assert_eq!(fmt_price(&JsVal::Number(1e-9)), "1.00e-9");
    assert_eq!(fmt_price(&JsVal::Number(6.467e-9)), "6.47e-9");
    assert_eq!(fmt_price(&JsVal::Number(0.0)), "0.00e+0");

    assert_eq!(short_wallet(&JsVal::Null), "UNKNOWN");
    assert_eq!(short_wallet(&JsVal::Undefined), "UNKNOWN");
    assert_eq!(short_wallet(&JsVal::str("")), "UNKNOWN");
    assert_eq!(short_wallet(&JsVal::Number(0.0)), "UNKNOWN");
    // overlapping short string quirk: slice(0,6)+'…'+slice(-4)
    assert_eq!(short_wallet(&JsVal::str("0x123")), "0x123…x123");
    assert_eq!(
        short_wallet(&JsVal::str("0x8eda8b7b24130a1d4f2b8ab2cfdec41fd2e5482c")),
        "0x8eda…482c"
    );

    assert_eq!(fmt_dt(&JsVal::Null), "?");
    assert_eq!(fmt_dt(&JsVal::Undefined), "?");
    assert_eq!(fmt_dt(&JsVal::Number(0.0)), "t+0s");
    assert_eq!(fmt_dt(&JsVal::Number(5.0)), "t+5s");
    assert_eq!(fmt_dt(&JsVal::Number(-1.0)), "t+-1s");
    assert_eq!(fmt_dt(&JsVal::Number(f64::NAN)), "t+NaNs");
    assert_eq!(MAX_STATE_CHARS, 20000);
    assert_eq!(TICK_SHOW_MAX, 300);
    assert_eq!(TICK_HEAD_KEEP, 200);
    assert_eq!(WALLET_SHOW_MAX, 40);
}

#[test]
fn state_single_tick_sections_and_flags() {
    let rows = vec![row(0.0, 100, 0, "buy", 0.1, "0xaaaa000000000000000000000000000000000001", Some("0xaaaa000000000000000000000000000000000001"))];
    let snap = build(rows, base_meta(), json!({}));
    let st = build_cheat_state(&snap);
    let text = state_text(&st);
    let chars = text.encode_utf16().count() as f64;
    assert_eq!(prop(&st, "promptChars").js_to_number(), chars);
    let tr = prop(&st, "truncated");
    assert!(matches!(prop(&tr, "ticks"), JsVal::Bool(false)));
    assert!(matches!(prop(&tr, "wallets"), JsVal::Bool(false)));
    assert!(matches!(prop(&tr, "hardCap"), JsVal::Bool(false)));

    let sections = [
        "[TOKEN]\naddress=0xdead symbol=T name=T platform=flap",
        "created=2026-10-30T00:00:00.000Z creator=unknown",
        "聚合路由（GMGN）机制：",
        "[ANCHOR]\n本材料 = 截至第 1 笔 tick 的 as-of 切片。判定对象=截至此锚的盘面状态，不是 token 终身属性。",
        "[PRECOMPUTED]（代码端已算事实，直接采信）\n总买入 0.100 BNB / 1 笔；总卖出 0.0000 BNB / 0 笔",
        "独立钱包数（已剔除聚合路由伪钱包）: 1",
        "买入 top1 钱包占比 100.0%（分母=总买入，剔除 router 伪钱包；仅作盘面健康参考，不作作弊判据）",
        "单一钱包持仓集中度: 无正净持仓（无可主导筹码）",
        "活跃度数值: 窗口时长 未知 / 共 未知",
        "快进快出钱包（首买→首卖 <60s）: 0 个",
        "[TICKS]（链上真序 (block, log_index)；tx=交易哈希前 8 位——相同 tx= 的行=同一笔链上交易拆出的多个事件）\nt+0s BUY 0.100 @1.00e-9 w=0xaaaa…0001 blk=100",
        "[WALLETS]（按买入额降序；已剔除聚合路由伪钱包）\n0xaaaa…0001 买 0.100×1 卖 0.0000×0 首买@t+0s 首卖@? 末动@t+0s",
        "[判定指引]\n- [PRECOMPUTED] 统计是代码端计算的事实，直接采信",
    ];
    for s in sections {
        assert!(text.contains(s), "missing section snippet: {}", s);
    }
    // Legacy sections removed by design
    for forbidden in ["famous", "著名钱包", "同块簇持仓", "等额簇持仓", "活跃度档", "routerPct", "sbw="] {
        assert!(!text.contains(forbidden), "forbidden state text present: {}", forbidden);
    }
}

#[test]
fn state_token_special_notes_and_row_flags() {
    // quoteToken + creator + createTxHash + first tick fallback + capped anchor
    let mut meta = base_meta();
    meta["quoteToken"] = json!("0xq");
    meta["createdAt"] = json!("not-a-date");
    meta["creatorAddress"] = json!("0xCcCc000000000000000000000000000000000CcC");
    meta["createTxHash"] = json!("0xABCDEF1234567890");
    let rows = vec![
        json!({
            "block_time": "2026-10-30T00:00:00.000Z",
            "block_number": 1, "log_index": 0, "trade_type": "buy", "bnb_amount": 0.5,
            "price_bnb": 6.466907464e-9, "price_outlier": true,
            "trader_address": "0xcccc000000000000000000000000000000000ccc",
            "sender_address": "0xcccc000000000000000000000000000000000ccc",
            "token_amount": null, "quote_token": "0xq",
        }),
        json!({
            "block_time": "2026-10-30T00:00:01.000Z",
            "block_number": 2, "log_index": 0, "trade_type": "sell", "bnb_amount": 0.1,
            "price_bnb": 1e-9, "price_outlier": false,
            "trader_address": "0x1de460f363af910f51726def188f9004276bf4bc",
            "sender_address": null,
            "token_amount": null, "quote_token": "0xq",
        }),
    ];
    let snap = build(rows, meta, json!({"capped": true, "anchorTickCount": 20}));
    let st = build_cheat_state(&snap);
    let text = state_text(&st);
    assert!(text.contains("quote_token=0xq（非 BNB 计价盘：下列 bnb 金额已在写入时换算为 BNB 域"));
    assert!(text.contains("createTx=ABCDEF12"));
    assert!(text.contains("creator=0xCcCc…0CcC"));
    assert!(text.contains("⚠ token 创建时间缺失：t+Ns 基准退化为首 tick 时刻（非创建时刻）"));
    assert!(text.contains("截至第 20 笔 tick 的 as-of 切片（token 历史超拉数帽：窗口=最早一段+最近一段，中段未含——统计仅基于窗口内行）"));
    // OUTLIER + CREATOR flags concatenated with no space
    assert!(text.contains("[OUTLIER][CREATOR]"), "state tick line missing combined flags: {}", text);
    // unresolved sender via router wallet -> UNRESOLVED*
    assert!(text.contains("w=UNRESOLVED*"));
    assert!(text.contains("⚠ sender 未解析行 1/2"));
    assert!(text.contains("价格离群(outlier)行 1 笔"));
    // priceArc skips the outlier row (first=1e-9 @t+1s, ath=1e-9 @t+1s, last=1e-9 -> 0.0%)
    assert!(text.contains("价格拱（仅可靠价行 price_outlier=false）: 首 1.00e-9 → ATH 1.00e-9（t+1s）→ 末 1.00e-9（较 ATH 0.0%）"), "{}", text);
}

#[test]
fn state_tick_and_wallet_truncation() {
    // 400 ticks with 400 distinct wallets
    let mut rows: Vec<Value> = Vec::new();
    for i in 0..400u64 {
        let w = format!("0x{:040x}", i + 1);
        rows.push(json!({
            "block_time": format!("2026-10-30T00:{:02}:{:02}.000Z", i / 60, i % 60),
            "block_number": 100 + i,
            "log_index": 0,
            "trade_type": if i % 2 == 0 { "buy" } else { "sell" },
            "bnb_amount": 0.1,
            "price_bnb": 1e-9,
            "price_outlier": false,
            "trader_address": w,
            "sender_address": w,
            "token_amount": null,
            "quote_token": null,
        }));
    }
    let snap = build(rows, base_meta(), json!({}));
    let st = build_cheat_state(&snap);
    let text = state_text(&st);
    let tr = prop(&st, "truncated");
    assert!(matches!(prop(&tr, "ticks"), JsVal::Bool(true)));
    assert!(matches!(prop(&tr, "wallets"), JsVal::Bool(true)));
    assert!(matches!(prop(&tr, "hardCap"), JsVal::Bool(false)));
    assert!(text.contains("（共 400 笔，超展示帽：保留最早 200 笔 + 最近 100 笔，中段省略——[PRECOMPUTED] 统计仍基于全窗口）"));
    assert!(text.contains("（共 400 个钱包，按买入额保留 top 40）"));
    let tick_lines = text
        .lines()
        .filter(|l| l.starts_with("t+") && (l.contains(" BUY ") || l.contains(" SELL ")))
        .count();
    assert_eq!(tick_lines, 300);
    // oldest 200 + newest 100 shown: blk=100 and blk=499 present, blk=300 and blk=399 absent
    assert!(text.contains(" blk=100"));
    assert!(text.contains(" blk=499"));
    assert!(!text.contains(" blk=300 "));
    assert!(!text.contains(" blk=399 "));
    // wallet lines: after [WALLETS] header until [判定指引]
    let wallets_part = text.split("[WALLETS]").nth(1).unwrap().split("[判定指引]").next().unwrap();
    let wlines: Vec<&str> = wallets_part.lines().filter(|l| l.contains(" 买 ")).collect();
    assert_eq!(wlines.len(), 40);
}

#[test]
fn state_hard_cap_20048_and_prefix() {
    let mut meta = base_meta();
    meta["name"] = json!("X".repeat(30000));
    let rows = vec![row(0.0, 1, 0, "buy", 0.1, "0xaaaa000000000000000000000000000000000001", Some("0xaaaa000000000000000000000000000000000001"))];
    let snap = build(rows, meta, json!({}));
    let st = build_cheat_state(&snap);
    let text = state_text(&st);
    assert_eq!(text.encode_utf16().count(), 20048);
    assert_eq!(prop(&st, "promptChars").js_to_number(), 20048.0);
    assert!(matches!(prop(&prop(&st, "truncated"), "hardCap"), JsVal::Bool(true)));
    assert!(text.starts_with("⚠（材料超 20000 字符预算，尾部被硬截断——[PRECOMPUTED] 事实段完整可信）\n"));
}
