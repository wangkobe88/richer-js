#!/usr/bin/env node
'use strict';
// 零 DB 零网络单测：门控简单原则（v0.2.16）— proposal-store.assessGateSimplicity + 配置/文档
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const P = path.join(ROOT, 'plugins', 'strategy-loop', 'scripts');
const store = require(path.join(P, 'proposal-store.cjs'));

let failed = 0;
function check(name, fn) { try { fn(); console.log(`ok - ${name}`); } catch (e) { failed++; console.error(`FAIL - ${name}: ${e.stack || e.message}`); } }
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugins/strategy-loop/config.default.json'), 'utf8'));

check('assessGateSimplicity: 原子单条件 / 证据门 2 条件 / 多 OR 复合违规 / legacy', () => {
  const atomic = { id: 'A', change: { armName: 'arm_atomic', condition: 'someFactor >= 1.23' } };
  let r = store.assessGateSimplicity(atomic, cfg);
  assert.strictEqual(r.ok, true); assert.strictEqual(r.severity, 'ok'); assert.strictEqual(r.conditionCount, 1); assert.strictEqual(r.orCount, 1);

  const evidence = { id: 'B', change: { armName: 'arm_gap', condition: 'legPostGapBuyBnb <= 0.594 AND legMaxGapSec > 0' } };
  r = store.assessGateSimplicity(evidence, cfg);
  assert.strictEqual(r.ok, true); assert.strictEqual(r.severity, 'warn'); assert.strictEqual(r.conditionCount, 2);
  assert.ok(r.warnings.includes('two_condition_and_verify_same_mechanism_or_evidence_gate'));

  const threeAnd = { id: 'C', change: { armName: 'arm3', condition: 'a > 1 AND b > 2 AND c > 3' } };
  r = store.assessGateSimplicity(threeAnd, cfg);
  assert.strictEqual(r.ok, false); assert.ok(r.violations.some((x) => /too_many_conditions/.test(x)));

  // legacy 复合臂豁免（现行配置 legacyCompositeArms 已清空；用自定义 cfg 验证 legacy 机制）
  const legacyCfg = JSON.parse(JSON.stringify(cfg));
  legacyCfg.team.gateSimplicity.legacyCompositeArms = ['mm_early_bad_entry_quality'];
  const composite = { id: 'P-20261220-7', change: { armName: 'mm_early_bad_entry_quality', condition: 'launchFirstWaveWallets >= 14 OR firstBlockRiseFromLaunchPct >= 71.84 OR earlyReturn <= 32.45 OR launchMinVsFloorPct >= 59.83 OR blkNetBuyRatioPct <= 15.56 OR holdersExDust >= 24' } };
  r = store.assessGateSimplicity(composite, legacyCfg);
  assert.strictEqual(r.ok, false); assert.strictEqual(r.severity, 'legacy_composite'); assert.strictEqual(r.legacyComposite, true);
  assert.strictEqual(r.orCount, 6); assert.strictEqual(r.conditionCount, 6);
  // 现行配置下原 P-7 臂已不存在 legacy 豁免（且默认 legacy 名单为空）
  r = store.assessGateSimplicity(composite, cfg);
  assert.strictEqual(r.ok, false); assert.strictEqual(r.severity, 'violation');
  assert.strictEqual(r.legacyComposite, false);
  // 同形但不属于 legacy 名单 → violation
  const compositeNew = { id: 'P-new', change: { armName: 'new_big_or', condition: 'a > 1 OR b > 2 OR c > 3' } };
  r = store.assessGateSimplicity(compositeNew, cfg);
  assert.strictEqual(r.ok, false); assert.strictEqual(r.severity, 'violation');
  assert.ok(r.violations.some((x) => /multi_or_composite/.test(x)));
  // 括号内 OR 折叠为一个子句（不按顶层 OR 复合误判）
  const nested = { id: 'D', change: { armName: 'arm_nested', condition: 'a <= 0.5 AND (b > 1 OR c > 2)' } };
  r = store.assessGateSimplicity(nested, cfg);
  assert.strictEqual(r.orCount, 1);
  assert.strictEqual(r.conditionCount, 2);
  assert.strictEqual(r.ok, true);
  // 无 condition 不适用
  r = store.assessGateSimplicity({ id: 'E', change: { armName: 'sell', condition: null } }, cfg);
  assert.strictEqual(r.ok, true); assert.strictEqual(r.severity, 'not_applicable');
});

check('配置/文档：gateSimplicity + skeptic/Lead/分析 playbook 接线 + 版本 0.2.21', () => {
  const gs = cfg.team.gateSimplicity;
  assert.ok(gs && gs.enabled === true);
  assert.strictEqual(gs.maxConditionsPerArm, 2);
  assert.strictEqual(gs.maxIndependentClauses, 1);
  assert.strictEqual(gs.allowOrComposite, false);
  assert.ok(Array.isArray(gs.legacyCompositeArms) && gs.legacyCompositeArms.length === 0, 'P-7 已拆分，legacyCompositeArms 清空');
  const pj = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugins/strategy-loop/.claude-plugin/plugin.json'), 'utf8'));
  assert.strictEqual(pj.version, '0.2.23');
  const files = [
    'plugins/strategy-loop/agents/loop-onchain-skeptic.md',
    'docs/agent-playbooks/loop-onchain-skeptic.md',
    'plugins/strategy-loop/agents/loop-pointtype-analyst.md',
    'docs/agent-playbooks/loop-pointtype-analyst.md',
    'plugins/strategy-loop/agents/loop-pointtype-injury-analyst.md',
    'docs/agent-playbooks/loop-pointtype-injury-analyst.md',
    'plugins/strategy-loop/agents/loop-golden-dog-analyst.md',
    'docs/agent-playbooks/loop-golden-dog-analyst.md',
    'plugins/strategy-loop/agents/loop-lead.md',
    'docs/agent-playbooks/loop-lead.md',
    'plugins/strategy-loop/skills/daily/SKILL.md',
    'plugins/strategy-loop/skills/daily/references/agent-contracts.md',
    'plugins/strategy-loop/skills/daily/references/proposal-schema.md',
    'plugins/strategy-loop/README.md',
    'docs/agent-playbooks/README.md',
  ];
  for (const rel of files) {
    const t = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(/门控简单|原子|multi_or_composite|assessGateSimplicity|gateSimplicity/.test(t), `${rel} 含门控简单原则`);
  }
  const skill = fs.readFileSync(path.join(ROOT, 'plugins/strategy-loop/skills/daily/SKILL.md'), 'utf8');
  for (const kw of ['0.1e', '门控简单原则', 'gateSimplicity', 'assessGateSimplicity', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'multi_or_composite']) assert.ok(skill.includes(kw), `SKILL 含 ${kw}`);
});

if (failed) { console.error(`\n${failed} FAILED`); process.exit(1); }
console.log('\nALL PASS');
