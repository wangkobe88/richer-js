#!/usr/bin/env node
// M2 Gate 2 multi-window JS↔Rust backtest parity summarizer (PREP TOOL; zero external deps).
//
// Inputs (choose one):
//   A) --spec <json>: explicit per-run paths ({jsExport, rustExport, jsLog, rustLog, exactCompare, diagCompare})
//   B) --manifest <plan manifest> --runs-dir <dir>: auto-discover per-target files by convention
//        m2mw-<id>-js.json / m2mw-<id>-rust[|frozen|warm].json
//        m2mw-<id>-js.out  / m2mw-<id>-rust[|frozen|warm].out
//        m2mw-<id>-cmp-exact.json / m2mw-<id>-cmp-diag.json (optional precomputed)
//      If compare JSONs are absent but both exports exist, compares are computed in-process
//      using scripts/rust-parity/compare-backtest.cjs (exact: no ignores; diagnostic:
//      --ignore-volatile + snapshots.created_at + tokenRows.id/created_at/updated_at).
//
// Output: small evidence JSON (no full diff arrays). It reports exact and diagnostic
// differences separately, attributes every diff group, parses completeness three-line
// checks + timings + replay milestones, and NEVER claims Gate 2 completion.
//
// Usage:
//   node scripts/rust-parity/summarize-m2-multiwindow-parity.cjs \
//     (--spec <json> | --manifest <json> --runs-dir <dir>) \
//     [--target <id,id>] [--out <evidence.json>] [--dry] [--json]
//     [--exact-max-diffs N] [--diag-max-diffs N] [--target-commit <sha>] [--require-pass]
'use strict';

const fs = require('fs');
const path = require('path');
const compareBacktestMod = require('./compare-backtest.cjs');

const {
    compareBacktest,
    VOLATILE_IGNORE_PATTERNS,
    patternToRegex,
} = compareBacktestMod;

const DIAG_EXTRA_IGNORES = Object.freeze([
    '$.snapshots[*].created_at',
    '$.tokenRows[*].id',
    '$.tokenRows[*].created_at',
    '$.tokenRows[*].updated_at',
]);
const DIAG_IGNORES = Object.freeze([...new Set([...VOLATILE_IGNORE_PATTERNS, ...DIAG_EXTRA_IGNORES])]);
const VOLATILE_REGEXES = DIAG_IGNORES.map((p) => ({ pattern: p, regex: patternToRegex(p) }));

const EVIDENCE_NOTES = Object.freeze([
    'PLAN/EVIDENCE ONLY: this summary does NOT mark M2-T9 / M2 Gate 2 complete.',
    'exact diffs are expected for production runs without IdKind/Clock injection (random UUIDs and wall-clock fields); diagnostic mode ignores only those known volatile paths.',
    'Performance at perf-round2 is ~3.1x JS replay / ~1.27x JS warm load; perf round 3 is in flight and not a dependency of this tool.',
    'Known full-gate gaps remain: multi-window w1~w4/golden-dog rows, per-pointType/arm full ReplayEngine matrix, TPA active, exact=0 clock/ID injection, real M1-T4+M3+M5 end-to-end.',
]);

