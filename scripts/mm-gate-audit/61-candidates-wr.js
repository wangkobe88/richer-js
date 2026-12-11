// 61：新基线上逐个候选（静态切分）的胜率 / 收益率读数——命中组 vs 其余组，以及「拿掉命中组后」整体胜率 / 收益率的变化
//   候选谓词只读 fire 因子表（tf）与按区块原料（blib 的 blockPull）；全部是静态估计，落地须引擎对拍
//   用法：MM_AUDIT_DIR=<目录> node scripts/mm-gate-audit/61-candidates-wr.js [做市|持续上涨|未火|回补|全部]
const { WINNAME, DATA, ts, shape } = require('./lib.js');
const { blockPull, DATA: BDATA } = require('./blib.js');
const { stat, COST } = require('./60-winrate-roi.js');
const f1 = (x) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(1) : '-');
const F = { coll: 'coll', w1: 'w1', w2: 'w2' };
// 全部已成交回合 + 预算好的区块口径
const R = {};
// 审计行（信号 / 因子表 / 事后走势）与按区块原料（blocks / tailAll / b2w）按信号 id 合并；区块口径算一次挂在 m 上
const BLOCKS = Object.fromEntries(['coll', 'w1', 'w2'].map((w) => [w, new Map(BDATA[w].filter((b) => b.blocks && b.blocks.length).map((b) => [b.id, b]))]));
for (const w of ['coll', 'w1', 'w2']) R[w] = DATA[w].filter((r) => r.exec && Number.isFinite(r.pnl)).map((r) => { const b = BLOCKS[w].get(r.id); const merged = b ? { ...r, blocks: b.blocks, tailAll: b.tailAll, tail: b.tail, b2w: b.b2w } : r; return { r: merged, m: b ? blockPull(merged) : {} }; });
// 买点最新一笔 tick 是卖出：读引擎键 anchorTickIsBuy（fire 因子表）——首版读 tailAll 末笔是时刻截口径，含买点之后同秒的 tick，已作废（asis.js）
const sellFired = (x) => x.r.tf.anchorTickIsBuy === 0;
const wr = (x) => Number.isFinite(x) ? x.toFixed(1) + '%' : '-';
const roi = (x) => Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(1) + '%' : '-';
const MM = 'market_maker_regular_pit';
const STEADY = ['steady_trend_climb', 'smart_money_trend_climb', 'suspected_weak_zhuang'];
const REC = ['stall_recovery_reentry', 'downtrend_recovery_reentry'];
const CAND = {
  做市: [
    ['C 同块双钱包占比≥92%（已落地对拍）', (x) => x.r.tf.bundle2WalletBnbSharePct >= 92],
    ['B 整条上涨腿是 10 秒内一波拉完（riseConcentrationPct≥98）', (x) => x.r.tf.riseConcentrationPct >= 98],
    ['P 近 3 块有单块急拉≥17.7%', (x) => x.m.all_max3 >= 17.7],
    ['P′ 近 3 块有单块急拉≥15%', (x) => x.m.all_max3 >= 15],
    ['S 买点最新一笔 tick 是卖出（anchorTickIsBuy==0）', sellFired],
    ['A 捆绑簇钱包持仓占流通≥35%', (x) => x.r.tf.bundleClusterHoldCircPct >= 35],
    ['D 买点前 10 秒新钱包≤12', (x) => x.r.tf.actNewTraders <= 12],
    ['E 近 3 块累计涨幅≥31%', (x) => x.m.all_rise3 >= 31],
    ['B ∨ S', (x) => x.r.tf.riseConcentrationPct >= 98 || sellFired(x)],
    ['B ∨ S ∨ P', (x) => x.r.tf.riseConcentrationPct >= 98 || sellFired(x) || x.m.all_max3 >= 17.7],
    ['B ∨ S ∨ P ∨ A', (x) => x.r.tf.riseConcentrationPct >= 98 || sellFired(x) || x.m.all_max3 >= 17.7 || x.r.tf.bundleClusterHoldCircPct >= 35],
  ],
  持续上涨: [
    ['P 近 5 分钟捆绑口径单笔买入≥0.168B', (x) => x.r.tf.bundledAvgTradeBnb300 >= 0.168],
    ['Q 10 秒窗每 BNB 独立钱包≤6.74', (x) => x.r.tf.actTradersPerBnb <= 6.74],
    ['R 第一持有人持仓≥4.53% 总量', (x) => x.r.tf.top1HolderSupplyPct >= 4.53],
    ['P ∨ Q ∨ R', (x) => x.r.tf.bundledAvgTradeBnb300 >= 0.168 || x.r.tf.actTradersPerBnb <= 6.74 || x.r.tf.top1HolderSupplyPct >= 4.53],
    ['B′ 整条腿 10 秒内拉完（riseConcentrationPct≥98）', (x) => x.r.tf.riseConcentrationPct >= 98],
    ['S′ 买点最新一笔 tick 是卖出（anchorTickIsBuy==0）', sellFired],
    ['P″ 近 3 块有单块急拉≥17.7%', (x) => x.m.all_max3 >= 17.7],
  ],
  未火: [
    ['burst 波买额≥0.418B', (x) => x.r.tf.burstWaveBuyBnb >= 0.418],
    ['S′ 买点最新一笔 tick 是卖出（anchorTickIsBuy==0）', sellFired],
    ['P″ 近 3 块有单块急拉≥17.7%', (x) => x.m.all_max3 >= 17.7],
  ],
  回补: [
    ['G 回补买点处近 64 块块连续占比≥44%', (x) => x.m.byblk_nblk10 >= 0 && x.r.tf.blockGapLe1Pct64 >= 44],
    ['G′ 同上 ≥50%', (x) => x.r.tf.blockGapLe1Pct64 >= 50],
    ['急拉 近 3 块有单块急拉≥17.7%', (x) => x.m.all_max3 >= 17.7],
    ['腿内涨幅集中在单桶 riseConcentrationPct≥50', (x) => x.r.tf.riseConcentrationPct >= 50],
    ['买点前 60 秒成交额≥0.68B', (x) => x.r.tf.actTotalBnb60s >= 0.68],
    ['S′ 买点最新一笔 tick 是卖出（anchorTickIsBuy==0）', sellFired],
  ],
};
const SCOPE = { 做市: [MM], 持续上涨: STEADY, 未火: ['unfired_low_activity'], 回补: REC };
const which = process.argv[2] || '全部';
for (const [grp, cands] of Object.entries(CAND)) {
    if (which !== '全部' && which !== grp) continue;
    console.log(`\n━━━━ 候选组：${grp}（类型：${SCOPE[grp].map(ts).join(' + ')}）━━━━`);
    for (const [name, pred] of cands) {
        console.log(`■ ${name}`);
        for (const w of ['coll', 'w1', 'w2']) {
            const base = R[w].filter((x) => SCOPE[grp].includes(x.r.type));
            const all = R[w];
            const h = base.filter(pred), rest = base.filter((x) => !pred(x));
            const sh = stat(h.map((x) => x.r)), sr = stat(rest.map((x) => x.r));
            if (!h.length) { console.log(`   ${WINNAME[w].padEnd(5)} 命中 0`); continue; }
            const before = stat(all.map((x) => x.r)), after = stat(all.filter((x) => !SCOPE[grp].includes(x.r.type) || !pred(x)).map((x) => x.r)); // 「拿掉后」只拿掉本类型里的命中回合
            const dh = sh.n ? `命中 ${String(sh.n).padStart(3)} 回合｜胜率 ${wr(sh.wr).padStart(6)}｜收益率 ${roi(sh.roi).padStart(7)}` : '';
            const dr = sr.n ? `｜其余 ${String(sr.n).padStart(3)} 回合｜胜率 ${wr(sr.wr).padStart(6)}｜收益率 ${roi(sr.roi).padStart(7)}` : '';
            const ov = `｜整窗胜率 ${wr(before.wr)} → ${wr(after.wr)}｜整窗收益率 ${roi(before.roi)} → ${roi(after.roi)}`;
            console.log(`   ${WINNAME[w].padEnd(5)} ${dh}${dr}${w === 'coll' ? '' : ov}`);
        }
    }
}
