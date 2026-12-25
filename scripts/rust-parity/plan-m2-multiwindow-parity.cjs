#!/usr/bin/env node
// M2 Gate 2 multi-window JS↔Rust backtest parity planner (PREP TOOL; zero external deps).
//
// Reads a manifest of parity targets (windows / golden-dog case collections), validates
// same-window/same-pack/same-mode pair constraints, emits exact clone commands using the
// existing `scripts/clone-experiment.cjs` (+ `scripts/tmp-mm-set-window.cjs` when the base
// window differs), and can optionally (182 only) run small read-only DB checks or create
// new stopped backtest rows.
//
// SAFETY:
//   - Default = pure dry-run: zero DB, zero network, zero writes, zero child processes.
//   - --check-db: read-only small queries (base/existing rows, m2mw-* name collisions,
//     running backtest count). Requires repo node_modules + config/.env (182).
//   - --commit: creates ONLY new backtest/stopped rows by invoking the existing clone
//     tool. NEVER edits/deletes existing experiment rows; NEVER creates live/virtual rows.
//     Case-collection targets are rejected (case data-source switch is a manual step).
//   - Never prints secrets.
//
// Usage (repo root):
//   node scripts/rust-parity/plan-m2-multiwindow-parity.cjs [--manifest <json>]
//        [--target <id,id,...>] [--side js,rustWarm,rustFrozen] [--run-tag <tag>]
//        [--check-db] [--commit] [--dry] [--json] [--out <file>] [--help]
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_MANIFEST = path.join(__dirname, 'm2-multiwindow-manifest.json');
const REQUIRED_SIDES = Object.freeze(['js', 'rustWarm', 'rustFrozen']);
const SIDE_SUFFIX = Object.freeze({ js: 'js', rustWarm: 'rustwarm', rustFrozen: 'rustfrozen' });
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const TAG_RE = /^[A-Za-z0-9._-]+$/;
const FORBIDDEN_CLONE_ARGS = new Set(['--mode', '--no-gates', '--executor', '--reuse-wallet', '--pack', '--gmgn-prebuy']);

function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function isIso(s) {
    return typeof s === 'string' && Number.isFinite(Date.parse(s));
}
function cloneJson(v) {
    return JSON.parse(JSON.stringify(v));
}
function sortKeysDeep(v) {
    if (Array.isArray(v)) return v.map(sortKeysDeep);
    if (v && typeof v === 'object') {
        const out = {};
        for (const k of Object.keys(v).sort()) out[k] = sortKeysDeep(v[k]);
        return out;
    }
    return v;
}
function stripForPairCompare(cfg) {
    const c = cloneJson(cfg || {});
    delete c.name;
    delete c.description;
    delete c.strategyResolved;
    return c;
}
function configsEqualForPair(a, b) {
    return JSON.stringify(sortKeysDeep(stripForPairCompare(a))) === JSON.stringify(sortKeysDeep(stripForPairCompare(b)));
}
function extractRowView(row) {
    const cfg = (row && row.config) || {};
    const bt = (cfg.backtest && typeof cfg.backtest === 'object') ? cfg.backtest : {};
    const pt = cfg.pointTypes && typeof cfg.pointTypes === 'object' ? cfg.pointTypes : null;
    return {
        id: row.id,
        name: row.experiment_name,
        status: row.status,
        tradingMode: row.trading_mode,
        bt,
        pack: cfg.strategyId || null,
        platform: cfg.platform || null,
        pointTypesActive: pt && pt.active ? Object.keys(pt.active).filter((k) => pt.active[k] === true) : null,
        config: cfg,
    };
}
function windowMatches(bt, win) {
    return !!bt && !!win && bt.startTime === win.start && bt.endTime === win.end;
}
function btHasCase(bt, collectionId) {
    return !!bt && String(bt.caseCollectionId || '') === String(collectionId || '');
}
function normalizeSideRef(raw, label) {
    if (raw == null) return null;
    if (typeof raw === 'string') {
        if (!UUID_RE.test(raw)) throw new Error(`${label} 不是合法 uuid: ${raw}`);
        return { id: raw };
    }
    if (isPlainObject(raw)) {
        if (!UUID_RE.test(String(raw.id || ''))) throw new Error(`${label}.id 不是合法 uuid: ${raw.id}`);
        return { ...raw, id: raw.id };
    }
    throw new Error(`${label} 须为 uuid 字符串或 {id} 对象`);
}

