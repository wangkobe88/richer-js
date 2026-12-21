#!/usr/bin/env node
'use strict';
// 零 DB 零网络单测：strategy-loop Agent Team v0.2.16 自治交互
// （team-bus 文件消息总线 / team-loop 循环状态机 / 配置与文档接线）
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const P = path.join(ROOT, 'plugins', 'strategy-loop', 'scripts');
const bus = require(path.join(P, 'team-bus.cjs'));
const loop = require(path.join(P, 'team-loop.cjs'));

let failed = 0;
function check(name, fn) {
  try { fn(); console.log(`ok - ${name}`); }
  catch (e) { failed++; console.error(`FAIL - ${name}: ${e.stack || e.message}`); }
}
function tmpRun(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `rj-team-${prefix}-`));
}
function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2));
}

check('team-bus: init/send/inbox/ack/thread/wait/status 全流程', () => {
  const runDir = tmpRun('bus');
  bus.init(runDir);
  assert.ok(fs.existsSync(path.join(runDir, 'team', 'messages')));
  const m1 = bus.sendMessage(runDir, {
    runId: 'r1', from: 'loop-lead', to: 'loop-pointtype-analyst', type: 'task_assign',
    subject: '分析 early', body: '请看 analysis.json', payload: { type: 'mm_early_confirm' }, now: '2026-12-20T14:00:00Z',
  });
  assert.strictEqual(m1.from, 'loop-lead');
  assert.strictEqual(m1.to, 'loop-pointtype-analyst');
  assert.ok(m1.threadId);
  let inbox = bus.readInbox(runDir, 'loop-pointtype-analyst');
  assert.strictEqual(inbox.count, 1);
  assert.strictEqual(inbox.messages[0].payload.type, 'mm_early_confirm');
  // 发件人自己收件箱不出现自己的消息
  assert.strictEqual(bus.readInbox(runDir, 'loop-lead').count, 0);
  // ack 后未读消失，--all 仍在
  bus.ackMessage(runDir, 'loop-pointtype-analyst', m1.id);
  assert.strictEqual(bus.readInbox(runDir, 'loop-pointtype-analyst').count, 0);
  assert.strictEqual(bus.readInbox(runDir, 'loop-pointtype-analyst', { all: true }).count, 1);
  // 回复继承 threadId
  const m2 = bus.sendMessage(runDir, {
    from: 'loop-pointtype-analyst', to: 'loop-lead', type: 'proposal_ready', replyTo: m1.id,
    subject: '分析完成', body: 'findings 已落盘', now: '2026-12-20T14:01:00Z',
  });
  assert.strictEqual(m2.threadId, m1.threadId);
  const thread = bus.readThread(runDir, m1.threadId);
  assert.strictEqual(thread.length, 2);
  // 广播
  bus.sendMessage(runDir, { from: 'loop-lead', to: 'all', type: 'status', subject: '轮次更新', now: '2026-12-20T14:02:00Z' });
  assert.strictEqual(bus.readInbox(runDir, 'loop-ab-executor').count, 1);
  // wait 超时（短超时；先清掉广播未读）
  bus.ackAll(runDir, 'loop-onchain-skeptic');
  const w = bus.waitForMessages(runDir, 'loop-onchain-skeptic', { timeoutMs: 60, pollMs: 20 });
  assert.strictEqual(w.timedOut, true);
  assert.strictEqual(w.count, 0);
  // wait 有消息立即返回
  bus.sendMessage(runDir, { from: 'loop-lead', to: 'loop-onchain-skeptic', type: 'review_request', subject: 'pre_ab', now: '2026-12-20T14:03:00Z' });
  const w2 = bus.waitForMessages(runDir, 'loop-onchain-skeptic', { timeoutMs: 500, pollMs: 20 });
  assert.strictEqual(w2.timedOut, false);
  assert.strictEqual(w2.count, 1);
  const st = bus.busStatus(runDir);
  assert.ok(st.totalMessages >= 4);
  assert.ok(st.participants.includes('loop-lead'));
  // 非法输入拒绝
  assert.throws(() => bus.sendMessage(runDir, { from: 'loop-lead', to: 'loop-lead', type: 'bad_type', body: 'x' }), /非法消息类型/);
  assert.throws(() => bus.sendMessage(runDir, { from: 'bad agent!', to: 'loop-lead', type: 'status' }), /非法 agent/);
  fs.rmSync(runDir, { recursive: true, force: true });
});

