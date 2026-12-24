#!/usr/bin/env node
// M1-CORE 叶子模块 JS oracle fixture 录制器（零 DB 零网络）。
// 产物：
//   rust/fixtures/core/js-numeric.json    richer-core::jsnum（ECMAScript 数值语义，Node v23.4.0 实测）
//   rust/fixtures/core/launch-price.json  richer-core::launch_price（src/market-analysis/launch-price.js 全量）
//
// 所有期望值均由真实 Node 运行得出（逐条调用 V8/真实 JS 模块），不手写猜测：
//   - js-numeric：直接调用 Number/String/parseFloat/parseInt/Math.*/位运算/JSON.* 等真实 JS 语义；
//   - launch-price：require 真实 src/market-analysis/launch-price.js；fitFlapP0Bnb 的中间轨迹
//     （seed/bestL0/accepts/第 0/299/1799 轮快照）通过 Function.prototype.toString() 提取真实函数
//     源码、仅注入只读观测语句后以同一 mulberry32 运行，并逐例断言 Object.is(p0, 真实导出结果)；
//   - 缓存指纹/行解析：按规格实现后与真实 FourMemeFactorAggregator._fitFlapP0/_loadFlapP0Cache
//     临时文件往返核对（os.tmpdir，结束即删）。
//
// 编码协议（统一走 core-fixture-codec.cjs，与 T1/T3 同一实现）：$jsNumber（NaN/±Infinity/-0）、
// $jsUndefined、$jsThrow:{name,message}、$jsBigInt（{"$jsBigInt":"<十进制整数>"}，encode/decode/validate
// 均已支持；用于 to_number_value/p0_bnb_from_max_raising 的 BigInt 入参）。header jsModule 允许 string 或 string[]。
//
// 用法：node scripts/rust-parity/record-core-leaf-fixtures.cjs [--out-dir <dir>]
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'core');
const BASELINE_COMMIT = '093732b3';
const BASELINE_COMMIT_FULL = '093732b360a3301b47c136114567afcf3b8284df';

const LP_PATH = path.join(ROOT, 'src', 'market-analysis', 'launch-price.js');
const FA_PATH = path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js');
const LP = require(LP_PATH);
const FA = require(FA_PATH);
const LP_SRC = fs.readFileSync(LP_PATH, 'utf8');
const { encode, validateEncoded, validateJsModuleHeader } = require('./core-fixture-codec.cjs');

// ---------------------------------------------------------------------------
// 编码协议 / 位级工具
// ---------------------------------------------------------------------------

function capture(fn) {
    try { return { ok: true, value: fn() }; } catch (e) { return { ok: false, error: e }; }
}

function encodeThrow(err) {
    const name = err && err.name ? String(err.name) : 'Error';
    const message = err && err.message !== undefined ? String(err.message) : String(err);
    return { $jsThrow: { name, message } };
}

const _dv = new DataView(new ArrayBuffer(8));
function f64ToBitsBe(x) {
    _dv.setFloat64(0, x, false);
    return _dv.getUint32(0, false).toString(16).padStart(8, '0')
        + _dv.getUint32(4, false).toString(16).padStart(8, '0');
}
function f64FromU32Pair(hi, lo) {
    _dv.setUint32(0, hi >>> 0, false);
    _dv.setUint32(4, lo >>> 0, false);
    return _dv.getFloat64(0, false);
}
function bitsToBigInt(x) {
    _dv.setFloat64(0, x, false);
    return (BigInt(_dv.getUint32(0, false)) << 32n) | BigInt(_dv.getUint32(4, false));
}
function fromBitsBigInt(b) {
    const u = BigInt.asUintN(64, b);
    return f64FromU32Pair(Number((u >> 32n) & 0xffffffffn), Number(u & 0xffffffffn));
}
function bitsOrNull(x) {
    if (typeof x !== 'number') return null;
    if (Number.isNaN(x)) return null; // NaN payload 不稳定（V8 Math.log(-1)=7ff4000000000000），以 $jsNumber 结构比较
    return f64ToBitsBe(x);
}

// ---------------------------------------------------------------------------
// 确定性 PRNG（从真实 launch-price.js 源码提取 mulberry32，不手抄）
// ---------------------------------------------------------------------------

function extractMulberry32() {
    const m = LP_SRC.match(/function mulberry32\(a\) \{[\s\S]*?\n\}/);
    if (!m) throw new Error('launch-price.js 中未找到 mulberry32 源码');
    if (!m[0].includes('0x6D2B79F5')) throw new Error('mulberry32 源码锚缺失');
    const fn = new Function('return (' + m[0] + ')')();
    if (typeof fn !== 'function') throw new Error('mulberry32 提取失败');
    return fn;
}
const realMulberry32 = extractMulberry32();

function nextU32(rnd) {
    return Math.floor(rnd() * 4294967296) >>> 0;
}
function randomFiniteBits(rnd, opts = {}) {
    const positiveOnly = !!opts.positiveOnly;
    for (;;) {
        let hi = nextU32(rnd);
        const lo = nextU32(rnd);
        if (positiveOnly) hi &= 0x7fffffff;
        const x = f64FromU32Pair(hi, lo);
        if (!Number.isFinite(x)) continue;
        if (!opts.allowZero && (x === 0)) continue;
        return x;
    }
}
function randomInRange(rnd, a, b) {
    return a + (b - a) * rnd();
}

// ---------------------------------------------------------------------------
// 通用 case 构造
// ---------------------------------------------------------------------------

function makeCollector() {
    const fixtures = [];
    const counters = {};
    const groups = {};
    function nextId(prefix, pad = 4) {
        counters[prefix] = (counters[prefix] || 0) + 1;
        return `${prefix}-${String(counters[prefix]).padStart(pad, '0')}`;
    }
    return {
        fixtures,
        groups,
        nextId,
        push(group, c) {
            fixtures.push(c);
            groups[group] = (groups[group] || 0) + 1;
        },
    };
}

function sourceDigests(files) {
    const out = {};
    for (const rel of files) {
        const p = path.join(ROOT, rel);
        if (!fs.existsSync(p)) throw new Error(`源文件不存在: ${rel}`);
        out[rel] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    }
    return out;
}

function gitHead() {
    try {
        return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    } catch {
        return null;
    }
}

function oracleInfo() {
    return {
        node: process.version,
        v8: process.versions.v8,
    };
}

// ===========================================================================
// 1) js-numeric.json
// ===========================================================================

const JS_NUMERIC_ENCODING_NOTE = {
    $jsNumber: '{"$jsNumber":"NaN"|"Infinity"|"-Infinity"|"-0"}',
    $jsUndefined: '{"$jsUndefined":true}',
    $jsBigInt: '{"$jsBigInt":"<十进制整数>"}（^-?\\d+$；core-fixture-codec 统一 encode/decode；输入解码为 JS BigInt，用于 to_number_value/to_string_value/比较的 BigInt 用例）',
    $jsThrow: '{"$jsThrow":{"name":"RangeError"|"TypeError"|"SyntaxError"|"Error","message":"<Node v23.4.0 实测逐字文案>"}}（仅期望输出）',
};
const JS_NUMERIC_INPUT_NOTE = {
    'inputs': '输入值按上述编码解码为真实 JS 值后调用真实 JS 原语；键缺席=参数省略，$jsUndefined=显式 undefined。',
    'x_bits_be/expected_bits_be': '16 位大端 hex（DataView.setFloat64→getUint32(0)/getUint32(4)）。expected_bits_be 仅当结果为 number 且非 NaN（NaN payload 依 V8 内部运算而异，如 Math.log(-1) 得 0x7ff4000000000000；NaN 以 $jsNumber 结构比较）；±0/±Infinity 附 bits。',
    'ops': 'op 名与 spec §6.1 一致，另含扩展 op：to_number_value / to_string_value / to_fixed_to_f64 / global_is_finite / global_is_nan / number_constants / strict_equal / loose_equal / object_is / same_value_zero / array_includes / array_index_of / logical_or / logical_and / nullish_coalesce / json_parse_number。',
    'compare': '字符串/布尔/结构/数组序/编码串逐位一致；标准 JSON 数值浮点 abs/rel ≤ 1e-9；bits 字段供逐位硬断言。',
    'qa_b1_b4': 'QA 补录：tie 反例 jsnum-str-tie-0001..0003（bits 4311a9745977b851/42b9639a44af5290/42d6eaac64f9c128）+ ±1/±2 邻域 + token_amount≈1e14 位型 fuzz 250（seed 0x5A17ED，group number_to_string-tie-range）；JS 空白集全码点 + U+0085/U+180E/U+200B/U+001C-1F 反例（group string_to_number-ws / parse_float-ws / parse_int-ws）；大进制反例 0x3e1766e34ad651b9d890ca7（bits 458f0bb371a56b29）+ hex/bin/oct 定向大整数 fuzz 各 100（group string_to_number-bigradix-fuzz）；parseInt("-0")；toFixed/toPrecision/toExponential undefined vs null 与大整数/tie 边界；pow 特殊值表补全；$jsBigInt 输入由 core-fixture-codec 统一编解码。',
};

