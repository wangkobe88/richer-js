// 65：「柔性上涨腿」能不能替代 / 豁免 mm_pulse_leg（T313 续十八 续，2026-12-11 用户看完 15 张命中票后「有一点误伤……上涨腿因为是连续上涨，
//   其实只占前面整个上涨周期比较短的一部分，换成柔性上涨腿会不会更好？」）。全部静态切分（判据读 fire 因子表 + as-of 区块原料），只定方向。
//   三问：A 直接替换（拦「非柔性上涨腿」）行不行；B 在 mm_pulse_leg 命中里给「柔性」开口子（放行）行不行；C 用户点名的两张票长什么样。
//   柔性上涨腿 = T299 现成概念 flexibleRiseLegSec（块末价链上、自腿内峰回撤 < 容忍度 不断腿的最长后缀）；这里用 as-of 区块原料复算
//   （与引擎键对拍：140 回合差 >1.5 秒的 0），并把容忍度放宽到 10% ~ 40% 看「整个上涨周期」。
//   用法：MM_AUDIT_DIR=<目录> node scripts/mm-gate-audit/65-soft-leg-exemption.js
const { WINNAME, DATA } = require('./lib.js');
const { DATA: BDATA } = require('./blib.js');
const { stat } = require('./60-winrate-roi.js');
const MM = 'market_maker_regular_pit';
const BLOCKS = new Map();
for (const w of ['coll', 'w1', 'w2']) for (const b of BDATA[w]) if (b.blocks && b.blocks.length >= 2) BLOCKS.set(b.id, b);

/** 与 FA `_blockRiseLegFactors` 的 flexibleRiseLegSec 同款：最长后缀，后缀内每点相对运行峰的回撤 < tol% */
function flexStartIdx(chain, tol) {
    for (let start = 0; start < chain.length; start++) {
        let peak = -Infinity, ok = true;
        for (let i = start; i < chain.length; i++) {
            if (chain[i].price > peak) peak = chain[i].price;
            if (peak > 0 && (1 - chain[i].price / peak) * 100 >= tol) { ok = false; break; }
        }
        if (ok) return start;
    }
    return 0;
}
/** 腿上的 10 秒桶聚焦度（与 FA riseConcentrationPct 同款切法：桶自腿起点块时刻起算、首桶基价=该时刻及之前的最后一笔） */
function conc10(chain, s) {
    const base0 = chain[s].price, lastTs = chain[chain.length - 1].ts, last = chain[chain.length - 1].price;
    const ampl = (last / base0 - 1) * 100;
    if (!(ampl > 0)) return null;
    let maxRise = null;
    for (let k = 0; ; k++) {
        const lo = chain[s].ts + k * 10000, hi = lo + 10000;
        if (lastTs <= lo) break;
        let base = base0, end = null;
        for (const p of chain.slice(s)) { if (p.ts <= lo) base = p.price; if (p.ts <= hi) end = p.price; }
        if (end === null) break;
        if (base > 0) { const r = (end / base - 1) * 100; if (maxRise === null || r > maxRise) maxRise = r; }
        if (hi >= lastTs) break;
    }
    return maxRise === null ? null : maxRise / ampl * 100;
}
const R = {};
for (const w of ['coll', 'w1', 'w2']) {
    R[w] = [];
    for (const r of DATA[w]) {
        if (!(r.exec && Number.isFinite(r.pnl) && r.type === MM)) continue;
        const b = BLOCKS.get(r.id);
        if (!b) continue;
        const chain = b.blocks.filter((x) => x[3] > 0).map((x) => ({ ts: x[1], price: x[3] }));
        if (chain.length < 2) continue;
        const now = b.cutMs, tf = r.tf, rises = [];
        for (let i = 1; i < chain.length; i++) rises.push((chain[i].price / chain[i - 1].price - 1) * 100);
        const curVsFirst = (chain[chain.length - 1].price / chain[0].price - 1) * 100, ageSec = (now - chain[0].ts) / 1000;
        const f = { B: tf.riseConcentrationPct >= 98, faFlex: tf.flexibleRiseLegSec, zigSec: tf.riseLegSec, zigAmpl: tf.riseLegAmplPct, startVsFirst: tf.riseLegStartVsFirstPct, blkConc: tf.tradedBlkConcPct, chg10: tf.tradedBlkChg10Pct };
        for (const tol of [5, 10, 12, 15, 18, 20, 25, 30]) {
            const s = flexStartIdx(chain, tol), sec = (now - chain[s].ts) / 1000, ampl = (chain[chain.length - 1].price / chain[s].price - 1) * 100;
            f[`t${tol}_sec`] = sec; f[`t${tol}_ampl`] = ampl; f[`t${tol}_speed`] = sec > 0 ? ampl / sec : null; f[`t${tol}_nBlk`] = chain.length - s;
            f[`t${tol}_conc`] = conc10(chain, s);
        }
        Object.assign(f, { perBlk: curVsFirst / chain.length, maxBlk: Math.max(...rises), perSec: ageSec > 0 ? curVsFirst / ageSec : null, curVsFirst, ageSec });
        R[w].push({ r, f });
    }
}
const wr = (x) => Number.isFinite(x) ? x.toFixed(1) + '%' : '-', roi = (x) => Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(1) + '%' : '-';
const cell = (s) => `${String(s.n).padStart(3)} 回合 ${wr(s.wr).padStart(6)} ${roi(s.roi).padStart(7)} Σ${s.pnl.toFixed(4).padStart(8)}`;
const hit = (x, key, t, low) => { const v = x.f[key]; return typeof v === 'number' && Number.isFinite(v) && (low ? v <= t : v >= t); };