// ── Manifest normalization/validation (pure) ────────────────────────────────
function normalizeManifest(raw) {
    if (!isPlainObject(raw)) throw new Error('manifest 须为 JSON 对象');
    if (raw.schemaVersion !== 1) throw new Error(`manifest.schemaVersion 仅支持 1（实际 ${raw.schemaVersion}）`);
    const d = raw.defaults && typeof raw.defaults === 'object' ? raw.defaults : {};
    const tradingMode = d.tradingMode || 'backtest';
    if (tradingMode !== 'backtest') throw new Error(`defaults.tradingMode 必须为 backtest（严禁 live/virtual）：${tradingMode}`);
    if (typeof d.platform !== 'string' || !d.platform) throw new Error('defaults.platform 必填');
    if (d.strategyId != null && !UUID_RE.test(d.strategyId)) throw new Error(`defaults.strategyId 非法 uuid: ${d.strategyId}`);
    if (d.cloneTool != null && d.cloneTool !== 'scripts/clone-experiment.cjs') {
        throw new Error(`defaults.cloneTool 必须为 scripts/clone-experiment.cjs（沿用既有克隆工具）：${d.cloneTool}`);
    }
    if (d.setWindowTool != null && d.setWindowTool !== 'scripts/tmp-mm-set-window.cjs') {
        throw new Error(`defaults.setWindowTool 必须为 scripts/tmp-mm-set-window.cjs：${d.setWindowTool}`);
    }
    if (!Array.isArray(raw.targets) || raw.targets.length === 0) throw new Error('manifest.targets 须为非空数组');

    const seenIds = new Set();
    const seenExisting = new Map();
    const targets = [];
    for (const t of raw.targets) {
        if (!isPlainObject(t)) throw new Error('target 须为对象');
        const id = String(t.id || '');
        if (!ID_RE.test(id)) throw new Error(`target.id 非法（须 ^[a-z0-9][a-z0-9-]*$）：${id}`);
        if (seenIds.has(id)) throw new Error(`target.id 重复: ${id}`);
        seenIds.add(id);
        const kind = t.kind;
        if (kind !== 'window' && kind !== 'case') throw new Error(`target ${id}: kind 须为 window|case（实际 ${kind}）`);
        if (!UUID_RE.test(String(t.baseExperimentId || ''))) {
            throw new Error(`target ${id}: baseExperimentId 须为合法 uuid（${t.baseExperimentId}）`);
        }
        let window = null;
        let caseCollectionId = null;
        if (kind === 'window') {
            if (!isPlainObject(t.window) || !isIso(t.window.start) || !isIso(t.window.end)) {
                throw new Error(`target ${id}: window 须含 ISO start/end`);
            }
            if (Date.parse(t.window.end) <= Date.parse(t.window.start)) {
                throw new Error(`target ${id}: window.end 必须晚于 start`);
            }
            window = { start: t.window.start, end: t.window.end };
            if (t.caseCollectionId) throw new Error(`target ${id}: window 目标不得同时带 caseCollectionId`);
        } else {
            if (!UUID_RE.test(String(t.caseCollectionId || ''))) {
                throw new Error(`target ${id}: case 目标须带合法 caseCollectionId`);
            }
            caseCollectionId = String(t.caseCollectionId);
            if (t.window) throw new Error(`target ${id}: case 目标不得同时带 window`);
        }
        const platform = t.platform || d.platform;
        if (typeof platform !== 'string' || !platform) throw new Error(`target ${id}: platform 非法`);
        const expectedStrategyId = t.strategyId || d.strategyId || null;
        if (expectedStrategyId != null && !UUID_RE.test(expectedStrategyId)) {
            throw new Error(`target ${id}: strategyId 非法 uuid`);
        }
        const requiredSides = Array.isArray(t.requiredSides) ? t.requiredSides : [...REQUIRED_SIDES];
        if (requiredSides.length === 0) throw new Error(`target ${id}: requiredSides 不得为空`);
        for (const s of requiredSides) {
            if (!SIDE_SUFFIX[s]) throw new Error(`target ${id}: 未知 requiredSides 项 ${s}`);
        }
        if (new Set(requiredSides).size !== requiredSides.length) throw new Error(`target ${id}: requiredSides 重复`);

        const existingRaw = t.existing && typeof t.existing === 'object' ? t.existing : {};
        const existing = {};
        const sideIds = new Set();
        for (const s of REQUIRED_SIDES) {
            if (existingRaw[s] == null) continue;
            const ref = normalizeSideRef(existingRaw[s], `target ${id}.existing.${s}`);
            if (ref.id === t.baseExperimentId) {
                throw new Error(`target ${id}: existing.${s} 不得等于基底实验 id（避免复用模板行作对拍结果）`);
            }
            if (sideIds.has(ref.id)) throw new Error(`target ${id}: JS/Rust 对拍必须是不同实验行（重复 id ${ref.id}）`);
            sideIds.add(ref.id);
            if (seenExisting.has(ref.id)) {
                throw new Error(`existing 实验 id ${ref.id} 被多个 target 复用（${seenExisting.get(ref.id)} / ${id}）`);
            }
            seenExisting.set(ref.id, id);
            existing[s] = ref;
        }
        if (Array.isArray(t.cloneArgs)) {
            for (const a of t.cloneArgs) {
                if (typeof a !== 'string') throw new Error(`target ${id}: cloneArgs 项须为字符串`);
                if (FORBIDDEN_CLONE_ARGS.has(a)) throw new Error(`target ${id}: cloneArgs 禁止 ${a}（只允许 backtest 克隆）`);
            }
        }
        if (t.notes != null && !Array.isArray(t.notes)) throw new Error(`target ${id}: notes 须为数组`);
        targets.push({
            id,
            title: t.title || id,
            kind,
            window,
            caseCollectionId,
            platform,
            baseExperimentId: t.baseExperimentId,
            expectedStrategyId,
            strategyPack: d.strategyPack || null,
            cacheScope: t.cacheScope || null,
            cache: t.cache || null,
            expected: t.expected || null,
            estimated: t.estimated || null,
            existing,
            observedExisting: t.observedExisting || null,
            requiredSides,
            cloneArgs: Array.isArray(t.cloneArgs) ? t.cloneArgs.slice() : [],
            status: t.status || null,
            notes: Array.isArray(t.notes) ? t.notes.slice() : [],
        });
    }

    // Deterministic planned-name uniqueness (using placeholder tag).
    const nameOwners = new Map();
    for (const t of targets) {
        for (const s of t.requiredSides) {
            if (t.existing[s]) continue;
            const n = plannedName(t.id, s, 'TAG');
            if (nameOwners.has(n)) throw new Error(`计划实验名冲突: ${n}`);
            nameOwners.set(n, `${t.id}.${s}`);
        }
    }
    if (raw.targets.some((t) => t && t.id === 'wp' && t.kind !== 'window')) {
        throw new Error('wp 目标必须为 window kind');
    }
    return { schemaVersion: 1, scope: raw.scope || '', generatedAt: raw.generatedAt || null, defaults: { ...d, tradingMode, platform: d.platform }, targets };
}

