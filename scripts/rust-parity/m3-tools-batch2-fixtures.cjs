#!/usr/bin/env node
'use strict';
/**
 * M3 analysis-tools batch 2 JS oracle fixture recorder:
 *   tools.buy_point_state  (buildBuyPointState pure output over real snapshots)
 *   tools.buy_point_run    (buy-point run.mjs --dry CLI: stdout/stderr/archive)
 *
 * Zero DB / zero network. Expected values come from real JS modules.
 * Encoding: scripts/rust-parity/core-fixture-codec.cjs.
 *
 * Usage:
 *   node scripts/rust-parity/m3-tools-batch2-fixtures.cjs          # record
 *   node scripts/rust-parity/m3-tools-batch2-fixtures.cjs --check  # byte compare
 */
process.env.TZ = 'UTC';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'analysis', 'tools');
const SPEC_REL = 'docs/rust-migration/specs/tools/analysis-tools.md';
const BASELINE_COMMIT = '093732b3';
const GENERATED_BY = 'scripts/rust-parity/m3-tools-batch2-fixtures.cjs';
const FROZEN_NOW = 1767225600000;
const SANDBOX = path.join(ROOT, 'scripts', 'rust-parity', 'm3-tools-buy-point-run-sandbox.cjs');
const codec = require('./core-fixture-codec.cjs');
const { encode } = codec;
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const { buildBuyPointSnapshot } = require(path.join(ROOT, 'src/market-analysis/buy-point-snapshot.js'));
const { buildBuyPointState } = require(path.join(ROOT, 'src/market-analysis/buy-point-state-builder.js'));

// ── synthetic fixtures (mirror test/_test_buy_point_lib.cjs helper shapes) ──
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
const metaA = { address: '0x' + 'ab'.repeat(20), symbol: 'TEST', name: 'Test Token', createdAt: T0, creatorAddress: CREATOR, totalSupply: 1e9 };

const rowsB72 = [
  row(10, 'BUY', W_B, 0.2, 1.0 * E9, 1e8),
  row(40, 'BUY', W_C, 0.2, 1.0 * E9, 1e8),
  row(70, 'SELL', W_B, 0.15, 0.98 * E9, 1e8),
  row(87, 'BUY', W_D, 0.3, 1.0 * E9, 1e8),
  row(92, 'SELL', W_E, 0.4, 0.75 * E9, 1e8),
  row(95, 'SELL', W_C, 0.1, 0.75 * E9, 1e8),
  row(98, 'SELL', W_B, 0.1, 0.76 * E9, 1e8),
];

function rowsFtSetup() {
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
  return { rowsFt, rosterFt: new Set([W_FA, W_FB]), metaFt: { ...metaA, address: '0x' + 'cd'.repeat(20) } };
}

