#!/usr/bin/env node
// JS ↔ Rust 严格对拍比较器（M0 就绪；零 DB 零网络）。
// 契约（与 rust/crates/richer-core/src/compare.rs 镜像，单测双边锁定）：
//   - bool / string / null / 数组顺序 / 对象结构：逐位一致
//   - 数字：两侧都是安全范围内的整数 → 精确相等；否则绝对值或相对容差 ≤ tol（缺省 1e-9）
//     非有限值（手写 JSON 字面量 `1e999` 可解析出 ±Infinity）：±Infinity 仅同号相等；
//     NaN 与任何值（含 NaN）不相等（fail-closed）；非有限与有限永不相等。合法 JSON 导出
//     （JS JSON.stringify / serde_json）不会产出非有限数，此规则只对非常规输入 fail-closed。
//   - 缺失字段 vs null：不同（null 是显式契约）
//   - 对象键序无关
// 用法：
//   node scripts/rust-parity/compare.cjs --js <js-output.json> --rust <rust-output.json>
//        [--module json|backtest] [--abs-tol 1e-9] [--rel-tol 1e-9] [--max-diffs 20] [--json]
//   backtest 扩展（--module backtest；实现在 compare-backtest.cjs）：
//        [--config <cfg.json>] [--js-path <dot.path>] [--rust-path <dot.path>]
//        [--ignore <path-glob>]... [--ignore-volatile] [--ignore-row-order] [--no-relations]
// 退出码：0=PASS 1=DIFF 2=用法/读取错误
'use strict';
const fs = require('fs');

const SAFE_INT = 9007199254740991;
const DEFAULTS = { absTol: 1e-9, relTol: 1e-9, maxDiffs: 20 };

function canonicalize(v) {
    if (Array.isArray(v)) return v.map(canonicalize);
    if (v && typeof v === 'object') {
        const out = {};
        for (const k of Object.keys(v).sort()) out[k] = canonicalize(v[k]);
        return out;
    }
    return v;
}

function isSafeIntNumber(v) {
    return typeof v === 'number' && Number.isFinite(v) && Number.isInteger(v) && Math.abs(v) <= SAFE_INT;
}

function short(v) {
    if (v === undefined) return '<missing>';
    let s;
    try { s = JSON.stringify(v); } catch { s = String(v); }
    if (s === undefined) s = String(v);
    // JSON.stringify(±Infinity/NaN) === 'null' — keep the real value visible.
    if (typeof v === 'number' && !Number.isFinite(v)) s = String(v);
    return s.length > 120 ? `${s.slice(0, 120)}…(${s.length} bytes)` : s;
}

function validateNumericOptions(opts) {
    if (typeof opts.absTol !== 'number' || !Number.isFinite(opts.absTol) || opts.absTol < 0) {
        throw new Error('absTol 须为有限非负数');
    }
    if (typeof opts.relTol !== 'number' || !Number.isFinite(opts.relTol) || opts.relTol < 0) {
        throw new Error('relTol 须为有限非负数');
    }
    if (typeof opts.maxDiffs !== 'number' || !Number.isInteger(opts.maxDiffs) || opts.maxDiffs < 1) {
        throw new Error('maxDiffs 须为正整数');
    }
}

function numbersEqual(a, b, opts) {
    // Non-finite inputs (always-closed edge: hand-written `1e999` JSON literals or
    // direct API calls). Never let ±Infinity / NaN fall into the tolerance branch.
    if (!Number.isFinite(a) || !Number.isFinite(b)) {
        if (Number.isNaN(a) || Number.isNaN(b)) return false; // NaN differs from everything (incl. NaN)
        return a === b; // ±Infinity: same sign only
    }
    if (isSafeIntNumber(a) && isSafeIntNumber(b)) return a === b;
    if (a === b) return true;
    const diff = Math.abs(a - b);
    const scale = Math.max(Math.abs(a), Math.abs(b), 1);
    return diff <= opts.absTol || diff <= opts.relTol * scale;
}

function compareJsonDetailed(js, rust, options = {}) {
    const opts = { ...DEFAULTS, ...options };
    validateNumericOptions(opts);
    const diffs = [];
    let totalDiffs = 0;
    const push = (path, a, b, reason) => {
        totalDiffs++;
        if (diffs.length < opts.maxDiffs) diffs.push({ path, js: short(a), rust: short(b), reason });
    };
    const walk = (path, a, b) => {
        const hasA = a !== undefined, hasB = b !== undefined;
        if (!hasA && !hasB) return;
        if (hasA && !hasB) return push(path, a, undefined, 'missing-in-rust');
        if (!hasA && hasB) return push(path, undefined, b, 'extra-in-rust');
        if (a === null || b === null) {
            if (a !== b) push(path, a, b, 'type-mismatch');
            return;
        }
        const ta = Array.isArray(a) ? 'array' : typeof a;
        const tb = Array.isArray(b) ? 'array' : typeof b;
        if (ta !== tb) return push(path, a, b, 'type-mismatch');
        if (ta === 'number') {
            if (!numbersEqual(a, b, opts)) push(path, a, b, 'number-diff');
            return;
        }
        if (ta === 'boolean' || ta === 'string') {
            if (a !== b) push(path, a, b, 'value-diff');
            return;
        }
        if (ta === 'array') {
            if (a.length !== b.length) return push(path, `array len ${a.length}`, `array len ${b.length}`, 'array-length');
            for (let i = 0; i < a.length; i++) walk(`${path}[${i}]`, a[i], b[i]);
            return;
        }
        // plain object
        const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
        for (const k of keys) {
            walk(`${path}.${k}`, Object.prototype.hasOwnProperty.call(a, k) ? a[k] : undefined,
                Object.prototype.hasOwnProperty.call(b, k) ? b[k] : undefined);
        }
    };
    walk('$', js, rust);
    return { diffs, totalDiffs };
}

