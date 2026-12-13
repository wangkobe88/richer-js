#!/usr/bin/env node
/**
 * 策略库 validateLegs 入库校验（纯函数）——本地零 DB 零网络单测
 *
 * 背景（策略库一期 2026-09-28 + 2026-10-03 hg55 事故防线前移）：
 * validateLegs 是库条目 create/update 与库页「从实验导入」共用的单点校验。
 * 2026-10-15 cycle 分桶路由机制删除，groups 校验随机制移除——本文件承接
 * _test_strategy_library_groups.cjs 的 condition/side 校验部分（原 G 段）。
 *
 * 覆盖：
 *   A. 合法腿集合（全部条件字段合法形态：condition/narrativeCall/preBuy/repeat/gmgn）
 *   B. 形状校验（side 非法 / 空数组 / 非数组 / 腿非对象 / 缺 condition / 空串）
 *   C. 条件未知因子拦截（condition·narrativeCall=FA 集 / preBuy 系=PreBuy 集 /
 *      gmgn=GMGN 集——分集防双向误报）
 *   D. 语法错误拦截（parseCondition throw → 腿非法）
 *   E. side 与腿字段错配放行（引擎「携带不生效」语义）
 *   I. T242 腿↔点位类型绑定 pointType：仅买腿可配 / 注册表内非 normal 类型 id /
 *      validatePack 绑定须配 modules.pointType（引擎 assertLegPointTypeBindings 同口径）
 *
 * 用法：node test/_test_strategy_library_validate_legs.cjs
 */
'use strict';

const { validateLegs } = require('../src/web/services/StrategyLibraryService');
const { PreBuyCheckService } = require('../src/trading-engine/pre-check/PreBuyCheckService');

