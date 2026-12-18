#!/usr/bin/env node
/**
 * 单测：T390 做市币形态持续监测（mmShapeBrokenSec 因子 + famous 门豁免）——零 DB 零网络。
 *
 *   A 宽松形态判据 isMmShapeAliveLoose 真值表 / 边界 / 缺证据
 *   B 下跌/破位卖腿签名 isMmDownsideExitLeg（主包 v155 真实条件串 + 反例）
 *   C 适用买入类型 isMmShapeExemptBuyType（前期三类型；late_pit 不纳入）
 *   D FA 状态机 _noteMmShapeState / _mmShapeBrokenSecAt：锁存 / 计时 / 恢复清零 / 缺证据清零 / 单调守卫
 *   E FA 因子发射：完整构建尾部发射 mmShapeBrokenSec；getFactorKeys 收录；neededKeys 路径只读
 *   F 案源帧（t384-w0 ZSHEEP 0x7c43…7777）重放：12:32:49 首次破位 → 12:32:54 = 5.0s
 *   G 门层 famous_hold 豁免：只豁前期做市 + 只豁下跌/破位卖腿 + 阈值 3s 边界 + 只动 famous 不动 smart
 *      + 缺因子 fail-closed + 留痕 exempt/value
 *
 * 用法：node test/_test_mm_shape_monitor.cjs
 */
'use strict';

const assert = require('assert');
const MM = require('../src/market-analysis/mm-shape-monitor');
const SGL = require('../src/trading-engine/core/sell-gate-layer');
const Legacy = require('../src/trading-engine/core/factor-sell-filter');
const FA = require('../src/services/FourMemeFactorAggregator');

let pass = 0;
let fail = 0;
function ok(cond, name, extra) {
    if (cond) { pass++; } else { fail++; console.error(`❌ ${name}${extra !== undefined ? ' | ' + JSON.stringify(extra) : ''}`); }
}

const norm = (raw) => {
    const r = Legacy.normalizeFactorSellFilterConfig(raw);
    assert.strictEqual(r.error, undefined, `夹具配置非法: ${r.error}`);
    return r.normalized;
};
const CFG = norm({ enabled: true, machineHold: { enabled: true } });

// ── 主包 v162 真实卖腿条件串（从 strategy_library 抄录；T396 加低位门槛 currentVsLaunchPct < 70） ──
const MM_BREAKDOWN_COND = "(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'market_maker_late_pit' OR boughtByPointType == 'late_pit_shakeout_reclaim') AND currentVsLaunchPct < 70 AND profitPercent <= -10 AND (actTotalBnb < 1.4 OR (tradesPerSecSinceLaunch < 1.5 AND blockGapLe1Pct16 < 80))";
const MM_SHAPEBREAK_COND = "(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'market_maker_late_pit') AND blockGapLe1Pct64 < 75 AND ((marketCap >= 13.4 AND profitPercent <= -20) OR (marketCap >= 8.1 AND marketCap < 13.4 AND drawdownFromHighestSinceLastBuy <= -30) OR ((marketCap < 8.1 OR marketCap IS NULL) AND drawdownFromHighestSinceLastBuy <= -40))";
const DIP_BOUNCE_EXIT_COND = "boughtByPointType == 'market_maker_late_pit' AND (drawdownFromHighestSinceLastBuy <= -10 OR realHoldDuration >= 1800)";
const PROFIT_LOCK_COND = "((mcapPeakBnb >= 40 AND drawdownFromHighestSinceLastBuy <= -20) OR (mcapPeakBnb >= 27 AND mcapPeakBnb < 40 AND drawdownFromHighestSinceLastBuy <= -25) OR (mcapPeakBnb >= 15 AND mcapPeakBnb < 27 AND drawdownFromHighestSinceLastBuy <= -30) OR (mcapPeakBnb >= 10 AND mcapPeakBnb < 15 AND drawdownFromHighestSinceLastBuy <= -40) OR (mcapPeakBnb < 10 AND drawdownFromHighestSinceLastBuy <= -45))";
const HARD_STOP_COND = "profitPercent <= -30 AND ((boughtByPointType != 'market_maker_rhythm_pit' AND boughtByPointType != 'market_maker_regular_pit' AND boughtByPointType != 'mm_early_confirm' AND boughtByPointType != 'market_maker_late_pit') OR boughtByPointType IS NULL)";
const SPIKE_COND = 'chg5Pct >= 30 AND profitPercent >= 20';
const TAKE_PROFIT100_COND = 'profitPercent > 100 AND fallLegDepthPct >= 5';
const MM_BUY_COND = "tokenAgeSec >= 3 AND actTotalBnb >= 2.5 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 8 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 8";
const DOWNTREND_COND = 'marketCap >= 6 AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15';

