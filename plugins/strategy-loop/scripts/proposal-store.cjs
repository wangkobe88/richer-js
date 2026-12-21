#!/usr/bin/env node
'use strict';
/**
 * strategy-loop 提案状态机（本地纯函数 + CLI；零 DB 零网络）。
 *
 * 状态流：
 *   proposed ── skeptic(approve_for_ab) ──▶ skeptic_passed ── 用户批准 ──▶ user_approved
 *      │                                        │                              │
 *      ├── skeptic(reject/revise) ─▶ skeptic_rejected ─(重审)─▶ proposed         │
 *      ├── abandoned ◀──────────────────────────┴──────────────────────────────┤
 *      │                                                                        ▼
 *      │                                                                  implemented
 *      │                                                                        │
 *      │                                                                        ▼
 *      │                                                                    ab_done ── skeptic post_ab 终审 ──▶ landed / land_rejected
 *      └─ user_rejected（skeptic_passed 后用户否决）
 *
 * 形状校验与 agent-contracts.md 一致；CLI 用法：
 *   node proposal-store.cjs create --dir <dir> --input <file|-> [--now ISO]
 *   node proposal-store.cjs set-skeptic --file <proposal.json> --verdict-file <file> [--stage pre_ab|post_ab]
 *   node proposal-store.cjs transition --file <proposal.json> --to <status> [--patch '<json>' | --patch-file <file>]
 *   node proposal-store.cjs validate --file <proposal.json>
 *   node proposal-store.cjs show --file <proposal.json>
 */
const fs = require('fs');
const path = require('path');

const SCHEMA_VERSION = 1;

const STATUSES = Object.freeze([
  'proposed', 'skeptic_passed', 'skeptic_rejected',
  'user_approved', 'user_rejected',
  'implemented', 'ab_done', 'landed', 'land_rejected', 'abandoned',
]);

const TRANSITIONS = Object.freeze({
  proposed: ['skeptic_passed', 'skeptic_rejected', 'abandoned'],
  skeptic_passed: ['user_approved', 'user_rejected', 'abandoned'],
  skeptic_rejected: ['proposed'], // 允许 skeptic 规则更新/补充证据后重新送审
  user_approved: ['implemented', 'abandoned'],
  user_rejected: [],
  implemented: ['ab_done', 'abandoned'],
  // v0.2.13：post_ab revise 返工可重新进入 A/B（Lead/executor 清空旧 ab/skepticPostAb 后重跑）
  ab_done: ['landed', 'land_rejected', 'user_approved', 'abandoned'],
  landed: [],
  land_rejected: [],
  abandoned: [],
});

const PROPOSAL_TYPES = Object.freeze([
  'gate_arm', 'policy_change', 'criterion_change', 'sell_leg_config',
  'new_point_type', 'new_factor_code', 'other',
]);

const SOURCES = Object.freeze([
  'factor_filter', 'golden_dog_miss', 'sell_side', 'defect', 'market_regime', 'case_analysis',
]);

const SKEPTIC_VERDICTS = Object.freeze(['approve_for_ab', 'approve_land', 'revise', 'reject']);
const SKEPTIC_STAGES = Object.freeze(['pre_ab', 'post_ab']);

const TERMINAL_STATUSES = Object.freeze(['skeptic_rejected', 'user_rejected', 'landed', 'land_rejected', 'abandoned']);

function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function isNonEmptyStr(v) { return typeof v === 'string' && v.trim().length > 0; }

