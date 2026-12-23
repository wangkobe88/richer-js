#!/usr/bin/env node
'use strict';
/**
 * 正式 A2 门控误伤/覆盖评审工具（零 DB 零网络，只读）。
 *
 * 解决两类问题：
 *  1. `gate-injury-scan.cjs` 只输出「有拦截的臂」，零拦截臂缺席且按函数签名消费旧
 *     blockedGates 形态；本工具直接消费现行 `mm-gate-audit/audit.cjs` 输出（blocked[]
 *     字符串数组 / __wk 窗键），并按注册表 active pointType × policy.factorCheckArmActivate
 *     输出**全量覆盖矩阵**（零拦截臂也有一行，1:1 满足 A2 覆盖红线）。
 *  2. 新原则要求「金狗单门/多门阻挡逐票逐对拆解」：输出 golden sole blocks / golden
 *     multi blocks + exact pairs + multi-gate pair matrix，无需每个 agent 手写一次性脚本。
 *
 * 输入：
 *   --audit-dir <RUN_DIR/audit>  或 --audit-files a.jsonl.gz,b.jsonl
 *   --golden w0=golden-dog-w0/golden-dogs.json,w1=...  （或 --golden-dir <RUN_DIR> 自动找 golden-dog-<key>/golden-dogs.json）
 *   --types all|normal,high_hold_retail,...   （缺省：注册表 active:true ∪ audit 中出现的类型）
 *   --recent w0,wp
 *   --out <findings/gate-review.json>
 * 输出 JSON + 同名 .md；纯函数：normalizeRecord / analyzeGateReview / renderGateReviewMd。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const REPO_ROOT_DEFAULT = path.resolve(__dirname, '..', '..', '..');

function num(v) { return typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null); }
function mean(arr) { const a = arr.filter((x) => typeof x === 'number' && Number.isFinite(x)); return a.length ? +(a.reduce((s, x) => s + x, 0) / a.length).toFixed(4) : null; }
function median(arr) { const a = arr.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((x, y) => x - y); if (!a.length) return null; const m = Math.floor(a.length / 2); return +(a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2).toFixed(4); }
function winRate(arr) { const a = arr.filter((x) => typeof x === 'number' && Number.isFinite(x)); return a.length ? +((a.filter((x) => x > 0).length / a.length) * 100).toFixed(2) : null; }

function parseJsonl(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const s = line.trim(); if (!s) continue;
    try { out.push(JSON.parse(s)); } catch (_) { /* skip bad line */ }
  }
  return out;
}

function readAuditFile(file) {
  const buf = fs.readFileSync(file);
  return parseJsonl(file.endsWith('.gz') ? zlib.gunzipSync(buf).toString('utf8') : buf.toString('utf8'));
}

function windowKeyFromFile(file) {
  const m = path.basename(String(file || '')).match(/^audit-(.+?)\.jsonl(?:\.gz)?$/);
  return m ? m[1] : null;
}

/** 规范化当前/旧 audit record。 */
function normalizeRecord(r, idx = 0) {
  if (!r || typeof r !== 'object') return null;
  const blockedRaw = Array.isArray(r.blocked) ? r.blocked : [];
  const blockedGatesRaw = Array.isArray(r.blockedGates) ? r.blockedGates : [];
  const blocked = [];
  const seen = new Set();
  const addArm = (x) => {
    const arm = typeof x === 'string' ? x : (x && (x.arm || x.id || x.code)) || null;
    if (!arm || seen.has(arm)) return;
    seen.add(arm); blocked.push(arm);
  };
  for (const x of blockedRaw) addArm(x);
  if (!blocked.length) for (const x of blockedGatesRaw) addArm(x);
  const prim = r.prim && typeof r.prim === 'object' ? r.prim : {};
  const oc = r.oc && typeof r.oc === 'object' ? r.oc : {};
  const window = r.__wk || r.w || r.window || null;
  const token = String(r.a || r.token || '').toLowerCase() || null;
  const primaryArm = prim.code ? String(prim.code).replace(/^factor_gate_/, '') : (prim.arm || (typeof r.fr === 'string' ? r.fr.replace(/^factor_gate_/, '') : null));
  return {
    id: r.id || `rec-${idx}`,
    token, symbol: r.sym || r.symbol || null, window,
    pointType: r.type || r.pointType || 'unknown',
    leg: r.leg || r.legId || null,
    executed: r.exec === true,
    passed: r.gp === true || r.passed === true || (blocked.length === 0 && r.exec === true),
    blocked,
    sole: blocked.length === 1,
    primaryArm: primaryArm && blocked.includes(primaryArm) ? primaryArm : null,
    ret300: num(oc.ret300), ret600: num(oc.ret600), max600: num(oc.max600), min600: num(oc.min600),
    pnl: num(r.pnl), roiPct: num(r.roiPct),
  };
}