// ── A. 宽松形态判据 ──────────────────────────────────────────────────────────
console.log('A. 宽松形态判据');
const ALIVE = {
    blockGapLe1Pct16: 80,
    tradesPerSecSinceLaunch: 1.5,
    actTotalBnb: 2.5,
    bundle2WalletBnbSharePct: 60,
    bundle2WalletBnbShareWinPct: 60,
    currentVsLaunchPct: 80,
};
{
    ok(MM.isMmShapeAliveLoose(ALIVE) === true, 'A1 买入档值全过 → alive');
    // 各线恰在线上 = 仍算做市形态（严格小于才算跌破）
    ok(MM.isMmShapeAliveLoose({ ...ALIVE, blockGapLe1Pct16: 60 }) === true, 'A2 blockGapLe1Pct16=60 仍 alive');
    ok(MM.isMmShapeAliveLoose({ ...ALIVE, blockGapLe1Pct16: 59.99 }) === false, 'A3 blockGapLe1Pct16=59.99 破位');
    ok(MM.isMmShapeAliveLoose({ ...ALIVE, tradesPerSecSinceLaunch: 1.0 }) === true, 'A4 tps=1.0 仍 alive');
    ok(MM.isMmShapeAliveLoose({ ...ALIVE, tradesPerSecSinceLaunch: 0.99 }) === false, 'A5 tps=0.99 破位');
    ok(MM.isMmShapeAliveLoose({ ...ALIVE, actTotalBnb: 0.29 }) === true, 'A6 actTotalBnb=0.29 仍 alive');
    ok(MM.isMmShapeAliveLoose({ ...ALIVE, actTotalBnb: 0.28 }) === false, 'A7 actTotalBnb=0.28 破位');
    ok(MM.isMmShapeAliveLoose({ ...ALIVE, bundle2WalletBnbSharePct: 40 }) === true, 'A8 b2 share=40 仍 alive');
    ok(MM.isMmShapeAliveLoose({ ...ALIVE, bundle2WalletBnbSharePct: 39.99 }) === false, 'A9 b2 share=39.99 破位');
    ok(MM.isMmShapeAliveLoose({ ...ALIVE, bundle2WalletBnbShareWinPct: 40 }) === true, 'A10 b2win=40 仍 alive');
    ok(MM.isMmShapeAliveLoose({ ...ALIVE, bundle2WalletBnbShareWinPct: 39.99 }) === false, 'A11 b2win=39.99 破位');
    ok(MM.isMmShapeAliveLoose({ ...ALIVE, currentVsLaunchPct: 70 }) === true, 'A12 curVs=70 仍 alive');
    ok(MM.isMmShapeAliveLoose({ ...ALIVE, currentVsLaunchPct: 69.99 }) === false, 'A13 curVs=69.99 破位（失位线）');
    ok(MM.isMmShapeAliveLoose({ ...ALIVE, currentVsLaunchPct: 100000 }) === true, 'A14 curVs 不设上界（高位不算破位）');
    ok(MM.isMmShapeAliveLoose({ ...ALIVE, currentVsLaunchPct: -50 }) === false, 'A15 破发负值破位');
    // 缺证据（null / undefined / NaN）→ null（不推进计时，fail-closed 于豁免）
    for (const k of MM.MM_SHAPE_LOOSE_KEYS) {
        ok(MM.isMmShapeAliveLoose({ ...ALIVE, [k]: null }) === null, `A16 缺证据 ${k}=null → null`);
        ok(MM.isMmShapeAliveLoose({ ...ALIVE, [k]: undefined }) === null, `A17 缺证据 ${k}=undefined → null`);
        ok(MM.isMmShapeAliveLoose({ ...ALIVE, [k]: NaN }) === null, `A18 缺证据 ${k}=NaN → null`);
    }
    ok(MM.isMmShapeAliveLoose(null) === null, 'A19 factors=null → null');
    // 常量线值锁（改线须同步显式裁定 + 台账）
    ok(MM.MM_SHAPE_BROKEN_MIN_SEC === 3, 'A20 破位够长线 = 3 秒');
    ok(MM.MM_SHAPE_LOOSE_CUR_VS_FLOOR_PCT === 70, 'A21 价位带宽松线 = 70%');
    ok(JSON.stringify(MM.MM_SHAPE_LOOSE_LINES) === JSON.stringify({
        blockGapLe1Pct16: 60, tradesPerSecSinceLaunch: 1.0, actTotalBnb: 0.29,
        bundle2WalletBnbSharePct: 40, bundle2WalletBnbShareWinPct: 40,
    }), 'A22 宽松线常量集锁');
}

