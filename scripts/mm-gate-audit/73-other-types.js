// 73：现行基线上「其它买入 point Type」的现状（T313 续二十四；本地跑，零 DB）——做市币与持续上涨家族之外的类型：
//     A 各类型回合读数（胜率 / 收益率 / Σ）｜B 其它类型怎么离场的、离场后 5 分钟怎么走｜C 未火低活被活跃度门拦下的那部分｜D normal 丢弃桶里的大涨票
//   输入：MM_AUDIT_DIR=<目录>（缺省 logs/mm-audit-20261211-8arms = 现行全线基线八条臂：a76bdb25 / ac78aa4e / 35fc5d4a）里的
//     audit-*.jsonl.gz + path-other-*.jsonl.gz（后者 = `71-mm-faststop-path.cjs <实验id> <audit> <tick 缓存> <输出>
//     famous_holder_cold_pit,strongbacker_solo_dance,high_activity_pullback_low,unfired_low_activity,normal,stall_recovery_reentry,downtrend_recovery_reentry` 的产物）。
// 用法：MM_AUDIT_DIR=<目录> node scripts/mm-gate-audit/73-other-types.js [--scan-min-support 15] [--scan-min-lift 1.8]
//   ★静态只定方向：任何一条要落地都须引擎对拍；事后走势（+60s / +5min）是粗估，不含卖出体系。
'use strict';
// 73：现行基线上「其它买入 point Type」的现状——做市币与持续上涨家族之外的类型：回合读数、怎么离场的、离场后怎么走、
//     未火低活被活跃度门拦下的那部分、以及没归入任何类型的 normal 丢弃桶里有没有大涨票（T313 续二十四；本地跑，零 DB）。
//   输入：MM_AUDIT_DIR=<目录>（缺省 logs/mm-audit-20261211-8arms = 现行全线基线八条臂）里的 audit-*.jsonl.gz + path-other-*.jsonl.gz
//   （path-other = `71-mm-faststop-path.cjs <实验id> <audit> <tick 缓存> <输出> famous_holder_cold_pit,strongbacker_solo_dance,high_activity_pullback_low,unfired_low_activity,normal,stall_recovery_reentry,downtrend_recovery_reentry` 的产物）。
// 用法：MM_AUDIT_DIR=<目录> node scripts/mm-gate-audit/73-other-types.js [--scan-min-support 15] [--scan-min-lift 1.8]
//   ★静态只定方向：任何一条要落地都须引擎对拍。
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const AUDIT_DIR = process.env.MM_AUDIT_DIR || path.resolve(__dirname, '..', '..', 'logs/mm-audit-20261211-8arms');
process.env.MM_AUDIT_DIR = AUDIT_DIR;
const { DATA, WINNAME, outcome } = require('./lib.js');
const argNum = (name, dflt) => { const i = process.argv.indexOf(name); return i >= 0 && process.argv[i + 1] !== undefined ? Number(process.argv[i + 1]) : dflt; };
const MIN_SUPP = argNum('--scan-min-support', 15), MIN_LIFT = argNum('--scan-min-lift', 1.8);
const WIN = ['coll', 'w1', 'w2'];
const COST = 0.2;
const TS = { market_maker_regular_pit: '普通做市币', steady_trend_climb: '持续上涨', smart_money_trend_climb: '聪明钱持续上涨', suspected_weak_zhuang: '疑似弱庄', unfired_low_activity: '未火低活', stall_recovery_reentry: '断流回补', downtrend_recovery_reentry: '下跌回补', strongbacker_solo_dance: '独舞', high_activity_pullback_low: '高活跃度回调', famous_holder_cold_pit: 'Famous 冷寂坑', normal: 'normal' };
const OTHER = ['unfired_low_activity', 'stall_recovery_reentry', 'downtrend_recovery_reentry', 'strongbacker_solo_dance', 'high_activity_pullback_low', 'famous_holder_cold_pit', 'normal'];
const REF = ['market_maker_regular_pit', 'steady_trend_climb', 'smart_money_trend_climb', 'suspected_weak_zhuang'];
const LEG = { sell_0_0: '断流止损', sell_1_1: '做市形态破位', sell_2_1: '下跌止损A', sell_3_1: '下跌止损B', sell_4_2: '硬止损', sell_5_3: '毕业①', sell_6_5: '尖刺上涨', sell_7_7: '收益100%止盈', sell_8_8: '毕业②', sell_9_1: '下跌止损F', sell_10_2: '弱庄检测·1分钟', sell_11_2: '弱庄检测·3分钟', sell_12_2: '弱庄检测·5分钟', sell_13_2: '弱庄检测·盈利50%', sell_14_1: '下跌止损A·地板', sell_15_1: '下跌止损B·地板', sell_16_2: '捆绑拉盘离场', sell_17_1: '做市币止损', graduationSell: '毕业卖' };
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const avg = (a) => { const b = a.filter(num); return b.length ? b.reduce((s, x) => s + x, 0) / b.length : NaN; };
const med = (a) => { const b = a.filter(num).sort((x, y) => x - y); return b.length ? b[b.length >> 1] : NaN; };
const pct = (x, d = 1) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(d) : '-');
const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
const load = (f) => { const p = path.join(AUDIT_DIR, f); return fs.existsSync(p) ? zlib.gunzipSync(fs.readFileSync(p)).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l)).sort((a, b) => a.at.localeCompare(b.at)) : []; };

