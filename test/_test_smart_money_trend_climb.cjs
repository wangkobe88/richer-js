#!/usr/bin/env node
/**
 * T305「聪明钱买过的持续上涨」独立点位类型 smart_money_trend_climb 单测（PT138；2026-12-05 用户看完两张
 * 拉盘团伙亏损票〔v102 虚拟实验 幸运羊 0xddac1b96ad14827874763c3d8005a50caa847777 + w1102 回测 Qmini
 * 0xbd02010785c4dd5e0899a2c0478c82ed9c517777〕与三窗数据后裁定「如果说有聪明钱的币还是效果明显高一截，
 * 那可以把聪明钱买过后形成上涨趋势，单独拎出来作为一个 point Type（持续上涨臂的判断条件，增加聪明钱买过
 * 作为条件就好），单独进行观测，其它再逐步找优化空间」）——零 DB 零网络。
 *
 * 类型：判据 = steady 判据全文 ∧ smartLifetimeBuyN >= 1；排疑似弱庄币之后、steady 之前；policy ≡ steady
 * （同一份常量）。定位 = 纯观测拆分，买侧零行为变化。
 *
 * 覆盖：
 *   A. 注册表形状：条目 / 排位 / active / label / 版本；判据 ≡ 常量 + 一条子句（单一真相源）；policy ≡ steady 逐字
 *      （弱庄 ≡ steady 不变式保持）；显式激活臂清单全文锁 + 激活面 = 持续上涨家族三类型；启动防线（未知因子三防线）
 *   B. 分类真值表：聪明钱计数边界 / null·缺席·NaN / snapshot 键；★子集性暴力对拍（停用新类型 ⟺ 落回 steady）；
 *      ★弱庄优先认领不变（新类型不得分走弱庄票）
 *   C. 案源帧回归（引擎落库真实快照转写）：幸运羊 / Qmini → steady；HOPE / MAI / 김현식 → 新类型；
 *      停用新类型时五张全部回落 steady（= 各自落库类型=零行为变化）
 *   D. 实验级激活（T242）：存量实验显式激活表未列本类型 → 注册表缺省激活；停用本类型 = 合并回 steady；
 *      ★停用 steady = P19 专属腿不组装（引擎过滤源码锁）——两类都没信号；主包无腿绑本类型
 *   E. ★买侧零行为变化的机制证明（门层等价）：同一帧下新类型 policy 与 steady policy 经引擎分派 → 因子门结论
 *      逐门相同（含六条显式激活臂的命中帧：rise_leg_too_short / rise_leg_start_high / tiny_buy_crowd / dev_unwound /
 *      late_reheat / crowd_buy_in）+ 随机帧对拍；门层激活解析全等；突变反证 = 新类型 policy 任一维走样即不等价
 *   F. 主包不变：P19 仍绑 steady_trend_climb、P19 判据 ≡ 常量（T247 判据对齐改由常量承载）
 *   G. 源码锁 / 页面短名锁
 *
 * 用法：node test/_test_smart_money_trend_climb.cjs
 */
'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const FAmod = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));

/** 求值器构造（ConditionEvaluator 具名导出或 default 导出皆可） */
const ConditionEvaluatorCtor = (m) => m.ConditionEvaluator || m.default || m;
let passed = 0, failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}

const NEW = 'smart_money_trend_climb', STEADY = 'steady_trend_climb', WEAK = 'suspected_weak_zhuang';
const by = Object.fromEntries(R.POINT_TYPES.map((t) => [t.id, t]));
const neo = by[NEW], steady = by[STEADY], weak = by[WEAK];
// T313 续二十五（PT149）：仅持续上涨激活的臂（R.STEADY_ONLY_ARM_ACTIVATE）不进本类型——本类型 ≡ 持续上涨去掉这些臂（家族公共清单）
const familyOfSteady = () => ({ ...steady.policy, factorCheckArmActivate: steady.policy.factorCheckArmActivate.filter((c) => !R.STEADY_ONLY_ARM_ACTIVATE.includes(c)) });
const ids = R.POINT_TYPES.map((t) => t.id);
// PT216：famous/smart/steady 三类型注册表缺省关；分类判据真值测试显式恢复 PT215 口径逐类型激活表（仅 solo/unfired/hhr 关）
const REG_OLD = Object.fromEntries(ids.map((id) => [id, !['strongbacker_solo_dance', 'unfired_low_activity', 'high_hold_retail'].includes(id)]));
/** steady 现行显式激活臂清单（全文锁——T313 续三十五起末位 mm_holder_stall；改清单须同步这里与各臂单测） */
const STEADY_ALLOW = ['wash_wallet_cluster', 'fam_holding_thin', 'fam_holding_dumping', 'holder_trend_loss',
    'split_buy_mid', 'gap_split_shape', 'late_reheat', 'crowd_buy_in', 'rise_leg_too_short', 'rise_leg_start_high',
    'tiny_buy_crowd', 'dust_padded_crowd', 'launch_bundle_dom', 'dev_unwound', 'mm_holder_stall'];

