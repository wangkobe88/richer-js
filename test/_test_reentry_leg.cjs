#!/usr/bin/env node
/**
 * T279 再点火回补腿（未激活）单测——零 DB 零网络。
 *   2026-12-01 用户裁定「这一臂先把代码落了，但是先不激活（ROI 不到 15% 且收益聚焦，我觉得风险略高，之后再优化一轮再说吧）」：
 *   注册表新类型 stall_reignition_reentry（active:false，阶梯首位）+ 主包专属腿 P21（buyPhase:'repeat'，绑定本类型=类型未激活即不组装）。
 *
 * 覆盖：
 *   A. 注册表条目逐字锁（active:false / 排位首位 / 判据 / policy / 版本 PT98）+ 激活表（缺省未激活、实验级显式启用）
 *   B. 分类真值表（显式启用下命中与各键边界 / 首匹配优先 / boughtByPointType 缺席永不命中；缺省未激活同形状不归本类型）
 *   C. 主包 P21 腿形状锁（deploy 脚本）+ validatePack + 腿绑定断言 + 腿条件是类型判据的加严版
 *   D. ★FA preFilter 区间并集不变（事故现场反证：只有上界的 age 子句把并集下界拉到 -∞——出生头 3 秒的 tick 进买腿去抖
 *      评估，改变首回合；w1019 对拍实测 2 票）+ 引擎 tick 路径源码锁（出窗 continue 先于买腿去抖 touch）
 *   E. 未知因子三防线：腿条件与类型判据的键全在 FA 键集（反证=未知键被拦）
 *   F. web 短名表含本类型
 *
 * 用法：node test/_test_reentry_leg.cjs
 */
'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const FourMemeFactorAggregator = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
const { validatePack } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));

let passed = 0, failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}

const T = 'stall_reignition_reentry';
const TYPE_COND = 'boughtByPointType IS NOT NULL AND quietSpanMs >= 60000 AND quietSurgeSec <= 30 '
    + 'AND anchor15sMaxBuyBnb >= 0.05 AND anchorTickIsBuy == 1';
const LEG_COND = 'boughtByPointType IS NOT NULL AND quietSpanMs >= 60000 AND quietSurgeSec <= 30 AND anchorTickIsBuy == 1 '
    + 'AND anchor15sMaxBuyBnb >= 0.09 AND currentVsLaunchPct <= 50 AND athVsFloorPct <= 120 AND max10sDropPct <= 30 '
    + 'AND tokenAgeSec >= 15 AND (tokenAgeSec <= 1200 OR lifetimeTradeVolumeBnb <= 10)';
