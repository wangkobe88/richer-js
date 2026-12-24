#!/usr/bin/env node
'use strict';
/**
 * M3 cheat-analysis JS oracle fixtures 录制器。零 DB 零网络（fake dbClient / clock /
 * fake timers / 注入 judge stubs）。期望值全部来自真实 JS 模块执行
 * （harness = scripts/rust-parity/m3-cheat-harness.cjs），编码走
 * scripts/rust-parity/core-fixture-codec.cjs。
 *
 * 用法：
 *   node scripts/rust-parity/record-m3-cheat-fixtures.cjs [--out <dir>] [--self-check] [--only <domain>]
 * 输出：rust/fixtures/analysis/cheat/{snapshot_zeroday_66,snapshot_micro_cases,state_builder,
 *       mapper_observation,grade_golden42_and_channels,shadow_judge,service_exemption,service_v2,
 *       fa_projection_shape}.json + index.json
 */
process.env.TZ = 'UTC';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const H = require('./m3-cheat-harness.cjs');
const { encode, decode, validateEncoded, sha256Hex, mods } = H;

const GENERATED_BY = 'scripts/rust-parity/record-m3-cheat-fixtures.cjs';
const BASELINE_COMMIT = H.BASELINE_COMMIT;
const SPEC_REL = H.SPEC_REL;
const DEFAULT_OUT = path.join(ROOT, 'rust', 'fixtures', 'analysis', 'cheat');
const SPEC_SHA256 = sha256Hex(fs.readFileSync(path.join(ROOT, SPEC_REL)));
const NODE_VERSION = process.version;

const T0 = H.T0_MS;
const AT = H.AT;
const mkRow = H.mkRow;
const ROUTER = H.ROUTER;
const ROUTER_B = H.ROUTER_B;
const MICRO_META = H.MICRO_META;

function o(ops, op, expectId, input, jsOnly) {
  const e = { op, expectId, input: input === undefined ? {} : input };
  if (jsOnly === true) e.jsOnly = true;
  ops.push(e);
  return ops;
}
function fx(id, description, sourceTest, ops, notes) {
  return { id, description, sourceTest, ops, notes: notes || null };
}

const DROPPED_33 = [
  'bundleBuyPct', 'pumpDumpPumps', 'pumpDumpDumps', 'posHolderCount', 'top1Top2HoldCircPct',
  'top3HoldCircPct', 'routerEntryBuyPct', 'pumpStablePoints', 'pumpStableSpanSec', 'pumpStableR2',
  'pumpStableSlopePctPerMin', 'pumpRisePerBuyBnb', 'pumpSellTickCountPct',
  'burstLastGapSec', 'burstExitWaveFromDt', 'burstExitWaveEndDt', 'burstExitWaveBuyBnb',
  'burstExitWaveWallets', 'burstSecSinceWaveEnd', 'burstWaveSellBackPct', 'burstWaveWalletAvgBnb',
  'burstWaveWalletMedianBnb',
  'burstPreSegBnbPerMin', 'burstPreSegTicksPerMin',
  'clusterRoundTripPct', 'clusterRoundTripSellPct', 'clusterRoundTripBlocks',
  'postStallSpanSec', 'postStallBuyBnb', 'postStallBuyerCount', 'postStallFreshBuyerPct',
  'postStallEqualClusterPct', 'postStallMaxBlockBuyPct',
];
const ALLOWED_57 = [
  'sameBlockHoldPct', 'equalBandHoldPct', 'sameBlockHoldCircPct', 'equalBandHoldCircPct',
  'buyerWalletCount', 'washPairCount', 'washPairSellPct', 'washPairBuyPct', 'top1HoldSupplyPct',
  'top1HoldCircPct', 'top2HoldSupplyPct', 'top1Top2HoldSupplyPct', 'top1Top2FirstBuyGapSec',
  'clusterHoldSupplyPct', 't1PlusClusterSupplyPct', 'burstMaxGapSec', 'burstWaveBuyBnb',
  'burstWaveWallets', 'burstWaveStartVsLaunchPct', 'burstExitVsLaunchPct', 'burstWaveWalletNetBnb',
  'burstWaveNetBnb', 'nearDumpQualBlocks', 'nearDumpMinAbsorbBnb', 'nearDumpWorstSellers',
  'nearDumpWorstSellBnb', 'nearDumpWorstSecToAnchor', 'nearDumpWorstSameBlkBuyBnb',
  'burstExitSegBuyBnb', 'burstExitSegSellBnb', 'burstExitSegSellPct', 'burstWaveSegBuyBnb',
  'burstWaveSegSellBnb', 'burstWaveSegSellPct', 'burstWaveBundleMaxWallets', 'burstWaveBundleAdjPairSum',
  'noBuySellPct', 'noBuySellVolumePct', 'insiderSellPct', 'insiderSellBuyPct', 'insiderSellWallets',
  'noBuySellWalletsExCreator', 'noBuySellVolumePctExCreator', 'spikeBuyPctInBurst', 'spikeHoldPctAll',
  'anchorBuySellRatio', 'exactEqualBlockBuyPct', 'exactEqualBlockClusterCount',
  'exactEqualBlockMaxWallets', 'pulseBlockCount', 'pulseBlockBuyPct', 'pulseMaxGapBlocks',
  'maxBlockBuyCount', 'maxBlockBuyPct', 'maxBlockPreGapSec', 'sameAmountWalletPct',
  'creatorPeakHoldSupplyPct',
];

function deterministicShuffle(arr) {
  const s = arr.slice();
  for (let i = s.length - 1; i > 0; i--) {
    const j = (i * 7 + 13) % (i + 1);
    [s[i], s[j]] = [s[j], s[i]];
  }
  return s;
}

function mkObs(over = {}) {
  const phenomena = {
    equal_amount_split: 'none', coordinated_sell_back: 'none', sell_dispersion: 'none',
    ...(over.phenomena || {}),
  };
  const extLevels = {
    stall_burst_wave: 'none', amount_tiering: 'none', same_block_buy_wave: 'none',
    insider_supply_sell: 'none', slow_grind_pump: 'none', wash_pair: 'none',
    ...(over.ext || {}),
  };
  let activityLevel = null;
  if (over.act !== undefined && over.act !== null) {
    activityLevel = typeof over.act === 'object' ? over.act : { bucket: over.act, prob: 0.8 };
  }
  return {
    phenomena, extLevels, activityLevel, bundledDominance: null,
    anchors: over.anchors || {},
  };
}

const RICH_ANCHORS = {
  sameBlockHoldPct: 42.5, equalBandHoldPct: 28.1, sameBlockHoldCircPct: 33.3,
  equalBandHoldCircPct: 57.9, buyerWalletCount: 12, washPairCount: 4, washPairSellPct: 47.29,
  washPairBuyPct: 73.42, top1HoldSupplyPct: 25.6, top1HoldCircPct: 53.4, top2HoldSupplyPct: 9.4,
  top1Top2HoldSupplyPct: 35, top1Top2FirstBuyGapSec: 1, clusterHoldSupplyPct: 14.5,
  t1PlusClusterSupplyPct: 40.1, burstMaxGapSec: 65, burstWaveBuyBnb: 1.02, burstWaveWallets: 5,
  burstWaveStartVsLaunchPct: 16.6, burstExitVsLaunchPct: 15.6, burstWaveWalletNetBnb: -0.5,
  burstWaveNetBnb: -0.4754, nearDumpQualBlocks: 1, nearDumpMinAbsorbBnb: 0.05,
  nearDumpWorstSellers: 4, nearDumpWorstSellBnb: 0.8, nearDumpWorstSecToAnchor: 8,
  nearDumpWorstSameBlkBuyBnb: 0, burstExitSegBuyBnb: 0.1, burstExitSegSellBnb: 0.4,
  burstExitSegSellPct: 80, burstWaveSegBuyBnb: 1, burstWaveSegSellBnb: 0.1,
  burstWaveSegSellPct: 9.1, burstWaveBundleMaxWallets: 0, burstWaveBundleAdjPairSum: 0,
  noBuySellPct: 5.8, noBuySellVolumePct: 2.8, insiderSellPct: 5.8, insiderSellBuyPct: 5.4,
  insiderSellWallets: 2, noBuySellWalletsExCreator: 2, noBuySellVolumePctExCreator: 2.8,
  spikeBuyPctInBurst: 99, spikeHoldPctAll: 53.8, anchorBuySellRatio: 1.08,
  exactEqualBlockBuyPct: 24.2, exactEqualBlockClusterCount: 4, exactEqualBlockMaxWallets: 2,
  pulseBlockCount: 7, pulseBlockBuyPct: 61.5, pulseMaxGapBlocks: 136, maxBlockBuyCount: 3,
  maxBlockBuyPct: 13, maxBlockPreGapSec: 1, sameAmountWalletPct: 16, creatorPeakHoldSupplyPct: 12.3,
  // 90-key 额外锁（部分会在 57 白名单被丢）
  bundleBuyPct: 82.9, pumpDumpPumps: 2, pumpDumpDumps: 1, posHolderCount: 23,
  top1Top2HoldCircPct: 76.1, top3HoldCircPct: 78.5, routerEntryBuyPct: 77.8,
  pumpStablePoints: 3, pumpStableSpanSec: 13, pumpStableR2: 0.983,
  pumpStableSlopePctPerMin: -35.54, pumpRisePerBuyBnb: -0.01, pumpSellTickCountPct: 45.5,
  burstLastGapSec: 127, burstExitWaveFromDt: 60, burstExitWaveEndDt: 64,
  burstExitWaveBuyBnb: 1, burstExitWaveWallets: 3, burstSecSinceWaveEnd: 6,
  burstWaveSellBackPct: 6.1, burstWaveWalletAvgBnb: 0.3333, burstWaveWalletMedianBnb: 0.4,
  burstPreSegBnbPerMin: 0.03, burstPreSegTicksPerMin: 1,
  clusterRoundTripPct: 93.2, clusterRoundTripSellPct: 83.1, clusterRoundTripBlocks: 8,
  postStallSpanSec: 3, postStallBuyBnb: 0.6, postStallBuyerCount: 3,
  postStallFreshBuyerPct: 66.7, postStallEqualClusterPct: 0, postStallMaxBlockBuyPct: 33.3,
};

// ───────────────────────── 1. snapshot_zeroday_66 ─────────────────────────

function buildZerodayFixtures() {
  const data = H.zerodayData();
  const rows = data.rows;
  const meta = data.tokenMeta;
  const ordered = mods().SN.buildSnapshotFromRows(rows, meta);
  const shuffled = deterministicShuffle(rows);
  const shSnap = mods().SN.buildSnapshotFromRows(shuffled, meta);
  if (JSON.stringify(ordered.derived) !== JSON.stringify(shSnap.derived)) {
    throw new Error('zeroday shuffling invariant broken');
  }
  if (Object.keys(ordered.derived).length !== 182) throw new Error('derived key count != 182');

  const ops = [];
  o(ops, 'snapshot.constants', 'zeroday_export_constants');
  o(ops, 'snapshot.build', 'zeroday_snapshot_full', { rows, tokenMeta: meta });
  o(ops, 'snapshot.buildDerived', 'zeroday_shuffled_derived', { rows: shuffled, tokenMeta: meta });
  o(ops, 'snapshot.keyOrders', 'zeroday_key_orders', { rows, tokenMeta: meta });
  o(ops, 'snapshot.buildDerived', 'zeroday_asof_40', { rows: rows.slice(0, 40), tokenMeta: meta });
  o(ops, 'snapshot.buildDerived', 'zeroday_capped_anchor_30', {
    rows: rows.slice(0, 10).concat(rows.slice(-20)), tokenMeta: meta,
    options: { capped: true, anchorTickCount: 20 },
  });
  o(ops, 'snapshot.loadFamousRoster', 'zeroday_default_roster');
  return [fx(
    'zeroday_66',
    'ZERODAY 真实 66-tick 事故现场：buildSnapshotFromRows 全量快照（ticks 15 字段/wallets 12 字段/derived 182 键）+ 乱序收敛 + 键序 + 权威锚 capped + 默认 famous 名单。',
    'test/_test_cheat_detection_lib.cjs A/B + scripts/cheat-detection/fixtures/zeroday-66.json',
    ops,
    'derived 182 键键序=spec §3.5；shuffled 输入与顺序输入 derived 逐字相同（录制器内部断言）；JSON 中 NaN 用 $jsNumber 编码。',
  )];
}

// ───────────────────────── 2. snapshot_micro_cases ─────────────────────────