function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function normalizeMatchPath(p) {
    return String(p || '')
        .replace(/\[js#\d+\/rust#\d+\]/g, '[0]')
        .replace(/\[\d+\]/g, '[0]');
}
function normalizeGroupPath(p) {
    return String(p || '')
        .replace(/\[js#\d+\/rust#\d+\]/g, '[]')
        .replace(/\[\d+\]/g, '[*]');
}
function isVolatilePath(rawPath) {
    const p = normalizeMatchPath(rawPath);
    if (p === '$.observation' || p.startsWith('$.observation.') || p.startsWith('$.observation[')) return true;
    for (const v of VOLATILE_REGEXES) if (v.regex.test(p)) return true;
    return false;
}

// Attribute compare diffs into normalized path|reason groups + volatile/semantic split.
function attributeCompareResult(result) {
    const diffCount = Number(result && result.diffCount) || 0;
    const shown = Number(result && result.shown);
    const diffs = Array.isArray(result && result.diffs) ? result.diffs : null;
    const groups = {};
    let volatileCount = 0;
    let semanticCount = 0;
    const semanticGroups = {};
    const volatileGroups = {};
    let complete = false;
    if (diffs) {
        for (const d of diffs) {
            const normalized = normalizeGroupPath(d.path);
            const key = `${normalized} | ${d.reason}`;
            const vol = isVolatilePath(d.path);
            groups[key] = (groups[key] || 0) + 1;
            if (vol) {
                volatileCount++;
                volatileGroups[key] = (volatileGroups[key] || 0) + 1;
            } else {
                semanticCount++;
                semanticGroups[key] = (semanticGroups[key] || 0) + 1;
            }
        }
        complete = Number.isFinite(shown) ? shown === diffCount : (diffCount === diffs.length);
    } else if (isPlainObject(result && result.diffGroups)) {
        // Pre-summarized evidence compatibility: keys are `path | reason`.
        for (const [key, countRaw] of Object.entries(result.diffGroups)) {
            const count = Number(countRaw) || 0;
            groups[key] = (groups[key] || 0) + count;
            const cut = key.lastIndexOf(' | ');
            const pathPart = cut >= 0 ? key.slice(0, cut) : key;
            const matchPath = pathPart.replace(/\[\]/g, '[0]');
            const vol = isVolatilePath(matchPath);
            if (vol) {
                volatileCount += count;
                volatileGroups[key] = (volatileGroups[key] || 0) + count;
            } else {
                semanticCount += count;
                semanticGroups[key] = (semanticGroups[key] || 0) + count;
            }
        }
        const sum = Object.values(groups).reduce((a, b) => a + b, 0);
        complete = sum === diffCount;
    }
    const sortedGroups = Object.fromEntries(Object.entries(groups).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return {
        total: diffCount,
        shown: Number.isFinite(shown) ? shown : null,
        complete,
        volatileCount,
        semanticCount,
        semanticGroups: Object.fromEntries(Object.entries(semanticGroups).sort()),
        volatileGroups: Object.fromEntries(Object.entries(volatileGroups).sort()),
        diffGroups: sortedGroups,
    };
}

function normalizeCompareResult(result, maxDiffs) {
    const attribution = attributeCompareResult(result);
    return {
        equal: result.equal === true,
        diffCount: Number(result.diffCount) || 0,
        shown: Number(result.shown) || 0,
        maxDiffs: Number(result.maxDiffs) || maxDiffs || null,
        relations: (result.sections && result.sections.relations) || null,
        rows: (result.sections && result.sections.rows) || {},
        ignoredHits: result.ignored ? result.ignored.hits : null,
        ignoredPatterns: result.ignored ? result.ignored.patterns : null,
        attribution,
    };
}

function readJson(file) {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function computeCompare(jsPath, rustPath, { diag, maxDiffs }) {
    const js = readJson(jsPath);
    const rust = readJson(rustPath);
    const opts = { absTol: 1e-9, relTol: 1e-9, maxDiffs: Math.max(1, Number(maxDiffs) || 1000) };
    if (diag) opts.ignore = [...DIAG_IGNORES];
    const res = compareBacktest(js, rust, opts);
    return normalizeCompareResult(res, opts.maxDiffs);
}

function loadCompare({ comparePath, jsExportPath, rustExportPath, diag, maxDiffs, requireExplicit = false }) {
    if (comparePath) {
        if (!fs.existsSync(comparePath)) {
            if (requireExplicit) throw new Error(`compare 文件不存在: ${comparePath}`);
            return { missing: true, reason: `compare 文件不存在: ${comparePath}` };
        }
        return { ...normalizeCompareResult(readJson(comparePath), maxDiffs), source: 'precomputed', path: comparePath };
    }
    const hasJs = !!jsExportPath && fs.existsSync(jsExportPath);
    const hasRust = !!rustExportPath && fs.existsSync(rustExportPath);
    if (!hasJs || !hasRust) {
        if (requireExplicit) {
            throw new Error(`导出 JSON 缺失（js=${jsExportPath || '-'} rust=${rustExportPath || '-'}）`);
        }
        return { missing: true, reason: `导出 JSON 缺失（js=${hasJs} rust=${hasRust}）` };
    }
    return {
        ...computeCompare(jsExportPath, rustExportPath, { diag, maxDiffs }),
        source: 'computed',
        paths: { js: jsExportPath, rust: rustExportPath },
    };
}

// ── Log parsing ─────────────────────────────────────────────────────────────
function parseTs(line) {
    const m = String(line || '').match(/^\[([^\]]+)\]/);
    if (!m) return null;
    return Number.isFinite(Date.parse(m[1])) ? m[1] : null;
}
function msBetween(a, b) {
    if (!a || !b) return null;
    const d = Date.parse(b) - Date.parse(a);
    return Number.isFinite(d) ? d : null;
}
function parseReplayLine(line) {
    if (!line) return null;
    const m = String(line).match(
        /回放完成，耗时 (\d+)ms \| 初始 ([\d.]+) → 最终 ([\d.]+) BNB \| 收益 ([+-]?[\d.]+) \(([+-]?[\d.]+)%\) \| 信号 (\d+)\/(\d+) \| 交易 (\d+)（成功 (\d+) 失败 (\d+)）\| debounceFired=(\d+) \| narrativeBlocked=(\d+) \| memCacheHit=(\d+) \| earlyReplayHit=(\d+) \| preFilterSkipped=(\d+) \| faPruned=(\d+) \| 事件循环让出=(\d+)次\(最长占用(\d+)ms\)/
    );
    if (!m) return null;
    const n = (i) => Number(m[i]);
    return {
        durationMs: n(1),
        metrics: {
            initialBalance: n(2),
            finalBalance: n(3),
            profitBnb: n(4),
            profitPct: n(5),
            signalCount: n(6),
            signalExecuted: n(7),
            tradesTotal: n(8),
            tradesSuccess: n(9),
            tradesFailed: n(10),
            debounceFired: n(11),
            narrativeBlocked: n(12),
            memCacheHit: n(13),
            earlyReplayHit: n(14),
            preFilterSkipped: n(15),
            faPruned: n(16),
        },
        observation: {
            replayYields: n(17),
            maxYieldMs: n(18),
        },
    };
}
function parseLog(text, label) {
    const lines = String(text || '').split('\n');
    const findFirst = (needle) => lines.find((l) => l.includes(needle)) || null;
    const findLast = (needle) => {
        for (let i = lines.length - 1; i >= 0; i--) if (lines[i].includes(needle)) return lines[i];
        return null;
    };
    const firstLineWithTs = lines.find((l) => parseTs(l)) || null;
    const replayLine = findLast('回放完成，耗时');
    const replayRaw = replayLine ? replayLine.trim() : null;
    const parsed = parseReplayLine(replayLine);
    const statsLine = findLast('收益统计已写入');
    const terminalLine = findLast('实验终态:');
    const tm = terminalLine ? terminalLine.match(/实验终态:\s*([A-Za-z_-]+)/) : null;
    const firstTs = parseTs(firstLineWithTs);
    const readyLine = findFirst('回放数据就绪');
    const startLine = findFirst('开始回放');
    const readyTs = parseTs(readyLine);
    const startTs = parseTs(startLine);
    const doneTs = replayLine ? parseTs(replayLine) : null;
    const statsTs = statsLine ? parseTs(statsLine) : null;
    const milestones = {};
    for (const l of lines) {
        const m = l.match(/回放进度: (\d+)\/(\d+).*信号=(\d+) 交易=(\d+)/);
        if (m) milestones[Number(m[1])] = [Number(m[3]), Number(m[4])];
    }
    const versions = [...new Set(String(text || '').match(/\b(?:PT|FP|SPT|CF|AF|BPF)\d+\b/g) || [])].sort();
    const loadLines = lines.filter((l) => l.includes('frozen') || l.includes('回放数据就绪')).slice(0, 8).map((l) => l.trim());
    return {
        present: true,
        label: label || null,
        ERROR: lines.filter((l) => l.includes('[ERROR]')).length,
        WRITE_FAIL: lines.filter((l) => l.includes('落库失败')).length,
        GATE_EXC: lines.filter((l) => l.includes('因子门异常')).length,
        terminal: tm ? tm[1] : null,
        replay: replayRaw ? {
            ts: doneTs,
            durationMs: parsed ? parsed.durationMs : null,
            metrics: parsed ? parsed.metrics : null,
            observation: parsed ? parsed.observation : null,
            line: replayRaw,
        } : null,
        statsLine: statsLine ? statsLine.trim() : null,
        timings: {
            firstTs,
            replayReadyTs: readyTs,
            startReplayTs: startTs,
            replayDoneTs: doneTs,
            statsWrittenTs: statsTs,
            loadMs: msBetween(firstTs, readyTs),
            replayMs: parsed ? parsed.durationMs : msBetween(startTs, doneTs),
            totalMs: msBetween(firstTs, statsTs),
        },
        milestones,
        milestoneCount: Object.keys(milestones).length,
        versions,
        loadLines,
    };
}
const MISSING_LOG = Object.freeze({
    present: false,
    ERROR: null,
    WRITE_FAIL: null,
    GATE_EXC: null,
    terminal: null,
    replay: null,
    statsLine: null,
    timings: null,
    milestones: {},
    milestoneCount: 0,
    versions: [],
    loadLines: [],
});

function milestoneParity(jsLog, rustLog) {
    if (!jsLog || !rustLog || !jsLog.present || !rustLog.present) return null;
    const a = jsLog.milestones || {};
    const b = rustLog.milestones || {};
    const commonKeys = Object.keys(a).filter((k) => k in b).map(Number).sort((x, y) => x - y);
    const mismatches = [];
    for (const k of commonKeys) {
        if (a[k][0] !== b[k][0] || a[k][1] !== b[k][1]) {
            mismatches.push({ tick: k, js: a[k], rust: b[k] });
        }
    }
    return {
        common: commonKeys.length,
        diffs: mismatches.length,
        mismatches: mismatches.slice(0, 5),
        jsCount: Object.keys(a).length,
        rustCount: Object.keys(b).length,
    };
}

function normalizeStatsLine(line) {
    if (!line) return null;
    // Strip leading timestamp/level/engine/experiment id prefix.
    const idx = line.indexOf('收益统计已写入');
    return idx >= 0 ? line.slice(idx).trim() : line.trim();
}

function normalizeReplayMetrics(m) {
    if (!m) return null;
    const { observation, ...rest } = m;
    return rest;
}

// ── Run summarization ───────────────────────────────────────────────────────
function summarizeRun(runSpec, opts = {}) {
    const warnings = [];
    const errors = [];
    const paths = runSpec.paths || {};
    const requireExplicit = !!runSpec._explicit;
    let exact = null;
    let diag = null;
    try {
        exact = loadCompare({
            comparePath: paths.exactCompare,
            jsExportPath: paths.jsExport,
            rustExportPath: paths.rustExport,
            diag: false,
            maxDiffs: opts.exactMaxDiffs || 60000,
            requireExplicit,
        });
    } catch (e) {
        errors.push(`exact: ${e.message}`);
    }
    try {
        diag = loadCompare({
            comparePath: paths.diagCompare,
            jsExportPath: paths.jsExport,
            rustExportPath: paths.rustExport,
            diag: true,
            maxDiffs: opts.diagMaxDiffs || 500,
            requireExplicit,
        });
    } catch (e) {
        errors.push(`diag: ${e.message}`);
    }
    if (exact && exact.missing && exact.reason) warnings.push(`exact: ${exact.reason}`);
    if (diag && diag.missing && diag.reason) warnings.push(`diag: ${diag.reason}`);

    let jsLog = MISSING_LOG;
    let rustLog = MISSING_LOG;
    for (const [side, p] of [['js', paths.jsLog], ['rust', paths.rustLog]]) {
        if (!p) {
            warnings.push(`${side} 日志路径未提供`);
            continue;
        }
        if (!fs.existsSync(p)) {
            if (requireExplicit) errors.push(`${side} 日志不存在: ${p}`);
            else warnings.push(`${side} 日志不存在: ${p}`);
            continue;
        }
        const parsed = parseLog(fs.readFileSync(p, 'utf8'), side);
        if (side === 'js') jsLog = parsed;
        else rustLog = parsed;
    }
    const logsPresent = !!(jsLog.present && rustLog.present);
    const countsOk = logsPresent && jsLog.ERROR === 0 && jsLog.WRITE_FAIL === 0 && jsLog.GATE_EXC === 0
        && rustLog.ERROR === 0 && rustLog.WRITE_FAIL === 0 && rustLog.GATE_EXC === 0;
    const terminalOk = logsPresent && jsLog.terminal === 'completed' && rustLog.terminal === 'completed';
    const completeness = {
        js: logsPresent ? { ERROR: jsLog.ERROR, WRITE_FAIL: jsLog.WRITE_FAIL, GATE_EXC: jsLog.GATE_EXC, terminal: jsLog.terminal } : null,
        rust: logsPresent ? { ERROR: rustLog.ERROR, WRITE_FAIL: rustLog.WRITE_FAIL, GATE_EXC: rustLog.GATE_EXC, terminal: rustLog.terminal } : null,
        countsOk,
        terminalOk,
        ok: countsOk && terminalOk,
    };
    if (logsPresent && !countsOk) warnings.push('完整性三条非全 0');
    if (logsPresent && !terminalOk) warnings.push(`terminal 非 completed（js=${jsLog.terminal} rust=${rustLog.terminal}）`);

    const hasExact = !!(exact && !exact.missing);
    const hasDiag = !!(diag && !diag.missing);
    const diagEqual = hasDiag && diag.equal === true && diag.diffCount === 0;
    let exactOk = false;
    if (hasExact) {
        if (exact.equal === true && exact.diffCount === 0) exactOk = true;
        else if (exact.diffCount > 0 && exact.attribution.complete && exact.attribution.semanticCount === 0) exactOk = true;
    }

    let verdict;
    if (errors.length > 0) verdict = 'INCOMPLETE';
    else if (!hasExact || !hasDiag || !logsPresent) verdict = 'INCOMPLETE';
    else if (!diagEqual) verdict = 'FAIL_SEMANTIC_DIFF';
    else if (!completeness.ok) verdict = 'FAIL_COMPLETENESS';
    else if (!exactOk) verdict = 'FAIL_EXACT_NONVOLATILE';
    else verdict = 'PASS_DIAG_EQUAL';

    const milestones = milestoneParity(jsLog, rustLog);
    if (milestones && milestones.diffs > 0) warnings.push(`回放里程碑 diffs=${milestones.diffs}`);
    const versionsMatch = logsPresent && jsLog.versions.length > 0 && rustLog.versions.length > 0
        ? JSON.stringify(jsLog.versions) === JSON.stringify(rustLog.versions)
        : null;
    if (logsPresent && versionsMatch === false) warnings.push(`版本 token 不一致（js=${jsLog.versions.join(',')} rust=${rustLog.versions.join(',')}）`);
    const statsMatch = logsPresent && jsLog.statsLine && rustLog.statsLine
        ? normalizeStatsLine(jsLog.statsLine) === normalizeStatsLine(rustLog.statsLine)
        : null;
    const metricsMatch = logsPresent && jsLog.replay && rustLog.replay && jsLog.replay.metrics && rustLog.replay.metrics
        ? JSON.stringify(normalizeReplayMetrics(jsLog.replay.metrics)) === JSON.stringify(normalizeReplayMetrics(rustLog.replay.metrics))
        : null;

    return {
        id: runSpec.id,
        kind: runSpec.kind || null,
        window: runSpec.window || null,
        caseCollectionId: runSpec.caseCollectionId || null,
        meta: runSpec.meta || null,
        paths: paths,
        exact: hasExact ? exact : { missing: true, reason: exact ? exact.reason : 'exact 未计算' },
        diag: hasDiag ? diag : { missing: true, reason: diag ? diag.reason : 'diag 未计算' },
        completeness,
        timings: {
            js: jsLog.present ? jsLog.timings : null,
            rust: rustLog.present ? rustLog.timings : null,
        },
        milestones: {
            jsCount: jsLog.milestoneCount || 0,
            rustCount: rustLog.milestoneCount || 0,
            parity: milestones,
        },
        versions: { js: jsLog.versions || [], rust: rustLog.versions || [], match: versionsMatch },
        observability: {
            statsMatch,
            metricsMatch,
            statsLine: logsPresent ? { js: jsLog.statsLine, rust: rustLog.statsLine } : null,
            replay: logsPresent ? {
                js: jsLog.replay ? { durationMs: jsLog.replay.durationMs, metrics: jsLog.replay.metrics } : null,
                rust: rustLog.replay ? { durationMs: rustLog.replay.durationMs, metrics: rustLog.replay.metrics } : null,
            } : null,
        },
        verdict,
        warnings,
        errors,
    };
}

function summarizeAll(runSpecs, opts = {}) {
    const runs = runSpecs.map((r) => summarizeRun(r, opts));
    const verdictCounts = {};
    for (const r of runs) verdictCounts[r.verdict] = (verdictCounts[r.verdict] || 0) + 1;
    const passed = runs.filter((r) => r.verdict === 'PASS_DIAG_EQUAL').length;
    const fail = runs.filter((r) => String(r.verdict).startsWith('FAIL')).length;
    const incomplete = runs.filter((r) => r.verdict === 'INCOMPLETE').length;
    return {
        schemaVersion: 1,
        generatedAt: new Date().toISOString(),
        scope: 'M2 Gate 2 multi-window parity EVIDENCE SUMMARY (prep; does not mark Gate 2 complete)',
        targetCommit: opts.targetCommit || null,
        source: opts.source || null,
        runs,
        summary: {
            total: runs.length,
            passed,
            fail,
            incomplete,
            verdictCounts,
            diagEqual: runs.filter((r) => r.diag && !r.diag.missing && r.diag.equal && r.diag.diffCount === 0).length,
            exactVolatileOnly: runs.filter((r) => r.exact && !r.exact.missing && r.exact.diffCount > 0
                && r.exact.attribution.complete && r.exact.attribution.semanticCount === 0).length,
            exactEqual: runs.filter((r) => r.exact && !r.exact.missing && r.exact.equal).length,
            completenessAllOk: runs.length > 0 && runs.every((r) => r.completeness.ok === true),
            semanticParityAll: runs.length > 0 && runs.every((r) => r.diag && !r.diag.missing && r.diag.equal && r.diag.diffCount === 0),
        },
        notes: [...EVIDENCE_NOTES],
        gate2Complete: false,
    };
}

// ── Input plumbing ──────────────────────────────────────────────────────────
function loadSpecRuns(specFile) {
    const dir = path.dirname(path.resolve(specFile));
    const spec = readJson(specFile);
    if (!isPlainObject(spec) || !Array.isArray(spec.runs)) throw new Error('spec 须为 {runs:[...]}');
    const runs = spec.runs.map((r, i) => {
        if (!isPlainObject(r) || !r.id) throw new Error(`spec.runs[${i}] 缺少 id`);
        const p = r.paths || {};
        const resolve = (v) => (v ? (path.isAbsolute(v) ? v : path.resolve(dir, v)) : null);
        return {
            id: String(r.id),
            kind: r.kind || null,
            window: r.window || null,
            caseCollectionId: r.caseCollectionId || null,
            meta: r.meta || null,
            paths: {
                jsExport: resolve(p.jsExport),
                rustExport: resolve(p.rustExport),
                jsLog: resolve(p.jsLog),
                rustLog: resolve(p.rustLog),
                exactCompare: resolve(p.exactCompare),
                diagCompare: resolve(p.diagCompare),
            },
            _explicit: true,
        };
    });
    return {
        runs,
        targetCommit: spec.targetCommit || null,
        source: { spec: path.resolve(specFile) },
    };
}

function discoverRunsFromManifest(manifestFile, runsDir, targetIds) {
    const manifest = readJson(manifestFile);
    const targets = (manifest.targets || []).filter((t) => !targetIds || targetIds.length === 0 || targetIds.includes(t.id));
    const dir = path.resolve(runsDir);
    const pick = (cands) => cands.find((f) => fs.existsSync(path.join(dir, f))) || null;
    const runs = [];
    for (const t of targets) {
        const jsExport = pick([`m2mw-${t.id}-js.json`]);
        const rustBase = pick([`m2mw-${t.id}-rust.json`, `m2mw-${t.id}-rustfrozen.json`, `m2mw-${t.id}-rustwarm.json`]);
        const rustStem = rustBase ? rustBase.replace(/\.json$/, '') : null;
        const jsLog = pick([`m2mw-${t.id}-js.out`, `m2mw-${t.id}-js.log`]);
        const rustLog = rustStem
            ? pick([`${rustStem}.out`, `${rustStem}.log`, `m2mw-${t.id}-rustfrozen.out`, `m2mw-${t.id}-rustwarm.out`, `m2mw-${t.id}-rust.out`])
            : pick([`m2mw-${t.id}-rust.out`, `m2mw-${t.id}-rustfrozen.out`, `m2mw-${t.id}-rustwarm.out`]);
        const exactCompare = pick([`m2mw-${t.id}-cmp-exact.json`]);
        const diagCompare = pick([`m2mw-${t.id}-cmp-diag.json`]);
        const paths = {};
        if (jsExport) paths.jsExport = path.join(dir, jsExport);
        if (rustBase) paths.rustExport = path.join(dir, rustBase);
        if (jsLog) paths.jsLog = path.join(dir, jsLog);
        if (rustLog) paths.rustLog = path.join(dir, rustLog);
        if (exactCompare) paths.exactCompare = path.join(dir, exactCompare);
        if (diagCompare) paths.diagCompare = path.join(dir, diagCompare);
        runs.push({
            id: t.id,
            kind: t.kind || null,
            window: t.window || null,
            caseCollectionId: t.caseCollectionId || null,
            meta: { title: t.title || t.id, baseExperimentId: t.baseExperimentId, strategyId: manifest.defaults && manifest.defaults.strategyId },
            paths,
            _explicit: false,
        });
    }
    return { runs, targetCommit: null, source: { manifest: path.resolve(manifestFile), runsDir: dir } };
}

function formatSummaryText(ev) {
    const lines = [];
    lines.push(`M2 multi-window parity evidence | targetCommit=${ev.targetCommit || '-'} | runs=${ev.summary.total} passed=${ev.summary.passed} fail=${ev.summary.fail} incomplete=${ev.summary.incomplete}`);
    for (const r of ev.runs) {
        const ex = r.exact && !r.exact.missing ? `exact diff=${r.exact.diffCount}${r.exact.attribution.complete ? ` (volatile=${r.exact.attribution.volatileCount}, semantic=${r.exact.attribution.semanticCount})` : ' (attribution truncated)'}` : 'exact MISSING';
        const dg = r.diag && !r.diag.missing ? `diag diff=${r.diag.diffCount}` : 'diag MISSING';
        const cp = r.completeness.ok === true ? 'completeness=0/0/0' : `completeness=${r.completeness.js ? `${r.completeness.js.ERROR}/${r.completeness.js.WRITE_FAIL}/${r.completeness.js.GATE_EXC}` : '?'}/${r.completeness.rust ? `${r.completeness.rust.ERROR}/${r.completeness.rust.WRITE_FAIL}/${r.completeness.rust.GATE_EXC}` : '?'}`;
        const mp = r.milestones.parity ? `milestones=${r.milestones.parity.diffs}/${r.milestones.parity.common}` : 'milestones=-';
        lines.push(`  ${r.id}: ${r.verdict} | ${ex} | ${dg} | ${cp} | ${mp}`);
        for (const w of r.warnings || []) lines.push(`    ⚠ ${w}`);
    }
    lines.push('NOTE: prep evidence only — does NOT mark M2-T9 / M2 Gate 2 complete.');
    return lines.join('\n');
}

function parseArgs(argv) {
    const o = {
        spec: null,
        manifest: null,
        runsDir: null,
        targetIds: [],
        out: null,
        dry: false,
        json: false,
        exactMaxDiffs: 60000,
        diagMaxDiffs: 500,
        targetCommit: null,
        requirePass: false,
        help: false,
    };
    const take = (i, a) => {
        if (i + 1 >= argv.length) throw new Error(`缺参数值: ${a}`);
        return argv[i + 1];
    };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--spec') { o.spec = path.resolve(take(i, a)); i++; }
        else if (a === '--manifest') { o.manifest = path.resolve(take(i, a)); i++; }
        else if (a === '--runs-dir') { o.runsDir = path.resolve(take(i, a)); i++; }
        else if (a === '--target') { o.targetIds.push(...String(take(i, a)).split(',').map((s) => s.trim()).filter(Boolean)); i++; }
        else if (a === '--out') { o.out = path.resolve(take(i, a)); i++; }
        else if (a === '--exact-max-diffs') { o.exactMaxDiffs = Number(take(i, a)); i++; }
        else if (a === '--diag-max-diffs') { o.diagMaxDiffs = Number(take(i, a)); i++; }
        else if (a === '--target-commit') { o.targetCommit = String(take(i, a)).trim(); i++; }
        else if (a === '--dry') o.dry = true;
        else if (a === '--json') o.json = true;
        else if (a === '--require-pass') o.requirePass = true;
        else if (a === '--help' || a === '-h') o.help = true;
        else throw new Error(`未知参数: ${a}`);
    }
    if (o.spec && (o.manifest || o.runsDir)) throw new Error('--spec 与 --manifest/--runs-dir 互斥');
    if (!o.spec && !(o.manifest && o.runsDir)) throw new Error('须提供 --spec <json> 或 --manifest <json> --runs-dir <dir>');
    for (const [name, v] of [['--exact-max-diffs', o.exactMaxDiffs], ['--diag-max-diffs', o.diagMaxDiffs]]) {
        if (!Number.isInteger(v) || v < 1) throw new Error(`${name} 须为正整数`);
    }
    return o;
}

function runFromArgs(opts) {
    const loaded = opts.spec
        ? loadSpecRuns(opts.spec)
        : discoverRunsFromManifest(opts.manifest, opts.runsDir, opts.targetIds);
    if (loaded.runs.length === 0) throw new Error('没有可汇总的 runs（目标过滤后为空）');
    const ev = summarizeAll(loaded.runs, {
        targetCommit: opts.targetCommit || loaded.targetCommit || null,
        source: loaded.source,
        exactMaxDiffs: opts.exactMaxDiffs,
        diagMaxDiffs: opts.diagMaxDiffs,
    });
    if (opts.out && !opts.dry) {
        fs.mkdirSync(path.dirname(opts.out), { recursive: true });
        fs.writeFileSync(opts.out, JSON.stringify(ev, null, 1));
    }
    return ev;
}

function main() {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
        console.log('用法: node scripts/rust-parity/summarize-m2-multiwindow-parity.cjs (--spec <json> | --manifest <json> --runs-dir <dir>) [--target id,...] [--out <evidence.json>] [--dry] [--json] [--exact-max-diffs N] [--diag-max-diffs N] [--target-commit sha] [--require-pass]');
        return 0;
    }
    const ev = runFromArgs(opts);
    if (opts.json) console.log(JSON.stringify(ev, null, 1));
    else console.log(formatSummaryText(ev));
    if (opts.requirePass && ev.runs.some((r) => r.verdict !== 'PASS_DIAG_EQUAL')) return 1;
    return 0;
}

module.exports = {
    DIAG_EXTRA_IGNORES,
    DIAG_IGNORES,
    EVIDENCE_NOTES,
    attributeCompareResult,
    normalizeCompareResult,
    computeCompare,
    loadCompare,
    parseLog,
    parseReplayLine,
    milestoneParity,
    summarizeRun,
    summarizeAll,
    loadSpecRuns,
    discoverRunsFromManifest,
    formatSummaryText,
    parseArgs,
    runFromArgs,
    _internal: { isVolatilePath, normalizeGroupPath, normalizeMatchPath, normalizeStatsLine, normalizeReplayMetrics },
};

if (require.main === module) {
    try {
        process.exitCode = main();
    } catch (e) {
        console.error(`FATAL: ${e && e.message ? e.message : e}`);
        process.exitCode = 2;
    }
}
