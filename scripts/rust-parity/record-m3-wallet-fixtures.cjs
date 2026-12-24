#!/usr/bin/env node
'use strict';
/**
 * M3 wallet-profile-scoring JS oracle fixtures recorder (zero DB / zero network).
 *
 * 用法：
 *   node scripts/rust-parity/record-m3-wallet-fixtures.cjs [--out <file>] [--check] [--self-check] [--pure-only]
 * 输出：rust/fixtures/analysis/wallet-profile-scoring.json（spec r2 §11 #1-#19）
 *
 * 期望值全部来自真实 JS 执行（pure ops → 真实 services；CLI → 子进程沙箱 fake fs/DB/Clock）。
 * 编码沿用 scripts/rust-parity/core-fixture-codec.cjs。
 */
process.env.TZ = 'UTC';

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const H = require('./m3-wallet-harness.cjs');
const { encode, decode, validateEncoded, sha256Hex } = H;

const GENERATED_BY = 'scripts/rust-parity/record-m3-wallet-fixtures.cjs';
const BASELINE_COMMIT = H.BASELINE_COMMIT;
const SPEC_REL = H.SPEC_REL;
const DEFAULT_OUT = path.join(ROOT, 'rust', 'fixtures', 'analysis', 'wallet-profile-scoring.json');
const SOURCE_FILES = [
  'src/services/wallet-profile-builder.js',
  'src/services/wallet-scorer.js',
  'src/services/low-level-bad-action.js',
  'src/services/tiny-level-bad-action.js',
  'src/services/good-action.js',
  'src/market-analysis/tpa-gate.js',
  'src/market-analysis/tpa-conviction.js',
  'src/services/FourMemeFactorAggregator.js',
  'scripts/build-wallet-profiles.cjs',
  'scripts/wallet-profiles/lib/data-fetcher.js',
  'scripts/wallet-profiles/lib/tick-data-cache.js',
  'scripts/shared/wallet-category.js',
  'scripts/daily-model-update/lib/parse.js',
];

const T0 = 1758500000000;
function tk(tok, bt, side, bnb, price = 0, block = 1) {
  return { token_address: tok, trade_type: side, bnb_amount: bnb, price_usd: price, block_time: bt, block_number: block };
}
function tp(cat, opts = {}) {
  return Object.assign({ category: cat, firstTickTime: T0, flashCrashPeriod: null, violentCrashBlocks: [] }, opts);
}
function tpMap(entries) {
  return new Map(entries);
}

// ───────────── fixture / op 收集 ─────────────
function mkFixture(id, description, sourceTest, notes) {
  return { id, description, sourceTest, notes: notes || null, ops: [], expect: {} };
}
async function addOp(fx, op, expectId, input) {
  const encInput = encode(input === undefined ? {} : input);
  validateEncoded(encInput);
  fx.ops.push({ op, expectId, input: encInput });
  let got;
  try {
    got = await H.executeOp(op, decode(encInput));
  } catch (e) {
    got = e instanceof Error ? e : new Error(String(e));
  }
  const encGot = encode(got);
  validateEncoded(encGot);
  fx.expect[expectId] = encGot;
}

// ───────────── 1. wallet-profile-builder-basic ─────────────
async function fxBuilderBasic() {
  const fx = mkFixture('wallet-profile-builder-basic-001',
    'buildProfileFromTicks 基础：空/桶/FIFO/AVG 聚合/opts 覆盖/强制转换/minIgnoreNull/amountBucket',
    'spec §3.2-3.3 / §8 Q1');
  const empty = tpMap([]);
  await addOp(fx, 'wallet.buildProfile', 'basic_empty', { ticks: [], tokenProfiles: empty, opts: { asOfMs: null } });
  // per-token bucket example
  const bucketTicks = [
    tk('TOK_A', T0, 'buy', 0.0001),
    tk('TOK_A', T0 + 1000, 'buy', 0.5),
    tk('TOK_A', T0 + 9000, 'sell', 1.5),
    tk('TOK_B', T0 + 2000, 'buy', 0.05),
  ];
  await addOp(fx, 'wallet.buildProfile', 'basic_per_token_buckets', { ticks: bucketTicks, tokenProfiles: empty, opts: { asOfMs: null } });
  // FIFO tie
  const tieTicks = [
    tk('A', T0 + 1000, 'sell', 0.5), tk('A', T0, 'buy', 0.5),
    tk('B', T0, 'buy', 0.5), tk('B', T0, 'sell', 0.5),
  ];
  await addOp(fx, 'wallet.buildProfile', 'basic_fifo_tie', { ticks: tieTicks, tokenProfiles: empty, opts: { asOfMs: null } });
  // even holds [10,30]
  const evenTicks = [
    tk('A', T0, 'buy', 0.5), tk('A', T0 + 10000, 'sell', 0.5),
    tk('A', T0 + 20000, 'buy', 0.5), tk('A', T0 + 50000, 'sell', 0.5),
  ];
  await addOp(fx, 'wallet.buildProfile', 'basic_fifo_even_median', { ticks: evenTicks, tokenProfiles: empty, opts: { asOfMs: null } });
  // sell before buy / unclosed
  const sellFirstTicks = [
    tk('A', T0, 'sell', 0.5), tk('A', T0 + 10000, 'buy', 0.5),
  ];
  await addOp(fx, 'wallet.buildProfile', 'basic_sell_before_buy', { ticks: sellFirstTicks, tokenProfiles: empty, opts: { asOfMs: null } });
  // hold threshold 0.4
  const thrTicks = [tk('A', T0, 'buy', 0.3), tk('A', T0 + 5000, 'sell', 0.3)];
  await addOp(fx, 'wallet.buildProfile', 'basic_hold_threshold_04', { ticks: thrTicks, tokenProfiles: empty, opts: { asOfMs: null } });
  // AVG 6-tick example
  const avgTicks = [
    tk('A', T0, 'buy', 0.1), tk('A', T0 + 4999, 'buy', 0.1), tk('A', T0 + 9999, 'buy', 0.1),
    tk('A', T0 + 14999, 'buy', 0.1), tk('A', T0 + 14999, 'sell', 0.1), tk('A', T0 + 14999, 'buy', 0.1),
  ];
  await addOp(fx, 'wallet.buildProfile', 'basic_avg_agg_6tick', { ticks: avgTicks, tokenProfiles: empty, opts: { asOfMs: null } });
  const gap4999 = [tk('A', T0, 'buy', 0.1), tk('A', T0 + 4999, 'buy', 0.1)];
  const gap5000 = [tk('A', T0, 'buy', 0.1), tk('A', T0 + 5000, 'buy', 0.1)];
  const crossTok = [tk('A', T0, 'buy', 0.1), tk('B', T0 + 1000, 'buy', 0.1)];
  await addOp(fx, 'wallet.buildProfile', 'basic_avg_gap_4999', { ticks: gap4999, tokenProfiles: empty, opts: { asOfMs: null } });
  await addOp(fx, 'wallet.buildProfile', 'basic_avg_gap_5000', { ticks: gap5000, tokenProfiles: empty, opts: { asOfMs: null } });
  await addOp(fx, 'wallet.buildProfile', 'basic_avg_cross_token', { ticks: crossTok, tokenProfiles: empty, opts: { asOfMs: null } });
  // opts overrides
  const optTicks = [tk('A', T0, 'buy', 0), tk('A', T0 + 1000, 'buy', 0.5), tk('A', T0 + 2000, 'sell', 0.2)];
  await addOp(fx, 'wallet.buildProfile', 'basic_opts_zero', {
    ticks: optTicks, tokenProfiles: empty, opts: { largeTradeBnb: 0, effectiveTradeBnb: 0, recentMs: 0, asOfMs: 0 },
  });
  // coercion 6 tick list
  const coerceTicks = [
    tk('A', T0, 'buy', '0.5'), tk('A', T0 + 1, 'buy', null), tk('A', T0 + 2, 'sell', undefined),
    tk('A', T0 + 3, 'other', 2), tk('A', T0 + 4, 'buy', -0), tk('A', T0 + 5, 'buy', NaN),
  ];
  await addOp(fx, 'wallet.buildProfile', 'basic_coercions', { ticks: coerceTicks, tokenProfiles: null, opts: { asOfMs: null } });
  // amountBucket boundaries + special
  for (const [name, v] of [
    ['dust_below', 0.0003], ['tiny_at', 0.0004], ['tiny_below', 0.019], ['small_at', 0.02],
    ['small_below', 0.199], ['medium_at', 0.2], ['medium_below', 0.799], ['big_at', 0.8],
    ['nan', NaN], ['inf', Infinity], ['neg_inf', -Infinity], ['neg_zero', -0], ['zero', 0],
  ]) {
    await addOp(fx, 'wallet.amountBucket', `amount_bucket_${name}`, { value: v });
  }
  // minIgnoreNull
  await addOp(fx, 'wallet.minIgnoreNull', 'min_ignore_all_null', { vals: [null, undefined] });
  await addOp(fx, 'wallet.minIgnoreNull', 'min_ignore_basic', { vals: [null, 5, 3, undefined, 4] });
  await addOp(fx, 'wallet.minIgnoreNull', 'min_ignore_nan_sticky', { vals: [NaN, T0] });
  await addOp(fx, 'wallet.minIgnoreNull', 'min_ignore_nan_later', { vals: [T0, NaN, T0 + 1] });
  await addOp(fx, 'wallet.minIgnoreNull', 'min_ignore_strings', { vals: ['10', '9'] });
  await addOp(fx, 'wallet.minIgnoreNull', 'min_ignore_composite_array', { vals: ['2', [1, 2]] });
  await addOp(fx, 'wallet.minIgnoreNull', 'min_ignore_composite_obj', { vals: [{ a: 1 }, '2'] });
  return fx;
}

// ───────────── 2. wallet-profile-builder-bad-action ─────────────
async function fxBuilderBadAction() {
  const fx = mkFixture('wallet-profile-builder-bad-action-001',
    'buildProfileFromTicks bad_buy/bad_sell/Tier2/中性类/firstTickTime/asOf 窗口',
    'spec §3.3.6 / §8 Q2 / _test_wallet_profile_builder 3-7');
  const PEAK = T0 + 100000, FLOOR = T0 + 200000;
  const wprof = tp('wash', { firstTickTime: T0, flashCrashPeriod: { peakTime: PEAK, floorTime: FLOOR }, violentCrashBlocks: [555] });
  const nprof = tp('high_mcap_wash', { firstTickTime: T0, flashCrashPeriod: { peakTime: PEAK, floorTime: FLOOR }, violentCrashBlocks: [555] });
  const gprof = tp('quality', { firstTickTime: T0, flashCrashPeriod: { peakTime: PEAK, floorTime: FLOOR }, violentCrashBlocks: [555] });
  const maps = tpMap([['W', wprof], ['N', nprof], ['G', gprof]]);
  const q2ticks = [
    tk('W', T0, 'buy', 0.1), tk('W', T0 - 1, 'buy', 0.5), tk('W', T0 + 60000, 'buy', 0.5),
    tk('W', PEAK, 'sell', 0.02), tk('W', FLOOR, 'sell', 0.02),
    tk('W', PEAK - 1, 'sell', 0.6, 0, 555), tk('W', PEAK + 10, 'sell', 1.999, 0, 555),
    tk('W', PEAK + 10, 'sell', 2.0, 0, 555), tk('W', PEAK + 10, 'sell', 0.6, 0, '555'),
    tk('N', T0, 'buy', 5), tk('N', PEAK, 'sell', 5),
    tk('G', T0, 'buy', 5), tk('G', PEAK, 'sell', 5),
  ];
  // 24h bool requires asOfMs: T0+200000: recentSince=T0+200000-86400000 << all
  await addOp(fx, 'wallet.buildProfile', 'bad_action_q2_full', { ticks: q2ticks, tokenProfiles: maps, opts: { asOfMs: PEAK + 10 } });
  await addOp(fx, 'wallet.buildProfile', 'bad_action_offline_24h_false', { ticks: q2ticks, tokenProfiles: maps, opts: { asOfMs: null } });
  // age boundaries: age 0/59999/60000/-1; bnb 0.099/0.1
  const ageTicks = [
    tk('W', T0, 'buy', 0.1), tk('W', T0 + 59999, 'buy', 0.1), tk('W', T0 + 60000, 'buy', 0.1),
    tk('W', T0 - 1, 'buy', 0.1), tk('W', T0 + 10, 'buy', 0.099), tk('W', T0 + 11, 'buy', 0.1),
  ];
  await addOp(fx, 'wallet.buildProfile', 'bad_action_age_bnb_boundaries', { ticks: ageTicks, tokenProfiles: maps, opts: { asOfMs: null } });
  // bad_sell boundaries bt peak/floor/peak-1/floor+1; bnb 0.019/0.02
  const sellTicks = [
    tk('W', PEAK, 'sell', 0.02), tk('W', FLOOR, 'sell', 0.02),
    tk('W', PEAK - 1, 'sell', 0.02), tk('W', FLOOR + 1, 'sell', 0.02),
    tk('W', PEAK + 1, 'sell', 0.019), tk('W', PEAK + 2, 'sell', 0.02),
  ];
  await addOp(fx, 'wallet.buildProfile', 'bad_action_sell_boundaries', { ticks: sellTicks, tokenProfiles: maps, opts: { asOfMs: null } });
  // tier2 boundaries 0.6/1.999/2.0/0.5, outside period, string block, null block
  const tierTicks = [
    tk('W', PEAK - 1, 'sell', 0.6, 0, 555), tk('W', PEAK + 1, 'sell', 1.999, 0, 555),
    tk('W', PEAK + 2, 'sell', 2.0, 0, 555), tk('W', PEAK + 3, 'sell', 0.5, 0, 555),
    tk('W', PEAK + 4, 'sell', 0.6, 0, null), tk('W', PEAK + 5, 'sell', 0.6, 0, '555'),
    tk('W', PEAK + 6, 'sell', 0.6, 0, 0),
  ];
  const maps0 = tpMap([['W', tp('wash', { firstTickTime: T0, flashCrashPeriod: { peakTime: PEAK, floorTime: FLOOR }, violentCrashBlocks: [0] })]]);
  await addOp(fx, 'wallet.buildProfile', 'bad_action_tier2_boundaries', { ticks: tierTicks, tokenProfiles: maps0, opts: { asOfMs: null } });
  // no flashCrashPeriod but violentCrashBlocks -> tier2 0
  const noFcp = tpMap([['W', tp('wash', { firstTickTime: T0, flashCrashPeriod: null, violentCrashBlocks: [555] })]]);
  await addOp(fx, 'wallet.buildProfile', 'bad_action_tier2_no_fcp', { ticks: tierTicks, tokenProfiles: noFcp, opts: { asOfMs: null } });
  // non-wash quality -> tier2 0
  const qualMap = tpMap([['W', tp('quality', { firstTickTime: T0, flashCrashPeriod: { peakTime: PEAK, floorTime: FLOOR }, violentCrashBlocks: [555] })]]);
  await addOp(fx, 'wallet.buildProfile', 'bad_action_tier2_non_wash', { ticks: tierTicks, tokenProfiles: qualMap, opts: { asOfMs: null } });
  // firstTickTime 0 / NaN / ISO string / missing
  for (const [name, ft] of [['zero', 0], ['nan', NaN], ['iso', '2025-09-22T00:00:00.000Z'], ['zero_str', '0']]) {
    const m = tpMap([['W', tp('wash', { firstTickTime: ft })]]);
    await addOp(fx, 'wallet.buildProfile', `bad_action_first_tick_${name}`, { ticks: [tk('W', T0, 'buy', 0.5)], tokenProfiles: m, opts: { asOfMs: null } });
  }
  // plain object tokenProfiles -> empty Map for builder
  const plainObj = { W: wprof };
  await addOp(fx, 'wallet.buildProfile', 'bad_action_plain_object_profiles', { ticks: q2ticks.slice(0, 3), tokenProfiles: plainObj, opts: { asOfMs: null } });
  // 24h window edges: recentMs=0, tick before/after recentSince
  const winTicks = [tk('W', T0, 'buy', 0.1), tk('W', T0 + 1000, 'buy', 0.1)];
  const wm = tpMap([['W', tp('wash', { firstTickTime: T0 })]]);
  await addOp(fx, 'wallet.buildProfile', 'bad_action_24h_recent0_hit', { ticks: winTicks, tokenProfiles: wm, opts: { asOfMs: T0, recentMs: 0 } });
  await addOp(fx, 'wallet.buildProfile', 'bad_action_24h_recent0_miss', { ticks: winTicks, tokenProfiles: wm, opts: { asOfMs: T0 + 1001, recentMs: 0 } });
  await addOp(fx, 'wallet.buildProfile', 'bad_action_24h_asof0', { ticks: winTicks, tokenProfiles: wm, opts: { asOfMs: 0, recentMs: 1000 } });
  return fx;
}