function buildJsNumericFixtures() {
    const col = makeCollector();

    function add(prefix, group, op, inputRaw, compute, meta = {}) {
        const r = capture(compute);
        const encInput = encode(inputRaw);
        const c = {
            id: meta.id || col.nextId(prefix, meta.pad || 4),
            group,
            op,
            input: encInput,
            expected: r.ok ? encode(r.value) : encodeThrow(r.error),
        };
        if (r.ok && typeof r.value === 'number' && !Number.isNaN(r.value)) {
            c.expected_bits_be = f64ToBitsBe(r.value);
        }
        if (Object.prototype.hasOwnProperty.call(inputRaw, 'x') && typeof inputRaw.x === 'number' && !Number.isNaN(inputRaw.x)) {
            c.x_bits_be = f64ToBitsBe(inputRaw.x);
        }
        if (meta.sourceTest) c.sourceTest = meta.sourceTest;
        if (meta.note) c.note = meta.note;
        if (meta.jsOnly) c.jsOnly = true;
        col.push(group, c);
    }

    const SRC_JS = 'docs/rust-migration/specs/richer-core/js-numeric.md';
    const TIE1 = f64FromU32Pair(0x4311a974, 0x5977b851);
    const TIE2 = f64FromU32Pair(0x42b9639a, 0x44af5290);
    const TIE3 = f64FromU32Pair(0x42d6eaac, 0x64f9c128);

    // ── 3.1 Number → String ────────────────────────────────────────────────
    {
        const values = [
            0, -0, 0.1 + 0.2, 1 / 3, 1e-6, 1e-7, 1.5e-7, 1e-8, 5.546e-9, 4.496173469e-9,
            3.1888e-10, 5e-324, 2.2250738585072014e-308, Number.MAX_VALUE, 1e20, 1e21,
            999999999999999900000, 123456789012345680000, 12345678901234568, 1.005, 2.675,
            1.2345678901234566e-9, 0.00000123456789, NaN, Infinity, -Infinity,
            5.726635762198851e-9, 17566378.978682518, 5.546337995470633e-9, 6.14 / (107036752 + 1e9),
            14100000000000000000, 1e22, 1e-5, 0.000001, 1e-9, 1e-10, -1e-7, -1e-8, -1e20, -1e21,
            0.0000009999999999, 9007199254740991, 9007199254740992, 9007199254740993,
            -1.7976931348623157e308, 2.225073858507201e-308, 1.0000000000000002,
            4.503599627370496e15, 4.503599627370497e15, 4294967296, 4294967296.5,
            1e-300, 1e300, -0.0 + 0, -5e-324,
        ];
        // 阈值/关键点邻域（位模式 ±1/±2）：1e-7 / 1e21 / 1e-6 / 0.1 / 1.005 / 2.675 等
        const neighborSeeds = [1e-6, 1e-7, 1e21, 1e20, 1, 0.1, 1.005, 2.675, 5e-324, Number.MAX_VALUE, 1e-308, 1e21 + 1e5];
        const seen = new Set();
        const all = [];
        for (const v of values) {
            const key = bitsOrNull(v) === null ? `nan` : bitsOrNull(v);
            if (seen.has(key)) continue;
            seen.add(key);
            all.push(v);
        }
        for (const s of neighborSeeds) {
            const base = bitsToBigInt(s);
            for (const d of [-2n, -1n, 1n, 2n]) {
                const v = fromBitsBigInt(base + d);
                if (!Number.isFinite(v)) continue;
                const key = f64ToBitsBe(v);
                if (seen.has(key)) continue;
                seen.add(key);
                all.push(v);
            }
        }
        for (const x of all) {
            add('jsnum-str', 'number_to_string', 'number_to_string', { x }, () => String(x), { sourceTest: SRC_JS + '#3.1' });
        }
        const rnd = realMulberry32(0x51A7C0DE);
        for (let i = 0; i < 500; i++) {
            const x = randomFiniteBits(rnd, { allowZero: true });
            add('jsnum-str', 'number_to_string-fuzz', 'number_to_string', { x }, () => String(x), { sourceTest: SRC_JS + '#3.1' });
        }
        // QA B1 tie 反例（V8 最短串 tie-even；Rust {:e}/Display 会给出不同数字）
        const ties = [
            ['jsnum-str-tie-0001', 0x4311a974, 0x5977b851, '1242847946599956.2', 'Rust {:e} 错为 1.2428479465999563e15'],
            ['jsnum-str-tie-0002', 0x42b9639a, 0x44af5290, '27915580649298.562', 'tie 反例'],
            ['jsnum-str-tie-0003', 0x42d6eaac, 0x64f9c128, '100788681828100.62', 'token_amount≈1e14 量级 tie；Rust {:e} 错为 1.0078868182810063e14'],
        ];
        for (const [id, hi, lo, expectStr, note] of ties) {
            const x = f64FromU32Pair(hi, lo);
            const bits = `${hi.toString(16).padStart(8, '0')}${lo.toString(16).padStart(8, '0')}`;
            if (f64ToBitsBe(x) !== bits) throw new Error(`${id} bits 锚不匹配`);
            if (String(x) !== expectStr) throw new Error(`${id} V8 String 锚不匹配: ${String(x)} !== ${expectStr}`);
            add('jsnum-str', 'number_to_string-tie', 'number_to_string', { x }, () => String(x), {
                id, sourceTest: SRC_JS + '#3.1/§4/§6.3', note: `${note}；bits_be=${bits}；V8 String=${JSON.stringify(expectStr)}`,
            });
        }
        for (let ti = 0; ti < ties.length; ti++) {
            const [, hi, lo] = ties[ti];
            const base = (BigInt(hi) << 32n) | BigInt(lo);
            for (const d of [-2n, -1n, 1n, 2n]) {
                const v = fromBitsBigInt(base + d);
                if (!Number.isFinite(v)) continue;
                const label = d < 0n ? `nm${-d}` : `p${d}`;
                add('jsnum-str', 'number_to_string-tie', 'number_to_string', { x: v }, () => String(v), {
                    id: `jsnum-str-tie-000${ti + 1}-${label}`, sourceTest: SRC_JS + '#3.1',
                });
            }
        }
        // token_amount 量级 ~1e14 随机位型 fuzz（固定 seed 0x5A17ED；spec §6.3 jsnum-str-tie-range）
        const rndTie = realMulberry32(0x5A17ED);
        for (let i = 0; i < 250; i++) {
            const hi = ((0x42A + Math.floor(rndTie() * 7)) << 20) | Math.floor(rndTie() * 0x100000);
            const lo = Math.floor(rndTie() * 4294967296);
            const x = f64FromU32Pair(hi, lo);
            if (!Number.isFinite(x)) continue;
            add('jsnum-str', 'number_to_string-tie-range', 'number_to_string', { x }, () => String(x), {
                id: `jsnum-str-tie-range-${String(i + 1).padStart(4, '0')}`, sourceTest: SRC_JS + '#3.1/§6.3',
            });
        }
    }

    // ── to_string_value / to_number_value（Value Like）──────────────────────
    {
        const stringVals = [undefined, null, true, false, 0, -0, NaN, Infinity, -Infinity, 1.5, 'abc', '', [], [1, 2], [null, undefined], [5], {}, { a: 1 },
            0n, 1n, -1n, 14100000000000000000n, 10n ** 400n, -(10n ** 400n), 2n ** 64n, -(2n ** 64n)];
        for (const v of stringVals) {
            add('jsnum-tostr', 'to_string_value', 'to_string_value', { v }, () => String(v), { sourceTest: SRC_JS + '#3.1' });
        }
        const numVals = [
            undefined, null, true, false, '', '  ', '0x10', 'Infinity', 'abc', ' \u00a0 5 ', '-0', 0, -0, NaN, Infinity, -Infinity,
            [], [5], [1, 2], [null], [[3]], {}, { a: 1 },
            14100000000000000000n, 14100000000000000001n, 9007199254740993n, 9007199254740992n,
            10n ** 400n, -(10n ** 400n), -1n, 0n, 2n ** 53n + 1n, 2n ** 64n, -(2n ** 64n), 2n ** 64n - 1n, 10n ** 20n,
        ];
        for (const v of numVals) {
            const label = typeof v === 'bigint' ? `Number(${v.toString()}n)` : `Number(${typeof v})`;
            const isObjQuirk = v !== null && typeof v === 'object';
            add('jsnum-tonum', 'to_number_value', 'to_number_value', { v }, () => Number(v), { sourceTest: SRC_JS + '#3.2', note: label, jsOnly: isObjQuirk });
        }
    }

    // ── 3.2 String → Number ────────────────────────────────────────────────
    {
        const strings = [
            '', ' ', '\t\n\r', '\u00a01\u00a0', '\ufeff2', '\u20283\u2029', '\u000b1\u000c', '\u30001\u3000',
            '\u200b1', '\u180e1', '\u20021',
            '-0', '+0', '0', '-0.0e5', '-0.0', '01', '010', '1.', '.5', '+.5', '-.5', '1e3', '1E-3', '1e+3', '1e-3',
            '0x10', '0X10', '  0x10  ', '0xdeadbeef', '0x', '0x-1', '-0x10', '+0x10', '0b101', '0B101', '0b', '0b2', '0b102',
            '0o17', '0O17', '0o', '0o8', '0x1f', '0X1F', '0x1ffffffffffffffffffffffff', '0xffffffffffffffff', '0x10000000000000000',
            '0b' + '1'.repeat(53), '0o777777777777777777777',
            'Infinity', '+Infinity', '-Infinity', 'infinity', '-infinity', '+infinity', 'INFINITY', 'NaN', 'nan',
            '1_000', '1,000', '12px', '1e', '1e+', '1e-', 'e3', '.', '+', '-', '1.2.3', '1.2e3.4', '1 2', '- 1', '--1', '\u00b11',
            '1e309', '-1e309', '1e-400', '-1e-400', '1e-324', '-1e-324', '2.2250738585072014e-308', '5e-324',
            '9007199254740993', '9007199254740992', '9007199254740991', '14100000000000000000', '10000000000000000000000',
            '123456789012345678901234567890.123456789', '0.000000000000000000000000001', '1e21', '1e20', '1e-7', '-1e-7',
            '1e+308', '1.7976931348623157e308', '1.7976931348623159e308', '+ 1', '0x1p3', '0xg', '0b', '0o9',
        ];
        for (const s of strings) {
            add('jsnum-strnum', 'string_to_number', 'string_to_number', { s }, () => Number(s), { sourceTest: SRC_JS + '#3.2' });
        }
        // 确定性随机字符串 fuzz（合法/非法混合）
        const rnd = realMulberry32(0x51A7F00D);
        function randDigits(r, n) { let s = ''; for (let i = 0; i < n; i++) s += String(Math.floor(r() * 10)); return s; }
        for (let i = 0; i < 120; i++) {
            const kind = Math.floor(rnd() * 8);
            let s;
            if (kind === 0) {
                const sign = rnd() < 0.4 ? (rnd() < 0.5 ? '-' : '+') : '';
                s = sign + randDigits(rnd, 1 + Math.floor(rnd() * 12)) + (rnd() < 0.6 ? '.' + randDigits(rnd, 1 + Math.floor(rnd() * 12)) : '');
            } else if (kind === 1) {
                s = randDigits(rnd, 1 + Math.floor(rnd() * 6)) + (rnd() < 0.5 ? 'e' : 'E') + (rnd() < 0.5 ? '-' : '+') + randDigits(rnd, 1 + Math.floor(rnd() * 3));
            } else if (kind === 2) {
                s = '0x' + randDigits(rnd, 1 + Math.floor(rnd() * 20)).replace(/[0-9]/g, (d) => '0123456789abcdef'[Math.floor(rnd() * 16)]);
            } else if (kind === 3) {
                s = '0b' + randDigits(rnd, 1 + Math.floor(rnd() * 20)).replace(/[0-9]/g, () => (rnd() < 0.5 ? '0' : '1'));
            } else if (kind === 4) {
                s = '0o' + randDigits(rnd, 1 + Math.floor(rnd() * 12)).replace(/[0-9]/g, () => String(Math.floor(rnd() * 8)));
            } else if (kind === 5) {
                s = ['', ' ', '\t', '\u00a0', '\ufeff', '\u200b'][Math.floor(rnd() * 6)] + randDigits(rnd, 1 + Math.floor(rnd() * 5)) + ['', ' ', 'x', '\n', 'px', '_1', ',5'][Math.floor(rnd() * 7)];
            } else if (kind === 6) {
                s = '.' + randDigits(rnd, 1 + Math.floor(rnd() * 8)) + (rnd() < 0.4 ? 'e' + randDigits(rnd, 1) : '');
            } else {
                s = ['Infinity', '-Infinity', '+Infinity', 'infinity', 'NaN', '', '--', '0x', '0b', '.'][Math.floor(rnd() * 10)];
            }
            add('jsnum-strnum', 'string_to_number-fuzz', 'string_to_number', { s }, () => Number(s), { sourceTest: SRC_JS + '#3.2' });
        }
    }

    // ── 3.2.1 JS 空白集精确码点表 + U+0085/U+180E/U+200B/U+001C-1F 反例（QA B4）──
    {
        const wsCodePoints = [0x0009, 0x000A, 0x000B, 0x000C, 0x000D, 0x0020, 0x00A0, 0x1680,
            0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200A,
            0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF];
        const nonWsCodePoints = [0x0085, 0x180E, 0x200B, 0x001C, 0x001D, 0x001E, 0x001F, 0x2060];
        const tag = (cp) => `u${cp.toString(16).padStart(4, '0')}`;
        for (const cp of wsCodePoints) {
            const c = String.fromCodePoint(cp);
            const t = tag(cp);
            add('jsnum-strnum-ws', 'string_to_number-ws', 'string_to_number', { s: c + '1' }, () => Number(c + '1'), { id: `jsnum-strnum-ws-${t}-lead`, sourceTest: SRC_JS + '#3.2.1' });
            add('jsnum-strnum-ws', 'string_to_number-ws', 'string_to_number', { s: '1' + c }, () => Number('1' + c), { id: `jsnum-strnum-ws-${t}-trail`, sourceTest: SRC_JS + '#3.2.1' });
            add('jsnum-pf-ws', 'parse_float-ws', 'parse_float', { s: c + '1' }, () => parseFloat(c + '1'), { id: `jsnum-pf-ws-${t}-lead`, sourceTest: SRC_JS + '#3.3/§3.2.1' });
            add('jsnum-pi-ws', 'parse_int-ws', 'parse_int', { s: c + '1' }, () => parseInt(c + '1'), { id: `jsnum-pi-ws-${t}-lead`, sourceTest: SRC_JS + '#3.4/§3.2.1' });
        }
        for (const cp of nonWsCodePoints) {
            const c = String.fromCodePoint(cp);
            const t = tag(cp);
            const special = cp === 0x0085;
            add('jsnum-strnum-ws', 'string_to_number-ws', 'string_to_number', { s: c + '1' }, () => Number(c + '1'), { id: special ? 'jsnum-strnum-ws-u0085' : `jsnum-strnum-ws-${t}-lead`, sourceTest: SRC_JS + '#3.2.1', note: special ? 'U+0085 不是 JS 空白（Rust char::is_whitespace 会错收）' : undefined });
            add('jsnum-strnum-ws', 'string_to_number-ws', 'string_to_number', { s: '1' + c }, () => Number('1' + c), { id: `jsnum-strnum-ws-${t}-trail`, sourceTest: SRC_JS + '#3.2.1' });
            add('jsnum-pf-ws', 'parse_float-ws', 'parse_float', { s: c + '1' }, () => parseFloat(c + '1'), { id: special ? 'jsnum-pf-ws-u0085' : `jsnum-pf-ws-${t}-lead`, sourceTest: SRC_JS + '#3.3/§3.2.1' });
            add('jsnum-pi-ws', 'parse_int-ws', 'parse_int', { s: c + '1' }, () => parseInt(c + '1'), { id: special ? 'jsnum-pi-ws-u0085' : `jsnum-pi-ws-${t}-lead`, sourceTest: SRC_JS + '#3.4/§3.2.1' });
        }
        add('jsnum-strnum-ws', 'string_to_number-ws', 'string_to_number', { s: '\u0085' }, () => Number('\u0085'), { id: 'jsnum-strnum-ws-u0085-alone', sourceTest: SRC_JS + '#3.2.1' });
        add('jsnum-strnum-ws', 'string_to_number-ws', 'string_to_number', { s: '\u00851' }, () => Number('\u00851'), { id: 'jsnum-strnum-ws-u0085-repeat', sourceTest: SRC_JS + '#3.2.1' });
        add('jsnum-strnum-ws', 'string_to_number-ws', 'string_to_number', { s: '\u180e1' }, () => Number('\u180e1'), { id: 'jsnum-strnum-ws-u180e', sourceTest: SRC_JS + '#3.2.1' });
        add('jsnum-strnum-ws', 'string_to_number-ws', 'string_to_number', { s: '\u200b1' }, () => Number('\u200b1'), { id: 'jsnum-strnum-ws-u200b', sourceTest: SRC_JS + '#3.2.1' });
        add('jsnum-strnum-ws', 'string_to_number-ws', 'string_to_number', { s: '\ufeff2' }, () => Number('\ufeff2'), { id: 'jsnum-strnum-ws-ufeff-2', sourceTest: SRC_JS + '#3.2.1' });
        add('jsnum-strnum-ws', 'string_to_number-ws', 'string_to_number', { s: '\ufeff2' }, () => Number('\uFEFF2'), { id: 'jsnum-strnum-ws-ufeff-upper', sourceTest: SRC_JS + '#3.2.1' });
    }

    // ── 3.2 大进制/大整数正确舍入（QA B4；禁止 f64 逐位累加）──────────────────
    {
        const bigHex = '0x3e1766e34ad651b9d890ca7';
        const bigVal = Number(bigHex);
        if (bigVal !== 1.2010226110599547e27 || f64ToBitsBe(bigVal) !== '458f0bb371a56b29') {
            throw new Error(`bigradix 锚不匹配: ${bigVal} ${f64ToBitsBe(bigVal)}`);
        }
        add('jsnum-strnum-big', 'string_to_number-bigradix', 'string_to_number', { s: bigHex }, () => Number(bigHex), {
            id: 'jsnum-strnum-bigradix-0001', sourceTest: SRC_JS + '#3.2/§4/§6.3',
            note: 'QA B4 反例：0x3e1766e34ad651b9d890ca7 = 1.2010226110599547e27 bits 458f0bb371a56b29（f64 逐位累加 ...546e27 / ...b28）',
        });
        const fixedBig = [
            ['0b' + '1'.repeat(53), 'binary 53 ones'],
            ['0b1' + '0'.repeat(64) + '1', 'binary 2^64+1'],
            ['0b' + '1'.repeat(80), 'binary 80 ones'],
            ['0o' + '7'.repeat(20), 'oct 20 sevens'],
            ['0o1' + '0'.repeat(30) + '7', 'oct 2^90+7'],
            ['0x1ffffffffffffffffffffffff', 'hex 0x1f..f (25 hex digits)'],
            ['0x' + 'f'.repeat(41), 'hex 41 f'],
            ['0x' + '123456789abcdef'.repeat(2) + '1', 'hex pattern 31 digits'],
        ];
        fixedBig.forEach(([s, note], i) => {
            add('jsnum-strnum-big', 'string_to_number-bigradix', 'string_to_number', { s }, () => Number(s), {
                id: `jsnum-strnum-bigradix-${String(i + 2).padStart(4, '0')}`, sourceTest: SRC_JS + '#3.2/§4', note,
            });
        });
        const rndBig = realMulberry32(0x51A7B16);
        const hexDigits = '0123456789abcdef';
        for (let i = 0; i < 100; i++) {
            const len = 17 + Math.floor(rndBig() * 25);
            let s = '0x';
            for (let k = 0; k < len; k++) s += hexDigits[Math.floor(rndBig() * 16)];
            add('jsnum-strnum-bigfuzz', 'string_to_number-bigradix-fuzz', 'string_to_number', { s }, () => Number(s), {
                id: `jsnum-strnum-bigradix-hex-${String(i + 1).padStart(3, '0')}`, sourceTest: SRC_JS + '#3.2/§6.3',
            });
        }
        for (let i = 0; i < 100; i++) {
            const len = 54 + Math.floor(rndBig() * 67);
            let s = '0b';
            for (let k = 0; k < len; k++) s += rndBig() < 0.5 ? '0' : '1';
            add('jsnum-strnum-bigfuzz', 'string_to_number-bigradix-fuzz', 'string_to_number', { s }, () => Number(s), {
                id: `jsnum-strnum-bigradix-bin-${String(i + 1).padStart(3, '0')}`, sourceTest: SRC_JS + '#3.2/§6.3',
            });
        }
        for (let i = 0; i < 100; i++) {
            const len = 20 + Math.floor(rndBig() * 22);
            let s = '0o';
            for (let k = 0; k < len; k++) s += String(Math.floor(rndBig() * 8));
            add('jsnum-strnum-bigfuzz', 'string_to_number-bigradix-fuzz', 'string_to_number', { s }, () => Number(s), {
                id: `jsnum-strnum-bigradix-oct-${String(i + 1).padStart(3, '0')}`, sourceTest: SRC_JS + '#3.2/§6.3',
            });
        }
    }

    // ── 3.3 parseFloat ─────────────────────────────────────────────────────
    {
        const strs = [
            '12px', '  12  ', '-12.5e2abc', '.5xyz', '0x10', '0b10', '0o17', 'Infinity', '+Infinity', '-Infinity',
            'infinity', 'Infinityx', '1e', '1e+', '1e-', '1_000', '1,000', '1e309', '-1e309', '', ' ', '-0', '-0.0e5',
            '-1e-400', '.5', '+.5', '-.5', '1.', '12.5.6', '- 1', '\u00a01.5', '\ufeff2.5', '\u200b3', '1e+3x',
            '0.0000001', '17566378.978682518', '5.5e-9', 'abc', 'NaN', 'nan', '  -99.25xyz', '3.14e-2e1', '1.5e',
            '\t\n 7.25 ', '+0', '-0.000', '1e-324', '2.2250738585072014e-308', '1.7976931348623159e308',
        ];
        for (const s of strs) {
            add('jsnum-pf', 'parse_float', 'parse_float', { s }, () => parseFloat(s), { sourceTest: SRC_JS + '#3.3' });
        }
        const nonStrings = [12.5, 1e21, -0, NaN, Infinity, -Infinity, null, undefined, true, false, [12.5], [1, 2], {}, '0x10'];
        for (const s of nonStrings) {
            add('jsnum-pf', 'parse_float-nonstring', 'parse_float', { s }, () => parseFloat(s), { sourceTest: SRC_JS + '#3.3', note: `非字符串入参 ${typeof s}` });
        }
    }

    // ── 3.4 parseInt ───────────────────────────────────────────────────────
    {
        const absent = [
            '08', '0x10', '0X10', '10', '12px', 'z', '1e3', '0.0000001', '1e21', 'Infinity', '', ' ', '   ', '   42  ',
            '+0x10', '-0x10', '0x', '0b10', '077', '-0', '+0', '9007199254740993', '123456789012345678901234567890',
            '-9007199254740993', '  -0x10  ', '0xdeadbeef', '1.9', '-1.9', '12.9px', '  +12xyz', 'z', '10n', '0x-10',
        ];
        for (const s of absent) {
            add('jsnum-pi', 'parse_int', 'parse_int', { s }, () => parseInt(s), { sourceTest: SRC_JS + '#3.4' });
        }
        const withRadix = [
            ['10', 2], ['10', 8], ['10', 10], ['10', 16], ['10', 36], ['10', 1], ['10', 0], ['10', 37], ['10', -1],
            ['10', -10], ['10', 2.9], ['10', 16.9], ['10', null], ['10', NaN], ['10', Infinity], ['10', -Infinity],
            ['10', '16'], ['10', '2.9'], ['10', 'abc'], ['10', true], ['10', false], ['10', undefined],
            ['0x10', 16], ['0x10', 10], ['0x10', 0], ['0X10', 16], ['ff', 16], ['FF', 16], ['zz', 36], ['z', 36],
            ['Z', 36], ['y', 36], ['-0x10', 16], ['+0x10', 16], ['0x', 16], ['  -0x10', 16], ['08', 10],
            ['123456789012345678901234567890', 10], ['-9007199254740993', 10], ['0b10', 2], ['101', 2], ['777', 8],
            ['12px', 10], ['', 10], ['  ', 10], ['0x1fffffffffffff', 16], ['-ff', 16], ['+zz', 36], ['10', 36],
            ['10', 37], ['10', 100], ['10', -2147483648], ['10', 4294967296 + 10], ['10', 2 ** 32 + 16],
        ];
        for (const [s, radix] of withRadix) {
            add('jsnum-pi', 'parse_int-radix', 'parse_int', { s, radix }, () => parseInt(s, radix), { sourceTest: SRC_JS + '#3.4' });
        }
        // QA: parseInt("-0") 保留 -0（无 radix / radix 10 / radix 16 / "-0x0"）
        const negZeroCases = [
            ['jsnum-pi-negzero-0001', '-0', null],
            ['jsnum-pi-negzero-0002', '-0', 10],
            ['jsnum-pi-negzero-0003', '-0', 16],
            ['jsnum-pi-negzero-0004', '-0x0', 16],
        ];
        for (const [id, s, radix] of negZeroCases) {
            const actual = radix === null ? parseInt(s) : parseInt(s, radix);
            if (!Object.is(actual, -0)) throw new Error(`${id} 期望 -0 实得 ${actual}`);
            const inputRaw = radix === null ? { s } : { s, radix };
            add('jsnum-pi', 'parse_int-negzero', 'parse_int', inputRaw, () => (radix === null ? parseInt(s) : parseInt(s, radix)), { id, sourceTest: SRC_JS + '#3.4' });
        }
    }

    // ── 3.6 toFixed / to_fixed_to_f64 ──────────────────────────────────────
    {
        const cases = [
            [1.005, 2], [2.675, 2], [1.45, 1], [1.55, 1], [1.25, 1], [0.125, 2], [0.5, 0], [1.5, 0], [2.5, 0],
            [-0.5, 0], [-1.5, 0], [-2.5, 0], [-0, 2], [0.5, 2], [1e-7, 2], [-1e-7, 2], [1e-7, 7], [1e-7, 8],
            [1e21, 2], [1e20, 2], [1e-21, 2], [123.456, 0], [123.456, 1], [123.456, 2], [1.255, 2], [0.615, 2],
            [999.995, 2], [-1.005, 2], [-1e21, 2], [-1e20, 2], [1000000000000000128, 0], [0.1, 20],
            [4.496173469e-9, 10], [4.496173469e-9, 18], [5.5e-9, 18], [1.23456789, 10], [5.546337995470633e-9, 10],
            [NaN, 2], [Infinity, 2], [-Infinity, 2], [NaN, -1], [NaN, 101], [Infinity, 101], [-Infinity, -1],
            [1.2, undefined], [1.2, null], [1.2, NaN], [1.2, true], [1.2, false], [1.2345, 2.9], [1.2345, '2.9'],
            [1.2345, '2'], [1.2345, 'abc'], [1.2345, Infinity], [1.2345, -Infinity], [1.2345, 100], [1.2345, 0],
            [1.2, 1e9], [-0.4, 0], [0.4, 0], [0, 0], [-0, 0], [-0.0001, 2], [0.0001, 2], [1234.5678, 6],
            [1.2, [2]], [1e-100, 100], [-1e-100, 100], [123.45, 100],
            [Number.MAX_VALUE, 2], [5e-324, 2], [5e-324, 10], [2.2250738585072014e-308, 6],
        ];
        for (const [x, digits] of cases) {
            const jsOnly = digits !== null && typeof digits === 'object';
            add('jsnum-tofixed', 'to_fixed', 'to_fixed', { x, digits }, () => x.toFixed(digits), { sourceTest: SRC_JS + '#3.6', jsOnly });
        }
        {
            const qaTf = [
                [TIE1, 0], [TIE1, 1], [TIE1, 2], [TIE1, 10], [TIE2, 2], [TIE2, 10], [TIE3, 0], [TIE3, 2], [TIE3, 20],
                [9007199254740992, 0], [9007199254740992, 100], [9007199254740994, 0],
                [2 ** 64, 0], [2 ** 64, 2], [1e20, 2], [1e20, 20], [1e21, 20],
                [999999999999999900000, 2], [1000000000000000100, 0], [1000000000000000128, 1],
                [Number.MAX_VALUE, 100], [Number.MIN_VALUE, 100],
                [1.005, undefined], [1.005, null], [0.5, undefined], [0.5, null],
                [-0.4, undefined], [-0.4, null], [0.4, undefined], [0.4, null],
                [1.2, '0'], [1.2, ' 2 '], [1.2, -0.5], [1.2, 2.9],
            ];
            qaTf.forEach(([x, digits], i) => {
                add('jsnum-tofixed-qa', 'to_fixed-qa', 'to_fixed', { x, digits }, () => x.toFixed(digits), {
                    id: `jsnum-tofixed-qa-${String(i + 1).padStart(3, '0')}`, sourceTest: SRC_JS + '#3.6/§6.3',
                });
            });
        }
        // 无参 toFixed()（键缺席）
        add('jsnum-tofixed', 'to_fixed', 'to_fixed', { x: 1.2 }, () => (1.2).toFixed(), { sourceTest: SRC_JS + '#3.6', note: '无参 toFixed()' });
        add('jsnum-tofixed', 'to_fixed', 'to_fixed', { x: 1.9 }, () => (1.9).toFixed(), { sourceTest: SRC_JS + '#3.6', note: '无参 toFixed()' });
        // 边界随机 fuzz：400 例
        const rnd = realMulberry32(0x51A7F1ED);
        const digitPool = [0, 1, 2, 3, 4, 6, 8, 10, 18, 100];
        const specialFuzzVals = [0, -0, 1.005, 2.675, 1.25, 0.125, 1e-7, -1e-7, 1e-21, 1e20, 1e21, 999.995, 0.1, 2.2250738585072014e-308, 5e-324, Number.MAX_VALUE];
        for (let i = 0; i < 400; i++) {
            const x = i < specialFuzzVals.length ? specialFuzzVals[i] : randomFiniteBits(rnd, { allowZero: true });
            const digits = digitPool[Math.floor(rnd() * digitPool.length)];
            add('jsnum-tofixed', 'to_fixed-fuzz', 'to_fixed', { x, digits }, () => x.toFixed(digits), { sourceTest: SRC_JS + '#3.6' });
        }
        const tf2f = [
            [1.005, 2], [2.675, 2], [1.25, 1], [0.125, 2], [0.5, 0], [-0.5, 0], [-0, 2], [1e-7, 2], [-1e-7, 2],
            [1e21, 2], [1e20, 2], [NaN, 2], [Infinity, 2], [-Infinity, 2], [NaN, -1], [NaN, 101], [1.2, null],
            [1.2345, 2.9], [1.2345, '2.9'], [0.3333333333333333, 4], [12.3456, 4], [0.123456, 2],
            [4.496173469e-9, 10], [0.1, 20], [17566378.978682518, 10], [1.23456789, 3], [0.1 + 0.2, 4],
            [5.5e-9, 18], [1, 4], [2.0005, 3], [123.456, 0], [123.456, 1], [123.456, 2],
        ];
        for (const [x, digits] of tf2f) {
            add('jsnum-tofixed2f', 'to_fixed_to_f64', 'to_fixed_to_f64', { x, digits }, () => parseFloat(x.toFixed(digits)), { sourceTest: SRC_JS + '#3.6' });
        }
        add('jsnum-tofixed2f', 'to_fixed_to_f64', 'to_fixed_to_f64', { x: 1.2, digits: undefined }, () => parseFloat((1.2).toFixed(undefined)), { sourceTest: SRC_JS + '#3.6' });
    }

    // ── 3.7 toPrecision ────────────────────────────────────────────────────
    {
        const cases = [
            [0.0001234, 2], [123.456, 2], [0.000001234, 2], [1e-7, 1], [1e21, 3], [0, 3], [-0, 3], [-0, 1],
            [1234.5, 3], [1.005, 3], [99.99, 3], [999.9, 3], [100, 2], [12345, 4], [-123.456, 4],
            [1.2e-7, 5], [1e-7, 10], [1e-9, 10], [1234567890123, 10], [17566378.978682518, 10],
            [0.1 + 0.2, 10], [1.23456789, 10], [1, 5], [NaN, 3], [Infinity, 3], [-Infinity, 3],
            [NaN, 0], [NaN, 101], [NaN, -1], [Infinity, 0], [Infinity, 101], [-Infinity, 0],
            [1.2, undefined], [1e-7, undefined], [NaN, undefined], [Infinity, undefined], [-0, undefined],
            [1.2, 0], [1.2, 101], [1.2, -1], [1.2, null], [1.2, Infinity], [1.2, -Infinity], [1.2, NaN],
            [1.2, '3'], [1.2, '2.9'], [1.2, 2.9], [1.2, true], [123.45, 3], [1000, 1], [1e-7, 2],
            [0.000000999, 2], [999.999, 3], [9.9999, 4], [-1e-7, 2], [5e-324, 1], [Number.MAX_VALUE, 17],
            [1e21, 21], [1e-21, 5], [123.456, 100], [1.2, 'abc'], [1.2, [3]], [1.23456789, 21],
        ];
        for (const [x, precision] of cases) {
            const jsOnly = precision !== null && typeof precision === 'object';
            add('jsnum-toprec', 'to_precision', 'to_precision', { x, precision }, () => x.toPrecision(precision), { sourceTest: SRC_JS + '#3.7', jsOnly });
        }
        {
            const qaTp = [
                [TIE1, 17], [TIE1, 21], [TIE1, 100], [TIE2, 17], [TIE2, 21], [TIE3, 17], [TIE3, 21], [TIE3, 100],
                [9007199254740992, 16], [9007199254740992, 17], [9007199254740992, 21], [9007199254740992, 22],
                [2 ** 64, 20], [2 ** 64, 21], [1e20, 21], [1e20, 22], [1e21, 21], [1e21, 22],
                [1000000000000000128, 17], [Number.MAX_VALUE, 100], [Number.MIN_VALUE, 1], [Number.MIN_VALUE, 100],
                [1.005, undefined], [1.005, null], [2.675, undefined], [2.675, null],
                [1234.5, undefined], [1234.5, null], [1.2, ' 3 '], [1.2, -0.5], [1.2, 0.5],
            ];
            qaTp.forEach(([x, precision], i) => {
                add('jsnum-toprec-qa', 'to_precision-qa', 'to_precision', { x, precision }, () => x.toPrecision(precision), {
                    id: `jsnum-toprec-qa-${String(i + 1).padStart(3, '0')}`, sourceTest: SRC_JS + '#3.7/§6.3',
                });
            });
        }
        add('jsnum-toprec', 'to_precision', 'to_precision', { x: 1.2 }, () => (1.2).toPrecision(), { sourceTest: SRC_JS + '#3.7', note: '无参 toPrecision()' });
        add('jsnum-toprec', 'to_precision', 'to_precision', { x: 0.000001234 }, () => (0.000001234).toPrecision(), { sourceTest: SRC_JS + '#3.7', note: '无参 toPrecision()' });
        const rnd = realMulberry32(0x51A7F2EC);
        const precPool = [1, 2, 3, 6, 10, 17, 21, 100];
        for (let i = 0; i < 300; i++) {
            const x = randomFiniteBits(rnd, { allowZero: true });
            const precision = precPool[Math.floor(rnd() * precPool.length)];
            add('jsnum-toprec', 'to_precision-fuzz', 'to_precision', { x, precision }, () => x.toPrecision(precision), { sourceTest: SRC_JS + '#3.7' });
        }
    }

    // ── 3.8 toExponential ──────────────────────────────────────────────────
    {
        const cases = [
            [0.12345, 1], [1234, 2], [0, 2], [-0, 2], [1e21, 2], [1e-9, 2], [123.456, 0], [123.456, 4],
            [1.5, 0], [1.25, 1], [9.99, 1], [0.009999, 1], [5.546337995470633e-9, 1], [5.546337995470633e-9, 2],
            [5.546337995470633e-9, 4], [4.496173469e-9, 2], [-0, 0], [0, 0], [100, 0], [150, 0], [-150, 0],
            [NaN, 2], [Infinity, 2], [-Infinity, 2], [NaN, -1], [NaN, 101], [Infinity, -1], [Infinity, 101],
            [-Infinity, -1], [1.2, null], [1.2, NaN], [1.2, 2.9], [1.2, '2'], [1.2, '2.9'], [1.2, true],
            [1.2, -1], [1.2, 101], [1.2, Infinity], [1.2, -Infinity], [1.2, 1e9], [1234, undefined],
            [1e-7, undefined], [-0, undefined], [NaN, undefined], [Infinity, undefined], [0, undefined],
            [1, undefined], [1234567890123, 10], [17566378.978682518, 10], [1e21, 21], [1e-21, 5],
            [5e-324, 2], [Number.MAX_VALUE, 17], [-1.005, 2], [0.1 + 0.2, 17], [1.2, 'abc'],
        ];
        for (const [x, fractionDigits] of cases) {
            const jsOnly = fractionDigits !== null && typeof fractionDigits === 'object';
            add('jsnum-toexp', 'to_exponential', 'to_exponential', { x, fractionDigits }, () => x.toExponential(fractionDigits), { sourceTest: SRC_JS + '#3.8', jsOnly });
        }
        {
            const qaTe = [
                [TIE1, 0], [TIE1, 1], [TIE1, 16], [TIE1, 17], [TIE1, 100], [TIE2, 17], [TIE3, 17], [TIE3, 100],
                [9007199254740992, 16], [9007199254740992, 21], [2 ** 64, 20], [1e20, 20], [1e21, 20],
                [Number.MAX_VALUE, 100], [Number.MIN_VALUE, 100],
                [1.005, undefined], [1.005, null], [2.675, undefined], [2.675, null],
                [-0.5, undefined], [-0.5, null], [1.2, -0.5],
            ];
            qaTe.forEach(([x, fractionDigits], i) => {
                add('jsnum-toexp-qa', 'to_exponential-qa', 'to_exponential', { x, fractionDigits }, () => x.toExponential(fractionDigits), {
                    id: `jsnum-toexp-qa-${String(i + 1).padStart(3, '0')}`, sourceTest: SRC_JS + '#3.8/§6.3',
                });
            });
        }
        add('jsnum-toexp', 'to_exponential', 'to_exponential', { x: 1234 }, () => (1234).toExponential(), { sourceTest: SRC_JS + '#3.8', note: '无参 toExponential()' });
        add('jsnum-toexp', 'to_exponential', 'to_exponential', { x: 1.2 }, () => (1.2).toExponential(), { sourceTest: SRC_JS + '#3.8', note: '无参 toExponential()' });
        add('jsnum-toexp', 'to_exponential', 'to_exponential', { x: 1.2, fractionDigits: undefined }, () => (1.2).toExponential(undefined), { sourceTest: SRC_JS + '#3.8' });
        const rnd = realMulberry32(0x51A7E000);
        const fPool = [0, 1, 2, 4, 6, 10, 17, 100];
        for (let i = 0; i < 200; i++) {
            const x = randomFiniteBits(rnd, { allowZero: true });
            const fractionDigits = fPool[Math.floor(rnd() * fPool.length)];
            add('jsnum-toexp', 'to_exponential-fuzz', 'to_exponential', { x, fractionDigits }, () => x.toExponential(fractionDigits), { sourceTest: SRC_JS + '#3.8' });
        }
    }

    // ── 3.9/3.10 Math.round/floor/ceil/trunc/abs ───────────────────────────
    {
        const vals = [
            0.5, -0.5, 1.5, -1.5, 2.5, -2.5, 0.49999999999999994, -0.49999999999999994,
            0.5000000000000001, -0.5000000000000001, 1e-300, -1e-300, 0, -0, 1e21, -1e21,
            4503599627370495.5, 4503599627370496, 4503599627370497, 4503599627370495, 1234.567, -1234.567,
            Number.MAX_VALUE, -Number.MAX_VALUE, 4503599627370496.5, 2251799813685248.5,
            0.1, -0.1, 0.9, -0.9, 1, -1, 1.9, -1.9, 2.1, -2.1, 5e-324, -5e-324,
            NaN, Infinity, -Infinity, 2 ** 52, 2 ** 53, 2 ** 54, -0.0 + 1e-320,
        ];
        const ops = [
            ['round', (x) => Math.round(x)],
            ['floor', (x) => Math.floor(x)],
            ['ceil', (x) => Math.ceil(x)],
            ['trunc', (x) => Math.trunc(x)],
            ['abs', (x) => Math.abs(x)],
        ];
        for (const [op, fn] of ops) {
            for (const x of vals) {
                add(`jsnum-${op}`, op, op, { x }, () => fn(x), { sourceTest: SRC_JS + '#3.9/3.10' });
            }
        }
    }

    // ── 3.11 Math.max / Math.min ───────────────────────────────────────────
    {
        const calls = [
            [], [1], [1, 2, 3], [-5, -2, -9], [1, NaN], [NaN, 1], [NaN, NaN], [0, -0], [-0, 0], [-0, -0], [0, 0],
            [null, 1], [undefined, 1], ['-2', 1], ['abc', 1], [true, false], [-Infinity, 1], [Infinity, -Infinity],
            ['', -1], [null], [undefined], [0, '0'], [1, 2, NaN, 3], [1e308, 1e308], [0.1, 0.2, 0.30000000000000004],
            [null, undefined], [NaN, Infinity], [-0, NaN], ['1e3', 500], [5, 3, 9, 1], [-0, -0, 0], [Infinity, Infinity],
            [-Infinity, -Infinity], [1, -0, 0], [0, -0, 1],
        ];
        for (const args of calls) {
            add('jsnum-max', 'max', 'max', { args }, () => Math.max(...args), { sourceTest: SRC_JS + '#3.11' });
            add('jsnum-min', 'min', 'min', { args }, () => Math.min(...args), { sourceTest: SRC_JS + '#3.11' });
        }
    }

    // ── 3.12 Math.log/log2/log10/exp/pow/sqrt ──────────────────────────────
    {
        const logVals = [
            1, 2, 10, 0.5, 1.0000000000000002, 1e-9, 5.5e-9, 1e-300, Math.E, 1.5, 101.8,
            0, -0, -1, NaN, Infinity, -Infinity, 5.546337995470633e-9, 4.496173469e-9, 2.718281828459045,
            100, 1e-7, 1e21, 2.2250738585072014e-308, 5e-324, Number.MAX_VALUE, -5e-324, -1e-300,
            3, 7, 0.001, 0.9999999999999999, 1.0000000000000004, 1e10, 1e-10,
        ];
        for (const x of logVals) {
            add('jsnum-log', 'log', 'log', { x }, () => Math.log(x), { sourceTest: SRC_JS + '#3.12' });
        }
        const log2Vals = [1, 2, 4, 8, 0.5, 0.25, 1e-9, 101.8, 0, -0, -1, NaN, Infinity, -Infinity, 9, 1024, 5.5e-9, 3, 10, 0.1, 1e21, 5e-324, Number.MAX_VALUE];
        for (const x of log2Vals) {
            add('jsnum-log2', 'log2', 'log2', { x }, () => Math.log2(x), { sourceTest: SRC_JS + '#3.12' });
        }
        const log10Vals = [1, 10, 100, 1000, 0.1, 0.001, 1e-9, 5.5e-9, 0, -0, -1, NaN, Infinity, -Infinity, 2, 123.456, 1e21, 5e-324, Number.MAX_VALUE, 3.1622776601683795];
        for (const x of log10Vals) {
            add('jsnum-log10', 'log10', 'log10', { x }, () => Math.log10(x), { sourceTest: SRC_JS + '#3.12' });
        }
        const expVals = [0, -0, 1, -2, 2.5, -1, 10, 100, 709, 710, -709, -745, -746, NaN, Infinity, -Infinity, 0.5, -0.5, 5.5e-9, 1e-9, -10, 50, -50, 700, 1e-300, -1e-300];
        for (const x of expVals) {
            add('jsnum-exp', 'exp', 'exp', { x }, () => Math.exp(x), { sourceTest: SRC_JS + '#3.12' });
        }
        const powPairs = [
            [1, Infinity], [-1, Infinity], [NaN, 0], [-8, 1 / 3], [0, -1], [-0, -1], [-0, -2], [2, 96],
            [0, 0], [-0, 0], [NaN, 1], [1, NaN], [2, -1], [2, 0.5], [-2, 3], [-2, 2], [10, 21], [10, 308], [10, 309],
            [2, 1024], [4, -1074], [-0, 3], [-0, 2], [0, 2], [Infinity, 0], [Infinity, -1], [-Infinity, 3], [-Infinity, 2],
            [-Infinity, 0.5], [Infinity, 0.5], [0, Infinity], [-0, Infinity], [0, -Infinity], [-0, -Infinity],
            [-1, 0.5], [-4, 0.5], [-8, -1 / 3], [4, 0.5], [9, 1.5], [1, -Infinity], [-1, -Infinity], [NaN, NaN],
            [2, 53], [2, -53], [-3, 4], [-3, 5], [1e308, 1], [1e308, 0.5], [1e308, 2], [Number.MAX_VALUE, 1], [5e-324, 1],
            [5e-324, -1], [1.5, 100], [0.5, 1074], [0.5, 1075], [3, 40], [2, 31], [2, 32], [-2, 31], [-2, 32], [-2, 33],
        ];
        for (const [x, y] of powPairs) {
            add('jsnum-pow', 'pow', 'pow', { x, y }, () => Math.pow(x, y), { sourceTest: SRC_JS + '#3.12' });
        }
        {
            const powSpecial = [
                [0, 0.5], [0, 3], [-0, 0.5], [0, 1.5], [-0, 1.5], [0, -0.5], [-0, -0.5], [-0, -3],
                [-Infinity, -3], [-Infinity, -2], [-Infinity, -0.5], [-Infinity, 0], [-Infinity, Infinity],
                [Infinity, Infinity], [Infinity, -Infinity], [NaN, -0], [0, NaN], [1, 0], [2, -0], [-2, -0],
                [0.5, Infinity], [0.5, -Infinity], [-0.5, Infinity], [-0.5, -Infinity], [2, Infinity], [2, -Infinity], [-2, Infinity],
            ];
            powSpecial.forEach(([x, y], i) => {
                add('jsnum-pow-special', 'pow-special', 'pow', { x, y }, () => Math.pow(x, y), {
                    id: `jsnum-pow-special-${String(i + 1).padStart(3, '0')}`, sourceTest: SRC_JS + '#3.12.3',
                });
            });
        }
        const sqrtVals = [4, 9, 2, 0.5, 1e-9, 5.5e-9, 0, -0, -1, NaN, Infinity, -Infinity, Number.MAX_VALUE, 5e-324, 2.2250738585072014e-308, 16, 10000, 2.25, 1e21, 1e-300, -5e-324, 0.25, 10, 1e308];
        for (const x of sqrtVals) {
            add('jsnum-sqrt', 'sqrt', 'sqrt', { x }, () => Math.sqrt(x), { sourceTest: SRC_JS + '#3.12' });
        }
        // 随机 fuzz（位级）
        const rnd = realMulberry32(0x51A7A7A7);
        for (let i = 0; i < 260; i++) {
            const x = randomFiniteBits(rnd, {});
            add('jsnum-log', 'log-fuzz', 'log', { x }, () => Math.log(x), { sourceTest: SRC_JS + '#3.12' });
            add('jsnum-log2', 'log2-fuzz', 'log2', { x }, () => Math.log2(x), { sourceTest: SRC_JS + '#3.12' });
            add('jsnum-log10', 'log10-fuzz', 'log10', { x }, () => Math.log10(x), { sourceTest: SRC_JS + '#3.12' });
        }
        for (let i = 0; i < 100; i++) {
            const x = randomFiniteBits(rnd, { positiveOnly: true });
            add('jsnum-log', 'log-fuzz', 'log', { x }, () => Math.log(x), { sourceTest: SRC_JS + '#3.12' });
            add('jsnum-log2', 'log2-fuzz', 'log2', { x }, () => Math.log2(x), { sourceTest: SRC_JS + '#3.12' });
            add('jsnum-log10', 'log10-fuzz', 'log10', { x }, () => Math.log10(x), { sourceTest: SRC_JS + '#3.12' });
        }
        for (let i = 0; i < 220; i++) {
            const x = i < 120 ? randomInRange(rnd, -750, 710) : randomInRange(rnd, -10, 10);
            add('jsnum-exp', 'exp-fuzz', 'exp', { x }, () => Math.exp(x), { sourceTest: SRC_JS + '#3.12' });
        }
        for (let i = 0; i < 250; i++) {
            const x = i % 5 === 0 ? -randomInRange(rnd, 0, 10) : randomFiniteBits(rnd, {});
            const y = i % 7 === 0 ? Math.floor(randomInRange(rnd, -20, 21)) : randomInRange(rnd, -20, 20);
            add('jsnum-pow', 'pow-fuzz', 'pow', { x, y }, () => Math.pow(x, y), { sourceTest: SRC_JS + '#3.12' });
        }
        for (let i = 0; i < 200; i++) {
            const x = i < 150 ? randomFiniteBits(rnd, { positiveOnly: true }) : randomFiniteBits(rnd, {});
            add('jsnum-sqrt', 'sqrt-fuzz', 'sqrt', { x }, () => Math.sqrt(x), { sourceTest: SRC_JS + '#3.12' });
        }
        // QA B3 loss 相关域定向 fuzz（ln(0.5..2) / ln(1±0.1) 子集；100k 闸门另见验收报告）
        const rndLoss = realMulberry32(0x51A71055);
        for (let i = 0; i < 120; i++) {
            const x = 0.5 + rndLoss() * 1.5;
            add('jsnum-log', 'log-fuzz-loss', 'log', { x }, () => Math.log(x), { sourceTest: SRC_JS + '#3.12.1' });
        }
        for (let i = 0; i < 120; i++) {
            const x = 0.9 + rndLoss() * 0.2;
            add('jsnum-log', 'log-fuzz-loss', 'log', { x }, () => Math.log(x), { sourceTest: SRC_JS + '#3.12.1' });
        }
        // Math.PI / Math.E 常量（以 op number_constants 汇总在下方）
    }

    // ── 3.13 32 位位运算与 Math.imul ───────────────────────────────────────
    {
        const vals = [
            0, -0, 1, -1, 4294967296, 4294967295, 2147483647, 2147483648, -2147483648, -2147483649,
            2147483647.5, -2147483648.5, 3.9, -3.9, NaN, Infinity, -Infinity, 1e21, -1e21, 2 ** 53,
            4294967296.5, -4294967296, 4294967295.9, 1e-300, -1e-300, 0xFFFFFFFF, 0x80000000, 0x7FFFFFFF,
            '17', null, undefined, true, false, [], [5], 0.5, -0.5,
        ];
        for (const x of vals) {
            add('jsnum-int32', 'to_int32', 'to_int32', { x }, () => (x | 0), { sourceTest: SRC_JS + '#3.13' });
            add('jsnum-uint32', 'to_uint32', 'to_uint32', { x }, () => (x >>> 0), { sourceTest: SRC_JS + '#3.13' });
        }
        const imulPairs = [
            [0xffffffff, 5], [2147483647, 2], [65536, 65536], [-1, -1], [0x7fffffff, 0x7fffffff],
            [0x6D2B79F5, 1], [123456789, 987654321], [NaN, 5], [Infinity, 1], [-0, 123], [0.5, 2.5],
            [2 ** 32 + 3, 4], [-(2 ** 31), -(2 ** 31)], [3.9, -2.9], [1, 0x6D2B79F5], [0, 0x6D2B79F5],
            [-1, 0x6D2B79F5], [0x12345678, 0x9ABCDEF0], [4294967296, 4294967296], [-4294967296, 3],
            ['5', 7], [true, 3], [null, 9],
        ];
        for (const [a, b] of imulPairs) {
            add('jsnum-imul', 'imul', 'imul', { a, b }, () => Math.imul(a, b), { sourceTest: SRC_JS + '#3.13' });
        }
        const shrPairs = [
            [-1, 0], [-1, 15], [-1, 31], [-1, 32], [-1, 33], [-1, -1], [1 << 31, 31], [0x80000000, 1],
            [NaN, 1], [5.9, 1], [5, 33], [5, 1.9], [0, 0], [4294967295, 0], [4294967296, 1], [-2147483648, 16],
            ['32', 1], [null, 1], [true, 0], [123456789, 7], [-123456789, 7], [0x80000000, 31], [0x80000001, 31],
            [1, 32], [1, 64], [1, 65], [0xFFFFFFFF, 15], [0xFFFFFFFF, 31],
        ];
        for (const [a, shift] of shrPairs) {
            add('jsnum-shru', 'shr_u', 'shr_u', { a, shift }, () => (a >>> shift), { sourceTest: SRC_JS + '#3.13' });
        }
    }

    // ── 3.5 谓词 / 真值 / 比较 / 相等 / SameValueZero ──────────────────────
    {
        const predVals = [1, 0, -0, NaN, Infinity, -Infinity, '1', '', null, undefined, true, 1e21, 9007199254740991, 1.5, {}, []];
        for (const x of predVals) {
            add('jsnum-nisf', 'number_is_finite', 'number_is_finite', { x }, () => Number.isFinite(x), { sourceTest: SRC_JS + '#3.5' });
            add('jsnum-gisf', 'global_is_finite', 'global_is_finite', { x }, () => isFinite(x), { sourceTest: SRC_JS + '#3.5' });
            add('jsnum-nisn', 'number_is_nan', 'number_is_nan', { x }, () => Number.isNaN(x), { sourceTest: SRC_JS + '#3.5' });
            add('jsnum-gisn', 'global_is_nan', 'global_is_nan', { x }, () => isNaN(x), { sourceTest: SRC_JS + '#3.5' });
            add('jsnum-nisi', 'number_is_integer', 'number_is_integer', { x }, () => Number.isInteger(x), { sourceTest: SRC_JS + '#3.5' });
        }
        const truthyVals = [false, true, 0, -0, NaN, '', '0', 'false', null, undefined, [], [0], {}, { a: 1 }, 1, -1, Infinity, -Infinity, ' ', 'a', 0n, 1n];
        for (const v of truthyVals) {
            add('jsnum-truthy', 'truthy', 'truthy', { v }, () => Boolean(v), { sourceTest: SRC_JS + '#3.5' });
        }
        const cmpPairs = [
            [NaN, NaN], [NaN, 1], [1, NaN], [NaN, 'a'], [null, 0], [null, 1], [null, undefined], [null, null],
            ['', 0], ['', -1], ['10', 9], ['abc', 0], [9, '10'], ['2', '10'], [2, '10'], [undefined, 1], [undefined, 0],
            [Infinity, 1], [-Infinity, 1], [Infinity, Infinity], [-0, 0], [0, -0], [false, 0], [true, 1], [true, 2],
            ['1', 1], ['1.0', 1], [' 1 ', 1], ['0x10', 16], [{}, 0], [[], 0], [[1], 1], [[1, 2], 1],
        ];
        for (const [a, b] of cmpPairs) {
            add('jsnum-lt', 'lt', 'lt', { a, b }, () => a < b, { sourceTest: SRC_JS + '#3.5' });
            add('jsnum-le', 'le', 'le', { a, b }, () => a <= b, { sourceTest: SRC_JS + '#3.5' });
            add('jsnum-gt', 'gt', 'gt', { a, b }, () => a > b, { sourceTest: SRC_JS + '#3.5' });
            add('jsnum-ge', 'ge', 'ge', { a, b }, () => a >= b, { sourceTest: SRC_JS + '#3.5' });
        }
        const eqPairs = [
            [NaN, NaN], [-0, 0], [0, -0], [-0, -0], [1, 1], [1, '1'], [0, false], [0, null], [null, undefined],
            [null, 0], [undefined, 0], ['', 0], [false, 0], [true, 1], [0n, 0], [0n, 0n], [1n, 1], ['1', 1],
            [[], ''], [[5], 5], [{}, {}], [[], 0], [1, 1.0], [NaN, 1], [Infinity, Infinity],
        ];
        for (const [a, b] of eqPairs) {
            add('jsnum-seq', 'strict_equal', 'strict_equal', { a, b }, () => a === b, { sourceTest: SRC_JS + '#3.5' });
            add('jsnum-leq', 'loose_equal', 'loose_equal', { a, b }, () => a == b, { sourceTest: SRC_JS + '#3.5' });
            add('jsnum-ois', 'object_is', 'object_is', { a, b }, () => Object.is(a, b), { sourceTest: SRC_JS + '#3.5' });
            add('jsnum-svz', 'same_value_zero', 'same_value_zero', { a, b }, () => [a].includes(b), { sourceTest: SRC_JS + '#3.5' });
        }
        const arrCases = [
            [[NaN], NaN], [[0], -0], [[-0], 0], [[1, 2, 3], 2], [[1, 2, 3], 4], [['1'], 1], [[null], null],
            [[undefined], undefined], [[], 0], [[NaN, 0, -0], InfNaN()],
        ];
        for (const [arr, v] of arrCases) {
            add('jsnum-arrinc', 'array_includes', 'array_includes', { arr, v }, () => arr.includes(v), { sourceTest: SRC_JS + '#3.5' });
            add('jsnum-arridx', 'array_index_of', 'array_index_of', { arr, v }, () => arr.indexOf(v), { sourceTest: SRC_JS + '#3.5' });
        }
        const logicalPairs = [
            [NaN, 0], [-0, 0], ['', 'x'], [[], 0], [0, 1], [false, 2], [null, 3], [undefined, 4], [1, 2], ['a', 'b'],
            [NaN, true], [{ a: 1 }, 0],
        ];
        for (const [a, b] of logicalPairs) {
            add('jsnum-logor', 'logical_or', 'logical_or', { a, b }, () => a || b, { sourceTest: SRC_JS + '#3.5' });
            add('jsnum-logand', 'logical_and', 'logical_and', { a, b }, () => a && b, { sourceTest: SRC_JS + '#3.5' });
            add('jsnum-nullish', 'nullish_coalesce', 'nullish_coalesce', { a, b }, () => a ?? b, { sourceTest: SRC_JS + '#3.5' });
        }
    }

    // ── 3.14 JSON ──────────────────────────────────────────────────────────
    {
        const vals = [0, -0, 1, 1.0, 1.5, 1e21, 1e-7, 1e-6, 1e20, 5e-324, Number.MAX_VALUE, -1.5, NaN, Infinity, -Infinity, 1000000000000000128, 0.1 + 0.2];
        for (const x of vals) {
            add('jsnum-json', 'json_stringify_number', 'json_stringify_number', { x }, () => JSON.stringify(x), { sourceTest: SRC_JS + '#3.14' });
        }
        const jsonStr = ['-0', '0', '1.0', '1e21', '9007199254740993', '1e-7', '-1.5e-3', '1e999', '-1e999', '123456789012345678901234567890', '0.1', '[]', '{}', 'NaN'];
        for (const s of jsonStr) {
            add('jsnum-json', 'json_parse_number', 'json_parse_number', { s }, () => JSON.parse(s), { sourceTest: SRC_JS + '#3.14' });
        }
    }

    // ── 常量 ────────────────────────────────────────────────────────────────
    {
        const expected = {
            MAX_SAFE_INTEGER: Number.MAX_SAFE_INTEGER,
            MIN_SAFE_INTEGER: Number.MIN_SAFE_INTEGER,
            EPSILON: { value: Number.EPSILON, bits_be: f64ToBitsBe(Number.EPSILON) },
            MAX_VALUE: { value: Number.MAX_VALUE, bits_be: f64ToBitsBe(Number.MAX_VALUE) },
            MIN_VALUE: { value: Number.MIN_VALUE, bits_be: f64ToBitsBe(Number.MIN_VALUE) },
            POSITIVE_INFINITY: Infinity,
            NEGATIVE_INFINITY: -Infinity,
            NaN: NaN,
            PI: { value: Math.PI, bits_be: f64ToBitsBe(Math.PI) },
            E: { value: Math.E, bits_be: f64ToBitsBe(Math.E) },
        };
        col.push('number_constants', {
            id: col.nextId('jsnum-const', 4),
            group: 'number_constants',
            op: 'number_constants',
            input: {},
            expected: encode(expected),
            sourceTest: SRC_JS + '#3.5',
        });
    }

    return {
        fixtures: col.fixtures,
        counts: { total: col.fixtures.length, byGroup: col.groups },
    };
}

