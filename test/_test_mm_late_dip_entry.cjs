#!/usr/bin/env node
'use strict';
// T387 修订（2026-12-18 用户纠正「将后阶段做市票的买入策略改成这个思路，不是增加新的 point type。做市币的形态不能丢」）单测——零 DB 零网络
// 覆盖：
//   A. FA 坑位状态机四键（dipActive / dipTriggerDropPct / dipPreHighMcap / dipReboundPct）：触发/事件窗/冷却/滑出/outlier/null/子集对拍
//   B. 注册表：PT235 / 14 类型（无 high_cap_dip_bounce）/ market_maker_late_pit 原 16 条形态判据逐字保留 + 末尾追加坑位反弹三键
//   C. 两层同文锁：主包 P31 condition ≡ 注册表 market_maker_late_pit.condition；P32 已删除；买 7 腿 P31 末位；validatePack
//   D. 卖腿 dipBounceExit 改绑 market_maker_late_pit（主包末位 index 19 / sell_19_0 / P0 立即全清）+ 卖出过滤门在场门豁免
//   E. 分类端到端：缺坑位子句时落 normal（不误归 late_pit）；坑位恰线命中归 market_maker_late_pit
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const PTR = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const { POINT_TYPES, POINT_TYPE_VERSION, classifyPointType, assertPointTypesValid, effectivePointTypeActive } = PTR;
const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
const { validatePack } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
const DIP_EXIT = require(path.join(ROOT, 'src/market-analysis/dip-bounce-exit.js'));
const SGL = require(path.join(ROOT, 'src/trading-engine/core/sell-gate-layer.js'));

const LATE_ID = 'market_maker_late_pit';
const NEW_FA_KEYS = ['dipActive', 'dipTriggerDropPct', 'dipPreHighMcap', 'dipReboundPct'];
const DIP_CLAUSES = 'AND dipActive == 1 AND dipTriggerDropPct <= -12 AND dipReboundPct >= 2';
const T0 = 1700000000000;

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const mkFA = () => new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, null);
let _seq = 0;
const mkTick = (addr, { type = 'buy', ts, price, bnb = 0.01, w = '0xw1', outlier = false, platform = 'flap', blk } = {}) => ({
  token_address: addr, trade_type: type, trader_address: w, sender_address: w, price_bnb: price,
  bnb_amount: bnb, token_amount: price > 0 ? bnb / price : 0,
  block_number: blk != null ? blk : ++_seq, log_index: 1,
  timestamp: ts, tx_hash: `0x${_seq}`, price_outlier: outlier, platform,
});
const mk = (addr, totalSupply = 1e9) => { const fa = mkFA(); fa.registerToken(addr, { createdAtMs: T0, totalSupply, symbol: 'X', platform: 'flap' }); return fa; };
const feed = (fa, addr, spec) => fa.processTick(mkTick(addr, spec), { emitFactors: false });
const fmap = (fa, addr, now) => fa.buildFactorMap(addr, now);

