#!/usr/bin/env node
/**
 * T353 做市离场后·涨势恢复回补（mm_recovery_reentry / 主包 P30 / POINT_TYPE_VERSION PT195）——零 DB 零网络。
 *
 * 起因（2026-12-17）：用户看 w48-3-1217（4e458709）暖橘猫 0x4cf7ef44…7777 信号页问
 * 「恢复上涨后为何没有再次买入？」——01:08:05 P26 普通做市币首买 curVs=108.01%，01:08:25
 * mmShapeBreak 做市形态破位全清（−11.4%），随后价格回升到买价 +688%，但全清后
 * （1）buyPhase='first' 首买腿在 completedPairs>0 时不可见；（2）仅有的两条 repeat 腿
 * P22/P23 要求 lastExitKind=='downtrend'/'stall'，而 mmShapeBreak 原归 'other' → 再买零触发。
 * 用户裁定「好，新增针对该离场类型的 repeat 回补腿」/「或者，做市币开启第二次买入也可以」。
 *
 * 落地：
 *   - classifyExitKind 新增第五类 'mm_exit'（做市专属卖腿：mmShapeBreak / mmStopLoss / mmBreakdownExit——
 *     条件带正向 boughtByPointType == 做市类型 子句；hardStopLoss 的 != 排除臂不误归）
 *   - FA markLastExitKind 白名单 + 'mm_exit'
 *   - 注册表新类型 mm_recovery_reentry（active:true，阶梯第三位：downtrend/stall 之后）
 *   - 主包 P30（priority 30、buyPhase:'repeat'、maxExecutions 1、cards 4、rebought 跨腿去重）
 *
 * 覆盖：
 *   A. classifyExitKind 离场 kind 真值表（三条做市专属卖腿 → mm_exit；反证 hardStopLoss/尖刺/止盈 → other）
 *   B. FA markLastExitKind 白名单 mm_exit（覆盖写/发射键/非白名单 no-op）
 *   C. 注册表类型逐字锁 + 排位 + policy + 缺省激活
 *   D. 主包 P30 腿形状锁 + validatePack + 绑定 + preFilter 区间并集不变（红线 14）
 *   E. 腿/类型条件真值表（逐子句破线 + 恰线 + null/fail-closed + 缺证据方向）
 *   F. ★案源票 暖橘猫真实 237 笔 tick 重放（夹具 `_fixture_mm_recovery_reentry_4cf7.json`）：
 *      mm_exit 锁存后 01:09:29 起触发 5 笔 tick（curVs 168.84~198.27 / riseLegSec 17~20 /
 *      riseLegAmplPct 13.78~26.24 / 四道质量门全过）★反证：旧行为 lastExitKind='other' 零触发、
 *      P22/P23 零触发（=用户看到的「恢复上涨后没有再次买入」）
 *   G. 未知因子三防线（腿条件与类型判据键全在 FA 键集；反证未知键被拦）
 *
 * 用法：node test/_test_mm_recovery_reentry.cjs
 */
'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const { classifyExitKind } = require(path.join(ROOT, 'src/trading-engine/core/stall-sell-leg.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
const { validatePack } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
const FX = require(path.join(__dirname, '_fixture_mm_recovery_reentry_4cf7.json'));

let passed = 0, failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}

