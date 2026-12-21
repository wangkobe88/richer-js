#!/usr/bin/env node
'use strict';
// T313 续六：块级柔性下跌腿（fallLegSecFlex* / fallLegDepthPctFlex*）零 DB 零网络单测
// 覆盖：
//   1) AI 0x6f01 事故现场反证（同块 MEV 夹子先买 +8.9% 后卖回原价：原逐笔 5% 重置成 0s/9%，柔性块级 8% 不断腿）
//   2) 轻度跨块回弹（<8%）不断腿 vs 实质回弹（≥8%）正常重置
//   3) AfterEntry 语义（新腿全腿算 / 旧腿延续只算买入后新增 / 无持仓锚 null / 上涨中 0·null）
//   4) factorParams.flexFallSwingPct 可覆盖
//   5) sell-gate-layer：柔性腿签名命中 downtrendLeg（famous/smart 豁免 + T257b 确认豁免读柔性两键）；存量腿仍读原两键
//   6) classifyExitKind 认出柔性腿为 'downtrend'；getFactorKeys 探针与 FactorBuilder 透传
const assert = require('assert');
const FA = require('../src/services/FourMemeFactorAggregator.js');
const { buildFactorValuesForTimeSeries } = require('../src/trading-engine/core/FactorBuilder.js');
const SGL = require('../src/trading-engine/core/sell-gate-layer.js');
const { classifyExitKind } = require('../src/trading-engine/core/stall-sell-leg.js');
const { ConditionEvaluator } = require('../src/strategies/ConditionEvaluator.js');

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}

function mkFA(fp) {
  return new FA({ fourmemeWs: { maxTrackedTokens: 1000, ...(fp ? { factorParams: fp } : {}) }, maintainClassifierTracks: false }, null);
}
function tick(addr, { type = 'sell', blk, li = 1, ts, price, bnb = 0.2, w = '0xw1' }) {
  return {
    token_address: addr, trade_type: type, trader_address: w, sender_address: w,
    price_bnb: price, bnb_amount: bnb, token_amount: bnb / price,
    block_number: blk, log_index: li, timestamp: ts, tx_hash: `0x${blk}_${li}`, platform: 'flap',
  };
}

