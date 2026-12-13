// 78：持续上涨家族（steady_trend_climb + smart_money_trend_climb）买点·「靠近买入点峰后流动性比」分析
//   （2026-12-12 用户看 d2caef11 w1 窗口 0xb21cad37…7777 的 smart_money 买点：「没有控制买入前拉盘速度的门吗」
//    →「拉盘速度太快并且上去后，流动性有衰竭迹象」→ 扫 smart_money + 持续上涨两个类型，postPeakLiqPct 改只算靠近买入点的 peak）
//   新口径：取 fire tick 前 W 秒窗口内的逐秒成交额，peak=窗口内峰值秒，after=peak 之后（更靠近 fire）有成交各秒，
//   值 = median(after) ÷ peak ×100。与 FA 旧口径（首 600 秒全局峰值）的差异=峰值只在 fire 前短窗里找。
//   读 audit-steady-liq.cjs 的产物 jsonl.gz。盈亏双口径：已实现回合 pnl（FIFO）+ 事后走势 ret300/ret600（买点后相对涨跌）。
//   用法：node scripts/mm-gate-audit/78-steady-liq-exhaustion.js <jsonl.gz> [--list]
const fs = require('fs');
const zlib = require('zlib');
const path = require('path');
const COST = 0.2; // 回合成本（回测 cards 4 × 0.05 B）
const stat = (xs) => { const n = xs.length, pnl = xs.reduce((s, r) => s + r.pnl, 0), w = xs.filter((r) => r.pnl > 0).length; return { n, w, wr: n ? w / n * 100 : NaN, roi: n ? pnl / (COST * n) * 100 : NaN, pnl }; };
const FILE = process.argv[2];
if (!FILE) { console.error('用法：node scripts/mm-gate-audit/78-steady-liq-exhaustion.js <jsonl.gz> [--list]'); process.exit(2); }
const rows = zlib.gunzipSync(fs.readFileSync(FILE)).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const s = JSON.parse(fs.readFileSync(FILE + '.summary.json', 'utf8'));
console.log(`[数据] ${path.basename(FILE)}｜exp ${s.exp}｜信号 ${s.signals}｜成交 ${s.executed}｜token ${s.tokens}｜tick ${s.tickRows}｜Σpnl ${s.sumPnl}｜定位 ${JSON.stringify(s.asis)}`);

const num = (v) => typeof v === 'number' && Number.isFinite(v);
const exec = rows.filter((r) => r.exec && num(r.pnl));
const ver = rows.filter((r) => r.asis === 'verified');
const verExec = exec.filter((r) => r.asis === 'verified');
const wr = (x) => (Number.isFinite(x) ? x.toFixed(1) + '%' : '-'), roi = (x) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(2) + '%' : '-');

// 新口径：fire 前 W 秒内的峰值，after=峰值之后（下标更小，更靠近 fire）有成交各秒的中位数
function nearPeakLiq(preSecVol, W) {
    if (!preSecVol) return null;
    let peak = 0, peakIdx = -1;
    for (let i = 0; i < W && i < preSecVol.length; i++) { const v = preSecVol[i] || 0; if (v > peak) { peak = v; peakIdx = i; } }
    if (peakIdx < 0 || peak <= 0) return null;
    const after = [];
    for (let i = 0; i < peakIdx; i++) if (preSecVol[i] > 0) after.push(preSecVol[i]);
    if (!after.length) return null;
    after.sort((a, b) => a - b);
    const n = after.length;
    const med = n % 2 ? after[(n - 1) / 2] : (after[n / 2 - 1] + after[n / 2]) / 2;
    return +(med / peak * 100).toFixed(2);
}

// ── 分桶读数：给定取数函数，输出各桶的回合战绩 + 事后走势 ──
const mean = (xs, k) => { const v = xs.filter((r) => r.oc && num(r.oc[k])); return v.length ? v.reduce((a, r) => a + r.oc[k], 0) / v.length : NaN; };
function bucket(rowsArg, keyFn, edges) {
    const nameOf = (i) => (i === 0 ? `<${edges[0]}` : i === edges.length ? `≥${edges[edges.length - 1]}` : `[${edges[i - 1]},${edges[i]})`);
    const out = [];
    for (let i = 0; i <= edges.length; i++) {
        const pick = rowsArg.filter((r) => { const v = keyFn(r); return v !== null && v !== undefined && (i === 0 ? v < edges[0] : i === edges.length ? v >= edges[edges.length - 1] : v >= edges[i - 1] && v < edges[i]); });
        out.push({ name: nameOf(i), pick });
    }
    return out;
}
function showBucket(title, rowsArg, keyFn, edges, withOc) {
    console.log(`\n■ ${title}`);
    for (const { name, pick } of bucket(rowsArg, keyFn, edges)) {
        const st = stat(pick);
        const oc = withOc ? `｜买点后 ret300 均 ${(mean(pick, 'ret300')).toFixed(1)}% ret600 均 ${(mean(pick, 'ret600')).toFixed(1)}% max600 均 ${(mean(pick, 'max600')).toFixed(1)}%` : '';
        console.log(`  ${name.padEnd(8)} 成交 ${String(st.n).padStart(3)}｜胜率 ${wr(st.wr).padStart(6)}｜收益率 ${roi(st.roi).padStart(8)}｜Σ${st.pnl.toFixed(4).padStart(9)}${oc}`);
    }
}