function buildMicroFixtures() {
  const fixtures = [];

  // 2.1 router / outlier / 证据洞 / 导出函数边界
  {
    const c = H.microCFixture();
    const snap = mods().SN.buildSnapshotFromRows(c.rows, c.meta);
    const ops = [];
    o(ops, 'snapshot.build', 'router_outlier_build', { rows: c.rows, tokenMeta: c.meta });
    o(ops, 'snapshot.aggregateWallets', 'router_only_agg', {
      ticks: [{ i: 0, dt: 0, side: 'BUY', bnb: 1, priceBnb: null, wallet: ROUTER, block: 1, viaRouter: true, outlier: false, senderMissing: true }],
      tokenMeta: c.meta,
    });
    o(ops, 'snapshot.aggregateWallets', 'empty_agg', { ticks: [], tokenMeta: c.meta });
    o(ops, 'snapshot.computeDerived', 'computeDerived_direct_micro', {
      ticks: snap.ticks, tokenMeta: snap.tokenMeta, wallets: snap.wallets, famousRoster: null,
    });
    o(ops, 'snapshot.walletOf', 'walletOf_sender', { row: { sender_address: '0xAbC', trader_address: '0xDef' } });
    o(ops, 'snapshot.walletOf', 'walletOf_trader_fallback', { row: { sender_address: null, trader_address: '0xDef' } });
    o(ops, 'snapshot.walletOf', 'walletOf_empty_sender_fallback', { row: { sender_address: '', trader_address: '0xDef' } });
    o(ops, 'snapshot.walletOf', 'walletOf_none', { row: { sender_address: null, trader_address: null } });
    o(ops, 'snapshot.walletOf', 'walletOf_missing', { row: {} });
    o(ops, 'snapshot.isRouterWallet', 'isRouter_gmgn', { wallet: ROUTER });
    o(ops, 'snapshot.isRouterWallet', 'isRouter_second', { wallet: ROUTER_B });
    o(ops, 'snapshot.isRouterWallet', 'isRouter_upper', { wallet: ROUTER.toUpperCase() });
    o(ops, 'snapshot.isRouterWallet', 'isRouter_null', { wallet: null });
    o(ops, 'snapshot.isRouterWallet', 'isRouter_undefined', { wallet: undefined });
    o(ops, 'snapshot.routerEntryBoundary', 'router_entry_15_14_boundary');
    fixtures.push(fx('micro_router_outlier_evidence', 'router 伪钱包/outlier 双口径/证据洞（C 夹具）+ walletOf/isRouterWallet 边界 + 15/14 笔 routerEntry 恰界（9 址扩录）。', 'test/_test_cheat_detection_lib.cjs C', ops));
  }

  // 2.2 等额尘门 / churn / 等额带 / 同块簇 / 精确等额 / null 钱包 / washPair
  {
    const churnRows = [];
    let blk = 200, log = 0;
    const push = (sec, type, bnb, wallet, price = 1e-9) => {
      churnRows.push(mkRow(sec, blk, log++, type, bnb, price, { trader: wallet, sender: wallet }));
    };
    for (let i = 0; i < 3; i++) push(60 + i, 'buy', 0.0005, `0x${(0xd000 + i).toString(16)}`.padEnd(42, '0'));
    blk += 10;
    for (let i = 0; i < 3; i++) push(70 + i, 'buy', 0.05, `0x${(0xe000 + i).toString(16)}`.padEnd(42, '0'));
    blk += 10;
    for (let i = 0; i < 3; i++) push(80, 'buy', 0.1 + i * 0.01, `0x${(0xf000 + i).toString(16)}`.padEnd(42, '0'));
    blk += 10;
    push(90, 'buy', 0.2, '0x1111000000000000000000000000000000000011');
    push(149, 'sell', 0.2, '0x1111000000000000000000000000000000000011');
    push(91, 'buy', 0.2, '0x2222000000000000000000000000000000000022');
    push(151, 'sell', 0.2, '0x2222000000000000000000000000000000000022');
    push(92, 'buy', 0.25, '0x3333000000000000000000000000000000000033');

    const nearRows = [];
    const nearWallets = ['0x4444000000000000000000000000000000000044', '0x4545000000000000000000000000000000000045', '0x4646000000000000000000000000000000000046'];
    [0.33, 0.3298, 0.3302].forEach((amt, i) => {
      nearRows.push(mkRow(10 + i, 300 + i * 10, 0, 'buy', amt, 1e-9, { trader: nearWallets[i], sender: nearWallets[i] }));
    });
    nearRows.push(mkRow(50, 400, 0, 'buy', 10, 1e-9, { trader: '0x4747000000000000000000000000000000000047', sender: '0x4747000000000000000000000000000000000047' }));

    const exactRows = [
      mkRow(10, 500, 0, 'buy', 0.06154, 1e-9, { trader: '0xea01', sender: '0xea01' }),
      mkRow(10, 500, 1, 'buy', 0.06155, 1e-9, { trader: '0xea02', sender: '0xea02' }),
    ];
    const exactBoundaryRows = [
      mkRow(10, 501, 0, 'buy', 0.06154, 1e-9, { trader: '0xeb01', sender: '0xeb01' }),
      mkRow(10, 501, 1, 'buy', 0.06154, 1e-9, { trader: '0xeb02', sender: '0xeb02' }),
      mkRow(10, 501, 2, 'buy', 0.06155, 1e-9, { trader: '0xeb03', sender: '0xeb03' }),
    ];

    const nullSameBlock = [
      mkRow(10, 5, 0, 'buy', 0.2, 1e-9, { trader: null, sender: null }),
      mkRow(10, 5, 1, 'buy', 0.2, 1e-9, { trader: null, sender: null }),
      mkRow(10, 5, 2, 'buy', 0.2, 1e-9, { trader: null, sender: null }),
    ];
    const nullEqual = [
      mkRow(10, 1, 0, 'buy', 0.05, 1e-9, { trader: null, sender: null }),
      mkRow(11, 2, 0, 'buy', 0.05, 1e-9, { trader: null, sender: null }),
      mkRow(12, 3, 0, 'buy', 0.05, 1e-9, { trader: null, sender: null }),
    ];
    const noBlockWash = [
      mkRow(10, null, 1, 'sell', 0.2, 1e-9, { trader: '0xbbbb000000000000000000000000000000000002', sender: '0xbbbb000000000000000000000000000000000002' }),
      mkRow(10, null, 2, 'buy', 0.2, 1e-9, { trader: '0xcccc000000000000000000000000000000000003', sender: '0xcccc000000000000000000000000000000000003' }),
    ];

    const ops = [];
    o(ops, 'snapshot.build', 'equal_dust_churn_build', { rows: churnRows, tokenMeta: { ...MICRO_META, createdAt: null } });
    o(ops, 'snapshot.build', 'equal_band_near_build', { rows: nearRows, tokenMeta: MICRO_META });
    o(ops, 'snapshot.build', 'exact_equal_rounding_split', { rows: exactRows, tokenMeta: MICRO_META });
    o(ops, 'snapshot.build', 'exact_equal_rounding_boundary', { rows: exactBoundaryRows, tokenMeta: MICRO_META });
    o(ops, 'snapshot.build', 'null_wallet_same_block', { rows: nullSameBlock, tokenMeta: MICRO_META });
    o(ops, 'snapshot.build', 'null_wallet_equal', { rows: nullEqual, tokenMeta: MICRO_META });
    o(ops, 'snapshot.build', 'wash_pair_fixture', { rows: H.washRowsFixture(), tokenMeta: MICRO_META });
    o(ops, 'snapshot.build', 'wash_pair_no_block', { rows: noBlockWash, tokenMeta: MICRO_META });
    fixtures.push(fx('micro_equal_dust_churn_band', '等额尘门/churn 59·60 边界/等额带 0.33±0.2/精确等额 toFixed(4) 0.06154·0.06155/null-wallet 簇/washPair 贪心未舍入。', 'test/_test_cheat_detection_lib.cjs D + wash 段', ops, '同块簇/等额簇 wallets Set 把 null 钱包计 1（保留 JS 口径）；exactEqualBlock 显式跳过 null。'));
  }

  // 2.3 dt/gap/avg/baseMs=NaN
  {
    const rowsSameSec = [
      mkRow(0, 1, 0, 'buy', 0.1, 1e-9, { trader: '0xaa01', sender: '0xaa01' }),
      mkRow(0, 2, 0, 'buy', 0.1, 1e-9, { trader: '0xaa02', sender: '0xaa02' }),
    ];
    const rowsAvgDenom = [
      mkRow(0, 1, 0, 'buy', 0.1, 1e-9, { trader: '0xab01', sender: '0xab01', block_time: 'garbage' }),
      mkRow(1, 2, 0, 'buy', 0.1, 1e-9, { trader: '0xab02', sender: '0xab02' }),
      mkRow(2, 3, 0, 'buy', 0.1, 1e-9, { trader: '0xab03', sender: '0xab03' }),
    ];
    const rowsDtRound = [
      mkRow(0, 1, 0, 'buy', 0.1, 1e-9, { trader: '0xac01', sender: '0xac01' }),
      mkRow(0, 2, 0, 'buy', 0.1, 1e-9, { trader: '0xac02', sender: '0xac02', block_time: new Date(T0 + 1500).toISOString() }),
    ];
    const baseNaNMeta = { address: '0xnan', symbol: 'NAN', name: 'NaN', platform: 'flap', quoteToken: null, creatorAddress: null };
    const baseNaNMetaWithGarbage = { ...baseNaNMeta, createdAt: 'garbage' };
    const rowsBaseNaN = [
      mkRow(0, 1, 0, 'buy', 0.1, 1e-9, { trader: '0xad01', sender: '0xad01', block_time: 'garbage' }),
      mkRow(1, 2, 0, 'buy', 0.1, 3e-9, { trader: '0xad02', sender: '0xad02' }),
      mkRow(2, 3, 0, 'buy', 0.1, 3e-9, { trader: '0xad03', sender: '0xad03' }),
    ];
    const rowsAllGarbage = [
      mkRow(0, 1, 0, 'buy', 0.1, 1e-9, { trader: '0xae01', sender: '0xae01', block_time: 'garbage' }),
      mkRow(1, 2, 0, 'buy', 0.1, 1e-9, { trader: '0xae02', sender: '0xae02', block_time: 'garbage' }),
      mkRow(2, 3, 0, 'buy', 0.1, 1e-9, { trader: '0xae03', sender: '0xae03', block_time: 'garbage' }),
    ];
    const ops = [];
    o(ops, 'snapshot.build', 'gap_all_zero', { rows: rowsSameSec, tokenMeta: MICRO_META });
    o(ops, 'snapshot.build', 'avg_denominator_dt_null', { rows: rowsAvgDenom, tokenMeta: MICRO_META });
    o(ops, 'snapshot.build', 'dt_round_1_5_to_2', { rows: rowsDtRound, tokenMeta: MICRO_META });
    o(ops, 'snapshot.build', 'baseMs_nan_no_created', { rows: rowsBaseNaN, tokenMeta: baseNaNMeta });
    o(ops, 'snapshot.build', 'baseMs_nan_garbage_created', { rows: rowsBaseNaN, tokenMeta: baseNaNMetaWithGarbage });
    o(ops, 'snapshot.build', 'all_timestamps_invalid', { rows: rowsAllGarbage, tokenMeta: { ...MICRO_META, createdAt: 'garbage' } });
    // anchorTickCount / capped 边界
    o(ops, 'snapshot.build', 'anchor_count_string', { rows: rowsSameSec, tokenMeta: MICRO_META, options: { anchorTickCount: '5' } });
    o(ops, 'snapshot.build', 'anchor_count_nan', { rows: rowsSameSec, tokenMeta: MICRO_META, options: { anchorTickCount: NaN } });
    o(ops, 'snapshot.build', 'anchor_count_null', { rows: rowsSameSec, tokenMeta: MICRO_META, options: { anchorTickCount: null } });
    o(ops, 'snapshot.build', 'anchor_count_zero_neg', { rows: rowsSameSec, tokenMeta: MICRO_META, options: { anchorTickCount: 0 } });
    o(ops, 'snapshot.build', 'anchor_count_neg', { rows: rowsSameSec, tokenMeta: MICRO_META, options: { anchorTickCount: -3 } });
    o(ops, 'snapshot.build', 'capped_truthy_not_true', { rows: rowsSameSec, tokenMeta: MICRO_META, options: { capped: 1 } });
    o(ops, 'snapshot.build', 'capped_true', { rows: rowsSameSec, tokenMeta: MICRO_META, options: { capped: true } });
    // 边缘值：缺字段/字符串 outlier/-0/NaN
    const edgeRows = [
      mkRow(0, 1, 0, 'buy', -0, NaN, {
        trader: undefined, sender: undefined, tok: undefined, quote: undefined,
        block_time: AT(0), txHash: undefined,
      }),
      mkRow(1, 2, 0, 'sell', 0.1, null, {
        trader: null, sender: null, outlier: false, block_time: AT(1),
      }),
      mkRow(2, 3, 0, 'buy', NaN, null, {
        trader: '0xaf02', sender: '0xaf02', block_time: AT(2), outlier: false,
      }),
      mkRow(3, 4, 0, 'buy', 0.2, 2e-9, {
        trader: '0xaf01', sender: '0xaf01', block_time: AT(3), outlier: false,
      }),
    ];
    edgeRows[1].price_outlier = 'true'; // 字符串 truthy —— outlier 严格 === true → false
    o(ops, 'snapshot.build', 'edge_values_mixed', { rows: edgeRows, tokenMeta: MICRO_META });
    const edgeRows2 = [
      mkRow(0, 1, 0, 'buy', 0.1, 1e-9, { trader: '0xaf03', sender: '0xaf03', block_time: AT(0) }),
      mkRow(1, 2, 0, 'buy', 0.1, NaN, { trader: '0xaf04', sender: '0xaf04', block_time: AT(1), outlier: false }),
      mkRow(2, 3, 0, 'sell', 0.05, NaN, { trader: '0xaf03', sender: '0xaf03', block_time: AT(2), outlier: false }),
    ];
    o(ops, 'snapshot.build', 'edge_price_nan', { rows: edgeRows2, tokenMeta: MICRO_META });
    fixtures.push(fx('micro_gap_avg_dt_edges', '全 0 gap / avg 分母含 dt=null 行 / dt 1.5 取整 2 / baseMs=NaN quirk（$jsNumber NaN 穿透）/ 全非法时间戳 / 权威锚与 capped 边界 / 字符串 outlier·-0·NaN 边缘。', 'test/_test_cheat_detection_lib.cjs D/G7 + spec §3.2/§3.4.6/§10', ops, 'baseMs=NaN 时 dt=[null,NaN,NaN] 与派生的 NaN 均以 $jsNumber 编码（不得用 JSON null 代替）。'));
  }

  // 2.4 priceArc / launch / pumpStable / pumpDumps / nearDump / postStall
  {
    const arcRows = [
      mkRow(0, 1, 0, 'buy', 0.1, 0, { trader: '0xb001', sender: '0xb001' }),
      mkRow(1, 2, 0, 'buy', 0.1, 2e-9, { trader: '0xb002', sender: '0xb002' }),
      mkRow(2, 3, 0, 'sell', 0.1, 9.9e-7, { trader: '0xb001', sender: '0xb001', outlier: true }),
    ];
    const flatRows = [];
    for (let i = 0; i < 5; i++) flatRows.push(mkRow(i * 10, 700 + i, 0, 'buy', 0.1, 1e-9, { trader: `0xpf0${i}`, sender: `0xpf0${i}` }));
    const postStallNoBuy = [
      mkRow(0, 100, 0, 'buy', 0.1, 1e-9, { trader: '0xaa01', sender: '0xaa01' }),
      mkRow(5, 101, 0, 'buy', 0.1, 1e-9, { trader: '0xb1', sender: '0xb1' }),
      mkRow(360, 500, 0, 'sell', 0.1, 1e-9, { trader: '0xbb1', sender: '0xbb1' }),
      mkRow(361, 501, 0, 'sell', 0.1, 1e-9, { trader: '0xbb2', sender: '0xbb2' }),
    ];
    const ops = [];
    o(ops, 'snapshot.build', 'priceArc_zero_outlier', { rows: arcRows, tokenMeta: MICRO_META });
    o(ops, 'snapshot.build', 'pumpStable_linear_5', { rows: H.pumpStableLinearRows(), tokenMeta: MICRO_META });
    o(ops, 'snapshot.build', 'pumpStable_flat', { rows: flatRows, tokenMeta: MICRO_META });
    const pdCases = [
      ['pumpDumps_sharp', [100, 105, 100.5, 101, 100.2], undefined],
      ['pumpDumps_zigzag', [100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 110, 100, 110, 100], undefined],
      ['pumpDumps_single', [100], undefined],
      ['pumpDumps_two', [100, 101], undefined],
      ['pumpDumps_flat3', [100, 100, 100], undefined],
      ['pumpDumps_opts_override', [100, 103, 100.5, 104, 100.2], { minPct: 2, sigmaMult: 0.5 }],
      ['pumpDumps_nonpositive', [0, 0, 0], undefined],
      ['pumpDumps_null', null, undefined],
      ['pumpDumps_empty_opts', [100, 100, 100], {}],
      ['pumpDumps_invalid_opts', [100, 103, 100.5, 104, 100.2], { minPct: -1, sigmaMult: 0 }],
    ];
    for (const [id, prices, opts] of pdCases) {
      o(ops, 'snapshot.countPumpDumps', id, opts === undefined ? { prices } : { prices, opts });
    }
    o(ops, 'snapshot.build', 'nearDump_boundary', { rows: H.nearDumpRows(), tokenMeta: MICRO_META });
    o(ops, 'snapshot.build', 'postStall_350s', { rows: H.postStallRows(), tokenMeta: MICRO_META });
    o(ops, 'snapshot.build', 'postStall_no_seg_buy', { rows: postStallNoBuy, tokenMeta: MICRO_META });
    // launch 地板低开：平台 flap 常量 vs minRel；burst8 价格改 1e-8（高于常量 → launch=常量）
    const highPriceRows = H.burst8Rows().map((r) => ({ ...r, price_bnb: 1e-8 }));
    o(ops, 'snapshot.pickDerived', 'burst_launch_const_anchor', {
      rows: highPriceRows, tokenMeta: MICRO_META,
      keys: ['burstWaveStartVsLaunchPct', 'burstExitVsLaunchPct', 'athVsLaunchPct'],
    });
    const lowPriceRows = H.burst8Rows().map((r) => ({ ...r, price_bnb: 1e-9 }));
    o(ops, 'snapshot.pickDerived', 'burst_launch_floor_minrel', {
      rows: lowPriceRows,
      tokenMeta: { ...MICRO_META, createdAt: AT(0) },
      keys: ['burstWaveStartVsLaunchPct', 'burstExitVsLaunchPct', 'athVsLaunchPct'],
    });
    const explicitLaunchRows = H.burst8Rows().map((r) => ({ ...r, price_bnb: 1e-8 }));
    o(ops, 'snapshot.pickDerived', 'burst_launch_explicit_meta', {
      rows: explicitLaunchRows,
      tokenMeta: { ...MICRO_META, launchPriceBnb: 1e-7, createdAt: AT(0) },
      keys: ['burstWaveStartVsLaunchPct', 'burstExitVsLaunchPct', 'athVsLaunchPct'],
    });
    fixtures.push(fx('micro_price_launch_pump', 'priceArc 零价/outlier / athVsLaunch 地板 / pumpStable 线性 5 点与 flat / countPumpDumps 表 / nearDump 0.05 恰线 / postStall 350s 与无段内买入 / launch 地板锚分支。', 'test/_test_cheat_detection_lib.cjs G + spec §3.4.12-13/§10', ops));
  }

  // 2.5 burst 族
  {
    const pureSell = [
      mkRow(0, 1000, 0, 'buy', 0.2, 1e-9, { trader: '0xdddd0000000000000000000000000000000000d1', sender: '0xdddd0000000000000000000000000000000000d1' }),
      mkRow(10, 1001, 0, 'buy', 0.2, 1e-9, { trader: '0xeeee0000000000000000000000000000000000e1', sender: '0xeeee0000000000000000000000000000000000e1' }),
      mkRow(20, 1002, 0, 'buy', 0.2, 1e-9, { trader: '0xffff0000000000000000000000000000000000f1', sender: '0xffff0000000000000000000000000000000000f1' }),
      mkRow(60, 1003, 0, 'sell', 0.5, 1e-9, { trader: '0xdddd0000000000000000000000000000000000d1', sender: '0xdddd0000000000000000000000000000000000d1' }),
      mkRow(61, 1004, 0, 'sell', 0.1, 1e-9, { trader: '0xeeee0000000000000000000000000000000000e1', sender: '0xeeee0000000000000000000000000000000000e1' }),
    ];
    const nullWallet = [
      mkRow(0, 1000, 0, 'buy', 0.2, 1e-9, { trader: '0xdddd0000000000000000000000000000000000d1', sender: '0xdddd0000000000000000000000000000000000d1' }),
      mkRow(10, 1001, 0, 'buy', 0.2, 1e-9, { trader: '0xeeee0000000000000000000000000000000000e1', sender: '0xeeee0000000000000000000000000000000000e1' }),
      mkRow(20, 1002, 0, 'buy', 0.2, 1e-9, { trader: '0xffff0000000000000000000000000000000000f1', sender: '0xffff0000000000000000000000000000000000f1' }),
      mkRow(60, 1003, 0, 'buy', 0.5, 1e-9, { trader: null, sender: null }),
      mkRow(61, 1004, 0, 'buy', 0.4, 1e-9, { trader: null, sender: null }),
    ];
    const BURST_KEYS = [
      'burstLastGapSec', 'burstExitWaveFromDt', 'burstExitWaveEndDt', 'burstExitWaveBuyBnb',
      'burstExitWaveWallets', 'burstSecSinceWaveEnd', 'burstWaveWalletNetBnb', 'burstWaveSellBackPct',
      'burstWaveNetBnb', 'burstWaveWalletAvgBnb', 'burstWaveWalletMedianBnb',
      'burstExitSegBuyBnb', 'burstExitSegSellBnb', 'burstExitSegSellPct',
      'burstWaveSegBuyBnb', 'burstWaveSegSellBnb', 'burstWaveSegSellPct', 'burstSecSinceSegEnd',
      'burstPreSegTicksPerMin', 'burstPreSegBnbPerMin', 'burstWaveBundleMaxWallets', 'burstWaveBundleAdjPairSum',
    ];
    const SR9 = [
      'stallRestartExitSide', 'stallRestartExitBnb', 'stallRestartExitToAnchorSec', 'stallRestartWaveRows',
      'stallRestartEarlyWallets', 'stallRestartVolPreBnb', 'stallRestartHolders', 'stallRestartBuyers',
      'stallRestartRetention',
    ];
    const ops = [];
    o(ops, 'snapshot.pickDerived', 'burst8_full_family', { rows: H.burst8Rows(), tokenMeta: MICRO_META, keys: BURST_KEYS });
    o(ops, 'snapshot.pickDerived', 'burst8_stall_restart_nine', { rows: H.burst8Rows(), tokenMeta: MICRO_META, keys: SR9 });
    o(ops, 'snapshot.pickDerived', 'burst_exit_single_tick', { rows: H.c71aRows(), tokenMeta: MICRO_META, keys: BURST_KEYS });
    o(ops, 'snapshot.pickDerived', 'burst_pure_sell_window', { rows: pureSell, tokenMeta: MICRO_META, keys: BURST_KEYS });
    o(ops, 'snapshot.pickDerived', 'burst_all_null_wallet_buy_window', { rows: nullWallet, tokenMeta: MICRO_META, keys: BURST_KEYS });
    o(ops, 'snapshot.pickDerived', 'burst8_wave_bundle_wallets', {
      rows: H.burst8Rows().map((r, i) => ({ ...r, block_number: 2000 + Math.floor(i / 2) })),
      tokenMeta: MICRO_META,
      keys: ['burstWaveBundleMaxWallets', 'burstWaveBundleAdjPairSum', 'burstLastGapSec'],
    });
    fixtures.push(fx('micro_burst_family', 'burst 合成 8 行全键 / 出口孤笔 10 键 null / 纯卖窗 / 全 null-wallet 买窗（EndDt=61/BuyBnb=0.9/Wallets=0）/ stallRestart 九键 / 捆绑收割两键。', 'spec §3.4.7/§10 + test/_test_cheat_detection_lib.cjs G9', ops, 'burst 钱包分配=d/e/f（QA 复现 spec 数值）；出口孤笔仅波族 10 键 null，LastGap/SR* 保留。'));
  }

  // 2.6 famous
  {
    const FAM = '0xfafa000000000000000000000000000000000001';
    const FAM2 = '0xfafa000000000000000000000000000000000002';
    const w1 = '0xd111000000000000000000000000000000000011';
    const w2 = '0xd222000000000000000000000000000000000022';
    const w3 = '0xd333000000000000000000000000000000000033';
    let iblk = 900, ilog = 0;
    const mkF = (sec, type, bnb, sender) => mkRow(sec, iblk++, ilog++, type, bnb, 1e-9, { sender, trader: sender });
    const i1rows = [mkF(5, 'buy', 0.3, w3), mkF(10, 'buy', 0.6, FAM), mkF(10, 'buy', 0.3, w1), mkF(70, 'buy', 0.3, w2), mkF(80, 'buy', 0.3, w3)];
    const i1brows = [mkF(10, 'buy', 0.5, FAM), mkF(11, 'buy', 0.1, w1), mkF(12, 'buy', 0.1, w2), mkF(13, 'buy', 0.1, w3), mkF(14, 'buy', 0.1, '0xd444000000000000000000000000000000000044'), mkF(15, 'buy', 0.1, '0xd555000000000000000000000000000000000055')];
    const i1crows = [mkF(10, 'buy', 0.5, FAM), mkF(71, 'buy', 0.5, w2)];
    const i2rows = [mkF(10, 'buy', 0.6, FAM), mkF(71, 'buy', 0.6, w2)];
    const i3rows = [mkF(10, 'buy', 0.3, FAM), mkF(12, 'buy', 0.3, w1), mkF(75, 'buy', 0.9, w3)];
    const i4rows = [mkF(10, 'buy', 0.5, FAM), mkF(20, 'sell', 0.5, FAM), mkF(75, 'buy', 0.6, w3)];
    const i5arows = [mkF(10, 'buy', 0.5, w3)];
    const i5crows = [mkF(10, 'buy', 0.5, FAM), mkF(20, 'sell', 0.5, FAM)];
    const i6rows = [mkF(10, 'buy', 0.3, FAM), mkF(11, 'buy', 0.9, FAM2), mkF(30, 'buy', 0.3, w3)];
    const roster = [FAM];
    const roster2 = [FAM, FAM2];
    const ops = [];
    const add = (id, rows, r) => o(ops, 'snapshot.buildDerived', id, { rows, tokenMeta: MICRO_META, options: { famousRoster: r } });
    add('famous_i1_high', i1rows, roster);
    add('famous_i1b_dispersed', i1brows, roster);
    add('famous_i1c_no_follower', i1crows, roster);
    add('famous_i2_window_boundary_61s', i2rows, roster);
    add('famous_i3_mid', i3rows, roster);
    add('famous_i4_low_zero', i4rows, roster);
    add('famous_i5a_no_hit', i5arows, roster);
    add('famous_i5b_roster_null', i5arows, null);
    add('famous_i5b_roster_empty', i5arows, []);
    add('famous_i5c_pos_total_zero', i5crows, roster);
    add('famous_i6_two_famous', i6rows, roster2);
    o(ops, 'snapshot.loadFamousRoster', 'famous_default_roster');
    fixtures.push(fx('micro_famous', 'famous 单极控盘锚族（I1-I6）：high/mid/low 恰线、跟单 60s 窗边界、roster null/空、posTotal=0、双著名。', 'test/_test_cheat_detection_lib.cjs I', ops));
  }

  // 2.7 spike 尖刺族
  {
    const SP = ['0x1001', '0x1002', '0x1003', '0x1004', '0x1005'];
    const splitRows = [
      mkRow(0, 100, 0, 'buy', 0.1, 1e-9, { trader: SP[0], sender: SP[0] }),
      mkRow(90, 101, 0, 'buy', 0.1, 1e-9, { trader: SP[1], sender: SP[1] }),
      mkRow(90, 102, 0, 'buy', 0.2, 1e-9, { trader: SP[2], sender: SP[2] }),
      mkRow(91, 103, 0, 'buy', 0.2, 1e-9, { trader: SP[3], sender: SP[3] }),
      mkRow(92, 104, 0, 'buy', 0.05, 1e-9, { trader: SP[4], sender: SP[4] }),
    ];
    const noSplitRows = [
      mkRow(0, 100, 0, 'buy', 0.1, 1e-9, { trader: SP[0], sender: SP[0] }),
      mkRow(1, 101, 0, 'buy', 0.1, 1e-9, { trader: SP[1], sender: SP[1] }),
      mkRow(2, 102, 0, 'buy', 0.2, 1e-9, { trader: SP[2], sender: SP[2] }),
      mkRow(2, 103, 0, 'buy', 0.2, 1e-9, { trader: SP[3], sender: SP[3] }),
      mkRow(20, 104, 0, 'buy', 0.05, 1e-9, { trader: SP[4], sender: SP[4] }),
    ];
    const SP_KEYS = ['spikePreGapSec', 'spikeClusterSplit', 'spikeClusterN', 'spikeClusterSpanSec', 'spikeClusterBuyBnb', 'spikeBuyBnb', 'spikeBuyN', 'spikeWallets', 'spikeFromDt', 'spikeToDt', 'spikePosPct', 'spikeBuyPctInBurst', 'spikePosNetBnb', 'spikeHoldPctAll'];
    const ops = [];
    o(ops, 'snapshot.pickDerived', 'spike_cluster_split_gap90', { rows: splitRows, tokenMeta: MICRO_META, keys: SP_KEYS });
    o(ops, 'snapshot.pickDerived', 'spike_no_split_gap20', { rows: noSplitRows, tokenMeta: MICRO_META, keys: SP_KEYS });
    fixtures.push(fx('micro_spike_family', 'burst 尖刺族（spike* 14 键）：gap≥60 簇切分 / 不切分；最密 3s 窗买额+钱包数择优；posNet 折算与 PosPct；D3.76 退役后纯观察留档。', 'spec §3.4.8 + test/_test_cheat_detection_lib.cjs（ZERODAY spike 值亦在 snapshot_zeroday_66）', ops));
  }

  return fixtures;
}

// ───────────────────────── 3. state_builder ─────────────────────────

