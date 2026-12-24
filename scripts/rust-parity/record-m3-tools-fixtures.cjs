#!/usr/bin/env node
'use strict';
/**
 * M3 analysis-tools pure-lib JS oracle fixture 录制器
 * (spec docs/rust-migration/specs/tools/analysis-tools.md §6.1:
 *  tools.token_classifier / tools.cheat_fixtures_validate / tools.cheat_anchor_count /
 *  tools.cheat_obs_anchors / tools.buy_point_lib / tools.golden_dog_lib).
 *
 * 零 DB 零网络；所有 expected 来自真实 JS 模块执行（scripts/shared/token-classifier.js、
 * scripts/cheat-detection/lib.mjs、scripts/buy-point/lib.mjs、scripts/golden-dog-miss/lib.mjs）。
 * 编码统一 scripts/rust-parity/core-fixture-codec.cjs。
 *
 * 用法：
 *   node scripts/rust-parity/record-m3-tools-fixtures.cjs          # 录制
 *   node scripts/rust-parity/record-m3-tools-fixtures.cjs --check  # 重算并逐字节比对
 * 输出：rust/fixtures/analysis/tools/{token_classifier,cheat_regression_lib,buy_point_lib,golden_dog_lib}.json + index.json
 */
process.env.TZ = 'UTC';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'analysis', 'tools');
const SPEC_REL = 'docs/rust-migration/specs/tools/analysis-tools.md';
const BASELINE_COMMIT = '093732b3';
const GENERATED_BY = 'scripts/rust-parity/record-m3-tools-fixtures.cjs';

const codec = require('./core-fixture-codec.cjs');
const { encode } = codec;
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const REQ = (rel) => require(path.join(ROOT, rel));
const TC = REQ('scripts/shared/token-classifier.js');
const CONST = REQ('scripts/shared/classifier-constants.js');
const DAILY = REQ('scripts/daily-model-update/lib/parse.js');

// ESM modules via dynamic import (top-level async main).
let CHEAT, BP, GD, CE, PTR, ML;
let RUN_OBS_ANCHORS = null;

// Extract OBS_ANCHOR_KEYS + obsAnchors from scripts/cheat-detection/run.mjs source
// (run.mjs is an ESM entry; the pure mapping lives inline there, single source of truth).
function loadRunObsAnchors() {
  if (RUN_OBS_ANCHORS) return RUN_OBS_ANCHORS;
  const src = fs.readFileSync(path.join(ROOT, 'scripts/cheat-detection/run.mjs'), 'utf8');
  const start = src.indexOf('const OBS_ANCHOR_KEYS = [');
  if (start < 0) throw new Error('OBS_ANCHOR_KEYS anchor missing in run.mjs');
  const fnStart = src.indexOf('function obsAnchors', start);
  if (fnStart < 0) throw new Error('obsAnchors anchor missing in run.mjs');
  const fnEnd = src.indexOf('\n}', fnStart) + 2;
  const chunk = src.slice(start, fnEnd);
  const vm = require('vm');
  RUN_OBS_ANCHORS = vm.runInNewContext(`${chunk}\n;({ obsAnchors, OBS_ANCHOR_KEYS })`, {});
  return RUN_OBS_ANCHORS;
}

function o(ops, op, expectId, input) {
  const e = { op, expectId, input: input === undefined ? {} : input };
  ops.push(e);
  return ops;
}
function fx(id, description, sourceTest, ops, notes) {
  return { id, description, sourceTest, ops, notes: notes || null };
}

function expectOf(fn) {
  try {
    return encode(fn());
  } catch (e) {
    return encode(e);
  }
}

// ─────────────────────── token classifier cases ───────────────────────
function tk(ts, o = {}) {
  return {
    ts,
    isBuy: o.buy !== undefined ? o.buy : true,
    bnbAmount: o.bnb !== undefined ? o.bnb : 0.01,
    priceBnb: o.px !== undefined ? o.px : 1,
    priceUsd: o.usd !== undefined ? o.usd : 1,
    traderAddress: o.trader !== undefined ? o.trader : '0xAA',
    blockNumber: o.bn !== undefined ? o.bn : 1,
    priceReliable: o.reliable !== undefined ? o.reliable : true,
    ...(o.li !== undefined ? { logIndex: o.li } : {}),
  };
}

function baseMetrics(over = {}) {
  return {
    maxMarketCap: 5000,
    peakTimeSeconds: 30,
    drawdownFromHighestPct: 0,
    hasFlashCrash: false,
    tickCount: 80,
    ...over,
  };
}

