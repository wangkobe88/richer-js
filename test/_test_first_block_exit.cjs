#!/usr/bin/env node
/**
 * 单测：T333 卖侧硬出口「首块买入钱包清仓 → 立即全清」+ T359 同秒承接豁免——零 DB 零网络。
 *
 * 机制（2026-12-16 用户裁定；静态依据 T332 / T332 续）：
 *   普通做市币（market_maker_regular_pit）持仓后 3 秒内，任一「首块（首笔非尘 tick 所在块）内买入
 *   ≥0.1 BNB 且买前仍持有」的钱包卖到累计买≈卖（净持仓≈0）→ 引擎硬出口全清（不过确认窗/过滤门）。
 *
 * T359 同秒承接豁免（2026-12-17 用户看回测 dfe3d767 票 GOATKING 信号页「首钱包卖出离场的同时有承接，
 *   我认为应该豁免」）：清仓卖单 tick 起、同一 block_time 整秒内（含同一整秒的后续块）链上序在清仓 tick
 *   之后的买入合计 ≥ 0.1 BNB → 有买盘承接，本次清仓不触发硬出口；承接买盘须等该整秒结束（下一整秒首笔
 *   tick 到达）才能看全 → 非豁免情形硬出口顺延到该 tick 执行（此时才锁存 _fbExitAt）。
 *
 *   A FA 原料与结算真值表（pending → 下一整秒结算）
 *   B 时间窗边界（恰 3s 触发 / 3.001s 不触发）
 *   C 资格过滤（首块买额 <0.1 / 非首块 / 买前已清仓）
 *   D 清仓与再买（clearBuyState 清事件；新仓重新快照）
 *   E 两阶段 defer 喂食 ≡ 直推
 *   F 抽象引擎方法：仅普通做市币命中、硬出口卖腿形状
 *   G 两引擎接线源码锁
 *   H T359 同秒承接豁免（清仓 tick 之后同秒买盘 ≥0.1 BNB）
 *   I T359 事故现场反证 + 源码锁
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
/** 首块两个 ≥0.1 钱包（wDev 0.2/1000、wDev2 0.2/1000）——同秒多钱包清仓形状 */
function feedSetupTwoWatch(fa, opts = {}) {
  const feed = opts.defer
    ? (t) => { fa.processTick(t, { deferWallet: true }); fa.applyWalletTick(t); }
    : (t) => { fa.processTick(t, {}); };
  feed(mkTick({ block_number: 100, timestamp: T0 + 1000, sender_address: 'wDev', bnb_amount: 0.2, token_amount: 1000 }));
  feed(mkTick({ block_number: 100, timestamp: T0 + 1100, sender_address: 'wDev2', bnb_amount: 0.2, token_amount: 1000 }));
}
const FIRE = T0 + 5000;
function arm(fa, t = FIRE) {
  fa.setBuyState('0xtoken', { buyPriceBnb: 1e-9, buyPriceUsd: null, buyTime: t, buySignalAt: t });
}
/** 喂一笔 tick（直推 / defer 两阶段） */
function feed(fa, t, opts = {}) {
  if (opts.defer) { fa.processTick(t, { deferWallet: true }); fa.applyWalletTick(t); }
  else fa.processTick(t, {});
}
function sell(fa, w, ts, tok = 1000, block = 110, li = null, opts = {}) {
  feed(fa, mkTick({ block_number: block, timestamp: ts, sender_address: w, trade_type: 'sell', token_amount: tok, bnb_amount: 0.2, log_index: li ?? undefined }), opts);
}
function buy(fa, w, ts, bnb, tok = 10, block = 111, li = null, opts = {}) {
  feed(fa, mkTick({ block_number: block, timestamp: ts, sender_address: w, trade_type: 'buy', bnb_amount: bnb, token_amount: tok, log_index: li ?? undefined }), opts);
}
/** 喂下一整秒的一笔小额 tick（<0.1B 不计承接）触发 pending 结算 */
function nextSecondTick(fa, ts, opts = {}) {
  const next = Math.floor(ts / 1000) * 1000 + 1000;
  buy(fa, 'wNext', next, 0.001, 10, 200, null, opts);
  return next;
}

