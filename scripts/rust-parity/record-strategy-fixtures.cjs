#!/usr/bin/env node
// M1-T1 ConditionEvaluator JS oracle fixture 录制器（零 DB 零网络）。
// 产物：rust/fixtures/strategy/conditions/
//   - real-conditions.json   全部真实条件语料（29 pointType 含 inactive + 7 sellPointType + premise.confirmCondition + marketMaker buy/notBuy + 主包 62 腿）
//   - edge-syntax-eval.json  语法/求值/三值/校验/收集/提取/评分/缓存 边界用例
//   - fuzz-corpus.json       按 seed 确定性生成的合法条件表达式 + 结果快照
// 所有期望值由真实 require('src/strategies/ConditionEvaluator.js') 运行得出，不手写猜测。
// 用法：node scripts/rust-parity/record-strategy-fixtures.cjs [--fuzz-count 500] [--fuzz-seed 20261224] [--out-dir <dir>]
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const enc = require('./strategy-fixtures-encoding.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
const PT_ROUTER = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const SPT_ROUTER = require(path.join(ROOT, 'src/market-analysis/sell-point-type-router.js'));
const MM_TYPES = require(path.join(ROOT, 'src/market-analysis/market-maker-types.js'));
const DEPLOY = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));

const MODULE_NAME = 'richer-strategy.condition-evaluator';
const DEFAULT_OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'strategy', 'conditions');
const DEFAULT_FUZZ_COUNT = 500;
const DEFAULT_FUZZ_SEED = 20261224;

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

function hasOwn(o, k) {
    return Object.prototype.hasOwnProperty.call(o, k);
}

function capture(fn) {
    try {
        return { ok: true, value: fn() };
    } catch (e) {
        return { ok: false, error: e };
    }
}

function ownRecord(entries) {
    const o = {};
    for (const [k, v] of entries) enc.setOwn(o, k, v);
    return o;
}

function gitHead() {
    try {
        return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    } catch {
        return null;
    }
}

function sourceDigests() {
    const files = [
        'src/strategies/ConditionEvaluator.js',
        'src/market-analysis/point-type-router.js',
        'src/market-analysis/sell-point-type-router.js',
        'src/market-analysis/market-maker-types.js',
        'scripts/deploy-trading-strategy.cjs',
        'scripts/rust-parity/strategy-fixtures-encoding.cjs',
        'docs/rust-migration/pointtype-arm-matrix.json',
    ];
    const out = {};
    for (const f of files) {
        const p = path.join(ROOT, f);
        if (fs.existsSync(p)) out[f] = enc.fileSha256(p);
    }
    return out;
}

