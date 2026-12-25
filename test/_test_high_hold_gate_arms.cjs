#!/usr/bin/env node
// 单测：高点站住臂现行九条显式激活因子门臂 high_hold_peak_dry / high_hold_long_gap / high_hold_60s_band / high_hold_mean180_premium / high_hold_thin_roundtrip / high_hold_thin_turnover / high_hold_ma60_deep_fall / high_hold_near_peak_high_cap / high_hold_holder_shrink（T317 续七/续八/续九 + T344 + T348 + T349 + T350；T345 起 high_hold_machine_net_buy 休眠，代码留档）（FP111 / PT195）
//   + FA 新键 relTrades60s（_dualWindowFloorStats 同趟多计 60s 窗可靠成交笔数）+ priceVsMean180Pct（同趟 mean180 → 买点价较近 180s 均笔价升水 %）
//   ① high_hold_peak_dry = postPeakLiqPct <= 8 ∧ athVsLaunchPct >= 100 ∧ relTrades60s <= 15「冲高后流动性缩水」（P-20261222-0400-hhr-peak-dry-rel15：上界 25→15）
//   ② high_hold_long_gap = maxTickGapSec >= 300 ∧ secSinceLastLongTickGap < 600「买前长断档（活跃度未恢复）」（T392 恢复期豁免）
//   ③ high_hold_60s_band = chg60Pct < 0 OR chg60Pct > 15「60 秒涨幅不在缓慢抬升带」
//   ④ high_hold_mean180_premium = priceVsMean180Pct > 12「近 180s 均笔价升水过高」
//   ⑤ high_hold_machine_net_buy = machineNetBuy180 >= 0.149「买前机器钱包净买入过高」（T345 已从 policy 移除、休眠；代码真值表保留）
//   ⑥ high_hold_thin_roundtrip = exactRoundTripSellSharePct>=60 ∧ crossWalletExactSellCount>=2 ∧ actAvgTradeBnb/marketAvgTradeBnb10m<=0.3「原数往返微单撑线」
//   ⑦ high_hold_thin_turnover = marketCap>=12 ∧ actTotalBnb60s/marketCap<0.03「高市值低换手空心」
//   ⑧ high_hold_ma60_deep_fall = priceMa60SlopePct < -15「买前1分钟均价深跌反抽」
//   ⑨ high_hold_near_peak_high_cap = marketCap >= 20 ∧ mcapFromPeakPct <= 20「高市值贴近峰顶」
//   ⑩ high_hold_holder_shrink = (holdersNow − holdersAtHigh <= −5) OR (growthPct <= −10%)「峰后持币人数净减少」
//   显式激活臂（ACTIVATION_ONLY_ARM_CODES）末位、仅 high_hold_retail policy factorCheckArmActivate 激活（现行 9 条 + 休眠 1 条）
'use strict';
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const PTR = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const GL = require(path.join(ROOT, 'src/trading-engine/core/gate-layer.js'));

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}

const T0 = 1796500000000;
const ARM_A = 'high_hold_peak_dry';
const ARM_B = 'high_hold_long_gap';
const ARM_C = 'high_hold_60s_band';
const ARM_D = 'high_hold_mean180_premium';
const ARM_E = 'high_hold_machine_net_buy';
const ARM_F = 'high_hold_thin_roundtrip';
const ARM_G = 'high_hold_thin_turnover';
const ARM_H = 'high_hold_ma60_deep_fall';
const ARM_I = 'high_hold_near_peak_high_cap';
const ARM_J = 'high_hold_holder_shrink';
const ARM_K = 'high_hold_gap90';
const ARM_L = 'high_hold_launch_mcap_dump';
const ID = 'high_hold_retail';

const mkFA = () => new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, null);
const mkTick = (addr, { type = 'buy', blk, li = 1, ts, price, bnb = 0.2, w = '0xw1', outlier = false, platform = 'flap' } = {}) => ({
  token_address: addr, trade_type: type, trader_address: w, sender_address: w, price_bnb: price,
  bnb_amount: bnb, token_amount: price > 0 ? bnb / price : 0, block_number: blk, log_index: li,
  timestamp: ts, tx_hash: `0x${blk}_${li}_${ts}_${w}`, price_outlier: outlier, platform,
});

// 门层测试快照（与 _test_mm_burst_then_dry_arm 的 cleanSnapshot 同款：常规臂链全不命中）
const cleanSnapshot = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} });
const pol = (id) => PTR.POINT_TYPES.find((t) => t.id === id).policy;
const engineOpts = (policy) => {
  const a = GL.resolveGateActivation(policy);
  const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
  if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
  return o;
};
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(policy), trendFactors: tf });
const row = (r, id = ARM_A) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM_A) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };

console.log('A. FA 键 relTrades60s');
const DW = FA._dualWindowFloorStats;
const W = FA.windowFloorStats;
check('A1 _dualWindowFloorStats cnt60 边界真值表：cutoff 开区间 / now 闭 / 未来点忽略 / price<=0 忽略 / now<=0', () => {
  const arr = [
    { ts: T0, price: 1e-8 },
    { ts: T0 + 40000, price: 1.1e-8 },   // 恰在 now-60s（cutoff=T0+40000）→ 不计
    { ts: T0 + 40001, price: 1.1e-8 },   // 距 now 59.999s → 计
    { ts: T0 + 80000, price: 0 },        // price<=0 → 不计（且 relTrades 也不计）
    { ts: T0 + 90000, price: 1.2e-8 },   // now → 计
    { ts: T0 + 100001, price: 1.3e-8 },  // 未来点 → 忽略
  ];
  const now = T0 + 100000;
  const d = DW(arr, null, now);
  assert.strictEqual(d.cnt60, 2);
  assert.strictEqual(W(arr, null, now, 60).relTrades, 2);
  assert.strictEqual(DW(arr, null, 0).cnt60, 0);
  assert.strictEqual(DW([], null, now).cnt60, 0);
  // lastPruned 不计入 relTrades（与 windowFloorStats 同口径：它只是延续价锚）
  const lp = { ts: T0 + 50000, price: 1.05e-8 };
  assert.strictEqual(DW(arr, lp, now).cnt60, 2);
});
check('A2 ★暴力对拍：200 组随机序列（含同秒并列/未来点/lastPruned）→ cnt60 ≡ 独立参考计数 ≡ windowFloorStats(...,60).relTrades', () => {
  let seed = 20261215;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let trial = 0; trial < 200; trial++) {
    const n = Math.floor(rnd() * 45);
    let t = T0 + Math.floor(rnd() * 100) * 1000;
    const arr = [];
    for (let i = 0; i < n; i++) {
      t += rnd() < 0.2 ? 0 : Math.floor(1 + rnd() * 20) * 1000;
      arr.push({ ts: t, price: rnd() < 0.1 ? 0 : (5 + rnd() * 25) * 1e-9 });
    }
    const now = T0 + Math.floor(rnd() * 400) * 1000;
    const ref = arr.filter((p) => p.ts <= now && p.price > 0 && p.ts > now - 60000).length;
    const dual = DW(arr, null, now);
    assert.strictEqual(dual.cnt60, ref, `trial=${trial}`);
    assert.strictEqual(W(arr, null, now, 60).relTrades, ref, `trial=${trial} windowFloorStats`);
  }
});
{
  const fa = mkFA();
  const a = '0xhhr0000000000000000000000000000000000a777';
  fa.registerToken(a, { createdAtMs: T0, totalSupply: 1e9, symbol: 'HHR', platform: 'flap' });
  fa.processTick(mkTick(a, { blk: 100, li: 1, ts: T0 + 1000, price: 1.2e-8, bnb: 0.3, w: '0xw1' }), { emitFactors: false });
  fa.processTick(mkTick(a, { blk: 101, li: 1, ts: T0 + 50000, price: 1.2e-8, bnb: 0.1, w: '0xw2' }), { emitFactors: false });
  fa.processTick(mkTick(a, { blk: 102, li: 1, ts: T0 + 80000, price: 1.2e-8, bnb: 0.1, w: '0xw3' }), { emitFactors: false });
  fa.processTick(mkTick(a, { blk: 103, li: 1, ts: T0 + 90000, price: 1.2e-8, bnb: 0.001, w: '0xw4' }), { emitFactors: false }); // 尘（<0.002）不进可靠价链
  check('A3 真 FA 端到端：近 60s 可靠成交笔数（尘单不计）；窗口随 now 滑动', () => {
    const f1 = fa.buildFactorMap(a, T0 + 90000); // (30000,90000] → 50s/80s 两笔（90s 尘单不计）
    assert.strictEqual(f1.relTrades60s, 2);
    assert.strictEqual(f1.relTrades180s, 3);
    const f2 = fa.buildFactorMap(a, T0 + 111000); // (51000,111000] → 80s 一笔
    assert.strictEqual(f2.relTrades60s, 1);
    const f3 = fa.buildFactorMap(a, T0 + 141000); // (81000,141000] → 0 笔（90s 尘单不计）
    assert.strictEqual(f3.relTrades60s, 0);
  });
}
check('A4 探针收键 getFactorKeys 含 relTrades60s', () => {
  assert.ok(mkFA().getFactorKeys().has('relTrades60s'));
});
check('A5 ★两阶段喂食（deferWallet）：价格段先喂、钱包段倒序回推 → relTrades60s 与直推逐位全等', () => {
  const rows = [
    { blk: 100, li: 1, ts: T0 + 0, price: 1.1e-8, bnb: 0.3, type: 'buy', w: '0xa' },
    { blk: 110, li: 1, ts: T0 + 30000, price: 1.2e-8, bnb: 0.2, type: 'buy', w: '0xb' },
    { blk: 120, li: 1, ts: T0 + 60000, price: 1.05e-8, bnb: 0.2, type: 'sell', w: '0xc' },
    { blk: 130, li: 1, ts: T0 + 100000, price: 1.3e-8, bnb: 0.3, type: 'buy', w: '0xd' },
    { blk: 140, li: 1, ts: T0 + 140000, price: 1.25e-8, bnb: 0.2, type: 'buy', w: '0xe' },
    { blk: 150, li: 1, ts: T0 + 180000, price: 1.4e-8, bnb: 0.2, type: 'buy', w: '0xf' },
  ];
  const dFA = mkFA(), defFA = mkFA();
  const A1 = '0xhhr0000000000000000000000000000000000b888', A2 = '0xhhr0000000000000000000000000000000000b999';
  dFA.registerToken(A1, { createdAtMs: T0, totalSupply: 1e9, symbol: 'D', platform: 'flap' });
  defFA.registerToken(A2, { createdAtMs: T0, totalSupply: 1e9, symbol: 'E', platform: 'flap' });
  const buf = [];
  for (const r of rows) {
    dFA.processTick(mkTick(A1, r), { emitFactors: false });
    const res = defFA.processTick(mkTick(A2, { ...r, w: '0xrouter' }), { emitFactors: false, deferWallet: true });
    buf.push({ ...mkTick(A2, r), price_accepted: res.priceAccepted });
  }
  for (const t of buf.reverse()) defFA.applyWalletTick(t);
  const f1 = dFA.buildFactorMap(A1, T0 + 180000);
  const f2 = defFA.buildFactorMap(A2, T0 + 180000);
  assert.strictEqual(f1.relTrades60s, 2);
  assert.strictEqual(f2.relTrades60s, f1.relTrades60s);
});

