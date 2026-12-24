#!/usr/bin/env node
'use strict';
/**
 * P-20261224-1510-early-sellpoint-launch-bundle-cluster-dom 单测（零 DB 零网络）：
 *   mm_early_sellpoint 新增显式激活臂 mm_early_launch_bundle_cluster_dom
 *   （finite launchBundleClusterSharePct >= 27.6（拒）；单因子单阈值；null/缺失/非有限数 fail-open；
 *    零新 FA 键；移植 Round0h 6ba4b596 并修正门行文案为「尘线合格首买钱包数最多」口径）
 *   A. 版本/注册表（FP184/PT334/SPT8/模板 6.28·532/短名不变；仅 mm_early_sellpoint policy 末位追加；trigger 18 子句不变）
 *   B. 臂函数边界（27.5/27.6/27.5999/27.7、null/缺失/非有限数 fail-open、0 值语义）
 *   C. 注册全链（ACTIVATION_ONLY/GATE_ARM_CODES/category organized/门行 120/前后端镜像/源码锁）
 *   D. armed 门行为（门行三元组、旧 famous/fall_leg_stale 保留、仅本类型激活、未激活不拦、0 blocked-but-executed 不变量）
 *   E. trigger <=40 边界（27.6~40 仅新臂拒、>40 trigger 排除、eq40 命中）+ JACKY 39.1 命中 / Sock 16.1 / GIGGLE 20.6 不命中
 *   F. 尘线并列复算（JACKY block 141229737/738 首买数据：10:10 并列按首买 BNB 取 737 → 39.1；
 *      738 第 11 钱包达到尘线 0.015 → 改选 738 → 18.4；分子=首买 BNB）
 *   G. 零新 FA 键（launchBundleClusterSharePct 为 FA 既有键）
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
const { ConditionEvaluator } = require(path.join(ROOT, 'src', 'strategies', 'ConditionEvaluator.js'));

process.exitCode = 1;
let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; console.log('  ✓', name); }
    catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}

const ARM = 'mm_early_launch_bundle_cluster_dom';
const KEY = 'launchBundleClusterSharePct';
const ID = 'mm_early_sellpoint';
const FAMOUS = 'mm_early_sellpoint_famous_sell_high';
const FALL = 'mm_early_fall_leg_stale';
const CAT = 'organized';
const THRESHOLD = 27.6;
const T = R.POINT_TYPES.find((t) => t.id === ID);
const EXPECTED_COND = 'tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND curBlockChgPct <= -8.5 AND curBlockTotalBnb >= 0.47 AND curBlockSellSharePct >= 51.8 AND curBlockSellSharePct <= 99 AND curBlockSellBundleDump == 0 AND peakMcapBnb <= 50';
const ARMED_POLICY = { factorCheckArms: 'skip', factorCheckArmActivate: [FAMOUS, FALL, ARM], actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' };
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
check('A1 版本 FP184 / PT334 / SPT8；类型数 29；模板 6.28 / 532；active:true；trigger 18 子句不变', () => {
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
    assert.ok(html.includes('experiment_token_returns.js?v=6.28'), '模板须 ?v=6.28');
    assert.ok(!html.includes('experiment_token_returns.js?v=6.27'));
    const sigHtml = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
    assert.ok(sigHtml.includes('experiment_signals.js?v=532'), '信号页模板须 ?v=532');
});
check('A2 policy = [famous, fall_leg_stale, ARM]（末位追加）；其它 28 类型不激活 ARM；premise 不变', () => {
    assert.deepStrictEqual(T.policy, ARMED_POLICY);
    assert.strictEqual(T.policy.factorCheckArmActivate[T.policy.factorCheckArmActivate.length - 1], ARM);
    assert.strictEqual(T.policy.factorCheckArmActivate[0], FAMOUS);
    assert.strictEqual(T.policy.factorCheckArmActivate[1], FALL);
    assert.ok(!Object.prototype.hasOwnProperty.call(T.policy, 'factorCheckArmExempt'));
    assert.ok(!Object.prototype.hasOwnProperty.call(T.policy, 'tpaCheck'));
    for (const t of R.POINT_TYPES) {
        if (t.id === ID) continue;
        assert.ok(!((t.policy && t.policy.factorCheckArmActivate) || []).includes(ARM), `${t.id} 不应激活 ${ARM}`);
    }
    const act = GL.resolveGateActivation(T.policy);
    assert.strictEqual(act.fp, 'skip');
    assert.deepStrictEqual(act.fpActiveArms, [FAMOUS, FALL, ARM]);
    assert.strictEqual(GL.gateUsage(act).fp, true);
    assert.doesNotThrow(() => R.assertPointTypesValid(new FA({}).getFactorKeys()));
    assert.ok(T.condition.includes('launchBundleClusterSharePct <= 40'));
    assert.ok(!T.condition.includes('launchBundleClusterSharePct >= 27.6'));
});

console.log('B. 臂函数边界与 fail-open');
check('B1 常量 27.6；恰线与邻域（27.5→false / 27.5999→false / 27.6→true / 27.7→true）', () => {
    assert.strictEqual(FP.MM_EARLY_LAUNCH_BUNDLE_CLUSTER_DOM_MIN_PCT, THRESHOLD);
    assert.strictEqual(typeof FP.armMmEarlyLaunchBundleClusterDom, 'function');
    const b = FP.armMmEarlyLaunchBundleClusterDom({ [KEY]: 27.5 });
    const c = FP.armMmEarlyLaunchBundleClusterDom({ [KEY]: 27.5999 });
    const a = FP.armMmEarlyLaunchBundleClusterDom({ [KEY]: 27.6 });
    const u = FP.armMmEarlyLaunchBundleClusterDom({ [KEY]: 27.7 });
    assert.strictEqual(b.hit, false, 'below');
    assert.strictEqual(c.hit, false, 'rounding edge below');
    assert.strictEqual(a.hit, true, 'at');
    assert.strictEqual(u.hit, true, 'above');
    assert.strictEqual(b[KEY], 27.5);
    assert.strictEqual(c[KEY], 27.5999);
    assert.strictEqual(a[KEY], 27.6);
    assert.strictEqual(u[KEY], 27.7);
});
check('B2 null/undefined/NaN/Infinity/-Infinity/string/object/array fail-open；空因 fail-open', () => {
    for (const bad of [null, undefined, NaN, Infinity, -Infinity, '27.6', '0.9', {}, []]) {
        const r = FP.armMmEarlyLaunchBundleClusterDom({ [KEY]: bad });
        assert.strictEqual(r.hit, false, `bad=${String(bad)}`);
        assert.strictEqual(r[KEY], null, `bad=${String(bad)}`);
    }
    assert.deepStrictEqual(FP.armMmEarlyLaunchBundleClusterDom(null), { hit: false, [KEY]: null });
    assert.deepStrictEqual(FP.armMmEarlyLaunchBundleClusterDom({}), { hit: false, [KEY]: null });
});
check('B3 有证据零值语义：0 有限 → hit=false（缺失/null 才 fail-open，返回读数区分）', () => {
    const r0 = FP.armMmEarlyLaunchBundleClusterDom({ [KEY]: 0 });
    assert.strictEqual(r0.hit, false);
    assert.strictEqual(r0[KEY], 0);
    const missing = FP.armMmEarlyLaunchBundleClusterDom({});
    assert.strictEqual(missing.hit, false);
    assert.strictEqual(missing[KEY], null);
});

console.log('C. 注册全链 / 镜像 / 源码锁');
check('C1 ACTIVATION_ONLY 首位 ARM / 次位 churn；GATE_ARM_CODES 首位 ARM / 单码 / size 118 / keys 120 / category organized', () => {
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][0], ARM);
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][1], 'quiet_hold_post_bigbuy_churn_high');
    assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 118);
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[0], ARM);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[1], 'quiet_hold_post_bigbuy_churn_high');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 120);
    assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], CAT);
    assert.strictEqual(FP.factorGateCategory(ARM), CAT);
    const r = FP.evaluateFactorPreBuy(cleanSnap());
    assert.strictEqual(r.gates.length, 120, '门行数 120');
    assert.strictEqual(r.gates[0].id, ARM, '新臂门行首位');
    const row = rowOf(r, ARM);
    assert.ok(row && row.category === CAT && row.id === ARM);
    const rowF = rowOf(r, FAMOUS);
    assert.ok(rowF && rowF.id === FAMOUS, 'famous 门行保留');
    const rowFall = rowOf(r, FALL);
    assert.ok(rowFall && rowFall.id === FALL, 'fall_leg_stale 门行保留');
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
    assert.ok(fp.includes(`const MM_EARLY_LAUNCH_BUNDLE_CLUSTER_DOM_MIN_PCT = ${THRESHOLD};`) || fp.includes('const MM_EARLY_LAUNCH_BUNDLE_CLUSTER_DOM_MIN_PCT = 27.6;'));
    assert.ok(fp.includes('function armMmEarlyLaunchBundleClusterDom(tf)'));
    assert.ok(fp.includes(`evalArm('${ARM}', () => armMmEarlyLaunchBundleClusterDom(opts.trendFactors || null))`));
    assert.ok(fp.includes(`if (mmEarlyLaunchBundleClusterDomCode.length) onlyHits.push(...mmEarlyLaunchBundleClusterDomCode);`));
    assert.ok(fp.includes(`id: '${ARM}'`));
    assert.ok(fp.includes(`MM_EARLY_LAUNCH_BUNDLE_CLUSTER_DOM_MIN_PCT, armMmEarlyLaunchBundleClusterDom,`));
    assert.ok(fp.includes('尘线合格首买钱包数最多'), '门行文案须含正确选块口径');
    const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
    assert.ok(rsrc.includes("const POINT_TYPE_VERSION = 'PT334';"));
    assert.ok(rsrc.includes(`factorCheckArmActivate: ['${FAMOUS}', '${FALL}', '${ARM}'],`));
    const codeOnly = rsrc.replace(/\/\/.*$/gm, '');
    assert.strictEqual((codeOnly.match(new RegExp(`'${ARM}'`, 'g')) || []).length, 1, '注册表代码仅 policy 1 处');
});

console.log('D. armed 门行为 / 三元组 / 不变量');
check('D1 命中值 → pass=false / reason=ARM / arms=[ARM] / 门行 [true,true,true] / line 含阈值与正确口径', () => {
    const hitVal = 27.7;
    const r = viaPolicy({ [KEY]: hitVal });
    assert.strictEqual(r.pass, false);
    assert.strictEqual(r.reason, ARM);
    assert.deepStrictEqual(r.arms, [ARM]);
    assert.deepStrictEqual(triple(r, ARM), [true, true, true]);
    const row = rowOf(r, ARM);
    assert.strictEqual(row.code, ARM);
    assert.strictEqual(row.category, CAT);
    assert.ok(row.line.includes(String(THRESHOLD)) && row.line.includes(KEY));
    assert.ok(row.line.includes('尘线合格首买钱包数最多'));
    assert.ok(row.line.includes('并列→该块首买 BNB 合计大→块号小'));
});
check('D2 线外值 / null / 缺失 / 非有限数：pass=true、门行 activated=true hit=false blocked=false（fail-open）', () => {
    for (const tf of [{ [KEY]: 27.5 }, { [KEY]: 27.5999 }, { [KEY]: null }, {}, { [KEY]: NaN }, { [KEY]: Infinity }, { [KEY]: 'x' }]) {
        const r = viaPolicy(tf);
        assert.strictEqual(r.pass, true, JSON.stringify(tf));
        assert.strictEqual(r.reason, null, JSON.stringify(tf));
        assert.deepStrictEqual(r.arms, []);
        assert.deepStrictEqual(triple(r, ARM), [false, true, false], JSON.stringify(tf));
    }
});
check('D3 旧两条臂保留：famous 命中仍拒（reason=famous）；fall_leg_stale 命中仍拒；新臂+famous 同命中拒且首因=famous', () => {
    const rf = viaPolicy({ recentFamousSellBnb: 0.9, [KEY]: 27.5 });
    assert.strictEqual(rf.pass, false);
    assert.strictEqual(rf.reason, FAMOUS);
    assert.deepStrictEqual(triple(rf, FAMOUS), [true, true, true]);
    assert.deepStrictEqual(triple(rf, ARM), [false, true, false]);
    const rfall = viaPolicy({ fallLegSec: 0.56, [KEY]: 27.5 });
    assert.strictEqual(rfall.pass, false);
    assert.strictEqual(rfall.reason, FALL);
    assert.deepStrictEqual(triple(rfall, FALL), [true, true, true]);
    assert.deepStrictEqual(triple(rfall, ARM), [false, true, false]);
    const both = viaPolicy({ recentFamousSellBnb: 0.9, [KEY]: 27.7 });
    assert.strictEqual(both.pass, false);
    assert.strictEqual(both.reason, FAMOUS, '既有臂序优先（新臂末位）');
    assert.deepStrictEqual(triple(both, FAMOUS), [true, true, true]);
    assert.deepStrictEqual(triple(both, ARM), [true, true, true]);
});
check('D4 仅本类型 policy 激活：他类型（high_hold_retail/armed）命中帧照常 pass；未激活/armAllow 不含 ARM 不拦不投行', () => {
    const reg = R.POINT_TYPES.find((t) => t.id === 'high_hold_retail');
    const rOther = FP.evaluateFactorPreBuy(cleanSnap(), { ...engineOpts(reg.policy), trendFactors: { [KEY]: 27.7 }, pruneInactiveArms: true });
    assert.strictEqual(rOther.pass, true);
    assert.ok(!rOther.gates.some((g) => g.id === ARM), '他类型不投本臂门行');
    const rFamousOnly = FP.evaluateFactorPreBuy(cleanSnap(), { armAllow: [FAMOUS], trendFactors: { [KEY]: 27.7 }, pruneInactiveArms: false });
    assert.strictEqual(rFamousOnly.pass, true);
    assert.deepStrictEqual(triple(rFamousOnly, ARM), [true, false, false]);
    const rFull = FP.evaluateFactorPreBuy(cleanSnap(), { trendFactors: { [KEY]: 27.7 } });
    assert.strictEqual(rFull.pass, true);
    assert.deepStrictEqual(rFull.arms, []);
});
check('D5 ★0 blocked-but-executed 不变量（pass === !blocked-any；blocked ⇒ hit ∧ activated）', () => {
    const frames = [
        { [KEY]: 27.7 },
        { [KEY]: 27.5 },
        { [KEY]: 27.7, recentFamousSellBnb: 0.1 },
        { recentFamousSellBnb: 0.9 },
        { fallLegSec: 0.56 },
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

console.log('E. trigger <=40 边界 / 组合口径 / 三样本');
const ce = new ConditionEvaluator();
const GOOD = {
    tokenAgeSec: 4, actTotalBnb: 2.1, tradesPerSecSinceLaunch: 1.5, blockGapLe1Pct16: 80,
    bundle2WalletBnbSharePct: 60, firstBlockBuySupplyPct: 24.99, launchBundleClusterSharePct: 39.1,
    currentVsLaunchPct: 80, tradedBlkCount: 5, minMaxBlockSpan: 5,
    curBlockChgPct: -8.5, curBlockTotalBnb: 0.47, curBlockSellSharePct: 51.8, curBlockSellBundleDump: 0,
    peakMcapBnb: 50,
};
check('E1 trigger launchBundleClusterSharePct <= 40 边界：27.6/39.1/40 过、40.0001 排除', () => {
    assert.strictEqual(ce.evaluate(T.condition, GOOD), true);
    assert.strictEqual(ce.evaluate(T.condition, { ...GOOD, [KEY]: 27.6 }), true);
    assert.strictEqual(ce.evaluate(T.condition, { ...GOOD, [KEY]: 40 }), true);
    assert.strictEqual(ce.evaluate(T.condition, { ...GOOD, [KEY]: 40.0001 }), false);
    assert.strictEqual(ce.evaluate(T.condition, { ...GOOD, [KEY]: 100 }), false);
    assert.strictEqual(ce.evaluate(T.condition, { ...GOOD, [KEY]: null }), false);
});
check('E2 两臂组合：27.6~40 仅新臂拒（trigger 过 + arm 拒）；20.2 放行；>40 由 trigger 排除', () => {
    const hit = viaPolicy({ ...GOOD, [KEY]: 39.1 });
    assert.strictEqual(hit.pass, false);
    assert.strictEqual(hit.reason, ARM);
    assert.strictEqual(viaPolicy({ ...GOOD, [KEY]: 27.6 }).pass, false);
    const keep = viaPolicy({ ...GOOD, [KEY]: 20.2 });
    assert.strictEqual(keep.pass, true);
    assert.deepStrictEqual(triple(keep, ARM), [false, true, false]);
    // >40：trigger 层排除（FP 臂本身仍 hit，但该帧永不进交易）
    assert.strictEqual(ce.evaluate(T.condition, { ...GOOD, [KEY]: 40.0001 }), false);
    assert.strictEqual(viaPolicy({ ...GOOD, [KEY]: 40.0001 }).pass, false);
    // eq40 命中（trigger 过 + arm 拒）
    assert.strictEqual(ce.evaluate(T.condition, { ...GOOD, [KEY]: 40 }), true);
    assert.strictEqual(viaPolicy({ ...GOOD, [KEY]: 40 }).pass, false);
});
check('E3 JACKY 39.1 命中；Sock 16.1 / GIGGLE 20.6 不命中', () => {
    const jacky = viaPolicy({ ...GOOD, [KEY]: 39.1 });
    assert.strictEqual(jacky.pass, false);
    assert.strictEqual(jacky.reason, ARM);
    for (const v of [16.1, 20.6]) {
        const r = viaPolicy({ ...GOOD, [KEY]: v });
        assert.strictEqual(r.pass, true, `value ${v}`);
        assert.deepStrictEqual(triple(r, ARM), [false, true, false]);
    }
});

console.log('F. 尘线并列复算（JACKY pre-fire block 141229737/738 首买数据 → _launchBundleFactors）');
// 紧凑行：[timestampMs, trade_type, sender, trader, bnb, price_bnb, token_amount, block, log_index, tx_hash]
// 取自 JACKY (0x0adec217c9ffb729bf1302e8551bbaeccbad7777) pre-fire 31 ticks（block <= 141229743/logIndex<=581）。
const JACKY_PRE = [[1798121192494,"buy","0x6905ab55d5e862906c50a7678e5437951ff9a6c8","0x6905ab55d5e862906c50a7678e5437951ff9a6c8",0.88,7.231931461e-9,137558537.53172067,141229733,508,"0xce1fafa697d14ae6f55a24122f32d30f49ea00910b87618691e1875b1d67fc0c"],[1798121194460,"buy","0x06fb3ed0e6b295ce66e54cc63af29537eb923366","0x1de460f363af910f51726def188f9004276bf4bc",0.792,8.939907565e-9,97513941.56467612,141229737,10,"0xaffc5a93ae8d5f049ee86983b00119b41b47353146f449326e1f11fa7efa24de"],[1798121194461,"buy","0x881c7237cae8a6d4934c4a9c118ae9314f99ee8c","0x1de460f363af910f51726def188f9004276bf4bc",0.099,9.166123575e-9,10827071.903766636,141229737,56,"0x14fff670ec3409e9a88926bf458c9d07f5a75daa543dc3c57c124899771cb002"],[1798121194483,"buy","0x7c57d5632abe5027950f49c4619563dd068db1e7","0x1de460f363af910f51726def188f9004276bf4bc",0.2475,9.744029293e-9,25926760.352110352,141229737,315,"0x058e9998d35c3d3c44e7842f196ebc80fe5433e4c185653dde35371a91e11476"],[1798121194483,"buy","0xd180bdeb8e3a1bae778314ae6abb91a688ff1b7e","0x1de460f363af910f51726def188f9004276bf4bc",0.1253289930904716,1.0043406595e-8,12542292.713167163,141229737,332,"0x76bdce23379e81d2dc94211a05bf7560f9080619f3f93884cbf6bcc8c5bf3d72"],[1798121194484,"buy","0xbf5cafbb2f07c5b6a9ca66cbd5fe621027e7e361","0x1de460f363af910f51726def188f9004276bf4bc",0.13678153572836713,1.0375310486e-8,13265438.074559478,141229737,349,"0xb3c7e0c93b0b37b7180eb50a828d47ec7d9b0ff258bff3a65b44d4463c3af446"],[1798121194484,"buy","0xe731f74318aebe4f8694a20e16a2c20fe7d1a0a2","0x1de460f363af910f51726def188f9004276bf4bc",0.11953200639892204,1.0669775648e-8,11247116.89950605,141229737,366,"0x85c673087bd16104afa4f00baef817fb6866aa37714cd61148a85a0ea4696232"],[1798121194484,"buy","0x2f9b3d68d12fc8241825440fa6fd8e60daf3a745","0x1de460f363af910f51726def188f9004276bf4bc",0.1274096370305794,1.098818389e-8,11649220.6070454,141229737,383,"0x24281c04339b3276dd673b27db52a5cb4e0dfa14cd5c2684746f249242db938d"],[1798121194485,"buy","0xa71896217e09116b836ca332ca80c26f03551ef0","0x1de460f363af910f51726def188f9004276bf4bc",0.12685662042935708,1.1309861045e-8,11265662.537648486,141229737,400,"0x53bb5d4ccd7c249b29f8393765ba3337e2eb3b7225fb7f8d024973f6e007484a"],[1798121194485,"buy","0xbdacbee9cbd45ed41feea7ba401201ad59cb89e6","0x1de460f363af910f51726def188f9004276bf4bc",0.1325247602204756,1.1650867715e-8,11429426.82570549,141229737,417,"0x8079b400e3193877011b02fb62622433e29af61dc17ec73ac44dac7b7b926538"],[1798121194486,"buy","0xe0c640b945735bf7a9ecc8711192a911b1e51e55","0x1de460f363af910f51726def188f9004276bf4bc",0.198,1.2169788747e-8,16461891.293517493,141229737,775,"0x6feaaca950ef907b40027597f4be985fe125f745d88440b2745b52759550ab20"],[1798121194879,"buy","0xf4aaaec74056004ad77eece4ad7e0f75d04f29a4","0x1de460f363af910f51726def188f9004276bf4bc",0.1231663348386903,1.2498288485e-8,9886906.348336259,141229738,235,"0x97b59a5d79dbca7973e021bfe6c8eaaac2ae8e90440a535c97ffed34bcc60f99"],[1798121194879,"buy","0xc0e056cc84c4e69c076ca6f219b68752e7c5b068","0x1de460f363af910f51726def188f9004276bf4bc",0.07370167981570037,1.2696952063e-8,5792120.236923601,141229738,252,"0x181b22eaa6af0cbe555221a1791bdb9d8161fee7ac7e54ab3cc3ed2e4bbc73f8"],[1798121194880,"buy","0xafc65829f4c05dfb7d5d9fb2ec12e284b2f06c17","0x1de460f363af910f51726def188f9004276bf4bc",0.0934623282967789,1.2951133439e-8,7215528.748835369,141229738,269,"0x56f549f7595c005b19946fa48a2e6ef51268d5412890165868ec1f57560b340b"],[1798121194880,"buy","0xe91cb2888af0027dca923973acb9076f397547d5","0x1de460f363af910f51726def188f9004276bf4bc",0.09504196478282027,1.3212194127e-8,7192986.385299578,141229738,286,"0x068505aad10b2cf613f9a1dae93f6570351c1ca306655768e1254e2c236aaa35"],[1798121194881,"buy","0x75f20171a8bf55281b56e4a6a1775e92dd81f67d","0x1de460f363af910f51726def188f9004276bf4bc",0.06981005786970393,1.3405607371e-8,5193049.613567044,141229738,303,"0x72aabc5f27de54957414303e97aac1bdd625193c86b8b5098f932a5eda1a629e"],[1798121194881,"buy","0x99c4ccc5182c19a074c12a3d7c53182a96912679","0x1de460f363af910f51726def188f9004276bf4bc",0.1113016129959277,1.3716882249e-8,8125791.973037905,141229738,320,"0xc709e41a7f6985c0c85de41afd7aca8e897eca06484915b0bd7c48576506d5ab"],[1798121194882,"buy","0xfff5a1cff91cf25c35eaaca77dd21a07805a382a","0x1de460f363af910f51726def188f9004276bf4bc",0.08252125112381356,1.3949973967e-8,5905906.873234794,141229738,337,"0xdeb0813dff46c69338ab26abb3b13f915bb5a9c57b57df3e9b571d76454b5e32"],[1798121194882,"buy","0xd804d581fa8f92d2972612f82bc76c501f28f488","0x1de460f363af910f51726def188f9004276bf4bc",0.1457988024239174,1.4366601103e-8,10195896.917130914,141229738,354,"0x785b3dbca6edc9e0ec73c946e627edd83c078cfdcf4c8a3288557bc51dec9627"],[1798121194883,"buy","0x968971eb2f6ffe9705244ea9c36d2c744e5931e4","0x1de460f363af910f51726def188f9004276bf4bc",0.11583993320186455,1.470198951e-8,7890934.200562206,141229738,371,"0xf96cc9a9f0d9a886619bd836cf01ba1f29ab755cf786e6a334b5be7f75c116a4"],[1798121194885,"buy","0xa6d0ea8d727c1a65f767fd9a00b4002d5a76be54","0x1de460f363af910f51726def188f9004276bf4bc",0.07935603465078304,1.493398054e-8,5301994.930709658,141229738,388,"0x4f80ec20c927ca5bf6387e27268db4d6a85631cb0a04e0cec5a20931fd83c184"],[1798121194887,"buy","0x3de8b2875768074f960c8603d76aae60c00d5323","0x3de8b2875768074f960c8603d76aae60c00d5323",0.0001,1.4934274027e-8,6629.111840378113,141229738,426,"0x493e73563cecc809a7d8e8751843ee0721aa0b02f85068a8918af624e1bc2e46"],[1798121195247,"buy","0xa467e3908f3b20a1d965b120adda69aa88bac506","0xa467e3908f3b20a1d965b120adda69aa88bac506",0.0001,1.4934567518e-8,6628.981566000816,141229739,450,"0x600b7ea3123f9a2fb12ba721e1a84c95b4ee8e7fd4453604a615fd93b73a6ae0"],[1798121196229,"buy","0xa83b73f5644cde337b61da79589f10ea15548811","0x1de460f363af910f51726def188f9004276bf4bc",0.8514,1.7537880546e-8,52081557.251998894,141229741,10,"0x4de564195cc97e07c0a015ebcc291fce955aa4331e77e3b56b4b7a92c53cf037"],[1798121196239,"sell","0x06fb3ed0e6b295ce66e54cc63af29537eb923366","0x88e921deb5e041727c0e2d19362e26c449a0c3cd",0.7771290698919431,1.5082857206e-8,48756970.78233806,141229741,148,"0x60a7711cd64f00585ca1b00b877b68daf6ef5c841bf518f0fdf926c3d3714967"],[1798121196658,"buy","0x79c9554a5f8952e67ea4f988b5dd3b93428d1425","0x79c9554a5f8952e67ea4f988b5dd3b93428d1425",0.253131984,1.583869783e-8,16213645.423802402,141229742,336,"0x121339e33019f609f6a5443513c38a48ede863d1dc264e9d2283e02b3fd3e34a"],[1798121196660,"buy","0x48f5c9d5f5effa3c4da430fa7af3e7d0e7d48f77","0x3508dca95a64c9378cb07ef6f40553a50905372a",0.0099,1.5868634258e-8,618216.9058588666,141229742,522,"0x1fb01911084c1adf301be5c62d2dcd6416ed79c94cb72e96b4e52df374ff3e8a"],[1798121197085,"sell","0x6905ab55d5e862906c50a7678e5437951ff9a6c8","0x1de460f363af910f51726def188f9004276bf4bc",0.967888794445301,1.2994037426e-8,68779268.76586033,141229743,46,"0x47b29234f734c9a19f9e608c0b7367d0602d482be396051fcab360756cb8c540"],[1798121197097,"buy","0x850df7b58dba3ffece4555aacd88bc86d530d8ef","0x1de460f363af910f51726def188f9004276bf4bc",0.198,1.3541737672e-8,14777165.248922365,141229743,424,"0x2bcc51d3477169898814f8b696a8152dacb6862c00e7f3c2291a7d2aa500de58"],[1798121197102,"buy","0xdebf8c7573dc2ad4272d1ba78070a6e5a0830f4f","0x1de460f363af910f51726def188f9004276bf4bc",0.05187438172744992,1.3687099683e-8,3772204.37796232,141229743,564,"0x54afad75f015d66d5b8b81dc750a178633c935966d5b5e296550e40ec9f34f2e"],[1798121197104,"buy","0xbe7e3135545fb9ab67916548c26f3b3abe974c85","0x1de460f363af910f51726def188f9004276bf4bc",0.04712561827255009,1.3819827461e-8,3392229.526789854,141229743,581,"0x017c1ec24b87f2029215778fe2f51c3d88d8bbdd4f53b6dbf414a5a47fe93039"]];
const JACKY_ADDR = '0x0adec217c9ffb729bf1302e8551bbaeccbad7777';
function runLaunchBundle(rows) {
    const fa = new FA({}, { info() {}, warn() {}, error() {} });
    fa.registerToken(JACKY_ADDR, { createdAtMs: rows[0][0], totalSupply: 1e9, symbol: 'JACKY', creatorAddress: rows[0][2], platform: 'flap' });
    for (const r of rows) {
        fa.processTick({
            token_address: JACKY_ADDR, trade_type: r[1], sender_address: r[2], trader_address: r[3],
            bnb_amount: r[4], price_bnb: r[5], token_amount: r[6], block_number: r[7], log_index: r[8],
            tx_hash: r[9], timestamp: r[0], platform: 'flap',
        }, {});
    }
    const now = rows[rows.length - 1][0] + 1;
    return { fa, now };
}
check('F1 JACKY 真实 pre-fire：block 737(10 户 2.1049) vs 738(尘线剔 0.0001 后 10 户 0.9901) 10:10 并列按首买 BNB 取 737 → 39.1', () => {
    const { fa, now } = runLaunchBundle(JACKY_PRE);
    const f = fa.buildFactorMap(JACKY_ADDR, now);
    assert.strictEqual(f.launchBundleClusterSize, 10);
    assert.strictEqual(f.launchBundleClusterSharePct, 39.1);
});
check('F2 若 738 第 11 钱包累计达到尘线 0.015（加 0.0149 非首买且同额减 741 保持总买 5.3866）→ 改选 738 → 18.4 / size 11', () => {
    const w11 = '0x3de8b2875768074f960c8603d76aae60c00d5323';
    const base = JACKY_PRE.map((r) => r.slice());
    const r741 = base.find((r) => r[7] === 141229741 && r[1] === 'buy');
    r741[4] = Number((r741[4] - 0.0149).toFixed(6));
    assert.strictEqual(r741[4], 0.8365);
    // 同钱包非首买 0.0149（block 739），使 _launchWalletBuys 累计=0.015 过尘线；首买 BNB 仍 0.0001（分子不改）
    base.push([1798121195247, 'buy', w11, w11, 0.0149, 1.4934567518e-8, 9977.0112925, 141229739, 451, '0xtweak-w11-nonfirst']);
    base.sort((a, b) => a[7] - b[7] || a[8] - b[8]);
    const total = base.filter((r) => r[1] === 'buy').reduce((s, r) => s + r[4], 0);
    assert.ok(Math.abs(total - 5.386566) < 1e-5, `总买保持 5.386566，实得 ${total}`);
    const { fa, now } = runLaunchBundle(base);
    const f = fa.buildFactorMap(JACKY_ADDR, now);
    assert.strictEqual(f.launchBundleClusterSize, 11);
    assert.strictEqual(f.launchBundleClusterSharePct, 18.4);
});
check('F3 分子=块内合格钱包首买 BNB 合计（总买不变、首买 0.0001→0.015 时 738 得 18.7 而非 18.4）', () => {
    const base = JACKY_PRE.map((r) => r.slice());
    for (const r of base) if (r[7] === 141229738 && r[1] === 'buy' && r[4] === 0.0001) r[4] = 0.015;
    const r741 = base.find((r) => r[7] === 141229741 && r[1] === 'buy');
    r741[4] = Number((r741[4] - 0.0149).toFixed(6)); // 保持分母不变
    const { fa, now } = runLaunchBundle(base);
    const f = fa.buildFactorMap(JACKY_ADDR, now);
    assert.strictEqual(f.launchBundleClusterSize, 11);
    assert.strictEqual(f.launchBundleClusterSharePct, 18.7);
});

console.log('G. 零新 FA 键');
check('G1 launchBundleClusterSharePct 为 FA 既有键在场；本改动未新增 FA 键', () => {
    const keys = new FA({}).getFactorKeys();
    assert.ok(keys.has(KEY), `FA 既有键 ${KEY} 在场`);
});

console.log(`\n_test_mm_early_launch_bundle_cluster_dom_arm: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
