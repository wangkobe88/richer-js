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
    assert_eq!(fmt_bnb(&JsVal::Null).unwrap(), "?");
    assert_eq!(fmt_bnb(&JsVal::Undefined).unwrap(), "?");
    assert_eq!(fmt_bnb(&JsVal::Number(0.1)).unwrap(), "0.100");
    assert_eq!(fmt_bnb(&JsVal::Number(0.01)).unwrap(), "0.010");
    assert_eq!(fmt_bnb(&JsVal::Number(0.009999)).unwrap(), "0.0100");
    assert_eq!(fmt_bnb(&JsVal::Number(0.0001)).unwrap(), "0.0001");
    assert_eq!(fmt_bnb(&JsVal::Number(0.0)).unwrap(), "0.0000");
    assert_eq!(fmt_bnb(&JsVal::Number(-1.0)).unwrap(), "-1.0000");
    assert_eq!(fmt_bnb(&JsVal::Number(f64::NAN)).unwrap(), "NaN");

    assert_eq!(fmt_bnb_fine(&JsVal::Null).unwrap(), "?");
    assert_eq!(fmt_bnb_fine(&JsVal::Undefined).unwrap(), "?");
    assert_eq!(fmt_bnb_fine(&JsVal::Number(0.0001)).unwrap(), "0.0001");
    assert_eq!(fmt_bnb_fine(&JsVal::Number(0.00009999)).unwrap(), "1.0e-4");
    assert_eq!(fmt_bnb_fine(&JsVal::Number(0.5)).unwrap(), "0.5000");
    assert_eq!(fmt_bnb_fine(&JsVal::Number(0.0)).unwrap(), "0.0e+0");
    assert_eq!(fmt_bnb_fine(&JsVal::Number(f64::NAN)).unwrap(), "NaN");

    assert_eq!(fmt_price(&JsVal::Null).unwrap(), "?");
    assert_eq!(fmt_price(&JsVal::Undefined).unwrap(), "?");
    assert_eq!(fmt_price(&JsVal::Number(2e-9)).unwrap(), "2.00e-9");
    assert_eq!(fmt_price(&JsVal::Number(1e-9)).unwrap(), "1.00e-9");
    assert_eq!(fmt_price(&JsVal::Number(6.467e-9)).unwrap(), "6.47e-9");
    assert_eq!(fmt_price(&JsVal::Number(0.0)).unwrap(), "0.00e+0");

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
    let st = build_cheat_state(&snap).unwrap();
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
    let st = build_cheat_state(&snap).unwrap();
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
    let st = build_cheat_state(&snap).unwrap();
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
    let st = build_cheat_state(&snap).unwrap();
    let text = state_text(&st);
    assert_eq!(text.encode_utf16().count(), 20048);
    assert_eq!(prop(&st, "promptChars").js_to_number(), 20048.0);
    assert!(matches!(prop(&prop(&st, "truncated"), "hardCap"), JsVal::Bool(true)));
    assert!(text.starts_with("⚠（材料超 20000 字符预算，尾部被硬截断——[PRECOMPUTED] 事实段完整可信）\n"));
}

fn derived_only_snap(derived: Value) -> JsVal {
    d(json!({
        "tokenMeta": {"address": "0xs1", "symbol": "S1", "name": "S1", "platform": "flap", "createdAt": null, "creatorAddress": null},
        "anchor": {"tickCount": 1},
        "capped": false,
        "ticks": [],
        "wallets": [],
        "derived": derived,
    }))
}

fn base_derived_ok() -> serde_json::Map<String, Value> {
    let mut m = serde_json::Map::new();
    m.insert("totalBuyBnb".into(), json!(0.1));
    m.insert("totalSellBnb".into(), json!(0.2));
    m.insert("buyN".into(), json!(1));
    m.insert("sellN".into(), json!(1));
    m.insert("walletCount".into(), json!(1));
    // JS full snapshot always carries these keys; null skips the guarded branches.
    for k in [
        "top1BuyPct", "top2BuyPct", "washPairCount", "noBuySellPct", "sameAmountWalletPct",
        "exactEqualBlockBuyPct", "postStallSpanSec", "burstLastGapSec", "pumpStablePoints",
        "top1HoldSupplyPct", "top1HoldCircPct", "top1Top2HoldSupplyPct", "top1Top2HoldCircPct",
        "creatorPeakHoldSupplyPct", "posHolderCount", "sameBlockHoldCircPct",
        "equalBandHoldCircPct", "nearSegTickN", "nearTail10TickN", "priceArc",
    ] {
        m.insert(k.into(), Value::Null);
    }
    m.insert("clusterRoundTripBlocks".into(), json!(0));
    m
}

