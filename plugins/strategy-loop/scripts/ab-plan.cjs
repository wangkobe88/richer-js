#!/usr/bin/env node
'use strict';
/**
 * strategy-loop 每轮迭代 A/B 回测方案规划器（零 DB 零网络，v0.2.14）。
 *
 * 能力定位：Lead 每轮把「多个改进提案」规划成尽量少而可归因的五窗 A/B 批次——
 *   - 影响不同 pointType 的提案（成交集合互斥）合并到同一处理臂 combo，按 pointType 拆解归因；
 *   - 同一 pointType 上的提案绝不合并（会相互干扰无法归因），各自独立处理臂；
 *   - 所有处理臂共享 1 套对照臂（同提交未激活 base-arms；或显式复用已有基线并记录口径）；
 *   - 输出批次计划、实验总数、相对“每提案各开对照+处理”节省的条数、归因/核验红线。
 *
 * CLI：
 *   node ab-plan.cjs plan --run-dir <RUN_DIR> [--proposals P-1,P-2,...] [--windows 5]
 *        [--base-commit <sha>] [--reuse-baseline --baseline-ids w0,w1,w2,w3,w4]
 *        [--out <path>] [--no-write]
 *   node ab-plan.cjs show --run-dir <RUN_DIR>
 *
 * 纯函数导出：normalizeProposal / planGroups / buildAbPlan / renderPlanMd / loadRunProposals。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SCHEMA_VERSION = 1;
const TERMINAL = new Set(['landed', 'land_rejected', 'user_rejected', 'abandoned']);
const DEFAULT_WINDOWS = 5;
const UNMERGEABLE_TARGETS = new Set([null, undefined, '', 'all', '*', 'global', 'ALL']);

function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function normalizeProposal(p, idx = 0) {
  const id = String(p.id || p.proposalId || `P-${idx + 1}`);
  const targetType = (typeof p.targetType === 'string' && !UNMERGEABLE_TARGETS.has(p.targetType)) ? p.targetType : null;
  const type = p.type || 'other';
  const mergeable = !!targetType;
  return {
    id,
    title: p.title || '',
    source: p.source || null,
    type,
    targetType,
    status: p.status || null,
    mergeable,
    conflictKey: targetType || `__solo__:${id}`,
    armName: (p.change && (p.change.armName || p.change.arm)) || null,
  };
}

/**
 * 分组：同 targetType 互斥 -> 最小分组（贪心：冲突最多的类型先分；同类型绝不同组）。
 * 非 pointType-scoped（targetType 缺失/all）强制单独一组。
 */
function planGroups(proposals, opts = {}) {
  const normalized = proposals.map(normalizeProposal);
  const mergeMixed = !!opts.mergeMixedChangeTypes;
  const counts = {};
  for (const p of normalized) if (p.mergeable) counts[`${p.type}::${p.targetType}`] = (counts[`${p.type}::${p.targetType}`] || 0) + 1;
  const sorted = normalized.slice().sort((a, b) => {
    if (a.mergeable !== b.mergeable) return a.mergeable ? -1 : 1;
    const ca = a.mergeable ? counts[`${a.type}::${a.targetType}`] : 0;
    const cb = b.mergeable ? counts[`${b.type}::${b.targetType}`] : 0;
    if (ca !== cb) return cb - ca;
    if (a.type !== b.type) return String(a.type).localeCompare(String(b.type));
    if ((a.targetType || '') !== (b.targetType || '')) return String(a.targetType || '').localeCompare(String(b.targetType || ''));
    return a.id.localeCompare(b.id);
  });
  const groups = [];
  for (const p of sorted) {
    if (!p.mergeable) {
      groups.push({ proposals: [p], targetTypes: [], changeTypes: [p.type], soloReason: 'targetType 缺失/all/global，无法判断类型互斥，强制独立处理臂' });
      continue;
    }
    // 合并约束：pointType 互斥；默认还要求改法类型相同（gate_arm 与 gate_arm / sell_leg 与 sell_leg / criterion_change 与 criterion_change），
    // 避免不同语义改动混在一起难以归因；--merge-mixed 可放开为任意不同类型（仍要求 pointType 互斥）。
    let g = groups.find((x) => !x.soloReason && !x.targetTypes.includes(p.targetType) && x.proposalType === p.type);
    if (!g) { g = { proposals: [], targetTypes: [], changeTypes: [p.type], proposalType: p.type }; groups.push(g); }
    g.proposals.push(p);
    g.targetTypes.push(p.targetType);
  }
  return groups.map((g, i) => {
    const ids = g.proposals.map((p) => p.id);
    const kind = g.proposals.length > 1 ? 'combo' : 'single';
    const targetTypes = g.targetTypes.slice();
    const changeTypes = Array.from(new Set(g.proposals.map((p) => p.type)));
    return {
      groupId: `G${i + 1}`,
      kind,
      proposalIds: ids,
      targetTypes,
      changeTypes,
      proposals: g.proposals,
      conflictCheck: {
        sameTargetTypeConflicts: false,
        mergeRule: mergeMixed ? 'disjoint_target_type' : 'same_change_type_and_disjoint_target_type',
        reason: kind === 'combo'
          ? `跨不同 pointType 合并（${changeTypes.join('/')}）：一笔成交只归属一个 pointType，可按 perPointType 拆解归因；无同类型冲突`
          : (g.soloReason || '单提案处理臂'),
        soloReason: g.soloReason || null,
      },
      attribution: kind === 'combo'
        ? { mode: 'perPointType', required: true, types: targetTypes, checkUnaffectedTypesMatchControl: true }
        : { mode: 'overallAndTargetType', required: true, types: targetTypes },
    };
  });
}

