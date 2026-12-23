#!/usr/bin/env node
'use strict';
/**
 * 已有 pointType 门/因子「误伤 / 放宽 / 拆门」审计扫描器（零 DB 零网络，v0.2.15）。
 *
 * 输入：strategy-loop run 归档的全信号审计文件（`audit/audit-*.jsonl` 或 `.jsonl.gz`，
 * 每条 record 含 type/a/sym/at/w/blocked/blockedGates/prim/exec/oc.*）；或 182 产出的同格式审计。
 * 输出：按「拦截臂 × pointType」汇总被拦信号的规模、sole/多臂、逐窗、反事实收益
 * （oc.ret300 / max600 / min600 等）与高误伤样例，供 loop-pointtype-injury-analyst
 * 判断「哪些门/阈值可能过严（误伤）→ 放宽阈值 / 拆门 / 豁免分支」，形成提案进入全局 A/B。
 *
 * 纯函数：normalizeAuditRecord / scanGateInjury / renderInjuryMd。
 *
 * 用法：
 *   node gate-injury-scan.cjs --audit-dir <RUN_DIR/audit> [--type <pointType>] \
 *        [--out <RUN_DIR/findings/gate-injury.json>] [--max-examples 30] [--min-ret 0]
 *   也支持 --audit-files a.jsonl.gz,b.jsonl
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SCHEMA_VERSION = 1;

function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function numOrNull(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }
function median(arr) {
  const a = arr.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : +((a[m - 1] + a[m]) / 2).toFixed(4);
}
function mean(arr) {
  const a = arr.filter((x) => typeof x === 'number' && Number.isFinite(x));
  if (!a.length) return null;
  return +(a.reduce((s, x) => s + x, 0) / a.length).toFixed(4);
}
function winRate(arr) {
  const a = arr.filter((x) => typeof x === 'number' && Number.isFinite(x));
  if (!a.length) return null;
  return +((a.filter((x) => x > 0).length / a.length) * 100).toFixed(2);
}

/** 标准化一条 audit record（兼容压缩/字段缺失/旧版记录） */
function normalizeAuditRecord(r, idx = 0) {
  if (!isObj(r)) return null;
  const blockedGatesObj = Array.isArray(r.blockedGates) ? r.blockedGates.filter(isObj) : [];
  const blockedRaw = Array.isArray(r.blocked) ? r.blocked : [];
  // 兼容两种 audit 形态：
  //   旧：blockedGates:[{id,label,category,...}]
  //   新（scripts/mm-gate-audit/audit.cjs 现行）：blocked:['armA','armB'] + hit/rawHits/prim/gp
  const blockedGates = blockedGatesObj.length
    ? blockedGatesObj
    : blockedRaw.map((x) => (isObj(x) ? x : { arm: String(x) }));
  const oc = isObj(r.oc) ? r.oc : {};
  const prim = isObj(r.prim) ? r.prim : {};
  const primaryArm = prim.code ? String(prim.code).replace(/^factor_gate_/, '') : (prim.arm || (r.fr ? String(r.fr).replace(/^factor_gate_/, '') : null) || null);
  return {
    id: r.id || `rec-${idx}`,
    token: String(r.a || r.token || '').toLowerCase() || null,
    symbol: r.sym || r.symbol || null,
    window: r.w || r.window || r.__wk || null,
    pointType: r.type || r.pointType || null,
    leg: r.leg || r.legId || null,
    executed: r.exec === true,
    passed: r.gp === true || r.passed === true || r.fp === true || (blockedGates.length === 0 && r.exec === true),
    primaryGate: prim.gate || r.primGate || null,
    primaryArm,
    blockedCount: blockedGates.length,
    blockedGates: blockedGates.map((g) => ({
      arm: g.arm || g.id || g.code || '(unknown)',
      code: g.code || null,
      label: g.label || null,
      category: g.category || null,
      value: g.value ?? null,
    })),
    oc: {
      entry: numOrNull(oc.entry),
      ret30: numOrNull(oc.ret30),
      ret60: numOrNull(oc.ret60),
      ret120: numOrNull(oc.ret120),
      ret300: numOrNull(oc.ret300),
      ret600: numOrNull(oc.ret600),
      max600: numOrNull(oc.max600),
      min600: numOrNull(oc.min600),
    },
  };
}

