/**
 * 金狗漏买定位工具——纯函数层（零 DB 零网络；run.mjs 的判定核心）。
 *
 * 职责：①圈金狗过滤 ②漏买分桶 ③买腿 age 区间并集（prefilter） ④深挖命中→
 * 「理念上该接住的腿/点位类型」映射 ⑤CSV 输出。所有函数只做纯计算，不接触
 * Supabase / 网络；DB 拉数与组装在 run.mjs。单测 test/_test_golden_dog_miss.cjs。
 *
 * 依赖（createRequire 桥接，与 buy-point/cheat-detection 同款纪律）：ConditionEvaluator
 * （age 区间提取）、point-type-router（POINT_TYPES 类型 id→label）。
 */

import { createRequire } from 'module';
const require_ = createRequire(import.meta.url);

const { ConditionEvaluator } = require_('../../src/strategies/ConditionEvaluator.js');
const { POINT_TYPES } = require_('../../src/market-analysis/point-type-router.js');

/** 缺省金狗涨幅阈值（最高涨幅列 max_change_percent，%） */
export const DEFAULT_MIN_GAIN = 500;
/** 缺省剔除分类（bsc-v3 桶：流水盘/高市值流水盘/拉高出货=「有问题」的盘） */
export const DEFAULT_EXCLUDE_CATEGORIES = ['wash', 'high_mcap_wash', 'pump_dump'];

/** 快出内盘（极少量区块内拉盘并 graduation 出内盘）排除阈值：首笔/token_create 块 → graduation 块的块号跨度上限。
 *  2026-12-21 用户裁定：金狗不能只靠最高收益率判定——快出内盘票（内盘可见拉升后极速 graduation，外盘下跌不可见）
 *  不算金狗。w0 数据自然空档：非排除分类毕业票跨度 49/51 块（表弟/活出个羊）→ 下一档 227 块（约 100 秒），
 *  取 100 块（≈45s）落在空档内。 */
export const FAST_GRADUATION_MAX_BLOCKS = 100;

/** 首块→毕业块跨度是否落在「快出内盘」区间（缺毕业事件/缺块号 → false 不排除，fail-open 由 build profile 保证块号齐全） */
export function isFastGraduation({ createBlock, graduationBlock, maxBlocks = FAST_GRADUATION_MAX_BLOCKS } = {}) {
  const c = toNum(createBlock), g = toNum(graduationBlock);
  if (c === null || g === null) return false;
  const span = g - c;
  return span >= 0 && span <= maxBlocks;
}

/** 点位类型 id → 中文 label（供深挖「理念上该接住的类型」展示） */
export const POINT_TYPE_LABELS = Object.fromEntries(
  (POINT_TYPES || []).map((t) => [t.id, t.label || t.id]),
);

/** 分类桶 → 中文 label（与代币页 renderTokenCategoryBadge 同源） */
export const CATEGORY_LABELS = {
  wash: '流水盘',
  high_mcap_wash: '高市值流水盘',
  pump_dump: '拉高出货',
  high_mcap: '高市值',
  quality: '优质',
  normal: '普通',
  low_quality: '低质量',
  low_activity: '低活跃',
};

const toNum = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * 圈金狗：按「最高涨幅 ≥ minGain」且「分类 ∉ excludeCategories」过滤，涨幅降序。
 * @param {Array<Object>} profiles 每项 {address, category, max_change_percent, peak_mcap_usd, final_change_percent, [symbol], [status], ...}
 * @param {Object} [opts] {minGain, excludeCategories}
 * @returns {Array<Object>} 过滤后（原字段透传 + categoryLabel），涨幅降序
 */
export function selectGoldenDogs(profiles, opts = {}) {
  const minGain = opts.minGain ?? DEFAULT_MIN_GAIN;
  const exclude = new Set(opts.excludeCategories ?? DEFAULT_EXCLUDE_CATEGORIES);
  const out = [];
  for (const p of profiles || []) {
    const gain = toNum(p.max_change_percent);
    if (gain === null || gain < minGain) continue;
    if (p.category === null || p.category === undefined || p.category === '') continue; // 分类缺失不能判定不是流水/拉高出货 → 不列入金狗（须先补 profile）
    if (exclude.has(p.category)) continue;
    out.push({ ...p, categoryLabel: CATEGORY_LABELS[p.category] ?? (p.category || '') });
  }
  out.sort((a, b) => (toNum(b.max_change_percent) ?? -1e18) - (toNum(a.max_change_percent) ?? -1e18));
  return out;
}