function buildStateFixture() {
  const ops = [];
  const add = (id, snapshot) => {
    ops.push({
      op: 'bpState.buildBuyPointState',
      expectId: id,
      input: encode({ snapshot }),
      expect: encode(buildBuyPointState(snapshot)),
    });
  };
  add('state_rowsA', buildBuyPointSnapshot(rowsA, metaA));
  add('state_rowsA_signal_capped', buildBuyPointSnapshot(rowsA, metaA, {
    capped: true,
    signalInfo: { signalId: 'BP-S001', createdAt: T0, firePriceBnb: 1.6 * E9, strategyName: 'buy_3_20' },
  }));
  add('state_rowsA_quote', buildBuyPointSnapshot(rowsA, {
    ...metaA, platform: 'flap', quoteToken: '0x' + '55'.repeat(20),
  }));
  add('state_b72', buildBuyPointSnapshot(rowsB72, metaA));
  const { rowsFt, rosterFt, metaFt } = rowsFtSetup();
  add('state_famous_roster', buildBuyPointSnapshot(rowsFt, metaFt, { famousRoster: rosterFt }));
  add('state_famous_miss', buildBuyPointSnapshot(rowsFt, metaFt, { famousRoster: new Set(['0x' + '99'.repeat(20)]) }));
  add('state_famous_null', buildBuyPointSnapshot(rowsFt, metaFt, { famousRoster: null }));
  add('state_cheatburst67', buildBuyPointSnapshot(rowsA, metaA, {
    cheatBurst: {
      sbw: 1, lastGapSec: 68, exitWaveBuyBnb: 2.04, exitWaveWallets: 55,
      waveWalletNetBnb: 1.83, waveSellBackPct: 10.3, secSinceWaveEnd: 9,
    },
  }));
  add('state_cheatburst_old', buildBuyPointSnapshot(rowsA, metaA, {
    cheatBurst: { sbw: 1, maxGapSec: 58, waveBuyBnb: 0.77, waveWallets: 11 },
  }));
  {
    const rowsW60 = [];
    for (let i = 1; i <= 60; i++) rowsW60.push(row(i, i % 2 ? 'BUY' : 'SELL', '0x' + (1000 + i).toString(16).padStart(40, '0'), 0.01, (1 + i * 0.001) * E9, 1e6));
    add('state_wallets_truncated', buildBuyPointSnapshot(rowsW60, metaA));
  }
  {
    const rowsMany = [];
    for (let i = 1; i <= 320; i++) rowsMany.push(row(i, i % 2 ? 'BUY' : 'SELL', '0x' + (1000 + (i % 10)).toString(16).padStart(40, '0'), 0.01, (1 + i * 0.001) * E9, 1e6));
    add('state_ticks_truncated', buildBuyPointSnapshot(rowsMany, metaA));
  }
  add('state_hard_cap', buildBuyPointSnapshot(rowsA, { ...metaA, name: 'X'.repeat(25000) }));
  add('state_minimal_one_tick', buildBuyPointSnapshot([row(0, 'BUY', W_B, 0.1, 1.0 * E9, 1e8)], metaA));
  add('state_outlier_flag', buildBuyPointSnapshot([
    row(5, 'BUY', W_B, 0.5, 1.0 * E9, 1e8),
    row(10, 'SELL', W_C, 0.1, 9.0 * E9, 1e7, { outlier: true }),
    row(20, 'BUY', W_D, 0.2, 1.1 * E9, 1e8),
  ], metaA));
  // B1: real zero-price full-window snapshot (priceArc ath=0) → `较 ATH ?%`
  add('state_zero_price_arc', buildBuyPointSnapshot([
    row(0, 'BUY', W_B, 0.1, 0, 1e8),
    row(10, 'SELL', W_C, 0.1, 0, 1e7),
  ], metaA));
  {
    const baseSnap = buildBuyPointSnapshot(rowsA, metaA);
    const mk = (id, mutate) => {
      const snap = structuredClone(baseSnap);
      mutate(snap);
      add(id, snap);
    };
    mk('state_arc_ath0_synthetic', (s) => { s.cheatDerived.priceArc.ath = 0; });
    mk('state_arc_ath_negative', (s) => { s.cheatDerived.priceArc.ath = -5; });
    mk('state_arc_ath_null', (s) => { s.cheatDerived.priceArc.ath = null; });
    mk('state_phase_counts_nullish', (s) => {
      s.buyDerived.phaseSplit.preBuyN = null;
      delete s.buyDerived.phaseSplit.postBuyN;
      s.buyDerived.phaseSplit.postSellN = undefined;
    });
  }
  return {
    schemaVersion: 1,
    fixtureId: 'tools.buy_point_state',
    generatedBy: GENERATED_BY,
    baselineCommit: BASELINE_COMMIT,
    spec: SPEC_REL,
    specSha256: sha256(fs.readFileSync(path.join(ROOT, SPEC_REL))),
    nodeVersion: process.version,
    encoding: 'core-fixture-codec.cjs',
    sourceSha256: {
      'src/market-analysis/buy-point-state-builder.js': sha256(fs.readFileSync(path.join(ROOT, 'src/market-analysis/buy-point-state-builder.js'))),
    },
    ops,
  };
}