// ── A. 各类型回合读数 ──
const roundStat = (rows) => { const ex = rows.filter((r) => r.exec && num(r.pnl)); const w = ex.filter((r) => r.pnl > 0); const sum = ex.reduce((s, r) => s + r.pnl, 0); return { n: ex.length, wr: ex.length ? 100 * w.length / ex.length : NaN, roi: ex.length ? 100 * sum / (ex.length * COST) : NaN, sum }; };
console.log('A. 各类型已成交回合（回合口径，成本 0.2 B；现行基线）');
console.log('   类型'.padEnd(16) + WIN.map((w) => WINNAME[w].padEnd(26)).join('') + '三窗 Σ');
for (const t of [...REF, ...OTHER]) {
    const s = WIN.map((w) => roundStat(DATA[w].filter((r) => r.type === t)));
    console.log(`   ${TS[t].padEnd(14)}` + s.map((x) => (x.n ? `${String(x.n).padStart(3)} 回合 ${x.wr.toFixed(1).padStart(5)}% ${pct(x.roi).padStart(7)}%` : '   —'.padEnd(24)).padEnd(26)).join('') + ` ${f4(s.reduce((a, x) => a + x.sum, 0)).padStart(9)} B`);
}

// ── B. 其它类型：怎么离场的 + 离场后 5 分钟 ──
const P = Object.fromEntries(WIN.map((w) => [w, load(`path-other-${w}.jsonl.gz`)]));
console.log('\nB. 其它类型：首笔离场腿分布，与离场后 5 分钟价格（相对首笔离场价；path-other 产物 = 首买属于这些类型的票）');
for (const t of OTHER) {
    const parts = [];
    for (const w of WIN) {
        const rows = P[w].filter((r) => r.type === t);
        if (!rows.length) continue;
        const by = {};
        let up20 = 0, dn10 = 0, n = 0; const ups = [], dns = [];
        for (const r of rows) {
            if (!r.actual || !r.actual.exits.length) continue;
            const e = r.actual.exits[0]; const k = LEG[e.leg] || e.leg;
            (by[k] = by[k] || { n: 0, win: 0, pnl: 0, sec: [], p: [] }); by[k].n++; if (r.pnl > 0) by[k].win++; by[k].pnl += r.pnl; by[k].sec.push(e.sec); by[k].p.push(e.pct);
            if (!r.path) continue;
            const s0 = Math.max(0, Math.floor(e.sec)); let mx = -1e9, mn = 1e9;
            for (let s = s0; s < Math.min(r.path.length, s0 + 300); s++) { const v = r.path[s]; if (v === null) continue; if (v > mx) mx = v; if (v < mn) mn = v; }
            if (mx < -1e8) continue;
            n++; const up = mx - e.pct, dn = mn - e.pct; if (up >= 20) up20++; if (dn <= -10) dn10++; ups.push(up); dns.push(dn);
        }
        parts.push(`${WINNAME[w]} ${rows.length} 回合：` + Object.entries(by).sort((a, b) => b[1].n - a[1].n).map(([k, o]) => `${k} ${o.n}（盈 ${o.win}）Σ ${f4(o.pnl)} @${pct(med(o.sec), 0)}s ${pct(med(o.p))}%`).join('｜') + (n ? `；离场后 5 分钟继续涨 ≥20 点 ${up20} / 再跌 ≥10 点 ${dn10}（共 ${n}）` : ''));
    }
    if (!parts.length) { console.log(`\n■ ${TS[t]}：三窗 0 回合`); continue; }
    console.log(`\n■ ${TS[t]}`); for (const p of parts) console.log('   ' + p);
}

