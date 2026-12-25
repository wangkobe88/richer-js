#!/usr/bin/env node
'use strict';
/**
 * M2-T5/T6/T7 standalone row-exact scenario fixtures (JS oracle recorder).
 *
 * Zero DB / zero external network / deterministic frozen clock + deterministic
 * ids (Signal/Trade uuid + PM random suffixes recorded to idScript).
 * Every expected value is produced by executing the REAL JS BacktestEngine
 * (start -> _runMainLoop) with real PortfolioManager / TokenPool / StrategyEngine
 * / BacktestWriteBuffer / ExperimentStatsService and in-memory stubs only for
 * the DB client and the FA factor map (fixture `input.factors` = fire-frame
 * factor map input, same injection point as the Rust `LoopFa` fixtures).
 *
 * Fixtures cover full row-level outputs:
 *   strategy_signals insert rows + signal updates, trades, portfolio_snapshots,
 *   experiment_tokens insert rows + token status updates, experiments writes
 *   (running/completed/stats), 9-key experiment stats + calculatedAt, metrics.
 *
 * Usage:
 *   node scripts/rust-parity/record-backtest-rows.cjs [--out <dir>]
 *        [--only <id|prefix>[,<id|prefix>...]] [--check]
 * `--only` is repeatable and accepts comma-separated ids or unique prefixes;
 * duplicate matches are deduplicated. An ambiguous prefix (matching >1
 * fixture and not an exact id) fail-loud exits non-zero listing candidates.
 * Every selected scenario is always
 * re-recorded and written (even when <out>/index.json already exists), with
 * its index entry updated; non-selected entries/files are preserved. When
 * <out> is the default dir, the parent fixture-index.json selected entries
 * are synced too (missing entries inserted in canonical id order).
 * `--only` refuses to run with a corrupt/missing index (when other fixture
 * files exist) or a missing/corrupt/duplicate parent entry before writing.
 * `--check --only` verifies only the selected ids (fixture
 * bytes + their index/parent entries) and fails on drift/missing/unknown id.
 * Default out: rust/fixtures/backtest/M2-T5T7-rows
 */
process.env.TZ = 'UTC';

const fs = require('fs');
const path = require('path');
const nodeCrypto = require('crypto');
const Module = require('module');

const ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_OUT = path.join(ROOT, 'rust', 'fixtures', 'backtest', 'M2-T5T7-rows');
const GENERATED_BY = 'scripts/rust-parity/record-backtest-rows.cjs';
const BASELINE_COMMIT = '093732b3';
const FROZEN_NOW_MS = Date.UTC(2026, 11, 24, 8, 37, 40, 316);
const FROZEN_NOW_ISO = new Date(FROZEN_NOW_MS).toISOString();
const VERSIONS = { PT: 'PT333', SPT: 'SPT8', FP: 'FP183', CF: 'CF1', AF: 'AF3', BPF: 'BPF3' };
const T0 = 1_700_000_000_000;

function parseArgs(argv) {
    const out = { out: DEFAULT_OUT, check: false, only: [] };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--check') out.check = true;
        else if (a === '--out') {
            const v = argv[++i];
            if (!v || v.startsWith('--')) { console.error('--out requires a directory'); process.exit(2); }
            out.out = path.resolve(v);
        } else if (a === '--only') {
            const v = argv[++i];
            if (!v || v.startsWith('--')) { console.error('--only requires <id|prefix>'); process.exit(2); }
            out.only.push(v);
        } else if (a === '--help' || a === '-h') {
            console.log('usage: node scripts/rust-parity/record-backtest-rows.cjs [--out <dir>] [--only <id|prefix>[,<id|prefix>...]] [--check]');
            process.exit(0);
        } else {
            console.error(`unknown argument: ${a}`);
            process.exit(2);
        }
    }
    return out;
}
const ARGS = parseArgs(process.argv.slice(2));
const ONLY_TOKENS = (() => {
    const toks = [];
    for (const raw of ARGS.only) {
        for (const part of String(raw).split(',')) {
            const t = part.trim();
            if (!t) { console.error(`--only: empty id in "${raw}"`); process.exit(2); }
            if (!toks.includes(t)) toks.push(t);
        }
    }
    return toks;
})();
const HAS_ONLY = ONLY_TOKENS.length > 0;

function sha256(buf) { return nodeCrypto.createHash('sha256').update(buf).digest('hex'); }
function jsonText(v) { return JSON.stringify(v, null, 2) + '\n'; }
function cloneJson(v) { return v === undefined ? null : JSON.parse(JSON.stringify(v)); }
function sortKeys(obj) { const out = {}; for (const k of Object.keys(obj).sort()) out[k] = obj[k]; return out; }

// ───────────────────────── deterministic env (clock / ids) ─────────────────────────