function loadGoldenMap(specs) {
  const byWin = {};
  for (const spec of specs) {
    const i = spec.indexOf('=');
    const wk = spec.slice(0, i); const file = spec.slice(i + 1);
    if (!wk || !file || !fs.existsSync(file)) continue;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.dogs) ? parsed.dogs : []);
    const map = new Map();
    for (const g of arr) {
      const a = String(g.address || g.token || '').toLowerCase();
      if (a) map.set(a, g);
    }
    byWin[wk] = map;
  }
  return byWin;
}

function autoGoldenSpecs(runDir) {
  const out = [];
  if (!runDir || !fs.existsSync(runDir)) return out;
  for (const name of fs.readdirSync(runDir)) {
    const m = name.match(/^golden-dog-(.+)$/);
    if (!m) continue;
    const f = path.join(runDir, name, 'golden-dogs.json');
    if (fs.existsSync(f)) out.push(`${m[1]}=${f}`);
  }
  return out.sort();
}

function loadArmRegistry(repoRoot, explicitTypes) {
  const router = require(path.join(repoRoot, 'src/market-analysis/point-type-router.js'));
  const armsByType = {};
  const all = router.POINT_TYPES || [];
  for (const t of all) {
    const pol = t.policy || {};
    const arms = Array.isArray(pol.factorCheckArmActivate) ? [...new Set(pol.factorCheckArmActivate)] : [];
    armsByType[t.id] = { active: t.active !== false, arms, label: t.label || '' };
  }
  let activeTypes;
  if (explicitTypes && explicitTypes.length) activeTypes = explicitTypes.filter((x) => armsByType[x]);
  else activeTypes = all.filter((t) => armsByType[t.id] && armsByType[t.id].active).map((t) => t.id);
  const fpSrc = fs.readFileSync(path.join(repoRoot, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  const armMeta = (code) => {
    const i = fpSrc.indexOf(`id: '${code}'`);
    if (i < 0) return { label: null, line: null };
    const seg = fpSrc.slice(i, i + 3000);
    const lm = seg.match(/label:\s*'([^']*)'/);
    const lm2 = seg.match(/line:\s*`([\s\S]*?)`/);
    const lm3 = seg.match(/line:\s*'([^']*)'/);
    let line = lm2 ? lm2[1] : (lm3 ? lm3[1] : null);
    if (line) line = line.replace(/\s+/g, ' ').slice(0, 500);
    return { label: lm ? lm[1] : null, line };
  };
  return { armsByType, activeTypes, armMeta };
}

