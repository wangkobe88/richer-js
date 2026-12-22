#!/usr/bin/env node
'use strict';
// 零 DB 零网络单测：strategy-loop Agent Team 2.0（agent 定义 / playbooks / 契约 / proposal-store / live-status / analyze-sell 纯函数）
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PLUGIN = path.join(ROOT, 'plugins', 'strategy-loop');
const P = path.join(PLUGIN, 'scripts');

const store = require(path.join(P, 'proposal-store.cjs'));
const live = require(path.join(P, 'live-status.cjs'));
const sell = require(path.join(P, 'analyze-sell.cjs'));
const analyze = require(path.join(P, 'analyze-windows.cjs'));
const ab = require(path.join(P, 'compare-ab.cjs'));
const decide = require(path.join(P, 'decide.cjs'));
const gBlock = require(path.join(P, 'golden-block-scan.cjs'));
const gShape = require(path.join(P, 'golden-shape-scan.cjs'));

let failed = 0;
function check(name, fn) {
  try { fn(); console.log(`ok - ${name}`); }
  catch (e) { failed++; console.error(`FAIL - ${name}: ${e.stack || e.message}`); }
}

const EXPECTED_AGENTS = [
  'loop-backtest-runner', 'loop-ab-executor', 'loop-live-ops', 'loop-live-supervisor',
  'loop-golden-dog-analyst', 'loop-pointtype-analyst',
  'loop-pointtype-injury-analyst', 'loop-case-analyst',
  'loop-pointtype-designer', 'loop-sell-analyst', 'loop-market-regime-analyst',
  'loop-onchain-skeptic', 'loop-lead',
];

function parseFrontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n/);
  if (!m) return null;
  const out = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i < 0) continue;
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

check('agents: 定义文件存在、frontmatter 合法、playbook 链接存在', () => {
  const dir = path.join(PLUGIN, 'agents');
  assert.ok(fs.existsSync(dir), 'agents 目录存在');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort();
  assert.deepStrictEqual(files, EXPECTED_AGENTS.map((n) => `${n}.md`).sort());
  for (const name of EXPECTED_AGENTS) {
    const text = fs.readFileSync(path.join(dir, `${name}.md`), 'utf8');
    const fm = parseFrontmatter(text);
    assert.ok(fm, `${name}: frontmatter`);
    assert.strictEqual(fm.name, name, `${name}: frontmatter.name`);
    assert.ok(fm.description && fm.description.length > 20, `${name}: description`);
    assert.ok(fm.tools && fm.tools.length > 0, `${name}: tools`);
    assert.ok(text.includes(`docs/agent-playbooks/${name}.md`), `${name}: 引用 playbook`);
    const pb = path.join(ROOT, 'docs', 'agent-playbooks', `${name}.md`);
    assert.ok(fs.existsSync(pb), `${name}: playbook 文件存在`);
    assert.ok(/git 写/.test(text), `${name}: 含 git 写禁令`);
    const tools = fm.tools.split(',').map((s) => s.trim());
    if (name === 'loop-lead') {
      assert.ok(tools.includes('Edit'), 'loop-lead 可编辑 playbook/backlog');
      assert.ok(tools.includes('Agent'), 'loop-lead 可唤起子 agent');
      assert.ok(tools.includes('SendMessage') && tools.includes('ListAgents'), 'loop-lead 支持原生消息交互');
    } else if (name === 'loop-ab-executor') {
      assert.ok(tools.includes('Edit'), 'loop-ab-executor 可隔离实现提案代码');
      assert.ok(tools.includes('Bash'), 'loop-ab-executor 运行单测/分支/派发');
      assert.ok(tools.includes('SendMessage') && tools.includes('ListAgents'), 'loop-ab-executor 支持原生消息交互');
    } else {
      assert.ok(!tools.includes('Edit'), `${name}: 分析/执行类不授予 Edit`);
      assert.ok(tools.includes('SendMessage') && tools.includes('ListAgents'), `${name}: v0.2.14 支持消息交互`);
    }
  }
  for (const f of ['README.md', 'loop-backtest-runner.md', 'loop-ab-executor.md', 'loop-live-ops.md', 'loop-live-supervisor.md', 'loop-golden-dog-analyst.md', 'loop-pointtype-injury-analyst.md', 'loop-case-analyst.md', 'flow-pointtype-improvement.md', 'flow-golden-dog-recall.md', 'flow-experiment-case-analysis.md', 'flow-live-supervision.md',
    'loop-pointtype-analyst.md', 'loop-pointtype-designer.md', 'loop-sell-analyst.md',
    'loop-market-regime-analyst.md', 'loop-onchain-skeptic.md', 'loop-lead.md']) {
    assert.ok(fs.existsSync(path.join(ROOT, 'docs/agent-playbooks', f)), `playbook ${f}`);
  }
  assert.ok(fs.existsSync(path.join(ROOT, 'docs/strategy-loop-backlog.md')), 'backlog 文件存在');
});

check('docs/config: SKILL/契约/配置/plugin.json 接线一致', () => {
  const skill = fs.readFileSync(path.join(PLUGIN, 'skills/daily/SKILL.md'), 'utf8');
  const contracts = fs.readFileSync(path.join(PLUGIN, 'skills/daily/references/agent-contracts.md'), 'utf8');
  for (const name of EXPECTED_AGENTS) {
    assert.ok(skill.includes(name), `SKILL 提到 ${name}`);
    assert.ok(contracts.includes(name), `agent-contracts 提到 ${name}`);
  }
  assert.ok(/skeptic.*强制闸门|强制闸门/.test(skill));
  assert.ok(/不 push/.test(skill) || /不 push/.test(contracts));
  const cfg = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'config.default.json'), 'utf8'));
  assert.ok(cfg.team && cfg.team.enabled === true);
  assert.deepStrictEqual(cfg.team.coreAgents.slice().sort(), [
    'loop-backtest-runner', 'loop-ab-executor', 'loop-golden-dog-analyst', 'loop-onchain-skeptic',
    'loop-pointtype-analyst', 'loop-pointtype-injury-analyst', 'loop-lead',
  ].sort());
  assert.strictEqual(cfg.team.skeptic.required, true);
  assert.strictEqual(cfg.team.codePackage.notPushed, true);
  assert.strictEqual(cfg.team.liveOps.autoExecute, false);
  assert.strictEqual(cfg.autoDecision.autoRestartLive, false);
  const pj = JSON.parse(fs.readFileSync(path.join(PLUGIN, '.claude-plugin/plugin.json'), 'utf8'));
  assert.strictEqual(pj.version, '0.2.24');
  assert.ok(cfg.run.abRoundsPerRun && cfg.run.abRoundsPerRun.min === 3 && cfg.run.abRoundsPerRun.max === 5, '每轮 3-5 个 A/B');
  assert.strictEqual(cfg.run.stateDir, 'strategy-loop-runs');
  assert.ok(cfg.team.lead && cfg.team.lead.enabled === true && cfg.team.lead.wakeAgents === true);
  assert.strictEqual(cfg.team.lead.goals.w0RoiTargetPct, 10);
  assert.strictEqual(cfg.team.lead.goals.w0RoiIdealPct, 20);
  assert.ok(cfg.team.lead.goals.kpi && cfg.team.lead.goals.kpi.passPct === 10 && cfg.team.lead.goals.kpi.idealPct === 20 && /w0 ROI/.test(cfg.team.lead.goals.kpi.target));
  assert.ok(cfg.team.lead.continuousImprovement && cfg.team.lead.continuousImprovement.enabled === true && cfg.team.lead.continuousImprovement.autoStartNextRound === true);
  assert.ok(/瓶颈/.test(cfg.team.lead.goals.bottleneckRule));
  assert.ok(/优化交易策略直到达成目标/.test(cfg.team.lead.goals.mission));
  assert.ok(cfg.team.lead.goals.nextStageStrategy && /cardQuota/.test(cfg.team.lead.goals.nextStageStrategy.mechanism));
});

// ───────────────────────── proposal-store ─────────────────────────

const baseProposal = () => ({
  id: 'P-20261220-1',
  source: 'factor_filter',
  type: 'gate_arm',
  title: '测试臂',
  targetType: 'market_maker_regular_pit',
  mechanism: '做市钱包在拉升中段集中扫货后缺少散户承接，追高容易接盘亏损。',
  change: { files: ['src/market-analysis/factor-pre-buy-check.js'], armName: 'mm_test_arm', condition: 'chg30Pct >= 999' },
});

const preVerdict = (verdict = 'approve_for_ab', extra = {}) => ({
  stage: 'pre_ab', verdict, flags: [], summary: '机制清楚、事前可算、无前视，可进入 A/B。',
  requiredChanges: [], ...extra,
});
const postVerdict = (verdict = 'approve_land', extra = {}) => ({
  stage: 'post_ab', verdict, flags: [], summary: 'A/B 单变量同码同窗，完整性全 0，可落定。',
  requiredChanges: [], ...extra,
});
const pkg = (extra = {}) => ({
  baseBranch: 'main', branch: 'loop/loop-test/P-20261220-1',
  commit: '0123456789abcdef0123456789abcdef01234567',
  files: ['src/market-analysis/factor-pre-buy-check.js'], notPushed: true, ...extra,
});
const goodAb = () => ({
  performed: true,
  overall: { deltaRoiPt: 2.1, deltaWinRatePt: 1.0, treatmentRoiPct: 17.2, volumeDropPct: 5 },
  windows: [
    { key: 'w0', control: { roiPct: -5 }, treatment: { roiPct: -4 } },
    { key: 'w1', control: { roiPct: 5 }, treatment: { roiPct: 6 } },
  ],
  top5Miss: 0, graduationMiss: 0,
  integrity: { errorCount: 0, writeFailCount: 0, gateExceptionCount: 0, buySignalUnmatched: 0 },
});

check('proposal-store: create 基础形状与非法输入', () => {
  const p = store.createProposal(baseProposal(), { now: '2026-12-20T00:00:00Z' });
  assert.strictEqual(p.status, 'proposed');
  assert.strictEqual(p.schemaVersion, 1);
  assert.strictEqual(p.createdAt, '2026-12-20T00:00:00Z');
  assert.strictEqual(store.validateProposalShape(p).ok, true);
  assert.throws(() => store.createProposal({ ...baseProposal(), mechanism: '短' }), /mechanism/);
  assert.throws(() => store.createProposal({ ...baseProposal(), type: 'bad_type' }), /type/);
  assert.throws(() => store.createProposal({ ...baseProposal(), source: 'bad_source' }), /source/);
  assert.throws(() => store.createProposal({ ...baseProposal(), status: 'landed' }), /proposed/);
});

check('proposal-store: 完整生命周期 proposed → landed', () => {
  let p = store.createProposal(baseProposal());
  p = store.applySkepticVerdict(p, preVerdict('approve_for_ab'));
  assert.strictEqual(p.status, 'skeptic_passed');
  p = store.transitionProposal(p, 'user_approved');
  assert.strictEqual(p.status, 'user_approved');
  p = store.transitionProposal(p, 'implemented', { package: pkg() });
  assert.strictEqual(p.status, 'implemented');
  p = store.transitionProposal(p, 'ab_done', { ab: goodAb() });
  assert.strictEqual(p.status, 'ab_done');
  p = store.applyPostAbVerdict(p, postVerdict('approve_land'));
  assert.strictEqual(p.skepticPostAb.verdict, 'approve_land');
  p = store.transitionProposal(p, 'landed');
  assert.strictEqual(p.status, 'landed');
  assert.strictEqual(store.TERMINAL_STATUSES.includes('landed'), true);
});