function plannedName(targetId, side, runTag) {
    return `m2mw-${targetId}-${SIDE_SUFFIX[side]}-${runTag}`;
}
function defaultRunTag(now = new Date()) {
    const iso = now.toISOString(); // 2026-12-25T04:30:00.000Z
    return iso.slice(0, 19).replace(/[-:]/g, '') + 'Z';
}

// ── Pure planning ───────────────────────────────────────────────────────────
function baseWindowHintFor(target, defaults) {
    const dbw = defaults && defaults.defaultBaseWindow;
    if (dbw && target.baseExperimentId === defaults.defaultBaseExperimentId) {
        return { start: dbw.start, end: dbw.end };
    }
    return null;
}

function buildCloneStep(target, side, runTag, defaults, baseWindow) {
    const name = plannedName(target.id, side, runTag);
    const desc = `M2 multi-window parity ${target.id}/${side} (${runTag}) cloned from ${target.baseExperimentId}`;
    const cloneArgv = [
        defaults.cloneTool || 'scripts/clone-experiment.cjs',
        '--src', target.baseExperimentId,
        '--name', name,
        '--desc', desc,
        ...target.cloneArgs,
    ];
    const needsSetWindow = target.kind === 'window' && !!baseWindow
        && !(baseWindow.start === target.window.start && baseWindow.end === target.window.end);
    const postClone = [];
    if (target.kind === 'window' && needsSetWindow) {
        const setArgv = [
            defaults.setWindowTool || 'scripts/tmp-mm-set-window.cjs',
            '<NEW_ID>', target.window.start, target.window.end, name, desc,
        ];
        postClone.push({
            tool: defaults.setWindowTool || 'scripts/tmp-mm-set-window.cjs',
            argv: setArgv,
            command: `node ${setArgv.map((a) => (a.includes(' ') ? JSON.stringify(a) : a)).join(' ')}`,
        });
    }
    return {
        side,
        name,
        clone: {
            tool: defaults.cloneTool || 'scripts/clone-experiment.cjs',
            argv: cloneArgv,
            command: `node ${cloneArgv.map((a) => (a.includes(' ') ? JSON.stringify(a) : a)).join(' ')}`,
        },
        postClone,
        commitSupported: target.kind === 'window',
        commitBlockedReason: target.kind === 'case'
            ? 'case 通道需要设置 backtest.caseCollectionId 并移除时间窗；既有 clone-experiment.cjs 不支持，--commit 拒绝 case 目标（先手工建 case 模板基底再更新 manifest）'
            : null,
    };
}