function analyzeGateReview(records, opts = {}) {
  const armsByType = opts.armsByType || {};
  let activeTypes = opts.activeTypes && opts.activeTypes.length ? [...opts.activeTypes] : Object.keys(armsByType);
  const recentKeys = opts.recentKeys || ['w0', 'wp'];
  const goldenByWin = opts.goldenByWin || {};
  const armMeta = opts.armMeta || (() => ({ label: null, line: null }));
  const recs = records.map(normalizeRecord).filter(Boolean);
  const typesInData = [...new Set(recs.map((r) => r.pointType))];
  activeTypes = [...new Set([...activeTypes, ...typesInData.filter((t) => !activeTypes.includes(t))])];
  const windows = [...new Set(recs.map((r) => r.window).filter(Boolean))];

  const map = new Map();
  const bucket = (type, arm) => {
    const k = `${type}|${arm}`;
    if (!map.has(k)) map.set(k, {
      type, arm, blocked: 0, sole: 0, multi: 0, primary: 0,
      tokens: new Set(), windows: {}, ret300: [], ret600: [], max600: [], min600: [],
    });
    return map.get(k);
  };
  const execByType = {};
  const allBlocked = [];
  for (const r of recs) {
    if (r.executed) {
      const t = execByType[r.pointType] || (execByType[r.pointType] = { n: 0, wins: 0, pnlBnb: 0, rets: [] });
      t.n++; if (r.pnl != null) { t.pnlBnb += r.pnl; if (r.pnl > 1e-9) t.wins++; }
      if (r.ret300 != null) t.rets.push(r.ret300);
    }
    if (!r.blocked.length) continue;
    allBlocked.push(r);
    const g = r.window && goldenByWin[r.window] && r.token ? goldenByWin[r.window].get(r.token) : null;
    for (const arm of r.blocked) {
      const b = bucket(r.pointType, arm);
      b.blocked++; if (r.sole) b.sole++; else b.multi++;
      if (r.primaryArm === arm) b.primary++;
      if (r.token) b.tokens.add(r.token);
      if (r.window) b.windows[r.window] = (b.windows[r.window] || 0) + 1;
      if (r.ret300 != null) b.ret300.push(r.ret300);
      if (r.ret600 != null) b.ret600.push(r.ret600);
      if (r.max600 != null) b.max600.push(r.max600);
      if (r.min600 != null) b.min600.push(r.min600);
      if (g) {
        b.golden = b.golden || [];
        b.golden.push({ token: r.token, symbol: r.symbol || g.symbol || null, window: r.window, maxChangePercent: num(g.max_change_percent), bucket: g.bucket || null, sole: r.sole, blocked: r.blocked, ret300: r.ret300, max600: r.max600 });
      }
    }
  }
  const outByType = {};
  let activeArmsTotal = 0;
  for (const type of activeTypes) {
    const arms = (armsByType[type] && armsByType[type].arms) || [];
    activeArmsTotal += arms.length;
    outByType[type] = arms.map((arm) => {
      const b = map.get(`${type}|${arm}`);
      const meta = armMeta(arm);
      const base = {
        type, arm, label: meta.label, line: meta.line,
        blocked: 0, sole: 0, multi: 0, primary: 0, uniqueTokens: 0, windows: {},
        ret300: { n: 0, meanPct: null, medianPct: null, winRatePct: null, positiveCount: 0 },
        ret600: { n: 0, meanPct: null }, max600: { n: 0, meanPct: null, bigWinGte100: 0 }, min600: { n: 0, meanPct: null },
        golden: { total: 0, sole: 0, multi: 0, items: [] },
        reviewHint: 'no_block_seen_reask_would_readd',
        reviewPrompt: '按新原则：假设此门本来不存在，基于当前证据是否愿意重新加它？零拦截需给保留理由或登记清理。',
      };
      if (!b) return base;
      const ret300 = b.ret300;
      const goldenItems = b.golden || [];
      const hint = goldenItems.some((x) => x.sole) ? 'golden_sole_block_must_review'
        : goldenItems.length ? 'golden_multi_block_must_review'
          : (ret300.length && mean(ret300) > 0 ? 'positive_ret300_block_suspect'
            : 'negative_ret300_protective_but_reask');
      return {
        ...base,
        blocked: b.blocked, sole: b.sole, multi: b.multi, primary: b.primary, uniqueTokens: b.tokens.size, windows: b.windows,
        ret300: { n: ret300.length, meanPct: mean(ret300), medianPct: median(ret300), winRatePct: winRate(ret300), positiveCount: ret300.filter((x) => x > 0).length },
        ret600: { n: b.ret600.length, meanPct: mean(b.ret600) },
        max600: { n: b.max600.length, meanPct: mean(b.max600), bigWinGte100: b.max600.filter((x) => x >= 100).length },
        min600: { n: b.min600.length, meanPct: mean(b.min600) },
        golden: { total: goldenItems.length, sole: goldenItems.filter((x) => x.sole).length, multi: goldenItems.filter((x) => !x.sole).length, items: goldenItems.slice(0, 20) },
        reviewHint: hint,
        reviewPrompt: '按新原则：假设此门本来不存在，基于当前证据是否愿意重新加它？不愿/犹豫 → 必须给 remove/loosen/exempt 或登记待裁。',
      };
    });
  }
  // 金狗单门/多门逐票
  const goldenTokens = new Map();
  for (const r of allBlocked) {
    if (!r.token || !r.window) continue;
    const g = goldenByWin[r.window] && goldenByWin[r.window].get(r.token);
    if (!g) continue;
    const k = `${r.window}|${r.token}`;
    let x = goldenTokens.get(k);
    if (!x) {
      x = { token: r.token, symbol: r.symbol || g.symbol || null, window: r.window, maxChangePercent: num(g.max_change_percent), bucket: g.bucket || null, signals: [], soleBlockArms: {}, pairCounts: {}, unionArms: new Set() };
      goldenTokens.set(k, x);
    }
    x.signals.push({ id: r.id, pointType: r.pointType, blocked: r.blocked, sole: r.sole, primaryArm: r.primaryArm, ret300: r.ret300, ret600: r.ret600, max600: r.max600 });
    for (const a of r.blocked) x.unionArms.add(a);
    if (r.sole) x.soleBlockArms[r.blocked[0]] = (x.soleBlockArms[r.blocked[0]] || 0) + 1;
    if (r.blocked.length === 2) {
      const p = [...r.blocked].sort().join('|');
      x.pairCounts[p] = (x.pairCounts[p] || 0) + 1;
    }
  }
  const goldenSoleBlocks = [];
  const goldenMultiBlocks = [];
  for (const x of goldenTokens.values()) {
    const stats = {
      ret300: x.signals.map((s) => s.ret300).filter((v) => v != null),
      ret600: x.signals.map((s) => s.ret600).filter((v) => v != null),
      max600: x.signals.map((s) => s.max600).filter((v) => v != null),
    };
    const common = {
      token: x.token, symbol: x.symbol, window: x.window, maxChangePercent: x.maxChangePercent, bucket: x.bucket,
      signalCount: x.signals.length, unionArms: [...x.unionArms].sort(), soleBlockArms: x.soleBlockArms,
      pairCounts: x.pairCounts, bestRet300: stats.ret300.length ? Math.max(...stats.ret300) : null,
      meanRet300: mean(stats.ret300), meanRet600: mean(stats.ret600), max600Best: stats.max600.length ? Math.max(...stats.max600) : null,
      signals: x.signals.slice(0, 20),
    };
    if (Object.keys(x.soleBlockArms).length) goldenSoleBlocks.push(common);
    else if (Object.keys(x.pairCounts).length || [...x.unionArms].length > 1) goldenMultiBlocks.push(common);
  }
  const sortKey = (a) => (a.golden.sole ? 3e6 : 0) + a.golden.total * 1e4 + (a.blocked ? Math.max(-999, a.ret300.meanPct || -999) * 100 : 0) + a.blocked;
  for (const t of activeTypes) outByType[t].sort((a, b) => sortKey(b) - sortKey(a) || a.arm.localeCompare(b.arm));
  const unconfigured = [];
  for (const [k, b] of map) {
    const i = k.indexOf('|'); const type = k.slice(0, i); const arm = k.slice(i + 1);
    if (!activeTypes.includes(type) || !((armsByType[type] && armsByType[type].arms) || []).includes(arm)) {
      unconfigured.push({ type, arm, blocked: b.blocked, sole: b.sole });
    }
  }
  const execOut = {};
  for (const [t, e] of Object.entries(execByType)) execOut[t] = { n: e.n, wins: e.wins, winRatePct: e.n ? +((e.wins / e.n) * 100).toFixed(2) : null, pnlBnb: +e.pnlBnb.toFixed(4), meanRet300: mean(e.rets) };
  const coveredRows = activeTypes.reduce((n, t) => n + (outByType[t] || []).length, 0);
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    inputs: opts.inputs || {},
    activeTypes, activeArmsTotal, coveredRows,
    totals: {
      records: recs.length,
      blocked: allBlocked.length,
      executed: recs.filter((r) => r.executed).length,
      uniqueBlockedTokens: new Set(allBlocked.map((r) => r.token).filter(Boolean)).size,
      windows,
    },
    execByType: execOut,
    byTypeArm: outByType,
    unconfigured,
    golden: {
      tokens: goldenTokens.size,
      soleBlocks: goldenSoleBlocks.sort((a, b) => (b.maxChangePercent || 0) - (a.maxChangePercent || 0)),
      multiBlocks: goldenMultiBlocks.sort((a, b) => (b.maxChangePercent || 0) - (a.maxChangePercent || 0)),
    },
    notes: [
      '覆盖矩阵 = 注册表 active pointType × policy.factorCheckArmActivate 全量；零拦截臂也有一行（reviewHint=no_block_seen_reask_would_readd）。',
      '金狗 sole/multi 必须先审：不得用另一门兜底跳过；多门阻挡需列 exact pairs + union arms。',
      '本工具只产出线索与 stats，最终 verdict 由 skeptic/Lead 裁定（keep 必须写「愿意重新加它」的正面理由）。',
    ],
  };
}

