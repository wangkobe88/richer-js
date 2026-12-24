#!/usr/bin/env node
'use strict';
/**
 * M3 buy-point-analysis JS oracle fixtures 录制器（零 DB 零网络）。
 *
 * 用法：
 *   node scripts/rust-parity/record-m3-buy-point-fixtures.cjs [--out <dir>] [--only <domain|file>] [--check]
 *     （缺省：重算 + 写盘 + 自检）
 *   node scripts/rust-parity/record-m3-buy-point-fixtures.cjs --check
 *     （确定性重放/字节比对，不写盘；磁盘内容与重算不一致则退出非零）
 *
 * 所有 expected 由真实 JS 源码执行得出（harness = m3-buy-point-harness.cjs；目标模块直接
 * require；CHIP_GATE_ENABLED=true 使用内存 Module._compile 副本；service 均注入 stub
 * dbClient/pullTicks/arbBotWallets/固定时钟；定时器用虚拟调度，不改仓库 JS）。
 * 编码：scripts/rust-parity/core-fixture-codec.cjs（$jsNumber/$jsUndefined/$jsMap/$jsSet/$jsThrow）。
 * 详见 docs/rust-migration/specs/richer-analysis/buy-point-analysis.md §6.2。
 */
process.env.TZ = 'UTC';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const H = require('./m3-buy-point-harness.cjs');
const { encode, decode, validateEncoded, sha256Hex } = H;

const ROOT = H.ROOT;
const BASELINE_COMMIT = H.BASELINE_COMMIT;
const SPEC_REL = H.SPEC_REL;
const GENERATED_BY = 'scripts/rust-parity/record-m3-buy-point-fixtures.cjs';
const DEFAULT_OUT = path.join(ROOT, 'rust', 'fixtures', 'analysis', 'buy-point');
const SPEC_SHA256 = sha256Hex(fs.readFileSync(path.join(ROOT, SPEC_REL), 'utf8'));
const NODE_VERSION = process.version;

const SOURCE_FILES = [
  'src/market-analysis/buy-point-snapshot.js',
  'src/market-analysis/buy-point-result-mapper.js',
  'src/market-analysis/BuyPointCheckService.js',
  'src/market-analysis/participant-profile.js',
  'src/market-analysis/cheat-snapshot.js',
  'src/market-analysis/launch-price.js',
  'src/market-analysis/factor-responders.js',
  'src/market-analysis/factor-pre-buy-check.js',
  'src/market-analysis/module-registry.js',
  'src/market-analysis/point-type-router.js',
  'src/trading-engine/core/gate-layer.js',
  'src/trading-engine/pre-check/aggregator-routers.js',
  'config/rosters/famous-copy-wallets.json',
  'scripts/buy-point/data/manual-anchors.json',
];
const SOURCE_SHA256 = {};
for (const f of SOURCE_FILES.slice().sort()) SOURCE_SHA256[f] = sha256Hex(fs.readFileSync(path.join(ROOT, f), 'utf8'));

const REQUIRED_MODS = [
  'src/market-analysis/buy-point-snapshot.js',
  'src/market-analysis/buy-point-result-mapper.js',
  'src/market-analysis/BuyPointCheckService.js',
  'src/market-analysis/participant-profile.js',
  'src/trading-engine/core/gate-layer.js',
  'src/market-analysis/factor-pre-buy-check.js',
  'src/market-analysis/factor-responders.js',
  'src/market-analysis/point-type-router.js',
];
const REQ = (rel) => require(path.join(ROOT, rel));
const SN = REQ('src/market-analysis/buy-point-snapshot.js');
const MAP = REQ('src/market-analysis/buy-point-result-mapper.js');
const FP = REQ('src/market-analysis/factor-pre-buy-check.js');
const PP = REQ('src/market-analysis/participant-profile.js');

// ───────────────────────── 夹具工厂（与 _test_buy_point_lib 同款输入构造） ─────────────────────────
const T0 = '2026-11-03T10:00:00.000Z';
const at = (dt) => new Date(Date.parse(T0) + dt * 1000).toISOString();
function row(dt, side, wallet, bnb, price, tok, opts = {}) {
  return {
    block_time: at(dt), block_number: opts.block ?? 1000 + dt, log_index: opts.li ?? 0,
    trade_type: side === 'BUY' ? 'buy' : 'sell',
    trader_address: opts.trader !== undefined ? opts.trader : wallet,
    sender_address: opts.sender !== undefined ? opts.sender : wallet,
    bnb_amount: bnb, token_amount: tok, price_bnb: price,
    price_outlier: opts.outlier === true,
    tx_hash: opts.tx !== undefined ? opts.tx : '0x' + String(1e6 + dt * 10 + (opts.li ?? 0)),
    quote_token: opts.quote !== undefined ? opts.quote : null,
  };
}
const CREATOR = '0x' + 'aa'.repeat(20);
const W_B = '0x' + 'bb'.repeat(20);
const W_C = '0x' + 'cc'.repeat(20);
const W_D = '0x' + 'dd'.repeat(20);
const W_E = '0x' + 'ee'.repeat(20);
const W_F = '0x' + 'ff'.repeat(20);
const W_G = '0x' + '11'.repeat(20);
const W_H = '0x' + '22'.repeat(20);
const ROUTER = '0x1de460f363af910f51726def188f9004276bf4bc';
const E9 = 1e-9;
const metaA = { address: '0x' + 'ab'.repeat(20), symbol: 'TEST', name: 'Test Token', createdAt: T0, creatorAddress: CREATOR, totalSupply: 1e9 };
const metaFlap = { ...metaA, platform: 'flap' };
const metaFm = { ...metaA, platform: 'fourmeme' };

const rowsA = [
  row(5, 'BUY', CREATOR, 0.5, 1.0 * E9, 5e8),
  row(20, 'BUY', W_B, 1.0, 1.1 * E9, 9e8),
  row(35, 'BUY', W_C, 0.2, 1.2 * E9, 1.6e8),
  row(50, 'BUY', W_D, 0.3, 1.3 * E9, 2.3e8),
  row(65, 'BUY', W_B, 0.8, 1.5 * E9, 5.3e8),
  row(80, 'SELL', CREATOR, 0.25, 1.4 * E9, 1.8e8),
  row(95, 'BUY', W_E, 0.1, 1.6 * E9, 6.25e7),
  row(100, 'BUY', ROUTER, 0.4, 99 * E9, 2e7, { outlier: true, sender: null }),
  row(110, 'BUY', W_F, 0.6, 2.0 * E9, 3e8, { trader: ROUTER }),
  row(110, 'BUY', W_G, 0.1, 1.95 * E9, 5e7, { li: 1 }),
  row(125, 'SELL', W_E, 0.05, 1.8 * E9, 2.7e7),
  row(140, 'BUY', W_C, 0.15, 1.7 * E9, 8.8e7),
  row(155, 'BUY', W_H, 0.05, 1.55 * E9, 3.1e7),
  row(170, 'SELL', W_D, 0.2, 1.5 * E9, 1.15e8),
  row(185, 'BUY', W_G, 0.12, 1.4 * E9, 8.6e7),
  row(185, 'SELL', W_D, 0.2, 1.4 * E9, 1.15e8),
  row(200, 'BUY', W_H, 0.05, 1.5 * E9, 3.3e7),
  row(215, 'BUY', W_C, 0.1, 1.6 * E9, 6.25e7),
];
const snapA = SN.buildBuyPointSnapshot(rowsA, metaA);
const dA = snapA.buyDerived;

const rowsM = [
  row(10, 'BUY', W_B, 0.1, 1.0 * E9, 1e8),
  row(13, 'BUY', W_C, 0.1, 1.4 * E9, 1e8),
  row(20, 'BUY', W_D, 0.1, 1.2 * E9, 1e8),
  row(22, 'BUY', W_E, 0.1, 1.5 * E9, 1e8),
  row(30, 'BUY', W_F, 0.1, 0.9 * E9, 1e8),
  row(33, 'BUY', W_G, 0.1, 1.35 * E9, 1e8),
  row(40, 'BUY', W_B, 0.1, 1.3 * E9, 1e8),
  row(42, 'BUY', W_C, 0.1, 1.0 * E9, 1e8),
  row(44, 'BUY', W_D, 0.1, 1.3 * E9, 1e8),
];
const rowsB72 = [
  row(10, 'BUY', W_B, 0.2, 1.0 * E9, 1e8),
  row(40, 'BUY', W_C, 0.2, 1.0 * E9, 1e8),
  row(70, 'SELL', W_B, 0.15, 0.98 * E9, 1e8),
  row(87, 'BUY', W_D, 0.3, 1.0 * E9, 1e8),
  row(92, 'SELL', W_E, 0.4, 0.75 * E9, 1e8),
  row(95, 'SELL', W_C, 0.1, 0.75 * E9, 1e8),
  row(98, 'SELL', W_B, 0.1, 0.76 * E9, 1e8),
];

// BP24 canonical rows（fixture #24 全 canonical；非塞单/塞单两套）
const T0_BP24 = '2026-11-25T10:00:00.000Z';
const at24 = (dt) => new Date(Date.parse(T0_BP24) + dt * 1000).toISOString();
const BP24_W = (i) => '0x' + String(i + 0x40).padStart(2, '0').repeat(20).slice(0, 40);
function bp24Row(i, extra = {}) {
  return Object.assign({
    block_time: at24(5 + i * 10), block_number: 1000 + i, log_index: 0,
    trade_type: i % 2 ? 'sell' : 'buy',
    trader_address: BP24_W(i), sender_address: BP24_W(i),
    bnb_amount: 0.05 + i * 0.01, token_amount: 1e6, price_bnb: (1 + i * 0.01) * 1e-9,
    price_outlier: false, tx_hash: '0x' + (2000 + i), quote_token: null,
  }, extra);
}
const BP24_ROWS = Array.from({ length: 8 }, (_, i) => bp24Row(i));
const STUFFING_ROWS = BP24_ROWS.concat(Array.from({ length: 8 }, (_, i) => bp24Row(0, {
  block_time: at24(90), block_number: 2000, log_index: i, trade_type: 'buy',
  trader_address: BP24_W(20 + i), sender_address: BP24_W(20 + i),
  bnb_amount: 0.05, token_amount: 5e7, price_bnb: 1e-9, tx_hash: '0x' + (2100 + i),
})));
const BP24_META = {
  symbol: 'BP24', name: 'Canonical BP24', platform: 'flap',
  createdAtMs: Date.parse(T0_BP24), creatorAddress: BP24_W(60), totalSupply: 1e9,
};

// ───────────────────────── 通用 op/fixture 构建 ─────────────────────────
function o(ops, op, expectId, input, extra = {}) {
  const item = { op, expectId };
  if (input !== undefined) item.input = input;
  if (extra.jsOnly === true) item.jsOnly = true;
  if (extra.description !== undefined) item.description = extra.description;
  return ops.push(item);
}
function fx(id, description, sourceTest, ops, notes) {
  return { id, description, sourceTest: sourceTest || null, notes: notes || null, ops };
}
function snap(ops, id, rows, meta, options, extra) {
  const input = { rows, tokenMeta: meta };
  if (options !== undefined) input.options = options;
  o(ops, 'snapshot.build', id, input, extra);
}
function optsNull(extra = {}) { return Object.assign({ famousRoster: null }, extra); }

const mkAns = (id, bucket, prob = 0.9) => ({ [id]: { probabilities: { [bucket]: prob, [bucket === 'good' ? 'neutral' : 'good']: 1 - prob } } });
const fullAnswers = () => ({
  ...mkAns('price_trend', 'fast_up'),
  ...mkAns('activity_level', 'mid'),
  ...mkAns('holder_concentration', 'none'),
  ...mkAns('price_level', 'near_launch'),
  ...mkAns('market_pattern', 'none', 0.8),
  ...mkAns('entry_shape', 'normal_dip'),
});

// ══════════════════════════════════════════════════════════════════════
// 文件定义
// ══════════════════════════════════════════════════════════════════════

function fileExports() {
  const ops = [];
  o(ops, 'meta.exports', 'bp_meta_exports');
  return {
    domain: 'exports', relFile: 'exports_constants.json', module: 'richer-analysis::buy_point::constants',
    jsModule: ['src/market-analysis/buy-point-snapshot.js', 'src/market-analysis/buy-point-result-mapper.js', 'src/market-analysis/BuyPointCheckService.js', 'src/market-analysis/participant-profile.js', 'src/market-analysis/factor-responders.js'],
    description: '导出/常量/键集锁：snapshot 17 导出与常数值、mapper 15 导出与 14 常量、service 2 导出+25 方法+stats 28 键+DEFAULTS+config 探针（num 下限回默认）、participant-profile 5 导出+常量、factor-responders BPF3 空答案、空快照 buyDerived 76/activity 28/win 11/chip 13/openSeg 7/anchors 146 键序、退役导出绝迹、registry buyPoint policy 分布',
    fixtures: [fx('bp_exports_meta', '导出/常量/键集/服务默认值全览', 'spec §0.1/§2.2/§3.4.1/§3.5.1/§3.6/§3.7.3', ops)],
  };
}

function filePrimitives() {
  const ops = [];
  // bpTEndOf
  o(ops, 'primitives.bpTEndOf', 'end_empty', { ticks: [] });
  o(ops, 'primitives.bpTEndOf', 'end_all_null_undefined', { ticks: [{ dt: null }, {}] });
  o(ops, 'primitives.bpTEndOf', 'end_nan_first_sticky', { ticks: [{ dt: null }, { dt: NaN }, { dt: 10 }, { dt: 20 }] });
  o(ops, 'primitives.bpTEndOf', 'end_finite_then_nan_keeps_finite', { ticks: [{ dt: 5 }, { dt: NaN }, { dt: 20 }] });
  o(ops, 'primitives.bpTEndOf', 'end_zero', { ticks: [{ dt: 0 }, { dt: -5 }, { dt: 0 }] });
  o(ops, 'primitives.bpTEndOf', 'end_reverse_order', { ticks: [{ dt: 50 }, { dt: 10 }, { dt: 30 }] });
  o(ops, 'primitives.bpTEndOf', 'end_string_dt_raw', { ticks: [{ dt: '5' }, { dt: 10 }] });
  o(ops, 'primitives.bpTEndOf', 'end_string_dt_lexicographic', { ticks: [{ dt: '5' }, { dt: '10' }] });
  // bpInWin
  o(ops, 'primitives.bpInWin', 'win_lower_exclusive', { tick: { dt: 25 }, tEnd: 55, W: 30 });
  o(ops, 'primitives.bpInWin', 'win_lower_plus1', { tick: { dt: 26 }, tEnd: 55, W: 30 });
  o(ops, 'primitives.bpInWin', 'win_upper_inclusive', { tick: { dt: 55 }, tEnd: 55, W: 30 });
  o(ops, 'primitives.bpInWin', 'win_above_end', { tick: { dt: 56 }, tEnd: 55, W: 30 });
  o(ops, 'primitives.bpInWin', 'win_dt_null', { tick: { dt: null }, tEnd: 55, W: 30 });
  o(ops, 'primitives.bpInWin', 'win_dt_nan_end_finite', { tick: { dt: NaN }, tEnd: 55, W: 30 });
  o(ops, 'primitives.bpInWin', 'win_end_nan', { tick: { dt: 10 }, tEnd: NaN, W: 30 });
  o(ops, 'primitives.bpInWin', 'win_end_null', { tick: { dt: 10 }, tEnd: null, W: 30 });
  o(ops, 'primitives.bpInWin', 'win_string_both', { tick: { dt: '5' }, tEnd: '5', W: 30 });
  o(ops, 'primitives.bpInWin', 'win_string_lex_10_vs_5', { tick: { dt: '10' }, tEnd: '5', W: 30 });
  // detectSwings
  const relSpec = [
    { dt: 0, priceBnb: 1.0, price: 1.0 },
    { dt: 1, priceBnb: 1.25, price: 1.25 },
    { dt: 2, priceBnb: 0.75, price: 0.75 },
    { dt: 3, priceBnb: 1.0, price: 1.0 },
  ];
  o(ops, 'primitives.detectSwings', 'swings_spec_thr20_float_neg', { rel: relSpec, thrPct: 20 });
  o(ops, 'primitives.detectSwings', 'swings_spec_thr15_peak_priority', { rel: relSpec, thrPct: 15 });
  o(ops, 'primitives.detectSwings', 'swings_default_thr', { rel: relSpec });
  o(ops, 'primitives.detectSwings', 'swings_short_0', { rel: [] });
  o(ops, 'primitives.detectSwings', 'swings_short_1', { rel: [{ dt: 0, priceBnb: 1.0, price: 1.0 }] });
  o(ops, 'primitives.detectSwings', 'swings_monotonic_up', { rel: [{ dt: 0, priceBnb: 1.0 }, { dt: 1, priceBnb: 1.1 }, { dt: 2, priceBnb: 1.2 }], thrPct: 20 });
  o(ops, 'primitives.detectSwings', 'swings_equal_prices', { rel: [{ dt: 0, priceBnb: 1.0 }, { dt: 1, priceBnb: 1.0 }, { dt: 2, priceBnb: 1.0 }], thrPct: 20 });
  o(ops, 'primitives.detectSwings', 'swings_up_down_up', { rel: [
    { dt: 0, priceBnb: 1.0 }, { dt: 1, priceBnb: 1.2 }, { dt: 2, priceBnb: 1.5 },
    { dt: 3, priceBnb: 1.2 }, { dt: 4, priceBnb: 1.0 }, { dt: 5, priceBnb: 1.3 },
  ], thrPct: 20 });
  o(ops, 'primitives.detectSwings', 'swings_zero_prices', { rel: [{ dt: 0, priceBnb: 0 }, { dt: 1, priceBnb: 1 }, { dt: 2, priceBnb: 0.5 }], thrPct: 20 });
  o(ops, 'primitives.detectSwings', 'swings_nan_price', { rel: [{ dt: 0, priceBnb: 1 }, { dt: 1, priceBnb: NaN }, { dt: 2, priceBnb: 0.5 }], thrPct: 20 });
  o(ops, 'primitives.detectSwings', 'swings_string_prices', { rel: [
    { dt: 0, priceBnb: '1.0' }, { dt: 1, priceBnb: '1.25' }, { dt: 2, priceBnb: '0.75' }, { dt: 3, priceBnb: '1.0' },
  ], thrPct: 15 });
  o(ops, 'primitives.detectSwings', 'swings_string_lexicographic', { rel: [
    { dt: 0, priceBnb: '10' }, { dt: 1, priceBnb: '2' }, { dt: 2, priceBnb: '5' },
  ] });
  o(ops, 'primitives.detectSwings', 'swings_mixed_string_number', { rel: [
    { dt: 0, priceBnb: '10' }, { dt: 1, priceBnb: 2 }, { dt: 2, priceBnb: '5' }, { dt: 3, priceBnb: 3 },
  ], thrPct: 20 });
  o(ops, 'primitives.detectSwings', 'swings_null_undefined_price', { rel: [
    { dt: 0, priceBnb: null }, { dt: 1, priceBnb: undefined }, { dt: 2, priceBnb: '1e-9' }, { dt: 3, priceBnb: '2e-9' },
  ], thrPct: 20 });
  o(ops, 'primitives.detectSwings', 'swings_string_zero', { rel: [
    { dt: 0, priceBnb: '0' }, { dt: 1, priceBnb: '1' }, { dt: 2, priceBnb: '0.5' },
  ], thrPct: 20 });
  return {
    domain: 'primitives', relFile: 'primitives_swings.json', module: 'richer-analysis::buy_point::primitives',
    jsModule: ['src/market-analysis/buy-point-snapshot.js'],
    description: 'BP-1 原语：bpTEndOf（null/NaN sticky/有限不被 NaN 覆盖/零/逆序）、bpInWin（半开 (tEnd-W,tEnd]、NaN/null 恒 false）、detectSwings（spec 探针 thr20 -19.999… 不确认峰 / thr15 峰优先、<2、单调、等值、多段、零/NaN 价格）',
    fixtures: [fx('bp_primitives', 'bpTEndOf/bpInWin/detectSwings 边界', 'spec §3.1 / Q-BP-01/02/09', ops)],
  };
}

function fileRowsA() {
  const ops = [];
  snap(ops, 'rows_a_snapshot_default_roster', rowsA, metaA, undefined);
  snap(ops, 'rows_a_snapshot_null_roster', rowsA, metaA, { famousRoster: null });
  snap(ops, 'rows_a_snapshot_arbbot_absent', rowsA, metaA, { famousRoster: null });
  snap(ops, 'rows_a_arbbot_W_B', rowsA, metaA, { famousRoster: null, arbBotWallets: { injected: [W_B] } });
  snap(ops, 'rows_a_arbbot_two', rowsA, metaA, { famousRoster: null, arbBotWallets: { injected: [CREATOR, W_E] } });
  snap(ops, 'rows_a_arbbot_empty_set', rowsA, metaA, { famousRoster: null, arbBotWallets: { injected: [] } });
  snap(ops, 'rows_a_arbbot_W_D_cleared', rowsA, metaA, { famousRoster: null, arbBotWallets: { injected: [W_D] } });
  snap(ops, 'rows_a_arbbot_router_ineffective', rowsA, metaA, { famousRoster: null, arbBotWallets: { injected: [ROUTER] } });
  snap(ops, 'rows_a_mapper_full_answers', rowsA, metaA, undefined);
  o(ops, 'mapper.build', 'rows_a_mapper_observation', { answers: fullAnswers(), anchors: dA });
  o(ops, 'mapper.projectionDiff', 'rows_a_projection_diff', { buyDerived: dA });
  // side variants from A section
  snap(ops, 'rows_a_signal_info', rowsA, metaA, { famousRoster: null, signalInfo: { signalId: 'SIG-1', createdAt: T0, firePriceBnb: 1.5e-9, strategyName: 'test-leg' }, cheatBurst: { source: 'cheat', sbw: 1, maxGapSec: 58, waveBuyBnb: 0.77, waveWallets: 11, exitVsLaunchPct: 2.9 } });
  return {
    domain: 'rows_a', relFile: 'snapshot_rows_a.json', module: 'richer-analysis::buy_point::snapshot',
    jsModule: ['src/market-analysis/buy-point-snapshot.js', 'src/market-analysis/buy-point-result-mapper.js', 'src/market-analysis/cheat-snapshot.js', 'src/market-analysis/launch-price.js'],
    description: 'rowsA 18-tick 全键快照（76 键 + 嵌套 activity/win/chip/openSeg/phaseSplit/famousTraces）+ arbBot 注入族（W1–W7）+ mapper 全门观测（146 锚）+ 投影 diff + signalInfo/cheatBurst 透传',
    extra: {
      inputAsset: {
        rows: 'rowsA 同 _test_buy_point_lib A 组（18 tick / 8 钱包 / 220s；T0=2026-11-03T10:00:00Z；含 outlier 0.4 / router 伪钱包 / 窗边界行）',
        tokenMeta: `metaA（symbol=TEST, totalSupply=1e9, creatorAddress=${CREATOR}, createdAt=T0；platform 缺省）`,
      },
    },
    fixtures: [
      fx('bp_rows_a', 'rowsA 全键快照与 mapper 观测', '_test_buy_point_lib A/W 段 / spec §3.2.24', ops),
    ],
  };
}

function fileEmpty() {
  const ops = [];
  snap(ops, 'empty_null_roster', [], {}, { famousRoster: null });
  snap(ops, 'empty_default_roster', [], {}, undefined);
  snap(ops, 'empty_null_meta', [], null, { famousRoster: null });
  snap(ops, 'empty_undefined_meta', [], undefined, { famousRoster: null });
  snap(ops, 'empty_all_null_meta', [], { address: null, symbol: null, name: null, platform: null, createdAt: null, totalSupply: null, creatorAddress: null }, { famousRoster: null });
  const emptySnap = SN.buildBuyPointSnapshot([], {}, { famousRoster: null });
  o(ops, 'mapper.build', 'empty_mapper_no_answers', { answers: {}, anchors: emptySnap.buyDerived });
  o(ops, 'mapper.build', 'empty_mapper_answers_omitted', { answersOmitted: true, anchorsOmitted: true });
  o(ops, 'mapper.projectionDiff', 'empty_projection_diff', { buyDerived: emptySnap.buyDerived });
  return {
    domain: 'empty', relFile: 'snapshot_empty.json', module: 'richer-analysis::buy_point::snapshot',
    jsModule: ['src/market-analysis/buy-point-snapshot.js', 'src/market-analysis/buy-point-result-mapper.js', 'src/market-analysis/cheat-snapshot.js'],
    description: '空快照/defaults：空 rows（roster null / 默认 roster / null meta / undefined meta / 全 null meta）；activity 28 键全 null、chip 仅 posHolderCount=0/buyersTotal=0、win 全 0 buySharePct=null；famousTraces null vs 空 wallets 对象；mapper 空答案 assessment=neutral/gates_passed 5 维 null + anchors 146 键',
    extra: {
      defaultRoster: {
        file: 'config/rosters/famous-copy-wallets.json',
        sha256: sha256Hex(fs.readFileSync(path.join(ROOT, 'config/rosters/famous-copy-wallets.json'), 'utf8')),
        walletCount: JSON.parse(fs.readFileSync(path.join(ROOT, 'config/rosters/famous-copy-wallets.json'), 'utf8')).wallets.length,
        when: 'empty_default_roster 与 rowsA 默认 roster 用例读取该文件；其余 fixture 显式 famousRoster:null 或注入 Set',
      },
    },
    fixtures: [fx('bp_empty', '空快照/defaults', 'spec §3.2.24 / §6.2 #2', ops)],
  };
}

function fileWindowsEdges() {
  const ops = [];
  // B window boundary
  const rowsB = [
    row(5, 'BUY', W_B, 0.1, 1.0 * E9, 1e8),
    row(25, 'BUY', W_C, 0.2, 1.1 * E9, 2e8),
    row(50, 'BUY', ROUTER, 0.1, 1.2 * E9, 1e7, { sender: null }),
    row(55, 'SELL', W_C, 0.05, 1.15 * E9, 5e7),
  ];
  snap(ops, 'window_B_boundary', rowsB, metaA, { famousRoster: null });
  // C evidence two-state
  snap(ops, 'edge_all_outlier', [row(5, 'BUY', W_B, 0.1, 99 * E9, 1e8, { outlier: true }), row(15, 'SELL', W_B, 0.05, 98 * E9, 5e7, { outlier: true })], metaA, { famousRoster: null });
  snap(ops, 'edge_tok_missing', [row(5, 'BUY', W_B, 0.1, 1.0 * E9, null), row(60, 'SELL', W_B, 0.05, 1.1 * E9, 5e7)], metaA, { famousRoster: null });
  snap(ops, 'edge_tok_undefined_missing', [row(5, 'BUY', W_B, 0.1, 1.0 * E9, 1e8), Object.assign(row(60, 'SELL', W_B, 0.05, 1.1 * E9, 5e7), { token_amount: undefined })], metaA, { famousRoster: null });
  snap(ops, 'edge_supply_null', rowsA, { ...metaA, totalSupply: null }, { famousRoster: null });
  snap(ops, 'edge_supply_zero', rowsA, { ...metaA, totalSupply: 0 }, { famousRoster: null });
  snap(ops, 'edge_first_dt_gt90', [row(200, 'BUY', W_B, 0.1, 2.0 * E9, 1e8), row(210, 'BUY', W_C, 0.1, 2.2 * E9, 1e8)], metaA, { famousRoster: null });
  snap(ops, 'edge_first_dt_gt90_fourmeme', [row(200, 'BUY', W_B, 0.1, 2.0 * E9, 1e8), row(210, 'BUY', W_C, 0.1, 2.2 * E9, 1e8)], metaFm, { famousRoster: null });
  snap(ops, 'edge_first_dt_gt90_flap', [row(200, 'BUY', W_B, 0.1, 2.0 * E9, 1e8), row(210, 'BUY', W_C, 0.1, 2.2 * E9, 1e8)], metaFlap, { famousRoster: null });
  snap(ops, 'edge_no_positive_holders', [row(5, 'BUY', W_B, 0.1, 1.0 * E9, 1e8), row(60, 'SELL', W_B, 0.1, 1.1 * E9, 1e8)], metaA, { famousRoster: null });
  // T230 four shapes
  snap(ops, 't230_shape1', [
    row(200, 'BUY', W_B, 0.3, 1e-9, 3 * E9), row(230, 'BUY', W_C, 0.2, 1e-9, 2 * E9),
    row(250, 'SELL', W_B, 0.1, 1e-9, 1 * E9), row(255, 'SELL', W_C, 0.05, 1e-9, 0.5 * E9),
  ], metaA, { famousRoster: null });
  snap(ops, 't230_shape2_pure_seller', [
    row(100, 'BUY', W_C, 0.2, 1e-9, 2 * E9), row(200, 'BUY', W_B, 0.3, 1e-9, 3 * E9),
    row(250, 'SELL', W_B, 0.1, 1e-9, 1 * E9), row(255, 'SELL', W_C, 0.15, 1e-9, 1.5 * E9),
  ], metaA, { famousRoster: null });
  snap(ops, 't230_shape3_dust_sell', [row(200, 'BUY', W_B, 0.3, 1e-9, 3 * E9), row(255, 'SELL', W_B, 0.003, 1e-9, 0.03 * E9)], metaA, { famousRoster: null });
  snap(ops, 't230_shape4_zero_buy_seller', [row(100, 'BUY', W_B, 0.3, 1e-9, 3 * E9), row(255, 'SELL', W_B, 0.006, 1e-9, 0.06 * E9)], metaA, { famousRoster: null });
  // M / B72 fixtures
  snap(ops, 'fixture_M_velocity', rowsM, metaA, { famousRoster: null });
  snap(ops, 'fixture_B72_recent_dip', rowsB72, metaA, { famousRoster: null });
  // bundledBlock router exclusion
  const rowsRt = [
    row(10, 'BUY', ROUTER, 0.2, 1.0 * E9, 2e8, { block: 500, trader: ROUTER }),
    row(10, 'BUY', ROUTER, 0.15, 1.0 * E9, 1.5e8, { block: 500, trader: ROUTER, li: 1 }),
    row(10, 'BUY', W_B, 0.05, 1.0 * E9, 5e7, { block: 500, li: 2 }),
    row(20, 'BUY', W_C, 0.1, 1.05 * E9, 1e8, { block: 501 }),
    row(30, 'BUY', W_F, 0.18, 1.1 * E9, 1.6e8, { block: 502 }),
    row(30, 'BUY', W_G, 0.16, 1.1 * E9, 1.5e8, { block: 502, li: 1 }),
  ];
  snap(ops, 'bundled_router_excluded', rowsRt, metaA, { famousRoster: null });
  // chain-order time reversal Q-BP-02：块号升序但块时间倒退
  const rowsRev = [
    row(50, 'BUY', W_B, 0.3, 1.0 * E9, 3e8, { block: 1 }),
    row(10, 'BUY', W_C, 0.2, 1.2 * E9, 2e8, { block: 2 }),
    row(30, 'SELL', W_B, 0.25, 0.9 * E9, 2.5e8, { block: 3 }),
  ];
  snap(ops, 'chain_order_reversed_dt', rowsRev, metaA, { famousRoster: null });
  // openSeg span<=30 and no late
  snap(ops, 'open_seg_short_span', [
    row(5, 'BUY', W_B, 0.4, 1.0 * E9, 4e8), row(10, 'BUY', W_C, 0.1, 1.1 * E9, 1e8), row(20, 'SELL', W_B, 0.05, 1.05 * E9, 5e7),
  ], metaA, { famousRoster: null });
  // firstBuy rounding quirk
  snap(ops, 'first_buy_round_quirk', [
    row(5, 'BUY', W_B, 0.12345, 1.0 * E9, 1e8), row(10, 'BUY', W_C, 0.00004, 1.0 * E9, 1e8), row(15, 'BUY', W_D, 0.25, 1.0 * E9, 1e8),
  ], metaA, { famousRoster: null });
  snap(ops, 'first_buy_no_buy', [row(5, 'SELL', W_B, 0.3, 1.0 * E9, 3e8)], metaA, { famousRoster: null });
  snap(ops, 'first_buy_after_sell', [
    row(5, 'SELL', W_B, 0.3, 1.0 * E9, 3e8), row(9, 'BUY', W_C, 2.5, 1.0 * E9, 2.5e9), row(12, 'BUY', W_D, 0.01, 1.1 * E9, 9e6),
  ], metaA, { famousRoster: null });
  // all bad block_time -> dt null, tEnd null
  snap(ops, 'all_bad_time_null_dt', [
    { trade_type: 'buy', bnb_amount: 0.1, block_time: 'bad', block_number: 1, log_index: 0, tx_hash: '0x1', sender_address: W_B, price_bnb: 1e-9, token_amount: 1 },
    { trade_type: 'buy', bnb_amount: 0.2, block_time: null, block_number: 2, log_index: 0, tx_hash: '0x2', sender_address: W_C, price_bnb: 1.1e-9, token_amount: 1 },
  ], {}, { famousRoster: null });
  // negative zero / NaN bnb
  snap(ops, 'nan_negzero_bnb', [
    { trade_type: 'buy', bnb_amount: -0, block_time: T0, block_number: 1, log_index: 0, tx_hash: '0x1', sender_address: W_B, price_bnb: 1e-9, token_amount: 1 },
    { trade_type: 'buy', bnb_amount: NaN, block_time: at(5), block_number: 2, log_index: 0, tx_hash: '0x2', sender_address: W_C, price_bnb: 1.1e-9, token_amount: 1 },
    { trade_type: 'buy', bnb_amount: '0.3', block_time: at(10), block_number: 3, log_index: 0, tx_hash: '0x3', sender_address: W_D, price_bnb: 1.2e-9, token_amount: 1 },
  ], {}, { famousRoster: null });
  return {
    domain: 'windows', relFile: 'snapshot_windows_edges.json', module: 'richer-analysis::buy_point::snapshot',
    jsModule: ['src/market-analysis/buy-point-snapshot.js', 'src/market-analysis/cheat-snapshot.js', 'src/market-analysis/launch-price.js'],
    description: '窗边界（半开/伪钱包/router 双口径）、缺证据两态（全 outlier/price=0/tok 缺失/supply 缺失/截窗未覆盖出生段三平台）、T230 换手四形状、M/B72 速度与暴跌、bundledBlock 剔 router、链序 dt 倒退（tEnd=max dt vs 末行 dt）、openSeg 短窗、firstBuy 舍入 quirk/无 BUY/先卖后买、全坏时间 dt=null、NaN/-0/字符串 bnb',
    fixtures: [fx('bp_windows_edges', '窗边界/缺证据/速度/首买', '_test_buy_point_lib B/C/M/T230/BP73 段', ops)],
  };
}

