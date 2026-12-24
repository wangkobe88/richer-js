#!/usr/bin/env node
'use strict';
// T387 方案A 续三「波段坑位反弹」候选臂（late_pit_shakeout_reclaim / P32）+ 专属卖腿 dipBounceExit + FA dip/shakeoutReclaim 零 DB 零网络单测。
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
const { buildFactorValuesForTimeSeries } = require(path.join(ROOT, 'src/trading-engine/core/FactorBuilder.js'));

const T0 = 1700000000000;
const CAND_ID = 'late_pit_shakeout_reclaim';
const LATE_ID = 'market_maker_late_pit';
const LATE_COND = 'tokenAgeSec >= 120 '
  + 'AND tokenAgeSec < 450 AND lifetimeTradeVolumeBnb >= 4.8 '
  + 'AND actTotalBnb >= 2.5 AND actTotalBnb30s >= 2.5 AND actTotalBnb60s >= 4 '
  + 'AND actTradesPerSec >= 2.5 AND actTradesPerSec30s >= 1.5 '
  + 'AND blockGapLe1Pct16 >= 80 AND blockGapLe1Pct64 >= 60 '
  + 'AND bundle2WalletBnbShareWin32Pct >= 60 '
  + 'AND firstBlockBuySupplyPct < 25 '
  + 'AND tradedBlkWin60s >= 16 '
  + 'AND minMaxBlockSpan >= 8 '
  + 'AND priceVsMean180Pct >= 10 AND chg30Pct >= 10 '
  + 'AND athVsLaunchPct <= 300 '
  + 'AND currentVsLaunchPct <= 300';
// T387 方案A 续七（PT280）+ 续八（PT280）：对象过滤层（sinceFirstTradeSec>=120 ∧ lifetimeTradeVolumeBnb>=8 ∧ sinceLaunchTrades>=80）→ 点位=结构核心 10 条 ∧ 浅坑反弹确认（dipTriggerDropPct ∈ [-15,-12] ∧ dipReboundPct >= 5）
const CAND_COND = 'tokenAgeSec >= 90 '
    + 'AND tokenAgeSec < 420 '
    + 'AND sinceFirstTradeSec >= 120 '
    + 'AND lifetimeTradeVolumeBnb >= 8 '
    + 'AND sinceLaunchTrades >= 80 '
    + 'AND actTotalBnb >= 1.4 AND actTotalBnb60s >= 4 '
    + 'AND blockGapLe1Pct64 >= 60 '
    + 'AND bundle2WalletBnbShareWin32Pct >= 60 '
    + 'AND firstBlockBuySupplyPct < 25 '
    + 'AND tradedBlkWin60s >= 16 '
    + 'AND minMaxBlockSpan >= 8 '
    + 'AND athVsLaunchPct <= 500 '
    + 'AND currentVsLaunchPct <= 300 '
    + 'AND dipActive == 1 AND dipTriggerDropPct >= -15 AND dipTriggerDropPct <= -12 AND dipReboundPct >= 5';
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const mkFA = () => new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, null);
let _seq = 0;
const mkTick = (addr, { ts, price, bnb = 0.01, w = '0xw1' } = {}) => ({
  token_address: addr, trade_type: 'buy', trader_address: w, sender_address: w, price_bnb: price,
  bnb_amount: bnb, token_amount: price > 0 ? bnb / price : 0,
  block_number: ++_seq, log_index: 1, timestamp: ts, tx_hash: `0x${_seq}`, price_outlier: false, platform: 'flap',
});
const mk = (addr, totalSupply = 1e9) => { const fa = mkFA(); fa.registerToken(addr, { createdAtMs: T0, totalSupply, symbol: 'X', platform: 'flap' }); return fa; };
const feed = (fa, addr, spec) => fa.processTick(mkTick(addr, spec), { emitFactors: false });
const fmap = (fa, addr, now) => fa.buildFactorMap(addr, now);

