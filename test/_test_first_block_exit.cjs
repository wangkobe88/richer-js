#!/usr/bin/env node
/**
 * 单测：T333 卖侧硬出口「首块买入钱包清仓 → 立即全清」——零 DB 零网络。
 *
 * 机制（2026-12-16 用户裁定；静态依据 T332 / T332 续）：
 *   普通做市币（market_maker_regular_pit）持仓后 3 秒内，任一「首块（首笔非尘 tick 所在块）内买入
 *   ≥0.1 BNB 且买前仍持有」的钱包卖到累计买≈卖（净持仓≈0）→ 引擎硬出口立即全清（不过确认窗/过滤门）。
 *   A FA 原料与锁存真值表
 *   B 时间窗边界（恰 3s 触发 / 3.001s 不触发）
 *   C 资格过滤（首块买额 <0.1 / 非首块 / 买前已清仓）
 *   D 清仓与再买（clearBuyState 清事件；新仓重新快照）
 *   E 两阶段 defer 喂食 ≡ 直推
 *   F 抽象引擎方法：仅普通做市币命中、硬出口卖腿形状
 *   G 两引擎接线源码锁
 *
 * 用法：node test/_test_first_block_exit.cjs
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FourMemeFactorAggregator = require('../src/services/FourMemeFactorAggregator');
const { AbstractTradingEngine } = require('../src/trading-engine/core/AbstractTradingEngine');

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
/** 首块（block 100）：wDev 0.2/1000；wSmall 0.05/250；wSoldPre 0.2/1000（买前会清仓）；wLate 在 block 101 买 0.3/1500 */
function feedSetup(fa, opts = {}) {
  const feed = opts.defer
    ? (t) => { fa.processTick(t, { deferWallet: true }); fa.applyWalletTick(t); }
    : (t) => { fa.processTick(t, {}); };
  feed(mkTick({ block_number: 100, timestamp: T0 + 1000, sender_address: 'wDev', bnb_amount: 0.2, token_amount: 1000 }));
  feed(mkTick({ block_number: 100, timestamp: T0 + 1100, sender_address: 'wSmall', bnb_amount: 0.05, token_amount: 250 }));
  feed(mkTick({ block_number: 100, timestamp: T0 + 1200, sender_address: 'wSoldPre', bnb_amount: 0.2, token_amount: 1000 }));
  feed(mkTick({ block_number: 100, timestamp: T0 + 1300, sender_address: 'wSoldPre', trade_type: 'sell', bnb_amount: 0.1, token_amount: 1000 }));
  feed(mkTick({ block_number: 101, timestamp: T0 + 2000, sender_address: 'wLate', bnb_amount: 0.3, token_amount: 1500 }));
}
const FIRE = T0 + 5000;
function arm(fa) {
  fa.setBuyState('0xtoken', { buyPriceBnb: 1e-9, buyPriceUsd: null, buyTime: FIRE, buySignalAt: FIRE });
}
function sell(fa, w, ts, tok = 1000, block = 110) {
  fa.processTick(mkTick({ block_number: block, timestamp: ts, sender_address: w, trade_type: 'sell', token_amount: tok, bnb_amount: 0.2 }), {});
}

console.log('A. FA 原料与锁存真值表');
{
  const fa = newFA();
  feedSetup(fa);
  arm(fa);
  check('A1 入场时 watch 集只含合格钱包（wDev 首块 0.2≥0.1 ∧ 仍持有；wSmall <0.1 / wSoldPre 买前净 0 / wLate 非首块 均不入）', () => {
    const st = fa.getTokenState('0xtoken');
    const pos = st._positions.get('default');
    assert.ok(pos._fbExitWatch.has('wDev'), 'wDev须在watch');
    assert.ok(!pos._fbExitWatch.has('wSmall'));
    assert.ok(!pos._fbExitWatch.has('wSoldPre'));
    assert.ok(!pos._fbExitWatch.has('wLate'));
    assert.strictEqual(st._firstBlockBuyerBnb.get('wDev'), 0.2);
  });
  check('A2 买后未卖：读点 null', () => {
    assert.strictEqual(fa.getFirstBlockBuyerExit('0xtoken'), null);
  });
  check('A3 部分卖出不触发（net 仍 > 0）', () => {
    sell(fa, 'wDev', FIRE + 1000, 400);
    assert.strictEqual(fa.getFirstBlockBuyerExit('0xtoken'), null);
  });
  check('A4 ★ 卖到累计买≈卖（净≈0）→ 锁存 { atMs, wallet }', () => {
    sell(fa, 'wDev', FIRE + 2000, 600);
    const h = fa.getFirstBlockBuyerExit('0xtoken');
    assert.ok(h, '应触发');
    assert.strictEqual(h.atMs, FIRE + 2000);
    assert.strictEqual(h.wallet, 'wDev');
  });
  check('A5 锁存写一次（后续别的首块钱包清仓不改事件）', () => {
    sell(fa, 'wDev', FIRE + 2500, 0); // no-op
    assert.strictEqual(fa.getFirstBlockBuyerExit('0xtoken').atMs, FIRE + 2000);
  });
}

