#!/usr/bin/env node
/**
 * T290 涨幅聚焦度·终点切（riseConcentrationEndPct）静态效果粗筛（零 DB：读本地已抽取的成交票快照）
 *   样本=三窗 T280g 基线实验（主包 v88）里 steady 类型（steady_trend_climb / suspected_weak_zhuang）的**执行交易**的票。
 *   每票在 fire 帧（可靠价链截到 fire tick）用引擎同款 detectSwings 复刻腿起点，现算三个读数：
 *     起点切=FA riseConcentrationPct 朴素复刻（与信号快照值对拍验证复刻）/ 终点切=朴素镜像 / 滑动窗=任意 ≤10s 窗最大覆盖（上界参照）。
 *   ⚠静态直接账只作粗筛：腿条件不满足=不触发，之后条件再满足仍可触发（换点 / 路径连锁看不见）——门效果须引擎 A/B。
 * 用法：node scripts/tmp-t290-end-conc-study.cjs [--detail]
 */
'use strict';
const path = require('path');
const L = require('./tmp-golden-steady-lib.cjs');
const { detectSwings } = require(path.join(__dirname, '..', 'src', 'market-analysis', 'buy-point-snapshot.js'));

const D = path.join(__dirname, '..', 'data', 'type-study');
const FILES = [['w1003', 'riseleg-43227afc.json.gz'], ['w1019', 'riseleg-ced31084.json.gz'], ['w1102', 'riseleg-a47a80a9.json.gz']];
const W = 10000;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const DETAIL = process.argv.includes('--detail');

