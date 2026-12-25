#!/usr/bin/env node
// Zero-DB / zero-network unit test:
//   scripts/rust-parity/plan-m2-multiwindow-parity.cjs
//   scripts/rust-parity/summarize-m2-multiwindow-parity.cjs
// Covers: manifest validation, same-window/same-pack/same-mode pair checks, clone/set-window
// command generation via existing tools, case-target commit refusal, volatile/semantic diff
// attribution, completeness parsing, milestone parity, precomputed-compare support, manifest
// discovery, CLI smoke, and tamper reverse-proofs.
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const PARITY_DIR = path.join(__dirname, '..', 'scripts', 'rust-parity');
const planMod = require(path.join(PARITY_DIR, 'plan-m2-multiwindow-parity.cjs'));
const sumMod = require(path.join(PARITY_DIR, 'summarize-m2-multiwindow-parity.cjs'));

process.exitCode = 1;

function clone(v) { return JSON.parse(JSON.stringify(v)); }
function mkTmp(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
function rm(p) { try { fs.rmSync(p, { recursive: true, force: true }); } catch (_) {} }

const U = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function baseManifest() {
    return {
        schemaVersion: 1,
        defaults: {
            tradingMode: 'backtest',
            platform: 'both',
            strategyId: U(900),
            strategyPack: 'trading-standard-v1',
            cloneTool: 'scripts/clone-experiment.cjs',
            setWindowTool: 'scripts/tmp-mm-set-window.cjs',
            defaultBaseExperimentId: U(1),
            defaultBaseWindow: { start: '2026-12-23T00:00:00Z', end: '2026-12-24T04:40:00Z' },
        },
        targets: [
            {
                id: 'wtest',
                title: 'test window',
                kind: 'window',
                window: { start: '2026-12-05T03:19:14Z', end: '2026-12-07T00:00:00Z' },
                baseExperimentId: U(1),
                cacheScope: 'win-test',
            },
        ],
    };
}

function mkRow(id, name, overrides = {}) {
    const cfg = {
        name,
        description: 'd',
        platform: 'both',
        strategyId: U(900),
        backtest: { startTime: '2026-12-05T03:19:14Z', endTime: '2026-12-07T00:00:00Z', signalGateReal: true, initialBalance: 100 },
        pointTypes: { active: { normal: true, high_hold_retail: true } },
        ...(overrides.config || {}),
    };
    return {
        id,
        experiment_name: name,
        status: overrides.status || 'stopped',
        trading_mode: overrides.trading_mode || 'backtest',
        config: cfg,
    };
}

// ── A. Real manifest + plan structure ───────────────────────────────────────
{
    const { manifest } = planMod.loadManifestFile(planMod.DEFAULT_MANIFEST);
    assert.strictEqual(manifest.defaults.tradingMode, 'backtest');
    assert.strictEqual(manifest.defaults.platform, 'both');
    const byId = Object.fromEntries(manifest.targets.map((t) => [t.id, t]));
    for (const id of ['wp', 'w1', 'w2', 'w3', 'latest-w0', 'latest-w1', 'latest-w2', 'latest-w3', 'latest-w4', 'golden-dog-68', 'golden-dog-big', 'smoke-30m-a', 'smoke-30m-b']) {
        assert.ok(byId[id], `real manifest missing ${id}`);
    }
    assert.deepStrictEqual(byId.w1.window, { start: '2026-12-05T03:19:14Z', end: '2026-12-07T00:00:00Z' });
    assert.strictEqual(byId['golden-dog-68'].kind, 'case');
    assert.strictEqual(byId['golden-dog-68'].caseCollectionId, 'afd3c34f-19d7-431a-a13f-19d94f9aab0c');
    const plan = planMod.buildPlanFromManifest(manifest, { runTag: 'unit', now: new Date('2026-12-25T00:00:00Z') });
    assert.strictEqual(plan.mode, 'dry');
    assert.strictEqual(plan.gate2Complete, false);
    assert.strictEqual(plan.ok, true);
    const pwp = plan.targets.find((t) => t.id === 'wp');
    assert.strictEqual(pwp.needsNewRows, false);
    assert.strictEqual(pwp.pendingSides.length, 0);
    assert.strictEqual(pwp.steps.length, 0);
    assert.ok(pwp.existing.js && pwp.existing.rustWarm && pwp.existing.rustFrozen);
    const pw1 = plan.targets.find((t) => t.id === 'w1');
    assert.strictEqual(pw1.needsNewRows, true);
    assert.strictEqual(pw1.steps.length, 3);
    assert.deepStrictEqual(pw1.steps.map((s) => s.side), ['js', 'rustWarm', 'rustFrozen']);
    for (const step of pw1.steps) {
        assert.ok(step.clone.tool.endsWith('scripts/clone-experiment.cjs'));
        assert.ok(step.clone.command.includes('scripts/clone-experiment.cjs'));
        assert.ok(step.clone.command.includes('--src ' + byId.w1.baseExperimentId));
        assert.ok(step.clone.command.includes('--name m2mw-w1-'));
        assert.ok(!step.clone.argv.includes('--mode'), 'clone must not switch mode');
        assert.strictEqual(step.postClone.length, 1, 'w1 base window differs -> set-window step required');
        assert.ok(step.postClone[0].command.includes('scripts/tmp-mm-set-window.cjs'));
        assert.ok(step.postClone[0].command.includes('2026-12-05T03:19:14Z'));
        assert.ok(step.postClone[0].command.includes('2026-12-07T00:00:00Z'));
    }
    assert.notStrictEqual(pw1.steps[0].name, pw1.steps[2].name, 'JS/Rust names must differ');
    const plw0 = plan.targets.find((t) => t.id === 'latest-w0');
    assert.strictEqual(plw0.steps[0].postClone.length, 0, 'base window already matches latest-w0 (pure hint)');
    const pg = plan.targets.find((t) => t.id === 'golden-dog-68');
    assert.strictEqual(pg.commitSupported, false);
    assert.ok(pg.steps.every((s) => s.commitSupported === false && s.commitBlockedReason));
    // target filter
    const one = planMod.buildPlanFromManifest(manifest, { runTag: 'unit', targetIds: ['wp'] });
    assert.strictEqual(one.targets.length, 1);
    assert.throws(() => planMod.buildPlanFromManifest(manifest, { targetIds: ['nope'] }), /未知 --target/);
    // CLI dry-run (no DB touched -> must not require node_modules)
    const r = spawnSync(process.execPath, [path.join(PARITY_DIR, 'plan-m2-multiwindow-parity.cjs'), '--target', 'wp', '--run-tag', 'unit', '--json'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.ok(!/数据库客户端已初始化/.test(r.stdout + r.stderr), 'dry-run must not connect to DB');
    const parsed = JSON.parse(r.stdout);
    assert.strictEqual(parsed.mode, 'dry');
    assert.strictEqual(parsed.ok, true);
    assert.strictEqual(parsed.gate2Complete, false);
}

// ── B. Manifest tamper / invalid inputs ─────────────────────────────────────
{
    const m = baseManifest();
    m.targets[0].window = { start: '2026-12-07T00:00:00Z', end: '2026-12-05T00:00:00Z' };
    assert.throws(() => planMod.normalizeManifest(m), /window.end 必须晚于 start/);

    const m2 = baseManifest();
    m2.targets.push(clone(m2.targets[0]));
    assert.throws(() => planMod.normalizeManifest(m2), /target.id 重复/);

    const m3 = baseManifest();
    m3.targets[0].existing = { js: U(10), rustFrozen: U(10) };
    assert.throws(() => planMod.normalizeManifest(m3), /必须是不同实验行/);

    const m4 = baseManifest();
    m4.targets[0].existing = { js: U(1) };
    assert.throws(() => planMod.normalizeManifest(m4), /不得等于基底实验 id/);

    const m5 = baseManifest();
    m5.targets[0].existing = { js: U(10) };
    m5.targets.push({
        id: 'wcopy', kind: 'window', window: { start: '2026-12-05T03:19:14Z', end: '2026-12-07T00:00:00Z' },
        baseExperimentId: U(1), existing: { js: U(10) },
    });
    assert.throws(() => planMod.normalizeManifest(m5), /被多个 target 复用/);

    const m6 = baseManifest();
    m6.defaults.tradingMode = 'live';
    assert.throws(() => planMod.normalizeManifest(m6), /必须为 backtest/);

    const m7 = baseManifest();
    m7.targets[0].cloneArgs = ['--mode', 'live'];
    assert.throws(() => planMod.normalizeManifest(m7), /禁止 --mode/);

    const m8 = baseManifest();
    m8.targets[0].caseCollectionId = U(55);
    assert.throws(() => planMod.normalizeManifest(m8), /不得同时带 caseCollectionId/);

    const m9 = baseManifest();
    assert.throws(() => planMod.buildPlanFromManifest(planMod.normalizeManifest(m9), { runTag: 'bad tag!' }), /runTag 非法/);

    const m10 = baseManifest();
    m10.targets[0].kind = 'case';
    m10.targets[0].window = null;
    m10.targets[0].caseCollectionId = null;
    assert.throws(() => planMod.normalizeManifest(m10), /须带合法 caseCollectionId/);
}

// ── C. DB snapshot analysis (pure) ──────────────────────────────────────────
{
    const manifest = planMod.normalizeManifest(baseManifest());
    const ids = {
        base: U(1), js: U(10), rustWarm: U(11), rustFrozen: U(12),
    };
    const target = manifest.targets[0];
    target.existing = { js: { id: ids.js }, rustWarm: { id: ids.rustWarm }, rustFrozen: { id: ids.rustFrozen } };
    manifest.targets[0] = target;
    const basePlan = planMod.buildPlanFromManifest(manifest, { runTag: 'unit' });
    assert.strictEqual(basePlan.targets[0].pendingSides.length, 0);

    const baseRow = mkRow(ids.base, 'base', { status: 'completed' });
    const mkExisting = (id, name) => mkRow(id, name, { status: 'completed' });
    const jsRow = mkExisting(ids.js, 'js-run');
    const warmRow = mkExisting(ids.rustWarm, 'rust-warm');
    const frozenRow = mkExisting(ids.rustFrozen, 'rust-frozen');
    const snapOk = {
        rowsById: { [ids.base]: baseRow, [ids.js]: jsRow, [ids.rustWarm]: warmRow, [ids.rustFrozen]: frozenRow },
        nameRows: [],
        runningBacktests: [],
        cloneArgsById: { setWindowTool: 'scripts/tmp-mm-set-window.cjs' },
    };
    const okPlan = planMod.analyzeWithDbSnapshot(basePlan, snapOk);
    assert.strictEqual(okPlan.ok, true, JSON.stringify(okPlan.errors));
    assert.strictEqual(okPlan.mode, 'db-check');

    // Tamper base mode live
    const badMode = clone(snapOk);
    badMode.rowsById[ids.base].trading_mode = 'live';
    const r1 = planMod.analyzeWithDbSnapshot(basePlan, badMode);
    assert.strictEqual(r1.ok, false);
    assert.ok(r1.errors.some((e) => e.includes('基底不是 backtest 模式')));

    // Tamper base window mismatch on time-window channel -> warning + set-window post step
    {
        const m = planMod.normalizeManifest(baseManifest());
        const p0 = planMod.buildPlanFromManifest(m, { runTag: 'unit' });
        assert.strictEqual(p0.targets[0].steps[0].postClone.length, 1, 'hint window differs');
        const mAlt = planMod.normalizeManifest({
            ...baseManifest(),
            defaults: { ...baseManifest().defaults },
            targets: [{ ...baseManifest().targets[0], baseExperimentId: U(77), existing: { js: U(20), rustFrozen: U(21) } }],
        });
        const pAlt = planMod.buildPlanFromManifest(mAlt, { runTag: 'unit' });
        assert.strictEqual(pAlt.targets[0].steps.length, 1, 'only rustWarm pending');
        assert.strictEqual(pAlt.targets[0].steps[0].postClone.length, 0, 'no hint => no pure post step');
        const baseAlt = mkRow(U(77), 'base77', { status: 'completed', config: { backtest: { startTime: '2026-12-23T00:00:00Z', endTime: '2026-12-24T04:40:00Z', signalGateReal: true, initialBalance: 100 } } });
        const jsAlt = mkRow(U(20), 'js20', { status: 'completed' });
        const frAlt = mkRow(U(21), 'fr21', { status: 'completed' });
        const rAlt = planMod.analyzeWithDbSnapshot(pAlt, { rowsById: { [U(77)]: baseAlt, [U(20)]: jsAlt, [U(21)]: frAlt }, nameRows: [], runningBacktests: [], cloneArgsById: {} });
        assert.strictEqual(rAlt.ok, true, JSON.stringify(rAlt.errors));
        assert.ok(rAlt.warnings.some((w) => w.includes('克隆后须按计划执行 tmp-mm-set-window')));
        assert.strictEqual(rAlt.targets[0].steps[0].postClone.length, 1, 'DB base window mismatch adds set-window step');
        assert.ok(rAlt.targets[0].steps[0].postClone[0].command.includes('scripts/tmp-mm-set-window.cjs'));
    }

    // Tamper base window mismatch with source channel -> error
    const badSrc = clone(snapOk);
    badSrc.rowsById[ids.base].config.backtest = { startTime: '2026-12-23T00:00:00Z', endTime: '2026-12-24T04:40:00Z', sourceExperimentId: U(88) };
    const r2 = planMod.analyzeWithDbSnapshot(basePlan, badSrc);
    assert.strictEqual(r2.ok, false);
    assert.ok(r2.errors.some((e) => e.includes('不是时间窗通道')));

    // Tamper existing pair window mismatch
    const badWin = clone(snapOk);
    badWin.rowsById[ids.rustFrozen].config.backtest.endTime = '2026-12-07T00:00:01Z';
    const r3 = planMod.analyzeWithDbSnapshot(basePlan, badWin);
    assert.strictEqual(r3.ok, false);
    assert.ok(r3.errors.some((e) => e.includes('窗口')));
    // pair config also mismatches due to backtest change -> should include config error too
    assert.ok(r3.errors.some((e) => e.includes('config 不一致')));

    // Tamper existing pair config mismatch (same window/spack)
    const badCfg = clone(snapOk);
    badCfg.rowsById[ids.rustWarm].config.fourmemeWs = { someFlag: true };
    const r4 = planMod.analyzeWithDbSnapshot(basePlan, badCfg);
    assert.strictEqual(r4.ok, false);
    assert.ok(r4.errors.some((e) => e.includes('config 不一致')));

    // Tamper existing running
    const badRun = clone(snapOk);
    badRun.rowsById[ids.js].status = 'running';
    const r5 = planMod.analyzeWithDbSnapshot(basePlan, badRun);
    assert.strictEqual(r5.ok, false);
    assert.ok(r5.errors.some((e) => e.includes('正在运行')));

    // Tamper base pack mismatch
    const badPack = clone(snapOk);
    badPack.rowsById[ids.base].config.strategyId = U(901);
    const r6 = planMod.analyzeWithDbSnapshot(basePlan, badPack);
    assert.strictEqual(r6.ok, false);
    assert.ok(r6.errors.some((e) => e.includes('策略包')));

    // Running backtest globally -> warning
    const runOther = clone(snapOk);
    runOther.runningBacktests = [{ id: U(500), experiment_name: 'other-run', status: 'running' }];
    const r7 = planMod.analyzeWithDbSnapshot(basePlan, runOther);
    assert.ok(r7.dbCheck.warnings.some((w) => w.includes('running/initializing backtest')));

    // Planned name collision
    const mCol = planMod.normalizeManifest(baseManifest());
    const pCol = planMod.buildPlanFromManifest(mCol, { runTag: 'col' });
    const snapCol = {
        rowsById: { [U(1)]: baseRow },
        nameRows: [{ id: U(600), experiment_name: 'm2mw-wtest-js-col' }],
        runningBacktests: [],
        cloneArgsById: {},
    };
    const rCol = planMod.analyzeWithDbSnapshot(pCol, snapCol);
    assert.strictEqual(rCol.ok, false);
    assert.ok(rCol.errors.some((e) => e.includes('计划实验名已存在')));
}

// ── D. Commit safety (no real spawn) ────────────────────────────────────────
{
    const m = baseManifest();
    m.targets[0] = {
        id: 'golden-case', kind: 'case', caseCollectionId: U(55), baseExperimentId: U(1),
        title: 'case', expectedStrategyId: null,
    };
    const man = planMod.normalizeManifest(m);
    const plan = planMod.buildPlanFromManifest(man, { runTag: 'unit' });
    assert.strictEqual(plan.ok, true);
    const committed = planMod.commitPlan(plan, man, {});
    assert.strictEqual(committed.created.length, 0, 'case target must not be cloned by --commit');
    assert.ok(committed.commitErrors.some((e) => e.includes('case 目标不支持 --commit')));
    assert.strictEqual(committed.ok, false);
    assert.strictEqual(committed.gate2Complete, false);

    assert.strictEqual(planMod.parseNewId('noise\nNEW_ID=11111111-1111-4111-8111-111111111111\n'), '11111111-1111-4111-8111-111111111111');
    assert.strictEqual(planMod.parseNewId('NEW_ID=bad'), null);
    assert.strictEqual(planMod.parseNewId(''), null);
}

// ── E. Summarizer fixtures ──────────────────────────────────────────────────
function mkSignal(id, signalType, action, createdAt, extra = {}) {
    return {
        id,
        token_address: '0xaaa',
        token_symbol: 'A',
        chain: 'bsc',
        signal_type: signalType,
        action,
        confidence: 80,
        reason: 'leg',
        metadata: {
            price: 0.0001,
            strategyId: 'leg',
            trendFactors: { actTotalBnb: 2.5, currentVsLaunchPct: 105 },
            pointType: { type: 'market_maker_regular_pit', version: 'PT333', snapshot: { actTotalBnb: 2.5 } },
            factorCheck: { pass: true, reason: null, activated: ['a1'] },
            actFrontGate: { pass: true, stage: 'mid_full' },
            cheatCheck: { pass: true, grade: 'healthy' },
            buyPoint: { pass: true, bucket: 'neutral' },
            gateLayer: {
                pass: true,
                pointType: 'market_maker_regular_pit',
                gates: [
                    { gate: 'factorCheck', hit: true, activated: true, blocked: false },
                    { gate: 'actFrontGate', hit: true, activated: true, blocked: false },
                    { gate: 'cheatCheck', hit: true, activated: true, blocked: false },
                    { gate: 'buyPoint', hit: true, activated: true, blocked: false },
                ],
            },
            execution_status: 'executed',
            ...extra,
        },
        executed: true,
        created_at: createdAt,
    };
}
function mkTrade(id, signalId, dir, createdAt, signalIdMeta) {
    return {
        id,
        signal_id: signalId,
        token_address: '0xaaa',
        token_symbol: 'A',
        trade_direction: dir,
        input_amount: '0.2',
        output_amount: dir === 'sell' ? '0.25' : '0',
        trade_status: 'success',
        success: true,
        unit_price: '0.0002',
        metadata: { signalId: signalIdMeta, cardTrade: { abs: 1 } },
        created_at: createdAt,
        executed_at: createdAt,
    };
}
function mkExports() {
    const jsSignalId = 'js-sig-1';
    const rSignalId = 'rust-sig-1';
    const signalCreated = '2026-12-23T01:00:00.000Z';
    const tradeCreated = '2026-12-23T01:00:01.000Z';
    const core = {
        experimentStats: { winRate: 63.5, bnbChange: 2.5705, totalReturn: 24.72, totalTrades: 1, calculatedAt: '2026-12-25T00:00:00.000Z' },
        signals: [mkSignal('__SIG__', 'BUY', 'buy', signalCreated), mkSignal('__SELL__', 'SELL', 'sell', '2026-12-23T01:05:00.000Z')],
        trades: [mkTrade('__TRD__', '__SIGREF__', 'sell', tradeCreated, '__SIGMETA__')],
        snapshots: [{ id: '__SNAP__', snapshot_time: '2026-12-23T01:00:02.000Z', created_at: '2026-12-25T00:00:00.000Z', total_value: 100.1, positions_count: 1 }],
        tokenRows: [{ token_address: '0xaaa', status: 'bought', id: '__TID__', created_at: '2026-12-25T00:00:00.000Z', updated_at: '2026-12-25T00:00:00.000Z' }],
        tokenStatuses: [{ token_address: '0xaaa', status: 'bought' }],
        perToken: [{ token_address: '0xaaa', tradeCount: 1, buyCount: 0, sellCount: 1, netBnb: 0.05 }],
        experimentsWrites: [{ status: 'completed', stopped_at: '2026-12-25T00:00:00.000Z', stats: { calculatedAt: '2026-12-25T00:00:00.000Z', winRate: 63.5 } }],
        metrics: { signalCount: 1, tradesTotal: 1, debounceFired: 10, preFilterSkipped: 2, faPruned: 1 },
        observation: { durationMs: 1000, replayYields: 5, maxYieldMs: 2 },
    };
    const js = clone(core);
    js.signals[0].id = jsSignalId;
    js.signals[1].id = 'js-sig-2';
    js.trades[0].id = 'js-trd-1';
    js.trades[0].signal_id = jsSignalId;
    js.trades[0].metadata.signalId = jsSignalId;
    js.snapshots[0].id = 'js-snap-1';
    js.tokenRows[0].id = 'js-tok-1';
    const rust = clone(core);
    rust.signals[0].id = rSignalId;
    rust.signals[1].id = 'rust-sig-2';
    rust.trades[0].id = 'rust-trd-1';
    rust.trades[0].signal_id = rSignalId;
    rust.trades[0].metadata.signalId = rSignalId;
    rust.snapshots[0].id = 'rust-snap-1';
    rust.tokenRows[0].id = 'rust-tok-1';
    rust.snapshots[0].created_at = '2026-12-25T00:00:01.000Z';
    rust.tokenRows[0].created_at = '2026-12-25T00:00:01.000Z';
    rust.tokenRows[0].updated_at = '2026-12-25T00:00:02.000Z';
    rust.trades[0].executed_at = '2026-12-25T00:00:01.000Z';
    rust.experimentStats.calculatedAt = '2026-12-25T00:00:01.000Z';
    rust.experimentsWrites[0].stopped_at = '2026-12-25T00:00:01.000Z';
    rust.experimentsWrites[0].stats.calculatedAt = '2026-12-25T00:00:01.000Z';
    rust.observation = { durationMs: 2000, replayYields: 9, maxYieldMs: 3 };
    return { js, rust };
}
function mkLog(engineLabel, replayMs, errors = 0, terminal = 'completed', milestoneSignals = 1) {
    const start = '2026-12-25T00:00:00.000Z';
    const ready = '2026-12-25T00:00:10.000Z';
    const begin = '2026-12-25T00:00:11.000Z';
    const done = '2026-12-25T00:00:12.000Z';
    const stats = '2026-12-25T00:00:12.500Z';
    const lines = [
        `[${start}] [INFO] 策略包解析 trading-standard-v1 v185 | modules=pointType:PT333 cheatCheck:CF1 factorCheck:FP183 actFrontGate:AF3 buyPointCheck:BPF3 | 卖出点位类型 SPT8`,
        `[${ready}] [INFO][BacktestEngine] 📊 回放数据就绪: 2 笔 tick，2 个代币元数据`,
        `[${begin}] [INFO][BacktestEngine] 开始回放：2 笔 tick，1 个策略`,
        `[${begin}] [INFO][BacktestEngine] 回放进度: 1/2（50.0%） 信号=${milestoneSignals} 交易=1`,
        `[${done}] [INFO][BacktestEngine] ✅ 回放完成，耗时 ${replayMs}ms | 初始 100 → 最终 100.5 BNB | 收益 0.5 (+0.50%) | 信号 1/1 | 交易 1（成功 1 失败 0）| debounceFired=10 | narrativeBlocked=0 | memCacheHit=0 | earlyReplayHit=0 | preFilterSkipped=2 | faPruned=1 | 事件循环让出=5次(最长占用2ms)`,
        `[${done}] [INFO][BacktestEngine] 📊 实验终态: ${terminal}`,
        `[${stats}] [INFO][BacktestEngine] 📊 收益统计已写入: 1 票 | 胜率 100.0% | 净额 +0.0500 BNB | 收益率 +0.50%`,
    ];
    for (let i = 0; i < errors; i++) lines.push(`[${done}] [ERROR] injected error ${i}`);
    return lines.join('\n') + '\n';
}

// E1. diagnose + exact attribution + completeness + milestones via computed compares
{
    const dir = mkTmp('m2mw-sum-');
    try {
        const { js, rust } = mkExports();
        fs.writeFileSync(path.join(dir, 'js.json'), JSON.stringify(js));
        fs.writeFileSync(path.join(dir, 'rust.json'), JSON.stringify(rust));
        fs.writeFileSync(path.join(dir, 'js.out'), mkLog('js', 500));
        fs.writeFileSync(path.join(dir, 'rust.out'), mkLog('rust', 700));
        const spec = {
            schemaVersion: 1,
            targetCommit: 'abcdef0123456789',
            runs: [{
                id: 'wtest', kind: 'window',
                window: { start: '2026-12-05T03:19:14Z', end: '2026-12-07T00:00:00Z' },
                paths: { jsExport: 'js.json', rustExport: 'rust.json', jsLog: 'js.out', rustLog: 'rust.out' },
            }],
        };
        fs.writeFileSync(path.join(dir, 'spec.json'), JSON.stringify(spec));
        const loaded = sumMod.loadSpecRuns(path.join(dir, 'spec.json'));
        const ev = sumMod.summarizeAll(loaded.runs, { targetCommit: loaded.targetCommit, source: loaded.source, exactMaxDiffs: 1000, diagMaxDiffs: 100 });
        const r = ev.runs[0];
        assert.strictEqual(r.verdict, 'PASS_DIAG_EQUAL', JSON.stringify(r));
        assert.strictEqual(r.diag.equal, true);
        assert.strictEqual(r.diag.diffCount, 0);
        assert.ok(r.exact.diffCount > 0, 'exact must report volatile diffs');
        assert.strictEqual(r.exact.attribution.complete, true);
        assert.strictEqual(r.exact.attribution.semanticCount, 0, JSON.stringify(r.exact.attribution.semanticGroups));
        assert.strictEqual(r.exact.attribution.volatileCount, r.exact.diffCount);
        assert.ok(r.exact.attribution.diffGroups['$.signals[].id | value-diff'] >= 1);
        assert.ok(r.exact.attribution.diffGroups['$.observation.durationMs | number-diff'] >= 1);
        assert.strictEqual(r.completeness.ok, true);
        assert.strictEqual(r.completeness.js.ERROR, 0);
        assert.strictEqual(r.milestones.parity.common, 1);
        assert.strictEqual(r.milestones.parity.diffs, 0);
        assert.strictEqual(r.versions.match, true);
        assert.ok(r.versions.js.includes('PT333') && r.versions.js.includes('SPT8'));
        assert.strictEqual(r.observability.statsMatch, true);
        assert.strictEqual(r.observability.metricsMatch, true);
        assert.ok(r.timings.js.loadMs > 0 && r.timings.rust.replayMs === 700);
        assert.strictEqual(ev.gate2Complete, false);
        assert.strictEqual(ev.summary.passed, 1);
        // CLI dry json
        const cli = spawnSync(process.execPath, [path.join(PARITY_DIR, 'summarize-m2-multiwindow-parity.cjs'), '--spec', path.join(dir, 'spec.json'), '--dry', '--json'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
        assert.strictEqual(cli.status, 0, cli.stderr);
        const cliEv = JSON.parse(cli.stdout);
        assert.strictEqual(cliEv.runs[0].verdict, 'PASS_DIAG_EQUAL');

        // E2. Tamper semantic metadata -> diag must fail and attribute non-volatile path
        const { js: js2, rust: rust2 } = mkExports();
        rust2.signals[0].metadata.gateLayer.pass = false;
        fs.writeFileSync(path.join(dir, 'js2.json'), JSON.stringify(js2));
        fs.writeFileSync(path.join(dir, 'rust2.json'), JSON.stringify(rust2));
        const spec2 = {
            runs: [{
                id: 'tamper-sem', kind: 'window',
                paths: { jsExport: 'js2.json', rustExport: 'rust2.json', jsLog: 'js.out', rustLog: 'rust.out' },
            }],
        };
        fs.writeFileSync(path.join(dir, 'spec2.json'), JSON.stringify(spec2));
        const loaded2 = sumMod.loadSpecRuns(path.join(dir, 'spec2.json'));
        const ev2 = sumMod.summarizeAll(loaded2.runs, { exactMaxDiffs: 1000, diagMaxDiffs: 100 });
        assert.strictEqual(ev2.runs[0].verdict, 'FAIL_SEMANTIC_DIFF');
        assert.strictEqual(ev2.runs[0].diag.equal, false);
        assert.ok(ev2.runs[0].diag.attribution.semanticCount > 0);
        assert.ok(Object.keys(ev2.runs[0].diag.attribution.semanticGroups).some((k) => k.includes('gateLayer.pass')));
        const cliFail = spawnSync(process.execPath, [path.join(PARITY_DIR, 'summarize-m2-multiwindow-parity.cjs'), '--spec', path.join(dir, 'spec2.json'), '--dry', '--require-pass'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
        assert.strictEqual(cliFail.status, 1);

        // E3. Tamper completeness -> FAIL_COMPLETENESS
        const { js: js3, rust: rust3 } = mkExports();
        fs.writeFileSync(path.join(dir, 'js3.json'), JSON.stringify(js3));
        fs.writeFileSync(path.join(dir, 'rust3.json'), JSON.stringify(rust3));
        fs.writeFileSync(path.join(dir, 'rust3.out'), mkLog('rust', 700, 2));
        fs.writeFileSync(path.join(dir, 'spec3.json'), JSON.stringify({
            runs: [{ id: 'tamper-comp', paths: { jsExport: 'js3.json', rustExport: 'rust3.json', jsLog: 'js.out', rustLog: 'rust3.out' } }],
        }));
        const loaded3 = sumMod.loadSpecRuns(path.join(dir, 'spec3.json'));
        const ev3 = sumMod.summarizeAll(loaded3.runs, { exactMaxDiffs: 1000, diagMaxDiffs: 100 });
        assert.strictEqual(ev3.runs[0].verdict, 'FAIL_COMPLETENESS');
        assert.strictEqual(ev3.runs[0].completeness.rust.ERROR, 2);
        assert.strictEqual(ev3.runs[0].completeness.ok, false);

        // E4. Tamper milestone mismatch -> warning + not silently ignored
        const { js: js4, rust: rust4 } = mkExports();
        fs.writeFileSync(path.join(dir, 'js4.json'), JSON.stringify(js4));
        fs.writeFileSync(path.join(dir, 'rust4.json'), JSON.stringify(rust4));
        fs.writeFileSync(path.join(dir, 'rust4.out'), mkLog('rust', 700, 0, 'completed', 2));
        fs.writeFileSync(path.join(dir, 'spec4.json'), JSON.stringify({
            runs: [{ id: 'tamper-ms', paths: { jsExport: 'js4.json', rustExport: 'rust4.json', jsLog: 'js.out', rustLog: 'rust4.out' } }],
        }));
        const ev4 = sumMod.summarizeAll(sumMod.loadSpecRuns(path.join(dir, 'spec4.json')).runs, { exactMaxDiffs: 1000, diagMaxDiffs: 100 });
        assert.strictEqual(ev4.runs[0].milestones.parity.diffs, 1);
        assert.ok(ev4.runs[0].warnings.some((w) => w.includes('里程碑')));

        // E5. Missing logs -> INCOMPLETE (not falsely pass)
        const spec5 = { runs: [{ id: 'missing-log', paths: { jsExport: 'js.json', rustExport: 'rust.json', jsLog: 'nope-js.out', rustLog: 'nope-rust.out' } }] };
        fs.writeFileSync(path.join(dir, 'spec5.json'), JSON.stringify(spec5));
        const ev5 = sumMod.summarizeAll(sumMod.loadSpecRuns(path.join(dir, 'spec5.json')).runs, { exactMaxDiffs: 1000, diagMaxDiffs: 100 });
        assert.strictEqual(ev5.runs[0].verdict, 'INCOMPLETE');
        assert.strictEqual(ev5.runs[0].completeness.ok, false);

        // E6. Precomputed compare files with exact semantic diff but diag equal -> FAIL_EXACT_NONVOLATILE
        const preExact = {
            equal: false, diffCount: 1, shown: 1, maxDiffs: 100,
            diffs: [{ path: '$.signals[js#0/rust#0].metadata.gateLayer.pass', reason: 'value-diff', js: 'true', rust: 'false' }],
            sections: { rows: {}, relations: { tradeSignalRef: { checked: 0, diffs: 0 } } },
            ignored: { hits: 0, patterns: [] },
        };
        const preDiag = {
            equal: true, diffCount: 0, shown: 0, maxDiffs: 100, diffs: [],
            sections: { rows: {}, relations: { tradeSignalRef: { checked: 0, diffs: 0 } } },
            ignored: { hits: 5, patterns: [] },
        };
        fs.writeFileSync(path.join(dir, 'pre-exact.json'), JSON.stringify(preExact));
        fs.writeFileSync(path.join(dir, 'pre-diag.json'), JSON.stringify(preDiag));
        fs.writeFileSync(path.join(dir, 'spec6.json'), JSON.stringify({
            runs: [{ id: 'precomp', paths: { exactCompare: 'pre-exact.json', diagCompare: 'pre-diag.json', jsLog: 'js.out', rustLog: 'rust.out' } }],
        }));
        const ev6 = sumMod.summarizeAll(sumMod.loadSpecRuns(path.join(dir, 'spec6.json')).runs, {});
        assert.strictEqual(ev6.runs[0].verdict, 'FAIL_EXACT_NONVOLATILE');
        assert.strictEqual(ev6.runs[0].exact.source, 'precomputed');
        assert.strictEqual(ev6.runs[0].diag.source, 'precomputed');
    } finally {
        rm(dir);
    }
}

// E7. Manifest-driven discovery
{
    const dir = mkTmp('m2mw-disc-');
    try {
        const { js, rust } = mkExports();
        fs.writeFileSync(path.join(dir, 'm2mw-wx-js.json'), JSON.stringify(js));
        fs.writeFileSync(path.join(dir, 'm2mw-wx-rustfrozen.json'), JSON.stringify(rust));
        fs.writeFileSync(path.join(dir, 'm2mw-wx-js.out'), mkLog('js', 500));
        fs.writeFileSync(path.join(dir, 'm2mw-wx-rustfrozen.out'), mkLog('rust', 700));
        const manifest = {
            schemaVersion: 1,
            defaults: { tradingMode: 'backtest', platform: 'both', strategyId: U(900) },
            targets: [{
                id: 'wx', kind: 'window',
                window: { start: '2026-12-23T00:00:00Z', end: '2026-12-24T04:40:00Z' },
                baseExperimentId: U(1),
            }],
        };
        fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
        const loaded = sumMod.discoverRunsFromManifest(path.join(dir, 'manifest.json'), dir, ['wx']);
        assert.strictEqual(loaded.runs.length, 1);
        assert.ok(loaded.runs[0].paths.rustExport.endsWith('m2mw-wx-rustfrozen.json'));
        const ev = sumMod.summarizeAll(loaded.runs, {});
        assert.strictEqual(ev.runs[0].verdict, 'PASS_DIAG_EQUAL');
        const cli = spawnSync(process.execPath, [path.join(PARITY_DIR, 'summarize-m2-multiwindow-parity.cjs'), '--manifest', path.join(dir, 'manifest.json'), '--runs-dir', dir, '--dry', '--json'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
        assert.strictEqual(cli.status, 0, cli.stderr);
        assert.strictEqual(JSON.parse(cli.stdout).runs[0].verdict, 'PASS_DIAG_EQUAL');
    } finally {
        rm(dir);
    }
}

// E8. Attribution normalization helpers + truncated attribution tamper
{
    assert.strictEqual(sumMod._internal.isVolatilePath('$.signals[js#1/rust#2].id'), true);
    assert.strictEqual(sumMod._internal.isVolatilePath('$.tokenRows[12].updated_at'), true);
    assert.strictEqual(sumMod._internal.isVolatilePath('$.snapshots[3].created_at'), true);
    assert.strictEqual(sumMod._internal.isVolatilePath('$.observation.durationMs'), true);
    assert.strictEqual(sumMod._internal.isVolatilePath('$.signals[js#1/rust#2].metadata.gateLayer.pass'), false);
    assert.strictEqual(sumMod._internal.normalizeGroupPath('$.signals[js#1/rust#2].id'), '$.signals[].id');
    const trunc = sumMod.attributeCompareResult({
        equal: false, diffCount: 100, shown: 2,
        diffs: [
            { path: '$.signals[js#0/rust#0].id', reason: 'value-diff' },
            { path: '$.signals[js#1/rust#1].id', reason: 'value-diff' },
        ],
    });
    assert.strictEqual(trunc.complete, false);
    assert.strictEqual(trunc.volatileCount, 2);
    assert.strictEqual(trunc.total, 100);
}

console.log('PASS _test_rust_parity_multiwindow_plan');
process.exitCode = 0;
