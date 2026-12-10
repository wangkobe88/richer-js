// BP1：普通做市币已成交回合——区块维度各口径在 死单 / 小涨 / 大涨 三档里的中位数（逐窗）
const { WINNAME, DATA, f4, f1, med, shape, SHAPE_NAME, blockPull } = require('./blib.js');
const KEYS = ['all_rise1', 'all_rise2', 'all_rise3', 'all_rise4', 'all_rise8', 'all_rise16', 'all_mean8', 'all_max4', 'all_max8', 'byblk_rise5', 'byblk_rise10', 'byblk_rise20', 'byblk_nblk10', 'last_buy', 'last_nBuy', 'last_bigBuy', 'last_maxBuy', 'all_buy8', 'big_buy8', 'small_share8', 'k_rise1', 'k_rise2', 'k_rise4', 'k_rise8', 'k_mean8', 'k_max8', 'k_lag', 'nKeptBlk', 'nBigBlk', 'sinceBig_rise', 'sinceBig_blk', 'sinceBig_traded', 'sinceBig_buy', 'bigK2_rise', 'bigK3_rise', 'tail_lastBuy', 'tail_lastAmt', 'tail_buy3', 'tail_bigN3'];
for (const w of ['w1', 'w2', 'coll']) {
    const rows = DATA[w].filter((r) => r.type === 'market_maker_regular_pit').map((r) => ({ r, m: blockPull(r) })).filter((x) => x.m);
    console.log(`\n== ${WINNAME[w]}（做市 ${rows.length} 回合）==\n${'口径'.padEnd(16)}${['dead', 'mid', 'big'].map((s) => SHAPE_NAME[s] + `(${rows.filter((x) => shape(x.r) === s).length})`).map((x) => x.padEnd(12)).join('')}`);
    for (const k of KEYS) {
        const cell = (s) => { const v = rows.filter((x) => shape(x.r) === s && Number.isFinite(x.m[k])).map((x) => x.m[k]); return v.length ? (Math.abs(med(v)) >= 100 ? med(v).toFixed(0) : med(v).toFixed(2)).padStart(10) + '  ' : '         -  '; };
        console.log(`${k.padEnd(16)}${cell('dead')}${cell('mid')}${cell('big')}`);
    }
}
