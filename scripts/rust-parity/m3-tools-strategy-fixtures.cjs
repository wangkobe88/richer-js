#!/usr/bin/env node
'use strict';
/**
 * M3 strategy-tools pure-function JS oracle recorder:
 *   tools.strategy_tools_pure — migrate-sell-debounce-legs.cjs + clone-experiment.cjs
 *   pure functions (10 funcs + 2 constants) + live-llm/CLI-independent transforms.
 *
 * Zero DB / zero network. Expected values come from real JS modules.
 * Encoding: scripts/rust-parity/core-fixture-codec.cjs.
 *
 * Usage:
 *   node scripts/rust-parity/m3-tools-strategy-fixtures.cjs          # record
 *   node scripts/rust-parity/m3-tools-strategy-fixtures.cjs --check  # byte compare
 */
process.env.TZ = 'UTC';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'analysis', 'tools');
const SPEC_REL = 'docs/rust-migration/specs/tools/analysis-tools.md';
const BASELINE_COMMIT = '093732b3';
const GENERATED_BY = 'scripts/rust-parity/m3-tools-strategy-fixtures.cjs';
const codec = require('./core-fixture-codec.cjs');
const { encode } = codec;
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const CLONE = require(path.join(ROOT, 'scripts/clone-experiment.cjs'));
const MIG = require(path.join(ROOT, 'scripts/migrate-sell-debounce-legs.cjs'));
const DERIVE = require(path.join(ROOT, 'scripts/deploy-factor-generation-pack.cjs'));

function expectOf(fn) {
  try {
    return encode(fn());
  } catch (e) {
    return encode(e);
  }
}

function cloneDeep(v) {
  return JSON.parse(JSON.stringify(v));
}

