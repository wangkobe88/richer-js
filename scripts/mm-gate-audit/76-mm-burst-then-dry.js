// 76：普通做市币「短时突拉后流动性消减」臂（T313 续二十七，mm_burst_then_dry = maxBlockBuyBnb >= 1.41 ∧ postPeakLiqPct < 15）的静态依据
//   （2026-12-11 用户看完 LOOP 0xbea9b8e531b1e09f136fdae080915b688d5f7777 的买点：「买入的点位是不是过高了……似乎是一个突然的拉盘上来的」
//    → 两条静态候选 A / B →「A/B 同时满足我认为就是一个短时间上涨后流动性消减，把 A/B 同时满足 落成一个门吧」）。
//   本案落地前的静态基线 = 七条做市门臂版（logs/mm-audit-20261211-7arms：fb6103d0 / ffa15e74 / a3bdf473）——臂落地后的新基线上重跑只是换目录。
//   A 部分 = 臂落地后对这条臂的「命中回合战绩」复核；B / C / D 部分 = 立臂时试过、不采用的改法留档（别再提）。
//   判据读 fire 因子表=买点时刻的精确值；回合=一条已成交买信号、成本 0.2 B。全部静态，只定方向。
//   用法：MM_AUDIT_DIR=<目录> node scripts/mm-gate-audit/76-mm-burst-then-dry.js [--list]
const { WINNAME, DATA } = require('./lib.js');
const { stat } = require('./60-winrate-roi.js');
const T = 'market_maker_regular_pit';
const LINE_A = 1.41, LINE_B = 15;
const LOOP = '0xbea9b8e531b1e09f136fdae080915b688d5f7777';
const P = {}; for (const w of ['coll', 'w1', 'w2']) P[w] = DATA[w].filter((r) => r.type === T && r.exec && Number.isFinite(r.pnl));
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const wr = (x) => Number.isFinite(x) ? x.toFixed(1) + '%' : '-', roi = (x) => Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(2) + '%' : '-';
const cell = (s) => s.n ? `${String(s.n).padStart(2)} 回合 ${wr(s.wr).padStart(6)} ${roi(s.roi).padStart(8)} Σ${s.pnl.toFixed(4).padStart(8)}` : '   —';
const ALL = {}; for (const w of ['coll', 'w1', 'w2']) ALL[w] = DATA[w].filter((r) => r.exec && Number.isFinite(r.pnl));
/** 命中组读数 + 拿掉后做市币回合 / 整窗的胜率与收益率（三窗各一行） */
function show(title, pred) {
    console.log(`\n■ ${title}`);
    for (const w of ['coll', 'w1', 'w2']) {
        const h = P[w].filter(pred), rest = stat(P[w].filter((r) => !pred(r))), base = stat(P[w]);
        const whole = stat(ALL[w]), wholeRest = stat(ALL[w].filter((r) => !(r.type === T && pred(r))));
        console.log(`  ${WINNAME[w].padEnd(5)} 命中 ${cell(stat(h))}｜做市币回合 ${wr(base.wr)} / ${roi(base.roi)} → ${wr(rest.wr)} / ${roi(rest.roi)}｜整窗 ${wr(whole.wr)} / ${roi(whole.roi)} → ${wr(wholeRest.wr)} / ${roi(wholeRest.roi)}`);
    }
}
const A = (x) => num(x) && x >= LINE_A, B = (x) => num(x) && x < LINE_B;
const hit = (r) => A(r.tf.maxBlockBuyBnb) && B(r.tf.postPeakLiqPct);
console.log('━━ A. 臂的静态依据（七条做市门臂基线的做市币已成交回合）━');
show('A：单块买额 maxBlockBuyBnb >= 1.41', (r) => A(r.tf.maxBlockBuyBnb));
show('B：峰后流动性比 postPeakLiqPct < 15', (r) => B(r.tf.postPeakLiqPct));
show('A ∨ B', (r) => A(r.tf.maxBlockBuyBnb) || B(r.tf.postPeakLiqPct));
show('★A ∧ B（落地臂 mm_burst_then_dry）', hit);
console.log('\n■ 命中回合逐条（--list）');
if (process.argv.includes('--list')) {
    for (const w of ['coll', 'w1', 'w2']) for (const r of P[w].filter(hit)) console.log(`  [${w}] ${r.sym} ${r.a} 票龄 ${r.tf.tokenAgeSec}s 单块买 ${r.tf.maxBlockBuyBnb} 峰后流动性比 ${r.tf.postPeakLiqPct} 较发行价 ${r.tf.currentVsLaunchPct}% 回合 ${(r.pnl / 0.2 * 100).toFixed(1)}%`);
} else console.log('  （加 --list 逐条带地址）');