function fileStuffingDump() {
  const ops = [];
  // A11 stuffing
  const rowsStuff = [
    row(100, 'BUY', W_B, 0.25, 1.0 * E9, 2.5e8, { block: 7000, li: 0 }),
    row(100, 'BUY', W_C, 0.25, 1.0 * E9, 2.5e8, { block: 7000, li: 1 }),
    row(100, 'BUY', W_D, 0.25, 1.0 * E9, 2.5e8, { block: 7000, li: 2 }),
    row(100, 'BUY', W_E, 0.25, 1.0 * E9, 2.5e8, { block: 7000, li: 3 }),
    row(100, 'BUY', W_F, 0.25, 1.0 * E9, 2.5e8, { block: 7000, li: 4 }),
    row(100, 'BUY', W_G, 0.25, 1.0 * E9, 2.5e8, { block: 7000, li: 5 }),
    row(100, 'BUY', W_H, 0.25, 1.0 * E9, 2.5e8, { block: 7000, li: 6 }),
    row(100, 'BUY', CREATOR, 0.25, 1.0 * E9, 2.5e8, { block: 7000, li: 7 }),
    row(105, 'BUY', W_B, 0.5, 1.0 * E9, 5e8, { block: 7001, li: 0 }),
    row(105, 'BUY', W_C, 0.5, 1.0 * E9, 5e8, { block: 7001, li: 1 }),
    row(105, 'BUY', W_D, 0.5, 1.0 * E9, 5e8, { block: 7001, li: 2 }),
    row(110, 'BUY', W_E, 0.0005, 1.0 * E9, 5e5, { block: 7002, li: 0 }),
    row(110, 'BUY', W_F, 0.0005, 1.0 * E9, 5e5, { block: 7002, li: 1 }),
    row(115, 'BUY', W_G, 0.3, 1.0 * E9, 3e8, { block: 7003, li: 0 }),
    row(115, 'BUY', W_G, 0.3, 1.0 * E9, 3e8, { block: 7003, li: 1 }),
    row(120, 'BUY', ROUTER, 0.2, 1.0 * E9, 2e8, { block: 7004, li: 0, sender: null }),
    row(120, 'BUY', ROUTER, 0.2, 1.0 * E9, 2e8, { block: 7004, li: 1, sender: null }),
    row(130, 'BUY', W_H, 0.1, 1.0 * E9, 1e8, { block: 7005 }),
  ];
  snap(ops, 'stuffing_A11_full', rowsStuff, metaA, { famousRoster: null });
  // 7 wallets (below 8 threshold)
  const rowsStuff7 = rowsStuff.slice(0, 7).concat([row(130, 'BUY', W_H, 0.1, 1.0 * E9, 1e8, { block: 7005 })]);
  snap(ops, 'stuffing_7_wallets', rowsStuff7, metaA, { famousRoster: null });
  // 0 clusters
  snap(ops, 'stuffing_none', [row(5, 'BUY', W_B, 0.2, 1e-9, 1e8), row(10, 'BUY', W_C, 0.3, 1e-9, 1e8)], metaA, { famousRoster: null });
  // two different router addresses same amount same block quirk (router list from aggregator-routers)
  const AGG = REQ('src/trading-engine/pre-check/aggregator-routers.js');
  const ROUTERS = (AGG.AGGREGATOR_ROUTER_ADDRS ? [...AGG.AGGREGATOR_ROUTER_ADDRS] : []);
  if (ROUTERS.length >= 2) {
    snap(ops, 'stuffing_two_router_addrs_quirk', [
      row(5, 'BUY', ROUTERS[0], 0.2, 1e-9, 1e8, { block: 8000, li: 0, sender: null }),
      row(5, 'BUY', ROUTERS[1], 0.2, 1e-9, 1e8, { block: 8000, li: 1, sender: null }),
    ], metaA, { famousRoster: null }, { description: '两不同 router 地址同块同额：exactEqualBlock 不调 isRouterWallet，仅按 wallet 去重 → 可成簇（quirk）' });
  }
  // Dump A11
  const rowsDump = [
    row(10, 'BUY', W_B, 0.3, 1.0 * E9, 3e8, { block: 4000 }),
    row(20, 'BUY', CREATOR, 0.1, 1.0 * E9, 1e8, { block: 4001, li: 0 }),
    row(21, 'SELL', W_C, 0.5, 0.89 * E9, 5.6e8, { block: 4001, li: 1 }),
    row(30, 'SELL', W_D, 0.5, 0.8 * E9, 6.25e8, { block: 4002 }),
    row(40, 'BUY', W_E, 0.3, 0.81 * E9, 3.7e8, { block: 4003 }),
    row(55, 'BUY', W_F, 0.2, 0.805 * E9, 2.5e8, { block: 4004 }),
    row(60, 'BUY', W_G, 0.1, 0.8 * E9, 1.25e8, { block: 4005 }),
  ];
  snap(ops, 'dump_A11_main', rowsDump, metaA, { famousRoster: null });
  snap(ops, 'dump_near_window_short', [
    row(10, 'BUY', W_B, 0.1, 1.0 * E9, 1e8, { block: 5000 }),
    row(15, 'BUY', W_C, 0.1, 1.0 * E9, 1e8, { block: 5001, li: 0 }),
    row(15, 'SELL', W_D, 0.5, 0.85 * E9, 5.9e8, { block: 5001, li: 1 }),
    row(20, 'BUY', W_E, 0.05, 0.85 * E9, 6e7, { block: 5002 }),
  ], metaA, { famousRoster: null });
  snap(ops, 'dump_outlier_in_price_fact', [
    row(10, 'BUY', W_B, 0.1, 1.0 * E9, 1e8, { block: 6000 }),
    row(50, 'BUY', W_C, 0.1, 1.0 * E9, 1e8, { block: 6001, li: 0 }),
    row(50, 'SELL', W_D, 0.5, 0.6 * E9, 8.3e8, { block: 6001, li: 1, outlier: true }),
    row(80, 'BUY', W_E, 0.05, 0.99 * E9, 5e7, { block: 6002 }),
  ], metaA, { famousRoster: null });
  // BP88
  snap(ops, 'dump_BP88_stale_cutoff', [
    row(5, 'BUY', W_B, 0.1, 1.0 * E9, 1e8, { block: 8000, li: 0 }),
    row(10, 'SELL', W_D, 0.6, 0.85 * E9, 7e8, { block: 8000, li: 1 }),
    row(168, 'BUY', W_C, 0.02, 1.0 * E9, 2e7, { block: 8010, li: 0 }),
    row(170, 'SELL', W_E, 0.4, 0.88 * E9, 4.5e8, { block: 8010, li: 1 }),
    row(200, 'BUY', W_F, 0.1, 0.95 * E9, 1.05e8, { block: 8020 }),
  ], metaA, { famousRoster: null });
  snap(ops, 'dump_BP88_only_stale', [
    row(5, 'BUY', W_B, 0.1, 1.0 * E9, 1e8, { block: 8100, li: 0 }),
    row(10, 'SELL', W_D, 0.6, 0.85 * E9, 7e8, { block: 8100, li: 1 }),
    row(200, 'BUY', W_F, 0.1, 0.9 * E9, 1.1e8, { block: 8200 }),
  ], metaA, { famousRoster: null });
  snap(ops, 'dump_BP88_boundary_120_119', [
    row(5, 'BUY', W_B, 0.1, 1.0 * E9, 1e8, { block: 8300, li: 0 }),
    row(80, 'SELL', W_D, 0.5, 0.85 * E9, 5.9e8, { block: 8300, li: 1 }),
    row(81, 'BUY', W_C, 0.02, 0.92 * E9, 2e7, { block: 8301, li: 0 }),
    row(81, 'SELL', W_E, 0.5, 0.84 * E9, 5.9e8, { block: 8301, li: 1 }),
    row(200, 'BUY', W_F, 0.1, 0.9 * E9, 1.1e8, { block: 8400 }),
  ], metaA, { famousRoster: null });
  // A14 BP85
  const W_FX = '0x' + '9e'.repeat(20);
  const W_AB = '0x' + 'e6'.repeat(20);
  const W_CD = '0x' + 'e2'.repeat(20);
  const rowsCase = [
    row(0, 'BUY', CREATOR, 0.9988, 6.57 * E9, 1.52e8, { block: 9100 }),
    row(8, 'BUY', W_B, 0.1101, 9.39 * E9, 1.17e7, { block: 9101, li: 0 }),
    row(8, 'SELL', W_C, 0.3459, 8.50 * E9, 4.07e7, { block: 9101, li: 1 }),
    row(8, 'SELL', W_D, 0.3179, 8.40 * E9, 3.78e7, { block: 9101, li: 2 }),
    row(8, 'SELL', W_E, 0.2936, 8.00 * E9, 3.67e7, { block: 9101, li: 3 }),
    row(8, 'SELL', W_F, 0.3853, 7.50 * E9, 5.14e7, { block: 9101, li: 4 }),
    row(9, 'BUY', W_G, 0.0197, 8.17 * E9, 2.4e6, { block: 9102 }),
    row(10, 'BUY', W_H, 0.0099, 8.19 * E9, 1.2e6, { block: 9103 }),
    row(11, 'BUY', W_B, 0.0066, 8.20 * E9, 8e5, { block: 9104 }),
    row(12, 'BUY', W_FX, 0.3191, 6.198 * E9, 5.15e7, { block: 9105, li: 0 }),
    row(12, 'SELL', W_FX, 0.3096, 5.554 * E9, 5.57e7, { block: 9105, li: 1 }),
    row(16, 'BUY', W_AB, 0.0982, 5.29 * E9, 1.86e7, { block: 9106 }),
    row(17, 'BUY', W_CD, 0.0099, 5.31 * E9, 1.9e6, { block: 9107 }),
  ];
  snap(ops, 'dump_BP85_main', rowsCase, metaA, { famousRoster: null });
  snap(ops, 'dump_BP85_unordered_backfill', [
    row(5, 'BUY', W_B, 0.3, 1.0 * E9, 3e8, { block: 9200 }),
    row(10, 'BUY', W_C, 0.1, 1.02 * E9, 9.8e7, { block: 9201, li: 0 }),
    row(10, 'SELL', W_D, 0.5, 0.88 * E9, 5.7e8, { block: 9201, li: 1 }),
    row(12, 'SELL', W_E, 0.02, 0.86 * E9, 2.3e6, { block: 9202, li: 0 }),
    row(12, 'BUY', W_E, 0.15, 0.86 * E9, 1.7e7, { block: 9202, li: 1 }),
    row(14, 'BUY', W_D, 0.1, 0.85 * E9, 1.2e7, { block: 9203 }),
    row(30, 'BUY', W_F, 0.2, 0.86 * E9, 2.3e7, { block: 9204 }),
  ], metaA, { famousRoster: null });
  // tie sellers equal amounts
  snap(ops, 'dump_tie_seller_equal', [
    row(5, 'BUY', W_B, 0.1, 1.0 * E9, 1e8, { block: 9300 }),
    row(10, 'SELL', W_C, 0.25, 0.9 * E9, 3e8, { block: 9301, li: 0 }),
    row(10, 'SELL', W_D, 0.25, 0.88 * E9, 3e8, { block: 9301, li: 1 }),
    row(30, 'BUY', W_E, 0.2, 0.9 * E9, 2e8, { block: 9302 }),
  ], metaA, { famousRoster: null });
  return {
    domain: 'dump_stuffing', relFile: 'snapshot_dump_stuffing.json', module: 'richer-analysis::buy_point::snapshot',
    jsModule: ['src/market-analysis/buy-point-snapshot.js', 'src/market-analysis/cheat-snapshot.js', 'src/market-analysis/launch-price.js'],
    description: 'BP77 塞单簇（A11 8 钱包/7 钱包/尘/同钱包/router 同址/两 router 地址同额 quirk）与恶意砸块族（A11 单块+相邻对+观察窗不足+outlier 跌幅；BP88 隔断 120/119 与递补；BP85 同钱包同块往返剔除 0.4634→0.1443、无序匹配+跨块回补；卖方并列取先遇）',
    fixtures: [fx('bp_stuffing_dump', '塞单簇与砸块', '_test_buy_point_lib A11/A14 段 / spec §3.2.6/§3.2.7', ops)],
  };
}

function filePhaseFlow() {
  const ops = [];
  // F2 phase
  const W_Q = '0x' + '33'.repeat(20);
  const rows79 = [
    row(2, 'BUY', W_B, 0.4, 1.0 * E9, 4e8),
    row(5, 'BUY', W_C, 0.3, 1.05 * E9, 2.9e8),
    row(8, 'BUY', W_D, 0.2, 1.1 * E9, 1.8e8),
    row(9, 'SELL', W_D, 0.005, 1.1 * E9, 4.5e6),
    row(10, 'SELL', W_B, 0.25, 1.08 * E9, 2.3e8),
    row(12, 'SELL', W_B, 0.15, 1.0 * E9, 1.5e8),
    row(14, 'BUY', W_E, 0.039, 0.99 * E9, 3.9e6, { block: 9900 }),
    row(16, 'BUY', W_F, 0.1, 0.98 * E9, 1.0e7, { block: 9900 }),
    row(18, 'BUY', W_G, 0.12, 0.97 * E9, 1.2e7, { block: 9900 }),
  ];
  snap(ops, 'phase_F2_main', rows79, metaA, { famousRoster: null });
  snap(ops, 'phase_no_solid_sell', [
    row(2, 'BUY', W_B, 0.4, 1.0 * E9, 4e8),
    row(5, 'BUY', W_C, 0.3, 1.05 * E9, 2.9e8),
    row(8, 'BUY', W_D, 0.2, 1.1 * E9, 1.8e8),
    row(12, 'BUY', W_E, 0.25, 1.0 * E9, 2.5e8),
  ], metaA, { famousRoster: null });
  snap(ops, 'phase_lt4_rows', [
    row(2, 'BUY', W_B, 0.4, 1.0 * E9, 4e8),
    row(5, 'SELL', W_C, 0.3, 1.05 * E9, 2.9e8),
    row(8, 'BUY', W_D, 0.2, 1.1 * E9, 1.8e8),
  ], metaA, { famousRoster: null });
  // Q-BP-25 postBundledBlock raw vs rounded quirk
  snap(ops, 'phase_postbundled_raw_rounded_quirk', [
    row(0, 'BUY', W_B, 0.1, 1.0 * E9, 1e8, { block: 9100 }),
    row(1, 'SELL', W_C, 0.02, 1.0 * E9, 2e7, { block: 9101 }),
    row(2, 'BUY', W_D, 0.50002, 1.0 * E9, 1e8, { block: 9102, li: 0 }),
    row(2, 'BUY', W_E, 0.50002, 1.0 * E9, 1e8, { block: 9102, li: 1 }),
    row(3, 'BUY', W_F, 0.50001, 1.0 * E9, 1e8, { block: 9103, li: 0 }),
    row(3, 'BUY', W_G, 0.50001, 1.0 * E9, 1e8, { block: 9103, li: 1 }),
  ], metaA, { famousRoster: null }, { description: 'Q-BP-25：block9102 raw 1.00004 存 1 后被 block9103 raw 1.00002 > 1 替换 → 输出后者 block=9103、buyBnb=1' });
  // V oversell
  const W_OS = '0x' + '99'.repeat(20);
  snap(ops, 'oversell_MOLLY', [
    row(5, 'BUY', W_OS, 0.246, 1.0 * E9, 2.4e8),
    row(30, 'SELL', W_OS, 0.55, 1.2 * E9, 4.5e7),
    row(45, 'SELL', W_OS, 0.771, 1.15 * E9, 6.6e7),
    ...[0, 1, 2, 3, 4, 5, 6].map((i) => row(10 + i * 5, 'BUY', '0x' + (0x20 + i).toString(16).repeat(20), 0.05, 1.0 * E9, 5e7)),
  ], metaA, { famousRoster: null });
  snap(ops, 'oversell_CI_counter', [
    row(5, 'BUY', CREATOR, 0.5, 1.0 * E9, 5e8),
    row(30, 'SELL', CREATOR, 0.63, 1.2 * E9, 5e8),
    row(15, 'BUY', W_B, 0.3, 1.0 * E9, 3e8),
  ], metaA, { famousRoster: null });
  snap(ops, 'oversell_ratio_147', [row(5, 'BUY', W_OS, 0.3, 1.0 * E9, 3e8), row(30, 'SELL', W_OS, 0.44, 1.2 * E9, 3e8)], metaA, { famousRoster: null });
  snap(ops, 'oversell_ratio_153', [row(5, 'BUY', W_OS, 0.3, 1.0 * E9, 3e8), row(30, 'SELL', W_OS, 0.46, 1.2 * E9, 3e8)], metaA, { famousRoster: null });
  snap(ops, 'oversell_dust_029', [row(30, 'SELL', W_OS, 0.29, 1.2 * E9, 3e7)], metaA, { famousRoster: null });
  snap(ops, 'oversell_router_zero_wallets', [row(5, 'SELL', W_OS, 0.9, 1.2 * E9, 9e7, { trader: ROUTER, sender: null })], metaA, { famousRoster: null });
  snap(ops, 'oversell_multi_users', [
    row(5, 'SELL', W_OS, 0.35, 1.1 * E9, 3.5e7),
    row(15, 'SELL', W_B, 0.30, 1.1 * E9, 3e7),
    row(25, 'BUY', W_C, 0.1, 1.0 * E9, 1e8),
  ], metaA, { famousRoster: null });
  snap(ops, 'oversell_quiet_58', [
    row(5, 'BUY', W_OS, 0.246, 1.0 * E9, 2.4e8),
    row(20, 'SELL', W_OS, 0.77, 1.15 * E9, 6.6e7),
    ...[0, 1, 2].map((i) => row(30 + i * 5, 'BUY', '0x' + (0x30 + i).toString(16).repeat(20), 0.05, 1.0 * E9, 5e7)),
    row(78, 'BUY', '0x' + '33'.repeat(20).slice(0, 40), 0.27, 1.05 * E9, 2.5e8),
  ], metaA, { famousRoster: null });
  // W arbBot group net negative
  snap(ops, 'arbbot_group_net_negative', [
    row(5, 'BUY', W_C, 0.1, 1.0 * E9, 1e8),
    row(10, 'BUY', W_B, 0.2, 1.0 * E9, 3e8),
    row(20, 'SELL', W_B, 0.2, 1.1 * E9, 5e8),
  ], metaA, { famousRoster: null, arbBotWallets: { injected: [W_B] } });
  // hol? chip? activity keys in rowsA already
  return {
    domain: 'phase_flow', relFile: 'snapshot_phase_flow.json', module: 'richer-analysis::buy_point::snapshot',
    jsModule: ['src/market-analysis/buy-point-snapshot.js', 'src/market-analysis/cheat-snapshot.js', 'src/market-analysis/launch-price.js'],
    description: 'BP79/BP83 买期卖期分界（F2 主夹具：首卖尘卖不打断/占比/同块捆绑/零像样卖 null/<4 行 null/Q-BP-25 raw-vs-rounded 选优 quirk）；T197/FP29 超卖残局族（MOLLY/CI/倍率 1.47·1.53/尘门 0.29/router 零钱包/多户/3beb 距锚 58）；T198 arbBot 组净负',
    fixtures: [fx('bp_phase_flow', 'phaseSplit/oversell/arbBot', '_test_buy_point_lib F2/V/W 段 / spec §3.2.8/§3.2.15/§3.2.16', ops)],
  };
}

function fileLaunch() {
  const ops = [];
  snap(ops, 'launch_rows_a_old', rowsA, metaA, { famousRoster: null });
  const rowsProbe = [
    { trade_type: 'buy', bnb_amount: 0.1, block_time: at(0), block_number: 1, log_index: 0, tx_hash: '0x1', sender_address: W_B, price_bnb: 1.0e-9, token_amount: 1e8, price_outlier: false },
    { trade_type: 'buy', bnb_amount: 0.1, block_time: at(10), block_number: 2, log_index: 0, tx_hash: '0x2', sender_address: W_C, price_bnb: 1.2e-9, token_amount: 1e8, price_outlier: false },
  ];
  snap(ops, 'launch_probe_fourmeme', rowsProbe, { address: '0x' + 'cd'.repeat(20), platform: 'fourmeme', totalSupply: 1e9 }, { famousRoster: null });
  snap(ops, 'launch_probe_flap', rowsProbe, { address: '0x' + 'cd'.repeat(20), platform: 'flap', totalSupply: 1e9 }, { famousRoster: null });
  snap(ops, 'launch_probe_null_platform', rowsProbe, { address: '0x' + 'cd'.repeat(20), totalSupply: 1e9 }, { famousRoster: null });
  // perToken P0
  snap(ops, 'launch_per_token_p0', [
    row(0, 'BUY', W_B, 0.1, 2e-9, 1e8), row(5, 'BUY', W_C, 0.1, 3e-9, 1e8), row(10, 'BUY', W_D, 0.1, 3.6e-9, 1e8),
  ], { ...metaFm, launchPriceBnb: 2e-9 }, { famousRoster: null });
  // first buy below floor & minVs=0
  snap(ops, 'launch_first_buy_below_floor', [
    row(0, 'BUY', W_B, 0.1, 1e-9, 1e8), row(5, 'SELL', W_C, 0.1, 0.85e-9, 1e8),
  ], metaFm, { famousRoster: null });
  // breakout at last row -> minVs null
  snap(ops, 'launch_breakout_last_row', [
    row(0, 'BUY', W_B, 0.1, 1e-9, 1e8), row(5, 'BUY', W_C, 0.1, 1.1e-9, 1e8), row(10, 'BUY', W_D, 0.1, 1.2e-9, 1e8),
  ], metaA, { famousRoster: null });
  // price exactly 1.1x launch then pullback (Q-BP-07 strict >)
  snap(ops, 'launch_exact_1_1x_not_breakout', [
    row(0, 'BUY', W_B, 0.1, 1e-9, 1e8), row(5, 'BUY', W_C, 0.1, 1.1e-9, 1e8), row(10, 'BUY', W_D, 0.1, 0.9e-9, 1e8),
  ], metaA, { famousRoster: null });
  // multiple rounds new high / pullback
  snap(ops, 'launch_multi_round_min', [
    row(0, 'BUY', W_B, 0.1, 1e-9, 1e8), row(5, 'BUY', W_C, 0.1, 1.3e-9, 1e8),
    row(10, 'BUY', W_D, 0.1, 1.1e-9, 1e8), row(15, 'BUY', W_E, 0.1, 1.5e-9, 1e8), row(20, 'BUY', W_F, 0.1, 1.2e-9, 1e8),
  ], metaA, { famousRoster: null });
  // quote token presence (quote flag — resolveLaunchPrice unaffected)
  snap(ops, 'launch_quote_token_flag', [
    row(0, 'BUY', W_B, 0.1, 1e-9, 1e8, { quote: '0xquote' }), row(5, 'BUY', W_C, 0.1, 1.2e-9, 1e8, { quote: '0xquote' }),
  ], metaA, { famousRoster: null });
  return {
    domain: 'launch', relFile: 'snapshot_launch.json', module: 'richer-analysis::buy_point::snapshot',
    jsModule: ['src/market-analysis/buy-point-snapshot.js', 'src/market-analysis/launch-price.js', 'src/market-analysis/cheat-snapshot.js'],
    description: '发行价位置族（BP5/BP39/BP43/BP44/BP58/BP63/T145）：rowsA 旧口径、fourmeme/flap/null 三平台常量锚、perToken P0、首买低于地板、突破在末位 minVs null、恰 1.1× 非突破、多轮回落 minVs、quote_token 标记',
    fixtures: [fx('bp_launch', '发行价位置族', '_test_buy_point_lib A/C/launch 探针 / spec §3.2.12', ops)],
  };
}

function fileFamous() {
  const ops = [];
  const W_FA = '0x' + 'fa'.repeat(20);
  const W_FB = '0x' + 'fb'.repeat(20);
  const rowsFt = [
    row(0, 'BUY', W_FA, 0.30, 1.0 * E9, 3e8),
    row(5, 'SELL', W_FA, 0.29, 1.2 * E9, 2.4e8),
    row(8, 'BUY', W_FB, 0.35, 1.1 * E9, 3.2e8),
    row(11, 'SELL', W_FB, 0.36, 1.05 * E9, 3.4e8),
    row(20, 'BUY', W_B, 0.20, 1.15 * E9, 1.7e8),
    row(30, 'BUY', W_C, 0.15, 1.2 * E9, 1.25e8),
  ];
  const rosterFt = { injected: [W_FA, W_FB] };
  snap(ops, 'famous_A9_main', rowsFt, metaA, { famousRoster: rosterFt });
  snap(ops, 'famous_A9_main_set_injected', rowsFt, metaA, { famousRoster: new Set([W_FA, W_FB]) });
  snap(ops, 'famous_A9_capped', rowsFt, metaA, { famousRoster: rosterFt, capped: true });
  snap(ops, 'famous_A9_no_famous_sell', rowsFt, metaA, { famousRoster: { injected: [W_B] } });
  snap(ops, 'famous_A9_no_hit', rowsFt, metaA, { famousRoster: { injected: ['0x' + '99'.repeat(20)] } });
  snap(ops, 'famous_A9_roster_null', rowsFt, metaA, { famousRoster: null });
  snap(ops, 'famous_A9_outlier_sell', rowsFt.concat([row(15, 'SELL', W_FA, 0.10, 1.5 * E9, 6e7, { outlier: true })]), metaA, { famousRoster: rosterFt });
  snap(ops, 'famous_A9_all_outlier_sell', rowsFt.map((r) => (r.trade_type === 'sell' ? { ...r, price_outlier: true } : r)), metaA, { famousRoster: rosterFt });
  // A9b BP63 shapes
  const W_K1 = '0x' + 'k1'.repeat(20).slice(0, 40);
  const W_K2 = '0x' + 'k2'.repeat(20).slice(0, 40);
  const W_K3 = '0x' + 'k3'.repeat(20).slice(0, 40);
  const W_K4 = '0x' + 'k4'.repeat(20).slice(0, 40);
  const roster63 = { injected: [W_K1, W_K2, W_K3, W_K4] };
  const rowsArm = [
    row(0, 'BUY', W_B, 0.20, 1.0 * E9, 2e8),
    row(2, 'BUY', W_K1, 0.30, 1.0 * E9, 3e8),
    row(6, 'BUY', W_C, 0.40, 1.5 * E9, 2.7e8),
    row(10, 'SELL', W_K1, 0.31, 1.4 * E9, 2.2e8),
    row(200, 'SELL', W_D, 0.20, 0.82 * E9, 2.4e8),
    row(202, 'BUY', W_E, 0.10, 0.84 * E9, 1.2e8),
  ];
  const meta63 = { ...metaA, address: '0x' + 'ee'.repeat(20), createdAt: T0 };
  snap(ops, 'famous_A9b_shape1_arm', rowsArm, meta63, { famousRoster: roster63 });
  snap(ops, 'famous_A9b_shape2_holding', rowsArm.concat([row(150, 'BUY', W_K2, 0.25, 1.45 * E9, 1.7e8)]), meta63, { famousRoster: roster63 });
  snap(ops, 'famous_A9b_shape3_slow', rowsArm.concat([row(5, 'BUY', W_K3, 0.25, 1.05 * E9, 2.4e8), row(200, 'SELL', W_K3, 0.25, 0.85 * E9, 2.9e8)]), meta63, { famousRoster: roster63 });
  snap(ops, 'famous_A9b_shape4_outlier_first_buy', rowsArm.concat([row(3, 'BUY', W_K4, 0.25, 99 * E9, 2.5e5, { outlier: true }), row(9, 'SELL', W_K4, 0.25, 1.2 * E9, 2.1e8)]), meta63, { famousRoster: roster63 });
  const W_K5 = '0x' + 'k5'.repeat(20).slice(0, 40);
  snap(ops, 'famous_A9b_shape5_high_open', [
    row(0, 'BUY', W_B, 0.20, 5.85 * E9, 3.4e7), row(2, 'BUY', W_K5, 0.30, 5.85 * E9, 5.1e7), row(10, 'SELL', W_K5, 0.31, 6.5 * E9, 4.8e7),
  ], { ...meta63, platform: 'fourmeme' }, { famousRoster: { injected: [W_K1, W_K5] } });
  const W_K6 = '0x' + 'k6'.repeat(20).slice(0, 40);
  snap(ops, 'famous_A9b_shape6_fallback_const', [
    row(300, 'BUY', W_B, 0.20, 4.6 * E9, 4.3e7), row(302, 'BUY', W_K6, 0.30, 4.9458e-9, 6.1e7), row(310, 'SELL', W_K6, 0.31, 5.0 * E9, 6.2e7),
  ], { ...meta63, platform: 'fourmeme' }, { famousRoster: { injected: [W_K6] } });
  // X follow
  const rowsSl = [
    row(9, 'BUY', W_B, 0.5, 1.0 * E9, 5e8),
    row(10, 'BUY', W_FA, 0.2, 1.0 * E9, 2e8),
    row(10, 'BUY', W_C, 0.3, 1.0 * E9, 3e8, { li: 1 }),
    row(11, 'BUY', W_B, 0.1, 1.0 * E9, 1e8, { li: 2 }),
    row(11, 'BUY', W_FA, 0.05, 1.0 * E9, 5e7, { li: 3 }),
    row(12, 'BUY', W_C, 0.2, 1.0 * E9, 2e8, { li: 4 }),
    row(13, 'BUY', W_B, 0.4, 1.0 * E9, 4e8, { li: 5 }),
  ];
  snap(ops, 'famous_X_follow', rowsSl, metaA, { famousRoster: { injected: [W_FA] } });
  snap(ops, 'famous_X_no_block', rowsSl.map((r, i) => ((i === 1 || i === 4) ? { ...r, block_number: null } : r)), metaA, { famousRoster: { injected: [W_FA] } });
  // uppercase wallet casing (Q-BP-13)
  const rowsCase = [
    row(0, 'BUY', W_FA.toUpperCase().replace('0X', '0x'), 0.3, 1.0 * E9, 3e8),
    row(5, 'SELL', W_FA.toUpperCase().replace('0X', '0x'), 0.25, 1.1 * E9, 2.5e8),
  ];
  snap(ops, 'famous_uppercase_wallet_matches_lower_roster', rowsCase, metaA, { famousRoster: { injected: [W_FA] } });
  // Q-BP-13 raw buyBnb sort tie/close
  const W_F1 = '0x' + 'f1'.repeat(20);
  const W_F2 = '0x' + 'f2'.repeat(20);
  snap(ops, 'famous_sort_raw_before_round', [
    row(0, 'BUY', W_F1, 0.30001, 1.0 * E9, 1e8),
    row(1, 'BUY', W_F2, 0.30002, 1.0 * E9, 1e8),
  ], metaA, { famousRoster: { injected: [W_F1, W_F2] } });
  return {
    domain: 'famous', relFile: 'snapshot_famous.json', module: 'richer-analysis::buy_point::snapshot',
    jsModule: ['src/market-analysis/buy-point-snapshot.js', 'src/market-analysis/cheat-snapshot.js', 'src/market-analysis/launch-price.js'],
    description: 'famousTraces（A9 主夹具/收割完/在场/无命中/roster null/capped postSellTrough null/outlier 末卖不冒充/全 outlier；A9b BP63 五形状：臂成立/小四反锚/慢走/outlier 首买/高开票首价锚/fallback 平台常量）；T200 famousFollowBnb 三形状；大写钱包匹配小写 roster；raw buyBnb 降序在舍入前（Q-BP-13/Q-BP-25）',
    fixtures: [fx('bp_famous', 'famousTraces 与 follow', '_test_buy_point_lib A9/A9b/X 段 / spec §3.2.19', ops)],
  };
}