function buildStateFixtures() {
  const fixtures = [];
  const z = H.zerodayData();
  const singleMeta = {
    address: '0xst1', symbol: 'ST1', name: 'State Token', platform: 'flap', quoteToken: null,
    createdAt: AT(0), creatorAddress: '0xaaaa000000000000000000000000000000000001',
    totalSupply: 1e9, createTxHash: '0xabcdef0123456789',
  };
  const singleRows = [mkRow(0, 10, 0, 'buy', 0.1, 1e-9, { trader: '0xaaaa000000000000000000000000000000000001', sender: '0xaaaa000000000000000000000000000000000001', txHash: '0xabcdef0123456789', tok: 1000 })];

  // 400 tick
  const manyRows = [];
  for (let i = 0; i < 400; i++) {
    manyRows.push(mkRow(i, 1000 + Math.floor(i / 3), i % 3, i % 4 === 3 ? 'sell' : 'buy', 0.01, 1e-9,
      { trader: `0x${(0xa0000 + (i % 50)).toString(16)}`.padEnd(42, '0') }));
  }
  // 50 wallets
  const fiftyRows = [];
  for (let i = 0; i < 50; i++) {
    fiftyRows.push(mkRow(i, 2000 + i, 0, 'buy', 0.01 + i * 0.001, 1e-9,
      { trader: `0x${(0xb000 + i).toString(16)}`.padEnd(42, '0'), sender: `0x${(0xb000 + i).toString(16)}`.padEnd(42, '0') }));
  }
  const capRows = z.rows.slice(0, 10).concat(z.rows.slice(-20));
  const microC = H.microCFixture();

  const ops1 = [
    { op: 'state.constants', expectId: 'state_constants', input: {} },
    { op: 'state.fmtTable', expectId: 'state_fmt_table', input: { cases: [
      { fn: 'fmtBnb', value: null }, { fn: 'fmtBnb', value: undefined }, { fn: 'fmtBnb', value: 0.1 },
      { fn: 'fmtBnb', value: 0.01 }, { fn: 'fmtBnb', value: 0.009999 }, { fn: 'fmtBnb', value: 0.0001 },
      { fn: 'fmtBnb', value: 0 }, { fn: 'fmtBnb', value: -1 }, { fn: 'fmtBnb', value: NaN },
      { fn: 'fmtBnbFine', value: null }, { fn: 'fmtBnbFine', value: undefined }, { fn: 'fmtBnbFine', value: 0.0001 },
      { fn: 'fmtBnbFine', value: 0.00009999 }, { fn: 'fmtBnbFine', value: 0.5 }, { fn: 'fmtBnbFine', value: 0 },
      { fn: 'fmtPrice', value: null }, { fn: 'fmtPrice', value: undefined }, { fn: 'fmtPrice', value: 2e-9 },
      { fn: 'fmtPrice', value: 1e-9 }, { fn: 'fmtPrice', value: 6.467e-9 }, { fn: 'fmtPrice', value: 0 },
      { fn: 'shortWallet', value: null }, { fn: 'shortWallet', value: undefined }, { fn: 'shortWallet', value: '' },
      { fn: 'shortWallet', value: '0x123' }, { fn: 'shortWallet', value: '0x8eda8b7b24130a1d4f2b8ab2cfdec41fd2e5482c' },
      { fn: 'fmtDt', value: null }, { fn: 'fmtDt', value: undefined }, { fn: 'fmtDt', value: 0 },
      { fn: 'fmtDt', value: 5 }, { fn: 'fmtDt', value: -1 }, { fn: 'fmtDt', value: NaN },
    ] } },
    { op: 'state.build', expectId: 'state_zeroday', input: { rows: z.rows, tokenMeta: z.tokenMeta } },
    { op: 'state.build', expectId: 'state_single_tick', input: { rows: singleRows, tokenMeta: singleMeta } },
    { op: 'state.build', expectId: 'state_quote_first_tick_unresolved_outlier', input: {
      rows: microC.rows,
      tokenMeta: { ...microC.meta, createdAt: null, quoteToken: '0x5555', name: 'Micro' },
    } },
    { op: 'state.build', expectId: 'state_wash_pair_row', input: { rows: H.washRowsFixture(), tokenMeta: MICRO_META } },
    { op: 'state.build', expectId: 'state_capped_authoritative_anchor', input: { rows: capRows, tokenMeta: z.tokenMeta, options: { capped: true, anchorTickCount: 20 } } },
    { op: 'state.build', expectId: 'state_many_400_ticks', input: { rows: manyRows, tokenMeta: MICRO_META } },
    { op: 'state.build', expectId: 'state_wallets_50_truncate', input: { rows: fiftyRows, tokenMeta: MICRO_META } },
    { op: 'state.build', expectId: 'state_hardcap_name_30000', input: { rows: z.rows, tokenMeta: { ...z.tokenMeta, name: 'X'.repeat(30000) } } },
    { op: 'state.build', expectId: 'state_burst_exit_single_tick_marker', input: { rows: H.c71aRows(), tokenMeta: MICRO_META } },
    { op: 'state.build', expectId: 'state_burst_full_family', input: { rows: H.burst8Rows(), tokenMeta: MICRO_META } },
  ];
  fixtures.push(fx('state_builder_cases', 'buildCheatState 全量：ZERODAY state 逐字（8942 chars）/单 tick/quote+first_tick 警告+UNRESOLVED*+OUTLIER/同块对敲行/capped 权威锚/400 tick 截断 300 行/50 wallet 截断 40 行/name 30000 硬帽 20048/出口孤笔分支/格式函数真值表。', 'test/_test_cheat_detection_lib.cjs E + spec §4/§13 #3', ops1));

  const exactStateRows = [
    mkRow(10, 900, 0, 'buy', 0.05, 1e-9, { trader: '0xee01', sender: '0xee01' }),
    mkRow(10, 900, 1, 'buy', 0.05, 1e-9, { trader: '0xee02', sender: '0xee02' }),
    mkRow(10, 900, 2, 'buy', 0.05, 1e-9, { trader: '0xee03', sender: '0xee03' }),
  ];
  const ops2 = [
    { op: 'state.build', expectId: 'state_pump_stable_row', input: { rows: H.pumpStableLinearRows(), tokenMeta: MICRO_META } },
    { op: 'state.build', expectId: 'state_near_dump_row', input: { rows: H.nearDumpRows(), tokenMeta: MICRO_META } },
    { op: 'state.build', expectId: 'state_post_stall_row', input: { rows: H.postStallRows(), tokenMeta: MICRO_META } },
    { op: 'state.build', expectId: 'state_exact_equal_row', input: { rows: exactStateRows, tokenMeta: MICRO_META } },
    { op: 'state.build', expectId: 'state_empty_rows', input: { rows: [], tokenMeta: MICRO_META } },
    // QA B2: Math.max(0, Math.round(NaN)) = NaN → 首卖距首买 NaN 秒
    { op: 'state.build', expectId: 'state_hold_sec_nan', input: {
      rows: [
        mkRow(0, 1, 0, 'buy', 0.1, 1e-9, { block_time: 'bad', trader: '0xbbbb000000000000000000000000000000000001', sender: '0xbbbb000000000000000000000000000000000001', tok: 100 }),
        mkRow(1, 2, 0, 'buy', 0.2, 1e-9, { trader: '0xaaaa000000000000000000000000000000000001', sender: '0xaaaa000000000000000000000000000000000001', tok: 100 }),
        mkRow(2, 3, 0, 'sell', 0.05, 1e-9, { trader: '0xaaaa000000000000000000000000000000000001', sender: '0xaaaa000000000000000000000000000000000001', tok: 50 }),
      ],
      tokenMeta: { address: '0xnh', symbol: 'NH', name: 'NaNHold', platform: 'flap', createdAt: null, totalSupply: 1e9, creatorAddress: null },
    } },
    // QA B3: non-number bnb_amount → JS TypeError x.toFixed is not a function
    { op: 'state.build', expectId: 'state_string_bnb_throws', input: {
      rows: [
        mkRow(0, 10, 0, 'buy', '0.1', 1e-9, { trader: '0xaaaa000000000000000000000000000000000001', sender: '0xaaaa000000000000000000000000000000000001', tok: 100 }),
      ],
      tokenMeta: { ...MICRO_META, address: '0xsb', symbol: 'SB', name: 'StrBnb' },
    } },
    // B3 direct toFixed expression label (d.top1BuyPct.toFixed)
    { op: 'state.buildSnapshot', expectId: 'state_buildSnapshot_top1_string_throws', input: {
      snapshot: {
        tokenMeta: { address: '0xs1', symbol: 'S1', name: 'StrTop1', platform: 'flap', createdAt: null, creatorAddress: null },
        anchor: { tickCount: 2 }, capped: false, ticks: [], wallets: [],
        derived: { totalBuyBnb: 0.1, totalSellBnb: 0.2, buyN: 1, sellN: 1, walletCount: 1, top1BuyPct: 'abc' },
      },
    } },
    { op: 'state.fmtSingle', expectId: 'state_fmtSingle_bnb_string_throws', input: { fn: 'fmtBnb', value: '0.1' } },
    { op: 'state.fmtSingle', expectId: 'state_fmtSingle_bnbFine_string_throws', input: { fn: 'fmtBnbFine', value: '0.1' } },
    { op: 'state.fmtSingle', expectId: 'state_fmtSingle_bnbFine_object_throws', input: { fn: 'fmtBnbFine', value: {} } },
    { op: 'state.fmtSingle', expectId: 'state_fmtSingle_price_string_throws', input: { fn: 'fmtPrice', value: '0.1' } },
  ];
  fixtures.push(fx('state_precomputed_branches', 'buildCheatState 条件 PRECOMPUTED 分支：pump 稳定段 / nearDump 贴锚砸出 / postStall 断流重启段 / 精确等额同块 / 空行（价格拱缺失占位）。', 'spec §4.2 + §13 #3', ops2));
  return fixtures;
}

// ───────────────────────── 4. mapper_observation ─────────────────────────

function buildMapperFixtures() {
  const fixtures = [];
  const normalAnswers = H.mkAnswers({
    equal_amount_split: H.phAns('strong'), coordinated_sell_back: H.phAns('weak'),
    sell_dispersion: H.phAns('moderate'), stall_burst_wave: H.sbwAns('burst'),
    amount_tiering: H.phAns('moderate'), same_block_buy_wave: H.phAns('weak'),
    insider_supply_sell: H.phAns('strong'), slow_grind_pump: H.phAns('moderate'),
    wash_pair: H.phAns('strong'), activity_level: H.actAns('high'),
  });
  const ops1 = [
    { op: 'mapper.constants', expectId: 'mapper_constants', input: {} },
    { op: 'mapper.buildObservation', expectId: 'mapper_normal', input: { answers: normalAnswers, anchors: RICH_ANCHORS } },
    { op: 'mapper.keyOrders', expectId: 'mapper_key_orders', input: { answers: normalAnswers, anchors: RICH_ANCHORS } },
    { op: 'mapper.buildObservation', expectId: 'mapper_minimal_phenomena_only', input: {
      answers: { equal_amount_split: H.phAns('none'), coordinated_sell_back: H.phAns('none'), sell_dispersion: H.phAns('none') },
    } },
    { op: 'mapper.buildObservation', expectId: 'mapper_empty_anchors_default', input: { answers: normalAnswers } },
    { op: 'mapper.buildObservation', expectId: 'mapper_retired_ext_ignored', input: {
      answers: {
        ...normalAnswers,
        holdings_balance: { type: 'choice', probabilities: { strong: 1 } },
        burst_spike_concentration: { type: 'choice', probabilities: { low: 1 } },
        strong_backer_pressure: { type: 'choice', probabilities: { weird: 1 } },
        bundled_trade_dominance: { type: 'choice', probabilities: { ultra: 1 } },
      },
    } },
    { op: 'mapper.readActivityLevel', expectId: 'read_activity_empty', input: { answers: {} } },
    { op: 'mapper.readStallBurst', expectId: 'read_stall_burst_empty', input: { answers: {} } },
    { op: 'mapper.readPhenomenon', expectId: 'read_phenomenon_eq', input: { answers: normalAnswers, id: 'equal_amount_split' } },
    { op: 'mapper.readPhenomenon', expectId: 'read_phenomenon_missing', input: { answers: {}, id: 'equal_amount_split' } },
  ];
  fixtures.push(fx('mapper_observation_normal', 'buildObservation 正常组装：3 phenomena + 6 ext + activity + bundledDominance=null + anchors 90 键（键序录制）+ 容缺/退役题忽略 + read* 单例。', 'test/_test_cheat_detection_lib.cjs F + spec §5', ops1));

  // legacy sbw / argmax ties
  const ops2 = [
    { op: 'mapper.readStallBurst', expectId: 'sbw_legacy_strong', input: { answers: { stall_burst_wave: { type: 'choice', probabilities: { strong: 1 } } } } },
    { op: 'mapper.readStallBurst', expectId: 'sbw_legacy_burst_suspect', input: { answers: { stall_burst_wave: { type: 'choice', probabilities: { burst_suspect: 1 } } } } },
    { op: 'mapper.readStallBurst', expectId: 'sbw_legacy_burst_cheat', input: { answers: { stall_burst_wave: { type: 'choice', probabilities: { burst_cheat: 1 } } } } },
    { op: 'mapper.readStallBurst', expectId: 'sbw_legacy_burst_normal', input: { answers: { stall_burst_wave: { type: 'choice', probabilities: { burst_normal: 1 } } } } },
    { op: 'mapper.readStallBurst', expectId: 'sbw_none', input: { answers: { stall_burst_wave: { type: 'choice', probabilities: { none: 1 } } } } },
    { op: 'mapper.readStallBurst', expectId: 'sbw_burst', input: { answers: { stall_burst_wave: { type: 'choice', probabilities: { burst: 1 } } } } },
    { op: 'mapper.buildObservation', expectId: 'mapper_argmax_ties', input: {
      answers: {
        ...H.mkAnswers(),
        equal_amount_split: { type: 'choice', probabilities: { none: 0.4, weak: 0.4, moderate: 0.1, strong: 0.1 } },
        activity_level: { type: 'choice', probabilities: { low: 0.5, high: 0.5, mid: 0, ultra: 0 } },
        stall_burst_wave: { type: 'choice', probabilities: { none: 0.5, burst: 0.5 } },
      },
    } },
    { op: 'mapper.buildObservation', expectId: 'mapper_unknown_phenomenon_bucket', input: { answers: { ...H.mkAnswers(), sell_dispersion: { type: 'choice', probabilities: { extreme: 1 } } } } },
    { op: 'mapper.buildObservation', expectId: 'mapper_unknown_activity_bucket', input: { answers: { ...H.mkAnswers(), activity_level: { type: 'choice', probabilities: { none: 1 } } } } },
    { op: 'mapper.buildObservation', expectId: 'mapper_unknown_sbw_bucket', input: { answers: { ...H.mkAnswers(), stall_burst_wave: { type: 'choice', probabilities: { extreme: 1 } } } } },
    { op: 'mapper.buildObservation', expectId: 'mapper_ext_amount_tiering_bad_bucket', input: { answers: { ...H.mkAnswers(), amount_tiering: { type: 'choice', probabilities: { low: 1 } } } } },
    { op: 'mapper.readPhenomenon', expectId: 'read_phenomenon_unknown_bucket', input: { answers: { equal_amount_split: { type: 'choice', probabilities: { extreme: 1 } } }, id: 'equal_amount_split' } },
    { op: 'mapper.readPhenomenon', expectId: 'read_phenomenon_tie', input: { answers: { equal_amount_split: { type: 'choice', probabilities: { none: 0.4, weak: 0.4 } } }, id: 'equal_amount_split' } },
  ];
  fixtures.push(fx('mapper_legacy_ties_unknown', 'sbw 旧档断代 null / argmax 平手取先插入桶 / 未知桶 throw 文案。', 'test/_test_cheat_detection_lib.cjs F + spec §5.2', ops2));

  const ops3 = [
    { op: 'mapper.buildObservation', expectId: 'err_answers_empty_object', input: { answers: {} } },
    { op: 'mapper.buildObservation', expectId: 'err_answers_null', input: { answers: null } },
    { op: 'mapper.buildObservation', expectId: 'err_phenomenon_null_value', input: { answers: { ...H.mkAnswers(), equal_amount_split: null } } },
    { op: 'mapper.buildObservation', expectId: 'err_phenomenon_empty_probs', input: { answers: { ...H.mkAnswers(), equal_amount_split: { type: 'choice', probabilities: {} } } } },
    { op: 'mapper.readActivityLevel', expectId: 'err_activity_empty_probs', input: { answers: { activity_level: { type: 'choice', probabilities: {} } } } },
    { op: 'mapper.readStallBurst', expectId: 'err_sbw_empty_probs', input: { answers: { stall_burst_wave: { type: 'choice', probabilities: {} } } } },
    { op: 'mapper.readPhenomenon', expectId: 'err_phenomenon_missing_id_returns_undefined_json', input: { answers: {}, id: 'equal_amount_split' } },
  ];
  fixtures.push(fx('mapper_strict_errors_three_states', 'mapper 异常三态 $jsThrow：answers={} → TypeError .slice；answers=null / id:null → 设计 Error；空 probabilities → TypeError .bucket（activity/sbw 同）。', 'test/_test_cheat_detection_lib.cjs F + spec §5.2/§13 #4', ops3, '$jsThrow 锁定 name+message 逐字。'));

  const shapeAnchors = {
    sameBlockHoldPct: -1, equalBandHoldPct: NaN, bundleBuyPct: Infinity, washPairCount: 0,
    washPairSellPct: '12', pumpDumpPumps: -2, pumpDumpDumps: NaN, posHolderCount: 3.5,
    burstWaveWalletNetBnb: -0.5, burstWaveNetBnb: -1.2, pumpStableSlopePctPerMin: -35.54,
    burstPreSegBnbPerMin: 0.3, burstWaveBuyBnb: '5', clusterRoundTripBlocks: -0.0,
    top1Top2HoldCircPct: Number.NEGATIVE_INFINITY, top1HoldCircPct: true, equalBandHoldCircPct: null,
  };
  const ops4 = [
    { op: 'mapper.buildObservation', expectId: 'mapper_anchor_shapes', input: { answers: normalAnswers, anchors: shapeAnchors } },
    { op: 'mapper.anchorHelpers', expectId: 'mapper_anchor_helpers', input: { anchors: shapeAnchors } },
  ];
  fixtures.push(fx('mapper_anchor_shapes', '_anchorPct 负数/NaN/Infinity/字符串→null；_anchorNum 保留有限负数；0/-0/字符串/布尔/null 行为。', 'test/_test_cheat_detection_lib.cjs F + spec §5.2/§13 #4', ops4));
  return fixtures;
}

// ───────────────────────── 5. grade_golden42_and_channels ─────────────────────────