console.log('\n━━ B. 线值敏感度（拿掉命中回合后的胜率 / 收益率）━');
for (const [name, f, xs] of [['单块买额 ≥ X（B 线 15）', (x) => (r) => num(r.tf.maxBlockBuyBnb) && r.tf.maxBlockBuyBnb >= x && B(r.tf.postPeakLiqPct), [1.2, 1.3, 1.4, 1.41, 1.45, 1.5, 1.7, 2.0, 2.5, 3]], ['峰后流动性比 < X（A 线 1.41）', (x) => (r) => A(r.tf.maxBlockBuyBnb) && num(r.tf.postPeakLiqPct) && r.tf.postPeakLiqPct < x, [5, 10, 12, 15, 16, 18, 19, 20, 22]]]) {
    console.log(`\n■ ${name}`);
    for (const x of xs) {
        const cells = ['w1', 'w2', 'coll'].map((w) => { const pred = f(x); const h = P[w].filter(pred), a = stat(P[w].filter((r) => !pred(r))); return `${WINNAME[w]} 拿 ${String(h.length).padStart(2)}（盈 ${h.filter((r) => r.pnl > 0).length}）→ ${wr(a.wr)} / ${roi(a.roi)}`; });
        console.log(`  X=${String(x).padEnd(5)} ${cells.join('｜')}`);
    }
}

console.log('\n━━ C. 试算过、不采用的改法（留档）━');
show('C1 腿起点较首价 >30%（rise_leg_start_high 给做市币激活）', (r) => num(r.tf.riseLegStartVsFirstPct) && r.tf.riseLegStartVsFirstPct > 30);
show('C2 买点前 3 秒涨幅占腿幅 ≥50%（spike_end_entry 给做市币激活）', (r) => num(r.tf.riseLegTailJumpSharePct) && r.tf.riseLegTailJumpSharePct >= 50);
show('C3 较发行价 ≥250%（点位上限）', (r) => r.tf.currentVsLaunchPct >= 250);
show('C4 mm_pulse_leg 线 98 → 95', (r) => num(r.tf.riseConcentrationPct) && r.tf.riseConcentrationPct >= 95 && r.tf.riseConcentrationPct < 98);
show('C5 mm_fast_block_pull 线 50 → 40', (r) => num(r.tf.tradedBlkChg10Pct) && r.tf.tradedBlkChg10Pct >= 40 && r.tf.tradedBlkChg10Pct < 50);
show('C6 mm_notorious_holder 线 10 → 7', (r) => num(r.tf.notoriousWalletCircPct) && r.tf.notoriousWalletCircPct >= 7 && r.tf.notoriousWalletCircPct < 10);

console.log('\n━━ D. 分组读数：「点位高」「拉得急」本身不是规则（两窗方向不一）━');
for (const [name, key, edges] of [
    ['较发行价（买点价）', 'currentVsLaunchPct', [120, 160, 220]],
    ['全史最大 5 秒涨幅', 'max5sRisePct', [39, 60, 90, 120]],
    ['峰后流动性比', 'postPeakLiqPct', [15, 20, 30, 40]],
    ['全史最大单块买额', 'maxBlockBuyBnb', [1, 1.3, 1.41, 2]],
]) {
    console.log(`\n■ ${name}`);
    const nameOf = (i) => (i === 0 ? `<${edges[0]}` : i === edges.length ? `≥${edges[edges.length - 1]}` : `[${edges[i - 1]},${edges[i]})`);
    for (let i = 0; i <= edges.length; i++) {
        const pred = (v) => v !== null && (i === 0 ? v < edges[0] : i === edges.length ? v >= edges[edges.length - 1] : v >= edges[i - 1] && v < edges[i]);
        const pick = (w) => P[w].filter((r) => pred(num(r.tf[key]) ? r.tf[key] : null));
        const mark = ['w1', 'w2', 'coll'].some((w) => pick(w).some((r) => r.a === LOOP)) ? ' ◀LOOP' : '';
        console.log(`  ${(nameOf(i) + mark).padEnd(14)}${['w1', 'w2', 'coll'].map((w) => cell(stat(pick(w))).padEnd(36)).join('')}`);
    }
}
const both = [...P.w1, ...P.w2];
const lit = both.filter((r) => (num(r.tf.riseLegStartVsFirstPct) && r.tf.riseLegStartVsFirstPct > 30) || (num(r.tf.riseLegTailJumpSharePct) && r.tf.riseLegTailJumpSharePct >= 50));
console.log(`\n两条字面规则（C1 ∨ C2）两窗至少命中一条的回合 ${lit.length}/${both.length}，其中盈利 ${lit.filter((r) => r.pnl > 0).length}，Σ ${lit.reduce((s, r) => s + r.pnl, 0).toFixed(4)}（做市币两窗净额 ${both.reduce((s, r) => s + r.pnl, 0).toFixed(4)}）`);