console.log('A. FA 洗盘后收复状态机（shakeoutReclaim）');
check('A1 触发坑位事件后尚未收复：dipActive=1 / shakeoutReclaim=0', () => {
  const a = '0xa1', fa = mk(a);
  feed(fa, a, { ts: T0 + 200000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 205000, price: 2.0e-8 });
  const f = fmap(fa, a, T0 + 205000);
  assert.strictEqual(f.dipActive, 1);
  assert.strictEqual(f.shakeoutReclaim, 0);
});
check('A2 反弹未到坑前高点=0；收复坑前高点=1；回落至下方=0', () => {
  const a = '0xa2', fa = mk(a);
  feed(fa, a, { ts: T0 + 200000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 205000, price: 2.0e-8 });
  feed(fa, a, { ts: T0 + 220000, price: 2.4e-8 });
  assert.strictEqual(fmap(fa, a, T0 + 220000).shakeoutReclaim, 0);
  feed(fa, a, { ts: T0 + 221000, price: 2.5e-8 });
  assert.strictEqual(fmap(fa, a, T0 + 221000).shakeoutReclaim, 1);
  feed(fa, a, { ts: T0 + 222000, price: 2.45e-8 });
  assert.strictEqual(fmap(fa, a, T0 + 222000).shakeoutReclaim, 0);
});
check('A3 收复后 60s 环境窗过期 → 0；未收复 5min 过期 → 0', () => {
  const a = '0xa3', fa = mk(a);
  feed(fa, a, { ts: T0 + 200000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 205000, price: 2.0e-8 });
  feed(fa, a, { ts: T0 + 210000, price: 2.5e-8 });
  assert.strictEqual(fmap(fa, a, T0 + 210000).shakeoutReclaim, 1);
  assert.strictEqual(fmap(fa, a, T0 + 270000).shakeoutReclaim, 1);
  feed(fa, a, { ts: T0 + 271000, price: 2.5e-8 });
  assert.strictEqual(fmap(fa, a, T0 + 271000).shakeoutReclaim, 0);
  const b = '0xa3b', fb = mk(b);
  feed(fb, b, { ts: T0 + 200000, price: 2.5e-8 });
  feed(fb, b, { ts: T0 + 205000, price: 2.0e-8 });
  feed(fb, b, { ts: T0 + 505001, price: 2.5e-8 });
  assert.strictEqual(fmap(fb, b, T0 + 505001).shakeoutReclaim, 0);
});
check('A4 子集快速路径与完整路径逐键对拍 + getFactorKeys/FactorBuilder 透传', () => {
  const a = '0xa4', fa = mk(a);
  feed(fa, a, { ts: T0 + 200000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 205000, price: 2.0e-8 });
  feed(fa, a, { ts: T0 + 210000, price: 2.55e-8 });
  const now = T0 + 210000;
  const full = fa.buildFactorMap(a, now);
  const keys = new Set(['shakeoutReclaim', 'dipActive', 'dipTriggerDropPct', 'dipReboundPct', 'tokenAgeSec']);
  const sub = fa.buildTriggerFactorMap(a, now, keys);
  for (const k of keys) assert.ok(Object.is(full[k], sub[k]), `${k}: ${full[k]} vs ${sub[k]}`);
  assert.ok(new Set(fa.getFactorKeys()).has('shakeoutReclaim'));
  assert.strictEqual(buildFactorValuesForTimeSeries({ shakeoutReclaim: 1 }).shakeoutReclaim, 1);
  assert.strictEqual(buildFactorValuesForTimeSeries({}).shakeoutReclaim, null);
});

