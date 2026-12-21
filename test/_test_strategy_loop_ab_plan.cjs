#!/usr/bin/env node
'use strict';
// 零 DB 零网络单测：strategy-loop 每轮 A/B 回测方案规划器 ab-plan.cjs（v0.2.16）
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const P = path.join(ROOT, 'plugins', 'strategy-loop', 'scripts');
const planner = require(path.join(P, 'ab-plan.cjs'));

let failed = 0;
function check(name, fn) {
  try { fn(); console.log(`ok - ${name}`); }
  catch (e) { failed++; console.error(`FAIL - ${name}: ${e.stack || e.message}`); }
}
function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2));
}
function tmpRun(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), `rj-abplan-${prefix}-`)); }

const sampleProposals = () => [
  { id: 'P-7', source: 'factor_filter', type: 'gate_arm', targetType: 'mm_early_confirm', title: 'early 6 OR', mechanism: '机制', status: 'user_approved' },
  { id: 'P-8', source: 'factor_filter', type: 'gate_arm', targetType: 'market_maker_late_pit', title: 'late rebound', mechanism: '机制', status: 'user_approved' },
  { id: 'P-10', source: 'factor_filter', type: 'gate_arm', targetType: 'high_hold_retail', title: 'HHR whale', mechanism: '机制', status: 'user_approved' },
  { id: 'P-11', source: 'sell_side', type: 'sell_leg_config', targetType: 'high_hold_retail', title: 'HHR -12% stop', mechanism: '机制', status: 'user_approved' },
  { id: 'G-P-4', source: 'golden_dog_miss', type: 'criterion_change', targetType: 'high_hold_retail', title: 'peak_dry 8->5', mechanism: '机制', status: 'user_approved' },
];

check('ab-plan: 跨互斥 pointType 的同改法门臂合并；同类型/不同改法独立；共享对照 20 条', () => {
  const plan = planner.buildAbPlan(sampleProposals(), { runId: 'r-test', windows: 5, baseCommit: 'abc1234' });
  assert.strictEqual(plan.totals.proposals, 5);
  assert.strictEqual(plan.totals.treatmentGroups, 3);
  assert.strictEqual(plan.totals.controlExperiments, 5);
  assert.strictEqual(plan.totals.treatmentExperiments, 15);
  assert.strictEqual(plan.totals.totalExperiments, 20);
  assert.strictEqual(plan.totals.perProposalBaselineExperiments, 30);
  assert.strictEqual(plan.totals.savedExperiments, 10);
  const combo = plan.groups.find((g) => g.kind === 'combo');
  assert.ok(combo, '存在组合臂');
  assert.deepStrictEqual(combo.proposalIds.slice().sort(), ['P-10', 'P-7', 'P-8']);
  assert.deepStrictEqual(combo.targetTypes.slice().sort(), ['high_hold_retail', 'market_maker_late_pit', 'mm_early_confirm']);
  assert.strictEqual(combo.attribution.mode, 'perPointType');
  assert.strictEqual(combo.attribution.checkUnaffectedTypesMatchControl, true);
  const singles = plan.groups.filter((g) => g.kind === 'single').map((g) => g.proposalIds[0]).sort();
  assert.deepStrictEqual(singles, ['G-P-4', 'P-11']);
  // 无任何组含重复 targetType
  for (const g of plan.groups) {
    const t = g.proposals.map((p) => p.targetType).filter(Boolean);
    assert.strictEqual(new Set(t).size, t.length, `组 ${g.groupId} 不得同类型`);
  }
  // 批次：control + 3 处理 = 4 批
  assert.strictEqual(plan.batches.length, 4);
  assert.strictEqual(plan.batches[0].purpose, 'control');
  assert.strictEqual(plan.batches.reduce((s, b) => s + b.experiments, 0), 20);
  // 文档包含必要信息
  const md = planner.renderPlanMd(plan);
  assert.ok(md.includes('总实验数：**20**'));
  assert.ok(md.includes('perPointType'));
  assert.ok(md.includes('同一 pointType'));
});

check('ab-plan: 同 pointType 两门臂绝不合并；缺失 targetType 强制独立', () => {
  const props = [
    { id: 'A', type: 'gate_arm', targetType: 'high_hold_retail', status: 'user_approved' },
    { id: 'B', type: 'gate_arm', targetType: 'high_hold_retail', status: 'user_approved' },
    { id: 'C', type: 'gate_arm', targetType: null, status: 'user_approved' },
    { id: 'D', type: 'gate_arm', targetType: 'mm_early_confirm', status: 'user_approved' },
  ];
  const plan = planner.buildAbPlan(props, { windows: 5 });
  const combo = plan.groups.find((g) => g.kind === 'combo');
  assert.ok(combo);
  // C 不可合并；A/B 同类型互斥；D 可与 A 或 B 之一合并
  assert.strictEqual(combo.proposalIds.length, 2);
  assert.ok(!combo.proposalIds.includes('C'), 'targetType 缺失不合并');
  for (const g of plan.groups) {
    const types = g.proposals.map((p) => p.targetType).filter(Boolean);
    assert.strictEqual(new Set(types).size, types.length);
  }
  const groupsWithA = plan.groups.filter((g) => g.proposalIds.includes('A')).length;
  const groupsWithB = plan.groups.filter((g) => g.proposalIds.includes('B')).length;
  assert.strictEqual(groupsWithA, 1);
  assert.strictEqual(groupsWithB, 1);
  assert.notStrictEqual(plan.groups.find((g) => g.proposalIds.includes('A')).groupId, plan.groups.find((g) => g.proposalIds.includes('B')).groupId);
});