function emptyArmBucket(arm, meta = {}) {
  return {
    arm,
    label: meta.label || null,
    category: meta.category || null,
    blockedSignals: 0,
    soleSignals: 0,
    multiSignals: 0,
    tokens: new Set(),
    windows: {},
    ret300: [],
    max600: [],
    min600: [],
    ret300Pos: 0,
    bigWinCount: 0,
    examples: [],
  };
}

function finalizeArm(b) {
  const ret300 = b.ret300;
  return {
    arm: b.arm,
    label: b.label,
    category: b.category,
    blockedSignals: b.blockedSignals,
    soleSignals: b.soleSignals,
    multiSignals: b.multiSignals,
    uniqueTokens: b.tokens.size,
    windows: b.windows,
    ret300: {
      n: ret300.length,
      meanPct: mean(ret300),
      medianPct: median(ret300),
      winRatePct: winRate(ret300),
      positiveCount: b.ret300Pos,
      thresholdNegCount: ret300.filter((x) => x <= 0).length,
    },
    max600: { n: b.max600.length, meanPct: mean(b.max600), bigWinGte100Count: b.bigWinCount },
    min600: { n: b.min600.length, meanPct: mean(b.min600) },
    // 误伤嫌疑分（仅用于排序，不是裁决）：被拦信号反事实 ret300 均值越高越值得审核放宽/拆门
    injurySuspectScore: mean(ret300) == null ? null : +(mean(ret300) * Math.sqrt(Math.max(1, b.blockedSignals))).toFixed(3),
    examples: b.examples.sort((x, y) => (y.ret300 ?? -1e9) - (x.ret300 ?? -1e9)).slice(0, 20),
  };
}

/**
 * 汇总误伤审计（纯函数）。
 * @param {Array} records - raw audit records
 * @param {Object} opts - {pointType, maxExamples, minRet}
 */