// steady 判据全文命中的因子表（不含聪明钱键——= 名单未加载 / 无聪明钱买过的 steady 帧）
const TREND = {
    tokenAgeSec: 120, currentVsLaunchPct: 55, priceMa60SlopePct: 20, actTotalBnb30s: 1.2, athVsFloorPct: 100,
    actTotalBnb: 0.5, chg10Pct: 5, chg30Pct: 12, anchorTickIsBuy: 1,
    mcapFromPeakPct: 10, launchMinVsFloorPct: 5, lifetimeBuyVolumeBnb: 6,
    sinceLastFamousBigBuySec: null, quietSpanMs: 0, actTotalBnb300s: 2,
    maxBlockBuyCircPct: 5, tradesRouterPct: 40, freshWalletHoldPct: 30,
    riseLegSec: 40, chg5Pct: 3, surgeStartSec: 40, tradedBlkConcPct: 20, tradedBlkChg5Pct: 10, famousFollowSlotMaxWallets: 3, gmgnRouterBuySharePct: 50, riseConcentrationPct: 30,
};

// ── 案源夹具 ──
// 引擎落库的真实分类快照（metadata.pointType.snapshot，原样转写——键=当时注册表判据引用的 steady 因子；
// 旧信号的快照不含 smartLifetimeBuyN〔当时判据没引用它〕，其取值转写自同一信号的 trendFactors.smartLifetimeBuyN）
const LUCKY = { sym: '幸运羊', addr: '0xddac1b96ad14827874763c3d8005a50caa847777', src: 'v102 虚拟 6a3806b7', at: '2026-12-05T06:30:01.516Z', loggedType: 'steady_trend_climb', loggedVersion: 'PT136', smart: 0, note: '−35.3%（买入后 6 秒被砸）', snap: {"chg5Pct":19.37,"chg10Pct":27.26,"chg30Pct":64.26,"riseLegSec":60,"actTotalBnb":0.9725112511298541,"quietSpanMs":0,"tokenAgeSec":60,"athVsFloorPct":65.03,"surgeStartSec":24,"actTotalBnb30s":1.8451153905259052,"actTotalBnb300s":1.8601153905259054,"anchorTickIsBuy":1,"mcapFromPeakPct":0,"tradesRouterPct":73.66,"tradedBlkChg5Pct":27.26,"tradedBlkConcPct":17.62,"priceMa60SlopePct":34.15,"currentVsLaunchPct":45.03,"freshWalletHoldPct":78.03,"maxBlockBuyCircPct":19.3,"launchMinVsFloorPct":0.47,"lifetimeBuyVolumeBnb":1.841195561396051,"riseConcentrationPct":42.42,"gmgnRouterBuySharePct":0.73,"sinceLastFamousBigBuySec":null,"famousFollowSlotMaxWallets":0} };
const QMINI = { sym: 'Qmini', addr: '0xbd02010785c4dd5e0899a2c0478c82ed9c517777', src: 'w1102 3ee8a7ea（v101 基线）', at: '2026-11-02T07:56:29.200Z', loggedType: 'steady_trend_climb', loggedVersion: 'PT134', smart: 0, note: '−9.3% → 回补 −19.4%', snap: {"chg5Pct":11.43,"chg10Pct":11.43,"chg30Pct":11.43,"riseLegSec":74.2,"actTotalBnb":0.37836670433065583,"quietSpanMs":0,"tokenAgeSec":74.2,"athVsFloorPct":34.14,"surgeStartSec":1.2,"actTotalBnb30s":0.37836670433065583,"actTotalBnb300s":1.0197490921363,"anchorTickIsBuy":1,"mcapFromPeakPct":0,"tradesRouterPct":0,"tradedBlkChg5Pct":19.82,"tradedBlkConcPct":34.26,"priceMa60SlopePct":11.75,"currentVsLaunchPct":44.14,"freshWalletHoldPct":73.35,"maxBlockBuyCircPct":33.8,"launchMinVsFloorPct":9.91,"lifetimeBuyVolumeBnb":1.0006677384736717,"riseConcentrationPct":51.86,"gmgnRouterBuySharePct":null,"sinceLastFamousBigBuySec":null,"famousFollowSlotMaxWallets":0} };
const MAI = { sym: 'MAI', addr: '0x732bd5190992ecb2365e080c2d3d37880cb17777', src: 'w1102 c6a563f7（v102 基线）', at: '2026-11-02T07:16:44.2+00:00', loggedType: 'steady_trend_climb', loggedVersion: 'PT137', smart: 1, note: '+400.3% 毕业', snap: {"chg5Pct":26.95,"chg10Pct":42.71,"chg30Pct":48.93,"riseLegSec":80.2,"actTotalBnb":1.37819252,"quietSpanMs":0,"tokenAgeSec":80.2,"athVsFloorPct":67.73,"surgeStartSec":25.2,"actTotalBnb30s":1.5275175200000002,"actTotalBnb300s":1.92751752,"anchorTickIsBuy":1,"mcapFromPeakPct":0,"tradesRouterPct":60.93,"tradedBlkChg5Pct":26.95,"tradedBlkConcPct":16.05,"priceMa60SlopePct":33.13,"currentVsLaunchPct":55.73,"freshWalletHoldPct":79.42,"maxBlockBuyCircPct":19.3,"launchMinVsFloorPct":9.4,"lifetimeBuyVolumeBnb":1.92751752,"riseConcentrationPct":80.1,"gmgnRouterBuySharePct":78.39,"sinceLastFamousBigBuySec":null,"famousFollowSlotMaxWallets":0} };
const HOPE = { sym: 'HOPE', addr: '0xa7497be4cd473647c79c6595a4cb4ad458e07777', src: 'v102 虚拟 6a3806b7', at: '2026-12-05T07:00:23.172Z', loggedType: 'steady_trend_climb', loggedVersion: 'PT136', smart: 1, note: '−15.1%', snap: {"chg5Pct":12.19,"chg10Pct":12.19,"chg30Pct":10.72,"riseLegSec":91,"actTotalBnb":0.337151069151999,"quietSpanMs":0,"tokenAgeSec":201,"athVsFloorPct":111.97,"surgeStartSec":21,"actTotalBnb30s":0.38410943129171127,"actTotalBnb300s":8.387321269723598,"anchorTickIsBuy":1,"mcapFromPeakPct":26.31,"tradesRouterPct":52.35,"tradedBlkChg5Pct":10.72,"tradedBlkConcPct":40.43,"priceMa60SlopePct":6.03,"currentVsLaunchPct":56.19,"freshWalletHoldPct":38.45,"maxBlockBuyCircPct":39.4,"launchMinVsFloorPct":5.94,"lifetimeBuyVolumeBnb":5.074836486544671,"riseConcentrationPct":69.66,"gmgnRouterBuySharePct":96.2,"sinceLastFamousBigBuySec":197,"famousFollowSlotMaxWallets":4} };
const KIM = { sym: '김현식', addr: '0x16d668187d7aab2219fe55ddf862622bd1c47777', src: 'w1003 40bfbb01（v102 基线）', at: '2026-10-03T09:36:16.2+00:00', loggedType: 'steady_trend_climb', loggedVersion: 'PT137', smart: 1, note: '+681.3% 毕业', snap: {"chg5Pct":1.96,"chg10Pct":18.17,"chg30Pct":15.09,"riseLegSec":42.2,"actTotalBnb":0.6680904474197237,"quietSpanMs":0,"tokenAgeSec":86.2,"athVsFloorPct":69.9,"surgeStartSec":13.2,"actTotalBnb30s":0.7668787266698044,"actTotalBnb300s":5.665707479420815,"anchorTickIsBuy":1,"mcapFromPeakPct":0.03,"tradesRouterPct":71.86,"tradedBlkChg5Pct":18.17,"tradedBlkConcPct":42.1,"priceMa60SlopePct":5.11,"currentVsLaunchPct":55.84,"freshWalletHoldPct":60.75,"maxBlockBuyCircPct":0,"launchMinVsFloorPct":16.4,"lifetimeBuyVolumeBnb":3.77992825237333,"riseConcentrationPct":52.37,"gmgnRouterBuySharePct":95.99,"sinceLastFamousBigBuySec":null,"famousFollowSlotMaxWallets":0} };

