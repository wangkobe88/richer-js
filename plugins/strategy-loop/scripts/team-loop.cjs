#!/usr/bin/env node
'use strict';
/**
 * strategy-loop Agent Team 自治迭代循环状态机（零 DB 零网络，v0.2.13）。
 *
 * Lead 用它做“持续迭代直到最终结论”的机器可读账本：
 *   - 读 proposals/*.json / skeptic/*.json / ab 产物 / proposal.ab / state.json / team 消息；
 *   - 计算每个提案的下一步动作（skeptic_pre_ab / approve_for_ab / implement_and_ab / run_ab /
 *     skeptic_post_ab / decide_landing / rework_and_resubmit / rework_and_reab 等）；
 *   - 维护 iteration/rounds、unresolved、bottleneck、convergence、finalConclusion；
 *   - 供 Lead 在消息总线循环中每次醒来调用：按 nextActions 派发消息/Agent，直到 converged。
 *
 * CLI：
 *   node team-loop.cjs init --run-dir <RUN_DIR> --run-id <id> [--mode interactive|auto|propose] [--max-iterations N]
 *   node team-loop.cjs tick --run-dir <RUN_DIR> [--json]
 *   node team-loop.cjs new-round --run-dir <RUN_DIR> --note "<本轮说明>"
 *   node team-loop.cjs backlog --run-dir <RUN_DIR> --proposal-id <id[,id...]> --note "<留待下轮>"
 *   node team-loop.cjs set-bottleneck --run-dir <RUN_DIR> (--evidence-file <json|-> | --evidence "<文本>")
 *   node team-loop.cjs set-final --run-dir <RUN_DIR> --conclusion "<最终结论>" [--status converged|needs_boss|blocked]
 *   node team-loop.cjs converged --run-dir <RUN_DIR>   # exit 0=已收敛，1=未收敛
 *   node team-loop.cjs status --run-dir <RUN_DIR>
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SCHEMA_VERSION = 1;
const TERMINAL = Object.freeze(['landed', 'land_rejected', 'user_rejected', 'abandoned']);
const DEFAULT_MAX_ITERATIONS = 10;

function loopFile(runDir) { return path.join(runDir, 'team', 'loop.json'); }
function atomicWriteJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n');
  fs.renameSync(tmp, file);
}
function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function ensureLoop(runDir, opts = {}) {
  const file = loopFile(runDir);
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  return initLoop(runDir, opts);
}

function initLoop(runDir, opts = {}) {
  if (!runDir) throw new Error('runDir 必填');
  let cfg = {};
  try {
    cfg = require('./config.cjs').loadMergedConfig({ configFile: opts.configFile });
  } catch (_) { cfg = {}; }
  const auto = (cfg.team && cfg.team.autonomousLoop) || {};
  const maxIterations = opts.maxIterations != null
    ? Number(opts.maxIterations)
    : (auto.maxIterationsPerRun != null ? Number(auto.maxIterationsPerRun) : DEFAULT_MAX_ITERATIONS);
  const now = new Date().toISOString();
  const state = {
    schemaVersion: SCHEMA_VERSION,
    agent: 'loop-lead',
    runId: opts.runId || path.basename(runDir),
    mode: opts.mode || 'interactive',
    createdAt: now,
    updatedAt: now,
    status: 'running',
    iteration: { current: 1, max: maxIterations, startedAt: now },
    rounds: [{ round: 1, startedAt: now, note: opts.note || 'initial' }],
    participants: Array.isArray(auto.participants) ? auto.participants : [
      'loop-lead', 'loop-ab-executor', 'loop-backtest-runner', 'loop-onchain-skeptic',
      'loop-pointtype-analyst', 'loop-pointtype-injury-analyst', 'loop-golden-dog-analyst',
      'loop-sell-analyst', 'loop-market-regime-analyst', 'loop-case-analyst', 'loop-live-supervisor', 'Boss',
    ],
    autoApproveForAb: auto.autoApproveForAb !== false,
    proposals: [],
    backlog: [],
    nextActions: [],
    unresolved: [],
    bottlenecks: [],
    bottleneck: { reached: false, evidence: [] },
    decisionsNeeded: [],
    convergence: { converged: false, reason: null },
    finalConclusion: null,
  };
  atomicWriteJson(loopFile(runDir), state);
  return state;
}

function loadProposals(runDir) {
  const dir = path.join(runDir, 'proposals');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()
    .map((f) => {
      try { return { file: path.join(dir, f), data: JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) }; }
      catch (_) { return null; }
    }).filter(Boolean);
}

function probeSkeptic(runDir, proposalId, stage) {
  const suffix = stage === 'post_ab' ? '-post' : '';
  const file = path.join(runDir, 'skeptic', `${proposalId}${suffix}.json`);
  return fs.existsSync(file) ? readJson(file, null) : null;
}

function probeAb(runDir, p) {
  if (p.ab && p.ab.performed === true) return p.ab;
  const f = path.join(runDir, 'ab', `${p.id}.json`);
  if (fs.existsSync(f)) {
    try {
      const j = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (j && (j.performed === true || j.overall || j.ab)) return j.ab || j;
    } catch (_) { /* ignore */ }
  }
  return null;
}

