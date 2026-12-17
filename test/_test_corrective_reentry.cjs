#!/usr/bin/env node
/**
 * 纠正过错式买入两臂单测——零 DB 零网络。
 *   2026-12-02 用户「如果是因为止损卖出，那么就因为涨势恢复买入，如果是因为断流卖出，那么就因为交易流恢复买入」：
 *   注册表新类型 downtrend_recovery_reentry（做市币下跌止损后·涨势恢复回补）+ stall_recovery_reentry（做市币断流后·交易流恢复回补），
 *   初版 active:false（PT117）→ 续四落定开启 active:true（PT124）；主包 P22/P23（buyPhase:'repeat'、maxExecutions:1、绑定本类型）。
 *   配套 FA 两键：lastExitKind（最近一次策略卖出腿 kind，覆盖写）/ rebought（已回补标志，写一次=跨腿每票补一次去重）。
 *
 * 覆盖：
 *   A. classifyExitKind 纯函数（stall/downtrend/weak_zhuang/other 签名真值表 + AST 腿 conditionText 形状 + 无 condition 引擎级 → other）
 *   B. markLastExitKind 锁存（覆盖写 / 白名单 kind / 非白名单 no-op / 发射键 / null 语义）
 *   C. markRebought 锁存（写一次 / 发射键 / null 语义）
 *   D. 注册表两类型逐字锁（判据 / policy / active:false / 排位前两位）
 *   E. 主包 P22/P23 腿形状锁 + validatePack + 腿绑定断言 + 腿条件=类型判据加严版 + 票龄双边
 *   F. ★FA preFilter 区间并集不变（两回补腿 age [15s,1200s] 在首买并集内，加腿不改变并集）
 *   G. 未知因子三防线（lastExitKind/rebought 在 FA 键集；反证=未知键被拦）
 *   H. 引擎接线源码锁（两引擎：卖出成交点 markLastExitKind(classifyExitKind)、买入成交点 buyPhase===repeat → markRebought）
 *
 * 用法：node test/_test_corrective_reentry.cjs
 */
'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const { classifyExitKind, isStallSellLeg } = require(path.join(ROOT, 'src/trading-engine/core/stall-sell-leg.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
const { validatePack } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));

let passed = 0, failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}