console.log('A. 注册表形状');
{
    check('A1 条目在场：active:false（PT216 起缺省不开启）、label、版本 PT216', () => {
        assert.ok(neo, '注册表缺 smart_money_trend_climb');
        assert.strictEqual(neo.active, false);
        assert.strictEqual(neo.label, '聪明钱已买入-趋势成形-中低速持续拉盘-低位域入场-持续上涨币');
        assert.strictEqual(R.POINT_TYPE_VERSION, 'PT292');
        assert.strictEqual(ids[ids.length - (1)], 'normal', 'normal 仍末位');
    });
    check('A2 ★排位：疑似弱庄币之后、steady 之前（恰好夹在两者中间）', () => {
        const i = ids.indexOf(NEW);
        assert.strictEqual(i, ids.indexOf(WEAK) + 1, '须紧随 suspected_weak_zhuang');
        assert.strictEqual(i, ids.indexOf(STEADY) - 1, '须紧邻 steady_trend_climb 之前');
        assert.strictEqual(ids.length, 19); // T387 方案A +late_pit_shakeout_reclaim；T409 +market_maker_low_pit；T429 +mm_early_organic_momentum/high_momentum_cool_turnover；T441 +pullback_relaunch
    });
    check('A3 ★判据 ≡ 常量 + 一条子句（单一真相源：STEADY_TREND_CLIMB_CONDITION）；steady 判据 = 常量', () => {
        assert.strictEqual(neo.condition, R.STEADY_TREND_CLIMB_CONDITION + ' AND smartLifetimeBuyN >= 1');
        assert.strictEqual(steady.condition, R.STEADY_TREND_CLIMB_CONDITION);
        assert.ok(R.STEADY_TREND_CLIMB_CONDITION.startsWith('tokenAgeSec >= 60 AND '), '常量开头');
        assert.ok(R.STEADY_TREND_CLIMB_CONDITION.endsWith('AND (riseConcentrationPct < 85 OR riseConcentrationPct IS NULL)'), '常量结尾');
        assert.ok(!R.STEADY_TREND_CLIMB_CONDITION.includes('smartLifetimeBuyN'), 'steady 判据不含聪明钱键（子句只加在子集类型上）');
    });
    check('A4 ★policy ≡ steady 去掉「仅持续上涨激活」的臂（PT149 起不再逐字等于 steady——steady_low_density 只在持续上涨）；弱庄 ≡ 本类型；steady policy 即常量本体', () => {
        assert.deepStrictEqual(neo.policy, familyOfSteady(), '本类型 = 持续上涨去掉仅持续上涨激活的臂');
        assert.deepStrictEqual(weak.policy, familyOfSteady(), '弱庄 = 家族公共清单');
        assert.strictEqual(steady.policy, R.STEADY_TREND_CLIMB_POLICY);
        assert.deepStrictEqual({ ...neo.policy, factorCheckArmActivate: neo.policy.factorCheckArmActivate.slice() }, {
            factorCheckArms: 'skip', factorCheckArmActivate: STEADY_ALLOW, actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly',
        });
    });
    check('A5 新类型 policy 是独立拷贝（对象 / 激活臂数组都不是 steady 的同一引用；改拷贝不串到 steady）', () => {
        assert.notStrictEqual(neo.policy, steady.policy);
        assert.notStrictEqual(neo.policy.factorCheckArmActivate, steady.policy.factorCheckArmActivate);
        const copy = neo.policy.factorCheckArmActivate;
        copy.push('__mutated__');
        assert.ok(!steady.policy.factorCheckArmActivate.includes('__mutated__'), 'steady 清单被串改');
        copy.pop();
        assert.deepStrictEqual(neo.policy, familyOfSteady(), '还原后仍全等');
    });
    check('A6 ★显式激活臂清单全文锁：本类型 15 条家族公共清单、末位 mm_holder_stall（T339 market_newborn_hot 仅持续上涨激活，不进本类型）', () => {
        assert.strictEqual(neo.policy.factorCheckArmActivate.length, 15);
        assert.strictEqual(neo.policy.factorCheckArmActivate[neo.policy.factorCheckArmActivate.length - 1], 'mm_holder_stall');
        assert.ok(!neo.policy.factorCheckArmActivate.includes('market_newborn_hot'));
        assert.deepStrictEqual(neo.policy.factorCheckArmActivate, STEADY_ALLOW);
        assert.strictEqual(steady.policy.factorCheckArmActivate.length, 16);
        assert.strictEqual(steady.policy.factorCheckArmActivate[15], 'market_newborn_hot');
    });
    check('A7 ★激活面：家族公共 15 条臂新类型与弱庄同样激活；家族外的激活方只多出既有的 unfired crowd_buy_in（T280e 叠加式）与 mm_holder_stall 做市双类型（T313 续三十五）+ T429 新两类型保护臂', () => {
        const FAMILY = [NEW, STEADY, WEAK];
        const EXTRA = { crowd_buy_in: ['unfired_low_activity'], mm_holder_stall: ['high_momentum_cool_turnover', 'market_maker_regular_pit', 'mm_early_confirm', 'mm_early_organic_momentum'], dev_unwound: ['high_momentum_cool_turnover'] };   // crowd_buy_in 对 unfired 叠加激活（T280e）；mm_holder_stall 对做市币激活（T313 续三十五复用同一臂；T319 续二 早买待确认 policy 逐字抄普通做市币；T429 新两类型保护臂含本臂）
        for (const code of STEADY_ALLOW) {
            const act = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(code)).map((t) => t.id);
            for (const id of FAMILY) assert.ok(act.includes(id), `${code} 须被 ${id} 激活`);
            assert.deepStrictEqual(act.filter((id) => !FAMILY.includes(id)).sort(), EXTRA[code] || [], `${code} 家族外激活面`);
        }
    });
    check('A8 启动防线：FA 键域下全类型通过；键域缺 smartLifetimeBuyN → 拒启并点名本类型（未知因子三防线）', () => {
        const keys = new FAmod({}).getFactorKeys();
        assert.ok(keys.has('smartLifetimeBuyN'), 'smartLifetimeBuyN 须是 FA 探针键');
        assert.doesNotThrow(() => R.assertPointTypesValid(keys));
        // 全表校验时先撞上同样引用该键的 famous_participation_pit——隔离本类型：直接对本类型判据跑求值器的三防线校验
        const CE = require(path.join(ROOT, 'src', 'strategies', 'ConditionEvaluator.js'));
        const ce = new (ConditionEvaluatorCtor(CE))();
        const noSmart = new Set([...keys].filter((k) => k !== 'smartLifetimeBuyN'));
        const v = ce.validateCondition(ce.parseCondition(neo.condition), noSmart);
        assert.strictEqual(v.valid, false);
        assert.ok(JSON.stringify(v).includes('smartLifetimeBuyN'), '须点名未知因子 smartLifetimeBuyN');
        assert.strictEqual(ce.validateCondition(ce.parseCondition(neo.condition), keys).valid, true);
    });
}