// ───────────── 3. wallet-profile-builder-merge ─────────────
async function fxBuilderMerge() {
  const fx = mkFixture('wallet-profile-builder-merge-001',
    'mergeOfflineProfile：哨兵/空/缺字段 undefined/累加/offline 独占/firstSeen/badAction/比率重算/字符串拼接',
    'spec §3.4-3.5 / §8 Q3 / Q5 / _test_wallet_profile_builder 10');
  await addOp(fx, 'wallet.mergeOfflineProfile', 'merge_both_empty', { offline: {}, inc: {} });
  await addOp(fx, 'wallet.mergeOfflineProfile', 'merge_missing_both', {});
  await addOp(fx, 'wallet.mergeOfflineProfile', 'merge_null_both', { offline: null, inc: null });
  await addOp(fx, 'wallet.mergeOfflineProfile', 'merge_sentinel_stale', { offline: { tickCount: 1 }, inc: {} });
  await addOp(fx, 'wallet.mergeOfflineProfile', 'merge_sentinel_string_tick', { offline: { tickCount: '5' }, inc: {} });
  await addOp(fx, 'wallet.mergeOfflineProfile', 'merge_no_sentinel_zero', { offline: { tickCount: 0 }, inc: {} });
  const off = {
    rawTotal: 2, tokenCount: 2, effectiveTokenCount: 40, tickCount: 10, totalBnb: 10, aggregatedTradeCount: 5,
    buyCount: 6, sellCount: 4, largeTradeCount: 2, effectiveTradeCount: 8, buckets: { total: 2, dust: 1, tiny: 0, small: 1, medium: 0, big: 0 },
    dustRatio: 0.5, lowRatio: 0.5, lowTinyRatio: 0.5, avgHoldSeconds: 30, medianHoldSeconds: 20, firstSeenMs: T0 + 500,
    badAction: false, badCount14d: 2, badBuyCount: 1, badSellCount: 1, earlyLargeBuyCount: 3, crashLargeSellCount: 2,
    badBuyRatio: 0.33, badSellRatio: 0.5, badRatio: 0.2, tier2CrashBlockSellCount: 1, tier2Ratio: 0.125,
  };
  const inc = {
    tickCount: 3, totalBnb: 2.5, aggregatedTradeCount: 2, buyCount: 2, sellCount: 1, largeTradeCount: 1,
    effectiveTradeCount: 2, badCount14d: 1, earlyLargeBuyCount: 1, crashLargeSellCount: 1, badBuyCount: 1,
    badSellCount: 0, tier2CrashBlockSellCount: 2, badAction: true, firstSeenMs: T0,
  };
  await addOp(fx, 'wallet.mergeOfflineProfile', 'merge_full', { offline: off, inc });
  await addOp(fx, 'wallet.mergeOfflineProfile', 'merge_tier2_missing_degrade', {
    offline: Object.assign({}, off, { tier2CrashBlockSellCount: null }),
    inc,
  });
  await addOp(fx, 'wallet.mergeOfflineProfile', 'merge_firstseen_nan_sticky', {
    offline: { firstSeenMs: NaN }, inc: { firstSeenMs: T0 },
  });
  await addOp(fx, 'wallet.mergeOfflineProfile', 'merge_firstseen_first_null', {
    offline: { firstSeenMs: null }, inc: { firstSeenMs: T0 },
  });
  await addOp(fx, 'wallet.mergeOfflineProfile', 'merge_firstseen_strings', {
    offline: { firstSeenMs: '10' }, inc: { firstSeenMs: '9' },
  });
  await addOp(fx, 'wallet.mergeOfflineProfile', 'merge_bad_action_or', {
    offline: { badAction: 0 }, inc: { badAction: 'yes' },
  });
  await addOp(fx, 'wallet.mergeOfflineProfile', 'merge_string_concat', {
    offline: { tickCount: 1, totalBnb: '2', aggregatedTradeCount: 1, buyCount: 1, badAction: false },
    inc: { tickCount: 1, totalBnb: '3', aggregatedTradeCount: 1 },
  });
  await addOp(fx, 'wallet.mergeOfflineProfile', 'merge_ratio_recompute', {
    offline: { badBuyCount: 2, earlyLargeBuyCount: 4, badSellCount: 0, crashLargeSellCount: 0, badCount14d: 9, largeTradeCount: 10, effectiveTradeCount: 0, tier2CrashBlockSellCount: 0, badBuyRatio: 0.99, badSellRatio: 0.99, badRatio: 0.99 },
    inc: { badBuyCount: 1, earlyLargeBuyCount: 1, badSellCount: 1, crashLargeSellCount: 1, badCount14d: 1, largeTradeCount: 1, effectiveTradeCount: 2, tier2CrashBlockSellCount: 1 },
  });
  // DIV-M3-WALLET-001 (jsOnly): frozen/primitive TypeError + input mutation side effect
  await addOp(fx, 'wallet.mergeOfflineFrozen', 'merge_frozen_jsOnly', { offline: { tickCount: 0 }, inc: {} });
  await addOp(fx, 'wallet.mergeOfflinePrimitive', 'merge_primitive_offline_jsOnly', { offline: 'x', inc: {} });
  await addOp(fx, 'wallet.mergeOfflineMutation', 'merge_input_mutation_jsOnly', { offline: { tickCount: 0 }, inc: {} });
  return fx;
}

// ───────────── 4. wallet-profile-builder-edges ─────────────
async function fxBuilderEdges() {
  const fx = mkFixture('wallet-profile-builder-edges-001',
    'builder 边界：block_time 形状/非法/TimeClip/NaN/Inf/-0、非 buy/sell、null 行/opts throw、normalize/pack 边缘',
    'spec §3.5 / §5 Q5 / §8 Q5 / §2.5');
  const empty = tpMap([]);
  const times = [
    ['number_ms', 1758500000001], ['fraction', 1.9], ['frac_neg05', -0.5], ['iso', '2025-09-22T00:00:00.000Z'],
    ['iso_offset', '2025-09-22T08:00:00.000+08:00'], ['iso_no_tz', '2025-09-22T00:00:00.000'],
    ['null', null], ['undefined', undefined], ['numeric_str', '1758500000001'], ['bad', 'bad'],
    ['bool', true], ['nan', NaN], ['inf', Infinity], ['neg_zero', -0],
  ];
  for (const [name, bt] of times) {
    await addOp(fx, 'wallet.buildProfile', `edges_block_time_${name}`, {
      ticks: [tk('A', bt, 'buy', 0.1)], tokenProfiles: empty, opts: { asOfMs: null },
    });
  }
  // first row undefined then valid -> NaN sticky
  await addOp(fx, 'wallet.buildProfile', 'edges_first_undefined_sticky', {
    ticks: [tk('A', undefined, 'buy', 0.1), tk('A', T0, 'buy', 0.1)], tokenProfiles: empty, opts: { asOfMs: null },
  });
  // first null -> 0, later positive not smaller
  await addOp(fx, 'wallet.buildProfile', 'edges_first_null_zero', {
    ticks: [tk('A', null, 'buy', 0.1), tk('A', T0, 'buy', 0.1)], tokenProfiles: empty, opts: { asOfMs: null },
  });
  // all invalid times with buy/sell -> avg/med NaN
  await addOp(fx, 'wallet.buildProfile', 'edges_all_bad_times', {
    ticks: [tk('A', 'bad', 'buy', 0.5), tk('A', 'bad', 'sell', 0.5)], tokenProfiles: empty, opts: { asOfMs: null },
  });
  // non buy/sell row
  await addOp(fx, 'wallet.buildProfile', 'edges_other_trade_type', {
    ticks: [tk('A', T0, 'other', 2)], tokenProfiles: empty, opts: { asOfMs: null },
  });
  // ticks contains null -> TypeError
  await addOp(fx, 'wallet.buildProfile', 'edges_null_tick_throw', { ticks: [null], tokenProfiles: empty, opts: { asOfMs: null } });
  await addOp(fx, 'wallet.buildProfile', 'edges_undefined_tick_throw', { ticks: [undefined], tokenProfiles: empty, opts: { asOfMs: null } });
  await addOp(fx, 'wallet.buildProfile', 'edges_ticks_number_throw', { ticks: 5, tokenProfiles: empty, opts: { asOfMs: null } });
  await addOp(fx, 'wallet.buildProfile', 'edges_opts_null_throw', { ticks: [], tokenProfiles: empty, opts: null });
  // normalizeTokenProfile false/0/null/undefined
  await addOp(fx, 'wallet.normalizeTokenProfile', 'edges_normalize_false', { r: false });
  await addOp(fx, 'wallet.normalizeTokenProfile', 'edges_normalize_zero', { r: 0 });
  await addOp(fx, 'wallet.normalizeTokenProfile', 'edges_normalize_null', { r: null });
  await addOp(fx, 'wallet.normalizeTokenProfile', 'edges_normalize_empty', { r: {} });
  // _packProfile(built, null) throw
  await addOp(fx, 'wallet.packProfile', 'edges_pack_runtime_null_throw', { built: {}, runtime: null });
  await addOp(fx, 'wallet.packProfile', 'edges_pack_empty', { built: {} });
  await addOp(fx, 'wallet.packProfile', 'edges_pack_highfreq_199', { built: { tokenCount: 199, buckets: { total: 199 } } });
  await addOp(fx, 'wallet.packProfile', 'edges_pack_highfreq_200', { built: { tokenCount: 200, buckets: { total: 200 } } });
  // QA N1: _packProfile(null/undefined built) throws reading 'tokenCount'
  await addOp(fx, 'wallet.packProfile', 'edges_pack_built_null_throw', { built: null });
  await addOp(fx, 'wallet.packProfile', 'edges_pack_built_undefined_throw', { built: undefined });
  await addOp(fx, 'wallet.packProfile', 'edges_pack_built_and_runtime_null_throw', { built: null, runtime: null });
  // QA N2: non-array iterable ticks (for...of) + null/undefined throw
  await addOp(fx, 'wallet.buildProfile', 'edges_ticks_set', {
    ticks: new Set([tk('A', T0, 'buy', 0.5), tk('A', T0 + 1000, 'sell', 0.5)]), tokenProfiles: empty, opts: { asOfMs: null },
  });
  await addOp(fx, 'wallet.buildProfile', 'edges_ticks_map', {
    ticks: new Map([['A', tk('A', T0, 'buy', 0.5)]]), tokenProfiles: empty, opts: { asOfMs: null },
  });
  await addOp(fx, 'wallet.buildProfile', 'edges_ticks_string', {
    ticks: 'ab', tokenProfiles: empty, opts: { asOfMs: null },
  });
  await addOp(fx, 'wallet.buildProfile', 'edges_ticks_null_throw', { ticks: null, tokenProfiles: empty, opts: { asOfMs: null } });
  await addOp(fx, 'wallet.buildProfile', 'edges_ticks_true_throw', { ticks: true, tokenProfiles: empty, opts: { asOfMs: null } });
  // QA B2: Tier2 block Set SameValueZero (NaN / -0)
  const nanBlockTp = tpMap([['A', tp('wash', {
    firstTickTime: T0, flashCrashPeriod: { peakTime: T0, floorTime: T0 + 2000 }, violentCrashBlocks: [NaN],
  })]]);
  await addOp(fx, 'wallet.buildProfile', 'edges_tier2_nan_block_hit', {
    ticks: [{ token_address: 'A', trade_type: 'sell', bnb_amount: 0.7, price_usd: 0, block_time: T0 + 1000, block_number: NaN }],
    tokenProfiles: nanBlockTp, opts: { asOfMs: null },
  });
  await addOp(fx, 'wallet.buildProfile', 'edges_tier2_nan_block_miss_string', {
    ticks: [{ token_address: 'A', trade_type: 'sell', bnb_amount: 0.7, price_usd: 0, block_time: T0 + 1000, block_number: 'NaN' }],
    tokenProfiles: nanBlockTp, opts: { asOfMs: null },
  });
  const zeroBlockTp = tpMap([['A', tp('wash', {
    firstTickTime: T0, flashCrashPeriod: { peakTime: T0, floorTime: T0 + 2000 }, violentCrashBlocks: [0],
  })]]);
  await addOp(fx, 'wallet.buildProfile', 'edges_tier2_neg0_block_hit', {
    ticks: [{ token_address: 'A', trade_type: 'sell', bnb_amount: 0.7, price_usd: 0, block_time: T0 + 1000, block_number: -0 }],
    tokenProfiles: zeroBlockTp, opts: { asOfMs: null },
  });
  const strBlockTp = tpMap([['A', tp('wash', {
    firstTickTime: T0, flashCrashPeriod: { peakTime: T0, floorTime: T0 + 2000 }, violentCrashBlocks: ['555'],
  })]]);
  await addOp(fx, 'wallet.buildProfile', 'edges_tier2_string_block_no_match', {
    ticks: [{ token_address: 'A', trade_type: 'sell', bnb_amount: 0.7, price_usd: 0, block_time: T0 + 1000, block_number: 555 }],
    tokenProfiles: strBlockTp, opts: { asOfMs: null },
  });
  return fx;
}

