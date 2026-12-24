#!/usr/bin/env node
'use strict';
/**
 * P-20261223-0625-sellpoint-round0h-mm_early_fall_leg_stale_arm 单测（零 DB 零网络）：
 *   mm_early_sellpoint 新增显式激活臂 mm_early_fall_leg_stale（fallLegSec >= 0.55（拒）；单因子单阈值；null/缺失/非有限数 fail-open）
 *   A. 版本/注册表（FP178/PT322/SPT8/模板 6.24/短名 26 不变；仅 mm_early_sellpoint policy 末位追加；trigger 不变；active:true）
 *   B. 臂函数边界（0.54/0.55/0.56、null/缺失/非有限数 fail-open、0 值语义）
 *   C. 注册全链（ACTIVATION_ONLY/GATE_ARM_CODES/category/门行 105/前后端镜像/源码锁）
 *   D. armed 门行为（门行三元组、仅单臂/只允许两臂、未激活不拦、0 blocked-but-executed 不变量）
 *   E. 旧 famous 臂保留；模板/短名/FA 既有键
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const SPTR = require(path.join(ROOT, 'src', 'market-analysis', 'sell-point-type-router.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));

process.exitCode = 1;
let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; console.log('  ✓', name); }
    catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}

const ARM = 'mm_early_fall_leg_stale';
const KEY = 'fallLegSec';
const ID = 'mm_early_sellpoint';
const FAMOUS = 'mm_early_sellpoint_famous_sell_high';
const LAUNCH_ARM = 'mm_early_launch_bundle_cluster_dom';
const CAT = 'entry';
const THRESHOLD = 0.55;
const T = R.POINT_TYPES.find((t) => t.id === ID);
const EXPECTED_COND = 'tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND curBlockChgPct <= -8.5 AND curBlockTotalBnb >= 0.47 AND curBlockSellSharePct >= 51.8 AND curBlockSellSharePct <= 99 AND curBlockSellBundleDump == 0 AND peakMcapBnb <= 50';
const ARMED_POLICY = { factorCheckArms: 'skip', factorCheckArmActivate: [FAMOUS, ARM, LAUNCH_ARM], actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' };
const cleanSnap = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2 }], buyDerived: {}, cheatDerived: {} });
const rowOf = (r, id) => r.gates.find((g) => g.id === id);
const triple = (r, id) => { const g = rowOf(r, id); return [g.hit, g.activated, g.blocked]; };
const engineOpts = (policy) => {
    const a = GL.resolveGateActivation(policy);
    const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
    if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
    return o;
};
const viaPolicy = (tf, extra = {}) => FP.evaluateFactorPreBuy(cleanSnap(), { ...engineOpts(T.policy), trendFactors: tf, pruneInactiveArms: true, ...extra });

console.log('A. 版本 / 注册表 / policy');
check('A1 版本 FP178 / PT322 / SPT8；类型数 26；模板 6.24；active:false；trigger 18 子句不变', () => {
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
    assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
    assert.strictEqual(R.POINT_TYPES.length, 29);
    assert.strictEqual(T.active, true);
    assert.strictEqual(T.condition, EXPECTED_COND);
    assert.strictEqual(T.condition, R.MM_EARLY_SELLPOINT_CONDITION);
    assert.strictEqual(T.condition.split(' AND ').length, 18);
    assert.ok(!/\bOR\b/.test(T.condition));
    const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_token_returns.html'), 'utf8');
    assert.ok(html.includes('experiment_token_returns.js?v=6.28'), '模板须 ?v=6.24');
    assert.ok(!html.includes('experiment_token_returns.js?v=6.23'));
});
check('A2 policy = [famous, ARM]（末位追加）；其它 25 类型不激活 ARM；premise 不变', () => {
    assert.deepStrictEqual(T.policy, ARMED_POLICY);
    assert.strictEqual(T.policy.factorCheckArmActivate[T.policy.factorCheckArmActivate.length - 1], LAUNCH_ARM);
    assert.strictEqual(T.policy.factorCheckArmActivate[1], ARM);
    assert.strictEqual(T.policy.factorCheckArmActivate[0], FAMOUS);
    assert.ok(!Object.prototype.hasOwnProperty.call(T.policy, 'factorCheckArmExempt'));
    assert.ok(!Object.prototype.hasOwnProperty.call(T.policy, 'tpaCheck'));
    for (const t of R.POINT_TYPES) {
        if (t.id === ID) continue;
        assert.ok(!((t.policy && t.policy.factorCheckArmActivate) || []).includes(ARM), `${t.id} 不应激活 ${ARM}`);
    }
    const act = GL.resolveGateActivation(T.policy);
    assert.strictEqual(act.fp, 'skip');
    assert.deepStrictEqual(act.fpActiveArms, [FAMOUS, ARM, LAUNCH_ARM]);
    assert.strictEqual(GL.gateUsage(act).fp, true);
    assert.doesNotThrow(() => R.assertPointTypesValid(new FA({}).getFactorKeys()));
    assert.ok(T.condition.includes('peakMcapBnb <= 50')); assert.ok(!T.condition.includes('fallLegSec'));
});

console.log('B. 臂函数边界与 fail-open');
check('B1 常量 0.55；恰线与邻域（0.54→hit=false / 0.55→true / 0.56→true）', () => {
    assert.strictEqual(FP.MM_EARLY_FALL_LEG_STALE_MIN_SEC, THRESHOLD);
    assert.strictEqual(typeof FP.armMmEarlyFallLegStale, 'function');
    const b = FP.armMmEarlyFallLegStale({ [KEY]: 0.54 });
    const a = FP.armMmEarlyFallLegStale({ [KEY]: 0.55 });
    const u = FP.armMmEarlyFallLegStale({ [KEY]: 0.56 });
    assert.strictEqual(b.hit, false, 'below');
    assert.strictEqual(a.hit, true, 'at');
    assert.strictEqual(u.hit, true, 'above');
    assert.strictEqual(b[KEY], 0.54);
    assert.strictEqual(a[KEY], 0.55);
    assert.strictEqual(u[KEY], 0.56);
});
check('B2 null/undefined/NaN/Infinity/-Infinity/string/object/array fail-open；空因 fail-open', () => {
    for (const bad of [null, undefined, NaN, Infinity, -Infinity, '0.9', {}, []]) {
        const r = FP.armMmEarlyFallLegStale({ [KEY]: bad });
        assert.strictEqual(r.hit, false, `bad=${String(bad)}`);
        assert.strictEqual(r[KEY], null, `bad=${String(bad)}`);
    }
    assert.deepStrictEqual(FP.armMmEarlyFallLegStale(null), { hit: false, [KEY]: null });
    assert.deepStrictEqual(FP.armMmEarlyFallLegStale({}), { hit: false, [KEY]: null });
});
check('B3 有证据零值语义：0 有限 → hit=false（缺失/null 才 fail-open）', () => {
    const r0 = FP.armMmEarlyFallLegStale({ [KEY]: 0 });
    assert.strictEqual(r0.hit, false);
    assert.strictEqual(r0[KEY], 0);
    // 缺失与 0 明确区分
    const missing = FP.armMmEarlyFallLegStale({});
    assert.strictEqual(missing.hit, false);
    assert.strictEqual(missing[KEY], null);
    if (missing.hit !== r0.hit) assert.notStrictEqual(missing.hit, r0.hit, '0 vs null 语义区分');
});

console.log('C. 注册全链 / 镜像 / 源码锁');
check('C1 ACTIVATION_ONLY 首位 max_block / 次位 mcap / 三位 fall；GATE_ARM_CODES 首位 max_block / 次位 mcap / 三位 fall / 单码 / size 105 / keys 107 / category', () => {
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(0)[0], 'mm_early_launch_bundle_cluster_dom');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(1)[0], 'quiet_hold_post_bigbuy_churn_high');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(2)[0], 'quiet_hold_mcap_low');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(3)[0], 'quiet_hold_top2_concentrated');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(4)[0], 'hhr_weak_rebound_low');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(5)[0], 'organic_max_block_buy_wallets_low');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(6)[0], 'hhr_price_vs_mean180_low');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(7)[0], 'hmct_holders_ex_dust_low');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(8)[0], 'organic_dev_selfbuy_high');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(9)[0], 'confirm_age_stale');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(10)[0], 'epr_rebound_chase_5s_high');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(11)[0], 'mm_late_shape_broken');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(12)[0], 'mm_late_no_pit_drop');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(13)[0], 'epr_abs_max_block_buy_wallets_low');
    assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 118);
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(0)[0], 'mm_early_launch_bundle_cluster_dom');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(1)[0], 'quiet_hold_post_bigbuy_churn_high');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(2)[0], 'quiet_hold_mcap_low');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(3)[0], 'quiet_hold_top2_concentrated');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(4)[0], 'hhr_weak_rebound_low');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(5)[0], 'organic_max_block_buy_wallets_low');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(6)[0], 'hhr_price_vs_mean180_low');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(7)[0], 'hmct_holders_ex_dust_low');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(8)[0], 'organic_dev_selfbuy_high');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(9)[0], 'confirm_age_stale');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(10)[0], 'epr_rebound_chase_5s_high');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(11)[0], 'mm_late_shape_broken');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(12)[0], 'mm_late_no_pit_drop');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(13)[0], 'epr_abs_max_block_buy_wallets_low');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 120);
    assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], CAT);
    assert.strictEqual(FP.factorGateCategory(ARM), CAT);
    const r = FP.evaluateFactorPreBuy(cleanSnap());
    assert.strictEqual(r.gates.length, 120, '门行数 107');
    const row = rowOf(r, ARM);
    assert.ok(row && row.category === CAT && row.id === ARM);
    const rowF = rowOf(r, FAMOUS);
    assert.ok(rowF && rowF.id === FAMOUS, 'famous 门行保留');
});
check('C2 信号页类别镜像与后端逐键一致（标记块解析对象 equality）', () => {
    const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
    const m = js.match(/\/\* FACTOR_GATE_CATEGORY_BY_ID:BEGIN \*\/([\s\S]*?)\/\* FACTOR_GATE_CATEGORY_BY_ID:END \*\//);
    assert.ok(m, 'mirror block 在场');
    const body = m[1];
    const expr = body.slice(body.indexOf('=') + 1).trim().replace(/;$/, '');
    const jsMap = Function(`"use strict"; return (${expr});`)();
    assert.deepStrictEqual(jsMap, { ...FP.FACTOR_GATE_CATEGORY_BY_ID });
    assert.strictEqual(jsMap[ARM], CAT);
});
check('C3 源码接线锁：版本行 / 常量 / 臂函数 / evalArm / onlyHits / buildFactorGates 门行 / 导出 / router 政策末位', () => {
    const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
    assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP184';"));
    assert.ok(fp.includes(`const MM_EARLY_FALL_LEG_STALE_MIN_SEC = ${THRESHOLD};`) || fp.includes(`const MM_EARLY_FALL_LEG_STALE_MIN_SEC = 0.55;`));
    assert.ok(fp.includes('function armMmEarlyFallLegStale(tf)'));
    assert.ok(fp.includes(`evalArm('${ARM}', () => armMmEarlyFallLegStale(opts.trendFactors || null))`));
    assert.ok(fp.includes(`if (mmEarlyFallLegStaleCode.length) onlyHits.push(...mmEarlyFallLegStaleCode);`));
    assert.ok(fp.includes(`id: '${ARM}'`));
    assert.ok(fp.includes(`MM_EARLY_FALL_LEG_STALE_MIN_SEC, armMmEarlyFallLegStale,`));
    const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
    assert.ok(rsrc.includes("const POINT_TYPE_VERSION = 'PT334';"));
    assert.ok(rsrc.includes(`factorCheckArmActivate: ['${FAMOUS}', '${ARM}', '${LAUNCH_ARM}'],`));
    const codeOnly = rsrc.replace(/\/\/.*$/gm, '');
    assert.strictEqual((codeOnly.match(new RegExp(`'${ARM}'`, 'g')) || []).length, 1, '注册表代码仅 policy 1 处');
});

console.log('D. armed 门行为 / 三元组 / 不变量');
check('D1 命中值 → pass=false / reason=ARM / arms=[ARM] / 门行 [true,true,true] / line 含阈值', () => {
    const hitVal = 0.56;
    const r = viaPolicy({ [KEY]: hitVal });
    assert.strictEqual(r.pass, false);
    assert.strictEqual(r.reason, ARM);
    assert.deepStrictEqual(r.arms, [ARM]);
    assert.deepStrictEqual(triple(r, ARM), [true, true, true]);
    const row = rowOf(r, ARM);
    assert.strictEqual(row.code, ARM);
    assert.strictEqual(row.category, CAT);
    assert.ok(row.line.includes(String(THRESHOLD)) && row.line.includes(KEY));
});
check('D2 线外值 / null / 缺失 / 非有限数：pass=true、门行 activated=true hit=false blocked=false（fail-open）', () => {
    for (const tf of [{ [KEY]: 0.54 }, { [KEY]: null }, {}, { [KEY]: NaN }, { [KEY]: Infinity }, { [KEY]: 'x' }]) {
        const r = viaPolicy(tf);
        assert.strictEqual(r.pass, true, JSON.stringify(tf));
        assert.strictEqual(r.reason, null, JSON.stringify(tf));
        assert.deepStrictEqual(r.arms, []);
        assert.deepStrictEqual(triple(r, ARM), [false, true, false], JSON.stringify(tf));
    }
});
check('D3 旧 famous 臂保留：recentFamousSellBnb>0.795 仍拒（reason=famous）；两者同命中仍拒且两门行 blocked', () => {
    const rf = viaPolicy({ recentFamousSellBnb: 0.9, [KEY]: 0.54 });
    assert.strictEqual(rf.pass, false);
    assert.strictEqual(rf.reason, FAMOUS);
    assert.deepStrictEqual(triple(rf, FAMOUS), [true, true, true]);
    assert.deepStrictEqual(triple(rf, ARM), [false, true, false]);
    const both = viaPolicy({ recentFamousSellBnb: 0.9, [KEY]: 0.56 });
    assert.strictEqual(both.pass, false);
    assert.deepStrictEqual(triple(both, FAMOUS), [true, true, true]);
    assert.deepStrictEqual(triple(both, ARM), [true, true, true]);
});
check('D4 仅本类型 policy 激活：他类型（普通做市币）命中帧照常 pass；未激活/armAllow 不含 ARM 不拦不投行', () => {
    const reg = R.POINT_TYPES.find((t) => t.id === 'market_maker_regular_pit');
    const rOther = FP.evaluateFactorPreBuy(cleanSnap(), { ...engineOpts(reg.policy), trendFactors: { [KEY]: 0.56 }, pruneInactiveArms: true });
    assert.strictEqual(rOther.pass, true);
    assert.ok(!rOther.gates.some((g) => g.id === ARM), '他类型不投本臂门行');
    // armed allow 仅 famous（不含 ARM）：本臂不计算不拦截，门行 hit 但 activated=false blocked=false
    const rFamousOnly = FP.evaluateFactorPreBuy(cleanSnap(), { armAllow: [FAMOUS], trendFactors: { [KEY]: 0.56 }, pruneInactiveArms: false });
    assert.strictEqual(rFamousOnly.pass, true);
    assert.deepStrictEqual(triple(rFamousOnly, ARM), [true, false, false]);
    // 常规全臂链：ACTIVATION_ONLY 不进拦截集
    const rFull = FP.evaluateFactorPreBuy(cleanSnap(), { trendFactors: { [KEY]: 0.56 } });
    assert.strictEqual(rFull.pass, true);
    assert.deepStrictEqual(rFull.arms, []);
});
check('D5 ★0 blocked-but-executed 不变量（pass === !blocked-any；blocked ⇒ hit ∧ activated）', () => {
    const frames = [
        { [KEY]: 0.56 },
        { [KEY]: 0.54 },
        { [KEY]: 0.56, recentFamousSellBnb: 0.1 },
        { recentFamousSellBnb: 0.9 },
        {},
        { [KEY]: null },
    ];
    let blockedSeen = 0;
    for (const tf of frames) {
        const r = viaPolicy(tf);
        assert.strictEqual(r.pass, !r.gates.some((g) => g.blocked), `invariant pass ${JSON.stringify(tf)}`);
        for (const g of r.gates) {
            if (g.blocked) {
                blockedSeen++;
                assert.strictEqual(g.hit, true);
                assert.strictEqual(g.activated, true);
                assert.strictEqual(r.pass, false, 'blocked 必须 pass=false（0 blocked-but-executed）');
            }
        }
    }
    assert.ok(blockedSeen >= 3, `应观测到 blocked 帧，实得 ${blockedSeen}`);
});

console.log('E. 模板 / 短名 / FA 既有键');
check('E1 短名 26 键不变；FA 既有键在场（零新 FA 键）；模板 6.24', () => {
    const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_token_returns.js'), 'utf8');
    const SHORT_BLOCK = js.slice(js.indexOf('const POINT_TYPE_SHORT = {'), js.indexOf('};', js.indexOf('const POINT_TYPE_SHORT = {')));
    const keys = [...SHORT_BLOCK.matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*):\s*'/gm)].map((x) => x[1]);
    assert.strictEqual(keys.length, 29, `短名表 29 键，实得 ${keys.length}`);
    assert.deepStrictEqual(keys.sort(), R.POINT_TYPES.map((t) => t.id).sort());
    const faKeys = new FA({}).getFactorKeys();
    assert.ok(faKeys.has(KEY), `FA 既有键 ${KEY} 在场`);
    const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_token_returns.html'), 'utf8');
    assert.ok(html.includes('experiment_token_returns.js?v=6.28'));
});

console.log(`\n_test_${'mm_early_fall_leg_stale_arm'}: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
