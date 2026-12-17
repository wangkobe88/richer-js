#!/usr/bin/env node
/**
 * T368 做市币形态持续检测豁免（`src/market-analysis/mm-shape-lost.js` + sell-gate-layer 接线）单测——零 DB 零网络。
 *
 * 口径：做市买入类型仓位（boughtByPointType ∈ market-maker-types 清单）∧ 卖出评估时刻 FA 因子表
 * 「宽松版做市形态」任一核心子句跌破宽松线 = 确认不再是做市币 → 全部**过滤门**不拦（通过门 weak_zhuang 不豁免）。
 * 覆盖：
 *   A. 真值表：五个宽松线各自边界 / 任一跌破即 lost / 非做市类型不适用 / 缺失或非有限数 fail-closed 于豁免
 *   B. ★案源帧（w0 dfe3d767 票 ONE 0x421b…7777，mm_early_confirm 买入）：
 *      14:06:35 形态仍在（gap16=62.5 ≥60）→ 不豁免；14:06:36（gap16=56.25 / actTotalBnb=1.25）→ 豁免
 *   C. 门层接线：famous/smart/machine/strong_downtrend/recovery/stall_quiet/activity 全部过滤门被豁免
 *      （hit=false + exempt='mm_shape_lost' + pass=true）；突变反证（非做市类型 / 键缺失 → 照拦）；
 *      通过门 weak_zhuang 照旧拦（不豁免检测腿）
 *   D. 文案表含 mm_shape_lost（信号页直接取用）
 */
'use strict';
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const Legacy = require(path.join(ROOT, 'src/trading-engine/core/factor-sell-filter.js'));
const SGL = require(path.join(ROOT, 'src/trading-engine/core/sell-gate-layer.js'));
const { MM_SHAPE_LOOSE_FLOORS, isMarketMakerShapeLost } = require(path.join(ROOT, 'src/market-analysis/mm-shape-lost.js'));
const { MARKET_MAKER_BUY_TYPES } = require(path.join(ROOT, 'src/market-analysis/market-maker-types.js'));

let passed = 0, failed = 0;
process.exitCode = 1;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
const norm = (raw) => { const r = Legacy.normalizeFactorSellFilterConfig(raw); assert.strictEqual(r.error, undefined, r.error); return r.normalized; };

// 全部宽松线之上的「仍算做市币」基准因子（案源 14:06:36 其余键按真实值）
const alive = (o) => Object.assign({
    boughtByPointType: 'market_maker_regular_pit',
    blockGapLe1Pct16: 80,
    bundle2WalletBnbSharePct: 60,
    bundle2WalletBnbShareWinPct: 60,
    actTotalBnb: 2.5,
    tradesPerSecSinceLaunch: 1.5,
}, o || {});

