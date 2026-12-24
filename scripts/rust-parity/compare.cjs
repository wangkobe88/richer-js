#!/usr/bin/env node
// JS ↔ Rust 严格对拍比较器（M0 就绪；零 DB 零网络）。
// 契约（与 rust/crates/richer-core/src/compare.rs 镜像，单测双边锁定）：
//   - bool / string / null / 数组顺序 / 对象结构：逐位一致
//   - 数字：两侧都是安全范围内的整数 → 精确相等；否则绝对值或相对容差 ≤ tol（缺省 1e-9）
//   - 缺失字段 vs null：不同（null 是显式契约）
//   - 对象键序无关
// 用法：
//   node scripts/rust-parity/compare.cjs --js <js-output.json> --rust <rust-output.json>
//        [--abs-tol 1e-9] [--rel-tol 1e-9] [--max-diffs 20] [--json]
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
    return s.length > 120 ? `${s.slice(0, 120)}…(${s.length} bytes)` : s;
}

function numbersEqual(a, b, opts) {
    if (isSafeIntNumber(a) && isSafeIntNumber(b)) return a === b;
    if (a === b) return true;
    const diff = Math.abs(a - b);
    const scale = Math.max(Math.abs(a), Math.abs(b), 1);
    return diff <= opts.absTol || diff <= opts.relTol * scale;
}

function compareJson(js, rust, options = {}) {
    const opts = { ...DEFAULTS, ...options };
    const diffs = [];
    const push = (path, a, b, reason) => {
        if (diffs.length < opts.maxDiffs) diffs.push({ path, js: short(a), rust: short(b), reason });
    };
    const walk = (path, a, b) => {
        if (diffs.length >= opts.maxDiffs) return;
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
            for (let i = 0; i < a.length && diffs.length < opts.maxDiffs; i++) walk(`${path}[${i}]`, a[i], b[i]);
            return;
        }
        // plain object
        const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
        for (const k of keys) {
            if (diffs.length >= opts.maxDiffs) return;
            walk(`${path}.${k}`, Object.prototype.hasOwnProperty.call(a, k) ? a[k] : undefined,
                Object.prototype.hasOwnProperty.call(b, k) ? b[k] : undefined);
        }
    };
    walk('$', js, rust);
    return diffs;
}

function parseArgs(argv) {
    const o = { js: null, rust: null, absTol: DEFAULTS.absTol, relTol: DEFAULTS.relTol, maxDiffs: DEFAULTS.maxDiffs, json: false, help: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const take = () => { if (i + 1 >= argv.length) throw new Error(`缺参数值: ${a}`); return argv[++i]; };
        if (a === '--js') o.js = take();
        else if (a === '--rust') o.rust = take();
        else if (a === '--abs-tol') o.absTol = Number(take());
        else if (a === '--rel-tol') o.relTol = Number(take());
        else if (a === '--max-diffs') o.maxDiffs = Number(take());
        else if (a === '--json') o.json = true;
        else if (a === '--help' || a === '-h') o.help = true;
        else throw new Error(`未知参数: ${a}`);
    }
    return o;
}

function usage() {
    console.log('用法: node scripts/rust-parity/compare.cjs --js <a.json> --rust <b.json> [--abs-tol 1e-9] [--rel-tol 1e-9] [--max-diffs 20] [--json]');
    console.log('退出码: 0=PASS 1=DIFF 2=用法/读取错误');
}

function main() {
    let o;
    try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error('FATAL ' + e.message); process.exit(2); }
    if (o.help) { usage(); return 0; }
    if (!o.js || !o.rust) { console.error('缺 --js / --rust'); usage(); return 2; }
    if (!(o.absTol >= 0) || !(o.relTol >= 0) || !(o.maxDiffs >= 1)) { console.error('容差/--max-diffs 非法'); return 2; }
    let a, b;
    try { a = JSON.parse(fs.readFileSync(o.js, 'utf8')); } catch (e) { console.error('读取 JS JSON 失败: ' + e.message); return 2; }
    try { b = JSON.parse(fs.readFileSync(o.rust, 'utf8')); } catch (e) { console.error('读取 Rust JSON 失败: ' + e.message); return 2; }
    const diffs = compareJson(a, b, { absTol: o.absTol, relTol: o.relTol, maxDiffs: o.maxDiffs });
    const result = { equal: diffs.length === 0, diffCount: diffs.length, absTol: o.absTol, relTol: o.relTol, diffs };
    if (o.json) console.log(JSON.stringify(result, null, 1));
    else if (result.equal) console.log(`PARITY_PASS absTol=${o.absTol} relTol=${o.relTol}`);
    else {
        console.log(`PARITY_FAIL diffs=${diffs.length}（最多显示 ${o.maxDiffs} 条）`);
        for (const d of diffs) console.log(`  ${d.path}｜${d.reason}｜js=${d.js}｜rust=${d.rust}`);
    }
    return result.equal ? 0 : 1;
}

module.exports = { compareJson, canonicalize, parseArgs, numbersEqual, DEFAULTS };

if (require.main === module) process.exit(main());
