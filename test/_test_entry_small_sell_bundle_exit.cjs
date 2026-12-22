#!/usr/bin/env node
/**
 * 单测：T443 买入后小额捆绑砸盘确认离场卖腿 entrySmallSellBundleExit（零 DB 零网络）。
 *
 * 机制（2026-12-21 用户提案 + 裁定「可以」）：
 *   买入后同一 block 不同卖方钱包数 ≥10 ∧ 每钱包块内卖额 ∈ [0.015, 0.15] BNB ∧
 *   其中「此前无本票买入记录（首次买入块号 > 该卖出块号 或从未买入）」占比 ≥80%（前买占比 ≤20%）
 *   → 事件成立；事件完成 30 秒内持仓期最高点回撤 ≥20%
 *   （secSinceEntrySmallSellBundle <= 30 AND drawdownFromHighestSinceLastBuy <= -20）→ 立即全清。
 *   卖出门层：famous/smart/machine/recovery 四在场门豁免（exempt=small_sell_bundle_exit）。
 *
 *   A 常量/卖腿形状/条件求值/null fail-closed
 *   B FA 事件识别真值表（最小/最大钱包数、小额上下界、同钱包合并、跨块不合并、前买占比边界、
 *     同块/后块买入序、入场锚、清仓、asOf 秒数）
 *   C 直推 vs 两阶段 defer 逐位等价 + 乱序收敛
 *   D 卖出过滤门豁免（四在场门豁免 + 其它腿照常）
 *   E 因子键登记 / FactorBuilder 快照透传 / 策略包校验
 *
 * 用法：node test/_test_entry_small_sell_bundle_exit.cjs
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
const SGL = require(path.join(ROOT, 'src/trading-engine/core/sell-gate-layer.js'));
const FB = require(path.join(ROOT, 'src/trading-engine/core/FactorBuilder.js'));
const {
  ENTRY_SMALL_SELL_BUNDLE: EV,
  ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION: COND,
  ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG: LEG,
  isEntrySmallSellBundleExitCondition,
} = require(path.join(ROOT, 'src/market-analysis/entry-small-sell-bundle-exit.js'));

const T0 = 1700000000000;
const ENTRY = T0 + 10000;
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
let _seq = 0;
function newFA() {
  const fa = new FA({}, { info() {}, warn() {}, error() {} });
  fa.registerToken('0xtoken', { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null, platform: 'flap' });
  return fa;
}
function mkTick(o = {}) {
  return Object.assign({
    token_address: '0xtoken', trade_type: 'buy', trader_address: null, sender_address: null,
    price_bnb: 1e-8, price_usd: 5e-6, bnb_amount: 0.1, token_amount: 1000,
    block_number: 100, timestamp: T0 + 1000, tx_hash: '0xtx', log_index: _seq++,
    price_outlier: false, platform: 'flap',
  }, o, { log_index: o.log_index ?? _seq++ });
}
function feeder(fa, defer) {
  return (t) => {
    if (defer) {
      fa.processTick(t, { deferWallet: true, emitFactors: false });
      fa.applyWalletTick({ ...t, price_accepted: true }, { emitFactors: false });
    } else {
      fa.processTick(t, { emitFactors: false });
    }
  };
}
/** 预置：首 tick 1e-8 → 入场锚 ENTRY → 入场 tick → 峰值 1.2e-8（后续回撤基准） */
function setup(feed, { anchor = ENTRY } = {}) {
  feed(mkTick({ block_number: 50, timestamp: T0 + 1000, sender_address: 'w0', bnb_amount: 0.1, price_bnb: 1e-8 }));
  feed(mkTick({ block_number: 100, timestamp: anchor, sender_address: 'wEntry', bnb_amount: 0.1, price_bnb: 1e-8 }));
  feed(mkTick({ block_number: 101, timestamp: anchor + 5000, sender_address: 'wPeak', bnb_amount: 0.1, price_bnb: 1.2e-8 }));
}
function arm(fa, anchor = ENTRY) {
  fa.setBuyState('0xtoken', { buyPriceBnb: 1e-8, buyPriceUsd: 5e-6, buyTime: anchor, buySignalAt: anchor });
}
function factorsAt(fa, now) { return fa.buildFactorMap('0xtoken', now); }
function sell(feed, w, bnb, block, ts, price = 1.1e-8) {
  feed(mkTick({ block_number: block, timestamp: ts, sender_address: w, trade_type: 'sell', bnb_amount: bnb, price_bnb: price }));
}
function buy(feed, w, bnb, block, ts, price = 1.1e-8) {
  feed(mkTick({ block_number: block, timestamp: ts, sender_address: w, trade_type: 'buy', bnb_amount: bnb, price_bnb: price }));
}
/** 标准事件：block200 @ ENTRY+20000；priorCount 个卖方先在 block150 买入（前买），其余为新钱包（无前买） */
function feedBundle(feed, { block = 200, ts = ENTRY + 20000, n = 10, bnb = 0.06, priorCount = 1, prefix = 'wS' } = {}) {
  for (let i = 0; i < priorCount; i++) {
    buy(feed, `${prefix}${i}`, 0.1, block - 50, ts - 10000);
  }
  for (let i = 0; i < n; i++) sell(feed, `${prefix}${i}`, typeof bnb === 'function' ? bnb(i) : bnb, block, ts);
}

