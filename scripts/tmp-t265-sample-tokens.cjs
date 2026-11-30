#!/usr/bin/env node
/**
 * T265·从指定实验里取样 N 张票（一次性 tmp 脚本；182 跑，只读小结果），供「以 20 张为单位开信号页」的批清单使用
 * （样本可复现）。两种取样方式：
 *   random      —— 全体按地址排序后固定种子洗牌，取前 N 张（简单随机）。⚠ 盈亏集中在头部：基线实验 390 票里前 15 名
 *                  占 6.81 B / 9.54 B，简单随机 100 张约 1% 的种子会把前 15 名全部漏掉（seed 20261130 即是——样本 Σ 仅 0.61 B）。
 *   systematic  ——（缺省）按盈亏升序排列后等距取样：步长 = 总数 / N，随机起点 ∈ [0, 步长)，取 floor(起点 + k×步长)——
 *                  概率抽样、盈亏全距均匀覆盖（头部赢家按比例入样）；入样的 N 张再洗牌定批序（每批 20 张都是混合截面）。
 * 输出：序号 / symbol / 地址 / 盈亏(B) / 出场腿序列。用法：node scripts/tmp-t265-sample-tokens.cjs <实验id> [N=100] [seed] [random|systematic]
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const EXP = process.argv[2];
const N = Number(process.argv[3] || 100);
const SEED = Number(process.argv[4] || 11030);
const MODE = process.argv[5] === 'random' ? 'random' : 'systematic';
if (!EXP) { console.error('用法：node scripts/tmp-t265-sample-tokens.cjs <实验id> [N] [seed]'); process.exit(2); }
/** mulberry32（固定种子，样本可复现） */
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const SHORT = [[/^断流止损/, '断流'], [/^下跌止损A/, 'A'], [/^下跌止损B/, 'B'], [/^硬止损/, '硬止损'], [/^毕业止盈①/, '毕业①'], [/^毕业止盈②/, '毕业②'],
    [/^尖刺上涨/, '尖刺'], [/^收益100%止盈/, '止盈100'], [/毕业/, '毕业全清']];
const shortName = (name, id) => { for (const [re, s] of SHORT) if (re.test(name || '')) return s; return (name || id || '?').slice(0, 8); };
const collapse = (arr) => { const out = []; for (const x of arr) { const last = out[out.length - 1]; if (last && last.n === x) last.c++; else out.push({ n: x, c: 1 }); } return out.map((x) => (x.c > 1 ? `${x.n}×${x.c}` : x.n)).join('→'); };

(async () => {
  const { dbManager } = require('../src/services/dbManager');
  const db = dbManager.getClient();
  const pageAll = async (makeQuery) => { const out = []; let cur = null; for (;;) { let q = makeQuery().order('id', { ascending: true }).limit(1000); if (cur) q = q.gt('id', cur); const r = await q; if (r.error) throw new Error(r.error.message); out.push(...(r.data || [])); if ((r.data || []).length < 1000) break; cur = r.data[r.data.length - 1].id; } return out; };
  const trades = await pageAll(() => db.from('trades').select('id, token_address, token_symbol, trade_direction, input_amount, output_amount, created_at, success, signal_id').eq('experiment_id', EXP));
  const sigs = await pageAll(() => db.from('strategy_signals').select('id, token_address, created_at, executed, metadata').eq('experiment_id', EXP).eq('action', 'sell'));
  const sigById = new Map(sigs.map((s) => [s.id, s]));
  const per = {};
  for (const t of trades) {
    if (t.success !== true && t.success !== 'true') continue;
    const tok = String(t.token_address || '').toLowerCase();
    const P = per[tok] = per[tok] || { symbol: t.token_symbol || '', buy: 0, sell: 0, sells: [] };
    if (t.trade_direction === 'buy') P.buy += Number(t.input_amount);
    else if (t.trade_direction === 'sell') { P.sell += Number(t.output_amount); const s = t.signal_id ? sigById.get(t.signal_id) : null; P.sells.push({ ts: t.created_at, name: s && s.metadata ? s.metadata.strategyName : '强平', id: s && s.metadata ? s.metadata.strategyId : '' }); }
  }
  const all = Object.entries(per).filter(([, P]) => P.buy > 0).map(([addr, P]) => {
    P.sells.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
    return { addr, symbol: P.symbol, pnl: P.sell - P.buy, seq: collapse(P.sells.map((s) => shortName(s.name, s.id))) };
  }).sort((a, b) => (a.addr < b.addr ? -1 : 1));
  const rnd = rng(SEED);
  let sample;
  if (MODE === 'random') {
    for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [all[i], all[j]] = [all[j], all[i]]; }
    sample = all.slice(0, N);
  } else {
    // 等距取样：按盈亏升序（同盈亏按地址），随机起点
    const byPnl = [...all].sort((a, b) => (a.pnl - b.pnl) || (a.addr < b.addr ? -1 : 1));
    const step = byPnl.length / N;
    const start = rnd() * step;
    const taken = new Set();
    for (let k = 0; k < N; k++) {
      let i = Math.min(byPnl.length - 1, Math.floor(start + k * step));
      while (taken.has(i)) i = Math.min(byPnl.length - 1, i + 1); // 步长 <1 时相邻取整撞位 → 顺延
      taken.add(i);
    }
    sample = [...taken].map((i) => byPnl[i]);
    for (let i = sample.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [sample[i], sample[j]] = [sample[j], sample[i]]; } // 批序洗牌
  }
  const stat = (arr) => ({ n: arr.length, sum: arr.reduce((a, x) => a + x.pnl, 0), win: arr.filter((x) => x.pnl > 1e-9).length });
  const S = stat(sample); const A = stat(all);
  const top15 = [...all].sort((x, y) => y.pnl - x.pnl).slice(0, 15);
  const inTop = top15.filter((x) => sample.includes(x));
  console.log(`实验 ${EXP}｜总体 ${A.n} 票 Σ ${A.sum.toFixed(4)} B 胜 ${A.win}（${(A.win / A.n * 100).toFixed(1)}%）｜样本 ${S.n} 票（${MODE}，seed ${SEED}）Σ ${S.sum.toFixed(4)} B 胜 ${S.win}（${(S.win / S.n * 100).toFixed(1)}%）｜总体盈亏前 15 名入样 ${inTop.length} 张（Σ ${inTop.reduce((a, x) => a + x.pnl, 0).toFixed(4)} B；前 15 名合计 ${top15.reduce((a, x) => a + x.pnl, 0).toFixed(4)} B）`);
  const dist = (arr) => { const m = {}; for (const x of arr) { const k = x.seq.replace(/×\d+/g, ''); m[k] = (m[k] || 0) + 1; } return Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${k}×${v}`).join(' ｜ '); };
  console.log(`样本出场分布：${dist(sample)}`);
  console.log(`总体出场分布：${dist(all)}`);
  console.log('IDX\tSYMBOL\tADDRESS\tPNL\tSEQ');
  sample.forEach((x, i) => console.log(`${i + 1}\t${x.symbol}\t${x.addr}\t${x.pnl.toFixed(4)}\t${x.seq}`));
  process.exit(0);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
