#!/usr/bin/env node
/**
 * 「高而短的上涨腿」诊断·抽取（一次性 tmp 脚本；182 跑，只读零写库）
 *   把一个回测实验里「有成交买信号的票」的 fire 快照（每条成交买信号全量 trendFactors）/
 *   全部买信号精简行 / 卖信号 / 成交 / 逐票 ticks 打成一份 gz JSON，之后所有分析在本地零 DB 复算。
 *   外层格式与 tmp-type-study-extract.cjs 同款（可直接喂 tmp-golden-steady-lib.cjs 的 build()：
 *   firstExec=最早那条成交买信号；blocked=[]——样本口径=执行交易的票，用户 2026-12-02 裁定
 *   「买侧分析只看执行交易的票」）。
 *   ticks = wss_price_ticks 该票 [首笔, 锚+6h]（锚=最早成交买信号时刻），每票上限 8 万行，逐票 count 对账。
 * 用法（182）：RJ_ROOT=/home/ubuntu/richer-js NODE_PATH=/home/ubuntu/richer-js/node_modules node <本脚本> <实验id> [输出.json.gz]
 */
'use strict';
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const RJ = process.env.RJ_ROOT || '/home/ubuntu/richer-js';
require('dotenv').config({ path: path.join(RJ, 'config/.env') });
const { dbManager } = require(path.join(RJ, 'src/services/dbManager.js'));
const db = dbManager.getClient();
const EXP = process.argv[2];
const OUT = process.argv[3] || `/home/ubuntu/scratch-tallshort/exec-${String(EXP || '').slice(0, 8)}.json.gz`;
if (!EXP) { console.error('用法：<实验id> [输出.json.gz]'); process.exit(2); }
const HORIZON_MS = 6 * 3600 * 1000;
const MAX_ROWS = 80000;
const PAGE = 1000; // ⚠ PostgREST max-rows=1000：单页上限就是 1000，翻页须按「取满一页就继续」判断
const lower = (s) => String(s || '').toLowerCase();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const pageAll = async (makeQuery, pageSize) => {
  const out = []; let cur = null;
  for (;;) {
    let q = makeQuery().order('id', { ascending: true }).limit(pageSize);
    if (cur) q = q.gt('id', cur);
    const r = await q;
    if (r.error) throw new Error(r.error.message);
    out.push(...(r.data || []));
    if ((r.data || []).length < pageSize) break;
    cur = r.data[r.data.length - 1].id;
  }
  return out;
};

async function fetchTicks(addr, endIso) {
  const cols = 'id,block_time,block_number,log_index,trade_type,trader_address,sender_address,price_bnb,bnb_amount,token_amount,price_outlier,quote_token,platform';
  const out = []; let cur = null; let truncated = false; let err = null;
  for (;;) {
    let data = null;
    for (let attempt = 1; attempt <= 3 && !data; attempt++) {
      let q = db.from('wss_price_ticks').select(cols).eq('token_address', addr).lte('block_time', endIso).order('id', { ascending: true }).limit(PAGE);
      if (cur) q = q.gt('id', cur);
      const r = await q;
      if (r.error) { err = r.error.message; await sleep(800); continue; }
      data = r.data || [];
    }
    if (!data) return { rows: null, err: err || '取数失败', expected: null };
    out.push(...data);
    if (data.length < PAGE) break;
    cur = data[data.length - 1].id;
    if (out.length >= MAX_ROWS) { truncated = true; break; }
  }
  let expected = null;
  for (let attempt = 1; attempt <= 3 && expected === null; attempt++) {
    const c = await db.from('wss_price_ticks').select('id', { count: 'exact', head: true }).eq('token_address', addr).lte('block_time', endIso);
    if (!c.error && typeof c.count === 'number') expected = c.count; else await sleep(600);
  }
  if (expected !== null && !truncated && expected !== out.length) return { rows: null, err: `行数对账失败 ${out.length} ≠ ${expected}`, expected };
  return { rows: out, err: null, truncated, expected };
}