// ── C. 未火低活：被活跃度门拦下的那部分 ──
const line = (rs) => `${String(rs.length).padStart(3)} 条｜+60s 均 ${pct(avg(rs.map((x) => x.oc.ret60)))}% 中位 ${pct(med(rs.map((x) => x.oc.ret60)))}%｜+5min 均 ${pct(avg(rs.map((x) => x.oc.ret300)))}% 为正 ${rs.filter((x) => x.oc.ret300 > 0).length}/${rs.length}｜10 分钟最大 ≥50% ${rs.filter((x) => x.oc.max600 >= 50).length}、≥100% ${rs.filter((x) => x.oc.max600 >= 100).length}｜粗略 Σ（+60s 离场）${pct(COST * rs.reduce((s, x) => s + x.oc.ret60, 0) / 100, 4)} B（+5min 离场）${pct(COST * rs.reduce((s, x) => s + x.oc.ret300, 0) / 100, 4)} B`;
console.log('\nC. 未火低活：信号去向与被活跃度门拦下的那部分（事后走势是粗估，不含卖出体系）');
for (const w of WIN) {
    const rows = DATA[w].filter((r) => r.type === 'unfired_low_activity' && r.oc && r.oc.entry && num(r.oc.ret300));
    if (!rows.length) continue;
    const exec = rows.filter((r) => r.exec), af = rows.filter((r) => !r.exec && outcome(r) === 'af'), fp = rows.filter((r) => !r.exec && outcome(r) === 'fp');
    const bought = new Set(DATA[w].filter((r) => r.exec).map((r) => r.a));
    const seen = new Set(); const first = af.filter((r) => (seen.has(r.a) ? false : seen.add(r.a))); const never = first.filter((r) => !bought.has(r.a));
    console.log(`■ ${WINNAME[w]}：信号 ${rows.length} 条 / ${new Set(rows.map((r) => r.a)).size} 票｜成交 ${exec.length}｜活跃度门拒 ${af.length}｜因子门拒 ${fp.length}`);
    console.log('   成交的：' + line(exec));
    console.log('   活跃度门拒（全部）：' + line(af));
    console.log(`   活跃度门拒（每票第一条 ${first.length} 票；其中后来被别的信号买到 ${first.length - never.length} 票、从没买到 ${never.length} 票）：` + line(never));
    console.log('   因子门拒的（对照）：' + line(fp));
}

