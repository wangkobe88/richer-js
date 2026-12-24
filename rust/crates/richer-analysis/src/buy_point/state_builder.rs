//! Port of `src/market-analysis/buy-point-state-builder.js` (BP1 state builder,
//! pure deterministic snapshot → Jev plain-text state; zero DB/network/clock).
//!
//! Consumes the `JsVal` snapshot produced by `buy_point::snapshot`
//! (`build_buy_point_snapshot`). Output: `{ state, promptChars, truncated }`
//! with JS `String.prototype.length` / `slice` semantics (UTF-16 code units).

use std::collections::HashMap;

use richer_core::jsnum::{self, JsValue};
use richer_strategy::JsVal;

use crate::buy_point::primitives::{bp_in_win, bp_t_end_of};
use crate::cheat_snapshot::is_router_wallet;
use crate::jsutil::{js_or_zero, prop, to_num};
use crate::jsutil::to_fixed_str;

pub const MAX_STATE_CHARS: usize = 20000;
pub const TICK_SHOW_MAX: usize = 300;
pub const TICK_HEAD_KEEP: usize = 50;
pub const WALLET_SHOW_MAX: usize = 40;

fn is_nullish(v: &JsVal) -> bool {
    matches!(v, JsVal::Null | JsVal::Undefined)
}

/// JS `x ?? fallback` where fallback is rendered `'?'`.
fn nn_or_q(v: &JsVal) -> String {
    if is_nullish(v) {
        "?".to_string()
    } else {
        v.js_to_string()
    }
}

/// JS `x || '?'` (truthiness).
fn truthy_or_q(v: &JsVal) -> String {
    if v.js_truthy() {
        v.js_to_string()
    } else {
        "?".to_string()
    }
}

fn fnum(v: &JsVal) -> f64 {
    match v {
        JsVal::Number(x) => *x,
        _ => to_num(v),
    }
}

fn fmt_bnb(v: &JsVal) -> String {
    if is_nullish(v) {
        return "?".to_string();
    }
    let x = fnum(v);
    if x >= 0.01 {
        to_fixed_str(x, 3)
    } else {
        to_fixed_str(x, 4)
    }
}

fn fmt_price(v: &JsVal) -> String {
    if is_nullish(v) {
        return "?".to_string();
    }
    let x = fnum(v);
    match jsnum::to_exponential(x, Some(&JsValue::Number(2.0))) {
        Ok(s) => s,
        Err(_) => "?".to_string(),
    }
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

fn utf16_slice(s: &str, start: isize, end: isize) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    let len = units.len() as isize;
    let norm = |i: isize| -> usize {
        let x = if i < 0 { len + i } else { i };
        x.clamp(0, len) as usize
    };
    let a = norm(start);
    let b = norm(end);
    if b <= a {
        return String::new();
    }
    String::from_utf16_lossy(&units[a..b])
}

fn short_wallet(v: &JsVal) -> String {
    if !v.js_truthy() {
        return "UNKNOWN".to_string();
    }
    let s = v.js_to_string();
    format!("{}…{}", utf16_slice(&s, 0, 6), utf16_slice(&s, -4, 9999))
}

fn fmt_dt(v: &JsVal) -> String {
    if is_nullish(v) {
        "?".to_string()
    } else {
        format!("t+{}s", v.js_to_string())
    }
}

fn fmt_pct(v: &JsVal, suffix: &str) -> String {
    if is_nullish(v) {
        "?".to_string()
    } else {
        format!("{}{}", to_fixed_str(fnum(v), 1), suffix)
    }
}

fn yn(v: &JsVal) -> String {
    if is_nullish(v) {
        "?".to_string()
    } else if v.js_truthy() {
        "是".to_string()
    } else {
        "否".to_string()
    }
}

fn arr<'a>(v: &'a JsVal) -> &'a [JsVal] {
    match v {
        JsVal::Array(a) => a.as_slice(),
        _ => &[],
    }
}

fn is_obj(v: &JsVal) -> bool {
    matches!(v, JsVal::Object(_))
}

fn pct_fixed2(v: &JsVal) -> String {
    if is_nullish(v) {
        "?".to_string()
    } else {
        format!("{}%", to_fixed_str(fnum(v), 2))
    }
}

fn pct1_bare(v: &JsVal) -> String {
    if is_nullish(v) {
        "?".to_string()
    } else {
        to_fixed_str(fnum(v), 1)
    }
}

fn signed_fixed4(v: &JsVal) -> String {
    let x = fnum(v);
    format!("{}{}", if x >= 0.0 { "+" } else { "" }, to_fixed_str(x, 4))
}

fn signed_int(v: &JsVal) -> String {
    let x = fnum(v);
    let s = v.js_to_string();
    if x > 0.0 {
        format!("+{}", s)
    } else {
        s
    }
}

