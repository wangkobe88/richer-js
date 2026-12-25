#!/usr/bin/env node
/**
 * 单测：T379 早期做市「单块砸盘太狠 + 没有像样承接 → 立即全清」硬出口——零 DB 零网络。
 *
 * 机制（2026-12-18 用户裁定「好，这么落吧」；静态依据 T374 / T374 续）：
 *   早期做市三类型（mm_early_confirm / market_maker_regular_pit / market_maker_rhythm_pit）∧ 票龄 ≤30s ∧
 *   砸盘块前全史非尘成交额 ≤20 BNB；单块累计卖出 ≥0.8 BNB ∧ 最大单卖方 ≥0.3 BNB ∧ 自块前价跌 ≥15%
 *   → 观察 2s（承接买额 / 砸盘额 <50%）→ 立即全清（硬出口，不过确认窗/过滤门）。
 *   A FA 原料重放真值表（命中 / 阈值边界 / 观察窗 / 承接达标取消 / 新 slam 重置 / 入场前不算）
 *   B 两阶段 defer ≡ 直推
 *   C 引擎门：适用类型 × 票龄边界 × 硬出口卖腿形状
 *   D 两引擎接线源码锁（顺序=noBuyExit 之后 stopLoss 之前）
 *
 * 用法：node test/_test_early_slam_exit.cjs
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
    price_bnb: 1e-8, price_usd: 5, bnb_amount: 0.1, token_amount: 1000,
    block_number: 100, timestamp: T0 + 1000, tx_hash: '0xtx', log_index: 0,
  }, o, { log_index: o.log_index ?? (seq++) });
}
function feeder(fa, defer) {
  return defer
    ? (t) => { fa.processTick(t, { deferWallet: true }); fa.applyWalletTick({ ...t, price_accepted: t.price_accepted !== undefined ? t.price_accepted : true }); }
    : (t) => { fa.processTick(t, {}); };
}
const ENTRY = T0 + 3000;
/** 入场前：3 笔买共 2.0 BNB（价格 1e-8）→ 入场（buySignalAt=ENTRY） */
function pre(feed, opts = {}) {
  feed(mkTick({ block_number: 100, timestamp: T0 + 1000, sender_address: 'wPre1', bnb_amount: 0.5 }));
  feed(mkTick({ block_number: 100, timestamp: T0 + 1100, sender_address: 'wPre2', bnb_amount: 0.5 }));
  feed(mkTick({ block_number: 101, timestamp: T0 + 2000, sender_address: 'wPre3', bnb_amount: opts.preVol ? opts.preVol - 1.0 : 1.0 }));
}
function arm(fa) {
  fa.setBuyState('0xtoken', { buyPriceBnb: 1e-8, buyPriceUsd: null, buyTime: ENTRY, buySignalAt: ENTRY });
}
/** 入场后一笔买入（block 110 @ T0+4000, 1e-8），建立入场后基线价 → 之后 slam 参考价=1e-8 */
function afterEntry(feed) {
  feed(mkTick({ block_number: 110, timestamp: T0 + 4000, sender_address: 'wSmall', bnb_amount: 0.1, price_bnb: 1e-8 }));
}
/** 标准场景：slam 块 111 @ T0+5000 卖 0.9 @8e-9（−20%）；观察判定 tick(s) 见参数 */
function feedSlam(feed, o = {}) {
  feed(mkTick({
    block_number: o.slamBlock ?? 111, timestamp: o.slamTs ?? (T0 + 5000),
    sender_address: o.seller ?? 'wBig', trade_type: 'sell',
    bnb_amount: o.sellBnb ?? 0.9, token_amount: 1000, price_bnb: o.slamPrice ?? 8e-9, log_index: seq++,
  }));
}
function feedObs(feed, o = {}) {
  feed(mkTick({
    block_number: o.block ?? 112, timestamp: o.ts ?? (T0 + 7000), sender_address: o.who ?? 'wMid',
    trade_type: o.side ?? 'buy', bnb_amount: o.bnb ?? 0.4, token_amount: 1000,
    price_bnb: o.price ?? 8.6e-9, log_index: seq++,
  }));
}