function buildGradeFixtures() {
  const fixtures = [];
  const g = H.golden42Data();
  const goldenOps = [];
  for (const c of g.cases) {
    o(goldenOps, 'grade.golden42Case', `golden_${c.caseId}`, {
      caseId: c.caseId, expect: c.expect, observation: c.observation, extras: c.extras || {},
    });
  }
  o(goldenOps, 'grade.golden42Summary', 'golden42_summary', {
    cases: g.cases.map((c) => ({ caseId: c.caseId, expect: c.expect, observation: c.observation, extras: c.extras || {} })),
  });
  fixtures.push(fx('golden42_all', '42 票黄金集整包：每票 gradeObservation(观察, extras) + 汇总（agree=28, diffs14, expect 分布 23/11/8, 三规则集 agree 28/19/27）。', 'scripts/cheat-detection/data/cheat-grade-golden-42.json + test/_test_cheat_grade.cjs', goldenOps, '本地 JSON，不读 DB。'));

  // channels
  const ch = [];
  const addG = (id, observation, extras) => o(ch, 'grade.gradeObservation', id,
    extras === undefined ? { observation } : { observation, extras });
  o(ch, 'grade.constants', 'grade_constants');
  o(ch, 'grade.scoreLevel', 'score_grade_unhealthy', { map: 'grade', value: 'unhealthy' });
  o(ch, 'grade.scoreLevel', 'score_grade_cheat', { map: 'grade', value: 'cheat' });
  o(ch, 'grade.scoreLevel', 'score_grade_unknown', { map: 'grade', value: 'nope' });
  o(ch, 'grade.scoreLevel', 'score_grade_null', { map: 'grade', value: null });
  o(ch, 'grade.scoreLevel', 'score_grade_undefined', { map: 'grade', value: undefined });
  o(ch, 'grade.scoreLevel', 'score_level_strong', { map: 'level', value: 'strong' });
  o(ch, 'grade.scoreLevel', 'score_level_null', { map: 'level', value: null });
  o(ch, 'grade.scoreLevel', 'score_sbw_burst', { map: 'sbw', value: 'burst' });
  o(ch, 'grade.scoreLevel', 'score_activity_ultra', { map: 'activity', value: 'ultra' });
  o(ch, 'grade.scoreLevel', 'score_dominance_high', { map: 'dominance', value: 'high' });
  o(ch, 'grade.scoreLevel', 'score_custom_map_object', { map: { a: 7 }, value: 'a' });
  o(ch, 'grade.scoreLevel', 'score_custom_map_non_string_key', { map: 'level', value: 1 });
  o(ch, 'grade.scoreLevel', 'score_proto_key', { map: 'grade', value: 'toString' });

  // A: 8 main ids strong
  const MAIN = ['equal_amount_split', 'coordinated_sell_back', 'sell_dispersion', 'amount_tiering', 'same_block_buy_wave', 'insider_supply_sell', 'slow_grind_pump', 'wash_pair'];
  for (const id of MAIN) {
    const ov = id === 'equal_amount_split' || id === 'coordinated_sell_back' || id === 'sell_dispersion'
      ? { phenomena: { [id]: 'strong' } } : { ext: { [id]: 'strong' } };
    addG(`channelA_strong_${id}`, mkObs(ov));
  }
  addG('channelA_multi_strong_order', mkObs({ phenomena: { equal_amount_split: 'strong' }, ext: { slow_grind_pump: 'strong', wash_pair: 'strong' } }));
  addG('channelA_single_pump_burst_downgrade', mkObs({ ext: { slow_grind_pump: 'strong', stall_burst_wave: 'burst' } }));
  addG('channelA_single_pump_burst_mod3_counterexample', mkObs({
    ext: { slow_grind_pump: 'strong', stall_burst_wave: 'burst', amount_tiering: 'moderate', insider_supply_sell: 'moderate', wash_pair: 'moderate' },
  }));
  addG('channelA_insider_strong_with_L24_9', mkObs({ ext: { insider_supply_sell: 'strong' }, anchors: { noBuySellPct: 24.9 } }));
  addG('channelA_insider_strong_with_L25', mkObs({ ext: { insider_supply_sell: 'strong' }, anchors: { noBuySellPct: 25 } }));
  // E
  addG('channelE_low_sbw_none', mkObs({ act: 'low' }));
  addG('channelE_low_sbw_burst', mkObs({ act: 'low', ext: { stall_burst_wave: 'burst' } }));
  addG('channelE_low_sbw_null', mkObs({ act: 'low' }), {});
  addG('channelE_low_cold_79_9', mkObs({ act: 'low' }), { enableActStageCold: true, stageAthVsLaunchPct: 79.9 });
  addG('channelE_low_cold_80', mkObs({ act: 'low' }), { enableActStageCold: true, stageAthVsLaunchPct: 80 });
  addG('channelE_low_cold_null', mkObs({ act: 'low' }), { enableActStageCold: true, stageAthVsLaunchPct: null });
  addG('channelE_low_cold_string', mkObs({ act: 'low' }), { enableActStageCold: true, stageAthVsLaunchPct: '79' });
  addG('channelE_low_cold_enable_false', mkObs({ act: 'low' }), { enableActStageCold: false, stageAthVsLaunchPct: 10 });
  addG('channelE_low_ruleset_noslow', mkObs({ act: 'low' }), { ruleset: 'g23NoSlowGrind' });
  addG('channelE_low_ruleset_noE', mkObs({ act: 'low' }), { ruleset: 'g23NoE' });
  addG('channelE_low_pump_strong_ruleset_noslow', mkObs({ act: 'low', ext: { slow_grind_pump: 'strong' } }), { ruleset: 'g23NoSlowGrind' });
  addG('channelE_low_pump_strong_ruleset_noE', mkObs({ act: 'low', ext: { slow_grind_pump: 'strong' } }), { ruleset: 'g23NoE' });
  addG('channelE_low_pump_strong_g23', mkObs({ act: 'low', ext: { slow_grind_pump: 'strong' } }), { ruleset: 'g23' });
  // L
  addG('channelL_moderate_24_9', mkObs({ ext: { insider_supply_sell: 'moderate' }, anchors: { noBuySellPct: 24.9 } }));
  addG('channelL_moderate_25', mkObs({ ext: { insider_supply_sell: 'moderate' }, anchors: { noBuySellPct: 25 } }));
  addG('channelL_moderate_25_4', mkObs({ ext: { insider_supply_sell: 'moderate' }, anchors: { noBuySellPct: 25.4 } }));
  addG('channelL_moderate_null_anchor', mkObs({ ext: { insider_supply_sell: 'moderate' }, anchors: {} }));
  addG('channelL_moderate_string_anchor', mkObs({ ext: { insider_supply_sell: 'moderate' }, anchors: { noBuySellPct: '26' } }));
  addG('channelL_none_high_pct', mkObs({ ext: { insider_supply_sell: 'none' }, anchors: { noBuySellPct: 50 } }));
  // M
  addG('channelM_ultra', mkObs({ act: 'ultra' }));
  addG('channelM_ultra_sbw_burst', mkObs({ act: 'ultra', ext: { stall_burst_wave: 'burst' } }));
  // N
  addG('channelN_9_9', mkObs({ anchors: { routerEntryBuyPct: 9.9 } }));
  addG('channelN_9_96_round_10_0', mkObs({ anchors: { routerEntryBuyPct: 9.96 } }));
  addG('channelN_exact_10', mkObs({ anchors: { routerEntryBuyPct: 10 } }));
  addG('channelN_0', mkObs({ anchors: { routerEntryBuyPct: 0 } }));
  addG('channelN_null', mkObs({ anchors: {} }));
  addG('channelN_negative', mkObs({ anchors: { routerEntryBuyPct: -1 } }));
  addG('channelN_nan', mkObs({ anchors: { routerEntryBuyPct: NaN } }));
  addG('channelN_inf', mkObs({ anchors: { routerEntryBuyPct: Infinity } }));
  // 容缺 / 异常形状
  o(ch, 'grade.gradeObservation', 'grade_observation_null', { observation: null });
  addG('grade_observation_empty', {});
  addG('grade_observation_all_null', {
    phenomena: { equal_amount_split: null, coordinated_sell_back: null, sell_dispersion: null },
    extLevels: { stall_burst_wave: null, amount_tiering: null, same_block_buy_wave: null, insider_supply_sell: null, slow_grind_pump: null, wash_pair: null },
    activityLevel: null, bundledDominance: null, anchors: null,
  });
  addG('grade_act_non_string_number', mkObs({ act: 5 }));
  addG('grade_act_non_string_object', mkObs({ act: { bucket: 'low' } }));
  addG('grade_act_empty_string', mkObs({ act: '' }));
  addG('grade_unknown_ext_ignored', { phenomena: {}, extLevels: { holdings_balance: 'strong', burst_spike_concentration: 'strong' }, activityLevel: null, anchors: {} });
  // ruleset throw / null
  addG('grade_ruleset_unknown_throw', mkObs(), { ruleset: 'nope' });
  addG('grade_ruleset_null_throw', mkObs(), { ruleset: null });
  addG('grade_ruleset_noslow_version', mkObs(), { ruleset: 'g23NoSlowGrind' });
  addG('grade_ruleset_noE_version', mkObs(), { ruleset: 'g23NoE' });
  fixtures.push(fx('grade_channels_rulesets', 'gradeObservation 通道真值表：A 八主判/多 strong 顺序/lone pump burst 降级/modAll=3 反例/E×sbw×cold×ruleset/L 24.9·25/M ultra/N 9.9·9.96·10·null/ruleset 版本与 throw/容缺与异常形状 + scoreLevel 表 + 常量。', 'test/_test_cheat_grade.cjs + spec §6.3/§10/§13 #5', ch));

  // levelsFromObservation & 57 keys
  const fullObs = { ...mkObs({
    phenomena: { equal_amount_split: 'strong', coordinated_sell_back: 'weak', sell_dispersion: 'moderate' },
    ext: { stall_burst_wave: 'burst', amount_tiering: 'moderate', same_block_buy_wave: 'weak', insider_supply_sell: 'strong', slow_grind_pump: 'moderate', wash_pair: 'weak' },
  }), activityLevel: { bucket: 'high', prob: 0.9 }, anchors: RICH_ANCHORS };
  const lv = [];
  o(lv, 'grade.levelsShapes', 'levels_full_57_and_33_absent', { observation: fullObs, probeKeys: ALLOWED_57.concat(DROPPED_33) }, undefined);
  // 录制器内部断言：白名单 57 / 丢键 33 与真实结果一致
  {
    const r = mods().GR.levelsFromObservation(fullObs, {});
    const actual = Object.keys(r.anchors);
    if (actual.length !== 57) throw new Error(`levels anchors count ${actual.length} != 57`);
    const setActual = new Set(actual);
    for (const k of ALLOWED_57) if (!setActual.has(k)) throw new Error(`allowed 57 missing ${k}`);
    for (const k of DROPPED_33) if (setActual.has(k)) throw new Error(`dropped key present ${k}`);
    if (ALLOWED_57.length !== 57 || DROPPED_33.length !== 33) throw new Error('whitelist table counts wrong');
    if (Object.keys(r.levels).length !== 10 || Object.keys(r.buckets).length !== 10) throw new Error('levels/buckets != 10');
  }
  o(lv, 'grade.levelsShapes', 'levels_null_observation', { observation: null, probeKeys: ['routerEntryBuyPct', 'burstPreSegBnbPerMin', 'burstWaveWalletNetBnb'] });
  o(lv, 'grade.levelsShapes', 'levels_empty_observation', { observation: {}, probeKeys: ['routerEntryBuyPct', 'posHolderCount'] });
  o(lv, 'grade.levelsShapes', 'levels_negative_nan_anchors', {
    observation: {
      phenomena: { equal_amount_split: 'weak' },
      extLevels: { stall_burst_wave: 'burst' },
      activityLevel: { bucket: 'low' },
      anchors: {
        burstWaveWalletNetBnb: -0.5, burstWaveNetBnb: -1.2, sameBlockHoldPct: -1,
        equalBandHoldPct: NaN, washPairCount: 0, burstWaveBuyBnb: Infinity,
        pumpDumpPumps: -2, routerEntryBuyPct: 5, posHolderCount: 22,
      },
    },
    probeKeys: ['burstWaveWalletNetBnb', 'burstWaveNetBnb', 'routerEntryBuyPct', 'posHolderCount', 'pumpDumpPumps'],
  });
  o(lv, 'grade.levelsFromObservation', 'levels_retired_ext_ignored', {
    observation: { phenomena: { creator_front_run: 'strong' }, extLevels: { holdings_balance: 'strong', burst_spike_concentration: 'strong' }, activityLevel: { bucket: 'mid' }, anchors: {} },
    extras: { famousDominanceLevel: 'high', famousDominancePct: 80 },
  });
  o(lv, 'grade.levelsFromObservation', 'levels_old_obs_values_direct_pass', {
    observation: {
      phenomena: { equal_amount_split: 'strong', coordinated_sell_back: undefined },
      extLevels: { stall_burst_wave: 'burst' },
      activityLevel: { bucket: 'ultra' },
      anchors: { sameBlockHoldPct: '12', equalBandHoldPct: 0 },
    },
  });
  fixtures.push(fx('levels_from_observation_57_whitelist', 'levelsFromObservation 10 levels / 10 buckets / 57 anchors 白名单全键 + 33 丢键缺席（hasOwnProperty false）+ burstWaveWalletNetBnb 负值保留 + 其它 pct 负/NaN→null + 退役键忽略。', 'test/_test_cheat_grade.cjs + spec §6.2/§13 #5', lv, 'Rust 必须逐位复刻 57 键白名单，不得加回 33 丢键（CD410 不可达/BP67 丢 7 键/FA 丢 routerEntryBuyPct·posHolderCount 等）。'));

  // strongbacker
  const sb = [];
  const addS = (id, derived, extraInput) => o(sb, 'grade.strongbackerShapeHit', id, { derived, ...(extraInput || {}) });
  addS('sb_hit_thresholds', { burstWaveBuyBnb: 2.2, top2HoldSupplyPct: 4.5, sameAmountWalletPct: 14.9, washPairCount: null, activityLevel: 'mid' });
  addS('sb_same_amount_15_false', { burstWaveBuyBnb: 2.2, top2HoldSupplyPct: 4.5, sameAmountWalletPct: 15, washPairCount: null, activityLevel: 'mid' });
  addS('sb_burst_2_19_false', { burstWaveBuyBnb: 2.19, top2HoldSupplyPct: 4.5, sameAmountWalletPct: 10, washPairCount: null, activityLevel: 'mid' });
  addS('sb_top2_4_49_false', { burstWaveBuyBnb: 3, top2HoldSupplyPct: 4.49, sameAmountWalletPct: 10, washPairCount: null, activityLevel: 'mid' });
  addS('sb_wash_1_false', { burstWaveBuyBnb: 3, top2HoldSupplyPct: 5, sameAmountWalletPct: 10, washPairCount: 1, activityLevel: 'mid' });
  addS('sb_wash_null_true', { burstWaveBuyBnb: 3, top2HoldSupplyPct: 5, sameAmountWalletPct: 10, washPairCount: null, activityLevel: 'mid' });
  addS('sb_wash_0_true', { burstWaveBuyBnb: 3, top2HoldSupplyPct: 5, sameAmountWalletPct: 10, washPairCount: 0, activityLevel: 'mid' });
  addS('sb_same_amount_null_false', { burstWaveBuyBnb: 3, top2HoldSupplyPct: 5, sameAmountWalletPct: null, washPairCount: null, activityLevel: 'mid' });
  addS('sb_activity_low_false', { burstWaveBuyBnb: 3, top2HoldSupplyPct: 5, sameAmountWalletPct: 10, washPairCount: null, activityLevel: 'low' });
  addS('sb_activity_null_true', { burstWaveBuyBnb: 3, top2HoldSupplyPct: 5, sameAmountWalletPct: 10, washPairCount: null, activityLevel: null });
  addS('sb_burst_nan_false', { burstWaveBuyBnb: NaN, top2HoldSupplyPct: 4.5, sameAmountWalletPct: 14.9, washPairCount: null, activityLevel: 'mid' });
  addS('sb_burst_str_abc_false', { burstWaveBuyBnb: 'abc', top2HoldSupplyPct: 4.5, sameAmountWalletPct: 14.9, washPairCount: null, activityLevel: 'mid' });
  addS('sb_top2_str_abc_false', { burstWaveBuyBnb: 3, top2HoldSupplyPct: 'abc', sameAmountWalletPct: 14.9, washPairCount: null, activityLevel: 'mid' });
  addS('sb_burst_numeric_str_true', { burstWaveBuyBnb: '2.5', top2HoldSupplyPct: 4.5, sameAmountWalletPct: 14.9, washPairCount: null, activityLevel: 'mid' });
  addS('sb_null_derived_false', null);
  addS('sb_empty_derived_false', {});
  o(sb, 'grade.strongbackerShapeHit', 'sb_undefined_input', {});
  fixtures.push(fx('strongbacker_rule_SB1', 'strongbackerShapeHit 9+ 用例（阈值恰线 2.2/4.5/14.9、15 拒、2.19 拒、wash null/0/1、activity low/null、derived null/{}）。', 'test/_test_cheat_grade.cjs + spec §6.3', sb));

  return fixtures;
}

// ───────────────────────── 6. shadow_judge ─────────────────────────

function buildShadowFixtures() {
  const ops = [];
  o(ops, 'shadow.constants', 'shadow_constants');
  const D = (o1) => ({ insiderSellPct: 30, insiderSellBuyPct: 30, insiderSellWallets: 3, noBuySellWalletsExCreator: 2, noBuySellVolumePctExCreator: 20, ...(o1 || {}) });
  const wash = [
    ['A1_zero_pair', { washPairCount: 0, washPairSellPct: null, washPairBuyPct: null }],
    ['A2_missing', {}],
    ['A3_collision_2', { washPairCount: 2, washPairSellPct: 40 }],
    ['A4_pct_low_3_9', { washPairCount: 3, washPairSellPct: 9 }],
    ['A5_weak_3_15', { washPairCount: 3, washPairSellPct: 15 }],
    ['A6_moderate_5_30', { washPairCount: 5, washPairSellPct: 30 }],
    ['A7_strong_10_95', { washPairCount: 10, washPairSellPct: 95, washPairBuyPct: 27 }],
    ['A8_4_60_weak', { washPairCount: 4, washPairSellPct: 60 }],
  ];
  for (const [id, d] of wash) o(ops, 'shadow.judgeWashPairLevel', `wash_${id}`, { derived: d });
  const insider = [
    ['B1_no_group', { insiderSellPct: 0, insiderSellBuyPct: 0, insiderSellWallets: 0, noBuySellWalletsExCreator: 0, noBuySellVolumePctExCreator: 0 }],
    ['B2_missing', {}],
    ['B3_strong', D()],
    ['B4_buy_10_moderate', D({ insiderSellBuyPct: 10 })],
    ['B5_wallets_1_moderate', D({ insiderSellWallets: 1 })],
    ['B6_sell_15_moderate', D({ insiderSellPct: 15, insiderSellBuyPct: 5 })],
    ['B7_weak', D({ insiderSellPct: 6, insiderSellBuyPct: 4 })],
    ['B8_solo_exempt', D({ insiderSellPct: 75, insiderSellBuyPct: 20, insiderSellWallets: 1, noBuySellWalletsExCreator: 1, noBuySellVolumePctExCreator: 14 })],
    ['B9_solo_vol_20_moderate', D({ insiderSellPct: 75, insiderSellBuyPct: 20, insiderSellWallets: 1, noBuySellWalletsExCreator: 1, noBuySellVolumePctExCreator: 20 })],
    ['B10_solo_exempt_none', D({ insiderSellPct: 8, insiderSellBuyPct: 5, insiderSellWallets: 1, noBuySellWalletsExCreator: 1, noBuySellVolumePctExCreator: 10 })],
    ['B11_network_no_exempt', D({ insiderSellPct: 75, insiderSellBuyPct: 20, insiderSellWallets: 2, noBuySellWalletsExCreator: 2, noBuySellVolumePctExCreator: 10 })],
  ];
  for (const [id, d] of insider) o(ops, 'shadow.judgeInsiderLevel', `insider_${id}`, { derived: d });
  o(ops, 'shadow.judgeCodeLevels', 'code_C1_both', { derived: { washPairCount: 0, washPairSellPct: null, washPairBuyPct: null, insiderSellPct: 30, insiderSellBuyPct: 30, insiderSellWallets: 3, noBuySellWalletsExCreator: 2, noBuySellVolumePctExCreator: 20 } });
  o(ops, 'shadow.judgeCodeLevels', 'code_C2_empty', { derived: {} });
  o(ops, 'shadow.judgeCodeLevels', 'code_C3_undefined_derived', {});
  // edge: non-finite / strings / Infinity
  const edge = [
    ['edge_inf', { washPairCount: Infinity, washPairSellPct: 50, washPairBuyPct: 10 }],
    ['edge_nan', { washPairCount: NaN, washPairSellPct: 50, washPairBuyPct: 10 }],
    ['edge_string', { washPairCount: '5', washPairSellPct: '50', washPairBuyPct: '10' }],
    ['edge_zero_sell_10', { washPairCount: 5, washPairSellPct: 10, washPairBuyPct: 0 }],
    ['edge_neg', { washPairCount: -1, washPairSellPct: 100, washPairBuyPct: 0 }],
  ];
  for (const [id, d] of edge) o(ops, 'shadow.judgeWashPairLevel', `wash_${id}`, { derived: d });
  const edgeI = [
    ['edge_inf', { insiderSellPct: Infinity, insiderSellBuyPct: 30, insiderSellWallets: 3, noBuySellWalletsExCreator: 2, noBuySellVolumePctExCreator: 20 }],
    ['edge_string', { insiderSellPct: '30', insiderSellBuyPct: 30, insiderSellWallets: 3, noBuySellWalletsExCreator: 2, noBuySellVolumePctExCreator: 20 }],
    ['edge_solo_null_vol', { insiderSellPct: 75, insiderSellBuyPct: 20, insiderSellWallets: 1, noBuySellWalletsExCreator: 1, noBuySellVolumePctExCreator: null }],
    ['edge_solo_vol_15_exact', { insiderSellPct: 75, insiderSellBuyPct: 20, insiderSellWallets: 1, noBuySellWalletsExCreator: 1, noBuySellVolumePctExCreator: 15 }],
    ['edge_neg', { insiderSellPct: -1, insiderSellBuyPct: 0, insiderSellWallets: 3, noBuySellWalletsExCreator: 2, noBuySellVolumePctExCreator: 20 }],
  ];
  for (const [id, d] of edgeI) o(ops, 'shadow.judgeInsiderLevel', `insider_${id}`, { derived: d });
  return [fx('shadow_judge_table', 'cheat-shadow-judge 全分支：wash A1-A8 + insider B1-B11 + judgeCodeLevels C1-C3 + 非有限数/字符串/恰线边界，含 trace。', 'test/_test_cheat_shadow_judge.cjs + spec §7/§13 #6', ops)];
}

// ───────────────────────── 7. service_exemption ─────────────────────────