console.log('B. 分类真值表');
{
    const SMART = (v) => ({ ...TREND, smartLifetimeBuyN: v });
    check('B1 边界：1 命中；2 / 3 / 99 命中；0 不命中（落 steady）', () => {
        for (const v of [1, 2, 3, 99]) assert.strictEqual(R.classifyPointType(SMART(v), REG_OLD).type, NEW, `smart=${v}`);
        assert.strictEqual(R.classifyPointType(SMART(0), REG_OLD).type, STEADY);
    });
    check('B2 ★名单未加载 / 无聪明钱：键缺席、undefined、null、NaN、负数、0.5 一律落 steady（空值比较恒 false）', () => {
        assert.strictEqual(R.classifyPointType({ ...TREND }, REG_OLD).type, STEADY, '键缺席');
        assert.strictEqual(R.classifyPointType(SMART(undefined), REG_OLD).type, STEADY);
        assert.strictEqual(R.classifyPointType(SMART(null), REG_OLD).type, STEADY);
        assert.strictEqual(R.classifyPointType(SMART(NaN), REG_OLD).type, STEADY);
        assert.strictEqual(R.classifyPointType(SMART(-1), REG_OLD).type, STEADY);
        assert.strictEqual(R.classifyPointType(SMART(0.5), REG_OLD).type, STEADY);
    });
    check('B3 子集性：聪明钱买过但任一 steady 子句不过线 → 不是新类型（集中度恰线 / 票龄不足 / chg30 为负 / 锚非买）', () => {
        assert.strictEqual(R.classifyPointType(SMART(1), REG_OLD).type, NEW);
        assert.notStrictEqual(R.classifyPointType({ ...SMART(2), riseConcentrationPct: 85 }, REG_OLD).type, NEW);
        assert.notStrictEqual(R.classifyPointType({ ...SMART(2), tokenAgeSec: 59 }, REG_OLD).type, NEW);
        assert.notStrictEqual(R.classifyPointType({ ...SMART(2), chg30Pct: -0.1 }, REG_OLD).type, NEW);
        assert.notStrictEqual(R.classifyPointType({ ...SMART(2), anchorTickIsBuy: 0 }, REG_OLD).type, NEW);
        assert.strictEqual(R.classifyPointType({ ...SMART(2), riseConcentrationPct: 85 }, REG_OLD).type, 'normal');
    });
    check('B4 返回形状：type / label / policy=注册表条目本体 / version / snapshot 含全部判据引用键（含 smartLifetimeBuyN）', () => {
        const r = R.classifyPointType(SMART(2), REG_OLD);
        assert.strictEqual(r.type, NEW);
        assert.strictEqual(r.label, neo.label);
        assert.strictEqual(r.policy, neo.policy);
        assert.strictEqual(r.version, R.POINT_TYPE_VERSION);
        for (const k of ['tokenAgeSec', 'currentVsLaunchPct', 'riseConcentrationPct', 'smartLifetimeBuyN', 'sinceLastFamousBigBuySec']) assert.ok(k in r.snapshot, `snapshot 缺 ${k}`);
        assert.strictEqual(r.snapshot.smartLifetimeBuyN, 2);
        assert.strictEqual(R.classifyPointType({ ...TREND }, REG_OLD).snapshot.smartLifetimeBuyN, undefined, 'steady 快照不含聪明钱键');
    });
    check('B5 ★弱庄优先认领不变：弱庄形状 + 聪明钱买过 → suspected_weak_zhuang（卖出侧按类型 id 消费，不能被新类型分走）', () => {
        const weakShape = { ...SMART(1), launchPullbackN: 0, lifetimeBuyVolumeBnb: 1.0, tradedBlkConcPct: 20 };
        assert.strictEqual(R.classifyPointType(weakShape, REG_OLD).type, WEAK);
        // 同一张表若弱庄停用 → 落新类型（说明弱庄确实排在前面认领，而非形状不命中）
        assert.strictEqual(R.classifyPointType(weakShape, { ...Object.fromEntries(ids.map((id) => [id, true])), [WEAK]: false }).type, NEW);
    });
    check('B6 ★子集性暴力对拍（6000 张随机因子表）：新类型命中 ⟺ 聪明钱买过 ∧ 停用新类型时落 steady；停用后结果 = steady ⟺ 开启时结果 ∈ {新类型, steady}', () => {
        const newOff = { ...REG_OLD, [NEW]: false };
        const newOn = { ...REG_OLD, [NEW]: true };
        // 以 steady 命中帧为基底逐键扰动（八成 ×[0.5,1.5] 抖动、一成置 null、一成越线）——保证足够多帧落在 steady 域内外两侧
        const perturb = (v) => {
            const r = Math.random();
            if (r < 0.1) return null;
            if (r < 0.2) return Number((v * (Math.random() < 0.5 ? 0.2 : 3) ).toFixed(3));
            return Number((v * (0.5 + Math.random())).toFixed(3));
        };
        let hitNew = 0, hitSteady = 0;
        const BASE = { ...TREND, surgeStartSec: 40, chg5Pct: 3, tradedBlkChg5Pct: 10 };
        const KEYS = Object.keys(BASE).filter((k) => typeof BASE[k] === 'number');
        for (let i = 0; i < 6000; i++) {
            const f = { ...BASE };
            if (i % 5 === 0) { for (const k of KEYS) f[k] = perturb(BASE[k]); }            // 两成：全键扰动（域内外两侧的大片区域）
            else { const k = KEYS[Math.floor(Math.random() * KEYS.length)]; f[k] = perturb(BASE[k]); }   // 八成：单键扰动（贴着判据边界）
            f.smartLifetimeBuyN = [0, 1, 2, 5, null][Math.floor(Math.random() * 5)];
            const on = R.classifyPointType(f, newOn), off = R.classifyPointType(f, newOff);
            const isSmart = typeof f.smartLifetimeBuyN === 'number' && f.smartLifetimeBuyN >= 1;
            assert.strictEqual(on.type === NEW, isSmart && off.type === STEADY, `帧 ${i}: on=${on.type} off=${off.type} smart=${f.smartLifetimeBuyN}`);
            assert.strictEqual(on.type === STEADY, !isSmart && off.type === STEADY, `帧 ${i}: on=${on.type} off=${off.type}`);
            if (off.type !== STEADY) assert.strictEqual(on.type, off.type, `帧 ${i}: 非 steady 家族帧被新类型改写`);
            if (on.type === NEW) hitNew++;
            if (on.type === STEADY) hitSteady++;
        }
        assert.ok(hitNew > 30 && hitSteady > 30, `样本不足：新类型 ${hitNew} / steady ${hitSteady}`);
    });
}