console.log('A. FA 原料重放真值表');
{
  const fa = newFA(); const feed = feeder(fa, false);
  pre(feed); arm(fa); afterEntry(feed);
  feedSlam(feed);
  check('A1 slam 当 tick（观察 2s 未到）→ 未命中', () => {
    assert.strictEqual(fa.getSlamNoCoverExit('0xtoken', T0 + 5000), null);
  });
  feedObs(feed, { block: 112, ts: T0 + 6999, bnb: 0.3 });
  check('A2 观察窗内（+1999ms）即使有买入也未判定（<2000ms）', () => {
    assert.strictEqual(fa.getSlamNoCoverExit('0xtoken', T0 + 6999), null);
  });
  feedObs(feed, { block: 113, ts: T0 + 7000, bnb: 0.1, price: 8.6e-9 });
  check('A3 ★ +2000ms 判定 tick：cumBuy=0.4 / 砸 0.9 = 0.444 <0.5 → 命中（字段齐）', () => {
    const h = fa.getSlamNoCoverExit('0xtoken', T0 + 7000);
    assert.ok(h, '应命中');
    assert.strictEqual(h.hitMs, T0 + 7000);
    assert.strictEqual(h.sellBnb, 0.9);
    assert.strictEqual(h.topSellerBnb, 0.9);
    assert.strictEqual(Math.round(h.dropPct * 100) / 100, -20);
    assert.strictEqual(Math.round(h.cover * 1000) / 1000, 0.444);
    assert.strictEqual(h.volBefore, 2.1);
    assert.strictEqual(h.price, 8.6e-9);
  });
  feedObs(feed, { block: 114, ts: T0 + 7200, bnb: 0.01 });
  check('A4 as-of：命中只认当 tick（后续非触发 tick 不再返回旧命中）', () => {
    assert.strictEqual(fa.getSlamNoCoverExit('0xtoken', T0 + 7200), null);
  });
}
{
  // 承接达标（cover≥0.5）→ 取消；随后新 slam 重新计数
  const fa = newFA(); const feed = feeder(fa, false);
  pre(feed); arm(fa); afterEntry(feed); feedSlam(feed);
  feedObs(feed, { block: 112, ts: T0 + 7000, bnb: 0.45 }); // 0.45/0.9 = 0.5 恰线 → 不 <0.5
  check('A5 ★ 承接恰 50%（0.45/0.9）→ 放行不命中（< 严格小于）', () => {
    assert.strictEqual(fa.getSlamNoCoverExit('0xtoken', T0 + 7000), null);
  });
  feedSlam(feed, { slamBlock: 115, slamTs: T0 + 8000, seller: 'wBig2', sellBnb: 0.9, slamPrice: 7e-9 });
  feedObs(feed, { block: 116, ts: T0 + 10000, bnb: 0.1, price: 7.1e-9 });
  check('A6 取消后新 slam（新块）重新起算 → +2s 承接不足再次命中', () => {
    const h = fa.getSlamNoCoverExit('0xtoken', T0 + 10000);
    assert.ok(h, '应再次命中');
    assert.strictEqual(h.hitMs, T0 + 10000);
  });
}
{
  // 阈值边界
  const mkRun = (mut) => {
    const fa = newFA(); const feed = feeder(fa, false);
    mut.pre ? mut.pre(feed) : pre(feed);
    arm(fa); afterEntry(feed);
    mut.slam(feed);
    feedObs(feed, { block: 120, ts: T0 + 7000, bnb: 0.1 });
    return fa.getSlamNoCoverExit('0xtoken', T0 + 7000);
  };
  check('A7 卖出 0.79 < 0.8 → 不触发', () => {
    assert.strictEqual(mkRun({ slam: (f) => feedSlam(f, { sellBnb: 0.79 }) }), null);
  });
  check('A8 最大单卖方 0.25 < 0.3（四个卖方合计 1.0）→ 不触发', () => {
    const h = mkRun({ slam: (f) => {
      for (const w of ['wa', 'wb', 'wc', 'wd']) feedSlam(f, { seller: w, sellBnb: 0.25, slamPrice: 8e-9 });
    } });
    assert.strictEqual(h, null);
  });
  check('A9 跌幅 −14.9% > −15% → 不触发', () => {
    assert.strictEqual(mkRun({ slam: (f) => feedSlam(f, { slamPrice: 8.51e-9 }) }), null);
  });
  check('A10 跌幅恰 −15%（8.5e-9 / 1e-8）→ 触发', () => {
    const h = mkRun({ slam: (f) => feedSlam(f, { slamPrice: 8.5e-9 }) });
    assert.ok(h);
  });
  check('A11 砸盘块前全史成交额 21 BNB > 20 → 不触发', () => {
    const h = mkRun({
      pre: (f) => pre(f, { preVol: 21 }),
      slam: (f) => feedSlam(f, { sellBnb: 0.9 }),
    });
    assert.strictEqual(h, null);
  });
  check('A12 入场前发生同款 slam+承接不足（入场前）→ 入场后不追溯命中', () => {
    const fa = newFA(); const feed = feeder(fa, false);
    pre(feed);
    feedSlam(feed, { slamBlock: 105, slamTs: T0 + 2500, sellBnb: 0.9, slamPrice: 8e-9 });
    feedObs(feed, { block: 106, ts: T0 + 2999, bnb: 0.01 });
    arm(fa);
    feedObs(feed, { block: 110, ts: T0 + 4000, bnb: 0.1, price: 8.5e-9 });
    assert.strictEqual(fa.getSlamNoCoverExit('0xtoken', T0 + 4000), null, '入场前 slam 不算');
  });
}

