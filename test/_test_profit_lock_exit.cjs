#!/usr/bin/env node
/**
 * T360 修订 高点回撤锁利卖腿（只做市类型；按持仓期峰市值三档：≥40 −15% / 27~40 −20% / 15~27 −25%；<15 不触发；全卖即刻）单测——零 DB 零网络。
 *
 * 覆盖：
 *   A. 条件串结构（做市三类型前缀 / 两个签名键 / 档位单调 / 无其它门签名）
 *   B. 真值表（ConditionEvaluator 跑真条件：六档边界恰线 / 缺证据 null fail-closed / 非做市类型不触发）
 *   C. ★案源帧回归（w0 普通做市币 ONE 0x79659c9b…7777 峰市值 30.99 BNB × 自峰回撤 15.8% → 27~40 档命中）
 *   D. 门层豁免（famous/smart/machine 三在场门被签名豁免、留痕 exempt=profit_lock / 无签名对照腿照拦 / 突变反证）
 *   E. 离场 kind 与回补路径（classifyExitKind → mm_exit → 现有 P30 回补条件可接上）
 *   F. 卖腿形状（全清/立即卖/末位追加 priority 0）
 */
'use strict';
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
const { classifyExitKind } = require(path.join(ROOT, 'src/trading-engine/core/stall-sell-leg.js'));
const Legacy = require(path.join(ROOT, 'src/trading-engine/core/factor-sell-filter.js'));
const SGL = require(path.join(ROOT, 'src/trading-engine/core/sell-gate-layer.js'));
const PL = require(path.join(ROOT, 'src/market-analysis/profit-lock-exit.js'));
const { marketMakerBuyTypeCondition } = require(path.join(ROOT, 'src/market-analysis/market-maker-types.js'));

let passed = 0, failed = 0;
process.exitCode = 1;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
const ev = new ConditionEvaluator();
const base = (o) => Object.assign({
    boughtByPointType: 'market_maker_regular_pit',
    mcapPeakBnb: 20, drawdownFromHighestSinceLastBuy: -10,
}, o || {});
const hit = (o, cond) => ev.evaluate(cond || PL.PROFIT_LOCK_EXIT_CONDITION, base(o));
const norm = (raw) => { const r = Legacy.normalizeFactorSellFilterConfig(raw); assert.strictEqual(r.error, undefined, r.error); return r.normalized; };

console.log('A. 条件串结构');
{
    const c = PL.PROFIT_LOCK_EXIT_CONDITION;
    check('A1 做市三类型正向子句前缀（marketMakerBuyTypeCondition 原文）', () => {
        assert.ok(c.startsWith(`(${marketMakerBuyTypeCondition()}) AND (`), c.slice(0, 120));
        for (const t of ['market_maker_rhythm_pit', 'market_maker_regular_pit', 'mm_early_confirm', 'market_maker_late_pit']) assert.ok(c.includes(`boughtByPointType == '${t}'`));
    });
    check('A2 两个签名键 mcapPeakBnb / drawdownFromHighestSinceLastBuy 都在条件串中（门层豁免签名）', () => {
        assert.ok(c.includes('mcapPeakBnb') && c.includes('drawdownFromHighestSinceLastBuy'));
    });
    check('A3 条件不引用其它门签名键（不给 strong_downtrend / stall_quiet / activity_hold / weak_zhuang 额外管辖）', () => {
        for (const k of ['fallLegSec', 'idleSecSinceLastSubstantialTick', 'entryWeakZhuangShape']) assert.ok(!c.includes(k), k);
        assert.ok(!classifyExitKind({ condition: c }).includes('downtrend'));
    });
    check('A4 三档（<15 不设档）：≥40 −15% / 27~40 −20% / 15~27 −25%（回撤线严格随档位升高而收紧）', () => {
        const dw = PL.PROFIT_LOCK_MCAP_TIERS.map((t) => t.drawdownPct);
        assert.deepStrictEqual(dw, [-15, -20, -25]);
        for (let i = 1; i < dw.length; i++) assert.ok(dw[i] < dw[i - 1], '档位越高回撤线应越小');
        assert.deepStrictEqual(PL.PROFIT_LOCK_MCAP_TIERS.map((t) => t.minMcap), [40, 27, 15]);
        assert.deepStrictEqual(PL.PROFIT_LOCK_MCAP_TIERS.map((t) => t.maxMcap), [null, 40, 27]);
    });
    check('A5 条件可被 ConditionEvaluator 收集出因子键（mcapPeakBnb / drawdownFromHighestSinceLastBuy / boughtByPointType）', () => {
        const ks = [...ConditionEvaluator.collectFactorKeys(c)];
        assert.ok(ks.includes('mcapPeakBnb') && ks.includes('drawdownFromHighestSinceLastBuy') && ks.includes('boughtByPointType'), ks.join(','));
    });
}