console.log('B. 两条门臂纯函数真值表');
check('B1 常量：峰后流动性比 8% / 历史涨幅 100% / 近 60s 笔数 15 / 断档 300s（P-20261222-0400-hhr-peak-dry-rel15：25→15）', () => {
  assert.strictEqual(FP.HIGH_HOLD_PEAK_DRY_MAX_POST_PEAK_LIQ_PCT, 8);
  assert.strictEqual(FP.HIGH_HOLD_PEAK_DRY_MIN_ATH_PCT, 100);
  assert.strictEqual(FP.HIGH_HOLD_PEAK_DRY_MAX_REL_TRADES_60S, 15);
  assert.strictEqual(FP.HIGH_HOLD_LONG_GAP_MIN_SEC, 300);
  const fpSrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(fpSrc.includes('const HIGH_HOLD_PEAK_DRY_MAX_REL_TRADES_60S = 15;'));
  assert.ok(fpSrc.includes("const FACTOR_PREBUY_VERSION = 'FP184';"));
});
check('B2 armHighHoldPeakDry 真值表：恰线 8/100/15 命中；relTrades60s=16 放过（旧线 25 下会拦）；任一越线不命中；返回三键透传', () => {
  assert.strictEqual(FP.armHighHoldPeakDry({ postPeakLiqPct: 8, athVsLaunchPct: 100, relTrades60s: 15 }).hit, true);
  assert.strictEqual(FP.armHighHoldPeakDry({ postPeakLiqPct: 8.01, athVsLaunchPct: 100, relTrades60s: 15 }).hit, false);
  assert.strictEqual(FP.armHighHoldPeakDry({ postPeakLiqPct: 8, athVsLaunchPct: 99.99, relTrades60s: 15 }).hit, false);
  assert.strictEqual(FP.armHighHoldPeakDry({ postPeakLiqPct: 8, athVsLaunchPct: 100, relTrades60s: 16 }).hit, false, '恰线上界外 16 笔/60s → 放过（25→15 放宽核心）');
  assert.strictEqual(FP.armHighHoldPeakDry({ postPeakLiqPct: 8, athVsLaunchPct: 100, relTrades60s: 25 }).hit, false, '旧线 25 命中带现改为放过');
  assert.strictEqual(FP.armHighHoldPeakDry({ postPeakLiqPct: 8, athVsLaunchPct: 100, relTrades60s: 26 }).hit, false);
  assert.strictEqual(FP.armHighHoldPeakDry({ postPeakLiqPct: 3.5, athVsLaunchPct: 250, relTrades60s: 4 }).hit, true);
  assert.deepStrictEqual(FP.armHighHoldPeakDry({ postPeakLiqPct: 5.5, athVsLaunchPct: 150, relTrades60s: 10 }),
    { hit: true, postPeakLiqPct: 5.5, athVsLaunchPct: 150, relTrades60s: 10 });
});
check('B3 键缺席 / null / 非有限数 → fail-open 不命中', () => {
  for (const tf of [{}, null, undefined, { postPeakLiqPct: null, athVsLaunchPct: 150, relTrades60s: 10 },
    { postPeakLiqPct: 5, athVsLaunchPct: null, relTrades60s: 10 }, { postPeakLiqPct: 5, athVsLaunchPct: 150 },
    { postPeakLiqPct: NaN, athVsLaunchPct: 150, relTrades60s: 10 }, { postPeakLiqPct: '5', athVsLaunchPct: 150, relTrades60s: 10 },
    { postPeakLiqPct: 5, athVsLaunchPct: Infinity, relTrades60s: 10 },
    { postPeakLiqPct: 5, athVsLaunchPct: 150, relTrades60s: null }, { postPeakLiqPct: 5, athVsLaunchPct: 150, relTrades60s: NaN },
    { postPeakLiqPct: 5, athVsLaunchPct: 150, relTrades60s: Infinity }, { postPeakLiqPct: 5, athVsLaunchPct: 150, relTrades60s: '10' },
    { postPeakLiqPct: 5, athVsLaunchPct: 150, relTrades60s: undefined }]) {
    assert.strictEqual(FP.armHighHoldPeakDry(tf).hit, false, JSON.stringify(tf));
  }
});
check('B4 armHighHoldLongGap 真值表：长断档 ≥300 且最近一次 ≥300s 断档结束距买点 <600s 才拦（T392 恢复期豁免）；缺席/null/NaN fail-open', () => {
  assert.strictEqual(FP.armHighHoldLongGap({ maxTickGapSec: 300, secSinceLastLongTickGap: 0 }).hit, true);
  assert.strictEqual(FP.armHighHoldLongGap({ maxTickGapSec: 299.99, secSinceLastLongTickGap: 0 }).hit, false);
  assert.strictEqual(FP.armHighHoldLongGap({ maxTickGapSec: 2072, secSinceLastLongTickGap: 599.99 }).hit, true);
  assert.strictEqual(FP.armHighHoldLongGap({ maxTickGapSec: 2072, secSinceLastLongTickGap: 600 }).hit, false);
  assert.strictEqual(FP.armHighHoldLongGap({ maxTickGapSec: 2072, secSinceLastLongTickGap: 601 }).hit, false);
  assert.strictEqual(FP.armHighHoldLongGap({ maxTickGapSec: 1047, secSinceLastLongTickGap: 834 }).hit, false, '羊羊得亿：早期 1047s 断档、买点前已恢复 834s → 豁免');
  assert.deepStrictEqual(FP.armHighHoldLongGap({ maxTickGapSec: 300, secSinceLastLongTickGap: 10 }),
    { hit: true, maxTickGapSec: 300, secSinceLastLongTickGap: 10 });
  for (const tf of [{}, null, { maxTickGapSec: null }, { maxTickGapSec: NaN }, { maxTickGapSec: '300' },
    { maxTickGapSec: 400 }, { maxTickGapSec: 400, secSinceLastLongTickGap: null },
    { maxTickGapSec: 400, secSinceLastLongTickGap: NaN }, { maxTickGapSec: 400, secSinceLastLongTickGap: '0' }]) {
    assert.strictEqual(FP.armHighHoldLongGap(tf).hit, false, JSON.stringify(tf));
  }
});
check('B4b FA 重放：secSinceLastLongTickGap 写点/现算/299s 不记/恢复期事故现场反证', () => {
  const fa = mkFA();
  const addr = '0xt392longgap';
  // 299s 断档不算长断档 → maxTickGapSec=299 但 secSinceLastLongTickGap=null
  fa.processTick(mkTick(addr, { blk: 1, ts: T0, price: 1e-8 }), { emitFactors: false });
  fa.processTick(mkTick(addr, { blk: 2, ts: T0 + 299000, price: 1e-8 }), { emitFactors: false });
  let f = fa.buildFactorMap(addr, T0 + 299000);
  assert.strictEqual(f.maxTickGapSec, 299);
  assert.strictEqual(f.secSinceLastLongTickGap, null);
  // 再隔 1047s（长断档结束于 T0+299000+1047000）→ 记结束时刻；恢复 834s 时读 834
  const endTs = T0 + 299000 + 1047000;
  fa.processTick(mkTick(addr, { blk: 3, ts: endTs, price: 1e-8 }), { emitFactors: false });
  fa.processTick(mkTick(addr, { blk: 40, ts: endTs + 30000, price: 1e-8 }), { emitFactors: false });
  f = fa.buildFactorMap(addr, endTs + 834000);
  assert.strictEqual(f.maxTickGapSec, 1047);
  assert.strictEqual(f.secSinceLastLongTickGap, 834);
  assert.strictEqual(FP.armHighHoldLongGap(f).hit, false, '早期长断档 + 已恢复 834s → 不命中');
  // 未恢复（距长断档结束 <600s）→ 命中
  const g1 = fa.buildFactorMap(addr, endTs + 599000);
  assert.strictEqual(g1.secSinceLastLongTickGap, 599);
  assert.strictEqual(FP.armHighHoldLongGap(g1).hit, true, '距长断档结束 599s → 仍命中');
  const g2 = fa.buildFactorMap(addr, endTs + 600000);
  assert.strictEqual(g2.secSinceLastLongTickGap, 600);
  assert.strictEqual(FP.armHighHoldLongGap(g2).hit, false, '距长断档结束 600s → 恢复期豁免');
});

