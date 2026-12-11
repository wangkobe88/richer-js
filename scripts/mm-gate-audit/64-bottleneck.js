// 64：新基线的瓶颈拆解（胜率 / 收益率口径）——三个口袋各自的读数与「拿掉后」整窗的变化、三口袋合并、卖出侧线索（死单 / 冲高回落）
//   全部是静态切分，落地须引擎对拍。用法：MM_AUDIT_DIR=<目录> node scripts/mm-gate-audit/64-bottleneck.js
const { WINNAME, DATA, ts } = require('./lib.js');
const { blockPull, DATA: BDATA, shape } = require('./blib.js');
const { stat } = require('./60-winrate-roi.js');
const MM = 'market_maker_regular_pit', STEADY = ['steady_trend_climb', 'smart_money_trend_climb', 'suspected_weak_zhuang'], REC = ['stall_recovery_reentry', 'downtrend_recovery_reentry'];
const BLOCKS = Object.fromEntries(['coll', 'w1', 'w2'].map((w) => [w, new Map(BDATA[w].filter((b) => b.blocks && b.blocks.length).map((b) => [b.id, b]))]));
const R = {};
for (const w of ['coll', 'w1', 'w2']) R[w] = DATA[w].filter((r) => r.exec && Number.isFinite(r.pnl)).map((r) => { const b = BLOCKS[w].get(r.id); const merged = b ? { ...r, blocks: b.blocks, tailAll: b.tailAll, tail: b.tail, b2w: b.b2w } : r; return { r: merged, m: b ? blockPull(merged) : {} }; }); // tailAll 挂在 x.r 上（sellFired 读它）
const wr = (x) => Number.isFinite(x) ? x.toFixed(1) + '%' : '-', roi = (x) => Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(1) + '%' : '-';
// 买点最新一笔 tick 是卖出：读引擎键 anchorTickIsBuy（fire 因子表）——首版读 tailAll 末笔是时刻截口径，含买点之后同秒的 tick，已作废（asis.js）
const sellFired = (x) => x.r.tf.anchorTickIsBuy === 0;
const POCKET = {
  '① 普通做市币 · 买点最新一笔是卖出或整条腿 10 秒内一波拉完（S ∨ B，引擎键）': [MM, (x) => sellFired(x) || x.r.tf.riseConcentrationPct >= 98],
  '② 持续上涨家族 · 大单 / 筹码集中（P ∨ Q ∨ R）': [STEADY, (x) => x.r.tf.bundledAvgTradeBnb300 >= 0.168 || x.r.tf.actTradersPerBnb <= 6.74 || x.r.tf.top1HolderSupplyPct >= 4.53],
  '③ 回补腿 · 买点处近 64 块块块有交易（G）': [REC, (x) => x.r.tf.blockGapLe1Pct64 >= 44],
};
for (const w of ['coll', 'w1', 'w2']) {
    const all = R[w]; const b = stat(all.map((x) => x.r));
    console.log(`\n========== ${WINNAME[w]}：${b.n} 回合｜胜率 ${wr(b.wr)}｜收益率 ${roi(b.roi)} ==========`);
    const taken = new Set();
    for (const [name, [types, pred]] of Object.entries(POCKET)) {
        const h = all.filter((x) => types.includes(x.r.type) && pred(x)); h.forEach((x) => taken.add(x));
        const s = stat(h.map((x) => x.r));
        const a = stat(all.filter((x) => !h.includes(x)).map((x) => x.r));
        console.log(`   ${name}\n      命中 ${String(s.n).padStart(3)} 回合（占全部回合 ${(s.n / b.n * 100).toFixed(0)}%）｜胜率 ${wr(s.wr).padStart(6)}｜收益率 ${roi(s.roi).padStart(7)}｜拿掉后整窗：${a.n} 回合｜胜率 ${wr(b.wr)} → ${wr(a.wr)}｜收益率 ${roi(b.roi)} → ${roi(a.roi)}`);
    }
    const a = stat(all.filter((x) => !taken.has(x)).map((x) => x.r));
    console.log(`   三口袋合并：共 ${taken.size} 回合（占 ${(taken.size / b.n * 100).toFixed(0)}%）｜拿掉后整窗：${a.n} 回合｜胜率 ${wr(b.wr)} → ${wr(a.wr)}｜收益率 ${roi(b.roi)} → ${roi(a.roi)}`);
    // 卖出侧线索
    const dead = all.filter((x) => x.r.oc && x.r.oc.entry && !x.r.oc.stale && shape(x.r) === 'dead');
    const rose = all.filter((x) => x.r.oc && x.r.oc.entry && !x.r.oc.stale && x.r.oc.max600 >= 50 && x.r.pnl <= 0);
    const sd = stat(dead.map((x) => x.r)), sr2 = stat(rose.map((x) => x.r));
    console.log(`   [卖出侧线索] 死单（买后 10 分钟最大涨幅 <20%）：${String(sd.n).padStart(3)} 回合｜胜率 ${wr(sd.wr)}｜收益率 ${roi(sd.roi)}｜均 ${(dead.reduce((s, x) => s + x.r.pnl, 0) / (dead.length || 1) * 100).toFixed(1)}%/回合`);
    console.log(`   [卖出侧线索] 冲高回落（买后 10 分钟内涨过 ≥50% 却亏）：${String(sr2.n).padStart(3)} 回合｜胜率 ${wr(sr2.wr)}｜收益率 ${roi(sr2.roi)}｜按类型：${Object.entries(rose.reduce((o, x) => { (o[ts(x.r.type)] = o[ts(x.r.type)] || []).push(x); return o; }, {})).map(([k, v]) => `${k} ${v.length}`).join(' ')}`);
    const by = {}; for (const x of dead) (by[ts(x.r.type)] = by[ts(x.r.type)] || []).push(x);
    console.log(`   死单按类型：${Object.entries(by).sort((p, q) => q[1].length - p[1].length).map(([k, v]) => `${k} ${v.length}（胜率 ${wr(stat(v.map((x) => x.r)).wr)}）`).join('｜')}`);
}
