#!/usr/bin/env node
'use strict';
// 零 DB 零网络单测：Track A2 gate-injury-scan.cjs（误伤/放宽/拆门审计）与双轨配置/文档接线
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const P = path.join(ROOT, 'plugins', 'strategy-loop', 'scripts');
const gi = require(path.join(P, 'gate-injury-scan.cjs'));

let failed = 0;
function check(name, fn) {
  try { fn(); console.log(`ok - ${name}`); }
  catch (e) { failed++; console.error(`FAIL - ${name}: ${e.stack || e.message}`); }
}
function rec(over = {}) {
  return {
    id: over.id || 's1', a: over.a || '0xabc', sym: over.sym || 'SYM', w: over.w || 'w0',
    type: over.type || 'high_hold_retail', leg: 'buy_2_27', exec: over.exec === true,
    prim: over.prim || { code: 'factor_gate_arm_a', gate: 'fp' },
    blockedGates: over.blockedGates || [{ id: 'arm_a', label: 'A臂', category: 'entry' }],
    oc: Object.assign({ entry: 1, ret30: 1, ret60: 1, ret120: 1, ret300: 10, ret600: 20, max600: 30, min600: -5 }, over.oc || {}),
    ...over.extra,
  };
}

check('gate-injury-scan: 按 pointType×门臂聚合、sole/multi、逐窗、反事实收益、高误伤样例', () => {
  const records = [
    rec({ id: 's1', w: 'w0', a: '0xt1', oc: { ret300: 20, max600: 150, min600: -10 }, blockedGates: [{ id: 'arm_a', label: 'A', category: 'entry' }] }),
    rec({ id: 's2', w: 'w1', a: '0xt2', oc: { ret300: -15, max600: 10, min600: -20 }, blockedGates: [{ id: 'arm_a', label: 'A', category: 'entry' }] }),
    rec({ id: 's3', w: 'w0', a: '0xt3', type: 'mm_early_confirm', oc: { ret300: 5, max600: 120 }, blockedGates: [{ id: 'arm_a' }, { id: 'arm_b', label: 'B', category: 'anti_cheat' }] }),
    rec({ id: 's4', w: 'w2', a: '0xt4', type: 'mm_early_confirm', blockedGates: [{ id: 'arm_b', label: 'B', category: 'anti_cheat' }], oc: { ret300: -5, max600: 5 } }),
    rec({ id: 's5', w: 'w0', a: '0xt5', exec: true, blockedGates: [], oc: { ret300: 30, max600: 80 } }),
  ];
  const res = gi.scanGateInjury(records, { maxExamples: 10 });
  assert.strictEqual(res.schemaVersion, 1);
  assert.strictEqual(res.totals.records, 5);
  assert.strictEqual(res.totals.blockedRecords, 4);
  assert.strictEqual(res.totals.executedRecords, 1);
  assert.strictEqual(res.totals.armCount, 2);
  const hhr = res.byTypeArm.high_hold_retail;
  const a = hhr.find((x) => x.arm === 'arm_a');
  assert.ok(a);
  assert.strictEqual(a.blockedSignals, 2);
  assert.strictEqual(a.soleSignals, 2);
  assert.strictEqual(a.multiSignals, 0);
  assert.strictEqual(a.uniqueTokens, 2);
  assert.deepStrictEqual(a.windows, { w0: 1, w1: 1 });
  assert.strictEqual(a.ret300.meanPct, 2.5);
  assert.strictEqual(a.ret300.winRatePct, 50);
  assert.strictEqual(a.max600.bigWinGte100Count, 1);
  assert.ok(a.examples.length === 1 && a.examples[0].symbol === 'SYM');
  const early = res.byTypeArm.mm_early_confirm;
  const a2 = early.find((x) => x.arm === 'arm_a');
  assert.strictEqual(a2.blockedSignals, 1);
  assert.strictEqual(a2.soleSignals, 0);
  assert.strictEqual(a2.multiSignals, 1);
  const b = early.find((x) => x.arm === 'arm_b');
  assert.strictEqual(b.blockedSignals, 2);
  assert.strictEqual(b.soleSignals, 1);
  assert.strictEqual(b.multiSignals, 1);
  assert.strictEqual(res.byArm.find((x) => x.arm === 'arm_a').blockedSignals, 3);
  // highInjurySignals: s1(ret300 20) s3(ret300 5) -> 2; s5 executed not blocked
  assert.strictEqual(res.highInjurySignals.length, 2);
  const md = gi.renderInjuryMd(res);
  assert.ok(md.includes('high_hold_retail'));
  assert.ok(md.includes('误伤嫌疑分'));
  assert.ok(md.includes('全局五窗 A/B'));
});

