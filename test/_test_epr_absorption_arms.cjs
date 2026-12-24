#!/usr/bin/env node
'use strict';
/**
 * P-20261223-0157-epr-absorption-combo 单测（零 DB 零网络）：
 *   epr_absorption（active:false）policy armed allow-only 三臂（fall_stale + max_block_buy_wallets_low + mcap_from_peak_high）
 *   epr_abs_max_block_buy_wallets_low（finite maxBlockBuyWallets <= 5 拒；0 有证据零值被拒；null/缺键/非有限 fail-open）
 *   epr_abs_mcap_from_peak_high（finite mcapFromPeakPct >= 40 拒；0 创新高放行；null/缺键/非有限 fail-open）
 * 覆盖：
 *   A. 注册表：PT322/FP178/SPT8/27 类型/顺序不变/active:false/label 不变/policy 三臂/assertPointTypesValid
 *   B. trigger 不变：14 纯 AND/0 OR；两层同文（注册表 === P30 === 导出常量）；P30/P33 不变；age 区间不变
 *   C. FP 臂：两新臂边界、0/缺键值语义、null/缺键/非有限 fail-open；注册全链（GATE_ARM_CODES 顶部/ACTIVATION_ONLY/类别/门行 107/前端 mirror）
 *   D. armed 门行为：allow-only 不继承 EPR 5 臂；其它类型不激活；门行三元组；blocked-but-executed=0；链序 fall_stale 先
 *   E. 主包 parity：PACK_DEFINITION 22 买/40 卖、前 20 买腿与 40 卖腿不变、validatePack/validateLegs、主包零改
 *   F. 短名/模板不变/UI 镜像
 *
 * 用法：node test/_test_epr_absorption_arms.cjs
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const SPTR = require(path.join(ROOT, 'src', 'market-analysis', 'sell-point-type-router.js'));
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const MM = require(path.join(ROOT, 'src', 'market-analysis', 'market-maker-types.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src', 'strategies', 'ConditionEvaluator.js'));
const { PACK_DEFINITION, ENTRY_NAME } = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));
const { validatePack, validateLegs } = require(path.join(ROOT, 'src', 'web', 'services', 'StrategyLibraryService.js'));

const ID = 'epr_absorption';
const ARM_FALL = 'epr_abs_fall_stale';
const ARM = 'epr_abs_max_block_buy_wallets_low';
const ARM_PEAK = 'epr_abs_mcap_from_peak_high';
const LABEL = '首波后回落站住·卖后有承接（卖主释放后承接帧入场：EPR 结构+连续卖主块+块成交额+卖占比≤70+无小额捆绑砸盘）';
const COND = 'tokenAgeSec >= 45 AND tokenAgeSec <= 1200 AND athVsFloorPct >= 100 AND maxDrawdownFromPeakPct >= 25 AND maxDrawdownFromPeakPct <= 60 AND mcapFromPeakPct >= 20 AND postPeakLowAgeSec >= 15 AND reboundFromPostPeakLowPct >= 2 AND upLegNetBnb >= 6 AND waveBuyerStillLongPct >= 65 AND sellStreakBlocks >= 1 AND curBlockTotalBnb >= 0.3 AND curBlockSellSharePct <= 70 AND curBlockSellBundleDump == 0';
const POLICY = {
    factorCheckArms: 'skip',
    factorCheckArmActivate: [ARM_FALL, ARM, ARM_PEAK],
    actFront: 'pass',
    cheatCheck: 'skip',
    buyPoint: 'stuffingOnly',
};
const GOOD = {
    tokenAgeSec: 45, athVsFloorPct: 100, maxDrawdownFromPeakPct: 25, mcapFromPeakPct: 20,
    postPeakLowAgeSec: 15, reboundFromPostPeakLowPct: 2, upLegNetBnb: 6,
    waveBuyerStillLongPct: 65, sellStreakBlocks: 1, curBlockTotalBnb: 0.3,
    curBlockSellSharePct: 70, curBlockSellBundleDump: 0,
};

let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; console.log('  ✓', name); }
    catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const ce = new ConditionEvaluator();
const typeOf = (id) => R.POINT_TYPES.find((t) => t.id === id);
const T = typeOf(ID);
const cleanSnap = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: { activity: { nearTail10BuyN: 3 } }, cheatDerived: {} });
const engineOpts = (policy, tf) => {
    const a = GL.resolveGateActivation(policy);
    return { ...(a.fp === 'skip' && a.fpActiveArms.length ? { armAllow: a.fpActiveArms } : {}), trendFactors: tf, pruneInactiveArms: true };
};
const viaPolicy = (tf) => FP.evaluateFactorPreBuy(cleanSnap(), engineOpts(POLICY, tf));
const rowOf = (r, id) => { const g = r.gates.find((x) => x.id === id); assert.ok(g, `缺门行 ${id}`); return g; };
const triple = (r, id) => { const g = rowOf(r, id); return [g.hit, g.activated, g.blocked]; };

// ─────────── A. 注册表 ───────────
console.log('A. 注册表');
check('A1 PT322 / FP178 / SPT8；类型数 27；顺序不变（HHR(22)→epr_absorption(23)→EPR(24)→void(25)→normal(26)）', () => {
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
    assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
    assert.strictEqual(R.POINT_TYPES.length, 29);
    const ids = R.POINT_TYPES.map((t) => t.id);
    assert.strictEqual(ids.indexOf(ID), 25);
    assert.strictEqual(ids[23], 'quiet_hold_low_turnover');
    assert.strictEqual(ids[24], 'high_hold_retail');
    assert.strictEqual(ids[26], 'early_pullback_hold_refined');
    assert.strictEqual(ids[27], 'early_sell_absorption_rebound');
    assert.strictEqual(ids[28], 'normal');
    assert.strictEqual(ids[ids.indexOf('high_hold_retail') + 1], ID);
    assert.strictEqual(ids[ids.indexOf(ID) + 1], 'early_pullback_hold_refined');
    assert.strictEqual(new Set(ids).size, 29);
});
check('A2 active:true（落定上线）/ label 不变 / policy armed 三臂（fall_stale → max_block → mcap_from_peak）/ 无 exempt·tpa·premise / 不入 MM 清单', () => {
    assert.ok(T, '注册表缺 epr_absorption');
    assert.strictEqual(T.active, true);
    assert.strictEqual(T.label, LABEL);
    assert.deepStrictEqual(T.policy, POLICY);
    assert.deepStrictEqual(T.policy.factorCheckArmActivate, [ARM_FALL, ARM, ARM_PEAK]);
    assert.ok(!Object.prototype.hasOwnProperty.call(T, 'premise'), '不得带 premise');
    assert.ok(!Object.prototype.hasOwnProperty.call(T.policy, 'factorCheckArmExempt'));
    assert.ok(!Object.prototype.hasOwnProperty.call(T.policy, 'tpaCheck'));
    assert.ok(!MM.isMarketMakerBuyType(ID));
    assert.ok(!FA.SLAM_NO_COVER_TYPES.includes(ID));
    assert.strictEqual(R.effectivePointTypeActive(null)[ID], true);
});
check('A3 assertPointTypesValid 通过；condition 校验通过；resolveGateActivation armed → fpActiveArms=[fall_stale, wallets, peak]', () => {
    const keys = new FA({}).getFactorKeys();
    assert.doesNotThrow(() => R.assertPointTypesValid(keys));
    assert.strictEqual(ce.validateCondition(ce.parseCondition(T.condition), keys).valid, true, ID);
    const act = GL.resolveGateActivation(T.policy);
    assert.strictEqual(act.fp, 'skip');
    assert.deepStrictEqual(act.fpActiveArms, [ARM_FALL, ARM, ARM_PEAK]);
    assert.strictEqual(act.af, 'pass');
    assert.strictEqual(act.cheat, 'skip');
    assert.strictEqual(act.bp, 'stuffingOnly');
    assert.strictEqual(GL.gateUsage(act).fp, true);
    assert.strictEqual(GL.gateUsage(act).bp, true);
});
check('A4 两新臂仅 policy.factorCheckArmActivate 项：可单独开关/拆除；trigger 不变；两臂 atomic 单因子单阈值', () => {
    assert.strictEqual(T.condition, COND);
    assert.strictEqual(R.EPR_ABSORPTION_CONDITION, COND);
    for (const arm of [ARM_FALL, ARM, ARM_PEAK]) {
        const sub = { ...T.policy, factorCheckArmActivate: T.policy.factorCheckArmActivate.filter((a) => a !== arm) };
        const act = GL.resolveGateActivation(sub);
        assert.deepStrictEqual(act.fpActiveArms, [ARM_FALL, ARM, ARM_PEAK].filter((a) => a !== arm));
        const tf = { fallLegSec: 9, maxBlockBuyWallets: 5, mcapFromPeakPct: 40 };
        const r = FP.evaluateFactorPreBuy(cleanSnap(), { armAllow: act.fpActiveArms, trendFactors: tf, pruneInactiveArms: true });
        assert.strictEqual(r.pass, false);
        assert.ok(!r.gates.some((g) => g.id === arm), `removed=${arm}`);
    }
    for (const arm of [ARM, ARM_PEAK]) {
        const r = FP.evaluateFactorPreBuy(cleanSnap(), { armAllow: [arm], trendFactors: { fallLegSec: 9, maxBlockBuyWallets: 5, mcapFromPeakPct: 40 }, pruneInactiveArms: true });
        assert.strictEqual(r.pass, false);
        assert.strictEqual(r.reason, arm);
        assert.deepStrictEqual(r.arms, [arm]);
    }
    const fsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
    assert.ok(/function armEprAbsMaxBlockBuyWalletsLow\(tf\) \{\s*[\s\S]*?return \{ hit: has && v <= EPR_ABS_MAX_BLOCK_BUY_WALLETS_MAX/.test(fsrc));
    assert.ok(/function armEprAbsMcapFromPeakHigh\(tf\) \{\s*[\s\S]*?return \{ hit: has && v >= EPR_ABS_MCAP_FROM_PEAK_HIGH_MIN_PCT/.test(fsrc));
});

// ─────────── B. condition 不变 ───────────
console.log('B. condition 两层同文');
check('B1 14 纯 AND/0 OR；常量≡注册表 condition；upLegNetBnb >= 6 等 14 子句逐字不变', () => {
    assert.strictEqual(T.condition, COND);
    assert.strictEqual(R.EPR_ABSORPTION_CONDITION, COND);
    assert.strictEqual(T.condition.split(' AND ').length, 14);
    assert.ok(!/\bOR\b/.test(T.condition));
    assert.ok(COND.includes('upLegNetBnb >= 6'));
    assert.ok(!COND.includes('buyTickBnb'));
    assert.ok(!COND.includes('anchorTickIsBuy'));
    assert.ok(!COND.includes('maxBlockBuyWallets'));
    assert.ok(!COND.includes('fallLegSec'));
    assert.ok(!/mcapFromPeakPct\s*>=\s*40/.test(COND));
    assert.strictEqual(ce.evaluate(COND, { ...GOOD, maxBlockBuyWallets: 0, mcapFromPeakPct: 40 }), true);
});
check('B2 两层同文：注册表 condition ≡ PACK_DEFINITION P30 leg.condition 逐字 ≡ 导出常量', () => {
    const p30 = PACK_DEFINITION.buyLegs.find((l) => l.pointType === ID);
    assert.ok(p30, '缺 P30');
    assert.strictEqual(p30.condition, T.condition);
    assert.strictEqual(p30.condition, R.EPR_ABSORPTION_CONDITION);
});
check('B3 真值表：全满足/恰线 true；各边界越界 false；缺键/null fail-closed（trigger 零改动）', () => {
    assert.strictEqual(ce.evaluate(COND, GOOD), true);
    const cases = [
        [{ tokenAgeSec: 44.99 }, false], [{ tokenAgeSec: 1200 }, true], [{ tokenAgeSec: 1200.01 }, false],
        [{ athVsFloorPct: 99.99 }, false],
        [{ maxDrawdownFromPeakPct: 24.99 }, false], [{ maxDrawdownFromPeakPct: 60 }, true], [{ maxDrawdownFromPeakPct: 60.01 }, false],
        [{ mcapFromPeakPct: 19.99 }, false],
        [{ postPeakLowAgeSec: 14.99 }, false],
        [{ reboundFromPostPeakLowPct: 1.99 }, false],
        [{ upLegNetBnb: 5.99 }, false], [{ upLegNetBnb: 6 }, true],
        [{ waveBuyerStillLongPct: 64.99 }, false],
        [{ sellStreakBlocks: 0 }, false], [{ sellStreakBlocks: 1 }, true],
        [{ curBlockTotalBnb: 0.2999 }, false], [{ curBlockTotalBnb: 0.3 }, true],
        [{ curBlockSellSharePct: 70 }, true], [{ curBlockSellSharePct: 70.01 }, false],
        [{ curBlockSellBundleDump: 1 }, false], [{ curBlockSellBundleDump: null }, false],
    ];
    for (const [ov, want] of cases) assert.strictEqual(ce.evaluate(COND, { ...GOOD, ...ov }), want, JSON.stringify(ov));
    for (const k of Object.keys(GOOD)) {
        const f = { ...GOOD }; delete f[k];
        assert.strictEqual(ce.evaluate(COND, f), false, `缺键 ${k} 须 false`);
        assert.strictEqual(ce.evaluate(COND, { ...GOOD, [k]: null }), false, `null ${k} 须 false`);
    }
});

// ─────────── C. FP 臂 ───────────
console.log('C. FP 显式激活臂');
check('C1 常量单一来源：阈值 6 / 40；臂函数导出；FA 键 maxBlockBuyWallets/mcapFromPeakPct 已在册（零新键）', () => {
    assert.strictEqual(FP.EPR_ABS_MAX_BLOCK_BUY_WALLETS_MAX, 5);
    assert.strictEqual(FP.EPR_ABS_MCAP_FROM_PEAK_HIGH_MIN_PCT, 40);
    assert.strictEqual(typeof FP.armEprAbsMaxBlockBuyWalletsLow, 'function');
    assert.strictEqual(typeof FP.armEprAbsMcapFromPeakHigh, 'function');
    assert.ok(new FA({}).getFactorKeys().has('mcapFromPeakPct'), 'mcapFromPeakPct 须为既有 FA 键');
    assert.ok(new FA({}).getFactorKeys().has('maxBlockBuyWallets'), 'maxBlockBuyWallets 须为既有 FA 键');
});
check('C2 maxBlockBuyWallets 边界：5/4.99/0 → hit；5.01/6/100 → 不 hit；null·缺键·NaN·Infinity·string fail-open', () => {
    const f = (tf) => FP.armEprAbsMaxBlockBuyWalletsLow(tf);
    assert.deepStrictEqual(f({ maxBlockBuyWallets: 5 }), { hit: true, maxBlockBuyWallets: 5 });
    assert.deepStrictEqual(f({ maxBlockBuyWallets: 4.99 }), { hit: true, maxBlockBuyWallets: 4.99 });
    assert.deepStrictEqual(f({ maxBlockBuyWallets: 0 }), { hit: true, maxBlockBuyWallets: 0 });
    assert.deepStrictEqual(f({ maxBlockBuyWallets: 5.01 }), { hit: false, maxBlockBuyWallets: 5.01 });
    assert.strictEqual(f({ maxBlockBuyWallets: 6 }).hit, false);
    assert.strictEqual(f({ maxBlockBuyWallets: 100 }).hit, false);
    for (const tf of [{ maxBlockBuyWallets: null }, {}, { maxBlockBuyWallets: NaN }, { maxBlockBuyWallets: Infinity }, { maxBlockBuyWallets: -Infinity }, { maxBlockBuyWallets: '6' }, { maxBlockBuyWallets: '0' }, null]) {
        const r = f(tf);
        assert.strictEqual(r.hit, false, `fail-open: ${JSON.stringify(tf)}`);
        assert.strictEqual(r.maxBlockBuyWallets, null, `值如实 null: ${JSON.stringify(tf)}`);
    }
});
check('C3 0 有证据零值语义：0 → hit=false？否——0 被拒（hit=true, value 0），与缺键 null fail-open 明确区分', () => {
    const z = FP.armEprAbsMaxBlockBuyWalletsLow({ maxBlockBuyWallets: 0 });
    const m = FP.armEprAbsMaxBlockBuyWalletsLow({});
    assert.deepStrictEqual([z.hit, z.maxBlockBuyWallets], [true, 0]);
    assert.deepStrictEqual([m.hit, m.maxBlockBuyWallets], [false, null]);
    assert.notStrictEqual(z.hit, m.hit);
});
check('C3b mcapFromPeakPct 边界：39.99 false / 40 true / 40.01 true / 0 false（创新高有证据零值放行）/ null·缺键·NaN·Infinity·string fail-open', () => {
    const f = (tf) => FP.armEprAbsMcapFromPeakHigh(tf);
    assert.deepStrictEqual(f({ mcapFromPeakPct: 39.99 }), { hit: false, mcapFromPeakPct: 39.99 });
    assert.deepStrictEqual(f({ mcapFromPeakPct: 40 }), { hit: true, mcapFromPeakPct: 40 });
    assert.strictEqual(f({ mcapFromPeakPct: 40.01 }).hit, true);
    assert.strictEqual(f({ mcapFromPeakPct: 0 }).hit, false);
    for (const tf of [{ mcapFromPeakPct: null }, {}, { mcapFromPeakPct: NaN }, { mcapFromPeakPct: Infinity }, { mcapFromPeakPct: -Infinity }, { mcapFromPeakPct: '40' }, { mcapFromPeakPct: '0' }, null]) {
        const r = f(tf);
        assert.strictEqual(r.hit, false, `peak fail-open: ${JSON.stringify(tf)}`);
        assert.strictEqual(r.mcapFromPeakPct, null);
    }
});
check('C4 注册全链：GATE_ARM_CODES 首位 wallets / 次位 peak / 三位 fall 单码 / ACTIVATION_ONLY 同位 / 类别 participation·entry·entry / 键数 107·105', () => {
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_PEAK], [ARM_PEAK]);
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_FALL], [ARM_FALL]);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[0], 'mm_early_launch_bundle_cluster_dom');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[2], 'quiet_hold_mcap_low');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[3], 'quiet_hold_top2_concentrated');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[4], 'hhr_weak_rebound_low');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[5], 'organic_max_block_buy_wallets_low');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[6], 'hhr_price_vs_mean180_low');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[7], 'hmct_holders_ex_dust_low');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[13], ARM);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[14], ARM_PEAK);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[15], ARM_FALL);
    assert.deepStrictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(0, 12), ['mm_early_launch_bundle_cluster_dom', 'quiet_hold_post_bigbuy_churn_high', 'quiet_hold_mcap_low', 'quiet_hold_top2_concentrated', 'hhr_weak_rebound_low', 'organic_max_block_buy_wallets_low', 'hhr_price_vs_mean180_low', 'hmct_holders_ex_dust_low', 'organic_dev_selfbuy_high', 'confirm_age_stale', 'epr_rebound_chase_5s_high', 'mm_late_shape_broken']);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 120);
    assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 118);
    assert.strictEqual(FP.factorGateCategory(ARM), 'participation');
    assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
    assert.strictEqual(FP.factorGateCategory(ARM_PEAK), 'entry');
    assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM_PEAK], 'entry');
    assert.strictEqual(FP.factorGateCategory(ARM_FALL), 'entry');
    assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM_FALL], 'entry');
});
check('C5 门行形状：107 行；id/label/value(string)/line/hit/category；未传 trendFactors hit=false value 占位', () => {
    const r = FP.evaluateFactorPreBuy(cleanSnap());
    assert.strictEqual(r.gates.length, 120);
    const gp = rowOf(r, ARM_PEAK);
    assert.strictEqual(typeof gp.value, 'string');
    assert.strictEqual(typeof gp.line, 'string');
    assert.strictEqual(gp.hit, false);
    assert.strictEqual(gp.label, '回踩承接买点帧门·距峰值回撤过深');
    assert.ok(gp.line.includes('mcapFromPeakPct >= 40'));
    assert.strictEqual(gp.category, 'entry');
    const g = rowOf(r, ARM);
    assert.strictEqual(typeof g.value, 'string');
    assert.strictEqual(typeof g.line, 'string');
    assert.strictEqual(g.hit, false);
    assert.strictEqual(g.label, '回踩承接买点帧门·单块买方广度不足');
    assert.ok(g.line.includes('maxBlockBuyWallets <= 5'));
    assert.strictEqual(g.category, 'participation');
    const r6 = FP.evaluateFactorPreBuy(cleanSnap(), { trendFactors: { maxBlockBuyWallets: 5 } });
    assert.strictEqual(rowOf(r6, ARM).hit, true);
    assert.ok(rowOf(r6, ARM).value.includes('5'));
    const r0 = FP.evaluateFactorPreBuy(cleanSnap(), { trendFactors: { maxBlockBuyWallets: 0 } });
    assert.strictEqual(rowOf(r0, ARM).hit, true);
    assert.ok(rowOf(r0, ARM).value.includes('0'));
    const r7 = FP.evaluateFactorPreBuy(cleanSnap(), { trendFactors: { maxBlockBuyWallets: 6 } });
    assert.strictEqual(rowOf(r7, ARM).hit, false);
    const rp = FP.evaluateFactorPreBuy(cleanSnap(), { trendFactors: { mcapFromPeakPct: 40 } });
    assert.strictEqual(rowOf(rp, ARM_PEAK).hit, true);
    assert.ok(rowOf(rp, ARM_PEAK).value.includes('40'));
    const rp0 = FP.evaluateFactorPreBuy(cleanSnap(), { trendFactors: { mcapFromPeakPct: 0 } });
    assert.strictEqual(rowOf(rp0, ARM_PEAK).hit, false);
});
check('C6 信号页类别镜像与后端逐键一致（含新臂）', () => {
    const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
    const m = js.match(/\/\* FACTOR_GATE_CATEGORY_BY_ID:BEGIN \*\/([\s\S]*?)\/\* FACTOR_GATE_CATEGORY_BY_ID:END \*\//);
    assert.ok(m, '缺 mirror block');
    const expr = m[1].slice(m[1].indexOf('=') + 1).trim().replace(/;$/, '');
    const jsMap = Function(`"use strict"; return (${expr});`)();
    assert.deepStrictEqual(jsMap, { ...FP.FACTOR_GATE_CATEGORY_BY_ID });
    assert.strictEqual(jsMap[ARM], 'participation');
    assert.strictEqual(jsMap[ARM_PEAK], 'entry');
});
check('C7 源码锁：FP178/PT322 版本注记 + 两臂函数/门行/onlyHits 接线 + 导出', () => {
    const fsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
    const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
    assert.ok(/FP175=2026-12-23 loop-20261223-0157Z-sellpoint-crossarm（P-20261223-0157-epr-absorption-combo）/.test(fsrc));
    assert.ok(/PT322=2026-12-23 loop-20261223-0157Z-sellpoint-crossarm（P-20261223-0157-epr-absorption-combo）/.test(rsrc));
    assert.ok(fsrc.includes('function armEprAbsMaxBlockBuyWalletsLow(tf)'));
    assert.ok(fsrc.includes('function armEprAbsMcapFromPeakHigh(tf)'));
    assert.ok(fsrc.includes("const EPR_ABS_MAX_BLOCK_BUY_WALLETS_MAX = 5;"));
    assert.ok(fsrc.includes("const EPR_ABS_MCAP_FROM_PEAK_HIGH_MIN_PCT = 40;"));
    assert.ok(fsrc.includes("id: 'epr_abs_max_block_buy_wallets_low'"));
    assert.ok(fsrc.includes("id: 'epr_abs_mcap_from_peak_high'"));
    assert.ok(fsrc.includes("evalArm('epr_abs_max_block_buy_wallets_low'"));
    assert.ok(fsrc.includes("evalArm('epr_abs_mcap_from_peak_high'"));
    assert.ok(fsrc.includes("if (eprAbsMaxBlockBuyWalletsLowCode.length) onlyHits.push(...eprAbsMaxBlockBuyWalletsLowCode);"));
    assert.ok(fsrc.includes("if (eprAbsMcapFromPeakHighCode.length) onlyHits.push(...eprAbsMcapFromPeakHighCode);"));
    assert.ok(fsrc.includes('EPR_ABS_MAX_BLOCK_BUY_WALLETS_MAX, armEprAbsMaxBlockBuyWalletsLow,'));
    assert.ok(fsrc.includes('EPR_ABS_MCAP_FROM_PEAK_HIGH_MIN_PCT, armEprAbsMcapFromPeakHigh,'));
    assert.ok(rsrc.includes("factorCheckArmActivate: ['epr_abs_fall_stale', 'epr_abs_max_block_buy_wallets_low', 'epr_abs_mcap_from_peak_high']"));
});

// ─────────── D. armed 门行为 ───────────
console.log('D. armed 门行为（allow-only / 三元组 / 不继承 EPR）');
check('D1 maxBlockBuyWallets<=5 命中拒（含 0）；5.01/6/null/缺键放；mcapFromPeakPct>=40 拒、39.99/0/null 放；门行三元组全真', () => {
    const hit = viaPolicy({ maxBlockBuyWallets: 5 });
    assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
    assert.deepStrictEqual(triple(hit, ARM), [true, true, true]);
    assert.strictEqual(hit.pass, !hit.gates.some((g) => g.blocked));
    for (const v of [4.99, 0]) {
        const r = viaPolicy({ maxBlockBuyWallets: v });
        assert.strictEqual(r.pass, false, String(v));
        assert.strictEqual(r.reason, ARM);
        assert.deepStrictEqual(triple(r, ARM), [true, true, true]);
    }
    for (const tf of [{ maxBlockBuyWallets: 5.01 }, { maxBlockBuyWallets: 6 }, { maxBlockBuyWallets: null }, {}]) {
        const r = viaPolicy(tf);
        assert.strictEqual(r.pass, true, JSON.stringify(tf));
        assert.strictEqual(r.reason, null);
        assert.deepStrictEqual(r.arms, []);
    }
    for (const v of [40, 40.01, 60]) {
        const r = viaPolicy({ mcapFromPeakPct: v });
        assert.strictEqual(r.pass, false, String(v));
        assert.strictEqual(r.reason, ARM_PEAK);
        assert.deepStrictEqual(triple(r, ARM_PEAK), [true, true, true]);
    }
    for (const tf of [{ mcapFromPeakPct: 39.99 }, { mcapFromPeakPct: 0 }, { mcapFromPeakPct: null }, {}]) {
        const r = viaPolicy(tf);
        assert.strictEqual(r.pass, true, JSON.stringify(tf));
        assert.strictEqual(r.reason, null);
        assert.deepStrictEqual(r.arms, []);
    }
});
check('D2 allow-only：无 armAllow 时两新臂不激活（原始 hit 展示不拦）；仅 epr_absorption policy 激活', () => {
    const raw = FP.evaluateFactorPreBuy(cleanSnap(), { trendFactors: { maxBlockBuyWallets: 5, mcapFromPeakPct: 45 } });
    assert.strictEqual(raw.pass, true);
    assert.deepStrictEqual(triple(raw, ARM), [true, false, false]);
    assert.deepStrictEqual(triple(raw, ARM_PEAK), [true, false, false]);
    for (const arm of [ARM, ARM_PEAK]) {
        const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).some((c) => c === arm)).map((t) => t.id);
        assert.deepStrictEqual(on, [ID]);
    }
});
check('D3 armed allow-only 不继承 EPR 5 臂：EPR 5 臂在 epr_absorption policy 下不激活不拦；fall_stale 仍生效', () => {
    const r = viaPolicy({ gmgnUserPct: 80, maxBlockBuyWallets: 9, mcapFromPeakPct: 10 });
    assert.strictEqual(r.pass, true, 'EPR 5 臂不得继承激活');
    assert.ok(!r.gates.some((g) => g.id === 'epr_gmgn_crowd_high'), 'prune 后 EPR 臂不出行');
    const epr = typeOf('early_pullback_hold_refined');
    for (const c of epr.policy.factorCheckArmActivate) assert.ok(!POLICY.factorCheckArmActivate.includes(c));
    const eprVia = FP.evaluateFactorPreBuy(cleanSnap(), { armAllow: epr.policy.factorCheckArmActivate, trendFactors: { maxBlockBuyWallets: 5, mcapFromPeakPct: 50 }, pruneInactiveArms: true });
    assert.strictEqual(eprVia.pass, true);
    assert.ok(!eprVia.gates.some((g) => g.id === ARM));
    assert.ok(!eprVia.gates.some((g) => g.id === ARM_PEAK));
    const fs = viaPolicy({ fallLegSec: 9 });
    assert.deepStrictEqual([fs.pass, fs.reason, fs.arms], [false, ARM_FALL, [ARM_FALL]]);
});
check('D4 链序：三臂同中 → reason 取 policy 序首（fall_stale）arms=[fall, wallets, peak]；仅单臂中 → reason 本臂', () => {
    const all = viaPolicy({ fallLegSec: 9, maxBlockBuyWallets: 5, mcapFromPeakPct: 40 });
    assert.strictEqual(all.pass, false);
    assert.strictEqual(all.reason, ARM_FALL);
    assert.deepStrictEqual(all.arms, [ARM_FALL, ARM, ARM_PEAK]);
    assert.deepStrictEqual(triple(all, ARM_FALL), [true, true, true]);
    assert.deepStrictEqual(triple(all, ARM), [true, true, true]);
    assert.deepStrictEqual(triple(all, ARM_PEAK), [true, true, true]);
    assert.strictEqual(all.pass, !all.gates.some((g) => g.blocked));
    const only = viaPolicy({ fallLegSec: 0, maxBlockBuyWallets: 5 });
    assert.deepStrictEqual([only.pass, only.reason, only.arms], [false, ARM, [ARM]]);
    const onlyP = viaPolicy({ fallLegSec: 0, maxBlockBuyWallets: 6, mcapFromPeakPct: 40 });
    assert.deepStrictEqual([onlyP.pass, onlyP.reason, onlyP.arms], [false, ARM_PEAK, [ARM_PEAK]]);
});
check('D5 blocked-but-executed=0 不变量（全帧扫描：pass === !blocked-any；blocked ⇒ hit ∧ activated）', () => {
    const frames = [
        { maxBlockBuyWallets: 0 }, { maxBlockBuyWallets: 5 }, { maxBlockBuyWallets: 5 },
        { maxBlockBuyWallets: 5.01 }, { maxBlockBuyWallets: 5 }, { maxBlockBuyWallets: null },
        { mcapFromPeakPct: 0 }, { mcapFromPeakPct: 39.99 }, { mcapFromPeakPct: 40 }, { mcapFromPeakPct: 40.01 },
        { maxBlockBuyWallets: 5, fallLegSec: 9, mcapFromPeakPct: 40 }, { maxBlockBuyWallets: 5, fallLegSec: 0 }, {},
    ];
    let blockedSeen = 0;
    for (const tf of frames) {
        const r = viaPolicy(tf);
        assert.strictEqual(r.pass, !r.gates.some((g) => g.blocked), JSON.stringify(tf));
        for (const g of r.gates) {
            if (g.blocked) {
                blockedSeen++;
                assert.strictEqual(g.hit, true);
                assert.strictEqual(g.activated, true);
                assert.strictEqual(r.pass, false);
            }
        }
    }
    assert.ok(blockedSeen >= 6, `应观测 blocked 帧，实得 ${blockedSeen}`);
});

// ─────────── E. 主包 parity ───────────
console.log('E. 主包 parity（PACK_DEFINITION）');
check('E1 PACK_DEFINITION：22 买/40 卖；优先级序不变，末位仍 P30；sellLegs 40 不变；modules 不变；validatePack/validateLegs 过', () => {
    assert.strictEqual(ENTRY_NAME, 'trading-standard-v1');
    assert.strictEqual(PACK_DEFINITION.buyLegs.length, 22);
    assert.strictEqual(PACK_DEFINITION.sellLegs.length, 40);
    assert.deepStrictEqual(PACK_DEFINITION.buyLegs.map((l) => l.priority), [20, 22, 23, 26, 27, 29, 31, 32, 21, 24, 25, 33, 34, 28, 35, 36, 37, 38, 39, 40, 30, 41]);
    assert.strictEqual(PACK_DEFINITION.buyLegs[20].pointType, ID);
    assert.deepStrictEqual(PACK_DEFINITION.modules, { factorCheck: 'v1', cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2', pointType: 'v1' });
    assert.strictEqual(validatePack(PACK_DEFINITION).valid, true, JSON.stringify(validatePack(PACK_DEFINITION).errors));
    assert.strictEqual(validateLegs('buy', PACK_DEFINITION.buyLegs).valid, true, JSON.stringify(validateLegs('buy', PACK_DEFINITION.buyLegs).errors));
    assert.strictEqual(validateLegs('sell', PACK_DEFINITION.sellLegs).valid, true);
    const keys = new FA({}).getFactorKeys();
    for (const leg of PACK_DEFINITION.buyLegs) {
        assert.strictEqual(ce.validateCondition(ce.parseCondition(leg.condition), keys).valid, true, `P${leg.priority}/${leg.pointType}`);
    }
});
check('E2 P30 字段：priority30 / first / cards4 / maxExec null / signalGate≡P33 / 无 premise；priority 30 < P33；前 20 买腿/40 卖腿未污染', () => {
    const p30 = PACK_DEFINITION.buyLegs.find((l) => l.pointType === ID);
    const p33 = PACK_DEFINITION.buyLegs.find((l) => l.pointType === 'early_pullback_hold_refined' && l.buyPhase === 'first');
    assert.ok(p30 && p33);
    assert.strictEqual(p30.action, 'buy');
    assert.strictEqual(p30.priority, 30);
    assert.strictEqual(p30.pointType, ID);
    assert.strictEqual(p30.buyPhase, 'first');
    assert.strictEqual(p30.cards, 4);
    assert.strictEqual(p30.maxExecutions, null);
    assert.deepStrictEqual(p30.signalGate, p33.signalGate);
    assert.deepStrictEqual(p30.signalGate, { maxTriggers: 3, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 30 });
    assert.ok(!Object.prototype.hasOwnProperty.call(p30, 'premise'));
    assert.strictEqual(p30.priority < p33.priority, true);
    for (const leg of PACK_DEFINITION.buyLegs.slice(0, 20)) assert.ok(leg.pointType !== ID);
    assert.ok(PACK_DEFINITION.sellLegs.every((l) => !(l.condition || '').includes(ID)));
});
check('E3 age 子句与 EPR 逐字同区间 [45,1200]（preFilter 并集不变）；10 子句顺序 EPR 不变', () => {
    const rEpr = ConditionEvaluator.extractBuyRangeFromCondition(R.EARLY_PULLBACK_HOLD_REFINED_CONDITION);
    const rAbs = ConditionEvaluator.extractBuyRangeFromCondition(T.condition);
    assert.deepStrictEqual(rAbs, rEpr);
    const epr = R.EARLY_PULLBACK_HOLD_REFINED_CONDITION;
    const prefix = epr.replace(' AND buyTickBnb >= 0.1 AND anchorTickIsBuy == 1', '');
    assert.strictEqual(COND, prefix + ' AND sellStreakBlocks >= 1 AND curBlockTotalBnb >= 0.3 AND curBlockSellSharePct <= 70 AND curBlockSellBundleDump == 0');
});

// ─────────── F. UI / 短名 / 模板 ───────────
console.log('F. UI 短名 / 模板 / 镜像');
check('F1 experiment_token_returns.js 短名：回踩承接；27 键一一对应（短名/模板不改）', () => {
    const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_token_returns.js'), 'utf8');
    assert.ok(/epr_absorption:\s*'回踩承接'/.test(js));
    const block = js.slice(js.indexOf('const POINT_TYPE_SHORT = {'), js.indexOf('};', js.indexOf('const POINT_TYPE_SHORT = {')));
    const keys = [...block.matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*):\s*'/gm)].map((x) => x[1]);
    assert.strictEqual(keys.length, 29, `短名表 29 键，实得 ${keys.length}`);
    assert.deepStrictEqual(keys.sort(), R.POINT_TYPES.map((t) => t.id).sort());
});
check('F2 模板版本（experiment_signals.html ?v=524 / experiment_token_returns.html ?v=6.25）', () => {
    const h1 = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_token_returns.html'), 'utf8');
    const h2 = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
    assert.ok(h1.includes('experiment_token_returns.js?v=6.28'));
    assert.ok(h2.includes('experiment_signals.js?v=532'));
});

console.log(`\n_test_epr_absorption_arms: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
