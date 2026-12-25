#!/usr/bin/env node
// Build a small evidence summary for the M2 182 real-window B1-closed rerun
// (+ replay profiling / optimization experiment) from exported compare JSONs
// and run logs. Run inside the 182 isolated worktree after exports/compares.
'use strict';
const fs = require('fs');
const path = require('path');

const DIR = process.env.M2PARITY_OUT || '/home/ubuntu/m2parity-out';
const ROOT = process.env.M2PARITY_WT || process.cwd();
const out = {
    targetCommit: '4bf7023ec32d1579f5dc93d465a260fc88f4987a',
    previousTargetCommit: 'b0da6d05c4ea369183352554f1461a4499062318',
    b1FixCommits: ['2991958b6', '01679c505'],
    window: { start: '2026-12-23T00:00:00Z', end: '2026-12-24T04:40:00Z', hours: 28.67 },
    subWindow30m: { start: '2026-12-23T12:40:00Z', end: '2026-12-23T13:10:00Z' },
    experiments: {
        jsWarmBaseline: '23460660-e661-40e8-ba1a-1bf57357c3de',
        rustRerunFrozen: '57e1b9d1-5f56-4640-8b97-3661eb320159',
        rustRerunWarm: '45a54c75-3498-4e42-85ca-ccd4341f173d',
        rustProf30mBaseline: 'de6dabbb-8688-4929-b678-34e62a38b233',
        rustOpt30m: '4b130a0b-b614-4295-a495-aeb8041a6a40',
        rustCleanOpt30m: 'e33754d5-8013-4d07-8445-43b1008a7eb8',
        rustOptFullFrozen: 'ce55df11-40ac-45a6-b60d-11c02953fb3c',
        js30mReference: '3a151ab6-5a63-4902-a8df-fe97ff93df8f',
        extraRows: {
            js30mEarly: '8b1d19ee-f832-4532-8986-b45b1d5587e6',
            prof30mEarlyUnused: '8896476d-c578-4a71-87ef-c60b2dac78b0',
        },
    },
    compares: {},
};

function groupsOf(j) {
    const g = {};
    for (const d of j.diffs || []) {
        const p = String(d.path || '')
            .replace(/\[js#\d+\/rust#\d+\]/g, '[]')
            .replace(/\[\d+\]/g, '[*]');
        const k = `${p} | ${d.reason}`;
        g[k] = (g[k] || 0) + 1;
    }
    return g;
}

const compareFiles = [
    'cmp-rerun-exact-js-frozen.json',
    'cmp-rerun-diag-js-frozen.json',
    'cmp-rerun-exact-js-warm.json',
    'cmp-rerun-diag-js-warm.json',
    'cmp-rerun-exact-warm-frozen.json',
    'cmp-rerun-diag-warm-frozen.json',
    'cmp-diag-w1240-js-prof.json',
    'cmp-diag-w1240-js-opt.json',
    'cmp-diag-w1240-prof-opt.json',
    'cmp-diag-w1240-js-cleanopt.json',
    'cmp-diag-w1240-prof-cleanopt.json',
    'cmp-diag-optfull-js.json',
    'cmp-exact-optfull-js.json',
];
for (const f of compareFiles) {
    const p = path.join(DIR, f);
    if (!fs.existsSync(p)) continue;
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    out.compares[f] = {
        equal: j.equal,
        diffCount: j.diffCount,
        shown: j.shown,
        relations: j.sections && j.sections.relations,
        ignoredHits: j.ignored && j.ignored.hits,
        rows: Object.fromEntries(
            Object.entries((j.sections && j.sections.rows) || {}).map(([k, v]) => [
                k,
                { js: v.js, rust: v.rust, matched: v.matched, missing: v.missing, extra: v.extra },
            ])
        ),
        diffGroups: groupsOf(j),
    };
}

const logSpecs = [
    ['jsWarmBaseline', '/home/ubuntu/richer-js-m2parity-b0da/logs/m2parity-js-run.out'],
    ['rustRerunFrozen', 'logs/m2parity-rerun-rust-frozen.out'],
    ['rustRerunWarm', 'logs/m2parity-rerun-rust-warm-run.out'],
    ['rust30mBaselineProf', 'logs/m2parity-prof-rust-w1240-run.out'],
    ['rust30mOpt', 'logs/m2parity-opt-rust-w1240-run.out'],
    ['rust30mCleanOpt', 'logs/m2parity-cleanopt-rust-w1240-run.out'],
    ['rustOptFullFrozen', 'logs/m2parity-opt-full-frozen-run.out'],
    ['js30mReference', 'logs/m2parity-js-w1240-run.out'],
];

function logText(file) {
    const p = path.isAbsolute(file) ? file : path.join(ROOT, file);
    if (!fs.existsSync(p)) return null;
    return fs.readFileSync(p, 'utf8');
}
function linesOf(text, needle) {
    return text.split('\n').filter((l) => l.includes(needle));
}
function counts(text) {
    return {
        ERROR: linesOf(text, '[ERROR]').length,
        WRITE_FAIL: linesOf(text, '落库失败').length,
        GATE_EXC: linesOf(text, '因子门异常').length,
    };
}
function milestones(text) {
    const m = {};
    for (const line of text.split('\n')) {
        const x = line.match(/回放进度: (\d+)\/\d+.*信号=(\d+) 交易=(\d+)/);
        if (x) m[Number(x[1])] = [Number(x[2]), Number(x[3])];
    }
    return m;
}
function milestoneCmp(a, b) {
    const common = Object.keys(a)
        .filter((k) => k in b)
        .map(Number)
        .sort((x, y) => x - y);
    const diffs = common.filter((k) => a[k][0] !== b[k][0] || a[k][1] !== b[k][1]);
    return { common: common.length, diffs: diffs.length };
}
function parseReplay(text) {
    const l = linesOf(text, '回放完成，耗时').pop();
    if (!l) return null;
    const m = l.match(/\[([^\]]+)\].*回放完成，耗时 (\d+)ms/);
    return { ts: m ? m[1] : null, durationMs: m ? Number(m[2]) : null, line: l.trim() };
}
function parseStats(text) {
    const l = linesOf(text, '收益统计已写入').pop();
    return l ? l.trim() : null;
}
function phaseTs(text, needle) {
    const l = linesOf(text, needle)[0];
    if (!l) return null;
    const m = l.match(/^\[([^\]]+)\]/);
    return m ? m[1] : null;
}