console.log('B. 注册表：late_pit [120,450) 形态16条 + 候选类型（结构核心10 ∧ 坑位反弹，active:true）');
const LATE = POINT_TYPES.find((t) => t.id === LATE_ID);
const CAND = POINT_TYPES.find((t) => t.id === CAND_ID);
check('B1 PT322 / 23 类型（T429 新两类型 + T447 + 卖点早买/famous/peakcap + 承接反弹）/ late_pit [120,450) 形态16条判据 / policy 不变', () => {
  assert.strictEqual(POINT_TYPE_VERSION, 'PT334');
  assert.strictEqual(POINT_TYPES.length, 29);
  assert.ok(!POINT_TYPES.some((t) => t.id === 'high_cap_dip_bounce'));
  assert.strictEqual(LATE.active, true);
  assert.strictEqual(LATE.condition, LATE_COND);
  assert.deepStrictEqual(LATE.policy, {
    factorCheckArms: 'skip', factorCheckArmActivate: ['mm_late_no_pit_drop', 'mm_exact_roundtrip', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_recent_block_rise', 'mm_top2_bundle_hold_low', 'mm_late_weak_rebound_pit', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_reg_post_gap_buy_thin'],
    actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly',
  });
  assertPointTypesValid([...mkFA().getFactorKeys()]);
});
check('B2 候选类型：active:false 缺省不激活（PT280 停用；实验级可显式启用）/ 判据 = 结构核心10 ∧ 浅坑反弹确认 / 排位紧邻 late_pit 之前 / 常量导出', () => {
  assert.ok(CAND);
  assert.strictEqual(CAND.active, false);
  assert.strictEqual(CAND.condition, CAND_COND);
  assert.strictEqual(PTR.LATE_PIT_SHAKEOUT_RECLAIM_CONDITION, CAND_COND);
  // ★续六回退（PT280）：候选不含 6 条平滑趋势/短窗流速子句（与 P31 形态 16 条不同）
  for (const frag of ['actTotalBnb30s', 'actTradesPerSec', 'blockGapLe1Pct16', 'priceVsMean180Pct', 'chg30Pct']) {
    assert.ok(!CAND.condition.includes(frag), `候选判据不应含 late_pit 形态子句：${frag}`);
  }
  // ★续七对象初步过滤层（先筛对象再找点位）
  for (const frag of ['sinceFirstTradeSec >= 120', 'lifetimeTradeVolumeBnb >= 8', 'sinceLaunchTrades >= 80']) {
    assert.ok(CAND.condition.includes(frag), `候选判据须含对象过滤子句：${frag}`);
  }
  // ★续八浅坑 + 强反弹点位
  for (const frag of ['dipTriggerDropPct >= -15', 'dipTriggerDropPct <= -12', 'dipReboundPct >= 5']) {
    assert.ok(CAND.condition.includes(frag), `候选判据须含浅坑反弹子句：${frag}`);
  }
  const ids = POINT_TYPES.map((t) => t.id);
  assert.strictEqual(ids.indexOf(CAND_ID) + 1, ids.indexOf(LATE_ID));
  // PT334：late_pit 末位追加 mm_reg_post_gap_buy_thin，候选类型（非目标）保持五臂不动
  assert.deepStrictEqual(CAND.policy, { ...LATE.policy, factorCheckArmActivate: LATE.policy.factorCheckArmActivate.filter((a) => a !== 'mm_late_weak_rebound_pit' && a !== 'mm_small_bundle_share_high' && a !== 'mm_post_peak_small_buy_dominant' && a !== 'mm_late_shape_broken' && a !== 'mm_late_no_pit_drop' && a !== 'mm_reg_post_gap_buy_thin') });
  assert.strictEqual(effectivePointTypeActive(null)[CAND_ID], false);
  assert.strictEqual(effectivePointTypeActive({ [CAND_ID]: true })[CAND_ID], true);
});
check('B3 分类端到端：候选缺省激活且坑位确认成立优先；候选显式停用回落 late_pit；dipActive=0 落 late_pit', () => {
  const base = {
    tokenAgeSec: 120, sinceFirstTradeSec: 120, lifetimeTradeVolumeBnb: 8, sinceLaunchTrades: 80,
    actTotalBnb: 2.5, actTotalBnb30s: 2.5, actTotalBnb60s: 4,
    actTradesPerSec: 2.5, actTradesPerSec30s: 1.5, blockGapLe1Pct16: 80, blockGapLe1Pct64: 60,
    bundle2WalletBnbShareWin32Pct: 60, firstBlockBuySupplyPct: 24.99, tradedBlkWin60s: 16,
    minMaxBlockSpan: 8, priceVsMean180Pct: 10, chg30Pct: 10, athVsLaunchPct: 300, currentVsLaunchPct: 300,
    dipActive: 1, dipTriggerDropPct: -12, dipReboundPct: 5,
  };
  const effOn = effectivePointTypeActive({ [CAND_ID]: true });
  const effOff = effectivePointTypeActive(null);
  assert.strictEqual(classifyPointType(base, effOn).type, CAND_ID);
  assert.strictEqual(classifyPointType(base, effOff).type, LATE_ID);
  assert.strictEqual(classifyPointType({ ...base, dipActive: 0 }, effOn).type, LATE_ID);
  assert.strictEqual(new ConditionEvaluator().evaluate(CAND.condition, { ...base, dipActive: 0 }), false);
  assert.strictEqual(new ConditionEvaluator().evaluate(CAND.condition, base), true);
  // ★续八点位边界：浅坑 [-15,-12] ∧ rebound >=5
  const ev = new ConditionEvaluator();
  assert.strictEqual(ev.evaluate(CAND.condition, { ...base, dipTriggerDropPct: -15 }), true);
  assert.strictEqual(ev.evaluate(CAND.condition, { ...base, dipTriggerDropPct: -15.01 }), false);
  assert.strictEqual(ev.evaluate(CAND.condition, { ...base, dipTriggerDropPct: -12 }), true);
  assert.strictEqual(ev.evaluate(CAND.condition, { ...base, dipTriggerDropPct: -11.99 }), false);
  assert.strictEqual(ev.evaluate(CAND.condition, { ...base, dipReboundPct: 5 }), true);
  assert.strictEqual(ev.evaluate(CAND.condition, { ...base, dipReboundPct: 4.99 }), false);
  // ★续六回退：平滑趋势/短窗流速 6 子句全破仍命中候选，旧 late_pit 判据 false
  const vol = { ...base, priceVsMean180Pct: -5, chg30Pct: -10, actTotalBnb30s: 0.1, actTradesPerSec: 0.2, actTradesPerSec30s: 0.1, blockGapLe1Pct16: 10 };
  assert.strictEqual(new ConditionEvaluator().evaluate(CAND.condition, vol), true);
  assert.strictEqual(new ConditionEvaluator().evaluate(LATE.condition, vol), false);
  assert.strictEqual(classifyPointType(vol, effOn).type, CAND_ID);
});

