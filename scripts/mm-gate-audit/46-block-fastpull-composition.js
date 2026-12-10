// BP7：做市币「近 3 块里有单块急拉 ≥17.7%」的 41 个回合——急拉块长什么样（几笔买单 / 多大 / 小额占比），以及买点相对急拉块的位置
const { WINNAME, DATA, f4, f1, med } = require('./blib.js');
const rows = []; for (const w of ['w1', 'w2']) for (const r of DATA[w].filter((x) => x.type === 'market_maker_regular_pit')) rows.push({ w, r });
const P = [];
for (const { w, r } of rows) {
    const B = r.blocks; const n = B.length; if (n < 4) continue;
    let best = null;
    for (let i = Math.max(1, n - 3); i < n; i++) { const a = B[i - 1][3], b = B[i][3]; if (a > 0 && b > 0) { const rise = (b / a - 1) * 100; if (rise >= 17.7 && (!best || rise > best.rise)) best = { i, rise, blk: B[i], prev: B[i - 1] }; } }
    if (best) P.push({ w, r, ...best });
}
console.log(`P 回合 ${P.length} 个（w1 ${P.filter((x) => x.w === 'w1').length} / w2 ${P.filter((x) => x.w === 'w2').length}）`);
const medN = (k) => f1(med(P.map((x) => k(x))));
console.log(`急拉块：涨幅中位 ${medN((x) => x.rise)}%｜买单笔数中位 ${medN((x) => x.blk[6])}（≥0.09 的 ${medN((x) => x.blk[9])} 笔）｜买入额中位 ${medN((x) => x.blk[4]).replace('+', '')} B｜最大单笔 ${medN((x) => x.blk[10])} B｜块内卖出额中位 ${medN((x) => x.blk[5])} B`);
const onlyBig = P.filter((x) => x.blk[6] === x.blk[9]).length, hasSmall = P.filter((x) => x.blk[6] > x.blk[9]).length, noBig = P.filter((x) => x.blk[9] === 0).length;
console.log(`急拉块的买单构成：全是 ≥0.09 的 ${onlyBig} 个｜大额 + 小额都有 ${hasSmall} 个｜★只有小额买单 ${noBig} 个`);
console.log(`剔除 <0.09 的买单后急拉块的买入额还剩：中位 ${medN((x) => x.blk[8])} B（占块内买入额 ${medN((x) => x.blk[4] > 0 ? x.blk[8] / x.blk[4] * 100 : NaN)}%）`);
console.log(`买点位置：急拉块就是截止块 ${P.filter((x) => x.i === x.r.blocks.length - 1).length} 个｜隔 1 个有成交的块 ${P.filter((x) => x.i === x.r.blocks.length - 2).length} 个｜隔 2 个 ${P.filter((x) => x.i === x.r.blocks.length - 3).length} 个｜急拉块到买点隔的区块号中位 ${medN((x) => x.r.cutBn - x.blk[0])}`);
console.log(`买点价较急拉块末价：中位 ${medN((x) => (x.r.entry / x.blk[3] - 1) * 100)}%（较急拉块前一块末价 ${medN((x) => (x.r.entry / x.prev[3] - 1) * 100)}%）`);
console.log('票例（急拉块逐笔）：');
for (const x of P.filter((y) => y.w === 'w2').sort((a, b) => a.r.pnl - b.pnl).slice(0, 4)) {
    console.log(`  ${x.r.sym} ${x.r.a}｜急拉 +${x.rise.toFixed(1)}%｜pnl ${f4(x.r.pnl)}｜10 分钟最高 ${f1(x.r.oc.max600)}%`);
    for (const t of x.r.tailAll) console.log(`      ${(t[0] / 1000).toFixed(1)}s ${t[1] ? '买' : '卖'} ${t[2].toFixed(3)} @ ${(t[3] * 1e9).toFixed(2)} 块 ${t[4] - x.r.cutBn}${t[1] && t[2] < 0.09 ? ' ←小额买单' : ''}${!t[1] ? ' ←卖出' : ''}`);
}
