#!/usr/bin/env node
/** T299 块级上涨腿两键单测（零 DB 零网络）：
 * blockRiseLegSec=严格块级上涨腿（末块往回连续 price>=前一块）；flexibleRiseLegSec=允许 <5% 回撤的块级上涨腿。
 * 事故现场反证：①用 tick 级原料（块内买卖打断腿）②严格/灵活两键同源混淆 ③回撤阈值用错线。 */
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
function make() {
  const fa = new FA({});
  const T = '0x1111111111111111111111111111111111111111';
  const t0 = 1793606115000;
  fa.registerToken(T, { createdAtMs: t0, totalSupply: 1e9, platform: 'flap' });
  return { fa, T, t0 };
}
function run(ticks, now) {
  const { fa, T, t0 } = make();
  ticks.forEach(t => fa.processTick(mkTick(T, t.ts, t.price, t.blk), { emitFactors: false }));
  const f = fa.buildFactorMap(T, now);
  return { blockRiseLegSec: f.blockRiseLegSec, flexibleRiseLegSec: f.flexibleRiseLegSec };
}
let pass = 0, fail = 0;
function check(name, fn) { try { fn(); pass++; console.log('  ✓ ' + name); } catch (e) { fail++; console.log('  ✗ ' + name + '\n    ' + e.message); } }

const T0 = 1793606115000;

check('块<2 → 两键 null', () => {
  const r = run([{ ts: T0, price: 1e-9, blk: 100 }], T0 + 1000);
  assert.strictEqual(r.blockRiseLegSec, null, 'blockRiseLegSec null');
  assert.strictEqual(r.flexibleRiseLegSec, null, 'flexibleRiseLegSec null');
});

check('连续上涨块 → 两键=整腿长（严格=灵活）', () => {
  const r = run([
    { ts: T0, price: 1e-9, blk: 100 },
    { ts: T0 + 3000, price: 1.1e-9, blk: 101 },
    { ts: T0 + 6000, price: 1.2e-9, blk: 102 },
    { ts: T0 + 9000, price: 1.3e-9, blk: 103 },
    { ts: T0 + 12000, price: 1.4e-9, blk: 104 },
  ], T0 + 13000);
  assert.strictEqual(r.blockRiseLegSec, 13, 'blockRiseLegSec=13s，得 ' + r.blockRiseLegSec);
  assert.strictEqual(r.flexibleRiseLegSec, 13, 'flexibleRiseLegSec=13s，得 ' + r.flexibleRiseLegSec);
});

check('末块下跌 → 严格腿=0（刚断）', () => {
  const r = run([
    { ts: T0, price: 1e-9, blk: 100 },
    { ts: T0 + 3000, price: 1.1e-9, blk: 101 },
    { ts: T0 + 6000, price: 1.2e-9, blk: 102 },
    { ts: T0 + 9000, price: 1.1e-9, blk: 103 }, // 下跌
  ], T0 + 10000);
  assert.strictEqual(r.blockRiseLegSec, 0, 'blockRiseLegSec=0，得 ' + r.blockRiseLegSec);
});

check('轻微回撤(<5%) → 灵活腿不断、严格腿断', () => {
  // 峰 1.2，回撤到 1.17（=2.5%）→ 灵活腿仍从 blk100 起（整腿 10s），严格腿断=0
  const r = run([
    { ts: T0, price: 1e-9, blk: 100 },
    { ts: T0 + 3000, price: 1.1e-9, blk: 101 },
    { ts: T0 + 6000, price: 1.2e-9, blk: 102 },
    { ts: T0 + 9000, price: 1.17e-9, blk: 103 }, // 峰回撤 2.5%
  ], T0 + 10000);
  assert.strictEqual(r.blockRiseLegSec, 0, '严格腿断（末块<前块），得 ' + r.blockRiseLegSec);
  assert.strictEqual(r.flexibleRiseLegSec, 10, '灵活腿仍整腿 10s，得 ' + r.flexibleRiseLegSec);
});

check('大回撤(>=5%) → 灵活腿也断（只剩末块）', () => {
  const r = run([
    { ts: T0, price: 1e-9, blk: 100 },
    { ts: T0 + 3000, price: 1.1e-9, blk: 101 },
    { ts: T0 + 6000, price: 1.2e-9, blk: 102 },
    { ts: T0 + 9000, price: 1.1e-9, blk: 103 }, // 峰回撤 8.3%
  ], T0 + 10000);
  // 峰 1.2，回撤 1.1=8.3% ≥5% → 灵活腿只含末块 blk103（1s）
  assert.strictEqual(r.blockRiseLegSec, 0, '严格腿 0，得 ' + r.blockRiseLegSec);
  assert.strictEqual(r.flexibleRiseLegSec, 1, '灵活腿 1s（blk103 起），得 ' + r.flexibleRiseLegSec);
});

console.log(`\nT299 blockRiseLegSec/flexibleRiseLegSec 单测：${pass} 通过，${fail} 失败`);
if (fail > 0) process.exit(1);