// ── B. 下跌/破位卖腿签名 ─────────────────────────────────────────────────────
console.log('B. 下跌/破位卖腿签名');
{
    ok(MM.isMmDownsideExitLeg({ id: 'mmBreakdownExit', condition: MM_BREAKDOWN_COND }) === true, 'B1 mmBreakdownExit 真实条件串命中');
    ok(MM.isMmDownsideExitLeg({ id: 'mmShapeBreak', condition: MM_SHAPEBREAK_COND }) === true, 'B2 mmShapeBreak 真实条件串命中');
    ok(MM.isMmDownsideExitLeg({ id: 'x', conditionText: MM_BREAKDOWN_COND }) === true, 'B3 conditionText 形态（loadStrategies 腿）命中');
    ok(MM.isMmDownsideExitLeg({ id: 'x', condition: { type: 'ast' }, conditionText: MM_SHAPEBREAK_COND }) === true, 'B4 condition=AST + conditionText 命中');
    ok(MM.isMmDownsideExitLeg({ id: 'dipBounceExit', condition: DIP_BOUNCE_EXIT_COND }) === true, 'B5 历史 dipBounceExit 文本形态命中签名（T387 修订三 该腿已撤出主包；仅测签名纯函数）');
    ok(MM.isMmDownsideExitLeg({ id: 'profitLockExit', condition: PROFIT_LOCK_COND }) === false, 'B6 profitLockExit 无正向做市类型子句 → 不命中');
    ok(MM.isMmDownsideExitLeg({ id: 'hardStopLoss', condition: HARD_STOP_COND }) === false, 'B7 hardStopLoss 是 != 排除臂 → 不命中');
    ok(MM.isMmDownsideExitLeg({ id: 'spikeUpTrim', condition: SPIKE_COND }) === false, 'B8 尖刺上涨止盈腿 → 不命中');
    ok(MM.isMmDownsideExitLeg({ id: 'profitTakeProfit100', condition: TAKE_PROFIT100_COND }) === false, 'B9 收益100%止盈腿 → 不命中');
    ok(MM.isMmDownsideExitLeg({ id: 'mmBuy', condition: MM_BUY_COND }) === false, 'B10 做市买入条件（无亏损/回撤子句）→ 不命中');
    ok(MM.isMmDownsideExitLeg({ id: 'downtrend', condition: DOWNTREND_COND }) === false, 'B11 下跌止损腿（无正向做市子句，T257 已豁免 famous）→ 本臂不命中');
    ok(MM.isMmDownsideExitLeg(null) === false && MM.isMmDownsideExitLeg({}) === false, 'B12 null/空腿 → false');
    // 缺空格/换行变体仍识别（正则宽松）
    ok(MM.isMmDownsideExitLeg({ condition: "boughtByPointType=='mm_early_confirm' AND profitPercent<=-5" }) === true, 'B13 紧凑写法仍命中');
    ok(MM.isMmDownsideExitLeg({ condition: "boughtByPointType == 'mm_early_confirm' AND realHoldDuration >= 60" }) === false, 'B14 做市票时间检测腿（无亏损/回撤）不命中');
}