function ownerOfProposal(p) {
  if (p.source === 'sell_side') return 'loop-sell-analyst';
  if (p.source === 'golden_dog_miss') return 'loop-golden-dog-analyst';
  if (p.source === 'factor_filter') return 'loop-pointtype-analyst';
  if (p.source === 'case_analysis') return 'loop-case-analyst';
  return 'loop-lead';
}

function action(proposalId, actor, type, reason, extra = {}) {
  return { proposalId, actor, type, reason, messageType: extra.messageType || null, ...extra };
}

function collectProposals(runDir, loopState, opts = {}) {
  const out = [];
  for (const { data: p } of loadProposals(runDir)) {
    const pre = (p.skepticVerdict && p.skepticVerdict.stage === 'pre_ab') ? p.skepticVerdict : probeSkeptic(runDir, p.id, 'pre_ab');
    const post = (p.skepticPostAb && p.skepticPostAb.stage === 'post_ab') ? p.skepticPostAb : probeSkeptic(runDir, p.id, 'post_ab');
    const ab = probeAb(runDir, p);
    const summary = {
      id: p.id,
      title: p.title || '',
      source: p.source || null,
      type: p.type || null,
      targetType: p.targetType || null,
      status: p.status,
      terminal: TERMINAL.includes(p.status) || (p.status === 'skeptic_rejected' && pre && pre.verdict === 'reject'),
      hasPreAb: !!pre,
      preAbVerdict: pre ? pre.verdict : null,
      hasPackage: !!(p.package && p.package.commit),
      packageCommit: p.package ? p.package.commit : null,
      hasAb: !!ab,
      abSummary: ab && ab.overall ? {
        deltaRoiPt: ab.overall.deltaRoiPt,
        treatmentRoiPct: ab.overall.treatmentRoiPct,
        deltaWinRatePt: ab.overall.deltaWinRatePt,
        recentDeltaRoiPt: ab.recent ? ab.recent.deltaRoiPt : null,
        recentImprovedWindows: ab.recent ? ab.recent.improvedWindows : null,
        volumeDropPct: ab.overall.volumeDropPct,
      } : null,
      hasPostAb: !!post,
      postAbVerdict: post ? post.verdict : null,
    };
    out.push({ proposal: p, pre, post, ab, summary });
  }
  return out;
}