console.log('B. 真值表（按持仓期峰市值三档 × 自峰回撤线；<15 BNB 不触发）');
{
    const T = [
        ['极高≥40', 40, -15],
        ['超高27~40', 27, -20],
        ['高15~27', 15, -25],
    ];
    for (const [name, mcap, dd] of T) {
        check(`B1 ${name}：mcapPeak=${mcap} ∧ dd=${dd} → 命中；恰线上一点 → 不命中`, () => {
            assert.strictEqual(hit({ mcapPeakBnb: mcap, drawdownFromHighestSinceLastBuy: dd }), true);
            assert.strictEqual(hit({ mcapPeakBnb: mcap, drawdownFromHighestSinceLastBuy: dd + 0.01 }), false, `dd 略浅于线`);
        });
    }
    check('B1b 上一档边界不上溢：mcapPeak=39.99 ∧ dd=-15（不够 27~40 档的 -20）→ 不命中；mcapPeak=26.99 ∧ dd=-20（不够 15~27 档的 -25）→ 不命中', () => {
        assert.strictEqual(hit({ mcapPeakBnb: 39.99, drawdownFromHighestSinceLastBuy: -15 }), false);
        assert.strictEqual(hit({ mcapPeakBnb: 26.99, drawdownFromHighestSinceLastBuy: -20 }), false);
    });
    check('B1c ★其它区间不触发：mcapPeak < 15（14.99 / 10 / 8.1 / 6 / 5）即使回撤 -80% 也不命中', () => {
        for (const m of [14.99, 10, 8.1, 6, 5, 0.5]) {
            for (const dd of [-25, -26, -40, -80, -99]) assert.strictEqual(hit({ mcapPeakBnb: m, drawdownFromHighestSinceLastBuy: dd }), false, `mcap=${m} dd=${dd}`);
        }
    });
    check('B2 高市值允许的下跌更小（同一回撤深度，高市值触发/低市值不触发）', () => {
        assert.strictEqual(hit({ mcapPeakBnb: 30, drawdownFromHighestSinceLastBuy: -21 }), true);
        assert.strictEqual(hit({ mcapPeakBnb: 20, drawdownFromHighestSinceLastBuy: -21 }), false);
        assert.strictEqual(hit({ mcapPeakBnb: 20, drawdownFromHighestSinceLastBuy: -26 }), true);
    });
    check('B3 缺证据 fail-closed：mcapPeakBnb null / undefined / NaN 或 dd null / undefined / NaN → 不命中', () => {
        for (const o of [{ mcapPeakBnb: null }, { mcapPeakBnb: undefined }, { mcapPeakBnb: NaN }, { drawdownFromHighestSinceLastBuy: null }, { drawdownFromHighestSinceLastBuy: undefined }, { drawdownFromHighestSinceLastBuy: NaN }]) {
            assert.strictEqual(hit(o), false, JSON.stringify(o));
        }
    });
    check('B4 只做市类型：做市类型清单全部命中，非做市类型（high_hold_retail / steady / weak_zhuang / normal / null）不命中', () => {
        const o = { mcapPeakBnb: 30, drawdownFromHighestSinceLastBuy: -25 };
        for (const t of ['market_maker_rhythm_pit', 'market_maker_regular_pit', 'mm_early_confirm', 'market_maker_late_pit']) assert.strictEqual(hit({ ...o, boughtByPointType: t }), true, t);
        for (const t of ['high_hold_retail', 'steady_trend_climb', 'suspected_weak_zhuang', 'normal', 'smart_money_trend_climb', null]) assert.strictEqual(hit({ ...o, boughtByPointType: t }), false, String(t));
    });
    check('B5 突变检验：把 27~40 档线收紧 -20→-15 后，原不命中的 dd -17 变命中；原命中的 dd -25 仍命中；原条件 dd -17 不命中（证真值表确实在跑条件）', () => {
        const tight = PL.buildProfitLockCondition(PL.PROFIT_LOCK_MCAP_TIERS.map((t) => (t.minMcap === 27 ? { ...t, drawdownPct: -15 } : t)));
        assert.strictEqual(ev.evaluate(PL.PROFIT_LOCK_EXIT_CONDITION, base({ mcapPeakBnb: 30, drawdownFromHighestSinceLastBuy: -17 })), false);
        assert.strictEqual(ev.evaluate(tight, base({ mcapPeakBnb: 30, drawdownFromHighestSinceLastBuy: -17 })), true);
        assert.strictEqual(ev.evaluate(tight, base({ mcapPeakBnb: 30, drawdownFromHighestSinceLastBuy: -25 })), true);
    });
}

