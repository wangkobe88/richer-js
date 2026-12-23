#!/usr/bin/env node
'use strict';
// 零 DB 零网络单测：efficiency tooling（sync-test-locks / test-runner）
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const P = path.join(ROOT, 'plugins', 'strategy-loop', 'scripts');
const sync = require(path.join(P, 'sync-test-locks.cjs'));
const runner = require(path.join(P, 'test-runner.cjs'));

let failed = 0;
function check(name, fn) {
  try { fn(); console.log(`ok - ${name}`); }
  catch (e) { failed++; console.error(`FAIL - ${name}: ${e.stack || e.message}`); }
}

check('sync-test-locks: 解析源码常量/门数/激活集/模板版本', () => {
  const fpSrc = [
    "const FACTOR_PREBUY_VERSION = 'FP178';",
    'const GATE_ARM_CODES = Object.freeze({',
    "  arm_a: ['arm_a'],",
    "  arm_b: ['arm_b'],",
    '});',
    "const _ACTIVATION_ONLY_ARM_CODES_BASE = new Set(['x', 'y']);",
    "const ACTIVATION_ONLY_ARM_CODES = new Set(['front', ..._ACTIVATION_ONLY_ARM_CODES_BASE]);",
  ].join('\n');
  const ptSrc = "const POINT_TYPE_VERSION = 'PT326';";
  const sptSrc = "const SELL_POINT_TYPE_VERSION = 'SPT8';";
  const templateHtml = '<script src="/static/js/experiment_signals.js?v=527"></script>';
  const v = sync.parseSourceVersions({ fpSrc, ptSrc, sptSrc, templateHtml });
  assert.deepStrictEqual([v.fp, v.pt, v.spt, v.templateV, v.gateCount, v.activationOnlyCount], ['FP178', 'PT326', 'SPT8', 527, 2, 3]);
});

check('sync-test-locks: 只改当前版本/门数/模板锁，历史注记不动', () => {
  const text = [
    "// 历史：FP175=2026-12-23 loop-20261223-0157Z-sellpoint-crossarm",
    "assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP175');",
    "assert.ok(fp.includes(\"const FACTOR_PREBUY_VERSION = 'FP175';\"));",
    "assert.ok(f.src.includes('FP175=2026-12-23 loop-20261223-0157Z'));",
    "assert.strictEqual(R.POINT_TYPE_VERSION, 'PT323');",
    "assert.ok(rsrc.includes(\"const POINT_TYPE_VERSION = 'PT323';\"));",
    "assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT7');",
    "assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 107);",
    "assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 105);",
    "assert.strictEqual(r.gates.length, 107);",
    "assert.strictEqual(r.gates.length === 107, true);",
    "[r.gates.length, r.gates.filter((x) => !x.category).length], [107, 0]",
    "assert.strictEqual(ids.length, 107);",
    "assert.ok(html.includes('experiment_signals.js?v=524'));",
  ].join('\n');
  const from = { fp: 'FP175', pt: 'PT323', spt: 'SPT7', gateCount: 107, activationOnlyCount: 105, gateRows: 107, templateV: 524 };
  const to = { fp: 'FP178', pt: 'PT326', spt: 'SPT8', gateCount: 110, activationOnlyCount: 108, gateRows: 110, templateV: 527 };
  const { text: out, counts } = sync.rewriteTestText(text, from, to);
  assert.ok(out.includes("assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP178');"));
  assert.ok(out.includes("const FACTOR_PREBUY_VERSION = 'FP178';"));
  assert.ok(out.includes("assert.ok(f.src.includes('FP175=2026-12-23 loop-20261223-0157Z'));"), '历史 FP175= 注记不应被改');
  assert.ok(out.includes("// 历史：FP175=2026-12-23"), '注释历史不应被改');
  assert.ok(out.includes("assert.strictEqual(R.POINT_TYPE_VERSION, 'PT326');"));
  assert.ok(out.includes("const POINT_TYPE_VERSION = 'PT326';"));
  assert.ok(out.includes("assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');"));
  assert.ok(out.includes('Object.keys(FP.GATE_ARM_CODES).length, 110'));
  assert.ok(out.includes('FP.ACTIVATION_ONLY_ARM_CODES.size, 108'));
  assert.ok(out.includes('r.gates.length, 110'));
  assert.ok(out.includes('r.gates.length === 110'));
  assert.ok(out.includes('[r.gates.length, r.gates.filter((x) => !x.category).length], [110, 0]'));
  assert.ok(out.includes('assert.strictEqual(ids.length, 110)'));
  assert.ok(out.includes("experiment_signals.js?v=527"));
  assert.deepStrictEqual([counts.fp, counts.pt, counts.spt, counts.templateV], [2, 2, 1, 1]);
  assert.ok(counts.gateCount >= 1 && counts.activationOnly === 1 && counts.gateRows >= 4);
});

