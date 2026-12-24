'use strict';
/**
 * M3 factor-checks（FP183 因子购买前检查门 / CF1·AF3·BPF3 应答器 / AF3 判档 / GL2 门层决策核 /
 * module-registry 纯解析）JS oracle harness（零 DB 零网络，固定时钟）。
 *
 * 职责：
 *   1. 执行 record-m3-factor-checks-fixtures.cjs 录制的 fixtures（schemaVersion 1，复用
 *      scripts/rust-parity/core-fixture-codec.cjs：$jsNumber/$jsUndefined/$jsSet/$jsMap/$jsThrow）。
 *   2. 所有期望由真实 require 原 JS 源码执行得出（禁止手算）。服务层用例注入假 dbClient / 假 logger /
 *      固定 now（不触网不落库）；BuyPointCheckService/CheatCheckService 因子路径本身就零 DB 零网络。
 *
 * 文件结构（多逻辑 fixture 一文件）：
 *   { base fields..., expectIds:[...], jsOnlyExpectIds:[...],
 *     fixtures:[ { id, description, sourceTest, notes, ops:[{op,expectId,input}], expect:{expectId:encoded} } ] }
 * 兼容点类型单 fixture 文件（顶层 ops/expect）。
 *
 * 坏输入/抛错契约：op 执行抛错时 encode 为 $jsThrow{name,message}（逐字），由期望锁定。
 * 时间：服务层 op 以 Date.now 临时冻结 FIXED_NOW（finally 恢复）；纯函数模块本身零时钟。
 */
process.env.TZ = 'UTC';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const codec = require('./core-fixture-codec.cjs');
const { encode, decode, validateEncoded, sha256 } = codec;

const ROOT = path.resolve(__dirname, '..', '..');
const FIXED_NOW = 1700000000000; // 2023-11-14T22:13:20.000Z（与 _test_factor_responders / _test_gate_layer T0 对齐）

function hasOwn(obj, k) {
    return obj !== null && obj !== undefined && Object.prototype.hasOwnProperty.call(obj, k);
}

let MODS = null;
function mods() {
    if (MODS) return MODS;
    const req = (rel) => require(path.join(ROOT, rel));
    MODS = {
        FP: req('src/market-analysis/factor-pre-buy-check.js'),
        FR: req('src/market-analysis/factor-responders.js'),
        GL: req('src/trading-engine/core/gate-layer.js'),
        MR: req('src/market-analysis/module-registry.js'),
        AJ: req('src/market-analysis/act-judge.js'),
        AS: req('src/market-analysis/act-stage.js'),
        CCA: req('src/market-analysis/CheatCheckService.js'),
        BPS: req('src/market-analysis/BuyPointCheckService.js'),
        BPM: req('src/market-analysis/buy-point-result-mapper.js'),
        PTR: req('src/market-analysis/point-type-router.js'),
        STALL: req('src/market-analysis/stall-restart.js'),
    };
    return MODS;
}

// ── 通用工具 ──
function canonicalize(v) {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(canonicalize);
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = canonicalize(v[k]);
    return out;
}
/** 稳定 JSON（先 codec.encode 处理 NaN/undefined/Set/Map，再排序对象键） */
function canonicalJson(v) {
    return JSON.stringify(canonicalize(encode(v)));
}
function canonicalDigest(v) {
    return sha256(canonicalJson(v));
}
function sha256Hex(s) { return sha256(String(s)); }

function freezeNow(fn) {
    const realNow = Date.now;
    Date.now = () => FIXED_NOW;
    try { return fn(); } finally { Date.now = realNow; }
}
async function freezeNowAsync(fn) {
    const realNow = Date.now;
    Date.now = () => FIXED_NOW;
    try { return await fn(); } finally { Date.now = realNow; }
}

// ── 假 DB / logger ──
function makeFakeDb(spec = {}) {
    const tables = [];
    const inserts = [];
    const eventsRows = spec.eventsRows || [];
    const insertResult = spec.insertError ? { error: { message: spec.insertError } } : { error: null };
    const client = {
        from(table) {
            tables.push(table);
            const q = {
                select: () => q,
                eq: () => q,
                gt: () => q,
                gte: () => q,
                lte: () => q,
                in: () => q,
                order: () => q,
                limit: () => Promise.resolve({
                    data: table === 'wss_events' ? eventsRows : [],
                    error: null,
                }),
                insert: (rows) => {
                    inserts.push({ table, rows: Array.isArray(rows) ? rows : [rows] });
                    return Promise.resolve(insertResult);
                },
                then: (res, rej) => Promise.resolve({
                    data: table === 'wss_events' ? eventsRows : [],
                    error: null,
                }).then(res, rej),
            };
            return q;
        },
    };
    return { client, tables, inserts };
}

function makeCaptureLogger() {
    const logs = [];
    const mk = (level) => (...args) => logs.push({ level, args: args.map((a) => (typeof a === 'string' ? a : a)) });
    return { logs, info: mk('info'), warn: mk('warn'), error: mk('error'), debug: mk('debug') };
}
const neverLlm = async () => { throw new Error('因子代不应加载 Jev / LLM 模块'); };

function pickStats(stats, keys) {
    const out = {};
    for (const k of keys) out[k] = stats[k];
    return out;
}
const CHEAT_STAT_KEYS = [
    'gateNoted', 'factorJudged', 'gateGraded', 'factorErrors', 'actFrontNoted', 'actFrontFactorJudged',
    'skippedInsufficientTicks', 'cooldownSkipped', 'errors', 'gateTimeouts', 'inflightJoined',
    'stickyReused', 'stickyBootstrapped', 'forceRechecks', 'alwaysRechecks', 'unblocked', 'activityExemptions',
    'actFrontJoined', 'actFrontTimeouts',
];
const BP_STAT_KEYS = [
    'gateLayerPrepared', 'insufficientHistory', 'skippedInsufficientTicks', 'errors', 'analyzed',
    'factorAnswered', 'rowsWritten', 'writeFailed', 'persistSkipped', 'factorNoted', 'factorAssessed',
    'factorBlocked', 'factorInsufficient', 'factorErrors', 'gateNoted', 'gateAssessed',
];

/** 构造 cheet 因子模式服务 */
function mkCheatSvc(input, fakeDb, logger) {
    const spec = input.depsSpec || {};
    const deps = {
        dbClient: fakeDb.client,
        factorMode: spec.factorMode !== undefined ? spec.factorMode : true,
        loadLlm: neverLlm,
        now: () => FIXED_NOW,
    };
    if (spec.factorJudge === 'throw') {
        deps.factorJudge = () => { throw new Error(spec.throwMessage || 'boom'); };
    }
    if (hasOwn(spec, 'factorJudgeResult')) {
        deps.factorJudge = () => spec.factorJudgeResult;
    }
    if (hasOwn(spec, 'actFrontFactorJudgeFull')) deps.actFrontFactorJudgeFull = () => spec.actFrontFactorJudgeFull;
    if (spec.actFrontFactorJudgeThrow) {
        deps.actFrontFactorJudgeFull = () => { throw new Error(spec.throwMessage || 'boom'); };
    }
    const cfg = Object.assign({ enabled: true, settleDelayMs: 0 }, input.config || {});
    return new (mods().CCA.CheatCheckService)(cfg, logger, deps);
}

/** 构造 buy-point 因子模式服务 */
function mkBpSvc(input, fakeDb, logger, pullTicks) {
    const deps = {
        dbClient: fakeDb.client,
        factorMode: input.depsSpec && input.depsSpec.factorMode !== undefined ? input.depsSpec.factorMode : true,
        loadLlm: neverLlm,
        now: () => FIXED_NOW,
        arbBotWallets: new Set(),
    };
    if (pullTicks) deps.pullTicks = pullTicks;
    const cfg = Object.assign({ enabled: true, settleDelayMs: 0 }, input.config || {});
    return new (mods().BPS.BuyPointCheckService)(cfg, logger, deps);
}