// ── D. normal 丢弃桶 ──
const BIG = 50;
const SIG = {};
for (const w of ['w1', 'w2']) {
    const rows = DATA[w].filter((r) => !r.exec && outcome(r) === 'drop_type' && r.oc && r.oc.entry && num(r.oc.max600)).map((r) => Object.assign({}, r, { big: r.oc.max600 >= BIG }));
    const byT = new Map(); for (const r of rows) { if (!byT.has(r.a)) byT.set(r.a, []); byT.get(r.a).push(r); }
    const tok = [...byT.values()].map((rs) => { rs.sort((a, b) => a.at.localeCompare(b.at)); return { a: rs[0].a, tf: rs[0].tf, big: rs.some((x) => x.oc.max600 >= BIG), n: rs.length }; });
    SIG[w] = { rows, tok };
}
console.log('\nD. 没归入任何点位类型的 normal 丢弃桶：大涨票（信号后 10 分钟内最大涨幅 ≥50%）能不能用单因子区间挑出来');
for (const w of ['w1', 'w2']) console.log(`   ${WINNAME[w]}：信号 ${SIG[w].rows.length} 条，大涨 ${SIG[w].rows.filter((r) => r.big).length}（${(100 * SIG[w].rows.filter((r) => r.big).length / SIG[w].rows.length).toFixed(1)}%）｜票 ${SIG[w].tok.length} 张，大涨 ${SIG[w].tok.filter((t) => t.big).length}（${(100 * SIG[w].tok.filter((t) => t.big).length / SIG[w].tok.length).toFixed(1)}%）`);
function scan(level, minSupp, topN) {
    const S = { w1: SIG.w1[level], w2: SIG.w2[level] };
    const base = { w1: S.w1.filter((x) => x.big).length / S.w1.length, w2: S.w2.filter((x) => x.big).length / S.w2.length };
    const keys = [...new Set([...S.w1, ...S.w2].flatMap((x) => Object.keys(x.tf || {})))].filter((k) => S.w1.filter((x) => num(x.tf[k])).length >= 0.5 * S.w1.length).filter((k) => new Set([...S.w1.slice(0, 400), ...S.w2.slice(0, 400)].map((x) => x.tf[k]).filter(num)).size >= 6);
    const out = [];
    for (const k of keys) {
        const vals = [...S.w1, ...S.w2].map((x) => x.tf[k]).filter(num).sort((a, b) => a - b);
        const ths = new Set(); for (let p = 0.05; p <= 0.951; p += 0.05) ths.add(vals[Math.min(vals.length - 1, Math.floor(p * vals.length))]);
        for (const side of ['>=', '<=']) for (const t of ths) {
            const hit = (x) => num(x.tf[k]) && (side === '>=' ? x.tf[k] >= t : x.tf[k] <= t);
            const res = ['w1', 'w2'].map((w) => { const h = S[w].filter(hit); return { n: h.length, big: h.filter((x) => x.big).length, lift: h.length ? (h.filter((x) => x.big).length / h.length) / base[w] : 0 }; });
            if (res[0].n < minSupp || res[1].n < minSupp || res[0].lift < MIN_LIFT || res[1].lift < MIN_LIFT) continue;
            out.push({ k, side, t, res });
        }
    }
    out.sort((a, b) => (b.res[0].lift + b.res[1].lift) - (a.res[0].lift + a.res[1].lift));
    console.log(`   ${level === 'rows' ? '信号级' : '票级（每票最早一条）'}：两窗同时命中 ≥${minSupp} 且精确率 ≥${MIN_LIFT}× 基线（w1 ${(100 * base.w1).toFixed(1)}% / w2 ${(100 * base.w2).toFixed(1)}%）的单因子区间共 ${out.length} 条，前 ${topN}：`);
    const seen = new Set();
    for (const o of out) { const key = o.k + o.side; if (seen.has(key)) continue; seen.add(key); console.log(`      ${o.k.padEnd(28)} ${o.side} ${String(o.t).slice(0, 9).padStart(9)}｜w1 ${String(o.res[0].n).padStart(4)} 条 大涨 ${String(o.res[0].big).padStart(3)}（${o.res[0].lift.toFixed(1)}×）｜w2 ${String(o.res[1].n).padStart(4)} 条 大涨 ${String(o.res[1].big).padStart(3)}（${o.res[1].lift.toFixed(1)}×）`); if (seen.size >= topN) break; }
    return out;
}
scan('tok', MIN_SUPP, 10);
const top = scan('rows', 40, 8);
// 追进去会怎样：信号级前几条规则的事后走势（每票第一条）
if (top.length) {
    console.log('   信号级前几条规则如果当时追进去（每票第一条；粗估不含卖出体系）：');
    const seen = new Set(); let shown = 0;
    for (const o of top) {
        const key = o.k + o.side; if (seen.has(key)) continue; seen.add(key); if (shown++ >= 4) break;
        const hit = (x) => num(x.tf[o.k]) && (o.side === '>=' ? x.tf[o.k] >= o.t : x.tf[o.k] <= o.t);
        const parts = ['w1', 'w2'].map((w) => { const s = new Set(); const first = SIG[w].rows.filter(hit).filter((x) => (s.has(x.a) ? false : s.add(x.a))); return `${WINNAME[w]} ${first.length} 票：+60s 均 ${pct(avg(first.map((x) => x.oc.ret60)))}% 中位 ${pct(med(first.map((x) => x.oc.ret60)))}%｜+5min 均 ${pct(avg(first.map((x) => x.oc.ret300)))}% 中位 ${pct(med(first.map((x) => x.oc.ret300)))}% 为正 ${first.filter((x) => x.oc.ret300 > 0).length}｜10 分钟内最低 ≤ −15% ${first.filter((x) => x.oc.min600 <= -15).length}`; });
        console.log(`      ${o.k} ${o.side} ${String(o.t).slice(0, 8)}｜${parts.join('｜')}`);
    }
}