console.log(`做市币已成交回合（有 as-of 区块原料）：${['coll', 'w1', 'w2'].map((w) => `${WINNAME[w]} ${R[w].length}`).join('｜')}`);
{ let chk = 0, bad = 0; for (const w of ['w1', 'w2']) for (const x of R[w]) if (typeof x.f.faFlex === 'number') { chk++; if (Math.abs(x.f.faFlex - x.f.t5_sec) > 1.5) bad++; }
  console.log(`柔性腿（5% 容忍）as-of 复算 vs 引擎 flexibleRiseLegSec：${chk} 回合里差 >1.5 秒的 ${bad}`); }
{ const short = (w) => R[w].filter((x) => typeof x.f.zigSec === 'number' && x.f.zigSec < 10).length;
  console.log(`zigzag 上涨腿不足 10 秒的回合：w1 ${short('w1')}/${R.w1.length}｜w2 ${short('w2')}/${R.w2.length}（做市币的腿几乎都短于一个桶——聚焦度在这批票上不是「拉了多久」的量）`); }

console.log('\n参照：mm_pulse_leg（聚焦度 ≥98）');
for (const w of ['coll', 'w1', 'w2']) { const h = R[w].filter((x) => x.f.B), a = R[w].filter((x) => !x.f.B); console.log(`   ${WINNAME[w].padEnd(4)} 拦 ${cell(stat(h.map((x) => x.r)))}｜留 ${cell(stat(a.map((x) => x.r)))}`); }

console.log('\nA. 直接替换：拦「非柔性上涨腿」的各种口径（全部做市币回合；合格 = 两窗被拦组收益率都 <0 且留下的胜率 / 收益率都不比 mm_pulse_leg 差）');
const scanAll = (title, key, ths, low) => {
    console.log(`  ━ ${title}`);
    for (const t of ths) {
        const parts = ['coll', 'w1', 'w2'].map((w) => { const h = R[w].filter((x) => hit(x, key, t, low)), a = R[w].filter((x) => !hit(x, key, t, low)); const sa = stat(a.map((x) => x.r)); return `${w} 拦 ${cell(stat(h.map((x) => x.r)))}｜留 ${wr(sa.wr)} ${roi(sa.roi)}`; });
        console.log(`    ${low ? '≤' : '≥'} ${String(t).padStart(6)}｜${parts.join('｜')}`);
    }
};
scanAll('柔性腿（5% 容忍）一个 10 秒桶：聚焦度', 't5_conc', [80, 90, 98], false);
scanAll('柔性腿（5% 容忍）时长太短', 't5_sec', [1, 2, 3, 5], true);
scanAll('柔性腿（5% 容忍）涨速 %/s', 't5_speed', [5, 8, 10], false);
scanAll('容忍 15% 的上涨周期：一个 10 秒桶', 't15_conc', [80, 95, 98], false);
scanAll('自首笔平均每个有交易块的涨幅 %（台阶陡不陡）', 'perBlk', [4, 6, 8, 10], false);
scanAll('自首笔平均涨速 %/s', 'perSec', [4, 6, 8, 10], false);
scanAll('自首笔全程最大单块涨幅 %', 'maxBlk', [18, 20, 25], false);
scanAll('腿内最大单块涨幅占全腿 %（一跳型腿）', 'blkConc', [50, 60, 80], false);

