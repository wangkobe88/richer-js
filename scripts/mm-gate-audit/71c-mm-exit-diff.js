// 71c：做市币卖出侧对拍的逐票离场对照（T313 续二十三；本地跑，零 DB）——对照臂与实验臂各自的 path-*.jsonl.gz（71-mm-faststop-path.cjs 产物）
//   逐票（首买是做市币的票）比：两臂的回合盈亏、各自是怎么离场的（卖腿 / 买入后第几秒 / 离场涨跌）、Δ。
// 用法：MM_AUDIT_DIR=<对照目录> node scripts/mm-gate-audit/71c-mm-exit-diff.js <实验目录> <变体名> [窗口键或名,…＝coll,w1,w2]
//   对照文件 = <对照目录>/path-<窗>.jsonl.gz；实验文件 = <实验目录>/path-<变体名>-<窗>.jsonl.gz
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const CTRL_DIR = process.env.MM_AUDIT_DIR || path.resolve(__dirname, '..', '..', 'logs/mm-audit-20261211-7arms');
const [EXP_DIR, VARIANT, NAMES] = process.argv.slice(2);
if (!EXP_DIR || !VARIANT) { console.error('用法：MM_AUDIT_DIR=<对照目录> node 71c-mm-exit-diff.js <实验目录> <变体名> [窗口名,…]'); process.exit(2); }
const NAME2KEY = { coll: 'coll', w1: 'w1', w2: 'w2', '金狗68': 'coll', '金狗 68': 'coll', '窗口一': 'w1', '窗口二': 'w2' }; // 窗口名或键都认
const WIN = (NAMES || 'coll,w1,w2').split(',').map((x) => NAME2KEY[x.trim()] || x.trim());
const WINNAME = { coll: '金狗 68', w1: '窗口一', w2: '窗口二' };
const LEG = { sell_0_0: '断流止损', sell_1_1: '做市形态破位', sell_2_1: '下跌止损A', sell_3_1: '下跌止损B', sell_4_2: '硬止损', sell_5_3: '毕业①', sell_6_5: '尖刺上涨', sell_7_7: '收益100%止盈', sell_8_8: '毕业②', sell_9_1: '下跌止损F', sell_14_1: '下跌止损A·地板', sell_15_1: '下跌止损B·地板', sell_16_2: '捆绑拉盘离场', sell_17_1: '做市币止损', sell_18_1: '做市币快止损(对拍臂)', graduationSell: '毕业卖' };
const legName = (id) => LEG[id] || String(id || '（无卖腿）');
const load = (f) => { if (!fs.existsSync(f)) return null; return zlib.gunzipSync(fs.readFileSync(f)).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l)).sort((a, b) => a.at.localeCompare(b.at)); };
const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
const pct = (x, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '-');
const fmtExits = (r) => (r.actual && r.actual.exits.length ? r.actual.exits.map((e) => `${legName(e.leg)}@${e.sec}s:${e.pct}%×${e.share}`).join(' + ') : '（未平 / 无卖出成交）');
const byToken = (rows) => { const m = new Map(); for (const r of rows) { if (!m.has(r.a)) m.set(r.a, []); m.get(r.a).push(r); } return m; };

for (const w of WIN) {
    const c = load(path.join(CTRL_DIR, `path-${w}.jsonl.gz`)), e = load(path.join(EXP_DIR, `path-${VARIANT}-${w}.jsonl.gz`));
    if (!c || !e) { console.log(`\n========== ${WINNAME[w]}：缺文件（对照 ${!!c} / 实验 ${!!e}）`); continue; }
    const mc = byToken(c), me = byToken(e);
    const tokens = [...new Set([...mc.keys(), ...me.keys()])];
    const sum = (rows) => rows.reduce((s, r) => s + r.pnl, 0);
    console.log(`\n========== ${WINNAME[w]}｜首买是做市币的票：对照 ${mc.size} 张 Σ ${f4(sum(c))} B｜实验（${VARIANT}）${me.size} 张 Σ ${f4(sum(e))} B｜Δ ${f4(sum(e) - sum(c))} B`);
    // 离场腿分布（首笔离场）
    const dist = (rows) => { const d = {}; for (const r of rows) { if (r.type !== r.firstType) continue; const k = r.actual && r.actual.exits.length ? legName(r.actual.exits[0].leg) : '（未平）'; (d[k] = d[k] || { n: 0, win: 0, pnl: 0 }); d[k].n++; if (r.pnl > 0) d[k].win++; d[k].pnl += r.pnl; } return d; };
    const dc = dist(c), de = dist(e);
    console.log('首买回合的首笔离场腿：');
    for (const k of [...new Set([...Object.keys(dc), ...Object.keys(de)])].sort((a, b) => (dc[b]?.n || 0) - (dc[a]?.n || 0))) {
        const a = dc[k] || { n: 0, win: 0, pnl: 0 }, b = de[k] || { n: 0, win: 0, pnl: 0 };
        console.log(`   ${k.padEnd(20)} 对照 ${String(a.n).padStart(2)} 回合 盈 ${String(a.win).padStart(2)} Σ ${f4(a.pnl).padStart(8)}｜实验 ${String(b.n).padStart(2)} 回合 盈 ${String(b.win).padStart(2)} Σ ${f4(b.pnl).padStart(8)}`);
    }
    // 逐票变化
    const changed = [];
    for (const t of tokens) {
        const rc = mc.get(t) || [], re = me.get(t) || [];
        const d = sum(re) - sum(rc);
        if (Math.abs(d) < 1e-9 && rc.length === re.length) continue;
        const sym = (rc[0] || re[0]).sym;
        changed.push({ t, sym, d, rc, re });
    }
    changed.sort((x, y) => y.d - x.d);
    const better = changed.filter((x) => x.d > 0), worse = changed.filter((x) => x.d < 0);
    console.log(`有变化的票 ${changed.length} 张：变好 ${better.length} 张 Σ ${f4(better.reduce((s, x) => s + x.d, 0))} B｜变差 ${worse.length} 张 Σ ${f4(worse.reduce((s, x) => s + x.d, 0))} B`);
    for (const x of changed) {
        console.log(`   ${x.d >= 0 ? '↑' : '↓'} ${String(x.sym).padEnd(14)} ${x.t}｜Δ ${f4(x.d)} B`);
        for (const r of x.rc) console.log(`        对照 ${r.type === r.firstType ? '首买' : '回补'}回合 ${r.actual && r.actual.pnlPct !== null ? r.actual.pnlPct + '%' : '-'}（${f4(r.pnl)} B）：${fmtExits(r)}`);
        if (!x.rc.length) console.log('        对照：没有这张票的回合');
        for (const r of x.re) console.log(`        实验 ${r.type === r.firstType ? '首买' : '回补'}回合 ${r.actual && r.actual.pnlPct !== null ? r.actual.pnlPct + '%' : '-'}（${f4(r.pnl)} B）：${fmtExits(r)}`);
        if (!x.re.length) console.log('        实验：没有这张票的回合');
    }
}