console.log('C. 案源帧回归（引擎落库真实快照转写）');
{
    const CASES = [LUCKY, QMINI, MAI, HOPE, KIM];
    check('C1 两张拉盘团伙票（聪明钱 0）→ steady；三张聪明钱买过的票 → 新类型', () => {
        for (const c of CASES) {
            const got = R.classifyPointType({ ...c.snap, smartLifetimeBuyN: c.smart }, REG_OLD).type;
            assert.strictEqual(got, c.smart >= 1 ? NEW : STEADY, `${c.sym} ${c.addr}`);
        }
    });
    check('C2 ★零行为变化：停用新类型时五张全部回落 steady = 各自落库类型', () => {
        const newOff = { ...REG_OLD, [NEW]: false };
        for (const c of CASES) {
            assert.strictEqual(c.loggedType, STEADY, `${c.sym} 落库类型`);
            assert.strictEqual(R.classifyPointType({ ...c.snap, smartLifetimeBuyN: c.smart }, newOff).type, c.loggedType, `${c.sym} ${c.addr}`);
        }
    });
    check('C3 案源地址锁（展示用全地址——手敲长地址事故反证）：五张票地址恰为下列五条', () => {
        assert.deepStrictEqual(CASES.map((c) => c.addr), [
            '0xddac1b96ad14827874763c3d8005a50caa847777',
            '0xbd02010785c4dd5e0899a2c0478c82ed9c517777',
            '0x732bd5190992ecb2365e080c2d3d37880cb17777',
            '0xa7497be4cd473647c79c6595a4cb4ad458e07777',
            '0x16d668187d7aab2219fe55ddf862622bd1c47777',
        ]);
    });
}

