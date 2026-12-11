// 70：回补两腿「回补买点前成交还比较密」复核（T313 续二十二；静态、只读）
//   2026-12-11 用户「之前你提到的 “回补腿：买点处近 64 块块块有交易”，是什么意思」——
//   G = fire 因子表 `blockGapLe1Pct64 >= 44`：最近 65 笔成交里相邻两笔的块号差 <=1（同一块或相邻块）的占比。
//   ⚠「块块有交易」是续十五起沿用的叫法，说大了：七条做市门臂落地后，回补买点上这个键最高只有 73%（真·每块都有交易是 85~100），
//     G 拦的其实是「回补时这只票成交还比较密（平均一两个块一笔）」的那一半——详档交易台账 T313 续二十二。
// 用法：MM_AUDIT_DIR=<目录> node scripts/mm-gate-audit/70-recovery-blockgap.js [--list]
//   缺省目录 = 未加任何新臂的旧基线；看落地后的状态请指到 logs/mm-audit-20261211-7arms（fb6103d0 / ffa15e74 / a3bdf473）。
//   A 总览  B 阈值网格 + 两窗独立选线互验  C 命中拆分（回补类型 × 首买类型）  D 同族键重叠
//   E 对半切  F 事后走势  --list 逐条
'use strict';
const { DATA, WINNAME, ts } = require('./lib.js');
const { DATA: BDATA, blockPull } = require('./blib.js');
const REC = ['stall_recovery_reentry', 'downtrend_recovery_reentry'];
const MM = 'market_maker_regular_pit';
const COST = 0.2;
const LIST = process.argv.includes('--list');
const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
const stat = (rs) => ({ n: rs.length, win: rs.filter((r) => r.pnl > 0).length, sum: rs.reduce((s, r) => s + r.pnl, 0) });
const wrOf = (s) => (s.n ? (100 * s.win / s.n) : NaN);
const roiOf = (s) => (s.n ? (100 * s.sum / (s.n * COST)) : NaN);
const pct = (x, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '-');
const line = (rs) => { const s = stat(rs); return `${String(s.n).padStart(2)} 回合 盈 ${String(s.win).padStart(2)}｜胜率 ${pct(wrOf(s)).padStart(5)}%｜收益率 ${(roiOf(s) >= 0 ? '+' : '') + pct(roiOf(s))}%｜Σ ${f4(s.sum).padStart(8)} B`; };
const med = (a) => { const b = a.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((x, y) => x - y); return b.length ? b[b.length >> 1] : NaN; };
const num = (r, k) => { const v = r.tf && r.tf[k]; return typeof v === 'number' && Number.isFinite(v) ? v : null; };

const BLOCKS = Object.fromEntries(['coll', 'w1', 'w2'].map((w) => [w, new Map(BDATA[w].filter((b) => b.blocks && b.blocks.length).map((b) => [b.id, b]))]));
const R = {};
for (const w of ['w1', 'w2', 'coll']) {
    const rows = DATA[w].filter((r) => r.exec && Number.isFinite(r.pnl)).sort((a, b) => a.at.localeCompare(b.at));
    const first = {}; for (const r of rows) if (!first[r.a]) first[r.a] = r;
    R[w] = { rows, first, rec: rows.filter((r) => REC.includes(r.type)) };
}
const g = (r) => num(r, 'blockGapLe1Pct64'); // 买点处近 64 个相邻成交的块间隔 <=1 的占比（null = 证据不足）
const at = (r) => new Date(r.at).getTime();

