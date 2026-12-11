// 64：新基线的瓶颈拆解（胜率 / 收益率口径）——三个口袋各自的读数与「拿掉后」整窗的变化、三口袋合并、已否证的静态口径、卖出侧线索（死单 / 冲高回落）
//   全部是静态切分（判据读 fire 因子表=买点时刻的精确值；触发即消耗、被拒后没有补买，所以「拿掉」≈ 引擎结果），落地仍须引擎对拍。
//   事后走势（死单 / 冲高回落）只用买点定位过的行（asis=verified；买点=fire tick，见 asis.js）。
//   用法：MM_AUDIT_DIR=<目录> node scripts/mm-gate-audit/64-bottleneck.js
const { WINNAME, DATA, ts } = require('./lib.js');
const { shape } = require('./blib.js');
const { stat } = require('./60-winrate-roi.js');
const MM = 'market_maker_regular_pit', STEADY = ['steady_trend_climb', 'smart_money_trend_climb', 'suspected_weak_zhuang'], REC = ['stall_recovery_reentry', 'downtrend_recovery_reentry'];
const R = {};
for (const w of ['coll', 'w1', 'w2']) R[w] = DATA[w].filter((r) => r.exec && Number.isFinite(r.pnl));
const wr = (x) => Number.isFinite(x) ? x.toFixed(1) + '%' : '-', roi = (x) => Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(1) + '%' : '-';
const num = (r, k) => { const v = r.tf && r.tf[k]; return typeof v === 'number' && Number.isFinite(v) ? v : null; };
// ── 三个口袋（全部读 fire 因子表）──
// ① 普通做市币（T313 续十八 两条点位形态臂，FP77 对拍）：F=区块角度拉盘过快（近 10 个有交易块的区间涨幅 >=50%）∨ B=整条上涨腿一个 10 秒桶拉完（涨幅聚焦度 >=98）
const F = (r) => num(r, 'tradedBlkChg10Pct') !== null && r.tf.tradedBlkChg10Pct >= 50;
const B = (r) => num(r, 'riseConcentrationPct') !== null && r.tf.riseConcentrationPct >= 98;
const S = (r) => r.tf.anchorTickIsBuy === 0; // 已否证：买点最新一笔 tick 是卖出——w2 反而是正收益（见文件尾）
// ② 持续上涨家族：大单（近 300 秒捆绑簇平均单笔买入额 >=0.168B）∨ 参与密度低（每 B 成交额的参与钱包 <=6.74）∨ 筹码集中（第一持仓钱包占总供应 >=4.53%）
const P2 = (r) => (num(r, 'bundledAvgTradeBnb300') !== null && r.tf.bundledAvgTradeBnb300 >= 0.168) || (num(r, 'actTradersPerBnb') !== null && r.tf.actTradersPerBnb <= 6.74) || (num(r, 'top1HolderSupplyPct') !== null && r.tf.top1HolderSupplyPct >= 4.53);
// ③ 回补腿：回补买点处「最近 65 笔成交里相邻两笔块号差 <=1」的占比 >=44%（G）
//    ⚠续二十二勘误：不是「块块有交易」——七条做市门臂落地后，回补买点上这个键最高只有 73%（真·每块都有成交是 85~100）；
//    G 现在选出的是「回补时成交还比较密」的那一半。详查 scripts/mm-gate-audit/70-recovery-blockgap.js
const G3 = (r) => num(r, 'blockGapLe1Pct64') !== null && r.tf.blockGapLe1Pct64 >= 44;
const POCKET = {
    '① 普通做市币 · 区块角度拉盘过快（近 10 个有交易块涨 ≥50%）或整条腿一个 10 秒桶拉完（F ∨ B）': [['F ∨ B', (r) => F(r) || B(r)], ['只 F', F], ['只 B', B], ['F ∧ B', (r) => F(r) && B(r)]],
    '② 持续上涨家族 · 大单 / 参与密度低 / 筹码集中（P ∨ Q ∨ R）': [['P ∨ Q ∨ R', P2]],
    '③ 回补腿 · 回补买点前成交还比较密（近 64 个相邻成交的块间隔 ≤1 占比 ≥44%；G）': [['G', G3]],
};
const TYPES = { '①': [MM], '②': STEADY, '③': REC };
const pocketPred = (all, k) => { const name = Object.keys(POCKET)[k]; return (x) => TYPES[name[0]].includes(x.type) && POCKET[name][0][1](x); };
for (const w of ['coll', 'w1', 'w2']) {
    const all = R[w]; const b = stat(all);
    console.log(`\n========== ${WINNAME[w]}：${b.n} 回合｜胜率 ${wr(b.wr)}｜收益率 ${roi(b.roi)}｜Σ ${b.pnl.toFixed(4)} B ==========`);
    const by = {}; for (const r of all) (by[r.type] = by[r.type] || []).push(r);
    console.log(`   分类型：${Object.entries(by).sort((p, q) => stat(q[1]).pnl - stat(p[1]).pnl).map(([t, rs]) => { const s = stat(rs); return `${ts(t)} ${s.n} 回合 ${wr(s.wr)} ${roi(s.roi)}`; }).join('｜')}`);
    const taken = new Set();
    for (const [name, variants] of Object.entries(POCKET)) {
        const types = TYPES[name[0]];
        const main = all.filter((x) => types.includes(x.type) && variants[0][1](x));
        main.forEach((x) => taken.add(x));
        const s = stat(main), a = stat(all.filter((x) => !main.includes(x)));
        console.log(`   ${name}\n      命中 ${String(s.n).padStart(3)} 回合（占全部回合 ${(s.n / b.n * 100).toFixed(0)}%）｜胜率 ${wr(s.wr).padStart(6)}｜收益率 ${roi(s.roi).padStart(7)}｜Σ ${s.pnl.toFixed(4).padStart(8)}｜拿掉后整窗：${a.n} 回合｜胜率 ${wr(b.wr)} → ${wr(a.wr)}｜收益率 ${roi(b.roi)} → ${roi(a.roi)}｜Σ ${b.pnl.toFixed(4)} → ${a.pnl.toFixed(4)}`);
        for (const [vn, vp] of variants.slice(1)) {
            const h = all.filter((x) => types.includes(x.type) && vp(x));
            if (!h.length) { console.log(`      ${vn.padEnd(6)}  0 回合`); continue; }
            const v = stat(h), va = stat(all.filter((x) => !h.includes(x)));
            console.log(`      ${vn.padEnd(6)} ${String(v.n).padStart(3)} 回合｜胜率 ${wr(v.wr).padStart(6)}｜收益率 ${roi(v.roi).padStart(7)}｜Σ ${v.pnl.toFixed(4).padStart(8)}｜拿掉后整窗 ${va.n} 回合 ${wr(va.wr)} ${roi(va.roi)}`);
        }
    }
    const a = stat(all.filter((x) => !taken.has(x)));
    console.log(`   三口袋合并：共 ${taken.size} 回合（占 ${(taken.size / b.n * 100).toFixed(0)}%）｜拿掉后整窗：${a.n} 回合｜胜率 ${wr(b.wr)} → ${wr(a.wr)}｜收益率 ${roi(b.roi)} → ${roi(a.roi)}｜Σ ${b.pnl.toFixed(4)} → ${a.pnl.toFixed(4)}`);
    // 卖出侧线索（只用买点定位过的行）
    const ok = all.filter((x) => x.asis === 'verified' && x.oc && x.oc.entry && !x.oc.stale);
    const dead = ok.filter((x) => shape(x) === 'dead');
    const rose = ok.filter((x) => x.oc.max600 >= 50 && x.pnl <= 0);
    const sd = stat(dead), sr2 = stat(rose);
    console.log(`   [卖出侧线索] 死单（买后 10 分钟最大涨幅 <20%）：${String(sd.n).padStart(3)} 回合｜胜率 ${wr(sd.wr)}｜收益率 ${roi(sd.roi)}｜均 ${(dead.reduce((s, x) => s + x.pnl, 0) / (dead.length || 1) * 100).toFixed(1)}%/回合`);
    console.log(`   [卖出侧线索] 冲高回落（买后 10 分钟内涨过 ≥50% 却亏）：${String(sr2.n).padStart(3)} 回合｜收益率 ${roi(sr2.roi)}｜Σ ${sr2.pnl.toFixed(4)}｜按类型：${Object.entries(rose.reduce((o, x) => { (o[ts(x.type)] = o[ts(x.type)] || []).push(x); return o; }, {})).map(([k, v]) => `${k} ${v.length}`).join(' ')}`);
    const byD = {}; for (const x of dead) (byD[ts(x.type)] = byD[ts(x.type)] || []).push(x);
    console.log(`   死单按类型：${Object.entries(byD).sort((p, q) => q[1].length - p[1].length).map(([k, v]) => `${k} ${v.length}（胜率 ${wr(stat(v).wr)}）`).join('｜')}`);
    // 已否证的静态口径
    const sh = all.filter((x) => x.type === MM && S(x));
    if (sh.length) { const ss = stat(sh); console.log(`   [已否证] 普通做市币·买点最新一笔 tick 是卖出（anchorTickIsBuy==0）：${ss.n} 回合｜胜率 ${wr(ss.wr)}｜收益率 ${roi(ss.roi)}｜Σ ${ss.pnl.toFixed(4)}（不是过滤臂）`); }
}
