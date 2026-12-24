#!/usr/bin/env node
'use strict';
/**
 * Golden G1（loop-20261224-wp-g1）新 pointType `quiet_hold_low_turnover` 单测（零 DB 零网络）：
 *   A. 注册表：PT331 / FP182 / SPT8 不变 / 29 类型 / index 23（unfired_low_activity 之后、high_hold_retail 之前）/
 *      active:true / label 逐字 / condition 3 纯 AND / policy 全直通（buyPoint:'skip'）/ 无 premise/exempt/tpa /
 *      不入做市类型清单 / assertPointTypesValid 通过 / 实验级有效激活表缺省 true 且可显式关
 *   B. condition 真值表：三边界恰线/越界、缺键/null fail-closed、快照引用键
 *   C. 分类排位：同时命中 high_hold_retail / early_pullback_hold_refined 时优先归本类型；早于本类型的活跃类型不受影响
 *   D. 门层联锁：resolveGateActivation / gateUsage 全关（bp skip 而非 stuffingOnly）/ decideGateLayer 全 policy_pass 零门行不报错
 *   E. 红线 14：注册表不触碰 preFilter；主包无专属买腿绑定；主包首回合 age 并集仍 [0.05, ∞) 不被本类型 300s 抬升
 *   F. 短名/导出常量/源码锁
 *
 * 用法：node test/_test_quiet_hold_low_turnover_type.cjs
 */
'use strict';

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
const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));

const ID = 'quiet_hold_low_turnover';
const LABEL = '安静站住·低换手（成熟低位低换手）';
const COND = 'tokenAgeSec >= 300 AND minMcap180s >= 10 AND actTotalBnb60s <= 1';
const POLICY = {
    factorCheckArms: 'skip',
    factorCheckArmActivate: ['quiet_hold_mcap_low', 'quiet_hold_top2_concentrated'],
    actFront: 'pass',
    cheatCheck: 'skip',
    buyPoint: 'skip',
};
const GOOD = { tokenAgeSec: 300, minMcap180s: 10, actTotalBnb60s: 1 };

let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; console.log('  ✓', name); }
    catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const T = R.POINT_TYPES.find((t) => t.id === ID);
const ce = new ConditionEvaluator();

// ─────────── A. 注册表 ───────────
console.log('A. 注册表');
check('A1 版本 PT330 / FP181 原生 / SPT8 不变；类型数 29；index 23：unfired_low_activity → quiet_hold_low_turnover → high_hold_retail；id 唯一', () => {
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT332');
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP182');
    assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
    assert.strictEqual(R.POINT_TYPES.length, 29);
    const ids = R.POINT_TYPES.map((t) => t.id);
    assert.strictEqual(ids.indexOf(ID), 23);
    assert.strictEqual(ids[22], 'unfired_low_activity');
    assert.strictEqual(ids[24], 'high_hold_retail');
    assert.ok(ids.indexOf('high_hold_retail') < ids.indexOf('early_pullback_hold_refined'), '须在 early_pullback_hold_refined 之前');
    assert.strictEqual(new Set(ids).size, 29);
    assert.strictEqual(ids[ids.length - 1], 'normal');
});
check('A2 active:true 缺省激活 / label 逐字 / condition 3 纯 AND / policy 逐字（armed 两臂 + buyPoint:skip）', () => {
    assert.ok(T, '注册表缺 quiet_hold_low_turnover');
    assert.strictEqual(T.active, true);
    assert.strictEqual(T.label, LABEL);
    assert.strictEqual(T.condition, COND);
    assert.strictEqual(R.QUIET_HOLD_LOW_TURNOVER_CONDITION, COND);
    assert.strictEqual(T.condition.split(' AND ').length, 3);
    assert.ok(!/\bOR\b/.test(T.condition));
    assert.deepStrictEqual(T.policy, POLICY);
    assert.ok(!Object.prototype.hasOwnProperty.call(T, 'premise'), '无 premise');
    assert.ok(!Object.prototype.hasOwnProperty.call(T.policy, 'factorCheckArmExempt'));
    assert.ok(!Object.prototype.hasOwnProperty.call(T.policy, 'tpaCheck'));
    assert.deepStrictEqual(Object.keys(T.policy).sort(), ['actFront', 'buyPoint', 'cheatCheck', 'factorCheckArmActivate', 'factorCheckArms']);
});
check('A3 assertPointTypesValid 通过 FA 真键集；condition 校验通过（三键均在 FA 键域）', () => {
    const keys = new FA({}).getFactorKeys();
    for (const k of ['tokenAgeSec', 'minMcap180s', 'actTotalBnb60s']) assert.ok(keys.has(k), `FA 缺键 ${k}`);
    assert.doesNotThrow(() => R.assertPointTypesValid([...keys]));
    assert.strictEqual(ce.validateCondition(ce.parseCondition(T.condition), keys).valid, true);
});
check('A4 不入做市类型清单（MM_BUY / MM_SHAPE_EXEMPT / SLAM_NO_COVER）；其它类型 policy 不被本类型改动影响', () => {
    assert.strictEqual(MM.isMarketMakerBuyType(ID), false);
    assert.ok(!MM.MARKET_MAKER_BUY_TYPES.includes(ID));
    assert.strictEqual(MMS.isMmShapeExemptBuyType(ID), false);
    assert.ok(!FA.SLAM_NO_COVER_TYPES.includes(ID));
    assert.ok(!MM.MARKET_MAKER_BUY_TYPES.some((t) => t === ID));
});
check('A5 实验级有效激活表：缺键回落 default true；显式 false 可停用（旧实验 config 不写该键=直接生效）', () => {
    const effDefault = R.effectivePointTypeActive(null);
    assert.strictEqual(effDefault[ID], true);
    assert.strictEqual(R.effectivePointTypeActive({ steady_trend_climb: true })[ID], true);
    assert.strictEqual(R.effectivePointTypeActive({ [ID]: false })[ID], false);
    assert.strictEqual(R.effectivePointTypeActive({ [ID]: true })[ID], true);
    assert.strictEqual(R.classifyPointType(GOOD, effDefault).type, ID);
});