#[test]
fn state_fmt_typeerror_branches_and_messages() {
    // fmtBnb: any non-nullish non-number throws x.toFixed
    for v in [
        json!("0.1"), json!(true), json!(false), json!({}), json!([]), json!([1]),
    ] {
        let e = fmt_bnb(&d(v.clone())).unwrap_err();
        assert_eq!(e.name, "TypeError");
        assert_eq!(e.message, "x.toFixed is not a function", "value {}", v);
    }
    // fmtBnbFine: branch comparison decides which method V8 names.
    let e = fmt_bnb_fine(&d(json!("0.1"))).unwrap_err();
    assert_eq!((e.name, e.message.as_str()), ("TypeError", "x.toFixed is not a function"));
    let e = fmt_bnb_fine(&d(json!(true))).unwrap_err();
    assert_eq!(e.message, "x.toFixed is not a function");
    let e = fmt_bnb_fine(&d(json!({}))).unwrap_err();
    assert_eq!(e.message, "x.toExponential is not a function");
    let e = fmt_bnb_fine(&d(json!([]))).unwrap_err();
    assert_eq!(e.message, "x.toExponential is not a function");
    let e = fmt_bnb_fine(&d(json!([1]))).unwrap_err();
    assert_eq!(e.message, "x.toFixed is not a function");
    // fmtPrice: p.toExponential
    for v in [json!("0.1"), json!(true), json!({}), json!([])] {
        let e = fmt_price(&d(v.clone())).unwrap_err();
        assert_eq!((e.name, e.message.as_str()), ("TypeError", "p.toExponential is not a function"), "value {}", v);
    }
    // Number NaN/Infinity still format (JS quirk preserved)
    assert_eq!(fmt_bnb(&d(json!({"$jsNumber": "Infinity"}))).unwrap(), "Infinity");
    assert_eq!(fmt_bnb_fine(&d(json!({"$jsNumber": "-Infinity"}))).unwrap(), "-Infinity");
    assert_eq!(fmt_price(&d(json!({"$jsNumber": "Infinity"}))).unwrap(), "Infinity");
}