console.log('A. AI 0x6f01 同块夹子事故现场反证');
check('A1 同块夹子(+8.9% 买后立刻卖回)：原 fallLeg 重置为 0s/小跌幅，柔性 fallLegFlex 不断腿', () => {
  const fa = mkFA();
  const a = '0x6f01000000000000000000000000000000007777';
  const t0 = 1700000000000;
  fa.registerToken(a, { createdAtMs: t0, totalSupply: 1e9, symbol: 'AI', platform: 'flap' });
  // 发行价 0.5e-8 起涨到买点 1.6e-8（t+1s）再冲到峰 2.0e-8（t+2s）
  fa.processTick(tick(a, { type: 'buy', blk: 99, li: 1, ts: t0, price: 0.5e-8 }), { emitFactors: false });
  fa.processTick(tick(a, { type: 'buy', blk: 100, li: 1, ts: t0 + 1000, price: 1.6e-8 }), { emitFactors: false });
  fa.setBuyState(a, { buyTime: t0 + 1000, buyPriceBnb: 1.6e-8, boughtByPointType: 'market_maker_rhythm_pit' });
  fa.processTick(tick(a, { type: 'buy', blk: 102, li: 1, ts: t0 + 2000, price: 2.0e-8 }), { emitFactors: false });
  // t+6s..t+14s 连续砸到 1.0e-8（跌幅 50%，腿龄 12s）
  fa.processTick(tick(a, { type: 'sell', blk: 110, li: 1, ts: t0 + 6000, price: 1.5e-8 }), { emitFactors: false });
  fa.processTick(tick(a, { type: 'sell', blk: 118, li: 1, ts: t0 + 10000, price: 1.2e-8 }), { emitFactors: false });
  fa.processTick(tick(a, { type: 'sell', blk: 126, li: 1, ts: t0 + 14000, price: 1.0e-8 }), { emitFactors: false });
  // 同块 blk=126 出现 MEV 夹子：先买把价抬 +9% 到 1.09e-8，同块再卖回 1.0e-8
  fa.processTick(tick(a, { type: 'buy', blk: 126, li: 2, ts: t0 + 14000, price: 1.09e-8 }), { emitFactors: false });
  fa.processTick(tick(a, { type: 'sell', blk: 126, li: 3, ts: t0 + 14000, price: 1.0e-8 }), { emitFactors: false });
  // t+16s 再来一笔卖 0.99e-8
  fa.processTick(tick(a, { type: 'sell', blk: 130, li: 1, ts: t0 + 16000, price: 0.99e-8 }), { emitFactors: false });

  const f = fa.buildFactorMap(a, t0 + 16000);
  // 反证：原逐笔 5% 下跌腿被夹子重置，腿龄只剩 2s、深度只剩 ~9.2%
  assert.ok(f.fallLegSecAfterEntry <= 3 && f.fallLegDepthPctAfterEntry < 12, `原腿应被夹子重置，实际 ${f.fallLegSecAfterEntry}s/${f.fallLegDepthPctAfterEntry}%`);
  // 柔性块级下跌腿：同块夹子完全免疫，腿龄 14s（16-2）、深度 50.5%（从 2.0 跌到 0.99）
  assert.strictEqual(f.fallLegSecFlexAfterEntry, 14);
  assert.ok(Math.abs(f.fallLegDepthPctFlexAfterEntry - 50.5) < 0.2, `期望 ~50.5%，实际 ${f.fallLegDepthPctFlexAfterEntry}`);
});

console.log('B. 跨块轻度回弹(<8%)不断腿 vs 实质回弹(>=8%)正常重置 + factorParams 可覆盖');
check('B1 跨块轻度回弹 +6.5% (<8%)：原腿重置，柔性 8% 不断腿；随后实质反弹 +10% (>=8%)：柔性腿正常重置为 0', () => {
  const fa = mkFA();
  const a = '0xbbbb000000000000000000000000000000007777';
  const t0 = 1700000000000;
  fa.registerToken(a, { createdAtMs: t0, totalSupply: 1e9, symbol: 'B1', platform: 'flap' });
  fa.processTick(tick(a, { type: 'buy', blk: 99, ts: t0, price: 0.5e-8 }), { emitFactors: false });
  fa.processTick(tick(a, { type: 'buy', blk: 100, ts: t0 + 1000, price: 1.0e-8 }), { emitFactors: false });
  fa.setBuyState(a, { buyTime: t0 + 1000, buyPriceBnb: 1.0e-8, boughtByPointType: 'market_maker_rhythm_pit' });
  fa.processTick(tick(a, { type: 'buy', blk: 102, ts: t0 + 2000, price: 2.0e-8 }), { emitFactors: false });
  fa.processTick(tick(a, { type: 'sell', blk: 110, ts: t0 + 10000, price: 1.0e-8 }), { emitFactors: false });
  // 跨块轻度回弹 +6.5%（1.0 -> 1.065），再跌回 0.98
  fa.processTick(tick(a, { type: 'buy', blk: 112, ts: t0 + 12000, price: 1.065e-8 }), { emitFactors: false });
  fa.processTick(tick(a, { type: 'sell', blk: 114, ts: t0 + 14000, price: 0.98e-8 }), { emitFactors: false });
  const f1 = fa.buildFactorMap(a, t0 + 14000);
  assert.ok(f1.fallLegSecAfterEntry <= 2.5, `原 5% 腿应在 +6.5% 处重置，实际 ${f1.fallLegSecAfterEntry}`);
  assert.strictEqual(f1.fallLegSecFlexAfterEntry, 12);
  assert.ok(Math.abs(f1.fallLegDepthPctFlexAfterEntry - 51) < 0.2);

  // 随后实质反弹 +10%（0.98 -> 1.08）
  fa.processTick(tick(a, { type: 'buy', blk: 118, ts: t0 + 18000, price: 1.08e-8 }), { emitFactors: false });
  const f2 = fa.buildFactorMap(a, t0 + 18000);
  assert.strictEqual(f2.fallLegSecFlex, 0);
  assert.strictEqual(f2.fallLegSecFlexAfterEntry, 0);
  assert.strictEqual(f2.fallLegDepthPctFlexAfterEntry, null);
});

