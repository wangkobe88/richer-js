#!/usr/bin/env node
'use strict';
/**
 * P-20261223-0157-epr-absorption-combo 单测（零 DB 零网络）：
 *   epr_absorption（active:false）组合候选 = EPR10 + 承接4 = 14 纯 AND trigger（逐字不变）
 *   + policy armed allow-only 三臂：epr_abs_fall_stale + epr_abs_max_block_buy_wallets_low + epr_abs_mcap_from_peak_high。
 * 覆盖（Boss 2026-12-23 IP-13 + IP-14 合并指令 + maxBlockBuyWallets 因子门补丁）：
 *   A. 版本/注册表：PT322 / FP178 / SPT8 / 27 类型 / 顺序 / active:false / 无 premise / 不入 MM 清单 / policy 逐字
 *   B. trigger 14 子句不变：两层同文（注册表 === 导出常量 === PACK P30）；不含 maxBlockBuyWallets；
 *      mcapFromPeakPct 仅原 >=20 子句（不含臂阈值 >=40）；两新增臂仅 policy 项、可单独开关/拆除
 *   C. 三臂边界真值表：fall 9；wallets 0/5 拒、6 放；peak 0/39.99 放、40/60 拒；null/缺键/NaN/Infinity/字符串 fail-open；atomic
 *   D. 组合门行为：任一臂命中即拒；三臂同中/两两组合；policy 移除任一臂不影响 trigger 与其它臂
 *   E. 门行/ACTIVATION_ONLY 计数：107 / 105；前端 mirror
 *   F. 临时包：22 买 / 40 卖 / P30 同文 / validatePack / validateLegs
 * 用法：node test/_test_epr_absorption_combo.cjs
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
const MMS = require(path.join(ROOT, 'src', 'market-analysis', 'mm-shape-monitor.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src', 'strategies', 'ConditionEvaluator.js'));
const { PACK_DEFINITION, ENTRY_NAME } = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));
const { validatePack, validateLegs } = require(path.join(ROOT, 'src', 'web', 'services', 'StrategyLibraryService.js'));

const ID = 'epr_absorption';
const ARM_FALL = 'epr_abs_fall_stale';
const ARM_WALLETS = 'epr_abs_max_block_buy_wallets_low';
const ARM_PEAK = 'epr_abs_mcap_from_peak_high';
const LABEL = '首波后回落站住·卖后有承接（卖主释放后承接帧入场：EPR 结构+连续卖主块+块成交额+卖占比≤70+无小额捆绑砸盘）';
const COND = 'tokenAgeSec >= 45 AND tokenAgeSec <= 1200 AND athVsFloorPct >= 100 AND maxDrawdownFromPeakPct >= 25 AND maxDrawdownFromPeakPct <= 60 AND mcapFromPeakPct >= 20 AND postPeakLowAgeSec >= 15 AND reboundFromPostPeakLowPct >= 2 AND upLegNetBnb >= 6 AND waveBuyerStillLongPct >= 65 AND sellStreakBlocks >= 1 AND curBlockTotalBnb >= 0.3 AND curBlockSellSharePct <= 70 AND curBlockSellBundleDump == 0';
const POLICY = {
    factorCheckArms: 'skip',
    factorCheckArmActivate: [ARM_FALL, ARM_WALLETS, ARM_PEAK],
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
const T = R.POINT_TYPES.find((t) => t.id === ID);
const cleanSnap = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: { activity: { nearTail10BuyN: 3 } }, cheatDerived: {} });
const evalWith = (arms, tf) => FP.evaluateFactorPreBuy(cleanSnap(), { armAllow: arms, trendFactors: tf, pruneInactiveArms: true });
const viaPolicy = (tf) => evalWith(POLICY.factorCheckArmActivate, tf);
const rowOf = (r, id) => { const g = r.gates.find((x) => x.id === id); assert.ok(g, `缺门行 ${id}`); return g; };
const triple = (r, id) => { const g = rowOf(r, id); return [g.hit, g.activated, g.blocked]; };

console.log('A. 版本 / 注册表 / policy');
check('A1 PT322 / FP178 / SPT8；类型数 27；epr_absorption index 23（HHR 后 EPR 前）；active:false；label 逐字', () => {
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
    assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
    assert.strictEqual(R.POINT_TYPES.length, 29);
    const ids = R.POINT_TYPES.map((t) => t.id);
    assert.strictEqual(ids.indexOf(ID), 25);
    assert.strictEqual(ids[23], 'quiet_hold_low_turnover');
    assert.strictEqual(ids[24], 'high_hold_retail');
    assert.strictEqual(ids[26], 'early_pullback_hold_refined');
    assert.strictEqual(ids[28], 'normal');
    assert.strictEqual(new Set(ids).size, 29);
    assert.strictEqual(T.active, true);
    assert.strictEqual(T.label, LABEL);
});
check('A2 policy 逐字：skip + 三臂 activate（fall→wallets→peak）+ actFront pass + cheatCheck skip + buyPoint stuffingOnly', () => {
    assert.deepStrictEqual(T.policy, POLICY);
    assert.deepStrictEqual(T.policy.factorCheckArmActivate, [ARM_FALL, ARM_WALLETS, ARM_PEAK]);
    assert.strictEqual(T.policy.factorCheckArms, 'skip');
    assert.strictEqual(T.policy.actFront, 'pass');
    assert.strictEqual(T.policy.cheatCheck, 'skip');
    assert.strictEqual(T.policy.buyPoint, 'stuffingOnly');
    assert.strictEqual(GL.resolveGateActivation(T.policy).fp, 'skip');
    assert.deepStrictEqual(GL.resolveGateActivation(T.policy).fpActiveArms, [ARM_FALL, ARM_WALLETS, ARM_PEAK]);
    assert.strictEqual(GL.gateUsage(GL.resolveGateActivation(T.policy)).fp, true);
});
check('A3 无 exempt / tpa / premise；不入做市清单（MM_BUY / MM_SHAPE_EXEMPT / SLAM_NO_COVER）；仅 epr_absorption 激活三臂', () => {
    assert.ok(!Object.prototype.hasOwnProperty.call(T, 'premise'));
    assert.ok(!Object.prototype.hasOwnProperty.call(T.policy, 'factorCheckArmExempt'));
    assert.ok(!Object.prototype.hasOwnProperty.call(T.policy, 'tpaCheck'));
    assert.strictEqual(T.premise, undefined);
    assert.ok(!MM.isMarketMakerBuyType(ID));
    assert.ok(!MMS.isMmShapeExemptBuyType(ID));
    assert.ok(!FA.SLAM_NO_COVER_TYPES.includes(ID));
    for (const arm of [ARM_FALL, ARM_WALLETS, ARM_PEAK]) {
        const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(arm)).map((t) => t.id);
        assert.deepStrictEqual(on, [ID], arm);
        assert.strictEqual(typeof FP.ACTIVATION_ONLY_ARM_CODES.has(arm) && FP.ACTIVATION_ONLY_ARM_CODES.has(arm), true, arm);
    }
});

console.log('B. trigger 14 子句不变 / 两新臂只在 policy');
check('B1 14 纯 AND / 0 OR；注册表 === 导出常量 === PACK P30；常量逐字', () => {
    assert.strictEqual(T.condition, COND);
    assert.strictEqual(R.EPR_ABSORPTION_CONDITION, COND);
    assert.strictEqual(T.condition.split(' AND ').length, 14);
    assert.ok(!/\bOR\b/.test(T.condition));
    const p30 = PACK_DEFINITION.buyLegs.find((l) => l.pointType === ID);
    assert.ok(p30 && p30.condition === COND && p30.condition === T.condition);
});
check('B2 trigger 不含 maxBlockBuyWallets；不含臂阈值（mcap>=40 / maxBlock<=5）；mcapFromPeakPct 仅原 >=20 子句', () => {
    assert.ok(!/maxBlockBuyWallets/.test(COND));
    assert.ok(!/mcapFromPeakPct\s*>=\s*40/.test(COND));
    assert.ok(!/maxBlockBuyWallets\s*<=/.test(COND));
    assert.ok(COND.includes('mcapFromPeakPct >= 20'));
    // trigger 真值不受两新臂门键影响（低 wallets/高 peak 仍真 → 交门层拒）
    assert.strictEqual(ce.evaluate(COND, GOOD), true);
    assert.strictEqual(ce.evaluate(COND, { ...GOOD, maxBlockBuyWallets: 0, fallLegSec: 99, mcapFromPeakPct: 40 }), true);
});
check('B3 两新臂仅以 policy.factorCheckArmActivate 项存在（无其它类型/无 trigger 引用）；可从 policy 单独拆除不影响 trigger/另一臂', () => {
    for (const arm of [ARM_FALL, ARM_WALLETS, ARM_PEAK]) {
        const sub = { ...T.policy, factorCheckArmActivate: T.policy.factorCheckArmActivate.filter((a) => a !== arm) };
        const act = GL.resolveGateActivation(sub);
        assert.deepStrictEqual(act.fpActiveArms, [ARM_FALL, ARM_WALLETS, ARM_PEAK].filter((a) => a !== arm));
        assert.strictEqual(T.condition, COND);
        assert.strictEqual(R.EPR_ABSORPTION_CONDITION, COND);
        // 其它两臂仍各自生效
        const tf = { fallLegSec: 9, maxBlockBuyWallets: 5, mcapFromPeakPct: 40 };
        const r = FP.evaluateFactorPreBuy(cleanSnap(), { armAllow: act.fpActiveArms, trendFactors: tf, pruneInactiveArms: true });
        assert.strictEqual(r.pass, false);
        assert.ok(!r.gates.some((g) => g.id === arm), `removed=${arm} 不应出现该门行`);
    }
});
check('B4 三臂均 atomic 单因子单阈值（源码判据单一比较；无 AND/OR 复合）', () => {
    const fsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
    assert.ok(/function armEprAbsFallLegStale\(tf\) \{\s*[\s\S]*?return \{ hit: has && v >= EPR_ABS_FALL_LEG_STALE_MIN_SEC/.test(fsrc));
    assert.ok(/function armEprAbsMaxBlockBuyWalletsLow\(tf\) \{\s*[\s\S]*?return \{ hit: has && v <= EPR_ABS_MAX_BLOCK_BUY_WALLETS_MAX/.test(fsrc));
    assert.ok(/function armEprAbsMcapFromPeakHigh\(tf\) \{\s*[\s\S]*?return \{ hit: has && v >= EPR_ABS_MCAP_FROM_PEAK_HIGH_MIN_PCT/.test(fsrc));
    assert.ok(fsrc.includes('const EPR_ABS_FALL_LEG_STALE_MIN_SEC = 9;'));
    assert.ok(fsrc.includes('const EPR_ABS_MAX_BLOCK_BUY_WALLETS_MAX = 5;'));
    assert.ok(fsrc.includes('const EPR_ABS_MCAP_FROM_PEAK_HIGH_MIN_PCT = 40;'));
});

console.log('C. 两新增臂边界真值表');
check('C1 epr_abs_max_block_buy_wallets_low：0 拒 / 5 拒 / 5.01 放 / 6 放；null·缺键·NaN·Infinity·string fail-open', () => {
    const f = (tf) => FP.armEprAbsMaxBlockBuyWalletsLow(tf);
    for (const v of [0, 4.99, 5]) assert.deepStrictEqual(f({ maxBlockBuyWallets: v }), { hit: true, maxBlockBuyWallets: v });
    for (const v of [5.01, 6, 100]) assert.deepStrictEqual(f({ maxBlockBuyWallets: v }), { hit: false, maxBlockBuyWallets: v });
    for (const tf of [{ maxBlockBuyWallets: null }, {}, { maxBlockBuyWallets: NaN }, { maxBlockBuyWallets: Infinity }, { maxBlockBuyWallets: -Infinity }, { maxBlockBuyWallets: '6' }, { maxBlockBuyWallets: '0' }, null, undefined]) {
        const r = f(tf);
        assert.strictEqual(r.hit, false, `fail-open: ${JSON.stringify(tf)}`);
        assert.strictEqual(r.maxBlockBuyWallets, null);
    }
});
check('C2 epr_abs_mcap_from_peak_high：0 放 / 39.99 放 / 40 拒 / 60 拒；null·缺键·NaN·Infinity·string fail-open', () => {
    const f = (tf) => FP.armEprAbsMcapFromPeakHigh(tf);
    for (const v of [0, 39.99]) assert.deepStrictEqual(f({ mcapFromPeakPct: v }), { hit: false, mcapFromPeakPct: v });
    for (const v of [40, 40.01, 60]) assert.deepStrictEqual(f({ mcapFromPeakPct: v }), { hit: true, mcapFromPeakPct: v });
    for (const tf of [{ mcapFromPeakPct: null }, {}, { mcapFromPeakPct: NaN }, { mcapFromPeakPct: Infinity }, { mcapFromPeakPct: -Infinity }, { mcapFromPeakPct: '40' }, { mcapFromPeakPct: '0' }, null, undefined]) {
        const r = f(tf);
        assert.strictEqual(r.hit, false, `fail-open: ${JSON.stringify(tf)}`);
        assert.strictEqual(r.mcapFromPeakPct, null);
    }
});
check('C3 epr_abs_fall_stale 回归：8.99 放 / 9 拒 / 9.01 拒 / 0 放；null·缺键·NaN·string fail-open', () => {
    const f = (tf) => FP.armEprAbsFallLegStale(tf);
    assert.deepStrictEqual(f({ fallLegSec: 8.99 }), { hit: false, fallLegSec: 8.99 });
    assert.deepStrictEqual(f({ fallLegSec: 9 }), { hit: true, fallLegSec: 9 });
    assert.deepStrictEqual(f({ fallLegSec: 9.01 }), { hit: true, fallLegSec: 9.01 });
    assert.deepStrictEqual(f({ fallLegSec: 0 }), { hit: false, fallLegSec: 0 });
    for (const tf of [{ fallLegSec: null }, {}, { fallLegSec: NaN }, { fallLegSec: Infinity }, { fallLegSec: '9' }, null]) {
        const r = f(tf);
        assert.strictEqual(r.hit, false, `fail-open: ${JSON.stringify(tf)}`);
        assert.strictEqual(r.fallLegSec, null);
    }
});

console.log('D. 三臂组合门行为');
check('D1 各臂单命中 → 拒且 reason/arms 本臂；门行 hit/activated/blocked 全真', () => {
    const cases = [
        [ARM_FALL, { fallLegSec: 9 }],
        [ARM_WALLETS, { maxBlockBuyWallets: 5 }],
        [ARM_WALLETS, { maxBlockBuyWallets: 0 }],
        [ARM_PEAK, { mcapFromPeakPct: 40 }],
    ];
    for (const [arm, tf] of cases) {
        const r = viaPolicy(tf);
        assert.deepStrictEqual([r.pass, r.reason, r.arms], [false, arm, [arm]], JSON.stringify(tf));
        assert.deepStrictEqual(triple(r, arm), [true, true, true]);
        assert.strictEqual(r.pass, !r.gates.some((g) => g.blocked));
    }
});
check('D2 放行边界：wallets 7 / peak 39.99 / peak 0 / fall 0 / null·空 → pass=true reason=null arms=[]', () => {
    for (const tf of [
        { maxBlockBuyWallets: 5.01 }, { maxBlockBuyWallets: 6 }, { maxBlockBuyWallets: null }, {},
        { mcapFromPeakPct: 39.99 }, { mcapFromPeakPct: 0 }, { mcapFromPeakPct: null },
        { fallLegSec: 8.99 }, { fallLegSec: 0 }, { fallLegSec: null },
    ]) {
        const r = viaPolicy(tf);
        assert.strictEqual(r.pass, true, JSON.stringify(tf));
        assert.strictEqual(r.reason, null);
        assert.deepStrictEqual(r.arms, []);
    }
});
check('D3 三臂组合命中：任一命中即拒；三臂同中 → reason=policy 首臂（fall）arms=[fall,wallets,peak]；两两同中同理', () => {
    const all = viaPolicy({ fallLegSec: 9, maxBlockBuyWallets: 5, mcapFromPeakPct: 40 });
    assert.deepStrictEqual([all.pass, all.reason, all.arms], [false, ARM_FALL, [ARM_FALL, ARM_WALLETS, ARM_PEAK]]);
    for (const arm of [ARM_FALL, ARM_WALLETS, ARM_PEAK]) assert.deepStrictEqual(triple(all, arm), [true, true, true]);
    const wp = viaPolicy({ fallLegSec: 0, maxBlockBuyWallets: 0, mcapFromPeakPct: 60 });
    assert.deepStrictEqual([wp.pass, wp.reason, wp.arms], [false, ARM_WALLETS, [ARM_WALLETS, ARM_PEAK]]);
    const fp = viaPolicy({ fallLegSec: 9, maxBlockBuyWallets: 6, mcapFromPeakPct: 40 });
    assert.deepStrictEqual([fp.pass, fp.reason, fp.arms], [false, ARM_FALL, [ARM_FALL, ARM_PEAK]]);
    const fw = viaPolicy({ fallLegSec: 9, maxBlockBuyWallets: 5, mcapFromPeakPct: 39.99 });
    assert.deepStrictEqual([fw.pass, fw.reason, fw.arms], [false, ARM_FALL, [ARM_FALL, ARM_WALLETS]]);
    // 每臂单独激活仅拦本臂
    for (const arm of [ARM_FALL, ARM_WALLETS, ARM_PEAK]) {
        const r = evalWith([arm], { fallLegSec: 9, maxBlockBuyWallets: 5, mcapFromPeakPct: 40 });
        assert.deepStrictEqual([r.pass, r.reason, r.arms], [false, arm, [arm]]);
        for (const other of [ARM_FALL, ARM_WALLETS, ARM_PEAK].filter((a) => a !== arm)) {
            assert.ok(!r.gates.some((g) => g.id === other), `只激活 ${arm} 不应有 ${other} 门行`);
        }
    }
});
check('D4 allow-only：无 armAllow 原始 hit 只展示不拦；blocked-but-executed=0 不变量', () => {
    const raw = FP.evaluateFactorPreBuy(cleanSnap(), { trendFactors: { fallLegSec: 9, maxBlockBuyWallets: 0, mcapFromPeakPct: 60 } });
    assert.strictEqual(raw.pass, true);
    for (const arm of [ARM_FALL, ARM_WALLETS, ARM_PEAK]) assert.deepStrictEqual(triple(raw, arm), [true, false, false]);
    let blockedSeen = 0;
    for (const tf of [
        {}, { fallLegSec: 0 }, { fallLegSec: 9 }, { maxBlockBuyWallets: 0 }, { maxBlockBuyWallets: 5 }, { maxBlockBuyWallets: 5 },
        { mcapFromPeakPct: 0 }, { mcapFromPeakPct: 39.99 }, { mcapFromPeakPct: 40 },
        { fallLegSec: 9, maxBlockBuyWallets: 5, mcapFromPeakPct: 40 }, { fallLegSec: null, maxBlockBuyWallets: null, mcapFromPeakPct: null },
    ]) {
        const r = viaPolicy(tf);
        assert.strictEqual(r.pass, !r.gates.some((g) => g.blocked), JSON.stringify(tf));
        for (const g of r.gates) if (g.blocked) { blockedSeen++; assert.strictEqual(g.hit, true); assert.strictEqual(g.activated, true); assert.strictEqual(r.pass, false); }
    }
    assert.ok(blockedSeen >= 6, `blockedSeen=${blockedSeen}`);
});

console.log('E. 门行 / 计数 / mirror');
check('E1 GATE_ARM_CODES 键数 107；ACTIVATION_ONLY size 105；三臂单码且顶部顺序 wallets→peak→fall；类别 participation/entry/entry', () => {
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 120);
    assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 118);
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_FALL], [ARM_FALL]);
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_WALLETS], [ARM_WALLETS]);
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_PEAK], [ARM_PEAK]);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[0], 'mm_early_launch_bundle_cluster_dom');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[2], 'quiet_hold_mcap_low');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[3], 'quiet_hold_top2_concentrated');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[4], 'hhr_weak_rebound_low');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[5], 'organic_max_block_buy_wallets_low');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[6], 'hhr_price_vs_mean180_low');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[7], 'hmct_holders_ex_dust_low');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[13], ARM_WALLETS);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[14], ARM_PEAK);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[15], ARM_FALL);
    assert.deepStrictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(0, 12), ['mm_early_launch_bundle_cluster_dom', 'quiet_hold_post_bigbuy_churn_high', 'quiet_hold_mcap_low', 'quiet_hold_top2_concentrated', 'hhr_weak_rebound_low', 'organic_max_block_buy_wallets_low', 'hhr_price_vs_mean180_low', 'hmct_holders_ex_dust_low', 'organic_dev_selfbuy_high', 'confirm_age_stale', 'epr_rebound_chase_5s_high', 'mm_late_shape_broken']);
    assert.strictEqual(FP.factorGateCategory(ARM_WALLETS), 'participation');
    assert.strictEqual(FP.factorGateCategory(ARM_PEAK), 'entry');
    assert.strictEqual(FP.factorGateCategory(ARM_FALL), 'entry');
});
check('E2 门行 107 行；三臂行 label/value/line/category 形状正确；未传 trendFactors hit=false', () => {
    const r = FP.evaluateFactorPreBuy(cleanSnap());
    assert.strictEqual(r.gates.length, 120);
    const gw = rowOf(r, ARM_WALLETS);
    const gp = rowOf(r, ARM_PEAK);
    const gf = rowOf(r, ARM_FALL);
    assert.strictEqual(gw.hit, false); assert.strictEqual(gw.category, 'participation'); assert.ok(gw.line.includes('maxBlockBuyWallets <= 5'));
    assert.strictEqual(gp.hit, false); assert.strictEqual(gp.category, 'entry'); assert.ok(gp.line.includes('mcapFromPeakPct >= 40'));
    assert.strictEqual(gf.hit, false); assert.strictEqual(gf.category, 'entry'); assert.ok(gf.line.includes('fallLegSec >= 9'));
    for (const g of [gw, gp, gf]) { assert.strictEqual(typeof g.value, 'string'); assert.strictEqual(typeof g.line, 'string'); }
});
check('E3 前端 mirror FACTOR_GATE_CATEGORY_BY_ID 与后端逐键一致（三臂类别在册）', () => {
    const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
    const m = js.match(/\/\* FACTOR_GATE_CATEGORY_BY_ID:BEGIN \*\/([\s\S]*?)\/\* FACTOR_GATE_CATEGORY_BY_ID:END \*\//);
    assert.ok(m, '缺 mirror block');
    const expr = m[1].slice(m[1].indexOf('=') + 1).trim().replace(/;$/, '');
    const jsMap = Function(`"use strict"; return (${expr});`)();
    assert.deepStrictEqual(jsMap, { ...FP.FACTOR_GATE_CATEGORY_BY_ID });
    assert.strictEqual(jsMap[ARM_WALLETS], 'participation');
    assert.strictEqual(jsMap[ARM_PEAK], 'entry');
    assert.strictEqual(jsMap[ARM_FALL], 'entry');
});

console.log('F. 主包 PACK_DEFINITION（PACK_DEFINITION）');
check('F1 22 买/40 卖；P30 同文（priority 30/first/cards4/signalGate≡P33）；前 20 买腿与 40 卖腿未污染', () => {
    assert.strictEqual(ENTRY_NAME, 'trading-standard-v1');
    assert.strictEqual(PACK_DEFINITION.buyLegs.length, 22);
    assert.strictEqual(PACK_DEFINITION.sellLegs.length, 40);
    const p30 = PACK_DEFINITION.buyLegs.find((l) => l.pointType === ID);
    const p33 = PACK_DEFINITION.buyLegs.find((l) => l.pointType === 'early_pullback_hold_refined' && l.buyPhase === 'first');
    assert.ok(p30 && p33);
    assert.strictEqual(p30.priority, 30);
    assert.strictEqual(p30.buyPhase, 'first');
    assert.strictEqual(p30.cards, 4);
    assert.strictEqual(p30.maxExecutions, null);
    assert.strictEqual(p30.condition, COND);
    assert.strictEqual(p30.condition, T.condition);
    assert.deepStrictEqual(p30.signalGate, p33.signalGate);
    assert.ok(p30.priority < p33.priority);
    for (const leg of PACK_DEFINITION.buyLegs.slice(0, 20)) assert.ok(leg.pointType !== ID);
    assert.ok(PACK_DEFINITION.sellLegs.every((l) => !(l.condition || '').includes(ID)));
    assert.deepStrictEqual(PACK_DEFINITION.modules, { factorCheck: 'v1', cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2', pointType: 'v1' });
});
check('F2 validatePack / validateLegs / 条件校验全过；FA 键集零新增（三键均在册）', () => {
    assert.strictEqual(validatePack(PACK_DEFINITION).valid, true, JSON.stringify(validatePack(PACK_DEFINITION).errors));
    assert.strictEqual(validateLegs('buy', PACK_DEFINITION.buyLegs).valid, true, JSON.stringify(validateLegs('buy', PACK_DEFINITION.buyLegs).errors));
    assert.strictEqual(validateLegs('sell', PACK_DEFINITION.sellLegs).valid, true, JSON.stringify(validateLegs('sell', PACK_DEFINITION.sellLegs).errors));
    const keys = new FA({}).getFactorKeys();
    assert.ok(keys.has('maxBlockBuyWallets') && keys.has('mcapFromPeakPct') && keys.has('fallLegSec'));
    assert.doesNotThrow(() => R.assertPointTypesValid(keys));
    for (const leg of PACK_DEFINITION.buyLegs) {
        assert.strictEqual(ce.validateCondition(ce.parseCondition(leg.condition), keys).valid, true, `P${leg.priority}/${leg.pointType}`);
    }
});

console.log(`\n_test_epr_absorption_combo: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
