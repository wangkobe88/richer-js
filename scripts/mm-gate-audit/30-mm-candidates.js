// C6：做市四候选的 consolidated 表（回合 / 盈 / 其中大涨 ≥100% 的回合 / Σ）+ B 与上涨腿时长的交叉 + C、D 的取值明细
const { WINNAME, DATA, f4, f1 } = require('./lib.js');
const T = 'market_maker_regular_pit';
const C = {
    A: (r) => r.tf.bundleClusterHoldCircPct >= 35,
    B: (r) => r.tf.riseConcentrationPct >= 98,
    C: (r) => r.tf.bundle2WalletBnbSharePct >= 92,
    D: (r) => r.tf.actNewTraders <= 12,
};
const NAME = { A: '捆绑簇钱包持仓占流通 ≥35%（bundleClusterHoldCircPct）', B: '整条上涨腿是一个 10 秒桶拉完（riseConcentrationPct=100）', C: '同块 ≥2 钱包买入占买额 ≥92%（bundle2WalletBnbSharePct）', D: '买点前 10 秒新钱包 ≤12（actNewTraders）' };
for (const k of Object.keys(C)) {
    console.log(`\n■ ${k}：${NAME[k]}`);
    for (const w of ['w1', 'w2', 'coll']) {
        const rows = DATA[w].filter((r) => r.type === T && r.exec && Number.isFinite(r.pnl) && r.oc && !r.oc.stale);
        const h = rows.filter(C[k]); const rest = rows.filter((r) => !C[k](r));
        const bigH = h.filter((r) => r.oc.max600 >= 100), bigR = rest.filter((r) => r.oc.max600 >= 100);
        console.log(`   ${WINNAME[w].padEnd(6)} 命中 ${String(h.length).padStart(3)} 回合｜盈 ${String(h.filter((r) => r.pnl > 0).length).padStart(2)}｜其中 10 分钟最大涨幅 ≥100% 的 ${String(bigH.length).padStart(2)} 个 Σ ${f4(bigH.reduce((s, r) => s + r.pnl, 0)).padStart(8)}｜命中合计 Σ ${f4(h.reduce((s, r) => s + r.pnl, 0)).padStart(8)} B｜不命中 ${String(rest.length).padStart(3)} 回合 Σ ${f4(rest.reduce((s, r) => s + r.pnl, 0)).padStart(8)} B（大涨 ${bigR.length}/${rest.length}=${(bigR.length / rest.length * 100).toFixed(0)}%）`);
    }
}
console.log('\n■ B（整条腿一个桶）与上涨腿时长的交叉（窗口一+窗口二）');
const rows = [...DATA.w1, ...DATA.w2].filter((r) => r.type === T && r.exec && Number.isFinite(r.pnl));
const BK = ['<2s', '2~5s', '5~10s', '10~15s', '15~30s'];
const bk = (s) => (s < 2 ? 0 : s < 5 ? 1 : s < 10 ? 2 : s < 15 ? 3 : 4);
for (let i = 0; i < BK.length; i++) {
    const g = rows.filter((r) => r.tf.riseLegSec != null && bk(r.tf.riseLegSec) === i);
    console.log(`   腿龄 ${BK[i].padEnd(7)} ${String(g.length).padStart(3)} 回合｜B 命中 ${String(g.filter(C.B).length).padStart(3)}｜B 命中的 Σ ${f4(g.filter(C.B).reduce((s, r) => s + r.pnl, 0)).padStart(8)} 盈 ${g.filter(C.B).filter((r) => r.pnl > 0).length}｜B 不命中 Σ ${f4(g.filter((r) => !C.B(r)).reduce((s, r) => s + r.pnl, 0)).padStart(8)} 盈 ${g.filter((r) => !C.B(r)).filter((r) => r.pnl > 0).length}`);
}
const amp = rows.map((r) => r.tf.riseLegAmplPct).filter((x) => typeof x === 'number');
console.log(`   最小腿涨幅常量附近：riseLegAmplPct 非空 ${amp.length} / ${rows.length}；riseConcentrationPct 非空 ${rows.filter((r) => typeof r.tf.riseConcentrationPct === 'number').length}；腿有涨幅但集中度为空的 ${rows.filter((r) => typeof r.tf.riseLegAmplPct === 'number' && typeof r.tf.riseConcentrationPct !== 'number').length}`);
console.log('\n■ C 命中的回合逐条（同块双钱包占比 / 10 秒新钱包 / 已实现 / 10 分钟最大）');
for (const w of ['w1', 'w2', 'coll']) for (const r of DATA[w].filter((x) => x.type === T && x.exec && C.C(x)).sort((a, b) => b.tf.bundle2WalletBnbSharePct - a.tf.bundle2WalletBnbSharePct)) console.log(`   ${WINNAME[w].padEnd(6)} ${r.a} ${String(r.sym).padEnd(12)} 占比 ${r.tf.bundle2WalletBnbSharePct.toFixed(1).padStart(6)}%｜新钱包 ${String(r.tf.actNewTraders).padStart(3)}｜集中度 ${r.tf.riseConcentrationPct == null ? '空' : r.tf.riseConcentrationPct}｜pnl ${f4(r.pnl).padStart(8)}｜最大 ${f1(r.oc ? r.oc.max600 : NaN)}%`);
console.log('\n■ D 命中的回合逐条');
for (const w of ['w1', 'w2', 'coll']) for (const r of DATA[w].filter((x) => x.type === T && x.exec && C.D(x)).sort((a, b) => a.tf.actNewTraders - b.tf.actNewTraders)) console.log(`   ${WINNAME[w].padEnd(6)} ${r.a} ${String(r.sym).padEnd(12)} 新钱包 ${String(r.tf.actNewTraders).padStart(3)}｜买家 ${String(r.tf.actBuyers).padStart(3)}｜10 秒成交 ${r.tf.actTotalBnb.toFixed(2)}B｜同块双钱包占比 ${r.tf.bundle2WalletBnbSharePct.toFixed(1).padStart(6)}%｜pnl ${f4(r.pnl).padStart(8)}｜最大 ${f1(r.oc ? r.oc.max600 : NaN)}%`);