// ─────────── B. condition 真值表 ───────────
console.log('B. condition 真值表与边界');
check('B1 恰线全过 true（300 / 10 / 1 均含边界）；各边界越界 false', () => {
    assert.strictEqual(ce.evaluate(COND, GOOD), true);
    assert.strictEqual(ce.evaluate(COND, { tokenAgeSec: 299.99, minMcap180s: 10, actTotalBnb60s: 1 }), false, 'age < 300 不命中');
    assert.strictEqual(ce.evaluate(COND, { tokenAgeSec: 300, minMcap180s: 9.99, actTotalBnb60s: 1 }), false, 'minMcap180s < 10 不命中');
    assert.strictEqual(ce.evaluate(COND, { tokenAgeSec: 300, minMcap180s: 10, actTotalBnb60s: 1.01 }), false, 'act60 > 1 不命中');
    assert.strictEqual(ce.evaluate(COND, { tokenAgeSec: 300.01, minMcap180s: 10.01, actTotalBnb60s: 0 }), true, '0 换手有证据零值命中');
    assert.strictEqual(ce.evaluate(COND, { tokenAgeSec: 1000, minMcap180s: 100, actTotalBnb60s: 0.001 }), true, '远离边界命中');
});
check('B2 缺键 / null fail-closed（裸比较恒 false）；非有限/字符串不冒充命中', () => {
    for (const k of Object.keys(GOOD)) {
        const f = { ...GOOD };
        delete f[k];
        assert.strictEqual(ce.evaluate(COND, f), false, `缺键 ${k} 须 false`);
        assert.strictEqual(ce.evaluate(COND, { ...GOOD, [k]: null }), false, `null ${k} 须 false`);
        assert.strictEqual(ce.evaluate(COND, { ...GOOD, [k]: NaN }), false, `NaN ${k} 须 false`);
        assert.strictEqual(ce.evaluate(COND, { ...GOOD, [k]: String(GOOD[k]) }), false, `字符串 ${k} 须 false`);
    }
    assert.strictEqual(ce.evaluate(COND, {}), false);
});
check('B3 分类快照=条件引用三键（按条件出现序）；label 随分类产物', () => {
    const r = R.classifyPointType(GOOD, R.effectivePointTypeActive(null));
    assert.strictEqual(r.type, ID);
    assert.strictEqual(r.label, LABEL);
    assert.strictEqual(r.version, R.POINT_TYPE_VERSION);
    assert.deepStrictEqual(r.snapshot, { tokenAgeSec: 300, minMcap180s: 10, actTotalBnb60s: 1 });
    assert.deepStrictEqual(Object.keys(r.snapshot), ['tokenAgeSec', 'minMcap180s', 'actTotalBnb60s']);
});