function engineFpOpts(policy) {
    const GL = mods().GL;
    const a = GL.resolveGateActivation(policy);
    return {
        ...(a.fp === 'cheatOnly' ? { armClass: 'cheat' } : {}),
        ...(a.fp !== 'skip' && a.fpExempt.length ? { armExempt: a.fpExempt } : {}),
        ...(a.fp === 'skip' && a.fpActiveArms.length ? { armAllow: a.fpActiveArms } : {}),
        ...(a.fp !== 'skip' && a.fpActiveArms.length ? { armAdd: a.fpActiveArms } : {}),
    };
}

/** 按 spec §10.2 从 FP 源码解析 onlyHits 顺序（仅源码解析，Node 校验 117 唯一 = ACTIVATION_ONLY） */
function parseOnlyHitsOrder() {
    const FP = mods().FP;
    const src = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
    const start = src.indexOf('const onlyHits = [');
    const end = src.indexOf('const addHits =');
    if (start < 0 || end < 0) throw new Error('harness: 找不到 onlyHits 段');
    const seg = src.slice(start, end);
    const lit = seg.slice(seg.indexOf('[') + 1, seg.indexOf(']'));
    const baseVars = lit.split(',').map((s) => s.trim().replace(/^\.\.\./, '')).filter(Boolean);
    const defs = {};
    for (const m of src.matchAll(/const (\w+) = ([^;]*?)\.hit \? \['([a-z0-9_]+)'\] : \[\];/g)) {
        defs[m[1]] = [m[3]];
    }
    const restVars = [...seg.matchAll(/if \((\w+)\.length\) onlyHits\.push\(\.\.\.(\w+)\)/g)].map((m) => m[1]);
    const vars = [...baseVars, ...restVars];
    const missing = vars.filter((v) => !defs[v]);
    if (missing.length) throw new Error(`harness: onlyHits 变量无法解析: ${missing.join(',')}`);
    const codes = vars.flatMap((v) => defs[v]);
    if (codes.length !== 117 || new Set(codes).size !== 117) {
        throw new Error(`harness: onlyHits 解析数 ${codes.length} / 唯一 ${new Set(codes).size} != 117`);
    }
    const act = [...FP.ACTIVATION_ONLY_ARM_CODES];
    if (act.some((c) => !codes.includes(c)) || codes.some((c) => !act.includes(c))) {
        throw new Error('harness: onlyHits 解析集合 != ACTIVATION_ONLY_ARM_CODES');
    }
    return codes;
}

// ── FP 摘要投影 ──
function fpSummaryFromResult(res, opts = {}) {
    if (!res || typeof res !== 'object') return res;
    const out = {
        pass: res.pass,
        reason: res.reason,
        version: res.version,
        arms: res.arms,
        rawHits: res.rawHits,
        famous: res.famous,
        trace: res.trace,
        gateCount: Array.isArray(res.gates) ? res.gates.length : null,
        hasArmClass: hasOwn(res, 'armClass'),
        armClass: hasOwn(res, 'armClass') ? res.armClass : null,
    };
    if (opts.includeGateIds) out.gateIds = res.gates.map((g) => g.id);
    if (hasOwn(opts, 'gateId') && opts.gateId !== null) {
        let row = res.gates.find((g) => g.id === opts.gateId);
        if (!row && opts.byCode) row = res.gates.find((g) => g.code === opts.byCode);
        out.row = row || null;
    }
    if (opts.includeRows) out.rows = res.gates;
    if (opts.invariants) {
        const gs = res.gates || [];
        out.invariants = {
            passEqNoBlocked: res.pass === !gs.some((g) => g.blocked),
            blockedHitActivated: gs.every((g) => !g.blocked || (g.hit === true && g.activated === true)),
            reasonInArms: !res.reason || res.arms.includes(res.reason),
            passNoReason: !res.pass || res.reason === null,
            rejectHasReason: res.pass || res.reason !== null,
            rejectHasBlocked: res.pass || gs.some((g) => g.blocked),
            shapeOk: gs.every((g) => g.source === 'gate' && g.group === 'fp' && typeof g.activated === 'boolean'
                && typeof g.blocked === 'boolean' && (g.hit === true || g.hit === false || g.hit === null)),
        };
    }
    return out;
}

// ── 80,660 matrix 枚举（复刻 _test_gate_layer C 段）──
const MATRIX_FP_SNAP_BASE = () => ({
    ticks: [{ dt: 400 }],
    wallets: [{ maxBuyBnb: 0.2994 }],
    buyDerived: { activity: { nearTail10BuyN: 3, nearTail10SellBnb: 0.2 } },
    cheatDerived: {},
});
const MATRIX_FP_SNAP_FAM = () => ({
    ticks: [{ dt: 400 }],
    wallets: [{ maxBuyBnb: 0.2994 }],
    buyDerived: {
        activity: { nearTail10BuyN: 3, nearTail10SellBnb: 0.2 },
        famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5 },
    },
    cheatDerived: { totalBuyBnb: 1 },
});
const MATRIX_TREND = { riseLegSec: 4.2 };
const MATRIX_WASH_FIX = { riseLegSec: 4.2, buyCountRatioPct: 81.6, washWalletCount: 6 };
function matrixFpOptsOf(policy, extra = {}) {
    const o = { ...extra };
    if (policy && policy.factorCheckArms === 'cheatOnly') o.armClass = 'cheat';
    if (policy && Array.isArray(policy.factorCheckArmExempt) && policy.factorCheckArmExempt.length) o.armExempt = policy.factorCheckArmExempt;
    if (policy && Array.isArray(policy.factorCheckArmActivate) && policy.factorCheckArmActivate.length) o.armAllow = policy.factorCheckArmActivate;
    return o;
}
function buildMatrixFpStatesByPolicy() {
    const FP = mods().FP;
    const { POINT_TYPES } = mods().PTR;
    const policies = [
        ...POINT_TYPES.map((t) => ({ name: `注册表:${t.id}`, policy: t.policy })),
        { name: '空', policy: {} },
        { name: 'FP直通', policy: { factorCheckArms: 'skip' } },
        { name: 'FP作弊类', policy: { factorCheckArms: 'cheatOnly' } },
        { name: 'AF直通', policy: { actFront: 'pass' } },
        { name: '作弊门跳过', policy: { cheatCheck: 'skip' } },
        { name: 'BP直通', policy: { buyPoint: 'skip' } },
        { name: '全直通', policy: { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'skip' } },
        { name: 'FP直通+BP全门', policy: { factorCheckArms: 'skip', actFront: 'pass', buyPoint: 'stuffingOnly' } },
    ];
    const svc = (r) => ({ status: 'assessed', ...r });
    const out = {};
    for (let pi = 0; pi < policies.length; pi++) {
        const policy = policies[pi].policy;
        const mk = (snap, extra) => FP.evaluateFactorPreBuy(snap, matrixFpOptsOf(policy, extra));
        const fullStates = {
            pass: svc(mk(MATRIX_FP_SNAP_BASE(), { trendFactors: MATRIX_TREND })),
            rejectThin: svc(mk(MATRIX_FP_SNAP_FAM(), { trendFactors: MATRIX_TREND })),
            rejectWash: svc(mk(MATRIX_FP_SNAP_BASE(), { trendFactors: MATRIX_WASH_FIX })),
            error: { status: 'error', reason: 'x' },
        };
        const compact = {};
        for (const [k, r] of Object.entries(fullStates)) {
            if (k === 'error') { compact[k] = r; continue; }
            compact[k] = {
                ...r,
                // decideGateLayer 仅消费 activated===true 行（buildGateLayerRows 过滤）；非 activated 行不影响任何输出
                gates: r.gates.filter((g) => g && g.activated === true),
            };
        }
        out[pi] = { full: fullStates, compact };
    }
    return { policies, fpStatesByPolicy: out };
}

