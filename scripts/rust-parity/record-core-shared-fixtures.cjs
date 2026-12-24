#!/usr/bin/env node
'use strict';
/**
 * M1 core 共享常量 + 纯监测 JS oracle fixture 录制器（零 DB 零网络）。
 *
 * 用法：node scripts/rust-parity/record-core-shared-fixtures.cjs
 * 输出：
 *   rust/fixtures/core/fa-shared-constants.json
 *   rust/fixtures/core/fa-pure-monitors.json
 * 协议：core-pure-modules.md §13.0 / condition-evaluator.md §3.2
 *   NaN / Infinity / -Infinity / -0 -> {"$jsNumber":"..."}
 *   undefined                       -> {"$jsUndefined":true}
 *   Set                             -> {"$jsSet":[...]}（插入序）
 *   Map                             -> {"$jsMap":[[k,v],...]}（插入序）
 *   Error                           -> {"$jsThrow":{"name":"...","message":"..."}}
 * 所有 expected 均由真实 require JS 源码模块运行得出（不手写猜测）。
 *
 * 单调用 case：{ id, module, op, sourceTest, description, input, expected }
 * 真值表 case：input = { cases: [{ name, ... }] }, expected = { results: [{ name, result }] }
 * jsOnly 字段记录仅 JS 侧可观测断言（Object.isFrozen / 引用同一性 / 插入序注记 / 私有内部函数暴露方式）。
 *
 * FourMemeFactorAggregator.js 的 _detectSwingsOnArr / TREND_SWING_PCT 是模块私有符号（未导出）：
 * 本录制器在内存中用 Node Module._compile 编译「源码原文 + 两行 module.exports 附加导出」，
 * 不修改任何源文件；所有结果均来自真实源码执行。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Module = require('module');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'core');
const BASELINE_COMMIT = '093732b3';
const GENERATOR = 'scripts/rust-parity/record-core-shared-fixtures.cjs';

// ───────────────────────── 编码 / 解码 / 校验 ─────────────────────────
const JS_NUMBER_VALUES = new Set(['NaN', 'Infinity', '-Infinity', '-0']);

function encode(value, at = '$') {
  if (value === undefined) return { $jsUndefined: true };
  if (value === null) return null;
  const t = typeof value;
  if (t === 'number') {
    if (Number.isNaN(value)) return { $jsNumber: 'NaN' };
    if (value === Infinity) return { $jsNumber: 'Infinity' };
    if (value === -Infinity) return { $jsNumber: '-Infinity' };
    if (Object.is(value, -0)) return { $jsNumber: '-0' };
    return value;
  }
  if (t === 'string' || t === 'boolean') return value;
  if (t === 'function') throw new Error(`encode: 函数不可编码 (${at})`);
  if (t === 'bigint' || t === 'symbol') throw new Error(`encode: ${t} 不可编码 (${at})`);
  if (Array.isArray(value)) return value.map((v, i) => encode(v, `${at}[${i}]`));
  if (value instanceof Set) return { $jsSet: [...value].map((v, i) => encode(v, `${at}.$jsSet[${i}]`)) };
  if (value instanceof Map) {
    return { $jsMap: [...value.entries()].map(([k, v], i) => [
      encode(k, `${at}.$jsMap[${i}][0]`), encode(v, `${at}.$jsMap[${i}][1]`),
    ]) };
  }
  if (value instanceof Error) return { $jsThrow: { name: value.name || 'Error', message: String(value.message) } };
  if (t === 'object') {
    const out = {};
    for (const k of Object.keys(value)) out[k] = encode(value[k], `${at}.${k}`);
    return out;
  }
  throw new Error(`encode: 不支持的类型 ${t} (${at})`);
}

function decode(value, at = '$') {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v, i) => decode(v, `${at}[${i}]`));
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0].startsWith('$js')) {
    const k = keys[0];
    const v = value[k];
    if (k === '$jsNumber') {
      if (!JS_NUMBER_VALUES.has(v)) throw new Error(`decode: 非法 $jsNumber ${JSON.stringify(v)} (${at})`);
      if (v === 'NaN') return NaN;
      if (v === 'Infinity') return Infinity;
      if (v === '-Infinity') return -Infinity;
      return -0;
    }
    if (k === '$jsUndefined') {
      if (v !== true) throw new Error(`decode: $jsUndefined 须为 true (${at})`);
      return undefined;
    }
    if (k === '$jsSet') {
      if (!Array.isArray(v)) throw new Error(`decode: $jsSet 须为数组 (${at})`);
      return new Set(v.map((x, i) => decode(x, `${at}.$jsSet[${i}]`)));
    }
    if (k === '$jsMap') {
      if (!Array.isArray(v)) throw new Error(`decode: $jsMap 须为数组 (${at})`);
      return new Map(v.map((pair, i) => {
        if (!Array.isArray(pair) || pair.length !== 2) throw new Error(`decode: $jsMap 条目须为 [k,v] (${at}[${i}])`);
        return [decode(pair[0], `${at}.$jsMap[${i}][0]`), decode(pair[1], `${at}.$jsMap[${i}][1]`)];
      }));
    }
    if (k === '$jsThrow') throw new Error(`decode: $jsThrow 只用于期望输出 (${at})`);
    throw new Error(`decode: 未知编码键 ${k} (${at})`);
  }
  const out = {};
  for (const k of keys) out[k] = decode(value[k], `${at}.${k}`);
  return out;
}

function validateEncoded(value, at = '$') {
  if (value === null) return;
  const t = typeof value;
  if (t === 'number') {
    if (!Number.isFinite(value)) throw new Error(`validateEncoded: 裸非有限数 (${at})`);
    return;
  }
  if (t === 'string' || t === 'boolean') return;
  if (t !== 'object') throw new Error(`validateEncoded: 非法类型 ${t} (${at})`);
  if (Array.isArray(value)) { value.forEach((v, i) => validateEncoded(v, `${at}[${i}]`)); return; }
  const keys = Object.keys(value);
  if (keys.some((k) => k.startsWith('$js'))) {
    if (keys.length !== 1) throw new Error(`validateEncoded: $js 编码必须单键 (${at})`);
    const k = keys[0];
    const v = value[k];
    if (k === '$jsNumber') {
      if (!JS_NUMBER_VALUES.has(v)) throw new Error(`validateEncoded: 非法 $jsNumber ${JSON.stringify(v)} (${at})`);
      return;
    }
    if (k === '$jsUndefined') {
      if (v !== true) throw new Error(`validateEncoded: $jsUndefined 须为 true (${at})`);
      return;
    }
    if (k === '$jsSet') {
      if (!Array.isArray(v)) throw new Error(`validateEncoded: $jsSet 须为数组 (${at})`);
      v.forEach((x, i) => validateEncoded(x, `${at}.$jsSet[${i}]`));
      return;
    }
    if (k === '$jsMap') {
      if (!Array.isArray(v)) throw new Error(`validateEncoded: $jsMap 须为数组 (${at})`);
      v.forEach((pair, i) => {
        if (!Array.isArray(pair) || pair.length !== 2) throw new Error(`validateEncoded: $jsMap 条目须为 [k,v] (${at}[${i}])`);
        validateEncoded(pair[0], `${at}.$jsMap[${i}][0]`);
        validateEncoded(pair[1], `${at}.$jsMap[${i}][1]`);
      });
      return;
    }
    if (k === '$jsThrow') {
      if (!v || typeof v !== 'object') throw new Error(`validateEncoded: 非法 $jsThrow (${at})`);
      const kk = Object.keys(v).sort().join(',');
      if (kk !== 'message,name') throw new Error(`validateEncoded: $jsThrow 键须为 name,message (${at})`);
      if (typeof v.name !== 'string' || typeof v.message !== 'string') {
        throw new Error(`validateEncoded: $jsThrow name/message 须为字符串 (${at})`);
      }
      return;
    }
    throw new Error(`validateEncoded: 未知 $js 编码键 ${k} (${at})`);
  }
  for (const k of keys) validateEncoded(value[k], `${at}.${k}`);
}

function sha256(text) {
  return crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}
function fileSha256(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}
function sourceHashes(relPaths) {
  const out = {};
  for (const rel of [...new Set(relPaths)].sort()) out[rel] = fileSha256(path.join(ROOT, rel));
  return out;
}
const hasOwn = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k);

// ───────────────────────── 真实 JS 模块加载 ─────────────────────────
function req(rel) {
  return require(path.join(ROOT, rel));
}
function loadWithInternalExports(absPath, internal) {
  const src = fs.readFileSync(absPath, 'utf8');
  const suffix = '\n;' + Object.entries(internal)
    .map(([expName, localName]) => `module.exports.${expName} = ${localName};`)
    .join('\n');
  const m = new Module(absPath, module);
  m.filename = absPath;
  m.paths = Module._nodeModulePaths(path.dirname(absPath));
  m._compile(`${src}${suffix}\n`, absPath);
  return m.exports;
}

const SRC = {
  routers: 'src/trading-engine/pre-check/aggregator-routers.js',
  mmTypes: 'src/market-analysis/market-maker-types.js',
  actStage: 'src/market-analysis/act-stage.js',
  cheatGrade: 'src/market-analysis/cheat-grade.js',
  sellRouter: 'src/market-analysis/sell-point-type-router.js',
  sellGate: 'src/trading-engine/core/sell-gate-layer.js',
  strategyEngine: 'src/strategies/StrategyEngine.js',
  entryBundle: 'src/market-analysis/entry-small-sell-bundle-exit.js',
  burst: 'src/trading-engine/core/burst-cooldown-exit.js',
  holder: 'src/market-analysis/holder-concentration-factor.js',
  buyPointSnapshot: 'src/market-analysis/buy-point-snapshot.js',
  fa: 'src/services/FourMemeFactorAggregator.js',
  mmShape: 'src/market-analysis/mm-shape-monitor.js',
};

const MOD = {
  routers: req(SRC.routers),
  mmTypes: req(SRC.mmTypes),
  actStage: req(SRC.actStage),
  cheatGrade: req(SRC.cheatGrade),
  sellRouter: req(SRC.sellRouter),
  sellGate: req(SRC.sellGate),
  strategyEngine: req(SRC.strategyEngine),
  entryBundle: req(SRC.entryBundle),
  burst: req(SRC.burst),
  holder: req(SRC.holder),
  buyPointSnapshot: req(SRC.buyPointSnapshot),
  fa: req(SRC.fa),
  mmShape: req(SRC.mmShape),
};
const FA_INTERNAL = loadWithInternalExports(path.join(ROOT, SRC.fa), {
  __detectSwingsOnArr: '_detectSwingsOnArr',
  __TREND_SWING_PCT: 'TREND_SWING_PCT',
});

// ───────────────────────── case 构建辅助 ─────────────────────────
function callCapture(fn) {
  try {
    return fn();
  } catch (e) {
    return e;
  }
}
function runBatch(input, fn) {
  return {
    results: input.cases.map((c) => ({
      name: c.name,
      result: callCapture(() => fn(c)),
    })),
  };
}
function makeCase(def) {
  const rawInput = def.input === undefined ? {} : def.input;
  const encodedInput = encode(rawInput);
  const input = decode(encodedInput);
  const expectedRaw = callCapture(() => def.run(input));
  const c = {
    id: def.id,
    module: def.module,
    op: def.op,
    sourceTest: def.sourceTest,
    description: def.description,
    input: encodedInput,
    expected: encode(expectedRaw),
  };
  if (def.jsOnly !== undefined) c.jsOnly = encode(def.jsOnly);
  return c;
}
function makeFixture({ file, module, jsModule, sourcePaths, fixtures, extraHeader }) {
  return {
    schemaVersion: 1,
    file,
    module,
    jsModule,
    baselineCommit: BASELINE_COMMIT,
    nodeVersion: process.version,
    generatedBy: GENERATOR,
    sourceSha256: sourceHashes(sourcePaths),
    ...(extraHeader || {}),
    fixtures,
  };
}

// ══════════════════════════════════════════════════════════════════════
// fa-shared-constants.json
// ══════════════════════════════════════════════════════════════════════
function buildSharedConstantsCases() {
  const out = [];

  // ── aggregator-routers ──────────────────────────────────────────────
  out.push(makeCase({
    id: 'routers_constants_exact',
    module: 'aggregator-routers',
    op: 'AGGREGATOR_ROUTER_ADDRS+GMGN_ROUTER_ADDR',
    sourceTest: 'test/_test_gmgn_router_share.cjs#A1-A4/B3',
    description: '聚合路由常量全集精确值：Set 9 址按插入序、size=9、GMGN 值且为首项/在集内、全部 0x+40hex 小写',
    input: {},
    run: () => {
      const arr = Array.from(MOD.routers.AGGREGATOR_ROUTER_ADDRS);
      return {
        AGGREGATOR_ROUTER_ADDRS: arr,
        size: MOD.routers.AGGREGATOR_ROUTER_ADDRS.size,
        isSet: MOD.routers.AGGREGATOR_ROUTER_ADDRS instanceof Set,
        GMGN_ROUTER_ADDR: MOD.routers.GMGN_ROUTER_ADDR,
        gmgnIsFirst: arr[0] === MOD.routers.GMGN_ROUTER_ADDR,
        gmgnInSet: MOD.routers.AGGREGATOR_ROUTER_ADDRS.has(MOD.routers.GMGN_ROUTER_ADDR),
        allLowercaseHex42: arr.every((a) => typeof a === 'string' && /^0x[0-9a-f]{40}$/.test(a)),
      };
    },
  }));

  {
    const gmgn = MOD.routers.GMGN_ROUTER_ADDR;
    const arr = Array.from(MOD.routers.AGGREGATOR_ROUTER_ADDRS);
    const mixed = '0x' + gmgn.slice(2).toUpperCase();
    const cases = [
      { name: 'raw_lower_gmgn', kind: 'rawHas', value: gmgn },
      { name: 'raw_upper_gmgn', kind: 'rawHas', value: gmgn.toUpperCase() },
      { name: 'raw_mixed_gmgn', kind: 'rawHas', value: mixed },
      { name: 'raw_second_seed', kind: 'rawHas', value: arr[1] },
      { name: 'raw_trailing_space', kind: 'rawHas', value: `${gmgn} ` },
      { name: 'raw_empty_string', kind: 'rawHas', value: '' },
      { name: 'raw_null', kind: 'rawHas', value: null },
      { name: 'raw_undefined', kind: 'rawHas', value: undefined },
      { name: 'raw_number', kind: 'rawHas', value: 123 },
      { name: 'raw_boolean', kind: 'rawHas', value: true },
      { name: 'raw_object', kind: 'rawHas', value: {} },
      { name: 'raw_array', kind: 'rawHas', value: [] },
      { name: 'consumer_lower_mixed', kind: 'consumerLowerHas', value: mixed },
      { name: 'consumer_lower_upper', kind: 'consumerLowerHas', value: gmgn.toUpperCase() },
      { name: 'consumer_lower_second_seed', kind: 'consumerLowerHas', value: arr[1] },
      { name: 'consumer_lower_trailing_space', kind: 'consumerLowerHas', value: `${gmgn} ` },
      { name: 'consumer_lower_null', kind: 'consumerLowerHas', value: null },
      { name: 'consumer_lower_undefined', kind: 'consumerLowerHas', value: undefined },
      { name: 'consumer_lower_number', kind: 'consumerLowerHas', value: 123 },
      { name: 'consumer_lower_empty', kind: 'consumerLowerHas', value: '' },
    ];
    out.push(makeCase({
      id: 'routers_lookup_case_contract',
      module: 'aggregator-routers',
      op: 'AGGREGATOR_ROUTER_ADDRS.has+consumerLowerHas',
      sourceTest: 'test/_test_gmgn_router_share.cjs#B',
      description: 'raw Set.has 严格精确字符串（大小写/非字符串→false）；消费者口径 String(x).toLowerCase() 后查表混合/大写算命中',
      input: { cases },
      run: (inp) => runBatch(inp, (c) => (
        c.kind === 'rawHas'
          ? MOD.routers.AGGREGATOR_ROUTER_ADDRS.has(c.value)
          : MOD.routers.AGGREGATOR_ROUTER_ADDRS.has(String(c.value).toLowerCase())
      )),
    }));
  }

  out.push(makeCase({
    id: 'routers_gmgn_member',
    module: 'aggregator-routers',
    op: 'AGGREGATOR_ROUTER_ADDRS.has(GMGN_ROUTER_ADDR)',
    sourceTest: 'test/_test_gmgn_router_share.cjs#B3',
    description: 'GMGN_ROUTER_ADDR 在 9 址聚合路由集合内',
    input: { addr: MOD.routers.GMGN_ROUTER_ADDR },
    run: (inp) => MOD.routers.AGGREGATOR_ROUTER_ADDRS.has(inp.addr),
  }));

  // ── market-maker-types ──────────────────────────────────────────────
  out.push(makeCase({
    id: 'mm_types_list_order_frozen',
    module: 'market-maker-types',
    op: 'MARKET_MAKER_BUY_TYPES+MARKET_MAKER_BUY_TYPE_SET',
    sourceTest: 'test/_test_t440_sell_split_legs.cjs#A3/A4',
    description: '做市买入类型 13 项按数组顺序逐字锁定、length=13、Set 大小与顺序一致；Object.freeze 事实记 jsOnly',
    input: {},
    run: () => ({
      types: Array.from(MOD.mmTypes.MARKET_MAKER_BUY_TYPES),
      length: MOD.mmTypes.MARKET_MAKER_BUY_TYPES.length,
      setEntries: Array.from(MOD.mmTypes.MARKET_MAKER_BUY_TYPE_SET),
      setSize: MOD.mmTypes.MARKET_MAKER_BUY_TYPE_SET.size,
      setOrderEqualsArray: Array.from(MOD.mmTypes.MARKET_MAKER_BUY_TYPE_SET).join('|')
        === MOD.mmTypes.MARKET_MAKER_BUY_TYPES.join('|'),
    }),
    jsOnly: {
      typesFrozen: Object.isFrozen(MOD.mmTypes.MARKET_MAKER_BUY_TYPES),
      setFrozen: Object.isFrozen(MOD.mmTypes.MARKET_MAKER_BUY_TYPE_SET),
      setIsSet: MOD.mmTypes.MARKET_MAKER_BUY_TYPE_SET instanceof Set,
    },
  }));

  out.push(makeCase({
    id: 'mm_condition_strings_exact',
    module: 'market-maker-types',
    op: 'marketMakerBuyTypeCondition+notMarketMakerBuyTypeCondition',
    sourceTest: 'test/_test_t440_sell_split_legs.cjs#A4',
    description: '两条条件串全文逐字（13 臂 OR / 13 臂 AND，无尾随空格）',
    input: {},
    run: () => {
      const buy = MOD.mmTypes.marketMakerBuyTypeCondition();
      const not = MOD.mmTypes.notMarketMakerBuyTypeCondition();
      return {
        marketMakerBuyTypeCondition: buy,
        notMarketMakerBuyTypeCondition: not,
        buyClauseCount: buy.split(' OR ').length,
        notClauseCount: not.split(' AND ').length,
      };
    },
  }));

  {
    const types = Array.from(MOD.mmTypes.MARKET_MAKER_BUY_TYPES);
    const cases = types.map((t) => ({ name: `member_${t}`, value: t }));
    const falseCases = [
      ['removed_market_maker_low_pit', 'market_maker_low_pit'],
      ['removed_late_pit_shakeout_reclaim', 'late_pit_shakeout_reclaim'],
      ['normal', 'normal'],
      ['high_hold_retail', 'high_hold_retail'],
      ['empty_string', ''],
      ['null', null],
      ['undefined', undefined],
      ['number_123', 123],
      ['boolean_true', true],
      ['object', {}],
      ['array', []],
      ['trailing_space', 'market_maker_rhythm_pit '],
      ['uppercase', 'MARKET_MAKER_RHYTHM_PIT'],
    ];
    for (const [name, value] of falseCases) cases.push({ name, value });
    out.push(makeCase({
      id: 'mm_is_type_truth_table',
      module: 'market-maker-types',
      op: 'isMarketMakerBuyType',
      sourceTest: 'test/_test_t440_sell_split_legs.cjs#A3',
      description: 'isMarketMakerBuyType 严格 Set.has 真值表：13 个类型 true；停用/非做市/空/null/undefined/数字/对象/尾空格/大写全 false（无 String 强转）',
      input: { cases },
      run: (inp) => runBatch(inp, (c) => MOD.mmTypes.isMarketMakerBuyType(c.value)),
    }));
  }

  // ── act-stage ───────────────────────────────────────────────────────
  {
    const cases = [
      { name: '79.999999', value: 79.999999 },
      { name: '80_exact_line', value: 80 },
      { name: '80.01', value: 80.01 },
      { name: '0', value: 0 },
      { name: 'negative_zero', value: -0 },
      { name: '-1', value: -1 },
      { name: '-50', value: -50 },
      { name: '79', value: 79 },
      { name: '81', value: 81 },
      { name: 'null', value: null },
      { name: 'undefined', value: undefined },
      { name: 'string_50', value: '50' },
      { name: 'string_79.999999', value: '79.999999' },
      { name: 'empty_string', value: '' },
      { name: 'false', value: false },
      { name: 'true', value: true },
      { name: 'object', value: {} },
      { name: 'array', value: [] },
      { name: 'NaN', value: NaN },
      { name: 'Infinity', value: Infinity },
      { name: '-Infinity', value: -Infinity },
      { name: 'no_arg' },
    ];
    out.push(makeCase({
      id: 'act_stage_constants_and_cold_stage_table',
      module: 'act-stage',
      op: 'isColdStage',
      sourceTest: 'test/_test_stall_restart.cjs#L24/L104 + _test_cheat_grade.cjs',
      description: 'ACT_STAGE_HOT_MIN_ATH_VS_PCT=80 + isColdStage 真值表（有限 number 且严格 <80 才 true；null/非数/NaN/±Infinity 均 false）',
      input: { cases },
      run: (inp) => ({
        ACT_STAGE_HOT_MIN_ATH_VS_PCT: MOD.actStage.ACT_STAGE_HOT_MIN_ATH_VS_PCT,
        results: inp.cases.map((c) => ({
          name: c.name,
          result: hasOwn(c, 'value') ? MOD.actStage.isColdStage(c.value) : MOD.actStage.isColdStage(),
        })),
      }),
    }));
  }

  // ── cheat-grade ─────────────────────────────────────────────────────
  out.push(makeCase({
    id: 'cheat_level_scores_exact_table',
    module: 'cheat-grade',
    op: 'CHEAT_LEVEL_SCORES',
    sourceTest: 'test/_test_cheat_grade.cjs#L609-618',
    description: 'CHEAT_LEVEL_SCORES 五子表逐键值（grade/level/sbw/activity/dominance），键序与无 abnormal 键',
    input: {},
    run: () => {
      const s = MOD.cheatGrade.CHEAT_LEVEL_SCORES;
      return {
        CHEAT_LEVEL_SCORES: s,
        topKeys: Object.keys(s),
        subKeys: {
          grade: Object.keys(s.grade),
          level: Object.keys(s.level),
          sbw: Object.keys(s.sbw),
          activity: Object.keys(s.activity),
          dominance: Object.keys(s.dominance),
        },
        hasAbnormalTopKey: hasOwn(s, 'abnormal'),
        hasAbnormalLevelKey: hasOwn(s.level, 'abnormal'),
      };
    },
    jsOnly: { frozen: Object.isFrozen(MOD.cheatGrade.CHEAT_LEVEL_SCORES) },
  }));

  out.push(makeCase({
    id: 'cheat_grade_projection_lookup',
    module: 'cheat-grade',
    op: 'CHEAT_LEVEL_SCORES.grade_projection',
    sourceTest: 'test/_test_cheat_grade.cjs#L609-618 + FA L11912',
    description: 'FA 投影片段 `_CHEAT_LEVEL_SCORES.grade[_cg.grade] ?? null` 查表：healthy→0/unhealthy→1/cheat→2/未知/legacy abnormal/null/undefined→null',
    input: {
      cases: [
        { name: 'healthy', value: 'healthy' },
        { name: 'unhealthy', value: 'unhealthy' },
        { name: 'cheat', value: 'cheat' },
        { name: 'unknown_string', value: 'unknown' },
        { name: 'legacy_abnormal', value: 'abnormal' },
        { name: 'empty_string', value: '' },
        { name: 'null', value: null },
        { name: 'undefined', value: undefined },
        { name: 'number_123', value: 123 },
        { name: 'boolean_true', value: true },
      ],
    },
    run: (inp) => runBatch(inp, (c) => {
      const v = MOD.cheatGrade.CHEAT_LEVEL_SCORES.grade[c.value];
      return v ?? null;
    }),
  }));

  // ── sell-point-type-router 常量 ─────────────────────────────────────
  out.push(makeCase({
    id: 'sell_cap_lines_exact',
    module: 'sell-point-type-router',
    op: 'SELL_CAP_LINES+SELL_CAP_USD_PER_BNB+MEGA_CAP_FIRST_REACH_MAX_AGE_SEC',
    sourceTest: 'test/_test_sell_point_type_router.cjs#A11/A12',
    description: '市值线 5 键精确值与键序、美元换算率 745、极高市值首达票龄上限 180、SPT 版本 SPT8；frozen 事实记 jsOnly',
    input: {},
    run: () => ({
      SELL_CAP_LINES: MOD.sellRouter.SELL_CAP_LINES,
      SELL_CAP_LINES_keys: Object.keys(MOD.sellRouter.SELL_CAP_LINES),
      SELL_CAP_USD_PER_BNB: MOD.sellRouter.SELL_CAP_USD_PER_BNB,
      MEGA_CAP_FIRST_REACH_MAX_AGE_SEC: MOD.sellRouter.MEGA_CAP_FIRST_REACH_MAX_AGE_SEC,
      SELL_POINT_TYPE_VERSION: MOD.sellRouter.SELL_POINT_TYPE_VERSION,
    }),
    jsOnly: { SELL_CAP_LINES_frozen: Object.isFrozen(MOD.sellRouter.SELL_CAP_LINES) },
  }));

  {
    const specBnbs = [40, 27, 13.4, 8.1, 6, 100, 1, 5.6, 0, 0.001, 0.1, 0.67, 0.675];
    const cases = specBnbs.map((bnb, i) => ({ name: `spec_${i}_${bnb}`, bnb }));
    const extra = [
      ['edge_0.067', 0.067],
      ['edge_0.0672', 0.0672],
      ['edge_0.0001', 0.0001],
      ['edge_0.5', 0.5],
      ['edge_9.999', 9.999],
      ['edge_1000', 1000],
    ];
    for (const [name, bnb] of extra) cases.push({ name, bnb });
    out.push(makeCase({
      id: 'sell_cap_usd_note_table',
      module: 'sell-point-type-router',
      op: 'sellCapUsdNote',
      sourceTest: 'test/_test_sell_point_type_router.cjs#A13',
      description: 'sellCapUsdNote：Math.round(bnb*745/100)/10 后 `$`+JS Number::toString+`K`——13 组 spec 样例 + 6 组舍入边界',
      input: { cases },
      run: (inp) => runBatch(inp, (c) => MOD.sellRouter.sellCapUsdNote(c.bnb)),
    }));
  }

  out.push(makeCase({
    id: 'sell_policy_domain_modes_defaults_exact',
    module: 'sell-point-type-router',
    op: 'SELL_POLICY_VALUE_DOMAIN+STALL_QUIET_HOLD_*+ACTIVITY_HOLD_DEFAULTS',
    sourceTest: 'test/_test_sell_point_type_router.cjs#A10/A23/A23b',
    description: 'policy 开关维度白名单（6 键均单元素 [skip]）、断流过滤模式/缺省参数、活跃度门缺省参数；键序/同对象引用/frozen 事实',
    input: {},
    run: () => ({
      SELL_POLICY_VALUE_DOMAIN: MOD.sellRouter.SELL_POLICY_VALUE_DOMAIN,
      SELL_POLICY_VALUE_DOMAIN_keys: Object.keys(MOD.sellRouter.SELL_POLICY_VALUE_DOMAIN),
      SELL_POLICY_VALUE_DOMAIN_valueLengths: Object.fromEntries(
        Object.entries(MOD.sellRouter.SELL_POLICY_VALUE_DOMAIN).map(([k, v]) => [k, v.length])
      ),
      STALL_QUIET_HOLD_MODES: MOD.sellRouter.STALL_QUIET_HOLD_MODES,
      STALL_QUIET_HOLD_DEFAULTS: MOD.sellRouter.STALL_QUIET_HOLD_DEFAULTS,
      STALL_QUIET_HOLD_DEFAULTS_keys: Object.keys(MOD.sellRouter.STALL_QUIET_HOLD_DEFAULTS),
      ACTIVITY_HOLD_DEFAULTS: MOD.sellRouter.ACTIVITY_HOLD_DEFAULTS,
      ACTIVITY_HOLD_DEFAULTS_keys: Object.keys(MOD.sellRouter.ACTIVITY_HOLD_DEFAULTS),
      activityHoldDefaultsSameRefInSellGateLayer:
        MOD.sellGate.ACTIVITY_HOLD_DEFAULTS === MOD.sellRouter.ACTIVITY_HOLD_DEFAULTS,
      stallQuietDefaultsModeEqualsModes0:
        MOD.sellRouter.STALL_QUIET_HOLD_DEFAULTS.mode === MOD.sellRouter.STALL_QUIET_HOLD_MODES[0],
    }),
    jsOnly: {
      SELL_POLICY_VALUE_DOMAIN_frozen: Object.isFrozen(MOD.sellRouter.SELL_POLICY_VALUE_DOMAIN),
      SELL_POLICY_VALUE_DOMAIN_valueArraysFrozen: Object.fromEntries(
        Object.entries(MOD.sellRouter.SELL_POLICY_VALUE_DOMAIN).map(([k, v]) => [k, Object.isFrozen(v)])
      ),
      STALL_QUIET_HOLD_MODES_frozen: Object.isFrozen(MOD.sellRouter.STALL_QUIET_HOLD_MODES),
      STALL_QUIET_HOLD_DEFAULTS_frozen: Object.isFrozen(MOD.sellRouter.STALL_QUIET_HOLD_DEFAULTS),
      ACTIVITY_HOLD_DEFAULTS_frozen: Object.isFrozen(MOD.sellRouter.ACTIVITY_HOLD_DEFAULTS),
    },
  }));

  out.push(makeCase({
    id: 'sell_pass_gate_ids_exact_and_source',
    module: 'sell-gate-layer',
    op: 'SELL_PASS_GATE_IDS',
    sourceTest: 'test/_test_weak_zhuang_system.cjs#L225 + test/_test_sell_point_type_router.cjs#A23b',
    description: 'SELL_PASS_GATE_IDS 冻结单元素 [weak_zhuang]；来源行号/原文；StrategyEngine.normalizeSellKind 对未知 passGate 的逐字错误文案与合法通过门结果',
    input: {},
    run: () => {
      const lines = fs.readFileSync(path.join(ROOT, SRC.sellGate), 'utf8').split(/\r?\n/);
      const declIdx = lines.findIndex((l) => /const\s+SELL_PASS_GATE_IDS\s*=\s*Object\.freeze/.test(l));
      const lineText = declIdx >= 0 ? lines[declIdx].trim() : null;
      const ids = Array.from(MOD.sellGate.SELL_PASS_GATE_IDS);
      return {
        SELL_PASS_GATE_IDS: ids,
        length: ids.length,
        sourceFile: SRC.sellGate,
        sourceLine: declIdx >= 0 ? declIdx + 1 : null,
        sourceLineText: lineText,
        sourceLineMatchesLiteralDecl:
          typeof lineText === 'string' && lineText === "const SELL_PASS_GATE_IDS = Object.freeze(['weak_zhuang']);",
        normalizeSellKindUnknownPass:
          MOD.strategyEngine.normalizeSellKind({ sellKind: 'detection', passGate: 'foo' }, 'sell'),
        normalizeSellKindValidPass:
          MOD.strategyEngine.normalizeSellKind({ sellKind: 'detection', passGate: 'weak_zhuang' }, 'sell'),
      };
    },
    jsOnly: { SELL_PASS_GATE_IDS_frozen: Object.isFrozen(MOD.sellGate.SELL_PASS_GATE_IDS) },
  }));

  // ── entry-small-sell-bundle-exit ────────────────────────────────────
  out.push(makeCase({
    id: 'entry_small_sell_bundle_constants_leg_exact',
    module: 'entry-small-sell-bundle-exit',
    op: 'ENTRY_SMALL_SELL_BUNDLE+LOOSE05+EXIT_CONDITION+EXIT_SELL_LEG',
    sourceTest: 'test/_test_entry_small_sell_bundle_exit.cjs#A1/A2',
    description: '五个导出全量：事件/loose05 常量、条件全文、卖腿对象全字段（含中文 description 逐字、priority=0、maxExecutions=null）；frozen 事实记 jsOnly',
    input: {},
    run: () => ({
      ENTRY_SMALL_SELL_BUNDLE: MOD.entryBundle.ENTRY_SMALL_SELL_BUNDLE,
      ENTRY_SMALL_SELL_BUNDLE_keys: Object.keys(MOD.entryBundle.ENTRY_SMALL_SELL_BUNDLE),
      ENTRY_SMALL_SELL_BUNDLE_LOOSE05: MOD.entryBundle.ENTRY_SMALL_SELL_BUNDLE_LOOSE05,
      ENTRY_SMALL_SELL_BUNDLE_LOOSE05_keys: Object.keys(MOD.entryBundle.ENTRY_SMALL_SELL_BUNDLE_LOOSE05),
      ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION: MOD.entryBundle.ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION,
      ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG: MOD.entryBundle.ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG,
      ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG_keys: Object.keys(MOD.entryBundle.ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG),
      legConditionEqualsCondition:
        MOD.entryBundle.ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG.condition
        === MOD.entryBundle.ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION,
    }),
    jsOnly: {
      ENTRY_SMALL_SELL_BUNDLE_frozen: Object.isFrozen(MOD.entryBundle.ENTRY_SMALL_SELL_BUNDLE),
      ENTRY_SMALL_SELL_BUNDLE_LOOSE05_frozen: Object.isFrozen(MOD.entryBundle.ENTRY_SMALL_SELL_BUNDLE_LOOSE05),
      ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG_frozen:
        Object.isFrozen(MOD.entryBundle.ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG),
    },
  }));

  {
    const cond = MOD.entryBundle.ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION;
    const cases = [
      { name: 'leg_condition', condText: cond },
      { name: 'factor_with_operator', condText: 'secSinceEntrySmallSellBundle <= 30' },
      { name: 'factor_embedded', condText: 'x secSinceEntrySmallSellBundle_y' },
      { name: 'factor_suffix_no_boundary', condText: 'secSinceEntrySmallSellBundleX' },
      { name: 'factor_only', condText: 'secSinceEntrySmallSellBundle' },
      { name: 'other_condition', condText: 'profitPercent <= -30' },
      { name: 'empty_string', condText: '' },
      { name: 'null', condText: null },
      { name: 'undefined', condText: undefined },
      { name: 'number_123', condText: 123 },
      { name: 'object', condText: {} },
      { name: 'boolean_true', condText: true },
      { name: 'array', condText: ['secSinceEntrySmallSellBundle'] },
    ];
    out.push(makeCase({
      id: 'entry_small_sell_bundle_signature_fn_table',
      module: 'entry-small-sell-bundle-exit',
      op: 'isEntrySmallSellBundleExitCondition',
      sourceTest: 'test/_test_entry_small_sell_bundle_exit.cjs#A2',
      description: 'isEntrySmallSellBundleExitCondition：仅 string 且 includes 签名因子→true（宽松子串，无词边界；null/undefined/非字符串→false）',
      input: { cases },
      run: (inp) => runBatch(inp, (c) => MOD.entryBundle.isEntrySmallSellBundleExitCondition(c.condText)),
    }));
  }

  // ── burst-cooldown-exit 常量 ────────────────────────────────────────
  out.push(makeCase({
    id: 'burst_cooldown_constants_exact',
    module: 'burst-cooldown-exit',
    op: 'BURST_COOLDOWN_DEFAULTS+BURST_CREW_*',
    sourceTest: 'test/_test_burst_cooldown_exit.cjs#L233-239',
    description: 'burst 承接冷盘默认线值（15/0.1/8/30/0.05，键序固定）与波窗/环上限常量 60000/5000/5000/2000；frozen 事实记 jsOnly',
    input: {},
    run: () => ({
      BURST_COOLDOWN_DEFAULTS: MOD.burst.BURST_COOLDOWN_DEFAULTS,
      BURST_COOLDOWN_DEFAULTS_keys: Object.keys(MOD.burst.BURST_COOLDOWN_DEFAULTS),
      BURST_CREW_LOOKBACK_MS: MOD.burst.BURST_CREW_LOOKBACK_MS,
      BURST_CREW_WIN_MS: MOD.burst.BURST_CREW_WIN_MS,
      BURST_CREW_END_GRACE_MS: MOD.burst.BURST_CREW_END_GRACE_MS,
      BURST_CREW_RING_MAX: MOD.burst.BURST_CREW_RING_MAX,
    }),
    jsOnly: { BURST_COOLDOWN_DEFAULTS_frozen: Object.isFrozen(MOD.burst.BURST_COOLDOWN_DEFAULTS) },
  }));

  // ── holder-concentration-factor（spec §10/§12 引用面，T4h 归属） ──────
  out.push(makeCase({
    id: 'holder_concentration_constants_exact',
    module: 'holder-concentration-factor',
    op: 'constants',
    sourceTest: 'test/_test_holder_concentration_factor.cjs#E4',
    description: 'holder_concentration 观察因子全部导出常量（12 number + LEVEL_BUCKETS 四桶序）',
    input: {},
    run: () => {
      const constants = {};
      const exportNames = Object.keys(MOD.holder);
      for (const k of exportNames) {
        if (k !== 'judgeHolderConcentration') constants[k] = MOD.holder[k];
      }
      return { exportNames, constants };
    },
    jsOnly: { LEVEL_BUCKETS_frozen: Object.isFrozen(MOD.holder.LEVEL_BUCKETS) },
  }));

  {
    const A = (o) => ({
      posHolderCount: 20, top1HoldCircPct: 20, top1Top2HoldCircPct: 30, top3HoldCircPct: 40,
      sameBlockHoldCircPct: null, equalBandHoldCircPct: null, buyerWalletCount: 25,
      ...(o || {}),
    });
    const cases = [
      { name: 'A1_top1_46', a: A({ top1HoldCircPct: 46 }), vsLaunchPct: 60 },
      { name: 'A2_top2_56', a: A({ top1Top2HoldCircPct: 56 }), vsLaunchPct: 60 },
      { name: 'A3_top3_71', a: A({ top3HoldCircPct: 71 }), vsLaunchPct: 60 },
      { name: 'A4_exact_lines_45_55_70', a: A({ top1HoldCircPct: 45, top1Top2HoldCircPct: 55, top3HoldCircPct: 70 }), vsLaunchPct: 60 },
      { name: 'A5_default_weak', a: A(), vsLaunchPct: 60 },
      { name: 'A6_scattered', a: A({ top1HoldCircPct: 8, top1Top2HoldCircPct: 15 }), vsLaunchPct: 60 },
      { name: 'A7_top1_null_top2_60', a: A({ top1HoldCircPct: null, top1Top2HoldCircPct: 60 }), vsLaunchPct: 60 },
      { name: 'A8_weak_top1_exact_15', a: A({ top1HoldCircPct: 15, top1Top2HoldCircPct: 25, top3HoldCircPct: 35 }), vsLaunchPct: 60 },
      { name: 'A9_weak_top2_exact_35', a: A({ top1HoldCircPct: 10, top1Top2HoldCircPct: 35, top3HoldCircPct: 40 }), vsLaunchPct: 60 },
      { name: 'B1_cluster_sameblock_55', a: A({ posHolderCount: 7, top1HoldCircPct: 50, sameBlockHoldCircPct: 55 }), vsLaunchPct: 60 },
      { name: 'B2_cluster_equalband_60', a: A({ posHolderCount: 7, top1HoldCircPct: 50, equalBandHoldCircPct: 60 }), vsLaunchPct: 60 },
      { name: 'B3_unsupported', a: A({ posHolderCount: 7, top1HoldCircPct: 50 }), vsLaunchPct: 60 },
      { name: 'B4_cluster_null_keys', a: A({ posHolderCount: 7, top1HoldCircPct: 50, sameBlockHoldCircPct: null, equalBandHoldCircPct: null }), vsLaunchPct: 60 },
      { name: 'B5_cluster_exact_50', a: A({ posHolderCount: 6, top1HoldCircPct: 50, sameBlockHoldCircPct: 50 }), vsLaunchPct: 60 },
      { name: 'C1_solo_control', a: A({ posHolderCount: 2, top1HoldCircPct: 95, top1Top2HoldCircPct: null, top3HoldCircPct: null, buyerWalletCount: 12 }), vsLaunchPct: 60 },
      { name: 'C2_small_pool_buyers_5', a: A({ posHolderCount: 3, top1HoldCircPct: 95, buyerWalletCount: 5 }), vsLaunchPct: 60 },
      { name: 'C3_small_pool_top1_50', a: A({ posHolderCount: 3, top1HoldCircPct: 50, buyerWalletCount: 30 }), vsLaunchPct: 60 },
      { name: 'C4_small_pool_weak', a: A({ posHolderCount: 3, top1HoldCircPct: 20 }), vsLaunchPct: 60 },
      { name: 'C5_solo_top1_exact_90_not_solo', a: A({ posHolderCount: 2, top1HoldCircPct: 90, top1Top2HoldCircPct: null, top3HoldCircPct: null, buyerWalletCount: 12 }), vsLaunchPct: 60 },
      { name: 'C6_solo_buyers_exact_10', a: A({ posHolderCount: 2, top1HoldCircPct: 91, top1Top2HoldCircPct: null, top3HoldCircPct: null, buyerWalletCount: 10 }), vsLaunchPct: 60 },
      { name: 'D1_price_exempt_8', a: A({ top1HoldCircPct: 46 }), vsLaunchPct: 8 },
      { name: 'D2_price_exempt_negative_5', a: A({ top1HoldCircPct: 46 }), vsLaunchPct: -5 },
      { name: 'D3_price_exempt_exact_10', a: A({ top1HoldCircPct: 46 }), vsLaunchPct: 10 },
      { name: 'D4_no_exempt_10.5', a: A({ top1HoldCircPct: 46 }), vsLaunchPct: 10.5 },
      { name: 'D5_no_exempt_null_vsLaunch', a: A({ top1HoldCircPct: 46 }), vsLaunchPct: null },
      { name: 'D6_no_exempt_missing_vsLaunch', a: A({ top1HoldCircPct: 46 }) },
      { name: 'D7_exempt_only_level3', a: A({ top1HoldCircPct: 50, posHolderCount: 7 }), vsLaunchPct: 5 },
      { name: 'E1_empty_all_missing', a: {}, vsLaunchPct: null },
      { name: 'E2_posHolderCount_null', a: A({ posHolderCount: null }), vsLaunchPct: 60 },
      { name: 'E3_a_null', a: null, vsLaunchPct: 60 },
      { name: 'E4_nonfinite_nan', a: A({ top1HoldCircPct: NaN }), vsLaunchPct: NaN },
    ];
    out.push(makeCase({
      id: 'holder_concentration_judge_table',
      module: 'holder-concentration-factor',
      op: 'judgeHolderConcentration',
      sourceTest: 'test/_test_holder_concentration_factor.cjs#A1-E4',
      description: 'judgeHolderConcentration 分层/佐证/一人控盘/价格豁免/null 容缺全分支输出 {level,bucket,branch,trace} 逐键',
      input: { cases },
      run: (inp) => runBatch(inp, (c) => MOD.holder.judgeHolderConcentration(c.a, c.vsLaunchPct)),
    }));
  }

  // ── 冻结事实汇总（spec §2.2；JS 可观测事实，Rust 侧对应 const/不可变） ─┐
  out.push(makeCase({
    id: 'frozen_flags_summary',
    module: 'all-shared-constants',
    op: 'Object.isFrozen',
    sourceTest: 'spec §2.2',
    description: '共享常量冻结事实汇总：Object.freeze 的数组/对象常量 true；AGGREGATOR_ROUTER_ADDRS(Set)/MARKET_MAKER_BUY_TYPE_SET(Set)/SELL_POLICY_VALUE_DOMAIN 及值数组/CHEAT_LEVEL_SCORES/LEVEL_BUCKETS 按实测冻结位记录',
    input: {},
    run: () => ({
      AGGREGATOR_ROUTER_ADDRS_frozen: Object.isFrozen(MOD.routers.AGGREGATOR_ROUTER_ADDRS),
      MARKET_MAKER_BUY_TYPES_frozen: Object.isFrozen(MOD.mmTypes.MARKET_MAKER_BUY_TYPES),
      MARKET_MAKER_BUY_TYPE_SET_frozen: Object.isFrozen(MOD.mmTypes.MARKET_MAKER_BUY_TYPE_SET),
      CHEAT_LEVEL_SCORES_frozen: Object.isFrozen(MOD.cheatGrade.CHEAT_LEVEL_SCORES),
      SELL_CAP_LINES_frozen: Object.isFrozen(MOD.sellRouter.SELL_CAP_LINES),
      SELL_POLICY_VALUE_DOMAIN_frozen: Object.isFrozen(MOD.sellRouter.SELL_POLICY_VALUE_DOMAIN),
      SELL_POLICY_VALUE_DOMAIN_valueArraysFrozen: Object.fromEntries(
        Object.entries(MOD.sellRouter.SELL_POLICY_VALUE_DOMAIN).map(([k, v]) => [k, Object.isFrozen(v)])
      ),
      STALL_QUIET_HOLD_MODES_frozen: Object.isFrozen(MOD.sellRouter.STALL_QUIET_HOLD_MODES),
      STALL_QUIET_HOLD_DEFAULTS_frozen: Object.isFrozen(MOD.sellRouter.STALL_QUIET_HOLD_DEFAULTS),
      ACTIVITY_HOLD_DEFAULTS_frozen: Object.isFrozen(MOD.sellRouter.ACTIVITY_HOLD_DEFAULTS),
      SELL_PASS_GATE_IDS_frozen: Object.isFrozen(MOD.sellGate.SELL_PASS_GATE_IDS),
      ENTRY_SMALL_SELL_BUNDLE_frozen: Object.isFrozen(MOD.entryBundle.ENTRY_SMALL_SELL_BUNDLE),
      ENTRY_SMALL_SELL_BUNDLE_LOOSE05_frozen: Object.isFrozen(MOD.entryBundle.ENTRY_SMALL_SELL_BUNDLE_LOOSE05),
      ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG_frozen:
        Object.isFrozen(MOD.entryBundle.ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG),
      BURST_COOLDOWN_DEFAULTS_frozen: Object.isFrozen(MOD.burst.BURST_COOLDOWN_DEFAULTS),
      LEVEL_BUCKETS_frozen: Object.isFrozen(MOD.holder.LEVEL_BUCKETS),
    }),
  }));

  return makeFixture({
    file: 'fa-shared-constants.json',
    module: 'richer-core::fa_shared_constants',
    jsModule: [
      SRC.routers,
      SRC.mmTypes,
      SRC.actStage,
      SRC.cheatGrade,
      SRC.sellRouter,
      SRC.sellGate,
      SRC.entryBundle,
      SRC.burst,
      SRC.holder,
    ],
    sourcePaths: [
      SRC.routers, SRC.mmTypes, SRC.actStage, SRC.cheatGrade, SRC.sellRouter,
      SRC.sellGate, SRC.strategyEngine, SRC.entryBundle, SRC.burst, SRC.holder,
    ],
    fixtures: out,
    extraHeader: {
      consumerEvidence: {
        'src/strategies/StrategyEngine.js': 'normalizeSellKind 错误文案插值 SELL_PASS_GATE_IDS.join(\'/\')（fixture sell_pass_gate_ids_exact_and_source）',
      },
    },
  });
}

// ══════════════════════════════════════════════════════════════════════
// fa-pure-monitors.json
// ══════════════════════════════════════════════════════════════════════
const T0 = 1700000000000;

function burstRows(arr) {
  return arr.map(([dms, side, w, bnb]) => ({ ms: T0 + dms, side, w, bnb }));
}
const BR = (dms, w, bnb) => [dms, 'buy', w, bnb];
const SR = (dms, w, bnb) => [dms, 'sell', w, bnb];
const cfgDefaults = () => ({ ...MOD.burst.BURST_COOLDOWN_DEFAULTS });
const armDefault = (extra) => ({ t0Ms: T0, ownWallets: new Set(), ...(extra || {}) });
const armNoOwn = (extra) => ({ t0Ms: T0, ...(extra || {}) });

function mkEvalView(o) {
  return {
    t0Ms: T0,
    crewSize: 7,
    crewBnb: 0.9,
    w1Bnb: 0,
    w2Bnb: 0,
    w2SoFarBnb: 0,
    lastAbs1Ms: null,
    lastAbs2Ms: null,
    ...(o || {}),
  };
}

function buildPureMonitorCases() {
  const out = [];

  // ══════════════════════ 1. burst-cooldown-exit ══════════════════════
  out.push(makeCase({
    id: 'burst_locate_crew_empty_and_bounds',
    module: 'burst-cooldown-exit',
    op: 'locateBurstCrew',
    sourceTest: 'test/_test_burst_cooldown_exit.cjs#1',
    description: 'locateBurstCrew 空输入/窗口边界：ring null/undefined/[]→null；lo=t0-60000 含、t0-60001 排除；hi=t0+5000 含、t0+5001 排除；恰好 5000ms 窗含端点',
    input: {
      cases: [
        { name: 'ring_null', ring: null, t0Ms: T0 },
        { name: 'ring_undefined', ring: undefined, t0Ms: T0 },
        { name: 'ring_empty', ring: [], t0Ms: T0 },
        { name: 'only_before_lo_60001', ring: burstRows([BR(-60001, 'a', 0.1)]), t0Ms: T0 },
        { name: 'only_at_lo_60000', ring: burstRows([BR(-60000, 'a', 0.1)]), t0Ms: T0 },
        { name: 'lo_60001_and_hi_5000', ring: burstRows([BR(-60001, 'a', 0.1), BR(5000, 'b', 0.1)]), t0Ms: T0 },
        { name: 'lo_60001_and_after_hi_5001', ring: burstRows([BR(-60001, 'a', 0.1), BR(5001, 'b', 0.1)]), t0Ms: T0 },
        { name: 'only_at_hi_5000', ring: burstRows([BR(5000, 'a', 0.1)]), t0Ms: T0 },
        { name: 'only_after_hi_5001', ring: burstRows([BR(5001, 'a', 0.1)]), t0Ms: T0 },
        { name: 'lo_and_hi_tie_later_end', ring: burstRows([BR(-60000, 'a', 0.1), BR(5000, 'b', 0.1)]), t0Ms: T0 },
        {
          name: 'window_exact_5000_inclusive',
          ring: burstRows([BR(-20000, 'a', 0.3), BR(-15000, 'b', 0.3), SR(-14999, 'd', 0.1)]),
          t0Ms: T0,
        },
        {
          name: 'window_exact_5001_excluded',
          ring: burstRows([BR(-20000, 'a', 0.3), BR(-14999, 'b', 0.3), BR(-14999, 'c', 0.3)]),
          t0Ms: T0,
        },
      ],
    },
    run: (inp) => runBatch(inp, (c) => MOD.burst.locateBurstCrew(c.ring, c.t0Ms)),
  }));

  {
    const ring577c = burstRows([
      SR(-90000, 'w_early', 0.288), BR(-90000, 'w_first', 0.3),
      BR(-1000, 'w_c1', 0.1485), BR(-1000, 'w_c2', 0.1485),
      BR(-500, 'w_b1', 0.10), BR(-500, 'w_b2', 0.15), BR(-500, 'w_b3', 0.0594), BR(-500, 'w_b4', 0.13),
      BR(1000, 'w_top', 0.177),
      SR(4000, 'w_top', 0.17), BR(5000, 'w_late', 0.069),
    ]);
    const ring583a = burstRows([
      BR(-2000, 'w_p1', 0.55), BR(-1000, 'w_p2', 0.22),
      BR(500, 'w_p3', 0.30), BR(1500, 'w_p4', 0.28), BR(2000, 'w_p2', 0.22),
      SR(30000, 'w_dump', 0.5),
    ]);
    const singleAfterFire = burstRows([BR(1000, 'w_a', 0.01)]);
    out.push(makeCase({
      id: 'burst_locate_crew_basic_577c',
      module: 'burst-cooldown-exit',
      op: 'locateBurstCrew',
      sourceTest: 'test/_test_burst_cooldown_exit.cjs#1',
      description: '577c 波尾成员（fire+1s）入 crew、60s 外首买不入；583a fire 在波中段后半段续买全入 crew；fire+1s 单行成窗',
      input: {
        cases: [
          { name: '577c_wave_tail_member', ring: ring577c, t0Ms: T0 },
          { name: '583a_mid_fire_wave', ring: ring583a, t0Ms: T0 },
          { name: 'fire_plus_1s_single_row', ring: singleAfterFire, t0Ms: T0 },
        ],
      },
      run: (inp) => runBatch(inp, (c) => MOD.burst.locateBurstCrew(c.ring, c.t0Ms)),
    }));

    // 0x4509 tiebreak fixture ring (shared with follow-up view/eval case)
    const ring4509 = burstRows([
      SR(-47000, 'w_old1', 0.1185), SR(-47000, 'w_old2', 0.1321),
      BR(-42000, 'w_old1', 0.0494), BR(-42000, 'w_old2', 0.0494),
      BR(-38000, 'w_old1', 0.0247), BR(-38000, 'w_old2', 0.0247),
      BR(-1000, 'w_c1', 0.0988), BR(-1000, 'w_c2', 0.0989),
      BR(0, 'w_c3', 0.1292), BR(0, 'w_c4', 0.0890),
    ]);
    out.push(makeCase({
      id: 'burst_locate_crew_tiebreak_0x4509',
      module: 'burst-cooldown-exit',
      op: 'locateBurstCrew',
      sourceTest: 'test/_test_burst_cooldown_exit.cjs#T199c-0x4509',
      description: 'T199c 平手破除（0x4509 案）：贴 fire 真波 4 户 0.4159B 胜 13s 前旧回补簇（含恰 5s 边界卖单）',
      input: { ring: ring4509, t0Ms: T0 },
      run: (inp) => MOD.burst.locateBurstCrew(inp.ring, inp.t0Ms),
    }));
    out.push(makeCase({
      id: 'burst_tiebreak_0x4509_view_eval',
      module: 'burst-cooldown-exit',
      op: 'buildBurstCooldownView+evaluateBurstCooldown',
      sourceTest: 'test/_test_burst_cooldown_exit.cjs#T199c-0x4509',
      description: '0x4509 案后续：build view w1=0（波内续买全被 crew 剔除）；t0+15000 evaluate → sell/w1',
      input: {
        ring: ring4509,
        arm: armDefault(),
        cfg: cfgDefaults(),
        nowMs: T0 + 15000,
      },
      run: (inp) => {
        const view = MOD.burst.buildBurstCooldownView(inp.ring, inp.arm, inp.cfg);
        const evaluate = MOD.burst.evaluateBurstCooldown(view, inp.nowMs, inp.cfg);
        return { view, evaluate };
      },
    }));

    const ringBuyPower = burstRows([
      BR(-40000, 'w_a', 0.125), BR(-40000, 'w_b', 0.125),
      BR(-36000, 'w_a', 0.125), BR(-36000, 'w_b', 0.125),
      BR(-1000, 'w_c', 0.074), BR(-1000, 'w_d', 0.074),
      BR(0, 'w_c', 0.074), BR(0, 'w_d', 0.074),
    ]);
    out.push(makeCase({
      id: 'burst_locate_crew_tiebreak_buy_power',
      module: 'burst-cooldown-exit',
      op: 'locateBurstCrew',
      sourceTest: 'test/_test_burst_cooldown_exit.cjs#T199c-buy-power',
      description: 'T199c 买力第一序：n 平（4 vs 4），旧窗买力 0.5B > 贴 fire 窗 0.296B → 旧窗 {a,b} 胜',
      input: { ring: ringBuyPower, t0Ms: T0 },
      run: (inp) => MOD.burst.locateBurstCrew(inp.ring, inp.t0Ms),
    }));

    const ringLaterEnd = burstRows([
      BR(-50000, 'w_x1', 0.1), BR(-50000, 'w_x2', 0.1),
      BR(-46000, 'w_x1', 0.1), BR(-46000, 'w_x2', 0.1),
      BR(-1000, 'w_y1', 0.1), BR(-1000, 'w_y2', 0.1),
      BR(0, 'w_y1', 0.1), BR(0, 'w_y2', 0.1),
    ]);
    out.push(makeCase({
      id: 'burst_locate_crew_tiebreak_later_end',
      module: 'burst-cooldown-exit',
      op: 'locateBurstCrew',
      sourceTest: 'test/_test_burst_cooldown_exit.cjs#T199c-later-end',
      description: 'T199c 等买力兜底：n 与 buyBnb 全平（0.4 vs 0.4）→ 窗末更晚（贴 fire）的 {y1,y2} 胜',
      input: { ring: ringLaterEnd, t0Ms: T0 },
      run: (inp) => MOD.burst.locateBurstCrew(inp.ring, inp.t0Ms),
    }));

    const ringSellCluster = burstRows([
      SR(-40000, 'w_dump1', 0.3), SR(-40000, 'w_dump2', 0.3),
      SR(-36000, 'w_dump1', 0.2), SR(-36000, 'w_dump2', 0.2),
      BR(-1000, 'w_b1', 0.15), BR(-1000, 'w_b2', 0.15),
      BR(0, 'w_b3', 0.15), BR(0, 'w_b4', 0.15),
    ]);
    out.push(makeCase({
      id: 'burst_locate_crew_sell_cluster',
      module: 'burst-cooldown-exit',
      op: 'locateBurstCrew',
      sourceTest: 'test/_test_burst_cooldown_exit.cjs#T199c-sell-cluster',
      description: 'T199c 卖单簇不产空 crew：前卖簇 0 买力 vs 后买簇 0.6B 同密度 → 买簇 {b1..b4} 胜，不含 dump 钱包',
      input: { ring: ringSellCluster, t0Ms: T0 },
      run: (inp) => MOD.burst.locateBurstCrew(inp.ring, inp.t0Ms),
    }));
  }

  out.push(makeCase({
    id: 'burst_build_view_buckets_exclusions',
    module: 'burst-cooldown-exit',
    op: 'buildBurstCooldownView',
    sourceTest: 'test/_test_burst_cooldown_exit.cjs#2',
    description: 'crew 续买/own 自买/null wallet 三重排除 + w1/w2 分桶 + lastAbs1/lastAbs2 时刻（w1=0.18 / w2=0.07 / lastAbs 12s,20s / crewSize=2）',
    input: {
      ring: burstRows([
        BR(-1000, 'crew_a', 0.5),
        BR(2000, 'crew_a', 0.2),
        BR(3000, 'own_me', 0.25),
        BR(4000, null, 0.3),
        BR(10000, 'absorb1', 0.12),
        BR(12000, 'absorb1', 0.06),
        BR(20000, 'absorb2', 0.07),
      ]),
      arm: armDefault({ ownWallets: new Set(['own_me']) }),
      cfg: cfgDefaults(),
    },
    run: (inp) => MOD.burst.buildBurstCooldownView(inp.ring, inp.arm, inp.cfg),
  }));

  {
    const mkRm = (name, ring, arm, cfg) => ({ name, ring, arm, cfg });
    const cases = [
      mkRm('composite_spec', burstRows([
        BR(-1000, 'crew', 0.5),
        BR(0, 'new0', 0.01),
        BR(14999, 'a', 0.1),
        BR(15000, 'b', 0.2),
        BR(29999, 'c', 0.3),
        BR(30000, 'd', 0.4),
      ]), armDefault(), cfgDefaults()),
      mkRm('window_boundaries_t0_c1_c2', burstRows([
        BR(-30000, 'crew1', 0.1), BR(-30000, 'crew2', 0.1), BR(-30000, 'crew3', 0.1),
        BR(0, 'edge_t0', 0.01),
        BR(15000, 'edge_t0_c1', 0.02),
        BR(29999, 'edge_before_c2', 0.005),
        BR(30000, 'edge_t0_c2', 0.04),
      ]), armDefault(), cfgDefaults()),
      mkRm('rounding_01_plus_02', burstRows([
        BR(6000, 'a', 0.1), BR(7000, 'b', 0.2),
      ]), armDefault(), cfgDefaults()),
      mkRm('rounding_0.12345', burstRows([BR(6000, 'a', 0.12345)]), armDefault(), cfgDefaults()),
      mkRm('rounding_0.00005', burstRows([BR(6000, 'a', 0.00005)]), armDefault(), cfgDefaults()),
      mkRm('rounding_0.00015', burstRows([BR(6000, 'a', 0.00015)]), armDefault(), cfgDefaults()),
      mkRm('rounding_1e-7', burstRows([BR(6000, 'a', 1e-7)]), armDefault(), cfgDefaults()),
      mkRm('rounding_0.000049', burstRows([BR(6000, 'a', 0.000049)]), armDefault(), cfgDefaults()),
    ];
    out.push(makeCase({
      id: 'burst_build_view_boundaries_and_rounding',
      module: 'burst-cooldown-exit',
      op: 'buildBurstCooldownView',
      sourceTest: 'spec §3.3 + test/_test_burst_cooldown_exit.cjs',
      description: '复合样例/边界（t0 入 w1、t0+c1 入 w2、t0+c2 出界）/`+(x.toFixed(4))` 舍入实证（0.1+0.2→0.3、0.12345→0.1235、0.00005→0.0001、0.00015→0.0001、1e-7→0）',
      input: { cases },
      run: (inp) => runBatch(inp, (c) => MOD.burst.buildBurstCooldownView(c.ring, c.arm, c.cfg)),
    }));
  }

  {
    const cases = [
      {
        name: 'cfg_check1sec_zero_check2sec_zero_fallback',
        ring: burstRows([BR(10000, 'a', 0.1), BR(20000, 'b', 0.2)]),
        arm: armDefault(),
        cfg: { ...MOD.burst.BURST_COOLDOWN_DEFAULTS, check1Sec: 0, check2Sec: 0 },
      },
      { name: 'ring_null', ring: null, arm: armDefault(), cfg: cfgDefaults() },
      { name: 'ring_undefined', ring: undefined, arm: armDefault(), cfg: cfgDefaults() },
      {
        name: 'ownWallets_missing',
        ring: burstRows([BR(6000, 'a', 0.1)]),
        arm: armNoOwn(),
        cfg: cfgDefaults(),
      },
      {
        name: 'ownWallets_explicit_empty',
        ring: burstRows([BR(6000, 'a', 0.1)]),
        arm: armDefault(),
        cfg: cfgDefaults(),
      },
      {
        name: 'ownWallets_null',
        ring: burstRows([BR(6000, 'a', 0.1)]),
        arm: { t0Ms: T0, ownWallets: null },
        cfg: cfgDefaults(),
      },
      {
        name: 'zero_absolute_ms_lastabs_quirk',
        ring: [
          { ms: -30000, side: 'buy', w: 'c1', bnb: 0.1 },
          { ms: -30000, side: 'buy', w: 'c2', bnb: 0.1 },
          { ms: -30000, side: 'buy', w: 'c3', bnb: 0.1 },
          { ms: 0, side: 'buy', w: 'x', bnb: 0.05 },
        ],
        arm: { t0Ms: 0, ownWallets: new Set() },
        cfg: cfgDefaults(),
      },
      {
        name: 'negative_absolute_ms_lastabs_quirk',
        ring: [
          { ms: -35000, side: 'buy', w: 'c1', bnb: 0.1 },
          { ms: -35000, side: 'buy', w: 'c2', bnb: 0.1 },
          { ms: -35000, side: 'buy', w: 'c3', bnb: 0.1 },
          { ms: -5000, side: 'buy', w: 'x', bnb: 0.05 },
        ],
        arm: { t0Ms: -5000, ownWallets: new Set() },
        cfg: cfgDefaults(),
      },
    ];
    out.push(makeCase({
      id: 'burst_build_view_falsy_cfg_and_null_ring',
      module: 'burst-cooldown-exit',
      op: 'buildBurstCooldownView',
      sourceTest: 'spec §3.3 quirk + test/_test_burst_cooldown_exit.cjs#2',
      description: 'check1Sec/check2Sec=0 经 `||` 回落 15/30；ring null/undefined 全零视图；ownWallets 缺失/null 等价空集；lastAbs 对 ms<=0 不设（`(lastAbs||0)` quirk）',
      input: { cases },
      run: (inp) => runBatch(inp, (c) => MOD.burst.buildBurstCooldownView(c.ring, c.arm, c.cfg)),
    }));
  }

  {
    const mk = (d, w, b) => ({ ms: T0 + d, side: 'buy', w, bnb: b });
    const ordered = [mk(-1000, 'crew', 0.5), mk(5000, 'a1', 0.1), mk(16000, 'a2', 0.2)];
    const shuffled = [mk(16000, 'a2', 0.2), mk(-1000, 'crew', 0.5), mk(5000, 'a1', 0.1)];
    out.push(makeCase({
      id: 'burst_build_view_unordered_ring',
      module: 'burst-cooldown-exit',
      op: 'buildBurstCooldownView',
      sourceTest: 'test/_test_burst_cooldown_exit.cjs#2-defer',
      description: 'defer 乱序容忍：有序 vs 乱序同组行 → 承接分桶与 lastAbs 逐位相同',
      input: {
        cases: [
          { name: 'ordered', ring: ordered, arm: armDefault(), cfg: cfgDefaults() },
          { name: 'shuffled', ring: shuffled, arm: armDefault(), cfg: cfgDefaults() },
        ],
      },
      run: (inp) => runBatch(inp, (c) => MOD.burst.buildBurstCooldownView(c.ring, c.arm, c.cfg)),
      jsOnly: {
        note: 'locateBurstCrew 不排序（滑动窗假设 ms 非递减）；build view 的分桶/lastAbs 顺序无关。本组 crew 仅单钱包，crewSet 插入序未作额外断言',
      },
    }));
  }

  {
    const cases = [
      { name: 'elapsed_14000_null', view: mkEvalView({ w1Bnb: 0 }), nowMs: T0 + 14000, cfg: cfgDefaults() },
      { name: 'w1_exact_x1_immune_15000', view: mkEvalView({ w1Bnb: 0.1, w2Bnb: 0, w2SoFarBnb: 0, lastAbs2Ms: null }), nowMs: T0 + 15000, cfg: cfgDefaults() },
      { name: 'w1_just_below_0999_sell_w1', view: mkEvalView({ w1Bnb: 0.0999, lastAbs2Ms: null }), nowMs: T0 + 15000, cfg: cfgDefaults() },
      { name: 'w1_priority_over_w2_25s', view: mkEvalView({ w1Bnb: 0.05, w2Bnb: 0.05, w2SoFarBnb: 0.05, lastAbs2Ms: T0 + 19000 }), nowMs: T0 + 25000, cfg: cfgDefaults() },
      { name: 'w1_priority_over_w2_final_30s', view: mkEvalView({ w1Bnb: 0.05, w2Bnb: 0.01, w2SoFarBnb: 0.01, lastAbs2Ms: T0 + 20000 }), nowMs: T0 + 30000, cfg: cfgDefaults() },
      { name: 'w1_late_scan_20s', view: mkEvalView({ w1Bnb: 0.03, w2Bnb: 0, w2SoFarBnb: 0, lastAbs2Ms: null }), nowMs: T0 + 20000, cfg: cfgDefaults() },
      { name: '583a_w1_zero_w2_zero_15000', view: mkEvalView({ crewSize: 8, crewBnb: 1.34, w1Bnb: 0, w2Bnb: 0, w2SoFarBnb: 0, lastAbs1Ms: null, lastAbs2Ms: null }), nowMs: T0 + 15000, cfg: cfgDefaults() },
      { name: 'w2_final_0499_30000', view: mkEvalView({ w1Bnb: 0.15, w2Bnb: 0.0499, w2SoFarBnb: 0.0499, lastAbs2Ms: T0 + 20000 }), nowMs: T0 + 30000, cfg: cfgDefaults() },
      { name: 'release_exact_x2_005_30000', view: mkEvalView({ w1Bnb: 0.15, w2Bnb: 0.05, w2SoFarBnb: 0.05, lastAbs2Ms: T0 + 20000 }), nowMs: T0 + 30000, cfg: cfgDefaults() },
      { name: 'release_c97a_30000', view: mkEvalView({ crewSize: 5, crewBnb: 0.8, w1Bnb: 0.17, w2Bnb: 0.098, w2SoFarBnb: 0.098, lastAbs1Ms: T0 + 3000, lastAbs2Ms: T0 + 19000 }), nowMs: T0 + 30000, cfg: cfgDefaults() },
      { name: 'w1_above_no_action_at_15000', view: mkEvalView({ crewSize: 5, crewBnb: 0.8, w1Bnb: 0.17, w2Bnb: 0.098, w2SoFarBnb: 0.098, lastAbs1Ms: T0 + 3000, lastAbs2Ms: T0 + 19000 }), nowMs: T0 + 15000, cfg: cfgDefaults() },
      { name: 'view_empty_object', view: {}, nowMs: T0 + 30000, cfg: cfgDefaults() },
      { name: 'view_null', view: null, nowMs: T0 + 15000, cfg: cfgDefaults() },
      { name: 'elapsedsec_round_15499', view: mkEvalView({ w1Bnb: 0.05 }), nowMs: T0 + 15499, cfg: cfgDefaults() },
      { name: 'elapsedsec_round_15500', view: mkEvalView({ w1Bnb: 0.05 }), nowMs: T0 + 15500, cfg: cfgDefaults() },
      { name: 'elapsedsec_round_15600', view: mkEvalView({ w1Bnb: 0.05 }), nowMs: T0 + 15600, cfg: cfgDefaults() },
    ];
    out.push(makeCase({
      id: 'burst_eval_gate_order_boundaries',
      module: 'burst-cooldown-exit',
      op: 'evaluateBurstCooldown',
      sourceTest: 'spec §3.4 + test/_test_burst_cooldown_exit.cjs#3',
      description: 'evaluate 分支顺序与边界：14s null；x1 恰线免疫；0.0999 sell w1；批1 先于批2（25s/30s）；迟到 20s 仍批1；583a 全零先批1；w2 0.0499 兜底 / 0.05 release；c97a release；view={} null；elapsedSec Math.round 边界',
      input: { cases },
      run: (inp) => runBatch(inp, (c) => MOD.burst.evaluateBurstCooldown(c.view, c.nowMs, c.cfg)),
    }));
  }

  {
    const cases = [
      {
        name: 'fast_23s_lastAbs_null_distinct_w2SoFar',
        view: mkEvalView({ crewSize: 6, crewBnb: 1.8, w1Bnb: 0.2, w2Bnb: 0.02, w2SoFarBnb: 0.01, lastAbs1Ms: T0 + 4000, lastAbs2Ms: null }),
        nowMs: T0 + 23000,
        cfg: cfgDefaults(),
      },
      {
        name: 'fast_lastAbs_diff_exact_8000',
        view: mkEvalView({ w1Bnb: 0.2, w2Bnb: 0.02, w2SoFarBnb: 0.01, lastAbs1Ms: T0 + 4000, lastAbs2Ms: T0 + 15000 }),
        nowMs: T0 + 23000,
        cfg: cfgDefaults(),
      },
      {
        name: 'fast_lastAbs_diff_7999_no_action',
        view: mkEvalView({ w1Bnb: 0.2, w2Bnb: 0.02, w2SoFarBnb: 0.01, lastAbs1Ms: T0 + 4000, lastAbs2Ms: T0 + 15001 }),
        nowMs: T0 + 23000,
        cfg: cfgDefaults(),
      },
      {
        name: 'fast_elapsed_22000_not_yet',
        view: mkEvalView({ w1Bnb: 0.2, w2Bnb: 0, w2SoFarBnb: 0, lastAbs1Ms: T0 + 4000, lastAbs2Ms: null }),
        nowMs: T0 + 22000,
        cfg: cfgDefaults(),
      },
      {
        name: 'fast_c97a_amount_gate_098',
        view: mkEvalView({ crewSize: 5, crewBnb: 0.8, w1Bnb: 0.17, w2Bnb: 0.098, w2SoFarBnb: 0.098, lastAbs1Ms: T0 + 3000, lastAbs2Ms: T0 + 19000 }),
        nowMs: T0 + 23000,
        cfg: cfgDefaults(),
      },
      {
        name: 'fast_lastAbs2_key_missing',
        view: {
          t0Ms: T0, crewSize: 4, crewBnb: 1.0, w1Bnb: 0.2, w2Bnb: 0, w2SoFarBnb: 0, lastAbs1Ms: T0 + 4000,
        },
        nowMs: T0 + 23000,
        cfg: cfgDefaults(),
      },
      {
        name: 'fast_lastAbs2_explicit_undefined',
        view: mkEvalView({ w1Bnb: 0.2, w2Bnb: 0, w2SoFarBnb: 0, lastAbs1Ms: T0 + 4000, lastAbs2Ms: undefined }),
        nowMs: T0 + 23000,
        cfg: cfgDefaults(),
      },
      {
        name: 'fast_w2SoFar_exact_x2_005_no_action',
        view: mkEvalView({ w1Bnb: 0.2, w2Bnb: 0.05, w2SoFarBnb: 0.05, lastAbs1Ms: T0 + 4000, lastAbs2Ms: null }),
        nowMs: T0 + 23000,
        cfg: cfgDefaults(),
      },
      {
        name: 'w2_final_uses_w2Bnb_not_w2SoFar',
        view: mkEvalView({ w1Bnb: 0.2, w2Bnb: 0.02, w2SoFarBnb: 0.01, lastAbs1Ms: T0 + 4000, lastAbs2Ms: null }),
        nowMs: T0 + 30000,
        cfg: cfgDefaults(),
      },
    ];
    out.push(makeCase({
      id: 'burst_eval_fast_line',
      module: 'burst-cooldown-exit',
      op: 'evaluateBurstCooldown',
      sourceTest: 'spec §3.4 + test/_test_burst_cooldown_exit.cjs#3',
      description: '批2 快线：23s lastAbs=null→fast；diff=8000 触发、7999 不触发；22s 未到；c97a 量门 0.098 不触发；lastAbs2 缺键/显式 undefined 严格 !== null → NaN 不触发；info.w2Bnb 取 w2SoFarBnb（与兜底取 view.w2Bnb 对照）',
      input: { cases },
      run: (inp) => runBatch(inp, (c) => MOD.burst.evaluateBurstCooldown(c.view, c.nowMs, c.cfg)),
    }));
  }

  {
    const viewW1 = mkEvalView({
      crewSize: 7, crewBnb: 0.91, w1Bnb: 0.069, w2Bnb: 0.05, w2SoFarBnb: 0.05,
      lastAbs1Ms: T0 + 5000, lastAbs2Ms: null,
    });
    const viewW2Final = mkEvalView({
      crewSize: 8, crewBnb: 1.34, w1Bnb: 0.15, w2Bnb: 0, w2SoFarBnb: 0, lastAbs1Ms: null, lastAbs2Ms: null,
    });
    const viewW2Fast = mkEvalView({
      crewSize: 6, crewBnb: 1.8, w1Bnb: 0.25, w2Bnb: 0.02, w2SoFarBnb: 0.01,
      lastAbs1Ms: T0 + 4000, lastAbs2Ms: null,
    });
    const viewRelease = mkEvalView({
      crewSize: 5, crewBnb: 0.8, w1Bnb: 0.17, w2Bnb: 0.098, w2SoFarBnb: 0.098,
      lastAbs1Ms: T0 + 3000, lastAbs2Ms: T0 + 19000,
    });
    const cases = [
      { name: 'exact_w1_577c', view: viewW1, nowMs: T0 + 15000, cfg: cfgDefaults() },
      { name: 'exact_w2_final_583a', view: viewW2Final, nowMs: T0 + 30000, cfg: cfgDefaults() },
      { name: 'exact_w2_fast', view: viewW2Fast, nowMs: T0 + 24000, cfg: cfgDefaults() },
      { name: 'exact_release_c97a', view: viewRelease, nowMs: T0 + 30000, cfg: cfgDefaults() },
      { name: 'falsy_view_null', view: null, nowMs: T0 + 30000, cfg: cfgDefaults() },
      { name: 'falsy_view_undefined', view: undefined, nowMs: T0 + 30000, cfg: cfgDefaults() },
      { name: 'falsy_view_false', view: false, nowMs: T0 + 30000, cfg: cfgDefaults() },
      { name: 'falsy_view_zero', view: 0, nowMs: T0 + 30000, cfg: cfgDefaults() },
      { name: 'falsy_view_empty_string', view: '', nowMs: T0 + 30000, cfg: cfgDefaults() },
      { name: 'view_empty_object', view: {}, nowMs: T0 + 30000, cfg: cfgDefaults() },
      {
        name: 'cfg_seconds_zero_fallback_14000_null',
        view: mkEvalView({ w1Bnb: 0, w2Bnb: 0, w2SoFarBnb: 0, lastAbs2Ms: null }),
        nowMs: T0 + 14000,
        cfg: { check1Sec: 0, check2Sec: 0, check1MinAbsorbBnb: 0, check2MinAbsorbBnb: 0 },
      },
      {
        name: 'cfg_thresholds_zero_and_seconds_zero_release_30000',
        view: mkEvalView({ w1Bnb: 0, w2Bnb: 0, w2SoFarBnb: 0, lastAbs2Ms: null }),
        nowMs: T0 + 30000,
        cfg: { check1Sec: 0, check2Sec: 0, check1MinAbsorbBnb: 0, check2MinAbsorbBnb: 0 },
      },
      {
        name: 'cfg_check1sec_zero_fallback_14000_null',
        view: mkEvalView({ w1Bnb: 0, w2Bnb: 0.05, w2SoFarBnb: 0.05, lastAbs2Ms: null }),
        nowMs: T0 + 14000,
        cfg: { check1Sec: 0, check1MinAbsorbBnb: 0.05 },
      },
      {
        name: 'cfg_x1_zero_keeps_zero_15000_null',
        view: mkEvalView({ w1Bnb: 0, w2Bnb: 0, w2SoFarBnb: 0, lastAbs2Ms: null }),
        nowMs: T0 + 15000,
        cfg: { check1MinAbsorbBnb: 0 },
      },
      {
        name: 'cfg_x1_null_uses_default',
        view: mkEvalView({ w1Bnb: 0.0999, w2Bnb: 0, w2SoFarBnb: 0, lastAbs2Ms: null }),
        nowMs: T0 + 15000,
        cfg: { check1MinAbsorbBnb: null },
      },
      {
        name: 'cfg_x1_missing_uses_default',
        view: mkEvalView({ w1Bnb: 0.0999, w2Bnb: 0, w2SoFarBnb: 0, lastAbs2Ms: null }),
        nowMs: T0 + 15000,
        cfg: {},
      },
      {
        name: 'cfg_x1_005_with_check1sec_zero',
        view: mkEvalView({ w1Bnb: 0, w2Bnb: 0, w2SoFarBnb: 0, lastAbs2Ms: null }),
        nowMs: T0 + 15000,
        cfg: { check1Sec: 0, check1MinAbsorbBnb: 0.05 },
      },
      {
        name: 'cfg_confirm_sec_zero_fallback_16000_null',
        view: mkEvalView({ w1Bnb: 0.2, w2Bnb: 0, w2SoFarBnb: 0, lastAbs1Ms: T0 + 4000, lastAbs2Ms: null }),
        nowMs: T0 + 16000,
        cfg: { check2ConfirmSec: 0 },
      },
      {
        name: 'cfg_x2_zero_keeps_zero_release',
        view: mkEvalView({ w1Bnb: 0.15, w2Bnb: 0, w2SoFarBnb: 0, lastAbs2Ms: null }),
        nowMs: T0 + 30000,
        cfg: { check2MinAbsorbBnb: 0 },
      },
      {
        name: 'cfg_x2_null_uses_default_sell_w2_final',
        view: mkEvalView({ w1Bnb: 0.15, w2Bnb: 0.0499, w2SoFarBnb: 0.0499, lastAbs2Ms: T0 + 20000 }),
        nowMs: T0 + 30000,
        cfg: { check2MinAbsorbBnb: null },
      },
      {
        name: 'w1_sell_25s_priority_info_w2',
        view: mkEvalView({ w1Bnb: 0.05, w2Bnb: 0.05, w2SoFarBnb: 0.05, lastAbs2Ms: null }),
        nowMs: T0 + 25000,
        cfg: cfgDefaults(),
      },
    ];
    out.push(makeCase({
      id: 'burst_eval_reason_info_exact_and_release',
      module: 'burst-cooldown-exit',
      op: 'evaluateBurstCooldown',
      sourceTest: 'spec §3.4 + test/_test_burst_cooldown_exit.cjs#3',
      description: '四类返回完整 JSON（reason 文案/info 键序/release 仅 action+reason）；!view 五类 falsy → null；cfg 秒 `||` 回落 vs 阈值 `!= null`（0 保留 / null·缺键回落默认）差异逐项对照',
      input: { cases },
      run: (inp) => runBatch(inp, (c) => MOD.burst.evaluateBurstCooldown(c.view, c.nowMs, c.cfg)),
    }));
  }

  // ══════════════════════ 2. swings (BP + FA) ═════════════════════════
  const bpRel = (pairs) => pairs.map(([dt, priceBnb]) => ({ dt, priceBnb }));
  const faArr = (pairs) => pairs.map(([ts, price]) => ({ ts, price }));

  out.push(makeCase({
    id: 'swings_lt2_empty',
    module: 'buy-point-snapshot',
    op: 'detectSwings',
    sourceTest: 'test/_test_buy_point_lib.cjs#L312-313',
    description: 'detectSwings <2 点（空数组/单点）→ {points:[],legs:[],lastDir:null,ext:null}（thr=5/20）',
    input: {
      cases: [
        { name: 'empty_thr5', rel: [], thrPct: 5 },
        { name: 'single_thr5', rel: bpRel([[1, 100]]), thrPct: 5 },
        { name: 'empty_thr20', rel: [], thrPct: 20 },
        { name: 'single_thr20', rel: bpRel([[1, 100]]), thrPct: 20 },
      ],
    },
    run: (inp) => runBatch(inp, (c) => MOD.buyPointSnapshot.detectSwings(c.rel, c.thrPct)),
  }));

  out.push(makeCase({
    id: 'swings_dir0_tracking_no_confirm',
    module: 'buy-point-snapshot',
    op: 'detectSwings',
    sourceTest: 'spec §4.2/§4.3 + test/_test_uptrend_cognition_factors.cjs#A2/A5',
    description: 'dir=0 未定向阶段：单调涨/跌幅不确认摆点，仅更新 ext；相等点取较晚点（ext 为第 2 点）',
    input: {
      cases: [
        { name: 'monotonic_rise', rel: bpRel([[1, 100], [2, 101], [3, 102]]), thrPct: 5 },
        { name: 'monotonic_fall', rel: bpRel([[1, 100], [2, 99], [3, 98]]), thrPct: 5 },
        { name: 'equal_two_points_take_later', rel: bpRel([[1, 100], [2, 100]]), thrPct: 5 },
        { name: 'flat_then_new_low', rel: bpRel([[1, 100], [2, 100], [3, 100], [4, 94.9]]), thrPct: 5 },
      ],
    },
    run: (inp) => runBatch(inp, (c) => MOD.buyPointSnapshot.detectSwings(c.rel, c.thrPct)),
  }));

  out.push(makeCase({
    id: 'swings_peak_and_valley_confirm',
    module: 'buy-point-snapshot',
    op: 'detectSwings',
    sourceTest: 'spec §4.3',
    description: '峰/谷确认：peak 自 120 回落至 114（-5 恰线）确认 high；valley 自 90 反弹至 96 确认 low；legs amplPct toFixed(2)',
    input: {
      cases: [
        { name: 'peak_eq', rel: bpRel([[1, 100], [2, 120], [3, 114], [4, 115]]), thrPct: 5 },
        { name: 'valley_ok', rel: bpRel([[1, 100], [2, 90], [3, 96], [4, 97]]), thrPct: 5 },
      ],
    },
    run: (inp) => runBatch(inp, (c) => MOD.buyPointSnapshot.detectSwings(c.rel, c.thrPct)),
  }));

  out.push(makeCase({
    id: 'swings_peak_priority_both_threshold',
    module: 'buy-point-snapshot',
    op: 'detectSwings',
    sourceTest: 'spec §4.3',
    description: 'dir=0 双阈值同时满足时峰确认优先：94.5 对 100 为 -5.5≤-5 且对 90 为 +5≥5 → 先判 high（非 low）',
    input: { rel: bpRel([[1, 100], [2, 90], [3, 94.5], [4, 95]]), thrPct: 5 },
    run: (inp) => MOD.buyPointSnapshot.detectSwings(inp.rel, inp.thrPct),
  }));

  out.push(makeCase({
    id: 'swings_peak_just_below_then_valley',
    module: 'buy-point-snapshot',
    op: 'detectSwings',
    sourceTest: 'spec §4.3',
    description: '峰差 -4.99 未过 -5，谷阈 +14.01 过 5 → 确认 low 而非 high',
    input: { rel: bpRel([[1, 100], [2, 120], [3, 114.01]]), thrPct: 5 },
    run: (inp) => MOD.buyPointSnapshot.detectSwings(inp.rel, inp.thrPct),
  }));

  out.push(makeCase({
    id: 'swings_f64_threshold_no_epsilon',
    module: 'buy-point-snapshot',
    op: 'detectSwings',
    sourceTest: 'spec §4.2/§4.3',
    description: 'f64 阈值无 epsilon：[100,106,100.7] thr5 实际 -4.999999999999989 > -5 不确认；[100,120,114] thr20 不确认、thr5 确认（-5.000000000000004≤-5）',
    input: {
      cases: [
        { name: 'f64_100_106_100_7_thr5', rel: bpRel([[1, 100], [2, 106], [3, 100.7]]), thrPct: 5 },
        { name: 'thr20_100_120_114', rel: bpRel([[1, 100], [2, 120], [3, 114]]), thrPct: 20 },
        { name: 'thr5_100_120_114', rel: bpRel([[1, 100], [2, 120], [3, 114]]), thrPct: 5 },
      ],
    },
    run: (inp) => runBatch(inp, (c) => MOD.buyPointSnapshot.detectSwings(c.rel, c.thrPct)),
  }));

  out.push(makeCase({
    id: 'swings_legs_tofixed2',
    module: 'buy-point-snapshot',
    op: 'detectSwings',
    sourceTest: 'spec §4.2/§4.3',
    description: '多点往返序列：≥2 次确认，逐段 legs amplPct 走 JS toFixed(2) 舍入（含正/负段与末未完成段 leg）',
    input: {
      cases: [
        {
          name: 'round_trip_a',
          rel: bpRel([[1, 100], [2, 120], [3, 130], [4, 120], [5, 110], [6, 118], [7, 125], [8, 117.5]]),
          thrPct: 5,
        },
        {
          name: 'round_trip_b',
          rel: bpRel([[1, 10], [2, 12.5], [3, 11.1], [4, 13.3], [5, 12.01], [6, 14.2], [7, 13.0]]),
          thrPct: 5,
        },
      ],
    },
    run: (inp) => runBatch(inp, (c) => MOD.buyPointSnapshot.detectSwings(c.rel, c.thrPct)),
  }));

  out.push(makeCase({
    id: 'swings_bp_adapter_ext_raw',
    module: 'buy-point-snapshot',
    op: 'detectSwings',
    sourceTest: 'spec §4.1/§4.3',
    description: 'BP adaptor：ext 为原始 rel 极值点对象（保留 tag/blk 等附加字段+priceBnb）；points 用 price 数值键',
    input: {
      cases: [
        {
          name: 'extra_fields_preserved_on_ext',
          rel: [
            { dt: 1, priceBnb: 100, tag: 'x', blk: 10 },
            { dt: 2, priceBnb: 120, tag: 'y', blk: 11 },
            { dt: 3, priceBnb: 114, tag: 'z', blk: 12 },
          ],
          thrPct: 5,
        },
        {
          name: 'extra_fields_valley_last_point',
          rel: [
            { dt: 1, priceBnb: 100, tag: 'a', blk: 1 },
            { dt: 2, priceBnb: 90, tag: 'b', blk: 2 },
            { dt: 3, priceBnb: 96, tag: 'c', blk: 3 },
            { dt: 4, priceBnb: 97, tag: 'd', blk: 4 },
          ],
          thrPct: 5,
        },
      ],
    },
    run: (inp) => runBatch(inp, (c) => MOD.buyPointSnapshot.detectSwings(c.rel, c.thrPct)),
  }));

  out.push(makeCase({
    id: 'swings_bp_null_throws',
    module: 'buy-point-snapshot',
    op: 'detectSwings',
    sourceTest: 'spec §4.1/§4.2',
    description: 'BP detectSwings(null,5) 读取 rel.length 抛 TypeError（实测消息 $jsThrow；Rust Value 入口自行选择 Err/异常语义）',
    input: { rel: null, thrPct: 5 },
    run: (inp) => MOD.buyPointSnapshot.detectSwings(inp.rel, inp.thrPct),
    jsOnly: true,
  }));

  {
    const cases = [
      { name: 'fa_lt2_null', arr: null, thrPct: 5 },
      { name: 'fa_lt2_undefined', arr: undefined, thrPct: 5 },
      { name: 'fa_lt2_empty', arr: [], thrPct: 5 },
      { name: 'fa_lt2_single', arr: faArr([[1, 100]]), thrPct: 5 },
      { name: 'fa_dir0_monotonic_rise', arr: faArr([[1, 100], [2, 101], [3, 102]]), thrPct: 5 },
      { name: 'fa_dir0_low_updates_equal', arr: faArr([[1, 100], [2, 100], [3, 100], [4, 94.9]]), thrPct: 5 },
      { name: 'fa_peak_confirm', arr: faArr([[1, 100], [2, 120], [3, 114], [4, 115]]), thrPct: 5 },
      { name: 'fa_valley_confirm', arr: faArr([[1, 100], [2, 90], [3, 96], [4, 97]]), thrPct: 5 },
      { name: 'fa_peak_priority_both_threshold', arr: faArr([[1, 100], [2, 90], [3, 94.5], [4, 95]]), thrPct: 5 },
      { name: 'fa_peak_just_below_then_valley', arr: faArr([[1, 100], [2, 120], [3, 114.01]]), thrPct: 5 },
      { name: 'fa_f64_100_106_100_7_thr5', arr: faArr([[1, 100], [2, 106], [3, 100.7]]), thrPct: 5 },
      { name: 'fa_thr20_100_120_114', arr: faArr([[1, 100], [2, 120], [3, 114]]), thrPct: 20 },
      { name: 'fa_thr5_100_120_114', arr: faArr([[1, 100], [2, 120], [3, 114]]), thrPct: 5 },
      {
        name: 'fa_legs_tofixed2_round_trip_a',
        arr: faArr([[1, 100], [2, 120], [3, 130], [4, 120], [5, 110], [6, 118], [7, 125], [8, 117.5]]),
        thrPct: 5,
      },
      {
        name: 'fa_legs_tofixed2_round_trip_b',
        arr: faArr([[1, 10], [2, 12.5], [3, 11.1], [4, 13.3], [5, 12.01], [6, 14.2], [7, 13.0]]),
        thrPct: 5,
      },
    ];
    out.push(makeCase({
      id: 'swings_fa_adapter_9groups',
      module: 'FourMemeFactorAggregator',
      op: '_detectSwingsOnArr',
      sourceTest: 'spec §4.1/§4.2/§4.3 + test/_test_uptrend_cognition_factors.cjs#A/E7c',
      description: 'FA _detectSwingsOnArr 与 BP detectSwings 同算法 9 组真值（{ts,price} 形状、dt 取 ts、null→空结构、f64 无 epsilon、legs toFixed(2)）',
      input: { cases },
      run: (inp) => runBatch(inp, (c) => FA_INTERNAL.__detectSwingsOnArr(c.arr, c.thrPct)),
    }));
  }

  out.push(makeCase({
    id: 'swings_fa_adapter_ext_normalized',
    module: 'FourMemeFactorAggregator',
    op: '_detectSwingsOnArr',
    sourceTest: 'spec §4.1/§4.2/§4.3',
    description: 'FA adaptor ext 归一化为仅 {dt,priceBnb} 两键（丢弃输入附加字段），points dt 取 ts；与 BP 同序列 points/legs/lastDir 位同',
    input: {
      cases: [
        {
          name: 'extra_fields_dropped_from_ext',
          arr: [
            { ts: 1, price: 100, tag: 'x', blk: 10 },
            { ts: 2, price: 120, tag: 'y', blk: 11 },
            { ts: 3, price: 114, tag: 'z', blk: 12 },
          ],
          thrPct: 5,
        },
        {
          name: 'valley_ext_normalized',
          arr: [
            { ts: 1, price: 100, tag: 'a' },
            { ts: 2, price: 90, tag: 'b' },
            { ts: 3, price: 96, tag: 'c' },
            { ts: 4, price: 97, tag: 'd' },
          ],
          thrPct: 5,
        },
      ],
    },
    run: (inp) => runBatch(inp, (c) => FA_INTERNAL.__detectSwingsOnArr(c.arr, c.thrPct)),
  }));

  out.push(makeCase({
    id: 'swings_flex_thr_8_and_callers',
    module: 'FourMemeFactorAggregator',
    op: '_detectSwingsOnArr+detectSwings+thresholds',
    sourceTest: 'spec §4.1 + test/_test_uptrend_cognition_factors.cjs#E3 + buy-point-snapshot.js L70',
    description: '阈值差异：BP 常量 20 / FA 趋势常量 TREND_SWING_PCT=5 / FA flexFallSwingPct 缺省 8；同一序列 [100,90,96] thr5 确认低、thr8/thr20 不确认',
    input: {
      cases: [
        { name: 'fa_same_seq_thr5', kind: 'fa', arr: faArr([[1, 100], [2, 90], [3, 96]]), thrPct: 5 },
        { name: 'fa_same_seq_thr8', kind: 'fa', arr: faArr([[1, 100], [2, 90], [3, 96]]), thrPct: 8 },
        { name: 'fa_same_seq_thr20', kind: 'fa', arr: faArr([[1, 100], [2, 90], [3, 96]]), thrPct: 20 },
        { name: 'bp_same_seq_thr20', kind: 'bp', rel: bpRel([[1, 100], [2, 90], [3, 96]]), thrPct: 20 },
        { name: 'bp_same_seq_thr5', kind: 'bp', rel: bpRel([[1, 100], [2, 90], [3, 96]]), thrPct: 5 },
      ],
    },
    run: (inp) => ({
      constants: {
        BP_SWING_THRESHOLD_PCT: MOD.buyPointSnapshot.BP_SWING_THRESHOLD_PCT,
        TREND_SWING_PCT: FA_INTERNAL.__TREND_SWING_PCT,
        factorParams_flexFallSwingPct_default: MOD.fa.FACTOR_PARAM_DEFAULTS.flexFallSwingPct,
      },
      results: inp.cases.map((c) => ({
        name: c.name,
        result: callCapture(() => (
          c.kind === 'fa'
            ? FA_INTERNAL.__detectSwingsOnArr(c.arr, c.thrPct)
            : MOD.buyPointSnapshot.detectSwings(c.rel, c.thrPct)
        )),
      })),
    }),
  }));

  // ══════════════════════ 3. mm-shape-monitor ═════════════════════════
  out.push(makeCase({
    id: 'mm_shape_constants_exact',
    module: 'mm-shape-monitor',
    op: 'MM_SHAPE_*',
    sourceTest: 'test/_test_mm_shape_monitor.cjs#A20-A22 + test/_test_mm_strong_shape_lost.cjs#A22-A24',
    description: '宽松/严格线值与键序、六键列表、豁免类型清单 10 项、破位最短秒数 3；LOOSE_KEYS 与 STRICT_KEYS 内容相等但为独立数组/frozen 事实记 jsOnly',
    input: {},
    run: () => ({
      MM_SHAPE_LOOSE_LINES: MOD.mmShape.MM_SHAPE_LOOSE_LINES,
      MM_SHAPE_LOOSE_LINES_keys: Object.keys(MOD.mmShape.MM_SHAPE_LOOSE_LINES),
      MM_SHAPE_LOOSE_CUR_VS_FLOOR_PCT: MOD.mmShape.MM_SHAPE_LOOSE_CUR_VS_FLOOR_PCT,
      MM_SHAPE_LOOSE_KEYS: MOD.mmShape.MM_SHAPE_LOOSE_KEYS,
      MM_SHAPE_BROKEN_MIN_SEC: MOD.mmShape.MM_SHAPE_BROKEN_MIN_SEC,
      MM_SHAPE_EXEMPT_BUY_TYPES: MOD.mmShape.MM_SHAPE_EXEMPT_BUY_TYPES,
      MM_SHAPE_EXEMPT_BUY_TYPES_length: MOD.mmShape.MM_SHAPE_EXEMPT_BUY_TYPES.length,
      MM_SHAPE_STRICT_LINES: MOD.mmShape.MM_SHAPE_STRICT_LINES,
      MM_SHAPE_STRICT_LINES_keys: Object.keys(MOD.mmShape.MM_SHAPE_STRICT_LINES),
      MM_SHAPE_STRICT_CUR_VS_FLOOR_PCT: MOD.mmShape.MM_SHAPE_STRICT_CUR_VS_FLOOR_PCT,
      MM_SHAPE_STRICT_KEYS: MOD.mmShape.MM_SHAPE_STRICT_KEYS,
      strictKeysEqualsLooseKeysContent:
        JSON.stringify(MOD.mmShape.MM_SHAPE_STRICT_KEYS) === JSON.stringify(MOD.mmShape.MM_SHAPE_LOOSE_KEYS),
    }),
    jsOnly: {
      MM_SHAPE_LOOSE_LINES_frozen: Object.isFrozen(MOD.mmShape.MM_SHAPE_LOOSE_LINES),
      MM_SHAPE_LOOSE_KEYS_frozen: Object.isFrozen(MOD.mmShape.MM_SHAPE_LOOSE_KEYS),
      MM_SHAPE_EXEMPT_BUY_TYPES_frozen: Object.isFrozen(MOD.mmShape.MM_SHAPE_EXEMPT_BUY_TYPES),
      MM_SHAPE_STRICT_LINES_frozen: Object.isFrozen(MOD.mmShape.MM_SHAPE_STRICT_LINES),
      MM_SHAPE_STRICT_KEYS_frozen: Object.isFrozen(MOD.mmShape.MM_SHAPE_STRICT_KEYS),
      STRICT_KEYS_sameRefAsLOOSE_KEYS: MOD.mmShape.MM_SHAPE_STRICT_KEYS === MOD.mmShape.MM_SHAPE_LOOSE_KEYS,
    },
  }));

  {
    const ALIVE_LOOSE = {
      blockGapLe1Pct16: 80,
      tradesPerSecSinceLaunch: 1.5,
      actTotalBnb: 2.5,
      bundle2WalletBnbSharePct: 60,
      bundle2WalletBnbShareWinPct: 60,
      currentVsLaunchPct: 80,
    };
    const exact = { blockGapLe1Pct16: 60, tradesPerSecSinceLaunch: 1.0, actTotalBnb: 0.29, bundle2WalletBnbSharePct: 40, bundle2WalletBnbShareWinPct: 40, currentVsLaunchPct: 70 };
    const below = { blockGapLe1Pct16: 59.99, tradesPerSecSinceLaunch: 0.99, actTotalBnb: 0.28, bundle2WalletBnbSharePct: 39.99, bundle2WalletBnbShareWinPct: 39.99, currentVsLaunchPct: 69.99 };
    const cases = [
      { name: 'alive_high', factors: ALIVE_LOOSE },
      { name: 'all_exact_lines', factors: exact },
      { name: 'curVs_100000_no_upper_bound', factors: { ...ALIVE_LOOSE, currentVsLaunchPct: 100000 } },
      { name: 'curVs_exact_70_alive', factors: { ...ALIVE_LOOSE, currentVsLaunchPct: 70 } },
      { name: 'curVs_just_below_69.99_broken', factors: { ...ALIVE_LOOSE, currentVsLaunchPct: 69.99 } },
      { name: 'curVs_minus50_broken', factors: { ...ALIVE_LOOSE, currentVsLaunchPct: -50 } },
      { name: 'curVs_minus1e9_broken', factors: { ...ALIVE_LOOSE, currentVsLaunchPct: -1e9 } },
      { name: 'curVs_0_broken', factors: { ...ALIVE_LOOSE, currentVsLaunchPct: 0 } },
    ];
    for (const k of Array.from(MOD.mmShape.MM_SHAPE_LOOSE_KEYS)) {
      if (k === 'currentVsLaunchPct') continue;
      cases.push({ name: `exact_line_${k}`, factors: { ...ALIVE_LOOSE, [k]: exact[k] } });
      cases.push({ name: `just_below_${k}`, factors: { ...ALIVE_LOOSE, [k]: below[k] } });
    }
    out.push(makeCase({
      id: 'mm_shape_loose_table',
      module: 'mm-shape-monitor',
      op: 'isMmShapeAliveLoose',
      sourceTest: 'test/_test_mm_shape_monitor.cjs#A1-A15',
      description: 'isMmShapeAliveLoose 阈值表：恰线（60/1.0/0.29/40/40/70）仍 true；低于线 false；curVs 不设上界（100000 true，负值 false）',
      input: { cases },
      run: (inp) => runBatch(inp, (c) => MOD.mmShape.isMmShapeAliveLoose(c.factors)),
    }));
  }

  {
    const ALIVE = {
      blockGapLe1Pct16: 80,
      tradesPerSecSinceLaunch: 1.5,
      actTotalBnb: 2.5,
      bundle2WalletBnbSharePct: 60,
      bundle2WalletBnbShareWinPct: 60,
      currentVsLaunchPct: 80,
    };
    const cases = [];
    for (const k of Array.from(MOD.mmShape.MM_SHAPE_LOOSE_KEYS)) {
      for (const [label, val] of [['null', null], ['undefined', undefined], ['NaN', NaN]]) {
        cases.push({ name: `key_${k}_${label}`, factors: { ...ALIVE, [k]: val } });
      }
    }
    for (const [label, val] of [
      ['Infinity', Infinity], ['minusInfinity', -Infinity], ['string_80', '80'],
      ['boolean_true', true], ['object', {}], ['array', []],
    ]) {
      cases.push({ name: `type_${label}_on_actTotalBnb`, factors: { ...ALIVE, actTotalBnb: val } });
      cases.push({ name: `type_${label}_on_blockGap`, factors: { ...ALIVE, blockGapLe1Pct16: val } });
    }
    cases.push({ name: 'factors_null', factors: null });
    cases.push({ name: 'factors_undefined', factors: undefined });
    cases.push({ name: 'factors_zero', factors: 0 });
    cases.push({ name: 'factors_false', factors: false });
    cases.push({ name: 'factors_empty_string', factors: '' });
    cases.push({ name: 'factors_NaN', factors: NaN });
    cases.push({ name: 'factors_empty_object', factors: {} });
    cases.push({ name: 'factors_empty_array', factors: [] });
    cases.push({ name: 'evidence_precedence_break_plus_null', factors: { ...ALIVE, blockGapLe1Pct16: 10, actTotalBnb: null } });
    const missingKey = { ...ALIVE };
    delete missingKey.blockGapLe1Pct16;
    cases.push({ name: 'missing_key_blockGapLe1Pct16', factors: missingKey });
    out.push(makeCase({
      id: 'mm_shape_loose_evidence_precedence',
      module: 'mm-shape-monitor',
      op: 'isMmShapeAliveLoose',
      sourceTest: 'test/_test_mm_shape_monitor.cjs#A16-A19',
      description: '证据检查优先于阈值：任一 6 键 null/undefined/NaN/非有限/非 number → null（即使他键已跌破线）；falsy factors/{} → null',
      input: { cases },
      run: (inp) => runBatch(inp, (c) => MOD.mmShape.isMmShapeAliveLoose(c.factors)),
    }));
  }

  {
    const ALIVE_STRICT = {
      blockGapLe1Pct16: 85,
      tradesPerSecSinceLaunch: 1.5,
      actTotalBnb: 2.5,
      bundle2WalletBnbSharePct: 60,
      bundle2WalletBnbShareWinPct: 60,
      currentVsLaunchPct: 80,
    };
    const exact = { blockGapLe1Pct16: 75, tradesPerSecSinceLaunch: 1.25, actTotalBnb: 1.0, bundle2WalletBnbSharePct: 50, bundle2WalletBnbShareWinPct: 50, currentVsLaunchPct: 75 };
    const below = { blockGapLe1Pct16: 74.99, tradesPerSecSinceLaunch: 1.24, actTotalBnb: 0.99, bundle2WalletBnbSharePct: 49.99, bundle2WalletBnbShareWinPct: 49.99, currentVsLaunchPct: 74.99 };
    const cases = [
      { name: 'alive_high', factors: ALIVE_STRICT },
      { name: 'all_exact_lines', factors: exact },
      { name: 'curVs_100000_no_upper_bound', factors: { ...ALIVE_STRICT, currentVsLaunchPct: 100000 } },
      { name: 'curVs_exact_75_alive', factors: { ...ALIVE_STRICT, currentVsLaunchPct: 75 } },
      { name: 'curVs_just_below_74.99_broken', factors: { ...ALIVE_STRICT, currentVsLaunchPct: 74.99 } },
      { name: 'curVs_minus1_broken', factors: { ...ALIVE_STRICT, currentVsLaunchPct: -1 } },
    ];
    for (const k of Array.from(MOD.mmShape.MM_SHAPE_STRICT_KEYS)) {
      if (k === 'currentVsLaunchPct') continue;
      cases.push({ name: `exact_line_${k}`, factors: { ...ALIVE_STRICT, [k]: exact[k] } });
      cases.push({ name: `just_below_${k}`, factors: { ...ALIVE_STRICT, [k]: below[k] } });
    }
    out.push(makeCase({
      id: 'mm_shape_strict_table',
      module: 'mm-shape-monitor',
      op: 'isMmShapeAliveStrict',
      sourceTest: 'test/_test_mm_strong_shape_lost.cjs#A1-A15',
      description: 'isMmShapeAliveStrict 阈值表：恰线（75/1.25/1.0/50/50/75）仍 true；低于线 false；curVs 不设上界/负值 false',
      input: { cases },
      run: (inp) => runBatch(inp, (c) => MOD.mmShape.isMmShapeAliveStrict(c.factors)),
    }));
  }

  {
    const ALIVE = {
      blockGapLe1Pct16: 85,
      tradesPerSecSinceLaunch: 1.5,
      actTotalBnb: 2.5,
      bundle2WalletBnbSharePct: 60,
      bundle2WalletBnbShareWinPct: 60,
      currentVsLaunchPct: 80,
    };
    const cases = [];
    for (const k of Array.from(MOD.mmShape.MM_SHAPE_STRICT_KEYS)) {
      for (const [label, val] of [['null', null], ['undefined', undefined], ['NaN', NaN]]) {
        cases.push({ name: `key_${k}_${label}`, factors: { ...ALIVE, [k]: val } });
      }
    }
    cases.push({ name: 'type_string_1_on_actTotalBnb', factors: { ...ALIVE, actTotalBnb: '1' } });
    cases.push({ name: 'type_string_75_on_gap', factors: { ...ALIVE, blockGapLe1Pct16: '75' } });
    cases.push({ name: 'type_Infinity_on_actTotalBnb', factors: { ...ALIVE, actTotalBnb: Infinity } });
    cases.push({ name: 'factors_null', factors: null });
    cases.push({ name: 'factors_undefined', factors: undefined });
    cases.push({ name: 'factors_empty_object', factors: {} });
    cases.push({ name: 'evidence_precedence_break_plus_null', factors: { ...ALIVE, blockGapLe1Pct16: 10, actTotalBnb: null } });
    const missingKey = { ...ALIVE };
    delete missingKey.actTotalBnb;
    cases.push({ name: 'missing_key_actTotalBnb', factors: missingKey });
    out.push(makeCase({
      id: 'mm_shape_strict_evidence_precedence',
      module: 'mm-shape-monitor',
      op: 'isMmShapeAliveStrict',
      sourceTest: 'test/_test_mm_strong_shape_lost.cjs#A16-A19',
      description: 'strict 证据优先：6 键 null/undefined/NaN/字符串数字/Infinity/缺键 → null；null/{} factors → null',
      input: { cases },
      run: (inp) => runBatch(inp, (c) => MOD.mmShape.isMmShapeAliveStrict(c.factors)),
    }));
  }

  {
    const cases = [
      { name: 'frame_loose_true_strict_false', factors: { blockGapLe1Pct16: 65, tradesPerSecSinceLaunch: 1.3, actTotalBnb: 1.5, bundle2WalletBnbSharePct: 55, bundle2WalletBnbShareWinPct: 55, currentVsLaunchPct: 78 } },
      { name: 'frame_both_alive_high', factors: { blockGapLe1Pct16: 80, tradesPerSecSinceLaunch: 1.5, actTotalBnb: 2.5, bundle2WalletBnbSharePct: 60, bundle2WalletBnbShareWinPct: 60, currentVsLaunchPct: 80 } },
      { name: 'frame_both_broken_low', factors: { blockGapLe1Pct16: 50, tradesPerSecSinceLaunch: 0.9, actTotalBnb: 0.2, bundle2WalletBnbSharePct: 30, bundle2WalletBnbShareWinPct: 30, currentVsLaunchPct: 60 } },
    ];
    out.push(makeCase({
      id: 'mm_shape_loose_vs_strict_same_frame',
      module: 'mm-shape-monitor',
      op: 'isMmShapeAliveLoose+isMmShapeAliveStrict',
      sourceTest: 'test/_test_mm_strong_shape_lost.cjs#A20/A21',
      description: '同帧两线对照：宽松线内（>=60/40）但严格线破（gap16=65<75）→ loose true / strict false',
      input: { cases },
      run: (inp) => ({
        results: inp.cases.map((c) => ({
          name: c.name,
          result: {
            loose: MOD.mmShape.isMmShapeAliveLoose(c.factors),
            strict: MOD.mmShape.isMmShapeAliveStrict(c.factors),
          },
        })),
      }),
    }));
  }

  {
    const exempt = Array.from(MOD.mmShape.MM_SHAPE_EXEMPT_BUY_TYPES);
    const cases = exempt.map((t) => ({ name: `exempt_${t}`, value: t }));
    const falseVals = [
      ['not_exempt_mm_early_organic_momentum', 'mm_early_organic_momentum'],
      ['not_exempt_high_momentum_cool_turnover', 'high_momentum_cool_turnover'],
      ['not_exempt_market_maker_late_pit', 'market_maker_late_pit'],
      ['not_exempt_mm_early_organic_absorption', 'mm_early_organic_absorption'],
      ['not_exempt_late_pit_shakeout_reclaim', 'late_pit_shakeout_reclaim'],
      ['not_exempt_steady_trend_climb', 'steady_trend_climb'],
      ['not_exempt_normal', 'normal'],
      ['not_exempt_empty_string', ''],
      ['not_exempt_null', null],
      ['not_exempt_undefined', undefined],
      ['not_exempt_number', 123],
      ['not_exempt_boolean', true],
      ['not_exempt_object', {}],
      ['not_exempt_trailing_space', 'market_maker_rhythm_pit '],
      ['not_exempt_uppercase', 'MARKET_MAKER_RHYTHM_PIT'],
    ];
    for (const [name, value] of falseVals) cases.push({ name, value });
    out.push(makeCase({
      id: 'mm_shape_exempt_types_table',
      module: 'mm-shape-monitor',
      op: 'isMmShapeExemptBuyType',
      sourceTest: 'test/_test_mm_shape_monitor.cjs#C1-C5',
      description: 'MM_SHAPE_EXEMPT_BUY_TYPES 10 成员全 true（含 market_maker_low_pit 与全部 sellpoint/absorption）；late_pit/organic_momentum/high_momentum_cool_turnover/organic_absorption/非做市/空/null/数字→false（includes 严格相等）',
      input: { cases },
      run: (inp) => runBatch(inp, (c) => MOD.mmShape.isMmShapeExemptBuyType(c.value)),
    }));
  }

  {
    // 主包真实条件串（test/_test_mm_shape_monitor.cjs B 段原文）
    const MM_BREAKDOWN_COND = "(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'market_maker_late_pit' OR boughtByPointType == 'late_pit_shakeout_reclaim') AND currentVsLaunchPct < 70 AND profitPercent <= -10 AND (actTotalBnb < 1.4 OR (tradesPerSecSinceLaunch < 1.5 AND blockGapLe1Pct16 < 80))";
    const MM_SHAPEBREAK_COND = "(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'market_maker_late_pit') AND blockGapLe1Pct64 < 75 AND ((marketCap >= 13.4 AND profitPercent <= -20) OR (marketCap >= 8.1 AND marketCap < 13.4 AND drawdownFromHighestSinceLastBuy <= -30) OR ((marketCap < 8.1 OR marketCap IS NULL) AND drawdownFromHighestSinceLastBuy <= -40))";
    const DIP_BOUNCE_EXIT_COND = "boughtByPointType == 'market_maker_late_pit' AND (drawdownFromHighestSinceLastBuy <= -10 OR realHoldDuration >= 1800)";
    const PROFIT_LOCK_COND = "((marketCap >= 40 AND drawdownFromHighestSinceLastBuy <= -20) OR (marketCap >= 27 AND marketCap < 40 AND drawdownFromHighestSinceLastBuy <= -25) OR (marketCap >= 15 AND marketCap < 27 AND drawdownFromHighestSinceLastBuy <= -30) OR (marketCap >= 10 AND marketCap < 15 AND drawdownFromHighestSinceLastBuy <= -40) OR (marketCap < 10 AND drawdownFromHighestSinceLastBuy <= -45))";
    const HARD_STOP_COND = "profitPercent <= -30 AND ((boughtByPointType != 'market_maker_rhythm_pit' AND boughtByPointType != 'market_maker_regular_pit' AND boughtByPointType != 'mm_early_confirm' AND boughtByPointType != 'market_maker_late_pit') OR boughtByPointType IS NULL)";
    const SPIKE_COND = 'chg5Pct >= 30 AND profitPercent >= 20';
    const TAKE_PROFIT100_COND = 'profitPercent > 100 AND fallLegDepthPct >= 5';
    const MM_BUY_COND = "tokenAgeSec >= 3 AND actTotalBnb >= 2.5 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 8 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 8";
    const DOWNTREND_COND = 'marketCap >= 6 AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15';
    const validLoss = "boughtByPointType == 'mm_early_confirm' AND profitPercent <= -5";

    const cases = [
      { name: 'B1_mmBreakdownExit', leg: { id: 'mmBreakdownExit', condition: MM_BREAKDOWN_COND } },
      { name: 'B2_mmShapeBreak', leg: { id: 'mmShapeBreak', condition: MM_SHAPEBREAK_COND } },
      { name: 'B3_conditionText_only', leg: { id: 'x', conditionText: MM_BREAKDOWN_COND } },
      { name: 'B4_ast_condition_plus_conditionText', leg: { id: 'x', condition: { type: 'ast' }, conditionText: MM_SHAPEBREAK_COND } },
      { name: 'B5_dipBounceExit', leg: { id: 'dipBounceExit', condition: DIP_BOUNCE_EXIT_COND } },
      { name: 'B6_profitLockExit_no_positive_type', leg: { id: 'profitLockExit', condition: PROFIT_LOCK_COND } },
      { name: 'B7_hardStopLoss_not_equal_arm', leg: { id: 'hardStopLoss', condition: HARD_STOP_COND } },
      { name: 'B8_spikeUpTrim', leg: { id: 'spikeUpTrim', condition: SPIKE_COND } },
      { name: 'B9_profitTakeProfit100', leg: { id: 'profitTakeProfit100', condition: TAKE_PROFIT100_COND } },
      { name: 'B10_mmBuy_cond_no_loss', leg: { id: 'mmBuy', condition: MM_BUY_COND } },
      { name: 'B11_downtrend_no_positive_type', leg: { id: 'downtrend', condition: DOWNTREND_COND } },
      { name: 'B12_null_leg', leg: null },
      { name: 'B12_empty_object_leg', leg: {} },
      { name: 'B13_compact_spacing', leg: { condition: "boughtByPointType=='mm_early_confirm' AND profitPercent<=-5" } },
      { name: 'B14_timed_leg_no_loss', leg: { condition: "boughtByPointType == 'mm_early_confirm' AND realHoldDuration >= 60" } },
      {
        name: 'precedence_condition_string_wins_over_conditionText',
        leg: { condition: MM_BUY_COND, conditionText: validLoss },
      },
      { name: 'condition_number_falls_back_to_conditionText', leg: { condition: 123, conditionText: validLoss } },
      { name: 'condition_empty_string_no_fallback', leg: { condition: '', conditionText: validLoss } },
      { name: 'conditionText_number_not_string', leg: { condition: {}, conditionText: 123 } },
      { name: 'whitespace_tab_newline', leg: { condition: "boughtByPointType\t==\n'mm_early_confirm' AND\nprofitPercent\t<=\n-5" } },
      { name: 'whitespace_nbsp_ideographic_space_line_sep', leg: { condition: "boughtByPointType\u00a0==\u3000'mm_early_confirm' AND profitPercent\u2028<= -5" } },
      { name: 'whitespace_feFF', leg: { condition: "boughtByPointType\ufeff== 'mm_early_confirm' AND profitPercent <= -5" } },
      { name: 'whitespace_vertical_tab', leg: { condition: "boughtByPointType\u000b== 'mm_early_confirm' AND profitPercent <= -5" } },
      { name: 'whitespace_u0085_not_js_space', leg: { condition: "boughtByPointType\u0085== 'mm_early_confirm' AND profitPercent <= -5" } },
      { name: 'loss_boundary_word_char_myprofitPercent', leg: { condition: "boughtByPointType == 'mm_early_confirm' AND myprofitPercent <= -5" } },
      { name: 'loss_boundary_underscore_prefix', leg: { condition: "boughtByPointType == 'mm_early_confirm' AND _profitPercent <= -5" } },
      { name: 'loss_boundary_hyphen_prefix', leg: { condition: "boughtByPointType == 'mm_early_confirm' AND -profitPercent <= -5" } },
      { name: 'loss_boundary_non_ascii_prefix_eacute', leg: { condition: "boughtByPointType == 'mm_early_confirm' AND éprofitPercent <= -5" } },
      { name: 'loss_boundary_fullwidth_prefix', leg: { condition: "boughtByPointType == 'mm_early_confirm' AND ｐrofitPercent <= -5" } },
      { name: 'loss_operator_lt_only', leg: { condition: "boughtByPointType == 'mm_early_confirm' AND profitPercent < -5" } },
      { name: 'loss_operator_lt_no_space', leg: { condition: "boughtByPointType == 'mm_early_confirm' AND profitPercent<-5" } },
      { name: 'loss_operator_equal_only', leg: { condition: "boughtByPointType == 'mm_early_confirm' AND profitPercent = -5" } },
      { name: 'loss_operator_gt_not_match', leg: { condition: "boughtByPointType == 'mm_early_confirm' AND profitPercent > -5" } },
      { name: 'loss_drawdown_compact', leg: { condition: "boughtByPointType == 'mm_early_confirm' AND drawdownFromHighestSinceLastBuy<=-10" } },
      { name: 'loss_xprofitPrefix', leg: { condition: "boughtByPointType == 'mm_early_confirm' AND xprofitPercent <= -5" } },
      { name: 'positive_type_double_quotes', leg: { condition: 'boughtByPointType == "mm_early_confirm" AND profitPercent <= -5' } },
      { name: 'positive_type_suffix_inside_quotes', leg: { condition: "boughtByPointType == 'mm_early_confirmX' AND profitPercent <= -5" } },
      { name: 'positive_type_non_mm', leg: { condition: "boughtByPointType == 'normal' AND profitPercent <= -5" } },
    ];
    for (const t of Array.from(MOD.mmTypes.MARKET_MAKER_BUY_TYPES)) {
      cases.push({ name: `positive_type_${t}`, leg: { condition: `boughtByPointType == '${t}' AND profitPercent <= -5` } });
    }
    for (const t of ['market_maker_low_pit', 'late_pit_shakeout_reclaim']) {
      cases.push({ name: `removed_type_${t}`, leg: { condition: `boughtByPointType == '${t}' AND profitPercent <= -5` } });
    }
    out.push(makeCase({
      id: 'mm_downside_leg_signature_table',
      module: 'mm-shape-monitor',
      op: 'isMmDownsideExitLeg',
      sourceTest: 'test/_test_mm_shape_monitor.cjs#B1-B14',
      description: 'isMmDownsideExitLeg 正则语料 B1-B14 全量 + condition/conditionText 优先级 + 空白/Unicode \\s 与 ASCII \\b 边界 + 13 做市类型正向匹配 / 移除类型不匹配',
      input: { cases },
      run: (inp) => runBatch(inp, (c) => MOD.mmShape.isMmDownsideExitLeg(c.leg)),
    }));
  }

  out.push(makeCase({
    id: 'mm_shape_broken_min_sec',
    module: 'mm-shape-monitor',
    op: 'MM_SHAPE_BROKEN_MIN_SEC',
    sourceTest: 'test/_test_mm_shape_monitor.cjs#A20/G4-G5',
    description: 'MM_SHAPE_BROKEN_MIN_SEC=3；参考门层 `>= 3` 边界 2.9 false / 3.0 true / 3.1 true（门层实现归 M3）',
    input: {},
    run: () => ({
      MM_SHAPE_BROKEN_MIN_SEC: MOD.mmShape.MM_SHAPE_BROKEN_MIN_SEC,
      gteBoundary: [
        { name: '2.9', value: 2.9, result: 2.9 >= MOD.mmShape.MM_SHAPE_BROKEN_MIN_SEC },
        { name: '3.0', value: 3.0, result: 3.0 >= MOD.mmShape.MM_SHAPE_BROKEN_MIN_SEC },
        { name: '3.1', value: 3.1, result: 3.1 >= MOD.mmShape.MM_SHAPE_BROKEN_MIN_SEC },
      ],
    }),
  }));

  return makeFixture({
    file: 'fa-pure-monitors.json',
    module: 'richer-core::fa_pure_monitors',
    jsModule: [
      SRC.burst,
      `${SRC.buyPointSnapshot} (detectSwings only)`,
      `${SRC.fa} (_detectSwingsOnArr adapter)`,
      SRC.mmShape,
    ],
    sourcePaths: [
      SRC.burst, SRC.buyPointSnapshot, SRC.fa, SRC.mmShape, SRC.mmTypes,
    ],
    fixtures: out,
    extraHeader: {
      internalExports: {
        [SRC.fa]: {
          symbols: ['_detectSwingsOnArr', 'TREND_SWING_PCT'],
          method: 'Node Module._compile 内存中编译源码原文 + 附加 module.exports 导出行；源文件未改动',
        },
      },
    },
  });
}

// ───────────────────────── 校验 / 落盘 ─────────────────────────
function validateFixture(fixture, fileLabel) {
  const requiredHeader = [
    'schemaVersion', 'file', 'module', 'jsModule', 'baselineCommit',
    'nodeVersion', 'generatedBy', 'sourceSha256', 'fixtures',
  ];
  for (const k of requiredHeader) {
    if (!hasOwn(fixture, k)) throw new Error(`${fileLabel}: 缺头字段 ${k}`);
  }
  if (fixture.schemaVersion !== 1) throw new Error(`${fileLabel}: schemaVersion 须为 1`);
  if (typeof fixture.nodeVersion !== 'string' || !/^v\d+/.test(fixture.nodeVersion)) {
    throw new Error(`${fileLabel}: nodeVersion 非法 ${fixture.nodeVersion}`);
  }
  validateEncoded(fixture, fileLabel);
  if (!Array.isArray(fixture.fixtures) || fixture.fixtures.length === 0) {
    throw new Error(`${fileLabel}: fixtures 为空`);
  }
  if (typeof fixture.sourceSha256 !== 'object' || fixture.sourceSha256 === null) {
    throw new Error(`${fileLabel}: sourceSha256 须为对象`);
  }
  for (const [rel, digest] of Object.entries(fixture.sourceSha256)) {
    if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error(`${fileLabel}: sourceSha256[${rel}] 非 sha256`);
    if (!fs.existsSync(path.join(ROOT, rel))) throw new Error(`${fileLabel}: 源文件不存在 ${rel}`);
  }
  const ids = new Set();
  for (const c of fixture.fixtures) {
    if (!c.id || ids.has(c.id)) throw new Error(`${fileLabel}: 重复/缺失 case id ${c.id}`);
    ids.add(c.id);
    for (const k of ['id', 'module', 'op', 'sourceTest', 'description', 'input', 'expected']) {
      if (!hasOwn(c, k)) throw new Error(`${c.id}: 缺字段 ${k}`);
    }
    if (typeof c.id !== 'string' || typeof c.module !== 'string' || typeof c.op !== 'string') {
      throw new Error(`${c.id}: id/module/op 须为字符串`);
    }
    // 真值表 case 自检：input.cases 与 expected.results 长度/名称逐项对齐
    if (Array.isArray(c.input && c.input.cases)) {
      if (!c.expected || !Array.isArray(c.expected.results)) {
        throw new Error(`${c.id}: batch case 缺 expected.results`);
      }
      if (c.expected.results.length !== c.input.cases.length) {
        throw new Error(`${c.id}: cases/results 数量不符 ${c.input.cases.length}≠${c.expected.results.length}`);
      }
      for (let i = 0; i < c.input.cases.length; i++) {
        if (c.input.cases[i].name !== c.expected.results[i].name) {
          throw new Error(`${c.id}[${i}]: name 不对齐 ${c.input.cases[i].name}≠${c.expected.results[i].name}`);
        }
      }
    }
  }
}

function writeFixture(fixture) {
  const filePath = path.join(OUT_DIR, fixture.file);
  const text = `${JSON.stringify(fixture, null, 2)}\n`;
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(filePath, text, 'utf8');
  // 自检：重新解析 + 协议校验 + expected 全部无裸非有限数
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  validateFixture(parsed, fixture.file);
  return {
    file: fixture.file,
    count: fixture.fixtures.length,
    bytes: Buffer.byteLength(text, 'utf8'),
    sha256: sha256(text),
  };
}

function main() {
  const results = [];
  results.push(writeFixture(buildSharedConstantsCases()));
  results.push(writeFixture(buildPureMonitorCases()));
  console.log(`core shared/monitor fixtures recorded → ${path.relative(ROOT, OUT_DIR)}/`);
  let total = 0;
  for (const r of results) {
    total += r.count;
    console.log(
      `  ${r.file.padEnd(28)} cases=${String(r.count).padStart(3)} bytes=${String(r.bytes).padStart(7)} sha256=${r.sha256}`
    );
  }
  console.log(`  TOTAL cases=${total} files=${results.length} node=${process.version}`);
}

if (require.main === module) main();
module.exports = { buildSharedConstantsCases, buildPureMonitorCases, encode, decode, validateEncoded };