// ─────────── C. 分类排位 ───────────
console.log('C. 分类排位');
check('C1 同时满足 quiet + high_hold_retail + early_pullback_hold_refined 时优先归 quiet（排在两者之前）', () => {
    const frame = {
        // quiet
        tokenAgeSec: 300, minMcap180s: 10, actTotalBnb60s: 1,
        // high_hold_retail（其余条件键补足）
        relTrades180s: 6, marketCap: 20, holdersExDust: 15,
        famousLifetimeBuyN: 2, smartLifetimeBuyN: 0, firstBlockBuySupplyPct: 20,
        maxBlockBuyWallets: 0, maxBlockBuyCircPct: 0, postSweepMedBlockBuyBnb: 0.1,
        actTotalBnb30s: 1, anchorTickIsBuy: 1, chg5Pct: 1, fallLegSec: 5, riseLegAmplPct: 10,
        // early_pullback_hold_refined
        athVsFloorPct: 200, maxDrawdownFromPeakPct: 40, mcapFromPeakPct: 30,
        postPeakLowAgeSec: 20, reboundFromPostPeakLowPct: 5, upLegNetBnb: 8,
        waveBuyerStillLongPct: 80, buyTickBnb: 0.2,
    };
    const effAll = R.effectivePointTypeActive(null);
    const r = R.classifyPointType(frame, effAll);
    assert.strictEqual(r.type, ID, '应优先归 quiet_hold_low_turnover');
    // 反证：显式停用 quiet（并开启注册表缺省停用的 high_hold_retail）后，同帧落到 high_hold_retail
    //（证明 quiet 确为前置优先，而非 high_hold_retail 条件不满足）
    const effOff = { ...effAll, [ID]: false, high_hold_retail: true };
    assert.strictEqual(R.classifyPointType(frame, effOff).type, 'high_hold_retail');
});
check('C2 早于本类型的活跃类型（强势做市/有机/HMCT/普通做市/早买确认/后段做市）优先权不受影响', () => {
    const ids = R.POINT_TYPES.map((t) => t.id);
    for (const earlier of ['market_maker_rhythm_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover',
        'market_maker_regular_pit', 'mm_early_confirm', 'market_maker_late_pit']) {
        assert.ok(ids.indexOf(earlier) < ids.indexOf(ID), `${earlier} 须排在 quiet 之前`);
    }
    // 用普通做市币判据 + quiet 三键同帧：应归普通做市币（更早）
    const mmFrame = {
        tokenAgeSec: 300, minMcap180s: 10, actTotalBnb60s: 1,
        actTotalBnb: 3, tradesPerSecSinceLaunch: 2, blockGapLe1Pct16: 90, bundle2WalletBnbSharePct: 70,
        firstBlockBuySupplyPct: 10, launchBundleClusterSharePct: 20, currentVsLaunchPct: 120,
        tradedBlkCount: 20, minMaxBlockSpan: 10,
    };
    const r = R.classifyPointType(mmFrame, R.effectivePointTypeActive(null));
    assert.strictEqual(r.type, 'market_maker_regular_pit');
});

// ─────────── D. 门层联锁 ───────────
console.log('D. 门层联锁（armed 两臂 policy）');
check('D1 resolveGateActivation：fp skip + 两显式激活臂 / af pass / cheat skip / bp skip（不是 stuffingOnly）；仅 usage.fp=true', () => {
    const act = GL.resolveGateActivation(T.policy);
    assert.strictEqual(act.fp, 'skip');
    assert.deepStrictEqual(act.fpActiveArms, ['quiet_hold_mcap_low', 'quiet_hold_top2_concentrated']);
    assert.strictEqual(act.af, 'pass');
    assert.strictEqual(act.cheat, 'skip');
    assert.strictEqual(act.bp, 'skip');
    assert.deepStrictEqual(GL.gateUsage(act), { fp: true, tpa: false, af: false, cheat: false, bp: false });
});
check('D2 decideGateLayer：armed 两臂 FP assessed 放行 + AF/cheat/BP 全 policy_pass、pass=true、writeBpRow=false', () => {
    const act = GL.resolveGateActivation(T.policy);
    const r = GL.decideGateLayer({
        activation: act,
        prep: { ok: true, complete: true, anchorTickCount: 10 },
        fp: { status: 'assessed', pass: true, reason: null, version: FP.FACTOR_PREBUY_VERSION, arms: [], gates: [], rawHits: [] },
        tpa: null, af: null, cheat: null, bp: null,
    });
    assert.strictEqual(r.pass, true);
    assert.strictEqual(r.primary, null);
    assert.strictEqual(r.writeBpRow, false);
    assert.strictEqual(r.sections.factorCheck.status, 'assessed');
    assert.strictEqual(r.sections.factorCheck.pass, true);
    assert.strictEqual(r.sections.actFrontGate.status, 'policy_pass');
    assert.strictEqual(r.sections.cheatCheck.status, 'policy_pass');
    assert.strictEqual(r.sections.buyPoint.status, 'policy_pass');
    assert.strictEqual(r.sections.buyPoint.policy, 'buyPoint:skip');
});
check('D3 decideGateLayer：即使 prep 失败（缺历史/取数失败）本类型也不因 BP 门拒（usage.bp=false）', () => {
    const act = GL.resolveGateActivation(T.policy);
    const r = GL.decideGateLayer({
        activation: act,
        prep: { ok: false, status: 'insufficient_history', reason: 'ring_partial' },
        fp: null, tpa: null, af: null, cheat: null, bp: null,
    });
    assert.strictEqual(r.pass, true);
    assert.strictEqual(r.sections.buyPoint.status, 'policy_pass');
});