check('team-loop: tick nextActions 覆盖 pre_ab → 实现 → A/B → post_ab → 落定 → 收敛', () => {
  const runDir = tmpRun('loop');
  writeJson(path.join(runDir, 'plan.json'), { anchor: '2026-12-20T01:30:00Z' });
  const s0 = loop.initLoop(runDir, { runId: 'test-run', mode: 'interactive', maxIterations: 5 });
  assert.strictEqual(s0.status, 'running');
  assert.strictEqual(s0.iteration.current, 1);
  const pf = path.join(runDir, 'proposals', 'P-T-1.json');
  writeJson(pf, {
    schemaVersion: 1, id: 'P-T-1', source: 'factor_filter', type: 'gate_arm',
    title: '测试门', mechanism: '测试机制说明足够长', status: 'proposed',
  });
  // 1) proposed 无 skeptic → skeptic_pre_ab
  let st = loop.tick(runDir);
  assert.strictEqual(st.nextActions.length, 1);
  assert.strictEqual(st.nextActions[0].type, 'skeptic_pre_ab');
  assert.strictEqual(st.nextActions[0].actor, 'loop-onchain-skeptic');
  // 2) skeptic approve 已写但提案未应用 → apply_pre_ab
  writeJson(path.join(runDir, 'skeptic', 'P-T-1.json'), {
    stage: 'pre_ab', proposalId: 'P-T-1', verdict: 'approve_for_ab', flags: [], summary: '机制清楚可试 A/B',
    requiredChanges: [], factorMeaning: 'f', changeExplanation: 'c', reasoning: 'r',
  });
  st = loop.tick(runDir);
  assert.strictEqual(st.nextActions[0].type, 'apply_pre_ab');
  // 3) skeptic_passed → autoApproveForAb → approve_for_ab
  let p = JSON.parse(fs.readFileSync(pf, 'utf8'));
  p.status = 'skeptic_passed';
  p.skepticVerdict = { stage: 'pre_ab', verdict: 'approve_for_ab', flags: [], summary: 'ok', requiredChanges: [] };
  writeJson(pf, p);
  st = loop.tick(runDir);
  assert.strictEqual(st.nextActions[0].type, 'approve_for_ab');
  assert.strictEqual(st.nextActions[0].actor, 'loop-lead');
  // 4) user_approved 无 package → implement_and_ab（loop-ab-executor）
  p.status = 'user_approved';
  writeJson(pf, p);
  st = loop.tick(runDir);
  assert.strictEqual(st.nextActions[0].type, 'implement_and_ab');
  assert.strictEqual(st.nextActions[0].actor, 'loop-ab-executor');
  assert.strictEqual(st.nextActions[0].messageType, 'implement_request');
  // 5) implemented 无 ab → run_ab
  p.status = 'implemented';
  p.package = { baseBranch: 'main', branch: 'loop/test-run/P-T-1', commit: '0123456789abcdef0123456789abcdef01234567', files: ['x.js'], notPushed: true };
  writeJson(pf, p);
  st = loop.tick(runDir);
  assert.strictEqual(st.nextActions[0].type, 'run_ab');
  assert.strictEqual(st.nextActions[0].actor, 'loop-ab-executor');
  // 6) implemented 有 ab 文件 → record_ab_done
  const abObj = {
    performed: true,
    overall: { deltaRoiPt: 2.0, treatmentRoiPct: 18, deltaWinRatePt: 1, volumeDropPct: 5 },
    recent: { deltaRoiPt: 1.5, improvedWindows: 2 },
    integrity: { errorCount: 0, writeFailCount: 0, gateExceptionCount: 0, buySignalUnmatched: 0 },
  };
  writeJson(path.join(runDir, 'ab', 'P-T-1.json'), abObj);
  st = loop.tick(runDir);
  assert.strictEqual(st.nextActions[0].type, 'record_ab_done');
  // 7) ab_done 无 post → skeptic_post_ab
  p.status = 'ab_done';
  p.ab = abObj;
  writeJson(pf, p);
  st = loop.tick(runDir);
  assert.strictEqual(st.nextActions[0].type, 'skeptic_post_ab');
  assert.strictEqual(st.nextActions[0].actor, 'loop-onchain-skeptic');
  // 8) post 文件 approve_land 未应用 → apply_post_ab
  writeJson(path.join(runDir, 'skeptic', 'P-T-1-post.json'), {
    stage: 'post_ab', proposalId: 'P-T-1', verdict: 'approve_land', flags: [], summary: 'A/B 通过可落定',
    requiredChanges: [], factorMeaning: 'f', changeExplanation: 'c', reasoning: 'r',
  });
  st = loop.tick(runDir);
  assert.strictEqual(st.nextActions[0].type, 'apply_post_ab');
  // 9) 应用 post_ab → decide_landing
  p.skepticPostAb = { stage: 'post_ab', verdict: 'approve_land', flags: [], summary: 'ok', requiredChanges: [] };
  writeJson(pf, p);
  st = loop.tick(runDir);
  assert.strictEqual(st.nextActions[0].type, 'decide_landing');
  // 10) landed → 全部终态 → converged
  p.status = 'landed';
  writeJson(pf, p);
  st = loop.tick(runDir);
  assert.strictEqual(st.nextActions.length, 0);
  assert.strictEqual(st.convergence.converged, true);
  assert.strictEqual(st.convergence.reason, 'all_proposals_terminal');
  assert.strictEqual(st.status, 'converged');
  // new-round / bottleneck / set-final
  const st2 = loop.newRound(runDir, '下一轮');
  assert.strictEqual(st2.iteration.current, 2);
  const st3 = loop.setBottleneck(runDir, { reached: true, evidence: ['已排除方向 X', '需新数据 Y'] });
  assert.strictEqual(st3.bottleneck.reached, true);
  const st4 = loop.setFinal(runDir, { conclusion: '最终结论：保持现状，等待新数据', status: 'converged' });
  assert.strictEqual(st4.finalConclusion.text.includes('最终结论'), true);
  assert.strictEqual(loop.isConverged(runDir).converged, true);
  // 连续多轮：new-round 必须清空上一轮 finalConclusion，避免 tick 因旧结论立即重新 converged
  const st5 = loop.newRound(runDir, 'KPI 未达标且未达瓶颈：自动开启下一轮');
  assert.strictEqual(st5.iteration.current, 3);
  assert.strictEqual(st5.finalConclusion, null);
  assert.strictEqual(st5.convergence.converged, false);
  fs.rmSync(runDir, { recursive: true, force: true });
});

