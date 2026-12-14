#!/usr/bin/env node
/**
 * 课题二深化：smart_hold + famous_hold 联合「大持仓已基本卖出时释放」研究（182 跑，只读）。
 *
 * 捞出五个基线实验（w1~w4 + gd190）中所有被 `famous_hold` 或 `smart_hold` 拦截的 SELL 信号，
 * 区分：
 *   - 仅 famous_hold 拦（aloneF）
 *   - 仅 smart_hold 拦（aloneS）
 *   - famous_hold + smart_hold 双拦且无其它门拦（aloneFS）
 *   - 还有其它门同拦（coOther）
 * 对每条信号，as-of 精确触发句计算：
 *   - famous 群体大持仓剩余比 R_fam（峰值成本 ≥ 0.09 / 0.2 B）
 *   - smart 群体大持仓剩余比 R_smart（峰值成本 ≥ 0.05 / 0.1 / 0.2 B）
 *   - famous ∪ smart 联合大持仓剩余比 R_both（峰值成本 ≥ 0.1 / 0.2 B）
 * 并算反事实 Δ(BNB)（此刻全卖 vs 实际），按窗口与分桶输出汇总。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./lib.cjs');

// 加载 smartmoney 名单（与 FA loadSmartMoneyWallets 同源：config/rosters/smartmoney-accum.json 的 sources.smartmoney）
const smRaw = JSON.parse(fs.readFileSync(path.join(L.ROOT, 'config', 'rosters', 'smartmoney-accum.json'), 'utf8'));
const SMART = new Set(Object.keys((smRaw.sources && smRaw.sources.smartmoney) || {}).map((w) => String(w).toLowerCase()));
const BOTH = new Set([...L.FAMOUS, ...SMART]);

function buildExtTimeline(a, rows) {
    const T = [];
    for (const r of rows) { const k = L.normTick(r); if (k.bn >= L.DUST) T.push(k); }
    T.sort(L.chainCmp);
    const rel = [], fam = new Map(), sm = new Map(), both = new Map();
    for (let i = 0; i < T.length; i++) {
        const k = T[i];
        if (k.ok) rel.push({ t: k.t, p: k.p, i });
        const ev = { i, t: k.t, buy: k.buy, tk: k.tk, bn: k.bn, p: k.p };
        if (L.FAMOUS.has(k.w)) { let e = fam.get(k.w); if (!e) { e = []; fam.set(k.w, e); } e.push(ev); }
        if (SMART.has(k.w)) { let e = sm.get(k.w); if (!e) { e = []; sm.set(k.w, e); } e.push(ev); }
        if (BOTH.has(k.w)) { let e = both.get(k.w); if (!e) { e = []; both.set(k.w, e); } e.push(ev); }
    }
    return { a, T, rel, fam, sm, both };
}

function groupStateAt(map, k, lines) {
    const states = [];
    for (const [w, evts] of map) {
        const st = L.walletStateAtIdx(evts, k);
        if (!st || !(st.buyTk > 0)) continue;
        states.push({ w, ...st });
    }
    const out = {};
    for (const line of lines) out[String(line)] = L.groupUnwind(states, line);
    return out;
}

(async () => {
    const db = L.getDb();
    console.log(`[init] FAMOUS=${L.FAMOUS.size} SMART=${SMART.size} UNION=${BOTH.size}`);
    const exps = {};
    const need = new Set();
    const blockedByExp = {};
    for (const [win, id] of Object.entries(L.BASELINES)) {
        const exp = (await db.from('experiments').select('experiment_name,config').eq('id', id).maybeSingle()).data;
        const trades = await L.fetchAll((c) => c.from('trades').select('*').eq('experiment_id', id));
        const sellSigs = await L.fetchAll((c) => c.from('strategy_signals').select('id,token_address,token_symbol,created_at,executed,metadata').eq('experiment_id', id).eq('signal_type', 'SELL'));
        const bl = [];
        for (const s of sellSigs) {
            const rows = (((s.metadata || {}).sellGateLayer || {}).rows) || [];
            const fh = rows.find((g) => g.id === 'famous_hold' && g.blocked);
            const sh = rows.find((g) => g.id === 'smart_hold' && g.blocked);
            if (!fh && !sh) continue;
            bl.push({ s, fh: !!fh, sh: !!sh, others: rows.filter((g) => g.blocked && g.id !== 'famous_hold' && g.id !== 'smart_hold').map((g) => g.id) });
            need.add(String(s.token_address).toLowerCase());
        }
        exps[win] = { id, exp, trades };
        blockedByExp[win] = bl;
        console.log(`[load] ${win} 拦截信号 ${bl.length}（仅F=${bl.filter((x) => x.fh && !x.sh && !x.others.length).length} / 仅S=${bl.filter((x) => !x.fh && x.sh && !x.others.length).length} / 仅F+S=${bl.filter((x) => x.fh && x.sh && !x.others.length).length} / 含他门=${bl.filter((x) => x.others.length).length}）`);
    }

    // 加载 ticks（四窗缓存）
    const tl = new Map();
    for (const win of Object.keys(L.WINDOWS)) {
        const { by } = await L.loadWindowRows(win, (a) => need.has(a));
        for (const [a, rows] of by) tl.set(a, buildExtTimeline(a, rows));
    }
    console.log(`[ticks] 需要票 ${need.size}，命中 ${tl.size}`);

    const out = [];
    for (const [win, x] of Object.entries(exps)) {
        const okT = x.trades.filter(L.engineOk);
        const byTok = new Map();
        for (const item of blockedByExp[win]) {
            const a = String(item.s.token_address).toLowerCase();
            if (!byTok.has(a)) byTok.set(a, []);
            byTok.get(a).push(item);
        }
        for (const [a, items] of byTok) {
            items.sort((p, q) => Date.parse(p.s.created_at) - Date.parse(q.s.created_at));
            const trades = okT.filter((t) => String(t.token_address).toLowerCase() === a).sort((p, q) => Date.parse(p.created_at) - Date.parse(q.created_at));
            const t = tl.get(a);
            if (!t || !t.T.length) continue;
            let held = 0, idx = 0;
            for (const item of items) {
                const s = item.s, m = s.metadata || {};
                const T = Date.parse(s.created_at);
                while (idx < trades.length && Date.parse(trades[idx].created_at) < T) { const tr = trades[idx++]; held += L.isBuyTrade(tr) ? Number(tr.output_amount || 0) : -Number(tr.input_amount || 0); }
                if (!(m.price > 0) || !(held > 0)) continue;
                // 价口径定位触发句
                let bestP = null, kPre = -1;
                for (let i = 0; i < t.T.length; i++) {
                    const q = t.T[i];
                    if (q.t < T) { kPre = i; continue; }
                    if (q.t >= T + 1000) break;
                    if (q.usd != null) { const d = Math.abs(q.usd / m.price - 1); if (!bestP || d < bestP.d) bestP = { i, d }; }
                }
                const k = (bestP && bestP.d <= 0.02) ? bestP.i : (bestP ? bestP.i : kPre);
                if (k < 0) continue;
                const fire = t.T[k];
                const P = fire.ok ? fire.p : L.lastRelAt(t, fire.t);
                const after = trades.filter((tr) => Date.parse(tr.created_at) >= T && !L.isBuyTrade(tr));
                const tokAfter = after.reduce((sum, z) => sum + Number(z.input_amount || 0), 0);
                const bnbAfter = after.reduce((sum, z) => sum + Number(z.output_amount || 0), 0);
                const last = t.rel.length ? t.rel[t.rel.length - 1] : null;
                const lastRatio = last && P ? last.p / P : 1;
                const vwapAfter = tokAfter > 0 ? bnbAfter / tokAfter : null;
                const r = vwapAfter != null ? vwapAfter / m.price : lastRatio;
                const d = held * m.price - bnbAfter - Math.max(0, held - tokAfter) * m.price * lastRatio;
                const kind = item.others.length ? 'coOther' : (item.fh && item.sh ? 'aloneFS' : (item.fh ? 'aloneF' : 'aloneS'));
                // smart 钱包在触发句之前的全部成交（转写单测案源帧用）
                const smartEvts = [];
                if (process.env.FQS_DUMP_SMART) {
                    for (const [w4, evts] of t.sm) { for (const e of evts) { if (e.i > k) break; smartEvts.push({ w: w4.slice(0, 8), dt: Math.round((e.t - T) / 1000), buy: e.buy, bn: L.r6(e.bn), tk: L.r3(e.tk / 1e6) }); } }
                    smartEvts.sort((x, y) => y.dt - x.dt);
                }
                out.push({
                    win, a, sym: s.token_symbol, T, leg: m.strategyName || m.strategyId, profit: m.profitPercent, kind, r, d, smartEvts,
                    gF: groupStateAt(t.fam, k, [0.09, 0.2]),
                    gS: groupStateAt(t.sm, k, [0.05, 0.1, 0.2]),
                    gB: groupStateAt(t.both, k, [0.1, 0.2]),
                });
            }
        }
    }

    // 去重：金狗 190 集合与 w2 / w3 时间窗重叠——同票同时刻同腿的信号只算一次（保留时间窗那条）
    {
        const seen = new Set(), kept = [];
        for (const x of [...out].sort((p, q) => (p.win === 'gd190') - (q.win === 'gd190'))) { const k = `${x.a}|${x.T}|${x.leg}`; if (seen.has(k)) continue; seen.add(k); kept.push(x); }
        console.log(`[去重] ${out.length} → ${kept.length} 条（金狗 190 与 w2 / w3 重叠的同票同时刻同腿信号已合并）`);
        out.length = 0; out.push(...kept);
    }
    const WINS = ['w1', 'w2', 'w3', 'w4', 'gd190'];
    const sum = (arr, f) => arr.reduce((s, x) => s + (f(x) || 0), 0);
    const fx = (x, d, w) => (x == null || !Number.isFinite(x) ? '—'.padStart(w) : x.toFixed(d).padStart(w));
    const show = (label, arr) => {
        if (!arr.length) return console.log(`${label.padEnd(36)}    0条`);
        const rr = arr.filter((x) => x.r != null);
        const byW = WINS.map((w) => { const z = arr.filter((x) => x.win === w); return `${w}:${z.length}/${L.sgn(sum(z, (q) => q.d), 2)}`; }).join(' ');
        console.log(`${label.padEnd(36)} ${String(arr.length).padStart(4)}条 ${String(new Set(arr.map((x) => x.win + x.a)).size).padStart(3)}票｜r中位${fx(L.median(rr.map((x) => x.r)), 2, 5)}｜r<1 ${String(rr.filter((x) => x.r < 1).length).padStart(3)}/${rr.length}｜ΣΔ ${L.sgn(sum(arr, (x) => x.d)).padStart(8)}｜${byW}`);
    };

    console.log('\n== A. 仅 smart_hold 独拦（aloneS）：按 smart 大持仓剩余比 R_smart（线 0.1B）分桶 ==');
    const aS = out.filter((x) => x.kind === 'aloneS');
    show('aloneS · 无大持仓(n=0)', aS.filter((x) => x.gS['0.1'].n === 0));
    show('aloneS · 基本卖完 R≤0.2', aS.filter((x) => x.gS['0.1'].n > 0 && x.gS['0.1'].R <= 0.2));
    show('aloneS · 卖一半 R0.2~0.5', aS.filter((x) => x.gS['0.1'].n > 0 && x.gS['0.1'].R > 0.2 && x.gS['0.1'].R <= 0.5));
    show('aloneS · 没怎么卖 R>0.5', aS.filter((x) => x.gS['0.1'].n > 0 && x.gS['0.1'].R > 0.5));

    console.log('-- A2. 仅 smart_hold 独拦：换大持仓线（敏感性）——各线下 R≤0.2 / R 0.2~0.5 / R>0.5 / 无大持仓');
    for (const line of ['0.05', '0.1', '0.2']) {
        for (const [name, pred] of [['R≤0.2', (g) => g.n > 0 && g.R <= 0.2], ['R0.2~0.5', (g) => g.n > 0 && g.R > 0.2 && g.R <= 0.5], ['R>0.5', (g) => g.n > 0 && g.R > 0.5], ['无大持仓', (g) => g.n === 0]]) show(`  线 ${line} ${name}`, aS.filter((x) => pred(x.gS[line])));
    }
    if (process.env.FQS_DUMP_SMART) {
        console.log('-- A4. R(0.1B)≤0.2 六条的 smart 钱包成交转写（dt=距被拦信号秒数；tk=百万 token；bn=BNB）');
        for (const x of aS.filter((q) => q.gS['0.1'].n > 0 && q.gS['0.1'].R <= 0.2)) console.log(`  ◆ ${x.win} ${x.sym} R=${x.gS['0.1'].R}\n     ` + JSON.stringify(x.smartEvts));
    }
    console.log('-- A3. 仅 smart_hold 独拦 · R(0.1B)≤0.2 逐条明细');
    for (const x of aS.filter((q) => q.gS['0.1'].n > 0 && q.gS['0.1'].R <= 0.2)) console.log(`  ${x.win} ${(x.sym || '').padEnd(12)} ${new Date(x.T).toISOString().slice(5, 19)} ${(x.leg || '').slice(0, 14)} 浮盈 ${x.profit.toFixed(1)}% | R=${x.gS['0.1'].R.toFixed(3)} 大持仓钱包 ${x.gS['0.1'].n} 峰值成本 ${x.gS['0.1'].peakCostSum.toFixed(3)}B 此刻持仓成本 ${x.gS['0.1'].posCostSum.toFixed(4)}B | r=${x.r.toFixed(2)} Δ=${L.sgn(x.d, 4)}`);

    console.log('\n== B. famous_hold + smart_hold 双拦且无他门（aloneFS）：按联合大持仓剩余比 R_both（线 0.2B）分桶 ==');
    const aFS = out.filter((x) => x.kind === 'aloneFS');
    show('aloneFS · 无大持仓(n=0)', aFS.filter((x) => x.gB['0.2'].n === 0));
    show('aloneFS · 基本卖完 R≤0.2', aFS.filter((x) => x.gB['0.2'].n > 0 && x.gB['0.2'].R <= 0.2));
    show('aloneFS · 卖一半 R0.2~0.5', aFS.filter((x) => x.gB['0.2'].n > 0 && x.gB['0.2'].R > 0.2 && x.gB['0.2'].R <= 0.5));
    show('aloneFS · 没怎么卖 R>0.5', aFS.filter((x) => x.gB['0.2'].n > 0 && x.gB['0.2'].R > 0.5));

    console.log('\n== C. 合并「可放行全集」（aloneF ∪ aloneS ∪ aloneFS，即同时改 famous_hold + smart_hold 能真正放行的信号）==');
    const actionable = out.filter((x) => x.kind !== 'coOther');
    console.log(`可放行总池：${actionable.length} 条（aloneF=${out.filter((x) => x.kind === 'aloneF').length} / aloneS=${aS.length} / aloneFS=${aFS.length}）`);
    for (const [tag, pred] of [
        ['联合 R_both(0.2B) ≤ 0.2', (x) => x.gB['0.2'].n > 0 && x.gB['0.2'].R <= 0.2],
        ['联合 R_both(0.2B) ≤ 0.5', (x) => x.gB['0.2'].n > 0 && x.gB['0.2'].R <= 0.5],
        ['联合 R_both(0.1B) ≤ 0.2', (x) => x.gB['0.1'].n > 0 && x.gB['0.1'].R <= 0.2],
        ['联合 R_both(0.1B) ≤ 0.5', (x) => x.gB['0.1'].n > 0 && x.gB['0.1'].R <= 0.5],
        ['各自满足 R≤0.5（F看0.2B/S看0.1B）', (x) => {
            const fOk = x.kind === 'aloneS' || (x.gF['0.2'].n > 0 && x.gF['0.2'].R <= 0.5);
            const sOk = x.kind === 'aloneF' || (x.gS['0.1'].n > 0 && x.gS['0.1'].R <= 0.5);
            return fOk && sOk;
        }],
    ]) {
        show(tag, actionable.filter(pred));
    }
    process.exit(0);
})().catch((e) => { console.error('EXC', e.stack || e.message); process.exit(1); });