function legStartOf(chain) {
    if (chain.length < 2) return null;
    const sw = detectSwings(chain.map((c) => ({ dt: c.ts, priceBnb: c.price })), 5);
    const last = chain[chain.length - 1];
    if (sw.lastDir === 1) { const lp = sw.points[sw.points.length - 1]; return { ts: lp.dt, price: lp.price }; }
    if (sw.lastDir === 0) {
        if (!(last.price > chain[0].price)) return null;
        let m = chain[0]; for (const c of chain) if (c.price < m.price) m = c;
        return { ts: m.ts, price: m.price };
    }
    return null;
}
const pxAt = (chain, t) => { let lo = 0, hi = chain.length - 1, ans = -1; while (lo <= hi) { const mid = (lo + hi) >> 1; if (chain[mid].ts <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1; } return ans >= 0 ? chain[ans].price : null; };
// 起点：FA ③ 逐字
function concStart(chain, ls, lastTs, ampl) {
    let mx = null;
    for (let k = 0; ; k++) {
        const lo = ls.ts + k * W, hi = lo + W;
        if (lastTs <= lo) break;
        let base = ls.price, end = null;
        for (const p of chain) { if (p.ts <= lo) base = p.price; if (p.ts <= hi) end = p.price; }
        if (end === null) break;
        if (base > 0) { const rise = parseFloat(((end / base - 1) * 100).toFixed(2)); if (mx === null || rise > mx) mx = rise; }
        if (hi >= lastTs) break;
    }
    return mx !== null && ampl > 0 ? parseFloat((mx / ampl * 100).toFixed(2)) : null;
}
// 终点：镜像
function concEnd(chain, ls, lastTs, ampl) {
    let mx = null;
    for (let k = 0; ; k++) {
        const hi = lastTs - k * W;
        if (hi <= ls.ts) break;
        const lo = Math.max(hi - W, ls.ts);
        let base = ls.price, end = null;
        for (const p of chain) { if (p.ts <= lo) base = p.price; if (p.ts <= hi) end = p.price; }
        if (end === null) break;
        if (base > 0) { const rise = parseFloat(((end / base - 1) * 100).toFixed(2)); if (mx === null || rise > mx) mx = rise; }
        if (hi - W <= ls.ts) break;
    }
    return mx !== null && ampl > 0 ? parseFloat((mx / ampl * 100).toFixed(2)) : null;
}
// 滑动窗上界：任意 ≤10s 窗内自最低现价到窗末 tick 价的涨幅 ÷ 腿幅
function slideUpper(chain, ls, lastTs, ampl) {
    let mx = null;
    for (const p of chain) {
        if (p.ts < ls.ts || p.ts > lastTs) continue;
        const ws = Math.max(p.ts - W, ls.ts);
        let m = pxAt(chain, ws);
        for (const c of chain) { if (c.ts <= ws || c.ts > p.ts) continue; if (c.price < m) m = c.price; }
        if (!(m > 0)) continue;
        const cover = (p.price / m - 1) * 100;
        if (mx === null || cover > mx) mx = cover;
    }
    return mx !== null && ampl > 0 ? parseFloat((mx / ampl * 100).toFixed(2)) : null;
}

const rows = [];
let execTotal = 0, steadyTotal = 0, noLeg = 0, snapMismatch = 0, snapCompared = 0;
for (const [win, file] of FILES) {
    let built; try { built = L.build(path.join(D, file)); } catch (e) { console.log(`跳过 ${win}：${e.message}`); continue; }
    for (const r of built.tokens) {
        if (!r.exec) continue;
        execTotal++;
        if (!r.steady) continue;
        steadyTotal++;
        if (!(r.fireIdx >= 0) || !(r.p0 > 0) || !isNum(r.pnl)) { noLeg++; continue; }
        const chain = r.chain.slice(0, r.fireIdx + 1).map((c) => ({ ts: c.t, price: c.p }));
        const lastTs = chain[chain.length - 1].ts;
        const ls = legStartOf(chain);
        const ampl = isNum(r.tf.riseLegAmplPct) ? r.tf.riseLegAmplPct : null;
        if (!ls || !(ampl > 0)) { noLeg++; continue; }
        const cs = concStart(chain, ls, lastTs, ampl), ce = concEnd(chain, ls, lastTs, ampl), sl = slideUpper(chain, ls, lastTs, ampl);
        if (isNum(r.tf.riseConcentrationPct)) { snapCompared++; if (Math.abs(cs - r.tf.riseConcentrationPct) > 0.011) snapMismatch++; }
        rows.push({ win, sym: r.sym, addr: r.addr, leg: r.legId, pnl: r.pnl, buy: r.buy, roi: isNum(r.roi) ? r.roi * 100 : null, legSec: r.tf.riseLegSec, surge: r.tf.surgeStartSec, ampl, cs, ce, sl, snap: r.tf.riseConcentrationPct, type: r.type, chain, fireTs: r.fireTs });
    }
}
const sum = (a, f) => a.reduce((x, r) => x + (f(r) || 0), 0);
function stat(a) {
    if (!a.length) return '0 票';
    const pnl = sum(a, (r) => r.pnl), buy = sum(a, (r) => r.buy);
    const wins = a.filter((r) => r.pnl > 0).length, big = a.filter((r) => r.roi <= -10).length, bigWin = a.filter((r) => r.roi >= 50).length;
    return `${String(a.length).padStart(3)} 票｜净额 ${(pnl >= 0 ? '+' : '') + pnl.toFixed(4)} B｜买入 ${buy.toFixed(2)} B｜ROI ${buy > 0 ? (pnl / buy * 100).toFixed(2) : '—'}%｜胜 ${wins}（${(wins / a.length * 100).toFixed(1)}%）｜大亏(≤−10%) ${big}｜大赢(≥+50%) ${bigWin}`;
}
console.log(`执行交易 ${execTotal} 票，其中 steady 类型 ${steadyTotal} 票；可复算 ${rows.length} 票（无 fire 帧/腿 ${noLeg}）`);
console.log(`复刻校验：起点切朴素实现 vs 信号快照 riseConcentrationPct——比对 ${snapCompared} 票，不一致 ${snapMismatch} 票`);
console.log('\n按窗口：');
for (const [win] of FILES) console.log(`  ${win}: ${stat(rows.filter((r) => r.win === win))}`);
console.log('\n按触发腿：');
for (const leg of [...new Set(rows.map((r) => r.leg))].sort()) console.log(`  ${leg}: ${stat(rows.filter((r) => r.leg === leg))}`);
console.log('\n起点切（现行键，快照值）分布：');
for (const [name, f] of [['null', (r) => !isNum(r.snap)], ['<50', (r) => isNum(r.snap) && r.snap < 50], ['50~70', (r) => isNum(r.snap) && r.snap >= 50 && r.snap < 70], ['70~85', (r) => isNum(r.snap) && r.snap >= 70 && r.snap < 85], ['≥85（本应被尾门拦）', (r) => isNum(r.snap) && r.snap >= 85]]) console.log(`  ${name.padEnd(16)} ${stat(rows.filter(f))}`);
console.log('\n终点切（新键）分布：');
for (const [name, f] of [['null', (r) => !isNum(r.ce)], ['<50', (r) => isNum(r.ce) && r.ce < 50], ['50~70', (r) => isNum(r.ce) && r.ce >= 50 && r.ce < 70], ['70~85', (r) => isNum(r.ce) && r.ce >= 70 && r.ce < 85], ['85~<100', (r) => isNum(r.ce) && r.ce >= 85 && r.ce < 100], ['=100', (r) => r.ce === 100]]) console.log(`  ${name.padEnd(16)} ${stat(rows.filter(f))}`);
console.log('\n尾门线 85 下的四种切法（静态直接账=被拦票的盈亏；引擎里会换点，只作粗筛）：');
for (const [name, f] of [
    ['起点切 ≥85（现行已拦，此处应为空或 IS NULL 放行）', (r) => isNum(r.cs) && r.cs >= 85],
    ['终点切 ≥85（新键会拦）', (r) => isNum(r.ce) && r.ce >= 85],
    ['两键取大 ≥85（结合）', (r) => Math.max(isNum(r.cs) ? r.cs : 0, isNum(r.ce) ? r.ce : 0) >= 85],
    ['两键都 <85 但滑动窗 ≥85（两键仍漏）', (r) => (isNum(r.cs) ? r.cs : 0) < 85 && (isNum(r.ce) ? r.ce : 0) < 85 && isNum(r.sl) && r.sl >= 85],
    ['滑动窗 ≥85（全相位口径）', (r) => isNum(r.sl) && r.sl >= 85],
]) { const a = rows.filter(f); console.log(`  ${name}\n      → ${stat(a)}\n      留下 ${stat(rows.filter((r) => !f(r)))}`); }
// 腿龄被断流撑长
{
    const a = rows.filter((r) => isNum(r.legSec) && isNum(r.surge));
    const stretched = a.filter((r) => r.legSec - r.surge >= 10);
    const med = (x) => { const s = x.filter(isNum).sort((p, q2) => p - q2); return s.length ? s[s.length >> 1] : null; };
    console.log(`\n腿龄 vs 实际拉升时长（surgeStartSec）：可比 ${a.length} 票；腿龄 − 拉升时长 ≥10s 的 ${stretched.length} 票（${(stretched.length / a.length * 100).toFixed(0)}%）；中位腿龄 ${med(a.map((r) => r.legSec))}s / 中位拉升 ${med(a.map((r) => r.surge))}s；腿幅中位 ${med(rows.map((r) => r.ampl))}%`);
}
// ── 阈值扫描（用户「可以把阈值再极端一些，90/95/100 试试」）：三口径 × 线 85/90/95/100 ──
{
    const val = { '终点切（新键）': (r) => (isNum(r.ce) ? r.ce : 0), '两键取大': (r) => Math.max(isNum(r.cs) ? r.cs : 0, isNum(r.ce) ? r.ce : 0), '滑动窗（全相位上界）': (r) => (isNum(r.sl) ? r.sl : 0) };
    // bootstrap：被拦组按票有放回重采样 10000 次，净额 >0 的比例（样本内不确定性，不是样本外概率）
    let seed = 20261202; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const bootPos = (a) => { if (!a.length) return null; let pos = 0; for (let k = 0; k < 10000; k++) { let s = 0; for (let i = 0; i < a.length; i++) s += a[Math.floor(rnd() * a.length)].pnl; if (s > 0) pos++; } return pos / 100; };
    for (const [name, v] of Object.entries(val)) {
        console.log(`\n阈值扫描·${name}：`);
        for (const line of [85, 90, 95, 100]) {
            const hit = rows.filter((r) => v(r) >= line), keep = rows.filter((r) => v(r) < line);
            const pnl = sum(hit, (r) => r.pnl), buy = sum(hit, (r) => r.buy), kpnl = sum(keep, (r) => r.pnl), kbuy = sum(keep, (r) => r.buy);
            const bigWin = hit.filter((r) => r.roi >= 150).length, rest = hit.filter((r) => r.roi < 150);
            console.log(`  线 ${line}：拦 ${String(hit.length).padStart(2)} 票｜被拦组 净额 ${(pnl >= 0 ? '+' : '') + pnl.toFixed(4)} B｜ROI ${buy > 0 ? (pnl / buy * 100).toFixed(2) : '—'}%｜胜 ${hit.filter((r) => r.pnl > 0).length}｜大亏 ${hit.filter((r) => r.roi <= -10).length}｜≥+150% ${bigWin}｜去掉 ≥+150% 后 ${rest.length} 张 Σ ${(sum(rest, (r) => r.pnl) >= 0 ? '+' : '') + sum(rest, (r) => r.pnl).toFixed(4)} B｜bootstrap 净额>0 ${bootPos(hit) === null ? '—' : bootPos(hit).toFixed(1) + '%'}`);
            console.log(`          留下 ${keep.length} 票｜净额 ${(kpnl >= 0 ? '+' : '') + kpnl.toFixed(4)} B｜ROI ${kbuy > 0 ? (kpnl / kbuy * 100).toFixed(2) : '—'}%｜vs 全体 ROI ${(sum(rows, (r) => r.pnl) / sum(rows, (r) => r.buy) * 100).toFixed(2)}%`);
            const byWin = FILES.map(([win]) => { const a = hit.filter((r) => r.win === win); const s2 = sum(a, (r) => r.pnl); return `${win} ${a.length} 张 ${(s2 >= 0 ? '+' : '') + s2.toFixed(4)}`; });
            console.log(`          逐窗：${byWin.join('｜')}`);
        }
    }
    console.log('\n终点切分档逐票（85 ≤ x < 100 的票）：');
    for (const r of rows.filter((x) => isNum(x.ce) && x.ce >= 85 && x.ce < 100).sort((a, b) => a.ce - b.ce)) console.log(`  ${r.win} ${(r.sym || '').slice(0, 14).padEnd(14)} ${r.addr.slice(0, 8)}…${r.addr.slice(-4)} 终点切 ${String(r.ce).padStart(6)}｜roi ${(r.roi >= 0 ? '+' : '') + r.roi.toFixed(1).padStart(6)}% pnl ${r.pnl.toFixed(4).padStart(8)}｜腿龄 ${String(r.legSec).padStart(6)}s 腿幅 ${String(r.ampl).padStart(6)}%｜起点切 ${String(r.snap).padStart(6)} 滑动 ${String(r.sl).padStart(6)}`);
    console.log('\n终点切 =100 的 15 票之外的「滑动窗 ≥85 ∧ 终点切 <85」6 票（读数）：');
    for (const r of rows.filter((x) => isNum(x.sl) && x.sl >= 85 && !(isNum(x.ce) && x.ce >= 85)).sort((a, b) => a.pnl - b.pnl)) console.log(`  ${r.win} ${(r.sym || '').slice(0, 14).padEnd(14)} ${r.addr.slice(0, 8)}…${r.addr.slice(-4)} 滑动 ${String(r.sl).padStart(6)}｜终点切 ${String(r.ce).padStart(6)}｜roi ${(r.roi >= 0 ? '+' : '') + r.roi.toFixed(1).padStart(6)}% pnl ${r.pnl.toFixed(4).padStart(8)}`);
}
// ── 相位重放（用户「之前的算法是不是有可能误伤『涨幅靠近尾巴』的好票」）：思想实验——同一波流形状，只把「腿起点后的
//    断流时长」换成 d=1..59 秒（= 把桶相对一波流的相位转一圈），T252 起点切尾门（<85 放行）会拦掉的相位占比 = 这张票的误伤概率
//    （假设真实断流时长相对 10 秒桶近似均匀）。d=真实断流时长时读数须回等于信号快照里的起点切（自检）。──
{
    const pxAtMs = (chain, t) => { let lo = 0, hi = chain.length - 1, ans = -1; while (lo <= hi) { const mid = (lo + hi) >> 1; if (chain[mid].ts <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1; } return ans >= 0 ? chain[ans].price : null; };
    const phaseScan = (r) => {
        const chain = r.chain; const ls = legStartOf(chain); const last = chain[chain.length - 1];
        if (!ls || !(r.ampl > 0)) return null;
        let s = null; // 断流结束=腿内首笔价格离开低点价的 tick 距腿起点秒数
        for (const p of chain) { if (p.ts < ls.ts) continue; if (p.ts > last.ts) break; if (p.price !== ls.price) { s = p.ts - ls.ts; break; } }
        if (s === null) return null;
        const T = last.ts - ls.ts; let hit = 0, n = 0, selfOk = null;
        for (let d = 1000; d <= 59000; d += 1000) {
            const nodes = [ls.ts]; // 反事实节点（原链时间）= 腿起点 + 10k + s − d（k≥1，≤ 末价点）；落在断流段的节点现价=低点价
            for (let k = 1; ; k++) { const t = ls.ts + k * W + s - d; if (t > last.ts) break; if (t > ls.ts) nodes.push(t); }
            if (nodes[nodes.length - 1] < last.ts) nodes.push(last.ts); // 末桶半窗截断：桶末价=末价点
            let mx = null;
            for (let i = 1; i < nodes.length; i++) {
                const base = pxAtMs(chain, nodes[i - 1]), end = pxAtMs(chain, nodes[i]);
                if (!(end > 0) || !(base > 0)) continue;
                const rise = parseFloat(((end / base - 1) * 100).toFixed(2));
                if (mx === null || rise > mx) mx = rise;
            }
            if (mx === null) continue;
            const share = parseFloat((mx / r.ampl * 100).toFixed(2));
            n++; if (share >= 85) hit++;
            if (s % 1000 === 0 && d === s) selfOk = Math.abs(share - r.snap) <= 0.02;
        }
        return { s, T, hit, n, selfOk };
    };
    for (const [title, pick] of [['滑动窗 ≥85 的票（10 秒一波流贴买点）', (r) => isNum(r.sl) && r.sl >= 85], ['对照：滑动窗 <85 的票', (r) => isNum(r.sl) && r.sl < 85]]) {
        const a = rows.filter(pick).map((r) => ({ r, ph: phaseScan(r) })).filter((x) => x.ph);
        const expLoss = sum(a, (x) => x.r.pnl * x.ph.hit / x.ph.n);
        const meanP = a.length ? sum(a, (x) => x.ph.hit / x.ph.n) / a.length : 0;
        const selfBad = a.filter((x) => x.ph.selfOk === false).length, selfN = a.filter((x) => x.ph.selfOk !== null).length;
        console.log(`\n相位重放·${title}：${a.length} 票｜起点切 ≥85 的相位占比 平均 ${(meanP * 100).toFixed(1)}%｜按此概率的期望误伤（Σ 盈亏×概率）${(expLoss >= 0 ? '+' : '') + expLoss.toFixed(4)} B｜自检（d=真实断流时长时读数=快照）${selfN - selfBad}/${selfN} 一致`);
        if (pick(rows.find((r) => isNum(r.sl) && r.sl >= 85)) === true) {
            for (const { r, ph } of a.sort((x, y) => y.r.pnl - x.r.pnl)) console.log(`  ${r.win} ${(r.sym || '').slice(0, 12).padEnd(12)} roi ${(r.roi >= 0 ? '+' : '') + r.roi.toFixed(1).padStart(6)}% pnl ${r.pnl.toFixed(4).padStart(8)}｜断流 ${String(ph.s / 1000).padStart(3)}s 腿长 ${String((ph.T / 1000).toFixed(1)).padStart(6)}s｜真实起点切 ${String(r.snap).padStart(6)} 终点切 ${String(r.ce).padStart(6)} 滑动 ${String(r.sl).padStart(6)}｜被拦相位 ${String(ph.hit).padStart(2)}/${ph.n} = ${(ph.hit / ph.n * 100).toFixed(0)}%`);
            const big = a.filter((x) => x.r.roi >= 150), loss = a.filter((x) => x.r.roi <= -10);
            console.log(`  拆开：≥+150% 的 ${big.length} 张 期望被拦金额 ${(-sum(big, (x) => x.r.pnl * x.ph.hit / x.ph.n)).toFixed(4)} B（损失）｜大亏 ≤−10% 的 ${loss.length} 张 期望被拦金额 ${(-sum(loss, (x) => x.r.pnl * x.ph.hit / x.ph.n)).toFixed(4)} B（=少亏）`);
        }
    }
}
if (DETAIL) {
    console.log('\n逐票（终点切 ≥85 的票）：');
    for (const r of rows.filter((x) => isNum(x.ce) && x.ce >= 85).sort((a, b) => a.pnl - b.pnl)) console.log(`  ${r.win} ${(r.sym || '').slice(0, 14).padEnd(14)} ${r.addr.slice(0, 8)}…${r.addr.slice(-4)} ${String(r.leg).padEnd(10)} roi ${(r.roi >= 0 ? '+' : '') + r.roi.toFixed(1).padStart(6)}% pnl ${r.pnl.toFixed(4).padStart(8)}｜腿龄 ${String(r.legSec).padStart(6)}s 拉升 ${String(r.surge).padStart(5)}s 腿幅 ${String(r.ampl).padStart(6)}%｜起点切 ${String(r.snap).padStart(6)} 终点切 ${String(r.ce).padStart(6)} 滑动 ${String(r.sl).padStart(6)}`);
    console.log('\n逐票（两键都 <85 但滑动窗 ≥85）：');
    for (const r of rows.filter((x) => (isNum(x.cs) ? x.cs : 0) < 85 && (isNum(x.ce) ? x.ce : 0) < 85 && isNum(x.sl) && x.sl >= 85).sort((a, b) => a.pnl - b.pnl)) console.log(`  ${r.win} ${(r.sym || '').slice(0, 14).padEnd(14)} ${r.addr.slice(0, 8)}…${r.addr.slice(-4)} ${String(r.leg).padEnd(10)} roi ${(r.roi >= 0 ? '+' : '') + r.roi.toFixed(1).padStart(6)}% pnl ${r.pnl.toFixed(4).padStart(8)}｜腿龄 ${String(r.legSec).padStart(6)}s 拉升 ${String(r.surge).padStart(5)}s 腿幅 ${String(r.ampl).padStart(6)}%｜起点切 ${String(r.snap).padStart(6)} 终点切 ${String(r.ce).padStart(6)} 滑动 ${String(r.sl).padStart(6)}`);
}