// ───────────── 5. wallet-compaction-spill ─────────────
async function fxCompaction() {
  const fx = mkFixture('wallet-compaction-spill-001',
    'compaction：41-tick / 401-tick 生成器 full/二分/4段合并 + 已知差异字段 + bucketOf 分布',
    'spec §8 Q3（生成器逐字）');
  const tps41 = tpMap([
    ['A', tp('wash', { firstTickTime: T0, flashCrashPeriod: { peakTime: T0 + 100000, floorTime: T0 + 200000 }, violentCrashBlocks: [77] })],
    ['B', tp('quality', { firstTickTime: T0, flashCrashPeriod: null, violentCrashBlocks: [] })],
  ]);
  const ticks41 = [];
  for (let i = 0; i < 40; i++) {
    ticks41.push(tk(i % 2 ? 'A' : 'B', T0 + i * 2000, i % 3 === 0 ? 'sell' : 'buy', i % 5 === 0 ? 0.6 : 0.05, 1, i));
  }
  ticks41.push(tk('A', T0 + 100000 + 500, 'sell', 0.7, 1, 77));
  await addOp(fx, 'wallet.buildProfile', 'compact41_full', { ticks: ticks41, tokenProfiles: tps41, opts: { asOfMs: null } });
  await addOp(fx, 'wallet.buildProfile', 'compact41_off', { ticks: ticks41.slice(0, 18), tokenProfiles: tps41, opts: { asOfMs: null } });
  await addOp(fx, 'wallet.buildProfile', 'compact41_inc', { ticks: ticks41.slice(18), tokenProfiles: tps41, opts: { asOfMs: null } });
  // precompute merge inputs via JS execution to keep fixture declarative
  const B = H.mods().B;
  const off41 = B.buildProfileFromTicks(ticks41.slice(0, 18), tps41, { asOfMs: null });
  const inc41 = B.buildProfileFromTicks(ticks41.slice(18), tps41, { asOfMs: null });
  await addOp(fx, 'wallet.mergeOfflineProfile', 'compact41_merged', { offline: off41, inc: inc41 });

  const tps401 = tpMap([
    ['A', tp('wash', { firstTickTime: T0, flashCrashPeriod: { peakTime: T0 + 19000, floorTime: T0 + 21000 }, violentCrashBlocks: [777] })],
    ['B', tp('quality', { firstTickTime: T0 })],
    ['C', tp('high_mcap_wash', { firstTickTime: T0 })],
  ]);
  const ticks401 = [];
  for (let i = 0; i < 400; i++) {
    const tok = ['A', 'B', 'C'][i % 3];
    const side = i % 5 === 0 ? 'sell' : 'buy';
    const bnb = i % 17 === 0 ? 0.65 : (i % 11 === 0 ? 0.12 : Math.round((0.03 + i * 0.0005) * 1e6) / 1e6);
    ticks401.push(tk(tok, T0 + i * 700, side, bnb, 1, 1000 + Math.floor(i / 3)));
  }
  ticks401.push(tk('A', T0 + 20000, 'sell', 1.25, 1, 777));
  await addOp(fx, 'wallet.buildProfile', 'compact401_full', { ticks: ticks401, tokenProfiles: tps401, opts: { asOfMs: null } });
  for (const cut of [200, 137, 399]) {
    await addOp(fx, 'wallet.buildProfile', `compact401_pre_${cut}`, { ticks: ticks401.slice(0, cut), tokenProfiles: tps401, opts: { asOfMs: null } });
    await addOp(fx, 'wallet.buildProfile', `compact401_suf_${cut}`, { ticks: ticks401.slice(cut), tokenProfiles: tps401, opts: { asOfMs: null } });
  }
  const cuts = [0, 100, 200, 300, 401];
  const segs = [];
  for (let i = 0; i < 4; i++) {
    segs.push(await addOp(fx, 'wallet.buildProfile', `compact401_seg_${i}`, {
      ticks: ticks401.slice(cuts[i], cuts[i + 1]), tokenProfiles: tps401, opts: { asOfMs: null },
    }));
  }
  // 4-seg chain: use recorded values via B directly to build merge inputs
  let acc = null;
  for (let i = 0; i < 4; i++) {
    const seg = B.buildProfileFromTicks(ticks401.slice(cuts[i], cuts[i + 1]), tps401, { asOfMs: null });
    if (!acc) acc = seg;
    else {
      // emulate JS stepwise merge and record only final merged output; intermediate ops too
      const merged = B.mergeOfflineProfile(acc, seg);
      await addOp(fx, 'wallet.mergeOfflineProfile', `compact401_merge_step_${i}`, { offline: acc, inc: seg });
      acc = merged;
    }
  }
  // bucketOf examples + distribution
  for (const [name, addr] of [
    ['zeros', '0x0000000000000000000000000000000000000000'],
    ['ones', '0x1111111111111111111111111111111111111111'],
    ['aaaa', '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],
    ['ffff', '0xffffffffffffffffffffffffffffffffffffffff'],
    ['gmgn', '0x1de460f363af910f51726def188f9004276bf4bc'],
  ]) {
    await addOp(fx, 'wallet.bucketOf', `bucket_of_${name}`, { addr });
  }
  await addOp(fx, 'wallet.bucketOfDistribution', 'bucket_of_distribution_1000', { count: 1000 });
  return fx;
}

// ───────────── 6. wallet-observable-actions ─────────────
async function fxObservable() {
  const fx = mkFixture('wallet-observable-actions-001',
    '三观察特性：low-level / tiny-level / good-action + merges',
    'spec §4 / §8 Q2');
  const PEAK = T0 + 100000, FLOOR = T0 + 200000;
  const maps = tpMap([
    ['W', tp('wash', { firstTickTime: T0, flashCrashPeriod: { peakTime: PEAK, floorTime: FLOOR } })],
    ['N', tp('high_mcap_wash', { firstTickTime: T0, flashCrashPeriod: { peakTime: PEAK, floorTime: FLOOR } })],
  ]);
  const ticks = [
    tk('W', T0, 'buy', 0.6), tk('W', T0 + 1, 'buy', 1.0), tk('W', T0 + 2, 'buy', 0.2),
    tk('W', T0 + 1000, 'sell', 1.0), tk('W', T0 + 1001, 'sell', 0.5), tk('W', T0 + 1002, 'sell', 0.2),
    tk('N', T0, 'buy', 5),
  ];
  await addOp(fx, 'wallet.lowLevelBadAction', 'll_default', { ticks, tpMap: maps });
  await addOp(fx, 'wallet.lowLevelBadAction', 'll_default_plain_obj', { ticks, tpMap: { W: maps.get('W'), N: maps.get('N') } });
  await addOp(fx, 'wallet.lowLevelBadAction', 'll_dup_thresholds', {
    ticks: [tk('W', T0, 'buy', 5)], tpMap: maps,
    config: { enabled: true, buyBnbThresholds: [0.6, 0.6], sellBnbThresholds: [] },
  });
  await addOp(fx, 'wallet.lowLevelBadAction', 'll_disabled', { ticks, tpMap: maps, config: { enabled: false } });
  await addOp(fx, 'wallet.lowLevelBadAction', 'll_config_null', { ticks, tpMap: maps, config: null });
  await addOp(fx, 'wallet.lowLevelBadAction', 'll_empty_thresholds', { ticks, tpMap: maps, config: { enabled: true, buyBnbThresholds: [], sellBnbThresholds: [] } });
  await addOp(fx, 'wallet.lowLevelBadAction', 'll_nonarray_thresholds', { ticks, tpMap: maps, config: { enabled: true, buyBnbThresholds: 0.6, sellBnbThresholds: 'x' } });
  await addOp(fx, 'wallet.lowLevelBadAction', 'll_firsttick_zero', {
    ticks, tpMap: tpMap([['W', tp('wash', { firstTickTime: 0 })]]),
  });
  await addOp(fx, 'wallet.lowLevelBadAction', 'll_firsttick_iso', {
    ticks, tpMap: tpMap([['W', tp('wash', { firstTickTime: '2025-09-22T00:00:00.000Z' })]]),
  });
  await addOp(fx, 'wallet.lowLevelBadAction', 'll_ticks_null', { ticks: null, tpMap: maps });
  await addOp(fx, 'wallet.lowLevelBadAction', 'll_ticks_false', { ticks: false, tpMap: maps });
  // QA N2: non-array iterable ticks (Set/Map/string) + truthy non-iterable throw
  await addOp(fx, 'wallet.lowLevelBadAction', 'll_ticks_set', { ticks: new Set(ticks), tpMap: maps });
  await addOp(fx, 'wallet.lowLevelBadAction', 'll_ticks_map', {
    ticks: new Map([['W', ticks[0]]]), tpMap: maps,
  });
  await addOp(fx, 'wallet.lowLevelBadAction', 'll_ticks_string', { ticks: 'ab', tpMap: maps });
  await addOp(fx, 'wallet.lowLevelBadAction', 'll_ticks_number_throw', { ticks: 42, tpMap: maps });
  await addOp(fx, 'wallet.lowLevelBadAction', 'll_ticks_true_throw', { ticks: true, tpMap: maps });
  await addOp(fx, 'wallet.tinyLevelBadAction', 'tl_ticks_set', { ticks: new Set(ticks), tpMap: maps });
  await addOp(fx, 'wallet.tinyLevelBadAction', 'tl_ticks_number_throw', { ticks: 42, tpMap: maps });
  await addOp(fx, 'wallet.tinyLevelBadAction', 'tl_default', { ticks, tpMap: maps });
  await addOp(fx, 'wallet.tinyLevelBadAction', 'tl_disabled', { ticks, tpMap: maps, config: { enabled: false } });
  const goodTicks = [tk('W', T0, 'buy', 2), tk('W', T0 + 1, 'buy', 4), tk('N', T0, 'buy', 5)];
  const goodMaps = tpMap([['W', tp('wash')], ['N', tp('high_mcap_wash')], ['G', tp('quality')]]);
  await addOp(fx, 'wallet.goodAction', 'good_default', { ticks: goodTicks, tpMap: goodMaps });
  await addOp(fx, 'wallet.goodAction', 'good_ticks_set', { ticks: new Set(goodTicks), tpMap: goodMaps });
  await addOp(fx, 'wallet.goodAction', 'good_ticks_number_throw', { ticks: 42, tpMap: goodMaps });
  await addOp(fx, 'wallet.goodAction', 'good_quality', {
    ticks: [tk('G', T0, 'buy', 2), tk('G', T0 + 1, 'buy', 4), tk('G', T0 + 2, 'sell', 9), tk('G', T0 + 3, 'buy', 0.1)],
    tpMap: goodMaps,
  });
  await addOp(fx, 'wallet.goodAction', 'good_disabled', { ticks: goodTicks, tpMap: goodMaps, config: { enabled: false } });
  await addOp(fx, 'wallet.goodAction', 'good_empty_thresholds', { ticks: goodTicks, tpMap: goodMaps, config: { enabled: true, buyBnbThresholds: [] } });
  await addOp(fx, 'wallet.goodAction', 'good_config_null', { ticks: goodTicks, tpMap: goodMaps, config: null });
  const llA = { buy: { '0.6': { early: 1, bad: 1 } }, sell: { '1': { crash: 2, bad: 1 } } };
  const llB = { buy: { '0.6': { early: 2, bad: 0 } }, sell: { '1': { crash: 1, bad: 1 } } };
  await addOp(fx, 'wallet.mergeLowLevelBadAction', 'merge_ll_both', { o: llA, i: llB });
  await addOp(fx, 'wallet.mergeLowLevelBadAction', 'merge_ll_only_o', { o: llA, i: null });
  await addOp(fx, 'wallet.mergeLowLevelBadAction', 'merge_ll_only_i', { o: null, i: llB });
  await addOp(fx, 'wallet.mergeLowLevelBadAction', 'merge_ll_none', { o: null, i: null });
  await addOp(fx, 'wallet.mergeLowLevelIdentity', 'merge_ll_identity_o_jsOnly', { o: llA, i: null });
  await addOp(fx, 'wallet.mergeLowLevelIdentity', 'merge_ll_identity_i_jsOnly', { o: null, i: llB });
  await addOp(fx, 'wallet.mergeLowLevelIdentity', 'merge_ll_identity_none_jsOnly', { o: null, i: null });
  await addOp(fx, 'wallet.mergeLowLevelBadAction', 'merge_ll_key_union', {
    o: { buy: { '0.6': { early: 1, bad: 0 } }, sell: {} },
    i: { buy: { '0.2': { early: 2, bad: 1 } }, sell: { '0.7': { crash: 3, bad: 2 } } },
  });
  const gA = { buy: { '2': { early: 2, good: 0, goodBnb: 0, allBnb: 6 }, '4': { early: 1, good: 0, goodBnb: 0, allBnb: 4 } } };
  const gB = { buy: { '2': { early: 1, good: 1, goodBnb: 2, allBnb: 1 }, '4': { early: 0, good: 1, goodBnb: 4, allBnb: 0 } } };
  await addOp(fx, 'wallet.mergeGoodAction', 'merge_good_both', { o: gA, i: gB });
  await addOp(fx, 'wallet.mergeGoodAction', 'merge_good_only_o', { o: gA, i: null });
  await addOp(fx, 'wallet.mergeGoodAction', 'merge_good_only_i', { o: null, i: gB });
  await addOp(fx, 'wallet.mergeGoodAction', 'merge_good_none', { o: null, i: null });
  return fx;
}

// ───────────── 7. wallet-scorer-params ─────────────
function mkScoreBase(over = {}) {
  return Object.assign({
    totalBnb: 80, avgBnb: 4, buyCount: 10, sellCount: 10, effectiveTradeCount: 60, largeTradeCount: 10,
  }, over);
}
function badSet(early, badBuy, crash = 0, badSell = 0, extra = {}) {
  return Object.assign({ earlyLargeBuyCount: early, badBuyCount: badBuy, crashLargeSellCount: crash, badSellCount: badSell }, extra);
}
async function fxScorerParams() {
  const fx = mkFixture('wallet-scorer-params-001',
    'DEFAULT_PARAMS/STRATEGIES/scoreProfile dispatch/浅合并/曲线锚点/fallback 错误',
    'spec §5.1-5.4 / §8 Q4 / Q5');
  await addOp(fx, 'wallet.defaultParams', 'default_params_full', undefined);
  await addOp(fx, 'wallet.strategyKeys', 'strategy_keys', undefined);
  await addOp(fx, 'wallet.exportFrozenFlags', 'export_frozen_flags_jsOnly', undefined);
  await addOp(fx, 'wallet.scoreProfile', 'params_unknown_strategy', { profile: {}, opts: { strategy: 'v9' } });
  await addOp(fx, 'wallet.scoreProfile', 'params_strategy_zero_defaults', { profile: mkScoreBase(), opts: { strategy: 0 } });
  await addOp(fx, 'wallet.scoreProfile', 'params_opts_null_throw', { profile: {}, opts: null });
  await addOp(fx, 'wallet.scoreProfile', 'params_profile_null_throw', { profile: null, opts: {} });
  await addOp(fx, 'wallet.scoreProfile', 'params_profile_undefined_throw', { profile: undefined, opts: {} });
  await addOp(fx, 'wallet.scoreProfile', 'params_fallback_default', { profile: { scoreFallback: true }, opts: {} });
  await addOp(fx, 'wallet.scoreProfile', 'params_fallback_string_flag', { profile: { scoreFallback: 'yes' }, opts: {} });
  await addOp(fx, 'wallet.scoreProfile', 'params_fallback_score_string_throw', { profile: { scoreFallback: true }, opts: { params: { fallbackScore: '3' } } });
  // vol curve anchors (avg=0)
  for (const v of [0.2, 0.4, 1.2, 4, 12, 40, 80, 100]) {
    await addOp(fx, 'wallet.scoreProfile', `curve_vol_${String(v).replace('.', '_')}`, {
      profile: mkScoreBase({ totalBnb: v, avgBnb: 0 }), opts: {},
    });
  }
  // avg curve anchors (totalBnb=80)
  for (const v of [0.02, 0.04, 0.2, 0.4, 0.8, 2, 4, 8]) {
    await addOp(fx, 'wallet.scoreProfile', `curve_avg_${String(v).replace('.', '_')}`, {
      profile: mkScoreBase({ totalBnb: 80, avgBnb: v }), opts: {},
    });
  }
  await addOp(fx, 'wallet.scoreProfile', 'params_shallow_merge_tier2_partial_throw', {
    profile: mkScoreBase({ tier2Ratio: 0.05, tier2CrashBlockSellCount: 0 }),
    opts: { params: { tier2: { ratioThreshold: 0.01 } } },
  });
  await addOp(fx, 'wallet.scoreProfile', 'params_shallow_merge_lowfloat_partial', {
    profile: mkScoreBase(), opts: { params: { lowFloat: { walletHoldingPctThresh: 50 } } },
  });
  await addOp(fx, 'wallet.scoreProfile', 'params_hold_flat_score_override', {
    profile: mkScoreBase({ medianHoldSeconds: 10 }), opts: { params: { holdFlatScore: 0.5 } },
  });
  await addOp(fx, 'wallet.scoreProfile', 'params_hold_flat_score_string_jsOnly', {
    profile: mkScoreBase({ medianHoldSeconds: 10 }), opts: { params: { holdFlatScore: '1' } },
  });
  await addOp(fx, 'wallet.scoreProfile', 'params_vol_curve_override', {
    profile: mkScoreBase({ totalBnb: 2, avgBnb: 4 }),
    opts: { params: { volFloor: 1, volCeil: 4, volMax: 3, avgFloor: 0.5, avgCeil: 2, avgMax: 5 } },
  });
  await addOp(fx, 'wallet.scoreProfile', 'params_bad_ratio_override', {
    profile: mkScoreBase(badSet(10, 7)),
    opts: { params: { badRatioRampStart: 0.5, maliciousRampCeiling: 3.5, badRatioMidPenalty: 0.7, maliciousFloorMid: 2.0 } },
  });
  return fx;
}

// ───────────── 8. wallet-scorer-caps ─────────────
async function fxScorerCaps() {
  const fx = mkFixture('wallet-scorer-caps-001',
    'scoreV1 全部 cap：fallback/恶意 cap 锚点/两侧独立/incidental/lowVol/Tier2/ll/tl/lltlExt/human/NaN',
    'spec §5.4-5.11 / §8 Q4-5 / _test_wallet_scorer');
  const base = mkScoreBase();
  await addOp(fx, 'wallet.scoreProfile', 'caps_base_425', { profile: base, opts: {} });
  // malicious ceiling via badBuy/early ratio table: early=100, badBuy=ratio*100 (adjust integer exact where needed)
  for (const [name, early, badBuy, crash, badSell] of [
    ['below_ramp', 10000, 4499, 0, 0],
    ['at_ramp', 100, 45, 0, 0],
    ['at_05', 100, 50, 0, 0],
    ['at_06', 100, 60, 0, 0],
    ['at_065', 100, 65, 0, 0],
    ['at_07', 100, 70, 0, 0],
    ['at_0765', 1000, 765, 0, 0],
    ['at_08', 100, 80, 0, 0],
    ['at_09', 100, 90, 0, 0],
    ['at_095', 100, 95, 0, 0],
    ['at_10', 100, 100, 0, 0],
    ['at_11', 100, 110, 0, 0],
  ]) {
    await addOp(fx, 'wallet.scoreProfile', `malicious_${name}`, { profile: mkScoreBase(badSet(early, badBuy, crash, badSell)), opts: {} });
  }
  // two-sided independent
  await addOp(fx, 'wallet.scoreProfile', 'caps_two_sided_sell_dominates', { profile: mkScoreBase(badSet(10, 3, 10, 10)), opts: {} });
  await addOp(fx, 'wallet.scoreProfile', 'caps_two_sided_buy_no_dilute', { profile: mkScoreBase(badSet(100, 1, 10, 5)), opts: {} });
  await addOp(fx, 'wallet.scoreProfile', 'caps_precomputed_ratio_ignored', {
    profile: mkScoreBase(Object.assign(badSet(10, 6, 0, 0), { badBuyRatio: 0, badSellRatio: 0, badRatio: 0 })), opts: {},
  });
  await addOp(fx, 'wallet.scoreProfile', 'caps_side_tie_buy', { profile: mkScoreBase(badSet(10, 5, 10, 5)), opts: {} });
  await addOp(fx, 'wallet.scoreProfile', 'caps_below_min_candidates_exempt', { profile: mkScoreBase(badSet(0, 5, 0, 5)), opts: {} });
  // incidental exempt
  const incBase = { totalBnb: 50, avgBnb: 4, tokenCount: 400, effectiveTradeCount: 60, largeTradeCount: 10, badCount14d: 1 };
  await addOp(fx, 'wallet.scoreProfile', 'incidental_exempt_hit', { profile: Object.assign({}, incBase, badSet(10, 7)), opts: {} });
  await addOp(fx, 'wallet.scoreProfile', 'incidental_exempt_math_007', { profile: Object.assign({}, incBase, badSet(10, 7), { totalBnb: 50, avgBnb: 4 }), opts: {} });
  await addOp(fx, 'wallet.scoreProfile', 'incidental_bad_ratio_003', { profile: Object.assign({}, incBase, badSet(10, 7), { badCount14d: 30, effectiveTradeCount: 1000 }), opts: {} });
  await addOp(fx, 'wallet.scoreProfile', 'incidental_bad_ratio_0031', { profile: Object.assign({}, incBase, badSet(10, 7), { badCount14d: 31, effectiveTradeCount: 1000 }), opts: {} });
  await addOp(fx, 'wallet.scoreProfile', 'incidental_eff_07999', { profile: Object.assign({}, incBase, { earlyLargeBuyCount: 10000, badBuyCount: 7999 }), opts: {} });
  await addOp(fx, 'wallet.scoreProfile', 'incidental_eff_08', { profile: Object.assign({}, incBase, { earlyLargeBuyCount: 10000, badBuyCount: 8000 }), opts: {} });
  await addOp(fx, 'wallet.scoreProfile', 'incidental_eff_09', { profile: Object.assign({}, incBase, { earlyLargeBuyCount: 100, badBuyCount: 90 }), opts: {} });
  await addOp(fx, 'wallet.scoreProfile', 'incidental_tok_399', { profile: Object.assign({}, incBase, badSet(10, 7), { tokenCount: 399 }), opts: {} });
  await addOp(fx, 'wallet.scoreProfile', 'incidental_bnb_3999', { profile: Object.assign({}, incBase, badSet(10, 7), { totalBnb: 39.99 }), opts: {} });
  await addOp(fx, 'wallet.scoreProfile', 'incidental_effcount_49', { profile: Object.assign({}, incBase, badSet(10, 7), { effectiveTradeCount: 49 }), opts: {} });
  // lowVol anchors
  for (const [name, totalBnb, avg] of [
    ['zero', 0, 4], ['06', 0.6, 4], ['12', 1.2, 4], ['2', 2, 4], ['4', 4, 4], ['neg', -5, 4], ['neg_avg0', -5, 0], ['inf', Infinity, 0],
  ]) {
    await addOp(fx, 'wallet.scoreProfile', `lowvol_${name}`, { profile: mkScoreBase({ totalBnb, avgBnb: avg }), opts: {} });
  }
  await addOp(fx, 'wallet.scoreProfile', 'lowvol_min_vs_malicious', { profile: mkScoreBase(Object.assign(badSet(10, 10), { totalBnb: 2 })), opts: {} });
  // tier2
  for (const [name, ratio, count] of [
    ['ratio_005', 0.05, 0], ['ratio_015', 0.15, 0], ['ratio_03', 0.3, 0], ['ratio_05', 0.5, 0],
    ['ratio_10', 1.0, 0], ['ratio_11', 1.1, 0], ['ratio_0049', 0.049, 0], ['count_10_r003', 0.03, 10],
    ['count_20_r003', 0.03, 20], ['count_50_r003', 0.03, 50], ['count_100_r003', 0.03, 100],
    ['count_9_r003', 0.03, 9], ['ratio_001_count20', 0.01, 20], ['both_005_20', 0.05, 20],
    ['ratio_null', null, 10], ['ratio_neg', -1, 20], ['ratio_nan', NaN, 3], ['count_nan', 0.5, NaN],
  ]) {
    await addOp(fx, 'wallet.scoreProfile', `tier2_${name}`, {
      profile: mkScoreBase({ tier2Ratio: ratio, tier2CrashBlockSellCount: count }), opts: {},
    });
  }
  // low-level / tiny-level caps
  await addOp(fx, 'wallet.scoreProfile', 'll_cap_hit', {
    profile: mkScoreBase({ lowLevelBadAction: { buy: { '0.6': { early: 5, bad: 5 } }, sell: {} } }), opts: {},
  });
  await addOp(fx, 'wallet.scoreProfile', 'll_key_mismatch_not_read', {
    profile: mkScoreBase({ lowLevelBadAction: { buy: { '0.5': { early: 5, bad: 5 } }, sell: {} } }), opts: {},
  });
  await addOp(fx, 'wallet.scoreProfile', 'll_partial_sell_only', {
    profile: mkScoreBase({ lowLevelBadAction: { buy: { '0.6': { early: 2, bad: 0 } }, sell: { '1': { crash: 1, bad: 1 } } } }), opts: {},
  });
  await addOp(fx, 'wallet.scoreProfile', 'll_large_trader_exempt', {
    profile: Object.assign({}, incBase, { badCount14d: 0, lowLevelBadAction: { buy: { '0.6': { early: 5, bad: 5 } }, sell: {} } }), opts: {},
  });
  await addOp(fx, 'wallet.scoreProfile', 'll_not_applied_when_has_denom', {
    profile: mkScoreBase(Object.assign(badSet(10, 0), { lowLevelBadAction: { buy: { '0.6': { early: 5, bad: 5 } }, sell: {} } })), opts: {},
  });
  await addOp(fx, 'wallet.scoreProfile', 'll_baseline_capped_keeps_lower', {
    profile: mkScoreBase(Object.assign(badSet(10, 10), { lowLevelBadAction: { buy: { '0.6': { early: 5, bad: 5 } }, sell: {} } })), opts: {},
  });
  // QA B3: Value-layer JS `+` string concatenation in ll/tl counters
  await addOp(fx, 'wallet.scoreProfile', 'll_string_concat_caps', {
    profile: {
      totalBnb: 80, avgBnb: 4, buyCount: 10, sellCount: 10, effectiveTradeCount: 60, largeTradeCount: 10,
      lowLevelBadAction: { buy: { '0.6': { early: '5', bad: '5' } }, sell: { '1': { crash: 1, bad: '0' } } },
    }, opts: {},
  });
  await addOp(fx, 'wallet.scoreProfile', 'tl_string_concat_caps', {
    profile: {
      totalBnb: 80, avgBnb: 4, buyCount: 10, sellCount: 10, effectiveTradeCount: 60, largeTradeCount: 10,
      tinyLevelBadAction: { buy: { '0.2': { early: '15', bad: '15' } }, sell: { '0.2': { crash: 1, bad: '0' } } },
    }, opts: {},
  });
  await addOp(fx, 'wallet.scoreProfile', 'll_tl_string_concat_no_cap', {
    profile: {
      totalBnb: 80, avgBnb: 4, buyCount: 10, sellCount: 10, effectiveTradeCount: 60, largeTradeCount: 10,
      lowLevelBadAction: { buy: { '0.6': { early: '5', bad: '5' } }, sell: { '1': { crash: 1, bad: '1' } } },
      tinyLevelBadAction: { buy: { '0.2': { early: '15', bad: '1' } }, sell: { '0.2': { crash: 1, bad: '0' } } },
    },
    opts: { params: { lltlExtended: { effThreshold: 0.6, candThreshold: 10, ceiling: 1.2 } } },
  });
  await addOp(fx, 'wallet.scoreProfile', 'tl_cap_hit', {
    profile: mkScoreBase({ tinyLevelBadAction: { buy: { '0.2': { early: 15, bad: 13 } }, sell: {} } }), opts: {},
  });
  await addOp(fx, 'wallet.scoreProfile', 'tl_cand_9_not_applied', {
    profile: mkScoreBase({ tinyLevelBadAction: { buy: { '0.2': { early: 7, bad: 7 } }, sell: { '0.2': { crash: 2, bad: 2 } } } }), opts: {},
  });
  await addOp(fx, 'wallet.scoreProfile', 'tl_nan_fields_ignore', {
    profile: mkScoreBase({ tinyLevelBadAction: { buy: { '0.2': { early: NaN, bad: NaN } }, sell: {} } }), opts: {},
  });
  await addOp(fx, 'wallet.scoreProfile', 'tl_inf_inf_nan_eff', {
    profile: mkScoreBase({ tinyLevelBadAction: { buy: { '0.2': { early: Infinity, bad: Infinity } }, sell: {} } }), opts: {},
  });
  await addOp(fx, 'wallet.scoreProfile', 'tl_inf_zero_eff_nan', {
    profile: mkScoreBase({ tinyLevelBadAction: { buy: { '0.2': { early: Infinity, bad: 25 } }, sell: {} } }), opts: {},
  });
  await addOp(fx, 'wallet.scoreProfile', 'tl_key_mismatch', {
    profile: mkScoreBase({ tinyLevelBadAction: { buy: { '0.3': { early: 20, bad: 20 } }, sell: {} } }), opts: {},
  });
  await addOp(fx, 'wallet.scoreProfile', 'tl_large_trader_exempt', {
    profile: Object.assign({}, incBase, { badCount14d: 0, tinyLevelBadAction: { buy: { '0.2': { early: 15, bad: 15 } }, sell: {} } }), opts: {},
  });
  // lltlExtended
  await addOp(fx, 'wallet.scoreProfile', 'lltl_ext_hit', {
    profile: mkScoreBase({ tinyLevelBadAction: { buy: { '0.2': { early: 12, bad: 9 } }, sell: {} } }),
    opts: { params: { lltlExtended: { effThreshold: 0.6, candThreshold: 10, ceiling: 1.2 } } },
  });
  await addOp(fx, 'wallet.scoreProfile', 'lltl_ext_no_hit_eff', {
    profile: mkScoreBase({ tinyLevelBadAction: { buy: { '0.2': { early: 12, bad: 7 } }, sell: {} } }),
    opts: { params: { lltlExtended: { effThreshold: 0.6, candThreshold: 10, ceiling: 1.2 } } },
  });
  await addOp(fx, 'wallet.scoreProfile', 'lltl_ext_guarded_by_tl_cap', {
    profile: mkScoreBase({ tinyLevelBadAction: { buy: { '0.2': { early: 15, bad: 15 } }, sell: {} } }),
    opts: { params: { lltlExtended: { effThreshold: 0.6, candThreshold: 10, ceiling: 1.2 } } },
  });
  await addOp(fx, 'wallet.scoreProfile', 'lltl_ext_guarded_by_ramp', {
    profile: mkScoreBase(Object.assign(badSet(10, 5), { lowLevelBadAction: { buy: { '0.6': { early: 10, bad: 8 } }, sell: {} } })),
    opts: { params: { lltlExtended: { effThreshold: 0.6, candThreshold: 10, ceiling: 1.2 } } },
  });
  await addOp(fx, 'wallet.scoreProfile', 'lltl_ext_partial_obj', {
    profile: mkScoreBase({ tinyLevelBadAction: { buy: { '0.2': { early: 12, bad: 9 } }, sell: {} } }),
    opts: { params: { lltlExtended: { effThreshold: 0.6 } } },
  });
  await addOp(fx, 'wallet.scoreProfile', 'lltl_ext_partial_missing_ceiling_no_throw', {
    profile: mkScoreBase({ tinyLevelBadAction: { buy: { '0.2': { early: 12, bad: 9 } }, sell: {} }, lowLevelBadAction: { buy: { '0.6': { early: 4, bad: 4 } }, sell: {} } }),
    opts: { params: { lltlExtended: { effThreshold: 0.9, candThreshold: 2 } } },
  });
  // human cap snapshots
  await addOp(fx, 'wallet.scoreProfile', 'human_none', { profile: mkScoreBase({ address: '0xAA' }), opts: {}, badHuman: null });
  await addOp(fx, 'wallet.scoreProfile', 'human_empty_set', { profile: mkScoreBase({ address: '0xAA' }), opts: {}, badHuman: [] });
  await addOp(fx, 'wallet.scoreProfile', 'human_hit_exact_case', { profile: mkScoreBase({ address: '0xAA' }), opts: {}, badHuman: ['0xAA'] });
  await addOp(fx, 'wallet.scoreProfile', 'human_miss_lowercase', { profile: mkScoreBase({ address: '0xaa' }), opts: {}, badHuman: ['0xAA'] });
  await addOp(fx, 'wallet.scoreProfile', 'human_low_total_not_applied', { profile: mkScoreBase({ totalBnb: 0, avgBnb: 0, address: '0xAA' }), opts: {}, badHuman: ['0xAA'] });
  await addOp(fx, 'wallet.scoreProfile', 'human_sniper_exempt', { profile: mkScoreBase({ address: '0xAA', tokenCount: 300 }), opts: {}, badHuman: ['0xAA'] });
  await addOp(fx, 'wallet.scoreProfile', 'human_creator_not_exempt', { profile: mkScoreBase({ address: '0xAA', tokenCount: 300, isCreator: true }), opts: {}, badHuman: ['0xAA'] });
  await addOp(fx, 'wallet.scoreProfile', 'human_no_address', { profile: mkScoreBase(), opts: {}, badHuman: ['0xAA'] });
  // NaN / Infinity / -0 matrix
  await addOp(fx, 'wallet.scoreProfile', 'nan_totalBnb', { profile: { totalBnb: NaN, avgBnb: 4 }, opts: {} });
  await addOp(fx, 'wallet.scoreProfile', 'nan_totalBnb_inf', { profile: { totalBnb: Infinity, avgBnb: 0 }, opts: {} });
  await addOp(fx, 'wallet.scoreProfile', 'nan_totalBnb_string_throw', { profile: { totalBnb: '80', avgBnb: 4 }, opts: {} });
  for (const [name, avg] of [['neg1', -1], ['nan', NaN], ['inf', Infinity], ['neg0', -0]]) {
    await addOp(fx, 'wallet.scoreProfile', `nan_avg_${name}`, { profile: mkScoreBase({ totalBnb: 80, avgBnb: avg }), opts: {} });
  }
  await addOp(fx, 'wallet.scoreProfile', 'nan_avg_variants', {
    profile: { totalBnb: 80, avgBnb: -1, medianHoldSeconds: 0, sampleApprox: 'yes' }, opts: {},
  });
  await addOp(fx, 'wallet.scoreProfile', 'nan_early_nan', { profile: mkScoreBase({ earlyLargeBuyCount: NaN, badBuyCount: 1 }), opts: {} });
  await addOp(fx, 'wallet.scoreProfile', 'nan_badbuy_inf', { profile: mkScoreBase({ earlyLargeBuyCount: Infinity, badBuyCount: Infinity }), opts: {} });
  await addOp(fx, 'wallet.scoreProfile', 'nan_badbuy_1_early_inf', { profile: mkScoreBase({ earlyLargeBuyCount: Infinity, badBuyCount: 1 }), opts: {} });
  await addOp(fx, 'wallet.scoreProfile', 'nan_counts_nan_zero', { profile: mkScoreBase({ buyCount: 10, earlyLargeBuyCount: NaN, badBuyCount: NaN, badCount14d: NaN, largeTradeCount: NaN, effectiveTradeCount: NaN }), opts: {} });
  await addOp(fx, 'wallet.scoreProfile', 'nan_median_undefined', { profile: { totalBnb: 80, avgBnb: 4 }, opts: {} });
  await addOp(fx, 'wallet.scoreProfile', 'nan_no_optional_fields', { profile: {}, opts: {} });
  return fx;
}

// ───────────── 9. wallet-scorer-zhuang ─────────────
async function fxScorerZhuang() {
  const fx = mkFixture('wallet-scorer-zhuang-001',
    'classifyHolderDetail/zhuangSubtype/computeZhuangRetail/ratio/applyLowFloatPenalty/isSniperLikeProfile',
    'spec §5.12-5.14 / §8 Q4');
  const cls = [
    ['empty', {}], ['tc300_raw3', { tokenCount: 300, rawTotal: 3 }],
    ['creator_tc300_raw3', { tokenCount: 300, rawTotal: 3, isCreator: true }],
    ['tc100_neutral', { tokenCount: 100, rawTotal: 10 }], ['tc101_retail', { tokenCount: 101, rawTotal: 10 }],
    ['lowtiny_05', { tokenCount: 50, rawTotal: 10, lowTinyRatio: 0.5 }],
    ['lowtiny_049', { tokenCount: 50, rawTotal: 10, lowTinyRatio: 0.49 }],
    ['buckets_total0_big1', { tokenCount: 50, rawTotal: 10, buckets: { total: 0, big: 1 } }],
    ['buckets_total10_big3', { tokenCount: 50, rawTotal: 10, buckets: { total: 10, big: 3 } }],
    ['buckets_null_total_big2', { tokenCount: 50, rawTotal: 10, buckets: { total: null, big: 2, dust: 1 } }],
    ['buckets_only_big2', { tokenCount: 50, rawTotal: 10, buckets: { big: 2 } }],
    ['buckets_all_zero', { tokenCount: 50, rawTotal: 10, buckets: { total: 0, dust: 0, tiny: 0, small: 0, medium: 0, big: 0 } }],
    ['early_ratio_03', { tokenCount: 50, rawTotal: 10, earlyLargeBuyCount: 0.3, buyCount: 1 }],
    ['early_count_10', { tokenCount: 50, rawTotal: 10, earlyLargeBuyCount: 10, buyCount: 100 }],
    ['rawtotal_2_newwallet', { tokenCount: 500, rawTotal: 2, lowTinyRatio: 1 }],
    ['sniper_lowtiny_retail', { tokenCount: 300, rawTotal: 10, lowTinyRatio: 0.9 }],
    ['creator_lowtiny_zhuang', { tokenCount: 500, rawTotal: 10, lowTinyRatio: 0.9, isCreator: true }],
    ['neg_tiny_ratio_string', { tokenCount: 50, rawTotal: 10, lowTinyRatio: '0.6' }],
    ['lowtiny_nan', { tokenCount: 50, rawTotal: 10, lowTinyRatio: NaN }],
    ['buycount_nan', { tokenCount: 50, rawTotal: 10, earlyLargeBuyCount: 10, buyCount: NaN }],
    ['address_no_bad', { tokenCount: 50, rawTotal: 10, address: '0xAA', lowTinyRatio: 0.9 }],
  ];
  for (const [name, p] of cls) {
    await addOp(fx, 'wallet.classifyHolderDetail', `classify_${name}`, { profile: p, badHuman: null });
  }
  // bad human overrides
  for (const [name, p, bh] of [
    ['human_neutral_to_zhuang', { tokenCount: 50, rawTotal: 10, address: '0xAA' }, ['0xAA']],
    ['human_sniper_to_retail', { tokenCount: 300, rawTotal: 10, lowTinyRatio: 0.9, address: '0xAA' }, ['0xAA']],
    ['human_new_wallet_override', { tokenCount: 1, rawTotal: 2, address: '0xAA' }, ['0xAA']],
    ['human_creator_zhuang', { tokenCount: 300, rawTotal: 10, address: '0xAA', isCreator: true }, ['0xAA']],
    ['human_case_miss', { tokenCount: 50, rawTotal: 10, address: '0xaa' }, ['0xAA']],
    ['human_empty_set', { tokenCount: 50, rawTotal: 10, address: '0xAA' }, []],
  ]) {
    await addOp(fx, 'wallet.classifyHolderDetail', `classify_${name}`, { profile: p, badHuman: bh });
  }
  await addOp(fx, 'wallet.classifyHolder', 'classify_holder_simple', { profile: { tokenCount: 50, rawTotal: 10, lowTinyRatio: 0.6 }, badHuman: null });
  await addOp(fx, 'wallet.classifyHolderDetail', 'classify_null_throw', { profile: null, badHuman: null });
  await addOp(fx, 'wallet.zhuangSubtype', 'subtype_lowtiny', { profile: { tokenCount: 50, rawTotal: 10, lowTinyRatio: 0.6 }, badHuman: null });
  await addOp(fx, 'wallet.zhuangSubtype', 'subtype_big', { profile: { tokenCount: 50, rawTotal: 10, earlyLargeBuyCount: 10, buyCount: 100 }, badHuman: null });
  // standard zr
  const stdHolders = [
    { floatPct: 40, score: 4, tokenCount: 50 },
    { floatPct: 30, score: 2, rawTotal: 10, tokenCount: 10, lowTinyRatio: 0.6 },
    { floatPct: 20, score: 1, rawTotal: 2, tokenCount: 2 },
    { floatPct: 10, score: null },
  ];
  await addOp(fx, 'wallet.computeZhuangRetail', 'zhuang_retail_standard', { scoredHolders: stdHolders, badHuman: null });
  const zr2Holders = [
    { floatPct: 50, score: 3, tokenCount: 300 },
    { floatPct: 30, score: 2, rawTotal: 10, tokenCount: 10, lowTinyRatio: 0.6 },
    { floatPct: 20, score: 1, rawTotal: 2, tokenCount: 2 },
  ];
  await addOp(fx, 'wallet.computeZhuangRetail', 'zhuang_retail_zr2', { scoredHolders: zr2Holders, badHuman: null });
  await addOp(fx, 'wallet.computeZhuangRetailRatio', 'zhuang_ratio_zr2', { zr: await H.executeOp('wallet.computeZhuangRetail', { scoredHolders: zr2Holders, badHuman: null }) });
  // zr edge cases
  await addOp(fx, 'wallet.computeZhuangRetail', 'zhuang_retail_null', { scoredHolders: null, badHuman: null });
  await addOp(fx, 'wallet.computeZhuangRetail', 'zhuang_retail_empty', { scoredHolders: [], badHuman: null });
  await addOp(fx, 'wallet.computeZhuangRetail', 'zhuang_retail_strings', {
    scoredHolders: [
      { floatPct: '40', score: '4', tokenCount: 50 },
      { floatPct: 30, score: 2, rawTotal: 10, tokenCount: 10, lowTinyRatio: 0.6 },
      { floatPct: 0, score: 5 }, { floatPct: -5, score: 5 }, { floatPct: 'abc', score: 1, tokenCount: 50 },
      null, { floatPct: 10, score: 0, tokenCount: 50 }, { floatPct: 10, score: NaN, tokenCount: 50 },
    ], badHuman: null,
  });
  await addOp(fx, 'wallet.computeZhuangRetail', 'zhuang_retail_bad_human', {
    scoredHolders: [
      { floatPct: 40, score: 4, tokenCount: 50, address: '0xAA' },
      { floatPct: 30, score: 2, rawTotal: 10, tokenCount: 10, lowTinyRatio: 0.6 },
      { floatPct: 20, score: 1, rawTotal: 2, tokenCount: 2 },
    ], badHuman: ['0xAA'],
  });
  await addOp(fx, 'wallet.computeZhuangRetail', 'zhuang_retail_bad_human_sniper', {
    scoredHolders: [
      { floatPct: 40, score: 4, tokenCount: 300, address: '0xAA' },
      { floatPct: 30, score: 2, rawTotal: 10, tokenCount: 10, lowTinyRatio: 0.6 },
    ], badHuman: ['0xAA'],
  });
  // QA B1: `for (const h of (scoredHolders || []))` — falsy empty; Array/Set/Map/string iterate;
  // truthy non-iterable (object/number/bool) throws exact TypeError.
  await addOp(fx, 'wallet.computeZhuangRetail', 'zhuang_retail_plain_obj_throw', { scoredHolders: {}, badHuman: null });
  await addOp(fx, 'wallet.computeZhuangRetail', 'zhuang_retail_number_throw', { scoredHolders: 42, badHuman: null });
  await addOp(fx, 'wallet.computeZhuangRetail', 'zhuang_retail_true_throw', { scoredHolders: true, badHuman: null });
  await addOp(fx, 'wallet.computeZhuangRetail', 'zhuang_retail_set', {
    scoredHolders: new Set([{ floatPct: 50, score: 4, tokenCount: 50 }]), badHuman: null,
  });
  await addOp(fx, 'wallet.computeZhuangRetail', 'zhuang_retail_set_with_null', {
    scoredHolders: new Set([null, { floatPct: 50, score: 4, tokenCount: 50 }]), badHuman: null,
  });
  await addOp(fx, 'wallet.computeZhuangRetail', 'zhuang_retail_map', {
    scoredHolders: new Map([['k', { floatPct: 50, score: 4, tokenCount: 50 }]]), badHuman: null,
  });
  await addOp(fx, 'wallet.computeZhuangRetail', 'zhuang_retail_string', { scoredHolders: 'ab', badHuman: null });
  await addOp(fx, 'wallet.computeZhuangRetail', 'zhuang_retail_undefined', { scoredHolders: undefined, badHuman: null });
  await addOp(fx, 'wallet.computeZhuangRetail', 'zhuang_retail_zero', { scoredHolders: 0, badHuman: null });
  await addOp(fx, 'wallet.computeZhuangRetail', 'zhuang_retail_false', { scoredHolders: false, badHuman: null });
  await addOp(fx, 'wallet.computeZhuangRetail', 'zhuang_retail_empty_string', { scoredHolders: '', badHuman: null });
  await addOp(fx, 'wallet.computeZhuangRetail', 'zhuang_retail_nan', { scoredHolders: NaN, badHuman: null });
  // QA B3: _bucketTotal JS `+` string concat flips classify bucket
  await addOp(fx, 'wallet.classifyHolderDetail', 'classify_qa_buckets_dust_string', {
    profile: { tokenCount: 50, rawTotal: 10, buckets: { total: null, big: 3, dust: '2' } }, badHuman: null,
  });
  await addOp(fx, 'wallet.classifyHolder', 'classify_qa_buckets_dust_string_bucket', {
    profile: { tokenCount: 50, rawTotal: 10, buckets: { total: null, big: 3, dust: '2' } }, badHuman: null,
  });
  await addOp(fx, 'wallet.classifyHolderDetail', 'classify_qa_buckets_total_string', {
    profile: { tokenCount: 50, rawTotal: 10, buckets: { total: '10', big: 3 } }, badHuman: null,
  });
  await addOp(fx, 'wallet.classifyHolderDetail', 'classify_qa_buckets_total_zero_string', {
    profile: { tokenCount: 50, rawTotal: 10, buckets: { total: '0', big: 3 } }, badHuman: null,
  });
  await addOp(fx, 'wallet.classifyHolderDetail', 'classify_qa_buckets_sum_strings', {
    profile: { tokenCount: 50, rawTotal: 10, buckets: { total: null, dust: '2', tiny: 1, big: 3 } }, badHuman: null,
  });
  await addOp(fx, 'wallet.computeZhuangRetail', 'zhuang_retail_buckets_string', {
    scoredHolders: [
      { floatPct: 50, score: 4, tokenCount: 50, buckets: { total: null, big: 3, dust: '2' } },
      { floatPct: 50, score: 1, tokenCount: 10, rawTotal: 10, lowTinyRatio: 0.6 },
    ], badHuman: null,
  });
  for (const [name, zr] of [
    ['null', null], ['empty', {}], ['holder0', { holderCount: 0 }],
    ['pure_zhuang', { holderCount: 2, retailPct: 0, zhuangPct: 100, newWalletPct: 0 }],
    ['nan_retail', { holderCount: 1, retailPct: NaN, zhuangPct: 5, newWalletPct: 0 }],
    ['strings', { holderCount: 1, retailPct: '10', zhuangPct: '5', newWalletPct: '5' }],
    ['normal', { holderCount: 3, retailPct: 50, zhuangPct: 30, newWalletPct: 20 }],
    ['missing_pcts', { holderCount: 1 }],
  ]) {
    await addOp(fx, 'wallet.computeZhuangRetailRatio', `zhuang_ratio_${name}`, { zr });
  }
  // applyLowFloatPenalty
  for (const [name, prev, ctx] of [
    ['hit_penalize', { totalScore: 3, penalized: false, penaltyReason: null }, { walletHoldingPct: 5 }],
    ['at_12_no_penalize', { totalScore: 3, penalized: false, penaltyReason: null }, { walletHoldingPct: 12 }],
    ['null_ctx', { totalScore: 3, penalized: false, penaltyReason: null }, null],
    ['nan_pct', { totalScore: 3, penalized: false, penaltyReason: null }, { walletHoldingPct: NaN }],
    ['string_5', { totalScore: 3, penalized: false, penaltyReason: null }, { walletHoldingPct: '5' }],
    ['neg1', { totalScore: 3, penalized: false, penaltyReason: null }, { walletHoldingPct: -1 }],
    ['prev_15_not_penalized', { totalScore: 1.5, penalized: false, penaltyReason: null }, { walletHoldingPct: 5 }],
    ['prev_total_null_passthrough', { totalScore: null, penalized: true, penaltyReason: 'x' }, { walletHoldingPct: 5 }],
    ['prev_missing_total', { penalized: true }, { walletHoldingPct: 5 }],
    ['prev_extra_keys', { totalScore: 3, other: 'keep' }, { walletHoldingPct: 5 }],
  ]) {
    await addOp(fx, 'wallet.applyLowFloatPenalty', `lowfloat_${name}`, { prev, ctx });
  }
  await addOp(fx, 'wallet.applyLowFloatPenalty', 'lowfloat_prev_null_throw', { prev: null, ctx: { walletHoldingPct: 5 } });
  await addOp(fx, 'wallet.applyLowFloatPenalty', 'lowfloat_partial_params', {
    prev: { totalScore: 3 }, ctx: { walletHoldingPct: 5 }, params: { lowFloat: { walletHoldingPctThresh: 50 } },
  });
  await addOp(fx, 'wallet.applyLowFloatPenalty', 'lowfloat_params_null_throw', {
    prev: { totalScore: 3 }, ctx: { walletHoldingPct: 5 }, params: null,
  });
  // isSniperLike
  await addOp(fx, 'wallet.isSniperLikeProfile', 'sniper_null_throw', { profile: null });
  await addOp(fx, 'wallet.isSniperLikeProfile', 'sniper_undefined_throw', { profile: undefined });
  await addOp(fx, 'wallet.isSniperLikeProfile', 'sniper_number_no_throw', { profile: 42 });
  for (const [name, p] of [
    ['tc300', { tokenCount: 300 }], ['tc299', { tokenCount: 299 }], ['raw300', { rawTotal: 300 }],
    ['creator', { tokenCount: 300, isCreator: true }], ['empty', {}], ['string_tc', { tokenCount: '300' }],
  ]) {
    await addOp(fx, 'wallet.isSniperLikeProfile', `sniper_${name}`, { profile: p });
  }
  return fx;
}

// ───────────── 10. wallet-scorer-aggregate ─────────────
async function fxScorerAggregate() {
  const fx = mkFixture('wallet-scorer-aggregate-001',
    'aggregateTokenScore / scoreTokenFromHolders：all/top/tie/topN 边界/NaN/lowFloat/creator 1.5/14 键',
    'spec §5.14 / §8 Q4 / _test_wallet_scorer 12');
  const H1 = [{ address: 'A', floatPct: 60, score: 4 }, { address: 'B', floatPct: 40, score: 1 }];
  await addOp(fx, 'wallet.aggregateTokenScore', 'agg_all_default', { scoredHolders: H1, holdingFactors: { walletHoldingPct: 50 } });
  await addOp(fx, 'wallet.aggregateTokenScore', 'agg_top_topn1', { scoredHolders: H1, holdingFactors: { walletHoldingPct: 50 }, walletScore: { topN: 1, topNMode: 'top' } });
  await addOp(fx, 'wallet.aggregateTokenScore', 'agg_tie_stable', {
    scoredHolders: [{ address: 'A', floatPct: 50, score: 2 }, { address: 'B', floatPct: 50, score: 4 }],
    holdingFactors: { walletHoldingPct: 50 }, walletScore: { topN: 1, topNMode: 'top' },
  });
  await addOp(fx, 'wallet.aggregateTokenScore', 'agg_topn_zero', { scoredHolders: H1, holdingFactors: {}, walletScore: { topN: 0, topNMode: 'top' } });
  await addOp(fx, 'wallet.aggregateTokenScore', 'agg_topn_neg1', { scoredHolders: H1, holdingFactors: {}, walletScore: { topN: -1, topNMode: 'top' } });
  await addOp(fx, 'wallet.aggregateTokenScore', 'agg_topn_undefined', { scoredHolders: H1, holdingFactors: {}, walletScore: { topNMode: 'top' } });
  await addOp(fx, 'wallet.aggregateTokenScore', 'agg_topn_null', { scoredHolders: H1, holdingFactors: {}, walletScore: { topN: null, topNMode: 'top' } });
  await addOp(fx, 'wallet.aggregateTokenScore', 'agg_topn_nan', { scoredHolders: H1, holdingFactors: {}, walletScore: { topN: NaN, topNMode: 'top' } });
  await addOp(fx, 'wallet.aggregateTokenScore', 'agg_topn_float_trunc', { scoredHolders: H1, holdingFactors: {}, walletScore: { topN: 1.9, topNMode: 'all' } });
  await addOp(fx, 'wallet.aggregateTokenScore', 'agg_score_nan', {
    scoredHolders: [{ address: 'A', floatPct: 100, score: NaN }], holdingFactors: {}, walletScore: { topNMode: 'all' },
  });
  await addOp(fx, 'wallet.aggregateTokenScore', 'agg_float_nan', {
    scoredHolders: [{ address: 'A', floatPct: NaN, score: 4 }, { address: 'B', floatPct: 50, score: 2 }], holdingFactors: {},
  });
  await addOp(fx, 'wallet.aggregateTokenScore', 'agg_float_negative', {
    scoredHolders: [{ address: 'A', floatPct: -50, score: 4 }, { address: 'B', floatPct: 100, score: 2 }],
    holdingFactors: {}, walletScore: { topNMode: 'all' },
  });
  await addOp(fx, 'wallet.aggregateTokenScore', 'agg_float_inf', {
    scoredHolders: [{ address: 'A', floatPct: Infinity, score: 2 }], holdingFactors: {},
  });
  await addOp(fx, 'wallet.aggregateTokenScore', 'agg_no_floatpct_key', {
    scoredHolders: [{ address: 'A', score: 4 }, { address: 'B', score: 2, floatPct: 50 }], holdingFactors: {},
  });
  await addOp(fx, 'wallet.aggregateTokenScore', 'agg_null_score_skipped', {
    scoredHolders: [{ address: 'A', floatPct: 100, score: null }, { address: 'B', floatPct: 50, score: 2 }], holdingFactors: {},
  });
  await addOp(fx, 'wallet.aggregateTokenScore', 'agg_empty', { scoredHolders: [], holdingFactors: {} });
  await addOp(fx, 'wallet.aggregateTokenScore', 'agg_walletScore_null_throw', { scoredHolders: H1, holdingFactors: {}, walletScore: null });
  await addOp(fx, 'wallet.aggregateTokenScore', 'agg_scoredHolders_null_throw', { scoredHolders: null, holdingFactors: {} });
  await addOp(fx, 'wallet.aggregateTokenScore', 'agg_scoredHolders_undefined_throw', { scoredHolders: undefined, holdingFactors: {} });
  await addOp(fx, 'wallet.aggregateTokenScore', 'agg_float_hit', { scoredHolders: H1, holdingFactors: { walletHoldingPct: 5 } });
  await addOp(fx, 'wallet.aggregateTokenScore', 'agg_float_at_12', { scoredHolders: H1, holdingFactors: { walletHoldingPct: 12 } });
  await addOp(fx, 'wallet.aggregateTokenScore', 'agg_holding_null', { scoredHolders: H1, holdingFactors: null });
  await addOp(fx, 'wallet.aggregateTokenScore', 'agg_params_override', {
    scoredHolders: H1, holdingFactors: { walletHoldingPct: 5 }, paramsOverride: { lowFloat: { walletHoldingPctThresh: 3, penaltyCeiling: 1 } },
  });
  // scoreTokenFromHolders
  const profs = [
    { address: 'A', totalBnb: 80, avgBnb: 4 },
    { address: 'B', totalBnb: 0, avgBnb: 0 },
    { address: 'C', totalBnb: 0, avgBnb: 0, isCreator: true, source: 'realtime', tokenCount: 1 },
    { address: 'D', totalBnb: 0, avgBnb: 0, source: 'realtime', tokenCount: 5 },
    { address: 'E', totalBnb: 0, avgBnb: 0, isCreator: true, source: 'offline', tokenCount: 1 },
    { address: 'F', totalBnb: 0, avgBnb: 0, isCreator: true, source: 'realtime' },
  ];
  await addOp(fx, 'wallet.scoreTokenFromHolders', 'stfh_standard', {
    walletProfiles: profs, holdingFactors: { walletHoldingPct: 50 },
    walletScore: { strategy: 'v1', topN: 20, topNMode: 'all' },
  });
  await addOp(fx, 'wallet.scoreTokenFromHolders', 'stfh_creator_fallback_raise', {
    walletProfiles: [{ address: 'C', scoreFallback: true, isCreator: true, source: 'realtime', tokenCount: 1 }],
    holdingFactors: {}, walletScore: { strategy: 'v1', topN: 20, topNMode: 'all' },
    paramsOverride: { fallbackScore: 1.0 },
  });
  await addOp(fx, 'wallet.scoreTokenFromHolders', 'stfh_creator_already_high', {
    walletProfiles: [{ address: 'C', totalBnb: 80, avgBnb: 4, isCreator: true, source: 'realtime', tokenCount: 0 }],
    holdingFactors: {}, walletScore: { strategy: 'v1', topN: 20, topNMode: 'all' },
  });
  await addOp(fx, 'wallet.scoreTokenFromHolders', 'stfh_burner_thesis', {
    walletProfiles: [{ address: 'burn', tokenCount: 0, rawTotal: 0, source: 'realtime', totalBnb: 0, avgBnb: 0 }],
    holdingFactors: {}, walletScore: { strategy: 'v1', topN: 20, topNMode: 'all' },
  });
  await addOp(fx, 'wallet.scoreTokenFromHolders', 'stfh_empty', {
    walletProfiles: [], holdingFactors: {}, walletScore: { strategy: 'v1', topN: 20, topNMode: 'all' },
  });
  await addOp(fx, 'wallet.scoreTokenFromHolders', 'stfh_default_walletScore', {
    walletProfiles: [{ address: 'B', totalBnb: 0, avgBnb: 0 }], holdingFactors: {},
  });
  await addOp(fx, 'wallet.scoreTokenFromHolders', 'stfh_walletScore_null_throw', {
    walletProfiles: [], holdingFactors: {}, walletScore: null,
  });
  await addOp(fx, 'wallet.scoreTokenFromHolders', 'stfh_walletProfiles_undefined_throw', {
    holdingFactors: {}, walletScore: {},
  });
  await addOp(fx, 'wallet.scoreTokenFromHolders', 'stfh_bad_human_cap', {
    walletProfiles: [{ address: '0xAA', totalBnb: 80, avgBnb: 4 }],
    holdingFactors: {}, walletScore: { strategy: 'v1', topN: 20, topNMode: 'all' },
    badHuman: ['0xAA'],
  });
  await addOp(fx, 'wallet.scoreTokenFromHolders', 'stfh_bad_human_none', {
    walletProfiles: [{ address: '0xAA', totalBnb: 80, avgBnb: 4 }],
    holdingFactors: {}, walletScore: { strategy: 'v1', topN: 20, topNMode: 'all' }, badHuman: null,
  });
  return fx;
}

// ───────────── 12. nan-hooks ─────────────
async function fxNanHooks() {
  const fx = mkFixture('wallet-profile-builder-nan-hooks-001',
    'builder+scorer+normalize Q5 NaN/Inf/-0/字符串强制/Date.parse(number) 矩阵',
    'spec §8 Q5 / §6.2 / §0.3');
  // Date.parse via _normalizeTokenProfile
  for (const [name, val] of [
    ['number_1234', 1234], ['number_0', 0], ['number_neg', -5],
    ['iso', '2025-09-22T00:00:00.000Z'], ['bad', 'not-a-date'], ['numstr', '1758500000001'],
    ['empty', ''], ['null', null], ['undefined', undefined],
  ]) {
    await addOp(fx, 'wallet.normalizeTokenProfile', `nanh_norm_ft_${name}`, {
      r: { category: 'wash', profile: { first_tick_time: val } },
    });
  }
  await addOp(fx, 'wallet.normalizeTokenProfile', 'nanh_norm_bad_classified', {
    r: { category: 'wash', classified_at: 'bad', category_visible_at: 'bad', profile: { first_tick_time: 'bad' } },
  });
  await addOp(fx, 'wallet.normalizeTokenProfile', 'nanh_norm_classified_num', {
    r: { category: 'wash', classified_at: 1234, category_visible_at: 0, profile: {} },
  });
  await addOp(fx, 'wallet.normalizeTokenProfile', 'nanh_norm_top_category_fallback', {
    r: { category: '', profile: { category: 'quality', flash_crash_period: { peakTime: 1, floorTime: 2 }, violent_crash_blocks: [5], first_tick_time: 100 } },
  });
  await addOp(fx, 'wallet.normalizeTokenProfile', 'nanh_norm_profile_bad_shape', {
    r: { category: 'wash', profile: 'str' },
  });
  await addOp(fx, 'wallet.normalizeTokenProfile', 'nanh_norm_legacy_rfc_jsOnly', {
    r: { category: 'wash', profile: { first_tick_time: 'Mon, 01 Jan 2026 00:00:00 GMT' } },
  });
  // builder NaN/-0/Infinity
  const empty = tpMap([]);
  await addOp(fx, 'wallet.buildProfile', 'nanh_builder_nan_inf', {
    ticks: [
      tk('A', T0, 'buy', Infinity), tk('A', T0 + 1, 'buy', -Infinity), tk('A', T0 + 2, 'buy', NaN),
      tk('A', T0 + 3, 'buy', -0),
    ], tokenProfiles: empty, opts: { asOfMs: null },
  });
  await addOp(fx, 'wallet.buildProfile', 'nanh_builder_neg_amount_bucket', {
    ticks: [tk('A', T0, 'buy', -5)], tokenProfiles: empty, opts: { asOfMs: null },
  });
  await addOp(fx, 'wallet.buildProfile', 'nanh_builder_empty_token_skip', {
    ticks: [tk('', T0, 'buy', 1), tk(null, T0, 'buy', 1), tk(undefined, T0, 'buy', 1), tk('A', T0, 'buy', 1)],
    tokenProfiles: empty, opts: { asOfMs: null },
  });
  // etc (NaN matrix also in caps)
  return fx;
}

// ───────────── 13/14 CLI pure functions ─────────────
async function fxCliPure() {
  const fx = mkFixture('wallet-cli-pure-functions-001',
    'CLI 纯函数提取：bucketOf / walletKey / makeVisitor（过滤/--days NaN 通过/护栏/onTick 参数）',
    'spec §7.2 / §11 #13 / _test 无');
  await addOp(fx, 'wallet.walletKey', 'cli_wallet_sender', { tick: { sender_address: '0xS', trader_address: '0xT' } });
  await addOp(fx, 'wallet.walletKey', 'cli_wallet_trader_fallback', { tick: { sender_address: null, trader_address: '0xT' } });
  await addOp(fx, 'wallet.walletKey', 'cli_wallet_empty_sender_fallback', { tick: { sender_address: '', trader_address: '0xT' } });
  await addOp(fx, 'wallet.walletKey', 'cli_wallet_both_empty', { tick: { sender_address: '', trader_address: null } });
  await addOp(fx, 'wallet.walletKey', 'cli_wallet_missing', { tick: {} });
  const vt = [
    { id: 1, sender_address: '0xW', token_address: 'TOK', block_time: T0 },
    { id: 2, sender_address: null, token_address: 'TOK', block_time: T0 },
    { id: 3, sender_address: '0xW', token_address: null, block_time: T0 },
    { id: 4, sender_address: '0xW', token_address: 'TOK', price_outlier: true, block_time: T0 },
    { id: 5, sender_address: '0xW', token_address: 'TOK', price_outlier: 0, block_time: T0 },
    { id: 6, sender_address: '0xW', token_address: 'TOK', block_time: 'bad' },
  ];
  await addOp(fx, 'wallet.makeVisitor', 'cli_visitor_filters', { sinceMs: null, label: 'count', ticks: vt });
  await addOp(fx, 'wallet.makeVisitor', 'cli_visitor_days_window', {
    sinceMs: T0 + 1000, label: 'count',
    ticks: [tk('A', T0, 'buy', 0.1), tk('A', T0 + 1000, 'buy', 0.1), tk('A', T0 + 2000, 'buy', 0.1), tk('A', 'bad', 'buy', 0.1), tk('A', null, 'buy', 0.1)],
  });
  // guard (20M iterations) — slow-ish, executed once per recording
  await addOp(fx, 'wallet.visitorGuard', 'cli_visitor_guard', undefined);
  return fx;
}

async function fxCliNormalize() {
  const fx = mkFixture('wallet-cli-normalize-token-profile-001',
    'CLI normalizeTokenProfileRow：category 回落 / flash_crash_period / violent_crash_blocks / first_tick_time',
    'spec §7.2 / §11 #14');
  await addOp(fx, 'wallet.normalizeTokenProfileRow', 'normrow_top_category', {
    r: { category: 'wash', profile: { category: 'quality', flash_crash_period: { peakTime: 10, floorTime: 20 }, violent_crash_blocks: [5, 6], first_tick_time: T0 } },
  });
  await addOp(fx, 'wallet.normalizeTokenProfileRow', 'normrow_profile_category', {
    r: { category: '', profile: { category: 'quality' } },
  });
  await addOp(fx, 'wallet.normalizeTokenProfileRow', 'normrow_all_missing', { r: {} });
  await addOp(fx, 'wallet.normalizeTokenProfileRow', 'normrow_profile_nonobject', {
    r: { category: 'wash', profile: null },
  });
  await addOp(fx, 'wallet.normalizeTokenProfileRow', 'normrow_first_time_iso', {
    r: { profile: { first_tick_time: '2025-09-22T00:00:00.000Z' } },
  });
  await addOp(fx, 'wallet.normalizeTokenProfileRow', 'normrow_first_time_number', {
    r: { profile: { first_tick_time: T0 } },
  });
  await addOp(fx, 'wallet.normalizeTokenProfileRow', 'normrow_first_time_bad', {
    r: { profile: { first_tick_time: 'bad' } },
  });
  await addOp(fx, 'wallet.normalizeTokenProfileRow', 'normrow_first_time_null', {
    r: { profile: { first_tick_time: null } },
  });
  await addOp(fx, 'wallet.normalizeTokenProfileRow', 'normrow_first_time_zero', {
    r: { profile: { first_tick_time: 0 } },
  });
  await addOp(fx, 'wallet.normalizeTokenProfileRow', 'normrow_first_time_undefined', {
    r: { profile: { first_tick_time: undefined } },
  });
  return fx;
}

/// 11. wallet-tpa-batch-metrics-001
async function fxTpaBatchMetrics() {
  const fx = mkFixture('wallet-tpa-batch-metrics-001',
    'TpaGateService 真实 builder 直接调用：_buildProfileFromTicks(align/largeTradeBnb)/batch/client 无条件/cache/collectBreakdown wrapper/holderMetrics/scores',
    'spec §6 / §11 #11 / DIV-M5-005/006');
  // Basic wallet ticks for memory index
  const A = '0xaaaa000000000000000000000000000000000001';
  const B = '0xbbbb000000000000000000000000000000000002';
  const TOK = '0x7777000000000000000000000000000000000003';
  const ASOF = T0 + 600000;
  const ISO = (ms) => new Date(ms).toISOString();
  const tick = (addr, ts, side, bnb, tok = TOK, extra = {}) => Object.assign({
    id: Math.floor(ts / 1000), sender_address: addr, trader_address: null, token_address: tok,
    bnb_amount: bnb, price_usd: 1, trade_type: side, block_time: ISO(ts), block_number: 100,
  }, extra);
  const ticks = [
    tick(A, T0 + 1000, 'buy', 0.5), tick(A, T0 + 2000, 'sell', 0.2),
    tick(B, T0 + 3000, 'buy', 1.2), tick(B, T0 + 4000, 'buy', 0.1),
  ];
  const tokenProfiles = [
    [TOK, { category: 'quality', flashCrashPeriod: null, violentCrashBlocks: [], firstTickTime: T0, classifiedAtMs: T0 + 5000, categoryVisibleAtMs: T0 + 5000 }],
  ];
  const baseCfg = { walletScore: { enabled: true, params: { largeTradeBnb: 0.8 } } };

  // Scenario 1: align + real builder cachedOnly + pack/normalize + memory batch
  const s1 = {
    config: baseCfg,
    deps: { alignClassifiedAsOf: true },
    steps: [
      { op: 'presetCache', tokenProfiles },
      { op: 'setWalletTicksIndex', ticks },
      { op: 'buildProfileFromTicks', ticks, asOfMs: T0 + 4000, opts: { cachedOnly: true } },
      { op: 'buildProfileFromTicks', ticks, asOfMs: T0 + 5000, opts: { cachedOnly: true } },
      { op: 'buildProfileFromTicks', ticks, asOfMs: 0, opts: { cachedOnly: true } },
      { op: 'buildProfileFromTicks', ticks: [null], asOfMs: 0, opts: { cachedOnly: true } },
      { op: 'normalizeTokenProfile', r: { category: 'wash', profile: { first_tick_time: 'bad' } } },
      { op: 'normalizeTokenProfile', r: false },
      { op: 'packProfile', built: { tokenCount: 200, buckets: { total: 200 }, dustRatio: 0.5 } },
      { op: 'computeWalletProfilesBatch', holders: [{ address: A, net: 10 }, { address: B, net: 5 }], asOfTime: ASOF },
      { op: 'computeWalletProfilesBatch', holders: [{ address: A, net: 10 }], asOfTime: ASOF + 1000 },
      { op: 'state' },
    ],
  };
  await addOp(fx, 'wallet.tpaScenario', 'tpa_align_real_builder_and_batch_memory', s1);

  // Scenario 2: getClient throwing getter even all cache hit; throwing client object untouched on cache hit
  const cachedProfile = { rawTotal: 1, tokenCount: 1, totalBnb: 10, avgBnb: 1, buyCount: 2, sellCount: 1, badAction: false };
  const s2 = {
    config: baseCfg,
    steps: [
      { op: 'presetCache', walletProfiles: [[A, { ts: ASOF - 100, profile: cachedProfile }]], tokenProfiles },
      { op: 'setWalletTicksIndex', ticks },
      { op: 'computeWalletProfilesBatch', holders: [{ address: A, net: 10 }], asOfTime: ASOF },
      { op: 'setGetClientMode', mode: 'getterThrow' },
      { op: 'computeWalletProfilesBatch', holders: [{ address: A, net: 10 }], asOfTime: ASOF },
      { op: 'state' },
    ],
  };
  await addOp(fx, 'wallet.tpaScenario', 'tpa_batch_unconditional_client_cache_hit', s2);

  // Scenario 3: DB tier batch + computeWalletProfile collectBreakdown wrapper quirk + fetchAndBuildProfile
  const C = '0xcccc000000000000000000000000000000000004';
  const D = '0xdddd000000000000000000000000000000000005';
  const dbSpec = {
    tables: {
      wss_price_ticks: {
        rows: [
          { id: 1, sender_address: A, trader_address: null, token_address: TOK, bnb_amount: 0.5, price_usd: 1, trade_type: 'buy', block_time: ISO(T0 + 1000), block_number: 100 },
          { id: 2, sender_address: null, trader_address: A, token_address: TOK, bnb_amount: 0.2, price_usd: 1, trade_type: 'sell', block_time: ISO(T0 + 2000), block_number: 101 },
          { id: 3, sender_address: B, trader_address: null, token_address: TOK, bnb_amount: 1.2, price_usd: 1, trade_type: 'buy', block_time: ISO(T0 + 3000), block_number: 102 },
          { id: 4, sender_address: C, trader_address: null, token_address: TOK, bnb_amount: 0.7, price_usd: 1, trade_type: 'buy', block_time: ISO(T0 + 4000), block_number: 103 },
          { id: 5, sender_address: C, trader_address: null, token_address: TOK, bnb_amount: 0.3, price_usd: 1, trade_type: 'sell', block_time: ISO(T0 + 5000), block_number: 104 },
          { id: 6, sender_address: D, trader_address: null, token_address: TOK, bnb_amount: 0.4, price_usd: 1, trade_type: 'buy', block_time: ISO(T0 + 6000), block_number: 105 },
        ],
      },
      token_profiles: {
        rows: [{ token_address: TOK, category: 'quality', profile: { first_tick_time: ISO(T0), flash_crash_period: null, violent_crash_blocks: [] } }],
      },
    },
  };
  const s3 = {
    config: baseCfg,
    steps: [
      { op: 'computeWalletProfilesBatch', holders: [{ address: A, net: 10 }, { address: B, net: 5 }], asOfTime: ASOF, db: dbSpec, maxQueries: 12 },
      { op: 'computeWalletProfile', address: C, asOfTime: ASOF, opts: { collectBreakdown: true }, db: dbSpec, maxQueries: 12 },
      { op: 'computeWalletProfile', address: C, asOfTime: ASOF, opts: { collectBreakdown: true } },
      { op: 'computeWalletProfile', address: D, asOfTime: ASOF, db: dbSpec, maxQueries: 12 },
      { op: 'computeWalletProfile', address: D, asOfTime: ASOF + 10, db: dbSpec, maxQueries: 12 },
      { op: 'fetchAndBuildProfile', address: C, asOfTime: ASOF + 20, opts: { collectBreakdown: true }, db: dbSpec, maxQueries: 12 },
      { op: 'fetchAndBuildProfile', address: D, asOfTime: ASOF + 30, db: dbSpec, maxQueries: 12 },
      { op: 'state' },
    ],
  };
  await addOp(fx, 'wallet.tpaScenario', 'tpa_db_profile_and_collect_breakdown_quirk', s3);

  // Scenario 3b: real _buildProfileFromTicks with alignClassifiedAsOf (visible / NaN retains / asOf=0 skip)
  const TOK2 = '0x7777000000000000000000000000000000000009';
  const alignTicks = [
    tick(A, T0 + 1000, 'buy', 0.5, TOK, { id: 11 }),
    tick(A, T0 + 1500, 'buy', 0.5, TOK2, { id: 12 }),
  ];
  const alignProfiles = [
    [TOK, { category: 'wash', flashCrashPeriod: null, violentCrashBlocks: [], firstTickTime: T0, classifiedAtMs: T0 + 5000, categoryVisibleAtMs: T0 + 5000 }],
    [TOK2, { category: 'wash', flashCrashPeriod: null, violentCrashBlocks: [], firstTickTime: T0, classifiedAtMs: NaN, categoryVisibleAtMs: NaN }],
  ];
  const s3b = {
    config: baseCfg,
    deps: { alignClassifiedAsOf: true },
    steps: [
      { op: 'presetCache', tokenProfiles: alignProfiles },
      { op: 'buildProfileFromTicks', ticks: alignTicks, asOfMs: T0 + 4000, opts: { cachedOnly: true } },
      { op: 'buildProfileFromTicks', ticks: alignTicks, asOfMs: T0 + 5000, opts: { cachedOnly: true } },
      { op: 'buildProfileFromTicks', ticks: alignTicks, asOfMs: 0, opts: { cachedOnly: true } },
    ],
  };
  await addOp(fx, 'wallet.tpaScenario', 'tpa_align_visibility_and_nan_retain', s3b);

  // Scenario 4: computeHolderMetrics + computeWalletScores + bad_human snapshot via evaluate? (direct metrics)
  const s4 = {
    config: {
      walletScore: { enabled: true, params: {} },
      gmgnFilter: { enabled: false, exemptPct: 60 },
      conviction: { enabled: false },
    },
    steps: [
      { op: 'presetCache', tokenProfiles },
      { op: 'setWalletTicksIndex', ticks },
      { op: 'computeHolderMetrics',
        topHolders: [{ address: A, net: 10 }, { address: B, net: 5 }],
        faState: { walletNetTokens: [[A, 10], [B, 5]], creatorAddress: A, totalSupply: 1e9, totalBuyTokens: 100000, totalSellTokens: 40000 },
        asOfTime: ASOF },
      { op: 'computeWalletScores',
        walletProfiles: [{ address: A, score: 3, floatPct: 60, netTokens: 10 }, { address: B, score: 1, floatPct: 40, netTokens: 5 }],
        holdingFactors: { TPAPre_walletHoldingPct: 5 } },
      { op: 'setBadHuman', addresses: [A] },
      { op: 'computeHolderMetrics',
        topHolders: [{ address: A, net: 10 }, { address: B, net: 5 }],
        faState: { walletNetTokens: [[A, 10], [B, 5]], creatorAddress: B, totalSupply: 1e9, totalBuyTokens: 100000, totalSellTokens: 40000 },
        asOfTime: ASOF + 5 },
      { op: 'setBadHuman', addresses: null },
      { op: 'computeHolderMetrics',
        topHolders: [{ address: A, net: 10 }, { address: B, net: 5 }],
        faState: { walletNetTokens: [[A, 10], [B, 5]], creatorAddress: null, totalSupply: 1e9, totalBuyTokens: 100000, totalSellTokens: 40000 },
        asOfTime: ASOF + 10 },
      { op: 'state' },
    ],
  };
  await addOp(fx, 'wallet.tpaScenario', 'tpa_holder_metrics_scores_and_bad_human', s4);

  // Scenario 5: walletScore null O-3 via holderMetrics error
  const s5 = {
    config: { walletScore: null },
    steps: [
      { op: 'presetCache', tokenProfiles },
      { op: 'setWalletTicksIndex', ticks },
      { op: 'computeHolderMetrics',
        topHolders: [{ address: A, net: 10 }],
        faState: { walletNetTokens: [[A, 10]], creatorAddress: null, totalSupply: 1e9 },
        asOfTime: ASOF },
    ],
  };
  await addOp(fx, 'wallet.tpaScenario', 'tpa_holder_metrics_walletScore_null', s5);

  return fx;
}


// ───────────── CLI fixtures (#15-#19) ─────────────

const SANDBOX = path.join(ROOT, 'scripts', 'rust-parity', 'm3-wallet-cli-sandbox.cjs');
const CLI_SCRIPT = path.join(ROOT, 'scripts', 'build-wallet-profiles.cjs');
const PARSE_JS = require(path.join(ROOT, 'scripts', 'daily-model-update', 'lib', 'parse.js'));

const ISO = (ms) => new Date(ms).toISOString();
const CLI_T0 = 1760000000000;
const W1 = '0xaaaa000000000000000000000000000000000101';
const W2 = '0xbbbb000000000000000000000000000000000102';
const W3 = '0xcccc000000000000000000000000000000000103';

function normCwdLines(lines, dirs) {
  const ordered = dirs.filter(Boolean).slice().sort((a, b) => b.length - a.length);
  return lines.map((l) => {
    let out = l;
    for (const d of ordered) {
      out = out.split(d).join('<CWD>');
    }
    return out;
  });
}

function runCliSpec(spec) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wallet-cli-'));
  const runDir = path.join(tmp, 'run');
  fs.mkdirSync(runDir, { recursive: true });
  const specPath = path.join(tmp, 'spec.json');
  const capPath = path.join(tmp, 'capture.json');
  fs.writeFileSync(specPath, JSON.stringify(spec));
  const res = spawnSync(process.execPath, [CLI_SCRIPT, ...(spec.args || [])], {
    cwd: runDir,
    env: Object.assign({}, process.env, {
      NODE_OPTIONS: `--require ${SANDBOX}`,
      WALLET_SANDBOX_SPEC: specPath,
      WALLET_SANDBOX_CAPTURE: capPath,
    }),
    encoding: 'utf8',
    timeout: 60000,
  });
  let cap = {};
  if (fs.existsSync(capPath)) {
    try { cap = decode(JSON.parse(fs.readFileSync(capPath, 'utf8'))); } catch (_) { cap = {}; }
  }
  const realDir = fs.realpathSync(runDir);
  const dirs = [runDir, realDir];
  const stdout = normCwdLines(cap.stdout || [], dirs);
  const stderr = normCwdLines(cap.stderr || [], dirs);
  let errorMessage = null;
  if (cap.uncaughtMessage) errorMessage = normCwdLines([cap.uncaughtMessage], dirs)[0];
  else {
    const line = stderr.find((l) => l.startsWith('build-wallet-profiles 失败: '));
    if (line) errorMessage = line.slice('build-wallet-profiles 失败: '.length);
    else if (res.status !== 0) errorMessage = (stderr.join('\n') || res.error ? String(res.error || stderr.join('\n')) : 'exit ' + res.status);
  }
  const spillDir = path.join(runDir, 'data', 'offline-cache', '_spill');
  const ckpt = path.join(runDir, 'data', 'offline-cache', '_build_rows_checkpoint.jsonl.gz');
  const parsed = PARSE_JS.parseWalletProfilesRun(stdout.join('\n'));
  const out = {
    exitCode: res.status,
    stdout,
    errorMessage,
    upserts: cap.upserts || [],
    attempts: cap.attempts || { ticksPage: 0, maxId: 0, tokenProfiles: 0, upsert: 0 },
    sleeps: cap.sleeps || [],
    pageAfterIds: cap.pageAfterIds || [],
    bucketFiles: cap.bucketFiles || [],
    checkpointRemoved: cap.checkpointRemoved !== undefined ? cap.checkpointRemoved : null,
    offlineCacheRemoved: !!cap.offlineCacheRemoved,
    spillDirExistsAfter: fs.existsSync(spillDir),
    checkpointExistsAfter: fs.existsSync(ckpt),
    parsed,
  };
  fs.rmSync(tmp, { recursive: true, force: true });
  return out;
}

