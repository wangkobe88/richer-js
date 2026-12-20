#!/usr/bin/env node
/**
 * 实盘信号执行延迟分析（LAT 专题）——在 182 跑（重查询；本地只做单条读取，红线 #9）
 *
 * 读最近 live 实验信号的 metadata.latencyTrace（引擎 FourMemeWssTradingEngine 埋点，
 * 2026-12-20 起 live 进程落库）+ 关联 token 的 wss_price_ticks 的 received_at−block_time
 * 粗口径 WSS 延迟分布，输出买/卖两侧逐阶段 p50/p90/p99 与 Top 瓶颈。
 *
 * 用法（182 项目目录）：
 *   node scripts/latency/analyze-latency.cjs --exp <experimentId> [--hours 48]
 *   node scripts/latency/analyze-latency.cjs --exp <id> --since 2026-12-20T00:00:00Z --until 2026-12-21T00:00:00Z
 *   可选：--limit 500（信号行上限） --wss-limit 3000（每 token ticks 上限） --no-wss
 *
 * 口径提醒：
 * - latencyTrace.marks 全为 epoch ms 墙钟整数；phase 差值可能为负的异常值照实计入（不静默丢）。
 * - wss_price_ticks.block_time 为秒级整数（×1000 → 截断误差 0~1000ms 均匀分布），
 *   received_at−block_time 的 raw 分位含截断噪声；看 min/p10 与跨平台对比更接近真实传输延迟。
 * - 2026-12-16 live 提速 P0 之后部署；此前信号行无 latencyTrace，自动跳过并计数。
 */

'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../config/.env') });
const { dbManager } = require('../../src/services/dbManager');

function arg(name) {
  const i = process.argv.indexOf('--' + name);
  return i !== -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')
    ? process.argv[i + 1] : null;
}
function flag(name) { return process.argv.includes('--' + name); }

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  return sorted[base];
}
function fmt(v) {
  if (v == null || !Number.isFinite(v)) return '-';
  return String(Math.round(v * 10) / 10);
}

