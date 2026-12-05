#!/usr/bin/env node
/**
 * 回合口径盈亏归因（按买信号的 pointType 归类）——与引擎收益统计同一套算法。
 *
 * 立此工具的事故（2026-12-05，PT135 错误下线 downtrend_recovery_reentry）：
 *   之前的临时脚本用「逐笔配对」划分回合：买开一个回合、卖关一个回合。遇到连续两笔卖出
 *   （止盈卖 1 卡 / 毕业分两半卖 / 先被分批卖出再被回补的形状）时第二笔卖出没有回合可挂，
 *   被静默丢弃——三窗共少计 4.17B 卖出所得，把 +0.60B 的回补臂算成 −0.12B，据此下线了一条
 *   正收益的臂。更早的版本按「首买信号类型」把整张票的净额归到首买类型，回补轮的盈亏被记到
 *   首买类型头上。
 *
 * 本工具的两条铁律：
 *   1) 票级盈亏不自己算——直接调 ExperimentStatsService.calculateTokenPnL（引擎收益统计的同一函数）；
 *   2) 回合盈亏之和必须逐票等于票级盈亏（对账容差 1e-9 BNB），对不上立刻 throw，不输出任何汇总。
 *
 * 用法（182 跑，只读）：
 *   node scripts/tmp-round-pnl.cjs <experiment_id> [<experiment_id> ...] [--by-type] [--tokens <typeId>]
 *     缺省：逐实验打印回合口径分类型表 + 与引擎官方对账行
 *     --tokens <typeId>：另列该类型逐回合明细
 */
'use strict';
// ⚠被 require 时零 DB 零网络（单测 _test_round_pnl.cjs 直接 require 本文件的 attributeRounds）：
//   dotenv / dbManager / ExperimentStatsService 只在作为 CLI 直接运行时才加载
//   （ExperimentStatsService 顶层会经 ExperimentDataService 拉起数据库客户端）。

const EPS = 1e-9;

/** 回合划分 + FIFO 摊卖出（纯函数，零 DB）。
 *  @param {Array} trades  该票的成功成交行（任意顺序）
 *  @param {(buyTrade)=>{type:string,sym?:string}|null} classifyBuy  买入 → 类型（null=unknown）
 *  @returns {{rounds:Array, tokenPnl:number, spent:number, received:number, remainingCost:number}}
 *   rounds[i] = {type, cost(该回合买入成本), received(FIFO 摊到的卖出所得), remainingCost(未卖出部分成本), pnl, roiPct}
 *   其中 pnl = received + remainingCost − cost；未卖完部分按买入成本计（引擎同款）。 */
function attributeRounds(trades, classifyBuy) {
    const sorted = [...trades].sort((a, b) =>
        (new Date(a.created_at || a.executed_at) - new Date(b.created_at || b.executed_at)) ||
        (new Date(a.executed_at || 0) - new Date(b.executed_at || 0)) ||
        String(a.id).localeCompare(String(b.id)));
    const queue = []; // 引擎同款 FIFO：{tokens, cost, round}
    const rounds = [];
    let spent = 0, received = 0;
    for (const t of sorted) {
        const isBuy = t.trade_direction === 'buy' || t.trade_direction === 'BUY';
        if (isBuy) {
            const out = Number(t.output_amount || 0), cost = Number(t.input_amount || 0);
            if (!(out > 0)) continue; // 引擎同款：output<=0 的买入不计
            const r = { type: 'unknown', cost, received: 0, soldCost: 0, remainingCost: 0, pnl: 0, roiPct: 0 };
            const c = classifyBuy(t);
            if (c) { r.type = c.type; if (c.sym) r.sym = c.sym; }
            rounds.push(r);
            queue.push({ tokens: out, cost, round: r });
            spent += cost;
        } else {
            let amt = Number(t.input_amount || 0), bnb = Number(t.output_amount || 0);
            // 该笔卖出覆盖的 FIFO 段：先定总数量，再按数量占比分摊 BNB
            const seg = [];
            let need = amt;
            for (let i = 0; i < queue.length && need > 0; i++) {
                const b = queue[i];
                const take = Math.min(need, b.tokens);
                if (take > 0) { seg.push({ b, take }); need -= take; }
            }
            const total = seg.reduce((s, x) => s + x.take, 0);
            if (total <= 0) { received += bnb; continue; } // 无持仓的卖出：计入票级、不归任何回合
            for (const { b, take } of seg) {
                const unit = b.cost / b.tokens;
                const tokCost = unit * take;
                b.tokens -= take; b.cost -= tokCost;
                b.round.received += bnb * (take / total);
                b.round.soldCost += tokCost; // 该回合已卖出部分对应的买入成本
            }
            received += bnb;
            while (queue.length && queue[0].tokens <= 1e-11) queue.shift();
        }
    }
    for (const r of rounds) {
        r.remainingCost = Math.max(0, r.cost - r.soldCost);
        r.pnl = r.received + r.remainingCost - r.cost;
        r.roiPct = r.cost > 0 ? (r.pnl / r.cost) * 100 : 0;
    }
    const remainingCost = queue.reduce((s, b) => s + b.cost, 0);
    return { rounds, tokenPnl: received + remainingCost - spent, spent, received, remainingCost };
}

