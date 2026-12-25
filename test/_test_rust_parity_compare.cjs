#!/usr/bin/env node
// scripts/rust-parity/compare.cjs 零 DB 零网络单测：容差契约 / 缺失 vs null / 键序无关 / CLI 退出码。
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const {
    compareJson, compareJsonDetailed, canonicalize, parseArgs, numbersEqual, DEFAULTS,
} = require(path.join(__dirname, '..', 'scripts', 'rust-parity', 'compare.cjs'));
process.exitCode = 1;

// 1. 结构/类型契约
assert.deepStrictEqual(compareJson({ b: 1, a: [true, 'x', null] }, { a: [true, 'x', null], b: 1 }), []);
let d = compareJson({ x: 1 }, { x: '1' });
assert.strictEqual(d[0].path, '$.x');
assert.strictEqual(d[0].reason, 'type-mismatch');
d = compareJson({ x: null }, {});
assert.strictEqual(d[0].reason, 'missing-in-rust');
d = compareJson({}, { x: null });
assert.strictEqual(d[0].reason, 'extra-in-rust');
d = compareJson([1, 2], [2, 1]);
assert.strictEqual(d[0].path, '$[0]');
d = compareJson([1, 2], [1, 2, 3]);
assert.strictEqual(d[0].reason, 'array-length');

// 2. 浮点容差：≤1e-9 通过、超过失败；安全整数精确
assert.deepStrictEqual(compareJson({ v: 1.0 }, { v: 1.0 + 1e-10 }), []);
assert.ok(compareJson({ v: 1.0 }, { v: 1.0 + 1e-6 }).length === 1);
assert.deepStrictEqual(compareJson({ v: 9007199254740991 }, { v: 9007199254740991 }), []);
assert.ok(compareJson({ v: 2 }, { v: 2.5 }).length === 1);
assert.ok(compareJson({ v: 1e9 }, { v: 1e9 + 0.5 }).length === 0); // rel tol
assert.deepStrictEqual(compareJson({ v: -0 }, { v: 0 }), []); // JS Number 无 -0 差异

// 2b. 非有限数 strict fail-closed（N1）：±Infinity 仅同号相等，NaN 与任何值（含 NaN）不等
const NOPT = DEFAULTS;
assert.strictEqual(numbersEqual(Infinity, 5, NOPT), false);
assert.strictEqual(numbersEqual(5, Infinity, NOPT), false);
assert.strictEqual(numbersEqual(Infinity, -Infinity, NOPT), false);
assert.strictEqual(numbersEqual(-Infinity, -Infinity, NOPT), true);
assert.strictEqual(numbersEqual(Infinity, Infinity, NOPT), true);
assert.strictEqual(numbersEqual(NaN, NaN, NOPT), false);
assert.strictEqual(numbersEqual(NaN, 0, NOPT), false);
assert.strictEqual(numbersEqual(1e308, -1e308, NOPT), false);
assert.deepStrictEqual(compareJson({ x: Infinity }, { x: Infinity }), []);
assert.strictEqual(compareJson({ x: Infinity }, { x: 5 }).length, 1);
assert.strictEqual(compareJson({ x: -Infinity }, { x: Infinity }).length, 1);
assert.strictEqual(compareJson({ x: NaN }, { x: NaN }).length, 1);
assert.strictEqual(compareJson({ x: NaN }, { x: 0 }).length, 1);

// 2c. 容差/参数校验（N7）：非有限/负数/NaN 一律抛错，不静默放行
assert.throws(() => compareJson({ x: 1 }, { x: 1 }, { absTol: Infinity }), /absTol/);
assert.throws(() => compareJson({ x: 1 }, { x: 1 }, { absTol: NaN }), /absTol/);
assert.throws(() => compareJson({ x: 1 }, { x: 1 }, { absTol: -1 }), /absTol/);
assert.throws(() => compareJson({ x: 1 }, { x: 1 }, { relTol: Infinity }), /relTol/);
assert.throws(() => compareJson({ x: 1 }, { x: 1 }, { relTol: -1 }), /relTol/);
assert.throws(() => compareJson({ x: 1 }, { x: 1 }, { maxDiffs: 1.5 }), /maxDiffs/);

// 2d. diffCount=实际总数 / shown=实际输出条数（N6）
const det = compareJsonDetailed({ a: 1, b: 2, c: 3 }, { a: 9, b: 9, c: 9 }, { maxDiffs: 1 });
assert.strictEqual(det.totalDiffs, 3);
assert.strictEqual(det.diffs.length, 1);
assert.strictEqual(det.diffs[0].path, '$.a');

// 3. canonicalize
assert.strictEqual(JSON.stringify(canonicalize({ b: 1, a: { y: 2, x: 3 } })), '{"a":{"x":3,"y":2},"b":1}');

// 4. 参数解析
assert.deepStrictEqual(parseArgs(['--js', 'a', '--rust', 'b', '--json']).json, true);
assert.throws(() => parseArgs(['--bogus']), /未知参数/);

