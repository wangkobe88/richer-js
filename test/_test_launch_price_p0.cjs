#!/usr/bin/env node
/**
 * 每票真实发行价 P₀ 纯函数单测（2026-12-07 currentVsLaunchPct 落逐票 P₀）——
 * 本地零 DB 零网络（flap 拟合用合成曲线 tick；four.meme 用闭式）。
 *
 * 覆盖：
 *   A. p0BnbFromMaxRaising（BNB 盘 14.1→4.496e-9 / USDT 盘 10000→6.93e-9 / 非法入参 null）
 *   B. fitFlapP0Bnb（合成主档 R=6.14 恢复 ≈5.546e-9；合成高开档 R=8.53 恢复 ≈7.97e-9；<2 tick null）
 *   C. FA _perTokenLaunch（launchPriceBnb>0 优先 / =0 回落平台常量 / 未知平台 null）
 *
 * 用法：node test/_test_launch_price_p0.cjs
 */
'use strict';

const assert = require('assert');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const {
  p0BnbFromMaxRaising, fitFlapP0Bnb,
  FOURMEME_LAUNCH_PRICE_BNB, FLAP_LAUNCH_PRICE_BNB,
} = require(path.join(ROOT, 'src', 'market-analysis', 'launch-price.js'));
const FourMemeFactorAggregator = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));

let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}

// ── A. four.meme 闭式 P₀ ──
console.log('A. p0BnbFromMaxRaising');
{
  check('A1 主流档 BNB 盘：maxRaising=14.1 → 4.496e-9（= FOURMEME 常量）', () => {
    const p0 = p0BnbFromMaxRaising(14100000000000000000n, 1);
    assert.ok(Math.abs(p0 - FOURMEME_LAUNCH_PRICE_BNB) / FOURMEME_LAUNCH_PRICE_BNB < 0.001,
      `p0=${p0} 期望≈${FOURMEME_LAUNCH_PRICE_BNB}`);
  });
  check('A2 USDT 盘：maxRaising=10000、quoteBnbRate=1/460 → ≈6.93e-9', () => {
    const p0 = p0BnbFromMaxRaising(10000000000000000000000n, 1 / 460);
    assert.ok(Math.abs(p0 - 6.932e-9) / 6.932e-9 < 0.01, `p0=${p0}`);
  });
  check('A3 非法入参 → null（maxRaising=0 / rate=0 / rate 缺失）', () => {
    assert.strictEqual(p0BnbFromMaxRaising(0n, 1), null);
    assert.strictEqual(p0BnbFromMaxRaising(14100000000000000000n, 0), null);
    assert.strictEqual(p0BnbFromMaxRaising(14100000000000000000n, null), null);
  });
}

// ── B. flap 曲线反解 P₀ ──
console.log('B. fitFlapP0Bnb');
{
  // 恒积曲线合成 tick：N×(eth+R)=k，N0=1e9+h，k=N0R；buy de=lb·g → eth+=de；N2=k/(eth+R)
  function synthTicks(n, R, h, lb = 0.99) {
    const N0 = 1e9 + h, k = N0 * R;
    let eth = 0, N = N0;
    const out = [];
    for (let i = 0; i < n; i++) {
      const g = 0.1 + 0.02 * Math.sin(i); // 金额微变（贴近真实，避免纯恒额退化）
      const de = lb * g; eth += de;
      const N2 = k / (eth + R);
      const ds = N - N2;
      const post = k / (N2 * N2);
      out.push({ trade_type: 'buy', bnb_amount: g, token_amount: ds, price_bnb: post });
      N = N2;
    }
    return out;
  }
  check('B1 主档 R=6.14,h=107036752 → P₀ ≈ FL 常量（<1%）', () => {
    const p0 = fitFlapP0Bnb(synthTicks(30, 6.14, 107036752));
    assert.ok(Math.abs(p0 - FLAP_LAUNCH_PRICE_BNB) / FLAP_LAUNCH_PRICE_BNB < 0.01,
      `p0=${p0} 期望≈${FLAP_LAUNCH_PRICE_BNB}`);
  });
  check('B2 高开档 R=8.53,h=70.9M → P₀ ≈ 7.97e-9（QXM 形状，<3%）', () => {
    const p0 = fitFlapP0Bnb(synthTicks(30, 8.53, 70911234));
    assert.ok(Math.abs(p0 - 7.97e-9) / 7.97e-9 < 0.03, `p0=${p0} 期望≈7.97e-9`);
  });
  check('B3 ticks 不足 2 条 → null', () => {
    assert.strictEqual(fitFlapP0Bnb([]), null);
    assert.strictEqual(fitFlapP0Bnb([{ trade_type: 'buy', bnb_amount: 0.1, token_amount: 1e7, price_bnb: 5e-9 }]), null);
  });
}