console.log('B. 两阶段 defer ≡ 直推');
{
  const faD = newFA(); const fd = feeder(faD, false);
  pre(fd); arm(faD); afterEntry(fd); feedSlam(fd);
  feedObs(fd, { block: 112, ts: T0 + 6999, bnb: 0.3 });
  feedObs(fd, { block: 113, ts: T0 + 7000, bnb: 0.1 });
  const hd = faD.getSlamNoCoverExit('0xtoken', T0 + 7000);
  const faF = newFA(); const ff = feeder(faF, true);
  pre(ff); arm(faF); afterEntry(ff); feedSlam(ff);
  feedObs(ff, { block: 112, ts: T0 + 6999, bnb: 0.3 });
  feedObs(ff, { block: 113, ts: T0 + 7000, bnb: 0.1 });
  const hf = faF.getSlamNoCoverExit('0xtoken', T0 + 7000);
  check('B1 defer 喂食（价格段+钱包段）与直推逐字段一致', () => {
    assert.ok(hd && hf);
    for (const k of ['hitMs', 'hitBn', 'sellBnb', 'topSellerBnb', 'volBefore', 'cover', 'price']) assert.strictEqual(hf[k], hd[k], k);
  });
}

console.log('C. 引擎门：类型 × 票龄 × 卖腿形状');
{
  const FA = FourMemeFactorAggregator;
  const eng = Object.create(AbstractTradingEngine.prototype);
  const hit = { hitMs: 1, sellBnb: 0.9865, dropPct: -22.7, cover: 0.36 };
  eng._factorAggregator = { getSlamNoCoverExit: () => hit };
  const mkF = (bpt, age) => ({ boughtByPointType: bpt, tokenAgeSec: age });
  check('C1 适用类型：三类型通过；late / steady / null 拒绝', () => {
    for (const t of ['mm_early_confirm', 'market_maker_regular_pit', 'market_maker_rhythm_pit', 'market_maker_low_pit', 'mm_early_sellpoint_block']) {
      assert.strictEqual(eng._slamNoCoverExitHit('0xt', mkF(t, 7.8), 1), hit, t);
    }
    for (const t of ['market_maker_late_pit', 'steady_trend_climb', 'high_hold_retail', 'normal', null, undefined]) {
      assert.strictEqual(eng._slamNoCoverExitHit('0xt', mkF(t, 7.8), 1), null, String(t));
    }
  });
  check('C2 票龄门：恰 30 通过 / 30.01 拒绝 / 缺失拒绝', () => {
    assert.strictEqual(eng._slamNoCoverExitHit('0xt', mkF('mm_early_confirm', 30), 1), hit);
    assert.strictEqual(eng._slamNoCoverExitHit('0xt', mkF('mm_early_confirm', 30.01), 1), null);
    assert.strictEqual(eng._slamNoCoverExitHit('0xt', mkF('mm_early_confirm', null), 1), null);
    assert.strictEqual(eng._slamNoCoverExitHit('0xt', null, 1), null);
  });
  check('C3 参数单一真相源：SLAM_NO_COVER 常量 = 裁定值（0.8/0.3/15/2000/0.5/20/30）', () => {
    assert.strictEqual(FA.SLAM_NO_COVER.minBlockSellBnb, 0.8);
    assert.strictEqual(FA.SLAM_NO_COVER.minTopSellerBnb, 0.3);
    assert.strictEqual(FA.SLAM_NO_COVER.minDropPct, 15);
    assert.strictEqual(FA.SLAM_NO_COVER.observeMs, 2000);
    assert.strictEqual(FA.SLAM_NO_COVER.maxCoverRatio, 0.5);
    assert.strictEqual(FA.SLAM_NO_COVER.maxPreVolBnb, 20);
    assert.strictEqual(FA.SLAM_NO_COVER.maxTokenAgeSec, 30);
    assert.deepStrictEqual([...FA.SLAM_NO_COVER_TYPES], ['mm_early_confirm', 'market_maker_regular_pit', 'market_maker_rhythm_pit', 'market_maker_low_pit', 'mm_early_sellpoint_block', 'mm_early_sellpoint_famous', 'mm_early_sellpoint_peakcap', 'mm_early_sellpoint_effective_buy', 'mm_early_absorption_rebound', 'mm_early_sellpoint']);
  });
  check('C4 硬出口卖腿形状：id=slamNoCoverExit / 全清 / 立即卖 / P0 / 无上限 / 无锁', () => {
    const s = eng._slamNoCoverExitStrategy('0xt', hit);
    assert.strictEqual(s.id, 'slamNoCoverExit');
    assert.strictEqual(s.action, 'sell');
    assert.strictEqual(s.cards, 'all');
    assert.strictEqual(s.bypassDebounce, true);
    assert.strictEqual(s.priority, 0);
    assert.strictEqual(s.maxExecutions, null);
    assert.strictEqual(s.lockTokenAfterSell, false);
    assert.ok(s.name.includes('单块砸盘') && s.name.includes('0.99B') && s.name.includes('22.7%') && s.name.includes('36%'), s.name);
  });
}