check('proposal-store: skeptic reject/revise 与缺 requiredChanges', () => {
  let p = store.createProposal(baseProposal());
  assert.throws(() => store.applySkepticVerdict(p, preVerdict('revise')), /requiredChanges/);
  p = store.applySkepticVerdict(p, preVerdict('revise', { requiredChanges: ['补机制证据'] }));
  assert.strictEqual(p.status, 'skeptic_rejected');
  let p2 = store.createProposal({ ...baseProposal(), id: 'P-2' });
  p2 = store.applySkepticVerdict(p2, preVerdict('reject'));
  assert.strictEqual(p2.status, 'skeptic_rejected');
  assert.throws(() => store.transitionProposal(p2, 'user_approved'), /非法状态转移/);
  // 未 approve_for_ab 不得直接构造 skeptic_passed
  const bad = { ...store.createProposal({ ...baseProposal(), id: 'P-3' }), status: 'skeptic_passed' };
  assert.strictEqual(store.validateProposalShape(bad).ok, false);
});

check('proposal-store: 包/ A/B / landed 必填与 override', () => {
  let p = store.createProposal(baseProposal());
  p = store.applySkepticVerdict(p, preVerdict('approve_for_ab'));
  p = store.transitionProposal(p, 'user_approved');
  assert.throws(() => store.transitionProposal(p, 'implemented'), /package/);
  assert.throws(() => store.transitionProposal(p, 'implemented', { package: pkg({ branch: 'main' }) }), /branch/);
  assert.throws(() => store.transitionProposal(p, 'implemented', { package: pkg({ notPushed: false }) }), /notPushed/);
  assert.throws(() => store.transitionProposal(p, 'implemented', { package: pkg({ commit: 'xyz' }) }), /commit/);
  p = store.transitionProposal(p, 'implemented', { package: pkg() });
  assert.throws(() => store.transitionProposal(p, 'ab_done'), /ab\.performed/);
  p = store.transitionProposal(p, 'ab_done', { ab: goodAb() });
  // 无 post_ab 裁决不能 landed
  assert.throws(() => store.transitionProposal(p, 'landed'), /skepticPostAb|approve_land/);
  // post_ab reject 仍阻断（除非用户 override）
  const rejected = store.applyPostAbVerdict(p, postVerdict('reject'));
  assert.strictEqual(rejected.status, 'ab_done');
  assert.throws(() => store.transitionProposal(rejected, 'landed'), /approve_land|override/);
  // 用户显式 override 且写理由可落定（用户裁定优先）
  const overridden = store.transitionProposal(rejected, 'landed', { overrideSkeptic: true, overrideReason: '用户裁定落定，反例写入台账' });
  assert.strictEqual(overridden.status, 'landed');
  // 合法路径：approve_land → landed
  const approved = store.applyPostAbVerdict(p, postVerdict('approve_land'));
  assert.strictEqual(store.transitionProposal(approved, 'landed').status, 'landed');
  // post_ab 只能在 ab_done 状态写
  assert.throws(() => store.applyPostAbVerdict(store.createProposal({ ...baseProposal(), id: 'P-4' }), postVerdict()), /ab_done/);
});

check('proposal-store: 非法转移（跳步/终态/回退）', () => {
  const p = store.createProposal(baseProposal());
  assert.throws(() => store.transitionProposal(p, 'landed'), /非法状态转移/);
  assert.throws(() => store.transitionProposal(p, 'implemented'), /非法状态转移/);
  assert.strictEqual(store.canTransition('proposed', 'abandoned'), true);
  assert.strictEqual(store.canTransition('landed', 'proposed'), false);
  assert.strictEqual(store.canTransition('skeptic_rejected', 'user_approved'), false);
  assert.strictEqual(store.canTransition('skeptic_rejected', 'proposed'), true, 'skeptic 重审可回到 proposed');
});

// ───────────────────────── live-status ─────────────────────────

check('live-status: parseLockJson / classifyProcess / extractExperimentId', () => {
  assert.deepStrictEqual(live.parseLockJson('{"pid":123,"cmd":"node main.js start-experiment -e abc","acquiredAt":"2026-12-20T00:00:00Z"}'),
    { pid: 123, cmd: 'node main.js start-experiment -e abc', acquiredAt: '2026-12-20T00:00:00Z' });
  assert.strictEqual(live.parseLockJson('not json'), null);
  assert.strictEqual(live.parseLockJson('{"pid":0}'), null);
  assert.strictEqual(live.classifyProcess('node src/run-engine.js abc'), 'run-engine');
  assert.strictEqual(live.classifyProcess('node main.js start-experiment -e exp-1'), 'engine-start');
  assert.strictEqual(live.classifyProcess('node scripts/run-backtests-parallel.cjs x'), 'backtest-runner');
  assert.strictEqual(live.classifyProcess('node src/web-server.js'), 'web-server');
  assert.strictEqual(live.extractExperimentId('node main.js start-experiment -e 00057948-fcc4-49da'), '00057948-fcc4-49da');
  assert.strictEqual(live.extractExperimentId('node src/run-engine.js abcd-1234-efgh'), 'abcd-1234-efgh');
  assert.strictEqual(live.extractExperimentId('node foo.js'), null);
});

check('live-status: parseLogHealth 统计 ERROR/最后日志时刻', () => {
  const text = [
    '[2026-12-20T01:00:00.000Z] [INFO][Engine][exp1] start',
    '[2026-12-20T01:01:00.000Z] [ERROR][Engine][exp1] boom',
    '[2026-12-20T01:02:00.000Z] [WARN][Engine][exp1] warn',
    '[2026-12-20T01:03:00.000Z] [ERROR][Engine][exp1] boom2',
    'no timestamp line',
  ].join('\n');
  const h = live.parseLogHealth(text, { tailLines: 2 });
  assert.strictEqual(h.lineCount, 5);
  assert.strictEqual(h.errorCount, 2);
  assert.strictEqual(h.warnCount, 1);
  assert.strictEqual(h.lastLogAt, '2026-12-20T01:03:00.000Z');
  assert.strictEqual(h.tail.length, 2);
});

check('live-status: 健康快照与告警（正常 / 无进程 / 双跑 / 日志陈旧 / ERROR）', () => {
  const now = Date.parse('2026-12-20T02:00:00Z');
  const baseExp = { id: 'live-1', name: '实盘1', status: 'running' };
  const lock = { experimentId: 'live-1', pid: 111, alive: true };
  const logs = { 'live-1': { file: '/x/log', lastLogAt: '2026-12-20T01:59:30.000Z', errorCount: 0 } };

  const ok = live.buildLiveStatusSnapshot({ liveExperiments: [baseExp], locks: [lock], logs, nowMs: now });
  assert.strictEqual(ok.summary.healthy, true);
  assert.strictEqual(ok.summary.runningLiveCount, 1);
  assert.strictEqual(ok.alerts.filter((a) => a.severity === 'error').length, 0);
  assert.strictEqual(ok.readOnly, true);

  const noProc = live.evaluateAlerts({ liveExperiments: [baseExp], locks: [], logs, nowMs: now });
  assert.ok(noProc.some((a) => a.code === 'running_live_without_process' && a.severity === 'error'));

  const dual = live.evaluateAlerts({
    liveExperiments: [baseExp, { id: 'live-2', name: '实盘2', status: 'running' }],
    locks: [lock, { experimentId: 'live-2', pid: 222, alive: true }],
    logs: { ...logs, 'live-2': { lastLogAt: '2026-12-20T01:59:50.000Z', errorCount: 0 } }, nowMs: now,
  });
  assert.ok(dual.some((a) => a.code === 'multiple_running_live_experiments'));
  assert.ok(dual.some((a) => a.code === 'multiple_live_processes'));

  const stale = live.evaluateAlerts({
    liveExperiments: [baseExp], locks: [lock],
    logs: { 'live-1': { lastLogAt: '2026-12-20T01:00:00.000Z', errorCount: 0 } },
    nowMs: now, thresholds: { logStaleSec: 600 },
  });
  assert.ok(stale.some((a) => a.code === 'log_stale'));

  const errs = live.evaluateAlerts({
    liveExperiments: [baseExp], locks: [lock],
    logs: { 'live-1': { lastLogAt: '2026-12-20T01:59:30.000Z', errorCount: 5 } },
    nowMs: now, thresholds: { recentErrorWarnCount: 3 },
  });
  assert.ok(errs.some((a) => a.code === 'log_recent_errors'));

  const orphan = live.evaluateAlerts({
    liveExperiments: [baseExp], locks: [lock, { experimentId: 'old-live', pid: 333, alive: true }],
    logs, nowMs: now,
  });
  assert.ok(orphan.some((a) => a.code === 'orphan_experiment_lock'));

  const noRow = live.evaluateAlerts({
    liveExperiments: [{ id: 'live-1', name: '实盘1', status: 'stopped' }],
    locks: [lock], logs, nowMs: now,
  });
  assert.ok(noRow.some((a) => a.code === 'live_process_without_running_row'));
  const bt = live.evaluateAlerts({
    liveExperiments: [baseExp], locks: [lock], logs, nowMs: now,
    backtestsRunning: [{ id: 'bt-1' }],
  });
  assert.ok(bt.some((a) => a.code === 'backtests_running' && a.severity === 'info'));
});

// ───────────────────────── analyze-sell ─────────────────────────

check('analyze-sell: fifoReconstructRounds 执行序 FIFO / 加权卖价 / 盈亏', () => {
  const trades = [
    { id: 1, trade_direction: 'buy', input_amount: 1, output_amount: 1000, created_at: '2026-12-20T00:00:00Z', executed_at: '2026-12-20T00:00:01Z' },
    { id: 2, trade_direction: 'sell', input_amount: 500, output_amount: 1.2, created_at: '2026-12-20T00:01:00Z', executed_at: '2026-12-20T00:01:01Z' },
    { id: 3, trade_direction: 'sell', input_amount: 500, output_amount: 0.8, created_at: '2026-12-20T00:02:00Z', executed_at: '2026-12-20T00:02:01Z' },
  ];
  const rounds = sell.fifoReconstructRounds(trades);
  assert.strictEqual(rounds.length, 1);
  const r = rounds[0];
  assert.strictEqual(r.hasSells, true);
  assert.strictEqual(r.tokensBought, 1000);
  assert.strictEqual(r.tokensSold, 1000);
  assert.ok(Math.abs(r.pnl - 1.0) < 1e-9);
  assert.ok(Math.abs(r.roiPct - 100) < 1e-9);
  assert.ok(Math.abs(r.entryPrice - 0.001) < 1e-12);
  assert.ok(Math.abs(r.avgSellPrice - 0.002) < 1e-12);
  assert.strictEqual(r.entryAtMs, Date.parse('2026-12-20T00:00:01Z'));
  assert.strictEqual(r.exitAtMs, Date.parse('2026-12-20T00:02:01Z'));
  assert.strictEqual(r.buys.length, 1);
  assert.strictEqual(r.sells.length, 2);

  // 未平仓回合：hasSells=false
  const open = sell.fifoReconstructRounds([{ id: 9, trade_direction: 'buy', input_amount: 1, output_amount: 100, executed_at: '2026-12-20T00:00:00Z' }]);
  assert.strictEqual(open[0].hasSells, false);

  // 两次买入按 FIFO 分摊
  const two = sell.fifoReconstructRounds([
    { id: 1, trade_direction: 'buy', input_amount: 1, output_amount: 100, executed_at: '2026-12-20T00:00:00Z' },
    { id: 2, trade_direction: 'buy', input_amount: 1, output_amount: 100, executed_at: '2026-12-20T00:01:00Z' },
    { id: 3, trade_direction: 'sell', input_amount: 150, output_amount: 3, executed_at: '2026-12-20T00:02:00Z' },
  ]);
  assert.strictEqual(two.length, 2);
  assert.strictEqual(two[0].sells.length, 1);
  assert.strictEqual(two[1].sells.length, 1);
  assert.ok(Math.abs(two[0].pnl - 1.0) < 1e-9);
  assert.ok(Math.abs(two[1].pnl - 0.5) < 1e-9);
});