function renderGateReviewMd(res) {
  const lines = [];
  lines.push('# 门控误伤/覆盖矩阵评审（gate-review 正式版）');
  lines.push('');
  lines.push(`- 生成：${res.generatedAt}`);
  lines.push(`- 输入 audit：${(res.inputs.auditFiles || []).length} 文件；records=${res.totals.records}；blocked=${res.totals.blocked}；executed=${res.totals.executed}`);
  lines.push(`- 类型=${res.activeTypes.length}；覆盖矩阵行=${res.coveredRows}（活跃门臂累计 ${res.activeArmsTotal}）；窗口=${(res.totals.windows || []).join(',')}`);
  lines.push('');
  lines.push('## 金狗单门阻挡（must review）');
  lines.push('| 窗口 | 金狗 | max% | 类型/门臂计数 | unionArms | bestRet300 | meanRet600 |');
  lines.push('|---|---|---:|---|---|---:|---:|');
  for (const g of res.golden.soleBlocks.slice(0, 100)) lines.push(`| ${g.window} | ${g.symbol || ''} ${g.token} | ${g.maxChangePercent ?? ''} | ${Object.entries(g.soleBlockArms).map(([k, v]) => `${k}:${v}`).join(' ')} | ${g.unionArms.join(',')} | ${g.bestRet300 ?? '—'} | ${g.meanRet600 ?? '—'} |`);
  lines.push('');
  lines.push('## 金狗多门/双门阻挡（exact pair + union，must review）');
  lines.push('| 窗口 | 金狗 | max% | 信号数 | unionArms | exactPairs | bestRet300 | meanRet300 | meanRet600 |');
  lines.push('|---|---|---:|---:|---|---|---:|---:|---:|');
  for (const g of res.golden.multiBlocks.slice(0, 150)) lines.push(`| ${g.window} | ${g.symbol || ''} ${g.token} | ${g.maxChangePercent ?? ''} | ${g.signalCount} | ${g.unionArms.join(',')} | ${Object.entries(g.pairCounts).map(([k, v]) => `${k}:${v}`).join(' ')} | ${g.bestRet300 ?? '—'} | ${g.meanRet300 ?? '—'} | ${g.meanRet600 ?? '—'} |`);
  lines.push('');
  lines.push('## 逐类型全量覆盖矩阵');
  for (const t of res.activeTypes) {
    const rows = res.byTypeArm[t] || [];
    lines.push('');
    lines.push(`### ${t}（${rows.length} 臂；executed=${res.execByType[t] ? `${res.execByType[t].n}/${res.execByType[t].winRatePct}%/${res.execByType[t].pnlBnb}B` : '—'}）`);
    lines.push('| 门臂 | 标签 | blocked | sole/multi/primary | 逐窗 | ret300均值/中位/胜率 | max600≥100 | 金狗(总/sole/multi) | hint |');
    lines.push('|---|---|---:|---|---|---:|---:|---|---|');
    for (const a of rows) lines.push(`| ${a.arm} | ${(a.label || '').replace(/\|/g, '/')} | ${a.blocked} | ${a.sole}/${a.multi}/${a.primary} | ${Object.entries(a.windows).map(([k, v]) => `${k}:${v}`).join(' ')} | ${a.ret300.meanPct ?? '—'}/${a.ret300.medianPct ?? '—'}/${a.ret300.winRatePct ?? '—'}% | ${a.max600.bigWinGte100} | ${a.golden.total}/${a.golden.sole}/${a.golden.multi} | ${a.reviewHint} |`);
  }
  if (res.unconfigured.length) {
    lines.push('');
    lines.push('## 非配置/非 policy 拦截（不计入覆盖矩阵）');
    for (const u of res.unconfigured) lines.push(`- ${u.type} / ${u.arm}: blocked=${u.blocked} sole=${u.sole}`);
  }
  lines.push('');
  lines.push('说明：' + res.notes.join(' '));
  return lines.join('\n') + '\n';
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[a.slice(2)] = true;
      else { out[a.slice(2)] = next; i++; }
    } else out._.push(a);
  }
  return out;
}
function splitList(v) { return v && v !== true ? String(v).split(',').map((s) => s.trim()).filter(Boolean) : []; }