function validateSkepticVerdict(v, expectedStage) {
  const errors = [];
  if (!isObj(v)) return { ok: false, errors: ['skepticVerdict 必须是对象'] };
  if (!SKEPTIC_VERDICTS.includes(v.verdict)) {
    errors.push(`skepticVerdict.verdict 非法: ${v.verdict}（允许 ${SKEPTIC_VERDICTS.join('|')}）`);
  }
  if (!SKEPTIC_STAGES.includes(v.stage)) {
    errors.push(`skepticVerdict.stage 非法: ${v.stage}（允许 ${SKEPTIC_STAGES.join('|')}）`);
  } else if (expectedStage && v.stage !== expectedStage) {
    errors.push(`skepticVerdict.stage=${v.stage} 与期望 ${expectedStage} 不符`);
  }
  if (!isNonEmptyStr(v.summary) || v.summary.trim().length < 8) errors.push('skepticVerdict.summary 必填（≥8 字）');
  if (!Array.isArray(v.flags) || v.flags.some((f) => typeof f !== 'string')) errors.push('skepticVerdict.flags 必须是字符串数组');
  if (v.requiredChanges != null && (!Array.isArray(v.requiredChanges) || v.requiredChanges.some((x) => typeof x !== 'string'))) {
    errors.push('skepticVerdict.requiredChanges 必须是字符串数组');
  }
  if (v.verdict === 'revise' && Array.isArray(v.requiredChanges) && v.requiredChanges.length === 0) {
    errors.push('revise 裁决必须给出 requiredChanges');
  }
  return { ok: errors.length === 0, errors };
}

function validatePackage(pkg) {
  const errors = [];
  if (!isObj(pkg)) return { ok: false, errors: ['package 必须是对象'] };
  if (!isNonEmptyStr(pkg.branch)) errors.push('package.branch 必填');
  if (!/^loop\/[^\s]+\/[^\s]+$/.test(String(pkg.branch || ''))) {
    errors.push(`package.branch 必须为 loop/<runId>/<proposalId> 形状: ${pkg.branch}`);
  }
  if (!/^[0-9a-f]{7,40}$/.test(String(pkg.commit || ''))) errors.push('package.commit 必须是 7~40 位小写 hex sha');
  if (!Array.isArray(pkg.files) || pkg.files.length === 0 || pkg.files.some((f) => typeof f !== 'string')) {
    errors.push('package.files 必须是非空字符串数组');
  }
  if (pkg.notPushed !== true) errors.push('package.notPushed 必须为 true（审批前不 push）');
  if (pkg.baseBranch != null && typeof pkg.baseBranch !== 'string') errors.push('package.baseBranch 必须是字符串');
  return { ok: errors.length === 0, errors };
}

/**
 * 门控简单原则评估（v0.2.16，2026-12-21 用户裁定；纯函数，不阻断旧提案）。
 * 返回 {ok, severity, conditionCount, orCount, andCount, composite, legacyComposite, violations[], warnings[]}。
 * - 单因子单阈值/单条件 => ok；
 * - 2 条件 AND 且有证据门语义 => ok（warning 提示确保同一机制）；
 * - 多条件 OR 组合臂 / >2 条件 => violation（应拆成多条独立显式激活臂；legacyCompositeArms 豁免为 legacy 提醒）。
 */
function assessGateSimplicity(proposal, cfg) {
  const p = proposal || {};
  const gs = (cfg && cfg.team && cfg.team.gateSimplicity) || {};
  const maxConditions = gs.maxConditionsPerArm != null ? Number(gs.maxConditionsPerArm) : 2;
  const allowOr = gs.allowOrComposite === true;
  const legacyArms = Array.isArray(gs.legacyCompositeArms) ? gs.legacyCompositeArms : [];
  const ch = p.change || {};
  const condRaw = ch.condition != null ? ch.condition : (p.condition != null ? p.condition : null);
  const arm = ch.armName || ch.arm || null;
  const legacyComposite = !!(arm && legacyArms.includes(arm));
  if (!condRaw || typeof condRaw !== 'string' || !condRaw.trim()) {
    return { ok: true, severity: 'not_applicable', conditionCount: 0, orCount: 0, andCount: 0, composite: false, legacyComposite, violations: [], warnings: [] };
  }
  // 仅统计顶层（括号外、引号外）的 AND/OR；括号内子表达式折叠为一个子句占位符（避免 (A OR B) 被误算顶层 OR）
  let s = condRaw;
  for (let iter = 0; iter < 20; iter++) {
    const next = s.replace(/\([^()]*\)/g, ' __SUB__ ');
    if (next === s) break;
    s = next;
  }
  const orParts = s.split(/\bOR\b/i).map((x) => x.trim()).filter(Boolean);
  const orCount = orParts.length;
  let andCount = 0;
  for (const part of orParts) {
    const ands = part.split(/\bAND\b/i).map((x) => x.trim()).filter(Boolean);
    andCount += Math.max(0, ands.length - 1);
  }
  const conditionCount = orParts.reduce((sum, part) => sum + part.split(/\bAND\b/i).map((x) => x.trim()).filter(Boolean).length, 0);
  const composite = orCount > 1 || conditionCount > 2;
  const violations = [];
  const warnings = [];
  if (!allowOr && orCount > 1) violations.push(`multi_or_composite(${orCount}_or_clauses)`);
  if (conditionCount > maxConditions) violations.push(`too_many_conditions(${conditionCount}>${maxConditions})`);
  if (violations.length === 0 && conditionCount === 2 && orCount === 1) warnings.push('two_condition_and_verify_same_mechanism_or_evidence_gate');
  if (violations.length && legacyComposite) {
    return { ok: false, severity: 'legacy_composite', conditionCount, orCount, andCount, composite: true, legacyComposite: true, violations, warnings: [...warnings, 'legacy_composite_needs_atomic_refactor'] };
  }
  return { ok: violations.length === 0, severity: violations.length ? 'violation' : (warnings.length ? 'warn' : 'ok'), conditionCount, orCount, andCount, composite, legacyComposite, violations, warnings };
}