console.log('\n━━ 0. 两类型成交回合总览（FIFO 口径，成本 0.2 B/回合）━');
const all = stat(exec);
console.log(`  全部 ${String(all.n).padStart(3)} 回合｜胜率 ${wr(all.wr)}｜收益率 ${roi(all.roi)}｜Σ${all.pnl.toFixed(4)}`);
for (const t of ['steady_trend_climb', 'smart_money_trend_climb']) {
    const st = stat(exec.filter((r) => r.type === t));
    console.log(`  ${t.padEnd(24)} ${String(st.n).padStart(3)} 回合｜胜率 ${wr(st.wr)}｜收益率 ${roi(st.roi)}｜Σ${st.pnl.toFixed(4)}`);
}

console.log('\n━━ 1. 新口径「靠近买入点峰后流动性比」各窗口 W 的分桶（已成交·verified）━');
for (const W of [30, 60, 90, 120]) {
    const keyFn = (r) => nearPeakLiq(r.preSecVol, W);
    const withVals = verExec.filter((r) => nearPeakLiq(r.preSecVol, W) !== null);
    showBucket(`W=${W}s（有值 ${withVals.length}/${verExec.length} 回合；null=峰值就是 fire 那一秒/窗口内无后续秒）`, verExec, keyFn, [10, 20, 40, 70], true);
}

console.log('\n━━ 2. 对照：FA 旧口径 postPeakLiqPct（首 600 秒全局峰值）分桶（已成交·verified）━');
showBucket('旧口径', verExec, (r) => (num(r.tf && r.tf.postPeakLiqPct) ? r.tf.postPeakLiqPct : null), [10, 20, 40, 70], true);

console.log('\n━━ 3. 单块买额 maxBlockBuyBnb（拉盘力度）分桶（已成交·verified）━');
showBucket('单块买额', verExec, (r) => (num(r.tf && r.tf.maxBlockBuyBnb) ? r.tf.maxBlockBuyBnb : null), [0.3, 0.5, 1.0, 1.41], true);

console.log('\n━━ 4. 买点较发行价 currentVsLaunchPct 分桶（已成交·verified）━');
showBucket('较发行价', verExec, (r) => (num(r.tf && r.tf.currentVsLaunchPct) ? r.tf.currentVsLaunchPct : null), [40, 80, 120, 200], true);

// ── 关键交叉：新口径流动性衰竭（W=60）∧ 单块买额 分桶 ──
console.log('\n━━ 5. 交叉：W=60 新口径流动性比 <15（衰竭）∧ 单块买额 ≥0.3（已成交·verified）━');
const W60 = (r) => nearPeakLiq(r.preSecVol, 60);
const cross = verExec.filter((r) => { const v = W60(r); return v !== null && v < 15 && num(r.tf && r.tf.maxBlockBuyBnb) && r.tf.maxBlockBuyBnb >= 0.3; });
{
    const st = stat(cross);
    console.log(`  命中 ${String(st.n).padStart(3)} 回合｜胜率 ${wr(st.wr)}｜收益率 ${roi(st.roi)}｜Σ${st.pnl.toFixed(4)}｜ret300 均 ${mean(cross, 'ret300').toFixed(1)}%｜ret600 均 ${mean(cross, 'ret600').toFixed(1)}%`);
    const rest = stat(verExec.filter((r) => !cross.includes(r)));
    console.log(`  其余 ${String(rest.n).padStart(3)} 回合｜胜率 ${wr(rest.wr)}｜收益率 ${roi(rest.roi)}｜Σ${rest.pnl.toFixed(4)}`);
}

if (process.argv.includes('--list')) {
    console.log('\n━━ 命中交叉的回合逐条（--list）━');
    for (const r of cross.sort((a, b) => (a.pnl || 0) - (b.pnl || 0))) {
        const v = W60(r);
        console.log(`  ${r.sym || r.a} ${r.a} ${r.type} 票龄 ${r.tf.tokenAgeSec}s 新口径(W60) ${v} 单块买 ${r.tf.maxBlockBuyBnb} 旧口径 ${r.tf.postPeakLiqPct} 较发行价 ${r.tf.currentVsLaunchPct}% chg30 ${r.tf.chg30Pct}% 回合 ${(r.pnl / COST * 100).toFixed(1)}% ret300 ${r.oc ? r.oc.ret300 : '-'}%`);
    }
}
