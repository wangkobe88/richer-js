#!/usr/bin/env node
/**
 * 砸盘段卖家跨票团伙分析（本地纯计算；输入=tmp-wash-shape-scan 的 *.sellers.jsonl）
 * 找「反复一起出现在闪崩段卖出的钱包组」：两两 Jaccard / 同票共现次数 → 贪心聚团 → 团伙规模与跨票次数
 * 用法：node scripts/tmp-wash-crew.cjs <产物目录> [key=8/-50] [minCo=8]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const DIR = process.argv[2];
const KEY = process.argv[3] || '8/-50';
const MIN_CO = Number(process.argv[4] || 8);
if (!DIR) { console.error('缺产物目录'); process.exit(1); }

const recs = [];
for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.sellers.jsonl') && x.startsWith('win-'))) {
  for (const l of fs.readFileSync(path.join(DIR, f), 'utf8').split('\n').filter(Boolean)) {
    const r = JSON.parse(l);
    if (r.key === KEY) recs.push(r);
  }
}
console.log(`key=${KEY} 砸盘段票 ${recs.length}（flap ${recs.filter((r) => r.plat === 'flap').length} / fourmeme ${recs.filter((r) => r.plat === 'fourmeme').length}）`);
const wt = new Map();
for (const r of recs) for (const w of r.ws) { if (!wt.has(w)) wt.set(w, new Set()); wt.get(w).add(r.tok); }
// 只看出现在 ≥3 票的钱包（减少一次性卖家）
const freq = [...wt.entries()].filter(([, s]) => s.size >= 3).map(([w]) => w);
console.log(`出现在 ≥3 张砸盘段的钱包 ${freq.length}（全部卖家 ${wt.size}）`);
const pair = new Map();
for (const r of recs) {
  const ws = r.ws.filter((w) => wt.get(w).size >= 3);
  for (let i = 0; i < ws.length; i++) for (let j = i + 1; j < ws.length; j++) {
    const k = ws[i] < ws[j] ? ws[i] + '|' + ws[j] : ws[j] + '|' + ws[i];
    pair.set(k, (pair.get(k) || 0) + 1);
  }
}
const strong = [...pair.entries()].filter(([, c]) => c >= MIN_CO).sort((a, b) => b[1] - a[1]);
console.log(`共现 ≥${MIN_CO} 票的钱包对 ${strong.length}；top 25 对：`);
for (const [k, c] of strong.slice(0, 25)) console.log(`   ${c.toString().padStart(3)}  ${k.split('|').map((w) => w.slice(0, 10)).join('  ⇄  ')}`);

// 贪心聚团：按共现边连通分量（≥MIN_CO）
const adj = new Map();
for (const [k, c] of strong) { const [a, b] = k.split('|'); if (!adj.has(a)) adj.set(a, new Set()); if (!adj.has(b)) adj.set(b, new Set()); adj.get(a).add(b); adj.get(b).add(a); }
const seen = new Set(); const groups = [];
for (const w of adj.keys()) {
  if (seen.has(w)) continue;
  const st = [w]; const g = []; seen.add(w);
  while (st.length) { const x = st.pop(); g.push(x); for (const y of adj.get(x)) if (!seen.has(y)) { seen.add(y); st.push(y); } }
  groups.push(g);
}
groups.sort((a, b) => b.length - a.length);
console.log(`\n连通分量（团伙候选）${groups.length} 个；前 8 个：`);
for (const g of groups.slice(0, 8)) {
  // 团伙票 = 成员砸盘段票并集；同票同现度 = 每张团伙票里出现的成员数分布
  const tokCnt = new Map();
  for (const m of g) for (const t of wt.get(m)) tokCnt.set(t, (tokCnt.get(t) || 0) + 1);
  const dist = new Map();
  for (const c of tokCnt.values()) dist.set(c, (dist.get(c) || 0) + 1);
  const byPlat = { flap: 0, fourmeme: 0 };
  const tokPlat = new Map(recs.map((r) => [r.plat + ':' + r.tok, r.plat]));
  for (const t of tokCnt.keys()) { /* tok key 不带平台：按地址小写唯一 */ }
  console.log(`   团伙 ${g.length} 钱包 | 涉及砸盘段票 ${tokCnt.size} | 每票成员数分布: ${[...dist.entries()].sort((a, b) => a[0] - b[0]).map(([c, n]) => `${c}人×${n}票`).join(' ')}`);
  console.log(`      成员（各自动作的砸盘段票数）: ${g.map((m) => `${m.slice(0, 10)}×${wt.get(m).size}`).join('  ')}`);
}

// 可选：团伙成员落盘（供 182 侧逐票行为明细脚本使用）：第 5 个参数=输出 json 路径
const OUT = process.argv[5];
if (OUT) {
  const tokPlat = new Map();
  for (const r of recs) tokPlat.set(r.tok, r.plat);
  fs.writeFileSync(OUT, JSON.stringify({
    key: KEY, minCo: MIN_CO,
    groups: groups.slice(0, 12).map((g, i) => ({
      idx: i, members: g,
      tokens: [...new Set(g.flatMap((m) => [...wt.get(m)]))].map((t) => ({ tok: t, plat: tokPlat.get(t) || null })),
    })),
  }));
  console.log(`\n团伙成员已写出 ${OUT}（前 ${Math.min(groups.length, 12)} 个）`);
}