function compareJson(js, rust, options = {}) {
    return compareJsonDetailed(js, rust, options).diffs;
}

function parseArgs(argv) {
    const o = {
        js: null, rust: null, absTol: DEFAULTS.absTol, relTol: DEFAULTS.relTol, maxDiffs: DEFAULTS.maxDiffs,
        json: false, help: false,
        module: 'json', config: null, ignore: [], ignoreVolatile: false,
        ignoreRowOrder: false, noRelations: false, jsPath: null, rustPath: null,
    };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const take = () => { if (i + 1 >= argv.length) throw new Error(`缺参数值: ${a}`); return argv[++i]; };
        if (a === '--js') o.js = take();
        else if (a === '--rust') o.rust = take();
        else if (a === '--abs-tol') o.absTol = Number(take());
        else if (a === '--rel-tol') o.relTol = Number(take());
        else if (a === '--max-diffs') o.maxDiffs = Number(take());
        else if (a === '--json') o.json = true;
        else if (a === '--module') o.module = take();
        else if (a === '--config') o.config = take();
        else if (a === '--ignore') o.ignore.push(take());
        else if (a === '--ignore-volatile') o.ignoreVolatile = true;
        else if (a === '--ignore-row-order') o.ignoreRowOrder = true;
        else if (a === '--no-relations') o.noRelations = true;
        else if (a === '--js-path') o.jsPath = take();
        else if (a === '--rust-path') o.rustPath = take();
        else if (a === '--help' || a === '-h') o.help = true;
        else throw new Error(`未知参数: ${a}`);
    }
    return o;
}

function loadConfigFile(file) {
    let raw;
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`读取 --config 失败: ${e.message}`); }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('--config 须为 JSON 对象');
    const known = ['absTol', 'relTol', 'maxDiffs', 'ignore', 'ignoreVolatile', 'match', 'requireRowOrder', 'checkRelations', 'relations'];
    for (const k of Object.keys(raw)) {
        if (!known.includes(k)) throw new Error(`--config 未知键: ${k}`);
    }
    return raw;
}

function extractPath(value, dotPath) {
    const parts = String(dotPath).replace(/\[(\d+)\]/g, '.$1').split('.').filter((s) => s.length > 0);
    let cur = value;
    for (const part of parts) {
        if (cur === null || cur === undefined || typeof cur !== 'object') {
            throw new Error(`路径不存在: ${dotPath}`);
        }
        if (!Object.prototype.hasOwnProperty.call(cur, part)) {
            throw new Error(`路径不存在: ${dotPath}`);
        }
        cur = cur[part];
    }
    return cur;
}

function usage() {
    console.log('用法: node scripts/rust-parity/compare.cjs --js <a.json> --rust <b.json> [--module json|backtest] [--abs-tol 1e-9] [--rel-tol 1e-9] [--max-diffs 20] [--json] [--js-path <dot.path>] [--rust-path <dot.path>]');
    console.log('      --module backtest 扩展: [--config <cfg.json>] [--ignore <path-glob>]... [--ignore-volatile] [--ignore-row-order] [--no-relations]');
    console.log('      注意: --config/--ignore/--ignore-volatile/--ignore-row-order/--no-relations 仅 --module backtest 可用；json 模式携带即 exit 2');
    console.log('退出码: 0=PASS 1=DIFF 2=用法/读取错误');
}