#[test]
fn state_hold_sec_nan_and_b3_propagation() {
    // B2 minimal counterexample: first tick bad block_time + createdAt null + same-wallet buy/sell.
    let rows = vec![
        json!({
            "block_time": "bad", "block_number": 1, "log_index": 0, "trade_type": "buy",
            "bnb_amount": 0.1, "price_bnb": 1e-9, "price_outlier": false,
            "trader_address": "0xbbbb000000000000000000000000000000000001",
            "sender_address": "0xbbbb000000000000000000000000000000000001",
            "token_amount": 100, "quote_token": null,
        }),
        json!({
            "block_time": "2026-10-30T00:00:01.000Z", "block_number": 2, "log_index": 0, "trade_type": "buy",
            "bnb_amount": 0.2, "price_bnb": 1e-9, "price_outlier": false,
            "trader_address": "0xaaaa000000000000000000000000000000000001",
            "sender_address": "0xaaaa000000000000000000000000000000000001",
            "token_amount": 100, "quote_token": null,
        }),
        json!({
            "block_time": "2026-10-30T00:00:02.000Z", "block_number": 3, "log_index": 0, "trade_type": "sell",
            "bnb_amount": 0.05, "price_bnb": 1e-9, "price_outlier": false,
            "trader_address": "0xaaaa000000000000000000000000000000000001",
            "sender_address": "0xaaaa000000000000000000000000000000000001",
            "token_amount": 50, "quote_token": null,
        }),
    ];
    let mut meta = base_meta();
    meta["createdAt"] = json!(null);
    let snap = build(rows, meta, json!({}));
    let st = build_cheat_state(&snap).unwrap();
    let text = state_text(&st);
    assert!(text.contains("首卖距首买 NaN 秒"), "missing NaN hold sec:\n{}", text);

    // B3 string bnb -> TypeError x.toFixed is not a function
    let str_rows = vec![json!({
        "block_time": "2026-10-30T00:00:00.000Z", "block_number": 1, "log_index": 0, "trade_type": "buy",
        "bnb_amount": "0.1", "price_bnb": 1e-9, "price_outlier": false,
        "trader_address": "0xaaaa000000000000000000000000000000000001",
        "sender_address": "0xaaaa000000000000000000000000000000000001",
        "token_amount": 100, "quote_token": null,
    })];
    let snap = build(str_rows, base_meta(), json!({}));
    let e = build_cheat_state(&snap).unwrap_err();
    assert_eq!((e.name, e.message.as_str()), ("TypeError", "x.toFixed is not a function"));

    // direct toFixed expression labels & JS evaluation order
    let mut d1 = base_derived_ok();
    d1.insert("top1BuyPct".into(), json!("abc"));
    let e = build_cheat_state(&derived_only_snap(Value::Object(d1))).unwrap_err();
    assert_eq!(e.message, "d.top1BuyPct.toFixed is not a function");
    let mut d2 = base_derived_ok();
    d2.insert("top1BuyPct".into(), json!("abc"));
    d2.insert("top2BuyPct".into(), json!("xyz"));
    let e = build_cheat_state(&derived_only_snap(Value::Object(d2))).unwrap_err();
    assert_eq!(e.message, "d.top1BuyPct.toFixed is not a function");
    let mut d3 = base_derived_ok();
    d3.insert("top1BuyPct".into(), json!(0.5));
    d3.insert("top2BuyPct".into(), json!("xyz"));
    let e = build_cheat_state(&derived_only_snap(Value::Object(d3))).unwrap_err();
    assert_eq!(e.message, "d.top2BuyPct.toFixed is not a function");
    let mut d4 = base_derived_ok();
    d4.insert("priceArc".into(), json!({"first": 1e-9, "ath": 1e-9, "last": "abc", "athDt": 0}));
    let e = build_cheat_state(&derived_only_snap(Value::Object(d4))).unwrap_err();
    assert_eq!(e.message, "p.toExponential is not a function");
    let mut d5 = base_derived_ok();
    d5.insert("holdingsProfile".into(), json!([{
        "w": "0xaaaa000000000000000000000000000000000001", "supplyPct": "abc",
        "circPct": 1, "netTok": 100, "buyBnb": 0.1, "buyN": 1, "sellBnb": 0, "sellN": 0,
        "firstBuyDt": 0, "firstSellDt": null, "firstBuyBlock": 1
    }]));
    let e = build_cheat_state(&derived_only_snap(Value::Object(d5))).unwrap_err();
    assert_eq!(e.message, "e.supplyPct.toFixed is not a function");
    let mut d6 = base_derived_ok();
    d6.insert("exactEqualBlockBuyPct".into(), json!(1));
    d6.insert("exactEqualBlockClusters".into(), json!([{"firstDt": 0, "block": 1, "wallets": 2, "amt": "abc"}]));
    let e = build_cheat_state(&derived_only_snap(Value::Object(d6))).unwrap_err();
    assert_eq!(e.message, "c.amt.toFixed is not a function");
    let mut d7 = base_derived_ok();
    d7.insert("clusterRoundTripBlocks".into(), json!(1));
    d7.insert("clusterRoundTripPct".into(), json!(0.5));
    d7.insert("clusterRoundTripSellPct".into(), json!(0.5));
    d7.insert("clusterRoundTrips".into(), json!([{
        "kind": "equal", "label": "x", "wallets": 2, "firstDt": 0, "buyBnb": 0.1,
        "blocks": [{"dt": 0, "n": 2, "sellBnb": "abc"}]
    }]));
    let e = build_cheat_state(&derived_only_snap(Value::Object(d7))).unwrap_err();
    assert_eq!(e.message, "b.sellBnb.toFixed is not a function");
}