function buildServiceExemptionFixtures() {
  const fixtures = [];

  // 7.1 config/defaults/parse
  {
    const ops = [];
    o(ops, 'svc.defaults', 'svc_defaults');
    o(ops, 'svc.config', 'cfg_default_empty', { config: {} });
    o(ops, 'svc.config', 'cfg_enabled_true', { config: { enabled: true } });
    o(ops, 'svc.config', 'cfg_valid_edges', { config: {
      enabled: true, timeoutMs: 1, settleDelayMs: 0, minTicks: 1, failCooldownMs: 0, pullLimit: 10, headLimit: 10,
      gate: { awaitMs: 1, actStageColdExempt: true, alwaysRecheck: true, activityExemptLevels: ['high', 'ultra'] },
      settleFlushMs: 0, memSource: { auditShadow: false }, persist: false,
    } });
    o(ops, 'svc.config', 'cfg_invalid_fallbacks', { config: {
      timeoutMs: 0, settleDelayMs: -1, minTicks: 0, failCooldownMs: -1, pullLimit: 9, headLimit: 9,
      gate: { awaitMs: 0 }, settleFlushMs: -1,
    } });
    o(ops, 'svc.config', 'cfg_strings_fallback', { config: { timeoutMs: '100', minTicks: '7', pullLimit: '50' } });
    o(ops, 'svc.config', 'cfg_exempt_levels_default_undef', { config: { gate: {} } });
    o(ops, 'svc.config', 'cfg_exempt_levels_null', { config: { gate: { activityExemptLevels: null } } });
    o(ops, 'svc.config', 'cfg_exempt_levels_empty', { config: { gate: { activityExemptLevels: [] } } });
    o(ops, 'svc.config', 'cfg_exempt_levels_high_ultra', { config: { gate: { activityExemptLevels: ['high', 'ultra'] } } });
    o(ops, 'svc.config', 'cfg_act_stage_cold_string_false', { config: { gate: { actStageColdExempt: 'true' } } });
    o(ops, 'svc.config', 'cfg_audit_shadow_absent', { config: {} });
    o(ops, 'svc.config', 'cfg_audit_shadow_empty_mem', { config: { memSource: {} } });
    o(ops, 'svc.config', 'cfg_audit_shadow_false', { config: { memSource: { auditShadow: false } } });
    o(ops, 'svc.config', 'cfg_audit_shadow_zero_truthy', { config: { memSource: { auditShadow: 0 } } });
    o(ops, 'svc.config', 'cfg_persist_zero_truthy', { config: { persist: 0 } });
    o(ops, 'svc.config', 'cfg_factor_mode_version', { config: { enabled: true }, depsSpec: { factorMode: true } });
    o(ops, 'svc.config', 'cfg_non_factor_mode_version', { config: { enabled: true }, depsSpec: { factorMode: false } });
    o(ops, 'svc.parseActivityExemptLevels', 'parse_undefined', { value: undefined });
    o(ops, 'svc.parseActivityExemptLevels', 'parse_null', { value: null });
    o(ops, 'svc.parseActivityExemptLevels', 'parse_empty_array', { value: [] });
    o(ops, 'svc.parseActivityExemptLevels', 'parse_high', { value: ['high'] });
    o(ops, 'svc.parseActivityExemptLevels', 'parse_high_ultra', { value: ['high', 'ultra'] });
    o(ops, 'svc.parseActivityExemptLevels', 'parse_throw_string', { value: 'high' });
    o(ops, 'svc.parseActivityExemptLevels', 'parse_throw_bad_element', { value: ['high', null] });
    o(ops, 'svc.parseActivityExemptLevels', 'parse_throw_number_element', { value: [1] });
    o(ops, 'svc.parseActivityExemptLevels', 'parse_throw_object', { value: { high: true } });
    o(ops, 'svc.parseActivityExemptLevels', 'parse_throw_number', { value: 0 });
    o(ops, 'svc.config', 'cfg_failfast_not_array', { config: { enabled: true, gate: { activityExemptLevels: 'high' } } });
    o(ops, 'svc.config', 'cfg_failfast_null_element_factor_mode', { config: { enabled: true, gate: { activityExemptLevels: ['high', null] } }, depsSpec: { factorMode: true } });
    fixtures.push(fx('svc_config_defaults_failfast', 'DEFAULTS/config 归一化/非法 fallback/activityExemptLevels 解析与构造期 fail-fast（含 factorMode:true 仍校验）/auditShadow/persist/factorMode 版本域/parse 单独行为。', 'test/_test_cheat_detection_service.cjs + _test_cheat_gate_engine + spec §9.1/§13 #9', ops));
  }

  // 7.2 exemption pure predicates
  {
    const ops = [];
    const buckets = ['low', 'mid', 'high', 'ultra', null, '', undefined];
    const cfgs = [
      ['default', {}],
      ['empty', { gate: { activityExemptLevels: [] } }],
      ['high_ultra', { gate: { activityExemptLevels: ['high', 'ultra'] } }],
    ];
    for (const [cname, config] of cfgs) {
      for (const b of buckets) {
        const id = `act_${cname}_${b === null ? 'null' : b === undefined ? 'undef' : b === '' ? 'empty' : b}`;
        o(ops, 'svc.isActivityExempt', id, { config, bucket: b });
      }
    }
    const sbwCases = [
      ['null_levels', null, {}],
      ['undefined_levels', undefined, {}],
      ['empty_levels', {}, {}],
      ['sbw0', { stallBurstWave: 0 }, {}],
      ['sbw1_clean', { stallBurstWave: 1 }, {}],
      ['sbw1_null_net', { stallBurstWave: 1 }, { burstWaveNetBnb: null }],
      ['sbw1_net_neg', { stallBurstWave: 1 }, { burstWaveNetBnb: -0.1 }],
      ['sbw1_net_zero', { stallBurstWave: 1 }, { burstWaveNetBnb: 0 }],
      ['sbw1_wallet_neg', { stallBurstWave: 1 }, { burstWaveWalletNetBnb: -0.5 }],
      ['sbw1_both_neg', { stallBurstWave: 1 }, { burstWaveNetBnb: -1, burstWaveWalletNetBnb: -1 }],
      ['sbw1_net_string_neg', { stallBurstWave: 1 }, { burstWaveNetBnb: '-0.1' }],
      ['sbw1_net_nan', { stallBurstWave: 1 }, { burstWaveNetBnb: NaN }],
      ['sbw1_anchors_null', { stallBurstWave: 1 }, null],
      ['sbw_null', { stallBurstWave: null }, {}],
      ['sbw_2', { stallBurstWave: 2 }, {}],
    ];
    for (const [id, levels, anchors] of sbwCases) o(ops, 'svc.isStallBurstExempt', `sbw_${id}`, { config: {}, levels, anchors });

    const deniedCases = [
      ['levels_null', null, {}],
      ['levels_empty', {}, {}],
      ['wash_3', { washPair: 3 }, {}],
      ['wash_2', { washPair: 2 }, {}],
      ['wash_null', { washPair: null }, {}],
      ['dump_no_abs_00499', {}, { nearDumpQualBlocks: 1, nearDumpMinAbsorbBnb: 0.0499 }],
      ['dump_no_abs_005', {}, { nearDumpQualBlocks: 1, nearDumpMinAbsorbBnb: 0.05 }],
      ['dump_no_abs_qual0', {}, { nearDumpQualBlocks: 0, nearDumpMinAbsorbBnb: 0.01 }],
      ['dump_no_abs_str', {}, { nearDumpQualBlocks: 1, nearDumpMinAbsorbBnb: '0.01' }],
      ['dump_no_abs_absorb_null', {}, { nearDumpQualBlocks: 1, nearDumpMinAbsorbBnb: null }],
      ['ratio_029', {}, { nearDumpQualBlocks: 1, nearDumpWorstSellers: 8, nearDumpMinAbsorbBnb: 0.29, nearDumpWorstSellBnb: 1 }],
      ['ratio_030', {}, { nearDumpQualBlocks: 1, nearDumpWorstSellers: 8, nearDumpMinAbsorbBnb: 0.3, nearDumpWorstSellBnb: 1 }],
      ['ratio_sellers7', {}, { nearDumpQualBlocks: 1, nearDumpWorstSellers: 7, nearDumpMinAbsorbBnb: 0.29, nearDumpWorstSellBnb: 1 }],
      ['ratio_sell0', {}, { nearDumpQualBlocks: 1, nearDumpWorstSellers: 8, nearDumpMinAbsorbBnb: 0.29, nearDumpWorstSellBnb: 0 }],
      ['ratio_abs004_first', {}, { nearDumpQualBlocks: 1, nearDumpWorstSellers: 8, nearDumpMinAbsorbBnb: 0.04, nearDumpWorstSellBnb: 1 }],
      ['ratio_abs005_058', {}, { nearDumpQualBlocks: 1, nearDumpWorstSellers: 8, nearDumpMinAbsorbBnb: 0.5, nearDumpWorstSellBnb: 1 }],
      ['ratio_nan', {}, { nearDumpQualBlocks: 1, nearDumpWorstSellers: 8, nearDumpMinAbsorbBnb: 0.29, nearDumpWorstSellBnb: NaN }],
      ['burst_sell_sbw1_30_03', { stallBurstWave: 1 }, { burstWaveSegSellPct: 30, burstWaveSegSellBnb: 0.3 }],
      ['burst_sell_sbw0_30_03', { stallBurstWave: 0 }, { burstWaveSegSellPct: 30, burstWaveSegSellBnb: 0.3 }],
      ['burst_sell_sbw1_299', { stallBurstWave: 1 }, { burstWaveSegSellPct: 29.9, burstWaveSegSellBnb: 0.3 }],
      ['burst_sell_sbw1_bnb0299', { stallBurstWave: 1 }, { burstWaveSegSellPct: 30, burstWaveSegSellBnb: 0.299 }],
      ['burst_sell_sbw1_nan', { stallBurstWave: 1 }, { burstWaveSegSellPct: NaN, burstWaveSegSellBnb: 0.3 }],
      ['burst_sell_and_ratio_prior', { stallBurstWave: 1 }, { nearDumpQualBlocks: 1, nearDumpWorstSellers: 8, nearDumpMinAbsorbBnb: 0.29, nearDumpWorstSellBnb: 1, burstWaveSegSellPct: 30, burstWaveSegSellBnb: 0.3 }],
      ['bundle_max7', {}, { burstWaveBundleMaxWallets: 7 }],
      ['bundle_max6', {}, { burstWaveBundleMaxWallets: 6 }],
      ['bundle_adj7', {}, { burstWaveBundleAdjPairSum: 7 }],
      ['bundle_max6_adj7', {}, { burstWaveBundleMaxWallets: 6, burstWaveBundleAdjPairSum: 7 }],
      ['bundle_max6_adj6', {}, { burstWaveBundleMaxWallets: 6, burstWaveBundleAdjPairSum: 6 }],
      ['bundle_max7_sbw0', { stallBurstWave: 0 }, { burstWaveBundleMaxWallets: 7 }],
      ['bundle_nan', {}, { burstWaveBundleMaxWallets: NaN }],
      ['priority_wash_over_dump', { washPair: 3 }, { nearDumpQualBlocks: 1, nearDumpMinAbsorbBnb: 0.01 }],
      ['priority_dump_over_ratio', {}, { nearDumpQualBlocks: 1, nearDumpMinAbsorbBnb: 0.04, nearDumpWorstSellers: 8, nearDumpWorstSellBnb: 1 }],
      ['priority_ratio_over_burstsell', { stallBurstWave: 1 }, { nearDumpQualBlocks: 1, nearDumpWorstSellers: 8, nearDumpMinAbsorbBnb: 0.29, nearDumpWorstSellBnb: 1, burstWaveSegSellPct: 30, burstWaveSegSellBnb: 0.3 }],
      ['priority_burstsell_over_bundle', { stallBurstWave: 1 }, { burstWaveSegSellPct: 30, burstWaveSegSellBnb: 0.3, burstWaveBundleMaxWallets: 7 }],
      ['priority_all', { washPair: 3, stallBurstWave: 1 }, { nearDumpQualBlocks: 1, nearDumpMinAbsorbBnb: 0.04, burstWaveSegSellPct: 30, burstWaveSegSellBnb: 0.3, burstWaveBundleMaxWallets: 7 }],
    ];
    for (const [id, levels, anchors] of deniedCases) o(ops, 'svc.exemptDeniedReason', `denied_${id}`, { config: {}, levels, anchors });

    const cbeCases = [
      ['clean', { stallBurstWave: 1 }, {}],
      ['wash3', { stallBurstWave: 1, washPair: 3 }, {}],
      ['net_neg', { stallBurstWave: 1 }, { burstWaveNetBnb: -0.1 }],
      ['wallet_neg', { stallBurstWave: 1 }, { burstWaveWalletNetBnb: -0.1 }],
      ['sbw0', { stallBurstWave: 0 }, {}],
      ['null', null, {}],
    ];
    for (const [id, levels, anchors] of cbeCases) o(ops, 'svc.isCheatBurstExempt', `cbe_${id}`, { config: {}, levels, anchors });

    const eligCases = [
      ['low_sbw0', 'low', { stallBurstWave: 0 }, {}],
      ['low_sbw1', 'low', { stallBurstWave: 1 }, {}],
      ['mid_sbw0', 'mid', { stallBurstWave: 0 }, {}],
      ['mid_sbw1', 'mid', { stallBurstWave: 1 }, {}],
      ['high_sbw0', 'high', { stallBurstWave: 0 }, {}],
      ['high_sbw1', 'high', { stallBurstWave: 1 }, {}],
      ['ultra_sbw0', 'ultra', { stallBurstWave: 0 }, {}],
      ['ultra_sbw1', 'ultra', { stallBurstWave: 1 }, {}],
      ['ultra_sbw1_wash3', 'ultra', { stallBurstWave: 1, washPair: 3 }, {}],
      ['mid_sbw1_net_neg', 'mid', { stallBurstWave: 1 }, { burstWaveNetBnb: -1 }],
      ['high_sbw0_wash3', 'high', { stallBurstWave: 0, washPair: 3 }, {}],
      ['null_bucket_sbw1', null, { stallBurstWave: 1 }, {}],
    ];
    for (const [id, bucket, levels, anchors] of eligCases) {
      o(ops, 'svc.isCheatExemptEligible', `elig_default_${id}`, { config: {}, bucket, levels, anchors });
    }
    o(ops, 'svc.isCheatExemptEligible', 'elig_empty_config_high_sbw0', { config: { gate: { activityExemptLevels: [] } }, bucket: 'high', levels: { stallBurstWave: 0 }, anchors: {} });
    o(ops, 'svc.isCheatExemptEligible', 'elig_highultra_ultra_sbw0', { config: { gate: { activityExemptLevels: ['high', 'ultra'] } }, bucket: 'ultra', levels: { stallBurstWave: 0 }, anchors: {} });
    o(ops, 'svc.isCheatExemptEligible', 'elig_highultra_ultra_sbw1', { config: { gate: { activityExemptLevels: ['high', 'ultra'] } }, bucket: 'ultra', levels: { stallBurstWave: 1 }, anchors: {} });
    fixtures.push(fx('svc_exemption_predicates', '豁免纯判定矩阵：_isActivityExempt 3 配置×7 桶 / _isStallBurstExempt 15 例（含 CD398 流向腿）/_exemptDeniedReason 全臂+顺序+恰线 / _isCheatBurstExempt / _isCheatExemptEligible 8 组合+收紧。', 'test/_test_cheat_gate_engine.cjs F/H + spec §9.7/§13 #9', ops));
  }

  // 7.3 _applyActivityExempt matrix + CD410 dual path
  {
    const ops = [];
    const mkRes = (over = {}) => ({
      status: 'graded', grade: 'unhealthy', reasons: [],
      buckets: { activityLevel: 'high' }, levels: {}, anchors: {},
      ...over,
    });
    const cases = [
      ['cheat_high', { grade: 'cheat' }, {}],
      ['cheat_ultra', { grade: 'cheat', buckets: { activityLevel: 'ultra' } }, {}],
      ['cheat_ultra_sbw1', { grade: 'cheat', buckets: { activityLevel: 'ultra' }, levels: { stallBurstWave: 1 }, anchors: { burstWaveNetBnb: 0 } }, {}],
      ['cheat_high_wash3', { grade: 'cheat', levels: { washPair: 3 } }, {}],
      ['cheat_high_sbw1', { grade: 'cheat', levels: { stallBurstWave: 1 } }, {}],
      ['unhealthy_high', {}, {}],
      ['unhealthy_high_dump004', { anchors: { nearDumpQualBlocks: 1, nearDumpMinAbsorbBnb: 0.04 } }, {}],
      ['unhealthy_low_sbw1', { buckets: { activityLevel: 'low' }, levels: { stallBurstWave: 1 } }, {}],
      ['unhealthy_mid_sbw1_net_neg', { buckets: { activityLevel: 'mid' }, levels: { stallBurstWave: 1 }, anchors: { burstWaveNetBnb: -0.1 } }, {}],
      ['unhealthy_high_sbw1_sellp', { buckets: { activityLevel: 'high' }, levels: { stallBurstWave: 1 }, anchors: { burstWaveSegSellPct: 30, burstWaveSegSellBnb: 0.3 } }, {}],
      ['unhealthy_mid_bundle7', { buckets: { activityLevel: 'mid' }, levels: { stallBurstWave: 1 }, anchors: { burstWaveBundleMaxWallets: 7 } }, {}],
      ['unhealthy_mid_bundle_adj7', { buckets: { activityLevel: 'mid' }, levels: { stallBurstWave: 1 }, anchors: { burstWaveBundleAdjPairSum: 7 } }, {}],
      ['unhealthy_mid_dumpratio', { buckets: { activityLevel: 'mid' }, levels: { stallBurstWave: 1 }, anchors: { nearDumpQualBlocks: 1, nearDumpWorstSellers: 8, nearDumpMinAbsorbBnb: 0.29, nearDumpWorstSellBnb: 1 } }, {}],
      ['unhealthy_high_seg_03_01_float', { anchors: { burstPreSegBnbPerMin: 0.001, burstPreSegTicksPerMin: 2, burstExitSegBuyBnb: 0.1, burstExitSegSellBnb: 0.3, burstExitSegSellPct: 75 } }, {}],
      ['unhealthy_high_seg_03001_01', { anchors: { burstPreSegBnbPerMin: 0.001, burstPreSegTicksPerMin: 2, burstExitSegBuyBnb: 0.1, burstExitSegSellBnb: 0.3001, burstExitSegSellPct: 75 } }, {}],
      ['unhealthy_low_no_exempt', { buckets: { activityLevel: 'low' } }, {}],
      ['unhealthy_high_no_anchors_key', { anchors: undefined }, {}],
      ['unhealthy_high_pre_cold_buy0', { anchors: { burstPreSegBnbPerMin: 0.3, burstPreSegTicksPerMin: 5, burstExitSegBuyBnb: 0, burstExitSegSellBnb: 2.9 } }, {}],
      ['unhealthy_high_both_arms_sell_driven', { grade: 'unhealthy', buckets: { activityLevel: 'high' }, levels: { stallBurstWave: 1 }, anchors: { burstPreSegBnbPerMin: 0.4, burstPreSegTicksPerMin: 5, burstExitSegBuyBnb: 0.1, burstExitSegSellBnb: 0.31 } }, {}],
      ['unhealthy_mid_sbw1_preseg_cold_seg3x', { buckets: { activityLevel: 'mid' }, levels: { stallBurstWave: 1 }, anchors: { burstPreSegBnbPerMin: 0.1, burstPreSegTicksPerMin: 2, burstExitSegBuyBnb: 1, burstExitSegSellBnb: 3, burstExitSegSellPct: 75 } }, {}],
      ['cheat_high_config_empty', { grade: 'cheat' }, { config: { gate: { activityExemptLevels: [] } } }],
      ['cheat_ultra_config_high_ultra', { grade: 'cheat', buckets: { activityLevel: 'ultra' } }, { config: { gate: { activityExemptLevels: ['high', 'ultra'] } } }],
      ['unhealthy_ultra_config_high_ultra', { buckets: { activityLevel: 'ultra' } }, { config: { gate: { activityExemptLevels: ['high', 'ultra'] } } }],
      ['null_bucket', { buckets: { activityLevel: null } }, {}],
      ['empty_bucket', { buckets: { activityLevel: '' } }, {}],
      ['no_buckets_key', { buckets: undefined }, {}],
      ['healthy_grade_noop', { grade: 'healthy' }, {}],
      ['null_res', null, {}],
    ];
    for (const [id, over, extra] of cases) {
      const res = over === null ? null : mkRes(over);
      const input = { config: { gate: { activityExemptLevels: ['high'] } }, res, ...(extra.config ? { config: extra.config } : {}) };
      if (res && over.anchors === undefined && Object.prototype.hasOwnProperty.call(over, 'anchors')) {
        delete res.anchors;
      }
      o(ops, 'svc.applyActivityExempt', `apply_${id}`, { config: input.config || {}, res });
    }
    o(ops, 'svc.applyActivityExempt', 'apply_preserve_full_shape', {
      config: { gate: { activityExemptLevels: ['high'] } },
      res: mkRes({ grade: 'cheat', reasons: [{ level: 'cheat', code: 'A_strong:wash_pair' }], buckets: { activityLevel: 'high' }, levels: { washPair: 1 }, anchors: { burstWaveNetBnb: 0 } }),
    });
    o(ops, 'svc.cd410DualPath', 'cd410_dual_path_18rows');
    o(ops, 'svc.cd410ServiceEndToEndJsOnly', 'cd410_service_end_to_end_jsOnly', undefined, true);
    fixtures.push(fx('svc_apply_activity_exempt_and_cd410', '_applyActivityExempt 全矩阵（豁免/denied 细分计数/浮点 0.3/0.1 边界/配置 [] 与 high+ultra/双臂同中）+ CD410 双路径（18 行 derived → 57 键 service 路径 healthy activity_high vs 完整 90 anchors 直调 exemptDenied sell_driven_activity）。', 'test/_test_cheat_gate_engine.cjs H + spec §9.7/§13 #9', ops, 'service 端到端 op jsOnly（Jev v1 stub 答案）；纯函数双路径 op 非 jsOnly，Rust 必测。'));
  }

  return fixtures;
}

// ───────────────────────── 8. service_v2 ─────────────────────────

