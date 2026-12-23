#!/usr/bin/env node
'use strict';
// 零 DB 零网络单测：gate-review 正式工具（全量覆盖矩阵 + 金狗单/双门）+ gate-injury-scan 现行 audit 兼容
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const P = path.join(ROOT, 'plugins', 'strategy-loop', 'scripts');
const gr = require(path.join(P, 'gate-review.cjs'));
const gi = require(path.join(P, 'gate-injury-scan.cjs'));

let failed = 0;
function check(name, fn) {
  try { fn(); console.log(`ok - ${name}`); }
  catch (e) { failed++; console.error(`FAIL - ${name}: ${e.stack || e.message}`); }
}

check('gate-review: 规范化现行 audit 形态与旧 blockedGates 形态', () => {
  const n1 = gr.normalizeRecord({ id: 's1', a: '0xAAA', type: 't1', blocked: ['arm_a', 'arm_b'], prim: { code: 'factor_gate_arm_a' }, oc: { ret300: 5 }, __wk: 'w0' });
  assert.deepStrictEqual(n1.blocked, ['arm_a', 'arm_b']);
  assert.strictEqual(n1.pointType, 't1');
  assert.strictEqual(n1.token, '0xaaa');
  assert.strictEqual(n1.window, 'w0');
  assert.strictEqual(n1.primaryArm, 'arm_a');
  const n2 = gr.normalizeRecord({ id: 's2', token: '0xBBB', pointType: 't1', blockedGates: [{ id: 'arm_c' }], w: 'w1' });
  assert.deepStrictEqual(n2.blocked, ['arm_c']);
  assert.strictEqual(n2.window, 'w1');
});

check('gate-review: 全量覆盖矩阵含零拦截臂 + 金狗 sole/multi/exact pair + 原形渲染', () => {
  const armsByType = {
    type_a: { active: true, arms: ['arm_a', 'arm_b', 'arm_zero'] },
    type_b: { active: true, arms: ['arm_c'] },
  };
  const goldenByWin = {
    w0: new Map([
      ['0xg1', { symbol: 'G1', max_change_percent: 623, bucket: 'B' }],
      ['0xg2', { symbol: 'G2', max_change_percent: 977, bucket: 'B' }],
    ]),
  };
  const records = [
    { id: 's1', a: '0xg1', sym: 'G1', type: 'type_a', exec: false, blocked: ['arm_a'], prim: { code: 'factor_gate_arm_a' }, oc: { ret300: 20, ret600: 30, max600: 150 }, __wk: 'w0' },
    { id: 's2', a: '0xg2', sym: 'G2', type: 'type_a', exec: false, blocked: ['arm_a', 'arm_b'], prim: { code: 'factor_gate_arm_a' }, oc: { ret300: 50, ret600: 80, max600: 200 }, __wk: 'w0' },
    { id: 's3', a: '0xother2', sym: 'O2', type: 'type_b', exec: false, blocked: ['arm_c'], oc: { ret300: -5, max600: 10 }, __wk: 'w0' },
    { id: 's4', a: '0xother', sym: 'O', type: 'type_a', exec: true, blocked: [], oc: { ret300: 10 }, pnl: 0.2, roiPct: 100, __wk: 'w0' },
  ];
  const res = gr.analyzeGateReview(records, {
    armsByType, activeTypes: ['type_a', 'type_b'], goldenByWin,
    armMeta: (code) => ({ label: `L-${code}`, line: `line-${code}` }),
    inputs: { auditFiles: ['audit-w0.jsonl.gz'] },
  });
  assert.strictEqual(res.activeArmsTotal, 4);
  assert.strictEqual(res.coveredRows, 4);
  assert.strictEqual(res.totals.records, 4);
  assert.strictEqual(res.totals.blocked, 3);
  assert.strictEqual(res.totals.executed, 1);
  assert.strictEqual(res.byTypeArm.type_a.length, 3);
  const zero = res.byTypeArm.type_a.find((x) => x.arm === 'arm_zero');
  assert.ok(zero && zero.blocked === 0 && zero.reviewHint === 'no_block_seen_reask_would_readd');
  const a = res.byTypeArm.type_a.find((x) => x.arm === 'arm_a');
  assert.strictEqual(a.blocked, 2);
  assert.strictEqual(a.sole, 1);
  assert.strictEqual(a.multi, 1);
  assert.strictEqual(a.primary, 2);
  assert.strictEqual(a.golden.total, 2);
  assert.strictEqual(a.golden.sole, 1);
  assert.strictEqual(a.golden.multi, 1);
  assert.strictEqual(res.golden.soleBlocks.length, 1);
  assert.strictEqual(res.golden.soleBlocks[0].token, '0xg1');
  assert.deepStrictEqual(res.golden.soleBlocks[0].soleBlockArms, { arm_a: 1 });
  assert.strictEqual(res.golden.multiBlocks.length, 1);
  assert.strictEqual(res.golden.multiBlocks[0].token, '0xg2');
  assert.deepStrictEqual(res.golden.multiBlocks[0].pairCounts, { 'arm_a|arm_b': 1 });
  assert.deepStrictEqual(res.golden.multiBlocks[0].unionArms, ['arm_a', 'arm_b']);
  const md = gr.renderGateReviewMd(res);
  assert.ok(md.includes('金狗单门阻挡') && md.includes('金狗多门/双门阻挡'));
  assert.ok(md.includes('arm_zero') && md.includes('no_block_seen_reask_would_readd'));
  assert.ok(md.includes('arm_a|arm_b'));
});