function main() {
    let o;
    try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error('FATAL ' + e.message); process.exit(2); }
    if (o.help) { usage(); return 0; }
    if (o.module !== 'json' && o.module !== 'backtest') { console.error(`未知 --module: ${o.module}`); return 2; }
    if (!o.js || !o.rust) { console.error('缺 --js / --rust'); usage(); return 2; }
    if (!Number.isFinite(o.absTol) || o.absTol < 0 || !Number.isFinite(o.relTol) || o.relTol < 0
        || !Number.isInteger(o.maxDiffs) || o.maxDiffs < 1) {
        console.error('FATAL 容差/--max-diffs 非法（容差须为有限非负数，maxDiffs 须为正整数）');
        return 2;
    }
    if (o.module === 'json') {
        const backtestOnly = [];
        if (o.config != null) backtestOnly.push('--config');
        if (o.ignore.length > 0) backtestOnly.push('--ignore');
        if (o.ignoreVolatile) backtestOnly.push('--ignore-volatile');
        if (o.ignoreRowOrder) backtestOnly.push('--ignore-row-order');
        if (o.noRelations) backtestOnly.push('--no-relations');
        if (backtestOnly.length > 0) {
            console.error(`FATAL ${backtestOnly.join('/')} 仅 --module backtest 可用（当前 --module json），请显式加 --module backtest 或移除这些参数`);
            return 2;
        }
    }
    let a, b;
    try { a = JSON.parse(fs.readFileSync(o.js, 'utf8')); } catch (e) { console.error('读取 JS JSON 失败: ' + e.message); return 2; }
    try { b = JSON.parse(fs.readFileSync(o.rust, 'utf8')); } catch (e) { console.error('读取 Rust JSON 失败: ' + e.message); return 2; }
    try {
        if (o.jsPath != null) a = extractPath(a, o.jsPath);
        if (o.rustPath != null) b = extractPath(b, o.rustPath);
    } catch (e) { console.error('FATAL ' + e.message); return 2; }

    let result;
    let totalDiffCount = 0;
    let summary = null;
    if (o.module === 'backtest') {
        let cfg;
        try { cfg = o.config ? loadConfigFile(o.config) : {}; } catch (e) { console.error('FATAL ' + e.message); return 2; }
        if (cfg.ignoreVolatile != null && typeof cfg.ignoreVolatile !== 'boolean') { console.error('FATAL --config ignoreVolatile 须为布尔值'); return 2; }
        if (cfg.ignore != null && !Array.isArray(cfg.ignore)) { console.error('FATAL --config ignore 须为数组'); return 2; }
        let mod;
        try { mod = require('./compare-backtest.cjs'); } catch (e) { console.error('FATAL 加载 backtest 比较模块失败: ' + e.message); return 2; }
        const argv = process.argv.slice(2);
        const opts = {
            absTol: argv.includes('--abs-tol') ? o.absTol : (cfg.absTol != null ? cfg.absTol : o.absTol),
            relTol: argv.includes('--rel-tol') ? o.relTol : (cfg.relTol != null ? cfg.relTol : o.relTol),
            maxDiffs: argv.includes('--max-diffs') ? o.maxDiffs : (cfg.maxDiffs != null ? cfg.maxDiffs : o.maxDiffs),
            match: cfg.match != null ? cfg.match : undefined,
            requireRowOrder: o.ignoreRowOrder ? false : (cfg.requireRowOrder != null ? cfg.requireRowOrder : true),
            checkRelations: o.noRelations ? false : (cfg.checkRelations != null ? cfg.checkRelations : true),
            relations: cfg.relations || {},
            ignore: [],
        };
        if (cfg.ignoreVolatile === true) opts.ignore.push(...mod.VOLATILE_IGNORE_PATTERNS);
        if (Array.isArray(cfg.ignore)) opts.ignore.push(...cfg.ignore);
        if (o.ignoreVolatile) opts.ignore.push(...mod.VOLATILE_IGNORE_PATTERNS);
        opts.ignore.push(...o.ignore);
        try {
            result = mod.compareBacktest(a, b, opts);
            summary = mod.formatSummary(result);
        } catch (e) {
            console.error('FATAL ' + e.message);
            return 2;
        }
        totalDiffCount = result.diffCount;
    } else {
        const { diffs, totalDiffs } = compareJsonDetailed(a, b, { absTol: o.absTol, relTol: o.relTol, maxDiffs: o.maxDiffs });
        totalDiffCount = totalDiffs;
        result = {
            equal: totalDiffs === 0,
            diffCount: totalDiffs,
            shown: diffs.length,
            maxDiffs: o.maxDiffs,
            absTol: o.absTol,
            relTol: o.relTol,
            diffs,
        };
    }

    if (o.json) console.log(JSON.stringify(result, null, 1));
    else if (o.module === 'backtest') console.log(summary);
    else if (result.equal) console.log(`PARITY_PASS absTol=${o.absTol} relTol=${o.relTol}`);
    else {
        console.log(`PARITY_FAIL diffs=${totalDiffCount}（显示 ${result.diffs.length}/${totalDiffCount} 条，上限 ${o.maxDiffs}）`);
        for (const d of result.diffs) console.log(`  ${d.path}｜${d.reason}｜js=${d.js}｜rust=${d.rust}`);
    }
    return result.equal ? 0 : 1;
}

module.exports = {
    compareJson, compareJsonDetailed, canonicalize, parseArgs, numbersEqual, short, isSafeIntNumber, DEFAULTS,
    loadConfigFile, extractPath, validateNumericOptions,
};

if (require.main === module) process.exit(main());
