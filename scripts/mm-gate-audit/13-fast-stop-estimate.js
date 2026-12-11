// C4（静态估算·只定方向）：「买入后 N 秒内已跌 ≥X% 就按 −X% 离场」对各类型回合盈亏的影响
// Δ = Σ_{retN <= -X} ( -X/100*0.2 - pnl )：把触发回合的已实现盈亏换成 −X%（没考虑滑点、也没考虑被早卖后该票后续不再有回补回合）
//   ★⚠这个口径会给出假结论（T313 续二十三，2026-12-11）：它只数「第 N 秒那一刻仍 ≤ −X%」的回合，漏掉了「跌穿 −X% 之后又收回来」的赢家——
//     真实的价格止损会在跌穿的那一刻就把这些赢家卖掉。普通做市币买入后先跌 10%~25% 再拉起来的赢家很多（金狗 68 里也有）：
//     本脚本报「做市币 60s·−15% 窗口一 +0.12 / 窗口二 +0.31 B」，按逐秒价格路径复算是 −0.46 / −1.10 / 金狗 −0.82 B（71 / 71b 脚本）。
//     要看快止损，用 71-mm-faststop-path.cjs + 71b-mm-faststop-sim.js（逐秒路径 + 基线实际离场），不要拿本脚本的数当依据。
const { WINNAME, DATA, ts, f4, f1 } = require('./lib.js');
const RULES = [[30, 10], [30, 15], [60, 15], [60, 20], [120, 20]];
console.warn('⚠口径告警：本脚本只数「第 N 秒时仍 ≤ −X%」的回合，漏了跌穿后又收回的赢家——快止损的数会偏乐观得多（T313 续二十三：做市币 60s·−15% 本脚本 +0.12 / +0.31 B，逐秒路径复算 −0.46 / −1.10 B）；看快止损请用 71 / 71b。');
for (const w of ['w1', 'w2', 'coll']) {
    const rows = DATA[w].filter((r) => r.exec && Number.isFinite(r.pnl) && r.oc && r.oc.entry && !r.oc.stale);
    console.log(`\n========== ${WINNAME[w]}（${rows.length} 回合 Σ ${f4(rows.reduce((s, r) => s + r.pnl, 0))}）==========`);
    const types = [...new Set(rows.map((r) => r.type))];
    console.log(`${'类型'.padEnd(12)}${'回合'.padStart(4)}｜` + RULES.map(([n, x]) => `${n}s·−${x}%`.padStart(22)).join('｜'));
    for (const t of types) {
        const g = rows.filter((r) => r.type === t);
        console.log(`${ts(t).padEnd(12)}${String(g.length).padStart(4)}｜` + RULES.map(([n, x]) => { const h = g.filter((r) => r.oc[`ret${n}`] <= -x); const d = h.reduce((s, r) => s + (-x / 100 * 0.2 - r.pnl), 0); return `${String(h.length).padStart(2)} 回合 Δ ${f4(d).padStart(8)}`.padStart(22); }).join('｜'));
    }
    console.log(`${'全部类型'.padEnd(12)}${String(rows.length).padStart(4)}｜` + RULES.map(([n, x]) => { const h = rows.filter((r) => r.oc[`ret${n}`] <= -x); const d = h.reduce((s, r) => s + (-x / 100 * 0.2 - r.pnl), 0); return `${String(h.length).padStart(2)} 回合 Δ ${f4(d).padStart(8)}`.padStart(22); }).join('｜'));
}