function validateProposalShape(p) {
  const errors = [];
  if (!isObj(p)) return { ok: false, errors: ['提案必须是对象'] };
  if (p.schemaVersion !== SCHEMA_VERSION) errors.push(`schemaVersion 必须为 ${SCHEMA_VERSION}`);
  if (!isNonEmptyStr(p.id)) errors.push('id 必填');
  if (!STATUSES.includes(p.status)) errors.push(`status 非法: ${p.status}`);
  if (!SOURCES.includes(p.source)) errors.push(`source 非法: ${p.source}（允许 ${SOURCES.join('|')}）`);
  if (!PROPOSAL_TYPES.includes(p.type)) errors.push(`type 非法: ${p.type}（允许 ${PROPOSAL_TYPES.join('|')}）`);
  if (!isNonEmptyStr(p.title)) errors.push('title 必填');
  if (typeof p.mechanism !== 'string' || p.mechanism.trim().length < 8) errors.push('mechanism 必填（≥8 字）');

  if (p.skepticVerdict != null) {
    const v = validateSkepticVerdict(p.skepticVerdict, 'pre_ab');
    if (!v.ok) errors.push(...v.errors.map((e) => `skepticVerdict: ${e}`));
  }
  if (p.skepticPostAb != null) {
    const v = validateSkepticVerdict(p.skepticPostAb, 'post_ab');
    if (!v.ok) errors.push(...v.errors.map((e) => `skepticPostAb: ${e}`));
  }
  if (p.package != null) {
    const v = validatePackage(p.package);
    if (!v.ok) errors.push(...v.errors.map((e) => `package: ${e}`));
  }
  if (p.ab != null && p.ab.performed === true && !isObj(p.ab.overall)) {
    errors.push('ab.performed=true 时 ab.overall 必填');
  }

  const status = p.status;
  if (status === 'skeptic_passed') {
    if (!p.skepticVerdict || p.skepticVerdict.verdict !== 'approve_for_ab') {
      errors.push('skeptic_passed 需要 skepticVerdict.verdict=approve_for_ab');
    }
  }
  if (status === 'skeptic_rejected') {
    if (!p.skepticVerdict || !['reject', 'revise'].includes(p.skepticVerdict.verdict)) {
      errors.push('skeptic_rejected 需要 skepticVerdict.verdict=reject|revise');
    }
  }
  if (status === 'user_approved') {
    if (!p.skepticVerdict || p.skepticVerdict.verdict !== 'approve_for_ab') {
      errors.push('user_approved 需要预审 skeptical approve_for_ab');
    }
  }
  if (status === 'implemented') {
    if (!p.package) errors.push('implemented 需要 package（分支 / commit / files / notPushed）');
  }
  if (status === 'ab_done' || status === 'landed' || status === 'land_rejected') {
    if (!p.ab || p.ab.performed !== true) errors.push(`${status} 需要 ab.performed=true`);
  }
  if (status === 'landed') {
    if (!p.package) errors.push('landed 需要 package');
    const postOk = p.skepticPostAb && p.skepticPostAb.verdict === 'approve_land';
    const overrideOk = p.overrideSkeptic === true && isNonEmptyStr(p.overrideReason);
    if (!postOk && !overrideOk) {
      errors.push('landed 需要 skepticPostAb.verdict=approve_land（或 overrideSkeptic=true ∧ overrideReason；用户裁定优先）');
    }
  }
  return { ok: errors.length === 0, errors };
}