console.log('C. 注册表 / policy / 显式激活臂登记');
const ENTRY = PTR.POINT_TYPES.find((t) => t.id === ID);
check('C1 版本 FP111 / PT195', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT334');
});
check('C2 high_hold_retail policy：skip + factorCheckArmActivate 十条（T345 移除 ARM_E 休眠；原五条 + T344 两条 - machineNetBuy + T348 ARM_H + T349 ARM_I + T350 ARM_J + T405 ARM_K）', () => {
  assert.deepStrictEqual(ENTRY.policy, {
    factorCheckArms: 'skip',
    factorCheckArmActivate: [ARM_A, ARM_B, ARM_C, ARM_D, ARM_F, ARM_G, ARM_H, ARM_I, ARM_J, ARM_K, ARM_L, 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'high_hold_anchor_whale_buy', 'high_hold_net_buy_negative', 'high_hold_sybil_cluster_overhang', 'high_hold_burst_wave_sell_heavy', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low'],
    actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly',
  });
  assert.ok(!ENTRY.policy.factorCheckArmActivate.includes(ARM_E));
});
check('C3 十臂在 ACTIVATION_ONLY_ARM_CODES 末位 / GATE_ARM_CODES / 类别映射（entry / liquidity / entry / entry / organized / anti_cheat / liquidity / entry / entry / participation）', () => {
  for (const c of [ARM_A, ARM_B, ARM_C, ARM_D, ARM_E, ARM_F, ARM_G, ARM_H, ARM_I, ARM_J, ARM_K, ARM_L]) assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(c));
  assert.deepStrictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(69)), ['high_hold_60s_band', 'mm_exact_roundtrip', 'mm_big_block_buy', 'high_hold_mean180_premium', 'mm_first_block_pump_fade', 'mm_famous_heavy', 'high_hold_machine_net_buy', 'mm_early_high_ath', 'mm_early_low_exact_sell', 'market_newborn_hot', 'high_hold_thin_roundtrip', 'high_hold_thin_turnover', 'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_recent_block_rise', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'mm_holder_recent4_weak', 'mm_top2_bundle_hold_low', 'mm_machine_net_buy_heavy', 'mm_early_real_holders_thin', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'high_hold_anchor_whale_buy', 'mm_late_weak_rebound_pit', 'high_hold_net_buy_negative', 'mm_early_post_peak_liq_high', 'mm_early_micro_bundle_single', 'mm_reg_effective_buyers_thin', 'mm_early_block_liq_uniform', 'mm_early_first_block_share_high', 'high_hold_sybil_cluster_overhang', 'high_hold_block_liquidity_heavy', 'high_hold_burst_wave_sell_heavy', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_early_huge_block_buy', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'epr_gmgn_crowd_high', 'epr_launch_below_140', 'epr_launch_above_240', 'epr_lifetime_volume_high', 'high_hold_rise_concentration_low']);
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(50))[0], 'mm_micro_bundle_streak');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(50))[0], 'mm_micro_bundle_streak');
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_A], [ARM_A]);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_B], [ARM_B]);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_C], [ARM_C]);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_D], [ARM_D]);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_E], [ARM_E]);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_F], [ARM_F]);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_G], [ARM_G]);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_H], [ARM_H]);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_I], [ARM_I]);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_J], [ARM_J]);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_K], [ARM_K]);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_L], [ARM_L]);
  assert.strictEqual(FP.factorGateCategory(ARM_A), 'entry');
  assert.strictEqual(FP.factorGateCategory(ARM_B), 'liquidity');
  assert.strictEqual(FP.factorGateCategory(ARM_C), 'entry');
  assert.strictEqual(FP.factorGateCategory(ARM_D), 'entry');
  assert.strictEqual(FP.factorGateCategory(ARM_E), 'organized');
  assert.strictEqual(FP.factorGateCategory(ARM_F), 'anti_cheat');
  assert.strictEqual(FP.factorGateCategory(ARM_G), 'liquidity');
  assert.strictEqual(FP.factorGateCategory(ARM_H), 'entry');
  assert.strictEqual(FP.factorGateCategory(ARM_I), 'entry');
  assert.strictEqual(FP.factorGateCategory(ARM_J), 'participation');
  assert.strictEqual(FP.factorGateCategory(ARM_K), 'liquidity');
  assert.strictEqual(FP.factorGateCategory(ARM_L), 'entry');
});
check('C4 激活面恰 high_hold_retail 一类（其余类型 policy 逐个不含十臂）', () => {
  const SEVEN = [ARM_A, ARM_B, ARM_C, ARM_D, ARM_E, ARM_F, ARM_G, ARM_H, ARM_I, ARM_J, ARM_K, ARM_L];
  const on = PTR.POINT_TYPES.filter((t) => ((t.policy && t.policy.factorCheckArmActivate) || []).some((c) => SEVEN.includes(c))).map((t) => t.id);
  assert.deepStrictEqual(on, [ID]);
});
check('C5 真 policy → resolveGateActivation armed：fp=skip / fpActiveArms 九条（T345 起不含 ARM_E）', () => {
  const a = GL.resolveGateActivation(ENTRY.policy);
  assert.strictEqual(a.fp, 'skip');
  assert.deepStrictEqual(a.fpActiveArms, [ARM_A, ARM_B, ARM_C, ARM_D, ARM_F, ARM_G, ARM_H, ARM_I, ARM_J, ARM_K, ARM_L, 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'high_hold_anchor_whale_buy', 'high_hold_net_buy_negative', 'high_hold_sybil_cluster_overhang', 'high_hold_burst_wave_sell_heavy', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low']);
});
check('C6 ★经真门层分派：A 帧拒 reason=high_hold_peak_dry；B 帧拒 reason=high_hold_long_gap；两臂同命中链序 A 先', () => {
  const rA = viaReg(ENTRY.policy, { postPeakLiqPct: 5, athVsLaunchPct: 150, relTrades60s: 10 });
  assert.deepStrictEqual([rA.pass, rA.reason], [false, ARM_A]);
  assert.deepStrictEqual(triple(rA, ARM_A), [true, true, true]);
  assert.deepStrictEqual(triple(rA, ARM_B), [false, true, false]);
  const rB = viaReg(ENTRY.policy, { maxTickGapSec: 400, secSinceLastLongTickGap: 0 });
  assert.deepStrictEqual([rB.pass, rB.reason], [false, ARM_B]);
  assert.deepStrictEqual(triple(rB, ARM_B), [true, true, true]);
  assert.deepStrictEqual(triple(rB, ARM_A), [false, true, false]);
  const rBoth = viaReg(ENTRY.policy, { postPeakLiqPct: 5, athVsLaunchPct: 150, relTrades60s: 10, maxTickGapSec: 400, secSinceLastLongTickGap: 0 });
  assert.deepStrictEqual([rBoth.pass, rBoth.reason], [false, ARM_A]);
  assert.deepStrictEqual(rBoth.arms, [ARM_A, ARM_B]);
});
check('C7 放行帧：三键未同时满足 → pass（行仍 activated 展示）', () => {
  const r = viaReg(ENTRY.policy, { postPeakLiqPct: 5, athVsLaunchPct: 150, relTrades60s: 30 });
  assert.deepStrictEqual([r.pass, r.reason], [true, null]);
  assert.deepStrictEqual(triple(r, ARM_A), [false, true, false]);
});
check('C8 非激活路径（无 armAllow / 其它类型 policy）：三臂命中只展示不拦（不进常规臂链）', () => {
  const tf = { postPeakLiqPct: 5, athVsLaunchPct: 150, relTrades60s: 10, maxTickGapSec: 400, secSinceLastLongTickGap: 0, chg60Pct: 50, priceVsMean180Pct: 30, machineNetBuy180: 0.5, exactRoundTripSellSharePct: 90, crossWalletExactSellCount: 10, actAvgTradeBnb: 0.01, marketAvgTradeBnb10m: 0.1, marketCap: 25, actTotalBnb60s: 0.3, priceMa60SlopePct: -20 };
  const r0 = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: tf });
  assert.deepStrictEqual([r0.pass, r0.reason], [true, null]);
  assert.deepStrictEqual(triple(r0, ARM_A), [true, false, false]);
  assert.deepStrictEqual(triple(r0, ARM_B), [true, false, false]);
  assert.deepStrictEqual(triple(r0, ARM_C), [true, false, false]);
  assert.deepStrictEqual(triple(r0, ARM_D), [true, false, false]);
  assert.deepStrictEqual(triple(r0, ARM_E), [true, false, false]);
  assert.deepStrictEqual(triple(r0, ARM_F), [true, false, false]);
  assert.deepStrictEqual(triple(r0, ARM_G), [true, false, false]);
  assert.deepStrictEqual(triple(r0, ARM_H), [true, false, false]);
  // 其它类型真 policy 下同样不拦
  for (const tid of ['market_maker_regular_pit', 'steady_trend_climb', 'normal']) {
    const r = viaReg(pol(tid), tf);
    assert.deepStrictEqual(triple(r, ARM_A), [true, false, false], tid);
    assert.deepStrictEqual(triple(r, ARM_B), [true, false, false], tid);
    assert.deepStrictEqual(triple(r, ARM_C), [true, false, false], tid);
    assert.deepStrictEqual(triple(r, ARM_D), [true, false, false], tid);
    assert.deepStrictEqual(triple(r, ARM_E), [true, false, false], tid);
    assert.deepStrictEqual(triple(r, ARM_F), [true, false, false], tid);
    assert.deepStrictEqual(triple(r, ARM_G), [true, false, false], tid);
    assert.deepStrictEqual(triple(r, ARM_H), [true, false, false], tid);
  }
});
check('C9 门行 label / line 文案含定线与类别', () => {
  const r = viaReg(ENTRY.policy, { postPeakLiqPct: 5, athVsLaunchPct: 150, relTrades60s: 10 });
  const ga = row(r, ARM_A);
  assert.strictEqual(ga.category, 'entry');
  assert.strictEqual(ga.label, '点位形态·冲高后流动性缩水');
  assert.ok(/postPeakLiqPct<=8/.test(ga.line) && /athVsLaunchPct>=100/.test(ga.line) && /relTrades60s<=15/.test(ga.line), ga.line);
  assert.ok(!/relTrades60s<=25/.test(ga.line), '旧线 25 文案不得残留: ' + ga.line);
  assert.ok(/5/.test(ga.value) && /150/.test(ga.value) && /10/.test(ga.value), ga.value);
  const gb = row(r, ARM_B);
  assert.strictEqual(gb.category, 'liquidity');
  assert.ok(/maxTickGapSec>=300/.test(gb.line), gb.line);
});
check('C10 前端镜像 experiment_signals.js 含全部臂键且类别与服务端一致', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  assert.ok(new RegExp(`${ARM_A}:\\s*'entry'`).test(js));
  assert.ok(new RegExp(`${ARM_B}:\\s*'liquidity'`).test(js));
  assert.ok(new RegExp(`${ARM_C}:\\s*'entry'`).test(js));
  assert.ok(new RegExp(`${ARM_D}:\\s*'entry'`).test(js));
  assert.ok(new RegExp(`${ARM_E}:\\s*'organized'`).test(js));
  assert.ok(new RegExp(`${ARM_F}:\\s*'anti_cheat'`).test(js));
  assert.ok(new RegExp(`${ARM_G}:\\s*'liquidity'`).test(js));
  assert.ok(new RegExp(`${ARM_H}:\\s*'entry'`).test(js));
});
check('C11 高点站住臂触发层 condition 零改动（四臂是门层过滤不是触发层条件）', () => {
  assert.ok(!ENTRY.condition.includes('postPeakLiqPct') && !ENTRY.condition.includes('maxTickGapSec') && !ENTRY.condition.includes('relTrades60s'));
  assert.ok(!ENTRY.condition.includes('athVsLaunchPct'));
  assert.ok(!ENTRY.condition.includes('chg60Pct'));
  assert.ok(!ENTRY.condition.includes('priceVsMean180Pct'));
  assert.ok(!ENTRY.condition.includes('machineNetBuy180'));
  assert.ok(!ENTRY.condition.includes('exactRoundTripSellSharePct') && !ENTRY.condition.includes('actAvgTradeBnb'));
  assert.ok(!ENTRY.condition.includes('actTotalBnb60s') && !ENTRY.condition.includes('marketCap >= 12') && !ENTRY.condition.includes('actTotalBnb60s / marketCap'));
  assert.ok(!ENTRY.condition.includes('priceMa60SlopePct'));
});

console.log('D. T317 续八 high_hold_60s_band（chg60Pct ∈ [-10,45] 抬升带；A1 K5 收紧）');
check('D1 常量 -10 / 45；arm 真值表：-10.01 与 45.01 命中；恰线 -10/45 放行；透传读数', () => {
  assert.strictEqual(FP.HIGH_HOLD_CHG60_MIN_PCT, -10);
  assert.strictEqual(FP.HIGH_HOLD_CHG60_MAX_PCT, 45);
  assert.deepStrictEqual(FP.armHighHoldChg60Band({ chg60Pct: -10.01 }), { hit: true, chg60Pct: -10.01 });
  assert.deepStrictEqual(FP.armHighHoldChg60Band({ chg60Pct: 45.01 }), { hit: true, chg60Pct: 45.01 });
  assert.deepStrictEqual(FP.armHighHoldChg60Band({ chg60Pct: -10 }), { hit: false, chg60Pct: -10 });
  assert.deepStrictEqual(FP.armHighHoldChg60Band({ chg60Pct: 45 }), { hit: false, chg60Pct: 45 });
  assert.deepStrictEqual(FP.armHighHoldChg60Band({ chg60Pct: 7.5 }), { hit: false, chg60Pct: 7.5 });
});
check('D2 键缺席 / null / 非有限数 / 字符串 → fail-open 不命中', () => {
  for (const tf of [{}, null, undefined, { chg60Pct: null }, { chg60Pct: NaN }, { chg60Pct: Infinity }, { chg60Pct: '30' }]) {
    assert.strictEqual(FP.armHighHoldChg60Band(tf).hit, false, JSON.stringify(tf));
  }
});
check('D3 真 policy 经门层：下轨/上轨拒 reason=high_hold_60s_band；带内放行；同命中链序 A→B→band', () => {
  const rLow = viaReg(ENTRY.policy, { chg60Pct: -11 });
  assert.deepStrictEqual([rLow.pass, rLow.reason], [false, ARM_C]);
  assert.deepStrictEqual(triple(rLow, ARM_C), [true, true, true]);
  const rHigh = viaReg(ENTRY.policy, { chg60Pct: 45.01 });
  assert.deepStrictEqual([rHigh.pass, rHigh.reason], [false, ARM_C]);
  for (const v of [-10, 0, 7.5, 30, 45]) {
    const r = viaReg(ENTRY.policy, { chg60Pct: v });
    assert.deepStrictEqual([r.pass, r.reason], [true, null], `chg60Pct=${v}`);
    assert.deepStrictEqual(triple(r, ARM_C), [false, true, false], `chg60Pct=${v}`);
  }
  const rAll = viaReg(ENTRY.policy, { postPeakLiqPct: 5, athVsLaunchPct: 150, relTrades60s: 10, maxTickGapSec: 400, secSinceLastLongTickGap: 0, chg60Pct: 50 });
  assert.deepStrictEqual([rAll.pass, rAll.reason, rAll.arms], [false, ARM_A, [ARM_A, ARM_B, ARM_C]]);
  const rABand = viaReg(ENTRY.policy, { maxTickGapSec: 400, secSinceLastLongTickGap: 0, chg60Pct: 50 });
  assert.deepStrictEqual([rABand.pass, rABand.reason], [false, ARM_B]);
});
check('D4 门行 label / line / value / 类别', () => {
  const r = viaReg(ENTRY.policy, { chg60Pct: 50 });
  const gc = row(r, ARM_C);
  assert.strictEqual(gc.category, 'entry');
  assert.ok(/chg60Pct >= -10 AND chg60Pct <= 45/.test(gc.line), gc.line);
  assert.ok(/50/.test(gc.value), gc.value);
});

