#!/usr/bin/env node
// T1 ConditionEvaluator 差分 fuzz 驱动（JS oracle ↔ Rust CLI 严格对拍）。
// 零 DB 零网络。
//
// 用法:
//   node scripts/rust-parity/fuzz.cjs --module strategy.condition --cases 10000 \
//        [--seed 20261224] [--only-valid|--only-invalid|--mixed] [--json]
//        [--max-diffs 10] [--no-build]
// 退出码: 0=PASS 1=DIFF 2=用法/构建/驱动错误
//
// 契约:
//   - JS oracle = 真实 `src/strategies/ConditionEvaluator.js`（经
//     record-strategy-fixtures.cjs 的 runOp 逐 op 分派，期望输出编码复用它）。
//   - Rust 侧 = `richer parity condition`（stdin JSONL → stdout JSONL），
//     调用公开 richer-strategy ConditionEvaluator API。
//   - 比较 = scripts/rust-parity/compare.cjs 严格契约：非浮点/布尔/字符串/
//     数组顺序/对象结构逐位一致；浮点 abs/rel ≤1e-9；缺失字段 ≠ null；
//     $jsNumber/$jsUndefined/$jsMap/$jsSet/$jsThrow 编码精确比较。
//   - jsOnly 规则（按 spec §3.2/OPEN-7/8/T3/T5）：Object 原型链查表（OPEN-7）、
//     validateCondition 非 AST raw 入参（OPEN-8）、非 Set availableFactorIds（T5）、
//     非 Set truthy knownKeys（T3）→ 仅跑 JS oracle 记录，跳过 Rust 比较并计数。

'use strict';

const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
const { runOp } = require(path.join(ROOT, 'scripts/rust-parity/record-strategy-fixtures.cjs'));
const enc = require(path.join(ROOT, 'scripts/rust-parity/strategy-fixtures-encoding.cjs'));
const { compareJson } = require(path.join(ROOT, 'scripts/rust-parity/compare.cjs'));

const MATRIX = require(path.join(ROOT, 'docs/rust-migration/pointtype-arm-matrix.json'));

const DEFAULT_SEED = 20261224;
const DEFAULT_CASES = 10000;
const DEFAULT_MAX_DIFFS = 10;

// ─────────────────────────────────────────────────────────────────────────────
// PRNG / 基础工具
// ─────────────────────────────────────────────────────────────────────────────