// ── buy-point run --dry CLI oracle ──
function buildRunCases() {
  const tokA = '0x' + 'ab'.repeat(20);
  const tokCrash = '0x' + 'cd'.repeat(20);
  const tokZero = '0x' + 'ef'.repeat(20);
  const tokBad = '0x' + '12'.repeat(20);
  const crashRows = [
    row(0, 'BUY', W_B, 0.1, 1.0 * E9, 1e8),
    row(5, 'BUY', W_C, 0.1, 0.5 * E9, 2e8),
  ];
  const baseTicks = (tok) => rowsA.map((r) => ({ ...r, token_address: tok }));
  const tokens = {
    [tokA]: { address: tokA, symbol: 'AAA', name: 'A Token', createdAt: T0, creatorAddress: CREATOR, totalSupply: 1e9 },
    [tokCrash]: { address: tokCrash, symbol: 'CR', name: 'Crash', createdAt: T0, creatorAddress: CREATOR, totalSupply: 1e9 },
    [tokZero]: { address: tokZero, symbol: 'ZERO', name: 'Zero', createdAt: T0, creatorAddress: CREATOR, totalSupply: 1e9 },
    [tokBad]: { address: tokBad, symbol: 'BAD', name: 'Bad', createdAt: T0, creatorAddress: CREATOR, totalSupply: 1e9 },
  };
  const pointA = {
    pointId: 'BP-T001', source: 'trades', experimentId: 'exp-12345678', experimentName: 'exp',
    tokenAddress: tokA, tokenSymbol: 'AAA', signalId: 11, signalCreatedAt: T0,
    anchorTimeIso: null, signalInfo: { price: 1.6 * E9, strategyName: 'buy_3_20' },
    anchorTickCount: 18, thin: false, anchorZero: false, capped: false,
    ticksFile: `${tokA}.json`, quoteToken: null,
    forwardReturns: { entryPriceBnb: 1.6 * E9, anchorTimeIso: T0, horizonsSec: [60, 300, 900], byHorizon: { 60: { maxRisePct: 10.5, lastPct: -2.25, pullbackFromMaxPct: -11.54, ticks: 3 } } },
    trade: { buyExecuted: true, buyTradeId: 11, buyAt: T0, episode: { open: false, openQtyToken: 0, costBnb: 0.05, proceedsBnb: 0.06, pnlBnb: 0.01 } },
  };
  const pointCrash = {
    pointId: 'BP-T002', source: 'trades', experimentId: 'exp-12345678', experimentName: 'exp',
    tokenAddress: tokCrash, tokenSymbol: 'CR', signalId: 12, signalCreatedAt: T0,
    signalInfo: { price: 0.5 * E9, strategyName: 'buy_4_20' },
    anchorTickCount: 2, thin: true, anchorZero: false, capped: true,
    ticksFile: `${tokCrash}.json`, quoteToken: null,
    forwardReturns: null,
    trade: { buyExecuted: null, note: 'signal_id 无匹配 trade' },
  };
  const pointZero = {
    pointId: 'BP-S001', source: 'signals', experimentId: 'exp-12345678', experimentName: 'exp',
    tokenAddress: tokZero, tokenSymbol: 'ZERO', signalId: null, signalCreatedAt: T0,
    signalInfo: null, anchorTickCount: 0, thin: false, anchorZero: true, capped: false,
    ticksFile: `${tokZero}.json`, quoteToken: null, forwardReturns: null,
    trade: { buyExecuted: null, note: 'ladder 挖掘点' },
  };
  const pointBad = {
    pointId: 'BP-T003', source: 'trades', experimentId: 'exp-12345678', experimentName: 'exp',
    tokenAddress: tokBad, tokenSymbol: 'BAD', signalId: 13, signalCreatedAt: T0,
    signalInfo: { price: 1, strategyName: 'buy_5_20' },
    anchorTickCount: 99, thin: false, anchorZero: false, capped: false,
    ticksFile: `${tokBad}.json`, quoteToken: null, forwardReturns: null,
    trade: { buyExecuted: true, buyTradeId: 13, buyAt: T0, episode: null },
  };
  const fullSet = {
    setName: 'testset', builtAt: T0, tokens,
    sampleRule: { source: 'trades' },
    counts: {},
    points: [pointA, pointCrash, pointZero, pointBad],
  };
  const allTicks = {
    [tokA]: baseTicks(tokA),
    [tokCrash]: crashRows.map((r) => ({ ...r, token_address: tokCrash })),
    [tokZero]: [],
    [tokBad]: baseTicks(tokBad).slice(0, 2),
  };
  return [
    {
      id: 'run_dry_basic',
      description: '--dry 基础：普通点位+锚零跳过+thin/capped+crashNumeric 代码臂命中（FP47 段）',
      set: { ...fullSet, points: [pointA, pointCrash, pointZero] },
      ticks: allTicks,
      args: ['--set', 'testset', '--dry'],
    },
    {
      id: 'run_dry_only',
      description: '--only 过滤（保持 points 顺序）+ --limit',
      set: fullSet,
      ticks: allTicks,
      args: ['--set', 'testset', '--only', 'BP-T003,BP-T001', '--limit', '1', '--dry'],
    },
    {
      id: 'run_dry_slice_error',
      description: 'anchorTickCount 超出 ticks 行数 → sliceAsOf throw → error 行入档 + dry 仍 exit 0',
      set: { ...fullSet, points: [pointBad] },
      ticks: allTicks,
      args: ['--set', 'testset', '--dry'],
    },
    {
      id: 'run_dry_missing_only',
      description: '--only 不存在 pointId → exit 2',
      set: fullSet,
      ticks: allTicks,
      args: ['--set', 'testset', '--only', 'BP-X999', '--dry'],
    },
    {
      id: 'run_dry_unknown_arg',
      description: '未知参数 → exit 2',
      set: fullSet,
      ticks: allTicks,
      args: ['--set', 'testset', '--bogus', '--dry'],
    },
    {
      id: 'run_dry_missing_ticks',
      description: 'ticks 文件缺失 → ENOENT 文案（stderr+archive error 同文）',
      set: {
        ...fullSet,
        points: [{
          ...pointA,
          pointId: 'BP-T009',
          tokenAddress: '0x' + '99'.repeat(20),
          tokenSymbol: 'MISS',
          ticksFile: '0x' + '99'.repeat(20) + '.json',
          anchorTickCount: 1,
        }],
      },
      ticks: {},
      args: ['--set', 'testset', '--dry'],
    },
  ];
}