check('gate-injury-scan: pointType 过滤 / minRet / CLI 读写 gz jsonl', () => {
  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rj-ginj-'));
  const auditDir = path.join(runDir, 'audit');
  fs.mkdirSync(auditDir, { recursive: true });
  const records = [
    rec({ id: 's1', type: 'high_hold_retail', oc: { ret300: 25, max600: 200 } }),
    rec({ id: 's2', type: 'high_hold_retail', oc: { ret300: 2, max600: 20 } }),
    rec({ id: 's3', type: 'mm_early_confirm', oc: { ret300: 9, max600: 30 }, blockedGates: [{ id: 'arm_a' }, { id: 'arm_b' }] }),
  ];
  const gz = path.join(auditDir, 'audit-test-w0.jsonl.gz');
  fs.writeFileSync(gz, zlib.gzipSync(records.map((r) => JSON.stringify(r)).join('\n') + '\n'));
  const filtered = gi.scanGateInjury(records, { pointType: 'high_hold_retail' });
  assert.deepStrictEqual(Object.keys(filtered.byType), ['high_hold_retail']);
  assert.strictEqual(filtered.totals.records, 2);
  const minRet = gi.scanGateInjury(records, { minRet: 20 });
  assert.strictEqual(minRet.highInjurySignals.length, 1);
  assert.strictEqual(minRet.highInjurySignals[0].signalId, 's1');
  const script = path.join(P, 'gate-injury-scan.cjs');
  const out = JSON.parse(execFileSync(process.execPath, [script, '--audit-dir', auditDir, '--out', path.join(runDir, 'out.json'), '--max-examples', '5'], { encoding: 'utf8' }));
  assert.strictEqual(out.ok, true);
  assert.ok(fs.existsSync(path.join(runDir, 'out.json')));
  assert.ok(fs.existsSync(path.join(runDir, 'out.md')));
  const parsed = JSON.parse(fs.readFileSync(path.join(runDir, 'out.json'), 'utf8'));
  assert.strictEqual(parsed.totals.records, 3);
  fs.rmSync(runDir, { recursive: true, force: true });
});