function loadMatrix() {
    const p = path.join(ROOT, 'docs/rust-migration/pointtype-arm-matrix.json');
    return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function sortStrings(arr) {
    return Array.from(arr).sort();
}

const KNOWN_JS_DIVERGENCE_NOTE = {
    id: 'evaluateTri-compiled-vs-evaluateNodeTri-knownKeys-falsy',
    summary: 'JS 基线实测：_evaluateNodeTri/_getOperandTri 在 knownKeys 为 falsy（null/undefined）时把因子操作数视为 UNKNOWN（返回 null），而公开 evaluateTri（_compileTriOperand）按 spec §2.3.1 视为不过滤（全 known）；两者仅在 knownKeys falsy 且条件引用因子键时不一致（E1 单测只随机 truthy Set 故未暴露）。',
    example: {
        condition: 'a > 1',
        factors: { a: 2 },
        knownKeys: null,
        evaluateTri: true,
        evaluate: true,
        evaluateNodeTri: null,
    },
    fixtureContract: '所有 fixture 的测试期望以公开 evaluateTri 为准（expect.tri / frame.evaluateTri / expect.evaluateTri）；递归 `_evaluateNodeTri` 当且仅当实测与 evaluateTri 逐位一致时写 triRef / evaluateTriRef，不一致时把实际观测值写入 triRefObserved / evaluateTriRefObserved 供 Lead 裁定（不要求 Rust 复刻该私有实现分叉；Rust 递归参考实现应对齐公开 evaluateTri 语义）。',
};

const ENCODING_SCHEMA_NOTE = {
    $jsNumber: '{"$jsNumber":"NaN"|"Infinity"|"-Infinity"|"-0"}',
    $jsUndefined: '{"$jsUndefined":true}',
    $jsMap: '{"$jsMap":[[key,value],...]}（按插入序构造 Map；键/值递归解码）',
    $jsSet: '{"$jsSet":[value,...]}（仅 knownKeys / availableFactorIds）',
    $jsThrow: '{"$jsThrow":{"name":"Error"|"TypeError","message":"<exact JS Error.message>"}}（仅期望输出）',
};

const INPUT_SEMANTICS_NOTE = {
    conditionKind: {
        string: 'condition 解码为 JS 字符串，原样传入（parseCondition/evaluate/evaluateTri/collectFactorKeys/extractBuyRangeFromCondition/evaluateWithScore 自行解析）。',
        ast: 'condition 解码为手构 AST 对象，原样传入（不经 parseCondition；仅 validateCondition 直接消费，evaluate/evaluateTri/collect/extract 按 AST 消费）。',
        raw: 'condition 解码为任意 JS 值并原样传入（parseCondition 非字符串拒绝、evaluate/collect/extract 非字符串输入、validateCondition 未解析字符串、evaluateWithScore 非字符串抛错）。',
        inferred: '缺省时按 typeof condition === "string" ? "string" : "ast" 推断。',
    },
    factors: '缺省或 {"$jsUndefined":true} -> JS undefined；null -> null；普通对象 -> JS 普通对象（保留 Object.prototype；值为 $jsUndefined 时为自有键且值 undefined）；$jsMap -> JS Map。',
    knownKeys: '缺省或 null -> JS null（全 known）；$jsSet -> JS Set（原始值 .has，不做字符串强转）；其它（数组/数字/字符串/对象）原样传入（TypeError T3 用例）；$jsUndefined -> undefined。',
    availableFactorIds: '缺省 -> 不传（JS 默认参数 new Set()）；$jsUndefined -> 显式 undefined（默认参数生效）；$jsSet -> Set；null -> null（T4）；其它（数组等）原样传入（T5 用例）。',
};

// ---------------------------------------------------------------------------
// 通用 op 执行（单个 op 的 JS oracle）
// ---------------------------------------------------------------------------

function condOf(input) {
    const decoded = hasOwn(input, 'condition') ? enc.decodeValue(input.condition) : undefined;
    const kind = input.conditionKind || (typeof decoded === 'string' ? 'string' : 'ast');
    return { kind, value: decoded };
}

function runCacheSemantics(input) {
    const first = enc.decodeValue(input.first);
    const second = enc.decodeValue(input.second);
    const third = enc.decodeValue(input.third);
    const broken = enc.decodeValue(input.broken);
    const factors = enc.decodeValue(input.factors);
    const ce = new ConditionEvaluator();
    const ast1 = ce.parseCondition(first);
    const ast2 = ce.parseCondition(second);
    const ast3 = ce.parseCondition(third);
    const sameRefFirstSecond = ast1 === ast2;
    const sameRefFirstThird = ast1 === ast3;
    const triBefore = ce.evaluateTri(ast1, factors, null);
    ce.clearCache();
    const ast4 = ce.parseCondition(first);
    const sameRefAfterClear = ast4 === ast1;
    const triAfterClearOldAst = ce.evaluateTri(ast1, factors, null);
    const triAfterClearNewAst = ce.evaluateTri(ast4, factors, null);
    const ce2 = new ConditionEvaluator();
    const e1 = capture(() => ce2.parseCondition(broken));
    const e2 = capture(() => ce2.parseCondition(broken));
    const brokenError = e1.ok ? null : enc.encodeThrow(e1.error);
    const brokenSecondSameError = !e1.ok && !e2.ok && enc.encodedEqual(enc.encodeThrow(e1.error), enc.encodeThrow(e2.error));
    return {
        sameRefFirstSecond,
        sameRefFirstThird,
        astFirst: enc.encodeValue(ast1),
        secondAst: enc.encodeValue(ast2),
        triBeforeClear: enc.encodeValue(triBefore),
        sameRefAfterClear,
        astAfterClear: enc.encodeValue(ast4),
        astAfterClearEqualsBefore: enc.encodedEqual(enc.encodeValue(ast1), enc.encodeValue(ast4)),
        triAfterClearOldAst: enc.encodeValue(triAfterClearOldAst),
        triAfterClearNewAst: enc.encodeValue(triAfterClearNewAst),
        brokenBothThrow: !e1.ok && !e2.ok,
        brokenSecondSameError,
        brokenError: brokenError || undefined,
    };
}

function runClearCache(input) {
    const condition = enc.decodeValue(input.condition);
    const factors = hasOwn(input, 'factors') ? enc.decodeValue(input.factors) : undefined;
    const ce = new ConditionEvaluator();
    const ast1 = ce.parseCondition(condition);
    const ast2 = ce.parseCondition(condition);
    const sameRefBefore = ast1 === ast2;
    const triBefore = ce.evaluateTri(ast1, factors, null);
    const evalBefore = ce.evaluate(condition, factors);
    ce.clearCache();
    const ast3 = ce.parseCondition(condition);
    const sameRefAfterClear = ast3 === ast1;
    const astAfterEqualsBefore = enc.encodedEqual(enc.encodeValue(ast1), enc.encodeValue(ast3));
    const evalAfter = ce.evaluate(condition, factors);
    const triAfterOldAst = ce.evaluateTri(ast1, factors, null);
    const triAfterNewAst = ce.evaluateTri(ast3, factors, null);
    return {
        sameRefBefore,
        sameRefAfterClear,
        astBefore: enc.encodeValue(ast1),
        astAfterClear: enc.encodeValue(ast3),
        astAfterEqualsBefore,
        evaluateBefore: enc.encodeValue(evalBefore),
        evaluateAfterClear: enc.encodeValue(evalAfter),
        triBeforeClear: enc.encodeValue(triBefore),
        triAfterClearOldAst: enc.encodeValue(triAfterOldAst),
        triAfterClearNewAst: enc.encodeValue(triAfterNewAst),
    };
}

function runOp(op, input) {
    const ce = new ConditionEvaluator();
    const { kind, value: condValue } = condOf(input);
    const factors = hasOwn(input, 'factors') ? enc.decodeValue(input.factors) : undefined;
    const knownKeys = hasOwn(input, 'knownKeys') ? enc.decodeValue(input.knownKeys) : null;
    const astForTri = () => {
        if (typeof condValue !== 'string') return condValue;
        return ce.parseCondition(condValue);
    };
    switch (op) {
        case 'parseCondition': {
            const r = capture(() => ce.parseCondition(condValue));
            return r.ok ? { ast: enc.encodeValue(r.value) } : enc.encodeThrow(r.error);
        }
        case 'evaluate': {
            const r = capture(() => ce.evaluate(condValue, factors));
            return r.ok ? { value: enc.encodeValue(r.value) } : enc.encodeThrow(r.error);
        }
        case 'evaluateNode': {
            const r = capture(() => ce._evaluateNode(condValue, factors));
            return r.ok ? { value: enc.encodeValue(r.value) } : enc.encodeThrow(r.error);
        }
        case 'evaluateTri': {
            let ast;
            if (typeof condValue === 'string') {
                const pr = capture(() => ce.parseCondition(condValue));
                if (!pr.ok) return enc.encodeThrow(pr.error);
                ast = pr.value;
            } else {
                ast = condValue;
            }
            const triR = capture(() => ce.evaluateTri(condValue, factors, knownKeys));
            const refR = capture(() => ce._evaluateNodeTri(ast, factors, knownKeys));
            if (!triR.ok) {
                if (knownKeys) {
                    const a = enc.encodeThrow(triR.error);
                    const b = refR.ok ? null : enc.encodeThrow(refR.error);
                    if (!b || !enc.encodedEqual(a, b)) {
                        throw new Error(`oracle 自检失败: evaluateTri 与 _evaluateNodeTri 抛错不一致 input=${JSON.stringify(input)}`);
                    }
                }
                return enc.encodeThrow(triR.error);
            }
            const triEnc = enc.encodeValue(triR.value);
            const out = { tri: triEnc };
            if (refR.ok) {
                const refEnc = enc.encodeValue(refR.value);
                if (enc.encodedEqual(triEnc, refEnc)) out.triRef = refEnc;
                else out.triRefObserved = refEnc;
            } else {
                out.triRefObserved = enc.encodeThrow(refR.error);
            }
            if (knownKeys && out.triRefObserved !== undefined) {
                throw new Error(`oracle 自检失败: knownKeys truthy 时 evaluateTri 与 _evaluateNodeTri 不一致 input=${JSON.stringify(input)} observed=${JSON.stringify(out.triRefObserved)}`);
            }
            return out;
        }
        case 'evaluateTriRef': {
            let ast;
            if (typeof condValue === 'string') {
                const pr = capture(() => ce.parseCondition(condValue));
                if (!pr.ok) return enc.encodeThrow(pr.error);
                ast = pr.value;
            } else {
                ast = condValue;
            }
            const refR = capture(() => ce._evaluateNodeTri(ast, factors, knownKeys));
            return refR.ok ? { tri: enc.encodeValue(refR.value) } : enc.encodeThrow(refR.error);
        }
        case 'validateCondition': {
            let ast;
            if (kind === 'string') {
                const pr = capture(() => ce.parseCondition(condValue));
                if (!pr.ok) return enc.encodeThrow(pr.error);
                ast = pr.value;
            } else {
                ast = condValue;
            }
            const availProvided = hasOwn(input, 'availableFactorIds');
            const avail = availProvided ? enc.decodeValue(input.availableFactorIds) : undefined;
            const r = capture(() => (availProvided ? ce.validateCondition(ast, avail) : ce.validateCondition(ast)));
            if (!r.ok) return enc.encodeThrow(r.error);
            return { valid: r.value.valid, errors: enc.encodeValue(r.value.errors) };
        }
        case 'collectFactorKeys': {
            const r = capture(() => ConditionEvaluator.collectFactorKeys(condValue));
            if (!r.ok) return enc.encodeThrow(r.error);
            return { keys: Array.from(r.value).sort() };
        }
        case 'extractBuyRangeFromCondition': {
            const r = capture(() => ConditionEvaluator.extractBuyRangeFromCondition(condValue));
            if (!r.ok) return enc.encodeThrow(r.error);
            return { range: enc.encodeValue(r.value) };
        }
        case 'walkBuyRange': {
            const r = capture(() => ConditionEvaluator._walkBuyRange(condValue));
            if (!r.ok) return enc.encodeThrow(r.error);
            return { range: enc.encodeValue(r.value) };
        }
        case 'evaluateWithScore': {
            const r = capture(() => ce.evaluateWithScore(condValue, factors));
            if (!r.ok) return enc.encodeThrow(r.error);
            return { score: enc.encodeValue(r.value) };
        }
        case 'cacheSemantics':
            return runCacheSemantics(input);
        case 'clearCache':
            return runClearCache(input);
        default:
            throw new Error('未知 op: ' + op);
    }
}

// ---------------------------------------------------------------------------
// edge-syntax-eval 录制
// ---------------------------------------------------------------------------

function buildEdgeCases() {
    const cases = [];
    const seq = new Map();

    function encodeInput(rawInput) {
        const out = {};
        for (const k of Object.keys(rawInput)) {
            if (k === 'conditionKind') out[k] = rawInput[k];
            else out[k] = enc.encodeValue(rawInput[k]);
        }
        return out;
    }

    function addCase(group, op, rawInput, opts = {}) {
        const prefix = opts.idPrefix || group.toUpperCase().replace(/[^A-Z0-9]+/g, '-');
        const n = (seq.get(prefix) || 0) + 1;
        seq.set(prefix, n);
        const input = encodeInput(rawInput);
        const expect = runOp(op, input);
        const c = {
            id: `CE-EDGE-${prefix}-${String(n).padStart(3, '0')}`,
            group,
            op,
            input,
        };
        if (opts.jsOnly) c.jsOnly = true;
        if (opts.note) c.note = opts.note;
        c.expect = expect;
        if (opts.expectAssert) opts.expectAssert(c);
        cases.push(c);
        return c;
    }

    function addParse(condition, opts = {}) {
        return addCase(opts.group || 'parse', 'parseCondition', {
            condition,
            conditionKind: opts.conditionKind || 'string',
        }, opts);
    }
    function addEval(condition, factors, opts = {}) {
        return addCase(opts.group || 'evaluate', 'evaluate', {
            condition,
            conditionKind: opts.conditionKind || (typeof condition === 'string' ? 'string' : 'ast'),
            factors,
        }, opts);
    }
    function addEvalNode(condition, factors, opts = {}) {
        return addCase(opts.group || 'evaluate-node', 'evaluateNode', {
            condition,
            conditionKind: opts.conditionKind || (typeof condition === 'string' ? 'raw' : 'ast'),
            factors,
        }, opts);
    }
    function addTri(condition, factors, knownKeys, opts = {}) {
        const rawInput = {
            condition,
            conditionKind: opts.conditionKind || (typeof condition === 'string' ? 'string' : 'ast'),
            factors,
            knownKeys,
        };
        return addCase(opts.group || 'tri', 'evaluateTri', rawInput, opts);
    }
    function addTriRef(condition, factors, knownKeys, opts = {}) {
        return addCase(opts.group || 'tri-ref', 'evaluateTriRef', {
            condition,
            conditionKind: opts.conditionKind || (typeof condition === 'string' ? 'string' : 'ast'),
            factors,
            knownKeys,
        }, opts);
    }
    function addValidate(condition, opts = {}) {
        const rawInput = {
            condition,
            conditionKind: opts.conditionKind || (typeof condition === 'string' ? 'string' : 'ast'),
        };
        if (hasOwn(opts, 'availableFactorIds')) rawInput.availableFactorIds = opts.availableFactorIds;
        return addCase(opts.group || 'validate', 'validateCondition', rawInput, opts);
    }
    function addCollect(condition, opts = {}) {
        return addCase(opts.group || 'collect', 'collectFactorKeys', {
            condition,
            conditionKind: opts.conditionKind || (typeof condition === 'string' ? 'string' : 'ast'),
        }, opts);
    }
    function addExtract(condition, opts = {}) {
        return addCase(opts.group || 'extract', 'extractBuyRangeFromCondition', {
            condition,
            conditionKind: opts.conditionKind || (typeof condition === 'string' ? 'string' : 'ast'),
        }, opts);
    }
    function addWalk(node, opts = {}) {
        return addCase(opts.group || 'walk', 'walkBuyRange', {
            condition: node,
            conditionKind: opts.conditionKind || 'ast',
        }, opts);
    }
    function addScore(condition, factors, opts = {}) {
        return addCase(opts.group || 'score', 'evaluateWithScore', {
            condition,
            conditionKind: opts.conditionKind || (typeof condition === 'string' ? 'string' : 'ast'),
            factors,
        }, opts);
    }

    // ---------------- parse: P1..P21 + Q-LEX valid ----------------
    const parseSamples = [
        'age > 1',
        "platform != 'flap'",
        'a = 3',
        'holders IS NULL',
        'a is not null',
        'x ISNULL',
        'x IS NOTNULL',
        "(a > 1 OR b IS NULL) AND c == 'flap'",
        'a > 1 OR b > 2 AND c > 3',
        '(a > 1) AND (b > 2) OR c > 3',
        'a > 1 garbage',
        '(a > 1) junk',
        'a > 1)',
        'a > 1 garbage AND',
        'a > 1) junk OR',
        'a > 1 ORb == 2',
        'a > 1 ANDb == 2',
        'a > 1e+3',
        'a > 1E-3',
        'a > -0.5',
        "a == ''",
        'a.b.c >= 2',
        '  a > 1  ',
        // 空白与字符类
        'a\t>\t1',
        'a\u00a0>\u00a01',
        'a > 1\nAND b > 2',
        'a > 1\r\nAND b > 2',
        '\ufeffa > 1',
        'a > 1 AND (b > 2 OR c IS NULL)',
        'a > 1 AND(b == 2)',
        'a > 1 OR(b == 2)',
        '((a > 1))',
        '(a > 1) OR (b < 2)',
        // 关键字大小写不敏感 / 无词边界
        'a > 1 and b < 2',
        'a > 1 Or b < 2',
        'a is null',
        'a Is NoT nUlL',
        'x is notnull',
        'a > 1 ANDb == 2',
        // 运算符
        'a>=1',
        'a<=1',
        'a==1',
        'a!=1',
        'a=1',
        'a>1',
        'a<1',
        'a >= 1',
        // 右操作数字符类 / 数值词法
        'a > .5',
        'a > 1.',
        'a > 1e-3',
        'a > 1E-3',
        'a > -0.5',
        'a > -1-2',
        'a > 1_0',
        'a > 0x10',
        'a > NaN',
        'a > Infinity',
        'a > -Infinity',
        'a > 12abc',
        'a > 1e',
        'a > 1e+',
        'a > 1e-',
        'a > 1..2',
        'a > 1e400',
        'a > 01',
        'a > 1e3',
        'a > .5e2',
        // 左操作数 / 点号 / 数字开头
        '1 == 1',
        'g == h',
        'a1.b2 > 3',
        '_a1 >= 0',
        '12abc > 1',
        'a > -0',
        'a > +0'.replace('+0', '0'),
        // 字符串字面量
        "a == ' x '",
        "a == 'x\ny'",
        "a == 'x\\'y'",
        "a == '   '",
        "a == '12'",
        "a == 'a b'",
        "a == 'x' AND b != 'y'",
        'a == 01',
        'a == 1.2.3',
        'a == 1e3',
        'ORa > 1',
        'ANDa > 1',
    ];
    for (const s of parseSamples) addParse(s, { group: 'parse' });

    // 非字符串 / 非常规 parseCondition 入参
    const rawParseValues = [
        ['', 'raw string empty'],
        ['   ', 'raw string whitespace'],
        [0, 'number 0'],
        [false, 'false'],
        [null, 'null'],
        [undefined, 'undefined'],
        [NaN, 'NaN'],
        [123, 'number 123'],
        [true, 'true'],
        [{}, 'empty object'],
        [[], 'empty array'],
        [new Map(), 'empty Map'],
    ];
    for (const [v, note] of rawParseValues) {
        addParse(v, { group: 'parse-raw', conditionKind: 'raw', note });
    }

    // parse errors（8 条精确消息 + 错误优先级 + 反例）
    const parseErrorSamples = [
        '',
        '   ',
        '(',
        '-1 < a',
        'a > 1 AND',
        'a > 1 AND (',
        'a > 1 AND )',
        'a > 1 OR',
        'OR a > 1',
        'AND a > 1',
        'a IS NOT',
        'a IS',
        'a >',
        'a',
        'a > 1 AND b',
        'a > 1 OR b',
        'a > 1 OR (b > 2',
        'a IS NOT X',
        'a IS X',
        'a ISNOT NULL',
        'a IS NOTX',
        'a IS NO',
        'a IS ',
        'a IS NOT ',
        'a ! 1',
        'NOT a > 1',
        'a ==',
        'a == "x"',
        'a > +2',
        'a !== 1',
        'a === 1',
        'a<>1',
        "a == 'x",
        '(a > 1',
        '((a > 1)',
        '(a > 1 AND',
        'a > 1 AND b > 2 AND',
        'a <= ',
        'a >=',
        'a !=',
        '1 == 1 AND x',
    ];
    for (const s of parseErrorSamples) {
        addParse(s, {
            group: 'parse-error',
            expectAssert: (c) => {
                if (!c.expect || !c.expect.$jsThrow) {
                    throw new Error(`parse-error 用例未抛错: ${JSON.stringify(s)} => ${JSON.stringify(c.expect)}`);
                }
                if (c.expect.$jsThrow.name !== 'Error') {
                    throw new Error(`parse-error 用例错误类型非 Error: ${JSON.stringify(s)} => ${JSON.stringify(c.expect)}`);
                }
            },
        });
    }

    // 缓存语义
    addCase('cache', 'cacheSemantics', {
        first: 'a > 1',
        second: '  a > 1  ',
        third: 'a > 1',
        broken: 'a >',
        factors: { a: 2 },
    }, {
        expectAssert: (c) => {
            if (!c.expect.sameRefFirstSecond || !c.expect.sameRefFirstThird || c.expect.sameRefAfterClear) {
                throw new Error('cacheSemantics 自检失败: ' + JSON.stringify(c.expect));
            }
        },
    });
    addCase('cache', 'clearCache', { condition: 'a > 1', factors: { a: 2 } }, {
        expectAssert: (c) => {
            if (!c.expect.sameRefBefore || c.expect.sameRefAfterClear) {
                throw new Error('clearCache 自检失败: ' + JSON.stringify(c.expect));
            }
        },
    });

    // ---------------- 数值三套判定表 ----------------
    const NUM_STRINGS = [
        ' 1.2', '+1', '12abc', '1e', '1e+', '1e-', '1e+3', '1e-3', '1E-3', '1E+3',
        '.5', '1.', '-.5', '+.5', '.5e2', '1..2', '.e1', '-', '.',
        '0x10', '0X10', '-0x10', '+0x10', '0b10', '0o10',
        'Infinity', '+Infinity', '-Infinity', '  Infinity', 'Infinityabc', 'infinity', 'INFINITY',
        'NaN', '-NaN', '+NaN',
        '1_0', '1 2', ' 1 ', '  ', '', '+',
        '01', '00.5', '000', '-0', '+0', '1e400', '-1e400', ' + 1', '- 1',
        '\u00a01', '\ufeff1', '１２', '١',
        '-01', '0x', '0b', '0o', '1e-400', '00', '1.2.3', '2e2', '2E+1',
    ];

    // parseFloat 表：AST right 为字符串值，左因子 v 取 JS parseFloat(r)（NaN 则回落因子表键 r）
    for (const r of NUM_STRINGS) {
        const pf = parseFloat(r);
        let factors;
        if (!Number.isNaN(pf)) {
            factors = ownRecord([['v', pf], [r, 'FACTOR_SENTINEL']]);
        } else {
            factors = ownRecord([['v', 'SAME'], [r, 'SAME']]);
        }
        const ast = { type: 'COMPARISON', operator: '==', left: 'v', right: r };
        addEval(ast, factors, {
            group: 'numeric-parsefloat',
            conditionKind: 'ast',
            note: `js_parse_float 表: right=${JSON.stringify(r)}`,
            expectAssert: (c) => {
                if (c.expect.value !== true) {
                    throw new Error(`numeric-parsefloat 用例未得 true: ${JSON.stringify(r)} => ${JSON.stringify(c.expect)}`);
                }
            },
        });
    }

    // collectFactorKeys 的 ASCII 数值正则表
    for (const r of NUM_STRINGS) {
        const ast = { type: 'COMPARISON', operator: '==', left: 'v', right: r };
        addCollect(ast, {
            group: 'numeric-collect',
            conditionKind: 'ast',
            note: `isNumericLiteral 正则表: right=${JSON.stringify(r)}`,
        });
    }

    // extract 的 Number() 完整转换表
    for (const r of NUM_STRINGS) {
        const ast = { type: 'COMPARISON', operator: '<', left: 'age', right: r };
        addExtract(ast, {
            group: 'numeric-extract',
            conditionKind: 'ast',
            note: `js_number_parse 表: right=${JSON.stringify(r)}`,
        });
    }

    // parseFloat 非字符串参数（AST right 为非字符串）
    const NON_STRING_VALUES = [
        null, undefined, true, false, [], [3], [1, 2], [' 3 '], {}, new Map(),
        NaN, Infinity, -Infinity, -0, 0, 1, 1.5, -0.5, -1, 7,
    ];
    for (const val of NON_STRING_VALUES) {
        const pf = parseFloat(val);
        let factors;
        if (!Number.isNaN(pf)) {
            factors = ownRecord([['v', pf], [String(val), 'FACTOR_SENTINEL']]);
        } else {
            factors = ownRecord([['v', 'SAME'], [String(val), 'SAME']]);
        }
        const ast = { type: 'COMPARISON', operator: '==', left: 'v', right: val };
        addEval(ast, factors, {
            group: 'numeric-parsefloat-nonstring',
            conditionKind: 'ast',
            note: `parseFloat 非字符串: right=${String(val)}`,
            expectAssert: (c) => {
                if (c.expect.value !== true) {
                    throw new Error(`parsefloat-nonstring 未得 true: ${JSON.stringify(c.expect)}`);
                }
            },
        });
    }

    // extract Number() 非字符串参数表
    for (const val of NON_STRING_VALUES) {
        const ast = { type: 'COMPARISON', operator: '<', left: 'age', right: val };
        addExtract(ast, {
            group: 'extract-number-values',
            conditionKind: 'ast',
            note: `Number() 非字符串: right=${String(val)}`,
        });
    }

    // collect 非字符串字段表
    const collectAstCases = [
        { type: 'COMPARISON', operator: '>', left: [], right: [1, 2] },
        { type: 'COMPARISON', operator: '>', left: new Map(), right: new Map() },
        { type: 'COMPARISON', operator: '>', left: true, right: true },
        { type: 'COMPARISON', operator: '>', left: 5, right: 5 },
        { type: 'COMPARISON', operator: '>', left: null, right: null },
        { type: 'COMPARISON', operator: '>', left: undefined, right: undefined },
        { type: 'COMPARISON', operator: '>', left: 'a', right: true },
        { type: 'COMPARISON', operator: '>', left: 'a', right: [] },
        { type: 'COMPARISON', operator: '>', left: 'a', right: [5] },
        { type: 'COMPARISON', operator: '>', left: 'a', right: [1, 2] },
        { type: 'COMPARISON', operator: '>', left: 'a', right: {} },
        { type: 'COMPARISON', operator: '>', left: 'a', right: new Map() },
        { type: 'COMPARISON', operator: '>', left: 'a', right: '+1' },
        { type: 'COMPARISON', operator: '>', left: 'a', right: '1e+3' },
        { type: 'COMPARISON', operator: '>', left: 'a', right: ' 1' },
        { type: 'COMPARISON', operator: '>', left: 'a', right: '1 ' },
        { type: 'COMPARISON', operator: '>', left: 'a', right: '-0' },
        { type: 'COMPARISON', operator: '>', left: 'a', right: '+0' },
        { type: 'COMPARISON', operator: '>', left: 'a', right: '1_0' },
        { type: 'COMPARISON', operator: '>', left: 'a', right: '12abc' },
        { type: 'COMPARISON', operator: '>', left: 'a', right: '1 2' },
        { type: 'COMPARISON', operator: '>', left: 'a', right: '１２' },
        { type: 'COMPARISON', operator: '>', left: 'a', right: '١' },
        { type: 'COMPARISON', operator: '>', left: 'a', right: '0x10' },
        { type: 'COMPARISON', operator: '>', left: 'a', right: 'Infinity' },
        { type: 'COMPARISON', operator: '>', left: 'a', right: 'NaN' },
        { type: 'COMPARISON', operator: '>', left: 'a', right: '1e' },
        { type: 'COMPARISON', operator: '>', left: 'a', right: '' },
        { type: 'COMPARISON', operator: '>', left: 'a', right: 'foo', rightString: true },
        { type: 'COMPARISON', operator: '>', left: 'a', right: 'foo', rightString: 1 },
        { type: 'COMPARISON', operator: '>', left: 'a', right: '5', rightString: true },
        { type: 'COMPARISON', operator: '>', left: 'a', right: '5', rightString: 1 },
        { type: 'IS_NULL' },
        { type: 'IS_NULL', operand: 5 },
        { type: 'IS_NULL', operand: true },
        { type: 'IS_NULL', operand: [] },
        { type: 'IS_NULL', operand: {} },
        { type: 'IS_NULL', operand: new Map() },
        { type: 'IS_NULL', operand: null },
        { type: 'IS_NULL', operand: undefined },
        { type: 'IS_NOT_NULL', operand: 'x' },
        { type: 'AND' },
        {
            type: 'AND',
            left: { type: 'IS_NULL', operand: 'a' },
            right: { type: 'COMPARISON', operator: '>', left: 'b', right: '5' },
        },
        { type: 'X' },
        {},
        [],
    ];
    for (const ast of collectAstCases) {
        addCollect(ast, { group: 'collect-ast', conditionKind: 'ast' });
    }
    for (const v of [123, null, true]) {
        addCollect(v, { group: 'collect-ast', conditionKind: 'raw' });
    }

    // ---------------- evaluate 基础矩阵 ----------------
    const evalCompare = [
        ['a >= 1', { a: 1 }], ['a >= 1', { a: '1' }], ['a >= 1', { a: null }], ['a >= 1', {}],
        ['a >= 1', { a: NaN }], ['a >= 1', { a: 1.0000000001 }],
        ['a > 1', { a: 1 }], ['a > 1', { a: 2 }], ['a > 1', { a: NaN }], ['a > 1', { a: Infinity }],
        ['a > 1', { a: '2' }], ['a > 0', { a: true }], ['a > 0', { a: false }],
        ['a < 2', { a: true }], ['a <= 1', { a: true }], ['a >= 1', { a: true }], ['a < 2', { a: '1' }],
        ['a == 1', { a: '1' }], ['a == 1', { a: 1 }], ['a == 1', { a: true }], ['a == 1', { a: 1.0 }],
        ['a == 0', { a: false }], ['a == 0', { a: -0 }], ['a == 0', { a: 0 }], ['a == 0', { a: '0' }],
        ['a != 3', { a: null }], ['a != 3', {}], ['a != 3', { a: undefined }], ['a != 3', { a: NaN }],
        ['a != 3', { a: 3 }], ['a != 3', { a: '3' }], ['a != 3', { a: 4 }],
        ['a = 3', { a: 3 }], ['a = 3', { a: 2 }], ['a = 3', { a: '3' }], ['a == -0', { a: 0 }], ['a == 0', { a: -0 }],
        ['a IS NULL', {}], ['a IS NULL', { a: null }], ['a IS NULL', { a: undefined }], ['a IS NULL', { a: NaN }],
        ['a IS NULL', { a: 0 }], ['a IS NULL', { a: '' }], ['a IS NULL', { a: false }],
        ['a IS NOT NULL', {}], ['a IS NOT NULL', { a: null }], ['a IS NOT NULL', { a: 0 }], ['a IS NOT NULL', { a: NaN }],
        ['a IS NOT NULL', { a: '' }], ['a IS NOT NULL', { a: false }],
        ['a >= 1', { a: Infinity }], ['a <= 1', { a: -Infinity }], ['a > -Infinity', { a: -Infinity }],
    ];
    for (const [cond, factors] of evalCompare) addEval(cond, factors, { group: 'eval-compare' });

    const evalString = [
        ["platform != 'flap'", { platform: 'flap' }],
        ["platform != 'flap'", { platform: 'fourmeme' }],
        ["platform != 'flap'", { platform: null }],
        ["platform != 'flap'", {}],
        ["platform != 'flap'", { platform: 'FLAP' }],
        ["platform > 'a'", { platform: 'flap' }],
        ["a > '3'", { a: 4 }],
        ["a == 'flap'", { a: 'flap' }],
        ["a == 'flap'", { a: 'FLAp' }],
        ["a == '2'", { a: 2 }],
        ["a == 'flap'", { a: null }],
        ["a == 'flap'", {}],
        ["a != 'flap'", { a: null }],
        ["a != 'flap'", {}],
        ["a != 'flap'", { a: 'x' }],
        ["a == ''", { a: '' }],
        ["a == ''", { a: 0 }],
        ["a == ' x '", { a: ' x ' }],
        ["a >= '1'", { a: 2 }],
        ["a == true", { a: true, true: true }],
        ["a == true", { a: true }],
    ];
    for (const [cond, factors] of evalString) addEval(cond, factors, { group: 'eval-string' });

    const evalLiterals = [
        ['a == 12abc', { a: 12 }], ['a == 12abc', { a: '12abc' }],
        ['a > 1e+3', { a: 2 }], ['a > 1e+3', { a: 1 }],
        ['a > Infinity', { a: 1e9 }], ['a > -Infinity', { a: 0 }],
        ['a == 0x10', { a: 0 }], ['a == 0x10', { a: 16 }],
        ['a == 1e', { a: 1 }], ['a == 1_0', { a: 1 }], ['a == 01', { a: 1 }],
        ['a == .5', { a: 0.5 }], ['a == 1.', { a: 1 }], ['a == 1E-3', { a: 0.001 }],
        ['a == 1e400', { a: Infinity }], ['a == -0.5', { a: -0.5 }], ['a == -0', { a: 0 }],
        ['a == 1e-', { a: 1 }], ['a == 1..2', { a: 1 }],
        ['a > NaN', { a: 10 }], ['a > NaN', { a: 10, NaN: 5 }], ['a > NaN', { a: 10, NaN: 20 }],
        ['a > 1 garbage', { a: 2 }], ['a > 1)', { a: 2 }], ['(a > 1) junk', { a: 2 }],
        ['a > 1 ORb == 2', { a: 0, b: 2 }], ['a > 1 ANDb == 2', { a: 2, b: 2 }],
        ['a > 1 2', { a: 2 }],
    ];
    for (const [cond, factors] of evalLiterals) addEval(cond, factors, { group: 'eval-literals' });

    const evalLogic = [
        ['a > b', { a: 3, b: 2 }], ['a > b', { a: 2, b: 2 }], ['a > b', { a: 3 }],
        ['g == h', { g: 2, h: 2 }], ['g == h', { g: 'x', h: 'x' }], ['g == h', { g: false, h: 0 }],
        ['g == h', { g: null, h: null }], ['g != h', { g: false, h: 0 }],
        ['a > 1 OR b > 1 AND c > 1', { a: 2, b: 0, c: 0 }],
        ['a > 1 OR b > 1 AND c > 1', { a: 0, b: 2, c: 2 }],
        ['(a > 1 OR b > 2) AND c > 3', { a: 2, b: 0, c: 4 }],
        ['a > 1 AND b > 1', { a: 2, b: 0 }], ['a > 1 AND b > 1', { a: 2, b: 2 }], ['a > 1 AND b > 1', { a: 0, b: 2 }],
        ['a > 1', { a: 1 }], ['a >= 1', { a: 1 }],
        ['age < 30 AND tokenAgeSec < 90', { age: 1.2, tokenAgeSec: 72 }],
        ['sinceFirstTradeSec > 45', { sinceFirstTradeSec: null }],
        ['riseLegAmplPct >= 7', { riseLegAmplPct: '7' }],
        ['riseLegAmplPct >= 7', { riseLegAmplPct: NaN }],
        ['curBlockSellBundleDump == 0', { curBlockSellBundleDump: false }],
        ['cheatGrade IS NULL OR cheatGrade == 0', { cheatGrade: null }],
        ['cheatGrade IS NULL OR cheatGrade == 0', { cheatGrade: 0 }],
        ['cheatGrade IS NULL OR cheatGrade == 0', { cheatGrade: 1 }],
        ['cheatGrade IS NULL OR cheatGrade == 0', {}],
    ];
    for (const [cond, factors] of evalLogic) addEval(cond, factors, { group: 'eval-logic' });

    const evalShortCircuit = [
        ['1 == 2 AND a > 1', null],
        ['1 == 1 AND a > 1', null],
        ['1 == 2 AND a > 1', undefined],
        ['1 == 1 AND a > 1', undefined],
        ['1 == 1 OR a > 1', null],
        ['1 == 2 OR a > 1', null],
        ['1 == 1 OR a > 1', undefined],
        ['1 == 2 OR a > 1', undefined],
        ['a IS NULL', null],
        ['a IS NOT NULL', null],
        ['1 == 2 AND a IS NULL', null],
        ['1 == 1 AND a IS NULL', null],
        ['a > 1', null],
        ['a > 1', undefined],
        ['a == 1', null],
        ['1 == 1', null],
        ['1 == 1', undefined],
        ['a > 1', 5],
        ['a > 1', 0],
        ['a > 1', true],
        ['a > 1', 'str'],
        ['a > 1', NaN],
    ];
    for (const [cond, factors] of evalShortCircuit) addEval(cond, factors, { group: 'eval-shortcircuit' });

    const evalMapCases = [
        ['a > 1', new Map([['a', 2]])],
        ['a > 1', new Map([['a', 1]])],
        ['a IS NULL', new Map()],
        ['a IS NULL', new Map([['a', null]])],
        ['a IS NULL', new Map([['a', undefined]])],
        ['a IS NOT NULL', new Map([['a', null]])],
        ['a == 1', new Map([['a', 1]])],
        ['a != 3', new Map()],
        ['a > 1', new Map([['a', NaN]])],
        ['a == 1', new Map([['a', 1], ['b', 2]])],
    ];
    for (const [cond, factors] of evalMapCases) addEval(cond, factors, { group: 'eval-map' });

    // 原型链（Object 形态 jsOnly；Map 形态正常要求 Rust 通过）
    const protoObjectCases = [
        ['toString IS NULL', {}], ['toString IS NOT NULL', {}], ['toString != 3', {}],
        ["toString == 'x'", {}], ['toString > 0', {}], ['constructor == 1', {}],
        ['constructor > 0', {}], ['hasOwnProperty > 0', {}], ['valueOf IS NULL', {}],
        ['__proto__ IS NULL', {}], ["toString == 'x'", { toString: 'x' }], ['toString > 0', { toString: 5 }],
    ];
    for (const [cond, factors] of protoObjectCases) {
        addEval(cond, factors, { group: 'proto-object', jsOnly: true, note: 'Object 原型链查表（OPEN-7 jsOnly）' });
    }
    const protoMapCases = [
        ['toString IS NULL', new Map()], ['toString IS NOT NULL', new Map()],
        ['constructor > 0', new Map()], ['valueOf IS NULL', new Map()],
        ['__proto__ IS NULL', new Map()], ['hasOwnProperty > 0', new Map()],
    ];
    for (const [cond, factors] of protoMapCases) {
        addEval(cond, factors, { group: 'proto-map', note: 'Map 无原型链（Rust 必须通过）' });
    }

    // 手构 AST 非字符串字段 / Map vs Object 键强转 / rightString 严格判定
    const astHandBuilt = [
        [{ type: 'COMPARISON', operator: '>', left: 'a', right: 1 }, { a: 2 }],
        [{ type: 'COMPARISON', operator: '>', left: 'a', right: 1 }, { a: 1 }],
        [{ type: 'COMPARISON', operator: '>', left: 5, right: 1 }, null],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: true }, { a: 1, true: 1 }],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: true }, { a: 1 }],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: true }, new Map([['a', 1], [true, 1]])],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: true }, new Map([['a', 1], ['true', 1]])],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: null }, { a: 0, null: 0 }],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: null }, {}],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: null }, new Map([['a', 0], [null, 0]])],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: undefined }, ownRecord([['a', 0], ['undefined', 0]])],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: undefined }, new Map([['a', 0], [undefined, 0]])],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: [] }, ownRecord([['a', 0], ['', 0]])],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: [] }, new Map([['a', 0]])],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: [5] }, { a: 5 }],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: [5] }, ownRecord([['a', 0], ['5', 0]])],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: [1, 2] }, { a: 1 }],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: {} }, ownRecord([['a', 0], ['[object Object]', 0]])],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: {} }, new Map([['a', 0], ['[object Object]', 0]])],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: new Map() }, ownRecord([['a', 0], ['[object Map]', 0]])],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: new Map() }, new Map([['a', 0], ['[object Map]', 0]])],
        [{ type: 'COMPARISON', operator: '==', left: true, right: 1 }, { true: 1 }],
        [{ type: 'COMPARISON', operator: '==', left: true, right: 1 }, new Map([['true', 1]])],
        [{ type: 'COMPARISON', operator: '==', left: true, right: 1 }, new Map([[true, 1]])],
        [{ type: 'IS_NULL', operand: null }, { null: 1 }],
        [{ type: 'IS_NULL', operand: null }, {}],
        [{ type: 'IS_NULL', operand: null }, new Map([[null, 1]])],
        [{ type: 'IS_NULL', operand: null }, new Map()],
        [{ type: 'IS_NULL', operand: [] }, ownRecord([['', null]])],
        [{ type: 'IS_NULL', operand: [] }, {}],
        [{ type: 'IS_NULL', operand: {} }, ownRecord([['[object Object]', 1]])],
        [{ type: 'IS_NULL', operand: {} }, {}],
        [{ type: 'IS_NULL', operand: undefined }, ownRecord([['undefined', null]])],
        [{ type: 'IS_NULL', operand: undefined }, new Map([[undefined, 1]])],
        [{ type: 'IS_NULL', operand: undefined }, new Map()],
        // rightString 严格 === true
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: 1, rightString: true }, { a: 1 }],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: 1, rightString: true }, { a: '1' }],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: 'flap', rightString: true }, { a: 'flap' }],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: 'flap', rightString: false }, { a: 1, flap: 1 }],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: 'flap', rightString: 1 }, { a: 'x', flap: 'x' }],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: '5', rightString: true }, { a: '5' }],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: '5', rightString: false }, { a: 5 }],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: '5', rightString: false }, { a: '5' }],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: '5', rightString: 1 }, { a: 5 }],
        // 运算符缺失/未知 / 缺字段
        [{ type: 'COMPARISON', operator: '~', left: 'a', right: 1 }, { a: 2 }],
        [{ type: 'COMPARISON', left: 'a', right: 1 }, { a: 2 }],
        [{ type: 'COMPARISON', operator: '>', left: 'a' }, { a: 2 }],
        [{ type: 'COMPARISON', operator: '!=', left: 'a', right: '1' }, { a: 2 }],
        [{ type: 'COMPARISON', operator: '>=', left: 'a', right: 1 }, { a: 1 }],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: 1 }, { a: undefined }],
    ];
    for (const [ast, factors] of astHandBuilt) {
        addEval(ast, factors, { group: 'ast-hand', conditionKind: 'ast' });
    }
    // T1/T2 TypeError 文案（factors=null / undefined 时按键类型 ToPropertyKey 的 V8 文案）
    const t1T2Cases = [
        [{ type: 'COMPARISON', operator: '>', left: 'a', right: 1 }, null, 'T1 operand a'],
        [{ type: 'COMPARISON', operator: '>', left: true, right: 1 }, null, 'T1 operand true'],
        [{ type: 'COMPARISON', operator: '>', left: null, right: 1 }, null, 'T1 operand null'],
        [{ type: 'COMPARISON', operator: '>', left: undefined, right: 1 }, null, 'T1 operand undefined'],
        [{ type: 'COMPARISON', operator: '>', left: [], right: 1 }, null, 'T1 operand []'],
        [{ type: 'COMPARISON', operator: '>', left: {}, right: 1 }, null, 'T1 operand {}'],
        [{ type: 'COMPARISON', operator: '>', left: new Map(), right: 1 }, null, 'T1 operand new Map()'],
        [{ type: 'COMPARISON', operator: '>', left: [1, 2], right: 1 }, null, 'T1 operand [1,2]'],
        [{ type: 'COMPARISON', operator: '>', left: 5, right: true }, null, 'T1 right true'],
        [{ type: 'COMPARISON', operator: '>', left: 5, right: null }, null, 'T1 right null'],
        [{ type: 'COMPARISON', operator: '>', left: 5, right: undefined }, null, 'T1 right undefined'],
        [{ type: 'COMPARISON', operator: '>', left: 5, right: [] }, null, 'T1 right []'],
        [{ type: 'COMPARISON', operator: '>', left: 5, right: {} }, null, 'T1 right {}'],
        [{ type: 'COMPARISON', operator: '>', left: 5, right: new Map() }, null, 'T1 right new Map()'],
        [{ type: 'IS_NULL', operand: 'a' }, null, 'T1 IS_NULL null factors'],
        [{ type: 'COMPARISON', operator: '>', left: 'a', right: 1 }, undefined, 'T2 operand a'],
        [{ type: 'COMPARISON', operator: '>', left: true, right: 1 }, undefined, 'T2 operand true'],
        [{ type: 'IS_NULL', operand: 'a' }, undefined, 'T2 IS_NULL undefined factors'],
    ];
    for (const [ast, factors, note] of t1T2Cases) {
        addEval(ast, factors, { group: 'typeerror-t1-t2', conditionKind: 'ast', note });
    }
    // 非字符串节点 / 未知 type / falsy node
    for (const node of [null, undefined, 0, false, 123]) {
        addEval(node, {}, { group: 'ast-null-nodes', conditionKind: 'raw' });
        addEvalNode(node, {}, { group: 'ast-null-nodes', conditionKind: 'raw' });
    }
    for (const node of [{ type: 'NOPE' }, { type: 'AND' }, {}, []]) {
        addEval(node, {}, { group: 'ast-null-nodes', conditionKind: 'ast' });
        addEvalNode(node, {}, { group: 'ast-null-nodes', conditionKind: 'ast' });
    }
    // 字符串入参 evaluate 的解析错误
    addEval('', {}, { group: 'evaluate-string-errors' });
    addEval('   ', {}, { group: 'evaluate-string-errors' });
    addEval('a >', {}, { group: 'evaluate-string-errors' });

    // ---------------- evaluateTri 矩阵 ----------------
    const triCases = [
        ['a >= 1', { a: 1 }, new Set(['a'])],
        ['a >= 1', { a: 1 }, new Set()],
        ['a >= 1', { a: 1 }, null],
        ['a >= 1', { a: 1 }, undefined],
        ['missing > 1', {}, new Set()],
        ['missing > 1', {}, new Set(['missing'])],
        ['missing IS NULL', {}, new Set()],
        ['missing IS NULL', {}, new Set(['missing'])],
        ['missing IS NULL', {}, null],
        ['missing IS NULL', {}, new Set(['a'])],
        ['missing IS NOT NULL', {}, new Set()],
        ['missing IS NOT NULL', {}, new Set(['missing'])],
        ['missing IS NOT NULL', {}, null],
        ['missing > 1 AND a < 0', { a: 1 }, new Set(['a'])],
        ['a < 0 AND missing > 1', { a: 1 }, new Set(['a'])],
        ['missing > 1 AND a >= 1', { a: 1 }, new Set(['a'])],
        ['missing > 1 OR a >= 1', { a: 1 }, new Set(['a'])],
        ['a >= 1 OR missing > 1', { a: 1 }, new Set(['a'])],
        ['missing > 1 OR a < 0', { a: 1 }, new Set(['a'])],
        ['(missing > 1 OR a < 0) AND b == 2', { a: 1, b: 2 }, new Set(['a', 'b'])],
        ['c > 1', { c: null }, new Set(['c'])],
        ['c IS NULL', { c: null }, new Set(['c'])],
        ['c IS NOT NULL', { c: null }, new Set(['c'])],
        ['c > 1', { c: null }, new Set()],
        ['c IS NULL', { c: null }, new Set()],
        ['a > 1', { a: 1 }, null],
        ['a >= 1', { a: 1 }, new Set()],
        ['1 == 1', {}, new Set()],
        ['1 == 2', {}, new Set()],
        ["1 == '1'", {}, new Set()],
        ["platform != 'flap'", { platform: 'flap' }, new Set(['platform'])],
        ["platform == 'flap'", { platform: 'flap' }, new Set(['platform'])],
        ["platform > 'a'", { platform: 'flap' }, new Set(['platform'])],
        ['platform > missing', { platform: 'flap' }, new Set(['platform'])],
        ['platform > missing', { platform: 'flap' }, new Set(['platform', 'missing'])],
        ['platform > missing', { platform: 'flap' }, new Set()],
        ['platform > missing', { platform: 'flap', missing: undefined }, new Set(['platform', 'missing'])],
        ["a == 'flap'", { a: 'flap' }, new Set()],
        ["a == 'flap'", { a: 'flap' }, new Set(['a'])],
        ['a >= 1', {}, new Set(['a'])],
        ['a IS NULL', {}, new Set(['a'])],
        ['a > 1', {}, new Set(['a'])],
        ['a == 1', { a: '1' }, new Set(['a'])],
        ['a == 0', { a: false }, new Set(['a'])],
        ['a != 3', { a: NaN }, new Set(['a'])],
        ['a > 1', { a: NaN }, new Set(['a'])],
        ['a IS NULL', { a: NaN }, new Set(['a'])],
        ['a IS NOT NULL', { a: 0 }, new Set(['a'])],
        ['a >= 1', { a: 1 }, new Set(['a', 'b'])],
        ['a > 1', new Map([['a', 2]]), new Set(['a'])],
        ['a > 1', new Map([['a', 1]]), new Set(['a'])],
        ['a IS NULL', new Map([['a', null]]), new Set(['a'])],
        ['a IS NULL', new Map(), new Set(['a'])],
        // null factors 短路 / 抛错
        ['1 == 2 AND x > 1', null, null],
        ['1 == 1 AND x > 1', null, null],
        ['1 == 1 OR x > 1', null, null],
        ['1 == 2 OR x > 1', null, null],
        ['x IS NULL', null, null],
        ['1 == 2 AND a > 1', {}, new Set(['a'])],
        // knownKeys 非 Set（T3，jsOnly）
        ['1 == 1', {}, ['a'], true],
        ['1 == 2 AND a > 1', {}, ['a'], true],
        ['1 == 1 AND a > 1', {}, ['a'], true],
        ['a > 1', { a: 2 }, ['a'], true],
        ['a > 1', { a: 2 }, 5, true],
        ['a > 1', { a: 2 }, 'a', true],
        ['a > 1', { a: 2 }, {}, true],
        ['a > 1', { a: 2 }, new Map([['a', 1]]), true],
    ];
    for (const [cond, factors, known, jsOnly] of triCases) {
        addTri(cond, factors, known, { group: 'tri', jsOnly: !!jsOnly });
    }
    // knownKeys 缺省（应视为 null）
    addCase('tri', 'evaluateTri', { condition: 'a > 1', conditionKind: 'string', factors: { a: 2 } });
    // AST 输入
    addTri({ type: 'COMPARISON', operator: '>', left: 'a', right: 2 }, { a: 3 }, new Set(['a']), { conditionKind: 'ast' });
    addTri({ type: 'COMPARISON', operator: '>', left: 'a', right: 2 }, { a: 3 }, new Set(), { conditionKind: 'ast' });
    // 非对象 / 未知 type / null AST
    addTri(null, {}, new Set(), { conditionKind: 'raw' });
    addTri(undefined, {}, new Set(), { conditionKind: 'raw' });
    addTri(123, {}, new Set(), { conditionKind: 'raw' });
    addTri({ type: 'NOPE' }, {}, new Set(), { conditionKind: 'ast' });
    addTri({ type: 'AND' }, {}, new Set(), { conditionKind: 'ast' });
    // 已知集原始值匹配（true vs 'true'）
    addTri({ type: 'IS_NULL', operand: true }, {}, new Set(['true']), { conditionKind: 'ast' });
    addTri({ type: 'IS_NULL', operand: true }, {}, new Set([true]), { conditionKind: 'ast' });
    addTri({ type: 'IS_NULL', operand: true }, { true: 1 }, new Set([true]), { conditionKind: 'ast' });
    addTri({ type: 'IS_NULL', operand: true }, { true: 1 }, new Set(['true']), { conditionKind: 'ast' });
    addTri({ type: 'COMPARISON', operator: '==', left: 'a', right: true }, { a: 1, true: 1 }, null, { conditionKind: 'ast' });
    addTri({ type: 'COMPARISON', operator: '==', left: 'a', right: true }, new Map([['a', 1], [true, 1]]), null, { conditionKind: 'ast' });
    addTri({ type: 'COMPARISON', operator: '==', left: 'a', right: true }, new Map([['a', 1], ['true', 1]]), null, { conditionKind: 'ast' });
    // 字符串语法错
    addTri('a >', {}, null, { group: 'tri-errors' });
    addTri('', {}, null, { group: 'tri-errors' });
    // 直接 _evaluateNodeTri
    addTriRef('a >= 1', { a: 1 }, new Set(['a']), { group: 'tri-ref' });
    addTriRef('missing > 1 AND a < 0', { a: 1 }, new Set(['a']), { group: 'tri-ref' });
    addTriRef(null, {}, null, { group: 'tri-ref', conditionKind: 'raw' });
    addTriRef({ type: 'NOPE' }, {}, new Set(), { group: 'tri-ref', conditionKind: 'ast' });

    // ---------------- validateCondition ----------------
    addValidate('a == 1 AND b != c', { availableFactorIds: new Set(['a', 'b']) });
    addValidate('a == 1 AND b != c', { availableFactorIds: new Set(['a', 'b', 'c']) });
    addValidate('zzz IS NULL', { availableFactorIds: new Set() });
    addValidate('zzz IS NULL', { availableFactorIds: new Set(['zzz']) });
    addValidate('z IS NULL OR z > 1', { availableFactorIds: new Set() });
    addValidate('z > 1 AND z IS NULL', { availableFactorIds: new Set() });
    addValidate("a == 1 AND b != c AND d == '5'", { availableFactorIds: new Set(['a', 'b', 'd']) });
    addValidate("a == 'foo bar'", { availableFactorIds: new Set(['a']) });
    addValidate('1 == 1', { availableFactorIds: new Set() });
    addValidate('1 == 1', { availableFactorIds: null, jsOnly: true, note: '纯数值短路线不调用 .has' });
    addValidate('a > 1', { availableFactorIds: null, group: 'validate-typeerror', note: 'T4' });
    addValidate('a > 1', { availableFactorIds: ['a'], group: 'validate-typeerror', jsOnly: true, note: 'T5' });
    addValidate('a > 1', { availableFactorIds: undefined });
    addValidate('a > 1', {});
    addValidate('a > 1', { availableFactorIds: new Set(['a']) });
    addValidate('a > 12abc', { availableFactorIds: new Set() });
    addValidate('Infinity > 1', { availableFactorIds: new Set() });
    addValidate('1e > 1', { availableFactorIds: new Set() });
    addValidate('NaN > 1', { availableFactorIds: new Set() });
    addValidate('a > NaN', { availableFactorIds: new Set(['a']) });
    addValidate('a > 1e+3', { availableFactorIds: new Set(['a']) });
    addValidate('a > 1e-', { availableFactorIds: new Set(['a']) });
    addValidate('a == 1', { availableFactorIds: new Set(['a']) });
    const validateAstCases = [
        [{ type: 'COMPARISON', operator: '>', left: 'a' }, new Set(['a'])],
        [{ type: 'IS_NULL' }, new Set()],
        [{ type: 'IS_NULL', operand: 5 }, new Set()],
        [{ type: 'IS_NULL', operand: null }, new Set()],
        [{ type: 'IS_NULL', operand: [] }, new Set()],
        [{ type: 'IS_NULL', operand: {} }, new Set()],
        [{ type: 'IS_NULL', operand: new Map() }, new Set()],
        [{ type: 'IS_NULL', operand: true }, new Set(['true'])],
        [{ type: 'IS_NULL', operand: true }, new Set([true])],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: 'foo', rightString: true }, new Set(['a'])],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: 'foo', rightString: 1 }, new Set(['a'])],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: '5', rightString: true }, new Set(['a'])],
        [{ type: 'COMPARISON', operator: '==', left: 'a', right: 'abc', rightString: 1 }, new Set(['a'])],
        [{ type: 'COMPARISON', operator: '>', left: 5, right: 1 }, new Set()],
        [{ type: 'COMPARISON', operator: '>', left: '12abc', right: '1' }, new Set()],
        [{ type: 'COMPARISON', operator: '>', left: 'a', right: 5 }, new Set(['a'])],
        [{ type: 'COMPARISON', operator: '>', left: 'a', right: true }, new Set(['a'])],
        [{ type: 'X' }, new Set()],
        [{
            type: 'AND',
            left: { type: 'IS_NULL', operand: 'z' },
            right: { type: 'COMPARISON', operator: '>', left: 'z', right: '1' },
        }, new Set()],
    ];
    for (const [ast, avail] of validateAstCases) {
        addValidate(ast, { conditionKind: 'ast', availableFactorIds: avail });
    }
    addValidate('unknownVar > 1', { conditionKind: 'raw', availableFactorIds: new Set(), jsOnly: true, group: 'validate-nonast' });
    addValidate(null, { conditionKind: 'raw', availableFactorIds: new Set(), jsOnly: true, group: 'validate-nonast' });
    addValidate(123, { conditionKind: 'raw', availableFactorIds: new Set(), jsOnly: true, group: 'validate-nonast' });
    addValidate({}, { conditionKind: 'raw', availableFactorIds: new Set(), jsOnly: true, group: 'validate-nonast' });

    // ---------------- collectFactorKeys ----------------
    const collectStrings = [
        "a >= 1 AND (b IS NULL OR c != 'flap') AND d == 2",
        "a >= 1 AND (b IS NULL OR c != 'flap') AND d == 2 AND e IS NOT NULL AND f > -0.5 AND g == h",
        '1 == 1',
        '1 == 1 AND a > 2',
        'd == 12abc AND e == Infinity',
        'a == 0x10',
        'a == 1_0',
        'a == .5',
        'a == 1.',
        'a > -0.5',
        'a > 1e-3',
        'a > 1e+3',
        'a == 1e',
        'a == Infinity',
        'a == NaN',
        "platform != 'flap'",
        "a == 'flap'",
        'a > 1e-',
        'g == h',
        'a.b.c >= 2',
        '12abc > 1',
        'a == 01',
        'a == 1e400',
        'a > 1 garbage',
        'a > 1)',
        'a == 0',
        'a IS NOT NULL',
        'a ISNULL',
    ];
    for (const s of collectStrings) addCollect(s, { group: 'collect' });
    // AST 输入与字符串输入同键集
    const parsedForCollect = new ConditionEvaluator().parseCondition("a >= 1 AND (b IS NULL OR c != 'flap') AND d == 2");
    addCollect(parsedForCollect, { conditionKind: 'ast', group: 'collect' });
    // 字符串语法错 / 空串
    addCollect('', { group: 'collect-errors' });
    addCollect('   ', { group: 'collect-errors' });
    addCollect('a >', { group: 'collect-errors' });
    addCollect('a == "x"', { group: 'collect-errors' });

    // ---------------- extractBuyRangeFromCondition ----------------
    const extractStrings = [
        'age > 1.2',
        'age < 3',
        'age <= 3',
        'age >= 1.33 AND age <= 30 AND volume > 5',
        'age > -2',
        'tokenAgeSec < 90',
        'tokenAgeSec <= 120',
        'tokenAgeSec > 30',
        'tokenAgeSec >= 90',
        'tokenAgeSec < 100',
        'age > 1e-3',
        'age < 1e-3',
        'age < 1E-3',
        'age < 1e+3',
        'age < 1e-',
        'age == 2',
        'age != 2',
        'age = 2',
        'age > abc',
        'volume < 5',
        'age IS NOT NULL',
        'a IS NULL',
        "age < '3'",
        "age < 'abc'",
        "age < ' 3 '",
        "age < ''",
        "age < '-0'",
        "tokenAgeSec < '90'",
        "age < '3' AND age > '1'",
        '(age > 1 AND x < 2) AND age < 5',
        'age > 1 OR age < 2',
        'age > 1 OR volume > 5',
        '(age > 1 OR age < 2) AND age < 5',
        '(age > 1 OR age < 2) AND volume > 5',
        'volume > 5 AND (age > 1 OR age < 2)',
        'age < 5 AND (age > 1 OR age < 2)',
        'age > 1 AND (buyVolumeBnb >= 5 OR age < 45)',
        'age < 30 AND (buyVolumeBnb >= 5 OR age < 45)',
        'age > 1 AND age < 2 OR age > 5',
        'age > 1 OR age < 2 AND age < 5',
        'tokenAgeSec < 90 OR age < 5',
        '(tokenAgeSec < 90 OR (tradeCount >= 25 AND tokenAgeSec < 600)) AND marketCap < 20000',
        'tokenAgeSec < 90 AND (holderTrendGrowthRatio >= 55 OR holderTrendGrowthRatio IS NULL)',
        '(age > 1 AND age < 3) OR (age > 5 AND age < 7)',
        'age > 1 OR (volume > 5 AND age < 3)',
        'age < 1e-3 AND age > 1e-4',
        'age > 1 garbage',
        'a >',
    ];
    for (const s of extractStrings) addExtract(s, { group: 'extract' });
    // 非字符串 / falsy
    addExtract('', { group: 'extract-raw', conditionKind: 'raw' });
    addExtract('   ', { group: 'extract-raw', conditionKind: 'raw' });
    addExtract(null, { group: 'extract-raw', conditionKind: 'raw' });
    addExtract(undefined, { group: 'extract-raw', conditionKind: 'raw' });
    addExtract(0, { group: 'extract-raw', conditionKind: 'raw' });
    addExtract(false, { group: 'extract-raw', conditionKind: 'raw' });
    addExtract(NaN, { group: 'extract-raw', conditionKind: 'raw' });
    addExtract(123, { group: 'extract-raw', conditionKind: 'raw' });
    addExtract(true, { group: 'extract-raw', conditionKind: 'raw' });
    addExtract([], { group: 'extract-raw', conditionKind: 'raw' });
    addExtract({}, { group: 'extract-raw', conditionKind: 'raw' });
    addExtract(new Map(), { group: 'extract-raw', conditionKind: 'raw' });
    // 手构 AST
    const extractAstValues = [
        [{ type: 'COMPARISON', operator: '<', left: 'age', right: 3 }],
        [{ type: 'COMPARISON', operator: '<', left: 'age', right: true }],
        [{ type: 'COMPARISON', operator: '<', left: 'age', right: false }],
        [{ type: 'COMPARISON', operator: '<', left: 'age', right: null }],
        [{ type: 'COMPARISON', operator: '<', left: 'age', right: undefined }],
        [{ type: 'COMPARISON', operator: '<', left: 'age', right: [] }],
        [{ type: 'COMPARISON', operator: '<', left: 'age', right: [5] }],
        [{ type: 'COMPARISON', operator: '<', left: 'age', right: {} }],
        [{ type: 'COMPARISON', operator: '<', left: 'age', right: new Map() }],
        [{ type: 'COMPARISON', operator: '<', left: 'age', right: '3' }],
        [{ type: 'COMPARISON', operator: '<', left: 'age', right: 'abc' }],
        [{ type: 'COMPARISON', operator: '<', left: 'age', right: ' 3 ' }],
        [{ type: 'COMPARISON', operator: '<', left: 'age', right: '' }],
        [{ type: 'COMPARISON', operator: '<', left: 'age', right: '-0' }],
        [{ type: 'COMPARISON', operator: '<', left: 'age', right: '1e400' }],
        [{ type: 'COMPARISON', operator: '<', left: 'age', right: '-' }],
        [{ type: 'COMPARISON', operator: '<', left: 'age', right: 0 }],
        [{ type: 'COMPARISON', operator: '<', left: 'age', right: -0 }],
        [{ type: 'COMPARISON', operator: '<', left: 'age', right: NaN }],
        [{ type: 'COMPARISON', operator: '<', left: 'age', right: Infinity }],
        [{ type: 'COMPARISON', operator: '<', left: 'age', right: -Infinity }],
        [{ type: 'COMPARISON', operator: '<', left: 'age', right: '3', rightString: 1 }],
        [{ type: 'COMPARISON', operator: '<', left: 'age', right: '3', rightString: true }],
        [{ type: 'COMPARISON', operator: '==', left: 'age', right: 2 }],
        [{ type: 'COMPARISON', operator: '~', left: 'age', right: 2 }],
        [{ type: 'COMPARISON', operator: '<=', left: 'tokenAgeSec', right: true }],
        [{ type: 'COMPARISON', operator: '<=', left: 'tokenAgeSec', right: '90' }],
        [{ type: 'AND' }],
        [{ type: 'OR' }],
        [{ type: 'IS_NULL', operand: 'age' }],
        [{ type: 'X' }],
        [{ type: '' }],
    ];
    for (const [ast] of extractAstValues) {
        addExtract(ast, { group: 'extract-ast', conditionKind: 'ast' });
    }
    const parsedForExtract = new ConditionEvaluator().parseCondition('age > 1 AND tokenAgeSec < 90');
    addExtract(parsedForExtract, { group: 'extract-ast', conditionKind: 'ast' });
    addExtract({ type: 'COMPARISON', operator: '>', left: 'age', right: '1' }, { group: 'extract-ast', conditionKind: 'ast' });
    // _walkBuyRange 直调
    addWalk(null, { group: 'walk' });
    addWalk({ type: 'IS_NULL', operand: 'age' }, { group: 'walk' });
    addWalk({ type: 'COMPARISON', operator: '>', left: 'age', right: '1' }, { group: 'walk' });
    addWalk({ type: 'COMPARISON', operator: '<', left: 'age', right: true }, { group: 'walk' });
    addWalk({ type: 'AND', left: { type: 'COMPARISON', operator: '>', left: 'age', right: '1' }, right: { type: 'COMPARISON', operator: '<', left: 'age', right: '5' } }, { group: 'walk' });

    // ---------------- evaluateWithScore ----------------
    const scoreCases = [
        ['a IS NULL AND b > 1', { a: 1, b: 2 }],
        ['a IS NULL AND b > 1', { a: null, b: 2 }],
        ['a IS NULL AND b > 1', { a: 1, b: 0 }],
        ['a IS NULL', { a: null }],
        ['a IS NOT NULL', { a: 1 }],
        ['a > 1 OR b > 1', { a: 0, b: 0 }],
        ['a > 1 OR b > 1', { a: 2, b: 0 }],
        ['a > 1 OR b > 1', { a: 2, b: 2 }],
        ['a > 1 OR b > 1', { a: 0, b: 2 }],
        ['a > 1 AND b > 1 AND c > 1', { a: 2, b: 0, c: 2 }],
        ['a > 1 AND b > 1 AND c > 1', { a: 2, b: 2, c: 0 }],
        ['1 == 1', null],
        ['1 == 1 AND a > 1', null],
        ['a > 1 AND b > 2', null],
        ['a > 1', null],
        ['a > 1', undefined],
        ['a > 1', 5],
        ["a == 'flap' AND b != 'fourmeme'", { a: 'flap', b: 'fourmeme' }],
        ["a == 'flap' AND b != 'fourmeme'", { a: 'flap', b: 'x' }],
        ['a IS NULL AND b IS NOT NULL', {}],
        ['a IS NULL AND b IS NOT NULL', { a: 1 }],
        ['a >= 1 AND (b IS NULL OR c != \'flap\')', { a: 2, b: null, c: 'flap' }],
    ];
    for (const [cond, factors] of scoreCases) addScore(cond, factors, { group: 'score' });
    addScore('a >', {}, { group: 'score-errors' });
    addScore(parsedForCollect, { a: 1 }, { group: 'score-errors', conditionKind: 'ast' });
    addScore(null, {}, { group: 'score-errors', conditionKind: 'raw' });
    addScore(123, {}, { group: 'score-errors', conditionKind: 'raw' });
    addScore({}, {}, { group: 'score-errors', conditionKind: 'raw' });
    addScore('', {}, { group: 'score-errors' });

    return cases;
}

