// 77：T313 续二十六 续——未火低活「活跃度门直通」多召回的首买，按「买点那一笔是买入 / 卖出」拆；买入触发内部的单键扫描 + 置换零分布；
//     三方总览（现行 / 只直通 / 直通 + 卖单臂）。读 audit.cjs 的产物（75 号脚本同一批目录）。
//   用法：MM_AUDIT_DIR=<现行基线目录> MM_AUDIT_DIR_FB=<只直通实验目录> [MM_AUDIT_DIR_FB2=<直通 + 卖单臂实验目录>] \
//         node scripts/mm-gate-audit/77-unfired-selltick.js [段,…]
//   段：split（按触发拆）/ scan（买入触发内部单键扫描 + 置换）/ three（三方总览，须有 FB2 目录）；缺省全跑
//   ⚠判据读的是信号行 fire 因子表里的 anchorTickIsBuy（引擎在 fire 时刻算的值），不是事后按时刻重建。
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const DIR_A = process.env.MM_AUDIT_DIR || '';
const DIR_B = process.env.MM_AUDIT_DIR_FB || '';
const DIR_B2 = process.env.MM_AUDIT_DIR_FB2 || '';
if (!DIR_A || !DIR_B) { console.error('用法：MM_AUDIT_DIR=<现行基线目录> MM_AUDIT_DIR_FB=<只直通实验目录> [MM_AUDIT_DIR_FB2=<直通 + 卖单臂实验目录>] node 77-unfired-selltick.js [段,…]'); process.exit(2); }
const WIN = ['coll', 'w1', 'w2'];
const WINNAME = { coll: '金狗 68', w1: '窗口一', w2: '窗口二' };
const TYPE = 'unfired_low_activity';
const load = (dir, w) => zlib.gunzipSync(fs.readFileSync(path.join(dir, `audit-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const A = {}, B = {};
for (const w of WIN) { A[w] = load(DIR_A, w); B[w] = load(DIR_B, w); }
const B2 = DIR_B2 ? Object.fromEntries(WIN.map((w) => [w, load(DIR_B2, w)])) : null;
const keyOf = (r) => `${r.a}|${r.at}|${r.leg}`;
const isU = (r) => r.type === TYPE;
const BUY = (r) => r.tf.anchorTickIsBuy === 1;
const cls = (r) => (r.exec && Number.isFinite(r.pnl) ? (r.pnl > 1e-9 ? 1 : r.pnl < -1e-9 ? -1 : 0) : null);
const sumPnl = (xs) => xs.reduce((s, r) => s + (Number.isFinite(r.pnl) ? r.pnl : 0), 0);
const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
const f1 = (x) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(1) : 'NaN');
const st = (xs) => `${String(xs.length).padStart(2)} 回合｜盈 ${String(xs.filter((r) => cls(r) === 1).length).padStart(2)} 平 ${String(xs.filter((r) => cls(r) === 0).length).padStart(2)} 亏 ${String(xs.filter((r) => cls(r) === -1).length).padStart(2)}｜胜率 ${xs.length ? (xs.filter((r) => cls(r) === 1).length / xs.length * 100).toFixed(0).padStart(3) : '  -'}%｜Σ ${f4(sumPnl(xs)).padStart(8)} B`;
const tokenPnl = (rows) => { const m = new Map(); for (const r of rows) if (r.exec && Number.isFinite(r.pnl)) m.set(r.a, (m.get(r.a) || 0) + r.pnl); return m; };
const firstBuy = (rows) => { const m = new Map(); for (const r of rows) if (r.exec && isU(r) && (!m.has(r.a) || r.at < m.get(r.a).at)) m.set(r.a, r); return m; };
// 多召回的首买：只直通实验臂里成交、现行基线同一信号没成交的未火首买
const NEW = {};
for (const w of WIN) {
  const ma = new Map(A[w].map((r) => [keyOf(r), r]));
  NEW[w] = B[w].filter((r) => isU(r) && r.exec && Number.isFinite(r.pnl)).filter((r) => { const s = ma.get(keyOf(r)); return !(s && s.exec); });
}
const SEGS = (process.argv[2] || 'split,scan,three').split(',');
const has = (s) => SEGS.includes(s) || SEGS.includes('all');
for (const w of WIN) {
  const s = JSON.parse(fs.readFileSync(path.join(DIR_A, `audit-${w}.jsonl.gz.summary.json`), 'utf8'));
  console.log(`[数据 ${WINNAME[w]}] 现行 ${String(s.exp).slice(0, 8)}｜实验 ${String(JSON.parse(fs.readFileSync(path.join(DIR_B, `audit-${w}.jsonl.gz.summary.json`), 'utf8')).exp).slice(0, 8)}｜现行 Σpnl ${s.sumPnl.toFixed(4)} B（回合口径重算 ${f4(sumPnl(A[w]))} B${Math.abs(s.sumPnl - sumPnl(A[w])) > 1e-4 ? ' ⚠与摘要不符' : ''}）`);
}

if (has('split')) {
  console.log('\n═══ 1. 多召回的未火首买，按买点那一笔是买入 / 卖出拆（判据 anchorTickIsBuy）');
  for (const w of WIN) {
    const n = NEW[w];
    console.log(`【${WINNAME[w]}】${n.length} 回合｜买入触发 ${st(n.filter(BUY))}｜卖出触发 ${st(n.filter((r) => !BUY(r)))}`);
    // 一致性：anchorTickIsBuy 与 asis 定位的 fire tick 方向
    const all = B[w].filter((r) => isU(r) && r.exec && Number.isFinite(r.pnl));
    const dis = all.filter((r) => r.ft && r.ft[2] !== (BUY(r) ? 1 : 0)).length;
    console.log(`   一致性：未火成交 ${all.length} 条里 anchorTickIsBuy 与 fire tick 方向不一致 ${dis} 条`);
    // 票级：只在实验买到的票按首买触发拆
    const pa = tokenPnl(A[w]), pb = tokenPnl(B[w]), fb = firstBuy(B[w]);
    for (const [nm, f] of [['买入触发', BUY], ['卖出触发', (r) => !BUY(r)]]) {
      const ts = [...pb.keys()].filter((t) => !pa.has(t) && fb.has(t) && f(fb.get(t))).map((t) => pb.get(t));
      const s = ts.reduce((a, x) => a + x, 0);
      console.log(`   只在实验买到的票·${nm} ${String(ts.length).padStart(2)} 张：盈 ${ts.filter((x) => x > 1e-9).length} 平 ${ts.filter((x) => Math.abs(x) <= 1e-9).length} 亏 ${ts.filter((x) => x < -1e-9).length}｜Σ ${f4(s)} B`);
    }
    // 镜子：现行基线里被活跃度门拒的全部未火信号（含被更早信号抢先、没单独成交的）事后走势
    const lost = A[w].filter((r) => isU(r) && /^act_front/.test(r.xr || '') && r.oc && r.oc.entry && !r.oc.stale);
    const mean = (xs, k) => (xs.length ? (xs.reduce((s, r) => s + r.oc[k], 0) / xs.length).toFixed(1) : '-');
    for (const [nm, f] of [['买入触发', BUY], ['卖出触发', (r) => !BUY(r)]]) {
      const y = lost.filter(f);
      console.log(`   镜子·现行被活跃度门拒的未火信号 ${nm} ${y.length} 条：+5 分钟均值 ${mean(y, 'ret300')}%（为正 ${y.filter((r) => r.oc.ret300 > 0).length}）`);
    }
  }
}

if (has('scan')) {
  const W = ['w1', 'w2'];
  const S = {}; for (const w of W) S[w] = NEW[w].filter(BUY);
  const all = [...S.w1, ...S.w2];
  const cov = {}; for (const r of all) for (const k of Object.keys(r.tf || {})) if (num(r.tf[k]) !== null) cov[k] = (cov[k] || 0) + 1;
  const KEYS = Object.keys(cov).filter((k) => cov[k] >= all.length * 0.85);
  const QS = [0.25, 0.5, 0.75];
  const sides = []; for (const k of KEYS) for (const q of QS) for (const dir of ['ge', 'lt']) sides.push({ k, q, dir });
  const qtile = (arr, q) => { const v = [...arr].sort((a, b) => a - b); return v[Math.min(v.length - 1, Math.floor(q * v.length))]; };
  const stats = (rows, k, q, dir) => {
    const vals = rows.map((r) => num(r.tf[k])).filter((v) => v !== null);
    if (vals.length < rows.length * 0.85) return null;
    const t = qtile(vals, q);
    const keep = rows.filter((r) => { const v = num(r.tf[k]); return v === null ? false : (dir === 'ge' ? v >= t : v < t); });
    const c = [0, 0, 0]; for (const r of keep) c[cls(r) + 1]++;
    return { t, n: keep.length, win: c[2], loss: c[0], pnl: sumPnl(keep) };
  };
  const MIN_N = 12, MIN_WR = 0.6, MAX_LR = 0.25;
  const pass = (s) => W.every((w) => { const k = stats(S[w], s.k, s.q, s.dir); return !!k && k.n >= MIN_N && k.win / k.n >= MIN_WR && k.loss / k.n <= MAX_LR; });
  console.log(`\n═══ 2. 买入触发内部再做单键扫描（样本 窗口一 ${S.w1.length} / 窗口二 ${S.w2.length} 回合｜${KEYS.length} 键 × 3 分位 × 2 方向 = ${sides.length} 个切法）`);
  console.log(`   通过条件（两窗都满足）：保留侧 n ≥ ${MIN_N}、胜率 ≥ ${MIN_WR * 100}%、亏损率 ≤ ${MAX_LR * 100}%`);
  const real = sides.filter(pass);
  console.log(`   实测通过 ${real.length} 个：${real.map((s) => `${s.k} ${s.dir === 'ge' ? '≥' : '<'}p${QS.indexOf(s.q) === 0 ? 25 : QS.indexOf(s.q) === 1 ? 50 : 75}`).join('｜')}`);
  // 置换零分布：各窗内打乱盈亏标签
  let seed = 12345; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const counts = [];
  for (let it = 0; it < 200; it++) {
    const backup = {};
    for (const w of W) { backup[w] = S[w].map((r) => r.pnl); const lab = backup[w].slice(); for (let i = lab.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [lab[i], lab[j]] = [lab[j], lab[i]]; } S[w].forEach((r, i) => { r.pnl = lab[i]; }); }
    counts.push(sides.filter(pass).length);
    for (const w of W) S[w].forEach((r, i) => { r.pnl = backup[w][i]; });
  }
  counts.sort((a, b) => a - b);
  console.log(`   置换零分布（窗内打乱盈亏 200 次）通过个数：中位 ${counts[100]}｜p90 ${counts[180]}｜p95 ${counts[190]}｜最大 ${counts[199]}`);
  console.log(`   结论：实测通过数${real.length <= counts[100] ? '不高于' : '高于'}零分布中位——${real.length <= counts[100] ? '买入触发内部没有超过偶然的第二条' : '须逐条看'}`);
}

if (has('three') && B2) {
  console.log('\n═══ 3. 三方总览：现行 / 只直通 / 直通 + 卖单臂（票级胜率；回合口径净额与成本）');
  const agg = (D) => {
    let ex = [], cost = 0; const p = new Map();
    for (const w of WIN) { ex = ex.concat(D[w].filter((r) => r.exec && Number.isFinite(r.pnl))); cost += ex.slice(ex.length - D[w].filter((r) => r.exec && Number.isFinite(r.pnl)).length).reduce((s, r) => s + (r.cost || 0), 0); for (const [t, v] of tokenPnl(D[w])) p.set(`${w}|${t}`, v); }
    const wins = [...p.values()].filter((x) => x > 1e-9).length;
    return { ex: ex.length, toks: p.size, wins, net: sumPnl(ex), cost };
  };
  const line = (nm, D) => { const x = agg(D); return `${nm.padEnd(7)}｜成交 ${x.ex} 条 / ${x.toks} 票｜胜 ${x.wins}（${(x.wins / x.toks * 100).toFixed(1)}%）｜净额 ${f4(x.net)} B｜成本 ${x.cost.toFixed(1)} B｜收益率 ${f1(x.net / x.cost * 100)}%`; };
  for (const w of WIN) {
    for (const [tag, D] of [['现行', A], ['只直通', B], ['直通+臂', B2]]) { const one = Object.fromEntries(WIN.map((x) => [x, x === w ? D[x] : []])); console.log(`  ${WINNAME[w]} ${line(tag, one)}`); }
  }
  console.log(`  三窗合计 ${line('现行', A)}`);
  console.log(`  三窗合计 ${line('只直通', B)}`);
  console.log(`  三窗合计 ${line('直通+臂', B2)}`);
  console.log('\n═══ 4. 直通 + 卖单臂：自证与不变式');
  for (const w of WIN) {
    const ex = B2[w].filter((r) => isU(r) && r.exec && Number.isFinite(r.pnl));
    const cat = (r) => r.exec ? '成交' : (/^factor_gate/.test(r.xr || '') ? (r.xr === 'factor_gate_sell_tick_entry' ? '因子门拒·本臂' : '因子门拒·别的臂') : (r.xr || '其它'));
    const c = {}; for (const r of B2[w].filter(isU)) { const k = cat(r); c[k] = (c[k] || 0) + 1; }
    console.log(`  ${WINNAME[w]}｜未火信号漏斗：${Object.entries(c).map(([k, v]) => `${k} ${v}`).join('｜')}`);
    console.log(`     成交的未火首买 ${st(ex)}｜★其中卖出触发 ${ex.filter((r) => !BUY(r)).length} 条（应 0）｜rawHits 含本臂 ${ex.filter((r) => (r.rawHits || []).includes('sell_tick_entry')).length} 条（应 0）`);
    const uTok = new Set([...A[w], ...B2[w]].filter(isU).map((r) => r.a));
    const sigOf = (rows) => { const m = new Map(); for (const r of rows) { if (uTok.has(r.a)) continue; if (!m.has(r.a)) m.set(r.a, []); m.get(r.a).push([r.at, r.leg, r.exec, r.xr, r.fr, r.type].join('|')); } for (const a of m.values()) a.sort(); return m; };
    const sa = sigOf(A[w]), sb = sigOf(B2[w]);
    let same = 0, diff = 0; for (const t of new Set([...sa.keys(), ...sb.keys()])) { if (JSON.stringify(sa.get(t) || []) === JSON.stringify(sb.get(t) || [])) same++; else diff++; }
    const pa = tokenPnl(A[w]), pb = tokenPnl(B2[w]);
    const changed = [...new Set([...pa.keys(), ...pb.keys()])].filter((t) => Math.abs((pb.get(t) || 0) - (pa.get(t) || 0)) > 1e-9);
    const only = [...pb.keys()].filter((t) => !pa.has(t)).map((t) => pb.get(t));
    console.log(`     不变式：与未火无关的票 ${sa.size} 张，两臂信号序列逐条相同 ${same}｜不同 ${diff}｜净额有变化的票 ${changed.length} 张里与未火无关的 ${changed.filter((t) => !uTok.has(t)).length} 张（应 0）`);
    console.log(`     只在实验买到的票 ${only.length} 张：盈 ${only.filter((x) => x > 1e-9).length} 平 ${only.filter((x) => Math.abs(x) <= 1e-9).length} 亏 ${only.filter((x) => x < -1e-9).length}｜Σ ${f4(only.reduce((a, x) => a + x, 0))} B｜票级净额差 ${f4([...pb.keys()].reduce((a, t) => a + pb.get(t), 0) - [...pa.keys()].reduce((a, t) => a + pa.get(t), 0))} B`);
    const fb2 = B2[w].filter((r) => isU(r) && r.exec && Number.isFinite(r.pnl));
    const top = [...fb2].sort((p, q) => q.pnl - p.pnl).slice(0, 5);
    console.log(`     未火成交全部回合 ${st(fb2)}｜去掉盈得最多的 5 只后其余 ${fb2.length - 5} 回合 Σ ${f4(sumPnl(fb2) - sumPnl(top))} B（前 5：${top.map((r) => `${r.sym || r.a.slice(0, 10)} ${f4(r.pnl)}`).join('、')}）`);
  }
}

// ── roi：收益率摊薄归因（用户「新增的买入导致收益率下降比较大」→ 因子过滤救不了）──
if (has('roi')) {
  console.log('\n═══ 5. 收益率摊薄归因（票级：只在实验臂买到、对照没买到的票；成本=该票 exec 回合 cost 之和）');
  const firstBuy = (rows) => { const m = new Map(); for (const r of rows) if (r.exec && isU(r) && (!m.has(r.a) || r.at < m.get(r.a).at)) m.set(r.a, r); return m; };
  const tokenCost = (rows) => { const m = new Map(); for (const r of rows) if (r.exec && Number.isFinite(r.cost)) m.set(r.a, (m.get(r.a) || 0) + r.cost); return m; };
  const med = (xs) => { const v = xs.filter(Number.isFinite).sort((a, b) => a - b); return v.length ? v[v.length >> 1] : NaN; };
  for (const w of WIN) {
    const pa = tokenPnl(A[w]), pb = tokenPnl(B[w]), ca = tokenCost(A[w]), cb = tokenCost(B[w]);
    const only = [...pb.keys()].filter((t) => !pa.has(t)).map((t) => ({ t, pnl: pb.get(t), cost: cb.get(t) || 0 }));
    const win = only.filter((x) => x.pnl > 0.005), flat = only.filter((x) => Math.abs(x.pnl) <= 0.005), loss = only.filter((x) => x.pnl < -0.005);
    const s = (xs) => xs.reduce((a, x) => a + x.pnl, 0), c = (xs) => xs.reduce((a, x) => a + x.cost, 0);
    console.log(`【${WINNAME[w]}】只在实验买到的票 ${only.length} 张（成本 ${c(only).toFixed(1)} B）｜净额 ${f4(s(only))} B｜收益率 ${f1(s(only) / c(only) * 100)}%`);
    console.log(`   盈利 ${win.length} 张（+${f4(s(win))} B，收益率 ${f1(s(win) / c(win) * 100)}%）｜打平 ${flat.length} 张（${f4(s(flat))} B，白占 ${c(flat).toFixed(1)} B 成本）｜亏损 ${loss.length} 张（${f4(s(loss))} B，占 ${c(loss).toFixed(1)} B 成本）`);
  }
  const fb = {};
  for (const w of ['w1', 'w2']) { const pa = tokenPnl(A[w]), pb = tokenPnl(B[w]); const onlyT = new Set([...pb.keys()].filter((t) => !pa.has(t))); const m = firstBuy(B[w]); for (const [t, r] of m) if (onlyT.has(t)) fb[`${w}|${t}`] = { r, pnl: pb.get(t) }; }
  const ALL = Object.values(fb);
  const grp = (x) => (x.pnl > 0.005 ? '赢' : x.pnl < -0.005 ? '亏' : '平');
  const FACTS = ['currentVsLaunchPct', 'athVsLaunchPct', 'actTotalBnb30s', 'actTotalBnb', 'chg5Pct', 'chg30Pct', 'tradesPerSecSinceLaunch', 'sinceLaunchTrades', 'buyVolumeBnb', 'tokenAgeSec', 'anchor15sMaxBuyBnb', 'actBuyers', 'quietSpanMs', 'max5sRisePct', 'anchorTickBnb'];
  console.log('\n  打平 + 亏损 vs 盈利 的 15 个关键因子中位数（两窗合并，每格=中位｜样本量）：');
  console.log('  因子'.padEnd(26) + '盈利'.padStart(16) + '打平'.padStart(16) + '亏损'.padStart(16));
  for (const k of FACTS) {
    const by = { 赢: [], 平: [], 亏: [] };
    for (const x of ALL) { const v = num(x.r.tf[k]); if (v !== null) by[grp(x)].push(v); }
    if (!by['赢'].length && !by['亏'].length) continue;
    console.log('  ' + k.padEnd(26) + `${f1(med(by['赢']))}(${by['赢'].length})`.padStart(12) + `${f1(med(by['平']))}(${by['平'].length})`.padStart(12) + `${f1(med(by['亏']))}(${by['亏'].length})`.padStart(12));
  }
  const wins = ALL.filter((x) => grp(x) === '赢'), flats = ALL.filter((x) => grp(x) === '平'), losses = ALL.filter((x) => grp(x) === '亏');
  const sPnl = (xs) => xs.reduce((a, x) => a + x.pnl, 0);
  const tot = (D) => { let pnl = 0, cost = 0; for (const w of WIN) { const p = tokenPnl(D[w]); const c = tokenCost(D[w]); pnl += [...p.values()].reduce((a, x) => a + x, 0); for (const v of c.values()) cost += v; } return { pnl, cost }; };
  const tA = tot(A), tB = tot(B);
  const dropped = (flats.length + losses.length) * (0 + 0); // 占位，见下用成本差
  console.log(`\n  两窗合并：盈利 ${wins.length} / 打平 ${flats.length} / 亏损 ${losses.length} 张，新增票收益率 ${f1(sPnl(ALL) / (ALL.length * 0.2) * 100)}%（按每张 0.2 B 粗算）`);
  console.log(`  上限：事后完美滤掉打平 + 亏损，只留盈利 → 新增票收益率 ${f1(sPnl(wins) / (wins.length * 0.2) * 100)}%`);
  console.log(`  整体（三窗）：对照 ${f4(tA.pnl)} B / ${tA.cost.toFixed(1)} B 成本 / 收益率 ${f1(tA.pnl / tA.cost * 100)}%｜实验现状 ${f4(tB.pnl)} B / ${tB.cost.toFixed(1)} B / ${f1(tB.pnl / tB.cost * 100)}%｜实验滤掉打平+亏损后（成本 −${((flats.length + losses.length) * 0.2).toFixed(1)} B、净额 ${f4(tB.pnl - sPnl(flats) - sPnl(losses))}）→ 收益率 ${f1((tB.pnl - sPnl(flats) - sPnl(losses)) / (tB.cost - (flats.length + losses.length) * 0.2) * 100)}%`);
}
