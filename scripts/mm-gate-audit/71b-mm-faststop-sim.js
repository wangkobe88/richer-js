// 71b：做市币卖出侧「早一点离场」各规则的静态模拟（T313 续二十三；本地跑，零 DB）
//   输入 = 71-mm-faststop-path.cjs 的产物 path-{coll,w1,w2}.jsonl.gz（首买是做市币的票上的全部已成交回合：逐秒价格路径、
//   逐秒做市节奏键 blockGapLe1Pct64、基线实际离场）。
//   模拟的离场只在该回合基线首笔离场之前才算数（基线已经卖掉的仓位无从再卖）。
//   Δ = 成本 × (模拟离场涨跌% − 实际收益率) / 100；Δ2 = 再扣掉这张票其后回补回合的盈亏（早卖之后不一定还有回补）。
//   ⚠只定方向：逐秒分辨率（真实触发在秒内的某一笔）、没建模滑点 / 分卡 / 被卖出过滤门拦下的可能——落地须引擎对拍。
//   ★2026-12-11 首版结论：纯价格线的「买入后 N 秒内已跌 ≥X% 就离场」三窗皆负——做市币买入后先跌 10%~20% 再拉起来的赢家太多
//     （13-fast-stop-estimate.js 的粗估只数「第 N 秒时仍 ≤ −X%」的回合，漏了跌穿后又收回的赢家）。
// 用法：MM_AUDIT_DIR=<目录> node scripts/mm-gate-audit/71b-mm-faststop-sim.js [--list 规则名]
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const AUDIT_DIR = process.env.MM_AUDIT_DIR || path.resolve(__dirname, '..', '..', 'logs/mm-audit-20261211-7arms');
const WIN = ['coll', 'w1', 'w2'];
const WINNAME = { coll: '金狗 68', w1: '窗口一', w2: '窗口二' };
const MM = new Set(['market_maker_regular_pit', 'market_maker_rhythm_pit']);
const LEG = { sell_0_0: '断流止损', sell_1_1: '做市形态破位', sell_2_1: '下跌止损A', sell_3_1: '下跌止损B', sell_4_2: '硬止损', sell_5_3: '毕业①', sell_6_5: '尖刺上涨', sell_7_7: '收益100%止盈', sell_8_8: '毕业②', sell_9_1: '下跌止损F', sell_14_1: '下跌止损A·地板', sell_15_1: '下跌止损B·地板', sell_16_2: '捆绑拉盘离场', sell_17_1: '做市币止损', graduationSell: '毕业卖' };
const legName = (id) => LEG[id] || String(id || '（无卖腿）');
const load = (w) => zlib.gunzipSync(fs.readFileSync(path.join(AUDIT_DIR, `path-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
const pct = (x, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '-');
const med = (a) => { const b = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); return b.length ? b[b.length >> 1] : NaN; };

// ── 规则（r = 回合记录；返回 {sec, exitPct} 或 null）──
const heldUntil = (r) => (r.actual && r.actual.exits.length ? r.actual.exits[0].sec : Infinity);
const firstHit = (r, pred, sFrom, sTo) => { const p = r.path; if (!p) return null; for (let s = Math.max(0, sFrom); s <= sTo; s++) { if (s >= p.length || p[s] === null) return null; const hit = pred(s, p, r.gap || []); if (hit) return { sec: s, exitPct: p[s] }; } return null; };
const RULES = {
    // 买入后 N 秒内首次跌破 X% 就离场
    'stopImm': (N, X) => (r) => firstHit(r, (s, p) => p[s] <= -X, 0, N),
    // 买入满 N 秒那一刻还 ≤ −X% 才离场（时间检查点；之前的下跌不管）
    'cp': (N, X) => (r) => (r.path && N < r.path.length && r.path[N] !== null && r.path[N] <= -X ? { sec: N, exitPct: r.path[N] } : null),
    // 买入 N 秒之后才生效的价格止损（之前的下跌不管）
    'delayed': (N, X) => (r) => firstHit(r, (s, p) => p[s] <= -X, N, r.path ? r.path.length - 1 : 0),
    // 做市形态破位腿的亏损线下调 / 节奏线放宽：节奏键 < G ∧ 浮亏 ≤ −X
    'shapeBreak': (X, G) => (r) => firstHit(r, (s, p, g) => g[s] !== null && g[s] !== undefined && g[s] < G && p[s] <= -X, 0, r.path ? r.path.length - 1 : 0),
    // 节奏键 < G（不看亏损）——纯「形态破了就走」
    'gapOnly': (G) => (r) => firstHit(r, (s, p, g) => g[s] !== null && g[s] !== undefined && g[s] < G, 0, r.path ? r.path.length - 1 : 0),
};

const DATA = {};
for (const w of WIN) DATA[w] = load(w).sort((a, b) => a.at.localeCompare(b.at));
const roundsOf = (w) => DATA[w].filter((r) => MM.has(r.firstType) && r.type === r.firstType && r.type === 'market_maker_regular_pit');

// ── 对账 0：逐秒节奏键在 fire tick 处的复算值 vs 审计因子表 ──
console.log('对账：节奏键 blockGapLe1Pct64 在 fire tick 处的复算值 vs 审计因子表（做市币首买回合）');
for (const w of WIN) {
    const rs = roundsOf(w).filter((r) => r.gapTf !== null && r.gapTf !== undefined);
    const ok = rs.filter((r) => Math.abs((r.gapFire || 0) - r.gapTf) <= 0.05);
    const bad = rs.filter((r) => Math.abs((r.gapFire || 0) - r.gapTf) > 0.05);
    console.log(`   ${WINNAME[w]}：${ok.length}/${rs.length} 对上${bad.length ? '｜对不上：' + bad.map((r) => `${r.sym} 复算 ${r.gapFire} 因子表 ${r.gapTf}`).join('；') : ''}`);
}
// ── 对账 1：基线做市形态破位腿（节奏键 <75 ∧ 浮亏 ≤−20）的模拟离场 vs 实际离场 ──
console.log('对账：基线「做市形态破位」腿（节奏键 <75 ∧ 浮亏 ≤ −20）模拟离场 vs 实际（首个离场腿=做市形态破位的回合）');
for (const w of WIN) {
    const rs = roundsOf(w).filter((r) => r.actual && r.actual.exits.length && r.actual.exits[0].leg === 'sell_1_1');
    const cells = [];
    for (const r of rs) { const sim = RULES.shapeBreak(20, 75)(r); cells.push(`${r.sym}:模拟第${sim ? sim.sec : '-'}秒 ${sim ? pct(sim.exitPct) : '-'}%｜实际第${r.actual.exits[0].sec}秒 ${r.actual.exits[0].pct}%`); }
    console.log(`   ${WINNAME[w]}：${rs.length} 回合`); for (const c of cells) console.log('      ' + c);
}
// ── 网格 ──
function evaluate(w, rule) {
    let d1 = 0, d2 = 0, n = 0, nl = 0, nw = 0, hits = [];
    const all = DATA[w].filter((r) => MM.has(r.firstType));
    for (const r of roundsOf(w)) {
        if (!r.actual || !r.cost) continue;
        const sim = rule(r);
        if (!sim) continue;
        if (sim.sec >= heldUntil(r) - 0.5) continue; // 基线已经（或同一刻）卖掉
        const d = r.cost * (sim.exitPct - r.actual.pnlPct) / 100;
        const later = all.filter((q) => q.a === r.a && q.at > r.at);
        d1 += d; d2 += d - later.reduce((s, q) => s + q.pnl, 0);
        n++; if (r.pnl <= 0) nl++; else nw++;
        hits.push({ r, sim, d, later });
    }
    return { d1, d2, n, nl, nw, hits };
}
const cell = (e) => `Δ ${f4(e.d1).padStart(8)}(${e.nl}亏${e.nw}盈) Δ2 ${f4(e.d2).padStart(8)}`;
function grid(title, variants) {
    console.log(`\n${title}`);
    console.log('   参数'.padEnd(26) + WIN.map((w) => WINNAME[w] + '　'.repeat(Math.max(1, 16 - WINNAME[w].length))).join(''));
    for (const [name, mk] of variants) {
        const es = WIN.map((w) => evaluate(w, mk));
        console.log('   ' + name.padEnd(24) + es.map((e) => cell(e)).join('｜'));
    }
    return Object.fromEntries(variants.map(([name, mk], i) => [name, WIN.map((w) => evaluate(w, mk))]));
}
const listArg = process.argv.find((a) => a.startsWith('--list'));
let LIST = null;
const shape = grid('一、做市形态破位腿的亏损线 / 节奏线（节奏键 < G ∧ 浮亏 ≤ −X 就全清；基线 = −20 / 75）', [
    ...[10, 12, 15, 18, 20].map((X) => [`亏损线 −${X}｜节奏 <75`, RULES.shapeBreak(X, 75)]),
    ...[80, 85].map((G) => [`亏损线 −15｜节奏 <${G}`, RULES.shapeBreak(15, G)]),
    ...[80, 85].map((G) => [`亏损线 −20｜节奏 <${G}`, RULES.shapeBreak(20, G)]),
    ...[70, 65, 60].map((G) => [`亏损线 −15｜节奏 <${G}`, RULES.shapeBreak(15, G)]),
    [`纯节奏破位 <60（不看亏损）`, RULES.gapOnly(60)],
    [`纯节奏破位 <70（不看亏损）`, RULES.gapOnly(70)],
]);
if (listArg) LIST = { name: listArg.replace('--list=', '').replace('--list', '亏损线 −15｜节奏 <75'), table: shape };
console.log('\n二、时间检查点：买入满 N 秒那一刻还 ≤ −X% 才离场（括号=被离场的回合里 实际亏/实际盈）');
for (const N of [30, 45, 60, 90, 120, 180]) {
    const line = ['   ' + `满 ${String(N).padStart(3)} 秒`.padEnd(24)];
    for (const w of WIN) {
        const parts = [10, 12, 15, 18, 20, 25].map((X) => { const e = evaluate(w, RULES.cp(N, X)); return `X${X}:${f4(e.d1)}(${e.nl}/${e.nw})`; });
        line.push(parts.join(' '));
    }
    console.log(line.join('｜'));
}
console.log('\n三、延迟生效的价格止损：买入 N 秒之后才跌破 X% 就离场（N 秒内的下跌不管）');
for (const N of [30, 45, 60, 90, 120]) {
    const line = ['   ' + `${String(N).padStart(3)} 秒后`.padEnd(24)];
    for (const w of WIN) {
        const parts = [10, 12, 15, 18, 20, 25].map((X) => { const e = evaluate(w, RULES.delayed(N, X)); return `X${X}:${f4(e.d1)}(${e.nl}/${e.nw})`; });
        line.push(parts.join(' '));
    }
    console.log(line.join('｜'));
}
console.log('\n四、买入后 N 秒内首次跌破 X% 就离场（首版想法；三窗皆负）');
for (const N of [30, 60]) {
    const line = ['   ' + `${String(N).padStart(3)} 秒内`.padEnd(24)];
    for (const w of WIN) {
        const parts = [10, 12, 15, 18, 20, 25].map((X) => { const e = evaluate(w, RULES.stopImm(N, X)); return `X${X}:${f4(e.d1)}(${e.nl}/${e.nw})`; });
        line.push(parts.join(' '));
    }
    console.log(line.join('｜'));
}
// ── 明细 ──
if (listArg && LIST && LIST.table[LIST.name]) {
    WIN.forEach((w, i) => {
        const e = LIST.table[LIST.name][i];
        console.log(`\n明细 ${WINNAME[w]}｜${LIST.name}｜${e.n} 回合 Δ ${f4(e.d1)} B`);
        for (const h of e.hits) {
            const r = h.r;
            console.log(`   ${r.sym} ${r.a}｜实际 ${r.actual.pnlPct}%（${f4(r.pnl)} B；${r.actual.exits.map((x) => `${legName(x.leg)}@${x.sec}s ${x.pct}%×${x.share}`).join(' + ')}）｜模拟第 ${h.sim.sec} 秒 ${pct(h.sim.exitPct)}%（节奏键 ${r.gap && r.gap[h.sim.sec] !== undefined ? pct(r.gap[h.sim.sec]) : '-'}%）Δ ${f4(h.d)} B${h.later.length ? `｜其后回合 ${h.later.map((q) => `${q.sym}:${f4(q.pnl)}`).join('+')}` : ''}`);
        }
    });
}
