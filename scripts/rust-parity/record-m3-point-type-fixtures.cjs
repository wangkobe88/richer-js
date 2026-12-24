#!/usr/bin/env node
'use strict';
/**
 * M3 point-type-routing JS oracle fixture 录制器（零 DB 零网络）。
 *
 * 用法：
 *   node scripts/rust-parity/record-m3-point-type-fixtures.cjs          # 录制并写 rust/fixtures/analysis/point-type/
 *   node scripts/rust-parity/record-m3-point-type-fixtures.cjs --check  # 确定性重放：重算并与现有文件逐字节比对（不写）
 *
 * 所有 expected 均由真实 JS 源码执行得出（require 或 Module._compile 加载原源码 + 内存变异），禁止手算；
 * 坏注册表/坏 AST 注入不修改仓库文件（详见 m3-point-type-harness.cjs 头注）。
 * 编码协议：scripts/rust-parity/core-fixture-codec.cjs（$jsNumber/$jsUndefined/$jsMap/$jsSet/$jsThrow）。
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const codec = require('./core-fixture-codec.cjs');
const H = require('./m3-point-type-harness.cjs');
const { encode, decode, validateEncoded, sha256 } = codec;

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'analysis', 'point-type');
const SPEC_REL = 'docs/rust-migration/specs/richer-analysis/point-type-routing.md';
const BASELINE_COMMIT = '093732b360a3301b47c136114567afcf3b8284df';
const GENERATED_BY = 'scripts/rust-parity/record-m3-point-type-fixtures.cjs';
const SPEC_SHA256 = sha256(fs.readFileSync(path.join(ROOT, SPEC_REL), 'utf8'));

const SOURCE_FILES = [
    'src/market-analysis/point-type-router.js',
    'src/market-analysis/sell-point-type-router.js',
    'src/market-analysis/market-maker-types.js',
    'src/market-analysis/factor-pre-buy-check.js',
    'src/strategies/ConditionEvaluator.js',
    'src/trading-engine/core/gate-layer.js',
    'src/trading-engine/core/entry-premise.js',
    'src/services/FourMemeFactorAggregator.js',
];
const SOURCE_SHA256 = {};
for (const f of SOURCE_FILES.slice().sort()) {
    SOURCE_SHA256[f] = sha256(fs.readFileSync(path.join(ROOT, f), 'utf8'));
}

const PTR = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const SPTR = require(path.join(ROOT, 'src/market-analysis/sell-point-type-router.js'));
const MM = require(path.join(ROOT, 'src/market-analysis/market-maker-types.js'));
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const GL = require(path.join(ROOT, 'src/trading-engine/core/gate-layer.js'));
const EP = require(path.join(ROOT, 'src/trading-engine/core/entry-premise.js'));
const FourMemeFactorAggregator = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));

const ev = new ConditionEvaluator();
const PT_HOOKS = H.loadInstrumentedPointRouter();
const SPT_HOOKS = H.loadInstrumentedSellRouter();

const POINT_TYPES = PTR.POINT_TYPES;
const SELL_POINT_TYPES = SPTR.SELL_POINT_TYPES;
const ALL_IDS = POINT_TYPES.map((t) => t.id);
const POINT_BY_ID = Object.fromEntries(POINT_TYPES.map((t) => [t.id, t]));
const SELL_BY_ID = Object.fromEntries(SELL_POINT_TYPES.map((t) => [t.id, t]));
const MM_TYPES = MM.MARKET_MAKER_BUY_TYPES.slice();
const NON_MM_POINT_TYPE = 'high_hold_retail';

const FA_FACTOR_KEYS = [...new FourMemeFactorAggregator({}).getFactorKeys()].sort();
assert.strictEqual(FA_FACTOR_KEYS.length, 490, `FA 因子键应 490，实测 ${FA_FACTOR_KEYS.length}`);
const FA_FACTOR_KEYS_SHA256 = sha256(FA_FACTOR_KEYS.join('\n'));

const REGULAR_ARM_CODES = H.deriveRegularArmCodes(FP);

function refsOfPoint(id) {
    const t = PT_HOOKS.POINT_TYPES.find((x) => x.id === id);
    if (!t) throw new Error(`refsOfPoint: 找不到 ${id}`);
    return PT_HOOKS.__m3Hooks.refsOf(t).slice();
}
function refsOfSell(id) {
    const t = SPT_HOOKS.SELL_POINT_TYPES.find((x) => x.id === id);
    if (!t) throw new Error(`refsOfSell: 找不到 ${id}`);
    return SPT_HOOKS.__m3Hooks.refsOf(t).slice();
}

// ────────────────────────────── activeById 表 ──────────────────────────────
function isolate(id) {
    const o = {};
    for (const tid of ALL_IDS) o[tid] = (tid === id) || (id !== 'normal' && tid === 'normal');
    return o;
}
const ACTIVE_TABLES = {
    effectiveDefault: PTR.effectivePointTypeActive(null),
    allTrue: Object.fromEntries(ALL_IDS.map((id) => [id, true])),
    allFalse: Object.fromEntries(ALL_IDS.map((id) => [id, false])),
};
for (const id of ALL_IDS) ACTIVE_TABLES[`isolate:${id}`] = isolate(id);

function fullTableExcept(disabledIds) {
    const o = {};
    for (const id of ALL_IDS) o[id] = !disabledIds.includes(id);
    return o;
}

// ────────────────────────────── 因子表满足性合成（输入构造，不是期望） ──────────────────────────────
function atomSets(node, cap = 32) {
    if (!node) return [[]];
    if (node.type === 'AND') {
        const L = atomSets(node.left, cap);
        const R = atomSets(node.right, cap);
        const out = [];
        for (const l of L) for (const r of R) {
            out.push([...l, ...r]);
            if (out.length >= cap) return out.slice(0, cap);
        }
        return out;
    }
    if (node.type === 'OR') {
        return [...atomSets(node.left, cap), ...atomSets(node.right, cap)].slice(0, cap);
    }
    return [[node]];
}

function solveAtoms(atoms) {
    const cons = {};
    const order = [];
    const getC = (k) => {
        if (!cons[k]) { cons[k] = { neStr: [], neNum: [] }; order.push(k); }
        return cons[k];
    };
    for (const n of atoms) {
        if (n.type === 'IS_NULL') { getC(n.operand).isNull = true; continue; }
        if (n.type === 'IS_NOT_NULL') { getC(n.operand).isNotNull = true; continue; }
        const { operator: op, left, right, rightString } = n;
        const c = getC(left);
        if (rightString) {
            if (op === '==' || op === '=') {
                if (c.eqStr !== undefined && c.eqStr !== right) return null;
                c.eqStr = right;
            } else if (op === '!=') c.neStr.push(right);
            else return null;
            continue;
        }
        const rv = Number(right);
        if (!Number.isFinite(rv) || String(right).trim() === '') return null; // 右操作为变量：本文件条件不涉及
        if (op === '>=') c.lo = Math.max(c.lo ?? -Infinity, rv);
        else if (op === '>') { c.lo = Math.max(c.lo ?? -Infinity, rv); c.loStrict = true; }
        else if (op === '<=') c.hi = Math.min(c.hi ?? Infinity, rv);
        else if (op === '<') { c.hi = Math.min(c.hi ?? Infinity, rv); c.hiStrict = true; }
        else if (op === '==' || op === '=') {
            if (c.eqNum !== undefined && c.eqNum !== rv) return null;
            c.eqNum = rv;
        } else if (op === '!=') c.neNum.push(rv);
        else return null;
    }
    const EPS = 1e-3;
    const f = {};
    for (const k of order) {
        const c = cons[k];
        if (c.eqStr !== undefined) {
            if (c.neStr.includes(c.eqStr)) return null;
            f[k] = c.eqStr;
            continue;
        }
        if (c.eqNum !== undefined) {
            if (c.neNum.includes(c.eqNum)) return null;
            f[k] = c.eqNum;
            continue;
        }
        if (c.isNull) {
            if (c.lo !== undefined || c.hi !== undefined || c.isNotNull) return null;
            f[k] = null;
            continue;
        }
        if (c.lo !== undefined || c.hi !== undefined) {
            const lo = c.lo ?? -Infinity;
            const hi = c.hi ?? Infinity;
            if (lo > hi) return null;
            let v;
            if (lo === hi) {
                if (c.loStrict || c.hiStrict) return null;
                v = lo;
            } else if (lo !== -Infinity) {
                v = c.loStrict ? lo + EPS : lo;
                if (hi !== Infinity && v > hi) v = (lo + hi) / 2;
                if (hi !== Infinity && c.hiStrict && v >= hi) v = hi - EPS;
            } else if (hi !== Infinity) {
                v = c.hiStrict ? hi - EPS : hi;
            } else {
                v = 0;
            }
            if (v === null || !Number.isFinite(v)) return null;
            if (c.neNum.includes(v)) v = v + EPS;
            f[k] = v;
            continue;
        }
        if (c.neStr.length) { f[k] = '__m3_other__'; continue; }
        if (c.neNum.length) { f[k] = c.neNum.includes(0) ? 1 : 0; continue; }
        f[k] = c.isNotNull ? 0 : 0;
    }
    return f;
}

function synthForConditions(condStrings) {
    const parsed = condStrings.map((c) => ev.parseCondition(c));
    const sets = parsed.map((ast) => atomSets(ast, 32));
    let steps = 0;
    let found = null;
    const dfs = (i, acc) => {
        if (found || steps > 5000) return;
        steps++;
        if (i === sets.length) {
            const f = solveAtoms(acc);
            if (!f) return;
            for (const ast of parsed) {
                let ok = false;
                try { ok = ev.evaluate(ast, f) === true; } catch (_) { ok = false; }
                if (!ok) return;
            }
            found = f;
            return;
        }
        for (const s of sets[i]) dfs(i + 1, [...acc, ...s]);
    };
    dfs(0, []);
    if (!found) throw new Error(`synthForConditions: 无法合成满足表 (${condStrings.length} 条条件)`);
    return found;
}

const BASE_FACTORS = {};
for (const t of POINT_TYPES) {
    if (t.id === 'normal') continue;
    BASE_FACTORS[t.id] = synthForConditions([t.condition]);
    const ok = ev.evaluate(t.condition, BASE_FACTORS[t.id]) === true;
    if (!ok) throw new Error(`BASE_FACTORS[${t.id}] 未满足条件`);
}

const DELETE_KEY = Symbol('delete-key');

function findNearMiss(cond, base) {
    const ast = ev.parseCondition(cond);
    const candidatesOf = (v) => {
        if (typeof v === 'number') return [v - 1, v + 1, v - 0.001, v + 0.001, v * 1.01, v * 0.99, v - 10, v + 10, 0, -1, 1, 1e9, -1e9, null, 'x'];
        if (typeof v === 'string') return ['__m3_other__', null, 0, 1];
        if (v === null) return [0, 1, 'x'];
        return [1, 0, null];
    };
    for (const k of Object.keys(base)) {
        for (const cand of candidatesOf(base[k])) {
            if (Object.is(cand, base[k])) continue;
            const f = { ...base, [k]: cand };
            let hit = false;
            try { hit = ev.evaluate(ast, f) === true; } catch (_) { hit = false; }
            if (!hit) return { factors: f, changedKey: k };
        }
    }
    for (const k of Object.keys(base)) {
        const f = { ...base };
        delete f[k];
        let hit = false;
        try { hit = ev.evaluate(ast, f) === true; } catch (_) { hit = false; }
        if (!hit) return { factors: f, changedKey: `${k}:deleted` };
    }
    throw new Error(`findNearMiss: 找不到近失 (cond=${cond.slice(0, 60)}…)`);
}

// 真实盘面夹具（来自单测/案源；作为输入构造，期望仍由 JS 执行）
const GOLDEN_COLD_PIT = {
    tokenAgeSec: 600, buyVolumeBnb: 8, currentVsLaunchPct: 25.7, athVsLaunchPct: 76.9,
    mcapFromPeakPct: 28.8, bigBuyersCount: 9, bigBuyersHeldDust: 7, famousCopyWalletCircPct: 6.44,
    famousParticipantWallets: 2, actTotalBnb15s: 0.072, actTotalBnb30s: 0.174, actTotalBnb60s: 0.18,
    actTotalBnb90s: 0.18, famousFollowSlotMaxWallets: 4, notoriousWalletCircPct: 18.7,
    actTotalBnb60Ex15Buy: 0, actTotalBnb90Ex60Buy: 0, anchorTickIsBuy: 1, anchor15sMaxBuyBnb: 0.006,
    earlyReturn: 25.7, maxTickGapSec: 600, tradeCount: 20,
};

const CLEAN_SNAPSHOT = () => ({
    ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }],
    buyDerived: { activity: { nearTail10BuyN: 3 } }, cheatDerived: {},
});
const THIN_SNAPSHOT = () => ({
    ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }],
    buyDerived: { activity: { nearTail10BuyN: 3 }, famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5 } },
    cheatDerived: { totalBuyBnb: 1 },
});
const DUMPING_SNAPSHOT = () => ({
    ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }],
    buyDerived: { activity: { nearTail10BuyN: 3 }, chg30Pct: -20, famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5 } },
    cheatDerived: { totalBuyBnb: 5 },
});
const TREND_HOLDER_LOSS = { holderTrendSlope: -0.06, holderTrendGrowthRatio: -30 };
const TREND_WASH = { buyCountRatioPct: 81.6, washWalletCount: 6 };
const TREND_CROWD = { crowdWallets30s: 15 };
const TREND_RISE_ABSENT = { riseLegSec: 0, fallLegSec: 15 };
const TREND_SPIKE_END = { riseLegSec: 30, riseLegAmplPct: 14, riseLegTailJumpSharePct: 60 };

// ────────────────────────────── fixture 构建/自检框架 ──────────────────────────────
const ALL_FIXTURES = [];
const JS_ONLY_IDS_BY_FILE = {};

function finalizeFixture(spec) {
    const {
        fixtureId, file, module, jsModule, description, ops, extra = {},
    } = spec;
    const expectIds = ops.map((o) => o.expectId);
    const jsOnlyExpectIds = ops.filter((o) => o.jsOnly === true).map((o) => o.expectId);
    const raw = {
        schemaVersion: 1,
        fixtureId,
        file,
        module,
        jsModule,
        baselineCommit: BASELINE_COMMIT,
        spec: SPEC_REL,
        specSha256: SPEC_SHA256,
        nodeVersion: process.version,
        generatedBy: GENERATED_BY,
        sourceSha256: SOURCE_SHA256,
        encoding: {
            codec: 'scripts/rust-parity/core-fixture-codec.cjs',
            conventions: 'NaN/±Infinity/-0→$jsNumber; undefined→$jsUndefined; Set→$jsSet; Map→$jsMap; Error→$jsThrow; 缺失键≠null（域内对象缺键即不出现）',
        },
        description,
        ...extra,
        expectIds,
        ops: ops.map((o) => encode(o)),
        expect: null,
    };
    if (jsOnlyExpectIds.length) raw.jsOnlyExpectIds = jsOnlyExpectIds;

    // 1) 首次真实 JS 执行（ops 参数字已为 JS 值）→ 产出 encoded expect
    const decodedChecks = {
        ...raw,
        ops: ops, // 原始 JS 值输入
    };
    const run1 = H.executeFixture(decodedChecks, { verify: false });
    raw.expect = run1.expect;
    validateEncoded(raw.ops, `${fixtureId}.ops`);
    validateEncoded(raw.expect, `${fixtureId}.expect`);

    // 2) 确定性重放：从编码后的 ops 解码再执行，expect 必须逐键相等（含键序）
    const decodedOps = raw.ops.map((o) => decode(o));
    const replayDef = { ...raw, ops: decodedOps };
    const run2 = H.executeFixture(replayDef, { verify: false });
    assert.deepStrictEqual(run2.expect, raw.expect, `${fixtureId}: 重放 expect 不一致`);
    assert.deepStrictEqual(Object.keys(run2.expect), raw.expectIds, `${fixtureId}: expect 键序不一致`);

    // 3) fixtureSha256 可重算（同 fa fixture 约定）
    raw.fixtureSha256 = sha256(JSON.stringify(raw, null, 2));
    const copy = { ...raw };
    delete copy.fixtureSha256;
    assert.strictEqual(sha256(JSON.stringify(copy, null, 2)), raw.fixtureSha256, `${fixtureId}: fixtureSha256 不自洽`);

    // 4) 路径泄漏检查
    const text = JSON.stringify(raw, null, 2);
    for (const needle of [ROOT, '/Users/', '/home/']) {
        if (text.includes(needle)) throw new Error(`${fixtureId}: fixture 泄漏本机路径 ${needle}`);
    }
    if (JS_ONLY_IDS_BY_FILE[file] === undefined) {
        JS_ONLY_IDS_BY_FILE[file] = jsOnlyExpectIds.slice();
    }
    ALL_FIXTURES.push({ raw, text: text + '\n', spec });
    return raw;
}

function mk(expectId, op, extra = {}) {
    return { ...op, ...extra, expectId };
}

// ══════════════════════════════════════════════════════════════════════
// 1. registry_pt333.json
// ══════════════════════════════════════════════════════════════════════
function buildRegistryPt333() {
    const ops = [
        mk('point_registry_dump', { op: 'getRegistryDump' }),
        mk('point_constants', { op: 'getPointConstants' }),
        mk('mm_types_info', { op: 'getMarketMakerInfo' }),
    ];
    return finalizeFixture({
        fixtureId: 'm3-point-registry-pt333',
        file: 'registry_pt333.json',
        module: 'richer-strategy::point_type',
        jsModule: [
            'src/market-analysis/point-type-router.js',
            'src/market-analysis/sell-point-type-router.js',
            'src/market-analysis/market-maker-types.js',
        ],
        description: 'PT333/SFT8 注册表数据面：29 条 POINT_TYPES（JS 原形，7 条 premise 键存在 / 22 条无 premise 键，premiseKeyPresent 显式记录避免与 point_types_v1.json 的 "premise":null 伪差异）、全部导出常量文本（*_CONDITION / STEADY_* / ACTIVITY_LINES / BURST_LINES / NOT_BURST_CONDITION）、13 类做市清单与两条件串',
        extra: {
            versions: {
                POINT_TYPE_VERSION: PTR.POINT_TYPE_VERSION,
                SELL_POINT_TYPE_VERSION: SPTR.SELL_POINT_TYPE_VERSION,
            },
            premiseKeyConvention: {
                js: '7 条带 premise 对象、22 条无 premise 键；point_types_v1.json 对 22 条写 "premise": null（T2 解析为 None，语义等价）',
                premiseKeyPresent: '逐条记录 premise 键是否 own 存在（JS 形状）；Rust 侧比较时以 None 等价',
            },
        },
        ops,
    });
}

// ══════════════════════════════════════════════════════════════════════
// 2. classify_point_truth.json
// ══════════════════════════════════════════════════════════════════════
function boundaryCase(ops, id, tag, overrides, description) {
    const f = { ...BASE_FACTORS[id] };
    for (const [k, v] of Object.entries(overrides)) {
        if (v === DELETE_KEY) delete f[k];
        else f[k] = v;
    }
    ops.push(mk(`pt_boundary_${id}_${tag}`, {
        op: 'classifyPointType', factors: f, activeByIdRef: `isolate:${id}`,
        targetType: id, boundaryTag: tag, ...(description ? { description } : {}),
    }));
}

function buildClassifyPointTruth() {
    const ops = [];
    for (const t of POINT_TYPES) {
        if (t.id === 'normal') {
            ops.push(mk('pt_truth_normal_hit', {
                op: 'classifyPointType', factors: {}, activeByIdRef: 'isolate:normal', targetType: 'normal', kind: 'hit',
            }));
            ops.push(mk('pt_truth_normal_miss_null', {
                op: 'classifyPointType', factors: {}, activeByIdRef: 'allFalse', targetType: 'normal', kind: 'near_miss',
            }));
            continue;
        }
        const base = BASE_FACTORS[t.id];
        ops.push(mk(`pt_truth_${t.id}_hit`, {
            op: 'classifyPointType', factors: base, activeByIdRef: `isolate:${t.id}`, targetType: t.id, kind: 'hit',
        }));
        const nm = findNearMiss(t.condition, base);
        ops.push(mk(`pt_truth_${t.id}_miss`, {
            op: 'classifyPointType', factors: nm.factors, activeByIdRef: `isolate:${t.id}`,
            targetType: t.id, kind: 'near_miss', nearMissKey: nm.changedKey,
        }));
    }

    // normal 兜底（空/null/undefined 因子表；全激活表也不命中）
    ops.push(mk('pt_normal_empty_default', { op: 'classifyPointType', factors: {}, activeById: null }));
    ops.push(mk('pt_normal_empty_all_true', { op: 'classifyPointType', factors: {}, activeByIdRef: 'allTrue' }));
    ops.push(mk('pt_normal_null_factors', { op: 'classifyPointType', factors: null, activeByIdRef: 'allTrue' }));
    ops.push(mk('pt_normal_undefined_factors', { op: 'classifyPointType', factors: undefined, activeByIdRef: 'allTrue' }));
    ops.push(mk('pt_normal_zero_factors', { op: 'classifyPointType', factors: 0, activeByIdRef: 'allTrue' }));
    ops.push(mk('pt_normal_normal_disabled_null', { op: 'classifyPointType', factors: {}, activeByIdRef: 'allFalse' }));

    // 真实案源帧（MOYNOK 黄金坑）
    ops.push(mk('pt_moynok_famous_hit', {
        op: 'classifyPointType', factors: GOLDEN_COLD_PIT, activeByIdRef: 'isolate:famous_holder_cold_pit',
        kind: 'hit', source: 'MOYNOK 黄金坑案源帧', targetType: 'famous_holder_cold_pit',
    }));

    // 缺失因子（键缺席，非 null）方向：裸比较恒 false；IS NULL 臂对缺席=true
    {
        const fMiss = { ...BASE_FACTORS.market_maker_rhythm_pit };
        delete fMiss.actTotalBnb;
        ops.push(mk('pt_missing_required_key_rhythm', {
            op: 'classifyPointType', factors: fMiss, activeByIdRef: 'isolate:market_maker_rhythm_pit',
            targetType: 'market_maker_rhythm_pit', kind: 'missing_factor_miss', missingKey: 'actTotalBnb',
        }));
        const fIsNullMiss = { ...BASE_FACTORS.unfired_low_activity };
        delete fIsNullMiss.athVsLaunchPct;
        ops.push(mk('pt_missing_required_key_unfired', {
            op: 'classifyPointType', factors: fIsNullMiss, activeByIdRef: 'isolate:unfired_low_activity',
            targetType: 'unfired_low_activity', kind: 'missing_factor_miss', missingKey: 'athVsLaunchPct',
        }));
        const fIsoNullMiss = {
            ...BASE_FACTORS.unfired_low_activity,
            burstStallMs: 30000, burstWaveSec: 30, burstWaveBuyN: 3, burstWaveSellBnb: 0.048,
        };
        // burstWaveBuyBnb 键缺席 → 补集 IS NULL 臂 true → unfired 命中；snapshot 不含缺失键
        ops.push(mk('pt_missing_burst_key_isnull_arm_unfired', {
            op: 'classifyPointType', factors: fIsoNullMiss, activeByIdRef: 'isolate:unfired_low_activity',
            targetType: 'unfired_low_activity', kind: 'missing_factor_isnull_arm', missingKey: 'burstWaveBuyBnb',
        }));
    }

    // ── 边界（§3.2 阈值恰线，逐项由 JS 执行定值） ──
    // unfired / NOT_BURST
    boundaryCase(ops, 'unfired_low_activity', 'burst_all_five_satisfied', {
        burstStallMs: 30000, burstWaveSec: 30, burstWaveBuyBnb: 0.29, burstWaveBuyN: 3, burstWaveSellBnb: 0.048,
    });
    boundaryCase(ops, 'unfired_low_activity', 'burst_sell_0_049_strict_boundary', {
        burstStallMs: 30000, burstWaveSec: 30, burstWaveBuyBnb: 0.29, burstWaveBuyN: 3, burstWaveSellBnb: 0.049,
    });
    boundaryCase(ops, 'unfired_low_activity', 'burst_key_null_complement_arm', {
        burstStallMs: 30000, burstWaveSec: 30, burstWaveBuyBnb: null, burstWaveBuyN: 3, burstWaveSellBnb: 0.049,
    });
    boundaryCase(ops, 'unfired_low_activity', 'ath_79_999', { athVsLaunchPct: 79.999 });
    boundaryCase(ops, 'unfired_low_activity', 'ath_80', { athVsLaunchPct: 80 });
    boundaryCase(ops, 'unfired_low_activity', 'tradeCount_35', { tradeCount: 35 });
    boundaryCase(ops, 'unfired_low_activity', 'tradeCount_36', { tradeCount: 36 });
    boundaryCase(ops, 'unfired_low_activity', 'act30_0_489', { actTotalBnb30s: 0.489, actTraders: 5 });
    boundaryCase(ops, 'unfired_low_activity', 'act30_0_49_fail_arm2_ok', { actTotalBnb30s: 0.49, actTraders: 1 });
    boundaryCase(ops, 'unfired_low_activity', 'act30_0_49_arm2_miss', { actTotalBnb30s: 0.49, actTraders: 2 });

    // rhythm
    boundaryCase(ops, 'market_maker_rhythm_pit', 'tradedBlk_7', { tradedBlkCount: 7 });
    boundaryCase(ops, 'market_maker_rhythm_pit', 'tradedBlk_6', { tradedBlkCount: 6 });
    boundaryCase(ops, 'market_maker_rhythm_pit', 'span_7', { minMaxBlockSpan: 7 });
    boundaryCase(ops, 'market_maker_rhythm_pit', 'span_6', { minMaxBlockSpan: 6 });
    boundaryCase(ops, 'market_maker_rhythm_pit', 'curVs_212', { currentVsLaunchPct: 212 });
    boundaryCase(ops, 'market_maker_rhythm_pit', 'curVs_211_999', { currentVsLaunchPct: 211.999 });
    boundaryCase(ops, 'market_maker_rhythm_pit', 'density_55', { bundleBlockDensityPct: 55 });
    boundaryCase(ops, 'market_maker_rhythm_pit', 'density_54_999', { bundleBlockDensityPct: 54.999 });
    boundaryCase(ops, 'market_maker_rhythm_pit', 'firstShare_24_999', { firstBlockBuyAmountSharePct: 24.999 });
    boundaryCase(ops, 'market_maker_rhythm_pit', 'firstShare_25', { firstBlockBuyAmountSharePct: 25 });
    boundaryCase(ops, 'market_maker_rhythm_pit', 'top1_15', { top1HolderSupplyPct: 15 });
    boundaryCase(ops, 'market_maker_rhythm_pit', 'top1_15_001', { top1HolderSupplyPct: 15.001 });
    boundaryCase(ops, 'market_maker_rhythm_pit', 'top2_40', { top2HolderCircPct: 40 });
    boundaryCase(ops, 'market_maker_rhythm_pit', 'top2_40_001', { top2HolderCircPct: 40.001 });
    boundaryCase(ops, 'market_maker_rhythm_pit', 'actTotal_3_749_curVs_150', { actTotalBnb: 3.749, currentVsLaunchPct: 150 });
    boundaryCase(ops, 'market_maker_rhythm_pit', 'famous_or_all_false', {
        famousLifetimeBuyN: 0, currentVsLaunchPct: 150, blockLiquidityMedBnb: 0.5, blockLiquidityCv: 1.5,
    });

    // mm_early_confirm / mm_early_sellpoint_block / famous / peakcap / effective_buy
    boundaryCase(ops, 'mm_early_confirm', 'tradedBlk_5', { tradedBlkCount: 5 });
    boundaryCase(ops, 'mm_early_confirm', 'tradedBlk_4', { tradedBlkCount: 4 });
    boundaryCase(ops, 'mm_early_confirm', 'act_2_1', { actTotalBnb: 2.1 });
    boundaryCase(ops, 'mm_early_confirm', 'act_2_099', { actTotalBnb: 2.099 });
    boundaryCase(ops, 'mm_early_confirm', 'curVs_80', { currentVsLaunchPct: 80 });
    boundaryCase(ops, 'mm_early_confirm', 'curVs_79_999', { currentVsLaunchPct: 79.999 });
    boundaryCase(ops, 'mm_early_confirm', 'age_4', { tokenAgeSec: 4 });
    boundaryCase(ops, 'mm_early_confirm', 'age_3_999', { tokenAgeSec: 3.999 });
    boundaryCase(ops, 'mm_early_sellpoint_block', 'curBlockChg_-8_5', { curBlockChgPct: -8.5 });
    boundaryCase(ops, 'mm_early_sellpoint_block', 'curBlockChg_-8_499', { curBlockChgPct: -8.499 });
    boundaryCase(ops, 'mm_early_sellpoint_block', 'curBlockTotal_0_47', { curBlockTotalBnb: 0.47 });
    boundaryCase(ops, 'mm_early_sellpoint_block', 'curBlockTotal_0_4699', { curBlockTotalBnb: 0.4699 });
    boundaryCase(ops, 'mm_early_sellpoint_block', 'curBlockSellShare_51_8', { curBlockSellSharePct: 51.8 });
    boundaryCase(ops, 'mm_early_sellpoint_block', 'curBlockSellShare_51_799', { curBlockSellSharePct: 51.799 });
    boundaryCase(ops, 'mm_early_sellpoint_block', 'curBlockSellShare_99', { curBlockSellSharePct: 99 });
    boundaryCase(ops, 'mm_early_sellpoint_block', 'curBlockSellShare_99_001', { curBlockSellSharePct: 99.001 });
    boundaryCase(ops, 'mm_early_sellpoint_block', 'dump_1', { curBlockSellBundleDump: 1 });
    boundaryCase(ops, 'mm_early_sellpoint_famous', 'recentFamousSell_0_795', { recentFamousSellBnb: 0.795 });
    boundaryCase(ops, 'mm_early_sellpoint_famous', 'recentFamousSell_0_7951', { recentFamousSellBnb: 0.7951 });
    boundaryCase(ops, 'mm_early_sellpoint_peakcap', 'peakMcap_50', { peakMcapBnb: 50 });
    boundaryCase(ops, 'mm_early_sellpoint_peakcap', 'peakMcap_50_001', { peakMcapBnb: 50.001 });
    boundaryCase(ops, 'mm_early_sellpoint_effective_buy', 'curBlockBuy_0_05', { curBlockBuyBnb: 0.05 });
    boundaryCase(ops, 'mm_early_sellpoint_effective_buy', 'curBlockBuy_0_0499', { curBlockBuyBnb: 0.0499 });
    boundaryCase(ops, 'mm_early_absorption_rebound', 'curBlockBuy_0_2', { curBlockBuyBnb: 0.2 });
    boundaryCase(ops, 'mm_early_absorption_rebound', 'curBlockBuy_0_1999', { curBlockBuyBnb: 0.1999 });
    boundaryCase(ops, 'mm_early_absorption_rebound', 'prevSellShare_60', { prevBlockSellSharePct: 60 });
    boundaryCase(ops, 'mm_early_absorption_rebound', 'prevSellShare_59_999', { prevBlockSellSharePct: 59.999 });
    boundaryCase(ops, 'mm_early_absorption_rebound', 'curSellShare_50', { curBlockSellSharePct: 50 });
    boundaryCase(ops, 'mm_early_absorption_rebound', 'curSellShare_50_001', { curBlockSellSharePct: 50.001 });

    // organic momentum / HMCT
    boundaryCase(ops, 'mm_early_organic_momentum', 'gmgn_60', { gmgnRouterBuySharePct: 60 });
    boundaryCase(ops, 'mm_early_organic_momentum', 'gmgn_60_001', { gmgnRouterBuySharePct: 60.001 });
    boundaryCase(ops, 'mm_early_organic_momentum', 'riseSpeed_450', { riseSpeed: 450 });
    boundaryCase(ops, 'mm_early_organic_momentum', 'riseSpeed_449_999', { riseSpeed: 449.999 });
    boundaryCase(ops, 'mm_early_organic_momentum', 'act_2_099', { actTotalBnb: 2.099 });
    boundaryCase(ops, 'mm_early_organic_momentum', 'tradedBlk_4', { tradedBlkCount: 4 });
    boundaryCase(ops, 'high_momentum_cool_turnover', 'chg30_175', { chg30Pct: 175 });
    boundaryCase(ops, 'high_momentum_cool_turnover', 'chg30_174_999', { chg30Pct: 174.999 });
    boundaryCase(ops, 'high_momentum_cool_turnover', 'relTrades_70', { relTrades180s: 70 });
    boundaryCase(ops, 'high_momentum_cool_turnover', 'relTrades_70_001', { relTrades180s: 70.001 });
    boundaryCase(ops, 'high_momentum_cool_turnover', 'buyCount_42', { buyCount: 42 });
    boundaryCase(ops, 'high_momentum_cool_turnover', 'buyCount_43', { buyCount: 43 });

    // market_maker_late_pit / shakeout
    boundaryCase(ops, 'market_maker_late_pit', 'age_120', { tokenAgeSec: 120 });
    boundaryCase(ops, 'market_maker_late_pit', 'age_119_999', { tokenAgeSec: 119.999 });
    boundaryCase(ops, 'market_maker_late_pit', 'age_449_999', { tokenAgeSec: 449.999 });
    boundaryCase(ops, 'market_maker_late_pit', 'age_450', { tokenAgeSec: 450 });
    boundaryCase(ops, 'market_maker_late_pit', 'chg30_10', { chg30Pct: 10 });
    boundaryCase(ops, 'market_maker_late_pit', 'chg30_9_999', { chg30Pct: 9.999 });
    boundaryCase(ops, 'market_maker_late_pit', 'priceVsMean180_10', { priceVsMean180Pct: 10 });
    boundaryCase(ops, 'market_maker_late_pit', 'priceVsMean180_9_999', { priceVsMean180Pct: 9.999 });
    boundaryCase(ops, 'market_maker_late_pit', 'ath_300', { athVsLaunchPct: 300 });
    boundaryCase(ops, 'market_maker_late_pit', 'ath_300_001', { athVsLaunchPct: 300.001 });

    // epr_absorption / early_pullback_hold_refined / quiet_hold_low_turnover
    boundaryCase(ops, 'epr_absorption', 'age_45', { tokenAgeSec: 45 });
    boundaryCase(ops, 'epr_absorption', 'age_44_999', { tokenAgeSec: 44.999 });
    boundaryCase(ops, 'epr_absorption', 'age_1200', { tokenAgeSec: 1200 });
    boundaryCase(ops, 'epr_absorption', 'age_1200_001', { tokenAgeSec: 1200.001 });
    boundaryCase(ops, 'epr_absorption', 'drawdown_25', { maxDrawdownFromPeakPct: 25 });
    boundaryCase(ops, 'epr_absorption', 'drawdown_24_999', { maxDrawdownFromPeakPct: 24.999 });
    boundaryCase(ops, 'epr_absorption', 'drawdown_60', { maxDrawdownFromPeakPct: 60 });
    boundaryCase(ops, 'epr_absorption', 'drawdown_60_001', { maxDrawdownFromPeakPct: 60.001 });
    boundaryCase(ops, 'epr_absorption', 'sellStreak_0', { sellStreakBlocks: 0 });
    boundaryCase(ops, 'epr_absorption', 'curBlockTotal_0_2999', { curBlockTotalBnb: 0.2999 });
    boundaryCase(ops, 'epr_absorption', 'curSellShare_70_001', { curBlockSellSharePct: 70.001 });
    boundaryCase(ops, 'epr_absorption', 'dump_1', { curBlockSellBundleDump: 1 });
    boundaryCase(ops, 'early_pullback_hold_refined', 'buyTick_0_1', { buyTickBnb: 0.1 });
    boundaryCase(ops, 'early_pullback_hold_refined', 'buyTick_0_0999', { buyTickBnb: 0.0999 });
    boundaryCase(ops, 'early_pullback_hold_refined', 'anchorBuy_0', { anchorTickIsBuy: 0 });
    boundaryCase(ops, 'early_pullback_hold_refined', 'age_44_999', { tokenAgeSec: 44.999 });
    boundaryCase(ops, 'early_pullback_hold_refined', 'age_1200_001', { tokenAgeSec: 1200.001 });
    boundaryCase(ops, 'quiet_hold_low_turnover', 'age_300', { tokenAgeSec: 300 });
    boundaryCase(ops, 'quiet_hold_low_turnover', 'age_299_999', { tokenAgeSec: 299.999 });
    boundaryCase(ops, 'quiet_hold_low_turnover', 'minMcap_10', { minMcap180s: 10 });
    boundaryCase(ops, 'quiet_hold_low_turnover', 'minMcap_9_999', { minMcap180s: 9.999 });
    boundaryCase(ops, 'quiet_hold_low_turnover', 'act60_1', { actTotalBnb60s: 1 });
    boundaryCase(ops, 'quiet_hold_low_turnover', 'act60_1_001', { actTotalBnb60s: 1.001 });
    boundaryCase(ops, 'early_sell_absorption_rebound', 'curBlockTotal_0_2999', { curBlockTotalBnb: 0.2999 });
    boundaryCase(ops, 'early_sell_absorption_rebound', 'curSellShare_50_001', { curBlockSellSharePct: 50.001 });
    boundaryCase(ops, 'early_sell_absorption_rebound', 'curBlockChg_4_999', { curBlockChgPct: 4.999 });
    boundaryCase(ops, 'famous_holder_cold_pit', 'famousCirc_4_999', { famousCopyWalletCircPct: 4.999 });
    boundaryCase(ops, 'famous_holder_cold_pit', 'famousParticipants_1', { famousParticipantWallets: 1 });
    boundaryCase(ops, 'famous_holder_cold_pit', 'maxTickGap_299_999', { maxTickGapSec: 299.999 });
    boundaryCase(ops, 'famous_holder_cold_pit', 'notorious_30_001', { notoriousWalletCircPct: 30.001 });
    boundaryCase(ops, 'famous_holder_cold_pit', 'famousFollow_8', { famousFollowSlotMaxWallets: 8 });
    boundaryCase(ops, 'famous_holder_cold_pit', 'famousFollow_9', { famousFollowSlotMaxWallets: 9 });

    return finalizeFixture({
        fixtureId: 'm3-point-classify-truth',
        file: 'classify_point_truth.json',
        module: 'richer-strategy::point_type::classify',
        jsModule: ['src/market-analysis/point-type-router.js', 'src/strategies/ConditionEvaluator.js'],
        description: 'classifyPointType 逐类型正例（29，含 18 inactive，全用 29 键隔离表 isolate(id)）+ 每类型近失（翻转单键 → normal/null）+ normal 兜底（空/null/undefined/停用 normal）+ MOYNOK 案源帧 + §3.2 阈值恰线边界表；期望为完整 {type,label,policy,version,snapshot}（键序固定）',
        extra: {
            activeTablePolicy: {
                isolation: 'isolate(id)：全 29 键，目标 id=true；目标非 normal 时 normal=true；其余全 false。不得用旧 {[id]:true} 写法。',
                tables: '见 activeTables（effectiveDefault / allTrue / allFalse / isolate:<29 个 id>，均完整 29 键）',
            },
            activeTables: ACTIVE_TABLES,
        },
        ops,
    });
}

// ══════════════════════════════════════════════════════════════════════
// 3. classify_point_activation.json
// ══════════════════════════════════════════════════════════════════════
function buildClassifyPointActivation() {
    const ops = [];
    const activeIds = POINT_TYPES.filter((t) => t.active !== false && t.id !== 'normal').map((t) => t.id);
    const inactiveIds = POINT_TYPES.filter((t) => t.active === false).map((t) => t.id);
    const rhythmBase = BASE_FACTORS.market_maker_rhythm_pit;

    ops.push(mk('act_null_default_rhythm', { op: 'classifyPointType', factors: rhythmBase, activeById: null }));
    ops.push(mk('act_absent_active_rhythm', { op: 'classifyPointType', factors: rhythmBase }));
    ops.push(mk('act_empty_obj_rhythm', { op: 'classifyPointType', factors: rhythmBase, activeById: {} }));
    ops.push(mk('act_effective_default_rhythm', { op: 'classifyPointType', factors: rhythmBase, activeByIdRef: 'effectiveDefault' }));
    ops.push(mk('act_all_true_rhythm', { op: 'classifyPointType', factors: rhythmBase, activeByIdRef: 'allTrue' }));
    ops.push(mk('act_default_inactive_famous_is_normal', {
        op: 'classifyPointType', factors: GOLDEN_COLD_PIT, activeById: null,
    }));
    ops.push(mk('act_isolate_famous_true', {
        op: 'classifyPointType', factors: GOLDEN_COLD_PIT, activeByIdRef: 'isolate:famous_holder_cold_pit',
    }));

    for (const id of inactiveIds) {
        ops.push(mk(`act_inactive_isolate_on_${id}`, {
            op: 'classifyPointType', factors: BASE_FACTORS[id], activeByIdRef: `isolate:${id}`,
            targetType: id, kind: 'inactive_isolated_true',
        }));
        ops.push(mk(`act_inactive_default_${id}`, {
            op: 'classifyPointType', factors: BASE_FACTORS[id], activeById: null,
            targetType: id, kind: 'inactive_registry_default',
        }));
    }

    for (const id of activeIds) {
        // 隔离停用：只开 normal → 回 normal
        ops.push(mk(`act_active_isolate_off_${id}`, {
            op: 'classifyPointType', factors: BASE_FACTORS[id], activeByIdRef: 'isolate:normal',
            targetType: id, kind: 'active_isolated_off',
        }));
        // 部分表 {id:false}：缺键回注册表默认 → 回落后续/normal
        ops.push(mk(`act_active_partial_off_${id}`, {
            op: 'classifyPointType', factors: BASE_FACTORS[id], activeById: { [id]: false },
            targetType: id, kind: 'active_partial_off',
        }));
        // 全激活表再停用本类型 → 后续首匹配（或无 → normal）
        ops.push(mk(`act_active_alltrue_off_${id}`, {
            op: 'classifyPointType', factors: BASE_FACTORS[id], activeById: fullTableExcept([id]),
            targetType: id, kind: 'active_alltrue_off',
        }));
    }

    // 手构 normal:false 且其余全不中 → null
    ops.push(mk('act_all_false_normal_off_null', {
        op: 'classifyPointType', factors: rhythmBase, activeByIdRef: 'allFalse',
    }));
    ops.push(mk('act_pick_normal_false_isolate', {
        op: 'classifyPointType', factors: {}, activeById: { ...isolate('normal'), normal: false },
    }));

    // 缺键回退注册表默认：isolate-all-false 剔除 rhythm 键 → rhythm 回默认 true
    const missingRhythm = fullTableExcept(ALL_IDS);
    delete missingRhythm.market_maker_rhythm_pit;
    missingRhythm.normal = true;
    ops.push(mk('act_missing_key_active_falls_back_true', {
        op: 'classifyPointType', factors: rhythmBase, activeById: missingRhythm,
    }));
    const missingFamous = fullTableExcept(ALL_IDS);
    delete missingFamous.famous_holder_cold_pit;
    missingFamous.normal = true;
    ops.push(mk('act_missing_key_inactive_falls_back_false', {
        op: 'classifyPointType', factors: GOLDEN_COLD_PIT, activeById: missingFamous,
    }));

    // 严格 === true 语义（非布尔 truthy 不激活 / falsy 不激活）
    const isoTruthy = { ...isolate('famous_holder_cold_pit'), famous_holder_cold_pit: 1 };
    ops.push(mk('act_strict_truthy_number_1', {
        op: 'classifyPointType', factors: GOLDEN_COLD_PIT, activeById: isoTruthy,
    }));
    const isoStr = { ...isolate('famous_holder_cold_pit'), famous_holder_cold_pit: 'true' };
    ops.push(mk('act_strict_truthy_string', {
        op: 'classifyPointType', factors: GOLDEN_COLD_PIT, activeById: isoStr,
    }));
    const isoFalse = { ...isolate('famous_holder_cold_pit'), famous_holder_cold_pit: false };
    ops.push(mk('act_strict_truthy_false_value', {
        op: 'classifyPointType', factors: GOLDEN_COLD_PIT, activeById: isoFalse,
    }));
    const isoNumber = { ...isolate('market_maker_rhythm_pit'), market_maker_rhythm_pit: 1 };
    ops.push(mk('act_strict_truthy_active_number_1', {
        op: 'classifyPointType', factors: rhythmBase, activeById: isoNumber,
    }));

    // 原型继承键不覆盖（hasOwnProperty 语义；非 divergence）
    ops.push(mk('act_proto_inherited_inactive_not_true', {
        op: 'classifyPointType', factors: GOLDEN_COLD_PIT, activeByIdProto: { famous_holder_cold_pit: true },
    }));
    ops.push(mk('act_proto_inherited_isolate_not_true', {
        op: 'classifyPointType', factors: GOLDEN_COLD_PIT, activeByIdProto: isolate('famous_holder_cold_pit'),
    }));

    // 只给部分键：{famous:true} 其余缺键回默认（rhythm 等默认激活）
    ops.push(mk('act_partial_famous_true_golden', {
        op: 'classifyPointType', factors: GOLDEN_COLD_PIT, activeById: { famous_holder_cold_pit: true },
    }));
    ops.push(mk('act_partial_rhythm_false_fallback', {
        op: 'classifyPointType', factors: rhythmBase, activeById: { market_maker_rhythm_pit: false },
    }));
    ops.push(mk('act_partial_everything_false_normal_true', {
        op: 'classifyPointType', factors: rhythmBase, activeById: { ...Object.fromEntries(ALL_IDS.map((id) => [id, false])), normal: true },
    }));

    return finalizeFixture({
        fixtureId: 'm3-point-classify-activation',
        file: 'classify_point_activation.json',
        module: 'richer-strategy::point_type::classify',
        jsModule: ['src/market-analysis/point-type-router.js'],
        description: 'activeById 真值表：null/缺省/{} 回落注册表默认；18 inactive 逐类型隔离开启；10 active(non-normal) 逐类型隔离停用 + 部分 {id:false} 回落 + 全激活停用回落；normal 手构停用 → null；缺键回退注册表默认；严格 === true（1/"true" 不激活）；activeById 原型继承键不生效（hasOwnProperty，非 divergence）；normal 被隔离启用时 snapshot={}',
        extra: {
            activeIds,
            inactiveIds,
            activeTables: ACTIVE_TABLES,
        },
        ops,
    });
}

// ══════════════════════════════════════════════════════════════════════
// 4. classify_point_snapshot.json
// ══════════════════════════════════════════════════════════════════════
function reverseObjectEntries(obj) {
    const out = {};
    for (const k of Object.keys(obj).reverse()) out[k] = obj[k];
    return out;
}

function buildClassifyPointSnapshot() {
    const ops = [];
    for (const t of POINT_TYPES) {
        ops.push(mk(`snap_refs_point_${t.id}`, { op: 'refsOf', target: 'point', id: t.id, source: '_refsOf 正则 token 首次去重序' }));
    }

    const rhythmBase = BASE_FACTORS.market_maker_rhythm_pit;
    const reversed = reverseObjectEntries(rhythmBase);
    reversed.zzNotAFactor = 123;
    reversed.narrativeRating = 2;
    reversed.blockLiquidityMedBnb = null;
    reversed.blockLiquidityCv = undefined;
    ops.push(mk('snap_rhythm_reversed_order_null_undefined_extra', {
        op: 'classifyPointType', factors: reversed, activeByIdRef: 'isolate:market_maker_rhythm_pit',
    }));

    const minimalRhythm = { ...rhythmBase };
    ops.push(mk('snap_rhythm_minimal_only_present', {
        op: 'classifyPointType', factors: minimalRhythm, activeByIdRef: 'isolate:market_maker_rhythm_pit',
    }));

    const dt = { ...BASE_FACTORS.downtrend_recovery_reentry };
    dt.downtrend = 1;
    dt.market_maker_rhythm_pit = 2;
    dt.mm_early_organic_absorption = 3;
    dt.zzUnrelated = 999;
    ops.push(mk('snap_quoted_token_downtrend', {
        op: 'classifyPointType', factors: dt, activeByIdRef: 'isolate:downtrend_recovery_reentry',
    }));
    const st = { ...BASE_FACTORS.stall_recovery_reentry };
    st.stall = 2;
    st.mm_early_confirm = 4;
    ops.push(mk('snap_quoted_token_stall', {
        op: 'classifyPointType', factors: st, activeByIdRef: 'isolate:stall_recovery_reentry',
    }));

    ops.push(mk('snap_point_normal_nonempty_factors_empty_snapshot', {
        op: 'classifyPointType', factors: rhythmBase, activeByIdRef: 'isolate:normal',
    }));
    ops.push(mk('snap_point_null_factors', {
        op: 'classifyPointType', factors: null, activeByIdRef: 'allTrue',
    }));
    ops.push(mk('snap_point_undefined_factors', {
        op: 'classifyPointType', factors: undefined, activeByIdRef: 'allTrue',
    }));

    // Map 因子表：求值走 Map.get 可命中，snapshot `k in map` false → {}（非 jsOnly，Rust FactorResults::Map 逐位复刻）
    const rhythmMap = new Map(Object.entries(rhythmBase));
    ops.push(mk('snap_point_map_hit_snapshot_empty', {
        op: 'classifyPointType', factors: rhythmMap, activeByIdRef: 'isolate:market_maker_rhythm_pit',
        note: 'Map 输入：evaluate 经 Map.get 命中；snapshot `k in map` 为 false → {}（非 jsOnly）',
    }));
    ops.push(mk('snap_point_map_miss_normal', {
        op: 'classifyPointType', factors: new Map([['zz', 1]]), activeByIdRef: 'allTrue',
    }));
    // 缺失键（键缺席）vs null：缺失键不进 snapshot；IS NULL 臂对缺失=true
    ops.push(mk('snap_unfired_missing_burst_key', {
        op: 'classifyPointType',
        factors: {
            ...BASE_FACTORS.unfired_low_activity,
            burstStallMs: 30000, burstWaveSec: 30, burstWaveBuyN: 3, burstWaveSellBnb: 0.048,
        },
        activeByIdRef: 'isolate:unfired_low_activity',
        note: 'burstWaveBuyBnb 键缺席（不是 null）：补集 IS NULL 臂 true → unfired 命中；snapshot 不写缺失键',
    }));

    // 卖出侧快照
    const megaWithQuoted = {
        marketCap: 50, boughtByPointType: 'market_maker_regular_pit', tokenAgeAtMcap40Sec: 100,
        market_maker_regular_pit: 1, zzExtra: 2,
    };
    ops.push(mk('snap_sell_mega_quoted_token', {
        op: 'classifySellPointType', factors: megaWithQuoted, oneArgOnly: true,
    }));
    ops.push(mk('snap_sell_normal_empty_snapshot', {
        op: 'classifySellPointType', factors: { marketCap: 1, profitPercent: -5, boughtByPointType: 'x' }, oneArgOnly: true,
    }));
    ops.push(mk('snap_sell_map_hit_snapshot_empty', {
        op: 'classifySellPointType', factors: new Map([['marketCap', 30]]), oneArgOnly: true,
        note: 'Map 输入：evaluate 经 Map.get 命中 ultra_cap；snapshot {}（非 jsOnly）',
    }));
    for (const [tag, v] of [['null', null], ['undefined', undefined], ['zero', 0], ['emptyStr', ''], ['false', false]]) {
        ops.push(mk(`snap_sell_falsy_factors_${tag}`, {
            op: 'classifySellPointType', factors: v, oneArgOnly: true,
        }));
    }
    // 卖出侧 null / undefined 值键（hit 类型的 refs 含键但值 null → 写入 snapshot null）
    ops.push(mk('snap_sell_null_value_ref_written', {
        op: 'classifySellPointType', factors: { marketCap: 30, profitPercent: null }, oneArgOnly: true,
    }));
    ops.push(mk('snap_sell_undefined_value_ref_written', {
        op: 'classifySellPointType', factors: { marketCap: 30, profitPercent: undefined }, oneArgOnly: true,
    }));

    return finalizeFixture({
        fixtureId: 'm3-point-classify-snapshot',
        file: 'classify_point_snapshot.json',
        module: 'richer-strategy::point_type::refs_snapshot',
        jsModule: ['src/market-analysis/point-type-router.js', 'src/market-analysis/sell-point-type-router.js'],
        description: '29 pointType + 7 sellPointType _refsOf（正则 token 过滤 AND/OR/IS/NOT/NULL 首次去重序）；快照键序=refs 序（与因子表插入序无关）；缺失键不写 / 存在值 null 写 null / 存在值 undefined 写 $jsUndefined；引号内 token 怪癖（downtrend/stall/做市类型 id 成键进 snapshot）；Map 输入命中且 snapshot 空（$jsMap，非 jsOnly）；normal snapshot 恒 {}；卖出侧快照/假值因子表',
        extra: {
            activeTables: ACTIVE_TABLES,
            normalRefsNote: 'point normal（condition=null）在 JS 中直接调私有 _refsOf 会 TypeError（type.condition.match）；但 classifyPointType 的 normal 分支先返回，从不调用它。按 spec 附录 B（normal refs=0）fixture 记 []；Rust PointTypeRuntime.refs(normal) 应为空数组，不得抛。rawRefsOf:true 可复现 JS 直调 throw（未录制为 Rust 期望）。',
        },
        ops,
    });
}

// ══════════════════════════════════════════════════════════════════════
// 5. classify_prototype_js_only.json
// ══════════════════════════════════════════════════════════════════════
function buildClassifyPrototypeJsOnly() {
    const ops = [];
    const rhythmBase = BASE_FACTORS.market_maker_rhythm_pit;
    const mkJsOnly = (expectId, op) => mk(expectId, op, { jsOnly: true, divergence: 'DIV-M3-001' });

    ops.push(mkJsOnly('proto_point_inherited_rhythm', {
        op: 'classifyPointTypeProtoInherited', protoFactors: rhythmBase,
        activeByIdRef: 'isolate:market_maker_rhythm_pit',
        description: 'Object.create(protoFactors)：JS 原型链 in/查表读取继承因子 → 命中 rhythm（Rust 显式 map 不复刻，DIV-M3-001）',
    }));
    ops.push(mkJsOnly('proto_point_inherited_famous', {
        op: 'classifyPointTypeProtoInherited', protoFactors: GOLDEN_COLD_PIT,
        activeByIdRef: 'isolate:famous_holder_cold_pit',
    }));
    ops.push(mkJsOnly('proto_point_object_prototype_pollution', {
        op: 'classifyPointTypeObjectPrototypePollution', prototypeFactors: rhythmBase, factors: {},
        activeByIdRef: 'isolate:market_maker_rhythm_pit',
        description: '临时污染 Object.prototype（hs own=false → in 为 true、读继承值），classify 命中；用例后 harness 恢复原型',
    }));
    ops.push(mk('proto_pollution_restored_guard', {
        op: 'classifyPointType', factors: {}, activeByIdRef: 'isolate:market_maker_rhythm_pit',
        description: '上一 op 后 Object.prototype 已恢复：空对象不命中（非 jsOnly 守卫）',
    }));
    ops.push(mkJsOnly('proto_sell_object_prototype_pollution', {
        op: 'classifySellPointTypeObjectPrototypePollution', prototypeFactors: { marketCap: 30 }, factors: {},
        opts: {},
        description: 'Object.prototype.marketCap=30 下 classifySellPointType({}) → ultra_cap snapshot{marketCap:30}（JS 原型链读）',
    }));
    ops.push(mkJsOnly('proto_point_getter_throws', {
        op: 'classifyPointTypeThrowingGetter', getterKey: 'actTotalBnb',
        ownFactors: { ...rhythmBase, actTotalBnb: 0 },
        activeByIdRef: 'isolate:market_maker_rhythm_pit',
        description: '因子对象 getter 抛错：classify 的 try 吞掉 → 该类型不命中 → 全不中落 normal（JS getter 语义，DIV-M3-001 jsOnly）',
    }));
    return finalizeFixture({
        fixtureId: 'm3-point-classify-prototype',
        file: 'classify_prototype_js_only.json',
        module: 'richer-strategy::point_type::classify',
        jsModule: ['src/market-analysis/point-type-router.js', 'src/market-analysis/sell-point-type-router.js'],
        description: 'Object 原型链 in/属性查表 jsOnly 用例（Object.create / Object.prototype 污染 / getter 抛错）；全部标 jsOnly:true + divergence:"DIV-M3-001"（spec §6.3：Rust 显式 map 不复刻，生产 490 键因子表为字面量无原型冲突键）；另含非 jsOnly 恢复守卫 op',
        extra: {
            activeTables: ACTIVE_TABLES,
            jsOnlyNote: 'DIV-M3-001：JS 对象原型链 in/查表在 Rust 用显式 map 实现；仅本文件 jsOnlyExpectIds 对应用例可跳过，其余 fixture 必须逐位通过。',
        },
        ops,
    });
}

// ══════════════════════════════════════════════════════════════════════
// 6. classify_point_ladder_order.json
// ══════════════════════════════════════════════════════════════════════
function buildClassifyPointLadderOrder() {
    const ops = [];
    const allTrue = ACTIVE_TABLES.allTrue;

    const frame = (ids) => {
        const conds = ids.map((id) => POINT_BY_ID[id].condition);
        return synthForConditions(conds);
    };

    // 1) rhythm / low_pit / regular 重叠（rhythm 要求 curVs>=212，low_pit 要求 <=100 → 两者不相交；分别与 regular 重叠）
    const fRhythmLadder = frame(['market_maker_rhythm_pit', 'market_maker_regular_pit']);
    ops.push(mk('ladder_rhythm_regular_alltrue', {
        op: 'classifyPointType', factors: fRhythmLadder, activeByIdRef: 'allTrue', expectHint: 'rhythm(7) 先于 regular(12)',
    }));
    ops.push(mk('ladder_rhythm_off_regular', {
        op: 'classifyPointType', factors: fRhythmLadder, activeById: fullTableExcept(['market_maker_rhythm_pit']),
    }));
    const fLowPitLadder = frame(['market_maker_low_pit', 'market_maker_regular_pit']);
    ops.push(mk('ladder_lowpit_regular_alltrue', {
        op: 'classifyPointType', factors: fLowPitLadder, activeByIdRef: 'allTrue', expectHint: 'low_pit(8) 先于 regular(12)',
    }));
    ops.push(mk('ladder_lowpit_off_regular', {
        op: 'classifyPointType', factors: fLowPitLadder, activeById: fullTableExcept(['market_maker_low_pit']),
    }));
    ops.push(mk('ladder_rhythm_disjoint_lowpit_frame_lowpit', {
        op: 'classifyPointType', factors: BASE_FACTORS.market_maker_low_pit, activeByIdRef: 'allTrue',
        expectHint: 'low_pit 帧 curVs<=100 不满足 rhythm(>=212) → low_pit',
    }));

    // 2) organic_momentum / HMCT / regular 重叠
    const fOrganic = frame(['mm_early_organic_momentum', 'high_momentum_cool_turnover', 'market_maker_regular_pit']);
    ops.push(mk('ladder_organic_hmct_regular_alltrue', {
        op: 'classifyPointType', factors: fOrganic, activeByIdRef: 'allTrue', expectHint: 'organic(9) 先于 HMCT(10) 先于 regular(12)',
    }));
    ops.push(mk('ladder_organic_off', {
        op: 'classifyPointType', factors: fOrganic, activeById: fullTableExcept(['mm_early_organic_momentum']),
    }));
    ops.push(mk('ladder_organic_hmct_off', {
        op: 'classifyPointType', factors: fOrganic, activeById: fullTableExcept(['mm_early_organic_momentum', 'high_momentum_cool_turnover']),
    }));

    // 3) sellpoint 系 ↔ confirm 阶梯
    const fBlockConfirm = frame(['mm_early_sellpoint_block', 'mm_early_confirm']);
    ops.push(mk('ladder_block_vs_confirm_alltrue', {
        op: 'classifyPointType', factors: fBlockConfirm, activeByIdRef: 'allTrue', expectHint: 'block(13) 先于 confirm(19)',
    }));
    ops.push(mk('ladder_block_off_confirm', {
        op: 'classifyPointType', factors: fBlockConfirm, activeById: fullTableExcept(['mm_early_sellpoint_block']),
    }));

    const fChain = frame([
        'mm_early_sellpoint_block', 'mm_early_sellpoint_famous', 'mm_early_sellpoint_peakcap',
        'mm_early_sellpoint_effective_buy', 'mm_early_sellpoint', 'mm_early_confirm',
    ]);
    ops.push(mk('ladder_sellpoint_chain_alltrue', {
        op: 'classifyPointType', factors: fChain, activeByIdRef: 'allTrue',
    }));
    const chainOff = ['mm_early_sellpoint_block'];
    ops.push(mk('ladder_sellpoint_chain_block_off', {
        op: 'classifyPointType', factors: fChain, activeById: fullTableExcept(chainOff),
    }));
    chainOff.push('mm_early_sellpoint_famous');
    ops.push(mk('ladder_sellpoint_chain_famous_off', {
        op: 'classifyPointType', factors: fChain, activeById: fullTableExcept(chainOff),
    }));
    chainOff.push('mm_early_sellpoint_peakcap');
    ops.push(mk('ladder_sellpoint_chain_peakcap_off', {
        op: 'classifyPointType', factors: fChain, activeById: fullTableExcept(chainOff),
    }));
    chainOff.push('mm_early_sellpoint_effective_buy');
    ops.push(mk('ladder_sellpoint_chain_effective_off', {
        op: 'classifyPointType', factors: fChain, activeById: fullTableExcept(chainOff),
    }));
    chainOff.push('mm_early_sellpoint');
    ops.push(mk('ladder_sellpoint_chain_sellpoint_off', {
        op: 'classifyPointType', factors: fChain, activeById: fullTableExcept(chainOff),
    }));

    // 4) absorption rebound ↔ early_sell_absorption_rebound
    const fAbs = frame(['mm_early_absorption_rebound', 'early_sell_absorption_rebound']);
    ops.push(mk('ladder_absorption_vs_earlysell_alltrue', {
        op: 'classifyPointType', factors: fAbs, activeByIdRef: 'allTrue',
    }));
    ops.push(mk('ladder_absorption_off_confirm', {
        op: 'classifyPointType', factors: fAbs, activeById: fullTableExcept(['mm_early_absorption_rebound']),
        expectHint: '关闭 absorption(17) 后 confirm(19) 先于 early_sell_absorption_rebound(27)',
    }));
    ops.push(mk('ladder_absorption_and_confirm_off_earlysell', {
        op: 'classifyPointType', factors: fAbs,
        activeById: fullTableExcept(['mm_early_absorption_rebound', 'mm_early_confirm']),
    }));
    ops.push(mk('ladder_earlysell_isolate', {
        op: 'classifyPointType', factors: fAbs, activeByIdRef: 'isolate:early_sell_absorption_rebound',
    }));

    // 5) weak / smart / steady
    const fWeak = frame(['suspected_weak_zhuang', 'smart_money_trend_climb', 'steady_trend_climb']);
    ops.push(mk('ladder_weak_smart_steady_alltrue', {
        op: 'classifyPointType', factors: fWeak, activeByIdRef: 'allTrue', expectHint: 'weak(4) 先于 smart(5) 先于 steady(6)',
    }));
    ops.push(mk('ladder_weak_off', {
        op: 'classifyPointType', factors: fWeak, activeById: fullTableExcept(['suspected_weak_zhuang']),
    }));
    ops.push(mk('ladder_weak_smart_off', {
        op: 'classifyPointType', factors: fWeak, activeById: fullTableExcept(['suspected_weak_zhuang', 'smart_money_trend_climb']),
    }));
    ops.push(mk('ladder_weak_smart_off_smartBuy0', {
        op: 'classifyPointType', factors: { ...fWeak, smartLifetimeBuyN: 0 },
        activeById: fullTableExcept(['suspected_weak_zhuang', 'smart_money_trend_climb']),
    }));

    // 6) quiet_hold ↔ HHR
    const fQuiet = frame(['quiet_hold_low_turnover', 'high_hold_retail']);
    ops.push(mk('ladder_quiehold_hhr_alltrue', {
        op: 'classifyPointType', factors: fQuiet, activeByIdRef: 'allTrue', expectHint: 'quiet_hold(23) 先于 HHR(24)',
    }));
    ops.push(mk('ladder_quiehold_off_hhr', {
        op: 'classifyPointType', factors: fQuiet, activeById: fullTableExcept(['quiet_hold_low_turnover']),
    }));
    ops.push(mk('ladder_hhr_isolate', {
        op: 'classifyPointType', factors: fQuiet, activeByIdRef: 'isolate:high_hold_retail',
    }));

    // 7) epr ↔ early_pullback
    const fEpr = frame(['epr_absorption', 'early_pullback_hold_refined']);
    ops.push(mk('ladder_epr_earlypullback_alltrue', {
        op: 'classifyPointType', factors: fEpr, activeByIdRef: 'allTrue', expectHint: 'epr(25) 先于 early_pullback(26)',
    }));
    ops.push(mk('ladder_epr_off_earlypullback', {
        op: 'classifyPointType', factors: fEpr, activeById: fullTableExcept(['epr_absorption']),
    }));

    // 8) downtrend / stall 回补首位
    ops.push(mk('ladder_downtrend_alltrue', {
        op: 'classifyPointType', factors: BASE_FACTORS.downtrend_recovery_reentry, activeByIdRef: 'allTrue',
    }));
    ops.push(mk('ladder_stall_alltrue', {
        op: 'classifyPointType', factors: BASE_FACTORS.stall_recovery_reentry, activeByIdRef: 'allTrue',
    }));

    // 9) late_pit_shakeout(20) ↔ market_maker_late_pit(21)
    const fLate = frame(['late_pit_shakeout_reclaim', 'market_maker_late_pit']);
    ops.push(mk('ladder_shakeout_late_alltrue', {
        op: 'classifyPointType', factors: fLate, activeByIdRef: 'allTrue', expectHint: 'shakeout(20) 先于 late_pit(21)',
    }));
    ops.push(mk('ladder_shakeout_off_registry_default', {
        op: 'classifyPointType', factors: fLate, activeById: null,
    }));

    // 10) 默认注册表 / normal 末位
    ops.push(mk('ladder_rhythm_registry_default', {
        op: 'classifyPointType', factors: BASE_FACTORS.market_maker_rhythm_pit, activeById: null,
    }));
    ops.push(mk('ladder_weak_frame_registry_default', {
        op: 'classifyPointType', factors: fWeak, activeById: null,
    }));
    ops.push(mk('ladder_normal_last_alltrue_empty', {
        op: 'classifyPointType', factors: {}, activeByIdRef: 'allTrue',
    }));
    ops.push(mk('ladder_normal_last_alltrue_unrelated_keys', {
        op: 'classifyPointType', factors: { zz1: 1, zz2: 'x' }, activeByIdRef: 'allTrue',
    }));

    return finalizeFixture({
        fixtureId: 'm3-point-classify-ladder',
        file: 'classify_point_ladder_order.json',
        module: 'richer-strategy::point_type::classify',
        jsModule: ['src/market-analysis/point-type-router.js'],
        description: '阶梯顺序（29 条有序注册表首匹配胜出）：重叠帧归属 rhythm/low_pit/regular、organic/HMCT/regular、6 个 sellpoint 系/confirm、absorption/early_sell、weak/smart/steady、quiet_hold/HHR、epr/early_pullback、downtrend/stall、shakeout/late_pit；逐级停用后回落；注册表默认与 normal 末位',
        extra: {
            activeTablePolicy: '本文件同帧多步停用使用内联全 29 键表（allTrue 扣除 disabled 列表）；allTrue=29 键全 true；effectiveDefault 按注册表 active 字段',
            activeTables: ACTIVE_TABLES,
        },
        ops,
    });
}

// ══════════════════════════════════════════════════════════════════════
// 7. classify_bad_ast.json
// ══════════════════════════════════════════════════════════════════════
function buildClassifyBadAst() {
    const ops = [];
    const badSyn = [{ op: 'set_condition', id: 'downtrend_recovery_reentry', value: 'tokenAgeSec >=' }];

    ops.push(mk('bad_ast_point_isolated_falls_normal', {
        op: 'classifyPointTypeWithMutations', mutations: badSyn,
        factors: BASE_FACTORS.downtrend_recovery_reentry,
        activeByIdRef: 'isolate:downtrend_recovery_reentry',
        description: '坏 condition 语法（期望右操作数）在 classify 内被 catch → 该类型 hit=false 不抛 → normal',
    }));

    const downPlusFamous = Object.fromEntries(ALL_IDS.map((id) => [id,
        id === 'downtrend_recovery_reentry' || id === 'famous_holder_cold_pit' || id === 'normal']));
    ops.push(mk('bad_ast_point_continue_to_later_type', {
        op: 'classifyPointTypeWithMutations', mutations: badSyn,
        factors: GOLDEN_COLD_PIT, activeById: downPlusFamous,
        description: '第 0 条 condition 语法坏 → 跳过继续 → 后续 famous_holder_cold_pit 命中',
    }));

    ops.push(mk('bad_ast_point_unknown_factor_not_hit', {
        op: 'classifyPointTypeWithMutations',
        mutations: [{ op: 'set_condition', id: 'quiet_hold_low_turnover', value: 'zzFakeFactor >= 1' }],
        factors: BASE_FACTORS.quiet_hold_low_turnover,
        activeByIdRef: 'isolate:quiet_hold_low_turnover',
        description: '未知因子条件：evaluate 取 undefined 比较恒 false → 不命中（不抛）→ normal',
    }));

    ops.push(mk('bad_ast_sell_bad_syntax_falls_through', {
        op: 'classifySellPointTypeWithMutations',
        mutations: [{ op: 'set_condition_text', id: 'ultra_cap', value: 'marketCap >=' }],
        factors: { marketCap: 30 }, opts: {},
        description: 'sell ultra_cap 条件文本语法坏 → 该档 hit=false → 回落 high_cap（30>=13.4）',
    }));

    ops.push(mk('bad_ast_sell_condition_non_function_throws_caught', {
        op: 'classifySellPointTypeWithMutations',
        mutations: [{ op: 'set_condition_raw', id: 'high_cap', value: 42 }],
        factors: { marketCap: 15 }, opts: {},
        description: 'sell high_cap.condition 非函数（42）→ sellPointTypeConditionText 抛 TypeError 被 classify try 吞 → 回落 mid_cap',
    }));

    ops.push(mk('bad_ast_sell_unknown_factor', {
        op: 'classifySellPointTypeWithMutations',
        mutations: [{ op: 'set_condition_text', id: 'ultra_cap', value: 'zzFakeFactor >= 1' }],
        factors: { marketCap: 30 }, opts: {},
        description: 'sell 未知因子条件 → evaluate false → 回落 high_cap',
    }));

    ops.push(mk('bad_ast_point_syntax_error_raw_message_via_assert', {
        op: 'assertPointTypesValidWithMutations', mutations: badSyn,
        description: '同一坏 condition 在启动防线 assert 原样抛出 parse 错误（「期望右操作数」）',
    }));

    return finalizeFixture({
        fixtureId: 'm3-point-classify-bad-ast',
        file: 'classify_bad_ast.json',
        module: 'richer-strategy::point_type::classify_injected',
        jsModule: ['src/market-analysis/point-type-router.js', 'src/market-analysis/sell-point-type-router.js'],
        description: '注入变体注册表（fresh Module._compile 加载 + 内存变异）：坏 condition 语法/未知因子/非函数 condition → classify 该类型 hit=false 不抛并继续后续/回落；assert 启动防线原样抛 parse 错（仅内存，不改仓库文件）',
        extra: {
            activeTables: ACTIVE_TABLES,
            factorKeys: FA_FACTOR_KEYS,
            factorKeysCount: FA_FACTOR_KEYS.length,
            factorKeysSha256: FA_FACTOR_KEYS_SHA256,
        },
        ops,
    });
}

// ══════════════════════════════════════════════════════════════════════
// 8. classify_sell_truth.json
// ══════════════════════════════════════════════════════════════════════
function buildClassifySellTruth() {
    const ops = [];
    const s = (expectId, factors, extra = {}) => mk(expectId, {
        op: 'classifySellPointType', factors, oneArgOnly: true, ...extra,
    });
    ops.push(s('sell_empty_object', {}));
    ops.push(s('sell_null', null));
    ops.push(s('sell_undefined', undefined));
    ops.push(s('sell_zero', 0));
    ops.push(s('sell_empty_string', ''));
    ops.push(s('sell_false', false));
    ops.push(s('sell_true', true));

    // 市值五/六档边界（无 boughtByPointType）
    for (const [tag, mc] of [
        ['mc_5_999', 5.999], ['mc_6', 6], ['mc_8_099', 8.099], ['mc_8_1', 8.1],
        ['mc_13_399', 13.399], ['mc_13_4', 13.4], ['mc_26_999', 26.999], ['mc_27', 27],
        ['mc_39_999', 39.999], ['mc_40', 40], ['mc_50', 50],
    ]) ops.push(s(`sell_cap_${tag}`, { marketCap: mc }));

    ops.push(s('sell_mc_negative', { marketCap: -1 }));
    ops.push(s('sell_mc_null', { marketCap: null }));
    ops.push(s('sell_mc_missing', {}));
    ops.push(s('sell_mc_nan', { marketCap: NaN }));
    ops.push(s('sell_mc_string_30', { marketCap: '30' }));
    ops.push(s('sell_mc_infinity', { marketCap: Infinity }));

    // mega_cap 三重条件（MM type + mc>=40 + 首达票龄<=180）
    for (const t of MM_TYPES) {
        ops.push(s(`sell_mega_mm_${t}`, { marketCap: 50, boughtByPointType: t, tokenAgeAtMcap40Sec: 100 }));
    }
    for (const t of [NON_MM_POINT_TYPE, 'suspected_weak_zhuang', 'steady_trend_climb', 'normal', '', null, 0]) {
        const tag = t === null ? 'null' : (t === '' ? 'empty' : String(t));
        ops.push(s(`sell_mega_nonmm_${tag}`, { marketCap: 50, boughtByPointType: t, tokenAgeAtMcap40Sec: 100 }));
    }
    ops.push(s('sell_mega_missing_bpt', { marketCap: 50, tokenAgeAtMcap40Sec: 100 }));
    ops.push(s('sell_mega_age_180', { marketCap: 40, boughtByPointType: 'market_maker_regular_pit', tokenAgeAtMcap40Sec: 180 }));
    ops.push(s('sell_mega_age_180_001', { marketCap: 40, boughtByPointType: 'market_maker_regular_pit', tokenAgeAtMcap40Sec: 180.001 }));
    ops.push(s('sell_mega_age_null', { marketCap: 40, boughtByPointType: 'market_maker_regular_pit', tokenAgeAtMcap40Sec: null }));
    ops.push(s('sell_mega_age_missing', { marketCap: 40, boughtByPointType: 'market_maker_regular_pit' }));
    ops.push(s('sell_mega_age_undefined', { marketCap: 40, boughtByPointType: 'market_maker_regular_pit', tokenAgeAtMcap40Sec: undefined }));
    ops.push(s('sell_mega_age_string_180', { marketCap: 40, boughtByPointType: 'market_maker_regular_pit', tokenAgeAtMcap40Sec: '180' }));
    ops.push(s('sell_mega_mc_39_999_mm_age_100', { marketCap: 39.999, boughtByPointType: 'market_maker_regular_pit', tokenAgeAtMcap40Sec: 100 }));

    // market_maker_loss 边界与前置
    ops.push(s('sell_mm_loss_pp_-25', { profitPercent: -25, boughtByPointType: 'mm_early_confirm' }));
    ops.push(s('sell_mm_loss_pp_-25_001', { profitPercent: -25.001, boughtByPointType: 'mm_early_confirm' }));
    ops.push(s('sell_mm_loss_pp_-24_999', { profitPercent: -24.999, boughtByPointType: 'mm_early_confirm' }));
    for (const t of MM_TYPES) {
        ops.push(s(`sell_loss_mm_${t}`, { profitPercent: -30, boughtByPointType: t }));
    }
    ops.push(s('sell_loss_nonmm_has_mc', { profitPercent: -30, boughtByPointType: NON_MM_POINT_TYPE, marketCap: 30 }));
    ops.push(s('sell_loss_missing_bpt_has_mc', { profitPercent: -30, marketCap: 30 }));
    ops.push(s('sell_loss_pp_null_has_mc', { profitPercent: null, boughtByPointType: 'mm_early_confirm', marketCap: 30 }));
    ops.push(s('sell_loss_pp_missing_has_mc', { boughtByPointType: 'mm_early_confirm', marketCap: 30 }));
    ops.push(s('sell_missing_profitPercent_mm_no_cap', { boughtByPointType: 'mm_early_confirm' }));
    ops.push(s('sell_pp_-24_999_has_mc', { profitPercent: -24.999, boughtByPointType: 'mm_early_confirm', marketCap: 30 }));
    ops.push(s('sell_loss_pp_nan_has_mc', { profitPercent: NaN, boughtByPointType: 'mm_early_confirm', marketCap: 30 }));
    ops.push(s('sell_loss_pp_string_has_mc', { profitPercent: '-30', boughtByPointType: 'mm_early_confirm', marketCap: 30 }));
    ops.push(s('sell_loss_before_mega', { profitPercent: -30, boughtByPointType: 'mm_early_confirm', marketCap: 50, tokenAgeAtMcap40Sec: 100 }));
    ops.push(s('sell_pp_-24_999_mega', { profitPercent: -24.999, boughtByPointType: 'mm_early_confirm', marketCap: 50, tokenAgeAtMcap40Sec: 100 }));
    ops.push(s('sell_loss_snapshot_order', { profitPercent: -30, boughtByPointType: 'mm_early_confirm', zzExtra: 1 }));
    ops.push(s('sell_mega_snapshot_order', { marketCap: 50, boughtByPointType: 'market_maker_regular_pit', tokenAgeAtMcap40Sec: 100, extraKey: 9 }));
    ops.push(s('sell_ultra_snapshot_extra_key', { marketCap: 30, profitPercent: -5, boughtByPointType: 'x', zz: 1 }));

    return finalizeFixture({
        fixtureId: 'm3-point-classify-sell-truth',
        file: 'classify_sell_truth.json',
        module: 'richer-strategy::sell_point_type::classify',
        jsModule: ['src/market-analysis/sell-point-type-router.js', 'src/market-analysis/market-maker-types.js'],
        description: 'classifySellPointType 7 档阶梯：市值边界 5.999/6/8.099/8.1/13.399/13.4/26.999/27/39.999/40；mega_cap 13 做市类型 + 年龄 180/180.001/null/missing/undefined/string + 非做市回落 ultra_cap；market_maker_loss ±25 边界/非做市/null/NaN/字符串；空/假值因子表；snapshot/policy/note/version 全对象',
        ops,
    });
}

// ══════════════════════════════════════════════════════════════════════
// 9. classify_sell_override.json
// ══════════════════════════════════════════════════════════════════════
function buildClassifySellOverride() {
    const ops = [];
    const s = (expectId, factors, extra = {}) => mk(expectId, {
        op: 'classifySellPointType', factors, ...extra,
    });

    // activeById 逐类型停用 / 回落
    ops.push(s('sell_override_ultra_false', { marketCap: 30 }, { activeById: { ultra_cap: false } }));
    ops.push(s('sell_override_high_false', { marketCap: 15 }, { activeById: { high_cap: false } }));
    ops.push(s('sell_override_mid_false', { marketCap: 9 }, { activeById: { mid_cap: false } }));
    ops.push(s('sell_override_low_false', { marketCap: 7 }, { activeById: { low_cap: false } }));
    ops.push(s('sell_override_mega_false', { marketCap: 50, boughtByPointType: 'market_maker_regular_pit', tokenAgeAtMcap40Sec: 100 }, { activeById: { mega_cap: false } }));
    ops.push(s('sell_override_loss_false', { profitPercent: -30, boughtByPointType: 'mm_early_confirm', marketCap: 30 }, { activeById: { market_maker_loss: false } }));
    ops.push(s('sell_override_normal_false', { marketCap: 1 }, { activeById: { normal: false } }));
    ops.push(s('sell_override_all_false_null', { marketCap: 30 }, {
        activeById: Object.fromEntries(SELL_POINT_TYPES.map((t) => [t.id, false])),
    }));
    ops.push(s('sell_override_empty_object_default', { marketCap: 30 }, { activeById: {} }));
    ops.push(s('sell_override_null_active', { marketCap: 30 }, { activeById: null }));
    ops.push(s('sell_override_no_opts_one_arg', { marketCap: 30 }, { oneArgOnly: true }));
    ops.push(s('sell_override_opts_undefined', { marketCap: 30 }, { opts: undefined }));
    ops.push(s('sell_override_opts_empty', { marketCap: 30 }, { opts: {} }));

    // 严格 === true / 缺键回退
    ops.push(s('sell_override_strict_number_1', { marketCap: 30 }, { activeById: { ultra_cap: 1 } }));
    ops.push(s('sell_override_strict_string_true', { marketCap: 30 }, { activeById: { ultra_cap: 'true' } }));
    ops.push(s('sell_override_strict_low_zero', { marketCap: 7 }, { activeById: { low_cap: 0 } }));
    ops.push(s('sell_override_strict_normal_number_1', { marketCap: 1 }, { activeById: { normal: 1 } }));
    ops.push(s('sell_override_strict_normal_true', { marketCap: 1 }, { activeById: { normal: true } }));
    const missUltra = Object.fromEntries(SELL_POINT_TYPES.map((t) => [t.id, false]));
    delete missUltra.ultra_cap; missUltra.normal = true;
    ops.push(s('sell_override_missing_key_fallback_strong_true', { marketCap: 30 }, { activeById: missUltra }));
    const missNormal = Object.fromEntries(SELL_POINT_TYPES.map((t) => [t.id, false]));
    delete missNormal.normal;
    ops.push(s('sell_override_missing_normal_key_fallback_true', { marketCap: 1 }, { activeById: missNormal }));
    ops.push(mk('sell_override_proto_inherited_not_own', {
        op: 'classifySellPointTypeProtoInherited',
        protoActiveById: { ultra_cap: false },
        factors: { marketCap: 30 },
        description: 'activeById 原型键 ultra_cap:false 不算 own → 回落注册表默认 active → ultra_cap（hasOwnProperty 语义，非 divergence）',
    }));

    // policyById 合并（star / own / 整维覆盖 / 无覆盖原样）
    ops.push(s('sell_policy_star_only', { marketCap: 30 }, { policyById: { '*': { famousHold: 'skip' } } }));
    ops.push(s('sell_policy_own_unrelated', { marketCap: 30 }, { policyById: { mid_cap: { machineHold: 'skip' } } }));
    ops.push(s('sell_policy_star_plus_own', { marketCap: 30 }, { policyById: { '*': { famousHold: 'skip' }, ultra_cap: { machineHold: 'skip' } } }));
    ops.push(s('sell_policy_mid_own_override', { marketCap: 9 }, { policyById: { '*': { famousHold: 'skip' }, mid_cap: { machineHold: 'active' } } }));
    ops.push(s('sell_policy_mid_object_own', { marketCap: 9 }, { policyById: { mid_cap: { stallQuietHold: { mode: 'extend' } } } }));
    ops.push(s('sell_policy_object_whole_override_own', { marketCap: 9 }, {
        policyById: {
            '*': { stallQuietHold: { mode: 'extend', lowActBnb30s: 0.6 } },
            mid_cap: { stallQuietHold: { lowActBnb30s: 0.7 } },
        },
    }));
    ops.push(s('sell_policy_star_object_then_own_scalar', { marketCap: 30 }, {
        policyById: { '*': { stallQuietHold: { mode: 'extend' }, famousHold: 'skip' }, ultra_cap: { famousHold: 'active' } },
    }));
    ops.push(s('sell_policy_star_null', { marketCap: 30 }, { policyById: { '*': null } }));
    ops.push(s('sell_policy_own_null_ultra', { marketCap: 30 }, { policyById: { ultra_cap: null } }));
    ops.push(s('sell_policy_own_null_with_star', { marketCap: 30 }, { policyById: { '*': { famousHold: 'skip' }, ultra_cap: null } }));
    ops.push(s('sell_policy_policyById_null', { marketCap: 30 }, { policyById: null }));
    ops.push(s('sell_policy_low_cap_mid_cap_disable_policy_check', { marketCap: 7 }, { policyById: { low_cap: { activityHold: { maxLossPct: 5 } } } }));

    // effectiveSellPointTypePolicy 结构与引用语义
    for (const t of SELL_POINT_TYPES) {
        ops.push(mk(`sell_eff_policy_none_${t.id}`, {
            op: 'effectiveSellPointTypePolicy', id: t.id, policyById: null,
        }));
        ops.push(mk(`sell_eff_policy_star_${t.id}`, {
            op: 'effectiveSellPointTypePolicy', id: t.id, policyById: { '*': { recoveryHold: 'skip' } },
        }));
        ops.push(mk(`sell_eff_policy_own_${t.id}`, {
            op: 'effectiveSellPointTypePolicy', id: t.id, policyById: { [t.id]: { spikeExempt: 'active' } },
        }));
        ops.push(mk(`sell_eff_policy_ref_identity_${t.id}`, {
            op: 'effectiveSellPointTypePolicyRefIdentity', id: t.id, policyById: null,
            jsOnly: true,
        }));
        ops.push(mk(`sell_eff_policy_ref_not_identity_${t.id}`, {
            op: 'effectiveSellPointTypePolicyRefIdentity', id: t.id, policyById: { '*': { famousHold: 'skip' } },
            jsOnly: true,
        }));
    }

    // effectiveSellPointTypeActive
    ops.push(mk('sell_effective_active_null', { op: 'effectiveSellPointTypeActive', override: null }));
    ops.push(mk('sell_effective_active_undefined', { op: 'effectiveSellPointTypeActive', override: undefined }));
    ops.push(mk('sell_effective_active_empty', { op: 'effectiveSellPointTypeActive', override: {} }));
    ops.push(mk('sell_effective_active_partial', { op: 'effectiveSellPointTypeActive', override: { mid_cap: false, ultra_cap: true } }));
    ops.push(mk('sell_effective_active_nonbool', { op: 'effectiveSellPointTypeActive', override: { mid_cap: 1, high_cap: 'true' } }));
    ops.push(mk('point_effective_active_null', { op: 'effectivePointTypeActive', override: null }));
    ops.push(mk('point_effective_active_empty', { op: 'effectivePointTypeActive', override: {} }));
    ops.push(mk('point_effective_active_partial', { op: 'effectivePointTypeActive', override: { market_maker_rhythm_pit: false, famous_holder_cold_pit: true, normal: 1 } }));

    // effectivePolicyObject（B7 JS spread 精确边界）
    const SQ_DEF = SPTR.STALL_QUIET_HOLD_DEFAULTS;
    const AH_DEF = SPTR.ACTIVITY_HOLD_DEFAULTS;
    const epo = (expectId, policy, dim, defaults, extra = {}) => {
        const op = { op: 'effectivePolicyObject', policy, dim, expectId, ...extra };
        if (defaults !== undefined) op.defaults = defaults;
        return op;
    };
    ops.push(epo('epo_stall_mode_extend', { stallQuietHold: { mode: 'extend' } }, 'stallQuietHold', SQ_DEF));
    ops.push(epo('epo_stall_absent', {}, 'stallQuietHold', SQ_DEF));
    ops.push(epo('epo_stall_null', { stallQuietHold: null }, 'stallQuietHold', SQ_DEF));
    ops.push(epo('epo_stall_skip', { stallQuietHold: 'skip' }, 'stallQuietHold', SQ_DEF));
    ops.push(epo('epo_activity_partial', { activityHold: { maxLossPct: 5 } }, 'activityHold', AH_DEF));
    ops.push(epo('epo_policy_null_activity', null, 'activityHold', AH_DEF));
    ops.push(epo('epo_policy_undefined_activity', undefined, 'activityHold', AH_DEF));
    ops.push(epo('epo_defaults_null_absent', {}, 'stallQuietHold', null));
    ops.push(epo('epo_defaults_null_string_ab', { activityHold: 'ab' }, 'activityHold', null));
    ops.push(epo('epo_string_ab_with_defaults', { activityHold: 'ab' }, 'activityHold', AH_DEF));
    ops.push(epo('epo_number_5', { activityHold: 5 }, 'activityHold', null));
    ops.push(epo('epo_number_5_with_defaults', { activityHold: 5 }, 'activityHold', AH_DEF));
    ops.push(epo('epo_array_1_2', { activityHold: [1, 2] }, 'activityHold', null));
    ops.push(epo('epo_array_1_2_with_defaults', { activityHold: [1, 2] }, 'activityHold', AH_DEF));
    ops.push(epo('epo_object_merge_z_a', { activityHold: { a: 1 } }, 'activityHold', { z: 0 }));
    ops.push(epo('epo_null_with_defaults', { activityHold: null }, 'activityHold', AH_DEF));
    ops.push(epo('epo_true_bool', { activityHold: true }, 'activityHold', null));
    ops.push(epo('epo_true_bool_with_defaults', { activityHold: true }, 'activityHold', AH_DEF));
    ops.push(epo('epo_emoji_utf16', { activityHold: '😀' }, 'activityHold', null));
    ops.push(epo('epo_skip_with_defaults', { stallQuietHold: 'skip' }, 'stallQuietHold', SQ_DEF));
    ops.push(epo('epo_missing_dim_defaults_undefined', { stallQuietHold: {} }, 'stallQuietHold', undefined));
    const epoProto = { activityHold: 'ab' };
    ops.push(epo('epo_string_ab_defaults_key_order', { activityHold: 'ba' }, 'activityHold', { z: 0, a: 1 }));

    return finalizeFixture({
        fixtureId: 'm3-point-classify-sell-override',
        file: 'classify_sell_override.json',
        module: 'richer-strategy::sell_point_type::override',
        jsModule: ['src/market-analysis/sell-point-type-router.js', 'src/market-analysis/point-type-router.js'],
        description: 'sellPointType activeById 停用回落/严格 === true/缺键回退/原型继承不生效；policyById star/own/整维覆盖/空；effectiveSellPointTypePolicy 结构与引用身份（jsOnly）；effective*Active 表；effectivePolicyObject B7 spread 全边界（字符串 UTF-16/数字/数组/布尔/带 defaults 键序）',
        extra: {
            jsOnlyNote: 'effectiveSellPointTypePolicyRefIdentity 断言 JS 指针身份（=== type.policy），Rust 用结构相等与「无覆盖复用注册表 policy」语义实现；标 jsOnly 不参与逐位判分。',
        },
        ops,
    });
}

// ══════════════════════════════════════════════════════════════════════
// 10. policy_dims_validation.json
// ══════════════════════════════════════════════════════════════════════
function buildPolicyDimsValidation() {
    const ops = [];
    let n = 0;
    const add = (tag, op) => {
        n++;
        ops.push(mk(`pd_${String(n).padStart(3, '0')}_${tag}`, op));
    };
    const vd = (tag, dims, where) => {
        const op = { op: 'validatePolicyDims', dims };
        if (where !== undefined) op.where = where;
        add(tag, op);
    };

    // validatePolicyDims 合法
    vd('valid_empty', {});
    vd('valid_famous_skip', { famousHold: 'skip' }, '类型 test policy');
    vd('valid_active_explicit', { famousHold: 'active', recoveryHold: 'active' });
    vd('valid_spike_active', { spikeExempt: 'active' });
    vd('valid_spike_skip', { spikeExempt: 'skip' });
    vd('valid_stall_skip', { stallQuietHold: 'skip' });
    vd('valid_stall_empty_obj', { stallQuietHold: {} });
    vd('valid_stall_full', { stallQuietHold: { lowActBnb30s: 0, maxDrawdownPct: 0, mode: 'extend', extendIdleSec: 1 } });
    vd('valid_activity_skip', { activityHold: 'skip' });
    vd('valid_activity_empty', { activityHold: {} });
    vd('valid_activity_full', { activityHold: { minActBnb30s: 0.5, maxLossPct: 5 } });
    // validatePolicyDims 非法
    vd('invalid_null', null);
    vd('invalid_undefined', undefined);
    vd('invalid_array', []);
    vd('invalid_string', 'x');
    vd('invalid_number', 42);
    vd('invalid_unknown_dim', { foo: 'skip' });
    vd('invalid_famous_off', { famousHold: 'off' });
    vd('invalid_famous_number', { famousHold: 1 });
    vd('invalid_famous_bool', { famousHold: true });
    vd('invalid_activity_active', { activityHold: 'active' });
    vd('invalid_activity_array', { activityHold: [] });
    vd('invalid_activity_zero', { activityHold: { minActBnb30s: 0 } });
    vd('invalid_activity_neg', { activityHold: { minActBnb30s: -1 } });
    vd('invalid_activity_maxloss_100', { activityHold: { maxLossPct: 100 } });
    vd('invalid_activity_maxloss_0', { activityHold: { maxLossPct: 0 } });
    vd('invalid_activity_string_num', { activityHold: { maxLossPct: '10' } });
    vd('invalid_activity_inf', { activityHold: { minActBnb30s: Infinity } });
    vd('invalid_activity_unknown_key', { activityHold: { foo: 1 } });
    vd('invalid_activity_null', { activityHold: null });
    vd('invalid_stall_active', { stallQuietHold: 'active' });
    vd('invalid_stall_array', { stallQuietHold: [] });
    vd('invalid_stall_mode', { stallQuietHold: { mode: 'hold' } });
    vd('invalid_stall_lowact_neg', { stallQuietHold: { lowActBnb30s: -1 } });
    vd('invalid_stall_drawdown_neg', { stallQuietHold: { maxDrawdownPct: -0.1 } });
    vd('invalid_stall_extend_0', { stallQuietHold: { extendIdleSec: 0 } });
    vd('invalid_stall_unknown_key', { stallQuietHold: { foo: 1 } });
    vd('invalid_stall_null', { stallQuietHold: null });
    vd('invalid_where_custom', { foo: 'skip' }, '实验 config.sellPointTypes.policy.x');

    // resolveSellPointTypeOverride
    const rs = (tag, cfg) => add(tag, cfg === undefined ? { op: 'resolveSellPointTypeOverride' } : { op: 'resolveSellPointTypeOverride', cfg });
    rs('sell_override_undefined', undefined);
    rs('sell_override_null', null);
    rs('sell_override_array', []);
    rs('sell_override_unknown_top', { foo: 1 });
    rs('sell_override_empty_active', { active: {} });
    rs('sell_override_unknown_id', { active: { nope: true } });
    rs('sell_override_old_big_profit', { active: { big_profit: true } });
    rs('sell_override_nonbool', { active: { mid_cap: 1 } });
    rs('sell_override_normal_false', { active: { normal: false } });
    rs('sell_override_valid_mid_false', { active: { mid_cap: false } });
    rs('sell_override_policy_only_null', { policy: { '*': { stallQuietHold: 'skip' } } });
    rs('sell_override_empty_active_with_policy_null', { active: {}, policy: { '*': { stallQuietHold: 'skip' } } });
    rs('sell_override_active_null_with_policy_null', { active: null, policy: { '*': { stallQuietHold: 'skip' } } });
    rs('sell_override_active_null_no_policy', { active: null });
    rs('sell_override_active_array', { active: [] });
    rs('sell_override_active_string', { active: 'x' });
    rs('sell_override_active_valid_plus_unknown_key', { active: { mid_cap: true }, foo: 1 });
    rs('sell_override_policy_not_validated_here', { policy: { '*': { foo: 'bar' } } });

    // resolveSellPointTypePolicyOverride
    const rp = (tag, cfgPolicy) => add(tag, { op: 'resolveSellPointTypePolicyOverride', cfgPolicy });
    rp('sell_policy_override_undefined', undefined);
    rp('sell_policy_override_null', null);
    rp('sell_policy_override_array', []);
    rp('sell_policy_override_empty', {});
    rp('sell_policy_override_unknown_id', { big_profit: { famousHold: 'skip' } });
    rp('sell_policy_override_empty_entry', { mid_cap: {} });
    rp('sell_policy_override_unknown_dim', { '*': { nope: 'skip' } });
    rp('sell_policy_override_bad_value', { '*': { famousHold: 'off' } });
    rp('sell_policy_override_stall_mode', { '*': { stallQuietHold: { mode: 'hold' } } });
    rp('sell_policy_override_stall_neg', { '*': { stallQuietHold: { lowActBnb30s: -1 } } });
    rp('sell_policy_override_stall_extend_0', { '*': { stallQuietHold: { extendIdleSec: 0 } } });
    rp('sell_policy_override_stall_unknown_key', { '*': { stallQuietHold: { foo: 1 } } });
    rp('sell_policy_override_strongdowntrend_obj', { high_cap: { strongDowntrend: { minLegSec: 30, minDepthPct: 20 } } });
    rp('sell_policy_override_strongdowntrend_skip', { mid_cap: { strongDowntrend: 'skip' } });
    rp('sell_policy_override_stall_active', { '*': { stallQuietHold: 'active' } });
    rp('sell_policy_override_activity_active', { '*': { activityHold: 'active' } });
    rp('sell_policy_override_activity_maxloss_100', { '*': { activityHold: { maxLossPct: 100 } } });
    rp('sell_policy_override_activity_maxloss_0', { '*': { activityHold: { maxLossPct: 0 } } });
    rp('sell_policy_override_activity_min_0', { '*': { activityHold: { minActBnb30s: 0 } } });
    rp('sell_policy_override_activity_string', { '*': { activityHold: { maxLossPct: '10' } } });
    rp('sell_policy_override_activity_unknown_key', { '*': { activityHold: { foo: 1 } } });
    rp('sell_policy_override_spike_on', { '*': { spikeExempt: 'on' } });
    rp('sell_policy_override_spike_bool', { '*': { spikeExempt: true } });
    rp('sell_policy_override_valid_mixed', { '*': { stallQuietHold: 'skip' }, mid_cap: { activityHold: { minActBnb30s: 0.6 } } });
    rp('sell_policy_override_valid_activity_empty_skip', { '*': { activityHold: {} }, low_cap: { activityHold: 'skip' } });
    rp('sell_policy_override_valid_spike_active', { '*': { spikeExempt: 'active' } });
    rp('sell_policy_override_valid_spike_skip', { '*': { spikeExempt: 'skip' } });

    // resolvePointTypeOverride / resolvePointTypeCardQuota
    const rpt = (tag, cfg) => add(tag, cfg === undefined ? { op: 'resolvePointTypeOverride' } : { op: 'resolvePointTypeOverride', cfg });
    rpt('point_override_undefined', undefined);
    rpt('point_override_null', null);
    rpt('point_override_array', []);
    rpt('point_override_empty', {});
    rpt('point_override_active_null', { active: null });
    rpt('point_override_active_empty', { active: {} });
    rpt('point_override_unknown_id', { active: { nope: true } });
    rpt('point_override_nonbool', { active: { normal: 1 } });
    rpt('point_override_normal_false', { active: { normal: false } });
    rpt('point_override_unknown_top_key', { active: { normal: true }, foo: 1 });
    rpt('point_override_cardquota_only_rejected', { cardQuota: { high_hold_retail: 0.5 } });
    rpt('point_override_valid_active_only', { active: { normal: true } });
    rpt('point_override_valid_with_quota', { active: { normal: true, high_hold_retail: true }, cardQuota: { high_hold_retail: 0.5 } });
    rpt('point_override_bad_quota_rejected', { active: { normal: true }, cardQuota: { high_hold_retail: 0 } });
    const rq = (tag, cfg) => add(tag, cfg === undefined ? { op: 'resolvePointTypeCardQuota' } : { op: 'resolvePointTypeCardQuota', cfg });
    rq('quota_undefined', undefined);
    rq('quota_null', null);
    rq('quota_no_field_null', { active: { normal: true } });
    rq('quota_array_cfg', []);
    rq('quota_not_object', { active: { normal: true }, cardQuota: [] });
    rq('quota_string', { active: { normal: true }, cardQuota: 'half' });
    rq('quota_empty', { active: { normal: true }, cardQuota: {} });
    rq('quota_unknown_type', { active: { normal: true }, cardQuota: { nope: 0.5 } });
    rq('quota_zero', { active: { normal: true }, cardQuota: { high_hold_retail: 0 } });
    rq('quota_negative', { active: { normal: true }, cardQuota: { high_hold_retail: -0.5 } });
    rq('quota_gt_1', { active: { normal: true }, cardQuota: { high_hold_retail: 1.5 } });
    rq('quota_nan', { active: { normal: true }, cardQuota: { high_hold_retail: NaN } });
    rq('quota_string_num', { active: { normal: true }, cardQuota: { high_hold_retail: '0.5' } });
    rq('quota_infinity', { active: { normal: true }, cardQuota: { high_hold_retail: Infinity } });
    rq('quota_valid', { active: { normal: true }, cardQuota: { high_hold_retail: 0.5, mm_early_organic_momentum: 1 } });

    return finalizeFixture({
        fixtureId: 'm3-point-policy-dims-validation',
        file: 'policy_dims_validation.json',
        module: 'richer-strategy::sell_point_type::validation',
        jsModule: ['src/market-analysis/sell-point-type-router.js', 'src/market-analysis/point-type-router.js'],
        description: 'validatePolicyDims / resolveSellPointTypeOverride / resolveSellPointTypePolicyOverride / resolvePointTypeOverride / resolvePointTypeCardQuota 全量真值与精确错误文案（T2 §4.4.4 锁；期望执行 JS 得出）',
        ops,
    });
}

// ══════════════════════════════════════════════════════════════════════
// 11. assert_validation_errors.json
// ══════════════════════════════════════════════════════════════════════
function buildAssertValidationErrors() {
    const ops = [];
    let n = 0;
    const add = (tag, op) => { n++; ops.push(mk(`av_${String(n).padStart(3, '0')}_${tag}`, op)); };

    // 正例
    add('point_valid_fa490', { op: 'assertPointTypesValid' });
    add('sell_valid_fa490', { op: 'assertSellPointTypesValid' });
    add('point_missing_keys_subset', { op: 'assertPointTypesValid', factorKeys: ['tokenAgeSec'] });
    add('sell_missing_keys_subset', { op: 'assertSellPointTypesValid', factorKeys: ['tokenAgeSec'] });
    add('point_empty_keys', { op: 'assertPointTypesValid', factorKeys: [] });
    add('sell_empty_keys', { op: 'assertSellPointTypesValid', factorKeys: [] });

    // point 坏注册表/顺序（B3 Case A/B/C）
    const apm = (tag, mutations, extra = {}) => add(tag, {
        op: 'assertPointTypesValidWithMutations', mutations, ...extra,
    });
    apm('point_caseA_cond_parse_before_later_active', [
        { op: 'set_condition', id: 'downtrend_recovery_reentry', value: 'tokenAgeSec >=' },
        { op: 'set_active', id: 'stall_recovery_reentry', value: 'yes' },
    ]);
    apm('point_caseB_same_type_active_before_condition', [
        { op: 'set_active', id: 'downtrend_recovery_reentry', value: 'yes' },
        { op: 'set_condition', id: 'downtrend_recovery_reentry', value: 'tokenAgeSec >=' },
    ]);
    apm('point_caseC_normal_active_non_bool', [
        { op: 'set_active', id: 'normal', value: 'yes' },
    ]);
    apm('point_active_non_bool_null', [{ op: 'set_active', id: 'market_maker_rhythm_pit', value: null }]);
    apm('point_active_non_bool_number', [{ op: 'set_active', id: 'market_maker_rhythm_pit', value: 0 }]);
    apm('point_active_missing_field', [{ op: 'delete_field', id: 'market_maker_rhythm_pit', field: 'active' }]);
    apm('point_cond_unknown_factor', [
        { op: 'set_condition', id: 'market_maker_rhythm_pit', value: 'zzFake > 1' },
    ]);
    apm('point_cond_two_unknown_factors', [
        { op: 'set_condition', id: 'market_maker_rhythm_pit', value: 'zzFake > 1 AND yyFake > 2' },
    ]);
    apm('point_cond_syntax_missing_operator', [
        { op: 'set_condition', id: 'market_maker_rhythm_pit', value: 'tokenAgeSec' },
    ]);
    apm('point_cond_syntax_bad_bracket', [
        { op: 'set_condition', id: 'market_maker_rhythm_pit', value: '(tokenAgeSec >= 1' },
    ]);
    apm('point_cond_non_string', [
        { op: 'set_condition', id: 'market_maker_rhythm_pit', value: 123 },
    ]);
    // 同类型顺序：active → condition → premise.confirmCondition → policy
    apm('point_order_cond_before_policy', [
        { op: 'set_condition', id: 'market_maker_rhythm_pit', value: 'zzFake > 1' },
        { op: 'set_policy', id: 'market_maker_rhythm_pit', value: { foo: 'skip' } },
    ]);
    apm('point_order_cond_parse_before_policy', [
        { op: 'set_condition', id: 'market_maker_rhythm_pit', value: 'tokenAgeSec >=' },
        { op: 'set_policy', id: 'market_maker_rhythm_pit', value: { foo: 'skip' } },
    ]);
    apm('point_order_premise_before_policy', [
        { op: 'set_premise', id: 'mm_early_confirm', value: { confirmType: 'market_maker_regular_pit', timeoutSec: 3, confirmGate: false, confirmCondition: 'zzFake > 1' } },
        { op: 'set_policy', id: 'mm_early_confirm', value: { foo: 'skip' } },
    ]);
    // premise（assertRegistryPremisesValid 先于循环）
    apm('point_premise_shape_first_before_earlier_active', [
        { op: 'set_active', id: 'downtrend_recovery_reentry', value: 'yes' },
        { op: 'set_premise', id: 'mm_early_confirm', value: 'bad' },
    ]);
    apm('point_premise_not_object', [{ op: 'set_premise', id: 'mm_early_confirm', value: 'bad' }]);
    apm('point_premise_extra_and_missing_keys', [{ op: 'set_premise', id: 'mm_early_confirm', value: { confirmType: 'market_maker_regular_pit', timeoutSec: 3, foo: 1 } }]);
    apm('point_premise_confirmtype_not_found', [{ op: 'set_premise', id: 'mm_early_confirm', value: { confirmType: 'nope', timeoutSec: 3 } }]);
    apm('point_premise_confirmtype_self', [{ op: 'set_premise', id: 'mm_early_confirm', value: { confirmType: 'mm_early_confirm', timeoutSec: 3 } }]);
    apm('point_premise_confirmtype_normal', [{ op: 'set_premise', id: 'mm_early_confirm', value: { confirmType: 'normal', timeoutSec: 3 } }]);
    apm('point_premise_timeout_gt_60', [{ op: 'set_premise', id: 'mm_early_confirm', value: { confirmType: 'market_maker_regular_pit', timeoutSec: 61 } }]);
    apm('point_premise_timeout_zero', [{ op: 'set_premise', id: 'mm_early_confirm', value: { confirmType: 'market_maker_regular_pit', timeoutSec: 0 } }]);
    apm('point_premise_timeout_string', [{ op: 'set_premise', id: 'mm_early_confirm', value: { confirmType: 'market_maker_regular_pit', timeoutSec: '3' } }]);
    apm('point_premise_confirmgate_non_bool', [{ op: 'set_premise', id: 'mm_early_confirm', value: { confirmType: 'market_maker_regular_pit', timeoutSec: 3, confirmGate: 'yes' } }]);
    apm('point_premise_confirmcondition_empty', [{ op: 'set_premise', id: 'mm_early_confirm', value: { confirmType: 'market_maker_regular_pit', timeoutSec: 3, confirmCondition: '' } }]);
    apm('point_premise_confirmcondition_syntax', [{ op: 'set_premise', id: 'mm_early_confirm', value: { confirmType: 'market_maker_regular_pit', timeoutSec: 3, confirmCondition: 'tokenAgeSec >=' } }]);
    apm('point_premise_on_normal_no_condition', [{ op: 'set_premise', id: 'normal', value: { confirmType: 'market_maker_regular_pit', timeoutSec: 3 } }]);
    apm('point_premise_null_treated_absent_passes', [{ op: 'set_premise', id: 'mm_early_confirm', value: null }]);
    // policy
    apm('point_policy_unknown_dim', [{ op: 'set_policy', id: 'market_maker_rhythm_pit', value: { foo: 'skip' } }]);
    apm('point_policy_factorCheckArms_invalid', [{ op: 'set_policy', id: 'market_maker_rhythm_pit', value: { factorCheckArms: 'all' } }]);
    apm('point_policy_actFront_invalid', [{ op: 'set_policy', id: 'market_maker_rhythm_pit', value: { actFront: 'skip' } }]);
    apm('point_policy_cheatCheck_invalid', [{ op: 'set_policy', id: 'market_maker_rhythm_pit', value: { cheatCheck: 'g4' } }]);
    apm('point_policy_buyPoint_invalid', [{ op: 'set_policy', id: 'market_maker_rhythm_pit', value: { buyPoint: 'full' } }]);
    apm('point_policy_tpaCheck_invalid', [{ op: 'set_policy', id: 'market_maker_rhythm_pit', value: { tpaCheck: 'skip' } }]);
    apm('point_policy_exempt_empty_array', [{ op: 'set_policy', id: 'market_maker_rhythm_pit', value: { factorCheckArmExempt: [] } }]);
    apm('point_policy_exempt_not_array', [{ op: 'set_policy', id: 'market_maker_rhythm_pit', value: { factorCheckArmExempt: 'x' } }]);
    apm('point_policy_exempt_empty_element', [{ op: 'set_policy', id: 'market_maker_rhythm_pit', value: { factorCheckArmExempt: [''] } }]);
    apm('point_policy_exempt_non_string_element', [{ op: 'set_policy', id: 'market_maker_rhythm_pit', value: { factorCheckArmExempt: [1] } }]);
    apm('point_policy_activate_empty_array_valid', [{ op: 'set_policy', id: 'market_maker_rhythm_pit', value: { factorCheckArmActivate: [] } }]);
    apm('point_policy_activate_not_array', [{ op: 'set_policy', id: 'market_maker_rhythm_pit', value: { factorCheckArmActivate: 'x' } }]);
    apm('point_policy_activate_empty_element', [{ op: 'set_policy', id: 'market_maker_rhythm_pit', value: { factorCheckArmActivate: [''] } }]);
    apm('point_policy_activate_non_string_element', [{ op: 'set_policy', id: 'market_maker_rhythm_pit', value: { factorCheckArmActivate: [null] } }]);
    apm('point_policy_unknown_arm_code_ok', [{ op: 'set_policy', id: 'market_maker_rhythm_pit', value: { factorCheckArmActivate: ['totally_unknown_code'] } }]);
    // normal 末位
    apm('point_normal_reordered_first', [{ op: 'reorder_normal', position: 'first' }]);
    apm('point_normal_reordered_middle', [{ op: 'reorder_normal', position: 'middle' }]);
    apm('point_append_after_normal', [{ op: 'append_type', entry: { id: 'zz_tail', active: true, label: 'tail', condition: null, policy: {} } }]);
    apm('point_policy_error_before_normal_reorder', [
        { op: 'reorder_normal', position: 'first' },
        { op: 'set_policy', id: 'market_maker_rhythm_pit', value: { foo: 'skip' } },
    ]);
    // 跨类型顺序（循环序：较早类型先）
    apm('point_earlier_active_before_later_cond_bad', [
        { op: 'set_active', id: 'famous_holder_cold_pit', value: 'yes' },
        { op: 'set_condition', id: 'strongbacker_solo_dance', value: 'tokenAgeSec >=' },
    ]);

    // sell 负例与顺序
    const asm = (tag, mutations, extra = {}) => add(tag, {
        op: 'assertSellPointTypesValidWithMutations', mutations, ...extra,
    });
    asm('sell_bad_active', [{ op: 'set_active', id: 'market_maker_loss', value: 'yes' }]);
    asm('sell_normal_bad_active', [{ op: 'set_active', id: 'normal', value: 'yes' }]);
    asm('sell_note_empty', [{ op: 'set_note', id: 'market_maker_loss', value: '' }]);
    asm('sell_note_null', [{ op: 'set_note', id: 'market_maker_loss', value: null }]);
    asm('sell_note_number', [{ op: 'set_note', id: 'market_maker_loss', value: 123 }]);
    asm('sell_normal_note_empty', [{ op: 'set_note', id: 'normal', value: '' }]);
    asm('sell_policy_unknown_dim', [{ op: 'set_policy', id: 'ultra_cap', value: { foo: 'skip' } }]);
    asm('sell_policy_invalid_value', [{ op: 'set_policy', id: 'ultra_cap', value: { famousHold: 'off' } }]);
    asm('sell_policy_strongdowntrend_removed', [{ op: 'set_policy', id: 'high_cap', value: { strongDowntrend: 'skip' } }]);
    asm('sell_policy_activity_invalid', [{ op: 'set_policy', id: 'mid_cap', value: { activityHold: { maxLossPct: 100 } } }]);
    asm('sell_policy_stall_invalid', [{ op: 'set_policy', id: 'low_cap', value: { stallQuietHold: { mode: 'hold' } } }]);
    asm('sell_condition_syntax_bad', [{ op: 'set_condition_text', id: 'ultra_cap', value: 'marketCap >=' }]);
    asm('sell_condition_unknown_factor', [{ op: 'set_condition_text', id: 'ultra_cap', value: 'zzFake > 1' }]);
    asm('sell_normal_reordered_first', [{ op: 'reorder_normal', position: 'first' }]);
    asm('sell_normal_reordered_second_last', [{ op: 'reorder_normal', position: 'secondLast' }]);
    asm('sell_order_active_before_note_same_type', [
        { op: 'set_active', id: 'market_maker_loss', value: 'yes' },
        { op: 'set_note', id: 'market_maker_loss', value: '' },
    ]);
    asm('sell_order_note_before_policy_same_type', [
        { op: 'set_note', id: 'market_maker_loss', value: '' },
        { op: 'set_policy', id: 'market_maker_loss', value: { foo: 'skip' } },
    ]);
    asm('sell_order_policy_before_condition_same_type', [
        { op: 'set_policy', id: 'ultra_cap', value: { foo: 'skip' } },
        { op: 'set_condition_text', id: 'ultra_cap', value: 'marketCap >=' },
    ]);
    asm('sell_order_active_before_condition_same_type', [
        { op: 'set_active', id: 'ultra_cap', value: 'yes' },
        { op: 'set_condition_text', id: 'ultra_cap', value: 'marketCap >=' },
    ]);
    asm('sell_policy_error_before_normal_reorder', [
        { op: 'reorder_normal', position: 'first' },
        { op: 'set_policy', id: 'ultra_cap', value: { foo: 'skip' } },
    ]);
    asm('sell_normal_policy_checked_before_continue', [
        { op: 'reorder_normal', position: 'first' },
        { op: 'set_policy', id: 'normal', value: { foo: 'skip' } },
    ]);
    asm('sell_normal_ok_order_normal_last_after_restore_guard', [
        { op: 'set_note', id: 'ultra_cap', value: 'ok note' },
    ]);

    // assertLegPointTypeBindings
    add('leg_bind_valid', {
        op: 'assertLegPointTypeBindings',
        buyLegs: [
            { priority: 26, pointType: 'market_maker_regular_pit' },
            { priority: 27 },
            { priority: 28, pointType: null },
            { priority: 29, pointType: 'mm_early_confirm' },
        ],
        moduleEnabled: true,
    });
    add('leg_bind_empty_buy_legs', { op: 'assertLegPointTypeBindings', buyLegs: [], moduleEnabled: true });
    add('leg_bind_null_buy_legs', { op: 'assertLegPointTypeBindings', buyLegs: null, moduleEnabled: true });
    add('leg_bind_null_leg_entries', { op: 'assertLegPointTypeBindings', buyLegs: [null, { priority: 30 }], moduleEnabled: false });
    add('leg_bind_module_disabled', {
        op: 'assertLegPointTypeBindings',
        buyLegs: [{ priority: 26, pointType: 'market_maker_regular_pit' }], moduleEnabled: false,
    });
    add('leg_bind_normal_invalid', {
        op: 'assertLegPointTypeBindings',
        buyLegs: [{ priority: 26, pointType: 'normal' }], moduleEnabled: true,
    });
    add('leg_bind_unknown_id', {
        op: 'assertLegPointTypeBindings',
        buyLegs: [{ priority: 26, pointType: 'nope_type' }], moduleEnabled: true,
    });
    add('leg_bind_non_string_number', {
        op: 'assertLegPointTypeBindings',
        buyLegs: [{ priority: 26, pointType: 123 }], moduleEnabled: true,
    });
    add('leg_bind_non_string_bool', {
        op: 'assertLegPointTypeBindings',
        buyLegs: [{ priority: 26, pointType: true }], moduleEnabled: true,
    });
    add('leg_bind_priority_missing_in_message', {
        op: 'assertLegPointTypeBindings',
        buyLegs: [{ pointType: 'nope_type' }], moduleEnabled: true,
    });
    add('leg_bind_priority_undefined_module_disabled', {
        op: 'assertLegPointTypeBindings',
        buyLegs: [{ pointType: 'market_maker_regular_pit' }], moduleEnabled: false,
    });

    return finalizeFixture({
        fixtureId: 'm3-point-assert-validation-errors',
        file: 'assert_validation_errors.json',
        module: 'richer-strategy::point_type::assert_validation',
        jsModule: [
            'src/market-analysis/point-type-router.js',
            'src/market-analysis/sell-point-type-router.js',
            'src/trading-engine/core/entry-premise.js',
        ],
        description: 'assertPointTypesValid / assertSellPointTypesValid / assertLegPointTypeBindings 正反例与逐字错误文案、检查顺序（B3 Case A/B/C、normal active 在 continue 前、premise 先于循环、逐类型 active→condition→premise.confirmCondition→policy→normal 末位；sell 逐类型 active→note→policy→condition→normal 末位）；坏注册表通过 fresh Module._compile + 内存 mutations 注入（不改仓库文件）',
        extra: {
            factorKeys: FA_FACTOR_KEYS,
            factorKeysCount: FA_FACTOR_KEYS.length,
            factorKeysSha256: FA_FACTOR_KEYS_SHA256,
            mutationOps: ['set_active', 'set_condition', 'set_condition_text', 'set_condition_raw', 'set_note', 'set_policy', 'set_premise', 'set_raw_field', 'delete_field', 'reorder_normal', 'append_type'],
        },
        ops,
    });
}

// ══════════════════════════════════════════════════════════════════════
// 12. armed_regular_arm_block.json
// ══════════════════════════════════════════════════════════════════════
function buildArmedRegularArmBlock() {
    const ops = [];
    const GATE_IDS = ['holder_trend_loss', 'fam_holding', 'wash_wallet', 'crowd_buy_in', 'rise_leg_absent', 'spike_end_entry'];
    const triggers = {
        clean: { snapshot: CLEAN_SNAPSHOT(), trendFactors: {} },
        ht: { snapshot: CLEAN_SNAPSHOT(), trendFactors: TREND_HOLDER_LOSS },
        thin: { snapshot: THIN_SNAPSHOT(), trendFactors: {} },
        dump: { snapshot: DUMPING_SNAPSHOT(), trendFactors: {} },
        wash: { snapshot: CLEAN_SNAPSHOT(), trendFactors: TREND_WASH },
        crowd: { snapshot: CLEAN_SNAPSHOT(), trendFactors: TREND_CROWD },
        rise: { snapshot: CLEAN_SNAPSHOT(), trendFactors: TREND_RISE_ABSENT },
        spike: { snapshot: CLEAN_SNAPSHOT(), trendFactors: TREND_SPIKE_END },
    };
    const probe = (expectId, policyField, triggerKey, extra = {}) => {
        const t = triggers[triggerKey];
        ops.push(mk(expectId, {
            op: 'evaluateFactorPreBuyProbe',
            ...policyField,
            snapshot: t.snapshot,
            trendFactors: t.trendFactors,
            gateIds: GATE_IDS,
            ...extra,
        }));
    };

    const mainIds = [
        'suspected_weak_zhuang', 'smart_money_trend_climb', 'steady_trend_climb',
        'market_maker_rhythm_pit', 'market_maker_regular_pit', 'mm_early_confirm',
        'famous_holder_cold_pit', 'unfired_low_activity', 'strongbacker_solo_dance',
        'market_maker_late_pit',
    ];
    for (const id of mainIds) {
        for (const tk of ['clean', 'ht', 'thin', 'dump', 'wash']) {
            probe(`armed_${id}_${tk}`, { policyId: id }, tk);
        }
    }
    for (const tk of ['crowd', 'rise', 'spike']) {
        probe(`armed_unfired_low_activity_${tk}`, { policyId: 'unfired_low_activity' }, tk);
    }

    // B5 allow 缺口：同一触发下 allow 是否含常规臂码决定常规臂链是否拦截
    const weakStrippedAllow = {
        factorCheckArms: 'skip', factorCheckArmActivate: ['wash_wallet_cluster'],
        actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly',
    };
    for (const tk of ['clean', 'ht', 'thin', 'dump', 'wash']) {
        probe(`armed_gap_weak_allow_wash_only_${tk}`, { policy: weakStrippedAllow }, tk);
    }
    const allowHtOnly = {
        factorCheckArms: 'skip', factorCheckArmActivate: ['holder_trend_loss'],
        actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly',
    };
    for (const tk of ['ht', 'thin', 'dump', 'wash']) {
        probe(`armed_gap_allow_ht_only_${tk}`, { policy: allowHtOnly }, tk);
    }
    const rhythmAllowHt = {
        factorCheckArms: 'skip', factorCheckArmActivate: ['holder_trend_loss'],
        actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly',
    };
    probe('armed_gap_rhythm_synth_allow_ht', { policy: rhythmAllowHt }, 'ht');
    const rhythmAllowWash = {
        factorCheckArms: 'skip', factorCheckArmActivate: ['wash_wallet_cluster'],
        actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly',
    };
    probe('armed_gap_rhythm_synth_allow_wash', { policy: rhythmAllowWash }, 'wash');
    const rhythmPolicyWithWash = {
        ...POINT_BY_ID.market_maker_rhythm_pit.policy,
        factorCheckArmActivate: [...POINT_BY_ID.market_maker_rhythm_pit.policy.factorCheckArmActivate, 'wash_wallet_cluster'],
    };
    probe('armed_rhythm_real_plus_wash_allow', { policy: rhythmPolicyWithWash }, 'wash');

    // pruneInactiveArms true vs false（行为应不变；门行计算集合可观测）
    probe('armed_prune_true_rhythm_ht', { policyId: 'market_maker_rhythm_pit' }, 'ht', { pruneInactiveArms: true });
    probe('armed_prune_false_rhythm_ht', { policyId: 'market_maker_rhythm_pit' }, 'ht', { pruneInactiveArms: false });
    probe('armed_prune_true_weak_dump', { policyId: 'suspected_weak_zhuang' }, 'dump', { pruneInactiveArms: true });
    probe('armed_prune_false_weak_dump', { policyId: 'suspected_weak_zhuang' }, 'dump', { pruneInactiveArms: false });

    // 叠加式 / cheatOnly
    const additivePolicy = {
        factorCheckArms: 'all', factorCheckArmExempt: ['act_low'],
        factorCheckArmActivate: ['wash_wallet_cluster', 'crowd_buy_in'],
        actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly',
    };
    for (const tk of ['clean', 'ht', 'wash', 'crowd']) {
        probe(`armed_additive_${tk}`, { policy: additivePolicy }, tk);
    }
    const cheatOnlyPolicy = {
        factorCheckArms: 'cheatOnly', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'skip',
    };
    for (const tk of ['clean', 'wash', 'thin']) {
        probe(`armed_cheatOnly_${tk}`, { policy: cheatOnlyPolicy }, tk);
    }

    // gateActivated / filterArmsByClass 直接探针（Set/Array exempt 归一等）
    ops.push(mk('gateActivated_ht_allow', {
        op: 'gateActivated', gateId: 'holder_trend_loss', exempt: [], allow: ['holder_trend_loss'], addOnly: null,
    }));
    ops.push(mk('gateActivated_wash_set_exempt_allow', {
        op: 'gateActivated', gateId: 'wash_wallet', exempt: new Set(['act_low']), allow: ['wash_wallet_cluster'], addOnly: null,
    }));
    ops.push(mk('gateActivated_wash_set_exempt_allow_exempted', {
        op: 'gateActivated', gateId: 'wash_wallet', exempt: new Set(['wash_wallet_cluster']), allow: ['wash_wallet_cluster'], addOnly: null,
    }));
    ops.push(mk('gateActivated_fam_holding_array_exempt_addonly', {
        op: 'gateActivated', gateId: 'fam_holding', exempt: ['fam_holding_thin'], allow: null, addOnly: ['fam_holding_thin'],
    }));
    ops.push(mk('filterArmsByClass_allow', {
        op: 'filterArmsByClass', parts: { arms: ['fam_holding_thin', 'holder_trend_loss', 'wash_wallet_cluster'], famousReason: 'fam_holding_thin' },
        armClass: null, exempt: [], allow: ['holder_trend_loss', 'wash_wallet_cluster'], add: null,
    }));
    ops.push(mk('filterArmsByClass_add', {
        op: 'filterArmsByClass', parts: { arms: ['holder_trend_loss'], famousReason: null },
        armClass: null, exempt: ['act_low'], allow: null, add: ['wash_wallet_cluster', 'holder_trend_loss'],
    }));
    ops.push(mk('filterArmsByClass_cheat', {
        op: 'filterArmsByClass', parts: { arms: ['wash_wallet_cluster', 'holder_trend_loss'], famousReason: null },
        armClass: 'cheat', exempt: [], allow: null, add: ['wash_wallet_cluster'],
    }));

    return finalizeFixture({
        fixtureId: 'm3-point-armed-regular-arm-block',
        file: 'armed_regular_arm_block.json',
        module: 'richer-analysis::gate_layer::fp_arms',
        jsModule: [
            'src/market-analysis/factor-pre-buy-check.js',
            'src/trading-engine/core/gate-layer.js',
            'src/market-analysis/point-type-router.js',
        ],
        description: 'B5 armed 常规臂反例：weak/steady/smart 的 real policy（armed allow 含 3 常规臂码 fam_holding_thin/fam_holding_dumping/holder_trend_loss）经 evaluateFactorPreBuy 常规臂链参与拦截；rhythm 等 allow 不含常规码不因常规臂拒；allow 缺口合成 policy 逐项验证；显式臂 wash_wallet_cluster / crowd_buy_in 按 allow·add 拦截；pruneInactiveArms true/false 行为不变（门行集合差异留痕）；cheatOnly/叠加式',
        extra: {
            note: 'evaluateFactorPreBuyProbe 的 engineOpts 镜像 AbstractTradingEngine._gateLayerEvaluate（cheatOnly→armClass:cheat；非 skip 且 exempt 非空→armExempt；skip+allow→armAllow；非 skip+add→armAdd；pruneInactiveArms:true 缺省；usage.fp=false 时引擎不调 FP，探针返回 fpCalled:false/pass:true）。门行输出 selectedRows 仅含 gateIds 中实际存在的行；缺席=按激活集裁剪未计算。',
            triggers: {
                clean: '无臂命中', ht: 'trendFactors holderTrendSlope -0.06 / holderTrendGrowthRatio -30',
                thin: 'snapshot famousTraces 薄盘', dump: 'snapshot famousTraces 砸落 chg30Pct -20',
                wash: 'trendFactors buyCountRatioPct 81.6 / washWalletCount 6',
                crowd: 'trendFactors crowdWallets30s 15', rise: 'trendFactors riseLegSec 0 / fallLegSec 15',
                spike: 'trendFactors riseLegSec 30 / riseLegAmplPct 14 / riseLegTailJumpSharePct 60',
            },
        },
        ops,
    });
}

// ══════════════════════════════════════════════════════════════════════
// 13. gate_activation_matrix.json
// ══════════════════════════════════════════════════════════════════════
function buildGateActivationMatrix() {
    const ops = [];
    ops.push(mk('gate_arm_codes', { op: 'getGateArmCodes' }));
    ops.push(mk('gate_policy_ref_counts', { op: 'policyRefCounts' }));
    ops.push(mk('gate_usage_null', { op: 'gateUsage', activation: null }));
    ops.push(mk('gate_usage_undefined', { op: 'gateUsage', activation: undefined }));
    ops.push(mk('gate_resolve_null', { op: 'resolveGateActivation', policy: null }));
    ops.push(mk('gate_resolve_undefined', { op: 'resolveGateActivation', policy: undefined }));
    ops.push(mk('gate_resolve_empty_policy', { op: 'resolveGateActivation', policy: {} }));
    ops.push(mk('gate_resolve_cheatOnly_custom', {
        op: 'resolveGateActivation',
        policy: { factorCheckArms: 'cheatOnly', actFront: 'pass', cheatCheck: 'g23NoE', buyPoint: 'skip', tpaCheck: 'active' },
    }));
    ops.push(mk('gate_resolve_invalid_values_fallback', {
        op: 'resolveGateActivation',
        policy: { factorCheckArms: 'all', actFront: 'x', cheatCheck: 'zz', buyPoint: 'zz', tpaCheck: 'x', factorCheckArmExempt: ['a'], factorCheckArmActivate: ['b'] },
    }));

    for (const t of POINT_TYPES) {
        ops.push(mk(`gate_probe_${t.id}`, { op: 'gateProbe', policyId: t.id }));
    }

    const GATE_IDS = ['holder_trend_loss', 'fam_holding', 'wash_wallet'];
    const clean = CLEAN_SNAPSHOT();
    const thin = THIN_SNAPSHOT();
    const ht = TREND_HOLDER_LOSS;
    const wash = TREND_WASH;
    for (const t of POINT_TYPES) {
        ops.push(mk(`gate_fp_clean_${t.id}`, {
            op: 'evaluateFactorPreBuyProbe', policyId: t.id,
            snapshot: clean, trendFactors: {}, gateIds: GATE_IDS,
        }));
        ops.push(mk(`gate_fp_ht_${t.id}`, {
            op: 'evaluateFactorPreBuyProbe', policyId: t.id,
            snapshot: clean, trendFactors: ht, gateIds: GATE_IDS,
        }));
        ops.push(mk(`gate_fp_thin_${t.id}`, {
            op: 'evaluateFactorPreBuyProbe', policyId: t.id,
            snapshot: thin, trendFactors: {}, gateIds: GATE_IDS,
        }));
        ops.push(mk(`gate_fp_wash_${t.id}`, {
            op: 'evaluateFactorPreBuyProbe', policyId: t.id,
            snapshot: clean, trendFactors: wash, gateIds: GATE_IDS,
        }));
    }

    // 惰性码（policy 引用但不在 GATE_ARM_CODES）与 dormant 子码
    const refs = [];
    for (const t of POINT_TYPES) {
        const p = t.policy || {};
        for (const k of ['factorCheckArmActivate', 'factorCheckArmExempt']) {
            if (Array.isArray(p[k])) for (const c of p[k]) if (!refs.includes(c)) refs.push(c);
        }
    }
    const gateSubcodes = [];
    for (const arr of Object.values(FP.GATE_ARM_CODES)) for (const c of arr) if (!gateSubcodes.includes(c)) gateSubcodes.push(c);
    const lazyCodes = refs.filter((c) => !gateSubcodes.includes(c));
    const dormantCodes = gateSubcodes.filter((c) => !refs.includes(c));
    for (const code of lazyCodes) {
        ops.push(mk(`gate_lazy_${code}_no_allow`, {
            op: 'gateActivated', gateId: code, exempt: [], allow: null, addOnly: null,
        }));
        ops.push(mk(`gate_lazy_${code}_allow`, {
            op: 'gateActivated', gateId: code, exempt: [], allow: [code], addOnly: null,
        }));
        ops.push(mk(`gate_lazy_${code}_addOnly`, {
            op: 'gateActivated', gateId: code, exempt: [], allow: null, addOnly: [code],
        }));
        ops.push(mk(`gate_lazy_${code}_fp_armed_clean`, {
            op: 'evaluateFactorPreBuyProbe',
            policy: { factorCheckArms: 'skip', factorCheckArmActivate: [code], actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' },
            snapshot: clean, trendFactors: {}, gateIds: [code],
        }));
    }
    for (const code of dormantCodes) {
        ops.push(mk(`gate_dormant_${code}_no_allow`, {
            op: 'gateActivated', gateId: code, exempt: [], allow: null, addOnly: null,
        }));
        ops.push(mk(`gate_dormant_${code}_allow`, {
            op: 'gateActivated', gateId: code, exempt: [], allow: [code], addOnly: null,
        }));
        ops.push(mk(`gate_dormant_${code}_addOnly`, {
            op: 'gateActivated', gateId: code, exempt: [], allow: null, addOnly: [code],
        }));
        ops.push(mk(`gate_dormant_${code}_fp_armed_clean`, {
            op: 'evaluateFactorPreBuyProbe',
            policy: { factorCheckArms: 'skip', factorCheckArmActivate: [code], actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' },
            snapshot: clean, trendFactors: {}, gateIds: [code],
        }));
    }

    return finalizeFixture({
        fixtureId: 'm3-point-gate-activation-matrix',
        file: 'gate_activation_matrix.json',
        module: 'richer-analysis::gate_layer::activation_matrix',
        jsModule: [
            'src/trading-engine/core/gate-layer.js',
            'src/market-analysis/factor-pre-buy-check.js',
            'src/market-analysis/point-type-router.js',
        ],
        description: '29 类型 × resolveGateActivation(policy) + gateUsage + 模式标签（skip/armed/additive/all/cheatOnly）+ allow 含常规臂/regularNeeded + 29×4 真实 evaluateFactorPreBuy 探针（clean/ht/thin/wash，门行按激活集裁剪，pruneInactiveArms:true）；119 门码→子码清单（JS 原键序）、ACTIVATION_ONLY/REGULAR/CHEAT_CLASS 集合、policy 引用计数与 3 惰性码/10 dormant 子码参数化开启探针',
        extra: {
            lazyCodes,
            dormantCodes,
            declaredCounts: {
                pointTypes: POINT_TYPES.length,
                gateArmCodes: Object.keys(FP.GATE_ARM_CODES).length,
                activationOnlyArmCodes: FP.ACTIVATION_ONLY_ARM_CODES.size,
                regularArmCodes: REGULAR_ARM_CODES.length,
                cheatClassArmCodes: FP.CHEAT_CLASS_ARM_CODES.size,
            },
            note: 'regularNeededPruneTrue 由 harness 按 factor-pre-buy-check.js L5223 同式从 activation + usage + REGULAR_ARM_CODES 计算；行为结论以 gate_fp_* 实际白盒探针为准。',
        },
        ops,
    });
}

// ══════════════════════════════════════════════════════════════════════
// 14. mm_types_condition.json
// ══════════════════════════════════════════════════════════════════════
function buildMmTypesCondition() {
    const ops = [
        mk('mm_info', { op: 'getMarketMakerInfo' }),
    ];
    const vals = [...MM_TYPES];
    for (const t of MM_TYPES) ops.push(mk(`mm_is_type_${t}`, { op: 'isMarketMakerBuyType', value: t }));
    const edges = [
        ['null', null], ['undefined', undefined], ['empty', ''], ['zero', 0], ['false', false],
        ['one', 1], ['upper', 'MARKET_MAKER_REGULAR_PIT'], ['constructor', 'constructor'],
        ['toString', 'toString'], ['array', ['market_maker_regular_pit']], ['object', {}],
    ];
    for (const [tag, v] of edges) ops.push(mk(`mm_is_type_edge_${tag}`, { op: 'isMarketMakerBuyType', value: v }));
    return finalizeFixture({
        fixtureId: 'm3-point-mm-types-condition',
        file: 'mm_types_condition.json',
        module: 'richer-core::fa_shared_constants::market_maker_types',
        jsModule: ['src/market-analysis/market-maker-types.js'],
        description: 'MARKET_MAKER_BUY_TYPES 13 项顺序锁定；isMarketMakerBuyType 真值表（含 null/undefined/非字符串/大小写/原型名）；marketMakerBuyTypeCondition / notMarketMakerBuyTypeCondition 精确串',
        ops,
    });
}

// ══════════════════════════════════════════════════════════════════════
// 15. sell_registry_conditions.json
// ══════════════════════════════════════════════════════════════════════
function buildSellRegistryConditions() {
    const ops = [];
    ops.push(mk('sell_registry_dump', { op: 'getSellRegistryDump' }));
    ops.push(mk('sell_constants', { op: 'getSellConstants' }));
    for (const t of SELL_POINT_TYPES) {
        ops.push(mk(`sell_refs_${t.id}`, { op: 'refsOf', target: 'sell', id: t.id }));
        ops.push(mk(`sell_cond_text_${t.id}`, { op: 'sellConditionText', id: t.id }));
    }
    for (const [tag, bnb] of [
        ['40', 40], ['27', 27], ['13_4', 13.4], ['8_1', 8.1], ['6', 6], ['10', 10], ['12_5', 12.5],
        ['0', 0], ['0_1', 0.1], ['39_95', 39.95], ['13_45', 13.45], ['neg5', -5], ['1000', 1000],
        ['nan', NaN], ['inf', Infinity], ['neg0', -0],
    ]) ops.push(mk(`sell_note_${tag}`, { op: 'sellCapUsdNote', bnb }));
    for (const [tag, mode] of [
        ['null', 'null'], ['undefined', 'undefined'], ['emptyObject', 'emptyObject'],
        ['nullCondition', 'nullCondition'], ['nonString', 'nonString'], ['nullReturn', 'nullReturn'],
        ['undefinedReturn', 'undefinedReturn'], ['throwInCondition', 'throwInCondition'],
    ]) ops.push(mk(`sell_cond_text_raw_${tag}`, { op: 'sellConditionTextRaw', mode }));

    return finalizeFixture({
        fixtureId: 'm3-point-sell-registry-conditions',
        file: 'sell_registry_conditions.json',
        module: 'richer-strategy::sell_point_type',
        jsModule: ['src/market-analysis/sell-point-type-router.js', 'src/market-analysis/market-maker-types.js'],
        description: '7 条 sellPointType 注册表展开（id/active/label/conditionText/conditionIsFunction/note/policy 键序）；SPT8 常量（SELL_CAP_LINES/MEGA_CAP_FIRST_REACH_MAX_AGE_SEC/SELL_POLICY_VALUE_DOMAIN/STALL_QUIET_HOLD_MODES/DEFAULTS/ACTIVITY_HOLD_DEFAULTS）；sellCapUsdNote 表；7 条 conditionText 与 _refsOf；conditionText null 安全/非字符串返回 null',
        ops,
    });
}

// ══════════════════════════════════════════════════════════════════════
// 16. premise_derive.json
// ══════════════════════════════════════════════════════════════════════
function buildPremiseDerive() {
    const ops = [];
    ops.push(mk('premise_derive_default', { op: 'deriveEarlyConfirmCondition' }));
    ops.push(mk('premise_derive_undefined_arg', { op: 'deriveEarlyConfirmCondition', regularCondition: undefined }));
    ops.push(mk('premise_derive_arg_token_age_only', { op: 'deriveEarlyConfirmCondition', regularCondition: 'tokenAgeSec >= 3' }));
    const REG = POINT_BY_ID.mm_early_confirm.condition; // 12 子句字面量（≠ 派生常量）
    const REG_CONST = PTR.MM_REGULAR_PIT_CONDITION;
    ops.push(mk('premise_derive_dup_first_frag', {
        op: 'deriveEarlyConfirmCondition',
        regularCondition: `${REG_CONST} AND tradedBlkCount >= 8 AND tradedBlkCount >= 8`,
    }));
    ops.push(mk('premise_derive_missing_second_stage_act', {
        op: 'deriveEarlyConfirmCondition',
        regularCondition: REG_CONST.replace('actTotalBnb >= 2.5', 'actTotalBnb >= 2.6'),
    }));
    ops.push(mk('premise_derive_dup_second_stage_act', {
        op: 'deriveEarlyConfirmCondition',
        regularCondition: REG_CONST.replace('actTotalBnb >= 2.5', 'actTotalBnb >= 2.5 AND actTotalBnb >= 2.5'),
    }));
    ops.push(mk('premise_derive_missing_second_frag', {
        op: 'deriveEarlyConfirmCondition',
        regularCondition: REG_CONST.replace(' AND minMaxBlockSpan >= 8', ''),
    }));
    ops.push(mk('premise_derive_equals_exported_constant', {
        op: 'deriveEarlyConfirmCondition',
        regularCondition: PTR.MM_REGULAR_PIT_CONDITION,
    }));
    ops.push(mk('premise_derive_registry_condition_not_derived', {
        op: 'deriveEarlyConfirmCondition', regularCondition: REG,
    }));
    for (const t of POINT_TYPES) {
        if (t.premise !== undefined) {
            ops.push(mk(`premise_normalize_${t.id}`, { op: 'premiseNormalize', id: t.id }));
        }
    }
    ops.push(mk('premise_normalize_normal_null', { op: 'premiseNormalize', id: 'normal' }));
    ops.push(mk('premise_normalize_regular_null', { op: 'premiseNormalize', id: 'market_maker_regular_pit' }));

    return finalizeFixture({
        fixtureId: 'm3-point-premise-derive',
        file: 'premise_derive.json',
        module: 'richer-strategy::point_type::premise',
        jsModule: ['src/market-analysis/point-type-router.js', 'src/trading-engine/core/entry-premise.js'],
        description: 'deriveEarlyConfirmCondition 精确串（290 字符）与两阶段片段缺失/重复 throw 文案；7 个带 premise 类型 normalizePremise 展开（confirmTypeId/timeoutMs/confirmGate/confirmCondition）；非 premise 类型 → null',
        ops: ops,
    });
}

// ══════════════════════════════════════════════════════════════════════
// 17. effectivePolicyObject extra cases already in sell_override;
//     support digest for fixtures listed in §5.1 but owned elsewhere.
// ══════════════════════════════════════════════════════════════════════
function buildIndex() {
    const fixtures = ALL_FIXTURES.map(({ raw }) => ({
        fixtureId: raw.fixtureId,
        file: raw.file,
        module: raw.module,
        jsModule: raw.jsModule,
        opCount: raw.ops.length,
        expectIdCount: raw.expectIds.length,
        jsOnlyExpectIds: raw.jsOnlyExpectIds || [],
        fixtureSha256: raw.fixtureSha256,
    }));
    const totalOps = fixtures.reduce((a, f) => a + f.opCount, 0);
    const totalExpect = fixtures.reduce((a, f) => a + f.expectIdCount, 0);
    const jsOnly = {};
    for (const f of fixtures) if (f.jsOnlyExpectIds.length) jsOnly[f.file] = f.jsOnlyExpectIds;
    return {
        schemaVersion: 1,
        generatedBy: GENERATED_BY,
        baselineCommit: BASELINE_COMMIT,
        spec: SPEC_REL,
        specSha256: SPEC_SHA256,
        nodeVersion: process.version,
        directoryConvention: {
            chosen: 'rust/fixtures/analysis/point-type/',
            note: 'spec §5.1 建议目录名为 rust/fixtures/analysis/point-type-routing/；本切片按任务约定落 rust/fixtures/analysis/point-type/（既有 fixtures 无 analysis/ 目录）。',
        },
        encoding: {
            codec: 'scripts/rust-parity/core-fixture-codec.cjs',
            conventions: '$jsNumber: NaN/Infinity/-Infinity/-0；$jsUndefined；$jsSet；$jsMap；$jsThrow{name,message}；缺失键≠null',
        },
        harness: 'scripts/rust-parity/m3-point-type-harness.cjs',
        sourceSha256: SOURCE_SHA256,
        fixtureCount: fixtures.length,
        totalOps,
        totalExpectIds: totalExpect,
        jsOnlyExpectIdsByFile: jsOnly,
        fixtures,
        opCatalog: {
            note: 'executeFixture(def) 接收已解码 def（ops 参数的 $js* 已还原为 JS 值）；每 op 含 op/expectId；expect 编码自 JS 返回值或 $jsThrow。activeByIdRef 查 def.activeTables；缺省 activeById 不传=JS 默认 null。',
            ops: {
                getRegistryDump: '→ {version,count,exportKeys,entries(29 JS shape),entryKeys,premiseKeyPresent}',
                getPointConstants: '→ 全部非函数导出常量（保持 export 键序）',
                getSellRegistryDump: '→ {version,count,exportKeys,entries(id/active/label/conditionText/conditionIsFunction/note/policy/keys)}',
                getSellConstants: '→ 8 个 SPT8 常量对象（保持键序）',
                getMarketMakerInfo: '→ {types,setSize,setMembers,condition,notCondition,exportKeys}',
                isMarketMakerBuyType: '{value} → bool（Set.has 严格成员）',
                getGateArmCodes: '→ {gateArmCodes,gateIds,gateIdCount,uniqueSubcodes,uniqueSubcodeCount,activationOnlyArmCodes,activationOnlyCount,regularArmCodes,regularArmCodeCount,cheatClassArmCodes,cheatClassArmCodeCount,derivedNote}',
                policyRefCounts: '→ 注册表 policy 引用统计 + refsNotInGateSubcodes + dormantGateSubcodes',
                refsOf: '{target:"point"|"sell",id} → string[]（真实 _refsOf 输出）',
                sellConditionText: '{id} → string|null；sellConditionTextRaw {mode} → null/string/throw（null 安全）',
                sellCapUsdNote: '{bnb} → "$<k>K"（JS number→string）',
                deriveEarlyConfirmCondition: '{regularCondition?} → string | $jsThrow',
                premiseNormalize: '{id} → {confirmTypeId,timeoutMs,confirmGate,confirmCondition?} | null | $jsThrow',
                classifyPointType: '{factors,activeById?|activeByIdRef?|activeByIdProto?} → {type,label,policy,version,snapshot} | null',
                classifySellPointType: '{factors,opts?|oneArgOnly?|activeById?|activeByIdRef?|policyById?} → {type,label,policy,version,snapshot,note} | null',
                classifyPointTypeWithMutations: 'fresh 模块 + mutations → classifyPointType 结果/throw',
                classifySellPointTypeWithMutations: 'fresh sell 模块 + mutations → classifySellPointType 结果/throw',
                classifyPointTypeProtoInherited: '{protoFactors,ownFactors?,activeByIdRef} → 原型继承因子表分类（jsOnly）',
                classifyPointTypeObjectPrototypePollution: '{prototypeFactors,factors,activeByIdRef} → 临时污染 Object.prototype 分类（jsOnly，自动恢复）',
                classifySellPointTypeObjectPrototypePollution: '{prototypeFactors,factors,opts} → 同上 sell（jsOnly）',
                classifyPointTypeThrowingGetter: '{getterKey,ownFactors,activeByIdRef} → getter 抛错被 catch 的分类（jsOnly）',
                classifySellPointTypeProtoInherited: '{protoActiveById,ownActiveById?,factors,policyById?} → 原型 activeById（非 jsOnly）',
                assertPointTypesValid: '{factorKeys?} → undefined 或 $jsThrow；factorKeys 缺省用 fixture 顶层 factorKeys',
                assertPointTypesValidWithMutations: '{mutations,factorKeys?} → fresh 模块变异后 assert 结果/$jsThrow',
                assertSellPointTypesValid: '{factorKeys?} → undefined 或 $jsThrow',
                assertSellPointTypesValidWithMutations: '{mutations,factorKeys?} → fresh sell 模块变异后 assert 结果/$jsThrow',
                assertLegPointTypeBindings: '{buyLegs,moduleEnabled} → bindings 数组或 $jsThrow',
                resolvePointTypeOverride: '{cfg?} → override 对象|null|$jsThrow',
                resolvePointTypeCardQuota: '{cfg?} → quota 对象|null|$jsThrow',
                effectivePointTypeActive: '{override?} → 29 键布尔表',
                resolveSellPointTypeOverride: '{cfg?} → override|null|$jsThrow',
                resolveSellPointTypePolicyOverride: '{cfgPolicy?} → policy 覆盖|null|$jsThrow',
                effectiveSellPointTypeActive: '{override?} → 7 键布尔表',
                effectiveSellPointTypePolicy: '{id,policyById} → 有效 policy 对象',
                effectiveSellPointTypePolicyRefIdentity: '{id,policyById} → bool（JS 指针身份，jsOnly）',
                effectivePolicyObject: '{policy,dim,defaults?} → 对象|"skip"|null（JS spread 精确语义）',
                validatePolicyDims: '{dims,where?} → 归一对象|$jsThrow',
                resolveGateActivation: '{policy} → {fp,fpExempt,fpActiveArms,tpa,af,cheat,cheatRuleset,bp}',
                gateUsage: '{activation} → {fp,tpa,af,cheat,bp}',
                gateProbe: '{policy|policyId} → {activation,usage,mode,regularArmsInAllow,regularNeededPruneTrue}',
                gateActivated: '{gateId,armClass?,exempt?,allow?,addOnly?} → bool',
                filterArmsByClass: '{parts,armClass?,exempt?,allow?,add?} → {arms,reason}',
                evaluateFactorPreBuyProbe: '{policy|policyId,snapshot,trendFactors,gateIds?,pruneInactiveArms?} → {fpCalled,pass,reason,arms,rawHits,version,gates(selected rows),activatedGateIds,blockedGateIds,usage}',
            },
            mutations: ['set_active', 'set_condition', 'set_condition_text', 'set_condition_raw', 'set_note', 'set_policy', 'set_premise', 'set_raw_field', 'delete_field', 'reorder_normal(position first|middle|secondLast)', 'append_type'],
        },
        rustBoundaryTypes: {
            FactorInput: 'fixture 的 factors → FactorResults：普通对象→FactorResults::Object(FactorObject 保持插入序)；{"$jsMap":[[k,v]...]}→FactorResults::Map（evaluate 走 Map.get、snapshot 用 own 查找为 false→{}）；null→Null；{"$jsUndefined":true}→Undefined；0/空串/false 等标量按 JsValue 传。',
            JsVal: '输出编码 $jsNumber(NaN/±Inf/-0)、$jsUndefined、$jsSet、$jsMap、$jsThrow。snapshot 值保留因子表原值类型；缺失键不出现，键存在值 undefined 写 $jsUndefined。',
            PolicyAndActive: 'activeById 为 OrderedMap<string,bool>；仅有 own 键且 ===true 生效，缺键回注册表 type.active!==false；policy/policyById 为有序对象（键序保留）。',
            Errors: 'assert*/derive/validatePolicyDims/resolve* 抛错编码 $jsThrow{name:"Error",message}；Rust 侧 assert_*_valid(_for) 返回 Result<(), String>，message 逐字对齐（Error 名可缺省）。',
            knownKeys: 'classifyPointType / classifySellPointType 无 knownKeys 参数（spec §1.5：knownKeys 夹具复用 T1 evaluate/evaluateTri 规则）；本切片已知键集语义由 assertPointTypesValid / assertSellPointTypesValid 的 factorKeys → new Set(factorKeys) 覆盖（assert_validation_errors.json 顶层 factorKeys 490 键为真源，另有缺键集合负例；T1 evaluateTri 夹具独立覆盖三值评估 knownKeys）。',
        },
        notRecordedHere: {
            'fa_factor_adapter.json': 'B2 FA FactorMap→FactorResults 适配语义归 richer-engine::factor_adapter（T2/M3 适配器测试），本切片 JS harness 无 FactorMap 类型。',
            'gate0_jev_v1_runtime_failfast.json': 'R1/B4 运行时消费入口（resolveStrategyPack / BacktestEngine §2.7 / 引擎启动）归 M3/M2/M5 引擎切片，不属纯点类型路由。',
            'baseline_red_oracle.json': 'spec §5.4 基线红测试仅为旧断言/版本号漂移，明确禁止作为 oracle；行为真值已在本切片逐 fixture 由当前 JS 重录。',
        },
        specGapsAndNotes: [
            'normal _refsOf 直调 quirk：point-type-router.js 的私有 _refsOf 对 normal（condition=null）调用 type.condition.match 会抛 TypeError；classifyPointType 的 normal 分支在 snapshot 循环前直接返回 {}，从不调用 _refsOf。spec 附录 B 记 normal refs=0，本 fixture 按 0 录制（Rust refs(normal)=[] 不得抛）。',
            'classifySellPointType(fx, null) 未定义：JS `opts = {}` 默认只在 undefined 生效，显式 null 会在 opts.activeById 抛 TypeError；spec §1.3 未约定。Rust 若以 Option/None 表示缺省，建议 null 与 undefined 同为无 opts（本切片未录该负例）。',
            'sellPointTypeConditionText 对非函数 condition 抛 TypeError（自身不 catch）；classifySellPointType 把它包在 try 内 → hit=false。fixture classify_bad_ast 录了 classify 路径；assert* 直调时该 TypeError 原样抛出（未单独录）。',
            'premise.confirmCondition 的两类错误归属不同：语法错在 assertRegistryPremisesValid（先于主循环）被 normalizePremise 包成「[pointType] 类型 X premise 非法：confirmCondition 语法非法：…」；未知因子通过 parse 后在主循环 validateCondition 报「[pointType] 类型 X premise.confirmCondition 非法：未知因子: …」。',
            'classifyPointType 无 knownKeys 参数（spec §1.5）；knownKeys 语义由 assert*Valid 的 factorKeys → Set 校验承载（见 assert_validation_errors.json），三值评估 evaluateTri 的 knownKeys 属 T1 夹具。',
            'effectiveSellPointTypePolicy 无覆盖时返回注册表 policy 原对象引用（===），有覆盖时新对象；fixture 用 structure 输出 + jsOnly RefIdentity 布尔分别锁定（Rust 用结构相等/等价实现）。',
            'point_types_v1.json 对 22 条无 premise 条目显式写 "premise": null，JS 注册表对象无该键；registry_pt333.json 保留 JS 形状并附 premiseKeyPresent 逐条布尔，T2 Rust 解析 None 等价。',
            'Rust REGULAR_ARM_CODES 不在 factor-pre-buy-check.js 的 module.exports 中；harness 用「GATE_ARM_CODES 全子码 − ACTIVATION_ONLY_ARM_CODES」同式派生（两常量均 JS 导出），且 B5 行为由 evaluateFactorPreBuy 真实白盒探针锁定，不依赖派生值判分。',
        ],
    };
}