function cliFx(id, description, args, spec, notes) {
  const fullSpec = Object.assign({ clock: CLI_T0, args }, spec);
  let got;
  try { got = runCliSpec(fullSpec); } catch (e) { console.error('cli scenario failed:', id, e && e.stack || e); process.exit(1); }
  const expect = encode(got);
  validateEncoded(expect);
  return { id, description, args, spec: encode(fullSpec), expect, notes: notes || null };
}

function cliTickRow(id, wallet, tok, ts, side, bnb, extra = {}) {
  return Object.assign({
    id, sender_address: wallet, trader_address: null, token_address: tok, trade_type: side,
    bnb_amount: bnb, price_usd: 1, block_number: 100 + id, block_time: ISO(ts),
  }, extra);
}

async function buildCliFixtures() {
  const out = [];
  const PA = 'TOK_A_00000000000000000000000000000001';
  const PB = 'TOK_B_00000000000000000000000000000002';

  // #15 pipeline
  const pTicks = [
    cliTickRow(1, W1, PA, CLI_T0 - 200000, 'buy', 0.5),
    cliTickRow(2, null, PA, CLI_T0 - 150000, 'sell', 0.3, { sender_address: null, trader_address: W1 }),
    cliTickRow(3, W1, PB, CLI_T0 - 100000, 'buy', 0.7, { price_usd: undefined, block_number: undefined }),
    cliTickRow(4, W2, PA, CLI_T0 - 90000, 'buy', 0.2),
    cliTickRow(5, W2, PA, CLI_T0 - 80000, 'other', 0.1),
  ];
  const pTokenProfiles = [
    { token_address: PA, category: 'wash', profile: { first_tick_time: ISO(CLI_T0 - 250000), flash_crash_period: { peakTime: CLI_T0 - 160000, floorTime: CLI_T0 - 140000 }, violent_crash_blocks: [101] } },
    { token_address: PB, category: 'quality', profile: { first_tick_time: ISO(CLI_T0 - 120000), flash_crash_period: null, violent_crash_blocks: [] } },
  ];
  out.push(cliFx('wallet-cli-pipeline-001',
    'CLI 全流程：阶段1/2/3/4/5 协议行、HF 阈值、三特性挂载、spill undefined→null、data_through/computed_at/updated_at 固定 Clock、upsert 行、checkpoint/offline cache 清理',
    ['--threshold', '3'],
    { ticks: pTicks, tokenProfiles: pTokenProfiles, existingOfflineCache: true }));

  // days window + NaN pass + data_through 1970
  const dTicks = [
    cliTickRow(1, W1, PA, CLI_T0 - 15 * 86400000, 'buy', 0.5),
    cliTickRow(2, W1, PA, CLI_T0 - 86400000, 'buy', 0.5),
    cliTickRow(3, W2, PA, CLI_T0 - 1000, 'buy', 0.5, { block_time: 'bad' }),
    cliTickRow(4, W3, PA, CLI_T0 - 1000, 'buy', 0.5, { block_time: null }),
  ];
  out.push(cliFx('wallet-cli-pipeline-days-window-001',
    '--days 14 行过滤（bt<since 跳过、等于保留、NaN 通过）+ data_through 全非法时间→1970',
    ['--threshold', '1', '--days', '14'],
    { ticks: dTicks, tokenProfiles: [] }));

  // dry-run
  out.push(cliFx('wallet-cli-pipeline-dryrun-001',
    '--dry-run：阶段4 后清 spill，无 upsert/无 checkpoint，日志逐字',
    ['--threshold', '2', '--dry-run'],
    { ticks: pTicks.slice(0, 4), tokenProfiles: pTokenProfiles.slice(0, 1), existingSpillStale: true }));

  // resume
  const resumeRows = [
    { address: W1, data_through: ISO(CLI_T0 - 1000), computed_at: ISO(CLI_T0), profile: { tokenCount: 1, totalBnb: 1.5, badCount14d: 0, lowLevelBadAction: { buy: {}, sell: {} }, goodAction: { buy: {} }, tinyLevelBadAction: { buy: {}, sell: {} } }, updated_at: ISO(CLI_T0) },
    { address: W2, data_through: ISO(CLI_T0 - 2000), computed_at: ISO(CLI_T0), profile: { tokenCount: 2, totalBnb: 0.5, badCount14d: 0, lowLevelBadAction: { buy: {}, sell: {} }, goodAction: { buy: {} }, tinyLevelBadAction: { buy: {}, sell: {} } }, updated_at: ISO(CLI_T0) },
  ];
  out.push(cliFx('wallet-cli-pipeline-resume-001',
    '--resume：从 checkpoint 读回直接 upsert，清 offline cache/checkpoint',
    ['--resume'],
    { ticks: [], tokenProfiles: [], existingCheckpoint: resumeRows, existingOfflineCache: true }));

  // #16 spill buckets 64 (dry-run, no upserts payload)
  const manyTicks = [];
  const manyAddrs = [];
  for (let i = 0; i < 512; i++) {
    const addr = '0x' + i.toString(16).padStart(40, '0');
    manyAddrs.push(addr);
    manyTicks.push({
      id: i + 1, sender_address: addr, trader_address: null, token_address: PA, trade_type: 'buy',
      bnb_amount: 0.1, price_usd: 1, block_number: i + 1, block_time: ISO(CLI_T0 - 1000 + i),
    });
  }
  out.push(cliFx('wallet-cli-spill-buckets-001',
    '64 桶 spill：7 列紧凑数组（undefined→null）、64 桶分布与 bucketOf 一致、桶处理完删除、dry-run 清 spill',
    ['--threshold', '1', '--dry-run'],
    { ticks: manyTicks, tokenProfiles: [] }));

  // #17 retries
  out.push(cliFx('wallet-cli-retry-001',
    '重试：ticksPage 6 次退避 1/2/4/8/16s + 页间 200ms；token_profiles 6 次；upsert 3 次退避 1s/2s',
    ['--threshold', '1'],
    {
      ticks: [cliTickRow(1, W1, PA, CLI_T0 - 1000, 'buy', 0.5)],
      tokenProfiles: [{ token_address: PA, category: 'quality', profile: { first_tick_time: ISO(CLI_T0 - 2000) } }],
      failures: {
        ticksPage: { failTimes: 1, message: 'tick transient' },
        tokenProfiles: { failTimes: 1, message: 'tp transient' },
        upsert: { failTimes: 2, message: 'upsert transient' },
      },
    }));
  out.push(cliFx('wallet-cli-retry-final-fail-001',
    'ticksPage 6 次耗尽 → 抛错（退避 1/2/4/8/16s）',
    ['--threshold', '1'],
    {
      ticks: [cliTickRow(1, W1, PA, CLI_T0 - 1000, 'buy', 0.5)],
      tokenProfiles: [],
      failures: { ticksPage: { failTimes: 6, message: 'down' } },
    }));
  out.push(cliFx('wallet-cli-upsert-retry-fail-001',
    'upsert 3 次耗尽 → 抛 upsert 失败 batch@0 文案',
    ['--threshold', '1'],
    {
      ticks: [cliTickRow(1, W1, PA, CLI_T0 - 1000, 'buy', 0.5)],
      tokenProfiles: [],
      failures: { upsert: { failTimes: 3, message: 'db down' } },
    }));
  {
    const cacheRows = [cliTickRow(1, W1, PA, CLI_T0 - 1000, 'buy', 0.5)];
    out.push(cliFx('wallet-cli-dbmax-retry-fresh-001',
      'maxId 校验失败重试（6 次退避）+ FRESH 复用缓存零 fetchPage',
      ['--threshold', '1'],
      {
        ticks: cacheRows,
        existingTickCache: { rows: cacheRows },
        tokenProfiles: [],
        failures: { maxId: { failTimes: 1, message: 'maxid transient' } },
      }));
  }

  {
    const oldRow = cliTickRow(1, W1, PA, CLI_T0 - 5000, 'buy', 0.5);
    const newRows = [
      cliTickRow(2, W1, PA, CLI_T0 - 4000, 'buy', 0.5),
      cliTickRow(3, W1, PA, CLI_T0 - 3000, 'sell', 0.2),
    ];
    out.push(cliFx('wallet-cli-pipeline-stale-cache-001',
      '预存旧 tick cache（maxId=1）→ 阶段1 STALE 增量重写 → 阶段2 FRESH → 画像含全部 3 行',
      ['--threshold', '3'],
      {
        ticks: [oldRow, ...newRows],
        existingTickCache: { rows: [oldRow], maxId: 1 },
        tokenProfiles: [],
      }));
  }

  // #18 args
  const argTicks = [cliTickRow(1, W1, PA, CLI_T0 - 1000, 'buy', 0.5)];
  const argSpecs = [
    ['wallet-cli-args-dryrun-false', '--dry-run false 关闭 dry-run（执行 upsert）', ['--threshold', '1', '--dry-run', 'false'], { ticks: argTicks, tokenProfiles: [] }],
    ['wallet-cli-args-resume-false', '--resume false 关闭 resume（正常流程）', ['--threshold', '1', '--resume', 'false'], { ticks: argTicks, tokenProfiles: [] }],
    ['wallet-cli-args-dryrun-true', '--dry-run true 生效', ['--threshold', '1', '--dry-run', 'true'], { ticks: argTicks, tokenProfiles: [] }],
    ['wallet-cli-args-threshold-abc', '--threshold abc fail-fast', ['--threshold', 'abc'], { ticks: [], tokenProfiles: [] }],
    ['wallet-cli-args-threshold-missing-value', '--threshold 无值 → true → 非法', ['--threshold'], { ticks: [], tokenProfiles: [] }],
    ['wallet-cli-args-threshold-zero', '--threshold 0 fail-fast', ['--threshold', '0'], { ticks: [], tokenProfiles: [] }],
    ['wallet-cli-args-days-zero', '--days 0 fail-fast', ['--days', '0'], { ticks: [], tokenProfiles: [] }],
    ['wallet-cli-args-days-abc', '--days abc fail-fast', ['--days', 'abc'], { ticks: [], tokenProfiles: [] }],
    ['wallet-cli-args-days-missing-value', '--days 无值 → DAYS null（全历史）', ['--days', '--threshold', '1'], { ticks: argTicks, tokenProfiles: [] }],
    ['wallet-cli-args-threshold-float', '--threshold 3.9 parseInt→3', ['--threshold', '3.9'], { ticks: argTicks, tokenProfiles: [] }],
    ['wallet-cli-args-resume-no-ckpt', '--resume 无 checkpoint 报错文案', ['--resume'], { ticks: [], tokenProfiles: [] }],
  ];
  for (const [id, desc, args, rest] of argSpecs) {
    out.push(cliFx(id, desc, args, rest));
  }

  return out;
}