function canTransition(from, to) {
  return (TRANSITIONS[from] || []).includes(to);
}

function slugId(s) {
  return String(s || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
}

function createProposal(input, opts = {}) {
  if (!isObj(input)) throw new Error('createProposal: 输入必须是对象');
  const now = opts.now || new Date().toISOString();
  if (!isNonEmptyStr(input.id)) throw new Error('createProposal: id 必填');
  if (input.status != null && input.status !== 'proposed') {
    throw new Error(`createProposal: 新提案 status 必须为 proposed（收到 ${input.status}）`);
  }
  const p = {
    ...input,
    schemaVersion: SCHEMA_VERSION,
    status: 'proposed',
    createdAt: input.createdAt || now,
    updatedAt: now,
  };
  const v = validateProposalShape(p);
  if (!v.ok) throw new Error(`提案形状非法: ${v.errors.join('; ')}`);
  return p;
}

function transitionProposal(proposal, to, patch, opts = {}) {
  const now = opts.now || new Date().toISOString();
  if (!STATUSES.includes(to)) throw new Error(`未知状态: ${to}`);
  if (!proposal || !canTransition(proposal.status, to)) {
    throw new Error(`非法状态转移: ${proposal && proposal.status} → ${to}`);
  }
  const cleanPatch = isObj(patch) ? { ...patch } : {};
  delete cleanPatch.id;
  delete cleanPatch.schemaVersion;
  delete cleanPatch.createdAt;
  delete cleanPatch.status;
  const next = { ...proposal, ...cleanPatch, status: to, updatedAt: now };
  const v = validateProposalShape(next);
  if (!v.ok) throw new Error(`提案形状非法（${to}）: ${v.errors.join('; ')}`);
  return next;
}

/** pre_ab 裁决：校验并驱动 proposed → skeptic_passed / skeptic_rejected */
function applySkepticVerdict(proposal, verdict, opts = {}) {
  const v = validateSkepticVerdict(verdict, 'pre_ab');
  if (!v.ok) throw new Error(`skeptic 裁决非法: ${v.errors.join('; ')}`);
  const to = verdict.verdict === 'approve_for_ab' ? 'skeptic_passed' : 'skeptic_rejected';
  const withStamp = { ...verdict, reviewedAt: verdict.reviewedAt || opts.now || new Date().toISOString() };
  return transitionProposal(proposal, to, { skepticVerdict: withStamp }, opts);
}

/** post_ab 终审：写入 skepticPostAb（不改 status；landed 前必须 approve_land 或用户显式 override） */
function applyPostAbVerdict(proposal, verdict, opts = {}) {
  const v = validateSkepticVerdict(verdict, 'post_ab');
  if (!v.ok) throw new Error(`skeptic 终审裁决非法: ${v.errors.join('; ')}`);
  if (!proposal || proposal.status !== 'ab_done') {
    throw new Error(`post_ab 裁决只能在 ab_done 状态写入（当前 ${proposal && proposal.status}）`);
  }
  const next = {
    ...proposal,
    skepticPostAb: { ...verdict, reviewedAt: verdict.reviewedAt || opts.now || new Date().toISOString() },
    updatedAt: opts.now || new Date().toISOString(),
  };
  const shape = validateProposalShape(next);
  if (!shape.ok) throw new Error(`提案形状非法（post_ab）: ${shape.errors.join('; ')}`);
  return next;
}

function parseJsonArg(text, label) {
  try { return JSON.parse(text); } catch (e) { throw new Error(`${label} JSON 解析失败: ${e.message}`); }
}

function readJsonFile(file, label) {
  const abs = path.resolve(file);
  if (!fs.existsSync(abs)) throw new Error(`${label} 文件不存在: ${abs}`);
  return parseJsonArg(fs.readFileSync(abs, 'utf8'), label);
}

function writeJsonAtomic(file, obj) {
  const abs = path.resolve(file);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, abs);
  return abs;
}