function createDeterministicEnv() {
    const RealDate = global.Date;
    const clockEvents = [];
    let statusCtx = null;
    const idCalls = [];
    const randCalls = [];
    let uuidSeq = 0;
    let randSeq = 0;
    const origRandom = Math.random;
    const origModuleLoad = Module._load;

    function classifyNoArg(stack) {
        if (statusCtx) {
            statusCtx.dateCalls++;
            if (statusCtx.dateCalls === 1) return 'ExperimentStatusUpdatedAt';
            if (statusCtx.status === 'running') return 'ExperimentStatusStartedAt';
            if (statusCtx.status === 'stopped' || statusCtx.status === 'completed' || statusCtx.status === 'error') return 'ExperimentStatusStoppedAt';
            return 'ObservationOnly';
        }
        if (stack.includes('_batchTokenStatusUpdates')) return 'TokenStatusUpdatedAt';
        if (stack.includes('calculateExperimentStats')) return 'StatsCalculatedAt';
        if (stack.includes('markAsSuccess') && stack.includes('Trade.js')) return 'TradeExecutedAt';
        if (stack.includes('new Trade') && stack.includes('Trade.js')) return 'TradeCreatedAtFallback';
        if (stack.includes('new TradeSignal') && stack.includes('TradeSignal.js')) return 'SignalCreatedAtFallback';
        if (stack.includes('_createPortfolioSnapshot')) return 'StopSnapshotTime';
        if (stack.includes('BacktestEngine.js') && /new BacktestEngine/.test(stack)) return 'EngineIdBootstrap';
        if (stack.includes('_runMainLoop') || stack.includes('_runBuyEvaluation') || stack.includes('_evaluateBuyPath') || stack.includes('replay-yield.js') || stack.includes('FourMemeFactorAggregator.js') || stack.includes('PreBuyCheckService.js') || stack.includes('GmgnRiskCheckService.js')) return 'ObservationOnly';
        if (stack.includes('PortfolioTracker.js')) {
            if (stack.includes('generateSnapshotId')) return 'TrackerSnapshotIdTime';
            if (stack.includes('createSnapshot')) return 'TrackerSnapshotTime';
            return 'ObservationOnly';
        }
        if (stack.includes('PortfolioManager.js')) {
            const lineMatch = stack.match(/PortfolioManager\.js:(\d+):/);
            const line = lineMatch ? Number(lineMatch[1]) : 0;
            if (stack.includes('generatePortfolioId')) return 'PortfolioId';
            if (stack.includes('createPortfolio')) return 'PmInitNow';
            if (stack.includes('_getCurrentTimestamp')) {
                if (stack.includes('executeTrade')) return 'PmTradeTimestamp';
                if (stack.includes('createPortfolio')) return 'PmInitNow';
                return 'PmInternalNow';
            }
            if (line === 678 || line === 408) return 'PmInternalTradeSuffix';
            if (line === 599) return 'PmInternalRebalanceSuffix';
            if (line === 644) return 'PmRecordTradeFallback';
            if (line === 646 || line === 404 || line === 896 || line === 910 || line === 1098) return 'PmPortfolioLastUpdated';
            if ([218, 309, 336, 356, 374, 400, 711, 736, 771].includes(line)) return 'PmPositionLastUpdated';
            return 'PmInternalNow';
        }
        if (stack.includes('token-pool.js')) {
            if (stack.includes('addToken')) return 'TokenPoolCreatedAtFallback';
            if (stack.includes('markAsBought')) return 'TokenPoolBuyTimeFallback';
            if (stack.includes('markAsSold')) return 'TokenPoolSoldAt';
            return 'TokenPoolScanNow';
        }
        if (stack.includes('sell-gate-layer.js') || stack.includes('factor-sell-filter.js')) return 'SellFilterSignalCreatedAtFallback';
        throw new Error('record-backtest-rows: unmapped no-arg Date/clock site:\n' + stack);
    }

    function recordNoArg(where) {
        const site = classifyNoArg(new Error().stack || '');
        clockEvents.push({ site, ms: FROZEN_NOW_MS });
        return where === 'date' ? FROZEN_NOW_MS : FROZEN_NOW_ISO;
    }

    class DetDate extends RealDate {
        constructor(...args) {
            if (args.length === 0) { super(FROZEN_NOW_MS); recordNoArg('date'); }
            else super(...args);
        }
        static now() { return recordNoArg('now'); }
    }

    function classifyUuid(stack) {
        if (stack.includes('TradeSignal.js')) return 'Signal';
        if (stack.includes('Trade.js')) return 'Trade';
        throw new Error('record-backtest-rows: unmapped uuid call site:\n' + stack);
    }
    function deterministicUUID() {
        uuidSeq++;
        const stack = new Error().stack || '';
        const kind = classifyUuid(stack);
        const value = `00000000-0000-4000-8000-${String(uuidSeq).padStart(12, '0')}`;
        idCalls.push({ kind, value });
        return value;
    }
    function randSuffix(x) {
        return x.toString(36).substr(2, 9);
    }
    function deterministicRandom() {
        randSeq++;
        const x = ((randSeq * 9301 + 49297) % 233280) / 233280;
        const stack = new Error().stack || '';
        if (stack.includes('PortfolioTracker.js') && stack.includes('generateSnapshotId')) {
            randCalls.push({ kind: 'SnapshotSuffix', value: randSuffix(x) });
        } else if (stack.includes('PortfolioManager.js') && /PortfolioManager\.js:(408|678):/.test(stack)) {
            randCalls.push({ kind: 'RandomSuffix', value: randSuffix(x) });
        } else {
            throw new Error('record-backtest-rows: unmapped Math.random call site:\n' + stack);
        }
        return x;
    }

    return {
        install() {
            global.Date = DetDate;
            Math.random = deterministicRandom;
            Module._load = function (request) {
                if (request === 'uuid') return { v4: deterministicUUID };
                return origModuleLoad.apply(this, arguments);
            };
        },
        uninstall() {
            global.Date = RealDate;
            Math.random = origRandom;
            Module._load = origModuleLoad;
        },
        reset() {
            clockEvents.length = 0;
            idCalls.length = 0;
            randCalls.length = 0;
            uuidSeq = 0;
            randSeq = 0;
            statusCtx = null;
        },
        setStatusCtx(ctx) { statusCtx = ctx; },
        clockEvents,
        idCalls,
        randCalls,
        buildClockScript() {
            const sites = {};
            let hasObs = false;
            for (const e of clockEvents) {
                if (e.site === 'ObservationOnly') { hasObs = true; continue; }
                if (!sites[e.site]) sites[e.site] = [];
                sites[e.site].push(new RealDate(e.ms).toISOString());
            }
            if (hasObs) sites.ObservationOnly = '*';
            return sortKeys(sites);
        },
        buildIdScript() {
            const ids = {};
            for (const c of idCalls) {
                if (!ids[c.kind]) ids[c.kind] = [];
                ids[c.kind].push(c.value);
            }
            for (const c of randCalls) {
                if (!ids[c.kind]) ids[c.kind] = [];
                ids[c.kind].push(c.value);
            }
            return sortKeys(ids);
        },
    };
}

// ───────────────────────── fake in-memory DB client ─────────────────────────

function cloneDb(v) { return JSON.parse(JSON.stringify(v)); }