function buildOps() {
  const ops = [];
  const add = (op, id, input, fn) => {
    ops.push({
      op,
      expectId: id,
      input: input === undefined ? {} : encode(input),
      expect: expectOf(fn),
    });
  };
  const fill = { debounceMs: 3500, minTicks: 5, maxWaitMs: 120000 };

  // ── migrate-sell-debounce-legs pure ──
  add('migrate.defaultFill', 'mig_default_fill', {}, () => MIG.DEFAULT_FILL);
  add('migrate.migrateSellLeg', 'mig_ok_bypass', { leg: { id: 'a', priority: 1, bypassDebounce: true }, fill }, () => MIG.migrateSellLeg({ id: 'a', priority: 1, bypassDebounce: true }, fill));
  add('migrate.migrateSellLeg', 'mig_ok_full', { leg: { id: 'b', sellDebounce: { debounceMs: 1500, minTicks: 3, maxWaitMs: 60000 } }, fill }, () => MIG.migrateSellLeg({ id: 'b', sellDebounce: { debounceMs: 1500, minTicks: 3, maxWaitMs: 60000 } }, fill));
  add('migrate.migrateSellLeg', 'mig_fill_partial', { leg: { id: 'c', priority: 2, sellDebounce: { minTicks: 8 } }, fill }, () => MIG.migrateSellLeg({ id: 'c', priority: 2, sellDebounce: { minTicks: 8 } }, fill));
  add('migrate.migrateSellLeg', 'mig_fill_none', { leg: { id: 'd', priority: 0, condition: 'x > 1' }, fill }, () => MIG.migrateSellLeg({ id: 'd', priority: 0, condition: 'x > 1' }, fill));
  add('migrate.migrateSellLeg', 'mig_ok_bypass_empty_sd', { leg: { id: 'e', bypassDebounce: true, sellDebounce: {} }, fill }, () => MIG.migrateSellLeg({ id: 'e', bypassDebounce: true, sellDebounce: {} }, fill));
  add('migrate.migrateSellLeg', 'mig_bypass0', { leg: { id: 'f', priority: 2, sellDebounce: { debounceMs: 0, minTicks: 1, maxWaitMs: 10 } }, fill }, () => MIG.migrateSellLeg({ id: 'f', priority: 2, sellDebounce: { debounceMs: 0, minTicks: 1, maxWaitMs: 10 } }, fill));
  add('migrate.migrateSellLeg', 'mig_conflict', { leg: { id: 'g', bypassDebounce: true, sellDebounce: { debounceMs: 1000, minTicks: 1, maxWaitMs: 1000 } }, fill }, () => MIG.migrateSellLeg({ id: 'g', bypassDebounce: true, sellDebounce: { debounceMs: 1000, minTicks: 1, maxWaitMs: 1000 } }, fill));
  add('migrate.migrateSellLeg', 'mig_invalid_nonobject_sd', { leg: { id: 'h', sellDebounce: 123 }, fill }, () => MIG.migrateSellLeg({ id: 'h', sellDebounce: 123 }, fill));
  add('migrate.migrateSellLeg', 'mig_invalid_unknown_key', { leg: { id: 'i', sellDebounce: { debounceMs: 1000, foo: 1 } }, fill }, () => MIG.migrateSellLeg({ id: 'i', sellDebounce: { debounceMs: 1000, foo: 1 } }, fill));
  add('migrate.migrateSellLeg', 'mig_invalid_value', { leg: { id: 'j', sellDebounce: { debounceMs: -5, minTicks: 1, maxWaitMs: 10 } }, fill }, () => MIG.migrateSellLeg({ id: 'j', sellDebounce: { debounceMs: -5, minTicks: 1, maxWaitMs: 10 } }, fill));
  add('migrate.migrateSellLeg', 'mig_nonobject_leg', { leg: null, fill }, () => MIG.migrateSellLeg(null, fill));
  {
    const pack = [
      { id: 'ok1', priority: 1, bypassDebounce: true },
      { id: 'fill1', priority: 2, sellDebounce: { minTicks: 8 } },
      { id: 'b0', priority: 3, sellDebounce: { debounceMs: 0, minTicks: 1, maxWaitMs: 10 } },
      { priority: 4 },
      { id: 'bad1', priority: 5, bypassDebounce: true, sellDebounce: { debounceMs: 1000, minTicks: 1, maxWaitMs: 1000 } },
      { id: 'bad2', priority: 6, sellDebounce: { debounceMs: 1000, foo: 1 } },
    ];
    add('migrate.migratePackSellLegs', 'mig_pack_mixed', { sellLegs: pack, fill }, () => MIG.migratePackSellLegs(cloneDeep(pack), fill));
    const badOnly = [{ id: 'x', bypassDebounce: true, sellDebounce: { debounceMs: 1000, minTicks: 1, maxWaitMs: 1000 } }];
    add('migrate.migratePackSellLegs', 'mig_pack_conflict_only', { sellLegs: badOnly, fill }, () => MIG.migratePackSellLegs(cloneDeep(badOnly), fill));
    add('migrate.migratePackSellLegs', 'mig_pack_nonarray', { sellLegs: null, fill }, () => MIG.migratePackSellLegs(null, fill));
  }

  // ── clone-experiment pure ──
  add('clone.liveStdWs', 'clone_live_std_ws', {}, () => CLONE.LIVE_STD_WS);
  add('clone.liveStdTop', 'clone_live_std_top', {}, () => CLONE.LIVE_STD_TOP);
  {
    const cfg = {
      fourmemeWs: {
        cheatCheck: { enabled: true, actFrontGate: 'v2', gate: { awaitMs: 1000 } },
        buyPointCheck: { enabled: false, factorCheck: { enabled: true, x: 1 } },
      },
      flapWs: { buyPointCheck: { enabled: true } },
      stallClose: { stallMs: 1 },
      burstCooldown: {},
      other: 1,
    };
    add('clone.stripPackOwnedKeys', 'clone_strip_keys', { cfg }, () => {
      const c = cloneDeep(cfg);
      const changes = [];
      CLONE.stripPackOwnedKeys(c, changes);
      return { cfg: c, changes };
    });
  }
  add('clone.applyPackReference', 'clone_pack_legacy', { cfg: { strategiesConfig: { buyStrategies: [{ a: 1 }, { a: 2 }], sellStrategies: [{ s: 1 }], libraryRefs: ['x'], stats: true }, strategyResolved: { old: 1 }, strategyId: 'old-id' }, packId: 'new-pack' }, () => {
    const cfg = { strategiesConfig: { buyStrategies: [{ a: 1 }, { a: 2 }], sellStrategies: [{ s: 1 }], libraryRefs: ['x'], stats: true }, strategyResolved: { old: 1 }, strategyId: 'old-id' };
    const changes = [];
    const r = CLONE.applyPackReference(cfg, 'new-pack', changes);
    return { cfg, changes, result: r };
  });
  add('clone.applyPackReference', 'clone_pack_keep', { cfg: { strategyId: 'keep-id', strategyResolved: { a: 1 }, strategiesConfig: { stats: true } }, packId: null }, () => {
    const cfg = { strategyId: 'keep-id', strategyResolved: { a: 1 }, strategiesConfig: { stats: true } };
    const changes = [];
    const r = CLONE.applyPackReference(cfg, null, changes);
    return { cfg, changes, result: r };
  });
  add('clone.applyPackReference', 'clone_pack_swap', { cfg: { strategyId: 'old', strategiesConfig: { stats: true } }, packId: 'new' }, () => {
    const cfg = { strategyId: 'old', strategiesConfig: { stats: true } };
    const changes = [];
    const r = CLONE.applyPackReference(cfg, 'new', changes);
    return { cfg, changes, result: r };
  });
  add('clone.applyPackReference', 'clone_pack_legacy_missing', { cfg: { strategiesConfig: { buyStrategies: [] } }, packId: null }, () => {
    const cfg = { strategiesConfig: { buyStrategies: [] } };
    const changes = [];
    return CLONE.applyPackReference(cfg, null, changes);
  });
  add('clone.ensureLiveStandardSections', 'clone_live_std_empty', { cfg: {}, sec: 'fourmemeWs' }, () => {
    const cfg = {};
    const changes = [];
    CLONE.ensureLiveStandardSections(cfg, 'fourmemeWs', changes);
    return { cfg, changes };
  });
  add('clone.ensureLiveStandardSections', 'clone_live_std_preserve', { cfg: { fourmemeWs: { accountHealthCheck: { enabled: false, x: 1 }, observationSignals: { enabled: false }, cheatCheck: { gate: { awaitMs: 5, extra: true }, memSource: { enabled: true, z: 2 }, other: 3 }, buySignalMaxPerToken: 15 } }, sec: 'fourmemeWs' }, () => {
    const cfg = cloneDeep({ fourmemeWs: { accountHealthCheck: { enabled: false, x: 1 }, observationSignals: { enabled: false }, cheatCheck: { gate: { awaitMs: 5, extra: true }, memSource: { enabled: true, z: 2 }, other: 3 }, buySignalMaxPerToken: 15 } });
    const changes = [];
    CLONE.ensureLiveStandardSections(cfg, 'fourmemeWs', changes);
    return { cfg, changes };
  });
  add('clone.convertMode', 'clone_mode_bt_to_live', { cfg: { backtest: { signalGateReal: true }, strategyId: 'p' }, baseMode: 'backtest', targetMode: 'live', opts: { wallet: { address: '0x1234567890abcdef', executorId: 'ex1' }, liveParams: { reserveNative: 0.01, slippage: 20 } } }, () => {
    const cfg = { backtest: { signalGateReal: true }, strategyId: 'p' };
    return CLONE.convertMode(cfg, 'backtest', 'live', { wallet: { address: '0x1234567890abcdef', executorId: 'ex1' }, liveParams: { reserveNative: 0.01, slippage: 20 } });
  });
  add('clone.convertMode', 'clone_mode_bt_to_virtual', { cfg: { backtest: { a: 1 } }, baseMode: 'backtest', targetMode: 'virtual', opts: {} }, () => {
    const cfg = { backtest: { a: 1 } };
    return CLONE.convertMode(cfg, 'backtest', 'virtual', {});
  });
  add('clone.convertMode', 'clone_mode_live_live', { cfg: { platform: 'flap', flapWs: { cheatCheck: { settleDelayMs: 0, enabled: true } }, strategyId: 'p' }, baseMode: 'live', targetMode: 'live', opts: {} }, () => {
    const cfg = { platform: 'flap', flapWs: { cheatCheck: { settleDelayMs: 0, enabled: true } }, strategyId: 'p' };
    return CLONE.convertMode(cfg, 'live', 'live', {});
  });
  add('clone.convertMode', 'clone_mode_live_missing_wallet', { cfg: { backtest: {} }, baseMode: 'backtest', targetMode: 'live', opts: {} }, () => {
    const cfg = { backtest: {} };
    return CLONE.convertMode(cfg, 'backtest', 'live', {});
  });
  add('clone.applyPointTypes', 'clone_pt_valid', { cfg: { pointTypes: { active: { old: true }, cardQuota: { high_hold_retail: 0.5 } } }, spec: 'normal,market_maker_regular_pit' }, () => {
    const cfg = cloneDeep({ pointTypes: { active: { old: true }, cardQuota: { high_hold_retail: 0.5 } } });
    const changes = [];
    const r = CLONE.applyPointTypes(cfg, 'normal,market_maker_regular_pit', changes);
    return { cfg, changes, result: r };
  });
  add('clone.applyPointTypes', 'clone_pt_default', { cfg: { pointTypes: { active: { a: true } }, x: 1 }, spec: 'default' }, () => {
    const cfg = cloneDeep({ pointTypes: { active: { a: true } }, x: 1 });
    const changes = [];
    const r = CLONE.applyPointTypes(cfg, 'default', changes);
    return { cfg, changes, result: r };
  });
  add('clone.applyPointTypes', 'clone_pt_unknown', { cfg: {}, spec: 'normal,nope' }, () => {
    const cfg = {};
    const changes = [];
    return CLONE.applyPointTypes(cfg, 'normal,nope', changes);
  });
  add('clone.applyPointTypes', 'clone_pt_missing_normal', { cfg: {}, spec: 'market_maker_regular_pit' }, () => {
    const cfg = {};
    const changes = [];
    return CLONE.applyPointTypes(cfg, 'market_maker_regular_pit', changes);
  });
  add('clone.applyPointTypeQuota', 'clone_quota_valid', { cfg: { pointTypes: { active: { normal: true, high_hold_retail: true } } }, spec: '{"high_hold_retail":0.5}' }, () => {
    const cfg = cloneDeep({ pointTypes: { active: { normal: true, high_hold_retail: true } } });
    const changes = [];
    const r = CLONE.applyPointTypeQuota(cfg, '{"high_hold_retail":0.5}', changes);
    return { cfg, changes, result: r };
  });
  add('clone.applyPointTypeQuota', 'clone_quota_default', { cfg: { pointTypes: { active: { normal: true }, cardQuota: { high_hold_retail: 0.5 } } }, spec: 'default' }, () => {
    const cfg = cloneDeep({ pointTypes: { active: { normal: true }, cardQuota: { high_hold_retail: 0.5 } } });
    const changes = [];
    const r = CLONE.applyPointTypeQuota(cfg, 'default', changes);
    return { cfg, changes, result: r };
  });
  add('clone.applyPointTypeQuota', 'clone_quota_no_active', { cfg: {}, spec: '{"high_hold_retail":0.5}' }, () => {
    const cfg = {};
    const changes = [];
    return CLONE.applyPointTypeQuota(cfg, '{"high_hold_retail":0.5}', changes);
  });
  add('clone.applyPointTypeQuota', 'clone_quota_bad_json', { cfg: { pointTypes: { active: { normal: true } } }, spec: '{bad' }, () => {
    const cfg = { pointTypes: { active: { normal: true } } };
    const changes = [];
    return CLONE.applyPointTypeQuota(cfg, '{bad', changes);
  });
  add('clone.applyPointTypeQuota', 'clone_quota_unknown', { cfg: { pointTypes: { active: { normal: true } } }, spec: '{"nope":0.5}' }, () => {
    const cfg = { pointTypes: { active: { normal: true } } };
    const changes = [];
    return CLONE.applyPointTypeQuota(cfg, '{"nope":0.5}', changes);
  });
  add('clone.applySellPointTypes', 'clone_spt_valid', { cfg: { sellPointTypes: { policy: { '*': { famousHold: 'skip' } } } }, spec: 'normal,low_cap' }, () => {
    const cfg = cloneDeep({ sellPointTypes: { policy: { '*': { famousHold: 'skip' } } } });
    const changes = [];
    const r = CLONE.applySellPointTypes(cfg, 'normal,low_cap', changes);
    return { cfg, changes, result: r };
  });
  add('clone.applySellPointTypes', 'clone_spt_default', { cfg: { sellPointTypes: { active: { normal: true }, policy: { '*': { famousHold: 'skip' } } } }, spec: 'default' }, () => {
    const cfg = cloneDeep({ sellPointTypes: { active: { normal: true }, policy: { '*': { famousHold: 'skip' } } } });
    const changes = [];
    const r = CLONE.applySellPointTypes(cfg, 'default', changes);
    return { cfg, changes, result: r };
  });
  add('clone.applySellPointTypes', 'clone_spt_unknown', { cfg: {}, spec: 'normal,nope' }, () => {
    const cfg = {};
    const changes = [];
    return CLONE.applySellPointTypes(cfg, 'normal,nope', changes);
  });
  add('clone.applySellPointTypePolicy', 'clone_sell_policy_valid', { cfg: { sellPointTypes: { active: { normal: true } } }, spec: '{"*":{"famousHold":"skip"},"normal":{"smartHold":"skip"}}' }, () => {
    const cfg = cloneDeep({ sellPointTypes: { active: { normal: true } } });
    const changes = [];
    const r = CLONE.applySellPointTypePolicy(cfg, '{"*":{"famousHold":"skip"},"normal":{"smartHold":"skip"}}', changes);
    return { cfg, changes, result: r };
  });
  add('clone.applySellPointTypePolicy', 'clone_sell_policy_unknown', { cfg: {}, spec: '{"nope":{"famousHold":"skip"}}' }, () => {
    const cfg = {};
    const changes = [];
    return CLONE.applySellPointTypePolicy(cfg, '{"nope":{"famousHold":"skip"}}', changes);
  });
  add('clone.applyPerCardBnb', 'clone_percard_valid', { cfg: { positionManagement: { perCardBNB: 0.05, x: 1 } }, raw: '0.1' }, () => {
    const cfg = cloneDeep({ positionManagement: { perCardBNB: 0.05, x: 1 } });
    const changes = [];
    const r = CLONE.applyPerCardBnb(cfg, '0.1', changes);
    return { cfg, changes, result: r };
  });
  add('clone.applyPerCardBnb', 'clone_percard_same', { cfg: { positionManagement: { perCardBNB: 0.1 } }, raw: 0.1 }, () => {
    const cfg = cloneDeep({ positionManagement: { perCardBNB: 0.1 } });
    const changes = [];
    const r = CLONE.applyPerCardBnb(cfg, 0.1, changes);
    return { cfg, changes, result: r };
  });
  add('clone.applyPerCardBnb', 'clone_percard_invalid', { cfg: {}, raw: 'abc' }, () => {
    const cfg = {};
    const changes = [];
    return CLONE.applyPerCardBnb(cfg, 'abc', changes);
  });
  add('clone.applyGmgnPreBuy', 'clone_gmgn_on', { cfg: { platform: 'flap', flapWs: { gmgnPreBuy: { timeoutMs: 1000, extra: 1 } } }, mode: 'virtual', spec: 'on' }, () => {
    const cfg = cloneDeep({ platform: 'flap', flapWs: { gmgnPreBuy: { timeoutMs: 1000, extra: 1 } } });
    const changes = [];
    const r = CLONE.applyGmgnPreBuy(cfg, 'virtual', 'on', changes);
    return { cfg, changes, result: r };
  });
  add('clone.applyGmgnPreBuy', 'clone_gmgn_off', { cfg: { fourmemeWs: { gmgnPreBuy: { enabled: true, timeoutMs: 1000 } } }, mode: 'live', spec: 'off' }, () => {
    const cfg = cloneDeep({ fourmemeWs: { gmgnPreBuy: { enabled: true, timeoutMs: 1000 } } });
    const changes = [];
    const r = CLONE.applyGmgnPreBuy(cfg, 'live', 'off', changes);
    return { cfg, changes, result: r };
  });
  add('clone.applyGmgnPreBuy', 'clone_gmgn_backtest_on', { cfg: {}, mode: 'backtest', spec: 'on' }, () => {
    const cfg = {};
    const changes = [];
    return CLONE.applyGmgnPreBuy(cfg, 'backtest', 'on', changes);
  });
  add('clone.applyGmgnPreBuy', 'clone_gmgn_bad_spec', { cfg: {}, mode: 'live', spec: 'yes' }, () => {
    const cfg = {};
    const changes = [];
    return CLONE.applyGmgnPreBuy(cfg, 'live', 'yes', changes);
  });

  // ── deploy-factor-generation-pack pure ──
  const srcDef = {
    modules: { factorCheck: 'v1', cheatCheck: 'v1', actFrontGate: 'v1', buyPointCheck: 'v1', pointType: 'v1' },
    buyLegs: [{ id: 'P1', priority: 1, condition: 'tradeCount >= 1' }],
    sellLegs: [{ id: 'S1', priority: 1, bypassDebounce: true, condition: 'profitPercent > 1' }],
  };
  add('derive.deriveFactorPack', 'derive_full', { srcDef, onlyKeys: null, targetKey: 'v2' }, () => DERIVE.deriveFactorPack(cloneDeep(srcDef), null, 'v2'));
  add('derive.deriveFactorPack', 'derive_already', { srcDef: { ...srcDef, modules: { cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2' } }, onlyKeys: null, targetKey: 'v2' }, () => DERIVE.deriveFactorPack(cloneDeep({ ...srcDef, modules: { cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2' } }), null, 'v2'));
  add('derive.deriveFactorPack', 'derive_only_bp', { srcDef, onlyKeys: ['buyPointCheck'], targetKey: 'v2' }, () => DERIVE.deriveFactorPack(cloneDeep(srcDef), ['buyPointCheck'], 'v2'));
  add('derive.deriveFactorPack', 'derive_to_v1', { srcDef, onlyKeys: null, targetKey: 'v1' }, () => DERIVE.deriveFactorPack(cloneDeep(srcDef), null, 'v1'));
  add('derive.deriveFactorPack', 'derive_no_modules', { srcDef: { buyLegs: [{ id: 'P1', priority: 1, condition: 'tradeCount >= 1' }], sellLegs: [] }, onlyKeys: null, targetKey: 'v2' }, () => DERIVE.deriveFactorPack({ buyLegs: [{ id: 'P1', priority: 1, condition: 'tradeCount >= 1' }], sellLegs: [] }, null, 'v2'));
  add('derive.deriveFactorPack', 'derive_other_modules_only', { srcDef: { modules: { pointType: 'v1' }, buyLegs: [{ id: 'P1', priority: 1, condition: 'tradeCount >= 1' }], sellLegs: [] }, onlyKeys: null, targetKey: 'v2' }, () => DERIVE.deriveFactorPack({ modules: { pointType: 'v1' }, buyLegs: [{ id: 'P1', priority: 1, condition: 'tradeCount >= 1' }], sellLegs: [] }, null, 'v2'));
  add('derive.deriveFactorPack', 'derive_bad_only', { srcDef, onlyKeys: ['nope'], targetKey: 'v2' }, () => DERIVE.deriveFactorPack(cloneDeep(srcDef), ['nope'], 'v2'));
  add('derive.deriveFactorPack', 'derive_bad_target', { srcDef, onlyKeys: null, targetKey: 'v3' }, () => DERIVE.deriveFactorPack(cloneDeep(srcDef), null, 'v3'));
  add('derive.deriveFactorPack', 'derive_nonobject_src', { srcDef: [], onlyKeys: null, targetKey: 'v2' }, () => DERIVE.deriveFactorPack([], null, 'v2'));
  add('derive.deriveFactorPack', 'derive_bad_modules_shape', { srcDef: { modules: 'x' }, onlyKeys: null, targetKey: 'v2' }, () => DERIVE.deriveFactorPack({ modules: 'x' }, null, 'v2'));
  add('derive.deriveFactorPack', 'derive_bad_module_key', { srcDef: { modules: { cheatCheck: 'v9' }, buyLegs: [{ id: 'P1', priority: 1, condition: 'tradeCount >= 1' }], sellLegs: [] }, onlyKeys: null, targetKey: 'v2' }, () => DERIVE.deriveFactorPack({ modules: { cheatCheck: 'v9' }, buyLegs: [{ id: 'P1', priority: 1, condition: 'tradeCount >= 1' }], sellLegs: [] }, null, 'v2'));
  return ops;
}