function buildServiceV2Fixtures() {
  const fixtures = [];
  const z = H.zerodayData();
  const zSnap = mods().SN.buildSnapshotFromRows(z.rows, z.tokenMeta);
  const zLastMs = Math.max(...z.rows.map((r) => Date.parse(r.block_time)));
  const zMetaForService = {
    symbol: 'ZERODAY', platform: 'flap',
    createdAtMs: Date.parse(z.tokenMeta.createdAt), totalSupply: 1e9,
  };

  // 8.1 factor gate
  {
    const ops = [];
    o(ops, 'svc.v2.gate', 'v2_gate_default', {
      config: { enabled: true }, depsSpec: { factorMode: true },
      calls: [
        { tokenAddress: '0xABC', tokenMeta: {}, context: {}, opts: { awaitMs: 3000 } },
        { tokenAddress: '0xabc', tokenMeta: {}, context: {}, opts: {} },
        { tokenAddress: '0xabc', tokenMeta: {}, context: {}, opts: { ruleset: 'g23NoE', awaitMs: 1, forceRecheck: true, recheckUnhealthy: false, anchorMs: 1 } },
      ],
    });
    o(ops, 'svc.v2.gate', 'v2_gate_always_recheck_config', {
      config: { enabled: true, gate: { alwaysRecheck: true } }, depsSpec: { factorMode: true },
      calls: [{ tokenAddress: '0xtok', tokenMeta: {}, context: {}, opts: {} }],
    });
    o(ops, 'svc.v2.gate', 'v2_gate_disabled', {
      config: {}, depsSpec: { factorMode: true },
      calls: [{ tokenAddress: '0xtok', opts: {} }],
    });
    o(ops, 'svc.v2.gate', 'v2_gate_invalid_token', {
      config: { enabled: true }, depsSpec: { factorMode: true },
      calls: [{ tokenAddress: '', opts: {} }, { tokenAddress: null, opts: {} }, { tokenAddress: undefined, opts: {} }],
    });
    o(ops, 'svc.v2.gate', 'v2_gate_judge_cheat_twice_no_state', {
      config: { enabled: true }, depsSpec: { factorMode: true, factorJudge: { result: {
        status: 'analyzed', grade: 'cheat', reasons: [{ level: 'cheat', code: 'A_strong:equal_amount_split' }],
        levels: { equalAmountSplit: 3 }, buckets: { activityLevel: 'mid' }, anchors: {},
      } } },
      calls: [{ tokenAddress: '0xc1', opts: {} }, { tokenAddress: '0xc1', opts: { forceRecheck: true } }],
    });
    o(ops, 'svc.v2.gate', 'v2_gate_judge_cheat_high_no_exempt_transform', {
      config: { enabled: true }, depsSpec: { factorMode: true, factorJudge: { result: {
        status: 'analyzed', grade: 'cheat', reasons: [{ level: 'cheat', code: 'A_strong:wash_pair' }],
        levels: {}, buckets: { activityLevel: 'high' }, anchors: {},
      } } },
      calls: [{ tokenAddress: '0xh1', opts: {} }],
    });
    o(ops, 'svc.v2.gate', 'v2_gate_judge_unhealthy_twice', {
      config: { enabled: true }, depsSpec: { factorMode: true, factorJudge: { result: {
        status: 'analyzed', grade: 'unhealthy', reasons: [{ level: 'unhealthy', code: 'E_low_activity' }],
        levels: {}, buckets: { activityLevel: 'low' }, anchors: {},
      } } },
      calls: [{ tokenAddress: '0xu1', opts: {} }, { tokenAddress: '0xu1', opts: {} }],
    });
    o(ops, 'svc.v2.gate', 'v2_gate_judge_flip_no_unblock_key', {
      config: { enabled: true }, depsSpec: { factorMode: true, factorJudge: { result: { status: 'analyzed', grade: 'healthy', reasons: [], levels: {}, buckets: {}, anchors: {} } } },
      calls: [{ tokenAddress: '0xf1', opts: { forceRecheck: true } }],
    });
    o(ops, 'svc.v2.gate', 'v2_gate_judge_throw_fail_open', {
      config: { enabled: true }, depsSpec: { factorMode: true, factorJudge: { throw: { message: 'boom' } } },
      calls: [{ tokenAddress: '0xe1', opts: {} }],
    });
    o(ops, 'svc.v2.gate', 'v2_gate_judge_malformed_grade_unusual', {
      config: { enabled: true }, depsSpec: { factorMode: true, factorJudge: { result: { status: 'weird' } } },
      calls: [{ tokenAddress: '0xm1', opts: {} }],
    });
    fixtures.push(fx('v2_gate_factor_mode', 'v2 因子代 cheat 门：默认 judgeCheatFactor（CF1 恒 healthy + model）两次现评 + Jev 链 opts 全忽略 + alwaysRecheck 不计数 + disabled/invalid_token + stub cheat/unhealthy 不落进程态/不豁免/不翻案 + 异常 fail-open {status:fail,reason:factor_error}。', 'test/_test_factor_responders.cjs F + spec §9.2/§13 #10', ops));
  }

  // 8.2 AF prebuilt + evaluateActFront
  {
    const ops = [];
    const prebuiltZ = { ok: true, pull: { anchorTickCount: 66, capped: false, rows: z.rows }, snapshot: { cheatDerived: zSnap.derived } };
    o(ops, 'svc.v2.evaluateActFront', 'v2_af_prebuilt_real_zeroday', {
      config: { enabled: true }, depsSpec: { factorMode: true },
      calls: [{ tokenAddress: z.tokenMeta.address, tokenMeta: {}, context: {}, opts: { prebuilt: prebuiltZ } }],
    });
    o(ops, 'svc.v2.evaluateActFront', 'v2_af_prebuilt_minTicks_100', {
      config: { enabled: true, minTicks: 100 }, depsSpec: { factorMode: true },
      calls: [{ tokenAddress: z.tokenMeta.address, tokenMeta: {}, context: {}, opts: { prebuilt: prebuiltZ } }],
    });
    o(ops, 'svc.v2.evaluateActFront', 'v2_af_prebuilt_no_cheat_derived', {
      config: { enabled: true }, depsSpec: { factorMode: true },
      calls: [
        { tokenAddress: '0xnd1', context: {}, opts: { prebuilt: { ok: true, pull: { anchorTickCount: 10 }, snapshot: {} } } },
        { tokenAddress: '0xnd2', context: {}, opts: { prebuilt: { ok: true, pull: { anchorTickCount: 10 }, snapshot: null } } },
      ],
    });
    const stubFull = (res) => ({ actFrontFactorJudgeFull: { result: res } });
    const prebuilt10 = { ok: true, pull: { anchorTickCount: 10, capped: false }, snapshot: { cheatDerived: { ...zSnap.derived } } };
    const afCases = [
      ['v2_af_prebuilt_burst_exempt_low', { act: 'low', sbw: 'burst', wash: null, arm: 'burst_arm', trace: { t: 1 }, model: 'factor@AF3' }, {}, prebuilt10, {}],
      ['v2_af_prebuilt_burst_exempt_ultra', { act: 'ultra', sbw: 'burst', wash: null, arm: 'burst_u', trace: {}, model: 'factor@AF3' }, {}, prebuilt10, {}],
      ['v2_af_prebuilt_reject_ultra', { act: 'ultra', sbw: 'none', wash: null, arm: 'ultra', trace: {}, model: 'factor@AF3' }, {}, prebuilt10, {}],
      ['v2_af_prebuilt_reject_wash', { act: 'high', sbw: 'none', wash: 'strong', arm: 'wash', trace: {}, model: 'factor@AF3' }, {}, prebuilt10, {}],
      ['v2_af_prebuilt_high_skip', { act: 'high', sbw: 'none', wash: null, arm: 'high', trace: {}, model: 'factor@AF3' }, {}, prebuilt10, {}],
      ['v2_af_prebuilt_mid_full', { act: 'mid', sbw: 'none', wash: null, arm: 'mid', trace: {}, model: 'factor@AF3' }, {}, prebuilt10, {}],
      ['v2_af_prebuilt_stage_cold_low_mid_full', { act: 'low', sbw: 'none', wash: null, arm: 'near_dead', trace: {}, model: 'factor@AF3' }, { gate: { actStageColdExempt: true } }, { ok: true, pull: { anchorTickCount: 10 }, snapshot: { cheatDerived: { ...zSnap.derived, athVsLaunchPct: 79.9 } } }, {}],
      ['v2_af_prebuilt_stage_cold_hot_80', { act: 'low', sbw: 'none', wash: null, arm: 'x', trace: {}, model: 'factor@AF3' }, { gate: { actStageColdExempt: true } }, { ok: true, pull: { anchorTickCount: 10 }, snapshot: { cheatDerived: { ...zSnap.derived, athVsLaunchPct: 80 } } }, {}],
      ['v2_af_prebuilt_stage_cold_ath_null', { act: 'low', sbw: 'none', wash: null, arm: 'x', trace: {}, model: 'factor@AF3' }, { gate: { actStageColdExempt: true } }, { ok: true, pull: { anchorTickCount: 10 }, snapshot: { cheatDerived: { ...zSnap.derived, athVsLaunchPct: null } } }, {}],
      ['v2_af_prebuilt_judge_arm_trace_missing', { act: 'low', sbw: 'none', wash: null, model: 'factor@AF3' }, {}, prebuilt10, {}],
      ['v2_af_prebuilt_judge_throw', { act: 'low', sbw: 'none', wash: null, model: 'factor@AF3' }, {}, prebuilt10, { throw: { message: 'judge boom' } }],
    ];
    for (const [id, judgeRes, cfg, pb, optOverride] of afCases) {
      const deps = optOverride.throw
        ? { factorMode: true, actFrontFactorJudgeFull: { throw: optOverride.throw } }
        : { factorMode: true, ...stubFull(judgeRes) };
      o(ops, 'svc.v2.actFrontFromPrebuilt', id, {
        config: { enabled: true, ...cfg }, depsSpec: deps, prebuilt: pb,
      });
    }
    o(ops, 'svc.v2.evaluateActFront', 'v2_af_disabled_and_invalid', {
      config: {}, depsSpec: { factorMode: true },
      calls: [{ tokenAddress: '0xt', opts: {} }],
    });
    o(ops, 'svc.v2.evaluateActFront', 'v2_af_invalid_token', {
      config: { enabled: true }, depsSpec: { factorMode: true },
      calls: [{ tokenAddress: '', opts: {} }],
    });
    o(ops, 'svc.v2.evaluateActFront', 'v2_af_factor_mode_false_disabled', {
      config: {}, depsSpec: { factorMode: false },
      calls: [{ tokenAddress: '0xt', opts: {} }],
    });
    fixtures.push(fx('v2_af_prebuilt', 'evaluateActFront prebuilt 路径：真实 ZERODAY derived → assessed low reject_low + arm/trace；minTicks/无 derived/异常 fail-open；stub judge 全路由（burst_exempt low/ultra、reject_ultra/wash、high_skip、mid_full）；stageCold 阶段前提（ath 79.9/80/null）；act=low 才附 stallRestart；disabled/invalid_token。', 'test/_test_act_front_gate.cjs + _test_gate_layer.cjs B + spec §9.3/§13 #10', ops));
  }

  // 8.3 AF non-prebuilt chain + mem/DB pull + anchorMs + settle
  {
    const ops = [];
    const flowRows = H.flowTicks(9);
    const memPullOk = { rows: flowRows, anchorTickCount: 9, capped: false };
    o(ops, 'svc.v2.evaluateActFront', 'v2_af_chain_mem_hit_stub_judge', {
      config: { enabled: true, settleDelayMs: 0 }, depsSpec: {
        factorMode: true, pullTicks: 'hit', mem: memPullOk,
        actFrontFactorJudge: { result: { act: 'high', sbw: 'none', wash: null, model: 'factor@AF3' } },
        db: { events: [{ payload: { creator: '0xcr', txHash: '0xtx' } }] },
      },
      calls: [{ tokenAddress: '0xtok', tokenMeta: H.FLOW_META, context: {}, opts: {} }],
    });
    o(ops, 'svc.v2.evaluateActFront', 'v2_af_chain_mem_miss_anchor_passthrough', {
      config: { enabled: true, settleDelayMs: 0, settleFlushMs: 600 }, depsSpec: {
        factorMode: true, pullTicks: 'miss', db: { rows: z.rows, events: [] },
        actFrontFactorJudge: { result: { act: 'low', sbw: 'none', wash: null, model: 'factor@AF3' } },
      },
      calls: [{ tokenAddress: z.tokenMeta.address, tokenMeta: zMetaForService, context: {}, opts: { anchorMs: zLastMs + 1000 } }],
    });
    o(ops, 'svc.v2.evaluateActFront', 'v2_af_chain_mem_miss_capped_head_lte', {
      config: { enabled: true, settleDelayMs: 0, pullLimit: 10, headLimit: 10 }, depsSpec: {
        factorMode: true, pullTicks: 'miss', db: { rows: z.rows.slice(50), events: [] },
        actFrontFactorJudge: { result: { act: 'mid', sbw: 'none', wash: null, model: 'factor@AF3' } },
      },
      calls: [{ tokenAddress: z.tokenMeta.address, tokenMeta: zMetaForService, context: {}, opts: { anchorMs: zLastMs + 1000 } }],
    });
    o(ops, 'svc.v2.actFrontChain', 'v2_af_chain_insufficient_ticks', {
      config: { enabled: true, settleDelayMs: 0 }, depsSpec: {
        factorMode: true, pullTicks: 'hit', mem: { rows: flowRows.slice(0, 2), anchorTickCount: 2, capped: false },
        actFrontFactorJudge: { result: { act: 'mid', sbw: 'none', wash: null, model: 'factor@AF3' } },
      },
      tokenAddress: '0xtok', tokenMeta: H.FLOW_META, context: {}, opts: {},
    });
    o(ops, 'svc.v2.actFrontChain', 'v2_af_chain_judge_throw', {
      config: { enabled: true, settleDelayMs: 0 }, depsSpec: {
        factorMode: true, pullTicks: 'hit', mem: memPullOk,
        actFrontFactorJudge: { throw: { message: 'chain judge boom' } },
      },
      tokenAddress: '0xtok', tokenMeta: H.FLOW_META, context: {}, opts: {},
    });
    o(ops, 'svc.v2.actFrontChain', 'v2_af_chain_cooldown', {
      config: { enabled: true, settleDelayMs: 0 }, depsSpec: {
        factorMode: true, pullTicks: 'hit', mem: memPullOk, nowMs: 1000,
        actFrontFactorJudge: { result: { act: 'mid', sbw: 'none', wash: null, model: 'factor@AF3' } },
      },
      tokenAddress: '0xtok', tokenMeta: H.FLOW_META, context: {}, opts: {},
    });
    // waitIdle / settle 双模
    o(ops, 'svc.v2.evaluateActFront', 'v2_af_chain_waitIdle_hit_with_mem', {
      config: { enabled: true, settleDelayMs: 4000, settleFlushMs: 600 }, depsSpec: {
        factorMode: true, pullTicks: 'hit', mem: memPullOk, waitIdle: 'hit',
        actFrontFactorJudge: { result: { act: 'mid', sbw: 'none', wash: null, model: 'factor@AF3' } },
      },
      calls: [{ tokenAddress: '0xtok', tokenMeta: H.FLOW_META, context: {}, opts: {} }],
    });
    o(ops, 'svc.v2.evaluateActFront', 'v2_af_chain_waitIdle_timeout_with_mem', {
      config: { enabled: true, settleDelayMs: 4000, settleFlushMs: 600 }, depsSpec: {
        factorMode: true, pullTicks: 'hit', mem: memPullOk, waitIdle: 'timeout',
        actFrontFactorJudge: { result: { act: 'mid', sbw: 'none', wash: null, model: 'factor@AF3' } },
      },
      calls: [{ tokenAddress: '0xtok', tokenMeta: H.FLOW_META, context: {}, opts: {} }],
    });
    o(ops, 'svc.v2.evaluateActFront', 'v2_af_chain_waitIdle_hit_no_mem_settle_flush', {
      config: { enabled: true, settleDelayMs: 4000, settleFlushMs: 600 }, depsSpec: {
        factorMode: true, waitIdle: 'hit', db: { rows: flowRows, events: [] },
        actFrontFactorJudge: { result: { act: 'mid', sbw: 'none', wash: null, model: 'factor@AF3' } },
      },
      calls: [{ tokenAddress: '0xtok', tokenMeta: H.FLOW_META, context: {}, opts: {} }],
    });
    o(ops, 'svc.v2.evaluateActFront', 'v2_af_chain_no_waitIdle_fixed_settle', {
      config: { enabled: true, settleDelayMs: 4000, settleFlushMs: 600 }, depsSpec: {
        factorMode: true, pullTicks: 'hit', mem: memPullOk,
        actFrontFactorJudge: { result: { act: 'mid', sbw: 'none', wash: null, model: 'factor@AF3' } },
      },
      calls: [{ tokenAddress: '0xtok', tokenMeta: H.FLOW_META, context: {}, opts: {} }],
    });
    fixtures.push(fx('v2_af_chain_and_mem', '_actFrontFactorChain 非 prebuilt：mem hit（无 arm/trace）+ mem miss（等待 settleFlushMs + anchorMs 透传 tail/head lte）+ capped head 去重 + minTicks/异常/冷却 + waitIdle 双模/固定 settle。', 'test/_test_act_front_gate.cjs G + _test_cheat_mem_pull_ticks.cjs B + spec §9.3/§9.5/§13 #10', ops));
  }

  // 8.4 engine hooks
  {
    const ops = [];
    const mkSvc = (result, throwSpec) => ({ monkey: throwSpec ? { throw: throwSpec } : { result } });
    const hookCases = [
      ['af_hook_early_disabled_flag_false', { _actFrontGateEnabled: false, serviceSpec: mkSvc({ status: 'assessed', path: 'mid_full' }), tokenAddress: '0xt', token: { symbol: 'T' }, signalId: 'sig1', ctx: {} }],
      ['af_hook_early_service_null', { _actFrontGateEnabled: true, serviceSpec: null, tokenAddress: '0xt', token: { symbol: 'T' }, signalId: 'sig1', ctx: {} }],
      ['af_hook_early_service_disabled', { _actFrontGateEnabled: true, serviceSpec: { enabled: false, monkey: { result: { status: 'disabled' } } }, tokenAddress: '0xt', token: { symbol: 'T' }, signalId: 'sig1', ctx: {} }],
      ['af_hook_policy_pass_with_signal', { _actFrontGateEnabled: true, serviceSpec: mkSvc({ status: 'assessed', path: 'mid_full' }), tokenAddress: '0xt', token: { symbol: 'T' }, signalId: 'sig1', ctx: { pointTypePolicy: { actFront: 'pass' } } }],
      ['af_hook_policy_pass_no_signal', { _actFrontGateEnabled: true, serviceSpec: mkSvc({ status: 'assessed', path: 'mid_full' }), tokenAddress: '0xt', token: { symbol: 'T' }, signalId: null, ctx: { pointTypePolicy: { actFront: 'pass' } } }],
      ['af_hook_reject_low', { _actFrontGateEnabled: true, serviceSpec: mkSvc({ status: 'assessed', act: 'low', sbw: 'none', wash: null, path: 'reject_low', version: 'AF3', model: 'factor@AF3', arm: 'near_dead', trace: {} }), tokenAddress: '0xt', token: { symbol: 'T', platform: 'flap', createdAt: 1700000000, creatorAddress: '0xc' }, faState: { totalSupply: 1e9 }, signalId: 'sig1', ctx: {} }],
      ['af_hook_reject_ultra', { _actFrontGateEnabled: true, serviceSpec: mkSvc({ status: 'assessed', act: 'ultra', sbw: 'none', wash: null, path: 'reject_ultra' }), tokenAddress: '0xt', token: { symbol: 'T' }, signalId: 'sig2', ctx: {} }],
      ['af_hook_reject_wash', { _actFrontGateEnabled: true, serviceSpec: mkSvc({ status: 'assessed', act: 'high', sbw: 'none', wash: 'strong', path: 'reject_wash' }), tokenAddress: '0xt', token: { symbol: 'T' }, signalId: 'sig3', ctx: {} }],
      ['af_hook_skip_burst_exempt', { _actFrontGateEnabled: true, serviceSpec: mkSvc({ status: 'assessed', act: 'low', sbw: 'burst', path: 'burst_exempt' }), tokenAddress: '0xt', token: { symbol: 'T' }, signalId: 'sig4', ctx: {} }],
      ['af_hook_skip_restart_exempt', { _actFrontGateEnabled: true, serviceSpec: mkSvc({ status: 'assessed', act: 'low', sbw: 'none', path: 'restart_exempt' }), tokenAddress: '0xt', token: { symbol: 'T' }, signalId: 'sig5', ctx: {} }],
      ['af_hook_skip_high_skip', { _actFrontGateEnabled: true, serviceSpec: mkSvc({ status: 'assessed', act: 'high', sbw: 'none', path: 'high_skip' }), tokenAddress: '0xt', token: { symbol: 'T' }, signalId: 'sig6', ctx: {} }],
      ['af_hook_mid_full_pass', { _actFrontGateEnabled: true, serviceSpec: mkSvc({ status: 'assessed', act: 'mid', sbw: 'none', path: 'mid_full' }), tokenAddress: '0xt', token: { symbol: 'T' }, signalId: 'sig7', ctx: {} }],
      ['af_hook_catch_throw', { _actFrontGateEnabled: true, serviceSpec: mkSvc(null, { message: 'boom af' }), tokenAddress: '0xt', token: { symbol: 'T' }, signalId: 'sig8', ctx: {} }],
      ['af_hook_non_assessed_insufficient', { _actFrontGateEnabled: true, serviceSpec: mkSvc({ status: 'insufficient_ticks', anchorTickCount: 2 }), tokenAddress: '0xt', token: { symbol: 'T' }, signalId: 'sig9', ctx: {} }],
      ['af_hook_non_assessed_fail', { _actFrontGateEnabled: true, serviceSpec: mkSvc({ status: 'fail', reason: 'cooldown' }), tokenAddress: '0xt', token: { symbol: 'T' }, signalId: 'sig10', ctx: {} }],
      ['af_hook_non_assessed_disabled', { _actFrontGateEnabled: true, serviceSpec: mkSvc({ status: 'disabled' }), tokenAddress: '0xt', token: { symbol: 'T' }, signalId: 'sig11', ctx: {} }],
      ['af_hook_non_assessed_timeout', { _actFrontGateEnabled: true, serviceSpec: mkSvc({ status: 'timeout_fail_open' }), tokenAddress: '0xt', token: { symbol: 'T' }, signalId: 'sig12', ctx: {} }],
      ['af_hook_metadata_update_throw_warn_only', { _actFrontGateEnabled: true, serviceSpec: mkSvc({ status: 'assessed', act: 'mid', sbw: 'none', path: 'mid_full' }), tokenAddress: '0xt', token: { symbol: 'T' }, signalId: 'sig13', ctx: {}, metaUpdateThrow: 'meta fail' }],
      ['af_hook_anchorMs_passthrough', { _actFrontGateEnabled: true, serviceSpec: mkSvc({ status: 'assessed', path: 'mid_full', act: 'mid' }), tokenAddress: '0xt', token: { symbol: 'T' }, signalId: null, ctx: { anchorMs: 1760000000000.5 } }],
    ];
    for (const [id, input] of hookCases) o(ops, 'svc.v2.engineAfHook', id, input);
    // cheat hook
    const cheatCases = [
      ['cheat_hook_healthy', { serviceSpec: mkSvc({ status: 'analyzed', grade: 'healthy', reasons: [], levels: { a: 1 }, buckets: { b: 2 }, anchors: { c: 3 }, model: 'factor@CF1' }), tokenAddress: '0xt', token: { symbol: 'T' }, signalId: 's1' }],
      ['cheat_hook_unhealthy', { serviceSpec: mkSvc({ status: 'analyzed', grade: 'unhealthy', reasons: [{ level: 'unhealthy', code: 'E_low_activity' }], levels: {}, buckets: { activityLevel: 'low' }, anchors: {}, model: 'factor@CF1' }), tokenAddress: '0xt', token: { symbol: 'T' }, signalId: 's2' }],
      ['cheat_hook_cheat_no_signalId', { serviceSpec: mkSvc({ status: 'analyzed', grade: 'cheat', reasons: [{ level: 'cheat', code: 'A_strong:wash_pair' }], levels: {}, buckets: {}, anchors: {}, model: 'factor@CF1' }), tokenAddress: '0xt', token: { symbol: 'T' }, signalId: null }],
      ['cheat_hook_no_grade_fail', { serviceSpec: mkSvc({ status: 'fail', reason: 'factor_error' }), tokenAddress: '0xt', token: { symbol: 'T' }, signalId: 's3' }],
      ['cheat_hook_null_result', { serviceSpec: mkSvc(null), tokenAddress: '0xt', token: { symbol: 'T' }, signalId: 's4' }],
      ['cheat_hook_throw', { serviceSpec: mkSvc(null, { message: 'boom cheat' }), tokenAddress: '0xt', token: { symbol: 'T' }, signalId: 's5' }],
    ];
    for (const [id, input] of cheatCases) o(ops, 'svc.v2.engineCheatFactorHook', id, input);
    // cheatBurstForBp / fa projection source
    const serviceAnchors90 = { ...RICH_ANCHORS, burstLastGapSec: 127, burstExitWaveBuyBnb: 1, burstExitWaveWallets: 3, burstSecSinceWaveEnd: 6, burstWaveSellBackPct: 6.1, burstWaveWalletAvgBnb: 0.3333, burstWaveWalletMedianBnb: 0.4, burstWaveWalletNetBnb: -0.3 };
    o(ops, 'svc.v2.faProjectionSource', 'fa_projection_source_from_service', {
      answers: H.mkAnswers({ stall_burst_wave: H.sbwAns('burst') }), anchors90: serviceAnchors90,
    });
    o(ops, 'svc.v2.cheatBurstForBp', 'cheatBurstForBp_null_info', { cheatInfo: null });
    o(ops, 'svc.v2.cheatBurstForBp', 'cheatBurstForBp_sbw_not_burst', { cheatInfo: { levels: { stallBurstWave: 0 }, anchors: {} } });
    o(ops, 'svc.v2.cheatBurstForBp', 'cheatBurstForBp_null_levels', { cheatInfo: { levels: null, anchors: {} } });
    fixtures.push(fx('v2_engine_hooks_and_projection', '引擎挂点五出口形状（AbstractTradingEngine.prototype 真方法 + fake this）：AF early_disabled/policy_pass/reject/skipCheat/catch/non-assessed info=res/元数据写失败 warn；cheat 因子挂点 healthy/unhealthy/cheat/no-grade/null/throw；_cheatBurstForBp 57 键输入形状（7 additive null + burstWaveWalletNetBnb -0.3 保留）；FA 投影键源清单。', 'test/_test_act_front_gate.cjs D/G + _test_factor_responders.cjs G + spec §9.2/§9.3/§9.7/§9.8/§13 #10', ops));
  }

  // 8.5 DB I/O contracts: pull/shadow/meta/writeRow
  {
    const ops = [];
    const mk = (i) => ({
      block_time: new Date(T0 + i * 1000).toISOString(), block_number: 100 + i, log_index: 0,
      trade_type: 'buy', bnb_amount: 0.1, price_bnb: 1e-9, price_outlier: false,
      trader_address: '0x' + String(i).padStart(40, '0'), sender_address: null, token_amount: 1, quote_token: null,
    });
    const rows10 = Array.from({ length: 10 }, (_, i) => mk(i));
    const rows15 = Array.from({ length: 15 }, (_, i) => mk(i));
    const anchorMs = T0 + 100000;
    const anchorIso = new Date(anchorMs).toISOString();
    const memRows = rows10.map((r, i) => ({ ...r, quote_token: i === 2 ? '0xqq2' : i === 7 ? '0xqq7' : null }));
    const memPull = { rows: rows10, anchorTickCount: 10, capped: false };

    o(ops, 'svc.pull.memHit', 'pull_mem_hit_shape', {
      config: { enabled: true }, depsSpec: { pullTicks: 'hit', mem: { rows: memRows, anchorTickCount: 10, capped: 1 }, db: { rows: rows10 } },
      token: '0xtok', anchorMs,
    });
    o(ops, 'svc.pull.memHit', 'pull_mem_hit_anchor_missing', {
      config: { enabled: true }, depsSpec: { pullTicks: 'hit', mem: { rows: memRows, capped: false }, db: { rows: rows10 } },
      token: '0xtok', anchorMs: null,
    });
    o(ops, 'svc.pull.memHit', 'pull_mem_hit_quote_latest', {
      config: { enabled: true }, depsSpec: { pullTicks: 'hit', mem: { rows: memRows, anchorTickCount: 10, capped: false } },
      token: '0xtok', anchorMs,
    });
    o(ops, 'svc.pull.memMiss', 'pull_mem_miss_wait_and_anchor', {
      config: { enabled: true, settleFlushMs: 600 }, depsSpec: { pullTicks: 'miss', db: { rows: rows10 } },
      token: '0xtok', anchorMs: T0 + 9000,
    });
    o(ops, 'svc.pull.memMiss', 'pull_mem_empty_rows_is_miss', {
      config: { enabled: true, settleFlushMs: 123 }, depsSpec: { pullTicks: 'hit', mem: { rows: [], anchorTickCount: 0, capped: false }, db: { rows: rows10 } },
      token: '0xtok', anchorMs: T0 + 9000,
    });
    o(ops, 'svc.pull.noMem', 'pull_no_mem_direct_db', {
      config: { enabled: true, settleFlushMs: 600 }, depsSpec: { db: { rows: rows10 } },
      token: '0xtok', anchorMs: T0 + 9000,
    });
    o(ops, 'svc.pull.pullTicksDb', 'db_pull_empty', {
      config: { enabled: true }, depsSpec: { db: { rows: [] } }, token: '0xtok', anchorMs: null,
    });
    o(ops, 'svc.pull.pullTicksDb', 'db_pull_partial_no_anchor', {
      config: { enabled: true, pullLimit: 10, headLimit: 10 }, depsSpec: { db: { rows: rows10.slice(0, 5) } }, token: '0xtok', anchorMs: null,
    });
    o(ops, 'svc.pull.pullTicksDb', 'db_pull_partial_anchor_lte', {
      config: { enabled: true, pullLimit: 10, headLimit: 10 }, depsSpec: { db: { rows: rows10.slice(0, 5) } }, token: '0xtok', anchorMs,
    });
    o(ops, 'svc.pull.pullTicksDb', 'db_pull_capped_head_dedup_anchor', {
      config: { enabled: true, pullLimit: 10, headLimit: 10 },
      depsSpec: { db: { rows: rows15.map((r, i) => ({ ...r, log_index: i === 3 ? 0 : 0 })) } },
      token: '0xtok', anchorMs,
    });
    // 满帽但 head 与 tail (block,log) 全重合（15 行用 10 个不同 (block,log)? 用 12 行含重复 log_index）
    const dupRows = rows15.slice(0, 12).map((r, i) => ({ ...r, log_index: i % 2 }));
    o(ops, 'svc.pull.pullTicksDb', 'db_pull_capped_seen_dedup', {
      config: { enabled: true, pullLimit: 10, headLimit: 10 },
      depsSpec: { db: { rows: dupRows } },
      token: '0xtok', anchorMs: null,
    });
    o(ops, 'svc.pull.pullTicksDb', 'db_pull_tail_error', {
      config: { enabled: true }, depsSpec: { db: { rows: rows10, errorTail: 'tail down' } }, token: '0xtok',
    });
    o(ops, 'svc.pull.pullTicksDb', 'db_pull_head_error', {
      config: { enabled: true, pullLimit: 10, headLimit: 10 }, depsSpec: { db: { rows: rows15, errorHead: 'head down' } }, token: '0xtok',
    });
    o(ops, 'svc.pull.watermark', 'watermark_cases', { config: {}, rows: [
      { block_number: 5, log_index: 3 }, { block_number: 9, log_index: 0 },
    ] });
    o(ops, 'svc.pull.watermark', 'watermark_missing_block', { config: {}, rows: [{ log_index: 1 }] });
    o(ops, 'svc.pull.watermark', 'watermark_null_block', { config: {}, rows: [{ block_number: null, log_index: 1 }] });
    o(ops, 'svc.pull.watermark', 'watermark_log_missing', { config: {}, rows: [{ block_number: 7 }] });
    o(ops, 'svc.pull.watermark', 'watermark_empty', { config: {}, rows: [] });
    o(ops, 'svc.pull.latestQuoteToken', 'latest_quote_cases', { config: {}, rows: [
      { quote_token: '0xq1' }, { quote_token: null }, { quote_token: '0xq2' }, { quote_token: '' },
    ] });
    o(ops, 'svc.pull.latestQuoteToken', 'latest_quote_none', { config: {}, rows: [{ quote_token: null }, {}] });

    // shadowAudit
    const wm = { block: 109, log: 0, key: '109:0' };
    o(ops, 'svc.shadowAudit', 'shadow_consistent', {
      config: { enabled: true, settleDelayMs: 0 }, depsSpec: { db: { rows: rows10 } },
      token: '0xtok', memPull: { rows: rows10, watermark: wm, capped: false, anchorTickCount: 10 },
    });
    o(ops, 'svc.shadowAudit', 'shadow_db_extra_rows_after_watermark_filtered', {
      config: { enabled: true, settleDelayMs: 0 }, depsSpec: { db: { rows: rows10.concat([{ ...mk(10), block_number: 110 }]) } },
      token: '0xtok', memPull: { rows: rows10, watermark: wm, capped: false, anchorTickCount: 10 },
    });
    o(ops, 'svc.shadowAudit', 'shadow_db_missing_rows_mismatch', {
      config: { enabled: true, settleDelayMs: 0 }, depsSpec: { db: { rows: rows10.slice(0, 9) } },
      token: '0xtok', memPull: { rows: rows10, watermark: wm, capped: false, anchorTickCount: 10 },
    });
    o(ops, 'svc.shadowAudit', 'shadow_watermark_null_skip', {
      config: { enabled: true, settleDelayMs: 0 }, depsSpec: { db: { rows: rows10.slice(0, 3) } },
      token: '0xtok', memPull: { rows: rows10, watermark: null, capped: false, anchorTickCount: 10 },
    });
    o(ops, 'svc.shadowAudit', 'shadow_watermark_block_null', {
      config: { enabled: true, settleDelayMs: 0 }, depsSpec: { db: { rows: rows10.slice(0, 3) } },
      token: '0xtok', memPull: { rows: rows10, watermark: { block: null, log: 0, key: 'null:0' }, capped: false, anchorTickCount: 10 },
    });
    o(ops, 'svc.shadowAudit', 'shadow_db_error_counts_shadowErrors', {
      config: { enabled: true, settleDelayMs: 0 }, depsSpec: { db: { rows: rows10, errorTail: 'shadow db down' } },
      token: '0xtok', memPull: { rows: rows10, watermark: wm, capped: false, anchorTickCount: 10 },
    });
    // digest 边界：price_outlier null vs false / 字符串 / 0
    const nullOut = rows10.map((r, i) => (i === 0 ? { ...r, price_outlier: null } : r));
    o(ops, 'svc.shadowAudit', 'shadow_digest_null_vs_false_equal', {
      config: { enabled: true, settleDelayMs: 0 }, depsSpec: { db: { rows: nullOut } },
      token: '0xtok', memPull: { rows: rows10, watermark: wm, capped: false, anchorTickCount: 10 },
    });
    const strFalse = rows10.map((r, i) => (i === 0 ? { ...r, price_outlier: 'false' } : r));
    o(ops, 'svc.shadowAudit', 'shadow_digest_string_false_vs_false_equal', {
      config: { enabled: true, settleDelayMs: 0 }, depsSpec: { db: { rows: strFalse } },
      token: '0xtok', memPull: { rows: rows10, watermark: wm, capped: false, anchorTickCount: 10 },
    });
    const strOne = rows10.map((r, i) => (i === 0 ? { ...r, price_outlier: '1' } : r));
    o(ops, 'svc.shadowAudit', 'shadow_digest_string_1_vs_true_mismatch', {
      config: { enabled: true, settleDelayMs: 0 }, depsSpec: { db: { rows: strOne } },
      token: '0xtok', memPull: { rows: rows10.map((r, i) => (i === 0 ? { ...r, price_outlier: true } : r)), watermark: wm, capped: false, anchorTickCount: 10 },
    });
    const zeroOut = rows10.map((r, i) => (i === 0 ? { ...r, price_outlier: 0 } : r));
    o(ops, 'svc.shadowAudit', 'shadow_digest_zero_vs_false_mismatch', {
      config: { enabled: true, settleDelayMs: 0 }, depsSpec: { db: { rows: zeroOut } },
      token: '0xtok', memPull: { rows: rows10, watermark: wm, capped: false, anchorTickCount: 10 },
    });
    o(ops, 'svc.shadowAudit', 'shadow_wait_ms_includes_settle_delay', {
      config: { enabled: true, settleDelayMs: 4000 }, depsSpec: { db: { rows: rows10 } },
      token: '0xtok', memPull: { rows: rows10, watermark: wm, capped: false, anchorTickCount: 10 },
    });

    // normalizeMeta
    o(ops, 'svc.normalizeMeta', 'norm_full', {
      config: {}, token: '0xtok',
      tokenMeta: { symbol: 'SYM', name: 'Name', platform: 'flap', createdAtMs: T0, createdAt: 'ignored', totalSupply: 1e9, creatorAddress: '0xeng' },
      pull: { quoteToken: '0xq' }, createMeta: { creator: '0xcrt', txHash: '0xtx' },
    });
    o(ops, 'svc.normalizeMeta', 'norm_createdAtMs_zero_falsy', {
      config: {}, token: '0xtok',
      tokenMeta: { symbol: '', name: null, platform: '', createdAtMs: 0, createdAt: '2026-10-30T00:00:00Z', totalSupply: 0 },
      pull: { quoteToken: null }, createMeta: { creator: '0xcrt', txHash: null },
    });
    o(ops, 'svc.normalizeMeta', 'norm_creator_createMeta_fallback', {
      config: {}, token: '0xtok',
      tokenMeta: {}, pull: {}, createMeta: { creator: '0xcrt', txHash: '0xT' },
    });
    o(ops, 'svc.normalizeMeta', 'norm_no_createMeta', {
      config: {}, token: '0xtok', tokenMeta: { platform: 'fourmeme', createdAtMs: T0 }, pull: { quoteToken: '0xq' },
    });
    o(ops, 'svc.normalizeMeta', 'norm_invalid_createdAtMs_rangeerror', {
      config: {}, token: '0xtok', tokenMeta: { createdAtMs: Infinity }, pull: {},
    });
    o(ops, 'svc.normalizeMeta', 'norm_invalid_createdAtMs_string_rangeerror', {
      config: {}, token: '0xtok', tokenMeta: { createdAtMs: 'not-a-date' }, pull: {},
    });
    o(ops, 'svc.normalizeMeta', 'norm_createdAtMs_nan_falsy_fallback', {
      config: {}, token: '0xtok', tokenMeta: { createdAtMs: NaN, createdAt: '2026-10-30T00:00:00Z' }, pull: {},
    });

    // loadCreateMeta
    o(ops, 'svc.loadCreateMeta', 'createMeta_payload_txHash', {
      config: {}, depsSpec: { db: { events: [{ payload: { creator: '0xcr', txHash: '0xTx' } }] } },
      token: '0xtok', calls: 2,
    });
    o(ops, 'svc.loadCreateMeta', 'createMeta_payload_tx_hash_snake', {
      config: {}, depsSpec: { db: { events: [{ payload: { creator: '0xcr', tx_hash: '0xTxS' } }] } },
      token: '0xtok', calls: 1,
    });
    o(ops, 'svc.loadCreateMeta', 'createMeta_no_row', {
      config: {}, depsSpec: { db: { events: [] } }, token: '0xtok', calls: 1,
    });
    o(ops, 'svc.loadCreateMeta', 'createMeta_error_fail_open_cached', {
      config: {}, depsSpec: { db: { errorEvents: 'events down' } }, token: '0xtok', calls: 2,
    });
    o(ops, 'svc.loadCreateMeta', 'createMeta_missing_payload_fields', {
      config: {}, depsSpec: { db: { events: [{ payload: {} }] } }, token: '0xtok', calls: 1,
    });

    // writeRow
    const zObs = mods().RM.buildObservation(H.mkAnswers(), RICH_ANCHORS);
    const zMapped = { ...zObs, grade: 'healthy', gradeReasons: [], gradeVersion: 'G24', anchorSellCount: 30 };
    const writePull = {
      rows: z.rows, anchorTickCount: 66, capped: false,
      watermark: { block: 130554139, log: 0, key: '130554139:0' }, quoteToken: null,
    };
    o(ops, 'svc.writeRow', 'writeRow_observed_first_then_second', {
      config: { enabled: true }, depsSpec: { llmVersion: 'D3.77', db: {} }, token: '0xzt', calls: [
        { token: '0xzt', meta: { platform: 'flap' }, pull: writePull, mapped: zMapped, raw: { answers: { a: 1 }, model: 'm1', usage: { t: 1 }, state: 'STATE FULL' }, context: { experimentId: 'exp-1' }, derived: zSnap.derived },
        { token: '0xzt', meta: { platform: 'flap' }, pull: writePull, mapped: zMapped, raw: { answers: { a: 2 }, model: 'm1', usage: null, state: 'STATE FULL' }, context: {}, derived: zSnap.derived },
        { token: '0xzt2', meta: { platform: 'fourmeme' }, pull: writePull, mapped: zMapped, raw: { answers: {}, model: 'm1', usage: null, state: 'STATE TOKEN2' }, context: { experimentId: 'exp-2' }, derived: zSnap.derived },
      ],
    });
    o(ops, 'svc.writeRow', 'writeRow_timeout_and_error_rows', {
      config: { enabled: true }, depsSpec: { llmVersion: 'D3.77', db: {} }, token: '0xzt', calls: [
        { token: '0xzt', meta: { platform: 'flap' }, pull: writePull, mapped: { verdict: 'timeout', failReason: 'jev_timeout_30000ms' }, raw: null, context: {}, derived: zSnap.derived },
        { token: '0xzt2', meta: {}, pull: writePull, mapped: { verdict: 'error', failReason: 'mapper: boom' }, raw: { answers: {}, model: null, usage: null, state: 'S' }, context: {}, derived: zSnap.derived },
      ],
    });
    o(ops, 'svc.writeRow', 'writeRow_raw_null_prompt_not_marked', {
      config: { enabled: true }, depsSpec: { llmVersion: 'D3.77', db: {} }, token: '0xraw', calls: [
        { token: '0xraw', meta: { platform: 'flap' }, pull: writePull, mapped: zMapped, raw: null, context: {}, derived: zSnap.derived },
        { token: '0xraw', meta: { platform: 'flap' }, pull: writePull, mapped: zMapped, raw: { answers: {}, model: 'm', usage: null, state: 'S' }, context: {}, derived: zSnap.derived },
      ],
    });
    o(ops, 'svc.writeRow', 'writeRow_persist_false_skipped', {
      config: { enabled: true, persist: false }, depsSpec: { llmVersion: 'D3.77', db: {} }, token: '0xzt', calls: [
        { token: '0xzt', meta: {}, pull: writePull, mapped: zMapped, raw: { answers: {}, model: 'm', usage: null, state: 'S' }, context: {}, derived: zSnap.derived },
      ],
    });
    o(ops, 'svc.writeRow', 'writeRow_insert_error_loud_warn', {
      config: { enabled: true }, depsSpec: { llmVersion: 'D3.77', db: { insertError: 'insert rejected' } }, token: '0xzt', calls: [
        { token: '0xzt', meta: {}, pull: writePull, mapped: zMapped, raw: { answers: {}, model: 'm', usage: null, state: 'S' }, context: {}, derived: zSnap.derived },
      ],
    });
    o(ops, 'svc.writeRow', 'writeRow_factor_mode_version_CF1', {
      config: { enabled: true }, depsSpec: { factorMode: true, db: {} }, token: '0xzt', calls: [
        { token: '0xzt', meta: {}, pull: writePull, mapped: zMapped, raw: null, context: {}, derived: zSnap.derived },
      ],
    });
    o(ops, 'svc.writeRow', 'writeRow_string_bnb_typeerror', {
      config: { enabled: true }, depsSpec: { llmVersion: 'D3.77', db: {} }, token: '0xstr', calls: [
        {
          token: '0xstr', meta: { platform: 'flap' },
          pull: {
            rows: [mkRow(0, 1, 0, 'buy', '0.1', 1e-9, { trader: '0xaaaa000000000000000000000000000000000001', sender: '0xaaaa000000000000000000000000000000000001', tok: 100 })],
            anchorTickCount: 1, capped: false, watermark: { block: 1, log: 0, key: '1:0' }, quoteToken: null,
          },
          mapped: zMapped, raw: { answers: {}, model: 'm', usage: null, state: 'S' }, context: {}, derived: zSnap.derived,
        },
      ],
    });
    fixtures.push(fx('v2_db_io_contracts', 'active 服务 DB I/O 纯核：_pullTicks mem hit/miss（settleFlushMs + anchorMs 透传）/无 mem；_pullTicksDb 查询形状（select/eq/lte/order/limit、空/未满帽/满帽 head+tail 去重、锚=tail 行数、watermark、latestQuoteToken、错误 throw）；_shadowAudit 对齐/digest（watermark null 跳过、后行过滤、mismatch/error 计数、price_outlier null→false/字符串原样/0）；_normalizeMeta 分支（createdAtMs=0/非法 RangeError/createMeta 兜底）；_loadCreateMeta 查询+缓存（失败 {} 缓存）；_writeRow row+digest 全键（jev_prompt 首行/第二行 null、persist:false、insert 失败、verdict observed/timeout/error、CF1 版本域）。', 'spec §9.5/§9.6/§11/§13 #10 + _test_cheat_detection_service.cjs + _test_cheat_mem_pull_ticks.cjs B', ops, '全部注入 fake dbClient / fake timers（waits 记录）；_writeRow/_shadowAudit 纯构建按 spec 纳入迁移对拍。'));
  }

  // 8.6 Jev v1 state machine (jsOnly)
  {
    const ops = [];
    const scenarios = [
      'healthySticky', 'unhealthyReanalyses', 'cheatBlocked', 'forceRecheckUnblock',
      'recheckUnhealthyFalse', 'alwaysRecheck', 'minTicks', 'failCooldown', 'awaitMsLate',
      'inflightJoin', 'timeout', 'bootstrapHealthy', 'bootstrapCheat', 'bootstrapUnhealthy',
    ];
    for (const sc of scenarios) o(ops, 'svc.flow', `flow_${sc}`, { scenario: sc }, true);
    o(ops, 'svc.bootstrapHistory', 'bootstrap_history_query_and_recovery', {
      config: { enabled: true }, depsSpec: {
        llmVersion: 'D3.77',
        db: { bootstrapRows: [
          { verdict: 'observed', analyzed_at: '2026-10-30T00:02:00Z', snapshot_digest: { grade: 'unhealthy', gradeReasons: [{ level: 'unhealthy', code: 'E_low_activity' }], gradeVersion: 'G24', levels: { x: 1 }, buckets: { activityLevel: 'low' }, anchors: { sameBlockHoldPct: 5 } } },
          { verdict: 'observed', analyzed_at: '2026-10-30T00:01:00Z', snapshot_digest: { grade: 'cheat', gradeReasons: [{ level: 'cheat', code: 'A_strong:wash_pair' }], gradeVersion: 'G24', levels: { washPair: 3 }, buckets: { activityLevel: 'mid' }, anchors: { washPairCount: 5 } } },
          { verdict: 'observed', analyzed_at: '2026-10-30T00:00:00Z', snapshot_digest: { grade: 'healthy', gradeReasons: [], gradeVersion: 'G24', levels: {}, buckets: { activityLevel: 'high' }, anchors: {} } },
        ] },
      },
      token: '0xbt',
    }, true);
    fixtures.push(fx('v1_state_machine_jsOnly', 'Jev v1 驱动状态机（不迁；参考 oracle）：healthy 粘滞 / unhealthy 每信号重判 / cheat 拉黑秒回 / forceRecheck 翻案 / recheckUnhealthy=false 粘滞 / alwaysRecheck / minTicks / fail 冷却 / awaitMs+late / inflight join / timeout 行 / bootstrap 恢复三态 / _bootstrapHistory 查询与恢复形状。', 'test/_test_cheat_detection_service.cjs + spec §9.6/§11/§13 #10', ops, 'jsOnlyExpectIds：Jev v1 状态机不迁（Gate 0）；保留为回滚基线与 M5 参考 oracle，Rust typed harness 跳过。'));
  }

  return fixtures;
}

