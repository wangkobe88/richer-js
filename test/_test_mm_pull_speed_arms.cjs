#!/usr/bin/env node
'use strict';
// T313 续十八：做市买点帧门·两条点位形态臂（FP77）零 DB 零网络单测
//   mm_fast_block_pull「区块角度拉盘过快」= tradedBlkChg10Pct >= 50（最近 10 个有交易块的区间涨幅）
//   mm_pulse_leg「上涨腿一跳成形」= riseConcentrationPct >= 98（⚠键在短腿上的真实口径见 B8：=100 ⇔ 腿起点那一笔是该秒最后一笔，或一跳型腿；
//     落地时标签由「整条上涨腿一个 10 秒桶拉完」改为此名——T313 续十八 续，真 FA 探针）
// 2026-12-11 用户「我觉得整个策略整体没问题，说白了就是从区块角度（不是时间角度），拉盘速度过快的一批币，很容易高点接盘」
//   +「进行继续优化吧，从新数据看，瓶颈在哪里？如果基于因子过滤，可以怎么做呢」。臂来自 T313 续十五 因子过滤审计在
//   「已加 mm_pure_pair_share」基线上的瓶颈拆解：普通做市币是唯一在两个窗口都拖后腿的类型。
//   案源（F）：FlapTVM 0x2cafed1f8acbfa613cb44bd08e8b9f8db4cc7777（近 10 块 +124.46%，−0.1177 B）、黄洲
//   0xb9879278c4647f262b54ba2be6f7dc2d75707777（+111.55%，−0.0913 B）；（B）：TAAF 0x4a8113faaab88485853341463a01700f6d787777
//   （聚焦度 100，−0.0705 B）、7GACHA 0x3b0b97573cf1c2bf6300e3b86c4d2db7b2357777（100，−0.0841 B）、花木兰
//   0x92e9bc04c05f3b021325f9fd889d244526207777（100，−0.0427 B）。★金狗 68 里的代价：F 会拦掉 CZ效应
//   0x648da877ad02a001f8ec7a7025c082d008b27777（近 10 块 +68.88%，+0.4608 B）；B 在金狗只拦 2 回合（1 盈 1 亏，净 +0.03 B）。
//   ⚠同批否证的静态口径：「买点最新一笔 tick 是卖出」（anchorTickIsBuy==0）不是过滤臂（w2 做市币 18 回合收益率 +35.6%）——
//     首版审计按「时刻 ≤ 信号时刻的最后一笔」截止、把买点之后同秒的卖出算了进来才显示为亏（scripts/mm-gate-audit/asis.js）。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FA = require('../src/services/FourMemeFactorAggregator.js');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const GL = require('../src/trading-engine/core/gate-layer.js');
const R = require('../src/market-analysis/point-type-router.js');
const { buildFactorValuesForTimeSeries } = require('../src/trading-engine/core/FactorBuilder.js');

const ARM_F = 'mm_fast_block_pull', ARM_B = 'mm_pulse_leg';
const KEY_F = 'tradedBlkChg10Pct', KEY_B = 'riseConcentrationPct';
const MM_ID = 'market_maker_regular_pit';
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const noopLogger = { info() {}, warn() {}, error() {}, debug() {} };
function mkFA() {
  return new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, noopLogger);
}
const T0 = 1700000000000;
const W = (n) => '0x' + String(n).padStart(40, '0');
let seq = 0;
function tick(addr, k, price, ts, { type = 'buy', bnb = 0.1 } = {}) {
  return {
    token_address: addr, trade_type: type, trader_address: W(k + 1), sender_address: W(k + 1),
    price_bnb: price, bnb_amount: bnb, token_amount: bnb / price,
    block_number: 100 + k, log_index: 1, timestamp: ts, tx_hash: `0x${k}`, platform: 'fourmeme',
  };
}
/** 喂一组 [价格, 相对毫秒]（每笔一个块），返回 { fa, addr, 因子表 } */
function feed(points, asOf) {
  const fa = mkFA(); const addr = '0xc9300000000000000000000000000000000' + String(++seq).padStart(4, '0');
  fa.registerToken(addr, { createdAtMs: T0, totalSupply: 1e9, symbol: 'C', platform: 'fourmeme' });
  points.forEach(([price, dt], k) => fa.processTick(tick(addr, k, price, T0 + dt), { emitFactors: false }));
  return { fa, addr, f: fa.buildFactorMap(addr, T0 + asOf) };
}
/** 11 个块、每块较上一块涨 pct%：近 10 个有交易块的区间涨幅 = (1+pct)^10 − 1 */
const fast = (pct, n = 11) => Array.from({ length: n }, (_, k) => [1e-8 * Math.pow(1 + pct, k), k * 500]);
function cleanSnapshot() {
  return {
    ticks: 40, anchorTickCount: 40, ageSec: 25,
    totalVolumeBnb: 12, totalBuyBnb: 8, totalSellBnb: 4, uniqueWallets: 25,
    derived: {
      pvp: { reason: null, bigBuyers: 5, retailOnly: false },
      activity: { level: 'high', branch: 'high_alive' },
      tail: { reason: null, branch: 'ok' },
      famous: { reason: null, branch: 'none' },
      launch: { dom: 10 },
      win60: { buys: 20, sells: 5, buyBnb: 5, sellBnb: 1 },
      win30: { buys: 12, sells: 3, buyBnb: 3, sellBnb: 0.5 },
      win120: { buys: 30, sells: 8, buyBnb: 7, sellBnb: 1.5, tpm: 30 },
    },
  };
}
const triple = (r, id) => { const row = r.gates.find((g) => g.id === id); return [row.hit, row.activated, row.blocked]; };
const MM_POLICY = () => R.POINT_TYPES.find((t) => t.id === MM_ID).policy.factorCheckArmActivate;