function buildTokenClassifierFixture() {
  const ops = [];
  const f = 'tc';

  // constants
  o(ops, `${f}.constants`, 'const_constants', {});
  o(ops, `${f}.scoringParams`, 'const_scoring', {});
  o(ops, `${f}.opbDefaults`, 'const_opb', {});

  // mapDbTickRow
  const rowBase = {
    token_address: '0xT', trader_address: '0xW', trade_type: 'BUY', block_time: '2026-01-01T00:00:01.250Z',
    block_number: 100, bnb_amount: '0.01', price_bnb: '0.0005', price_usd: '0.3', price_outlier: false, log_index: 7,
  };
  o(ops, `${f}.mapDbTickRow`, 'map_valid_buy', { t: rowBase });
  o(ops, `${f}.mapDbTickRow`, 'map_sell_dust', { t: { ...rowBase, trade_type: 'SELL', bnb_amount: '0.001', log_index: null } });
  o(ops, `${f}.mapDbTickRow`, 'map_dust_below', { t: { ...rowBase, bnb_amount: '0.000999' } });
  o(ops, `${f}.mapDbTickRow`, 'map_outlier', { t: { ...rowBase, price_outlier: true } });
  o(ops, `${f}.mapDbTickRow`, 'map_zero_px', { t: { ...rowBase, price_bnb: '0' } });
  o(ops, `${f}.mapDbTickRow`, 'map_no_token', { t: { ...rowBase, token_address: null } });
  o(ops, `${f}.mapDbTickRow`, 'map_no_trader', { t: { ...rowBase, trader_address: '' } });
  o(ops, `${f}.mapDbTickRow`, 'map_bad_time', { t: { ...rowBase, block_time: 'not-a-date' } });
  o(ops, `${f}.mapDbTickRow`, 'map_nulls', { t: { ...rowBase, price_usd: null, block_number: null, log_index: undefined } });

  // findFlashCrashPeriod
  const fcClosedBoundary = [tk(0, { px: 1, usd: 1 }), tk(8000, { px: 0.4, usd: 0.4 })];
  o(ops, `${f}.findFlashCrashPeriod`, 'fc_boundary_closed', { ticks: fcClosedBoundary, peakTimeMs: 0 });
  const fcLowerAtBoundary = [tk(0, { px: 0.8 }), tk(2000, { px: 1.2 }), tk(10000, { px: 0.5 })];
  o(ops, `${f}.findFlashCrashPeriod`, 'fc_boundary_includes_t_minus_w', { ticks: fcLowerAtBoundary, peakTimeMs: 0 });
  o(ops, `${f}.findFlashCrashPeriod`, 'fc_no_peak_hit', { ticks: fcClosedBoundary, peakTimeMs: 1 });
  const fcRebound = [tk(0, { px: 1 }), tk(1000, { px: 0.4 }), tk(2000, { px: 0.6 })];
  o(ops, `${f}.findFlashCrashPeriod`, 'fc_rebound_blocks', { ticks: fcRebound, peakTimeMs: 0 });
  const fcDust = [tk(0, { px: 1 }), tk(1000, { px: 0.2, bnb: 0.001 }), tk(2000, { px: 0.3 })];
  o(ops, `${f}.findFlashCrashPeriod`, 'fc_dust_ignored', { ticks: fcDust, peakTimeMs: 0 });
  o(ops, `${f}.findFlashCrashPeriod`, 'fc_single', { ticks: [tk(0)], peakTimeMs: 0 });
  // exact -50% threshold hit: (0.5-1)/1*100 = -50 <= -50
  o(ops, `${f}.findFlashCrashPeriod`, 'fc_exact_threshold', {
    ticks: [tk(0, { px: 1 }), tk(500, { px: 0.5 }), tk(4000, { px: 0.5 })], peakTimeMs: 0,
  });

  // findBlockDump
  const bd2 = [
    tk(0, { bn: 10, px: 1.0, li: 0 }), tk(200, { bn: 10, px: 0.9, li: 1 }),
    tk(450, { bn: 11, px: 0.7, li: 0 }), tk(900, { bn: 12, px: 0.6, li: 0 }),
    tk(2000, { bn: 12, px: 0.8, li: 1 }), // rebound does not exempt
  ];
  o(ops, `${f}.findBlockDump`, 'bd_two_blocks_rebound', { ticks: bd2 });
  const bd3 = [
    tk(0, { bn: 10, px: 1.0 }), tk(450, { bn: 11, px: 0.9 }), tk(900, { bn: 12, px: 0.8 }), tk(1350, { bn: 13, px: 0.6 }),
  ];
  o(ops, `${f}.findBlockDump`, 'bd_max_blocks_2', { ticks: bd3 });
  o(ops, `${f}.findBlockDump`, 'bd_max_blocks_3', { ticks: bd3, options: { maxBlocks: 3 } });
  const bdGap = [tk(0, { bn: 10, px: 1.0 }), tk(450, { bn: 12, px: 0.6 })];
  o(ops, `${f}.findBlockDump`, 'bd_gap_breaks', { ticks: bdGap });
  const bdExact = [tk(0, { bn: 10, px: 1.0 }), tk(450, { bn: 11, px: 0.7 })];
  o(ops, `${f}.findBlockDump`, 'bd_exact_threshold', { ticks: bdExact });
  o(ops, `${f}.findBlockDump`, 'bd_threshold_override', { ticks: bdExact, options: { dropThreshold: -31 } });
  const bdOrder = [
    tk(100, { bn: 10, px: 1.0, li: 2 }), tk(50, { bn: 10, px: 0.8, li: 1 }),
    tk(300, { bn: 11, px: 0.5, li: 0 }), tk(250, { bn: 11, px: 0.6, li: 1 }),
  ];
  o(ops, `${f}.findBlockDump`, 'bd_log_index_order', { ticks: bdOrder });
  const bdSameSec = [tk(0, { bn: 10, px: 1.0, li: 0 }), tk(0, { bn: 11, px: 0.5, li: 0 })];
  o(ops, `${f}.findBlockDump`, 'bd_same_ts', { ticks: bdSameSec });
  const bdDust = [tk(0, { bn: 10, px: 1.0 }), tk(450, { bn: 11, px: 0.2, bnb: 0.0005 })];
  o(ops, `${f}.findBlockDump`, 'bd_dust_ignored', { ticks: bdDust });
  o(ops, `${f}.findBlockDump`, 'bd_empty', { ticks: [] });

  // computeTickMetrics
  const twelve = [];
  for (let i = 0; i < 12; i++) {
    twelve.push(tk(i * 1000, {
      buy: i % 3 !== 0, bnb: 0.01 + (i % 4) * 0.005,
      px: [1, 1.2, 0.9, 1.5, 1.1, 0.8, 1.3, 2.0, 1.4, 1.1, 0.7, 0.9][i],
      usd: [1, 1.2, 0.9, 1.5, 1.1, 0.8, 1.3, 2.0, 1.4, 1.1, 0.7, 0.9][i] * 0.5,
      trader: 'w' + (i % 4), bn: 10 + Math.floor(i / 2), li: i % 2,
    }));
  }
  o(ops, `${f}.computeTickMetrics`, 'metrics_twelve', { ticks: twelve, totalSupply: 1000 });
  o(ops, `${f}.computeTickMetrics`, 'metrics_no_supply', { ticks: twelve, totalSupply: 0 });
  o(ops, `${f}.computeTickMetrics`, 'metrics_no_usable', {
    ticks: [tk(0, { px: 1, reliable: false }), tk(1000, { px: 0, bnb: 0.01 })],
    totalSupply: 1000,
  });
  // priceBnb=0 vs bnbAmount=0.002 boundary
  o(ops, `${f}.computeTickMetrics`, 'metrics_bnb_exact_002', {
    ticks: [tk(0, { bnb: 0.002, px: 1 }), tk(9000, { bnb: 0.002, px: 2 })], totalSupply: 10,
  });
  o(ops, `${f}.computeTickMetrics`, 'metrics_bnb_below_002', {
    ticks: [tk(0, { bnb: 0.001999, px: 1 }), tk(9000, { bnb: 0.002, px: 2 })], totalSupply: 10,
  });
  // afterFirst9s ratio: ticks at 0 (px1), 9000 (px2), 10000 (px1.5) → peak 2 at 9000 locks min 2? wait runningMin=2 before peak so min=2
  o(ops, `${f}.computeTickMetrics`, 'metrics_first9s_ratio', {
    ticks: [
      tk(0, { px: 0.5 }), tk(9000, { px: 1.0 }), tk(9500, { px: 0.6 }), tk(10000, { px: 1.5 }), tk(11000, { px: 0.8 }),
    ], totalSupply: 100,
  });

  // computeViolentCrashBlocks / computeMaxBlockDropPct
  const crashPeriod = { peakTime: 0, peakPrice: 1, floorTime: 1000, floorPrice: 0.4 };
  const vdropTicks = [
    tk(-1000, { bn: 1, px: 1.0 }), tk(0, { bn: 1, px: 1.0 }), tk(100, { bn: 1, px: 0.6 }),
    tk(500, { bn: 2, px: 0.55 }), tk(600, { bn: 2, px: 0.5 }),
    tk(11000, { bn: 3, px: 0.95 }), tk(12000, { bn: 3, px: 0.9 }),
  ];
  o(ops, `${f}.computeViolentCrashBlocks`, 'violent_blocks', { ticks: vdropTicks, period: crashPeriod });
  o(ops, `${f}.computeMaxBlockDropPct`, 'max_block_drop', { ticks: vdropTicks, period: crashPeriod });
  o(ops, `${f}.computeMaxBlockDropPct`, 'max_block_drop_null', { ticks: vdropTicks, period: null });

  // isGraduationDump / isPumpAndDump
  const gradMetrics = baseMetrics({ maxMarketCap: 26000, tickCount: 30, drawdownFromHighestPct: -2, hasFlashCrash: false });
  o(ops, `${f}.isGraduationDump`, 'grad_true', { metrics: gradMetrics, config: {} });
  o(ops, `${f}.isGraduationDump`, 'grad_mc_boundary', { metrics: { ...gradMetrics, maxMarketCap: 25000 }, config: {} });
  o(ops, `${f}.isGraduationDump`, 'grad_ticks_boundary', { metrics: { ...gradMetrics, tickCount: 50 }, config: {} });
  o(ops, `${f}.isGraduationDump`, 'grad_dd_boundary', { metrics: { ...gradMetrics, drawdownFromHighestPct: -6 }, config: {} });
  o(ops, `${f}.isGraduationDump`, 'grad_flash_excluded', { metrics: { ...gradMetrics, hasFlashCrash: true }, config: {} });
  o(ops, `${f}.isGraduationDump`, 'grad_config_override', {
    metrics: gradMetrics, config: { pumpDumpGraduationMinMarketCap: 30000 },
  });
  o(ops, `${f}.isPumpAndDump`, 'pd_inner_true', {
    metrics: baseMetrics({ maxMarketCap: 9000, peakTimeSeconds: 15, drawdownFromHighestPct: -60 }), config: {},
  });
  o(ops, `${f}.isPumpAndDump`, 'pd_inner_peak_boundary', {
    metrics: baseMetrics({ maxMarketCap: 9000, peakTimeSeconds: 15.01, drawdownFromHighestPct: -60 }), config: {},
  });
  o(ops, `${f}.isPumpAndDump`, 'pd_inner_config_peak', {
    metrics: baseMetrics({ maxMarketCap: 9000, peakTimeSeconds: 10, drawdownFromHighestPct: -60 }), config: { pumpDumpPeakSeconds: 5 },
  });
  o(ops, `${f}.isPumpAndDump`, 'pd_inner_dd_boundary', {
    metrics: baseMetrics({ maxMarketCap: 9000, peakTimeSeconds: 5, drawdownFromHighestPct: -59.999 }), config: {},
  });

  // classifyFromMetrics
  o(ops, `${f}.classifyFromMetrics`, 'cm_blockdump_wash', {
    metrics: baseMetrics({ maxMarketCap: 4000, blockDump: { dropPct: -30.123 } }), config: {}, options: { diagnostic: true },
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_blockdump_low_mc', {
    metrics: baseMetrics({ maxMarketCap: 3999, blockDump: { dropPct: -30 } }), config: {}, options: { diagnostic: true },
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_high_mcap_wash', {
    metrics: baseMetrics({
      maxMarketCap: 15000, hasFlashCrash: true, beforePeakMaxMinRatio: 2.2, maxBlockDropPct: -39.9,
    }), config: {}, options: { diagnostic: true },
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_hmw_ratio_low', {
    metrics: baseMetrics({
      maxMarketCap: 15000, hasFlashCrash: true, beforePeakMaxMinRatio: 2.19, maxBlockDropPct: 0,
    }), config: {}, options: {},
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_hmw_ratio_null', {
    metrics: baseMetrics({
      maxMarketCap: 15000, hasFlashCrash: true, beforePeakMaxMinRatio: null, maxBlockDropPct: 0,
    }), config: {}, options: { diagnostic: true },
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_hmw_blockdrop_threshold', {
    metrics: baseMetrics({
      maxMarketCap: 15000, hasFlashCrash: true, beforePeakMaxMinRatio: 3, maxBlockDropPct: -40,
    }), config: {}, options: { diagnostic: true },
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_hmw_blockdrop_config', {
    metrics: baseMetrics({
      maxMarketCap: 15000, hasFlashCrash: true, beforePeakMaxMinRatio: 3, maxBlockDropPct: -41,
    }), config: { highMcapWashBlockDropThreshold: -45 }, options: { diagnostic: true },
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_wash_flash', {
    metrics: baseMetrics({ maxMarketCap: 4000, hasFlashCrash: true }), config: {}, options: { diagnostic: true },
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_wash_below_min', {
    metrics: baseMetrics({ maxMarketCap: 3999, hasFlashCrash: true }), config: {}, options: { diagnostic: true },
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_pump_dump_graduation', {
    metrics: baseMetrics({ maxMarketCap: 30000, tickCount: 30, drawdownFromHighestPct: -2 }), config: {}, options: { diagnostic: true },
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_pump_dump_inner', {
    metrics: baseMetrics({ maxMarketCap: 9500, peakTimeSeconds: 15, drawdownFromHighestPct: -60 }), config: {}, options: { diagnostic: true },
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_pump_dump_inner_config', {
    metrics: baseMetrics({ maxMarketCap: 9500, peakTimeSeconds: 10, drawdownFromHighestPct: -60 }),
    config: { pumpDumpPeakSeconds: 5, pumpDumpDrawdownPct: 50, pumpDumpMinMarketCap: 8000 },
    options: { diagnostic: true },
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_high_mcap', {
    metrics: baseMetrics({ maxMarketCap: 15000 }), config: {}, options: { diagnostic: true },
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_quality_8999_early', {
    metrics: baseMetrics({ maxMarketCap: 8999, peakTimeSeconds: 15 }), config: {}, options: { diagnostic: true },
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_quality_8999_late', {
    metrics: baseMetrics({ maxMarketCap: 8999, peakTimeSeconds: 15.1 }), config: {}, options: { diagnostic: true },
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_quality_9000_early_hardcoded', {
    metrics: baseMetrics({ maxMarketCap: 9000, peakTimeSeconds: 5 }), config: {}, options: { diagnostic: true },
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_quality_9000_early_config_threshold', {
    metrics: baseMetrics({ maxMarketCap: 9000, peakTimeSeconds: 5 }),
    config: { qualityMarketCapThreshold: 7000 }, options: { diagnostic: true },
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_quality_8000_boundary', {
    metrics: baseMetrics({ maxMarketCap: 8000, peakTimeSeconds: 30 }), config: {}, options: { diagnostic: true },
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_normal_config_peak', {
    metrics: baseMetrics({ maxMarketCap: 8500, peakTimeSeconds: 20 }),
    config: { pumpDumpPeakSeconds: 25 }, options: { diagnostic: true },
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_low_quality_5999', {
    metrics: baseMetrics({ maxMarketCap: 5999 }), config: {}, options: { diagnostic: true },
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_normal_6000', {
    metrics: baseMetrics({ maxMarketCap: 6000 }), config: {}, options: { diagnostic: true },
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_normal_6000_quality_low', {
    metrics: baseMetrics({ maxMarketCap: 6000 }), config: { qualityMarketCapThreshold: 5000 }, options: {},
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_no_diag_no_reason', {
    metrics: baseMetrics({ maxMarketCap: 9000 }), config: {}, options: {},
  });

  // classifyToken
  o(ops, `${f}.classifyToken`, 'ct_low_activity_empty', { ticks: [], config: {}, options: { diagnostic: true } });
  o(ops, `${f}.classifyToken`, 'ct_low_activity_5', {
    ticks: twelve.slice(0, 5), config: { totalSupply: 1000 }, options: { diagnostic: true },
  });
  o(ops, `${f}.classifyToken`, 'ct_full_twelve', { ticks: twelve, config: { totalSupply: 1000 }, options: { diagnostic: true } });
  o(ops, `${f}.classifyToken`, 'ct_full_twelve_nodiag', { ticks: twelve, config: { totalSupply: 1000 }, options: {} });
  o(ops, `${f}.classifyToken`, 'ct_flash_crash_token', {
    ticks: [
      tk(0, { px: 1, usd: 1 }), tk(1000, { px: 1.1, usd: 1.1 }), tk(2000, { px: 0.9, usd: 0.9 }),
      tk(3000, { px: 1.2, usd: 1.2 }), tk(4000, { px: 1.0, usd: 1.0 }), tk(5000, { px: 0.8, usd: 0.8 }),
      tk(6000, { px: 0.6, usd: 0.6 }), tk(7000, { px: 0.4, usd: 0.4 }), tk(8000, { px: 0.35, usd: 0.35 }),
      tk(9000, { px: 0.3, usd: 0.3 }), tk(10000, { px: 0.32, usd: 0.32 }),
    ], config: { totalSupply: 20000 }, options: { diagnostic: true },
  });
  o(ops, `${f}.classifyToken`, 'ct_block_dump_token', {
    ticks: [
      tk(0, { px: 1, usd: 1, bn: 1 }), tk(100, { px: 0.95, usd: 0.95, bn: 1 }),
      tk(450, { px: 0.7, usd: 0.7, bn: 2 }), tk(900, { px: 0.6, usd: 0.6, bn: 3 }),
      tk(5000, { px: 0.95, usd: 0.95, bn: 10 }), tk(6000, { px: 1.0, usd: 1.0, bn: 11 }),
      tk(7000, { px: 1.05, usd: 1.05, bn: 12 }), tk(8000, { px: 1.1, usd: 1.1, bn: 13 }),
      tk(9000, { px: 1.15, usd: 1.15, bn: 14 }), tk(10000, { px: 1.2, usd: 1.2, bn: 15 }),
      tk(11000, { px: 1.25, usd: 1.25, bn: 16 }),
    ], config: { totalSupply: 5000 }, options: { diagnostic: true },
  });
  o(ops, `${f}.classifyToken`, 'ct_key_order', { ticks: twelve, config: { totalSupply: 1000 }, options: {} });

  // N1 Value/type boundaries (direct JS oracle: throws / SameValueZero / raw undefined)
  o(ops, `${f}.computeTickMetrics`, 'metrics_empty_throws', { ticks: [], totalSupply: 0 });
  o(ops, `${f}.computeTickMetrics`, 'metrics_unique_traders_svz', {
    ticks: [
      tk(0, { px: 1, trader: 1 }), tk(1000, { px: 1.1, trader: '1' }),
      tk(2000, { px: 1.2, trader: 1 }), tk(3000, { px: 1.3, trader: true }),
    ], totalSupply: 10,
  });
  o(ops, `${f}.computeViolentCrashBlocks`, 'violent_blocks_nan_bn', {
    ticks: [tk(0, { bn: NaN, px: 1.0 }), tk(100, { bn: NaN, px: 0.7 })],
    period: { peakTime: 0, peakPrice: 1, floorTime: 100, floorPrice: 0.7 },
  });
  o(ops, `${f}.computeMaxBlockDropPct`, 'max_block_drop_nan_bn', {
    ticks: [tk(0, { bn: NaN, px: 1.0 }), tk(100, { bn: NaN, px: 0.7 })],
    period: { peakTime: 0, peakPrice: 1, floorTime: 100, floorPrice: 0.7 },
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_string_mcap_throws', {
    metrics: baseMetrics({ maxMarketCap: '15000' }), config: {}, options: { diagnostic: true },
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_string_ratio_throws', {
    metrics: baseMetrics({ maxMarketCap: 16000, hasFlashCrash: true, beforePeakMaxMinRatio: '2.5', maxBlockDropPct: 0 }),
    config: {}, options: { diagnostic: true },
  });
  o(ops, `${f}.classifyFromMetrics`, 'cm_string_mcap_nondiag', {
    metrics: baseMetrics({ maxMarketCap: '15000' }), config: {}, options: {},
  });
  o(ops, `${f}.classifyToken`, 'ct_lowact_missing_ts', {
    ticks: [
      tk(0, { px: 1 }), tk(1000, { px: 1.1 }), tk(2000, { px: 1.2 }),
    ].map((t, i) => (i === 0 ? { ...t, ts: undefined } : { ...t, ts: undefined })),
    config: { totalSupply: 100 }, options: {},
  });
  const fcMissingTs = [
    { ts: undefined, isBuy: true, bnbAmount: 0.01, priceBnb: 1, priceUsd: 1, traderAddress: 'w', blockNumber: 1, priceReliable: true },
    { ts: 8000, isBuy: true, bnbAmount: 0.01, priceBnb: 0.4, priceUsd: 0.4, traderAddress: 'w', blockNumber: 2, priceReliable: true },
  ];
  o(ops, `${f}.findFlashCrashPeriod`, 'fc_missing_ts', { ticks: fcMissingTs, peakTimeMs: 0 });

  // computeFirstIdleVisibleAt
  o(ops, `${f}.computeFirstIdleVisibleAt`, 'vis_empty', { ticks: [], cfg: {} });
  o(ops, `${f}.computeFirstIdleVisibleAt`, 'vis_below_min', { ticks: [tk(0), tk(100000)], cfg: {} });
  const visIdle = [];
  for (let i = 0; i < 10; i++) visIdle.push(tk(i * 1000, { bnb: 0.01 }));
  visIdle.push(tk(10000 + 60000, { bnb: 0.01 }));
  visIdle.push(tk(10000 + 60000 + 1000, { bnb: 0.01 }));
  o(ops, `${f}.computeFirstIdleVisibleAt`, 'vis_idle_60s', { ticks: visIdle, cfg: {} });
  const visIdleEarly = [];
  for (let i = 0; i < 9; i++) visIdleEarly.push(tk(i * 1000, { bnb: 0.01 }));
  visIdleEarly.push(tk(9000 + 60000, { bnb: 0.01 }));
  visIdleEarly.push(tk(9000 + 60000 + 500, { bnb: 0.01 }));
  visIdleEarly.push(tk(9000 + 60000 + 1000, { bnb: 0.01 }));
  o(ops, `${f}.computeFirstIdleVisibleAt`, 'vis_idle_at_min_ticks', { ticks: visIdleEarly, cfg: {} });
  const visBig = [];
  for (let i = 0; i < 9; i++) visBig.push(tk(i * 1000, { bnb: 0.01 }));
  visBig.push(tk(9000, { bnb: 0.06 }));
  visBig.push(tk(9000 + 600000, { bnb: 0.01 }));
  o(ops, `${f}.computeFirstIdleVisibleAt`, 'vis_big_idle', { ticks: visBig, cfg: {} });
  const visBigBreak = visBig.slice(0, 10).concat([tk(9000 + 100000, { bnb: 0.06 }), tk(9000 + 600000, { bnb: 0.01 })]);
  o(ops, `${f}.computeFirstIdleVisibleAt`, 'vis_big_idle_broken', { ticks: visBigBreak, cfg: {} });
  o(ops, `${f}.computeFirstIdleVisibleAt`, 'vis_cfg_override', {
    ticks: visIdle, cfg: { minTicks: 5, idleSeconds: 30, bigIdleSeconds: 120, bigTickBnb: 0.5 },
  });
  o(ops, `${f}.computeFirstIdleVisibleAt`, 'vis_both_triggers_min', {
    ticks: visIdle.slice(0, 12).concat([tk(9000 + 60000 + 1000, { bnb: 0.06 }), tk(9000 + 60000 + 700000, { bnb: 0.01 })]),
    cfg: {},
  });
  o(ops, `${f}.computeFirstIdleVisibleAt`, 'vis_ts_null_skipped', {
    ticks: [tk(null), tk(0), tk(1000), tk(2000), tk(3000), tk(4000), tk(5000), tk(6000), tk(7000), tk(8000), tk(9000), tk(70000)],
    cfg: {},
  });

  return [
    fx('token_classifier', 'token-classifier bsc-v3 pure functions (constants/map/deriver/classify/visible-at)', 'test/_test_build_token_profiles.cjs + spec B6', ops),
  ];
}