check('B2 factorParams.flexFallSwingPct 可覆盖为 12%（+10% 反弹不断腿）', () => {
  const fa = mkFA({ flexFallSwingPct: 12 });
  const a = '0xcccc000000000000000000000000000000007777';
  const t0 = 1700000000000;
  fa.registerToken(a, { createdAtMs: t0, totalSupply: 1e9, symbol: 'B2', platform: 'flap' });
  fa.processTick(tick(a, { type: 'buy', blk: 100, ts: t0 + 1000, price: 1.0e-8 }), { emitFactors: false });
  fa.setBuyState(a, { buyTime: t0 + 1000, buyPriceBnb: 1.0e-8, boughtByPointType: 'market_maker_rhythm_pit' });
  fa.processTick(tick(a, { type: 'buy', blk: 102, ts: t0 + 2000, price: 2.0e-8 }), { emitFactors: false });
  fa.processTick(tick(a, { type: 'sell', blk: 110, ts: t0 + 10000, price: 1.0e-8 }), { emitFactors: false });
  fa.processTick(tick(a, { type: 'buy', blk: 112, ts: t0 + 12000, price: 1.10e-8 }), { emitFactors: false });
  const f = fa.buildFactorMap(a, t0 + 12000);
  assert.strictEqual(f.fallLegSecFlexAfterEntry, 10);
});

console.log('C. AfterEntry 旧腿延续 & 无锚降级');
check('C1 买入前已跌 20%、买入后再跌 10% → 旧腿延续只算买入后新增 10%；无持仓锚 → AfterEntry null', () => {
  const fa = mkFA();
  const a = '0xdddd000000000000000000000000000000007777';
  const t0 = 1700000000000;
  fa.registerToken(a, { createdAtMs: t0, totalSupply: 1e9, symbol: 'C1', platform: 'flap' });
  fa.processTick(tick(a, { type: 'buy', blk: 100, ts: t0 + 1000, price: 2.0e-8 }), { emitFactors: false });
  fa.processTick(tick(a, { type: 'sell', blk: 105, ts: t0 + 5000, price: 1.6e-8 }), { emitFactors: false });
  // 无持仓锚时 AfterEntry 为 null
  const fPre = fa.buildFactorMap(a, t0 + 5000);
  assert.strictEqual(fPre.fallLegSecFlex, 4);
  assert.strictEqual(fPre.fallLegDepthPctFlex, 20);
  assert.strictEqual(fPre.fallLegSecFlexAfterEntry, null);
  assert.strictEqual(fPre.fallLegDepthPctFlexAfterEntry, null);
  // t+5s 买入（价 1.6e-8），t+10s 跌到 1.4e-8（全腿 30%，买入前已跌 20% → 买入后新增 10%）
  fa.setBuyState(a, { buyTime: t0 + 5000, buyPriceBnb: 1.6e-8, boughtByPointType: 'market_maker_rhythm_pit' });
  fa.processTick(tick(a, { type: 'sell', blk: 110, ts: t0 + 10000, price: 1.4e-8 }), { emitFactors: false });
  const fPost = fa.buildFactorMap(a, t0 + 10000);
  assert.strictEqual(fPost.fallLegSecFlex, 9);
  assert.strictEqual(fPost.fallLegSecFlexAfterEntry, 5);
  assert.strictEqual(fPost.fallLegDepthPctFlex, 30);
  assert.strictEqual(fPost.fallLegDepthPctFlexAfterEntry, 10);
});

