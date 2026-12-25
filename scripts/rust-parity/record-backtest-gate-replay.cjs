#!/usr/bin/env node
'use strict';
/**
 * M2-T9 full ReplayEngine tick→snapshot replay per pointType (29) and gate arm (119).
 *
 * Every expected output is produced by executing the REAL JS BacktestEngine
 * (start -> _runMainLoop) with:
 *   - real point-type-router (classifyPointType + active table override),
 *   - real unified gate-layer + real BuyPointCheckService.prepareGateLayer
 *     (tick → buy-point snapshot) + real factor-pre-buy-check (FP183) +
 *     real factor-responders (CF1/AF3/BPF3) + real cheat/actFront/BP services
 *     in factor mode,
 *   - injected FA factor map (same seam as Rust LoopFa fixtures; NOT the real
 *     M1-T4 FA process — honest boundary),
 *   - in-memory fake DB client + frozen clock + full-site deterministic ids.
 *
 * Scenario inventory (machine-verifiable):
 *   - 29 pointType scenarios: one per POINT_TYPES entry (including active:false,
 *     activated via experiment-level pointTypes.active override). Factors come
 *     from the M3 classify_point_truth hit assignments; active table only the
 *     target type + normal.
 *   - 109 full-replay arm scenarios: one per gate arm activatable by at least
 *     one registry pointType policy. The arm's M3 hit trendFactors / snapshot
 *     conditions are satisfied by injected factors + crafted tick sequences
 *     (5 arms read the tick-built snapshot: fam_holding, launch_bundle_dom,
 *     prior_buyers_gone, high_hold_holder_shrink, dust_padded_crowd).
 *   - 10 dormant arm scenarios: arms whose reason codes are activation-only and
 *     appear in NO pointType policy factorCheckArmActivate list, so they cannot
 *     be activated by the current registry in a full engine replay. Recorded as
 *     `mode: "dormant-policy-unreachable"` with machine-checkable proof and a
 *     reference to the existing M2-T9 arm-level fixture (honestly NOT full replay).
 *
 * Usage:
 *   node scripts/rust-parity/record-backtest-gate-replay.cjs [--out <dir>] [--check]
 * Default out: rust/fixtures/backtest/M2-T9-gate-replay
 */
process.env.TZ = 'UTC';