// ── C. FA _perTokenLaunch（真实 P₀ 优先 / 回落常量）──
console.log('C. FA _perTokenLaunch');
{
  const ADDR = '0x0000000000000000000000000000000000000001';
  const mk = (info) => {
    const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
    fa.registerToken(ADDR, { createdAtMs: 1000, totalSupply: 1e9, symbol: 'T', creatorAddress: null, ...info });
    return fa.getTokenState(ADDR);
  };
  check('C1 launchPriceBnb>0 → 优先返回真实 P₀', () => {
    const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
    const st = mk.call(null, { platform: 'flap', launchPriceBnb: 7.97e-9 });
    assert.strictEqual(fa._perTokenLaunch(st), 7.97e-9);
  });
  check('C2 launchPriceBnb=0 + flap → 回落 FL 常量', () => {
    const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
    const st = mk.call(null, { platform: 'flap' });
    assert.strictEqual(fa._perTokenLaunch(st), FLAP_LAUNCH_PRICE_BNB);
  });
  check('C3 launchPriceBnb=0 + fourmeme → 回落 FM 常量', () => {
    const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
    const st = mk.call(null, { platform: 'fourmeme' });
    assert.strictEqual(fa._perTokenLaunch(st), FOURMEME_LAUNCH_PRICE_BNB);
  });
  check('C4 launchPriceBnb=0 + 未知平台 → null（旧口径首可靠价）', () => {
    const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
    const st = mk.call(null, {});
    assert.strictEqual(fa._perTokenLaunch(st), null);
  });
}

// ── D. FA flap 惰性拟合（processTick 攒 35 笔可靠 tick → 自动落 launchPriceBnb）──
console.log('D. FA flap 惰性拟合');
{
  const ADDR = '0x0000000000000000000000000000000000000002';
  function synthTicks(n, R, h, lb = 0.99) {
    const N0 = 1e9 + h, k = N0 * R;
    let eth = 0, N = N0;
    const out = [];
    for (let i = 0; i < n; i++) {
      const g = 0.1 + 0.02 * Math.sin(i);
      const de = lb * g; eth += de;
      const N2 = k / (eth + R);
      out.push({ trade_type: 'buy', bnb_amount: g, token_amount: N - N2, price_bnb: k / (N2 * N2) });
      N = N2;
    }
    return out;
  }
  function feed(fa, ticks) {
    for (let i = 0; i < ticks.length; i++) {
      const t = ticks[i];
      fa.processTick({
        token_address: ADDR, trade_type: t.trade_type,
        price_bnb: t.price_bnb, price_usd: t.price_bnb * 400,
        bnb_amount: t.bnb_amount, token_amount: t.token_amount,
        block_number: 100 + i, timestamp: 1000000 + i * 1000, log_index: i,
        sender_address: '0xw1', trader_address: '0xe1', quote_token: null,
      });
    }
  }
  check('D1 flap 喂 35 笔主档 tick → launchPriceBnb ≈ FL 常量（自动拟合）', () => {
    const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
    fa.registerToken(ADDR, { createdAtMs: 1000000, totalSupply: 1e9, symbol: 'T', creatorAddress: null, platform: 'flap' });
    feed(fa, synthTicks(35, 6.14, 107036752));
    const p0 = fa.getTokenState(ADDR).launchPriceBnb;
    assert.ok(p0 > 0, 'launchPriceBnb 应已由惰性拟合落定');
    assert.ok(Math.abs(p0 - FLAP_LAUNCH_PRICE_BNB) / FLAP_LAUNCH_PRICE_BNB < 0.02, `p0=${p0}`);
  });
  check('D2 fourmeme 不攒（走 collector 链上读，恒 0 回落常量）', () => {
    const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
    fa.registerToken(ADDR, { createdAtMs: 1000000, totalSupply: 1e9, symbol: 'T', creatorAddress: null, platform: 'fourmeme' });
    feed(fa, synthTicks(35, 6.14, 107036752));
    assert.strictEqual(fa.getTokenState(ADDR).launchPriceBnb, 0);
  });
  check('D3 flap 已注入 launchPriceBnb → 不覆盖不重拟合', () => {
    const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
    fa.registerToken(ADDR, { createdAtMs: 1000000, totalSupply: 1e9, symbol: 'T', creatorAddress: null, platform: 'flap', launchPriceBnb: 7.97e-9 });
    feed(fa, synthTicks(35, 6.14, 107036752));
    assert.strictEqual(fa.getTokenState(ADDR).launchPriceBnb, 7.97e-9);
  });
}

console.log(`\n结果: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