console.log('A. FA 原料与结算真值表（T359 起清仓挂 pending，下一整秒结算）');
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
    sell(fa, 'wDev', FIRE + 1000, 400, 110);
    assert.strictEqual(fa.getFirstBlockBuyerExit('0xtoken'), null);
  });
  check('A4 卖到累计买≈卖（净≈0）→ 挂 pending（未结算前读点 null）；下一整秒首 tick 结算 → 锁存 { atMs, wallet }', () => {
    sell(fa, 'wDev', FIRE + 2000, 600, 111);
    assert.strictEqual(fa.getFirstBlockBuyerExit('0xtoken'), null, '清仓 tick 当刻只挂 pending 不立即触发');
    const st = fa.getTokenState('0xtoken');
    assert.ok(st._positions.get('default')._fbExitPending, '应有 pending');
    nextSecondTick(fa, FIRE + 2000);
    const h = fa.getFirstBlockBuyerExit('0xtoken');
    assert.ok(h, '下一整秒结算后应触发');
    assert.strictEqual(h.atMs, FIRE + 2000);
    assert.strictEqual(h.wallet, 'wDev');
  });
  check('A5 锁存写一次（后续别的首块钱包清仓不改事件）', () => {
    sell(fa, 'wDev', FIRE + 2500, 0, 112);
    assert.strictEqual(fa.getFirstBlockBuyerExit('0xtoken').atMs, FIRE + 2000);
  });
}

console.log('B. 时间窗边界（3s）');
{
  const fa1 = newFA(); feedSetup(fa1); arm(fa1);
  check('B1 恰 3s（dt=3000）触发（清仓 tick 挂 pending → 下一整秒结算）', () => {
    sell(fa1, 'wDev', FIRE + 3000, 1000, 110);
    assert.strictEqual(fa1.getFirstBlockBuyerExit('0xtoken'), null);
    nextSecondTick(fa1, FIRE + 3000);
    assert.ok(fa1.getFirstBlockBuyerExit('0xtoken'));
  });
  const fa2 = newFA(); feedSetup(fa2); arm(fa2);
  check('B2 超 3s（dt=3001）不触发', () => {
    sell(fa2, 'wDev', FIRE + 3001, 1000, 110);
    nextSecondTick(fa2, FIRE + 3001);
    assert.strictEqual(fa2.getFirstBlockBuyerExit('0xtoken'), null);
  });
  const fa3 = newFA(); feedSetup(fa3); arm(fa3);
  check('B3 早于入场时刻的卖出不触发', () => {
    sell(fa3, 'wDev', FIRE - 1000, 1000, 110);
    nextSecondTick(fa3, FIRE - 1000);
    assert.strictEqual(fa3.getFirstBlockBuyerExit('0xtoken'), null);
  });
}

console.log('C. 资格过滤');
{
  const fa = newFA(); feedSetup(fa); arm(fa);
  check('C1 首块买额 <0.1 钱包清仓不触发（wSmall 0.05）', () => {
    sell(fa, 'wSmall', FIRE + 1000, 250, 110);
    nextSecondTick(fa, FIRE + 1000);
    assert.strictEqual(fa.getFirstBlockBuyerExit('0xtoken'), null);
  });
  check('C2 非首块钱包清仓不触发（wLate block 101 买 0.3）', () => {
    sell(fa, 'wLate', FIRE + 1000, 1500, 111);
    nextSecondTick(fa, FIRE + 1000);
    assert.strictEqual(fa.getFirstBlockBuyerExit('0xtoken'), null);
  });
  check('C3 买前已清仓的钱包不在 watch（其卖出/再无动作不触发）', () => {
    const st = fa.getTokenState('0xtoken');
    assert.ok(!st._positions.get('default')._fbExitWatch.has('wSoldPre'));
    assert.strictEqual(fa.getFirstBlockBuyerExit('0xtoken'), null);
  });
  check('C4 常数与静态挂载对锁（minBnb 0.1 / windowMs 3000 / absorbMinBnb 0.1）', () => {
    assert.deepStrictEqual(FourMemeFactorAggregator.FIRST_BLOCK_BUYER_EXIT, { minBnb: 0.1, windowMs: 3000, absorbMinBnb: 0.1 });
  });
}