// ─────────────────────── cheat lib cases ───────────────────────
function buildCheatFixture() {
  const ops = [];
  const f = 'cheat';
  const goodCase = {
    caseId: 'CD1', symbol: 'T', addr: '0x' + 'a'.repeat(40), anchor: { tickCount: 5 },
    expect: { verdict: 'cheat' }, note: 'n', expectSince: '2026-01-01', expectBecause: 'b',
  };
  o(ops, `${f}.loadAndValidateFixtures`, 'val_valid_multi', {
    doc: { cases: [goodCase, { ...goodCase, caseId: 'CD2', anchor: { tickCount: 6, capped: true } }, {
      ...goodCase, caseId: 'CD3', addr: '0x' + 'B'.repeat(40), expect: { patternsIncludes: ['wash_pump', 'none_apparent'] },
    }, {
      ...goodCase, caseId: 'CD4', expect: { cheatProbGte: 4.5 }, observe: true,
    }, { ...goodCase, caseId: 'CD5', expect: { verdict: 'strongbacked', cheatProbGte: 0 } }] },
  });
  o(ops, `${f}.loadAndValidateFixtures`, 'val_empty_cases', { doc: { cases: [] } });
  o(ops, `${f}.loadAndValidateFixtures`, 'val_bad_caseid', { doc: { cases: [{ ...goodCase, caseId: 'X1' }] } });
  o(ops, `${f}.loadAndValidateFixtures`, 'val_dup_caseid', { doc: { cases: [goodCase, { ...goodCase, addr: '0x' + 'b'.repeat(40) }] } });
  o(ops, `${f}.loadAndValidateFixtures`, 'val_dup_point', { doc: { cases: [goodCase, { ...goodCase, caseId: 'CD2' }] } });
  o(ops, `${f}.loadAndValidateFixtures`, 'val_bad_addr', { doc: { cases: [{ ...goodCase, addr: '0x12' }] } });
  o(ops, `${f}.loadAndValidateFixtures`, 'val_bad_anchor', { doc: { cases: [{ ...goodCase, anchor: { tickCount: 0 } }] } });
  o(ops, `${f}.loadAndValidateFixtures`, 'val_bad_verdict', { doc: { cases: [{ ...goodCase, expect: { verdict: 'maybe' } }] } });
  o(ops, `${f}.loadAndValidateFixtures`, 'val_bad_patterns', { doc: { cases: [{ ...goodCase, expect: { patternsIncludes: ['nope'] } }] } });
  o(ops, `${f}.loadAndValidateFixtures`, 'val_empty_patterns', { doc: { cases: [{ ...goodCase, expect: { patternsIncludes: [] } }] } });
  o(ops, `${f}.loadAndValidateFixtures`, 'val_bad_prob', { doc: { cases: [{ ...goodCase, expect: { cheatProbGte: 11 } }] } });
  o(ops, `${f}.loadAndValidateFixtures`, 'val_prob_string', { doc: { cases: [{ ...goodCase, expect: { cheatProbGte: '5' } }] } });
  o(ops, `${f}.loadAndValidateFixtures`, 'val_missing_expect', { doc: { cases: [{ ...goodCase, expect: {} }] } });
  o(ops, `${f}.loadAndValidateFixtures`, 'val_missing_trace', { doc: { cases: [{ ...goodCase, expectSince: '' }] } });
  o(ops, `${f}.loadAndValidateFixtures`, 'val_null_doc', { doc: null });

  o(ops, `${f}.loadAndValidateFixtures`, 'val_non_ascii_caseid', {
    doc: { cases: [{ ...goodCase, caseId: 'C€' }] },
  });
  o(ops, `${f}.loadAndValidateFixtures`, 'val_non_ascii_addr', {
    doc: { cases: [{ ...goodCase, addr: 'é' + 'a'.repeat(40) }] },
  });
  o(ops, `${f}.loadAndValidateFixtures`, 'val_non_ascii_addr2', {
    doc: { cases: [{ ...goodCase, addr: '0x' + 'é' + 'a'.repeat(39) }] },
  });
  o(ops, `${f}.loadAndValidateFixtures`, 'val_non_ascii_both', {
    doc: { cases: [{ ...goodCase, caseId: '€', addr: '0x' + 'a'.repeat(39) + 'é' }] },
  });
  o(ops, `${f}.interpret`, 'interp_full', { obs: {
    phenomena: { a: 'none' }, extLevels: { b: 'burst' }, activityLevel: { bucket: 'high', prob: 0.9 },
    bundledDominance: { bucket: 'low', prob: 0.2 }, abnormalBehavior: { bucket: 'x' }, anchors: { sameBlockHoldPct: 1 },
  } });
  o(ops, `${f}.interpret`, 'interp_missing_keys', { obs: { phenomena: null, extLevels: undefined } });
  o(ops, `${f}.interpret`, 'interp_null', { obs: null });
  o(ops, `${f}.assertExpectation`, 'assert_expect', {});

  o(ops, `${f}.buildCase`, 'case_basic', { input: {
    caseId: 'CD9', symbol: 'SYM', addr: '0xABC', platform: 'flap', anchorTickCount: 12, capped: true,
    interp: null, note: 'why', observe: true, today: '2026-12-24',
  } });
  o(ops, `${f}.buildCase`, 'case_defaults', { input: {
    caseId: 'CD10', symbol: undefined, addr: '0x' + 'c'.repeat(40), anchorTickCount: 3, today: '2026-12-25',
  } });
  o(ops, `${f}.buildCase`, 'case_verdict_from_interp', { input: {
    caseId: 'CD11', addr: '0xDEF', anchorTickCount: 4, interp: { verdict: 'healthy' }, note: '', today: '2026-12-25',
  } });

  o(ops, `${f}.updateExpect`, 'update_keep_verdict', { oldCase: goodCase, interp: null, because: 'CD1 裁定', today: '2026-12-26' });
  o(ops, `${f}.updateExpect`, 'update_legacy_verdict', {
    oldCase: goodCase, interp: { verdict: 'unhealthy' }, because: 'old', today: '2026-12-26',
  });
  o(ops, `${f}.updateExpect`, 'update_empty_expect', {
    oldCase: { caseId: 'CD2', addr: '0x1' }, interp: { verdict: '' }, because: 'b', today: 'd',
  });

  const rows = [
    { block_time: '2026-01-01T00:00:00.000Z' },
    { block_time: '2026-01-01T00:00:01.000Z' },
    { block_time: '2026-01-01T00:00:02.000Z' },
    { block_time: 'bad' },
    { block_time: '2026-01-01T00:00:01.000Z' }, // out of order equal
    { block_time: null },
  ];
  o(ops, `${f}.anchorCountAt`, 'anchor_eq_boundary', { rows, isoTime: '2026-01-01T00:00:01.000Z' });
  o(ops, `${f}.anchorCountAt`, 'anchor_before_all', { rows, isoTime: '2025-12-31T23:59:59.000Z' });
  o(ops, `${f}.anchorCountAt`, 'anchor_invalid', { rows, isoTime: 'nope' });
  o(ops, `${f}.anchorCountAt`, 'anchor_falsy', { rows, isoTime: '' });

  o(ops, `${f}.obsAnchors`, 'obs_full', { d: {
    sameBlockHoldPct: 42.5, maxGapSec: 65, routerEntryBuyPct: 12, missingX: 1,
  } });
  o(ops, `${f}.obsAnchors`, 'obs_nulls', { d: { sameBlockHoldPct: null, maxGapSec: 'str' } });

  return [fx('cheat_regression_lib', 'cheat-detection lib.mjs pure functions', 'test/_test_cheat_detection_lib.cjs', ops)];
}

