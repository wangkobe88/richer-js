#!/usr/bin/env node
/**
 * 单测：T347 卖侧硬出口「做市币成交后无新买盘 → 立即全清」——零 DB 零网络。
 *
 * 机制（2026-12-16 用户裁定；静态依据 w48 四窗 158 做市回合）：
 *   做市三类型（market_maker_regular_pit / mm_early_confirm / market_maker_rhythm_pit）买入成交后
 *   [minWaitMs=5000, windowMs=8000] 内（T408 2026-12-19 用户裁定 2.5s→5s），任一 tick 到达时若「成交后累计外部买入额 < maxBuyBnb=0.02」
 *   → 引擎硬出口立即全清（不过卖确认窗 / 卖出过滤门）。
 *   A FA 原料（价格段写点）与读点真值表（T364：记账起点=成交锚所在整秒的下一秒——成交当秒买单不计）
 *   B 引擎 _noBuyExitHit 真值表（类型 / 时间窗边界 / 累计额边界）
 *   C hard-exit 卖腿形状与常数单一真相源
 *   D 事故现场复刻（区块链不打羊 10:56:24 形状 + T364 w0 回测 10:56:23 命中）
 *   E 两阶段 defer 喂食 ≡ 直推（恰计一次）
 *   F 清仓 / 再买重置
 *   G 两引擎接线源码锁
 *
 * 用法：node test/_test_mm_no_buy_exit.cjs
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FourMemeFactorAggregator = require('../src/services/FourMemeFactorAggregator');
const { AbstractTradingEngine } = require('../src/trading-engine/core/AbstractTradingEngine');
const { classifyExitKind } = require('../src/trading-engine/core/stall-sell-leg');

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
    block_number: 100, timestamp: T0 + 1000, tx_hash: '0xtx', log_index: 0,
  }, o, { log_index: o.log_index ?? (seq++) });
}
function feed(fa, t, defer = false) {
  if (defer) { fa.processTick(t, { deferWallet: true }); fa.applyWalletTick(t); }
  else fa.processTick(t, {});
}
function arm(fa, buyTimeMs, extra = {}) {
  fa.setBuyState('0xtoken', Object.assign({ buyPriceBnb: 1e-9, buyPriceUsd: null, buyTime: buyTimeMs, buySignalAt: buyTimeMs }, extra));
}

console.log('A. FA 原料（价格段写点）与读点真值表');
{
  const fa = newFA();
  // 成交前的外部买单（不应计入）
  feed(fa, mkTick({ timestamp: T0 + 1000, sender_address: 'wPre', bnb_amount: 0.5 }));
  const FILL = T0 + 5000 + 400; // buyTime 有小数毫秒：记账起点 = 所在整秒 T0+5000
  arm(fa, FILL);
  check('A1 新仓读点：anchorMs=成交时刻 / cumBuyBnb=0', () => {
    const st = fa.getPostFillBuyStats('0xtoken');
    assert.ok(st);
    assert.strictEqual(st.anchorMs, FILL);
    assert.strictEqual(st.cumBuyBnb, 0);
  });
  check('A2 成交前到达的买单不计（wPre 0.5 不在成交后累计里）', () => {
    assert.strictEqual(fa.getPostFillBuyStats('0xtoken').cumBuyBnb, 0);
  });
  check('A3 成交后买单按 bnb 累计（0.005 + 0.011 = 0.016）；卖单不计', () => {
    feed(fa, mkTick({ timestamp: FILL + 1500, sender_address: 'w1', bnb_amount: 0.005 }));
    feed(fa, mkTick({ timestamp: FILL + 2200, sender_address: 'w2', bnb_amount: 0.011 }));
    feed(fa, mkTick({ timestamp: FILL + 2300, sender_address: 'w3', trade_type: 'sell', bnb_amount: 0.4 }));
    const st = fa.getPostFillBuyStats('0xtoken');
    assert.ok(Math.abs(st.cumBuyBnb - 0.016) < 1e-12, `cum=${st.cumBuyBnb}`);
  });
  check('A4 链上 timestamp 早于成交锚所在整秒的买单不计（迟到旧行）', () => {
    const before = fa.getPostFillBuyStats('0xtoken').cumBuyBnb;
    feed(fa, mkTick({ timestamp: T0 + 4000, sender_address: 'wOld', bnb_amount: 9 }));
    assert.strictEqual(fa.getPostFillBuyStats('0xtoken').cumBuyBnb, before);
  });
  check('A5 无持仓读点 null；clearBuyState 后 null', () => {
    const fa2 = newFA();
    assert.strictEqual(fa2.getPostFillBuyStats('0xtoken'), null);
    fa2.clearBuyState('0xtoken');
    assert.strictEqual(fa2.getPostFillBuyStats('0xtoken'), null);
    arm(fa2, T0 + 6000);
    assert.ok(fa2.getPostFillBuyStats('0xtoken'));
    fa2.clearBuyState('0xtoken');
    assert.strictEqual(fa2.getPostFillBuyStats('0xtoken'), null);
  });
  check('A6 写点是价格段（processTick deferWallet 价格段已累计，applyWalletTick 不重复计）', () => {
    const fa2 = newFA();
    arm(fa2, T0 + 5000);
    const t = mkTick({ timestamp: T0 + 7000, sender_address: 'w1', bnb_amount: 0.3 });
    fa2.processTick(t, { deferWallet: true });
    assert.ok(Math.abs(fa2.getPostFillBuyStats('0xtoken').cumBuyBnb - 0.3) < 1e-12);
    fa2.applyWalletTick(t);
    assert.ok(Math.abs(fa2.getPostFillBuyStats('0xtoken').cumBuyBnb - 0.3) < 1e-12, '钱包段不得重复累计');
  });
  check('A7 T364：成交锚所在整秒的买单不计（含同秒后续块）；次秒起才累计', () => {
    const fa3 = newFA();
    arm(fa3, T0 + 5300); // 成交在 T0+5000 整秒内（亚秒 5300ms）
    feed(fa3, mkTick({ timestamp: T0 + 5000, sender_address: 'wSameSec', bnb_amount: 0.1188 })); // 同秒后续块：不计
    assert.strictEqual(fa3.getPostFillBuyStats('0xtoken').cumBuyBnb, 0, '成交当秒买单不得计入');
    feed(fa3, mkTick({ timestamp: T0 + 6000, sender_address: 'wNextSec', bnb_amount: 0.004 })); // 次秒：计
    assert.ok(Math.abs(fa3.getPostFillBuyStats('0xtoken').cumBuyBnb - 0.004) < 1e-12);
    feed(fa3, mkTick({ timestamp: T0 + 9000, sender_address: 'w3', bnb_amount: 0.0018 }));
    assert.ok(Math.abs(fa3.getPostFillBuyStats('0xtoken').cumBuyBnb - 0.0058) < 1e-12);
  });
}

console.log('B. 引擎 _noBuyExitHit 真值表');
{
  const hitM = AbstractTradingEngine.prototype._noBuyExitHit;
  const mkCtx = (st, premise = null) => ({ _factorAggregator: { getPostFillBuyStats: () => st, getEntryPremise: () => premise } });
  const st = { anchorMs: 1000, cumBuyBnb: 0 };
  const MM_TYPES = ['market_maker_regular_pit', 'mm_early_confirm', 'market_maker_rhythm_pit'];
  check('B1 做市三类型命中；其它类型 / null 不命中', () => {
    for (const t of MM_TYPES) {
      const r = hitM.call(mkCtx(st), 'tok', { boughtByPointType: t }, 6000);
      assert.ok(r, `${t} 应命中`);
      assert.strictEqual(r.elapsedMs, 5000);
      assert.strictEqual(r.cumBuyBnb, 0);
    }
    for (const t of ['steady_trend_climb', 'high_hold_retail', 'suspected_weak_zhuang', null, undefined]) {
      assert.strictEqual(hitM.call(mkCtx(st), 'tok', { boughtByPointType: t }, 6000), null, `${t} 不应命中`);
    }
    assert.strictEqual(hitM.call(mkCtx(st), 'tok', null, 6000), null);
  });
  check('B2 时间窗边界：4999ms 不命中 / 恰 5000ms 命中 / 恰 8000ms 命中 / 8001ms 不命中', () => {
    assert.strictEqual(hitM.call(mkCtx(st), 'tok', { boughtByPointType: MM_TYPES[0] }, 1000 + 4999), null);
    assert.ok(hitM.call(mkCtx(st), 'tok', { boughtByPointType: MM_TYPES[0] }, 1000 + 5000));
    assert.ok(hitM.call(mkCtx(st), 'tok', { boughtByPointType: MM_TYPES[0] }, 1000 + 8000));
    assert.strictEqual(hitM.call(mkCtx(st), 'tok', { boughtByPointType: MM_TYPES[0] }, 1000 + 8001), null);
  });
  check('B3 累计买入额边界：<0.02 命中；恰 0.02 不命中；0.0199 命中', () => {
    const f = { boughtByPointType: MM_TYPES[0] };
    assert.ok(hitM.call(mkCtx({ anchorMs: 1000, cumBuyBnb: 0.0199 }), 'tok', f, 6000));
    assert.strictEqual(hitM.call(mkCtx({ anchorMs: 1000, cumBuyBnb: 0.02 }), 'tok', f, 6000), null);
    assert.strictEqual(hitM.call(mkCtx({ anchorMs: 1000, cumBuyBnb: 0.5 }), 'tok', f, 6000), null);
    assert.strictEqual(hitM.call(mkCtx(null), 'tok', f, 6000), null);
  });
  check('B4 nowMs / anchorMs 非有限 → null（不误触发）', () => {
    const f = { boughtByPointType: MM_TYPES[0] };
    assert.strictEqual(hitM.call(mkCtx(st), 'tok', f, NaN), null);
    assert.strictEqual(hitM.call(mkCtx({ anchorMs: NaN, cumBuyBnb: 0 }), 'tok', f, 4000), null);
    assert.strictEqual(hitM.call(mkCtx({ anchorMs: null, cumBuyBnb: 0 }), 'tok', f, 4000), null);
  });
  check('B5 ★待确认前提（重跑首轮事故现场）：pending / checking 一律跳过；已确认 / 无前提照常命中', () => {
    const f = { boughtByPointType: 'mm_early_confirm' };
    // 事故现场：早买待确认仓位在 2s 时被本硬出口抢卖（不回退回合）→ 首买腿不可见、丢掉前提离场后的回补轮
    assert.strictEqual(hitM.call(mkCtx(st, { confirmed: false, checking: false }), 'tok', f, 6000), null);
    assert.strictEqual(hitM.call(mkCtx(st, { confirmed: false, checking: true }), 'tok', f, 6000), null);
    assert.ok(hitM.call(mkCtx(st, { confirmed: true, checking: false }), 'tok', f, 6000), '前提已确认 → 照常生效');
    assert.ok(hitM.call(mkCtx(st, null), 'tok', f, 6000), '无前提（普通做市 / 手工等）→ 照常生效');
  });
}

console.log('C. hard-exit 卖腿形状与常数单一真相源');
{
  const ctx = { _factorAggregator: { getPostFillBuyStats: () => ({ anchorMs: 1000, cumBuyBnb: 0.004 }) } };
  check('C1 常数对锁：MM_NO_BUY_EXIT = {minWaitMs:5000, windowMs:8000, maxBuyBnb:0.02}', () => {
    assert.deepStrictEqual(FourMemeFactorAggregator.MM_NO_BUY_EXIT, { minWaitMs: 5000, windowMs: 8000, maxBuyBnb: 0.02 });
  });
  check('C2 卖腿形状：id=noBuyExit / 全清 / 立即卖 / priority 0 / 无 maxExecutions', () => {
    const s = AbstractTradingEngine.prototype._noBuyExitStrategy.call(ctx, 'tok', { elapsedMs: 3180, cumBuyBnb: 0.0018 });
    assert.strictEqual(s.id, 'noBuyExit');
    assert.strictEqual(s.action, 'sell');
    assert.strictEqual(s.sellPercentage, 1);
    assert.strictEqual(s.cards, 'all');
    assert.strictEqual(s.bypassDebounce, true);
    assert.strictEqual(s.priority, 0);
    assert.strictEqual(s.maxExecutions, null);
    assert.ok(s.name.includes('成交后 3.2s') && s.name.includes('0.002B'), s.name);
  });
  check('C3 T364：noBuyExit 归离场 kind mm_exit（T371 起 P30 已删，仅离场分类留痕）', () => {
    const s = AbstractTradingEngine.prototype._noBuyExitStrategy.call(ctx, 'tok', { elapsedMs: 2500, cumBuyBnb: 0 });
    assert.strictEqual(classifyExitKind(s), 'mm_exit');
  });
}

console.log('D. 事故现场复刻（区块链不打羊 10:56:19.5 买入 → 10:56:24.2 无新买盘）');
{
  // 场景：成交后到 5.18s 只有一笔 0.0018 BNB 尘埃级买单，其余买单 ≥0.5 BNB 的对照臂不命中
  const fa = newFA();
  arm(fa, T0 + 5000); // 成交时刻
  check('D1 成交后 5.18s 只有 0.0018 买 → _noBuyExitHit 命中（cum 0.0018 < 0.02；T408 后 3.18s 不再命中）', () => {
    feed(fa, mkTick({ timestamp: T0 + 5000 + 5180, sender_address: 'wDust', bnb_amount: 0.0018 }));
    const factors = { boughtByPointType: 'mm_early_confirm' };
    assert.strictEqual(AbstractTradingEngine.prototype._noBuyExitHit.call(
      { _factorAggregator: fa }, '0xtoken', factors, T0 + 5000 + 3180), null, '3.18s 未到 5s 不命中');
    const h = AbstractTradingEngine.prototype._noBuyExitHit.call(
      { _factorAggregator: fa }, '0xtoken', factors, T0 + 5000 + 5180);
    assert.ok(h, '应命中');
    assert.ok(Math.abs(h.cumBuyBnb - 0.0018) < 1e-12);
    assert.strictEqual(h.elapsedMs, 5180);
  });
  check('D2 对照：成交后 1s 来了一笔像样买单 0.5 BNB → 窗口内后 tick 不命中', () => {
    const fa2 = newFA();
    arm(fa2, T0 + 5000);
    feed(fa2, mkTick({ timestamp: T0 + 6000, sender_address: 'wReal', bnb_amount: 0.5 }));
    feed(fa2, mkTick({ timestamp: T0 + 7000, sender_address: 'w2', bnb_amount: 0.004 }));
    const factors = { boughtByPointType: 'market_maker_regular_pit' };
    const h = AbstractTradingEngine.prototype._noBuyExitHit.call(
      { _factorAggregator: fa2 }, '0xtoken', factors, T0 + 11000);
    assert.strictEqual(h, null);
  });
  check('D3 成交后 4.9s（未到 minWait）不命中；5.0s 命中（即使只有 0.0018 尘买）', () => {
    const fa3 = newFA();
    arm(fa3, T0 + 5000);
    feed(fa3, mkTick({ timestamp: T0 + 9900, sender_address: 'wDust', bnb_amount: 0.0018 }));
    const factors = { boughtByPointType: 'mm_early_confirm' };
    const ctx = { _factorAggregator: fa3 };
    assert.strictEqual(AbstractTradingEngine.prototype._noBuyExitHit.call(ctx, '0xtoken', factors, T0 + 5000 + 4900), null);
    assert.ok(AbstractTradingEngine.prototype._noBuyExitHit.call(ctx, '0xtoken', factors, T0 + 5000 + 5000));
  });
  check('D4 成交后 8.1s（已出窗）不命中', () => {
    const fa4 = newFA();
    arm(fa4, T0 + 5000);
    feed(fa4, mkTick({ timestamp: T0 + 12000, sender_address: 'wDust', bnb_amount: 0.0018 }));
    assert.strictEqual(AbstractTradingEngine.prototype._noBuyExitHit.call(
      { _factorAggregator: fa4 }, '0xtoken', { boughtByPointType: 'mm_early_confirm' }, T0 + 5000 + 8100), null);
  });
  check('D5 ★T364 事故现场（w0 回测 区块链不打羊）：成交 19.3s + 同秒 blk53 买 0.1188 + 20s 买 0.004 + 23s 买 0.0018 → 23.0s 未到 5s 窗不命中、25.0s 命中', () => {
    // 旧口径（floor 锚）累计 = 0.1188+0.004+0.0018 = 0.1246 ≥ 0.02 → 不命中 → 拖到 10:56:30 下跌止损B −39%；
    // 新口径（成交次秒起）累计 = 0.004+0.0018 = 0.0058 < 0.02；T408 起 minWait=5s：23.0s（elapsed 3.7s）不命中，25.0s（elapsed 5.7s）命中
    const fa = newFA();
    const T = T0 + 19300; // 成交锚 19.3s（亚秒）
    arm(fa, T);
    feed(fa, mkTick({ timestamp: T0 + 19000, sender_address: 'wSameSecBlk53', bnb_amount: 0.1188 }));
    feed(fa, mkTick({ timestamp: T0 + 20000, sender_address: 'w20', bnb_amount: 0.004 }));
    feed(fa, mkTick({ timestamp: T0 + 23000, sender_address: 'w23', bnb_amount: 0.0018 }));
    const st = fa.getPostFillBuyStats('0xtoken');
    assert.ok(Math.abs(st.cumBuyBnb - 0.0058) < 1e-12, `新口径 cum=${st.cumBuyBnb}（应 0.0058，非旧口径 0.1246）`);
    assert.strictEqual(AbstractTradingEngine.prototype._noBuyExitHit.call(
      { _factorAggregator: fa }, '0xtoken', { boughtByPointType: 'mm_early_confirm' }, T0 + 23000), null, '23.0s elapsed 3.7s 未到 5s 窗不命中');
    const h = AbstractTradingEngine.prototype._noBuyExitHit.call(
      { _factorAggregator: fa }, '0xtoken', { boughtByPointType: 'mm_early_confirm' }, T0 + 25000);
    assert.ok(h, '25.0s tick 应命中无新买盘硬出口');
    assert.strictEqual(h.elapsedMs, 5700);
    assert.ok(Math.abs(h.cumBuyBnb - 0.0058) < 1e-12);
  });
}

console.log('E. 两阶段 defer 喂食 ≡ 直推（恰计一次）');
{
  const build = (defer) => {
    const fa = newFA();
    feed(fa, mkTick({ timestamp: T0 + 1000, sender_address: 'wPre', bnb_amount: 0.7 }), defer);
    arm(fa, T0 + 5000 + 300);
    feed(fa, mkTick({ timestamp: T0 + 6200, sender_address: 'w1', bnb_amount: 0.006 }), defer);
    feed(fa, mkTick({ timestamp: T0 + 6600, sender_address: 'w1', trade_type: 'sell', bnb_amount: 0.3 }), defer);
    feed(fa, mkTick({ timestamp: T0 + 7400, sender_address: 'w2', bnb_amount: 0.007 }), defer);
    return fa.getPostFillBuyStats('0xtoken');
  };
  check('E1 直推与 defer 累计读数逐位相同（0.013）', () => {
    const a = build(false), b = build(true);
    assert.strictEqual(a.anchorMs, b.anchorMs);
    assert.ok(Math.abs(a.cumBuyBnb - 0.013) < 1e-12, `direct=${a.cumBuyBnb}`);
    assert.ok(Math.abs(b.cumBuyBnb - 0.013) < 1e-12, `defer=${b.cumBuyBnb}`);
  });
}

console.log('F. 清仓 / 再买重置');
{
  const fa = newFA();
  arm(fa, T0 + 5000);
  feed(fa, mkTick({ timestamp: T0 + 6500, sender_address: 'w1', bnb_amount: 0.3 }));
  check('F1 clearBuyState → 无读点；再次 setBuyState 归零并重锚', () => {
    assert.ok(fa.getPostFillBuyStats('0xtoken').cumBuyBnb > 0.29);
    fa.clearBuyState('0xtoken');
    assert.strictEqual(fa.getPostFillBuyStats('0xtoken'), null);
    arm(fa, T0 + 9000);
    const st = fa.getPostFillBuyStats('0xtoken');
    assert.strictEqual(st.anchorMs, T0 + 9000);
    assert.strictEqual(st.cumBuyBnb, 0);
  });
}

console.log('G. 两引擎接线源码锁');
{
  const FM = SRC('src/trading-engine/implementations/FourMemeWssTradingEngine.js');
  const BT = SRC('src/trading-engine/implementations/BacktestEngine.js');
  const ABS = SRC('src/trading-engine/core/AbstractTradingEngine.js');
  const FA = SRC('src/services/FourMemeFactorAggregator.js');
  const methodBody = (src, sig) => {
    const i = src.indexOf(sig);
    assert.ok(i >= 0, `缺方法 ${sig}`);
    const j = src.indexOf('\n    }\n', i);
    return src.slice(i, j > i ? j + 6 : src.length);
  };
  check('G1 实时引擎持仓分支：_noBuyExitHit 挂在 T333 之后、_stopLossHit 之前，返回 + catch', () => {
    const i0 = FM.indexOf('const _fbExitHit = this._firstBlockExitHit(tokenAddress, factors);');
    const i1 = FM.indexOf('const _nbExitHit = this._noBuyExitHit(tokenAddress, factors, Date.now());');
    const i2 = FM.indexOf('const _slHit = this._stopLossHit(factors);', FM.indexOf('_onFactorsUpdated('));
    assert.ok(i0 > 0 && i1 > i0 && i2 > i1, '须在 T333 之后、止损之前');
    const seg = FM.slice(i1, i2);
    assert.ok(seg.includes('this._emitNoBuyExitSell(token, factors, Date.now(), _nbExitHit)'));
    assert.ok(seg.includes('return;'));
    assert.ok(seg.includes('.catch(e =>'));
  });
  check('G2 回测引擎持仓分支：_noBuyExitHit 挂在 T333 之后、_stopLossHit 之前，并 await 硬出口', () => {
    const i0 = BT.indexOf('const _fbExitHit = this._firstBlockExitHit(tick.token_address, factors);');
    const i1 = BT.indexOf('const _nbExitHit = this._noBuyExitHit(tick.token_address, factors, tickTs);');
    const i2 = BT.indexOf('const _slHit = this._stopLossHit(factors);', i0);
    assert.ok(i0 > 0 && i1 > i0 && i2 > i1);
    assert.ok(BT.slice(i1, i2).includes('await this._emitNoBuyExitSell(token, factors, tickTs, _nbExitHit)'));
  });
  check('G3 两引擎 _emitNoBuyExitSell 走 _emitSellSignal 全清链且不传 sellGate / debounce', () => {
    const fm = methodBody(FM, 'async _emitNoBuyExitSell(');
    const bt = methodBody(BT, 'async _emitNoBuyExitSell(');
    assert.ok(fm.includes('this._emitSellSignal(token, strategy, factors, null)'), fm);
    assert.ok(bt.includes('this._emitSellSignal(token, strategy, factors, nowTs, null)'), bt);
    assert.ok(!fm.includes(', sellGate') && !bt.includes(', sellGate'));
  });
  check('G4 基类：_noBuyExitHit 做市类型门 + 待确认前提让位 + 读 getPostFillBuyStats + 阈值读 MM_NO_BUY_EXIT；strategy id=noBuyExit', () => {
    assert.ok(ABS.includes('isMarketMakerBuyType(factors.boughtByPointType)'));
    assert.ok(ABS.includes('getPostFillBuyStats(tokenAddress)'));
    assert.ok(ABS.includes('getEntryPremise(tokenAddress)') && ABS.includes('premise && !premise.confirmed'));
    assert.ok(ABS.includes('MM_NO_BUY_EXIT.minWaitMs') && ABS.includes('MM_NO_BUY_EXIT.windowMs') && ABS.includes('MM_NO_BUY_EXIT.maxBuyBnb'));
    assert.ok(ABS.includes("id: 'noBuyExit'"));
  });
  check('G5 FA 源码锁：写点在价格段（早于 factorsUpdated 发射）、不依赖 deferred 门、setBuyState 建锚/清零', () => {
    const iAcc = FA.indexOf('_nbCumBnb = (_nbPos._nbCumBnb || 0) + bnbAmount');
    assert.ok(iAcc > 0);
    const iEmit = FA.indexOf("this.emit('factorsUpdated'", FA.indexOf('processTick(tick, opts = {})'));
    assert.ok(iEmit > iAcc, '写点须在价格段 factorsUpdated 发射之前');
    assert.ok(FA.includes('if (isBuy && bnbAmount > 0 && state._positions.size > 0)'));
    assert.ok(FA.includes('_nbAnchorMs: initBuyTime'));
    assert.ok(FA.includes('_nbCumBnb: 0,'));
    assert.ok(FA.includes('const _nbAnchorNextSec = Math.floor(_nbPos._nbAnchorMs / 1000) * 1000 + 1000;'));
    assert.ok(FA.includes('if (ts >= _nbAnchorNextSec) _nbPos._nbCumBnb'));
    assert.ok(FA.includes('getPostFillBuyStats(tokenAddress'));
    assert.ok(FA.includes('FourMemeFactorAggregator.MM_NO_BUY_EXIT = Object.freeze('));
  });
}

console.log(`\nT347 做市币成交后无新买盘硬出口单测：${passed} 通过，${failed} 失败`);
process.exit(failed ? 1 : 0);
