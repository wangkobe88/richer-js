#!/usr/bin/env node
// 临时：mm_holder_stall 归因——PT158 vs PT155 两臂对比。
//   ①PT158 里被 mm_holder_stall 拦的票（blocked 含 mm_holder_stall 的信号），它们在 PT155 里是否成交、pnl 多少。
//   ②两臂成交票集合差异（PT155 独有=被拦没接盘 / PT158 独有=让渡资金多买的 / 共同=都买但盈亏可能不同）。
// 用法：MM_AUDIT_OLD=<pt155目录> MM_AUDIT_NEW=<pt158目录> node scripts/tmp-mm-holder-stall-attrib.cjs
'use strict';
const path = require('path'), fs = require('fs'), zlib = require('zlib');
const OLD = process.env.MM_AUDIT_OLD || 'logs/mm-audit-20261212-pt155';
const NEW = process.env.MM_AUDIT_NEW || 'logs/mm-audit-20261213-pt158';
const load = (dir, w) => zlib.gunzipSync(fs.readFileSync(path.join(dir, `audit-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map(JSON.parse);
const n = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);

const oldRows = [], newRows = [];
for (const w of ['w1', 'w2', 'w3']) { for (const r of load(OLD, w)) if (r.type === 'market_maker_regular_pit') oldRows.push({ w, ...r }); for (const r of load(NEW, w)) if (r.type === 'market_maker_regular_pit') newRows.push({ w, ...r }); }

// 成交票集合（exec=true 的地址 → Σpnl）
const execOf = (rows) => { const m = new Map(); for (const r of rows) if (r.exec) m.set(r.a, { sym: r.sym, w: r.w, pnl: (m.get(r.a)?.pnl || 0) + (n(r.pnl) || 0) }); return m; };
const oldExec = execOf(oldRows), newExec = execOf(newRows);
const onlyOld = [...oldExec.keys()].filter((a) => !newExec.has(a));
const onlyNew = [...newExec.keys()].filter((a) => !oldExec.has(a));
const both = [...oldExec.keys()].filter((a) => newExec.has(a));

console.log(`=== 做市币成交票集合对比 ===`);
console.log(`PT155 成交 ${oldExec.size} 票 / PT158 成交 ${newExec.size} 票`);
console.log(`共同成交 ${both.length} 票 / 仅 PT155 ${onlyOld.length} 票 / 仅 PT158 ${onlyNew.length} 票\n`);

// ① 被 mm_holder_stall 拦的票
console.log(`=== ① PT158 里被 mm_holder_stall 拦的信号（blocked 含 mm_holder_stall）===`);
const blockedSignals = newRows.filter((r) => Array.isArray(r.blocked) && r.blocked.includes('mm_holder_stall'));
const blockedAddrs = [...new Set(blockedSignals.map((r) => r.a))];
console.log(`被拦信号 ${blockedSignals.length} 条 / 涉及 ${blockedAddrs.length} 票`);
for (const a of blockedAddrs) {
    const sigs = blockedSignals.filter((r) => r.a === a);
    const sym = sigs[0].sym, w = sigs[0].w;
    const inOld = oldExec.get(a);
    const inNew = newExec.get(a);
    console.log(`  ${(sym||'?').slice(0,12).padEnd(12)} ${a.slice(0,10)}… ${w} 被拦 ${sigs.length} 信号 | PT155: ${inOld ? `成交 pnl ${inOld.pnl.toFixed(4)}` : '未成交'} | PT158: ${inNew ? `成交 pnl ${inNew.pnl.toFixed(4)}` : '未成交'}`);
}

// ② 两臂差异票
console.log(`\n=== ② 仅 PT155 成交（PT158 少买的票——被拦/没接盘）===`);
let onlyOldSum = 0;
for (const a of onlyOld) { const r = oldExec.get(a); onlyOldSum += r.pnl; console.log(`  ${(r.sym||'?').slice(0,12).padEnd(12)} ${a.slice(0,10)}… ${r.w} pnl ${r.pnl.toFixed(4)}`); }
console.log(`  合计 ${onlyOld.length} 票 Σ${onlyOldSum.toFixed(4)} B`);

console.log(`\n=== ③ 仅 PT158 成交（PT158 多买的票——资金让渡）===`);
let onlyNewSum = 0;
for (const a of onlyNew) { const r = newExec.get(a); onlyNewSum += r.pnl; console.log(`  ${(r.sym||'?').slice(0,12).padEnd(12)} ${a.slice(0,10)}… ${r.w} pnl ${r.pnl.toFixed(4)}`); }
console.log(`  合计 ${onlyNew.length} 票 Σ${onlyNewSum.toFixed(4)} B`);

console.log(`\n=== ④ 共同成交票的盈亏差异（|Δpnl| 最大前 15）===`);
const diffs = [];
for (const a of both) { const o = oldExec.get(a), nn = newExec.get(a); const d = nn.pnl - o.pnl; if (Math.abs(d) > 1e-6) diffs.push({ a, sym: nn.sym, w: nn.w, old: o.pnl, nw: nn.pnl, d }); }
diffs.sort((x, y) => Math.abs(y.d) - Math.abs(x.d));
console.log(`共同票里 pnl 变化的 ${diffs.length} 票（ΣΔ ${diffs.reduce((s, x) => s + x.d, 0).toFixed(4)} B）`);
for (const x of diffs.slice(0, 15)) console.log(`  ${(x.sym||'?').slice(0,12).padEnd(12)} ${x.a.slice(0,10)}… ${x.w} PT155 ${x.old.toFixed(4)} → PT158 ${x.nw.toFixed(4)}（Δ ${(x.d>=0?'+':'')+x.d.toFixed(4)}）`);
console.log(`\nATTRIB_OK`);