const MM = 'mm_recovery_reentry';
const POLICY = { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' };
const MM_TYPE_COND = 'boughtByPointType IS NOT NULL AND lastExitKind == \'mm_exit\' '
    + 'AND (riseLegSec >= 15 OR (chg5Pct > 0 AND chg10Pct > 0 AND chg30Pct > 0 AND surgeStartSec >= 15)) '
    + 'AND riseLegAmplPct >= 5 '
    + 'AND (riseConcentrationPct < 85 OR riseConcentrationPct IS NULL) '
    + 'AND (tradedBlkConcPct < 60 OR tradedBlkConcPct IS NULL) '
    + 'AND (tradedBlkChg5Pct >= 0 AND (tradedBlkChg5Pct < 40 OR tradedBlkConcPct < 60) OR tradedBlkChg5Pct IS NULL) '
    + 'AND secSinceLastExit <= 300 '
    + 'AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300';
const MM_LEG_COND = MM_TYPE_COND
    + ' AND rebought IS NULL AND max10sDropPct <= 30 AND tokenAgeSec >= 15 AND (tokenAgeSec <= 1200 OR lifetimeTradeVolumeBnb <= 10)';
const ev = new ConditionEvaluator();
const AST = ev.parseCondition(MM_LEG_COND);
const TYPE_AST = ev.parseCondition(MM_TYPE_COND);

/** 完整满足腿条件的基准因子表（逐项恰线以上留余量） */
const GOOD = {
    boughtByPointType: 'market_maker_regular_pit',
    lastExitKind: 'mm_exit',
    riseLegSec: 17, surgeStartSec: 17, riseLegAmplPct: 13.78,
    chg5Pct: 1, chg10Pct: 1, chg30Pct: 1,
    riseConcentrationPct: 80, tradedBlkConcPct: 40, tradedBlkChg5Pct: 8,
    secSinceLastExit: 64,
    currentVsLaunchPct: 168,
    rebought: null, max10sDropPct: 27.5,
    tokenAgeSec: 92, lifetimeTradeVolumeBnb: 15.7,
};
const evalLeg = (over = {}) => ev.evaluate(AST, { ...GOOD, ...over });
const evalType = (over = {}) => ev.evaluate(TYPE_AST, { ...GOOD, ...over });

console.log('A. classifyExitKind 离场 kind 真值表（T353 新增 mm_exit）');
{
    const f = (cond) => classifyExitKind({ condition: cond });
    const mmPrefix = "(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm') AND ";
    check('A1 mmShapeBreak（做市形态破位）→ mm_exit', () => {
        const l = PACK_DEFINITION.sellLegs.find((x) => x.id === 'mmShapeBreak');
        assert.ok(l);
        assert.strictEqual(classifyExitKind(l), 'mm_exit');
    });
    check('A2 mmStopLoss（做市币止损）→ mm_exit；mmBreakdownExit（做市币破位）→ mm_exit', () => {
        for (const id of ['mmStopLoss', 'mmBreakdownExit']) {
            const l = PACK_DEFINITION.sellLegs.find((x) => x.id === id);
            assert.ok(l, `缺卖腿 ${id}`);
            assert.strictEqual(classifyExitKind(l), 'mm_exit', `${id} 应归 mm_exit`);
        }
    });
    check('A2b T364：无新买盘硬出口 noBuyExit（id=noBuyExit，无 condition）→ mm_exit；其它无 condition 硬出口仍 other', () => {
        assert.strictEqual(classifyExitKind({ id: 'noBuyExit', name: '做市币无新买盘离场', action: 'sell', cards: 'all', bypassDebounce: true, priority: 0 }), 'mm_exit');
        assert.strictEqual(classifyExitKind({ id: 'premiseExit', action: 'sell' }), 'other');
        assert.strictEqual(classifyExitKind({ id: 'firstBlockExit', action: 'sell' }), 'other');
    });
    check('A3 ★反证：hardStopLoss 的 != 排除臂不误归 mm_exit → other；尖刺/收益止盈/断流/下跌止损不受影响', () => {
        const hs = PACK_DEFINITION.sellLegs.find((x) => x.id === 'hardStopLoss');
        assert.strictEqual(classifyExitKind(hs), 'other');
        assert.strictEqual(f('chg5Pct >= 30 AND profitPercent >= 20'), 'other');
        assert.strictEqual(f('profitPercent > 100 AND fallLegDepthPct >= 5'), 'other');
        assert.strictEqual(f('idleSecSinceLastSubstantialTick >= 55'), 'stall');
        assert.strictEqual(f('marketCap >= 6 AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15'), 'downtrend');
    });
    check('A4 AST 腿 conditionText 双形状兼容 → mm_exit', () => {
        assert.strictEqual(classifyExitKind({ conditionText: mmPrefix + 'blockGapLe1Pct64 < 75 AND profitPercent <= -20' }), 'mm_exit');
        assert.strictEqual(classifyExitKind({ conditionText: mmPrefix + 'profitPercent <= -10 AND actTotalBnb < 1.4' }), 'mm_exit');
    });
    check('A5 主包全部卖腿逐条归类：做市专属四条（三条做市卖腿 + T360 高点回撤锁利 profitLockExit）恰好 mm_exit，其余仍落原四类', () => {
        const got = PACK_DEFINITION.sellLegs.map((l) => [l.id, classifyExitKind(l)]);
        const mmIds = got.filter(([, k]) => k === 'mm_exit').map(([id]) => id).sort();
        assert.deepStrictEqual(mmIds, ['mmBreakdownExit', 'mmShapeBreak', 'mmStopLoss', 'profitLockExit']);
        for (const [id, k] of got) {
            if (!mmIds.includes(id)) assert.ok(['stall', 'downtrend', 'weak_zhuang', 'other'].includes(k), `${id} 归 ${k}`);
        }
    });
}

console.log('B. FA markLastExitKind 白名单含 mm_exit');
{
    const T0 = 1790802000000;
    const mkFA = () => {
        const fa = new FA({}, { info() {}, warn() {}, error() {} });
        fa.registerToken('0xt', { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
        return fa;
    };
    check('B1 写 mm_exit(+atMs) → lastExitKind=mm_exit、secSinceLastExit 正常、覆盖写生效', () => {
        const fa = mkFA();
        fa.markLastExitKind('0xt', 'stall', T0 + 100);
        fa.markLastExitKind('0xt', 'mm_exit', T0 + 500);
        const f = fa.buildFactorMap('0xt', T0 + 1000);
        assert.strictEqual(f.lastExitKind, 'mm_exit');
        assert.strictEqual(f.secSinceLastExit, 0.5);
    });
    check('B2 未知 kind 仍 no-op（白名单没被放宽成任意字符串）', () => {
        const fa = mkFA();
        fa.markLastExitKind('0xt', 'mm_breakdown', T0);
        assert.strictEqual(fa.buildFactorMap('0xt', T0 + 1000).lastExitKind, null);
    });
}

console.log('C. 注册表类型 mm_recovery_reentry 逐字锁');
{
    const t = R.POINT_TYPES.find((x) => x.id === MM);
    check('C1 类型在场 / active:true / 排位第三（downtrend[0] → stall[1] → mm[2] → famous[3]）', () => {
        assert.ok(t);
        assert.strictEqual(t.active, true);
        assert.strictEqual(R.POINT_TYPES[0].id, 'downtrend_recovery_reentry');
        assert.strictEqual(R.POINT_TYPES[1].id, 'stall_recovery_reentry');
        assert.strictEqual(R.POINT_TYPES[2].id, MM);
        assert.strictEqual(R.POINT_TYPES[3].id, 'famous_holder_cold_pit');
        assert.strictEqual(R.POINT_TYPE_VERSION, 'PT217');
    });
    check('C2 判据逐字 + policy 全豁+塞单门 + label', () => {
        assert.strictEqual(t.condition, MM_TYPE_COND);
        assert.deepStrictEqual(t.policy, POLICY);
        assert.strictEqual(t.label, '做市离场后·涨势恢复回补：做市破位/止损清仓后重新走出确认上涨腿');
    });
    check('C3 缺省激活表含本类型 true；assertPointTypesValid 过 FA 真键集', () => {
        assert.strictEqual(R.effectivePointTypeActive(null)[MM], true);
        const fa = new FA({}, { info() {}, warn() {}, error() {} });
        R.assertPointTypesValid([...fa.getFactorKeys()]);
    });
}

console.log('D. 主包 P30 腿形状锁 + 红线 14');
{
    const legs = PACK_DEFINITION.buyLegs;
    const p30 = legs.find((l) => l.priority === 30);
    check('D1 P30：priority 30 / pointType mm_recovery_reentry / buyPhase repeat / maxExecutions 1 / cards 4 / signalGate', () => {
        assert.ok(p30);
        assert.strictEqual(legs[legs.length - 2], p30, 'P30 保持原位（T363 P31 后段做市追加在其后，既有位置 id 零漂移）');
        assert.strictEqual(p30.action, 'buy');
        assert.strictEqual(p30.pointType, MM);
        assert.strictEqual(p30.buyPhase, 'repeat');
        assert.strictEqual(p30.maxExecutions, 1);
        assert.strictEqual(p30.cards, 4);
        assert.deepStrictEqual(p30.signalGate, { maxTriggers: 1, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'] });
    });
    check('D2 腿条件 = 类型判据 + rebought / max10sDropPct / 票龄双边（逐字）', () => {
        assert.strictEqual(p30.condition, MM_LEG_COND);
        const clauses = new Set(p30.condition.split(' AND '));
        for (const c of MM_TYPE_COND.split(' AND ')) assert.ok(clauses.has(c), `缺类型子句 ${c}`);
        assert.ok(clauses.has('rebought IS NULL'));
        assert.ok(clauses.has('max10sDropPct <= 30'));
        assert.ok(p30.condition.includes('tokenAgeSec >= 15 AND (tokenAgeSec <= 1200 OR lifetimeTradeVolumeBnb <= 10)'));
    });
    check('D3 validatePack 通过；绑定断言含 index 23 / priority 30 / mm_recovery_reentry', () => {
        assert.strictEqual(validatePack(PACK_DEFINITION).valid, true);
        const bind = R.assertLegPointTypeBindings(legs, true);
        assert.deepStrictEqual(bind.filter((b) => b.priority === 30), [{ index: 23, priority: 30, pointType: MM }]);
    });
    check('D4 ★preFilter 下界 15s 不拉低（P30 age 区间={minAgeMinutes:0.25} 无上界；并入后首买并集不变）', () => {
        const pf = ConditionEvaluator.extractBuyRangeFromCondition(p30.condition);
        assert.deepStrictEqual(pf, { minAgeMinutes: 0.25 });
        const rangesOf = (ls) => ls.map((l) => ConditionEvaluator.extractBuyRangeFromCondition(l.condition)).filter(Boolean);
        const inAny = (rs, ageMin) => rs.some((r) => !(ageMin < (r.minAgeMinutes ?? -Infinity)) && !(ageMin > (r.maxAgeMinutes ?? Infinity)));
        const ra = rangesOf(legs);
        const rb = rangesOf(legs.filter((l) => l.buyPhase === 'first'));
        for (let x = -60; x <= 3000; x += 0.05) assert.strictEqual(inAny(ra, x), inAny(rb, x), `age=${x} 并集变化`);
    });
}

console.log('E. 条件真值表（MM 类型判据 + P30 腿附加门）');
{
    check('E1 基准因子表：类型判据与腿条件均 true', () => {
        assert.strictEqual(evalType(), true);
        assert.strictEqual(evalLeg(), true);
    });
    check('E2 lastExitKind 必须是 mm_exit：downtrend / stall / other / null 全 false（★反证：旧行为 other 永远不触发）', () => {
        for (const k of ['downtrend', 'stall', 'weak_zhuang', 'other', null]) {
            assert.strictEqual(evalLeg({ lastExitKind: k }), false, `lastExitKind=${k}`);
        }
    });
    check('E3 boughtByPointType null → false', () => {
        assert.strictEqual(evalLeg({ boughtByPointType: null }), false);
        assert.strictEqual(evalLeg({ boughtByPointType: 'steady_trend_climb' }), true); // 类型不限定首买类型，只认离场 kind
    });
    check('E4 上涨腿确认 OR 臂：riseLegSec>=15 单臂 / chg5&10&30 全正 ∧ surgeStartSec>=15 单臂；少一条即 false', () => {
        const base = { riseLegSec: 14.99, surgeStartSec: 15, chg5Pct: 1, chg10Pct: 1, chg30Pct: 1 };
        assert.strictEqual(evalLeg(base), true, 'chg 全正 + surgeStartSec>=15 臂');
        assert.strictEqual(evalLeg({ ...base, surgeStartSec: 14.99 }), false);
        assert.strictEqual(evalLeg({ ...base, chg5Pct: 0 }), false);
        assert.strictEqual(evalLeg({ ...base, chg10Pct: -1 }), false);
        assert.strictEqual(evalLeg({ ...base, chg30Pct: 0 }), false);
        assert.strictEqual(evalLeg({ ...base, chg5Pct: 0, surgeStartSec: 100, riseLegSec: 15 }), true, 'riseLegSec>=15 臂');
        assert.strictEqual(evalLeg({ ...base, chg5Pct: 0, riseLegSec: 14.99 }), false);
    });
    check('E5 riseLegAmplPct 恰线 5', () => {
        assert.strictEqual(evalLeg({ riseLegAmplPct: 4.99 }), false);
        assert.strictEqual(evalLeg({ riseLegAmplPct: 5 }), true);
    });
    check('E6 三道上涨腿质量门（恰线 + IS NULL 臂）', () => {
        assert.strictEqual(evalLeg({ riseConcentrationPct: 85 }), false);
        assert.strictEqual(evalLeg({ riseConcentrationPct: 84.99 }), true);
        assert.strictEqual(evalLeg({ riseConcentrationPct: null }), true);
        assert.strictEqual(evalLeg({ tradedBlkConcPct: 60 }), false);
        assert.strictEqual(evalLeg({ tradedBlkConcPct: 59.99 }), true);
        assert.strictEqual(evalLeg({ tradedBlkConcPct: null }), true);
        assert.strictEqual(evalLeg({ tradedBlkChg5Pct: -0.01, tradedBlkConcPct: 10 }), false);
        assert.strictEqual(evalLeg({ tradedBlkChg5Pct: 39.99, tradedBlkConcPct: 10 }), true);
        assert.strictEqual(evalLeg({ tradedBlkChg5Pct: 40, tradedBlkConcPct: 60 }), false);
        assert.strictEqual(evalLeg({ tradedBlkChg5Pct: 40, tradedBlkConcPct: 59 }), true);
        assert.strictEqual(evalLeg({ tradedBlkChg5Pct: null }), true);
    });
    check('E7 纠错时效 secSinceLastExit <= 300 恰线；null → false（fail-closed）', () => {
        assert.strictEqual(evalLeg({ secSinceLastExit: 300 }), true);
        assert.strictEqual(evalLeg({ secSinceLastExit: 300.01 }), false);
        assert.strictEqual(evalLeg({ secSinceLastExit: null }), false);
    });
    check('E8 做市价位域 currentVsLaunchPct ∈ [80, 300] 恰线；null fail-closed', () => {
        assert.strictEqual(evalLeg({ currentVsLaunchPct: 79.99 }), false);
        assert.strictEqual(evalLeg({ currentVsLaunchPct: 80 }), true);
        assert.strictEqual(evalLeg({ currentVsLaunchPct: 200 }), true);
        assert.strictEqual(evalLeg({ currentVsLaunchPct: 250 }), true);
        assert.strictEqual(evalLeg({ currentVsLaunchPct: 300 }), true);
        assert.strictEqual(evalLeg({ currentVsLaunchPct: 300.01 }), false);
        assert.strictEqual(evalLeg({ currentVsLaunchPct: null }), false);
    });
    check('E9 P30 附加门：rebought 写一次去重 / max10sDropPct<=30 防接盘 / 票龄 15s 下界 + T310 小盘子豁免', () => {
        assert.strictEqual(evalLeg({ rebought: 1 }), false);
        assert.strictEqual(evalLeg({ max10sDropPct: 30 }), true);
        assert.strictEqual(evalLeg({ max10sDropPct: 30.01 }), false);
        assert.strictEqual(evalLeg({ tokenAgeSec: 14.99 }), false);
        assert.strictEqual(evalLeg({ tokenAgeSec: 15 }), true);
        assert.strictEqual(evalLeg({ tokenAgeSec: 1201, lifetimeTradeVolumeBnb: 10 }), true);
        assert.strictEqual(evalLeg({ tokenAgeSec: 1201, lifetimeTradeVolumeBnb: 10.01 }), false);
    });
}

console.log('F. ★案源现场回归：w48-3 暖橘猫 0x4cf7ef44…7777 真实 ticks 重放（237 笔）');
{
    const ADDR = FX.tokenAddress;
    const runReplay = (exitKind) => {
        const fa = new FA({ ignoreLaunchPriceBnb: true }, { info() {}, warn() {}, error() {} });
        fa.registerToken(ADDR, {
            createdAtMs: FX.createdAtMs, totalSupply: FX.totalSupply,
            symbol: FX.symbol, creatorAddress: FX.creatorAddress, platform: FX.platform,
        });
        const out = { hitTicks: [], hitTypeCount: 0, p22Hits: 0, p23Hits: 0, preExitHits: 0, buySnapshot: null };
        const p22 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 22);
        const p23 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 23);
        const p22Ast = ev.parseCondition(p22.condition);
        const p23Ast = ev.parseCondition(p23.condition);
        let lockedBuy = false, lockedExit = false;
        const buyLockMs = Math.floor(FX.buyAtMs / 1000) * 1000; // fire tick 的 block_time 是整秒
        FX.rows.forEach((r, i) => {
            const ts = FX.createdAtMs + r.t * 1000;
            fa.processTick({
                token_address: ADDR,
                trade_type: r.buy ? 'buy' : 'sell',
                trader_address: '0x000000000000000000000000000000000000f001',
                sender_address: '0x000000000000000000000000000000000000' + String(1 + (i % 500)).padStart(4, '0'),
                price_bnb: r.px, bnb_amount: r.bnb, token_amount: r.tok,
                block_number: r.b, log_index: i, timestamp: ts,
                tx_hash: '0xfx' + i, platform: FX.platform,
            }, { emitFactors: false });
            if (!lockedBuy && ts >= buyLockMs) {
                fa.markBoughtByPointType(ADDR, 'market_maker_regular_pit');
                lockedBuy = true;
            }
            if (!lockedExit && ts >= FX.exitAtMs) {
                fa.markLastExitKind(ADDR, exitKind, ts);
                lockedExit = true;
            }
            const f = fa.buildFactorMap(ADDR, ts);
            if (!lockedExit) {
                if (ev.evaluate(AST, f)) out.preExitHits++;
                if (lockedBuy && !out.buySnapshot && Math.abs(f.currentVsLaunchPct - 108.01) < 0.05) {
                    out.buySnapshot = { curVs: f.currentVsLaunchPct, lastExitKind: f.lastExitKind };
                }
                return;
            }
            if (ev.evaluate(AST, f)) {
                out.hitTicks.push({
                    iso: new Date(ts).toISOString().slice(11, 19),
                    curVs: f.currentVsLaunchPct, riseLegSec: f.riseLegSec, riseLegAmplPct: f.riseLegAmplPct,
                    riseConcentrationPct: f.riseConcentrationPct, tradedBlkConcPct: f.tradedBlkConcPct,
                    tradedBlkChg5Pct: f.tradedBlkChg5Pct, secSinceLastExit: f.secSinceLastExit,
                    max10sDropPct: f.max10sDropPct,
                });
            }
            const cls = R.classifyPointType(f, null);
            if (cls && cls.type === MM) out.hitTypeCount++;
            if (ev.evaluate(p22Ast, f)) out.p22Hits++;
            if (ev.evaluate(p23Ast, f)) out.p23Hits++;
        });
        return out;
    };

    const arm = runReplay('mm_exit');
    check('F1 重放校准：买入帧 currentVsLaunchPct≈108.01（与引擎快照 108.01 一致；lastExitKind=null）', () => {
        assert.ok(arm.buySnapshot, '缺买入帧快照');
        assert.ok(Math.abs(arm.buySnapshot.curVs - 108.01) < 0.05, `curVs=${arm.buySnapshot.curVs}`);
        assert.strictEqual(arm.buySnapshot.lastExitKind, null);
    });
    check('F2 mm_exit 锁存后：01:09:29 起共 19 笔 tick 命中（riseLegSec>=15 确认上涨腿 + 四道质量门 + curVs∈[80,300]）', () => {
        assert.strictEqual(arm.preExitHits, 0, '离场前不应命中');
        assert.strictEqual(arm.hitTicks.length, 19);
        assert.strictEqual(arm.hitTicks[0].iso, '01:09:29');
        assert.strictEqual(arm.hitTicks[0].riseLegSec, 17);
        assert.ok(arm.hitTicks[0].curVs >= 80 && arm.hitTicks[0].curVs <= 300);
        for (const h of arm.hitTicks) {
            assert.ok(h.riseLegSec >= 15 && h.riseLegAmplPct >= 5, JSON.stringify(h));
            assert.ok(h.riseConcentrationPct < 85 && h.tradedBlkConcPct < 60, JSON.stringify(h));
            assert.ok(h.secSinceLastExit <= 300 && h.max10sDropPct <= 30, JSON.stringify(h));
            assert.ok(h.curVs >= 80 && h.curVs <= 300, JSON.stringify(h));
        }
        // 末笔命中在 01:10:32（curVs=298.35 恰在 300 线下）；之后 curVs>300 出域
        assert.strictEqual(arm.hitTicks[arm.hitTicks.length - 1].iso, '01:10:32');
    });
    check('F3 命中帧点位分类 = mm_recovery_reentry（类型判据与腿条件同源）', () => {
        assert.ok(arm.hitTypeCount >= arm.hitTicks.length, `typeCount=${arm.hitTypeCount}`);
    });
    check('F4 ★事故现场反证：旧行为 lastExitKind=other → 零触发；P22/P23 在任何场景都零触发（lastExitKind 都不匹配）', () => {
        const old = runReplay('other');
        assert.strictEqual(old.hitTicks.length, 0, '旧行为不应有回补信号（=用户看到的「恢复上涨后未再买入」）');
        assert.strictEqual(arm.p22Hits, 0);
        assert.strictEqual(arm.p23Hits, 0);
        assert.strictEqual(old.p22Hits, 0);
        assert.strictEqual(old.p23Hits, 0);
    });
}

console.log('G. 未知因子三防线');
{
    const fa = new FA({}, { info() {}, warn() {}, error() {} });
    const keys = fa.getFactorKeys();
    const errs = (cond) => ev.validateCondition(ev.parseCondition(cond), keys).errors;
    check('G1 腿条件与类型判据引用的键全在 FA 键集', () => {
        assert.deepStrictEqual(errs(MM_LEG_COND), []);
        assert.deepStrictEqual(errs(MM_TYPE_COND), []);
    });
    check('G2 反证：把 mm_exit 键名写错成未知因子即被拦（防线活着）', () => {
        const e = errs(MM_TYPE_COND.replace('lastExitKind', 'lastExitKindX'));
        assert.ok(e.some((x) => x.includes('未知因子')), JSON.stringify(e));
    });
    check('G3 短名表（token returns 页）含 mm_recovery_reentry=做市回补', () => {
        const src = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_token_returns.js'), 'utf8');
        assert.ok(/mm_recovery_reentry:\s*\x27做市回补\x27/.test(src));
    });
}

console.log(`\nT353 做市离场回补腿单测：${passed} 通过，${failed} 失败${failed ? ' ❌' : ''}`);
if (failed) process.exit(1);