function fileBurstSquadDefer() {
  const ops = [];
  // A12 famBurstWave
  const W_FX = '0x' + 'fx'.repeat(20);
  const W_M1 = '0x' + 'm1'.repeat(20);
  const W_M2 = '0x' + 'm2'.repeat(20);
  const BLK = 999999;
  const rosterFb = { injected: [W_FX] };
  const metaFb = { ...metaA, address: '0x' + 'ee'.repeat(20) };
  const rowsFb = [
    row(5, 'BUY', W_B, 0.5, 1.0 * E9, 5e8),
    row(20, 'BUY', W_C, 0.3, 1.1 * E9, 3e8),
    row(55, 'BUY', W_FX, 0.264, 6.0 * E9, 4.4e7, { block: BLK }),
    row(55, 'BUY', W_M1, 0.264, 6.5 * E9, 4.1e7, { block: BLK, li: 1 }),
    row(55, 'BUY', W_M2, 0.264, 7.0 * E9, 3.8e7, { block: BLK, li: 2 }),
    row(56, 'BUY', W_G, 0.099, 7.2 * E9, 1.4e7, { block: BLK + 1 }),
  ];
  snap(ops, 'fam_burst_A12_main', rowsFb, metaFb, { famousRoster: rosterFb });
  snap(ops, 'fam_burst_A12_early', [
    row(5, 'BUY', W_FX, 0.4, 1.0 * E9, 4e8), row(20, 'BUY', W_C, 0.3, 1.1 * E9, 3e8),
    row(55, 'BUY', W_M1, 0.264, 6.0 * E9, 4.4e7, { block: BLK }),
    row(55, 'BUY', W_M2, 0.264, 6.5 * E9, 4.1e7, { block: BLK, li: 1 }),
  ], metaFb, { famousRoster: rosterFb });
  snap(ops, 'fam_burst_A12_no_stall', [
    row(5, 'BUY', W_B, 0.5, 1.0 * E9, 5e8), row(30, 'BUY', W_C, 0.3, 1.1 * E9, 3e8), row(55, 'BUY', W_FX, 0.3, 1.2 * E9, 3e8),
  ], metaFb, { famousRoster: rosterFb });
  snap(ops, 'fam_burst_A12_roster_null', rowsFb, metaFb, { famousRoster: null });
  snap(ops, 'fam_burst_A12_cut_tail', [
    row(5, 'BUY', W_B, 0.5, 1.0 * E9, 5e8),
    row(55, 'BUY', W_FX, 0.3, 6.0 * E9, 5e7, { block: BLK }),
    row(56, 'BUY', W_M1, 0.3, 6.2 * E9, 4.8e7, { block: BLK, li: 1 }),
    row(70, 'BUY', W_C, 0.2, 6.4 * E9, 3e7, { block: BLK + 2 }),
  ], metaFb, { famousRoster: rosterFb });
  snap(ops, 'fam_burst_A12_dust_0009', [
    row(5, 'BUY', W_B, 0.5, 1.0 * E9, 5e8),
    row(55, 'BUY', W_FX, 0.264, 6.0 * E9, 4.4e7, { block: BLK }),
    row(55, 'BUY', W_M1, 0.0009, 6.5 * E9, 1.5e5, { block: BLK, li: 1 }),
  ], metaFb, { famousRoster: rosterFb });
  // A13 burstWaveQuality
  const rowsQ = [
    row(5, 'BUY', W_B, 0.3, 1.0 * E9, 3e8),
    row(20, 'SELL', W_C, 0.2, 1.1 * E9, 2e8),
    row(25, 'BUY', W_C, 0.5, 1.1 * E9, 5e8),
    row(60, 'BUY', W_D, 0.08, 6.0 * E9, 1.3e7),
    row(61, 'BUY', W_E, 0.07, 6.2 * E9, 1.1e7, { li: 1 }),
    row(61, 'BUY', W_E, 0.07, 6.3 * E9, 1.1e7, { li: 2 }),
    row(90, 'SELL', W_G, 0.05, 6.4 * E9, 8e6),
    row(97, 'BUY', W_H, 0.02, 6.45 * E9, 3e6),
    row(125, 'BUY', W_F, 0.2, 6.5 * E9, 3e7),
  ];
  snap(ops, 'burst_quality_A13_main', rowsQ, metaA, { famousRoster: null });
  snap(ops, 'burst_quality_A13_cum_016', [row(5, 'BUY', W_B, 0.3, 1.0 * E9, 3e8), row(60, 'BUY', W_D, 0.08, 6.0 * E9, 1.3e7), row(61, 'BUY', W_D, 0.08, 6.2 * E9, 1.3e7, { li: 1 })], metaA, { famousRoster: null });
  snap(ops, 'burst_quality_line_015', [row(5, 'BUY', W_B, 0.3, 1.0 * E9, 3e8), row(60, 'BUY', W_D, 0.15, 6.0 * E9, 2.5e7)], metaA, { famousRoster: null });
  snap(ops, 'burst_quality_line_01499', [row(5, 'BUY', W_B, 0.3, 1.0 * E9, 3e8), row(60, 'BUY', W_D, 0.1499, 6.0 * E9, 2.5e7)], metaA, { famousRoster: null });
  snap(ops, 'burst_quality_prewave_1_0', [row(5, 'BUY', W_B, 1.0, 1.0 * E9, 1e9), row(60, 'BUY', W_D, 0.08, 6.0 * E9, 1.3e7)], metaA, { famousRoster: null });
  snap(ops, 'burst_quality_no_stall', [row(5, 'BUY', W_B, 0.5, 1.0 * E9, 5e8), row(30, 'BUY', W_C, 0.3, 1.1 * E9, 3e8), row(55, 'BUY', W_D, 0.3, 1.2 * E9, 3e8)], metaA, { famousRoster: null });
  snap(ops, 'burst_quality_merge_block', [
    row(5, 'BUY', W_B, 0.3, 1.0 * E9, 3e8),
    row(60, 'BUY', W_D, 0.05, 6.0 * E9, 8e6, { block: 2000 }),
    row(60, 'BUY', W_E, 0.05, 6.1 * E9, 8e6, { block: 2000 }),
    row(60, 'BUY', W_F, 0.05, 6.2 * E9, 8e6, { block: 2000 }),
  ], metaA, { famousRoster: null });
  snap(ops, 'burst_quality_merge_amount_cross_block', [
    row(5, 'BUY', W_B, 0.3, 1.0 * E9, 3e8), row(60, 'BUY', W_G, 0.08, 6.0 * E9, 1.3e7), row(61, 'BUY', W_H, 0.08, 6.2 * E9, 1.3e7),
  ], metaA, { famousRoster: null });
  snap(ops, 'burst_quality_merge_insufficient', [
    row(5, 'BUY', W_B, 0.3, 1.0 * E9, 3e8),
    row(60, 'BUY', W_D, 0.05, 6.0 * E9, 8e6, { block: 2001 }),
    row(60, 'BUY', W_E, 0.05, 6.1 * E9, 8e6, { block: 2001 }),
  ], metaA, { famousRoster: null });
  // T launchSquad
  const mkSquad = (i) => '0x' + (0x1000 + i).toString(16).padStart(40, '0');
  const rows17 = [
    row(5, 'BUY', mkSquad(99), 0.5, 1.0 * E9, 5e8, { block: 700, li: 0 }),
    ...[0.1861, 0.1861, 0.1980, 0.2079, 0.1782].map((amt, i) => row(6, 'BUY', mkSquad(i), amt, 1.2 * E9, 1e8, { block: 701, li: i })),
    ...[0.0995, 0.0995, 0.0498].map((amt, i) => row(6, 'BUY', mkSquad(5 + i), amt, 1.2 * E9, 1e8, { block: 702, li: i })),
    ...Array.from({ length: 6 }, (_, i) => row(10 + i, 'BUY', mkSquad(20 + i), 0.1, 1.3 * E9, 8e7, { block: 710 + i, li: 0 })),
    row(200, 'BUY', mkSquad(30), 0.05, 1.4 * E9, 4e7, { block: 800, li: 0 }),
  ];
  snap(ops, 'launch_squad_T1', rows17, metaA, { famousRoster: null });
  snap(ops, 'launch_squad_organic', [
    ...Array.from({ length: 4 }, (_, i) => row(2, 'BUY', mkSquad(40 + i), 0.12, 1.1 * E9, 1e8, { block: 900, li: i })),
    ...Array.from({ length: 4 }, (_, i) => row(3, 'BUY', mkSquad(50 + i), 0.12, 1.1 * E9, 1e8, { block: 901, li: i })),
    ...Array.from({ length: 4 }, (_, i) => row(4, 'BUY', mkSquad(60 + i), 0.12, 1.1 * E9, 1e8, { block: 902, li: i })),
    ...Array.from({ length: 40 }, (_, i) => row(8 + i * 0.3, 'BUY', mkSquad(70 + i), 0.08, 1.2 * E9, 7e7, { block: 910 + i, li: 0 })),
  ], metaA, { famousRoster: null });
  snap(ops, 'launch_squad_late', Array.from({ length: 5 }, (_, i) => row(120 + i, 'BUY', mkSquad(80 + i), 0.1, 1.3 * E9, 8e7, { block: 950 + i, li: 0 })), metaA, { famousRoster: null });
  snap(ops, 'launch_squad_dust', Array.from({ length: 5 }, (_, i) => row(3, 'BUY', mkSquad(85 + i), 0.01, 1.1 * E9, 9e6, { block: 960, li: i })), metaA, { famousRoster: null });
  snap(ops, 'launch_squad_zero_buy', [row(3, 'SELL', mkSquad(90), 0.1, 1.1 * E9, 9e6, { block: 970, li: 0 })], metaA, { famousRoster: null });
  // T2 launchDefer
  const mkW2 = (i) => '0x' + (0x2000 + i).toString(16).padStart(40, '0');
  const rowsD1 = [
    row(5, 'BUY', mkW2(1), 0.2581, 6.15e-9, 4.2e7, { block: 700, li: 0 }),
    row(5, 'BUY', mkW2(2), 0.3175, 6.75e-9, 4.7e7, { block: 701, li: 0 }),
    row(10, 'BUY', mkW2(3), 0.4540, 7.02e-9, 6.5e7, { block: 702, li: 0 }),
    row(26, 'BUY', mkW2(4), 0.1911, 7.12e-9, 2.7e7, { block: 703, li: 0 }),
    row(26, 'BUY', mkW2(5), 0.0046, 6.76e-9, 6.8e5, { block: 703, li: 1 }),
  ];
  snap(ops, 'launch_defer_U1', rowsD1, metaA, { famousRoster: null });
  snap(ops, 'launch_defer_U2_uniform', [
    row(5, 'BUY', mkW2(10), 0.8460, 6.2e-9, 1.3e8, { block: 800, li: 0 }),
    row(8, 'BUY', mkW2(11), 0.13582946, 6.3e-9, 2.1e7, { block: 801, li: 0 }),
    row(8, 'BUY', mkW2(12), 0.13580056, 6.3e-9, 2.1e7, { block: 801, li: 1 }),
    row(26, 'BUY', mkW2(13), 0.1, 6.4e-9, 1.5e7, { block: 802, li: 0 }),
  ], metaA, { famousRoster: null });
  snap(ops, 'launch_defer_U3_accum', [
    row(5, 'BUY', mkW2(20), 0.15, 6.2e-9, 2.4e7, { block: 810, li: 0 }),
    row(15, 'BUY', mkW2(20), 0.15, 6.3e-9, 2.3e7, { block: 811, li: 0 }),
    row(20, 'BUY', mkW2(21), 0.4, 6.4e-9, 6.2e7, { block: 812, li: 0 }),
  ], metaA, { famousRoster: null });
  snap(ops, 'launch_defer_U4_outlier_first', [
    row(5, 'BUY', mkW2(30), 0.5, 1e-8, 5e7, { block: 820, li: 0, outlier: true }),
    row(10, 'BUY', mkW2(31), 0.5, 6.2e-9, 8e7, { block: 821, li: 0 }),
    row(20, 'SELL', mkW2(32), 0.2, 6.2e-9, 3.2e7, { block: 822, li: 0 }),
  ], metaA, { famousRoster: null });
  snap(ops, 'launch_defer_U5_late', Array.from({ length: 5 }, (_, i) => row(120 + i, 'BUY', mkW2(40 + i), 0.1, 1.3 * E9, 8e7, { block: 950 + i, li: 0 })), metaA, { famousRoster: null });
  snap(ops, 'launch_defer_U6_dust', [
    row(5, 'BUY', mkW2(50), 0.19, 6.2e-9, 3e7, { block: 960, li: 0 }),
    row(6, 'BUY', mkW2(50), 0.0005, 6.2e-9, 8e4, { block: 961, li: 0 }),
    row(7, 'BUY', mkW2(51), 0.0004, 6.2e-9, 6e4, { block: 962, li: 0 }),
  ], metaA, { famousRoster: null });
  snap(ops, 'launch_defer_U7_flap_minvs', [
    row(5, 'BUY', mkW2(60), 0.25, 5.0e-9, 5e7, { block: 970, li: 0 }),
    row(30, 'SELL', mkW2(61), 0.2, 4.9e-9, 4.1e7, { block: 971, li: 0 }),
  ], metaFlap, { famousRoster: null });
  snap(ops, 'launch_defer_U7b_null_platform', [
    row(5, 'BUY', mkW2(60), 0.25, 5.0e-9, 5e7, { block: 970, li: 0 }),
    row(30, 'SELL', mkW2(61), 0.2, 4.9e-9, 4.1e7, { block: 971, li: 0 }),
  ], metaA, { famousRoster: null });
  const splitIdx = ops.length; // A12 + A13（famBurstWave/burstWaveQuality）到此结束
  // Y exemption
  const W_S1 = '0x' + 'a1'.repeat(20), W_S2 = '0x' + 'a2'.repeat(20);
  const W_L1 = '0x' + 'b1'.repeat(20), W_L2 = '0x' + 'b2'.repeat(20), W_L3 = '0x' + 'b3'.repeat(20);
  const W_FA2 = '0x' + 'fa'.repeat(20), W_FD = '0x' + 'fd'.repeat(20);
  const mkRowsY = (withFam) => [
    row(2, 'BUY', W_S1, 0.10, 1.0 * E9, 1e8),
    row(5, 'BUY', W_S2, 0.20, 1.0 * E9, 2e8),
    row(8, 'SELL', W_S1, 0.10, 1.1 * E9, 0.9e8),
    row(15, 'SELL', W_S2, 0.19, 1.2 * E9, 1.6e8),
    row(20, 'BUY', W_L1, 0.20, 1.3 * E9, 1.5e8),
    row(20, 'BUY', W_L2, 0.20, 1.3 * E9, 1.5e8, { li: 1 }),
    row(25, 'BUY', W_L3, 0.24, 1.4 * E9, 1.7e8),
    ...(withFam ? [
      row(22, 'BUY', W_FA2, 0.15, 1.35 * E9, 1.1e8),
      row(22, 'BUY', W_FD, 0.25, 1.35 * E9, 1.9e8, { li: 1 }),
    ] : []),
  ];
  const rosterY = { injected: [W_FA2] };
  snap(ops, 'launch_defer_Y1_no_fam', mkRowsY(false), metaA, { famousRoster: rosterY });
  snap(ops, 'launch_defer_Y4_with_fam', mkRowsY(true), metaA, { famousRoster: rosterY });
  snap(ops, 'launch_defer_Y5_roster_null', mkRowsY(false), metaA, { famousRoster: null });
  snap(ops, 'launch_defer_Y6_not_cleared', [
    row(2, 'BUY', W_S1, 0.10, 1.0 * E9, 1e8), row(20, 'BUY', W_L1, 0.20, 1.2 * E9, 1.7e8), row(25, 'BUY', W_L2, 0.20, 1.3 * E9, 1.5e8),
  ], metaA, { famousRoster: rosterY });
  snap(ops, 'launch_defer_Y7_no_wave', [
    row(2, 'BUY', W_S1, 0.05, 1.0 * E9, 5e7), row(20, 'BUY', W_L1, 0.20, 1.2 * E9, 1.7e8), row(25, 'BUY', W_L2, 0.20, 1.3 * E9, 1.5e8),
  ], metaA, { famousRoster: rosterY });
  return {
    domain: 'burst_squad_defer', relFile: 'snapshot_burst_squad_defer.json', module: 'richer-analysis::buy_point::snapshot',
    jsModule: ['src/market-analysis/buy-point-snapshot.js', 'src/market-analysis/cheat-snapshot.js', 'src/market-analysis/launch-price.js'],
    description: 'A12 famBurstWave（主案/早进/无静默/roster null/波尾截断/镜像簇尘门）；A13 burstWaveQuality（主案/累计 0.16/0.15 恰线/0.1499 不过/压箱 1.0/无静默/同块合并/同额跨块/不足）；T13 launchSquad（T1 案源/有机/截窗/尘/零买）；T2 launchDefer（U1–U7b）；Y1–Y7 豁免三键',
    fixtures: [
      fx('bp_fam_burst', 'famBurstWave 与 burstWaveQuality', '_test_buy_point_lib A12/A13 段', ops.slice(0, splitIdx)),
      fx('bp_squad_defer', 'launchSquad / launchDefer / Y 豁免', '_test_buy_point_lib T/T2/Y 段', ops.slice(splitIdx)),
    ],
  };
}

function fileDtNan() {
  const ops = [];
  const T0s = '2026-11-05T00:00:00.000Z';
  const t1 = '2026-11-05T00:00:10.000Z';
  const t2 = '2026-11-05T00:00:20.000Z';
  const crow = (i, bnb, bt, wallet, px) => ({
    trade_type: 'buy', bnb_amount: bnb, block_time: bt, tx_hash: '0x' + i, log_index: i,
    block_number: i + 1, sender_address: wallet, price_bnb: px, token_amount: 1,
  });
  const ro = { famousRoster: 'default' }; // 默认 roster（spec canonical 值 famBlockPct=0 依赖 roster 在场）
  const cases = {
    a: [crow(0, 0.1, 'bad', '0xaa', 1e-9)],
    b: [crow(0, 0.1, 'bad', '0xaa', 1e-9), crow(1, 0.2, t1, '0xbb', 1.1e-9), crow(2, 0.3, t2, '0xcc', 1.2e-9)],
    d: [crow(0, 0.1, T0s, '0xaa', 1e-9), crow(1, 0.2, 'bad', '0xbb', 1e-9)],
    e: [crow(0, 0.1, 'bad', '0xaa', 1e-9), crow(1, 0.2, t1, '0xbb', 1.1e-9), crow(2, 0.3, 'bad', '0xcc', 1e-9)],
  };
  snap(ops, 'dt_nan_a_single_bad', cases.a, {}, ro);
  snap(ops, 'dt_nan_b_bad_then_valid', cases.b, {}, ro);
  snap(ops, 'dt_nan_b_bad_row_px_higher', [crow(0, 0.1, 'bad', '0xaa', 5e-9), crow(1, 0.2, t1, '0xbb', 1.1e-9), crow(2, 0.3, t2, '0xcc', 1.2e-9)], {}, ro);
  snap(ops, 'dt_nan_d_valid_then_bad', cases.d, {}, ro);
  snap(ops, 'dt_nan_d_bad_row_px_higher', [crow(0, 0.1, T0s, '0xaa', 1e-9), crow(1, 0.2, 'bad', '0xbb', 5e-9)], {}, ro);
  snap(ops, 'dt_nan_e_bad_valid_bad', cases.e, {}, ro);
  snap(ops, 'dt_nan_f_createdat_finite', [crow(0, 0.1, 'bad', '0xaa', 1e-9), crow(1, 0.2, t1, '0xbb', 1.1e-9)], { createdAt: T0s }, ro);
  snap(ops, 'dt_nan_b_mapper', cases.b, {}, ro);
  o(ops, 'mapper.build', 'dt_nan_b_mapper_observation', { answers: {}, anchors: SN.buildBuyPointSnapshot(cases.b, {}, { famousRoster: null }).buyDerived });
  // invalid createdAtMs-style createdAt (bad string) no createdAt
  snap(ops, 'dt_nan_invalid_createdAt_string', cases.d, { createdAt: 'not-a-date' }, ro);
  // explicit P-NaN-1 single bad row
  // canonical asserts（防输入构造漂移；由真实 JS 执行）
  const chk = (name, cond) => { if (!cond) throw new Error(`canonical input assertion failed: ${name}`); };
  for (const [key, rows, meta] of [['a', cases.a, {}], ['b', cases.b, {}], ['d', cases.d, {}], ['e', cases.e, {}]]) {
    const s = SN.buildBuyPointSnapshot(rows, meta, {});
    const bd = s.buyDerived;
    if (key === 'a') {
      chk('a dt', JSON.stringify(s.ticks.map((t) => t.dt)) === JSON.stringify([null]));
      chk('a dtBase', s.dtBase === 'first_tick');
      chk('a age', bd.tokenAgeSec === null && bd.spanSec === null);
      chk('a buckets', Array.isArray(bd.priceBuckets) && bd.priceBuckets.length === 0);
      chk('a openSeg null', Object.values(bd.openSeg).every((v) => v === null));
      chk('a firstBuy', bd.firstBuyBnb === 0.1 && bd.firstBuySharePct === 100 && bd.firstBuyDtSec === null && bd.firstBuyWallet === '0xaa');
    } else if (key === 'b') {
      chk('b dt', s.ticks[0].dt === null && Number.isNaN(s.ticks[1].dt) && Number.isNaN(s.ticks[2].dt));
      chk('b age', Number.isNaN(bd.tokenAgeSec) && Number.isNaN(bd.spanSec));
      chk('b ath', Number.isNaN(bd.secSinceAth) && bd.madeHigh120 === false && bd.currentVsAthPct === 0);
      chk('b buckets', bd.priceBuckets.length === 2 && Number.isNaN(bd.priceBuckets[0].dt));
      chk('b holders', bd.holdersNow === 3 && bd.holdersDelta60 === 1);
      chk('b hit', bd.holdersDelta60 === 1);
      chk('b chg', bd.chg5Pct === 9.09 && bd.chg10Pct === 9.09 && bd.chg30Pct === 9.09);
      chk('b openSeg', bd.openSeg.buySharePct === 0 && bd.openSeg.lateBuyBnb === null);
    } else if (key === 'd') {
      chk('d dt', JSON.stringify(s.ticks.map((t) => t.dt)) === JSON.stringify([0, null]));
      chk('d age', bd.tokenAgeSec === 0 && bd.spanSec === null);
      chk('d ath', bd.secSinceAth === 0 && bd.madeHigh120 === true);
      chk('d holdersDelta', bd.holdersDelta60 === 2);
      chk('d launchDefer', bd.launchDefer && bd.launchDefer.famBlockPct === 0);
    } else if (key === 'e') {
      chk('e dt', Number.isNaN(s.ticks[1].dt) && s.ticks[0].dt === null && s.ticks[2].dt === null);
      chk('e secSinceAth', Number.isNaN(bd.secSinceAth) && bd.madeHigh120 === false && bd.currentVsAthPct === -9.09);
      chk('e spanSec', bd.spanSec === null);
    }
  }
  return {
    domain: 'dt_nan', relFile: 'snapshot_dt_nan.json', module: 'richer-analysis::buy_point::snapshot',
    jsModule: ['src/market-analysis/buy-point-snapshot.js', 'src/market-analysis/buy-point-result-mapper.js', 'src/market-analysis/cheat-snapshot.js'],
    description: 'fixture #29 dt=NaN canonical 全输入：(a) 单坏行 dt=null/tEnd null；(b) 首行坏+后续可解析 → dt=[null,NaN,NaN]、tEnd=NaN、spanSec=NaN、holdersDelta60=1、openSeg buySharePct=0、priceBuckets 2 条 dt=NaN、chg=9.09；(d) 有效后坏行 → dt=[0,null]、secSinceAth=0、madeHigh120=true、holdersDelta60=2、launchDefer.famBlockPct=0；(e) 坏-好-坏 → dt=[null,NaN,null]、spanSec=null、currentVsAthPct=-9.09；(f) createdAt 有限 → dt=[null,10]；坏行 px 更高反例；bad createdAt；mapper 观测',
    extra: { canonicalRowsRule: '行模板 {trade_type:"buy",bnb_amount,block_time,tx_hash:"0x"+i,log_index:i,block_number:i+1,sender_address,price_bnb,token_amount:1}；无 createdAt 时 tokenMeta={}；f 用 createdAt=T0；默认 roster 在场（spec d 例 famBlockPct=0）' },
    fixtures: [fx('bp_dt_nan', 'dt=NaN canonical 与下游', 'spec §3.1 / Q-BP-14 / fixture #29', ops)],
  };
}