/** 买信号精简：成交信号保留全量 trendFactors（fire 时刻因子表=本研究的原料） */
function slimBuy(s, full) {
  const md = s.metadata || {};
  const o = {
    id: s.id, created_at: s.created_at, executed: s.executed === true, reason: s.reason,
    type: md.pointType && md.pointType.type, label: md.pointType && md.pointType.label, legId: md.signalGate && md.signalGate.legId, price: md.price,
    triggerNo: md.signalGate && md.signalGate.triggerNo,
    execution_status: md.execution_status, execution_reason: md.execution_reason,
    fpRetry: md.fpRetry || null,
    gateLayer: md.gateLayer ? { pass: md.gateLayer.pass, primary: md.gateLayer.primary, summary: md.gateLayer.summary, pointType: md.gateLayer.pointType } : null,
  };
  if (full) {
    o.trendFactors = md.trendFactors || null;
    o.pointType = md.pointType ? { type: md.pointType.type, label: md.pointType.label, policy: md.pointType.policy, version: md.pointType.version } : null;
    o.tokenCreateTime = md.tokenCreateTime || null;
  }
  return o;
}
function slimSell(s) {
  const md = s.metadata || {};
  return { id: s.id, created_at: s.created_at, executed: s.executed === true, reason: s.reason, strategyId: md.strategyId, strategyName: md.strategyName,
    profitPercent: md.profitPercent, holdDuration: md.holdDuration, buyPrice: md.buyPrice, price: md.price, execution_status: md.execution_status, execution_reason: md.execution_reason,
    sellDebounce: md.sellDebounce || null, sellPointType: md.sellPointType ? { type: md.sellPointType.type, policy: md.sellPointType.policy } : null,
    sellGateLayer: md.sellGateLayer ? { pass: md.sellGateLayer.pass, primary: md.sellGateLayer.primary } : null };
}

