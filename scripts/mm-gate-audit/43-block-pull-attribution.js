// BP5：做市币已成交回合——小额买单（<0.09）在这些票里占多少？近 3 块的涨幅是谁推的（大额买单块 / 只有小额买单的块 / 卖出块）？各自结局如何？
const { WINNAME, DATA, f4, f1, shape, med } = require('./blib.js');
for (const w of ['w1', 'w2', 'coll']) {
    const rows = DATA[w].filter((r) => r.type === 'market_maker_regular_pit');
    console.log(`\n== ${WINNAME[w]}（做市 ${rows.length} 回合）==`);
    // ① 自发行到买点：买入笔数里小额占比、买入额里小额占比、只有小额买单的块占比
    const cnt = [], amt = [], blkShare = [];
    for (const r of rows) { let c = 0, a = 0, n = 0, sb = 0, sblk = 0; for (const b of r.blocks) { const smallN = b[6] - b[9], smallAmt = b[4] - b[8]; c += smallN; a += smallAmt; n += b[6]; sb += b[4]; if (b[6] > 0 && b[8] === 0) sblk++; } if (n > 0) { cnt.push(c / n * 100); amt.push(sb > 0 ? a / sb * 100 : 0); blkShare.push(r.blocks.length ? sblk / r.blocks.length * 100 : 0); } }
    console.log(`   ① 自发行到买点：买单笔数里小额（<0.09）占比 中位 ${f1(med(cnt))}%（p75 ${f1(cnt.sort((x, y) => x - y)[Math.floor(cnt.length * 0.75)])}%）｜买入额里小额占比 中位 ${f1(med(amt))}%｜「只有小额买单的块」占有成交块 中位 ${f1(med(blkShare))}%`);
    // ② 近 3 个有成交的块：逐块涨幅按块的类型归因
    const st = (xs) => xs.length ? `${String(xs.length).padStart(3)} 回合 盈 ${String(xs.filter((r) => r.pnl > 0).length).padStart(2)} Σ ${f4(xs.reduce((s, r) => s + r.pnl, 0)).padStart(8)}｜死 ${String(xs.filter((r) => shape(r) === 'dead').length).padStart(2)} 大 ${String(xs.filter((r) => shape(r) === 'big').length).padStart(2)}` : '   0 回合';
    const grp = { '近3块没有急拉块': [], '最大急拉块=大额买单块': [], '最大急拉块=只有小额买单的块': [], '最大急拉块=买卖混合块': [] };
    const grp2 = { '小额块推的涨幅占近3块涨幅≥一半': [], '其余': [] };
    for (const r of rows) {
        const B = r.blocks; const n = B.length; if (n < 4) continue;
        const W = B.slice(-4); // 3 段相邻涨跌
        const segs = []; for (let i = 1; i < W.length; i++) { const a = W[i - 1][3], b = W[i][3]; if (!(a > 0 && b > 0)) continue; segs.push({ rise: (b / a - 1) * 100, big: W[i][8] > 0, buy: W[i][4] > 0, sell: W[i][5] > 0 }); }
        const mx = segs.reduce((x, y) => (!x || y.rise > x.rise ? y : x), null);
        if (!mx) continue;
        if (mx.rise < 17.7) grp['近3块没有急拉块'].push(r); else if (mx.big && !mx.sell) grp['最大急拉块=大额买单块'].push(r); else if (!mx.big && mx.buy) grp['最大急拉块=只有小额买单的块'].push(r); else grp['最大急拉块=买卖混合块'].push(r);
        const tot = segs.reduce((s, x) => s + x.rise, 0), smallOnly = segs.filter((x) => !x.big && x.buy).reduce((s, x) => s + x.rise, 0);
        (tot > 0 && smallOnly / tot >= 0.5 ? grp2['小额块推的涨幅占近3块涨幅≥一半'] : grp2['其余']).push(r);
    }
    for (const [k, xs] of Object.entries(grp)) console.log(`   ② ${k.padEnd(22)} ${st(xs)}`);
    for (const [k, xs] of Object.entries(grp2)) console.log(`   ③ ${k.padEnd(22)} ${st(xs)}`);
}
