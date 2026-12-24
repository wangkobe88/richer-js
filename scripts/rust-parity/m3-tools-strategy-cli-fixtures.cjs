#!/usr/bin/env node
'use strict';
/**
 * M3 strategy-tools CLI JS oracle recorder (migrate-sell-debounce-legs.cjs,
 * deploy-factor-generation-pack.cjs, deploy-trading-strategy.cjs) run in an
 * isolated temp root with an in-memory StrategyLibraryService preload.
 * Zero DB / zero network.
 *
 * Usage:
 *   node scripts/rust-parity/m3-tools-strategy-cli-fixtures.cjs          # record
 *   node scripts/rust-parity/m3-tools-strategy-cli-fixtures.cjs --check  # byte compare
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
const GENERATED_BY = 'scripts/rust-parity/m3-tools-strategy-cli-fixtures.cjs';
const FROZEN_NOW = 1767225600000;
const SANDBOX = path.join(ROOT, 'scripts', 'rust-parity', 'm3-tools-strategy-sandbox.cjs');
const codec = require('./core-fixture-codec.cjs');
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const deployMod = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));

const MIN_BUY = [{ id: 'b1', priority: 1, condition: 'tradeCount >= 1' }];
function sellLeg(id, priority, extra = {}) {
  return { id, priority, cards: 'all', condition: `profitPercent > ${priority}`, ...extra };
}

function basePacks() {
  return [
    {
      id: 'p-good', name: 'pack-good', version: 3, description: 'good pack', usageCount: 2,
      definition: {
        buyLegs: JSON.parse(JSON.stringify(MIN_BUY)),
        sellLegs: [
          sellLeg('s1', 1, { bypassDebounce: true }),
          sellLeg('s2', 2, { sellDebounce: { debounceMs: 1500, minTicks: 3, maxWaitMs: 60000 } }),
        ],
      },
    },
    {
      id: '11111111-1111-1111-1111-111111111111', name: 'pack-partial', version: 5, description: 'partial', usageCount: 1,
      definition: {
        buyLegs: JSON.parse(JSON.stringify(MIN_BUY)),
        sellLegs: [
          sellLeg('s1', 1),
          sellLeg('s2', 2, { sellDebounce: { minTicks: 8 } }),
          sellLeg('s3', 3, { bypassDebounce: true }),
        ],
      },
    },
    {
      id: 'p-conflict', name: 'pack-conflict', version: 2, description: 'conflict', usageCount: 0,
      definition: {
        buyLegs: JSON.parse(JSON.stringify(MIN_BUY)),
        sellLegs: [
          sellLeg('c1', 1, { bypassDebounce: true, sellDebounce: { debounceMs: 1000, minTicks: 1, maxWaitMs: 1000 } }),
        ],
      },
    },
    {
      id: 'p-main', name: 'trading-standard-v1', version: 9, description: 'main', usageCount: 5,
      definition: {
        buyLegs: JSON.parse(JSON.stringify(MIN_BUY)),
        sellLegs: [sellLeg('m1', 1, { bypassDebounce: true })],
      },
    },
  ];
}

function deriveSource(modules) {
  return {
    modules,
    buyLegs: JSON.parse(JSON.stringify(MIN_BUY)),
    sellLegs: [sellLeg('s1', 1, { bypassDebounce: true })],
  };
}

const DERIVE_SRC_PACK = {
  id: 'src-1', name: 'trading-standard-v1', version: 3, description: 'src', usageCount: 1,
  definition: deriveSource({ factorCheck: 'v1', cheatCheck: 'v1', actFrontGate: 'v1', buyPointCheck: 'v1', pointType: 'v1' }),
};
const DERIVE_DEF = {
  modules: { factorCheck: 'v1', cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2', pointType: 'v1' },
  buyLegs: JSON.parse(JSON.stringify(MIN_BUY)),
  sellLegs: [sellLeg('s1', 1, { bypassDebounce: true })],
};

function buildCases() {
  const packs = basePacks();
  return [
    // migrate
    { id: 'mig_dry_all', script: 'scripts/migrate-sell-debounce-legs.cjs', args: [], packs },
    { id: 'mig_dry_name', script: 'scripts/migrate-sell-debounce-legs.cjs', args: ['--name', 'pack-partial'], packs },
    { id: 'mig_dry_uuid', script: 'scripts/migrate-sell-debounce-legs.cjs', args: ['--name', '11111111-1111-1111-1111-111111111111'], packs },
    { id: 'mig_dry_exclude', script: 'scripts/migrate-sell-debounce-legs.cjs', args: ['--exclude', 'pack-partial,pack-good'], packs },
    { id: 'mig_dry_include_main', script: 'scripts/migrate-sell-debounce-legs.cjs', args: ['--include-main'], packs },
    { id: 'mig_dry_custom_fill', script: 'scripts/migrate-sell-debounce-legs.cjs', args: ['--name', 'pack-partial', '--debounce-ms', '2000', '--min-ticks', '2', '--max-wait-ms', '30000'], packs },
    { id: 'mig_commit_partial', script: 'scripts/migrate-sell-debounce-legs.cjs', args: ['--name', 'pack-partial', '--commit'], packs },
    { id: 'mig_help', script: 'scripts/migrate-sell-debounce-legs.cjs', args: ['--help'], packs: [] },
    // derive
    { id: 'derive_dry_default', script: 'scripts/deploy-factor-generation-pack.cjs', args: [], packs: [DERIVE_SRC_PACK] },
    { id: 'derive_dry_v1', script: 'scripts/deploy-factor-generation-pack.cjs', args: ['--to', 'v1'], packs: [DERIVE_SRC_PACK] },
    { id: 'derive_dry_only', script: 'scripts/deploy-factor-generation-pack.cjs', args: ['--only', 'buyPointCheck'], packs: [DERIVE_SRC_PACK] },
    { id: 'derive_dry_name', script: 'scripts/deploy-factor-generation-pack.cjs', args: ['--name', 'custom-factor'], packs: [DERIVE_SRC_PACK] },
    { id: 'derive_commit_create', script: 'scripts/deploy-factor-generation-pack.cjs', args: ['--commit'], packs: [DERIVE_SRC_PACK] },
    { id: 'derive_commit_skip', script: 'scripts/deploy-factor-generation-pack.cjs', args: ['--commit'], packs: [DERIVE_SRC_PACK, { id: 'prod-1', name: 'trading-standard-factor', version: 4, description: 'old', usageCount: 0, definition: DERIVE_DEF }] },
    { id: 'derive_commit_update', script: 'scripts/deploy-factor-generation-pack.cjs', args: ['--commit'], packs: [DERIVE_SRC_PACK, { id: 'prod-1', name: 'trading-standard-factor', version: 4, description: 'old', usageCount: 0, definition: deriveSource({ cheatCheck: 'v1', actFrontGate: 'v1', buyPointCheck: 'v1' }) }] },
    { id: 'derive_equiv_already_v2', script: 'scripts/deploy-factor-generation-pack.cjs', args: ['--src', 'src-v2', '--commit'], packs: [{ ...DERIVE_SRC_PACK, name: 'src-v2', definition: deriveSource({ cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2' }) }] },
    { id: 'derive_help', script: 'scripts/deploy-factor-generation-pack.cjs', args: ['--help'], packs: [] },
    // deploy (real PACK_DEFINITION)
    { id: 'deploy_dry', script: 'scripts/deploy-trading-strategy.cjs', args: [], packs: [] },
    { id: 'deploy_commit_create', script: 'scripts/deploy-trading-strategy.cjs', args: ['--commit'], packs: [] },
    { id: 'deploy_commit_skip', script: 'scripts/deploy-trading-strategy.cjs', args: ['--commit'], packs: [{ id: 'main-1', name: 'trading-standard-v1', version: 7, description: 'x', usageCount: 3, definition: deployMod.PACK_DEFINITION }] },
    { id: 'deploy_commit_update', script: 'scripts/deploy-trading-strategy.cjs', args: ['--commit'], packs: [{ id: 'main-1', name: 'trading-standard-v1', version: 7, description: 'x', usageCount: 3, definition: { buyLegs: JSON.parse(JSON.stringify(MIN_BUY)), sellLegs: [sellLeg('s1', 1, { bypassDebounce: true })] } }] },
    // clone-experiment
    ...cloneCases(),
  ];
}

function cloneCases() {
  const PACK_DEF = {
    modules: { pointType: 'v1', cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2', factorCheck: 'v1' },
    buyLegs: [
      { id: 'b1', priority: 1, condition: 'tradeCount >= 1', pointType: 'normal' },
      { id: 'b2', priority: 2, condition: 'tradeCount >= 2', pointType: 'market_maker_regular_pit' },
    ],
    sellLegs: [sellLeg('s1', 1, { bypassDebounce: true })],
  };
  const packs = [
    { id: 'pack-1', name: 'trading-standard-v1', version: 2, description: 'p', usageCount: 4, definition: PACK_DEF },
  ];
  const tables = {
    experiments: [
      {
        id: 'bt-1', experiment_name: 'BT Base', experiment_description: 'base', trading_mode: 'backtest',
        strategy_type: 'meme', blockchain: 'bsc', kline_type: '1m', status: 'stopped',
        config: {
          strategyId: 'pack-1', platform: 'fourmeme',
          backtest: { signalGateReal: true, sourceExperimentId: 'src-exp', startTime: '2026-01-01T00:00:00Z', endTime: '2026-01-02T00:00:00Z' },
          fourmemeWs: {
            cheatCheck: { enabled: true, actFrontGate: 'v2', settleDelayMs: 0, gate: { awaitMs: 1000 } },
            buyPointCheck: { enabled: false, factorCheck: { enabled: true } },
            factorSellFilter: { enabled: false },
          },
          stallClose: { stallMs: 1 }, burstCooldown: {},
          strategiesConfig: { buyStrategies: [{ a: 1 }], sellStrategies: [{ s: 1 }], libraryRefs: ['x'], stats: true },
          strategyResolved: { stale: true },
          positionManagement: { perCardBNB: 0.05 },
        },
      },
      {
        id: 'bt-2', experiment_name: 'BT New', trading_mode: 'backtest', status: 'stopped',
        strategy_type: 'meme', blockchain: 'bsc', kline_type: '1m',
        config: {
          strategyId: 'pack-1', platform: 'fourmeme',
          backtest: { startTime: '2026-01-01T00:00:00Z', endTime: '2026-01-02T00:00:00Z' },
        },
      },
      {
        id: 'bt-case', experiment_name: 'BT Case', trading_mode: 'backtest', status: 'stopped',
        strategy_type: 'meme', blockchain: 'bsc', kline_type: '1m',
        config: { strategyId: 'pack-1', platform: 'fourmeme', backtest: { caseCollectionId: 'col-1' } },
      },
      {
        id: 'live-src', experiment_name: 'Live Src', trading_mode: 'live', status: 'stopped',
        strategy_type: 'meme', blockchain: 'bsc', kline_type: '1m',
        config: { wallet: { executorId: 'ex-1', address: '0x' + '11'.repeat(20) } },
      },
    ],
    executors: [{ id: 'ex-1', name: 'Exec 1', address: '0x' + '22'.repeat(20), blockchain: 'bsc' }],
    case_collections: [{ id: 'col-1', name: 'My Case' }],
  };
  const mk = (id, args, extraTables) => ({
    id, script: 'scripts/clone-experiment.cjs', args, packs,
    tables: { ...tables, ...(extraTables || {}) },
  });
  return [
    mk('clone_dry_backtest_inherit', ['--src', 'bt-1', '--name', 'clone-a', '--dry']),
    mk('clone_dry_legacy_pack', ['--src', 'bt-1', '--name', 'clone-b', '--pack', 'trading-standard-v1', '--dry']),
    mk('clone_dry_newshape_swap_pack', ['--src', 'bt-2', '--name', 'clone-c', '--pack', 'trading-standard-v1', '--dry']),
    mk('clone_dry_point_types_policy', ['--src', 'bt-2', '--name', 'clone-d', '--point-types', 'normal,market_maker_regular_pit', '--point-type-quota', '{"normal":0.5}', '--sell-point-types', 'normal,low_cap', '--sell-policy', '{"*":{"famousHold":"skip"}}', '--per-card-bnb', '0.1', '--dry']),
    mk('clone_dry_mode_virtual', ['--src', 'bt-1', '--name', 'clone-v', '--mode', 'virtual', '--dry']),
    mk('clone_dry_mode_live_executor', ['--src', 'bt-1', '--name', 'clone-l', '--mode', 'live', '--executor', 'ex-1', '--dry']),
    mk('clone_dry_mode_live_reuse_wallet', ['--src', 'bt-1', '--name', 'clone-l2', '--mode', 'live', '--reuse-wallet', 'live-src', '--dry']),
    mk('clone_dry_case_collection', ['--src', 'bt-case', '--name', 'clone-case', '--dry']),
    mk('clone_dry_mode_empty', ['--src', 'bt-2', '--name', 'clone-e', '--mode', '', '--dry']),
    mk('clone_commit_backtest', ['--src', 'bt-2', '--name', 'clone-commit', '--desc', 'my desc']),
    mk('clone_usage_missing', []),
    mk('clone_no_gates', ['--no-gates']),
  ];
}

function runCase(c) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'st-oracle-'));
  try {
    fs.mkdirSync(path.join(tmp, 'scripts'), { recursive: true });
    for (const rel of [
      'scripts/clone-experiment.cjs',
      'scripts/migrate-sell-debounce-legs.cjs',
      'scripts/deploy-trading-strategy.cjs',
      'scripts/deploy-factor-generation-pack.cjs',
    ]) {
      fs.copyFileSync(path.join(ROOT, rel), path.join(tmp, rel));
    }
    for (const link of ['src', 'node_modules', 'config']) {
      fs.symlinkSync(path.join(ROOT, link), path.join(tmp, link), 'dir');
    }
    const specPath = path.join(tmp, 'spec.json');
    const spec = { clock: FROZEN_NOW, packs: c.packs, nextId: 900 };
    if (c.tables) { spec.tables = c.tables; spec.schema = c.schema || {}; }
    fs.writeFileSync(specPath, JSON.stringify(spec));
    const capPath = path.join(tmp, 'inserts.json');
    const res = spawnSync(
      process.execPath,
      ['-r', SANDBOX, path.join(tmp, c.script), ...c.args],
      {
        cwd: tmp,
        encoding: 'utf8',
        timeout: 120000,
        env: { ...process.env, TZ: 'UTC', NODE_OPTIONS: '', STS_SANDBOX_SPEC: specPath, STS_INSERT_CAPTURE: capPath },
      },
    );
    const files = {};
    const logsDir = path.join(tmp, 'logs');
    if (fs.existsSync(logsDir)) {
      for (const f of fs.readdirSync(logsDir).sort()) {
        files[`logs/${f}`] = fs.readFileSync(path.join(logsDir, f), 'utf8');
      }
    }
    if (fs.existsSync(capPath)) {
      files['inserted-experiments.json'] = fs.readFileSync(capPath, 'utf8');
    }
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

function main() {
  const check = process.argv.includes('--check');
  const cases = buildCases().map((c) => ({
    id: c.id,
    script: c.script,
    args: c.args,
    packs: c.packs,
    ...(c.tables ? { tables: c.tables } : {}),
    ...(c.script === 'scripts/clone-experiment.cjs' ? { schema: {} } : {}),
    expect: runCase(c),
  }));
  const sourceSha256 = {};
  for (const rel of [
    'scripts/clone-experiment.cjs',
    'scripts/migrate-sell-debounce-legs.cjs',
    'scripts/deploy-trading-strategy.cjs',
    'scripts/deploy-factor-generation-pack.cjs',
  ]) {
    sourceSha256[rel] = sha256(fs.readFileSync(path.join(ROOT, rel)));
  }
  const doc = {
    schemaVersion: 1,
    fixtureId: 'tools.strategy_tools_cli',
    generatedBy: GENERATED_BY,
    baselineCommit: BASELINE_COMMIT,
    spec: SPEC_REL,
    specSha256: sha256(fs.readFileSync(path.join(ROOT, SPEC_REL))),
    nodeVersion: process.version,
    clock: FROZEN_NOW,
    encoding: 'core-fixture-codec.cjs',
    sandbox: 'scripts/rust-parity/m3-tools-strategy-sandbox.cjs',
    sourceSha256,
    cases,
  };
  const text = `${JSON.stringify(codec.encode(doc), null, 2)}\n`;
  const outPath = path.join(OUT_DIR, 'strategy_tools_cli.json');
  if (check) {
    const cur = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : null;
    if (cur !== text) {
      console.error('MISMATCH strategy_tools_cli.json');
      process.exit(1);
    }
    console.log(`OK --check：strategy_tools_cli.json 字节一致（${cases.length} cases）`);
    return;
  }
  fs.writeFileSync(outPath, text, 'utf8');
  console.log(`wrote strategy_tools_cli.json（${cases.length} cases）`);
}

main();