function buildPlanFromManifest(manifest, opts = {}) {
    const runTag = opts.runTag || defaultRunTag(opts.now || new Date());
    if (!TAG_RE.test(runTag)) throw new Error(`runTag 非法（须 ^[A-Za-z0-9._-]+$）：${runTag}`);
    const targetFilter = opts.targetIds && opts.targetIds.length ? new Set(opts.targetIds) : null;
    if (targetFilter) {
        for (const id of targetFilter) {
            if (!manifest.targets.find((t) => t.id === id)) throw new Error(`未知 --target: ${id}`);
        }
    }
    const sideFilter = opts.sides && opts.sides.length ? new Set(opts.sides) : null;
    if (sideFilter) {
        for (const s of sideFilter) if (!SIDE_SUFFIX[s]) throw new Error(`未知 --side: ${s}`);
    }
    const errors = [];
    const warnings = [];
    const targets = [];
    for (const t of manifest.targets) {
        if (targetFilter && !targetFilter.has(t.id)) continue;
        const tErrors = [];
        const tWarnings = [];
        const baseWin = baseWindowHintFor(t, manifest.defaults);
        const pendingSides = t.requiredSides.filter((s) => !t.existing[s]);
        const sidesToPlan = pendingSides.filter((s) => !sideFilter || sideFilter.has(s));
        const steps = [];
        for (const s of sidesToPlan) {
            steps.push(buildCloneStep(t, s, runTag, manifest.defaults, baseWin));
        }
        const commitSupported = t.kind === 'window';
        if (!commitSupported && pendingSides.length > 0) {
            tWarnings.push('case 目标：clone 通道需手工切换数据源；--commit 将拒绝该目标（dry-run 仅列计划）');
        }
        if (pendingSides.length === 0) {
            tWarnings.push('所有 requiredSides 已有 existing 行；无需新建实验行');
        }
        const tp = {
            id: t.id,
            title: t.title,
            kind: t.kind,
            window: t.window,
            caseCollectionId: t.caseCollectionId,
            platform: t.platform,
            baseExperimentId: t.baseExperimentId,
            expectedStrategyId: t.expectedStrategyId,
            strategyPack: t.strategyPack,
            cacheScope: t.cacheScope,
            cache: t.cache,
            expected: t.expected,
            estimated: t.estimated,
            existing: cloneJson(t.existing),
            requiredSides: t.requiredSides,
            pendingSides,
            needsNewRows: pendingSides.length > 0,
            status: t.status,
            commitSupported,
            baseWindowHint: baseWin,
            steps,
            notes: t.notes,
            errors: tErrors,
            warnings: tWarnings,
        };
        targets.push(tp);
        for (const w of tWarnings) warnings.push(`${t.id}: ${w}`);
        for (const e of tErrors) errors.push(`${t.id}: ${e}`);
    }
    return {
        schemaVersion: 1,
        generatedAt: (opts.now || new Date()).toISOString(),
        runTag,
        mode: 'dry',
        scope: manifest.scope || '',
        versionGate: manifest.defaults.versionGate || null,
        targets,
        errors,
        warnings,
        dbCheck: null,
        ok: errors.length === 0,
        gate2Complete: false,
        note: 'PLAN ONLY — does not mark M2-T9 / M2 Gate 2 complete.',
    };
}