check('analyze-sell: computePostExitMetrics 卖后峰值/末价/终末尖刺', () => {
  const exitAtMs = Date.parse('2026-12-20T00:01:00Z');
  const tick = (sec, price) => ({ t: exitAtMs + sec * 1000, price });
  const round = {
    exitAtMs, entryPrice: 1, avgSellPrice: 2,
    tokenLastTickAtMs: exitAtMs + 650 * 1000,
    postTicks: [tick(-5, 9), tick(10, 2.4), tick(120, 3.1), tick(600, 2.2), tick(650, 4.0), tick(700, 1.0)],
  };
  // peak 在 600s 窗内 = 3.1 @120s；terminalSpike=false（之后还有 tick；且 peak 不是最后一笔）
  const m = sell.computePostExitMetrics(round);
  assert.strictEqual(m.noPostTicks, false);
  assert.strictEqual(m.peakPrice, 3.1);
  assert.strictEqual(m.peakVsSellPct, 55);
  assert.strictEqual(m.peakVsEntryPct, 210);
  assert.strictEqual(m.terminalSpike, false);
  assert.strictEqual(m.end600VsSellPct, 10); // 2.2 vs 2
  assert.strictEqual(m.end600HigherThanSell, true);
  assert.strictEqual(m.end60VsSellPct, 20); // 2.4 vs 2
  assert.strictEqual(m.end1800VsEntryPct, 0); // 1.0 vs 1

  // 终末尖刺：峰值=最后一笔 tick
  const spike = sell.computePostExitMetrics({
    ...round,
    tokenLastTickAtMs: exitAtMs + 700 * 1000,
    postTicks: [tick(120, 3.1), tick(700, 4.0)],
  });
  assert.strictEqual(spike.peakPrice, 3.1);
  assert.strictEqual(spike.terminalSpike, false); // 峰值 3.1 不是末笔（4.0 在后）→ 不是终末尖刺
  const spike2 = sell.computePostExitMetrics({
    ...round,
    tokenLastTickAtMs: exitAtMs + 700 * 1000,
    postTicks: [tick(120, 3.1), tick(700, 3.0)],
  });
  assert.strictEqual(spike2.peakPrice, 3.1);
  assert.strictEqual(spike2.terminalSpike, false);
  const spike3 = sell.computePostExitMetrics({
    ...round,
    tokenLastTickAtMs: exitAtMs + 500 * 1000,
    postTicks: [tick(120, 2.5), tick(500, 5.0)],
  });
  assert.strictEqual(spike3.peakPrice, 5.0);
  assert.strictEqual(spike3.terminalSpike, true);
  assert.strictEqual(spike3.peakVsSellPct, 150);
  // 无卖后 tick
  const none = sell.computePostExitMetrics({ ...round, postTicks: [tick(-1, 3)] });
  assert.strictEqual(none.noPostTicks, true);
  assert.strictEqual(none.peakVsSellPct, null);
});

check('analyze-sell: classifyRound 卖飞/卖错/回吐/错失上限/末价反证', () => {
  const exitAtMs = Date.parse('2026-12-20T00:01:00Z');
  const tick = (sec, price) => ({ t: exitAtMs + sec * 1000, price });
  // 卖飞（盈利离场）：入场 1 → 持有最高 1.6 → 卖价 1.5 (ROI 50%)；卖后 120s 峰值 2.4 (+60%)，600s 末价 1.8
  const r1 = sell.classifyRound({
    token: '0xaaa', type: 't1', exitLeg: 'legA', entryAtMs: exitAtMs - 60000, exitAtMs,
    entryPrice: 1, avgSellPrice: 1.5, holdingMaxPrice: 1.6, cost: 0.2, pnl: 0.1, roiPct: 50,
    tokenLastTickAtMs: null, otherRoundsSameToken: 1,
    postTicks: [tick(120, 2.4), tick(600, 1.8)],
  });
  assert.strictEqual(r1.sellFly, true);
  assert.strictEqual(r1.strongSellFly, false);
  assert.strictEqual(r1.sustainedSellFly, true);
  assert.strictEqual(r1.sellMistake, false);
  assert.strictEqual(r1.giveBack, false);
  assert.strictEqual(r1.rebought, true);
  assert.ok(Math.abs(r1.missedUpperBnb - 0.2 * (140 - 50) / 100) < 1e-6); // peak vs entry 140%
  assert.ok(Math.abs(r1.holdToEndDelta600 - 0.2 * (80 - 50) / 100) < 1e-6); // end600 vs entry 80%, roi 50%

  // 卖错：ROI<0 且卖后峰值 vs 入场 ≥ +50%
  const r2 = sell.classifyRound({
    token: '0xbbb', type: 't1', exitLeg: 'legB', entryAtMs: exitAtMs - 60000, exitAtMs,
    entryPrice: 1, avgSellPrice: 0.9, holdingMaxPrice: 1.1, cost: 0.2, pnl: -0.02, roiPct: -10,
    tokenLastTickAtMs: null, otherRoundsSameToken: 0,
    postTicks: [tick(30, 1.6), tick(600, 0.8)],
  });
  assert.strictEqual(r2.sellMistake, true);
  assert.strictEqual(r2.sellFly, true); // 1.6 vs 0.9 = +77.8%
  assert.strictEqual(r2.rebought, false);

  // 回吐：持有最高 vs 入场 ≥ +50% 且 ROI < 20%；无卖后 tick 不计卖飞
  const r3 = sell.classifyRound({
    token: '0xccc', type: 't2', exitLeg: 'legA', entryAtMs: exitAtMs - 60000, exitAtMs,
    entryPrice: 1, avgSellPrice: 1.1, holdingMaxPrice: 1.8, cost: 0.2, pnl: 0.02, roiPct: 10,
    tokenLastTickAtMs: null, otherRoundsSameToken: 0, postTicks: [],
  });
  assert.strictEqual(r3.giveBack, true);
  assert.strictEqual(r3.sellFly, false);
  assert.strictEqual(r3.noPostTicks, true);
  assert.strictEqual(r3.sellMistake, false);
});

check('analyze-sell: analyzeSellRounds 汇总与 skipped', () => {
  const exitAtMs = Date.parse('2026-12-20T00:01:00Z');
  const tick = (sec, price) => ({ t: exitAtMs + sec * 1000, price });
  const mk = (token, type, exitLeg, roiPct, pnl, postTicks, tokenLastTickAtMs = null, avgSellPrice = 1.5) => ({
    token, type, exitLeg, windowKey: 'w0', entryAtMs: exitAtMs - 60000, exitAtMs,
    entryPrice: 1, avgSellPrice, holdingMaxPrice: 1.6, cost: 0.2, pnl, roiPct,
    hasSells: true, tokenLastTickAtMs, otherRoundsSameToken: 0, postTicks,
  });
  const out = sell.analyzeSellRounds([
    mk('0xa', 't1', 'legA', 50, 0.1, [tick(120, 2.4)], exitAtMs + 120 * 1000), // 终末尖刺
    mk('0xb', 't1', 'legA', -10, -0.02, [tick(30, 1.6)], null, 0.9),
    mk('0xc', 't2', 'legB', 10, 0.02, []),
    { token: '0xd', hasSells: false, exitAtMs: null },
  ]);
  assert.strictEqual(out.overall.n, 3);
  assert.strictEqual(out.overall.wins, 2);
  assert.strictEqual(out.overall.sellFly, 2);
  assert.strictEqual(out.overall.terminalSpike, 1);
  assert.strictEqual(out.overall.sustainedSellFly, 1);
  assert.strictEqual(out.overall.sellMistake, 1);
  assert.strictEqual(out.overall.giveBack, 2); // 0xb（持有最高+60% 且 ROI<20）与 0xc（无卖后 tick）
  assert.strictEqual(out.overall.noPostTicks, 1);
  assert.strictEqual(out.skipped.n, 1);
  assert.strictEqual(out.byLeg.length, 2);
  assert.strictEqual(out.byType.length, 2);
  assert.strictEqual(out.topSellFly[0].token, '0xa'); // missedUpper 更高（3.8B vs 0.24B）
  assert.ok(out.topSellMistake.length === 1 && out.topSellMistake[0].token === '0xb');
  assert.ok(out.definitions.sellFly.includes('600s'));
  assert.ok(out.definitions.terminalSpike.includes('最后一笔'));
});

// ───────────────────────── 近期窗口优先（2026-12-20 用户裁定） ─────────────────────────

check('recent-priority: 配置 / 文档 / agent 均接入近期窗口优先', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'config.default.json'), 'utf8'));
  assert.deepStrictEqual(cfg.team.recentWindows, ['w0', 'w1']);
  assert.strictEqual(cfg.team.recentWindowPriority, true);
  assert.deepStrictEqual(cfg.autoDecision.recentWindowKeys, ['w0', 'w1']);
  assert.strictEqual(cfg.autoDecision.minRecentWindowsImproved, 2);
  assert.strictEqual(cfg.autoDecision.maxRecentWindowRoiDropPt, 1.5);
  assert.strictEqual(cfg.autoDecision.minRecentDeltaRoiPt, 1);
  assert.strictEqual(cfg.autoDecision.maxFarWindowRoiDropPt, 6);
  assert.strictEqual(cfg.autoDecision.minFarWindowAvgDeltaRoiPt, -4);
  const skill = fs.readFileSync(path.join(PLUGIN, 'skills/daily/SKILL.md'), 'utf8');
  const contracts = fs.readFileSync(path.join(PLUGIN, 'skills/daily/references/agent-contracts.md'), 'utf8');
  assert.ok(skill.includes('近期窗口优先'));
  assert.ok(contracts.includes('近期窗口优先') && contracts.includes('recent_window_regression'));
  for (const name of ['loop-pointtype-analyst', 'loop-onchain-skeptic', 'loop-lead', 'loop-sell-analyst', 'loop-golden-dog-analyst']) {
    const t = fs.readFileSync(path.join(PLUGIN, 'agents', `${name}.md`), 'utf8');
    assert.ok(t.includes('近期窗口优先'), `${name} 含近期窗口优先`);
  }
  const method = fs.readFileSync(path.join(ROOT, 'docs/链上量化交易方法论.md'), 'utf8');
  assert.ok(method.includes('近期窗口优先'));
});

