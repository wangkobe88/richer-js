#!/usr/bin/env node
'use strict';
// 零 DB 零网络单测：ab-cycle 正式 A/B 编排器（纯函数 + dry-run CLI + done 文件校验）
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const P = path.join(ROOT, 'plugins', 'strategy-loop', 'scripts');
const ac = require(path.join(P, 'ab-cycle.cjs'));

let failed = 0;
function check(name, fn) {
  try { fn(); console.log(`ok - ${name}`); }
  catch (e) { failed++; console.error(`FAIL - ${name}: ${e.stack || e.message}`); }
}

check('ab-cycle: label 清洗 / baseline 解析 / 参数构建 / done 解析', () => {
  assert.strictEqual(ac.sanitizeLabel('  my tag/1! '), 'my-tag-1');
  const baseline = {
    windows: { w0: ['2026-12-20T14:40:00Z', '2026-12-22T14:40:00Z'], w1: ['2026-12-18T14:40:00Z', '2026-12-20T14:40:00Z'] },
    expIds: { w0: 'id-w0', w1: 'id-w1' }, recentKeys: ['w0', 'wp'],
  };
  const plan = ac.resolveWindowPlan(baseline, ['w0', 'w1']);
  assert.deepStrictEqual(plan.map((x) => [x.key, x.srcId, x.start]), [['w0', 'id-w0', '2026-12-20T14:40:00Z'], ['w1', 'id-w1', '2026-12-18T14:40:00Z']]);
  assert.deepStrictEqual(ac.buildRunnerArgs({ commit: 'abc', label: 'L1', timeoutSec: 60, pt: 'PT9', packVersion: 'v184', ids: ['a', 'b'] }), ['scripts/run-backtests-parallel.cjs', 'abc', 'L1', '60', 'PT9', 'v184', 'a', 'b']);
  assert.deepStrictEqual(ac.buildAnalyzeArgs({ ids: ['a', 'b'], keys: ['w0', 'w1'], outFile: '/o.json' }), ['plugins/strategy-loop/scripts/analyze-windows.cjs', 'summary', '--ids', 'a,b', '--keys', 'w0,w1', '--out', '/o.json']);
  assert.deepStrictEqual(ac.buildCompareArgs({ controlSummary: 'c.json', treatmentSummary: 't.json', integrity: 'i.json', recentKeys: ['w0', 'wp'], outFile: 'ab.json' }), ['plugins/strategy-loop/scripts/compare-ab.cjs', '--control', 'c.json', '--treatment', 't.json', '--integrity', 'i.json', '--recent-keys', 'w0,wp', '--out', 'ab.json']);
  assert.deepStrictEqual(ac.buildCloneArgs({ srcId: 's', name: 'n', desc: 'd' }), ['scripts/clone-experiment.cjs', '--src', 's', '--name', 'n', '--desc', 'd']);
  assert.deepStrictEqual(ac.buildSetWindowArgs({ id: 'i', start: 's', end: 'e', name: 'n', desc: 'd' }), ['scripts/tmp-mm-set-window.cjs', 'i', 's', 'e', 'n', 'd']);
  assert.strictEqual(ac.parseNewId('xxx\nNEW_ID=123e4567-e89b-12d3-a456-426614174000\n'), '123e4567-e89b-12d3-a456-426614174000');
  const d = ac.parseDoneFile('RC=0\nERROR=0 WRITE_FAIL=0 GATE_EXC=0\nSTATS=收益统计已写入: 42 票 | 胜率 54.8%\nPT=PT326\n');
  assert.deepStrictEqual([d.rc, d.error, d.writeFail, d.gateExc, d.pt], [0, 0, 0, 0, 'PT326']);
  assert.ok(d.stats.includes('42 票'));
});

check('ab-cycle: parseRunningBacktests 只认真实 node runner（排除 shell 包装/pgrep/自身）', () => {
  const ps = [
    '  101 /bin/zsh -c node scripts/run-backtests-parallel.cjs abc label 60 PT1 v1 id1',
    '  202 node scripts/run-backtests-parallel.cjs abc label 60 PT1 v1 id1',
    '  303 /usr/bin/node /home/ubuntu/richer-js/scripts/run-backtests-parallel.cjs abc label 60 PT1 v1 id1',
    '  404 pgrep -af scripts/run-backtests-parallel.cjs',
    '  505 node plugins/strategy-loop/scripts/ab-cycle.cjs --commit abc',
  ].join('\n');
  const hits = ac.parseRunningBacktests(ps, 999);
  assert.strictEqual(hits.length, 2);
  assert.ok(hits[0].startsWith('202 '));
  assert.ok(hits[1].startsWith('303 '));
});