function scanGateInjury(records, opts = {}) {
  const pointTypeFilter = opts.pointType || null;
  const maxExamples = opts.maxExamples != null ? Number(opts.maxExamples) : 30;
  const minRet = opts.minRet != null ? Number(opts.minRet) : null;
  const normalized = (records || []).map(normalizeAuditRecord).filter(Boolean);
  const byArm = new Map();
  const byTypeArm = new Map();
  const byType = new Map();
  const highInjury = [];
  let scopedRecords = 0;
  let blockedRecords = 0;
  let executedRecords = 0;

  for (const r of normalized) {
    if (pointTypeFilter && r.pointType !== pointTypeFilter) continue;
    scopedRecords++;
    if (!byType.has(r.pointType)) byType.set(r.pointType, { type: r.pointType, records: 0, blocked: 0, executed: 0, blockedReturn300: [], tokens: new Set() });
    const t = byType.get(r.pointType);
    t.records++;
    t.tokens.add(r.token);
    if (r.executed) { t.executed++; executedRecords++; }
    const isBlocked = r.blockedCount > 0;
    if (!isBlocked) continue;
    blockedRecords++;
    t.blocked++;
    if (r.oc.ret300 != null) t.blockedReturn300.push(r.oc.ret300);
    const isSole = r.blockedGates.length === 1;
    const isBig = r.oc.max600 != null && r.oc.max600 >= 100;
    const isSuspect = (r.oc.ret300 != null && r.oc.ret300 > 0) || isBig;
    if (isSuspect && (minRet == null || (r.oc.ret300 != null ? r.oc.ret300 >= minRet : true))) {
      highInjury.push({
        signalId: r.id, token: r.token, symbol: r.symbol, window: r.window,
        pointType: r.pointType, leg: r.leg, sole: isSole,
        blockedArms: r.blockedGates.map((g) => g.arm),
        primaryArm: r.primaryArm,
        ret300: r.oc.ret300, max600: r.oc.max600, min600: r.oc.min600,
      });
    }
    // 每臂只记一次（同 record 同臂去重）
    const seen = new Set();
    for (const g of r.blockedGates) {
      if (seen.has(g.arm)) continue;
      seen.add(g.arm);
      const bump = (map) => {
        if (!map.has(g.arm)) map.set(g.arm, emptyArmBucket(g.arm, g));
        const b = map.get(g.arm);
        b.label = b.label || g.label;
        b.category = b.category || g.category;
        b.blockedSignals++;
        if (isSole) b.soleSignals++; else b.multiSignals++;
        if (r.token) b.tokens.add(r.token);
        const w = r.window || 'unknown';
        b.windows[w] = (b.windows[w] || 0) + 1;
        if (r.oc.ret300 != null) {
          b.ret300.push(r.oc.ret300);
          if (r.oc.ret300 > 0) b.ret300Pos++;
        }
        if (r.oc.max600 != null) {
          b.max600.push(r.oc.max600);
          if (r.oc.max600 >= 100) b.bigWinCount++;
        }
        if (r.oc.min600 != null) b.min600.push(r.oc.min600);
        if (isSuspect) {
          b.examples.push({
            signalId: r.id, token: r.token, symbol: r.symbol, window: r.window,
            pointType: r.pointType, sole: isSole, ret300: r.oc.ret300, max600: r.oc.max600, min600: r.oc.min600,
          });
        }
      };
      bump(byArm);
      const typeKey = r.pointType || '(unknown)';
      if (!byTypeArm.has(typeKey)) byTypeArm.set(typeKey, new Map());
      bump(byTypeArm.get(typeKey));
    }
  }

  const armArray = Array.from(byArm.values()).map(finalizeArm).sort((a, b) => (b.injurySuspectScore || -1e9) - (a.injurySuspectScore || -1e9));
  const byTypeArmObj = {};
  for (const [type, map] of byTypeArm.entries()) {
    byTypeArmObj[type] = Array.from(map.values()).map(finalizeArm).sort((a, b) => (b.injurySuspectScore || -1e9) - (a.injurySuspectScore || -1e9));
  }
  const byTypeObj = {};
  for (const [type, t] of byType.entries()) {
    byTypeObj[type] = {
      type, records: t.records, blocked: t.blocked, executed: t.executed,
      uniqueTokens: t.tokens.size,
      blockedRet300MeanPct: mean(t.blockedReturn300),
      blockedRet300MedianPct: median(t.blockedReturn300),
      blockedRet300WinRatePct: winRate(t.blockedReturn300),
    };
  }
  highInjury.sort((a, b) => (b.ret300 ?? -1e9) - (a.ret300 ?? -1e9));
  return {
    schemaVersion: SCHEMA_VERSION,
    kind: 'strategy-loop-gate-injury-scan',
    generatedAt: new Date().toISOString(),
    inputs: opts.inputFiles || [],
    opts: { pointType: pointTypeFilter, maxExamples, minRet },
    totals: {
      records: scopedRecords,
      totalInputRecords: normalized.length,
      blockedRecords,
      executedRecords,
      armCount: armArray.length,
      typeCount: Object.keys(byTypeObj).length,
      highInjurySignalCount: highInjury.length,
    },
    byType: byTypeObj,
    byArm: armArray,
    byTypeArm: byTypeArmObj,
    highInjurySignals: highInjury.slice(0, maxExamples),
    notes: [
      '误伤嫌疑分（injurySuspectScore）仅用于排序线索，不是放行/拆门裁决；须结合核心样本、逐窗（近期优先）、sole/多臂、机制与全局 A/B 验证。',
      'ret300/max600 为信号反事实前瞻收益（audit 口径）；被拦信号数量大且 ret300 均值正/大涨幅样例多 => 该门/阈值可能有误伤，进入「放宽阈值 / 拆门 / 豁免分支」候选评估。',
      '被多臂共同拦的信号（multiSignals）不能单独归因给某一臂；拆臂前须做 sole / primary / 多臂拆分与去掉本臂后仍被谁拦的核验。',
      '近期窗口优先（w0/w1）；旧窗好不能抵消近期退化；任何候选仍必须进入 skeptic pre_ab + 全局五窗 A/B（不是只跑金狗或子集）。',
    ],
  };
}

function parseJsonlText(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    try { out.push(JSON.parse(s)); } catch (_) { /* 忽略坏行 */ }
  }
  return out;
}

function readAuditFile(file) {
  const buf = fs.readFileSync(file);
  const text = file.endsWith('.gz') ? zlib.gunzipSync(buf).toString('utf8') : buf.toString('utf8');
  return parseJsonlText(text);
}

function windowKeyFromFile(file) {
  const bn = path.basename(String(file || ''));
  const m = bn.match(/^audit-(.+?)\.jsonl(?:\.gz)?$/);
  return m ? m[1] : null;
}

function listAuditFiles({ auditDir, auditFiles }) {
  if (Array.isArray(auditFiles) && auditFiles.length) return auditFiles;
  if (!auditDir) return [];
  if (!fs.existsSync(auditDir)) return [];
  return fs.readdirSync(auditDir)
    .filter((f) => /\.jsonl(\.gz)?$/.test(f))
    .sort()
    .map((f) => path.join(auditDir, f));
}