const STAGES = {
  buy: [
    ['wsLog→emit', 'wsLogAt', 'tickEmitAt'],
    ['emit→factorEmit', 'tickEmitAt', 'factorsUpdatedAt'],
    ['tickEmit→fire', 'tickEmitAt', 'fireAt'],
    ['fire→evalStart', 'fireAt', 'evalStartAt'],
    ['eval→saveStart', 'evalStartAt', 'signalSaveStartAt'],
    ['saveStart→saveEnd', 'signalSaveStartAt', 'signalSaveEndAt'],
    ['saveEnd→gateStart', 'signalSaveEndAt', 'gateStartAt'],
    ['gateStart→settleStart', 'gateStartAt', 'settleStartAt'],
    ['settleStart→settleEnd', 'settleStartAt', 'settleDoneAt'],
    ['settleEnd→prepareEnd', 'settleDoneAt', 'prepareDoneAt'],
    ['prepare→fp', 'prepareDoneAt', 'fpDoneAt'],
    ['fp→af', 'fpDoneAt', 'afDoneAt'],
    ['af→cheat', 'afDoneAt', 'cheatDoneAt'],
    ['cheat→bp', 'cheatDoneAt', 'bpDoneAt'],
    ['bp→gateEnd', 'bpDoneAt', 'gateEndAt'],
    ['gateEnd→preProcess', 'gateEndAt', 'preProcessAt'],
    ['preProcess→ps', 'preProcessAt', 'processSignalAt'],
    ['ps→execStart', 'processSignalAt', 'execStartAt'],
    ['execStart→liveExec', 'execStartAt', 'liveExecStartAt'],
    ['liveExec→balanceCheck', 'liveExecStartAt', 'balanceCheckDoneAt'],
    ['balanceCheck→buyCall', 'balanceCheckDoneAt', 'buyCallStartAt'],
    ['buyCall→traderBuy', 'buyCallStartAt', 'traderBuyStartAt'],
    ['traderBuy→decimals', 'traderBuyStartAt', 'decimalsDoneAt'],
    ['decimals→quote', 'decimalsDoneAt', 'quoteDoneAt'],
    ['quote→gasPrice', 'quoteDoneAt', 'gasPriceDoneAt'],
    ['gasPrice→estimate', 'gasPriceDoneAt', 'estimateDoneAt'],
    ['estimate→balanceBefore', 'estimateDoneAt', 'balanceBeforeDoneAt'],
    ['balanceBefore→sign', 'balanceBeforeDoneAt', 'signStartAt'],
    ['signStart→nonceReady', 'signStartAt', 'nonceReadyAt'],
    ['nonceReady→signed', 'nonceReadyAt', 'signedAt'],
    ['signed→broadcastResp', 'signedAt', 'broadcastResponseAt'],
    ['sign→broadcast', 'signStartAt', 'broadcastAt'],
    ['broadcast→receipt', 'broadcastAt', 'receiptAt'],
    ['receipt→buyCallEnd', 'receiptAt', 'buyCallEndAt'],
    ['buyCallEnd→recordTrade', 'buyCallEndAt', 'recordTradeDoneAt'],
    ['recordTrade→tradeRowSaved', 'recordTradeDoneAt', 'tradeRowSavedAt'],
    ['tradeRowSaved→psEnd', 'tradeRowSavedAt', 'processSignalEndAt'],
    ['psEnd→boughtMarked', 'processSignalEndAt', 'boughtMarkedAt'],
    ['boughtMarked→tokenStatusDbStart', 'boughtMarkedAt', 'tokenStatusDbStartAt'],
    ['tokenStatusDbStart→End', 'tokenStatusDbStartAt', 'tokenStatusDbEndAt'],
    ['tokenStatusDbEnd→buyStateReady', 'tokenStatusDbEndAt', 'buyStateReadyAt'],
    // Flap 路径特有（P0-2 并行段）
    ['traderBuy→prelude', 'traderBuyStartAt', 'preludeDoneAt'],
    ['prelude→estimate', 'preludeDoneAt', 'estimateDoneAt'],
    // 端到端
    ['E2E fire→broadcast', 'fireAt', 'broadcastAt'],
    ['E2E fire→receipt', 'fireAt', 'receiptAt'],
    ['E2E fire→buyStateReady', 'fireAt', 'buyStateReadyAt'],
    ['E2E wsLog→broadcast', 'wsLogAt', 'broadcastAt'],
    ['E2E tickEmit→broadcast', 'tickEmitAt', 'broadcastAt'],
  ],
  sell: [
    ['fire→evalStart', 'fireAt', 'evalStartAt'],
    ['fire→gateEnd', 'fireAt', 'gateEndAt'],
    ['gateEnd→ps', 'gateEndAt', 'processSignalAt'],
    ['ps→execStart', 'processSignalAt', 'execStartAt'],
    ['execStart→liveExec', 'execStartAt', 'liveExecStartAt'],
    ['liveExec→balanceRead', 'liveExecStartAt', 'balanceReadDoneAt'],
    ['balanceRead→sellCall', 'balanceReadDoneAt', 'sellCallStartAt'],
    ['sellCall→traderSell', 'sellCallStartAt', 'traderSellStartAt'],
    ['traderSell→decimals', 'traderSellStartAt', 'decimalsDoneAt'],
    ['traderSell→prelude', 'traderSellStartAt', 'preludeDoneAt'],
    ['decimals→balanceBefore', 'decimalsDoneAt', 'balanceBeforeDoneAt'],
    ['balanceBefore→allowance', 'balanceBeforeDoneAt', 'allowanceDoneAt'],
    ['allowance→estimate', 'allowanceDoneAt', 'estimateDoneAt'],
    ['prelude→allowance', 'preludeDoneAt', 'allowanceDoneAt'],
    ['prelude→estimate', 'preludeDoneAt', 'estimateDoneAt'],
    ['estimate→sign', 'estimateDoneAt', 'signStartAt'],
    ['signStart→nonceReady', 'signStartAt', 'nonceReadyAt'],
    ['nonceReady→signed', 'nonceReadyAt', 'signedAt'],
    ['signed→broadcastResp', 'signedAt', 'broadcastResponseAt'],
    ['sign→broadcast', 'signStartAt', 'broadcastAt'],
    ['broadcast→receipt', 'broadcastAt', 'receiptAt'],
    ['receipt→sellCallEnd', 'receiptAt', 'sellCallEndAt'],
    ['sellCallEnd→recordTrade', 'sellCallEndAt', 'recordTradeDoneAt'],
    ['recordTrade→tradeRowSaved', 'recordTradeDoneAt', 'tradeRowSavedAt'],
    ['tradeRowSaved→psEnd', 'tradeRowSavedAt', 'processSignalEndAt'],
    ['psEnd→statusStart', 'processSignalEndAt', 'statusStartAt'],
    ['statusStart→statusEnd', 'statusStartAt', 'statusEndAt'],
    ['E2E fire→broadcast', 'fireAt', 'broadcastAt'],
    ['E2E fire→receipt', 'fireAt', 'receiptAt'],
    ['E2E fire→statusEnd', 'fireAt', 'statusEndAt'],
  ],
};