console.log('\nB. 不替换，在 mm_pulse_leg 命中里放行「柔性上涨腿」：放行组（柔，放出来）的读数——两窗都得不比做市币基线差才算成立');
const BASE = { w1: stat(R.w1.map((x) => x.r)).wr, w2: stat(R.w2.map((x) => x.r)).wr };
const bh = (w) => R[w].filter((x) => x.f.B);
console.log(`  做市币基线胜率：w1 ${wr(BASE.w1)} / w2 ${wr(BASE.w2)}`);
const scanIn = (title, key, ths, low) => {
    console.log(`  ━ ${title}`);
    for (const t of ths) {
        const o = ['coll', 'w1', 'w2'].map((w) => { const s = stat(bh(w).filter((x) => hit(x, key, t, low)).map((x) => x.r)); return `${w} ${s.n} 回合 ${wr(s.wr).padStart(6)} ${roi(s.roi).padStart(7)}`; });
        const ok = ['w1', 'w2'].every((w) => { const s = stat(bh(w).filter((x) => hit(x, key, t, low)).map((x) => x.r)); return s.n >= 3 && s.roi > 0 && s.wr >= BASE[w]; });
        console.log(`    ${low ? '≤' : '≥'} ${String(t).padStart(6)}｜${o.join('｜')}${ok ? '  ✓' : ''}`);
    }
};
scanIn('现行柔性腿（5% 容忍）时长 ≥', 't5_sec', [2, 3, 4, 6, 8], false);
scanIn('现行柔性腿（5% 容忍）聚焦度 <（不是一个桶）', 't5_conc', [50, 80, 90], true);
scanIn('现行柔性腿（5% 容忍）涨速 ≤（涨得慢）', 't5_speed', [3, 4, 5, 6], true);
scanIn('腿内最大单块占全腿 <（台阶型）', 'blkConc', [40, 50, 60], true);
scanIn('腿起点已较首价 ≥（延续腿）', 'startVsFirst', [10, 20, 30, 40, 50], false);
scanIn('zigzag 腿龄 ≥', 'zigSec', [3, 5, 7], false);
for (const tol of [10, 12, 15, 18, 20, 25, 30]) scanIn(`容忍 ${tol}% 回撤的上涨周期时长 ≥`, `t${tol}_sec`, [10, 12, 14, 16], false);

console.log('\nC. 用户点名的两张票（及其形状相近的亏损票 insane）');
for (const [a, name] of [['0xc6a391c7ee9fef1974e2bb7c8ec1a23bc9b67777', 'B'], ['0xe3cc90b00efeb05395fb1919e0b72d847a917777', 'QForce'], ['0x1269106eed046df9cde50d4264e7f65b45557777', 'insane']]) {
    const x = R.w1.find((y) => y.r.a === a);
    if (!x) continue;
    const f = x.f;
    console.log(`  ${name} ${a}｜回合盈亏 ${x.r.pnl >= 0 ? '+' : ''}${x.r.pnl.toFixed(4)} B｜票龄 ${f.ageSec.toFixed(1)}s｜自首笔 +${f.curVsFirst.toFixed(1)}%｜zigzag 腿 ${f.zigSec}s +${f.zigAmpl}%（腿内最大单块占 ${f.blkConc}%）｜柔性腿 5%：${f.t5_sec}s ${f.t5_nBlk} 块 +${f.t5_ampl.toFixed(1)}% 聚焦度 ${f.t5_conc === null ? '-' : f.t5_conc.toFixed(0)}｜容忍 10%：${f.t10_sec}s +${f.t10_ampl.toFixed(1)}% ${f.t10_speed.toFixed(2)}%/s｜容忍 20%：${f.t20_sec}s +${f.t20_ampl.toFixed(1)}%`);
}
console.log('\n结论口径：A / B 里带 ✓ 的才有资格进引擎对拍；本批数据里 B 段只有个别格子成立、相邻格子正负翻转 = 不稳，A 段无一成立。');
