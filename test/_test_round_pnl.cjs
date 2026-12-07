#!/usr/bin/env node
/**
 * 回合口径盈亏归因单测（零 DB）——tools: scripts/tmp-round-pnl.cjs attributeRounds
 *
 * 事故现场（2026-12-05，PT135 错误下线 downtrend_recovery_reentry）：
 *   临时脚本用「买开回合 / 卖关回合」的逐笔配对划分回合，遇到连续两笔卖出时第二笔没有
 *   回合可挂被静默丢弃 → 三窗少计 4.17B 卖出所得 → 把 +0.60B 的回补臂算成 −0.12B。
 * 本文件用最小序列复现该事故，并锁定 FIFO 口径与引擎 ExperimentStatsService 逐票一致。
 */
'use strict';
const assert = require('assert');
const path = require('path');
const { attributeRounds } = require('../scripts/tmp-round-pnl.cjs');

let pass = 0, fail = 0;
function ok(cond, msg, detail) { if (cond) { pass++; return; } fail++; console.error(`✗ ${msg}` + (detail !== undefined ? ` | got=${JSON.stringify(detail)}` : '')); }

let seq = 0;
/** 回测 trades 行形状：created_at=回放虚拟时间（秒级，可同秒）；executed_at=落库墙钟（毫秒级真实序） */
function buy(ts, bnb, tokens, extra = {}) {
  return { id: 'b' + (++seq), token_address: 'T', trade_direction: 'buy', input_amount: bnb, output_amount: tokens, success: true, trade_status: 'success', created_at: ts, executed_at: new Date(1700000000000 + seq * 7).toISOString(), ...extra };
}
function sell(ts, tokens, bnb, extra = {}) {
  return { id: 's' + (++seq), token_address: 'T', trade_direction: 'sell', input_amount: tokens, output_amount: bnb, success: true, trade_status: 'success', created_at: ts, executed_at: new Date(1700000000000 + seq * 7).toISOString(), ...extra };
}
const byRoundNo = () => { let n = 0; return () => ({ type: n++ === 0 ? 'first' : 'reentry' }); };
// 引擎官方口径的独立重写（逐字对照 ExperimentStatsService.calculateTokenPnL：成功=status/trade_status、
// FIFO 队列、剩余持仓按成本计）——测试内自带一份，不 require 那个服务（它顶层会拉起数据库客户端，
// 违反「单测零 DB」）。生产工具 tmp-round-pnl.cjs 调的是引擎原函数；两处若漂移，182 上的逐票对账会先报。
function official(trades) {
  const okT = trades.filter((t) => t.status === 'success' || t.trade_status === 'success')
    .sort((a, b) => (new Date(a.created_at || a.executed_at) - new Date(b.created_at || b.executed_at)) || (new Date(a.executed_at || 0) - new Date(b.executed_at || 0)) || String(a.id).localeCompare(String(b.id)));
  const q = []; let spent = 0, recv = 0;
  for (const t of okT) {
    if (t.trade_direction === 'buy') { if (Number(t.output_amount) > 0) { q.push({ amount: Number(t.output_amount), cost: Number(t.input_amount) }); spent += Number(t.input_amount); } }
    else { let rem = Number(t.input_amount); while (rem > 0 && q.length) { const o = q[0]; const s = Math.min(rem, o.amount); const u = o.cost / o.amount; o.cost -= u * s; o.amount -= s; rem -= s; if (o.amount <= 1e-8) q.shift(); } recv += Number(t.output_amount); }
  }
  return recv + q.reduce((x, b) => x + b.cost, 0) - spent;
}

// ── A. 事故现场：买 → 止损卖 → 回补买 → 回补卖（最简两回合） ──
{
  const trades = [buy('2026-10-03T01:00:00Z', 0.2, 1000), sell('2026-10-03T01:01:00Z', 1000, 0.15), buy('2026-10-03T01:02:00Z', 0.2, 800), sell('2026-10-03T01:03:00Z', 800, 0.28)];
  const r = attributeRounds(trades, byRoundNo());
  ok(r.rounds.length === 2, 'A1 两回合', r.rounds.length);
  ok(Math.abs(r.rounds[0].pnl - -0.05) < 1e-9 && r.rounds[0].type === 'first', 'A2 首回合 −0.05 归 first', r.rounds[0]);
  ok(Math.abs(r.rounds[1].pnl - 0.08) < 1e-9 && r.rounds[1].type === 'reentry', 'A3 回补回合 +0.08 归 reentry（独立买卖轮：相对自己的买入）', r.rounds[1]);
  ok(Math.abs(r.tokenPnl - 0.03) < 1e-9 && Math.abs(r.tokenPnl - official(trades)) < 1e-9, 'A4 票级 = 两回合之和 = 引擎官方 0.03', { mine: r.tokenPnl, off: official(trades) });
}