// 辅助：Array.includes 用 NaN 值的显式引用（避免 lint/语法困惑）
function InfNaN() { return NaN; }

// ===========================================================================
// 2) launch-price.json
// ===========================================================================

const LP_FIT_INSTRUMENTATION_NOTE = {
    fit_expected_shape: 'fit_flap_p0_bnb 返回 p0 非 null 时，expected = { p0, p0_bits_be, seed, seed_str, best_l0, best_l0_bits_be, accepts, snapshots? }；p0 为 null 时 expected=null；元素为 null/undefined 时 expected=$jsThrow。',
    snapshots: 'snapshots 键为 "0"/"299"/"1799"（该轮迭代结束后、含 step 减半后的状态）；每个字段 b0/b1/b2/b3/bestL/step0/step1/step2/step3 为 { value, bits_be }。',
    trace_source: '录制器从真实 fitFlapP0Bnb.toString() 提取源码，仅注入只读观测语句（seed/bestL0/accepts/snapshots）后运行，并逐例断言 Object.is(inst.p0, 真实模块返回值)；未改动任何算术/顺序。',
    bits: 'bits_be 为 16 位大端 hex（DataView setFloat64 → getUint32(0)/getUint32(4)）；NaN 的 bits_be 为 null（V8 NaN payload 依运算而异，以 $jsNumber 结构比较）。',
};

