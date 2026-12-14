#!/usr/bin/env node
/**
 * T318 引擎 A/B 报告（182 跑，只读）：smart_hold「大持仓基本卖完就放行」臂（unwoundReleasePct=20）vs 同提交对照臂。
 *
 * 三层读数：
 *   1. 同提交对照臂 ≡ 旧 PT163 基线？（成交多重集逐笔比较——不等于就列出差异，说明「代码/名单变了多少」）
 *   2. 对照 vs 实验臂：逐票盈亏（引擎官方 calculateTokenPnL）Δ、变好/变差/不变票数、只在一边成交的票
 *   3. 被放行的卖信号逐条（臂里 sellGateLayer.rows[smart_hold].exempt === 'smart_unwound' 且被执行 / 或其后成交）：
 *      放行时的浮盈 vs 对照臂同票之后的真实卖出——逐条归因
 *
 * 用法：node scripts/famous-quality-study/t318-ab-report.cjs --ctl <id> --arm <id> [--old <id>] --label w1 [...重复多组]
 */
'use strict';
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
require('dotenv').config({ path: path.join(ROOT, 'config/.env') });
const { dbManager } = require(path.join(ROOT, 'src/services/dbManager.js'));
const { ExperimentStatsService } = require(path.join(ROOT, 'src/web/services/ExperimentStatsService.js'));

const argv = process.argv.slice(2);
const pairs = [];
for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--ctl') { const p = { ctl: argv[i + 1] }; i++; if (argv[i + 1] === '--arm') { p.arm = argv[i + 2]; i += 2; } if (argv[i + 1] === '--old') { p.old = argv[i + 2]; i += 2; } if (argv[i + 1] === '--label') { p.label = argv[i + 2]; i += 2; } pairs.push(p); }
}
if (!pairs.length) { console.error('用法：--ctl <id> --arm <id> [--old <id>] --label <名> …'); process.exit(1); }

async function fetchAll(mk) {
    const out = []; let cur = null;
    for (;;) {
        let q = mk(); if (cur) q = q.gt('id', cur);
        const { data, error } = await q.order('id', { ascending: true }).limit(1000);
        if (error) throw new Error(error.message);
        if (!data || !data.length) break;
        out.push(...data);
        if (data.length < 1000) break;
        cur = data[data.length - 1].id;
    }
    return out;
}
const isBuy = (t) => t.trade_direction === 'buy' || t.trade_direction === 'BUY';
const ok = (t) => t.status === 'success' || t.trade_status === 'success';
const sgn = (x, n = 4) => (x == null ? '—' : (x >= 0 ? '+' : '') + x.toFixed(n));

async function load(id, label) {
    const db = dbManager.getClient();
    const exp = (await db.from('experiments').select('experiment_name,status,config').eq('id', id).maybeSingle()).data;
    if (!exp) throw new Error(`实验不存在 ${id}`);
    const trades = (await fetchAll(() => db.from('trades').select('*').eq('experiment_id', id))).filter(ok);
    const sellSigs = await fetchAll(() => db.from('strategy_signals').select('id,token_address,token_symbol,created_at,executed,metadata').eq('experiment_id', id).eq('signal_type', 'SELL'));
    const svc = new ExperimentStatsService();
    const byTok = new Map();
    for (const t of trades) { const a = String(t.token_address).toLowerCase(); if (!byTok.has(a)) byTok.set(a, []); byTok.get(a).push(t); }
    const pnl = new Map(), sym = new Map();
    for (const [a, rows] of byTok) {
        const o = svc.calculateTokenPnL(a, trades);
        pnl.set(a, o ? o.totalReceived + o.remainingCost - o.totalSpent : 0);
        sym.set(a, rows[0].token_symbol);
    }
    const sig = trades.map((t) => `${String(t.token_address).toLowerCase()}|${isBuy(t) ? 'B' : 'S'}|${t.created_at}|${t.input_amount}|${t.output_amount}`).sort();
    const fsf = (((exp.config || {}).fourmemeWs || {}).factorSellFilter || {}).smartHold || null;
    return { id, label, name: exp.experiment_name, status: exp.status, trades, sellSigs, pnl, sym, sig, byTok, total: [...pnl.values()].reduce((s, x) => s + x, 0), wins: [...pnl.values()].filter((x) => x > 1e-9).length, smartHoldCfg: fsf };
}

