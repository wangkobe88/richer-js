#!/usr/bin/env node
/** T280g 捆绑拉盘作弊离场（2026-12-01 用户裁定 0x8ea194 案「两次连续大数量捆绑买入应该立即卖出」）
 *  零 DB 零网络：FA entryBundleBuyClusters 计数真值表 / 首买锚 / 小簇不计 / 快照透传 / 部署包腿在位 */
'use strict';
const assert = require('assert');
const path = require('path');
const FA = require(path.join(__dirname, '..', 'src', 'services', 'FourMemeFactorAggregator.js'));
const FactorBuilder = require(path.join(__dirname, '..', 'src', 'trading-engine', 'core', 'FactorBuilder.js'));
let passed = 0, failed = 0;
const check = (name, fn) => { try { fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e.message}`); } };
const T0 = 1790802000000;
let li = 0;
const mk = (ts, bn, bnb, w, buy = true) => ({ token_address: '0xt', trade_type: buy ? 'buy' : 'sell', trader_address: w, sender_address: null, price_bnb: 0.000001, price_usd: 0, bnb_amount: bnb, token_amount: 100000, block_number: bn, timestamp: ts, tx_hash: '0x' + (li++), log_index: li });

console.log('A. FA entryBundleBuyClusters 计数');
{
  const fa = new FA({ fourmemeWs: {} }, { info() {}, warn() {}, error() {} });
  fa.registerToken('0xt', { createdAtMs: T0, totalSupply: 1e9, symbol: 'B', creatorAddress: null });
  fa.processTick(mk(T0 + 1000, 100, 0.05, '0xa1'));
  fa.processTick(mk(T0 + 1100, 100, 0.04, '0xa2'));
  fa.processTick(mk(T0 + 2000, 101, 0.06, '0xa3'));
  check('A1 首买锚缺失（_bundleCountingSince=null）→ 簇全不计（0）', () => {
    assert.strictEqual(fa.buildFactorMap('0xt', T0 + 2500).entryBundleBuyClusters, 0);
  });
  fa.setBuyState('0xt', { buyPriceBnb: 0.000001, buyTime: T0 + 3000, buySignalAt: T0 + 3000, buyPriceUsd: null });
  fa.processTick(mk(T0 + 5000, 200, 0.10, '0xb1'));
  fa.processTick(mk(T0 + 5100, 200, 0.12, '0xb2'));
  fa.processTick(mk(T0 + 5200, 200, 0.11, '0xb3'));
  fa.processTick(mk(T0 + 5300, 200, 0.09, '0xb4'));
  fa.processTick(mk(T0 + 5400, 200, 0.08, '0xb5')); // 簇1：5 钱包异额 0.5B（同块聚合中）
  check('A2 同块聚合中不计数（flush 前后语义）', () => {
    assert.strictEqual(fa.buildFactorMap('0xt', T0 + 5500).entryBundleBuyClusters, 0);
  });
  fa.processTick(mk(T0 + 5600, 201, 0.02, '0xb6')); // flush 簇1
  check('A3 簇1 flush：5 钱包异额 0.5B ≥(5, 0.2) → 1（**不等额也认**——T147 等额检测漏检面补位）', () => {
    assert.strictEqual(fa.buildFactorMap('0xt', T0 + 5700).entryBundleBuyClusters, 1);
  });
  fa.processTick(mk(T0 + 7000, 202, 0.10, '0xc1'));
  fa.processTick(mk(T0 + 7100, 202, 0.10, '0xc2'));
  fa.processTick(mk(T0 + 7200, 202, 0.10, '0xc3'));
  fa.processTick(mk(T0 + 7300, 202, 0.08, '0xc4'));
  fa.processTick(mk(T0 + 7400, 202, 0.07, '0xc5'));
  fa.processTick(mk(T0 + 7500, 203, 0.01, '0xc6')); // flush 簇2
  check('A4 簇2 flush → 2（触发线=用户「两次连续」字面）', () => {
    assert.strictEqual(fa.buildFactorMap('0xt', T0 + 7600).entryBundleBuyClusters, 2);
  });
  fa.processTick(mk(T0 + 9000, 204, 0.04, '0xd1'));
  fa.processTick(mk(T0 + 9100, 204, 0.03, '0xd2'));
  fa.processTick(mk(T0 + 9200, 204, 0.03, '0xd3'));
  fa.processTick(mk(T0 + 9300, 205, 0.01, '0xd4'));
  check('A5 小簇（3 钱包 0.1B）不计（防正常散买误报）', () => {
    assert.strictEqual(fa.buildFactorMap('0xt', T0 + 9400).entryBundleBuyClusters, 2);
  });
  check('A6 卖出 tick 不进聚合器', () => {
    const fa2 = new FA({ fourmemeWs: {} }, { info() {}, warn() {}, error() {} });
    fa2.registerToken('0xq', { createdAtMs: T0, totalSupply: 1e9, symbol: 'Q', creatorAddress: null });
    fa2.setBuyState('0xq', { buyPriceBnb: 0.000001, buyTime: T0 + 1000, buySignalAt: T0 + 1000, buyPriceUsd: null });
    fa2.processTick(mk(T0 + 2000, 100, 0.10, '0xa1', false)); // 卖出
    fa2.processTick(mk(T0 + 2100, 100, 0.10, '0xa2', false));
    fa2.processTick(mk(T0 + 2200, 100, 0.10, '0xa3', false));
    fa2.processTick(mk(T0 + 2300, 100, 0.10, '0xa4', false));
    fa2.processTick(mk(T0 + 2400, 100, 0.10, '0xa5', false));
    fa2.processTick(mk(T0 + 2500, 101, 0.01, '0xa6', true));
    assert.strictEqual(fa2.buildFactorMap('0xq', T0 + 2600).entryBundleBuyClusters, 0);
  });
}
console.log('B. 投影与包');
{
  check('B1 FactorBuilder 快照透传', () => {
    assert.strictEqual(FactorBuilder.buildFactorValuesForTimeSeries({ entryBundleBuyClusters: 2 }).entryBundleBuyClusters, 2);
    assert.strictEqual(FactorBuilder.buildFactorValuesForTimeSeries({}).entryBundleBuyClusters, null);
  });
  check('B2 部署包 bundlePumpExit 腿在位：entryBundleBuyClusters >= 2 全清 bypass P2 冷却 10s（追加末位）', () => {
    const PACK = require(path.join(__dirname, '..', 'scripts', 'deploy-trading-strategy.cjs')).PACK_DEFINITION;
    const leg = PACK.sellLegs.find((l) => l.id === 'bundlePumpExit');
    assert.ok(leg, '腿在位');
    assert.strictEqual(leg.condition, 'entryBundleBuyClusters >= 2');
    assert.strictEqual(leg.bypassDebounce, true);
    assert.strictEqual(leg.priority, 2);
    assert.strictEqual(leg.cooldownSec, 10);
    assert.strictEqual(PACK.sellLegs[PACK.sellLegs.length - 1].id, 'bundlePumpExit', '追加在末位');
  });
  check('B3 getFactorKeys 探针含键（三防线自动认得）', () => {
    const fa = new FA({ fourmemeWs: {} }, { info() {}, warn() {}, error() {} });
    assert.ok(fa.getFactorKeys().has('entryBundleBuyClusters'));
  });
}
console.log(`\nT280g 捆绑拉盘离场单测：${passed} 通过，${failed} 失败`);
process.exit(failed ? 1 : 0);
