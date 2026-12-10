// A13：被某条臂拒掉的信号里，除这条臂之外还被别的「已激活臂」同时命中的有多少（关掉这条臂后会不会被别的臂接着拦）
const { WINNAME, DATA, ts, f4, f1, outcome } = require('./lib.js');
const pair = [['dev_unwound', ['steady_trend_climb', 'smart_money_trend_climb', 'suspected_weak_zhuang']], ['mm_heavy_sell_pressure', ['market_maker_regular_pit']], ['crowd_buy_in', ['steady_trend_climb', 'smart_money_trend_climb', 'suspected_weak_zhuang']], ['late_reheat', ['steady_trend_climb', 'smart_money_trend_climb', 'suspected_weak_zhuang']], ['mm_notorious_holder', ['market_maker_regular_pit']]];
const bought = new Set([...DATA.w1, ...DATA.w2, ...DATA.coll].filter((r) => r.exec).map((r) => r.a));
for (const [arm, types] of pair) {
    console.log(`\n■ ${arm}（${types.map(ts).join('+')}）`);
    for (const w of ['w1', 'w2', 'coll']) {
        const rs = DATA[w].filter((r) => types.includes(r.type) && r.xr === 'factor_gate_' + arm);
        if (!rs.length) continue;
        const also = rs.filter((r) => (r.blocked || []).filter((b) => b !== arm).length > 0);
        const only = rs.filter((r) => !(r.blocked || []).filter((b) => b !== arm).length);
        const oc = (xs) => { const o = xs.filter((r) => r.oc && !r.oc.stale); return o.length ? `+5min 均值 ${f1(o.reduce((s, r) => s + r.oc.ret300, 0) / o.length)}% 为正 ${o.filter((r) => r.oc.ret300 > 0).length}/${o.length} ≥+50% 的 ${o.filter((r) => r.oc.max600 >= 50).length}` : '无事后数据'; };
        console.log(`   ${WINNAME[w].padEnd(6)} 主拒因是它的 ${String(rs.length).padStart(3)} 条（${oc(rs)}）｜其中还命中别的已激活臂 ${String(also.length).padStart(3)} 条（${oc(also)}；其它臂：${JSON.stringify([...new Set(also.flatMap((r) => (r.blocked || []).filter((b) => b !== arm)))].slice(0, 8))}）｜只命中它这一条 ${String(only.length).padStart(3)} 条（${oc(only)}；其中本票后来被别的信号买到 ${only.filter((r) => bought.has(r.a)).length}）`);
    }
}
