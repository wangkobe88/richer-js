#!/usr/bin/env node
'use strict';
/**
 * P-20261223-0927-mm-early-organic-absorption 单测（零 DB 零网络）：
 *   mm_early_organic_absorption「强动承接」S1 L=20（Boss 2026-12-23「S1 L=20 作为新增臂可以 merge 到 main，
 *   先不激活」；active:false，插在 high_momentum_cool_turnover 之后、market_maker_regular_pit 之前）
 *   + 新 FA 键 secSinceOrganicShape（FT 见 _test_organic_shape_memory.cjs）
 *   + 主包买腿数组末位追加 P41（追加不替换：P24 organic 保留；13 型 MM 卖腿条件同步）
 *
 * 覆盖：
 *   A. 注册表：PT324/FP176/SPT8/28 类型/index 11/HMCT 后 regular 前/active:false/label 逐字/
 *      policy 逐字继承 organic 11 臂/无 premise/无 exempt·tpa/assertPointTypesValid/MM 清单 13 含新类型/分类首匹配
 *   B. condition 7 纯 AND/0 OR 逐字（secSinceOrganicShape ∈ [20,30]）；边界/null fail-closed；
 *      两层同文（registry 常量===注册表===主包 P41 腿）
 *   C. 新键白名单/收键（FA.TRIGGER_CHEAP_KEYS / getFactorKeys / 子集支持）
 *   D. MM 清单 13：marketMakerBuyTypeCondition/not 含新类型；P22/P23 回补、mmShapeBreak/mmBreakdownExit/
 *      hardStopLoss NOT_MM/下跌止损 A/B/F Mm 分支条件全部同步含新类型；MM_SHAPE_EXEMPT 独立清单未动
 *   E. 主包追加新增臂：22 买/40 卖；P41 追加末位 index 21（P24 organic index 9 保留不动）；
 *      validatePack/validateLegs；loadStrategies 62 条；active:false 未激活（主包 DB v184 未动不部署）
 *   F. 前端短名/模板版本/信号页门类别镜像（零新门臂）
 *   G. preFilter 区间：新腿 tokenAgeSec>=3 → 下界 3s 无上界；主包并集下界 3s 上界 ∞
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
const LABEL = '做市币-早买·多渠道强动能·organic形状后20~30s承接帧（最近一次 organic 满足在20~30秒前 + 连续卖主块 + 承接块：块成交额≥0.3/卖占比≤70/无小额捆绑砸盘）';
const COND = 'tokenAgeSec >= 3 AND secSinceOrganicShape >= 20 AND secSinceOrganicShape <= 30 AND sellStreakBlocks >= 1 AND curBlockTotalBnb >= 0.3 AND curBlockSellSharePct <= 70 AND curBlockSellBundleDump == 0';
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
  tokenAgeSec: 3, secSinceOrganicShape: 20, sellStreakBlocks: 1,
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
const PACK = DEPLOY.PACK_DEFINITION;
const NEW_LEG = PACK.buyLegs.find((l) => l.pointType === ID);

console.log('A. 注册表 / 版本 / policy');
check('A1 PT324 / FP176 / SPT8；类型数 28；index 11：HMCT(10) → mm_early_organic_absorption(11) → regular(12)；无重复 id', () => {
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT324');
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176', 'executor-brief：FP 保持 FP176（零新门臂）');
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(R.POINT_TYPES.length, 29);
  const ids = R.POINT_TYPES.map((t) => t.id);
  assert.strictEqual(ids.indexOf(ID), 11);
  assert.strictEqual(ids[10], 'high_momentum_cool_turnover');
  assert.strictEqual(ids[12], 'market_maker_regular_pit');
  assert.strictEqual(ids[ids.length - 1], 'normal');
  assert.strictEqual(new Set(ids).size, 29);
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
  // 把其它缺省激活类型在 frame 上均不命中（frame 只带条件键 → 其它 condition 缺键 false）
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
check('B1 7 纯 AND / 0 OR 逐字 = 常量 = 注册表 condition = 主包 P41 腿 condition', () => {
  assert.strictEqual(R.MM_EARLY_ORGANIC_ABSORPTION_CONDITION, COND);
  assert.strictEqual(T.condition, COND);
  assert.ok(NEW_LEG, '主包缺 P41 新买腿');
  assert.strictEqual(NEW_LEG.condition, COND);
  assert.ok(!/\bOR\b/.test(COND), '不得含 OR');
  assert.strictEqual(COND.split(' AND ').length, 7);
  assert.deepStrictEqual(COND.split(' AND '), [
    'tokenAgeSec >= 3',
    'secSinceOrganicShape >= 20',
    'secSinceOrganicShape <= 30',
    'sellStreakBlocks >= 1',
    'curBlockTotalBnb >= 0.3',
    'curBlockSellSharePct <= 70',
    'curBlockSellBundleDump == 0',
  ]);
});
check('B2 真值表/边界/null fail-closed：S1 L=20 下界 19.99 拒/20 放、上界 30 放/30.01 拒；任一 null → false', () => {
  assert.strictEqual(ce.evaluate(COND, GOOD), true);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, secSinceOrganicShape: 19.99 }), false);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, secSinceOrganicShape: 20 }), true);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, secSinceOrganicShape: 25 }), true);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, secSinceOrganicShape: 30 }), true);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, secSinceOrganicShape: 30.01 }), false);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, secSinceOrganicShape: 0 }), false, '当前帧 organic 满足 (0) 被下界排除');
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
  assert.strictEqual(R.MM_EARLY_ORGANIC_ABSORPTION_CONDITION.includes('secSinceOrganicShape >= 20'), true);
  assert.strictEqual(R.MM_EARLY_ORGANIC_ABSORPTION_CONDITION.includes('secSinceOrganicShape <= 30'), true);
});

console.log('C. 新键白名单/收键/子集');
check('C1 getFactorKeys 收 secSinceOrganicShape；TRIGGER_CHEAP_KEYS 含；条件 6 键均在 FA 键集（含重复引用键）', () => {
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
check('C2 源码锁：PT324 版本注释在源；FP 保持 FP176（零新门臂/零 gate code）', () => {
  const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  const fsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(rsrc.includes("const POINT_TYPE_VERSION = 'PT324';"));
  assert.ok(rsrc.includes('PT324=2026-12-23 loop-20261223-0157Z-sellpoint-crossarm（P-20261223-0157-near-grad-rebase）'), '当前版本注记（near-grad-rebase）');
  assert.ok(rsrc.includes('PT323=2026-12-23 Boss 裁定 S1 L=20 作为新增臂合入 main、先不激活'), 'S1 旧版本注记保留');
  assert.ok(!rsrc.includes('临时 A/B 包 trt 专用'), '旧 switch 临时包描述应清理');
  assert.strictEqual(typeof DEPLOY.buildOrganicAbsorptionAbDefinition, 'undefined', '旧 P24 替换 builder 应移除');
  assert.ok(rsrc.includes("PT322=2026-12-23 loop-20261223-0157Z-sellpoint-crossarm（P-20261223-0157-epr-absorption-combo）"), '旧版本注记保留');
  assert.ok(fsrc.includes("const FACTOR_PREBUY_VERSION = 'FP176';"), 'executor-brief：FP 保持 FP176（零新门臂）');
  assert.ok(fsrc.includes('FP176=2026-12-23 loop-20261223-0157Z-sellpoint-crossarm（P-20261223-0157-near-grad-rebase）'), '当前 FP 注记（near-grad-rebase）');
  assert.ok(fsrc.includes('FP175=2026-12-23 loop-20261223-0157Z-sellpoint-crossarm（P-20261223-0157-epr-absorption-combo）'), 'combo 旧 FP 注记保留');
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
  const byId = new Map(PACK.sellLegs.map((l) => [l.id, l]));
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
    const leg = PACK.buyLegs.find((l) => l.pointType === pt);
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
  assert.strictEqual(ssl.classifyExitKind(byLeg(PACK, 'mmShapeBreak')), 'mm_exit');
  assert.strictEqual(ssl.classifyExitKind(byLeg(PACK, 'mmBreakdownExit')), 'mm_exit');
  assert.strictEqual(ssl.classifyExitKind(byLeg(PACK, 'downtrendStopAMm')), 'downtrend');
});
function byLeg(def, id) { return def.sellLegs.find((l) => l.id === id); }

console.log('E. 主包新增臂（S1 L=20 追加 P41，不替换 organic P24）');
check('E1 PACK_DEFINITION 22 买 / 40 卖；validatePack valid；validateLegs 双 valid；P24 organic 保留；P41 唯一', () => {
  assert.strictEqual(PACK.buyLegs.length, 22);
  assert.strictEqual(PACK.sellLegs.length, 40);
  assert.strictEqual(validatePack(PACK).valid, true, JSON.stringify(validatePack(PACK).errors));
  assert.strictEqual(validateLegs('buy', PACK.buyLegs).valid, true, JSON.stringify(validateLegs('buy', PACK.buyLegs).errors));
  assert.strictEqual(validateLegs('sell', PACK.sellLegs).valid, true, JSON.stringify(validateLegs('sell', PACK.sellLegs).errors));
  const organ = PACK.buyLegs.find((l) => l.pointType === 'mm_early_organic_momentum');
  assert.ok(organ && organ.priority === 24, '主包必须保留 organic P24（追加不替换）');
  assert.ok(NEW_LEG, '主包缺 P41 mm_early_organic_absorption 买腿');
  assert.strictEqual(NEW_LEG.priority, 41);
  const prios = PACK.buyLegs.map((l) => l.priority);
  assert.strictEqual(new Set(prios).size, prios.length, '主包买腿 priority 必须唯一');
});
check('E2 P41 追加买腿数组末位（index 21）；字段与 organic P24 同款；condition 两层同文；不替换 organic', () => {
  assert.strictEqual(PACK.buyLegs[21], NEW_LEG);
  assert.strictEqual(NEW_LEG.priority, 41);
  assert.strictEqual(NEW_LEG.action, 'buy');
  assert.strictEqual(NEW_LEG.pointType, ID);
  assert.strictEqual(NEW_LEG.condition, COND);
  assert.strictEqual(NEW_LEG.buyPhase, 'first');
  assert.strictEqual(NEW_LEG.cards, 4);
  assert.strictEqual(NEW_LEG.maxExecutions, null);
  assert.deepStrictEqual(NEW_LEG.signalGate, { maxTriggers: 3, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 3 });
  const organCtl = PACK.buyLegs[9];
  assert.strictEqual(organCtl.pointType, 'mm_early_organic_momentum');
  assert.strictEqual(organCtl.priority, 24);
  assert.strictEqual(organCtl.condition, R.MM_EARLY_ORGANIC_MOMENTUM_CONDITION);
  assert.deepStrictEqual(NEW_LEG.signalGate, organCtl.signalGate);
  assert.strictEqual(NEW_LEG.buyPhase, organCtl.buyPhase);
  assert.strictEqual(NEW_LEG.cards, organCtl.cards);
  assert.strictEqual(NEW_LEG.maxExecutions, organCtl.maxExecutions);
  // 新腿追加末位，既有买腿（含 P24 organic）零改动
  assert.strictEqual(PACK.buyLegs.filter((l) => l.pointType === ID).length, 1);
  assert.strictEqual(PACK.buyLegs.filter((l) => l.pointType === 'mm_early_organic_momentum').length, 1);
  assert.ok(NEW_LEG.priority > organCtl.priority);
});
check('E3 loadStrategies：22 买 + 40 卖 = 62 条全部装载通过（合法条件/无重复 id）；新腿 id=buy_21_41', () => {
  const fa = new FA({});
  const avail = fa.getFactorKeys();
  const pre = new Set(PreBuyCheckService.getConditionFactorKeys());
  const gmgn = new Set(GmgnRiskCheckService.getConditionFactorKeys());
  const arr = [];
  PACK.buyLegs.forEach((s, idx) => arr.push({
    id: `buy_${idx}_${s.priority || 0}`, name: `买入策略 P${s.priority}`, action: 'buy',
    condition: s.condition, priority: s.priority, maxExecutions: s.maxExecutions || null,
    buyPhase: s.buyPhase || null, cards: s.cards,
    signalGate: s.signalGate || null,
    preBuyCheckCondition: s.preBuyCheckCondition || null, repeatBuyCheckCondition: s.repeatBuyCheckCondition || null,
    gmgnCheckCondition: s.gmgnCheckCondition || null, narrativeCallCondition: s.narrativeCallCondition || null,
    narrativePrefetchCondition: s.narrativePrefetchCondition || null, narrativeTriggerCondition: s.narrativeTriggerCondition || null,
    cheatCheckCondition: s.cheatCheckCondition || null,
  }));
  PACK.sellLegs.forEach((s, idx) => arr.push({
    id: `sell_${idx}_${s.priority || 0}`, name: s.name || `卖出策略 P${s.priority}`, action: 'sell',
    condition: s.condition, priority: s.priority, maxExecutions: s.maxExecutions || null,
    cards: s.cards, cooldownSec: s.cooldownSec != null ? s.cooldownSec : null,
    bypassDebounce: !!s.bypassDebounce, sellDebounce: s.sellDebounce || null,
    sellDebounceByType: s.sellDebounce && s.sellDebounce.byType ? s.sellDebounce.byType : null,
    sellKind: s.sellKind, passGate: s.passGate,
  }));
  const se = new StrategyEngine({ strategies: [] });
  assert.doesNotThrow(() => se.loadStrategies(arr, avail, pre, gmgn));
  assert.strictEqual(arr.length, 62);
  assert.strictEqual(arr[21].id, 'buy_21_41');
  assert.strictEqual(arr[21].condition, COND);
  assert.strictEqual(arr[9].id, 'buy_9_24');
  assert.strictEqual(arr[9].condition, R.MM_EARLY_ORGANIC_MOMENTUM_CONDITION);
});
check('E4 未激活语义：注册表 active:false / effectivePointTypeActive(null)[新类型]=false / 绑定映射有机 [24] 新类型 [41]', () => {
  assert.strictEqual(T.active, false);
  assert.strictEqual(R.effectivePointTypeActive(null)[ID], false);
  assert.strictEqual(R.effectivePointTypeActive(null).mm_early_organic_momentum, true);
  const map = new Map();
  for (const l of PACK.buyLegs) if (l.pointType) map.set(l.pointType, [...(map.get(l.pointType) || []), l.priority]);
  assert.deepStrictEqual(map.get(ID), [41]);
  assert.deepStrictEqual(map.get('mm_early_organic_momentum'), [24]);
});

console.log('F. 前端短名 / 模板 / 信号页镜像');
check('F1 experiment_token_returns.js 短名=强动承接；短名表键数=28 与注册表一一对应；模板 ?v=6.27', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_token_returns.js'), 'utf8');
  assert.ok(new RegExp(`${ID}:\\s*'${SHORT}'`).test(js));
  const tpl = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_token_returns.html'), 'utf8');
  assert.ok(tpl.includes('experiment_token_returns.js?v=6.27'));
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

console.log('G. preFilter 区间');
check('G1 新腿 tokenAgeSec>=3 → 区间 {minAgeMinutes:0.05, maxAgeMinutes:undefined}；主包并集下界 3s 无上界', () => {
  const rangesOf = (legs) => legs.map((l) => ConditionEvaluator.extractBuyRangeFromCondition(l.condition)).filter((r) => r != null);
  const rNew = ConditionEvaluator.extractBuyRangeFromCondition(COND);
  assert.deepStrictEqual(rNew, { minAgeMinutes: 0.05 });
  assert.strictEqual(rNew.maxAgeMinutes, undefined);
  assert.deepStrictEqual(rangesOf([NEW_LEG]), [rNew]);
  const all = rangesOf(PACK.buyLegs);
  assert.strictEqual(Math.min(...all.map((r) => (r.minAgeMinutes ?? -Infinity))), 0.05);
  assert.strictEqual(Math.max(...all.map((r) => (r.maxAgeMinutes ?? Infinity))), Infinity);
});

console.log(`\n_summary: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