// ── C. 适用买入类型 ──────────────────────────────────────────────────────────
console.log('C. 适用买入类型');
{
    ok(MM.isMmShapeExemptBuyType('market_maker_rhythm_pit') === true, 'C1 rhythm 适用');
    ok(MM.isMmShapeExemptBuyType('market_maker_regular_pit') === true, 'C2 regular 适用');
    ok(MM.isMmShapeExemptBuyType('mm_early_confirm') === true, 'C3 early_confirm 适用');
    ok(MM.isMmShapeExemptBuyType('market_maker_late_pit') === false, 'C4 late_pit 不适用（T363 续五保留 famous 拦截）');
    ok(MM.isMmShapeExemptBuyType(null) === false && MM.isMmShapeExemptBuyType('steady_trend_climb') === false, 'C5 null/非做市不适用');
}

// ── D. FA 状态机 ────────────────────────────────────────────────────────────
console.log('D. FA 状态机');
const fa = new FA({}, { info() {}, warn() {}, error() {}, debug() {} });
{
    const st = { _mmShapeBrokenSinceMs: null, _mmShapeLastEvalMs: null };
    const T = (s) => 1797424369000 + s * 1000; // 基准 12:32:49Z 附近（秒级）
    fa._noteMmShapeState(st, T(0), ALIVE); // alive
    ok(st._mmShapeBrokenSinceMs === null && fa._mmShapeBrokenSecAt(st, T(0)) === 0, 'D1 alive → 无破位起点 / 时长 0');
    fa._noteMmShapeState(st, T(1), { ...ALIVE, currentVsLaunchPct: 69.9 }); // 首次破位
    ok(st._mmShapeBrokenSinceMs === T(1), 'D2 首次破位锁存起点');
    ok(fa._mmShapeBrokenSecAt(st, T(1)) === 0, 'D3 破位首帧时长 0.0');
    ok(fa._mmShapeBrokenSecAt(st, T(4)) === 3, 'D4 同起点持续破位 → 3.0s');
    fa._noteMmShapeState(st, T(4), { ...ALIVE, currentVsLaunchPct: 65 });
    ok(st._mmShapeBrokenSinceMs === T(1) && fa._mmShapeBrokenSecAt(st, T(4)) === 3, 'D5 持续破位不重置起点');
    fa._noteMmShapeState(st, T(5), { ...ALIVE, currentVsLaunchPct: 10 });
    ok(fa._mmShapeBrokenSecAt(st, T(5)) === 4, 'D6 继续累计 4.0s');
    fa._noteMmShapeState(st, T(6), { ...ALIVE });
    ok(st._mmShapeBrokenSinceMs === null && fa._mmShapeBrokenSecAt(st, T(6)) === 0, 'D7 恢复形态 → 清零');
    // 缺证据 → 清零（含正在破位中）
    fa._noteMmShapeState(st, T(10), { ...ALIVE, currentVsLaunchPct: 50 });
    ok(fa._mmShapeBrokenSecAt(st, T(12)) === 2, 'D8 再次破位 2s');
    fa._noteMmShapeState(st, T(13), { ...ALIVE, bundle2WalletBnbShareWinPct: null });
    ok(st._mmShapeBrokenSinceMs === null && fa._mmShapeBrokenSecAt(st, T(13)) === 0, 'D9 缺证据清零（fail-closed）');
    // 单调守卫：now 回退不推进不倒退
    fa._noteMmShapeState(st, T(20), { ...ALIVE, currentVsLaunchPct: 30 });
    const since20 = st._mmShapeBrokenSinceMs;
    fa._noteMmShapeState(st, T(15), ALIVE); // 乱序回推 / 历史 as-of
    ok(st._mmShapeBrokenSinceMs === since20 && st._mmShapeLastEvalMs === T(20), 'D10 now 回退被忽略（状态不倒退）');
    ok(fa._mmShapeBrokenSecAt(st, T(15)) === 0, 'D11 now 早于破位起点 → 读数 0');
    // 同刻重复评估（实时 defer 价格段 + 钱包段 / 同秒多 tick）最后一次生效
    fa._noteMmShapeState(st, T(20), { ...ALIVE, currentVsLaunchPct: 66 });
    ok(st._mmShapeBrokenSinceMs === since20, 'D12 同刻再评破位 → 起点不变');
    fa._noteMmShapeState(st, T(20), ALIVE);
    ok(st._mmShapeBrokenSinceMs === null, 'D13 同刻再评恢复 → 清零');
    // 非法 now 不改变状态
    fa._noteMmShapeState(st, undefined, ALIVE);
    ok(st._mmShapeBrokenSinceMs === null, 'D14 非法 now 忽略');
}