function buildAbPlan(proposals, opts = {}) {
  const windows = Number(opts.windows || DEFAULT_WINDOWS);
  const eligible = (proposals || []).filter((p) => {
    const st = p && p.status;
    if (st && (TERMINAL.has(st) || st === 'backlog')) return false;
    return true;
  });
  const groups = planGroups(eligible, opts);
  const reuseBaseline = !!opts.reuseBaseline;
  const baselineIds = Array.isArray(opts.baselineIds) ? opts.baselineIds : [];
  const control = reuseBaseline
    ? {
        id: 'ctl', reuseBaseline: true, baselineIds, experiments: 0,
        note: '复用已有基线作对照：必须核实版本/代码行为等价并记录口径差异；若无法证明等价则改跑同提交共享对照',
      }
    : {
        id: 'ctl', reuseBaseline: false, commit: opts.baseCommit || null,
        expectedVersions: opts.expectedVersions || null,
        experiments: windows,
        note: '共享对照 1 套（未激活 base-arms 提交），全部处理臂复用，不按提案重复跑对照',
      };

  const batches = [];
  let batchNo = 1;
  if (!reuseBaseline) {
    batches.push({
      batch: batchNo++, purpose: 'control', groupId: 'ctl', experiments: windows, windows,
      proposalIds: [], treatmentCommit: opts.baseCommit || null,
      description: '共享对照（base-arms 未激活提交）',
    });
  }
  for (const g of groups) {
    const gid = g.groupId;
    const commit = (opts.treatmentCommits && (opts.treatmentCommits[gid] || opts.treatmentCommits[g.proposalIds[0]])) || null;
    batches.push({
      batch: batchNo++, purpose: g.kind === 'combo' ? 'treatment-combo' : 'treatment-single',
      groupId: gid, experiments: windows, windows,
      proposalIds: g.proposalIds, targetTypes: g.targetTypes,
      treatmentCommit: commit,
      description: g.kind === 'combo'
        ? `组合处理臂：${g.proposalIds.join(' + ')}（每 pointType 拆解）`
        : `独立处理臂：${g.proposalIds.join(',')}`,
      attribution: g.attribution,
    });
  }

  const treatmentGroups = groups.length;
  const controlExperiments = reuseBaseline ? 0 : windows;
  const treatmentExperiments = treatmentGroups * windows;
  const totalExperiments = controlExperiments + treatmentExperiments;
  const perProposalBaselineExperiments = eligible.length > 0 ? (eligible.length + 1) * windows : 0;
  const savedExperiments = Math.max(0, perProposalBaselineExperiments - totalExperiments);

  const plan = {
    schemaVersion: SCHEMA_VERSION,
    kind: 'strategy-loop-ab-plan',
    runId: opts.runId || null,
    generatedAt: new Date().toISOString(),
    anchor: opts.anchor || null,
    windows: { count: windows, keys: opts.windowKeys || ['w0', 'w1', 'w2', 'w3', 'w4'] },
    control,
    groups: groups.map(({ proposals: _props, ...rest }) => ({
      ...rest,
      proposals: _props.map((p) => ({ id: p.id, type: p.type, targetType: p.targetType, title: p.title, armName: p.armName })),
    })),
    batches,
    totals: {
      proposals: eligible.length,
      treatmentGroups,
      controlExperiments,
      treatmentExperiments,
      totalExperiments,
      perProposalBaselineExperiments,
      savedExperiments,
      baselineFormula: '每提案各自对照+处理：(N+1)×5 条；本方案：共享对照 1×5 + 按互斥 pointType 合并后的处理组数×5 条',
    },
    excludedProposals: opts.excludedProposals || [],
    redlines: [
      '同一 pointType 的多个提案绝不合并到同一处理臂（无法归因）；各自独立 A/B',
      '组合臂只允许互斥 pointType 的提案合并；结果必须按 pointType 拆解（n/胜率/ROI/净额 vs 共享对照），并核验非目标类型与对照一致（防资金池/持仓耦合污染）',
      '全部处理臂共享同一套对照（同提交未激活 base-arms；或复用基线时须证明行为等价并记录版本差异）',
      '单处理臂内所有改动共享同一提交/分支；批间在 182 严格串行或按 runner 规则合并；完整性四条全 0、版本断言、买信号未匹配 0、FIFO 对账',
      '组合臂若出现类型间反向效果，按 pointType 拆解保留正向臂、剥离负向臂并单独复验',
    ],
    notes: [
      '本计划为调度/归因结构规划；静态证据仍只是线索，最终以五窗引擎 A/B 为准',
      '每个处理臂内具体激活哪些臂/阈值由 proposal.change 决定；组合臂必须同时激活组内全部提案的唯一变量',
      '若某提案需要独立策略包（如 sell_leg_config），与该组是否合并需遵循同类型冲突规则并在批次中记录独立包 id',
    ],
  };
  return plan;
}