const fs = require('fs');
const path = require('path');
const nodeCrypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_OUT = path.join(ROOT, 'rust', 'fixtures', 'backtest', 'M2-T9-gate-replay');
const GENERATED_BY = 'scripts/rust-parity/record-backtest-gate-replay.cjs';
const SLICE = 'M2-T9-gate-replay';
const BASELINE_COMMIT = '093732b3';
const VERSIONS = { PT: 'PT333', SPT: 'SPT8', FP: 'FP183', CF: 'CF1', AF: 'AF3', BPF: 'BPF3' };
const MODULES = { factorCheck: 'v2', cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2', pointType: 'v2' };

function parseArgs(argv) {
    const out = { out: DEFAULT_OUT, check: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--check') out.check = true;
        else if (a === '--out') {
            const v = argv[++i];
            if (!v || v.startsWith('--')) { console.error('--out requires a directory'); process.exit(2); }
            out.out = path.resolve(v);
        } else if (a === '--help' || a === '-h') {
            console.log('usage: node scripts/rust-parity/record-backtest-gate-replay.cjs [--out <dir>] [--check]');
            process.exit(0);
        } else {
            console.error(`unknown argument: ${a}`);
            process.exit(2);
        }
    }
    return out;
}
const ARGS = parseArgs(process.argv.slice(2));

function sha256(buf) { return nodeCrypto.createHash('sha256').update(buf).digest('hex'); }
function jsonText(v) { return JSON.stringify(v) + '\n'; }
function clone(v) { return JSON.parse(JSON.stringify(v)); }

// Require the full-site deterministic env + shared harness (installs Date/Math.random/uuid
// patches and loads real BacktestEngine / PortfolioManager / PortfolioTracker).
const H = require(path.join(__dirname, 'record-backtest-idscript.cjs'));
const PTR = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const GL = require(path.join(ROOT, 'src/trading-engine/core/gate-layer.js'));
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const SNAP = require(path.join(ROOT, 'src/market-analysis/buy-point-snapshot.js'));
const SPTR = require(path.join(ROOT, 'src/market-analysis/sell-point-type-router.js'));
const { dbManager } = require(path.join(ROOT, 'src/services/dbManager.js'));
const { ExperimentFactory } = require(path.join(ROOT, 'src/trading-engine/factories/ExperimentFactory.js'));
ExperimentFactory.getInstance = () => ({
    load: async () => ({ id: 'src-1', config: {} }),
    updateConfig: async () => ({ success: true }),
});
const { BacktestEngine } = require(path.join(ROOT, 'src/trading-engine/implementations/BacktestEngine.js'));

const MATRIX = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/rust-migration/pointtype-arm-matrix.json'), 'utf8'));
const TRUTH = JSON.parse(fs.readFileSync(path.join(ROOT, 'rust/fixtures/analysis/point-type/classify_point_truth.json'), 'utf8'));
const MATRIX_CODES = MATRIX.gateArms.codes.slice();
const ALL_POINT_TYPES = PTR.POINT_TYPES.map((t) => t.id);

const ADDR = H.ADDR;
const T0 = H.T0;
const W = (i) => '0x' + i.toString(16).padStart(40, '0');
const COMMON_TOKEN_META = { [ADDR]: H.metaFor('TST') };
const COMMON_SELL_ACTIVE = SPTR.effectiveSellPointTypeActive(null);

// ───────────────────────────── deterministic full-engine runner ─────────────────────────────

function activeTableFor(target) {
    const active = {};
    for (const t of PTR.POINT_TYPES) active[t.id] = false;
    active[target] = true;
    active.normal = true;
    return active;
}

function baseTicks() {
    const out = [];
    for (let i = 1; i <= 7; i++) {
        out.push(H.mkTick(ADDR, T0 + i * 100, 0.5, {
            id: i, trader_address: W(i), sender_address: W(i), bnb_amount: 0.01 + i * 0.0005,
            token_amount: 100 + i, block_number: i, tx_hash: '0x' + String(i).padStart(64, '0'),
        }));
    }
    return out;
}

function mkSpecialTick(ts, opts, i) {
    const side = opts.side || 'buy';
    const wallet = opts.wallet || W(1);
    return {
        id: i, token_address: ADDR, trade_type: side, trader_address: wallet, sender_address: wallet,
        price_bnb: opts.price ?? 0.5, price_usd: (opts.price ?? 0.5) * 600,
        bnb_amount: opts.bnb ?? 0.05, token_amount: opts.tok ?? 100,
        block_number: opts.block ?? 1, block_time: new Date(ts).toISOString(),
        tx_hash: '0x' + String(i).padStart(64, '0'), log_index: 0, price_outlier: false,
        platform: 'fourmeme', quote_token: null, timestamp: ts,
    };
}

function buildSpecialTicks() {
    const roster = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/rosters/famous-copy-wallets.json'), 'utf8'));
    const famousWallet = roster.wallets[0];
    const out = {};
    {
        let i = 0; const ticks = [];
        for (let k = 0; k < 5; k++) ticks.push(mkSpecialTick(T0 + 100 + k, { wallet: W(10 + k), bnb: 0.2, block: 1 }, ++i));
        ticks.push(mkSpecialTick(T0 + 200, { wallet: W(20), bnb: 0.05, block: 2 }, ++i));
        ticks.push(mkSpecialTick(T0 + 300, { wallet: W(21), bnb: 0.05, block: 2 }, ++i));
        out.launch_bundle_dom = ticks;
    }
    {
        let i = 0; const ticks = [];
        for (let k = 0; k < 5; k++) ticks.push(mkSpecialTick(T0 + 1000 * k, { wallet: W(30 + k), bnb: 0.05, tok: 100, block: 10 + k }, ++i));
        for (let k = 0; k < 4; k++) ticks.push(mkSpecialTick(T0 + 10000 + 1000 * k, { wallet: W(30 + k), bnb: 0.05, tok: 100, side: 'sell', block: 20 + k }, ++i));
        ticks.push(mkSpecialTick(T0 + 20000, { wallet: W(40), bnb: 0.05, tok: 100, block: 30 }, ++i));
        out.prior_buyers_gone = ticks;
    }
    {
        let i = 0; const ticks = []; const prices = [1, 1.1, 1.2, 1.3, 1.4];
        for (let k = 0; k < 5; k++) ticks.push(mkSpecialTick(T0 + 1000 * (k + 1), { wallet: W(50 + k), bnb: 0.05, tok: 100, price: prices[k], block: 1 }, ++i));
        ticks.push(mkSpecialTick(T0 + 10000, { wallet: W(55), bnb: 0.05, tok: 100, price: 2, block: 2 }, ++i));
        for (let k = 0; k < 5; k++) ticks.push(mkSpecialTick(T0 + 11000, { wallet: W(50 + k), bnb: 0.05, tok: 100, price: 1.5, side: 'sell', block: 3 }, ++i));
        out.high_hold_holder_shrink = ticks;
    }
    {
        let i = 0; const ticks = [];
        for (let k = 0; k < 6; k++) ticks.push(mkSpecialTick(T0 + 341000 + 10000 * k, { wallet: W(60 + k), bnb: 0.001, tok: 10, block: 1 }, ++i));
        ticks.push(mkSpecialTick(T0 + 400000, { wallet: W(70), bnb: 0.001, tok: 10, side: 'sell', block: 2 }, ++i));
        out.dust_padded_crowd = ticks;
    }
    {
        let i = 0; const ticks = [];
        for (let k = 0; k < 5; k++) ticks.push(mkSpecialTick(T0 + 100 * (k + 1), { wallet: W(80 + k), bnb: 0.02, tok: 40, price: 0.5, block: 1 + k }, ++i));
        ticks.push(mkSpecialTick(T0 + 1000, { wallet: famousWallet, bnb: 0.1, tok: 200, price: 0.5, block: 10 }, ++i));
        ticks.push(mkSpecialTick(T0 + 2000, { wallet: famousWallet, bnb: 0.02, tok: 40, price: 0.5, side: 'sell', block: 11 }, ++i));
        out.fam_holding = ticks;
    }
    return out;
}

function snapshotForTicks(ticks) {
    const meta = { platform: 'fourmeme', totalSupply: 1000000, createdAt: T0 / 1000, symbol: 'TST', name: 'Name TST', creatorAddress: '0xcreator' };
    return SNAP.buildBuyPointSnapshot(clone(ticks), meta, { capped: false, anchorTickCount: ticks.length, arbBotWallets: new Set() });
}

function fpOptsFor(snapshot, policy, trend) {
    const act = GL.resolveGateActivation(policy);
    const opts = {
        prebuilt: {
            ok: true, status: 'ok',
            pull: { anchorTickCount: snapshot.ticks.length, capped: false, complete: true },
            snapshot, anchorTickCount: snapshot.ticks.length, capped: false,
        },
        pruneInactiveArms: true,
        trendFactors: trend,
    };
    if (act.fp === 'cheatOnly') opts.armClass = 'cheat';
    if (act.fp !== 'skip' && act.fpExempt.length) opts.armExempt = act.fpExempt;
    if (act.fp === 'skip' && act.fpActiveArms.length) opts.armAllow = act.fpActiveArms;
    if (act.fp !== 'skip' && act.fpActiveArms.length) opts.armAdd = act.fpActiveArms;
    return opts;
}

function rowMatchesArm(code, verdict) {
    const want = FP.GATE_ARM_CODES[code] || [code];
    return (verdict.gates || []).filter((r) => r && r.blocked === true)
        .find((r) => want.includes(r.id) || want.includes(r.code) || r.code === code || r.id === code) || null;
}

function truthHitOpsByType() {
    const map = {};
    for (const t of ALL_POINT_TYPES) map[t.id] = [];
    for (const o of TRUTH.ops || []) {
        if (o.factors && typeof o.factors === 'object' && !Array.isArray(o.factors)) {
            if (!map[o.targetType]) map[o.targetType] = [];
            map[o.targetType].push(o.factors);
        }
    }
    return map;
}
const TRUTH_OPS = truthHitOpsByType();

function pickPointTypeFactors(target) {
    if (target === 'normal') {
        return { currentPrice: 0.5, currentPriceBnb: 0.5, profitPercent: 0, tradeCount: 1, tokenAgeSec: 30 };
    }
    const active = activeTableFor(target);
    for (const base of TRUTH_OPS[target] || []) {
        const f = clone(base);
        const r = PTR.classifyPointType(f, active);
        if (r && r.type === target) {
            f.currentPrice = 0.5; f.currentPriceBnb = 0.5;
            return f;
        }
    }
    throw new Error(`no truth hit factors for pointType ${target}`);
}

function findArmScenario(code, fixture, specialTicks) {
    const hit = fixture.input.cases[0];
    const tf = clone(hit.trendFactors || {});
    if (code === 'dust_padded_crowd') { tf.buyCount60s = 4; tf.tinyBuySharePct60s = 0; }
    let ticks;
    if (specialTicks[code]) ticks = clone(specialTicks[code]);
    else ticks = baseTicks();
    const snapshot = snapshotForTicks(ticks);
    for (const t of PTR.POINT_TYPES) {
        const act = GL.resolveGateActivation(t.policy);
        if (!GL.gateUsage(act).fp) continue;
        let v0;
        try { v0 = FP.evaluateFactorPreBuy(snapshot, fpOptsFor(snapshot, t.policy, tf)); } catch (_e) { continue; }
        if (!rowMatchesArm(code, v0)) continue;
        for (const baseFactors of TRUTH_OPS[t.id] || []) {
            const merged = Object.assign({}, baseFactors, tf, { currentPrice: 0.5, currentPriceBnb: 0.5 });
            if (tf.currentPrice !== undefined) merged.currentPrice = tf.currentPrice;
            if (tf.currentPriceBnb !== undefined) merged.currentPriceBnb = tf.currentPriceBnb;
            if (tf.profitPercent !== undefined) merged.profitPercent = tf.profitPercent;
            const active = activeTableFor(t.id);
            const cls = PTR.classifyPointType(merged, active);
            if (!cls || cls.type !== t.id) continue;
            let v;
            try { v = FP.evaluateFactorPreBuy(snapshot, fpOptsFor(snapshot, cls.policy, merged)); } catch (_e) { continue; }
            if (!rowMatchesArm(code, v)) continue;
            return { targetType: t.id, factors: merged, ticks };
        }
    }
    return null;
}

function dormantProof(code) {
    const reasons = FP.GATE_ARM_CODES[code] || [code];
    const activationOnly = reasons.every((r) => FP.ACTIVATION_ONLY_ARM_CODES.has(r));
    const activatingTypes = [];
    for (const t of PTR.POINT_TYPES) {
        const list = (t.policy && Array.isArray(t.policy.factorCheckArmActivate)) ? t.policy.factorCheckArmActivate : [];
        if (reasons.some((r) => list.includes(r)) || list.includes(code)) activatingTypes.push(t.id);
    }
    return { activationOnly, activatingTypes, reasonCodes: reasons, checkedPointTypes: ALL_POINT_TYPES.length };
}

async function runScenario(sc) {
    H.env.reset();
    const fakeDb = H.createFakeDb();
    dbManager.isInitialized = true;
    dbManager.client = fakeDb.client;
    dbManager.getClient = () => fakeDb.client;
    const baseLogger = H.silentLogger();
    const logErrors = [];
    const capture = (level) => (...args) => {
        baseLogger[level](...args);
        const msg = args.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
        if (level === 'error' || /异常|unmapped/.test(msg)) logErrors.push(`${level}: ${msg}`);
    };
    const logger = { ...baseLogger, warn: capture('warn'), error: capture('error') };
    const engine = new BacktestEngine();
    engine.logger = logger;
    engine._logger = logger;
    engine._experimentId = sc.experimentId;
    const active = sc.activeTable;
    const cfg = {
        blockchain: 'bsc', platform: 'fourmeme', tradeAmount: 0.1,
        positionManagement: {}, stopLoss: {},
        backtest: {
            sourceExperimentId: 'src-1', initialBalance: 0.001, cacheEnabled: false,
            tickBuildSkip: true, dustTickGate: false, blockClock: false,
            writeBufferEnabled: true, signalGateReal: true, writeNormalSignals: true,
        },
        fourmemeWs: {
            signalDebounceMs: 300000, signalDebounceMaxWaitMs: 0,
            buySignalCooldownMs: 3000, buySignalMaxPerToken: 5,
            buyPointCheck: { minTicks: 6 }, cheatCheck: {}, actFrontGate: {},
        },
        pointTypes: { active },
    };
    engine._experiment = { id: sc.experimentId, config: cfg };
    engine.dataService = { saveToken: async () => true, updateTokenStatus: async () => true };
    const buyLegs = [{ id: 'buy_1', name: 'BuyGate', action: 'buy', priority: 1, condition: 'currentPrice > 0', signalGate: { maxTriggers: 1 } }];
    const sellLegs = [{ id: 'sell_1', name: 'SellA', action: 'sell', priority: 1, condition: 'profitPercent > 1000', bypassDebounce: true }];
    engine._strategyDefinition = { buyLegs, sellLegs, modules: MODULES };
    engine._strategyResolved = {
        id: 'fixture-pack', name: 'fixture-pack', version: 1,
        resolvedAt: H.FROZEN_NOW_ISO, modules: MODULES, legs: { buyLegs, sellLegs },
    };
    engine._sellPointTypeActiveById = COMMON_SELL_ACTIVE;
    engine._sellPointTypePolicyById = null;
    engine._pointTypeActiveById = PTR.effectivePointTypeActive(PTR.resolvePointTypeOverride({ active }));
    engine._pointTypeDisabledLegs = [];
    engine._pointTypeCardQuota = null;
    engine._premiseEnabled = false;
    engine._premiseByType = null;
    engine._premiseEval = null;
    engine._premiseLegIds = new Set();
    engine._premiseLegTypeByLegId = new Map();
    engine._premiseConfirmLegIds = new Map();
    engine._premiseFailExitActive = false;
    const metaMap = new Map(Object.entries(clone(COMMON_TOKEN_META)));
    engine._loadTokenMetadata = async function () { this._tokenMeta = metaMap; };
    const ticks = sc.ticks.map((t) => clone(t));
    engine._runLoadPipeline = async function () {
        this._ticks = ticks.map((t) => clone(t));
        this._tokenTickIndex = new Map();
        for (const t of this._ticks) {
            const k = t.token_address.toLowerCase();
            const a = this._tokenTickIndex.get(k) || [];
            a.push(t);
            this._tokenTickIndex.set(k, a);
        }
        for (const t of this._ticks) if (!t.block_time) t.block_time = new Date(t.timestamp).toISOString();
    };
    await engine._initializeComponents();
    await engine._initializeDataSources();
    engine._factorAggregator = H.makeFa({ [ADDR]: clone(sc.factors) });
    engine._seenTokens = new Set();
    engine._ticks = ticks.map((t) => clone(t));
    engine._tokenMeta = metaMap;
    engine._tokenTickIndex = new Map();
    for (const t of engine._ticks) {
        const k = t.token_address.toLowerCase();
        const a = engine._tokenTickIndex.get(k) || [];
        a.push(t);
        engine._tokenTickIndex.set(k, a);
    }
    const baseUpdate = engine._updateExperimentStatus;
    engine._updateExperimentStatus = async function (status) {
        H.env.setStatusCtx({ status, dateCalls: 0 });
        try { return await baseUpdate.call(this, status); } finally { H.env.setStatusCtx(null); }
    };
    await engine.start();
    if (engine._signalMetaWriteChains && engine._signalMetaWriteChains.size) {
        await Promise.all([...engine._signalMetaWriteChains.values()]);
    }
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
    if (logErrors.length) {
        throw new Error(`${sc.name}: engine logged error/warn during replay:\n${logErrors.join('\n')}`);
    }
    const signals = fakeDb.tables.strategy_signals.map((r) => clone(r))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const trades = fakeDb.tables.trades.map((r) => clone(r));
    return {
        signals,
        trades,
        engineId: engine._id,
        clockScript: H.env.buildClockScript(),
        idScript: H.env.buildIdScript(),
        metrics: {
            totalTrades: engine.metrics.totalTrades,
            successfulTrades: engine.metrics.successfulTrades,
            failedTrades: engine.metrics.failedTrades,
            totalSignals: engine.metrics.totalSignals,
            executedSignals: engine.metrics.executedSignals,
            processedDataPoints: engine.metrics.processedDataPoints,
            debounceFired: engine.metrics.debounceFired,
            debounceSuppressed: engine.metrics.debounceSuppressed,
        },
    };
}

// ───────────────────────────── fixtures ─────────────────────────────

const COMMON = {
    modules: MODULES,
    buyLegs: [{ id: 'buy_1', name: 'BuyGate', action: 'buy', priority: 1, condition: 'currentPrice > 0', signalGate: { maxTriggers: 1 } }],
    sellLegs: [{ id: 'sell_1', name: 'SellA', action: 'sell', priority: 1, condition: 'profitPercent > 1000', bypassDebounce: true }],
    tokenMeta: COMMON_TOKEN_META,
    sellPointTypeActiveById: COMMON_SELL_ACTIVE,
    backtest: {
        sourceExperimentId: 'src-1', initialBalance: 0.001, cacheEnabled: false, tickBuildSkip: true,
        dustTickGate: false, blockClock: false, writeBufferEnabled: true, signalGateReal: true, writeNormalSignals: true,
    },
    fourmemeWs: {
        signalDebounceMs: 300000, signalDebounceMaxWaitMs: 0, buySignalCooldownMs: 3000, buySignalMaxPerToken: 5,
        buyPointCheck: { minTicks: 6 }, cheatCheck: {}, actFrontGate: {},
    },
};

async function recordScenario(base, run) {
    const exp = {
        signals: run.signals,
        trades: run.trades,
        metrics: run.metrics,
        outcomeCompleted: true,
    };
    return Object.assign({
        engineId: run.engineId,
        clockScript: run.clockScript,
        idScript: run.idScript,
    }, base, { expected: exp });
}

function assertArmHit(signal, code) {
    const want = FP.GATE_ARM_CODES[code] || [code];
    const fc = signal && signal.metadata && signal.metadata.factorCheck && signal.metadata.factorCheck.gates;
    const row = (fc || []).find((r) => want.includes(r.id) || want.includes(r.code) || r.code === code || r.id === code);
    if (!row || row.hit !== true || row.blocked !== true) {
        throw new Error(`arm ${code}: target gate row not hit/blocked in full replay: ${JSON.stringify(row)}`);
    }
    return row;
}

function assertPointType(signal, target) {
    const pt = signal && signal.metadata && signal.metadata.pointType;
    if (!pt || pt.type !== target) {
        throw new Error(`pointType ${target}: final signal classified as ${pt && pt.type}`);
    }
    if (target !== 'normal' && !(signal.metadata && signal.metadata.gateLayer)) {
        throw new Error(`pointType ${target}: missing gateLayer metadata`);
    }
}

async function buildFixtures() {
    const specialTicks = buildSpecialTicks();
    const pointScenarios = [];
    for (const target of ALL_POINT_TYPES) {
        const activeTable = activeTableFor(target);
        const factors = pickPointTypeFactors(target);
        const sc = {
            experimentId: `pt-${target}`, activeTable, ticks: baseTicks(), factors,
        };
        const run = await runScenario(sc);
        if (run.signals.length !== 1) {
            throw new Error(`pointType ${target}: expected 1 signal row, got ${run.signals.length}`);
        }
        assertPointType(run.signals[0], target);
        pointScenarios.push(await recordScenario({
            name: `pointType:${target}`,
            kind: 'pointType',
            targetPointType: target,
            pointTypeActive: PTR.POINT_TYPES.find((t) => t.id === target).active !== false,
            experimentId: sc.experimentId,
            activeTable,
            factors,
            ticks: sc.ticks,
        }, run));
    }

    const armScenarios = [];
    const dormant = [];
    for (const code of MATRIX_CODES) {
        const fxPath = path.join(ROOT, 'rust/fixtures/backtest/M2-T9', `bt-arm-${code}-001.json`);
        const fixture = JSON.parse(fs.readFileSync(fxPath, 'utf8'));
        const found = findArmScenario(code, fixture, specialTicks);
        if (!found) {
            const proof = dormantProof(code);
            if (!proof.activationOnly || proof.activatingTypes.length !== 0) {
                throw new Error(`arm ${code}: no full-replay scenario found but dormant proof failed: ${JSON.stringify(proof)}`);
            }
            dormant.push(code);
            armScenarios.push({
                name: `arm:${code}`,
                kind: 'gateArm',
                armCode: code,
                mode: 'dormant-policy-unreachable',
                reason: 'activation-only arm code not listed in any pointType policy factorCheckArmActivate',
                proof,
                existingArmFixture: `M2-T9/bt-arm-${code}-001.json`,
                expected: { dormant: true },
            });
            continue;
        }
        const sc = {
            experimentId: `arm-${code}`, activeTable: activeTableFor(found.targetType),
            ticks: found.ticks, factors: found.factors,
        };
        const run = await runScenario(sc);
        if (run.signals.length !== 1) {
            throw new Error(`arm ${code}: expected 1 signal row, got ${run.signals.length}`);
        }
        const row = assertArmHit(run.signals[0], code);
        armScenarios.push(await recordScenario({
            name: `arm:${code}`,
            kind: 'gateArm',
            armCode: code,
            mode: 'full-replay',
            targetPointType: found.targetType,
            hitRowId: row.id,
            experimentId: sc.experimentId,
            activeTable: sc.activeTable,
            factors: sc.factors,
            ticks: sc.ticks,
        }, run));
    }

    const ptId = 'bt-t9r-pointtype-replay-001';
    const armId = 'bt-t9r-arm-replay-001';
    const ptCov = { pointTypes: {}, sellPointTypes: {}, gateArms: {}, factorKeys: {} };
    for (const target of ALL_POINT_TYPES) ptCov.pointTypes[target] = [ptId];
    const armCov = { pointTypes: {}, sellPointTypes: {}, gateArms: {}, factorKeys: {} };
    for (const code of MATRIX_CODES) armCov.gateArms[code] = [armId];

    const ptDoc = {
        fixtureId: ptId,
        slice: SLICE,
        baselineCommit: BASELINE_COMMIT,
        locale: 'C.UTF-8',
        tz: 'UTC',
        versions: { ...VERSIONS },
        coverage: ptCov,
        clockScript: {},
        idScript: {},
        input: {
            kind: 'gate_replay_pointtypes',
            note: 'Table-driven 29-scenario full ReplayEngine tick→snapshot replay, one per pointType (all registry types incl. active:false). Each scenario carries its own clockScript/idScript (top-level {}). Real JS BacktestEngine + point-type-router + unified gate-layer + real BuyPointCheckService.prepareGateLayer/buildBuyPointSnapshot + factor-pre-buy-check/responders + factor-mode services; FA factor map injected (same seam as Rust LoopFa, NOT real M1-T4 FA); in-memory DB; frozen clock; full-site ids. initialBalance=0.001 prevents trades/force-sell so output = one final BUY signal row per scenario (normal type copies JS early-return: pointType metadata only, no gateLayer).',
            common: COMMON,
            scenarios: pointScenarios,
        },
        expected: {
            summary: {
                scenarios: pointScenarios.length,
                pointTypes: ALL_POINT_TYPES.length,
                fullReplay: pointScenarios.length,
                normalTypeEarlyReturn: 1,
            },
            notes: 'Expected per scenario = final strategy_signals rows (after ordered metadata/status updates) + trades + metrics + outcomeCompleted, recorded from real JS BacktestEngine run. Rust test replays each scenario through ReplayEngine + BacktestRuntime (unified factor gate layer), merges signal updates into final rows, and compares strictly.',
        },
        expectMode: 'exact',
    };
    const armDoc = {
        fixtureId: armId,
        slice: SLICE,
        baselineCommit: BASELINE_COMMIT,
        locale: 'C.UTF-8',
        tz: 'UTC',
        versions: { ...VERSIONS },
        coverage: armCov,
        clockScript: {},
        idScript: {},
        input: {
            kind: 'gate_replay_arms',
            note: `Table-driven 119-arm enumeration: 109 full ReplayEngine tick→snapshot replay scenarios (each target arm hit+blocked in real gate-layer output) + 10 dormant-policy-unreachable arms (activation-only codes absent from all 29 pointType policies; no engine scenario can activate them under the current registry — honestly NOT full replay, referenced existing arm-level M2-T9 fixtures). Each full-replay scenario carries its own clockScript/idScript. Same JS oracle/FA-injection seam as the pointType fixture.`,
            common: COMMON,
            fullReplayCount: 109,
            dormantCount: dormant.length,
            dormantArms: dormant.slice().sort(),
            scenarios: armScenarios,
        },
        expected: {
            summary: {
                scenarios: armScenarios.length,
                arms: MATRIX_CODES.length,
                fullReplay: 109,
                dormantPolicyUnreachable: dormant.length,
                dormantArms: dormant.slice().sort(),
            },
            notes: '109 full-replay scenarios compare final signal rows + metadata (pointType, factorCheck/actFrontGate/cheatCheck/buyPoint/tpaGate, gateLayer, execution) + trades + metrics strictly. 10 dormant entries carry machine-checkable proof (activation-only reason codes; activatingTypes=[]) and reference the existing M2-T9 arm-level fixture; they are not claimed as full replay.',
        },
        expectMode: 'exact',
    };
    return [ptDoc, armDoc];
}

// ───────────────────────────── main / IO ─────────────────────────────

async function main() {
    const docs = await buildFixtures();
    const entries = docs.map((doc) => {
        const text = jsonText(doc);
        const bytes = Buffer.from(text, 'utf8');
        return {
            doc,
            text,
            meta: {
                id: doc.fixtureId,
                file: `${doc.fixtureId}.json`,
                sha256: sha256(bytes),
                slice: SLICE,
                expectMode: doc.expectMode,
                coverage: doc.coverage,
            },
        };
    }).sort((a, b) => (a.meta.id < b.meta.id ? -1 : a.meta.id > b.meta.id ? 1 : 0));

    const indexPath = path.join(ARGS.out, 'index.json');
    const parentPath = path.join(ROOT, 'rust/fixtures/backtest/fixture-index.json');
    const isDefaultOut = ARGS.out === DEFAULT_OUT;

    function buildIndexDoc(entriesList) {
        const index = {
            schemaVersion: 1,
            generatedBy: GENERATED_BY,
            slice: SLICE,
            baselineCommit: BASELINE_COMMIT,
            locale: 'C.UTF-8',
            tz: 'UTC',
            versions: { ...VERSIONS },
            fixtures: entriesList.map((e) => e.meta),
        };
        return { fixtures: index.fixtures, text: jsonText(index) };
    }
    function parentMetaEntry(e) {
        return {
            id: e.id,
            file: `${SLICE}/${e.file}`,
            sha256: e.sha256,
            slice: SLICE,
            expectMode: e.expectMode,
            coverage: e.coverage,
            status: 'pending-pm-registration',
        };
    }
    function buildFullParentText(fixtures, parentDoc) {
        const parent = parentDoc || JSON.parse(fs.readFileSync(parentPath, 'utf8'));
        const ids = new Set(fixtures.map((e) => e.id));
        parent.fixtures = (parent.fixtures || []).filter(
            (e) => e.slice !== SLICE && e.id !== SLICE && !ids.has(e.id),
        );
        const SLICE_RANK = { 'M2-T2': 1, 'M2-T3': 2, 'M2-T4': 3, 'M2-T9': 4, 'M2-T9-idscript': 5, 'M2-T9-gate-replay': 6, 'M2-T5T7-rows': 7 };
        const ownRank = SLICE_RANK[SLICE] || 99;
        const block = fixtures.map(parentMetaEntry);
        let insertAt = parent.fixtures.length;
        for (let i = 0; i < parent.fixtures.length; i++) {
            const r = SLICE_RANK[parent.fixtures[i].slice] || 0;
            if (r > ownRank) { insertAt = i; break; }
        }
        parent.fixtures.splice(insertAt, 0, ...block);
        return JSON.stringify(parent, null, 2) + '\n';
    }

    const indexDoc = buildIndexDoc(entries);
    if (ARGS.check) {
        const errs = [];
        for (const e of entries) {
            const p = path.join(ARGS.out, e.meta.file);
            if (!fs.existsSync(p)) { errs.push(`missing ${e.meta.file}`); continue; }
            if (fs.readFileSync(p, 'utf8') !== e.text) errs.push(`drift ${e.meta.file}`);
        }
        if (!fs.existsSync(indexPath) || fs.readFileSync(indexPath, 'utf8') !== indexDoc.text) {
            errs.push('index.json drift');
        }
        if (isDefaultOut) {
            if (!fs.existsSync(parentPath)) errs.push('missing parent fixture-index.json');
            else {
                const parent = JSON.parse(fs.readFileSync(parentPath, 'utf8'));
                if (fs.readFileSync(parentPath, 'utf8') !== buildFullParentText(indexDoc.fixtures, parent)) {
                    errs.push('parent fixture-index.json drift');
                }
            }
        }
        if (errs.length) {
            console.error('[record-backtest-gate-replay] --check FAILED:\n' + errs.map((x) => '  - ' + x).join('\n'));
            process.exit(1);
        }
        console.log(`[record-backtest-gate-replay] --check OK: ${entries.length} fixtures, index byte-identical`);
        return;
    }
    let parentText = null;
    if (isDefaultOut) {
        if (!fs.existsSync(parentPath)) { console.error('[record-backtest-gate-replay] missing parent fixture-index.json'); process.exit(1); }
        parentText = buildFullParentText(indexDoc.fixtures, undefined);
    }
    fs.mkdirSync(ARGS.out, { recursive: true });
    for (const e of entries) fs.writeFileSync(path.join(ARGS.out, e.meta.file), e.text, 'utf8');
    fs.writeFileSync(indexPath, indexDoc.text, 'utf8');
    if (isDefaultOut) fs.writeFileSync(parentPath, parentText, 'utf8');
    console.log(`[record-backtest-gate-replay] wrote ${entries.length} fixtures + index → ${path.relative(ROOT, ARGS.out)}/${isDefaultOut ? ' (+ parent fixture-index.json)' : ''}`);
}

if (require.main === module) {
    main().catch((e) => {
        console.error(e && e.stack || e);
        process.exit(1);
    });
}