function fileFuzz() {
  const ops = [];
  // 明确生成的非法输入（固定 seed 写入 metadata；此处展开为显式 rows）
  const badTimes = ['bad', null, '', '1970-01-01T00:00:00.000Z', 12345, {}, undefined];
  const typeVals = ['BUY', 'buy', 'Buy', 'sell', 'SELL', '', null, undefined, 0, 1, true, {}, []];
  const numVals = [NaN, Infinity, -Infinity, -0, '0.1', null, undefined, 0.1];
  const fuzzRowsCases = [];
  // case 1: bad block_time mix (first row bad)
  {
    const rows = [];
    for (let i = 0; i < 10; i++) {
      const bt = i === 0 ? 'bad' : (i % 3 === 1 ? at(i * 7) : (i % 3 === 2 ? badTimes[i % badTimes.length] : at(i * 5)));
      const o = { block_time: bt, block_number: i < 4 ? ((i % 2) ? null : i) : i, log_index: (i % 3) - 1, trade_type: i % 4 === 0 ? 'buy' : 'sell', bnb_amount: 0.05 + i * 0.02, price_bnb: (1 + i * 0.03) * 1e-9, token_amount: 1e6, sender_address: '0x' + String(0x10 + i).padStart(2, '0').repeat(20).slice(0, 40), trader_address: i === 3 ? ROUTER : null, price_outlier: i === 5, tx_hash: '0xf' + i, quote_token: i === 8 ? '0xquote' : null };
      if (i === 7) delete o.block_time;
      if (i === 9) o.block_time = undefined;
      rows.push(o);
    }
    rows[4].trade_type = 'BUY';
    rows[6].trade_type = '';
    rows[8].trade_type = null;
    fuzzRowsCases.push({ id: 'fuzz_bad_time_mix', description: '非法 block_time 混合（首行坏 → 后续 NaN；含 null/空串/数字/对象/缺字段/undefined）', sourceTest: 'spec §6.2 fuzz', rows });
  }
  // case 2: non-finite numeric fields
  {
    const rows = [];
    for (let i = 0; i < 12; i++) {
      rows.push({
        block_time: i === 1 ? 'bad' : at(i * 4),
        block_number: i === 2 ? null : 5000 + (i % 3),
        log_index: i === 3 ? undefined : i % 2,
        trade_type: typeVals[i % typeVals.length],
        bnb_amount: numVals[i % numVals.length],
        price_bnb: i % 5 === 0 ? NaN : (i % 5 === 1 ? Infinity : (i % 5 === 2 ? -0 : (i % 5 === 3 ? null : (i + 1) * 1e-9))),
        token_amount: i % 4 === 0 ? null : (i % 4 === 1 ? NaN : (i % 4 === 2 ? '1e6' : 1e6)),
        sender_address: i === 6 ? null : '0x' + String(0x20 + (i % 5)).padStart(2, '0').repeat(20).slice(0, 40),
        trader_address: i === 6 ? '0x' + '77'.repeat(20) : null,
        price_outlier: i % 3 === 0 ? true : (i % 3 === 1 ? 'true' : null),
        tx_hash: '0x' + i,
        quote_token: null,
      });
    }
    fuzzRowsCases.push({ id: 'fuzz_nonfinite_numeric', description: '非有限/非字符串数值：bnb/price/token_amount 含 NaN/±Infinity/-0/字符串/缺失；非字符串 trade_type（BUY/Buy/sell/空/null/undefined/0/boolean/object）；price_outlier 非布尔', sourceTest: 'spec §6.2 fuzz', rows });
  }
  // case 3: randomized seeded rows (seed 20261224) — explicit expanded
  {
    let seed = 20261224;
    const rnd = () => {
      seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const rows = [];
    const wallets = [W_B, W_C, W_D, W_E, W_F, W_G, W_H, ROUTER];
    for (let i = 0; i < 25; i++) {
      const r = rnd();
      let bt;
      if (r < 0.08) bt = 'bad';
      else if (r < 0.12) bt = null;
      else bt = at(Math.floor(rnd() * 120));
      const side = rnd() < 0.5 ? 'buy' : (rnd() < 0.5 ? 'sell' : 'weird');
      const bnb = rnd() < 0.1 ? NaN : (rnd() < 0.2 ? 0 : Math.round(rnd() * 5000) / 10000);
      const px = rnd() < 0.1 ? 0 : (rnd() < 0.15 ? NaN : (1 + rnd() * 2) * 1e-9);
      const tok = rnd() < 0.08 ? null : Math.round(rnd() * 1e8);
      const blk = rnd() < 0.1 ? null : 3000 + Math.floor(rnd() * 40);
      rows.push({
        block_time: bt, block_number: blk, log_index: Math.floor(rnd() * 5),
        trade_type: side, bnb_amount: bnb, token_amount: tok, price_bnb: px,
        price_outlier: rnd() < 0.1, sender_address: wallets[Math.floor(rnd() * wallets.length)],
        trader_address: rnd() < 0.2 ? ROUTER : null, tx_hash: '0xr' + i, quote_token: null,
      });
    }
    rows.push({ block_time: at(10), block_number: 2999, log_index: 0, trade_type: 'buy', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-9, price_outlier: false, sender_address: W_B, trader_address: null, tx_hash: '0xr99', quote_token: null });
    fuzzRowsCases.push({ id: 'fuzz_seeded_25', description: '随机 rows（seed=20261224；25+1 行；缺失/类型/outlier/block 重复或 null/非字符串 trade_type/价格 0/极小/非法 block_time/NaN±Infinity/块时间逆序）', sourceTest: 'spec §6.2 fuzz（确定性随机）', rows });
  }
  const fuzzFixtures = fuzzRowsCases.map((c) => {
    const opsF = [];
    o(opsF, 'snapshot.build', `${c.id}_snapshot`, { rows: c.rows, tokenMeta: {}, options: { famousRoster: null } });
    return fx(c.id, c.description, c.sourceTest, opsF);
  });
  // mapper fuzz: random answers with nonfinite/string probs, unknown buckets, empty objects
  const mapperFuzzOps = [];
  const baseAnchors = { currentVsLaunchPct: NaN, exactEqualBlockMaxWallets: Infinity, totalVolumeBnb: NaN, win30BuyN: Infinity, burst5In120: { n: NaN, buyBnb: Infinity, wallets: 'x' }, dumpBlock: { sellBnb: 5, dropPct: NaN, sellers: -Infinity, topSellerPct: 'x', followBuyRatio: Infinity, followBuyBnb: -Infinity, secToAnchor: 5 } };
  o(mapperFuzzOps, 'mapper.build', 'fuzz_mapper_p_nested', { answers: {}, anchors: baseAnchors });
  o(mapperFuzzOps, 'mapper.build', 'fuzz_mapper_answers_nan_prob', { answers: { price_trend: { probabilities: { fast_up: NaN, slow_up: 0.5 } }, holder_concentration: { probabilities: { none: 0 } }, market_pattern: { probabilities: { none: -Infinity, one_wave_dump: 0.2 } } }, anchors: baseAnchors });
  o(mapperFuzzOps, 'mapper.build', 'fuzz_mapper_answers_string_prob', { answers: { price_trend: { probabilities: { fast_up: '0.8', slow_up: 0.2 } }, entry_shape: { probabilities: { normal_dip: '0.9' } } }, anchors: baseAnchors });
  o(mapperFuzzOps, 'mapper.build', 'fuzz_mapper_tie_first_wins', { answers: { market_pattern: { probabilities: { famous_monopoly: 0.5, one_wave_dump: 0.5 } }, entry_shape: { probabilities: { crash: 0.5, flat: 0.5 } }, holder_concentration: { probabilities: { strong: 0.5, none: 0.5 } } }, anchors: {} });
  o(mapperFuzzOps, 'mapper.build', 'fuzz_mapper_launch_covered_truthy', { answers: {}, anchors: { launchCovered: 'yes' } });
  o(mapperFuzzOps, 'mapper.build', 'fuzz_mapper_launch_covered_neg1', { answers: {}, anchors: { launchCovered: -1 } });
  o(mapperFuzzOps, 'mapper.build', 'fuzz_mapper_launch_covered_empty', { answers: {}, anchors: { launchCovered: '' } });
  o(mapperFuzzOps, 'mapper.build', 'fuzz_mapper_launch_covered_nan', { answers: {}, anchors: { launchCovered: NaN } });
  o(mapperFuzzOps, 'mapper.build', 'fuzz_mapper_launch_covered_zero', { answers: {}, anchors: { launchCovered: 0 } });
  o(mapperFuzzOps, 'mapper.build', 'fuzz_mapper_launch_covered_false', { answers: {}, anchors: { launchCovered: false } });
  o(mapperFuzzOps, 'mapper.build', 'fuzz_mapper_launch_covered_null', { answers: {}, anchors: { launchCovered: null } });
  o(mapperFuzzOps, 'mapper.build', 'fuzz_mapper_launch_covered_undefined', { answers: {}, anchors: { launchCovered: undefined } });
  o(mapperFuzzOps, 'mapper.build', 'fuzz_mapper_launch_covered_true', { answers: {}, anchors: { launchCovered: true } });
  o(mapperFuzzOps, 'mapper.build', 'fuzz_mapper_launch_covered_one', { answers: {}, anchors: { launchCovered: 1 } });
  return {
    domain: 'fuzz', relFile: 'snapshot_fuzz.json', module: 'richer-analysis::buy_point::fuzz',
    jsModule: ['src/market-analysis/buy-point-snapshot.js', 'src/market-analysis/buy-point-result-mapper.js', 'src/market-analysis/cheat-snapshot.js'],
    description: '差分 fuzz 显式输入：非法 block_time（首行坏/空串/null/数字/对象/缺字段/undefined）、非有限数值（NaN/±Infinity/-0/字符串）、非字符串 trade_type、price_outlier 非布尔、固定 seed=20261224 随机 rows；mapper 非有限/字符串/平局概率、P-nested 非有限透传、launchCovered truthy 转换',
    fixtures: fuzzFixtures.concat([fx('fuzz_mapper', 'mapper 概率/锚 fuzz', 'spec §6.2 fuzz / Q-BP-08/26', mapperFuzzOps)]),
  };
}

function fileMapperGates() {
  const ops = [];
  // full neutral
  o(ops, 'mapper.build', 'gate_full_neutral', { answers: fullAnswers(), anchors: dA });
  // each dimension absent / unknown bucket / empty probabilities
  o(ops, 'mapper.build', 'gate_all_dimensions_missing', { answers: {}, anchors: {} });
  o(ops, 'mapper.build', 'gate_dimension_empty_probs_typeerror', { answers: { price_trend: { probabilities: {} } }, anchors: {} });
  o(ops, 'mapper.build', 'gate_dimension_probs_missing_null', { answers: { price_trend: {} }, anchors: {} });
  o(ops, 'mapper.build', 'gate_unknown_bucket_market_pattern', { answers: { ...fullAnswers(), ...mkAns('market_pattern', 'golden_point', 0.85) }, anchors: {} });
  o(ops, 'mapper.build', 'gate_unknown_bucket_retail_pvp', { answers: { ...fullAnswers(), ...mkAns('market_pattern', 'retail_pvp', 0.86) }, anchors: {} });
  o(ops, 'mapper.build', 'gate_unknown_bucket_price_trend', { answers: { price_trend: { probabilities: { sideway: 1 } } }, anchors: {} });
  o(ops, 'mapper.build', 'gate_unknown_bucket_entry_shape', { answers: { entry_shape: { probabilities: { rocket: 1 } } }, anchors: {} });
  o(ops, 'mapper.build', 'gate_retired_activity_ignored_any_bucket', { answers: { activity_level: { probabilities: { zzz: 1 } } }, anchors: {} });
  o(ops, 'mapper.build', 'gate_retired_dims_ignored', { answers: { early_bird_quality: { probabilities: { zzz: 1 } }, famous_domination: { probabilities: { dominant: 1 } }, market_heat: { probabilities: { low: 1 } } }, anchors: {} });
  // stuffing
  for (const [tag, v] of [['8', 8], ['7', 7], ['0', 0], ['null', null], ['x', 'x'], ['inf', Infinity], ['ninf', -Infinity], ['nan', NaN], ['7_9', 7.9], ['8_1', 8.1], ['neg_inf_str', '-Infinity']]) {
    o(ops, 'mapper.build', `gate_stuffing_${tag}`, { answers: {}, anchors: { exactEqualBlockMaxWallets: v } });
  }
  // pattern gate buckets
  o(ops, 'mapper.build', 'gate_pattern_famous_monopoly', { answers: { market_pattern: { probabilities: { famous_monopoly: 0.91, none: 0.09 } } }, anchors: {} });
  o(ops, 'mapper.build', 'gate_pattern_one_wave_dump', { answers: { market_pattern: { probabilities: { one_wave_dump: 0.77, none: 0.23 } } }, anchors: {} });
  o(ops, 'mapper.build', 'gate_pattern_none_pass', { answers: { market_pattern: { probabilities: { none: 1 } } }, anchors: {} });
  // entry gate
  o(ops, 'mapper.build', 'gate_entry_crash', { answers: { entry_shape: { probabilities: { crash: 0.92 } } }, anchors: {} });
  o(ops, 'mapper.build', 'gate_entry_malicious_dump', { answers: { entry_shape: { probabilities: { malicious_dump: 0.86 } } }, anchors: { totalVolumeBnb: 5.17 } });
  o(ops, 'mapper.build', 'gate_entry_spike_pass', { answers: { entry_shape: { probabilities: { spike: 0.9 } } }, anchors: {} });
  o(ops, 'mapper.build', 'gate_entry_flat_pass', { answers: { entry_shape: { probabilities: { flat: 0.9 } } }, anchors: {} });
  o(ops, 'mapper.build', 'gate_entry_normal_dip_pass', { answers: { entry_shape: { probabilities: { normal_dip: 0.9 } } }, anchors: {} });
  // exemption cases
  o(ops, 'mapper.build', 'gate_malicious_exempt_tv20', { answers: { entry_shape: { probabilities: { malicious_dump: 0.86 } } }, anchors: { totalVolumeBnb: 20 } });
  o(ops, 'mapper.build', 'gate_malicious_exempt_tv19_99', { answers: { entry_shape: { probabilities: { malicious_dump: 0.86 } } }, anchors: { totalVolumeBnb: 19.99 } });
  o(ops, 'mapper.build', 'gate_malicious_exempt_tv50_ratio_nonnull', { answers: { entry_shape: { probabilities: { malicious_dump: 0.86 } } }, anchors: { totalVolumeBnb: 50, dumpBlock: { followBuyRatio: 1.2 } } });
  o(ops, 'mapper.build', 'gate_malicious_obsblocked_d1_ratio_null', { answers: { entry_shape: { probabilities: { malicious_dump: 0.86 } } }, anchors: { totalVolumeBnb: 50, dumpBlock: { followBuyRatio: null } } });
  o(ops, 'mapper.build', 'gate_malicious_obsblocked_both_ratio_null', { answers: { entry_shape: { probabilities: { malicious_dump: 0.86 } } }, anchors: { totalVolumeBnb: 50, dumpBlock: { followBuyRatio: null }, dump2Block: { followBuyRatio: null } } });
  o(ops, 'mapper.build', 'gate_malicious_obsblocked_d2_ratio_nonnull', { answers: { entry_shape: { probabilities: { malicious_dump: 0.86 } } }, anchors: { totalVolumeBnb: 50, dumpBlock: { followBuyRatio: null }, dump2Block: { followBuyRatio: Infinity } } });
  o(ops, 'mapper.build', 'gate_malicious_exempt_tv_string', { answers: { entry_shape: { probabilities: { malicious_dump: 0.86 } } }, anchors: { totalVolumeBnb: '50' } });
  o(ops, 'mapper.build', 'gate_crash_no_exempt_tv50', { answers: { entry_shape: { probabilities: { crash: 0.92 } } }, anchors: { totalVolumeBnb: 50 } });
  o(ops, 'mapper.build', 'gate_malicious_exempt_tv_null', { answers: { entry_shape: { probabilities: { malicious_dump: 0.86 } } }, anchors: { totalVolumeBnb: null } });
  // chip gate default false vs oracle true
  const chipAns = { market_pattern: { probabilities: { none: 0.9 } }, entry_shape: { probabilities: { normal_dip: 0.8 } }, holder_concentration: { probabilities: { strong: 0.9 } } };
  o(ops, 'mapper.build', 'gate_chip_strong_default_false', { answers: chipAns, anchors: {} });
  o(ops, 'mapper.build', 'gate_chip_strong_oracle_true', { answers: chipAns, anchors: {}, chipGateEnabled: true });
  o(ops, 'mapper.chipOracleInfo', 'gate_chip_oracle_info');
  o(ops, 'mapper.build', 'gate_chip_oracle_pattern_priority', { answers: { ...chipAns, market_pattern: { probabilities: { famous_monopoly: 0.9 } } }, anchors: {}, chipGateEnabled: true });
  o(ops, 'mapper.build', 'gate_chip_oracle_entry_priority', { answers: { ...chipAns, entry_shape: { probabilities: { crash: 0.9 } } }, anchors: {}, chipGateEnabled: true });
  o(ops, 'mapper.build', 'gate_chip_oracle_stuffing_priority', { answers: chipAns, anchors: { exactEqualBlockMaxWallets: 8 }, chipGateEnabled: true });
  // retired / old compatibility
  o(ops, 'mapper.build', 'gate_legacy_quality_answers_ignored', { answers: { ...fullAnswers(), ...mkAns('early_bird_quality', 'good', 0.95), ...mkAns('pullback_entry_quality', 'poor', 0.6) }, anchors: dA });
  o(ops, 'mapper.build', 'gate_activity_low_ultra_burst_ignored', { answers: { activity_level: { probabilities: { low: 0.81, ultra: 0.1, burst: 0.09 } } }, anchors: dA });
  o(ops, 'mapper.build', 'gate_no_position_gate_curvs_28_6', { answers: { market_pattern: { probabilities: { none: 0.9 } } }, anchors: { currentVsLaunchPct: 28.6 } });
  o(ops, 'mapper.build', 'gate_no_position_gate_curvs_null', { answers: { market_pattern: { probabilities: { none: 0.9 } } }, anchors: { currentVsLaunchPct: null } });
  // P-nested non-finite passthrough + scalar finite filter
  o(ops, 'mapper.build', 'gate_p_nested_nonfinite_passthrough', {
    answers: {},
    anchors: {
      totalVolumeBnb: NaN, exactEqualBlockMaxWallets: Infinity, currentVsLaunchPct: NaN,
      win30BuyBnb: NaN, win30BuyN: Infinity,
      burst5In120: { n: NaN, buyBnb: Infinity, wallets: NaN },
      bundledBlock: { n: NaN, buyBnb: Infinity, wallets: NaN, dt: Infinity },
      dumpBlock: { sellBnb: 5, dropPct: NaN, sellers: NaN, topSellerPct: Infinity, followBuyRatio: Infinity, followBuyBnb: -Infinity, secToAnchor: 5 },
      dump2Block: { sellBnb: 5, dropPct: NaN, sellers: NaN, topSellerPct: '5', followBuyRatio: null, followBuyBnb: undefined, secToAnchor: -Infinity },
      phaseSplit: { secSinceFirstSell: Infinity, preBuyBnb: NaN, preBuyN: NaN, preBuySharePct: NaN, postBundledBlock: { n: NaN, buyBnb: Infinity } },
      launchCovered: 'yes',
    },
  });
  // _choice non-finite/string probabilities
  o(ops, 'mapper.build', 'gate_choice_nan_first', { answers: { price_trend: { probabilities: { fast_up: NaN, slow_up: 0.5 } } }, anchors: {} });
  o(ops, 'mapper.build', 'gate_choice_string_prob', { answers: { price_trend: { probabilities: { fast_up: '0.8', slow_up: 0.2 } } }, anchors: {} });
  o(ops, 'mapper.build', 'gate_choice_inf_vs_finite', { answers: { price_trend: { probabilities: { flat: Infinity, fast_up: 0.5 } } }, anchors: {} });
  o(ops, 'mapper.build', 'gate_choice_tie_first_key', { answers: { market_pattern: { probabilities: { famous_monopoly: 0.5, one_wave_dump: 0.5 } } }, anchors: {} });
  // anchors omitted/null default
  o(ops, 'mapper.build', 'gate_anchors_omitted', { answers: {}, anchorsOmitted: true });
  o(ops, 'mapper.build', 'gate_anchors_null', { answers: {}, anchors: null });
  // no verdict/grade keys check via result keys (since output itself)
  o(ops, 'mapper.build', 'gate_observation_keys', { answers: fullAnswers(), anchors: dA });
  // launchCovered truthy/undefined
  for (const [tag, v] of [['zero', 0], ['one', 1], ['empty', ''], ['yes', 'yes'], ['true', true], ['false', false], ['nan', NaN], ['neg1', -1], ['null', null], ['undefined', undefined]]) {
    o(ops, 'mapper.build', `gate_launch_covered_${tag}`, { answers: {}, anchors: { launchCovered: v } });
  }
  // strict false: missing answer
  o(ops, 'mapper.build', 'gate_missing_answer_is_null_not_throw', { answers: { market_pattern: null }, anchors: {} });
  return {
    domain: 'mapper_gates', relFile: 'mapper_gates.json', module: 'richer-analysis::buy_point::mapper',
    jsModule: ['src/market-analysis/buy-point-result-mapper.js'],
    description: 'mapper 门链全真值表：5 维 argmax/缺答/未知桶精确 throw/空 probabilities TypeError/概率非有限与字符串原样；⓪塞单门（7/8/0/null/字符串/±Infinity/NaN）→①盘型门（famous_monopoly/one_wave_dump）→②点位门（crash/malicious_dump + 总成交额豁免 ≥20 与 BP82 obsBlocked 四组合）→④筹码门 CHIP_GATE_ENABLED=false 默认 vs 内存 Module._compile oracle true + 前序门优先；活跃度/退役键忽略；位置门不消费；P-nested 嵌套非有限透传 vs 标量 finite 过滤；launchCovered truthy 转换；anchors omitted/null',
    extra: {
      chipOracleRecipe: {
        target: 'src/market-analysis/buy-point-result-mapper.js',
        replace: `${'const CHIP_GATE_ENABLED = false;'} -> ${'const CHIP_GATE_ENABLED = true;'}`,
        method: '读源码替换恰一次 + Module._compile（filename=原路径）+ 断言副本 CHIP_GATE_ENABLED===true 且原模块===false 且文件 sha 前后一致',
        repoFileUnmodified: true,
        metaFromOp: 'gate_chip_oracle_info',
      },
    },
    fixtures: [fx('bp_mapper_gates', 'mapper 门链/常量/透传/fuzz 锚', 'spec §3.4 / §6.2 #20 / Q-BP-08/20/26', ops)],
  };
}

function fileMapperProjection() {
  const ops = [];
  o(ops, 'mapper.projectionDiff', 'proj_rows_a_diff', { buyDerived: dA });
  // 合并真实执行产物（含 dumpBlock/dump2Block/phaseSplit 非空字段）——程序化 diff 产 26 嵌套缺项
  const rowsDumpP = [
    row(10, 'BUY', W_B, 0.3, 1.0 * E9, 3e8, { block: 4000 }),
    row(20, 'BUY', CREATOR, 0.1, 1.0 * E9, 1e8, { block: 4001, li: 0 }),
    row(21, 'SELL', W_C, 0.5, 0.89 * E9, 5.6e8, { block: 4001, li: 1 }),
    row(30, 'SELL', W_D, 0.5, 0.8 * E9, 6.25e8, { block: 4002 }),
    row(40, 'BUY', W_E, 0.3, 0.81 * E9, 3.7e8, { block: 4003 }),
    row(55, 'BUY', W_F, 0.2, 0.805 * E9, 2.5e8, { block: 4004 }),
    row(60, 'BUY', W_G, 0.1, 0.8 * E9, 1.25e8, { block: 4005 }),
  ];
  const dP = SN.buildBuyPointSnapshot(rowsDumpP, metaA, { famousRoster: null }).buyDerived;
  const rowsPhaseP = [
    row(2, 'BUY', W_B, 0.4, 1.0 * E9, 4e8),
    row(5, 'BUY', W_C, 0.3, 1.05 * E9, 2.9e8),
    row(8, 'BUY', W_D, 0.2, 1.1 * E9, 1.8e8),
    row(9, 'SELL', W_D, 0.005, 1.1 * E9, 4.5e6),
    row(10, 'SELL', W_B, 0.25, 1.08 * E9, 2.3e8),
    row(14, 'BUY', W_E, 0.039, 0.99 * E9, 3.9e6, { block: 9900 }),
    row(16, 'BUY', W_F, 0.1, 0.98 * E9, 1.0e7, { block: 9900 }),
    row(18, 'BUY', W_G, 0.12, 0.97 * E9, 1.2e7, { block: 9900 }),
  ];
  const dPh = SN.buildBuyPointSnapshot(rowsPhaseP, metaA, { famousRoster: null }).buyDerived;
  const richBd = Object.assign({}, dA, { dumpBlock: dP.dumpBlock, dump2Block: dP.dump2Block, phaseSplit: dPh.phaseSplit });
  o(ops, 'mapper.projectionDiff', 'proj_rich_merged_diff', { buyDerived: richBd }, { description: '合并真实快照字段（dA + A11 dumpBlock/dump2Block + F2 phaseSplit）→ 程序化 diff 得 20 顶层未投影 + 26 嵌套缺项（spec §2.3）' });
  const emptyBd = SN.buildBuyPointSnapshot([], {}, { famousRoster: null }).buyDerived;
  o(ops, 'mapper.projectionDiff', 'proj_empty_diff', { buyDerived: emptyBd });
  o(ops, 'mapper.build', 'proj_rows_a_anchors', { answers: {}, anchors: dA });
  o(ops, 'mapper.build', 'proj_empty_anchors', { answers: {}, anchors: emptyBd });
  o(ops, 'mapper.build', 'proj_rows_a_mapper_full', { answers: fullAnswers(), anchors: dA });
  return {
    domain: 'mapper_anchors', relFile: 'mapper_anchors_projection.json', module: 'richer-analysis::buy_point::mapper',
    jsModule: ['src/market-analysis/buy-point-result-mapper.js', 'src/market-analysis/buy-point-snapshot.js'],
    description: 'fixture #21 锚投影：146 键精确键集+键序；程序化 diff 输出 buyDerived 76 顶层键 vs 146 锚映射的未投影键（20 顶层）与嵌套缺项（26 键：win maxBuyBnb×3 + activity 7 + chip 3 + bundledBlock.block + dumpBlock×4 + dump2Block×4 + phaseSplit×4）清单（不写死手抄 146；rich merged 用真实快照字段）；rowsA/空快照 mapper 全输出',
    fixtures: [fx('bp_mapper_projection', '锚投影与缺口 diff', 'spec §2.3 / §6.2 #21', ops)],
  };
}

function fileParticipantProfile() {
  const ops = [];
  const W = (c) => '0x' + String(c).repeat(40).slice(0, 40);
  // selectTopBuyers A1-A5
  o(ops, 'pp.selectTopBuyers', 'pp_a1_coalesce', { rows: [
    { trade_type: 'buy', bnb_amount: 0.05, sender_address: null, trader_address: W('1a') },
    { trade_type: 'buy', bnb_amount: 0.05, sender_address: W('2b'), trader_address: W('9z') },
  ] });
  o(ops, 'pp.selectTopBuyers', 'pp_a2_buy_only', { rows: [
    { trade_type: 'buy', bnb_amount: 0.02, sender_address: W('1a') },
    { trade_type: 'sell', bnb_amount: 5, sender_address: W('3c') },
  ] });
  o(ops, 'pp.selectTopBuyers', 'pp_a3_aggregate_sort', { rows: [
    { trade_type: 'buy', bnb_amount: 0.05, sender_address: W('1a') },
    { trade_type: 'buy', bnb_amount: 0.06, sender_address: W('2b') },
    { trade_type: 'buy', bnb_amount: 0.04, sender_address: W('1a') },
  ] });
  o(ops, 'pp.selectTopBuyers', 'pp_a4_dust_after_aggregate', { rows: [
    { trade_type: 'buy', bnb_amount: 0.005, sender_address: W('1a') },
    { trade_type: 'buy', bnb_amount: 0.005, sender_address: W('1a') },
    { trade_type: 'buy', bnb_amount: 0.005, sender_address: W('1a') },
    { trade_type: 'buy', bnb_amount: 0.009, sender_address: W('2b') },
  ] });
  const rows15 = Array.from({ length: 15 }, (_, i) => ({ trade_type: 'buy', bnb_amount: 0.05, sender_address: W((i + 10).toString(16)) }));
  o(ops, 'pp.selectTopBuyers', 'pp_a5_topn_default', { rows: rows15 });
  o(ops, 'pp.selectTopBuyers', 'pp_a5_topn_3', { rows: rows15, opts: { topN: 3 } });
  // opts edge
  o(ops, 'pp.selectTopBuyers', 'pp_opts_edges', { rows: rows15, opts: { topN: 0, minBuyBnb: -1 } });
  o(ops, 'pp.selectTopBuyers', 'pp_opts_topn_float', { rows: rows15, opts: { topN: 2.9, minBuyBnb: 0.001 } });
  o(ops, 'pp.selectTopBuyers', 'pp_opts_topn_str', { rows: rows15, opts: { topN: '3', minBuyBnb: '0.01' } });
  o(ops, 'pp.selectTopBuyers', 'pp_opts_topn_nan', { rows: rows15, opts: { topN: NaN } });
  o(ops, 'pp.selectTopBuyers', 'pp_rows_null', { rows: null });
  o(ops, 'pp.selectTopBuyers', 'pp_rows_undefined', { rows: undefined });
  o(ops, 'pp.selectTopBuyers', 'pp_case_sensitivity_trade_type', { rows: [
    { trade_type: 'BUY', bnb_amount: 0.5, sender_address: W('aa') },
    { trade_type: 'buy', bnb_amount: 0.02, sender_address: W('AA') },
    { trade_type: 'buy', bnb_amount: '0.03', sender_address: W('bb') },
    { trade_type: 'buy', bnb_amount: NaN, sender_address: W('cc') },
    null,
  ] });
  // median non-export + aggregate B1-B8
  o(ops, 'pp.median', 'pp_median_not_exported', { values: [1, 2] });
  const NOW = 1766000000;
  const pRow = (addr, o2 = {}) => ({
    address: addr, tags: o2.tags || [], created_at_sec: o2.createdAt ?? null,
    token_num: o2.tok ?? null, realized_profit: o2.rp ?? null, winrate: o2.wr ?? null,
  });
  const topA = [{ wallet: W('1a'), bnb: 0.1 }, { wallet: W('2b'), bnb: 0.09 }];
  o(ops, 'pp.aggregate', 'pp_b1_miss', { topBuyers: topA, profiles: new Map([[W('1a'), pRow(W('1a'), { tok: 300, rp: -50, wr: 0.2 })]]) });
  o(ops, 'pp.aggregate', 'pp_b1_miss_with_now', { topBuyers: topA, profiles: new Map([[W('1a'), pRow(W('1a'), { tok: 300, rp: -50, wr: 0.2, createdAt: NOW - 1000 })]]) , opts: { nowSec: NOW } });
  const top4 = [1, 2, 3, 4].map((i) => ({ wallet: W('a' + i), bnb: 0.1 }));
  o(ops, 'pp.aggregate', 'pp_b2_lower_median_even', { topBuyers: top4, profiles: new Map(top4.map((t, i) => [t.wallet, pRow(t.wallet, { tok: [10, 20, 30, 40][i] })])) });
  o(ops, 'pp.aggregate', 'pp_b2_median_odd', { topBuyers: top4.slice(0, 3), profiles: new Map(top4.slice(0, 3).map((t, i) => [t.wallet, pRow(t.wallet, { tok: [10, 30, 20][i] })])) });
  const rps = [0, -2000, -2001, -100, 500];
  const topRps = rps.map((_, i) => ({ wallet: W('b' + i), bnb: 0.1 }));
  o(ops, 'pp.aggregate', 'pp_b3_small_loser_band', { topBuyers: topRps, profiles: new Map(topRps.map((t, i) => [t.wallet, pRow(t.wallet, { rp: rps[i] })])) });
  const topYoung = [1, 2, 3].map((i) => ({ wallet: W('c' + i), bnb: 0.1 }));
  const profYoung = new Map([
    [W('c1'), pRow(W('c1'), { createdAt: NOW - 10 * 86400 })],
    [W('c2'), pRow(W('c2'), { createdAt: NOW - 40 * 86400 })],
    [W('c3'), pRow(W('c3'), { createdAt: null })],
  ]);
  o(ops, 'pp.aggregate', 'pp_b4_young', { topBuyers: topYoung, profiles: profYoung, opts: { nowSec: NOW } });
  o(ops, 'pp.aggregate', 'pp_b4_young_no_now', { topBuyers: topYoung, profiles: profYoung });
  o(ops, 'pp.aggregate', 'pp_young_created0_quirk', { topBuyers: topYoung, profiles: new Map([
    [W('c1'), pRow(W('c1'), { createdAt: 0 })],
    [W('c2'), pRow(W('c2'), { createdAt: NOW - 86400 })],
    [W('c3'), pRow(W('c3'), { createdAt: NOW - 2 * 86400 })],
  ]), opts: { nowSec: NOW } });
  const topBot = [1, 2, 3, 4].map((i) => ({ wallet: W('d' + i), bnb: 0.1 }));
  o(ops, 'pp.aggregate', 'pp_b5_bot_tags', { topBuyers: topBot, profiles: new Map(topBot.map((t, i) => [t.wallet, pRow(t.wallet, { tags: [['gmgn'], ['gmgn_go'], ['arbitrager'], ['smart_degen', 'kol']][i] })])) });
  o(ops, 'pp.aggregate', 'pp_bot_case_sensitive', { topBuyers: topBot.slice(0, 2), profiles: new Map([[topBot[0].wallet, pRow(topBot[0].wallet, { tags: ['GMGN'] })], [topBot[1].wallet, pRow(topBot[1].wallet, { tags: ['gmgn'] })]]) });
  const rps6 = [-100, -200, -300, -5e9];
  const top6 = rps6.map((_, i) => ({ wallet: W('e' + i), bnb: 0.1 }));
  o(ops, 'pp.aggregate', 'pp_b6_large_outlier_median', { topBuyers: top6, profiles: new Map(top6.map((t, i) => [t.wallet, pRow(t.wallet, { rp: rps6[i] })])) });
  o(ops, 'pp.aggregate', 'pp_null_rp_not_loser', { topBuyers: topYoung.slice(0, 2), profiles: new Map([[topYoung[0].wallet, pRow(topYoung[0].wallet, { rp: null })], [topYoung[1].wallet, pRow(topYoung[1].wallet, { rp: -100 })]]) });
  o(ops, 'pp.aggregate', 'pp_b7_winrate_passthrough', { topBuyers: topYoung, profiles: new Map(topYoung.map((t, i) => [t.wallet, pRow(t.wallet, { wr: [0.2, 0.3, 0.45][i] })])) });
  o(ops, 'pp.aggregate', 'pp_b8_empty', { topBuyers: [], profiles: new Map(), opts: { nowSec: NOW } });
  o(ops, 'pp.aggregate', 'pp_null_top', { topBuyers: null, profiles: new Map() });
  o(ops, 'pp.aggregate', 'pp_no_opts', { topBuyers: topA, profiles: new Map() });
  o(ops, 'pp.aggregate', 'pp_null_values_str_fields', { topBuyers: topA, profiles: new Map([
    [W('1a'), { address: W('1a'), tags: null, token_num: null, realized_profit: '', winrate: '0.5', created_at_sec: '' }],
    [W('2b'), { address: W('2b'), tags: 'gmgn', token_num: 'abc', realized_profit: undefined, winrate: null, created_at_sec: 0 }],
  ]), opts: { nowSec: NOW } });
  // service _participantProfile
  o(ops, 'pp.service', 'pp_service_empty_top', { config: { enabled: true, participantProfile: { enabled: true } }, rows: [{ trade_type: 'sell', bnb_amount: 0.1, sender_address: W('1a') }], nowMs: NOW * 1000 });
  o(ops, 'pp.service', 'pp_service_hit', {
    config: { enabled: true, participantProfile: { enabled: true } },
    rows: [
      { trade_type: 'buy', bnb_amount: 0.05, sender_address: null, trader_address: W('1a') },
      { trade_type: 'buy', bnb_amount: 0.05, sender_address: W('2b'), trader_address: W('9z') },
      { trade_type: 'buy', bnb_amount: 0.004, sender_address: W('3c') },
    ],
    dbSpec: { profiles: [
      { address: W('1a'), tags: ['gmgn', 'kol'], created_at_sec: 1700000000, token_num: 10, realized_profit: -500, winrate: 0.4 },
      { address: W('2b'), tags: ['gmgn'], created_at_sec: 1600000000, token_num: null, realized_profit: null, winrate: null },
    ] },
    nowMs: 1800000000 * 1000,
  });
  o(ops, 'pp.service', 'pp_service_error', { config: { enabled: true }, rows: [{ trade_type: 'buy', bnb_amount: 0.1, sender_address: W('1a') }], dbSpec: { profileError: 'profiles down' }, nowMs: NOW * 1000 });
  // 55 buyers → selectTopBuyers 默认 topN=10 截断 → 单批 .in（50 批循环代码路径在默认 topN 下不可达）
  {
    const rows = Array.from({ length: 55 }, (_, i) => ({ trade_type: 'buy', bnb_amount: 0.1 + i * 0.001, sender_address: W((i + 0x10).toString(16).padStart(2, '0')) }));
    const profiles = rows.map((r, i) => ({ address: W((i + 0x10).toString(16).padStart(2, '0')), tags: [], created_at_sec: NOW - 100, token_num: i, realized_profit: -1, winrate: 0.5 }));
    o(ops, 'pp.service', 'pp_service_topn10_from_55', { config: { enabled: true }, rows, dbSpec: { profiles }, nowMs: NOW * 1000 });
    // 纯函数 aggregate 55 买家（绕过 topN 截断）锁大列表聚合/排序
    const top55 = rows.slice().reverse().map((r) => ({ wallet: String(r.sender_address).toLowerCase(), bnb: r.bnb_amount }));
    const map55 = new Map(top55.map((t, i) => [t.wallet, pRow(t.wallet, { tok: i, rp: -1, wr: 0.5, createdAt: NOW - 100 })]));
    o(ops, 'pp.aggregate', 'pp_aggregate_55_buyers', { topBuyers: top55, profiles: map55, opts: { nowSec: NOW } });
  }
  // config flags (ppEnabled off/persist false/auditShadow) probe already in exports meta; add direct service construction probe via prepare? skip.
  return {
    domain: 'participant_profile', relFile: 'participant_profile.json', module: 'richer-analysis::buy_point::participant_profile',
    jsModule: ['src/market-analysis/participant-profile.js', 'src/market-analysis/BuyPointCheckService.js'],
    description: 'participant-profile PP1 纯函数：selectTopBuyers（COALESCE/仅小写 buy/聚合后尘门/稳定降序/topN 默认 10/ opts edge/字符串数值）、median（非导出；agg 偶数下中位与奇数中位）、aggregateParticipantProfile（miss 不进分母/下中位/小亏带 (-2000,0]/young 分母含 created0 不进分子/bot 三标签大小写敏感/亿级伪值中位/null 不变 0/winrate 透传/空输入/null top/55 买家大列表）；service _participantProfile（空 top 早退形状/查表命中/失败 fail-open 段/55 买家默认 topN=10 → 单批 + 统计）',
    fixtures: [fx('bp_pp', 'participantProfile 纯函数与 service', '_test_participant_profile A1–A5/B1–B8/C / spec §3.6', ops)],
  };
}

function filePrepare() {
  const ops = [];
  const meta = BP24_META;
  const base = { tokenAddress: '0x' + 'AB'.repeat(20), tokenMeta: meta, arbBotSpec: { mode: 'inject', list: [] } };
  o(ops, 'service.prepareGateLayer', 'prep_ok_role', { ...base, config: { enabled: true, minTicks: 6 }, pullSpec: { mode: 'ok', rows: BP24_ROWS, anchorTickCount: 8, capped: false }, compareCheatDerived: true });
  o(ops, 'service.prepareGateLayer', 'prep_invalid_token', { ...base, config: { enabled: true }, tokenAddress: '', pullSpec: { mode: 'ok', rows: BP24_ROWS } });
  o(ops, 'service.prepareGateLayer', 'prep_pull_absent', { ...base, config: { enabled: true }, pullSpec: { mode: 'absent' } });
  o(ops, 'service.prepareGateLayer', 'prep_ring_miss_null', { ...base, config: { enabled: true }, pullSpec: { mode: 'null' } });
  o(ops, 'service.prepareGateLayer', 'prep_ring_miss_undefined', { ...base, config: { enabled: true }, pullSpec: { mode: 'undefined' } });
  o(ops, 'service.prepareGateLayer', 'prep_ring_miss_empty', { ...base, config: { enabled: true }, pullSpec: { mode: 'empty' } });
  o(ops, 'service.prepareGateLayer', 'prep_ring_miss_rows_not_array', { ...base, config: { enabled: true }, pullSpec: { mode: 'rowsNotArray' } });
  o(ops, 'service.prepareGateLayer', 'prep_ring_partial_anchor3', { ...base, config: { enabled: true }, pullSpec: { mode: 'ok', rows: BP24_ROWS, anchorTickCount: 3, partial: true } });
  o(ops, 'service.prepareGateLayer', 'prep_ring_partial_anchor_omitted', { ...base, config: { enabled: true }, pullSpec: { mode: 'ok', rows: BP24_ROWS, anchorTickCountOmitted: true, partial: true } });
  o(ops, 'service.prepareGateLayer', 'prep_insufficient_ticks_default', { ...base, config: { enabled: true }, pullSpec: { mode: 'ok', rows: BP24_ROWS.slice(0, 3), anchorTickCount: 3 } });
  o(ops, 'service.prepareGateLayer', 'prep_insufficient_ticks_min8', { ...base, config: { enabled: true, minTicks: 8 }, pullSpec: { mode: 'ok', rows: BP24_ROWS.slice(0, 7), anchorTickCount: 7 } });
  o(ops, 'service.prepareGateLayer', 'prep_error_bad_createdAtMs', { ...base, config: { enabled: true }, tokenMeta: { ...meta, createdAtMs: 'bad' }, pullSpec: { mode: 'ok', rows: BP24_ROWS } });
  o(ops, 'service.prepareGateLayer', 'prep_error_pull_throw', { ...base, config: { enabled: true }, pullSpec: { mode: 'throw', message: 'pull boom' } });
  o(ops, 'service.prepareGateLayer', 'prep_anchor_ms_passthrough', { ...base, config: { enabled: true }, pullSpec: { mode: 'ok', rows: BP24_ROWS }, opts: { anchorMs: 1760000000000 } });
  o(ops, 'service.prepareGateLayer', 'prep_anchor_ms_zero', { ...base, config: { enabled: true }, pullSpec: { mode: 'ok', rows: BP24_ROWS }, opts: { anchorMs: 0 } });
  o(ops, 'service.prepareGateLayer', 'prep_anchor_ms_neg', { ...base, config: { enabled: true }, pullSpec: { mode: 'ok', rows: BP24_ROWS }, opts: { anchorMs: -5 } });
  o(ops, 'service.prepareGateLayer', 'prep_anchor_ms_nan', { ...base, config: { enabled: true }, pullSpec: { mode: 'ok', rows: BP24_ROWS }, opts: { anchorMs: NaN } });
  o(ops, 'service.prepareGateLayer', 'prep_anchor_ms_inf', { ...base, config: { enabled: true }, pullSpec: { mode: 'ok', rows: BP24_ROWS }, opts: { anchorMs: Infinity } });
  o(ops, 'service.prepareGateLayer', 'prep_anchor_ms_string', { ...base, config: { enabled: true }, pullSpec: { mode: 'ok', rows: BP24_ROWS }, opts: { anchorMs: '123' } });
  // Q-BP-15 anchorTickCount undefined → bypass minTicks pre-gate; snapshot.anchor.tickCount = rows.length
  o(ops, 'service.prepareGateLayer', 'prep_anchorTickCount_undefined_quirk', { ...base, config: { enabled: true, minTicks: 100 }, pullSpec: { mode: 'ok', rows: BP24_ROWS, anchorTickCountOmitted: true } });
  // meta normalization probes
  o(ops, 'service.prepareGateLayer', 'prep_meta_normalize_quote_latest', {
    ...base, config: { enabled: true }, tokenMeta: { symbol: 'S', name: 'N', platform: 'flap', createdAtMs: 0, createdAt: '2026-11-25T10:00:00.000Z', totalSupply: 123, creatorAddress: '0xcreator' },
    pullSpec: { mode: 'ok', rows: BP24_ROWS.map((r, i) => (i === 3 ? { ...r, quote_token: '0xq1' } : (i === 5 ? { ...r, quote_token: '0xq2' } : r))), anchorTickCount: 8 },
  });
  o(ops, 'service.prepareGateLayer', 'prep_meta_createdAtMs_finite', {
    ...base, config: { enabled: true }, tokenMeta: { symbol: 'S', platform: null, createdAtMs: Date.parse(T0_BP24), createdAt: 'ignored', totalSupply: null, creatorAddress: null },
    pullSpec: { mode: 'ok', rows: BP24_ROWS, anchorTickCount: 8 },
  });
  // waitIdle/timer injection (#23)
  o(ops, 'service.prepareGateLayer', 'prep_waitIdle_immediate_virtual', { ...base, config: { enabled: true, settleDelayMs: 1 }, waitIdleSpec: { mode: 'immediate' }, timerMode: 'virtual', pullSpec: { mode: 'ok', rows: BP24_ROWS, anchorTickCount: 8 } });
  o(ops, 'service.prepareGateLayer', 'prep_waitIdle_hang_virtual', { ...base, config: { enabled: true, settleDelayMs: 1 }, waitIdleSpec: { mode: 'hang' }, timerMode: 'virtual', pullSpec: { mode: 'ok', rows: BP24_ROWS, anchorTickCount: 8 } });
  o(ops, 'service.prepareGateLayer', 'prep_waitIdle_false_virtual', { ...base, config: { enabled: true, settleDelayMs: 1 }, waitIdleSpec: { mode: 'false' }, timerMode: 'virtual', pullSpec: { mode: 'ok', rows: BP24_ROWS, anchorTickCount: 8 } });
  o(ops, 'service.prepareGateLayer', 'prep_settle_sleep_no_waitIdle_virtual', { ...base, config: { enabled: true, settleDelayMs: 1 }, timerMode: 'virtual', pullSpec: { mode: 'ok', rows: BP24_ROWS, anchorTickCount: 8 } });
  // zero DB: injected arbBotWallets, dbCalls.from must be empty (assert via op output)
  o(ops, 'service.prepareGateLayer', 'prep_zero_db_injected_arbbot', { ...base, config: { enabled: true, factorCheck: { enabled: true } }, arbBotSpec: { mode: 'inject', list: [W_B] }, dbSpec: { fromThrow: 'DB_ACCESS: from() 被触碰' }, pullSpec: { mode: 'ok', rows: BP24_ROWS, anchorTickCount: 8 } });
  // no injection -> ctor preload calls DB (stub) and awaits; result has arbBot key
  o(ops, 'service.prepareGateLayer', 'prep_preload_absent_uses_stub_db', {
    ...base, config: { enabled: true }, tokenMeta: meta, arbBotSpec: { mode: 'absent' },
    dbSpec: { profiles: [
      { address: BP24_W(0), tags: ['arbitrager'] }, { address: BP24_W(2), tags: ['kol', 'wash_trader'] }, { address: BP24_W(4), tags: ['gmgn'] },
    ] },
    pullSpec: { mode: 'ok', rows: BP24_ROWS, anchorTickCount: 8 },
  });
  // factorMode flag, context signal ignored in prepare
  o(ops, 'service.prepareGateLayer', 'prep_factorMode_unified_context_ignored', { ...base, factorMode: true, config: { enabled: true }, context: { signalId: 'S1', experimentId: 'E1' }, pullSpec: { mode: 'ok', rows: BP24_ROWS, anchorTickCount: 8 } });
  return {
    domain: 'prepare_gate_layer', relFile: 'service_prepare_gate_layer.json', module: 'richer-analysis::buy_point::service',
    jsModule: ['src/market-analysis/BuyPointCheckService.js', 'src/market-analysis/buy-point-snapshot.js', 'src/market-analysis/cheat-snapshot.js'],
    description: 'prepareGateLayer 全路径：ok（canonical BP24 rows + cheatDerived ≡ buildSnapshotFromRows）/invalid_token/pullTicks_absent/ring_miss(null,null rows)/ring_partial(anchor 3 或 ?? rows.length)/insufficient_ticks/error(Invalid time value/pull throw)/anchorMs 透传与非法回 null/Q-BP-15 anchorTickCount undefined 越预门/meta 归一（quote 尾扫/createdAtMs 0 走 createdAt/creatorAddress）/waitIdle immediate·hang·false 与虚拟定时器 (#23)/注入 arbBotWallets 零 DB from()/未注入预载用 stub DB/context 不进 prepare；stats 逐键',
    extra: {
      timerInjection: {
        method: '测试作用域内临时替换 global.setTimeout 为确定性虚拟调度器（按虚拟时间排序，setImmediate 泵；回调微任务先于定时器），调用后还原；不改仓库 JS',
        cases: ['prep_waitIdle_immediate_virtual: waitIdle 立即 resolve → 微任务胜出', 'prep_waitIdle_hang_virtual: waitIdle 永挂 → 虚拟定时器 1ms 到点 → 超时分支继续拉数（结果同 ok）', 'prep_waitIdle_false_virtual: waitIdle 返回 false 仍 resolve 胜出', 'prep_settle_sleep_no_waitIdle_virtual: 无 waitIdle → 虚拟 sleep 1ms'],
        note: 'prepareGateLayer 分支只由谁先 resolve 决定，immediate/false 与 hang 在 pullCalls/stats/result 上应一致（settle 仅消耗等待）',
      },
      canonicalRows: 'BP24_ROWS（8 行；全部字段显式：block_time/block_number/log_index/trade_type/bnb_amount/token_amount/price_bnb/price_outlier/trader_address/sender_address/tx_hash/quote_token）',
    },
    fixtures: [
      fx('bp_prepare_gate_layer', 'prepareGateLayer 取数与失败语义', '_test_gate_layer B1/B2 / spec §3.5.2 / §6.2 #23', ops.slice(0, 19)),
      fx('bp_prepare_timer_arbbot', 'prepareGateLayer timer/meta/arbBot 预载', 'spec §3.5.2 / §6.2 #23/#26 / Q-BP-15', ops.slice(19)),
    ],
  };
}

function fileArbBotPreload() {
  const ops = [];
  const profiles = Array.from({ length: 1500 }, (_, i) => ({
    address: '0x' + String(i + 1).padStart(6, '0') + '0'.repeat(34),
    tags: i === 0 ? ['gmgn', 'arbitrager'] : (i === 1 ? ['sandwich_bot'] : (i === 1499 ? ['wash_trader'] : ['kol'])),
  }));
  o(ops, 'service.arbbotPreload', 'arbbot_preload_pages', { config: { enabled: true }, dbSpec: { profiles } });
  o(ops, 'service.arbbotPreload', 'arbbot_preload_empty_table', { config: { enabled: true }, dbSpec: { profiles: [] } });
  o(ops, 'service.arbbotPreload', 'arbbot_preload_error_empty_set', { config: { enabled: true }, dbSpec: { profiles: [{ address: W_B, tags: ['arbitrager'] }], profileError: 'profiles down' } });
  o(ops, 'service.arbbotPreload', 'arbbot_preload_inject_zero_db', { config: { enabled: true }, arbBotSpec: { mode: 'inject', list: [W_C] }, dbSpec: { fromThrow: 'DB_ACCESS: from() 被触碰' } });
  o(ops, 'service.arbbotPreload', 'arbbot_preload_tag_case_sensitive', { config: { enabled: true }, dbSpec: { profiles: [
    { address: W_B, tags: ['Arbitrager', 'SANDWICH_BOT'] }, { address: W_C, tags: ['wash_trader'] }, { address: W_D, tags: null },
  ] } });
  return {
    domain: 'arbbot_preload', relFile: 'service_arbbot_preload.json', module: 'richer-analysis::buy_point::service',
    jsModule: ['src/market-analysis/BuyPointCheckService.js'],
    description: 'arbBot 钱包集预载：1500 行分页 keyset（gt address / limit 1000 → 2 页）/ 空表 / 失败空集+warn / 注入 Set 零 DB / 标签大小写敏感（ARB_BOT_TAGS={arbitrager,sandwich_bot,wash_trader}）；ctor 预载与 _loadArbBotWallets 同 promise（sameRef）',
    fixtures: [fx('bp_arbbot_preload', 'arbBot 预载', 'spec §3.5.6 / §6.2 #26', ops)],
  };
}

function fileEvaluateFactorBp() {
  const ops = [];
  const meta = BP24_META;
  const tok = '0x' + 'cd'.repeat(20);
  const baseCfg = { enabled: true, minTicks: 2, factorCheck: { enabled: true } };
  const fromPull = (rows, extra = {}) => Object.assign({
    tokenAddress: tok, tokenMeta: meta, context: { signalId: 'S1', experimentId: 'E1' },
    pullSpec: { mode: 'ok', rows, anchorTickCount: rows.length, capped: false },
  }, extra);
  const run = (id, input, extra) => o(ops, 'service.evaluateFactorBp', id, input, extra);
  // full clear/hit writeRow false
  run('eval_full_clear_writeRow_false', { config: baseCfg, prebuiltFromPull: fromPull(BP24_ROWS), opts: { writeRow: false } });
  run('eval_full_hit_writeRow_false', { config: baseCfg, prebuiltFromPull: fromPull(STUFFING_ROWS), opts: { writeRow: false } });
  // writeRow true persist true success + context
  run('eval_full_clear_writeRow_true', { config: baseCfg, prebuiltFromPull: fromPull(BP24_ROWS), context: { signalId: 'S1', experimentId: 'E1' }, opts: { writeRow: true } });
  run('eval_full_hit_writeRow_true', { config: baseCfg, prebuiltFromPull: fromPull(STUFFING_ROWS), opts: { writeRow: true } });
  // writeFailed
  run('eval_full_writeFailed', { config: baseCfg, dbSpec: { insertError: 'stub insert fail' }, prebuiltFromPull: fromPull(BP24_ROWS), opts: { writeRow: true } });
  // B1: _writeRow digest buyBnb/sellBnb toFixed TypeError on non-numeric string bnb_amount (sync & defer)
  const strBnbPre = {
    token: tok, meta: { platform: 'flap' },
    pull: { anchorTickCount: 1, capped: false, watermark: null, quoteToken: null, rows: [{ trade_type: 'sell', bnb_amount: '0.1', price_bnb: 1e-9 }] },
    snapshot: { buyDerived: {} },
  };
  run('eval_writeRow_string_bnb_sync', { config: baseCfg, prebuilt: strBnbPre, opts: { writeRow: true } });
  run('eval_writeRow_string_bnb_defer', { config: baseCfg, prebuilt: strBnbPre, opts: { writeRow: true, deferWriteRow: true } });
  run('eval_writeRow_rows_not_iterable', {
    config: baseCfg,
    prebuilt: { token: tok, meta: { platform: 'flap' }, pull: { anchorTickCount: 1, capped: false, watermark: null, quoteToken: null, rows: null }, snapshot: { buyDerived: {} } },
    opts: { writeRow: true },
  });
  run('eval_writeRow_null_row', {
    config: baseCfg,
    prebuilt: { token: tok, meta: { platform: 'flap' }, pull: { anchorTickCount: 1, capped: false, watermark: null, quoteToken: null, rows: [null] }, snapshot: { buyDerived: {} } },
    opts: { writeRow: true },
  });
  // persist false
  run('eval_persist_false_writeRow_true', { config: Object.assign({}, baseCfg, { persist: false }), prebuiltFromPull: fromPull(BP24_ROWS), opts: { writeRow: true } });
  run('eval_persist_false_writeRow_false', { config: Object.assign({}, baseCfg, { persist: false }), prebuiltFromPull: fromPull(BP24_ROWS), opts: { writeRow: false } });
  // deferWriteRow
  run('eval_defer_writeRow_success', { config: baseCfg, prebuiltFromPull: fromPull(BP24_ROWS), opts: { writeRow: true, deferWriteRow: true } });
  run('eval_defer_writeRow_failed', { config: baseCfg, dbSpec: { insertError: 'defer insert fail' }, prebuiltFromPull: fromPull(BP24_ROWS), opts: { writeRow: true, deferWriteRow: true } });
  // mapper_error
  run('eval_mapper_error', { config: baseCfg, mapperError: { message: 'buyDerived boom' }, opts: { writeRow: true } });
  // chain_error
  run('eval_chain_error_meta_getter', { config: baseCfg, chainError: 'meta_getter', chainErrorMessage: 'chain boom', opts: { writeRow: true } });
  run('eval_chain_error_token_getter_quirk', { config: baseCfg, chainError: 'token_getter', chainErrorMessage: 'chain boom', opts: { writeRow: true } });
  run('eval_chain_error_prebuilt_null', { config: baseCfg, prebuiltNull: true, opts: { writeRow: true } });
  // stuffingOnly truth table
  const soBase = (eqW, extra = {}) => Object.assign({
    config: baseCfg,
    prebuilt: {
      token: tok, meta: { platform: 'flap' }, pull: { anchorTickCount: 8, capped: false, watermark: { block: 1007, log: 0, key: '1007:0' }, quoteToken: null, rows: BP24_ROWS },
      snapshot: { buyDerived: eqW === '__OMIT__' ? {} : { exactEqualBlockMaxWallets: eqW } },
    },
  }, extra);
  const soValues = [
    ['pos_inf', Infinity], ['neg_inf', -Infinity], ['nan', NaN], ['8', 8], ['7', 7], ['str8', '8'],
    ['null', null], ['undefined', undefined], ['omitted', '__OMIT__'], ['0', 0], ['7_9', 7.9], ['8_1', 8.1],
  ];
  for (const [tag, v] of soValues) run(`eval_stuffingOnly_${tag}`, soBase(v, { opts: { stuffingOnly: true } }));
  run('eval_stuffingOnly_writeRow_true_ignored', soBase(9, { opts: { stuffingOnly: true, writeRow: true } }));
  // explicit prebuilt full (no prepare) minimal snapshot & canonical rows for digest
  run('eval_full_prebuilt_direct_minimal', {
    config: baseCfg,
    prebuilt: {
      token: tok, meta: { platform: 'flap' }, pull: { anchorTickCount: 2, capped: false, watermark: null, quoteToken: null, rows: BP24_ROWS.slice(0, 2) },
      snapshot: { buyDerived: { exactEqualBlockMaxWallets: 0, tokenAgeSec: 10, spanSec: 5, currentVsAthPct: 0, chg5Pct: 1.2, chg10Pct: 2.3, chg30Pct: 3.4, swingHighCount: 0, swingLowCount: 0, swingLastDir: 0, secSinceSwingHigh: null, currentVsSwingHighPct: null, currentVsSwingLowPct: null, swingMaxAmplPct: null, mcapBnb: 1, mcapPeakBnb: 2, mcapFromPeakPct: 50, holdersNow: 2, holdersDelta60: 0 } },
    },
    context: { signalId: 'S-min', experimentId: 'E-min' }, opts: { writeRow: true },
  });
  // full path with configured minTicks insufficient via prebuiltFromPull?
  run('eval_full_pull_insufficient_minTicks', { config: { enabled: true, minTicks: 10, factorCheck: { enabled: true } }, prebuiltFromPull: fromPull(BP24_ROWS.slice(0, 3)), opts: { writeRow: false } });
  // provider config factorCheck disabled still evaluateFactorBp runs (service doesn't check)
  run('eval_full_factorCheck_disabled', { config: { enabled: true, minTicks: 2, factorCheck: { enabled: false } }, prebuiltFromPull: fromPull(BP24_ROWS), opts: { writeRow: false } });
  return {
    domain: 'evaluate_factor_bp', relFile: 'service_evaluate_factor_bp.json', module: 'richer-analysis::buy_point::service',
    jsModule: ['src/market-analysis/BuyPointCheckService.js', 'src/market-analysis/factor-responders.js', 'src/market-analysis/buy-point-result-mapper.js', 'src/market-analysis/buy-point-snapshot.js'],
    description: 'evaluateFactorBp 全路径（fixture #24 全 canonical 行）：full clear/hit（writeRow false/true、model=factor@BPF3、stats analyzed=1 factorAnswered=1、insert 1 行含 digest/answers_raw/jev_prompt null）、writeFailed（insert 返回 error → writeFailed=1/rowsWritten=0/errors=0）、persist=false + writeRow=true（零写 persistSkipped=0）、deferWriteRow 成功/失败（异步不阻断 + warn 文案）、mapper_error（getter 抛错 → fail/mapper_error, factorAnswered=1 errors=1 analyzed=0）、chain_error（token getter / prebuilt null）、stuffingOnly 真值表（±Infinity/NaN/8/7/字符串/null/undefined/omitted/0/7.9/8.1 + writeRow 忽略）、prebuilt 直给最小 digest、pull 不足（prebuilt 传 non-ok → evaluate destructure）',
    extra: {
      canonicalRows: 'BP24_ROWS（8 行，字段显式；STUFFING_ROWS=BP24_ROWS+8 行同块 2000 等额 0.05 买入 → exactEqualBlockMaxWallets=8）',
      persistSemantics: 'evaluateFactorBp guard = opts.writeRow===true && this._persist → persist=false 时完全不调用 _writeRow、stats.persistSkipped 保持 0（spec §2.5 / Q-BP-21）',
    },
    fixtures: [fx('bp_evaluate_factor_bp', 'evaluateFactorBp 路径与统计真值表', '_test_gate_layer B4 / spec §3.5.3 / §6.2 #24', ops)],
  };
}

function fileLegacyJsRef() {
  const ops = [];
  const meta = { symbol: 'TST', name: 'Test', createdAtMs: Date.parse(T0_BP24), totalSupply: 1e9, creatorAddress: W_B };
  const tok = '0x' + 'ef'.repeat(20);
  const baseCfg = {
    enabled: true, settleDelayMs: 0, timeoutMs: 5000, gate: { awaitMs: 5000 }, minTicks: 2,
    memSource: { auditShadow: false },
  };
  const pull = { mode: 'ok', rows: BP24_ROWS, anchorTickCount: 8, capped: false };
  const mk = (id, mode, input) => o(ops, 'legacy.gateBuyPoint', id, Object.assign({ mode, config: baseCfg, tokenAddress: tok, tokenMeta: meta, pullSpec: pull, tokenMetaFull: undefined }, input), { jsOnly: true, divergence: 'LEAD-Q10: legacy gateBuyPoint/_chain 仅 JS 参考，Rust 不实现' });
  mk('legacy_disabled_missing_segment', 'call', { config: { settleDelayMs: 0 }, tokenAddress: tok, tokenMeta: meta, pullSpec: pull });
  mk('legacy_disabled_explicit_false', 'call', { config: Object.assign({}, baseCfg, { enabled: false }), tokenAddress: tok, tokenMeta: meta, pullSpec: pull });
  mk('legacy_invalid_token', 'call', { tokenAddress: '', tokenMeta: meta, pullSpec: pull });
  mk('legacy_insufficient_ticks', 'call', { config: Object.assign({}, baseCfg, { minTicks: 20 }), pullSpec: { mode: 'ok', rows: BP24_ROWS.slice(0, 3), anchorTickCount: 3 } });
  mk('legacy_assessed_immediate', 'call', { tokenMeta: meta, pullSpec: pull, context: { signalId: 'S1', experimentId: 'E1' } });
  mk('legacy_llm_load_error', 'call', { tokenMeta: meta, pullSpec: pull, llmSpec: { mode: 'load_error', message: 'llm load boom' } });
  mk('legacy_jev_error', 'call', { tokenMeta: meta, pullSpec: pull, llmSpec: { mode: 'error', message: 'api down' } });
  mk('legacy_jev_timeout', 'call', { config: Object.assign({}, baseCfg, { timeoutMs: 5, gate: { awaitMs: 5000 } }), tokenMeta: meta, pullSpec: pull, llmSpec: { mode: 'never' } });
  mk('legacy_timeout_late', 'timeout_late', { config: Object.assign({}, baseCfg, { timeoutMs: 5000, gate: { awaitMs: 5 } }), tokenMeta: meta, pullSpec: pull, llmSpec: { mode: 'deferred' }, opts: { awaitMs: 5 } });
  mk('legacy_inflight_join', 'inflight_join', { tokenMeta: meta, pullSpec: pull, llmSpec: { mode: 'deferred' }, opts: { awaitMs: 5000 } });
  mk('legacy_factorMode_direct', 'call', { factorMode: true, tokenMeta: meta, pullSpec: pull });
  // prompt first-row once: two sequential calls
  ops.push({
    op: 'legacy.gateBuyPoint', expectId: 'legacy_prompt_first_row_once', jsOnly: true,
    divergence: 'LEAD-Q10: legacy gateBuyPoint/_chain 仅 JS 参考，Rust 不实现',
    input: { mode: 'call_twice', config: { ...baseCfg, minTicks: 2 }, tokenAddress: tok, tokenMeta: meta, pullSpec: pull },
  });
  return {
    domain: 'legacy_js_ref', relFile: 'service_legacy_js_ref.json', module: 'richer-analysis::buy_point::service::legacy_js_ref',
    jsModule: ['src/market-analysis/BuyPointCheckService.js'],
    description: 'fixture #25 删除/替换记录：旧 gateBuyPoint/_chain（含 factorMode 直接链、非 factorMode inflight join + awaitMs 竞速 + timeout/late 包、Jev timeout/error/mapper_error/llm_load/cooldown、jev_prompt 首行防线、persist=false、participantProfile 挂点）按 Lead 裁定 Rust 不实现——本文件全部 op.jsOnly=true 仅作 JS 现行参考（expect 仍由真实 JS 执行 + 虚拟定时器确定性录制）',
    extra: {
      fixture25Status: 'deleted-replaced',
      perSpec: 'spec §6.2 #25（service/legacy-chain）已删除：Lead 裁定旧 _chain/非 unified gateBuyPoint 不实现、不验收；v1 包键 fail-fast 归 richer-strategy module_registry',
      replacement: '本文件 service_legacy_js_ref.json 仅 JS 参考（全部 jsOnly）；Rust 统一门层只走 prepareGateLayer + evaluateFactorBp + evaluateFactorPreBuy(prebuilt)',
      timerMode: '全部 legacy op 使用虚拟定时器（setTimeout 按虚拟时间排序，微任务先于定时器）；awaitMs/late、jev_timeout 分支确定性',
      jsOnlyPolicy: 'jsOnlyExpectIds 对应 op 由 Rust typed harness 跳过；不阻塞 BP 验收',
    },
    fixtures: [
      fx('bp_legacy_js_ref', '旧门链 JS 参考（jsOnly）', 'spec §3.5.5 / §6.2 #25 / §8 Q10', ops),
    ],
  };
}

function fileGateLayerBp() {
  const ops = [];
  // activation/usage for all 29 policies
  o(ops, 'gateLayer.registryPolicies', 'gl_registry_policies');
  // special policies
  for (const [tag, policy] of [
    ['empty', {}], ['null', null], ['fp_skip', { factorCheckArms: 'skip' }], ['fp_cheatOnly', { factorCheckArms: 'cheatOnly' }],
    ['af_pass', { actFront: 'pass' }], ['cheat_skip', { cheatCheck: 'skip' }], ['bp_skip', { buyPoint: 'skip' }],
    ['all_pass', { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'skip' }],
    ['bp_stuffingOnly', { buyPoint: 'stuffingOnly' }], ['tpa_active', { tpaCheck: 'active' }],
    ['armed', { factorCheckArms: 'skip', factorCheckArmActivate: ['wash_wallet_cluster'] }],
    ['exempt_arr', { factorCheckArmExempt: ['a', 'b'] }], ['cheatRuleset_g23', { cheatCheck: 'g23' }],
  ]) {
    o(ops, 'gateLayer.resolveActivation', `gl_resolve_${tag}`, { policy });
  }
  const act0 = REQ_TMP_GL().resolveGateActivation(null);
  o(ops, 'gateLayer.usage', 'gl_usage_default', { activation: act0 });
  o(ops, 'gateLayer.usage', 'gl_usage_all_pass', { activation: REQ_TMP_GL().resolveGateActivation({ factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'skip' }) });
  o(ops, 'gateLayer.usage', 'gl_usage_armed', { activation: REQ_TMP_GL().resolveGateActivation({ factorCheckArms: 'skip', factorCheckArmActivate: ['wash_wallet_cluster'] }) });
  o(ops, 'gateLayer.usage', 'gl_usage_tpa', { activation: REQ_TMP_GL().resolveGateActivation({ tpaCheck: 'active' }) });
  // states (same as _test_gate_layer C simplified)
  const PREPS = {
    ok: { ok: true, token: '0xtok', snapshot: {}, pull: { anchorTickCount: 12, capped: false }, meta: {} },
    few: { ok: false, status: 'insufficient_ticks', anchorTickCount: 3 },
    partial: { ok: false, status: 'insufficient_history', reason: 'ring_partial', anchorTickCount: 12 },
    err: { ok: false, status: 'error', reason: 'boom' },
    absent: null,
  };
  const FP_PASS = { status: 'assessed', pass: true, reason: null, version: 'FP183', arms: [], gates: [{ category: 'organized', id: 'fam_holding', group: 'fp', source: 'gate', label: 'fam', value: 'x', line: 'l', hit: false, activated: true, blocked: false, code: null }], rawHits: [], observe: null };
  const FP_REJECT = { status: 'assessed', pass: false, reason: 'fam_holding_thin', version: 'FP183', arms: ['fam_holding_thin'], gates: [{ category: 'organized', id: 'fam_holding', group: 'fp', source: 'gate', label: 'fam', value: 'thin', line: 'l', hit: true, activated: true, blocked: true, code: 'fam_holding_thin' }], rawHits: ['fam_holding_thin'], observe: null };
  const FP_ERROR = { status: 'error', reason: 'x' };
  const AF = {
    reject_low: { status: 'assessed', act: 'low', sbw: 'none', wash: null, path: 'reject_low', version: 'AF3', model: 'factor@AF3', arm: 'near_dead', trace: { idlePct: 12 } },
    burst_exempt: { status: 'assessed', act: 'low', sbw: 'burst', wash: null, path: 'burst_exempt', version: 'AF3', model: 'factor@AF3', arm: 'burst', trace: {} },
    restart_exempt: { status: 'assessed', act: 'low', sbw: 'none', wash: null, path: 'restart_exempt', version: 'AF3', model: 'factor@AF3', arm: 'restart', trace: {} },
    high_skip: { status: 'assessed', act: 'high', sbw: 'none', wash: null, path: 'high_skip', version: 'AF3', model: 'factor@AF3', arm: 'near_alive', trace: {} },
    mid_full: { status: 'assessed', act: 'mid', sbw: 'none', wash: null, path: 'mid_full', version: 'AF3', model: 'factor@AF3', arm: 'near_alive', trace: { idlePct: 12 } },
    reject_ultra: { status: 'assessed', act: 'ultra', sbw: 'none', wash: null, path: 'reject_ultra', version: 'AF3', model: 'factor@AF3', arm: 'whole_window_ultra', trace: {} },
    reject_wash: { status: 'assessed', act: 'high', sbw: 'none', wash: 'strong', path: 'reject_wash', version: 'AF3', model: 'factor@AF3', arm: 'wash', trace: {} },
    insufficient: { status: 'insufficient_ticks', anchorTickCount: 3 },
    fail: { status: 'fail', reason: 'cooldown' },
    error: { status: 'error', reason: 'x' },
  };
  const CHEAT = {
    healthy: { status: 'analyzed', grade: 'healthy', reasons: [], levels: { stallBurstWave: null }, model: 'factor@CF1' },
    healthyBurst: { status: 'analyzed', grade: 'healthy', reasons: [], levels: { stallBurstWave: 1 }, model: 'factor@CF1' },
    unhealthy: { status: 'analyzed', grade: 'unhealthy', reasons: [{ code: 'E_act_low' }], levels: { stallBurstWave: null }, model: 'factor@CF1' },
    cheat: { status: 'analyzed', grade: 'cheat', reasons: [{ code: 'A_coordinated' }], levels: { stallBurstWave: null }, model: 'factor@CF1' },
    fail: { status: 'fail', reason: 'factor_error' },
  };
  const BP = {
    neutral: { status: 'assessed', assessment: { bucket: 'neutral', prob: null, rule: 'gates_passed' }, dimensions: { a: 1 }, anchors: { exactEqualBlockMaxWallets: 2 }, model: 'factor@BPF3', usage: null },
    good: { status: 'assessed', assessment: { bucket: 'good', prob: null, rule: 'gates_passed' }, dimensions: {}, anchors: { exactEqualBlockMaxWallets: 2 }, model: 'factor@BPF3', usage: null },
    poorStuffing: { status: 'assessed', assessment: { bucket: 'poor', prob: null, rule: 'stuffing_gate' }, dimensions: {}, anchors: { exactEqualBlockMaxWallets: 9 }, model: 'factor@BPF3', usage: null },
    poorOther: { status: 'assessed', assessment: { bucket: 'poor', prob: 0.9, rule: 'entry_gate' }, dimensions: {}, anchors: {}, model: 'factor@BPF3', usage: null },
    soClear: { status: 'assessed', assessment: { bucket: 'neutral', prob: null, rule: 'policy_stuffing_only' }, dimensions: null, anchors: null, model: null, usage: null, policy: 'stuffingOnly', stuffingEqWallets: 2 },
    soHit: { status: 'assessed', assessment: { bucket: 'poor', prob: null, rule: 'stuffing_gate' }, dimensions: null, anchors: null, model: null, usage: null, policy: 'stuffingOnly', stuffingEqWallets: 9 },
    insufficient: { status: 'insufficient_ticks', anchorTickCount: 3 },
    fail: { status: 'fail', reason: 'chain_error' },
    error: { status: 'error', reason: 'x' },
  };
  const decideCases = [
    ['default_pass', { activation: act0, prep: PREPS.ok, fp: FP_PASS, af: AF.mid_full, cheat: CHEAT.healthy, bp: BP.neutral }],
    ['fp_reject', { activation: act0, prep: PREPS.ok, fp: FP_REJECT, af: AF.mid_full, cheat: CHEAT.healthy, bp: BP.neutral }],
    ['af_reject_low', { activation: act0, prep: PREPS.ok, fp: FP_PASS, af: AF.reject_low, cheat: CHEAT.healthy, bp: BP.neutral }],
    ['af_reject_ultra', { activation: act0, prep: PREPS.ok, fp: FP_PASS, af: AF.reject_ultra, cheat: CHEAT.healthy, bp: BP.neutral }],
    ['af_reject_wash', { activation: act0, prep: PREPS.ok, fp: FP_PASS, af: AF.reject_wash, cheat: CHEAT.healthy, bp: BP.neutral }],
    ['cheat_unhealthy', { activation: act0, prep: PREPS.ok, fp: FP_PASS, af: AF.mid_full, cheat: CHEAT.unhealthy, bp: BP.neutral }],
    ['cheat_cheat', { activation: act0, prep: PREPS.ok, fp: FP_PASS, af: AF.mid_full, cheat: CHEAT.cheat, bp: BP.neutral }],
    ['cheat_fail_open', { activation: act0, prep: PREPS.ok, fp: FP_PASS, af: AF.mid_full, cheat: CHEAT.fail, bp: BP.neutral }],
    ['bp_poor_stuffing', { activation: act0, prep: PREPS.ok, fp: FP_PASS, af: AF.mid_full, cheat: CHEAT.healthy, bp: BP.poorStuffing }],
    ['bp_poor_other', { activation: act0, prep: PREPS.ok, fp: FP_PASS, af: AF.mid_full, cheat: CHEAT.healthy, bp: BP.poorOther }],
    ['bp_good_pass', { activation: act0, prep: PREPS.ok, fp: FP_PASS, af: AF.mid_full, cheat: CHEAT.healthy, bp: BP.good }],
    ['bp_stuffingOnly_clear', { activation: REQ_TMP_GL().resolveGateActivation({ buyPoint: 'stuffingOnly' }), prep: PREPS.ok, fp: FP_PASS, af: AF.mid_full, cheat: CHEAT.healthy, bp: BP.soClear }],
    ['bp_stuffingOnly_hit', { activation: REQ_TMP_GL().resolveGateActivation({ buyPoint: 'stuffingOnly' }), prep: PREPS.ok, fp: FP_PASS, af: AF.mid_full, cheat: CHEAT.healthy, bp: BP.soHit }],
    ['bp_skip', { activation: REQ_TMP_GL().resolveGateActivation({ buyPoint: 'skip' }), prep: PREPS.ok, fp: FP_PASS, af: AF.mid_full, cheat: CHEAT.healthy, bp: BP.neutral }],
    ['all_skip', { activation: REQ_TMP_GL().resolveGateActivation({ factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'skip' }), prep: PREPS.ok, fp: FP_PASS, af: AF.mid_full, cheat: CHEAT.healthy, bp: BP.neutral }],
    ['af_burst_exempt_skip_cheat', { activation: act0, prep: PREPS.ok, fp: FP_PASS, af: AF.burst_exempt, cheat: CHEAT.healthy, bp: BP.neutral }],
    ['af_restart_exempt', { activation: act0, prep: PREPS.ok, fp: FP_PASS, af: AF.restart_exempt, cheat: CHEAT.healthy, bp: BP.neutral }],
    ['af_high_skip', { activation: act0, prep: PREPS.ok, fp: FP_PASS, af: AF.high_skip, cheat: CHEAT.healthy, bp: BP.neutral }],
    ['cheat_healthy_burst', { activation: act0, prep: PREPS.ok, fp: FP_PASS, af: AF.mid_full, cheat: CHEAT.healthyBurst, bp: BP.neutral }],
    ['prep_partial', { activation: act0, prep: PREPS.partial, fp: null, af: null, cheat: CHEAT.healthy, bp: null }],
    ['prep_few', { activation: act0, prep: PREPS.few, fp: null, af: null, cheat: CHEAT.healthy, bp: null }],
    ['prep_err', { activation: act0, prep: PREPS.err, fp: null, af: null, cheat: CHEAT.healthy, bp: null }],
    ['prep_absent', { activation: act0, prep: PREPS.absent, fp: null, af: null, cheat: CHEAT.healthy, bp: null }],
    ['bp_fail', { activation: act0, prep: PREPS.ok, fp: FP_PASS, af: AF.mid_full, cheat: CHEAT.healthy, bp: BP.fail }],
    ['bp_error', { activation: act0, prep: PREPS.ok, fp: FP_PASS, af: AF.mid_full, cheat: CHEAT.healthy, bp: BP.error }],
    ['bp_missing', { activation: act0, prep: PREPS.ok, fp: FP_PASS, af: AF.mid_full, cheat: CHEAT.healthy, bp: null }],
    ['fp_error_fail_open', { activation: act0, prep: PREPS.ok, fp: FP_ERROR, af: AF.mid_full, cheat: CHEAT.healthy, bp: BP.neutral }],
    ['af_fail', { activation: act0, prep: PREPS.ok, fp: FP_PASS, af: AF.fail, cheat: CHEAT.healthy, bp: BP.neutral }],
    ['af_insufficient', { activation: act0, prep: PREPS.ok, fp: FP_PASS, af: AF.insufficient, cheat: CHEAT.healthy, bp: BP.neutral }],
    ['tpa_hit', { activation: REQ_TMP_GL().resolveGateActivation({ tpaCheck: 'active' }), prep: PREPS.ok, fp: FP_PASS, tpa: { status: 'assessed', hit: true, pass: false, code: 'low_score', score: 10, ratio: null }, af: AF.mid_full, cheat: CHEAT.healthy, bp: BP.neutral }],
    ['tpa_pass', { activation: REQ_TMP_GL().resolveGateActivation({ tpaCheck: 'active' }), prep: PREPS.ok, fp: FP_PASS, tpa: { status: 'assessed', hit: false, pass: true, code: 'ok' }, af: AF.mid_full, cheat: CHEAT.healthy, bp: BP.neutral }],
  ];
  for (const [tag, input] of decideCases) {
    o(ops, 'gateLayer.decide', `gl_decide_${tag}`, input);
  }
  // gate rows / summarize / section / stuffingEqWallets
  const dec = REQ_TMP_GL().decideGateLayer({ activation: act0, prep: PREPS.ok, fp: FP_PASS, af: AF.mid_full, cheat: CHEAT.healthy, bp: BP.neutral });
  const rows = dec.sections.factorCheck.gates;
  o(ops, 'gateLayer.rows', 'gl_rows_default', { fp: FP_PASS, activation: act0, tpa: null, af: AF.mid_full, cheat: CHEAT.healthy, bp: BP.neutral, prep: PREPS.ok });
  o(ops, 'gateLayer.summarize', 'gl_summarize_default', { rows });
  o(ops, 'gateLayer.section', 'gl_section_default', { activation: act0, prep: PREPS.ok, rows, primary: dec.primary, pass: dec.pass, pointTypeInfo: { type: 'normal', label: '正常', version: 'PT333', policy: {} } });
  o(ops, 'gateLayer.section', 'gl_section_partial', { activation: act0, prep: PREPS.partial, rows: [], primary: null, pass: false });
  o(ops, 'gateLayer.rows', 'gl_rows_prep_partial', { fp: null, activation: act0, tpa: null, af: null, cheat: CHEAT.healthy, bp: null, prep: PREPS.partial });
  o(ops, 'gateLayer.rows', 'gl_rows_prep_few', { fp: null, activation: act0, tpa: null, af: null, cheat: CHEAT.healthy, bp: null, prep: PREPS.few });
  o(ops, 'gateLayer.rows', 'gl_rows_prep_err', { fp: null, activation: act0, tpa: null, af: null, cheat: CHEAT.healthy, bp: null, prep: PREPS.err });
  o(ops, 'gateLayer.rows', 'gl_rows_stuffingOnly_clear', { fp: FP_PASS, activation: REQ_TMP_GL().resolveGateActivation({ buyPoint: 'stuffingOnly' }), tpa: null, af: AF.mid_full, cheat: CHEAT.healthy, bp: BP.soClear, prep: PREPS.ok });
  o(ops, 'gateLayer.rows', 'gl_rows_bp_skip', { fp: FP_PASS, activation: REQ_TMP_GL().resolveGateActivation({ buyPoint: 'skip' }), tpa: null, af: AF.mid_full, cheat: CHEAT.healthy, bp: BP.neutral, prep: PREPS.ok });
  o(ops, 'gateLayer.rows', 'gl_rows_af_pass', { fp: FP_PASS, activation: REQ_TMP_GL().resolveGateActivation({ actFront: 'pass' }), tpa: null, af: AF.mid_full, cheat: CHEAT.healthy, bp: BP.neutral, prep: PREPS.ok });
  o(ops, 'gateLayer.rows', 'gl_rows_cheat_skip', { fp: FP_PASS, activation: REQ_TMP_GL().resolveGateActivation({ cheatCheck: 'skip' }), tpa: null, af: AF.mid_full, cheat: CHEAT.healthy, bp: BP.neutral, prep: PREPS.ok });
  o(ops, 'gateLayer.rows', 'gl_rows_fp_skip', { fp: FP_PASS, activation: REQ_TMP_GL().resolveGateActivation({ factorCheckArms: 'skip' }), tpa: null, af: AF.mid_full, cheat: CHEAT.healthy, bp: BP.neutral, prep: PREPS.ok });
  o(ops, 'gateLayer.rows', 'gl_rows_tpa', { fp: FP_PASS, activation: REQ_TMP_GL().resolveGateActivation({ tpaCheck: 'active' }), tpa: { status: 'assessed', hit: false, pass: true, code: 'ok', score: 50 }, af: AF.mid_full, cheat: CHEAT.healthy, bp: BP.neutral, prep: PREPS.ok });
  for (const [tag, bp] of [
    ['null', null], ['stuffing_only_num', { stuffingEqWallets: 5 }], ['anchors_num', { anchors: { exactEqualBlockMaxWallets: 7 } }],
    ['dims_only', { anchors: {} }], ['anchors_str', { anchors: { exactEqualBlockMaxWallets: '8' } }], ['both_prefer_top', { stuffingEqWallets: 3, anchors: { exactEqualBlockMaxWallets: 9 } }],
  ]) o(ops, 'gateLayer.stuffingEqWallets', `gl_stuffing_eq_${tag}`, { bp });
  // plan cases
  const planCases = [
    ['full_reached', { activation: act0, prep: PREPS.ok, fp: FP_PASS, af: AF.mid_full, cheat: CHEAT.healthy }],
    ['fp_reject', { activation: act0, prep: PREPS.ok, fp: FP_REJECT, af: AF.mid_full, cheat: CHEAT.healthy }],
    ['stuffingOnly', { activation: REQ_TMP_GL().resolveGateActivation({ buyPoint: 'stuffingOnly' }), prep: PREPS.ok, fp: FP_PASS, af: AF.mid_full, cheat: CHEAT.healthy }],
    ['bp_skip', { activation: REQ_TMP_GL().resolveGateActivation({ buyPoint: 'skip' }), prep: PREPS.ok, fp: FP_PASS, af: AF.mid_full, cheat: CHEAT.healthy }],
    ['prep_partial', { activation: act0, prep: PREPS.partial, fp: null, af: null, cheat: CHEAT.healthy }],
    ['af_reject', { activation: act0, prep: PREPS.ok, fp: FP_PASS, af: AF.reject_low, cheat: CHEAT.healthy }],
    ['cheat_unhealthy', { activation: act0, prep: PREPS.ok, fp: FP_PASS, af: AF.mid_full, cheat: CHEAT.unhealthy }],
    ['burst_exempt', { activation: act0, prep: PREPS.ok, fp: FP_PASS, af: AF.burst_exempt, cheat: CHEAT.healthy }],
    ['tpa_hit', { activation: REQ_TMP_GL().resolveGateActivation({ tpaCheck: 'active' }), prep: PREPS.ok, fp: FP_PASS, tpa: { status: 'assessed', hit: true, pass: false }, af: AF.mid_full, cheat: CHEAT.healthy }],
    ['tpa_skip', { activation: act0, prep: PREPS.ok, fp: FP_PASS, tpa: { status: 'assessed', hit: true, pass: false }, af: AF.mid_full, cheat: CHEAT.healthy }],
  ];
  for (const [tag, input] of planCases) o(ops, 'gateLayer.bpPlan', `gl_plan_${tag}`, input);
  return {
    domain: 'gate_layer_bp', relFile: 'gate_layer_bp.json', module: 'richer-analysis::buy_point::gate_layer_seam',
    jsModule: ['src/trading-engine/core/gate-layer.js', 'src/market-analysis/point-type-router.js'],
    description: '门层 BP 侧接缝（归 factor-checks.md §4 权威；本文件锁 BP 契约）：buildGateLayerRows 按激活集裁剪（默认 3 行 af/cheat/bp、FP 门行复用、stuffingOnly/bp skip/af pass/cheat skip/fp skip/tpa 行）、stuffingGateRow 文案（锚值/hit/activated/blocked/code）、prep fail 三态文案与 hit/blocked=false + 决策 fail-closed、stuffingEqWallets 优先级、decideGateLayer 31 态（pass/primary/sections/writeBpRow/skipCheat/t189）、summarize/buildGateLayerSection、gateLayerBpPlan 10 态、29 注册表类型 policy 激活与用法、特殊 policy（skip/stuffingOnly/cheatOnly/armed/tpa/cheatOnly 等）',
    fixtures: [fx('bp_gate_layer', 'gate-layer BP 决策与门行', '_test_gate_layer B/C 段 / spec §3.7.4 / §6.2 #28', ops)],
  };
}

let _GL = null;
function REQ_TMP_GL() {
  if (!_GL) _GL = REQ('src/trading-engine/core/gate-layer.js');
  return _GL;
}

function fileRetainedJudges() {
  const ops = [];
  // use crashFormGate fixtures plus A11/A14 buyDerived
  const T0c = Date.parse('2026-11-25T10:00:00.000Z');
  const atc = (dt) => new Date(T0c + dt * 1000).toISOString();
  const wc = (n) => '0x' + String(n).padStart(4, '0') + 'aa'.repeat(18);
  const prow = (i, side, bnb, price, o2 = {}) => ({
    block_time: atc(i), block_number: o2.block ?? 1000 + Math.floor(i / 3), log_index: o2.li ?? i % 3,
    trade_type: side, trader_address: wc(o2.wallet ?? (i % 10)), sender_address: wc(o2.wallet ?? (i % 10)),
    bnb_amount: bnb, token_amount: 1e9 * bnb / price, price_bnb: price, price_outlier: false,
    tx_hash: '0xtx' + (o2.tx ?? i), quote_token: null,
  });
  const crashFormTicks = [
    ...[0, 2, 4, 6, 8, 10, 12].map((i, k) => prow(i, 'buy', 0.1, (1.0 + k * 0.0667) * 1e-8, { wallet: 300 + k })),
    ...[[14, 1.30], [16, 1.26], [18, 1.22], [20, 1.18], [21, 1.135], [22, 1.11], [23, 1.085], [24, 1.055], [25, 1.03], [26, 1.00]]
      .map(([i, p], k) => prow(i, 'sell', 0.08, p * 1e-8, { wallet: 400 + k })),
  ];
  const normalTicks = [
    ...[0.22, 0.08, 0.24, 0.09, 0.12, 0.1].map((bnb, k) => prow(k * 2, 'buy', bnb, (1.0 + k * 0.012) * 1e-8, { wallet: 200 + k })),
    ...[[20, 1.05], [30, 1.04], [40, 1.03]].map(([tt, p], k) => prow(tt, 'sell', 0.03, p * 1e-8, { wallet: 260 + k })),
  ];
  const mkPure = () => {
    const sellTimes = [16, 26, 36, 46, 56, 59];
    const t = [prow(0, 'buy', 0.3, 1.00e-8, { wallet: 301 })];
    for (let k = 1; k < 7; k++) t.push(prow(k * 2, 'buy', 0.1, (1.0 + k * 0.0667) * 1e-8, { wallet: 300 + k }));
    let p = 1.40;
    for (const tt of sellTimes) {
      const st = (tt === 56 ? 6 : (tt === 59 ? 4 : 5));
      p = p * (1 - st / 100);
      t.push(prow(tt, 'sell', 0.08, p * 1e-8, { wallet: 400 + tt }));
    }
    return t;
  };
  const metaJ = {};
  const bdCrash = SN.buildBuyPointSnapshot(crashFormTicks, metaJ, { famousRoster: null }).buyDerived;
  const bdNormal = SN.buildBuyPointSnapshot(normalTicks, metaJ, { famousRoster: null }).buyDerived;
  const bdPure = SN.buildBuyPointSnapshot(mkPure(), metaJ, { famousRoster: null }).buyDerived;
  o(ops, 'judges.crashForm', 'judge_crash_form_positive', { bd: bdCrash });
  o(ops, 'judges.crashForm', 'judge_crash_form_normal', { bd: bdNormal });
  o(ops, 'judges.crashForm', 'judge_crash_form_pure', { bd: bdPure });
  o(ops, 'judges.crashForm', 'judge_crash_form_null', { bd: null });
  o(ops, 'judges.crashForm', 'judge_crash_form_missing_anchors', { bd: { chg5Pct: 1 } });
  // synthetic truth-table branches
  const mkCF = (o2) => Object.assign({ chg5Pct: -5, chg30Pct: -10, currentVsAthPct: -30, nearMaxDn5Pct: -20, curVsMinGapPct: 1, recentDip5Pct: -5, activity: { nearTail10BuyN: 0, nearTail10SellBnb: 1 } }, o2);
  o(ops, 'judges.crashForm', 'judge_crash_form_no_hint', { bd: mkCF({ currentVsAthPct: -5, chg30Pct: -5, nearMaxDn5Pct: -5, curVsMinGapPct: 50 }) });
  o(ops, 'judges.crashForm', 'judge_crash_form_rebounding', { bd: mkCF({ chg5Pct: 2 }) });
  o(ops, 'judges.crashForm', 'judge_crash_form_turnover_present', { bd: mkCF({ activity: { nearTail10BuyN: 1, nearTail10SellBnb: 1 } }) });
  o(ops, 'judges.crashForm', 'judge_crash_form_no_sell', { bd: mkCF({ activity: { nearTail10BuyN: 0, nearTail10SellBnb: 0 } }) });
  // malicious dump from A11/A14 + synthetic
  const rowsDump = [
    row(10, 'BUY', W_B, 0.3, 1.0 * E9, 3e8, { block: 4000 }),
    row(20, 'BUY', CREATOR, 0.1, 1.0 * E9, 1e8, { block: 4001, li: 0 }),
    row(21, 'SELL', W_C, 0.5, 0.89 * E9, 5.6e8, { block: 4001, li: 1 }),
    row(30, 'SELL', W_D, 0.5, 0.8 * E9, 6.25e8, { block: 4002 }),
    row(40, 'BUY', W_E, 0.3, 0.81 * E9, 3.7e8, { block: 4003 }),
    row(55, 'BUY', W_F, 0.2, 0.805 * E9, 2.5e8, { block: 4004 }),
    row(60, 'BUY', W_G, 0.1, 0.8 * E9, 1.25e8, { block: 4005 }),
  ];
  const bdDump = SN.buildBuyPointSnapshot(rowsDump, metaA, { famousRoster: null }).buyDerived;
  const W_FX = '0x' + '9e'.repeat(20), W_AB = '0x' + 'e6'.repeat(20), W_CD = '0x' + 'e2'.repeat(20);
  const rowsCase = [
    row(0, 'BUY', CREATOR, 0.9988, 6.57 * E9, 1.52e8, { block: 9100 }),
    row(8, 'BUY', W_B, 0.1101, 9.39 * E9, 1.17e7, { block: 9101, li: 0 }),
    row(8, 'SELL', W_C, 0.3459, 8.50 * E9, 4.07e7, { block: 9101, li: 1 }),
    row(8, 'SELL', W_D, 0.3179, 8.40 * E9, 3.78e7, { block: 9101, li: 2 }),
    row(8, 'SELL', W_E, 0.2936, 8.00 * E9, 3.67e7, { block: 9101, li: 3 }),
    row(8, 'SELL', W_F, 0.3853, 7.50 * E9, 5.14e7, { block: 9101, li: 4 }),
    row(9, 'BUY', W_G, 0.0197, 8.17 * E9, 2.4e6, { block: 9102 }),
    row(10, 'BUY', W_H, 0.0099, 8.19 * E9, 1.2e6, { block: 9103 }),
    row(11, 'BUY', W_B, 0.0066, 8.20 * E9, 8e5, { block: 9104 }),
    row(12, 'BUY', W_FX, 0.3191, 6.198 * E9, 5.15e7, { block: 9105, li: 0 }),
    row(12, 'SELL', W_FX, 0.3096, 5.554 * E9, 5.57e7, { block: 9105, li: 1 }),
    row(16, 'BUY', W_AB, 0.0982, 5.29 * E9, 1.86e7, { block: 9106 }),
    row(17, 'BUY', W_CD, 0.0099, 5.31 * E9, 1.9e6, { block: 9107 }),
  ];
  const bdCase = SN.buildBuyPointSnapshot(rowsCase, metaA, { famousRoster: null }).buyDerived;
  o(ops, 'judges.maliciousDump', 'judge_malicious_A11_dump', { bd: bdDump });
  o(ops, 'judges.maliciousDump', 'judge_malicious_A14_bp85', { bd: bdCase });
  o(ops, 'judges.maliciousDump', 'judge_malicious_null', { bd: null });
  o(ops, 'judges.maliciousDump', 'judge_malicious_no_dump', { bd: { totalVolumeBnb: 5 } });
  // synthetic branches: exempt / anchor follow / whale / legs_whale
  const singleLegs = { sellBnb: 0.6, dropPct: -12, sellers: 5, topSellerPct: 50, followBuyRatio: 0.2, followBuyBnb: 0.12, secToAnchor: 20 };
  o(ops, 'judges.maliciousDump', 'judge_malicious_single_legs', { bd: { dumpBlock: singleLegs, totalVolumeBnb: 5 } });
  o(ops, 'judges.maliciousDump', 'judge_malicious_single_whale', { bd: { dumpBlock: { sellBnb: 1.0, dropPct: -5, sellers: 1, topSellerPct: 90, followBuyRatio: 0.1, secToAnchor: 20 }, totalVolumeBnb: 5 } });
  o(ops, 'judges.maliciousDump', 'judge_malicious_legs_whale', { bd: { dumpBlock: { sellBnb: 1.0, dropPct: -12, sellers: 3, topSellerPct: 90, followBuyRatio: 0.1, secToAnchor: 20 }, totalVolumeBnb: 5 } });
  o(ops, 'judges.maliciousDump', 'judge_malicious_anchor_follow', { bd: { dumpBlock: { sellBnb: 0.6, dropPct: -12, sellers: 5, topSellerPct: 50, followBuyRatio: null, followBuyBnb: 0.1, secToAnchor: 5 }, totalVolumeBnb: 5 } });
  o(ops, 'judges.maliciousDump', 'judge_malicious_exempt_tv20', { bd: { dumpBlock: singleLegs, totalVolumeBnb: 20 } });
  o(ops, 'judges.maliciousDump', 'judge_malicious_exempt_blocked_anchor', { bd: { dumpBlock: { ...singleLegs, followBuyRatio: null, followBuyBnb: 0.1, secToAnchor: 5 }, totalVolumeBnb: 50 } });
  o(ops, 'judges.maliciousDump', 'judge_malicious_pair', { bd: { dumpBlock: { ...singleLegs, sellBnb: 0.4 }, dump2Block: { ...singleLegs, sellBnb: 0.7, followBuyRatio: 0.3 }, totalVolumeBnb: 5 } });
  o(ops, 'judges.maliciousDump', 'judge_malicious_single_ratio_null_not_anchor', { bd: { dumpBlock: { ...singleLegs, followBuyRatio: null, secToAnchor: 30 }, totalVolumeBnb: 5 } });
  // crash numeric branches
  o(ops, 'judges.crashNumeric', 'judge_crash_numeric_null', { bd: null });
  const mkCN = (o2) => Object.assign({ chg5Pct: -5, chg10Pct: -5, secSinceSwingHigh: 100, currentVsSwingHighPct: -5, swingRiseSec: 100, swingRisePct: 30, recentDip5Pct: -5, recentDip5SecAgo: 100, recentDip5UnrecoveredPct: -5, activity: { nearTail10BuyN: 0, nearTail10BuyBnb: 0, nearTail10SellBnb: 0, nearTail5BuyN: 0 }, win: { 120: { buyBnb: 1, maxBuyBnb: 0.5, sellBnb: 0.5 } } }, o2);
  o(ops, 'judges.crashNumeric', 'judge_crash_numeric_rebound_kit', { bd: mkCN({ chg5Pct: 2, recentDip5UnrecoveredPct: -5 }) });
  o(ops, 'judges.crashNumeric', 'judge_crash_numeric_momentum', { bd: mkCN({ chg5Pct: -12, chg10Pct: -12.5 }) });
  o(ops, 'judges.crashNumeric', 'judge_crash_numeric_swing', { bd: mkCN({ secSinceSwingHigh: 30, currentVsSwingHighPct: -30, chg5Pct: -1, chg10Pct: -1 }) });
  o(ops, 'judges.crashNumeric', 'judge_crash_numeric_wave_aftermath', { bd: mkCN({ recentDip5Pct: -20, recentDip5SecAgo: 10, recentDip5UnrecoveredPct: -25, chg5Pct: -1, chg10Pct: -1 }) });
  o(ops, 'judges.crashNumeric', 'judge_crash_numeric_arm_b_buyforce', { bd: mkCN({ swingRiseSec: 0, chg5Pct: -2, chg10Pct: -2, recentDip5Pct: -22, recentDip5SecAgo: 10, recentDip5UnrecoveredPct: -25, activity: { nearTail10BuyN: 3, nearTail10BuyBnb: 0.15, nearTail10SellBnb: 0.2, nearTail5BuyN: 1 } }) });
  o(ops, 'judges.crashNumeric', 'judge_crash_numeric_arm_b', { bd: mkCN({ swingRiseSec: 0, chg5Pct: -2, chg10Pct: -2, recentDip5Pct: -22, recentDip5SecAgo: 10, recentDip5UnrecoveredPct: -25 }) });
  o(ops, 'judges.crashNumeric', 'judge_crash_numeric_arm_b_pass', { bd: mkCN({ swingRiseSec: 0, chg5Pct: -2, chg10Pct: -2, recentDip5Pct: -22, recentDip5SecAgo: 10, recentDip5UnrecoveredPct: -10 }) });
  o(ops, 'judges.crashNumeric', 'judge_crash_numeric_arm_a_tail', { bd: mkCN({ swingRiseSec: 0, chg5Pct: -2, chg10Pct: -2, recentDip5Pct: -5, activity: { nearTail10BuyN: 0, nearTail10BuyBnb: 0, nearTail10SellBnb: 0.5, nearTail5BuyN: 0 }, win: { 120: { buyBnb: 0.05, maxBuyBnb: 0.02, sellBnb: 0.5 } } }) });
  o(ops, 'judges.crashNumeric', 'judge_crash_numeric_arm_a_near', { bd: mkCN({ swingRiseSec: 0, chg5Pct: -2, chg10Pct: -2, recentDip5Pct: -5, activity: { nearTail10BuyN: 0, nearTail10BuyBnb: 0, nearTail10SellBnb: 0, nearTail5BuyN: 1 }, win: { 120: { buyBnb: 0.05, maxBuyBnb: 0.05, sellBnb: 0.5 } } }) });
  o(ops, 'judges.crashNumeric', 'judge_crash_numeric_pass', { bd: mkCN({ swingRiseSec: 0, chg5Pct: -2, chg10Pct: -2, recentDip5Pct: -5, win: { 120: { buyBnb: 1, maxBuyBnb: 0.5, sellBnb: 0.5 } } }) });
  o(ops, 'judges.crashNumeric', 'judge_crash_numeric_from_snapshot_crashform', { bd: bdCrash });
  o(ops, 'judges.crashNumeric', 'judge_crash_numeric_from_snapshot_normal', { bd: bdNormal });
  o(ops, 'judges.crashNumeric', 'judge_crash_numeric_from_snapshot_pure', { bd: bdPure });
  return {
    domain: 'retained_judges', relFile: 'retained_judges.json', module: 'richer-analysis::factor_pre_buy::retained_judges',
    jsModule: ['src/market-analysis/factor-pre-buy-check.js', 'src/market-analysis/buy-point-snapshot.js'],
    description: 'BP 相关保留纯函数判据（归 factor-checks.md retained_judges，不在 BP/FP 现行门链）：judgeCrashForm（真值表/提示臂/放行分支/锚缺席）、judgeMaliciousDump（A11/A14 快照 + legs/whale/legs_whale/anchor/豁免 tv≥20/obsBlocked/单条 ratio null 不立/pair）、judgeCrashNumeric（rebound_kit/momentum/swing/wave_aftermath/arm_b buyforce/arm_b/arm_b pass/arm_a tail/arm_a near/pass + 快照输入）',
    fixtures: [fx('bp_retained_judges', 'malicious_dump/crash_numeric/crash_form 纯函数', '_test_crash_form_gate A / spec §3.7.6 / §8 Q3', ops)],
  };
}

function fileManualAnchors() {
  const ops = [];
  o(ops, 'manualAnchors.ref', 'manual_anchors_ref_readonly');
  return {
    domain: 'manual_anchors', relFile: 'manual_anchors_ref.json', module: 'richer-analysis::buy_point::manual_anchors_ref',
    jsModule: [],
    description: 'manual-anchors.json 只读参考（不重建 rows；大 fixture 依 spec §6.2 在 182 导出）：bytes/sha256/87 锚/kind 分布 tick10 ladder16 set38 signal22 trade1/expect.bucket neutral28 poor55 good3 null1/model 79 锚/questionVersion 分布（跨 BP12–BP69，不得按 BP69 过滤）/3 条 entryShape 锚 BPA-085/086/087/边界锚 BPA-007(seqNo:null)/045(#mark)/073(locator 26 vs set 13)/079(locator 102 vs set 28)',
    extra: {
      reconstructionRules: {
        signal: '优先 locator.anchorTickCount ?? setPoint.anchorTickCount；覆盖：BPA-073 locator 26（set BP-S064=13）、BPA-079 locator 102（set BP-S054=28）以 locator 为准；BPA-045 为 mark 锚 → marks 首条 tickNo=3（at 2026-11-05T08:16:17.01+00:00, legId buy_5_6）',
        set: '38/38 set 均有 anchorTickCount；locator 均无 → fallback 取 set point.anchorTickCount',
        tick: '优先 locator.seqNo；BPA-007 seqNo:null → 按 blockNumber 131763639 + logIndex 15 匹配，anchorTickCount=含匹配行的 1-based 序号',
        ladder: 'locator.set + pointId（或 ladder.rowIndexOfToken）取 set point；按 triggeredAt/rowBlockTime 截断',
        trade: '1 锚 BPA-xxx；按 trades/set 指针取成交时刻与 token ticks 截窗（见 scripts/buy-point/run.mjs）',
        expect: 'expect.bucket 为人工裁定（含 good 历史桶），不作 mapper 输出 oracle；BPF3 不产 good；固定表 output agreement 为一致性报告非 pass/fail',
      },
      largeFixtureNote: 'sets/*-ticks 与 manual-anchors 逐锚重建 rows 需 182 / DB 导出的 per-anchor rows JSON；本文件仅只读元数据参考登记（spec §6.2）',
    },
    fixtures: [fx('bp_manual_anchors_ref', 'manual-anchors 口径参考（只读）', 'spec §6.2 / QA B2', ops)],
  };
}

// ══════════════════════════════════════════════════════════════════════
// 文件物化 / 自检 / CLI
// ══════════════════════════════════════════════════════════════════════

function buildAllDefs() {
  const defs = [
    fileExports(), filePrimitives(), fileRowsA(), fileEmpty(), fileWindowsEdges(),
    fileStuffingDump(), filePhaseFlow(), fileLaunch(), fileFamous(), fileBurstSquadDefer(),
    fileDtNan(), fileFuzz(), fileMapperGates(), fileMapperProjection(), fileParticipantProfile(),
    filePrepare(), fileArbBotPreload(), fileEvaluateFactorBp(), fileLegacyJsRef(),
    fileGateLayerBp(), fileRetainedJudges(), fileManualAnchors(), fileSnapshotStrings(),
    fileEvaluateFactorPreBuy(),
  ];
  // fileFuzz carries extra fixture
  for (const d of defs) {
    if (d._extraFixtures) {
      d.fixtures = d.fixtures.concat(d._extraFixtures);
      delete d._extraFixtures;
    }
  }
  return defs;
}

async function runOp(opDef) {
  try {
    const got = await H.executeOp(opDef.op, opDef.input);
    const enc = encode(got);
    validateEncoded(enc, `${opDef.expectId}`);
    return enc;
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    const enc = encode(err);
    validateEncoded(enc, `${opDef.expectId}`);
    return enc;
  }
}

async function materializeFile(def) {
  const expectByFile = {};
  const expectIds = [];
  const jsOnlyExpectIds = [];
  const fixturesOut = [];
  for (const f of def.fixtures) {
    const expect = {};
    const opsOut = [];
    for (const opDef of f.ops) {
      if (expectIds.includes(opDef.expectId)) throw new Error(`${def.relFile}: 重复 expectId ${opDef.expectId}`);
      const firstRun = await runOp({ op: opDef.op, expectId: opDef.expectId, input: opDef.input });
      expect[opDef.expectId] = firstRun;
      expectByFile[opDef.expectId] = firstRun;
      expectIds.push(opDef.expectId);
      const encOp = { op: opDef.op, expectId: opDef.expectId };
      if (Object.prototype.hasOwnProperty.call(opDef, 'input')) encOp.input = encode(opDef.input);
      if (opDef.jsOnly === true) encOp.jsOnly = true;
      if (opDef.divergence) encOp.divergence = opDef.divergence;
      if (opDef.description) encOp.description = opDef.description;
      validateEncoded(encOp, `${opDef.expectId}.op`);
      // 确定性重放：从编码 ops 解码再执行 → 与首次 expected 逐键相等
      const replayInput = Object.prototype.hasOwnProperty.call(encOp, 'input') ? decode(encOp.input) : undefined;
      const reEnc = await runOp({ op: opDef.op, expectId: opDef.expectId, input: replayInput });
      const a = JSON.stringify(H.canonical(reEnc));
      const b = JSON.stringify(H.canonical(firstRun));
      assert.strictEqual(a, b, `${def.relFile}:${opDef.expectId} 编码往返重放不一致`);
      if (opDef.jsOnly === true) jsOnlyExpectIds.push(opDef.expectId);
      opsOut.push(encOp);
    }
    assert.deepStrictEqual(Object.keys(expect), f.ops.map((x) => x.expectId), `${def.relFile}:${f.id} expect 键序不一致`);
    fixturesOut.push({
      id: f.id,
      description: f.description,
      sourceTest: f.sourceTest || null,
      notes: f.notes || null,
      ops: opsOut,
      expect,
    });
  }
  const doc = {
    schemaVersion: 1,
    fixtureId: def.domain,
    file: def.relFile,
    module: def.module,
    jsModule: def.jsModule,
    baselineCommit: BASELINE_COMMIT,
    spec: SPEC_REL,
    specSha256: SPEC_SHA256,
    nodeVersion: NODE_VERSION,
    generatedBy: GENERATED_BY,
    sourceSha256: SOURCE_SHA256,
    encoding: {
      codec: 'scripts/rust-parity/core-fixture-codec.cjs',
      conventions: 'NaN/±Infinity/-0→$jsNumber; undefined→$jsUndefined; Set→$jsSet; Map→$jsMap; Error→$jsThrow; 缺失键≠null（域内对象缺键即不出现）',
    },
    description: def.description,
    ...(def.extra || {}),
    expectIds,
    ...(jsOnlyExpectIds.length ? { jsOnlyExpectIds } : {}),
    fixtures: fixturesOut,
  };
  if (!doc.jsOnlyExpectIds) doc.jsOnlyExpectIds = [];
  return doc;
}

function leakCheck(text) {
  const bad = [];
  for (const n of [ROOT, ROOT.replace(/\\/g, '/'), '/Users/', 'file://']) {
    if (n && text.includes(n)) bad.push(n);
  }
  if (/\/private\/var\/|\/tmp\//.test(text)) bad.push('tmp-path');
  return bad;
}


function fileSnapshotStrings() {
  // B1: non-numeric string bnb_amount / price_bnb / token_amount JS TypeError & output fidelity.
  const cases = [];
  const mkCase = (id, rows, meta, options) => cases.push({ id, rows, meta, options });
  const baseRow = (over = {}) => Object.assign({
    block_time: at(10), block_number: 1000, log_index: 0, tx_hash: '0xs0',
    trade_type: 'sell', bnb_amount: 0.1, token_amount: 1, price_bnb: 1e-9,
    price_outlier: false, trader_address: W_B, sender_address: W_B, quote_token: null,
  }, over);
  // QA minimal counterexamples
  mkCase('str_single_sell_bnb', [baseRow({ bnb_amount: '0.1' })], {}, optsNull());
  mkCase('str_single_buy_bnb', [baseRow({ trade_type: 'buy', bnb_amount: '0.1' })], {}, optsNull());
  mkCase('str_single_sell_price', [baseRow({ price_bnb: '1e-9' })], {}, optsNull());
  mkCase('str_single_buy_price', [baseRow({ trade_type: 'buy', price_bnb: '1e-9' })], {}, optsNull());
  mkCase('str_single_buy_price_fm', [baseRow({ trade_type: 'buy', price_bnb: '1e-9' })], { platform: 'fourmeme', totalSupply: 1e9 }, optsNull());
  mkCase('str_single_buy_tok', [baseRow({ trade_type: 'buy', token_amount: '1e6' })], {}, optsNull());
  mkCase('str_single_sell_tok', [baseRow({ trade_type: 'sell', token_amount: '1e6' })], { platform: 'fourmeme', totalSupply: 1e9 }, optsNull());
  mkCase('str_zero_bnb_sell', [baseRow({ bnb_amount: '0' })], {}, optsNull());
  mkCase('str_empty_bnb_buy', [baseRow({ trade_type: 'buy', bnb_amount: '' })], {}, optsNull());
  mkCase('str_bad_bnb_buy', [baseRow({ trade_type: 'buy', bnb_amount: 'abc' })], {}, optsNull());
  mkCase('str_bad_price_buy', [baseRow({ trade_type: 'buy', price_bnb: 'abc' })], {}, optsNull());
  mkCase('str_price_zero_num', [baseRow({ trade_type: 'buy', price_bnb: '0' })], {}, optsNull());
  mkCase('str_bnb_bool', [baseRow({ trade_type: 'buy', bnb_amount: true })], {}, optsNull());
  mkCase('str_dt_null_bnb_string', [baseRow({ block_time: 'bad', bnb_amount: '0.1' })], {}, optsNull());
  mkCase('str_dt_null_bnb_string_buy', [baseRow({ block_time: 'bad', trade_type: 'buy', bnb_amount: '0.1' })], {}, optsNull());
  // Hand shapes to hit deeper toFixed sites (famous roster injected lower; arbBot injected)
  const famMeta = { platform: 'fourmeme', totalSupply: 1e9, createdAt: at(0) };
  const famOpts = { famousRoster: { injected: [W_B.toLowerCase(), W_C.toLowerCase()] } };
  mkCase('str_two_buys_famous', [
    baseRow({ trade_type: 'buy', bnb_amount: '0.5', block_number: 1, block_time: at(5), sender_address: W_B, trader_address: W_B, tx_hash: '0xa' }),
    baseRow({ trade_type: 'buy', bnb_amount: 0.3, block_number: 2, block_time: at(20), sender_address: W_C, trader_address: W_C, tx_hash: '0xb' }),
  ], famMeta, famOpts);
  mkCase('str_span_nearseg', [
    baseRow({ trade_type: 'buy', bnb_amount: '0.5', block_number: 1, block_time: at(0), sender_address: W_B, trader_address: W_B, tx_hash: '0xa' }),
    baseRow({ trade_type: 'buy', bnb_amount: 0.3, block_number: 2, block_time: at(40), sender_address: W_C, trader_address: W_C, tx_hash: '0xb' }),
    baseRow({ trade_type: 'sell', bnb_amount: 0.1, block_number: 3, block_time: at(80), sender_address: W_B, trader_address: W_B, tx_hash: '0xc' }),
  ], famMeta, optsNull());
  mkCase('str_burst_wave', [
    baseRow({ trade_type: 'buy', bnb_amount: '0.5', block_number: 1, block_time: at(0), sender_address: W_B, trader_address: W_B, tx_hash: '0xa' }),
    baseRow({ trade_type: 'buy', bnb_amount: 0.3, block_number: 2, block_time: at(40), sender_address: W_C, trader_address: W_C, tx_hash: '0xb' }),
    baseRow({ trade_type: 'sell', bnb_amount: 0.1, block_number: 3, block_time: at(80), sender_address: W_B, trader_address: W_B, tx_hash: '0xc' }),
    baseRow({ trade_type: 'sell', bnb_amount: 0.05, block_number: 4, block_time: at(95), sender_address: W_C, trader_address: W_C, tx_hash: '0xd' }),
  ], famMeta, optsNull());
  mkCase('str_phase_split', [
    baseRow({ trade_type: 'buy', bnb_amount: '0.2', block_number: 1, block_time: at(5), sender_address: W_B, trader_address: W_B, tx_hash: '0xa' }),
    baseRow({ trade_type: 'buy', bnb_amount: 0.3, block_number: 2, block_time: at(10), sender_address: W_C, trader_address: W_C, tx_hash: '0xb' }),
    baseRow({ trade_type: 'sell', bnb_amount: 0.1, block_number: 3, block_time: at(15), sender_address: W_D, trader_address: W_D, tx_hash: '0xc' }),
    baseRow({ trade_type: 'buy', bnb_amount: 0.05, block_number: 4, block_time: at(20), sender_address: W_E, trader_address: W_E, tx_hash: '0xd' }),
  ], {}, optsNull());
  mkCase('str_dump_follow', [
    baseRow({ trade_type: 'buy', bnb_amount: 0.5, price_bnb: 2e-9, block_number: 1, block_time: at(5), sender_address: W_B, trader_address: W_B, tx_hash: '0xa' }),
    baseRow({ trade_type: 'sell', bnb_amount: 0.4, price_bnb: 1.5e-9, block_number: 2, log_index: 0, block_time: at(10), sender_address: W_C, trader_address: W_C, tx_hash: '0xb' }),
    baseRow({ trade_type: 'sell', bnb_amount: 0.2, price_bnb: 1.2e-9, block_number: 2, log_index: 1, block_time: at(11), sender_address: W_D, trader_address: W_D, tx_hash: '0xc' }),
    baseRow({ trade_type: 'buy', bnb_amount: '0.3', price_bnb: 1.25e-9, block_number: 3, log_time: at(15), block_time: at(15), sender_address: W_E, trader_address: W_E, tx_hash: '0xd' }),
    baseRow({ trade_type: 'sell', bnb_amount: 0.1, price_bnb: 1.1e-9, block_number: 4, block_time: at(30), sender_address: W_B, trader_address: W_B, tx_hash: '0xe' }),
  ], {}, optsNull());
  mkCase('str_exact_equal', [
    baseRow({ trade_type: 'buy', bnb_amount: '0.1', block_number: 1, block_time: at(5), sender_address: W_B, trader_address: W_B, tx_hash: '0xa' }),
    baseRow({ trade_type: 'buy', bnb_amount: '0.1', block_number: 1, log_index: 1, block_time: at(5), sender_address: W_C, trader_address: W_C, tx_hash: '0xb' }),
    baseRow({ trade_type: 'buy', bnb_amount: 0.1, block_number: 1, log_index: 2, block_time: at(5), sender_address: W_D, trader_address: W_D, tx_hash: '0xc' }),
  ], {}, optsNull());
  mkCase('str_fam_traces', [
    baseRow({ trade_type: 'buy', bnb_amount: '0.5', block_number: 1, block_time: at(5), sender_address: W_B, trader_address: W_B, tx_hash: '0xa' }),
    baseRow({ trade_type: 'sell', bnb_amount: '0.2', block_number: 2, block_time: at(15), sender_address: W_B, trader_address: W_B, tx_hash: '0xb' }),
    baseRow({ trade_type: 'buy', bnb_amount: '0.3', block_number: 3, block_time: at(25), sender_address: W_C, trader_address: W_C, tx_hash: '0xc' }),
    baseRow({ trade_type: 'buy', bnb_amount: 0.1, block_number: 4, block_time: at(30), sender_address: W_D, trader_address: W_D, tx_hash: '0xd' }),
  ], famMeta, famOpts);
  mkCase('str_launch_squad', [
    baseRow({ trade_type: 'buy', bnb_amount: '0.5', block_number: 1, block_time: at(5), sender_address: W_B, trader_address: W_B, tx_hash: '0xa' }),
    baseRow({ trade_type: 'buy', bnb_amount: '0.2', block_number: 1, log_index: 1, block_time: at(5), sender_address: W_C, trader_address: W_C, tx_hash: '0xb' }),
    baseRow({ trade_type: 'buy', bnb_amount: 0.1, block_number: 2, block_time: at(30), sender_address: W_D, trader_address: W_D, tx_hash: '0xc' }),
    baseRow({ trade_type: 'sell', bnb_amount: 0.1, block_number: 3, block_time: at(60), sender_address: W_E, trader_address: W_E, tx_hash: '0xd' }),
    baseRow({ trade_type: 'sell', bnb_amount: 0.1, block_number: 4, block_time: at(80), sender_address: W_F, trader_address: W_F, tx_hash: '0xe' }),
  ], famMeta, optsNull());
  mkCase('str_launch_defer', [
    baseRow({ trade_type: 'buy', bnb_amount: '0.05', block_number: 1, block_time: at(5), sender_address: W_B, trader_address: W_B, tx_hash: '0xa' }),
    baseRow({ trade_type: 'buy', bnb_amount: 0.05, block_number: 2, block_time: at(10), sender_address: W_B, trader_address: W_B, tx_hash: '0xb' }),
    baseRow({ trade_type: 'buy', bnb_amount: 0.2, block_number: 3, block_time: at(20), sender_address: W_C, trader_address: W_C, tx_hash: '0xc' }),
    baseRow({ trade_type: 'sell', bnb_amount: 0.1, block_number: 4, block_time: at(40), sender_address: W_D, trader_address: W_D, tx_hash: '0xd' }),
    baseRow({ trade_type: 'sell', bnb_amount: 0.1, block_number: 5, block_time: at(80), sender_address: W_E, trader_address: W_E, tx_hash: '0xe' }),
  ], famMeta, famOpts);
  mkCase('str_oversell_arbbot', [
    baseRow({ trade_type: 'sell', bnb_amount: '0.5', block_number: 1, block_time: at(5), sender_address: W_B, trader_address: W_B, tx_hash: '0xa' }),
    baseRow({ trade_type: 'buy', bnb_amount: '0.05', block_number: 2, block_time: at(10), sender_address: W_C, trader_address: W_C, tx_hash: '0xb' }),
    baseRow({ trade_type: 'sell', bnb_amount: 0.05, block_number: 3, block_time: at(15), sender_address: W_C, trader_address: W_C, tx_hash: '0xc' }),
    baseRow({ trade_type: 'buy', bnb_amount: 0.1, block_number: 4, block_time: at(20), sender_address: W_D, trader_address: W_D, tx_hash: '0xd' }),
  ], {}, Object.assign({ arbBotWallets: { injected: [W_C.toLowerCase()] } }, { famousRoster: null }));
  // B4: ±Infinity accumulation with JS `map.get(k) || 0` NaN reset semantics
  mkCase('inf_near_pre10_wallets', [
    baseRow({ trade_type: 'buy', bnb_amount: Infinity, token_amount: 1000, price_bnb: 1e-9, block_time: at(10), block_number: 1, log_index: 0, sender_address: W_B, trader_address: W_B, tx_hash: '0xinf0' }),
    baseRow({ trade_type: 'sell', bnb_amount: -Infinity, token_amount: 1000, price_bnb: 1e-9, block_time: at(11), block_number: 2, log_index: 0, sender_address: W_B, trader_address: W_B, tx_hash: '0xinf1' }),
    baseRow({ trade_type: 'buy', bnb_amount: 0.05, token_amount: 1000, price_bnb: 1e-9, block_time: at(12), block_number: 3, log_index: 0, sender_address: W_B, trader_address: W_B, tx_hash: '0xinf2' }),
    baseRow({ trade_type: 'buy', bnb_amount: 0.1, token_amount: 1000, price_bnb: 1e-9, block_time: at(40), block_number: 4, log_index: 0, sender_address: W_C, trader_address: W_C, tx_hash: '0xinf3' }),
  ], {}, {});
  mkCase('inf_buy_sell_by_reset', [
    baseRow({ trade_type: 'buy', bnb_amount: Infinity, token_amount: 1000, price_bnb: 1e-9, block_time: at(5), block_number: 1, log_index: 0, sender_address: W_B, trader_address: W_B, tx_hash: '0xinfb0' }),
    baseRow({ trade_type: 'buy', bnb_amount: -Infinity, token_amount: 1000, price_bnb: 1e-9, block_time: at(10), block_number: 2, log_index: 0, sender_address: W_B, trader_address: W_B, tx_hash: '0xinfb1' }),
    baseRow({ trade_type: 'buy', bnb_amount: 0.2, token_amount: 1000, price_bnb: 1e-9, block_time: at(15), block_number: 3, log_index: 0, sender_address: W_B, trader_address: W_B, tx_hash: '0xinfb2' }),
    baseRow({ trade_type: 'sell', bnb_amount: 0.1, token_amount: 1000, price_bnb: 1e-9, block_time: at(20), block_number: 4, log_index: 0, sender_address: W_C, trader_address: W_C, tx_hash: '0xinfb3' }),
  ], { platform: 'fourmeme', totalSupply: 1e9 }, { famousRoster: null });
  // deterministic seeded fuzz with ±Infinity + strings/nulls/missing (seed 20261226)
  {
    let seed = 20261226;
    const rnd = () => {
      seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
    const bnbVals = [Infinity, -Infinity, NaN, 0.05, 0.1, -0.05, 0.2, '0.1', null, 0, undefined];
    const tokVals = [1000, Infinity, -Infinity, NaN, '1e6', null];
    const wallets = [W_B, W_C, W_D, null];
    const metas = [{}, { platform: 'fourmeme' }, { platform: 'flap', totalSupply: 1e9, createdAt: at(0) }];
    for (let k = 0; k < 45; k++) {
      const n = 2 + Math.floor(rnd() * 7);
      const rows = [];
      for (let i = 0; i < n; i++) {
        const r = baseRow({
          block_time: at(Math.floor(rnd() * 140)),
          block_number: 1 + Math.floor(rnd() * 7),
          log_index: Math.floor(rnd() * 3),
          trade_type: rnd() < 0.5 ? 'buy' : 'sell',
          bnb_amount: pick(bnbVals), token_amount: pick(tokVals),
          price_bnb: (1 + rnd() * 2) * 1e-9,
          price_outlier: rnd() < 0.1,
          trader_address: pick(wallets), sender_address: pick(wallets), tx_hash: '0xif' + k + '_' + i,
        });
        if (r.bnb_amount === undefined) delete r.bnb_amount;
        if (r.token_amount === undefined) delete r.token_amount;
        rows.push(r);
      }
      mkCase('inf_fuzz_' + String(k).padStart(2, '0'), rows, pick(metas), optsNull());
    }
  }
  // deterministic seeded fuzz with strings/nulls/missing (seed 20261225)
  {
    let seed = 20261225;
    const rnd = () => {
      seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
    const bnbVals = [0.1, 0.5, '0.1', '0.5', '1e-9', '0', 0, null, undefined, '', 'abc', true];
    const priceVals = [1e-9, 2e-9, '1e-9', '2e-9', 'abc', 0, null, undefined, ''];
    const tokVals = [1000, 5000, '1e6', '5000', 0, null, undefined];
    const wallets = [W_B, W_C, W_D, W_E, W_F, W_G, W_H, null];
    const metas = [{}, { platform: 'fourmeme' }, { platform: 'flap' }, { platform: 'fourmeme', totalSupply: 1e9, createdAt: at(0) }];
    for (let k = 0; k < 70; k++) {
      const n = 1 + Math.floor(rnd() * 8);
      const rows = [];
      for (let i = 0; i < n; i++) {
        const r = baseRow({
          block_time: at(Math.floor(rnd() * 140)),
          block_number: 1 + Math.floor(rnd() * 6),
          log_index: Math.floor(rnd() * 3),
          trade_type: rnd() < 0.5 ? 'buy' : 'sell',
          bnb_amount: pick(bnbVals), token_amount: pick(tokVals), price_bnb: pick(priceVals),
          price_outlier: rnd() < 0.1,
          trader_address: pick(wallets), sender_address: pick(wallets), tx_hash: '0xf' + k + '_' + i,
        });
        if (r.bnb_amount === undefined) delete r.bnb_amount;
        if (r.price_bnb === undefined) delete r.price_bnb;
        if (r.token_amount === undefined) delete r.token_amount;
        rows.push(r);
      }
      const meta = pick(metas);
      const opts = (k % 7 === 0)
        ? { famousRoster: { injected: [W_B.toLowerCase()] } }
        : optsNull();
      mkCase('str_fuzz_' + String(k).padStart(2, '0'), rows, meta, opts);
    }
  }
  const fixtures = cases.map((c) => {
    const opsF = [];
    o(opsF, 'snapshot.build', `${c.id}_snapshot`, { rows: c.rows, tokenMeta: c.meta, options: c.options });
    return fx(c.id, '非数值字符串/边界数值快照（B1 JS TypeError 逐位复刻）', 'QA M3 B1', opsF);
  });
  return {
    domain: 'snapshot_strings',
    relFile: 'snapshot_strings.json',
    module: 'richer-analysis::buy_point::snapshot_strings',
    jsModule: ['src/market-analysis/buy-point-snapshot.js', 'src/market-analysis/cheat-snapshot.js'],
    description: 'B1 非数值字符串快照锁定：bnb_amount/price_bnb/token_amount 为字符串/布尔/空串/缺失/坏串时的 JS 求值顺序、TypeError 文案（含 V8 截断）与成功输出（字符串保留/数值拼接）；含 QA 最小反例、深路径 toFixed 触发与 seed=20261225 确定性 fuzz 70 例',
    fixtures,
  };
}


function fileEvaluateFactorPreBuy() {
  const TOKEN = '0x' + 'ab'.repeat(20);
  const fpCfg = (extra = {}) => Object.assign({ factorCheck: { enabled: true }, minTicks: 2 }, extra);
  const fpRow = (i, over = {}) => bp24Row(i, Object.assign({
    tx_hash: '0xfp' + i, token_address: TOKEN,
  }, over));
  const FP_ROWS = Array.from({ length: 4 }, (_, i) => fpRow(i));
  const fpMeta = { symbol: 'FP', name: 'Factor PreBuy', platform: 'flap', createdAtMs: Date.parse(T0_BP24), creatorAddress: W_B };
  const ctx = { signalId: 'S1', signalCreatedAt: '2026-11-25T10:00:00.000Z', firePriceBnb: 0.123, strategyName: 'L1' };
  const arbInject = { mode: 'inject', list: [] };
  const base = (over = {}) => Object.assign({
    config: fpCfg(), tokenAddress: TOKEN, tokenMeta: fpMeta, arbBotSpec: arbInject,
  }, over);
  const fromPull = (over = {}) => Object.assign({
    tokenAddress: TOKEN, tokenMeta: fpMeta, context: {}, pullSpec: { mode: 'ok', rows: FP_ROWS },
  }, over);
  const tickRow = (block, log, dt, side, bnb, price, tok, wallet) => ({
    block_time: at24(dt), block_number: block, log_index: log, tx_hash: '0xt' + block + '_' + log,
    trade_type: side, bnb_amount: bnb, token_amount: tok, price_bnb: price,
    price_outlier: false, trader_address: wallet, sender_address: wallet, quote_token: null,
    token_address: TOKEN,
  });
  const DB_TICKS = [
    tickRow(10, 0, 5, 'buy', 0.1, 1.0e-9, 1e8, W_B),
    tickRow(11, 0, 15, 'sell', 0.05, 1.1e-9, 5e7, W_C),
    tickRow(12, 0, 25, 'buy', 0.2, 1.2e-9, 2e8, W_D),
    tickRow(13, 0, 35, 'buy', 0.15, 1.3e-9, 1.5e8, W_E),
    tickRow(14, 0, 45, 'sell', 0.08, 1.25e-9, 8e7, W_F),
  ];
  const DB_EVENTS = [{
    token_address: TOKEN, kind: 'token_create',
    payload: { creator: W_B, txHash: '0xcreatetx', tx_hash: '0xcreate_tx_alt' },
  }];

  const ops = [];
  // disabled / invalid
  o(ops, 'service.evaluateFactorPreBuy', 'fp_disabled', base({ config: {}, tokenAddress: TOKEN, tokenMeta: {} }));
  o(ops, 'service.evaluateFactorPreBuy', 'fp_invalid_token', base({ tokenAddress: '' }));
  // prebuilt option filtering
  o(ops, 'service.evaluateFactorPreBuy', 'fp_prebuilt_filter_extra', base({
    prebuiltFromPull: fromPull(),
    opts: { armClass: 'all', armExempt: [], armAllow: [], armAdd: [], pruneInactiveArms: false, trendFactors: { x: 1 }, extra: 123 },
  }));
  o(ops, 'service.evaluateFactorPreBuy', 'fp_prebuilt_filter_all_keys', base({
    prebuiltFromPull: fromPull(),
    opts: { armClass: 'cheat', armExempt: ['a', 'b'], armAllow: ['c'], armAdd: ['d', 'e'], pruneInactiveArms: true, trendFactors: { t: 12.5 }, extra: 1 },
  }));
  o(ops, 'service.evaluateFactorPreBuy', 'fp_prebuilt_filter_nonqualifying', base({
    prebuiltFromPull: fromPull(),
    opts: { armClass: 'CHEAT', armExempt: 'notarray', armAllow: [], armAdd: null, pruneInactiveArms: 'true', trendFactors: 0, extra: 1 },
  }));
  // verdict pass truthiness & spread
  o(ops, 'service.evaluateFactorPreBuy', 'fp_prebuilt_pass_number_1', base({
    prebuiltFromPull: fromPull(), judgeVerdict: { pass: 1, reason: 'ok', version: 'v', extra: true },
  }));
  o(ops, 'service.evaluateFactorPreBuy', 'fp_prebuilt_pass_string', base({
    prebuiltFromPull: fromPull(), judgeVerdict: { pass: 'yes' },
  }));
  o(ops, 'service.evaluateFactorPreBuy', 'fp_prebuilt_pass_zero', base({
    prebuiltFromPull: fromPull(), judgeVerdict: { pass: 0, reason: 'blocked' },
  }));
  o(ops, 'service.evaluateFactorPreBuy', 'fp_prebuilt_missing_pass', base({
    prebuiltFromPull: fromPull(), judgeVerdict: { reason: 'missing' },
  }));
  o(ops, 'service.evaluateFactorPreBuy', 'fp_prebuilt_status_override', base({
    prebuiltFromPull: fromPull(), judgeVerdict: { status: 'custom', pass: true, reason: 'r' },
  }));
  o(ops, 'service.evaluateFactorPreBuy', 'fp_prebuilt_verdict_null', base({
    prebuiltFromPull: fromPull(), judgeVerdict: null,
  }));
  o(ops, 'service.evaluateFactorPreBuy', 'fp_prebuilt_verdict_undefined', base({
    prebuiltFromPull: fromPull(), judgeVerdict: undefined,
  }));
  // judge throw fail-open
  o(ops, 'service.evaluateFactorPreBuy', 'fp_prebuilt_judge_throw', base({
    prebuiltFromPull: fromPull(), judgeMode: 'throw', judgeErrorMessage: 'judge boom',
  }));
  // non-prebuilt mem hit
  o(ops, 'service.evaluateFactorPreBuy', 'fp_nonprebuilt_mem_hit', base({
    tokenMeta: fpMeta, context: ctx, pullSpec: { mode: 'ok', rows: FP_ROWS },
    arbBotSpec: { mode: 'inject', list: [W_B.toLowerCase()] },
    opts: { armClass: 'cheat' },
  }));
  o(ops, 'service.evaluateFactorPreBuy', 'fp_nonprebuilt_mem_hit_no_signal', base({
    tokenMeta: fpMeta, context: {}, pullSpec: { mode: 'ok', rows: FP_ROWS },
  }));
  // non-prebuilt mem miss -> DB tail
  o(ops, 'service.evaluateFactorPreBuy', 'fp_nonprebuilt_mem_miss_db_tail', base({
    tokenMeta: { symbol: 'FPDB', platform: 'flap' }, context: ctx,
    pullSpec: { mode: 'null' }, timerMode: 'virtual', settleFlushMs: 0,
    dbSpec: { ticksAsc: DB_TICKS, events: DB_EVENTS },
  }));
  // non-prebuilt DB capped (tail full + head); pullLimit/headLimit min=10 (config num min)
  const DB_TICKS_25 = Array.from({ length: 25 }, (_, i) => tickRow(
    10 + i, 0, 5 + i * 2, i % 2 ? 'sell' : 'buy', 0.05 + (i % 5) * 0.01,
    (1 + (i % 4) * 0.05) * 1e-9, 1e6, [W_B, W_C, W_D, W_E, W_F][i % 5]));
  const DB_TICKS_15 = Array.from({ length: 15 }, (_, i) => tickRow(
    10 + i, 0, 5 + i * 2, i % 2 ? 'sell' : 'buy', 0.04 + (i % 5) * 0.01,
    (1 + (i % 4) * 0.05) * 1e-9, 1e6, [W_B, W_C, W_D, W_E, W_F][i % 5]));
  o(ops, 'service.evaluateFactorPreBuy', 'fp_nonprebuilt_db_capped', base({
    config: fpCfg({ pullLimit: 10, headLimit: 10 }), tokenMeta: fpMeta, context: {},
    pullSpec: { mode: 'undefined' }, timerMode: 'virtual', settleFlushMs: 0,
    dbSpec: { ticksAsc: DB_TICKS_25, events: DB_EVENTS },
  }));
  o(ops, 'service.evaluateFactorPreBuy', 'fp_nonprebuilt_db_capped_overlap', base({
    config: fpCfg({ pullLimit: 10, headLimit: 10 }), tokenMeta: fpMeta, context: {},
    pullSpec: { mode: 'undefined' }, timerMode: 'virtual', settleFlushMs: 0,
    dbSpec: { ticksAsc: DB_TICKS_15, events: DB_EVENTS },
  }));
  o(ops, 'service.evaluateFactorPreBuy', 'fp_nonprebuilt_db_tail_under_limit', base({
    config: fpCfg({ pullLimit: 10, headLimit: 10 }), tokenMeta: fpMeta, context: {},
    pullSpec: { mode: 'undefined' }, timerMode: 'virtual', settleFlushMs: 0,
    dbSpec: { ticksAsc: DB_TICKS.slice(0, 5), events: DB_EVENTS },
  }));
  // insufficient ticks mem / db empty / anchorTickCount omitted quirk
  o(ops, 'service.evaluateFactorPreBuy', 'fp_nonprebuilt_insufficient_mem', base({
    config: fpCfg({ minTicks: 6 }), pullSpec: { mode: 'ok', rows: FP_ROWS.slice(0, 2) },
  }));
  o(ops, 'service.evaluateFactorPreBuy', 'fp_nonprebuilt_insufficient_db_empty', base({
    config: fpCfg({ minTicks: 2 }), pullSpec: { mode: 'empty' }, timerMode: 'virtual', settleFlushMs: 0,
    dbSpec: { ticksAsc: [] },
  }));
  o(ops, 'service.evaluateFactorPreBuy', 'fp_nonprebuilt_anchor_undefined_quirk', base({
    pullSpec: { mode: 'ok', rows: FP_ROWS, anchorTickCountOmitted: true },
  }));
  // pull throw / snapshot TypeError / db error
  o(ops, 'service.evaluateFactorPreBuy', 'fp_nonprebuilt_pull_throw', base({
    pullSpec: { mode: 'throw', message: 'pull boom' },
  }));
  o(ops, 'service.evaluateFactorPreBuy', 'fp_nonprebuilt_snapshot_string_error', base({
    pullSpec: { mode: 'ok', rows: [tickRow(10, 0, 5, 'sell', '0.1', 1.0e-9, 1e8, W_B), tickRow(11, 0, 15, 'buy', 0.2, 1.1e-9, 1e8, W_C)] },
  }));
  o(ops, 'service.evaluateFactorPreBuy', 'fp_nonprebuilt_db_error', base({
    pullSpec: { mode: 'null' }, timerMode: 'virtual', settleFlushMs: 0,
    dbSpec: { ticksError: 'db down' },
  }));
  // settle/ waitIdle branches + anchorMs + prebuilt not ok fallback
  o(ops, 'service.evaluateFactorPreBuy', 'fp_nonprebuilt_no_pull_waitidle', base({
    config: fpCfg({ minTicks: 2, settleDelayMs: 5 }), tokenMeta: fpMeta,
    waitIdleSpec: { mode: 'immediate' }, timerMode: 'virtual',
    opts: { anchorMs: 1760000000123 },
    dbSpec: { ticksAsc: DB_TICKS, events: DB_EVENTS },
  }));
  o(ops, 'service.evaluateFactorPreBuy', 'fp_nonprebuilt_waitidle_hang', base({
    config: fpCfg({ minTicks: 2, settleDelayMs: 5 }), tokenMeta: fpMeta,
    waitIdleSpec: { mode: 'hang' }, timerMode: 'virtual',
    pullSpec: { mode: 'ok', rows: FP_ROWS },
  }));
  o(ops, 'service.evaluateFactorPreBuy', 'fp_nonprebuilt_anchor_ms', base({
    pullSpec: { mode: 'ok', rows: FP_ROWS },
    opts: { anchorMs: 1760000000123, armClass: 'cheat' },
  }));
  o(ops, 'service.evaluateFactorPreBuy', 'fp_prebuilt_not_ok_fallback_nonprebuilt', base({
    prebuiltFromPull: fromPull({ pullSpec: { mode: 'ok', rows: FP_ROWS.slice(0, 1) } }),
    pullSpec: { mode: 'ok', rows: FP_ROWS },
  }));
  o(ops, 'service.evaluateFactorPreBuy', 'fp_nonprebuilt_arbbot_not_injected_preload', base({
    tokenMeta: fpMeta, pullSpec: { mode: 'ok', rows: FP_ROWS },
    arbBotSpec: undefined,
    dbSpec: { profiles: [{ address: W_B.toLowerCase(), tags: ['arbitrager'] }] },
  }));
  return {
    domain: 'factor_prebuy',
    relFile: 'service_evaluate_factor_pre_buy.json',
    module: 'richer-analysis::buy_point::service_evaluate_factor_pre_buy',
    jsModule: ['src/market-analysis/BuyPointCheckService.js', 'src/market-analysis/buy-point-snapshot.js', 'src/market-analysis/factor-pre-buy-check.js'],
    description: 'evaluateFactorPreBuy 接缝：disabled/invalid_token、prebuilt 路径选项白名单过滤（armClass===\"cheat\"/非空数组/prune===true/trendFactors truthy）、verdict.pass truthiness + spread status 覆盖、judge throw fail-open、verdict null/undefined 属性读抛错、非 prebuilt 完整链路（settle/waitIdle、mem命中/错过DB tail、capped tail+head 合并、minTicks 预门、anchorTickCount undefined quirk、loadCreateMeta、arbBot 注入/预载、snapshot TypeError、DB 错误）',
    fixtures: [fx('fp_seam', 'evaluateFactorPreBuy prebuilt 接缝 + 非 prebuilt 全链路', 'QA M3 B3 / spec §3.5.4', ops)],
  };
}

async function buildIndex(metas, defs) {
  const files = [];
  const allJsModules = new Set();
  let totalFixtures = 0; let totalOps = 0; let totalBytes = 0; const totalJsOnly = [];
  for (const m of metas) {
    const def = defs.find((d) => d.relFile === m.file);
    const text = JSON.stringify(m, null, 2) + '\n';
    const bytes = Buffer.byteLength(text, 'utf8');
    const sha = sha256Hex(text);
    const opCount = m.fixtures.reduce((s, f) => s + f.ops.length, 0);
    totalFixtures += m.fixtures.length;
    totalOps += opCount;
    totalBytes += bytes;
    for (const e of m.jsOnlyExpectIds) totalJsOnly.push({ file: m.file, expectId: e });
    for (const rel of m.jsModule) allJsModules.add(rel);
    files.push({
      domain: def ? def.domain : m.fixtureId,
      file: m.file, bytes, sha256: sha,
      fixtureCount: m.fixtures.length,
      fixtureIds: m.fixtures.map((f) => f.id),
      opCount, expectCount: m.expectIds.length,
      jsOnlyExpectIds: m.jsOnlyExpectIds,
    });
  }
  const sourceSha = {};
  for (const rel of [...allJsModules].sort()) {
    const p = path.join(ROOT, rel);
    sourceSha[rel] = fs.existsSync(p) ? sha256Hex(fs.readFileSync(p, 'utf8')) : null;
  }
  return {
    schemaVersion: 1,
    generatedBy: GENERATED_BY,
    baselineCommit: BASELINE_COMMIT,
    nodeVersion: NODE_VERSION,
    spec: SPEC_REL,
    specSha256: SPEC_SHA256,
    sourceSha256: SOURCE_SHA256,
    encoding: {
      codec: 'scripts/rust-parity/core-fixture-codec.cjs',
      conventions: 'NaN/±Infinity/-0→$jsNumber; undefined→$jsUndefined; Set→$jsSet; Map→$jsMap; Error→$jsThrow; 缺失键不出现（缺失≠null≠undefined）',
    },
    rustHarness: {
      jsOracle: 'scripts/rust-parity/m3-buy-point-harness.cjs',
      recorder: GENERATED_BY,
      fixtureSchema: '每文件: {schemaVersion,fixtureId,file,module,jsModule[],baselineCommit,spec,specSha256,sourceSha256,encoding,description,expectIds[],jsOnlyExpectIds[],fixtures[{id,description,sourceTest,notes,ops[{op,expectId,input?(encoded),jsOnly?,divergence?,description?}],expect{expectId:encoded}}]}',
      replay: '解码 op.input → 执行同名 op（JS oracle 语义见 ops 目录）→ 编码结果与 expect[expectId] 逐位比较（expect 为 {$jsThrow:{name,message}} 表示抛出同名/同 message 异常；jsOnlyExpectIds 对应 op 由 Rust typed harness 跳过）。',
      types: {
        Row: 'wss_price_ticks 行 {block_time,block_number?,log_index?,tx_hash?,trade_type,bnb_amount,token_amount?,price_bnb?,price_outlier?,trader_address?,sender_address?,quote_token?}（可缺失/非有限；codec $jsNumber 编码 NaN/±Infinity/-0）',
        TokenMeta: '{address?,symbol?,name?,platform?,createdAt?,totalAmount?→totalSupply?,creatorAddress?,launchPriceBnb?}（service 侧另收 engine meta {symbol,name,platform,createdAtMs,creatorAddress,totalSupply}）',
        SnapshotOptions: '{capped?,anchorTickCount?,signalInfo?,cheatBurst?,famousRoster?:"default"|null|{injected:[lower wallets]},arbBotWallets?:null|{injected:[lower wallets]}}',
        BuyPointSnapshot: '{tokenMeta,anchor:{tickCount},capped,dtBase:"created"|"first_tick",ticks[],wallets[],cheatDerived,buyDerived,signalInfo,cheatBurst}',
        BuyDerived: '76 顶层键（嵌套 win{30,60,120 各 11 键}/activity 28/chip 13/openSeg 7/phaseSplit/famousTraces/famBurstWave/burstWaveQuality/launchSquad/launchDefer/exactEqualBlockClusters）',
        Answers: '{[dimensionId]:{probabilities:{[bucket]:number|string|NaN|±Infinity}}}（5 维：price_trend/holder_concentration/price_level/market_pattern/entry_shape）',
        Anchors: 'buyDerived 原形对象（mapper 输入）；锚输出 146 键',
        Observation: '{dimensions 5 键,assessment:{bucket,prob,rule,exempt?},anchors 146 键}',
        PullSpec: '{mode:"ok"|"null"|"undefined"|"empty"|"rowsNotArray"|"throw"|"absent",rows?,anchorTickCount?,anchorTickCountOmitted?,capped?,partial?,message?}',
        DbSpec: '{profiles?:row[],profileError?,insertError?,fromThrow?,ticksAsc?,events?}（假 supabase，零网络）',
        PrepareOpts: '{config?,tokenAddress,tokenMeta?,context?,opts{anchorMs?},pullSpec,arbBotSpec?{mode:"inject",list}|absent,dbSpec?,waitIdleSpec?{mode:"immediate"|"hang"|"false"},timerMode?:"virtual",clockMs?,compareCheatDerived?}',
        EvalOpts: '{config?,prebuilt?|prebuiltFromPull?{rows,tokenMeta?,context?,pullSpec},mapperError?{message},chainError?:"token_getter",prebuiltNull?,context?,opts{stuffingOnly?,writeRow?,deferWriteRow?},dbSpec?,clockMs?}',
        GateLayerInput: 'decideGateLayer/gateLayerBpPlan/buildGateLayerRows 入参（activation, prep, fp, tpa?, af, cheat, bp, passLevels?, pointTypeInfo?）',
        ProfileRow: '{address,tags?,created_at_sec?,token_num?,realized_profit?,winrate?}',
        Clock: '所有 service op 注入固定 clockMs/nowMs（缺省 1760000000000）；legacy op 使用虚拟定时器（不依赖真墙钟）',
      },
      ops: H.OP_CATALOG,
      comparison: {
        nonFloat: 'exact（bool/整数/字符串/null/数组序/键存在性）',
        floatTolerance: { abs: 1e-9, rel: 1e-9 },
        missingVsNull: '严格区分：缺失键不出现 vs null vs $jsUndefined',
        order: '数组顺序敏感（detectSwings points/legs、wallets、clusters、topBuyers、wallets 等）；对象键序无关（除显式 keys 字段如 keys/anchorsKeys）',
        jsThrow: 'expect 为 {$jsThrow:{name,message}} 时 Rust 返回 Err(name,message) 逐字一致（含 TypeError 消息）',
        jsNumber: 'NaN==NaN 视为等价（$jsNumber 字面一致），±Infinity 符号一致，-0 与 0 区分',
        jsOnly: 'jsOnlyExpectIds 对应 op 属 Lead 裁定 Rust 不实现的旧链（Q10），typed harness 跳过',
      },
    },
    files,
    stats: {
      totalFiles: files.length,
      totalFixtures,
      totalOps,
      totalExpectIds: totalOps,
      totalJsOnly: totalJsOnly.length,
      totalBytes,
      jsOnly: totalJsOnly,
    },
    fixture25: {
      status: 'deleted-replaced',
      specRef: 'spec §6.2 #25 / §8 Q10',
      replacementFile: 'service_legacy_js_ref.json',
      replacementAllJsOnly: true,
    },
    fixtureReminders: {
      '23_timer': 'prepareGateLayer 的 waitIdle 分支使用虚拟定时器（settleDelayMs:1，测试作用域临时替换 global.setTimeout，按虚拟时间排序，setImmediate 泵；不改仓库 JS）',
      '20_chip_oracle': 'CHIP_GATE_ENABLED=true 使用内存源码替换 + Module._compile（filename=原路径），meta 记录替换行 sha256；仓库文件 sha 前后一致',
      '24_canonical_rows': 'BP24_ROWS / STUFFING_ROWS 全 canonical（8 行 + 8 行同块等额 0.05 买入）',
      '29_canonical_rows': 'snapshot_dt_nan.json 全 canonical 输入（a/b/d/e/f + 坏行 px 更高反例 + bad createdAt）',
    },
    gaps: [
      'participant-profile.js 的 median 未导出（module.exports 5 项 = VERSION/BOT_TAGS/DEFAULTS/selectTopBuyers/aggregateParticipantProfile）；spec §0.1 提及 median 但导出清单无——fixture 以 pp.median 记录 {exported:false}，中位语义经 aggregateParticipantProfile 偶数下中位/奇数中位/空输入覆盖。',
      'participantProfile 的调用门控（_ppEnabled && _persist）与回测 persist=false 跳过（ppSkippedDisabled++）在 JS 中仅存在于旧 _chain（Lead 裁定 Rust 不实现、jsOnly）；统一门层/evaluateFactorBp 不调用 _participantProfile。Rust 侧 helper 契约与 config 探针已录（_ppEnabled/_persist），如 Rust 需要挂点门控须按 spec §3.5.6 保持同语义并单独单测。',
      '旧 gateBuyPoint/_chain（含 factorMode gateBuyPoint、inflight join、awaitMs/late、jev_prompt 首行、冷却、Jev timeout/error、persist=false 跳过、participantProfile 调用）按 Lead 裁定 Rust 不实现；fixture #25 已删除并以 service_legacy_js_ref.json 全部 jsOnly 留档参考（expect 真实 JS 执行，不阻塞 BP 验收）。',
      'snapshot/buyDerived 的内部非导出常量（BP_LAUNCH_COVER_TOL=90/BP_TURNOVER_SELL_DUST_BNB=0.005/BP_OVERSELL_*/BP_DUMP_*/BP_PHASE_*/BP_FAM_BURST_*/BP_LAUNCH_SQUAD_*/BP_LAUNCH_DEFER_*/BP_STUFF_DUST_BNB/BP_NEAR_SPEED_SEC/BP_RECENT_DIP_SEC 等）只在模块内可见，无导出值可录；其行为通过边界 fixtures（90s 截窗、0.005 尘、0.3/1.5 倍率、-8%/0.3B/60s/10s/120s 隔断、0.05/0.01 尘、30/5/0.001、90/0.015/2/5、0.001/0.01/0.19/10/0.1/10%/50% 等）逐线锁定。',
      'manual-anchors 逐锚 rows 重建（87 锚 / sets/*-ticks 约 7.9M）需 DB/182 大 fixture（spec §6.2：大 fixture 存 182 并登记 docs/rust-migration/fixture-index.json）；本地仅只读录制元数据/哈希/分布/边界锚 locator（manual_anchors_ref.json）。BPA-007 locator 需按 blockNumber+logIndex 定位（seqNo:null），BPA-045 为 #mark 锚（marks tickNo=3），BPA-073/079 以 locator 的 26/102 为准。',
      'canonical fixture #29 使用默认 famous roster（config/rosters/famous-copy-wallets.json，51 钱包）以匹配 spec (d) launchDefer.famBlockPct=0；sourceSha256 登记该文件 sha256，若 roster 更新需重录/重跑 --check。其余 snapshot fixtures 显式 famousRoster:null 或固定注入 Set。',
      'fuzz 用例为显式展开的确定性 rows（seed=20261224 写入 fixture id/description），不含录制时随机流；Rust 差分 fuzz 可另按 spec §6.2 扩展，但本 fixture 集已锁非有限/坏时间/非字符串 type/价格 0/块时间逆序/概率非有限与字符串等语义。',
      'mapper CHIP_GATE_ENABLED=true 为源代码字面行内存替换（const CHIP_GATE_ENABLED = false; → true; Module._compile），非仓库 JS 修改；Rust 侧应以参数/常量测 true 分支并保留默认 false；oracle 元数据（替换行 sha256、文件 sha 前后一致）见 mapper_gates.json 的 gate_chip_oracle_info。',
      'spec §3.5.4 evaluateFactorPreBuy 的 prebuilt 接缝与完整非 prebuilt 链路（settle/waitIdle、mem 命中/错过 DB tail、capped tail+head、minTicks 预门、loadCreateMeta、arbBot、judge 选项白名单/truthiness/throw）现已纳入 service_evaluate_factor_pre_buy.json（judge 经 harness 模块缓存 stub 捕获 opts/snapshot；真实 FP 判据归 factor-checks.md）；旧 _bpGateEvaluate/_chain 仍按 Lead Q10 不迁；retained judges（judgeMaliciousDump/judgeCrashNumeric/judgeCrashForm）在本 fixture 以纯函数 oracle 提供（权威归 factor-checks.md，BP crate 不重复实现）。',
      'B2/B5 deferWriteRow：JS evaluateFactorBp deferWriteRow:true 立即返回（rowsWritten=0）+ 后台 _writeRow；Rust 以 DeferredWriter 注入缝实现（ServiceDeps.deferred_writer；默认 ThreadedDeferredWriter 首次 submit 启动后台线程执行 DB insert，flush/poll/shutdown/Drop 先 poll 已完成结果再 drain 未决任务并应用统计/日志，不丢 completed-unpolled；M5 可注入其它执行器）。evaluateFactorBp fixture 的 defer 用例由 harness 在 evaluate 返回后 flush 再取终态（等价 JS 等待 setImmediate）。',
      'B4 ±Infinity 累加 NaN 复位：snapshot_strings.json 含 QA 最小 4 行 nearPre10Wallets=1 反例、buy/sell map 复位与 seed=20261226 ±Infinity fuzz 45 例；Rust 所有 JS `map.get(k) || 0` 累加点以 js_or_zero 对齐（NaN/0/-0/空串/null/undefined/false→0，Infinity 保留）。',
      'N13 capped fixture：fp_nonprebuilt_db_capped 改为有效 pullLimit=10/headLimit=10 + 25 行（anchor=10/capped=true/20 行），并新增 15 行重叠块去重（共 15 行）与 5 行未满 limit（capped=false）fixture；另有 Rust 直测 15/25 行。',
      'B1 非数值字符串：snapshot_strings.json 锁定 bnb_amount/price_bnb/token_amount 为字符串/布尔/空串/缺失/坏串时的 JS 求值顺序、TypeError 文案（含 V8 截断如 buyAmts[Math.floor(...)]/(t.bnb || 0)/_win.reduce(...)）与成功输出；cheat_snapshot_units 对 buyDerived 抛错用例显式跳过并计数（非静默）。',
      'evaluateFactorBp 的 mapper_error 通过 prebuilt.snapshot 上的 buyDerived getter 抛错构造（JS 语义：参数求值抛错被内层 catch 捕获）；Rust 侧需可注入 mapper 接缝或等价构造。chain_error 通过 prebuilt.token getter 抛错 / prebuilt=null 构造（外层 catch）。',
      '虚拟定时器语义：setTimeout 按虚拟时间排序（微任务优先于定时器），fire 顺序按 (due, seq)；仅用于测试作用域准备/旧链 op，不改变被测源码。',
      '_participantProfile 内部调用 selectTopBuyers(tickRows) 未传 opts → 默认 topN=10 截断，故 `.in` 查询恒为单批（≤10 地址）；源码 50/批循环在默认 topN 下不可达。fixture 用 55 买家输入锁 topN=10 截断 + 单批，另以 pp.aggregate 55 买家锁聚合大列表；Rust 若保留 50 批循环仍需与 JS 同形（不可观察路径）。',
      'evaluateFactorBp 的 chain_error 有两形状：chainError:"meta_getter"（destructure 抛错 → 外层 catch 返回 {status:"fail",reason:"chain_error"}，errors=1）；chainError:"token_getter" 为 JS quirk——内层 catch 日志模板再读 `prebuilt.token` 触发 getter 二次抛错逃逸出 evaluateFactorBp（fixture 期望为 $jsThrow Error("chain boom")）。Rust 需决定是否复刻该逃逸（当前 fixture 锁现状；若 Rust 按 catch 返回 chain_error 则需按 divergence 处理）。',
      'evaluateFactorBp 传入 prepareGateLayer 失败产物（non-ok prebuilt，如 insufficient_ticks）时：destructure 得到 undefined snapshot，answerBuyPointQuestions 不读 snapshot，mapper 访问 snapshot.buyDerived 抛 TypeError 被内层 catch → {status:"fail",reason:"mapper_error"}（fixture eval_full_pull_insufficient_minTicks 锁定此非预期形态；引擎仅在 prep.ok 时调用 evaluateFactorBp）。',
      'manual-anchors.json 的模型快照位于 anchor.model（顶层，79 锚含 bucket/prob/rule/run/questionVersion；另 8 锚无 model）；非 expect.model。questionVersion 分布跨 BP12–BP69（BP13 18 / BP15 29 / BP69 2 等）合计 79；entryShape 3 锚为 BPA-085/086/087；spec §6.2 未明示 model 字段层级，recorder 以实际 JS 结构为准并已记录。',
    ],
  };
}

async function main() {
  const args = process.argv.slice(2);
  const opts = { out: DEFAULT_OUT, check: false, only: null };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--out') opts.out = path.resolve(args[++i]);
    else if (a === '--check') opts.check = true;
    else if (a === '--self-check') opts.check = true;
    else if (a === '--only') opts.only = args[++i];
    else if (a === '--help' || a === '-h') {
      console.log('用法: node scripts/rust-parity/record-m3-buy-point-fixtures.cjs [--out <dir>] [--only <domain|file>] [--check]');
      return;
    } else throw new Error(`未知参数 ${a}`);
  }
  const allDefs = buildAllDefs();
  const defs = allDefs.filter((d) => !opts.only || d.domain === opts.only || d.relFile === opts.only);
  if (!defs.length) throw new Error(`未知 domain/file ${opts.only}`);
  fs.mkdirSync(opts.out, { recursive: true });

  const metas = [];
  const written = [];
  for (const def of defs) {
    const doc = await materializeFile(def);
    metas.push(doc);
    const text = JSON.stringify(doc, null, 2) + '\n';
    const leaks = leakCheck(text);
    if (leaks.length) throw new Error(`${def.relFile}: 路径泄漏 ${leaks.join(',')}`);
    const abs = path.join(opts.out, def.relFile);
    const opCount = doc.fixtures.reduce((s, f) => s + f.ops.length, 0);
    const sha = sha256Hex(text);
    if (opts.check) {
      if (!fs.existsSync(abs)) throw new Error(`--check: 缺文件 ${def.relFile}`);
      const diskText = fs.readFileSync(abs, 'utf8');
      if (diskText !== text) throw new Error(`--check: 字节不一致 ${def.relFile}`);
      console.log(`  [check] ${def.relFile}: 重算一致（${doc.fixtures.length} fixtures / ${opCount} ops / ${Buffer.byteLength(text, 'utf8')} bytes / sha256=${sha.slice(0, 16)}…）`);
    } else {
      fs.writeFileSync(abs, text, 'utf8');
      console.log(`  [write] ${def.relFile}: ${doc.fixtures.length} fixtures / ${opCount} ops / ${doc.jsOnlyExpectIds.length} jsOnly / ${Buffer.byteLength(text, 'utf8')} bytes / sha256=${sha.slice(0, 16)}…`);
    }
    written.push({ def, doc, abs, text, sha });
  }

  let index = null;
  const indexText = index ? '' : null;
  if (!opts.only) {
    index = await buildIndex(metas, defs);
    const idxText = JSON.stringify(index, null, 2) + '\n';
    const leaks = leakCheck(idxText);
    if (leaks.length) throw new Error(`index.json: 路径泄漏 ${leaks.join(',')}`);
    const idxAbs = path.join(opts.out, 'index.json');
    if (opts.check) {
      if (!fs.existsSync(idxAbs)) throw new Error('--check: 缺 index.json');
      if (fs.readFileSync(idxAbs, 'utf8') !== idxText) throw new Error('--check: index.json 字节不一致');
      console.log(`  [check] index.json 重算一致（fixtures=${index.stats.totalFixtures} ops=${index.stats.totalOps} jsOnly=${index.stats.totalJsOnly} bytes=${index.stats.totalBytes}）`);
    } else {
      fs.writeFileSync(idxAbs, idxText, 'utf8');
      console.log(`  [write] index.json（fixtures=${index.stats.totalFixtures} ops=${index.stats.totalOps} jsOnly=${index.stats.totalJsOnly} bytes=${index.stats.totalBytes}）`);
    }
  }

  // 自检：磁盘回读重放（.check 模式全程；写入模式同样跑）
  console.log('自检：重放 + expectIds/元数据 + 路径泄漏 + 字节确定性 …');
  let bad = 0;
  let totalExpect = 0;
  for (const w of written) {
    const diskText = fs.readFileSync(w.abs, 'utf8');
    const disk = JSON.parse(diskText);
    const flat = [];
    for (const f of disk.fixtures) for (const opDef of f.ops) flat.push(opDef.expectId);
    const setDeclared = new Set(disk.expectIds);
    if (setDeclared.size !== disk.expectIds.length) { bad++; console.error(`  ✗ ${w.def.relFile}: expectIds 重复`); }
    for (const id of flat) if (!setDeclared.has(id)) { bad++; console.error(`  ✗ ${w.def.relFile}: expectIds 缺 ${id}`); }
    for (const id of disk.expectIds) if (!flat.includes(id)) { bad++; console.error(`  ✗ ${w.def.relFile}: expectIds 多出 ${id}`); }
    const jsOnlySet = new Set(disk.jsOnlyExpectIds || []);
    const flagged = [];
    for (const f of disk.fixtures) for (const opDef of f.ops) if (opDef.jsOnly === true) flagged.push(opDef.expectId);
    if (flagged.length !== jsOnlySet.size || !flagged.every((x) => jsOnlySet.has(x))) { bad++; console.error(`  ✗ ${w.def.relFile}: jsOnly 不一致`); }
    if (disk.baselineCommit !== BASELINE_COMMIT) { bad++; console.error(`  ✗ ${w.def.relFile}: baselineCommit`); }
    if (disk.specSha256 !== SPEC_SHA256) { bad++; console.error(`  ✗ ${w.def.relFile}: specSha256`); }
    for (const [rel, sha] of Object.entries(disk.sourceSha256 || {})) {
      const real = sha256Hex(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
      if (real !== sha) { bad++; console.error(`  ✗ ${w.def.relFile}: sourceSha256 漂移 ${rel}`); }
    }
    const leaks = leakCheck(diskText);
    if (leaks.length) { bad++; console.error(`  ✗ ${w.def.relFile}: 路径泄漏 ${leaks.join(',')}`); }
    totalExpect += disk.expectIds.length;
    for (const f of disk.fixtures) {
      const r = await H.replayFixture(f);
      if (!r.same) { bad += r.bad; console.error(`  ✗ 重放不一致 ${w.def.relFile}::${f.id}: ${JSON.stringify(r.diffs).slice(0, 900)}`); }
      else console.log(`  ✓ 重放一致 ${w.def.relFile} :: ${f.id} (${r.total} ops)`);
    }
    // 字节确定性：重算 materializeFile 与磁盘比较
    const reDoc = await materializeFile(w.def);
    const reText = JSON.stringify(reDoc, null, 2) + '\n';
    if (reText !== diskText) { bad++; console.error(`  ✗ 字节不一致 ${w.def.relFile}`); }
    else console.log(`  ✓ 字节不变 ${w.def.relFile} sha256=${sha256Hex(reText).slice(0, 16)}…`);
  }
  if (bad > 0) {
    console.error(`自检失败：${bad} 项`);
    process.exit(1);
  }
  console.log(`自检通过：${totalExpect} expectIds 全部重放一致 + 字节不变 + 无路径泄漏`);
}

if (require.main === module) {
  main().catch((e) => { console.error('录制失败:', e && e.stack ? e.stack : e); process.exit(1); });
}

module.exports = { buildAllDefs };