async function fetchAll(mk) {
    const out = []; let cur = null;
    for (;;) {
        let q = mk(); if (cur) q = q.gt('id', cur);
        const { data, error } = await q.order('id', { ascending: true }).limit(1000);
        if (error) throw new Error(error.message);
        if (!data || !data.length) break;
        out.push(...data); if (data.length < 1000) break;
        cur = data[data.length - 1].id;
    }
    return out;
}
const sgn = (x, n = 4) => (x >= 0 ? '+' : '') + x.toFixed(n);

async function attributeExperiment(db, svc, expId) {
    const trades = await fetchAll(() => db.from('trades').select('*').eq('experiment_id', expId));
    const sigs = await fetchAll(() => db.from('strategy_signals').select('token_address,token_symbol,action,executed,created_at,metadata').eq('experiment_id', expId).eq('action', 'buy').eq('executed', true));
    // 成交判定=引擎同款字段（calculateTokenPnL 只看 status / trade_status，不看 success 列）。
    // 两套字段若不一致立即抛错——否则「回合口径」和「引擎官方」会在不同的成交集合上对账。
    const engineOk = (t) => t.status === 'success' || t.trade_status === 'success';
    const flagOk = (t) => t.success === true || t.success === 'true';
    const mismatched = trades.filter((t) => engineOk(t) !== flagOk(t)).length;
    if (mismatched > 0) throw new Error(`成交成功字段不一致：${mismatched} 行的 success 列 ≠ trade_status 列（请先核对数据）`);
    const okT = trades.filter(engineOk);
    const tokens = [...new Set(okT.map((t) => t.token_address))];
    const sigByTok = new Map();
    for (const s of sigs) {
        const a = String(s.token_address);
        if (!sigByTok.has(a)) sigByTok.set(a, []);
        sigByTok.get(a).push({ ts: Date.parse(s.created_at), type: (s.metadata && s.metadata.pointType && s.metadata.pointType.type) || 'unknown', sym: s.token_symbol });
    }
    const byType = new Map(); const perToken = []; let unmatched = 0;
    for (const a of tokens) {
        const rows = okT.filter((t) => t.token_address === a);
        // 买信号按时间消费（同票多轮回补：每笔买入取时间最近且未被用掉的信号，±3s 容差）
        const pool = [...(sigByTok.get(a) || [])];
        const mine = attributeRounds(rows, (buy) => {
            const ts = Date.parse(buy.created_at);
            let best = -1, bestD = 3000;
            for (let i = 0; i < pool.length; i++) { const d = Math.abs(pool[i].ts - ts); if (d < bestD) { bestD = d; best = i; } }
            if (best < 0) { unmatched++; return null; }
            return pool.splice(best, 1)[0];
        });
        // ── 铁律 2：逐票对账 ──
        const official = svc.calculateTokenPnL(a, trades);
        const offPnl = official ? (official.totalReceived + official.remainingCost - official.totalSpent) : 0;
        if (Math.abs(mine.tokenPnl - offPnl) > EPS) {
            throw new Error(`对账失败 ${expId.slice(0, 8)} 票 ${a}：回合口径 ${mine.tokenPnl} ≠ 引擎官方 ${offPnl}`);
        }
        perToken.push({ addr: a, pnl: offPnl });
        for (const r of mine.rounds) {
            if (!byType.has(r.type)) byType.set(r.type, { n: 0, w: 0, pnl: 0, cost: 0, rois: [] });
            const s = byType.get(r.type);
            s.n++; s.cost += r.cost; s.pnl += r.pnl; s.rois.push(r.roiPct); if (r.pnl > EPS) s.w++;
        }
    }
    const rets = tokens.map((a) => svc.calculateTokenPnL(a, trades)).filter(Boolean);
    const st = svc.calculateStatsFromReturns(rets);
    return { byType, perToken, st, unmatched };
}