// ── E. FA 因子发射 ───────────────────────────────────────────────────────────
console.log('E. FA 因子发射');
{
    ok(fa.getFactorKeys().has('mmShapeBrokenSec'), 'E1 getFactorKeys 收录 mmShapeBrokenSec');
    const TOKEN = '0xT390monitortoken000000000000000000000001';
    const T0 = 1797424343000; // 12:32:23Z 附近
    fa.registerToken(TOKEN, { createdAtMs: T0, totalSupply: 1e9, symbol: 'T390', creatorAddress: '0xcreator' });
    // 三笔买入（块 100/101/120 → gap16=50<60 破位；第三笔价 2e-8 → curVs=100）：
    // 形成破位形态（非 defer 路径 wallet 段先于价格段 → b2 share / 闭合买入块有值）
    const mk = (bn, ts, addr, price, bnb) => ({
        token_address: TOKEN, trade_type: 'buy', trader_address: addr, sender_address: addr,
        price_bnb: price, price_usd: 3e-6, bnb_amount: bnb, token_amount: 1e8,
        block_number: bn, timestamp: ts, tx_hash: '0x' + bn + addr.slice(-4), log_index: 1,
    });
    fa.processTick(mk(100, T0, '0xaaa1', 1e-8, 0.2), { emitFactors: false });
    fa.processTick(mk(101, T0 + 1000, '0xaaa1', 1e-8, 0.2), { emitFactors: false });
    fa.processTick(mk(120, T0 + 10000, '0xbbb2', 2e-8, 0.2), { emitFactors: false });
    const f1 = fa.buildFactorMap(TOKEN, T0 + 10000); // 完整构建 → 推进状态机（gap16 0 <60 → 破位起点=now）
    ok(f1 && typeof f1.mmShapeBrokenSec === 'number' && f1.mmShapeBrokenSec === 0, 'E2 破位首帧 mmShapeBrokenSec=0（数值型）', f1 && f1.mmShapeBrokenSec);
    const st = fa._states.get(TOKEN);
    ok(st._mmShapeBrokenSinceMs === T0 + 10000, 'E3 完整构建推进状态机锁存破位起点');
    const f2 = fa.buildFactorMap(TOKEN, T0 + 14000);
    ok(f2 && f2.mmShapeBrokenSec === 4, 'E4 4 秒后读数 4.0（无新 tick 也按 now 走）', f2 && f2.mmShapeBrokenSec);
    // neededKeys 路径只读状态不推进
    const before = st._mmShapeBrokenSinceMs;
    const sub = fa.buildTriggerFactorMap(TOKEN, T0 + 15000, new Set(['mmShapeBrokenSec']));
    ok(sub && sub.mmShapeBrokenSec === 5 && st._mmShapeBrokenSinceMs === before && st._mmShapeLastEvalMs === T0 + 14000,
        'E5 neededKeys 子集路径发射读数但不推进状态机', sub && sub.mmShapeBrokenSec);
}

