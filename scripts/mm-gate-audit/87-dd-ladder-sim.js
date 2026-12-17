// 87：T343 从买入后最高点回撤分市值档止损卖腿的静态模拟（本地跑，零 DB）
//   输入 = 85-mm-breakdown-path.cjs 产物 path-all-{w1,w2,w3,w4}.jsonl.gz（四窗全部已成交回合，全买入类型）
//   口径：
//     dd[s]   = (1+path[s]/100) / max(0, path[0..s]) − 1，即 drawdownFromHighestSinceLastBuy（买入后最高价回撤）
//     mcap[s] = tf.marketCap × (1+path[s]/100)（现时市值，按同价流折算；tf.marketCap 为 fire 帧市值）
//     触发时刻 = 该秒有 tick 到达（hasTick[s]==1）且 dd[s] 跌破该秒市值档的阈值；
//     胜出顺序 = 只在基线首次离场之前触发才算（同期多腿并发由引擎按数组序裁决）；部分卖出按份额加权；
//     确认窗 2500ms·3tick 的近似：可选 delaySec（缺省 3s，条件仍真才算成交）。
//   另记「卖飞」读数：触发后 5 分钟（300s）内 path 还能再涨多少（相对成交价）。
//   ★静态只定方向，不含卖出过滤门拦截 / 块时钟 / 精确 tick 证据窗——落地以引擎 A/B 为准。
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const ROOT = path.resolve(__dirname, '..', '..');
const AUDIT_DIR = process.env.MM_AUDIT_DIR || path.join(ROOT, 'logs/mm-audit-20261216-4w');
const WIN = ['w1', 'w2', 'w3', 'w4'];
const DATA = {};
for (const w of WIN) {
    DATA[w] = zlib.gunzipSync(fs.readFileSync(path.join(AUDIT_DIR, `path-all-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
// 四档市值阈值：用户 2026-12-16 新提案 A（>=40:-15 / 27~40:-25 / 13.4~27:-35 / <13.4:-45）
const TIER_LINES = [40, 27, 13.4];
const RULES = {
    '用户新提案 A: >=40:-15 / 27~40:-25 / 13.4~27:-35 / <13.4:-45': { t: [15, 25, 35, 45] },
    '前版 B: >=13.4:-15 / 8.1~13.4:-25 / 6~8.1:-35 / <6:-45': { lines: [13.4, 8.1, 6], t: [15, 25, 35, 45] },
    '中间 C: >=40:-15 / 27~40:-25 / 13.4~27:-35 / 8.1~13.4:-40 / <8.1:-45': { lines: [40, 27, 13.4, 8.1], t: [15, 25, 35, 40, 45] },
    '再松一档 D: >=40:-20 / 27~40:-30 / 13.4~27:-40 / <13.4:-50': { t: [20, 30, 40, 50] },
    '再紧一档 E: >=40:-10 / 27~40:-20 / 13.4~27:-30 / <13.4:-40': { t: [10, 20, 30, 40] },
    '统一 -35': { lines: [], t: [35] },
    '统一 -25': { lines: [], t: [25] },
    '统一 -45': { lines: [], t: [45] },
};
const tierOf = (mc, lines) => {
    if (!(mc > 0)) return lines.length;
    for (let i = 0; i < lines.length; i++) if (mc >= lines[i]) return i;
    return lines.length;
};
// 返回该回合在规则下的模拟结果（若模拟离场早于基线最后离场）
function simulate(r, rule, delaySec) {
    const p = r.path;
    if (!p || !r.actual || !Array.isArray(r.actual.exits) || !r.actual.exits.length) return null;
    const lines = rule.lines || TIER_LINES;
    const t = rule.t;
    const mcapFire = r.tf && Number.isFinite(r.tf.marketCap) ? r.tf.marketCap : null;
    if (!(mcapFire > 0)) return null;
    let rmax = 0; // max(0, path[0..s])
    const cond = (s) => {
        const pct = p[s];
        if (pct == null) return null;
        const mc = mcapFire * (1 + pct / 100);
        const ti = tierOf(mc, lines);
        const th = t[Math.min(ti, t.length - 1)];
        const hi = Math.max(0, rmax);
        const dd = ((1 + pct / 100) / (1 + hi / 100) - 1) * 100;
        return dd <= -th ? { dd: +dd.toFixed(2), mc: +mc.toFixed(2), th } : null;
    };
    let hitS = null, hitInfo = null;
    let pendingS = null;
    for (let s = 1; s < 600; s++) {
        const pct = p[s];
        if (pct == null) continue;
        if (pct / 100 + 1 > 1 + rmax / 100) rmax = pct;
        if (!r.hasTick || r.hasTick[s] !== 1) continue;
        const c = cond(s);
        if (delaySec <= 0) {
            if (c) { hitS = s; hitInfo = c; break; }
            continue;
        }
        if (pendingS == null) { if (c) pendingS = s; }
        else {
            const c2 = cond(s);
            if (!c2) { pendingS = null; } // 条件恢复 → 清 pending
            else if (s - pendingS >= delaySec) { hitS = s; hitInfo = c2; break; }
        }
    }
    if (hitS == null) return null;
    const exits = r.actual.exits.slice().sort((a, b) => a.sec - b.sec);
    const lastExitSec = exits[exits.length - 1].sec;
    if (hitS >= lastExitSec - 0.5) return null; // 基线已先卖完
    const simPct = p[hitS];
    let keptPctSum = 0, keptShare = 0;
    for (const e of exits) {
        if (e.sec < hitS - 0.5) { keptPctSum += (e.share || 0) * e.pct; keptShare += (e.share || 0); }
    }
    const remain = Math.max(0, 1 - keptShare);
    const newPnlPct = keptPctSum + remain * simPct;
    const delta = (r.cost || 0) * (newPnlPct - r.pnlPct) / 100;
    // 卖飞读数：触发后 300s 内 path 最高相对成交价还能涨多少
    let maxAfter = simPct, maxAfterS = hitS;
    for (let s = hitS; s < Math.min(600, hitS + 300); s++) {
        if (p[s] != null && p[s] > maxAfter) { maxAfter = p[s]; maxAfterS = s; }
    }
    const rebound = maxAfter - simPct; // 百分点（相对入场价）
    return {
        hitS, simPct, dd: hitInfo.dd, mc: hitInfo.mc, th: hitInfo.th, newPnlPct,
        delta, basePnlPct: r.pnlPct, remain, maxAfter, maxAfterS, rebound,
        firstLeg: exits[0].leg, firstExitSec: exits[0].sec,
    };
}
function evalRule(rule, delaySec) {
    const perW = {}; let tot = { d: 0, n: 0, cutW: 0, cutWDelta: 0, savedL: 0, savedLDelta: 0, reb20: 0, reb50: 0, rebSum: 0, erasedWin: 0 };
    for (const w of WIN) {
        const e = { d: 0, n: 0, cutW: 0, savedL: 0 };
        for (const r of DATA[w]) {
            const s = simulate(r, rule, delaySec);
            if (!s) continue;
            e.d += s.delta; e.n++;
            tot.d += s.delta; tot.n++;
            if (r.pnlPct > 0 && s.delta < 0) { e.cutW++; tot.cutW++; tot.cutWDelta += s.delta; }
            if (r.pnlPct <= 0 && s.delta > 0) { e.savedL++; tot.savedL++; tot.savedLDelta += s.delta; }
            if (s.rebound >= 20) tot.reb20++;
            if (s.rebound >= 50) tot.reb50++;
            tot.rebSum += s.rebound;
            if (r.pnlPct > 0 && s.newPnlPct <= 0) tot.erasedWin++;
        }
        perW[w] = e;
    }
    return { perW, tot };
}
const delayArg = (() => { const i = process.argv.indexOf('--delay'); return i >= 0 ? Number(process.argv[i + 1]) : 3; })();
console.log(`\n== T343 回撤分档卖腿静态模拟（四窗 ${Object.values(DATA).reduce((s, a) => s + a.length, 0)} 回合；确认窗近似 delay=${delayArg}s）==`);
for (const dly of [0, delayArg]) {
    console.log(`\n──── delay=${dly}s ────`);
    console.log('规则'.padEnd(66) + WIN.map((w) => w.padStart(15)).join('') + ' || 合计 Δ(触发/亏→盈/盈→亏/卖飞≥20%/≥50%)');
    for (const [name, rule] of Object.entries(RULES)) {
        const { perW, tot } = evalRule(rule, dly);
        console.log(name.padEnd(66)
            + WIN.map((w) => `${f4(perW[w].d)} n=${perW[w].n}`.padStart(15)).join('')
            + ` || ${f4(tot.d)} n=${tot.n} (救${tot.savedL}/${f4(tot.savedLDelta)} 伤${tot.cutW}/${f4(tot.cutWDelta)} 卖飞20%:${tot.reb20} 卖飞50%:${tot.reb50} 均反弹${(tot.n ? tot.rebSum / tot.n : 0).toFixed(1)}pt 盈转亏${tot.erasedWin})`);
    }
}
// 分层细看：用户新提案 A 的命中票
{
    const rule = RULES[Object.keys(RULES)[0]];
    console.log('\n──── 用户新提案 A 触发明细（delay=' + delayArg + 's；仅列基线实际 pnlPct/delta 看有意义者按 |Δ| 排序前 40）────');
    const hits = [];
    for (const w of WIN) for (const r of DATA[w]) {
        const s = simulate(r, rule, delayArg);
        if (s) hits.push({ w, r, s });
    }
    hits.sort((a, b) => Math.abs(b.s.delta) - Math.abs(a.s.delta));
    for (const { w, r, s } of hits.slice(0, 40)) {
        console.log(`  ${w} ${String(r.sym).padEnd(12)} ${String(r.type).padEnd(22)} hit@${String(s.hitS).padStart(3)}s dd${String(s.dd).padStart(6)}% mc${String(s.mc).padStart(6)} th-${s.th} 出场${s.simPct.toFixed(1).padStart(6)}% | 基线 ${s.basePnlPct.toFixed(1).padStart(6)}% (${s.firstLeg || '?'}@${String(s.firstExitSec).padStart(5)}s) Δ${f4(s.delta)} | 卖后300s最高${s.maxAfter.toFixed(1)}%(反弹+${s.rebound.toFixed(1)}pt) 剩余份额${(s.remain * 100).toFixed(0)}%`);
    }
}
// 分档敏感性：逐档扫阈值（其余三档固定在用户新提案值）
{
    console.log('\n──── 逐档阈值敏感性（其余档=用户新提案 15/25/35/45；delay=' + delayArg + 's；Δ / n / 卖飞≥20% / 盈转亏）────');
    const base = RULES[Object.keys(RULES)[0]];
    const names = ['>=40', '27~40', '13.4~27', '<13.4'];
    for (let ti = 0; ti < 4; ti++) {
        const row = [];
        for (const th of [10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60]) {
            const rule = { lines: TIER_LINES, t: base.t.slice() }; rule.t[ti] = th;
            const { tot } = evalRule(rule, delayArg);
            row.push(`-${th}: ${f4(tot.d)}/${tot.n}/${tot.reb20}/${tot.erasedWin}`);
        }
        console.log(`  ${names[ti].padEnd(9)} ` + row.join(' | '));
    }
}
// 分类型命中（用户新提案 A）
{
    const rule = RULES[Object.keys(RULES)[0]];
    const byType = {};
    for (const w of WIN) for (const r of DATA[w]) {
        const s = simulate(r, rule, delayArg); if (!s) continue;
        const k = r.type || r.firstType || '?';
        byType[k] = byType[k] || { n: 0, d: 0, cutW: 0, savedL: 0 };
        byType[k].n++; byType[k].d += s.delta;
        if (r.pnlPct > 0 && s.delta < 0) byType[k].cutW++;
        if (r.pnlPct <= 0 && s.delta > 0) byType[k].savedL++;
    }
    console.log('\n──── 用户新提案 A 分买入类型（被触发回合）────');
    for (const [k, v] of Object.entries(byType).sort((a, b) => b[1].n - a[1].n)) console.log(`  ${k.padEnd(30)} n=${v.n} Δ=${f4(v.d)} 伤${v.cutW} 救${v.savedL}`);
}