// ───────────────────────── 9. fa_projection_shape ─────────────────────────

function buildFaProjectionFixtures() {
  const fixtures = [];
  const ops = [];
  const LV = {
    equalAmountSplit: 2, coordinatedSellBack: null, creatorFrontRun: 1, sellDispersion: 0,
    stallBurstWave: 1, amountTiering: null, sameBlockBuyWave: 3, insiderSupplySell: null,
    slowGrindPump: 2, washPair: 3, activityLevel: 0, bundledDominance: 2, holdingsBalance: 3,
    abnormalBehavior: 2, burstSpikeConcentration: 3, strongBackerPressure: 3,
  };
  const AN = {
    sameBlockHoldPct: 66.1, equalBandHoldPct: 57.2, washPairCount: 10, washPairSellPct: 95.1,
    washPairBuyPct: 27.3, top1HoldSupplyPct: 25.6, top1HoldCircPct: 53.4, famousDominancePct: 87.5,
    famousDominanceLevel: 'high', famousDominance: 2, top2HoldSupplyPct: 9.4,
    top1Top2HoldSupplyPct: 35, top1Top2FirstBuyGapSec: 1, posHolderCount: 23,
    top1Top2HoldCircPct: 76.1, top3HoldCircPct: 78.5, clusterHoldSupplyPct: 14.5,
    t1PlusClusterSupplyPct: 40.1, burstMaxGapSec: 65, burstWaveBuyBnb: 1.02, burstWaveWallets: 5,
    noBuySellPct: 63.3, maxBlockBuyCount: 8, maxBlockBuyPct: 58.8, maxBlockPreGapSec: 412,
    sameAmountWalletPct: 66.7, creatorPeakHoldSupplyPct: 35.2, spikeBuyPctInBurst: 99.3,
    spikeHoldPctAll: 96.7, anchorBuySellRatio: 4.74, routerEntryBuyPct: 42.9,
  };
  o(ops, 'fa.buildWithCheat', 'fa_default_cg_null_59_keys', { cheatFactors: null });
  o(ops, 'fa.buildWithCheat', 'fa_curated_cg28_and_code_levels', {
    cheatFactors: {
      grade: 'unhealthy', unhealthyGrades: 2, blocked: false, levels: LV, anchors: AN,
      strongbackerLike: 1,
      codeLevels: { washPair: { level: 3, bucket: 'strong' }, insiderSupplySell: { level: 2, bucket: 'moderate' } },
    },
  });
  o(ops, 'fa.buildWithCheat', 'fa_curated_cheat_blocked', {
    cheatFactors: {
      grade: 'cheat', unhealthyGrades: 0, blocked: true, levels: { washPair: 3 }, anchors: { washPairCount: 10 },
      codeLevels: { washPair: { level: null, bucket: null }, insiderSupplySell: { level: null, bucket: null } },
    },
  });
  o(ops, 'fa.buildWithServiceProjection', 'fa_from_service_57_anchors', {
    answers: H.mkAnswers({ stall_burst_wave: H.sbwAns('burst') }),
    anchors90: RICH_ANCHORS,
    grade: 'healthy', unhealthyGrades: 0, blocked: false,
    codeLevels: { washPair: { level: 1, bucket: 'weak' }, insiderSupplySell: { level: null, bucket: null } },
    strongbackerLike: 0,
  });
  o(ops, 'fa.preCheatAlmostLaunch', 'fa_precheat_almost_launch_steps');
  fixtures.push(fx('fa_projection_shape', 'FA 作弊键投影：默认 _cg=null → 本模块 59 键=56 null+3 zero；curated _cg（含 levels 16/anchors 34/strongbackerLike/codeLevels）→ 投影值；service 57 键 levels/anchors 经真实链路 → routerEntryBuyPct/posHolderCount/bpHolderConcentration 恒 null；CD381 preCheatResult/priceBackToAlmostLaunch 与 mark 重锚序列。', 'test/_test_cheat_gate_engine.cjs D + spec §9.8/§13 #11', ops, 'FA 投影属 richer-fa 域；此处录本模块消费契约（59/61 键来源与白名单缺口）。'));
  return fixtures;
}

// ───────────────────────── 元数据与写盘 ─────────────────────────