// ─────────── E. 红线 14（preFilter） ───────────
console.log('E. 红线 14 preFilter');
check('E1 注册表不触碰 preFilter（源码无 extractBuyRangeFromCondition / setPreFilter）', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
    assert.ok(!/extractBuyRangeFromCondition|setPreFilter/.test(src), '注册表不得触碰 preFilter');
});
check('E2 重分类式：主包无任何买腿绑定 quiet（不新增策略包腿）；条件 age 区间若被提取为 {minAgeMinutes:5} 也不进入主包并集', () => {
    assert.strictEqual(PACK_DEFINITION.buyLegs.some((l) => l.pointType === ID), false, '不得新增专属买腿');
    assert.deepStrictEqual(ConditionEvaluator.extractBuyRangeFromCondition(COND), { minAgeMinutes: 5 });
    const firstLegs = PACK_DEFINITION.buyLegs.filter((l) => !l.buyPhase || l.buyPhase === 'first');
    const ranges = firstLegs.map((l) => (l.condition ? ConditionEvaluator.extractBuyRangeFromCondition(l.condition) : null)).filter(Boolean);
    assert.strictEqual(firstLegs.length, 19);
    assert.strictEqual(ranges.length, 19);
    const lo = Math.min(...ranges.map((r) => r.minAgeMinutes ?? -Infinity));
    const hi = Math.max(...ranges.map((r) => r.maxAgeMinutes ?? Infinity));
    assert.strictEqual(lo, 0.05, '首回合 age 并集下界仍 0.05 分钟（3s）不被 300s 抬升');
    assert.strictEqual(hi, Infinity, '首回合 age 并集上界仍 ∞');
});

// ─────────── F. 短名 / 模板 / 源码锁 ───────────
console.log('F. 短名 / 源码锁');
check('F1 收益页短名表收录 quiet_hold_low_turnover → 安静站住（≤4 全角宽、无拉丁字母、不与既有短名重复）', () => {
    const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_token_returns.js'), 'utf8');
    assert.ok(/quiet_hold_low_turnover:\s*'安静站住',/.test(js));
    const m = js.match(/const POINT_TYPE_SHORT = \{([\s\S]*?)\n\};/);
    assert.ok(m, '缺 POINT_TYPE_SHORT 表');
    const names = [...m[1].matchAll(/:\s*'([^']+)'\s*,/g)].map((x) => x[1]);
    assert.strictEqual(names.filter((n) => n === '安静站住').length, 1, '短名互不重复');
});
check('F2 源码锁：版本行 PT330 + 注册条目条件/策略字面在场 + 顺序位于 unfired_low_activity 与 high_hold_retail 之间', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
    assert.ok(/const POINT_TYPE_VERSION = 'PT332';/.test(src));
    assert.ok(src.includes(`id: '${ID}'`));
    assert.ok(src.includes(`condition: QUIET_HOLD_LOW_TURNOVER_CONDITION,`));
    assert.ok(src.includes("buyPoint: 'skip',"));
    const iU = src.indexOf("id: 'unfired_low_activity'");
    const iN = src.indexOf(`id: '${ID}'`);
    const iH = src.indexOf("id: 'high_hold_retail'");
    assert.ok(iU > 0 && iN > iU && iH > iN, '源码顺序：unfired_low_activity < quiet < high_hold_retail');
});

console.log(`\nGolden G1 quiet_hold_low_turnover 类型单测：${pass} 通过，${fail} 失败`);
if (fail > 0) process.exitCode = 1;