// ── DB analysis (pure over a snapshot) ──────────────────────────────────────
function analyzeWithDbSnapshot(plan, snapshot) {
    const out = cloneJson(plan);
    out.mode = 'db-check';
    out.dbCheck = {
        rowsChecked: snapshot.rowsById ? Object.keys(snapshot.rowsById).length : 0,
        m2mwNamesChecked: Array.isArray(snapshot.nameRows) ? snapshot.nameRows.length : 0,
        runningBacktests: snapshot.runningBacktests || [],
        errors: [],
        warnings: [],
    };
    const rowsById = snapshot.rowsById || {};
    const nameSet = new Map();
    for (const r of snapshot.nameRows || []) nameSet.set(r.experiment_name, r.id);
    const addErr = (id, msg) => {
        const t = out.targets.find((x) => x.id === id);
        if (t) t.errors.push(msg);
        out.dbCheck.errors.push(`${id}: ${msg}`);
    };
    const addWarn = (id, msg) => {
        const t = out.targets.find((x) => x.id === id);
        if (t) t.warnings.push(msg);
        out.dbCheck.warnings.push(`${id}: ${msg}`);
    };
    if ((snapshot.runningBacktests || []).length > 0) {
        addWarn('*', `DB 存在 running/initializing backtest（运行前必须为空）：${snapshot.runningBacktests.map((r) => `${r.id}:${r.experiment_name}`).join(', ')}`);
    }
    const rawCloneArgs = snapshot.cloneArgsById || {};

    for (const t of out.targets) {
        const baseRowRaw = rowsById[t.baseExperimentId];
        if (!baseRowRaw) {
            addErr(t.id, `基底实验不存在: ${t.baseExperimentId}`);
            continue;
        }
        const base = extractRowView(baseRowRaw);
        if (base.tradingMode !== 'backtest') addErr(t.id, `基底不是 backtest 模式: ${base.tradingMode}`);
        if (base.status === 'running' || base.status === 'initializing') addErr(t.id, `基底正在运行: ${base.status}`);
        if (base.platform !== t.platform) addErr(t.id, `基底 platform=${base.platform} ≠ 目标 ${t.platform}`);
        if (t.expectedStrategyId && base.pack !== t.expectedStrategyId) {
            addErr(t.id, `基底策略包 ${base.pack} ≠ 目标 ${t.expectedStrategyId}（同包约束）`);
        }
        let baseWindow = null;
        if (t.kind === 'window') {
            baseWindow = { start: base.bt.startTime || null, end: base.bt.endTime || null };
            if (!windowMatches(base.bt, t.window)) {
                if (base.bt.sourceExperimentId || base.bt.caseCollectionId) {
                    addErr(t.id, `基底窗口不匹配且不是时间窗通道（无法用 tmp-mm-set-window 改窗）`);
                } else {
                    addWarn(t.id, `基底窗口 ${baseWindow.start}~${baseWindow.end} ≠ 目标 ${t.window.start}~${t.window.end}；克隆后须按计划执行 tmp-mm-set-window`);
                }
            }
        } else {
            const baseIsCaseTemplate = btHasCase(base.bt, t.caseCollectionId);
            if (!baseIsCaseTemplate) {
                addWarn(t.id, 'case 目标基底不是该集合的 case 行（现有 clone 工具仅复制时间窗基底；须手工建 case 模板后才可克隆）');
            }
        }

        // Update per-step post-clone set-window decision using actual base window.
        if (t.kind === 'window' && baseWindow) {
            for (const step of t.steps) {
                const needs = !(baseWindow.start === t.window.start && baseWindow.end === t.window.end);
                step.postClone = needs ? [{
                    tool: (rawCloneArgs.setWindowTool || 'scripts/tmp-mm-set-window.cjs'),
                    argv: [
                        rawCloneArgs.setWindowTool || 'scripts/tmp-mm-set-window.cjs',
                        '<NEW_ID>', t.window.start, t.window.end, step.name,
                        `M2 multi-window parity ${t.id}/${step.side} (${out.runTag}) cloned from ${t.baseExperimentId}`,
                    ],
                    command: '',
                }] : [];
                for (const pc of step.postClone) {
                    pc.command = `node ${pc.argv.map((a) => (a.includes(' ') ? JSON.stringify(a) : a)).join(' ')}`;
                }
            }
        }

        // Existing reusable rows: existence / shape / pair consistency.
        const present = [];
        for (const side of REQUIRED_SIDES) {
            const ref = t.existing[side];
            if (!ref) continue;
            const rowRaw = rowsById[ref.id];
            if (!rowRaw) {
                addErr(t.id, `existing.${side} 实验不存在: ${ref.id}`);
                continue;
            }
            const row = extractRowView(rowRaw);
            present.push({ side, row });
            if (row.tradingMode !== 'backtest') addErr(t.id, `existing.${side} 不是 backtest: ${row.tradingMode}`);
            if (row.status === 'running' || row.status === 'initializing') {
                addErr(t.id, `existing.${side} 正在运行（不可复用）: ${row.id}`);
            }
            if (row.platform !== t.platform) addErr(t.id, `existing.${side} platform=${row.platform} ≠ ${t.platform}`);
            if (t.expectedStrategyId && row.pack !== t.expectedStrategyId) {
                addErr(t.id, `existing.${side} 策略包 ${row.pack} ≠ ${t.expectedStrategyId}（同包约束）`);
            }
            if (t.kind === 'window') {
                if (!windowMatches(row.bt, t.window)) {
                    addErr(t.id, `existing.${side} 窗口 ${row.bt.startTime}~${row.bt.endTime} ≠ 目标 ${t.window.start}~${t.window.end}`);
                }
            } else if (!btHasCase(row.bt, t.caseCollectionId)) {
                addErr(t.id, `existing.${side} caseCollectionId=${row.bt.caseCollectionId} ≠ 目标 ${t.caseCollectionId}`);
            }
        }
        if (present.length > 1) {
            for (let i = 1; i < present.length; i++) {
                if (!configsEqualForPair(present[0].row.config, present[i].row.config)) {
                    addErr(t.id, `existing.${present[0].side} 与 existing.${present[i].side} config 不一致（除 name/description/strategyResolved 外须逐键相同）`);
                }
            }
        }

        // Planned-name collisions.
        for (const step of t.steps) {
            if (nameSet.has(step.name)) {
                addErr(t.id, `计划实验名已存在（请换 --run-tag）: ${step.name} → ${nameSet.get(step.name)}`);
            }
        }
        if (t.kind === 'case' && t.pendingSides.length > 0) t.commitSupported = false;
    }

    out.errors = [];
    out.warnings = [];
    for (const t of out.targets) {
        for (const e of t.errors) out.errors.push(`${t.id}: ${e}`);
        for (const w of t.warnings) out.warnings.push(`${t.id}: ${w}`);
    }
    out.ok = out.errors.length === 0;
    return out;
}