function createFakeDb() {
    const tables = { strategy_signals: [], trades: [], experiment_tokens: [], portfolio_snapshots: [], experiments: [], gmgn_wallet_profiles: [], wallets: [], token_narrative: [], token_profiles: [] };
    const writes = [];
    function makeQuery(table) {
        const q = { table, filters: [], updateData: null, insertRows: null, orderBy: null, rangeArgs: null, limitN: null, singleMode: null };
        q.select = () => q;
        q.eq = (c, v) => { q.filters.push(['eq', c, v]); return q; };
        q.in = (c, v) => { q.filters.push(['in', c, v]); return q; };
        q.gt = (c, v) => { q.filters.push(['gt', c, v]); return q; };
        q.gte = (c, v) => { q.filters.push(['gte', c, v]); return q; };
        q.lte = (c, v) => { q.filters.push(['lte', c, v]); return q; };
        q.order = (c, o) => { q.orderBy = [c, o]; return q; };
        q.range = (a, b) => { q.rangeArgs = [a, b]; return q; };
        q.limit = (n) => { q.limitN = n; return q; };
        q.single = () => { q.singleMode = 'single'; return q; };
        q.maybeSingle = () => { q.singleMode = 'maybe'; return q; };
        q.update = (d) => { q.updateData = cloneDb(d); return q; };
        q.insert = (rows) => { q.insertRows = cloneDb(Array.isArray(rows) ? rows : [rows]); return q; };
        q.upsert = (rows) => { q.upsertRows = cloneDb(Array.isArray(rows) ? rows : [rows]); return q; };
        q.then = (resolve, reject) => Promise.resolve(exec(q)).then(resolve, reject);
        return q;
    }
    function match(row, filters) {
        for (const [op, c, v] of filters) {
            const rv = row[c];
            if (op === 'eq' && rv !== v) return false;
            if (op === 'in' && !v.includes(rv)) return false;
            if (op === 'gt' && !(rv > v)) return false;
            if (op === 'gte' && !(rv >= v)) return false;
            if (op === 'lte' && !(rv <= v)) return false;
        }
        return true;
    }
    function exec(q) {
        const tbl = tables[q.table] || (tables[q.table] = []);
        if (q.insertRows) {
            for (const r of q.insertRows) tbl.push(cloneDb(r));
            writes.push({ table: q.table, op: 'insert', rows: cloneDb(q.insertRows) });
            return { data: cloneDb(q.insertRows), error: null };
        }
        if (q.updateData) {
            const rows = tbl.filter((r) => match(r, q.filters));
            for (const r of rows) Object.assign(r, cloneDb(q.updateData));
            writes.push({ table: q.table, op: 'update', filters: cloneDb(q.filters), payload: cloneDb(q.updateData) });
            return { data: cloneDb(rows), error: null };
        }
        let rows = tbl.filter((r) => match(r, q.filters));
        if (q.orderBy) {
            const [c, o] = q.orderBy;
            const asc = !o || o.ascending !== false;
            rows = rows.slice().sort((a, b) => {
                const ca = String(a[c] ?? '');
                const cb = String(b[c] ?? '');
                if (ca < cb) return asc ? -1 : 1;
                if (ca > cb) return asc ? 1 : -1;
                return 0;
            });
        }
        if (q.rangeArgs) rows = rows.slice(q.rangeArgs[0], q.rangeArgs[1] + 1);
        if (q.limitN != null) rows = rows.slice(0, q.limitN);
        if (q.singleMode) {
            if (!rows.length && q.singleMode !== 'maybe') {
                return { data: null, error: { message: `not found: ${q.table}` } };
            }
            return { data: rows.length ? cloneDb(rows[0]) : null, error: null };
        }
        return { data: cloneDb(rows), error: null };
    }
    const client = { from: (t) => makeQuery(t) };
    return {
        client, tables, writes,
        reset() {
            writes.length = 0;
            for (const k of Object.keys(tables)) tables[k] = [];
        },
    };
}

// ───────────────────────── fake FA (fixture factors timeline) ─────────────────────────

function factorsAt(spec, ts) {
    if (!spec) return null;
    if (Array.isArray(spec.timeline)) {
        let picked = null;
        for (const seg of spec.timeline) if (ts >= seg.fromMs) picked = seg.factors;
        return picked ? cloneJson(picked) : null;
    }
    return cloneJson(spec);
}

function makeFa(factorSpecs) {
    const states = new Map();
    const marks = [];
    const noop = () => {};
    const fa = {
        registerToken(token, info) {
            states.set(token, { lastTickAt: null, lastSubstantialTickAt: null, graduated: false, lastFundsBnb: 0, currentPriceBnb: 0.5, tickCount: 1 });
            marks.push(`register:${token}`);
        },
        processTick(tick) {
            const s = states.get(tick.token_address);
            if (s) { s.lastTickAt = tick.timestamp; s.lastSubstantialTickAt = tick.timestamp; s.tickCount++; }
        },
        buildFactorMap(addr, ts) { return factorsAt(factorSpecs[addr], ts); },
        buildTriggerFactorMap(addr, ts, keys) {
            const m = factorsAt(factorSpecs[addr], ts);
            if (!m) return null;
            const out = {};
            for (const k of keys || Object.keys(m)) if (Object.prototype.hasOwnProperty.call(m, k)) out[k] = m[k];
            return out;
        },
        shouldSkipTickBuild() { return false; },
        getTokenState(addr) { return states.get(addr) || null; },
        pruneStaleTokens() { return 0; },
        noteGraduation() {},
        getPreFilterSkipped() { return 0; },
        getStats() { return {}; },
        setMarketFeedEnabled: noop,
        setPreFilter: noop,
        setBurstCrewRingEnabled: noop,
        getFactorKeys() { return Object.keys(factorSpecs); },
        markBuyFire: noop, clearBuyFire: noop, setBuyState: noop, markBoughtByPointType: noop,
        markEntryActivity: noop, clearBuyState: noop, markLastExitKind: noop, markLastExitWeakZhuang: noop,
        markEntryWeakZhuang: noop, markRebought: noop, revertEntryAnchors() { return true; },
        getEntryPremise() { return null; }, setEntryPremise() { return false; },
        markEntryPremiseChecking() { return false; }, releaseEntryPremiseChecking: noop,
        confirmEntryPremise() { return false; }, markEntryPremiseFailed() { return false; },
        getPostFillWashStats() { return null; }, getPostFillRtWaveStats() { return null; }, getPostFillBuyStats() { return null; },
        getFirstBlockBuyerExit() { return null; }, getSlamNoCoverExit() { return null; },
        getBurstCooldownView() { return null; }, armBurstCooldown: noop, clearBurstCooldown: noop,
        setFreshWalletProfiles: noop,
    };
    return fa;
}

// ───────────────────────── harness ─────────────────────────

const env = createDeterministicEnv();
env.install();

const dbManagerModule = require(path.join(ROOT, 'src/services/dbManager.js'));
const { dbManager } = dbManagerModule;
const { ExperimentFactory } = require(path.join(ROOT, 'src/trading-engine/factories/ExperimentFactory.js'));
ExperimentFactory.getInstance = () => ({
    load: async () => ({ id: 'src-1', config: {} }),
    updateConfig: async () => ({ success: true }),
});
const { BacktestEngine } = require(path.join(ROOT, 'src/trading-engine/implementations/BacktestEngine.js'));
const SPTR = require(path.join(ROOT, 'src/market-analysis/sell-point-type-router.js'));

function silentLogger() {
    const dbg = (...a) => { if (process.env.ROWS_DEBUG) console.error('[JSLOG]', ...a.map((x) => typeof x === 'string' ? x : JSON.stringify(x))); };
    return { info: dbg, warn: dbg, error: dbg, debug: dbg, log: dbg, setExperimentId: () => {} };
}