// ── F. 案源帧重放（t384-w0 ZSHEEP 0x7c43…7777） ─────────────────────────────
console.log('F. 案源帧重放');
{
    // 因子值取自 wss_price_ticks + FA 重放（tick 级）；12:32:48 仍 alive，12:32:49 起持续破位
    const st = { _mmShapeBrokenSinceMs: null, _mmShapeLastEvalMs: null };
    const base = 1797424368000; // 12:32:48Z
    fa._noteMmShapeState(st, base + 0, { currentVsLaunchPct: 85.0, blockGapLe1Pct16: 81.25, tradesPerSecSinceLaunch: 2.32, actTotalBnb: 3.47, bundle2WalletBnbSharePct: 81.05, bundle2WalletBnbShareWinPct: 81.05 });
    ok(st._mmShapeBrokenSinceMs === null, 'F1 12:32:48 形态仍在（curVs=85 / gap16=81.25）');
    fa._noteMmShapeState(st, base + 1000, { currentVsLaunchPct: 68.11, blockGapLe1Pct16: 75, tradesPerSecSinceLaunch: 2.27, actTotalBnb: 3.17, bundle2WalletBnbSharePct: 81.05, bundle2WalletBnbShareWinPct: 81.05 });
    ok(st._mmShapeBrokenSinceMs === base + 1000, 'F2 12:32:49 curVs=68.11 首次跌破 70 → 锁存破位起点');
    fa._noteMmShapeState(st, base + 5000, { currentVsLaunchPct: 65.11, blockGapLe1Pct16: 68.75, tradesPerSecSinceLaunch: 2.0, actTotalBnb: 1.25, bundle2WalletBnbSharePct: 81.05, bundle2WalletBnbShareWinPct: 81.05 });
    ok(fa._mmShapeBrokenSecAt(st, base + 5000) === 4, 'F3 12:32:53 时破位 4.0s');
    const f54 = { currentVsLaunchPct: 66.9, blockGapLe1Pct16: 68.75, tradesPerSecSinceLaunch: 1.97, actTotalBnb: 0.95, bundle2WalletBnbSharePct: 80.37, bundle2WalletBnbShareWinPct: 80.37 };
    fa._noteMmShapeState(st, base + 6000, f54);
    ok(fa._mmShapeBrokenSecAt(st, base + 6000) === 5, 'F4 12:32:54 时破位 5.0s（≥3s 线）');
    const f62 = { currentVsLaunchPct: 51.51, blockGapLe1Pct16: 43.75, tradesPerSecSinceLaunch: 1.82, actTotalBnb: 0.76, bundle2WalletBnbSharePct: 79.69, bundle2WalletBnbShareWinPct: 77.2 };
    fa._noteMmShapeState(st, base + 14000, f62);
    ok(fa._mmShapeBrokenSecAt(st, base + 14000) === 13, 'F5 12:33:02（实际卖出时刻）已连续破位 13.0s');
}