check('recent-priority: analyze-windows weakPointTypes 近期弱也纳入并排前', () => {
  const rounds = [];
  // 类型 X：近期 w0/w1 全亏（8 回合），旧窗 w2~w4 全赚（15 回合）→ 总体不弱，但近期弱
  for (let i = 0; i < 8; i++) rounds.push({ windowKey: i % 2 ? 'w1' : 'w0', type: 'X', pnl: -0.1, cost: 0.2, roiPct: -50, signalId: `xr${i}`, factors: {} });
  for (let i = 0; i < 15; i++) rounds.push({ windowKey: `w${2 + (i % 3)}`, type: 'X', pnl: 0.2, cost: 0.2, roiPct: 100, signalId: `xo${i}`, factors: {} });
  // 类型 Y：总体弱且近期也弱（排序应在 X 之后？X 与 Y 均近期弱时按近期 ROI 升序：Y 更差排前）
  for (let i = 0; i < 6; i++) rounds.push({ windowKey: i % 2 ? 'w1' : 'w0', type: 'Y', pnl: -0.2, cost: 0.2, roiPct: -100, signalId: `yr${i}`, factors: {} });
  const windows = ['w0', 'w1', 'w2', 'w3', 'w4'].map((k) => ({ key: k, start: 's', end: 'e' }));
  const sum = analyze.summarizeRounds(rounds, windows, { weakPointType: { minRounds: 12, minRecentRounds: 6, roiPctBelow: 15, winRateBelow: 30 } });
  assert.deepStrictEqual(sum.recentWindowKeys, ['w0', 'w1']);
  assert.strictEqual(sum.weakPointTypes.length, 2);
  assert.strictEqual(sum.weakPointTypes[0].type, 'Y'); // 近期 ROI 更低（-100）排前
  const x = sum.weakPointTypes.find((w) => w.type === 'X');
  assert.ok(x, 'X 因近期弱入选');
  assert.strictEqual(x.recentWeak, true);
  assert.strictEqual(x.recent.n, 8);
  assert.strictEqual(x.recent.roiPct, -50);
  assert.ok(x.reasons.some((r) => r.includes('recent')));
  const byTypeX = sum.byType.find((t) => t.type === 'X');
  assert.strictEqual(byTypeX.recent.n, 8);
  // 自定义近期窗口（w2）：X 在 w2 全是好票 → 不再因近期弱入选，且总体不弱
  const sumCustom = analyze.summarizeRounds(rounds, windows, { weakPointType: { minRounds: 12, minRecentRounds: 3, roiPctBelow: 15, winRateBelow: 30 }, recentWindowKeys: ['w2'] });
  assert.deepStrictEqual(sumCustom.recentWindowKeys, ['w2']);
  assert.strictEqual(sumCustom.weakPointTypes.some((w) => w.type === 'X'), false);
});

check('recent-priority: 因子扫描候选附 recent 段且 score 含近期加权', () => {
  const rounds = [];
  for (let i = 0; i < 20; i++) {
    // 近 10 回合：f 高=亏、f 低=赚；旧 10 回合：全部赚（f 混合）
    const recent = i < 10;
    const bad = recent && i < 5;
    rounds.push({
      windowKey: recent ? (i % 2 ? 'w1' : 'w0') : `w${2 + (i % 3)}`,
      type: 'T', token: `t${i}`, signalId: `s${i}`, ordinal: 1,
      pnl: bad ? -0.15 : 0.15, cost: 0.2, roiPct: bad ? -75 : 75,
      factors: { f: bad ? 90 + i : (recent ? i + 1 : 1) },
    });
  }
  const r = analyze.scanType(rounds, { minTypeRounds: 10, minDropRounds: 4, minKeepRounds: 4, maxCandidatesPerType: 10, permutations: 20, permutationTopN: 2, seed: 1, recentWindowKeys: ['w0', 'w1'] });
  assert.deepStrictEqual(r.recentWindowKeys, ['w0', 'w1']);
  const c = r.candidates.find((x) => x.key === 'f' && x.side === 'high' && x.threshold >= 90);
  assert.ok(c, '应找到 f 高侧阈值≥90 的候选');
  assert.ok(c.recent, '候选应含 recent 段');
  assert.deepStrictEqual(c.recent.windowKeys, ['w0', 'w1']);
  assert.strictEqual(c.recent.nRounds, 10);
  assert.strictEqual(c.recent.dropN, 5);
  assert.strictEqual(c.recent.drop.n, 5);
  assert.strictEqual(c.recent.deltaRoiPt, 75); // recentKeep 75% vs recentBase 0%
  const expectedScore = +(c.deltaRoiPt + c.recent.deltaRoiPt * 2 + c.windowsDropNegative * 0.5 - c.top5Drop * 100 - c.bigWinnerDrop * 5).toFixed(4);
  assert.strictEqual(c.score, expectedScore);
});

check('recent-priority: compare-ab 输出 recent 聚合段', () => {
  const mkPerWindow = (arr) => arr.map(([key, n, wins, pnl, cost]) => ({ key, n, wins, winRatePct: +(wins / n * 100).toFixed(2), pnlBnb: pnl, costBnb: cost, roiPct: +(pnl / cost * 100).toFixed(2) }));
  const ctl = { baseline: {
    overall: { n: 30, wins: 10, winRatePct: 33.33, roiPct: 10, pnlBnb: 1, costBnb: 10 },
    perWindow: mkPerWindow([['w0', 10, 3, 0.2, 2], ['w1', 10, 3, 0.3, 2], ['w2', 10, 4, 0.5, 6]]),
    concentration: { top5: [] }, tradedTokens: [], bigWinnerTokens: [],
  } };
  const trt = { baseline: {
    overall: { n: 30, wins: 12, winRatePct: 40, roiPct: 13, pnlBnb: 1.3, costBnb: 10 },
    perWindow: mkPerWindow([['w0', 10, 4, 0.5, 2], ['w1', 10, 3, 0.4, 2], ['w2', 10, 5, 0.4, 6]]),
    tradedTokens: [], bigWinnerTokens: [],
  } };
  const r = ab.compare(ctl, trt, { errorCount: 0, writeFailCount: 0, gateExceptionCount: 0, buySignalUnmatched: 0 }, { recentWindows: ['w0', 'w1'] });
  assert.deepStrictEqual(r.recent.windowKeys, ['w0', 'w1']);
  assert.strictEqual(r.recent.control.n, 20);
  assert.strictEqual(r.recent.treatment.n, 20);
  // ctl recent roi = (0.2+0.3)/4 = 12.5%; trt = (0.5+0.4)/4 = 22.5% → delta +10
  assert.strictEqual(r.recent.control.roiPct, 12.5);
  assert.strictEqual(r.recent.treatment.roiPct, 22.5);
  assert.strictEqual(r.recent.deltaRoiPt, 10);
  assert.strictEqual(r.recent.improvedWindows, 2); // w0 10%→25% 升、w1 15%→20% 升
  assert.strictEqual(r.recent.maxWindowRoiDropPt, 0);
});

check('recent-priority: decide 近期窗口不达标自动 reject（含用户可配阈值）', () => {
  const mk = (windows) => ({
    type: 'gate_arm',
    mechanism: '臭名钱包在开盘抢筹后砸出，后续缺少真实买盘承接，追进去容易接盘亏损。',
    ab: {
      performed: true,
      overall: { deltaRoiPt: 2.5, deltaWinRatePt: 1.2, treatmentRoiPct: 18.2, volumeDropPct: 10 },
      windows,
      top5Miss: 0, graduationMiss: 0,
      integrity: { errorCount: 0, writeFailCount: 0, gateExceptionCount: 0, buySignalUnmatched: 0 },
    },
  });
  const policy = { allowedTypes: ['gate_arm'], minDeltaRoiPt: 1, minTreatmentRoiPct: 15, minWindowsImproved: 4, maxWindowRoiDropPt: 3, maxTop5Miss: 0, maxGraduationMiss: 0, requireIntegrityZeros: true, maxVolumeDropPct: 50, requireMechanism: true };
  // 4/5 窗改善但近期 w0 退化 2pt（w1 改善）→ recent improved 1/2 <2 → reject
  const p1 = mk([
    { key: 'w0', control: { roiPct: 10 }, treatment: { roiPct: 8 } },
    { key: 'w1', control: { roiPct: 5 }, treatment: { roiPct: 9 } },
    { key: 'w2', control: { roiPct: 10 }, treatment: { roiPct: 12 } },
    { key: 'w3', control: { roiPct: 10 }, treatment: { roiPct: 12 } },
    { key: 'w4', control: { roiPct: 10 }, treatment: { roiPct: 12 } },
  ]);
  const r1 = decide.evaluateProposal(p1, policy);
  assert.strictEqual(r1.decision, 'reject');
  assert.ok(r1.checks.some((c) => c.name === 'recent_windows_improved' && c.pass === false));
  // 近期 1 窗改善 + w1 回落 2pt，阈值 minRecent=1/maxDrop=1.5 → recent_no_collapse 失败 reject
  const p2 = mk([
    { key: 'w0', control: { roiPct: 10 }, treatment: { roiPct: 12 } },
    { key: 'w1', control: { roiPct: 10 }, treatment: { roiPct: 8 } },
    { key: 'w2', control: { roiPct: 10 }, treatment: { roiPct: 12 } },
    { key: 'w3', control: { roiPct: 10 }, treatment: { roiPct: 12 } },
    { key: 'w4', control: { roiPct: 10 }, treatment: { roiPct: 12 } },
  ]);
  const r2 = decide.evaluateProposal(p2, { ...policy, minRecentWindowsImproved: 1, maxRecentWindowRoiDropPt: 1.5 });
  assert.strictEqual(r2.decision, 'reject');
  assert.ok(r2.checks.some((c) => c.name === 'recent_no_collapse' && c.pass === false));
  // 近期两窗均改善且无回落 → 全部通过 land
  const p3 = mk([
    { key: 'w0', control: { roiPct: 5 }, treatment: { roiPct: 8 } },
    { key: 'w1', control: { roiPct: 5 }, treatment: { roiPct: 9 } },
    { key: 'w2', control: { roiPct: 10 }, treatment: { roiPct: 12 } },
    { key: 'w3', control: { roiPct: 10 }, treatment: { roiPct: 12 } },
    { key: 'w4', control: { roiPct: 10 }, treatment: { roiPct: 12 } },
  ]);
  const r3 = decide.evaluateProposal(p3, policy);
  assert.strictEqual(r3.decision, 'land');
});

