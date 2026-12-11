// 66：mm_pulse_leg 要不要再加一个「上涨幅度」条件（T313 续十八 续二，2026-12-11 用户「mm_pulse_leg 需要再看一下上涨的幅度吗？」）。
//   在 mm_pulse_leg 命中回合内部，按各种「幅度」切分：放行组（放出来）vs 仍拦组；两窗放行组收益率为正、仍拦组为负才算成立。
//   幅度分两类：① 腿本身的涨幅（这一跳涨了多少）② 买点前 N 秒的涨幅（买点那一刻还在不在急涨）。全部静态切分，只定方向。
//   用法：MM_AUDIT_DIR=<目录> node scripts/mm-gate-audit/66-pulse-leg-amplitude.js [--detail]
const { WINNAME, DATA } = require('./lib.js');
const { stat } = require('./60-winrate-roi.js');
const MM = 'market_maker_regular_pit';
const R = {};
for (const w of ['coll', 'w1', 'w2']) R[w] = DATA[w].filter((r) => r.exec && Number.isFinite(r.pnl) && r.type === MM);
const bh = (w) => R[w].filter((r) => r.tf.riseConcentrationPct >= 98);
const wr = (x) => Number.isFinite(x) ? x.toFixed(1) + '%' : '-', roi = (x) => Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(1) + '%' : '-';
const cell = (s) => `${String(s.n).padStart(2)} 回合 ${wr(s.wr).padStart(6)} ${roi(s.roi).padStart(7)} Σ${s.pnl.toFixed(4).padStart(8)}`;
const KEYS = { riseLegAmplPct: '腿本身的涨幅 %（这一跳涨了多少）', chg3Pct: '买点前 3 秒涨幅 %', chg5Pct: '买点前 5 秒涨幅 %', chg10Pct: '买点前 10 秒涨幅 %', currentVsLaunchPct: '较发行价涨幅 %' };
const THS = { riseLegAmplPct: [15, 20, 25, 30, 40, 50], chg3Pct: [5, 10, 15, 20], chg5Pct: [8, 12, 16, 20], chg10Pct: [15, 20, 25, 30], currentVsLaunchPct: [100, 120, 150, 200] };
console.log(`mm_pulse_leg 命中回合：${['coll', 'w1', 'w2'].map((w) => `${WINNAME[w]} ${bh(w).length}`).join('｜')}`);
const good = [];
for (const [k, name] of Object.entries(KEYS)) {
    console.log(`\n━━ ${name}｜命中内部切分（放行 = 该侧放出来；另一侧仍拦）`);
    for (const t of THS[k]) for (const dir of ['below', 'above']) {
        const pass = (r) => { const v = r.tf[k]; return typeof v === 'number' && Number.isFinite(v) && (dir === 'below' ? v < t : v >= t); };
        const S = {}, H = {}, W = {};
        for (const w of ['coll', 'w1', 'w2']) {
            S[w] = stat(bh(w).filter(pass).map((r) => r)); H[w] = stat(bh(w).filter((r) => !pass(r)));
            W[w] = stat(DATA[w].filter((r) => r.exec && Number.isFinite(r.pnl) && !(r.type === MM && r.tf.riseConcentrationPct >= 98 && !pass(r))));
        }
        if (S.w1.n + S.w2.n === 0) continue;
        const ok = S.w1.n >= 2 && S.w2.n >= 3 && S.w1.roi > 0 && S.w2.roi > 0 && H.w1.roi < 0 && H.w2.roi < 0;
        if (ok) good.push({ k, t, dir, S, H, W });
        console.log(`  ${dir === 'below' ? '<' : '≥'} ${String(t).padStart(4)} 放行｜coll ${cell(S.coll)}｜w1 ${cell(S.w1)}｜w2 ${cell(S.w2)}｜仍拦 w1 ${cell(H.w1)} / w2 ${cell(H.w2)}｜整窗（回合口径）拿掉仍拦后 w1 ${W.w1.n} 回合 ${wr(W.w1.wr)} ${roi(W.w1.roi)} / w2 ${W.w2.n} 回合 ${wr(W.w2.wr)} ${roi(W.w2.roi)}${ok ? '  ✓' : ''}`);
    }
}
for (const w of ['w1', 'w2']) { const a = stat(DATA[w].filter((r) => r.exec && Number.isFinite(r.pnl) && !(r.type === MM && r.tf.riseConcentrationPct >= 98))); console.log(`\n参照 mm_pulse_leg 全拦：整窗 ${WINNAME[w]} ${a.n} 回合 ${wr(a.wr)} ${roi(a.roi)}`); }
console.log(`两窗同时成立的切分：${good.length} 条`);
if (process.argv.includes('--detail')) {
    const rows = []; for (const w of ['coll', 'w1', 'w2']) for (const r of bh(w)) rows.push({ w, r });
    console.log('\n命中回合按买点前 3 秒涨幅升序（「放行」= 前 3 秒 <10%）：');
    for (const { w, r } of rows.sort((a, b) => a.r.tf.chg3Pct - b.r.tf.chg3Pct)) console.log(`  ${r.tf.chg3Pct < 10 ? '放行' : ' 拦 '}｜${WINNAME[w].padEnd(4)}｜${r.sym}｜${r.a}｜前3秒 ${r.tf.chg3Pct}%｜前5秒 ${r.tf.chg5Pct}%｜腿幅 ${r.tf.riseLegAmplPct}%｜腿龄 ${r.tf.riseLegSec}s｜回合收益率 ${roi(r.pnl / 0.2 * 100)}`);
}
