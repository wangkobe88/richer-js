// 69：持续上涨家族「大单」臂的腿前放行条件（T313 续二十一；2026-12-11 用户「“大单命中”这个门，我觉得那种在上涨腿之前，没有过大跌幅 / 一定交易量的票，
//   就是说一个上涨腿稳稳上来了问题也不大」）。
//   家族 = steady_trend_climb / smart_money_trend_climb / suspected_weak_zhuang（T313 续二十）；大单 P = bundledAvgTradeBnb300 >= 0.168。
//   现行建议 = 大单命中就拦；这里试的是「拦 P ∧ ¬E」——E = 腿前放行条件。大单命中回合按「上涨腿之前」拆三块：
//     A 腿从发行开始      腿前没有任何成交（riseLegSec == tokenAgeSec）
//     B 腿前有成交·没大跌  腿前没有过急跌（10 秒内跌幅 <10%）∧ 进腿回撤（腿前最高 → 腿起点最低）<15% —— 最贴合用户说的「稳稳上来」
//     C 腿前跌过          腿前有过急跌，或进腿前回撤 ≥15%（慢跌 / 深跌后才起腿）
//   原料：preleg-ticks.cjs 的逐笔 tick（买点=fire tick，腿起点由 riseLegSec 反推，见 plib.js）+ fire 因子表现成键。
//   全部静态切分（触发即消耗、被拒后没有补买 → 「拿掉」≈ 引擎结果）；落地须引擎对拍。
//   用法：MM_AUDIT_DIR=<目录> node scripts/mm-gate-audit/69-steady-bigorder-exempt.js [--list]
'use strict';
const { DATA, WINNAME, preleg } = require('./plib.js');
const { stat, COST } = require('./60-winrate-roi.js');
const FAM = ['steady_trend_climb', 'smart_money_trend_climb', 'suspected_weak_zhuang'];
const TN = { steady_trend_climb: '持续上涨', smart_money_trend_climb: '聪明钱', suspected_weak_zhuang: '弱庄' };
const num = (r, k) => { const v = r.tf && r.tf[k]; return typeof v === 'number' && Number.isFinite(v) ? v : null; };
const P = (r) => num(r, 'bundledAvgTradeBnb300') !== null && r.tf.bundledAvgTradeBnb300 >= 0.168;
const wr = (x) => Number.isFinite(x) ? x.toFixed(1) + '%' : '-', roi = (x) => Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(1) + '%' : '-';
const cell = (s) => `${String(s.n).padStart(3)} 回合 ${wr(s.wr).padStart(6)} ${roi(s.roi).padStart(7)} Σ${s.pnl.toFixed(4).padStart(8)}`;
const W = ['coll', 'w1', 'w2'];
const R2 = {};
for (const w of W) R2[w] = DATA[w].filter((r) => Number.isFinite(r.pnl) && FAM.includes(r.type));
const D10 = 10, INTO = 15; // 急跌线（10 秒内跌幅 %）/ 进腿回撤线（%）
const grpOf = (r, d10 = D10, into = INTO) => { const g = r.g; if (!g) return 'X'; if (g.preN === 0) return 'A'; if (g.preD10 >= d10) return 'C'; return g.intoLeg >= into ? 'B1' : 'B2'; };
for (const w of W) for (const r of R2[w]) { r.g = preleg(r); r.grp = grpOf(r); }
const two = (pred, rows = R2) => ['w1', 'w2'].map((w) => { const h = rows[w].filter(pred); return `${w} ${cell(stat(h))}`; }).join('｜');
const both = (pred) => { const h = ['w1', 'w2'].flatMap((w) => R2[w].filter(pred)); return cell(stat(h)); };
const f = (v, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? '-' : v.toFixed(d));
const GE = (v, x) => v !== null && Number.isFinite(v) && v >= x, LT = (v, x) => v !== null && Number.isFinite(v) && v < x;

console.log('━━ 一、基线读数（已成交回合；成本 ' + COST + ' B；买点没定位到 fire tick 的回合不计）');
console.log(`  家族整体        ${two(() => true)}`);
console.log(`  大单命中 P      ${two(P)}`);
console.log(`  大单没命中      ${two((r) => !P(r))}`);