function renderPlanMd(plan) {
  const lines = [];
  lines.push(`# A/B 回测方案（${plan.runId || ''}）`);
  lines.push('');
  lines.push(`- 生成时间：${plan.generatedAt}`);
  lines.push(`- 窗口：${plan.windows.keys.join(', ')}（每臂 ${plan.windows.count} 条）`);
  lines.push(`- 提案数：${plan.totals.proposals}；处理组：${plan.totals.treatmentGroups}；总实验数：**${plan.totals.totalExperiments}**（对照 ${plan.totals.controlExperiments} + 处理 ${plan.totals.treatmentExperiments}；若每提案各自对照+处理需 ${plan.totals.perProposalBaselineExperiments}，节省 ${plan.totals.savedExperiments}）`);
  lines.push('');
  lines.push('## 控制臂');
  lines.push(`- ${plan.control.reuseBaseline ? '复用已有基线：' + plan.control.baselineIds.join(', ') : '共享对照（base-arms 未激活）'}；实验数：${plan.control.experiments}`);
  lines.push(`- 说明：${plan.control.note}`);
  lines.push('');
  lines.push('## 处理组（分组依据：同 pointType 冲突不可合并；不同 pointType 合并后按类型拆解）');
  lines.push('');
  lines.push('| 组 | 类型 | 提案 | 目标 pointType | 改法类型 | 归因 | 冲突检查 |');
  lines.push('|---|---|---|---|---|---|---|');
  for (const g of plan.groups) {
    lines.push(`| ${g.groupId} | ${g.kind} | ${g.proposalIds.join(' + ')} | ${g.targetTypes.join(', ') || '—'} | ${g.changeTypes.join(', ')} | ${g.attribution.mode}${g.attribution.checkUnaffectedTypesMatchControl ? '（含非目标类型对拍）' : ''} | ${g.conflictCheck.reason} |`);
  }
  lines.push('');
  lines.push('## 执行批次');
  lines.push('');
  lines.push('| 批次 | 用途 | 组 | 提案 | 目标类型 | 实验数 | 提交 | 说明 |');
  lines.push('|---|---|---|---|---|---:|---|---|');
  for (const b of plan.batches) {
    lines.push(`| ${b.batch} | ${b.purpose} | ${b.groupId} | ${(b.proposalIds || []).join(', ') || '—'} | ${(b.targetTypes || []).join(', ') || '—'} | ${b.experiments} | ${b.treatmentCommit || '—'} | ${b.description} |`);
  }
  lines.push('');
  lines.push('## 归因与红线');
  for (const r of plan.redlines) lines.push(`- ${r}`);
  lines.push('');
  lines.push('## 说明');
  for (const n of plan.notes) lines.push(`- ${n}`);
  lines.push('');
  return lines.join('\n');
}

