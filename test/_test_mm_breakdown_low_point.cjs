'use strict';
/**
 * T396 做市币破位-失活浮亏全清 mmBreakdownExit 加低位门槛 currentVsLaunchPct < 70（零 DB 零网络）。
 *
 * 案源（t384-w0 e10cc5f9 票 NPC 0x83c4686c98ca07a0b1f7d6b31ae436488185ffff）：
 *   07:04:26 P31 后段做市买入 0.2 BNB @9.7397e-6；07:05:09 mmBreakdownExit 在 −12.41% 全清
 *   （currentVsLaunchPct=337.9、profitPercent=-12.4149、actTotalBnb=0.1285 仅因前 7 秒无 tick、
 *   30s 仍 2.92 B、chg5Pct=+0.85%、最新 tick 为买单、smart_hold 被 T246 mm_loss_broken 豁免）；
 *   卖后 2.5 分钟最高较买价 +93.6%。用户裁定「做市失位浮亏全清，应该在低点位进行」→ 选口径
 *   「相对发行价低位 cvs<70」（与 T390 宽松做市形态失位价位带下沿 70 同线）。
 *
 * 本测试锁：包内条件串字面量（含五做市类型 + currentVsLaunchPct < 70）、NPC 帧不再触发、
 * 边界恰线 70 / null 不可得 fail-closed、五做市类型 / 盈亏与失活分支仍正常、T390 案源（cvs 66.9）仍触发、
 * 腿签名 isMmDownsideExitLeg 仍命中（T390 豁免链不受影响）。
 */
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
const MM = require(path.join(ROOT, 'src/market-analysis/market-maker-types.js'));
const SMM = require(path.join(ROOT, 'src/market-analysis/mm-shape-monitor.js'));

let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; } catch (e) { fail++; console.error(`✗ ${name}: ${e.message}`); }
}

const leg = PACK_DEFINITION.sellLegs.find((l) => l.id === 'mmBreakdownExit');
const cond = leg && leg.condition;
const ev = new ConditionEvaluator();
const MM_TYPE_PREFIX = `(${MM.marketMakerBuyTypeCondition()})`;

// 案源帧（t384-w0 NPC 07:05:09 执行卖信号 factor 快照子集）
const NPC_FRAME = {
    boughtByPointType: 'market_maker_late_pit',
    currentVsLaunchPct: 337.9,
    profitPercent: -12.414889766525928,
    actTotalBnb: 0.12849957851462923,
    tradesPerSecSinceLaunch: 0.8788,
    blockGapLe1Pct16: 50,
    anchorTickIsBuy: 0,
};

check('A1 主包 mmBreakdownExit 存在且条件串 = 做市类型前缀 + currentVsLaunchPct < 70 + 其余原文', () => {
    assert.ok(leg && cond, '缺 mmBreakdownExit 卖腿');
    assert.strictEqual(cond,
        `${MM_TYPE_PREFIX} AND currentVsLaunchPct < 70 AND profitPercent <= -10 AND (actTotalBnb < 1.4 OR (tradesPerSecSinceLaunch < 1.5 AND blockGapLe1Pct16 < 80)) AND anchorTickIsBuy == 0`);
});
check('A2 卖腿形状不变（P1 / 全清 / 立即卖 / 冷却 10s / 位置 id sell_28_1〔T440 拆分卖腿后原位索引〕）', () => {
    assert.strictEqual(leg.priority, 1);
    assert.strictEqual(leg.cards, 'all');
    assert.strictEqual(leg.bypassDebounce, true);
    assert.strictEqual(leg.cooldownSec, 10);
    assert.strictEqual(leg.maxExecutions, null);
    const idx = PACK_DEFINITION.sellLegs.findIndex((l) => l.id === 'mmBreakdownExit');
    assert.strictEqual(`sell_${idx}_${leg.priority}`, 'sell_28_1', 'T440 卖腿拆分后 mmBreakdownExit 位于 index 28 → sell_28_1');
});
check('A3 腿签名 isMmDownsideExitLeg 仍命中（T390 famous 豁免链不破）', () => {
    assert.strictEqual(SMM.isMmDownsideExitLeg(leg), true);
});