console.log('D. clearBuyState / 再买');
{
  const fa = newFA(); feedSetup(fa); arm(fa);
  sell(fa, 'wDev', FIRE + 1000, 1000, 110);
  nextSecondTick(fa, FIRE + 1000);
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
  check('E1 defer 喂食下首块买额/ watch 集与锁存一致（清仓挂 pending → 下一整秒结算）', () => {
    const st = fa.getTokenState('0xtoken');
    assert.strictEqual(st._firstBlockBuyerBnb.get('wDev'), 0.2);
    assert.ok(st._positions.get('default')._fbExitWatch.has('wDev'));
    sell(fa, 'wDev', FIRE + 2000, 1000, 110, null, { defer: true });
    assert.strictEqual(fa.getFirstBlockBuyerExit('0xtoken'), null);
    nextSecondTick(fa, FIRE + 2000, { defer: true });
    const h = fa.getFirstBlockBuyerExit('0xtoken');
    assert.ok(h);
    assert.strictEqual(h.atMs, FIRE + 2000);
  });
  const fa2 = newFA(); feedSetup(fa2, { defer: true }); arm(fa2);
  check('E2 defer 喂食下同秒承接豁免 ≡ 直推（清仓后同秒买 0.2B → 豁免）', () => {
    sell(fa2, 'wDev', FIRE + 2000, 1000, 110, null, { defer: true });
    buy(fa2, 'wOther', FIRE + 2000, 0.2, 10, 111, 50, { defer: true });
    nextSecondTick(fa2, FIRE + 2000, { defer: true });
    assert.strictEqual(fa2.getFirstBlockBuyerExit('0xtoken'), null);
    assert.strictEqual(fa2.getTokenState('0xtoken')._positions.get('default')._fbExitAbsorbBnb, 0.2);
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

console.log('H. T359 同秒承接豁免（清仓 tick 之后、同 block_time 整秒内买入 ≥0.1 BNB）');
{
  const TCL = FIRE + 1000; // 清仓整秒（T0+6000，恰为整秒边界）
  check('H1 清仓 tick 后同秒买 0.1 BNB → 豁免（下一整秒结算不触发；absorb 留痕 0.1 / 豁免整秒）', () => {
    const fa = newFA(); feedSetup(fa); arm(fa);
    sell(fa, 'wDev', TCL, 1000, 110, 50); // li=50
    buy(fa, 'wOther', TCL, 0.1, 10, 111, 10);
    nextSecondTick(fa, TCL);
    assert.strictEqual(fa.getFirstBlockBuyerExit('0xtoken'), null);
    const pos = fa.getTokenState('0xtoken')._positions.get('default');
    assert.strictEqual(pos._fbExitAbsorbBnb, 0.1);
    assert.strictEqual(pos._fbExitExemptSec, TCL);
    assert.strictEqual(pos._fbExitPending, null);
    assert.strictEqual(pos._fbExitAt, null);
  });
  check('H2 同秒清仓 tick 之前的买盘不算承接（砸盘前拉升 1.0B → 仍触发）', () => {
    const fa = newFA(); feedSetup(fa); arm(fa);
    buy(fa, 'wBefore', TCL, 1.0, 100, 109, 10); // 前一整秒？同秒更早块（bn 109 < 110）
    sell(fa, 'wDev', TCL, 1000, 110, 50);
    nextSecondTick(fa, TCL);
    const h = fa.getFirstBlockBuyerExit('0xtoken');
    assert.ok(h, '清仓前同秒买盘不计承接 → 应触发');
    assert.strictEqual(h.atMs, TCL);
    assert.strictEqual(h.wallet, 'wDev');
  });
  check('H3 链上序：同块 log_index 更大算承接 / 更小不算', () => {
    const fa1 = newFA(); feedSetup(fa1); arm(fa1);
    sell(fa1, 'wDev', TCL, 1000, 110, 50);
    buy(fa1, 'wAfter', TCL, 0.12, 10, 110, 51); // 同块 li 更大
    nextSecondTick(fa1, TCL);
    assert.strictEqual(fa1.getFirstBlockBuyerExit('0xtoken'), null, '同块 li>清仓 li 算承接 → 豁免');
    const fa2 = newFA(); feedSetup(fa2); arm(fa2);
    sell(fa2, 'wDev', TCL, 1000, 110, 50);
    buy(fa2, 'wBefore', TCL, 0.5, 10, 110, 49); // 同块 li 更小
    nextSecondTick(fa2, TCL);
    assert.ok(fa2.getFirstBlockBuyerExit('0xtoken'), '同块 li<清仓 li 不算承接 → 触发');
  });
  check('H4 恰线边界：0.09999 不豁免 / 0.1 豁免', () => {
    const fa1 = newFA(); feedSetup(fa1); arm(fa1);
    sell(fa1, 'wDev', TCL, 1000, 110, 50);
    buy(fa1, 'wOther', TCL, 0.09999, 10, 111, 10);
    nextSecondTick(fa1, TCL);
    assert.ok(fa1.getFirstBlockBuyerExit('0xtoken'), '0.09999 < 0.1 → 不豁免');
    const fa2 = newFA(); feedSetup(fa2); arm(fa2);
    sell(fa2, 'wDev', TCL, 1000, 110, 50);
    buy(fa2, 'wOther', TCL, 0.1, 10, 111, 10);
    nextSecondTick(fa2, TCL);
    assert.strictEqual(fa2.getFirstBlockBuyerExit('0xtoken'), null, '恰线 0.1 → 豁免');
  });
  check('H5 下一秒的大买单不计承接（窗口=清仓 tick 所在整秒）', () => {
    const fa = newFA(); feedSetup(fa); arm(fa);
    sell(fa, 'wDev', TCL, 1000, 110, 50);
    buy(fa, 'wNextSec', TCL + 1000, 1.0, 10, 115, 10); // 下一整秒
    nextSecondTick(fa, TCL + 1000);
    assert.ok(fa.getFirstBlockBuyerExit('0xtoken'), '不同整秒买盘不计 → 触发');
  });
  check('H6 同秒后续块多笔买入合计跨线（0.06 + 0.06 = 0.12）→ 豁免', () => {
    const fa = newFA(); feedSetup(fa); arm(fa);
    sell(fa, 'wDev', TCL, 1000, 110, 50);
    buy(fa, 'wA', TCL, 0.06, 5, 111, 10);
    buy(fa, 'wB', TCL, 0.06, 5, 112, 10);
    nextSecondTick(fa, TCL);
    assert.strictEqual(fa.getFirstBlockBuyerExit('0xtoken'), null);
    assert.ok(Math.abs(fa.getTokenState('0xtoken')._positions.get('default')._fbExitAbsorbBnb - 0.12) < 1e-12);
  });
  check('H7 已豁免后同整秒另一 watch 钱包清仓不再触发（同秒多钱包清仓形状）', () => {
    const fa = newFA(); feedSetupTwoWatch(fa); arm(fa);
    sell(fa, 'wDev', TCL, 1000, 110, 50);
    buy(fa, 'wOther', TCL, 0.3, 10, 111, 10);
    sell(fa, 'wDev2', TCL, 1000, 112, 20); // 同秒稍后另一 watch 钱包清仓
    nextSecondTick(fa, TCL);
    assert.strictEqual(fa.getFirstBlockBuyerExit('0xtoken'), null);
  });
  check('H8 两阶段 defer：钱包段晚到（清仓 tick 价格段已在、晚于下一整秒到达）仍按链上序结算', () => {
    const fa = newFA(); feedSetup(fa); arm(fa);
    // 清仓 tick 价格段 + 同秒后续块买单价格段先到（wallet 段尚未回推）
    fa.processTick(mkTick({ block_number: 110, timestamp: TCL, sender_address: 'wDev', trade_type: 'sell', token_amount: 1000, bnb_amount: 0.2, log_index: 50 }), { deferWallet: true });
    fa.processTick(mkTick({ block_number: 111, timestamp: TCL, sender_address: 'wOther', trade_type: 'buy', bnb_amount: 0.25, token_amount: 500, log_index: 10 }), { deferWallet: true });
    // 下一整秒 tick 价格段先到 → 结算？此时清仓钱包段还没到（pending 尚未建立）
    fa.processTick(mkTick({ block_number: 112, timestamp: TCL + 1000, sender_address: 'wNext', trade_type: 'buy', bnb_amount: 0.001, token_amount: 10, log_index: 10 }), { deferWallet: true });
    // 晚到 wallet 段（乱序回推）：清仓钱包段到 → 发现整秒已过 → 立即用已记录同秒买行结算
    fa.applyWalletTick(mkTick({ block_number: 110, timestamp: TCL, sender_address: 'wDev', trade_type: 'sell', token_amount: 1000, bnb_amount: 0.2, log_index: 50 }));
    fa.applyWalletTick(mkTick({ block_number: 111, timestamp: TCL, sender_address: 'wOther', trade_type: 'buy', bnb_amount: 0.25, token_amount: 500, log_index: 10 }));
    fa.applyWalletTick(mkTick({ block_number: 112, timestamp: TCL + 1000, sender_address: 'wNext', trade_type: 'buy', bnb_amount: 0.001, token_amount: 10, log_index: 10 }));
    assert.strictEqual(fa.getFirstBlockBuyerExit('0xtoken'), null, '晚到钱包段 + 同秒承接已记录 → 豁免');
    assert.ok(Math.abs(fa.getTokenState('0xtoken')._positions.get('default')._fbExitAbsorbBnb - 0.25) < 1e-12);
  });
  check('H9 pending 期间 clearBuyState → pending 随仓清除（新仓无残留）', () => {
    const fa = newFA(); feedSetup(fa); arm(fa);
    sell(fa, 'wDev', TCL, 1000, 110, 50);
    fa.clearBuyState('0xtoken');
    nextSecondTick(fa, TCL);
    assert.strictEqual(fa.getFirstBlockBuyerExit('0xtoken'), null);
  });
}

console.log('I. T359 事故现场反证 + 源码锁');
{
  const TCL = FIRE + 1000;
  const runCase2 = (withAbsorbBuy) => {
    const fa = newFA(); feedSetupTwoWatch(fa); arm(fa);
    sell(fa, 'wDev', TCL, 1000, 110, 678);
    sell(fa, 'wDev2', TCL, 1000, 110, 708);
    buy(fa, 'wDust', TCL, 0.004, 20, 110, 835);
    if (withAbsorbBuy) buy(fa, 'wDip', TCL, 0.297, 34000, 111, 146);
    nextSecondTick(fa, TCL);
    return fa;
  };
  check('I1 案源形状（同秒承接买 0.004+0.297=0.301 ≥0.1）→ 豁免不卖', () => {
    const fa = runCase2(true);
    assert.strictEqual(fa.getFirstBlockBuyerExit('0xtoken'), null);
    const pos = fa.getTokenState('0xtoken')._positions.get('default');
    assert.strictEqual(pos._fbExitAt, null);
    assert.ok(Math.abs(pos._fbExitAbsorbBnb - 0.301) < 1e-12);
  });
  check('I2 同一形状去掉 0.297 承接买单（仅剩 0.004 尘单）→ 下一整秒结算触发硬出口（承接是豁免因）', () => {
    const fa = runCase2(false);
    const h = fa.getFirstBlockBuyerExit('0xtoken');
    assert.ok(h, '无承接应触发');
    assert.strictEqual(h.atMs, TCL);
    assert.strictEqual(h.wallet, 'wDev');
  });
  check('I3 只有 0.004 尘单 + 同秒后续 <0.1 承接（0.09）→ 不豁免', () => {
    const fa = newFA(); feedSetupTwoWatch(fa); arm(fa);
    sell(fa, 'wDev', TCL, 1000, 110, 678);
    buy(fa, 'wDust', TCL, 0.004, 20, 110, 835);
    buy(fa, 'wSmallBuy', TCL, 0.09, 10000, 111, 146);
    nextSecondTick(fa, TCL);
    assert.ok(fa.getFirstBlockBuyerExit('0xtoken'));
  });
  check('I4 事故现场反证：去掉同秒承接豁免（把 absorb 线设成 Infinity 的静态等价——源码锁确认线读取常量）', () => {
    const FA = SRC('src/services/FourMemeFactorAggregator.js');
    assert.ok(/absorbBnb\s*>=\s*FIRST_BLOCK_BUYER_EXIT_ABSORB_MIN_BNB/.test(FA), '豁免判据须读取 absorb 常量');
    assert.ok(/const FIRST_BLOCK_BUYER_EXIT_ABSORB_MIN_BNB = 0\.1;/.test(FA));
    assert.ok(!/absorbBnb\s*>=\s*Infinity/.test(FA));
  });
  check('I5 源码锁：价格段写点（买行记录+跨整秒结算）在 _applyWalletAggregation 之前；钱包段挂 pending', () => {
    const FA = SRC('src/services/FourMemeFactorAggregator.js');
    const iNote = FA.indexOf('this._fbNotePriceTick(state, ts, isBuy, bnbAmount, blockNumber, tick);');
    const iWallet = FA.indexOf('this._applyWalletAggregation(state, tick, { isBuy, bnbAmount, tokenAmount, blockNumber });');
    assert.ok(iNote > 0 && iWallet > iNote, '价格段写点须在钱包段之前');
    assert.ok(FA.includes('_fbPos._fbExitPending = {'));
    assert.ok(FA.includes('this._fbResolvePending(state, _fbPos);'));
    assert.ok(FA.includes('if (isBuy && bnbAmount > 0 && state._positions.size > 0) {'), '持仓期才记买行');
    assert.ok(FA.includes("if (pend.bn != null && e.bn != null) {"), '链上序过滤');
  });
  check('I6 静态导出 absorbMinBnb=0.1 与逻辑常量对锁', () => {
    assert.strictEqual(FourMemeFactorAggregator.FIRST_BLOCK_BUYER_EXIT.absorbMinBnb, 0.1);
  });
}

console.log(`\nT333 首块买入钱包清仓硬出口 + T359 同秒承接豁免单测：${passed} 通过，${failed} 失败`);
process.exit(failed ? 1 : 0);
