#!/usr/bin/env node
/**
 * T360 落定续三 高点回撤锁利卖腿（T360 落定续三放开至全部策略：条件不限定买入点类型；按持仓期峰市值五档：
 * ≥40 −20% / 27~40 −25% / 15~27 −30% / 10~15 −40% / <10 −45%（T360 落定续四）；全卖（T360 落定续五：卖确认窗 1500ms·3tick·上限 60s）；低两档任何过滤门不拦，
 * 高三档仅币龄 ≤90s 豁免 famous/smart/machine、币龄 >90s 照常被 famous 等门过滤）单测——零 DB 零网络。
 *
 * 覆盖：
 *   A. 条件串结构（无类型前缀 / 两个签名键 / 五档单调 / 无其它门签名）
 *   B. 真值表（ConditionEvaluator 跑真条件：五档边界恰线 / 缺证据 null fail-closed / 全部买入点类型皆可触发）
 *   C. ★案源帧回归（w0 普通做市币 ONE 0x79659c9b…7777 峰市值 30.99 BNB × 自峰回撤 15.8% → 27~40 档命中）
 *   D. 门层豁免分档（低两档 any-gate 豁免；高三档 ≤90s 豁免三在场门、>90s 照常过滤；缺证据 fail-closed；
 *      T363 续五 late_pit 恢复 famous/smart 拦截保留；留痕 exempt=profit_lock / 无签名对照腿照拦 / 突变反证）
 *   E. 离场 kind（classifyExitKind → mm_exit；T371 起 P30 已删，mm_exit 仅留分类）
 *   F. 卖腿形状（全清/确认窗 1500ms·3tick·上限 60s/末位追加 priority 0）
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
const { normalizeSellLegDebounce } = require(path.join(ROOT, 'src/strategies/StrategyEngine.js'));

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
    check('A1 ★T360 落定续三 全部策略可用：条件不含 boughtByPointType 类型前缀，仅由五档回撤子句组成', () => {
        assert.ok(!c.includes('boughtByPointType'), c.slice(0, 120));
        assert.ok(c.startsWith(`(${PL.tierClause(PL.PROFIT_LOCK_MCAP_TIERS[0])} OR `), c.slice(0, 120));
    });
    check('A2 两个签名键 mcapPeakBnb / drawdownFromHighestSinceLastBuy 都在条件串中（门层豁免签名）', () => {
        assert.ok(c.includes('mcapPeakBnb') && c.includes('drawdownFromHighestSinceLastBuy'));
    });
    check('A3 条件不引用其它门签名键（不给 strong_downtrend / stall_quiet / activity_hold / weak_zhuang 额外管辖）', () => {
        for (const k of ['fallLegSec', 'idleSecSinceLastSubstantialTick', 'entryWeakZhuangShape']) assert.ok(!c.includes(k), k);
        assert.ok(!classifyExitKind({ condition: c }).includes('downtrend'));
    });
    check('A4 五档（T360 落定续四修订）：≥40 −20% / 27~40 −25% / 15~27 −30% / 10~15 −40% / <10 −45%（回撤线随档位升高而收紧）', () => {
        const dw = PL.PROFIT_LOCK_MCAP_TIERS.map((t) => t.drawdownPct);
        assert.deepStrictEqual(dw, [-20, -25, -30, -40, -45]);
        for (let i = 1; i < dw.length; i++) assert.ok(dw[i] < dw[i - 1], '档位越高回撤线应越小');
        assert.deepStrictEqual(PL.PROFIT_LOCK_MCAP_TIERS.map((t) => t.minMcap), [40, 27, 15, 10, null]);
        assert.deepStrictEqual(PL.PROFIT_LOCK_MCAP_TIERS.map((t) => t.maxMcap), [null, 40, 27, 15, 10]);
        assert.strictEqual(PL.PROFIT_LOCK_HIGH_TIER_MIN_MCAP, 15);
        assert.strictEqual(PL.PROFIT_LOCK_HIGH_TIER_EXEMPT_MAX_AGE_SEC, 90);
    });
    check('A5 条件可被 ConditionEvaluator 收集出因子键（mcapPeakBnb / drawdownFromHighestSinceLastBuy，不含 boughtByPointType）', () => {
        const ks = [...ConditionEvaluator.collectFactorKeys(c)];
        assert.ok(ks.includes('mcapPeakBnb') && ks.includes('drawdownFromHighestSinceLastBuy'), ks.join(','));
        assert.ok(!ks.includes('boughtByPointType'), ks.join(','));
    });
}

console.log('B. 真值表（按持仓期峰市值五档 × 自峰回撤线）');
{
    const T = [
        ['极高≥40', 40, -20],
        ['超高27~40', 27, -25],
        ['高15~27', 15, -30],
        ['中高10~15', 10, -40],
        ['低<10', 9.99, -45],
    ];
    for (const [name, mcap, dd] of T) {
        check(`B1 ${name}：mcapPeak=${mcap} ∧ dd=${dd} → 命中；恰线上一点 → 不命中`, () => {
            assert.strictEqual(hit({ mcapPeakBnb: mcap, drawdownFromHighestSinceLastBuy: dd }), true);
            assert.strictEqual(hit({ mcapPeakBnb: mcap, drawdownFromHighestSinceLastBuy: dd + 0.01 }), false, `dd 略浅于线`);
        });
    }
    check('B1b 上一档边界不上溢：39.99@-20 / 26.99@-25 / 14.99@-30 / 9.99@-40 均不命中（须达本档更紧的线）', () => {
        assert.strictEqual(hit({ mcapPeakBnb: 39.99, drawdownFromHighestSinceLastBuy: -20 }), false);
        assert.strictEqual(hit({ mcapPeakBnb: 26.99, drawdownFromHighestSinceLastBuy: -25 }), false);
        assert.strictEqual(hit({ mcapPeakBnb: 14.99, drawdownFromHighestSinceLastBuy: -30 }), false);
        assert.strictEqual(hit({ mcapPeakBnb: 9.99, drawdownFromHighestSinceLastBuy: -40 }), false);
    });
    check('B1c 低两档档界：14.99@-40 命中 / 14.99@-39 不命中；9.99@-45 命中 / 9.99@-44 不命中；10@-40 命中 / 10@-39 不命中', () => {
        assert.strictEqual(hit({ mcapPeakBnb: 14.99, drawdownFromHighestSinceLastBuy: -40 }), true);
        assert.strictEqual(hit({ mcapPeakBnb: 14.99, drawdownFromHighestSinceLastBuy: -39 }), false);
        assert.strictEqual(hit({ mcapPeakBnb: 9.99, drawdownFromHighestSinceLastBuy: -45 }), true);
        assert.strictEqual(hit({ mcapPeakBnb: 9.99, drawdownFromHighestSinceLastBuy: -44 }), false);
        assert.strictEqual(hit({ mcapPeakBnb: 10, drawdownFromHighestSinceLastBuy: -40 }), true);
        assert.strictEqual(hit({ mcapPeakBnb: 10, drawdownFromHighestSinceLastBuy: -39 }), false);
    });
    check('B2 高市值允许的下跌更小（同一回撤深度，高市值触发/低市值不触发）', () => {
        assert.strictEqual(hit({ mcapPeakBnb: 30, drawdownFromHighestSinceLastBuy: -26 }), true);
        assert.strictEqual(hit({ mcapPeakBnb: 20, drawdownFromHighestSinceLastBuy: -26 }), false);
        assert.strictEqual(hit({ mcapPeakBnb: 20, drawdownFromHighestSinceLastBuy: -31 }), true);
    });
    check('B3 缺证据 fail-closed：mcapPeakBnb null / undefined / NaN 或 dd null / undefined / NaN → 不命中', () => {
        for (const o of [{ mcapPeakBnb: null }, { mcapPeakBnb: undefined }, { mcapPeakBnb: NaN }, { drawdownFromHighestSinceLastBuy: null }, { drawdownFromHighestSinceLastBuy: undefined }, { drawdownFromHighestSinceLastBuy: NaN }]) {
            assert.strictEqual(hit(o), false, JSON.stringify(o));
        }
    });
    check('B4 ★T360 落定续三 全部策略可用：做市类型与非做市类型（high_hold_retail / steady / weak_zhuang / normal / null 等）在同一回撤帧全部命中', () => {
        const o = { mcapPeakBnb: 30, drawdownFromHighestSinceLastBuy: -25 };
        for (const t of ['market_maker_rhythm_pit', 'market_maker_regular_pit', 'mm_early_confirm', 'market_maker_late_pit',
            'high_hold_retail', 'steady_trend_climb', 'suspected_weak_zhuang', 'normal', 'smart_money_trend_climb',
            'downtrend_recovery_reentry', 'stall_recovery_reentry', null, undefined]) {
            assert.strictEqual(hit({ ...o, boughtByPointType: t }), true, String(t));
        }
    });
    check('B5 突变检验：把 27~40 档线收紧 -25→-15 后，原不命中的 dd -17 变命中；原命中的 dd -25 仍命中；原条件 dd -17 不命中（证真值表确实在跑条件）', () => {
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
    check('C2 修订口径：案源峰市值 30.99（27~40 档 -25 线）→ 14:43:12 的 -15.8% 不命中；跌到 -25% 才命中', () => {
        assert.strictEqual(hit({ mcapPeakBnb: 30.992612486, drawdownFromHighestSinceLastBuy: ddAtSignal }), false);
        assert.strictEqual(hit({ mcapPeakBnb: 30.992612486, drawdownFromHighestSinceLastBuy: -25 }), true);
    });
    check('C3 反证：同帧回撤仅 -14%（未到 27~40 档 -25 线）→ 不命中；回撤 -25% → 命中', () => {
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
        profitPercent: 135, marketCap: 20, mcapPeakBnb: 30.99, drawdownFromHighestSinceLastBuy: -25,
        tokenAgeSec: 60,
        currentVsLaunchPct: 300, peakProfitPct: 180, chg5Pct: -9, chg30Pct: -5, actTotalBnb30s: 1,
        sinceLastFamousBigBuySec: 2, recentFamousSellBnb: 0, famousCopyWalletCircPct: 2, sinceLastFamousAnyBuySec: 2,
        sinceLastSmartBigBuySec: 15, recentSmartSellBnb: 0, smartCopyWalletCircPct: 2, sinceLastSmartAnyBuySec: 15,
        smartBigPosRemainPct: 50, machineNetBuy180: 0.5,
        sinceEntryFamousNearLaunchBuyBnb: 0, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 30,
        blockGapLe1Pct64: 90, idleSecSinceLastSubstantialTick: 0, entryWeakZhuangShape: 0, anchorTickIsBuy: 0,
        boughtByPointType: 'market_maker_regular_pit',
    }, o || {});
    const rows = (d) => Object.fromEntries(d.gateLayer.rows.map((r) => [r.id, r]));
    check('D1 高三档（mcapPeak=30.99）∧ 币龄 60s ≤90s：三在场门证据都成立（famous+smart+machine）→ 全部豁免放行，exempt=profit_lock、hit=false、blocked=false，pass=true', () => {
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
    check('D10 ★T360 落定续二 高三档币龄边界：age=90 → 三在场门仍豁免 pass=true；age=90.01 → 不再豁免，被 famous_hold 拦（exempt=null）', () => {
        const at90 = SGL.judgeSellGateLayer(CFG, F({ tokenAgeSec: 90 }), leg, null, null);
        assert.strictEqual(at90.blocked, false, JSON.stringify(at90.gateLayer.rows.map((r) => [r.id, r.hit, r.exempt, r.blocked])));
        for (const id of ['famous_hold', 'smart_hold', 'machine_hold']) assert.strictEqual(rows(at90)[id].exempt, 'profit_lock', id);
        const over = SGL.judgeSellGateLayer(CFG, F({ tokenAgeSec: 90.01 }), leg, null, null);
        assert.strictEqual(over.blocked, true);
        assert.strictEqual(over.rule, 'famous_hold');
        const rr = rows(over);
        assert.strictEqual(rr.famous_hold.hit, true);
        assert.strictEqual(rr.famous_hold.exempt, null);
        assert.strictEqual(rr.smart_hold.hit, true);
        assert.strictEqual(rr.machine_hold.hit, true);
    });
    check('D11 ★高三档币龄缺证据 fail-closed：tokenAgeSec null / undefined / NaN → 不豁免，被 famous_hold 拦', () => {
        for (const age of [null, undefined, NaN]) {
            const d = SGL.judgeSellGateLayer(CFG, F({ tokenAgeSec: age }), leg, null, null);
            assert.strictEqual(d.blocked, true, String(age));
            assert.strictEqual(d.rule, 'famous_hold', String(age));
            assert.strictEqual(rows(d).famous_hold.exempt, null, String(age));
        }
    });
    check('D12 ★低两档（10~15 与 <10）任何过滤门都不拦：mcapPeak=12@dd-41 / mcapPeak=8@dd-46（币龄 5000s）→ famous/smart/machine 全豁免 + recovery_hold 也豁免，exempt=profit_lock、pass=true', () => {
        for (const mc of [12, 8]) {
            const d = SGL.judgeSellGateLayer(CFG, F({
                mcapPeakBnb: mc, drawdownFromHighestSinceLastBuy: mc < 10 ? -46 : -41, tokenAgeSec: 5000,
                // 构造 recovery_hold 原始证据（峰值浮盈 ≥80 ∧ 现价较发行价 ≤40 ∧ chg5 >0）
                peakProfitPct: 120, currentVsLaunchPct: 30, chg5Pct: 5,
            }), leg, null, null);
            assert.strictEqual(d.pointType.type, 'high_cap');
            assert.strictEqual(d.blocked, false, `mcap=${mc} ` + JSON.stringify(d.gateLayer.rows.map((r) => [r.id, r.hit, r.exempt, r.blocked])));
            assert.strictEqual(d.gateLayer.pass, true);
            const rr = rows(d);
            for (const id of ['famous_hold', 'smart_hold', 'machine_hold', 'recovery_hold']) {
                assert.strictEqual(rr[id].hit, false, `${mc} ${id}`);
                assert.strictEqual(rr[id].exempt, 'profit_lock', `${mc} ${id}`);
                assert.strictEqual(rr[id].blocked, false, `${mc} ${id}`);
            }
        }
    });
    check('D13 ★分档边界 15：mcapPeak=14.99 ∧ age=200 → 低两档→仍全豁免 pass=true；mcapPeak=15 ∧ age=200 → 高三档→被 famous_hold 拦；mcapPeak=9.99 vs 10 同为低档均豁免', () => {
        const low1499 = SGL.judgeSellGateLayer(CFG, F({ mcapPeakBnb: 14.99, drawdownFromHighestSinceLastBuy: -41, tokenAgeSec: 200 }), leg, null, null);
        assert.strictEqual(low1499.blocked, false, JSON.stringify(low1499.gateLayer.rows.map((r) => [r.id, r.hit, r.exempt, r.blocked])));
        assert.strictEqual(rows(low1499).famous_hold.exempt, 'profit_lock');
        const high15 = SGL.judgeSellGateLayer(CFG, F({ mcapPeakBnb: 15, drawdownFromHighestSinceLastBuy: -31, tokenAgeSec: 200 }), leg, null, null);
        assert.strictEqual(high15.blocked, true);
        assert.strictEqual(high15.rule, 'famous_hold');
        assert.strictEqual(rows(high15).famous_hold.exempt, null);
        for (const mc of [9.99, 10]) {
            const d = SGL.judgeSellGateLayer(CFG, F({ mcapPeakBnb: mc, drawdownFromHighestSinceLastBuy: -46, tokenAgeSec: 200 }), leg, null, null);
            assert.strictEqual(d.blocked, false, String(mc));
        }
    });
    check('D14 ★突变反证：同一帧仅把 mcapPeakBnb 从低档 12 改为高档 20（age=200）→ 从全豁免变为被 famous_hold 拦（分档豁免由峰市值决定）', () => {
        const low = SGL.judgeSellGateLayer(CFG, F({ mcapPeakBnb: 12, drawdownFromHighestSinceLastBuy: -41, tokenAgeSec: 200 }), leg, null, null);
        assert.strictEqual(low.blocked, false);
        const high = SGL.judgeSellGateLayer(CFG, F({ mcapPeakBnb: 20, drawdownFromHighestSinceLastBuy: -31, tokenAgeSec: 200 }), leg, null, null);
        assert.strictEqual(high.blocked, true);
        assert.strictEqual(high.rule, 'famous_hold');
    });
    check('D15 ★低两档优先于 T363 续五类型表：late_pit 峰市值 12 ∧ age 5000 → 任何过滤门不拦（含 famous/smart），pass=true', () => {
        const d = SGL.judgeSellGateLayer(CFG, F({ boughtByPointType: 'market_maker_late_pit', mcapPeakBnb: 12, drawdownFromHighestSinceLastBuy: -41, tokenAgeSec: 5000 }), leg, null, null);
        const rr = rows(d);
        assert.strictEqual(d.blocked, false, JSON.stringify(d.gateLayer.rows.map((r) => [r.id, r.hit, r.exempt, r.blocked])));
        for (const id of ['famous_hold', 'smart_hold', 'machine_hold']) {
            assert.strictEqual(rr[id].hit, false, id);
            assert.strictEqual(rr[id].exempt, 'profit_lock', id);
        }
    });
}

console.log('E. 离场 kind（T371 起 P30 已删，mm_exit 仅留分类）');
{
    check('E1 classifyExitKind(新腿) === mm_exit（T360 落定续三：按 mcapPeakBnb+drawdownFromHighestSinceLastBuy 签名归 mm_exit，且不含 stall/downtrend/weak_zhuang 签名）', () => {
        assert.strictEqual(classifyExitKind({ condition: PL.PROFIT_LOCK_EXIT_CONDITION }), 'mm_exit');
        assert.strictEqual(classifyExitKind(PL.PROFIT_LOCK_SELL_LEG), 'mm_exit');
    });
    check('E2 classifyExitKind 产物名恰为 mm_exit（T371 起仅留离场分类；签名不依赖 boughtByPointType 字面）', () => {
        assert.strictEqual(classifyExitKind(PL.PROFIT_LOCK_SELL_LEG), 'mm_exit');
        assert.ok(!PL.PROFIT_LOCK_EXIT_CONDITION.includes('boughtByPointType'));
        assert.ok(PL.PROFIT_LOCK_EXIT_CONDITION.includes('mcapPeakBnb') && PL.PROFIT_LOCK_EXIT_CONDITION.includes('drawdownFromHighestSinceLastBuy'));
    });
}

console.log('F. 卖腿形状（全清 / T360 落定续五 确认窗 1500ms·3tick·上限 60s / priority 0 末位追加）');
{
    const L = PL.PROFIT_LOCK_SELL_LEG;
    check('F1 全清 + 确认窗：action=sell / cards=all / bypassDebounce=false / sellDebounce={1500,3,60000} / priority=0 / condition 同 buildProfitLockCondition', () => {
        assert.strictEqual(L.action, 'sell');
        assert.strictEqual(L.cards, 'all');
        assert.strictEqual(L.bypassDebounce, false);
        assert.deepStrictEqual(L.sellDebounce, { debounceMs: 1500, minTicks: 3, maxWaitMs: 60000 });
        assert.strictEqual(L.priority, 0);
        assert.strictEqual(L.id, 'profitLockExit');
        assert.strictEqual(L.condition, PL.PROFIT_LOCK_EXIT_CONDITION);
        assert.strictEqual(L.condition, PL.buildProfitLockCondition());
    });
    check('F2 去抖配置合规（normalizeSellLegDebounce 零 error、非旁路、三键=1500/3/60000、无 byType）', () => {
        const n = normalizeSellLegDebounce(L);
        assert.strictEqual(n.error, null);
        assert.strictEqual(n.bypass, false);
        assert.deepStrictEqual(n.params, { debounceMs: 1500, minTicks: 3, maxWaitMs: 60000 });
        assert.strictEqual(n.byType, null);
    });
}

console.log(`\n${failed === 0 ? '✅' : '❌'} _test_profit_lock_exit：通过 ${passed} / 失败 ${failed}`);
process.exit(failed === 0 ? 0 : 1);