check('B1 案源 NPC 帧（cvs=337.9）→ 不再触发', () => {
    assert.strictEqual(ev.evaluate(cond, NPC_FRAME), false);
});
check('B2 仅把 currentVsLaunchPct 改成 69.99 → 触发（其余条件逐字段不变）', () => {
    assert.strictEqual(ev.evaluate(cond, { ...NPC_FRAME, currentVsLaunchPct: 69.99 }), true);
});
check('B3 边界：currentVsLaunchPct = 70 不触发（严格小于）；69.999 触发', () => {
    assert.strictEqual(ev.evaluate(cond, { ...NPC_FRAME, currentVsLaunchPct: 70 }), false);
    assert.strictEqual(ev.evaluate(cond, { ...NPC_FRAME, currentVsLaunchPct: 69.999 }), true);
});
check('B4 currentVsLaunchPct 缺失 / null → fail-closed 不触发', () => {
    const f = { ...NPC_FRAME, currentVsLaunchPct: 50 };
    assert.strictEqual(ev.evaluate(cond, { ...f, currentVsLaunchPct: null }), false);
    assert.strictEqual(ev.evaluate(cond, { ...f, currentVsLaunchPct: undefined }), false);
    assert.strictEqual(ev.evaluate(cond, { ...f, currentVsLaunchPct: NaN }), false);
});
check('B5 低位但浮亏不足 -10% → 不触发；恰 -10% 触发', () => {
    const base = { ...NPC_FRAME, currentVsLaunchPct: 50 };
    assert.strictEqual(ev.evaluate(cond, { ...base, profitPercent: -9.99 }), false);
    assert.strictEqual(ev.evaluate(cond, { ...base, profitPercent: -10 }), true);
});
check('B6 低位+浮亏够，失活两支路：actTotalBnb<1.4 / (tps<1.5∧gap16<80) 任一成立才触发，全不成立不触发', () => {
    const base = { ...NPC_FRAME, currentVsLaunchPct: 50 };
    // 两支路都不成立
    assert.strictEqual(ev.evaluate(cond, { ...base, actTotalBnb: 1.4, tradesPerSecSinceLaunch: 1.5, blockGapLe1Pct16: 80 }), false);
    // A 支路（10s 额 <1.4）
    assert.strictEqual(ev.evaluate(cond, { ...base, actTotalBnb: 1.39, tradesPerSecSinceLaunch: 1.5, blockGapLe1Pct16: 80 }), true);
    // B 支路（速率 <1.5 ∧ gap16<80）
    assert.strictEqual(ev.evaluate(cond, { ...base, actTotalBnb: 1.4, tradesPerSecSinceLaunch: 1.49, blockGapLe1Pct16: 79.99 }), true);
    // B 支路只满足一半不触发
    assert.strictEqual(ev.evaluate(cond, { ...base, actTotalBnb: 1.4, tradesPerSecSinceLaunch: 1.49, blockGapLe1Pct16: 80 }), false);
});
check('B7 五做市类型（含候选 late_pit_shakeout_reclaim）低位触发；非做市类型低位不触发', () => {
    for (const t of MM.MARKET_MAKER_BUY_TYPES) {
        assert.strictEqual(ev.evaluate(cond, { ...NPC_FRAME, boughtByPointType: t, currentVsLaunchPct: 50 }), true, t);
    }
    assert.strictEqual(ev.evaluate(cond, { ...NPC_FRAME, boughtByPointType: 'normal', currentVsLaunchPct: 50 }), false);
    assert.strictEqual(ev.evaluate(cond, { ...NPC_FRAME, boughtByPointType: null, currentVsLaunchPct: 50 }), false);
});
check('B8 T390 案源帧（ZSHEEP 12:32:54 cvs=66.9 / pp=-12.83 / actTotalBnb=0.95）仍触发（低位门槛不误伤原提案）', () => {
    const zsheep = {
        boughtByPointType: 'mm_early_confirm',
        currentVsLaunchPct: 66.9,
        profitPercent: -12.83,
        actTotalBnb: 0.95,
        tradesPerSecSinceLaunch: 1.97,
        blockGapLe1Pct16: 68.75,
        anchorTickIsBuy: 0,
    };
    assert.strictEqual(ev.evaluate(cond, zsheep), true);
});
check('B9 本轮 S2-2：anchorTickIsBuy == 1（最新一笔是买单）不触发、== 0 触发；null/缺失 fail-closed 不触发', () => {
    const base = { ...NPC_FRAME, currentVsLaunchPct: 50 };
    assert.strictEqual(ev.evaluate(cond, { ...base, anchorTickIsBuy: 1 }), false, 'anchorTickIsBuy=1 不卖在买入 tick 上');
    assert.strictEqual(ev.evaluate(cond, { ...base, anchorTickIsBuy: 0 }), true, 'anchorTickIsBuy=0 卖单帧照常触发');
    assert.strictEqual(ev.evaluate(cond, { ...base, anchorTickIsBuy: null }), false, 'anchorTickIsBuy=null fail-closed');
    assert.strictEqual(ev.evaluate(cond, { ...base, anchorTickIsBuy: undefined }), false, 'anchorTickIsBuy 缺失 fail-closed');
    // 案源猴股帧（wp 12-23 04:08 market_maker_regular_pit −17.4% anchor=1：旧条件命中 → 新条件拒绝）
    const monkey = {
        boughtByPointType: 'market_maker_regular_pit',
        currentVsLaunchPct: 60,
        profitPercent: -17.4,
        actTotalBnb: 0.5,
        tradesPerSecSinceLaunch: 1.2,
        blockGapLe1Pct16: 70,
        anchorTickIsBuy: 1,
    };
    assert.strictEqual(ev.evaluate(cond, monkey), false, '猴股买 tick 帧不再触发');
    assert.strictEqual(ev.evaluate(cond, { ...monkey, anchorTickIsBuy: 0 }), true, '同帧改为卖 tick → 条件仍满足（只加 anchor 门）');
});

console.log(`_test_mm_breakdown_low_point: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