console.log('E. T317 续九 high_hold_mean180_premium（priceVsMean180Pct > 25：近 180s 均价升水过高；A1 K5 12→25）');
check('E1 _dualWindowFloorStats mean180 边界真值表：窗口 (now-180s, now] 开下界/闭上界；price<=0 与未来点忽略；cnt180=0 → null', () => {
  const now = T0 + 220000;
  const arr = [
    { ts: T0 + 40000, price: 2e-8 },    // 恰在 cut180（now-180s）→ 不计入 mean180
    { ts: T0 + 40001, price: 3e-8 },    // 计入
    { ts: T0 + 200000, price: 0 },      // price<=0 → 不计
    { ts: T0 + 220000, price: 5e-8 },   // now 本身 → 计入
    { ts: T0 + 230000, price: 9e-8 },   // 未来点 → 忽略
  ];
  const d = DW(arr, null, now);
  assert.strictEqual(d.cnt180, 2);
  assert.strictEqual(d.mean180, 4e-8);
  assert.strictEqual(DW(arr, null, 0).mean180, null);
  assert.strictEqual(DW([], null, now).mean180, null);
  // lastPruned 不计入 mean180（只是最低价延续锚）
  const lp = { ts: T0 + 50000, price: 1e-7 };
  assert.strictEqual(DW(arr, lp, now).mean180, 4e-8);
  // 窗内无点（只剩窗外锚）→ cnt180=0 → mean180 null
  const arr2 = [{ ts: T0 + 1000, price: 1e-8 }];
  assert.strictEqual(DW(arr2, null, now).mean180, null);
});
check('E2 ★暴力对拍：200 组随机序列 → mean180 ≡ 独立参考均值（窗 (now-180s, now]，price>0）', () => {
  let seed = 20261216;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let trial = 0; trial < 200; trial++) {
    const n = Math.floor(rnd() * 50);
    let t = T0 + Math.floor(rnd() * 100) * 1000;
    const arr = [];
    for (let i = 0; i < n; i++) {
      t += rnd() < 0.2 ? 0 : Math.floor(1 + rnd() * 25) * 1000;
      arr.push({ ts: t, price: rnd() < 0.1 ? 0 : (5 + rnd() * 25) * 1e-9 });
    }
    const now = T0 + Math.floor(rnd() * 500) * 1000;
    const win = arr.filter((p) => p.ts <= now && p.price > 0 && p.ts > now - 180000);
    const ref = win.length ? win.reduce((s, p) => s + p.price, 0) / win.length : null;
    const d = DW(arr, null, now);
    if (ref === null) assert.strictEqual(d.mean180, null, `trial=${trial}`);
    else assert.ok(Math.abs(d.mean180 - ref) < 1e-22, `trial=${trial}: ${d.mean180} vs ${ref}`);
  }
});
{
  const fa = mkFA();
  const a = '0xhhr0000000000000000000000000000000000c777';
  fa.registerToken(a, { createdAtMs: T0, totalSupply: 1e9, symbol: 'PRE', platform: 'flap' });
  fa.processTick(mkTick(a, { blk: 100, li: 1, ts: T0 + 1000, price: 1e-8, bnb: 0.3, w: '0xw1' }), { emitFactors: false });
  fa.processTick(mkTick(a, { blk: 101, li: 1, ts: T0 + 50000, price: 2e-8, bnb: 0.2, w: '0xw2' }), { emitFactors: false });
  fa.processTick(mkTick(a, { blk: 102, li: 1, ts: T0 + 90000, price: 9e-8, bnb: 0.001, w: '0xw3' }), { emitFactors: false }); // 尘（<0.002）不进可靠价链
  fa.processTick(mkTick(a, { blk: 103, li: 1, ts: T0 + 100000, price: 3e-8, bnb: 0.2, w: '0xw4' }), { emitFactors: false });
  fa.processTick(mkTick(a, { blk: 104, li: 1, ts: T0 + 120000, price: 5e-8, bnb: 0.2, w: '0xw5' }), { emitFactors: false });
  check('E3 真 FA 端到端：priceVsMean180Pct = (currentPrice / mean180 − 1)×100（可靠价链、尘单不计、窗随 now 滑）', () => {
    const f1 = fa.buildFactorMap(a, T0 + 120000); // (T0-60s, T0+120s] 可靠价 = 1e-8,2e-8,3e-8,5e-8 → mean 2.75e-8；current 5e-8
    assert.strictEqual(f1.priceVsMean180Pct, 81.82);
    const f2 = fa.buildFactorMap(a, T0 + 300000); // cut180=T0+120000（严格 >）→ 窗内无点 → null fail-closed
    assert.strictEqual(f2.priceVsMean180Pct, null);
  });
}
check('E4 探针收键 getFactorKeys 含 priceVsMean180Pct', () => {
  assert.ok(mkFA().getFactorKeys().has('priceVsMean180Pct'));
});
check('E5 ★两阶段喂食（deferWallet）：价格段先喂、钱包段倒序回推 → priceVsMean180Pct 与直推逐位全等', () => {
  const rows = [
    { blk: 100, li: 1, ts: T0 + 0, price: 1.1e-8, bnb: 0.3, type: 'buy', w: '0xa' },
    { blk: 110, li: 1, ts: T0 + 30000, price: 1.2e-8, bnb: 0.2, type: 'buy', w: '0xb' },
    { blk: 120, li: 1, ts: T0 + 60000, price: 1.05e-8, bnb: 0.2, type: 'sell', w: '0xc' },
    { blk: 130, li: 1, ts: T0 + 100000, price: 1.3e-8, bnb: 0.3, type: 'buy', w: '0xd' },
    { blk: 140, li: 1, ts: T0 + 140000, price: 1.25e-8, bnb: 0.2, type: 'buy', w: '0xe' },
    { blk: 150, li: 1, ts: T0 + 180000, price: 1.4e-8, bnb: 0.2, type: 'buy', w: '0xf' },
  ];
  const dFA = mkFA(), defFA = mkFA();
  const A1 = '0xhhr0000000000000000000000000000000000d888', A2 = '0xhhr0000000000000000000000000000000000d999';
  dFA.registerToken(A1, { createdAtMs: T0, totalSupply: 1e9, symbol: 'D', platform: 'flap' });
  defFA.registerToken(A2, { createdAtMs: T0, totalSupply: 1e9, symbol: 'E', platform: 'flap' });
  const buf = [];
  for (const r of rows) {
    dFA.processTick(mkTick(A1, r), { emitFactors: false });
    const res = defFA.processTick(mkTick(A2, { ...r, w: '0xrouter' }), { emitFactors: false, deferWallet: true });
    buf.push({ ...mkTick(A2, r), price_accepted: res.priceAccepted });
  }
  for (const t of buf.reverse()) defFA.applyWalletTick(t);
  const f1 = dFA.buildFactorMap(A1, T0 + 180000);
  const f2 = defFA.buildFactorMap(A2, T0 + 180000);
  assert.strictEqual(f1.priceVsMean180Pct, 12.9); // 窗 (T0, T0+180s] 五点均值 1.24e-8；current 1.4e-8 → +12.90%
  assert.strictEqual(f2.priceVsMean180Pct, f1.priceVsMean180Pct);
});
check('E6 常量 25；armHighHoldMean180Premium 真值表：25.01 命中、恰线 25 放行、-5 放行、透传读数；缺席/null/NaN/字符串 fail-open', () => {
  assert.strictEqual(FP.HIGH_HOLD_PRICE_VS_MEAN180_MAX_PCT, 25);
  assert.deepStrictEqual(FP.armHighHoldMean180Premium({ priceVsMean180Pct: 25.01 }), { hit: true, priceVsMean180Pct: 25.01 });
  assert.deepStrictEqual(FP.armHighHoldMean180Premium({ priceVsMean180Pct: 25 }), { hit: false, priceVsMean180Pct: 25 });
  assert.deepStrictEqual(FP.armHighHoldMean180Premium({ priceVsMean180Pct: 24.99 }), { hit: false, priceVsMean180Pct: 24.99 });
  assert.deepStrictEqual(FP.armHighHoldMean180Premium({ priceVsMean180Pct: 12.01 }), { hit: false, priceVsMean180Pct: 12.01 });
  assert.deepStrictEqual(FP.armHighHoldMean180Premium({ priceVsMean180Pct: -5 }), { hit: false, priceVsMean180Pct: -5 });
  assert.deepStrictEqual(FP.armHighHoldMean180Premium({ priceVsMean180Pct: 30 }), { hit: true, priceVsMean180Pct: 30 });
  for (const tf of [{}, null, undefined, { priceVsMean180Pct: null }, { priceVsMean180Pct: NaN }, { priceVsMean180Pct: Infinity }, { priceVsMean180Pct: '30' }]) {
    assert.strictEqual(FP.armHighHoldMean180Premium(tf).hit, false, JSON.stringify(tf));
  }
});
check('E7 真 policy 经门层：>25 拒 reason=high_hold_mean180_premium；≤25 放行；全命中链序 A→B→band→premium', () => {
  const rHit = viaReg(ENTRY.policy, { priceVsMean180Pct: 25.01 });
  assert.deepStrictEqual([rHit.pass, rHit.reason], [false, ARM_D]);
  assert.deepStrictEqual(triple(rHit, ARM_D), [true, true, true]);
  for (const v of [25, 0, -10]) {
    const r = viaReg(ENTRY.policy, { priceVsMean180Pct: v });
    assert.deepStrictEqual([r.pass, r.reason], [true, null], `priceVsMean180Pct=${v}`);
    assert.deepStrictEqual(triple(r, ARM_D), [false, true, false], `priceVsMean180Pct=${v}`);
  }
  const rAll = viaReg(ENTRY.policy, { postPeakLiqPct: 5, athVsLaunchPct: 150, relTrades60s: 10, maxTickGapSec: 400, secSinceLastLongTickGap: 0, chg60Pct: 50, priceVsMean180Pct: 30 });
  assert.deepStrictEqual([rAll.pass, rAll.reason, rAll.arms], [false, ARM_A, [ARM_A, ARM_B, ARM_C, ARM_D]]);
  const rBC = viaReg(ENTRY.policy, { chg60Pct: 50, priceVsMean180Pct: 30 });
  assert.deepStrictEqual([rBC.pass, rBC.reason], [false, ARM_C]);
});
check('E8 门行 label / line / value / 类别', () => {
  const r = viaReg(ENTRY.policy, { priceVsMean180Pct: 30 });
  const gd = row(r, ARM_D);
  assert.strictEqual(gd.category, 'entry');
  assert.ok(/priceVsMean180Pct > 25%/.test(gd.line), gd.line);
  assert.ok(/30/.test(gd.value), gd.value);
  assert.strictEqual(gd.label, '点位形态·近180秒均价升水过高');
});
check('E9 前端镜像含 high_hold_mean180_premium 且类别 entry；触发层 condition 仍零改动', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  assert.ok(new RegExp(`${ARM_D}:\\s*'entry'`).test(js));
  assert.ok(!ENTRY.condition.includes('priceVsMean180Pct'));
});


