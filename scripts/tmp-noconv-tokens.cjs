#!/usr/bin/env node
// T313 续十三 续二 对拍逐票采集（182 跑，只读）——scripts/tmp-t313-tokens.cjs 的「买信号匹配」加宽版。
// 票级净额 / 回合划分 / 逐票对账与原脚本完全相同（引擎官方 FIFO 口径 + tmp-round-pnl.cjs 的 attributeRounds）；
// 只改「买入成交 ↔ 已执行 BUY 信号」的配对规则：
//   原脚本 = 取与成交时刻绝对时差 <3 秒的最近信号，找不到就 throw（主线 w1 上绷绷 0xd4e87c84…7777 的信念坑买点
//   信号 08:18:42.80、成交 08:18:48.45——回放里信号落行到成交之间隔着别的票的 tick，虚拟时钟走了 5.65 秒，
//   3 秒容差把它判成「买信号未匹配」整份输出作废）。
//   本脚本 = 只在「不晚于成交时刻」的未配对已执行 BUY 信号里，取离成交最近的那一条（信号必然先于成交），
//   时差上限 MATCH_MS（缺省 120000）；两条规则在 3 秒内的配对结果逐笔相同。
// 用法：node scripts/tmp-noconv-tokens.cjs <expId> [<expId> ...]      输出每实验一行 TOKENS_RESULT=<json>（形状同原脚本）
'use strict';
const path = require('path');
if (require.main === module) {
  const { runToolDispatch } = require('./lib/richer-tool-dispatch.cjs');
  const _dispatch = runToolDispatch({
    name: 'tmp-noconv-tokens',
    wt: path.join(__dirname, '..'),
    argv: process.argv.slice(2),
    rustArgs: (args) => ['noconv-tokens', ...args],
  });
  if (_dispatch.handled) process.exit(_dispatch.exitCode);
}

require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager');
const { ExperimentStatsService } = require('../src/web/services/ExperimentStatsService');
const { attributeRounds } = require('./tmp-round-pnl.cjs');
const EPS = 1e-9;
const MATCH_MS = Number(process.env.MATCH_MS || 120000);

async function page(build) {
    const out = [];
    for (let off = 0; ; off += 1000) {
        const r = await build(off);
        if (r.error) throw new Error(r.error.message);
        out.push(...r.data);
        if (r.data.length < 1000) break;
        if (off > 400000) throw new Error('分页上限');
    }
    return out;
}

(async () => {
    const db = dbManager.getClient();
    const svc = new ExperimentStatsService();
    for (const id of process.argv.slice(2)) {
        const trades = await page((off) => db.from('trades').select('*').eq('experiment_id', id).order('created_at').order('id').limit(1000).range(off, off + 999));
        const sigs = await page((off) => db.from('strategy_signals').select('token_address,token_symbol,created_at,metadata')
            .eq('experiment_id', id).eq('action', 'buy').eq('executed', true).order('created_at').order('id').limit(1000).range(off, off + 999));
        const engineOk = (t) => t.status === 'success' || t.trade_status === 'success';
        const okT = trades.filter(engineOk);
        const tokens = [...new Set(okT.map((t) => t.token_address))];
        const sigByTok = new Map();
        for (const s of sigs) {
            const a = String(s.token_address);
            if (!sigByTok.has(a)) sigByTok.set(a, []);
            sigByTok.get(a).push({ ts: Date.parse(s.created_at), at: s.created_at, type: (s.metadata && s.metadata.pointType && s.metadata.pointType.type) || 'unknown', sym: s.token_symbol });
        }
        const out = [];
        let wideMatched = 0; // 用了 3 秒以外配对的成交笔数（留痕：两套规则有分歧的笔数）
        for (const a of tokens) {
            const rows = okT.filter((t) => t.token_address === a);
            const all = [...(sigByTok.get(a) || [])];
            const pool = [...all];
            const mine = attributeRounds(rows, (buy) => {
                const ts = Date.parse(buy.created_at);
                let best = -1, bestD = Infinity;
                for (let i = 0; i < pool.length; i++) {
                    const d = ts - pool[i].ts; // ≥0 = 信号先于成交
                    if (d < -100 || d > MATCH_MS) continue;
                    if (d < bestD) { bestD = d; best = i; }
                }
                if (best < 0) throw new Error(`买信号未匹配：${a} ${buy.created_at}（该票已执行 BUY 信号 ${all.map((x) => x.at).join(' / ') || '无'}）`);
                if (bestD >= 3000) wideMatched++;
                return pool.splice(best, 1)[0];
            });
            const official = svc.calculateTokenPnL(a, trades);
            const offPnl = official ? (official.totalReceived + official.remainingCost - official.totalSpent) : 0;
            if (Math.abs(mine.tokenPnl - offPnl) > EPS) throw new Error(`对账失败 ${id.slice(0, 8)} ${a}：回合 ${mine.tokenPnl} ≠ 官方 ${offPnl}`);
            out.push({
                a, sym: (all[0] && all[0].sym) || '', pnl: offPnl, spent: mine.spent,
                firstAt: all.length ? [...all].sort((x, y) => x.ts - y.ts)[0].at : null,
                firstType: mine.rounds.length ? mine.rounds[0].type : 'unknown',
                rounds: mine.rounds.map((r) => ({ type: r.type, pnl: +r.pnl.toFixed(6), roi: +r.roiPct.toFixed(2), cost: r.cost })),
                nBuy: rows.filter((t) => String(t.trade_direction).toLowerCase() === 'buy').length,
            });
        }
        console.log(`TOKENS_RESULT=${JSON.stringify({ exp: id, wideMatched, tokens: out })}`);
    }
})().then(() => process.exit(0)).catch((e) => { console.error('TOKENS_FATAL ' + (e.stack || e.message)); process.exit(1); });