// ── DB snapshot fetch (lazy require; small read-only queries) ───────────────
async function fetchDbSnapshot(manifest, plan) {
    const ROOT = REPO_ROOT;
    require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config/.env') });
    const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
    const db = dbManager.getClient();
    const ids = new Set();
    for (const t of plan.targets) {
        ids.add(t.baseExperimentId);
        for (const s of REQUIRED_SIDES) if (t.existing[s]) ids.add(t.existing[s].id);
    }
    const idList = [...ids];
    const rowsById = {};
    // Chunk .in to stay well under URL limits (<=50 per request).
    for (let i = 0; i < idList.length; i += 50) {
        const chunk = idList.slice(i, i + 50);
        const { data, error } = await db
            .from('experiments')
            .select('id,experiment_name,status,trading_mode,config')
            .in('id', chunk);
        if (error) throw new Error(`读取 experiments 失败: ${error.message}`);
        for (const r of data || []) rowsById[r.id] = r;
    }
    const { data: nameRows, error: nErr } = await db
        .from('experiments')
        .select('id,experiment_name,status')
        .like('experiment_name', 'm2mw-%')
        .limit(500);
    if (nErr) throw new Error(`读取 m2mw-* 名称冲突失败: ${nErr.message}`);
    const { data: running, error: rErr } = await db
        .from('experiments')
        .select('id,experiment_name,status')
        .eq('trading_mode', 'backtest')
        .in('status', ['running', 'initializing'])
        .limit(50);
    if (rErr) throw new Error(`读取 running backtest 失败: ${rErr.message}`);
    const cloneArgsById = {
        setWindowTool: manifest.defaults.setWindowTool || 'scripts/tmp-mm-set-window.cjs',
    };
    return { rowsById, nameRows: nameRows || [], runningBacktests: running || [], cloneArgsById };
}

// ── Commit (spawn existing clone tool + optional set-window; never delete) ──
function parseNewId(stdout) {
    const lines = String(stdout || '').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
        const m = lines[i].match(/^NEW_ID=([0-9a-f-]{36})$/i);
        if (m) return m[1];
    }
    return null;
}

function runNodeTool(argv, { cwd = REPO_ROOT } = {}) {
    const res = spawnSync(process.execPath, argv, { cwd, encoding: 'utf8', timeout: 120000 });
    return {
        ok: res.status === 0,
        status: res.status,
        stdout: res.stdout || '',
        stderr: res.stderr || '',
        error: res.error ? String(res.error.message || res.error) : null,
        argv,
    };
}

function commitPlan(plan, manifest, opts = {}) {
    const out = cloneJson(plan);
    out.mode = 'commit';
    out.created = [];
    out.commitErrors = [];
    const sideFilter = opts.sides && opts.sides.length ? new Set(opts.sides) : null;
    for (const t of out.targets) {
        const pending = t.pendingSides.filter((s) => !sideFilter || sideFilter.has(s));
        if (pending.length === 0) continue;
        if (t.kind !== 'window') {
            const msg = `${t.id}: case 目标不支持 --commit（须手工建 case 模板基底后更新 manifest）`;
            out.commitErrors.push(msg);
            t.errors.push(msg);
            continue;
        }
        if (t.errors.length > 0) {
            out.commitErrors.push(`${t.id}: 存在校验错误，拒绝克隆（先修复）`);
            continue;
        }
        for (const step of t.steps) {
            if (!pending.includes(step.side)) continue;
            const c = runNodeTool(step.clone.argv);
            if (!c.ok) {
                const msg = `${t.id}/${step.side}: clone 失败 rc=${c.status}: ${(c.stderr || c.stdout || c.error || '').trim().slice(0, 400)}`;
                out.commitErrors.push(msg);
                t.errors.push(msg);
                break;
            }
            const newId = parseNewId(c.stdout);
            if (!newId) {
                const msg = `${t.id}/${step.side}: clone 输出缺少 NEW_ID（未确认建行；请只读查 DB）`;
                out.commitErrors.push(msg);
                t.errors.push(msg);
                break;
            }
            let setWindow = null;
            let stepFailed = false;
            for (const pc of step.postClone || []) {
                const argv = pc.argv.map((a) => (a === '<NEW_ID>' ? newId : a));
                const r = runNodeTool(argv);
                setWindow = { ok: r.ok, status: r.status, command: `node ${argv.join(' ')}`, stdoutTail: r.stdout.trim().split('\n').slice(-2) };
                if (!r.ok || !r.stdout.includes('SET_WINDOW_OK')) {
                    const msg = `${t.id}/${step.side}: set-window 失败 rc=${r.status}: ${(r.stderr || r.stdout || r.error || '').trim().slice(0, 400)}（实验行 ${newId} 保留不删）`;
                    out.commitErrors.push(msg);
                    t.errors.push(msg);
                    stepFailed = true;
                }
            }
            out.created.push({
                targetId: t.id,
                side: step.side,
                id: newId,
                name: step.name,
                baseExperimentId: t.baseExperimentId,
                setWindow,
                note: 'row created stopped/backtest by clone-experiment.cjs; never deleted',
            });
            t.existing[step.side] = { id: newId };
            t.pendingSides = t.pendingSides.filter((s) => s !== step.side);
            t.needsNewRows = t.pendingSides.length > 0;
            if (stepFailed) break;
        }
    }
    out.errors = [];
    out.warnings = [];
    for (const t of out.targets) {
        for (const e of t.errors) out.errors.push(`${t.id}: ${e}`);
        for (const w of t.warnings) out.warnings.push(`${t.id}: ${w}`);
    }
    for (const e of out.commitErrors) out.errors.push(e);
    out.ok = out.errors.length === 0;
    if (out.dbCheck) out.dbCheck.errors = out.dbCheck.errors || [];
    out.gate2Complete = false;
    return out;
}