function printTypeTable(title, byType) {
    console.log(`\n${title}`);
    console.log('类型                          | 回合  胜率 | 净额(B)    | 成本(B)  | ROI(净额/成本) | 逐轮中位 | 逐轮均值');
    for (const [pt, s] of [...byType.entries()].sort((x, y) => y[1].pnl - x[1].pnl)) {
        const rois = [...s.rois].sort((x, y) => x - y);
        const med = rois.length ? rois[Math.floor(rois.length / 2)] : NaN;
        const mean = rois.length ? rois.reduce((a, b) => a + b, 0) / rois.length : NaN;
        console.log(`${pt.padEnd(28)} | ${String(s.n).padStart(3)} ${String(Math.round(s.w / Math.max(1, s.n) * 100)).padStart(3)}% | ${sgn(s.pnl).padStart(10)} | ${s.cost.toFixed(2).padStart(8)} | ${(s.pnl / Math.max(1e-9, s.cost) * 100).toFixed(2).padStart(13)}% | ${(med >= 0 ? '+' : '') + med.toFixed(1).padStart(6)}% | ${(mean >= 0 ? '+' : '') + mean.toFixed(2).padStart(6)}%`);
    }
    const N = [...byType.values()].reduce((a, s) => a + s.n, 0), W = [...byType.values()].reduce((a, s) => a + s.w, 0);
    const P = [...byType.values()].reduce((a, s) => a + s.pnl, 0), C = [...byType.values()].reduce((a, s) => a + s.cost, 0);
    console.log(`${'合计（回合口径）'.padEnd(26)} | ${String(N).padStart(3)} ${String(Math.round(W / Math.max(1, N) * 100)).padStart(3)}% | ${sgn(P).padStart(10)} | ${C.toFixed(2).padStart(8)} | ${(P / Math.max(1e-9, C) * 100).toFixed(2).padStart(13)}% |`);
}

module.exports = { attributeRounds };

if (require.main === module) {
    (async () => {
        const argv = process.argv.slice(2);
        const ids = argv.filter((a) => /^[0-9a-f-]{36}$/.test(a));
        const wantType = argv.includes('--tokens') ? argv[argv.indexOf('--tokens') + 1] : null;
        if (!ids.length) { console.error('用法：node scripts/tmp-round-pnl.cjs <experiment_id>... [--tokens <typeId>]'); process.exit(2); }
        const path = require('path');
        require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
        const { dbManager } = require('../src/services/dbManager');
        const { ExperimentStatsService } = require('../src/web/services/ExperimentStatsService');
        const db = dbManager.getClient();
        const svc = new ExperimentStatsService();
        const merged = new Map();
        for (const id of ids) {
            const r = await attributeExperiment(db, svc, id);
            console.log(`\n━━ ${id} ━━ 引擎官方：${r.st.totalTokens} 票 胜 ${r.st.profitCount}（${Number(r.st.winRate).toFixed(1)}%）净额 ${sgn(r.st.bnbChange)} B 收益率 ${Number(r.st.totalReturn).toFixed(2)}% ｜ 逐票对账全部通过 ｜ 买信号未匹配 ${r.unmatched}`);
            printTypeTable('回合口径分类型：', r.byType);
            for (const [pt, s] of r.byType) {
                if (!merged.has(pt)) merged.set(pt, { n: 0, w: 0, pnl: 0, cost: 0, rois: [] });
                const m = merged.get(pt); m.n += s.n; m.w += s.w; m.pnl += s.pnl; m.cost += s.cost; m.rois.push(...s.rois);
            }
        }
        if (ids.length > 1) printTypeTable('\n━━ 各实验合并（回合口径）━━', merged);
    })().catch((e) => { console.error('ERR', e.stack || e); process.exit(1); }).finally(() => process.exit(0));
}