check('ab-plan: 复用基线对照（总 15 条）/ merge-mixed 选项 / 空提案', () => {
  const plan = planner.buildAbPlan(sampleProposals(), { windows: 5, reuseBaseline: true, baselineIds: ['w0', 'w1', 'w2', 'w3', 'w4'] });
  assert.strictEqual(plan.control.reuseBaseline, true);
  assert.strictEqual(plan.control.experiments, 0);
  assert.strictEqual(plan.totals.controlExperiments, 0);
  assert.strictEqual(plan.totals.totalExperiments, 15);
  assert.strictEqual(plan.batches.length, 3);
  const mixed = planner.buildAbPlan(sampleProposals(), { windows: 5, mergeMixedChangeTypes: true });
  // 仍不能合并同类型（HHR 3 个提案至少 3 组）
  assert.strictEqual(mixed.totals.treatmentGroups, 3);
  for (const g of mixed.groups) {
    const types = g.proposals.map((p) => p.targetType).filter(Boolean);
    assert.strictEqual(new Set(types).size, types.length);
  }
  const empty = planner.buildAbPlan([], { windows: 5 });
  assert.strictEqual(empty.totals.proposals, 0);
  assert.strictEqual(empty.totals.totalExperiments, 5); // 只有对照
});

check('ab-plan: loadRunProposals 排除 backlog/terminal，CLI 写 ab/plan.json/md', () => {
  const runDir = tmpRun('cli');
  writeJson(path.join(runDir, 'plan.json'), { anchor: '2026-12-20T01:30:00Z', windows: [{ key: 'w0' }, { key: 'w1' }, { key: 'w2' }, { key: 'w3' }, { key: 'w4' }] });
  writeJson(path.join(runDir, 'state.json'), { runId: 'run-cli' });
  writeJson(path.join(runDir, 'team', 'loop.json'), { backlog: [{ proposalId: 'P-9' }] });
  for (const p of sampleProposals()) writeJson(path.join(runDir, 'proposals', `${p.id}.json`), p);
  writeJson(path.join(runDir, 'proposals', 'P-9.json'), { id: 'P-9', type: 'gate_arm', targetType: 'market_maker_late_pit', status: 'skeptic_passed' });
  writeJson(path.join(runDir, 'proposals', 'P-old.json'), { id: 'P-old', type: 'gate_arm', targetType: 'high_hold_retail', status: 'landed' });
  const loaded = planner.loadRunProposals(runDir);
  assert.deepStrictEqual(loaded.proposals.map((p) => p.id).sort(), ['G-P-4', 'P-10', 'P-11', 'P-7', 'P-8']);
  assert.ok(loaded.excluded.some((x) => x.id === 'P-9' && x.reason === 'backlog'));
  assert.ok(loaded.excluded.some((x) => x.id === 'P-old' && /terminal/.test(x.reason)));
  const script = path.join(P, 'ab-plan.cjs');
  const out = JSON.parse(execFileSync(process.execPath, [script, 'plan', '--run-dir', runDir, '--base-commit', 'deadbeef'], { encoding: 'utf8' }));
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.totals.totalExperiments, 20);
  assert.ok(fs.existsSync(path.join(runDir, 'ab', 'plan.json')));
  assert.ok(fs.existsSync(path.join(runDir, 'ab', 'plan.md')));
  const plan = JSON.parse(fs.readFileSync(path.join(runDir, 'ab', 'plan.json'), 'utf8'));
  assert.strictEqual(plan.runId, 'run-cli');
  assert.strictEqual(plan.windows.keys.length, 5);
  fs.rmSync(runDir, { recursive: true, force: true });
});

check('docs/config: ab-plan 接线（Lead 规划能力/配置/版本 0.2.16）', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugins/strategy-loop/config.default.json'), 'utf8'));
  assert.ok(cfg.team.abPlanning && cfg.team.abPlanning.enabled === true);
  assert.ok(cfg.team.abPlanning.script.includes('ab-plan.cjs'));
  assert.strictEqual(cfg.team.abPlanning.mergeAcrossDisjointTargetTypes, true);
  assert.strictEqual(cfg.team.abPlanning.mergeOnlySameChangeType, true);
  assert.strictEqual(cfg.team.abPlanning.sameTargetTypeNeverMerge, true);
  assert.strictEqual(cfg.team.abPlanning.sharedControl, true);
  assert.strictEqual(cfg.team.abPlanning.requirePerPointTypeAttribution, true);
  assert.strictEqual(cfg.team.lead.plansBacktestDesign, true);
  const pj = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugins/strategy-loop/.claude-plugin/plugin.json'), 'utf8'));
  assert.strictEqual(pj.version, '0.2.19');
  for (const rel of ['plugins/strategy-loop/agents/loop-lead.md', 'docs/agent-playbooks/loop-lead.md',
    'plugins/strategy-loop/agents/loop-ab-executor.md', 'docs/agent-playbooks/loop-ab-executor.md',
    'plugins/strategy-loop/skills/daily/SKILL.md', 'plugins/strategy-loop/skills/daily/references/agent-contracts.md',
    'plugins/strategy-loop/skills/daily/references/runbook.md', 'plugins/strategy-loop/README.md']) {
    const t = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(t.includes('ab-plan'), `${rel} 提及 ab-plan`);
  }
});

if (failed) { console.error(`\n${failed} FAILED`); process.exit(1); }
console.log('\nALL PASS');