/**
 * 买腿 age 区间并集（FA prefilter 同源口径）。token 的 age（分钟）落在任一条腿的
 * age 区间内 = 会被因子构建与买腿评估；落并集外 = prefilter 直接跳过（根本没评估）。
 *
 * @param {Array<Object>} buyLegs 策略包买腿（{condition, ...}）
 * @returns {{minAgeMinutes:number, maxAgeMinutes:number}|null}
 *          任一腿无法提取 age 约束（含 OR 无约束臂/语法错）= 该腿任意 age 可真 →
 *          并集无界 → 返回 null（=不 prefilter）。minAgeMinutes 可为 -Infinity。
 */
export function computeLegsAgeUnion(buyLegs) {
  if (!Array.isArray(buyLegs) || !buyLegs.length) return null;
  let lo = Infinity;
  let hi = -Infinity;
  for (const leg of buyLegs) {
    const cond = leg && leg.condition;
    if (cond == null) return null; // 无条件腿 = 任意 age 可评估（裸腿）
    const r = ConditionEvaluator.extractBuyRangeFromCondition(cond);
    if (!r) return null; // 无法提取 = 不贡献约束 → 并集无界（prefilter 名存实亡）
    const mn = typeof r.minAgeMinutes === 'number' ? r.minAgeMinutes : -Infinity;
    const mx = typeof r.maxAgeMinutes === 'number' ? r.maxAgeMinutes : Infinity;
    lo = Math.min(lo, mn);
    hi = Math.max(hi, mx);
  }
  return { minAgeMinutes: lo, maxAgeMinutes: hi };
}

/**
 * 漏买分桶（信号 trace 级，纯函数）。
 *
 * 输入 facts 已归一化：
 *  - bought: boolean —— 该实验是否成功买入过（experiment_tokens.status ∈ {bought, exited}）
 *  - signals: Array<normalizeSignal 产物>
 * 返回 { bucket, ... }：A 已买入（非漏）/ B 有信号被门链拒 / C 有信号过门未成交 / D 零信号。
 */
export function classifyMissBySignals({ bought, signals }) {
  const sigs = signals || [];
  const base = { signalCount: sigs.length };
  if (bought) {
    return { bucket: 'A', label: '已买入（非漏）', executedSignals: sigs.filter((s) => s.executed).length, ...base };
  }
  if (sigs.length === 0) {
    return { bucket: 'D', label: '零 BUY 信号', ...base };
  }
  const executed = sigs.filter((s) => s.executed);
  if (executed.length > 0) {
    // executed=true 却 bought=false（trades 缺失/状态未回写）——归已买入，防误报漏买
    return { bucket: 'A', label: '已买入（信号已执行）', executedSignals: executed.length, ...base };
  }
  const blocked = sigs.filter((s) => s.pass === false || s.blockedCount > 0);
  if (blocked.length > 0) {
    return {
      bucket: 'B',
      label: '有信号被门链拒',
      blockedCount: blocked.length,
      primaryCode: topPrimaryCode(blocked),
      primaryGate: topPrimaryGate(blocked),
      ...base,
    };
  }
  // 无一执行、无一被门拦 → 过门但未成交（资金不足/执行失败）
  return { bucket: 'C', label: '有信号过门未成交', ...base };
}

/**
 * 零信号子桶（纯函数；D 桶细分，轻量启发式）。
 *  - bornTooLate: token 出生晚于实验活跃期（实验已停/无后续信号）→ D1
 *  - minEvaluableAgeMs > observedAgeMs: 实验期内存活 age 从未达买腿 age 并集下界 → D2（prefilter 跳过）
 *  - 否则 D3_OR_D4：已达可评估年龄，须重放判定（D3 无腿命中 / D4 理论命中未触发）。
 *  重放（--deep）才是权威判定；本函数是零成本预筛。
 */
export function classifyZeroSignalSubBucket({ bornTooLate, minEvaluableAgeMs, observedAgeMs }) {
  if (bornTooLate) {
    return { sub: 'D1', label: '出生晚于实验活跃期（实验已停/无后续活动）' };
  }
  const minAge = minEvaluableAgeMs ?? 0;
  const obs = observedAgeMs ?? 0;
  if (minAge > 0 && obs < minAge) {
    return { sub: 'D2', label: `未达可评估年龄（prefilter：需 ≥${(minAge / 60000).toFixed(2)}min，实验期内存活 ${(obs / 60000).toFixed(2)}min）` };
  }
  return { sub: 'D3_OR_D4', label: '已达可评估年龄 → 需重放判定（D3 无腿命中 / D4 理论命中未触发）' };
}