// ─────────────────────── buy-point lib cases ───────────────────────
function buildBuyPointFixture() {
  const ops = [];
  const f = 'bp';

  const sig = (id, tok, t, extra = {}) => ({
    id, token_address: tok, created_at: t, signalInfo: { price: 1, strategyName: null }, ...extra,
  });
  o(ops, `${f}.dedupeBuySignals`, 'dedupe_exact_window_dropped', {
    signals: [
      sig('1', '0xA', '2026-01-01T00:00:00.000Z'),
      sig('2', '0xa', '2026-01-01T00:01:00.000Z'), // exactly 60s -> dropped
      sig('3', '0xA', '2026-01-01T00:01:00.001Z'), // >60s -> kept
      sig('4', '0xB', '2026-01-01T00:00:30.000Z'),
      sig('0', '0xB', '2026-01-01T00:00:00.000Z'),
    ],
    windowSec: 60,
  });
  o(ops, `${f}.dedupeBuySignals`, 'dedupe_unsorted_same_ms_id', {
    signals: [
      sig('b', '0xA', '2026-01-01T00:00:00.000Z'),
      sig('a', '0xA', '2026-01-01T00:00:00.000Z'),
      sig('c', '0xA', '2026-01-01T00:00:01.000Z'),
      sig('x', '0xA', 'not-a-date'),
      sig('y', '', '2026-01-01T00:00:00.000Z'),
    ],
    windowSec: 60,
  });
  o(ops, `${f}.dedupeBuySignals`, 'dedupe_default_window_zero', {
    signals: [sig('1', '0xA', '2026-01-01T00:00:00.000Z'), sig('2', '0xA', '2026-01-01T00:00:00.001Z')],
  });

  const rows = [
    { block_time: '2026-01-01T00:00:00.000Z', price_bnb: 1, price_outlier: false },
    { block_time: '2026-01-01T00:00:01.000Z', price_bnb: 2, price_outlier: false },
    { block_time: '2026-01-01T00:00:10.000Z', price_bnb: 3, price_outlier: false },
    { block_time: '2026-01-01T00:00:20.000Z', price_bnb: 99, price_outlier: true },
    { block_time: '2026-01-01T00:00:30.000Z', price_bnb: 2.5, price_outlier: false },
    { block_time: '2026-01-01T00:01:01.000Z', price_bnb: 4, price_outlier: false },
    { block_time: '2026-01-01T00:15:01.000Z', price_bnb: 5, price_outlier: false },
  ];
  o(ops, `${f}.sliceAsOf`, 'slice_ok', { rows, n: 3 });
  o(ops, `${f}.sliceAsOf`, 'slice_zero', { rows, n: 0 });
  o(ops, `${f}.sliceAsOf`, 'slice_throw_short', { rows, n: 99 });
  o(ops, `${f}.sliceAsOf`, 'slice_throw_neg', { rows, n: -1 });
  o(ops, `${f}.sliceAsOf`, 'slice_throw_float', { rows, n: 1.5 });

  o(ops, `${f}.computeForwardReturns`, 'fwd_default_horizons', { rows, anchorCount: 2 });
  o(ops, `${f}.computeForwardReturns`, 'fwd_custom_horizons', { rows, anchorCount: 2, horizonsSec: [5, 20, 100] });
  o(ops, `${f}.computeForwardReturns`, 'fwd_bad_anchor', { rows, anchorCount: 0 });
  o(ops, `${f}.computeForwardReturns`, 'fwd_no_entry', { rows: [{ block_time: '2026-01-01T00:00:00.000Z', price_bnb: 0, price_outlier: false }], anchorCount: 1 });
  o(ops, `${f}.computeForwardReturns`, 'fwd_anchor_past_rows', { rows, anchorCount: 4 });
  o(ops, `${f}.computeForwardReturns`, 'fwd_string_horizon', { rows, anchorCount: 2, horizonsSec: ['60'] });
  o(ops, `${f}.computeForwardReturns`, 'fwd_half_open_boundary', {
    rows: [
      { block_time: '2026-01-01T00:00:00.000Z', price_bnb: 1 },
      { block_time: '2026-01-01T00:00:01.000Z', price_bnb: 1.1 },
      { block_time: '2026-01-01T00:01:01.000Z', price_bnb: 2 },
      { block_time: '2026-01-01T00:01:01.001Z', price_bnb: 3 },
    ],
    anchorCount: 1, horizonsSec: [60],
  });

  const trades = [
    { trade_direction: 'buy', executed_at: '2026-01-01T00:00:00.000Z', created_at: '2026-01-01T00:00:00.000Z', input_amount: '1', output_amount: '100' },
    { trade_direction: 'sell', created_at: '2026-01-01T00:00:10.000Z', input_amount: '50', output_amount: '0.6' },
    { trade_direction: 'buy', executed_at: '2026-01-01T00:00:20.000Z', created_at: '2026-01-01T00:00:20.000Z', input_amount: '2', output_amount: '200' },
    { trade_direction: 'sell', executed_at: '2026-01-01T00:00:30.000Z', created_at: '2026-01-01T00:00:30.000Z', input_amount: '100', output_amount: '1.5' },
    { trade_direction: 'buy', executed_at: '2026-01-01T00:00:40.000Z', created_at: '2026-01-01T00:00:40.000Z', input_amount: '0.5', output_amount: '10' },
  ];
  const eps = BP.buildEpisodes(trades);
  o(ops, `${f}.buildEpisodes`, 'episodes_two_closed_one_open', { trades });
  o(ops, `${f}.buildEpisodes`, 'episodes_sell_first', {
    trades: [{ trade_direction: 'sell', created_at: '2026-01-01T00:00:00.000Z', input_amount: '10', output_amount: '1' }],
  });
  o(ops, `${f}.episodePnlBnb`, 'pnl_closed', { episode: eps[0] });
  o(ops, `${f}.episodePnlBnb`, 'pnl_open_no_mark', { episode: eps[2] });
  o(ops, `${f}.episodePnlBnb`, 'pnl_open_with_mark', { episode: eps[2], markPriceBnb: 0.01 });
  o(ops, `${f}.episodePnlBnb`, 'pnl_sell_first_null', { episode: eps[1] });
  o(ops, `${f}.episodePnlBnb`, 'pnl_null', { episode: null });
  o(ops, `${f}.episodePnlBnb`, 'pnl_empty', { episode: { trades: [] } });

  o(ops, `${f}.quoteTokenOf`, 'quote_last_truthy', { rows: [{ quote_token: 'Q1' }, { quote_token: null }, { quote_token: 'Q2' }, { quote_token: '' }] });
  o(ops, `${f}.quoteTokenOf`, 'quote_none', { rows: [{ quote_token: null }] });

  o(ops, `${f}.buildTradePoints`, 'trade_points_mixed', {
    rows: [
      { id: 1, token_address: '0xA', token_symbol: 'AAA', executed_at: '2026-01-01T00:00:01.000Z', created_at: '2026-01-01T00:00:00.000Z', input_currency: 'WBNB', input_amount: '1', output_amount: '3', signal_id: 'sig1' },
      { id: 2, token_address: '0xB', token_symbol: '', created_at: '2026-01-01T00:00:02.000Z', input_currency: 'USDT', input_amount: '10', output_amount: '0', signal_id: null },
      { id: 3, token_address: '0xC', created_at: '2026-01-01T00:00:03.000Z', input_currency: 'bnb', input_amount: '0', output_amount: '5' },
    ],
    expId: 'exp-1',
  });

  const points = [
    { token_address: '0xAA' }, { token_address: '0xBB' }, { token_address: '0xCC' }, { token_address: '0xDD' },
  ];
  const gradeMap = new Map([['0xaa', 'cheat'], ['0xbb', 'healthy'], ['0xcc', 'unhealthy'], ['0xdd', null]]);
  o(ops, `${f}.filterByCheatGrades`, 'filter_grades', { points, gradeMap });
  o(ops, `${f}.filterByCheatGrades`, 'filter_default_map', { points });
  o(ops, `${f}.filterByCheatGrades`, 'filter_empty_token_grade', {
    points: [{ token_address: '' }, { token_address: '0xAA' }],
    gradeMap: new Map([['', 'cheat']]),
  });

  return [fx('buy_point_lib', 'buy-point lib.mjs pure functions', 'test/_test_buy_point_lib.cjs G/H/I/J/K', ops)];
}