function matrixPrepStates() {
    return {
        ok: { ok: true, token: '0xtok', snapshot: {}, pull: { anchorTickCount: 12, capped: false }, meta: {} },
        few: { ok: false, status: 'insufficient_ticks', anchorTickCount: 3 },
        partial: { ok: false, status: 'insufficient_history', reason: 'ring_partial', anchorTickCount: 12 },
        err: { ok: false, status: 'error', reason: 'boom' },
        absent: null,
    };
}
function matrixAfStates(all) {
    const afRaw = (path, o = {}) => ({
        status: 'assessed', act: 'mid', sbw: 'none', wash: null, path, version: 'AF3',
        model: 'factor@AF3', arm: 'near_alive', trace: { idlePct: 12 }, ...o,
    });
    return all ? {
        reject_low: afRaw('reject_low', { act: 'low', arm: 'near_dead' }),
        reject_ultra: afRaw('reject_ultra', { act: 'ultra', arm: 'whole_window_ultra' }),
        reject_wash: afRaw('reject_wash', { act: 'high', wash: 'strong' }),
        burst_exempt: afRaw('burst_exempt', { act: 'low', sbw: 'burst' }),
        restart_exempt: afRaw('restart_exempt', { act: 'low' }),
        high_skip: afRaw('high_skip', { act: 'high' }),
        high_skip_burst: afRaw('high_skip', { act: 'high', sbw: 'burst' }),
        mid_full: afRaw('mid_full'),
        fail_open: afRaw('fail_open', { act: null, sbw: null }),
        insufficient: { status: 'insufficient_ticks', anchorTickCount: 3 },
        fail: { status: 'fail', reason: 'cooldown' },
        error: { status: 'error', reason: 'x' },
    } : { none: null };
}
function matrixCheatStates() {
    return {
        healthy: { status: 'analyzed', grade: 'healthy', reasons: [], levels: { stallBurstWave: null }, model: 'factor@CF1' },
        healthyBurst: { status: 'analyzed', grade: 'healthy', reasons: [], levels: { stallBurstWave: 1 }, model: 'factor@CF1' },
        unhealthy: { status: 'analyzed', grade: 'unhealthy', reasons: [{ code: 'E_act_low' }], levels: { stallBurstWave: null }, model: 'factor@CF1' },
        cheat: { status: 'analyzed', grade: 'cheat', reasons: [{ code: 'A_coordinated' }], levels: { stallBurstWave: null }, model: 'factor@CF1' },
        fail: { status: 'fail', reason: 'factor_error' },
    };
}
function matrixBpStates(all) {
    if (!all) return { none: null };
    return {
        good: { status: 'assessed', assessment: { bucket: 'good', prob: null, rule: 'gates_passed' }, anchors: { exactEqualBlockMaxWallets: 2 } },
        neutral: { status: 'assessed', assessment: { bucket: 'neutral', prob: null, rule: 'gates_passed' }, anchors: { exactEqualBlockMaxWallets: 2 } },
        poorStuffing: { status: 'assessed', assessment: { bucket: 'poor', prob: null, rule: 'stuffing_gate' }, anchors: { exactEqualBlockMaxWallets: 9 } },
        poorOther: { status: 'assessed', assessment: { bucket: 'poor', prob: null, rule: 'entry_gate' }, anchors: {} },
        insufficient: { status: 'insufficient_ticks', anchorTickCount: 3 },
        fail: { status: 'fail', reason: 'chain_error' },
        error: { status: 'error', reason: 'x' },
        soClear: { status: 'assessed', assessment: { bucket: 'neutral', prob: null, rule: 'policy_stuffing_only' }, policy: 'stuffingOnly', stuffingEqWallets: 2 },
        soHit: { status: 'assessed', assessment: { bucket: 'poor', prob: null, rule: 'stuffing_gate' }, policy: 'stuffingOnly', stuffingEqWallets: 9 },
    };
}

function runDecideMatrix(specIn, useCompactFp = true) {
    const GL = mods().GL;
    const prepStates = matrixPrepStates();
    const afAll = matrixAfStates(true);
    const afNone = matrixAfStates(false);
    const cheatStates = matrixCheatStates();
    const bpAll = matrixBpStates(true);
    const bpNone = matrixBpStates(false);
    const { policies, fpStatesByPolicy } = buildMatrixFpStatesByPolicy();
    const projections = [];
    let sectionsDigestAll = '';
    for (const [prepName, prep] of Object.entries(prepStates)) {
        const prepOk = prepName === 'ok';
        for (let pi = 0; pi < policies.length; pi++) {
            const pol = policies[pi];
            const activation = GL.resolveGateActivation(pol.policy);
            const fpStatesFull = fpStatesByPolicy[pi].full;
            const fpStatesCompact = fpStatesByPolicy[pi].compact;
            const fpStates = prepOk
                ? (useCompactFp ? fpStatesCompact : fpStatesFull)
                : { none: null };
            const afStates = prepOk ? afAll : afNone;
            const bpStates = prepOk ? bpAll : bpNone;
            for (const [fpName, fpRaw] of Object.entries(fpStates)) {
                for (const [afName, afRaw] of Object.entries(afStates)) {
                    for (const [cheatName, cheatRaw] of Object.entries(cheatStates)) {
                        for (const [bpName, bpRaw] of Object.entries(bpStates)) {
                            const dec = GL.decideGateLayer({
                                activation, prep, fp: fpRaw, af: afRaw, cheat: cheatRaw, bp: bpRaw,
                                trendFactors: { riseLegSec: 4.2 },
                            });
                            const S = dec.sections;
                            const proj = {
                                prepName, policyName: pol.name, fpName, afName, cheatName, bpName,
                                pass: dec.pass,
                                primary: dec.primary ? [dec.primary.gate, dec.primary.code] : null,
                                reason: dec.reason,
                                faProjection: dec.faProjection,
                                writeBpRow: dec.writeBpRow,
                                t189SbwBurst: dec.t189SbwBurst,
                                skipCheat: dec.skipCheat,
                                sectionStatuses: [S.factorCheck.status, S.tpaGate.status, S.actFrontGate.status, S.cheatCheck.status, S.buyPoint.status],
                                sectionsDigest: canonicalDigest(S),
                            };
                            projections.push(proj);
                        }
                    }
                }
            }
        }
    }
    sectionsDigestAll = sha256(projections.map((p) => canonicalJson(p)).join('\n'));
    return { count: projections.length, policies: policies.map((p) => p.name), projections, sectionsDigestAll };
}

function runDecideMatrixFromSpec(spec) {
    const GL = mods().GL;
    const preps = spec.preps;
    const policies = spec.policies;
    const projections = [];
    let total = 0;
    for (const [prepName, prep] of Object.entries(preps)) {
        const prepOk = prepName === 'ok';
        for (let pi = 0; pi < policies.length; pi++) {
            const pol = policies[pi];
            const activation = GL.resolveGateActivation(pol.policy);
            const fpStates = prepOk ? spec.fpStatesByPolicy[pi] : { none: null };
            const afStates = prepOk ? spec.afStates : { none: null };
            const cheatStates = spec.cheatStates;
            const bpStates = prepOk ? spec.bpStates : { none: null };
            if (!fpStates || !afStates || !cheatStates || !bpStates) throw new Error('matrixSpec 状态表缺失');
            for (const [fpName, fpRaw] of Object.entries(fpStates)) {
                for (const [afName, afRaw] of Object.entries(afStates)) {
                    for (const [cheatName, cheatRaw] of Object.entries(cheatStates)) {
                        for (const [bpName, bpRaw] of Object.entries(bpStates)) {
                            const dec = GL.decideGateLayer({
                                activation, prep, fp: fpRaw, af: afRaw, cheat: cheatRaw, bp: bpRaw,
                                trendFactors: { riseLegSec: 4.2 },
                            });
                            const S = dec.sections;
                            projections.push({
                                prepName, policyName: pol.name, fpName, afName, cheatName, bpName,
                                pass: dec.pass,
                                primary: dec.primary ? [dec.primary.gate, dec.primary.code] : null,
                                reason: dec.reason,
                                faProjection: dec.faProjection,
                                writeBpRow: dec.writeBpRow,
                                t189SbwBurst: dec.t189SbwBurst,
                                skipCheat: dec.skipCheat,
                                sectionStatuses: [S.factorCheck.status, S.tpaGate.status, S.actFrontGate.status, S.cheatCheck.status, S.buyPoint.status],
                                sectionsDigest: canonicalDigest(S),
                            });
                            total++;
                        }
                    }
                }
            }
        }
    }
    return { count: projections.length, policies: policies.map((p) => p.name), projections, sectionsDigestAll: sha256(projections.map((p) => canonicalJson(p)).join('\n')) };
}