function buildLaunchPriceFixtures() {
    const col = makeCollector();
    const oracle = LP;

    function add(prefix, group, op, inputRaw, compute, meta = {}) {
        const r = capture(compute);
        const c = {
            id: meta.id || col.nextId(prefix, meta.pad || 3),
            group,
            op,
            input: encode(inputRaw),
            expected: r.ok ? encode(r.value) : encodeThrow(r.error),
        };
        if (!meta.composite && r.ok && typeof r.value === 'number' && !Number.isNaN(r.value)) {
            c.expected_bits_be = f64ToBitsBe(r.value);
        }
        if (meta.sourceTest) c.sourceTest = meta.sourceTest;
        if (meta.note) c.note = meta.note;
        if (meta.jsOnly) c.jsOnly = true;
        col.push(group, c);
    }

    const SRC_LP = 'src/market-analysis/launch-price.js';
    const SRC_TEST = 'test/_test_launch_price_p0.cjs';
    const SRC_SPEED = 'test/_test_fa_backtest_speedups.cjs';

    // ── 常量 ────────────────────────────────────────────────────────────────
    {
        const expected = {
            FOURMEME_LAUNCH_PRICE_BNB: {
                value: oracle.FOURMEME_LAUNCH_PRICE_BNB,
                bits_be: f64ToBitsBe(oracle.FOURMEME_LAUNCH_PRICE_BNB),
                string: String(oracle.FOURMEME_LAUNCH_PRICE_BNB),
            },
            FLAP_LAUNCH_PRICE_BNB: {
                value: oracle.FLAP_LAUNCH_PRICE_BNB,
                bits_be: f64ToBitsBe(oracle.FLAP_LAUNCH_PRICE_BNB),
                string: String(oracle.FLAP_LAUNCH_PRICE_BNB),
            },
            FOURMEME_P0_MAXRAISING_COEF: {
                value: oracle.FOURMEME_P0_MAXRAISING_COEF,
                bits_be: f64ToBitsBe(oracle.FOURMEME_P0_MAXRAISING_COEF),
                string: String(oracle.FOURMEME_P0_MAXRAISING_COEF),
            },
        };
        // 硬断言 spec §2 锚
        if (expected.FOURMEME_LAUNCH_PRICE_BNB.bits_be !== '3e334f98528da557') throw new Error('FOURMEME_LAUNCH_PRICE_BNB bits 锚不匹配');
        if (expected.FLAP_LAUNCH_PRICE_BNB.bits_be !== '3e37d2435bacbcee') throw new Error('FLAP_LAUNCH_PRICE_BNB bits 锚不匹配');
        if (expected.FOURMEME_P0_MAXRAISING_COEF.bits_be !== '3df5e9cbd963978f') throw new Error('FOURMEME_P0_MAXRAISING_COEF bits 锚不匹配');
        col.push('constants', {
            id: 'lp-const-001',
            group: 'constants',
            op: 'constants',
            input: {},
            expected: encode(expected),
            sourceTest: SRC_LP + '#L29-L34',
        });
    }

    // ── resolveLaunchPriceBnb ──────────────────────────────────────────────
    {
        const cases = [
            ['fourmeme', '0xquote'], ['fourmeme', null], ['fourmeme', undefined], ['fourmeme', ''],
            ['flap', '0xquote'], ['flap', null], ['flap', undefined], ['flap', ''],
            ['gang', '0xquote'], ['FOURMEME', null], ['Flap', null], ['flap ', null], [' fourmeme', null],
            ['', null], [null, null], [undefined, undefined], [123, null], [123, '0xquote'], [true, null],
            [{}, null], [[], null], ['0xabc', null], ['FLAP', '0xquote'],
        ];
        cases.forEach(([platform, quoteToken], idx) => {
            const input = { platform, quoteToken };
            add('lp-resolve', 'resolve_launch_price_bnb', 'resolve_launch_price_bnb', input,
                () => oracle.resolveLaunchPriceBnb(platform, quoteToken),
                { id: `lp-resolve-${String(idx + 1).padStart(3, '0')}`, sourceTest: SRC_LP + '#L41' });
        });
        // 无第二参调用（键缺席）
        col.push('resolve_launch_price_bnb', {
            id: 'lp-resolve-001b',
            group: 'resolve_launch_price_bnb',
            op: 'resolve_launch_price_bnb',
            input: encode({ platform: 'flap' }),
            expected: encode(oracle.resolveLaunchPriceBnb('flap')),
            expected_bits_be: f64ToBitsBe(oracle.resolveLaunchPriceBnb('flap')),
            sourceTest: SRC_LP + '#L41',
            note: 'quoteToken 键缺席（undefined 实参）',
        });
    }

    // ── floorLaunchPriceBnb ────────────────────────────────────────────────
    {
        const cases = [
            [null, 1e-9], [0, 1e-9], [-0, 1e-9], [-1, 1e-9], [NaN, 1e-9], [undefined, 1e-9],
            [Infinity, 1e-9], [Infinity, 0], [Infinity, null], [Infinity, undefined], [Infinity, NaN], [Infinity, -1], [Infinity, Infinity],
            [4.5e-9, 0], [4.5e-9, null], [4.5e-9, undefined], [4.5e-9, NaN], [4.5e-9, -1], [4.5e-9, -0],
            [4.5e-9, 1e-9], [4.5e-9, 4.5e-9], [4.5e-9, 5e-9], [4.5e-9, Infinity], [5e-9, 4e-9],
            ['4.5e-9', 0], ['4.5e-9', '1e-9'], [4.5e-9, '1e-9'], [true, 1e-9], [true, 0], [true, 2e-9],
            [false, 1e-9], ['', 1e-9], ['0', 1e-9], ['abc', 1e-9], [true, 'x'], [1, 0.5], ['1', '2'],
            [oracle.FOURMEME_LAUNCH_PRICE_BNB, 4e-9], [oracle.FLAP_LAUNCH_PRICE_BNB, 5e-9],
            [undefined, undefined], [null, null], [NaN, NaN], [-Infinity, 1e-9],
        ];
        const isQuirkVal = (v) => v !== null && v !== undefined && typeof v !== 'number';
        cases.forEach(([launchConstBnb, minRelPriceBnb], idx) => {
            const jsOnly = isQuirkVal(launchConstBnb) || isQuirkVal(minRelPriceBnb);
            const note = jsOnly ? 'JS 强转边界（非 number 入参；floor 不做显式 Number 转换，比较走 JS 关系运算，结果原样返回）' : undefined;
            add('lp-floor', 'floor_launch_price_bnb', 'floor_launch_price_bnb', { launchConstBnb, minRelPriceBnb },
                () => oracle.floorLaunchPriceBnb(launchConstBnb, minRelPriceBnb),
                { id: `lp-floor-${String(idx + 1).padStart(3, '0')}`, sourceTest: SRC_LP + '#L64', jsOnly, note });
        });
    }

    // ── p0BnbFromMaxRaising ────────────────────────────────────────────────
    {
        const cases = [
            { m: 14100000000000000000n, r: 1 },
            { m: 10000000000000000000000n, r: 1 / 460 },
            { m: '14100000000000000000', r: 1 },
            { m: 14100000000000000000, r: 1 },
            { m: '  0x10 ', r: 1 },
            { m: 123456789012345678901234567890n, r: 1.23 },
            { m: 10n ** 400n, r: 1 },
            { m: 1n, r: 0.5 },
            { m: 9007199254740993n, r: 1 },
            { m: 14100000000000000001n, r: 1 },
            { m: 9007199254740992n, r: 1 },
            { m: 9007199254740991n, r: 1 },
            { m: Number.MAX_VALUE, r: 1 },
            { m: true, r: 1 },
            { m: 1, r: Infinity },
            { m: 1, r: '0.5' },
            { m: 1, r: true },
            { m: 1, r: '  0x10 ' },
            { m: 1, r: 'Infinity' },
            { m: 1, r: 'NaN' },
            { m: 0n, r: 1 }, { m: '', r: 1 }, { m: 'abc', r: 1 }, { m: -1n, r: 1 }, { m: NaN, r: 1 },
            { m: null, r: 1 }, { m: undefined, r: 1 }, { m: 0, r: 1 }, { m: -0, r: 1 }, { m: Infinity, r: 1 },
            { m: -Infinity, r: 1 }, { m: false, r: 1 }, { m: '   ', r: 1 }, { m: '1e309', r: 1 },
            { m: '1e-400', r: 1 }, { m: '0b101', r: 1 }, { m: '0o17', r: 1 }, { m: '1e3', r: 1 },
            { m: '0x1ffffffffffffffffffffffff', r: 1 },
            { m: 14100000000000000000n, r: 0 }, { m: 14100000000000000000n, r: null },
            { m: 14100000000000000000n, r: undefined }, { m: 14100000000000000000n, r: -1 },
            { m: 14100000000000000000n, r: NaN }, { m: 14100000000000000000n, r: 'abc' },
            { m: 14100000000000000000n, r: '0' }, { m: 14100000000000000000n, r: ' -1 ' },
            { m: '14100000000000000000n', r: 1 },
            { m: 1, r: 1e-300 }, { m: 1, r: 1e300 }, { m: Number.MAX_SAFE_INTEGER, r: 1 },
            { m: Number.MIN_VALUE, r: 1 }, { m: 1e-10, r: 1 }, { m: 1.5, r: 2.5 },
            // 运算顺序敏感用例（左到右 ((m*coef)/1e18)*rate 与 m*coef*(rate/1e18) 1ulp 不同）
            { m: 509428369348, r: 3.4747196047025026, orderSensitive: true },
            { m: 73757541832, r: 7.663965673411101, orderSensitive: true },
            { m: 996826439398, r: 8.250225851071834, orderSensitive: true },
            { m: 459934873507, r: 9.458442860042512, orderSensitive: true },
            { m: 453041196103, r: 0.7337013131397069, orderSensitive: true },
            { m: 1686378717888146688n, r: 3.4551418323442347e-7, orderSensitive: true },
            { m: 1251589997671544544n, r: 0.000007429534857463092, orderSensitive: true },
            { m: 1618686220608651648n, r: 0.000007735572542831303, orderSensitive: true },
            { m: 1137811534805223344n, r: 0.000006869132094386965, orderSensitive: true },
            { m: 1083073089597746736n, r: 6.242221960090101e-7, orderSensitive: true },
            { m: 2n ** 64n, r: 1 }, { m: 2n ** 53n + 1n, r: 1 },
            { m: 9007199254740995n, r: 1 }, { m: 2n ** 64n + 1n, r: 1 }, { m: 2n ** 60n + 1n, r: 1 },
            { m: 18446744073709551615n, r: 1 }, { m: 18446744073709551616n, r: 1 },
        ];
        cases.forEach((c, idx) => {
            const note = c.orderSensitive
                ? '运算顺序敏感：期望=(Number(m)*c/1e18)*rate 左结合；m*c*(rate/1e18) 会差 1ulp'
                : undefined;
            add('lp-p0', 'p0_bnb_from_max_raising', 'p0_bnb_from_max_raising', { maxRaisingWei: c.m, quoteBnbRate: c.r },
                () => oracle.p0BnbFromMaxRaising(c.m, c.r),
                { id: `lp-p0-${String(idx + 1).padStart(3, '0')}`, sourceTest: SRC_LP + '#L82', note });
        });
        // 无第二参（quoteBnbRate 键缺席）
        col.push('p0_bnb_from_max_raising', {
            id: 'lp-p0-001b',
            group: 'p0_bnb_from_max_raising',
            op: 'p0_bnb_from_max_raising',
            input: encode({ maxRaisingWei: 14100000000000000000n }),
            expected: encode(oracle.p0BnbFromMaxRaising(14100000000000000000n)),
            sourceTest: SRC_LP + '#L82',
            note: 'quoteBnbRate 键缺席（undefined 实参）',
        });
        // 断言 A1/A2 bits 锚
        if (f64ToBitsBe(oracle.p0BnbFromMaxRaising(14100000000000000000n, 1)) !== '3e334fa20ac62a5d') {
            throw new Error('p0 A1 bits 锚不匹配');
        }
        if (f64ToBitsBe(oracle.p0BnbFromMaxRaising(10000000000000000000000n, 1 / 460)) !== '3e3dc6017da05bd6') {
            throw new Error('p0 A2 bits 锚不匹配');
        }
    }

    // ── mulberry32 ─────────────────────────────────────────────────────────
    {
        const seeds = [0, 1, -1, 4294967295, 4294967296, NaN, 696778, 775375, 18010, 379222,
            2147483647, -2147483648, 1.5, -1.5, '17', undefined, null, Infinity, -Infinity, 0.5, 4294967297, -4294967297];
        // spec §3.4 锚（硬断言，防提取到错误实现）
        const anchors = [
            [0, [1144304738, 1416247, 958946056]],
            [1, [2693262067, 11749833, 2265367787]],
            [-1, [3850105811, 813802916, 3073704848]],
            [696778, [4217061222, 172430807, 3205568762]],
            [775375, [681777991, 1454962765, 2961554572]],
        ];
        seeds.forEach((seed, idx) => {
            const count = 4;
            const rnd = realMulberry32(seed);
            const f64 = [];
            const u32 = [];
            for (let i = 0; i < count; i++) {
                const f = rnd();
                f64.push(f);
                u32.push(Math.round(f * 4294967296));
            }
            const expected = {
                seed_i32: seed | 0,
                u32,
                f64,
                f64_bits_be: f64.map((v) => f64ToBitsBe(v)),
            };
            col.push('mulberry32', {
                id: `lp-mulberry32-${String(idx + 1).padStart(3, '0')}`,
                group: 'mulberry32',
                op: 'mulberry32',
                input: encode({ seed, count }),
                expected: encode(expected),
                sourceTest: SRC_LP + '#L115-L121',
            });
        });
        // 锚断言
        for (const [seed, expectU32] of anchors) {
            const rnd = realMulberry32(seed);
            for (let i = 0; i < expectU32.length; i++) {
                const u = Math.round(rnd() * 4294967296);
                if (u !== expectU32[i]) throw new Error(`mulberry32 锚不匹配 seed=${seed} idx=${i}: ${u} != ${expectU32[i]}`);
            }
        }
        // 18010 / 379222 前 4 个 f64 锚（spec §3.4）
        const r18010 = realMulberry32(18010);
        const exp18010 = [0.17423969949595630, 0.85455185221508145, 0.30861299228854477, 0.51631893264129758];
        for (const v of exp18010) {
            const got = r18010();
            if (!Object.is(got, v)) throw new Error(`mulberry32 18010 锚不匹配: ${got} != ${v}`);
        }
        const r379222 = realMulberry32(379222);
        const exp379222 = [0.42743165628053248, 0.15570916072465479, 0.62560905353166163, 0.73570237215608358];
        for (const v of exp379222) {
            const got = r379222();
            if (!Object.is(got, v)) throw new Error(`mulberry32 379222 锚不匹配: ${got} != ${v}`);
        }
    }

    // ── fitFlapP0Bnb（含注入观测）──────────────────────────────────────────
    const instFit = (() => {
        let s = oracle.fitFlapP0Bnb.toString();
        const a1 = 'let bestL = loss(b0, b1, b2, b3, Infinity);';
        const a2 = 'if (l < bestL) { b0 = c0; b1 = c1; b2 = c2; b3 = c3; bestL = l; }';
        const a3 = '    }\n  }\n  return b0 / (1e9 + b1);';
        for (const [name, a] of [['a1', a1], ['a2', a2], ['a3', a3]]) {
            const n = s.split(a).length - 1;
            if (n !== 1) throw new Error(`fitFlapP0Bnb 注入锚 ${name} 匹配 ${n} 次（须恰 1 次）`);
        }
        s = s.replace(a1, a1 + "\n  const __trace = { seed, seedStr: String(ticks[0].price_bnb) + '|' + String(ticks[0].token_amount), bestL0: bestL, accepts: 0, snapshots: {} };");
        s = s.replace(a2, 'if (l < bestL) { __trace.accepts++; b0 = c0; b1 = c1; b2 = c2; b3 = c3; bestL = l; }');
        s = s.replace(a3, '    }\n    if (it === 0 || it === 299 || it === 1799) {\n      __trace.snapshots[it] = { b0, b1, b2, b3, bestL, step0, step1, step2, step3 };\n    }\n  }\n  return { p0: b0 / (1e9 + b1), trace: __trace };');
        return new Function('mulberry32', 'return (' + s + ')')(realMulberry32);
    })();

    function numField(v) {
        return { value: v, bits_be: bitsOrNull(v) };
    }
    function snapshotFields(snap) {
        return {
            b0: numField(snap.b0), b1: numField(snap.b1), b2: numField(snap.b2), b3: numField(snap.b3),
            bestL: numField(snap.bestL),
            step0: numField(snap.step0), step1: numField(snap.step1), step2: numField(snap.step2), step3: numField(snap.step3),
        };
    }

    function computeFit(ticks, includeSnapshots) {
        let real, realErr = null;
        try { real = oracle.fitFlapP0Bnb(ticks); } catch (e) { realErr = e; }
        let inst, instErr = null;
        try { inst = instFit(ticks); } catch (e) { instErr = e; }
        if (realErr || instErr) {
            if (!realErr || !instErr) throw new Error('real/instrumented fitFlapP0Bnb 异常不一致');
            if (realErr.name !== instErr.name || realErr.message !== instErr.message) {
                throw new Error(`real/instrumented 异常文案不一致: ${realErr.name}:${realErr.message} vs ${instErr.name}:${instErr.message}`);
            }
            throw realErr;
        }
        if (real === null) {
            if (inst !== null) throw new Error('real 返回 null 但 instrumented 非 null');
            return null;
        }
        if (!Object.is(inst.p0, real)) {
            throw new Error(`instrumented p0 与真实模块不一致: ${inst.p0} vs ${real}`);
        }
        const trace = inst.trace;
        const expected = {
            p0: inst.p0,
            p0_bits_be: bitsOrNull(inst.p0),
            seed: trace.seed,
            seed_str: trace.seedStr,
            best_l0: trace.bestL0,
            best_l0_bits_be: bitsOrNull(trace.bestL0),
            accepts: trace.accepts,
        };
        if (includeSnapshots) {
            const snaps = {};
            for (const k of [0, 299, 1799]) {
                if (!trace.snapshots || !trace.snapshots[k]) throw new Error(`fit 轨迹缺少第 ${k} 轮快照`);
                snaps[String(k)] = snapshotFields(trace.snapshots[k]);
            }
            expected.snapshots = snaps;
        }
        return expected;
    }

    function addFit(id, desc, ticks, opts = {}) {
        const includeSnapshots = !!opts.snapshots;
        const r = capture(() => computeFit(ticks, includeSnapshots));
        const c = {
            id,
            group: opts.group || 'fit_flap_p0_bnb',
            op: 'fit_flap_p0_bnb',
            input: encode({ ticks }),
            expected: r.ok ? encode(r.value) : encodeThrow(r.error),
        };
        if (desc) c.note = desc;
        if (opts.sourceTest) c.sourceTest = opts.sourceTest;
        col.push(c.group, c);
        return r.ok ? r.value : null;
    }

    // B1/B2 合成曲线（与 test/_test_launch_price_p0.cjs B 段同式，冻结生成出的 tick 数值）
    function synthTicks(n, R, h, lb = 0.99) {
        const N0 = 1e9 + h, k = N0 * R;
        let eth = 0, N = N0;
        const out = [];
        for (let i = 0; i < n; i++) {
            const g = 0.1 + 0.02 * Math.sin(i);
            const de = lb * g; eth += de;
            const N2 = k / (eth + R);
            out.push({ trade_type: 'buy', bnb_amount: g, token_amount: N - N2, price_bnb: k / (N2 * N2) });
            N = N2;
        }
        return out;
    }
    {
        const b1Ticks = synthTicks(30, 6.14, 107036752);
        const b1 = addFit('lp-fit-001', 'B1 合成主档 30 tick（R=6.14,h=107036752,lb=0.99）：初值 loss=0，零次接受', b1Ticks, { snapshots: true, sourceTest: SRC_TEST + '#B1' });
        if (!b1 || !Object.is(b1.p0, oracle.FLAP_LAUNCH_PRICE_BNB)) throw new Error('B1 p0 应 Object.is 等于 FLAP_LAUNCH_PRICE_BNB');
        if (b1.seed !== 696778 || b1.accepts !== 0 || b1.best_l0 !== 0) throw new Error('B1 轨迹锚不匹配');
        const b2Ticks = synthTicks(30, 8.53, 70911234);
        const b2 = addFit('lp-fit-002', 'B2 合成高开档 30 tick（R=8.53,h=70911234,lb=0.99）：完整下降路径锚', b2Ticks, { snapshots: true, sourceTest: SRC_TEST + '#B2' });
        if (!b2) throw new Error('B2 期望非 null');
        if (b2.p0_bits_be !== '3e410bd6deacf562') throw new Error(`B2 p0 bits 锚不匹配: ${b2.p0_bits_be}`);
        if (b2.seed !== 775375) throw new Error(`B2 seed 锚不匹配: ${b2.seed}`);
        if (b2.seed_str !== '8.151141501161056e-9|12286500.42484653') throw new Error(`B2 seed_str 锚不匹配: ${b2.seed_str}`);
        if (b2.accepts !== 115) throw new Error(`B2 accepts 锚不匹配: ${b2.accepts}`);
        if (!Object.is(b2.best_l0, 9.921259696927162)) throw new Error(`B2 best_l0 锚不匹配: ${b2.best_l0}`);
        // 第 0 / 299 轮快照锚（spec §6.2）
        if (!Object.is(b2.snapshots['0'].b0.value, 6.5987388084735716)) throw new Error('B2 第0轮 b0 锚不匹配');
        if (!Object.is(b2.snapshots['0'].bestL.value, 5.640484817142851)) throw new Error('B2 第0轮 bestL 锚不匹配');
        if (!Object.is(b2.snapshots['299'].b0.value, 8.192313847327604)) throw new Error('B2 第299轮 b0 锚不匹配');
        if (!Object.is(b2.snapshots['299'].bestL.value, 0.0052504930861109779)) throw new Error('B2 第299轮 bestL 锚不匹配');
        if (!Object.is(b2.snapshots['1799'].b1.value, 61357771.577822857)) throw new Error('B2 第1799轮 b1 锚不匹配');
        if (!Object.is(b2.snapshots['1799'].step0.value, 0.015625)) throw new Error('B2 第1799轮 step0 锚不匹配');
        if (!Object.is(b2.snapshots['1799'].step1.value, 312500)) throw new Error('B2 第1799轮 step1 锚不匹配');
    }

    // 2-tick 系列（spec §3.5.6 / §6.2 lp-fit-003..014）
    {
        const mkTick = (trade_type, bnb_amount, token_amount, price_bnb) => ({ trade_type, bnb_amount, token_amount, price_bnb });
        const tA = mkTick('buy', 0.1, 1e7, 5.5e-9);
        const tB = mkTick('buy', 0.2, 1.8e7, 5.8e-9);
        const tC = mkTick('sell', 0.05, 8e6, 6.1e-9);
        const tS = mkTick('sell', 0.1, 1e7, 5.5e-9);
        const fitSeq = [
            ['lp-fit-003', '2 tick buy+buy（首 tick 5.5e-9）', [tA, tB], 5.4812687604172860e-9],
            ['lp-fit-004', '2 tick buy+sell', [tA, tC], 5.7331300078656605e-9],
            ['lp-fit-005', '2 tick sell+buy', [tS, tB], 5.6582420179997863e-9],
            ['lp-fit-006', '2 tick all-sell（sell 0.1/1e7/5.5e-9；sell 0.2/1.8e7/5.8e-9）', [tS, mkTick('sell', 0.2, 1.8e7, 5.8e-9)], 5.8222217777198235e-9],
        ];
        for (const [id, desc, ticks, anchor] of fitSeq) {
            const r = addFit(id, desc, ticks, { sourceTest: SRC_LP + '#L133' });
            if (!r || !Object.is(r.p0, anchor)) throw new Error(`${id} p0 锚不匹配: ${r && r.p0} != ${anchor}`);
        }
        const zeroTick = mkTick('buy', 0, 0, 0);
        const zeroTickSell = mkTick('sell', 0, 0, 0);
        const nanTick = mkTick('buy', NaN, 1e7, 5.5e-9);
        const priceZero = mkTick('buy', 0.1, 1e7, 0);
        const tokZero = mkTick('buy', 0.1, 0, 5.5e-9);
        const edgeSeq = [
            ['lp-fit-007', '2 tick 全零（bnb=0,tok=0,price=0）', [zeroTick, zeroTickSell]],
            ['lp-fit-008', '2 tick NaN bnb_amount', [nanTick, tB]],
            ['lp-fit-009', '2 tick 价格含 0', [priceZero, tB]],
            ['lp-fit-010', '2 tick token_amount 含 0', [tokZero, tB]],
            ['lp-fit-011', '2 tick 缺字段 {}', [{}, {}]],
            ['lp-fit-012', "大写 'BUY' + 'sell'（严格 === 'buy'，大写走卖分支）", [mkTick('BUY', 0.1, 1e7, 5.5e-9), mkTick('sell', 0.05, 8e6, 6.1e-9)]],
        ];
        for (const [id, desc, ticks] of edgeSeq) {
            const r = addFit(id, desc, ticks, { sourceTest: SRC_LP + '#L133' });
            if (!r) throw new Error(`${id} 期望非 null`);
            if (id === 'lp-fit-012') {
                if (!(r.p0 > 0)) throw new Error(`${id} p0 应 >0`);
                if (r.accepts !== 39) throw new Error(`${id} accepts 锚不匹配: ${r.accepts}`);
            } else {
                if (!Object.is(r.p0, oracle.FLAP_LAUNCH_PRICE_BNB)) throw new Error(`${id} 期望 FLAP 常量初值`);
                if (r.accepts !== 0) throw new Error(`${id} accepts 应为 0: ${r.accepts}`);
            }
        }
        // 种子敏感性（同 2 tick 首 tick price 改 5.5000001e-9 / 5.5001e-9）
        const seedSens = [
            ['lp-fit-017a', [mkTick('buy', 0.1, 1e7, 5.5000001e-9), tB], 5.4778154709418203e-9],
            ['lp-fit-017b', [mkTick('buy', 0.1, 1e7, 5.5001e-9), tB], 5.4692050683917604e-9],
        ];
        for (const [id, ticks, anchor] of seedSens) {
            const r = addFit(id, '种子敏感性：首 tick price 文本变化 → seed 变化 → p0 变化', ticks, { sourceTest: SRC_LP + '#L161' });
            if (!r || !Object.is(r.p0, anchor)) throw new Error(`${id} p0 锚不匹配: ${r && r.p0} != ${anchor}`);
        }
        // QA §6.3 补录：字符串字段 coercion / tie token_amount / null 字段
        // lp-fit-004/012/017a/017b tick 向量已完整内嵌于各自 input.ticks（上述 fitSeq/seedSens 均由完整 tick 数组构造）。
        {
            const strTicks = [mkTick('buy', 0.1, '1e7', 5.5e-9), tB];
            const rStr = addFit('lp-fit-str-001', '宽松输入：token_amount 字符串 "1e7" 保留 seed 原文本（seed_str "5.5e-9|1e7"、seed=121003、p0=5.468738086383598e-9 bits 3e377cf0ecedaa96；对比数值 1e7 → 5.481268760417286e-9）', strTicks, { sourceTest: SRC_LP + '#L161/§6.3' });
            if (!rStr) throw new Error('lp-fit-str-001 期望非 null');
            if (rStr.seed !== 121003) throw new Error(`lp-fit-str-001 seed 锚不匹配: ${rStr.seed}`);
            if (rStr.seed_str !== '5.5e-9|1e7') throw new Error(`lp-fit-str-001 seed_str 锚不匹配: ${rStr.seed_str}`);
            if (rStr.p0_bits_be !== '3e377cf0ecedaa96') throw new Error(`lp-fit-str-001 bits 锚不匹配: ${rStr.p0_bits_be}`);
            if (!Object.is(rStr.p0, 5.468738086383598e-9)) throw new Error(`lp-fit-str-001 p0 锚不匹配: ${rStr.p0}`);

            const tieTok = f64FromU32Pair(0x42d6eaac, 0x64f9c128);
            if (f64ToBitsBe(tieTok) !== '42d6eaac64f9c128') throw new Error('tie token_amount bits 锚不匹配');
            const tieTicks = [mkTick('buy', 0.1, tieTok, 5.5e-9), tB];
            const rTie = addFit('lp-fit-tie-001', 'tie token_amount（double bits 42d6eaac64f9c128 → String "100788681828100.62"）：seed_str "5.5e-9|100788681828100.62"、seed=644647、p0=1.2992759233875921e-12 bits 3d76db6b2709ae62；用 {:e} 会得错 seed → 全盘漂移', tieTicks, { sourceTest: SRC_LP + '#L161/§6.3' });
            if (!rTie) throw new Error('lp-fit-tie-001 期望非 null');
            if (rTie.seed !== 644647) throw new Error(`lp-fit-tie-001 seed 锚不匹配: ${rTie.seed}`);
            if (rTie.seed_str !== '5.5e-9|100788681828100.62') throw new Error(`lp-fit-tie-001 seed_str 锚不匹配: ${rTie.seed_str}`);
            if (rTie.p0_bits_be !== '3d76db6b2709ae62') throw new Error(`lp-fit-tie-001 bits 锚不匹配: ${rTie.p0_bits_be}`);
            if (!Object.is(rTie.p0, 1.2992759233875921e-12)) throw new Error(`lp-fit-tie-001 p0 锚不匹配: ${rTie.p0}`);

            const nullTicks = [{ trade_type: 'buy', bnb_amount: null, token_amount: null, price_bnb: null }, tB];
            const rNull = addFit('lp-fit-null-001', 'null 字段：seed 文本使用 String(null)="null"（seed_str "null|null"），loss 算术 ToNumber(null)=0', nullTicks, { sourceTest: SRC_LP + '#L161/§6.3' });
            if (!rNull) throw new Error('lp-fit-null-001 期望非 null');
            if (rNull.seed_str !== 'null|null') throw new Error(`lp-fit-null-001 seed_str 锚不匹配: ${rNull.seed_str}`);
        }
        // 非数组 / 长度 < 2 → null
        const nulls = [
            ['lp-fit-013a', [], '[]'],
            ['lp-fit-013b', [mkTick('buy', 0.1, 1e7, 5e-9)], '单元素数组'],
            ['lp-fit-013c', null, 'null 入参'],
            ['lp-fit-013d', undefined, 'undefined 入参'],
            ['lp-fit-013e', { length: 2 }, '{length:2} 非数组'],
            ['lp-fit-013f', 'ab', '字符串非数组'],
            ['lp-fit-013g', 123, '数字非数组'],
            ['lp-fit-013h', {}, '对象非数组'],
            ['lp-fit-013i', true, '布尔非数组'],
        ];
        for (const [id, ticks, desc] of nulls) {
            const r = capture(() => computeFit(ticks, false));
            if (!r.ok || r.value !== null) throw new Error(`${id} 期望 null 但得到 ${r.ok ? r.value : r.error}`);
            col.push('fit_flap_p0_bnb', {
                id,
                group: 'fit_flap_p0_bnb',
                op: 'fit_flap_p0_bnb',
                input: encode({ ticks }),
                expected: null,
                sourceTest: SRC_LP + '#L132',
                note: `null 分支：${desc}`,
            });
        }
        // null/undefined 元素 → TypeError（文案由 Node 实测）
        const throwCases = [
            ['lp-fit-014a', [null, tA], '首元素 null'],
            ['lp-fit-014b', [undefined, tA], '首元素 undefined'],
        ];
        for (const [id, ticks, desc] of throwCases) {
            const r = capture(() => computeFit(ticks, false));
            if (r.ok) throw new Error(`${id} 期望抛 TypeError 但正常返回`);
            if (!(r.error instanceof TypeError)) throw new Error(`${id} 期望 TypeError，实得 ${r.error && r.error.name}`);
            const expected = encodeThrow(r.error);
            if (expected.$jsThrow.message !== `Cannot read properties of ${desc.startsWith('首元素 null') ? 'null' : 'undefined'} (reading 'trade_type')`) {
                throw new Error(`${id} TypeError 文案与 spec 不符: ${expected.$jsThrow.message}`);
            }
            col.push('fit_flap_p0_bnb', {
                id,
                group: 'fit_flap_p0_bnb',
                op: 'fit_flap_p0_bnb',
                input: encode({ ticks }),
                expected,
                sourceTest: SRC_LP + '#L133',
                note: `${desc}：预抽循环读取 t.trade_type 抛 TypeError`,
            });
        }
    }

    // 35-tick mkTicks(1) / mkTicks(1.0001)（test/_test_fa_backtest_speedups.cjs C1 同式）
    const MK_T0 = 1758520000000;
    const MK_TOK = '0x' + 'f'.repeat(40);
    function mkTicks36(seedP) {
        const arr = [];
        let ts = MK_T0, block = 200000, price = 5.5e-9;
        for (let i = 0; i < 36; i++) {
            const bnb = 0.05 + (i % 5) * 0.02;
            const buy = i % 3 !== 0;
            const amt = bnb / price * 1e6;
            arr.push({
                token_address: MK_TOK, trade_type: buy ? 'buy' : 'sell',
                trader_address: '0x' + '1'.repeat(40), sender_address: '0x' + '1'.repeat(40),
                price_bnb: price * seedP, price_usd: price * seedP * 600,
                bnb_amount: bnb, token_amount: amt,
                block_number: block, timestamp: ts, tx_hash: '0x' + seedP + i, log_index: i,
                platform: 'flap', price_outlier: false,
            });
            ts += 500;
            if (i % 2 === 0) block++;
            price *= buy ? 1.015 : 0.995;
        }
        return arr;
    }
    function toFit4(ticks) {
        return ticks.map((t) => ({ trade_type: t.trade_type, bnb_amount: t.bnb_amount, token_amount: t.token_amount, price_bnb: t.price_bnb }));
    }
    function fingerprintText(ticks) {
        let fp = 'flap-fit-v1|' + ticks.length + '|';
        for (let i = 0; i < ticks.length; i++) {
            const t = ticks[i];
            fp += t.trade_type + ',' + t.bnb_amount + ',' + t.token_amount + ',' + t.price_bnb + '|';
        }
        return fp;
    }
    function sha1Hex(s) {
        return crypto.createHash('sha1').update(s).digest('hex');
    }

    {
        const mkCases = [
            { id: 'lp-fit-015', seedP: 1, p0Anchor: 2.91637548546756e-10, bitsAnchor: '3df40a8ac1453783', seedAnchor: 18010, shaAnchor: '19cb3cadefc9dbe3941e2ce6b02e34739654b5a4', fpLen: 1702 },
            { id: 'lp-fit-016', seedP: 1.0001, p0Anchor: 2.9004661064854216e-10, bitsAnchor: null, seedAnchor: 379222, shaAnchor: '3aa0fc10919e3c8a294c71875d4bb76173ee49ca', fpLen: 1722 },
        ];
        for (const mc of mkCases) {
            const all36 = mkTicks36(mc.seedP);
            const fit35 = toFit4(all36.slice(0, 35));
            const r = addFit(mc.id, `FA 惰性拟合 35-tick mkTicks(${mc.seedP})（C1 同式）`, fit35, { snapshots: true, sourceTest: SRC_SPEED + '#C1' });
            if (!r) throw new Error(`${mc.id} 期望非 null`);
            if (!Object.is(r.p0, mc.p0Anchor)) throw new Error(`${mc.id} p0 锚不匹配: ${r.p0} != ${mc.p0Anchor}`);
            if (mc.bitsAnchor && r.p0_bits_be !== mc.bitsAnchor) throw new Error(`${mc.id} bits 锚不匹配: ${r.p0_bits_be}`);
            if (r.seed !== mc.seedAnchor) throw new Error(`${mc.id} seed 锚不匹配: ${r.seed}`);
            // 缓存指纹（真实 JS 字符串拼接 + Node crypto sha1）
            const fp = fingerprintText(fit35);
            const sha = sha1Hex(fp);
            if (fp.length !== mc.fpLen) throw new Error(`${mc.id} fp.length 锚不匹配: ${fp.length} != ${mc.fpLen}`);
            if (sha !== mc.shaAnchor) throw new Error(`${mc.id} sha1 锚不匹配: ${sha}`);
            add('lp-cache', 'cache_fingerprint', 'cache_fingerprint', { ticks: fit35 },
                () => {
                    const f = fingerprintText(fit35);
                    return { fp: f, fp_length: f.length, sha1: sha1Hex(f) };
                }, { id: `lp-cache-fp-${mc.seedP === 1 ? '001' : '002'}`, composite: true, sourceTest: SRC_SPEED + '#C1' });
            // 缓存行格式（真实 JS 模板串 `${hash} ${p0}\n`）
            add('lp-cache', 'cache_line', 'cache_line', { hash: sha, p0: r.p0 },
                () => `${sha} ${r.p0}\n`,
                { id: `lp-cache-line-${mc.seedP === 1 ? '001' : '002'}`, sourceTest: 'src/services/FourMemeFactorAggregator.js#_fitFlapP0' });
            // 与真实 FA 临时文件往返核对（零 DB/零网络，tmpdir 结束即删）
            verifyFaCacheRoundtrip(all36, fit35, r.p0, sha, `${mc.id}`);
        }
        // QA §6.3：35-tick tie 输入锁 String(token_amount) → 缓存指纹/行联动
        {
            const all36 = mkTicks36(1);
            const tieTok = f64FromU32Pair(0x42d6eaac, 0x64f9c128);
            all36[10].token_amount = tieTok;
            const fit35 = toFit4(all36.slice(0, 35));
            const r = addFit('lp-fit-tie-cache-001', '35-tick mkTicks(1) 第 10 tick token_amount 替换为 tie double bits 42d6eaac64f9c128：String(token_amount) 必须为 "100788681828100.62"', fit35, { sourceTest: SRC_SPEED + '#C1 + launch-price §6.3' });
            if (!r) throw new Error('lp-fit-tie-cache-001 期望非 null');
            const fpTie = fingerprintText(fit35);
            if (!fpTie.includes('100788681828100.62')) throw new Error('tie cache fingerprint 未含 V8 tie 文本 100788681828100.62');
            const shaTie = sha1Hex(fpTie);
            add('lp-cache', 'cache_fingerprint', 'cache_fingerprint', { ticks: fit35 },
                () => {
                    const f = fingerprintText(fit35);
                    return { fp: f, fp_length: f.length, sha1: sha1Hex(f) };
                }, { id: 'lp-cache-fp-010', composite: true, sourceTest: SRC_SPEED + '#C1 + launch-price §6.3' });
            add('lp-cache', 'cache_line', 'cache_line', { hash: shaTie, p0: r.p0 },
                () => `${shaTie} ${r.p0}\n`,
                { id: 'lp-cache-line-003', sourceTest: 'src/services/FourMemeFactorAggregator.js#_fitFlapP0' });
            verifyFaCacheRoundtrip(all36, fit35, r.p0, shaTie, 'lp-fit-tie-cache-001');
        }
        // QA Q6 边缘：p0=Infinity 写缓存行 "Infinity"（重载 Number.isFinite 拒）
        {
            const infHash = '0'.repeat(40);
            add('lp-cache', 'cache_line', 'cache_line', { hash: infHash, p0: Infinity },
                () => `${infHash} ${Infinity}\n`,
                { id: 'lp-cache-line-004', sourceTest: 'src/services/FourMemeFactorAggregator.js#_fitFlapP0', note: 'Infinity 写行文本 "Infinity"；读取侧 Number.isFinite 拒' });
        }
    }

    function tmpCachePath(tag) {
        return path.join(os.tmpdir(), `rm-core-leaf-p0-${process.pid}-${tag}.jsonl`);
    }
    function verifyFaCacheRoundtrip(ticks36, fit35, expectedP0, expectedSha, tag) {
        const p = tmpCachePath(`rt-${tag}`);
        try { try { fs.unlinkSync(p); } catch { /* ignore */ } } catch { /* ignore */ }
        const LOG = { info() {}, warn() {}, error() {}, debug() {} };
        try {
            const run = () => {
                const fa = new FA({ flapP0CachePath: p }, LOG);
                fa.registerToken(MK_TOK, { createdAtMs: MK_T0 - 1000, totalSupply: 1e9, platform: 'flap' });
                for (const tk of ticks36) fa.processTick(tk, { emitFactors: false });
                return fa.getTokenState(MK_TOK).launchPriceBnb;
            };
            const p1 = run();
            if (!Object.is(p1, expectedP0)) throw new Error(`${tag}: FA 首次拟合 ${p1} != fitFlapP0Bnb ${expectedP0}`);
            const txt1 = fs.readFileSync(p, 'utf8');
            const expectLine = `${expectedSha} ${expectedP0}\n`;
            if (txt1 !== expectLine) throw new Error(`${tag}: FA 缓存行 ${JSON.stringify(txt1)} != ${JSON.stringify(expectLine)}`);
            const p2 = run(); // 命中缓存，不追加
            if (!Object.is(p2, expectedP0)) throw new Error(`${tag}: FA 缓存命中结果 ${p2} != ${expectedP0}`);
            const txt2 = fs.readFileSync(p, 'utf8');
            if (txt2 !== expectLine) throw new Error(`${tag}: 缓存命中不应重写：${JSON.stringify(txt2)}`);
        } finally {
            try { fs.unlinkSync(p); } catch { /* ignore */ }
        }
    }

    // ── 缓存指纹边界（undefined/null/NaN/字符串字段等）─────────────────────
    {
        const edgeTicksList = [
            [ { trade_type: 'buy', bnb_amount: undefined, token_amount: undefined, price_bnb: undefined }, { trade_type: 'sell' } ],
            [ { trade_type: 'buy', bnb_amount: null, token_amount: null, price_bnb: null }, { trade_type: null, bnb_amount: 0.1, token_amount: 1e7, price_bnb: 5.5e-9 } ],
            [ { trade_type: 'buy', bnb_amount: NaN, token_amount: NaN, price_bnb: NaN }, { trade_type: 'sell', bnb_amount: -0, token_amount: 0, price_bnb: Infinity } ],
            [ { trade_type: 'buy', bnb_amount: '0.05', token_amount: '1e7', price_bnb: '5.5e-9' }, { trade_type: 'sell', bnb_amount: -0, token_amount: -0, price_bnb: -0 } ],
            [ { trade_type: 'buy', bnb_amount: 0.1, token_amount: 1e7, price_bnb: 5.5e-9 } ],
            [],
            [ { trade_type: 'buy', bnb_amount: 1e21, token_amount: 1e-7, price_bnb: 5e-324 }, { trade_type: 'sell', bnb_amount: 1.005, token_amount: 2.675, price_bnb: 17566378.978682518 } ],
        ];
        edgeTicksList.forEach((ticks, idx) => {
            add('lp-cache', 'cache_fingerprint', 'cache_fingerprint', { ticks },
                () => {
                    const f = fingerprintText(ticks);
                    return { fp: f, fp_length: f.length, sha1: sha1Hex(f) };
                }, { id: `lp-cache-fp-${String(idx + 3).padStart(3, '0')}`, composite: true, sourceTest: 'src/services/FourMemeFactorAggregator.js#_fitFlapP0', jsOnly: idx === 0 || idx === 1 || idx === 2 || idx === 3 ? true : undefined });
        });
    }

    // ── 缓存行解析（真实 FA._loadFlapP0Cache 读临时文件）────────────────────
    function parseCacheTxt(tag, txt) {
        const p = tmpCachePath(`parse-${tag}`);
        fs.writeFileSync(p, txt, 'utf8');
        try {
            const LOG = { info() {}, warn() {}, error() {}, debug() {} };
            const fa = new FA({ flapP0CachePath: p }, LOG);
            fa._loadFlapP0Cache();
            if (!(fa._flapP0Cache instanceof Map)) throw new Error('FA._loadFlapP0Cache 未设置 Map');
            const entries = [];
            for (const [hash, v] of fa._flapP0Cache.entries()) {
                entries.push({ hash, value: encode(v), bits_be: bitsOrNull(v), value_text: String(v) });
            }
            return entries;
        } finally {
            try { fs.unlinkSync(p); } catch { /* ignore */ }
        }
    }
    {
        const h = (c) => c.repeat(40);
        const parseCases = [
            ['lp-cache-parse-001', '有效单行', `${h('a')} 0.5\n`],
            ['lp-cache-parse-002', '长度 <43 跳过（40位hash+" 5"=42）/ 长度 44 接受 / line[40] 非空格跳过', `${h('a')} 5\n${h('b')} 0.5\n${h('c')}\t0.7\n`],
            ['lp-cache-parse-003', 'Number() 规则：0x10→16 / 前导空格 / 尾随空格 / Infinity/NaN/0/-1/-0 拒', `${h('a')} 0x10\n${h('b')}  1\n${h('c')} 1e-9 \n${h('d')} Infinity\n${h('e')} NaN\n${h('f')} 0\n${h('1')} -1\n${h('2')} -0\n`],
            ['lp-cache-parse-004', '重复 hash 后者覆盖前者（Map 插入序保持首次位置）', `${h('a')} 0.5\n${h('b')} 1\n${h('a')} 0.7\n`],
            ['lp-cache-parse-005', 'CRLF 行尾（Number 会 trim \\r）', `${h('a')} 1e-9\r\n${h('b')} 2.5\r\n`],
            ['lp-cache-parse-006', '空文件 / 仅换行 / hash 不校验 hex 合法性', ''],
            ['lp-cache-parse-007', '非 hex hash（任意 40 字符）也接受', `${'z'.repeat(40)} 0.123\n`],
            ['lp-cache-parse-008', '额外字段：40位hash + 空格 + 含空格文本（Number 前缀规则）', `${h('a')} 1 2\n${h('b')} 0.5abc\n`],
        ];
        parseCases.forEach(([id, desc, txt]) => {
            const entries = parseCacheTxt(id, txt);
            col.push('cache_line_parse', {
                id,
                group: 'cache_line_parse',
                op: 'cache_line_parse',
                input: encode({ txt }),
                expected: encode(entries),
                sourceTest: 'src/services/FourMemeFactorAggregator.js#_loadFlapP0Cache',
                note: desc,
            });
        });
        // ENOENT：不存在的文件 → 空 Map，不抛
        const missingPath = tmpCachePath(`missing-${process.pid}`);
        try { try { fs.unlinkSync(missingPath); } catch { /* ignore */ } } catch { /* ignore */ }
        {
            const LOG = { info() {}, warn() {}, error() {}, debug() {} };
            const fa = new FA({ flapP0CachePath: missingPath }, LOG);
            fa._loadFlapP0Cache();
            const entries = [];
            for (const [hash, v] of fa._flapP0Cache.entries()) entries.push({ hash, value: encode(v) });
            col.push('cache_line_parse', {
                id: 'lp-cache-parse-009',
                group: 'cache_line_parse',
                op: 'cache_load_missing',
                input: {},
                expected: encode(entries),
                sourceTest: 'src/services/FourMemeFactorAggregator.js#_loadFlapP0Cache',
                note: 'ENOENT 静默：缓存文件缺失 → 空 Map，不抛',
            });
        }
    }

    // ── fitFlapP0Bnb 随机 fuzz（确定性小样本，提供 seed/accepts/bestL 中间锚）──
    {
        const rnd = realMulberry32(0x51A7F17);
        for (let i = 0; i < 12; i++) {
            const n = [2, 3, 5][i % 3];
            const ticks = [];
            let price = 4e-9 + rnd() * 4e-9;
            for (let k = 0; k < n; k++) {
                const buy = rnd() < 0.6;
                const bnb = 0.01 + rnd() * 0.2;
                const tok = 1e6 + rnd() * 2e7;
                const px = price * (1 + (rnd() - 0.5) * 0.05);
                ticks.push({ trade_type: buy ? 'buy' : 'sell', bnb_amount: bnb, token_amount: tok, price_bnb: px });
                price = px * (buy ? 1.01 : 0.99);
            }
            addFit(`lp-fit-fuzz-${String(i + 1).padStart(3, '0')}`, `fit 随机小样本 fuzz #${i + 1}（n=${n}，seed=0x51A7F17）`, ticks, { sourceTest: 'docs/rust-migration/specs/richer-core/launch-price.md#6.3' });
        }
    }

    return {
        fixtures: col.fixtures,
        counts: { total: col.fixtures.length, byGroup: col.groups },
    };
}

