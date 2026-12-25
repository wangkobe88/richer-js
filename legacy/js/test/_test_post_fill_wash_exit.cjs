#!/usr/bin/env node
/**
 * 单测：post-fill wash exit（P-20261222-238a-postwash，Boss 裁定 k=3）——零 DB 零网络。
 *
 * 机制：做市系 6 类型持仓后，成交后新增的「同块卖→买精确同额 BNB 对倒对」（|ln(buy/sell)| <= 1e-6，
 * 块内按 log_index 卖先于买、每卖至多配一次）累计 >= 3 对 ∧ 当前 profitPercent < 5% → 硬出口立即全清
 * （bypass 卖确认窗 / 卖出过滤门；同 firstBlockExit/noBuyExit/slamNoCover 硬出口族）。
 *
 * 覆盖：
 *  A FA 因子真值表（精确档边界 / 先买后卖不配 / 跨块不配 / log_index 序 / 同钱包也算 / 每卖至多配一次 /
 *    无卖单 share=null / defer 两阶段与直推等价 / 块表裁剪）
 *  B FA 持仓后差值读点 getPostFillWashStats（锚快照 / 补买重锚 / 清仓 null / 跨成交边界）
 *  C 引擎 _postFillWashExitHit 真值表（类型 / k=3 边界 / profitPercent<5 边界 / 缺价 fail-open / premise 跳过 /
 *    _sellHardExitsEnabled 停用）
 *  D 卖腿形状与常数单一真相源（POST_FILL_WASH_EXIT = {minPairs:3, maxProfitPct:5}；classifyExitKind=other）
 *  E 两引擎挂点顺序与 FA 价格段写点源码锁
 *  F 事故现场复刻（E/Skill 0x238a0b30…7777：fire 帧 1 对 → 成交后第 3 对 7s 块命中）
 *
 * 用法：node test/_test_post_fill_wash_exit.cjs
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
function fm(fa) { return fa.buildFactorMap('0xtoken', T0 + 5000) || {}; }
function pair(fa, si, bi, bnbSell, bnbBuy = bnbSell, block = 100, defer = false, opts = {}) {
  // si=卖 log_index, bi=买 log_index；默认卖先于买
  feed(fa, mkTick({ trade_type: 'sell', bnb_amount: bnbSell, block_number: block, log_index: si, sender_address: opts.sellW || 'wS' }), defer);
  feed(fa, mkTick({ trade_type: 'buy', bnb_amount: bnbBuy, block_number: block, log_index: bi, sender_address: opts.buyW || 'wB' }), defer);
}

console.log('A. FA 同块卖→买精确同额 BNB 对倒因子真值表');
{
  const fa = newFA();
  let f = fm(fa);
  check('A1 初始：sbEqBnbPairCount=0 / sbEqBnbPairSellSharePct=null（无卖单 fail-open）', () => {
    assert.strictEqual(f.sbEqBnbPairCount, 0);
    assert.strictEqual(f.sbEqBnbPairSellSharePct, null);
  });
  check('A2 同块卖 0.3 → 后续买 0.3 命中 1 对；share=100%', () => {
    pair(fa, 1, 5, 0.3, 0.3, 100);
    f = fm(fa);
    assert.strictEqual(f.sbEqBnbPairCount, 1);
    assert.strictEqual(f.sbEqBnbPairSellSharePct, 100);
  });
  check('A3 精确档边界：|ln| <= 1e-6 命中；1.1e-6 超界不配', () => {
    const fa2 = newFA();
    pair(fa2, 1, 5, 0.3, 0.3 * (1 + 0.9e-6), 100);
    assert.strictEqual(fm(fa2).sbEqBnbPairCount, 1, '0.9e-6 应命中');
    const fa3 = newFA();
    pair(fa3, 1, 5, 0.3, 0.3 * (1 + 1.1e-6), 100);
    assert.strictEqual(fm(fa3).sbEqBnbPairCount, 0, '1.1e-6 不应命中');
    assert.strictEqual(fm(fa3).sbEqBnbPairSellSharePct, 0, '有卖单未配对 → share=0（有证据零值）');
  });
  check('A4 先买后卖（buy li < sell li）不配', () => {
    const fa2 = newFA();
    feed(fa2, mkTick({ trade_type: 'buy', bnb_amount: 0.3, block_number: 100, log_index: 2 }));
    feed(fa2, mkTick({ trade_type: 'sell', bnb_amount: 0.3, block_number: 100, log_index: 8 }));
    assert.strictEqual(fm(fa2).sbEqBnbPairCount, 0);
  });
  check('A5 跨块不配（卖在块 100 / 买在块 101 同额）', () => {
    const fa2 = newFA();
    feed(fa2, mkTick({ trade_type: 'sell', bnb_amount: 0.3, block_number: 100, log_index: 1 }));
    feed(fa2, mkTick({ trade_type: 'buy', bnb_amount: 0.3, block_number: 101, log_index: 5 }));
    assert.strictEqual(fm(fa2).sbEqBnbPairCount, 0);
  });
  check('A6 同钱包（sender 相同）也算对倒（因子不要求跨钱包）；每卖至多配一次', () => {
    const fa2 = newFA();
    feed(fa2, mkTick({ trade_type: 'sell', bnb_amount: 0.3, block_number: 100, log_index: 1, sender_address: 'same' }));
    feed(fa2, mkTick({ trade_type: 'buy', bnb_amount: 0.3, block_number: 100, log_index: 2, sender_address: 'same' }));
    assert.strictEqual(fm(fa2).sbEqBnbPairCount, 1, '同钱包同样计入');
    feed(fa2, mkTick({ trade_type: 'buy', bnb_amount: 0.3, block_number: 100, log_index: 3, sender_address: 'w2' }));
    assert.strictEqual(fm(fa2).sbEqBnbPairCount, 1, '卖单已 used，不得二次配对');
  });
  check('A7 多卖多买按 log_index 序各配一次（2 对）', () => {
    const fa2 = newFA();
    feed(fa2, mkTick({ trade_type: 'sell', bnb_amount: 0.3, block_number: 100, log_index: 1 }));
    feed(fa2, mkTick({ trade_type: 'sell', bnb_amount: 0.4, block_number: 100, log_index: 3 }));
    feed(fa2, mkTick({ trade_type: 'buy', bnb_amount: 0.4, block_number: 100, log_index: 5 }));
    feed(fa2, mkTick({ trade_type: 'buy', bnb_amount: 0.3, block_number: 100, log_index: 6 }));
    assert.strictEqual(fm(fa2).sbEqBnbPairCount, 2);
    assert.strictEqual(fm(fa2).sbEqBnbPairSellSharePct, 100);
  });
  check('A8 defer 两阶段喂食 ≡ 直推（价格段已计，applyWalletTick 不重复计）', () => {
    const d = newFA(), e = newFA();
    pair(d, 1, 5, 0.3, 0.3, 100, true);
    pair(e, 1, 5, 0.3, 0.3, 100, false);
    assert.strictEqual(fm(d).sbEqBnbPairCount, 1);
    assert.strictEqual(fm(d).sbEqBnbPairCount, fm(e).sbEqBnbPairCount);
  });
  check('A9 块表裁剪：超过 KEEP_BLOCKS 的老块卖单表被移出（晚到买不配老块）', () => {
    const fa2 = newFA();
    feed(fa2, mkTick({ trade_type: 'sell', bnb_amount: 0.3, block_number: 1, log_index: 1 }));
    for (let b = 2; b <= 40; b++) feed(fa2, mkTick({ trade_type: 'buy', bnb_amount: 0.01, block_number: b, log_index: 1 }));
    feed(fa2, mkTick({ trade_type: 'buy', bnb_amount: 0.3, block_number: 1, log_index: 9 }));
    assert.strictEqual(fm(fa2).sbEqBnbPairCount, 0, '块 1 已裁剪 → 不得配对');
  });
  check('A10 getFactorKeys 探针自动收两新键', () => {
    const ks = newFA().getFactorKeys();
    assert.ok(ks.has('sbEqBnbPairCount'));
    assert.ok(ks.has('sbEqBnbPairSellSharePct'));
  });
}

console.log('B. FA 持仓后差值读点 getPostFillWashStats');
{
  const fa = newFA();
  check('B1 无持仓 → null', () => {
    assert.strictEqual(fa.getPostFillWashStats('0xtoken'), null);
  });
  // 成交前 1 对（块 100）
  pair(fa, 1, 2, 0.2861914663020069, 0.2861914663020069, 100);
  const FILL = T0 + 3000;
  fa.setBuyState('0xtoken', { buyPriceBnb: 1.808618817e-8, buyPriceUsd: null, buyTime: FILL, buySignalAt: FILL });
  check('B2 入场时锚快照：成交前已配的 1 对不计入 delta（delta=0）', () => {
    const st = fa.getPostFillWashStats('0xtoken');
    assert.ok(st);
    assert.strictEqual(st.anchorMs, FILL);
    assert.strictEqual(st.pairCountDelta, 0);
    assert.strictEqual(fm(fa).sbEqBnbPairCount, 1);
  });
  check('B3 成交后逐对累计：+1 → delta 1，+2 → delta 2', () => {
    pair(fa, 1, 2, 0.334, 0.334, 101);
    assert.strictEqual(fa.getPostFillWashStats('0xtoken').pairCountDelta, 1);
    pair(fa, 1, 2, 0.268, 0.268, 102);
    assert.strictEqual(fa.getPostFillWashStats('0xtoken').pairCountDelta, 2);
  });
  check('B4 跨成交边界：卖在成交前、买在成交后（同块）→ 买单 tick 到达时计入差值', () => {
    const fa2 = newFA();
    feed(fa2, mkTick({ trade_type: 'sell', bnb_amount: 0.5, block_number: 200, log_index: 1 }));
    fa2.setBuyState('0xtoken', { buyPriceBnb: 1e-8, buyPriceUsd: null, buyTime: FILL, buySignalAt: FILL });
    assert.strictEqual(fa2.getPostFillWashStats('0xtoken').pairCountDelta, 0);
    feed(fa2, mkTick({ trade_type: 'buy', bnb_amount: 0.5, block_number: 200, log_index: 9 }));
    assert.strictEqual(fa2.getPostFillWashStats('0xtoken').pairCountDelta, 1);
  });
  check('B5 第 3 对：delta=3；clearBuyState → null；重新入场重锚（delta 从 0 起）', () => {
    pair(fa, 1, 2, 0.2084, 0.2084, 103);
    assert.strictEqual(fa.getPostFillWashStats('0xtoken').pairCountDelta, 3);
    fa.clearBuyState('0xtoken');
    assert.strictEqual(fa.getPostFillWashStats('0xtoken'), null);
    fa.setBuyState('0xtoken', { buyPriceBnb: 1e-8, buyPriceUsd: null, buyTime: FILL + 9000, buySignalAt: FILL + 9000 });
    assert.strictEqual(fa.getPostFillWashStats('0xtoken').pairCountDelta, 0, '新仓重锚');
    pair(fa, 1, 2, 0.1, 0.1, 104);
    assert.strictEqual(fa.getPostFillWashStats('0xtoken').pairCountDelta, 1);
  });
  check('B6 补买重锚：同 token 第二仓 setBuyState 各自独立快照', () => {
    const fa2 = newFA();
    fa2.setBuyState('0xtoken', { buyPriceBnb: 1e-8, buyPriceUsd: null, buyTime: FILL, buySignalAt: FILL }, 'p1');
    pair(fa2, 1, 2, 0.3, 0.3, 301);
    assert.strictEqual(fa2.getPostFillWashStats('0xtoken', 'p1').pairCountDelta, 1);
    fa2.setBuyState('0xtoken', { buyPriceBnb: 1e-8, buyPriceUsd: null, buyTime: FILL + 1000, buySignalAt: FILL + 1000 }, 'p2');
    assert.strictEqual(fa2.getPostFillWashStats('0xtoken', 'p1').pairCountDelta, 1, 'p1 不受 p2 重锚影响');
    assert.strictEqual(fa2.getPostFillWashStats('0xtoken', 'p2').pairCountDelta, 0, 'p2 从当前计数起算');
  });
}

console.log('C. 引擎 _postFillWashExitHit 真值表');
{
  const hitM = AbstractTradingEngine.prototype._postFillWashExitHit;
  const mkCtx = (st, premise = null, disabled = false) => ({
    _sellHardExitsEnabled: disabled ? false : undefined,
    _factorAggregator: { getPostFillWashStats: () => st, getEntryPremise: () => premise },
  });
  const baseF = { boughtByPointType: 'mm_early_organic_momentum', buyPriceBnb: 100, currentPriceBnb: 102, profitPercent: 2 };
  const st3 = { anchorMs: 1000, pairCountDelta: 3 };
  check('C1 做市系 6 类型全部命中；非做市 / null / undefined 不命中', () => {
    for (const t of MARKET_MAKER_BUY_TYPES) {
      const r = hitM.call(mkCtx(st3), 'tok', { ...baseF, boughtByPointType: t });
      assert.ok(r, `${t} 应命中`);
      assert.strictEqual(r.pairCountDelta, 3);
      assert.strictEqual(r.anchorMs, 1000);
    }
    assert.ok(isMarketMakerBuyType('mm_early_organic_momentum'));
    for (const t of ['steady_trend_climb', 'high_hold_retail', 'early_pullback_hold_refined', null, undefined]) {
      assert.strictEqual(hitM.call(mkCtx(st3), 'tok', { ...baseF, boughtByPointType: t }), null, `${t} 不应命中`);
    }
    assert.strictEqual(hitM.call(mkCtx(st3), 'tok', null), null);
  });
  check('C2 k=3 边界：delta=2 不命中；delta=3 命中（Boss 裁定 k=3）', () => {
    const f = { ...baseF, boughtByPointType: 'market_maker_regular_pit' };
    assert.strictEqual(hitM.call(mkCtx({ anchorMs: 1000, pairCountDelta: 2 }), 'tok', f), null);
    assert.ok(hitM.call(mkCtx({ anchorMs: 1000, pairCountDelta: 3 }), 'tok', f));
    assert.ok(hitM.call(mkCtx({ anchorMs: 1000, pairCountDelta: 8 }), 'tok', f));
    assert.strictEqual(hitM.call(mkCtx(null), 'tok', f), null);
  });
  check('C3 profitPercent<5 边界：4.99 命中 / 恰 5 不命中 / -30 命中 / NaN/null 不命中', () => {
    const f0 = { ...baseF, boughtByPointType: 'mm_early_organic_momentum' };
    assert.ok(hitM.call(mkCtx(st3), 'tok', { ...f0, profitPercent: 4.99 }));
    assert.strictEqual(hitM.call(mkCtx(st3), 'tok', { ...f0, profitPercent: 5 }), null);
    assert.ok(hitM.call(mkCtx(st3), 'tok', { ...f0, profitPercent: -30 }));
    assert.strictEqual(hitM.call(mkCtx(st3), 'tok', { ...f0, profitPercent: NaN }), null);
    assert.strictEqual(hitM.call(mkCtx(st3), 'tok', { ...f0, profitPercent: null }), null);
    assert.strictEqual(hitM.call(mkCtx(st3), 'tok', { ...f0, profitPercent: undefined }), null);
  });
  check('C4 缺价 fail-open：buyPriceBnb<=0 或 currentPriceBnb<=0 / 非有限 → 跳过（_positionFactors 缺价 profitPercent 默认 0）', () => {
    const f0 = { ...baseF, boughtByPointType: 'mm_early_organic_momentum', profitPercent: 0 };
    assert.strictEqual(hitM.call(mkCtx(st3), 'tok', { ...f0, buyPriceBnb: 0 }), null);
    assert.strictEqual(hitM.call(mkCtx(st3), 'tok', { ...f0, currentPriceBnb: 0 }), null);
    assert.strictEqual(hitM.call(mkCtx(st3), 'tok', { ...f0, buyPriceBnb: null }), null);
    assert.strictEqual(hitM.call(mkCtx(st3), 'tok', { ...f0, currentPriceBnb: NaN }), null);
    assert.strictEqual(hitM.call(mkCtx(st3), 'tok', { ...f0, buyPriceBnb: -1 }), null);
  });
  check('C5 premise 未确认跳过（不抢跑 premiseExit）；已确认/无前提照常；_sellHardExitsEnabled===false 停用', () => {
    const f = { ...baseF, boughtByPointType: 'mm_early_confirm' };
    assert.strictEqual(hitM.call(mkCtx(st3, { confirmed: false, checking: false }), 'tok', f), null);
    assert.ok(hitM.call(mkCtx(st3, { confirmed: true, checking: false }), 'tok', f));
    assert.ok(hitM.call(mkCtx(st3, null), 'tok', f));
    assert.strictEqual(hitM.call(mkCtx(st3, null, true), 'tok', f), null, 'T412 停用开关');
  });
}

console.log('D. 卖腿形状 / 常数单一真相源 / 离场分类');
{
  const ctx = { _factorAggregator: { getPostFillWashStats: () => ({ anchorMs: 1000, pairCountDelta: 3 }) } };
  check('D1 常数对锁：POST_FILL_WASH_EXIT = {minPairs:3, maxProfitPct:5}', () => {
    assert.deepStrictEqual(FourMemeFactorAggregator.POST_FILL_WASH_EXIT, { minPairs: 3, maxProfitPct: 5 });
  });
  check('D2 卖腿形状：id=postFillWashExit / 全清 / 立即卖 / priority 0 / 无 maxExecutions / lockTokenAfterSell=false', () => {
    const s = AbstractTradingEngine.prototype._postFillWashExitStrategy.call(ctx, 'tok', { pairCountDelta: 3 });
    assert.strictEqual(s.id, 'postFillWashExit');
    assert.strictEqual(s.action, 'sell');
    assert.strictEqual(s.sellPercentage, 1);
    assert.strictEqual(s.cards, 'all');
    assert.strictEqual(s.bypassDebounce, true);
    assert.strictEqual(s.priority, 0);
    assert.strictEqual(s.maxExecutions, null);
    assert.strictEqual(s.lockTokenAfterSell, false);
    assert.ok(s.name.includes('3 对'), s.name);
  });
  check('D3 classifyExitKind=other（不归 mm_exit → 不触发 P30 mm_recovery_reentry 回补，保持单变量）', () => {
    const s = AbstractTradingEngine.prototype._postFillWashExitStrategy.call(ctx, 'tok', { pairCountDelta: 3 });
    assert.strictEqual(classifyExitKind(s), 'other');
  });
}

console.log('E. 源码锁：两引擎挂点顺序与 FA 价格段写点');
{
  const fa = SRC('src/services/FourMemeFactorAggregator.js');
  check('E1 FA 写点在 processTick 价格段（T347 _nbCumBnb 之后，不依赖 deferWallet 分支）', () => {
    const iNb = fa.indexOf('_nbCumBnb || 0) + bnbAmount');
    const iNote = fa.indexOf('this._noteSameBlockEqBnbPair(state, tick, isBuy, bnbAmount, blockNumber)');
    assert.ok(iNb > 0 && iNote > iNb, '写点须在价格段');
  });
  check('E2 两引擎挂点顺序 noBuyExit → slamNoCover → postFillWashExit → stopLoss', () => {
    for (const rel of ['src/trading-engine/implementations/BacktestEngine.js', 'src/trading-engine/implementations/FourMemeWssTradingEngine.js']) {
      const s = SRC(rel);
      const iNb = s.indexOf('_noBuyExitHit(');
      const iSlam = s.indexOf('_slamNoCoverExitHit(');
      const iPw = s.indexOf('_postFillWashExitHit(');
      const iSl = s.indexOf('_stopLossHit(factors)');
      assert.ok(iNb > 0 && iSlam > iNb && iPw > iSlam && iSl > iPw, `${rel} 挂点顺序错：${[iNb, iSlam, iPw, iSl]}`);
    }
  });
  check('E3 FA 新键在 _buildFactorMap 字面量以普通键写入（无对象展开）', () => {
    const i = fa.indexOf('sbEqBnbPairCount: _sbEqBnbPairCount,');
    assert.ok(i > 0);
    assert.ok(fa.includes('sbEqBnbPairSellSharePct: _sbEqBnbPairSellSharePct,'));
  });
}

console.log('F. 事故现场复刻（E/Skill 0x238a0b30…7777 开盘对倒链）');
{
  // 块结构（来自 ticks-full）：块 853 卖 0.2861914663020069 → 同块买同额（fire 帧内，pre-fill）
  // 块 857 0.3339686132160686、块 861 0.2681321910767981、块 865 0.20844805861744808（成交后 1/2/3 对）
  const fa = newFA();
  const fill = T0 + 3200;
  pair(fa, 26, 41, 0.2861914663020069, 0.2861914663020069, 853); // 2s 对倒（fire 前）
  const hitM = AbstractTradingEngine.prototype._postFillWashExitHit;
  const ctx = { _factorAggregator: fa };
  const mkF = (priceBnb) => ({
    boughtByPointType: 'mm_early_organic_momentum',
    buyPriceBnb: 1.808618817e-8,
    currentPriceBnb: priceBnb,
    profitPercent: ((priceBnb - 1.808618817e-8) / 1.808618817e-8) * 100,
  });
  check('F1 fire 帧时点：pairCount=1（2s 唯一卖单已配）但未持仓读数=null → 入场后锚快照 delta=0', () => {
    assert.strictEqual(fa.buildFactorMap('0xtoken', fill).sbEqBnbPairCount, 1);
    assert.strictEqual(fa.getPostFillWashStats('0xtoken'), null);
    fa.setBuyState('0xtoken', { buyPriceBnb: 1.808618817e-8, buyPriceUsd: null, buyTime: fill, buySignalAt: fill });
    assert.strictEqual(fa.getPostFillWashStats('0xtoken').pairCountDelta, 0);
  });
  pair(fa, 15, 30, 0.3339686132160686, 0.3339686132160686, 857); // +0.7s 第 1 对
  check('F2 第 1 对（+0.7s）：delta=1 < 3 → 不触发（k=3 不单对即卖）', () => {
    assert.strictEqual(fa.getPostFillWashStats('0xtoken').pairCountDelta, 1);
    assert.strictEqual(hitM.call(ctx, '0xtoken', mkF(1.8510600899e-8)), null);
  });
  pair(fa, 18, 33, 0.2681321910767981, 0.2681321910767981, 861); // +2.5s 第 2 对
  check('F3 第 2 对（+2.5s）：delta=2 → 仍不触发', () => {
    assert.strictEqual(fa.getPostFillWashStats('0xtoken').pairCountDelta, 2);
    assert.strictEqual(hitM.call(ctx, '0xtoken', mkF(1.847e-8)), null);
  });
  pair(fa, 31, 46, 0.20844805861744808, 0.20844805861744808, 865); // 第 3 对（tick 价 1.800e-8 → 浮盈 -0.48%）
  check('F4 第 3 对：delta=3 ∧ 浮盈 -0.48% < 5% → 命中（静态 k=3 离场点 -0.50%）', () => {
    assert.strictEqual(fa.getPostFillWashStats('0xtoken').pairCountDelta, 3);
    const r = hitM.call(ctx, '0xtoken', mkF(1.8e-8));
    assert.ok(r, '应命中');
    assert.strictEqual(r.pairCountDelta, 3);
  });
  check('F5 同 tick 若已浮盈 >=5%（如 1.9e-8 → +5.05%）→ 不命中（让利润跑）', () => {
    assert.strictEqual(hitM.call(ctx, '0xtoken', mkF(1.9e-8)), null);
  });
}

console.log(`\n结果: ${passed} 通过 / ${failed} 失败`);
process.exit(failed > 0 ? 1 : 0);