function matrixProjectionTuple(p) {
    return [
        p.prepName, p.policyName, p.fpName, p.afName, p.cheatName, p.bpName,
        p.pass,
        p.primary ? p.primary[0] : null,
        p.primary ? p.primary[1] : null,
        p.reason,
        p.faProjection,
        p.writeBpRow,
        p.t189SbwBurst,
        p.skipCheat,
        p.sectionStatuses,
        p.sectionsDigest,
    ];
}

// ── Runner ──
class M3FactorChecksFixtureRunner {
    constructor(def) {
        this.def = def;
        this.expect = {};
        this.opCount = 0;
    }

    async run() {
        const ops = this.def.ops;
        if (!Array.isArray(ops)) throw new Error('[harness] def.ops 须为数组');
        for (let i = 0; i < ops.length; i++) {
            const op = ops[i];
            if (!op || typeof op.op !== 'string') throw new Error(`[harness] ops[${i}] 非法`);
            let result;
            let thrown = null;
            try {
                result = await this._runOp(op);
            } catch (e) {
                thrown = e;
            }
            if (op.expectId !== undefined) {
                if (hasOwn(this.expect, op.expectId)) throw new Error(`[harness] ops[${i}] expectId 重复: ${op.expectId}`);
                this.expect[op.expectId] = thrown
                    ? encode(thrown instanceof Error ? thrown : new Error(String(thrown)))
                    : encode(result);
                this.opCount++;
            } else if (thrown) {
                throw new Error(`[harness] ops[${i}] ${op.op} 未声明 expectId 但抛错: ${thrown && thrown.message}`);
            }
        }
        return this;
    }

    async _runOp(op) {
        const M = mods();
        const inp = op.input || {};
        switch (op.op) {
            // ── constants / registry ──
            case 'fp.versionConstants': {
                const GL = M.GL;
                return {
                    FACTOR_PREBUY_VERSION: M.FP.FACTOR_PREBUY_VERSION,
                    CHEAT_FACTOR_VERSION: M.FR.CHEAT_FACTOR_VERSION,
                    ACT_FRONT_FACTOR_VERSION: M.FR.ACT_FRONT_FACTOR_VERSION,
                    BUY_POINT_FACTOR_VERSION: M.FR.BUY_POINT_FACTOR_VERSION,
                    GATE_LAYER_VERSION: GL.GATE_LAYER_VERSION,
                    GATE_CHAIN: [...GL.GATE_CHAIN],
                    DEFAULT_BP_PASS_LEVELS: [...GL.DEFAULT_BP_PASS_LEVELS],
                    AF_REJECT_PATHS: [...GL.AF_REJECT_PATHS],
                    AF_SKIP_CHEAT_PATHS: [...GL.AF_SKIP_CHEAT_PATHS],
                };
            }
            case 'fp.gateRegistry': {
                const FP = M.FP;
                const gateArmCodes = FP.GATE_ARM_CODES;
                const gateIds = Object.keys(gateArmCodes);
                const armCodes = Object.values(gateArmCodes).flat();
                const actOnly = [...FP.ACTIVATION_ONLY_ARM_CODES];
                const actSet = new Set(actOnly);
                const regularArmCodes = armCodes.filter((c) => !actSet.has(c));
                return {
                    gateArmCodes,
                    gateIds,
                    armCodes,
                    activationOnly: actOnly,
                    confirmGateSkip: [...FP.CONFIRM_GATE_SKIP_ARM_CODES],
                    cheatClassArmCodes: [...FP.CHEAT_CLASS_ARM_CODES],
                    regularArmCodes,
                    categories: FP.FACTOR_GATE_CATEGORIES,
                    categoryById: FP.FACTOR_GATE_CATEGORY_BY_ID,
                    counts: {
                        gateIds: gateIds.length,
                        armCodes: armCodes.length,
                        activationOnly: actOnly.length,
                        confirmGateSkip: FP.CONFIRM_GATE_SKIP_ARM_CODES.size,
                        cheatClassArmCodes: FP.CHEAT_CLASS_ARM_CODES.size,
                        regularArmCodes: regularArmCodes.length,
                        categories: FP.FACTOR_GATE_CATEGORIES.length,
                        categoryById: Object.keys(FP.FACTOR_GATE_CATEGORY_BY_ID).length,
                    },
                    hashes: {
                        registrySha: sha256Hex(JSON.stringify(gateArmCodes)),
                        activationOnlySha: sha256Hex(actOnly.join('\n')),
                        catsSha: sha256Hex(JSON.stringify(FP.FACTOR_GATE_CATEGORIES)),
                        mapSha: sha256Hex(JSON.stringify(FP.FACTOR_GATE_CATEGORY_BY_ID)),
                    },
                };
            }
            case 'fp.gateRowOrderAndLabels': {
                const snap = hasOwn(inp, 'snapshot') ? inp.snapshot : {
                    ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }],
                    buyDerived: { activity: { nearTail10BuyN: 3, nearTail10SellBnb: 0.2 } }, cheatDerived: {},
                };
                const r = FP_eval(inp, snap);
                const gates = r.gates;
                return {
                    gateCount: gates.length,
                    gateIds: gates.map((g) => g.id),
                    rowIdsSha: sha256Hex(gates.map((g) => g.id).join('\n')),
                    rowLabelsSha: sha256Hex(gates.map((g) => `${g.id}:${g.label}`).join('\n')),
                    labels: gates.map((g) => `${g.id}:${g.label}`),
                    categoryCounts: categoryCountsOf(gates),
                };
            }
            case 'fp.callExport': {
                const fn = M.FP[inp.fn];
                if (typeof fn !== 'function') throw new Error(`fp.callExport: 非函数导出 ${inp.fn}`);
                return fn(...(inp.args || []));
            }
            case 'fp.evaluateFull': {
                const args = hasOwn(inp, 'args') ? inp.args : (hasOwn(inp, 'opts') ? [inp.snapshot, inp.opts] : [inp.snapshot]);
                return M.FP.evaluateFactorPreBuy(...args);
            }
            case 'fp.evaluateSummary': {
                const args = hasOwn(inp, 'args') ? inp.args : (hasOwn(inp, 'opts') ? [inp.snapshot, inp.opts] : [inp.snapshot]);
                const res = M.FP.evaluateFactorPreBuy(...args);
                return fpSummaryFromResult(res, {
                    includeGateIds: inp.includeGateIds === true,
                    includeRows: inp.includeRows === true,
                    gateId: hasOwn(inp, 'gateId') ? inp.gateId : undefined,
                    byCode: inp.byCode,
                    invariants: inp.invariants === true,
                });
            }
            case 'fp.onlyHitsOrder': return parseOnlyHitsOrder();
            case 'js.numProbe': {
                const v = inp.value;
                switch (inp.kind) {
                    case 'toFixed': return Number(v).toFixed(inp.digits);
                    case 'numberToString': return String(v);
                    case 'numberToFixedRoundTrip': return Number(Number(v).toFixed(inp.digits));
                    case 'ratioToFixed': return Number((inp.a / inp.b) * 100).toFixed(inp.digits);
                    case 'parseFloatRatio': return parseFloat(((inp.a / inp.b) * 100).toFixed(inp.digits));
                    case 'parseFloatToFixed': return parseFloat(Number(v).toFixed(inp.digits));
                    case 'divide': return inp.a / inp.b;
                    default: throw new Error(`js.numProbe 未知 kind ${inp.kind}`);
                }
            }
            case 'js.callExport': {
                const mod = { fp: M.FP, fr: M.FR, gl: M.GL, mr: M.MR, aj: M.AJ, as: M.AS, bpm: M.BPM, cca: M.CCA, ptr: M.PTR }[inp.module];
                if (!mod) throw new Error(`js.callExport 未知 module ${inp.module}`);
                const fn = mod[inp.fn];
                if (typeof fn !== 'function') throw new Error(`js.callExport: ${inp.module}.${inp.fn} 非函数`);
                return await fn(...(inp.args || []));
            }
            case 'fp.stripConfirmGateSkipArms': {
                const policy = inp.policy;
                const before = policy && Array.isArray(policy.factorCheckArmActivate) ? policy.factorCheckArmActivate.slice() : null;
                const res = M.FP.stripConfirmGateSkipArms(policy);
                const after = policy && Array.isArray(policy.factorCheckArmActivate) ? policy.factorCheckArmActivate : null;
                return {
                    result: res,
                    sameRef: res === policy,
                    originalUnchanged: before === null || (after !== null && JSON.stringify(before) === JSON.stringify(after)),
                    beforeCount: before ? before.length : null,
                    afterCount: res && Array.isArray(res.factorCheckArmActivate) ? res.factorCheckArmActivate.length : null,
                };
            }
            case 'act.constants': {
                return {
                    ACT_JUDGE_VERSION: M.AJ.ACT_JUDGE_VERSION,
                    LINES: M.AJ.LINES,
                    lineKeys: Object.keys(M.AJ.LINES),
                    lineCount: Object.keys(M.AJ.LINES).length,
                    ACT_STAGE_HOT_MIN_ATH_VS_PCT: M.AS.ACT_STAGE_HOT_MIN_ATH_VS_PCT,
                };
            }
            case 'fr.constants': {
                return {
                    CHEAT_FACTOR_VERSION: M.FR.CHEAT_FACTOR_VERSION,
                    ACT_FRONT_FACTOR_VERSION: M.FR.ACT_FRONT_FACTOR_VERSION,
                    BUY_POINT_FACTOR_VERSION: M.FR.BUY_POINT_FACTOR_VERSION,
                    models: {
                        cheat: M.FR.factorModel(M.FR.CHEAT_FACTOR_VERSION),
                        act: M.FR.factorModel(M.FR.ACT_FRONT_FACTOR_VERSION),
                        buyPoint: M.FR.factorModel(M.FR.BUY_POINT_FACTOR_VERSION),
                        bogus: M.FR.factorModel('X'),
                    },
                    exportKeys: Object.keys(M.FR),
                };
            }
            case 'act.routeBatch': {
                const results = [];
                for (const c of (inp.cases || [])) {
                    const args = c.args || [];
                    results.push(M.CCA.actFrontRoute(...args));
                }
                const uniquePaths = [...new Set(results)].sort();
                return { results, uniquePaths, count: results.length };
            }