for (const w of ['w1', 'w2', 'coll']) {
    const { rows, first, rec } = R[w];
    const all = stat(rows);
    const asis = {}; for (const r of rec) asis[r.asis] = (asis[r.asis] || 0) + 1;
    const withG = rec.filter((r) => g(r) !== null);
    console.log(`\n========== ${WINNAME[w]} ==========`);
    // A
    console.log(`A 回补两腿 ${line(rec)}｜整窗 ${all.n} 回合 胜率 ${pct(wrOf(all))}% 收益率 ${roiOf(all) >= 0 ? '+' : ''}${pct(roiOf(all))}%｜买点定位 ${JSON.stringify(asis)}`);
    for (const t of REC) console.log(`   ${ts(t)} ${line(rec.filter((r) => r.type === t))}`);
    console.log(`   blockGapLe1Pct64 取值（升序）：${withG.map((r) => g(r)).sort((x, y) => x - y).map((x) => x.toFixed(0)).join(' ')}｜中位 ${pct(med(withG.map((r) => g(r))))}%｜>=85（真·每块都有交易）${withG.filter((r) => g(r) >= 85).length} 回合｜>=75 ${withG.filter((r) => g(r) >= 75).length} 回合`);
    // B
    const after = (hit) => { const h = stat(hit); return { n: all.n - h.n, wr: 100 * (all.win - h.win) / (all.n - h.n), roi: 100 * (all.sum - h.sum) / ((all.n - h.n) * COST) }; };
    console.log('B 阈值网格（命中 = blockGapLe1Pct64 >= 线；「拿掉后」= 整窗去掉命中回合）');
    const grid = [];
    for (const T of [20, 25, 30, 35, 40, 44, 45, 50, 55, 60, 65, 70]) {
        const hit = rec.filter((r) => g(r) !== null && g(r) >= T), rest = rec.filter((r) => !(g(r) !== null && g(r) >= T));
        if (!hit.length) continue;
        const a = after(hit); grid.push({ T, hit, rest, a, gain: -stat(hit).sum });
        console.log(`   线 ${String(T).padStart(2)}：命中 ${line(hit)}｜余下 ${line(rest)}｜拿掉后 ${a.n} 回合 胜率 ${pct(a.wr)}% 收益率 ${a.roi >= 0 ? '+' : ''}${pct(a.roi)}%`);
    }
    // C
    const G = (r) => g(r) !== null && g(r) >= 44;
    const isM = (r) => first[r.a] && first[r.a].type === MM;
    console.log(`C 线 44 命中拆分：G∧首买做市 ${line(rec.filter((r) => G(r) && isM(r)))}｜G∧首买非做市 ${line(rec.filter((r) => G(r) && !isM(r)))}｜非G∧首买做市 ${line(rec.filter((r) => !G(r) && isM(r)))}｜非G∧首买非做市 ${line(rec.filter((r) => !G(r) && !isM(r)))}`);
    const ft = {}; for (const r of rec.filter(G)) (ft[ts(first[r.a] ? first[r.a].type : '?')] = ft[ts(first[r.a] ? first[r.a].type : '?')] || []).push(r);
    console.log(`   命中按首买类型：${Object.entries(ft).map(([k, rs]) => `${k} ${rs.length} 回合 盈 ${rs.filter((r) => r.pnl > 0).length} Σ ${f4(stat(rs).sum)}`).join('｜') || '—'}`);
    const rel = (r) => { const f0 = first[r.a]; return f0 && f0.oc && r.oc && f0.oc.entry ? (r.oc.entry / f0.oc.entry - 1) * 100 : NaN; };
    const hi = (r) => rel(r) >= 10, lo = (r) => rel(r) <= -10;
    console.log(`   回补价较首买价：追高（>=+10%）${line(rec.filter(hi))}｜低吸（<=-10%）${line(rec.filter(lo))}｜其间 ${line(rec.filter((r) => !hi(r) && !lo(r)))}`);
    console.log(`   其中 G 命中：追高 ${line(rec.filter((r) => G(r) && hi(r)))}｜低吸 ${line(rec.filter((r) => G(r) && lo(r)))}｜其间 ${line(rec.filter((r) => G(r) && !hi(r) && !lo(r)))}`);
    console.log(`   其中 未命中：追高 ${line(rec.filter((r) => !G(r) && hi(r)))}｜低吸 ${line(rec.filter((r) => !G(r) && lo(r)))}｜其间 ${line(rec.filter((r) => !G(r) && !hi(r) && !lo(r)))}`);
    // D
    const FAM = [
        ['近 4 个有交易块的大额买入 >=0.185 B（big_buy4）', (r, m) => m && m.big_buy4 != null && m.big_buy4 >= 0.184829],
        ['近 4 个有交易块涨 >=6.1%（all_rise4）', (r, m) => m && m.all_rise4 != null && m.all_rise4 >= 6.1098097],
        ['同块 >=2 钱包买入占买额 >=37.9%（bundle2WalletBnbSharePct）', (r) => { const v = num(r, 'bundle2WalletBnbSharePct'); return v !== null && v >= 37.9; }],
        ['近 16 个相邻成交块间隔 <=1 占比 >=37.5%（blockGapLe1Pct16）', (r) => { const v = num(r, 'blockGapLe1Pct16'); return v !== null && v >= 37.5; }],
        ['近 180 秒机器净买 >=0.003 B（machineNetBuy180）', (r) => { const v = num(r, 'machineNetBuy180'); return v !== null && v >= 0.003; }],
    ];
    const mOf = {}; for (const r of rec) { const b = BLOCKS[w].get(r.id); mOf[r.id] = b ? blockPull({ ...r, blocks: b.blocks, tailAll: b.tailAll, tail: b.tail, b2w: b.b2w }) : null; }
    console.log('D 同族键（续二十二 单因子扫描里与 G 同向的前几名）各自的读数、与 G 的重叠');
    let union = new Set(rec.filter(G).map((r) => r.id));
    for (const [name, fn] of FAM) {
        const hit = rec.filter((r) => fn(r, mOf[r.id]));
        for (const r of hit) union.add(r.id);
        const both = hit.filter(G);
        console.log(`   ${name}：命中 ${line(hit)}｜其中也是 G ${both.length}｜G 命中 ${rec.filter(G).length} 里被它覆盖 ${both.length}｜只它不是 G ${line(hit.filter((r) => !G(r)))}`);
    }
    const u = rec.filter((r) => union.has(r.id));
    console.log(`   并集（G ∪ 五条）${line(u)}｜并集之外 ${line(rec.filter((r) => !union.has(r.id)))}`);
    // E
    const sorted = rec.slice().sort((x, y) => at(x) - at(y)); const h1 = sorted.slice(0, sorted.length >> 1), h2 = sorted.slice(sorted.length >> 1);
    console.log(`E 对半切（按时间）：前半 G 命中 ${line(h1.filter(G))}｜后半 G 命中 ${line(h2.filter(G))}｜前半未命中 ${line(h1.filter((r) => !G(r)))}｜后半未命中 ${line(h2.filter((r) => !G(r)))}`);
    // F
    const oc = (rs, k) => med(rs.map((r) => (r.oc && typeof r.oc[k] === 'number' ? r.oc[k] : NaN)));
    console.log(`F 事后走势（中位）：G 命中 买后 10 分钟 最低 ${pct(oc(rec.filter(G), 'min600'))}% 最高 ${pct(oc(rec.filter(G), 'max600'))}%｜5 分钟 ${pct(oc(rec.filter(G), 'ret300'))}%｜未命中 最低 ${pct(oc(rec.filter((r) => !G(r)), 'min600'))}% 最高 ${pct(oc(rec.filter((r) => !G(r)), 'max600'))}%｜5 分钟 ${pct(oc(rec.filter((r) => !G(r)), 'ret300'))}%`);
    if (LIST) for (const r of rec.slice().sort((x, y) => (g(y) ?? -1) - (g(x) ?? -1))) {
        const f0 = first[r.a];
        console.log(`   ${G(r) ? '★' : ' '} ${r.sym} ${r.a}｜${ts(r.type)}｜首买 ${f0 ? ts(f0.type) + ' ' + f4(f0.pnl) : '?'}（${f0 ? ((at(r) - at(f0)) / 60000).toFixed(0) + ' 分钟前' : '-'}）｜回补价较首买价 ${rel(r) >= 0 ? '+' : ''}${pct(rel(r))}%｜票龄 ${pct(r.tf.tokenAgeSec, 0)}s 笔数 ${r.tf.sinceLaunchTrades}｜近 64 间隔 <=1 占比 ${g(r) === null ? '空' : g(r).toFixed(1) + '%'}（近 16 ${pct(num(r, 'blockGapLe1Pct16'))}%）｜较发行价 +${pct(r.tf.currentVsLaunchPct, 0)}%｜${r.asis}｜pnl ${f4(r.pnl)}（${(100 * r.pnl / COST).toFixed(1)}%）｜买后 10 分钟 最高 ${pct(r.oc && r.oc.max600)}% 最低 ${pct(r.oc && r.oc.min600)}%｜${r.at}`);
    }
}
// B 续：两窗独立选线互验
console.log('\nB 续 两窗独立选线互验（各窗选「拿掉后本窗 Σ 提升最大」的线，套到另一窗）');
const pick = (w) => { let best = null; for (const T of [20, 25, 30, 35, 40, 44, 45, 50, 55, 60, 65, 70]) { const hit = R[w].rec.filter((r) => g(r) !== null && g(r) >= T); if (!hit.length) continue; const s = -stat(hit).sum; if (!best || s > best.s) best = { T, s }; } return best; };
for (const [a, b] of [['w1', 'w2'], ['w2', 'w1']]) {
    const p = pick(a); const hitB = R[b].rec.filter((r) => g(r) !== null && g(r) >= p.T);
    console.log(`   ${WINNAME[a]} 选线 ${p.T}（拿掉 Σ ${f4(p.s)} B）→ 套到 ${WINNAME[b]}：${line(hitB)}`);
}
