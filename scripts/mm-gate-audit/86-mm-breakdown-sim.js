// 86：做市币「破位（失去做市性质）即卖」候选规则静态模拟（T342；本地跑，零 DB）
//   输入 = 85-mm-breakdown-path.cjs 的产物 path-{w1,w2,w3,w4}.jsonl.gz（w48 四窗；首买是做市币的票上的已成交回合逐秒序列）。
//   ★有效 boughtByPointType：买成交点写一次、首买定终身，但 premiseExit（早买待确认 3s 未确认离场）成功后
//     revertEntryAnchors 会复位 → 下一次买入的类型重新锁存；本轮按此重算 effType，条件只作用在 effType ∈ 做市三类型的回合。
//   模拟离场只在基线首笔离场之前才算数；Δ = 成本 ×（模拟离场涨跌% − 实际回合收益率）/100。只定方向，落地须引擎 A/B。
// 用法：node scripts/mm-gate-audit/86-mm-breakdown-sim.js [--detail <规则名>]
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const ROOT = path.resolve(__dirname, '..', '..');
const AUDIT_DIR = process.env.MM_AUDIT_DIR || path.join(ROOT, 'logs/mm-audit-20261216-4w');
const WIN = ['w1', 'w2', 'w3', 'w4'];
const MM = new Set(['market_maker_regular_pit', 'market_maker_rhythm_pit', 'mm_early_confirm']);
const LEG = { sell_0_0: '断流', sell_1_1: '形态破位', sell_2_1: '止损A', sell_3_1: '止损B', sell_4_2: '硬止损', sell_5_3: '毕业①', sell_6_5: '尖刺', sell_7_7: '100%止盈', sell_8_1: '止损F', sell_15_2: '捆绑离场', sell_16_1: '做市止损', premiseExit: '前提离场', firstBlockExit: '首块清仓', graduationSell: '毕业卖' };
const DATA = {};
for (const w of WIN) {
    DATA[w] = zlib.gunzipSync(fs.readFileSync(path.join(AUDIT_DIR, `path-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    // 有效 boughtByPointType：按时间顺序，写一次；premiseExit 成功后复位，下一笔买入重新锁存
    const byTok = {};
    for (const r of DATA[w]) (byTok[r.a] = byTok[r.a] || []).push(r);
    for (const list of Object.values(byTok)) {
        list.sort((x, y) => x.at.localeCompare(y.at));
        let latch = null;
        for (const r of list) {
            if (latch == null) latch = r.type;
            r.effType = latch;
            if (r.actual && r.actual.exits && r.actual.exits.some((e) => e.leg === 'premiseExit')) latch = null;
        }
    }
}
const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
const heldUntil = (r) => (r.actual && r.actual.exits.length ? r.actual.exits[0].sec : Infinity);
// 引擎评估时刻：该秒有 tick 到达（逐 tick 路径）或 距上笔足额 tick >45s（stalled 1s 扫描按扫描时刻 buildFactorMap）
function evalAt(r, s) {
    if (r.hasTick && r.hasTick[s] === 1) return true;
    const idl = r.idle ? r.idle[s] : null;
    return Number.isFinite(idl) && idl > 45;
}
function firstHit(r, pred) { if (!r.path) return null; for (let s = 1; s < 600; s++) { if (r.path[s] == null) continue; if (!evalAt(r, s)) continue; if (pred(s, r)) return { sec: s, exitPct: r.path[s] }; } return null; }
function evaluate(w, rule) {
    let d1 = 0, n = 0, nl = 0, nw = 0; const hits = [];
    for (const r of DATA[w]) {
        if (!r.actual || !r.actual.exits.length || !r.cost) continue;
        if (!MM.has(r.effType)) continue;
        const sim = rule(r); if (!sim) continue;
        if (sim.sec >= heldUntil(r) - 0.5) continue;
        const d = r.cost * (sim.exitPct - r.actual.pnlPct) / 100;
        d1 += d; n++; if (r.pnl <= 0) nl++; else nw++; hits.push({ r, sim, d });
    }
    return { d1, n, nl, nw, hits };
}
const RULES = {
    'A 活跃度破位: actTotalBnb<1.4 ∧ profitPercent<=-10': (r) => firstHit(r, (s) => r.act10?.[s] < 1.4 && r.path[s] <= -10),
    'B 性质失效: tps<1.5 ∧ gap16<80 ∧ profitPercent<=-10': (r) => firstHit(r, (s) => r.tps?.[s] < 1.5 && r.gap16?.[s] < 80 && r.path[s] <= -10),
    'U 并集 (A OR B): 破位即卖对拍臂条件': (r) => firstHit(r, (s) => (r.act10?.[s] < 1.4 || (r.tps?.[s] < 1.5 && r.gap16?.[s] < 80)) && r.path[s] <= -10),
    'A∧B: 活跃度 ∧ 速率 ∧ 节奏 ∧ 浮亏': (r) => firstHit(r, (s) => r.act10?.[s] < 1.4 && r.tps?.[s] < 1.5 && r.gap16?.[s] < 80 && r.path[s] <= -10),
    '纯活跃度破位（无浮亏条件）: actTotalBnb<1.4': (r) => firstHit(r, (s) => r.act10?.[s] < 1.4),
};
let detailName = null;
{ const i = process.argv.indexOf('--detail'); if (i >= 0) detailName = process.argv[i + 1]; }
console.log('规则'.padEnd(52) + WIN.map((w) => w.padStart(24)).join('') + ' || 合计');
for (const [name, rule] of Object.entries(RULES)) {
    const es = WIN.map((w) => evaluate(w, rule));
    const tot = es.reduce((s, e) => s + e.d1, 0);
    const n = es.reduce((s, e) => s + e.n, 0);
    const nl = es.reduce((s, e) => s + e.nl, 0);
    const nw = es.reduce((s, e) => s + e.nw, 0);
    console.log(name.padEnd(52) + es.map((e) => `${f4(e.d1).padStart(9)} ${String(e.n).padStart(2)}(${e.nl}/${e.nw})`.padStart(24)).join('') + ` || ${f4(tot)} n=${n} (${nl}亏/${nw}盈)`);
    if (detailName && (detailName === name || detailName === name.slice(0, 1))) {
        for (let wi = 0; wi < WIN.length; wi++) for (const h of es[wi].hits) {
            const r = h.r; const e0 = r.actual.exits[0];
            console.log(`   ${WIN[wi]} ${r.sym.padEnd(12)} ${r.type.padEnd(23)} hit@${String(h.sim.sec).padStart(3)}s ${h.sim.exitPct.toFixed(1).padStart(6)}% | 实际 ${r.actual.pnlPct.toFixed(1).padStart(6)}% ${LEG[e0.leg] || e0.leg}@${e0.sec}s | Δ ${h.d.toFixed(4)} | act10 ${r.act10?.[h.sim.sec]?.toFixed(2)} gap16 ${r.gap16?.[h.sim.sec]} tps ${r.tps?.[h.sim.sec]}`);
        }
    }
}
