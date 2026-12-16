#!/usr/bin/env node
/**
 * T267 老票临买复热臂单测（2026-11-30 用户裁定「把 ≥300s ∧ 近30s热（a30≥0.3）这一批
 * 滤掉吧」+「只针对 持续上涨趋势 这一臂」——ODDCAT 0x84ff…7777 案）——零 DB 零网络。
 *
 * 覆盖：
 *   A. FA 两键既有性：tokenAgeSec / actTotalBnb30s 在 getFactorKeys 探针（臂不新增键，
 *      判据=fire 因子表透传零取数）
 *   B. 臂判据真值表：age 边界 299.9/300、act30 边界 0.2999/0.3、单键 null fail-open、
 *      trace 键（命中带 ageSec/act30Bnb）
 *   C. 激活范围（wash 同款显式激活臂）：无 allow 恒算展示不拦；armClass=cheat 不激活；
 *      allow 含 late_reheat 才拦；C5a 用户裁定防线=注册表全类型仅 steady 激活
 *   D. 版本 / 常量线值 / 门行值与类别 / FactorBuilder 快照透传 / 源码口径
 */
'use strict';

const assert = require('assert');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FourMemeFactorAggregator = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const FactorBuilder = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'FactorBuilder.js'));
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));

let passed = 0, failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}

