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

let failed = 0;
function check(name, fn) {
  try { fn(); console.log(`ok - ${name}`); }
  catch (e) { failed++; console.error(`FAIL - ${name}: ${e.stack || e.message}`); }
}

const EXPECTED_AGENTS = [
  'loop-backtest-runner', 'loop-live-ops', 'loop-golden-dog-analyst', 'loop-pointtype-analyst',
  'loop-pointtype-designer', 'loop-sell-analyst', 'loop-market-regime-analyst',
  'loop-onchain-skeptic', 'loop-reporter',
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

check('agents: 9 个定义文件存在、frontmatter 合法、playbook 链接存在', () => {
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
    if (name === 'loop-reporter') {
      assert.ok(tools.includes('Edit'), 'reporter 可编辑 playbook/backlog');
    } else {
      assert.ok(!tools.includes('Edit'), `${name}: 分析/执行类不授予 Edit`);
    }
  }
  for (const f of ['README.md', 'loop-backtest-runner.md', 'loop-live-ops.md', 'loop-golden-dog-analyst.md',
    'loop-pointtype-analyst.md', 'loop-pointtype-designer.md', 'loop-sell-analyst.md',
    'loop-market-regime-analyst.md', 'loop-onchain-skeptic.md', 'loop-reporter.md']) {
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
    'loop-backtest-runner', 'loop-golden-dog-analyst', 'loop-onchain-skeptic',
    'loop-pointtype-analyst', 'loop-reporter',
  ].sort());
  assert.strictEqual(cfg.team.skeptic.required, true);
  assert.strictEqual(cfg.team.codePackage.notPushed, true);
  assert.strictEqual(cfg.team.liveOps.autoExecute, false);
  assert.strictEqual(cfg.autoDecision.autoRestartLive, false);
  const pj = JSON.parse(fs.readFileSync(path.join(PLUGIN, '.claude-plugin/plugin.json'), 'utf8'));
  assert.strictEqual(pj.version, '0.2.1');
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
  const skill = fs.readFileSync(path.join(PLUGIN, 'skills/daily/SKILL.md'), 'utf8');
  const contracts = fs.readFileSync(path.join(PLUGIN, 'skills/daily/references/agent-contracts.md'), 'utf8');
  assert.ok(skill.includes('近期窗口优先'));
  assert.ok(contracts.includes('近期窗口优先') && contracts.includes('recent_window_regression'));
  for (const name of ['loop-pointtype-analyst', 'loop-onchain-skeptic', 'loop-reporter', 'loop-sell-analyst', 'loop-golden-dog-analyst']) {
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

if (failed > 0) {
  console.error(`\n${failed} 项失败`);
  process.exit(1);
}
console.log('\nALL PASS');