// ---------------------------------------------------------------------------
// real-conditions：AST 引导的满足帧合成
// ---------------------------------------------------------------------------

function constraintAdd(map, key, constraint) {
    if (!hasOwn(map, key)) map[key] = [];
    map[key].push(constraint);
}

function constraintMerge(a, b) {
    const out = {};
    for (const k of Object.keys(a)) out[k] = a[k].slice();
    for (const k of Object.keys(b)) {
        if (!hasOwn(out, k)) out[k] = [];
        out[k].push(...b[k]);
    }
    return out;
}

function cmpConstraintHolds(value, c) {
    if (c.kind === 'isNull') return value == null;
    if (c.kind === 'isNotNull') return value != null;
    if (value == null) return false;
    const isEqOp = c.op === '==' || c.op === '=' || c.op === '!=';
    if (!isEqOp && (typeof value === 'string' || typeof c.rhs === 'string')) return false;
    switch (c.op) {
        case '>': return value > c.rhs;
        case '<': return value < c.rhs;
        case '>=': return value >= c.rhs;
        case '<=': return value <= c.rhs;
        case '==': case '=': return value === c.rhs;
        case '!=': return value !== c.rhs;
        default: return false;
    }
}

function solveKeyConstraints(constraints) {
    const hasIsNull = constraints.some((c) => c.kind === 'isNull');
    const hasNotNull = constraints.some((c) => c.kind === 'isNotNull');
    const hasCmp = constraints.some((c) => c.kind === 'cmp');
    if (hasIsNull) {
        if (hasNotNull || hasCmp) return { ok: false };
        return { ok: true, value: null };
    }
    const candidates = [];
    const add = (v) => {
        if (!candidates.some((x) => Object.is(x, v) || (typeof x === 'number' && typeof v === 'number' && x === v))) {
            candidates.push(v);
        }
    };
    add(1);
    add(0);
    add(-1);
    for (const c of constraints) {
        if (c.kind !== 'cmp') continue;
        if (typeof c.rhs === 'string') {
            add(c.rhs);
            add(`${c.rhs}__other__`);
            add('__other__');
            add('x');
            add('');
            add('0');
            add('1');
        } else {
            const r = c.rhs;
            add(r);
            add(r - 0.001);
            add(r + 0.001);
            add(r - 1);
            add(r + 1);
            add(r / 2);
            if (c.op === '>') add(r + 2);
            if (c.op === '<') add(r - 2);
            if (c.op === '!=') add(r + 1);
        }
    }
    for (const v of [0.5, 5, 10, 100, 1e9, -1e9, Infinity, -Infinity]) add(v);
    for (const cand of candidates) {
        if (constraints.every((c) => cmpConstraintHolds(cand, c))) return { ok: true, value: cand };
    }
    return { ok: false };
}

