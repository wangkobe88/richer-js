#!/usr/bin/env node
// 回测买触发因子子集单测（2026-12-15 回测提速第二批 + 第三批低成本预筛；零 DB 零网络）
//   A. ConditionEvaluator.collectFactorKeys：AND/OR / IS NULL / 数值字面量 / 字符串右操作数 / 右操作数因子
//      A3. evaluateTri 三值逻辑真值表（UNKNOWN 键 + AND/OR 短路）与二值评估一致性
//   B. FA.buildTriggerFactorMap(neededKeys) 与全量 buildFactorMap 逐键对拍：
//        · 主包全部买腿 condition 引用键（92 键）逐键 Object.is 一致
//        · 全部 FA 因子键集合（neededKeys=全键）走完整分支与全量逐键一致
//        · 混合 roster（famous/smart/notorious/sybil/cheatCrew/behavior）真实状态
//        · TRIGGER_CHEAP_KEYS 廉价预筛键全部与全量同值
//        · preFilter 出窗两侧同 null
//   C. BacktestEngine._runBuyEvaluation 触发子集接线行为（用 trigger map + triggerOnly；
//      status=bought 仍全量；无 _buyTriggerKeys 时回退全量；第三批 cheap 预筛 skip/continue/异常回退）
//   D. StrategyEngine.mayTrigger 过滤语义（excludeIds / buyPhase / maxExecutions / 冷却 / 动作）
// 用法：node test/_test_backtest_trigger_factor_subset.cjs
'use strict';
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
const { StrategyEngine } = require(path.join(ROOT, 'src/strategies/StrategyEngine.js'));
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
const { BacktestEngine } = require(path.join(ROOT, 'src/trading-engine/implementations/BacktestEngine.js'));

let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.stack || e.message}`); }
}
async function checkAsync(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.stack || e.message}`); }
}

const T0 = 1758500000000;
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
let seq = 0;
function mkTick(token, ts, isBuy, priceBnb, bnb, wallet, block, tokenAmount) {
  return {
    token_address: token, trade_type: isBuy ? 'buy' : 'sell',
    trader_address: wallet, sender_address: wallet,
    price_bnb: priceBnb, price_usd: priceBnb > 0 ? priceBnb * 600 : null,
    bnb_amount: bnb, token_amount: tokenAmount, block_number: block,
    timestamp: ts, tx_hash: '0x' + (++seq).toString(16).padStart(12, '0'),
    log_index: seq, price_outlier: false,
  };
}
function makeSequence() {
  const rng = mulberry32(20261215);
  const token = '0x' + 'a'.repeat(40);
  const wallets = Array.from({ length: 8 }, (_, i) => '0x' + (i + 1).toString(16).padStart(40, '0'));
  const ticks = [];
  let ts = T0, block = 100000, price = 5.5e-9;
  for (let i = 0; i < 260; i++) {
    if (i === 120) ts += 35000; // 一段静默（quietSpan/quietSurge 相关键）
    const drift = (rng() - 0.45) * 0.09;
    price = Math.max(price * (1 + drift), 1e-10);
    const bnb = Math.round((0.002 + rng() * 1.2) * 1e6) / 1e6;
    const isBuy = rng() < 0.58;
    const w = wallets[Math.floor(rng() * wallets.length)];
    const amt = Math.round(bnb / Math.max(price, 1e-12) * 1e6) / 1e6;
    ticks.push(mkTick(token, ts, isBuy, price, bnb, w, block, amt));
    ts += Math.round(rng() < 0.2 ? rng() * 800 : 300 + rng() * 1600);
    if (rng() < 0.45) block++;
  }
  return { token, ticks, wallets };
}
function packKeys() {
  const keys = new Set();
  for (const l of PACK_DEFINITION.buyLegs) {
    if (!l.condition) continue;
    for (const k of ConditionEvaluator.collectFactorKeys(l.condition)) keys.add(k);
  }
  return keys;
}