check('双轨配置/文档：Track A（收紧+误伤放宽）/ Track B（金狗召回）/ 新 agent / v0.2.16 接线', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugins/strategy-loop/config.default.json'), 'utf8'));
  assert.ok(cfg.team.tracks && cfg.team.tracks.enabled === true);
  assert.strictEqual(cfg.team.tracks.mode, 'parallel_two_tracks');
  const A = cfg.team.tracks.existingPointType;
  assert.ok(A && A.enabled === true);
  const subIds = A.subflows.map((s) => s.id).sort();
  assert.deepStrictEqual(subIds, ['injury_relax', 'tighten']);
  const inj = A.subflows.find((s) => s.id === 'injury_relax');
  assert.strictEqual(inj.ownerAgent, 'loop-pointtype-injury-analyst');
  assert.ok(inj.script.includes('gate-injury-scan.cjs'));
  const B = cfg.team.tracks.goldenDogRecall;
  assert.ok(B && B.enabled === true && B.requiresGlobalValidation === true);
  assert.ok(B.purpose.includes('new_point_type'));
  assert.ok(B.proposalCategories.includes('existing_gate_remove_or_relax'));
  assert.ok(cfg.team.coreAgents.includes('loop-pointtype-injury-analyst'));
  const pj = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugins/strategy-loop/.claude-plugin/plugin.json'), 'utf8'));
  assert.strictEqual(pj.version, '0.2.22');
  for (const rel of [
    'plugins/strategy-loop/agents/loop-pointtype-injury-analyst.md',
    'docs/agent-playbooks/loop-pointtype-injury-analyst.md',
    'docs/agent-playbooks/flow-pointtype-improvement.md',
    'docs/agent-playbooks/flow-golden-dog-recall.md',
  ]) assert.ok(fs.existsSync(path.join(ROOT, rel)), `exists ${rel}`);
  const skill = fs.readFileSync(path.join(ROOT, 'plugins/strategy-loop/skills/daily/SKILL.md'), 'utf8');
  for (const kw of ['0.1d', 'Track A', 'Track B', 'loop-pointtype-injury-analyst', 'gate-injury-scan.cjs', 'flow-golden-dog-recall.md', 'flow-pointtype-improvement.md']) assert.ok(skill.includes(kw), `SKILL 含 ${kw}`);
  const contracts = fs.readFileSync(path.join(ROOT, 'plugins/strategy-loop/skills/daily/references/agent-contracts.md'), 'utf8');
  for (const kw of ['loop-pointtype-injury-analyst', 'gate-injury-scan.cjs', 'existing_pointtype_injury_relax', 'golden_dog_recall', 'new_point_type', 'existing_gate_remove_or_relax']) assert.ok(contracts.includes(kw), `contracts 含 ${kw}`);
  const schema = fs.readFileSync(path.join(ROOT, 'plugins/strategy-loop/skills/daily/references/proposal-schema.md'), 'utf8');
  for (const kw of ['track', 'subflow', 'direction', 'remove_gate']) assert.ok(schema.includes(kw), `schema 含 ${kw}`);
  const lead = fs.readFileSync(path.join(ROOT, 'plugins/strategy-loop/agents/loop-lead.md'), 'utf8');
  for (const kw of ['Track A', 'Track B', 'loop-pointtype-injury-analyst', 'ab-plan']) assert.ok(lead.includes(kw), `lead 含 ${kw}`);
  const gd = fs.readFileSync(path.join(ROOT, 'plugins/strategy-loop/agents/loop-golden-dog-analyst.md'), 'utf8');
  for (const kw of ['Track B', 'golden-dog-recall-proposals.json', 'existing_gate_remove_or_relax', '全局五窗 A/B']) assert.ok(gd.includes(kw), `golden-dog 含 ${kw}`);
});

check('近窗误伤/放宽原则：误伤分析同样侧重近窗与交易量，接受近窗量增远窗略折损（v0.2.22）', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugins/strategy-loop/config.default.json'), 'utf8'));
  const inj = cfg.team.tracks.existingPointType.subflows.find((s) => s.id === 'injury_relax');
  assert.ok(inj.nearWindowPriority && inj.nearWindowPriority.includes('近窗'));
  assert.strictEqual(inj.acceptNearVolumeIncreaseFarSlightDrop, true);
  assert.ok(Array.isArray(inj.focusMetrics) && inj.focusMetrics.includes('recentExpectedTrades') && inj.focusMetrics.includes('recentRoiPct'));
  assert.ok(inj.tradeCountRule.includes('近窗交易量更大、远窗略折损') && inj.tradeCountRule.includes('recent_trade_count_collapse'));
  assert.ok(cfg.team.lead.goals.kpi.injuryRelaxPolicy.includes('近窗交易次数'));
  const method = fs.readFileSync(path.join(ROOT, 'docs/链上量化交易方法论.md'), 'utf8');
  for (const kw of ['误伤/放宽分析的近窗原则', '近窗交易次数/释放交易量', '近窗交易量更大、远窗略折损', 'recent_trade_count_collapse']) {
    assert.ok(method.includes(kw), `方法论含 ${kw}`);
  }
  for (const rel of [
    'docs/agent-playbooks/loop-pointtype-injury-analyst.md',
    'plugins/strategy-loop/agents/loop-pointtype-injury-analyst.md',
    'docs/agent-playbooks/loop-onchain-skeptic.md',
    'plugins/strategy-loop/agents/loop-onchain-skeptic.md',
    'docs/agent-playbooks/flow-pointtype-improvement.md',
    'plugins/strategy-loop/skills/daily/SKILL.md',
  ]) {
    const t = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const kw of ['近窗交易', '近窗交易量更大、远窗略折损', 'recent_trade_count_collapse']) {
      assert.ok(t.includes(kw), `${rel} 含 ${kw}`);
    }
  }
});

if (failed) { console.error(`\n${failed} FAILED`); process.exit(1); }
console.log('\nALL PASS');