console.log('A. 常量 / 卖腿形状 / 条件求值');
check('A1 事件常量：≥10 钱包 / 0.015~0.15 BNB / 前买占比 ≤20% / 30s / −20%', () => {
  assert.deepStrictEqual(EV, {
    SIGNATURE_FACTOR: 'secSinceEntrySmallSellBundle', WALLETS_FACTOR: 'entrySmallSellBundleWallets',
    MIN_WALLETS: 10, MIN_WALLET_BNB: 0.015, MAX_WALLET_BNB: 0.15, MAX_PRIOR_BUY_SHARE: 0.2,
    WINDOW_SEC: 30, DRAWDOWN_PCT: -20,
  });
});
check('A2 卖腿形状：id/name/全清/立即卖/P0/冷却 10s/条件全文', () => {
  assert.strictEqual(LEG.id, 'entrySmallSellBundleExit');
  assert.strictEqual(LEG.name, '买入后小额捆绑砸盘-回撤确认全清');
  assert.strictEqual(LEG.action, 'sell');
  assert.strictEqual(LEG.cards, 'all');
  assert.strictEqual(LEG.priority, 0);
  assert.strictEqual(LEG.bypassDebounce, true);
  assert.strictEqual(LEG.cooldownSec, 10);
  assert.strictEqual(LEG.maxExecutions, null);
  assert.strictEqual(LEG.condition, 'secSinceEntrySmallSellBundle <= 30 AND drawdownFromHighestSinceLastBuy <= -20');
  assert.ok(isEntrySmallSellBundleExitCondition(LEG.condition));
  assert.ok(!isEntrySmallSellBundleExitCondition('profitPercent <= -30'));
  assert.ok(!isEntrySmallSellBundleExitCondition(null));
});
check('A3 ConditionEvaluator 边界：secSince≤30 ∧ dd≤−20；null/缺失 fail-closed', () => {
  const ev = new ConditionEvaluator();
  const base = { secSinceEntrySmallSellBundle: 0, drawdownFromHighestSinceLastBuy: -20 };
  assert.strictEqual(ev.evaluate(COND, base), true);
  assert.strictEqual(ev.evaluate(COND, { ...base, secSinceEntrySmallSellBundle: 30 }), true);
  assert.strictEqual(ev.evaluate(COND, { ...base, secSinceEntrySmallSellBundle: 30.01 }), false);
  assert.strictEqual(ev.evaluate(COND, { ...base, drawdownFromHighestSinceLastBuy: -19.99 }), false);
  assert.strictEqual(ev.evaluate(COND, { ...base, secSinceEntrySmallSellBundle: null }), false);
  assert.strictEqual(ev.evaluate(COND, { drawdownFromHighestSinceLastBuy: -30 }), false);
  assert.strictEqual(ev.evaluate(COND, { ...base, secSinceEntrySmallSellBundle: 5, drawdownFromHighestSinceLastBuy: -25 }), true);
});