const DOMAIN_DEFS = [
  {
    domain: 'snapshot_zeroday_66',
    relFile: 'snapshot_zeroday_66.json',
    module: 'richer-analysis::cheat_snapshot',
    jsModules: [
      'src/market-analysis/cheat-snapshot.js',
      'src/market-analysis/launch-price.js',
      'src/market-analysis/stall-restart.js',
      'src/trading-engine/pre-check/aggregator-routers.js',
      'config/rosters/famous-copy-wallets.json',
      'scripts/cheat-detection/fixtures/zeroday-66.json',
    ],
    build: buildZerodayFixtures,
  },
  {
    domain: 'snapshot_micro_cases',
    relFile: 'snapshot_micro_cases.json',
    module: 'richer-analysis::cheat_snapshot',
    jsModules: [
      'src/market-analysis/cheat-snapshot.js',
      'src/market-analysis/launch-price.js',
      'src/market-analysis/stall-restart.js',
      'src/trading-engine/pre-check/aggregator-routers.js',
      'config/rosters/famous-copy-wallets.json',
    ],
    build: buildMicroFixtures,
  },
  {
    domain: 'state_builder',
    relFile: 'state_builder.json',
    module: 'richer-analysis::cheat_state_builder',
    jsModules: [
      'src/market-analysis/cheat-state-builder.js',
      'src/market-analysis/cheat-snapshot.js',
      'src/market-analysis/launch-price.js',
      'src/market-analysis/stall-restart.js',
      'src/trading-engine/pre-check/aggregator-routers.js',
    ],
    build: buildStateFixtures,
  },
  {
    domain: 'mapper_observation',
    relFile: 'mapper_observation.json',
    module: 'richer-analysis::cheat_result_mapper',
    jsModules: [
      'src/market-analysis/cheat-result-mapper.js',
    ],
    build: buildMapperFixtures,
  },
  {
    domain: 'grade_golden42_and_channels',
    relFile: 'grade_golden42_and_channels.json',
    module: 'richer-analysis::cheat_grade',
    jsModules: [
      'src/market-analysis/cheat-grade.js',
      'src/market-analysis/cheat-result-mapper.js',
      'src/market-analysis/act-stage.js',
      'scripts/cheat-detection/data/cheat-grade-golden-42.json',
    ],
    build: buildGradeFixtures,
  },
  {
    domain: 'shadow_judge',
    relFile: 'shadow_judge.json',
    module: 'richer-analysis::cheat_shadow_judge',
    jsModules: [
      'src/market-analysis/cheat-shadow-judge.js',
    ],
    build: buildShadowFixtures,
  },
  {
    domain: 'service_exemption',
    relFile: 'service_exemption.json',
    module: 'richer-analysis::cheat_service',
    jsModules: [
      'src/market-analysis/CheatCheckService.js',
      'src/market-analysis/cheat-snapshot.js',
      'src/market-analysis/cheat-state-builder.js',
      'src/market-analysis/cheat-result-mapper.js',
      'src/market-analysis/cheat-grade.js',
      'src/market-analysis/cheat-shadow-judge.js',
      'src/market-analysis/act-stage.js',
      'src/market-analysis/stall-restart.js',
      'src/market-analysis/launch-price.js',
      'src/market-analysis/factor-responders.js',
      'src/market-analysis/factor-pre-buy-check.js',
      'src/trading-engine/pre-check/aggregator-routers.js',
    ],
    build: buildServiceExemptionFixtures,
  },
  {
    domain: 'service_v2',
    relFile: 'service_v2.json',
    module: 'richer-analysis::cheat_service',
    jsModules: [
      'src/market-analysis/CheatCheckService.js',
      'src/market-analysis/cheat-snapshot.js',
      'src/market-analysis/cheat-state-builder.js',
      'src/market-analysis/cheat-result-mapper.js',
      'src/market-analysis/cheat-grade.js',
      'src/market-analysis/cheat-shadow-judge.js',
      'src/market-analysis/act-stage.js',
      'src/market-analysis/stall-restart.js',
      'src/market-analysis/launch-price.js',
      'src/market-analysis/factor-responders.js',
      'src/market-analysis/act-judge.js',
      'src/market-analysis/factor-pre-buy-check.js',
      'src/trading-engine/pre-check/aggregator-routers.js',
      'src/trading-engine/core/AbstractTradingEngine.js',
      'src/trading-engine/core/gate-layer.js',
      'src/services/FourMemeFactorAggregator.js',
    ],
    build: buildServiceV2Fixtures,
  },
  {
    domain: 'fa_projection_shape',
    relFile: 'fa_projection_shape.json',
    module: 'richer-analysis::cheat_service + richer-fa::projection',
    jsModules: [
      'src/services/FourMemeFactorAggregator.js',
      'src/market-analysis/cheat-result-mapper.js',
      'src/market-analysis/cheat-grade.js',
      'src/market-analysis/cheat-snapshot.js',
      'src/market-analysis/launch-price.js',
      'src/market-analysis/stall-restart.js',
      'src/market-analysis/act-stage.js',
    ],
    build: buildFaProjectionFixtures,
  },
];

function sourceShaMap(files) {
  const out = {};
  for (const rel of files) out[rel] = sha256Hex(fs.readFileSync(path.join(ROOT, rel)));
  return out;
}

function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = canonical(v[k]);
    return out;
  }
  return v;
}

async function materializeDomain(def) {
  const rawFixtures = def.build();
  const fixtures = [];
  const fileExpectIds = [];
  const fileJsOnly = [];
  for (const f of rawFixtures) {
    if (!f.id) throw new Error(`${def.domain}: fixture 缺 id`);
    const expectIds = [];
    const seen = new Set();
    const opsOut = [];
    const expect = {};
    for (const opDef of f.ops) {
      if (!opDef.expectId) throw new Error(`${f.id}: op 缺 expectId`);
      if (seen.has(opDef.expectId)) throw new Error(`${f.id}: expectId 重复 ${opDef.expectId}`);
      seen.add(opDef.expectId);
      expectIds.push(opDef.expectId);
      const inputEnc = encode(opDef.input === undefined ? {} : opDef.input);
      validateEncoded(inputEnc);
      let expectedEnc;
      try {
        const got = await H.executeOp(opDef.op, opDef.input === undefined ? {} : opDef.input);
        expectedEnc = encode(got);
        validateEncoded(expectedEnc);
      } catch (e) {
        const err = e instanceof Error ? e : new Error(String(e));
        expectedEnc = encode(err);
        validateEncoded(expectedEnc);
      }
      const opEntry = { op: opDef.op, expectId: opDef.expectId, input: inputEnc };
      if (opDef.jsOnly === true) opEntry.jsOnly = true;
      opsOut.push(opEntry);
      expect[opDef.expectId] = expectedEnc;
      if (opDef.jsOnly === true) {
        if (fileJsOnly.includes(opDef.expectId)) throw new Error(`${f.id}: jsOnlyExpectIds 重复 ${opDef.expectId}`);
        fileJsOnly.push(opDef.expectId);
      }
    }
    for (const eid of fileExpectIds) {
      if (seen.has(eid)) throw new Error(`${def.domain}: expectId 跨 fixture 重复 ${eid}`);
    }
    for (const eid of expectIds) fileExpectIds.push(eid);
    fixtures.push({
      id: f.id,
      description: f.description,
      sourceTest: f.sourceTest || null,
      notes: f.notes || null,
      ops: opsOut,
      expect,
    });
  }
  const shaMap = sourceShaMap(def.jsModules);
  const doc = {
    schemaVersion: 1,
    file: def.relFile,
    module: def.module,
    jsModule: def.jsModules,
    baselineCommit: BASELINE_COMMIT,
    nodeVersion: NODE_VERSION,
    generatedBy: GENERATED_BY,
    spec: SPEC_REL,
    specSha256: SPEC_SHA256,
    sourceSha256: shaMap,
    clock: { tz: 'UTC', frozenNowMs: H.FROZEN_NOW_MS, note: 'service 路径显式注入 now / fake timers；禁止真墙钟' },
    tolerance: { nonFloat: 'exact', floatAbs: 1e-9, floatRel: 1e-9, note: '非浮点/整数/布尔/字符串/数组序严格；浮点 abs/rel ≤1e-9；缺失 ≠ null ≠ undefined；$jsNumber 区分 NaN/±Infinity/-0' },
    encoding: 'scripts/rust-parity/core-fixture-codec.cjs',
    expectIds: fileExpectIds,
    jsOnlyExpectIds: fileJsOnly,
    fixtures,
  };
  return { def, doc };
}

async function buildIndex(metas) {
  const files = [];
  const allModules = new Set();
  let totalFixtures = 0; let totalOps = 0; let totalBytes = 0; const totalJsOnly = [];
  for (const m of metas) {
    const text = JSON.stringify(m.doc, null, 2) + '\n';
    const bytes = Buffer.byteLength(text, 'utf8');
    const sha = sha256Hex(text);
    const fixtureCount = m.doc.fixtures.length;
    const opCount = m.doc.fixtures.reduce((s, f) => s + f.ops.length, 0);
    totalFixtures += fixtureCount;
    totalOps += opCount;
    totalBytes += bytes;
    for (const e of m.doc.jsOnlyExpectIds) totalJsOnly.push({ file: m.def.relFile, expectId: e });
    for (const rel of m.def.jsModules) allModules.add(rel);
    files.push({
      domain: m.def.domain,
      file: m.def.relFile,
      bytes,
      sha256: sha,
      fixtureCount,
      fixtureIds: m.doc.fixtures.map((f) => f.id),
      opCount,
      expectCount: m.doc.expectIds.length,
      expectIds: m.doc.expectIds,
      jsOnlyExpectIds: m.doc.jsOnlyExpectIds,
    });
  }
  return {
    schemaVersion: 1,
    generatedBy: GENERATED_BY,
    baselineCommit: BASELINE_COMMIT,
    nodeVersion: NODE_VERSION,
    spec: SPEC_REL,
    specSha256: SPEC_SHA256,
    sourceSha256: sourceShaMap([...allModules].sort()),
    clock: { tz: 'UTC', frozenNowMs: H.FROZEN_NOW_MS, note: 'service 路径显式注入 now / fake timers；禁止真墙钟' },
    encoding: {
      codec: 'scripts/rust-parity/core-fixture-codec.cjs',
      conventions: 'NaN/±Infinity/-0→$jsNumber; undefined→$jsUndefined; Set→$jsSet; Map→$jsMap; Error→$jsThrow; 缺失键不出现（缺失≠null≠undefined）',
    },
    rustHarness: {
      jsOracle: 'scripts/rust-parity/m3-cheat-harness.cjs',
      recorder: GENERATED_BY,
      fixtureSchema: '每文件: {schemaVersion,file,module,jsModule[],baselineCommit,nodeVersion,generatedBy,spec,specSha256,sourceSha256,clock,tolerance,encoding,expectIds[],jsOnlyExpectIds[],fixtures[{id,description,sourceTest,notes,ops[{op,expectId,input(encoded),jsOnly?}],expect{expectId:encoded}}]}',
      replay: '解码 op.input → 执行同名 op（JS oracle 语义见 ops 目录）→ 编码结果与 expect[expectId] 逐位比较（$jsThrow 表示抛出同名/同 message 异常；jsOnlyExpectIds 对应 op 由 Rust typed harness 跳过）。',
      types: {
        TickRow: '{block_time,block_number,log_index,trade_type,bnb_amount,price_bnb,price_outlier,trader_address,sender_address,token_amount,quote_token,tx_hash?}',
        TokenMeta: '{address?,symbol,name,platform,quoteToken,createdAt,creatorAddress,totalSupply?,launchPriceBnb?,createTxHash?}',
        Snapshot: '{tokenMeta,anchor:{tickCount},capped,dtBase,ticks[15],wallets[12],derived[182]}',
        Derived: '182 键（键序见 zeroday_key_orders.derivedKeys）',
        Answers: 'Jev 答案对象 {id:{type:"choice",choice,probabilities}}（mapper strict 三现象题 + 容缺 ext/activity）',
        Observation: '{phenomena[3],extLevels[6],activityLevel,bundledDominance,anchors[90]}',
        Config: '{enabled?,timeoutMs?,settleDelayMs?,minTicks?,failCooldownMs?,pullLimit?,headLimit?,settleFlushMs?,persist?,memSource?:{auditShadow?},gate?:{awaitMs?,activityExemptLevels?,actStageColdExempt?,alwaysRecheck?}}',
        DepsSpec: '{factorMode?,nowMs?,llmVersion?,factorJudge?,actFrontFactorJudge?,actFrontFactorJudgeFull?,pullTicks?:"hit"|"miss",mem?,waitIdle?:"hit"|"timeout",db?:{rows?,events?,bootstrapRows?,errorTail?,errorHead?,errorEvents?,insertError?}}',
        JudgeSpec: '"default" | {result:object} | {throw:{name?,message}}',
        Prebuilt: '{ok:true,pull:{rows,anchorTickCount,capped,partial?,fromMem?,watermark?,quoteToken?},snapshot:{cheatDerived?},meta?}',
        Pull: '{rows,anchorTickCount,capped,watermark,quoteToken,fromMem?}',
        Res: '门判定结果对象（grade/reasons/levels/buckets/anchors/...）',
        Clock: '无（fixed FROZEN_NOW_MS 或 fake timers；见 ops 记录 waits）',
      },
      ops: H.OP_CATALOG,
      comparison: {
        nonFloat: 'exact',
        floatTolerance: { abs: 1e-9, rel: 1e-9 },
        missingVsNull: '严格区分（缺失键不出现 vs null vs $jsUndefined）',
        order: '数组顺序敏感；对象键序无关（显式 keys 字段如 zeroday_key_orders / levelsShapes.anchorsKeys / mapper.keyOrders 锁键序）',
        jsThrow: 'expect 为 {$jsThrow:{name,message}} 时 Rust 返回 Err(name,message) 逐字一致',
        jsOnly: 'jsOnlyExpectIds 对应 op（Jev v1 状态机）在 Rust typed harness 跳过；仍保留供 Value 层/参考',
      },
    },
    files,
    stats: {
      totalFixtures,
      totalOps,
      totalExpectIds: totalOps,
      totalJsOnly: totalJsOnly.length,
      totalBytes,
      jsOnly: totalJsOnly,
    },
    gaps: [
      'act-judge.js / AF3 全量规则表（judgeActLevel、judgeStallBurstWave、LINES、judgeActFrontFactorFull/judgeActFrontFactor、actFrontRoute 路由矩阵）归 factor-checks.md §3.5 owner fixture；本 fixtures 只以真实模块输出/stub 输入锁 CheatCheckService 的消费结果与 fail-open 契约。',
      'stall-restart.js evaluateStallRestart（11 腿 legs/fail 顺序、SR_* 常量、null vs {} undefined 语义）归 tpa-sell-gate.md §3.6.5 owner；本 fixtures 只锁 snapshot 侧 9 个 stallRestart* 字段，以及真实模块在 service 结果中出现的 stallRestart 消费形状。',
      'gate-layer.js（cheatGateInfo/decideGateLayer/cheatGateRow/compactCheatComputed/t189SbwBurst/gate_layer_cheat 五态 row）归 factor-checks.md owner；本 fixtures 仅通过 engineCheatFactorHook 锁 cheatGateInfo 12 键消费投影与 M5 钩子出口形状，未重复录制 gate 行/template。',
      'prepareGateLayer（BuyPointCheckService）13 步契约与短路/零 DB 边界归 buy-point-analysis.md owner；本 fixtures 仅以 prebuilt 注入形状锁 _actFrontFactorFromPrebuilt 消费（anchorTickCount 过 cheat 自身 _minTicks、snapshot.cheatDerived 缺失 fail-open）。',
      'Jev v1 驱动状态机（_chain/_actFrontChain/_ensureLlm/_runJev/_bootstrapHistory、sticky/blocked/inflight/awaitMs+late/alwaysRecheck/forceRecheck、activity 豁免变换挂状态机出口）按 Gate 0 不迁：service_v2.json::v1_state_machine_jsOnly 与 service_exemption.json::cd410_service_end_to_end_jsOnly 标 jsOnly，只作参考 oracle。',
      'evaluateActFront factorMode=false 路径不测真实 Jev 链（不引入 JevClient/cheat-questions）；仅测 disabled 短路与 factorMode=true 全路径。',
      '_test_cheat_mem_pull_ticks 构造 collector 需 .env/RPC（UNCONFIGURED_NAME），本 fixtures 以 pullTicks 注入与 fake dbClient 复刻 mem 行环消费形状，不构造 collector（归 richer-collector spec）。',
      'snapshot._watermarkOf/_latestQuoteToken 为实例方法直接调用；_shadowAudit 的 align/digest 为闭包未导出，通过真实 _shadowAudit 行为（stats/warn + fake DB rows）覆盖，未拆独立函数。',
      'state.fmtTable 与 snapshot 内部 17 常量通过内存中给真实源模块追加导出（Module._compile，不落盘）执行真实函数/常量；不改仓库源文件。',
      'FA 投影（fa_projection_shape.json）属 richer-fa 域；本 spec 只录作弊 59/61 键来源与白名单缺口（56 null+3 zero、codeLevels、preCheatResult/priceBackToAlmostLaunch、_cheatBurstForBp 输入形状）。',
      '工具链脚本 scripts/cheat-detection/{lib.mjs,replay.mjs,run.mjs} 与 fixtures.json 366 例不进入运行时，不在本 spec fixture 范围；golden-42 与 zeroday-66 本地数据已录。',
      'TokenPool/BuySignalThrottle 配额（buySignalMaxPerToken）属引擎 M5，不在 service 纯函数范围；service 侧通过 unhealthy 连续真析/healthy 粘滞计数覆盖（jsOnly）。',
      'mapper _phenomenon 三态异常（TypeError .slice / 设计 Error / TypeError .bucket）按 spec §5.2/§16 现状逐字录 $jsThrow，未修正 JS。',
      '57 键白名单缺口按 spec §6.2/§16 逐位复刻：CD410 sell_driven_activity 经 service 57 键不可达（双路径 fixture 锁）、BP67 7 个 additive 字段 null、routerEntryBuyPct/posHolderCount/top1Top2HoldCircPct/top3HoldCircPct 丢失；未修 JS。',
    ],
  };
}

function leakCheck(text) {
  const bad = [];
  const needles = [ROOT, ROOT.replace(/\\/g, '/'), '/Users/', 'file://'];
  for (const n of needles) {
    if (n && text.includes(n)) bad.push(n);
  }
  if (/\/private\/var\/|\/tmp\//.test(text)) bad.push('tmp-path');
  return bad;
}

async function main() {
  const args = process.argv.slice(2);
  const opts = { out: DEFAULT_OUT, selfCheck: false, only: null };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--out') opts.out = path.resolve(args[++i]);
    else if (a === '--self-check') opts.selfCheck = true;
    else if (a === '--only') opts.only = args[++i];
    else if (a === '--help' || a === '-h') {
      console.log('用法: node scripts/rust-parity/record-m3-cheat-fixtures.cjs [--out <dir>] [--self-check] [--only <domain>]');
      return;
    } else throw new Error(`未知参数 ${a}`);
  }
  const defs = DOMAIN_DEFS.filter((d) => !opts.only || d.domain === opts.only || d.relFile === opts.only);
  if (!defs.length) throw new Error(`未知 domain ${opts.only}（可用：${DOMAIN_DEFS.map((d) => d.domain).join(', ')}）`);

  fs.mkdirSync(opts.out, { recursive: true });
  const metas = [];
  const written = [];
  for (const def of defs) {
    const meta = await materializeDomain(def);
    metas.push(meta);
    const text = JSON.stringify(meta.doc, null, 2) + '\n';
    const leaks = leakCheck(text);
    if (leaks.length) throw new Error(`${def.relFile}: 检测到路径泄漏 ${leaks.join(', ')}`);
    const abs = path.join(opts.out, def.relFile);
    fs.writeFileSync(abs, text, 'utf8');
    const bytes = Buffer.byteLength(text, 'utf8');
    const sha = sha256Hex(text);
    written.push({ def, doc: meta.doc, abs, bytes, sha });
    const fixtureCount = meta.doc.fixtures.length;
    const opCount = meta.doc.fixtures.reduce((s, f) => s + f.ops.length, 0);
    console.log(`  [${def.domain}] ${def.relFile}: ${fixtureCount} fixtures / ${opCount} ops / ${meta.doc.jsOnlyExpectIds.length} jsOnly / ${bytes} bytes / sha256=${sha.slice(0, 16)}…`);
    for (const f of meta.doc.fixtures) console.log(`      - ${f.id} (${f.ops.length} ops)`);
  }
  if (!opts.only) {
    const index = await buildIndex(metas);
    const indexText = JSON.stringify(index, null, 2) + '\n';
    const leaks = leakCheck(indexText);
    if (leaks.length) throw new Error(`index.json: 检测到路径泄漏 ${leaks.join(', ')}`);
    fs.writeFileSync(path.join(opts.out, 'index.json'), indexText, 'utf8');
    console.log(`  [index] index.json 已写（fixtures=${index.stats.totalFixtures} ops=${index.stats.totalOps} jsOnly=${index.stats.totalJsOnly} bytes=${index.stats.totalBytes}）`);
  }

  if (opts.selfCheck) {
    console.log('自检：重放 + expectIds/元数据 + 字节确定性 + 路径泄漏 …');
    let bad = 0;
    const totalExpect = metas.reduce((s, m) => s + m.doc.expectIds.length, 0);
    for (const w of written) {
      const diskText = fs.readFileSync(w.abs, 'utf8');
      const disk = JSON.parse(diskText);
      const flat = [];
      for (const f of disk.fixtures) for (const opDef of f.ops) flat.push(opDef.expectId);
      const setDeclared = new Set(disk.expectIds);
      if (setDeclared.size !== disk.expectIds.length) { bad++; console.error(`  ✗ ${w.def.relFile}: expectIds 重复`); }
      for (const id of flat) if (!setDeclared.has(id)) { bad++; console.error(`  ✗ ${w.def.relFile}: expectIds 缺 ${id}`); }
      for (const id of disk.expectIds) if (!flat.includes(id)) { bad++; console.error(`  ✗ ${w.def.relFile}: expectIds 多出 ${id}`); }
      const jsOnlySet = new Set(disk.jsOnlyExpectIds);
      for (const id of jsOnlySet) if (!flat.includes(id)) { bad++; console.error(`  ✗ ${w.def.relFile}: jsOnlyExpectIds 含未声明 ${id}`); }
      const flagged = [];
      for (const f of disk.fixtures) for (const opDef of f.ops) if (opDef.jsOnly === true) flagged.push(opDef.expectId);
      const sameJsOnly = flagged.length === disk.jsOnlyExpectIds.length && flagged.every((x) => jsOnlySet.has(x));
      if (!sameJsOnly) { bad++; console.error(`  ✗ ${w.def.relFile}: op.jsOnly 与 jsOnlyExpectIds 不一致`); }
      if (disk.baselineCommit !== BASELINE_COMMIT) { bad++; console.error(`  ✗ ${w.def.relFile}: baselineCommit 不符`); }
      if (disk.specSha256 !== SPEC_SHA256) { bad++; console.error(`  ✗ ${w.def.relFile}: specSha256 不符`); }
      for (const [rel, sha] of Object.entries(disk.sourceSha256)) {
        const real = sha256Hex(fs.readFileSync(path.join(ROOT, rel)));
        if (real !== sha) { bad++; console.error(`  ✗ ${w.def.relFile}: sourceSha256 漂移 ${rel}`); }
      }
      const leaks = leakCheck(diskText);
      if (leaks.length) { bad++; console.error(`  ✗ ${w.def.relFile}: 路径泄漏 ${leaks.join(', ')}`); }
      for (const f of disk.fixtures) {
        const r = await H.replayFixture(f);
        if (!r.same) {
          bad += r.bad;
          console.error(`  ✗ 重放不一致 ${f.id}: ${JSON.stringify(r.diffs).slice(0, 800)}`);
        } else {
          console.log(`  ✓ 重放一致 ${w.def.relFile} :: ${f.id} (${r.total} ops)`);
        }
      }
      const regen = await materializeDomain(w.def);
      const regenText = JSON.stringify(regen.doc, null, 2) + '\n';
      if (regenText !== diskText) {
        bad++;
        console.error(`  ✗ 字节不一致 ${w.def.relFile}`);
      } else {
        console.log(`  ✓ 字节不变 ${w.def.relFile} sha256=${sha256Hex(regenText).slice(0, 16)}…`);
      }
    }
    if (bad > 0) { console.error(`自检失败：${bad} 项`); process.exit(1); }
    console.log(`自检通过：${totalExpect} expectIds 全部重放一致 + 字节不变 + 无路径泄漏`);
  }
}

if (require.main === module) {
  main().catch((e) => { console.error('录制失败:', e); process.exit(1); });
}

module.exports = {
  buildZerodayFixtures, buildMicroFixtures, buildStateFixtures, buildMapperFixtures,
  buildGradeFixtures, buildShadowFixtures, buildServiceExemptionFixtures,
  buildServiceV2Fixtures, buildFaProjectionFixtures, DOMAIN_DEFS,
};