// ───────────── tick cache state machine fixtures (#19) ─────────────

function tcRow(id, extra = {}) {
  return Object.assign({ id, token_address: 'TOK', trade_type: 'buy', bnb_amount: 0.1, block_time: ISO(CLI_T0 - 1000 + id), block_number: id }, extra);
}
function tcRows(n, start = 1) {
  const a = [];
  for (let i = start; i < start + n; i++) a.push(tcRow(i));
  return a;
}

async function buildTickCacheFixtures() {
  const out = [];
  const add = async (id, description, steps) => {
    const spec = { clock: CLI_T0, steps };
    let expect;
    try { expect = encode(await H.runTickCacheScenario(spec)); } catch (e) { console.error('tick-cache scenario failed:', id, e && e.stack || e); process.exit(1); }
    validateEncoded(expect);
    out.push({ id, description, spec: encode(spec), expect });
  };
  await add('tick-cache-miss-then-fresh', 'MISS 全量拉取写 cache/meta → FRESH 只读复用', [
    { op: 'forEachTick', dbMax: { kind: 'ok', value: 2 }, pages: [[tcRow(1), tcRow(2)]], columnsTag: 'tag' },
    { op: 'state' },
    { op: 'forEachTick', dbMax: { kind: 'ok', value: 2 }, pages: [], columnsTag: 'tag' },
    { op: 'state' },
  ]);
  await add('tick-cache-stale-rewrite', 'STALE：旧行透传 + 增量拉取 → maxId 推进', [
    { op: 'writeCache', rows: [tcRow(1), tcRow(2)], meta: { maxId: 2, rows: 2, columnsTag: 'tag' } },
    { op: 'forEachTick', dbMax: { kind: 'ok', value: 4 }, pages: [[tcRow(3), tcRow(4)]], columnsTag: 'tag' },
    { op: 'state' },
  ]);
  await add('tick-cache-stale-old-corrupt', 'STALE 旧行读损坏 → 删 cache + 原错抛出', [
    { op: 'writeCorrupt', meta: { maxId: 2, rows: 2, columnsTag: 'tag' } },
    { op: 'forEachTick', dbMax: { kind: 'ok', value: 4 }, pages: [[tcRow(3)]], columnsTag: 'tag' },
    { op: 'state' },
  ]);
  await add('tick-cache-fresh-corrupt', 'FRESH 读损坏 → 删 cache + 包装文案 throw', [
    { op: 'writeCorrupt', meta: { maxId: 2, rows: 2, columnsTag: 'tag' } },
    { op: 'forEachTick', dbMax: { kind: 'ok', value: 2 }, pages: [], columnsTag: 'tag' },
    { op: 'state' },
  ]);
  await add('tick-cache-stale-incremental-fail', 'STALE 增量失败 → 清 tmp、保留原 cache/meta', [
    { op: 'writeCache', rows: [tcRow(1), tcRow(2)], meta: { maxId: 2, rows: 2, columnsTag: 'tag' } },
    { op: 'forEachTick', dbMax: { kind: 'ok', value: 4 }, pages: [[tcRow(3)]], columnsTag: 'tag', failPageAt: 1, pageErrorMessage: 'inc boom' },
    { op: 'state' },
  ]);
  await add('tick-cache-miss-missing-data', 'MISS 触发①：data 缺失（meta 在）→ 删缓存全量重拉', [
    { op: 'writeCache', rows: [tcRow(1)], meta: { maxId: 1, rows: 1, columnsTag: 'tag' }, removeData: true },
    { op: 'forEachTick', dbMax: { kind: 'ok', value: 2 }, pages: [[tcRow(1), tcRow(2)]], columnsTag: 'tag' },
    { op: 'state' },
  ]);
  await add('tick-cache-miss-invalid-meta', 'MISS 触发②：meta 非法（缺 maxId）→ 全量重拉', [
    { op: 'writeCache', rows: [tcRow(1)], meta: { maxId: '__missing__', rows: 1, columnsTag: 'tag' } },
    { op: 'forEachTick', dbMax: { kind: 'ok', value: 2 }, pages: [[tcRow(1), tcRow(2)]], columnsTag: 'tag' },
    { op: 'state' },
  ]);
  await add('tick-cache-miss-meta-malformed', 'MISS 触发②：meta JSON 损坏 → 全量重拉', [
    { op: 'writeCache', rows: [tcRow(1)], meta: { malformed: 'not json' } },
    { op: 'forEachTick', dbMax: { kind: 'ok', value: 2 }, pages: [[tcRow(1), tcRow(2)]], columnsTag: 'tag' },
    { op: 'state' },
  ]);
  await add('tick-cache-miss-size-mismatch', 'MISS 触发③：gzipBytes 与文件 size 不匹配 → 全量重拉', [
    { op: 'writeCache', rows: [tcRow(1)], meta: { maxId: 1, rows: 1, columnsTag: 'tag', sizeDelta: 5 } },
    { op: 'forEachTick', dbMax: { kind: 'ok', value: 2 }, pages: [[tcRow(1), tcRow(2)]], columnsTag: 'tag' },
    { op: 'state' },
  ]);
  await add('tick-cache-miss-columns-drift', 'MISS 触发④：columnsTag 漂移 → 全量重拉', [
    { op: 'writeCache', rows: [tcRow(1)], meta: { maxId: 1, rows: 1, columnsTag: 'old' } },
    { op: 'forEachTick', dbMax: { kind: 'ok', value: 2 }, pages: [[tcRow(1), tcRow(2)]], columnsTag: 'tag' },
    { op: 'state' },
  ]);
  await add('tick-cache-dbnull-and-columnsTag-quirk', 'MISS 触发⑤：dbMax=null（漏传 columnsTag → meta null）→ 下次 columnsTag 漂移再全量拉', [
    { op: 'writeCache', rows: [tcRow(1)], meta: { maxId: 1, rows: 1, columnsTag: 'tag' } },
    { op: 'forEachTick', dbMax: { kind: 'ok', value: null }, pages: [[tcRow(1), tcRow(2)]], columnsTag: 'tag' },
    { op: 'state' },
    { op: 'forEachTick', dbMax: { kind: 'ok', value: 2 }, pages: [[tcRow(1), tcRow(2)]], columnsTag: 'tag' },
    { op: 'state' },
  ]);
  await add('tick-cache-miss-dbmax-regression', 'MISS 触发⑥：dbMax < meta.maxId（表回缩，漏传 columnsTag → meta null）', [
    { op: 'writeCache', rows: [tcRow(1), tcRow(2), tcRow(3), tcRow(4), tcRow(5)], meta: { maxId: 5, rows: 5, columnsTag: 'tag' } },
    { op: 'forEachTick', dbMax: { kind: 'ok', value: 3 }, pages: [[tcRow(1)]], columnsTag: 'tag' },
    { op: 'state' },
  ]);
  await add('tick-cache-dbmax-error-reuses-cache', 'dbMaxId 抛错 → 不重拉不删缓存，保守 FRESH 复用', [
    { op: 'writeCache', rows: [tcRow(1), tcRow(2)], meta: { maxId: 2, rows: 2, columnsTag: 'tag' } },
    { op: 'forEachTick', dbMax: { kind: 'err', message: 'boom' }, pages: [[tcRow(3)]], columnsTag: 'tag' },
    { op: 'state' },
  ]);
  await add('tick-cache-missing-id-miss', '全量拉取末行缺 id → tick 行缺 id throw + 清 tmp', [
    { op: 'forEachTick', dbMax: { kind: 'ok', value: 1 }, pages: [[{ token_address: 'x' }]], columnsTag: 'tag' },
    { op: 'state' },
  ]);
  await add('tick-cache-missing-id-incremental', '增量页末行缺 id → 增量 tick 行缺 id throw + 原 cache 保留', [
    { op: 'writeCache', rows: [tcRow(1), tcRow(2)], meta: { maxId: 2, rows: 2, columnsTag: 'tag' } },
    { op: 'forEachTick', dbMax: { kind: 'ok', value: 4 }, pages: [[tcRow(3), { token_address: 'x' }]], columnsTag: 'tag' },
    { op: 'state' },
  ]);
  await add('tick-cache-gap-rhythm-fresh-2005', 'onPageGap 节律：FRESH 2005 行 → 每 2000 行 1 次', [
    { op: 'writeCache', rows: tcRows(2005), meta: { maxId: 2005, rows: 2005, columnsTag: 'tag' }, compact: true },
    { op: 'forEachTick', dbMax: { kind: 'ok', value: 2005 }, pages: [], columnsTag: 'tag', observeGap: true },
    { op: 'state', compact: true },
  ]);
  await add('tick-cache-gap-rhythm-stale', 'onPageGap 节律：STALE 旧行 2005 行(1次) + 增量 1 页(1次) = 2', [
    { op: 'writeCache', rows: tcRows(2005), meta: { maxId: 2005, rows: 2005, columnsTag: 'tag' }, compact: true },
    { op: 'forEachTick', dbMax: { kind: 'ok', value: 2006 }, pages: [[tcRow(2006)]], columnsTag: 'tag', observeGap: true },
    { op: 'state', compact: true },
  ]);
  await add('tick-cache-clear', 'clear() 删 data+meta', [
    { op: 'writeCache', rows: [tcRow(1)], meta: { maxId: 1, rows: 1, columnsTag: 'tag' } },
    { op: 'clear' },
    { op: 'state' },
  ]);
  await add('tick-cache-fresh-visit-throw', 'FRESH visit throw → 删缓存 + 包装文案', [
    { op: 'writeCache', rows: [tcRow(1), tcRow(2)], meta: { maxId: 2, rows: 2, columnsTag: 'tag' } },
    { op: 'forEachTick', dbMax: { kind: 'ok', value: 2 }, pages: [], columnsTag: 'tag', visitThrowAtId: 2, visitErrorMessage: 'visit boom' },
    { op: 'state' },
  ]);
  await add('tick-cache-stale-old-visit-throw', 'STALE 旧行 visit throw → 删缓存 + 原错抛出', [
    { op: 'writeCache', rows: [tcRow(1), tcRow(2)], meta: { maxId: 2, rows: 2, columnsTag: 'tag' } },
    { op: 'forEachTick', dbMax: { kind: 'ok', value: 4 }, pages: [[tcRow(3)]], columnsTag: 'tag', visitThrowAtId: 2, visitErrorMessage: 'visit boom' },
    { op: 'state' },
  ]);
  return out;
}

