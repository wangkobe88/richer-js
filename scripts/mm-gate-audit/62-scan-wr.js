// 62：新基线上的单因子扫描（胜率 / 收益率口径）——某类型的已成交回合里，找「两窗都是负收益率且胜率明显偏低」的因子单侧区间
//   因子来源 = fire 因子表（tf）∪ 按区块口径（blib 的 blockPull）。只定方向：234 个键 × 两侧 × 19 档，必有偶然命中，落地须引擎对拍
//   用法：MM_AUDIT_DIR=<目录> node scripts/mm-gate-audit/62-scan-wr.js <类型id,…> [每组最少回合=6] [胜率至少低几个点=8] [输出条数=20]
const { WINNAME, DATA, ts } = require('./lib.js');
const { blockPull, DATA: BDATA } = require('./blib.js');
const { stat, COST } = require('./60-winrate-roi.js');
const TYPES = process.argv[2].split(',');
const MINN = Number(process.argv[3] || 6), MINDROP = Number(process.argv[4] || 8), TOPN = Number(process.argv[5] || 20);
const BLOCKS = Object.fromEntries(['coll', 'w1', 'w2'].map((w) => [w, new Map(BDATA[w].filter((b) => b.blocks && b.blocks.length).map((b) => [b.id, b]))]));
const R = {};
for (const w of ['w1', 'w2', 'coll']) R[w] = DATA[w].filter((r) => TYPES.includes(r.type) && r.exec && Number.isFinite(r.pnl)).map((r) => { const b = BLOCKS[w].get(r.id); const m = b ? blockPull({ ...r, blocks: b.blocks, tailAll: b.tailAll, tail: b.tail, b2w: b.b2w }) : {}; const tf = r.tf || {}; return { r, tf, m, f: { ...tf, ...m } }; });
const base = { w1: stat(R.w1.map((x) => x.r)), w2: stat(R.w2.map((x) => x.r)) };
console.log(`类型 ${TYPES.map(ts).join('+')}｜基线：窗口一 ${base.w1.n} 回合 胜率 ${base.w1.wr.toFixed(1)}% 收益率 ${base.w1.roi >= 0 ? '+' : ''}${base.w1.roi.toFixed(1)}%｜窗口二 ${base.w2.n} 回合 胜率 ${base.w2.wr.toFixed(1)}% 收益率 ${base.w2.roi >= 0 ? '+' : ''}${base.w2.roi.toFixed(1)}%`);
const out = [];
const keys = [...new Set([...R.w1, ...R.w2].flatMap((x) => Object.keys(x.f)))]
  .filter((k) => !/^(currentPrice|price|fdv|marketCap|launch|firstPrice|collectionPrice|entry|nBlocks|ageBlk|openBlock|k_cur|k_lag|buyAll|bigAll|totalSupply|nKeptBlk|nBigBlk|closedBlocks|n2Raw|n2Big|openWallets|openBigWallets|tailN|nBlocks)$/.test(k))
  .filter((k) => !/Bnb$|Bnb\d|Price|Supply|Tokens|Circ|holders$|Count\d*$|Ms$|Sec$|At$|Id$|Ratio$|Usd|supply|amount|Amount|Bnb(Since|Win)/.test(k));
for (const k of keys) {
    const vals = [...R.w1, ...R.w2].map((x) => x.f[k]).filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
    if (vals.length < 0.7 * (R.w1.length + R.w2.length) || new Set(vals).size < 6) continue;
    const ths = new Set(); for (let p = 0.05; p <= 0.951; p += 0.05) ths.add(vals[Math.min(vals.length - 1, Math.floor(p * vals.length))]);
    for (const side of ['low', 'high']) for (const t of ths) {
        const inSub = (x) => { const v = x.f[k]; return typeof v === 'number' && Number.isFinite(v) && (side === 'low' ? v <= t : v >= t); };
        const h1 = R.w1.filter(inSub), h2 = R.w2.filter(inSub);
        if (h1.length < MINN || h2.length < MINN) continue;
        const s1 = stat(h1.map((x) => x.r)), s2 = stat(h2.map((x) => x.r));
        if (!(s1.roi < 0 && s2.roi < 0)) continue;
        if (!(s1.wr <= base.w1.wr - MINDROP && s2.wr <= base.w2.wr - MINDROP)) continue;
        const a1 = stat(R.w1.filter((x) => !inSub(x)).map((x) => x.r)), a2 = stat(R.w2.filter((x) => !inSub(x)).map((x) => x.r));
        out.push({ k, side, t, s1, s2, a1, a2, gain: (a1.roi - base.w1.roi) + (a2.roi - base.w2.roi) });
    }
}
out.sort((x, y) => y.gain - x.gain);
const wr = (x) => x.toFixed(1) + '%', roi = (x) => (x >= 0 ? '+' : '') + x.toFixed(1) + '%';
console.log(`候选 ${out.length} 条（两窗都：命中组收益率 <0 且胜率比基线低 ≥${MINDROP} 个点、每组 ≥${MINN} 回合），按「拿掉后两窗收益率提升之和」降序：`);
const seen = new Set();
for (const o of out) {
    if (seen.has(o.k + o.side)) continue; seen.add(o.k + o.side);
    console.log(`${o.k.padEnd(28)} ${o.side === 'low' ? '≤' : '≥'} ${String(o.t).slice(0, 9).padStart(10)}｜w1 ${String(o.s1.n).padStart(3)} 回合 ${wr(o.s1.wr).padStart(6)} ${roi(o.s1.roi).padStart(7)} → 其余 ${wr(o.a1.wr)} ${roi(o.a1.roi)}｜w2 ${String(o.s2.n).padStart(3)} 回合 ${wr(o.s2.wr).padStart(6)} ${roi(o.s2.roi).padStart(7)} → 其余 ${wr(o.a2.wr)} ${roi(o.a2.roi)}`);
    if (seen.size >= TOPN) break;
}