function main(argv) {
  const args = parseArgs(argv);
  const repoRoot = args.root && args.root !== true ? path.resolve(args.root) : REPO_ROOT_DEFAULT;
  const auditDir = args['audit-dir'] && args['audit-dir'] !== true ? args['audit-dir'] : null;
  let auditFiles = splitList(args['audit-files']);
  const keysFilter = args.keys && args.keys !== true ? splitList(args.keys) : [];
  if (!auditFiles.length && auditDir && fs.existsSync(auditDir)) {
    auditFiles = fs.readdirSync(auditDir).filter((f) => /\.jsonl(?:\.gz)?$/.test(f)).sort().map((f) => path.join(auditDir, f));
  }
  if (keysFilter.length) auditFiles = auditFiles.filter((f) => keysFilter.includes(windowKeyFromFile(f)));
  if (!auditFiles.length) throw new Error('未找到审计文件（--audit-dir 或 --audit-files）');
  const records = [];
  for (const f of auditFiles) {
    const wk = windowKeyFromFile(f);
    for (const r of readAuditFile(f)) if (r && typeof r === 'object') records.push({ ...r, __wk: r.__wk || wk || null, w: r.w || r.window || wk || null });
  }
  const typesArg = args.types && args.types !== true ? splitList(args.types) : [];
  const registry = loadArmRegistry(repoRoot, typesArg.length ? typesArg : null);
  let goldenSpecs = splitList(args.golden);
  if (!goldenSpecs.length && args['golden-dir'] && args['golden-dir'] !== true) goldenSpecs = autoGoldenSpecs(args['golden-dir']);
  else if (!goldenSpecs.length && args['golden-dir'] !== false) {
    const inferred = auditDir ? path.dirname(auditDir) : null;
    if (inferred) goldenSpecs = autoGoldenSpecs(inferred);
  }
  const goldenByWin = loadGoldenMap(goldenSpecs);
  const recentKeys = splitList(args.recent);
  const res = analyzeGateReview(records, {
    armsByType: registry.armsByType, activeTypes: registry.activeTypes, armMeta: registry.armMeta,
    goldenByWin, recentKeys: recentKeys.length ? recentKeys : ['w0', 'wp'],
    inputs: { auditFiles, golden: goldenSpecs, recentKeys: recentKeys.length ? recentKeys : ['w0', 'wp'] },
  });
  if (args.out && args.out !== true) {
    fs.mkdirSync(path.dirname(args.out), { recursive: true });
    fs.writeFileSync(args.out, JSON.stringify(res, null, 2) + '\n');
    const md = args.out.replace(/\.json$/, '.md');
    fs.writeFileSync(md, renderGateReviewMd(res));
    console.log(JSON.stringify({ ok: true, out: args.out, md, coveredRows: res.coveredRows, activeArmsTotal: res.activeArmsTotal, goldenSole: res.golden.soleBlocks.length, goldenMulti: res.golden.multiBlocks.length }));
  } else {
    console.log(JSON.stringify(res, null, 2));
  }
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (e) { console.error(`GATE_REVIEW_ERROR ${e.stack || e.message}`); process.exitCode = 1; }
}

module.exports = { normalizeRecord, analyzeGateReview, renderGateReviewMd, loadGoldenMap, autoGoldenSpecs, windowKeyFromFile, loadArmRegistry, parseArgs };