async function runScenario(sc, env) {
    env.reset();
    const fakeDb = createFakeDb();
    dbManager.isInitialized = true;
    dbManager.client = fakeDb.client;
    dbManager.getClient = () => fakeDb.client;
    const logger = silentLogger();
    const engine = new BacktestEngine();
    engine.logger = logger;
    engine._logger = logger;
    engine._experimentId = sc.experimentId;
    const experimentConfig = {
        blockchain: 'bsc',
        platform: 'fourmeme',
        tradeAmount: sc.tradeAmount ?? 0.1,
        positionManagement: sc.positionManagement || {},
        stopLoss: sc.stopLoss || {},
        backtest: {
            sourceExperimentId: 'src-1',
            initialBalance: sc.initialBalance ?? 100,
            cacheEnabled: false,
            tickBuildSkip: true,
            dustTickGate: false,
            blockClock: false,
            writeBufferEnabled: sc.writeBufferEnabled !== false,
            ...(sc.backtest || {}),
        },
        fourmemeWs: {
            signalDebounceMs: sc.signalDebounceMs ?? 200,
            signalDebounceMaxWaitMs: sc.signalDebounceMaxWaitMs ?? 1000,
            buySignalCooldownMs: sc.buySignalCooldownMs ?? 3000,
            buySignalMaxPerToken: sc.buySignalMaxPerToken ?? 5,
            ...(sc.fourmemeWs || {}),
        },
        ...(sc.pointTypes ? { pointTypes: sc.pointTypes } : {}),
        ...(sc.sellPointTypes ? { sellPointTypes: sc.sellPointTypes } : {}),
    };
    engine._experiment = { id: sc.experimentId, config: experimentConfig };
    engine.dataService = {
        saveToken: async () => true,
        updateTokenStatus: async () => true,
    };
    engine._strategyDefinition = {
        buyLegs: sc.strategiesConfig.buyStrategies,
        sellLegs: sc.strategiesConfig.sellStrategies,
        modules: sc.modules || {},
    };
    engine._strategyResolved = {
        id: 'fixture-pack', name: 'fixture-pack', version: 1,
        resolvedAt: FROZEN_NOW_ISO, modules: sc.modules || {},
        legs: { buyLegs: sc.strategiesConfig.buyStrategies, sellLegs: sc.strategiesConfig.sellStrategies },
    };
    engine._sellPointTypeActiveById = SPTR.effectiveSellPointTypeActive(null);
    engine._sellPointTypePolicyById = sc.sellPointTypes && sc.sellPointTypes.policy
        ? SPTR.resolveSellPointTypePolicyOverride(sc.sellPointTypes.policy) : null;
    engine._pointTypeActiveById = null;
    engine._pointTypeDisabledLegs = [];
    engine._pointTypeCardQuota = null;
    engine._premiseEnabled = false;
    engine._premiseByType = null;
    engine._premiseEval = null;
    engine._premiseLegIds = new Set();
    engine._premiseLegTypeByLegId = new Map();
    engine._premiseConfirmLegIds = new Map();
    engine._premiseFailExitActive = false;
    const metaMap = new Map(Object.entries(cloneDb(sc.tokenMeta)));
    engine._loadTokenMetadata = async function () { this._tokenMeta = metaMap; };
    engine._runLoadPipeline = async function () {
        this._ticks = sc.ticks.map((t) => cloneDb(t));
        this._tokenTickIndex = new Map();
        for (const t of this._ticks) {
            const arr = this._tokenTickIndex.get(t.token_address) || [];
            arr.push(t);
            this._tokenTickIndex.set(t.token_address, arr);
        }
        if (sc.graduationEvents) this._graduationEvents = cloneDb(sc.graduationEvents);
    };
    await engine._initializeComponents();
    await engine._initializeDataSources();
    engine._factorAggregator = makeFa(sc.factors);
    engine._seenTokens = new Set();
    engine._ticks = sc.ticks.map((t) => cloneDb(t));
    engine._tokenMeta = metaMap;
    engine._tokenTickIndex = new Map();
    for (const t of engine._ticks) {
        const arr = engine._tokenTickIndex.get(t.token_address) || [];
        arr.push(t);
        engine._tokenTickIndex.set(t.token_address, arr);
    }
    if (sc.graduationEvents) engine._graduationEvents = cloneDb(sc.graduationEvents);
    const baseUpdateStatus = engine._updateExperimentStatus;
    engine._updateExperimentStatus = async function (status) {
        env.setStatusCtx({ status, dateCalls: 0 });
        try {
            return await baseUpdateStatus.call(this, status);
        } finally {
            env.setStatusCtx(null);
        }
    };
    await engine.start();
    const flattenInserts = (table) => fakeDb.writes
        .filter((w) => w.table === table && w.op === 'insert')
        .flatMap((w) => w.rows)
        .map(cloneDb);
    const signals = flattenInserts('strategy_signals');
    const signalUpdates = fakeDb.writes
        .filter((w) => w.table === 'strategy_signals' && w.op === 'update')
        .map((w) => ({
            id: (w.filters.find(([op, c]) => op === 'eq' && c === 'id') || [])[2],
            payload: cloneDb(w.payload),
        }))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const trades = flattenInserts('trades');
    const snapshots = flattenInserts('portfolio_snapshots');
    const tokenRows = flattenInserts('experiment_tokens');
    const tokenStatusUpdates = fakeDb.writes
        .filter((w) => w.table === 'experiment_tokens' && w.op === 'update')
        .map((w) => ({
            experimentId: (w.filters.find(([op, c]) => op === 'eq' && c === 'experiment_id') || [])[2],
            tokenAddress: (w.filters.find(([op, c]) => op === 'eq' && c === 'token_address') || [])[2],
            status: w.payload.status,
            updatedAt: w.payload.updated_at,
        }));
    const experimentsWrites = fakeDb.writes
        .filter((w) => w.table === 'experiments' && w.op === 'update')
        .map((w) => cloneDb(w.payload));
    const statsWrite = experimentsWrites.find((p) => p && p.stats);
    const experimentStats = statsWrite ? cloneDb(statsWrite.stats) : null;
    const expected = {
        signals,
        signalUpdates,
        trades,
        snapshots,
        tokenRows,
        tokenStatusUpdates,
        experimentsWrites,
        experimentStats,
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
        outcomeCompleted: true,
    };
    return {
        clockScript: env.buildClockScript(),
        idScript: env.buildIdScript(),
        expected,
    };
}

// ───────────────────────── scenarios ─────────────────────────

const ADDR = '0x' + 'a'.repeat(40);
const ADDR_B = '0x' + 'b'.repeat(40);

function metaFor(symbol, createdAtSec = 1700000000) {
    return {
        symbol,
        name: `Name ${symbol}`,
        platform: 'fourmeme',
        createdAtSec,
        totalSupply: 1000000,
        creator: '0xcreator',
        graduationThresholdBnb: 15,
        createTxHash: `0xcreate${symbol}`,
        launchPriceBnb: 0.0029,
    };
}

let tickSeq = 0;
function mkTick(token, ts, price, extra = {}) {
    tickSeq++;
    return Object.assign({
        id: tickSeq,
        token_address: token,
        trade_type: 'buy',
        trader_address: '0xtrader',
        sender_address: '0xsender',
        price_bnb: price,
        price_usd: price * 600,
        bnb_amount: 0.1,
        token_amount: 100,
        block_number: tickSeq,
        block_time: new Date(ts).toISOString(),
        tx_hash: `0xtx${String(tickSeq).padStart(4, '0')}`,
        log_index: 0,
        price_outlier: false,
        platform: 'fourmeme',
        quote_token: null,
        timestamp: ts,
    }, extra);
}