            case 'fp.probeExports': {
                const FP = M.FP;
                const fnNames = inp.functions || [];
                const constNames = inp.constants || [];
                const gateIds = inp.gateIds || [];
                const functions = {};
                for (const n of fnNames) functions[n] = typeof FP[n] === 'function' ? 'function' : typeof FP[n];
                const constants = {};
                for (const n of constNames) constants[n] = hasOwn(FP, n) ? FP[n] : { $absent: true };
                for (const n of constNames) if (!hasOwn(FP, n)) constants[n] = { $absent: true };
                const gateIdsPresent = {};
                for (const id of gateIds) gateIdsPresent[id] = hasOwn(FP.GATE_ARM_CODES, id);
                const exportKeys = Object.keys(FP);
                return {
                    exportKeys, exportCount: exportKeys.length,
                    functions, constants, gateIdsPresent,
                };
            }
            case 'fp.orders': {
                const FP = M.FP;
                const clean = {
                    ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }],
                    buyDerived: { activity: { nearTail10BuyN: 3, nearTail10SellBnb: 0.2 } }, cheatDerived: {},
                };
                const gates = FP.evaluateFactorPreBuy(clean).gates;
                return {
                    registryOrder: Object.keys(FP.GATE_ARM_CODES),
                    onlyHitsOrder: parseOnlyHitsOrder(),
                    gateRowOrder: gates.map((g) => g.id),
                    confirmGateSkip: [...FP.CONFIRM_GATE_SKIP_ARM_CODES],
                    activationOnly: [...FP.ACTIVATION_ONLY_ARM_CODES],
                    registryCount: Object.keys(FP.GATE_ARM_CODES).length,
                    onlyHitsCount: parseOnlyHitsOrder().length,
                    gateRowCount: gates.length,
                };
            }
            case 'fp.pruneMatrix': {
                const FP = M.FP;
                const clean = () => ({ ticks: [], buyDerived: {}, cheatDerived: {}, meta: {} });
                const TINY = { buyCount60s: 13, tinyBuySharePct60s: 84.62 };
                const RISE = { riseLegSec: 4.2, riseLegStartVsFirstPct: 46.82 };
                const GIANT = { maxBlockBuyBnb: 3.2 };
                const FIXTURES = [TINY, RISE, GIANT, { ...TINY, ...RISE, ...GIANT }, {}];
                const policies = (inp.policies || M.PTR.POINT_TYPES.map((t) => ({ id: t.id, policy: t.policy })));
                const rows = [];
                let allInvariantOk = true;
                for (const p of policies) {
                    const eo = engineFpOpts(p.policy);
                    for (let fi = 0; fi < FIXTURES.length; fi++) {
                        const tf = FIXTURES[fi];
                        const fullR = FP.evaluateFactorPreBuy(clean(), { ...eo, trendFactors: tf });
                        const pruneR = FP.evaluateFactorPreBuy(clean(), { ...eo, pruneInactiveArms: true, trendFactors: tf });
                        const fullBlockedIds = fullR.gates.filter((g) => g.blocked === true).map((g) => g.id);
                        const pruneBlockedIds = pruneR.gates.filter((g) => g.blocked === true).map((g) => g.id);
                        const ok = pruneR.pass === fullR.pass && pruneR.reason === fullR.reason
                            && JSON.stringify(pruneR.arms) === JSON.stringify(fullR.arms)
                            && JSON.stringify(fullBlockedIds) === JSON.stringify(pruneBlockedIds)
                            && pruneR.gates.every((g) => g.activated === true)
                            && pruneR.gates.length <= fullR.gates.length;
                        if (!ok) allInvariantOk = false;
                        rows.push({
                            id: p.id, fixtureIndex: fi,
                            full: { pass: fullR.pass, reason: fullR.reason, arms: fullR.arms, rawHits: fullR.rawHits, gateCount: fullR.gates.length, blockedGateIds: fullBlockedIds },
                            pruned: { pass: pruneR.pass, reason: pruneR.reason, arms: pruneR.arms, rawHits: pruneR.rawHits, gateIds: pruneR.gates.map((g) => g.id), gateCount: pruneR.gates.length, blockedGateIds: pruneBlockedIds },
                            invariantOk: ok,
                        });
                    }
                }
                return { rows, allInvariantOk };
            }
            case 'fp.evaluateBatch': {
                const FP = M.FP;
                const out = [];
                let allInvariantsOk = true;
                for (const c of (inp.cases || [])) {
                    let r;
                    try {
                        r = FP.evaluateFactorPreBuy(...c.args);
                    } catch (e) {
                        const err = encode(e instanceof Error ? e : new Error(String(e)));
                        out.push({ threw: true, error: err, invariantOk: false });
                        if (!inp.allowThrows) allInvariantsOk = false;
                        continue;
                    }
                    const gs = r.gates || [];
                    const inv = r.pass === !gs.some((g) => g.blocked)
                        && gs.every((g) => !g.blocked || (g.hit === true && g.activated === true))
                        && (!r.reason || r.arms.includes(r.reason))
                        && (!r.pass || r.reason === null)
                        && (r.pass || r.reason !== null)
                        && (r.pass || gs.some((g) => g.blocked))
                        && gs.every((g) => g.source === 'gate' && g.group === 'fp' && typeof g.activated === 'boolean' && typeof g.blocked === 'boolean' && (g.hit === true || g.hit === false || g.hit === null));
                    if (!inv) allInvariantsOk = false;
                    out.push({
                        pass: r.pass, reason: r.reason, version: r.version, arms: r.arms,
                        rawHits: r.rawHits, famousBranch: r.famous && r.famous.branch, traceFam: r.trace && r.trace.fam,
                        gateCount: gs.length, gatesDigest: canonicalDigest(gs), invariantOk: inv,
                    });
                }
                return { count: out.length, projections: out, throwCount: out.filter((p) => p.threw).length, allInvariantsOk, digestAll: sha256(out.map((p) => canonicalJson(p)).join('\n')) };
            }
            case 'svc.cheatFactorModeDefault': {
                const svc = new (M.CCA.CheatCheckService)({ enabled: true }, null, {});
                return { factorMode: svc.factorMode, version: svc._version, enabled: svc.enabled };
            }
            case 'svc.cheatGateBuyPoint': {
                return await freezeNowAsync(async () => {
                    const fakeDb = makeFakeDb(inp.dbSpec || {});
                    const logger = makeCaptureLogger();
                    const svc = mkCheatSvc(inp, fakeDb, logger);
                    const results = [];
                    for (const c of (inp.calls || [])) {
                        results.push(await svc.gateBuyPoint(
                            c.tokenAddress, c.tokenMeta || {}, c.context || {}, c.opts || {},
                        ));
                    }
                    return {
                        results,
                        stats: pickStats(svc.stats, CHEAT_STAT_KEYS),
                        logs: logger.logs,
                        dbTables: fakeDb.tables,
                        inserts: fakeDb.inserts,
                        state: {
                            gateBlocked: svc._gateBlocked.size,
                            lastGrade: svc._lastGrade.size,
                            bootstrapped: svc._bootstrapped.size,
                            inflight: svc._inflight.size,
                            actFrontInflight: svc._actFrontInflight.size,
                            failUntil: svc._failUntil.size,
                            gateUnhealthyGrades: svc._gateUnhealthyGrades.size,
                            strongbackerLike: svc._strongbackerLike.size,
                        },
                        factorMode: svc.factorMode,
                        version: svc._version,
                    };
                });
            }
            case 'svc.cheatActFrontPrebuilt': {
                return await freezeNowAsync(async () => {
                    const fakeDb = makeFakeDb(inp.dbSpec || {});
                    const logger = makeCaptureLogger();
                    const svc = mkCheatSvc(inp, fakeDb, logger);
                    let result;
                    if (inp.call === 'method') {
                        const args = inp.methodArgs || [inp.prebuilt];
                        result = svc._actFrontFactorFromPrebuilt(...args);
                    } else {
                        result = await svc.evaluateActFront(
                            inp.tokenAddress || '0xtok', inp.tokenMeta || {}, inp.context || {},
                            { ...(inp.opts || {}), prebuilt: inp.prebuilt },
                        );
                    }
                    return {
                        result,
                        stats: pickStats(svc.stats, CHEAT_STAT_KEYS),
                        routed: svc.stats.actFrontRouted,
                        logs: logger.logs,
                        dbTables: fakeDb.tables,
                        factorMode: svc.factorMode,
                    };
                });
            }
            case 'svc.cheatActFrontChain': {
                return await freezeNowAsync(async () => {
                    const fakeDb = makeFakeDb(inp.dbSpec || {});
                    const logger = makeCaptureLogger();
                    const deps = inp.depsSpec || {};
                    let pullTicks;
                    if (deps.pullMode === 'throw') {
                        pullTicks = async () => { throw new Error(deps.throwMessage || 'boom'); };
                    } else if (deps.pullMode === 'rows') {
                        const rows = deps.rows || [];
                        pullTicks = async () => ({ rows, anchorTickCount: rows.length, capped: !!deps.capped });
                    } else if (deps.pullMode === 'few') {
                        const rows = (deps.rows || []).slice(0, deps.fewCount || 3);
                        pullTicks = async () => ({ rows, anchorTickCount: rows.length, capped: false });
                    } else {
                        pullTicks = async () => ({ rows: [], anchorTickCount: 0, capped: false });
                    }
                    const cfg = Object.assign({ enabled: true, settleDelayMs: 0 }, inp.config || {});
                    const svc = new M.CCA.CheatCheckService(cfg, logger, {
                        dbClient: fakeDb.client,
                        factorMode: true,
                        loadLlm: neverLlm,
                        now: () => FIXED_NOW,
                        pullTicks,
                    });
                    const token = inp.tokenAddress || '0xtok';
                    if (deps.failUntil !== undefined) svc._failUntil.set(String(token).toLowerCase(), deps.failUntil);
                    const result = await svc.evaluateActFront(token, inp.tokenMeta || {}, inp.context || {}, inp.opts || {});
                    return {
                        result,
                        stats: pickStats(svc.stats, CHEAT_STAT_KEYS),
                        routed: svc.stats.actFrontRouted,
                        logs: logger.logs,
                        dbTables: fakeDb.tables,
                        factorMode: svc.factorMode,
                    };
                });
            }
            case 'svc.bpPrepareGateLayer': {
                return await freezeNowAsync(async () => {
                    const fakeDb = makeFakeDb(inp.dbSpec || {});
                    const logger = makeCaptureLogger();
                    const spec = inp.optsSpec || {};
                    let pullTicks;
                    if (spec.mode === 'absent') pullTicks = undefined;
                    else if (spec.mode === 'null') pullTicks = async () => null;
                    else if (spec.mode === 'rows') pullTicks = async () => ({ rows: spec.rows || [], anchorTickCount: (spec.rows || []).length, capped: !!spec.capped });
                    else if (spec.mode === 'partial') pullTicks = async () => ({ rows: spec.rows || [], anchorTickCount: (spec.rows || []).length, capped: !!spec.capped, partial: true });
                    else if (spec.mode === 'few') pullTicks = async () => ({ rows: (spec.rows || []).slice(0, spec.fewCount || 3), anchorTickCount: (spec.rows || []).slice(0, spec.fewCount || 3).length, capped: false });
                    else if (spec.mode === 'custom') {
                        const rows = spec.rows || [];
                        const n = spec.anchorTickCount !== undefined ? spec.anchorTickCount : rows.length;
                        pullTicks = async () => ({ rows, anchorTickCount: n, capped: !!spec.capped });
                    } else pullTicks = undefined;
                    const svc = mkBpSvc(inp, fakeDb, logger, pullTicks);
                    const opts = pullTicks ? { pullTicks } : {};
                    const prep = await svc.prepareGateLayer(inp.tokenAddress || '0xtok', inp.tokenMeta || {}, inp.context || {}, opts);
                    const outPrep = prep && prep.ok === true
                        ? {
                            ok: true, token: prep.token, hasSnapshot: !!prep.snapshot,
                            snapshotKeys: prep.snapshot ? Object.keys(prep.snapshot) : null,
                            cheatDerivedPresent: !!(prep.snapshot && prep.snapshot.cheatDerived),
                            pull: {
                                anchorTickCount: prep.pull.anchorTickCount, capped: prep.pull.capped,
                                partial: prep.pull.partial, fromMem: prep.pull.fromMem,
                                watermark: prep.pull.watermark, quoteToken: prep.pull.quoteToken,
                                rowCount: prep.pull.rows.length,
                            },
                            meta: prep.meta,
                        }
                        : prep;
                    return {
                        prep: outPrep,
                        stats: pickStats(svc.stats, BP_STAT_KEYS),
                        logs: logger.logs,
                        dbTables: fakeDb.tables,
                        factorMode: svc.factorMode,
                    };
                });
            }
            case 'svc.bpEvaluateFactorBp': {
                return await freezeNowAsync(async () => {
                    const fakeDb = makeFakeDb(inp.dbSpec || {});
                    const logger = makeCaptureLogger();
                    const rows = inp.rows || [];
                    const pullTicks = async () => ({ rows, anchorTickCount: rows.length, capped: !!inp.capped });
                    const svc = mkBpSvc(inp, fakeDb, logger, pullTicks);
                    let prep = null;
                    if (inp.prebuiltMode !== 'null') {
                        prep = await svc.prepareGateLayer(inp.tokenAddress || '0xtok', inp.tokenMeta || {}, inp.context || {}, { pullTicks });
                        if (inp.prebuiltMode === 'prepareFail') prep = { ok: false, status: 'insufficient_history', reason: 'ring_miss', anchorTickCount: 0 };
                    }
                    const prebuilt = inp.prebuiltMode === 'null' ? null : prep;
                    const result = await svc.evaluateFactorBp(prebuilt, inp.context || {}, inp.opts || {});
                    return {
                        prep: prep && prep.ok === true
                            ? { ok: true, anchorTickCount: prep.pull.anchorTickCount, capped: prep.pull.capped, fromMem: prep.pull.fromMem }
                            : (prepbrief(prep)),
                        result,
                        stats: pickStats(svc.stats, BP_STAT_KEYS),
                        logs: logger.logs,
                        dbTables: fakeDb.tables,
                        inserts: fakeDb.inserts,
                        factorMode: svc.factorMode,
                        version: svc._version,
                    };
                });
            }
            case 'svc.bpFactorModeDefault': {
                const svc = new M.BPS.BuyPointCheckService({ enabled: true }, null, { arbBotWallets: new Set() });
                return { factorMode: svc.factorMode, version: svc._version, enabled: svc.enabled };
            }
            case 'gl.decideMatrixBatch': {
                let compact;
                if (inp && inp.matrixSpec && inp.matrixSpec.fpStatesByPolicy) {
                    compact = runDecideMatrixFromSpec(inp.matrixSpec);
                    const fresh = runDecideMatrix(inp, true);
                    if (fresh.sectionsDigestAll !== compact.sectionsDigestAll || fresh.count !== compact.count) {
                        throw new Error('harness: matrixSpec 自包含输入与 JS 现算矩阵不一致');
                    }
                } else {
                    const full = runDecideMatrix(inp, false);
                    compact = runDecideMatrix(inp, true);
                    if (full.sectionsDigestAll !== compact.sectionsDigestAll) {
                        throw new Error('harness: matrix compact fp 投影与原 fp 状态决策不一致');
                    }
                }
                const preps = ['ok', 'few', 'partial', 'err', 'absent'];
                const fpNames = ['pass', 'rejectThin', 'rejectWash', 'error', 'none'];
                const afNames = ['reject_low', 'reject_ultra', 'reject_wash', 'burst_exempt', 'restart_exempt',
                    'high_skip', 'high_skip_burst', 'mid_full', 'fail_open', 'insufficient', 'fail', 'error', 'none'];
                const cheatNames = ['healthy', 'healthyBurst', 'unhealthy', 'cheat', 'fail'];
                const bpNames = ['good', 'neutral', 'poorStuffing', 'poorOther', 'insufficient', 'fail', 'error',
                    'soClear', 'soHit', 'none'];
                const reasons = [];
                const primaryCodes = [];
                const sectionStatuses = [];
                const idxOf = (arr, x) => {
                    const i = arr.indexOf(x);
                    if (i >= 0) return i;
                    arr.push(x);
                    return arr.length - 1;
                };
                const tuples = compact.projections.map((p) => [
                    preps.indexOf(p.prepName), compact.policies.indexOf(p.policyName),
                    fpNames.indexOf(p.fpName), afNames.indexOf(p.afName),
                    cheatNames.indexOf(p.cheatName), bpNames.indexOf(p.bpName),
                    p.pass ? 1 : 0,
                    p.primary ? idxOf(primaryCodes, p.primary[1]) : null,
                    p.reason === null ? null : idxOf(reasons, p.reason),
                    p.faProjection ? [p.faProjection.blocked, p.faProjection.reason] : null,
                    p.writeBpRow ? 1 : 0, p.t189SbwBurst ? 1 : 0, p.skipCheat ? 1 : 0,
                    idxOf(sectionStatuses, p.sectionStatuses.join('|')),
                    p.sectionsDigest,
                ]);
                return {
                    count: compact.count,
                    preps,
                    policies: compact.policies,
                    fpNames,
                    afNames,
                    cheatNames,
                    bpNames,
                    dictionaries: { reasons, primaryCodes, sectionStatuses },
                    tupleSchema: ['prepIdx', 'policyIdx', 'fpIdx', 'afIdx', 'cheatIdx', 'bpIdx', 'pass',
                        'primaryCodeIdx', 'reasonIdx', 'faProjection', 'writeBpRow', 't189SbwBurst',
                        'skipCheat', 'sectionStatusIdx', 'sectionsDigest'],
                    tuples,
                    sectionsDigestAll: compact.sectionsDigestAll,
                };
            }
            case 'gl.decideSummary': {
                const input = hasOwn(inp, 'input') ? inp.input : inp;
                const dec = M.GL.decideGateLayer(input);
                const S = dec.sections;
                return {
                    pass: dec.pass,
                    primary: dec.primary,
                    reason: dec.reason,
                    statuses: {
                        factorCheck: S.factorCheck.status,
                        tpaGate: S.tpaGate.status,
                        actFrontGate: S.actFrontGate.status,
                        cheatCheck: S.cheatCheck.status,
                        buyPoint: S.buyPoint.status,
                    },
                    statusUpdate: dec.statusUpdate,
                    faProjection: dec.faProjection,
                    writeBpRow: dec.writeBpRow,
                    t189SbwBurst: dec.t189SbwBurst,
                    skipCheat: dec.skipCheat,
                    gateRowIds: Array.isArray(S.factorCheck.gates) ? S.factorCheck.gates.map((g) => g.id) : null,
                    sectionsDigest: canonicalDigest(S),
                };
            }
            case 'mr.meta': {
                const MR = M.MR;
                const keys = ['v2', 'v1', 'V2', '', null, undefined, 2, ['v2']];
                const isFactor = keys.map((k) => MR.isFactorGeneration(k));
                return {
                    MODULE_NAMES: [...MR.MODULE_NAMES],
                    FACTOR_GENERATION_KEY: MR.FACTOR_GENERATION_KEY,
                    exportKeys: Object.keys(MR),
                    listModuleVersions: MR.listModuleVersions(),
                    isFactorGenerationKeys: keys,
                    isFactorGenerationResults: isFactor,
                };
            }
            case 'gl.cheatCompactProbe': {
                const input = hasOwn(inp, 'input') ? inp.input : inp;
                const dec = M.GL.decideGateLayer(input);
                return {
                    pass: dec.pass,
                    skipCheat: dec.skipCheat,
                    cheatCheck: dec.sections.cheatCheck,
                    primary: dec.primary,
                };
            }
            case 'gl.callExport': {
                const fn = M.GL[inp.fn];
                if (typeof fn !== 'function') throw new Error(`gl.callExport 非函数导出 ${inp.fn}`);
                return fn(...(inp.args || []));
            }
            case 'policy.dormant': {
                const FP = M.FP;
                const PTR = M.PTR;
                const allGateIds = Object.keys(FP.GATE_ARM_CODES);
                const activatedByAny = new Set();
                const activatedByActive = new Set();
                for (const t of PTR.POINT_TYPES) {
                    const eo = engineFpOpts(t.policy);
                    for (const id of allGateIds) {
                        if (FP.gateActivated(id, eo.armClass ?? null, eo.armExempt ?? null, eo.armAllow ?? null, eo.armAdd ?? null)) {
                            activatedByAny.add(id);
                            if (t.active) activatedByActive.add(id);
                        }
                    }
                }
                const dormantGateIds = allGateIds.filter((id) => !activatedByAny.has(id));
                const dormantArmCodes = dormantGateIds.flatMap((id) => FP.GATE_ARM_CODES[id]);
                const allowedUnderAllow = {};
                for (const id of dormantGateIds) allowedUnderAllow[id] = FP.gateActivated(id, null, null, FP.GATE_ARM_CODES[id]);
                const known = new Set([...allGateIds, ...Object.values(FP.GATE_ARM_CODES).flat()]);
                const inert = [...new Set(PTR.POINT_TYPES.flatMap((t) => [
                    ...(Array.isArray(t.policy.factorCheckArmExempt) ? t.policy.factorCheckArmExempt : []),
                    ...(Array.isArray(t.policy.factorCheckArmActivate) ? t.policy.factorCheckArmActivate : []),
                ]).filter((n) => !known.has(n)))];
                return {
                    dormantGateIds,
                    dormantArmCodes,
                    dormantCount: dormantGateIds.length,
                    activatedByAnyCount: activatedByAny.size,
                    activatedByActiveCount: activatedByActive.size,
                    allowedUnderAllow,
                    inertPolicyNames: inert,
                };
            }
            case 'policy.registry': {
                return M.PTR.POINT_TYPES.map((t) => ({
                    id: t.id, active: t.active, label: t.label, condition: t.condition, policy: t.policy,
                }));
            }
            case 'policy.table': {
                const policies = inp.policies || M.PTR.POINT_TYPES.map((t) => ({ id: t.id, active: t.active, policy: t.policy }));
                const rows = policies.map((p) => {
                    const activation = M.GL.resolveGateActivation(p.policy);
                    const usage = M.GL.gateUsage(activation);
                    const eo = engineFpOpts(p.policy);
                    const activatedGateIds = Object.keys(M.FP.GATE_ARM_CODES).filter((id) => M.FP.gateActivated(
                        id, eo.armClass ?? null, eo.armExempt ?? null, eo.armAllow ?? null, eo.armAdd ?? null,
                    ));
                    return {
                        id: p.id, active: p.active, policy: p.policy,
                        activation, usage, engineFpOpts: eo,
                        activatedGateIds, activatedGateCount: activatedGateIds.length,
                    };
                });
                return rows;
            }
            case 'policy.probeType': {
                const t = M.PTR.POINT_TYPES.find((x) => x.id === inp.typeId);
                if (!t) throw new Error(`policy.probeType 找不到 ${inp.typeId}`);
                const activation = M.GL.resolveGateActivation(t.policy);
                const eo = engineFpOpts(t.policy);
                const fpOpts = { ...eo, trendFactors: inp.trendFactors || {} };
                if (inp.prune !== false) fpOpts.pruneInactiveArms = true;
                const fp = M.FP.evaluateFactorPreBuy(inp.snapshot, fpOpts);
                const out = {
                    typeId: t.id, active: t.active, activation, usage: M.GL.gateUsage(activation), engineFpOpts: eo,
                    fp: fpSummaryFromResult(fp, { includeGateIds: true }),
                };
                if (inp.decide === true) {
                    const prep = { ok: true, token: '0xtok', snapshot: {}, pull: { anchorTickCount: 12, capped: false }, meta: {} };
                    const dec = M.GL.decideGateLayer({
                        activation, prep,
                        fp: { status: 'assessed', ...fp },
                        af: { status: 'assessed', act: 'mid', sbw: 'none', wash: null, path: 'mid_full', version: 'AF3', model: 'factor@AF3', arm: 'near_alive', trace: { idlePct: 12 } },
                        cheat: { status: 'analyzed', grade: 'healthy', reasons: [], levels: { stallBurstWave: null }, model: 'factor@CF1' },
                        bp: { status: 'assessed', assessment: { bucket: 'neutral', prob: null, rule: 'gates_passed' }, anchors: { exactEqualBlockMaxWallets: 2 } },
                    });
                    const S = dec.sections;
                    out.decide = {
                        pass: dec.pass, primary: dec.primary, reason: dec.reason,
                        statuses: [S.factorCheck.status, S.tpaGate.status, S.actFrontGate.status, S.cheatCheck.status, S.buyPoint.status],
                        faProjection: dec.faProjection, writeBpRow: dec.writeBpRow, t189SbwBurst: dec.t189SbwBurst,
                        skipCheat: dec.skipCheat, gateRowIds: S.factorCheck.gates.map((g) => g.id),
                    };
                }
                return out;
            }
            case 'bp.buildObservation': {
                return M.BPM.buildBuyPointObservation(inp.answers, inp.anchors);
            }
            case 'svc.stallRestart': {
                return M.STALL.evaluateStallRestart(inp.derived);
            }
            case 'sync.noop': return null;
            default:
                throw new Error(`[harness] 未知 op: ${op.op}`);
        }
    }
}