// ===========================================================================
// 主流程
// ===========================================================================

function parseArgs(argv) {
    let outDir = DEFAULT_OUT_DIR;
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--out-dir') {
            if (i + 1 >= argv.length) throw new Error('--out-dir 需要参数');
            outDir = path.resolve(argv[++i]);
        } else {
            throw new Error(`未知参数: ${argv[i]}`);
        }
    }
    return { outDir };
}

function topMeta(fileName, moduleName, jsModule, sourceFiles, extra) {
    return {
        schemaVersion: 1,
        file: fileName,
        module: moduleName,
        jsModule,
        baselineCommit: BASELINE_COMMIT,
        baselineCommitFull: BASELINE_COMMIT_FULL,
        recordedAtGitHead: gitHead(),
        oracle: oracleInfo(),
        generator: 'scripts/rust-parity/record-core-leaf-fixtures.cjs',
        sourceDigests: sourceDigests(sourceFiles),
        ...extra,
    };
}

function writeAndVerify(outDir, fileName, doc) {
    fs.mkdirSync(outDir, { recursive: true });
    validateJsModuleHeader(doc.jsModule, `${fileName}.jsModule`);
    const seenIds = new Set();
    for (const c of doc.fixtures) {
        if (!c.id || !c.op) throw new Error(`${fileName}: case 缺 id/op`);
        if (seenIds.has(c.id)) throw new Error(`${fileName}: 重复 case id ${c.id}`);
        seenIds.add(c.id);
        validateEncoded(c.input, `${fileName}#${c.id}.input`);
        validateEncoded(c.expected, `${fileName}#${c.id}.expected`);
    }
    const text = JSON.stringify(doc, null, 2) + '\n';
    const p = path.join(outDir, fileName);
    fs.writeFileSync(p, text, 'utf8');
    const back = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!Array.isArray(back.fixtures)) throw new Error(`${fileName}: fixtures 非数组`);
    if (back.counts && back.counts.total !== back.fixtures.length) throw new Error(`${fileName}: counts.total 与 fixtures 数量不符`);
    for (const c of back.fixtures) {
        if (!c.id || !c.op) throw new Error(`${fileName}: case 缺 id/op`);
        validateEncoded(c.input, `${fileName}#${c.id}.input`);
        validateEncoded(c.expected, `${fileName}#${c.id}.expected`);
    }
    const sha = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    return { path: p, bytes: fs.statSync(p).size, sha256: sha, count: back.fixtures.length };
}