console.log('A. 纯函数真值表 + 注册');
check('A1 版本=FP86 / 常量 50 与 98 / 注册：显式激活臂集中位、门码、类别=点位形态、门码总数 57', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
  assert.strictEqual(FP.MM_FAST_BLOCK_PULL_MIN_CHG_PCT, 50);
  assert.strictEqual(FP.MM_PULSE_LEG_MIN_CONC_PCT, 98);
  const tail = [...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(77));
  assert.deepStrictEqual(tail, ['mm_heavy_sell_pressure', 'mm_notorious_holder', 'mm_giant_buy_block', 'mm_double_giant_block', 'mm_big_buyer_dumping', 'prior_buyers_gone', 'mm_pure_pair_share', ARM_F, ARM_B, 'mm_burst_then_dry', 'mm_holder_stall', 'high_hold_peak_dry', 'high_hold_long_gap', 'mm_multi_wallet_bundle', 'high_hold_60s_band', 'mm_exact_roundtrip', 'mm_big_block_buy', 'high_hold_mean180_premium', 'mm_first_block_pump_fade', 'mm_famous_heavy', 'high_hold_machine_net_buy', 'mm_early_high_ath', 'mm_early_low_exact_sell', 'market_newborn_hot', 'high_hold_thin_roundtrip', 'high_hold_thin_turnover', 'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_recent_block_rise', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'mm_holder_recent4_weak', 'mm_top2_bundle_hold_low', 'mm_machine_net_buy_heavy', 'mm_early_real_holders_thin', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'high_hold_anchor_whale_buy', 'mm_late_weak_rebound_pit', 'high_hold_net_buy_negative', 'mm_early_post_peak_liq_high', 'mm_early_micro_bundle_single', 'mm_reg_effective_buyers_thin', 'mm_early_block_liq_uniform', 'mm_early_first_block_share_high', 'high_hold_sybil_cluster_overhang', 'high_hold_block_liquidity_heavy', 'high_hold_burst_wave_sell_heavy', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip']);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_F], [ARM_F]);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_B], [ARM_B]);
  assert.strictEqual(FP.factorGateCategory(ARM_F), 'entry');
  assert.strictEqual(FP.factorGateCategory(ARM_B), 'entry');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 88);
  const ids = Object.keys(FP.GATE_ARM_CODES);
  assert.deepStrictEqual(ids.slice(-(68)), ['prior_buyers_gone', 'mm_pure_pair_share', ARM_F, ARM_B, 'mm_burst_then_dry', 'mm_holder_stall', 'high_hold_peak_dry', 'high_hold_long_gap', 'mm_multi_wallet_bundle', 'high_hold_60s_band', 'mm_exact_roundtrip', 'mm_big_block_buy', 'high_hold_mean180_premium', 'mm_first_block_pump_fade', 'mm_famous_heavy', 'high_hold_machine_net_buy', 'mm_early_high_ath', 'mm_early_low_exact_sell', 'market_newborn_hot', 'high_hold_thin_roundtrip', 'high_hold_thin_turnover', 'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_recent_block_rise', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'mm_holder_recent4_weak', 'mm_top2_bundle_hold_low', 'mm_machine_net_buy_heavy', 'mm_early_real_holders_thin', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'high_hold_anchor_whale_buy', 'mm_late_weak_rebound_pit', 'high_hold_net_buy_negative', 'mm_early_post_peak_liq_high', 'mm_early_micro_bundle_single', 'mm_reg_effective_buyers_thin', 'mm_early_block_liq_uniform', 'mm_early_first_block_share_high', 'high_hold_sybil_cluster_overhang', 'high_hold_block_liquidity_heavy', 'high_hold_burst_wave_sell_heavy', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_reg_launch_bundle_cluster_dom', 'mm_reg_chase_5s_high'], '门码：本两条之后还有 FP80 与 FP81 与 T317 续七 两条高点站住臂 + T325 多钱包捆绑臂 + T317 续八 + T326');
  assert.strictEqual(ids[ids.length - (78)], 'mm_big_buyer_dumping');
});
check('A2 F 恰线边界：50 → 命中；49.99 → 不命中；124.46（FlapTVM）→ 命中；48.02（每块 +4%）→ 不命中', () => {
  assert.strictEqual(FP.armMmFastBlockPull({ [KEY_F]: 50 }).hit, true);
  assert.strictEqual(FP.armMmFastBlockPull({ [KEY_F]: 49.99 }).hit, false);
  assert.strictEqual(FP.armMmFastBlockPull({ [KEY_F]: 124.46 }).chg10Pct, 124.46);
  assert.strictEqual(FP.armMmFastBlockPull({ [KEY_F]: 124.46 }).hit, true);
  assert.strictEqual(FP.armMmFastBlockPull({ [KEY_F]: 48.02 }).hit, false);
});
check('A3 B 恰线边界：98 → 命中；97.99 → 不命中；100 → 命中；97.35（D33P）→ 不命中', () => {
  assert.strictEqual(FP.armMmPulseLeg({ [KEY_B]: 98 }).hit, true);
  assert.strictEqual(FP.armMmPulseLeg({ [KEY_B]: 97.99 }).hit, false);
  assert.strictEqual(FP.armMmPulseLeg({ [KEY_B]: 100 }).concPct, 100);
  assert.strictEqual(FP.armMmPulseLeg({ [KEY_B]: 100 }).hit, true);
  assert.strictEqual(FP.armMmPulseLeg({ [KEY_B]: 97.35 }).hit, false);
});
check('A4 缺证据 fail-open：null / undefined / NaN / 字符串 → 不命中、读数 null；0 与负数=有证据零值 → 读数保留、不命中', () => {
  for (const [arm, key, read] of [[FP.armMmFastBlockPull, KEY_F, 'chg10Pct'], [FP.armMmPulseLeg, KEY_B, 'concPct']]) {
    for (const tf of [null, undefined, {}, { [key]: null }, { [key]: NaN }, { [key]: '100' }, { [key]: Infinity }]) {
      const r = arm(tf);
      assert.strictEqual(r.hit, false, `${key}=${JSON.stringify(tf && tf[key])}`);
      assert.strictEqual(r[read], null);
    }
    assert.deepStrictEqual(arm({ [key]: 0 }), { hit: false, [read]: 0 });
    assert.deepStrictEqual(arm({ [key]: -9.27 }), { hit: false, [read]: -9.27 });
  }
});

console.log('B. FA 键（真实聚合器，逐 tick 喂）');
check('B1 tradedBlkChg10Pct：11 个块每块 +5% → 62.89 → 本臂命中；每块 +4% → 48.02 → 不命中', () => {
  const hit = feed(fast(0.05), 5500);
  assert.strictEqual(hit.f.tradedBlkCount, 11);
  assert.ok(Math.abs(hit.f[KEY_F] - 62.89) < 0.01, `实际 ${hit.f[KEY_F]}`);
  assert.strictEqual(FP.armMmFastBlockPull(hit.f).hit, true);
  const no = feed(fast(0.04), 5500);
  assert.ok(Math.abs(no.f[KEY_F] - 48.02) < 0.01, `实际 ${no.f[KEY_F]}`);
  assert.strictEqual(FP.armMmFastBlockPull(no.f).hit, false);
});
check('B2 ★不足 11 个有交易块（10 块每块 +5%、腿幅 55%）→ 键 null → 本臂不命中（fail-open：冷票 / 新票缺证据不拦）', () => {
  const r = feed(fast(0.05, 10), 5500);
  assert.strictEqual(r.f.tradedBlkCount, 10);
  assert.strictEqual(r.f[KEY_F], null);
  assert.ok(r.f.riseLegAmplPct > 50);
  assert.strictEqual(FP.armMmFastBlockPull(r.f).hit, false);
});
check('B3 ★块窗是「有交易的块」不是时间：同样 11 个块拉到 55 秒（每 5 秒一块）读数与 4.5 秒内一模一样=62.89', () => {
  const slow = feed(Array.from({ length: 11 }, (_, k) => [1e-8 * Math.pow(1.05, k), k * 5000]), 55000);
  assert.ok(Math.abs(slow.f[KEY_F] - 62.89) < 0.01, `实际 ${slow.f[KEY_F]}`);
  assert.strictEqual(FP.armMmFastBlockPull(slow.f).hit, true);
});
check('B4 riseConcentrationPct：单调整上涨 9 秒（一个 10 秒桶）→ 100 → 命中；上涨 30 秒（三个桶都在涨）→ 远小于 98 → 不命中', () => {
  const one = feed(Array.from({ length: 10 }, (_, k) => [1e-8 * Math.pow(1.1, k), k * 1000]), 9500);
  assert.strictEqual(one.f[KEY_B], 100);
  assert.strictEqual(FP.armMmPulseLeg(one.f).hit, true);
  const stair = feed(Array.from({ length: 31 }, (_, k) => [1e-8 * Math.pow(1.03, k), k * 1000]), 30500);
  assert.ok(stair.f[KEY_B] < 50, `实际 ${stair.f[KEY_B]}`);
  assert.strictEqual(FP.armMmPulseLeg(stair.f).hit, false);
});
check('B5 ★台阶式：先跌 20 秒再涨 20 秒（两个桶都在涨）→ 41.19 → 不命中（台阶票不拦）', () => {
  const pts = [];
  for (let k = 0; k <= 20; k++) pts.push([1e-8 * Math.pow(0.97, k), k * 1000]);
  for (let k = 21; k <= 40; k++) pts.push([1e-8 * Math.pow(0.97, 20) * Math.pow(1.05, k - 20), k * 1000]);
  const r = feed(pts, 40500);
  assert.ok(Math.abs(r.f[KEY_B] - 41.19) < 0.01, `实际 ${r.f[KEY_B]}`);
  assert.strictEqual(FP.armMmPulseLeg(r.f).hit, false);
});
check('B6 无上涨腿（单边下跌）→ riseConcentrationPct null → 不命中；腿涨幅不足 5% → null → 不命中', () => {
  const down = feed(Array.from({ length: 13 }, (_, k) => [1e-8 * Math.pow(0.97, k), k * 1000]), 12500);
  assert.strictEqual(down.f[KEY_B], null);
  assert.strictEqual(FP.armMmPulseLeg(down.f).hit, false);
  const flat = feed(Array.from({ length: 10 }, (_, k) => [1e-8 * Math.pow(1.003, k), k * 1000]), 9500);
  assert.strictEqual(flat.f[KEY_B], null);
  assert.strictEqual(FP.armMmPulseLeg(flat.f).hit, false);
});
check('B7 两键互不蕴含：F 命中时 B 可以不命中（长腿里的最后 10 块急拉），B 命中时 F 可以是 null（不足 11 块）', () => {
  // 长腿：先慢慢涨 20 秒 30 块（B 不命中），最后 10 块每块 +5%（F 命中）
  const pts = [];
  for (let k = 0; k <= 30; k++) pts.push([1e-8 * Math.pow(1.003, k), k * 1000]);
  for (let k = 31; k <= 41; k++) pts.push([1e-8 * Math.pow(1.003, 30) * Math.pow(1.05, k - 30), 31000 + (k - 30) * 500]);
  const r = feed(pts, 37000);
  assert.strictEqual(FP.armMmFastBlockPull(r.f).hit, true);
  assert.strictEqual(FP.armMmPulseLeg(r.f).hit, false, `实际 B=${r.f[KEY_B]}`);
  const onlyB = feed(Array.from({ length: 10 }, (_, k) => [1e-8 * Math.pow(1.1, k), k * 1000]), 9500);
  assert.strictEqual(onlyB.f[KEY_F], null);
  assert.strictEqual(FP.armMmPulseLeg(onlyB.f).hit, true);
});

check('B8 ★★口径锁：短腿上聚焦度到底量什么（整秒时间戳——腿不足 10 秒时只有首桶、桶基价=时刻 <= 腿起点时刻的最后一笔）', () => {
  // feed 的入参是 [价格, 相对毫秒]（⚠首版照探针写反了顺序，读数全错——被本用例自己的断言抓住）
  // 形状一：低点 T+3s 是该秒最后一笔，反弹首笔在下一秒（T+4s）——同一秒没人接盘、下一秒才拉 → 100 → 命中
  const a = feed([[1e-8, 0], [1e-8, 1000], [1e-8, 2000], [1e-8 * 0.97, 3000], [1e-8 * 1.05, 4000], [1e-8 * 1.13, 5000], [1e-8 * 1.22, 6000]], 6500);
  assert.strictEqual(a.f[KEY_B], 100);
  assert.strictEqual(FP.armMmPulseLeg(a.f).hit, true);
  // 形状二：价格路径一字不差，只是反弹首笔与低点落在同一秒（低点之后同一秒有人接盘）→ 62.82 → 不命中
  const b = feed([[1e-8, 0], [1e-8, 1000], [1e-8, 2000], [1e-8 * 0.97, 3000], [1e-8 * 1.05, 3000], [1e-8 * 1.13, 4000], [1e-8 * 1.22, 5000]], 6500);
  assert.strictEqual(a.f.riseLegAmplPct, b.f.riseLegAmplPct, '两条路径的腿幅相同');
  assert.ok(Math.abs(b.f[KEY_B] - 62.82) < 0.01, `实际 ${b.f[KEY_B]}`);
  assert.strictEqual(FP.armMmPulseLeg(b.f).hit, false);
  // 形状三：同秒只小反弹 +2%、大头在后面几秒 → 90.14 → 不命中
  const c = feed([[1e-8, 0], [1e-8, 1000], [1e-8, 2000], [1e-8 * 0.97, 3000], [1e-8 * 0.99, 3000], [1e-8 * 1.05, 4000], [1e-8 * 1.13, 5000], [1e-8 * 1.22, 6000]], 6500);
  assert.ok(Math.abs(c.f[KEY_B] - 90.14) < 0.01, `实际 ${c.f[KEY_B]}`);
  assert.strictEqual(FP.armMmPulseLeg(c.f).hit, false);
  // 形状四：从首笔起每秒两笔、每笔 +3% 的台阶腿（6 秒）→ 90.23 → 不命中（连续上涨的台阶腿本来就不被这条臂拦）
  const d = feed(Array.from({ length: 13 }, (_, k) => [1e-8 * Math.pow(1.03, k), Math.floor(k / 2) * 1000]), 6500);
  assert.ok(Math.abs(d.f[KEY_B] - 90.23) < 0.01, `实际 ${d.f[KEY_B]}`);
  assert.strictEqual(FP.armMmPulseLeg(d.f).hit, false);
  // 形状五：横盘 3 秒后一笔 +30%、随后横盘到买点——一跳型腿 → 100 → 命中
  const e = feed([[1e-8, 0], [1e-8, 1000], [1e-8, 2000], [1e-8, 3000], [1e-8 * 1.30, 3000], [1e-8 * 1.31, 4000], [1e-8 * 1.31, 5000], [1e-8 * 1.31, 6000]], 6500);
  assert.strictEqual(e.f[KEY_B], 100);
  assert.strictEqual(FP.armMmPulseLeg(e.f).hit, true);
});
console.log('C. 显式激活约束 + 与做市门臂联调');
const HIT = { [KEY_F]: 124.46, [KEY_B]: 100 };
check('C1 常规模式（无 armAllow）：只算展示 hit/activated/blocked = 真/假/假；加不加这两键，结论逐位不变', () => {
  const withKeys = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: HIT });
  assert.deepStrictEqual(triple(withKeys, ARM_F), [true, false, false]);
  assert.deepStrictEqual(triple(withKeys, ARM_B), [true, false, false]);
  assert.ok(!withKeys.arms.includes(ARM_F) && !withKeys.arms.includes(ARM_B));
  const noKeys = FP.evaluateFactorPreBuy(cleanSnapshot(), {});
  assert.deepStrictEqual([withKeys.pass, withKeys.reason, withKeys.arms], [noKeys.pass, noKeys.reason, noKeys.arms]);
});
check('C2 cheatOnly 不激活（显式激活臂不进常规臂链）', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armClass: 'cheat', trendFactors: HIT });
  assert.deepStrictEqual(triple(r, ARM_F), [true, false, false]);
  assert.deepStrictEqual(triple(r, ARM_B), [true, false, false]);
  assert.strictEqual(r.pass, true);
});
check('C3 armed 模式：只命中 F → 拒因=F；只命中 B → 拒因=B；都命中 → 领拒因=F（链序在 B 之前）；线下一档 → 放行', () => {
  const rF = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { [KEY_F]: 50 }, armAllow: [ARM_F, ARM_B] });
  assert.strictEqual(rF.pass, false); assert.strictEqual(rF.reason, ARM_F); assert.deepStrictEqual(rF.arms, [ARM_F]);
  assert.deepStrictEqual(triple(rF, ARM_F), [true, true, true]);
  assert.deepStrictEqual(triple(rF, ARM_B), [false, true, false]);
  const rB = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { [KEY_B]: 98 }, armAllow: [ARM_F, ARM_B] });
  assert.strictEqual(rB.pass, false); assert.strictEqual(rB.reason, ARM_B);
  const rBoth = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: HIT, armAllow: [ARM_F, ARM_B] });
  assert.strictEqual(rBoth.reason, ARM_F);
  assert.deepStrictEqual(triple(rBoth, ARM_B), [true, true, true], '链序在后的臂照样是有效拦截留痕');
  const rOk = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { [KEY_F]: 49.99, [KEY_B]: 97.99 }, armAllow: [ARM_F, ARM_B] });
  assert.strictEqual(rOk.pass, true);
  assert.deepStrictEqual([triple(rOk, ARM_F), triple(rOk, ARM_B)], [[false, true, false], [false, true, false]]);
});
check('C4 与做市其余九门同清单（T325 起十一条）：链序=卖压门 → 臭名门 → 巨大购买块 → 出货门 → 前期买家跑光 → 同块成对 → F → B → 短时突拉后流动性消减 → 持有人增长停滞 → 多钱包捆绑；差集可撤', () => {
  const allow = MM_POLICY();
  const all = FP.evaluateFactorPreBuy(cleanSnapshot(), {
    armAllow: allow,
    trendFactors: { ...HIT, blkNetBuyRatioPct: -20, currentVsLaunchPct: 150, notoriousWalletCircPct: 15, notoriousWalletSupplyPct: 10, maxBlockBuyBnb: 4, top2BlockBuyBnb: 3, postPeakLiqPct: 3, dumpingBuyerMaxBuyBnb: 2, dumpingBuyerLastSellSec: 1, bundle2WalletBnbSharePct: 95.45, holderTrendMedianUp: 0, bundle4WalletBuyerSharePct: 65, bundle4WalletPerWalletMedianBnb: 0.1, exactRoundTripSellSharePct: 60, crossWalletExactSellCount: 2, firstBlockRiseFromLaunchPct: 80, firstBlockBuyAmountSharePct: 40, famousBuySharePct: 12 },
  });
  assert.strictEqual(all.reason, 'mm_heavy_sell_pressure');
  assert.deepStrictEqual(all.arms, allow.filter((c) => c !== 'mm_thin_main_blocks' && c !== 'mm_tail_quiet' && c !== 'mm_low_block_liquidity' && c !== 'mm_micro_bundle_streak' && c !== 'mm_uniform_buy_amount' && c !== 'mm_dev_partial_sell' && c !== 'mm_holder_recent4_weak' && c !== 'mm_machine_net_buy_heavy' && c !== 'mm_reg_act15s_overheated' && c !== 'mm_reg_post_gap_buy_thin' && c !== 'mm_reg_effective_buyers_thin'));
  const fromC = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: allow, trendFactors: { ...HIT, bundle2WalletBnbSharePct: 95.45 } });
  assert.strictEqual(fromC.reason, 'mm_fast_block_pull', 'T384 停用同块成对占比臂后，链序前的激活臂里 F 领拒（臂代码仍在 allow 外只展示）');
  assert.deepStrictEqual([triple(fromC, ARM_F), triple(fromC, ARM_B)], [[true, true, true], [true, true, true]]);
  const onlyNew = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: allow, trendFactors: HIT });
  assert.strictEqual(onlyNew.reason, ARM_F);
  const ex = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: allow, armExempt: [ARM_F, ARM_B], trendFactors: HIT });
  assert.strictEqual(ex.pass, true);
  assert.deepStrictEqual([triple(ex, ARM_F), triple(ex, ARM_B)], [[true, false, false], [true, false, false]]);
});
check('C5 ★注册表真 policy 经决策核：普通做市币的激活清单 ≡ 十一条臂（本两条之后是四臂 + T325 多钱包捆绑臂）；resolveGateActivation 原样进 fpActiveArms', () => {
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
  assert.deepStrictEqual(MM_POLICY(), ['mm_heavy_sell_pressure', 'mm_notorious_holder', 'mm_giant_buy_block', 'mm_double_giant_block', 'mm_big_buyer_dumping', ARM_F, ARM_B, 'mm_burst_then_dry', 'mm_holder_stall', 'mm_multi_wallet_bundle', 'mm_exact_roundtrip', 'mm_big_block_buy', 'mm_first_block_pump_fade', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_reg_effective_buyers_thin', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_reg_launch_bundle_cluster_dom', 'mm_reg_chase_5s_high'], 'T384 停用 mm_pure_pair_share / mm_famous_heavy 两臂');  const act = GL.resolveGateActivation(R.POINT_TYPES.find((t) => t.id === MM_ID).policy);
  assert.strictEqual(act.fp, 'skip');
  assert.deepStrictEqual(act.fpActiveArms, MM_POLICY());
});
check('C6 ★激活面：普通做市币 + 早买待确认（T319 续二 policy 逐字抄普通做市币）；其余类型的信号上两键全命中也只展示', () => {
  for (const arm of [ARM_F, ARM_B]) {
    const on = R.POINT_TYPES.filter((t) => Array.isArray(t.policy && t.policy.factorCheckArmActivate) && t.policy.factorCheckArmActivate.includes(arm)).map((t) => t.id);
    assert.deepStrictEqual(on, arm === ARM_B ? [MM_ID] : [MM_ID, 'mm_early_confirm'], 'T341 续二 mm_pulse_leg 仅普通做市币激活；mm_fast_block_pull 仍两类型激活');
  }
  for (const id of ['steady_trend_climb', 'smart_money_trend_climb', 'suspected_weak_zhuang', 'unfired_low_activity', 'market_maker_rhythm_pit', 'famous_holder_cold_pit']) {
    const pol = R.POINT_TYPES.find((t) => t.id === id).policy;
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: pol.factorCheckArmActivate, armExempt: pol.factorCheckArmExempt, trendFactors: HIT });
    assert.deepStrictEqual([triple(r, ARM_F), triple(r, ARM_B)], [[true, false, false], [true, false, false]], id);
    // 加不加这两键，该类型的结论逐位不变（买侧零行为变化）
    const no = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: pol.factorCheckArmActivate, armExempt: pol.factorCheckArmExempt });
    assert.deepStrictEqual([r.pass, r.reason, r.arms], [no.pass, no.reason, no.arms], id);
  }
});
check('C7 ★否证留档：「买点最新一笔 tick 是卖出」不是臂——anchorTickIsBuy==0 不在任何显式激活臂 / 门码的判据里', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  for (const m of src.matchAll(/function (arm\w+)\(tf\) \{[\s\S]*?\n\}/g)) {
    const body = m[0];
    const hits = [...body.matchAll(/f\.(\w+)/g)].map((x) => x[1]);
    assert.ok(!hits.includes('anchorTickIsBuy'), `${m[1]} 读 anchorTickIsBuy`);
  }
});

