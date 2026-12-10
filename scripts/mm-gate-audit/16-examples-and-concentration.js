// C11：票例——回补腿「块块有交易」最亏的几笔、持续上涨家族三个候选的几笔、活跃度门拦掉的未火低活大涨票；以及利润集中度
const { WINNAME, DATA, ts, f4, f1, outcome, summarize } = require('./lib.js');
const REC = ['stall_recovery_reentry', 'downtrend_recovery_reentry'];
console.log('■ 回补腿里 blockGapLe1Pct64 ≥ 50 的回合（两窗，按盈亏升序）');
const all = [...DATA.w1, ...DATA.w2].filter((r) => r.exec && Number.isFinite(r.pnl));
const firstType = {}; for (const r of all) if (!firstType[r.a]) firstType[r.a] = r.type;
for (const r of all.filter((r) => REC.includes(r.type) && r.tf.blockGapLe1Pct64 >= 50).sort((a, b) => a.pnl - b.pnl)) console.log(`   ${r.a} ${String(r.sym).padEnd(12)} ${ts(firstType[r.a])}→${ts(r.type)}｜块连续占比 ${r.tf.blockGapLe1Pct64.toFixed(0)}%｜pnl ${f4(r.pnl)}｜+5min ${r.oc ? f1(r.oc.ret300) : '-'}%｜10 分钟最大 ${r.oc ? f1(r.oc.max600) : '-'}%`);
console.log('\n■ 持续上涨家族里同时命中 P、Q 的回合（两窗，按盈亏升序，前 12）');
const S = ['steady_trend_climb', 'smart_money_trend_climb', 'suspected_weak_zhuang'];
for (const r of all.filter((r) => S.includes(r.type) && r.tf.bundledAvgTradeBnb300 >= 0.168 && r.tf.actTradersPerBnb <= 6.74).sort((a, b) => a.pnl - b.pnl).slice(0, 12)) console.log(`   ${r.a} ${String(r.sym).padEnd(12)} ${ts(r.type)}｜捆绑单均 ${r.tf.bundledAvgTradeBnb300.toFixed(3)}B｜每 BNB 交易者 ${r.tf.actTradersPerBnb.toFixed(2)}｜top1 ${r.tf.top1HolderSupplyPct.toFixed(2)}%｜pnl ${f4(r.pnl)}｜10 分钟最大 ${r.oc ? f1(r.oc.max600) : '-'}%`);
console.log('\n■ 被 AF 活跃度门拦掉、事后 10 分钟最大涨幅 ≥100% 的未火低活信号（两窗，去重票）');
const seen = new Set();
for (const w of ['w1', 'w2']) for (const r of DATA[w].filter((x) => outcome(x) === 'af' && x.oc && x.oc.max600 >= 100).sort((a, b) => b.oc.max600 - a.oc.max600)) { if (seen.has(r.a)) continue; seen.add(r.a); console.log(`   ${WINNAME[w]} ${r.a} ${String(r.sym).padEnd(12)} ${r.at.slice(5, 19)}｜腿 ${r.leg}｜活跃度 ${r.af && r.af.act}/${r.af && r.af.arm}｜+5min ${f1(r.oc.ret300)}%｜10 分钟最大 ${f1(r.oc.max600)}%｜本票是否买到：${all.some((x) => x.a === r.a) ? '是' : '否'}`); }
const af = [...DATA.w1, ...DATA.w2].filter((r) => outcome(r) === 'af');
const arms = {}; for (const r of af) { const k = `${r.af && r.af.act}/${r.af && r.af.arm}/${r.af && r.af.path}`; (arms[k] = arms[k] || []).push(r); }
console.log('   活跃度门拒掉的 153 条的判定分布：' + Object.entries(arms).sort((a, b) => b[1].length - a[1].length).map(([k, rs]) => `${k} ${rs.length} 条（+5min 均值 ${f1(summarize(rs).ret300)}%，≥50% 的 ${summarize(rs).big} 条）`).join('｜'));
console.log('\n■ 利润集中度（已成交回合，按回合盈亏降序）');
for (const w of ['w1', 'w2', 'coll']) {
    const p = DATA[w].filter((r) => r.exec && Number.isFinite(r.pnl)).map((r) => r.pnl).sort((a, b) => b - a);
    const tot = p.reduce((a, b) => a + b, 0); const top5 = p.slice(0, 5).reduce((a, b) => a + b, 0), top10 = p.slice(0, 10).reduce((a, b) => a + b, 0);
    const grossWin = p.filter((x) => x > 0).reduce((a, b) => a + b, 0), grossLoss = p.filter((x) => x <= 0).reduce((a, b) => a + b, 0);
    console.log(`   ${WINNAME[w].padEnd(6)} ${p.length} 回合｜Σ ${f4(tot)}｜盈利回合合计 ${f4(grossWin)} / 亏损回合合计 ${f4(grossLoss)}｜前 5 名 ${f4(top5)}（占 ${(top5 / tot * 100).toFixed(0)}%）｜前 10 名 ${f4(top10)}（占 ${(top10 / tot * 100).toFixed(0)}%）｜去掉前 5 名后 Σ ${f4(tot - top5)}`);
}