// 5. CLI 退出码（真实进程）
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rust-parity-'));
const aFile = path.join(dir, 'a.json');
const bFile = path.join(dir, 'b.json');
const cFile = path.join(dir, 'c.json');
fs.writeFileSync(aFile, JSON.stringify({ x: 1.0, arr: [1, 2], s: 'hi' }));
fs.writeFileSync(bFile, JSON.stringify({ s: 'hi', arr: [1, 2], x: 1.0 + 1e-11 }));
fs.writeFileSync(cFile, JSON.stringify({ s: 'hi', arr: [2, 1], x: 1.0 }));
const cli = path.join(__dirname, '..', 'scripts', 'rust-parity', 'compare.cjs');
const run = (args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
let r = run(['--js', aFile, '--rust', bFile]);
assert.strictEqual(r.status, 0, r.stdout + r.stderr);
assert.match(r.stdout, /PARITY_PASS/);
r = run(['--js', aFile, '--rust', cFile, '--json']);
assert.strictEqual(r.status, 1);
const parsed = JSON.parse(r.stdout);
assert.strictEqual(parsed.equal, false);
assert.ok(parsed.diffs.length >= 2);
r = run(['--help']);
assert.strictEqual(r.status, 0);
assert.match(r.stdout, /用法/);
r = run(['--js', aFile]);
assert.strictEqual(r.status, 2);

// 5b. CLI 非有限 JSON 字面量（`1e999` → Infinity）不得假 PASS（N1）
const infA = path.join(dir, 'inf-a.json');
const infB = path.join(dir, 'inf-b.json');
fs.writeFileSync(infA, '{"x":1e999,"y":1e999,"z":1e999}');
fs.writeFileSync(infB, '{"x":100000,"y":-1e999,"z":1e999}');
r = run(['--js', infA, '--rust', infB, '--json']);
assert.strictEqual(r.status, 1, r.stdout + r.stderr);
const infOut = JSON.parse(r.stdout);
assert.strictEqual(infOut.equal, false);
assert.strictEqual(infOut.diffCount, 2);
assert.ok(infOut.diffs.some((d) => d.path === '$.x' && d.reason === 'number-diff'));
assert.ok(infOut.diffs.some((d) => d.path === '$.y' && d.reason === 'number-diff'));
const infDiffX = infOut.diffs.find((d) => d.path === '$.x');
assert.strictEqual(infDiffX.js, 'Infinity'); // short() must not hide non-finite as null
// same-sign Infinity vs Infinity passes; -Infinity vs Infinity fails
const infA2 = path.join(dir, 'inf-a2.json');
const infB2 = path.join(dir, 'inf-b2.json');
fs.writeFileSync(infA2, '{"x":1e999,"y":-1e999}');
fs.writeFileSync(infB2, '{"x":1e999,"y":-1e999}');
assert.strictEqual(run(['--js', infA2, '--rust', infB2]).status, 0);
fs.writeFileSync(infB2, '{"x":1e999,"y":1e999}');
assert.strictEqual(run(['--js', infA2, '--rust', infB2]).status, 1);

// 5c. CLI 容差校验（N7）：Infinity / 负数 / NaN / 非整数 maxDiffs → exit 2
for (const badArgs of [
    ['--abs-tol', '1e999'],
    ['--abs-tol', '-1'],
    ['--abs-tol', 'NaN'],
    ['--rel-tol', '1e999'],
    ['--rel-tol', '-1'],
    ['--rel-tol', 'NaN'],
    ['--max-diffs', '1.5'],
]) {
    const rr = run(['--js', aFile, '--rust', bFile, ...badArgs]);
    assert.strictEqual(rr.status, 2, `${badArgs.join(' ')} => ${rr.stdout}${rr.stderr}`);
    assert.match(rr.stderr, /FATAL/);
}
assert.strictEqual(run(['--js', aFile, '--rust', aFile, '--abs-tol', '0', '--rel-tol', '0']).status, 0);

// 5d. CLI diffCount/shown（N6）：3 处实际差异 + --max-diffs 1
const manyA = path.join(dir, 'many-a.json');
const manyB = path.join(dir, 'many-b.json');
fs.writeFileSync(manyA, JSON.stringify({ a: 1, b: 2, c: 3 }));
fs.writeFileSync(manyB, JSON.stringify({ a: 9, b: 9, c: 9 }));
r = run(['--js', manyA, '--rust', manyB, '--max-diffs', '1', '--json']);
assert.strictEqual(r.status, 1);
const manyOut = JSON.parse(r.stdout);
assert.strictEqual(manyOut.equal, false);
assert.strictEqual(manyOut.diffCount, 3);
assert.strictEqual(manyOut.shown, 1);
assert.strictEqual(manyOut.diffs.length, 1);
r = run(['--js', manyA, '--rust', manyB, '--max-diffs', '1']);
assert.strictEqual(r.status, 1);
assert.match(r.stdout, /PARITY_FAIL diffs=3/);
assert.match(r.stdout, /显示 1\/3/);

// 5e. json 模式拒绝 backtest 专属 flag/config（N8 fail-loud），不得静默 exit 0
for (const extra of [
    ['--config', path.join(dir, 'nope.json')],
    ['--ignore', '$.x'],
    ['--ignore-volatile'],
    ['--ignore-row-order'],
    ['--no-relations'],
]) {
    for (const modArgs of [[], ['--module', 'json']]) {
        const rr = run(['--js', aFile, '--rust', bFile, ...modArgs, ...extra]);
        assert.strictEqual(rr.status, 2, `${modArgs.join(' ')} ${extra.join(' ')} => ${rr.stdout}${rr.stderr}`);
        assert.match(rr.stderr, /仅 --module backtest 可用/);
    }
}
// --js-path/--rust-path 为共享提取参数：json 模式仍可用
const wrapFile = path.join(dir, 'wrap.json');
fs.writeFileSync(wrapFile, JSON.stringify({ expected: { s: 'hi', arr: [1, 2], x: 1.0 } }));
r = run(['--js', wrapFile, '--js-path', 'expected', '--rust', bFile]);
assert.strictEqual(r.status, 0, r.stdout + r.stderr);

fs.rmSync(dir, { recursive: true, force: true });

console.log('PASS _test_rust_parity_compare');
process.exitCode = 0;