function loadRunProposals(runDir, opts = {}) {
  const dir = path.join(runDir, 'proposals');
  if (!fs.existsSync(dir)) return [];
  const filter = opts.proposalIds && opts.proposalIds.length ? new Set(opts.proposalIds) : null;
  const backlog = new Set();
  try {
    const loopState = JSON.parse(fs.readFileSync(path.join(runDir, 'team', 'loop.json'), 'utf8'));
    for (const b of loopState.backlog || []) backlog.add(typeof b === 'string' ? b : b.proposalId);
  } catch (_) { /* ignore */ }
  const out = [];
  const excluded = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    let p;
    try { p = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (_) { continue; }
    const id = p.id || p.proposalId || f.replace(/\.json$/, '');
    if (filter && !filter.has(id)) { excluded.push({ id, reason: 'not_in_selection' }); continue; }
    if (backlog.has(id)) { excluded.push({ id, reason: 'backlog' }); continue; }
    if (TERMINAL.has(p.status)) { excluded.push({ id, reason: `terminal:${p.status}` }); continue; }
    out.push(p);
  }
  return { proposals: out, excluded };
}

function planFromRun(runDir, opts = {}) {
  const { proposals, excluded } = loadRunProposals(runDir, opts);
  let anchor = opts.anchor || null;
  let windows = opts.windows;
  try {
    const pj = JSON.parse(fs.readFileSync(path.join(runDir, 'plan.json'), 'utf8'));
    anchor = anchor || pj.anchor;
    if (!windows && Array.isArray(pj.windows)) windows = pj.windows.length;
  } catch (_) { /* ignore */ }
  let runId = opts.runId || null;
  try { runId = runId || JSON.parse(fs.readFileSync(path.join(runDir, 'state.json'), 'utf8')).runId; } catch (_) { /* ignore */ }
  if (!runId) runId = path.basename(runDir);
  const plan = buildAbPlan(proposals, {
    ...opts, windows, anchor, runId, excludedProposals: excluded,
  });
  return plan;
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
function req(args, k) { if (args[k] == null || args[k] === true) throw new Error(`缺少参数 --${k}`); return args[k]; }

function main(argv) {
  const cmd = argv[0];
  const args = parseArgs(argv.slice(1));
  if (cmd === 'plan' || cmd === 'show') {
    const runDir = req(args, 'run-dir');
    const planFile = path.join(runDir, 'ab', 'plan.json');
    if (cmd === 'show') {
      if (!fs.existsSync(planFile)) throw new Error(`未找到 ${planFile}（先运行 plan）`);
      console.log(fs.readFileSync(planFile, 'utf8'));
      return;
    }
    const proposalIds = args.proposals && args.proposals !== true ? String(args.proposals).split(',').map((s) => s.trim()).filter(Boolean) : null;
    const baselineIds = args['baseline-ids'] && args['baseline-ids'] !== true ? String(args['baseline-ids']).split(',').map((s) => s.trim()).filter(Boolean) : [];
    const plan = planFromRun(runDir, {
      proposalIds, windows: args.windows ? Number(args.windows) : undefined,
      baseCommit: args['base-commit'] && args['base-commit'] !== true ? args['base-commit'] : null,
      reuseBaseline: !!args['reuse-baseline'], baselineIds, runId: args['run-id'],
      mergeMixedChangeTypes: !!args['merge-mixed'],
    });
    const outFile = args.out && args.out !== true ? path.resolve(args.out) : planFile;
    if (args['no-write'] || args.dry) {
      console.log(JSON.stringify(plan, null, 2));
      return;
    }
    const md = renderPlanMd(plan);
    atomicWrite(outFile, JSON.stringify(plan, null, 2) + '\n');
    atomicWrite(outFile.replace(/\.json$/, '.md'), md);
    console.log(JSON.stringify({ ok: true, outFile, mdFile: outFile.replace(/\.json$/, '.md'), totals: plan.totals, groups: plan.groups.map((g) => ({ groupId: g.groupId, kind: g.kind, proposalIds: g.proposalIds, targetTypes: g.targetTypes })) }, null, 2));
  } else {
    console.error('用法: ab-plan.cjs <plan|show> --run-dir <RUN_DIR> [--proposals id1,id2] [--reuse-baseline --baseline-ids ...]');
    process.exitCode = 1;
  }
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (e) { console.error(`AB_PLAN_ERROR ${e.message}`); process.exitCode = 1; }
}

module.exports = {
  SCHEMA_VERSION, normalizeProposal, planGroups, buildAbPlan, renderPlanMd, loadRunProposals, planFromRun,
};
