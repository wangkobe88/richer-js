#!/usr/bin/env node
/**
 * T298 做市同块捆绑钱包块密度因子单测（零 DB 零网络）：
 * bundleBlockDensityPct = 做市块（大额单≥0.3B ∨ 同块≥3钱包〔等额非等额都算〕）÷ 买入块数。
 * 闭合块 ≥8 才出值，否则 null。
 * 事故现场反证：①块闭合判定缺失=密度恒0 ②大额支漏接 ③捆绑门槛误写「等额」=非等额捆绑漏检。
 * PT132 bundle2WalletBnbSharePct = 同块 ≥2 钱包块的合计 BNB ÷ 全部闭合买入块 BNB ×100（BNB 加权）。
 */
'use strict';
const assert = require('assert');
const FA = require('../src/services/FourMemeFactorAggregator.js');

let txSeq = 0;
function mkTick(token, ts, isBuy, bnbAmount, trader, block) {
  return {
    token_address: token, trade_type: isBuy ? 'buy' : 'sell',
    trader_address: trader, sender_address: trader,
    price_bnb: 1e-9, price_usd: 6e-7, bnb_amount: bnbAmount, token_amount: 0,
    block_number: block, timestamp: ts,
    tx_hash: '0x' + (++txSeq).toString(16).padStart(8, '0'), log_index: txSeq,
  };
}
function make() { const fa = new FA({}); const T = '0x1111111111111111111111111111111111111111'; const t0 = 1793606115000; fa.registerToken(T, { createdAtMs: t0, totalSupply: 1e9, platform: 'flap' }); return { fa, T, t0 }; }
function densityAfter(fa, T, t0, ticks) {
  ticks.forEach((t, i) => fa.processTick(mkTick(T, t0 + i * 1000, true, t.amt, t.w, t.blk), { emitFactors: false }));
  return fa.buildFactorMap(T, t0 + ticks.length * 1000).bundleBlockDensityPct;
}
function b2wAfter(fa, T, t0, ticks) {
  ticks.forEach((t, i) => fa.processTick(mkTick(T, t0 + i * 1000, true, t.amt, t.w, t.blk), { emitFactors: false }));
  return fa.buildFactorMap(T, t0 + ticks.length * 1000).bundle2WalletBnbSharePct;
}
let pass = 0, fail = 0;
function check(name, fn) { try { fn(); pass++; console.log('  ✓ ' + name); } catch (e) { fail++; console.log('  ✗ ' + name + '\n    ' + e.message); } }

// 占位块：单钱包小额（<0.3 不触大额、单钱包不触捆绑）
const P = (blk, amt = 0.05) => ({ amt, w: 'x' + blk, blk });

// 1. 少于 8 个闭合块 → null
check('少于 8 个闭合买入块 → null', () => {
  const { fa, T, t0 } = make();
  const d = densityAfter(fa, T, t0, [
    { amt: 0.1, w: 'A', blk: 100 }, { amt: 0.1, w: 'B', blk: 101 }, { amt: 0.1, w: 'C', blk: 101 }, { amt: 0.2, w: 'D', blk: 102 },
  ]);
  assert.strictEqual(d, null, '应 null（闭合块 <8），得 ' + d);
});

// 2. 捆绑判定：同块≥3钱包=做市块（等额/非等额都算），1~2钱包≠（全<0.3隔离大额）
check('捆绑判定：同块≥3钱包=做市块（非等额也count）、1~2钱包≠', () => {
  const { fa, T, t0 } = make();
  const ticks = [
    { amt: 0.1, w: 'A', blk: 100 },                                      // 1钱包
    { amt: 0.1, w: 'B', blk: 101 }, { amt: 0.2, w: 'C', blk: 101 }, { amt: 0.3 - 1e-9, w: 'D', blk: 101 }, // 3钱包异额(0.1/0.2/0.299)→捆绑
    { amt: 0.2, w: 'E', blk: 102 },                                      // 1钱包
    { amt: 0.1, w: 'F', blk: 103 }, { amt: 0.2, w: 'G', blk: 103 },     // 2钱包→非捆绑
    { amt: 0.05, w: 'H', blk: 104 }, { amt: 0.15, w: 'I', blk: 104 }, { amt: 0.25, w: 'J', blk: 104 }, // 3钱包异额→捆绑
    { amt: 0.2, w: 'K', blk: 105 },                                      // 1钱包
    { amt: 0.1, w: 'L', blk: 106 }, { amt: 0.1, w: 'M', blk: 106 }, { amt: 0.1, w: 'N', blk: 106 }, // 3钱包等额→捆绑
    { amt: 0.2, w: 'O', blk: 107 },                                      // 1钱包
    { amt: 0.05, w: 'P2', blk: 108 },                                     // 触发 107 闭合
  ];
  const d = densityAfter(fa, T, t0, ticks);
  // 闭合 100~107=8，做市块 101/104/106=3 → 37.5%
  assert.strictEqual(d, 37.5, '应 37.5%，得 ' + d);
});