console.log('B. FA 事件识别真值表');
check('B1 案源形状：10 钱包同块各 0.061~0.072、1/10 前买 → 事件成立（secSince/wallets）', () => {
  const fa = newFA(); const feed = feeder(fa, false);
  setup(feed); arm(fa);
  const amounts = [0.0658, 0.0716, 0.0672, 0.0677, 0.0611, 0.0635, 0.0647, 0.0664, 0.0676, 0.0675];
  feed(fa, { block_number: 150, timestamp: ENTRY + 10000, sender_address: 'wPrior', bnb_amount: 0.1 });
  amounts.forEach((a, i) => sell(feed, `wS${i}`, a, 200, ENTRY + 20000));
  const f = factorsAt(fa, ENTRY + 20000);
  assert.strictEqual(f.entrySmallSellBundleWallets, 10);
  assert.strictEqual(f.secSinceEntrySmallSellBundle, 0);
  const f5 = factorsAt(fa, ENTRY + 25000);
  assert.strictEqual(f5.secSinceEntrySmallSellBundle, 5);
  const f30 = factorsAt(fa, ENTRY + 50000);
  assert.strictEqual(f30.secSinceEntrySmallSellBundle, 30);
  assert.strictEqual(new ConditionEvaluator().evaluate(COND, { ...f30, drawdownFromHighestSinceLastBuy: -20.05 }), true);
  const f30b = factorsAt(fa, ENTRY + 50010);
  assert.strictEqual(f30b.secSinceEntrySmallSellBundle, 30.01);
  assert.strictEqual(new ConditionEvaluator().evaluate(COND, { ...f30b, drawdownFromHighestSinceLastBuy: -20.05 }), false);
});
check('B2 9 钱包 < 10 → 不成立；10 钱包但恰 0.015/0.15 边界 → 成立', () => {
  {
    const fa = newFA(); const feed = feeder(fa, false); setup(feed); arm(fa);
    feedBundle(feed, { n: 9 });
    const f = factorsAt(fa, ENTRY + 20000);
    assert.strictEqual(f.secSinceEntrySmallSellBundle, null);
    assert.strictEqual(f.entrySmallSellBundleWallets, 0);
  }
  {
    const fa = newFA(); const feed = feeder(fa, false); setup(feed); arm(fa);
    const amounts = [0.015, 0.15, 0.06, 0.06, 0.06, 0.06, 0.06, 0.06, 0.06, 0.06];
    feedBundle(feed, { bnb: (i) => amounts[i] });
    const f = factorsAt(fa, ENTRY + 20000);
    assert.strictEqual(f.entrySmallSellBundleWallets, 10);
    assert.notStrictEqual(f.secSinceEntrySmallSellBundle, null);
  }
});
check('B3 小额上下界外（0.0149 / 0.1501）→ 该钱包不计 → 只剩 9 钱包不成立', () => {
  for (const bad of [0.0149, 0.1501]) {
    const fa = newFA(); const feed = feeder(fa, false); setup(feed); arm(fa);
    const amounts = [bad, 0.06, 0.06, 0.06, 0.06, 0.06, 0.06, 0.06, 0.06, 0.06];
    feedBundle(feed, { bnb: (i) => amounts[i] });
    const f = factorsAt(fa, ENTRY + 20000);
    assert.strictEqual(f.secSinceEntrySmallSellBundle, null, `bad=${bad}`);
    assert.strictEqual(f.entrySmallSellBundleWallets, 0);
  }
});
check('B4 同钱包同块多笔合并计 1 钱包；合计超 0.15 出界不计', () => {
  {
    const fa = newFA(); const feed = feeder(fa, false); setup(feed); arm(fa);
    // 9 个正常钱包 + 1 个钱包两笔 0.03+0.03（累计 0.06 在区间）→ 10 钱包成立
    for (let i = 0; i < 9; i++) sell(feed, `wS${i}`, 0.06, 200, ENTRY + 20000);
    sell(feed, 'wS9', 0.03, 200, ENTRY + 20000);
    sell(feed, 'wS9', 0.03, 200, ENTRY + 20000);
    const f = factorsAt(fa, ENTRY + 20000);
    assert.strictEqual(f.entrySmallSellBundleWallets, 10);
    assert.notStrictEqual(f.secSinceEntrySmallSellBundle, null);
  }
  {
    const fa = newFA(); const feed = feeder(fa, false); setup(feed); arm(fa);
    // 9 个正常钱包 + 1 个钱包两笔 0.08+0.08（累计 0.16 出界）→ 只剩 9 → 不成立
    for (let i = 0; i < 9; i++) sell(feed, `wS${i}`, 0.06, 200, ENTRY + 20000);
    sell(feed, 'wS9', 0.08, 200, ENTRY + 20000);
    sell(feed, 'wS9', 0.08, 200, ENTRY + 20000);
    const f = factorsAt(fa, ENTRY + 20000);
    assert.strictEqual(f.secSinceEntrySmallSellBundle, null);
  }
});
check('B5 跨块不合并（5+5 两块各 0.06 → 不成立）', () => {
  const fa = newFA(); const feed = feeder(fa, false); setup(feed); arm(fa);
  for (let i = 0; i < 5; i++) sell(feed, `wA${i}`, 0.06, 200, ENTRY + 20000);
  for (let i = 0; i < 5; i++) sell(feed, `wB${i}`, 0.06, 201, ENTRY + 20500);
  const f = factorsAt(fa, ENTRY + 21000);
  assert.strictEqual(f.secSinceEntrySmallSellBundle, null);
});
check('B6 前买占比边界：2/10（20%）成立；3/10（30%）不成立；全前买不成立', () => {
  {
    const fa = newFA(); const feed = feeder(fa, false); setup(feed); arm(fa);
    feedBundle(feed, { priorCount: 2 });
    assert.notStrictEqual(factorsAt(fa, ENTRY + 20000).secSinceEntrySmallSellBundle, null);
  }
  for (const pc of [3, 10]) {
    const fa = newFA(); const feed = feeder(fa, false); setup(feed); arm(fa);
    feedBundle(feed, { priorCount: pc });
    assert.strictEqual(factorsAt(fa, ENTRY + 20000).secSinceEntrySmallSellBundle, null, `prior=${pc}`);
  }
});
check('B7 后块买入不算前买（事件仍成立）；同块买入算前买（保守归前买）', () => {
  {
    const fa = newFA(); const feed = feeder(fa, false); setup(feed); arm(fa);
    feedBundle(feed, { priorCount: 1 });
    // 事件后（block 300）某马甲才买入 → 不影响事件成立
    buy(feed, 'wS5', 0.1, 300, ENTRY + 40000);
    const f = factorsAt(fa, ENTRY + 40000);
    assert.notStrictEqual(f.secSinceEntrySmallSellBundle, null);
  }
  {
    const fa = newFA(); const feed = feeder(fa, false); setup(feed); arm(fa);
    // 9 个无前买钱包 + 1 个同块先买后卖钱包 + 另有 2 个前买 → 前买=3/10 → 不成立
    buy(feed, 'wS0', 0.1, 150, ENTRY + 10000);
    buy(feed, 'wS1', 0.1, 150, ENTRY + 10000);
    buy(feed, 'wS2', 0.1, 200, ENTRY + 19999); // 同块买入（log 序在卖前）→ 前买
    for (let i = 0; i < 10; i++) sell(feed, `wS${i}`, 0.06, 200, ENTRY + 20000);
    assert.strictEqual(factorsAt(fa, ENTRY + 20000).secSinceEntrySmallSellBundle, null);
  }
});
check('B8 入场前事件不算；入场后新事件才算（锚 buySignalAt??buyTime；清仓→null/0）', () => {
  const fa = newFA(); const feed = feeder(fa, false);
  feed(mkTick({ block_number: 50, timestamp: T0 + 1000, sender_address: 'w0', bnb_amount: 0.1, price_bnb: 1e-8 }));
  // 尚未入场 → go. 事件在入场前发生
  feedBundle(feed, { block: 200, ts: T0 + 20000, priorCount: 1 });
  fa.setBuyState('0xtoken', { buyPriceBnb: 1e-8, buyPriceUsd: 5e-6, buyTime: T0 + 25000, buySignalAt: T0 + 25000 });
  const f0 = factorsAt(fa, T0 + 30000);
  assert.strictEqual(f0.secSinceEntrySmallSellBundle, null);
  assert.strictEqual(f0.entrySmallSellBundleWallets, 0);
  // 入场后新事件 block 300
  feedBundle(feed, { block: 300, ts: T0 + 40000, priorCount: 1 });
  const f1 = factorsAt(fa, T0 + 40000);
  assert.notStrictEqual(f1.secSinceEntrySmallSellBundle, null);
  assert.strictEqual(f1.entrySmallSellBundleWallets, 10);
  fa.clearBuyState('0xtoken');
  const f2 = factorsAt(fa, T0 + 40000);
  assert.strictEqual(f2.secSinceEntrySmallSellBundle, null);
  assert.strictEqual(f2.entrySmallSellBundleWallets, 0);
});
check('B9 多次事件取最近一次 secSince；窗口外旧事件不冒充新事件', () => {
  const fa = newFA(); const feed = feeder(fa, false); setup(feed); arm(fa);
  feedBundle(feed, { block: 200, ts: ENTRY + 20000, priorCount: 1, prefix: 'wA' });
  // 第二波 block 260 @ ENTRY+50000（不同钱包组，仍 1 前买）
  buy(feed, 'wB0', 0.1, 210, ENTRY + 25000);
  for (let i = 0; i < 10; i++) sell(feed, `wB${i}`, 0.06, 260, ENTRY + 50000);
  assert.strictEqual(factorsAt(fa, ENTRY + 50000).secSinceEntrySmallSellBundle, 0);
  assert.strictEqual(factorsAt(fa, ENTRY + 62000).secSinceEntrySmallSellBundle, 12);
});
check('B10 真实跌幅链路：FA drawdownFromHighestSinceLastBuy 与事件同时满足 → 卖腿条件真', () => {
  const fa = newFA(); const feed = feeder(fa, false); setup(feed); arm(fa);
  feedBundle(feed, { priorCount: 1 });
  // 事件后下一 tick 跌到 0.95e-8（峰值 1.2e-8 → −20.8%）
  feed(mkTick({ block_number: 201, timestamp: ENTRY + 21000, sender_address: 'wDump', trade_type: 'sell', bnb_amount: 0.2, price_bnb: 0.95e-8 }));
  const f = factorsAt(fa, ENTRY + 21000);
  assert.ok(f.drawdownFromHighestSinceLastBuy <= -20, `dd=${f.drawdownFromHighestSinceLastBuy}`);
  assert.strictEqual(new ConditionEvaluator().evaluate(COND, f), true);
  // 30s 后 secSince > 30 → 条件假（即使回撤仍在）
  const fLate = factorsAt(fa, ENTRY + 20000 + 30100);
  assert.strictEqual(new ConditionEvaluator().evaluate(COND, fLate), false);
});