// ── G. 门层 famous_hold 豁免 ────────────────────────────────────────────────
console.log('G. 门层 famous_hold 豁免');
{
    const rowOf = (res, id) => res.gateLayer.rows.find((r) => r.id === id);
    // 案源 12:32:54 因子表（mid_cap：famous 激活 / smart·machine skip / recovery 激活）
    const FRAME = {
        marketCap: 10.36,
        boughtByPointType: 'mm_early_confirm',
        profitPercent: -12.83,
        currentVsLaunchPct: 66.9,
        peakProfitPct: 21.93,
        chg5Pct: -0.72,
        chg30Pct: 17.65,
        sinceLastFamousBigBuySec: 13,
        recentFamousSellBnb: 0,
        famousCopyWalletCircPct: 12.65,
        sinceLastFamousAnyBuySec: 13,
        sinceEntryFamousNearLaunchBuyBnb: 0,
        blockGapLe1Pct16: 68.75,
        blockGapLe1Pct64: 80.33,
        tradesPerSecSinceLaunch: 1.97,
        actTotalBnb: 0.95,
        bundle2WalletBnbSharePct: 80.37,
        bundle2WalletBnbShareWinPct: 80.37,
        mmShapeBrokenSec: 5.0,
        idleSecSinceLastSubstantialTick: 0,
        fallLegSecAfterEntry: 12,
        fallLegDepthPctAfterEntry: 22.28,
        drawdownFromHighestSinceLastBuy: -35.1,
        entryActTotalBnb30s: 2.68,
        actBuyBnb: 0.16,
        actSellBnb: 0.6,
    };
    const legBreakdown = { id: 'sell', condition: MM_BREAKDOWN_COND };
    const at = (extra, leg = legBreakdown) => SGL.judgeSellGateLayer(CFG, { ...FRAME, ...extra }, leg);

    const r = at({});
    ok(!r.blocked && rowOf(r, 'famous_hold').hit === false && rowOf(r, 'famous_hold').blocked === false
        && rowOf(r, 'famous_hold').exempt === 'mm_shape_broken',
        'G1 ★ 案源帧（mm_early_confirm + 破位 5.0s + mmBreakdownExit + famous 在场）→ famous 豁免留痕 mm_shape_broken');
    ok(rowOf(r, 'famous_hold').value.includes('破位时长=5s'), 'G2 门行值带 破位时长=5s', rowOf(r, 'famous_hold').value);
    ok(SGL.SELL_GATE_EXEMPT_LABELS.mm_shape_broken === '做市币形态连续破位（T390）', 'G3 豁免标签登记');

    // 阈值边界 3s
    const rLow = at({ mmShapeBrokenSec: 2.9 });
    ok(rLow.blocked && rLow.rule === 'famous_hold' && rowOf(rLow, 'famous_hold').exempt === null,
        'G4 破位 2.9s（<3s）→ 仍被 famous_hold 拦');
    const rEdge = at({ mmShapeBrokenSec: 3.0 });
    ok(!rEdge.blocked && rowOf(rEdge, 'famous_hold').exempt === 'mm_shape_broken', 'G5 破位恰 3.0s → 豁免（≥线）');
    // 缺因子 / null → fail-closed 照拦
    const rNo = at({ mmShapeBrokenSec: undefined });
    ok(rNo.blocked && rNo.rule === 'famous_hold' && rowOf(rNo, 'famous_hold').exempt === null, 'G6 缺 mmShapeBrokenSec → 照拦');
    const rNull = at({ mmShapeBrokenSec: null });
    ok(rNull.blocked && rNull.rule === 'famous_hold', 'G7 mmShapeBrokenSec=null → 照拦');
    // mmShapeBreak 腿同样豁免（用 FRAME 默认 gap64=80.33 避免 T246 mm_loss_broken 先命中，单测本臂）
    const rsb = at({ mmShapeBrokenSec: 13 }, { id: 'sell', condition: MM_SHAPEBREAK_COND });
    ok(!rsb.blocked && rowOf(rsb, 'famous_hold').exempt === 'mm_shape_broken', 'G8 mmShapeBreak 腿同帧破位 13s → famous 豁免');

    // 非下跌/破位腿不豁：止盈腿 / 尖刺腿即使破位很久也不豁
    const rTp = at({ profitPercent: 120, fallLegDepthPct: 6, mmShapeBrokenSec: 30 }, { id: 'sell', condition: TAKE_PROFIT100_COND });
    ok(rTp.blocked && rTp.rule === 'famous_hold' && rowOf(rTp, 'famous_hold').exempt === null,
        'G9 收益100%止盈腿 + 破位 30s → 不豁免（非下跌/破位卖腿）', { rule: rTp.rule });
    const rSpike = at({ profitPercent: 30, chg5Pct: 35, mmShapeBrokenSec: 30 }, { id: 'sell', condition: SPIKE_COND });
    ok(rSpike.blocked && rSpike.rule === 'famous_hold' && rowOf(rSpike, 'famous_hold').exempt === null,
        'G10 尖刺上涨止盈腿 + 破位 30s → 不豁免');
    const rDown = at({ mmShapeBrokenSec: 30 }, { id: 'sell', condition: DOWNTREND_COND });
    ok(rowOf(rDown, 'famous_hold').hit === false && /T257/.test(rowOf(rDown, 'famous_hold').triggerRule || ''),
        'G11 下跌止损腿：仍由 T257 触发腿签名豁免（与本臂无关）');

    // late_pit 不纳入：即使破位很久 + mmBreakdownExit 腿，famous 照拦
    const rLate = at({ boughtByPointType: 'market_maker_late_pit', mmShapeBrokenSec: 30 });
    ok(rLate.blocked && rLate.rule === 'famous_hold' && rowOf(rLate, 'famous_hold').exempt === null,
        'G12 late_pit 仓位破位 30s → famous 照拦（不适用本臂）');
    const rOther = at({ boughtByPointType: 'steady_trend_climb', mmShapeBrokenSec: 30 });
    ok(rOther.blocked && rOther.rule === 'famous_hold', 'G13 非做市买入类型 → famous 照拦');
    // T387 修订三：卖出侧不动，dip_bounce_exit 豁免已撤销；late_pit 也不适用 T390 豁免 → famous 照拦
    const rDip = SGL.judgeSellGateLayer(CFG, { ...FRAME, boughtByPointType: 'market_maker_late_pit', mmShapeBrokenSec: 30 }, { id: 'x', condition: DIP_BOUNCE_EXIT_COND });
    ok(rDip.blocked && rDip.rule === 'famous_hold' && rowOf(rDip, 'famous_hold').exempt === null, 'G14 late_pit + dip 条件文本：无 dip_bounce_exit 豁免、T390 不适用 → famous 照拦');

    // 只动 famous 不动 smart：高市值档 smart 激活，破位豁免后 famous 放行、smart 仍拦
    const HIGH = {
        ...FRAME, marketCap: 20, profitPercent: -12, fallLegDepthPct: 0, drawdownFromHighestSinceLastBuy: -13,
        blockGapLe1Pct64: 80.33, mmShapeBrokenSec: 10,
        sinceLastSmartBigBuySec: 6, recentSmartSellBnb: 0, smartCopyWalletCircPct: 5.3,
        sinceLastSmartAnyBuySec: 6, smartBigPosRemainPct: 100,
    };
    const rHigh = SGL.judgeSellGateLayer(CFG, HIGH, legBreakdown);
    ok(rHigh.pointType.type === 'high_cap'
        && rowOf(rHigh, 'famous_hold').exempt === 'mm_shape_broken' && rowOf(rHigh, 'famous_hold').blocked === false
        && rowOf(rHigh, 'smart_hold').exempt === null && rowOf(rHigh, 'smart_hold').blocked === true
        && rHigh.rule === 'smart_hold',
        'G15 只豁 famous：高市值档 smart 在场仍被 smart_hold 拦', { pt: rHigh.pointType.type, rule: rHigh.rule, s: rowOf(rHigh, 'smart_hold') });
    // 对照：同帧无破位因子 → famous 拦
    const rHigh0 = SGL.judgeSellGateLayer(CFG, { ...HIGH, mmShapeBrokenSec: 0 }, legBreakdown);
    ok(rHigh0.blocked && rHigh0.rule === 'famous_hold' && rowOf(rHigh0, 'famous_hold').exempt === null,
        'G16 同帧破位 0s → famous 照拦（基线不变）');
    // 留痕：免豁时门行 triggerRule 不带 T257 / 值列带破位时长
    const rHighRow = rowOf(rHigh, 'famous_hold');
    ok(rHighRow.value.includes('破位时长=10s'), 'G17 值列破位时长=10s');
}

console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