function baseFactors(extra = {}) {
    return Object.assign({
        currentPrice: 0.5,
        currentPriceBnb: 0.5,
        tradeCount: 1,
        tokenAgeSec: 30,
        profitPercent: 0,
        realHoldDuration: 0,
    }, extra);
}

function fixLegs(buyLegs, sellLegs) {
    return {
        buyStrategies: buyLegs.map((l, i) => Object.assign({ id: `buy_${i + 1}`, action: 'buy', priority: i + 1 }, l)),
        sellStrategies: sellLegs.map((l, i) => Object.assign({ id: `sell_${i + 1}`, action: 'sell', priority: i + 1 }, l)),
    };
}

function baseScenario(id, desc) {
    return {
        fixtureId: id,
        description: desc,
        experimentId: id.replace(/[^a-z0-9-]/g, '-'),
        initialBalance: 100,
        tradeAmount: 0.1,
        tokenMeta: { [ADDR]: metaFor('TST') },
        factors: { [ADDR]: baseFactors() },
        strategiesConfig: fixLegs(
            [{ name: 'BuyA', condition: 'currentPrice > 0' }],
            [{ name: 'SellA', condition: 'profitPercent > 100', bypassDebounce: true }],
        ),
    };
}

function buildScenarios() {
    const list = [];

    // T5-1: pure-condition buy -> end-of-replay force sell (full row set).
    {
        const sc = baseScenario('bt-t5-row-buy-force-sell-001', 'T5 row-exact: buy trigger -> executed buy trade -> end-of-replay force sell (signals/trades/token/snapshot/experiments/stats).');
        sc.ticks = [mkTick(ADDR, T0, 0.5)];
        list.push(sc);
    }

    // T5-2: buy signal saved but execution fails (balance < tradeAmount -> amount 0).
    {
        const sc = baseScenario('bt-t5-row-buy-fail-insufficient-balance-001', 'T5 row-exact: buy signal saved, balance 0.05 < tradeAmount 0.1 -> _calculateBuyAmount=0 -> execution failed update, no trades; stats 0 keys.');
        sc.initialBalance = 0.05;
        sc.ticks = [mkTick(ADDR, T0, 0.5)];
        list.push(sc);
    }

    // T5-3: buy debounce burst (ticks T0/T0+100/T0+500 -> fire at T0+300).
    {
        const sc = baseScenario('bt-t5-row-buy-debounce-fire-001', 'T5 row-exact: buy debounce burst lastTouch+200ms fireTs drives signal/trade created_at and force sell at last tick.');
        sc.ticks = [mkTick(ADDR, T0, 0.5), mkTick(ADDR, T0 + 100, 0.5), mkTick(ADDR, T0 + 500, 0.5)];
        list.push(sc);
    }

    // T6-1: buy then immediate bypass sell.
    {
        const sc = baseScenario('bt-t6-row-sell-bypass-001', 'T6 row-exact: buy then bypass immediate sell (sellDebounce bypass metadata, sell trade, token sold status).');
        sc.ticks = [mkTick(ADDR, T0, 0.5), mkTick(ADDR, T0 + 500, 0.5)];
        sc.strategiesConfig = fixLegs(
            [{ name: 'BuyA', condition: 'currentPrice > 0' }],
            [{ name: 'SellBypass', condition: 'currentPrice > 0', bypassDebounce: true }],
        );
        list.push(sc);
    }

    // T6-2: sell confirmation window (1000ms freeze, minTicks 0).
    {
        const sc = baseScenario('bt-t6-row-sell-window-001', 'T6 row-exact: sell confirmation window {debounceMs:1000,minTicks:0,maxWaitMs:5000} fires on next tick advance (T0+1600) with sellDebounce window trace.');
        sc.ticks = [mkTick(ADDR, T0, 0.5), mkTick(ADDR, T0 + 500, 0.5), mkTick(ADDR, T0 + 1600, 0.5)];
        sc.strategiesConfig = fixLegs(
            [{ name: 'BuyA', condition: 'currentPrice > 0' }],
            [{ name: 'SellWindow', condition: 'currentPrice > 0', sellDebounce: { debounceMs: 1000, minTicks: 0, maxWaitMs: 5000 } }],
        );
        list.push(sc);
    }

    // T6-3: engine-level price stop loss hard exit.
    {
        const sc = baseScenario('bt-t6-row-stop-loss-001', 'T6 row-exact: engine-level stopLoss.priceStopPercent=-30 hard exit (reason/strategyId metadata, no sellDebounce trace).');
        sc.ticks = [mkTick(ADDR, T0, 0.5), mkTick(ADDR, T0 + 500, 0.5)];
        sc.stopLoss = { priceStopPercent: -30 };
        sc.factors = { [ADDR]: baseFactors({ profitPercent: -50 }) };
        sc.strategiesConfig = fixLegs(
            [{ name: 'BuyA', condition: 'currentPrice > 0' }],
            [{ name: 'SellNever', condition: 'profitPercent > 100', bypassDebounce: true }],
        );
        list.push(sc);
    }

    // T6-4: sell gate layer metadata (sellPointType + sellGateLayer) on bypass sell.
    {
        const sc = baseScenario('bt-t6-row-sell-gate-layer-001', 'T6 row-exact: factorSellFilter enabled -> sell signal metadata sellPointType/sellGateLayer + sellDebounce bypass.');
        sc.ticks = [mkTick(ADDR, T0, 0.5), mkTick(ADDR, T0 + 500, 0.5)];
        sc.factors = {
            [ADDR]: baseFactors({
                currentVsLaunchPct: 5,
                peakProfitPct: 0,
                chg5Pct: 0,
                actTotalBnb30s: 0,
                marketCap: 5,
            }),
        };
        sc.fourmemeWs = { factorSellFilter: { enabled: true } };
        sc.strategiesConfig = fixLegs(
            [{ name: 'BuyA', condition: 'currentPrice > 0' }],
            [{ name: 'SellA', condition: 'currentPrice > 0', bypassDebounce: true }],
        );
        list.push(sc);
    }

    // T7-1: cards sizing + cooldown partial then full close. Covers
    // cardTrade/sellPercentage/cooldown/multi-leg partial sell; its only
    // snapshot is at T0 (pre-trade total_value=100) so fees are not visible
    // here (fee impact is covered by T7-2's second snapshot), and the round
    // ledger/completedPairs is in-memory only (no DB row in any fixture).
    {
        const sc = baseScenario('bt-t7-row-fee-cards-partial-sell-001', 'T7 row-exact: cards 4 buy (perCardBNB 0.05), sell cards=2 cooldownSec=10 partial then full close (cardTrade metadata, fees, stats).');
        sc.positionManagement = { perCardBNB: 0.05 };
        sc.ticks = [mkTick(ADDR, T0, 0.5), mkTick(ADDR, T0 + 500, 0.5), mkTick(ADDR, T0 + 2500, 0.5), mkTick(ADDR, T0 + 12000, 0.5)];
        sc.strategiesConfig = fixLegs(
            [{ name: 'BuyCards', condition: 'currentPrice > 0', cards: 4 }],
            [{ name: 'SellTwoCards', condition: 'currentPrice > 0', bypassDebounce: true, cards: 2, cooldownSec: 10 }],
        );
        list.push(sc);
    }

    // T7-2: multi-token stats (winner + loser), two 30s snapshots, 9-key stats.
    {
        const sc = baseScenario('bt-t7-row-stats-multi-token-001', 'T7 row-exact: two tokens (profit +100% / loss -50%), two 30s snapshot buckets, 9-key experiment stats + calculatedAt.');
        sc.tokenMeta = { [ADDR]: metaFor('WIN'), [ADDR_B]: metaFor('LOSE') };
        sc.ticks = [
            mkTick(ADDR, T0, 0.5),
            mkTick(ADDR, T0 + 500, 1.0),
            mkTick(ADDR_B, T0 + 1000, 0.5, { token_address: ADDR_B }),
            mkTick(ADDR_B, T0 + 1500, 0.25, { token_address: ADDR_B }),
            mkTick(ADDR, T0 + 31000, 0.0),
        ];
        sc.factors = {
            [ADDR]: {
                timeline: [
                    { fromMs: T0, factors: baseFactors({ currentPrice: 0.5, profitPercent: 0 }) },
                    { fromMs: T0 + 500, factors: baseFactors({ currentPrice: 1.0, profitPercent: 100 }) },
                    { fromMs: T0 + 31000, factors: baseFactors({ currentPrice: 0, profitPercent: -100 }) },
                ],
            },
            [ADDR_B]: {
                timeline: [
                    { fromMs: T0, factors: baseFactors({ currentPrice: 0.5, profitPercent: 0 }) },
                    { fromMs: T0 + 1500, factors: baseFactors({ currentPrice: 0.25, profitPercent: -50 }) },
                ],
            },
        };
        sc.strategiesConfig = fixLegs(
            [{ name: 'BuyAny', condition: 'currentPrice > 0' }],
            [{ name: 'SellWinOrLose', condition: 'profitPercent > 50 OR profitPercent < -20', bypassDebounce: true }],
        );
        list.push(sc);
    }

    return list;
}