console.log('C. ★案源帧回归（w0 ONE 0x79659c9b…7777：普通做市币，峰市值 30.99 BNB，14:43:12 自峰回撤约 15.8%）');
{
    // 案源读数（退出 metadata trendFactors）：mcapPeakBnb=30.992612486，买入价 4.68095e-6
    // 14:43:12 卖出信号因子：profitPercent +135.46 / peakProfitPct +179.70 → 自峰回撤 = (1+pp)/(1+pk) - 1 ≈ -15.8%
    const ddAtSignal = ((1 + 1.354616353827697) / (1 + 1.7970375943715555) - 1) * 100;
    check('C1 案源回撤读数约 -15.8%（独立算：profitPercent/peakProfitPct 比值）', () => assert.ok(Math.abs(ddAtSignal + 15.82) < 0.1, String(ddAtSignal)));
    check('C2 修订口径：案源峰市值 30.99（27~40 档 -20 线）→ 14:43:12 的 -15.8% 不命中；跌到 -20% 才命中', () => {
        assert.strictEqual(hit({ mcapPeakBnb: 30.992612486, drawdownFromHighestSinceLastBuy: ddAtSignal }), false);
        assert.strictEqual(hit({ mcapPeakBnb: 30.992612486, drawdownFromHighestSinceLastBuy: -20 }), true);
    });
    check('C3 反证：同帧回撤仅 -14%（未到 27~40 档 -20 线）→ 不命中；回撤 -25% → 命中', () => {
        assert.strictEqual(hit({ mcapPeakBnb: 30.992612486, drawdownFromHighestSinceLastBuy: -14 }), false);
        assert.strictEqual(hit({ mcapPeakBnb: 30.992612486, drawdownFromHighestSinceLastBuy: -25 }), true);
    });
}