/**
 * 归一化一条 strategy_signals 行 → 漏买归因所需的最小字段（纯函数）。
 * 兼容：无统一门层（旧链）时 pass/primaryCode 为 null。
 */
export function normalizeSignal(sig) {
  const m = (sig && sig.metadata) || {};
  const gl = m.gateLayer || null;
  const fc = m.factorCheck || null;
  const sg = m.signalGate || {};
  const gates = Array.isArray(fc && fc.gates) ? fc.gates : [];
  const pt = m.pointType && m.pointType.type ? m.pointType.type
    : (gl && gl.pointType && gl.pointType.type ? gl.pointType.type : null);
  return {
    executed: !!sig.executed,
    pass: gl ? (gl.pass === true) : null,
    primaryCode: (gl && gl.primary && gl.primary.code) || null,
    primaryGate: (gl && gl.primary && gl.primary.gate) || null,
    blockedCount: gates.filter((g) => g.blocked === true).length,
    gates,
    triggerNo: sg.triggerNo ?? null,
    legId: sg.legId ?? null,
    pointType: pt,
    executionStatus: m.execution_status ?? null,
    executionReason: m.execution_reason ?? null,
  };
}

function topPrimaryCode(blockedSignals) {
  const counts = new Map();
  for (const s of blockedSignals) {
    const c = s.primaryCode || '(未知)';
    counts.set(c, (counts.get(c) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
}

function topPrimaryGate(blockedSignals) {
  const counts = new Map();
  for (const s of blockedSignals) {
    const c = s.primaryGate || '(未知)';
    counts.set(c, (counts.get(c) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
}

/**
 * 策略库买腿 → mine-ladder 输入腿数组 + 按 id 索引（深挖用）。
 * leg.id 缺省用 'P'+priority 合成稳定 id（对齐引擎信号侧 legId 语义）。
 */
export function legsForReplay(buyLegs) {
  const legs = [];
  const byId = new Map();
  for (const leg of buyLegs || []) {
    const id = (leg && leg.id) || ('P' + (leg && leg.priority != null ? leg.priority : '?'));
    const entry = {
      id,
      priority: leg.priority,
      condition: leg.condition,
      pointType: leg.pointType || null,
      description: leg.description || leg.label || '',
    };
    legs.push(entry);
    byId.set(id, entry);
  }
  return { legs, byId };
}

/**
 * 深挖命中 → 「理念上最该接住的腿 / 点位类型」映射（纯函数）。
 * mineHits = mineLadderPoints 产物（按时间升序）；取最早命中（最早该买时刻）。
 * @returns {Object|null} {legId, priority, pointType, pointTypeLabel, tsIso, priceBnb, anchorTickCount} | null（零命中）
 */
export function pickEarliestShouldBuy(mineHits, byId) {
  if (!Array.isArray(mineHits) || !mineHits.length) return null;
  const hit = mineHits[0]; // mineLadderPoints 已按时间升序
  const leg = byId.get(hit.legId) || {};
  const pt = leg.pointType || null;
  return {
    legId: hit.legId,
    priority: hit.priority ?? leg.priority ?? null,
    pointType: pt,
    pointTypeLabel: pt ? (POINT_TYPE_LABELS[pt] || pt) : null,
    tsIso: hit.tsIso,
    priceBnb: hit.priceBnb ?? null,
    anchorTickCount: hit.anchorTickCount ?? null,
  };
}

/**
 * CSV 序列化（BOM 便于 Excel；表头/行序由 columns 给定）。
 * @param {Array<Object>} rows
 * @param {Array<{key:string, label:string}>} columns
 * @returns {string} CSV 文本（含 ﻿ BOM）
 */
export function toCsv(rows, columns) {
  const esc = (v) => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const head = columns.map((c) => esc(c.label)).join(',');
  const lines = [head];
  for (const r of rows || []) {
    lines.push(columns.map((c) => esc(r[c.key])).join(','));
  }
  return '﻿' + lines.join('\n') + '\n';
}

/** 门行三元组 → 单行展示文本（报告用）：label | value | hit/activated/blocked */
export function fmtGateRow(g) {
  const flags = [];
  if (g.hit === true) flags.push('命中');
  if (g.activated === true) flags.push('激活');
  if (g.blocked === true) flags.push('拦截');
  const flag = flags.length ? ` [${flags.join('+')}]` : '';
  return `${g.label ?? g.id ?? '?'}${flag} ${g.blocked === true ? '🚫 ' : ''}${g.value ?? ''}`;
}