check('team-loop: revise/reject/未收敛路径', () => {
  const runDir = tmpRun('loop2');
  loop.initLoop(runDir, { runId: 'r2', maxIterations: 2, mode: 'interactive' });
  const pf = path.join(runDir, 'proposals', 'P-T-2.json');
  writeJson(pf, { schemaVersion: 1, id: 'P-T-2', source: 'sell_side', type: 'sell_leg_config', title: 't', mechanism: '机制说明足够长', status: 'skeptic_rejected' });
  writeJson(path.join(runDir, 'skeptic', 'P-T-2.json'), {
    stage: 'pre_ab', proposalId: 'P-T-2', verdict: 'revise', flags: [], summary: '需修口径',
    requiredChanges: ['修正证据门'], factorMeaning: 'f', changeExplanation: 'c', reasoning: 'r',
  });
  let st = loop.tick(runDir);
  assert.strictEqual(st.nextActions[0].type, 'rework_and_resubmit');
  assert.strictEqual(st.nextActions[0].actor, 'loop-sell-analyst');
  // reject 为终态 → resolved，无 actions 且全终态 → converged
  writeJson(path.join(runDir, 'skeptic', 'P-T-2.json'), {
    stage: 'pre_ab', proposalId: 'P-T-2', verdict: 'reject', flags: ['机制缺口'], summary: '机制不成立',
    requiredChanges: [], factorMeaning: 'f', changeExplanation: 'c', reasoning: 'r',
  });
  st = loop.tick(runDir);
  assert.strictEqual(st.nextActions.length, 0);
  assert.strictEqual(st.convergence.converged, true);
  fs.rmSync(runDir, { recursive: true, force: true });
});

check('team-loop: backlog 提案不阻断收敛、不被重复派发', () => {
  const runDir = tmpRun('loop3');
  loop.initLoop(runDir, { runId: 'r3', mode: 'interactive' });
  for (const id of ['P-B-1', 'P-B-2']) {
    writeJson(path.join(runDir, 'proposals', `${id}.json`), {
      schemaVersion: 1, id, source: 'factor_filter', type: 'gate_arm', title: 't', mechanism: '机制说明足够长', status: 'skeptic_passed',
      skepticVerdict: { stage: 'pre_ab', verdict: 'approve_for_ab', flags: [], summary: 'ok', requiredChanges: [] },
    });
  }
  loop.markBacklog(runDir, ['P-B-2'], '留待下轮');
  let st = loop.tick(runDir);
  assert.ok(st.nextActions.every((a) => a.proposalId !== 'P-B-2'), 'backlog 提案不派发');
  // P-B-1 推进到 landed 后，只剩 backlog 项 → 仍可收敛
  const pf = path.join(runDir, 'proposals', 'P-B-1.json');
  const p = JSON.parse(fs.readFileSync(pf, 'utf8'));
  p.status = 'landed';
  p.package = { baseBranch: 'main', branch: 'loop/r3/P-B-1', commit: '0123456789abcdef0123456789abcdef01234567', files: ['x'], notPushed: true };
  p.ab = { performed: true, overall: { deltaRoiPt: 1 } };
  p.skepticPostAb = { stage: 'post_ab', verdict: 'approve_land', flags: [], summary: 'ok', requiredChanges: [] };
  writeJson(pf, p);
  st = loop.tick(runDir);
  assert.strictEqual(st.nextActions.length, 0);
  assert.strictEqual(st.convergence.converged, true);
  fs.rmSync(runDir, { recursive: true, force: true });
});