check('recent-priority: 近窗强、远窗明显弱但满足护栏 → land；远窗太差 → reject', () => {
  const mk = (windows, overall = {}) => ({
    type: 'gate_arm',
    mechanism: '近窗强、远窗弱测试机制：高位派发后缺少承接买盘。',
    ab: {
      performed: true,
      overall: { deltaRoiPt: 0.2, deltaWinRatePt: -0.5, treatmentRoiPct: 16.5, volumeDropPct: 5, ...overall },
      windows,
      top5Miss: 0, graduationMiss: 0,
      integrity: { errorCount: 0, writeFailCount: 0, gateExceptionCount: 0, buySignalUnmatched: 0 },
    },
  });
  const policy = { allowedTypes: ['gate_arm'], minTreatmentRoiPct: 15, maxTop5Miss: 0, maxGraduationMiss: 0, requireIntegrityZeros: true, maxVolumeDropPct: 50, requireMechanism: true };
  // 近窗 w0+5pt/w1+4pt；远窗 w2−4pt/w3−4pt/w4−3pt（明显弱但 maxDrop 4≤6、avg −3.67≥−4）→ land
  const nearStrongFarWeak = mk([
    { key: 'w0', control: { roiPct: 5 }, treatment: { roiPct: 10 } },
    { key: 'w1', control: { roiPct: 5 }, treatment: { roiPct: 9 } },
    { key: 'w2', control: { roiPct: 10 }, treatment: { roiPct: 6 } },
    { key: 'w3', control: { roiPct: 10 }, treatment: { roiPct: 6 } },
    { key: 'w4', control: { roiPct: 10 }, treatment: { roiPct: 7 } },
  ]);
  const r1 = decide.evaluateProposal(nearStrongFarWeak, policy);
  assert.strictEqual(r1.decision, 'land', JSON.stringify(r1));
  assert.ok(r1.checks.some((c) => c.name === 'far_no_collapse' && c.pass === true));
  assert.ok(r1.checks.some((c) => c.name === 'far_avg_not_too_bad' && c.pass === true));
  // 单远窗回落 7pt > 6 → reject
  const farCollapse = mk([
    { key: 'w0', control: { roiPct: 5 }, treatment: { roiPct: 10 } },
    { key: 'w1', control: { roiPct: 5 }, treatment: { roiPct: 9 } },
    { key: 'w2', control: { roiPct: 10 }, treatment: { roiPct: 3 } },
    { key: 'w3', control: { roiPct: 10 }, treatment: { roiPct: 6 } },
    { key: 'w4', control: { roiPct: 10 }, treatment: { roiPct: 5 } },
  ]);
  const r2 = decide.evaluateProposal(farCollapse, policy);
  assert.strictEqual(r2.decision, 'reject');
  assert.ok(r2.checks.some((c) => c.name === 'far_no_collapse' && c.pass === false));
  // maxDrop 5≤6 但远窗平均 −4.67 < −4 → reject
  const farAvgBad = mk([
    { key: 'w0', control: { roiPct: 5 }, treatment: { roiPct: 10 } },
    { key: 'w1', control: { roiPct: 5 }, treatment: { roiPct: 9 } },
    { key: 'w2', control: { roiPct: 10 }, treatment: { roiPct: 5 } },
    { key: 'w3', control: { roiPct: 10 }, treatment: { roiPct: 6 } },
    { key: 'w4', control: { roiPct: 10 }, treatment: { roiPct: 5 } },
  ]);
  const r3 = decide.evaluateProposal(farAvgBad, policy);
  assert.strictEqual(r3.decision, 'reject');
  assert.ok(r3.checks.some((c) => c.name === 'far_avg_not_too_bad' && c.pass === false));
});

check('recent-priority: analyze-sell 输出 recent / byWindow 与自定义近期键', () => {
  const exitAtMs = Date.parse('2026-12-20T00:01:00Z');
  const tick = (sec, price) => ({ t: exitAtMs + sec * 1000, price });
  const mk = (token, windowKey, roiPct, pnl, postTicks) => ({
    token, windowKey, type: 't1', exitLeg: 'legA', entryAtMs: exitAtMs - 60000, exitAtMs,
    entryPrice: 1, avgSellPrice: 1.5, holdingMaxPrice: 1.6, cost: 0.2, pnl, roiPct,
    hasSells: true, tokenLastTickAtMs: null, otherRoundsSameToken: 0, postTicks,
  });
  const out = sell.analyzeSellRounds([
    mk('0xa', 'w0', 50, 0.1, [tick(120, 2.4)]),
    mk('0xb', 'w1', -10, -0.02, []),
    mk('0xc', 'w3', 10, 0.02, [tick(60, 1.6)]),
  ]);
  assert.deepStrictEqual(out.recentWindowKeys, ['w0', 'w1']);
  assert.strictEqual(out.recent.n, 2);
  assert.strictEqual(out.recent.sellFly, 1);
  assert.strictEqual(out.byWindow.length, 3);
  assert.strictEqual(out.byWindow.find((w) => w.windowKey === 'w0').n, 1);
  const custom = sell.analyzeSellRounds([
    mk('0xa', 'w0', 50, 0.1, []),
    mk('0xc', 'w3', 10, 0.02, []),
  ], { recentWindowKeys: ['w3'] });
  assert.strictEqual(custom.recent.n, 1);
  assert.strictEqual(custom.recent.pnlBnb, 0.02);
});

// ───────────────────────── 金狗深入分析（详细拦截原因 + 新形态） ─────────────────────────

check('golden-dog-upgrade: agent / playbook / SKILL / contracts 要求详细原因与 1m/5m K 线形态', () => {
  const agent = fs.readFileSync(path.join(PLUGIN, 'agents/loop-golden-dog-analyst.md'), 'utf8');
  for (const kw of ['golden-block-scan.cjs', 'golden-shape-scan.cjs', 'blockingArmAssessments', 'goldenDogBlockDetails', 'newShapes', 'shapeProfiles', '能不能去掉', '能不能豁免', '前 60 秒', '1m/5m K 线', 'golden-dog-deep-dive.md']) {
    assert.ok(agent.includes(kw), `agent 定义含 ${kw}`);
  }
  const pb = fs.readFileSync(path.join(ROOT, 'docs/agent-playbooks/loop-golden-dog-analyst.md'), 'utf8');
  for (const kw of ['能不能去掉', '能不能豁免', '前 60 秒', '1m/5m K 线', 'golden-shape-scan.cjs', 'D3']) assert.ok(pb.includes(kw), `playbook 含 ${kw}`);
  const skill = fs.readFileSync(path.join(PLUGIN, 'skills/daily/SKILL.md'), 'utf8');
  assert.ok(skill.includes('golden-block-scan.cjs') && skill.includes('golden-shape-scan.cjs'));
  const contracts = fs.readFileSync(path.join(PLUGIN, 'skills/daily/references/agent-contracts.md'), 'utf8');
  assert.ok(contracts.includes('goldenDogBlockDetails') && contracts.includes('blockingArmAssessments') && contracts.includes('newShapes'));
});

check('golden-block-scan: normalizeBlockedSignal + aggregateArmBlocks 逐臂/逐金狗统计', () => {
  const sig = {
    id: 's1', token_address: '0xAAA', token_symbol: 'AAA', created_at: '2026-12-20T00:00:00Z', executed: false,
    metadata: {
      pointType: { type: 'high_hold_retail' },
      signalGate: { legId: 'buy_2_27', triggerNo: 1 },
      gateLayer: { pass: false, primary: { gate: 'fp', code: 'factor_gate_high_hold_60s_band' }, pointType: { type: 'high_hold_retail' } },
      factorCheck: { gates: [
        { id: 'high_hold_60s_band', blocked: true, label: '点位形态·60秒涨幅不在缓慢抬升带', value: '60秒涨幅 98.85%', category: 'entry' },
        { id: 'high_hold_mean180_premium', blocked: true, label: '点位形态·近180秒均价升水过高', value: '升水 40%', category: 'entry' },
        { id: 'other_pass', blocked: false, label: 'ok', value: 'x' },
      ] },
    },
  };
  const sig2 = {
    id: 's2', token_address: '0xbbb', token_symbol: 'BBB', created_at: '2026-12-20T00:01:00Z', executed: false,
    metadata: {
      pointType: { type: 'mm_early_confirm' },
      signalGate: { legId: 'buy_3_29', triggerNo: 1 },
      gateLayer: { pass: false, primary: { gate: 'fp', code: 'factor_gate_mm_early_low_exact_sell' } },
      factorCheck: { gates: [
        { id: 'mm_early_low_exact_sell', blocked: true, label: '参与结构·早买前原数卖回占比过低', value: '卖单原数卖回占比 0%', category: 'participation' },
      ] },
    },
  };
  const n1 = gBlock.normalizeBlockedSignal(sig);
  assert.strictEqual(n1.token, '0xaaa');
  assert.strictEqual(n1.primaryArm, 'high_hold_60s_band');
  assert.strictEqual(n1.blockedCount, 2);
  assert.strictEqual(n1.sole, false);
  assert.strictEqual(n1.blockedGates[0].arm, 'high_hold_60s_band');
  const n2 = gBlock.normalizeBlockedSignal(sig2);
  assert.strictEqual(n2.sole, true);
  assert.strictEqual(n2.primaryArm, 'mm_early_low_exact_sell');
  const goldenMap = new Map([['0xaaa', { symbol: 'AAA', bucket: 'B', maxChangePct: 1390 }], ['0xbbb', { symbol: 'BBB', bucket: 'B', maxChangePct: 1159 }]]);
  const profileMap = new Map([['0xccc', { category: 'wash', max_change_percent: 30 }], ['0xddd', { category: 'low_quality', max_change_percent: 80 }]]);
  // 加一条普通代币被同一臂拦截的信号
  const sig3 = JSON.parse(JSON.stringify(sig));
  sig3.id = 's3'; sig3.token_address = '0xccc'; sig3.token_symbol = 'CCC';
  sig3.metadata.gateLayer.primary.code = 'factor_gate_high_hold_60s_band';
  sig3.metadata.factorCheck.gates = [sig.metadata.factorCheck.gates[0]];
  const agg = gBlock.aggregateArmBlocks([n1, n2, gBlock.normalizeBlockedSignal(sig3)], goldenMap, profileMap);
  assert.strictEqual(agg.blockedSignals, 3);
  const band = agg.arms.find((a) => a.arm === 'high_hold_60s_band');
  assert.strictEqual(band.goldenBlockedTokens, 1);
  assert.strictEqual(band.goldenBlockedSignals, 1);
  assert.strictEqual(band.soleSignals, 1); // sig3 该臂 sole
  assert.strictEqual(band.nonGoldenBlockedTokens, 1);
  assert.strictEqual(band.nonGoldenMaxChangeMedianPct, 30);
  assert.strictEqual(band.goldenExamples[0].symbol, 'AAA');
  const exact = agg.arms.find((a) => a.arm === 'mm_early_low_exact_sell');
  assert.strictEqual(exact.goldenSoleTokens, 1);
  assert.strictEqual(exact.goldenPrimaryTokens, 1);
  assert.strictEqual(agg.goldenTokenBlocks.length, 2);
});