(async () => {
  const t00 = Date.now();
  const e = await db.from('experiments').select('id, experiment_name, status, trading_mode, config').eq('id', EXP).single();
  if (e.error) throw new Error(e.error.message);
  const cfg = e.data.config || {};
  const sr = cfg.strategyResolved || {};
  const bt = cfg.backtest || {};
  console.log(`实验 ${e.data.experiment_name} | ${e.data.status} | ${e.data.trading_mode} | 策略包 ${(sr.name || cfg.strategyId || '')} v${sr.version} | 模块 ${JSON.stringify(sr.modules || {})} | 窗口 ${bt.startTime || '—'} ~ ${bt.endTime || '—'} | 集合 ${bt.caseCollectionId || '(无)'}`);

  // ---- 信号 ----
  const sigs = await pageAll(() => db.from('strategy_signals').select('id, token_address, token_symbol, action, reason, metadata, created_at, executed').eq('experiment_id', EXP), 100);
  const byToken = new Map();
  const tok = (a) => { if (!byToken.has(a)) byToken.set(a, { addr: a, sym: '', buys: [], sells: [] }); return byToken.get(a); };
  for (const s of sigs) {
    if (s.action !== 'buy' && s.action !== 'sell') continue;
    const T = tok(lower(s.token_address));
    T.sym = T.sym || s.token_symbol || '';
    if (s.action === 'buy') T.buys.push(s); else T.sells.push(s);
  }
  const tokens = [];
  const byType = {};
  for (const T of byToken.values()) {
    T.buys.sort((x, y) => String(x.created_at).localeCompare(String(y.created_at)) || String(x.id).localeCompare(String(y.id)));
    const ex = T.buys.filter((s) => s.executed === true);
    if (!ex.length) continue; // 只留有成交买信号的票
    T.firstExec = { ...slimBuy(ex[0], true), metadata: { trendFactors: ex[0].metadata.trendFactors || null, tokenCreateTime: ex[0].metadata && ex[0].metadata.tokenCreateTime } };
    T.execBuys = ex.map((s) => slimBuy(s, true));
    T.blocked = [];
    T.allBuysSlim = T.buys.map((s) => slimBuy(s, s.executed === true));
    T.sells.sort((x, y) => String(x.created_at).localeCompare(String(y.created_at)) || String(x.id).localeCompare(String(y.id)));
    T.sells = T.sells.map(slimSell);
    delete T.buys;
    const ty = T.firstExec.type || '(null)';
    byType[ty] = (byType[ty] || 0) + 1;
    tokens.push(T);
  }
  tokens.sort((x, y) => String(x.firstExec.created_at).localeCompare(String(y.firstExec.created_at)));
  const nSigBuy = sigs.filter((s) => s.action === 'buy').length;
  console.log(`信号 ${sigs.length} 行（买 ${nSigBuy} / 卖 ${sigs.filter((s) => s.action === 'sell').length}）→ 有成交买信号的票 ${tokens.length}（成交买信号 ${tokens.reduce((a, T) => a + T.execBuys.length, 0)} 条；多次成交买入的票 ${tokens.filter((T) => T.execBuys.length > 1).length}）｜按首条成交类型 ${JSON.stringify(byType)}｜${((Date.now() - t00) / 1000).toFixed(1)}s`);

  // ---- 成交 ----
  const trades = await pageAll(() => db.from('trades').select('*').eq('experiment_id', EXP), 300);
  const tradeByToken = {};
  for (const t of trades) {
    const a = lower(t.token_address);
    if (!byToken.has(a) || !byToken.get(a).execBuys) continue;
    const md = t.metadata || {};
    const slim = { ...t, metadata: { ...md } };
    if (md && md.factors) { slim.metadata.factorKeys = Object.keys(md.factors); delete slim.metadata.factors; }
    (tradeByToken[a] = tradeByToken[a] || []).push(slim);
  }
  console.log(`成交 ${trades.length} 行（属于样本票的 ${Object.values(tradeByToken).reduce((a, b) => a + b.length, 0)} 行）｜${((Date.now() - t00) / 1000).toFixed(1)}s`);

  // ---- ticks ----
  const ticksOut = {}; let i = 0; let done = 0; let bad = 0; let trunc = 0; let totalRows = 0; let maxRows = 0; let maxAddr = ''; let checked = 0; let fullPages = 0;
  const worker = async () => {
    while (i < tokens.length) {
      const T = tokens[i++];
      const anchor = T.firstExec.created_at;
      const endIso = new Date(Date.parse(anchor) + HORIZON_MS).toISOString();
      const res = await fetchTicks(T.addr, endIso);
      done++;
      if (res.err || !res.rows) { bad++; console.log(`  ✗ ${T.addr} ${res.err || '取数失败'}`); ticksOut[T.addr] = { err: res.err || '取数失败' }; continue; }
      if (res.expected !== null) checked += (res.expected === res.rows.length) ? 1 : 0;
      if (res.truncated) trunc++;
      const rows = res.rows;
      const wallets = new Map(); const wid = (w) => { const k = lower(w); let v = wallets.get(k); if (v === undefined) { v = wallets.size; wallets.set(k, v); } return v; };
      if (!rows.length) { ticksOut[T.addr] = { err: '无行' }; continue; }
      const t0 = Date.parse(rows[0].block_time);
      const compact = new Array(rows.length);
      let quote = 0;
      for (let k = 0; k < rows.length; k++) {
        const r = rows[k];
        if (r.quote_token) quote++;
        compact[k] = [Date.parse(r.block_time) - t0, Number(r.price_bnb), Number(r.bnb_amount), r.trade_type === 'buy' ? 1 : 0, wid(r.sender_address || r.trader_address), r.block_number, r.log_index, r.price_outlier === false ? 0 : 1, Number(r.token_amount)];
      }
      if (rows.length > PAGE) fullPages++;
      ticksOut[T.addr] = { t0, end: endIso, truncated: res.truncated ? 1 : 0, expected: res.expected, quote, platform: rows[0].platform, wallets: [...wallets.keys()], ticks: compact };
      totalRows += rows.length;
      if (rows.length > maxRows) { maxRows = rows.length; maxAddr = T.addr; }
      if (done % 50 === 0) console.log(`  ticks 进度 ${done}/${tokens.length}（失败 ${bad}）｜累计 ${totalRows} 行｜${((Date.now() - t00) / 1000).toFixed(0)}s`);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  console.log(`ticks 完成：票 ${Object.keys(ticksOut).length}｜失败 ${bad}｜截断 ${trunc}｜行数对账通过 ${checked}｜多页票 ${fullPages}｜总行 ${totalRows}｜单票最大 ${maxRows}（${maxAddr}）｜${((Date.now() - t00) / 1000).toFixed(0)}s`);
  if (bad > 0 || checked !== Object.keys(ticksOut).length) { console.log('⚠ 存在取数失败或未对账的票——结果不可直接使用'); }

  const out = { exp: { id: e.data.id, name: e.data.experiment_name, status: e.data.status, createdAt: new Date().toISOString(), strategyId: cfg.strategyId, strategyResolved: sr || null, backtest: bt || null, positionManagement: cfg.positionManagement || null }, type: '*', collectionId: bt.caseCollectionId || null, tokens, trades: tradeByToken, profiles: {}, members: [], events: [], ticks: ticksOut };
  const json = JSON.stringify(out);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, zlib.gzipSync(Buffer.from(json), { level: 6 }));
  console.log(`已写 ${OUT}（明文 ${(json.length / 1048576).toFixed(1)} MB）`);
  dbManager.destroy?.();
  console.log('EXTRACT-DONE');
  process.exit(0);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
