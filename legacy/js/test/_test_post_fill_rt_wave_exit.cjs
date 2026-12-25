#!/usr/bin/env node
/**
 * 单测：post-fill rt wave exit（P-20261222-4163-rtwave，Boss 裁定 k=4 ∧ ≤10s）——零 DB 零网络。
 *
 * 机制：做市系 6 类型持仓后，成交后 ≤10s 内出现「同块进→同块原数卖回」波次——复用 T326 同钱包
 * 原数卖回 own 口径（token 量 10 位有效数字桶 buyMin.ord < 卖单 ord，ord=block*1e7+log_index），
 * 按 (买入块, 卖出块) 分组计数；本仓成交后同组最大笔数 >= 4 ∧ 当前 profitPercent < 5% → 硬出口立即
 * 全清（bypass 卖确认窗 / 卖出过滤门；同 firstBlockExit/noBuyExit/postFillWashExit 硬出口族）。
 *
 * 覆盖：
 *  A FA getPostFillRtWaveStats 分组计数真值表（own 原数卖回 / 非原数不计 / 跨钱包不配 own /
 *    (买入块,卖出块) 分组 / 组最大值 / 无仓位不记 / setBuyState 重置 / clearBuyState null /
 *    块序缺失不分组 / defer 两阶段等价 / 多仓位独立重置）
 *  B 引擎 _postFillRtWaveExitHit 真值表（做市系 6 类型 / rtWaveMax>=4 边界 / elapsed ∈ [0,10000]
 *    边界 / profitPercent<5 边界 / 缺价 fail-open / premise 跳过 / _sellHardExitsEnabled 停用）
 *  C 卖腿形状 / 常数单一真相源 / 离场分类
 *  D 源码锁：两引擎挂点顺序 noBuyExit → slamNoCover → postFillWashExit → postFillRtWaveExit →
 *    stopLoss；FA wallet 段写点；不新增因子表键（未进 getFactorKeys）
 *  E 事故现场复刻（JINYANG 0x4163be6b…7777：7 钱包同块进 block 140457928 → 同块原数出
 *    block 140457937，第 3 笔 +3.20% / 第 4 笔 +1.19% 命中 k=4）
 *
 * 用法：node test/_test_post_fill_rt_wave_exit.cjs
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FourMemeFactorAggregator = require('../src/services/FourMemeFactorAggregator');
const { AbstractTradingEngine } = require('../src/trading-engine/core/AbstractTradingEngine');
const { classifyExitKind } = require('../src/trading-engine/core/stall-sell-leg');
const { isMarketMakerBuyType, MARKET_MAKER_BUY_TYPES } = require('../src/market-analysis/market-maker-types');

const ROOT = path.resolve(__dirname, '..');
const SRC = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const T0 = 1700000000000;
let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
let seq = 0;
function newFA() {
  const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
  fa.registerToken('0xtoken', { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
  return fa;
}
function mkTick(o) {
  return Object.assign({
    token_address: '0xtoken', trade_type: 'buy', trader_address: null, sender_address: null,
    price_bnb: 1e-9, price_usd: 5, bnb_amount: 0.2, token_amount: 1000,
    block_number: 100, timestamp: T0 + 1000, tx_hash: '0xtx',
  }, o, { log_index: o.log_index ?? (seq++) });
}
function feed(fa, t, defer = false) {
  if (defer) { fa.processTick(t, { deferWallet: true }); fa.applyWalletTick(t); }
  else fa.processTick(t, {});
}
function buyTick(wallet, tokenAmount, block, li, opts = {}) {
  return mkTick({ trade_type: 'buy', sender_address: wallet, token_amount: tokenAmount, bnb_amount: 0.05, block_number: block, log_index: li, ...opts });
}
function sellTick(wallet, tokenAmount, block, li, opts = {}) {
  return mkTick({ trade_type: 'sell', sender_address: wallet, token_amount: tokenAmount, bnb_amount: 0.05, block_number: block, log_index: li, ...opts });
}
const FILL = T0 + 1000;
function openPos(fa, key = 'default', buyTime = FILL) {
  fa.setBuyState('0xtoken', { buyPriceBnb: 1e-9, buyPriceUsd: null, buyTime, buySignalAt: buyTime }, key);
}

console.log('A. FA getPostFillRtWaveStats 分组计数真值表');
{
  check('A1 无持仓 → null', () => {
    const fa = newFA();
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken'), null);
  });
  check('A2 无仓位卖单不计数；建仓后初始 rtWaveMax=0（有证据零值）', () => {
    const fa = newFA();
    feed(fa, buyTick('wA', 1000, 10, 1));
    feed(fa, sellTick('wA', 1000, 20, 2));
    openPos(fa);
    const st = fa.getPostFillRtWaveStats('0xtoken');
    assert.ok(st);
    assert.strictEqual(st.anchorMs, FILL);
    assert.strictEqual(st.rtWaveMax, 0);
  });
  check('A3 同块进→同块原数出：4 钱包同组依次 1/2/3/4，rtWaveMax 递增', () => {
    const fa = newFA();
    for (let i = 0; i < 4; i++) feed(fa, buyTick(`w${i}`, 1000 * (i + 1), 10, i + 1));
    openPos(fa);
    for (let i = 0; i < 4; i++) {
      feed(fa, sellTick(`w${i}`, 1000 * (i + 1), 20, 10 + i));
      assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken').rtWaveMax, i + 1, `第 ${i + 1} 笔`);
    }
  });
  check('A4 非原数卖回（token 量不等）不计入组', () => {
    const fa = newFA();
    feed(fa, buyTick('wA', 1000, 10, 1));
    openPos(fa);
    feed(fa, sellTick('wA', 999, 20, 2));
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken').rtWaveMax, 0);
  });
  check('A5 跨钱包同额（own=false，仅 cross）不计波次（T326 own 口径）', () => {
    const fa = newFA();
    feed(fa, buyTick('wA', 1000, 10, 1));
    openPos(fa);
    feed(fa, sellTick('wE', 1000, 20, 2));
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken').rtWaveMax, 0);
  });
  check('A6 分组隔离：(买入块, 卖出块) 不同组各自计数，rtWaveMax 取单组最大', () => {
    const fa = newFA();
    feed(fa, buyTick('wA', 1000, 10, 1));
    feed(fa, buyTick('wB', 2000, 10, 2));
    feed(fa, buyTick('wC', 3000, 11, 3));
    openPos(fa);
    feed(fa, sellTick('wA', 1000, 20, 4)); // 组 10|20 → 1
    feed(fa, sellTick('wB', 2000, 20, 5)); // 组 10|20 → 2
    feed(fa, sellTick('wC', 3000, 20, 6)); // 组 11|20 → 1（不同买入块）
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken').rtWaveMax, 2);
    feed(fa, sellTick('wA', 1000, 21, 7)); // 组 10|21 → 1（不同卖出块）
    feed(fa, sellTick('wB', 2000, 21, 8)); // 组 10|21 → 2
    feed(fa, sellTick('wC', 3000, 21, 9)); // 组 11|21 → 1
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken').rtWaveMax, 2);
  });
  check('A7 成交前同组卖单不计（建仓重置）；clearBuyState → null；重新入场从 0 起', () => {
    const fa = newFA();
    feed(fa, buyTick('wA', 1000, 10, 1));
    feed(fa, buyTick('wB', 2000, 10, 2));
    feed(fa, sellTick('wA', 1000, 20, 3));
    feed(fa, sellTick('wB', 2000, 20, 4)); // 成交前 2 笔同组
    openPos(fa);
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken').rtWaveMax, 0, '成交前卖单已随建仓重置');
    feed(fa, sellTick('wA', 1000, 21, 5, { timestamp: FILL + 500 }));
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken').rtWaveMax, 1);
    fa.clearBuyState('0xtoken');
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken'), null);
    const FILL2 = FILL + 5000;
    openPos(fa, 'default', FILL2);
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken').rtWaveMax, 0, '新仓重锚');
    feed(fa, sellTick('wB', 2000, 21, 6, { timestamp: FILL2 + 500 }));
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken').rtWaveMax, 1);
  });
  check('A8 块号缺失（非块序 ord）不分组计数', () => {
    const fa = newFA();
    feed(fa, mkTick({ trade_type: 'buy', sender_address: 'wA', token_amount: 1000, block_number: null, log_index: 1 }));
    openPos(fa);
    feed(fa, mkTick({ trade_type: 'sell', sender_address: 'wA', token_amount: 1000, block_number: null, log_index: 2 }));
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken').rtWaveMax, 0);
  });
  check('A9 defer 两阶段喂食 ≡ 直推（wallet 段 _roundTripNoteTick 同源）', () => {
    const d = newFA(), e = newFA();
    for (const fa of [d, e]) {
      for (let i = 0; i < 4; i++) feed(fa, buyTick(`w${i}`, 1000 * (i + 1), 10, i + 1));
      openPos(fa);
      for (let i = 0; i < 4; i++) feed(fa, sellTick(`w${i}`, 1000 * (i + 1), 20, 10 + i), fa === d);
    }
    assert.strictEqual(d.getPostFillRtWaveStats('0xtoken').rtWaveMax, 4);
    assert.strictEqual(e.getPostFillRtWaveStats('0xtoken').rtWaveMax, 4);
  });
  check('A10 多仓位：各仓位独立计数/重置（p1 不受 p2 重建影响）', () => {
    const fa = newFA();
    feed(fa, buyTick('wA', 1000, 10, 1));
    feed(fa, buyTick('wB', 2000, 10, 2));
    openPos(fa, 'p1', FILL);
    const TS = FILL + 2000;
    feed(fa, sellTick('wA', 1000, 20, 3, { timestamp: TS }));
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken', 'p1').rtWaveMax, 1);
    openPos(fa, 'p2', FILL + 100);
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken', 'p1').rtWaveMax, 1, 'p1 保留');
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken', 'p2').rtWaveMax, 0, 'p2 从 0 起');
    feed(fa, sellTick('wB', 2000, 20, 4, { timestamp: TS }));
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken', 'p1').rtWaveMax, 2);
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken', 'p2').rtWaveMax, 1);
  });
  check('A11 早窗 [0,10s] 写点过滤：成交前 / >10s 的卖单不计；tick.vt（虚拟时钟）优先于 timestamp', () => {
    const fa = newFA();
    feed(fa, buyTick('wA', 1000, 10, 1));
    feed(fa, buyTick('wB', 2000, 10, 2));
    feed(fa, buyTick('wC', 3000, 10, 3));
    feed(fa, buyTick('wD', 4000, 10, 4));
    openPos(fa, 'default', FILL);
    // 早于 buyTime（同秒早单）不计
    feed(fa, sellTick('wA', 1000, 20, 5, { timestamp: FILL - 100 }));
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken').rtWaveMax, 0, '早于 buyTime 不计');
    // 恰在窗内边界 10000ms 计入
    feed(fa, sellTick('wB', 2000, 21, 6, { timestamp: FILL + 10000 }));
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken').rtWaveMax, 1, '恰 10000ms 计入');
    // 超窗 10001ms 不计
    feed(fa, sellTick('wC', 3000, 22, 7, { timestamp: FILL + 10001 }));
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken').rtWaveMax, 1, '10001ms 不计');
    // tick.vt 优先（回测虚拟块时钟同域；timestamp 看似超窗但 vt 在窗内 → 计入；与 wB 同组 10|21 → 组 2）
    feed(fa, sellTick('wD', 4000, 21, 8, { timestamp: FILL + 50000, vt: FILL + 1500 }));
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken').rtWaveMax, 2, 'vt 窗内计入');
    // 读点 nowMs 早窗过期：>10s → rtWaveMax 归零；窗内返回；nowMs 非有限 → null fail-closed
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken', 'default', FILL + 5000).rtWaveMax, 2);
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken', 'default', FILL + 10001).rtWaveMax, 0);
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken', 'default', FILL - 1).rtWaveMax, 0);
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken', 'default', NaN), null);
  });
  check('A12 计数组口径=合格卖单笔数（非去重钱包；同钱包同块同桶重复卖出各计一笔）', () => {
    const fa = newFA();
    feed(fa, buyTick('wA', 1000, 10, 1));
    openPos(fa, 'default', FILL);
    feed(fa, sellTick('wA', 1000, 20, 2, { timestamp: FILL + 100 }));
    feed(fa, sellTick('wA', 1000, 20, 3, { timestamp: FILL + 200 }));
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken').rtWaveMax, 2, '同钱包两笔各计一笔');
  });
  check('A13 clearBuyState 后仓位状态随 pos 删除（不残留/不增长）；非持仓 token 不建波次状态', () => {
    const fa = newFA();
    feed(fa, buyTick('wA', 1000, 10, 1));
    openPos(fa);
    feed(fa, sellTick('wA', 1000, 20, 2, { timestamp: FILL + 100 }));
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken').rtWaveMax, 1);
    const st = fa._states.get('0xtoken');
    fa.clearBuyState('0xtoken');
    assert.strictEqual(st._positions.size, 0);
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken'), null);
    // 清仓后继续来卖单：无仓位不累计（不建新组）
    feed(fa, sellTick('wA', 1000, 21, 3, { timestamp: FILL + 200 }));
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken'), null);
  });
}

console.log('B. 引擎 _postFillRtWaveExitHit 真值表');
{
  const hitM = AbstractTradingEngine.prototype._postFillRtWaveExitHit;
  let seenNow;
  const mkCtx = (st, premise = null, disabled = false) => ({
    _sellHardExitsEnabled: disabled ? false : undefined,
    _factorAggregator: {
      getPostFillRtWaveStats: (addr, key, nowMs) => { seenNow = nowMs; return st; },
      getEntryPremise: () => premise,
    },
  });
  const baseF = { boughtByPointType: 'mm_early_organic_momentum', buyPriceBnb: 100, currentPriceBnb: 102, profitPercent: 2 };
  const st4 = { anchorMs: 1000, rtWaveMax: 4 };
  const NOW = 1000 + 8000;
  check('B1 做市系 6 类型全部命中；非做市 / null / undefined 不命中', () => {
    for (const t of MARKET_MAKER_BUY_TYPES) {
      const r = hitM.call(mkCtx(st4), 'tok', { ...baseF, boughtByPointType: t }, NOW);
      assert.ok(r, `${t} 应命中`);
      assert.strictEqual(r.rtWaveMax, 4);
      assert.strictEqual(r.anchorMs, 1000);
    }
    assert.ok(isMarketMakerBuyType('mm_early_confirm'));
    for (const t of ['steady_trend_climb', 'high_hold_retail', 'early_pullback_hold_refined', null, undefined]) {
      assert.strictEqual(hitM.call(mkCtx(st4), 'tok', { ...baseF, boughtByPointType: t }, NOW), null, `${t} 不应命中`);
    }
    assert.strictEqual(hitM.call(mkCtx(st4), 'tok', null, NOW), null);
  });
  check('B2 rtWaveMax>=4 边界（Boss 裁定 k=4）：3 不命中；4/8 命中', () => {
    const f = { ...baseF, boughtByPointType: 'market_maker_regular_pit' };
    assert.strictEqual(hitM.call(mkCtx({ anchorMs: 1000, rtWaveMax: 3 }), 'tok', f, NOW), null);
    assert.ok(hitM.call(mkCtx({ anchorMs: 1000, rtWaveMax: 4 }), 'tok', f, NOW));
    assert.ok(hitM.call(mkCtx({ anchorMs: 1000, rtWaveMax: 8 }), 'tok', f, NOW));
    assert.strictEqual(hitM.call(mkCtx(null), 'tok', f, NOW), null);
  });
  check('B3 引擎把 nowMs 透传读点（早窗由 FA 读点过滤）；nowMs 非有限 / anchor 非有限 → 不命中', () => {
    const f = { ...baseF, boughtByPointType: 'mm_early_organic_momentum' };
    seenNow = undefined;
    assert.ok(hitM.call(mkCtx(st4), 'tok', f, NOW));
    assert.strictEqual(seenNow, NOW, 'nowMs 须透传 getPostFillRtWaveStats');
    assert.strictEqual(hitM.call(mkCtx(st4), 'tok', f, NaN), null);
    assert.strictEqual(hitM.call(mkCtx(st4), 'tok', f, null), null);
    assert.strictEqual(hitM.call(mkCtx(st4), 'tok', f, undefined), null);
    assert.strictEqual(hitM.call(mkCtx({ anchorMs: null, rtWaveMax: 4 }), 'tok', f, NOW), null);
  });
  check('B4 profitPercent<5 边界：4.99 命中 / 恰 5 不命中 / -30 命中 / NaN/null/undefined 不命中', () => {
    const f0 = { ...baseF, boughtByPointType: 'mm_early_organic_momentum' };
    assert.ok(hitM.call(mkCtx(st4), 'tok', { ...f0, profitPercent: 4.99 }, NOW));
    assert.strictEqual(hitM.call(mkCtx(st4), 'tok', { ...f0, profitPercent: 5 }, NOW), null);
    assert.ok(hitM.call(mkCtx(st4), 'tok', { ...f0, profitPercent: -30 }, NOW));
    assert.strictEqual(hitM.call(mkCtx(st4), 'tok', { ...f0, profitPercent: NaN }, NOW), null);
    assert.strictEqual(hitM.call(mkCtx(st4), 'tok', { ...f0, profitPercent: null }, NOW), null);
    assert.strictEqual(hitM.call(mkCtx(st4), 'tok', { ...f0, profitPercent: undefined }, NOW), null);
  });
  check('B5 缺价 fail-open：buyPriceBnb<=0 或 currentPriceBnb<=0 / 非有限 → 跳过', () => {
    const f0 = { ...baseF, boughtByPointType: 'mm_early_organic_momentum', profitPercent: 0 };
    assert.strictEqual(hitM.call(mkCtx(st4), 'tok', { ...f0, buyPriceBnb: 0 }, NOW), null);
    assert.strictEqual(hitM.call(mkCtx(st4), 'tok', { ...f0, currentPriceBnb: 0 }, NOW), null);
    assert.strictEqual(hitM.call(mkCtx(st4), 'tok', { ...f0, buyPriceBnb: null }, NOW), null);
    assert.strictEqual(hitM.call(mkCtx(st4), 'tok', { ...f0, currentPriceBnb: NaN }, NOW), null);
    assert.strictEqual(hitM.call(mkCtx(st4), 'tok', { ...f0, buyPriceBnb: -1 }, NOW), null);
  });
  check('B6 premise 未确认跳过（不抢跑 premiseExit）；已确认/无前提照常；_sellHardExitsEnabled===false 停用', () => {
    const f = { ...baseF, boughtByPointType: 'mm_early_confirm' };
    assert.strictEqual(hitM.call(mkCtx(st4, { confirmed: false, checking: false }), 'tok', f, NOW), null);
    assert.ok(hitM.call(mkCtx(st4, { confirmed: true, checking: false }), 'tok', f, NOW));
    assert.ok(hitM.call(mkCtx(st4, null), 'tok', f, NOW));
    assert.strictEqual(hitM.call(mkCtx(st4, null, true), 'tok', f, NOW), null, 'T412 停用开关');
  });
}

console.log('C. 卖腿形状 / 常数单一真相源 / 离场分类');
{
  const ctx = { _factorAggregator: { getPostFillRtWaveStats: () => ({ anchorMs: 1000, rtWaveMax: 4 }) } };
  check('C1 常数对锁：POST_FILL_RT_WAVE_EXIT = {minCount:4, windowMs:10000, maxProfitPct:5}', () => {
    assert.deepStrictEqual(FourMemeFactorAggregator.POST_FILL_RT_WAVE_EXIT, { minCount: 4, windowMs: 10000, maxProfitPct: 5 });
  });
  check('C2 卖腿形状：id=postFillRtWaveExit / 全清 / 立即卖 / priority 0 / 无 maxExecutions / lockTokenAfterSell=false', () => {
    const s = AbstractTradingEngine.prototype._postFillRtWaveExitStrategy.call(ctx, 'tok', { rtWaveMax: 4 });
    assert.strictEqual(s.id, 'postFillRtWaveExit');
    assert.strictEqual(s.action, 'sell');
    assert.strictEqual(s.sellPercentage, 1);
    assert.strictEqual(s.cards, 'all');
    assert.strictEqual(s.bypassDebounce, true);
    assert.strictEqual(s.priority, 0);
    assert.strictEqual(s.maxExecutions, null);
    assert.strictEqual(s.lockTokenAfterSell, false);
    assert.ok(s.name.includes('4 笔'), s.name);
  });
  check('C3 classifyExitKind=other（不归 mm_exit → 不触发 P30 mm_recovery_reentry 回补，保持单变量）', () => {
    const s = AbstractTradingEngine.prototype._postFillRtWaveExitStrategy.call(ctx, 'tok', { rtWaveMax: 4 });
    assert.strictEqual(classifyExitKind(s), 'other');
  });
  check('C4 T449 常数不受影响：POST_FILL_WASH_EXIT = {minPairs:3, maxProfitPct:5}', () => {
    assert.deepStrictEqual(FourMemeFactorAggregator.POST_FILL_WASH_EXIT, { minPairs: 3, maxProfitPct: 5 });
  });
}

console.log('D. 源码锁：两引擎挂点顺序与 FA wallet 段写点');
{
  const fa = SRC('src/services/FourMemeFactorAggregator.js');
  check('D1 两引擎挂点顺序 noBuyExit → slamNoCover → postFillWashExit → postFillRtWaveExit → stopLoss', () => {
    for (const rel of ['src/trading-engine/implementations/BacktestEngine.js', 'src/trading-engine/implementations/FourMemeWssTradingEngine.js']) {
      const s = SRC(rel);
      const iNb = s.indexOf('_noBuyExitHit(');
      const iSlam = s.indexOf('_slamNoCoverExitHit(');
      const iPw = s.indexOf('_postFillWashExitHit(');
      const iPrw = s.indexOf('_postFillRtWaveExitHit(');
      const iSl = s.indexOf('_stopLossHit(factors)');
      assert.ok(iNb > 0 && iSlam > iNb && iPw > iSlam && iPrw > iPw && iSl > iPrw,
        `${rel} 挂点顺序错：${[iNb, iSlam, iPw, iPrw, iSl]}`);
    }
  });
  check('D2 FA 波次写点在 wallet 段 _roundTripNoteTick 卖单分支（T326 _rtExactSellCount 之后）', () => {
    const iExact = fa.indexOf('if (exact) state._rtExactSellCount += exact;');
    const iWave = fa.indexOf('_pwRtWaveGroups.set(wk, wc)');
    const iNext = fa.indexOf('T446 小额多钱包买入块');
    assert.ok(iExact > 0 && iWave > iExact && iNext > iWave, `位置 ${[iExact, iWave, iNext]}`);
    assert.ok(fa.includes('getPostFillRtWaveStats(tokenAddress, positionKey = \'default\', nowMs = undefined)'));
  });
  check('D2b 回测挂点卖信号时刻用 tickNow（与 buyTime=fireTs 同域，避免同秒硬出口 createdAt 早于买入）；live 用 Date.now()', () => {
    const bt = SRC('src/trading-engine/implementations/BacktestEngine.js');
    const live = SRC('src/trading-engine/implementations/FourMemeWssTradingEngine.js');
    assert.ok(bt.includes('_emitPostFillRtWaveExitSell(token, factors, tickNow, _prwHit)'), '回测卖信号 nowTs 须为 tickNow');
    assert.ok(bt.includes('_postFillRtWaveExitHit(tick.token_address, factors, tickNow)'));
    assert.ok(live.includes('_postFillRtWaveExitHit(tokenAddress, factors, Date.now())'));
    assert.ok(live.includes('_emitPostFillRtWaveExitSell(token, factors, Date.now(), _prwHit)'));
  });
  check('D3 不新增 FA 因子表键（未进 getFactorKeys；PT/FP 不 bump）', () => {
    const fa2 = newFA();
    const ks = fa2.getFactorKeys();
    assert.ok(ks.has('exactRoundTripSellSharePct'));
    for (const k of ['postFillRtWaveMax', 'pwRtWaveMax', 'rtWaveMax', 'postFillRtWaveCount']) {
      assert.ok(!ks.has(k), `不应把 ${k} 加进因子表`);
    }
    assert.ok(fa.indexOf('postFillRtWaveMax:') < 0, '不应写进 _buildFactorMap 字面量');
  });
}

console.log('E. 事故现场复刻（JINYANG 0x4163be6b…7777：7 钱包同块进 block 140457928 → 同块原数出 block 140457937）');
{
  const BUY_AT = Date.parse('2026-12-20T13:35:16.400Z');
  const SELL_AT = BUY_AT + 8800; // 静态 dt=8.8s（BlockClock 块 vt）
  const ENTRY_PX = 1.0592442983e-8;
  const buys = [
    ['0xd180bdeb8e3a1bae778314ae6abb91a688ff1b7e', 0.06824397062069053, 7796767.762797066, 43],
    ['0xbf5cafbb2f07c5b6a9ca66cbd5fe621027e7e361', 0.07163887067478632, 8039660.194409132, 69],
    ['0xe731f74318aebe4f8694a20e16a2c20fe7d1a0a2', 0.07439042667738203, 8195524.809912267, 95],
    ['0x2f9b3d68d12fc8241825440fa6fd8e60daf3a745', 0.07297517862162076, 7892337.873513902, 121],
    ['0xa71896217e09116b836ca332ca80c26f03551ef0', 0.06756262365607733, 7180379.646305058, 147],
    ['0xbdacbee9cbd45ed41feea7ba401201ad59cb89e6', 0.0690837867212954, 7219418.272258692, 173],
    ['0x7efad00df05d43b183e4574b1897519204a0ab7d', 0.0711051430281476, 7304427.793832519, 199],
  ].map(([w, bnb, tok, li]) => ({ w, bnb, tok, li }));
  const sells = [
    ['0xbf5cafbb2f07c5b6a9ca66cbd5fe621027e7e361', 0.09053538038296219, 8039660.194409132, 211, 1.137142287e-8],
    ['0xe731f74318aebe4f8694a20e16a2c20fe7d1a0a2', 0.09037290104200792, 8195524.809912267, 241, 1.1134121272e-8],
    ['0xbdacbee9cbd45ed41feea7ba401201ad59cb89e6', 0.0780530424972416, 7219418.272258692, 271, 1.0931183017e-8],
    ['0xd180bdeb8e3a1bae778314ae6abb91a688ff1b7e', 0.08270559253411287, 7796767.762797066, 301, 1.0718184809e-8],
    ['0xa71896217e09116b836ca332ca80c26f03551ef0', 0.07474745539522595, 7180379.646305058, 331, 1.0527484689e-8],
    ['0x2f9b3d68d12fc8241825440fa6fd8e60daf3a745', 0.08063275668369053, 7892337.873513902, 361, 1.032368886e-8],
    ['0x7efad00df05d43b183e4574b1897519204a0ab7d', 0.07324115106207764, 7304427.793832519, 391, 1.0140301382e-8],
  ].map(([w, bnb, tok, li, px]) => ({ w, bnb, tok, li, px }));
  const fa = newFA();
  for (const b of buys) {
    feed(fa, mkTick({ trade_type: 'buy', sender_address: b.w, token_amount: b.tok, bnb_amount: b.bnb, block_number: 140457928, log_index: b.li, price_bnb: ENTRY_PX, timestamp: BUY_AT - 5500 }));
  }
  openPos(fa, 'default', BUY_AT);
  const hitM = AbstractTradingEngine.prototype._postFillRtWaveExitHit;
  const ctx = { _factorAggregator: fa };
  const mkF = (priceBnb) => ({
    boughtByPointType: 'mm_early_confirm',
    buyPriceBnb: ENTRY_PX,
    currentPriceBnb: priceBnb,
    profitPercent: ((priceBnb - ENTRY_PX) / ENTRY_PX) * 100,
  });
  check('E1 建仓后 rtWaveMax=0；7 钱包同块卖回逐笔累计 1..7', () => {
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken').rtWaveMax, 0);
    for (let i = 0; i < sells.length; i++) {
      const s = sells[i];
      feed(fa, mkTick({ trade_type: 'sell', sender_address: s.w, token_amount: s.tok, bnb_amount: s.bnb, block_number: 140457937, log_index: s.li, price_bnb: s.px, timestamp: SELL_AT }));
      assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken').rtWaveMax, i + 1, `第 ${i + 1} 笔`);
    }
  });
  check('E2 第 3 笔（+3.20%）rtWaveMax=3 <4 → k=4 不触发（Boss 裁定 k=4 而非 k=3）', () => {
    // 用独立实例回放到第 3 笔
    const fa3 = newFA();
    for (const b of buys) feed(fa3, mkTick({ trade_type: 'buy', sender_address: b.w, token_amount: b.tok, bnb_amount: b.bnb, block_number: 140457928, log_index: b.li, price_bnb: ENTRY_PX, timestamp: BUY_AT - 5500 }));
    fa3.setBuyState('0xtoken', { buyPriceBnb: ENTRY_PX, buyPriceUsd: null, buyTime: BUY_AT, buySignalAt: BUY_AT });
    for (let i = 0; i < 3; i++) {
      const s = sells[i];
      feed(fa3, mkTick({ trade_type: 'sell', sender_address: s.w, token_amount: s.tok, bnb_amount: s.bnb, block_number: 140457937, log_index: s.li, price_bnb: s.px, timestamp: SELL_AT }));
    }
    assert.strictEqual(fa3.getPostFillRtWaveStats('0xtoken').rtWaveMax, 3);
    const f3 = mkF(sells[2].px);
    assert.ok(Math.abs(f3.profitPercent - 3.1979) < 0.01, `profit=${f3.profitPercent}`);
    assert.strictEqual(hitM.call({ _factorAggregator: fa3 }, '0xtoken', f3, SELL_AT), null, 'k=4 不因 3 笔触发');
  });
  check('E3 第 4 笔（+1.19%，dt=8.8s ≤10s）rtWaveMax=4 → 命中（静态 k=4 离场点 +1.19%）', () => {
    const f4 = mkF(sells[3].px);
    assert.ok(Math.abs(f4.profitPercent - 1.19) < 0.01, `profit=${f4.profitPercent}`);
    const r = hitM.call(ctx, '0xtoken', f4, SELL_AT);
    assert.ok(r, '应命中');
    assert.strictEqual(r.rtWaveMax, 7, '全 7 笔后 rtWaveMax=7');
    assert.strictEqual(r.anchorMs, BUY_AT);
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken', 'default', SELL_AT).rtWaveMax, 7);
  });
  check('E4 同状态若 elapsed > 10s（如 +10.01s）→ 不命中（早窗限定）', () => {
    const f4 = mkF(sells[3].px);
    assert.strictEqual(hitM.call(ctx, '0xtoken', f4, BUY_AT + 10001), null);
    assert.ok(hitM.call(ctx, '0xtoken', f4, BUY_AT + 10000));
  });
  check('E5 同状态若已浮盈 >=5% → 不命中（让利润跑）', () => {
    const fHi = mkF(ENTRY_PX * 1.06);
    assert.ok(fHi.profitPercent >= 5);
    assert.strictEqual(hitM.call(ctx, '0xtoken', fHi, SELL_AT), null);
  });
  check('E6 成交后 >10s 的卖单不进组（早窗折进 FA 写点）；读点于窗后归零', () => {
    const before = fa.getPostFillRtWaveStats('0xtoken').rtWaveMax;
    assert.strictEqual(before, 7);
    feed(fa, mkTick({ trade_type: 'sell', sender_address: sells[0].w, token_amount: sells[0].tok, bnb_amount: sells[0].bnb, block_number: 140457937, log_index: 500, price_bnb: ENTRY_PX * 1.02, timestamp: BUY_AT + 10001 }));
    assert.strictEqual(fa.getPostFillRtWaveStats('0xtoken').rtWaveMax, 7, '超窗卖单不计入组');
    const f4 = mkF(sells[3].px);
    assert.strictEqual(hitM.call(ctx, '0xtoken', f4, BUY_AT + 10001), null, '读点窗后归零 → 不命中');
    assert.ok(hitM.call(ctx, '0xtoken', f4, BUY_AT + 10000), '恰 10000ms 仍可命中');
  });
}

console.log(`\n结果: ${passed} 通过 / ${failed} 失败`);
process.exit(failed > 0 ? 1 : 0);