console.log('D. 实验级激活（T242）');
{
    const SMART = { ...TREND, smartLifetimeBuyN: 1 };
    check('D1 ★存量实验显式激活表（v102 虚拟实验 config：未列本类型）→ 本类型按注册表缺省（PT216 起 active:false）不激活，聪明钱帧回落显式激活的 steady', () => {
        const v102Active = ['downtrend_recovery_reentry', 'stall_recovery_reentry', 'famous_holder_cold_pit', 'strongbacker_solo_dance',
            'famous_conviction_pit', WEAK, STEADY, 'market_maker_rhythm_pit', 'high_activity_pullback_low', 'unfired_low_activity', 'normal'];
        const cfg = { active: Object.fromEntries(ids.filter((id) => id !== NEW).map((id) => [id, v102Active.includes(id)])) };
        const eff = R.effectivePointTypeActive(R.resolvePointTypeOverride(cfg));
        assert.strictEqual(eff[NEW], false, 'PT216 起未列 = 注册表缺省 active:false');
        assert.strictEqual(R.classifyPointType(SMART, eff).type, STEADY);
        assert.strictEqual(R.classifyPointType({ ...TREND }, eff).type, STEADY);
    });
    check('D2 停用本类型（实验级覆盖合法）→ 聪明钱帧合并回显式开启的 steady；其余类型激活态沿用注册表缺省', () => {
        const o = R.resolvePointTypeOverride({ active: { [NEW]: false, [STEADY]: true } });
        const eff = R.effectivePointTypeActive(o);
        assert.strictEqual(eff[NEW], false);
        assert.strictEqual(eff[STEADY], true);
        assert.strictEqual(R.classifyPointType(SMART, eff).type, STEADY);
        for (const id of ids) if (id !== NEW && id !== STEADY) assert.strictEqual(eff[id], by[id].active !== false, `${id} 激活态被改写`);
    });
    check('D3 覆盖脏值防线照旧：未知类型 id / 非布尔 → 拒启', () => {
        assert.throws(() => R.resolvePointTypeOverride({ active: { no_such_type: false } }), /未知类型 "no_such_type"/);
        assert.throws(() => R.resolvePointTypeOverride({ active: { [NEW]: 'true' } }), /须为布尔/);
    });
    const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));
    check('D4 ★T370 后主包已删 P19（持续趋势/聪明钱无激活类型专属腿）：无任何腿绑 steady_trend_climb / 本类型', () => {
        const bindings = R.assertLegPointTypeBindings(PACK_DEFINITION.buyLegs, true);
        const p19 = PACK_DEFINITION.buyLegs.find((l) => l.action === 'buy' && l.priority === 19);
        assert.strictEqual(p19, undefined);
        assert.ok(!bindings.some((b) => b.priority === 19 || b.pointType === STEADY));
        assert.ok(!bindings.some((b) => b.pointType === NEW));
        assert.ok(!PACK_DEFINITION.sellLegs.some((l) => l.pointType === NEW));
    });
    check('D5 ★停用 steady = P19 不组装（引擎过滤源码锁）——两类都没信号；只想留聪明钱那一半不能靠停用 steady 做', () => {
        const src = read('src/trading-engine/core/AbstractTradingEngine.js');
        assert.ok(src.includes("buyLegs.filter((leg) => !(leg.pointType && activeById[leg.pointType] === false))"), '引擎专属腿过滤表达式变了');
        const eff = R.effectivePointTypeActive({ [STEADY]: false, [NEW]: true });
        const assembled = PACK_DEFINITION.buyLegs.filter((leg) => !(leg.pointType && eff[leg.pointType] === false));
        assert.ok(assembled.every((leg) => leg.priority !== 19), 'steady 停用时 P19 不应被组装');
        // 分类层本身不受影响（聪明钱帧显式开启时仍归本类型）——但 P19 不组装=没有帧可分类
        assert.strictEqual(R.classifyPointType(SMART, eff).type, NEW);
        // PT216：两类缺省都关 → 都无信号
        const effDefault = R.effectivePointTypeActive(null);
        assert.strictEqual(effDefault[STEADY], false);
        assert.strictEqual(effDefault[NEW], false);
    });
}