// ───────────── assemble ─────────────
async function buildPureFixtures() {
  const fxs = [];
  fxs.push(await fxBuilderBasic());
  fxs.push(await fxBuilderBadAction());
  fxs.push(await fxBuilderMerge());
  fxs.push(await fxBuilderEdges());
  fxs.push(await fxCompaction());
  fxs.push(await fxObservable());
  fxs.push(await fxScorerParams());
  fxs.push(await fxScorerCaps());
  fxs.push(await fxScorerZhuang());
  fxs.push(await fxScorerAggregate());
  fxs.push(await fxTpaBatchMetrics());
  fxs.push(await fxNanHooks());
  fxs.push(await fxCliPure());
  fxs.push(await fxCliNormalize());
  return fxs;
}

async function main() {
  const args = process.argv.slice(2);
  const optIdx = args.indexOf('--out');
  const outPath = optIdx !== -1 && args[optIdx + 1] ? path.resolve(args[optIdx + 1]) : DEFAULT_OUT;
  const check = args.includes('--check');
  const selfCheck = args.includes('--self-check');

  const fixtures = await buildPureFixtures();
  const cliFixtures = args.includes('--pure-only') ? [] : await buildCliFixtures();
  const tickCacheFixtures = args.includes('--pure-only') ? [] : await buildTickCacheFixtures();

  // source shas
  const sourceSha256 = {};
  for (const rel of SOURCE_FILES) {
    sourceSha256[rel] = sha256Hex(fs.readFileSync(path.join(ROOT, rel)));
  }
  const specSha256 = sha256Hex(fs.readFileSync(path.join(ROOT, SPEC_REL)));

  // jsOnly expectIds (Value-layer / non-mutating divergence cases)
  const jsOnlyExpectIds = new Set([
    'merge_frozen_jsOnly',
    'merge_primitive_offline_jsOnly',
    'merge_input_mutation_jsOnly',
    'merge_ll_identity_o_jsOnly',
    'merge_ll_identity_i_jsOnly',
    'merge_ll_identity_none_jsOnly',
    'export_frozen_flags_jsOnly',
    'nanh_norm_legacy_rfc_jsOnly',
  ]);

  const expectIds = [];
  let opCount = 0;
  for (const fx of fixtures) {
    for (const op of fx.ops) {
      if (!Object.prototype.hasOwnProperty.call(fx.expect, op.expectId)) {
        throw new Error(`missing expect for ${fx.id}:${op.expectId}`);
      }
      if (expectIds.includes(op.expectId)) throw new Error(`duplicate expectId ${op.expectId}`);
      expectIds.push(op.expectId);
      opCount += 1;
    }
  }

  const doc = {
    schemaVersion: 1,
    file: 'wallet-profile-scoring.json',
    module: 'richer-analysis::wallet',
    jsModule: [
      'src/services/wallet-profile-builder.js',
      'src/services/wallet-scorer.js',
      'src/services/low-level-bad-action.js',
      'src/services/tiny-level-bad-action.js',
      'src/services/good-action.js',
      'src/market-analysis/tpa-gate.js',
      'scripts/build-wallet-profiles.cjs',
    ],
    baselineCommit: BASELINE_COMMIT,
    nodeVersion: process.version,
    generatedBy: GENERATED_BY,
    spec: SPEC_REL,
    specSha256,
    sourceSha256,
    clock: { tz: 'UTC', frozenNowMs: H.FROZEN_NOW_MS, note: '纯函数不取钟；CLI 沙箱固定 Date.now/new Date()' },
    encoding: 'scripts/rust-parity/core-fixture-codec.cjs',
    tolerance: {
      nonFloat: 'exact',
      floatAbs: 1e-9,
      floatRel: 1e-9,
      note: '浮点 abs/rel ≤1e-9；缺失 ≠ null ≠ $jsUndefined；数组顺序敏感；对象键序无关',
    },
    jsOnlyExpectIds: [...jsOnlyExpectIds],
    expectIds,
    fixtures,
    cliFixtures,
    tickCacheFixtures,
  };

  if (selfCheck) {
    let bad = 0;
    for (const fx of fixtures) {
      // decode expect from encoded doc form round-trip? replay uses encoded expect values
      const r = await H.replayFixture(fx);
      if (!r.same) {
        bad += 1;
        console.error(`self-check fail ${fx.id}: ${JSON.stringify(r.diffs)}`);
      }
    }
    // ensure all expect values validateEncoded (pure + cli + tick cache)
    for (const fx of fixtures) {
      for (const k of Object.keys(fx.expect)) validateEncoded(fx.expect[k]);
    }
    for (const fx of cliFixtures) {
      validateEncoded(fx.expect);
      validateEncoded(fx.spec);
    }
    for (const fx of tickCacheFixtures) {
      validateEncoded(fx.expect);
      validateEncoded(fx.spec);
    }
    // re-run tick cache state machine oracle and byte-compare canonical steps
    for (const fx of tickCacheFixtures) {
      const again = encode(await H.runTickCacheScenario(fx.spec));
      if (JSON.stringify(again) !== JSON.stringify(fx.expect)) {
        bad += 1;
        console.error(`self-check fail tickCache ${fx.id}: nondeterministic`);
      }
    }
    // metadata sourceSha256 / specSha256 self-consistency
    for (const rel of SOURCE_FILES) {
      const actual = sha256Hex(fs.readFileSync(path.join(ROOT, rel)));
      if (sourceSha256[rel] !== actual) {
        bad += 1;
        console.error(`self-check fail sourceSha256 drift: ${rel}`);
      }
    }
    if (bad) process.exit(1);
    console.log(`self-check OK: ${fixtures.length} fixtures, ${opCount} ops, ${cliFixtures.length} cli, ${tickCacheFixtures.length} tickCache`);
  }

  const text = JSON.stringify(doc, null, 2) + '\n';
  if (check) {
    const existing = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : null;
    if (existing !== text) {
      console.error('--check: recorded fixture differs from on-disk file');
      process.exit(1);
    }
    console.log(`--check OK: ${outPath}`);
    return;
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, text);
  console.log(`wrote ${outPath}: fixtures=${fixtures.length} ops=${opCount} cli=${cliFixtures.length} tickCache=${tickCacheFixtures.length} bytes=${Buffer.byteLength(text)}`);
}

main().catch((e) => {
  console.error('record-m3-wallet-fixtures 失败:', e && e.stack ? e.stack : e);
  process.exit(1);
});