/// `buildBuyPointState(snapshot)`.
pub fn build_buy_point_state(snapshot: &JsVal) -> JsVal {
    let meta = prop(snapshot, "tokenMeta");
    let d = prop(snapshot, "cheatDerived");
    let b = prop(snapshot, "buyDerived");
    let mut parts: Vec<String> = Vec::new();
    let mut ticks_truncated = false;
    let mut wallets_truncated = false;
    let mut hard_cap = false;

    // ── [TOKEN] ──
    {
        let mut lines: Vec<String> = Vec::new();
        lines.push(format!(
            "address={} symbol={} name={} platform={}",
            truthy_or_q(&prop(&meta, "address")),
            truthy_or_q(&prop(&meta, "symbol")),
            truthy_or_q(&prop(&meta, "name")),
            truthy_or_q(&prop(&meta, "platform")),
        ));
        let qt = prop(&meta, "quoteToken");
        if qt.js_truthy() {
            lines.push(format!(
                "quote_token={}（非 BNB 计价盘：下列 bnb 金额已在写入时换算为 BNB 域，读侧照抄；换算失败的链上交易整行不入表=本窗口可能缺行）",
                qt.js_to_string()
            ));
        }
        let creator = prop(&meta, "creatorAddress");
        let creator_str = if creator.js_truthy() {
            short_wallet(&creator)
        } else {
            "unknown".to_string()
        };
        let txh = prop(&meta, "createTxHash");
        let tx_part = if txh.js_truthy() {
            let s = txh.js_to_string();
            let stripped = s.strip_prefix("0x").unwrap_or(&s);
            format!(" createTx={}", utf16_slice(stripped, 0, 8))
        } else {
            String::new()
        };
        lines.push(format!(
            "created={} creator={}{}",
            truthy_or_q(&prop(&meta, "createdAt")),
            creator_str,
            tx_part
        ));
        if matches!(prop(snapshot, "dtBase"), JsVal::String(ref s) if s == "first_tick") {
            lines.push("⚠ token 创建时间缺失：t+Ns 基准退化为首 tick 时刻（非创建时刻）".to_string());
        }
        lines.push("聚合路由（GMGN）机制：大量下单方共用一个路由合约成交，真人 bot 都常走——走路由本身不区分真人/自动化；[TICKS] 行的 w= 为该笔实际发起地址。发起人无法解析的行显示 w=UNRESOLVED*（证据洞，不计入任何钱包）。".to_string());
        parts.push(format!("[TOKEN]\n{}", lines.join("\n")));
    }

    // ── [ANCHOR] ──
    {
        let anchor = prop(snapshot, "anchor");
        let capped = prop(snapshot, "capped").js_truthy();
        let mut lines: Vec<String> = vec![format!(
            "本材料 = 截至第 {} 笔 tick 的 as-of 切片{}。判定对象=此刻入场时机（时点），不是 token 终身属性，也不是盘面是否作弊。",
            prop(&anchor, "tickCount").js_to_string(),
            if capped {
                "（token 历史超拉数帽：窗口=最早一段+最近一段，中段未含——统计仅基于窗口内行）"
            } else {
                ""
            }
        )];
        let si = prop(snapshot, "signalInfo");
        if si.js_truthy() && is_obj(&si) {
            let strat = prop(&si, "strategyName");
            let fp = prop(&si, "firePriceBnb");
            lines.push(format!(
                "信号溯源: {}@{}{}{}（测试集采样点——材料本身与实时引擎路径同源）",
                truthy_or_q(&prop(&si, "signalId")),
                truthy_or_q(&prop(&si, "createdAt")),
                if strat.js_truthy() {
                    format!(" 策略={}", strat.js_to_string())
                } else {
                    String::new()
                },
                if !is_nullish(&fp) {
                    format!(" fire价={}", fmt_price(&fp))
                } else {
                    String::new()
                }
            ));
        }
        let cb_raw = prop(snapshot, "cheatBurst");
        if cb_raw.js_truthy() {
            let cb = cb_raw;
            let flow = {
                let net = prop(&cb, "waveWalletNetBnb");
                if is_nullish(&net) {
                    String::new()
                } else {
                    let sell_back = prop(&cb, "waveSellBackPct");
                    let sb = if is_nullish(&sell_back) {
                        "?".to_string()
                    } else {
                        sell_back.js_to_string()
                    };
                    format!("、波钱包全窗净额 {} BNB（卖回 {}%）", net.js_to_string(), sb)
                }
            };
            let span = {
                let sec = prop(&cb, "secSinceWaveEnd");
                if is_nullish(&sec) {
                    String::new()
                } else {
                    format!("、波末距锚点 {}s", sec.js_to_string())
                }
            };
            let last_gap = prop(&cb, "lastGapSec");
            let last_gap = if is_nullish(&last_gap) {
                prop(&cb, "maxGapSec")
            } else {
                last_gap
            };
            let exit_buy = prop(&cb, "exitWaveBuyBnb");
            let exit_buy = if is_nullish(&exit_buy) {
                prop(&cb, "waveBuyBnb")
            } else {
                exit_buy
            };
            let exit_w = prop(&cb, "exitWaveWallets");
            let exit_w = if is_nullish(&exit_w) {
                prop(&cb, "waveWallets")
            } else {
                exit_w
            };
            lines.push(format!(
                "作弊盘检测 burst 判定: 本票在作弊盘检测（同窗）中已判定为 burst 形状（长期沉积后一朝放量操盘；最后静默段 {}s、出口后最密波买 {} BNB / {} 钱包{}{}）——activity_level 判读采信该结论：沉积期低活跃度正是 burst 形状的前提而非拒买证据，activity_level 选 burst（不因全窗量级低压低档；本题不重复判定 burst 形状）",
                nn_or_q(&last_gap),
                nn_or_q(&exit_buy),
                nn_or_q(&exit_w),
                flow,
                span
            ));
        }
        parts.push(format!("[ANCHOR]\n{}", lines.join("\n")));
    }

    // ── [PRECOMPUTED] ──
    {
        let mut lines: Vec<String> = Vec::new();
        // ① 时点位置
        {
            let cvath = prop(&b, "currentVsAthPct");
            let ath_part = if is_nullish(&cvath) {
                "?".to_string()
            } else {
                format!("{}%", to_fixed_str(fnum(&cvath), 2))
            };
            let sec_ath = prop(&b, "secSinceAth");
            lines.push(format!(
                "时点位置: token 龄 {}s（窗口跨度 {}s）；末可靠价较全窗 ATH {}{}，近 120s 创全窗新高={}",
                nn_or_q(&prop(&b, "tokenAgeSec")),
                nn_or_q(&prop(&b, "spanSec")),
                ath_part,
                if !is_nullish(&sec_ath) {
                    format!("（距 ATH {}s）", sec_ath.js_to_string())
                } else {
                    String::new()
                },
                yn(&prop(&b, "madeHigh120"))
            ));
        }
        // ①a 发行价位置
        {
            let signed = |v: &JsVal| -> String {
                if is_nullish(v) {
                    "?".to_string()
                } else {
                    let x = fnum(v);
                    format!(
                        "{}{}%",
                        if x > 0.0 { "+" } else { "" },
                        to_fixed_str(x, 1)
                    )
                }
            };
            lines.push(format!(
                "发行价位置: 现价较发行价 {}，锚窗最高价较发行价 {}，锚窗涨起后最低价较发行价 {}，现价高于该最低 {}（发行价 {} BNB；? = ticks 未覆盖出生段或从未离开 almost_launch=无回到语义，不冒充）",
                signed(&prop(&b, "currentVsLaunchPct")),
                signed(&prop(&b, "athVsLaunchPct")),
                signed(&prop(&b, "minVsLaunchPct")),
                if is_nullish(&prop(&b, "curVsMinGapPct")) {
                    "?".to_string()
                } else {
                    format!("{}pp", to_fixed_str(fnum(&prop(&b, "curVsMinGapPct")), 1))
                },
                fmt_price(&prop(&b, "launchPriceBnb")),
            ));
        }
        // ①b 市值位置
        lines.push(format!(
            "市值位置(BNB 域): 现价市值 {} / 窗内峰市值 {} / 较峰回撤 {}（? = supply 或可靠价缺失；窗=拉数窗，短龄票≈全史）",
            nn_or_q(&prop(&b, "mcapBnb")),
            nn_or_q(&prop(&b, "mcapPeakBnb")),
            pct_fixed2(&prop(&b, "mcapFromPeakPct")),
        ));
        // ①c holder 流向
        lines.push(format!(
            "holder 流向: 现正净持仓钱包 {} 个；近 60s 变化 {}（剔路由伪钱包；? = token 数量证据缺失）",
            nn_or_q(&prop(&b, "holdersNow")),
            {
                let hd = prop(&b, "holdersDelta60");
                if is_nullish(&hd) {
                    "?".to_string()
                } else {
                    signed_int(&hd)
                }
            }
        ));
        // ② 近窗动量
        {
            let chg = |v: &JsVal| -> String {
                if is_nullish(v) {
                    "?".to_string()
                } else {
                    format!("{}%", to_fixed_str(fnum(v), 2))
                }
            };
            lines.push(format!(
                "近窗动量(涨跌%): 5s {} / 10s {} / 30s {}（窗末可靠价 vs 窗起点前最后一笔可靠价；窗内无更早价则自全窗首可靠价起算——短窗常见，含义=可得最早价以来的动量；? = 可靠价不足）",
                chg(&prop(&b, "chg5Pct")),
                chg(&prop(&b, "chg10Pct")),
                chg(&prop(&b, "chg30Pct")),
            ));
        }
        // ②b 回看速度
        {
            let chg = |v: &JsVal| -> String {
                if is_nullish(v) {
                    "?".to_string()
                } else {
                    format!("{}%", to_fixed_str(fnum(v), 2))
                }
            };
            lines.push(format!(
                "回看速度(5秒段): 全窗最大涨幅 {} / 最大跌幅 {}；临近段(锚前120s)最大涨幅 {} / 最大跌幅 {}（可靠价滚动 5s 窗最陡段；涨幅不是速度，判「前期暴涨/暴跌」以此为速锚而非累计涨幅；点位性质判读原料——临近段单段跌 ≥15%=急跌砸盘进行时（crash 判轴=无回调+无换手对倒、速度不设限——见题面）、单段涨 ≥15%=尖刺拉升；? = 可靠价不足）",
                chg(&prop(&b, "maxChg5Pct")),
                chg(&prop(&b, "maxDn5Pct")),
                chg(&prop(&b, "nearMaxUp5Pct")),
                chg(&prop(&b, "nearMaxDn5Pct")),
            ));
        }
        // BP72 暴跌血缘行
        {
            let dip = prop(&b, "recentDip5Pct");
            if !is_nullish(&dip) {
                let chg = |v: &JsVal| -> String {
                    if is_nullish(v) {
                        "?".to_string()
                    } else {
                        format!("{}%", to_fixed_str(fnum(v), 2))
                    }
                };
                lines.push(format!(
                    "近期暴跌段(锚前30秒内最深5秒段): {}、距今 {} 秒、现价距该段起点 {}（未收复幅度——暴跌血缘直供：深段就在近 20 秒内且现价未收复=买点处于暴跌后的余波而非独立低点；已收复/距今远=跌势已走完；? = 可靠价不足或 30 秒内无 5 秒段）",
                    chg(&dip),
                    nn_or_q(&prop(&b, "recentDip5SecAgo")),
                    chg(&prop(&b, "recentDip5UnrecoveredPct")),
                ));
            }
        }
        // BP79 趋势打断行
        {
            let sec_swing = prop(&b, "secSinceSwingHigh");
            let has_swing = !is_nullish(&sec_swing);
            let chg5 = prop(&b, "chg5Pct");
            let chg_deep = !is_nullish(&chg5) && fnum(&chg5) <= -15.0;
            if has_swing || chg_deep {
                let sgn = |v: &JsVal| -> String {
                    if is_nullish(v) {
                        "?".to_string()
                    } else {
                        let x = fnum(v);
                        format!(
                            "{}{}%",
                            if x >= 0.0 { "+" } else { "" },
                            to_fixed_str(x, 1)
                        )
                    }
                };
                let swing_part = if has_swing {
                    format!(
                        "最近确认摆高点距今 {}s、现价距该摆高 {}、上升腿（前一确认摆低/序列起点→摆高）{}/{}s（≥20% 摆动确认的峰——峰刚确认数十秒内现价深跌距峰 ≥25%=涨段被垂直砸断：「涨着涨着一下子闪崩」；**形态前提=上升腿是有一定时长的持续上涨（参考 ≥60s 且涨幅 ≥20%）**——秒级开盘脉冲（如十几秒翻倍后回落）不算「涨着涨着」，不走摆点轴照数值臂评估；摆高距今可超 60s（峰后横盘无 20% 摆动确认=摆高停旧）时看打断余波口：上升腿 ≥60s∧≥20% 结束后锚前 30s 内 ≥15% 深段且未收复 ≤-20（近期暴跌段行）=打断刚落地的余波，同属打断家族）",
                        sec_swing.js_to_string(),
                        sgn(&prop(&b, "currentVsSwingHighPct")),
                        sgn(&prop(&b, "swingRisePct")),
                        nn_or_q(&prop(&b, "swingRiseSec")),
                    )
                } else {
                    "无确认摆点（新票/单边行情——摆动轴不适用，由 chg 同深轴判）".to_string()
                };
                let chg10 = prop(&b, "chg10Pct");
                let diff = if !is_nullish(&chg5) && !is_nullish(&chg10) {
                    to_fixed_str(fnum(&chg5) - fnum(&chg10), 1)
                } else {
                    "?".to_string()
                };
                lines.push(format!(
                    "趋势打断: {}；chg5 与 chg10 差 {}pp（同深≈0=砸盘刚开始无铺垫、急跌进行时；chg5 明显浅于 chg10=下跌主体已过去几秒，非进行时）（crash 判轴直供——打断家族（摆点轴/chg 同深/打断余波三口，均含上升腿形态前提）命中唯一放行出口=反弹两件套（chg5 转正∧未收复收窄 -20 内）；「买入力在场」豁免对打断家族不适用——砸穿途中/刚落地余波里的买力是接刀不是承接）",
                    swing_part, diff
                ));
            }
        }
        // ③ 近窗流量
        {
            let win = prop(&b, "win");
            let w30 = prop(&win, "30");
            let w60 = prop(&win, "60");
            let w120 = prop(&win, "120");
            let flow = |w: &JsVal| -> String {
                if w.js_truthy() {
                    format!(
                        "买 {}×{} 卖 {}×{} 净 {}",
                        fmt_bnb(&prop(w, "buyBnb")),
                        prop(w, "buyN").js_to_string(),
                        fmt_bnb(&prop(w, "sellBnb")),
                        prop(w, "sellN").js_to_string(),
                        fmt_bnb(&prop(w, "netBnb"))
                    )
                } else {
                    "?".to_string()
                }
            };
            lines.push(format!(
                "近窗流量(BNB): 30s {} ｜ 60s {} ｜ 120s {}（净=买−卖；60s 买占双边 {}）",
                flow(&w30),
                flow(&w60),
                flow(&w120),
                if w60.js_truthy() {
                    fmt_pct(&prop(&w60, "buySharePct"), "%")
                } else {
                    "?".to_string()
                }
            ));
        }
        // ④ 节奏趋势 + burst 波
        {
            let burst = prop(&b, "burst5In120");
            let rt = prop(&b, "rateTrend");
            lines.push(format!(
                "节奏趋势: 近 120s 前半 {} 笔/分 / 后半 {} 笔/分{}；最密 5s 波（120s 内）: {}（? = 窗内行不足）",
                nn_or_q(&prop(&b, "halfTpmEarly")),
                nn_or_q(&prop(&b, "halfTpmLate")),
                if rt.js_truthy() {
                    format!(
                        "（代码倾向 {}——参考比值，你从 [TICKS] 末段密度自行校验）",
                        rt.js_to_string()
                    )
                } else {
                    String::new()
                },
                if burst.js_truthy() {
                    format!(
                        "{} 笔 / 买 {} / {} 钱包",
                        prop(&burst, "n").js_to_string(),
                        fmt_bnb(&prop(&burst, "buyBnb")),
                        prop(&burst, "wallets").js_to_string()
                    )
                } else {
                    "?".to_string()
                }
            ));
        }
        // BP79 买期/卖期分界
        {
            let ps = prop(&b, "phaseSplit");
            if ps.js_truthy() {
                let pb = prop(&ps, "postBundledBlock");
                let post_sell = js_or_zero(&prop(&ps, "postSellBnb"));
                let post_buy = js_or_zero(&prop(&ps, "postBuyBnb"));
                let post_sum = to_num(&post_sell) + to_num(&post_buy);
                // JS: +((...)*100).toFixed(1) then `${sellShare ?? '?'}`
                let sell_share_final = if post_sum > 0.0 {
                    let v = (to_num(&post_sell) / post_sum) * 100.0;
                    jsnum::number_to_string(jsnum::parse_float(&to_fixed_str(v, 1)))
                } else {
                    "?".to_string()
                };
                let pre_dust_buy = js_or_zero(&prop(&ps, "preDustBuyN"));
                let pre_dust_sell = js_or_zero(&prop(&ps, "preDustSellN"));
                let dust_part = if pre_dust_buy.js_truthy() || pre_dust_sell.js_truthy() {
                    format!(
                        "（另有尘级买 {} 笔/尘级卖 {} 笔不计）",
                        pre_dust_buy.js_to_string(),
                        pre_dust_sell.js_to_string()
                    )
                } else {
                    "、零卖出".to_string()
                };
                lines.push(format!(
                    "买期/卖期分界(首笔像样卖@t+{}s): 首卖距今买点 {}s；首卖前（纯买期段）尘门后买入 {}×{}{}、占全窗尘门后买入 {}%；首卖后 买入 {}×{} / 卖出 {}×{}、卖占首卖后成交 {}%{}（尘门=买 <0.05 / 卖 <0.01 不计；「先买后卖一波流」=首卖前基本只有买 ∧ 卖期在买点前夕刚启动 ∧ 卖期卖占绝对主导〔参考 ≥80%，买卖同量级交织（2:1 级）不算卖期〕——判读见盘面分类题⑨桶）",
                    nn_or_q(&prop(&ps, "firstSellDt")),
                    nn_or_q(&prop(&ps, "secSinceFirstSell")),
                    fmt_bnb(&prop(&ps, "preBuyBnb")),
                    nn_or_q(&prop(&ps, "preBuyN")),
                    dust_part,
                    nn_or_q(&prop(&ps, "preBuySharePct")),
                    fmt_bnb(&prop(&ps, "postBuyBnb")),
                    nn_or_q(&prop(&ps, "postBuyN")),
                    fmt_bnb(&prop(&ps, "postSellBnb")),
                    nn_or_q(&prop(&ps, "postSellN")),
                    sell_share_final,
                    if pb.js_truthy() {
                        format!(
                            "、最大同块买入合计 {} BNB×{} 笔（同块捆绑=组织性分仓，不是换手承接）",
                            fmt_bnb(&prop(&pb, "buyBnb")),
                            prop(&pb, "n").js_to_string()
                        )
                    } else {
                        String::new()
                    },
                ));
            }
        }
        // BP77 塞单簇
        {
            let eq_max = prop(&b, "exactEqualBlockMaxWallets");
            if !is_nullish(&eq_max) && fnum(&eq_max) >= 2.0 {
                let cs: Vec<String> = arr(&prop(&b, "exactEqualBlockClusters"))
                    .iter()
                    .map(|c| {
                        format!(
                            "块{} {} 钱包×{}（{} 笔合计 {}）",
                            prop(c, "block").js_to_string(),
                            prop(c, "wallets").js_to_string(),
                            to_fixed_str(fnum(&prop(c, "amt")), 4),
                            prop(c, "n").js_to_string(),
                            fmt_bnb(&prop(c, "sumBnb"))
                        )
                    })
                    .collect();
                lines.push(format!(
                    "同块等额买单(锚窗): 最大簇 {} 钱包{}（同一 block 内完全等额金额的多钱包买入=组织性分仓/塞单形状；金额四位小数全等 ∧ ≥2 钱包成簇、已过尘门，router 聚合行天然不成簇；**≥8 钱包的簇=代码侧塞单门直接拒买，不走本题判读**）",
                    eq_max.js_to_string(),
                    if cs.is_empty() {
                        String::new()
                    } else {
                        format!("——{}", cs.join("；"))
                    }
                ));
            }
        }
        // BP77 恶意砸块族
        {
            let db1 = prop(&b, "dumpBlock");
            if db1.js_truthy() {
                let tsp = prop(&db1, "topSellerPct");
                let fb = prop(&db1, "followBuyBnb");
                lines.push(format!(
                    "恶意砸块(单block): 块 {} 卖 {} BNB、块内 {}%、卖方 {} 钱包（剔路由）、最大卖家占 {}、砸后60s承接比 {}、距锚 {} 秒、砸后已见买入 {} BNB（块首行时刻 t+{} 秒；承接比=砸块末行后 60 秒买入额÷砸卖额、买入已剔同钱包同块闪进闪出（买完同块卖回）的往返单——砸掉的货有没有人接的直接度量，承接 ≥0.5=有承接的正常出货/换手；? =砸块距锚 <10 秒观察窗未启——**贴锚砸盘臂判读：已见买入占砸卖额可忽略（参考 <30%）=砸完立刻把价格按到买点、尚无人接，同落恶意砸盘；已见买入达砸卖额三成上下=承接正在形成不落**）",
                    prop(&db1, "block").js_to_string(),
                    fmt_bnb(&prop(&db1, "sellBnb")),
                    prop(&db1, "dropPct").js_to_string(),
                    prop(&db1, "sellers").js_to_string(),
                    if !is_nullish(&tsp) {
                        format!("{}%", tsp.js_to_string())
                    } else {
                        "?".to_string()
                    },
                    nn_or_q(&prop(&db1, "followBuyRatio")),
                    nn_or_q(&prop(&db1, "secToAnchor")),
                    if !is_nullish(&fb) { fmt_bnb(&fb) } else { "?".to_string() },
                    prop(&db1, "dt").js_to_string(),
                ));
            }
            let db2 = prop(&b, "dump2Block");
            if db2.js_truthy() {
                let tsp = prop(&db2, "topSellerPct");
                let fb = prop(&db2, "followBuyBnb");
                lines.push(format!(
                    "恶意砸块(相邻两block): 块 {}→{} 合并卖 {} BNB、首块首价→末块末价 {}%、卖方并集 {} 钱包（剔路由）、最大卖家占 {}、砸后60s承接比 {}、距锚 {} 秒、砸后已见买入 {} BNB（连续两块接力砸=把巨量拆成相邻两块的形状；判读口径同单块行——贴锚砸盘臂同款）",
                    prop(&db2, "block").js_to_string(),
                    prop(&db2, "block2").js_to_string(),
                    fmt_bnb(&prop(&db2, "sellBnb")),
                    prop(&db2, "dropPct").js_to_string(),
                    prop(&db2, "sellers").js_to_string(),
                    if !is_nullish(&tsp) {
                        format!("{}%", tsp.js_to_string())
                    } else {
                        "?".to_string()
                    },
                    nn_or_q(&prop(&db2, "followBuyRatio")),
                    nn_or_q(&prop(&db2, "secToAnchor")),
                    if !is_nullish(&fb) { fmt_bnb(&fb) } else { "?".to_string() },
                ));
            }
        }
        // ⑤ 参与结构（近 60s）
        {
            let win = prop(&b, "win");
            let w60 = prop(&win, "60");
            let wv = |k: &str| -> String {
                if w60.js_truthy() {
                    prop(&w60, k).js_to_string()
                } else {
                    "?".to_string()
                }
            };
            lines.push(format!(
                "参与结构(近60s): 笔/分 {}；买家 {} / 卖家 {} / 新进场 {}（全窗首见买入落在窗内）；top1 买集中度 {} / top1 卖 {}（剔路由伪钱包）；路由买占比 {}（散户通道代理，纯事实）",
                wv("ticksPerMin"),
                wv("buyers"),
                wv("sellers"),
                wv("newBuyers"),
                fmt_pct(&prop(&b, "top1BuyPct60"), "%"),
                fmt_pct(&prop(&b, "top1SellPct60"), "%"),
                fmt_pct(&prop(&b, "routerBuyPct60"), "%"),
            ));
        }
        // ⑥ 卖压（近 60s）
        {
            let win = prop(&b, "win");
            let w60 = prop(&win, "60");
            let bhs = prop(&b, "bigHolderSellBnb60");
            lines.push(format!(
                "卖压(近60s): 卖出 {}；清仓式卖出钱包 {} 个（近 60s 卖出后全窗净持仓≤0；? = token 数量证据缺失）；全窗正净持仓 top5 钱包近 60s 卖出合计 {}",
                if w60.js_truthy() {
                    format!(
                        "{}×{}",
                        fmt_bnb(&prop(&w60, "sellBnb")),
                        prop(&w60, "sellN").js_to_string()
                    )
                } else {
                    "?".to_string()
                },
                nn_or_q(&prop(&b, "exitSellerCount60")),
                if !is_nullish(&bhs) {
                    format!("{} BNB", fmt_bnb(&bhs))
                } else {
                    "?".to_string()
                }
            ));
        }
        // ⑦ 全窗背景
        lines.push(format!(
            "全窗背景: 总买入 {} BNB / {} 笔；总卖出 {} BNB / {} 笔；独立钱包（剔路由伪钱包）{}",
            fmt_bnb(&prop(&d, "totalBuyBnb")),
            prop(&d, "buyN").js_to_string(),
            fmt_bnb(&prop(&d, "totalSellBnb")),
            prop(&d, "sellN").js_to_string(),
            prop(&d, "walletCount").js_to_string()
        ));
        lines.push(format!(
            "活跃度数值: 每分钟 {} 笔 / 笔均 {} BNB / 买盘中位 {} BNB / 金额吞吐 {} BNB/分钟 / 最大交易间隔 {} 秒 / 无交易期占比 {}%（间隔 ≥20s 静默段合计÷窗长） / 窗内最大回撤 {}% / 窗口时长 {} 秒 共 {} 笔（全窗口径=买入点位之前的整个锚窗）",
            nn_or_q(&prop(&d, "ticksPerMin")),
            nn_or_q(&prop(&d, "avgTradeBnb")),
            nn_or_q(&prop(&d, "buyMedianBnb")),
            nn_or_q(&prop(&d, "throughputBnbPerMin")),
            nn_or_q(&prop(&d, "maxGapSec")),
            nn_or_q(&prop(&d, "idlePct")),
            nn_or_q(&prop(&d, "maxDrawdownPct")),
            nn_or_q(&prop(&d, "spanSec")),
            nn_or_q(&prop(&d, "tickCount")),
        ));
        // BP13 临近买点段
        {
            let ns = prop(&d, "nearSegTickN");
            if !is_nullish(&ns) {
                lines.push(format!(
                    "临近买点段(最后30秒): {} 笔（买 {} / 卖 {}）/ {} 笔每分钟 / 段内金额吞吐 {} BNB/分钟 / 段内买盘中位 {} BNB / 段内最大间隔 {} 秒（买入点位之前的直接承接环境——开盘段/前期密集不救临近死寂）",
                    ns.js_to_string(),
                    nn_or_q(&prop(&d, "nearSegBuyN")),
                    nn_or_q(&prop(&d, "nearSegSellN")),
                    nn_or_q(&prop(&d, "nearSegTicksPerMin")),
                    nn_or_q(&prop(&d, "nearSegBnbPerMin")),
                    nn_or_q(&prop(&d, "nearSegBuyMedianBnb")),
                    nn_or_q(&prop(&d, "nearSegMaxGapSec")),
                ));
            }
        }
        // BP28/BP72 锚前尾段
        {
            let ta_raw = prop(&b, "activity");
            let ta = if ta_raw.js_truthy() && is_obj(&ta_raw) {
                ta_raw
            } else {
                JsVal::object()
            };
            let t5 = prop(&ta, "nearTail5TickN");
            if !is_nullish(&t5) {
                lines.push(format!(
                    "锚前尾段(最后5秒): {} 笔（买 {}）合计买 {} BNB、占全窗买入 {}%（买点时刻的即时状态——多笔且金额可观=锚点落在涌入波内，临近死寂判读不成立；仅 1 笔/尘级=锚点即静默边界、买点时刻盘面死寂；占比口径=买量是否仍占全窗流量实质份额，两成上下=burst 已过的顶部、三分之一以上=拉升进行时）",
                    t5.js_to_string(),
                    nn_or_q(&prop(&ta, "nearTail5BuyN")),
                    nn_or_q(&prop(&ta, "nearTail5BuyBnb")),
                    nn_or_q(&prop(&ta, "nearTail5BuySharePct")),
                ));
            }
            let t10 = prop(&ta, "nearTail10TickN");
            if !is_nullish(&t10) {
                lines.push(format!(
                    "临近尾窗(尾10秒/前20秒): 尾 10 秒 {} 笔、吞吐 {} BNB/分钟、卖侧独立钱包 {} 个；此前 20 秒吞吐 {} BNB/分钟（活跃度定档主锚=临近买点四臂判读：尾 10 秒多个独立钱包几乎纯卖（买入趋零/纯尘）=协同出货，档位照实落超高、不因买卖失衡降档；尾 10 秒吞吐较此前 20 秒断崖下降+尾 5 秒趋零/纯尘=临近衰减，全窗密集不救；尾 10 秒未断崖且尾 5 秒仍有真实买入（AMM 卖出恒被池子接走，买入方向才是买方需求在场）=临近仍活；前 20 秒死寂而尾段有真实流量=静默后涌入，全窗稀疏不抹——吞吐为固定窗归一，前 20 秒零流量=0 有证据零值）",
                    t10.js_to_string(),
                    nn_or_q(&prop(&ta, "nearTail10BnbPerMin")),
                    nn_or_q(&prop(&ta, "nearTail10SellWallets")),
                    nn_or_q(&prop(&ta, "nearPre20BnbPerMin")),
                ));
            }
            let t10b = prop(&ta, "nearTail10BuyN");
            if !is_nullish(&t10b) {
                lines.push(format!(
                    "锚前尾段买卖对比(最后10秒): 买 {} 笔 / {} BNB、卖 {} BNB（本地买方在场性直供——「换手中的低点」要求双边：买入归零/纯尘而卖出可观=只有卖方在推进、不是对倒换手；双边都尘级=量能枯竭的平静，与卖方单边推进分开判读）",
                    t10b.js_to_string(),
                    nn_or_q(&prop(&ta, "nearTail10BuyBnb")),
                    nn_or_q(&prop(&ta, "nearTail10SellBnb")),
                ));
            }
        }
        // BP14 筹码结构
        {
            let c_raw = prop(&b, "chip");
            let c = if c_raw.js_truthy() && is_obj(&c_raw) {
                c_raw
            } else {
                JsVal::object()
            };
            lines.push(format!(
                "筹码结构: famous 控盘占比 {}%（famous 名单+跟单簇正净持仓 ÷ 全场正净；≥50=dominant 控盘主导）｜跟单集中度 {}% / 集团买入占比 {}%（联立加重臂：≥45 / ≥80）｜正净持有者 {} 个，第一大占流通 {}% / 前二 {}% / 前三 {}%（持有者 ≥10 单一 >45%/前二 >55%/前三 >70% 任一过线=垄断坐实）｜买过钱包 {} 个 vs 正净持有 {} 个（参与/持有分叉——买过的人不少、拿货的只有两三个=拉高出货前奏）｜同块簇持仓 {}% / 等额带簇持仓 {}%（? = 筹码结构证据缺失，如实判缺不猜）",
                pct1_bare(&prop(&c, "famousDominancePct")),
                pct1_bare(&prop(&c, "famousFollowerTop3Pct")),
                pct1_bare(&prop(&c, "famousGroupBuyPct")),
                nn_or_q(&prop(&c, "posHolderCount")),
                pct1_bare(&prop(&c, "top1HoldCircPct")),
                pct1_bare(&prop(&c, "top1Top2HoldCircPct")),
                pct1_bare(&prop(&c, "top3HoldCircPct")),
                nn_or_q(&prop(&c, "buyersTotal")),
                nn_or_q(&prop(&c, "posHolderCount")),
                pct1_bare(&prop(&c, "sameBlockHoldPct")),
                pct1_bare(&prop(&c, "equalBandHoldPct")),
            ));
        }
        // BP53 famous 痕迹
        {
            let ft = prop(&b, "famousTraces");
            if is_nullish(&ft) {
                lines.push("famous 痕迹: ?（名单缺失，famous 轴不可评）".to_string());
            } else {
                let wallets_val = prop(&ft, "wallets");
                let wallets = arr(&wallets_val);
                if wallets.is_empty() {
                    lines.push("famous 痕迹: 锚窗内名单钱包 0 个（无 famous 活动证据，famous 轴不适用）".to_string());
                } else {
                    let rows: Vec<String> = wallets
                        .iter()
                        .map(|e| {
                            let bb = prop(e, "buyBnb");
                            let sb = js_or_zero(&prop(e, "sellBnb"));
                            let entry = prop(e, "entryVsLaunchPct");
                            let hold = prop(e, "holdSec");
                            let buy_ratio = if fnum(&bb) > 0.0 {
                                to_fixed_str((fnum(&sb) / fnum(&bb)) * 100.0, 1)
                            } else {
                                "?".to_string()
                            };
                            format!(
                                "{} 买 {}×{}（首买@{} 价较该票首价 {}{}{}）卖 {}×{}（首卖@{}）净 {}（卖出/买入 {}%）",
                                short_wallet(&prop(e, "w")),
                                to_fixed_str(fnum(&bb), 4),
                                prop(e, "buyN").js_to_string(),
                                fmt_dt(&prop(e, "firstBuyDt")),
                                if is_nullish(&entry) {
                                    "?".to_string()
                                } else {
                                    format!("{}%", entry.js_to_string())
                                },
                                if !is_nullish(&hold) {
                                    format!(" 持有 {}s", hold.js_to_string())
                                } else {
                                    String::new()
                                },
                                if prop(e, "fastFlip").js_truthy() {
                                    "（快进快出·已清仓）"
                                } else {
                                    ""
                                },
                                to_fixed_str(fnum(&sb), 4),
                                prop(e, "sellN").js_to_string(),
                                fmt_dt(&prop(e, "firstSellDt")),
                                signed_fixed4(&prop(e, "netBnb")),
                                buy_ratio
                            )
                        })
                        .collect();
                    let gb = prop(&ft, "groupBuyBnb");
                    let gs = prop(&ft, "groupSellBnb");
                    let pn = prop(&ft, "presenceNetBnb");
                    let pn_val = if is_nullish(&pn) {
                        JsVal::Number(0.0)
                    } else {
                        pn
                    };
                    lines.push(format!(
                        "famous 痕迹: 锚窗内名单钱包 {} 个——{}｜合计买 {}（占全窗买 {}{}）卖 {}（占全窗卖 {}）Σ净 {}，净持仓>0 的名单钱包 {} 个、在场净额合计（净>0 钱包净额之和）{}（在场性判读三分：单钱包/Σ净 ≈0 或负=已清仓离场（收割完）；净 >0 但已卖出绝大部分（卖出/买入 ≥95%、净投入 ≈0 差微末）=收割中——收割完/收割中同落③桶残局臂、不适用退出臂；净投入与买入额相当（基本未卖）=在场持有，正常评估退出臂——famous 轴退出臂前提与③桶残局臂的证据行；**在场净额合计=尘埃量级（参考 <0.05 BNB）∧盘面基本归零过（发行价位置行「涨起后最低」≤+10%）后又流量涌入的 burst 重启形状=上一轮尘埃残仓不算在场（BP70 判读见③桶）**；时刻为锚窗内相对秒）｜**低价抢进速倒事实（BP63 纯计数，③桶低价抢进速倒臂三要件原料——判读见题面）：低位入场（首买价较该票首价 ≤+15% 且合计买入 ≥0.05 BNB；锚=票自身开盘首可靠价，窗口未覆盖出生段时=发行价常量）{}/{} 个、快进快出（首买→末卖 ≤60 秒且已清仓）{}/{} 个、买点在场持有（净 >0.005）{}/{} 个——三要件同时成立（臂成立态）：{}**",
                        wallets.len(),
                        rows.join("；"),
                        to_fixed_str(fnum(&gb), 4),
                        fmt_pct(&prop(&ft, "groupBuyPct"), "%"),
                        if fnum(&gb) < 0.5 {
                            "，**<0.5 BNB 零星量级——③桶抢筹臂绝对额不达线（参考线 ≥0.5，与 famous 进场撤离卖臂金额门同线），合计 <0.5 的零星 famous 买入不构成独食**"
                        } else {
                            ""
                        },
                        to_fixed_str(fnum(&gs), 4),
                        fmt_pct(&prop(&ft, "groupSellPct"), "%"),
                        signed_fixed4(&prop(&ft, "netSumBnb")),
                        prop(&ft, "inCustodyCount").js_to_string(),
                        signed_fixed4(&pn_val),
                        nn_or_q(&prop(&ft, "lowEntryN")),
                        wallets.len(),
                        nn_or_q(&prop(&ft, "fastFlipN")),
                        wallets.len(),
                        nn_or_q(&prop(&ft, "holdingN")),
                        wallets.len(),
                        if prop(&ft, "fastFlipArmReady").js_truthy() {
                            "是（低位入场 ≥1 ∧ 在场持有 0 ∧ 全部快进快出，读题面③桶反锚后落桶）"
                        } else {
                            "否"
                        }
                    ));
                }
            }
        }
        // priceArc
        {
            let pa = prop(&d, "priceArc");
            if pa.js_truthy() {
                let ath = prop(&pa, "ath");
                let drawdown = if fnum(&ath) > 0.0 {
                    format!(
                        "{}%",
                        to_fixed_str((fnum(&prop(&pa, "last")) / fnum(&ath) - 1.0) * 100.0, 1)
                    )
                } else {
                    "?".to_string()
                };
                lines.push(format!(
                    "价格拱(全窗可靠价): 首 {} → ATH {}（{}）→ 末 {}（较 ATH {}）",
                    fmt_price(&prop(&pa, "first")),
                    fmt_price(&ath),
                    fmt_dt(&prop(&pa, "athDt")),
                    fmt_price(&prop(&pa, "last")),
                    drawdown
                ));
            } else {
                lines.push("价格拱: 无可靠价行".to_string());
            }
        }
        // BP69 首笔买入
        {
            let fbb = prop(&b, "firstBuyBnb");
            if !is_nullish(&fbb) {
                let w_raw = prop(&b, "firstBuyWallet");
                let w = if w_raw.js_truthy() {
                    w_raw.js_to_string()
                } else {
                    String::new()
                };
                let w_disp = if w.is_empty() {
                    "?".to_string()
                } else {
                    format!(
                        "{}…{}",
                        utf16_slice(&w, 0, 10),
                        utf16_slice(&w, -4, 9999)
                    )
                };
                lines.push(format!(
                    "首笔买入: {} BNB @t+{}s（钱包 {}）占锚窗总买入 {}——占比 ≥40% 级=开盘单笔巨量一次性建仓（后续全尘埃单=买盘一次性用完的组织性证据；首买家此后短期内自卖=建仓与砸盘同伙）",
                    fmt_bnb(&fbb),
                    nn_or_q(&prop(&b, "firstBuyDtSec")),
                    w_disp,
                    if is_nullish(&prop(&b, "firstBuySharePct")) {
                        "?".to_string()
                    } else {
                        format!("{}%", prop(&b, "firstBuySharePct").js_to_string())
                    }
                ));
            }
        }
        // BP18 开盘段结构
        {
            let o_raw = prop(&b, "openSeg");
            let o = if o_raw.js_truthy() && is_obj(&o_raw) {
                o_raw
            } else {
                JsVal::object()
            };
            let bbn = prop(&o, "bigBuyN");
            if !is_nullish(&bbn) {
                let bs = prop(&o, "buySharePct");
                let lb = prop(&o, "lateBuyBnb");
                let lt = prop(&o, "lateTicksPerMin");
                lines.push(format!(
                    "开盘段结构(首30秒): 买入 {}×{} 笔、占全窗买入 {}；大额单(≥0.3 BNB) {} 笔合计 {} BNB；开盘段后: 买入 {}、密度 {}（开盘大户进入 vs 开局抢完即衰竭的结构判据；后段 ? = 窗口 ≤30s 无对比语义）",
                    fmt_bnb(&prop(&o, "buyBnb")),
                    nn_or_q(&prop(&o, "buyN")),
                    if is_nullish(&bs) {
                        "?".to_string()
                    } else {
                        format!("{}%", bs.js_to_string())
                    },
                    bbn.js_to_string(),
                    fmt_bnb(&prop(&o, "bigBuyBnb")),
                    if is_nullish(&lb) {
                        "?".to_string()
                    } else {
                        format!("{} BNB", fmt_bnb(&lb))
                    },
                    if is_nullish(&lt) {
                        "?".to_string()
                    } else {
                        format!("{} 笔/分", lt.js_to_string())
                    },
                ));
            }
        }
        // holdingsProfile
        {
            let hp = prop(&d, "holdingsProfile");
            let hp_arr = arr(&hp);
            if matches!(hp, JsVal::Array(_)) && !hp_arr.is_empty() {
                let prof: Vec<String> = hp_arr
                    .iter()
                    .enumerate()
                    .map(|(i, e)| {
                        let cp = prop(e, "circPct");
                        format!(
                            "第{}大 {}（占流通 {}，买 {}×{} 卖 {}×{}，首买@{}）",
                            i + 1,
                            short_wallet(&prop(e, "w")),
                            if !is_nullish(&cp) {
                                format!("{}%", to_fixed_str(fnum(&cp), 1))
                            } else {
                                "?".to_string()
                            },
                            fmt_bnb(&prop(e, "buyBnb")),
                            prop(e, "buyN").js_to_string(),
                            fmt_bnb(&prop(e, "sellBnb")),
                            prop(e, "sellN").js_to_string(),
                            fmt_dt(&prop(e, "firstBuyDt"))
                        )
                    })
                    .collect();
                lines.push(format!(
                    "全窗持仓前三(正净 token): {}（卖压行「top5」即此排名前五——大持仓近端动向另见 [WALLETS] 近 120s 字段）",
                    prof.join("；")
                ));
            }
        }
        // washPair
        {
            let wpc = prop(&d, "washPairCount");
            if !is_nullish(&wpc) {
                let ws = prop(&d, "washPairSellPct");
                let wb = prop(&d, "washPairBuyPct");
                let show = |v: &JsVal| -> String {
                    if matches!(v, JsVal::Null) {
                        "—".to_string()
                    } else {
                        format!("{}%", to_fixed_str(fnum(v), 1))
                    }
                };
                lines.push(format!(
                    "同块对敲: {} 对，配对买额占全部卖出 {} / 占全部买入 {}（左手换右手换手的直接度量；协同形状只作降档参考，作弊判定不归本题集）",
                    wpc.js_to_string(),
                    show(&ws),
                    show(&wb)
                ));
            }
        }
        // noBuySell
        {
            let nbsp = prop(&d, "noBuySellPct");
            if !is_nullish(&nbsp) {
                lines.push(format!(
                    "零买入纯卖方: {} 个钱包（全窗零买入、只卖出）合计卖出 {} BNB，占全部卖出 {}%（链外转入分仓出货形状——入场风险因素）",
                    prop(&d, "noBuySellWallets").js_to_string(),
                    fmt_bnb(&prop(&d, "noBuySellBnb")),
                    to_fixed_str(fnum(&nbsp), 1)
                ));
            }
        }
        // outlier
        {
            let outlier_n = arr(&prop(snapshot, "ticks"))
                .iter()
                .filter(|t| prop(t, "outlier").js_truthy())
                .count();
            if outlier_n > 0 {
                lines.push(format!(
                    "价格离群(outlier)行 {} 笔：资金统计照计，其价格不可信已从价格口径剔除（tick 行标 [OUTLIER]）",
                    outlier_n
                ));
            }
        }
        parts.push(format!("[PRECOMPUTED]（代码端已算事实，直接采信）\n{}", lines.join("\n")));
    }

    // ── [PRICE] ──
    {
        let buckets_val = prop(&b, "priceBuckets");
        let buckets = arr(&buckets_val);
        let mut lines: Vec<String> = Vec::new();
        let mut i = 0;
        while i < buckets.len() {
            let end = std::cmp::min(i + 5, buckets.len());
            let row: Vec<String> = buckets[i..end]
                .iter()
                .map(|x| {
                    format!(
                        "{}@{}",
                        fmt_dt(&prop(x, "dt")),
                        fmt_price(&prop(x, "price"))
                    )
                })
                .collect();
            lines.push(row.join("  "));
            i += 5;
        }
        parts.push(format!(
            "[PRICE]（全窗可靠价轨迹：等笔距 20 桶，桶=该段末笔可靠价——看形状斜率与位置，勿当逐笔数据）\n{}",
            if lines.is_empty() {
                "（可靠价不足，无轨迹）".to_string()
            } else {
                lines.join("\n")
            }
        ));
    }

    // ── [TICKS] ──
    {
        let ticks_val = prop(snapshot, "ticks");
        let ticks = arr(&ticks_val);
        let shown: Vec<&JsVal> = if ticks.len() > TICK_SHOW_MAX {
            let mut v: Vec<&JsVal> = Vec::new();
            v.extend(ticks.iter().take(TICK_HEAD_KEEP));
            v.extend(ticks.iter().skip(ticks.len() - (TICK_SHOW_MAX - TICK_HEAD_KEEP)));
            v
        } else {
            ticks.iter().collect()
        };
        if ticks.len() > TICK_SHOW_MAX {
            ticks_truncated = true;
        }
        let mut lines: Vec<String> = Vec::new();
        if ticks_truncated {
            lines.push(format!(
                "（共 {} 笔，超展示帽：保留最早 {} 笔 + 最近 {} 笔，中段省略——[PRECOMPUTED]/[PRICE] 统计仍基于全窗口）",
                ticks.len(),
                TICK_HEAD_KEEP,
                TICK_SHOW_MAX - TICK_HEAD_KEEP
            ));
        }
        let creator = prop(&meta, "creatorAddress");
        for t in shown {
            let wallet = prop(t, "wallet");
            let w = if prop(t, "senderMissing").js_truthy() && is_router_wallet(&wallet) {
                "w=UNRESOLVED*".to_string()
            } else {
                format!("w={}", short_wallet(&wallet))
            };
            let mut flags = String::new();
            if prop(t, "outlier").js_truthy() {
                flags.push_str("[OUTLIER]");
            }
            if wallet.js_truthy()
                && creator.js_truthy()
                && wallet.js_to_string().to_lowercase() == creator.js_to_string().to_lowercase()
            {
                flags.push_str("[CREATOR]");
            }
            let block = prop(t, "block");
            let blk_part = if matches!(block, JsVal::Null) {
                String::new()
            } else {
                format!(" blk={}", block.js_to_string())
            };
            let txh = prop(t, "txHash");
            let tx_part = if txh.js_truthy() {
                let s = txh.js_to_string();
                let stripped = s.strip_prefix("0x").unwrap_or(&s);
                format!(" tx={}", utf16_slice(stripped, 0, 8))
            } else {
                String::new()
            };
            let flags_part = if flags.is_empty() {
                String::new()
            } else {
                format!(" {}", flags)
            };
            lines.push(format!(
                "{} {} {} @{} {}{}{}{}",
                fmt_dt(&prop(t, "dt")),
                prop(t, "side").js_to_string(),
                fmt_bnb(&prop(t, "bnb")),
                fmt_price(&prop(t, "priceBnb")),
                w,
                blk_part,
                tx_part,
                flags_part
            ));
        }
        parts.push(format!(
            "[TICKS]（链上真序 (block, log_index)；tx=交易哈希前 8 位——相同 tx= 的行=同一笔链上交易拆出的多个事件）\n{}",
            lines.join("\n")
        ));
    }

    // ── [WALLETS] ──
    {
        let ticks_val = prop(snapshot, "ticks");
        let ticks = arr(&ticks_val);
        let t_end = bp_t_end_of(&ticks_val);
        let mut recent: HashMap<String, [f64; 4]> = HashMap::new();
        for t in ticks {
            let wallet = prop(t, "wallet");
            if !bp_in_win(t, &t_end, 120.0) || !wallet.js_truthy() || is_router_wallet(&wallet) {
                continue;
            }
            let key = wallet.js_to_string();
            let e = recent.entry(key).or_insert([0.0, 0.0, 0.0, 0.0]);
            let bnb = to_num(&js_or_zero(&prop(t, "bnb")));
            if matches!(prop(t, "side"), JsVal::String(ref s) if s == "BUY") {
                e[0] += bnb;
                e[1] += 1.0;
            } else {
                e[2] += bnb;
                e[3] += 1.0;
            }
        }
        let wallets_val = prop(snapshot, "wallets");
        let wallets = arr(&wallets_val);
        let shown: Vec<&JsVal> = wallets.iter().take(WALLET_SHOW_MAX).collect();
        if wallets.len() > WALLET_SHOW_MAX {
            wallets_truncated = true;
        }
        let mut lines: Vec<String> = Vec::new();
        if wallets_truncated {
            lines.push(format!(
                "（共 {} 个钱包，按买入额保留 top {}）",
                wallets.len(),
                WALLET_SHOW_MAX
            ));
        }
        for e in shown {
            let wv = prop(e, "w");
            let key = wv.js_to_string();
            let r = recent.get(&key);
            let recent_part = match r {
                Some(r) => format!(
                    "买 {}×{} 卖 {}×{}",
                    fmt_bnb(&JsVal::Number(r[0])),
                    jsnum::number_to_string(r[1]),
                    fmt_bnb(&JsVal::Number(r[2])),
                    jsnum::number_to_string(r[3])
                ),
                None => "买 0 卖 0".to_string(),
            };
            lines.push(format!(
                "{} 买 {}×{}(最大单笔{}) 卖 {}×{} 首买@{} 首卖@{} 末动@{}｜近120s {}{}",
                short_wallet(&wv),
                fmt_bnb(&prop(e, "buyBnb")),
                prop(e, "buyN").js_to_string(),
                fmt_bnb(&prop(e, "maxBuyBnb")),
                fmt_bnb(&prop(e, "sellBnb")),
                prop(e, "sellN").js_to_string(),
                fmt_dt(&prop(e, "firstBuyDt")),
                fmt_dt(&prop(e, "firstSellDt")),
                fmt_dt(&prop(e, "lastActDt")),
                recent_part,
                if prop(e, "isCreator").js_truthy() {
                    " [CREATOR]"
                } else {
                    ""
                }
            ));
        }
        parts.push(format!(
            "[WALLETS]（按买入额降序；已剔除聚合路由伪钱包；「最大单笔」=该钱包单笔最大买入额——0.2 级大户判据按单笔计不累计（BP55）；「近120s」=以锚末 tick 为终点的 120s 窗）\n{}",
            lines.join("\n")
        ));
    }

    // ── 判定指引 ──
    parts.push([
        "[判定指引]",
        "- [PRECOMPUTED]/[PRICE] 统计是代码端计算的事实，直接采信；你的任务是这些事实编不出的判断：此刻入场时机好坏。",
        "- 只判入场时机（时点），不下盘面性质结论：协同/作弊形状（等额阵列/对敲/分仓指纹）作为降档参考计入风险权衡，是否作弊由反作弊模块另行判定。",
        "- 判定结构（BP8 用户裁定；BP13 活跃度门扩双题；BP14 新增筹码门；BP18 新增盘型门；BP30 盘型前置预判断；BP48 两质量题退役=纯门链；BP49 famous 控盘/相对价格两维度题退役；**BP58 改制——盘型题改「异常盘面识别」+新增点位性质题（entry_shape）+统一位置门 27.5；BP60 收口——盘型四桶（只识别不参与交易的盘形）+market_heat 退役；BP59——⑥sustained_climb 退役+⑨one_wave_dump 先买后卖一波流新增（BT-v103 复盘统一裁定①）**）：**①盘型门（预判断，最前）——异常盘面识别**：只把异常盘面找出来（强庄盘/狙击衰竭/融合盘/回落重启/黄金点/持续拉升等处理方式完全一致，归 none 正常盘面不再细分识别）。**异常桶=不参与交易（代码侧硬门硬拒，先于其余门裁）**：散户 PVP（retail_pvp——买点时刻无像样买方/大户向小散出货散户化）/famous 独食（famous_monopoly——famous 钱包拿筹过多「这个盘子就是它的/它们的了」，复数 famous 极早入场合计拿筹过多同落）/先买后卖一波流（one_wave_dump——开盘段一波买入拉起后**再无第二波买入**、后段已转卖：开盘段买入占全窗 ≥80%+开盘段后买入枯竭——买盘一次性用完只剩出货方向，像强开盘实际买完就转卖）；**none 正常盘面统一位置门 ≤+28.5%**：现价较发行价 ≤+28.5%（含破发）=临近发行价的参与区、已拉离（>+28.5%）=不参与（只买性价比高的点位，不追高）。**分类互斥前置检查**：famous 控盘占比已达 heavy 及以上（筹码结构行 famous 控盘 ≥25）的盘子归 famous 独食或按散户化形状归类——famous 的货是要出货的，不是锁仓拉盘的庄（仅再起来域/厚度维度适用，见题面）；**②点位性质门（BP58 新题 entry_shape）**——好点位=活跃交易中对倒中的低价/正常下跌造成的低价：**无回调、无换手对倒砸盘（crash——庄离场：较锚窗高点回撤 ≥25%/30s 跌 ≥25%/临近段 5s 单段跌 ≥15%/现价贴锚窗最低 ≤2pp 任一提示进形态复核，判轴=无回调+无换手对倒、速度不设限急砸缓砸都是；有回调节奏或有买方换手承接的放 normal_dip）**=不参与交易；**尖刺拉盘（spike——30s 涨 ≥20%/临近段 5s 单段涨 ≥15%/现价贴锚窗高点 ≥-5% 任一臂）判型如实落档、不拦买入（BP68 用户裁定：统一位置门已控价，控价域内 spike 判定本身不正常——有真实追高亏损 case 再思考对策）**；正常回调低价（normal_dip——有下跌但有回调节奏/有换手承接，对倒/正常下跌造成的低价=目标买入形状）与横盘缓行（flat）=放行；**③活跃度门**——买点前活跃度（activity_level）low、或 activity_level=ultra（机器盘级极端密集「act 为 ultra 也不玩」）=不参与交易（**无条件拦**——旧豁免臂已随桶改制删除）；**④筹码门**——持仓集中（holder_concentration）strong（**代码侧停用中不激活**——答案照答落档，观察材料保留）；**全部门过=放行（neutral）**——参与与否与可接受价格范围由盘型+位置+点位性质+活跃度的门链确定性决定。（早鸟/回调两道质量题与 tree_position、追高、famous 控盘、相对价格、市场热度维度题均已退役——BP30/BP48/BP49/BP60 用户裁定，不再作答。）",
        "- 薄窗倾向 insufficient：窗内行数很少、锚过早、多数维度缺证据（? 多）时，诚实承认材料不足不硬判。",
        "- token 龄极短（[PRECOMPUTED] 时点位置行）时全程首波形状属常态：近高位置/节奏密集本身不是风险信号，权衡时结合 token 龄。",
    ]
    .join("\n"));

    let mut state = parts.join("\n\n");
    if utf16_len(&state) > MAX_STATE_CHARS {
        hard_cap = true;
        let cut = utf16_slice(&state, 0, MAX_STATE_CHARS as isize);
        state = format!(
            "⚠（材料超 {} 字符预算，尾部被硬截断——[PRECOMPUTED] 事实段完整可信）\n{}",
            MAX_STATE_CHARS, cut
        );
    }
    let prompt_chars = utf16_len(&state);
    JsVal::object_pairs([
        ("state", JsVal::String(state)),
        ("promptChars", JsVal::Number(prompt_chars as f64)),
        (
            "truncated",
            JsVal::object_pairs([
                ("ticks", JsVal::Bool(ticks_truncated)),
                ("wallets", JsVal::Bool(wallets_truncated)),
                ("hardCap", JsVal::Bool(hard_cap)),
            ]),
        ),
    ])
}
