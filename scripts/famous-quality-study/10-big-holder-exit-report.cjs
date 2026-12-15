#!/usr/bin/env node
/**
 * 课题三报告（本地跑，纯读 09 的产物 out/bh.json）：价格高位时的「大户」+ 大户出逃 / 离场程度。
 *   S1 放行：被 famous_hold / smart_hold 拦下的卖信号，按拦下那一刻的大户读数分桶 → r（之后真实卖出均价 ÷ 被拦时价；
 *        r<1 = 当时卖更好）/ Δ（此刻全卖 vs 实际，BNB；正数 = 放行更赚）
 *   S2 尽快卖出：持仓逐秒首次触发「高位 ∧ 大户出逃条件」即全卖 vs 实际（09 已算好，这里重排打印）
 * 用法：node scripts/famous-quality-study/10-big-holder-exit-report.cjs [--detail <桶名>]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./lib.cjs');
const B = JSON.parse(fs.readFileSync(path.join(__dirname, 'out', 'bh.json'), 'utf8'));
const WINS = ['w1', 'w2', 'w3', 'w4', 'gd190'];
const all = B.s1.filter((r) => r.snap && r.r != null && Number.isFinite(r.r));
const act = all.filter((r) => r.kind !== 'coOther');     // 只放行在场门就能卖的
const sum = (arr, f) => arr.reduce((s, x) => s + (f(x) || 0), 0);
const fx = (x, n, w) => (x == null || !Number.isFinite(x) ? '—'.padStart(w) : x.toFixed(n).padStart(w));
const line = (label, arr) => {
    if (!arr.length) return console.log(`${label.padEnd(30)}     0 条`);
    const rr = arr.filter((x) => x.r != null);
    console.log(`${label.padEnd(30)} ${String(arr.length).padStart(4)}条 ${String(new Set(arr.map((x) => x.win + x.a)).size).padStart(3)}票｜r中位 ${fx(L.median(rr.map((x) => x.r)), 2, 5)}｜r<1 ${String(rr.filter((x) => x.r < 1).length).padStart(3)}/${rr.length}｜Δ 放行更赚 ${String(arr.filter((x) => x.d > 1e-9).length).padStart(3)}/更亏 ${String(arr.filter((x) => x.d < -1e-9).length).padStart(3)}｜ΣΔ ${L.sgn(sum(arr, (x) => x.d)).padStart(8)}｜浮盈中位 ${fx(L.median(arr.map((x) => x.profit)), 0, 4)}%`);
};
const g = (r, seg, key, prop) => { const o = r.snap[seg] && (key == null ? r.snap[seg] : r.snap[seg][key]); return o == null ? undefined : o[prop]; };
const exclT318 = (r) => !(r.kind === 'aloneS' || r.kind === 'aloneFS');   // 粗略剔除 T318（smart 大持仓卖完）已覆盖的那两类，单看 famous 独拦

console.log(`== S1 样本：被 famous_hold / smart_hold 拦下的卖信号（去重）${all.length} 条｜只放行在场门就能卖的 ${act.length} 条（仅 famous ${act.filter((x) => x.kind === 'aloneF').length} / 仅 smart ${act.filter((x) => x.kind === 'aloneS').length} / 两个都拦 ${act.filter((x) => x.kind === 'aloneFS').length}）｜另有别的门同拦 ${all.length - act.length} 条 ==`);
line('【全部·只放行在场门】', act);
line('【其中 仅 famous 独拦】', act.filter((x) => x.kind === 'aloneF'));
line('【其中 仅 smart 独拦】', act.filter((x) => x.kind === 'aloneS'));
line('【其中 famous+smart 双拦】', act.filter((x) => x.kind === 'aloneFS'));
line('【全部·含别的门同拦】', all);

const SETS = [['只放行在场门', act], ['仅 famous 独拦', act.filter((x) => x.kind === 'aloneF')], ['含别的门同拦', all]];
for (const [setName, set] of SETS) {
    console.log(`\n==== ${setName}（${set.length} 条）按大户读数分桶 ====`);
    for (const V of ['0.5', '1']) {
        console.log(`-- 近 5 分钟离场程度 [大户线 ${V}B]`);
        line(`  无（近 5 分钟没人大户过）`, set.filter((x) => g(x, 'recent', V, 'exit') == null));
        line(`  < 30%`, set.filter((x) => g(x, 'recent', V, 'exit') != null && g(x, 'recent', V, 'exit') < 0.3));
        line(`  30% ~ 60%`, set.filter((x) => g(x, 'recent', V, 'exit') >= 0.3 && g(x, 'recent', V, 'exit') < 0.6));
        line(`  60% ~ 80%`, set.filter((x) => g(x, 'recent', V, 'exit') >= 0.6 && g(x, 'recent', V, 'exit') < 0.8));
        line(`  ≥ 80%`, set.filter((x) => g(x, 'recent', V, 'exit') >= 0.8));
        console.log(`-- 全程离场程度 [大户线 ${V}B]`);
        line(`  < 30%`, set.filter((x) => g(x, 'lines', V, 'exit') != null && g(x, 'lines', V, 'exit') < 0.3));
        line(`  30% ~ 60%`, set.filter((x) => g(x, 'lines', V, 'exit') >= 0.3 && g(x, 'lines', V, 'exit') < 0.6));
        line(`  60% ~ 80%`, set.filter((x) => g(x, 'lines', V, 'exit') >= 0.6 && g(x, 'lines', V, 'exit') < 0.8));
        line(`  ≥ 80%`, set.filter((x) => g(x, 'lines', V, 'exit') >= 0.8));
        console.log(`-- 大户卖出流 近 60s [卖出前持仓 ≥ ${V}B]`);
        line(`  0`, set.filter((x) => !(g(x, 'flow', V, 'bnb60') > 0)));
        line(`  (0, 0.5B)`, set.filter((x) => g(x, 'flow', V, 'bnb60') > 0 && g(x, 'flow', V, 'bnb60') < 0.5));
        line(`  [0.5B, 1B)`, set.filter((x) => g(x, 'flow', V, 'bnb60') >= 0.5 && g(x, 'flow', V, 'bnb60') < 1));
        line(`  ≥ 1B`, set.filter((x) => g(x, 'flow', V, 'bnb60') >= 1));
    }
    console.log('-- 此刻大户人数 [持仓 ≥ 0.5B]');
    line('  0 个', set.filter((x) => g(x, 'cur', '0.5', 'n') === 0));
    line('  1 ~ 2 个', set.filter((x) => g(x, 'cur', '0.5', 'n') >= 1 && g(x, 'cur', '0.5', 'n') <= 2));
    line('  3 ~ 5 个', set.filter((x) => g(x, 'cur', '0.5', 'n') >= 3 && g(x, 'cur', '0.5', 'n') <= 5));
    line('  ≥ 6 个', set.filter((x) => g(x, 'cur', '0.5', 'n') >= 6));
    console.log('-- 池外筹码卖出 近 60s');
    line('  < 0.3B', set.filter((x) => g(x, 'off', null, 'bnb60') < 0.3));
    line('  ≥ 0.3B', set.filter((x) => g(x, 'off', null, 'bnb60') >= 0.3));
    for (const K of ['s2', 's5']) {
        console.log(`-- 按「占在场筹码比例」定义大户 [≥${K === 's2' ? '2' : '5'}%]`);
        line('  近5分钟离场 无', set.filter((x) => g(x, 'recent', K, 'exit') == null));
        line('  近5分钟离场 < 30%', set.filter((x) => g(x, 'recent', K, 'exit') != null && g(x, 'recent', K, 'exit') < 0.3));
        line('  近5分钟离场 30 ~ 60%', set.filter((x) => g(x, 'recent', K, 'exit') >= 0.3 && g(x, 'recent', K, 'exit') < 0.6));
        line('  近5分钟离场 ≥ 60%', set.filter((x) => g(x, 'recent', K, 'exit') >= 0.6));
        line('  大户60s卖出 0', set.filter((x) => !(g(x, 'flow', K, 'bnb60') > 0)));
        line('  大户60s卖出 (0, 0.5B)', set.filter((x) => g(x, 'flow', K, 'bnb60') > 0 && g(x, 'flow', K, 'bnb60') < 0.5));
        line('  大户60s卖出 ≥ 0.5B', set.filter((x) => g(x, 'flow', K, 'bnb60') >= 0.5));
    }
}

// 交叉：近 5 分钟离场 × 浮盈档（「价格处于高位」）
console.log('\n==== 交叉：仅 famous 独拦 × 浮盈档 × 近 5 分钟离场[0.5B] ====');
for (const [pn, pf] of [['浮盈 < 50%', (x) => x.profit < 50], ['浮盈 50 ~ 100%', (x) => x.profit >= 50 && x.profit < 100], ['浮盈 ≥ 100%', (x) => x.profit >= 100]]) {
    for (const [en, ef] of [['离场 < 30% / 无', (x) => !(g(x, 'recent', '0.5', 'exit') >= 0.3)], ['离场 30 ~ 60%', (x) => g(x, 'recent', '0.5', 'exit') >= 0.3 && g(x, 'recent', '0.5', 'exit') < 0.6], ['离场 ≥ 60%', (x) => g(x, 'recent', '0.5', 'exit') >= 0.6]]) {
        line(`${pn} ∧ ${en}`, act.filter((x) => x.kind === 'aloneF' && pf(x) && ef(x)));
    }
}

// S2
console.log('\n==== S2：持仓逐秒「首次触发即全卖」vs 实际（去重后的全部 FIFO 回合）——按 ΣΔ 从高到低前 12 与无大户条件基线 ====');
const s2 = [...B.s2].sort((x, y) => y.sum - x.sum);
console.log('规则                                   触发  变好/变差    ΣΔ B   ｜ w1      w2      w3      w4     金狗');
for (const r of [...s2.slice(0, 12), ...B.s2.filter((x) => x.id.includes('无大户条件'))]) {
    console.log(`${r.id.padEnd(34)} ${String(r.n).padStart(4)}  ${String(r.better).padStart(3)}/${String(r.worse).padStart(3)}  ${L.sgn(r.sum).padStart(8)} ｜${WINS.map((w) => L.sgn(r.byWin[w] ? r.byWin[w].sum : 0, 2).padStart(8)).join(' ')}`);
}
if (process.argv.includes('--detail')) {
    const key = process.argv[process.argv.indexOf('--detail') + 1];
    const r = B.s2.find((x) => x.id === key);
    if (r) for (const t of r.trig.sort((x, y) => y.d - x.d)) console.log(`  ${t.win.padEnd(5)} ${String(t.sym || '').padEnd(12)} 买后 ${String(t.dt).padStart(5)}s 触发时浮盈 ${String(t.pp).padStart(5)}% 持仓占比 ${t.heldRatio}%｜Δ ${L.sgn(t.d)}｜回合实际 ROI ${t.roi}%（PnL ${L.sgn(t.pnl)}）｜大户[0.5B] 全程 ${t.nL05} / 近5分钟 ${t.nR05}`);
}