// ─────────────────────── golden dog lib cases ───────────────────────
function buildGoldenDogFixture() {
  const ops = [];
  const f = 'gd';

  o(ops, `${f}.constants`, 'consts', {});
  o(ops, `${f}.isFastGraduation`, 'fast_0', { input: { createBlock: 100, graduationBlock: 100 } });
  o(ops, `${f}.isFastGraduation`, 'fast_3', { input: { createBlock: 100, graduationBlock: 103 } });
  o(ops, `${f}.isFastGraduation`, 'fast_4', { input: { createBlock: 100, graduationBlock: 104 } });
  o(ops, `${f}.isFastGraduation`, 'fast_negative', { input: { createBlock: 105, graduationBlock: 104 } });
  o(ops, `${f}.isFastGraduation`, 'fast_missing', { input: { createBlock: 100, graduationBlock: null } });
  o(ops, `${f}.isFastGraduation`, 'fast_strings', { input: { createBlock: '100', graduationBlock: '101' } });
  o(ops, `${f}.isFastGraduation`, 'fast_below_override', { input: { createBlock: 100, graduationBlock: 104, belowBlocks: 5 } });
  o(ops, `${f}.isFastGraduation`, 'fast_no_args', { input: {} });
  o(ops, `${f}.isFastGraduation`, 'fast_below_null', { input: { createBlock: 100, graduationBlock: 101, belowBlocks: null } });
  o(ops, `${f}.isFastGraduation`, 'fast_null_input', { input: null });
  o(ops, `${f}.isFastGraduation`, 'fast_undefined_input', { input: undefined });
  o(ops, `${f}.isFastGraduation`, 'fast_primitive_input', { input: 5 });

  const profiles = [
    { address: 'a', category: 'quality', max_change_percent: 600, peak_mcap_usd: 1 },
    { address: 'b', category: 'wash', max_change_percent: 1000, peak_mcap_usd: 2 },
    { address: 'c', category: 'quality', max_change_percent: 499.9, peak_mcap_usd: 3 },
    { address: 'd', category: null, max_change_percent: 900, peak_mcap_usd: 4 },
    { address: 'e', category: '', max_change_percent: 900, peak_mcap_usd: 5 },
    { address: 'f', category: 'normal', max_change_percent: '500', peak_mcap_usd: 6, categoryLabel: 'old' },
    { address: 'g', category: 'low_activity', max_change_percent: 'not-num', peak_mcap_usd: 7 },
    { address: 'h', category: 'pump_dump', max_change_percent: 5000, peak_mcap_usd: 8 },
  ];
  o(ops, `${f}.selectGoldenDogs`, 'select_default', { profiles });
  o(ops, `${f}.selectGoldenDogs`, 'select_opts', {
    profiles, opts: { minGain: 550, excludeCategories: ['wash'] },
  });
  o(ops, `${f}.selectGoldenDogs`, 'select_empty_opts', { profiles, opts: {} });
  o(ops, `${f}.selectGoldenDogs`, 'select_exclude_string', { profiles, opts: { excludeCategories: 'wash' } });

  const leg = (cond) => ({ condition: cond });
  o(ops, `${f}.computeLegsAgeUnion`, 'age_union_two', {
    buyLegs: [leg('tokenAgeSec >= 900 AND tokenAgeSec <= 1800'), leg('tokenAgeSec >= 600 AND tokenAgeSec <= 3000')],
  });
  o(ops, `${f}.computeLegsAgeUnion`, 'age_union_open', {
    buyLegs: [leg('tokenAgeSec >= 900 AND tokenAgeSec <= 1800'), leg('tradeCount >= 3')],
  });
  o(ops, `${f}.computeLegsAgeUnion`, 'age_union_or', {
    buyLegs: [leg('(tokenAgeSec >= 900 AND tokenAgeSec <= 1800) OR (tradeCount >= 3)')],
  });
  o(ops, `${f}.computeLegsAgeUnion`, 'age_union_null_cond', { buyLegs: [{ condition: null }] });
  o(ops, `${f}.computeLegsAgeUnion`, 'age_union_empty', { buyLegs: [] });
  o(ops, `${f}.computeLegsAgeUnion`, 'age_union_not_array', { buyLegs: null });
  o(ops, `${f}.computeLegsAgeUnion`, 'age_union_syntax', { buyLegs: [leg('tokenAgeSec >=')] });

  const ns = (pass, blockedCount, executed = false) => ({ executed, pass, blockedCount, primaryCode: pass === false ? 'x' : null, primaryGate: pass === false ? 'g' : null });
  o(ops, `${f}.classifyMissBySignals`, 'miss_A_bought', { input: { bought: true, signals: [ns(false, 1, true), ns(false, 1)] } });
  o(ops, `${f}.classifyMissBySignals`, 'miss_D_zero', { input: { bought: false, signals: [] } });
  o(ops, `${f}.classifyMissBySignals`, 'miss_A_executed', { input: { bought: false, signals: [ns(true, 0, true)] } });
  o(ops, `${f}.classifyMissBySignals`, 'miss_B_blocked', {
    input: { bought: false, signals: [
      { executed: false, pass: false, primaryCode: 'gateA', primaryGate: 'g1', blockedCount: 1 },
      { executed: false, pass: true, primaryCode: null, primaryGate: null, blockedCount: 2 },
      { executed: false, pass: false, primaryCode: 'gateA', primaryGate: 'g2', blockedCount: 1 },
      { executed: false, pass: true, primaryCode: null, primaryGate: null, blockedCount: 0 },
    ] },
  });
  o(ops, `${f}.classifyMissBySignals`, 'miss_B_unknown_tie', {
    input: { bought: false, signals: [
      { executed: false, pass: true, primaryCode: null, primaryGate: null, blockedCount: 0 },
      { executed: false, pass: false, primaryCode: '', primaryGate: null, blockedCount: 1 },
    ] },
  });
  o(ops, `${f}.classifyMissBySignals`, 'miss_C_unblocked', {
    input: { bought: false, signals: [ns(true, 0), ns(true, 0)] },
  });

  o(ops, `${f}.classifyZeroSignalSubBucket`, 'zero_D1', { input: { bornTooLate: true, minEvaluableAgeMs: 60000, observedAgeMs: 1000 } });
  o(ops, `${f}.classifyZeroSignalSubBucket`, 'zero_D2', { input: { bornTooLate: false, minEvaluableAgeMs: 120000, observedAgeMs: 30000 } });
  o(ops, `${f}.classifyZeroSignalSubBucket`, 'zero_D2_equal', { input: { bornTooLate: false, minEvaluableAgeMs: 120000, observedAgeMs: 120000 } });
  o(ops, `${f}.classifyZeroSignalSubBucket`, 'zero_D3D4', { input: { bornTooLate: false, minEvaluableAgeMs: 0, observedAgeMs: 0 } });
  o(ops, `${f}.classifyZeroSignalSubBucket`, 'zero_null', { input: { bornTooLate: false, minEvaluableAgeMs: null, observedAgeMs: null } });

  o(ops, `${f}.normalizeSignal`, 'ns_gl_blocked', { sig: {
    executed: false,
    metadata: {
      gateLayer: { pass: false, primary: { code: 'c1', gate: 'g1' }, pointType: { type: 'normal' } },
      factorCheck: { gates: [{ blocked: true }, { blocked: false }, { blocked: true }] },
      signalGate: { triggerNo: 2, legId: 'P26' },
      execution_status: 'blocked', execution_reason: 'r',
    },
  } });
  o(ops, `${f}.normalizeSignal`, 'ns_gl_pass', { sig: {
    executed: true,
    metadata: { gateLayer: { pass: true, primary: null }, pointType: { type: 'mm' }, signalGate: { triggerNo: 0, legId: '' } },
  } });
  o(ops, `${f}.normalizeSignal`, 'ns_old_chain', { sig: {
    executed: false, metadata: { execution_reason: 'legacy' },
  } });
  o(ops, `${f}.normalizeSignal`, 'ns_no_meta', { sig: { executed: false } });
  o(ops, `${f}.normalizeSignal`, 'ns_gateLayer_no_ptype', { sig: {
    metadata: { gateLayer: { pass: null, pointType: null } },
  } });

  const buyLegs = [
    { id: 'P26', priority: 26, condition: 'tradeCount >= 3', pointType: 'market_maker_regular_pit', description: 'mm' },
    { priority: 30, condition: 'c2', label: 'lbl' },
    { id: '', priority: 7, condition: 'c3', pointType: '', description: '' },
    { id: 'dup', priority: 1, condition: 'c4' },
    { id: 'dup', priority: 2, condition: 'c5' },
  ];
  o(ops, `${f}.legsForReplay`, 'replay_legs', { buyLegs });
  o(ops, `${f}.legsForReplay`, 'replay_leg_null_throws', { buyLegs: [null] });
  o(ops, `${f}.legsForReplay`, 'replay_leg_undef_throws', { buyLegs: [null].map(() => undefined) });
  const replay = GD.legsForReplay(buyLegs);
  o(ops, `${f}.pickEarliestShouldBuy`, 'pick_hit', {
    hits: [{ legId: 'P26', priority: 26, tsIso: '2026-01-01T00:00:00.000Z', priceBnb: 1.2, anchorTickCount: 5 }],
    byId: replay.byId,
  });
  o(ops, `${f}.pickEarliestShouldBuy`, 'pick_hit_known', {
    hits: [{ legId: 'dup', tsIso: 't', priceBnb: null, anchorTickCount: 2 }], byId: replay.byId,
  });
  o(ops, `${f}.pickEarliestShouldBuy`, 'pick_hit_unknown_leg', {
    hits: [{ legId: 'Z9', priority: null, tsIso: 't' }], byId: replay.byId,
  });
  o(ops, `${f}.pickEarliestShouldBuy`, 'pick_empty', { hits: [], byId: replay.byId });

  const columns = [
    { key: 'addr', label: '地址' }, { key: 'gain', label: '最高涨幅%' }, { key: 'note', label: '备注' },
  ];
  o(ops, `${f}.toCsv`, 'csv_basic', {
    rows: [
      { addr: '0xA', gain: 500, note: 'plain' },
      { addr: '0xB', gain: null, note: 'a,b' },
      { addr: '0xC', note: 'say "hi"' },
      { addr: '0xD', note: 'line1\nline2' },
    ],
    columns,
  });
  o(ops, `${f}.toCsv`, 'csv_empty', { rows: [], columns });

  o(ops, `${f}.fmtGateRow`, 'gate_blocked', { g: { label: '门A', hit: true, activated: true, blocked: true, value: 12 } });
  o(ops, `${f}.fmtGateRow`, 'gate_id_only', { g: { id: 'gid', hit: false, activated: false, blocked: false } });
  o(ops, `${f}.fmtGateRow`, 'gate_none', { g: { value: 'v' } });

  return [fx('golden_dog_lib', 'golden-dog-miss lib.mjs pure functions', 'test/_test_golden_dog_miss.cjs', ops)];
}