function mulberry32(seed) {
    let a = seed >>> 0;
    return function next() {
        a |= 0;
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function int(rng, n) {
    return Math.floor(rng() * n) % n;
}

function pick(rng, arr) {
    return arr[int(rng, arr.length)];
}

function sortStrings(arr) {
    return Array.from(arr).sort();
}

// ─────────────────────────────────────────────────────────────────────────────
// 语料池（真实引用键 / 操作符边界 / 特殊值 / 合成键）
// ─────────────────────────────────────────────────────────────────────────────

const REAL_FACTOR_KEYS = Array.isArray(MATRIX.factorKeys && MATRIX.factorKeys.keys)
    ? MATRIX.factorKeys.keys.slice()
    : [];

const SYNTHETIC_KEYS = [
    'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'x', 'y', 'z', 'v',
    '_a1', 'a1.b2', 'foo.bar', 'a.b.c', '12abc', '0x10', '1_0', '1e',
    'Infinity', 'NaN', 'unknownKey', 'zzz_unknown', 'limit',
    'age', 'tokenAgeSec', 'platform', 'boughtByPointType', 'lastExitKind',
    'marketCap', 'cheatGrade', 'narrativeRating', 'actTotalBnb', 'currentVsLaunchPct',
    'tradesPerSecSinceLaunch', 'blockGapLe1Pct16', 'bundle2WalletBnbSharePct',
    'firstBlockBuySupplyPct', 'launchBundleClusterSharePct', 'tradedBlkCount',
    'holdersExDust', 'profitPercent', 'chg5Pct', 'holdDuration',
];

const PROTO_KEYS = new Set([
    'toString', 'constructor', 'valueOf', 'hasOwnProperty', '__proto__',
    'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString',
]);

const REAL_KEY_POOL = sortStrings(new Set([...REAL_FACTOR_KEYS, ...SYNTHETIC_KEYS]));

const LEFT_COMMON = [
    'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'x', 'y', 'z', 'v',
    '_a1', 'a1.b2', 'foo.bar', 'a.b.c', '12abc', '0x10', '1_0', '1e',
    'Infinity', 'NaN', 'age', 'tokenAgeSec', 'platform', 'boughtByPointType',
    'lastExitKind', 'marketCap', 'cheatGrade', 'narrativeRating', 'actTotalBnb',
    'currentVsLaunchPct',
];

const RIGHT_FACTOR_POOL = ['a', 'b', 'h', 'limit', 'age', 'tokenAgeSec', 'unknownKey', 'foo.bar', '12abc'];

const RIGHT_NUM_TOKENS = [
    '0', '1', '2', '3', '5', '7', '10', '20', '30', '50', '55', '70', '75', '80', '90',
    '100', '300', '600', '1000',
    '-1', '-2', '-10', '-0.5', '-0.05', '0.5', '.5', '1.', '1.5', '0.05', '1.33',
    '00.5', '-01', '1e3', '1e-3', '1e+3', '1E-3', '1e', '1e+', '1e-', '1e400', '1e-400',
    '12abc', '0x10', '1_0', '1..2', 'Infinity', '-Infinity', 'NaN', '01', '000', '.5e2', '-0',
    '619768206561690.2', '1e21', '1e-7',
];

const STRINGS = [
    'flap', 'fourmeme', '', ' x ', 'market_maker_regular_pit', 'mm_early_confirm',
    '7', '0', 'abc', 'a b', 'x\ny', 'market_maker_late_pit', 'normal',
];

const OPS = ['>', '>', '>=', '<', '<', '<=', '==', '==', '!=', '='];

const VALUE_PALETTE = [
    null, 0, 1, -1, 2, 3, 0.5, -0.5, 7, 12, 30, 55, 100, 600, 0.001, 1e3,
    NaN, Infinity, -Infinity, -0, '7', 'flap', 'fourmeme', '', 'x', 'abc',
    'market_maker_regular_pit', 'mm_early_confirm', 'market_maker_late_pit', 'normal',
    true, false, undefined,
    // 注：spec §3.4 值域不含数组/对象因子值（FA 生产因子恒为数值/字符串/布尔/null/undefined）；
    // 数组/对象作为因子值会走 JS ToPrimitive 关系比较，属域外行为（见 gate 报告注 1）。
    619768206561690.2, 1e21,
].map((v) => enc.encodeValue(v));

const PROBE_CE = new ConditionEvaluator();

function parseOk(condition) {
    try {
        PROBE_CE.parseCondition(condition);
        return true;
    } catch {
        return false;
    }
}

function referencedKeys(condition) {
    try {
        const ast = PROBE_CE.parseCondition(condition);
        return sortStrings(ConditionEvaluator.collectFactorKeys(ast));
    } catch {
        return [];
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 真实条件语料（pointTypes / sellPointTypes / premise / marketMaker / 主包腿）
// ─────────────────────────────────────────────────────────────────────────────

let cachedRealConditions = null;

function loadRealConditions() {
    if (cachedRealConditions) return cachedRealConditions;
    const PT_ROUTER = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
    const SPT_ROUTER = require(path.join(ROOT, 'src/market-analysis/sell-point-type-router.js'));
    const MM_TYPES = require(path.join(ROOT, 'src/market-analysis/market-maker-types.js'));
    const DEPLOY = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));

    const seen = new Set();
    const out = [];
    const add = (source, id, condition) => {
        if (typeof condition !== 'string' || condition.trim() === '') return;
        if (seen.has(condition)) return;
        seen.add(condition);
        out.push({ source, id, condition });
    };

    for (const t of PT_ROUTER.POINT_TYPES || []) {
        add('pointType', t.id, t.condition);
        if (t.premise && typeof t.premise.confirmCondition === 'string') {
            add('premise.confirmCondition', t.id, t.premise.confirmCondition);
        }
    }
    for (const t of SPT_ROUTER.SELL_POINT_TYPES || []) {
        let c = null;
        if (typeof t.condition === 'function') {
            try { c = t.condition(); } catch { c = null; }
        }
        add('sellPointType', t.id, c);
    }
    try { add('marketMaker', 'marketMakerBuyTypeCondition', MM_TYPES.marketMakerBuyTypeCondition()); } catch { /* ignore */ }
    try { add('marketMaker', 'notMarketMakerBuyTypeCondition', MM_TYPES.notMarketMakerBuyTypeCondition()); } catch { /* ignore */ }

    const pack = DEPLOY.PACK_DEFINITION || {};
    (pack.buyLegs || []).forEach((leg, i) => {
        add('packLeg', `buyLegs[${i}]${leg.id !== undefined ? ':' + leg.id : ''}`, leg.condition);
    });
    (pack.sellLegs || []).forEach((leg, i) => {
        add('packLeg', `sellLegs[${i}]${leg.id !== undefined ? ':' + leg.id : ''}`, leg.condition);
    });

    cachedRealConditions = out;
    return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// 表达式生成器（合法 / 非法 / 手构 / 特殊值）
// ─────────────────────────────────────────────────────────────────────────────

function pickLeft(rng) {
    if (rng() < 0.45) return pick(rng, REAL_KEY_POOL);
    return pick(rng, LEFT_COMMON);
}

function genAtom(rng, state) {
    state.atoms += 1;
    const kindRoll = rng();
    const left = pickLeft(rng);
    if (kindRoll < 0.2) {
        const variants = [
            `${left} IS NULL`,
            `${left} IS NOT NULL`,
            `${left} ISNULL`,
            `${left} ISNOTNULL`,
            `${left} is null`,
            `${left} is not null`,
            `${left} Is Null`,
            `${left} Is Not Null`,
        ];
        return pick(rng, variants);
    }
    const op = pick(rng, OPS);
    let sep1 = ' ';
    let sep2 = ' ';
    const r = rng();
    if (r < 0.1) { sep1 = ''; sep2 = ''; }
    else if (r < 0.16) { sep1 = '\t'; sep2 = ' '; }
    else if (r < 0.21) { sep1 = ' '; sep2 = '\n'; }
    else if (r < 0.24) { sep1 = '\u00a0'; sep2 = ' '; }
    let rhs;
    const rhsRoll = rng();
    const allowString = op === '==' || op === '=' || op === '!=' || rng() < 0.1;
    if (allowString && rhsRoll < 0.22) {
        rhs = `'${pick(rng, STRINGS)}'`;
    } else if (rhsRoll < 0.36) {
        rhs = rng() < 0.3 ? pick(rng, REAL_KEY_POOL) : pick(rng, RIGHT_FACTOR_POOL);
    } else {
        rhs = pick(rng, RIGHT_NUM_TOKENS);
    }
    return `${left}${sep1}${op}${sep2}${rhs}`;
}

function genExpr(rng, depth, state) {
    if (depth <= 0 || state.atoms >= state.maxAtoms || rng() < 0.36) {
        return genAtom(rng, state);
    }
    // 平铺长链（最多 12 项，总节点上限远低于 OPEN-11 的 256）
    if (depth === 1 && rng() < 0.08) {
        const budget = Math.min(state.maxAtoms - state.atoms, 12);
        if (budget >= 2) {
            const n = 2 + int(rng, budget - 1);
            const isAnd = rng() < 0.55;
            const join = pick(rng, isAnd ? [' AND ', ' and ', ' AND'] : [' OR ', ' or ', ' OR']);
            const parts = [];
            for (let i = 0; i < n && state.atoms < state.maxAtoms; i++) {
                parts.push(genAtom(rng, state));
            }
            return parts.join(join);
        }
    }
    const isAnd = rng() < 0.55;
    const joinVariants = isAnd
        ? [' AND ', ' and ', ' And ', ' AND', '\nAND ']
        : [' OR ', ' or ', ' Or ', ' OR', '\nOR '];
    const joiner = pick(rng, joinVariants);
    const budget = state.maxAtoms - state.atoms;
    if (budget <= 1) return genAtom(rng, state);
    let n = 2;
    if (rng() < 0.25 && budget >= 3) n = 3;
    if (n > budget) n = budget;
    const parts = [];
    for (let i = 0; i < n; i++) {
        if (state.atoms >= state.maxAtoms) break;
        let part = genExpr(rng, depth - 1, state);
        if (rng() < 0.32) part = `(${part})`;
        parts.push(part);
    }
    if (parts.length === 0) return genAtom(rng, state);
    return parts.join(joiner);
}

function makeValidCondition(rng) {
    for (let attempt = 0; attempt < 120; attempt++) {
        const state = { atoms: 0, maxAtoms: rng() < 0.08 ? 24 : 10 };
        const depth = 2 + int(rng, 4); // 总嵌套深度 ≤ ~16（OPEN-11）
        let expr = genExpr(rng, depth, state);
        if (rng() < 0.12) expr = `  ${expr}  `;
        if (parseOk(expr)) return expr;
    }
    // 极端兜底：必定合法的最小表达式（PRNG 状态已确定性推进）
    return 'a > 1';
}

const INVALID_TEMPLATES = [
    'X >', 'X =', 'X >=', 'X <', 'X ==', 'X !=', 'X IS', 'X IS NOT',
    '> Y', '>= Y', 'AND Y', 'OR Y', 'X > 1 AND', 'X > 1 OR', 'X > 1 AND Y >',
    'X > 1 OR Y <', '()', '( )', '(X > 1', 'X > 1)', '((X > 1)', '(X > 1))',
    '(X > 1 AND Y < 2', 'X > 1 AND (Y < 2 OR', 'X > 1 AND AND Y < 2',
    'X > 1 OR OR Y < 2', 'X === 1', 'X !== 1', 'X <> 1', 'X =< 1', 'X => 1',
    'X > = 1', 'X == = 1', 'X ! 1', 'X ++ 1', 'X && Y', 'X || Y', 'NOT X',
    '!X', 'X > 1 b', 'X > 1 2', 'X > 1 )', 'X > 1 ;', 'X > 1 , Y < 2',
    'X == "abc"', 'X > "1"', "X == 'abc", "X == '", "X == ' x ", 'X == \'a\'b\'',
    'X > 1..2', 'X > 1.2.3', 'X > 1e', 'X > 1e+', 'X > 1e-', 'X > .', 'X > -',
    'X > +', 'X > --1', 'X > +1', 'X > 1e++3', 'X > 1e--3', 'X > 0x', 'X > 1_',
    'X IS NULLL', 'X IS NOT NULLL', 'X IS NOT', 'X IS  NULL x', 'X ISNOTNULL',
    'X IS NULL AND', 'X IS NULL OR', 'AND', 'OR', 'AND OR', 'IS NULL',
    'X > (1)', '(X) > 1', 'X > Y > Z', 'X > 1 ; AND Y > 2', 'X > 1 # Y < 2',
    'X > １', 'X > ١٢', 'X > \u000b 1', 'X > 1 -> 2', 'X > 1 => 2',
];

function mutateToInvalid(rng, s) {
    const choices = [
        () => s.slice(0, -1),
        () => { const i = int(rng, Math.max(1, s.length)); return s.slice(0, i) + s.slice(i + 1); },
        () => s + pick(rng, [' b', ' 1', ' )', ' (', ' AND', ' OR', ' ;', ' "', " '", ' >', ' =', ' !', '.', '..']),
        () => s.replace(/ AND /i, () => pick(rng, [' && ', ' AND AND ', ' and', ' AAND '])),
        () => s.replace(/ OR /i, () => pick(rng, [' || ', ' OR OR ', ' or', ' OOR '])),
        () => s.replace(/ >= /, () => pick(rng, [' => ', ' > = ', ' >== '])),
        () => s.replace(/ <= /, () => pick(rng, [' =< ', ' < = ', ' <== '])),
        () => s.replace(/ == /, () => pick(rng, [' === ', ' !== ', ' == = ', ' ==" '])),
        () => s.replace(/['"]/, () => ''),
        () => s + '"',
        () => s.replace(/\bIS NULL\b/, 'IS NULLL'),
    ];
    return pick(rng, choices)();
}

function randomJunk(rng) {
    const frags = [
        'a', 'b', '>', '1', 'AND', 'OR', '(', ')', "'x", "a == '", '!', '++', '===',
        '!==', '"', '.', '..', ';', ',', 'IS', 'NOT', 'NULL', '&&', '||', '1e+',
        '-', 'x.y', '12abc', 'NaN',
    ];
    const n = 1 + int(rng, 8);
    const parts = [];
    for (let i = 0; i < n; i++) parts.push(pick(rng, frags));
    return parts.join(pick(rng, [' ', '', '  ']));
}

function makeInvalidCondition(rng) {
    for (let attempt = 0; attempt < 120; attempt++) {
        let candidate;
        const roll = rng();
        if (roll < 0.5) {
            let tpl = pick(rng, INVALID_TEMPLATES);
            tpl = tpl.replace(/X/g, () => pickLeft(rng)).replace(/Y/g, () => pickLeft(rng));
            candidate = tpl;
        } else if (roll < 0.8) {
            const base = makeValidCondition(rng);
            candidate = mutateToInvalid(rng, base);
        } else {
            candidate = randomJunk(rng);
        }
        if (!parseOk(candidate)) return candidate;
    }
    return 'a >';
}

const HANDCRAFTED_VALID_STRINGS = [
    'a > 1e-3', 'a > 1e+3', 'a > 1e', 'a > 1e+', 'a > 1e-', 'a > .5', 'a > 1.',
    'a > 0.5', 'a > -0.5', 'a > -0', 'a > 0', 'a > 00.5', 'a > -01', 'a > E-3',
    'a > 1E-3', 'a > 1e400', 'a > 1e-400', 'a > 0x10', 'a > 1_0', 'a > 12abc',
    'a > -1-2', 'a > 1.5', 'a > 619768206561690.2', 'a > 1e21', 'a > 1e-7',
    "a == ''", "a == ' x '", "a == 'x\\ny'", "a == 'flap'", "a == 'fourmeme'",
    "a == 'market_maker_regular_pit'", "a == 'normal'", 'a IS NULL', 'a is null',
    'a IS NOT NULL', 'a is not null', 'a Is Not Null', 'a ISNULL', 'a ISNOTNULL',
    'a=1', 'a = 1', 'a != 1', 'a>=1', 'a<=1', 'a<1', 'a>1', '(a > 1)', '((a > 1))',
    '(a > 1) AND (b < 2 OR c >= 3)', 'a > b', 'a == b', 'a.b.c > 1', '_a1 > 1',
    '12abc > 1', '0x10 > 1', '1_0 > 1', 'Infinity > 1', '-Infinity > 1', 'NaN > 1',
    'a > NaN', '1 == 1', 'a > zzz_unknown', 'a\t>\t1', 'a\nAND\nb > 1', '  a > 1  ',
    'a > 1\u00a0', 'cheatGrade == 0 OR cheatGrade IS NULL',
    // 长链 / 深嵌套 / 多运算符优先级（OPEN-11 边界内）
    Array.from({ length: 64 }, (_, i) => `k${i} > 1`).join(' AND '),
    Array.from({ length: 32 }, (_, i) => `k${i} < 100`).join(' OR '),
    '('.repeat(16) + 'a > 1' + ')'.repeat(16),
    Array.from({ length: 20 }, (_, i) => `(k${i} >= ${i} AND k${i} <= ${i + 100})`).join(' OR '),
];

const HANDCRAFTED_INVALID_STRINGS = [
    '', '   ', '\t\n', 'a >', '> 1', 'a =', 'a >=', 'a <=', 'a <', 'a ==', 'a !=',
    'a IS', 'a IS NOT', 'a IS NULLL', 'a IS NOT NULLL', 'a ISNOTNULL', 'a IS  NULL x',
    "a == 'abc", "a == '", "a == 'x\ny", 'a == "x"', 'a > "1"', "a == 'a'b'",
    'a === 1', 'a !== 1', 'a ! 1', 'a ++ 1', 'a <> 1', 'a =< 1', 'a => 1', 'a > = 1',
    'a > 1 b', 'a > 1 2', 'a > 1 )', '(a > 1', 'a > 1))', '()', '( )', '((a > 1)',
    'a > 1.2.3', 'a > 1..2', 'a > 1e', 'a > 1e+', 'a > 1e-', 'a > .', 'a > -', 'a > +',
    'a > --1', 'a > 1e++3', 'a && b', 'a || b', 'NOT a', '!a', 'a > (1)', '(a) > 1',
    'a > b > c', 'AND OR', 'AND a > 1', 'a > 1 AND', 'a > 1 OR', 'a AND (b > 1',
    'a > 1;', 'a > １', 'a > ١٢', 'a > 1 -> 2', 'a > 1 => 2', 'a > 1 # b',
];

const BASE_KEYS = Object.keys({
    a: 1, b: 2, c: 3, d: 0, g: 3, h: 2, x: -1, y: 0.5, age: 1.2, tokenAgeSec: 72,
    platform: 'flap', boughtByPointType: 'market_maker_regular_pit', lastExitKind: 'mm_exit',
    marketCap: 8.5, cheatGrade: 0, narrativeRating: null, actTotalBnb: 2.5,
    currentVsLaunchPct: 100, tradesPerSecSinceLaunch: 2.1, blockGapLe1Pct16: 85,
    bundle2WalletBnbSharePct: 65, firstBlockBuySupplyPct: 15, launchBundleClusterSharePct: 30,
    tradedBlkCount: 20, holdersExDust: 10, profitPercent: 5, chg5Pct: 0, holdDuration: 30,
    k0: 1, k1: 1, k2: 1, k3: 1, k4: 1, k5: 1, k6: 1, k7: 1,
}).sort();

// ─────────────────────────────────────────────────────────────────────────────
// 因子表 / knownKeys / availableFactorIds 构造（确定性）
// ─────────────────────────────────────────────────────────────────────────────

function makeFactors(rng, refKeys) {
    const entries = new Map();
    for (const k of refKeys) {
        if (rng() < 0.8) entries.set(k, pick(rng, VALUE_PALETTE));
    }
    const n = int(rng, 9); // 0..8 个随机键（490 真实键 + 合成键）
    for (let i = 0; i < n; i++) {
        const k = rng() < 0.7 ? pick(rng, REAL_KEY_POOL) : pick(rng, SYNTHETIC_KEYS);
        if (!entries.has(k)) entries.set(k, pick(rng, VALUE_PALETTE));
    }
    const useMap = rng() < 0.15;
    if (useMap) {
        const pairs = Array.from(entries.entries())
            .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
            .map(([k, v]) => [k, v]);
        return { $jsMap: pairs };
    }
    // 普通 Object 形态：若含原型链键则改用 Map 避免触发 OPEN-7 jsOnly
    for (const k of entries.keys()) {
        if (PROTO_KEYS.has(k)) {
            const pairs = Array.from(entries.entries())
                .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
                .map(([kk, v]) => [kk, v]);
            return { $jsMap: pairs };
        }
    }
    const out = {};
    for (const k of sortStrings(Array.from(entries.keys()))) {
        enc.setOwn(out, k, entries.get(k));
    }
    return out;
}

function makeKnownKeys(rng, refKeys) {
    const roll = rng();
    if (roll < 0.35) return null;
    if (roll < 0.5) return { $jsSet: [] };
    const ks = new Set();
    for (const k of refKeys) if (rng() < 0.75) ks.add(k);
    if (rng() < 0.3) ks.add(pick(rng, ['zz_known_not_in_factors', 'a', 'b']));
    return { $jsSet: sortStrings(ks) };
}

function makeAvailable(rng, refKeys) {
    if (rng() < 0.18) return undefined; // 缺省 → JS 默认 new Set()
    const ks = new Set();
    for (const k of refKeys) if (rng() < 0.8) ks.add(k);
    const extra = int(rng, 5);
    for (let i = 0; i < extra; i++) ks.add(rng() < 0.5 ? pick(rng, REAL_KEY_POOL) : pick(rng, SYNTHETIC_KEYS));
    return { $jsSet: sortStrings(ks) };
}

// ─────────────────────────────────────────────────────────────────────────────
// 用例构建
// ─────────────────────────────────────────────────────────────────────────────

let caseSeq = 0;
function nextId(prefix) {
    caseSeq += 1;
    return `${prefix}:${String(caseSeq).padStart(5, '0')}`;
}

function buildStringCase(rng, condition, meta) {
    const ok = parseOk(condition);
    const keys = ok ? referencedKeys(condition) : [];
    const factors = makeFactors(rng, keys);
    const known = makeKnownKeys(rng, keys);
    const avail = makeAvailable(rng, keys);
    const input = {
        condition,
        conditionKind: 'string',
        factors,
        knownKeys: known,
    };
    if (avail !== undefined) input.availableFactorIds = avail;
    const group = ok ? 'valid' : 'invalid';
    if (meta.group && meta.group !== group) {
        throw new Error(`生成器自检失败: 期望 ${meta.group} 实得 ${group}, condition=${JSON.stringify(condition)}`);
    }
    return {
        id: meta.id || nextId('CE-FUZZ'),
        group,
        source: meta.source || 'random',
        note: meta.note || null,
        conditionKind: 'string',
        parsedOk: ok,
        protoObject: false,
        knownKeysNonSetTruthy: false,
        availableNonSet: false,
        input,
    };
}

function buildSpecialCases() {
    const list = [];
    const add = (opts) => {
        const {
            condition, conditionKind, factors, includedFactors = true,
            knownKeys, includedKnown = false,
            availableFactorIds, includedAvail = false,
            protoObject = false, knownKeysNonSetTruthy, availableNonSet,
            note,
        } = opts;
        const input = {
            condition: enc.encodeValue(condition),
            conditionKind,
        };
        if (includedFactors) input.factors = enc.encodeValue(factors);
        if (includedKnown) input.knownKeys = enc.encodeValue(knownKeys);
        if (includedAvail) input.availableFactorIds = enc.encodeValue(availableFactorIds);
        let nonSetKnown = false;
        if (includedKnown) {
            const k = knownKeys;
            const isSet = k instanceof Set;
            nonSetKnown = !!k && !isSet;
        }
        let nonSetAvail = false;
        if (includedAvail) {
            const av = availableFactorIds;
            if (av !== undefined && av !== null && !(av instanceof Set)) nonSetAvail = true;
        }
        const parsedOk = conditionKind === 'string' ? parseOk(condition) : null;
        list.push({
            id: nextId('CE-HAND'),
            group: conditionKind === 'string' && parsedOk === false ? 'invalid' : 'valid',
            source: 'handcrafted',
            note: note || null,
            conditionKind,
            parsedOk,
            protoObject,
            knownKeysNonSetTruthy: knownKeysNonSetTruthy !== undefined ? knownKeysNonSetTruthy : nonSetKnown,
            availableNonSet: availableNonSet !== undefined ? availableNonSet : nonSetAvail,
            input,
        });
    };

    // 1) factors 特殊值 / null / undefined / 原始类型 / Map
    const strCases = [
        ['a > 1', null, 'factors=null (T1/T2 TypeError)'],
        ['a IS NULL', null, 'factors=null'],
        ['1 == 1 AND a > 1', null, 'factors=null 短路'],
        ['1 == 2 AND a > 1', null, 'factors=null 短路'],
        ['a > 1', undefined, 'factors=undefined'],
        ['a > 1', 5, 'factors=number'],
        ['a > 1', 'abc', 'factors=string'],
        ['a > 1', true, 'factors=boolean'],
        ['a > 1', [1, 2], 'factors=array'],
        ['length > 1', [1, 2, 3], 'factors=array length 属性'],
        ['a > 1', new Map([['a', 2]]), 'factors=Map'],
        ['a > 1', new Map([['a', 1]]), 'factors=Map false'],
        ['a IS NULL', new Map(), 'factors=Map missing'],
        ['a > 1 AND b < 2', null, 'factors=null 复合'],
    ];
    for (const [cond, factors, note] of strCases) {
        add({ condition: cond, conditionKind: 'string', factors, includedFactors: true, note });
    }

    // 2) condition 特殊 raw 值
    const rawValues = [
        null, undefined, 123, 0, -0, true, false, NaN, Infinity, -Infinity,
        [], [1, 2], {}, new Map([['a', 1]]), new Set(['a']),
    ];
    for (const raw of rawValues) {
        add({ condition: raw, conditionKind: 'raw', factors: { a: 1, b: 2 }, includedFactors: true, note: `raw condition ${String(raw)}` });
    }
    add({ condition: '', conditionKind: 'string', factors: { a: 1 }, includedFactors: true, note: 'empty string' });
    add({ condition: '   ', conditionKind: 'string', factors: { a: 1 }, includedFactors: true, note: 'whitespace string' });

    // 3) 手构 AST（含特殊 operand / 缺失字段 / 未知类型 / 大数 ToString）
    const asts = [
        { type: 'COMPARISON', operator: '>', left: 'a', right: 2 },
        { type: 'COMPARISON', operator: '==', left: 'a', right: 'foo', rightString: true },
        { type: 'COMPARISON', operator: '==', left: 'a', right: '5', rightString: true },
        { type: 'COMPARISON', operator: '==', left: 'a', right: '5', rightString: 1 },
        { type: 'COMPARISON', operator: '>', left: 'a' },
        { type: 'COMPARISON', operator: true, left: 'a', right: 2 },
        { type: 'COMPARISON', operator: '>', left: 619768206561690.2, right: 1 },
        { type: 'COMPARISON', operator: '>', left: '12abc', right: '1' },
        { type: 'COMPARISON', operator: '>', left: 5, right: 1 },
        { type: 'COMPARISON', operator: '>', left: 'a', right: true },
        { type: 'IS_NULL', operand: 'a' },
        { type: 'IS_NULL', operand: undefined },
        { type: 'IS_NULL', operand: null },
        { type: 'IS_NULL', operand: 5 },
        { type: 'IS_NULL', operand: 619768206561690.2 },
        { type: 'IS_NULL', operand: true },
        { type: 'IS_NULL', operand: [] },
        { type: 'IS_NULL', operand: {} },
        { type: 'IS_NULL', operand: new Map() },
        { type: 'IS_NOT_NULL', operand: 'a' },
        { type: 'AND', left: { type: 'IS_NULL', operand: 'a' }, right: { type: 'COMPARISON', operator: '>', left: 'a', right: 1 } },
        { type: 'OR', left: { type: 'IS_NULL', operand: 'a' }, right: { type: 'COMPARISON', operator: '==', left: 'a', right: 'x', rightString: true } },
        { type: 'AND', left: { type: 'IS_NULL', operand: 'a' }, right: null },
        { type: 'NOPE' },
        { type: 'AND' },
        { type: 'IS_NULL' },
    ];
    for (let i = 0; i < asts.length; i++) {
        add({ condition: asts[i], conditionKind: 'ast', factors: { a: 2, b: 1, true: 'x', 'true': 'y' }, includedFactors: true, note: `hand AST #${i}` });
    }
    const deepAst = { type: 'AND', left: { type: 'OR', left: { type: 'IS_NULL', operand: 'a' }, right: { type: 'COMPARISON', operator: '>', left: 'a', right: 1 } }, right: { type: 'IS_NOT_NULL', operand: 'b' } };
    add({ condition: deepAst, conditionKind: 'ast', factors: { a: 2, b: null }, includedFactors: true, note: 'hand AST nested' });

    // 4) knownKeys 特殊值（T3 非 Set truthy 为 jsOnly；null/Set/falsy 参与比较）
    const knownCases = [
        { knownKeys: null, note: 'knownKeys=null', jsOnly: false },
        { knownKeys: undefined, included: true, note: 'knownKeys=undefined', jsOnly: false },
        { knownKeys: new Set(), note: 'knownKeys=empty Set', jsOnly: false },
        { knownKeys: new Set(['a']), note: 'knownKeys=Set[a]', jsOnly: false },
        { knownKeys: new Set(['b']), note: 'knownKeys=Set[b]', jsOnly: false },
        { knownKeys: new Set([true]), note: 'knownKeys=Set[true]', jsOnly: false },
        { knownKeys: new Set([1]), note: 'knownKeys=Set[1]', jsOnly: false },
        { knownKeys: 0, included: true, note: 'knownKeys=0 falsy', jsOnly: false },
        { knownKeys: -0, included: true, note: 'knownKeys=-0 falsy', jsOnly: false },
        { knownKeys: false, included: true, note: 'knownKeys=false falsy', jsOnly: false },
        { knownKeys: '', included: true, note: 'knownKeys="" falsy', jsOnly: false },
        { knownKeys: ['a'], included: true, note: 'knownKeys=array (T3 jsOnly)', jsOnly: true },
        { knownKeys: 5, included: true, note: 'knownKeys=5 (T3 jsOnly)', jsOnly: true },
        { knownKeys: 'a', included: true, note: 'knownKeys="a" (T3 jsOnly)', jsOnly: true },
        { knownKeys: {}, included: true, note: 'knownKeys={} (T3 jsOnly)', jsOnly: true },
        { knownKeys: new Map([['a', 1]]), included: true, note: 'knownKeys=Map (T3 jsOnly)', jsOnly: true },
    ];
    for (const kc of knownCases) {
        add({
            condition: 'a > 1', conditionKind: 'string',
            factors: { a: 2 }, includedFactors: true,
            knownKeys: kc.knownKeys, includedKnown: kc.included !== undefined ? kc.included : true,
            knownKeysNonSetTruthy: kc.jsOnly,
            note: kc.note,
        });
    }

    // 5) availableFactorIds 特殊值（null=T4 必过；非 Set=T5 jsOnly）
    const availCases = [
        { included: false, note: 'availableFactorIds 缺省' },
        { avail: undefined, included: true, note: 'availableFactorIds=undefined' },
        { avail: null, included: true, note: 'availableFactorIds=null (T4)' },
        { avail: new Set(['a']), included: true, note: 'availableFactorIds=Set[a]' },
        { avail: new Set(), included: true, note: 'availableFactorIds=empty' },
        { avail: ['a'], included: true, note: 'availableFactorIds=array (T5 jsOnly)' },
        { avail: 5, included: true, note: 'availableFactorIds=5 (T5 jsOnly)' },
        { avail: 'a', included: true, note: 'availableFactorIds="a" (T5 jsOnly)' },
        { avail: {}, included: true, note: 'availableFactorIds={} (T5 jsOnly)' },
        { avail: new Map([['a', true]]), included: true, note: 'availableFactorIds=Map (T5 jsOnly)' },
    ];
    for (const ac of availCases) {
        add({
            condition: 'a > 1', conditionKind: 'string',
            factors: { a: 2 }, includedFactors: true,
            availableFactorIds: ac.avail, includedAvail: ac.included,
            availableNonSet: ac.included && ac.avail != null && !(ac.avail instanceof Set),
            note: ac.note,
        });
    }
    // validateCondition 非 AST raw 入参（OPEN-8 jsOnly：opJsOnly 按 conditionKind=raw 跳过）
    add({ condition: 'unknownVar > 1', conditionKind: 'raw', factors: {}, includedFactors: true, availableFactorIds: new Set(), includedAvail: true, note: 'validate raw non-AST (OPEN-8 jsOnly)' });
    add({ condition: null, conditionKind: 'raw', factors: {}, includedFactors: true, availableFactorIds: new Set(), includedAvail: true, note: 'validate raw null (OPEN-8 jsOnly)' });
    add({ condition: 123, conditionKind: 'raw', factors: {}, includedFactors: true, availableFactorIds: new Set(), includedAvail: true, note: 'validate raw number (OPEN-8 jsOnly)' });

    // 6) 重复未知键 / 字符串字面量校验
    add({ condition: 'zzz > 1 AND zzz < 2', conditionKind: 'string', factors: {}, includedFactors: true, availableFactorIds: new Set(), includedAvail: true, note: 'duplicate unknown key' });
    add({ condition: "a == 'foo bar'", conditionKind: 'string', factors: { a: 'foo bar' }, includedFactors: true, availableFactorIds: new Set(['a']), includedAvail: true, note: 'string literal validate' });

    // 7) Object 原型链查表（OPEN-7 jsOnly）+ Map 对照（必须通过）
    for (const cond of ['toString IS NULL', 'constructor IS NOT NULL', 'a == valueOf', 'hasOwnProperty > 1']) {
        add({ condition: cond, conditionKind: 'string', factors: { a: 1 }, includedFactors: true, protoObject: true, note: 'proto-object (OPEN-7 jsOnly)' });
        add({ condition: cond, conditionKind: 'string', factors: new Map([['a', 1], ['toString', 'x']]), includedFactors: true, note: 'proto-map must pass' });
    }

    return list;
}

// ─────────────────────────────────────────────────────────────────────────────
// ops 选择 / jsOnly 规则 / JS oracle
// ─────────────────────────────────────────────────────────────────────────────

const STRING_VALID_OPS = [
    'parseCondition', 'validateCondition', 'collectFactorKeys',
    'extractBuyRangeFromCondition', 'evaluate', 'evaluateTri', 'evaluateTriRef',
    'evaluateWithScore',
];
const STRING_INVALID_OPS = [
    'parseCondition', 'validateCondition', 'collectFactorKeys',
    'extractBuyRangeFromCondition', 'evaluate', 'evaluateTri', 'evaluateTriRef',
];
const AST_OPS = [
    'parseCondition', 'validateCondition', 'collectFactorKeys',
    'extractBuyRangeFromCondition', 'evaluate', 'evaluateNode', 'evaluateTri',
    'evaluateTriRef',
];
const RAW_OPS = [
    'parseCondition', 'collectFactorKeys', 'extractBuyRangeFromCondition',
    'evaluate', 'evaluateNode', 'evaluateTri', 'evaluateTriRef',
];
const FACTOR_READ_OPS = new Set([
    'evaluate', 'evaluateNode', 'evaluateTri', 'evaluateTriRef', 'evaluateWithScore',
]);

function opsForCase(c) {
    if (c.conditionKind === 'string') {
        return c.parsedOk ? STRING_VALID_OPS : STRING_INVALID_OPS;
    }
    if (c.conditionKind === 'ast') return AST_OPS;
    return RAW_OPS;
}

function opJsOnlyReason(c, op) {
    if (c.jsOnly) return c.jsOnlyReason || 'case jsOnly';
    if (c.protoObject && FACTOR_READ_OPS.has(op)) {
        return 'OPEN-7 Object 原型链查表（jsOnly）';
    }
    if (op === 'validateCondition') {
        if (c.conditionKind === 'raw') return 'OPEN-8 validateCondition 非 AST 入参（jsOnly）';
        if (c.availableNonSet) return 'T5 非 Set availableFactorIds（jsOnly）';
    }
    if ((op === 'evaluateTri' || op === 'evaluateTriRef') && c.knownKeysNonSetTruthy) {
        return 'T3 非 Set knownKeys（jsOnly）';
    }
    return null;
}


// JS 侧三值递归对拍维度（spec §3.4）：knownKeys truthy 时 evaluateTri 与
// 私有 `_evaluateNodeTri` 必须逐位一致（Object.is）；falsy knownKeys 的
// 已录分叉（KNOWN_JS_DIVERGENCE）不做断言，改由 evaluateTriRef op 对拍
// JS 递归结果与 Rust 递归实现。
function checkTriRecursiveOracle(c, input) {
    if (c.conditionKind !== 'string' && c.conditionKind !== 'ast') return { checked: false };
    const decodedKnown = Object.prototype.hasOwnProperty.call(input, 'knownKeys')
        ? enc.decodeValue(input.knownKeys)
        : null;
    if (!decodedKnown) return { checked: false };
    if (!(decodedKnown instanceof Set) && !(typeof decodedKnown === 'object' && decodedKnown !== null && typeof decodedKnown.has === 'function')) {
        return { checked: false };
    }
    const condValue = enc.decodeValue(input.condition);
    const factors = Object.prototype.hasOwnProperty.call(input, 'factors')
        ? enc.decodeValue(input.factors)
        : undefined;
    const ce = new ConditionEvaluator();
    let ast;
    if (typeof condValue === 'string') {
        try {
            ast = ce.parseCondition(condValue);
        } catch {
            // 字符串语法错：evaluateTri 与 _evaluateNodeTri 均在 parse 阶段抛出同一错误，
            // 递归对拍维度不适用（由 evaluateTri op 的错误编码对拍覆盖）。
            return { checked: false };
        }
    } else {
        ast = condValue;
    }
    let a;
    let b;
    try {
        a = ce.evaluateTri(condValue, factors, decodedKnown);
    } catch (e) {
        try {
            ce._evaluateNodeTri(ast, factors, decodedKnown);
            return { checked: true, ok: false, reason: `evaluateTri throw only: ${e && e.message}` };
        } catch (e2) {
            const ok = String(e && e.message) === String(e2 && e2.message);
            return ok ? { checked: true, ok: true } : { checked: true, ok: false, reason: `throw message mismatch: ${e && e.message} vs ${e2 && e2.message}` };
        }
    }
    try {
        b = ce._evaluateNodeTri(ast, factors, decodedKnown);
    } catch (e) {
        return { checked: true, ok: false, reason: `_evaluateNodeTri throw only: ${e && e.message}` };
    }
    return Object.is(a, b) ? { checked: true, ok: true } : { checked: true, ok: false, reason: `Object.is mismatch: ${a} vs ${b}` };
}

function jsOracle(op, input) {
    if (op === 'evaluateTri') {
        const r = runOp('evaluateTri', input);
        if (r && r.$jsThrow) return r;
        return { tri: r.tri };
    }
    return runOp(op, input);
}

// ─────────────────────────────────────────────────────────────────────────────
// 语料生成（exact N cases）
// ─────────────────────────────────────────────────────────────────────────────

function generateCases({ cases, seed, mode }) {
    const rng = mulberry32(Number(seed) >>> 0);
    caseSeq = 0;
    const out = [];
    const add = (c) => {
        if (out.length < cases) out.push(c);
    };

    if (mode === 'mixed') {
        for (const sc of buildSpecialCases()) add(sc);
    }
    if (mode !== 'invalid') {
        for (const rc of loadRealConditions()) {
            if (out.length >= cases) break;
            if (!parseOk(rc.condition)) continue;
            add(buildStringCase(rng, rc.condition, {
                id: nextId('CE-REAL'),
                source: `real:${rc.source}:${rc.id}`,
                group: 'valid',
            }));
        }
        for (const s of HANDCRAFTED_VALID_STRINGS) {
            if (out.length >= cases) break;
            if (!parseOk(s)) continue;
            add(buildStringCase(rng, s, {
                id: nextId('CE-HAND'),
                source: 'handcrafted',
                group: 'valid',
            }));
        }
    }
    if (mode !== 'valid') {
        for (const s of HANDCRAFTED_INVALID_STRINGS) {
            if (out.length >= cases) break;
            if (parseOk(s)) continue;
            add(buildStringCase(rng, s, {
                id: nextId('CE-HAND'),
                source: 'handcrafted',
                group: 'invalid',
            }));
        }
    }

    while (out.length < cases) {
        let group;
        if (mode === 'valid') group = 'valid';
        else if (mode === 'invalid') group = 'invalid';
        else group = rng() < 0.55 ? 'valid' : 'invalid';
        const cond = group === 'valid' ? makeValidCondition(rng) : makeInvalidCondition(rng);
        add(buildStringCase(rng, cond, { id: nextId('CE-FUZZ'), source: 'random', group }));
    }
    return out;
}

// benchmark 用：合法表达式语料（真实条件 + 随机）
function generateValidExpressions(count, seed) {
    const rng = mulberry32(Number(seed) >>> 0);
    const real = loadRealConditions().filter((r) => parseOk(r.condition)).map((r) => r.condition);
    const out = [];
    // 确定性轮转取真实条件（覆盖 pointType / sellPointType / pack leg / marketMaker）
    if (real.length > 0 && count > 0) {
        const take = Math.min(real.length, count);
        const step = real.length / take;
        for (let i = 0; i < take; i++) out.push(real[Math.floor(i * step) % real.length]);
    }
    while (out.length < count) out.push(makeValidCondition(rng));
    return out;
}

// benchmark 用：固定因子帧（同一批帧给 JS 与 Rust）
function generateBenchmarkFrames(count, seed) {
    const rng = mulberry32((Number(seed) ^ 0x9e3779b9) >>> 0);
    const refKeyPool = REAL_FACTOR_KEYS.filter((k) => !PROTO_KEYS.has(k));
    const baseKeys = sortStrings(new Set([
        ...BASE_KEYS,
        'cheatGrade', 'cheatUnhealthyGrades', 'cheatBlocked', 'boughtByPointType',
        'lastExitKind', 'platform', 'marketCap', 'currentVsLaunchPct', 'true',
    ]));
    const sampled = [];
    for (let i = 0; i < 30 && refKeyPool.length > 0; i++) {
        sampled.push(pick(rng, refKeyPool));
    }
    const keyPool = sortStrings(new Set([...baseKeys, ...sampled]));

    const frames = [];
    for (let f = 0; f < count; f++) {
        const obj = {};
        for (const k of keyPool) {
            const roll = rng();
            let v;
            if (roll < 0.08) v = null;
            else if (roll < 0.12) v = undefined;
            else if (roll < 0.2) v = rng() < 0.5;
            else if (k === 'platform') v = pick(rng, ['flap', 'fourmeme', '']);
            else if (k === 'boughtByPointType') v = pick(rng, ['normal', 'market_maker_regular_pit', 'mm_early_confirm', 'market_maker_late_pit']);
            else if (k === 'lastExitKind') v = pick(rng, ['mm_exit', 'hardStopLoss', 'stallClose', null]);
            else if (roll < 0.3) v = pick(rng, ['flap', 'fourmeme', '7', '', 'abc', 'normal']);
            else if (roll < 0.38) v = pick(rng, [NaN, Infinity, -Infinity, -0]);
            else v = Math.round((rng() * 200 - 20) * 100) / 100;
            enc.setOwn(obj, k, v);
        }
        frames.push({
            factors: obj,
            factorsEncoded: enc.encodeValue(obj),
            knownKeys: null,
            knownKeysEncoded: null,
        });
    }
    return frames;
}

// ─────────────────────────────────────────────────────────────────────────────
// 运行 / 比较 / 报告
// ─────────────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
    const o = {
        module: null,
        cases: DEFAULT_CASES,
        seed: DEFAULT_SEED,
        mode: 'mixed',
        json: false,
        maxDiffs: DEFAULT_MAX_DIFFS,
        noBuild: false,
        help: false,
    };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const take = () => {
            if (i + 1 >= argv.length) throw new Error(`缺参数值: ${a}`);
            return argv[++i];
        };
        if (a === '--module') o.module = take();
        else if (a === '--cases') {
            o.cases = Number(take());
            if (!Number.isInteger(o.cases) || o.cases < 1) throw new Error('--cases 必须是正整数');
        } else if (a === '--seed') {
            const n = Number(take());
            if (!Number.isFinite(n)) throw new Error('--seed 必须是数字');
            o.seed = n;
        } else if (a === '--only-valid') o.mode = 'valid';
        else if (a === '--only-invalid') o.mode = 'invalid';
        else if (a === '--mixed') o.mode = 'mixed';
        else if (a === '--json') o.json = true;
        else if (a === '--max-diffs') {
            o.maxDiffs = Number(take());
            if (!Number.isInteger(o.maxDiffs) || o.maxDiffs < 1) throw new Error('--max-diffs 必须是正整数');
        } else if (a === '--no-build') o.noBuild = true;
        else if (a === '--help' || a === '-h') o.help = true;
        else throw new Error(`未知参数: ${a}`);
    }
    return o;
}

function usage() {
    console.log('用法: node scripts/rust-parity/fuzz.cjs --module strategy.condition [--cases 10000] [--seed 20261224] [--only-valid|--only-invalid|--mixed] [--json] [--max-diffs 10] [--no-build]');
    console.log('零 DB 零网络；JS oracle（真实 ConditionEvaluator）↔ Rust CLI（richer parity condition）差分对拍。');
    console.log('退出码: 0=PASS 1=DIFF 2=用法/构建/驱动错误');
}

function main(argv) {
    let opts;
    try {
        opts = parseArgs(argv);
    } catch (e) {
        console.error('FATAL ' + e.message);
        usage();
        return 2;
    }
    if (opts.help) {
        usage();
        return 0;
    }
    if (!opts.module) {
        console.error('缺 --module（当前支持 strategy.condition）');
        usage();
        return 2;
    }
    if (opts.module !== 'strategy.condition') {
        console.error(`不支持的 --module ${JSON.stringify(opts.module)}（当前支持 strategy.condition）`);
        return 2;
    }

    let cli;
    try {
        cli = require(path.join(ROOT, 'scripts/rust-parity/condition-parity-cli.cjs'));
        const resolved = cli.resolveCli({ noBuild: opts.noBuild });
        if (!opts.json) console.log(`[fuzz] CLI=${resolved.bin} (${resolved.source}${resolved.built && resolved.source !== 'built' ? ', built' : ''})`);
    } catch (e) {
        console.error('FATAL ' + (e && e.message || e));
        return 2;
    }

    const t0 = Date.now();
    const cases = generateCases({ cases: opts.cases, seed: opts.seed, mode: opts.mode });

    // 展开 op 记录
    const opStates = [];
    const rustCases = [];
    for (const c of cases) {
        for (const op of opsForCase(c)) {
            const jsOnlyReason = opJsOnlyReason(c, op);
            const opId = `${c.id}:${op}`;
            const st = { opId, caseObj: c, op, jsOnlyReason, rustCase: null };
            opStates.push(st);
            if (!jsOnlyReason) {
                const rc = { id: opId, op, input: c.input };
                st.rustCase = rc;
                rustCases.push(rc);
            }
        }
    }

    let rustOut;
    try {
        rustOut = cli.runConditionCases(rustCases, { noBuild: opts.noBuild });
    } catch (e) {
        console.error('FATAL ' + (e && e.message || e));
        return 2;
    }

    const failures = [];
    const jsOnlyReasons = {};
    let opsCompared = 0;
    let opsJsOnly = 0;
    let casesWithFailure = new Set();
    let triRecursiveChecks = 0;
    let triRecursiveMismatches = 0;

    for (const st of opStates) {
        const c = st.caseObj;
        if (st.jsOnlyReason) {
            opsJsOnly += 1;
            jsOnlyReasons[st.jsOnlyReason] = (jsOnlyReasons[st.jsOnlyReason] || 0) + 1;
            // 仍跑 JS oracle 记录行为（不比较），确保 jsOnly 用例本身可运行
            try {
                jsOracle(st.op, c.input);
            } catch (e) {
                failures.push({
                    caseId: c.id, op: st.op, jsOnly: true,
                    reason: 'jsOnly JS oracle 异常',
                    error: e && e.message || String(e),
                    input: c.input,
                });
                casesWithFailure.add(c.id);
            }
            continue;
        }
        if (st.op === 'evaluateTri') {
            const rc = checkTriRecursiveOracle(c, c.input);
            if (rc.checked) {
                triRecursiveChecks += 1;
                if (!rc.ok) {
                    triRecursiveMismatches += 1;
                    opsCompared += 1;
                    failures.push({
                        caseId: c.id, op: 'evaluateTri:recursiveSelfCheck',
                        reason: 'JS evaluateTri 与 _evaluateNodeTri 递归对拍不一致',
                        error: rc.reason,
                        input: c.input,
                    });
                    casesWithFailure.add(c.id);
                    continue;
                }
            }
        }
        let jsRes;
        try {
            jsRes = jsOracle(st.op, c.input);
        } catch (e) {
            opsCompared += 1;
            failures.push({
                caseId: c.id, op: st.op,
                reason: 'JS oracle 异常',
                error: e && e.message || String(e),
                input: c.input,
            });
            casesWithFailure.add(c.id);
            continue;
        }
        const rec = rustOut.byId.get(st.opId);
        opsCompared += 1;
        if (!rec) {
            failures.push({ caseId: c.id, op: st.op, reason: '缺 Rust 输出', input: c.input });
            casesWithFailure.add(c.id);
            continue;
        }
        if (rec.error) {
            failures.push({
                caseId: c.id, op: st.op,
                reason: 'Rust harness error',
                error: rec.error,
                jsExpected: jsRes,
                input: c.input,
            });
            casesWithFailure.add(c.id);
            continue;
        }
        const diffs = compareJson(jsRes, rec.result, {
            absTol: 1e-9, relTol: 1e-9, maxDiffs: 5,
        });
        if (diffs.length > 0) {
            failures.push({
                caseId: c.id, op: st.op,
                group: c.group, source: c.source,
                conditionKind: c.conditionKind,
                jsExpected: jsRes,
                rustActual: rec.result,
                diffs,
                input: c.input,
            });
            casesWithFailure.add(c.id);
        }
    }

    const stats = {
        cases: cases.length,
        casesValid: cases.filter((c) => c.group === 'valid').length,
        casesInvalid: cases.filter((c) => c.group === 'invalid').length,
        casesSpecial: cases.filter((c) => c.source === 'handcrafted' && c.conditionKind !== 'string').length,
        casesReal: cases.filter((c) => String(c.source).startsWith('real:')).length,
        casesRandom: cases.filter((c) => c.source === 'random').length,
        opsTotal: opStates.length,
        opsCompared,
        opsJsOnlySkipped: opsJsOnly,
        triRecursiveChecks,
        triRecursiveMismatches,
        jsOnlyReasons,
        casesFailed: casesWithFailure.size,
        failures: failures.length,
        rustCliWallMs: rustOut.wallMs,
        elapsedMs: Date.now() - t0,
    };
    const pass = failures.length === 0;

    const failurePreview = failures.slice(0, opts.maxDiffs).map((f) => {
        const out = { ...f };
        if (f.input) out.inputBytes = Buffer.byteLength(JSON.stringify(f.input));
        return out;
    });
    let minimal = null;
    if (failures.length > 0) {
        const sorted = failures.slice().sort((a, b) =>
            JSON.stringify(a.input || {}).length - JSON.stringify(b.input || {}).length || (a.op < b.op ? -1 : 1));
        minimal = sorted[0];
    }

    const report = {
        module: opts.module,
        mode: opts.mode,
        seed: opts.seed,
        pass,
        stats,
        firstDiff: failures.length ? failures[0] : null,
        minimalCounterexample: minimal,
        diffsPreview: failurePreview,
        reproCommand: pass ? null : `node scripts/rust-parity/fuzz.cjs --module strategy.condition --cases ${opts.cases} --seed ${opts.seed} --${opts.mode === 'mixed' ? 'mixed' : opts.mode === 'valid' ? 'only-valid' : 'only-invalid'}`,
        bin: rustOut.bin,
        rustCliStatus: rustOut.status,
    };

    if (opts.json) {
        console.log(JSON.stringify(report, null, 1));
    } else {
        console.log(`[fuzz] module=${opts.module} mode=${opts.mode} seed=${opts.seed} cases=${cases.length} ` +
            `(valid=${stats.casesValid} invalid=${stats.casesInvalid} special=${stats.casesSpecial} real=${stats.casesReal} random=${stats.casesRandom})`);
        console.log(`[fuzz] ops=${stats.opsTotal} compared=${stats.opsCompared} jsOnlySkipped=${stats.opsJsOnlySkipped} ` +
            `rustCliWall=${stats.rustCliWallMs.toFixed(0)}ms elapsed=${stats.elapsedMs}ms`);
        if (opsJsOnly > 0) {
            const parts = Object.entries(jsOnlyReasons).map(([k, v]) => `${k}×${v}`);
            console.log(`[fuzz] jsOnly 跳过理由: ${parts.join('; ')}`);
        }
        if (pass) {
            console.log(`[fuzz] PASS ${cases.length}/${cases.length} cases, ${opsCompared}/${opsCompared} ops 全部一致`);
        } else {
            console.log(`[fuzz] FAIL casesFailed=${stats.casesFailed} failures=${failures.length}`);
            const f = failures[0];
            console.log(`[fuzz] 首个差异: case=${f.caseId} op=${f.op}${f.reason ? ' reason=' + f.reason : ''}`);
            if (f.input) console.log(`[fuzz] input: ${JSON.stringify(f.input).slice(0, 2000)}`);
            if (f.jsExpected !== undefined) console.log(`[fuzz] jsExpected: ${JSON.stringify(f.jsExpected).slice(0, 1000)}`);
            if (f.rustActual !== undefined) console.log(`[fuzz] rustActual: ${JSON.stringify(f.rustActual).slice(0, 1000)}`);
            if (f.diffs) console.log(`[fuzz] diffs: ${JSON.stringify(f.diffs).slice(0, 2000)}`);
            if (minimal) console.log(`[fuzz] 最少反例(最短 input) case=${minimal.caseId} op=${minimal.op} input=${JSON.stringify(minimal.input)}`);
            console.log(`[fuzz] 复现: --seed ${opts.seed} --cases ${opts.cases} --${opts.mode === 'mixed' ? 'mixed' : opts.mode === 'valid' ? 'only-valid' : 'only-invalid'}`);
        }
    }
    return pass ? 0 : 1;
}

if (require.main === module) {
    try {
        process.exitCode = main(process.argv.slice(2));
    } catch (e) {
        console.error('FATAL ' + (e && e.stack || e));
        process.exitCode = 2;
    }
}

module.exports = {
    DEFAULT_SEED,
    DEFAULT_CASES,
    mulberry32,
    REAL_FACTOR_KEYS,
    SYNTHETIC_KEYS,
    loadRealConditions,
    makeValidCondition,
    makeInvalidCondition,
    generateCases,
    generateValidExpressions,
    generateBenchmarkFrames,
    parseOk,
    referencedKeys,
    jsOracle,
    opsForCase,
    opJsOnlyReason,
    HANDCRAFTED_VALID_STRINGS,
    HANDCRAFTED_INVALID_STRINGS,
};