console.log('D. 卖出过滤门柔性腿适配 & 签名兼容 & 探针/透传');
check('D1 sell-gate-layer：柔性腿命中 downtrendLeg，T257b 确认豁免读柔性两键；存量腿仍读原两键', () => {
  const flexLeg = { id: 'downtrendStopA', condition: 'marketCap >= 6 AND fallLegSecFlexAfterEntry >= 15 AND fallLegDepthPctFlexAfterEntry >= 15' };
  const oldLeg = { id: 'downtrendStopA', condition: 'marketCap >= 6 AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15' };
  const factors = {
    marketCap: 15, profitPercent: -10,
    sinceLastFamousBigBuySec: 5, recentFamousSellBnb: 0,          // famous 在场证据命中
    fallLegSecAfterEntry: 2, fallLegDepthPctAfterEntry: 8,         // 原腿刚被夹子重置 → 未达 T257b 确认线 15s·15%
    fallLegSecFlexAfterEntry: 35, fallLegDepthPctFlexAfterEntry: 40, // 柔性腿不断 → 达 T257b 确认线 15s·15%
  };
  const cfg = require('../src/trading-engine/core/factor-sell-filter').normalizeFactorSellFilterConfig({ enabled: true }).normalized;
  const rFlex = SGL.judgeSellGateLayer(cfg, factors, flexLeg);
  assert.strictEqual(rFlex.blocked, false, '柔性腿读柔性两键 35s/40% → T257b 下跌趋势确认且亏损豁免 famous_hold');
  assert.strictEqual(rFlex.gateLayer.rows.find((r) => r.id === 'famous_hold').exempt, 'downtrend_confirmed');
  assert.strictEqual(rFlex.gateLayer.rows.find((r) => r.id === 'famous_hold').triggerRule, 'T257 下跌趋势确认腿：不受本门管');
  const rOld = SGL.judgeSellGateLayer(cfg, factors, oldLeg);
  assert.strictEqual(rOld.blocked, false, '下跌腿签名本身豁免 famous_hold（T257 triggerRule）');
  assert.strictEqual(rOld.gateLayer.rows.find((r) => r.id === 'famous_hold').exempt, null, '存量腿仍读原两键 2s/8% → 未达 T257b 确认线（无确认豁免留痕）');
  assert.strictEqual(rOld.gateLayer.rows.find((r) => r.id === 'famous_hold').triggerRule, 'T257 下跌趋势确认腿：不受本门管');
});
check('D2 classifyExitKind / getFactorKeys / FactorBuilder / ConditionEvaluator 全兼容', () => {
  const cond = 'marketCap >= 6 AND fallLegSecFlexAfterEntry >= 15 AND fallLegDepthPctFlexAfterEntry >= 15';
  assert.strictEqual(classifyExitKind({ condition: cond }), 'downtrend');
  const keys = mkFA().getFactorKeys();
  for (const k of ['fallLegSecFlex', 'fallLegDepthPctFlex', 'fallLegSecFlexAfterEntry', 'fallLegDepthPctFlexAfterEntry']) {
    assert.ok(keys.has(k), '缺少键 ' + k);
  }
  const ev = new ConditionEvaluator();
  assert.strictEqual(ev.validateCondition(cond, keys).valid, true);
  const snap = buildFactorValuesForTimeSeries({ fallLegSecFlexAfterEntry: 14, fallLegDepthPctFlexAfterEntry: 50.5 });
  assert.strictEqual(snap.fallLegSecFlexAfterEntry, 14);
  assert.strictEqual(snap.fallLegDepthPctFlexAfterEntry, 50.5);
});

console.log(`_test_flex_fall_leg: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