check('sync-test-locks: syncTestLocks 支持 dry-run / 写入 / 只扫指定文件', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rj-sync-'));
  fs.mkdirSync(path.join(dir, 'test'));
  const f = path.join(dir, 'test', '_test_x.cjs');
  fs.writeFileSync(f, "assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP1');\n");
  const from = { fp: 'FP1', pt: 'PT1', spt: 'SPT1', gateCount: 1, activationOnlyCount: 1, gateRows: 1, templateV: 1 };
  const to = { fp: 'FP2', pt: 'PT2', spt: 'SPT2', gateCount: 2, activationOnlyCount: 2, gateRows: 2, templateV: 2 };
  const dry = sync.syncTestLocks({ repoRoot: dir, from, to, dryRun: true });
  assert.strictEqual(dry.changedFiles.length, 1);
  assert.ok(fs.readFileSync(f, 'utf8').includes("'FP1'"), 'dry-run 不写盘');
  const wet = sync.syncTestLocks({ repoRoot: dir, from, to, dryRun: false });
  assert.strictEqual(wet.changedFiles.length, 1);
  assert.ok(fs.readFileSync(f, 'utf8').includes("'FP2'"));
  fs.rmSync(dir, { recursive: true, force: true });
});

check('test-runner: 纯选择 / failCount / known-failure 分类', () => {
  const tests = [
    { file: '/x/_test_a.cjs', text: "require('foo-bar'); // arm_new" },
    { file: '/x/_test_b.cjs', text: 'unrelated stuff' },
    { file: '/x/_test_c.cjs', text: 'const v = POINT_TYPE_VERSION;' },
  ];
  const sel = runner.selectTestsByTokens(['src/foo-bar.js', 'src/point-type-router.js'], tests, {
    'src/foo-bar.js': new Set(['arm_new']),
    'src/point-type-router.js': new Set(['POINT_TYPE_VERSION']),
  });
  const names = sel.files.map((f) => path.basename(f)).sort();
  assert.deepStrictEqual(names, ['_test_a.cjs', '_test_c.cjs']);
  assert.strictEqual(runner.parseFailCount('结果：3 通过 / 2 失败'), 2);
  assert.strictEqual(runner.parseFailCount('1 failed'), 1);
  assert.strictEqual(runner.parseFailCount('all good'), null);
  const known = { entries: new Map([
    ['_test_old.cjs', { file: '_test_old.cjs', failCount: 2, tail: '2 失败' }],
    ['_test_changed.cjs', { file: '_test_changed.cjs', failCount: 1, tail: '1 失败' }],
  ]) };
  const results = [
    { file: '/t/_test_old.cjs', status: 'fail', failCount: 2, tail: '2 失败' },
    { file: '/t/_test_changed.cjs', status: 'fail', failCount: 3, tail: '3 失败' },
    { file: '/t/_test_newpass.cjs', status: 'pass', failCount: null, tail: '' },
    { file: '/t/_test_newfail.cjs', status: 'fail', failCount: 1, tail: 'err' },
  ];
  runner.annotateKnownFailures(results, known);
  assert.deepStrictEqual(results.map((r) => r.final), ['known_failure', 'known_file_changed', 'pass', 'new_failure']);
});