console.log('B. 时间窗边界（3s）');
{
  const fa1 = newFA(); feedSetup(fa1); arm(fa1);
  check('B1 恰 3s（dt=3000）触发', () => {
    sell(fa1, 'wDev', FIRE + 3000, 1000);
    assert.ok(fa1.getFirstBlockBuyerExit('0xtoken'));
  });
  const fa2 = newFA(); feedSetup(fa2); arm(fa2);
  check('B2 超 3s（dt=3001）不触发', () => {
    sell(fa2, 'wDev', FIRE + 3001, 1000);
    assert.strictEqual(fa2.getFirstBlockBuyerExit('0xtoken'), null);
  });
  const fa3 = newFA(); feedSetup(fa3); arm(fa3);
  check('B3 早于入场时刻的卖出不触发', () => {
    sell(fa3, 'wDev', FIRE - 1000, 1000);
    assert.strictEqual(fa3.getFirstBlockBuyerExit('0xtoken'), null);
  });
}

console.log('C. 资格过滤');
{
  const fa = newFA(); feedSetup(fa); arm(fa);
  check('C1 首块买额 <0.1 钱包清仓不触发（wSmall 0.05）', () => {
    sell(fa, 'wSmall', FIRE + 1000, 250);
    assert.strictEqual(fa.getFirstBlockBuyerExit('0xtoken'), null);
  });
  check('C2 非首块钱包清仓不触发（wLate block 101 买 0.3）', () => {
    sell(fa, 'wLate', FIRE + 1000, 1500);
    assert.strictEqual(fa.getFirstBlockBuyerExit('0xtoken'), null);
  });
  check('C3 买前已清仓的钱包不在 watch（其卖出/再无动作不触发）', () => {
    const st = fa.getTokenState('0xtoken');
    assert.ok(!st._positions.get('default')._fbExitWatch.has('wSoldPre'));
    assert.strictEqual(fa.getFirstBlockBuyerExit('0xtoken'), null);
  });
  check('C4 常数与静态挂载对锁（minBnb 0.1 / windowMs 3000）', () => {
    assert.deepStrictEqual(FourMemeFactorAggregator.FIRST_BLOCK_BUYER_EXIT, { minBnb: 0.1, windowMs: 3000 });
  });
}

console.log('D. clearBuyState / 再买');
{
  const fa = newFA(); feedSetup(fa); arm(fa);
  sell(fa, 'wDev', FIRE + 1000, 1000);
  check('D1 触发后 clearBuyState 清事件（新仓不继承）', () => {
    assert.ok(fa.getFirstBlockBuyerExit('0xtoken'));
    fa.clearBuyState('0xtoken');
    assert.strictEqual(fa.getFirstBlockBuyerExit('0xtoken'), null);
  });
  check('D2 再买重新快照：已清仓的 wDev 净 0 不入 watch（新仓无事件）', () => {
    fa.setBuyState('0xtoken', { buyPriceBnb: 1e-9, buyPriceUsd: null, buyTime: FIRE + 5000, buySignalAt: FIRE + 5000 });
    const st = fa.getTokenState('0xtoken');
    assert.ok(!st._positions.get('default')._fbExitWatch.has('wDev'));
    assert.strictEqual(fa.getFirstBlockBuyerExit('0xtoken'), null);
  });
}

console.log('E. 两阶段 defer 喂食 ≡ 直推');
{
  const fa = newFA(); feedSetup(fa, { defer: true }); arm(fa);
  check('E1 defer 喂食下首块买额/ watch 集与锁存一致', () => {
    const st = fa.getTokenState('0xtoken');
    assert.strictEqual(st._firstBlockBuyerBnb.get('wDev'), 0.2);
    assert.ok(st._positions.get('default')._fbExitWatch.has('wDev'));
    fa.processTick(mkTick({ block_number: 110, timestamp: FIRE + 2000, sender_address: 'wDev', trade_type: 'sell', token_amount: 1000, bnb_amount: 0.2 }), { deferWallet: true });
    fa.applyWalletTick(mkTick({ block_number: 110, timestamp: FIRE + 2000, sender_address: 'wDev', trade_type: 'sell', token_amount: 1000, bnb_amount: 0.2 }));
    const h = fa.getFirstBlockBuyerExit('0xtoken');
    assert.ok(h);
    assert.strictEqual(h.atMs, FIRE + 2000);
  });
}