function parseArgs(argv) {
  const out = { cmd: argv[0] };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dir') out.dir = argv[++i];
    else if (a === '--input') out.input = argv[++i];
    else if (a === '--file') out.file = argv[++i];
    else if (a === '--verdict-file') out.verdictFile = argv[++i];
    else if (a === '--stage') out.stage = argv[++i];
    else if (a === '--to') out.to = argv[++i];
    else if (a === '--patch') out.patch = argv[++i];
    else if (a === '--patch-file') out.patchFile = argv[++i];
    else if (a === '--now') out.now = argv[++i];
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`未知参数: ${a}`);
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.cmd) {
    console.log('用法：node proposal-store.cjs create|set-skeptic|transition|validate|show ...（详见文件头）');
    return;
  }
  const now = args.now || new Date().toISOString();
  if (args.cmd === 'create') {
    if (!args.input) throw new Error('create 需要 --input <file|->');
    const raw = args.input === '-'
      ? fs.readFileSync(0, 'utf8')
      : fs.readFileSync(path.resolve(args.input), 'utf8');
    const input = parseJsonArg(raw, 'input');
    const p = createProposal(input, { now });
    if (!args.dir) { console.log(JSON.stringify(p, null, 2)); return; }
    const file = path.join(path.resolve(args.dir), `${p.id}.json`);
    if (fs.existsSync(file)) throw new Error(`提案文件已存在（拒绝覆盖）: ${file}`);
    writeJsonAtomic(file, p);
    console.log(`PROPOSAL_CREATED ${file}`);
    return;
  }
  if (!args.file) throw new Error(`${args.cmd} 需要 --file <proposal.json>`);
  const file = path.resolve(args.file);
  const p = readJsonFile(file, '提案');
  if (args.cmd === 'show') { console.log(JSON.stringify(p, null, 2)); return; }
  if (args.cmd === 'validate') {
    const v = validateProposalShape(p);
    if (!v.ok) { console.error(`PROPOSAL_INVALID ${v.errors.join('; ')}`); process.exit(1); }
    console.log(`PROPOSAL_VALID ${p.id} status=${p.status}`);
    return;
  }
  if (args.cmd === 'set-skeptic') {
    if (!args.verdictFile) throw new Error('set-skeptic 需要 --verdict-file <file>');
    const verdict = readJsonFile(args.verdictFile, 'skeptic 裁决');
    const stage = args.stage || verdict.stage || 'pre_ab';
    const stamped = { ...verdict, stage };
    const next = stage === 'post_ab'
      ? applyPostAbVerdict(p, stamped, { now })
      : applySkepticVerdict(p, stamped, { now });
    writeJsonAtomic(file, next);
    console.log(`SKEPTIC_SET ${file} verdict=${stamped.verdict} (${stage}) => ${next.status}`);
    return;
  }
  if (args.cmd === 'transition') {
    if (!args.to) throw new Error('transition 需要 --to <status>');
    let patch = {};
    if (args.patch) patch = parseJsonArg(args.patch, '--patch');
    else if (args.patchFile) patch = readJsonFile(args.patchFile, 'patch');
    const next = transitionProposal(p, args.to, patch, { now });
    writeJsonAtomic(file, next);
    console.log(`PROPOSAL_TRANSITION ${file} ${p.status} -> ${next.status}`);
    return;
  }
  throw new Error(`未知命令: ${args.cmd}`);
}

module.exports = {
  assessGateSimplicity,
  SCHEMA_VERSION, STATUSES, TRANSITIONS, PROPOSAL_TYPES, SOURCES,
  SKEPTIC_VERDICTS, SKEPTIC_STAGES, TERMINAL_STATUSES,
  validateSkepticVerdict, validatePackage, validateProposalShape,
  canTransition, createProposal, transitionProposal,
  applySkepticVerdict, applyPostAbVerdict, slugId, writeJsonAtomic,
};

if (require.main === module) {
  try { main(); } catch (e) { console.error(`FATAL ${e.message}`); process.exit(1); }
}