console.log('C. 直推 vs 两阶段 defer 等价 + 乱序收敛');
function runScenario(defer, reverseSells = false) {
  const fa = newFA(); const feed = feeder(fa, defer); setup(feed); arm(fa);
  buy(feed, 'wS0', 0.1, 150, ENTRY + 10000);
  const sells = [];
  for (let i = 0; i < 10; i++) sells.push({ w: `wS${i}`, bnb: 0.06 + i * 0.001 });
  if (reverseSells) sells.reverse();
  for (const s of sells) sell(feed, s.w, s.bnb, 200, ENTRY + 20000);
  feed(mkTick({ block_number: 201, timestamp: ENTRY + 21000, sender_address: 'x', trade_type: 'sell', bnb_amount: 0.2, price_bnb: 0.95e-8 }));
  const f = factorsAt(fa, ENTRY + 21000);
  return { sec: f.secSinceEntrySmallSellBundle, w: f.entrySmallSellBundleWallets, dd: f.drawdownFromHighestSinceLastBuy };
}
check('C1 直推 ≡ 两阶段 defer（secSince / wallets / drawdown 逐位相同）', () => {
  assert.deepStrictEqual(runScenario(false), runScenario(true));
});
check('C2 同块卖出乱序回推收敛（顺序 A ≡ 顺序 B）', () => {
  assert.deepStrictEqual(runScenario(false, false), runScenario(false, true));
  assert.deepStrictEqual(runScenario(true, false), runScenario(true, true));
});