let pass = 0, fail = 0;
function check(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}\n    期望 ${e}\n    实际 ${a}`); }
}

// 真键（与生产条件同款）：FA=profitPercent / PreBuy=narrativeRating / GMGN=gmgnRiskCovered
check('前置：preBuy 键集含 narrativeRating（键集捕获健康）',
  PreBuyCheckService.getConditionFactorKeys().includes('narrativeRating'), true);

// ═══ A. 合法腿集合 ═══
console.log('A. 合法腿集合');
{
  // T263：卖腿必须显式配置去抖（无引擎级缺省）——合法夹具带 bypassDebounce
  const r = validateLegs('sell', [
    { condition: 'profitPercent >= 20', cards: 1, bypassDebounce: true },
    { condition: 'profitPercent >= 60 OR profitPercent IS NULL', cards: 'all', bypassDebounce: true },
  ]);
  check('合法卖腿集合（含 cards）', r, { valid: true, errors: [] });

  const rb = validateLegs('buy', [{
    condition: 'profitPercent >= 20',
    narrativeCallCondition: 'profitPercent >= 10',
    preBuyCheckCondition: 'narrativeRating == 2 OR narrativeRating == 3',
    repeatBuyCheckCondition: 'narrativeRating == 9',
    gmgnCheckCondition: 'gmgnRiskCovered == 1',
    cheatCheckCondition: 'cheatGrade == 0',
  }]);
  check('合法买腿集合（全部条件字段，含 CD158 cheatCheckCondition）', rb.valid, true);
}

// ═══ B. 形状校验 ═══
console.log('B. 形状校验');
{
  check('side 非法拒', validateLegs('hold', [{ condition: 'profitPercent > 1' }]).errors[0]
    .includes('side'), true);
  check('空腿集合拒', validateLegs('buy', []).valid, false);
  check('非数组拒', validateLegs('buy', null).valid, false);
  check('腿非对象拒（带腿序号）', validateLegs('buy', [null]).errors[0], '腿[0]必须是对象');
  check('缺 condition 拒', validateLegs('sell', [{ priority: 1 }]).errors[0], '腿[0]缺少 condition');
  check('condition 空串拒', validateLegs('sell', [{ condition: '  ' }]).valid, false);
  check('多错误聚合（两腿各一错）', validateLegs('sell', [
    { priority: 1, cards: 1, bypassDebounce: true }, { condition: '  ', cards: 1, bypassDebounce: true },
  ]).errors.length, 2);
}

// ═══ C. 条件未知因子拦截（分集）═══
console.log('C. 未知因子拦截（hg55 事故防线：写错因子名入库前 400）');
{
  check('condition 未知因子拒（带字段名）', validateLegs('sell', [
    { condition: 'zzFakeFactor >= 1' },
  ]).errors.some(e => e.includes('condition') && e.includes('zzFakeFactor')), true);
  check('narrativeCallCondition 未知因子拒（FA 集）', validateLegs('buy', [
    { condition: 'profitPercent > 1', narrativeCallCondition: 'zzFakeFactor >= 1' },
  ]).errors.some(e => e.includes('narrativeCallCondition')), true);
  check('preBuyCheckCondition 未知因子拒（PreBuy 集）', validateLegs('buy', [
    { condition: 'profitPercent > 1', preBuyCheckCondition: 'zzFakePreBuyKey >= 1' },
  ]).errors.some(e => e.includes('preBuyCheckCondition')), true);
  check('repeatBuyCheckCondition 未知因子拒', validateLegs('buy', [
    { condition: 'profitPercent > 1', repeatBuyCheckCondition: 'zzFakePreBuyKey >= 1' },
  ]).errors.some(e => e.includes('repeatBuyCheckCondition')), true);
  check('gmgnCheckCondition 未知因子拒（GMGN 四键集）', validateLegs('buy', [
    { condition: 'profitPercent > 1', gmgnCheckCondition: 'zzFakeGmgnKey >= 1' },
  ]).errors.some(e => e.includes('gmgnCheckCondition')), true);
  check('preBuy 真键在 preBuy 字段放行（分集不误报）', validateLegs('buy', [
    { condition: 'profitPercent > 1', preBuyCheckCondition: 'narrativeRating == 3' },
  ]).valid, true);
  check('gmgn 真键在 gmgn 字段放行', validateLegs('buy', [
    { condition: 'profitPercent > 1', gmgnCheckCondition: 'gmgnBundlerWalletRatio <= 75' },
  ]).valid, true);
  // CD158（2026-11-03）买信号驱动作弊门：cheatCheckCondition=FA 集（cheat 43 键）
  check('cheatCheckCondition 未知因子拒（FA 集——分集防误报）', validateLegs('buy', [
    { condition: 'profitPercent > 1', cheatCheckCondition: 'zzFakeCheatKey >= 1' },
  ]).errors.some(e => e.includes('cheatCheckCondition')), true);
  check('cheat 真键在 cheatCheckCondition 字段放行', validateLegs('buy', [
    { condition: 'profitPercent > 1', cheatCheckCondition: 'cheatGrade == 0 OR cheatGrade == 1' },
  ]).valid, true);
  check('cheatCheckCondition 携带 IS NULL 前置臂放行（未判定票 fail-open 形状）', validateLegs('buy', [
    { condition: 'profitPercent > 1', cheatCheckCondition: 'cheatGrade IS NULL OR cheatGrade == 0' },
  ]).valid, true);
  check('卖腿携带 cheatCheckCondition 拒（仅买腿可配——门挂在买信号链上）', validateLegs('sell', [
    { condition: 'profitPercent >= 20', cards: 1, cheatCheckCondition: 'cheatGrade == 0' },
  ]).errors.some(e => e.includes('cheatCheckCondition') && e.includes('买腿')), true);
  check('cheatCheckCondition 语法错拒', validateLegs('buy', [
    { condition: 'profitPercent > 1', cheatCheckCondition: 'cheatGrade ==' },
  ]).errors.some(e => e.includes('语法错误')), true);
}

// ═══ D. 语法错误拦截 ═══
console.log('D. 语法错误拦截');
{
  check('condition 语法错拒', validateLegs('sell', [
    { condition: 'profitPercent >= ' },
  ]).errors.some(e => e.includes('语法错误')), true);
  check('preBuy 字段语法错拒', validateLegs('buy', [
    { condition: 'profitPercent > 1', preBuyCheckCondition: 'narrativeRating ==' },
  ]).errors.some(e => e.includes('语法错误')), true);
}

// ═══ E. side 与腿字段错配放行 ═══
console.log('E. 错配放行（引擎「携带不生效」语义）');
{
  check('买腿带卖侧字段放行', validateLegs('buy', [
    { condition: 'profitPercent >= 20', sellPercentage: 0.5, bypassDebounce: true },
  ]).valid, true);
  check('卖腿带买侧字段放行', validateLegs('sell', [
    { condition: 'profitPercent >= 20', cards: 1, bypassDebounce: true, preBuyCheckCondition: 'narrativeRating == 2' },
  ]).valid, true);
}

// ═══ F. groups 字段不再校验（cycle 分桶路由 2026-10-15 删除） ═══
console.log('F. groups 字段不再报错（存量库条目须能重新保存）');
{
  check('腿带任意 groups 字符串放行（不再解析校验）', validateLegs('sell', [
    { condition: 'profitPercent >= 20', cards: 1, bypassDebounce: true, groups: 'cycle==3' },
  ]).valid, true);
  check('腿带非法形态 groups 也放行（解析器已删，入库层零耦合）', validateLegs('sell', [
    { condition: 'profitPercent >= 20', cards: 1, bypassDebounce: true, groups: 'not_a_var == 1' },
  ]).valid, true);
  check('腿带 cycle 数字字段放行（legacy 字段透传由引擎 fail-fast 管）', validateLegs('sell', [
    { condition: 'profitPercent >= 20', cards: 1, bypassDebounce: true, cycle: 3 },
  ]).valid, true);
}

// ═══ G. 卖腿 sizing 退役（2026-10-24：sellPercentage 退役，cards 唯一表达）═══
console.log('G. 卖腿 sizing 退役（sellPercentage 拒 / cards 必配）');
{
  check('卖腿携带 sellPercentage 拒（与引擎 loadStrategies 拒启同口径）', validateLegs('sell', [
    { condition: 'profitPercent >= 20', cards: 1, sellPercentage: 0.5 },
  ]).errors.some(e => e.includes('sellPercentage')), true);
  check('卖腿缺 cards 拒（执行侧退化为全清=腿语义不完整）', validateLegs('sell', [
    { condition: 'profitPercent >= 20' },
  ]).errors.some(e => e.includes('cards')), true);
  check("卖腿 cards='all' 合法", validateLegs('sell', [
    { condition: 'profitPercent >= 20', cards: 'all', bypassDebounce: true },
  ]).valid, true);
  check('卖腿 cards 整数 ≥1 合法', validateLegs('sell', [
    { condition: 'profitPercent >= 20', cards: 2, bypassDebounce: true },
  ]).valid, true);
  check('卖腿 cards 小数拒', validateLegs('sell', [
    { condition: 'profitPercent >= 20', cards: 1.5 },
  ]).valid, false);
  check('卖腿 cards 0 拒', validateLegs('sell', [
    { condition: 'profitPercent >= 20', cards: 0 },
  ]).valid, false);
  check('买腿不要求 cards（买入 sizing=perCardBNB×cards 缺省 1 卡）', validateLegs('buy', [
    { condition: 'profitPercent >= 20' },
  ]).valid, true);
}

// ═══ H. T117 信号源门链段（2026-11-05：仅买腿可配，normalizeSignalGate 单点共享，与引擎拒启同口径）═══
console.log('H. signalGate 段（T117 信号源门链）');
{
  check('买腿 signalGate={} 合法（归一化默认在引擎侧，入库只校验形状）', validateLegs('buy', [
    { condition: 'tradeCount >= 8', signalGate: {} },
  ]).valid, true);
  check('买腿 signalGate 显式值合法', validateLegs('buy', [
    { condition: 'tradeCount >= 8', signalGate: { maxTriggers: 3, cheatRecheck: true, bpPassLevels: ['good'] } },
  ]).valid, true);
  check('signalGate 非对象拒', validateLegs('buy', [
    { condition: 'tradeCount >= 8', signalGate: 'x' },
  ]).errors.some(e => e.includes('signalGate')), true);
  check('signalGate 未知键拒', validateLegs('buy', [
    { condition: 'tradeCount >= 8', signalGate: { foo: 1 } },
  ]).errors.some(e => e.includes('未知键') && e.includes('（T117')), true);
  check('signalGate.maxTriggers 越界拒', validateLegs('buy', [
    { condition: 'tradeCount >= 8', signalGate: { maxTriggers: 0 } },
  ]).errors.some(e => e.includes('maxTriggers')), true);
  check('signalGate.bpPassLevels 非法桶拒', validateLegs('buy', [
    { condition: 'tradeCount >= 8', signalGate: { bpPassLevels: ['excellent'] } },
  ]).errors.some(e => e.includes('bpPassLevels')), true);
  check('卖腿携带 signalGate 拒（仅买腿可配）', validateLegs('sell', [
    { condition: 'profitPercent >= 20', cards: 1, signalGate: {} },
  ]).errors.some(e => e.includes('仅买腿')), true);
  // 七旧门字段互斥（抽查两字段+全列表在引擎侧 D4 已逐字段锁）
  check('signalGate ∧ narrativeCallCondition 互斥拒', validateLegs('buy', [
    { condition: 'tradeCount >= 8', signalGate: {}, narrativeCallCondition: 'profitPercent >= 10' },
  ]).errors.some(e => e.includes('互斥')), true);
  check('signalGate ∧ cheatCheckCondition 互斥拒', validateLegs('buy', [
    { condition: 'tradeCount >= 8', signalGate: {}, cheatCheckCondition: 'cheatGrade == 0' },
  ]).errors.some(e => e.includes('互斥') && e.includes('cheatCheckCondition')), true);
  check('signalGate 纯盘面腿（无旧门字段）合法', validateLegs('buy', [
    { condition: 'tradeCount >= 8 AND buyVolumeBnb >= 0.75', signalGate: { cheatRecheck: true } },
  ]).valid, true);
}

// ═══ I. T242 腿↔点位类型绑定 pointType（2026-11-26；仅买腿可配、注册表内非 normal 类型 id；绑定须配 pointType 模块）═══
console.log('I. pointType 腿↔类型绑定（T242 实验级点位类型激活）');
{
  const { validatePack } = require('../src/web/services/StrategyLibraryService');
  const { POINT_TYPES } = require('../src/market-analysis/point-type-router');
  const ids = POINT_TYPES.map((t) => t.id);
  check('前置：注册表含专属类型 + normal', ['famous_holder_cold_pit', 'strongbacker_solo_dance', 'market_maker_regular_pit',
    'steady_trend_climb', 'market_maker_rhythm_pit', 'normal'].every((id) => ids.includes(id)), true);
  check('买腿携带合法绑定通过', validateLegs('buy', [
    { condition: 'tradeCount >= 8', pointType: 'steady_trend_climb' },
  ]).valid, true);
  check('绑定可为注册表未激活类型（even_liquidity_release：入库不拦，激活归实验层）', validateLegs('buy', [
    { condition: 'tradeCount >= 8', pointType: 'even_liquidity_release' },
  ]).valid, true);
  check('绑定 normal 拒（兜底类型无专属腿语义）', validateLegs('buy', [
    { condition: 'tradeCount >= 8', pointType: 'normal' },
  ]).errors.some((e) => e.includes('pointType 绑定非法')), true);
  check('绑定未知类型拒（信息列可用 id）', validateLegs('buy', [
    { condition: 'tradeCount >= 8', pointType: 'nope' },
  ]).errors.some((e) => e.includes('pointType 绑定非法') && e.includes('steady_trend_climb')), true);
  check('绑定非字符串拒', validateLegs('buy', [
    { condition: 'tradeCount >= 8', pointType: 16 },
  ]).errors.some((e) => e.includes('pointType 绑定非法')), true);
  check('卖腿携带 pointType 拒（仅买腿可配）', validateLegs('sell', [
    { condition: 'profitPercent >= 20', cards: 1, pointType: 'steady_trend_climb' },
  ]).errors.some((e) => e.includes('仅买腿')), true);

  const mk = (modules, buyLegs) => ({ buyLegs, sellLegs: [{ priority: 2, cards: 'all', bypassDebounce: true, condition: 'profitPercent <= -40' }], ...(modules ? { modules } : {}) });
  check('validatePack：绑定 + 启用 pointType 模块通过', validatePack(mk({ pointType: 'v1' }, [
    { condition: 'tradeCount >= 8', pointType: 'steady_trend_climb' },
  ])).valid, true);
  check('validatePack：绑定而无 modules → 拒（绑定无消费点）', validatePack(mk(null, [
    { condition: 'tradeCount >= 8', pointType: 'steady_trend_climb' },
  ])).errors.some((e) => e.includes('modules.pointType 未启用')), true);
  check('validatePack：绑定而模块段无 pointType 键 → 拒', validatePack(mk({ cheatCheck: 'v1' }, [
    { condition: 'tradeCount >= 8', pointType: 'steady_trend_climb' },
  ])).errors.some((e) => e.includes('modules.pointType 未启用')), true);
  check('validatePack：无绑定的包不受该规则影响（无模块照常合法）', validatePack(mk(null, [
    { condition: 'tradeCount >= 8' },
  ])).valid, true);
}

// ═══ H. T263 卖腿去抖（卖出策略的一部分：每条卖腿显式二选一，无引擎级缺省）═══
console.log('H. T263 卖腿去抖入库校验（缺配置 / 缺键 / 并存 → 400；与引擎 loadStrategies 同源）');
{
  const errs = (leg) => validateLegs('sell', [{ condition: 'profitPercent >= 20', cards: 'all', ...leg }]).errors;
  const base = { condition: 'profitPercent >= 20', cards: 'all' };
  check('未配置去抖 → 400（文案点名 T263 与二选一）', errs({}).some((e) => e.includes('卖腿未配置去抖') && e.includes('T263') && e.includes('bypassDebounce:true') && e.includes('sellDebounce')), true);
  check('空段 {} → 400（等价未配置）', errs({ sellDebounce: {} }).some((e) => e.includes('卖腿未配置去抖')), true);
  check('部分段 {minTicks:8} → 400（点名缺 debounceMs/maxWaitMs；不再回落引擎级缺省）', errs({ sellDebounce: { minTicks: 8 } }).some((e) => e.includes('三键须齐全') && e.includes('缺：debounceMs/maxWaitMs')), true);
  check('部分段 {minTicks:2,debounceMs:2000} → 400（缺 maxWaitMs）', errs({ sellDebounce: { minTicks: 2, debounceMs: 2000 } }).some((e) => e.includes('缺：maxWaitMs')), true);
  check('null 值键=缺键 → 400', errs({ sellDebounce: { debounceMs: null, minTicks: 5, maxWaitMs: 120000 } }).some((e) => e.includes('缺：debounceMs')), true);
  check('三键齐全 → 放行', validateLegs('sell', [{ ...base, sellDebounce: { debounceMs: 3500, minTicks: 5, maxWaitMs: 120000 } }]).valid, true);
  check('三键齐全（UI 字符串数值归 Number）→ 放行', validateLegs('sell', [{ ...base, sellDebounce: { debounceMs: '3500', minTicks: '5', maxWaitMs: '120000' } }]).valid, true);
  check('纯时间窗（minTicks 0）三键齐全 → 放行', validateLegs('sell', [{ ...base, sellDebounce: { debounceMs: 2000, minTicks: 0, maxWaitMs: 120000 } }]).valid, true);
  check('冻结时间 0 → 400（不冻结=立即卖请用 bypassDebounce）', errs({ sellDebounce: { debounceMs: 0, minTicks: 0, maxWaitMs: 0 } }).some((e) => e.includes('冻结时间须 >0')), true);
  check('旁路 + sellDebounce 并存 → 400（互斥）', errs({ bypassDebounce: true, sellDebounce: { debounceMs: 3500, minTicks: 5, maxWaitMs: 120000 } }).some((e) => e.includes('互斥')), true);
  check('旁路 + 空段 {} → 放行（空段=未配置段，不构成并存）', validateLegs('sell', [{ ...base, bypassDebounce: true, sellDebounce: {} }]).valid, true);
  check('bypassDebounce:false + 无段 → 400（false 不是配置）', errs({ bypassDebounce: false }).some((e) => e.includes('卖腿未配置去抖')), true);
  check('未知键 → 400', errs({ sellDebounce: { debounceMs: 3500, minTicks: 5, maxWaitMs: 120000, foo: 1 } }).some((e) => e.includes('未知键')), true);
  check('越界值 → 400（minTicks 小数 / debounceMs 越 600000）', errs({ sellDebounce: { debounceMs: 3500, minTicks: 1.5, maxWaitMs: 120000 } }).some((e) => e.includes('非法值'))
    && errs({ sellDebounce: { debounceMs: 600001, minTicks: 5, maxWaitMs: 120000 } }).some((e) => e.includes('非法值')), true);
  check('两条卖腿都未配置 → 两条错误都点名（一次打齐）', validateLegs('sell', [{ ...base }, { ...base, priority: 2 }]).errors.filter((e) => e.includes('卖腿未配置去抖')).length, 2);
  check('买腿携带 sellDebounce（即便三键齐全）→ 400（仅卖腿可配）', validateLegs('buy', [{ condition: 'x >= 1', sellDebounce: { debounceMs: 3500, minTicks: 5, maxWaitMs: 120000 } }]).errors.some((e) => e.includes('非卖腿携带 sellDebounce')), true);
}

// ═══ I. T29X 卖出信号二分类（sellKind / passGate；与引擎 loadStrategies normalizeSellKind 同源）═══
console.log('I. T29X 卖出信号二分类入库校验（主动卖出 vs 状态检测）');
{
  const base = { condition: 'profitPercent >= 20', cards: 'all', bypassDebounce: true };
  const errs = (leg) => validateLegs('sell', [{ ...base, ...leg }]).errors;
  check('卖腿缺省（无 sellKind）→ proactive 放行', validateLegs('sell', [{ ...base }]).valid, true);
  check("卖腿 sellKind='proactive' → 放行", validateLegs('sell', [{ ...base, sellKind: 'proactive' }]).valid, true);
  check("卖腿 sellKind='detection' + passGate='weak_zhuang' → 放行", validateLegs('sell', [{ ...base, sellKind: 'detection', passGate: 'weak_zhuang' }]).valid, true);
  check("检测腿缺 passGate → 400", errs({ sellKind: 'detection' }).some((e) => e.includes('必须指定 passGate')), true);
  check("检测腿 passGate 未知 → 400（白名单 weak_zhuang）", errs({ sellKind: 'detection', passGate: 'nope' }).some((e) => e.includes('passGate 未知通过门')), true);
  check("主动腿携带 passGate → 400（通过门仅检测腿可用）", errs({ sellKind: 'proactive', passGate: 'weak_zhuang' }).some((e) => e.includes('不得携带 passGate')), true);
  check("sellKind 非法值 → 400", errs({ sellKind: 'nope' }).some((e) => e.includes('sellKind 非法值')), true);
  check('买腿携带 sellKind/passGate → 400（仅卖腿可配）', validateLegs('buy', [{ condition: 'tradeCount >= 8', sellKind: 'detection', passGate: 'weak_zhuang' }]).errors.some((e) => e.includes('非卖腿携带 sellKind/passGate')), true);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exitCode = fail === 0 ? 0 : 1;