function solveConstraintMap(map) {
    const out = {};
    for (const k of Object.keys(map)) {
        const res = solveKeyConstraints(map[k]);
        if (!res.ok) return null;
        enc.setOwn(out, k, res.value);
    }
    return out;
}

function buildConstraintMap(ast) {
    if (!ast || typeof ast !== 'object') return null;
    if (ast.type === 'AND') {
        const l = buildConstraintMap(ast.left);
        if (!l) return null;
        const r = buildConstraintMap(ast.right);
        if (!r) return null;
        return constraintMerge(l, r);
    }
    if (ast.type === 'OR') {
        const l = buildConstraintMap(ast.left);
        if (l && solveConstraintMap(l)) return l;
        const r = buildConstraintMap(ast.right);
        if (r && solveConstraintMap(r)) return r;
        return null;
    }
    if (ast.type === 'IS_NULL') {
        if (typeof ast.operand !== 'string' || !Number.isNaN(parseFloat(ast.operand))) return null;
        const map = {};
        constraintAdd(map, ast.operand, { kind: 'isNull' });
        return map;
    }
    if (ast.type === 'IS_NOT_NULL') {
        if (typeof ast.operand !== 'string' || !Number.isNaN(parseFloat(ast.operand))) return null;
        const map = {};
        constraintAdd(map, ast.operand, { kind: 'isNotNull' });
        return map;
    }
    if (ast.type === 'COMPARISON') {
        const left = ast.left;
        if (typeof left !== 'string') return null;
        if (!Number.isNaN(parseFloat(left))) {
            // 左操作数为数值字面量：无因子约束（真实条件不会出现，保守返回空映射）
            return {};
        }
        const op = ast.operator;
        const map = {};
        if (ast.rightString === true) {
            if (!(op === '==' || op === '=' || op === '!=')) return null; // 字符串关系比较恒 false
            constraintAdd(map, left, { kind: 'cmp', op, rhs: ast.right, rhsIsString: true });
            return map;
        }
        const pf = parseFloat(ast.right);
        if (!Number.isNaN(pf)) {
            constraintAdd(map, left, { kind: 'cmp', op, rhs: pf, rhsIsString: false });
            return map;
        }
        if (typeof ast.right !== 'string') return null;
        // 右操作数为因子引用：把右键约束为 1，再对左键施加与 1 的比较
        constraintAdd(map, ast.right, { kind: 'cmp', op: '==', rhs: 1, rhsIsString: false });
        constraintAdd(map, left, { kind: 'cmp', op, rhs: 1, rhsIsString: false });
        return map;
    }
    return null;
}