console.log('D. 两引擎接线源码锁');
{
  const ab = SRC('src/trading-engine/core/AbstractTradingEngine.js');
  check('D1 AbstractTradingEngine 声明 _slamNoCoverExitHit / _slamNoCoverExitStrategy', () => {
    assert.ok(ab.includes('_slamNoCoverExitHit(tokenAddress, factors, nowMs) {'));
    assert.ok(ab.includes('_slamNoCoverExitStrategy(tokenAddress, hit = null) {'));
  });
  const be = SRC('src/trading-engine/implementations/BacktestEngine.js');
  const fe = SRC('src/trading-engine/implementations/FourMemeWssTradingEngine.js');
  check('D2 BacktestEngine：挂点顺序 noBuyExit → slamNoCoverExit → stopLoss；有 _emitSlamNoCoverExitSell', () => {
    const iNb = be.indexOf('this._noBuyExitHit(');
    const iSlam = be.indexOf('this._slamNoCoverExitHit(');
    const iSl = be.indexOf('this._stopLossHit(');
    assert.ok(iNb > 0 && iSlam > iNb && iSl > iSlam, `order ${iNb}/${iSlam}/${iSl}`);
    assert.ok(be.includes('async _emitSlamNoCoverExitSell(token, factors, nowTs, hit = null) {'));
    assert.ok(be.indexOf('await this._emitSlamNoCoverExitSell(') > iSlam);
  });
  check('D3 FourMemeWssTradingEngine：挂点顺序 noBuyExit → slamNoCoverExit → stopLoss；有 _emitSlamNoCoverExitSell', () => {
    const iNb = fe.indexOf('this._noBuyExitHit(');
    const iSlam = fe.indexOf('this._slamNoCoverExitHit(');
    const iSl = fe.indexOf('this._stopLossHit(');
    assert.ok(iNb > 0 && iSlam > iNb && iSl > iSlam, `order ${iNb}/${iSlam}/${iSl}`);
    assert.ok(fe.includes('async _emitSlamNoCoverExitSell(token, factors, nowMs, hit = null) {'));
    assert.ok(fe.indexOf('this._emitSlamNoCoverExitSell(') > iSlam);
  });
}

console.log(`\n_test_early_slam_exit: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