console.log('D. 门行展示 / 探针 / 透传 / 镜像 / 接线');
check('D1 门行：F、B 在 mm_pure_pair_share 之后（FP80 起门行末位=做市·短时突拉后流动性消减臂、FP79 起倒数第二=持续上涨·参与密度低臂）；label / 值 / 判据线写明键与口径 / 类别=点位形态', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: HIT, armAllow: [ARM_F, ARM_B] });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - (75)], ARM_F);
  assert.strictEqual(ids[ids.length - (68)], ARM_B);
  assert.strictEqual(ids[ids.length - (76)], 'mm_pure_pair_share');
  assert.strictEqual(ids[ids.length - (73)], 'mm_burst_then_dry');
  assert.strictEqual(ids[ids.length - (72)], 'mm_holder_stall');
  assert.strictEqual(ids[ids.length - (69)], 'mm_multi_wallet_bundle');
  const rowF = r.gates.find((g) => g.id === ARM_F), rowB = r.gates.find((g) => g.id === ARM_B);
  assert.strictEqual(rowF.label, '点位形态·区块角度拉盘过快');
  assert.strictEqual(rowB.label, '点位形态·上涨腿一跳成形');
  assert.ok(rowF.value.includes('124.46'), rowF.value);
  assert.ok(rowB.value.includes('100'), rowB.value);
  assert.ok(rowF.line.includes('>=50%') && rowF.line.includes(KEY_F), rowF.line);
  assert.ok(rowB.line.includes('>=98%') && rowB.line.includes(KEY_B) && rowB.line.includes('该秒最后一笔'), rowB.line);
  assert.strictEqual(rowF.category, 'entry');
  assert.strictEqual(rowB.category, 'entry');
});
check('D2 键缺席时门行如实写「不足 11 个有交易块」/「无上涨腿 / 腿无涨幅」，不冒充有证据', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM_F, ARM_B] });
  assert.strictEqual(r.gates.find((g) => g.id === ARM_F).value, '近 10 个有交易块涨幅 —（不足 11 个有交易块）');
  assert.strictEqual(r.gates.find((g) => g.id === ARM_B).value, '腿内最大 10 秒桶涨幅占全腿 —（无上涨腿 / 腿无涨幅）');
  assert.deepStrictEqual([triple(r, ARM_F), triple(r, ARM_B)], [[false, true, false], [false, true, false]]);
});
check('D3 getFactorKeys 探针含两键 / FactorBuilder 透传 / ConditionEvaluator 可用于条件串（null 裸比较恒假）', () => {
  const { ConditionEvaluator } = require('../src/strategies/ConditionEvaluator.js');
  const keys = mkFA().getFactorKeys();
  assert.ok(keys.has(KEY_F) && keys.has(KEY_B));
  assert.strictEqual(buildFactorValuesForTimeSeries({ [KEY_F]: 62.89, [KEY_B]: 100 })[KEY_F], 62.89);
  assert.ok(buildFactorValuesForTimeSeries({})[KEY_F] == null);
  const ev = new ConditionEvaluator();
  for (const [cond, key, v] of [[`${KEY_F} >= 50`, KEY_F, 50], [`${KEY_B} >= 98`, KEY_B, 98]]) {
    assert.strictEqual(ev.validateCondition(cond, keys).valid, true);
    assert.strictEqual(ev.evaluate(cond, { [key]: v }), true);
    assert.strictEqual(ev.evaluate(cond, { [key]: null }), false);
  }
});
check('D4 信号页类别镜像对锁 + 模板版本号 + 接线源码锁（读 fire 因子表、不是门层快照）', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_fast_block_pull:\s*'entry'/.test(js));
  assert.ok(/mm_pulse_leg:\s*'entry'/.test(js));
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  // T316（e27abdda）把模板 ?v= 457 → 458 时漏同步本锁（存量失败）；镜像 JS 自 FP77 起未再变 → 期望值跟到 458
  assert.ok(/experiment_signals\.js\?v=504/.test(html), '镜像变了模板版本号必须跟着涨');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(src.includes('...mmBigBuyerDumpingCode, ...priorBuyersGoneCode, ...mmPurePairShareCode, ...mmFastBlockPullCode, ...mmPulseLegCode, ...mmBurstThenDryCode, ...mmHolderStallCode, ...highHoldPeakDryCode, ...highHoldLongGapCode, ...mmMultiWalletBundleCode, ...highHoldChg60BandCode, ...mmExactRoundtripCode, ...mmBigBlockBuyCode, ...highHoldMean180PremiumCode, ...mmFirstBlockPumpFadeCode, ...mmFamousHeavyCode, ...highHoldMachineNetBuyCode, ...mmEarlyHighAthCode, ...mmEarlyLowExactSellCode, ...marketNewbornHotCode, ...highHoldThinRoundtripCode, ...highHoldThinTurnoverCode, ...highHoldMa60DeepFallCode, ...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'), 'onlyHits 接线');
  assert.ok(src.includes('mmBigBuyerDumping, priorBuyersGone, mmPurePairShare, mmFastBlockPull, mmPulseLeg, mmBurstThenDry, mmHolderStall, highHoldPeakDry, highHoldLongGap, mmMultiWalletBundle, highHoldChg60Band, mmExactRoundtrip, mmBigBlockBuy, highHoldMean180Premium, mmFirstBlockPumpFade, mmFamousHeavy, highHoldMachineNetBuy, mmEarlyHighAth, mmEarlyLowExactSell, marketNewbornHot, highHoldThinRoundtrip, highHoldThinTurnover, highHoldMa60DeepFall, highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, holderTrendLoss'), 'buildFactorGates 接线');
  assert.ok(src.includes("const mmFastBlockPull = evalArm('mm_fast_block_pull', () => armMmFastBlockPull(opts.trendFactors || null));"), 'F 臂读 fire 因子表');
  assert.ok(src.includes("const mmPulseLeg = evalArm('mm_pulse_leg', () => armMmPulseLeg(opts.trendFactors || null));"), 'B 臂读 fire 因子表');
  assert.ok(src.includes("'mm_pure_pair_share', 'mm_fast_block_pull', 'mm_pulse_leg', 'mm_burst_then_dry', 'mm_holder_stall', 'high_hold_peak_dry', 'high_hold_long_gap', 'mm_multi_wallet_bundle', 'high_hold_60s_band', 'mm_exact_roundtrip', 'mm_big_block_buy', 'high_hold_mean180_premium', 'mm_first_block_pump_fade', 'mm_famous_heavy', 'high_hold_machine_net_buy', 'mm_early_high_ath', 'mm_early_low_exact_sell', 'market_newborn_hot', 'high_hold_thin_roundtrip', 'high_hold_thin_turnover', 'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_recent_block_rise', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'mm_holder_recent4_weak', 'mm_top2_bundle_hold_low', 'mm_machine_net_buy_heavy', 'mm_early_real_holders_thin', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'high_hold_anchor_whale_buy', 'mm_late_weak_rebound_pit', 'high_hold_net_buy_negative', 'mm_early_post_peak_liq_high', 'mm_early_micro_bundle_single', 'mm_reg_effective_buyers_thin', 'mm_early_block_liq_uniform', 'mm_early_first_block_share_high', 'high_hold_sybil_cluster_overhang', 'high_hold_block_liquidity_heavy', 'high_hold_burst_wave_sell_heavy', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip']);"), '显式激活臂集：本两条之后有 FP80 + FP81 + T317 续七两条高点站住臂 + T325 多钱包捆绑臂 + T326');
  const rsrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT334';.*T313 续十八.*mm_fast_block_pull.*mm_pulse_leg/.test(rsrc), '注册表版本行写明本两条臂');
  assert.ok(src.includes("const FACTOR_PREBUY_VERSION = 'FP184';") && src.includes('FP77=T313 续十八 做市买点帧门·两条点位形态臂'), '因子门版本行（FP78=T313 续二十一 续；FP77=本两条臂）');
  // FA 读点口径没动（块窗键 / 聚焦度键的计算一字未改：本臂只读）
  const faSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
  assert.ok(faSrc.includes('out.tradedBlkChg10Pct = chgOf(10);'));
  assert.ok(faSrc.includes('out.riseConcentrationPct = parseFloat((maxBucketRise / out.riseLegAmplPct * 100).toFixed(2));'));
});
check('D5 主包不变：两键不在任何策略腿条件串里（触发层不动——触发是触发、过滤是过滤）', () => {
  // 策略包在库里（T202 唯一来源）；这里锁的是源码里没有把两键写进任何 builder / 条件串常量
  const files = [];
  const walk = (d) => { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); if (fs.statSync(p).isDirectory()) walk(p); else if (/\.(js|cjs|mjs)$/.test(n)) files.push(p); } };
  walk(path.join(__dirname, '..', 'src', 'trading-engine'));
  for (const f of files) {
    const s = fs.readFileSync(f, 'utf8');
    for (const key of [KEY_F, KEY_B]) {
      // 允许出现的位置：趋势值门（展示）与既有 steady 腿 / 卖腿 / 上涨腿质量门的使用——不允许出现在做市腿 P26 的条件构造里
      if (s.includes(key)) assert.ok(!/P26|market_maker_regular_pit.*condition|buildMmRegular/.test(s.slice(Math.max(0, s.indexOf(key) - 400), s.indexOf(key) + 400)), `${f} 把 ${key} 写进了做市腿条件`);
    }
  }
});

