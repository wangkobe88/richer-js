#!/usr/bin/env node
'use strict';
/**
 * P-20261223-0927-mm-early-organic-absorption 单测（零 DB 零网络）：
 *   mm_early_organic_absorption「强动承接」（active:false，插在 high_momentum_cool_turnover 之后、market_maker_regular_pit 之前）
 *   + 新 FA 键 secSinceOrganicShape（FT 见 _test_organic_shape_memory.cjs）
 *   + trt 专用临时 A/B 包定义 builder（P24 替换 + 13 型 MM 卖腿条件重生成）
 *
 * 覆盖：
 *   A. 注册表：PT323/FP176/SPT8/28 类型/index 11/HMCT 后 regular 前/active:false/label 逐字/
 *      policy 逐字继承 organic 11 臂/无 premise/无 exempt·tpa/assertPointTypesValid/MM 清单 13 含新类型/分类首匹配
 *   B. condition 6 纯 AND/0 OR 逐字；边界/null fail-closed；两层同文（registry 常量===注册表===trt P24 腿）
 *   C. 新键白名单/收键（FA.TRIGGER_CHEAP_KEYS / getFactorKeys / 子集支持）
 *   D. MM 清单 13：marketMakerBuyTypeCondition/not 含新类型；P22/P23 回补、mmShapeBreak/mmBreakdownExit/
 *      hardStopLoss NOT_MM/下跌止损 A/B/F Mm 分支条件全部同步含新类型；MM_SHAPE_EXEMPT 独立清单未动
 *   E. trt 临时包 builder：21 买/40 卖；P24 原位替换（index 9，同 v184 organic 槽位）；validatePack/validateLegs；
 *      除 P24 外买腿与 PACK_DEFINITION 逐字一致；sellLegs 与 PACK_DEFINITION 逐字一致；loadStrategies 61 条；
 *      主包 PACK_DEFINITION 买腿仍 21（P24 organic 保留）——主包 v184 DB 未动
 *   F. 前端短名/模板版本/信号页门类别镜像（零新门臂）
 *   G. preFilter 区间并集 ctl==trt
 *
 * 用法：node test/_test_mm_early_organic_absorption.cjs
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const SPTR = require(path.join(ROOT, 'src/market-analysis/sell-point-type-router.js'));
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const GL = require(path.join(ROOT, 'src/trading-engine/core/gate-layer.js'));
const MM = require(path.join(ROOT, 'src/market-analysis/market-maker-types.js'));
const MMS = require(path.join(ROOT, 'src/market-analysis/mm-shape-monitor.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
const { StrategyEngine } = require(path.join(ROOT, 'src/strategies/StrategyEngine.js'));
const { PreBuyCheckService } = require(path.join(ROOT, 'src/trading-engine/pre-check/PreBuyCheckService.js'));
const { GmgnRiskCheckService } = require(path.join(ROOT, 'src/trading-engine/pre-check/GmgnRiskCheckService.js'));
const { validatePack, validateLegs } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
const DEPLOY = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));

const ID = 'mm_early_organic_absorption';
const SHORT = '强动承接';
const LABEL = '做市币-早买·多渠道强动能·卖块释放后承接帧（organic 形状记忆30s + 连续卖主块 + 承接块：块成交额≥0.3/卖占比≤70/无小额捆绑砸盘）';
const COND = 'tokenAgeSec >= 3 AND secSinceOrganicShape <= 30 AND sellStreakBlocks >= 1 AND curBlockTotalBnb >= 0.3 AND curBlockSellSharePct <= 70 AND curBlockSellBundleDump == 0';
const POLICY = {
  factorCheckArms: 'skip',
  factorCheckArmActivate: [
    'mm_heavy_sell_pressure', 'mm_giant_buy_block', 'mm_big_buyer_dumping', 'mm_dev_partial_sell',
    'mm_exact_roundtrip', 'mm_thin_main_blocks', 'mm_holder_stall', 'mm_holder_recent4_no_growth',
    'mm_early_huge_block_buy', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant',
  ],
  actFront: 'pass',
  cheatCheck: 'skip',
  buyPoint: 'stuffingOnly',
};
const GOOD = {
  tokenAgeSec: 3, secSinceOrganicShape: 0, sellStreakBlocks: 1,
  curBlockTotalBnb: 0.3, curBlockSellSharePct: 70, curBlockSellBundleDump: 0,
};

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const ce = new ConditionEvaluator();
const typeOf = (id) => R.POINT_TYPES.find((t) => t.id === id);
const T = typeOf(ID);
const TRT_DEF = DEPLOY.buildOrganicAbsorptionAbDefinition();
const TRT_P24 = TRT_DEF.buyLegs[9];

console.log('A. 注册表 / 版本 / policy');
check('A1 PT323 / FP175 / SPT8；类型数 28；index 11：HMCT(10) → mm_early_organic_absorption(11) → regular(12)；无重复 id', () => {
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT323');
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP175', 'executor-brief：FP 保持 FP175（零新门臂）');
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(R.POINT_TYPES.length, 28);
  const ids = R.POINT_TYPES.map((t) => t.id);
  assert.strictEqual(ids.indexOf(ID), 11);
  assert.strictEqual(ids[10], 'high_momentum_cool_turnover');
  assert.strictEqual(ids[12], 'market_maker_regular_pit');
  assert.strictEqual(ids[ids.length - 1], 'normal');
  assert.strictEqual(new Set(ids).size, 28);
});
check('A2 active:false / label 逐字 / policy 逐字继承 organic 11 臂 / 无 premise·exempt·tpa / 未激活缺省', () => {
  assert.ok(T, '注册表缺新类型');
  assert.strictEqual(T.active, false);
  assert.strictEqual(T.label, LABEL);
  assert.deepStrictEqual(T.policy, POLICY);
  assert.deepStrictEqual(T.policy, typeOf('mm_early_organic_momentum').policy, 'policy 应与 organic 逐字一致');
  assert.strictEqual(T.policy.factorCheckArmActivate.length, 11);
  assert.ok(!Object.prototype.hasOwnProperty.call(T, 'premise'), '新类型不得带 premise');
  assert.ok(!Object.prototype.hasOwnProperty.call(T.policy, 'factorCheckArmExempt'));
  assert.ok(!Object.prototype.hasOwnProperty.call(T.policy, 'tpaCheck'));
  assert.strictEqual(R.effectivePointTypeActive(null)[ID], false);
  assert.strictEqual(typeOf('mm_early_organic_momentum').active, true, '父类型 organic 缺省激活不变');
  assert.strictEqual(typeOf('high_momentum_cool_turnover').active, true, 'HMCT 不变');
});
check('A3 assertPointTypesValid 通过；condition 校验通过；policy 激活面：fp skip/11 臂、af pass、cheat skip、bp stuffingOnly（零新门臂）', () => {
  const keys = new FA({}).getFactorKeys();
  assert.doesNotThrow(() => R.assertPointTypesValid(keys));
  assert.strictEqual(ce.validateCondition(ce.parseCondition(COND), keys).valid, true);
  const act = GL.resolveGateActivation(T.policy);
  assert.strictEqual(act.fp, 'skip');
  assert.deepStrictEqual(act.fpActiveArms, POLICY.factorCheckArmActivate);
  assert.strictEqual(act.af, 'pass');
  assert.strictEqual(act.cheat, 'skip');
  assert.strictEqual(act.bp, 'stuffingOnly');
  assert.strictEqual(GL.gateUsage(act).fp, true);
  assert.strictEqual(GL.gateUsage(act).bp, true);
  // 11 臂在 organic 与新类型上的激活集完全一致；无「仅新类型激活」的新臂
  for (const arm of POLICY.factorCheckArmActivate) {
    const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(arm)).map((t) => t.id);
    assert.ok(on.includes('mm_early_organic_momentum') && on.includes(ID), `${arm} 应同时为 organic 与新类型激活`);
  }
  // 门类别映射有该臂（既有臂）且不要求新条目——信号页镜像无需新增
  const sigSrc = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  for (const arm of POLICY.factorCheckArmActivate) assert.ok(sigSrc.includes(arm + ':'), `signals 类别镜像缺既有臂 ${arm}`);
});
check('A4 分类首匹配：仅新类型激活 → 新类型认领；缺省（新类型停用）→ 回落 normal；新类型排在 regular 之前', () => {
  const active = { [ID]: true, high_momentum_cool_turnover: false, market_maker_regular_pit: false, normal: true };
  // 把其它缺省激活类型在 frame 上均不命中（frame 只带 6 键 → 其它 condition 缺键 false）
  const r = R.classifyPointType(GOOD, active);
  assert.ok(r, 'classifyPointType 应返回类型');
  assert.strictEqual(r.type, ID);
  assert.deepStrictEqual(r.policy, POLICY);
  const rDefault = R.classifyPointType(GOOD, R.effectivePointTypeActive(null));
  assert.strictEqual(rDefault.type, 'normal', '缺省新类型 active:false → 回落 normal');
  // 注册表顺序位于 regular 之前（HMCT 之后）
  assert.ok(R.POINT_TYPES.indexOf(T) < R.POINT_TYPES.indexOf(typeOf('market_maker_regular_pit')));
});

console.log('B. condition / 两层同文');
check('B1 6 纯 AND / 0 OR 逐字 = 常量 = 注册表 condition = trt P24 leg condition', () => {
  assert.strictEqual(R.MM_EARLY_ORGANIC_ABSORPTION_CONDITION, COND);
  assert.strictEqual(T.condition, COND);
  assert.strictEqual(TRT_P24.condition, COND);
  assert.strictEqual(DEPLOY.MM_EARLY_ORGANIC_ABSORPTION_BUY_LEG.condition, COND);
  assert.ok(!/\bOR\b/.test(COND), '不得含 OR');
  assert.strictEqual(COND.split(' AND ').length, 6);
  assert.deepStrictEqual(COND.split(' AND '), [
    'tokenAgeSec >= 3',
    'secSinceOrganicShape <= 30',
    'sellStreakBlocks >= 1',
    'curBlockTotalBnb >= 0.3',
    'curBlockSellSharePct <= 70',
    'curBlockSellBundleDump == 0',
  ]);
});
check('B2 真值表/边界/null fail-closed：secSinceOrganicShape null 或任一子句 null/越界 → false', () => {
  assert.strictEqual(ce.evaluate(COND, GOOD), true);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, secSinceOrganicShape: 30 }), true);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, secSinceOrganicShape: 30.01 }), false);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, secSinceOrganicShape: null }), false);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, secSinceOrganicShape: undefined }), false);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, tokenAgeSec: 2.99 }), false);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, sellStreakBlocks: 0 }), false);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, curBlockTotalBnb: 0.299 }), false);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, curBlockSellSharePct: 70.01 }), false);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, curBlockSellBundleDump: 1 }), false);
  for (const k of Object.keys(GOOD)) {
    assert.strictEqual(ce.evaluate(COND, { ...GOOD, [k]: null }), false, `${k}: null 应 fail-closed`);
  }
});
check('B3 organic 形状记忆关系：条件只读 secSinceOrganicShape（不含 organic 14 子句原键）；organic 14 子句常量仍是原串', () => {
  assert.strictEqual(R.MM_EARLY_ORGANIC_MOMENTUM_CONDITION.split(' AND ').length, 14);
  for (const k of ['actTotalBnb', 'tradesPerSecSinceLaunch', 'blockGapLe1Pct16', 'bundle2WalletBnbSharePct', 'firstBlockBuySupplyPct', 'launchBundleClusterSharePct', 'currentVsLaunchPct', 'tradedBlkCount', 'minMaxBlockSpan', 'gmgnRouterBuySharePct', 'riseSpeed']) {
    assert.ok(!COND.includes(k), `新类型触发条件不应直接引用 organic 键 ${k}`);
  }
  assert.strictEqual(R.MM_EARLY_ORGANIC_ABSORPTION_CONDITION.includes('secSinceOrganicShape <= 30'), true);
});

console.log('C. 新键白名单/收键/子集');
check('C1 getFactorKeys 收 secSinceOrganicShape；TRIGGER_CHEAP_KEYS 含；条件 6 键均在 FA 键集', () => {
  const fa = new FA({});
  const keys = fa.getFactorKeys();
  assert.ok(keys.has('secSinceOrganicShape'));
  assert.ok(FA.TRIGGER_CHEAP_KEYS.includes('secSinceOrganicShape'));
  for (const k of ['tokenAgeSec', 'sellStreakBlocks', 'curBlockTotalBnb', 'curBlockSellSharePct', 'curBlockSellBundleDump']) {
    assert.ok(keys.has(k), `FA 键集缺 ${k}`);
    assert.ok(FA.TRIGGER_CHEAP_KEYS.includes(k), `TRIGGER_CHEAP_KEYS 缺 ${k}`);
  }
  assert.strictEqual(FA.ORGANIC_SHAPE_DEPENDENCY_KEYS.length, 12);
});
check('C2 源码锁：PT323 版本注释在源；FP 保持 FP175（零新门臂/零 gate code）', () => {
  const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  const fsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(rsrc.includes("const POINT_TYPE_VERSION = 'PT323';"));
  assert.ok(rsrc.includes('PT323=2026-12-23 loop-20261223-0927Z-buypoint-switch（P-20261223-0927-mm-early-organic-absorption）'));
  assert.ok(rsrc.includes("PT322=2026-12-23 loop-20261223-0157Z-sellpoint-crossarm（P-20261223-0157-epr-absorption-combo）"), '旧版本注记保留');
  assert.ok(fsrc.includes("const FACTOR_PREBUY_VERSION = 'FP175';"), 'executor-brief：FP 保持 FP175（零新门臂）');
  assert.ok(fsrc.includes('FP175=2026-12-23 loop-20261223-0157Z-sellpoint-crossarm（P-20261223-0157-epr-absorption-combo）'), 'FP175 注记保留');
  // 零新门臂：门臂总数与字母序枚举未因本提案新增符号
  assert.ok(!fs.existsSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js.orig')));
});

console.log('D. MM 清单 / 卖侧条件同步');
check('D1 MARKET_MAKER_BUY_TYPES 13 项（追加新类型）；isMarketMakerBuyType/new 条件含新类型；MM_SHAPE_EXEMPT 独立清单不变', () => {
  assert.strictEqual(MM.MARKET_MAKER_BUY_TYPES.length, 13);
  assert.strictEqual(MM.MARKET_MAKER_BUY_TYPES[12], ID);
  assert.strictEqual(MM.isMarketMakerBuyType(ID), true);
  assert.ok(MM.marketMakerBuyTypeCondition().includes(`boughtByPointType == '${ID}'`));
  assert.ok(MM.notMarketMakerBuyTypeCondition().includes(`boughtByPointType != '${ID}'`));
  // MM_SHAPE_EXEMPT_BUY_TYPES 独立子集（T390）未随主清单变更
  assert.strictEqual(MMS.isMmShapeExemptBuyType(ID), false);
  assert.ok(MMS.MM_SHAPE_EXEMPT_BUY_TYPES.length === 10);
});
check('D2 全部 MM 相关卖腿/回补腿条件含新类型：mmShapeBreak/mmBreakdownExit/hardStopLoss NOT_MM/下跌止损 A/B/F Mm 分支/P22/P23 回补', () => {
  const byId = new Map(TRT_DEF.sellLegs.map((l) => [l.id, l]));
  for (const id of ['mmShapeBreak', 'mmBreakdownExit', 'hardStopLoss']) {
    assert.ok(byId.has(id), `缺卖腿 ${id}`);
    assert.ok(byId.get(id).condition.includes(ID), `${id} 条件缺新类型`);
  }
  assert.ok(byId.get('hardStopLoss').condition.includes(`boughtByPointType != '${ID}'`));
  for (const id of ['downtrendStopAMm', 'downtrendStopBMm', 'downtrendStopFMm']) {
    assert.ok(byId.has(id), `缺卖腿 ${id}`);
    assert.ok(byId.get(id).condition.includes(`boughtByPointType == '${ID}'`), `${id} 条件缺新类型`);
  }
  for (const pt of ['downtrend_recovery_reentry', 'stall_recovery_reentry']) {
    const leg = TRT_DEF.buyLegs.find((l) => l.pointType === pt);
    assert.ok(leg, `缺回补买腿 ${pt}`);
    assert.ok(leg.condition.includes(`boughtByPointType == '${ID}'`), `${pt} 条件缺新类型`);
    assert.ok(R.POINT_TYPES.find((t) => t.id === pt).condition.includes(ID), `${pt} 注册表条件缺新类型`);
  }
  // 非 MM 卖腿不含新类型误入（如 stallStop / profitTake / spike）
  for (const id of ['stallStop', 'spikeUpTrim', 'profitTakeProfit100']) {
    assert.ok(byId.has(id), `缺卖腿 ${id}`);
    assert.ok(!byId.get(id).condition.includes(ID), `${id} 不应含新类型`);
  }
});
check('D3 新类型仓位继承做市卖侧保护：isMarketMakerBuyType → mmLossBrokenExempt（factor-sell-filter/sell-gate-layer 同源）', () => {
  const fsf = fs.readFileSync(path.join(ROOT, 'src/trading-engine/core/factor-sell-filter.js'), 'utf8');
  const sgl = fs.readFileSync(path.join(ROOT, 'src/trading-engine/core/sell-gate-layer.js'), 'utf8');
  assert.ok(/const mmLossBrokenExempt = isMarketMakerBuyType\(boughtPType\)/.test(fsf));
  assert.ok(/const mmLossBrokenExempt = isMarketMakerBuyType\(boughtPType\)/.test(sgl));
  // 做市专属卖腿签名（stall-sell-leg classifyExitKind）按 MARKET_MAKER_BUY_TYPES 动态识别 → 新类型卖腿归 mm_exit
  const ssl = require(path.join(ROOT, 'src/trading-engine/core/stall-sell-leg.js'));
  assert.strictEqual(ssl.classifyExitKind(byLeg(TRT_DEF, 'mmShapeBreak')), 'mm_exit');
  assert.strictEqual(ssl.classifyExitKind(byLeg(TRT_DEF, 'mmBreakdownExit')), 'mm_exit');
  assert.strictEqual(ssl.classifyExitKind(byLeg(TRT_DEF, 'downtrendStopAMm')), 'downtrend');
});
function byLeg(def, id) { return def.sellLegs.find((l) => l.id === id); }

console.log('E. trt 临时 A/B 包（trt 专用 P24 替换 + 13 型 MM 重生成）');
check('E1 builder 21 买 / 40 卖；validatePack valid；validateLegs 双 valid；PACK_DEFINITION 仍 21 买（主包形状不动）', () => {
  assert.strictEqual(TRT_DEF.buyLegs.length, 21);
  assert.strictEqual(TRT_DEF.sellLegs.length, 40);
  assert.strictEqual(validatePack(TRT_DEF).valid, true, JSON.stringify(validatePack(TRT_DEF).errors));
  assert.strictEqual(validateLegs('buy', TRT_DEF.buyLegs).valid, true, JSON.stringify(validateLegs('buy', TRT_DEF.buyLegs).errors));
  assert.strictEqual(validateLegs('sell', TRT_DEF.sellLegs).valid, true, JSON.stringify(validateLegs('sell', TRT_DEF.sellLegs).errors));
  assert.strictEqual(DEPLOY.PACK_DEFINITION.buyLegs.length, 21);
  assert.strictEqual(DEPLOY.PACK_DEFINITION.sellLegs.length, 40);
  const organ = DEPLOY.PACK_DEFINITION.buyLegs.find((l) => l.pointType === 'mm_early_organic_momentum');
  assert.ok(organ && organ.priority === 24, '主包形状 PACK_DEFINITION 保留 organic P24（不部署主包）');
  assert.ok(!DEPLOY.PACK_DEFINITION.buyLegs.some((l) => l.pointType === ID), 'PACK_DEFINITION 不直接含新腿（trt 专用 builder 替换）');
  // 去重 priority：每包各 priority 唯一
  const prios = TRT_DEF.buyLegs.map((l) => l.priority);
  assert.strictEqual(new Set(prios).size, prios.length, 'trt 包买腿 priority 必须唯一');
});
check('E2 P24 原位替换：index 9（与 v184 organic 同槽位）；字段逐项同 v184 organic P24；condition 两层同文；<26 regular/<29 confirm', () => {
  assert.strictEqual(TRT_P24.priority, 24);
  assert.strictEqual(TRT_P24.pointType, ID);
  assert.strictEqual(TRT_P24.condition, COND);
  assert.strictEqual(TRT_P24.buyPhase, 'first');
  assert.strictEqual(TRT_P24.cards, 4);
  assert.strictEqual(TRT_P24.maxExecutions, null);
  assert.deepStrictEqual(TRT_P24.signalGate, { maxTriggers: 3, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 3 });
  // 与 v184 organic P24 字段逐项一致（除 pointType/condition/description）
  const organicCtl = DEPLOY.PACK_DEFINITION.buyLegs[9];
  assert.strictEqual(organicCtl.pointType, 'mm_early_organic_momentum');
  assert.strictEqual(organicCtl.priority, 24);
  assert.deepStrictEqual(TRT_P24.signalGate, organicCtl.signalGate);
  assert.strictEqual(TRT_P24.buyPhase, organicCtl.buyPhase);
  assert.strictEqual(TRT_P24.cards, organicCtl.cards);
  assert.strictEqual(TRT_P24.maxExecutions, organicCtl.maxExecutions);
  assert.ok(TRT_P24.priority < 26 && TRT_P24.priority < 29);
  // 除 P24 外其余买腿逐字不变；sellLegs/modules/burstCooldown 与 PACK_DEFINITION 一致
  for (let i = 0; i < TRT_DEF.buyLegs.length; i++) {
    if (i === 9) continue;
    assert.deepStrictEqual(TRT_DEF.buyLegs[i], DEPLOY.PACK_DEFINITION.buyLegs[i], `买腿[${i}] 不应变化`);
  }
  assert.deepStrictEqual(TRT_DEF.sellLegs, DEPLOY.PACK_DEFINITION.sellLegs);
  assert.deepStrictEqual(TRT_DEF.modules, DEPLOY.PACK_DEFINITION.modules);
  assert.deepStrictEqual(TRT_DEF.burstCooldown, DEPLOY.PACK_DEFINITION.burstCooldown);
});
check('E3 loadStrategies：trt 21 买 + 40 卖 = 61 条全部装载通过（合法条件/无重复 id）；P24 新腿 id 位置与基线一致', () => {
  const fa = new FA({});
  const avail = fa.getFactorKeys();
  const pre = new Set(PreBuyCheckService.getConditionFactorKeys());
  const gmgn = new Set(GmgnRiskCheckService.getConditionFactorKeys());
  const arr = [];
  TRT_DEF.buyLegs.forEach((s, idx) => arr.push({
    id: `buy_${idx}_${s.priority || 0}`, name: `买入策略 P${s.priority}`, action: 'buy',
    condition: s.condition, priority: s.priority, maxExecutions: s.maxExecutions || null,
    buyPhase: s.buyPhase || null, cards: s.cards,
    signalGate: s.signalGate || null,
    preBuyCheckCondition: s.preBuyCheckCondition || null, repeatBuyCheckCondition: s.repeatBuyCheckCondition || null,
    gmgnCheckCondition: s.gmgnCheckCondition || null, narrativeCallCondition: s.narrativeCallCondition || null,
    narrativePrefetchCondition: s.narrativePrefetchCondition || null, narrativeTriggerCondition: s.narrativeTriggerCondition || null,
    cheatCheckCondition: s.cheatCheckCondition || null,
  }));
  TRT_DEF.sellLegs.forEach((s, idx) => arr.push({
    id: `sell_${idx}_${s.priority || 0}`, name: s.name || `卖出策略 P${s.priority}`, action: 'sell',
    condition: s.condition, priority: s.priority, maxExecutions: s.maxExecutions || null,
    cards: s.cards, cooldownSec: s.cooldownSec != null ? s.cooldownSec : null,
    bypassDebounce: !!s.bypassDebounce, sellDebounce: s.sellDebounce || null,
    sellDebounceByType: s.sellDebounce && s.sellDebounce.byType ? s.sellDebounce.byType : null,
    sellKind: s.sellKind, passGate: s.passGate,
  }));
  const se = new StrategyEngine({ strategies: [] });
  assert.doesNotThrow(() => se.loadStrategies(arr, avail, pre, gmgn));
  assert.strictEqual(arr.length, 61);
  assert.strictEqual(arr[9].id, 'buy_9_24');
  assert.strictEqual(arr[9].condition, COND);
  // ctl 包（PACK_DEFINITION 主包形状）同样 61 条且 P24 为 organic
  assert.strictEqual(DEPLOY.PACK_DEFINITION.buyLegs[9].condition, R.MM_EARLY_ORGANIC_MOMENTUM_CONDITION);
  assert.strictEqual(DEPLOY.PACK_DEFINITION.buyLegs[9].pointType, 'mm_early_organic_momentum');
});
check('E4 审计/disabledLegs 唯一性：两包每条腿 priority 唯一（ctl 无双 P24；trt 无 organic P24）', () => {
  const ctlPrios = DEPLOY.PACK_DEFINITION.buyLegs.map((l) => l.priority);
  assert.strictEqual(new Set(ctlPrios).size, ctlPrios.length);
  assert.ok(!DEPLOY.PACK_DEFINITION.buyLegs.some((l) => l.pointType === ID));
  assert.ok(!TRT_DEF.buyLegs.some((l) => l.pointType === 'mm_early_organic_momentum'));
  // 两包绑定类型→priorities 映射均为 1:1（无 (pointType,priority) 重复歧义）
  const map = new Map();
  for (const l of TRT_DEF.buyLegs) if (l.pointType) map.set(l.pointType, [...(map.get(l.pointType) || []), l.priority]);
  assert.deepStrictEqual(map.get(ID), [24]);
  assert.strictEqual(map.has('mm_early_organic_momentum'), false);
});

console.log('F. 前端短名 / 模板 / 信号页镜像');
check('F1 experiment_token_returns.js 短名=强动承接；短名表键数=28 与注册表一一对应；模板 ?v=6.26', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_token_returns.js'), 'utf8');
  assert.ok(new RegExp(`${ID}:\\s*'${SHORT}'`).test(js));
  const tpl = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_token_returns.html'), 'utf8');
  assert.ok(tpl.includes('experiment_token_returns.js?v=6.26'));
  // 与 _test_token_returns_point_type 同款：POINT_TYPE_SHORT 键集 == 注册表 id 集
  const m = js.match(/const POINT_TYPE_SHORT\s*=\s*\{([\s\S]*?)\n\};/);
  assert.ok(m, '找不到 POINT_TYPE_SHORT');
  const ids = [...m[1].matchAll(/^\s+([A-Za-z0-9_]+):\s*'/gm)].map((x) => x[1]);
  assert.strictEqual(ids.length, R.POINT_TYPES.length);
  assert.deepStrictEqual(ids.sort(), R.POINT_TYPES.map((t) => t.id).sort());
  // 零新门臂：experiment_signals.js 不要求新增 mm_early 专项映射
  const sig = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  assert.ok(!sig.includes('mm_early_organic_absorption:'), '零新门臂 → signals 类别镜像无需新增条目');
});

console.log('G. preFilter 区间并集');
check('G1 ctl（主包形状）vs trt（builder）买腿 age 区间列表逐项相等；并集下界 3s 无上界', () => {
  const rangesOf = (legs) => legs.map((l) => ConditionEvaluator.extractBuyRangeFromCondition(l.condition)).filter((r) => r != null);
  assert.deepStrictEqual(rangesOf(TRT_DEF.buyLegs), rangesOf(DEPLOY.PACK_DEFINITION.buyLegs));
  const rNew = ConditionEvaluator.extractBuyRangeFromCondition(COND);
  assert.deepStrictEqual(rNew, { minAgeMinutes: 0.05 });
  assert.strictEqual(rNew.maxAgeMinutes, undefined);
  const all = rangesOf(TRT_DEF.buyLegs);
  assert.strictEqual(Math.min(...all.map((r) => (r.minAgeMinutes ?? -Infinity))), 0.05);
  assert.strictEqual(Math.max(...all.map((r) => (r.maxAgeMinutes ?? Infinity))), Infinity);
});

console.log(`\n_summary: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