console.log('C. 两层同文 + 专属卖腿 dipBounceExit');
const P31 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 31);
const P32 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 32);
check('C1 P31=旧 late_pit 判据/gate 3次30s；P32=候选判据/gate 6次60s；买 20 腿 P32 index7（Round0e P36/P37 末两位）；validatePack', () => {
  assert.strictEqual(PACK_DEFINITION.buyLegs.length, 22);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 15], P32);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 14].priority, 21);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 13].priority, 24);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 12].priority, 25);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 11].priority, 33);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 10].priority, 34);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 9].priority, 28);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 8].priority, 35);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 7].priority, 36);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 6].priority, 37);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 5].priority, 38);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 4].priority, 39);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 3].priority, 40);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 2].priority, 30);
  assert.strictEqual(P31.condition, LATE.condition);
  assert.deepStrictEqual(P31.signalGate, { maxTriggers: 3, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 30 });
  assert.strictEqual(P32.pointType, CAND_ID);
  assert.strictEqual(P32.condition, CAND.condition);
  assert.deepStrictEqual(P32.signalGate, { maxTriggers: 6, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 60 });
  assert.strictEqual(P32.cards, 4);
  assert.strictEqual(validatePack(PACK_DEFINITION).valid, true);
});
check('C2 专属卖腿 dipBounceExit：40 卖腿倒数第五绑定候选类型（回撤10%/1800s）、立即全清（T443 倒数第二 entrySmallSellBundleExit，其前 mmInnerTradesExit / mmStrongShapeLostExit，末位 P-20261222-0406 highProfitNoBackingExit）；sell-gate-layer 豁免四在场门', () => {
  const DIP = require(path.join(ROOT, 'src/market-analysis/dip-bounce-exit.js'));
  assert.strictEqual(DIP.DIP_BOUNCE_EXIT_BUY_TYPE, CAND_ID);
  assert.strictEqual(PACK_DEFINITION.sellLegs.length, 40, 'T443 39 腿 + P-20261222-0406 末位 highProfitNoBackingExit = 40');
  assert.strictEqual(PACK_DEFINITION.sellLegs[PACK_DEFINITION.sellLegs.length - 1].id, 'highProfitNoBackingExit');
  assert.strictEqual(PACK_DEFINITION.sellLegs[PACK_DEFINITION.sellLegs.length - 2].id, 'entrySmallSellBundleExit');
  assert.strictEqual(PACK_DEFINITION.sellLegs[PACK_DEFINITION.sellLegs.length - 3].id, 'mmInnerTradesExit');
  assert.strictEqual(PACK_DEFINITION.sellLegs[PACK_DEFINITION.sellLegs.length - 4].id, 'mmStrongShapeLostExit');
  const leg = PACK_DEFINITION.sellLegs[PACK_DEFINITION.sellLegs.length - 5];
  assert.strictEqual(leg.id, 'dipBounceExit');
  assert.strictEqual(leg.condition, `boughtByPointType == '${CAND_ID}' AND (drawdownFromHighestSinceLastBuy <= -10 OR realHoldDuration >= 1800)`);
  assert.strictEqual(leg.cards, 'all');
  assert.strictEqual(leg.bypassDebounce, true);
  const sgl = fs.readFileSync(path.join(ROOT, 'src/trading-engine/core/sell-gate-layer.js'), 'utf8');
  assert.ok(sgl.includes("dip_bounce_exit: '波段坑位反弹回撤止盈离场腿（T387）'"));
  assert.ok(sgl.includes('dipBounceExitLeg') && sgl.includes("condText.includes('drawdownFromHighestSinceLastBuy')"));
});
check('C3 dipBounceExit 条件真值表：候选类型回撤 -10 或持有 1800s 触发；其它类型/未到线不触发', () => {
  const ev = new ConditionEvaluator();
  const leg = PACK_DEFINITION.sellLegs[PACK_DEFINITION.sellLegs.length - 5];
  const base = { boughtByPointType: CAND_ID, drawdownFromHighestSinceLastBuy: 0, realHoldDuration: 10 };
  assert.strictEqual(ev.evaluate(leg.condition, base), false);
  assert.strictEqual(ev.evaluate(leg.condition, { ...base, drawdownFromHighestSinceLastBuy: -10 }), true);
  assert.strictEqual(ev.evaluate(leg.condition, { ...base, drawdownFromHighestSinceLastBuy: -9.99 }), false);
  assert.strictEqual(ev.evaluate(leg.condition, { ...base, realHoldDuration: 1800 }), true);
  assert.strictEqual(ev.evaluate(leg.condition, { ...base, realHoldDuration: 1799 }), false);
  assert.strictEqual(ev.evaluate(leg.condition, { ...base, boughtByPointType: LATE_ID, drawdownFromHighestSinceLastBuy: -50 }), false);
});
check('C4 卖出过滤门：dipBounceExit 签名命中 → famous/smart/machine/recovery 四在场门豁免（其余腿不误豁免）', () => {
  const SGL = require(path.join(ROOT, 'src/trading-engine/core/sell-gate-layer.js'));
  const leg = PACK_DEFINITION.sellLegs[PACK_DEFINITION.sellLegs.length - 5];
  const otherLeg = PACK_DEFINITION.sellLegs.find((l) => l.id === 'hardStopLoss');
  const cfg = {
    famousHold: { maxSinceBuySec: 180, sellReleaseBnb: 0.4, releaseNoBuySec: 180, cheapExitBuyBnb: 0 },
    smartHold: { enabled: true, maxSinceBuySec: 180, sellReleaseBnb: 0.4, releaseNoBuySec: 180, unwoundReleasePct: 0 },
    machineHold: { enabled: true, minNetBuyBnb: 0.2, maxChg30Pct: 0 },
    recoveryHold: { enabled: true, minPeakProfitPct: 80, maxLaunchPct: 40, minChg5Pct: 0 },
  };
  const factors = {
    boughtByPointType: CAND_ID, profitPercent: 0, currentVsLaunchPct: 30, peakProfitPct: 100, chg5Pct: 5, chg30Pct: 0,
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

console.log(`\n_test_mm_shakeout_reclaim: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