console.log('E. 引擎级端到端（真 FA → fire 因子表 → 做市真 policy → 决策核）');
check('E1 11 块每块 +5% 的急拉（B1）→ 做市 policy 下被 F 拦（同时整条腿一个桶 → B 也命中，领拒因=F）', () => {
  const r = feed(fast(0.05), 5500);
  const dec = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { ...r.f, blockLiquidityMedBnb: 9, tailBuyBnb6s: 9, top2BlockBuyBnb: 2, buyAmountCoreRatio: 9 }, armAllow: MM_POLICY() });
  assert.strictEqual(dec.pass, false);
  assert.strictEqual(dec.reason, ARM_F);
  assert.deepStrictEqual([triple(dec, ARM_F), triple(dec, ARM_B)], [[true, true, true], [true, true, true]]);
  assert.deepStrictEqual(dec.arms, [ARM_F, ARM_B, 'mm_reg_effective_buyers_thin', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant'], '做市其余门（含 G1 新臂）命中情况');
});
check('E2 每块 +4%（48.02%，仍是一个桶）→ F 不命中、B 命中 → 被 B 拦', () => {
  const r = feed(fast(0.04), 5500);
  const dec = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { ...r.f, top2BlockBuyBnb: 2 }, armAllow: MM_POLICY() });
  assert.strictEqual(dec.pass, false);
  assert.strictEqual(dec.reason, ARM_B);
  assert.deepStrictEqual(triple(dec, ARM_F), [false, true, false]);
});
check('E3 先跌 20 秒再涨 20 秒的台阶票（每秒 +2%：近 10 块涨 21.9%、聚焦度 49.4）→ 两臂都不命中 → 放行', () => {
  const pts = [];
  for (let k = 0; k <= 20; k++) pts.push([1e-8 * Math.pow(0.97, k), k * 1000]);
  for (let k = 21; k <= 40; k++) pts.push([1e-8 * Math.pow(0.97, 20) * Math.pow(1.02, k - 20), k * 1000]);
  const r = feed(pts, 40500);
  assert.ok(r.f[KEY_F] < 50, `近 10 块 ${r.f[KEY_F]}`);
  assert.ok(r.f[KEY_B] < 98, `聚焦度 ${r.f[KEY_B]}`);
  const dec = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { ...r.f, blockLiquidityMedBnb: 9, tailBuyBnb6s: 9, top2BlockBuyBnb: 2, buyAmountCoreRatio: 9 }, armAllow: MM_POLICY() });
  assert.strictEqual(dec.pass, true);
  assert.deepStrictEqual([triple(dec, ARM_F), triple(dec, ARM_B)], [[false, true, false], [false, true, false]]);
});
check('E4 ★案源帧回归：FlapTVM / TAAF / CZ效应 / HORNETS 的 fire 因子表读数（引擎落库值转写）→ 判定与对拍一致', () => {
  const frames = [
    { sym: 'FlapTVM', tf: { [KEY_F]: 124.46, [KEY_B]: 100 }, f: true, b: true },
    { sym: '黄洲', tf: { [KEY_F]: 111.55, [KEY_B]: 100 }, f: true, b: true },
    { sym: 'TAAF', tf: { [KEY_F]: 79.32, [KEY_B]: 100 }, f: true, b: true },
    { sym: '7GACHA', tf: { [KEY_F]: 69.95 }, f: true, b: false }, // 无上涨腿：B 读数 null（键缺席）
    { sym: 'HORNETS（金狗里 B 拦掉的那 1 回合）', tf: { [KEY_B]: 100 }, f: false, b: true }, // 不足 11 块：F 读数 null
    { sym: 'CZ效应（金狗 68 的代价）', tf: { [KEY_F]: 68.88, [KEY_B]: 51.73 }, f: true, b: false },
    { sym: '羊墩墩', tf: { [KEY_F]: 72.11, [KEY_B]: 100 }, f: true, b: true },
    { sym: 'Ollie（金狗大赢家，两臂都放）', tf: { [KEY_F]: null, [KEY_B]: null }, f: false, b: false }, // 不足 11 块、腿幅 7.05% 时聚焦度 undefined → 两臂都不命中
    { sym: '龙井', tf: { [KEY_F]: null, [KEY_B]: 96.44 }, f: false, b: false },
    { sym: '币安先生', tf: { [KEY_F]: 40.25, [KEY_B]: 73.71 }, f: false, b: false },
  ];
  for (const x of frames) {
    const dec = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: x.tf, armAllow: [ARM_F, ARM_B] });
    assert.deepStrictEqual([FP.armMmFastBlockPull(x.tf).hit, FP.armMmPulseLeg(x.tf).hit], [x.f, x.b], x.sym);
    assert.strictEqual(dec.pass, !(x.f || x.b), x.sym);
    if (x.f || x.b) assert.strictEqual(dec.reason, x.f ? ARM_F : ARM_B, x.sym);
  }
});

console.log(`_test_mm_pull_speed_arms: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