// ─────────────────────── mine-ladder cases ───────────────────────
function buildMineLadderFixture() {
  const ops = [];
  const tok = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const rows = [];
  for (let i = 0; i < 5; i++) {
    rows.push({
      token_address: tok, trade_type: i % 2 ? 'sell' : 'buy', trader_address: '0xW' + (i % 2),
      sender_address: null, price_bnb: 1 + i * 0.1, bnb_amount: 0.02, token_amount: 100,
      block_number: 100 + i, block_time: new Date(1767225600000 + i * 1000).toISOString(),
      tx_hash: '0x' + (i + 1).toString(16).padStart(64, '0'), log_index: 0, price_outlier: false,
    });
  }
  const meta = { address: tok, createdAt: '2026-01-01T00:00:00.000Z', totalSupply: 1000, symbol: 'AAA', creatorAddress: '0xC', platform: 'fourmeme' };
  const legs = [
    { id: 'tA', priority: 1, condition: 'tradeCount >= 3' },
    { id: 'tB', priority: 2, condition: 'tradeCount >= 4' },
    { id: 'tC', priority: 3, condition: 'tradeCount >= 999' },
  ];
  o(ops, 'ml.mineLadderPoints', 'ml_hits', { rowsAsc: rows, meta, legs });
  o(ops, 'ml.mineLadderPoints', 'ml_empty_rows', { rowsAsc: [], meta, legs });
  o(ops, 'ml.mineLadderPoints', 'ml_empty_legs', { rowsAsc: rows, meta, legs: [] });
  o(ops, 'ml.mineLadderPoints', 'ml_missing_token', { rowsAsc: rows.map((r) => ({ ...r, token_address: undefined })), meta, legs });
  o(ops, 'ml.mineLadderPoints', 'ml_bad_cond', { rowsAsc: rows, meta, legs: [{ id: 'bad', priority: 1, condition: 'tradeCount >=' }] });
  o(ops, 'ml.mineLadderPoints', 'ml_sorted_by_priority', { rowsAsc: rows, meta, legs: [
    { id: 'p2', priority: 2, condition: 'tradeCount >= 1' },
    { id: 'p1', priority: 1, condition: 'tradeCount >= 1' },
  ] });
  return [fx('mine_ladder', 'mine-ladder.mjs mineLadderPoints (FA replay ladder trigger mining)', 'test/_test_buy_point_lib.cjs L', ops)];
}

// ─────────────────────── daily parse cases (N3) ───────────────────────
function buildDailyParseFixture() {
  const ops = [];
  const step3 = [
    '[build-token-profiles] virtual 实验 572033ad-xxxx 处理中（sc=bsc-v2）',
    'token 全集 1234',
    'ticks 456789 / 1200 token（34567ms）',
    '── 分类分布 ──',
    '  wash             123',
    '  high_mcap_wash    45',
    '写入 token_profiles 1234 行（source=offline, bsc-v2.4）',
  ].join('\n');
  o(ops, 'dp.token', 'dp_token_protocol', { out: step3 });
  o(ops, 'dp.token', 'dp_token_crlf', { out: step3.replace(/\n/g, '\r\n') });
  o(ops, 'dp.token', 'dp_token_progress_and_cat', {
    out: '  wash   4\n   bad\n -- wash   9\n  wash 12   \n写入 token_profiles 7 行（source=offline,  bsc-v3 ）',
  });
  const step4 = [
    '[阶段1] stale 1234567 行 / 45.6 万 trader / HF(count≥3)=12345 / 89s',
    '[阶段3] 8901 token → 有分类行 7654（85.9%）/ 1s',
    '[阶段4] 12345 个 HF 钱包 profile / 45s',
    '  upsert 200/12345',
    '=== 完成 === upsert 12345 行（threshold=3 days=14）',
  ].join('\n');
  o(ops, 'dp.wallet', 'dp_wallet_protocol', { out: step4 });
  o(ops, 'dp.wallet', 'dp_wallet_crlf', { out: step4.replace(/\n/g, '\r\n') });
  o(ops, 'dp.wallet', 'dp_wallet_no_ws', { out: '[阶段1]stale 10 行 / x HF(count≥3)=5\n[阶段3]1 token → 有分类行 2\n[阶段4]3个 HF 钱包 profile\n=== 完成 === upsert 4 行' });
  o(ops, 'dp.wallet', 'dp_wallet_newline_ws', { out: '[阶段1]\nstale 10 行 / x HF(count≥3)=5' });
  o(ops, 'dp.wallet', 'dp_wallet_progress_only', { out: '[阶段4] 100 个 HF 钱包 profile / 1s\n  upsert 50/100' });
  const scan = [
    '[拉取] 完成：DB 4494487 行 → 内存 3628398 行（362.8 万，3.8 min）',
    '[Pass1] 钱包 81167 → 活跃（>= 5 token）19895',
    '[Pass2] token 首买索引 34644，配对评估 1,573,556 次，pair 总数 827,188',
    '[缓存] pair 统计 dump → /home/ubuntu/richer-js/data/copy-trade-pairs.json.gz（827,188 对，12.8 MB）',
  ].join('\n');
  o(ops, 'dp.sybilScan', 'dp_scan_protocol', { out: scan });
  o(ops, 'dp.sybilScan', 'dp_scan_spaces', { out: scan.replace('[拉取] 完成：DB', '[拉取]完成：DB') });
  o(ops, 'dp.sybilScan', 'dp_scan_nodump', {
    out: '[拉取] 完成：DB 10 行 → 内存 5 行\n[Pass1] 钱包 3 → 活跃（>= 2 token）1\n[Pass2] token 首买索引 1，配对评估 2 次，pair 总数 1\n[缓存] pair 统计 dump →（9 对，1.5 MB）',
  });
  const build = [
    'pair 缓存: 827188 条（days=14，wallets 统计 19895 个）',
    '判据模式: edgeMode=and (一档两比>=0.7 / 二档两比>=0.85)',
    '一档强边(co>=50 且 同步卖>=0.7 且 等额>=0.7): 768 条',
    '二档强边(co>=20 且 同步卖>=0.85 且 等额>=0.85): 617 条',
    '分发号(零买入纯卖 tokens>=50): 148 个',
    '大簇(size>=3): 149 个，钱包并集（含分发号）798 个',
    '已写入 /home/ubuntu/richer-js/config/rosters/sybil-clusters.json（149 簇 + 148 分发号 / 798 钱包）',
  ].join('\n');
  o(ops, 'dp.sybilBuild', 'dp_build_protocol', { out: build });
  o(ops, 'dp.sybilBuild', 'dp_build_bad_days', { out: 'pair 缓存: 10 条（days=abc，wallets 统计 5 个）\n判据模式: edgeMode=or' });
  o(ops, 'dp.sybilBuild', 'dp_build_bad_wallets', { out: 'pair 缓存: 10 条（days=14，wallets 统计 abc个）' });
  o(ops, 'dp.sybilBuild', 'dp_build_old_cache', { out: 'pair 缓存: 10 条（days=14，wallets 统计 无（老缓存））\n判据模式: edgeMode=and' });
  o(ops, 'dp.sybilBuild', 'dp_build_no_unit', {
    out: '一档强边(x): 12 只\n二档强边(x): 3 只\n分发号(零买入纯卖 tokens>=4): 5 只\n大簇(size>=3): 2 个，钱包并集（含分发号）6 只\n已写入 p（1 簇 + 2 分发号 / 3 只）',
  });
  // Edge parity (T13): JS \s spans newlines, ^/$/m line terminators, lazy .*?,
  // \S+ backtracking, parseInt/parseFloat coercion & NaN fallback rules.
  o(ops, 'dp.token', 'dp_token_newline_ws', { out: 'token 全集\n\n123\nticks\n1\n/\n2\ntoken（\n3\nms）\n写入 token_profiles\n7\n行（source=offline,\n bsc-v3 \n）' });
  o(ops, 'dp.token', 'dp_token_write_empty_version', { out: '写入 token_profiles 7 行（source=offline,）' });
  o(ops, 'dp.token', 'dp_token_line_terms', { out: 'token 全集 123\rfoo\n  wash 1\u2028  high_mcap_wash 2\u2029  normal 3\n  wash 4\n  wash    9999999999999999999999999' });
  o(ops, 'dp.wallet', 'dp_wallet_stage_newlines', { out: '[阶段1]\nstale\n10\n行\nx HF(count≥\n3)=5\n[阶段3]\n8901\ntoken → 有分类行\n7654\n[阶段4]\n12345\n个 HF 钱包 profile\n===\n完成\n===\nupsert\n12345\n行' });
  o(ops, 'dp.wallet', 'dp_wallet_done_mid_line', { out: '=== foo === 完成 === upsert 12345 行' });
  o(ops, 'dp.sybilScan', 'dp_scan_newlines', { out: '[拉取]\n完成：DB\n10\n行\n→\n内存\n5\n行\n[Pass1]\n钱包\n10\n→\n活跃（>=\n5\ntoken）3\n[Pass2]\ntoken 首买索引\n3，配对评估\n1,234\n次，pair 总数\n5,678\n[缓存]\npair 统计 dump →\n/a/b\n（\n9\n对，\n1.5\nMB）' });
  o(ops, 'dp.sybilScan', 'dp_scan_comma_nan_no_dump_fallback', { out: '[Pass2] token 首买索引 3，配对评估 , 次，pair 总数 5,678\n[缓存] pair 统计 dump → x（9 对，1.5 MB）' });
  o(ops, 'dp.sybilScan', 'dp_scan_dump_path_paren_backtrack', { out: '[缓存] pair 统计 dump → a（b（9 对，1.2.3 MB）' });
  o(ops, 'dp.sybilScan', 'dp_scan_dump_path_space_reject', { out: '[缓存] pair 统计 dump → a b（9 对，1.5 MB）' });
  o(ops, 'dp.sybilScan', 'dp_scan_dump_comma_only', { out: '[缓存] pair 统计 dump → x（, 对，. MB）' });
  o(ops, 'dp.sybilBuild', 'dp_build_newlines', { out: 'pair 缓存:\n10\n条（days=\n14，wallets 统计\n5\n个）\n判据模式:\nedgeMode=\nor\n大簇(size>=3): 2\n个，钱包并集（含分发号）\n6\n个\n已写入\np\n（\n1\n簇\n+\n2\n分发号\n/\n3\n钱包）' });
  o(ops, 'dp.sybilBuild', 'dp_build_write_path_paren_backtrack', { out: '已写入 p（q（1 簇 + 2 分发号 / 3 钱包）' });
  o(ops, 'dp.sybilBuild', 'dp_build_write_path_space_reject', { out: '已写入 p q（1 簇 + 2 分发号 / 3 钱包）' });
  o(ops, 'dp.sybilBuild', 'dp_build_cache_zero_wallets', { out: 'pair 缓存: 10 条（days=14，wallets 统计 0 个）\n判据模式: edgeMode=android' });
  // QA B1: JS `/\s*([^）]+)/` backtracks so whitespace-only version matches
  // (trim → ""); zero chars between comma and `）` does NOT match.
  o(ops, 'dp.token', 'dp_token_write_ws_only_version', { out: '写入 token_profiles 7 行（source=offline, ）' });
  o(ops, 'dp.token', 'dp_token_write_ws_newline_version', { out: '写入 token_profiles 7 行（source=offline, \n）' });
  o(ops, 'dp.token', 'dp_token_write_ws_bom_ls_cr_version', { out: '写入 token_profiles 7 行（source=offline,\ufeff\u2028\u2029 \r\n\t）' });
  o(ops, 'dp.token', 'dp_token_write_ws_prefix_version', { out: '写入 token_profiles 7 行（source=offline, \n\u2028\ufeff bsc-v3\u3000）' });
  o(ops, 'dp.token', 'dp_token_ws_bom_ls_protocol', { out: 'token 全集\ufeff\u2028\n123\nticks\u000b1\u2028/\u30002 token（3ms）\n写入 token_profiles 7 行（source=offline, \u00a0）' });
  return [fx('daily_parse', 'daily-model-update/lib/parse.js protocol parsers (incl CRLF/malformed)', 'test/_test_daily_parse_summary.cjs + QA N3 + T13 edges + QA B1', ops)];
}