check('gate-review CLI: 生成 json/md（当前真实注册表覆盖矩阵）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rj-gr-'));
  const auditDir = path.join(dir, 'audit');
  fs.mkdirSync(auditDir, { recursive: true });
  const recs = [
    { id: 's1', a: '0xgold', sym: 'GOLD', type: 'high_momentum_cool_turnover', exec: false, blocked: ['hmct_sybil_cluster_thin'], prim: { code: 'factor_gate_hmct_sybil_cluster_thin' }, oc: { ret300: 12, max600: 130 }, __wk: 'w0' },
    { id: 's2', a: '0xother', sym: 'O', type: 'high_momentum_cool_turnover', exec: false, blocked: [], oc: { ret300: 1 }, __wk: 'w0' },
  ];
  fs.writeFileSync(path.join(auditDir, 'audit-w0.jsonl.gz'), zlib.gzipSync(recs.map((r) => JSON.stringify(r)).join('\n') + '\n'));
  const gdir = path.join(dir, 'golden-dog-w0'); fs.mkdirSync(gdir, { recursive: true });
  fs.writeFileSync(path.join(gdir, 'golden-dogs.json'), JSON.stringify([{ address: '0xgold', symbol: 'GOLD', max_change_percent: 700, bucket: 'B' }]));
  const out = path.join(dir, 'out.json');
  const stdout = execFileSync(process.execPath, [path.join(P, 'gate-review.cjs'), '--root', ROOT, '--audit-dir', auditDir, '--golden-dir', dir, '--keys', 'w0', '--out', out], { encoding: 'utf8' });
  const msg = JSON.parse(stdout);
  assert.strictEqual(msg.ok, true);
  assert.ok(msg.coveredRows === msg.activeArmsTotal && msg.activeArmsTotal > 0);
  const res = JSON.parse(fs.readFileSync(out, 'utf8'));
  const row = res.byTypeArm.high_momentum_cool_turnover.find((x) => x.arm === 'hmct_sybil_cluster_thin');
  assert.ok(row && row.golden.sole === 1 && row.reviewHint === 'golden_sole_block_must_review');
  assert.ok(row.type && row.type === 'high_momentum_cool_turnover');
  assert.ok(fs.readFileSync(out.replace(/\.json$/, '.md'), 'utf8').includes('GOLD'));
  fs.rmSync(dir, { recursive: true, force: true });
});

check('gate-injury-scan: 兼容现行 audit.cjs blocked[] + __wk 窗键', () => {
  const n = gi.normalizeAuditRecord({ id: 's1', a: '0xabc', type: 'high_hold_retail', blocked: ['arm_a'], prim: { code: 'factor_gate_arm_a', gate: 'fp' }, gp: false, oc: { ret300: 10 }, __wk: 'w0' });
  assert.strictEqual(n.blockedCount, 1);
  assert.strictEqual(n.blockedGates[0].arm, 'arm_a');
  assert.strictEqual(n.window, 'w0');
  assert.strictEqual(n.primaryArm, 'arm_a');
  const res = gi.scanGateInjury([{ id: 's1', a: '0xabc', type: 'high_hold_retail', blocked: ['arm_a'], gp: false, prim: { code: 'factor_gate_arm_a' }, oc: { ret300: 10 }, __wk: 'w0' }], {});
  assert.strictEqual(res.totals.blockedRecords, 1);
  assert.strictEqual(res.byTypeArm.high_hold_retail[0].arm, 'arm_a');
  assert.deepStrictEqual(res.byTypeArm.high_hold_retail[0].windows, { w0: 1 });
  assert.strictEqual(gi.windowKeyFromFile('/x/audit-w0.jsonl.gz'), 'w0');
});

console.log(`\n_test_strategy_loop_gate_review: ${failed ? `${failed} FAILED` : 'all passed'}`);
process.exit(failed ? 1 : 0);