const POLICY = { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' };
const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
const FA_KEYS = fa.getFactorKeys();
// 再点火形状夹具（已买过并清仓的票，安静 70s 后一根 0.12B 买单）
const REIGN = { boughtByPointType: 'steady_trend_climb', quietSpanMs: 70000, quietSurgeSec: 5, anchor15sMaxBuyBnb: 0.12, anchorTickIsBuy: 1 };
const ON = R.effectivePointTypeActive(R.resolvePointTypeOverride({ active: { [T]: true } }));

console.log('A. 注册表条目与激活表');
{
    const t = R.POINT_TYPES.find((x) => x.id === T);
    check('A1 类型在场、排位=阶梯第三位（纠正过错式买入两臂排更前）、版本 PT133', () => {
        assert.ok(t, '类型缺失');
        assert.strictEqual(R.POINT_TYPES[0].id, 'downtrend_recovery_reentry');
        assert.strictEqual(R.POINT_TYPES[1].id, 'stall_recovery_reentry');
        assert.strictEqual(R.POINT_TYPES[2].id, T);
        // 版本锁随注册表 bump 同步（2026-12-04：PT125→PT133，PT126~PT133=做市买入规则逐刀）
        assert.strictEqual(R.POINT_TYPE_VERSION, 'PT155'); // PT138=聪明钱买过的持续上涨独立类型（T305）；PT136=撤回 PT135（downtrend 回补恢复激活） // PT136=撤回 PT135（downtrend 回补恢复激活）；PT134=做市规则成熟落定 // PT134=做市规则成熟落定（早熟+famous+集中度）；PT132~PT126=做市买入规则演进；PT125=做市三条阈值初版；PT124=回补两臂开启；PT116=纠正过错式买入两臂（downtrend_recovery_reentry / stall_recovery_reentry）；PT115=T294 dust_padded_crowd；PT114=T293 tiny_buy_crowd；PT113=T292 持续上涨「高而短的上涨腿」两条显式激活臂；PT112=T289 买点最后一跳臂 unfired 激活；PT109=T287 高活跃度重新激活并改名 high_activity_pullback_low；PT110=T287 续 大上涨趋势背景三子句；PT111=T287 续二 持续交易中票龄上限
        assert.strictEqual(R.POINT_TYPES[R.POINT_TYPES.length - 1].id, 'normal', 'normal 仍须末位');
    });
    check('A2 ★active:false（用户裁定「先把代码落了，但是先不激活」）——缺省有效激活表=未激活', () => {
        assert.strictEqual(t.active, false);
        assert.strictEqual(R.effectivePointTypeActive(null)[T], false);
    });
    check('A3 label / 判据 / policy 逐字', () => {
        assert.strictEqual(t.label, '断流再点火回补：买过并清仓的票安静 ≥60 秒后再出现像样买单');
        assert.strictEqual(t.condition, TYPE_COND);
        assert.deepStrictEqual(t.policy, POLICY);
    });
    check('A4 注册表自校验过 FA 真键集；实验级覆盖显式启用后有效表=true（未列类型保持注册表缺省）', () => {
        R.assertPointTypesValid(FA_KEYS);
        assert.strictEqual(ON[T], true);
        assert.strictEqual(ON.high_activity_pullback_low, false, '未列出的类型保持注册表缺省（PT153 起高活跃度回调低点缺省不激活）');
        assert.strictEqual(ON.normal, true);
    });
}

console.log('B. 分类真值表');
{
    check('B1 缺省（未激活）：再点火形状不归本类型（分类跳过，回落后续类型）', () => {
        assert.notStrictEqual(R.classifyPointType(REIGN).type, T);
        assert.notStrictEqual(R.classifyPointType(REIGN).policy, undefined);
    });
    check('B2 显式启用：再点火形状命中——type / label / policy / version=PT133 / 快照含判据五键', () => {
        const r = R.classifyPointType(REIGN, ON);
        assert.strictEqual(r.type, T);
        assert.strictEqual(r.label, R.POINT_TYPES.find((x) => x.id === T).label);
        assert.deepStrictEqual(r.policy, POLICY);
        assert.strictEqual(r.version, 'PT155');
        for (const k of ['boughtByPointType', 'quietSpanMs', 'quietSurgeSec', 'anchor15sMaxBuyBnb', 'anchorTickIsBuy']) {
            assert.ok(Object.prototype.hasOwnProperty.call(r.snapshot, k), `快照缺 ${k}`);
        }
    });
    check('B3 判据边界：静默 59999ms 不命中 / 60000 命中；波龄 30 命中 / 30.001 不命中；点火 0.05 命中 / 0.049 不命中', () => {
        const cls = (fx) => R.classifyPointType(fx, ON).type === T;
        assert.strictEqual(cls({ ...REIGN, quietSpanMs: 59999 }), false);
        assert.strictEqual(cls({ ...REIGN, quietSpanMs: 60000 }), true);
        assert.strictEqual(cls({ ...REIGN, quietSurgeSec: 30 }), true);
        assert.strictEqual(cls({ ...REIGN, quietSurgeSec: 30.001 }), false);
        assert.strictEqual(cls({ ...REIGN, anchor15sMaxBuyBnb: 0.05 }), true);
        assert.strictEqual(cls({ ...REIGN, anchor15sMaxBuyBnb: 0.049 }), false);
    });
    check('B4 ★boughtByPointType 缺席 / null → 永不命中（从未买过的票=首回合信号不可能归本类型）；最新一笔是卖出 → 不命中', () => {
        const cls = (fx) => R.classifyPointType(fx, ON).type === T;
        assert.strictEqual(cls({ ...REIGN, boughtByPointType: null }), false);
        const { boughtByPointType, ...noKey } = REIGN;
        assert.strictEqual(cls(noKey), false);
        assert.strictEqual(cls({ ...REIGN, anchorTickIsBuy: 0 }), false);
        assert.strictEqual(cls({ boughtByPointType: 'steady_trend_climb' }), false);
    });
    check('B5 首匹配优先：同时满足后面的低活跃度类型形状 → 仍归本类型（阶梯首位）', () => {
        const fx = { ...REIGN, actTotalBnb30s: 0.1, actTraders: 1, athVsLaunchPct: 27, tradeCount: 20 };
        assert.strictEqual(R.classifyPointType(fx, R.effectivePointTypeActive(null)).type, 'unfired_low_activity');
        assert.strictEqual(R.classifyPointType(fx, ON).type, T);
    });
}

console.log('C. 主包 P21 腿形状');
{
    const legs = PACK_DEFINITION.buyLegs;
    const p21 = legs.find((l) => l.priority === 21);
    check('C1 P21 priority 21 / 绑定本类型 / buyPhase repeat / maxExecutions 1 / cards 4 / signalGate(maxTriggers 1·fpRetry 0·bpPassLevels good+neutral) / 条件逐字', () => {
        assert.strictEqual(legs.length, 25); // T315 起 23（+P24 early_liquidity_entry）；T315 续七起 24（+P25 even_liquidity_release，追加末位）；T313 起 25（+P26 普通做市币，追加末位）
        assert.strictEqual(p21.priority, 21);
        assert.strictEqual(p21.action, 'buy');
        assert.strictEqual(p21.pointType, T);
        assert.strictEqual(p21.buyPhase, 'repeat');
        assert.strictEqual(p21.maxExecutions, 1);
        assert.strictEqual(p21.cards, 4);
        assert.deepStrictEqual(p21.signalGate, { maxTriggers: 1, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'] });
        assert.strictEqual(p21.condition, LEG_COND);
        assert.ok(legs.filter((l) => l.buyPhase === 'first' && l.priority !== 24 && l.priority !== 25 && l.priority !== 26).every((l) => l.priority <= 20), '首买 20 腿不动（T315 P24 / T315 续七 P25 / T313 P26 三条新首买腿追加末位）');
        const p24 = legs.find((l) => l.priority === 24);
        assert.ok(p24 && p24.buyPhase === 'first' && p24.pointType === 'early_liquidity_entry', 'P24=前期流动性充裕首买腿');
        const p25 = legs.find((l) => l.priority === 25);
        assert.ok(p25 && p25.buyPhase === 'first' && p25.pointType === 'even_liquidity_release' && p25.cards === 4, 'P25=流动性均匀释放首买腿（T315 续七）');
        const p26 = legs.find((l) => l.priority === 26);
        assert.ok(p26 && p26.buyPhase === 'first' && p26.pointType === 'market_maker_regular_pit' && p26.cards === 4, 'P26=普通做市币首买腿（T313，类型缺省激活）');
    });
    check('C2 validatePack 通过；腿绑定断言含 P21↔本类型', () => {
        assert.strictEqual(validatePack(PACK_DEFINITION).valid, true);
        const bind = R.assertLegPointTypeBindings(legs, true);
        assert.deepStrictEqual(bind.filter((b) => b.priority === 21), [{ index: 19, priority: 21, pointType: T }]);
    });
    check('C3 腿条件=类型判据的加严版：类型五子句全在腿条件里（点火线 0.09 ≥ 类型 0.05）+ 五道门子句', () => {
        const clauses = new Set(p21.condition.split(' AND '));
        for (const c of ['boughtByPointType IS NOT NULL', 'quietSpanMs >= 60000', 'quietSurgeSec <= 30', 'anchorTickIsBuy == 1']) assert.ok(clauses.has(c), `腿条件缺子句 ${c}`);
        assert.ok(clauses.has('anchor15sMaxBuyBnb >= 0.09'));
        for (const c of ['currentVsLaunchPct <= 50', 'athVsFloorPct <= 120', 'max10sDropPct <= 30', 'tokenAgeSec >= 15', '(tokenAgeSec <= 1200 OR lifetimeTradeVolumeBnb <= 10)']) assert.ok(clauses.has(c), `腿条件缺门 ${c}`);
    });
}

console.log('D. ★FA preFilter 区间并集不变（事故现场反证）');
{
    // 机制：FA preFilter 的区间并集（各买腿 condition 里的 age/tokenAgeSec 子句提取）决定「未持仓票出生多少秒后才进
    // 因子构建与买腿去抖评估」（BacktestEngine tick 路径出窗票 shouldSkipTickBuild → continue，先于 _buyDebouncer.touch）。
    // 并集一动、腿评估落在哪些 tick 上就变——最早臂（P3 窄窗口）首回合随之改变。
    const CE = ConditionEvaluator;
    const legs = PACK_DEFINITION.buyLegs;
    const rangesOf = (ls) => ls.map((l) => CE.extractBuyRangeFromCondition(l.condition)).filter(Boolean);
    const inAny = (rs, ageMin) => rs.some((r) => !(ageMin < (r.minAgeMinutes ?? -Infinity)) && !(ageMin > (r.maxAgeMinutes ?? Infinity)));
    const P21 = legs.find((l) => l.priority === 21);
    const firstDefault = legs.filter((l) => l.buyPhase === 'first'); // 全部首买腿 P1~P26（回补腿 P21/P22/P23 的 age 区间 [15s,1200s] 都在首买并集内）
    // 「做市类型未激活」的实验配置（对拍一律关做市——现行实验惯例）：P18 / P20 两条专属腿不组装；T313 起做市两个类型都关（P20 旧 + P26 新）
    const firstNoMM = firstDefault.filter((l) => l.pointType !== 'market_maker_rhythm_pit' && l.pointType !== 'market_maker_regular_pit' && l.pointType !== 'famous_participation_pit'
      && l.pointType !== 'early_liquidity_entry'   // T315：新臂 P24 绑定类型默认未激活=不组装、不进并集（同 P18 处理）；★激活后其 tokenAgeSec>=5 会把首回合下界拉到 5 秒
      && l.pointType !== 'even_liquidity_release'); // T315 续七：子类型 P25 同款（下界同为 5 秒、无上界——与 P24 同文见 _test_even_liquidity_release F4）
    const countDiff = (ra, rb) => { let d = 0; for (let x = -600; x <= 3000; x += 0.01) if (inAny(ra, x) !== inAny(rb, x)) d++; return d; };
    check('D0 前提：两种配置的首回合并集下界——全部首买腿 0.05 分钟（做市腿 3 秒）/ 关掉两个做市类型 0.25 分钟（P1·P2·P17 的 15 秒）', () => {
        assert.strictEqual(Math.min(...rangesOf(firstDefault).map((r) => r.minAgeMinutes ?? -Infinity)), 0.05);
        assert.strictEqual(Math.min(...rangesOf(firstNoMM).map((r) => r.minAgeMinutes ?? -Infinity)), 0.25);
    });
    // ★T313（红线 14）：PT144 起注册表缺省下旧做市腿 P20 不组装（旧类型不激活）、新做市腿 P26 组装（新类型激活）——
    //   缺省实际组装的首买腿并集下界仍是 3 秒（0.05 分钟，由 P26 提供），未持仓票「出生多少秒才进评估」不变
    const firstRegDefault = firstDefault.filter((l) => l.pointType !== 'famous_participation_pit' && l.pointType !== 'market_maker_rhythm_pit'
      && l.pointType !== 'early_liquidity_entry' && l.pointType !== 'even_liquidity_release');
    check('D0b ★注册表缺省组装的首买腿（P18 / P20 / P24 / P25 不组装、P26 组装）：并集下界仍 0.05 分钟且逐点等于全部首买腿的并集', () => {
        assert.ok(firstRegDefault.some((l) => l.priority === 26) && !firstRegDefault.some((l) => l.priority === 20), '缺省组装含 P26、不含 P20');
        assert.strictEqual(Math.min(...rangesOf(firstRegDefault).map((r) => r.minAgeMinutes ?? -Infinity)), 0.05);
        assert.strictEqual(countDiff(rangesOf(firstRegDefault), rangesOf(firstDefault)), 0);
    });
    check('D1 注册表缺省配置：含 P21 与不含 P21 的并集逐点相同（-600~3000 分钟，步长 0.01 分钟=0.6 秒）', () => {
        assert.strictEqual(countDiff(rangesOf(legs), rangesOf(firstDefault)), 0);
    });
    check('D2 P21 的 age 区间 = 下界 0.25 分钟、无上界（下界 15 秒；T310 起票龄上界换成小盘子豁免臂 → OR 含非 age 比较、上界变 ∞）', () => {
        assert.deepStrictEqual(CE.extractBuyRangeFromCondition(P21.condition), { minAgeMinutes: 0.25 });
    });
    check('D2b ★关掉做市类型的实验配置：并集同样逐点不变——15 秒下界不改变任何票「出生多少秒才进评估」', () => {
        assert.strictEqual(countDiff(rangesOf(firstNoMM.concat([P21])), rangesOf(firstNoMM)), 0);
        assert.strictEqual(inAny(rangesOf(firstNoMM.concat([P21])), 0.12), false, '出生 7.2 秒仍不进评估');
    });
    check('D3 ★事故现场反证之一：③ 票龄子句写成只有上界 `tokenAgeSec <= 1200` → 并集下界被拉到 -∞（w1019 对拍 8e40fc8c：preFilterSkipped 45099 → 0，2 张票首回合改变）', () => {
        const bad = LEG_COND.replace('tokenAgeSec >= 15 AND (tokenAgeSec <= 1200 OR lifetimeTradeVolumeBnb <= 10)', 'tokenAgeSec <= 1200');
        assert.notStrictEqual(bad, LEG_COND);
        const badRange = CE.extractBuyRangeFromCondition(bad);
        assert.strictEqual(badRange.minAgeMinutes, undefined, '只有上界的子句不贡献下界 → setPreFilter 填 -Infinity');
        assert.strictEqual(inAny(rangesOf(firstNoMM).concat([badRange]), -1), true, '负 age 被纳入');
        assert.strictEqual(inAny(rangesOf(firstNoMM), -1), false);
        assert.strictEqual(countDiff(rangesOf(firstNoMM).concat([badRange]), rangesOf(firstNoMM)) > 0, true);
    });
    check('D3b ★事故现场反证之二（真实现场）：下界写 3 秒在关掉做市类型的实验里仍把并集下界从 15 秒拉到 3 秒（w1019 对拍 46001fa2：preFilterSkipped 45099 → 25624，同样 2 张票首回合改变——首版「修法」只按注册表缺省配置校准）', () => {
        const badRange = CE.extractBuyRangeFromCondition(LEG_COND.replace('tokenAgeSec >= 15 AND', 'tokenAgeSec >= 3 AND'));
        assert.deepStrictEqual(badRange, { minAgeMinutes: 0.05 });
        assert.strictEqual(inAny(rangesOf(firstNoMM), 0.12), false, '关掉做市的配置里出生 7.2 秒不进评估（下界 15 秒）');
        assert.strictEqual(inAny(rangesOf(firstNoMM).concat([badRange]), 0.12), true, '下界 3 秒的回补腿让出生 7.2 秒进评估');
        assert.strictEqual(inAny(rangesOf(firstNoMM).concat([CE.extractBuyRangeFromCondition(P21.condition)]), 0.12), false, '落地写法（下界 15 秒）不改变');
    });
    check('D4 引擎 tick 路径源码锁：出窗票在 shouldSkipTickBuild 处 continue，先于买腿去抖 touch（出窗=不进去抖评估；区间一动评估时点就变）', () => {
        const src = fs.readFileSync(path.join(ROOT, 'src/trading-engine/implementations/BacktestEngine.js'), 'utf8');
        const iSkip = src.indexOf('this._factorAggregator.shouldSkipTickBuild(tick.token_address, tick.timestamp)');
        const iTouch = src.indexOf('this._buyDebouncer.touch(tick.token_address, tick, tickNow)');
        assert.ok(iSkip > 0 && iTouch > iSkip, '调用点缺失或顺序不对');
        assert.ok(/continue;/.test(src.slice(iSkip, iTouch)), '出窗分支须 continue');
    });
    check('D5 ⚠余留约束（结构性修法待用户裁定）：把 P1·P2·P17 也停用、只剩形状腿的配置里，15 秒下界仍会把并集下界从 60 秒拉到 15 秒——回补腿的 age 区间按机制应只对「买过并清仓」的票生效', () => {
        const shapesOnly = firstDefault.filter((l) => l.priority === 16 || l.priority === 19);
        assert.strictEqual(Math.min(...rangesOf(shapesOnly).map((r) => r.minAgeMinutes ?? -Infinity)), 1, 'P16 160s / P19 60s');
        assert.strictEqual(countDiff(rangesOf(shapesOnly.concat([P21])), rangesOf(shapesOnly)) > 0, true);
    });
}

console.log('E. 未知因子三防线');
{
    const ev = new ConditionEvaluator();
    const errs = (cond) => ev.validateCondition(ev.parseCondition(cond), FA_KEYS).errors;
    check('E1 腿条件与类型判据的键全在 FA 键集（含 T279 新键 max10sDropPct）', () => {
        assert.deepStrictEqual(errs(LEG_COND), []);
        assert.deepStrictEqual(errs(TYPE_COND), []);
        assert.ok(FA_KEYS.has('max10sDropPct') && FA_KEYS.has('athVsFloorPct') && FA_KEYS.has('boughtByPointType'));
    });
    check('E1b 反证：换入未知键即被拦（防线活着）', () => {
        const e = errs(LEG_COND.replace('max10sDropPct', 'max10sDropPctX'));
        assert.ok(e.some((x) => x.includes('未知因子')), JSON.stringify(e));
    });
}

console.log('F. web 短名表');
{
    check('F1 experiment_token_returns.js 短名表含本类型「再点火」（与注册表对锁的那张表）', () => {
        const src = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_token_returns.js'), 'utf8');
        assert.ok(/stall_reignition_reentry:\s*'再点火'/.test(src));
    });
}

console.log(`\n${failed === 0 ? '✅ 全部通过' : '❌ 有失败'}：${passed} 通过 / ${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