// ────────────────────────────── 主流程 ──────────────────────────────
function buildAll() {
    ALL_FIXTURES.length = 0;
    for (const k of Object.keys(JS_ONLY_IDS_BY_FILE)) delete JS_ONLY_IDS_BY_FILE[k];
    buildRegistryPt333();
    buildClassifyPointTruth();
    buildClassifyPointActivation();
    buildClassifyPointSnapshot();
    buildClassifyPrototypeJsOnly();
    buildClassifyPointLadderOrder();
    buildClassifyBadAst();
    buildClassifySellTruth();
    buildClassifySellOverride();
    buildPolicyDimsValidation();
    buildAssertValidationErrors();
    buildArmedRegularArmBlock();
    buildGateActivationMatrix();
    buildMmTypesCondition();
    buildSellRegistryConditions();
    buildPremiseDerive();
    const index = buildIndex();
    return { fixtures: ALL_FIXTURES.map((f) => ({ file: f.raw.file, text: f.text, raw: f.raw })), index };
}

function main() {
    const check = process.argv.includes('--check');
    const { fixtures, index } = buildAll();
    const indexText = JSON.stringify(index, null, 2) + '\n';

    if (check) {
        let mismatch = 0;
        for (const f of fixtures) {
            const p = path.join(OUT_DIR, f.file);
            const existing = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
            if (existing !== f.text) {
                console.error(`MISMATCH ${f.file}`);
                mismatch++;
            }
        }
        const idxPath = path.join(OUT_DIR, 'index.json');
        const existingIdx = fs.existsSync(idxPath) ? fs.readFileSync(idxPath, 'utf8') : null;
        if (existingIdx !== indexText) {
            console.error('MISMATCH index.json');
            mismatch++;
        }
        if (mismatch) process.exit(1);
        console.log(`OK --check：${fixtures.length} fixtures + index 字节一致（${index.totalOps} ops / ${index.totalExpectIds} expectIds）`);
        return;
    }

    fs.mkdirSync(OUT_DIR, { recursive: true });
    for (const f of fixtures) {
        const p = path.join(OUT_DIR, f.file);
        if (fs.existsSync(p)) {
            const old = fs.readFileSync(p, 'utf8');
            if (old !== f.text) console.log(`  update ${f.file}`);
        }
        fs.writeFileSync(p, f.text, 'utf8');
    }
    fs.writeFileSync(path.join(OUT_DIR, 'index.json'), indexText, 'utf8');

    console.log(`已写 ${fixtures.length} fixtures + index.json → ${path.relative(ROOT, OUT_DIR)}`);
    console.log(`合计：${index.totalOps} ops / ${index.totalExpectIds} expectIds / ${index.fixtureCount} files`);
    for (const f of index.fixtures) {
        console.log(`  ${f.file}: ops=${f.opCount} expectIds=${f.expectIdCount}${f.jsOnlyExpectIds.length ? ` jsOnly=${f.jsOnlyExpectIds.length}` : ''} sha=${f.fixtureSha256.slice(0, 12)}…`);
    }
    const totalBytes = fixtures.reduce((a, f) => a + Buffer.byteLength(f.text, 'utf8'), 0) + Buffer.byteLength(indexText, 'utf8');
    console.log(`总字节：${totalBytes}`);
}

if (require.main === module) main();

module.exports = { buildAll };