console.log('D. 卖出过滤门豁免');
check('D1 签名识别 → famous/smart/machine/recovery 四在场门豁免；其它腿照常拦', () => {
  const cfg = {
    famousHold: { maxSinceBuySec: 180, sellReleaseBnb: 0.4, releaseNoBuySec: 180, cheapExitBuyBnb: 0 },
    smartHold: { enabled: true, maxSinceBuySec: 180, sellReleaseBnb: 0.4, releaseNoBuySec: 180, unwoundReleasePct: 0 },
    machineHold: { enabled: true, minNetBuyBnb: 0.2, maxChg30Pct: 0 },
    recoveryHold: { enabled: true, minPeakProfitPct: 80, maxLaunchPct: 40, minChg5Pct: 0 },
  };
  const factors = {
    boughtByPointType: 'mm_early_organic_momentum', profitPercent: 0, currentVsLaunchPct: 30,
    peakProfitPct: 100, chg5Pct: 5, chg30Pct: 0,
    sinceLastFamousBigBuySec: 10, recentFamousSellBnb: 0, famousCopyWalletCircPct: 1, sinceLastFamousAnyBuySec: 10,
    sinceLastSmartBigBuySec: 10, recentSmartSellBnb: 0, smartCopyWalletCircPct: 1, sinceLastSmartAnyBuySec: 10, smartBigPosRemainPct: null,
    machineNetBuy180: 1, tokenAgeSec: 200,
  };
  const hit = SGL.evaluateSellGateArms(cfg, factors, LEG, null);
  assert.strictEqual(hit.entrySmallSellBundleExitLeg, true);
  assert.deepStrictEqual([hit.famous.hit, hit.smart.hit, hit.machine.hit, hit.recovery.hit], [false, false, false, false]);
  assert.deepStrictEqual([hit.famous.exempt, hit.smart.exempt, hit.machine.exempt, hit.recovery.exempt],
    ['small_sell_bundle_exit', 'small_sell_bundle_exit', 'small_sell_bundle_exit', 'small_sell_bundle_exit']);
  const other = { condition: 'profitPercent <= -30' };
  const ctl = SGL.evaluateSellGateArms(cfg, factors, other, null);
  assert.strictEqual(ctl.entrySmallSellBundleExitLeg, false);
  assert.deepStrictEqual([ctl.famous.hit, ctl.smart.hit, ctl.machine.hit, ctl.recovery.hit], [true, true, true, true]);
});
check('D2 豁免标签登记 + decide 全激活 policy 下四在场门均不拦、行 exempt=small_sell_bundle_exit', () => {
  assert.ok(SGL.SELL_GATE_EXEMPT_LABELS.small_sell_bundle_exit.includes('T443'));
  const cfg = {
    famousHold: { maxSinceBuySec: 180, sellReleaseBnb: 0.4, releaseNoBuySec: 180, cheapExitBuyBnb: 0 },
    smartHold: { enabled: true, maxSinceBuySec: 180, sellReleaseBnb: 0.4, releaseNoBuySec: 180, unwoundReleasePct: 0 },
    machineHold: { enabled: true, minNetBuyBnb: 0.2, maxChg30Pct: 0 },
    recoveryHold: { enabled: true, minPeakProfitPct: 80, maxLaunchPct: 40, minChg5Pct: 0 },
  };
  const factors = {
    marketCap: 10, boughtByPointType: 'mm_early_organic_momentum', profitPercent: -5, currentVsLaunchPct: 30,
    peakProfitPct: 100, chg5Pct: 5, chg30Pct: 0,
    sinceLastFamousBigBuySec: 10, recentFamousSellBnb: 0, famousCopyWalletCircPct: 1, sinceLastFamousAnyBuySec: 10,
    sinceLastSmartBigBuySec: 10, recentSmartSellBnb: 0, smartCopyWalletCircPct: 1, sinceLastSmartAnyBuySec: 10, smartBigPosRemainPct: null,
    machineNetBuy180: 1, tokenAgeSec: 200,
  };
  const policy = { famousHold: 'active', smartHold: 'active', machineHold: 'active', recoveryHold: 'active' };
  const dec = SGL.decideSellGateLayer({ cfg, factors, leg: LEG, policy });
  assert.strictEqual(dec.pass, true);
  for (const id of ['famous_hold', 'smart_hold', 'machine_hold', 'recovery_hold']) {
    const row = dec.rows.find((r) => r.id === id);
    assert.strictEqual(row.exempt, 'small_sell_bundle_exit', id);
    assert.strictEqual(row.blocked, false, id);
  }
});