// Post-create read-only verification: new rows must be backtest/stopped/zero signals/trades
// and (for window targets) named + windowed as planned. Never deletes or repairs rows.
async function verifyCreatedRows(plan, manifest) {
    if (!plan.created || plan.created.length === 0) return plan;
    const out = plan;
    out.createdVerification = [];
    const ROOT = REPO_ROOT;
    require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config/.env') });
    const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
    const db = dbManager.getClient();
    const targetById = Object.fromEntries(out.targets.map((t) => [t.id, t]));
    for (const c of out.created) {
        const t = targetById[c.targetId];
        const errors = [];
        const { data: rows, error } = await db
            .from('experiments')
            .select('id,experiment_name,status,trading_mode,config')
            .eq('id', c.id)
            .limit(1);
        if (error) errors.push(`读取新行失败: ${error.message}`);
        else if (!rows || rows.length !== 1) errors.push('新行不在库');
        else {
            const row = rows[0];
            if (row.trading_mode !== 'backtest') errors.push(`trading_mode=${row.trading_mode} ≠ backtest`);
            if (row.status !== 'stopped') errors.push(`status=${row.status} ≠ stopped（新行应未启动）`);
            if (row.experiment_name !== c.name) errors.push(`name=${row.experiment_name} ≠ ${c.name}`);
            const bt = (row.config && row.config.backtest) || {};
            if (t && t.kind === 'window') {
                if (bt.startTime !== t.window.start || bt.endTime !== t.window.end) {
                    errors.push(`window=${bt.startTime}~${bt.endTime} ≠ ${t.window.start}~${t.window.end}`);
                }
            }
        }
        const sig = await db.from('strategy_signals').select('id', { count: 'exact', head: true }).eq('experiment_id', c.id);
        const trd = await db.from('trades').select('id', { count: 'exact', head: true }).eq('experiment_id', c.id);
        if (sig.error || trd.error) errors.push(`计数失败: ${(sig.error || trd.error).message}`);
        else if (Number(sig.count) !== 0 || Number(trd.count) !== 0) {
            errors.push(`新行已有数据（signals=${sig.count} trades=${trd.count}）`);
        }
        out.createdVerification.push({ targetId: c.targetId, side: c.side, id: c.id, ok: errors.length === 0, errors });
        for (const e of errors) {
            const msg = `${c.targetId}/${c.side}: 新行校验失败 ${c.id}: ${e}（行保留不删）`;
            out.commitErrors.push(msg);
            if (t) t.errors.push(msg);
        }
    }
    out.errors = [];
    for (const t of out.targets) for (const e of t.errors) out.errors.push(`${t.id}: ${e}`);
    for (const e of out.commitErrors) if (!out.errors.includes(e)) out.errors.push(e);
    out.ok = out.errors.length === 0;
    return out;
}

// ── CLI ─────────────────────────────────────────────────────────────────────
function parseArgs(argv) {
    const o = {
        manifest: DEFAULT_MANIFEST,
        targetIds: [],
        sides: null,
        runTag: null,
        json: false,
        out: null,
        dry: false,
        checkDb: false,
        commit: false,
        help: false,
    };
    const take = (i, a) => {
        if (i + 1 >= argv.length) throw new Error(`缺参数值: ${a}`);
        return argv[i + 1];
    };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--manifest') { o.manifest = path.resolve(take(i, a)); i++; }
        else if (a === '--target') { o.targetIds.push(...String(take(i, a)).split(',').map((s) => s.trim()).filter(Boolean)); i++; }
        else if (a === '--side') { o.sides = String(take(i, a)).split(',').map((s) => s.trim()).filter(Boolean); i++; }
        else if (a === '--run-tag') { o.runTag = String(take(i, a)).trim(); i++; }
        else if (a === '--out') { o.out = path.resolve(take(i, a)); i++; }
        else if (a === '--json') o.json = true;
        else if (a === '--dry') o.dry = true;
        else if (a === '--check-db') o.checkDb = true;
        else if (a === '--commit') o.commit = true;
        else if (a === '--help' || a === '-h') o.help = true;
        else throw new Error(`未知参数: ${a}`);
    }
    if (o.dry && o.commit) throw new Error('--dry 与 --commit 互斥');
    if (o.commit) o.checkDb = true;
    return o;
}