function runDryCase(c) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-run-oracle-'));
  try {
    const bpDir = path.join(tmp, 'scripts', 'buy-point');
    fs.mkdirSync(path.join(bpDir, 'sets', 'testset-ticks'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'scripts/buy-point/run.mjs'), path.join(bpDir, 'run.mjs'));
    fs.copyFileSync(path.join(ROOT, 'scripts/buy-point/lib.mjs'), path.join(bpDir, 'lib.mjs'));
    fs.symlinkSync(path.join(ROOT, 'scripts/cheat-detection'), path.join(tmp, 'scripts', 'cheat-detection'), 'dir');
    fs.symlinkSync(path.join(ROOT, 'src'), path.join(tmp, 'src'), 'dir');
    fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(tmp, 'node_modules'), 'dir');
    fs.writeFileSync(path.join(bpDir, 'sets', 'testset.json'), JSON.stringify(c.set));
    for (const [tok, rows] of Object.entries(c.ticks)) {
      fs.writeFileSync(path.join(bpDir, 'sets', 'testset-ticks', `${tok}.json`), JSON.stringify({ token: tok, rows }));
    }
    const res = spawnSync(
      process.execPath,
      ['-r', SANDBOX, path.join(bpDir, 'run.mjs'), ...c.args],
      {
        cwd: tmp,
        encoding: 'utf8',
        timeout: 120000,
        env: { ...process.env, TZ: 'UTC', BP_FIXED_NOW: String(FROZEN_NOW) },
      },
    );
    const files = {};
    const dataDir = path.join(bpDir, 'data');
    let stdout = res.stdout || '';
    let stderr = res.stderr || '';
    const real = fs.realpathSync(tmp);
    for (const p of [real, tmp].sort((a, b) => b.length - a.length)) {
      stdout = stdout.split(p).join('<ROOT>');
      stderr = stderr.split(p).join('<ROOT>');
    }
    if (fs.existsSync(dataDir)) {
      for (const f of fs.readdirSync(dataDir).sort()) {
        let content = fs.readFileSync(path.join(dataDir, f), 'utf8');
        for (const p of [real, tmp].sort((a, b) => b.length - a.length)) {
          content = content.split(p).join('<ROOT>');
        }
        files[`scripts/buy-point/data/${f}`] = content;
      }
    }
    return {
      exitCode: res.status == null ? -1 : res.status,
      stdout,
      stderr,
      files,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function buildRunFixture() {
  const cases = buildRunCases().map((c) => ({
    id: c.id,
    description: c.description,
    set: c.set,
    ticks: c.ticks,
    args: c.args,
    expect: runDryCase(c),
  }));
  return {
    schemaVersion: 1,
    fixtureId: 'tools.buy_point_run',
    generatedBy: GENERATED_BY,
    baselineCommit: BASELINE_COMMIT,
    spec: SPEC_REL,
    specSha256: sha256(fs.readFileSync(path.join(ROOT, SPEC_REL))),
    nodeVersion: process.version,
    clock: FROZEN_NOW,
    encoding: 'core-fixture-codec.cjs',
    sandbox: 'scripts/rust-parity/m3-tools-buy-point-run-sandbox.cjs',
    sourceSha256: {
      'scripts/buy-point/run.mjs': sha256(fs.readFileSync(path.join(ROOT, 'scripts/buy-point/run.mjs'))),
      'scripts/buy-point/lib.mjs': sha256(fs.readFileSync(path.join(ROOT, 'scripts/buy-point/lib.mjs'))),
      'src/market-analysis/buy-point-state-builder.js': sha256(fs.readFileSync(path.join(ROOT, 'src/market-analysis/buy-point-state-builder.js'))),
    },
    cases,
  };
}


// ── buy-point build-set.mjs JS oracle (fake PostgREST sandbox) ──
const BS_SANDBOX = path.join(ROOT, 'scripts', 'rust-parity', 'm3-tools-buy-point-build-set-sandbox.cjs');

function buildSetData() {
  const EXP1 = '11111111-1111-1111-1111-111111111111';
  const EXP2 = '22222222-2222-2222-2222-222222222222';
  const EXP3 = '33333333-3333-3333-3333-333333333333';
  const TA = '0x' + 'aa'.repeat(20);
  const TB = '0x' + 'bb'.repeat(20);
  const TC = '0x' + 'cc'.repeat(20);
  const TD = '0x' + 'dd'.repeat(20);
  const BS_T0 = Date.parse('2026-01-01T00:00:00.000Z');
  const bt = (s) => new Date(BS_T0 + s * 1000).toISOString();
  const wA = '0x' + '01'.repeat(20);
  const wB = '0x' + '02'.repeat(20);
  const tick = (id, token, sec, price, idx) => ({
    id, block_time: bt(sec), block_number: 1000 + (idx || 0), log_index: 0,
    tx_hash: '0x' + (id).toString(16).padStart(64, '0'),
    trade_type: idx % 2 === 0 ? 'buy' : 'sell',
    bnb_amount: 0.05, token_amount: 10, price_bnb: price, price_outlier: false,
    trader_address: idx % 2 === 0 ? wA : wB, sender_address: idx % 2 === 0 ? wA : wB,
    quote_token: null, token_address: token,
  });
  const ticks = [
    tick(1, TA, 0, 1.0e-9, 0), tick(2, TA, 20, 1.1e-9, 1), tick(3, TA, 40, 1.2e-9, 2),
    tick(4, TA, 70, 1.3e-9, 3), tick(5, TA, 100, 1.4e-9, 4), tick(6, TA, 160, 1.5e-9, 5),
    tick(51, TC, 0, 2.0e-9, 0), tick(52, TC, 30, 2.2e-9, 1),
  ];
  const trades = [
    { id: 101, experiment_id: EXP1, token_address: TA, trade_direction: 'buy', success: true, input_currency: 'BNB', input_amount: 0.1, output_amount: 100, executed_at: bt(5), created_at: bt(5), signal_id: 201 },
    { id: 102, experiment_id: EXP1, token_address: TA, trade_direction: 'sell', success: true, input_currency: 'AAA', input_amount: 100, output_amount: 0.12, executed_at: bt(40), created_at: bt(40), signal_id: null },
    { id: 103, experiment_id: EXP1, token_address: TB, trade_direction: 'buy', success: true, input_currency: 'BNB', input_amount: 0.2, output_amount: 50, executed_at: bt(10), created_at: bt(10), signal_id: 204 },
    { id: 104, experiment_id: EXP1, token_address: TA, trade_direction: 'buy', success: true, input_currency: 'BNB', input_amount: 0.2, output_amount: 50, executed_at: bt(70), created_at: bt(70), signal_id: 203 },
    { id: 105, experiment_id: EXP1, token_address: TC, trade_direction: 'buy', success: true, input_currency: 'BNB', input_amount: 0.3, output_amount: 60, executed_at: bt(35), created_at: bt(35), signal_id: 205 },
    { id: 106, experiment_id: EXP1, token_address: TA, trade_direction: 'buy', success: false, input_currency: 'BNB', input_amount: 0.1, output_amount: 0, executed_at: bt(80), created_at: bt(80), signal_id: 203 },
    { id: 107, experiment_id: EXP1, token_address: TC, trade_direction: 'sell', success: true, input_currency: 'CCC', input_amount: 60, output_amount: 0.36, executed_at: bt(50), created_at: bt(50), signal_id: null },
    { id: 108, experiment_id: EXP1, token_address: TA, trade_direction: 'buy', success: false, input_currency: 'BNB', input_amount: 0.1, output_amount: 0, executed_at: bt(90), created_at: bt(90), signal_id: 207 },
    { id: 109, experiment_id: EXP1, token_address: TA, trade_direction: 'sell', success: true, input_currency: 'AAA', input_amount: 50, output_amount: 0.25, executed_at: bt(110), created_at: bt(110), signal_id: null },
    { id: 110, experiment_id: EXP1, token_address: TD, trade_direction: 'buy', success: true, input_currency: 'BNB', input_amount: 0.2, output_amount: 30, executed_at: bt(220), created_at: bt(220), signal_id: null },
    { id: 201, experiment_id: EXP2, token_address: TC, trade_direction: 'buy', success: true, input_currency: 'BNB', input_amount: 0.3, output_amount: 60, executed_at: bt(300), created_at: bt(300), signal_id: null },
    { id: 301, experiment_id: EXP3, token_address: TD, trade_direction: 'buy', success: true, input_currency: 'BNB', input_amount: 0.4, output_amount: 40, executed_at: bt(400), created_at: bt(400), signal_id: null },
  ];
  const signals = [
    { id: 201, experiment_id: EXP1, token_address: TA, token_symbol: 'AAA', created_at: bt(5), signal_type: 'BUY', metadata: { price: 0.001, strategyName: 'buy_1_20', tokenCreateTime: 1767225600, buyPoint: { anchors: { tokenAgeSec: 30, actTickCount: 2 } } } },
    { id: 202, experiment_id: EXP1, token_address: TA, token_symbol: 'AAA', created_at: bt(60), signal_type: 'BUY', metadata: { price: 0.0012, strategyName: 'buy_1_20', tokenCreateTime: 1767225600, buyPoint: { anchors: { tokenAgeSec: 60, actTickCount: 3 } } } },
    { id: 203, experiment_id: EXP1, token_address: TA, token_symbol: 'AAA', created_at: bt(120), signal_type: 'BUY', metadata: { price: 0.0025, strategyName: 'buy_2_20', tokenCreateTime: '2026-01-01T00:00:00.000Z', buyPoint: { anchors: { tokenAgeSec: 100, actTickCount: 99 } } } },
    { id: 204, experiment_id: EXP1, token_address: TB, token_symbol: 'BBB', created_at: bt(10), signal_type: 'BUY', metadata: { price: 0.0015, strategyName: 'buy_3_30', tokenCreateTime: 1767225600 } },
    { id: 205, experiment_id: EXP1, token_address: TC, token_symbol: null, created_at: bt(30), signal_type: 'BUY', metadata: { price: '0.002', strategyName: null, tokenCreateTime: 1767225600, buyPoint: { anchors: { tokenAgeSec: 0 } } } },
    { id: 206, experiment_id: EXP1, token_address: TD, token_symbol: null, created_at: bt(30), signal_type: 'BUY', metadata: null },
    { id: 207, experiment_id: EXP1, token_address: TA, token_symbol: 'AAA', created_at: bt(200), signal_type: 'BUY', metadata: { price: 0.003, strategyName: 'buy_2_20', tokenCreateTime: 1767225600, buyPoint: { anchors: { tokenAgeSec: 200, actTickCount: 6 } } } },
    { id: 299, experiment_id: EXP1, token_address: TA, token_symbol: 'AAA', created_at: bt(5), signal_type: 'SELL', metadata: {} },
  ];
  const legs = [
    { id: 't1', priority: 1, condition: 'tradeCount >= 1', description: 'first' },
    { priority: 2, condition: 'tradeCount >= 9999' },
  ];
  const tables = {
    experiments: [
      { id: EXP1, experiment_name: 'Live One', created_at: '2026-01-01T00:00:00.000Z', trading_mode: 'live', status: 'completed' },
      { id: EXP2, experiment_name: 'Live Two', created_at: '2026-01-02T00:00:00.000Z', trading_mode: 'live', status: 'stopped' },
      { id: EXP3, experiment_name: 'Virt', created_at: '2026-01-03T00:00:00.000Z', trading_mode: 'virtual', status: 'stopped' },
    ],
    trades,
    strategy_signals: signals,
    cheat_detection: [
      { token_address: TB, analyzed_at: '2026-01-02T00:00:00.000Z', snapshot_digest: { grade: 'unhealthy' }, is_valid: true },
    ],
    strategy_library: [
      { id: '77777777-7777-7777-7777-777777777777', name: 'signal-source-ladder-v1', version: 7, legs, definition: { modules: { pointType: 'v1' }, buyLegs: legs, sellLegs: [] } },
    ],
    wss_events: [
      { id: 1, token_address: TA, kind: 'token_create', platform: 'fourmeme', block_time: bt(0), payload: { symbol: 'AAA', name: 'A Token', creator: '0x' + '11'.repeat(20), totalSupply: 1000, txHash: '0x' + 'ab'.repeat(32), blockNumber: 10 } },
      { id: 2, token_address: TB, kind: 'token_create', platform: 'flap', block_time: bt(0), payload: { symbol: 'BBB', name: 'B Token', creator: '0x' + '11'.repeat(20), blockNumber: 20 } },
      { id: 3, token_address: TC, kind: 'token_create', platform: 'fourmeme', block_time: bt(0), payload: { name: 'C Token', creator: '0x' + '11'.repeat(20), totalSupply: 500, blockNumber: 30 } },
    ],
    wss_price_ticks: ticks,
  };
  const schema = {
    experiments: ['id', 'experiment_name', 'created_at', 'trading_mode', 'status'],
    trades: ['id', 'experiment_id', 'token_address', 'trade_direction', 'success', 'input_currency', 'input_amount', 'output_amount', 'executed_at', 'created_at', 'signal_id'],
    strategy_signals: ['id', 'experiment_id', 'token_address', 'token_symbol', 'created_at', 'signal_type', 'metadata'],
    cheat_detection: ['token_address', 'analyzed_at', 'snapshot_digest', 'is_valid'],
    strategy_library: ['id', 'name', 'version', 'legs', 'definition'],
    wss_events: ['id', 'token_address', 'kind', 'platform', 'payload', 'block_time'],
    wss_price_ticks: ['id', 'block_time', 'block_number', 'log_index', 'tx_hash', 'trade_type', 'bnb_amount', 'token_amount', 'price_bnb', 'price_outlier', 'trader_address', 'sender_address', 'quote_token', 'token_address'],
  };
  return { EXP1, EXP2, EXP3, TA, TB, TC, TD, tables, schema };
}

function buildSetCases() {
  const D = buildSetData();
  return [
    {
      id: 'bs_trades_basic',
      description: 'trades 源：--exps 排序 / cheat 剔除 / 去重0 / episode 归属（闭合+未平仓）/ anchorZero+窗回退 / ladder 关',
      tables: D.tables, schema: D.schema,
      args: ['--name', 'testset', '--exps', `${D.EXP2},${D.EXP1}`, '--legs-lib', 'none'],
    },
    {
      id: 'bs_signals_ladder_dedupe',
      description: 'signals 源：最近 live 实验选择 / 60s 去重 / 成功-失败-无匹配三态 / ladder definition 挖掘 / 默认策略库',
      tables: D.tables, schema: D.schema,
      args: ['--name', 'testset', '--source', 'signals', '--live-exp-count', '2'],
    },
    {
      id: 'bs_tick_time_from_meta',
      description: '--tick-time-from-meta：tokenCreateTime 数值/ISO + tokenAgeSec + actTickCount hint（含 hint>行数 warn 回退）',
      tables: D.tables, schema: D.schema,
      args: ['--name', 'testset', '--exps', D.EXP1, '--legs-lib', 'none', '--tick-time-from-meta'],
    },
    {
      id: 'bs_keep_cheat_exclude_legs',
      description: '--keep-cheat + --exclude-legs：腿精确剔除、cheat 票保留、grade 图照打',
      tables: D.tables, schema: D.schema,
      args: ['--name', 'testset', '--exps', D.EXP1, '--source', 'signals', '--legs-lib', 'none', '--keep-cheat', '--exclude-legs', 'buy_1_20,legX'],
    },
    {
      id: 'bs_usage_missing_name',
      description: '缺 --name → usage exit 2',
      tables: D.tables, schema: D.schema,
      args: ['--source', 'trades'],
    },
    {
      id: 'bs_usage_bad_source',
      description: '--source 非 trades|signals → exit 2',
      tables: D.tables, schema: D.schema,
      args: ['--name', 'testset', '--source', 'bogus'],
    },
    {
      id: 'bs_usage_bad_horizon',
      description: '--horizon-min < 15 → exit 2',
      tables: D.tables, schema: D.schema,
      args: ['--name', 'testset', '--horizon-min', '10'],
    },
    {
      id: 'bs_usage_unknown_arg',
      description: '未知参数 → exit 2',
      tables: D.tables, schema: D.schema,
      args: ['--name', 'testset', '--bogus'],
    },
    {
      id: 'bs_no_live_exps',
      description: '早失败：无 live 实验 → 仍先输出构建首行 + stderr 无 live 实验 exit2',
      tables: { ...D.tables, experiments: D.tables.experiments.filter((e) => e.trading_mode !== 'live') },
      schema: D.schema,
      args: ['--name', 's', '--legs-lib', 'none'],
    },
    {
      id: 'bs_missing_exps',
      description: '早失败：显式实验不存在 → 先输出构建首行 + stderr 实验不存在 exit2',
      tables: D.tables, schema: D.schema,
      args: ['--name', 's', '--exps', 'z1,z2', '--legs-lib', 'none'],
    },
  ];
}

function runBuildSetCase(c) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-bs-oracle-'));
  try {
    const bpDir = path.join(tmp, 'scripts', 'buy-point');
    fs.mkdirSync(bpDir, { recursive: true });
    for (const f of ['build-set.mjs', 'lib.mjs', 'mine-ladder.mjs']) {
      fs.copyFileSync(path.join(ROOT, 'scripts/buy-point', f), path.join(bpDir, f));
    }
    fs.symlinkSync(path.join(ROOT, 'scripts/cheat-detection'), path.join(tmp, 'scripts', 'cheat-detection'), 'dir');
    fs.symlinkSync(path.join(ROOT, 'src'), path.join(tmp, 'src'), 'dir');
    fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(tmp, 'node_modules'), 'dir');
    const specPath = path.join(tmp, 'spec.json');
    fs.writeFileSync(specPath, JSON.stringify({ clock: FROZEN_NOW, tables: c.tables, schema: c.schema }));
    const res = spawnSync(
      process.execPath,
      ['-r', BS_SANDBOX, path.join(bpDir, 'build-set.mjs'), ...c.args],
      {
        cwd: tmp,
        encoding: 'utf8',
        timeout: 120000,
        env: {
          ...process.env,
          TZ: 'UTC',
          NODE_OPTIONS: '',
          BS_SANDBOX_SPEC: specPath,
        },
      },
    );
    const files = {};
    const setsDir = path.join(bpDir, 'sets');
    const walk = (dir) => {
      if (!fs.existsSync(dir)) return;
      for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(full);
        else {
          const rel = path.relative(tmp, full).split(path.sep).join('/');
          files[rel] = fs.readFileSync(full, 'utf8');
        }
      }
    };
    walk(setsDir);
    let stdout = res.stdout || '';
    let stderr = res.stderr || '';
    const real = fs.realpathSync(tmp);
    for (const p of [real, tmp].sort((a, b) => b.length - a.length)) {
      stdout = stdout.split(p).join('<ROOT>');
      stderr = stderr.split(p).join('<ROOT>');
    }
    return {
      exitCode: res.status == null ? -1 : res.status,
      stdout,
      stderr,
      files,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function buildBuildSetFixture() {
  const cases = buildSetCases().map((c) => ({
    id: c.id,
    description: c.description,
    tables: c.tables,
    schema: c.schema,
    args: c.args,
    expect: runBuildSetCase(c),
  }));
  return {
    schemaVersion: 1,
    fixtureId: 'tools.buy_point_build_set',
    generatedBy: GENERATED_BY,
    baselineCommit: BASELINE_COMMIT,
    spec: SPEC_REL,
    specSha256: sha256(fs.readFileSync(path.join(ROOT, SPEC_REL))),
    nodeVersion: process.version,
    clock: FROZEN_NOW,
    encoding: 'core-fixture-codec.cjs',
    sandbox: 'scripts/rust-parity/m3-tools-buy-point-build-set-sandbox.cjs',
    sourceSha256: {
      'scripts/buy-point/build-set.mjs': sha256(fs.readFileSync(path.join(ROOT, 'scripts/buy-point/build-set.mjs'))),
      'scripts/buy-point/lib.mjs': sha256(fs.readFileSync(path.join(ROOT, 'scripts/buy-point/lib.mjs'))),
      'scripts/buy-point/mine-ladder.mjs': sha256(fs.readFileSync(path.join(ROOT, 'scripts/buy-point/mine-ladder.mjs'))),
    },
    cases,
  };
}

function writeFixture(name, doc, check) {
  const text = `${JSON.stringify(encode(doc), null, 2)}\n`;
  const outPath = path.join(OUT_DIR, name);
  if (check) {
    const cur = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : null;
    if (cur !== text) {
      console.error(`MISMATCH ${name}`);
      process.exit(1);
    }
    return 0;
  }
  fs.writeFileSync(outPath, text, 'utf8');
  return text.length;
}

function main() {
  const check = process.argv.includes('--check');
  const stateDoc = buildStateFixture();
  const runDoc = buildRunFixture();
  const bsDoc = buildBuildSetFixture();
  if (check) {
    writeFixture('buy_point_state.json', stateDoc, true);
    writeFixture('buy_point_run.json', runDoc, true);
    writeFixture('buy_point_build_set.json', bsDoc, true);
    console.log(`OK --check：buy_point_state.json（${stateDoc.ops.length} ops）+ buy_point_run.json（${runDoc.cases.length} cases）+ buy_point_build_set.json（${bsDoc.cases.length} cases）字节一致`);
  } else {
    writeFixture('buy_point_state.json', stateDoc, false);
    writeFixture('buy_point_run.json', runDoc, false);
    writeFixture('buy_point_build_set.json', bsDoc, false);
    console.log(`wrote buy_point_state.json（${stateDoc.ops.length} ops）+ buy_point_run.json（${runDoc.cases.length} cases）+ buy_point_build_set.json（${bsDoc.cases.length} cases）`);
  }
}

main();