const DOWN = 'downtrend_recovery_reentry';
const STALL = 'stall_recovery_reentry';
const MM = 'mm_recovery_reentry';
const POLICY = { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' };
const DOWN_TYPE_COND = "(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'market_maker_late_pit') AND lastExitKind == 'downtrend' "
    + 'AND (riseLegSec >= 15 OR (chg5Pct > 0 AND chg10Pct > 0 AND chg30Pct > 0 AND surgeStartSec >= 15)) '
    + 'AND riseLegAmplPct >= 5 '
    + 'AND (riseConcentrationPct < 85 OR riseConcentrationPct IS NULL) '
    + 'AND (tradedBlkConcPct < 60 OR tradedBlkConcPct IS NULL) '
    + 'AND (tradedBlkChg5Pct >= 0 AND (tradedBlkChg5Pct < 40 OR tradedBlkConcPct < 60) OR tradedBlkChg5Pct IS NULL) '
    + 'AND secSinceLastExit <= 300 AND currentVsLaunchPct <= 100';
const STALL_TYPE_COND = "(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'market_maker_late_pit') AND lastExitKind == 'stall' "
    + 'AND (lastExitWeakZhuang != 1 OR lastExitWeakZhuang IS NULL) '
    + 'AND anchorTickIsBuy == 1 AND anchor15sMaxBuyBnb >= 0.05 '
    + 'AND (riseLegSec >= 15 OR (chg5Pct > 0 AND chg10Pct > 0 AND chg30Pct > 0 AND surgeStartSec >= 15)) '
    + 'AND riseLegAmplPct >= 5 '
    + 'AND (riseConcentrationPct < 85 OR riseConcentrationPct IS NULL) '
    + 'AND (tradedBlkConcPct < 60 OR tradedBlkConcPct IS NULL) '
    + 'AND (tradedBlkChg5Pct >= 0 AND (tradedBlkChg5Pct < 40 OR tradedBlkConcPct < 60) OR tradedBlkChg5Pct IS NULL) '
    + 'AND secSinceLastExit <= 300';
const MM_TYPE_COND = 'boughtByPointType IS NOT NULL AND lastExitKind == \'mm_exit\' '
    + 'AND (riseLegSec >= 15 OR (chg5Pct > 0 AND chg10Pct > 0 AND chg30Pct > 0 AND surgeStartSec >= 15)) '
    + 'AND riseLegAmplPct >= 5 '
    + 'AND (riseConcentrationPct < 85 OR riseConcentrationPct IS NULL) '
    + 'AND (tradedBlkConcPct < 60 OR tradedBlkConcPct IS NULL) '
    + 'AND (tradedBlkChg5Pct >= 0 AND (tradedBlkChg5Pct < 40 OR tradedBlkConcPct < 60) OR tradedBlkChg5Pct IS NULL) '
    + 'AND secSinceLastExit <= 300 '
    + 'AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300';

console.log('A. classifyExitKind 纯函数（离场腿签名 → kind）');
{
    const f = (cond) => classifyExitKind({ condition: cond });
    check('A1 stall 签名（idleSecSinceLastSubstantialTick）→ stall', () => assert.strictEqual(f('idleSecSinceLastSubstantialTick >= 55'), 'stall'));
    check('A2 下跌止损 A/B/F 签名（fallLegSecAfterEntry）→ downtrend',
        () => assert.strictEqual(f('marketCap >= 6 AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15'), 'downtrend'));
    check('A3 地板慢窗臂（marketCap<6 同款 AfterEntry 键）→ downtrend',
        () => assert.strictEqual(f('(marketCap < 6 OR marketCap IS NULL) AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15'), 'downtrend'));
    check('A4 弱庄时间腿（entryWeakZhuangShape 旧条件串）→ weak_zhuang',
        () => assert.strictEqual(f('entryWeakZhuangShape == 1 AND realHoldDuration >= 60'), 'weak_zhuang'));
    check('A4b 弱庄检测腿（T29X sellKind=detection + passGate=weak_zhuang，条件串已无 entryWeakZhuangShape）→ weak_zhuang',
        () => assert.strictEqual(classifyExitKind({ sellKind: 'detection', passGate: 'weak_zhuang', condition: 'realHoldDuration >= 60' }), 'weak_zhuang'));
    check('A5 做市专属卖腿 → mm_exit（T353；反证：hardStopLoss 的 != 排除臂不误归 / 尖刺 / 收益100%止盈仍 → other）',
        () => {
            assert.strictEqual(f("(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'market_maker_late_pit') AND blockGapLe1Pct64 < 75 AND profitPercent <= -20"), 'mm_exit');
            assert.strictEqual(f("(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'market_maker_late_pit') AND profitPercent <= -25 AND anchorTickIsBuy == 0"), 'mm_exit');
            assert.strictEqual(f("(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'market_maker_late_pit') AND profitPercent <= -10 AND (actTotalBnb < 1.4 OR (tradesPerSecSinceLaunch < 1.5 AND blockGapLe1Pct16 < 80))"), 'mm_exit');
            assert.strictEqual(f("profitPercent <= -30 AND ((boughtByPointType != 'market_maker_rhythm_pit' AND boughtByPointType != 'market_maker_regular_pit' AND boughtByPointType != 'mm_early_confirm' AND boughtByPointType != 'market_maker_late_pit') OR boughtByPointType IS NULL)"), 'other');
            assert.strictEqual(f('chg5Pct >= 30 AND profitPercent >= 20'), 'other');
            assert.strictEqual(f('profitPercent > 100 AND fallLegDepthPct >= 5'), 'other');
        });
    check('A6 无 condition（引擎级止损/毕业卖构造的等价 strategy）→ other',
        () => {
            assert.strictEqual(classifyExitKind({}), 'other');
            assert.strictEqual(classifyExitKind(null), 'other');
        });
    check('A7 AST 腿 conditionText 形状同款（双形状兼容）→ downtrend',
        () => assert.strictEqual(classifyExitKind({ conditionText: 'fallLegSecAfterEntry >= 15' }), 'downtrend'));
    check('A8 签名互斥自检：主包现行卖腿逐条归四类、断流腿 isStallSellLeg 与 classifyExitKind 一致',
        () => {
            for (const l of PACK_DEFINITION.sellLegs) {
                const k = classifyExitKind(l);
                assert.ok(['stall', 'downtrend', 'weak_zhuang', 'mm_exit', 'other'].includes(k), `${l.id} 归 ${k}`);
                assert.strictEqual(k === 'stall', isStallSellLeg(l), `${l.id} 的 stall 签名两处不一致`);
            }
        });
}

console.log('B. markLastExitKind 锁存（覆盖写）+ secSinceLastExit（卖出后秒数现算）');
{
    const T0 = 1790802000000;
    const mkFA = () => {
        const fa = new FA({}, { info() {}, warn() {}, error() {} });
        fa.registerToken('0xt', { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
        return fa;
    };
    check('B1 未卖出：lastExitKind=null、secSinceLastExit=null（两臂都不触发）',
        () => {
            const f = mkFA().buildFactorMap('0xt', T0 + 1000);
            assert.strictEqual(f.lastExitKind, null);
            assert.strictEqual(f.secSinceLastExit, null);
        });
    const fa1 = mkFA();
    fa1.markLastExitKind('0xt', 'stall', T0 + 100);
    check('B2 写 stall(+atMs) → 发射 stall + secSinceLastExit=0.9（(now−atMs)/1000）',
        () => {
            const f = fa1.buildFactorMap('0xt', T0 + 1000);
            assert.strictEqual(f.lastExitKind, 'stall');
            assert.strictEqual(f.secSinceLastExit, 0.9);
        });
    check('B3 覆盖写：再写 downtrend(+atMs) → 发射 downtrend，secSinceLastExit 同步更新',
        () => {
            fa1.markLastExitKind('0xt', 'downtrend', T0 + 1500);
            const f = fa1.buildFactorMap('0xt', T0 + 2000);
            assert.strictEqual(f.lastExitKind, 'downtrend');
            assert.strictEqual(f.secSinceLastExit, 0.5);
        });
    check('B4 非白名单 kind no-op 不写脏值；未知 token no-op 不 throw',
        () => {
            const fa2 = mkFA();
            fa2.markLastExitKind('0xt', 'nope', T0);
            const f = fa2.buildFactorMap('0xt', T0 + 1000);
            assert.strictEqual(f.lastExitKind, null);
            assert.strictEqual(f.secSinceLastExit, null);
            assert.doesNotThrow(() => mkFA().markLastExitKind('0xnope', 'stall', T0));
        });
    check('B5 weak_zhuang / mm_exit / other 白名单也写；atMs 缺失不覆盖时刻（secSinceLastExit 保持上一次）',
        () => {
            const fa3 = mkFA();
            fa3.markLastExitKind('0xt', 'weak_zhuang', T0 + 500);
            assert.strictEqual(fa3.buildFactorMap('0xt', T0 + 1000).lastExitKind, 'weak_zhuang');
            assert.strictEqual(fa3.buildFactorMap('0xt', T0 + 1000).secSinceLastExit, 0.5);
            fa3.markLastExitKind('0xt', 'mm_exit');  // T353 白名单
            assert.strictEqual(fa3.buildFactorMap('0xt', T0 + 1500).lastExitKind, 'mm_exit');
            fa3.markLastExitKind('0xt', 'other');  // 无 atMs → 不覆盖时刻
            assert.strictEqual(fa3.buildFactorMap('0xt', T0 + 2000).lastExitKind, 'other');
            assert.strictEqual(fa3.buildFactorMap('0xt', T0 + 2000).secSinceLastExit, 1.5);
        });
}

console.log('C. markRebought 锁存（写一次=跨腿每票补一次去重）');
{
    const T0 = 1790802000000;
    const mkFA = () => {
        const fa = new FA({}, { info() {}, warn() {}, error() {} });
        fa.registerToken('0xt', { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
        return fa;
    };
    check('C1 未回补：rebought=null（两腿 condition rebought == null 恒真不拦）',
        () => assert.strictEqual(mkFA().buildFactorMap('0xt', T0 + 1000).rebought, null));
    const fa1 = mkFA();
    fa1.markRebought('0xt');
    check('C2 写一次 → 发射 1；重复写不覆盖（写一次）',
        () => {
            assert.strictEqual(fa1.buildFactorMap('0xt', T0 + 1000).rebought, 1);
            fa1.markRebought('0xt');
            assert.strictEqual(fa1.buildFactorMap('0xt', T0 + 2000).rebought, 1);
        });
    check('C3 未知 token no-op 不 throw',
        () => assert.doesNotThrow(() => mkFA().markRebought('0xnope')));
    const faW = mkFA();
    check('C4 markLastExitWeakZhuang 锁存（覆盖写）：未写=null / true→1 / false→0',
        () => {
            assert.strictEqual(faW.buildFactorMap('0xt', T0 + 1000).lastExitWeakZhuang, null);
            faW.markLastExitWeakZhuang('0xt', true);
            assert.strictEqual(faW.buildFactorMap('0xt', T0 + 2000).lastExitWeakZhuang, 1);
            faW.markLastExitWeakZhuang('0xt', false);
            assert.strictEqual(faW.buildFactorMap('0xt', T0 + 3000).lastExitWeakZhuang, 0);
        });
    check('C5 未知 token no-op 不 throw',
        () => assert.doesNotThrow(() => mkFA().markLastExitWeakZhuang('0xnope', true)));
}

console.log('D. 注册表两类型逐字锁');
{
    const d = R.POINT_TYPES.find((t) => t.id === DOWN);
    const s = R.POINT_TYPES.find((t) => t.id === STALL);
    const m = R.POINT_TYPES.find((t) => t.id === MM);
    check('D1 三类型在场、active:true、排位前三位（downtrend[0] / stall[1] / mm_recovery_reentry[2]）',
        () => {
            assert.ok(d && s);
            assert.strictEqual(d.active, true);
            assert.strictEqual(s.active, true);
            assert.strictEqual(m.active, true);
            assert.strictEqual(R.POINT_TYPES[0].id, DOWN);
            assert.strictEqual(R.POINT_TYPES[1].id, STALL);
            assert.strictEqual(R.POINT_TYPES[2].id, MM);
            // 版本锁随注册表 bump 同步（2026-12-04：PT125→PT133，PT126~PT133=做市买入规则逐刀）
            assert.strictEqual(R.POINT_TYPE_VERSION, 'PT219');
        });
    check('D2 判据 / policy 逐字',
        () => {
            assert.strictEqual(d.condition, DOWN_TYPE_COND);
            assert.strictEqual(s.condition, STALL_TYPE_COND);
            assert.strictEqual(m.condition, MM_TYPE_COND);
            assert.deepStrictEqual(d.policy, POLICY);
            assert.deepStrictEqual(s.policy, POLICY);
            assert.deepStrictEqual(m.policy, POLICY);
        });
    check('D3 缺省激活表：两类型已激活（active:true 落定开启）',
        () => {
            assert.strictEqual(R.effectivePointTypeActive(null)[DOWN], true);
            assert.strictEqual(R.effectivePointTypeActive(null)[STALL], true);
            assert.strictEqual(R.effectivePointTypeActive(null)[MM], true);
        });
}

console.log('E. 主包 P22/P23 腿形状锁');
{
    const legs = PACK_DEFINITION.buyLegs;
    const p22 = legs.find((l) => l.priority === 22);
    const p23 = legs.find((l) => l.priority === 23);
    const p30 = legs.find((l) => l.priority === 30);
    check('E1 P22/P23/P30 形状：priority 22/23/30 / 绑定类型 / buyPhase repeat / maxExecutions 1 / cards 4 / signalGate(maxTriggers 3·fpRetry 0，T370)',
        () => {
            assert.ok(p22 && p23 && p30);
            for (const [l, pt] of [[p22, DOWN], [p23, STALL], [p30, MM]]) {
                assert.strictEqual(l.action, 'buy');
                assert.strictEqual(l.pointType, pt);
                assert.strictEqual(l.buyPhase, 'repeat');
                assert.strictEqual(l.maxExecutions, 1);
                assert.strictEqual(l.cards, 4);
                assert.deepStrictEqual(l.signalGate, { maxTriggers: 3, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'] });
            }
        });
    check('E2 腿条件=类型判据加严版（类型子句全在腿条件里）+ 无作弊式砸盘门 + rebought 跨腿去重 + 票龄双边（臂1 带价格门 vsL<=120、两臂均无 athVs）',
        () => {
            for (const [l, typeCond] of [[p22, DOWN_TYPE_COND], [p23, STALL_TYPE_COND]]) {
                const clauses = new Set(l.condition.split(' AND '));
                for (const c of typeCond.split(' AND ')) {
                    if (c === 'anchor15sMaxBuyBnb >= 0.05') continue; // 臂2 点火线加严为 0.09（T279 同款）
                    assert.ok(clauses.has(c), `腿 ${l.priority} 缺类型子句 ${c}`);
                }
                assert.ok(clauses.has('rebought IS NULL'), `腿 ${l.priority} 缺 rebought 去重门`);
                for (const c of ['max10sDropPct <= 30']) assert.ok(clauses.has(c), `腿 ${l.priority} 缺门 ${c}`);
                assert.ok(l.condition.includes('tokenAgeSec >= 15 AND (tokenAgeSec <= 1200 OR lifetimeTradeVolumeBnb <= 10)'), `腿 ${l.priority} 票龄子句须 15s 下界 + 小盘子豁免臂`);
                // 纠错式：两臂均无 athVsFloorPct 门（用户「慢金狗被未大火门挡了」）
                assert.ok(!l.condition.includes('athVsFloorPct'), `腿 ${l.priority} 不应含 athVs 门`);
            }
            // 臂1 带价格门 vsL<=120（用户「止损币二次买回高价不接回」）；臂2 无价格门（断流回补不受）
            assert.ok(p22.condition.includes('currentVsLaunchPct <= 100'), '臂1 应带价格门 currentVsLaunchPct<=100');
            assert.ok(!p23.condition.includes('currentVsLaunchPct'), '臂2 不应含价格门');
            // 臂2 的点火线 0.09 严于类型 0.05（T279 同款）；臂2 无 quietSpan（纠错式=卖出后很快买回）
            assert.ok(p23.condition.includes('anchor15sMaxBuyBnb >= 0.09'));
            assert.ok(!p23.condition.includes('quietSpanMs'), '纠错式断流回补不应要求安静 60s');
        });
    check('E3 validatePack 通过；腿绑定断言含 P22↔DOWN / P23↔STALL / P30↔MM（T353）',
        () => {
            assert.strictEqual(validatePack(PACK_DEFINITION).valid, true);
            const bind = R.assertLegPointTypeBindings(legs, true);
            assert.deepStrictEqual(bind.filter((b) => b.priority === 22), [{ index: 1, priority: 22, pointType: DOWN }]);
            assert.deepStrictEqual(bind.filter((b) => b.priority === 23), [{ index: 2, priority: 23, pointType: STALL }]);
            assert.deepStrictEqual(bind.filter((b) => b.priority === 30), [{ index: 6, priority: 30, pointType: MM }]);
        });

    check('E5 ★T355 判据只针对做市币形态：boughtByPointType 做市四类型通过 / 非做市类型与 null 被拒 / 离场 kind 不匹配（含 mm_exit=做市形态已破）被拒', () => {
        const ev = new ConditionEvaluator();
        const dAst = ev.parseCondition(DOWN_TYPE_COND);
        const sAst = ev.parseCondition(STALL_TYPE_COND);
        const GOOD_D = {
            boughtByPointType: 'market_maker_regular_pit', lastExitKind: 'downtrend',
            riseLegSec: 20, chg5Pct: 1, chg10Pct: 1, chg30Pct: 1, surgeStartSec: 20, riseLegAmplPct: 8,
            riseConcentrationPct: 50, tradedBlkConcPct: 30, tradedBlkChg5Pct: 10,
            secSinceLastExit: 60, currentVsLaunchPct: 90,
        };
        const GOOD_S = {
            boughtByPointType: 'mm_early_confirm', lastExitKind: 'stall', lastExitWeakZhuang: null,
            anchorTickIsBuy: 1, anchor15sMaxBuyBnb: 0.2,
            riseLegSec: 20, chg5Pct: 1, chg10Pct: 1, chg30Pct: 1, surgeStartSec: 20, riseLegAmplPct: 8,
            riseConcentrationPct: 50, tradedBlkConcPct: 30, tradedBlkChg5Pct: 10, secSinceLastExit: 60,
        };
        for (const t of ['market_maker_rhythm_pit', 'market_maker_regular_pit', 'mm_early_confirm', 'market_maker_late_pit']) {
            assert.strictEqual(ev.evaluate(dAst, { ...GOOD_D, boughtByPointType: t }), true, 'down ' + t);
            assert.strictEqual(ev.evaluate(sAst, { ...GOOD_S, boughtByPointType: t }), true, 'stall ' + t);
        }
        for (const t of ['steady_trend_climb', 'suspected_weak_zhuang', 'high_hold_retail', 'unfired_low_activity', 'famous_holder_cold_pit', null]) {
            assert.strictEqual(ev.evaluate(dAst, { ...GOOD_D, boughtByPointType: t }), false, 'down reject ' + t);
            assert.strictEqual(ev.evaluate(sAst, { ...GOOD_S, boughtByPointType: t }), false, 'stall reject ' + t);
        }
        for (const k of ['mm_exit', 'other', 'weak_zhuang', null]) {
            assert.strictEqual(ev.evaluate(dAst, { ...GOOD_D, lastExitKind: k }), false, 'down kind reject ' + k);
            assert.strictEqual(ev.evaluate(sAst, { ...GOOD_S, lastExitKind: k }), false, 'stall kind reject ' + k);
        }
        assert.ok(!DOWN_TYPE_COND.includes('boughtByPointType IS NOT NULL'));
        assert.ok(!STALL_TYPE_COND.includes('boughtByPointType IS NOT NULL'));
    });
    check('E4 P30 腿条件=MM 类型判据加严版（+ rebought / max10sDrop / 票龄双边）',
        () => {
            const clauses = new Set(p30.condition.split(' AND '));
            for (const c of MM_TYPE_COND.split(' AND ')) assert.ok(clauses.has(c), 'P30 缺类型子句 ' + c);
            assert.ok(clauses.has('rebought IS NULL'));
            assert.ok(clauses.has('max10sDropPct <= 30'));
            assert.ok(p30.condition.includes('tokenAgeSec >= 15 AND (tokenAgeSec <= 1200 OR lifetimeTradeVolumeBnb <= 10)'));
        });
}

console.log('F. ★FA preFilter 区间并集不变');
{
    const CE = ConditionEvaluator;
    const legs = PACK_DEFINITION.buyLegs;
    const first = legs.filter((l) => l.buyPhase === 'first');
    const reentry = legs.filter((l) => l.buyPhase === 'repeat');
    const rangesOf = (ls) => ls.map((l) => CE.extractBuyRangeFromCondition(l.condition)).filter(Boolean);
    const inAny = (rs, ageMin) => rs.some((r) => !(ageMin < (r.minAgeMinutes ?? -Infinity)) && !(ageMin > (r.maxAgeMinutes ?? Infinity)));
    const countDiff = (ra, rb) => { let d = 0; for (let x = -600; x <= 3000; x += 0.01) if (inAny(ra, x) !== inAny(rb, x)) d++; return d; };
    check('F1 三条回补腿（P22/P23/P30）的 age 区间都=下界 0.25 分钟、无上界（下界 15s；T310 起小盘子豁免臂让上界变 ∞）',
        () => {
            assert.strictEqual(reentry.length, 3);
            for (const l of reentry) assert.deepStrictEqual(CE.extractBuyRangeFromCondition(l.condition), { minAgeMinutes: 0.25 });
        });
    check('F2 含回补腿与只首买腿的并集逐点相同（回补 age 区间在首买并集内）',
        () => assert.strictEqual(countDiff(rangesOf(legs), rangesOf(first)), 0));
}

console.log('G. 未知因子三防线');
{
    const fa = new FA({}, { info() {}, warn() {}, error() {} });
    const FA_KEYS = fa.getFactorKeys();
    const ev = new ConditionEvaluator();
    const errs = (cond) => ev.validateCondition(ev.parseCondition(cond), FA_KEYS).errors;
    check('G1 lastExitKind / secSinceLastExit / rebought / lastExitWeakZhuang 在 FA 键集（条件三防线自动认得）',
        () => assert.ok(FA_KEYS.has('lastExitKind') && FA_KEYS.has('secSinceLastExit') && FA_KEYS.has('rebought') && FA_KEYS.has('lastExitWeakZhuang')));
    check('G2 两腿与两类型判据的键全在 FA 键集',
        () => {
            for (const l of PACK_DEFINITION.buyLegs.filter((x) => x.buyPhase === 'repeat')) assert.deepStrictEqual(errs(l.condition), []);
            assert.deepStrictEqual(errs(DOWN_TYPE_COND), []);
            assert.deepStrictEqual(errs(STALL_TYPE_COND), []);
            assert.deepStrictEqual(errs(MM_TYPE_COND), []);
        });
    check('G3 反证：换入未知键即被拦（防线活着）',
        () => {
            const e = errs(DOWN_TYPE_COND.replace('lastExitKind', 'lastExitKindX'));
            assert.ok(e.some((x) => x.includes('未知因子')), JSON.stringify(e));
        });
}

console.log('H. 引擎接线源码锁');
{
    const rt = fs.readFileSync(path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine.js'), 'utf8');
    const bt = fs.readFileSync(path.join(ROOT, 'src/trading-engine/implementations/BacktestEngine.js'), 'utf8');
    check('H1 两引擎卖出成交点：classifyExitKind → markLastExitKind（覆盖写 kind）+ stall 分支 markLastExitWeakZhuang（弱庄无承接门 hit）',
        () => {
            for (const src of [rt, bt]) {
                assert.ok(/markLastExitKind\(/.test(src), '卖出成交点缺 markLastExitKind');
                assert.ok(/markLastExitWeakZhuang\(/.test(src), '卖出成交点缺 markLastExitWeakZhuang（弱庄无承接锁存）');
                assert.ok(/_exitKind === 'stall'/.test(src), '缺 stall 分支判断');
                assert.ok(/id === 'weak_zhuang'/.test(src), '缺 weak_zhuang 门 hit 提取');
            }
        });
    check('H2 两引擎买入成交点 buyPhase===\'repeat\' → markRebought',
        () => {
            for (const src of [rt, bt]) {
                assert.ok(/strategy\.buyPhase === 'repeat'/.test(src) && /markRebought\(/.test(src), '买入成交点缺 buyPhase repeat → markRebought');
            }
        });
    check('H3 classifyExitKind 已从 stall-sell-leg 导出',
        () => {
            for (const src of [rt, bt]) assert.ok(/classifyExitKind/.test(src.split('_emitSellSignal')[0]), 'import 缺 classifyExitKind');
        });
}

console.log(`\n纠正过错式买入两臂单测：${passed} 通过，${failed} 失败${failed ? ' ❌' : ''}`);
if (failed) process.exit(1);