check('golden-shape-scan: 前 60s 指标 / 1m / 5m K 线 / 形态描述', () => {
  const start = Date.parse('2026-12-20T00:00:00Z');
  const rows = [];
  let id = 1;
  const add = (sec, price, bnb, type, sender, bn) => rows.push({
    id: id++, price_bnb: price, block_time: new Date(start + sec * 1000).toISOString(),
    block_number: bn, log_index: id, trade_type: type, bnb_amount: bnb,
    sender_address: sender, trader_address: sender, price_outlier: false,
  });
  // 首 60s：首块 3 钱包买入，随后卖单；价格 0.001 → 0.0015
  add(0, 0.001, 1.0, 'buy', '0xw1', 100);
  add(1, 0.0011, 0.5, 'buy', '0xw2', 100);
  add(2, 0.0012, 0.3, 'buy', '0xw3', 100);
  add(20, 0.0014, 0.2, 'sell', '0xw1', 110);
  add(45, 0.0015, 0.4, 'buy', '0xw4', 120);
  // 1~5 分钟：稳步上涨，1m bar 2~5 连续涨到 0.003
  add(80, 0.0018, 0.5, 'buy', '0xw5', 130);
  add(130, 0.0022, 0.6, 'buy', '0xw6', 140);
  add(190, 0.0026, 0.5, 'buy', '0xw7', 150);
  add(250, 0.0030, 0.5, 'buy', '0xw8', 160);
  // 6 分钟回调到 0.0024（≥20% 回撤），8 分钟再创新高 0.004
  add(360, 0.0024, 0.3, 'sell', '0xw5', 170);
  add(480, 0.0040, 0.8, 'buy', '0xw9', 180);
  // 之后回落
  add(600, 0.0028, 0.4, 'sell', '0xw9', 190);
  const p = gShape.computeShapeProfile(rows, { address: '0xaaa', symbol: 'AAA', bucket: 'B' });
  assert.strictEqual(p.error, undefined);
  assert.strictEqual(p.first60s.trades, 5);
  assert.strictEqual(p.first60s.buyTrades, 4);
  assert.strictEqual(p.first60s.sellTrades, 1);
  assert.strictEqual(p.first60s.wallets, 4);
  assert.strictEqual(p.first60s.blocks, 3);
  assert.strictEqual(p.first60s.firstBlockBuyWallets, 3);
  assert.strictEqual(p.first60s.firstBlockBuyBnb, 1.8);
  assert.strictEqual(p.first60s.changePct, 50);
  assert.strictEqual(p.trend.timeToPeakSec, 480);
  assert.strictEqual(p.trend.maxGainPct, 300);
  assert.strictEqual(p.trend.secondLeg, true);
  assert.strictEqual(p.shape, 'pullback_relaunch');
  assert.ok(p.kline1m.length >= 8);
  assert.ok(p.kline5m.length >= 2);
  assert.ok(p.kline1m[0].trades >= 5);
  assert.ok(p.description.includes('首60s') && p.description.includes('1m K 线') && p.description.includes('5m K 线'));
  // 极小价格（1e-9 量级）不得被小数位四舍五入成 0（否则 K 线涨跌/回撤全失真）
  const tinyBase = Date.parse('2026-12-20T00:00:00Z');
  const tiny = gShape.computeShapeProfile([
    { id: 1, price_bnb: 2e-8, block_time: new Date(tinyBase).toISOString(), block_number: 1, log_index: 1, trade_type: 'buy', bnb_amount: 0.5, sender_address: '0xa' },
    { id: 2, price_bnb: 3e-8, block_time: new Date(tinyBase + 70000).toISOString(), block_number: 10, log_index: 1, trade_type: 'buy', bnb_amount: 0.5, sender_address: '0xb' },
  ], { address: '0xtiny' });
  assert.ok(tiny.first60s.priceStart > 0, 'priceStart 保留有效数字');
  assert.ok(tiny.kline1m[0].open > 0 && tiny.kline1m[0].close > 0, 'K 线价格保留有效数字');
  assert.ok(tiny.kline1m[1].close > tiny.kline1m[0].close, 'K 线价格递增保留真实量级');
  // 空/全 outlier → 明确错误而非编造
  const empty = gShape.computeShapeProfile([{ id: 1, price_bnb: 0.001, block_time: '2026-12-20T00:00:00Z', price_outlier: true, block_number: 1, log_index: 1 }], { address: '0x0' });
  assert.strictEqual(empty.error, 'no_reliable_ticks');
  // 形态分类：首 2 分钟见顶
  assert.strictEqual(gShape.classifyShape({ trades: 10, wallets: 8 }, { timeToPeakSec: 100, secondLeg: false, peakBar1m: 1, maxDrawdownBeforePeakPct: 5, upBarsBeforePeak: 1, downBarsBeforePeak: 0 }), 'instant_spike');
  // 慢热：首 60s 少笔数 + 峰值 >300s
  assert.strictEqual(gShape.classifyShape({ trades: 5, wallets: 4 }, { timeToPeakSec: 500, secondLeg: false, peakBar1m: 8, maxDrawdownBeforePeakPct: 10, upBarsBeforePeak: 2, downBarsBeforePeak: 3 }), 'slow_heat');
});

check('lead-role: 监督员改为团队 Lead（监控/唤起/协调 + Boss 汇报 + 迭代目标）', () => {
  const lead = fs.readFileSync(path.join(PLUGIN, 'agents/loop-lead.md'), 'utf8');
  const leadPb = fs.readFileSync(path.join(ROOT, 'docs/agent-playbooks/loop-lead.md'), 'utf8');
  const skill = fs.readFileSync(path.join(PLUGIN, 'skills/daily/SKILL.md'), 'utf8');
  const contracts = fs.readFileSync(path.join(PLUGIN, 'skills/daily/references/agent-contracts.md'), 'utf8');
  const method = fs.readFileSync(path.join(ROOT, 'docs/链上量化交易方法论.md'), 'utf8');
  for (const kw of ['团队 Lead', '优化交易策略直到达成目标', '监控', '唤起', '协调', '汇报只是你的职责之一', 'w0', '10%', '20%', '瓶颈证据', 'lead/status.json', 'nextDispatches', 'next-strategy.md', 'cardQuota']) {
    assert.ok(lead.includes(kw), `lead agent 含 ${kw}`);
  }
  for (const kw of ['每一个 pointType', '胜率', '收益率', '交易次数', 'w0', '10%', '20%', '瓶颈', 'nextDispatches', '优化交易策略直到达成目标', 'next-strategy.md', 'cardQuota']) {
    assert.ok(skill.includes(kw), `SKILL 含 Lead 目标/协调 ${kw}`);
  }
  assert.ok(contracts.includes('loop-lead 团队 Lead 契约') && contracts.includes('bottleneck'));
  assert.ok(method.includes('团队 Lead') && method.includes('w0 ROI 尽可能达到 10% 以上，理想 20% 以上'));
  assert.ok(method.includes('pointType 改进任务 KPI') && method.includes('w0 ROI` 达到 10% 以上为达标，20% 以上为理想'));
  assert.ok(method.includes('连续多轮') && method.includes('可再次启动下一轮改进'));
  assert.ok(leadPb.includes('瓶颈证据') && leadPb.includes('金狗是事后 ATH 正样本') && leadPb.includes('next-strategy.md'));
  assert.ok(!fs.existsSync(path.join(PLUGIN, 'agents/loop-reporter.md')), '旧 reporter agent 已移除');
});

check('iteration-archive: 每次迭代中间数据与最终报告落项目目录 strategy-loop-runs', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'config.default.json'), 'utf8'));
  assert.strictEqual(cfg.run.stateDir, 'strategy-loop-runs');
  assert.strictEqual(cfg.run.iterationArchive.dir, 'strategy-loop-runs');
  const runState = fs.readFileSync(path.join(PLUGIN, 'scripts/run-state.cjs'), 'utf8');
  assert.ok(runState.includes("'strategy-loop-runs'"));
  const dir = path.join(ROOT, 'strategy-loop-runs');
  assert.ok(fs.existsSync(dir), 'strategy-loop-runs 目录存在');
  assert.ok(fs.existsSync(path.join(dir, 'README.md')), 'strategy-loop-runs/README.md 存在');
  const skill = fs.readFileSync(path.join(PLUGIN, 'skills/daily/SKILL.md'), 'utf8');
  assert.ok(skill.includes('strategy-loop-runs/<runId>/') && skill.includes('项目目录下，进 git'));
});

check('fundamental-criteria: 业务可理解/数据支持/15% ROI 与召回/金狗漏放倾向新类型 写入方法论与 agent', () => {
  const method = fs.readFileSync(path.join(ROOT, 'docs/链上量化交易方法论.md'), 'utf8');
  for (const kw of ['不成立 / 立项的根本判据', '业务上是否容易理解', '数据能不能支持', '15%', '召回数量较多', '倾向于构建新的 pointType']) assert.ok(method.includes(kw), `方法论含 ${kw}`);
  for (const [f, kws] of [
    ['plugins/strategy-loop/agents/loop-golden-dog-analyst.md', ['业务可理解性', '数据支持', '15%', '召回', '根本判据', '能召回 vs 不能召回金狗形态结论']],
    ['plugins/strategy-loop/agents/loop-pointtype-designer.md', ['业务可理解性', '15%', '召回']],
    ['plugins/strategy-loop/agents/loop-onchain-skeptic.md', ['业务可理解性', '15%', '召回']],
    ['plugins/strategy-loop/agents/loop-lead.md', ['业务可理解性', 'shape-viability-evidence.md', '15%']],
  ]) {
    const t = fs.readFileSync(path.join(ROOT, f), 'utf8');
    for (const kw of kws) assert.ok(t.includes(kw), `${f} 含 ${kw}`);
  }
});

check('improvement-loop: 改进点必须续跑审核/实验并产出最终结论表', () => {
  const contracts = fs.readFileSync(path.join(PLUGIN, 'skills/daily/references/agent-contracts.md'), 'utf8');
  const skill = fs.readFileSync(path.join(PLUGIN, 'skills/daily/SKILL.md'), 'utf8');
  const runbook = fs.readFileSync(path.join(PLUGIN, 'skills/daily/references/runbook.md'), 'utf8');
  const reporter = fs.readFileSync(path.join(PLUGIN, 'agents/loop-lead.md'), 'utf8');
  const ptAnalyst = fs.readFileSync(path.join(PLUGIN, 'agents/loop-pointtype-analyst.md'), 'utf8');
  const reporterPb = fs.readFileSync(path.join(ROOT, 'docs/agent-playbooks/loop-lead.md'), 'utf8');
  for (const [name, text, kws] of [
    ['contracts', contracts, ['improvement-points', 'improvement-points.md', 'shouldLandByBusiness', 'dataSupports', 'validationResult', 'engineAB']],
    ['SKILL', skill, ['改进点闭环', 'improvement-points.json', 'improvement-points.md', '业务理解', '数据支持', '验证方式与结果', '能召回的金狗是什么样子']],
    ['runbook', runbook, ['improvement-points.json', 'improvement-points.md', '业务判断', '数据支持', '验证结果']],
    ['reporter', reporter, ['improvement-points.md', '改进点最终结论表']],
    ['pointtype-analyst', ptAnalyst, ['上游改进点审核', 'improvement-points']],
    ['reporter-playbook', reporterPb, ['improvement-points.md', 'shape-viability-evidence.md', '15%']],
  ]) {
    for (const kw of kws) assert.ok(text.includes(kw), `${name} 含 ${kw}`);
  }
});

// ───────────────────────── 2026-12-20：全因子覆盖 + Boss 需求承接 ─────────────────────────

check('pointtype-full-scan: analyze-windows.scanType 覆盖全部因子并给双向最优/排除原因', () => {
  const rounds = [];
  for (let i = 0; i < 20; i++) {
    const recent = i < 10;
    const bad = recent && i < 5;
    const factors = {
      good: bad ? 90 + i : (recent ? i + 1 : 1),
      boolKey: i % 2,
      constKey: 7,
      marketRocketRate30m: i * 1.5,
      highestPriceTimestamp: i,
      gmgnProfileFoo: i * 2,
    };
    if (i < 10) factors.sparse = (i < 5) ? 100 : 10; // 覆盖率 50%：低覆盖但仍纳入审计
    rounds.push({
      windowKey: recent ? (i % 2 ? 'w1' : 'w0') : `w${2 + (i % 3)}`,
      type: 'T', token: `t${i}`, signalId: `s${i}`, ordinal: 1,
      pnl: bad ? -0.15 : 0.15, cost: 0.2, roiPct: bad ? -75 : 75,
      factors,
    });
  }
  const r = analyze.scanType(rounds, { minTypeRounds: 10, minDropRounds: 4, minKeepRounds: 4, maxCandidatesPerType: 10, permutations: 10, permutationTopN: 1, seed: 1, recentWindowKeys: ['w0', 'w1'] });
  assert.ok(r.factorCoverage, '含 factorCoverage');
  assert.strictEqual(r.factorCoverage.totalFactorKeys, 7);
  assert.ok(r.factorCoverage.scannedKeys.includes('good') && r.factorCoverage.scannedKeys.includes('boolKey') && r.factorCoverage.scannedKeys.includes('sparse'));
  assert.ok(r.factorCoverage.scannedKeyCount === 3 && r.factorCoverage.excludedKeyCount === 4);
  const ex = Object.fromEntries(r.factorCoverage.excludedFactors.map((x) => [x.key, x.reason]));
  assert.strictEqual(ex.marketRocketRate30m, 'observation_only');
  assert.strictEqual(ex.highestPriceTimestamp, 'excluded_key');
  assert.strictEqual(ex.gmgnProfileFoo, 'excluded_pattern');
  assert.strictEqual(ex.constKey, 'constant_value');
  assert.ok(Array.isArray(r.factorSummaries) && r.factorSummaries.length === 3, 'factorSummaries 覆盖全部可扫描因子键');
  const sm = Object.fromEntries(r.factorSummaries.map((x) => [x.key, x]));
  assert.ok(sm.good && sm.good.bestLow && sm.good.bestHigh, '每个键含 bestLow/bestHigh');
  assert.ok(sm.good.bestHigh.deltaRoiPt > 0 && sm.good.bestHigh.recent && sm.good.bestHigh.directionEligible === true);
  assert.strictEqual(sm.good.eligibleForTopCandidates, true);
  assert.strictEqual(sm.boolKey.eligibleForTopCandidates, false);
  assert.ok(sm.boolKey.ineligibleReasons.includes('low_variance'));
  assert.ok(sm.boolKey.bestLow || sm.boolKey.bestHigh, '低方差/布尔键仍审计');
  assert.strictEqual(sm.sparse.eligibleForTopCandidates, false);
  assert.ok(sm.sparse.ineligibleReasons.includes('low_coverage'));
  assert.ok(sm.sparse.bestLow || sm.sparse.bestHigh, '低覆盖键仍审计');
  assert.ok(r.candidates.every((c) => c.key === 'good'), 'top candidates 仍只取标准可用键（保持既有候选口径）');
  assert.strictEqual(typeof r.candidatesTotalBeforeLimit, 'number');
  assert.strictEqual(typeof r.candidatesTruncated, 'boolean');
});

