'use strict';
// T290 两臂对比（182；只读）：node scripts/tmp-t290-ab-compare.cjs <基线实验id> <对拍实验id> [<基线2> <对拍2> …]
//   每对：成交票 / 净额 / ROI / 胜率 / 大亏(≤−10%) / 大赢(≥+50%)（全体 + 持续上涨·弱庄桶）→ 逐票差异（对拍新增 / 对拍少了 / 两边都成交但盈亏或卖腿序列不同）
//   → 差异票两边的成交买信号帧（时刻 / 腿 / 类型 / 起点切 / 终点切 / 腿龄 / 拉升时长）与卖腿序列；标出「放行臂命中」= 买点帧 起点切 ≥85 ∧ 终点切 ≥85。
//   多对时末尾打印合计。盈亏口径：trades(success) 按 token 聚合 Σ卖得 − Σ买入（BNB）。
const path = require('path');
const ROOT = process.env.RICHER_ROOT || process.cwd();
require(path.join(ROOT, 'node_modules/dotenv')).config({ path: path.join(ROOT, 'config/.env') });
const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
const db = dbManager.getClient();
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const VERBOSE = process.argv.includes('--all');
if (args.length < 2 || args.length % 2 !== 0) { console.error('用法：node scripts/tmp-t290-ab-compare.cjs <基线实验id> <对拍实验id> [<基线2> <对拍2> …] [--all]'); process.exit(2); }
const lower = (s) => String(s || '').toLowerCase();
const num = (v) => { const x = Number(v); return Number.isFinite(x) ? x : null; };
const f4 = (x) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(4) : '—');
const pct = (x, d = 1) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + (x * 100).toFixed(d) + '%' : '—');
const LEG = (s) => { s = String(s || '?'); const m = /^(断流止损|尖刺上涨|下跌止损A地板|下跌止损A|下跌止损B|下跌止损F|硬止损|毕业止盈|收益100%止盈|做市形态破位|捆绑拉盘|弱庄时间|弱庄上涨)/.exec(s); return m ? m[1] : s.slice(0, 6); };
const STEADY = new Set(['steady_trend_climb', 'suspected_weak_zhuang']);
async function pageAll(q, size) {
    const out = []; let cur = null;
    for (;;) {   // keyset 翻页（select 必须带 id）
        let c = q().order('id', { ascending: true }).limit(size); if (cur) c = c.gt('id', cur);
        const r = await c; if (r.error) throw new Error(r.error.message);
        out.push(...(r.data || [])); if (!r.data || r.data.length < size) break; cur = r.data[r.data.length - 1].id;
    }
    return out;
}
async function load(exp) {
    const trades = await pageAll(() => db.from('trades').select('id,token_address,token_symbol,trade_direction,input_amount,output_amount,created_at,success').eq('experiment_id', exp), 1000);
    const buys = await pageAll(() => db.from('strategy_signals').select('id,token_address,token_symbol,action,signal_type,executed,created_at,metadata').eq('experiment_id', exp).eq('action', 'buy').eq('executed', true), 1000);
    const sells = await pageAll(() => db.from('strategy_signals').select('id,token_address,action,executed,created_at,metadata').eq('experiment_id', exp).eq('action', 'sell').eq('executed', true), 1000);
    const by = new Map();
    const tok = (a, sym) => { if (!by.has(a)) by.set(a, { sym: sym || '', buy: 0, out: 0, legs: [], frame: null }); return by.get(a); };
    for (const t of trades) {
        if (t.success !== true && t.success !== 'true') continue;
        const a = lower(t.token_address); const o = tok(a, t.token_symbol);
        if (t.trade_direction === 'buy') o.buy += Number(t.input_amount);
        else if (t.trade_direction === 'sell') o.out += Number(t.output_amount);
    }
    buys.sort((x, y) => String(x.created_at).localeCompare(String(y.created_at)) || String(x.id).localeCompare(String(y.id)));
    for (const s of buys) {
        const a = lower(s.token_address); const o = tok(a, s.token_symbol); if (o.frame) continue;
        const md = s.metadata || {}; const tf = md.trendFactors || {};
        o.frame = { at: String(s.created_at).slice(0, 19), leg: String((md.signalGate && md.signalGate.legId) || '?'), name: String(md.strategyName || ''), type: (md.pointType && md.pointType.type) || '?',
            tc: num(tf.riseConcentrationPct), te: num(tf.riseConcentrationEndPct), legSec: num(tf.riseLegSec), surge: num(tf.surgeStartSec), ampl: num(tf.riseLegAmplPct), price: md.price };
        o.type = o.frame.type;
    }
    sells.sort((x, y) => String(x.created_at).localeCompare(String(y.created_at)) || String(x.id).localeCompare(String(y.id)));
    for (const s of sells) {
        const a = lower(s.token_address); const o = tok(a); const md = s.metadata || {};
        o.legs.push(`${LEG(md.strategyName)}${Number.isFinite(md.profitPercent) ? '(' + (md.profitPercent >= 0 ? '+' : '') + md.profitPercent.toFixed(0) + '%)' : ''}`);
    }
    for (const [k, o] of [...by.entries()]) if (o.buy <= 0) by.delete(k);
    return by;
}
const pnl = (o) => o.out - o.buy;
function stat(m, filt) {
    const a = [...m.values()].filter(filt || (() => true));
    const p = a.reduce((s, o) => s + pnl(o), 0), b = a.reduce((s, o) => s + o.buy, 0);
    return { n: a.length, p, b, roi: b > 0 ? p / b : NaN, win: a.filter((o) => pnl(o) > 1e-9).length, big: a.filter((o) => o.buy > 0 && pnl(o) / o.buy <= -0.10).length, bigWin: a.filter((o) => o.buy > 0 && pnl(o) / o.buy >= 0.50).length };
}
const line = (tag, s) => `${tag.padEnd(10)} ${String(s.n).padStart(3)} 票｜净额 ${f4(s.p).padStart(9)} B｜买入 ${s.b.toFixed(2).padStart(6)} B｜ROI ${pct(s.roi, 2).padStart(8)}｜胜 ${s.win}/${s.n}｜大亏 ${s.big}｜大赢 ${s.bigWin}`;
const frameStr = (o) => o && o.frame ? `${o.frame.at}｜${o.frame.leg}｜${o.frame.type}｜起点切 ${o.frame.tc === null ? '—' : o.frame.tc} 终点切 ${o.frame.te === null ? '—' : o.frame.te}｜腿龄 ${o.frame.legSec === null ? '—' : o.frame.legSec}s 拉升 ${o.frame.surge === null ? '—' : o.frame.surge}s 腿幅 ${o.frame.ampl === null ? '—' : o.frame.ampl}%` : '（无成交买信号）';
const side = (o) => o ? `${pct(o.buy > 0 ? pnl(o) / o.buy : NaN).padStart(8)}｜${o.legs.join(' → ') || '(未平仓)'}` : '（未成交）';
const hit = (o) => !!(o && o.frame && o.frame.tc !== null && o.frame.te !== null && o.frame.tc >= 85 && o.frame.te >= 85);
(async () => {
    const tot = { A: { n: 0, p: 0, b: 0, win: 0, big: 0, bigWin: 0 }, B: { n: 0, p: 0, b: 0, win: 0, big: 0, bigWin: 0 }, added: [], removed: [], changed: [] };
    let k = 0;
    for (let i = 0; i < args.length; i += 2) {
        const [BASE, AB] = [args[i], args[i + 1]]; k++;
        const A = await load(BASE), B = await load(AB);
        console.log(`\n════ 第 ${k} 对：基线 ${BASE.slice(0, 8)} vs 对拍 ${AB.slice(0, 8)} ════`);
        console.log(line('基线·全体', stat(A))); console.log(line('对拍·全体', stat(B)));
        console.log(line('基线·上涨+弱庄', stat(A, (o) => STEADY.has(o.type)))); console.log(line('对拍·上涨+弱庄', stat(B, (o) => STEADY.has(o.type))));
        const sa = stat(A), sb = stat(B);
        console.log(`Δ（对拍 − 基线）：票 ${sb.n - sa.n >= 0 ? '+' : ''}${sb.n - sa.n}｜净额 ${f4(sb.p - sa.p)} B｜ROI ${Number.isNaN(sa.roi) || Number.isNaN(sb.roi) ? '—' : ((sb.roi - sa.roi) * 100).toFixed(2) + 'pt'}`);
        const rows = []; let same = 0; const add = [], rem = [], chg = [];
        for (const a of new Set([...A.keys(), ...B.keys()])) {
            const x = A.get(a), y = B.get(a);
            const sameTok = x && y && Math.abs(pnl(x) - pnl(y)) < 1e-9 && x.legs.join('|') === y.legs.join('|') && x.frame && y.frame && x.frame.at === y.frame.at;
            if (sameTok) { same++; continue; }
            const r = { a, sym: (x || y).sym, x, y, d: pnl(y || { out: 0, buy: 0 }) - pnl(x || { out: 0, buy: 0 }) };
            rows.push(r); if (!x) add.push(r); else if (!y) rem.push(r); else chg.push(r);
        }
        rows.sort((u, v) => v.d - u.d);
        console.log(`逐票：完全相同 ${same}｜对拍新增 ${add.length}｜对拍少了 ${rem.length}｜两边都成交但买点/盈亏/卖腿序列不同 ${chg.length}`);
        if (VERBOSE) for (const a of A.keys()) { const x = A.get(a), y = B.get(a); if (y && Math.abs(pnl(x) - pnl(y)) < 1e-9 && x.legs.join('|') === y.legs.join('|')) console.log(`  = ${String(x.sym).padEnd(14)} ${a.slice(0, 8)}…${a.slice(-4)} ${pct(x.buy > 0 ? pnl(x) / x.buy : NaN).padStart(8)}`); }
        const print = (r, tag) => {
            console.log(`  ${tag} ${String(r.sym).padEnd(14)} ${r.a.slice(0, 8)}…${r.a.slice(-4)}｜Δ ${f4(r.d)}${hit(r.y) ? '｜★放行臂命中（对拍买点帧 起点切 ≥85 ∧ 终点切 ≥85）' : ''}`);
            console.log(`       基线：${side(r.x)}`); if (r.x) console.log(`             ${frameStr(r.x)}`);
            console.log(`       对拍：${side(r.y)}`); if (r.y) console.log(`             ${frameStr(r.y)}`);
        };
        for (const r of add) print(r, '＋');
        for (const r of chg) print(r, r.d >= 0 ? '▲' : '▼');
        for (const r of rem) print(r, '－');
        const hs = [...add, ...chg].filter((r) => hit(r.y));
        const hsStat = { n: hs.length, p: hs.reduce((s, r) => s + pnl(r.y), 0), b: hs.reduce((s, r) => s + r.y.buy, 0), win: hs.filter((r) => pnl(r.y) > 1e-9).length };
        console.log(`放行臂命中（对拍买点帧 起点切 ≥85 ∧ 终点切 ≥85）：${hs.length} 张｜Σ ${f4(hsStat.p)} B｜胜 ${hsStat.win}/${hs.length}`);
        for (const key of ['A', 'B']) { const s = key === 'A' ? sa : sb; const t = tot[key]; t.n += s.n; t.p += s.p; t.b += s.b; t.win += s.win; t.big += s.big; t.bigWin += s.bigWin; }
        tot.added.push(...add); tot.removed.push(...rem); tot.changed.push(...chg);
    }
    if (k > 1) {
        const a = tot.A, b = tot.B;
        console.log(`\n════ 合计（${k} 对）════`);
        console.log(`基线：${a.n} 票｜净额 ${f4(a.p)} B｜ROI ${pct(a.b > 0 ? a.p / a.b : NaN, 2)}｜胜 ${a.win}｜大亏 ${a.big}｜大赢 ${a.bigWin}`);
        console.log(`对拍：${b.n} 票｜净额 ${f4(b.p)} B｜ROI ${pct(b.b > 0 ? b.p / b.b : NaN, 2)}｜胜 ${b.win}｜大亏 ${b.big}｜大赢 ${b.bigWin}`);
        console.log(`Δ：票 ${b.n - a.n >= 0 ? '+' : ''}${b.n - a.n}｜净额 ${f4(b.p - a.p)} B｜ROI ${((b.p / b.b - a.p / a.b) * 100).toFixed(2)}pt｜对拍新增 ${tot.added.length}｜对拍少了 ${tot.removed.length}｜买点/盈亏变化 ${tot.changed.length}`);
        const sum = (arr, side) => arr.reduce((s, r) => s + pnl(r[side] || { out: 0, buy: 0 }), 0);
        console.log(`Δ 拆解：新增票 Σ ${f4(sum(tot.added, 'y'))} B｜少了的票 Σ ${f4(-sum(tot.removed, 'x'))} B｜变化票 ΔΣ ${f4(sum(tot.changed, 'y') - sum(tot.changed, 'x'))} B`);
    }
    process.exit(0);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