function main() {
    const { outDir } = parseArgs(process.argv.slice(2));
    const jsNum = buildJsNumericFixtures();
    const lp = buildLaunchPriceFixtures();

    const commonSources = [
        'src/market-analysis/launch-price.js',
        'src/services/FourMemeFactorAggregator.js',
        'test/_test_launch_price_p0.cjs',
        'test/_test_fa_backtest_speedups.cjs',
        'docs/rust-migration/specs/richer-core/js-numeric.md',
        'docs/rust-migration/specs/richer-core/launch-price.md',
        'scripts/rust-parity/record-core-leaf-fixtures.cjs',
    ];

    const jsDoc = {
        ...topMeta('js-numeric.json', 'core.jsnum', '(ECMAScript / Node v23.4.0)', commonSources, {
            encoding: JS_NUMERIC_ENCODING_NOTE,
            inputSemantics: JS_NUMERIC_INPUT_NOTE,
            counts: jsNum.counts,
        }),
        fixtures: jsNum.fixtures,
    };
    const lpDoc = {
        ...topMeta('launch-price.json', 'core.launch-price', 'src/market-analysis/launch-price.js', commonSources, {
            encoding: {
                $jsNumber: '{"$jsNumber":"NaN"|"Infinity"|"-Infinity"|"-0"}',
                $jsUndefined: '{"$jsUndefined":true}',
                $jsBigInt: '{"$jsBigInt":"<十进制整数>"}（core-fixture-codec 统一编解码；用于 p0_bnb_from_max_raising 的 maxRaisingWei BigInt 入参）',
                $jsThrow: '{"$jsThrow":{"name":"TypeError"|"Error","message":"<Node v23.4.0 实测逐字文案>"}}（仅期望输出）',
            },
            inputSemantics: {
                ops: 'constants / resolve_launch_price_bnb / floor_launch_price_bnb / p0_bnb_from_max_raising / mulberry32 / fit_flap_p0_bnb / cache_fingerprint / cache_line / cache_line_parse / cache_load_missing。',
                arguments: '键缺席=参数省略；$jsUndefined=显式 undefined；floor 非 number 入参标 jsOnly（JS 关系比较强转、返回值原样透传）。',
                fit: LP_FIT_INSTRUMENTATION_NOTE,
                mulberry32: '输入 seed 按 JS a|=0 ToInt32；expected.u32 为 f64*2^32 精确整数，f64/f64_bits_be 为前 count 个输出。22 种子映射表 lp-mulberry32-001..022：0,1,-1,4294967295,4294967296,NaN,696778,775375,18010,379222,2147483647,-2147483648,1.5,-1.5,"17",undefined,null,Infinity,-Infinity,0.5,4294967297,-4294967297（含 ±Inf/fraction/2^32 wrap）。',
                cache: 'cache_fingerprint 的 fp = "flap-fit-v1|"+len+"|"+每 tick "trade_type,bnb_amount,token_amount,price_bnb|"；sha1 为 UTF-8 小写 hex；cache_line 为 `${hash} ${p0}\\n`；cache_line_parse 经真实 FA._loadFlapP0Cache 读临时文件，expected 为 Map 插入序 entries [{hash,value,bits_be,value_text}]。',
                cacheRoundtrip: '录制器已用真实 FA(flapP0CachePath=tmpdir) 喂 36 tick 验证：首跑落盘行 == sha1+空格+p0+"\\n"，第二实例命中不追加重写；tmp 文件结束即删。',
            },
            qaAdditions: {
                tie: 'lp-fit-tie-001（bits 42d6eaac64f9c128 → seed_str "5.5e-9|100788681828100.62"、seed 644647、p0 bits 3d76db6b2709ae62）；lp-fit-tie-cache-001 + lp-cache-fp-010 + lp-cache-line-003 锁 35-tick tie 指纹/行联动',
                looseInput: 'lp-fit-str-001（token_amount:"1e7" → seed_str "5.5e-9|1e7"、seed 121003、p0 bits 3e377cf0ecedaa96）',
                nullFields: 'lp-fit-null-001（null 字段 seed 文本 null|null；loss ToNumber(null)=0）',
                fitVectors: 'lp-fit-004（buy 0.1/1e7/5.5e-9 + sell 0.05/8e6/6.1e-9）、lp-fit-012（BUY 0.1/1e7/5.5e-9 + sell 0.05/8e6/6.1e-9）、lp-fit-017a/017b（首 tick price 5.5000001e-9 / 5.5001e-9 + buy 0.2/1.8e7/5.8e-9）均完整内嵌 input.ticks',
                cacheFields: 'cache_fingerprint expected={fp,fp_length,sha1}；cache_line expected=`${hash} ${String(p0)}\\n`；cache_line_parse expected=[{hash,value,bits_be,value_text}]（真实 FA._loadFlapP0Cache 临时文件往返）；cache_load_missing expected=[]',
                infinityCacheLine: 'lp-cache-line-004 锁 p0=Infinity 写行文本 "Infinity"',
            },
            counts: lp.counts,
        }),
        fixtures: lp.fixtures,
    };

    const w1 = writeAndVerify(outDir, 'js-numeric.json', jsDoc);
    const w2 = writeAndVerify(outDir, 'launch-price.json', lpDoc);

    for (const [w, label] of [[w1, 'js-numeric.json'], [w2, 'launch-price.json']]) {
        console.log(`${label}: ${w.count} cases, ${w.bytes} bytes, sha256=${w.sha256}`);
    }
    console.log(`out-dir: ${outDir}`);
}

main();