function analyzeTraces(traces, kind) {
  const stages = STAGES[kind] || [];
  const out = [];
  for (const [label, a, b] of stages) {
    const vals = [];
    for (const t of traces) {
      const m = t.marks || {};
      if (Number.isFinite(m[a]) && Number.isFinite(m[b])) vals.push(m[b] - m[a]);
    }
    if (!vals.length) continue;
    vals.sort((x, y) => x - y);
    out.push({
      label,
      n: vals.length,
      p50: quantile(vals, 0.5),
      p90: quantile(vals, 0.9),
      p99: quantile(vals, 0.99),
      min: vals[0],
      max: vals[vals.length - 1],
    });
  }
  return out;
}

function printStages(title, rows) {
  console.log(`\n=== ${title} ===`);
  if (!rows.length) { console.log('  (无样本)'); return; }
  const w = Math.max(24, ...rows.map(r => r.label.length));
  console.log(`  ${'阶段'.padEnd(w - 4)}  n    p50(ms)  p90(ms)  p99(ms)  max(ms)`);
  for (const r of rows) {
    console.log(`  ${r.label.padEnd(w - 4)} ${String(r.n).padStart(3)}  ${fmt(r.p50).padStart(8)} ${fmt(r.p90).padStart(8)} ${fmt(r.p99).padStart(8)} ${fmt(r.max).padStart(8)}`);
  }
  const foc = rows.filter(r => r.label.startsWith('E2E') || /settleStart→settleEnd|saveStart→saveEnd|sign→broadcast|broadcast→receipt/.test(r.label));
  if (foc.length) {
    console.log(`  -- 关键段（p50 / p90）--`);
    for (const r of foc) console.log(`     ${r.label}: ${fmt(r.p50)} / ${fmt(r.p90)} ms`);
  }
}