const GN = { A: 'A 腿从发行开始（腿前没有任何成交）', B2: 'B 腿前有成交·没大跌（没急跌 ∧ 进腿回撤 <' + INTO + '%）', B1: '  （B1 腿前有成交·进腿前跌过 ≥' + INTO + '% 但不急）', C: 'C 腿前有过急跌（10 秒内 ≥' + D10 + '%）', X: 'X 没有上涨腿 / 定位不到' };
console.log('\n━━ 二、大单命中回合按「上涨腿之前」拆三块（两窗 + 合计）');
for (const g of ['A', 'B2', 'B1', 'C', 'X']) console.log(`  ${GN[g].padEnd(40)} ${two((r) => P(r) && r.grp === g)}｜合计 ${both((r) => P(r) && r.grp === g)}`);
console.log(`  ${'腿前跌过（B1 ∪ C）'.padEnd(40)} ${two((r) => P(r) && (r.grp === 'B1' || r.grp === 'C'))}｜合计 ${both((r) => P(r) && (r.grp === 'B1' || r.grp === 'C'))}`);
console.log(`  ${'腿前没跌过（A + B2，用户说的「没有过大跌幅」）'.padEnd(40)} ${two((r) => P(r) && (r.grp === 'A' || r.grp === 'B2'))}｜合计 ${both((r) => P(r) && (r.grp === 'A' || r.grp === 'B2'))}`);
console.log(`  ${'腿前没有过急跌（A + B1 + B2）'.padEnd(40)} ${two((r) => P(r) && r.grp !== 'C' && r.grp !== 'X')}｜合计 ${both((r) => P(r) && r.grp !== 'C' && r.grp !== 'X')}`);
console.log('  对照：大单没命中的家族回合按同样的块');
for (const [name, pred] of [['腿从发行开始', (r) => r.grp === 'A'], ['腿前有成交·没大跌', (r) => r.grp === 'B2'], ['腿前跌过', (r) => r.grp === 'B1' || r.grp === 'C']]) console.log(`    ${name.padEnd(12)} ${two((r) => !P(r) && pred(r))}`);

const HDR = '名字｜类型｜买点｜收益率%｜大单｜块｜腿前笔数/秒/量B/钱包｜腿前最大回撤%｜腿前最急10秒%｜进腿回撤%｜腿起点较首价%｜全史max10sDrop%｜腿龄s｜腿幅%｜腿内回撤%｜腿内最大间隔s｜事后10分钟最高%｜地址';
const WS = { coll: '金狗', w1: '窗一', w2: '窗二' };
const line = (w, r) => { const g = r.g; return `${WS[w]}｜${r.sym}｜${TN[r.type]}｜${r.at.slice(5, 23)}｜${f(r.pnl / COST * 100)}｜${f(r.tf.bundledAvgTradeBnb300, 3)}｜${r.grp}｜${g ? `${g.preN}/${f(g.preSec, 0)}/${f(g.preVol, 2)}/${g.preWallets}` : '-'}｜${g ? f(g.preDD) : '-'}｜${g ? f(g.preD10) : '-'}｜${g ? f(g.intoLeg) : '-'}｜${g ? f(g.legStartVsFirst, 0) : '-'}｜${f(num(r, 'max10sDropPct'))}｜${f(num(r, 'riseLegSec'), 0)}｜${f(num(r, 'riseLegAmplPct'))}｜${g ? f(g.legPullback) : '-'}｜${g ? f(g.legMaxGapSec) : '-'}｜${r.oc && !r.oc.stale ? f(r.oc.max600, 0) : '-'}｜${r.a}`; };
if (process.argv.includes('--list')) {
    console.log('\n━━ 三、大单命中回合逐条（按窗口、买点时刻升序）');
    console.log('  ' + HDR);
    for (const w of W) for (const r of [...R2[w].filter(P)].sort((a, b) => a.at.localeCompare(b.at))) console.log('  ' + line(w, r));
}

console.log('\n━━ 四、放行试算：臂 = 拦「P ∧ ¬E」之后的家族读数');
const OPT = [
    ['不拦（现状）', () => true],
    ['大单全拦', (r) => !P(r)],
    ['放行 A 腿从发行开始', (r) => !P(r) || r.grp === 'A'],
    ['放行 B 腿前有成交·没大跌', (r) => !P(r) || r.grp === 'B2'],
    ['放行 A + B（腿前没跌过）', (r) => !P(r) || r.grp === 'A' || r.grp === 'B2'],
    ['放行 腿前没有过急跌（A+B1+B2）', (r) => !P(r) || (r.grp !== 'C' && r.grp !== 'X')],
];
for (const [name, keep] of OPT) {
    const kept = ['w1', 'w2'].map((w) => R2[w].filter((r) => P(r) && keep(r)));
    console.log(`  ${name.padEnd(22)} ${two(keep)}${name.startsWith('放行') ? `｜放行掉的 ${kept.map((h) => cell(stat(h))).join('｜')}` : ''}`);
}