check('pointtype-full-scan: agent / playbook / SKILL / contracts / skeptic 要求全因子覆盖与完整改进思路', () => {
  const agent = fs.readFileSync(path.join(PLUGIN, 'agents/loop-pointtype-analyst.md'), 'utf8');
  for (const kw of ['factorCoverage', 'factorSummaries', 'factorReview', 'excludedFactors', 'improvementIdeas', 'directionEligible', '覆盖全部因子', '完整提案所有改进思路', 'thresholdMode=full']) {
    assert.ok(agent.includes(kw), `pointtype-agent 含 ${kw}`);
  }
  const pb = fs.readFileSync(path.join(ROOT, 'docs/agent-playbooks/loop-pointtype-analyst.md'), 'utf8');
  for (const kw of ['factorCoverage', 'factorSummaries', 'factorReview', 'improvementIdeas', '覆盖全部因子', 'candidatesTruncated']) {
    assert.ok(pb.includes(kw), `pointtype-playbook 含 ${kw}`);
  }
  const skill = fs.readFileSync(path.join(PLUGIN, 'skills/daily/SKILL.md'), 'utf8');
  for (const kw of ['factorCoverage', 'factorSummaries', 'factorReview', 'improvementIdeas', '覆盖全部因子']) assert.ok(skill.includes(kw), `SKILL 含 ${kw}`);
  const contracts = fs.readFileSync(path.join(PLUGIN, 'skills/daily/references/agent-contracts.md'), 'utf8');
  for (const kw of ['factorScanCoverage', 'factorReview[]', 'improvementIdeas[]', 'excludedFactors[]']) assert.ok(contracts.includes(kw), `contracts 含 ${kw}`);
  const skeptic = fs.readFileSync(path.join(PLUGIN, 'agents/loop-onchain-skeptic.md'), 'utf8');
  assert.ok(skeptic.includes('factorReview') && skeptic.includes('improvementIdeas'), 'skeptic 审查全因子交付完整性');
});

check('boss-request: SKILL / agents / contracts / config / README 接入 Boss 任意需求（Lead 理解-拆解-协调-验收）', () => {
  const skill = fs.readFileSync(path.join(PLUGIN, 'skills/daily/SKILL.md'), 'utf8');
  for (const kw of ['--request', '--request-file', 'Boss 需求承接', 'boss-request.json', 'boss-request.md', 'boss-acceptance.md', 'restatedGoal', 'successCriteria', 'plan.tasks', 'nextDispatches', '验收']) {
    assert.ok(skill.includes(kw), `SKILL 含 ${kw}`);
  }
  const lead = fs.readFileSync(path.join(PLUGIN, 'agents/loop-lead.md'), 'utf8');
  for (const kw of ['Boss 需求', 'boss-request.json', 'boss-request.md', 'boss-acceptance.md', '理解', '拆解', '分工', '协调', '验收', 'acceptanceCriteria', 'ownerAgent']) {
    assert.ok(lead.includes(kw), `lead 含 ${kw}`);
  }
  const leadPb = fs.readFileSync(path.join(ROOT, 'docs/agent-playbooks/loop-lead.md'), 'utf8');
  for (const kw of ['Boss 需求承接', 'boss-request.json', 'boss-acceptance.md', 'ownerAgent', '验收']) assert.ok(leadPb.includes(kw), `lead-playbook 含 ${kw}`);
  const contracts = fs.readFileSync(path.join(PLUGIN, 'skills/daily/references/agent-contracts.md'), 'utf8');
  for (const kw of ['Boss 需求承接契约', 'lead/boss-request.json', 'lead/boss-request.md', 'lead/boss-acceptance.md', 'restatedGoal', 'successCriteria', 'ownerAgent', 'acceptanceCriteria', 'bossRequests[]']) {
    assert.ok(contracts.includes(kw), `contracts 含 ${kw}`);
  }
  const cfg = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'config.default.json'), 'utf8'));
  assert.strictEqual(cfg.team.bossRequests.enabled, true);
  assert.strictEqual(cfg.team.bossRequests.intakeOwner, 'loop-lead');
  assert.ok(cfg.team.bossRequests.deliverables.includes('lead/boss-request.json'));
  const readme = fs.readFileSync(path.join(PLUGIN, 'README.md'), 'utf8');
  assert.ok(readme.includes('--request') && readme.includes('Boss 需求'));
});

check('skeptic-lenient-policy: 只挡无法解释的趋势；薄样本/未做置换不自动否决；裁决须解释因子/改法/理由', () => {
  const skeptic = fs.readFileSync(path.join(PLUGIN, 'agents/loop-onchain-skeptic.md'), 'utf8');
  for (const kw of ['完全无法解释的数据趋势', '不能因为数据稀疏就挡住', 'factorMeaning', 'changeExplanation', 'reasoning', '不是自动否决', 'approve_for_ab']) {
    assert.ok(skeptic.includes(kw), `skeptic agent 含 ${kw}`);
  }
  const pb = fs.readFileSync(path.join(ROOT, 'docs/agent-playbooks/loop-onchain-skeptic.md'), 'utf8');
  for (const kw of ['完全无法解释的数据趋势', '不是自动否决', 'factorMeaning', 'changeExplanation', 'reasoning']) assert.ok(pb.includes(kw), `skeptic playbook 含 ${kw}`);
  const skill = fs.readFileSync(path.join(PLUGIN, 'skills/daily/SKILL.md'), 'utf8');
  for (const kw of ['因子解释', '改法解释', '完整理由', '因子过滤策略备选表', '不得因数据稀疏']) assert.ok(skill.includes(kw), `SKILL 含 ${kw}`);
  const contracts = fs.readFileSync(path.join(PLUGIN, 'skills/daily/references/agent-contracts.md'), 'utf8');
  for (const kw of ['factorMeaning', 'changeExplanation', 'reasoning', '不是自动否决', '因子过滤策略备选表']) assert.ok(contracts.includes(kw), `contracts 含 ${kw}`);
  const lead = fs.readFileSync(path.join(PLUGIN, 'agents/loop-lead.md'), 'utf8');
  for (const kw of ['因子解释', '改法解释', '完整理由', '因子过滤策略备选表', '宏观归因表']) assert.ok(lead.includes(kw), `lead 含 ${kw}`);
  const leadPb = fs.readFileSync(path.join(ROOT, 'docs/agent-playbooks/loop-lead.md'), 'utf8');
  for (const kw of ['因子含义', '改法含义', 'skeptic 裁决理由', '因子过滤策略备选表', '宏观归因']) assert.ok(leadPb.includes(kw), `lead playbook 含 ${kw}`);
  const ps = fs.readFileSync(path.join(PLUGIN, 'skills/daily/references/proposal-schema.md'), 'utf8');
  for (const kw of ['factorMeaning', 'changeExplanation', 'reasoning']) assert.ok(ps.includes(kw), `proposal-schema 含 ${kw}`);
});

check('proposal-semantics: 提案=待验证设想、未 reject 必须实现并 A/B（最终上线 Boss 决策）；报告含 pointType 交易理念与金狗误伤提案', () => {
  const skill = fs.readFileSync(path.join(PLUGIN, 'skills/daily/SKILL.md'), 'utf8');
  for (const kw of ['提案 = 待验证的改进设想', '五窗引擎 A/B 是验证任何改进思路是否可接受的必经之路', '最终上线实盘与否、上线哪些由 Boss', '金狗误伤分析专节', '交易理念与数据情况', '误伤修改提案与数据验证']) assert.ok(skill.includes(kw), `SKILL 含 ${kw}`);
  const contracts = fs.readFileSync(path.join(PLUGIN, 'skills/daily/references/agent-contracts.md'), 'utf8');
  for (const kw of ['提案语义', '不是最终否决', '必经之路', '最终上线实盘与否/上线哪些由 Boss 决策', '交易理念与数据情况']) assert.ok(contracts.includes(kw), `contracts 含 ${kw}`);
  const lead = fs.readFileSync(path.join(PLUGIN, 'agents/loop-lead.md'), 'utf8');
  for (const kw of ['交易理念', '金狗误伤分析专节', '误伤修改提案', '所有未被 reject 的提案都要继续实现并跑五窗 A/B']) assert.ok(lead.includes(kw), `lead 含 ${kw}`);
  const leadPb = fs.readFileSync(path.join(ROOT, 'docs/agent-playbooks/loop-lead.md'), 'utf8');
  for (const kw of ['提案语义与 A/B 必经之路', '交易理念', '误伤分析专节', '数据验证']) assert.ok(leadPb.includes(kw), `lead playbook 含 ${kw}`);
});