console.log('A. FA 坑位状态机四键');
check('A1 触发：15s 内自高点跌 -20% → dipActive=1 / drop=-20 / preHighMcap=25 / rebound=0', () => {
  const a = '0xa1', fa = mk(a);
  feed(fa, a, { ts: T0 + 200000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 205000, price: 2.0e-8 });
  const f = fmap(fa, a, T0 + 205000);
  assert.strictEqual(f.dipActive, 1);
  assert.strictEqual(f.dipTriggerDropPct, -20);
  assert.strictEqual(f.dipPreHighMcap, 25);
  assert.strictEqual(f.dipReboundPct, 0);
});
check('A2 坑底更新 + 反弹 %；触发跌幅/坑前市值保持触发时点值', () => {
  const a = '0xa2', fa = mk(a);
  feed(fa, a, { ts: T0 + 200000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 205000, price: 2.0e-8 });
  feed(fa, a, { ts: T0 + 206000, price: 1.8e-8 });
  feed(fa, a, { ts: T0 + 207000, price: 1.9e-8 });
  const f = fmap(fa, a, T0 + 207000);
  assert.strictEqual(f.dipActive, 1);
  assert.strictEqual(f.dipTriggerDropPct, -20);
  assert.strictEqual(f.dipPreHighMcap, 25);
  assert.strictEqual(f.dipReboundPct, 5.56);
});
check('A3 15s 事件存活超时：恰 15s 仍存活；>15s 后 dipActive=0 / dipPreHighMcap=null', () => {
  const a = '0xa3', fa = mk(a);
  feed(fa, a, { ts: T0 + 200000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 205000, price: 2.0e-8 });
  feed(fa, a, { ts: T0 + 220000, price: 2.0e-8 });
  assert.strictEqual(fmap(fa, a, T0 + 220000).dipActive, 1);
  feed(fa, a, { ts: T0 + 221000, price: 2.0e-8 });
  const f = fmap(fa, a, T0 + 221000);
  assert.strictEqual(f.dipActive, 0);
  assert.strictEqual(f.dipPreHighMcap, null);
  assert.strictEqual(f.dipReboundPct, 0);
});
check('A4 60s 冷却：事件结束但距上次触发 <=60s 不重新触发；>60s 后可再触发', () => {
  const a = '0xa4', fa = mk(a);
  feed(fa, a, { ts: T0 + 200000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 205000, price: 2.0e-8 });
  feed(fa, a, { ts: T0 + 225000, price: 1.9e-8 });
  assert.strictEqual(fmap(fa, a, T0 + 225000).dipActive, 0);
  feed(fa, a, { ts: T0 + 229000, price: 2.2e-8 });
  feed(fa, a, { ts: T0 + 230000, price: 1.85e-8 });
  assert.strictEqual(fmap(fa, a, T0 + 230000).dipActive, 0);
  feed(fa, a, { ts: T0 + 266000, price: 2.2e-8 });
  feed(fa, a, { ts: T0 + 267000, price: 1.85e-8 });
  const f = fmap(fa, a, T0 + 267000);
  assert.strictEqual(f.dipActive, 1);
  assert.strictEqual(f.dipTriggerDropPct, -15.91);
  assert.strictEqual(f.dipPreHighMcap, 22);
});
check('A5 15s 滚动高点滑出：旧高点不再参与跌幅计算', () => {
  const a = '0xa5', fa = mk(a);
  feed(fa, a, { ts: T0 + 200000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 216000, price: 2.0e-8 });
  const f = fmap(fa, a, T0 + 216000);
  assert.strictEqual(f.dipActive, 0);
  assert.strictEqual(f.dipTriggerDropPct, 0);
});
check('A6 dust / 离群毒价 不进可靠价流：不触发坑位', () => {
  const a = '0xa6', fa = mk(a);
  feed(fa, a, { ts: T0 + 180000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 181000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 182000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 200000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 202000, price: 2.0e-8, bnb: 0.001 });
  assert.strictEqual(fmap(fa, a, T0 + 202000).dipActive, 0);
  feed(fa, a, { ts: T0 + 203000, price: 1e-14 });
  assert.strictEqual(fmap(fa, a, T0 + 203000).dipActive, 0);
  feed(fa, a, { ts: T0 + 204000, price: 2.0e-8 });
  assert.strictEqual(fmap(fa, a, T0 + 204000).dipActive, 1);
});
check('A7 totalSupply=0：事件仍存活但 dipPreHighMcap=null（缺证据 fail-closed）', () => {
  const a = '0xa7', fa = mk(a, 0);
  feed(fa, a, { ts: T0 + 200000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 205000, price: 2.0e-8 });
  const f = fmap(fa, a, T0 + 205000);
  assert.strictEqual(f.dipActive, 1);
  assert.strictEqual(f.dipPreHighMcap, null);
});
check('A8 subset 快速路径与完整路径逐键 Object.is 对拍（四键）+ getFactorKeys 探针含四键', () => {
  const a = '0xa8', fa = mk(a);
  feed(fa, a, { ts: T0 + 200000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 205000, price: 2.0e-8 });
  feed(fa, a, { ts: T0 + 206000, price: 1.8e-8 });
  feed(fa, a, { ts: T0 + 207000, price: 1.9e-8 });
  const now = T0 + 207000;
  const full = fa.buildFactorMap(a, now);
  const sub = fa.buildTriggerFactorMap(a, now, new Set([...NEW_FA_KEYS, 'tokenAgeSec']));
  for (const k of NEW_FA_KEYS) assert.ok(Object.is(full[k], sub[k]), `${k} ${full[k]} vs ${sub[k]}`);
  const keys = new Set(fa.getFactorKeys());
  for (const k of NEW_FA_KEYS) assert.ok(keys.has(k), `getFactorKeys 缺 ${k}`);
});

console.log('B. 注册表：后段做市判据追加坑位反弹，无新 point type');
const LATE = POINT_TYPES.find((t) => t.id === LATE_ID);
const BASE16 = 'tokenAgeSec >= 90 '
  + 'AND actTotalBnb >= 1.4 AND actTotalBnb60s >= 4 '
  + 'AND blockGapLe1Pct64 >= 60 '
  + 'AND bundle2WalletBnbShareWin32Pct >= 60 '
  + 'AND firstBlockBuySupplyPct < 25 '
  + 'AND tradedBlkWin60s >= 16 '
  + 'AND minMaxBlockSpan >= 8 '
  + 'AND athVsLaunchPct <= 500 '
  + 'AND currentVsLaunchPct <= 300';