check('test-runner: CLI 并行执行 / 超时 / known failures 流程（零 DB 零网络临时目录）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rj-tr-cli-'));
  const tdir = path.join(dir, 'test');
  fs.mkdirSync(tdir, { recursive: true });
  fs.writeFileSync(path.join(tdir, '_test_pass.cjs'), "console.log('ok');\n");
  fs.writeFileSync(path.join(tdir, '_test_fail.cjs'), "console.log('1 项失败'); process.exit(1);\n");
  fs.writeFileSync(path.join(tdir, '_test_timeout.cjs'), 'setTimeout(() => {}, 5000);\n');
  const script = path.join(P, 'test-runner.cjs');
  const jsonOut = path.join(dir, 'out.json');
  let r = spawnSync(process.execPath, [script, '--root', dir, '--only', '_test_pass,_test_fail,_test_timeout', '--jobs', '2', '--timeout-sec', '1', '--quiet', '--json', jsonOut], { encoding: 'utf8' });
  assert.strictEqual(r.status, 1, r.stderr);
  const sum = JSON.parse(fs.readFileSync(jsonOut, 'utf8')).summary;
  assert.strictEqual(sum.selected, 3);
  assert.strictEqual(sum.passed, 1);
  assert.strictEqual(sum.newFailures, 2);
  assert.ok(sum.newFailureDetails.some((x) => x.file === '_test_timeout.cjs' && x.final === 'timeout'));
  // 写 known failures 后重跑：仅既有失败不阻断（timeout 也记录为 known，需同 tail 才放过；先去掉 timeout）
  r = spawnSync(process.execPath, [script, '--root', dir, '--only', '_test_pass,_test_fail', '--jobs', '2', '--write-known-failures', path.join(dir, 'known.json')], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  r = spawnSync(process.execPath, [script, '--root', dir, '--only', '_test_pass,_test_fail', '--jobs', '2', '--known-failures', path.join(dir, 'known.json'), '--quiet', '--json', jsonOut], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const sum2 = JSON.parse(fs.readFileSync(jsonOut, 'utf8')).summary;
  assert.strictEqual(sum2.knownFailures, 1);
  assert.strictEqual(sum2.newFailures, 0);
  // 同文件失败数变化 → 阻断
  fs.writeFileSync(path.join(tdir, '_test_fail.cjs'), "console.log('2 项失败'); process.exit(1);\n");
  r = spawnSync(process.execPath, [script, '--root', dir, '--only', '_test_pass,_test_fail', '--jobs', '2', '--known-failures', path.join(dir, 'known.json'), '--quiet'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 1);
  assert.ok(JSON.parse(r.stdout).newFailureDetails[0].final === 'known_file_changed');
  fs.rmSync(dir, { recursive: true, force: true });
});

check('test-runner: canonicalizeTail 去除 PID/仓库路径/ESM 警告噪声', () => {
  const r = require(path.join(P, 'test-runner.cjs'));
  const raw = `(node:12345) ExperimentalWarning: CommonJS module ${ROOT}/src/a.js is loading ES Module ${ROOT}/node_modules/uuid/x.js using require().\nTRUE FAIL at ${ROOT}/test/x.cjs`;
  const out = r.canonicalizeTail(raw, ROOT);
  assert.ok(!/12345/.test(out));
  assert.ok(!out.includes(ROOT));
  assert.ok(out.includes('<ROOT>'));
});
console.log(`\n_test_strategy_loop_tooling: ${failed ? `${failed} FAILED` : 'all passed'}`);
process.exit(failed ? 1 : 0);