const T0 = 1790802000000;
function newFA() {
    const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
    fa.registerToken('0xtoken', { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
    return fa;
}

console.log('A. FA 两键既有性（臂不新增键——fire 因子表透传零取数）');
{
    const fa = newFA();
    const keys = new Set(fa.getFactorKeys ? fa.getFactorKeys() : Object.keys(fa.buildFactorMap('0xtoken', T0 + 1000)));
    check('A1 getFactorKeys 探针含 tokenAgeSec / actTotalBnb30s',
        () => assert.ok(['tokenAgeSec', 'actTotalBnb30s'].every((k) => keys.has(k))));
}

console.log('B. 臂判据真值表（age≥300 ∧ act30≥0.3）');
{
    const arm = FP.armLateReheat;
    check('B1 age 边界：299.9 不拦 / 300 拦；act30 边界：0.2999 不拦 / 0.3 拦',
        () => {
            assert.strictEqual(arm({ tokenAgeSec: 299.9, actTotalBnb30s: 0.3 }).hit, false);
            assert.strictEqual(arm({ tokenAgeSec: 300, actTotalBnb30s: 0.3 }).hit, true);
            assert.strictEqual(arm({ tokenAgeSec: 300, actTotalBnb30s: 0.2999 }).hit, false);
            assert.strictEqual(arm({ tokenAgeSec: 300, actTotalBnb30s: 0.3 }).hit, true);
        });
    check('B2 单键 null / 键缺席 / 入参 null = fail-open 不拦（宁漏不冒充）',
        () => {
            assert.strictEqual(arm({ tokenAgeSec: 300, actTotalBnb30s: null }).hit, false);
            assert.strictEqual(arm({ tokenAgeSec: null, actTotalBnb30s: 0.3 }).hit, false);
            assert.strictEqual(arm({}).hit, false);
            assert.strictEqual(arm(null).hit, false);
        });
    check('B3 trace 键：命中带 ageSec/act30Bnb；未命中 null 键照实',
        () => assert.deepStrictEqual(
            arm({ tokenAgeSec: 395.2, actTotalBnb30s: 0.8055 }),
            { hit: true, ageSec: 395.2, act30Bnb: 0.8055 }));
    check('B4 案源本尊 ODDCAT fire 快照形状命中（age 395.2 / act30 0.8055）',
        () => assert.strictEqual(arm({ tokenAgeSec: 395.2, actTotalBnb30s: 0.8055 }).hit, true));
}

console.log('C. 激活范围（wash 同款显式激活臂：allow 才拦）');
{
    const base = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: { activity: { nearTail10BuyN: 3 } }, cheatDerived: {} });
    const LR_FIX = { tokenAgeSec: 395.2, actTotalBnb30s: 0.8055 };
    const r1 = FP.evaluateFactorPreBuy(base(), { trendFactors: LR_FIX });
    const s1 = r1.gates.find((g) => g.id === 'late_reheat');
    check('C1 无 allow：命中照算展示（hit 真）但恒不激活不拦、pass=true',
        () => assert.deepStrictEqual([r1.pass, s1.hit, s1.activated, s1.blocked, s1.category], [true, true, false, false, 'liquidity']));
    const r2 = FP.evaluateFactorPreBuy(base(), { armClass: 'cheat', trendFactors: LR_FIX });
    const s2 = r2.gates.find((g) => g.id === 'late_reheat');
    check('C2 armClass=cheat：不激活（' + "'all'/'cheatOnly' 拦截集零变化" + '）',
        () => assert.deepStrictEqual([r2.pass, s2.activated, s2.blocked], [true, false, false]));
    const r3 = FP.evaluateFactorPreBuy(base(), { armAllow: ['late_reheat'], trendFactors: LR_FIX });
    const s3 = r3.gates.find((g) => g.id === 'late_reheat');
    check('C3 allow 激活：拒 late_reheat、门行三元组全真',
        () => assert.deepStrictEqual([r3.pass, r3.reason, r3.arms, s3.hit, s3.activated, s3.blocked],
            [false, 'late_reheat', ['late_reheat'], true, true, true]));
    // C4 allow 只有 wash：lateReheat 命中不拦（显式激活集外的臂照算照显不拦）
    const r4 = FP.evaluateFactorPreBuy(base(), { armAllow: ['wash_wallet_cluster'], trendFactors: LR_FIX });
    const s4 = r4.gates.find((g) => g.id === 'late_reheat');
    check('C4 allow 仅 wash：lateReheat 命中不拦（激活集外）',
        () => assert.deepStrictEqual([r4.pass, s4.hit, s4.activated, s4.blocked], [true, true, false, false]));
    // C5a 用户裁定防线（2026-11-30「只针对 持续上涨趋势 这一臂」）：注册表全部 pointType
    // policy 中，late_reheat 只允许出现在 steady_trend_climb 的 factorCheckArmActivate
    const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
    const reg = R.getPointTypeRegistry ? R.getPointTypeRegistry() : (R.POINT_TYPES || R.registry || null);
    if (reg && typeof reg === 'object') {
        const pts = Array.isArray(reg) ? reg : Object.values(reg);
        check('C5a 用户裁定：late_reheat 仅 steady 家族（steady_trend_climb/suspected_weak_zhuang/smart_money_trend_climb〔T305 起 steady 子集类型〕）激活，其它类型激活集零命中',
            () => {
                for (const pt of pts) {
                    if (!pt || !pt.policy) continue;
                    const act = pt.policy.factorCheckArmActivate || [];
                    if (pt.id === 'smart_money_trend_climb' || pt.id === 'steady_trend_climb' || pt.id === 'suspected_weak_zhuang') {
                        assert.ok(act.includes('late_reheat'), 'steady/弱庄 必须激活');
                    } else {
                        assert.ok(!act.includes('late_reheat'), `类型 ${pt.id} 激活了 late_reheat（用户裁定禁止）`);
                    }
                }
            });
    }
    // C5 resolveGateActivation：steady policy（含 late_reheat）→ fpActiveArms
    const act = GL.resolveGateActivation({ factorCheckArms: 'skip', factorCheckArmActivate: ['wash_wallet_cluster', 'late_reheat'], actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' });
    check('C5 policy 映射：fpActiveArms 含 wash+late_reheat（armed 组合）',
        () => assert.deepStrictEqual([act.fp, act.fpActiveArms], ['skip', ['wash_wallet_cluster', 'late_reheat']]));
    // C6 门行值与类别
    const s6 = r3.gates.find((g) => g.id === 'late_reheat');
    check('C6 门行展示值：票龄/近30s + liquidity 类别',
        () => assert.deepStrictEqual([s6.value, s6.category, s6.id], ['票龄395.2s 近30s0.8055B', 'liquidity', 'late_reheat']));
}

console.log('D. 版本 / 常量 / 快照透传 / 源码口径');
{
    check('D1 FP 版本=FP58（T267 老票临买复热现行）', () => assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP100'));
    check('D2 常量线值：age=300 / act30=0.3',
        () => assert.deepStrictEqual([FP.LATE_REHEAT_MIN_AGE_SEC, FP.LATE_REHEAT_MIN_ACT30_BNB], [300, 0.3]));
    const fb = FactorBuilder.buildFactorValuesForTimeSeries({ tokenAgeSec: 395.2, actTotalBnb30s: 0.8055 });
    const fbNull = FactorBuilder.buildFactorValuesForTimeSeries({});
    check('D3 FactorBuilder 快照透传（键在场 ?? null——缺键不丢键）',
        () => {
            assert.deepStrictEqual([fb.tokenAgeSec, fb.actTotalBnb30s], [395.2, 0.8055]);
            assert.deepStrictEqual([fbNull.tokenAgeSec, fbNull.actTotalBnb30s], [null, null]);
        });
    const src = require('fs').readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
    check('D4 源码口径：常量 + ACTIVATION_ONLY 含 late_reheat + GATE_ARM_CODES 注册',
        () => {
            assert.ok(src.includes('const LATE_REHEAT_MIN_AGE_SEC = 300;'));
            assert.ok(src.includes('const LATE_REHEAT_MIN_ACT30_BNB = 0.3;'));
            assert.ok(src.includes("'late_reheat'") && src.includes("late_reheat: ['late_reheat']"));
        });
    check('D5 ACTIVATION_ONLY_ARM_CODES 含 late_reheat（不进常规臂链）',
        () => assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has('late_reheat')));
}

console.log(`\n老票临买复热臂单测：${passed} 通过，${failed} 失败`);
process.exit(failed > 0 ? 1 : 0);
