//! Port of `src/market-analysis/cheat-state-builder.js` (baseline 093732b3).
//! Pure snapshot → Jev prompt text (frozen v1 state builder; retried for
//! tools/rollback/parity; v2 factor mode never builds state).

use richer_core::jsnum;
use richer_strategy::JsVal;

use crate::cheat_snapshot::is_router_wallet;
use crate::engine_contract::JsThrowError;
use crate::jsutil::{js_gt, js_gte, js_to_fixed_str_expr, prop, round};

pub const MAX_STATE_CHARS: usize = 20000;
pub const TICK_SHOW_MAX: usize = 300;
pub const TICK_HEAD_KEEP: usize = 200;
pub const WALLET_SHOW_MAX: usize = 40;

fn to_fixed_js(x: f64, d: u32) -> String {
    jsnum::to_fixed(x, Some(&jsnum::JsValue::Number(d as f64))).unwrap_or_else(|e| e.to_string())
}

fn to_exp_js(x: f64, d: u32) -> String {
    jsnum::to_exponential(x, Some(&jsnum::JsValue::Number(d as f64)))
        .unwrap_or_else(|e| e.to_string())
}

fn num_tpl(v: &JsVal) -> String {
    match v {
        JsVal::Undefined => "undefined".to_string(),
        JsVal::Null => "null".to_string(),
        other => other.js_to_string(),
    }
}

fn num_str_or_q(v: &JsVal) -> String {
    match v {
        JsVal::Null | JsVal::Undefined => "?".to_string(),
        other => other.js_to_string(),
    }
}

fn val_is_nullish(v: &JsVal) -> bool {
    matches!(v, JsVal::Null | JsVal::Undefined)
}

fn js_slice_utf16_from(s: &str, start: usize, end: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    let len = units.len();
    let st = start.min(len);
    let en = end.min(len);
    if st >= en {
        return String::new();
    }
    String::from_utf16_lossy(&units[st..en])
}