function prepbrief(prep) {
    if (!prep) return null;
    return { ok: prep.ok, status: prep.status, reason: prep.reason ?? null, anchorTickCount: prep.anchorTickCount ?? null };
}

function categoryCountsOf(gates) {
    const counts = {};
    for (const g of gates) counts[g.category] = (counts[g.category] || 0) + 1;
    return counts;
}
function FP_eval(inp, snap) {
    const FP = mods().FP;
    const opts = hasOwn(inp, 'opts') ? inp.opts : {};
    return FP.evaluateFactorPreBuy(snap, opts);
}

function validateLogicalFixtureShape(def) {
    if (!Array.isArray(def.ops)) throw new Error('[harness] def.ops 须为数组');
    const declared = def.expectIds;
    const fromOps = def.ops.filter((o) => o.expectId !== undefined).map((o) => o.expectId);
    if (new Set(fromOps).size !== fromOps.length) throw new Error('[harness] ops expectId 有重复');
    if (declared !== undefined) {
        const set = new Set(declared);
        if (set.size !== declared.length) throw new Error('[harness] expectIds 有重复');
        if (fromOps.length !== set.size) throw new Error(`[harness] expectIds 数量 ${set.size} != ops expectId ${fromOps.length}`);
        for (const id of fromOps) if (!set.has(id)) throw new Error(`[harness] expectIds 少声明 ${id}`);
        for (const id of declared) if (!fromOps.includes(id)) throw new Error(`[harness] expectIds 多声明 ${id}`);
    }
}