const texts = {};
for (const [name, file] of logSpecs) {
    const t = logText(file);
    texts[name] = t;
    if (!t) {
        out.logs = out.logs || {};
        out.logs[name] = { file, missing: true };
        continue;
    }
    out.logs = out.logs || {};
    out.logs[name] = {
        file,
        ...counts(t),
        replay: parseReplay(t),
        statsLine: parseStats(t),
        load: {
            firstTs: phaseTs(t, '策略包解析'),
            replayReadyTs: phaseTs(t, '回放数据就绪'),
            startReplayTs: phaseTs(t, '开始回放'),
        },
        loadLines: linesOf(t, 'frozen').concat(linesOf(t, '回放数据就绪')).slice(0, 8),
    };
}

// Milestones parity (logs available)
const ms = {};
for (const [name, t] of Object.entries(texts)) if (t) ms[name] = milestones(t);
out.milestoneParity = {};
if (ms.jsWarmBaseline && ms.rustRerunFrozen) {
    out.milestoneParity.js_vs_rustFrozen = milestoneCmp(ms.jsWarmBaseline, ms.rustRerunFrozen);
}
if (ms.jsWarmBaseline && ms.rustRerunWarm) {
    out.milestoneParity.js_vs_rustWarm = milestoneCmp(ms.jsWarmBaseline, ms.rustRerunWarm);
}
if (ms.rustRerunFrozen && ms.rustRerunWarm) {
    out.milestoneParity.rustFrozen_vs_rustWarm = milestoneCmp(ms.rustRerunFrozen, ms.rustRerunWarm);
}

// Profiling lines (R2PROF) emitted by temporary instrumentation builds
out.profile = {};
for (const [name, t] of Object.entries(texts)) {
    if (!t) continue;
    const l = linesOf(t, 'R2PROF replay(').pop();
    if (l) {
        out.profile[name] = l.replace(/^.*R2PROF /, '').trim();
        // Keep numeric-only body (strip timestamp/tag prefix)
        const idx = l.indexOf('R2PROF replay(');
        if (idx >= 0) out.profile[name] = l.slice(idx).trim();
    }
}

out.optimization = {
    summary:
        'Two low-risk semantic-preserving hot-path fixes in richer-backtest/backtest_runtime.rs: (1) signal_gate_excluded_ids iterates StrategyEngine strategies directly and checks trigger_counts before any conversion (removed per-fire all_strategies_jsval + to_fixture_json/JsVal conversion); (2) cheap key set (FactorKeySet) precomputed once in RuntimeInit instead of rebuilt per buy fire.',
    files: ['rust/crates/richer-backtest/src/backtest_runtime.rs'],
    smallWindow30m: {
        baselineReplayMs: 26499,
        optimizedReplayMs: 11273,
        cleanOptReplayMs: 13488,
        baselineDispatchBuyMs: 15537,
        optimizedDispatchBuyMs: 1663,
        baselineExclIdsMs: 9351,
        optimizedExclIdsMs: 6,
        baselineKeysetMs: 1115,
        optimizedKeysetMs: 0,
        parityDiagDiffVsJs: 0,
        parityDiagDiffVsBaseline: 0,
        cleanOptParityDiagDiffVsJs: 0,
        cleanOptParityDiagDiffVsBaseline: 0,
        unitTests: {
            'm2_t5_buy_path': '14 passed; 0 failed',
            'm2_t5_t7_row_fixtures': '3 passed; 0 failed',
            'm2_t9_fixtures': '16 passed; 0 failed',
        },
    },
};

const outPath = path.join(DIR, 'evidence-summary-rerun.json');
fs.writeFileSync(outPath, JSON.stringify(out, null, 1));
console.log(JSON.stringify({ ok: true, outPath, bytes: fs.statSync(outPath).size }));