check('proposal-store: post_ab revise 返工可 reopen（ab_done → user_approved）', () => {
  const store = require(path.join(P, 'proposal-store.cjs'));
  assert.strictEqual(store.canTransition('ab_done', 'user_approved'), true);
  assert.strictEqual(store.canTransition('ab_done', 'landed'), true);
  assert.strictEqual(store.canTransition('ab_done', 'land_rejected'), true);
});

check('docs/config: v0.2.16 自治交互与自启动 A/B 接线', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugins/strategy-loop/config.default.json'), 'utf8'));
  assert.ok(cfg.team.communication && cfg.team.communication.enabled === true);
  assert.ok(cfg.team.communication.busScript.includes('team-bus.cjs'));
  assert.ok(cfg.team.autonomousLoop && cfg.team.autonomousLoop.enabled === true);
  assert.strictEqual(cfg.team.autonomousLoop.leadDrivesAb, true);
  assert.strictEqual(cfg.team.autonomousLoop.allowAgentAbExecution, true);
  assert.ok(cfg.team.autonomousLoop.autoApproveForAb === true);
  assert.strictEqual(cfg.team.abExecution.ownerAgent, 'loop-ab-executor');
  assert.strictEqual(cfg.team.abExecution.runnerAgent, 'loop-backtest-runner');
  assert.strictEqual(cfg.team.abExecution.forbidMainPush, true);
  assert.strictEqual(cfg.team.abExecution.forbidLiveOps, true);
  assert.ok(cfg.team.lead.activeOrchestrator === true && cfg.team.lead.canSpawnAgents === true);
  const pj = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugins/strategy-loop/.claude-plugin/plugin.json'), 'utf8'));
  assert.strictEqual(pj.version, '0.2.20');
  const files = {
    skill: 'plugins/strategy-loop/skills/daily/SKILL.md',
    contracts: 'plugins/strategy-loop/skills/daily/references/agent-contracts.md',
    readme: 'plugins/strategy-loop/README.md',
    lead: 'plugins/strategy-loop/agents/loop-lead.md',
    executor: 'plugins/strategy-loop/agents/loop-ab-executor.md',
    runner: 'plugins/strategy-loop/agents/loop-backtest-runner.md',
    leadPb: 'docs/agent-playbooks/loop-lead.md',
    execPb: 'docs/agent-playbooks/loop-ab-executor.md',
  };
  for (const [k, rel] of Object.entries(files)) {
    const t = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    if (k !== 'executor' && k !== 'execPb') assert.ok(/team-bus|team-loop/.test(t), `${k} 提及 team-bus/team-loop`);
  }
  const skill = fs.readFileSync(path.join(ROOT, files.skill), 'utf8');
  for (const kw of ['team-bus', 'team-loop', 'loop-ab-executor', '自治', 'SendMessage', 'ListAgents']) {
    assert.ok(skill.includes(kw), `SKILL 含 ${kw}`);
  }
  const contracts = fs.readFileSync(path.join(ROOT, files.contracts), 'utf8');
  for (const kw of ['loop-ab-executor', 'team-bus.cjs', 'team-loop.cjs', 'team/messages', 'branchPushedForExperiment']) {
    assert.ok(contracts.includes(kw), `contracts 含 ${kw}`);
  }
  const lead = fs.readFileSync(path.join(ROOT, files.lead), 'utf8');
  for (const kw of ['team-loop.cjs', 'team-bus.cjs', 'loop-ab-executor', 'SendMessage', 'ListAgents']) {
    assert.ok(lead.includes(kw), `lead 含 ${kw}`);
  }
  const exec = fs.readFileSync(path.join(ROOT, files.executor), 'utf8');
  for (const kw of ['loop-backtest-runner', 'ab_result', 'team-bus', '不得改 main']) {
    assert.ok(exec.includes(kw), `executor 含 ${kw}`);
  }
  const runner = fs.readFileSync(path.join(ROOT, files.runner), 'utf8');
  for (const kw of ['ab_result', 'team-bus', 'proposalId']) {
    assert.ok(runner.includes(kw), `runner 含 ${kw}`);
  }
});

if (failed) { console.error(`\n${failed} FAILED`); process.exit(1); }
console.log('\nALL PASS');
