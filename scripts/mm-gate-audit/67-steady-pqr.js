// 67：口袋②「持续上涨家族 · 大单 / 参与密度低 / 筹码集中」详查（2026-12-11 用户「详细的说一下……的情况吧」）。
//   家族 = 三个类型：steady_trend_climb（持续上涨）/ smart_money_trend_climb（聪明钱持续上涨）/ suspected_weak_zhuang（疑似弱庄）——
//   同一条持续趋势腿 P19 买出来的信号（弱庄 / 聪明钱是按买点特征优先认领的子集）。
//   三个条件（全部读 fire 因子表 = 买点时刻的精确值）：
//     P 大单        bundledAvgTradeBnb300 >= 0.168 —— 近 300 秒 Σ买入 ÷ 捆绑有效实体数（同块等额簇并成一个实体）≥ 0.168 B / 个：买盘由少数大单买家构成
//     Q 参与密度低  actTradersPerBnb <= 6.74      —— 买点前 10 秒每 1 B 成交额的独立钱包数 ≤ 6.74：大额少钱包，不是散户密集接盘
//     R 筹码集中    top1HolderSupplyPct >= 4.53   —— 第一持仓钱包的净持仓 ≥ 总供应的 4.53%
//   全部静态切分（触发即消耗、被拒后没有补买，所以「拿掉」≈ 引擎结果），落地须引擎对拍。
//   用法：MM_AUDIT_DIR=<目录> node scripts/mm-gate-audit/67-steady-pqr.js [--list] [--exit <实验前缀=实验id,…>]
const fs = require('fs');
const { WINNAME, DATA } = require('./lib.js');
const { shape } = require('./blib.js');
const { stat } = require('./60-winrate-roi.js');
const FAM = ['steady_trend_climb', 'smart_money_trend_climb', 'suspected_weak_zhuang'];
const TN = { steady_trend_climb: '持续上涨', smart_money_trend_climb: '聪明钱', suspected_weak_zhuang: '弱庄' };
const num = (r, k) => { const v = r.tf && r.tf[k]; return typeof v === 'number' && Number.isFinite(v) ? v : null; };
const P = (r) => num(r, 'bundledAvgTradeBnb300') !== null && r.tf.bundledAvgTradeBnb300 >= 0.168;
const Q = (r) => num(r, 'actTradersPerBnb') !== null && r.tf.actTradersPerBnb <= 6.74;
const R = (r) => num(r, 'top1HolderSupplyPct') !== null && r.tf.top1HolderSupplyPct >= 4.53;
const U = (r) => P(r) || Q(r) || R(r);
const wr = (x) => Number.isFinite(x) ? x.toFixed(1) + '%' : '-', roi = (x) => Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(1) + '%' : '-';
const cell = (s) => `${String(s.n).padStart(3)} 回合 ${wr(s.wr).padStart(6)} ${roi(s.roi).padStart(7)} Σ${s.pnl.toFixed(4).padStart(8)}`;
const W = ['coll', 'w1', 'w2'];
const R2 = {};
for (const w of W) R2[w] = DATA[w].filter((r) => r.exec && Number.isFinite(r.pnl) && FAM.includes(r.type));
const ALL = {}; for (const w of W) ALL[w] = DATA[w].filter((r) => r.exec && Number.isFinite(r.pnl));
const two = (pred) => ['w1', 'w2'].map((w) => { const h = R2[w].filter(pred); return `${w} ${cell(stat(h))}`; }).join('｜');

console.log('━━ 一、家族整体（已成交回合）');
for (const w of W) {
  console.log(`  ${WINNAME[w].padEnd(4)} 家族 ${cell(stat(R2[w]))}`);
  const by = {}; for (const r of R2[w]) (by[r.type] = by[r.type] || []).push(r);
  console.log(`        ${Object.entries(by).sort((a, b) => stat(b[1]).pnl - stat(a[1]).pnl).map(([t, rs]) => `${TN[t]} ${cell(stat(rs))}`).join('｜')}`);
}

