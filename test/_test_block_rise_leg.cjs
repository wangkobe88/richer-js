#!/usr/bin/env node
/** PT131 minMaxBlockSpan 单测（有交易块链里「最低价块 ↔ 最高价块」的块跨度；零 DB 零网络）。
 * T299 blockRiseLegSec / flexibleRiseLegSec 两死键已随 2026-12-15 无消费 FA 键清理删除。 */
'use strict';
const assert = require('assert');
const FA = require('../src/services/FourMemeFactorAggregator.js');

let seq = 0;
function mkTick(token, ts, priceBnb, block) {
  return {
    token_address: token, trade_type: 'buy',
    trader_address: '0xA', sender_address: '0xA',
    price_bnb: priceBnb, price_usd: priceBnb * 600,
    bnb_amount: 0.01, token_amount: 0,
    block_number: block, timestamp: ts,
    tx_hash: '0x' + (++seq).toString(16).padStart(8, '0'), log_index: seq,
  };
}
let addrSeq = 0;
function make() {
  const fa = new FA({});
  const T = '0x11111111111111111111111111111111111111' + (++addrSeq).toString(16).padStart(2, '0');
  const t0 = 1793606115000;
  fa.registerToken(T, { createdAtMs: t0, totalSupply: 1e9, platform: 'flap' });
  return { fa, T, t0 };
}
function run(ticks, now) {
  const { fa, T } = make();
  ticks.forEach(t => fa.processTick(mkTick(T, t.ts, t.price, t.blk), { emitFactors: false }));
  const f = fa.buildFactorMap(T, now);
  return { minMaxBlockSpan: f.minMaxBlockSpan, blockRiseLegSec: f.blockRiseLegSec, flexibleRiseLegSec: f.flexibleRiseLegSec };
}
let pass = 0, fail = 0;
function check(name, fn) { try { fn(); pass++; console.log('  ✓ ' + name); } catch (e) { fail++; console.log('  ✗ ' + name + '\n    ' + e.message); } }
const T0 = 1793606115000;

check('块<2 → minMaxBlockSpan null；两已删键不出现', () => {
  const r = run([{ ts: T0, price: 1e-9, blk: 100 }], T0 + 1000);
  assert.strictEqual(r.minMaxBlockSpan, null, 'minMaxBlockSpan null');
  assert.strictEqual(r.blockRiseLegSec, undefined);
  assert.strictEqual(r.flexibleRiseLegSec, undefined);
});
check('PT131 慢涨做市：底早峰晚 → 跨度大（5 块）', () => {
  const r = run([
    { ts: T0, price: 1.0e-9, blk: 100 },
    { ts: T0 + 3000, price: 1.2e-9, blk: 101 },
    { ts: T0 + 6000, price: 1.3e-9, blk: 102 },
    { ts: T0 + 9000, price: 1.5e-9, blk: 103 },
    { ts: T0 + 12000, price: 1.8e-9, blk: 104 },
  ], T0 + 13000);
  assert.strictEqual(r.minMaxBlockSpan, 5, 'minMaxBlockSpan=5，得 ' + r.minMaxBlockSpan);
});
check('PT131 破发后一秒爆拉：底峰相邻 → 跨度小（2 块）', () => {
  const r = run([
    { ts: T0, price: 1.0e-9, blk: 100 },
    { ts: T0 + 3000, price: 0.9e-9, blk: 101 },
    { ts: T0 + 6000, price: 0.8e-9, blk: 102 },
    { ts: T0 + 9000, price: 1.6e-9, blk: 103 },
  ], T0 + 10000);
  assert.strictEqual(r.minMaxBlockSpan, 2, 'minMaxBlockSpan=2，得 ' + r.minMaxBlockSpan);
});
check('PT131 先涨后跌再拉：底在峰之后也按绝对跨度计（峰前底后）', () => {
  const r = run([
    { ts: T0, price: 1.5e-9, blk: 100 },
    { ts: T0 + 3000, price: 2.0e-9, blk: 101 },
    { ts: T0 + 6000, price: 1.0e-9, blk: 102 },
    { ts: T0 + 9000, price: 0.6e-9, blk: 103 },
    { ts: T0 + 12000, price: 1.1e-9, blk: 104 },
  ], T0 + 13000);
  assert.strictEqual(r.minMaxBlockSpan, 3, 'minMaxBlockSpan=3，得 ' + r.minMaxBlockSpan);
});
console.log(`\nPT131 minMaxBlockSpan 单测：${pass} 通过，${fail} 失败`);
if (fail > 0) process.exit(1);