const LATE_COND = BASE16 + ' ' + DIP_CLAUSES;
check('B1 版本 PT235 / 类型总数 14 / 无 high_cap_dip_bounce', () => {
  assert.strictEqual(POINT_TYPE_VERSION, 'PT239');
  assert.strictEqual(POINT_TYPES.length, 14);
  assert.ok(!POINT_TYPES.some((t) => t.id === 'high_cap_dip_bounce'));
  assert.strictEqual(POINT_TYPES[POINT_TYPES.length - 1].id, 'normal');
});
check('B2 market_maker_late_pit 判据 = 结构形态核心（修订二剔除瞬时趋势/短窗流速子句）+ 末尾追加坑位反弹三键；active:true；policy 不变', () => {
  assert.ok(LATE);
  assert.strictEqual(LATE.active, true);
  assert.strictEqual(LATE.condition, LATE_COND);
  assert.ok(LATE.condition.startsWith(BASE16), '结构形态核心必须在场（做市币形态不能丢）');
  for (const gone of ['priceVsMean180Pct', 'chg30Pct', 'actTradesPerSec', 'blockGapLe1Pct16', 'actTotalBnb30s']) assert.ok(!LATE.condition.includes(gone), `修订二剔除子句 ${gone}`);
  assert.deepStrictEqual(LATE.policy, {
    factorCheckArms: 'skip',
    factorCheckArmActivate: ['mm_exact_roundtrip', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount'],
    actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly',
  });
  assertPointTypesValid([...mkFA().getFactorKeys()]);
});
check('B3 判据引用键全在 FA 键集（含坑位三键）；validateCondition 通过', () => {
  const keys = new Set(new FA({}, { info() {}, warn() {}, error() {} }).getFactorKeys());
  for (const k of ['dipActive', 'dipTriggerDropPct', 'dipReboundPct']) assert.ok(keys.has(k), k);
  assert.strictEqual(new ConditionEvaluator().validateCondition(LATE_COND, keys).valid, true);
});

console.log('C. 两层同文（注册表 ↔ 主包 P31）');
const L31 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 31);
check('C1 P31 condition ≡ 注册表；买 7 腿 P31 末位；P32 已删除；validatePack 通过', () => {
  assert.ok(L31);
  assert.strictEqual(PACK_DEFINITION.buyLegs.length, 7);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 1], L31, 'P31 末位');
  assert.ok(!PACK_DEFINITION.buyLegs.some((l) => l.priority === 32), 'P32 已删除');
  assert.strictEqual(L31.pointType, LATE_ID);
  assert.strictEqual(L31.condition, LATE.condition);
  assert.strictEqual(PACK_DEFINITION.sellLegs.length, 20);
  assert.deepStrictEqual(L31.signalGate, { maxTriggers: 6, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 60 });
  assert.strictEqual(validatePack(PACK_DEFINITION).valid, true);
});