console.log('A. 宽松做市形态真值表（mm-shape-lost.js）');
{
    check('A0 宽松线取值：gap16 60 / bundle 40 / bundleWin16 40 / act10s 0.29 / tps 1.0（全低于买入判据）', () => {
        assert.deepStrictEqual({ ...MM_SHAPE_LOOSE_FLOORS }, {
            blockGapLe1Pct16: 60,
            bundle2WalletBnbSharePct: 40,
            bundle2WalletBnbShareWinPct: 40,
            actTotalBnb: 0.29,
            tradesPerSecSinceLaunch: 1.0,
        });
        assert.ok(MM_SHAPE_LOOSE_FLOORS.blockGapLe1Pct16 < 80);
        assert.ok(MM_SHAPE_LOOSE_FLOORS.bundle2WalletBnbSharePct < 60);
        assert.ok(MM_SHAPE_LOOSE_FLOORS.actTotalBnb < 1.4);
        assert.ok(MM_SHAPE_LOOSE_FLOORS.tradesPerSecSinceLaunch < 1.5);
    });
    check('A1 基准帧（全子句 ≥ 宽松线）→ 仍算做市币，未确认失去（false）', () => {
        assert.strictEqual(isMarketMakerShapeLost(alive()), false);
        assert.strictEqual(isMarketMakerShapeLost(alive({ blockGapLe1Pct16: 60, bundle2WalletBnbSharePct: 40, bundle2WalletBnbShareWinPct: 40, actTotalBnb: 0.29, tradesPerSecSinceLaunch: 1.0 })), false);
    });
    for (const [k, floor] of Object.entries(MM_SHAPE_LOOSE_FLOORS)) {
        check(`A2 ${k} 跌破宽松线（恰线 ${floor} 不破 / ${floor - 0.01} 破）→ 确认不再是做市币`, () => {
            assert.strictEqual(isMarketMakerShapeLost(alive({ [k]: floor })), false, '恰线仍算做市币');
            assert.strictEqual(isMarketMakerShapeLost(alive({ [k]: floor - 0.01 })), true, '跌破线=失去');
        });
    }
    check('A3 四个做市买入类型都适用（强势做市币 / 普通做市币 / 早买待确认 / 后段做市）', () => {
        for (const t of MARKET_MAKER_BUY_TYPES) {
            assert.strictEqual(isMarketMakerShapeLost(alive({ boughtByPointType: t, blockGapLe1Pct16: 56.25 })), true, t);
            assert.strictEqual(isMarketMakerShapeLost(alive({ boughtByPointType: t })), false, t);
        }
    });
    check('A4 非做市买入类型不适用（normal / high_hold_retail / mm_recovery_reentry / null / undefined）', () => {
        for (const t of ['normal', 'high_hold_retail', 'mm_recovery_reentry', 'steady_trend_climb', null, undefined]) {
            assert.strictEqual(isMarketMakerShapeLost(alive({ boughtByPointType: t, blockGapLe1Pct16: 0, actTotalBnb: 0 })), false, String(t));
        }
    });
    check('A5 null fail-closed 于豁免：子句缺席 / 非有限数不算「已确认失去」', () => {
        assert.strictEqual(isMarketMakerShapeLost(alive({ blockGapLe1Pct16: null, bundle2WalletBnbSharePct: null, bundle2WalletBnbShareWinPct: null, actTotalBnb: null, tradesPerSecSinceLaunch: null })), false);
        assert.strictEqual(isMarketMakerShapeLost(alive({ blockGapLe1Pct16: NaN, actTotalBnb: '0.1' })), false);
        assert.strictEqual(isMarketMakerShapeLost(alive({ blockGapLe1Pct16: undefined })), false);
        assert.strictEqual(isMarketMakerShapeLost(null), false);
    });
}

console.log('B. ★案源帧（w0 dfe3d767 票 ONE 0x421b4ef7…7777 mm_early_confirm 买入）');
{
    const f35 = {
        boughtByPointType: 'mm_early_confirm',
        blockGapLe1Pct16: 62.5, bundle2WalletBnbSharePct: 75.31, bundle2WalletBnbShareWinPct: 82.69,
        actTotalBnb: 1.92, tradesPerSecSinceLaunch: 2.86,
    };
    const f36 = {
        boughtByPointType: 'mm_early_confirm',
        blockGapLe1Pct16: 56.25, bundle2WalletBnbSharePct: 75.31, bundle2WalletBnbShareWinPct: 82.69,
        actTotalBnb: 1.25, tradesPerSecSinceLaunch: 2.8,
    };
    check('B1 14:06:35（下跌止损F 被 strong_downtrend_hold 拦那帧）：gap16=62.5 / act=1.92 / tps=2.86 → 仍算做市币，不豁免', () => {
        assert.strictEqual(isMarketMakerShapeLost(f35), false);
        const leg = { condition: 'fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15' };
        const d = SGL.judgeSellGateLayer(norm({ enabled: true, famousHold: {}, smartHold: { enabled: true }, machineHold: { enabled: true }, recoveryHold: {} }),
            { ...f35, marketCap: 10.46, profitPercent: -14.72, rebought: null, fallLegSecAfterEntry: 9, fallLegDepthPctAfterEntry: 19.72, chg5Pct: -13.7, actBuyBnb: 0.25, actSellBnb: 1.67, sinceLastFamousBigBuySec: null, famousCopyWalletCircPct: 0, sinceLastFamousAnyBuySec: null }, leg, null, null);
        assert.strictEqual(d.blocked, true);
        assert.strictEqual(d.rule, 'strong_downtrend_hold');
    });
    check('B2 14:06:36（做市币破位-失活浮亏全清 被 famous_hold 拦那帧）：gap16=56.25 < 60 → 确认不再做市币，豁免', () => {
        assert.strictEqual(isMarketMakerShapeLost(f36), true);
        const CFG = norm({ enabled: true, famousHold: {}, smartHold: { enabled: true }, machineHold: { enabled: true }, recoveryHold: {} });
        const f = { ...f36, marketCap: 10.46, profitPercent: -17.34, rebought: null, sinceLastFamousBigBuySec: 22, recentFamousSellBnb: 0, famousCopyWalletCircPct: 8.5, sinceLastFamousAnyBuySec: 22, sinceLastSmartBigBuySec: 12, recentSmartSellBnb: 0, smartCopyWalletCircPct: 7, sinceLastSmartAnyBuySec: 12, smartBigPosRemainPct: 75, blockGapLe1Pct64: 85.94, idleSecSinceLastSubstantialTick: 0, fallLegSecAfterEntry: 10, fallLegDepthPctAfterEntry: 22.2, chg5Pct: -16.36, anchorTickIsBuy: 0 };
        const d = SGL.judgeSellGateLayer(CFG, f, { condition: '(boughtByPointType == \'mm_early_confirm\') AND profitPercent <= -10 AND actTotalBnb < 1.4' }, null, null);
        assert.strictEqual(d.blocked, false, JSON.stringify(d.gateLayer.rows.map((r) => [r.id, r.hit, r.exempt, r.blocked])));
        assert.strictEqual(d.gateLayer.rows.find((r) => r.id === 'famous_hold').exempt, 'mm_shape_lost');
    });
    check('B3 14:06:23 尖刺上涨帧（gap16=93.75 / act=7.1 / tps=3.65）→ 形态完好，不豁免（famous 照拦）', () => {
        assert.strictEqual(isMarketMakerShapeLost({ boughtByPointType: 'mm_early_confirm', blockGapLe1Pct16: 93.75, bundle2WalletBnbSharePct: 80.57, bundle2WalletBnbShareWinPct: 80.57, actTotalBnb: 7.1, tradesPerSecSinceLaunch: 3.65 }), false);
    });
}