function computeActions(items, loopState, opts = {}) {
  const actions = [];
  const decisionsNeeded = [];
  const backlogIds = new Set((loopState.backlog || []).map((b) => (typeof b === 'string' ? b : b.proposalId)));
  for (const it of items) {
    const { proposal: p, pre, post, ab, summary } = it;
    if (summary.terminal) continue;
    if (backlogIds.has(p.id)) continue;
    if (p.status === 'proposed') {
      if (!pre) {
        actions.push(action(p.id, 'loop-onchain-skeptic', 'skeptic_pre_ab', '提案等待 pre_ab 审查', { messageType: 'review_request', stage: 'pre_ab' }));
      } else {
        actions.push(action(p.id, 'loop-lead', 'apply_pre_ab', `应用 pre_ab 裁决 ${pre.verdict} 到提案状态机`));
      }
    } else if (p.status === 'skeptic_rejected') {
      if (pre && pre.verdict === 'revise') {
        actions.push(action(p.id, ownerOfProposal(p), 'rework_and_resubmit', `按 skeptic requiredChanges 修订后重送 pre_ab（${(pre.requiredChanges || []).length} 项）`, { messageType: 'rework_request', requiredChanges: pre.requiredChanges || [] }));
      }
    } else if (p.status === 'skeptic_passed') {
      if (loopState.autoApproveForAb) {
        actions.push(action(p.id, 'loop-lead', 'approve_for_ab', '按用户裁定（A/B 为验证必经之路）自动推进为 user_approved；最终上线实盘仍由 Boss 决策'));
      } else {
        actions.push(action(p.id, 'Boss', 'needs_boss_approval', '等待 Boss 批准进入 A/B', { messageType: 'escalation' }));
      }
    } else if (p.status === 'user_approved') {
      if (!summary.hasPackage) {
        actions.push(action(p.id, 'loop-ab-executor', 'implement_and_ab', '实现单变量分支并启动五窗 A/B', { messageType: 'implement_request' }));
      } else if (!summary.hasAb) {
        actions.push(action(p.id, 'loop-ab-executor', 'run_ab', '分支已实现，启动五窗 A/B', { messageType: 'ab_request' }));
      }
    } else if (p.status === 'implemented') {
      if (!summary.hasAb) {
        actions.push(action(p.id, 'loop-ab-executor', 'run_ab', '已实现但缺 A/B 结果，启动五窗 A/B', { messageType: 'ab_request' }));
      } else {
        actions.push(action(p.id, 'loop-lead', 'record_ab_done', 'A/B 结果已就绪，将 ab 写入提案并推进 ab_done'));
      }
    } else if (p.status === 'ab_done') {
      if (!post) {
        actions.push(action(p.id, 'loop-onchain-skeptic', 'skeptic_post_ab', 'A/B 完成，等待 post_ab 终审', { messageType: 'review_request', stage: 'post_ab' }));
      } else if (!(p.skepticPostAb && p.skepticPostAb.stage === 'post_ab')) {
        actions.push(action(p.id, 'loop-lead', 'apply_post_ab', `应用 post_ab 裁决 ${post.verdict} 到提案`));
      } else if (post.verdict === 'approve_land') {
        actions.push(action(p.id, 'loop-lead', 'decide_landing', 'post_ab approve_land：按模式落定或交 Boss 裁定（实盘上线由 Boss 决策）'));
      } else if (post.verdict === 'revise') {
        actions.push(action(p.id, 'loop-ab-executor', 'rework_and_reab', 'post_ab revise：按 requiredChanges 修改并重跑 A/B；Lead/executor 先 transition --to user_approved --patch 清空旧 ab/skepticPostAb 后重新走实现→A/B→post_ab', { messageType: 'rework_request', requiredChanges: post.requiredChanges || [], reopenTo: 'user_approved' }));
      } else if (post.verdict === 'reject') {
        actions.push(action(p.id, 'loop-lead', 'record_land_rejected', 'post_ab reject：记录否决/保持未落定'));
      }
    }
  }
  return { actions, decisionsNeeded };
}

