#!/usr/bin/env node
// 回测买触发因子子集单测（2026-12-15 回测提速第二批；零 DB 零网络）
//   A. ConditionEvaluator.collectFactorKeys：AND/OR / IS NULL / 数值字面量 / 字符串右操作数 / 右操作数因子
//   B. FA.buildTriggerFactorMap(neededKeys) 与全量 buildFactorMap 逐键对拍：
//        · 主包全部买腿 condition 引用键（92 键）逐键 Object.is 一致
//        · 全部 FA 因子键集合（neededKeys=全键）走完整分支与全量逐键一致
//        · 混合 roster（famous/smart/notorious/sybil/cheatCrew/behavior）真实状态
//        · preFilter 出窗两侧同 null
//   C. BacktestEngine._runBuyEvaluation 触发子集接线行为（用 trigger map + triggerOnly；
//      status=bought 仍全量；无 _buyTriggerKeys 时回退全量）
// 用法：node test/_test_backtest_trigger_factor_subset.cjs
'use strict';
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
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
  check('B1 主包买腿触发键并集非空（当前 92 键）', () => assert.ok(keys.size >= 80, `keys=${keys.size}`));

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

  console.log('C. BacktestEngine._runBuyEvaluation 触发子集接线');
  const mkEvalEngine = ({ buyTriggerKeys, tokenOverrides = {}, aggOverrides = {} } = {}) => {
    const e = Object.create(BacktestEngine.prototype);
    const calls = { trigger: 0, full: 0, evalOpts: null };
    e.metrics = { debounceFired: 0 };
    e._perf = { fireCalls: 0, fireBuild: 0, fireEval: 0 };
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

  // 复位静态名单（防同进程后续测试串扰）
  FA.setSmartBotWalletsForTest(null); FA.setSniperWalletsForTest(null);
  FA.setCopyWalletsForTest(null); FA.setFamousCopyWalletsForTest(null);
  FA.setNotoriousWalletsForTest(null); FA.setSmartMoneyWalletsForTest(null);
  FA.setMachineWalletsForTest(null); FA.setCheatCrewWalletsForTest(null);
  FA.setSybilClustersForTest(null); FA.setFamousBehaviorGroupsForTest(null);

  console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
  process.exit(failed > 0 ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