(async () => {
  console.log('A. ConditionEvaluator.collectFactorKeys');
  check('A1 AND/OR + IS NULL + 字符串字面量 + 数值字面量', () => {
    const ks = ConditionEvaluator.collectFactorKeys(
      "a >= 1 AND (b IS NULL OR c != 'flap') AND d == 2 AND e IS NOT NULL AND f > -0.5 AND g == h");
    assert.deepStrictEqual([...ks].sort(), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
  });
  check('A2 接受已解析 AST（AST 输入，与字符串同键集）', () => {
    const ce = new ConditionEvaluator();
    const s = 'tokenAgeSec >= 15 AND actTotalBnb >= 2.5';
    const ast = ce.parseCondition(s);
    assert.deepStrictEqual([...ConditionEvaluator.collectFactorKeys(ast)].sort(), ['actTotalBnb', 'tokenAgeSec']);
    assert.deepStrictEqual([...ConditionEvaluator.collectFactorKeys(s)].sort(), ['actTotalBnb', 'tokenAgeSec']);
  });

  check('A3 evaluateTri 三值逻辑真值表与二值语义一致', () => {
    const ce = new ConditionEvaluator();
    const known = new Set(['a', 'b', 'c', 'platform', 'n']);
    const factors = { a: 1, b: 2, c: null, n: 5, platform: 'flap' };
    // 确定真/假
    assert.strictEqual(ce.evaluateTri('a >= 1', factors, known), true);
    assert.strictEqual(ce.evaluateTri('a < 0', factors, known), false);
    // 未知键 → null（除非被确定子句短路）
    assert.strictEqual(ce.evaluateTri('missing > 1', factors, known), null);
    assert.strictEqual(ce.evaluateTri('missing IS NULL', factors, known), null);
    assert.strictEqual(ce.evaluateTri('missing IS NOT NULL', factors, known), null);
    assert.strictEqual(ce.evaluateTri('missing > 1 AND a < 0', factors, known), false, 'UNKNOWN AND false → false');
    assert.strictEqual(ce.evaluateTri('a < 0 AND missing > 1', factors, known), false);
    assert.strictEqual(ce.evaluateTri('missing > 1 AND a >= 1', factors, known), null);
    assert.strictEqual(ce.evaluateTri('missing > 1 OR a >= 1', factors, known), true, 'UNKNOWN OR true → true');
    assert.strictEqual(ce.evaluateTri('a >= 1 OR missing > 1', factors, known), true);
    assert.strictEqual(ce.evaluateTri('missing > 1 OR a < 0', factors, known), null);
    assert.strictEqual(ce.evaluateTri('(missing > 1 OR a < 0) AND b == 2', factors, known), null);
    // 已知键值为 null：比较确定 false / IS NULL 确定 true（与 evaluate 一致）
    assert.strictEqual(ce.evaluateTri('c > 1', factors, known), false);
    assert.strictEqual(ce.evaluateTri('c IS NULL', factors, known), true);
    assert.strictEqual(ce.evaluateTri('c IS NOT NULL', factors, known), false);
    // 字符串等值/非等值运算符语义
    assert.strictEqual(ce.evaluateTri("platform != 'flap'", factors, known), false);
    assert.strictEqual(ce.evaluateTri("platform == 'flap'", factors, known), true);
    assert.strictEqual(ce.evaluateTri("platform > 'a'", factors, known), false);
    // 已知/未知组合：全键就绪时 evaluateTri 必须与 evaluate 逐位一致（随机布尔组合）
    const conds = [
      "a >= 1 AND b < 3 OR c IS NULL",
      "(missing1 >= 2 OR missing2 <= 4) AND platform == 'flap'",
      "missing3 != 0 AND (a == 1 OR b == 99)",
      "c IS NOT NULL AND missing4 >= 1 OR (b <= 2 AND a > 0)",
    ];
    for (const cond of conds) {
      const tri = ce.evaluateTri(cond, factors, known);
      const fullEval = ce.evaluate(cond, factors);
      if (tri !== null) assert.strictEqual(tri, fullEval, `cond=${cond}`);
    }
    // 全键已知（known=所有引用键）时与 evaluate 相同
    const all = new Set(['a', 'b', 'c', 'platform', 'missing1', 'missing2', 'missing3', 'missing4']);
    for (const cond of conds) {
      assert.strictEqual(ce.evaluateTri(cond, factors, all), ce.evaluate(cond, factors), cond);
    }
  });

  console.log('B. FA.buildTriggerFactorMap 与全量逐键对拍');
  const { token, ticks, wallets } = makeSequence();
  // 注入全部相关名单（走真实名单分支）
  FA.setSmartBotWalletsForTest(new Set([wallets[0]]));
  FA.setSniperWalletsForTest(new Set([wallets[1]]));
  FA.setCopyWalletsForTest(new Set([wallets[0], wallets[2]]));
  FA.setFamousCopyWalletsForTest(new Set([wallets[0], wallets[1], wallets[2]]));
  FA.setNotoriousWalletsForTest(new Set([wallets[1]]));
  FA.setSmartMoneyWalletsForTest(new Set([wallets[0], wallets[3]]));
  FA.setMachineWalletsForTest(new Set([wallets[2]]));
  FA.setCheatCrewWalletsForTest(new Set([wallets[4]]));
  FA.setSybilClustersForTest(new Set([wallets[1], wallets[2], wallets[3]]));
  FA.setFamousBehaviorGroupsForTest(new Map([
    [wallets[0], 'scalper'], [wallets[1], 'swing'], [wallets[2], 'holder'], [wallets[3], 'partial'],
  ]));

  const fa = new FA({}, { info() {}, warn() {}, error() {} });
  fa.registerToken(token, { createdAtMs: T0 - 5000, totalSupply: 1e9, symbol: 'SUB', creatorAddress: wallets[0] });
  const keys = packKeys();
  check('B1 主包买腿触发键并集非空（T370 买腿精简后 8 腿，当前 56 键；仍远小于全量 388+ 键）', () => assert.ok(keys.size >= 40 && keys.size < 200, `keys=${keys.size}`));

  const samples = [];
  ticks.forEach((tk, i) => {
    fa.processTick(tk, { emitFactors: false });
    if ([40, 90, 130, 180, 230, ticks.length - 1].includes(i)) samples.push({ ts: tk.timestamp, i });
  });

  check('B2 主包触发键子集：每个采样点逐键 Object.is 等于全量', () => {
    for (const { ts, i } of samples) {
      const full = fa.buildFactorMap(token, ts);
      const sub = fa.buildTriggerFactorMap(token, ts, keys);
      assert.ok(full && sub, `i=${i} map null`);
      // 2026-12-17 提速第四批锁：真子集快速路径只造被引用键（旧路径恒 384+ 键大对象）
      assert.strictEqual(Object.keys(sub).length, keys.size, '子集快速路径只返回 neededKeys');
      for (const k of keys) {
        assert.ok(Object.is(full[k], sub[k]), `i=${i} key=${k} full=${String(full[k])} sub=${String(sub[k])}`);
      }
      // 子集未要求的大体积尾部键可缺席/为默认，但触发键必须都在对象上
      for (const k of keys) assert.ok(Object.prototype.hasOwnProperty.call(sub, k), `missing key ${k}`);
    }
  });
  check('B3 所有 FA 因子键作为 neededKeys（完整分支）：所有共有键逐位等于全量', () => {
    const allKeys = fa.getFactorKeys();
    for (const { ts, i } of samples.slice(0, 3)) {
      const full = fa.buildFactorMap(token, ts);
      const sub = fa.buildTriggerFactorMap(token, ts, allKeys);
      for (const k of Object.keys(full)) {
        if (!Object.is(full[k], sub[k])) throw new Error(`i=${i} key=${k} full=${String(full[k])} sub=${String(sub[k])}`);
      }
      for (const k of Object.keys(sub)) {
        if (!Object.is(full[k], sub[k])) throw new Error(`i=${i} extra key=${k} full=${String(full[k])} sub=${String(sub[k])}`);
      }
    }
  });
  check('B4 关键分组键单独按需（跳过组被需要时仍逐位一致）', () => {
    const extra = [
      'buyCount60s', 'tinyBuySharePct60s', 'crashSpeedPctPerSec', 'risePct5m', 'riseVel5m',
      'fallLegSecFlex', 'fallLegSecFlexAfterEntry', 'tradesNetBuyRatioLongWin',
      'bundleClusterHoldCircPct', 'top2BundleClusterHoldCircPct', 'evenClusterGroups',
      'bundledAvgTradeBnb300', 'bundledEffBuyers300', 'maxBlockBuyCircPct', 'maxBlockBuyWallets',
      'postSweepMedBlockBuyBnb', 'bigHolderPresent', 'bigHolderTotal', 'bigHolderShare',
      'counterpartyOverlapRate', 'counterpartyOverlapVolume', 'rsi14Sec', 'rsi9Bar5mRt',
      'famousBuySharePct', 'famousHoldSharePct', 'famousScalperBuyN', 'famousHolderBuyN',
      'smartCopyWalletCircPct', 'smartBigPosRemainPct', 'sybilClusterHolderCircPct',
      'holdersExSybil', 'buyVolumeBnbExSybil', 'cheatCrewBuyBnb', 'marketNewbornCount1h',
      'trendTotalReturn', 'trendSlope', 'holderTrendGrowthRatio', 'holderTrendSlopeExSniper',
      'crowdWallets30s', 'machineNetBuy180', 'washWalletCount', 'recentBlockDropPct', 'postPeakLiqPct',
      'riseConcentrationEndPct', 'riseLegTailJumpSharePct', 'swingDirSwitchN',
      'fallLegDepthPctAfterEntry', 'fallLegMaxDrop3sPct', 'legMaxGapSec', 'legGapRatioPct',
      'narrativeRating', 'cheatGrade', 'cheatBlocked', 'gmgnEntryChecked', 'issuerAccountState',
      'quoteToken', 'graduationProgress',
    ];
    const set = new Set(extra);
    for (const { ts, i } of samples.slice(0, 3)) {
      const full = fa.buildFactorMap(token, ts);
      const sub = fa.buildTriggerFactorMap(token, ts, set);
      for (const k of extra) {
        assert.ok(Object.is(full[k], sub[k]), `i=${i} key=${k} full=${String(full[k])} sub=${String(sub[k])}`);
      }
    }
  });
  check('B5 单独只要 maxBlockBuyCircPct（bundle 快路径）与全量同值', () => {
    for (const { ts } of samples) {
      const full = fa.buildFactorMap(token, ts);
      const sub = fa.buildTriggerFactorMap(token, ts, new Set(['maxBlockBuyCircPct']));
      assert.ok(Object.is(full.maxBlockBuyCircPct, sub.maxBlockBuyCircPct));
    }
  });
  check('B6b 低成本预筛键集 TRIGGER_CHEAP_KEYS：全部键存在且与全量逐键 Object.is 一致（含 secSinceOrganicShape 强制 12 有机依赖键）', () => {
    const cheapList = FA.TRIGGER_CHEAP_KEYS;
    assert.ok(Array.isArray(cheapList) && cheapList.length >= 60, `cheap=${cheapList.length}`);
    const cheapSet = new Set(cheapList);
    // P-20261223-0927-mm-early-organic-absorption：cheap 集含 secSinceOrganicShape → 子集路径强制物化 12 有机依赖键
    const expectKeys = new Set([...cheapSet, ...FA.ORGANIC_SHAPE_DEPENDENCY_KEYS]);
    for (const { ts, i } of samples) {
      const full = fa.buildFactorMap(token, ts);
      for (const k of cheapList) assert.ok(Object.prototype.hasOwnProperty.call(full, k), `cheap key missing from full: ${k}`);
      const cheap = fa.buildTriggerFactorMap(token, ts, cheapSet);
      assert.strictEqual(Object.keys(cheap).length, expectKeys.size, 'cheap 快速路径只返回 neededKeys ∪ 12 有机依赖键');
      for (const k of expectKeys) {
        assert.ok(Object.is(full[k], cheap[k]), `i=${i} cheap key=${k} full=${String(full[k])} cheap=${String(cheap[k])}`);
      }
    }
  });
  check('B6 preFilter 出窗：全量与子集同返回 null（且计数口径相同）', () => {
    const fa2 = new FA({}, { info() {}, warn() {}, error() {} });
    fa2.registerToken(token, { createdAtMs: T0 - 5000, totalSupply: 1e9 });
    fa2.processTick(ticks[0], { emitFactors: false });
    fa2.setPreFilter([{ minAgeMinutes: 0.5, maxAgeMinutes: 2 }]);
    const tsOut = T0 + 5 * 60 * 1000;
    assert.strictEqual(fa2.buildTriggerFactorMap(token, tsOut, keys), null);
    assert.strictEqual(fa2.buildFactorMap(token, tsOut), null);
    assert.strictEqual(fa2.getPreFilterSkipped(), 2);
  });

  check('B7 P-20261223-0157 quoteToken/graduationProgress：子集快路径逐键一致；P41 全触发键集落快清单（不回落完整构建）；cheap 含标量键不含活动环 actTotalBnb30s', () => {
    const { NEAR_GRADUATION_MM_CONDITION } = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
    const nearKeys = ConditionEvaluator.collectFactorKeys(NEAR_GRADUATION_MM_CONDITION);
    assert.ok(nearKeys.has('quoteToken') && nearKeys.has('graduationProgress') && nearKeys.has('platform'));
    const cheapSet = new Set(FA.TRIGGER_CHEAP_KEYS);
    assert.ok(cheapSet.has('quoteToken') && cheapSet.has('graduationProgress'), 'cheap 缺标量键 quoteToken/graduationProgress');
    assert.strictEqual(cheapSet.has('actTotalBnb30s'), false, 'cheap 契约不扫活动环（actTotalBnb30s 留子集快路径）');
    const nearCheapKeys = new Set([...nearKeys].filter((k) => cheapSet.has(k)));
    assert.deepStrictEqual([...nearCheapKeys].sort(), ['devSelfBuySupplyPct', 'graduationProgress', 'platform', 'quoteToken']);
    for (const { ts, i } of samples.slice(0, 2)) {
      const full = fa.buildFactorMap(token, ts);
      // quoteToken 在 _SUBSET_FAST_KEY_LIST → 单键走子集快路径，只返回 1 键且与全量同值
      const subQt = fa.buildTriggerFactorMap(token, ts, new Set(['quoteToken']));
      assert.strictEqual(Object.keys(subQt).length, 1, `i=${i} quoteToken 子集快路径只返回 1 键`);
      assert.ok(Object.is(full.quoteToken, subQt.quoteToken), `i=${i} quoteToken full=${full.quoteToken} sub=${subQt.quoteToken}`);
      // P41 触发键集：graduationProgress 已补入 _SUBSET_FAST_KEY_LIST → 子集快路径（不再回落完整构建），逐键一致且只返回所需键
      assert.strictEqual(fa._canUseSubsetFactorMap(nearKeys), true);
      const subNear = fa.buildTriggerFactorMap(token, ts, nearKeys);
      assert.strictEqual(Object.keys(subNear).length, nearKeys.size, `i=${i} P41 子集快路径只返回 ${nearKeys.size} 个请求键`);
      for (const k of nearKeys) assert.ok(Object.is(full[k], subNear[k]), `i=${i} near key=${k} full=${String(full[k])} sub=${String(subNear[k])}`);
      // cheap 键表（P41 相关标量键）同样走子集快路径且与全量一致
      const cheapNear = fa.buildTriggerFactorMap(token, ts, nearCheapKeys);
      assert.strictEqual(Object.keys(cheapNear).length, nearCheapKeys.size);
      for (const k of nearCheapKeys) assert.ok(Object.is(full[k], cheapNear[k]), `i=${i} cheap near key=${k}`);
    }
  });
  console.log('C. BacktestEngine._runBuyEvaluation 触发子集接线');
  const mkEvalEngine = ({ buyTriggerKeys, tokenOverrides = {}, aggOverrides = {} } = {}) => {
    const e = Object.create(BacktestEngine.prototype);
    const calls = { trigger: 0, full: 0, evalOpts: null };
    e.metrics = { debounceFired: 0 };
    e._perf = { fireCalls: 0, fireBuild: 0, fireEval: 0, fireCheapBuild: 0, fireCheapEval: 0, fireCheapSkip: 0 };
    e._buyTriggerKeys = buyTriggerKeys;
    e._tokenPool = { getToken: () => ({ token: '0xabc', symbol: 'T', status: 'monitoring', ...tokenOverrides }) };
    e._buyingTokens = new Set();
    e._tokenBlacklist = new Map();
    e._tokenLocks = new Set();
    e._cumLossLockPct = null;
    e._cumLossTotals = new Map();
    e._inflightEvals = new Set();
    e._factorAggregator = {
      buildFactorMap: () => { calls.full++; return { full: true }; },
      buildTriggerFactorMap: (addr, ts, ks) => { calls.trigger++; calls.ks = ks; return { trig: true }; },
      ...aggOverrides,
    };
    e._evaluateBuyPath = async (token, factors, tick, fireTs, opts) => { calls.evalOpts = opts; calls.factors = factors; return { success: false }; };
    return { e, calls };
  };
  await checkAsync('C1 有 _buyTriggerKeys：未持仓 fire 走 buildTriggerFactorMap 并传 triggerOnly', async () => {
    const { e, calls } = mkEvalEngine({ buyTriggerKeys: new Set(['tokenAgeSec', 'tradeCount']) });
    await e._runBuyEvaluation('0xabc', {}, 1000);
    assert.strictEqual(calls.trigger, 1); assert.strictEqual(calls.full, 0);
    assert.deepStrictEqual(calls.evalOpts, { triggerOnly: true });
    assert.deepStrictEqual(calls.factors, { trig: true });
    assert.strictEqual(e._perf.fireBuild >= 0, true);
  });
  await checkAsync('C2 无 _buyTriggerKeys：回退全量 buildFactorMap（存量/桩兼容）', async () => {
    const { e, calls } = mkEvalEngine({ buyTriggerKeys: null });
    await e._runBuyEvaluation('0xabc', {}, 1000);
    assert.strictEqual(calls.trigger, 0); assert.strictEqual(calls.full, 1);
    assert.deepStrictEqual(calls.evalOpts, {});
    assert.deepStrictEqual(calls.factors, { full: true });
  });
  await checkAsync('C3 status=bought：即使有 _buyTriggerKeys 仍走全量（保留 peak side-effect）', async () => {
    const { e, calls } = mkEvalEngine({ buyTriggerKeys: new Set(['tokenAgeSec']), tokenOverrides: { status: 'bought' } });
    await e._runBuyEvaluation('0xabc', {}, 1000);
    assert.strictEqual(calls.trigger, 0); assert.strictEqual(calls.full, 1);
    assert.strictEqual(calls.evalOpts, null);
  });

  const mkBuyPathEngine = (agg, triggerMap) => {
    const e = {
      _experimentId: 'exp-subset',
      _buyingTokens: new Set(),
      _perf: { fireEval: 0, fireFullCount: 0, fireFullBuild: 0 },
      _factorAggregator: agg,
      _strategyEngine: {
        evaluate: () => ({ id: 's1', name: 'leg1', narrativeCallCondition: null }),
      },
      _signalGateReal: false,
      _sgExcludedIds: null,
      _premiseEnabled: false,
      _buySignalThrottle: {
        admit: (addr, now, tradeCount) => { e._seededTradeCount = tradeCount; return { ok: false, reason: 'stop-after-seed' }; },
      },
      logger: { info() {}, warn() {}, error() {} },
    };
    return e;
  };
  await checkAsync('C4 _evaluateBuyPath triggerOnly：有腿触发后才重建完整因子表（full map 供 T110/后续链）', async () => {
    const calls = { full: 0 };
    const fullMap = { currentPrice: 2, earlyReturn: 0, age: 1, tradeCount: 7, full: true };
    const agg = {
      buildFactorMap: () => { calls.full++; return fullMap; },
      clearBuyFire() {},
    };
    const e = mkBuyPathEngine(agg);
    const trig = { currentPrice: 1, earlyReturn: 0, age: 1, tradeCount: 99, trig: true };
    const token = { token: '0xabc', chain: 'bsc', symbol: 'T', strategyExecutions: { s1: { count: 0 } } };
    const r = await BacktestEngine.prototype._evaluateBuyPath.call(e, token, trig, {}, 1000, { triggerOnly: true });
    assert.strictEqual(r.success, false);
    assert.strictEqual(calls.full, 1, '触发后必须补建一次全量');
    assert.strictEqual(e._seededTradeCount, 7, '后续链路应拿到全量因子表（tradeCount=7 而非子集 99）');
    assert.strictEqual(e._perf.fireFullCount, 1);
  });
  await checkAsync('C5 _evaluateBuyPath 非 triggerOnly：不再二次重建（原行为）', async () => {
    const calls = { full: 0 };
    const agg = { buildFactorMap: () => { calls.full++; return {}; }, clearBuyFire() {} };
    const e = mkBuyPathEngine(agg);
    const token = { token: '0xabc', chain: 'bsc', symbol: 'T', strategyExecutions: { s1: { count: 0 } } };
    const r = await BacktestEngine.prototype._evaluateBuyPath.call(
      e, token, { currentPrice: 1, earlyReturn: 0, age: 1, tradeCount: 3 }, {}, 1000, {});
    assert.strictEqual(r.success, false);
    assert.strictEqual(calls.full, 0);
    assert.strictEqual(e._seededTradeCount, 3);
  });

  await checkAsync('C6 低成本预筛：mayTrigger=false 时跳过触发子集构建与评估', async () => {
    const { e, calls } = mkEvalEngine({ buyTriggerKeys: new Set(['tokenAgeSec', 'tradeCount']) });
    e._triggerCheapKeys = new Set(['tokenAgeSec']);
    let cheapCalls = 0, mayCalls = 0, evalCalls = 0;
    const origBuild = e._factorAggregator.buildTriggerFactorMap;
    e._factorAggregator.buildTriggerFactorMap = (addr, ts, ks) => {
      if (ks === e._triggerCheapKeys) { cheapCalls++; return { tokenAgeSec: 5 }; }
      return origBuild(addr, ts, ks);
    };
    e._strategyEngine = {
      mayTrigger: (factors, addr, ts, tk, action, opts, known) => {
        mayCalls++; assert.strictEqual(known, e._triggerCheapKeys); return false;
      },
      evaluate: () => { evalCalls++; return null; },
    };
    e._signalGateReal = false; e._sgExcludedIds = null;
    await e._runBuyEvaluation('0xabc', {}, 1000);
    assert.strictEqual(cheapCalls, 1);
    assert.strictEqual(mayCalls, 1);
    assert.strictEqual(calls.trigger, 0, 'mayTrigger=false 不应再构建触发子集');
    assert.strictEqual(evalCalls, 0);
    assert.strictEqual(e._perf.fireCheapSkip, 1);
    assert.strictEqual(e._perf.fireCheapBuild >= 0, true);
    assert.strictEqual(e._perf.fireCheapEval >= 0, true);
  });
  await checkAsync('C7 低成本预筛：mayTrigger=true 时继续触发子集构建，预筛失败保守回退', async () => {
    const { e, calls } = mkEvalEngine({ buyTriggerKeys: new Set(['tokenAgeSec', 'tradeCount']) });
    e._triggerCheapKeys = new Set(['tokenAgeSec']);
    const origBuild = e._factorAggregator.buildTriggerFactorMap;
    e._factorAggregator.buildTriggerFactorMap = (addr, ts, ks) => {
      if (ks === e._triggerCheapKeys) return { tokenAgeSec: 5 };
      return origBuild(addr, ts, ks);
    };
    e._strategyEngine = {
      mayTrigger: () => true,
      evaluate: () => null,
    };
    e._signalGateReal = false; e._sgExcludedIds = null;
    await e._runBuyEvaluation('0xabc', {}, 1000);
    assert.strictEqual(calls.trigger, 1);
    assert.strictEqual(e._perf.fireCheapSkip, 0);
    // mayTrigger 抛异常 → 保守按可能触发继续
    const r2 = mkEvalEngine({ buyTriggerKeys: new Set(['tokenAgeSec']) });
    r2.e._triggerCheapKeys = new Set(['tokenAgeSec']);
    const orig2 = r2.e._factorAggregator.buildTriggerFactorMap;
    r2.e._factorAggregator.buildTriggerFactorMap = (addr, ts, ks) => {
      if (ks === r2.e._triggerCheapKeys) return { tokenAgeSec: 5 };
      return orig2(addr, ts, ks);
    };
    r2.e._strategyEngine = { mayTrigger: () => { throw new Error('boom'); }, evaluate: () => null };
    r2.e._signalGateReal = false; r2.e._sgExcludedIds = null;
    await r2.e._runBuyEvaluation('0xabc', {}, 1000);
    assert.strictEqual(r2.calls.trigger, 1, '异常保守走触发子集');
  });
  check('D. StrategyEngine.mayTrigger 过滤语义与 evaluate 共用', () => {
    const se = Object.create(StrategyEngine.prototype);
    se._evaluator = new ConditionEvaluator();
    se._strategies = [
      { id: 's1', action: 'buy', enabled: true, condition: 'missingExpensive >= 1' },
      { id: 's2', action: 'buy', enabled: true, condition: 'tokenAgeSec >= 15' },
    ];
    const cheap = { tokenAgeSec: 5 };
    const known = new Set(['tokenAgeSec']);
    // 两条腿：s1 未知（可能）、s2 确定 false → 仍 possible
    assert.strictEqual(se.mayTrigger(cheap, '0xabc', 1000, {}, 'buy', null, known), true);
    // 排除 s1 → s2 false → 全部确定 false
    assert.strictEqual(se.mayTrigger(cheap, '0xabc', 1000, {}, 'buy', { excludeStrategyIds: new Set(['s1']) }, known), false);
    // buyPhase 路由：repeat 腿在 completedPairs=0 时不可见
    se._strategies = [{ id: 'r1', action: 'buy', enabled: true, buyPhase: 'repeat', condition: 'missingExpensive >= 1' }];
    assert.strictEqual(se.mayTrigger(cheap, '0xabc', 1000, { completedPairs: [] }, 'buy', null, known), false);
    assert.strictEqual(se.mayTrigger(cheap, '0xabc', 1000, { completedPairs: [{}] }, 'buy', null, known), true);
    // maxExecutions 已达上限 / 冷却中 → 跳过
    se._strategies = [{ id: 'x1', action: 'buy', enabled: true, maxExecutions: 1, condition: 'missingExpensive >= 1' }];
    assert.strictEqual(se.mayTrigger(cheap, '0xabc', 1000, { strategyExecutions: { x1: { count: 1 } } }, 'buy', null, known), false);
    se._strategies = [{ id: 'x2', action: 'buy', enabled: true, cooldownSec: 10, condition: 'missingExpensive >= 1' }];
    assert.strictEqual(se.mayTrigger(cheap, '0xabc', 1000, { strategyExecutions: { x2: { lastExecuted: 0 } } }, 'buy', null, known), false);
    assert.strictEqual(se.mayTrigger(cheap, '0xabc', 20000, { strategyExecutions: { x2: { lastExecuted: 0 } } }, 'buy', null, known), true);
    // 动作过滤
    se._strategies = [{ id: 'a1', action: 'sell', enabled: true, condition: 'missingExpensive >= 1' }];
    assert.strictEqual(se.mayTrigger(cheap, '0xabc', 1000, {}, 'buy', null, known), false);
  });

  // 复位静态名单（防同进程后续测试串扰）
  FA.setSmartBotWalletsForTest(null); FA.setSniperWalletsForTest(null);
  FA.setCopyWalletsForTest(null); FA.setFamousCopyWalletsForTest(null);
  FA.setNotoriousWalletsForTest(null); FA.setSmartMoneyWalletsForTest(null);
  FA.setMachineWalletsForTest(null); FA.setCheatCrewWalletsForTest(null);
  FA.setSybilClustersForTest(null); FA.setFamousBehaviorGroupsForTest(null);

  console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
  process.exit(failed > 0 ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