function tick(runDir, opts = {}) {
  if (!runDir) throw new Error('runDir 必填');
  const state = ensureLoop(runDir, opts);
  const items = collectProposals(runDir, state, opts);
  const { actions, decisionsNeeded } = computeActions(items, state, opts);
  const backlogIds = new Set((state.backlog || []).map((b) => (typeof b === 'string' ? b : b.proposalId)));
  const unresolved = items.filter((it) => !it.summary.terminal && !backlogIds.has(it.summary.id)).map((it) => it.summary.id);
  const now = new Date().toISOString();
  state.updatedAt = now;
  state.proposals = items.map((it) => it.summary);
  state.nextActions = actions;
  state.unresolved = unresolved;
  state.decisionsNeeded = decisionsNeeded;
  state.lastTickAt = now;

  const maxReached = state.iteration.current > state.iteration.max;
  let converged = false;
  let reason = null;
  if (state.finalConclusion && state.finalConclusion.text) {
    converged = true;
    reason = state.finalConclusion.status || 'final_conclusion';
  } else if (actions.length === 0 && unresolved.length === 0 && items.length > 0) {
    converged = true;
    reason = 'all_proposals_terminal';
  } else if (actions.length === 0 && state.bottleneck && state.bottleneck.reached) {
    converged = true;
    reason = 'bottleneck_reached';
  }
  if (maxReached && !converged) {
    state.status = 'stopped_max_iterations';
    reason = 'max_iterations_reached';
  } else if (converged) {
    state.status = 'converged';
  } else if (actions.some((a) => a.type === 'needs_boss_approval' || a.type === 'decide_landing')) {
    state.status = 'running_or_waiting_boss';
  } else {
    state.status = 'running';
  }
  state.convergence = { converged, reason, unresolved, pendingActions: actions.length, maxIterationsReached: maxReached };
  atomicWriteJson(loopFile(runDir), state);
  return state;
}

function newRound(runDir, note) {
  const state = ensureLoop(runDir);
  state.iteration.current += 1;
  const now = new Date().toISOString();
  state.rounds = state.rounds || [];
  const prevFinal = state.finalConclusion ? { text: state.finalConclusion.text, status: state.finalConclusion.status, recordedAt: state.finalConclusion.recordedAt } : null;
  state.rounds.push({ round: state.iteration.current, startedAt: now, note: note || '', previousFinalConclusion: prevFinal });
  state.updatedAt = now;
  state.status = 'running';
  // 新一轮开始必须清空上一轮 finalConclusion，否则 tick 会因旧结论继续保持 converged
  state.finalConclusion = null;
  state.convergence = { converged: false, reason: null };
  atomicWriteJson(loopFile(runDir), state);
  return state;
}

function markBacklog(runDir, proposalIds, note = '') {
  const state = ensureLoop(runDir);
  const ids = Array.isArray(proposalIds) ? proposalIds : [proposalIds];
  state.backlog = state.backlog || [];
  const now = new Date().toISOString();
  for (const id of ids) {
    if (!id) continue;
    const existing = state.backlog.find((b) => (typeof b === 'string' ? b : b.proposalId) === id);
    if (existing) { if (typeof existing === 'object') existing.note = note || existing.note; }
    else state.backlog.push({ proposalId: id, note, recordedAt: now });
  }
  state.updatedAt = now;
  atomicWriteJson(loopFile(runDir), state);
  return state;
}

function setBottleneck(runDir, { reached = true, evidence = [] } = {}) {
  const state = ensureLoop(runDir);
  const list = Array.isArray(evidence) ? evidence : [String(evidence)];
  state.bottleneck = { reached: !!reached, evidence: list, recordedAt: new Date().toISOString() };
  state.updatedAt = new Date().toISOString();
  atomicWriteJson(loopFile(runDir), state);
  return state;
}

