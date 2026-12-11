// 63：普通做市币——区块角度的「拉盘速度」现成键（tradedBlkChg5/10/20Pct=最近 N 个有交易块的区间涨幅，T249 族）与相关键的胜率 / 收益率读数
//   新基线（已加候选 C 臂）。全部是静态切分，落地须引擎对拍。
//   用法：MM_AUDIT_DIR=<目录> node scripts/mm-gate-audit/63-mm-block-speed.js
const { WINNAME, DATA } = require('./lib.js');
const { blockPull, DATA: BDATA } = require('./blib.js');
const { stat } = require('./60-winrate-roi.js');
const T = 'market_maker_regular_pit';
const BLOCKS = Object.fromEntries(['coll', 'w1', 'w2'].map((w) => [w, new Map(BDATA[w].filter((b) => b.blocks && b.blocks.length).map((b) => [b.id, b]))]));
const R = {};
for (const w of ['coll', 'w1', 'w2']) R[w] = DATA[w].filter((r) => r.type === T && r.exec && Number.isFinite(r.pnl)).map((r) => { const b = BLOCKS[w].get(r.id); const merged = b ? { ...r, blocks: b.blocks, tailAll: b.tailAll, tail: b.tail, b2w: b.b2w } : r; return { r: merged, m: b ? blockPull(merged) : {} }; }); // tailAll 必须挂在 x.r 上（sellFired 读它）——首版没挂，S 恒 0 命中
const ALL = {}; for (const w of ['w1', 'w2']) ALL[w] = DATA[w].filter((r) => r.exec && Number.isFinite(r.pnl));
const wr = (x) => Number.isFinite(x) ? x.toFixed(1) + '%' : '-', roi = (x) => Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(1) + '%' : '-';
// 买点最新一笔 tick 是卖出：读引擎键 anchorTickIsBuy（fire 因子表）——首版读 tailAll 末笔是时刻截口径，含买点之后同秒的 tick，已作废（asis.js）
const sellFired = (x) => x.r.tf.anchorTickIsBuy === 0;
function show(name, pred) {
    console.log(`■ ${name}`);
    for (const w of ['coll', 'w1', 'w2']) {
        const h = R[w].filter(pred), rest = R[w].filter((x) => !pred(x));
        if (!h.length) { console.log(`   ${WINNAME[w].padEnd(5)} 命中 0`); continue; }
        const sh = stat(h.map((x) => x.r)), sr = stat(rest.map((x) => x.r));
        let ov = '';
        if (w !== 'coll') { const b = stat(ALL[w]), a = stat(ALL[w].filter((r) => { if (r.type !== T) return true; const y = R[w].find((z) => z.r.id === r.id); return !(y && pred(y)); })); ov = `｜整窗胜率 ${wr(b.wr)} → ${wr(a.wr)}｜整窗收益率 ${roi(b.roi)} → ${roi(a.roi)}`; }
        console.log(`   ${WINNAME[w].padEnd(5)} 命中 ${String(sh.n).padStart(3)} 回合｜胜率 ${wr(sh.wr).padStart(6)}｜收益率 ${roi(sh.roi).padStart(7)}｜其余 ${String(sr.n).padStart(3)} 回合｜胜率 ${wr(sr.wr).padStart(6)}｜收益率 ${roi(sr.roi).padStart(7)}${ov}`);
    }
}
console.log('━ 块窗涨幅（最近 N 个有交易块的区间涨幅）━');
for (const k of ['tradedBlkChg5Pct', 'tradedBlkChg10Pct', 'tradedBlkChg20Pct']) for (const x of [20, 30, 40, 47, 60, 80]) show(`${k} ≥ ${x}`, (y) => y.r.tf[k] != null && y.r.tf[k] >= x);
console.log('\n━ 买点所在块：最新一笔是卖出 / 块涨幅 / 块内卖出额 ━');
show('S：最新一笔 tick 是卖出', sellFired);
show('买点所在块末价较上一块末价涨幅 ≤ 0.65%（块内走平或跌）', (y) => y.m.all_rise1 != null && y.m.all_rise1 <= 0.65);
show('买点所在块内有卖出 ≥0.015B', (y) => y.m.last_sell != null && y.m.last_sell >= 0.015);
show('S ∨ 所在块走平或跌', (y) => sellFired(y) || (y.m.all_rise1 != null && y.m.all_rise1 <= 0.65));
show('B：整条腿 10 秒内一波拉完（riseConcentrationPct≥98）', (y) => y.r.tf.riseConcentrationPct >= 98);
console.log('\n━ 组合 ━');
show('S ∨ B', (y) => sellFired(y) || y.r.tf.riseConcentrationPct >= 98);
show('S ∨ B ∨ tradedBlkChg10Pct≥47', (y) => sellFired(y) || y.r.tf.riseConcentrationPct >= 98 || (y.r.tf.tradedBlkChg10Pct != null && y.r.tf.tradedBlkChg10Pct >= 47));
show('S ∨ tradedBlkChg10Pct≥47', (y) => sellFired(y) || (y.r.tf.tradedBlkChg10Pct != null && y.r.tf.tradedBlkChg10Pct >= 47));
show('S ∨ 所在块走平或跌 ∨ tradedBlkChg10Pct≥47', (y) => sellFired(y) || (y.m.all_rise1 != null && y.m.all_rise1 <= 0.65) || (y.r.tf.tradedBlkChg10Pct != null && y.r.tf.tradedBlkChg10Pct >= 47));
show('S ∨ 所在块走平或跌 ∨ tradedBlkChg10Pct≥47 ∨ B', (y) => sellFired(y) || (y.m.all_rise1 != null && y.m.all_rise1 <= 0.65) || (y.r.tf.tradedBlkChg10Pct != null && y.r.tf.tradedBlkChg10Pct >= 47) || y.r.tf.riseConcentrationPct >= 98);
