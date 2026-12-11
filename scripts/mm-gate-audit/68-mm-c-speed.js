// 68：普通做市币已成交回合上，「同块成对买入占比 ≥92%」（候选 C 臂 mm_pure_pair_share）与「涨得多快」的关系——T313 续十九
//   2026-12-11 用户「同块 ≥2 钱包一起买的占累计买额 ≥92% 我认为这一个门控，其实也是控制拉盘过快的。目测起来，被挡住的票从区块角度看，价格上涨太快了」。
//   在**未加任何新臂的基线**审计产物上核对：C 命中 vs 未命中各角度的涨速读数，以及 C 与另两条臂的重叠（只有 C 拦的回合 F / B 都看不到）。
//   C = bundle2WalletBnbSharePct >= 92（mm_pure_pair_share）；F = tradedBlkChg10Pct >= 50（mm_fast_block_pull）；B = riseConcentrationPct >= 98（mm_pulse_leg）。
// 用法：node scripts/mm-gate-audit/68-mm-c-speed.js   （数据目录缺省 logs/mm-audit-20261210 = 未加任何新臂的新三窗基线；换目录用环境变量 MM_AUDIT_DIR）
//   ⚠区块原料是「时刻截」口径（blib 只留 as-of 行，首版产物没有该标记 → 这里直接读 gz）——只用来算「自首笔」的整段读数，不看末块。
//   ⚠读的是 fire 因子表（买点对到 fire tick，asis 口径）；「自首笔平均每块涨幅 / 涨速」= 自首笔到买点的整段涨幅 ÷ 块数 / ÷ 秒数。
'use strict';
process.env.MM_AUDIT_DIR = '/Users/nobody1/Desktop/Codes/richer-js/logs/mm-audit-20261210';
const { DATA, WINNAME, AUDIT_DIR } = require('./lib.js');

const { stat } = require('./60-winrate-roi.js');
const MM = 'market_maker_regular_pit';
// 旧基线的区块原料（blib 只留 as-of 行，旧产物没有该标记 → 直接读 gz）；时刻截口径：只用来算「自首笔」的整段读数，不看末块
const OLD = new Map();
for (const w of ['coll', 'w1', 'w2']) { const t = require('zlib').gunzipSync(require('fs').readFileSync(require('path').join(AUDIT_DIR, `blocks-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean); for (const l of t) { const b = JSON.parse(l); OLD.set(b.id, b); } }
const num = (r, k) => { const v = r.tf && r.tf[k]; return typeof v === 'number' && Number.isFinite(v) ? v : null; };
const C = (r) => num(r, 'bundle2WalletBnbSharePct') >= 92;
const F = (r) => num(r, 'tradedBlkChg10Pct') >= 50;
const B = (r) => num(r, 'riseConcentrationPct') >= 98;
const wr = (x) => x.toFixed(1) + '%', roi = (x) => (x >= 0 ? '+' : '') + x.toFixed(1) + '%';
const med = (a) => { const b = a.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((x, y) => x - y); return b.length ? b[b.length >> 1] : NaN; };
const q = (a, p) => { const b = a.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((x, y) => x - y); return b.length ? b[Math.min(b.length - 1, Math.floor(p * b.length))] : NaN; };
for (const w of ['coll', 'w1', 'w2']) {
  const mm = DATA[w].filter((r) => r.exec && Number.isFinite(r.pnl) && r.type === MM);
  const feats = (r) => { const b = OLD.get(r.id); const Bl = b ? b.blocks : null; const f = {}; if (Bl && Bl.length >= 2) { const rises = []; for (let i = 1; i < Bl.length; i++) rises.push((Bl[i][3] / Bl[i - 1][3] - 1) * 100); f.perBlk = ((Bl[Bl.length - 1][3] / Bl[0][2] - 1) * 100) / Bl.length; f.maxBlk = Math.max(...rises); f.age = (b.cutMs - Bl[0][1]) / 1000; f.perSec = f.age > 0 ? ((Bl[Bl.length - 1][3] / Bl[0][2] - 1) * 100) / f.age : null; f.nBlk = Bl.length; } f.chg10 = num(r, 'tradedBlkChg10Pct'); f.chg5 = num(r, 'tradedBlkChg5Pct'); f.chg3 = num(r, 'chg3Pct'); f.share = num(r, 'bundle2WalletBnbSharePct'); return f; };
  for (const [name, grp] of [['C 命中（占比 >=92）', mm.filter(C)], ['C 未命中', mm.filter((r) => !C(r))]]) {
    const s = stat(grp); const fs = grp.map(feats);
    const f1 = (k) => `中位 ${isNaN(med(fs.map((x) => x[k]))) ? '-' : med(fs.map((x) => x[k])).toFixed(1)}｜p75 ${isNaN(q(fs.map((x) => x[k]), 0.75)) ? '-' : q(fs.map((x) => x[k]), 0.75).toFixed(1)}`;
    console.log(`${WINNAME[w].padEnd(4)} ${name.padEnd(16)} ${String(s.n).padStart(3)} 回合｜胜率 ${wr(s.wr).padStart(6)} 收益率 ${roi(s.roi).padStart(7)}｜同块占比 ${f1('share')}｜近 10 块涨幅% ${f1('chg10')}（可得 ${fs.filter((x) => typeof x.chg10 === 'number').length}）｜自首笔平均每块涨幅% ${f1('perBlk')}｜自首笔平均涨速 %/s ${f1('perSec')}｜全程最大单块涨幅% ${f1('maxBlk')}｜票龄 s ${f1('age')}`);
  }
  const c = mm.filter(C);
  console.log(`      C 命中里：也被 F 拦 ${c.filter(F).length}｜也被 B 拦 ${c.filter(B).length}｜F ∨ B 都不拦（只有 C 拦）${c.filter((r) => !F(r) && !B(r)).length}（这些回合 Σ ${c.filter((r) => !F(r) && !B(r)).reduce((s, r) => s + r.pnl, 0).toFixed(4)} B，盈 ${c.filter((r) => !F(r) && !B(r) && r.pnl > 0).length}）｜近 10 块涨幅 ≥50 的 ${c.filter(F).length} / 可得 ${c.filter((r) => num(r, 'tradedBlkChg10Pct') !== null).length}`);
}