(async () => {
    const rows = [];
    for (const p of pairs) {
        const ctl = await load(p.ctl, '对照');
        const arm = await load(p.arm, '实验');
        const old = p.old ? await load(p.old, '旧基线') : null;
        console.log(`\n━━ ${p.label}：对照 ${p.ctl.slice(0, 8)}（smartHold=${JSON.stringify(ctl.smartHoldCfg)}）｜实验 ${p.arm.slice(0, 8)}（smartHold=${JSON.stringify(arm.smartHoldCfg)}）｜${old ? '旧基线 ' + p.old.slice(0, 8) : '无旧基线'}`);
        if (old) {
            const same = old.sig.length === ctl.sig.length && old.sig.every((x, i) => x === ctl.sig[i]);
            console.log(`  ① 同提交对照 ≡ 旧 PT163 基线？成交多重集 ${same ? '逐笔相同' : `不同（旧 ${old.sig.length} 笔 / 对照 ${ctl.sig.length} 笔）`}`);
            if (!same) {
                const a = new Map(), b = new Map();
                for (const x of old.sig) a.set(x, (a.get(x) || 0) + 1);
                for (const x of ctl.sig) b.set(x, (b.get(x) || 0) + 1);
                const onlyOld = [], onlyCtl = [];
                for (const [x, n] of a) { const m = b.get(x) || 0; for (let i = 0; i < n - m; i++) onlyOld.push(x); }
                for (const [x, n] of b) { const m = a.get(x) || 0; for (let i = 0; i < m - n; i++) onlyCtl.push(x); }
                const toks = new Set([...onlyOld, ...onlyCtl].map((x) => x.split('|')[0]));
                console.log(`     票级差异 ${toks.size} 张（旧基线有/对照无 ${onlyOld.length} 笔，对照有/旧基线无 ${onlyCtl.length} 笔）`);
                for (const t of toks) {
                    const sOld = old.sym.get(t) || '', po = old.pnl.get(t) ?? null, pc = ctl.pnl.get(t) ?? null;
                    console.log(`       ${(sOld || ctl.sym.get(t) || '').padEnd(12)} ${t.slice(0, 10)} 旧基线 ${sgn(po)} → 对照 ${sgn(pc)}（Δ ${sgn((pc ?? 0) - (po ?? 0))}）`);
                }
                const so = old.total, sc = ctl.total;
                console.log(`     票级合计：旧基线 ${old.pnl.size} 票 ${sgn(so)} B → 对照 ${ctl.pnl.size} 票 ${sgn(sc)} B（Δ ${sgn(sc - so)}）`);
            }
        }
        const toks = new Set([...ctl.pnl.keys(), ...arm.pnl.keys()]);
        let better = 0, worse = 0, sameN = 0, dSum = 0; const diffs = [];
        for (const t of toks) {
            const a = ctl.pnl.get(t) ?? 0, b = arm.pnl.get(t) ?? 0, d = b - a;
            dSum += d;
            if (Math.abs(d) < 1e-9) { sameN++; continue; }
            if (d > 0) better++; else worse++;
            diffs.push({ t, sym: ctl.sym.get(t) || arm.sym.get(t) || '', a, b, d, onlyArm: !ctl.pnl.has(t), onlyCtl: !arm.pnl.has(t) });
        }
        diffs.sort((x, y) => y.d - x.d);
        console.log(`  ② 对照 vs 实验：对照 ${ctl.pnl.size} 票 / 盈 ${ctl.wins} / ${sgn(ctl.total)} B  →  实验 ${arm.pnl.size} 票 / 盈 ${arm.wins} / ${sgn(arm.total)} B ｜ Δ ${sgn(arm.total - ctl.total)} B ｜ 变好 ${better} / 变差 ${worse} / 不变 ${sameN}`);
        for (const x of diffs) {
            const line = `       ${(x.sym || '').padEnd(12)} ${x.t.slice(0, 10)} ${sgn(x.a)} → ${sgn(x.b)}（Δ ${sgn(x.d)}）${x.onlyArm ? ' 仅实验臂成交' : ''}${x.onlyCtl ? ' 仅对照臂成交' : ''}`;
            // 实验臂里被本臂放行的卖信号
            const rel = arm.sellSigs.filter((s) => String(s.token_address).toLowerCase() === x.t && s.metadata && s.metadata.sellGateLayer && ((s.metadata.sellGateLayer.rows || []).find((r) => r.id === 'smart_hold') || {}).exempt === 'smart_unwound');
            console.log(line + (rel.length ? ` ｜放行 ${rel.length} 条：` + rel.map((s) => `${s.created_at.slice(11, 19)} ${(s.metadata.strategyName || '').slice(0, 10)} 浮盈 ${(s.metadata.profitPercent || 0).toFixed(1)}% ${s.executed ? '已执行' : '未执行'}`).join('；') : ''));
        }
        // 被放行信号总表（含票级盈亏没变的）
        const relAll = arm.sellSigs.filter((s) => s.metadata && s.metadata.sellGateLayer && ((s.metadata.sellGateLayer.rows || []).find((r) => r.id === 'smart_hold') || {}).exempt === 'smart_unwound');
        const relTok = new Set(relAll.map((s) => String(s.token_address).toLowerCase()));
        console.log(`  ③ 实验臂被本臂放行的卖信号 ${relAll.length} 条 / ${relTok.size} 票（其中票级盈亏发生变化 ${diffs.filter((x) => relTok.has(x.t)).length} 票）`);
        for (const s of relAll) {
            const t = String(s.token_address).toLowerCase(); const m = s.metadata || {};
            const row = (m.sellGateLayer.rows || []).find((r) => r.id === 'smart_hold') || {};
            // 对照臂同票此后第一笔真实卖出 vs 放行价
            const after = ctl.byTok.get(t) ? ctl.byTok.get(t).filter((z) => !isBuy(z) && Date.parse(z.created_at) >= Date.parse(s.created_at)).sort((p, q) => Date.parse(p.created_at) - Date.parse(q.created_at)) : [];
            const nx = after[0];
            console.log(`       ${(s.token_symbol || '').padEnd(12)} ${s.created_at.slice(5, 19)} ${(m.strategyName || '').slice(0, 16).padEnd(16)} 浮盈 ${(m.profitPercent || 0).toFixed(1).padStart(6)}% | ${row.value || ''} | 臂内${s.executed ? '已卖出' : '未卖出'} | 对照臂其后首笔卖出 ${nx ? `+${((Date.parse(nx.created_at) - Date.parse(s.created_at)) / 1000).toFixed(0)}s @ ${sgn(Number(nx.output_amount) / Number(nx.input_amount) / m.price - 1, 3)}倍` : '无'}`);
        }
        // 对照臂被 smart_hold 独拦而臂里没再拦的票数（覆盖面）
        rows.push({ label: p.label, ctlN: ctl.pnl.size, ctlW: ctl.wins, ctl: ctl.total, armN: arm.pnl.size, armW: arm.wins, arm: arm.total, d: arm.total - ctl.total, better, worse, sameN, released: relAll.length, releasedTok: relTok.size });
    }
    console.log('\n━━ 汇总');
    console.log('窗口    对照(票/盈/净额B)           实验(票/盈/净额B)           Δ净额B     变好/变差/不变   放行信号/票');
    let tc = 0, ta = 0;
    for (const r of rows) {
        tc += r.ctl; ta += r.arm;
        console.log(`${r.label.padEnd(6)} ${String(r.ctlN).padStart(4)}/${String(r.ctlW).padStart(3)}/${sgn(r.ctl).padStart(9)}   ${String(r.armN).padStart(4)}/${String(r.armW).padStart(3)}/${sgn(r.arm).padStart(9)}   ${sgn(r.d).padStart(9)}   ${String(r.better).padStart(3)}/${String(r.worse).padStart(3)}/${String(r.sameN).padStart(3)}      ${r.released}/${r.releasedTok}`);
    }
    console.log(`合计 对照 ${sgn(tc)} B → 实验 ${sgn(ta)} B（Δ ${sgn(ta - tc)}）`);
    process.exit(0);
})().catch((e) => { console.error('EXC', e.stack || e.message); process.exit(1); });