console.log('\n━━ 五、稳健性');
console.log('  ■ 每个窗口按买点时刻对半切：A / B+C / B2 的读数');
for (const w of ['w1', 'w2']) {
    const s = [...R2[w]].sort((a, b) => a.at.localeCompare(b.at)); const mid = s[Math.floor(s.length / 2)].at;
    for (const [nm, pred] of [['前半', (r) => r.at < mid], ['后半', (r) => r.at >= mid]]) console.log(`      ${WINNAME[w].padEnd(4)} ${nm}（分界 ${mid.slice(5, 16)}）A ${cell(stat(s.filter((r) => P(r) && r.grp === 'A' && pred(r))))}｜B2 ${cell(stat(s.filter((r) => P(r) && r.grp === 'B2' && pred(r))))}｜B1+C ${cell(stat(s.filter((r) => P(r) && (r.grp === 'B1' || r.grp === 'C') && pred(r))))}`);
}
console.log('  ■ 「没大跌」两条线的敏感度：B（腿前有成交·没急跌 ∧ 进腿回撤 < 线）的读数');
for (const d10 of [8, 10, 15]) for (const into of [15, 20, 25, 30]) {
    const isB = (r) => P(r) && grpOf(r, d10, into) === 'B2';
    console.log(`      急跌线 ${String(d10).padStart(2)}% ∧ 进腿回撤线 ${String(into).padStart(2)}%：B ${two(isB)}｜合计 ${both(isB)}`);
}
console.log('  ■ 现成键对照：全史 max10sDropPct（买点前任意 10 秒的最大跌幅，含腿内）');
for (const x of [5, 10, 15]) console.log(`      max10sDropPct < ${String(x).padStart(2)}：放行 ${two((r) => P(r) && LT(num(r, 'max10sDropPct'), x))}｜仍拦 ${two((r) => P(r) && GE(num(r, 'max10sDropPct'), x))}`);
console.log('  ■ 「有一定交易量」的方向：大单命中里按买点前总成交额 / 总笔数 / 腿前成交额');
for (const [name, hit, miss] of [
    ['买点前总成交额 ≥3 B', (r) => GE(num(r, 'lifetimeTradeVolumeBnb'), 3), (r) => LT(num(r, 'lifetimeTradeVolumeBnb'), 3)],
    ['买点前总笔数 ≥15', (r) => GE(num(r, 'sinceLaunchTrades'), 15), (r) => LT(num(r, 'sinceLaunchTrades'), 15)],
    ['腿前有成交（任何额度）', (r) => r.g && GE(r.g.preN, 1), (r) => r.g && r.g.preN === 0],
    ['腿前钱包数 ≥5', (r) => r.g && GE(r.g.preWallets, 5), (r) => r.g && LT(r.g.preWallets, 5)],
]) console.log(`      ${name.padEnd(16)} ${two((r) => P(r) && hit(r))}｜反过来 ${two((r) => P(r) && miss(r))}`);
console.log('  ■ 改用「大单 ∧ 捆绑买家实体数 ≥ N 才拦」（现成键 bundledEffBuyers300；看能否不动腿前数据就放过薄票）');
for (const N of [6, 8, 10, 12, 15]) {
    const K = (r) => GE(num(r, 'bundledEffBuyers300'), N);
    console.log(`      N=${String(N).padStart(2)}：放行 ${two((r) => P(r) && !K(r))}｜整族 ${two((r) => !P(r) || !K(r))}`);
}

console.log('\n━━ 六、单条件阈值扫描（大单命中里：放行组 P ∧ E，备查）');
const COND = [
    ['腿前最急 10 秒跌幅 <', (r, x) => r.g && LT(r.g.preD10, x), [3, 5, 8, 10, 15]],
    ['腿前最大回撤 <', (r, x) => r.g && LT(r.g.preDD, x), [5, 10, 15, 20, 30]],
    ['进腿回撤（腿前高→腿起点）<', (r, x) => r.g && LT(r.g.intoLeg, x), [10, 15, 20, 30]],
    ['腿前成交额 ≥ B', (r, x) => r.g && GE(r.g.preVol, x), [0.001, 0.5, 1]],
    ['腿前笔数 ≥', (r, x) => r.g && GE(r.g.preN, x), [1, 5, 8]],
    ['腿内回撤 <', (r, x) => r.g && LT(r.g.legPullback, x), [1, 3]],
    ['腿龄 ≥ 秒', (r, x) => GE(num(r, 'riseLegSec'), x), [60, 120, 180]],
];
for (const [name, fn, xs] of COND) {
    console.log(`  ■ ${name}`);
    for (const x of xs) console.log(`      ${String(x).padStart(6)}  放行 ${two((r) => P(r) && fn(r, x))}｜仍拦 ${two((r) => P(r) && !fn(r, x))}`);
}