check('ab-cycle: verifyDoneFiles 缺文件/非零指标检测', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rj-abcycle-'));
  fs.mkdirSync(path.join(dir, 'logs'));
  fs.writeFileSync(path.join(dir, 'logs', 'run-parallel-L1-id1-done.txt'), 'RC=0\nERROR=0 WRITE_FAIL=0 GATE_EXC=0\nSTATS=ok\nPT=PT1\n');
  fs.writeFileSync(path.join(dir, 'logs', 'run-parallel-L1-id2-done.txt'), 'RC=1\nERROR=2 WRITE_FAIL=0 GATE_EXC=0\nSTATS=bad\nPT=PT1\n');
  const r = ac.verifyDoneFiles({ root: dir, label: 'L1', ids: ['id1', 'id2', 'id3'] });
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(r.missing.map((x) => x.id), ['id3']);
  assert.deepStrictEqual(r.bad.map((x) => x.id), ['id2']);
  assert.strictEqual(r.parsed.id1.rc, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

check('ab-cycle CLI --dry-run：零 DB 输出完整 6 窗计划', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rj-abplan-'));
  const bl = {
    windows: {
      w0: ['2026-12-20T14:40:00Z', '2026-12-22T14:40:00Z'], w1: ['2026-12-18T14:40:00Z', '2026-12-20T14:40:00Z'],
      w2: ['2026-12-16T14:40:00Z', '2026-12-18T14:40:00Z'], w3: ['2026-12-14T14:40:00Z', '2026-12-16T14:40:00Z'],
      w4: ['2026-12-12T14:40:00Z', '2026-12-14T14:40:00Z'], wp: ['2026-12-23T00:00:00Z', '2026-12-23T13:30:00Z'],
    },
    expIds: { w0: 'base-w0', w1: 'base-w1', w2: 'base-w2', w3: 'base-w3', w4: 'base-w4', wp: 'base-wp' },
    recentKeys: ['w0', 'wp'],
  };
  const bf = path.join(dir, 'baseline.json'); fs.writeFileSync(bf, JSON.stringify(bl));
  const stdout = execFileSync(process.execPath, [path.join(P, 'ab-cycle.cjs'), '--root', ROOT, '--run-id', 'run-x', '--label', 'l1', '--baseline-json', bf, '--out-dir', path.join(dir, 'out'), '--dry-run'], { encoding: 'utf8' });
  const msg = JSON.parse(stdout);
  assert.strictEqual(msg.ok, true);
  assert.strictEqual(msg.dryRun, true);
  assert.strictEqual(msg.plan.windows.length, 6);
  assert.strictEqual(msg.plan.cloneSteps.length, 6);
  assert.strictEqual(msg.plan.cloneSteps[0].srcId, 'base-w0');
  assert.ok(msg.plan.runnerCommand.includes('scripts/run-backtests-parallel.cjs'));
  const RT_FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js')).FACTOR_PREBUY_VERSION;
  const RT_PT = require(path.join(ROOT, 'src/market-analysis/point-type-router.js')).POINT_TYPE_VERSION;
  assert.ok(msg.plan.runnerCommand.includes(RT_PT));
  assert.deepStrictEqual(msg.plan.runnerEnv, { EXPECT_FP: RT_FP, MAX_CONCURRENT: '2', FROZEN_MODE: 'auto' });
  assert.strictEqual(msg.plan.runnerCommand[msg.plan.runnerCommand.length - 6], '<new-w0>');
  // finalize-only dry-run 用既有映射
  const ef = path.join(dir, 'exp.json');
  fs.writeFileSync(ef, JSON.stringify({ ids: { w0: 'e0', w1: 'e1', w2: 'e2', w3: 'e3', w4: 'e4', wp: 'e5' } }));
  const stdout2 = execFileSync(process.execPath, [path.join(P, 'ab-cycle.cjs'), '--root', ROOT, '--run-id', 'run-x', '--label', 'l1', '--baseline-json', bf, '--out-dir', path.join(dir, 'out'), '--finalize-only', '--experiments', ef, '--dry-run'], { encoding: 'utf8' });
  const msg2 = JSON.parse(stdout2);
  assert.strictEqual(msg2.plan.mode, 'finalize-only');
  assert.strictEqual(msg2.plan.runnerCommand[msg2.plan.runnerCommand.length - 6], 'e0');
  assert.strictEqual(msg2.plan.runnerCommand[msg2.plan.runnerCommand.length - 1], 'e5');
  fs.rmSync(dir, { recursive: true, force: true });
});

console.log(`\n_test_strategy_loop_ab_cycle: ${failed ? `${failed} FAILED` : 'all passed'}`);
process.exit(failed ? 1 : 0);