console.log('F. T317 续十二 high_hold_machine_net_buy（machineNetBuy180 >= 0.149：买前机器钱包净买入过高）');
check('F1 常量 0.149；armHighHoldMachineNetBuy 真值表：恰线 0.149 命中、0.1489 放行、0.1485 放行（赢家）、0.15/0.1611/0.7622 命中；返回读数', () => {
  assert.strictEqual(FP.HIGH_HOLD_MACHINE_NET_BUY_MIN_BNB, 0.149);
  assert.deepStrictEqual(FP.armHighHoldMachineNetBuy({ machineNetBuy180: 0.149 }), { hit: true, machineNetBuy180: 0.149 });
  assert.deepStrictEqual(FP.armHighHoldMachineNetBuy({ machineNetBuy180: 0.15 }), { hit: true, machineNetBuy180: 0.15 });
  assert.deepStrictEqual(FP.armHighHoldMachineNetBuy({ machineNetBuy180: 0.1611 }), { hit: true, machineNetBuy180: 0.1611 }); // 手搓（0.25 旧线漏掉）
  assert.deepStrictEqual(FP.armHighHoldMachineNetBuy({ machineNetBuy180: 0.7622 }), { hit: true, machineNetBuy180: 0.7622 });
  assert.deepStrictEqual(FP.armHighHoldMachineNetBuy({ machineNetBuy180: 0.1489 }), { hit: false, machineNetBuy180: 0.1489 });
  assert.deepStrictEqual(FP.armHighHoldMachineNetBuy({ machineNetBuy180: 0.1485 }), { hit: false, machineNetBuy180: 0.1485 });
  assert.deepStrictEqual(FP.armHighHoldMachineNetBuy({ machineNetBuy180: 0 }), { hit: false, machineNetBuy180: 0 });
  assert.deepStrictEqual(FP.armHighHoldMachineNetBuy({ machineNetBuy180: -0.3 }), { hit: false, machineNetBuy180: -0.3 });
});
check('F2 键缺席 / null / 非有限数 / 字符串 → fail-open 不命中（读数 null）', () => {
  for (const tf of [{}, null, undefined, { machineNetBuy180: null }, { machineNetBuy180: NaN }, { machineNetBuy180: Infinity }, { machineNetBuy180: '0.5' }]) {
    const r = FP.armHighHoldMachineNetBuy(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
    assert.strictEqual(r.machineNetBuy180, null, JSON.stringify(tf));
  }
});
check('F3 ★T345 休眠回归：真 policy 不含 ARM_E → machineNetBuy180 再高也放行（命中只展示 activated=false）；显式重开仍可拦（链序 A→B→band→premium→machineNetBuy）', () => {
  assert.ok(!ENTRY.policy.factorCheckArmActivate.includes(ARM_E));
  const rDormant = viaReg(ENTRY.policy, { machineNetBuy180: 0.6 });
  assert.deepStrictEqual([rDormant.pass, rDormant.reason], [true, null]);
  assert.deepStrictEqual(triple(rDormant, ARM_E), [true, false, false]);
  const reEnable = { ...ENTRY.policy, factorCheckArmActivate: [ARM_A, ARM_B, ARM_C, ARM_D, ARM_E, ARM_F, ARM_G] };
  const rHit = viaReg(reEnable, { machineNetBuy180: 0.149 });
  assert.deepStrictEqual([rHit.pass, rHit.reason], [false, ARM_E]);
  assert.deepStrictEqual(triple(rHit, ARM_E), [true, true, true]);
  const rHit2 = viaReg(reEnable, { machineNetBuy180: 0.6 });
  assert.deepStrictEqual([rHit2.pass, rHit2.reason], [false, ARM_E]);
  for (const v of [0.1489, 0.1485, 0, -0.5]) {
    const r = viaReg(reEnable, { machineNetBuy180: v });
    assert.deepStrictEqual([r.pass, r.reason], [true, null], `machineNetBuy180=${v}`);
    assert.deepStrictEqual(triple(r, ARM_E), [false, true, false], `machineNetBuy180=${v}`);
  }
  const rAll = viaReg(reEnable, { postPeakLiqPct: 5, athVsLaunchPct: 150, relTrades60s: 10, maxTickGapSec: 400, secSinceLastLongTickGap: 0, chg60Pct: 50, priceVsMean180Pct: 30, machineNetBuy180: 0.5 });
  assert.deepStrictEqual([rAll.pass, rAll.reason, rAll.arms], [false, ARM_A, [ARM_A, ARM_B, ARM_C, ARM_D, ARM_E]]);
  const rDP = viaReg(reEnable, { priceVsMean180Pct: 30, machineNetBuy180: 0.5 });
  assert.deepStrictEqual([rDP.pass, rDP.reason], [false, ARM_D]);
});
check('F4 门行 label / line / value / 类别 organized', () => {
  const r = viaReg(ENTRY.policy, { machineNetBuy180: 0.7622 });
  const ge = row(r, ARM_E);
  assert.strictEqual(ge.category, 'organized');
  assert.strictEqual(ge.label, '组织性协同·买前机器钱包净买入过高');
  assert.ok(/machineNetBuy180 >= 0.149B/.test(ge.line), ge.line);
  assert.ok(/0\.7622/.test(ge.value), ge.value);
  const rMiss = viaReg(ENTRY.policy, { machineNetBuy180: 0.12 });
  const geM = row(rMiss, ARM_E);
  assert.ok(/0\.12/.test(geM.value), geM.value);
});
check('F5 前端镜像含 high_hold_machine_net_buy 且类别 organized；模板 ?v=476；触发层 condition 仍零改动', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  assert.ok(new RegExp(`${ARM_E}:\\s*'organized'`).test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(html.includes('/static/js/experiment_signals.js?v=505'));
  assert.ok(!ENTRY.condition.includes('machineNetBuy180'));
  assert.ok(!ENTRY.condition.includes('exactRoundTripSellSharePct') && !ENTRY.condition.includes('actAvgTradeBnb'));
  assert.ok(!ENTRY.condition.includes('actTotalBnb60s') && !ENTRY.condition.includes('marketCap >= 12') && !ENTRY.condition.includes('actTotalBnb60s / marketCap'));
});

check('F6 ★T345/T422 续一 机器钱包名单 v3 快照（config/rosters/machine-wallets.json）：version 3 / 1734 址 / 全小写合法地址升序 / note 标明 arbitrager,sandwich_bot 且不含 wash_trader', () => {
  const rs = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/rosters/machine-wallets.json'), 'utf8'));
  assert.strictEqual(rs.version, 3);
  assert.strictEqual(rs.wallets.length, 1734);
  assert.ok(typeof rs.note === 'string' && rs.note.includes('arbitrager,sandwich_bot') && rs.note.includes('不含 wash_trader'));
  assert.ok(rs.wallets.every((w) => /^0x[0-9a-f]{40}$/.test(w)), '非法地址');
  const sorted = [...rs.wallets].sort();
  assert.deepStrictEqual(rs.wallets, sorted, '未排序');
  assert.strictEqual(new Set(rs.wallets).size, rs.wallets.length, '有重复');
});

console.log('G. T344 两条空心的线臂 high_hold_thin_roundtrip / high_hold_thin_turnover');
check('G1 常量：A 60 / 2 / 0.1（A1 K5 0.3→0.1）；B 12 / 0.03', () => {
  assert.strictEqual(FP.HIGH_HOLD_THIN_ROUNDTRIP_MIN_SELL_SHARE_PCT, 60);
  assert.strictEqual(FP.HIGH_HOLD_THIN_ROUNDTRIP_MIN_CROSS_SELLS, 2);
  assert.strictEqual(FP.HIGH_HOLD_THIN_ROUNDTRIP_MAX_AVG_TRADE_RATIO, 0.1);
  assert.strictEqual(FP.HIGH_HOLD_THIN_TURNOVER_MIN_MCAP_BNB, 12);
  assert.strictEqual(FP.HIGH_HOLD_THIN_TURNOVER_MAX_60S_RATIO, 0.03);
});
check('G2 armHighHoldThinRoundtrip 真值表：恰线 60/2/0.1 命中；每腿越线不命中；返回读数', () => {
  const base = { exactRoundTripSellSharePct: 60, crossWalletExactSellCount: 2, actAvgTradeBnb: 0.01, marketAvgTradeBnb10m: 0.1 };
  const r0 = FP.armHighHoldThinRoundtrip(base);
  assert.strictEqual(r0.hit, true);
  assert.strictEqual(r0.sellSharePct, 60);
  assert.strictEqual(r0.crossSellCount, 2);
  assert.ok(Math.abs(r0.avgTradeRatio - 0.1) < 1e-12);
  assert.strictEqual(FP.armHighHoldThinRoundtrip({ ...base, exactRoundTripSellSharePct: 59.99 }).hit, false);
  assert.strictEqual(FP.armHighHoldThinRoundtrip({ ...base, crossWalletExactSellCount: 1 }).hit, false);
  assert.strictEqual(FP.armHighHoldThinRoundtrip({ ...base, actAvgTradeBnb: 0.0101 }).hit, false);
  assert.strictEqual(FP.armHighHoldThinRoundtrip({ ...base, exactRoundTripSellSharePct: 90.05, crossWalletExactSellCount: 103, actAvgTradeBnb: 0.0062, marketAvgTradeBnb10m: 0.06127101655197805 }).hit, false, '0.1012 > 0.1 不命中（A1 K5）');
  assert.strictEqual(FP.armHighHoldThinRoundtrip({ ...base, exactRoundTripSellSharePct: 90.05, crossWalletExactSellCount: 103, actAvgTradeBnb: 0.005, marketAvgTradeBnb10m: 0.06127101655197805 }).hit, true);
  // 非正 / 缺席 / 非有限数 → fail-open 不命中，读数如实 null
  for (const tf of [{}, null, undefined,
    { ...base, exactRoundTripSellSharePct: null }, { ...base, crossWalletExactSellCount: null },
    { ...base, exactRoundTripSellSharePct: NaN }, { ...base, crossWalletExactSellCount: Infinity },
    { ...base, actAvgTradeBnb: null }, { ...base, marketAvgTradeBnb10m: null },
    { ...base, marketAvgTradeBnb10m: 0 }, { ...base, marketAvgTradeBnb10m: -1 },
    { ...base, marketAvgTradeBnb10m: NaN }, { ...base, actAvgTradeBnb: '0.01' }]) {
    const r = FP.armHighHoldThinRoundtrip(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
  }
  assert.strictEqual(FP.armHighHoldThinRoundtrip(null).sellSharePct, null);
  assert.strictEqual(FP.armHighHoldThinRoundtrip(null).avgTradeRatio, null);
  assert.strictEqual(FP.armHighHoldThinRoundtrip({ ...base, marketAvgTradeBnb10m: 0 }).avgTradeRatio, null);
});
check('G3 armHighHoldThinTurnover 真值表：市值恰线 12 且换手 <3% 命中；恰线 3% 不命中（严格 <）；市值 <12 不命中；缺席/null/NaN fail-open', () => {
  assert.strictEqual(FP.armHighHoldThinTurnover({ marketCap: 12, actTotalBnb60s: 0.3599 }).hit, true);
  assert.strictEqual(FP.armHighHoldThinTurnover({ marketCap: 12, actTotalBnb60s: 0.36 }).hit, false);
  assert.strictEqual(FP.armHighHoldThinTurnover({ marketCap: 11.99, actTotalBnb60s: 0.1 }).hit, false);
  assert.strictEqual(FP.armHighHoldThinTurnover({ marketCap: 22.901235337, actTotalBnb60s: 0.6693606544358067 }).hit, true);
  assert.strictEqual(FP.armHighHoldThinTurnover({ marketCap: 16.017417094852135, actTotalBnb60s: 0.7291208812256614 }).hit, false);
  const r = FP.armHighHoldThinTurnover({ marketCap: 20, actTotalBnb60s: 0.5 });
  assert.strictEqual(r.hit, true);
  assert.strictEqual(r.marketCap, 20);
  assert.strictEqual(r.actTotalBnb60s, 0.5);
  assert.strictEqual(r.turnover60Ratio, 0.025);
  for (const tf of [{}, null, undefined, { marketCap: null, actTotalBnb60s: 0.1 }, { marketCap: 20, actTotalBnb60s: null },
    { marketCap: NaN, actTotalBnb60s: 0.1 }, { marketCap: 20, actTotalBnb60s: Infinity }, { marketCap: 0, actTotalBnb60s: 0 }, { marketCap: '20', actTotalBnb60s: 0.1 }]) {
    const rr = FP.armHighHoldThinTurnover(tf);
    assert.strictEqual(rr.hit, false, JSON.stringify(tf));
    assert.strictEqual(rr.turnover60Ratio, null, JSON.stringify(tf));
  }
});
check('G4 ★案源帧回归（两票 fire 帧真实读数）：我羊你啊 → A 不命中（笔均比 10.12% > 10% A1 K5）、B 命中；PUNCH → A/B 均不命中（笔均比 11.83% > 10%、换手 4.55% > 3%）', () => {
  const wo = { exactRoundTripSellSharePct: 90.05, crossWalletExactSellCount: 103, actAvgTradeBnb: 0.0062, marketAvgTradeBnb10m: 0.06127101655197805, marketCap: 22.901235337, actTotalBnb60s: 0.6693606544358067 };
  const rW = viaReg(ENTRY.policy, wo);
  assert.deepStrictEqual([rW.pass, rW.reason], [false, ARM_G]);
  assert.deepStrictEqual([...triple(rW, ARM_F), ...triple(rW, ARM_G)], [false, true, false, true, true, true]);
  const punch = { exactRoundTripSellSharePct: 83.33, crossWalletExactSellCount: 2, actAvgTradeBnb: 0.0147, marketAvgTradeBnb10m: 0.12422199116395084, marketCap: 16.017417094852135, actTotalBnb60s: 0.7291208812256614 };
  const rP = viaReg(ENTRY.policy, punch);
  assert.deepStrictEqual([rP.pass, rP.reason], [true, null]);
  assert.deepStrictEqual(triple(rP, ARM_F), [false, true, false]);
  assert.deepStrictEqual(triple(rP, ARM_G), [false, true, false]);
  // 反例：普通低换手但无原数往返 / 笔均不小 → A 不命中
  assert.strictEqual(FP.armHighHoldThinRoundtrip({ ...wo, exactRoundTripSellSharePct: 45 }).hit, false);
  assert.strictEqual(FP.armHighHoldThinRoundtrip({ ...wo, actAvgTradeBnb: 0.06 }).hit, false);
  // 反例：低市值即便换手低 → B 不命中
  assert.strictEqual(FP.armHighHoldThinTurnover({ marketCap: 9, actTotalBnb60s: 0.05 }).hit, false);
});
check('G5 真门层：两臂各自可单独领拒；同命中链序 A（thin_roundtrip）先于 B（thin_turnover）；全命中链序 A→B→band→premium→thin_roundtrip→thin_turnover→ma60DeepFall（T345 起 machineNetBuy 休眠不在链中）', () => {
  const rA = viaReg(ENTRY.policy, { exactRoundTripSellSharePct: 90, crossWalletExactSellCount: 3, actAvgTradeBnb: 0.01, marketAvgTradeBnb10m: 0.1 });
  assert.deepStrictEqual([rA.pass, rA.reason], [false, ARM_F]);
  assert.deepStrictEqual(triple(rA, ARM_G), [false, true, false]);
  const rB = viaReg(ENTRY.policy, { marketCap: 15, actTotalBnb60s: 0.2 });
  assert.deepStrictEqual([rB.pass, rB.reason], [false, ARM_G]);
  assert.deepStrictEqual(triple(rB, ARM_F), [false, true, false]);
  const rAll = viaReg(ENTRY.policy, { postPeakLiqPct: 5, athVsLaunchPct: 150, relTrades60s: 10, maxTickGapSec: 400, secSinceLastLongTickGap: 0, chg60Pct: 50, priceVsMean180Pct: 30, machineNetBuy180: 0.5, exactRoundTripSellSharePct: 90, crossWalletExactSellCount: 3, actAvgTradeBnb: 0.01, marketAvgTradeBnb10m: 0.1, marketCap: 15, actTotalBnb60s: 0.2, priceMa60SlopePct: -20 });
  assert.deepStrictEqual([rAll.pass, rAll.reason, rAll.arms], [false, ARM_A, [ARM_A, ARM_B, ARM_C, ARM_D, ARM_F, ARM_G, ARM_H]]);
});
check('G6 门行 label / line / value / 类别：thin_roundtrip anti_cheat；thin_turnover liquidity；值如实展示', () => {
  const r = viaReg(ENTRY.policy, { exactRoundTripSellSharePct: 90.05, crossWalletExactSellCount: 103, actAvgTradeBnb: 0.0062, marketAvgTradeBnb10m: 0.0613, marketCap: 22.9, actTotalBnb60s: 0.669 });
  const gf = row(r, ARM_F);
  assert.strictEqual(gf.category, 'anti_cheat');
  assert.strictEqual(gf.label, '反作弊识别·原数往返微单撑线');
  assert.ok(/exactRoundTripSellSharePct>=60/.test(gf.line) && /crossWalletExactSellCount>=2/.test(gf.line) && /<= 0\.1/.test(gf.line), gf.line);
  assert.ok(/90\.05/.test(gf.value) && /103/.test(gf.value) && /10\.1%/.test(gf.value), gf.value);
  const gg = row(r, ARM_G);
  assert.strictEqual(gg.category, 'liquidity');
  assert.strictEqual(gg.label, '活跃度流动性·高市值低换手空心');
  assert.ok(/marketCap >= 12/.test(gg.line) && /< 3%/.test(gg.line), gg.line);
  assert.ok(/22\.9/.test(gg.value) && /0\.669/.test(gg.value) && /2\.92%/.test(gg.value), gg.value);
  const miss = viaReg(ENTRY.policy, {});
  assert.ok(row(miss, ARM_F).value.includes('—') && row(miss, ARM_G).value.includes('—'));
});
check('G7 前端镜像 + 模板版本 ≥473 + 源码锁（导出 / 激活集 / 门码 / 两臂函数 / onlyHits / buildFactorGates）', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  assert.ok(new RegExp(`${ARM_F}:\\s*'anti_cheat'`).test(js) && new RegExp(`${ARM_G}:\\s*'liquidity'`).test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(/experiment_signals\.js\?v=504/.test(html));
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP184';") && fp.includes('T348 高点站住臂') && fp.includes('T345 机器钱包名单 v2') && fp.includes('T344 高点站住臂'));
  assert.ok(fp.includes('function armHighHoldThinRoundtrip(tf)') && fp.includes('function armHighHoldThinTurnover(tf)'));
  assert.ok(fp.includes('HIGH_HOLD_THIN_ROUNDTRIP_MIN_SELL_SHARE_PCT, HIGH_HOLD_THIN_ROUNDTRIP_MIN_CROSS_SELLS'));
  assert.ok(fp.includes('HIGH_HOLD_THIN_TURNOVER_MIN_MCAP_BNB, HIGH_HOLD_THIN_TURNOVER_MAX_60S_RATIO'));
  assert.ok(fp.includes("'high_hold_thin_roundtrip', 'high_hold_thin_turnover', 'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_recent_block_rise', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'mm_holder_recent4_weak', 'mm_top2_bundle_hold_low', 'mm_machine_net_buy_heavy', 'mm_early_real_holders_thin', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'high_hold_anchor_whale_buy', 'mm_late_weak_rebound_pit', 'high_hold_net_buy_negative', 'mm_early_post_peak_liq_high', 'mm_early_micro_bundle_single', 'mm_reg_effective_buyers_thin', 'mm_early_block_liq_uniform', 'mm_early_first_block_share_high', 'high_hold_sybil_cluster_overhang', 'high_hold_block_liquidity_heavy', 'high_hold_burst_wave_sell_heavy', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip']);"));
  assert.ok(fp.includes('...highHoldThinRoundtripCode, ...highHoldThinTurnoverCode, ...highHoldMa60DeepFallCode, ...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('highHoldThinRoundtrip, highHoldThinTurnover, highHoldMa60DeepFall, highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, holderTrendLoss,'));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT334';/.test(rsrc) && /PT190=2026-12-16 T348/.test(rsrc) && /PT189=2026-12-16 T341 续二/.test(rsrc) && /PT188=2026-12-16 T345/.test(rsrc) && /PT187=2026-12-16 T344/.test(rsrc) && /PT186=2026-12-16 T339/.test(rsrc));
});
check('G8 触发层零改动：高点站住臂 condition 全文不变，T344/T348/T349 四臂只在门层（policy.factorCheckArmActivate 末位）', () => {
  assert.ok(!ENTRY.condition.includes('exactRoundTripSellSharePct') && !ENTRY.condition.includes('crossWalletExactSellCount'));
  assert.ok(!ENTRY.condition.includes('actAvgTradeBnb') && !ENTRY.condition.includes('marketAvgTradeBnb10m'));
  assert.ok(!ENTRY.condition.includes('actTotalBnb60s') && !ENTRY.condition.includes('marketCap >= 12'));
  assert.ok(!ENTRY.condition.includes('priceMa60SlopePct'));
  assert.deepStrictEqual(ENTRY.policy.factorCheckArmActivate.slice(-15), [ARM_F, ARM_G, ARM_H, ARM_I, ARM_J, ARM_K, ARM_L, 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'high_hold_anchor_whale_buy', 'high_hold_net_buy_negative', 'high_hold_sybil_cluster_overhang', 'high_hold_burst_wave_sell_heavy', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low']);
});

console.log('H. T348 high_hold_ma60_deep_fall（priceMa60SlopePct < -15：买前1分钟均价深跌反抽）');
check('H1 常量 -15；armHighHoldMa60DeepFall 真值表：< -15 命中（-15.01/-16.27/-25.66），恰线 -15 与 -14.99/-14.76/0/+20 放行；返回读数', () => {
  assert.strictEqual(FP.HIGH_HOLD_MA60_DEEP_FALL_PCT, -15);
  assert.deepStrictEqual(FP.armHighHoldMa60DeepFall({ priceMa60SlopePct: -15.01 }), { hit: true, priceMa60SlopePct: -15.01 });
  assert.deepStrictEqual(FP.armHighHoldMa60DeepFall({ priceMa60SlopePct: -16.27 }), { hit: true, priceMa60SlopePct: -16.27 });
  assert.deepStrictEqual(FP.armHighHoldMa60DeepFall({ priceMa60SlopePct: -25.66 }), { hit: true, priceMa60SlopePct: -25.66 });
  assert.deepStrictEqual(FP.armHighHoldMa60DeepFall({ priceMa60SlopePct: -15 }), { hit: false, priceMa60SlopePct: -15 });
  assert.deepStrictEqual(FP.armHighHoldMa60DeepFall({ priceMa60SlopePct: -14.99 }), { hit: false, priceMa60SlopePct: -14.99 });
  assert.deepStrictEqual(FP.armHighHoldMa60DeepFall({ priceMa60SlopePct: -14.76 }), { hit: false, priceMa60SlopePct: -14.76 });
  assert.deepStrictEqual(FP.armHighHoldMa60DeepFall({ priceMa60SlopePct: 0 }), { hit: false, priceMa60SlopePct: 0 });
  assert.deepStrictEqual(FP.armHighHoldMa60DeepFall({ priceMa60SlopePct: 20 }), { hit: false, priceMa60SlopePct: 20 });
});
check('H2 键缺席 / null / 非有限数 / 字符串 → fail-open 不命中（读数 null）', () => {
  for (const tf of [{}, null, undefined, { priceMa60SlopePct: null }, { priceMa60SlopePct: NaN }, { priceMa60SlopePct: Infinity }, { priceMa60SlopePct: '-20' }]) {
    const r = FP.armHighHoldMa60DeepFall(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
    assert.strictEqual(r.priceMa60SlopePct, null, JSON.stringify(tf));
  }
});
check('H3 真 policy 经门层：<-15 拒 reason=high_hold_ma60_deep_fall；>=-15 放行；全命中链序末位（A→B→band→premium→thin_roundtrip→thin_turnover→ma60_deep_fall）', () => {
  const rHit = viaReg(ENTRY.policy, { priceMa60SlopePct: -20 });
  assert.deepStrictEqual([rHit.pass, rHit.reason], [false, ARM_H]);
  assert.deepStrictEqual(triple(rHit, ARM_H), [true, true, true]);
  for (const v of [-15, -14.76, -10, 0, 25.76]) {
    const r = viaReg(ENTRY.policy, { priceMa60SlopePct: v });
    assert.deepStrictEqual([r.pass, r.reason], [true, null], `priceMa60SlopePct=${v}`);
    assert.deepStrictEqual(triple(r, ARM_H), [false, true, false], `priceMa60SlopePct=${v}`);
  }
  const rAll = viaReg(ENTRY.policy, { postPeakLiqPct: 5, athVsLaunchPct: 150, relTrades60s: 10, maxTickGapSec: 400, secSinceLastLongTickGap: 0, chg60Pct: 50, priceVsMean180Pct: 30, exactRoundTripSellSharePct: 90, crossWalletExactSellCount: 3, actAvgTradeBnb: 0.01, marketAvgTradeBnb10m: 0.1, marketCap: 15, actTotalBnb60s: 0.2, priceMa60SlopePct: -20 });
  assert.deepStrictEqual([rAll.pass, rAll.reason, rAll.arms], [false, ARM_A, [ARM_A, ARM_B, ARM_C, ARM_D, ARM_F, ARM_G, ARM_H]]);
  const rOnlyH = viaReg(ENTRY.policy, { priceMa60SlopePct: -10, chg60Pct: 5 });
  assert.deepStrictEqual([rOnlyH.pass, rOnlyH.reason], [true, null]);
});
check('H4 门行 label / line / value / 类别 entry；值如实展示', () => {
  const r = viaReg(ENTRY.policy, { priceMa60SlopePct: -25.66 });
  const g = row(r, ARM_H);
  assert.strictEqual(g.category, 'entry');
  assert.strictEqual(g.label, '点位形态·买前1分钟均价深跌反抽');
  assert.ok(/priceMa60SlopePct < -15%/.test(g.line), g.line);
  assert.ok(/-25\.66%/.test(g.value), g.value);
  const rMiss = viaReg(ENTRY.policy, {});
  assert.ok(row(rMiss, ARM_H).value.includes('—'));
});
check('H5 前端镜像 + 模板 ?v=476 + 源码锁（导出 / 激活清单末位 / 门码 / 类别 / onlyHits / buildFactorGates / 触发层零改动）', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  assert.ok(new RegExp(`${ARM_H}:\\s*'entry'`).test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(/experiment_signals\.js\?v=504/.test(html));
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP184';") && fp.includes('T348 高点站住臂'));
  assert.ok(fp.includes('function armHighHoldMa60DeepFall(tf)') && fp.includes('HIGH_HOLD_MA60_DEEP_FALL_PCT, armHighHoldMa60DeepFall,'));
  assert.ok(fp.includes("high_hold_ma60_deep_fall: ['high_hold_ma60_deep_fall'],"));
  assert.ok(fp.includes('...highHoldMa60DeepFallCode, ...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode];') && fp.includes('highHoldMa60DeepFall, highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, holderTrendLoss,'));
  assert.ok(fp.includes("high_hold_ma60_deep_fall: 'entry',"));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT334';/.test(rsrc) && /PT190=2026-12-16 T348/.test(rsrc));
  assert.ok(rsrc.includes("'high_hold_thin_turnover', 'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'high_hold_anchor_whale_buy', 'high_hold_net_buy_negative', 'high_hold_sybil_cluster_overhang', 'high_hold_burst_wave_sell_heavy', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low'],"));
  assert.ok(!ENTRY.condition.includes('priceMa60SlopePct'));
  assert.deepStrictEqual(ENTRY.policy.factorCheckArmActivate[ENTRY.policy.factorCheckArmActivate.length - 7], ARM_J);
});


console.log('I. T349 high_hold_near_peak_high_cap（marketCap >= 25 ∧ mcapFromPeakPct <= 20：高市值贴近峰顶；A1 K5 20→25）');
check('I1 常量 25 / 20；armHighHoldNearPeakHighCap 真值表：恰线 (25,20) 命中、(25.1,0)/(30,20) 命中；市值 <25（含旧案源 24.35）或距峰 >20 放行；返回读数', () => {
  assert.strictEqual(FP.HIGH_HOLD_NEAR_PEAK_HIGH_CAP_MIN_MCAP_BNB, 25);
  assert.strictEqual(FP.HIGH_HOLD_NEAR_PEAK_HIGH_CAP_MAX_PEAK_OFF_PCT, 20);
  assert.deepStrictEqual(FP.armHighHoldNearPeakHighCap({ marketCap: 25, mcapFromPeakPct: 20 }), { hit: true, marketCap: 25, mcapFromPeakPct: 20 });
  assert.deepStrictEqual(FP.armHighHoldNearPeakHighCap({ marketCap: 24.35, mcapFromPeakPct: 15.5 }), { hit: false, marketCap: 24.35, mcapFromPeakPct: 15.5 });
  assert.deepStrictEqual(FP.armHighHoldNearPeakHighCap({ marketCap: 25.1, mcapFromPeakPct: 0 }), { hit: true, marketCap: 25.1, mcapFromPeakPct: 0 });
  assert.deepStrictEqual(FP.armHighHoldNearPeakHighCap({ marketCap: 30, mcapFromPeakPct: 20 }), { hit: true, marketCap: 30, mcapFromPeakPct: 20 });
  assert.deepStrictEqual(FP.armHighHoldNearPeakHighCap({ marketCap: 24.99, mcapFromPeakPct: 5 }), { hit: false, marketCap: 24.99, mcapFromPeakPct: 5 });
  assert.deepStrictEqual(FP.armHighHoldNearPeakHighCap({ marketCap: 25.1, mcapFromPeakPct: 20.01 }), { hit: false, marketCap: 25.1, mcapFromPeakPct: 20.01 });
  assert.deepStrictEqual(FP.armHighHoldNearPeakHighCap({ marketCap: 12, mcapFromPeakPct: 0 }), { hit: false, marketCap: 12, mcapFromPeakPct: 0 });
  assert.deepStrictEqual(FP.armHighHoldNearPeakHighCap({ marketCap: 30, mcapFromPeakPct: 29.4 }), { hit: false, marketCap: 30, mcapFromPeakPct: 29.4 });
});
check('I2 键缺席 / null / 非有限数 / 字符串 → fail-open 不命中（读数 null）', () => {
  for (const tf of [{}, null, undefined, { marketCap: 24, mcapFromPeakPct: null }, { marketCap: null, mcapFromPeakPct: 5 }, { marketCap: 24, mcapFromPeakPct: NaN }, { marketCap: NaN, mcapFromPeakPct: 5 }, { marketCap: 24, mcapFromPeakPct: Infinity }, { marketCap: '24', mcapFromPeakPct: 5 }]) {
    const r = FP.armHighHoldNearPeakHighCap(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
  }
  const rNull = FP.armHighHoldNearPeakHighCap({ marketCap: 24, mcapFromPeakPct: null });
  assert.deepStrictEqual(rNull, { hit: false, marketCap: 24, mcapFromPeakPct: null });
  const rNull2 = FP.armHighHoldNearPeakHighCap({ marketCap: null, mcapFromPeakPct: 5 });
  assert.deepStrictEqual(rNull2, { hit: false, marketCap: null, mcapFromPeakPct: 5 });
});
check('I3 ★案源帧回归（QBIT fire 帧真实读数）：marketCap 24.353 / mcapFromPeakPct 15.5 → 不命中（A1 K5 线 25）；暴力雪球不命中（peakOff 29.4）；BCASH 不命中（mcap 19.5）', () => {
  const q = FP.armHighHoldNearPeakHighCap({ marketCap: 24.352992096779715, mcapFromPeakPct: 15.5 });
  assert.deepStrictEqual(q.hit, false);
  const r = FP.armHighHoldNearPeakHighCap({ marketCap: 24.5, mcapFromPeakPct: 29.4 });
  assert.deepStrictEqual(r.hit, false);
  const b = FP.armHighHoldNearPeakHighCap({ marketCap: 19.5, mcapFromPeakPct: 15.4 });
  assert.deepStrictEqual(b.hit, false);
});
check('I4 真 policy 经门层：命中拒 reason=high_hold_near_peak_high_cap；未命中放行；全命中链序末位（A→B→band→premium→thin_roundtrip→thin_turnover→ma60_deep_fall→near_peak_high_cap）', () => {
  const rHit = viaReg(ENTRY.policy, { marketCap: 25.1, mcapFromPeakPct: 15.5 });
  assert.deepStrictEqual([rHit.pass, rHit.reason], [false, ARM_I]);
  assert.deepStrictEqual(triple(rHit, ARM_I), [true, true, true]);
  for (const tf of [{ marketCap: 19.5, mcapFromPeakPct: 15.4 }, { marketCap: 24.35, mcapFromPeakPct: 15.5 }, { marketCap: 24.5, mcapFromPeakPct: 29.4 }, { marketCap: 15, mcapFromPeakPct: 0 }, { marketCap: 25.1, mcapFromPeakPct: 20.01 }]) {
    const r = viaReg(ENTRY.policy, tf);
    assert.deepStrictEqual([r.pass, r.reason], [true, null], JSON.stringify(tf));
    assert.deepStrictEqual(triple(r, ARM_I), [false, true, false], JSON.stringify(tf));
  }
  // 其它臂全命中时 A 先拒；仅本臂命中时本臂领拒
  const rAll = viaReg(ENTRY.policy, { postPeakLiqPct: 5, athVsLaunchPct: 150, relTrades60s: 10, maxTickGapSec: 400, secSinceLastLongTickGap: 0, chg60Pct: 50, priceVsMean180Pct: 30, exactRoundTripSellSharePct: 90, crossWalletExactSellCount: 3, actAvgTradeBnb: 0.01, marketAvgTradeBnb10m: 0.1, marketCap: 25.1, actTotalBnb60s: 0.2, priceMa60SlopePct: -20, mcapFromPeakPct: 15.5 });
  assert.deepStrictEqual([rAll.pass, rAll.reason, rAll.arms], [false, ARM_A, [ARM_A, ARM_B, ARM_C, ARM_D, ARM_F, ARM_G, ARM_H, ARM_I]]);
  const rBoth = viaReg(ENTRY.policy, { marketCap: 25.1, mcapFromPeakPct: 15.5, priceMa60SlopePct: -20 });
  assert.deepStrictEqual([rBoth.pass, rBoth.reason, rBoth.arms], [false, ARM_H, [ARM_H, ARM_I]]);
});
check('I5 门行 label / line / value / 类别 entry；值如实展示；未命中显示 —', () => {
  const r = viaReg(ENTRY.policy, { marketCap: 25.1, mcapFromPeakPct: 15.5 });
  const g = row(r, ARM_I);
  assert.strictEqual(g.category, 'entry');
  assert.strictEqual(g.label, '点位形态·高市值贴近峰顶');
  assert.ok(/marketCap >= 25/.test(g.line) && /mcapFromPeakPct <= 20%/.test(g.line), g.line);
  assert.ok(/25\.1/.test(g.value) && /15\.5/.test(g.value), g.value);
  const rMiss = viaReg(ENTRY.policy, {});
  assert.ok(row(rMiss, ARM_I).value.includes('—'));
});
check('I6 非激活路径：无 armAllow 时命中只展示不拦；其它类型 policy 不激活', () => {
  const tf = { marketCap: 25.1, mcapFromPeakPct: 15.5 };
  const r0 = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: tf });
  assert.deepStrictEqual([r0.pass, r0.reason], [true, null]);
  assert.deepStrictEqual(triple(r0, ARM_I), [true, false, false]);
  for (const tid of ['market_maker_regular_pit', 'steady_trend_climb', 'normal']) {
    const r = viaReg(pol(tid), tf);
    assert.deepStrictEqual(triple(r, ARM_I), [true, false, false], tid);
  }
});
check('I7 前端镜像 + 模板 ?v=476 + 源码锁（导出 / 激活清单末位 / 门码 / 类别 / onlyHits / buildFactorGates / 触发层零改动）', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  assert.ok(new RegExp(`${ARM_I}:\\s*'entry'`).test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(/experiment_signals\.js\?v=504/.test(html));
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP184';") && fp.includes('T349 高点站住臂'));
  assert.ok(fp.includes('function armHighHoldNearPeakHighCap(tf)') && fp.includes('HIGH_HOLD_NEAR_PEAK_HIGH_CAP_MIN_MCAP_BNB, HIGH_HOLD_NEAR_PEAK_HIGH_CAP_MAX_PEAK_OFF_PCT, armHighHoldNearPeakHighCap,'));
  assert.ok(fp.includes("high_hold_near_peak_high_cap: ['high_hold_near_peak_high_cap'],"));
  assert.ok(fp.includes('...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode];') && fp.includes('highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, holderTrendLoss,'));
  assert.ok(fp.includes("high_hold_near_peak_high_cap: 'entry',"));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT334';/.test(rsrc) && /PT191=2026-12-16 T349/.test(rsrc));
  assert.ok(rsrc.includes("'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'high_hold_anchor_whale_buy', 'high_hold_net_buy_negative', 'high_hold_sybil_cluster_overhang', 'high_hold_burst_wave_sell_heavy', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low'],"));
  assert.ok(!ENTRY.condition.includes('mcapFromPeakPct'));
  assert.deepStrictEqual(ENTRY.policy.factorCheckArmActivate[ENTRY.policy.factorCheckArmActivate.length - 7], ARM_J);
});


console.log('J. T350 high_hold_holder_shrink（峰后持币人数净减少：Δ<=-5 或降幅<=-10%）');
// 合成门层快照：峰值秒（dt=5）peakHolders 个买家，之后按 sells/newBuys 改变持币人数
const holderSnap = ({ peakHolders, sells = 0, newBuys = 0, extra = [] }) => {
  const ticks = [];
  for (let i = 0; i < peakHolders; i++) {
    ticks.push({ dt: 5, side: 'BUY', bnb: 0.4, tok: 100, priceBnb: 1e-8, wallet: `0xw${i}`, outlier: false });
  }
  for (let i = 0; i < sells; i++) {
    ticks.push({ dt: 20, side: 'SELL', bnb: 0.4, tok: 100, priceBnb: 0.9e-8, wallet: `0xw${i}`, outlier: false });
  }
  for (let i = 0; i < newBuys; i++) {
    ticks.push({ dt: 25, side: 'BUY', bnb: 0.4, tok: 100, priceBnb: 0.9e-8, wallet: `0xn${i}`, outlier: false });
  }
  return { capped: false, ticks: ticks.concat(extra) };
};
const evalHolder = (snap, policy = ENTRY.policy) => FP.evaluateFactorPreBuy({ ...cleanSnapshot(), ...snap }, { ...engineOpts(policy), trendFactors: {} });
check('J1 常量 -5 / -10 / 尘线 0.001；holderShrinkStats 真值表：恰线 Δ=-5 命中、Δ=-4 放行、growth=-10% 命中、-9% 放行；返回读数', () => {
  assert.strictEqual(FP.HIGH_HOLD_HOLDER_SHRINK_MIN_DELTA, -5);
  assert.strictEqual(FP.HIGH_HOLD_HOLDER_SHRINK_MIN_GROWTH_PCT, -10);
  assert.strictEqual(FP.HIGH_HOLD_HOLDER_SHRINK_DUST_BNB, 0.001);
  // Δ=-5 命中（growth -6.67）
  const a = FP.armHighHoldHolderShrink(holderSnap({ peakHolders: 75, sells: 5 }));
  assert.deepStrictEqual([a.hit, a.holdersAtHigh, a.holdersNow, a.delta, a.growthPct, a.reason], [true, 75, 70, -5, -6.67, null]);
  // Δ=-4 且 growth > -10 → 不命中
  const b = FP.armHighHoldHolderShrink(holderSnap({ peakHolders: 50, sells: 4 }));
  assert.deepStrictEqual([b.hit, b.delta, b.growthPct], [false, -4, -8]);
  // growth 恰线 -10%（20→18，Δ=-2）命中
  const c = FP.armHighHoldHolderShrink(holderSnap({ peakHolders: 20, sells: 2 }));
  assert.deepStrictEqual([c.hit, c.delta, c.growthPct], [true, -2, -10]);
  // growth -5%（20→19，Δ=-1）放行
  const d = FP.armHighHoldHolderShrink(holderSnap({ peakHolders: 20, sells: 1 }));
  assert.deepStrictEqual([d.hit, d.delta, d.growthPct], [false, -1, -5]);
  // 持币人数增长 / 持平放行
  const e = FP.armHighHoldHolderShrink(holderSnap({ peakHolders: 72, newBuys: 25 }));
  assert.deepStrictEqual([e.hit, e.holdersAtHigh, e.holdersNow, e.delta], [false, 72, 97, 25]);
  const f2 = FP.armHighHoldHolderShrink(holderSnap({ peakHolders: 52, sells: 1 }));
  assert.deepStrictEqual([f2.hit, f2.delta], [false, -1]);
});
check('J2 ★峰秒口径 & 尘/离群/缺证据：峰值所在秒结束计持币数（同秒后续买单计入）；尘 tick 与 outlier 不进价格峰值/持币；cap/no_price/dt_missing/tok_missing/wallet_missing fail-open', () => {
  // 峰值秒内后续买单计入峰值持币数：dt=5 有 2 个买（价 1e-8 与 2e-8），峰值秒结束 2 人 → 之后 1 人卖 → 2→1 Δ=-1 放行
  const sameSec = { capped: false, ticks: [
    { dt: 5, side: 'BUY', bnb: 0.1, tok: 100, priceBnb: 1e-8, wallet: '0xa', outlier: false },
    { dt: 5, side: 'BUY', bnb: 0.1, tok: 100, priceBnb: 2e-8, wallet: '0xb', outlier: false },
    { dt: 9, side: 'SELL', bnb: 0.1, tok: 100, priceBnb: 1e-8, wallet: '0xa', outlier: false },
  ] };
  const s1 = FP.holderShrinkStats(sameSec);
  assert.deepStrictEqual([s1.holdersAtHigh, s1.holdersNow, s1.delta, s1.peakDt], [2, 1, -1, 5]);
  // 尘 tick（bnb 0.0005）即使价格极高也不定义峰值；outlier 高价也不算
  const dustHigh = { capped: false, ticks: [
    { dt: 5, side: 'BUY', bnb: 0.1, tok: 100, priceBnb: 1e-8, wallet: '0xa', outlier: false },
    { dt: 6, side: 'BUY', bnb: 0.0005, tok: 100, priceBnb: 9e-8, wallet: '0xb', outlier: false },
    { dt: 7, side: 'BUY', bnb: 0.1, tok: 100, priceBnb: 8e-8, wallet: '0xc', outlier: true },
    { dt: 9, side: 'SELL', bnb: 0.1, tok: 100, priceBnb: 1e-8, wallet: '0xa', outlier: false },
  ] };
  const s2 = FP.holderShrinkStats(dustHigh);
  assert.deepStrictEqual([s2.holdersAtHigh, s2.holdersNow, s2.peakDt, s2.delta], [1, 1, 5, 0]);
  // 缺证据 fail-open
  assert.deepStrictEqual([FP.armHighHoldHolderShrink(null).hit, FP.armHighHoldHolderShrink(null).reason], [false, 'no_ticks']);
  assert.deepStrictEqual([FP.armHighHoldHolderShrink({ ticks: [] }).reason], ['no_ticks']);
  assert.deepStrictEqual([FP.armHighHoldHolderShrink(holderSnap({ peakHolders: 20, sells: 5, extra: [] })).hit], [true]);
  const capped = { capped: true, ticks: holderSnap({ peakHolders: 20, sells: 10 }).ticks };
  assert.deepStrictEqual([FP.armHighHoldHolderShrink(capped).hit, FP.armHighHoldHolderShrink(capped).reason], [false, 'capped']);
  assert.strictEqual(FP.armHighHoldHolderShrink({ capped: false, ticks: [{ dt: 1, side: 'BUY', bnb: 0.1, tok: 100, priceBnb: 0, wallet: '0xa' }] }).reason, 'no_price');
  assert.strictEqual(FP.armHighHoldHolderShrink({ capped: false, ticks: [{ dt: null, side: 'BUY', bnb: 0.1, tok: 100, priceBnb: 1e-8, wallet: '0xa' }] }).reason, 'dt_missing');
  assert.strictEqual(FP.armHighHoldHolderShrink({ capped: false, ticks: [{ dt: 1, side: 'BUY', bnb: 0.1, tok: null, priceBnb: 1e-8, wallet: '0xa' }] }).reason, 'tok_missing');
  assert.strictEqual(FP.armHighHoldHolderShrink({ capped: false, ticks: [{ dt: 1, side: 'BUY', bnb: 0.1, tok: 100, priceBnb: 1e-8, wallet: null }] }).reason, 'wallet_missing');
});
check('J3 ★案源帧回归 + 右尾赢家不命中：好豹 75→70(−5/−6.67%)、YANG 45→40(−5/−11.11%)、旭羊 99→84(−15/−15.15%) 全命中；HEARTBEAT 119→117(−2) / 暴力雪球 72→97(+25) / MIND 69→80(+11) / ALM 52→51(−1) 全放行', () => {
  const hb = FP.armHighHoldHolderShrink(holderSnap({ peakHolders: 75, sells: 5 }));
  const yg = FP.armHighHoldHolderShrink(holderSnap({ peakHolders: 45, sells: 5 }));
  const xy = FP.armHighHoldHolderShrink(holderSnap({ peakHolders: 99, sells: 15 }));
  assert.deepStrictEqual([hb.hit, hb.holdersAtHigh, hb.holdersNow, hb.growthPct], [true, 75, 70, -6.67]);
  assert.deepStrictEqual([yg.hit, yg.holdersAtHigh, yg.holdersNow, yg.growthPct], [true, 45, 40, -11.11]);
  assert.deepStrictEqual([xy.hit, xy.holdersAtHigh, xy.holdersNow, xy.growthPct], [true, 99, 84, -15.15]);
  const winners = [
    ['HEARTBEAT', holderSnap({ peakHolders: 119, sells: 2 })],
    ['暴力雪球', holderSnap({ peakHolders: 72, newBuys: 25 })],
    ['MIND', holderSnap({ peakHolders: 69, newBuys: 11 })],
    ['ALM', holderSnap({ peakHolders: 52, sells: 1 })],
  ];
  for (const [sym, snap] of winners) assert.strictEqual(FP.armHighHoldHolderShrink(snap).hit, false, sym);
});
check('J4 真 policy 经门层：命中拒 reason=high_hold_holder_shrink、三元组全真；未命中放行；全命中链序末位（…ma60_deep_fall→near_peak_high_cap→holder_shrink）', () => {
  const hitSnap = holderSnap({ peakHolders: 75, sells: 5 });
  const rHit = evalHolder(hitSnap);
  assert.deepStrictEqual([rHit.pass, rHit.reason], [false, ARM_J]);
  assert.deepStrictEqual(triple(rHit, ARM_J), [true, true, true]);
  const missSnap = holderSnap({ peakHolders: 50, sells: 4 });
  const rMiss = evalHolder(missSnap);
  assert.deepStrictEqual([rMiss.pass, rMiss.reason], [true, null]);
  assert.deepStrictEqual(triple(rMiss, ARM_J), [false, true, false]);
  // 其它 9 条全命中（trendFactors 注入）+ 本臂快照命中 → 仍由链序最前 ARM_A 领拒，arms 全列
  const snapAll = holderSnap({ peakHolders: 100, sells: 20 });
  const rAll = FP.evaluateFactorPreBuy(snapAll, { ...engineOpts(ENTRY.policy), trendFactors: { postPeakLiqPct: 5, athVsLaunchPct: 150, relTrades60s: 10, maxTickGapSec: 400, secSinceLastLongTickGap: 0, chg60Pct: 50, priceVsMean180Pct: 30, exactRoundTripSellSharePct: 90, crossWalletExactSellCount: 3, actAvgTradeBnb: 0.01, marketAvgTradeBnb10m: 0.1, marketCap: 25.1, actTotalBnb60s: 0.2, priceMa60SlopePct: -20, mcapFromPeakPct: 15.5 } });
  assert.deepStrictEqual([rAll.pass, rAll.reason, rAll.arms], [false, ARM_A, [ARM_A, ARM_B, ARM_C, ARM_D, ARM_F, ARM_G, ARM_H, ARM_I, ARM_J]]);
  const rOnlyJ = evalHolder(hitSnap);
  assert.deepStrictEqual(rOnlyJ.arms, [ARM_J]);
});
check('J5 门行 label / line / value / 类别 participation；未命中展示 —（原因）', () => {
  const r = evalHolder(holderSnap({ peakHolders: 75, sells: 5 }));
  const g = row(r, ARM_J);
  assert.strictEqual(g.category, 'participation');
  assert.strictEqual(g.label, '参与结构·峰后持币人数净减少');
  assert.ok(/holdersNow − holdersAtHigh <= -5/.test(g.line) && /-10%/.test(g.line), g.line);
  assert.ok(/75/.test(g.value) && /70/.test(g.value) && /-5/.test(g.value) && /-6\.67%/.test(g.value), g.value);
  const rMiss = evalHolder({ capped: false, ticks: [{ dt: 1, side: 'BUY', bnb: 0.1, tok: 100, priceBnb: 0, wallet: '0xa' }] });
  assert.ok(row(rMiss, ARM_J).value.includes('—（no_price）'));
});
check('J6 非激活路径：无 armAllow 时命中只展示不拦；其它类型 policy 不激活本臂', () => {
  const snap = { ...holderSnap({ peakHolders: 75, sells: 5 }), wallets: [{ maxBuyBnb: 0.4 }, { maxBuyBnb: 0.4 }] };
  const r0 = FP.evaluateFactorPreBuy({ ...cleanSnapshot(), ...snap }, { trendFactors: {} });
  assert.deepStrictEqual([r0.pass, r0.reason], [true, null]);
  assert.deepStrictEqual(triple(r0, ARM_J), [true, false, false]);
  for (const tid of ['market_maker_regular_pit', 'steady_trend_climb', 'normal']) {
    const r = evalHolder(snap, pol(tid));
    assert.deepStrictEqual(triple(r, ARM_J), [true, false, false], tid);
  }
});
check('J7 ★hold 臂源锁（零 FA 新键）：快照 ticks 读取（非 trendFactors）；仅 HHR policy 激活；前端镜像 + 模板 ?v=476 + 版本 FP111 / PT195 + 触发层零改动', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  assert.ok(new RegExp(`${ARM_J}:\\s*'participation'`).test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(/experiment_signals\.js\?v=504/.test(html));
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP184';") && fp.includes('T350 高点站住臂'));
  assert.ok(fp.includes('function holderShrinkStats(snapshot)') && fp.includes('function armHighHoldHolderShrink(snapshot)'));
  assert.ok(fp.includes("const highHoldHolderShrink = evalArm('high_hold_holder_shrink', () => armHighHoldHolderShrink(snapshot));"));
  assert.ok(fp.includes('HIGH_HOLD_HOLDER_SHRINK_DUST_BNB, HIGH_HOLD_HOLDER_SHRINK_MIN_DELTA, HIGH_HOLD_HOLDER_SHRINK_MIN_GROWTH_PCT, holderShrinkStats, armHighHoldHolderShrink,'));
  assert.ok(fp.includes("high_hold_holder_shrink: ['high_hold_holder_shrink'],"));
  assert.ok(fp.includes("high_hold_holder_shrink: 'participation',"));
  assert.ok(fp.includes("'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_recent_block_rise', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'mm_holder_recent4_weak', 'mm_top2_bundle_hold_low', 'mm_machine_net_buy_heavy', 'mm_early_real_holders_thin', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'high_hold_anchor_whale_buy', 'mm_late_weak_rebound_pit', 'high_hold_net_buy_negative', 'mm_early_post_peak_liq_high', 'mm_early_micro_bundle_single', 'mm_reg_effective_buyers_thin', 'mm_early_block_liq_uniform', 'mm_early_first_block_share_high', 'high_hold_sybil_cluster_overhang', 'high_hold_block_liquidity_heavy', 'high_hold_burst_wave_sell_heavy', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip']);"));
  assert.ok(fp.includes('...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, holderTrendLoss,'));
  assert.ok(fp.includes("id: 'high_hold_holder_shrink', label: '参与结构·峰后持币人数净减少',"));
  assert.ok(!/trendFactors[^;\n]*holderShrinkStats/.test(fp));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT334';/.test(rsrc) && /PT192=2026-12-16 T350/.test(rsrc));
  assert.ok(rsrc.includes("'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'high_hold_anchor_whale_buy', 'high_hold_net_buy_negative', 'high_hold_sybil_cluster_overhang', 'high_hold_burst_wave_sell_heavy', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low'],"));
  assert.ok(!ENTRY.condition.includes('holdersNow') && !ENTRY.condition.includes('holdersAtHigh'));
  assert.deepStrictEqual(ENTRY.policy.factorCheckArmActivate[ENTRY.policy.factorCheckArmActivate.length - 7], ARM_J);
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(50))[0], 'mm_micro_bundle_streak');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(50))[0], 'mm_micro_bundle_streak');
});

console.log(`\n_test_high_hold_gate_arms: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