// ─────────────────────── dispatcher (shared by recording + check) ───────────────────────
function runOp(op, input) {
  switch (op) {
    case 'tc.constants':
      return { CLASSIFIER_VERSION: TC.CLASSIFIER_VERSION, MAP_DUST_BNB: TC.MAP_DUST_BNB, MIN_TICKS: CONST.MIN_TICKS, MIN_PRICE_UPDATE_BNB: CONST.MIN_PRICE_UPDATE_BNB, FLOOR_MC: CONST.FLOOR_MC, FLASH_CRASH_WINDOW_MS: CONST.FLASH_CRASH_WINDOW_MS, FLASH_CRASH_DROP_THRESHOLD: CONST.FLASH_CRASH_DROP_THRESHOLD, FLASH_CRASH_REBOUND_K: CONST.FLASH_CRASH_REBOUND_K, VIOLENT_BLOCK_PRE_MS: CONST.VIOLENT_BLOCK_PRE_MS, VIOLENT_BLOCK_POST_MS: CONST.VIOLENT_BLOCK_POST_MS, VIOLENT_BLOCK_TOP_K: CONST.VIOLENT_BLOCK_TOP_K, VIOLENT_BLOCK_DROP_THRESHOLD: CONST.VIOLENT_BLOCK_DROP_THRESHOLD, BLOCK_DUMP_MAX_BLOCKS: CONST.BLOCK_DUMP_MAX_BLOCKS, BLOCK_DUMP_DROP_THRESHOLD: CONST.BLOCK_DUMP_DROP_THRESHOLD };
    case 'tc.scoringParams': return CONST.DEFAULT_SCORING_PARAMS;
    case 'tc.opbDefaults': return CONST.OPB_DEFAULTS;
    case 'tc.mapDbTickRow': return TC.mapDbTickRow(input.t);
    case 'tc.findFlashCrashPeriod':
      return TC.findFlashCrashPeriod(input.ticks, input.peakTimeMs === undefined ? {} : { peakTimeMs: input.peakTimeMs });
    case 'tc.findBlockDump': return TC.findBlockDump(input.ticks, input.options === undefined ? {} : input.options);
    case 'tc.computeTickMetrics': return TC.computeTickMetrics(input.ticks, input.totalSupply === undefined ? 0 : input.totalSupply);
    case 'tc.computeViolentCrashBlocks': return TC.computeViolentCrashBlocks(input.ticks, input.period);
    case 'tc.computeMaxBlockDropPct': return TC.computeMaxBlockDropPct(input.ticks, input.period);
    case 'tc.isGraduationDump': return TC.isGraduationDump(input.metrics, input.config === undefined ? {} : input.config);
    case 'tc.isPumpAndDump': return TC.isPumpAndDump(input.metrics, input.config === undefined ? {} : input.config);
    case 'tc.classifyFromMetrics':
      return TC.classifyFromMetrics(input.metrics, input.config === undefined ? {} : input.config, input.options === undefined ? {} : input.options);
    case 'tc.classifyToken':
      return TC.classifyToken(input.ticks, input.config === undefined ? {} : input.config, input.options === undefined ? {} : input.options);
    case 'tc.computeFirstIdleVisibleAt': return TC.computeFirstIdleVisibleAt(input.ticks, input.cfg === undefined ? {} : input.cfg);
    case 'cheat.loadAndValidateFixtures': return CHEAT.loadAndValidateFixtures(input.doc);
    case 'cheat.interpret': return CHEAT.interpret(input.obs);
    case 'cheat.assertExpectation': return CHEAT.assertExpectation();
    case 'cheat.buildCase': return CHEAT.buildCase(input.input);
    case 'cheat.updateExpect': return CHEAT.updateExpect(input.oldCase, input.interp, input.because, input.today);
    case 'cheat.anchorCountAt': return CHEAT.anchorCountAt(input.rows, input.isoTime);
    case 'cheat.obsAnchors': return loadRunObsAnchors().obsAnchors(input.d);
    case 'bp.dedupeBuySignals':
      return BP.dedupeBuySignals(input.signals, input.windowSec === undefined ? 60 : input.windowSec);
    case 'bp.sliceAsOf': return BP.sliceAsOf(input.rows, input.n);
    case 'bp.computeForwardReturns':
      return BP.computeForwardReturns(input.rows, input.anchorCount, input.horizonsSec === undefined ? {} : { horizonsSec: input.horizonsSec });
    case 'bp.buildEpisodes': return BP.buildEpisodes(input.trades);
    case 'bp.episodePnlBnb':
      return BP.episodePnlBnb(input.episode, input.markPriceBnb === undefined ? {} : { markPriceBnb: input.markPriceBnb });
    case 'bp.quoteTokenOf': return BP.quoteTokenOf(input.rows);
    case 'bp.buildTradePoints': return BP.buildTradePoints(input.rows, input.expId);
    case 'bp.filterByCheatGrades': return input.gradeMap === undefined ? BP.filterByCheatGrades(input.points) : BP.filterByCheatGrades(input.points, input.gradeMap);
    case 'gd.constants':
      return {
        DEFAULT_MIN_GAIN: GD.DEFAULT_MIN_GAIN,
        DEFAULT_EXCLUDE_CATEGORIES: GD.DEFAULT_EXCLUDE_CATEGORIES,
        FAST_GRADUATION_BELOW_BLOCKS: GD.FAST_GRADUATION_BELOW_BLOCKS,
        POINT_TYPE_LABELS: GD.POINT_TYPE_LABELS,
        CATEGORY_LABELS: GD.CATEGORY_LABELS,
      };
    case 'gd.isFastGraduation': return GD.isFastGraduation(input.input);
    case 'gd.selectGoldenDogs': return GD.selectGoldenDogs(input.profiles, input.opts === undefined ? {} : input.opts);
    case 'gd.computeLegsAgeUnion': return GD.computeLegsAgeUnion(input.buyLegs);
    case 'gd.classifyMissBySignals': return GD.classifyMissBySignals(input.input);
    case 'gd.classifyZeroSignalSubBucket': return GD.classifyZeroSignalSubBucket(input.input);
    case 'gd.normalizeSignal': return GD.normalizeSignal(input.sig);
    case 'gd.legsForReplay': return GD.legsForReplay(input.buyLegs);
    case 'gd.pickEarliestShouldBuy': return GD.pickEarliestShouldBuy(input.hits, input.byId);
    case 'gd.toCsv': return GD.toCsv(input.rows, input.columns);
    case 'gd.fmtGateRow': return GD.fmtGateRow(input.g);
    case 'ml.mineLadderPoints': return ML.mineLadderPoints(input);
    // Protocol parsers are JSON-serialized by the CLI (`JSON.stringify`);
    // JS NaN fields (parseInt/parseFloat failure) become null in JSON.
    case 'dp.token': return JSON.parse(JSON.stringify(DAILY.parseTokenProfileRun(input.out)));
    case 'dp.wallet': return JSON.parse(JSON.stringify(DAILY.parseWalletProfilesRun(input.out)));
    case 'dp.sybilScan': return JSON.parse(JSON.stringify(DAILY.parseSybilScanRun(input.out)));
    case 'dp.sybilBuild': return JSON.parse(JSON.stringify(DAILY.parseSybilBuildRun(input.out)));
    default:
      throw new Error(`unknown op ${op}`);
  }
}