function renderInjuryMd(res) {
  const lines = [];
  lines.push('# 已有 pointType 门/因子误伤审计（gate-injury-scan）');
  lines.push('');
  lines.push(`- 生成时间：${res.generatedAt}`);
  lines.push(`- 输入：${(res.inputs || []).join(', ') || '(none)'}`);
  lines.push(`- 统计：records=${res.totals.records}，blocked=${res.totals.blockedRecords}，arms=${res.totals.armCount}，高误伤嫌疑信号=${res.totals.highInjurySignalCount}`);
  lines.push('');
  lines.push('## 按 pointType × 门臂（按误伤嫌疑分排序）');
  for (const [type, arms] of Object.entries(res.byTypeArm || {})) {
    lines.push('');
    lines.push(`### ${type}`);
    lines.push('| 门臂 | 标签 | 被拦信号 | sole/multi | 唯一票 | 逐窗 | ret300均值 | ret300中位 | 正收益占比 | max600≥100 | 误伤嫌疑分 |');
    lines.push('|---|---|---:|---|---:|---|---:|---:|---:|---:|---:|');
    for (const a of arms.slice(0, 60)) {
      lines.push(`| ${a.arm} | ${a.label || ''} | ${a.blockedSignals} | ${a.soleSignals}/${a.multiSignals} | ${a.uniqueTokens} | ${Object.entries(a.windows).map(([k, v]) => `${k}:${v}`).join(' ')} | ${a.ret300.meanPct ?? '—'} | ${a.ret300.medianPct ?? '—'} | ${a.ret300.winRatePct ?? '—'}% | ${a.max600.bigWinGte100Count} | ${a.injurySuspectScore ?? '—'} |`);
    }
  }
  lines.push('');
  lines.push('## 高误伤嫌疑信号样例（ret300 正 / max600≥100）');
  lines.push('| 窗口 | pointType | 票 | 信号 | sole | 拦截臂 | ret300 | max600 |');
  lines.push('|---|---|---|---|---|---|---:|---:|');
  for (const s of res.highInjurySignals || []) {
    lines.push(`| ${s.window || ''} | ${s.pointType || ''} | ${s.symbol || ''} ${s.token || ''} | ${s.signalId || ''} | ${s.sole} | ${(s.blockedArms || []).join(',')} | ${s.ret300 ?? '—'} | ${s.max600 ?? '—'} |`);
  }
  lines.push('');
  lines.push('## 说明与红线');
  for (const n of res.notes || []) lines.push(`- ${n}`);
  lines.push('');
  return lines.join('\n');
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
  const args = parseArgs(argv);
  const auditDir = args['audit-dir'] && args['audit-dir'] !== true ? args['audit-dir'] : null;
  const auditFiles = args['audit-files'] && args['audit-files'] !== true ? String(args['audit-files']).split(',').map((s) => s.trim()).filter(Boolean) : [];
  const files = listAuditFiles({ auditDir, auditFiles });
  if (!files.length) throw new Error('未找到审计文件（--audit-dir 或 --audit-files）');
  let records = [];
  for (const f of files) {
    const wk = windowKeyFromFile(f);
    for (const r of readAuditFile(f)) {
      if (r && typeof r === 'object') records.push({ ...r, __wk: r.__wk || wk || null, w: r.w || r.window || wk || null });
    }
  }
  const res = scanGateInjury(records, {
    inputFiles: files,
    pointType: args.type && args.type !== true ? args.type : null,
    maxExamples: args['max-examples'] != null ? Number(args['max-examples']) : 30,
    minRet: args['min-ret'] != null ? Number(args['min-ret']) : null,
  });
  if (args.out && args.out !== true) {
    fs.mkdirSync(path.dirname(args.out), { recursive: true });
    fs.writeFileSync(args.out, JSON.stringify(res, null, 2) + '\n');
    const md = args.out.replace(/\.json$/, '.md');
    fs.writeFileSync(md, renderInjuryMd(res));
    console.log(JSON.stringify({ ok: true, out: args.out, md, totals: res.totals }));
  } else {
    console.log(JSON.stringify(res, null, 2));
  }
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (e) { console.error(`GATE_INJURY_ERROR ${e.message}`); process.exitCode = 1; }
}

module.exports = { SCHEMA_VERSION, normalizeAuditRecord, scanGateInjury, renderInjuryMd, readAuditFile, listAuditFiles, windowKeyFromFile };