// 3. 大额单（≥0.3）→ 做市块（即使单钱包）
check('大额单（≥0.3B）→ 做市块', () => {
  const { fa, T, t0 } = make();
  const ticks = [];
  for (let blk = 400; blk < 407; blk++) ticks.push(P(blk));
  ticks.push({ amt: 0.5, w: 'BIG', blk: 407 });
  ticks.push(P(408));
  const d = densityAfter(fa, T, t0, ticks);
  assert.strictEqual(d, 12.5, '应 12.5%（blk407 大额），得 ' + d);
});

// 4. 大额下界：0.299 非大额（且 1 钱包非捆绑）、0.3 大额
check('大额下界：0.299 非做市、0.3 做市', () => {
  const { fa, T, t0 } = make();
  const ticks = [];
  for (let blk = 500; blk < 507; blk++) ticks.push(P(blk));
  ticks.push({ amt: 0.299, w: 'a', blk: 507 });
  ticks.push(P(508));
  let d = densityAfter(fa, T, t0, ticks);
  assert.strictEqual(d, 0, '0.299 非大额非捆绑 → 0%，得 ' + d);
  const { fa: fa2, T: T2, t0: t02 } = make();
  const ticks2 = [];
  for (let blk = 600; blk < 607; blk++) ticks2.push(P(blk));
  ticks2.push({ amt: 0.3, w: 'b', blk: 607 });
  ticks2.push(P(608));
  d = densityAfter(fa2, T2, t02, ticks2);
  assert.strictEqual(d, 12.5, '0.3 大额 → 12.5%，得 ' + d);
});

// ── PT132 bundle2WalletBnbSharePct = 同块 ≥2 钱包块的合计 BNB ÷ 全部闭合买入块 BNB ×100（BNB 加权）──
check('PT132 无闭合块 → null', () => {
  const { fa, T, t0 } = make();
  const d = b2wAfter(fa, T, t0, [{ amt: 0.2, w: 'A', blk: 100 }]);
  assert.strictEqual(d, null, '无闭合块 → null，得 ' + d);
});

check('PT132 单钱包大额块 vs ≥2钱包块的 BNB 加权占比', () => {
  // 热散户形状：大额单块（单钱包 0.5/0.3）BNB 占比高 → 捆绑占比被稀释
  const { fa, T, t0 } = make();
  const d = b2wAfter(fa, T, t0, [
    { amt: 0.5, w: 'A', blk: 100 },                                   // 单钱包大额（非捆绑，入分母）
    { amt: 0.2, w: 'B', blk: 101 }, { amt: 0.2, w: 'C', blk: 101 },   // ≥2钱包（入分子分母 0.4）
    { amt: 0.3, w: 'D', blk: 102 },                                   // 单钱包大额（非捆绑，入分母）
    { amt: 0.1, w: 'E', blk: 103 },                                   // 触发 102 闭合
  ]);
  // 分子=0.4，分母=0.5+0.4+0.3=1.2 → 33.33%
  assert.strictEqual(d, 33.33, '应 33.33%，得 ' + d);
});

check('PT132 全 ≥2钱包块 → 100%；全单钱包块 → 0%', () => {
  const { fa, T, t0 } = make();
  let d = b2wAfter(fa, T, t0, [
    { amt: 0.1, w: 'A', blk: 200 }, { amt: 0.2, w: 'B', blk: 200 },   // ≥2钱包
    { amt: 0.1, w: 'C', blk: 201 }, { amt: 0.1, w: 'D', blk: 201 },   // ≥2钱包
    { amt: 0.1, w: 'E', blk: 202 },                                   // 触发闭合
  ]);
  assert.strictEqual(d, 100, '全 ≥2钱包 → 100%，得 ' + d);
  const { fa: fa2, T: T2, t0: t02 } = make();
  d = b2wAfter(fa2, T2, t02, [
    { amt: 0.5, w: 'A', blk: 300 },
    { amt: 0.4, w: 'B', blk: 301 },
    { amt: 0.3, w: 'C', blk: 302 },
    { amt: 0.1, w: 'D', blk: 303 },   // 触发闭合
  ]);
  assert.strictEqual(d, 0, '全单钱包 → 0%，得 ' + d);
});

check('PT132 尘埃门：<0.01 的买单不入捆绑 BNB（与做市密度同门）', () => {
  // 单钱包块 0.5B + 尘买 0.005×2 钱包——尘 tick 不进块闭合 → 该块仍按 1 钱包计（非捆绑）
  const { fa, T, t0 } = make();
  const d = b2wAfter(fa, T, t0, [
    { amt: 0.5, w: 'A', blk: 100 },
    { amt: 0.005, w: 'dust1', blk: 100 },  // <0.01 尘埃门 → 不入 _curBuyWallets/_curBuyBlockBnb
    { amt: 0.005, w: 'dust2', blk: 100 },
    { amt: 0.2, w: 'B', blk: 101 },        // 触发 100 闭合；100 按 1 钱包（非捆绑）
    { amt: 0.1, w: 'C', blk: 102 },        // 触发 101 闭合
  ]);
  // 分母=0.5+0.2=0.7，分子=0（100/101 都是单钱包）→ 0%
  assert.strictEqual(d, 0, '尘埃单不进块 → 0%，得 ' + d);
});

console.log(`\nT298 bundleBlockDensityPct / PT132 bundle2WalletBnbSharePct 单测：${pass} 通过，${fail} 失败`);
if (fail > 0) process.exit(1);