async function main() {
  CHEAT = await import(path.join(ROOT, 'scripts/cheat-detection/lib.mjs'));
  BP = await import(path.join(ROOT, 'scripts/buy-point/lib.mjs'));
  GD = await import(path.join(ROOT, 'scripts/golden-dog-miss/lib.mjs'));
  ML = await import(path.join(ROOT, 'scripts/buy-point/mine-ladder.mjs'));

  const checks = process.argv.includes('--check');
  const allFx = [
    ...buildTokenClassifierFixture(),
    ...buildCheatFixture(),
    ...buildBuyPointFixture(),
    ...buildGoldenDogFixture(),
    ...buildMineLadderFixture(),
    ...buildDailyParseFixture(),
  ].map((f) => ({
    ...f,
    ops: f.ops.map((e) => ({
      op: e.op,
      expectId: e.expectId,
      input: encode(e.input),
      expect: expectOf(() => runOp(e.op, e.input)),
    })),
  }));

  const SOURCE_FILES = [
    'scripts/shared/token-classifier.js',
    'scripts/shared/classifier-constants.js',
    'scripts/cheat-detection/lib.mjs',
    'scripts/cheat-detection/run.mjs',
    'scripts/buy-point/lib.mjs',
    'scripts/buy-point/mine-ladder.mjs',
    'scripts/golden-dog-miss/lib.mjs',
    'scripts/daily-model-update/lib/parse.js',
  ];
  const sourceSha256 = {};
  for (const rel of SOURCE_FILES.slice().sort()) {
    sourceSha256[rel] = sha256(fs.readFileSync(path.join(ROOT, rel)));
  }
  const specSha256 = sha256(fs.readFileSync(path.join(ROOT, SPEC_REL)));

  const header = {
    schemaVersion: 1,
    generatedBy: GENERATED_BY,
    baselineCommit: BASELINE_COMMIT,
    spec: SPEC_REL,
    specSha256,
    nodeVersion: process.version,
    encoding: {
      codec: 'scripts/rust-parity/core-fixture-codec.cjs',
      conventions: '$jsNumber: NaN/Infinity/-Infinity/-0；$jsUndefined；$jsSet；$jsMap；$jsThrow{name,message}；缺失键≠null',
    },
    sourceSha256,
  };

  let totalOps = 0;
  let totalIds = 0;
  const indexEntries = [];
  const outputs = new Map();
  for (const f of allFx) {
    const doc = { ...header, fixtureId: `tools.${f.id}`, description: f.description, sourceTest: f.sourceTest, notes: f.notes, ops: f.ops };
    const text = `${JSON.stringify(doc, null, 2)}\n`;
    // Author-host path leak guard (daily_parse protocol samples intentionally
    // show literal `/home/ubuntu/...` CLI text, which is not a host path leak).
    if (/(?:\/Users\/|\/private\/|\/var\/folders\/|[A-Za-z]:\\)/.test(text)) {
      throw new Error(`${f.id}.json 含本机绝对路径`);
    }
    outputs.set(`${f.id}.json`, text);
    totalOps += f.ops.length;
    totalIds += new Set(f.ops.map((e) => e.expectId)).size;
    indexEntries.push({
      id: f.id, file: `${f.id}.json`, description: f.description, kind: 'ops', opCount: f.ops.length,
      expectIds: [...new Set(f.ops.map((e) => e.expectId))],
      bytes: Buffer.byteLength(text, 'utf8'), sha256: sha256(Buffer.from(text, 'utf8')),
    });
  }
  // CLI JS-oracle fixture is produced by record-m3-tools-cli-fixtures.cjs; register it
  // here (same index, deterministic bytes/sha) so index covers all 7 fixture files.
  const cliFile = 'golden_dog_cli.json';
  const cliPath = path.join(OUT_DIR, cliFile);
  if (!fs.existsSync(cliPath)) {
    throw new Error(`缺少 ${cliFile}：请先运行 node scripts/rust-parity/record-m3-tools-cli-fixtures.cjs`);
  }
  const cliText = fs.readFileSync(cliPath, 'utf8');
  const absRe = /(?:\/(?:Users|private|home|tmp|var|root)\/|[A-Za-z]:\\)/;
  if (absRe.test(cliText)) throw new Error(`${cliFile} 含绝对路径（先重录 CLI recorder）`);
  const cliDoc = JSON.parse(cliText);
  const cliCases = Array.isArray(cliDoc.cases) ? cliDoc.cases : [];
  const cliCaseIds = cliCases.map((c) => c.id);
  if (cliCases.length === 0 || new Set(cliCaseIds).size !== cliCaseIds.length) {
    throw new Error(`${cliFile} cases 缺失或 id 重复`);
  }
  indexEntries.push({
    id: 'golden_dog_cli',
    file: cliFile,
    description: 'golden-dog-miss CLI JS oracle (real run.mjs under sandbox: exitCode/stdout/stderr/files)',
    kind: 'cli-oracle',
    opCount: 0,
    expectIds: [],
    cases: cliCases.length,
    caseIds: cliCaseIds,
    bytes: Buffer.byteLength(cliText, 'utf8'),
    sha256: sha256(Buffer.from(cliText, 'utf8')),
    generatedBy: 'scripts/rust-parity/record-m3-tools-cli-fixtures.cjs',
  });
  // Batch2 (and later) fixtures produced by separate recorders: register them here
  // from deterministic file bytes/counts/sha so index covers every tools fixture.
  const EXTRA_FIXTURES = [
    { id: 'buy_point_state', file: 'buy_point_state.json', kind: 'ops', description: 'buy-point state builder JS oracle (snapshot → Jeev state text / truncation)' },
    { id: 'buy_point_run', file: 'buy_point_run.json', kind: 'cli-oracle', description: 'buy-point run --dry JS oracle (real run.mjs sandbox: exitCode/stdout/stderr/archive)' },
    { id: 'buy_point_build_set', file: 'buy_point_build_set.json', kind: 'cli-oracle', description: 'buy-point build-set JS oracle (fake PostgREST sandbox: exitCode/stdout/stderr/set+ticks files)' },
    { id: 'strategy_tools_pure', file: 'strategy_tools_pure.json', kind: 'ops', description: 'migrate-sell-debounce-legs + clone-experiment + deploy-factor-generation-pack pure functions' },
    { id: 'strategy_tools_cli', file: 'strategy_tools_cli.json', kind: 'cli-oracle', description: 'strategy deploy/derive-pack/migrate-debounce + clone-experiment CLI JS oracle' },
    { id: 'noconv_tokens', file: 'noconv_tokens.json', kind: 'cli-oracle', description: 'tmp-noconv-tokens widened buy-signal matching JS oracle' },
    { id: 'exp_cleanup_pure', file: 'exp_cleanup_pure.json', kind: 'ops', description: 'exp-cleanup unified + legacy four-step pure JS oracle (selectCandidates/parseArgs/isTransientError/chunkArray/md5/regex safe subset)' },
    { id: 'backtest_token_case', file: 'backtest_token_case.json', kind: 'cli-oracle', description: 'backtest-token-case create/run/report CLI JS oracle (sandbox exitCode/stdout/stderr/files)' },
    { id: 'roster_pure', file: 'roster_pure.json', kind: 'ops', description: 'sybil roster + copy-roster-build + machine wallet roster pure JS oracle' },
    { id: 'participant_profile', file: 'participant_profile.json', kind: 'ops', description: 'participant-profile select/aggregate pure JS oracle' },
    { id: 'case_collection_sync_cli', file: 'case_collection_sync_cli.json', kind: 'cli-oracle', description: 'case-sync CLI JS oracle (real sync-case-collection.cjs under sandbox: exitCode/stdout/stderr/final state)' },
    { id: 'gmgn_wallet_profiles', file: 'gmgn_wallet_profiles.json', kind: 'cli-oracle', description: 'build-gmgn-wallet-profiles CLI JS oracle (fake PostgREST + scripted GMGN API sandbox: row/rank/rate-limit exits/queries/upserts)' },
    { id: 'gmgn_token_forensics', file: 'gmgn_token_forensics.json', kind: 'cli-oracle', description: 'gmgn-token-forensics CLI JS oracle (fake PostgREST + scripted GMGN API sandbox: shape/distribution/top15/topN/fetch-miss)' },
    { id: 'copy_scan_pure', file: 'copy_scan_pure.json', kind: 'ops', description: 'scan-copy-trade-clusters pass1/pass2/report pure JS oracle (vm-extracted functions)' },
    { id: 'scan_copy_trade_clusters_cli', file: 'scan_copy_trade_clusters_cli.json', kind: 'cli-oracle', description: 'scan-copy-trade-clusters CLI JS oracle (virtual fs + fake PostgREST sandbox: fresh/from-cache/commit/errors)' },
    { id: 'build_sybil_clusters_cli', file: 'build_sybil_clusters_cli.json', kind: 'cli-oracle', description: 'build-sybil-clusters CLI JS oracle (temp-root copy: dry/commit/stable/or/old-cache/errors)' },
    { id: 'build_machine_wallets_roster_cli', file: 'build_machine_wallets_roster_cli.json', kind: 'cli-oracle', description: 'build-machine-wallets-roster CLI JS oracle (fake gmgn_wallet_profiles: dry/write/version/pagination)' },
  ];
  const mergedSourceSha256 = { ...sourceSha256 };
  let totalCases = cliCases.length;
  for (const meta of EXTRA_FIXTURES) {
    const p = path.join(OUT_DIR, meta.file);
    if (!fs.existsSync(p)) {
      throw new Error(`缺少 ${meta.file}：请先运行对应 m3-tools-* recorder`);
    }
    const ftext = fs.readFileSync(p, 'utf8');
    if (absRe.test(ftext)) throw new Error(`${meta.file} 含绝对路径`);
    const fdoc = JSON.parse(ftext);
    if (fdoc.fixtureId !== `tools.${meta.id}` && meta.kind === 'ops' && meta.id !== 'noconv_tokens') {
      throw new Error(`${meta.file} fixtureId 不匹配: ${fdoc.fixtureId}`);
    }
    if (fdoc.specSha256 !== header.specSha256) {
      throw new Error(`${meta.file} specSha256 不匹配（spec 变更后须重录）`);
    }
    if (fdoc.baselineCommit !== header.baselineCommit) {
      throw new Error(`${meta.file} baselineCommit 不匹配`);
    }
    for (const [rel, sha] of Object.entries(fdoc.sourceSha256 || {})) {
      if (mergedSourceSha256[rel] && mergedSourceSha256[rel] !== sha) {
        throw new Error(`${meta.file} sourceSha256 冲突 ${rel}`);
      }
      mergedSourceSha256[rel] = sha;
    }
    const bytes = Buffer.byteLength(ftext, 'utf8');
    const sha256Hex = sha256(Buffer.from(ftext, 'utf8'));
    if (meta.kind === 'ops') {
      const fops = Array.isArray(fdoc.ops) ? fdoc.ops : [];
      const ids = [...new Set(fops.map((o) => o.expectId))];
      if (fops.length === 0 || ids.length !== fops.length) {
        throw new Error(`${meta.file} ops 缺失或 expectId 重复`);
      }
      totalOps += fops.length;
      totalIds += ids.length;
      indexEntries.push({
        id: meta.id, file: meta.file, description: meta.description, kind: 'ops',
        opCount: fops.length, expectIds: ids, bytes, sha256: sha256Hex,
      });
    } else {
      const fcases = Array.isArray(fdoc.cases) ? fdoc.cases : [];
      const ids = fcases.map((c) => c.id);
      if (fcases.length === 0 || new Set(ids).size !== ids.length) {
        throw new Error(`${meta.file} cases 缺失或 id 重复`);
      }
      totalCases += fcases.length;
      indexEntries.push({
        id: meta.id, file: meta.file, description: meta.description, kind: 'cli-oracle',
        opCount: 0, expectIds: [], cases: fcases.length, caseIds: ids,
        bytes, sha256: sha256Hex, generatedBy: fdoc.generatedBy,
      });
    }
  }
  const mergedKeys = Object.keys(mergedSourceSha256).sort();
  const mergedSource = {};
  for (const k of mergedKeys) mergedSource[k] = mergedSourceSha256[k];
  header.sourceSha256 = mergedSource;
  const totalFixtureFiles = indexEntries.length;
  const indexDoc = {
    ...header, fixtures: indexEntries, totalOps, totalExpectIds: totalIds,
    totalCases, totalFixtureFiles,
  };
  const indexText = `${JSON.stringify(indexDoc, null, 2)}\n`;
  if (absRe.test(indexText)) throw new Error('index.json 含绝对路径');
  outputs.set('index.json', indexText);

  if (checks) {
    let bad = 0;
    for (const [name, text] of outputs) {
      const p = path.join(OUT_DIR, name);
      const cur = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
      if (cur !== text) {
        console.error(`MISMATCH ${name}`);
        bad++;
      }
    }
    if (bad) process.exit(1);
    console.log(`OK --check：${allFx.length} op fixtures + ${cliCases.length} CLI cases + index 字节一致（${totalOps} ops / ${totalIds} expectIds / ${totalFixtureFiles} files）`);
    return;
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const [name, text] of outputs) fs.writeFileSync(path.join(OUT_DIR, name), text, 'utf8');
  console.log(`wrote ${allFx.length} op fixtures + CLI index → ${OUT_DIR}（${totalOps} ops / ${totalIds} expectIds / ${totalFixtureFiles} files / ${totalCases} CLI cases）`);
}

main().catch((e) => { console.error(e && e.stack ? e.stack : e); process.exit(1); });