// ── B. ★★事故反证：连续两笔卖出（止盈卖 1 卡 + 之后全清）——旧逐笔配对在此丢第二笔 ──
{
  // 4 卡各 500 币；卖 1 卡得 0.10，之后剩下 3 卡全卖得 0.45
  const trades = [buy('2026-10-03T01:00:00Z', 0.2, 2000), sell('2026-10-03T01:00:30Z', 500, 0.10), sell('2026-10-03T01:00:40Z', 1500, 0.45)];
  const r = attributeRounds(trades, byRoundNo());
  ok(r.rounds.length === 1, 'B1 单回合（两笔卖出都摊到同一回合）', r.rounds.length);
  ok(Math.abs(r.rounds[0].received - 0.55) < 1e-9, 'B2 ★两笔卖出所得都计入（0.10 + 0.45 = 0.55）——旧脚本第二笔被丢弃只得 0.10', r.rounds[0].received);
  ok(Math.abs(r.rounds[0].pnl - 0.35) < 1e-9, 'B3 回合盈亏 +0.35（旧脚本算成 −0.10）', r.rounds[0].pnl);
  ok(Math.abs(r.tokenPnl - official(trades)) < 1e-9, 'B4 与引擎官方一致', { mine: r.tokenPnl, off: official(trades) });
  // 旧算法复现（作为对照留在断言消息里）：买开/卖关，卖后 cur=null → 第二笔卖无处可加
  let oldPnl = 0, cur = null, oldDropped = 0;
  for (const t of trades) { if (t.trade_direction === 'buy') cur = Number(t.input_amount); else if (cur !== null) { oldPnl += Number(t.output_amount) - cur; cur = null; } else oldDropped++; }
  ok(oldDropped === 1 && Math.abs(oldPnl - -0.10) < 1e-9, 'B5 ★旧逐笔配对在此序列丢 1 笔卖出、把 +0.35 算成 −0.10（事故复现）', { oldPnl, oldDropped });
}

// ── C. ★★最阴险的形状：分批卖出后又被回补——「卖 → 买 → 卖」里旧脚本把回补买的钱对上了上一笔卖 ──
{
  // 首买 4 卡 2000 币；卖 2 卡得 0.22；回补买 0.2 得 900 币；首买剩 2 卡清掉得 0.18；回补全部卖得 0.24
  const trades = [buy('2026-10-03T01:00:00Z', 0.2, 2000), sell('2026-10-03T01:00:30Z', 1000, 0.22), buy('2026-10-03T01:00:31Z', 0.2, 900), sell('2026-10-03T01:00:50Z', 1000, 0.18), sell('2026-10-03T01:00:55Z', 900, 0.24)];
  const r = attributeRounds(trades, byRoundNo());
  ok(r.rounds.length === 2 && r.rounds[0].type === 'first' && r.rounds[1].type === 'reentry', 'C1 两回合按买入顺序归类（FIFO：第三笔卖的是首买剩余的 1000 币）', r.rounds.map((x) => x.type));
  ok(Math.abs(r.rounds[0].received - 0.40) < 1e-9 && Math.abs(r.rounds[0].pnl - 0.20) < 1e-9, 'C2 首回合：0.22 + 0.18 = 0.40 → +0.20', r.rounds[0]);
  ok(Math.abs(r.rounds[1].received - 0.24) < 1e-9 && Math.abs(r.rounds[1].pnl - 0.04) < 1e-9, 'C3 回补回合：只拿自己的 0.24 → +0.04（不被首回合的卖出污染）', r.rounds[1]);
  ok(Math.abs(r.tokenPnl - 0.24) < 1e-9 && Math.abs(r.tokenPnl - official(trades)) < 1e-9, 'C4 票级 +0.24 = 引擎官方', { mine: r.tokenPnl, off: official(trades) });
}

// ── D. 未平仓：剩余按买入成本计（引擎同款）——不是「忽略」也不是「按市价」 ──
{
  const trades = [buy('2026-10-03T01:00:00Z', 0.2, 1000), sell('2026-10-03T01:01:00Z', 400, 0.05)];
  const r = attributeRounds(trades, byRoundNo());
  ok(Math.abs(r.rounds[0].remainingCost - 0.12) < 1e-9, 'D1 剩余 60% 持仓成本 0.12', r.rounds[0].remainingCost);
  ok(Math.abs(r.rounds[0].pnl - -0.03) < 1e-9, 'D2 回合盈亏 = 0.05 + 0.12 − 0.20 = −0.03', r.rounds[0].pnl);
  ok(Math.abs(r.tokenPnl - official(trades)) < 1e-9, 'D3 与引擎官方一致');
}

// ── E. 同秒买卖（回测 created_at 秒级精度）：按 executed_at 次级键定序，不按 UUID ──
{
  seq = 0;
  const t0 = '2026-10-03T01:00:00Z';
  const b1 = buy(t0, 0.2, 1000), s1 = sell(t0, 1000, 0.15, { id: 'ffffffff-0000' }), b2 = buy(t0, 0.2, 800, { id: '00000000-0000' }), s2 = sell(t0, 800, 0.28, { id: '11111111-0000' });
  // 故意打乱传入顺序 + id 字典序与真实序相反（b2 的 id 最小）
  const r = attributeRounds([s2, b2, s1, b1], byRoundNo());
  ok(r.rounds.length === 2 && Math.abs(r.rounds[0].pnl - -0.05) < 1e-9 && Math.abs(r.rounds[1].pnl - 0.08) < 1e-9,
      'E1 ★同秒四笔：executed_at 定序（UUID 序无关）→ 两回合各自独立', r.rounds.map((x) => x.pnl));
  ok(Math.abs(r.tokenPnl - official([s2, b2, s1, b1])) < 1e-9, 'E2 与引擎官方一致（引擎同款三级排序）');
}

// ── F. 买信号未匹配 → unknown（不冒充类型）；失败成交不进回合 ──
{
  seq = 0;
  const trades = [buy('2026-10-03T01:00:00Z', 0.2, 1000), buy('2026-10-03T01:01:00Z', 0.2, 800, { success: false, trade_status: 'failed' }), sell('2026-10-03T01:02:00Z', 1000, 0.30)];
  const r = attributeRounds(trades.filter((t) => t.success === true), () => null);
  ok(r.rounds.length === 1 && r.rounds[0].type === 'unknown', 'F1 失败成交被过滤；买信号未匹配归 unknown', r.rounds);
}

console.log(`回合口径盈亏归因单测：${pass} 通过，${fail} 失败`);
if (fail > 0) process.exit(1);