check('live-supervisor: FIFO 回合归因 / 已平仓损失票检测 / 去重 / case packet / 告警消息', () => {
  const sup = require(path.join(P, 'live-supervisor.cjs'));
  const bus = require(path.join(P, 'team-bus.cjs'));
  const T0 = Date.parse('2026-12-22T11:41:37Z');
  const iso = (sec) => new Date(T0 + sec * 1000).toISOString();
  const tokA = '0xaaaa000000000000000000000000000000000001';
  const tokB = '0xbbbb000000000000000000000000000000000002';
  const tokC = '0xcccc000000000000000000000000000000000003';
  const trades = [
    // 赢家：买 0.004 → 卖 0.005
    { id: 'buy-a1', token_address: tokA, token_symbol: 'WIN', trade_direction: 'buy', trade_status: 'success', input_amount: 0.004, output_amount: 1000, created_at: iso(0), executed_at: iso(1), signal_id: 'sig-a1', metadata: { pointType: { type: 'market_maker_regular_pit' }, cardTrade: { cards: 4 } } },
    { id: 'sell-a1', token_address: tokA, token_symbol: 'WIN', trade_direction: 'sell', trade_status: 'success', input_amount: 1000, output_amount: 0.005, created_at: iso(10), executed_at: iso(11), signal_id: 'sig-a2', metadata: { sellPercentage: 100 } },
    // 损失票：买 0.004 → 卖 0.002（-50%）
    { id: 'buy-b2', token_address: tokB, token_symbol: 'LOSE', trade_direction: 'buy', trade_status: 'success', input_amount: 0.004, output_amount: 500, created_at: iso(60), executed_at: iso(61), signal_id: 'sig-b1', metadata: { pointType: { type: 'mm_early_confirm' } } },
    { id: 'sell-b2', token_address: tokB, token_symbol: 'LOSE', trade_direction: 'sell', trade_status: 'success', input_amount: 500, output_amount: 0.002, created_at: iso(90), executed_at: iso(91), signal_id: 'sig-b2', metadata: { sellPercentage: 100 } },
    // 未平仓（部分卖出亏损，但未 closed）：不报损失票
    { id: 'buy-c3', token_address: tokC, token_symbol: 'OPEN', trade_direction: 'buy', trade_status: 'success', input_amount: 0.004, output_amount: 1000, created_at: iso(120), executed_at: iso(121), metadata: {} },
    { id: 'sell-c3', token_address: tokC, token_symbol: 'OPEN', trade_direction: 'sell', trade_status: 'success', input_amount: 400, output_amount: 0.001, created_at: iso(150), executed_at: iso(151), metadata: {} },
    // 失败成交：不参与 PnL
    { id: 'fail-1', token_address: tokB, token_symbol: 'LOSE', trade_direction: 'buy', trade_status: 'failed', input_amount: 0.004, output_amount: 100, created_at: iso(70), metadata: {} },
  ];
  const analysis = sup.analyzeTrades(trades);
  assert.strictEqual(analysis.totals.successTradeCount, 6);
  assert.strictEqual(analysis.totals.failedTradeCount, 1);
  assert.strictEqual(analysis.totals.tokenCount, 3);
  assert.strictEqual(analysis.totals.roundCount, 3);
  assert.strictEqual(analysis.totals.closedRoundCount, 2);
  assert.strictEqual(analysis.totals.openRoundCount, 1);
  assert.strictEqual(analysis.totals.winRoundCount, 1);
  assert.strictEqual(analysis.totals.lossRoundCount, 1);
  const tkB = analysis.tokens.find((t) => t.token === tokB);
  assert.ok(tkB, 'token B present');
  const rB = tkB.rounds[0];
  assert.strictEqual(rB.closed, true);
  assert.ok(Math.abs(rB.pnlBnb - (-0.002)) < 1e-12, `pnl -0.002 got ${rB.pnlBnb}`);
  assert.ok(Math.abs(rB.roiPct - (-50)) < 1e-9, `roi -50 got ${rB.roiPct}`);
  assert.strictEqual(rB.holdSec, 30);
  const tkC = analysis.tokens.find((t) => t.token === tokC);
  assert.strictEqual(tkC.rounds[0].closed, false);
  assert.ok(Math.abs(tkC.rounds[0].remainingTokens - 600) < 1e-9, 'remaining tokens 600');

  const detected = sup.detectLossCases(trades, { expId: '0c8186f7-f3e1-424d-a47a-9c7b7ee59785' });
  assert.strictEqual(detected.lossCases.length, 1);
  assert.strictEqual(detected.newCases.length, 1);
  const c = detected.newCases[0];
  assert.strictEqual(c.token, tokB);
  assert.strictEqual(c.symbol, 'LOSE');
  assert.strictEqual(c.caseKey, 'loss-0c8186f7-0xbbbb0000-buyb2');
  // 去重：seen 含 caseKey 后不再是新 Case，但仍计入 lossCases
  const detected2 = sup.detectLossCases(trades, {
    expId: '0c8186f7-f3e1-424d-a47a-9c7b7ee59785',
    seen: { [c.caseKey]: { notifiedAt: 'x' } },
  });
  assert.strictEqual(detected2.lossCases.length, 1);
  assert.strictEqual(detected2.newCases.length, 0);
  // 阈值过滤
  const detected3 = sup.detectLossCases(trades, { expId: 'e', lossMinBnb: 0.003 });
  assert.strictEqual(detected3.lossCases.length, 0);
  const detected4 = sup.detectLossCases(trades, { expId: 'e', lossMinPct: 60 });
  assert.strictEqual(detected4.lossCases.length, 0);

  const packet = sup.buildCasePacket({
    expId: '0c8186f7-f3e1-424d-a47a-9c7b7ee59785', token: c.token, symbol: c.symbol,
    round: c.round, tokenSummary: c.tokenSummary, caseKey: c.caseKey,
    detectedAt: iso(200), thresholds: detected.thresholds, runDir: '/tmp/sup-run',
  });
  assert.strictEqual(packet.kind, 'live_loss_case');
  assert.strictEqual(packet.status, 'detected');
  assert.strictEqual(packet.caseRef.origin, 'live_supervision');
  assert.ok(packet.caseRef.sourceUrl.includes('0c8186f7-f3e1-424d-a47a-9c7b7ee59785') && packet.caseRef.sourceUrl.includes(tokB));
  assert.strictEqual(packet.requiredFlow.fullLoopRequired, true);
  assert.ok(packet.requiredFlow.requiredAnswers.includes('participationAssessment') && packet.requiredFlow.requiredAnswers.includes('pricePointAssessment'));
  assert.strictEqual(packet.lifecycle.length, 1);
  assert.strictEqual(packet.lifecycle[0].status, 'detected');
  assert.strictEqual(packet.round.buyTrade.pointType, 'mm_early_confirm');
  assert.ok(Math.abs(packet.loss.pnlBnb - (-0.002)) < 1e-12);

  const msgCase = sup.buildAlertMessage(packet, 'loop-case-analyst', { runId: 'live-supervision-0c8186f7' });
  assert.strictEqual(msgCase.type, 'loss_case_alert');
  assert.strictEqual(msgCase.priority, 'high');
  assert.strictEqual(msgCase.from, 'loop-live-supervisor');
  assert.strictEqual(msgCase.to, 'loop-case-analyst');
  assert.ok(msgCase.id.startsWith('msg-loss-0c8186f7'));
  assert.ok(msgCase.body.includes('case-inspect') && msgCase.body.includes('闭环'));
  assert.ok(msgCase.subject.includes('LOSE') && msgCase.subject.includes('-0.002000'));
  const msgLead = sup.buildAlertMessage(packet, 'loop-lead', { runId: 'live-supervision-0c8186f7' });
  assert.ok(msgLead.body.includes('Boss') && msgLead.body.includes('A/B'));
  assert.ok(bus.MESSAGE_TYPES.includes('loss_case_alert'), 'team-bus 接受 loss_case_alert');

  // 消息总线实发（临时目录，零 DB 零网络）
  const os = require('os');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-sup-test-'));
  try {
    bus.init(tmpDir);
    const sent = bus.sendMessage(tmpDir, { ...msgCase, payload: { kind: 'live_loss_case', caseKey: c.caseKey } });
    assert.strictEqual(sent.type, 'loss_case_alert');
    const inbox = bus.readInbox(tmpDir, 'loop-case-analyst');
    assert.strictEqual(inbox.count, 1);
    assert.strictEqual(inbox.messages[0].id, msgCase.id);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  const args = sup.parseArgs(['--loop', '--interval-sec', '120', '--run-dir', '/tmp/x', '--loss-min-bnb', '0.001', '--notify-targets', 'loop-case-analyst,loop-lead']);
  assert.strictEqual(args.loop, true);
  assert.strictEqual(args.intervalSec, 120);
  assert.strictEqual(args.lossMinBnb, 0.001);
  assert.deepStrictEqual(args.notifyTargets, ['loop-case-analyst', 'loop-lead']);
  assert.throws(() => sup.parseArgs(['--once', '--loop']), /不能同时/);
});

check('live-supervision: 配置/SKILL/契约/agent/playbook 接线一致', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'config.default.json'), 'utf8'));
  const ls = cfg.team.liveSupervisor;
  assert.ok(ls && ls.enabled === true && ls.pollIntervalSec === 1200);
  assert.strictEqual(ls.notifyMessageType, 'loss_case_alert');
  assert.ok(ls.notifyTargets.includes('loop-case-analyst') && ls.notifyTargets.includes('loop-lead'));
  assert.strictEqual(ls.requireFullLoop, true);
  assert.strictEqual(cfg.team.optionalAgents.liveSupervisor.agent, 'loop-live-supervisor');
  const task = cfg.team.taskTypes.liveSupervision;
  assert.ok(task && task.id === 'live_supervision' && task.ownerAgent === 'loop-live-supervisor');
  assert.strictEqual(task.coordinatorAgent, 'loop-lead');
  assert.strictEqual(task.analysisAgent, 'loop-case-analyst');
  assert.ok(cfg.team.communication.messageTypes.includes('loss_case_alert'));
  const skill = fs.readFileSync(path.join(PLUGIN, 'skills/daily/SKILL.md'), 'utf8');
  for (const kw of ['loop-live-supervisor', 'live_supervision', 'loss_case_alert', 'live-supervisor.cjs', '实盘监督与损失票闭环', 'supervisor/cases/<caseKey>.json']) {
    assert.ok(skill.includes(kw), `SKILL 含 ${kw}`);
  }
  const contracts = fs.readFileSync(path.join(PLUGIN, 'skills/daily/references/agent-contracts.md'), 'utf8');
  for (const kw of ['loop-live-supervisor', 'loss_case_alert', '实盘监督与损失票闭环契约', 'supervisor/cases/<caseKey>.json', 'lifecycle']) {
    assert.ok(contracts.includes(kw), `contracts 含 ${kw}`);
  }
  const supAgent = fs.readFileSync(path.join(PLUGIN, 'agents/loop-live-supervisor.md'), 'utf8');
  for (const kw of ['实盘监督员', 'loss_case_alert', 'loop-case-analyst', 'loop-lead', 'case-inspect', 'git 写']) {
    assert.ok(supAgent.includes(kw), `supervisor agent 含 ${kw}`);
  }
  const supPb = fs.readFileSync(path.join(ROOT, 'docs/agent-playbooks/loop-live-supervisor.md'), 'utf8');
  for (const kw of ['live-supervisor.cjs', '--loop', 'loss_case_alert', 'FIFO', 'supervisor/cases', 'lifecycle']) {
    assert.ok(supPb.includes(kw), `supervisor playbook 含 ${kw}`);
  }
  const flow = fs.readFileSync(path.join(ROOT, 'docs/agent-playbooks/flow-live-supervision.md'), 'utf8');
  for (const kw of ['loss_case_alert', 'loop-case-analyst', 'loop-lead', 'Boss', '五窗 A/B', '必须支付成本']) {
    assert.ok(flow.includes(kw), `flow-live-supervision 含 ${kw}`);
  }
  const caseAgent = fs.readFileSync(path.join(PLUGIN, 'agents/loop-case-analyst.md'), 'utf8');
  assert.ok(caseAgent.includes('loss_case_alert') && caseAgent.includes('端到端闭环'), 'case-analyst agent 接入实盘损失票闭环');
  const leadAgent = fs.readFileSync(path.join(PLUGIN, 'agents/loop-lead.md'), 'utf8');
  assert.ok(leadAgent.includes('loss_case_alert') && leadAgent.includes('live_supervision'), 'lead agent 接入实盘监督协调');
  const readme = fs.readFileSync(path.join(PLUGIN, 'README.md'), 'utf8');
  assert.ok(readme.includes('loop-live-supervisor') && readme.includes('live-supervisor.cjs'));
});

if (failed > 0) {
  console.error(`\n${failed} 项失败`);
  process.exit(1);
}
console.log('\nALL PASS');