function setFinal(runDir, { conclusion, status = 'converged' } = {}) {
  if (!conclusion) throw new Error('conclusion 必填');
  const state = ensureLoop(runDir);
  state.finalConclusion = { text: String(conclusion), status, recordedAt: new Date().toISOString() };
  state.status = status;
  state.updatedAt = new Date().toISOString();
  atomicWriteJson(loopFile(runDir), state);
  return state;
}

function isConverged(runDir, opts = {}) {
  const state = tick(runDir, opts);
  return { converged: !!(state.convergence && state.convergence.converged), status: state.status, reason: state.convergence && state.convergence.reason, unresolved: state.unresolved, pendingActions: state.nextActions.length };
}

// ── CLI ──
function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[key] = true;
      else { out[key] = next; i++; }
    } else out._.push(a);
  }
  return out;
}
function req(args, key) {
  if (args[key] == null || args[key] === true) throw new Error(`缺少参数 --${key}`);
  return args[key];
}
function main(argv) {
  const cmd = argv[0];
  const args = parseArgs(argv.slice(1));
  if (cmd === 'init') {
    console.log(JSON.stringify(initLoop(req(args, 'run-dir'), {
      runId: args['run-id'], mode: args.mode, maxIterations: args['max-iterations'], configFile: args.config,
    }), null, 2));
  } else if (cmd === 'tick') {
    const s = tick(req(args, 'run-dir'), { configFile: args.config });
    console.log(JSON.stringify(args.json ? s : {
      runId: s.runId, status: s.status, iteration: s.iteration, convergence: s.convergence,
      proposals: s.proposals, nextActions: s.nextActions, unresolved: s.unresolved,
      bottleneck: s.bottleneck, finalConclusion: s.finalConclusion,
    }, null, 2));
  } else if (cmd === 'new-round') {
    console.log(JSON.stringify(newRound(req(args, 'run-dir'), args.note || ''), null, 2));
  } else if (cmd === 'backlog') {
    const ids = String(req(args, 'proposal-id')).split(',').map((s) => s.trim()).filter(Boolean);
    console.log(JSON.stringify(markBacklog(req(args, 'run-dir'), ids, args.note || ''), null, 2));
  } else if (cmd === 'set-bottleneck') {
    let evidence = args.evidence ? [args.evidence] : [];
    if (args['evidence-file']) {
      const raw = args['evidence-file'] === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(args['evidence-file'], 'utf8');
      try { const j = JSON.parse(raw); evidence = Array.isArray(j) ? j : (j.evidence || [j]); } catch (_) { evidence = raw.split('\n').filter(Boolean); }
    }
    console.log(JSON.stringify(setBottleneck(req(args, 'run-dir'), { reached: args.reached !== 'false', evidence }), null, 2));
  } else if (cmd === 'set-final') {
    console.log(JSON.stringify(setFinal(req(args, 'run-dir'), { conclusion: req(args, 'conclusion'), status: args.status || 'converged' }), null, 2));
  } else if (cmd === 'converged') {
    const r = isConverged(req(args, 'run-dir'), { configFile: args.config });
    console.log(JSON.stringify(r, null, 2));
    if (!r.converged) process.exitCode = 1;
  } else if (cmd === 'status') {
    const s = ensureLoop(req(args, 'run-dir'), { configFile: args.config });
    console.log(JSON.stringify(s, null, 2));
  } else {
    console.error('用法: team-loop.cjs <init|tick|new-round|set-bottleneck|set-final|converged|status> --run-dir <RUN_DIR> ...');
    process.exitCode = 1;
  }
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (e) { console.error(`TEAM_LOOP_ERROR ${e.message}`); process.exitCode = 1; }
}

module.exports = {
  SCHEMA_VERSION, TERMINAL, DEFAULT_MAX_ITERATIONS,
  loopFile, initLoop, ensureLoop, loadProposals, probeSkeptic, probeAb,
  computeActions, collectProposals, tick, newRound, markBacklog, setBottleneck, setFinal, isConverged,
};
