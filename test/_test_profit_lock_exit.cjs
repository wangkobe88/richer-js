#!/usr/bin/env node
/**
 * T360 / T440 高点回撤锁利卖腿单测（零 DB 零网络）。
 *
 * T440（2026-12-21 用户裁定「『从最高点下跌止损臂』中的市值，依然改成买入后最高市值，而不是当前市值，
 * 也把这一个卖出臂，拆分成多个」）：
 *   - 分档基准改回**买入后最高市值 `mcapPeakBnb`**（FA 持仓期峰市值 = 入场后最高价×totalSupply，T107 键）；
 *   - 原单腿五档 OR 条件拆成 5 条独立卖腿（`PROFIT_LOCK_SELL_LEGS`，一档一腿；priority 0、cards:'all'、
 *     确认窗 1500ms·3tick·上限 60s）；
 *   - 回撤线不变：≥40 −20% / 27~40 −25% / 15~27 −30% / 10~15 −40% / <10 −45%；
 *   - 全策略可用（无 boughtByPointType 前缀）；低两档（分档市值 <15）任何过滤门不拦，
 *     高三档仅币龄 ≤90s 豁免 famous/smart/machine、币龄 >90s 照常被 famous 等门过滤。
 * 旧包（v176 及之前，T360 落定续六 ~ T439）条件引用 `marketCap` + drawdown → 门层按签名仍识别
 * （`profitLockTierBasis` = marketCap），与新包（mcapPeakBnb）并存兼容。
 *
 * 覆盖：
 *   A. 条件串结构（无类型前缀 / mcapPeakBnb+drawdown 签名 / 五档单调 / 旧包签名兼容）
 *   B. 真值表（五档边界恰线 / 分档只读 mcapPeakBnb 不受当前市值影响 / 缺证据 null fail-closed / 全部买入类型）
 *   C. ★案源帧回归（ONE 峰市值 30.99 / PQS 峰市值 16.355 → T440 按峰市值分档命中）
 *   D. 门层豁免分档（低两档 any-gate 豁免；高三档 ≤90s 豁免三在场门、>90s 照常过滤；分档基准=mcapPeakBnb；
 *      T363 续五 late_pit 恢复 famous/smart 拦截保留；旧包 marketCap 条件仍兼容）
 *   E. 离场 kind（classifyExitKind → mm_exit）
 *   F. 卖腿形状（5 条独立卖腿，逐腿全清/确认窗 1500ms·3tick·60s/P0；五腿 union ≡ 原五档 OR）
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
const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));

let passed = 0, failed = 0;
process.exitCode = 1;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
const ev = new ConditionEvaluator();
// 当前（T440）条件串 = 五档 union（仅等价性对拍/真值表用；生产主包落 5 条独立腿）
const UNION = PL.buildProfitLockCondition();
const LEGS = PL.PROFIT_LOCK_SELL_LEGS;
const base = (o) => Object.assign({
    boughtByPointType: 'market_maker_regular_pit',
    marketCap: 20, mcapPeakBnb: 20, drawdownFromHighestSinceLastBuy: -10,
}, o || {});
const hitAny = (o) => LEGS.some((l) => ev.evaluate(l.condition, base(o)) === true);
const hit = (o, cond) => ev.evaluate(cond || UNION, base(o));
const norm = (raw) => { const r = Legacy.normalizeFactorSellFilterConfig(raw); assert.strictEqual(r.error, undefined, r.error); return r.normalized; };

console.log('A. 条件串结构（T440 五档五腿 + mcapPeakBnb 分档基准）');
{
    const c = UNION;
    check('A1 ★T440 全策略可用：5 条腿条件均不含 boughtByPointType 类型前缀，仅由本档市值 + 回撤子句组成', () => {
        for (const l of LEGS) assert.ok(!l.condition.includes('boughtByPointType'), l.id);
        assert.ok(c.startsWith(`((${PL.tierClause(PL.PROFIT_LOCK_MCAP_TIERS[0])}) OR `), c.slice(0, 120));
    });
    check('A2 两个签名键 mcapPeakBnb / drawdownFromHighestSinceLastBuy 都在条件串中（门层豁免签名；不含当前市值 marketCap）', () => {
        for (const l of LEGS) {
            assert.ok(l.condition.includes('mcapPeakBnb') && l.condition.includes('drawdownFromHighestSinceLastBuy'), l.id);
            assert.ok(!l.condition.includes('marketCap'), l.id);
            assert.strictEqual(PL.profitLockTierBasis(l.condition), 'mcapPeakBnb');
            assert.strictEqual(PL.isProfitLockExitCondition(l.condition), true);
        }
        assert.strictEqual(PL.profitLockTierBasis(c), 'mcapPeakBnb');
        assert.strictEqual(PL.isProfitLockExitCondition(c), true);
    });
    check('A3 条件不引用其它门签名键（不给 downtrend / stall_quiet / activity_hold / weak_zhuang 额外管辖）', () => {
        for (const k of ['fallLegSec', 'idleSecSinceLastSubstantialTick', 'entryWeakZhuangShape']) {
            for (const l of LEGS) assert.ok(!l.condition.includes(k), `${l.id} ${k}`);
        }
        assert.ok(!classifyExitKind({ condition: c }).includes('downtrend'));
    });
    check('A4 五档回撤线不变：≥40 −20% / 27~40 −25% / 15~27 −30% / 10~15 −40% / <10 −45%（回撤线随档位升高而收紧）', () => {
        const dw = PL.PROFIT_LOCK_MCAP_TIERS.map((t) => t.drawdownPct);
        assert.deepStrictEqual(dw, [-20, -25, -30, -40, -45]);
        for (let i = 1; i < dw.length; i++) assert.ok(dw[i] < dw[i - 1], '档位越高回撤线应越小');
        assert.deepStrictEqual(PL.PROFIT_LOCK_MCAP_TIERS.map((t) => t.minMcap), [40, 27, 15, 10, null]);
        assert.deepStrictEqual(PL.PROFIT_LOCK_MCAP_TIERS.map((t) => t.maxMcap), [null, 40, 27, 15, 10]);
        assert.strictEqual(PL.PROFIT_LOCK_HIGH_TIER_MIN_MCAP, 15);
        assert.strictEqual(PL.PROFIT_LOCK_HIGH_TIER_EXEMPT_MAX_AGE_SEC, 90);
    });
    check('A5 条件可被 ConditionEvaluator 收集出因子键（mcapPeakBnb / drawdownFromHighestSinceLastBuy；不含 marketCap / boughtByPointType）', () => {
        for (const l of LEGS) {
            const ks = [...ConditionEvaluator.collectFactorKeys(l.condition)];
            assert.ok(ks.includes('mcapPeakBnb') && ks.includes('drawdownFromHighestSinceLastBuy'), l.id + ' ' + ks.join(','));
            assert.ok(!ks.includes('marketCap') && !ks.includes('boughtByPointType'), l.id + ' ' + ks.join(','));
        }
    });
    check('A6 旧包兼容（v176 及之前 marketCap+drawdown 条件）：仍识别为 profitLockExit（basis=marketCap）；旧 mcapPeakBnb 条件 basis=mcapPeakBnb；mmShapeBreak/dipBounceExit 不被误识', () => {
        const legacyCur = UNION.replace(/mcapPeakBnb/g, 'marketCap');
        assert.strictEqual(PL.isProfitLockExitCondition(legacyCur), true);
        assert.strictEqual(PL.profitLockTierBasis(legacyCur), 'marketCap');
        assert.strictEqual(PL.isProfitLockExitCondition(UNION), true);
        assert.strictEqual(PL.profitLockTierBasis(UNION), 'mcapPeakBnb');
        const mmShapeBreak = "boughtByPointType == 'market_maker_regular_pit' AND blockGapLe1Pct64 < 75 AND ((marketCap >= 8.1 AND marketCap < 13.4 AND drawdownFromHighestSinceLastBuy <= -30) OR marketCap < 8.1 AND drawdownFromHighestSinceLastBuy <= -40)";
        assert.strictEqual(PL.isProfitLockExitCondition(mmShapeBreak), false);
        const dipBounce = "boughtByPointType == 'late_pit_shakeout_reclaim' AND (drawdownFromHighestSinceLastBuy <= -10 OR realHoldDuration >= 1800)";
        assert.strictEqual(PL.isProfitLockExitCondition(dipBounce), false);
    });
}

console.log('B. 真值表（按买入后最高市值 mcapPeakBnb 五档 × 自峰回撤线）');
{
    const T = [
        ['极高≥40', 40, -20],
        ['超高27~40', 27, -25],
        ['高15~27', 15, -30],
        ['中高10~15', 10, -40],
        ['低<10', 9.99, -45],
    ];
    for (const [name, mcap, dd] of T) {
        check(`B1 ${name}：mcapPeakBnb=${mcap} ∧ dd=${dd} → 命中（五腿任一）；恰线上一点 → 不命中（marketCap 刻意给另一档 9）`, () => {
            assert.strictEqual(hitAny({ mcapPeakBnb: mcap, marketCap: 9, drawdownFromHighestSinceLastBuy: dd }), true);
            assert.strictEqual(hitAny({ mcapPeakBnb: mcap, marketCap: 9, drawdownFromHighestSinceLastBuy: dd + 0.01 }), false, 'dd 略浅于线');
        });
    }
    check('B1b 上一档边界不上溢：39.99@-20 / 26.99@-25 / 14.99@-30 / 9.99@-40 均不命中（须达本档更紧的线）', () => {
        assert.strictEqual(hitAny({ mcapPeakBnb: 39.99, drawdownFromHighestSinceLastBuy: -20 }), false);
        assert.strictEqual(hitAny({ mcapPeakBnb: 26.99, drawdownFromHighestSinceLastBuy: -25 }), false);
        assert.strictEqual(hitAny({ mcapPeakBnb: 14.99, drawdownFromHighestSinceLastBuy: -30 }), false);
        assert.strictEqual(hitAny({ mcapPeakBnb: 9.99, drawdownFromHighestSinceLastBuy: -40 }), false);
    });
    check('B1c 低两档档界：14.99@-40 命中 / 14.99@-39 不命中；9.99@-45 命中 / 9.99@-44 不命中；10@-40 命中 / 10@-39 不命中', () => {
        assert.strictEqual(hitAny({ mcapPeakBnb: 14.99, drawdownFromHighestSinceLastBuy: -40 }), true);
        assert.strictEqual(hitAny({ mcapPeakBnb: 14.99, drawdownFromHighestSinceLastBuy: -39 }), false);
        assert.strictEqual(hitAny({ mcapPeakBnb: 9.99, drawdownFromHighestSinceLastBuy: -45 }), true);
        assert.strictEqual(hitAny({ mcapPeakBnb: 9.99, drawdownFromHighestSinceLastBuy: -44 }), false);
        assert.strictEqual(hitAny({ mcapPeakBnb: 10, drawdownFromHighestSinceLastBuy: -40 }), true);
        assert.strictEqual(hitAny({ mcapPeakBnb: 10, drawdownFromHighestSinceLastBuy: -39 }), false);
    });
    check('B2 高市值允许的下跌更小（同一回撤深度，高市值触发/低市值不触发）', () => {
        assert.strictEqual(hitAny({ mcapPeakBnb: 30, drawdownFromHighestSinceLastBuy: -26 }), true);
        assert.strictEqual(hitAny({ mcapPeakBnb: 20, drawdownFromHighestSinceLastBuy: -26 }), false);
        assert.strictEqual(hitAny({ mcapPeakBnb: 20, drawdownFromHighestSinceLastBuy: -31 }), true);
    });
    check('B2b ★T440 分档只看买入后最高市值 mcapPeakBnb：当前市值 marketCap 高低不影响结果', () => {
        // 峰 16.355（15~27 档 -30）∧ 当前市值 9.944：dd -39.2 命中（按峰分档）；当前市值给 45 也不改档
        assert.strictEqual(hitAny({ mcapPeakBnb: 16.355, marketCap: 9.944, drawdownFromHighestSinceLastBuy: -39.2 }), true);
        assert.strictEqual(hitAny({ mcapPeakBnb: 16.355, marketCap: 9.944, drawdownFromHighestSinceLastBuy: -29.9 }), false);
        assert.strictEqual(hitAny({ mcapPeakBnb: 16.355, marketCap: 45, drawdownFromHighestSinceLastBuy: -29.9 }), false);
        assert.strictEqual(hitAny({ mcapPeakBnb: 16.355, marketCap: 45, drawdownFromHighestSinceLastBuy: -30 }), true);
        // 峰 9.944（<10 档 -45）∧ 当前市值 45：dd -39.2 不命中；-45 命中
        assert.strictEqual(hitAny({ mcapPeakBnb: 9.944, marketCap: 45, drawdownFromHighestSinceLastBuy: -39.2 }), false);
        assert.strictEqual(hitAny({ mcapPeakBnb: 9.944, marketCap: 45, drawdownFromHighestSinceLastBuy: -45 }), true);
    });
    check('B3 缺证据 fail-closed：mcapPeakBnb null / undefined / NaN 或 dd null / undefined / NaN → 不命中（marketCap 在场不顶替）', () => {
        for (const o of [{ mcapPeakBnb: null }, { mcapPeakBnb: undefined }, { mcapPeakBnb: NaN }, { drawdownFromHighestSinceLastBuy: null }, { drawdownFromHighestSinceLastBuy: undefined }, { drawdownFromHighestSinceLastBuy: NaN }]) {
            assert.strictEqual(hitAny({ marketCap: 50, ...o }), false, JSON.stringify(o));
        }
    });
    check('B4 ★T360 落定续三 全部策略可用：做市类型与非做市类型（high_hold_retail / steady / weak_zhuang / normal / null 等）在同一回撤帧全部命中', () => {
        const o = { mcapPeakBnb: 30, drawdownFromHighestSinceLastBuy: -25 };
        for (const t of ['market_maker_rhythm_pit', 'market_maker_regular_pit', 'mm_early_confirm', 'market_maker_late_pit',
            'mm_early_organic_momentum', 'high_momentum_cool_turnover',
            'high_hold_retail', 'steady_trend_climb', 'suspected_weak_zhuang', 'normal', 'smart_money_trend_climb',
            'downtrend_recovery_reentry', 'stall_recovery_reentry', null, undefined]) {
            assert.strictEqual(hitAny({ ...o, boughtByPointType: t }), true, String(t));
        }
    });
    check('B5 突变检验：把 27~40 档线收紧 -25→-15 后，原不命中的 dd -17 变命中；原命中的 dd -25 仍命中', () => {
        const tight = PL.buildProfitLockCondition(PL.PROFIT_LOCK_MCAP_TIERS.map((t) => (t.minMcap === 27 ? { ...t, drawdownPct: -15 } : t)));
        assert.strictEqual(ev.evaluate(UNION, base({ mcapPeakBnb: 30, drawdownFromHighestSinceLastBuy: -17 })), false);
        assert.strictEqual(ev.evaluate(tight, base({ mcapPeakBnb: 30, drawdownFromHighestSinceLastBuy: -17 })), true);
        assert.strictEqual(ev.evaluate(tight, base({ mcapPeakBnb: 30, drawdownFromHighestSinceLastBuy: -25 })), true);
    });
    check('B6 ★五腿 union ≡ 原五档 OR 单腿（穷举 mcapPeakBnb × dd 网格逐帧对拍）', () => {
        const caps = [null, undefined, 0, 5, 9.99, 10, 14.99, 15, 20, 26.99, 27, 39.99, 40, 60];
        const dds = [null, undefined, 0, -19.99, -20, -24.99, -25, -29.99, -30, -39.99, -40, -44.99, -45, -60];
        let frames = 0, bad = null;
        for (const m of caps) for (const dd of dds) {
            const f = base({ mcapPeakBnb: m, marketCap: 12.3, drawdownFromHighestSinceLastBuy: dd });
            const a = ev.evaluate(UNION, f) === true;
            const b = LEGS.some((l) => ev.evaluate(l.condition, f) === true);
            frames++;
            if (a !== b) bad = bad || { m, dd, a, b };
        }
        assert.strictEqual(bad, null, JSON.stringify(bad));
        assert.ok(frames > 150);
    });
}

console.log('C. ★案源帧回归（w0 ONE 0x79659c9b…7777 + PQS 0x0a54…7777）');
{
    const ddAtSignal = ((1 + 1.354616353827697) / (1 + 1.7970375943715555) - 1) * 100;
    const mcapPeakOne = 30.992612486;
    const curMcapOne = mcapPeakOne * (1 + ddAtSignal / 100);
    check('C1 案源回撤读数约 -15.8%（独立算：profitPercent/peakProfitPct 比值）', () => assert.ok(Math.abs(ddAtSignal + 15.82) < 0.1, String(ddAtSignal)));
    check('C2 T440 峰市值口径：案源峰市值 30.99（27~40 档 -25 线）→ -15.8% 不命中；跌到 -25% 才命中（当前市值 26.1 不影响）', () => {
        assert.ok(Math.abs(curMcapOne - 26.1) < 0.2, String(curMcapOne));
        assert.strictEqual(hitAny({ mcapPeakBnb: mcapPeakOne, marketCap: curMcapOne, drawdownFromHighestSinceLastBuy: ddAtSignal }), false);
        assert.strictEqual(hitAny({ mcapPeakBnb: mcapPeakOne, marketCap: curMcapOne, drawdownFromHighestSinceLastBuy: -25 }), true);
    });
    check('C3 反证：同帧回撤仅 -14% → 不命中；回撤 -25% → 命中', () => {
        assert.strictEqual(hitAny({ mcapPeakBnb: mcapPeakOne, marketCap: curMcapOne, drawdownFromHighestSinceLastBuy: -14 }), false);
        assert.strictEqual(hitAny({ mcapPeakBnb: mcapPeakOne, marketCap: curMcapOne, drawdownFromHighestSinceLastBuy: -25 }), true);
    });
    // T440 案源（PQS 0x0a548ac8…7777）：峰市值 16.354998404 / 当前市值 9.944294527 / 自峰回撤 -39.1972%
    // T440 改回峰市值分档（15~27 档 -30）→ 命中；旧续六当前市值口径（<10 档 -45）不命中。
    check('C4 ★案源 PQS：峰市值 16.355（15~27 档 -30 线）∧ 回撤 -39.197% → T440 命中；回撤 -29.9% 不命中（当前市值 9.944 不影响）', () => {
        assert.strictEqual(hitAny({ mcapPeakBnb: 16.354998404, marketCap: 9.944294527, drawdownFromHighestSinceLastBuy: -39.197214934806176 }), true);
        assert.strictEqual(hitAny({ mcapPeakBnb: 16.354998404, marketCap: 9.944294527, drawdownFromHighestSinceLastBuy: -29.9 }), false);
    });
    check('C5 反证：同帧按旧包（v176 当前市值 marketCap=9.944 <10 档 -45 线）不命中（证分档基准切换确有行为差）', () => {
        const legacyCond = UNION.replace(/mcapPeakBnb/g, 'marketCap');
        assert.strictEqual(ev.evaluate(legacyCond, base({ marketCap: 9.944294527, mcapPeakBnb: 16.354998404, drawdownFromHighestSinceLastBuy: -39.197214934806176 })), false);
        assert.strictEqual(ev.evaluate(legacyCond, base({ marketCap: 9.944294527, drawdownFromHighestSinceLastBuy: -45 })), true);
    });
}

console.log('D. 卖出门层签名豁免（famous / smart / machine 三在场门不拦；无签名对照照拦；分档基准 mcapPeakBnb）');
{
    const CFG = norm({ enabled: true, famousHold: {}, smartHold: { enabled: true }, machineHold: { enabled: true }, recoveryHold: {} });
    // 用拆出的单腿（profitLockExitHigh 条件含 mcapPeakBnb + drawdown）作为触发腿——门层按腿条件签名识别
    const leg = { condition: LEGS.find((l) => l.id === 'profitLockExitHigh').condition };
    const noSigLeg = { condition: 'peakProfitPct >= 100 AND fallLegDepthPct >= 5' };
    const F = (o) => Object.assign({
        profitPercent: 135, marketCap: 20, mcapPeakBnb: 20, drawdownFromHighestSinceLastBuy: -31,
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
    check('D1 高三档（峰市值 20）∧ 币龄 60s ≤90s：三在场门证据都成立（famous+smart+machine）→ 全部豁免放行，exempt=profit_lock、hit=false、blocked=false，pass=true', () => {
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
    check('D3 ★突变反证：把条件串里的 mcapPeakBnb 签名键换成未知因子 → 同一帧立刻被 famous_hold 拦（豁免完全由签名驱动）', () => {
        const broken = { condition: leg.condition.replace(/mcapPeakBnb/g, 'unknownMcapFactor') };
        const d = SGL.judgeSellGateLayer(CFG, F(), broken, null, null);
        assert.strictEqual(d.blocked, true);
        assert.strictEqual(d.rule, 'famous_hold');
    });
    check('D4 ★突变反证：条件串只剩一个签名键（删 drawdownFromHighestSinceLastBuy）→ 不豁免，照拦', () => {
        const broken = { condition: leg.condition.replace(/drawdownFromHighestSinceLastBuy/g, 'chg5Pct') };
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
    check('D8 对照：其它做市类型（regular/early/rhythm/organic/high_momentum）仍三在场门全部 profit_lock 豁免、pass=true', () => {
        for (const t of ['market_maker_regular_pit', 'mm_early_confirm', 'market_maker_rhythm_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover']) {
            const d = SGL.judgeSellGateLayer(CFG, F({ boughtByPointType: t }), leg, null, null);
            const rr = rows(d);
            for (const id of ['famous_hold', 'smart_hold', 'machine_hold']) assert.strictEqual(rr[id].exempt, 'profit_lock', `${t} ${id}`);
            assert.strictEqual(d.blocked, false, t);
        }
    });
    check('D9 突变反证：late_pit 若条件不再含 profitLock 签名键 → 照常被 famous_hold 拦（与 D7 同结果，证 D7 由类型例外而非签名驱动）', () => {
        const broken = { condition: leg.condition.replace(/mcapPeakBnb/g, 'unknownMcapFactor') };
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
    check('D12 ★低两档（10~15 与 <10）任何过滤门都不拦：mcapPeakBnb=12@dd-41 / mcapPeakBnb=8@dd-46（币龄 5000s；当前市值 marketCap 刻意给高档 20）→ famous/smart/machine 全豁免 + recovery_hold 也豁免，exempt=profit_lock、pass=true', () => {
        for (const mc of [12, 8]) {
            const d = SGL.judgeSellGateLayer(CFG, F({
                marketCap: 20, mcapPeakBnb: mc, drawdownFromHighestSinceLastBuy: mc < 10 ? -46 : -41, tokenAgeSec: 5000,
                peakProfitPct: 120, currentVsLaunchPct: 30, chg5Pct: 5,
            }), leg, null, null);
            assert.strictEqual(d.blocked, false, `peak=${mc} ` + JSON.stringify(d.gateLayer.rows.map((r) => [r.id, r.hit, r.exempt, r.blocked])));
            assert.strictEqual(d.gateLayer.pass, true);
            const rr = rows(d);
            for (const id of ['famous_hold', 'smart_hold', 'machine_hold', 'recovery_hold']) {
                assert.strictEqual(rr[id].hit, false, `${mc} ${id}`);
                assert.strictEqual(rr[id].exempt, 'profit_lock', `${mc} ${id}`);
                assert.strictEqual(rr[id].blocked, false, `${mc} ${id}`);
            }
        }
    });
    check('D13 ★分档边界 15（按 mcapPeakBnb）：14.99 ∧ age=200 → 低两档→仍全豁免 pass=true；15 ∧ age=200 → 高三档→被 famous_hold 拦；9.99 vs 10 同为低档均豁免', () => {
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
    check('D14 ★突变反证：同一帧仅把 mcapPeakBnb 从低档 12 改为高档 20（age=200，marketCap 相同 20）→ 从全豁免变为被 famous_hold 拦（分档豁免由买入后最高市值决定）', () => {
        const low = SGL.judgeSellGateLayer(CFG, F({ marketCap: 20, mcapPeakBnb: 12, drawdownFromHighestSinceLastBuy: -41, tokenAgeSec: 200 }), leg, null, null);
        assert.strictEqual(low.blocked, false);
        const high = SGL.judgeSellGateLayer(CFG, F({ marketCap: 20, mcapPeakBnb: 20, drawdownFromHighestSinceLastBuy: -31, tokenAgeSec: 200 }), leg, null, null);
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
    check('D16 ★旧包兼容（v176 marketCap+drawdown 条件）：分档豁免读 marketCap（marketCap=12 全豁免；marketCap=30.99 且 age=200 被 famous 拦；mcapPeakBnb 不影响）', () => {
        const legacyLeg = { condition: UNION.replace(/mcapPeakBnb/g, 'marketCap') };
        const low = SGL.judgeSellGateLayer(CFG, F({ marketCap: 12, mcapPeakBnb: 30.99, drawdownFromHighestSinceLastBuy: -41, tokenAgeSec: 200 }), legacyLeg, null, null);
        assert.strictEqual(rows(low).famous_hold.exempt, 'profit_lock');
        assert.strictEqual(low.blocked, false);
        const high = SGL.judgeSellGateLayer(CFG, F({ marketCap: 30.99, mcapPeakBnb: 12, drawdownFromHighestSinceLastBuy: -31, tokenAgeSec: 200 }), legacyLeg, null, null);
        assert.strictEqual(rows(high).famous_hold.exempt, null);
        assert.strictEqual(high.blocked, true);
        assert.strictEqual(high.rule, 'famous_hold');
    });

    // ── P-20261224-1610：late_pit 高三档 profitLockExit ∧ profitPercent <= 0（无利可锁）→ famous/smart 豁免
    //    profit_lock_loss；pp > 0 强制拦截保留；非数 fail-closed；其它类型/腿/门逐位不变 ──
    // 注意：CFG 的 machineHold.enabled=true；age>90 时 machine 无 profitLock 豁免 → 隔离测试把 machine 证据置 0，
    // 另以独立用例证 machine hit 仍拦。
    const LATE_HIGH = (o) => F(Object.assign({
        boughtByPointType: 'market_maker_late_pit', tokenAgeSec: 200, profitPercent: 0, machineNetBuy180: 0,
        fallLegSecAfterEntry: 0, fallLegDepthPctAfterEntry: 0,
    }, o || {}));
    check('D17 ★late_pit 高三档 profitLockExit ∧ pp=0 / −0.01 → famous/smart blocked=false、exempt=profit_lock_loss、hit=false、pass=true；summary 计数与不变式', () => {
        for (const pp of [0, -0.01, -10.43]) {
            const d = SGL.judgeSellGateLayer(CFG, LATE_HIGH({ profitPercent: pp }), leg, null, null);
            const rr = rows(d);
            assert.strictEqual(d.blocked, false, `pp=${pp}`);
            assert.strictEqual(d.gateLayer.pass, true);
            for (const id of ['famous_hold', 'smart_hold']) {
                assert.strictEqual(rr[id].hit, false, `${pp} ${id}`);
                assert.strictEqual(rr[id].blocked, false, `${pp} ${id}`);
                assert.strictEqual(rr[id].exempt, 'profit_lock_loss', `${pp} ${id}`);
            }
            assert.strictEqual(rr.machine_hold.hit, false);
            assert.ok(!rr.recovery_hold.exempt || rr.recovery_hold.exempt !== 'profit_lock_loss');
            assert.strictEqual(d.gateLayer.summary.exempt, 2, `pp=${pp}`);
            assert.strictEqual(d.gateLayer.pass, !d.gateLayer.rows.some((r) => r.blocked));
            assert.strictEqual(d.gateLayer.summary.exempt, d.gateLayer.rows.filter((r) => r.exempt).length);
        }
    });
    check('D18 ★pp=+0.01（仍有利可锁）→ 强制拦截完全保留：famous/smart hit=true、exempt=null、blocked=true、rule=famous_hold', () => {
        const d = SGL.judgeSellGateLayer(CFG, LATE_HIGH({ profitPercent: 0.01 }), leg, null, null);
        const rr = rows(d);
        assert.strictEqual(d.blocked, true);
        assert.strictEqual(d.rule, 'famous_hold');
        assert.strictEqual(rr.famous_hold.hit, true);
        assert.strictEqual(rr.famous_hold.exempt, null);
        assert.strictEqual(rr.famous_hold.blocked, true);
        assert.strictEqual(rr.smart_hold.hit, true);
        assert.strictEqual(rr.smart_hold.exempt, null);
        assert.strictEqual(rr.smart_hold.blocked, true);
    });
    check('D19 ★pp=null / undefined / NaN / 字符串 / ±Infinity → 不豁免 fail-closed（照旧被 famous/smart 拦）', () => {
        for (const pp of [null, undefined, NaN, '0', '-0.01', 'NaN', Infinity, -Infinity]) {
            const f = LATE_HIGH({ profitPercent: pp });
            const d = SGL.judgeSellGateLayer(CFG, f, leg, null, null);
            const rr = rows(d);
            assert.strictEqual(rr.famous_hold.exempt, null, String(pp));
            assert.strictEqual(rr.smart_hold.exempt, null, String(pp));
            assert.notStrictEqual(rr.famous_hold.exempt, 'profit_lock_loss', String(pp));
            // 决定性 all-active policy 下（排除极端值触发既有类型归类 skip 的干扰）：不豁免 → hit 且 blocked
            const dec = SGL.decideSellGateLayer({ cfg: CFG, factors: f, leg, policy: {} });
            assert.strictEqual(dec.pass, false, String(pp));
            assert.strictEqual(dec.rule, 'famous_hold', String(pp));
            assert.strictEqual(dec.rows.find((r) => r.id === 'famous_hold').exempt, null, String(pp));
            assert.strictEqual(dec.rows.find((r) => r.id === 'smart_hold').exempt, null, String(pp));
        }
    });
    check('D20 ★优先级不变：late_pit 低两档 pp≤0 → 仍 profit_lock（T360 续二 逐位不变）；late_pit 高三档 age≤90 pp≤0 → profit_lock_loss（T363 续五 不禁 age）', () => {
        const low = SGL.judgeSellGateLayer(CFG, LATE_HIGH({ profitPercent: -5, mcapPeakBnb: 12, drawdownFromHighestSinceLastBuy: -41, tokenAgeSec: 5000, machineNetBuy180: 0.5 }), leg, null, null);
        assert.strictEqual(low.blocked, false);
        for (const id of ['famous_hold', 'smart_hold', 'machine_hold']) assert.strictEqual(rows(low)[id].exempt, 'profit_lock', `low ${id}`);
        const at60 = SGL.judgeSellGateLayer(CFG, LATE_HIGH({ profitPercent: -5, tokenAgeSec: 60 }), leg, null, null);
        assert.strictEqual(at60.blocked, false);
        assert.strictEqual(rows(at60).famous_hold.exempt, 'profit_lock_loss');
        assert.strictEqual(rows(at60).smart_hold.exempt, 'profit_lock_loss');
    });
    check('D21 ★非 late_pit（regular/early_confirm/rhythm/organic/high_momentum）高三档 pp≤0 逐位不变：age≤90 → profit_lock（非 profit_lock_loss）；age>90 → 照旧被 famous 拦', () => {
        for (const t of ['market_maker_regular_pit', 'mm_early_confirm', 'market_maker_rhythm_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover']) {
            const at60 = SGL.judgeSellGateLayer(CFG, F({ boughtByPointType: t, tokenAgeSec: 60, profitPercent: -5, machineNetBuy180: 0, fallLegSecAfterEntry: 0, fallLegDepthPctAfterEntry: 0 }), leg, null, null);
            assert.strictEqual(at60.blocked, false, `${t} @60`);
            for (const id of ['famous_hold', 'smart_hold']) assert.strictEqual(rows(at60)[id].exempt, 'profit_lock', `${t} ${id}`);
            const at200 = SGL.judgeSellGateLayer(CFG, F({ boughtByPointType: t, tokenAgeSec: 200, profitPercent: -5, machineNetBuy180: 0, fallLegSecAfterEntry: 0, fallLegDepthPctAfterEntry: 0 }), leg, null, null);
            assert.strictEqual(at200.blocked, true, `${t} @200`);
            assert.strictEqual(at200.rule, 'famous_hold', `${t} @200`);
            assert.strictEqual(rows(at200).famous_hold.exempt, null, `${t} @200`);
            assert.notStrictEqual(rows(at200).famous_hold.exempt, 'profit_lock_loss', `${t} @200`);
        }
    });
    check('D22 ★非 profitLock 腿逐位不变（spike / profitTP100 / 断流 / 下跌 / 检测腿）：late_pit ∧ pp=-5 不获 profit_lock_loss，豁免留痕与既有逐位相同', () => {
        const frame = LATE_HIGH({ profitPercent: -5 });
        const frameDown = LATE_HIGH({ profitPercent: -5, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 30 });
        const spike = SGL.judgeSellGateLayer(CFG, frame, { condition: 'chg5Pct >= 30 AND profitPercent >= 20' }, null, null);
        assert.strictEqual(spike.blocked, true);
        assert.strictEqual(spike.rule, 'famous_hold');
        assert.strictEqual(rows(spike).famous_hold.exempt, null);
        assert.strictEqual(rows(spike).smart_hold.exempt, null);
        const tp = SGL.judgeSellGateLayer(CFG, frame, { condition: 'profitPercent >= 100 AND fallLegDepthPctAfterEntry >= 5' }, null, null);
        assert.strictEqual(tp.blocked, true);
        assert.strictEqual(tp.rule, 'famous_hold');
        assert.strictEqual(rows(tp).famous_hold.exempt, null);
        // T257b 下跌腿：既有的 downtrend_confirmed 豁免逐位不变（非 profit_lock_loss）
        const down = SGL.judgeSellGateLayer(CFG, frameDown, { condition: 'fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15 AND profitPercent <= -25' }, null, null);
        assert.strictEqual(rows(down).famous_hold.exempt, 'downtrend_confirmed');
        assert.strictEqual(rows(down).smart_hold.exempt, 'downtrend_confirmed');
        assert.strictEqual(down.blocked, false);
        // 断流腿：无 profitLock 签名 → 照旧被 famous 拦
        const stall = SGL.judgeSellGateLayer(CFG, frame, { condition: 'idleSecSinceLastSubstantialTick >= 55' }, null, null);
        assert.strictEqual(stall.blocked, true);
        assert.strictEqual(stall.rule, 'famous_hold');
        assert.strictEqual(rows(stall).famous_hold.exempt, null);
        // 弱庄检测腿：照旧走通过门，不带 profit_lock_loss
        const det = SGL.judgeSellGateLayer(CFG, F({ boughtByPointType: 'market_maker_late_pit', tokenAgeSec: 200, profitPercent: -5, machineNetBuy180: 0, entryWeakZhuangShape: 1, actTotalBnb30s: 0.1 }), { sellKind: 'detection', passGate: 'weak_zhuang', condition: 'realHoldDuration >= 60' }, null, null);
        assert.strictEqual(rows(det).weak_zhuang.hit, true);
        assert.notStrictEqual(rows(det).famous_hold.exempt, 'profit_lock_loss');
        assert.notStrictEqual(rows(det).smart_hold.exempt, 'profit_lock_loss');
    });
    check('D23 ★其它门判据与留痕零改动：late_pit 高三档 pp=-5 ∧ machine hit 仍拦（rule=machine_hold）；recovery hit 仍拦（rule=recovery_hold）', () => {
        const mach = SGL.judgeSellGateLayer(CFG, LATE_HIGH({ profitPercent: -5, machineNetBuy180: 0.5 }), leg, null, null);
        assert.strictEqual(mach.blocked, true);
        assert.strictEqual(mach.rule, 'machine_hold');
        assert.strictEqual(rows(mach).famous_hold.exempt, 'profit_lock_loss');
        assert.strictEqual(rows(mach).smart_hold.exempt, 'profit_lock_loss');
        assert.strictEqual(rows(mach).machine_hold.hit, true);
        assert.strictEqual(rows(mach).machine_hold.exempt, null);
        assert.strictEqual(rows(mach).machine_hold.blocked, true);
        const rec = SGL.judgeSellGateLayer(CFG, LATE_HIGH({ profitPercent: -5, currentVsLaunchPct: 30, peakProfitPct: 180, chg5Pct: 5 }), leg, null, null);
        assert.strictEqual(rec.blocked, true);
        assert.strictEqual(rec.rule, 'recovery_hold');
        assert.strictEqual(rows(rec).famous_hold.exempt, 'profit_lock_loss');
        assert.strictEqual(rows(rec).smart_hold.exempt, 'profit_lock_loss');
        assert.strictEqual(rows(rec).recovery_hold.hit, true);
        assert.strictEqual(rows(rec).recovery_hold.exempt, null);
        // activity_hold（下跌腿）与 weak_zhuang 通过门零改动
        const act = SGL.judgeSellGateLayer(CFG, F({ boughtByPointType: 'market_maker_late_pit', tokenAgeSec: 200, profitPercent: -1, machineNetBuy180: 0, actTotalBnb30s: 1, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 30 }), { condition: 'fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15 AND profitPercent <= -25' }, null, { '*': { activityHold: { minActBnb30s: 0.49, maxLossPct: 10 } } });
        assert.strictEqual(act.blocked, true);
        assert.strictEqual(act.rule, 'activity_hold');
        assert.strictEqual(rows(act).activity_hold.hit, true);
        assert.strictEqual(rows(act).activity_hold.blocked, true);
        const wz = SGL.judgeSellGateLayer(CFG, F({ boughtByPointType: 'market_maker_late_pit', tokenAgeSec: 200, profitPercent: -5, machineNetBuy180: 0, entryWeakZhuangShape: 0, actTotalBnb30s: 0.1, sinceLastFamousBigBuySec: null, sinceLastFamousAnyBuySec: null, famousCopyWalletCircPct: 0, sinceLastSmartBigBuySec: null, sinceLastSmartAnyBuySec: null, smartCopyWalletCircPct: 0 }), { sellKind: 'detection', passGate: 'weak_zhuang', condition: 'realHoldDuration >= 60' }, null, null);
        assert.strictEqual(wz.blocked, true);
        assert.strictEqual(wz.rule, 'weak_zhuang');
    });
    check('D24 ★豁免码标签登记：SELL_GATE_EXEMPT_LABELS.profit_lock_loss = 高点回撤锁利腿·无利可锁（pp≤0）；既有 profit_lock 标签不变', () => {
        assert.strictEqual(SGL.SELL_GATE_EXEMPT_LABELS.profit_lock_loss, '高点回撤锁利腿·无利可锁（pp≤0）');
        assert.strictEqual(SGL.SELL_GATE_EXEMPT_LABELS.profit_lock, '高点回撤锁利腿（T360）');
    });
    check('D25 ★引擎入口 judgeSellGateLayer（注册表 policy·高市值档）同口径：pp=-5 late_pit 放行且门行 exempt=profit_lock_loss；pp=+5 仍被 famous 拦', () => {
        const f = LATE_HIGH({ profitPercent: -5 });
        const d = SGL.judgeSellGateLayer(CFG, f, leg, null, null);
        assert.strictEqual(d.pointType.type, 'high_cap');
        assert.strictEqual(d.blocked, false);
        assert.strictEqual(d.rule, null);
        assert.strictEqual(rows(d).famous_hold.exempt, 'profit_lock_loss');
        assert.strictEqual(rows(d).smart_hold.exempt, 'profit_lock_loss');
        assert.strictEqual(d.gateLayer.v, 'SG8');
        const up = SGL.judgeSellGateLayer(CFG, LATE_HIGH({ profitPercent: 5 }), leg, null, null);
        assert.strictEqual(up.blocked, true);
        assert.strictEqual(up.rule, 'famous_hold');
    });
}

console.log('E. 离场 kind（T371 起 P30 已删，mm_exit 仅留分类）');
{
    check('E1 classifyExitKind(五腿/union/旧包条件) === mm_exit（mcapPeakBnb 或 marketCap + drawdownFromHighestSinceLastBuy 签名；不含 stall/downtrend/weak_zhuang 签名）', () => {
        for (const l of LEGS) assert.strictEqual(classifyExitKind(l), 'mm_exit', l.id);
        assert.strictEqual(classifyExitKind({ condition: UNION }), 'mm_exit');
        assert.strictEqual(classifyExitKind({ condition: UNION.replace(/mcapPeakBnb/g, 'marketCap') }), 'mm_exit');
    });
    check('E2 classifyExitKind 产物名恰为 mm_exit（签名不依赖 boughtByPointType 字面；五腿条件不含 marketCap/boughtByPointType）', () => {
        for (const l of LEGS) {
            assert.ok(!l.condition.includes('boughtByPointType'), l.id);
            assert.ok(l.condition.includes('mcapPeakBnb') && l.condition.includes('drawdownFromHighestSinceLastBuy'), l.id);
        }
    });
}

console.log('F. 卖腿形状（T440 五档五腿：全清 / 确认窗 1500ms·3tick·上限 60s / priority 0）');
{
    check('F1 五条独立卖腿：id / name / condition / 优先级 0 / cards:all / 确认窗 {1500,3,60000} / 无 byType / 无冷却', () => {
        assert.strictEqual(LEGS.length, 5);
        const exp = [
            ['profitLockExitMega', 'mcapPeakBnb >= 40 AND drawdownFromHighestSinceLastBuy <= -20'],
            ['profitLockExitUltra', 'mcapPeakBnb >= 27 AND mcapPeakBnb < 40 AND drawdownFromHighestSinceLastBuy <= -25'],
            ['profitLockExitHigh', 'mcapPeakBnb >= 15 AND mcapPeakBnb < 27 AND drawdownFromHighestSinceLastBuy <= -30'],
            ['profitLockExitMid', 'mcapPeakBnb >= 10 AND mcapPeakBnb < 15 AND drawdownFromHighestSinceLastBuy <= -40'],
            ['profitLockExitLow', 'mcapPeakBnb < 10 AND drawdownFromHighestSinceLastBuy <= -45'],
        ];
        for (let i = 0; i < 5; i++) {
            const L = LEGS[i];
            assert.strictEqual(L.id, exp[i][0]);
            assert.strictEqual(L.condition, exp[i][1]);
            assert.strictEqual(L.action, 'sell');
            assert.strictEqual(L.cards, 'all');
            assert.strictEqual(L.bypassDebounce, false);
            assert.deepStrictEqual(L.sellDebounce, { debounceMs: 1500, minTicks: 3, maxWaitMs: 60000 });
            assert.strictEqual(L.priority, 0);
            assert.strictEqual(L.cooldownSec, null);
            assert.strictEqual(L.maxExecutions, null);
        }
        assert.ok(Object.isFrozen(LEGS));
    });
    check('F2 去抖配置合规（逐腿 normalizeSellLegDebounce 零 error、非旁路、三键=1500/3/60000、无 byType）', () => {
        for (const L of LEGS) {
            const n = normalizeSellLegDebounce(L);
            assert.strictEqual(n.error, null, L.id);
            assert.strictEqual(n.bypass, false, L.id);
            assert.deepStrictEqual(n.params, { debounceMs: 1500, minTicks: 3, maxWaitMs: 60000 });
            assert.strictEqual(n.byType, null, L.id);
        }
    });
    check('F3 主包同步：5 条 profitLock 腿按顺序在包内（紧接 mmBreakdownExit、先于 premiseFailExit），旧单腿 profitLockExit 已移除，五腿各字段 ≡ PROFIT_LOCK_SELL_LEGS', () => {
        const sell = PACK_DEFINITION.sellLegs;
        const i0 = sell.findIndex((l) => l.id === 'profitLockExitMega');
        assert.ok(i0 > 0);
        assert.deepStrictEqual(sell.slice(i0, i0 + 5).map((l) => l.id), LEGS.map((l) => l.id));
        assert.strictEqual(sell.findIndex((l) => l.id === 'profitLockExit'), -1);
        for (let k = 0; k < 5; k++) {
            assert.strictEqual(sell[i0 + k].condition, LEGS[k].condition);
            assert.strictEqual(sell[i0 + k].priority, 0);
        }
    });
}

console.log(`\n${failed === 0 ? '✅' : '❌'} _test_profit_lock_exit：通过 ${passed} / 失败 ${failed}`);
process.exit(failed === 0 ? 0 : 1);