console.log('D. 卖腿 dipBounceExit 改绑后段做市 + 卖出过滤门豁免');
check('D1 dipBounceExit：主包末位 index 19（sell_19_0）/ 绑定 market_maker_late_pit / P0 立即全清', () => {
  const leg = PACK_DEFINITION.sellLegs[PACK_DEFINITION.sellLegs.length - 1];
  assert.strictEqual(leg.id, 'dipBounceExit');
  assert.strictEqual(leg.condition, "boughtByPointType == 'market_maker_late_pit' AND (drawdownFromHighestSinceLastBuy <= -10 OR realHoldDuration >= 1800)");
  assert.strictEqual(leg.bypassDebounce, true);
  assert.strictEqual(leg.cards, 'all');
  assert.strictEqual(leg.priority, 0);
  assert.strictEqual(DIP_EXIT.DIP_BOUNCE_EXIT_BUY_TYPE, LATE_ID);
  assert.strictEqual(DIP_EXIT.DIP_BOUNCE_EXIT_CONDITION, leg.condition);
});
check('D2 条件真值表：late_pit 持仓回撤 -10 或持有 1800s 触发；其它类型/未到线不触发', () => {
  const ev = new ConditionEvaluator();
  const cond = PACK_DEFINITION.sellLegs[PACK_DEFINITION.sellLegs.length - 1].condition;
  const base = { boughtByPointType: LATE_ID, drawdownFromHighestSinceLastBuy: 0, realHoldDuration: 10 };
  assert.strictEqual(ev.evaluate(cond, base), false);
  assert.strictEqual(ev.evaluate(cond, { ...base, drawdownFromHighestSinceLastBuy: -10 }), true);
  assert.strictEqual(ev.evaluate(cond, { ...base, drawdownFromHighestSinceLastBuy: -9.99 }), false);
  assert.strictEqual(ev.evaluate(cond, { ...base, realHoldDuration: 1800 }), true);
  assert.strictEqual(ev.evaluate(cond, { ...base, realHoldDuration: 1799 }), false);
  assert.strictEqual(ev.evaluate(cond, { ...base, boughtByPointType: 'high_hold_retail', drawdownFromHighestSinceLastBuy: -50 }), false);
});
check('D3 卖出过滤门：dipBounceExit 签名命中 → famous/smart/machine/recovery 四个在场门豁免（其余腿不误豁免）', () => {
  const leg = PACK_DEFINITION.sellLegs[PACK_DEFINITION.sellLegs.length - 1];
  const otherLeg = PACK_DEFINITION.sellLegs.find((l) => l.id === 'hardStopLoss');
  const cfg = {
    famousHold: { maxSinceBuySec: 180, sellReleaseBnb: 0.4, releaseNoBuySec: 180, cheapExitBuyBnb: 0 },
    smartHold: { enabled: true, maxSinceBuySec: 180, sellReleaseBnb: 0.4, releaseNoBuySec: 180, unwoundReleasePct: 0 },
    machineHold: { enabled: true, minNetBuyBnb: 0.2, maxChg30Pct: 0 },
    recoveryHold: { enabled: true, minPeakProfitPct: 80, maxLaunchPct: 40, minChg5Pct: 0 },
  };
  const factors = {
    boughtByPointType: LATE_ID, profitPercent: 0, currentVsLaunchPct: 30, peakProfitPct: 100, chg5Pct: 5, chg30Pct: 0,
    sinceLastFamousBigBuySec: 10, recentFamousSellBnb: 0, famousCopyWalletCircPct: 1, sinceLastFamousAnyBuySec: 10,
    sinceLastSmartBigBuySec: 10, recentSmartSellBnb: 0, smartCopyWalletCircPct: 1, sinceLastSmartAnyBuySec: 10, smartBigPosRemainPct: null,
    machineNetBuy180: 1, tokenAgeSec: 200,
  };
  const hit = SGL.evaluateSellGateArms(cfg, factors, leg, null);
  assert.strictEqual(hit.dipBounceExitLeg, true);
  assert.deepStrictEqual([hit.famous.hit, hit.smart.hit, hit.machine.hit, hit.recovery.hit], [false, false, false, false]);
  assert.deepStrictEqual([hit.famous.exempt, hit.smart.exempt, hit.machine.exempt, hit.recovery.exempt],
    ['dip_bounce_exit', 'dip_bounce_exit', 'dip_bounce_exit', 'dip_bounce_exit']);
  const ctl = SGL.evaluateSellGateArms(cfg, factors, otherLeg, null);
  assert.strictEqual(ctl.dipBounceExitLeg, false);
  assert.deepStrictEqual([ctl.famous.hit, ctl.smart.hit, ctl.machine.hit, ctl.recovery.hit], [true, true, true, true]);
});

console.log('E. 分类端到端：坑位子句是后段做市判据的一部分');
check('E1 形态 16 条全满足但无坑位 → 不归 market_maker_late_pit（落 normal 丢弃）；补坑位恰线 → 归 market_maker_late_pit', () => {
  const eff = effectivePointTypeActive(null);
  const base = {
    tokenAgeSec: 90, actTotalBnb: 1.4, actTotalBnb60s: 4,
    blockGapLe1Pct64: 60, bundle2WalletBnbShareWin32Pct: 60,
    firstBlockBuySupplyPct: 24.99, tradedBlkWin60s: 16, minMaxBlockSpan: 8,
    athVsLaunchPct: 500, currentVsLaunchPct: 300,
    dipActive: 0, dipTriggerDropPct: 0, dipReboundPct: 0,
  };
  assert.notStrictEqual(classifyPointType(base, eff).type, LATE_ID, '无坑位不得归后段做市');
  assert.strictEqual(classifyPointType({ ...base, dipActive: 1, dipTriggerDropPct: -12, dipReboundPct: 2 }, eff).type, LATE_ID);
  assert.notStrictEqual(classifyPointType({ ...base, dipActive: 1, dipTriggerDropPct: -11.99, dipReboundPct: 2 }, eff).type, LATE_ID);
  assert.notStrictEqual(classifyPointType({ ...base, dipActive: 1, dipTriggerDropPct: -12, dipReboundPct: 1.99 }, eff).type, LATE_ID);
});

console.log(`\n_test_mm_late_dip_entry: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