console.log('E. ★买侧零行为变化：门层等价');
{
    const engineOpts = (policy) => {
        const a = GL.resolveGateActivation(policy);
        return {
            ...(a.fp === 'cheatOnly' ? { armClass: 'cheat' } : {}),
            ...(a.fp !== 'skip' && a.fpExempt.length ? { armExempt: a.fpExempt } : {}),
            ...(a.fp === 'skip' && a.fpActiveArms.length ? { armAllow: a.fpActiveArms } : {}),
            ...(a.fp !== 'skip' && a.fpActiveArms.length ? { armAdd: a.fpActiveArms } : {}),
        };
    };
    const clean = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: { activity: { nearTail10BuyN: 3 } }, cheatDerived: {} });
    const proj = (r) => ({ pass: r.pass, reason: r.reason, arms: r.arms, rawHits: r.rawHits,
        gates: r.gates.map((g) => [g.id, g.hit, g.activated, g.blocked, g.code]) });
    const run = (policy, tf) => proj(FP.evaluateFactorPreBuy(clean(), { ...engineOpts(policy), trendFactors: tf }));
    const N = { riseLegSec: 89, riseLegAmplPct: 20, riseLegStartVsFirstPct: 5 };
    const FRAMES = {
        NEUTRAL: N,                                                                                     // 无臂命中
        SHORT: { riseLegSec: 24, riseLegAmplPct: 16, riseLegStartVsFirstPct: 5 },                        // → rise_leg_too_short
        HIGH: { riseLegSec: 111, riseLegAmplPct: 15, riseLegStartVsFirstPct: 32 },                       // → rise_leg_start_high
        TINY: { ...N, buyCount60s: 13, tinyBuySharePct60s: 84.62 },                                     // → tiny_buy_crowd
        DEV: { ...N, devSelfBuySupplyPct: 9.1, devHoldSupplyPct: 9.1 },                                 // → dev_unwound
        LATE: { ...N, tokenAgeSec: 320, actTotalBnb30s: 0.5 },                                          // → late_reheat
        CROWD: { ...N, crowdWallets30s: 13 },                                                           // → crowd_buy_in
    };
    const EXPECT = { NEUTRAL: [true, null], SHORT: [false, 'rise_leg_too_short'], HIGH: [false, 'rise_leg_start_high'],
        TINY: [false, 'tiny_buy_crowd'], DEV: [false, 'dev_unwound'], LATE: [false, 'late_reheat'], CROWD: [false, 'crowd_buy_in'] };
    check('E1 门层激活解析全等：resolveGateActivation(新类型 policy) ≡ 家族公共 15 条（fp=skip / af=pass / cheat=skip / bp=stuffingOnly）；steady 多 market_newborn_hot 为 16 条', () => {
        const a = GL.resolveGateActivation(neo.policy), b = GL.resolveGateActivation(familyOfSteady());
        assert.deepStrictEqual(a, b);
        assert.deepStrictEqual([a.fp, a.fpActiveArms.length, a.af, a.cheat, a.bp, a.tpa], ['skip', 15, 'pass', 'skip', 'stuffingOnly', 'skip']);
        const s = GL.resolveGateActivation(steady.policy);
        assert.deepStrictEqual([s.fp, s.fpActiveArms.length, s.fpActiveArms[15]], ['skip', 16, 'market_newborn_hot']);
        assert.deepStrictEqual(s.fpActiveArms.slice(0, 15), a.fpActiveArms);
    });
    check('E2 ★七种帧逐门相同（含六条显式激活臂的命中帧）：pass / reason / 三元组 / arms / rawHits 全等', () => {
        for (const [name, tf] of Object.entries(FRAMES)) {
            const x = run(neo.policy, tf), y = run(familyOfSteady(), tf);
            assert.deepStrictEqual([x.pass, x.reason], EXPECT[name], `${name} 帧预期走样（夹具须仍命中该臂）`);
            assert.deepStrictEqual(x, y, `${name} 帧：新类型与 steady 门层结论不同`);
        }
        // PT152 起 steady_low_density 已回退不激活：两类在低密度帧上均放行（算了只展示不拦）
        const dens = { ...N, actTradersPerBnb: 5.06 };
        const xs = run(steady.policy, dens), xn = run(neo.policy, dens);
        assert.deepStrictEqual([xs.pass, xs.reason], [true, null], '持续上涨：PT152 已回退，低密度帧放行');
        assert.deepStrictEqual([xn.pass, xn.reason], [true, null], '聪明钱子集类型：同帧放行（臂未激活）');
    });
    check('E3 激活臂确实在拦（不是空转）：命中帧的 blocked 三元组 = [true,true,true]、不变式 pass === !some(blocked)', () => {
        for (const name of Object.keys(FRAMES).filter((k) => k !== 'NEUTRAL')) {
            const r = FP.evaluateFactorPreBuy(clean(), { ...engineOpts(neo.policy), trendFactors: FRAMES[name] });
            const g = r.gates.find((x) => x.id === EXPECT[name][1]);
            assert.deepStrictEqual([g.hit, g.activated, g.blocked], [true, true, true], name);
            assert.strictEqual(r.pass, !r.gates.some((x) => x.blocked), `${name} 不变式`);
        }
    });
    check('E4 ★突变反证：新类型 policy 任一维走样 → 与 steady 不等价（E2 抓得住）', () => {
        const drop = (code) => ({ ...neo.policy, factorCheckArmActivate: neo.policy.factorCheckArmActivate.filter((c) => c !== code) });
        assert.notDeepStrictEqual(run(drop('dev_unwound'), FRAMES.DEV), run(familyOfSteady(), FRAMES.DEV), '撤掉 dev_unwound 激活须被 E2 发现');
        assert.notDeepStrictEqual(run(drop('tiny_buy_crowd'), FRAMES.TINY), run(familyOfSteady(), FRAMES.TINY));
        assert.notDeepStrictEqual(run(drop('late_reheat'), FRAMES.LATE), run(familyOfSteady(), FRAMES.LATE));
        assert.notDeepStrictEqual(run(drop('crowd_buy_in'), FRAMES.CROWD), run(familyOfSteady(), FRAMES.CROWD));
        const addX = { ...neo.policy, factorCheckArmActivate: [...neo.policy.factorCheckArmActivate, 'act_low'] };
        assert.notDeepStrictEqual(GL.resolveGateActivation(addX), GL.resolveGateActivation(steady.policy), '多激活一条臂须被 E1 发现');
        const bp = { ...neo.policy, buyPoint: 'all' };
        assert.notDeepStrictEqual(GL.resolveGateActivation(bp).bp, GL.resolveGateActivation(steady.policy).bp, 'BP 维度走样须被发现');
    });
    check('E5 随机帧对拍（1500 张）：两类 policy（本类型 vs 持续上涨去掉仅持续上涨激活的臂）的因子门结论恒相同', () => {
        const POOL = ['riseLegSec', 'riseLegStartVsFirstPct', 'riseLegAmplPct', 'buyCount60s', 'tinyBuySharePct60s', 'devSelfBuySupplyPct', 'devHoldSupplyPct',
            'tokenAgeSec', 'actTotalBnb30s', 'crowdWallets30s', 'splitBuySharePct90', 'splitBuyWallets90', 'legMaxGapSec', 'legGapRatioPct', 'legPreGapBuyBnb',
            'legPostGapBuyBnb', 'legPrePostBuyRatioPct', 'holderTrendSlope', 'holderTrendGrowthRatio', 'maxBlockBuyCircPct', 'washWalletCount', 'buyCountRatioPct',
            'famousLifetimeBuyBnb', 'famousCopyWalletCircPct', 'recentFamousSellBnb', 'chg30Pct', 'launchBuyBundleDominancePct', 'launchBundleClusterSize',
            'tradesNetBuyRatioLongWin', 'smartLifetimeBuyN', 'famousLifetimeBuyN', 'max10sDropPct', 'secSincePeak'];
        const rnd = () => (Math.random() < 0.25 ? null : Number((Math.random() * 120 - 10).toFixed(3)));
        for (let i = 0; i < 1500; i++) {
            const tf = {};
            for (const k of POOL) tf[k] = rnd();
            assert.deepStrictEqual(run(neo.policy, tf), run(familyOfSteady(), tf), `帧 ${i}`);
        }
    });
}