console.log('E. 因子键登记 / 快照透传 / 策略包校验');
check('E1 FA getFactorKeys 收键；无仓默认 null/0；FactorBuilder 快照透传', () => {
  const fa = new FA({}, { info() {}, warn() {}, error() {} });
  const keys = fa.getFactorKeys();
  assert.ok(keys.has('secSinceEntrySmallSellBundle'));
  assert.ok(keys.has('entrySmallSellBundleWallets'));
  fa.registerToken('0xprobe', { createdAtMs: T0, totalSupply: 1e9, symbol: 'P', creatorAddress: null });
  const f = fa.buildFactorMap('0xprobe', T0 + 1000);
  assert.strictEqual(f.secSinceEntrySmallSellBundle, null);
  assert.strictEqual(f.entrySmallSellBundleWallets, 0);
  const snap = FB.buildFactorValuesForTimeSeries({ ...f, secSinceEntrySmallSellBundle: 4.5, entrySmallSellBundleWallets: 10 });
  assert.strictEqual(snap.secSinceEntrySmallSellBundle, 4.5);
  assert.strictEqual(snap.entrySmallSellBundleWallets, 10);
  const snapNull = FB.buildFactorValuesForTimeSeries({});
  assert.strictEqual(snapNull.secSinceEntrySmallSellBundle, null);
  assert.strictEqual(snapNull.entrySmallSellBundleWallets, 0);
  const ids = FB.getAvailableFactorIds();
  assert.ok(ids.has('secSinceEntrySmallSellBundle') && ids.has('entrySmallSellBundleWallets'));
});
check('E2 策略包校验：主包已落定本腿（T443 后倒数第二，末位为 P-20261222-0406 highProfitNoBackingExit）→ validatePack 通过且与模块字面量一致', () => {
  const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
  const { validatePack } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
  const r = validatePack(PACK_DEFINITION);
  assert.strictEqual(r.valid, true, (r.errors || []).join('; '));
  assert.strictEqual(PACK_DEFINITION.sellLegs.length, 40);
  assert.strictEqual(PACK_DEFINITION.sellLegs[PACK_DEFINITION.sellLegs.length - 1].id, 'highProfitNoBackingExit');
  assert.deepStrictEqual(PACK_DEFINITION.sellLegs[PACK_DEFINITION.sellLegs.length - 2], JSON.parse(JSON.stringify(LEG)));
});

check('E3 A/B 双包派生纯函数：源包无本腿时 对照=源包逐字，处理=源包+末位新腿，diff 断言通过', () => {
  const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
  const { derivePacks, assertArmDiff } = require(path.join(ROOT, 'scripts/deploy-entry-small-sell-bundle-pack.cjs'));
  const srcNoLeg = JSON.parse(JSON.stringify(PACK_DEFINITION));
  const _esi = srcNoLeg.sellLegs.findIndex((l) => l.id === 'entrySmallSellBundleExit');
  assert.ok(_esi >= 0);
  assert.strictEqual(srcNoLeg.sellLegs.splice(_esi, 1)[0].id, 'entrySmallSellBundleExit');
  const { controlDef, armDef } = derivePacks(srcNoLeg, { srcName: 's', srcVersion: 177, controlName: 'c', armName: 'a' });
  assert.deepStrictEqual(controlDef, srcNoLeg);
  assert.strictEqual(armDef.sellLegs.length, srcNoLeg.sellLegs.length + 1);
  assert.strictEqual(armDef.sellLegs[armDef.sellLegs.length - 1].id, 'entrySmallSellBundleExit');
  assertArmDiff(controlDef, armDef);
});

console.log(`\n_test_entry_small_sell_bundle_exit: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