function formatPlanText(plan) {
    const lines = [];
    lines.push(`M2 multi-window parity PLAN (${plan.mode}) | runTag=${plan.runTag} | ok=${plan.ok} | gate2Complete=false`);
    lines.push(`targets=${plan.targets.length} needsNewRows=${plan.targets.filter((t) => t.needsNewRows).length}`);
    for (const t of plan.targets) {
        lines.push('');
        lines.push(`▶ ${t.id} [${t.kind}] ${t.title}`);
        lines.push(`  base=${t.baseExperimentId} platform=${t.platform} pack=${t.expectedStrategyId || '-'} cache=${t.cacheScope || '-'}`);
        if (t.kind === 'window') lines.push(`  window=${t.window.start} ~ ${t.window.end}`);
        else lines.push(`  caseCollectionId=${t.caseCollectionId}`);
        lines.push(`  required=${t.requiredSides.join(',')} pending=${t.pendingSides.join(',') || '(none)'} status=${t.status || '-'}`);
        for (const s of REQUIRED_SIDES) if (t.existing[s]) lines.push(`  existing.${s}=${t.existing[s].id}${t.existing[s].note ? ` (${t.existing[s].note})` : ''}`);
        for (const step of t.steps) {
            lines.push(`  [$ ${step.side}] ${step.name}${step.commitSupported ? '' : ' (COMMIT UNSUPPORTED)'}`);
            lines.push(`      ${step.clone.command}`);
            for (const pc of step.postClone || []) lines.push(`      ${pc.command}`);
            if (step.commitBlockedReason) lines.push(`      ! ${step.commitBlockedReason}`);
        }
        for (const n of t.notes || []) lines.push(`  · ${n}`);
        for (const w of t.warnings || []) lines.push(`  ⚠ ${w}`);
        for (const e of t.errors || []) lines.push(`  ✖ ${e}`);
    }
    if (plan.dbCheck) {
        lines.push('');
        lines.push(`DB check: rows=${plan.dbCheck.rowsChecked} m2mwNames=${plan.dbCheck.m2mwNamesChecked} runningBacktests=${plan.dbCheck.runningBacktests.length}`);
        for (const w of plan.dbCheck.warnings || []) lines.push(`  DB ⚠ ${w}`);
        for (const e of plan.dbCheck.errors || []) lines.push(`  DB ✖ ${e}`);
    }
    if (plan.createdVerification && plan.createdVerification.length) {
        lines.push('');
        lines.push('CREATED VERIFICATION (backtest/stopped/zero-signals):');
        for (const v of plan.createdVerification) {
            lines.push(`  ${v.targetId}/${v.side} ${v.id}: ${v.ok ? 'OK' : 'FAIL ' + v.errors.join('; ')}`);
        }
    }
    if (plan.created && plan.created.length) {
        lines.push('');
        lines.push('CREATED (kept; never delete):');
        for (const c of plan.created) lines.push(`  ${c.targetId}/${c.side} → ${c.id} ${c.name}${c.setWindow ? ` setWindow=${c.setWindow.ok}` : ''}`);
    }
    if (plan.warnings && plan.warnings.length) {
        lines.push('');
        lines.push('WARNINGS:');
        for (const w of plan.warnings) lines.push(`  ⚠ ${w}`);
    }
    if (plan.errors && plan.errors.length) {
        lines.push('');
        lines.push('ERRORS:');
        for (const e of plan.errors) lines.push(`  ✖ ${e}`);
    }
    return lines.join('\n');
}

function loadManifestFile(file) {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const normalized = normalizeManifest(raw);
    return { raw, manifest: normalized };
}

async function main() {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
        console.log('用法: node scripts/rust-parity/plan-m2-multiwindow-parity.cjs [--manifest <json>] [--target <id,...>] [--side js,rustWarm,rustFrozen] [--run-tag <tag>] [--check-db] [--commit] [--dry] [--json] [--out <file>]');
        return 0;
    }
    const { raw, manifest } = loadManifestFile(opts.manifest);
    let plan = buildPlanFromManifest(manifest, { runTag: opts.runTag, targetIds: opts.targetIds, sides: opts.sides });
    // Attach manifest defaults for DB stage (not serialized by default? keep internal helper).
    if (opts.checkDb) {
        const snapshot = await fetchDbSnapshot(manifest, plan);
        plan = analyzeWithDbSnapshot(plan, snapshot);
    }
    if (opts.commit) {
        if (!plan.ok) {
            // Do not spawn anything when preflight failed.
        } else {
            plan = commitPlan(plan, manifest, { sides: opts.sides });
            if (plan.created && plan.created.length > 0) plan = await verifyCreatedRows(plan, manifest);
        }
    }
    if (opts.out) {
        fs.mkdirSync(path.dirname(opts.out), { recursive: true });
        fs.writeFileSync(opts.out, JSON.stringify(plan, null, 1));
    }
    if (opts.json) console.log(JSON.stringify(plan, null, 1));
    else console.log(formatPlanText(plan));
    return plan.ok ? 0 : 1;
}

module.exports = {
    REPO_ROOT,
    DEFAULT_MANIFEST,
    REQUIRED_SIDES,
    SIDE_SUFFIX,
    normalizeManifest,
    plannedName,
    defaultRunTag,
    buildCloneStep,
    buildPlanFromManifest,
    analyzeWithDbSnapshot,
    fetchDbSnapshot,
    commitPlan,
    verifyCreatedRows,
    parseNewId,
    extractRowView,
    configsEqualForPair,
    stripForPairCompare,
    parseArgs,
    formatPlanText,
    loadManifestFile,
    _internal: { windowMatches, btHasCase, baseWindowHintFor },
};

if (require.main === module) {
    main().then((rc) => { process.exitCode = rc; }).catch((e) => {
        console.error(`FATAL: ${e && e.message ? e.message : e}`);
        process.exitCode = 2;
    });
}