function synthesizeSatisfying(ast) {
    const map = buildConstraintMap(ast);
    if (!map) return null;
    return solveConstraintMap(map);
}

function cloneWith(base, key, value, remove) {
    const out = {};
    for (const k of Object.keys(base)) {
        if (k === key) continue;
        enc.setOwn(out, k, base[k]);
    }
    if (!remove) enc.setOwn(out, key, value);
    return out;
}

function collectBoundaryCandidates(ast) {
    const out = [];
    const seen = new Set();
    const walk = (node) => {
        if (!node || typeof node !== 'object') return;
        if (node.type === 'AND' || node.type === 'OR') {
            walk(node.left);
            walk(node.right);
            return;
        }
        if (node.type !== 'COMPARISON') return;
        const left = node.left;
        if (typeof left !== 'string') return;
        if (!Number.isNaN(parseFloat(left))) return;
        let kind;
        let rhs;
        if (node.rightString === true) {
            kind = 'string';
            rhs = node.right;
            if (!['==', '=', '!='].includes(node.operator)) return;
        } else {
            const rv = parseFloat(node.right);
            if (Number.isNaN(rv) || !Number.isFinite(rv)) return;
            kind = 'number';
            rhs = rv;
            if (!['>', '<', '>=', '<=', '==', '=', '!='].includes(node.operator)) return;
        }
        const key = `${left}|${node.operator}|${String(rhs)}|${kind}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ key: left, op: node.operator, rhs, kind });
    };
    walk(ast);
    return out;
}

function buildFrameSpecs(ast, keys) {
    const specs = [];
    const seenIds = new Set();
    const addSpec = (id, factors, knownKeys) => {
        if (seenIds.has(id)) return;
        seenIds.add(id);
        specs.push({ id, factors, knownKeys: knownKeys === undefined ? null : knownKeys });
    };
    const mapAll = (fn) => {
        const o = {};
        for (const k of keys) enc.setOwn(o, k, fn(k));
        return o;
    };
    addSpec('empty', {});
    addSpec('empty-known-empty', {}, new Set());
    addSpec('all-null', mapAll(() => null));
    addSpec('all-zero', mapAll(() => 0));
    addSpec('all-one', mapAll(() => 1));
    addSpec('all-strings-7', mapAll(() => '7'));
    addSpec('all-nan', mapAll(() => NaN));
    const synth = synthesizeSatisfying(ast);
    let base;
    if (synth && Object.keys(synth).length > 0) {
        base = synth;
        addSpec('synthesized', base);
    } else {
        base = mapAll(() => 0);
        addSpec('synthesized-fallback-zero', base);
    }
    for (const k of keys) {
        addSpec(`per-key-null:${k}`, cloneWith(base, k, null, false));
        addSpec(`per-key-missing:${k}`, cloneWith(base, k, undefined, true));
        addSpec(`per-key-string7:${k}`, cloneWith(base, k, '7', false));
        addSpec(`per-key-nan:${k}`, cloneWith(base, k, NaN, false));
    }
    const boundaries = collectBoundaryCandidates(ast).slice(0, 32);
    for (const c of boundaries) {
        let nv;
        const baseVal = hasOwn(base, c.key) ? base[c.key] : undefined;
        if (c.kind === 'string') {
            if (c.op === '==' || c.op === '=') nv = baseVal === c.rhs ? `${c.rhs}__flip__` : c.rhs;
            else nv = baseVal === c.rhs ? `${c.rhs}__other__` : c.rhs;
        } else {
            switch (c.op) {
                case '>': nv = c.rhs; break;
                case '>=': nv = c.rhs - 0.000001; break;
                case '<': nv = c.rhs; break;
                case '<=': nv = c.rhs + 0.000001; break;
                case '==': case '=': nv = c.rhs + 1; break;
                case '!=': nv = c.rhs; break;
                default: nv = c.rhs;
            }
        }
        addSpec(`boundary:${c.key}:${c.op}:${String(c.rhs)}:${c.kind}`, cloneWith(base, c.key, nv, false));
    }
    return specs;
}

function buildRealConditionCase({ id, corpus, sourceId, active, label, meta, condition, availableSet, availableEncoded }) {
    const ce = new ConditionEvaluator();
    const parseRes = capture(() => ce.parseCondition(condition));
    const input = {
        condition,
        conditionKind: 'string',
        availableFactorIds: availableEncoded,
    };
    const expect = {};
    if (!parseRes.ok) {
        expect.$jsThrow = enc.encodeThrow(parseRes.error).$jsThrow;
        input.note = '真实条件解析失败（按当前源码录制，需人工确认）';
        const c = { id, corpus, sourceId, active, label, meta, input, expect };
        return c;
    }
    const ast = parseRes.value;
    expect.ast = enc.encodeValue(ast);
    expect.keys = sortStrings(ConditionEvaluator.collectFactorKeys(ast));
    const validateRes = capture(() => ce.validateCondition(ast, availableSet));
    if (!validateRes.ok) throw new Error(`real validate 异常 ${id}: ${validateRes.error && validateRes.error.message}`);
    expect.validate = { valid: validateRes.value.valid, errors: validateRes.value.errors };
    const rangeRes = capture(() => ConditionEvaluator.extractBuyRangeFromCondition(condition));
    if (!rangeRes.ok) throw new Error(`real extract 异常 ${id}`);
    expect.range = enc.encodeValue(rangeRes.value);
    expect.astNodeCount = countAstNodes(ast);

    const specs = buildFrameSpecs(ast, expect.keys);
    const framesIn = [];
    const framesOut = [];
    for (const spec of specs) {
        const known = spec.knownKeys; // null or Set
        const ev = capture(() => ce.evaluate(condition, spec.factors));
        const evAst = capture(() => ce.evaluate(ast, spec.factors));
        const tr = capture(() => ce.evaluateTri(condition, spec.factors, known));
        const rf = capture(() => ce._evaluateNodeTri(ast, spec.factors, known));
        const sc = capture(() => ce.evaluateWithScore(condition, spec.factors));
        if (ev.ok !== evAst.ok) throw new Error(`real 帧 evaluate string/AST 抛错不一致 ${id}/${spec.id}`);
        if (ev.ok && !enc.encodedEqual(enc.encodeValue(ev.value), enc.encodeValue(evAst.value))) {
            throw new Error(`real 帧 evaluate string/AST 不一致 ${id}/${spec.id}`);
        }
        if (!ev.ok || !tr.ok || !sc.ok) {
            throw new Error(`real 帧出现意外抛错 ${id}/${spec.id}: ${ev.error || tr.error || sc.error}`);
        }
        const evEnc = enc.encodeValue(ev.value);
        const triEnc = enc.encodeValue(tr.value);
        if (known === null && !enc.encodedEqual(evEnc, triEnc)) {
            throw new Error(`real 帧 knownKeys=null 时 tri!==evaluate ${id}/${spec.id}`);
        }
        const frameOut = {
            id: spec.id,
            evaluate: evEnc,
            evaluateTri: triEnc,
            score: enc.encodeValue(sc.value),
        };
        if (rf.ok) {
            const refEnc = enc.encodeValue(rf.value);
            if (enc.encodedEqual(triEnc, refEnc)) frameOut.triRef = refEnc;
            else frameOut.triRefObserved = refEnc;
        } else {
            frameOut.triRefObserved = enc.encodeThrow(rf.error);
        }
        if (known !== null && frameOut.triRefObserved !== undefined) {
            throw new Error(`real 帧 knownKeys truthy 时 evaluateTri/ref 不一致 ${id}/${spec.id}`);
        }
        framesIn.push({
            id: spec.id,
            factors: enc.encodeValue(spec.factors),
            knownKeys: spec.knownKeys === null ? null : enc.encodeValue(spec.knownKeys),
        });
        framesOut.push(frameOut);
    }
    input.frames = framesIn;
    expect.frames = framesOut;
    return { id, corpus, sourceId, active, label, meta, input, expect };
}

function countAstNodes(node) {
    if (!node || typeof node !== 'object') return 0;
    if (node.type === 'AND' || node.type === 'OR') return 1 + countAstNodes(node.left) + countAstNodes(node.right);
    return 1;
}

function buildRealConditions(matrix) {
    const availableKeys = sortStrings(matrix.factorKeys.keys);
    const availableSet = new Set(availableKeys);
    const availableEncoded = { $jsSet: availableKeys };
    const cases = [];
    const skipped = [];
    const corpusCounts = {};

    // 1. pointTypes（29 类，normal 无 condition 跳过；含全部 inactive）
    let ptCount = 0;
    for (const t of PT_ROUTER.POINT_TYPES) {
        if (typeof t.condition !== 'string' || t.condition.length === 0) {
            skipped.push({ source: 'pointType', id: t.id, reason: 'condition=null（无判据）' });
            continue;
        }
        ptCount++;
        cases.push(buildRealConditionCase({
            id: `CE-PT-${t.id}`,
            corpus: 'pointType',
            sourceId: t.id,
            active: !!t.active,
            label: t.label || null,
            meta: { typeId: t.id, active: !!t.active, label: t.label || null },
            condition: t.condition,
            availableSet,
            availableEncoded,
        }));
    }
    corpusCounts.pointTypes = { total: PT_ROUTER.POINT_TYPES.length, withCondition: ptCount, skipped: PT_ROUTER.POINT_TYPES.length - ptCount };

    // 2. sellPointTypes（7 类；normal condition()=null 跳过）
    let sptCount = 0;
    for (const t of SPT_ROUTER.SELL_POINT_TYPES) {
        const cond = typeof t.condition === 'function' ? t.condition() : null;
        if (typeof cond !== 'string' || cond.length === 0) {
            skipped.push({ source: 'sellPointType', id: t.id, reason: 'condition()=null' });
            continue;
        }
        sptCount++;
        cases.push(buildRealConditionCase({
            id: `CE-SPT-${t.id}`,
            corpus: 'sellPointType',
            sourceId: t.id,
            active: !!t.active,
            label: t.label || null,
            meta: { typeId: t.id, active: !!t.active, label: t.label || null },
            condition: cond,
            availableSet,
            availableEncoded,
        }));
    }
    corpusCounts.sellPointTypes = { total: SPT_ROUTER.SELL_POINT_TYPES.length, withCondition: sptCount, skipped: SPT_ROUTER.SELL_POINT_TYPES.length - sptCount };

    // 3. premise.confirmCondition（7 类型共用去重 1 条）
    const confirmTypes = PT_ROUTER.POINT_TYPES
        .filter((t) => t.premise && typeof t.premise.confirmCondition === 'string' && t.premise.confirmCondition.length > 0)
        .map((t) => t.id);
    const confirmTexts = sortStrings(new Set(PT_ROUTER.POINT_TYPES
        .filter((t) => t.premise && typeof t.premise.confirmCondition === 'string' && t.premise.confirmCondition.length > 0)
        .map((t) => t.premise.confirmCondition)));
    if (confirmTexts.length >= 1) {
        confirmTexts.forEach((text, i) => {
            cases.push(buildRealConditionCase({
                id: confirmTexts.length === 1 ? 'CE-PREM-MM_EARLY_CONFIRM' : `CE-PREM-CONFIRM-${i + 1}`,
                corpus: 'premise.confirmCondition',
                sourceId: 'MM_EARLY_CONFIRM_CONDITION',
                active: null,
                label: 'premise.confirmCondition',
                meta: { typeIds: confirmTypes, distinctCount: confirmTexts.length },
                condition: text,
                availableSet,
                availableEncoded,
            }));
        });
    }
    corpusCounts.premiseConfirmCondition = { typesWithPremise: confirmTypes.length, distinctTexts: confirmTexts.length, typeIds: confirmTypes };

    // 4. marketMakerBuyTypeCondition / notMarketMakerBuyTypeCondition
    const mmBuy = MM_TYPES.marketMakerBuyTypeCondition();
    const mmNotBuy = MM_TYPES.notMarketMakerBuyTypeCondition();
    cases.push(buildRealConditionCase({
        id: 'CE-MMT-BUY',
        corpus: 'marketMaker',
        sourceId: 'marketMakerBuyTypeCondition',
        active: null,
        label: 'marketMakerBuyTypeCondition',
        meta: { types: MM_TYPES.MARKET_MAKER_BUY_TYPES, functionName: 'marketMakerBuyTypeCondition' },
        condition: mmBuy,
        availableSet,
        availableEncoded,
    }));
    cases.push(buildRealConditionCase({
        id: 'CE-MMT-NOT_BUY',
        corpus: 'marketMaker',
        sourceId: 'notMarketMakerBuyTypeCondition',
        active: null,
        label: 'notMarketMakerBuyTypeCondition',
        meta: { types: MM_TYPES.MARKET_MAKER_BUY_TYPES, functionName: 'notMarketMakerBuyTypeCondition' },
        condition: mmNotBuy,
        availableSet,
        availableEncoded,
    }));
    corpusCounts.marketMaker = { functions: 2, types: MM_TYPES.MARKET_MAKER_BUY_TYPES.length };

    // 5. 主包 PACK_DEFINITION 全部腿（buy 22 + sell 40 = 62）
    const pack = DEPLOY.PACK_DEFINITION;
    pack.buyLegs.forEach((leg, i) => {
        cases.push(buildRealConditionCase({
            id: `CE-LEG-BUY-${String(i + 1).padStart(2, '0')}`,
            corpus: 'packLeg',
            sourceId: `buyLegs[${i}]`,
            active: null,
            label: leg.description || leg.pointType || null,
            meta: {
                kind: 'buy',
                index: i,
                priority: leg.priority ?? null,
                pointType: leg.pointType ?? null,
                buyPhase: leg.buyPhase ?? null,
                legId: leg.id ?? null,
            },
            condition: leg.condition,
            availableSet,
            availableEncoded,
        }));
    });
    pack.sellLegs.forEach((leg, i) => {
        cases.push(buildRealConditionCase({
            id: `CE-LEG-SELL-${String(i + 1).padStart(2, '0')}`,
            corpus: 'packLeg',
            sourceId: `sellLegs[${i}]`,
            active: null,
            label: leg.name || leg.description || leg.id || null,
            meta: {
                kind: 'sell',
                index: i,
                priority: leg.priority ?? null,
                legId: leg.id ?? null,
                name: leg.name ?? null,
                description: leg.description ?? null,
            },
            condition: leg.condition,
            availableSet,
            availableEncoded,
        }));
    });
    corpusCounts.packLegs = { entryName: DEPLOY.ENTRY_NAME || 'trading-standard-v1', buyLegs: pack.buyLegs.length, sellLegs: pack.sellLegs.length, total: pack.buyLegs.length + pack.sellLegs.length };

    return { cases, skipped, corpusCounts, availableKeys };
}

// ---------------------------------------------------------------------------
// fuzz-corpus：确定性合法表达式生成 + oracle 快照
// ---------------------------------------------------------------------------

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

function pick(rng, arr) {
    return arr[Math.floor(rng() * arr.length) % arr.length];
}

function buildFuzzCorpus(fuzzCount, fuzzSeed, matrix) {
    const rng = mulberry32(fuzzSeed);
    const factorKeyPool = sortStrings(matrix.factorKeys.keys);
    const LEFT_COMMON = [
        'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'x', 'y', 'z', 'v',
        '_a1', 'a1.b2', 'foo.bar', 'a.b.c', '12abc', '0x10', '1_0', '1e', 'Infinity', 'NaN',
        'age', 'tokenAgeSec', 'platform', 'boughtByPointType', 'lastExitKind', 'marketCap',
        'cheatGrade', 'narrativeRating', 'actTotalBnb', 'currentVsLaunchPct',
    ];
    const RIGHT_FACTOR_POOL = ['a', 'b', 'h', 'limit', 'age', 'tokenAgeSec', 'unknownKey'];
    const RIGHT_NUM_TOKENS = [
        '0', '1', '2', '3', '5', '7', '10', '20', '30', '50', '55', '70', '75', '80', '90', '100', '300', '600', '1000',
        '-1', '-2', '-10', '-0.5', '-0.05', '0.5', '.5', '1.', '1.5', '0.05', '1.33', '00.5', '-01',
        '1e3', '1e-3', '1e+3', '1E-3', '1e', '1e+', '1e-', '1e400', '1e-400',
        '12abc', '0x10', '1_0', '1..2', 'Infinity', '-Infinity', 'NaN', '01', '000', '.5e2', '-0',
    ];
    const STRINGS = [
        'flap', 'fourmeme', '', ' x ', 'market_maker_regular_pit', 'mm_early_confirm',
        '7', '0', 'abc', 'a b', 'x\ny', 'market_maker_late_pit', 'normal',
    ];
    const OPS = ['>', '>', '>=', '<', '<', '<=', '==', '==', '!=', '='];
    const BASE_FACTORS = {
        a: 1, b: 2, c: 3, d: 0, g: 3, h: 2, x: -1, y: 0.5,
        age: 1.2, tokenAgeSec: 72,
        platform: 'flap',
        boughtByPointType: 'market_maker_regular_pit',
        lastExitKind: 'mm_exit',
        marketCap: 8.5,
        cheatGrade: 0,
        narrativeRating: null,
        actTotalBnb: 2.5,
        currentVsLaunchPct: 100,
        tradesPerSecSinceLaunch: 2.1,
        blockGapLe1Pct16: 85,
        bundle2WalletBnbSharePct: 65,
        firstBlockBuySupplyPct: 15,
        launchBundleClusterSharePct: 30,
        tradedBlkCount: 20,
        holdersExDust: 10,
        profitPercent: 5,
        chg5Pct: 0,
        holdDuration: 30,
    };
    const BASE_KEYS = Object.keys(BASE_FACTORS).sort();
    const VALUE_PALETTE = [
        null, 0, 1, -1, 2, 3, 0.5, -0.5, 7, 12, 30, 55, 100, 600, 0.001, 1e3,
        NaN, Infinity, -Infinity, -0, '7', 'flap', 'fourmeme', '', 'x',
        'market_maker_regular_pit', 'mm_early_confirm', true, false,
        undefined,
    ];

    function pickLeft(rngLocal) {
        if (rngLocal() < 0.35) return pick(rngLocal, factorKeyPool);
        return pick(rngLocal, LEFT_COMMON);
    }

    function genAtom(rngLocal, state) {
        state.atoms++;
        const kindRoll = rngLocal();
        const left = pickLeft(rngLocal);
        if (kindRoll < 0.22) {
            const variants = [
                `${left} IS NULL`,
                `${left} IS NOT NULL`,
                `${left} ISNULL`,
                `${left} IS NOTNULL`,
                `${left} is null`,
                `${left} is not null`,
                `${left} Is Null`,
                `${left} Is Not Null`,
            ];
            return pick(rngLocal, variants);
        }
        const op = pick(rngLocal, OPS);
        let sep1 = ' ';
        let sep2 = ' ';
        const r = rngLocal();
        if (r < 0.12) { sep1 = ''; sep2 = ''; }
        else if (r < 0.2) { sep1 = '\t'; sep2 = ' '; }
        else if (r < 0.26) { sep1 = ' '; sep2 = '\n'; }
        else if (r < 0.3) { sep1 = '\u00a0'; sep2 = ' '; }
        let rhs;
        const rhsRoll = rngLocal();
        const allowString = op === '==' || op === '=' || op === '!=' || rngLocal() < 0.1;
        if (allowString && rhsRoll < 0.24) {
            rhs = `'${pick(rngLocal, STRINGS)}'`;
        } else if (rhsRoll < 0.36) {
            rhs = pick(rngLocal, RIGHT_FACTOR_POOL);
        } else {
            rhs = pick(rngLocal, RIGHT_NUM_TOKENS);
        }
        return `${left}${sep1}${op}${sep2}${rhs}`;
    }

    function genExpr(rngLocal, depth, state) {
        if (depth <= 0 || state.atoms >= state.maxAtoms || rngLocal() < 0.38) {
            return genAtom(rngLocal, state);
        }
        const isAnd = rngLocal() < 0.55;
        const joinVariants = isAnd
            ? [' AND ', ' and ', ' And ', ' AND', '\nAND ']
            : [' OR ', ' or ', ' Or ', ' OR', '\nOR '];
        const joiner = pick(rngLocal, joinVariants);
        const budget = state.maxAtoms - state.atoms;
        let n = 2;
        if (rngLocal() < 0.25 && budget >= 3) n = 3;
        if (budget <= 1) {
            return genAtom(rngLocal, state);
        }
        if (n > budget) n = budget;
        const parts = [];
        for (let i = 0; i < n; i++) {
            if (state.atoms >= state.maxAtoms) break;
            let part = genExpr(rngLocal, depth - 1, state);
            if (rngLocal() < 0.3) part = `(${part})`;
            parts.push(part);
        }
        if (parts.length === 0) return genAtom(rngLocal, state);
        return parts.join(joiner);
    }

    function makeValidCondition() {
        let attempt = 0;
        while (attempt < 100) {
            attempt++;
            const state = { atoms: 0, maxAtoms: rng() < 0.08 ? 24 : 10 };
            const depth = 2 + Math.floor(rng() * 4);
            let expr = genExpr(rng, depth, state);
            if (rng() < 0.15) expr = `  ${expr}  `;
            const ce = new ConditionEvaluator();
            try {
                ce.parseCondition(expr);
                return expr;
            } catch {
                // 继续重试（PRNG 状态确定性推进）
            }
        }
        throw new Error('fuzz 生成器连续 100 次未产出合法表达式');
    }

    const ce = new ConditionEvaluator();
    const cases = [];
    for (let i = 0; i < fuzzCount; i++) {
        const condition = makeValidCondition();
        const parsed = ce.parseCondition(condition);
        const ast = parsed;
        const keys = sortStrings(ConditionEvaluator.collectFactorKeys(ast));

        // 构造 factorResults：固定 BASE_FACTORS + 引用键随机覆盖（70% 给值；可显式 undefined）
        const factorEntries = [];
        const factorObj = {};
        for (const k of BASE_KEYS) {
            enc.setOwn(factorObj, k, BASE_FACTORS[k]);
        }
        for (const k of keys) {
            if (hasOwn(BASE_FACTORS, k)) {
                if (rng() < 0.25) {
                    enc.setOwn(factorObj, k, pick(rng, VALUE_PALETTE));
                }
                continue;
            }
            if (rng() < 0.72) {
                enc.setOwn(factorObj, k, pick(rng, VALUE_PALETTE));
            }
        }
        const useMapFactors = rng() < 0.15;
        let factorsValue;
        let encodedFactors;
        if (useMapFactors) {
            const entries = [];
            for (const k of Object.keys(factorObj).sort()) {
                entries.push([k, factorObj[k]]);
            }
            factorsValue = new Map(entries);
            encodedFactors = { $jsMap: entries.map(([k, v]) => [k, enc.encodeValue(v)]) };
        } else {
            factorsValue = factorObj;
            encodedFactors = enc.encodeValue(factorObj);
        }

        // knownKeys：35% null / 20% 空集 / 45% 引用键随机子集（含未在 factors 的键）
        const kRoll = rng();
        let knownValue;
        let encodedKnown;
        if (kRoll < 0.35) {
            knownValue = null;
            encodedKnown = null;
        } else if (kRoll < 0.55) {
            knownValue = new Set();
            encodedKnown = { $jsSet: [] };
        } else {
            const ks = [];
            for (const k of keys) if (rng() < 0.75) ks.push(k);
            const extraPool = ['zz_known_not_in_factors', 'a', 'b'];
            if (rng() < 0.3) ks.push(pick(rng, extraPool));
            const sorted = sortStrings(new Set(ks));
            knownValue = new Set(sorted);
            encodedKnown = { $jsSet: sorted };
        }

        // availableFactorIds：紧凑确定性集合（BASE 键 + 引用键随机覆盖），用于 validateCondition
        const avail = [];
        for (const k of BASE_KEYS) if (rng() < 0.7) avail.push(k);
        for (const k of keys) {
            if (rng() < 0.85) avail.push(k);
        }
        const availSorted = sortStrings(new Set(avail));
        const availSet = new Set(availSorted);

        const rValidate = capture(() => ce.validateCondition(ast, availSet));
        const rKeys = capture(() => ConditionEvaluator.collectFactorKeys(condition));
        const rRange = capture(() => ConditionEvaluator.extractBuyRangeFromCondition(condition));
        const rEval = capture(() => ce.evaluate(condition, factorsValue));
        const rEvalAst = capture(() => ce.evaluate(ast, factorsValue));
        const rTri = capture(() => ce.evaluateTri(condition, factorsValue, knownValue));
        const rTriRef = capture(() => ce._evaluateNodeTri(ast, factorsValue, knownValue));
        const rTriAst = capture(() => ce.evaluateTri(ast, factorsValue, knownValue));
        const rScore = capture(() => ce.evaluateWithScore(condition, factorsValue));

        if (rEval.ok !== rEvalAst.ok || (rEval.ok && !Object.is(rEval.value, rEvalAst.value))) {
            throw new Error(`fuzz 自检失败: evaluate string/AST 不一致 ${condition}`);
        }
        if (rTri.ok !== rTriAst.ok || (rTri.ok && !Object.is(rTri.value, rTriAst.value))) {
            throw new Error(`fuzz 自检失败: evaluateTri string/AST 不一致 ${condition}`);
        }
        const expect = {
            ast: enc.encodeValue(ast),
            validate: rValidate.ok ? { valid: rValidate.value.valid, errors: rValidate.value.errors } : enc.encodeThrow(rValidate.error),
            keys: rKeys.ok ? Array.from(rKeys.value).sort() : enc.encodeThrow(rKeys.error),
            range: rRange.ok ? enc.encodeValue(rRange.value) : enc.encodeThrow(rRange.error),
            evaluate: rEval.ok ? enc.encodeValue(rEval.value) : enc.encodeThrow(rEval.error),
            evaluateAst: rEvalAst.ok ? enc.encodeValue(rEvalAst.value) : enc.encodeThrow(rEvalAst.error),
            evaluateTri: rTri.ok ? enc.encodeValue(rTri.value) : enc.encodeThrow(rTri.error),
            evaluateTriAst: rTriAst.ok ? enc.encodeValue(rTriAst.value) : enc.encodeThrow(rTriAst.error),
            score: rScore.ok ? enc.encodeValue(rScore.value) : enc.encodeThrow(rScore.error),
        };
        if (rTri.ok && rTriRef.ok) {
            const a = enc.encodeValue(rTri.value);
            const b = enc.encodeValue(rTriRef.value);
            if (enc.encodedEqual(a, b)) expect.evaluateTriRef = b;
            else expect.evaluateTriRefObserved = b;
        } else if (rTri.ok && !rTriRef.ok) {
            expect.evaluateTriRefObserved = enc.encodeThrow(rTriRef.error);
        } else if (!rTri.ok && rTriRef.ok) {
            expect.evaluateTriRefObserved = enc.encodeValue(rTriRef.value);
        } else {
            const a = enc.encodeThrow(rTri.error);
            const b = enc.encodeThrow(rTriRef.error);
            if (enc.encodedEqual(a, b)) expect.evaluateTriRef = enc.encodeThrow(rTriRef.error);
        }
        if (knownValue && expect.evaluateTriRefObserved !== undefined) {
            throw new Error(`fuzz 自检失败: knownKeys truthy 时 evaluateTri/ref 不一致 ${condition}`);
        }
        const input = {
            condition,
            conditionKind: 'string',
            factors: encodedFactors,
            knownKeys: encodedKnown,
            availableFactorIds: { $jsSet: availSorted },
        };
        cases.push({
            id: `CE-FUZZ-${String(i + 1).padStart(4, '0')}`,
            input,
            expect,
        });
    }
    return cases;
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

function parseArgs(argv) {
    const o = {
        outDir: DEFAULT_OUT_DIR,
        fuzzCount: DEFAULT_FUZZ_COUNT,
        fuzzSeed: DEFAULT_FUZZ_SEED,
        only: null,
        help: false,
    };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const take = () => {
            if (i + 1 >= argv.length) throw new Error(`缺参数值: ${a}`);
            return argv[++i];
        };
        if (a === '--out-dir') o.outDir = path.resolve(take());
        else if (a === '--fuzz-count') {
            o.fuzzCount = Number(take());
            if (!Number.isInteger(o.fuzzCount) || o.fuzzCount < 1) throw new Error('--fuzz-count 必须是正整数');
        } else if (a === '--fuzz-seed') {
            const seedStr = take();
            const n = Number(seedStr);
            if (!Number.isFinite(n)) throw new Error('--fuzz-seed 必须是数字');
            o.fuzzSeed = n;
        } else if (a === '--only') o.only = new Set(take().split(',').map((s) => s.trim()).filter(Boolean));
        else if (a === '--help' || a === '-h') o.help = true;
        else throw new Error(`未知参数: ${a}`);
    }
    return o;
}

function usage() {
    console.log('用法: node scripts/rust-parity/record-strategy-fixtures.cjs [--out-dir <dir>] [--fuzz-count 500] [--fuzz-seed 20261224] [--only real,edge,fuzz]');
    console.log('零 DB 零网络；默认输出 rust/fixtures/strategy/conditions/{real-conditions,edge-syntax-eval,fuzz-corpus}.json');
}

function assertUniqueIds(name, cases) {
    const seen = new Set();
    for (const c of cases) {
        if (seen.has(c.id)) throw new Error(`${name} 用例 id 重复: ${c.id}`);
        seen.add(c.id);
    }
}

function main() {
    let args;
    try {
        args = parseArgs(process.argv.slice(2));
    } catch (e) {
        console.error('FATAL ' + e.message);
        return 2;
    }
    if (args.help) {
        usage();
        return 0;
    }
    const matrix = loadMatrix();
    const baseMeta = {
        schemaVersion: 1,
        module: MODULE_NAME,
        baselineCommit: matrix.baselineCommit || null,
        recordedAtGitHead: gitHead(),
        nodeVersion: process.version,
        generator: 'scripts/rust-parity/record-strategy-fixtures.cjs',
        sourceDigests: sourceDigests(),
        versions: {
            POINT_TYPE_VERSION: PT_ROUTER.POINT_TYPE_VERSION,
            SELL_POINT_TYPE_VERSION: SPT_ROUTER.SELL_POINT_TYPE_VERSION,
        },
    };

    fs.mkdirSync(args.outDir, { recursive: true });
    const written = [];
    const want = (k) => !args.only || args.only.has(k);

    function writeFixture(file, data, pretty) {
        assertUniqueIds(file, data.cases);
        const text = enc.canonicalStringify(data, pretty) + '\n';
        const sha = enc.sha256(text);
        const outPath = path.join(args.outDir, file);
        fs.writeFileSync(outPath, text, 'utf8');
        const reread = fs.readFileSync(outPath, 'utf8');
        const parsed = JSON.parse(reread);
        if (parsed.cases.length !== data.cases.length) throw new Error(`自检失败: ${file} 回读条数不一致`);
        if (enc.sha256(reread) !== sha) throw new Error(`自检失败: ${file} sha256 回读不一致`);
        const info = { file, outPath, cases: data.cases.length, bytes: Buffer.byteLength(text, 'utf8'), sha256: sha };
        written.push(info);
        return info;
    }

    if (want('real')) {
        const { cases, skipped, corpusCounts, availableKeys } = buildRealConditions(matrix);
        const data = {
            ...baseMeta,
            fixture: 'real-conditions',
            encoding: ENCODING_SCHEMA_NOTE,
            inputSemantics: INPUT_SEMANTICS_NOTE,
            availableFactorKeys: {
                count: availableKeys.length,
                sha256: enc.sha256(JSON.stringify(availableKeys)),
                source: 'docs/rust-migration/pointtype-arm-matrix.json → factorKeys.keys（sorted）',
            },
            corpus: corpusCounts,
            skipped,
            knownJsDivergences: [KNOWN_JS_DIVERGENCE_NOTE],
            notes: [
                '每个真实条件用例字段：input.{condition,conditionKind,availableFactorIds,frames[]}，expect.{ast,keys,validate,range,astNodeCount,frames[]}。',
                'frames 含：empty / empty-known-empty / all-null / all-zero / all-one / all-strings-7 / all-nan / synthesized（AST 引导合成）/ per-key-{null,missing,string7,nan}:<key> / boundary:<key>:<op>:<rhs>:<kind>。',
                '每个帧由 JS oracle 实际运行并录制 evaluate / evaluateTri / evaluateWithScore；knownKeys=null 帧已断言 evaluateTri===evaluate。递归 _evaluateNodeTri 实测一致时写 triRef，不一致（见 knownJsDivergences）时写 triRefObserved。',
                'pointType 语料来自 require(src/market-analysis/point-type-router.js) 的 POINT_TYPES（含 active:false 全部 18 类；normal condition=null 已列 skipped）。',
                'sellPointType 语料来自 require(src/market-analysis/sell-point-type-router.js) 的 SELL_POINT_TYPES[i].condition()（normal=null 已列 skipped）。',
                'premise.confirmCondition 来自 POINT_TYPES[i].premise.confirmCondition（7 类型去重）。',
                'marketMaker 两函数来自 src/market-analysis/market-maker-types.js。',
                '主包腿来自 scripts/deploy-trading-strategy.cjs 的 PACK_DEFINITION（buyLegs 22 + sellLegs 40 = 62，无需 DB）。',
            ],
        };
        data.cases = cases;
        const info = writeFixture('real-conditions.json', data, false);
        console.log(`[real] ${info.file}: cases=${info.cases} bytes=${info.bytes} sha256=${info.sha256}`);
        console.log(`       corpus=${JSON.stringify(corpusCounts)} skipped=${skipped.length}`);
    }

    if (want('edge')) {
        const cases = buildEdgeCases();
        const byGroup = {};
        for (const c of cases) byGroup[c.group] = (byGroup[c.group] || 0) + 1;
        const data = {
            ...baseMeta,
            fixture: 'edge-syntax-eval',
            encoding: ENCODING_SCHEMA_NOTE,
            inputSemantics: INPUT_SEMANTICS_NOTE,
            knownJsDivergences: [KNOWN_JS_DIVERGENCE_NOTE],
            note: '每条用例带 op 字段显式分派（parseCondition/evaluate/evaluateNode/evaluateTri/evaluateTriRef/validateCondition/collectFactorKeys/extractBuyRangeFromCondition/walkBuyRange/evaluateWithScore/cacheSemantics/clearCache）。evaluateTri 用例期望取自公开 evaluateTri；truthy knownKeys 时断言 _evaluateNodeTri 与之逐位一致并写 triRef，falsy knownKeys 不一致时写 triRefObserved（见 knownJsDivergences）。',
            jsOnlyNote: 'jsOnly:true 表示依赖 JS 弱类型/原型链/非 Set availableFactorIds 等 Rust 强类型 API 无法直接表达的 JS 行为，仅作行为记录（OPEN-7/OPEN-8/T3/T5）。',
            skipped: [
                { case: 'parseCondition(new String("a > 1"))', reason: 'boxed String 无法用 JSON 表达' },
                { case: 'Object.create(null) factors', reason: '无原型对象无法用 schema v1 JSON 表达（Map 形态已覆盖）' },
                { case: 'Map 对象身份键', reason: 'JSON 无法表达对象身份（$jsRef 不在 T1 协议内）' },
            ],
            counts: { total: cases.length, byGroup },
            cases,
        };
        const info = writeFixture('edge-syntax-eval.json', data, true);
        console.log(`[edge] ${info.file}: cases=${info.cases} bytes=${info.bytes} sha256=${info.sha256}`);
        console.log(`       groups=${JSON.stringify(byGroup)}`);
    }

    if (want('fuzz')) {
        const cases = buildFuzzCorpus(args.fuzzCount, args.fuzzSeed, matrix);
        const data = {
            ...baseMeta,
            fixture: 'fuzz-corpus',
            fuzz: { seed: args.fuzzSeed, count: args.fuzzCount, generator: 'mulberry32 + 递归语法树（深度 2..5，原子数 ≤10 偶发 ≤24；生成后经 parseCondition 验证，必为合法表达式）' },
            encoding: ENCODING_SCHEMA_NOTE,
            inputSemantics: INPUT_SEMANTICS_NOTE,
            knownJsDivergences: [KNOWN_JS_DIVERGENCE_NOTE],
            note: '每条用例：input.{condition,conditionKind,factors,knownKeys,availableFactorIds}；expect.{ast,validate,keys,range,evaluate,evaluateAst,evaluateTri,evaluateTriAst,score} 及 evaluateTriRef（一致时）或 evaluateTriRefObserved（falsy knownKeys 分叉时）。factors 为固定 BASE_FACTORS 叠加引用键随机覆盖（72% 给值，15% 用例 $jsMap 形态）；knownKeys 35% null / 20% 空集 / 45% 子集；录制时已断言 evaluate string/AST、evaluateTri string/AST 逐位一致，truthy knownKeys 时 evaluateTri/ref 一致。默认仅生成合法表达式（非法语法边界见 edge-syntax-eval.json）；--fuzz-count 可放大规模复跑。',
            cases,
        };
        const info = writeFixture('fuzz-corpus.json', data, false);
        console.log(`[fuzz] ${info.file}: cases=${info.cases} bytes=${info.bytes} sha256=${info.sha256}`);
        console.log(`       seed=${args.fuzzSeed} count=${args.fuzzCount}`);
    }

    // 独立回读自检
    for (const w of written) {
        if (!fs.existsSync(w.outPath)) throw new Error(`自检失败: 文件不存在 ${w.outPath}`);
        const parsed = JSON.parse(fs.readFileSync(w.outPath, 'utf8'));
        if (!Array.isArray(parsed.cases) || parsed.cases.length !== w.cases) throw new Error(`自检失败: ${w.file} 用例数不符`);
        for (const c of parsed.cases) {
            if (!c.id || !c.input || !c.expect) throw new Error(`自检失败: ${w.file} 存在结构不完整用例`);
        }
    }
    console.log('DONE ' + written.map((w) => `${w.file}(cases=${w.cases},sha256=${w.sha256})`).join(' '));
    return 0;
}

if (require.main === module) {
    try {
        process.exitCode = main();
    } catch (e) {
        console.error('FATAL', e && e.stack || e);
        process.exitCode = 1;
    }
}

module.exports = {
    main,
    buildEdgeCases,
    buildRealConditions,
    buildFuzzCorpus,
    runOp,
    synthesizeSatisfying,
};