fn js_slice_utf16_tail(s: &str, n: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    let len = units.len();
    let st = len.saturating_sub(n);
    String::from_utf16_lossy(&units[st..len])
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `fmtBnb(x)` — non-number receiver throws V8 TypeError (`x.toFixed is not a function`).
pub fn fmt_bnb(v: &JsVal) -> Result<String, JsThrowError> {
    match v {
        JsVal::Null | JsVal::Undefined => Ok("?".to_string()),
        JsVal::Number(n) => Ok(if *n >= 0.01 {
            to_fixed_js(*n, 3)
        } else {
            to_fixed_js(*n, 4)
        }),
        _ => Err(JsThrowError::type_error("x.toFixed is not a function")),
    }
}

/// `fmtBnbFine(x)` — branch (`>= 0.0001`) decides which missing method V8 names.
pub fn fmt_bnb_fine(v: &JsVal) -> Result<String, JsThrowError> {
    match v {
        JsVal::Null | JsVal::Undefined => Ok("?".to_string()),
        JsVal::Number(n) => Ok(if *n >= 0.0001 {
            to_fixed_js(*n, 4)
        } else {
            to_exp_js(*n, 1)
        }),
        _ => {
            if js_gte(v, &JsVal::Number(0.0001)) {
                Err(JsThrowError::type_error("x.toFixed is not a function"))
            } else {
                Err(JsThrowError::type_error(
                    "x.toExponential is not a function",
                ))
            }
        }
    }
}

/// `fmtPrice(p)` — non-number receiver throws `p.toExponential is not a function`.
pub fn fmt_price(v: &JsVal) -> Result<String, JsThrowError> {
    match v {
        JsVal::Null | JsVal::Undefined => Ok("?".to_string()),
        JsVal::Number(n) => Ok(to_exp_js(*n, 2)),
        _ => Err(JsThrowError::type_error(
            "p.toExponential is not a function",
        )),
    }
}

/// `shortWallet(w)`.
pub fn short_wallet(w: &JsVal) -> String {
    if !w.js_truthy() {
        return "UNKNOWN".to_string();
    }
    let s = w.js_to_string();
    format!("{}…{}", js_slice_utf16_from(&s, 0, 6), js_slice_utf16_tail(&s, 4))
}

/// `fmtDt(dt)`.
pub fn fmt_dt(v: &JsVal) -> String {
    match v {
        JsVal::Null | JsVal::Undefined => "?".to_string(),
        other => format!("t+{}s", other.js_to_string()),
    }
}

fn to_fixed_v(v: &JsVal, d: u32, expr: &str) -> Result<String, JsThrowError> {
    js_to_fixed_str_expr(v, d, expr)
}

fn prop_or_empty(v: &JsVal) -> JsVal {
    if v.js_truthy() {
        v.clone()
    } else {
        JsVal::object()
    }
}

fn strip_0x_slice8(s: &str) -> String {
    let t = if let Some(rest) = s.strip_prefix("0x") {
        rest
    } else {
        s
    };
    js_slice_utf16_from(t, 0, 8)
}

fn truthy_field(v: &JsVal, key: &str) -> bool {
    prop(v, key).js_truthy()
}

/// `buildCheatState(snapshot)` → `{state, promptChars, truncated}`.
/// Propagates JS `toFixed`/`toExponential` TypeErrors (no `"?"` fallback).
pub fn build_cheat_state(snapshot: &JsVal) -> Result<JsVal, JsThrowError> {
    let meta = prop_or_empty(&prop(snapshot, "tokenMeta"));
    let d = prop_or_empty(&prop(snapshot, "derived"));
    let mut parts: Vec<String> = Vec::new();
    let mut tr_ticks = false;
    let mut tr_wallets = false;
    let mut tr_hard_cap = false;

    // [TOKEN]
    {
        let mut lines: Vec<String> = Vec::new();
        let or_q = |k: &str| -> String {
            let v = prop(&meta, k);
            if v.js_truthy() { v.js_to_string() } else { "?".to_string() }
        };
        lines.push(format!(
            "address={} symbol={} name={} platform={}",
            or_q("address"),
            or_q("symbol"),
            or_q("name"),
            or_q("platform")
        ));
        let quote_token = prop(&meta, "quoteToken");
        if quote_token.js_truthy() {
            lines.push(format!(
                "quote_token={}（非 BNB 计价盘：下列 bnb 金额已在写入时换算为 BNB 域，读侧照抄；换算失败的链上交易整行不入表=本窗口可能缺行）",
                quote_token.js_to_string()
            ));
        }
        let created = {
            let v = prop(&meta, "createdAt");
            if v.js_truthy() { v.js_to_string() } else { "?".to_string() }
        };
        let creator_addr = prop(&meta, "creatorAddress");
        let creator = if creator_addr.js_truthy() {
            short_wallet(&creator_addr)
        } else {
            "unknown".to_string()
        };
        let create_tx = {
            let v = prop(&meta, "createTxHash");
            if v.js_truthy() {
                format!(" createTx={}", strip_0x_slice8(&v.js_to_string()))
            } else {
                String::new()
            }
        };
        lines.push(format!("created={} creator={}{}", created, creator, create_tx));
        if matches!(prop(snapshot, "dtBase"), JsVal::String(s) if s == "first_tick") {
            lines.push("⚠ token 创建时间缺失：t+Ns 基准退化为首 tick 时刻（非创建时刻）".to_string());
        }
        lines.push("聚合路由（GMGN）机制：大量下单方共用一个路由合约成交，真人 bot 都常走——走路由本身不区分真人/自动化；[TICKS] 行的 w= 为该笔实际发起地址。发起人无法解析的行显示 w=UNRESOLVED*（证据洞，不计入任何钱包）。".to_string());
        parts.push(format!("[TOKEN]\n{}", lines.join("\n")));
    }

    // [ANCHOR]
    {
        let tick_count = prop(&prop(snapshot, "anchor"), "tickCount");
        let capped = prop(snapshot, "capped").js_truthy();
        let cap_note = if capped {
            "（token 历史超拉数帽：窗口=最早一段+最近一段，中段未含——统计仅基于窗口内行）"
        } else {
            ""
        };
        parts.push(format!(
            "[ANCHOR]\n本材料 = 截至第 {} 笔 tick 的 as-of 切片{}。判定对象=截至此锚的盘面状态，不是 token 终身属性。",
            tick_count.js_to_string(),
            cap_note
        ));
    }

    // [PRECOMPUTED]
    {
        let mut lines: Vec<String> = Vec::new();
        lines.push(format!(
            "总买入 {} BNB / {} 笔；总卖出 {} BNB / {} 笔",
            fmt_bnb(&prop(&d, "totalBuyBnb"))?,
            num_tpl(&prop(&d, "buyN")),
            fmt_bnb(&prop(&d, "totalSellBnb"))?,
            num_tpl(&prop(&d, "sellN"))
        ));
        lines.push(format!(
            "独立钱包数（已剔除聚合路由伪钱包）: {}",
            num_tpl(&prop(&d, "walletCount"))
        ));
        let top1 = prop(&d, "top1BuyPct");
        if !matches!(top1, JsVal::Null) {
            // JS template evaluates top1 before top2 — preserve error order.
            let top1_txt = to_fixed_v(&top1, 1, "d.top1BuyPct")?;
            let top2 = prop(&d, "top2BuyPct");
            let top2_part = if !matches!(top2, JsVal::Null) {
                format!(" / top2 合计 {}%", to_fixed_v(&top2, 1, "d.top2BuyPct")?)
            } else {
                String::new()
            };
            lines.push(format!(
                "买入 top1 钱包占比 {}%{}（分母=总买入，剔除 router 伪钱包；仅作盘面健康参考，不作作弊判据）",
                top1_txt, top2_part
            ));
        } else {
            lines.push("买入 top1 钱包占比: 无可归因买入".to_string());
        }
        let wash_count = prop(&d, "washPairCount");
        if !val_is_nullish(&wash_count) {
            let sp = prop(&d, "washPairSellPct");
            let bp = prop(&d, "washPairBuyPct");
            let sp_txt = if matches!(sp, JsVal::Null) {
                "—".to_string()
            } else {
                format!("{}%", to_fixed_v(&sp, 1, "d.washPairSellPct")?)
            };
            let bp_txt = if matches!(bp, JsVal::Null) {
                "—".to_string()
            } else {
                format!("{}%", to_fixed_v(&bp, 1, "d.washPairBuyPct")?)
            };
            lines.push(format!(
                "同块对敲: {} 对，配对买额占全部卖出 {} / 占全部买入 {}（同一 block 内一笔卖出与一笔买入金额 ±2% 带内配对、每笔卖出至多配一次；自然交易中同块等额一卖一买发生率≈0，对数与占比一起看）",
                num_tpl(&wash_count), sp_txt, bp_txt
            ));
        }
        let nbs = prop(&d, "noBuySellPct");
        if !val_is_nullish(&nbs) {
            lines.push(format!(
                "零买入纯卖方: {} 个钱包（窗内零买入、只卖出）合计卖出 {} BNB，占全部卖出 {}%，占窗口总交易量（买入+卖出合计）{}%（口径：钱包聚合已剔聚合路由伪钱包；是否存在链外转入分仓出货由你结合 insider_supply_sell 判断）",
                num_tpl(&prop(&d, "noBuySellWallets")),
                fmt_bnb(&prop(&d, "noBuySellBnb"))?,
                to_fixed_v(&nbs, 1, "d.noBuySellPct")?,
                to_fixed_v(&prop(&d, "noBuySellVolumePct"), 1, "d.noBuySellVolumePct")?
            ));
        }
        let sa = prop(&d, "sameAmountWalletPct");
        if !val_is_nullish(&sa) {
            lines.push(format!(
                "同档金额参考: 最大同档金额的钱包去重占全部买入钱包 {}%（参考数值非门槛——同档聚集可以来自前端默认交易额（0.1/0.05 档）等真实来源，但真实盘不必然聚档、众数落在哪一档不是判据；跨块长尾同档=跟风非分仓；真实用户像不像，由你结合 [TICKS] 时间/金额/行为序列综合判断）",
                to_fixed_v(&sa, 1, "d.sameAmountWalletPct")?
            ));
        }
        let eeb = prop(&d, "exactEqualBlockBuyPct");
        if !val_is_nullish(&eeb) {
            let cls = prop(&d, "exactEqualBlockClusters");
            let items: Vec<JsVal> = match &cls {
                JsVal::Array(a) => a.as_ref().clone(),
                _ => Vec::new(),
            };
            let mut p: Vec<String> = items
                .iter()
                .take(3)
                .map(|c| -> Result<String, JsThrowError> {
                    Ok(format!(
                        "t+{}s 块{} 内 {} 钱包各买 {}",
                        num_tpl(&prop(c, "firstDt")),
                        num_tpl(&prop(c, "block")),
                        num_tpl(&prop(c, "wallets")),
                        to_fixed_v(&prop(c, "amt"), 4, "c.amt")?
                    ))
                })
                .collect::<Result<Vec<String>, JsThrowError>>()?;
            if items.len() > 3 {
                p.push(format!("另有 {} 簇", items.len() - 3));
            }
            lines.push(format!(
                "精确等额同块购买: {} 簇合计占窗口总买入 {}%（{}）——事实数值非门槛：完全相等金额（四位小数）∧同一区块的多钱包买入=时间+金额双协同形状（同块撞块的独立买家金额通常各异；前端默认档跟风是跨块长尾不聚同块；经聚合路由的默认档买入钱包同址天然不成簇）；簇占比高且金额反推名义非常见默认档=配置单痕迹，如何定档由你按 equal_amount_split 题面判读",
                num_tpl(&prop(&d, "exactEqualBlockClusterCount")),
                to_fixed_v(&eeb, 1, "d.exactEqualBlockBuyPct")?,
                p.join("；")
            ));
        }
        let ps_span = prop(&d, "postStallSpanSec");
        if !val_is_nullish(&ps_span) {
            let pct_txt = |k: &str| -> String {
                let v = prop(&d, k);
                if val_is_nullish(&v) {
                    "—".to_string()
                } else {
                    format!("{}%", num_tpl(&v))
                }
            };
            lines.push(format!(
                "断流重启段: 窗内最长完全静默 {} 秒后重启，段长 {} 秒、段内买入 {} BNB / {} 个买入钱包（其中断流前从未出现过的新钱包占 {}），段内精确等额同块簇买入占段内买入 {} / 段内最大单块买入占段内买入 {}（口径：段=最长静默 ≥300 秒之后的全部行；**占比分母=段内买入——全窗口径的占比会被断流前的流量稀释，本行段内口径单独度量重启段的集中度**。长静默后重启段内多波同块等额簇且买家全新=协同结构证据（波间间隔即静默本身）；慢热盘断流后自然回暖的买家通常新旧混合、同块等额簇不聚集；事实数值非门槛，如何定档由你按各题面判读）",
                num_tpl(&prop(&d, "maxGapSec")),
                num_tpl(&ps_span),
                fmt_bnb(&prop(&d, "postStallBuyBnb"))?,
                num_tpl(&prop(&d, "postStallBuyerCount")),
                pct_txt("postStallFreshBuyerPct"),
                pct_txt("postStallEqualClusterPct"),
                pct_txt("postStallMaxBlockBuyPct")
            ));
        }
        let blg = prop(&d, "burstLastGapSec");
        if !val_is_nullish(&blg) {
            let exit_vs_raw = prop(&d, "burstExitVsLaunchPct");
            let exit_vs = if val_is_nullish(&exit_vs_raw) {
                "（出口价位置锚缺失）".to_string()
            } else {
                let num = match &exit_vs_raw {
                    JsVal::Number(n) => *n,
                    _ => exit_vs_raw.js_to_number(),
                };
                let sign = if num >= 0.0 { "+" } else { "" };
                format!("，出口价 {}{}% vs 发行价地板", sign, num_tpl(&exit_vs_raw))
            };
            let wave_buy = prop(&d, "burstExitWaveBuyBnb");
            if !val_is_nullish(&wave_buy) && matches!(&wave_buy, JsVal::Number(n) if *n > 0.0) {
                let win = format!(
                    "出口行起 5 秒波（波首=断流出口行）: t+{}s~t+{}s，波内买入 {} BNB、{} 个钱包（户均 {} / 中位 {} BNB）",
                    num_tpl(&prop(&d, "burstExitWaveFromDt")),
                    num_tpl(&prop(&d, "burstExitWaveEndDt")),
                    fmt_bnb(&wave_buy)?,
                    num_tpl(&prop(&d, "burstExitWaveWallets")),
                    num_tpl(&prop(&d, "burstWaveWalletAvgBnb")),
                    num_tpl(&prop(&d, "burstWaveWalletMedianBnb"))
                );
                let wn = prop(&d, "burstWaveNetBnb");
                let wnet = if val_is_nullish(&wn) {
                    String::new()
                } else {
                    format!(
                        "；波窗自身净流 {} BNB（窗内 Σ买−Σ卖，净负=该波由卖出带来）",
                        fmt_bnb(&wn)?
                    )
                };
                let wwn = prop(&d, "burstWaveWalletNetBnb");
                let flow = if val_is_nullish(&wwn) {
                    String::new()
                } else {
                    format!(
                        "；波钱包全窗净额 {} BNB（Σ买−Σ卖，可为负=已流出）/ 卖回率 {}%（Σ卖÷Σ买）",
                        fmt_bnb(&wwn)?,
                        num_tpl(&prop(&d, "burstWaveSellBackPct"))
                    )
                };
                let ssw = prop(&d, "burstSecSinceWaveEnd");
                let span = if val_is_nullish(&ssw) {
                    String::new()
                } else {
                    format!("；波末笔买入距锚点 {} 秒", num_tpl(&ssw))
                };
                lines.push(format!(
                    "停滞突发波事实: 最后一次 ≥30 秒完全静默 {} 秒{}，{}{}{}{}（口径：**尘埃行（单笔 <0.03 BNB 的买卖）已整体剔除**——尘埃单不断静默、不充当出口行、不计入波额与波钱包；静默=相邻非尘行间隔 ≥30 秒；波=断流出口行起的 5 秒固定窗（出口与涌入是同一连续事件——出口 5 秒外到达的流量不属本波，代码已绑定）；波窗自身净流=该 5 秒窗内全部买卖合计（买卖双方都计入）；波钱包全窗净额/卖回率=波窗买入钱包在整个窗口的买入卖出合计——「涌入的钱是否已反手流出」的度量。数值只是事实：流量是否真实（尘埃单堆不出流量）、方向是买入还是卖出引发、波是否已距锚点太远成为历史事件，由你按 stall_burst_wave 题判读）",
                    num_tpl(&blg), exit_vs, win, wnet, flow, span
                ));
            } else if matches!(&wave_buy, JsVal::Number(n) if *n == 0.0) {
                let wn0 = prop(&d, "burstWaveNetBnb");
                let wnet0 = if val_is_nullish(&wn0) {
                    String::new()
                } else if matches!(&wn0, JsVal::Number(n) if *n < 0.0) {
                    format!(
                        "，但波窗自身净流 {} BNB（出口 5 秒窗内只有卖出——沉积后被用于出货）",
                        fmt_bnb(&wn0)?
                    )
                } else {
                    String::new()
                };
                lines.push(format!(
                    "停滞突发波事实: 最后一次 ≥30 秒完全静默 {} 秒{}，断流出口行起 5 秒窗内零买入（无涌入波——出口即涌入的窗内没有流量跟进；尘埃行（单笔 <0.03 BNB）已剔除不计）{}",
                    num_tpl(&blg), exit_vs, wnet0
                ));
            } else {
                lines.push(format!(
                    "停滞突发波事实: 最后一次 ≥30 秒完全静默 {} 秒{}，断流出口行孤笔（出口后 5 秒内无任何跟随非尘行——出口行单独不成波；出口 5 秒外到达的流量不属本波，不构成「一朝释放」；尘埃行（单笔 <0.03 BNB）已剔除）",
                    num_tpl(&blg), exit_vs
                ));
            }
        }
        let psp = prop(&d, "pumpStablePoints");
        if !val_is_nullish(&psp) {
            let r2 = prop(&d, "pumpStableR2");
            let slope = prop(&d, "pumpStableSlopePctPerMin");
            lines.push(format!(
                "pump 数值锚: 最长稳定斜率段 {} 点跨 {} 秒（R²={}，斜率 {}）· log 涨幅÷总买 {}（每 BNB 买入推升的对数涨幅——量价不匹配度量）· 卖笔占比 {}%（口径：稳定段=可靠价序列（剔 outlier 行）中 log 价线性拟合 R²≥0.95 的最长连续子段，0 点=窗内无三点以上直线段；数值事实非门槛，判读见「持续推价」题）",
                num_tpl(&psp),
                num_tpl(&prop(&d, "pumpStableSpanSec")),
                if matches!(r2, JsVal::Null) { "—".to_string() } else { num_tpl(&r2) },
                if matches!(slope, JsVal::Null) { "—".to_string() } else { format!("{}%/分", num_tpl(&slope)) },
                num_tpl(&prop(&d, "pumpRisePerBuyBnb")),
                num_tpl(&prop(&d, "pumpSellTickCountPct"))
            ));
        }
        let t1s = prop(&d, "top1HoldSupplyPct");
        let t1c = prop(&d, "top1HoldCircPct");
        if !matches!(t1s, JsVal::Null) && !matches!(t1c, JsVal::Null) {
            let phc = prop(&d, "posHolderCount");
            let holder_n = if matches!(phc, JsVal::Number(_)) {
                format!("；在场正净持有者 {} 个", num_tpl(&phc))
            } else {
                String::new()
            };
            lines.push(format!(
                "单一钱包持仓集中度: 占总供应量 {}% / 占在场流通 {}%{}（分子同=最大单一正净持仓钱包；占总供应量过大=单一钱包控盘的事实证据；占总供应量低但占在场流通高=在场筹码少所致，单一钱包吃独食形状不算控盘（豁免——**仅在场正净持有者 ≤5 时成立**：筹码还没散开的极早窗独食是常态；持有者 ≥10 时在场筹码已实质分散，独食=真实垄断证据，豁免失效）——本豁免只覆盖单一钱包独占形状，不外推：同块簇/捆绑簇成员**合计**占在场流通高的组合垄断不适用本豁免，看「捆绑簇持仓集中度」行按组合垄断判读）",
                to_fixed_v(&t1s, 1, "d.top1HoldSupplyPct")?,
                to_fixed_v(&t1c, 1, "d.top1HoldCircPct")?,
                holder_n
            ));
        } else if !matches!(t1c, JsVal::Null) {
            lines.push(format!(
                "单一钱包持仓集中度: 总供应量未知（占供应量口径缺失）；占在场流通 {}%（判控盘须两口径齐备，仅流通口径不作控盘判据）",
                to_fixed_v(&t1c, 1, "d.top1HoldCircPct")?
            ));
        } else {
            lines.push("单一钱包持仓集中度: 无正净持仓（无可主导筹码）".to_string());
        }
        let prof = prop(&d, "holdingsProfile");
        let prof_items: Vec<JsVal> = match &prof {
            JsVal::Array(a) => a.as_ref().clone(),
            _ => Vec::new(),
        };
        if !prof_items.is_empty() {
            let prof_lines: Vec<String> = prof_items
                .iter()
                .enumerate()
                .map(|(i, e)| -> Result<String, JsThrowError> {
                    let fbd = prop(e, "firstBuyDt");
                    let fsd = prop(e, "firstSellDt");
                    let hold_sec = if !matches!(fbd, JsVal::Null) && !matches!(fsd, JsVal::Null) {
                        let diff = fsd.js_to_number() - fbd.js_to_number();
                        let r = round(diff);
                        // JS Math.max(0, Math.round(x)): NaN stays NaN; only negatives clamp to 0.
                        let m = if r < 0.0 { 0.0 } else { r };
                        format!("，首卖距首买 {} 秒", jsnum::number_to_string(m))
                    } else {
                        String::new()
                    };
                    let sup = prop(e, "supplyPct");
                    let circ = prop(e, "circPct");
                    let sup_txt = if !matches!(sup, JsVal::Null) {
                        format!("{}%", to_fixed_v(&sup, 1, "e.supplyPct")?)
                    } else {
                        "?".to_string()
                    };
                    let circ_txt = if !matches!(circ, JsVal::Null) {
                        format!(" / 占在场流通 {}%", to_fixed_v(&circ, 1, "e.circPct")?)
                    } else {
                        String::new()
                    };
                    let net_tok = prop(e, "netTok").js_to_number() / 1_000_000.0;
                    let fbb = prop(e, "firstBuyBlock");
                    let blk_txt = if !matches!(fbb, JsVal::Null) {
                        format!("（块 {}）", num_tpl(&fbb))
                    } else {
                        String::new()
                    };
                    Ok(format!(
                        "第{}大 {}: 占总供应量 {}{}（净持 {}M），买 {}×{} / 卖 {}×{}，首买@{}{}{}",
                        i + 1,
                        short_wallet(&prop(e, "w")),
                        sup_txt,
                        circ_txt,
                        to_fixed_js(net_tok, 2),
                        fmt_bnb(&prop(e, "buyBnb"))?,
                        num_tpl(&prop(e, "buyN")),
                        fmt_bnb(&prop(e, "sellBnb"))?,
                        num_tpl(&prop(e, "sellN")),
                        fmt_dt(&fbd),
                        blk_txt,
                        hold_sec
                    ))
                })
                .collect::<Result<Vec<String>, JsThrowError>>()?;
            let mut dist_tail = String::new();
            let t12s = prop(&d, "top1Top2HoldSupplyPct");
            if !matches!(t12s, JsVal::Null) {
                dist_tail.push_str(&format!(
                    "；前两大合计占总供应量 {}%",
                    to_fixed_v(&t12s, 1, "d.top1Top2HoldSupplyPct")?
                ));
                let gap = prop(&d, "top1Top2FirstBuyGapSec");
                if !matches!(gap, JsVal::Null) {
                    let r = round(gap.js_to_number());
                    dist_tail.push_str(&format!("（首买相差 {} 秒）", jsnum::number_to_string(r)));
                }
            } else {
                dist_tail.push_str("；总供应量未知，前几大组合占比口径缺失");
            }
            let t12c = prop(&d, "top1Top2HoldCircPct");
            if !val_is_nullish(&t12c) {
                dist_tail.push_str(&format!(
                    "；前两大合计占在场流通 {}%",
                    to_fixed_v(&t12c, 1, "d.top1Top2HoldCircPct")?
                ));
                let t3c = prop(&d, "top3HoldCircPct");
                if !val_is_nullish(&t3c) {
                    dist_tail.push_str(&format!("、前三大合计 {}%", to_fixed_v(&t3c, 1, "d.top3HoldCircPct")?));
                }
            }
            let cps = prop(&d, "creatorPeakHoldSupplyPct");
            if !val_is_nullish(&cps) {
                let cw = prop(&d, "creatorWallet");
                let has_creator = prof_items
                    .iter()
                    .any(|e| prop(e, "w").js_strict_eq(&cw));
                if !has_creator {
                    dist_tail.push_str(&format!(
                        "；创建者已不在前三（曾持峰值占总供应量 {}%，买 {}×{} / 卖 {}×{}）",
                        to_fixed_v(&cps, 2, "d.creatorPeakHoldSupplyPct")?,
                        fmt_bnb(&prop(&d, "creatorBuyBnb"))?,
                        num_tpl(&prop(&d, "creatorBuyN")),
                        fmt_bnb(&prop(&d, "creatorSellBnb"))?,
                        num_tpl(&prop(&d, "creatorSellN"))
                    ));
                }
            }
            let phc = prop(&d, "posHolderCount");
            let holder_tail = if matches!(phc, JsVal::Number(_)) {
                format!("在场正净持有者共 {} 个", num_tpl(&phc))
            } else {
                String::new()
            };
            lines.push(format!(
                "持仓分布: {}{}（按正净持仓降序取前三{}；前几大是否均衡/是否同源协同的档位判断是你的任务）",
                prof_lines.join("；"),
                dist_tail,
                if !holder_tail.is_empty() {
                    format!("，{}", holder_tail)
                } else {
                    String::new()
                }
            ));
        }
        let sbhc = prop(&d, "sameBlockHoldCircPct");
        let ebhc = prop(&d, "equalBandHoldCircPct");
        if !val_is_nullish(&sbhc) || !val_is_nullish(&ebhc) {
            let sb_txt = if !val_is_nullish(&sbhc) {
                format!("{}%", to_fixed_v(&sbhc, 1, "d.sameBlockHoldCircPct")?)
            } else {
                "—".to_string()
            };
            let eb_txt = if !val_is_nullish(&ebhc) {
                format!("{}%", to_fixed_v(&ebhc, 1, "d.equalBandHoldCircPct")?)
            } else {
                "—".to_string()
            };
            lines.push(format!(
                "捆绑簇持仓集中度: 同块买入簇成员占在场流通 {} / 等额带簇成员占在场流通 {}（同块簇口径=同块 ≥3 笔买入的钱包集、等额带簇口径=±2% 对数带内 ≥3 钱包集，两键各自按本集计；分子=成员正净 token 持仓、分母=全部正净持仓合计。早期盘占总供应量口径全员个位数时，这是簇垄断在场筹码的度量；档位判断是你的任务——分散持有≠协同，簇高持仓须配买入结构证据（秒级集中阵列/同块卖回闭环），跨块长尾默认档跟风不构成证据）",
                sb_txt, eb_txt
            ));
        }
        let crtb = prop(&d, "clusterRoundTripBlocks");
        if matches!(&crtb, JsVal::Number(n) if *n > 0.0) {
            let trips = match prop(&d, "clusterRoundTrips") {
                JsVal::Array(a) => a.as_ref().clone(),
                _ => Vec::new(),
            };
            let ex: Vec<String> = trips
                .iter()
                .take(3)
                .map(|c| -> Result<String, JsThrowError> {
                    let blocks = match prop(c, "blocks") {
                        JsVal::Array(a) => a.as_ref().clone(),
                        _ => Vec::new(),
                    };
                    let sell_txt: Vec<String> = blocks
                        .iter()
                        .take(3)
                        .map(|b| -> Result<String, JsThrowError> {
                            Ok(format!(
                                "{} 同块 {} 笔 Σ{}",
                                fmt_dt(&prop(b, "dt")),
                                num_tpl(&prop(b, "n")),
                                to_fixed_v(&prop(b, "sellBnb"), 3, "b.sellBnb")?
                            ))
                        })
                        .collect::<Result<Vec<String>, JsThrowError>>()?;
                    let kind = match prop(c, "kind") {
                        JsVal::String(s) if s == "equal" => "等额簇",
                        _ => "同块簇",
                    };
                    Ok(format!(
                        "{} {}（{} 钱包 {} 买入 Σ{}）→ {}",
                        kind,
                        prop(c, "label").js_to_string(),
                        num_tpl(&prop(c, "wallets")),
                        fmt_dt(&prop(c, "firstDt")),
                        to_fixed_v(&prop(c, "buyBnb"), 3, "c.buyBnb")?,
                        sell_txt.join("+")
                    ))
                })
                .collect::<Result<Vec<String>, JsThrowError>>()?;
            let any_more_blocks = trips.iter().any(|c| match prop(c, "blocks") {
                JsVal::Array(a) => a.len() > 3,
                _ => false,
            });
            let more_note = if any_more_blocks || trips.len() > 3 {
                "（示最大三簇/每簇前三块）"
            } else {
                ""
            };
            let pct_txt = |k: &str| -> Result<String, JsThrowError> {
                let v = prop(&d, k);
                if val_is_nullish(&v) {
                    Ok("—".to_string())
                } else {
                    Ok(format!("{}%", to_fixed_v(&v, 1, &format!("d.{}", k))?))
                }
            };
            lines.push(format!(
                "簇买→同块卖回闭环: {} 个同块卖回块（同一买入簇 ≥2 成员同块卖出），闭环卖出占簇成员买入 {} / 占全部卖出 {}（口径：对每个合格买入簇（同块 ≥3 笔/等额 ≥3 钱包）找「≥2 成员同块卖出」的块，卖块须不早于各自首买块；同簇跨块买→同块卖回=「一起买→一起卖」的闭环证据，与同块内卖→买等额换手（「同块对敲」行）互补；高活跃盘不同批次各自同块离场≠闭环——本行已按买入同簇联立过滤）。例：{}{}",
                num_tpl(&crtb),
                pct_txt("clusterRoundTripPct")?,
                pct_txt("clusterRoundTripSellPct")?,
                ex.join("；"),
                more_note
            ));
        }
        // 活跃度数值行（恒）
        {
            let span = prop(&d, "spanSec");
            let tc = prop(&d, "tickCount");
            let idle = prop(&d, "idlePct");
            let sell_n = prop(&d, "sellN");
            let buy_n = prop(&d, "buyN");
            let zero_sell = if matches!(&sell_n, JsVal::Number(n) if *n == 0.0) {
                "——全窗零卖出"
            } else {
                ""
            };
            let g10 = prop(&d, "nearPre10GapSec");
            let w10 = prop(&d, "nearPre10Wallets");
            lines.push(format!(
                "活跃度数值: 窗口时长 {} / 共 {} / 每分钟 {} 笔 / 笔均 {} BNB / 最大交易间隔 {} 秒 / 无交易期占比 {} / 买卖 {}:{} 笔（额 {}:{} BNB）{} / 买盘中位 {} BNB / 金额吞吐 {} BNB/分 / 窗内最大回撤 {}% / 时间衰减加权活跃 {} BNB/分（锚前 120 秒指数衰减加权：距买点越近影响越大、越远越小但非零——仅近 30 秒有量而前面 90 秒空白的单点脉冲，该值远低于近段吞吐；已算好直接采信）/ 段前静默 {}（尾 10 秒脉冲紧前的纯静默长度，段前无行=极早窗未知）/ 段前独立钱包 {}（尾 10 秒脉冲紧前 120 秒背景段内 buy+sell 合计 ≥0.02 BNB 的非尘埃独立钱包数——对倒大额托起金额轴不托参与者轴，历史钱包与段内尘埃卖家不算背景参与、段内无非尘埃钱包=0=长静默无人参与；已算好直接采信）（无交易期占比=间隔≥20秒的完全静默段合计÷窗口总时长；窗口时长=首末 tick 时间差；买卖笔数/买盘中位/金额吞吐（总交易额÷分钟数）/窗内最大回撤（可靠价运行峰最大回落）均已算好直接采信；代码口径频率事实，activity_level 档位由你综合各要素给出）",
                if !val_is_nullish(&span) { format!("{} 秒", num_tpl(&span)) } else { "未知".to_string() },
                if !val_is_nullish(&tc) { format!("{} 笔", num_tpl(&tc)) } else { "未知".to_string() },
                num_tpl(&prop(&d, "ticksPerMin")),
                num_tpl(&prop(&d, "avgTradeBnb")),
                num_tpl(&prop(&d, "maxGapSec")),
                if !val_is_nullish(&idle) { format!("{}%", num_tpl(&idle)) } else { "未知".to_string() },
                num_str_or_q(&buy_n),
                num_str_or_q(&sell_n),
                fmt_bnb(&prop(&d, "totalBuyBnb"))?,
                fmt_bnb(&prop(&d, "totalSellBnb"))?,
                zero_sell,
                fmt_bnb_fine(&prop(&d, "buyMedianBnb"))?,
                num_str_or_q(&prop(&d, "throughputBnbPerMin")),
                num_str_or_q(&prop(&d, "maxDrawdownPct")),
                num_str_or_q(&prop(&d, "actWeightedThroughputBnbPerMin")),
                if !val_is_nullish(&g10) { format!("{} 秒", num_tpl(&g10)) } else { "未知".to_string() },
                if !val_is_nullish(&w10) { format!("{} 个", num_tpl(&w10)) } else { "未知".to_string() }
            ));
        }
        let ns = prop(&d, "nearSegTickN");
        if !val_is_nullish(&ns) {
            lines.push(format!(
                "临近买点段（最后 30 秒）: {} 笔（买 {}/卖 {}）/ 密度 {} 笔/分 / 买盘中位 {} BNB / 吞吐 {} BNB/分 / 段内最大间隔 {} 秒（口径：锚窗末端固定 30 秒；买点发生在窗口末端，本段=买点当下的盘面——开盘段的密集不救本段的金额死寂，判读同③⑤口径：段内中位尘埃级或吞吐 <1 BNB/分钟量级=临近买点死盘；尘单滴答会不断打破时间静默，无交易期占比对「开盘密集→临近只剩尘单滴答」的形状失明）",
                num_tpl(&ns),
                num_tpl(&prop(&d, "nearSegBuyN")),
                num_tpl(&prop(&d, "nearSegSellN")),
                num_tpl(&prop(&d, "nearSegTicksPerMin")),
                fmt_bnb_fine(&prop(&d, "nearSegBuyMedianBnb"))?,
                num_tpl(&prop(&d, "nearSegBnbPerMin")),
                num_tpl(&prop(&d, "nearSegMaxGapSec"))
            ));
        }
        let nt10 = prop(&d, "nearTail10TickN");
        if !val_is_nullish(&nt10) {
            lines.push(format!(
                "临近尾窗（锚前最后 10 秒 / 此前 20 秒 / 最后 5 秒）: 尾 10 秒 {} 笔、吞吐 {} BNB/分、卖侧独立钱包 {} 个 / 此前 20 秒吞吐 {} BNB/分 / 尾 5 秒 {} 笔、买入 {} 笔/{} BNB（口径：绝对位置窗恒算、短窗照出；吞吐为固定窗归一（尾 10 秒=总额×6、前 20 秒=总额×3，区内无行时段摊入分母，前 20 秒零流量=0 有证据零值）；activity_level 定档主锚=临近买点四臂判读——尾 10 秒多个独立钱包几乎纯卖（买入趋零/只剩尘埃单）=协同出货，档位照实落超高、不因买卖失衡降档；尾 10 秒吞吐较此前 20 秒断崖下降+尾 5 秒趋零/纯尘滴答=临近衰减，全窗密集不救；尾 10 秒未断崖且尾 5 秒仍有真实买入（AMM/曲线池语境卖出恒被池子接走，买入方向才是买方需求在场的证据）=临近仍活；前 20 秒死寂而尾段有真实流量=静默后涌入，全窗稀疏不抹）",
                num_tpl(&nt10),
                num_tpl(&prop(&d, "nearTail10BnbPerMin")),
                num_tpl(&prop(&d, "nearTail10SellWallets")),
                num_tpl(&prop(&d, "nearPre20BnbPerMin")),
                num_tpl(&prop(&d, "nearTail5TickN")),
                num_tpl(&prop(&d, "nearTail5BuyN")),
                fmt_bnb_fine(&prop(&d, "nearTail5BuyBnb"))?
            ));
        }
        let usc = prop(&d, "unresolvedSenderTickCount");
        if matches!(&usc, JsVal::Number(n) if *n > 0.0) {
            let ticks_n = match prop(snapshot, "ticks") {
                JsVal::Array(a) => a.len(),
                _ => 0,
            };
            lines.push(format!(
                "⚠ sender 未解析行 {}/{}（证据洞：这些行无法归因到真实发起钱包，按 trader 回退可能并包——判断集中度/协同性时相应折扣，勿据此排除作弊也别据此坐实）",
                num_tpl(&usc), ticks_n
            ));
        }
        lines.push(format!(
            "快进快出钱包（首买→首卖 <60s）: {} 个",
            num_tpl(&prop(&d, "churn60sWalletCount"))
        ));
        let pa = prop(&d, "priceArc");
        if pa.js_truthy() {
            let first = prop(&pa, "first");
            let ath = prop(&pa, "ath");
            let last = prop(&pa, "last");
            let ath_dt = prop(&pa, "athDt");
            let dd = if js_gt(&ath, &JsVal::Number(0.0)) {
                to_fixed_js((last.js_to_number() / ath.js_to_number() - 1.0) * 100.0, 1)
            } else {
                "?".to_string()
            };
            lines.push(format!(
                "价格拱（仅可靠价行 price_outlier=false）: 首 {} → ATH {}（{}）→ 末 {}（较 ATH {}%）",
                fmt_price(&first)?,
                fmt_price(&ath)?,
                fmt_dt(&ath_dt),
                fmt_price(&last)?,
                dd
            ));
        } else {
            lines.push("价格拱: 无可靠价行".to_string());
        }
        let outlier_n = match prop(snapshot, "ticks") {
            JsVal::Array(a) => a.iter().filter(|t| prop(t, "outlier").js_truthy()).count(),
            _ => 0,
        };
        if outlier_n > 0 {
            lines.push(format!(
                "价格离群(outlier)行 {} 笔：资金统计照计（对倒的钱是真的），其价格不可信（tick 行标 [OUTLIER]）",
                outlier_n
            ));
        }
        parts.push(format!("[PRECOMPUTED]（代码端已算事实，直接采信）\n{}", lines.join("\n")));
    }

    // [TICKS]
    {
        let ticks: Vec<JsVal> = match prop(snapshot, "ticks") {
            JsVal::Array(a) => a.as_ref().clone(),
            _ => Vec::new(),
        };
        let shown: Vec<JsVal> = if ticks.len() > TICK_SHOW_MAX {
            tr_ticks = true;
            let head = ticks.iter().take(TICK_HEAD_KEEP).cloned();
            let tail = ticks
                .iter()
                .skip(ticks.len().saturating_sub(TICK_SHOW_MAX - TICK_HEAD_KEEP))
                .cloned();
            head.chain(tail).collect()
        } else {
            ticks.clone()
        };
        let mut lines: Vec<String> = Vec::new();
        if tr_ticks {
            lines.push(format!(
                "（共 {} 笔，超展示帽：保留最早 {} 笔 + 最近 {} 笔，中段省略——[PRECOMPUTED] 统计仍基于全窗口）",
                ticks.len(),
                TICK_HEAD_KEEP,
                TICK_SHOW_MAX - TICK_HEAD_KEEP
            ));
        }
        let creator_addr = prop(&meta, "creatorAddress");
        for t in shown.iter() {
            let w = if truthy_field(t, "senderMissing") && is_router_wallet(&prop(t, "wallet")) {
                "w=UNRESOLVED*".to_string()
            } else {
                format!("w={}", short_wallet(&prop(t, "wallet")))
            };
            let is_out = prop(t, "outlier").js_truthy();
            let t_wallet = prop(t, "wallet");
            let is_creator = t_wallet.js_truthy()
                && creator_addr.js_truthy()
                && t_wallet.js_to_string().to_lowercase()
                    == creator_addr.js_to_string().to_lowercase();
            let mut flags = String::new();
            if is_out {
                flags.push_str("[OUTLIER]");
            }
            if is_creator {
                flags.push_str("[CREATOR]");
            }
            let blk_v = prop(t, "block");
            let blk = if !matches!(blk_v, JsVal::Null) {
                format!(" blk={}", blk_v.js_to_string())
            } else {
                String::new()
            };
            let tx = {
                let th = prop(t, "txHash");
                if th.js_truthy() {
                    format!(" tx={}", strip_0x_slice8(&th.js_to_string()))
                } else {
                    String::new()
                }
            };
            let flag_part = if !flags.is_empty() {
                format!(" {}", flags)
            } else {
                String::new()
            };
            lines.push(format!(
                "{} {} {} @{} {}{}{}{}",
                fmt_dt(&prop(t, "dt")),
                prop(t, "side").js_to_string(),
                fmt_bnb(&prop(t, "bnb"))?,
                fmt_price(&prop(t, "priceBnb"))?,
                w,
                blk,
                tx,
                flag_part
            ));
        }
        parts.push(format!(
            "[TICKS]（链上真序 (block, log_index)；tx=交易哈希前 8 位——相同 tx= 的行=同一笔链上交易拆出的多个事件）\n{}",
            lines.join("\n")
        ));
    }

    // [WALLETS]
    {
        let wallets: Vec<JsVal> = match prop(snapshot, "wallets") {
            JsVal::Array(a) => a.as_ref().clone(),
            _ => Vec::new(),
        };
        let shown: Vec<JsVal> = if wallets.len() > WALLET_SHOW_MAX {
            tr_wallets = true;
            wallets.iter().take(WALLET_SHOW_MAX).cloned().collect()
        } else {
            wallets.clone()
        };
        let mut lines: Vec<String> = Vec::new();
        if tr_wallets {
            lines.push(format!(
                "（共 {} 个钱包，按买入额保留 top {}）",
                wallets.len(),
                WALLET_SHOW_MAX
            ));
        }
        for e in shown.iter() {
            lines.push(format!(
                "{} 买 {}×{} 卖 {}×{} 首买@{} 首卖@{} 末动@{}{}",
                short_wallet(&prop(e, "w")),
                fmt_bnb(&prop(e, "buyBnb"))?,
                prop(e, "buyN").js_to_string(),
                fmt_bnb(&prop(e, "sellBnb"))?,
                prop(e, "sellN").js_to_string(),
                fmt_dt(&prop(e, "firstBuyDt")),
                fmt_dt(&prop(e, "firstSellDt")),
                fmt_dt(&prop(e, "lastActDt")),
                if truthy_field(e, "isCreator") { " [CREATOR]" } else { "" }
            ));
        }
        parts.push(format!(
            "[WALLETS]（按买入额降序；已剔除聚合路由伪钱包）\n{}",
            lines.join("\n")
        ));
    }

    // 判定指引
    parts.push([
        "[判定指引]",
        "- [PRECOMPUTED] 统计是代码端计算的事实，直接采信；你的任务是这些事实编不出的判断：谁在主导资金流、节奏是否协同。",
        "- 只描述现象有无与程度（题面教怎么算的指标自己从 [TICKS]/[WALLETS] 算），不下盘面性质结论。",
        "- 分仓伪装：协同资金常拆成许多小钱包（刻意绕集中度门）——看节奏相关性（同块/等额/同步买卖的时间耦合），不要因钱包数多而判健康。同块聚集/等额或近等额带等结构指纹由你自行从 [TICKS] 与 [WALLETS] 原始逐笔归纳（判读要点见 equal_amount_split / same_block_buy_wave 题面——GMGN 前端默认档位与同块撞块是常态，组织性看时间集中度与同块∧同额双协同）。",
        "- 同块带/等额带在健康票上也常见（组织化班底跨票播种、前端默认档自然聚带、独立买家同块撞块）——「有没有」不重要，按题面组织性判据判程度。",
        "- 强庄≠作弊：单一/少数钱包真实大额买入推升、未组织分仓同步砸盘，与协同分仓性质不同；协同买簇随后同块集中卖回波=协同卖回的最强形态。",
    ].join("\n"));

    let mut state = parts.join("\n\n");
    if utf16_len(&state) > MAX_STATE_CHARS {
        tr_hard_cap = true;
        let prefix = "⚠（材料超 20000 字符预算，尾部被硬截断——[PRECOMPUTED] 事实段完整可信）\n";
        let clipped = js_slice_utf16_from(&state, 0, MAX_STATE_CHARS);
        state = format!("{}{}", prefix, clipped);
    }
    let prompt_chars = utf16_len(&state);
    Ok(JsVal::object_pairs([
        ("state", JsVal::String(state)),
        ("promptChars", JsVal::Number(prompt_chars as f64)),
        (
            "truncated",
            JsVal::object_pairs([
                ("ticks", JsVal::Bool(tr_ticks)),
                ("wallets", JsVal::Bool(tr_wallets)),
                ("hardCap", JsVal::Bool(tr_hard_cap)),
            ]),
        ),
    ]))
}