console.log('\n━━ 二、三个条件各自的读数（家族内部）');
for (const [name, pred, desc] of [['P 大单 bundledAvgTradeBnb300>=0.168', P, '近 5 分钟买入 ÷ 捆绑实体数'], ['Q 参与密度低 actTradersPerBnb<=6.74', Q, '买点前 10 秒每 B 成交额的独立钱包数'], ['R 筹码集中 top1HolderSupplyPct>=4.53', R, '第一持仓钱包占总供应']]) {
  console.log(`  ■ ${name}（${desc}）`);
  console.log(`      命中：${two(pred)}`);
  console.log(`      拿掉后家族：${two((r) => !pred(r))}`);
  for (const t of FAM) console.log(`        ${TN[t].padEnd(3)} 命中 ${two((r) => r.type === t && pred(r))}`);
}
console.log('\n━━ 三、重叠与并集');
const ov = [['P ∧ Q', (r) => P(r) && Q(r)], ['P ∧ R', (r) => P(r) && R(r)], ['Q ∧ R', (r) => Q(r) && R(r)], ['P ∧ Q ∧ R', (r) => P(r) && Q(r) && R(r)], ['只 P', (r) => P(r) && !Q(r) && !R(r)], ['只 Q', (r) => !P(r) && Q(r) && !R(r)], ['只 R', (r) => !P(r) && !Q(r) && R(r)], ['并集 P ∨ Q ∨ R', U], ['并集之外', (r) => !U(r)]];
for (const [name, pred] of ov) console.log(`  ${name.padEnd(14)} ${two(pred)}`);
console.log('  并集之外仍亏的回合（口袋②没覆盖到的家族亏损）：' + ['w1', 'w2'].map((w) => { const x = R2[w].filter((r) => !U(r) && r.pnl <= 0); return `${w} ${x.length} 回合 Σ ${x.reduce((s, r) => s + r.pnl, 0).toFixed(4)}`; }).join('｜'));

console.log('\n━━ 四、各键的分布（家族回合按键值分桶：回合数 / 胜率 / 收益率）');
const bucket = (key, edges, labels) => {
  console.log(`  ■ ${key}`);
  for (let i = 0; i <= edges.length; i++) {
    const lo = i === 0 ? -Infinity : edges[i - 1], hi = i === edges.length ? Infinity : edges[i];
    const pred = (r) => { const v = num(r, key); return v !== null && v > lo && v <= hi; };
    const parts = ['w1', 'w2'].map((w) => { const h = R2[w].filter(pred); const s = stat(h); return `${w} ${String(s.n).padStart(2)} 回合 ${wr(s.wr).padStart(6)} ${roi(s.roi).padStart(7)}`; }).join('｜');
    console.log(`      ${(labels ? labels[i] : `${lo === -Infinity ? '(-∞' : '(' + lo} , ${hi === Infinity ? '+∞' : hi}]`).padEnd(18)} ${parts}`);
  }
  for (const w of ['w1', 'w2']) { const z = R2[w].filter((r) => num(r, key) === null); if (z.length) console.log(`      ${'键缺席 null'.padEnd(18)} ${w} ${z.length} 回合 ${wr(stat(z).wr)} ${roi(stat(z).roi)}`); }
};
bucket('bundledAvgTradeBnb300', [0.03, 0.05, 0.08, 0.1, 0.13, 0.168, 0.25, 0.4]);
bucket('actTradersPerBnb', [4, 6.74, 9, 12, 16, 22, 30]);
bucket('top1HolderSupplyPct', [0.5, 1, 2, 3, 4.53, 7, 12]);

console.log('\n━━ 五、时间稳健性：每个窗口按买点时刻对半切（前半 / 后半），并集的读数');
for (const w of ['w1', 'w2']) {
  const sorted = [...R2[w]].sort((a, b) => a.at.localeCompare(b.at)); const mid = sorted[Math.floor(sorted.length / 2)].at;
  for (const [nm, pred] of [['前半', (r) => r.at < mid], ['后半', (r) => r.at >= mid]]) {
    const h = sorted.filter((r) => pred(r) && U(r)), a = sorted.filter((r) => pred(r) && !U(r));
    console.log(`  ${WINNAME[w].padEnd(4)} ${nm}（分界 ${mid.slice(5, 16)}）并集 ${cell(stat(h))}｜并集之外 ${cell(stat(a))}`);
  }
}

if (process.argv.includes('--list')) {
  console.log('\n━━ 六、并集逐条（按窗口、买点时刻升序）');
  for (const w of W) for (const r of [...R2[w].filter(U)].sort((a, b) => a.at.localeCompare(b.at))) {
    const flags = [P(r) ? 'P' : '-', Q(r) ? 'Q' : '-', R(r) ? 'R' : '-'].join('');
    console.log(`  ${WINNAME[w].padEnd(4)}｜${flags.padEnd(3)}｜${TN[r.type].padEnd(3)}｜${r.sym}｜${r.a}｜${r.at.slice(5, 23)}｜大单 ${num(r, 'bundledAvgTradeBnb300')}｜密度 ${num(r, 'actTradersPerBnb')}｜top1 ${num(r, 'top1HolderSupplyPct')}%｜票龄 ${num(r, 'tokenAgeSec')}s｜curVs ${num(r, 'currentVsLaunchPct')}%｜腿龄 ${num(r, 'riseLegSec')}s｜事后 ${r.oc && !r.oc.stale ? `+10 分钟最高 ${r.oc.max600}%` : '-'}｜回合收益率 ${roi(r.pnl / 0.2 * 100)}｜已有命中臂 ${(r.hit || []).join(',') || '-'}`);
  }
}