async function main() {
  const expId = arg('exp');
  if (!expId) {
    console.error('用法: node scripts/latency/analyze-latency.cjs --exp <experimentId> [--hours 48] [--since ISO --until ISO] [--limit 500] [--wss-limit 3000] [--no-wss]');
    process.exit(1);
  }
  const hours = arg('hours') ? Number(arg('hours')) : 48;
  const until = arg('until') ? new Date(arg('until')) : new Date();
  const since = arg('since') ? new Date(arg('since')) : new Date(until.getTime() - hours * 3600 * 1000);
  const limit = arg('limit') ? Number(arg('limit')) : 500;
  const wssLimit = arg('wss-limit') ? Number(arg('wss-limit')) : 3000;
  const sb = dbManager.getClient();

  console.log(`窗口 ${since.toISOString()} ~ ${until.toISOString()} | exp=${expId}`);

  const { data: signals, error: sigErr } = await sb
    .from('strategy_signals')
    .select('id, action, signal_type, token_address, created_at, executed, metadata')
    .eq('experiment_id', expId)
    .gte('created_at', since.toISOString())
    .lte('created_at', until.toISOString())
    .order('id', { ascending: false })
    .limit(limit);
  if (sigErr) { console.error('查询 strategy_signals 失败:', sigErr.message); process.exit(1); }
  console.log(`信号行 ${signals.length}（上限 ${limit}）`);

  let noTrace = 0;
  const buyTraces = [];
  const sellTraces = [];
  const tokens = new Set();
  const outcomes = {};
  for (const s of signals) {
    if (s.token_address) tokens.add(String(s.token_address).toLowerCase());
    const tr = s.metadata && s.metadata.latencyTrace;
    if (!tr || !tr.marks) { noTrace++; continue; }
    outcomes[`${tr.kind || s.action}:${tr.outcome || '-'}`] = (outcomes[`${tr.kind || s.action}:${tr.outcome || '-'}`] || 0) + 1;
    if (tr.kind === 'sell' || s.action === 'sell') sellTraces.push(tr);
    else buyTraces.push(tr);
  }
  console.log(`含 latencyTrace ${buyTraces.length + sellTraces.length} 条（无埋点/旧行 ${noTrace}；outcome: ${JSON.stringify(outcomes)}）`);
  const elLags = [...buyTraces, ...sellTraces].map(t => t.elLag99Ms).filter(v => Number.isFinite(v));
  if (elLags.length) {
    elLags.sort((a, b) => a - b);
    console.log(`事件循环 p99 滞后（ms）：p50=${fmt(quantile(elLags, 0.5))} p90=${fmt(quantile(elLags, 0.9))} max=${fmt(elLags[elLags.length - 1])}`);
  }

  printStages('BUY 阶段延迟', analyzeTraces(buyTraces, 'buy'));
  printStages('SELL 阶段延迟', analyzeTraces(sellTraces, 'sell'));

  // 按 outcome 拆买侧 E2E（executed 是实际下单样本；blocked 也能看去抖/落库/门层）
  for (const oc of ['executed', 'blocked']) {
    const sub = buyTraces.filter(t => (t.outcome || '') === oc);
    if (!sub.length) continue;
    const rows = analyzeTraces(sub, 'buy').filter(r => r.label === 'E2E fire→broadcast' || r.label === 'E2E fire→receipt' || r.label === 'E2E fire→buyStateReady');
    if (rows.length) printStages(`BUY outcome=${oc} (${sub.length})`, rows);
  }

  // settle 等待单独统计（waitIdle 占比）
  const settleVals = buyTraces.map(t => t.marks && Number.isFinite(t.marks.settleStartAt) && Number.isFinite(t.marks.settleDoneAt)
    ? t.marks.settleDoneAt - t.marks.settleStartAt : null).filter(v => v != null);
  if (settleVals.length) {
    const sorted = settleVals.slice().sort((a, b) => a - b);
    const gt500 = settleVals.filter(v => v > 500).length;
    const gt2000 = settleVals.filter(v => v > 2000).length;
    const gt3900 = settleVals.filter(v => v > 3900).length;
    console.log(`\nsettle 等待（buy n=${settleVals.length}）：p50=${fmt(quantile(sorted, 0.5))} p90=${fmt(quantile(sorted, 0.9))} p99=${fmt(quantile(sorted, 0.99))} max=${fmt(sorted[sorted.length - 1])} ms | >500ms ${gt500} >2s ${gt2000} >3.9s(近帽) ${gt3900}`);
  }

  // WSS 粗口径：关联 token 的 wss_price_ticks received_at−block_time
  if (!flag('no-wss') && tokens.size) {
    const byPlatform = new Map();
    let fetched = 0;
    for (const token of [...tokens].slice(0, 60)) {
      const { data: rows, error } = await sb
        .from('wss_price_ticks')
        .select('block_time, received_at, platform')
        .eq('token_address', token)
        .gte('block_time', since.toISOString())
        .order('id', { ascending: false })
        .limit(wssLimit);
      if (error) { console.warn(`wss_price_ticks 查询失败 token=${token}: ${error.message}`); continue; }
      fetched += (rows || []).length;
      for (const r of rows || []) {
        if (!r.received_at || !r.block_time) continue;
        const bt = new Date(r.block_time).getTime();
        const rt = new Date(r.received_at).getTime();
        if (!Number.isFinite(bt) || !Number.isFinite(rt)) continue;
        const key = r.platform || 'unknown';
        if (!byPlatform.has(key)) byPlatform.set(key, []);
        byPlatform.get(key).push(rt - bt);
      }
    }
    console.log(`\nWSS 粗口径 received_at−block_time（${tokens.size} 个信号 token 中取前 60，ticks=${fetched}；block_time 秒精度含 0~1000ms 截断噪声）：`);
    for (const [plat, vals] of byPlatform) {
      vals.sort((a, b) => a - b);
      console.log(`  ${plat.padEnd(10)} n=${String(vals.length).padStart(6)}  min=${fmt(vals[0])}  p10=${fmt(quantile(vals, 0.1))}  p50=${fmt(quantile(vals, 0.5))}  p90=${fmt(quantile(vals, 0.9))}  p99=${fmt(quantile(vals, 0.99))} ms`);
    }
  }
}

main().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exit(1);
});