/** 执行单个逻辑 fixture（def.ops 已解码为 JS 值） */
async function executeFixture(def, options = {}) {
    validateLogicalFixtureShape(def);
    const runner = new M3FactorChecksFixtureRunner(def);
    await runner.run();
    const out = {
        expect: runner.expect,
        expectIds: Object.keys(runner.expect),
        jsOnlyExpectIds: Array.isArray(def.jsOnlyExpectIds) ? def.jsOnlyExpectIds.slice() : [],
    };
    if (def.expect !== undefined && options.verify !== false) {
        const expected = def.expect;
        if (expected === null || typeof expected !== 'object' || Array.isArray(expected)) throw new Error('[harness] def.expect 须为对象');
        const expKeys = Object.keys(expected);
        if (expKeys.length !== out.expectIds.length) throw new Error(`[harness] expect 键数 ${expKeys.length} != 实际 ${out.expectIds.length}`);
        for (const k of expKeys) {
            if (!hasOwn(out.expect, k)) throw new Error(`[harness] 实际缺 expect 键 ${k}`);
            const a = JSON.stringify(out.expect[k]);
            const b = JSON.stringify(expected[k]);
            if (a !== b) throw new Error(`[harness] expect[${k}] 不符:\n  actual=${a}\n  fixture=${b}`);
        }
        for (const k of out.expectIds) if (!hasOwn(expected, k)) throw new Error(`[harness] fixture.expect 缺键 ${k}`);
    }
    return out;
}