// ───────────────────────── docs / generation / IO ─────────────────────────

function baseDoc(sc, run) {
    const input = {
        kind: 'row_scenario',
        experimentId: sc.experimentId,
        initialBalance: sc.initialBalance,
        tradeAmount: sc.tradeAmount,
        positionManagement: sc.positionManagement || {},
        stopLoss: sc.stopLoss || {},
        backtest: {
            writeBufferEnabled: sc.writeBufferEnabled !== false,
            blockClock: false,
            tickBuildSkip: true,
            dustTickGate: false,
            ...(sc.backtest || {}),
        },
        fourmemeWs: {
            signalDebounceMs: sc.signalDebounceMs ?? 200,
            signalDebounceMaxWaitMs: sc.signalDebounceMaxWaitMs ?? 1000,
            buySignalCooldownMs: sc.buySignalCooldownMs ?? 3000,
            buySignalMaxPerToken: sc.buySignalMaxPerToken ?? 5,
            ...(sc.fourmemeWs || {}),
        },
        strategiesConfig: sc.strategiesConfig,
        modules: sc.modules || {},
        ticks: sc.ticks,
        tokenMeta: sc.tokenMeta,
        factors: sc.factors,
        graduationEvents: sc.graduationEvents || [],
        sellPointTypeActiveById: SPTR.effectiveSellPointTypeActive(null),
        sellPointTypePolicyById: sc.sellPointTypes && sc.sellPointTypes.policy
            ? SPTR.resolveSellPointTypePolicyOverride(sc.sellPointTypes.policy) : null,
        ...(sc.pointTypes ? { pointTypes: sc.pointTypes } : {}),
        ...(sc.sellPointTypes ? { sellPointTypes: sc.sellPointTypes } : {}),
    };
    return {
        fixtureId: sc.fixtureId,
        slice: 'M2-T5T7-rows',
        baselineCommit: BASELINE_COMMIT,
        locale: 'C.UTF-8',
        tz: 'UTC',
        versions: { ...VERSIONS },
        coverage: { pointTypes: {}, sellPointTypes: {}, gateArms: {}, factorKeys: {} },
        clockScript: run.clockScript,
        idScript: run.idScript,
        input,
        expected: {
            ...run.expected,
            notes: sc.description + ' JS oracle = real BacktestEngine.start()/_runMainLoop with real PortfolioManager/TokenPool/StrategyEngine/BacktestWriteBuffer/ExperimentStatsService; DB client stubbed in-memory; FA factor map injected from input.factors (fire-frame input, same seam as Rust LoopFa fixtures). clockScript/idScript recorded from real JS call sites (frozen clock 2026-12-24T08:37:40.316Z; deterministic uuid/random); Rust test replays via ScriptedClock/ScriptedIdGenerator. signalUpdates sorted by id for stable comparison.',
        },
        expectMode: 'exact',
    };
}