function main() {
  const check = process.argv.includes('--check');
  const ops = buildOps();
  const sourceSha256 = {};
  for (const rel of [
    'scripts/clone-experiment.cjs',
    'scripts/migrate-sell-debounce-legs.cjs',
    'scripts/deploy-factor-generation-pack.cjs',
  ]) {
    sourceSha256[rel] = sha256(fs.readFileSync(path.join(ROOT, rel)));
  }
  const doc = {
    schemaVersion: 1,
    fixtureId: 'tools.strategy_tools_pure',
    generatedBy: GENERATED_BY,
    baselineCommit: BASELINE_COMMIT,
    spec: SPEC_REL,
    specSha256: sha256(fs.readFileSync(path.join(ROOT, SPEC_REL))),
    nodeVersion: process.version,
    encoding: 'core-fixture-codec.cjs',
    sourceSha256,
    ops,
  };
  const text = `${JSON.stringify(encode(doc), null, 2)}\n`;
  const outPath = path.join(OUT_DIR, 'strategy_tools_pure.json');
  if (check) {
    const cur = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : null;
    if (cur !== text) {
      console.error('MISMATCH strategy_tools_pure.json');
      process.exit(1);
    }
    console.log(`OK --check：strategy_tools_pure.json 字节一致（${ops.length} ops）`);
    return;
  }
  fs.writeFileSync(outPath, text, 'utf8');
  console.log(`wrote strategy_tools_pure.json（${ops.length} ops）`);
}

main();