console.log('D. 卖出门层签名豁免（famous / smart / machine 三在场门不拦；无签名对照照拦）');
{
    const CFG = norm({ enabled: true, famousHold: {}, smartHold: { enabled: true }, machineHold: { enabled: true }, recoveryHold: {} });
    const leg = { condition: PL.PROFIT_LOCK_EXIT_CONDITION };
    const noSigLeg = { condition: 'peakProfitPct >= 100 AND fallLegDepthPct >= 5' };
    const F = (o) => Object.assign({
        profitPercent: 135, marketCap: 20, mcapPeakBnb: 30.99, drawdownFromHighestSinceLastBuy: -20,
        currentVsLaunchPct: 300, peakProfitPct: 180, chg5Pct: -9, chg30Pct: -5, actTotalBnb30s: 1,
        sinceLastFamousBigBuySec: 2, recentFamousSellBnb: 0, famousCopyWalletCircPct: 2, sinceLastFamousAnyBuySec: 2,
        sinceLastSmartBigBuySec: 15, recentSmartSellBnb: 0, smartCopyWalletCircPct: 2, sinceLastSmartAnyBuySec: 15,
        smartBigPosRemainPct: 50, machineNetBuy180: 0.5,
        sinceEntryFamousNearLaunchBuyBnb: 0, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 30,
        blockGapLe1Pct64: 90, idleSecSinceLastSubstantialTick: 0, entryWeakZhuangShape: 0, anchorTickIsBuy: 0,
        boughtByPointType: 'market_maker_regular_pit',
    }, o || {});
    const rows = (d) => Object.fromEntries(d.gateLayer.rows.map((r) => [r.id, r]));
    check('D1 新腿：三在场门证据都成立（famous+smart+machine）→ 全部豁免放行，exempt=profit_lock、hit=false、blocked=false，pass=true', () => {
        const d = SGL.judgeSellGateLayer(CFG, F(), leg, null, null);
        const rr = rows(d);
        assert.strictEqual(d.pointType.type, 'high_cap');
        assert.strictEqual(d.blocked, false, JSON.stringify(d.gateLayer.rows.map((r) => [r.id, r.hit, r.exempt, r.blocked])));
        for (const id of ['famous_hold', 'smart_hold', 'machine_hold']) {
            assert.strictEqual(rr[id].hit, false, id);
            assert.strictEqual(rr[id].exempt, 'profit_lock', id);
            assert.strictEqual(rr[id].blocked, false, id);
        }
        assert.strictEqual(d.gateLayer.summary.exempt, 3);
        assert.strictEqual(d.gateLayer.pass, true);
    });
    check('D2 对照腿（同帧、不含签名键）→ 被 famous_hold 拦（证在场证据本身成立）', () => {
        const d = SGL.judgeSellGateLayer(CFG, F(), noSigLeg, null, null);
        assert.strictEqual(d.blocked, true);
        assert.strictEqual(d.rule, 'famous_hold');
    });
    check('D3 ★突变反证：从条件串删掉 mcapPeakBnb 签名键 → 同一帧立刻被 famous_hold 拦（豁免完全由签名驱动）', () => {
        const broken = { condition: PL.PROFIT_LOCK_EXIT_CONDITION.replace(/mcapPeakBnb/g, 'marketCap') };
        const d = SGL.judgeSellGateLayer(CFG, F(), broken, null, null);
        assert.strictEqual(d.blocked, true);
        assert.strictEqual(d.rule, 'famous_hold');
    });
    check('D4 ★突变反证：条件串只剩一个签名键（删 drawdownFromHighestSinceLastBuy）→ 不豁免，照拦', () => {
        const broken = { condition: PL.PROFIT_LOCK_EXIT_CONDITION.replace(/drawdownFromHighestSinceLastBuy/g, 'chg5Pct') };
        const d = SGL.judgeSellGateLayer(CFG, F(), broken, null, null);
        assert.strictEqual(d.blocked, true);
    });
    check('D5 无在场证据时不假豁免（exempt=null）：famous/smart/machine 证据都清空 → 三行 hit=false/exempt=null，pass=true', () => {
        const d = SGL.judgeSellGateLayer(CFG, F({ sinceLastFamousBigBuySec: null, sinceLastFamousAnyBuySec: null, famousCopyWalletCircPct: 0, sinceLastSmartBigBuySec: null, sinceLastSmartAnyBuySec: null, smartCopyWalletCircPct: 0, smartBigPosRemainPct: 0, machineNetBuy180: 0 }), leg, null, null);
        const rr = rows(d);
        assert.strictEqual(d.blocked, false);
        for (const id of ['famous_hold', 'smart_hold', 'machine_hold']) { assert.strictEqual(rr[id].exempt, null, id); assert.strictEqual(rr[id].hit, false, id); }
    });
    check('D6 豁免文案表含 profit_lock（信号页直接取用）', () => {
        assert.ok(SGL.SELL_GATE_EXEMPT_LABELS.profit_lock && SGL.SELL_GATE_EXEMPT_LABELS.profit_lock.includes('T360'));
    });
    check('D7 ★T363 续五：market_maker_late_pit 的 profitLockExit 恢复 famous/smart 两在场门拦截（exempt=null/hit/blocked=true），machine 仍豁免 profit_lock', () => {
        const d = SGL.judgeSellGateLayer(CFG, F({ boughtByPointType: 'market_maker_late_pit' }), leg, null, null);
        const rr = rows(d);
        assert.strictEqual(rr.famous_hold.hit, true, 'famous hit');
        assert.strictEqual(rr.famous_hold.exempt, null, 'famous 不再 profit_lock 豁免');
        assert.strictEqual(rr.famous_hold.blocked, true, 'famous blocked');
        assert.strictEqual(rr.smart_hold.hit, true, 'smart hit');
        assert.strictEqual(rr.smart_hold.exempt, null, 'smart 不再 profit_lock 豁免');
        assert.strictEqual(rr.smart_hold.blocked, true, 'smart blocked');
        assert.strictEqual(rr.machine_hold.exempt, 'profit_lock', 'machine 仍按原豁免');
        assert.strictEqual(rr.machine_hold.blocked, false);
        assert.strictEqual(d.blocked, true);
        assert.strictEqual(d.rule, 'famous_hold');
    });
    check('D8 对照：其它做市类型（regular/early/rhythm）仍三在场门全部 profit_lock 豁免、pass=true', () => {
        for (const t of ['market_maker_regular_pit', 'mm_early_confirm', 'market_maker_rhythm_pit']) {
            const d = SGL.judgeSellGateLayer(CFG, F({ boughtByPointType: t }), leg, null, null);
            const rr = rows(d);
            for (const id of ['famous_hold', 'smart_hold', 'machine_hold']) assert.strictEqual(rr[id].exempt, 'profit_lock', `${t} ${id}`);
            assert.strictEqual(d.blocked, false, t);
        }
    });
    check('D9 突变反证：late_pit 若条件不再含 profitLock 签名键 → 照常被 famous_hold 拦（与 D7 同结果，证 D7 由类型例外而非签名驱动）', () => {
        const broken = { condition: PL.PROFIT_LOCK_EXIT_CONDITION.replace(/mcapPeakBnb/g, 'marketCap') };
        const d = SGL.judgeSellGateLayer(CFG, F({ boughtByPointType: 'market_maker_late_pit' }), broken, null, null);
        assert.strictEqual(d.blocked, true);
        assert.strictEqual(d.rule, 'famous_hold');
    });
}