async function main() {
    const scenarios = buildScenarios();
    const scenarioIds = scenarios.map((sc) => sc.fixtureId);
    const unmatched = [];
    const ambiguous = [];
    const selectedIds = new Set();
    for (const t of ONLY_TOKENS) {
        if (scenarioIds.includes(t)) { selectedIds.add(t); continue; }
        const prefixMatches = scenarioIds.filter((id) => id.startsWith(t));
        if (prefixMatches.length === 0) unmatched.push(t);
        else if (prefixMatches.length > 1) ambiguous.push({ token: t, matches: prefixMatches });
        else selectedIds.add(prefixMatches[0]);
    }
    if (unmatched.length) {
        console.error(`[record-backtest-rows] --only no match: ${unmatched.join(', ')}`);
        process.exit(1);
    }
    if (ambiguous.length) {
        for (const { token, matches } of ambiguous) {
            console.error(`[record-backtest-rows] --only ambiguous prefix "${token}": matches ${matches.join(', ')}`);
        }
        process.exit(1);
    }
    const selectedScenarios = HAS_ONLY
        ? scenarios.filter((sc) => selectedIds.has(sc.fixtureId))
        : scenarios;
    const docs = [];
    try {
        for (const sc of selectedScenarios) {
            const run = await runScenario(sc, env);
            docs.push(baseDoc(sc, run));
        }
    } finally {
        env.uninstall();
    }
    const entries = docs.map((doc) => {
        const text = jsonText(doc);
        const bytes = Buffer.from(text, 'utf8');
        return {
            doc,
            text,
            bytes,
            meta: {
                id: doc.fixtureId,
                file: `${doc.fixtureId}.json`,
                sha256: sha256(bytes),
                slice: doc.slice,
                expectMode: doc.expectMode,
                coverage: doc.coverage,
            },
        };
    }).sort((a, b) => (a.meta.id < b.meta.id ? -1 : a.meta.id > b.meta.id ? 1 : 0));

    const indexPath = path.join(ARGS.out, 'index.json');
    const parentPath = path.join(ROOT, 'rust/fixtures/backtest/fixture-index.json');
    const isDefaultOut = ARGS.out === DEFAULT_OUT;

    function buildIndexFixtures(selectedEntries, existingIndex) {
        if (existingIndex) {
            const merged = new Map();
            for (const e of selectedEntries) merged.set(e.meta.id, e.meta);
            for (const prev of existingIndex.fixtures || []) {
                if (prev && prev.id && !merged.has(prev.id)) merged.set(prev.id, prev);
            }
            return [...merged.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        }
        return selectedEntries.map((e) => e.meta);
    }
    function buildIndexDoc(selectedEntries, existingIndex) {
        const fixtures = buildIndexFixtures(selectedEntries, existingIndex);
        const index = {
            schemaVersion: 1,
            generatedBy: GENERATED_BY,
            slice: 'M2-T5T7-rows',
            baselineCommit: BASELINE_COMMIT,
            locale: 'C.UTF-8',
            tz: 'UTC',
            versions: { ...VERSIONS },
            fixtures,
        };
        return { fixtures, text: jsonText(index) };
    }
    function readParent() {
        return JSON.parse(fs.readFileSync(parentPath, 'utf8'));
    }
    function parentMetaEntry(e) {
        return {
            id: e.id,
            file: `M2-T5T7-rows/${e.file}`,
            sha256: e.sha256,
            slice: 'M2-T5T7-rows',
            expectMode: e.expectMode,
            coverage: e.coverage,
            status: 'pending-pm-registration',
        };
    }
    function buildFullParentText(fixtures, parentDoc) {
        const parent = parentDoc || readParent();
        const ids = new Set(fixtures.map((e) => e.id));
        parent.fixtures = (parent.fixtures || []).filter(
            (e) => e.slice !== 'M2-T5T7-rows' && e.id !== 'M2-T5T7-rows' && !ids.has(e.id),
        );
        for (const e of fixtures) parent.fixtures.push(parentMetaEntry(e));
        return jsonText(parent);
    }
    // --only parent sync: update selected entries in place (no reordering, no
    // touching other slices); insert missing entries at their canonical id
    // position inside the M2-T5T7-rows block so full --check stays consistent.
    function buildOnlyParentText(selectedMetas, parentDoc) {
        const parent = parentDoc || readParent();
        const fixtures = parent.fixtures || (parent.fixtures = []);
        for (const e of selectedMetas) {
            const existing = fixtures.find((x) => x && x.id === e.id);
            if (existing) {
                existing.id = e.id;
                existing.file = `M2-T5T7-rows/${e.file}`;
                existing.sha256 = e.sha256;
                existing.slice = e.slice;
                existing.expectMode = e.expectMode;
                existing.coverage = e.coverage;
                if (existing.status === undefined) existing.status = 'pending-pm-registration';
            } else {
                const entry = parentMetaEntry(e);
                const m2Indices = [];
                for (let i = 0; i < fixtures.length; i++) {
                    if (fixtures[i] && fixtures[i].slice === 'M2-T5T7-rows') m2Indices.push(i);
                }
                let insertAt;
                if (!m2Indices.length) insertAt = fixtures.length;
                else {
                    let lastLess = -1;
                    let firstGreater = -1;
                    for (const i of m2Indices) {
                        if (fixtures[i].id < e.id) lastLess = i;
                        else if (firstGreater < 0) firstGreater = i;
                    }
                    insertAt = lastLess >= 0
                        ? lastLess + 1
                        : (firstGreater >= 0 ? firstGreater : m2Indices[m2Indices.length - 1] + 1);
                }
                fixtures.splice(insertAt, 0, entry);
            }
        }
        return jsonText(parent);
    }
    function parentEntryErrors() {
        const errs = [];
        if (!fs.existsSync(parentPath)) return ['missing parent fixture-index.json'];
        let parent;
        try { parent = readParent(); } catch (err) { return [`invalid parent fixture-index.json: ${err.message}`]; }
        if (!parent || typeof parent !== 'object' || !Array.isArray(parent.fixtures)) {
            return ['invalid parent fixture-index.json: fixtures must be an array'];
        }
        const pfx = parent.fixtures;
        for (const e of entries.map((x) => x.meta)) {
            const matches = pfx.filter((x) => x && x.id === e.id);
            if (!matches.length) { errs.push(`parent fixture-index.json missing entry ${e.id}`); continue; }
            if (matches.length > 1) errs.push(`parent fixture-index.json duplicate entry ${e.id}`);
            const pe = matches[0];
            const expectedFile = `M2-T5T7-rows/${e.file}`;
            if (pe.file !== expectedFile) errs.push(`parent entry drift ${e.id}: file expected ${expectedFile} actual ${pe.file}`);
            if (pe.sha256 !== e.sha256) errs.push(`parent entry drift ${e.id}: sha256 expected ${e.sha256} actual ${pe.sha256}`);
            if (pe.slice !== e.slice) errs.push(`parent entry drift ${e.id}: slice expected ${e.slice} actual ${pe.slice}`);
            if (pe.expectMode !== e.expectMode) errs.push(`parent entry drift ${e.id}: expectMode expected ${e.expectMode} actual ${pe.expectMode}`);
            if (JSON.stringify(pe.coverage) !== JSON.stringify(e.coverage)) errs.push(`parent entry drift ${e.id}: coverage mismatch`);
        }
        return errs;
    }
    if (ARGS.check) {
        const errs = [];
        if (HAS_ONLY) {
            const idxP = indexPath;
            let diskIndex = null;
            if (!fs.existsSync(idxP)) errs.push('missing index.json');
            else {
                try { diskIndex = JSON.parse(fs.readFileSync(idxP, 'utf8')); }
                catch (err) { errs.push(`invalid index.json: ${err.message}`); }
                if (diskIndex !== null && (!diskIndex || typeof diskIndex !== 'object' || !Array.isArray(diskIndex.fixtures))) {
                    errs.push('invalid index.json: fixtures must be an array');
                    diskIndex = null;
                }
            }
            const diskById = diskIndex ? new Map(diskIndex.fixtures.filter(Boolean).map((e) => [e.id, e])) : null;
            for (const e of entries) {
                const m = e.meta;
                const p = path.join(ARGS.out, m.file);
                let diskSha = null;
                if (!fs.existsSync(p)) {
                    errs.push(`missing ${m.file}`);
                } else {
                    const diskBytes = fs.readFileSync(p);
                    diskSha = sha256(diskBytes);
                    if (diskBytes.toString('utf8') !== e.text) errs.push(`drift ${m.file}`);
                }
                if (!diskById) continue;
                const dupMatches = diskIndex.fixtures.filter((x) => x && x.id === m.id);
                if (dupMatches.length > 1) errs.push(`index.json duplicate entry ${m.id}`);
                const ie = diskById.get(m.id);
                if (!ie) { errs.push(`index.json missing entry ${m.id}`); continue; }
                if (ie.file !== m.file) errs.push(`index entry drift ${m.id}: file expected ${m.file} actual ${ie.file}`);
                if (ie.sha256 !== m.sha256) errs.push(`index entry drift ${m.id}: sha256 expected ${m.sha256} actual ${ie.sha256}`);
                if (ie.slice !== m.slice) errs.push(`index entry drift ${m.id}: slice expected ${m.slice} actual ${ie.slice}`);
                if (ie.expectMode !== m.expectMode) errs.push(`index entry drift ${m.id}: expectMode expected ${m.expectMode} actual ${ie.expectMode}`);
                if (JSON.stringify(ie.coverage) !== JSON.stringify(m.coverage)) errs.push(`index entry drift ${m.id}: coverage mismatch`);
                if (diskSha !== null && ie.sha256 !== diskSha) {
                    errs.push(`index entry sha256 mismatch disk ${m.id}: index ${ie.sha256} disk ${diskSha}`);
                }
            }
            if (isDefaultOut) errs.push(...parentEntryErrors());
            if (errs.length) { console.error('[record-backtest-rows] --check FAILED:\n' + errs.map((x) => '  - ' + x).join('\n')); process.exit(1); }
            const total = diskIndex && Array.isArray(diskIndex.fixtures)
                ? diskIndex.fixtures.filter(Boolean).length : entries.length;
            const ids = entries.map((e) => e.meta.id);
            console.log(`[record-backtest-rows] --check OK: selected ${entries.length}/${total} fixtures (${ids.join(', ')}), index entries byte-identical${isDefaultOut ? ', parent fixture-index.json entries consistent' : ''}`);
            return;
        }
        for (const e of entries) {
            const p = path.join(ARGS.out, e.meta.file);
            if (!fs.existsSync(p)) { errs.push(`missing ${e.meta.file}`); continue; }
            if (fs.readFileSync(p, 'utf8') !== e.text) errs.push(`drift ${e.meta.file}`);
        }
        const idxP = indexPath;
        const fullIndexDoc = buildIndexDoc(entries, null);
        if (!fs.existsSync(idxP) || fs.readFileSync(idxP, 'utf8') !== fullIndexDoc.text) errs.push('index.json drift');
        if (fs.existsSync(ARGS.out)) {
            const indexed = new Set(entries.map((e) => e.meta.file));
            for (const f of fs.readdirSync(ARGS.out).filter((x) => x.endsWith('.json'))) {
                if (f === 'index.json') continue;
                if (!indexed.has(f)) errs.push(`unindexed fixture file: ${f}`);
            }
        }
        if (isDefaultOut) {
            if (!fs.existsSync(parentPath)) errs.push('missing parent fixture-index.json');
            else {
                let parentText = null;
                try { parentText = fs.readFileSync(parentPath, 'utf8'); }
                catch (err) { errs.push(`invalid parent fixture-index.json: ${err.message}`); }
                if (parentText !== null) {
                    let parent = null;
                    try { parent = JSON.parse(parentText); }
                    catch (err) { errs.push(`invalid parent fixture-index.json: ${err.message}`); }
                    if (parent !== null) {
                        if (!parent || typeof parent !== 'object' || !Array.isArray(parent.fixtures)) {
                            errs.push('invalid parent fixture-index.json: fixtures must be an array');
                        } else if (parentText !== buildFullParentText(fullIndexDoc.fixtures, parent)) {
                            errs.push('parent fixture-index.json drift');
                        }
                    }
                }
            }
        }
        if (errs.length) { console.error('[record-backtest-rows] --check FAILED:\n' + errs.map((x) => '  - ' + x).join('\n')); process.exit(1); }
        console.log(`[record-backtest-rows] --check OK: ${entries.length} fixtures, index byte-identical`);
        return;
    }
    const fail = (msg) => { console.error(`[record-backtest-rows] ${msg}`); process.exit(1); };
    let existingIndex = null;
    if (HAS_ONLY) {
        if (fs.existsSync(indexPath)) {
            try { existingIndex = JSON.parse(fs.readFileSync(indexPath, 'utf8')); }
            catch (err) { fail(`invalid index.json: ${err.message}`); }
            if (!existingIndex || typeof existingIndex !== 'object' || !Array.isArray(existingIndex.fixtures)) {
                fail('invalid index.json: fixtures must be an array');
            }
            for (const e of entries) {
                const matches = existingIndex.fixtures.filter((x) => x && x.id === e.meta.id);
                if (matches.length > 1) fail(`index.json duplicate entry ${e.meta.id}`);
            }
        } else if (fs.existsSync(ARGS.out)) {
            const otherFixtures = fs.readdirSync(ARGS.out).filter((f) => f.endsWith('.json') && f !== 'index.json');
            if (otherFixtures.length) {
                fail(`missing index.json but ${otherFixtures.length} fixture file(s) exist in ${ARGS.out} (refusing to write partial index)`);
            }
        }
    }
    const indexDoc = buildIndexDoc(entries, existingIndex);
    let parentTextToWrite = null;
    if (isDefaultOut) {
        if (!fs.existsSync(parentPath)) fail('missing parent fixture-index.json');
        let parent;
        try { parent = JSON.parse(fs.readFileSync(parentPath, 'utf8')); }
        catch (err) { fail(`invalid parent fixture-index.json: ${err.message}`); }
        if (!parent || typeof parent !== 'object' || !Array.isArray(parent.fixtures)) {
            fail('invalid parent fixture-index.json: fixtures must be an array');
        }
        if (HAS_ONLY) {
            for (const e of entries) {
                const matches = parent.fixtures.filter((x) => x && x.id === e.meta.id);
                if (matches.length > 1) fail(`parent fixture-index.json duplicate entry ${e.meta.id}`);
            }
            parentTextToWrite = buildOnlyParentText(entries.map((x) => x.meta), parent);
        } else {
            parentTextToWrite = buildFullParentText(indexDoc.fixtures, parent);
        }
    }
    fs.mkdirSync(ARGS.out, { recursive: true });
    for (const e of entries) fs.writeFileSync(path.join(ARGS.out, e.meta.file), e.text, 'utf8');
    fs.writeFileSync(indexPath, indexDoc.text, 'utf8');
    if (isDefaultOut) fs.writeFileSync(parentPath, parentTextToWrite, 'utf8');
    console.log(`[record-backtest-rows] wrote ${entries.length} fixture${entries.length === 1 ? '' : 's'} + index (${indexDoc.fixtures.length} indexed) → ${path.relative(ROOT, ARGS.out)}/${isDefaultOut ? ' (+ parent fixture-index.json)' : ''}`);
}

main().catch((e) => {
    console.error(e && e.stack || e);
    process.exit(1);
});