console.log('F. 主包不变');
{
    const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));
    check('F1 ★T370 后主包无 P19（持续趋势臂已随无激活类型腿精简删除）；注册表持续趋势判据常量仍在且不含聪明钱子句', () => {
        const p19 = PACK_DEFINITION.buyLegs.find((l) => l.action === 'buy' && l.priority === 19);
        assert.strictEqual(p19, undefined);
        assert.ok(typeof R.STEADY_TREND_CLIMB_CONDITION === 'string' && R.STEADY_TREND_CLIMB_CONDITION.length > 0);
        assert.ok(!R.STEADY_TREND_CLIMB_CONDITION.includes('smartLifetimeBuyN'));
    });
}

console.log('G. 源码锁 / 页面短名锁');
{
    check('G1 注册表源码：新条目位于弱庄条目与 steady 条目之间；判据表达式字面在场；聪明钱子句全文只出现一次；版本注记在场', () => {
        const src = read('src/market-analysis/point-type-router.js');
        const iW = src.indexOf("id: 'suspected_weak_zhuang'"), iN = src.indexOf("id: 'smart_money_trend_climb'"), iS = src.indexOf("id: 'steady_trend_climb'");
        assert.ok(iW > 0 && iN > iW && iS > iN, '源码顺序：弱庄 < 新类型 < steady');
        assert.ok(src.includes("condition: STEADY_TREND_CLIMB_CONDITION + ' AND smartLifetimeBuyN >= 1'"), '判据表达式字面');
        assert.strictEqual((src.match(/' AND smartLifetimeBuyN >= 1'/g) || []).length, 1, "子句字面 ' AND smartLifetimeBuyN >= 1' 全文恰一次（只在判据表达式里）");
        assert.ok(src.includes('// PT138=T305'), '版本注记');
        assert.ok(!/extractBuyRangeFromCondition|setPreFilter/.test(src), '注册表不得触碰 preFilter（红线 14）');
    });
    check('G2 收益表短名：聪明钱（≤4 全角、不含拉丁字母）；模板脚本版本已 bump（≥6.15）', () => {
        const js = read('src/web/static/js/experiment_token_returns.js');
        assert.ok(/smart_money_trend_climb:\s*'聪明钱',/.test(js));
        const html = read('src/web/templates/experiment_token_returns.html');
        const v = Number((html.match(/experiment_token_returns\.js\?v=(\d+\.\d+)/) || [])[1]);
        assert.ok(v >= 6.15, `模板 ?v=${v}`);
    });
    check('G3 部署脚本源码不含本类型 id（主包零改动：没有腿绑新类型、P20 同文子句不涉及）', () => {
        assert.ok(!read('scripts/deploy-trading-strategy.cjs').includes(NEW));
    });
}

console.log(`\n全部通过 ${passed}/${passed + failed}`);
if (failed) {
    console.log(`失败 ${failed}`);
    process.exit(1);
}
