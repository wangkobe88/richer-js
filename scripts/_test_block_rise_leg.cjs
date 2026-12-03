#!/usr/bin/env node
/** T299 块级上涨腿两键单测（零 DB 零网络）+ PT131 minMaxBlockSpan（有交易块链里最低价块↔最高价块的块跨度）：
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
let addrSeq = 0;
function make() {
  const fa = new FA({});
  // 唯一地址：模块级 _tradedBlockChainsByToken Map 跨实例存续，复用同一地址会把上一
  // 用例的块链接续进来（minMaxBlockSpan 吃全链、会被污染——blockRiseLegSec 只看尾部故未暴露）。
  const T = '0x11111111111111111111111111111111111111' + (++addrSeq).toString(16).padStart(2, '0');
  const t0 = 1793606115000;
  fa.registerToken(T, { createdAtMs: t0, totalSupply: 1e9, platform: 'flap' });
  return { fa, T, t0 };
}
function run(ticks, now) {
  const { fa, T, t0 } = make();
  ticks.forEach(t => fa.processTick(mkTick(T, t.ts, t.price, t.blk), { emitFactors: false }));
  const f = fa.buildFactorMap(T, now);
  return { blockRiseLegSec: f.blockRiseLegSec, flexibleRiseLegSec: f.flexibleRiseLegSec, minMaxBlockSpan: f.minMaxBlockSpan };
}
let pass = 0, fail = 0;
function check(name, fn) { try { fn(); pass++; console.log('  ✓ ' + name); } catch (e) { fail++; console.log('  ✗ ' + name + '\n    ' + e.message); } }

const T0 = 1793606115000;

check('块<2 → 两键 null', () => {
  const r = run([{ ts: T0, price: 1e-9, blk: 100 }], T0 + 1000);
  assert.strictEqual(r.blockRiseLegSec, null, 'blockRiseLegSec null');
  assert.strictEqual(r.flexibleRiseLegSec, null, 'flexibleRiseLegSec null');
  assert.strictEqual(r.minMaxBlockSpan, null, 'minMaxBlockSpan null');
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

// ── PT131 minMaxBlockSpan = 有交易块链里「最低价块 ↔ 最高价块」的块跨度（含两端）──
check('PT131 慢涨做市：底早峰晚 → 跨度大（5 块）', () => {
  // 底在 blk100，一路慢涨到 blk104 峰 → 跨度 = 104-100+1 = 5
  const r = run([
    { ts: T0, price: 1.0e-9, blk: 100 },       // 底
    { ts: T0 + 3000, price: 1.2e-9, blk: 101 },
    { ts: T0 + 6000, price: 1.3e-9, blk: 102 },
    { ts: T0 + 9000, price: 1.5e-9, blk: 103 },
    { ts: T0 + 12000, price: 1.8e-9, blk: 104 }, // 峰（买点前最高）
  ], T0 + 13000);
  assert.strictEqual(r.minMaxBlockSpan, 5, 'minMaxBlockSpan=5，得 ' + r.minMaxBlockSpan);
});

check('PT131 破发后一秒爆拉：底峰相邻 → 跨度小（2 块）', () => {
  // 底 blk102，下一块 blk103 一秒爆拉到峰 → 跨度 = 103-102+1 = 2（应被 minMaxBlockSpan>=8 砍掉）
  const r = run([
    { ts: T0, price: 1.0e-9, blk: 100 },
    { ts: T0 + 3000, price: 0.9e-9, blk: 101 },
    { ts: T0 + 6000, price: 0.8e-9, blk: 102 }, // 底
    { ts: T0 + 9000, price: 1.6e-9, blk: 103 }, // 一秒爆拉 +100% = 峰，底峰相邻
  ], T0 + 10000);
  assert.strictEqual(r.minMaxBlockSpan, 2, 'minMaxBlockSpan=2，得 ' + r.minMaxBlockSpan);
});

check('PT131 先涨后跌再拉：底在峰之后也按绝对跨度计（峰前底后）', () => {
  // 峰 blk101（launch 高），跌到底 blk103，再拉到 blk104——绝对跨度=|103-101|+1=3
  const r = run([
    { ts: T0, price: 1.5e-9, blk: 100 },
    { ts: T0 + 3000, price: 2.0e-9, blk: 101 }, // 峰（早）
    { ts: T0 + 6000, price: 1.0e-9, blk: 102 },
    { ts: T0 + 9000, price: 0.6e-9, blk: 103 }, // 底（晚）
    { ts: T0 + 12000, price: 1.1e-9, blk: 104 },
  ], T0 + 13000);
  assert.strictEqual(r.minMaxBlockSpan, 3, 'minMaxBlockSpan=3，得 ' + r.minMaxBlockSpan);
});

console.log(`\nT299 blockRiseLegSec/flexibleRiseLegSec 单测：${pass} 通过，${fail} 失败`);
if (fail > 0) process.exit(1);