/** 执行多逻辑 fixture 文件（已解码 `fixtures[].ops` 为 JS 值；expect 为 encoded） */
async function executeFile(fileDef, options = {}) {
    const expect = {};
    const expectIds = [];
    const jsOnly = [];
    for (const fx of fileDef.fixtures) {
        const decodedFx = { ...fx, ops: fx.ops };
        const out = await executeFixture(decodedFx, options);
        for (const id of out.expectIds) {
            if (hasOwn(expect, id)) throw new Error(`[harness] 文件级 expectId 重复: ${id}`);
            expect[id] = out.expect[id];
            expectIds.push(id);
        }
        for (const id of out.jsOnlyExpectIds) jsOnly.push(id);
    }
    if (fileDef.expectIds !== undefined) {
        if (JSON.stringify(fileDef.expectIds) !== JSON.stringify(expectIds)) {
            throw new Error('[harness] 顶层 expectIds 与 fixtures ops 展开不一致');
        }
    }
    if (fileDef.jsOnlyExpectIds !== undefined) {
        if (JSON.stringify(fileDef.jsOnlyExpectIds) !== JSON.stringify(jsOnly)) {
            throw new Error('[harness] 顶层 jsOnlyExpectIds 与 ops 不一致');
        }
    }
    return { expect, expectIds, jsOnlyExpectIds: jsOnly };
}

module.exports = {
    ROOT, FIXED_NOW,
    encode, decode, validateEncoded, sha256,
    canonicalJson, canonicalDigest,
    mods, parseOnlyHitsOrder,
    engineFpOpts, buildMatrixFpStatesByPolicy, runDecideMatrix,
    matrixPrepStates, matrixAfStates, matrixCheatStates, matrixBpStates,
    makeFakeDb, makeCaptureLogger,
    M3FactorChecksFixtureRunner, executeFixture, executeFile,
    fpSummaryFromResult,
};