console.log('F. 抽象引擎方法（仅普通做市币 / 硬出口卖腿形状）');
{
  const hit = { atMs: 1, wallet: 'wDev' };
  const ctx = { _factorAggregator: { getFirstBlockBuyerExit: () => hit } };
  const hitM = AbstractTradingEngine.prototype._firstBlockExitHit;
  check('F1 仅普通做市币 boughtByPointType 命中；早买待确认/其它/null 不命中', () => {
    assert.strictEqual(hitM.call(ctx, 'tok', { boughtByPointType: 'market_maker_regular_pit' }), hit);
    assert.strictEqual(hitM.call(ctx, 'tok', { boughtByPointType: 'mm_early_confirm' }), null);
    assert.strictEqual(hitM.call(ctx, 'tok', { boughtByPointType: 'steady_trend_climb' }), null);
    assert.strictEqual(hitM.call(ctx, 'tok', null), null);
  });
  check('F2 硬出口卖腿形状：id=firstBlockExit / 全清 / 立即卖 / priority 0', () => {
    const s = AbstractTradingEngine.prototype._firstBlockExitStrategy.call(ctx, 'tok', hit);
    assert.strictEqual(s.id, 'firstBlockExit');
    assert.strictEqual(s.action, 'sell');
    assert.strictEqual(s.sellPercentage, 1);
    assert.strictEqual(s.cards, 'all');
    assert.strictEqual(s.bypassDebounce, true);
    assert.strictEqual(s.priority, 0);
    assert.strictEqual(s.maxExecutions, null);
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
  check('G1 实时引擎持仓分支：_firstBlockExitHit 挂在 premise 之后、_stopLossHit 之前，失败被 catch', () => {
    const i1 = FM.indexOf('const _fbExitHit = this._firstBlockExitHit(tokenAddress, factors);');
    const i2 = FM.indexOf('const _slHit = this._stopLossHit(factors);', FM.indexOf('_onFactorsUpdated('));
    assert.ok(i1 > 0 && i2 > i1, '须在止损前调用');
    assert.ok(FM.slice(i1, i2).includes('this._emitFirstBlockExitSell(token, factors, Date.now(), _fbExitHit)'));
    assert.ok(FM.slice(i1, i2).includes(".catch(e =>"));
  });
  check('G2 回测引擎持仓分支：_firstBlockExitHit 挂在 tick 路径、_stopLossHit 之前，并 await 硬出口', () => {
    const i1 = BT.indexOf('const _fbExitHit = this._firstBlockExitHit(tick.token_address, factors);');
    const i2 = BT.indexOf('const _slHit = this._stopLossHit(factors);', BT.indexOf('const _fbExitHit'));
    assert.ok(i1 > 0 && i2 > i1);
    assert.ok(BT.slice(i1, i2).includes('await this._emitFirstBlockExitSell(token, factors, tickTs, _fbExitHit)'));
  });
  check('G3 两引擎 _emitFirstBlockExitSell 走 _emitSellSignal 全清链且不传 sellGate / debounce（不过确认窗与卖出门）', () => {
    const fm = methodBody(FM, 'async _emitFirstBlockExitSell(');
    const bt = methodBody(BT, 'async _emitFirstBlockExitSell(');
    assert.ok(fm.includes('this._emitSellSignal(token, strategy, factors, null)'), fm);
    assert.ok(bt.includes('this._emitSellSignal(token, strategy, factors, nowTs, null)'), bt);
    assert.ok(!fm.includes(', sellGate') && !bt.includes(', sellGate'));
  });
  check('G4 基类定义 _firstBlockExitHit / _firstBlockExitStrategy；仅普通做市币', () => {
    assert.ok(ABS.includes("factors.boughtByPointType !== 'market_maker_regular_pit'"));
    assert.ok(ABS.includes('getFirstBlockBuyerExit(tokenAddress)'));
    assert.ok(ABS.includes("id: 'firstBlockExit'"));
  });
  check('G5 FA 源码锁：首块买额写点读 state.firstBlockNumber；清仓检测在钱包段；setBuyState 建 watch 集', () => {
    assert.ok(FA.includes('Number(blockNumber) === state.firstBlockNumber'));
    assert.ok(FA.includes('_firstBlockBuyerBnb.set(walletAddr'));
    assert.ok(FA.includes("_fbExitWatch.has(walletAddr)"));
    assert.ok(FA.includes('getFirstBlockBuyerExit(tokenAddress'));
    assert.ok(FA.includes("_fbExitWatch: (() => {"));
  });
}

console.log(`\nT333 首块买入钱包清仓硬出口单测：${passed} 通过，${failed} 失败`);
process.exit(failed ? 1 : 0);