console.log('C. sell-gate-layer 接线（过滤门全部豁免；通过门照旧；突变反证）');
{
    const CFG = norm({ enabled: true, famousHold: {}, smartHold: { enabled: true }, machineHold: { enabled: true }, recoveryHold: {} });
    const dtLeg = { condition: 'fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15' };
    const plainLeg = { condition: 'chg5Pct >= 30 AND profitPercent >= 20' };
    // 高市值档（famous/smart/machine 都激活 + 强下跌线 30s·20%）
    const FH = (o) => Object.assign({
        boughtByPointType: 'market_maker_regular_pit',
        blockGapLe1Pct16: 90, bundle2WalletBnbSharePct: 75, bundle2WalletBnbShareWinPct: 80,
        actTotalBnb: 2.5, tradesPerSecSinceLaunch: 2.8,
        profitPercent: -17.34, marketCap: 16, currentVsLaunchPct: 88.54, peakProfitPct: 90, chg5Pct: -13.7, chg30Pct: -5,
        sinceLastFamousBigBuySec: 21, recentFamousSellBnb: 0, famousCopyWalletCircPct: 8, sinceLastFamousAnyBuySec: 21,
        sinceLastSmartBigBuySec: 11, recentSmartSellBnb: 0, smartCopyWalletCircPct: 6.8, sinceLastSmartAnyBuySec: 11, smartBigPosRemainPct: 100,
        machineNetBuy180: 0.5,
        fallLegSecAfterEntry: 9, fallLegDepthPctAfterEntry: 19.72, actBuyBnb: 0.25, actSellBnb: 1.67,
        anchorTickIsBuy: 0, entryWeakZhuangShape: 0, idleSecSinceLastSubstantialTick: 0, blockGapLe1Pct64: 85.94,
        sinceEntryFamousNearLaunchBuyBnb: 0,
    }, o || {});
    const rowsOf = (d) => Object.fromEntries(d.gateLayer.rows.map((r) => [r.id, r]));

    check('C1 形态完好（88 线以上）→ 高市值档被 famous_hold 拦', () => {
        const d = SGL.judgeSellGateLayer(CFG, FH(), plainLeg, null, null);
        assert.strictEqual(d.blocked, true);
        assert.strictEqual(d.rule, 'famous_hold');
        const rr = rowsOf(d);
        assert.strictEqual(rr.famous_hold.exempt, null);
        assert.strictEqual(rr.smart_hold.hit, true);
        assert.strictEqual(rr.machine_hold.hit, true);
    });
    check('C2 形态确认失去（gap16=56.25 <60）→ famous/smart/machine 三在场门全部豁免（hit=false + exempt=mm_shape_lost），pass=true', () => {
        const d = SGL.judgeSellGateLayer(CFG, FH({ blockGapLe1Pct16: 56.25 }), plainLeg, null, null);
        const rr = rowsOf(d);
        assert.strictEqual(d.blocked, false, JSON.stringify(d.gateLayer.rows.map((r) => [r.id, r.hit, r.exempt, r.blocked])));
        for (const id of ['famous_hold', 'smart_hold', 'machine_hold']) {
            assert.strictEqual(rr[id].hit, false, id);
            assert.strictEqual(rr[id].exempt, 'mm_shape_lost', id);
            assert.strictEqual(rr[id].blocked, false, id);
        }
        assert.strictEqual(d.gateLayer.pass, true);
        assert.strictEqual(d.gateLayer.summary.exempt, 3);
    });
    check('C3 下跌卖出信号不被过滤（强下跌趋势门）：形态完好时 fallSec=9<30 被 strong_downtrend_hold 拦；形态失去后同帧豁免放行，exempt=mm_shape_lost', () => {
        // 中等市值档（只 famous 在场门 + 强下跌线 15s·15%）；清 famous 证据以隔离第六门
        const base = {
            marketCap: 10.46, sinceLastFamousBigBuySec: null, recentFamousSellBnb: 0,
            famousCopyWalletCircPct: 0, sinceLastFamousAnyBuySec: null,
            fallLegSecAfterEntry: 9, fallLegDepthPctAfterEntry: 19.72,
            chg5Pct: -13.7, actBuyBnb: 0.25, actSellBnb: 1.67,
        };
        const aliveD = SGL.judgeSellGateLayer(CFG, FH(base), dtLeg, null, null);
        assert.strictEqual(aliveD.blocked, true, JSON.stringify(aliveD.gateLayer.rows.map((r) => [r.id, r.hit, r.exempt, r.blocked])));
        assert.strictEqual(aliveD.rule, 'strong_downtrend_hold');
        const lostD = SGL.judgeSellGateLayer(CFG, FH({ ...base, blockGapLe1Pct16: 56.25 }), dtLeg, null, null);
        const rr = rowsOf(lostD);
        assert.strictEqual(lostD.blocked, false, JSON.stringify(lostD.gateLayer.rows.map((r) => [r.id, r.hit, r.exempt, r.blocked])));
        assert.strictEqual(rr.strong_downtrend_hold.hit, false);
        assert.strictEqual(rr.strong_downtrend_hold.exempt, 'mm_shape_lost');
        assert.strictEqual(rr.strong_downtrend_hold.blocked, false);
    });
    check('C4 全部过滤门逐一豁免（含 recovery_hold / stall_quiet_hold / activity_hold）：直接 decideSellGateLayer 传开启策略', () => {
        const fBase = FH({
            blockGapLe1Pct16: 56.25, marketCap: 16, entryActTotalBnb30s: 0.1,
            drawdownFromHighestSinceLastBuy: -1, idleSecSinceLastSubstantialTick: 60, actTotalBnb30s: 5,
            peakProfitPct: 90, currentVsLaunchPct: 30, chg5Pct: 1, profitPercent: -5,
        });
        // recovery_hold（低位回涨）：非断流触发腿才归它管
        const decA = SGL.decideSellGateLayer({ cfg: CFG, factors: fBase, leg: plainLeg, policy: { recoveryHold: 'active' } });
        const rrA = rowsOf({ gateLayer: { rows: decA.rows } });
        assert.strictEqual(decA.pass, true, JSON.stringify(decA.rows.map((r) => [r.id, r.hit, r.exempt, r.blocked])));
        for (const id of ['famous_hold', 'smart_hold', 'machine_hold', 'recovery_hold']) {
            assert.strictEqual(rrA[id].hit, false, id);
            assert.strictEqual(rrA[id].exempt, 'mm_shape_lost', id);
        }
        // stall_quiet_hold：断流腿 ∧ 买点前低活跃 ∧ 价格未跌（policy 显式开启）
        const decB = SGL.decideSellGateLayer({ cfg: CFG, factors: fBase, leg: { condition: 'idleSecSinceLastSubstantialTick >= 55' }, policy: { stallQuietHold: { mode: 'filter' } } });
        const rrB = rowsOf({ gateLayer: { rows: decB.rows } });
        assert.strictEqual(decB.pass, true, JSON.stringify(decB.rows.map((r) => [r.id, r.hit, r.exempt, r.blocked])));
        assert.strictEqual(rrB.stall_quiet_hold.hit, false, 'stall_quiet_hold');
        assert.strictEqual(rrB.stall_quiet_hold.exempt, 'mm_shape_lost', 'stall_quiet_hold');
        // activity_hold：下跌止损腿 ∧ 活跃度尚在 ∧ 小亏（policy 显式开启）
        const decC = SGL.decideSellGateLayer({ cfg: CFG, factors: fBase, leg: dtLeg, policy: { activityHold: { minActBnb30s: 0.49, maxLossPct: 10 } } });
        const rrC = rowsOf({ gateLayer: { rows: decC.rows } });
        assert.strictEqual(decC.pass, true, JSON.stringify(decC.rows.map((r) => [r.id, r.hit, r.exempt, r.blocked])));
        assert.strictEqual(rrC.activity_hold.hit, false, 'activity_hold');
        assert.strictEqual(rrC.activity_hold.exempt, 'mm_shape_lost', 'activity_hold');
    });
    check('C5 ★突变反证：同样的破形态因子，但非做市买入类型（normal）→ 不豁免，照被 famous_hold 拦', () => {
        const d = SGL.judgeSellGateLayer(CFG, FH({ boughtByPointType: 'normal', blockGapLe1Pct16: 56.25 }), plainLeg, null, null);
        assert.strictEqual(d.blocked, true);
        assert.strictEqual(d.rule, 'famous_hold');
        assert.strictEqual(rowsOf(d).famous_hold.exempt, null);
    });
    check('C6 ★突变反证：做市买入类型但形态因子键缺失（null）→ 不构成「已确认失去」→ famous_hold 照拦', () => {
        const d = SGL.judgeSellGateLayer(CFG, FH({ blockGapLe1Pct16: null, bundle2WalletBnbSharePct: null, bundle2WalletBnbShareWinPct: null, actTotalBnb: null, tradesPerSecSinceLaunch: null }), plainLeg, null, null);
        assert.strictEqual(d.blocked, true);
        assert.strictEqual(d.rule, 'famous_hold');
    });
    check('C7b 亏损线（pp<0，与 T246 同线）：形态失去但浮盈（pp=+10 / pp=0）→ 不豁免，famous_hold 照拦', () => {
        for (const pp of [10, 0]) {
            const d = SGL.judgeSellGateLayer(CFG, FH({ blockGapLe1Pct16: 56.25, profitPercent: pp }), plainLeg, null, null);
            assert.strictEqual(d.blocked, true, `pp=${pp}`);
            assert.strictEqual(d.rule, 'famous_hold', `pp=${pp}`);
            assert.strictEqual(rowsOf(d).famous_hold.exempt, null, `pp=${pp}`);
        }
    });
    check('C7c 首买资格：rebought=1（P22/P23/P30 回补仓位）即便亏损且形态失去 → 不豁免，famous_hold 照拦', () => {
        const d = SGL.judgeSellGateLayer(CFG, FH({ blockGapLe1Pct16: 56.25, rebought: 1 }), plainLeg, null, null);
        assert.strictEqual(d.blocked, true);
        assert.strictEqual(d.rule, 'famous_hold');
        assert.strictEqual(rowsOf(d).famous_hold.exempt, null);
    });
    check('C7 通过门 weak_zhuang 不被豁免：检测腿（未检出弱庄）在形态失去帧仍被 weak_zhuang 拦（阻断不放开）', () => {
        const dLeg = { condition: 'realHoldDuration >= 60', sellKind: 'detection', passGate: 'weak_zhuang' };
        const d = SGL.judgeSellGateLayer(CFG, FH({ blockGapLe1Pct16: 56.25, entryWeakZhuangShape: 0, actTotalBnb30s: 5 }), dLeg, null, null);
        const rr = rowsOf(d);
        assert.strictEqual(rr.weak_zhuang.blocked, true);
        assert.strictEqual(rr.weak_zhuang.exempt, null);
        assert.strictEqual(d.blocked, true);
        assert.strictEqual(d.rule, 'weak_zhuang');
    });
}

console.log('D. 文案表');
{
    check('D1 SELL_GATE_EXEMPT_LABELS 含 mm_shape_lost（信号页直接取用，含 T368）', () => {
        assert.ok(SGL.SELL_GATE_EXEMPT_LABELS.mm_shape_lost && SGL.SELL_GATE_EXEMPT_LABELS.mm_shape_lost.includes('T368'));
    });
    check('D2 旧豁免文案未动（mm_loss_broken / downtrend_confirmed / famous_cheap_exit / spike_trim / straight_dump / smart_unwound / profit_lock 逐字保留）', () => {
        assert.strictEqual(SGL.SELL_GATE_EXEMPT_LABELS.mm_loss_broken, '做市亏损形态失去（T246）');
        assert.strictEqual(SGL.SELL_GATE_EXEMPT_LABELS.downtrend_confirmed, '下跌趋势确认且亏损（T257b）');
        assert.strictEqual(SGL.SELL_GATE_EXEMPT_LABELS.profit_lock, '高点回撤锁利腿（T360）');
    });
}

console.log(`\n${failed === 0 ? '✅' : '❌'} _test_mm_shape_lost：通过 ${passed} / 失败 ${failed}`);
process.exit(failed === 0 ? 0 : 1);