console.log('E. 离场 kind 与回补路径（T353 P30 mm_recovery_reentry 复用）');
{
    check('E1 classifyExitKind(新腿) === mm_exit（条件含做市三类型正向子句，且不含 stall/downtrend/weak_zhuang 签名）', () => {
        assert.strictEqual(classifyExitKind({ condition: PL.PROFIT_LOCK_EXIT_CONDITION }), 'mm_exit');
        assert.strictEqual(classifyExitKind(PL.PROFIT_LOCK_SELL_LEG), 'mm_exit');
    });
    check('E2 与包内 P30 回补条件兼容：classifyExitKind 产物名恰为 mm_exit（P30 条件 lastExitKind == \'mm_exit\' 且 boughtByPointType IS NOT NULL），卖后回补由既有 P30 管', () => {
        assert.strictEqual(classifyExitKind(PL.PROFIT_LOCK_SELL_LEG), 'mm_exit');
        assert.ok(PL.PROFIT_LOCK_EXIT_CONDITION.includes("boughtByPointType == 'market_maker_regular_pit'"));
    });
}

console.log('F. 卖腿形状（全清 / 立即卖 / priority 0 末位追加）');
{
    const L = PL.PROFIT_LOCK_SELL_LEG;
    check('F1 全清即刻卖：action=sell / cards=all / bypassDebounce=true / priority=0 / condition 同 buildProfitLockCondition', () => {
        assert.strictEqual(L.action, 'sell');
        assert.strictEqual(L.cards, 'all');
        assert.strictEqual(L.bypassDebounce, true);
        assert.strictEqual(L.priority, 0);
        assert.strictEqual(L.id, 'profitLockExit');
        assert.strictEqual(L.condition, PL.PROFIT_LOCK_EXIT_CONDITION);
        assert.strictEqual(L.condition, PL.buildProfitLockCondition());
    });
}

console.log(`\n${failed === 0 ? '✅' : '❌'} _test_profit_lock_exit：通过 ${passed} / 失败 ${failed}`);
process.exit(failed === 0 ? 0 : 1);
