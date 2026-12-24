#!/usr/bin/env node
// scripts/rust-parity/compare.cjs 零 DB 零网络单测：容差契约 / 缺失 vs null / 键序无关 / CLI 退出码。
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { compareJson, canonicalize, parseArgs } = require(path.join(__dirname, '..', 'scripts', 'rust-parity', 'compare.cjs'));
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
fs.rmSync(dir, { recursive: true, force: true });

console.log('PASS _test_rust_parity_compare');
process.exitCode = 0;
