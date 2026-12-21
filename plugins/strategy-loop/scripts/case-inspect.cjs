#!/usr/bin/env node
'use strict';
/**
 * 实验 Case 数据包检查器（182 只读；v0.2.20 实验 Case 分析与解决任务）。
 *
 * 用途：给定「实验 + 代币」（或 signals 页 URL），拉取该 Case 的全量诊断数据并输出单个 JSON：
 *   - 实验配置摘要（激活 pointType / 卡牌额度 / 策略包 / ws 关键开关）
 *   - 策略包腿定义（买腿/卖腿 condition、signalGate、确认窗）——用于核对「为什么没买 / 为什么被拦」
 *   - token 事件（token_create / graduation / token_quote_set）与 token_profiles 分类
 *   - 全部 strategy_signals（含被门链拒的信号）：触发腿 / pointType 快照 / 门层/因子门拦截臂与因子值 /
 *     卖点类型 / 卖出过滤门 / 去抖 / 成交结果 / 火帧 trendFactors
 *   - 全部 trades（买入记录/卖出记录/卡牌/元数据摘要）+ 简单回合与盈亏
 *   - wss_price_ticks 摘要、前 N 条前期 ticks（默认 120）、1m/5m K 线（全生命周期分桶）、
 *     阶段成交量（前 60s / 1-3min / 3-10min / 10min+）、参与结构（钱包/金额分档/等额簇/区块捆绑）
 *   - 每条信号前后窗统计（买点前 10/30/60s 成交与价格、买点后 5s~300s 价格、MFE/MAE）
 *
 * 用法（在 182 工作树内，service key；本地不跑重查询）：
 *   node plugins/strategy-loop/scripts/case-inspect.cjs \
 *     --url 'http://localhost:3010/experiment/<expId>/signals#token=<addr>' \
 *     --out strategy-loop-runs/<RUN_ID>/cases/case-<token>.inspect.json
 *   node plugins/strategy-loop/scripts/case-inspect.cjs --exp <expId> --token <addr[,addr2]> \
 *     --out-dir strategy-loop-runs/<RUN_ID>/cases/ [--ticks-out <file|dir>] [--full-metadata]
 *
 * 选项：
 *   --exp <expId> --token <addr>    实验 + 代币（--token 可重复或逗号分隔）
 *   --url/--case-url <url>          signals 页 URL（解析 /experiment/<id>/... 与 #token=/ ?token=）
 *   --case <expId>:<token>          或直接给出实验:代币
 *   --out <file>                    单 case 输出文件；多 case 输出 batch JSON
 *   --out-dir <dir>                 每 case 写 case-<token>.inspect.json
 *   --ticks-out <file|dir>          导出 normalized reliable ticks JSONL 供逐 tick 深挖（长生命周期按需）
 *   --early-ticks <N>               前期 ticks 返回条数（默认 120）
 *   --kline-max-bars <N>            1m/5m K 线各自最多返回条数（默认 360/288，可用单值覆盖）
 *   --focus-sec <N>                 信号前后统计窗（默认 60s）
 *   --max-ticks <N>                 ticks 拉取上限（默认 200000；超限截断并告警）
 *   --full-metadata                 信号/成交保留完整 metadata（默认只保留紧凑字段）
 *
 * 纯函数（parseCaseUrl / parseCaseSpec / summarizeSignal / summarizeTrades / computeParticipation /
 * windowStats / volumePhases / signalContexts / buildCaseReport）可零 DB 零网络单测直接 require。
 */
const fs = require('fs');
const path = require('path');
const gShape = require('./golden-shape-scan.cjs');

const REPO_ROOT = process.env.RJ_ROOT || path.resolve(__dirname, '..', '..', '..');
const SCHEMA_VERSION = 1;
const TICK_COLS = 'id,trade_type,trader_address,sender_address,price_bnb,bnb_amount,block_number,block_time,log_index,price_outlier,tx_hash,quote_token';

function isNum(v) { return typeof v === 'number' && Number.isFinite(v); }
function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function round2(v) { return isNum(v) ? +v.toFixed(2) : null; }
function round6(v) { return isNum(v) ? +v.toFixed(6) : null; }
function roundPrice(v) { return isNum(v) ? Number(v.toPrecision(6)) : null; }
function pct(from, to) { if (!isNum(from) || !isNum(to) || !(from > 0)) return null; return round2((to / from - 1) * 100); }
function toMs(iso) { if (!iso) return null; const t = Date.parse(iso); return Number.isFinite(t) ? t : null; }
function median(arr) {
  const a = arr.filter((x) => isNum(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : +((a[m - 1] + a[m]) / 2).toFixed(6);
}
function sum(arr, fn) { let s = 0; for (const x of arr) s += fn(x); return s; }

// ───────────────────────── URL / 输入解析 ─────────────────────────

function parseCaseUrl(input) {
  const s = String(input || '').trim();
  if (!s) throw new Error('case URL 为空');
  const expMatch = s.match(/\/experiment\/([0-9a-fA-F-]{32,36})(?:\/|$|[?#])/);
  const tokMatch = s.match(/[#?&]token=(0x[0-9a-fA-F]{40})/);
  const expId = expMatch ? expMatch[1].toLowerCase() : null;
  const token = tokMatch ? tokMatch[1].toLowerCase() : null;
  if (!expId || !token) throw new Error(`无法从 URL 解析实验/代币（须含 /experiment/<expId> 与 #token= 或 ?token=）：${s}`);
  return { expId, token };
}

function parseCaseSpec(spec) {
  const s = String(spec || '').trim();
  if (!s) throw new Error('case 规格为空');
  if (/^https?:\/\//i.test(s) || /\/experiment\//.test(s)) return parseCaseUrl(s);
  const m = s.match(/^([0-9a-fA-F-]{32,36})[:|,](0x[0-9a-fA-F]{40})$/);
  if (!m) throw new Error(`--case 须为 URL 或 <expId>:<token>：${s}`);
  return { expId: m[1].toLowerCase(), token: m[2].toLowerCase() };
}

// ───────────────────────── 信号摘要 ─────────────────────────

function pickGate(g) {
  return {
    arm: g.id || g.code || g.arm || null,
    code: g.code || null,
    label: g.label || null,
    value: g.value ?? null,
    line: g.line || null,
    category: g.category || g.group || null,
    group: g.group || null,
    hit: g.hit ?? null,
    blocked: g.blocked === true,
    activated: g.activated === true,
    source: g.source || null,
  };
}

function compactActFront(v) {
  if (!isObj(v)) return null;
  const c = isObj(v.computed) ? v.computed : null;
  return {
    policy: v.policy ?? null,
    status: v.status ?? null,
    act: c ? (c.act ?? null) : null,
    arm: c ? (c.arm ?? null) : null,
    sbw: c ? (c.sbw ?? null) : null,
    path: c ? (c.path ?? null) : null,
    wash: c ? (c.wash ?? null) : null,
    model: c ? (c.model ?? null) : null,
    trace: c && isObj(c.trace) ? c.trace : null,
    stallRestart: c && isObj(c.stallRestart) ? { hit: c.stallRestart.hit ?? null, fail: c.stallRestart.fail || null } : null,
  };
}

function compactCheatCheck(v) {
  if (!isObj(v)) return null;
  const c = isObj(v.computed) ? v.computed : null;
  const out = {
    status: v.status ?? null,
    policy: v.policy ?? null,
    grade: c ? (c.grade ?? null) : null,
    model: c ? (c.model ?? null) : null,
    computedStatus: c ? (c.status ?? null) : null,
    reason: c ? (c.reason ?? null) : null,
    exempt: c ? (c.exempt ?? null) : null,
    denied: c ? (c.denied ?? null) : null,
    levels: v.levels || null,
  };
  if (isObj(c) && isObj(c.computed)) out.computed = c.computed;
  return out;
}

function compactBuyPoint(v) {
  if (!isObj(v)) return null;
  const a = isObj(v.assessment) ? v.assessment : null;
  return {
    passed: v.passed ?? null,
    status: v.status ?? null,
    policy: v.policy ?? null,
    rule: a ? (a.rule ?? null) : null,
    bucket: a ? (a.bucket ?? null) : null,
    prob: a ? (a.prob ?? null) : null,
    passLevels: v.passLevels || null,
    stuffingEqWallets: v.stuffingEqWallets ?? null,
  };
}

function compactTpaGate(v) {
  if (!isObj(v)) return null;
  const out = { policy: v.policy ?? null, status: v.status ?? null, pass: v.pass ?? null, hit: v.hit ?? null, code: v.code ?? null, reason: v.reason ?? null };
  if (isObj(v.conviction)) out.conviction = v.conviction;
  return out;
}

function compactSellGateLayer(v) {
  if (!isObj(v)) return null;
  const rows = Array.isArray(v.rows) ? v.rows : [];
  const pick = (r) => ({
    arm: r.id || r.code || null,
    label: r.label || null,
    kind: r.kind || null,
    blocked: r.blocked === true,
    activated: r.activated === true,
    hit: r.hit ?? null,
    exempt: r.exempt || null,
    value: r.value ?? null,
    line: r.line ?? null,
    offBy: r.offBy || null,
    triggerRule: r.triggerRule || null,
  });
  return {
    version: v.v ?? v.version ?? null,
    pass: v.pass ?? null,
    blocked: rows.filter((r) => r && r.blocked === true).map(pick),
    exemptions: rows.filter((r) => r && r.exempt).map(pick),
    rows: rows.map(pick),
  };
}

function summarizeSignal(row, opts = {}) {
  const m = isObj(row.metadata) ? row.metadata : {};
  const fc = isObj(m.factorCheck) ? m.factorCheck : null;
  const gates = fc && Array.isArray(fc.gates) ? fc.gates : [];
  const blockedGates = gates.filter((g) => g && g.blocked === true).map(pickGate);
  const relevantGates = gates.filter((g) => g && (g.blocked === true || g.activated === true)).map(pickGate);
  const pt = isObj(m.pointType) ? m.pointType : (isObj(m.gateLayer) && isObj(m.gateLayer.pointType) ? m.gateLayer.pointType : null);
  const sg = isObj(m.signalGate) ? m.signalGate : null;
  const gl = isObj(m.gateLayer) ? m.gateLayer : null;
  const sgt = isObj(m.sellPointType) ? m.sellPointType : null;
  const tr = isObj(m.tradeResult) ? m.tradeResult : null;
  const out = {
    id: row.id ?? null,
    signalType: row.signal_type || null,
    action: row.action ?? null,
    confidence: row.confidence ?? null,
    createdAt: row.created_at || null,
    executed: row.executed === true,
    price: row.price ?? m.price ?? null,
    reason: row.reason ?? null,
    strategyName: m.strategyName ?? row.strategy_name ?? null,
    strategyId: m.strategyId ?? row.strategy_id ?? null,
    executionStatus: m.execution_status ?? null,
    executionReason: m.execution_reason ?? null,
    pointType: pt ? {
      type: pt.type ?? null,
      label: pt.label ?? null,
      version: pt.version ?? null,
      snapshot: isObj(pt.snapshot) ? pt.snapshot : null,
      policy: isObj(pt.policy) ? {
        actFront: pt.policy.actFront ?? null,
        buyPoint: pt.policy.buyPoint ?? null,
        cheatCheck: pt.policy.cheatCheck ?? null,
        tpaCheck: pt.policy.tpaCheck ?? null,
        factorCheckArms: pt.policy.factorCheckArms ?? null,
        factorCheckArmActivate: Array.isArray(pt.policy.factorCheckArmActivate) ? pt.policy.factorCheckArmActivate : null,
      } : null,
    } : null,
    signalGate: sg ? {
      legId: sg.legId ?? null,
      triggerNo: sg.triggerNo ?? null,
      maxTriggers: sg.maxTriggers ?? null,
      fpRetry: sg.fpRetry ?? null,
      cheatRecheck: sg.cheatRecheck ?? null,
      bpPassLevels: sg.bpPassLevels || null,
      error: sg.error ?? null,
    } : null,
    gateLayer: gl ? {
      pass: gl.pass ?? null,
      primary: gl.primary || null,
      summary: gl.summary || null,
      source: gl.source ?? null,
      pointType: isObj(gl.pointType) ? { type: gl.pointType.type ?? null, label: gl.pointType.label ?? null, version: gl.pointType.version ?? null } : null,
      activation: gl.activation || null,
      snapshot: gl.snapshot || null,
    } : null,
    factorCheck: fc ? {
      pass: fc.pass ?? null,
      status: fc.status ?? null,
      reason: fc.reason ?? null,
      version: fc.version ?? null,
      totalGates: Array.isArray(fc.gates) ? fc.gates.length : null,
      blockedCount: blockedGates.length,
      blockedGates,
      relevantGates,
    } : null,
    actFrontGate: compactActFront(m.actFrontGate),
    cheatCheck: compactCheatCheck(m.cheatCheck),
    buyPoint: compactBuyPoint(m.buyPoint),
    tpaGate: compactTpaGate(m.tpaGate),
    sellPointType: sgt ? { type: sgt.type ?? null, label: sgt.label ?? null, version: sgt.version ?? null, policy: sgt.policy || null, snapshot: sgt.snapshot || null } : null,
    sellGateLayer: compactSellGateLayer(m.sellGateLayer),
    sellDebounce: isObj(m.sellDebounce) ? m.sellDebounce : null,
    tradeResult: tr ? { success: tr.success ?? null, reason: tr.reason ?? null, tradeId: tr.tradeId ?? null } : null,
    trendFactors: opts.trendFactors !== false && isObj(m.trendFactors) ? m.trendFactors : null,
  };
  if (opts.fullMetadata) out.metadata = m;
  return out;
}

// ───────────────────────── 成交记录摘要 ─────────────────────────

function pickTradeMetadata(meta) {
  if (!isObj(meta)) return null;
  const keep = ['bnbUsd', 'method', 'txHash', 'protocol', 'signalId', 'cardTrade', 'loopCount', 'pointType', 'timestamp', 'amountInBnb', 'bnbReceived', 'sellPercentage', 'sellReason', 'sellLegId', 'strategyId'];
  const out = {};
  for (const k of keep) if (meta[k] !== undefined) out[k] = meta[k];
  return out;
}

function buildTradesSummary(rows) {
  const list = [...(rows || [])].sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  const ok = list.filter((t) => t && t.success === true);
  const buys = ok.filter((t) => t.trade_direction === 'buy');
  const sells = ok.filter((t) => t.trade_direction === 'sell');
  const buyBnb = sum(buys.filter((t) => !t.input_currency || String(t.input_currency).toUpperCase() === 'BNB'), (t) => Number(t.input_amount) || 0);
  const sellBnb = sum(sells.filter((t) => !t.output_currency || String(t.output_currency).toUpperCase() === 'BNB'), (t) => Number(t.output_amount) || 0);
  const pnl = sellBnb - buyBnb;
  const rounds = [];
  const open = [];
  for (const t of ok) {
    if (t.trade_direction === 'buy') {
      open.push({ buy: t, sells: [] });
    } else if (t.trade_direction === 'sell') {
      if (open.length) open[0].sells.push(t);
      else rounds.push({ buy: null, sells: [t], orphanSell: true });
    }
  }
  for (const o of open) rounds.push(o);
  const roundsSummary = rounds.map((r, i) => {
    const b = r.buy;
    const ss = r.sells || [];
    const inBnb = b && (!b.input_currency || String(b.input_currency).toUpperCase() === 'BNB') ? Number(b.input_amount) || 0 : 0;
    const outBnb = sum(ss.filter((s) => !s.output_currency || String(s.output_currency).toUpperCase() === 'BNB'), (s) => Number(s.output_amount) || 0);
    const firstSellAt = ss.length ? ss[0].created_at : null;
    const buyAtMs = b ? toMs(b.created_at) : null;
    const sellAtMs = firstSellAt ? toMs(firstSellAt) : null;
    return {
      round: i + 1,
      buyAt: b ? b.created_at : null,
      buyExecutedAt: b ? b.executed_at || null : null,
      buyBnb: round6(inBnb),
      sellCount: ss.length,
      firstSellAt,
      lastSellAt: ss.length ? ss[ss.length - 1].created_at : null,
      sellBnb: round6(outBnb),
      pnlBnb: round6(outBnb - inBnb),
      roiPct: inBnb > 0 ? round2(((outBnb - inBnb) / inBnb) * 100) : null,
      holdSec: buyAtMs != null && sellAtMs != null ? round2((sellAtMs - buyAtMs) / 1000) : null,
      orphanSell: r.orphanSell === true || !b,
    };
  });
  return {
    total: list.length,
    successful: ok.length,
    failed: list.filter((t) => t && t.success !== true).length,
    buyCount: list.filter((t) => t.trade_direction === 'buy').length,
    sellCount: list.filter((t) => t.trade_direction === 'sell').length,
    totalBuyBnb: round6(buyBnb),
    totalSellBnb: round6(sellBnb),
    netPnlBnb: round6(pnl),
    roiPct: buyBnb > 0 ? round2((pnl / buyBnb) * 100) : null,
    rounds: roundsSummary,
    list: list.map((t) => ({
      id: t.id ?? null,
      signalId: t.signal_id ?? null,
      direction: t.trade_direction ?? null,
      status: t.trade_status ?? null,
      success: t.success === true,
      createdAt: t.created_at ?? null,
      executedAt: t.executed_at ?? null,
      inputCurrency: t.input_currency ?? null,
      inputAmount: Number(t.input_amount) || null,
      outputCurrency: t.output_currency ?? null,
      outputAmount: Number(t.output_amount) || null,
      unitPrice: Number(t.unit_price) || null,
      soldCards: t.sold_cards ?? null,
      metadata: pickTradeMetadata(t.metadata),
    })),
  };
}

function summarizeTrades(rows, opts = {}) {
  const out = buildTradesSummary(rows);
  if (opts.fullMetadata) {
    out.list = out.list.map((x, i) => ({ ...x, fullMetadata: (rows || [])[i] && (rows || [])[i].metadata }));
  }
  return out;
}

// ───────────────────────── ticks / 窗口统计 ─────────────────────────

function normalizeTicks(rows) {
  const out = [];
  for (const r of rows || []) {
    const n = gShape.normalizeTick(r);
    if (!n) continue;
    n.txHash = r.tx_hash || null;
    n.quoteToken = r.quote_token || null;
    out.push(n);
  }
  return gShape.sortChainOrder(out);
}

function windowStats(ticks, fromMs, toMs_) {
  const arr = (ticks || []).filter((t) => t.t >= fromMs && t.t <= toMs_);
  const buys = arr.filter((t) => t.type === 'buy');
  const sells = arr.filter((t) => t.type === 'sell');
  const wallets = new Set();
  const blocks = new Set();
  let hi = -Infinity; let lo = Infinity;
  for (const t of arr) {
    if (t.wallet) wallets.add(t.wallet);
    blocks.add(t.bn);
    if (t.price > hi) hi = t.price;
    if (t.price < lo) lo = t.price;
  }
  const buyBnb = sum(buys, (t) => t.bnb);
  const sellBnb = sum(sells, (t) => t.bnb);
  const first = arr[0]; const last = arr[arr.length - 1];
  return {
    from: Number.isFinite(fromMs) ? new Date(fromMs).toISOString() : null,
    to: Number.isFinite(toMs_) ? new Date(toMs_).toISOString() : null,
    ticks: arr.length,
    buyTrades: buys.length,
    sellTrades: sells.length,
    buyBnb: round6(buyBnb),
    sellBnb: round6(sellBnb),
    netBnb: round6(buyBnb - sellBnb),
    volBnb: round6(buyBnb + sellBnb),
    wallets: wallets.size,
    blocks: blocks.size,
    priceStart: first ? roundPrice(first.price) : null,
    priceEnd: last ? roundPrice(last.price) : null,
    high: arr.length ? roundPrice(hi) : null,
    low: arr.length ? roundPrice(lo) : null,
    changePct: first && last ? pct(first.price, last.price) : null,
    rangePct: arr.length ? pct(lo, hi) : null,
  };
}

function computeParticipation(ticks, opts = {}) {
  const fromMs = opts.fromMs != null ? opts.fromMs : -Infinity;
  const toMs_ = opts.toMs != null ? opts.toMs : Infinity;
  const topN = opts.topWallets != null ? opts.topWallets : 10;
  const arr = (ticks || []).filter((t) => t.t >= fromMs && t.t <= toMs_);
  const buys = arr.filter((t) => t.type === 'buy');
  const sells = arr.filter((t) => t.type === 'sell');
  const walletMap = new Map();
  const ensure = (w) => {
    const k = w || '(unknown)';
    if (!walletMap.has(k)) walletMap.set(k, { wallet: k, buyTrades: 0, buyBnb: 0, sellTrades: 0, sellBnb: 0 });
    return walletMap.get(k);
  };
  const buyAmounts = [];
  for (const t of buys) {
    const w = ensure(t.wallet);
    w.buyTrades++; w.buyBnb += t.bnb;
    buyAmounts.push(t.bnb);
  }
  for (const t of sells) {
    const w = ensure(t.wallet);
    w.sellTrades++; w.sellBnb += t.bnb;
  }
  const wallets = [...walletMap.values()].map((w) => ({
    wallet: w.wallet,
    buyTrades: w.buyTrades,
    buyBnb: round6(w.buyBnb),
    sellTrades: w.sellTrades,
    sellBnb: round6(w.sellBnb),
    netBnb: round6(w.buyBnb - w.sellBnb),
  }));
  const buyWallets = wallets.filter((w) => w.buyTrades > 0);
  const totalBuyBnb = sum(buys, (t) => t.bnb);
  const sortedBuy = [...buyAmounts].sort((a, b) => a - b);
  const topWallets = [...buyWallets].sort((a, b) => b.buyBnb - a.buyBnb || b.buyTrades - a.buyTrades).slice(0, topN);
  const top5BuyBnb = sum(topWallets.slice(0, 5), (w) => w.buyBnb);
  const smallBuyCount = buyAmounts.filter((x) => x < 0.05).length;
  const sizeBuckets = [
    { label: '<0.05 BNB', min: 0, max: 0.05 },
    { label: '0.05-0.14 BNB', min: 0.05, max: 0.14 },
    { label: '0.14-0.5 BNB', min: 0.14, max: 0.5 },
    { label: '>=0.5 BNB', min: 0.5, max: Infinity },
  ].map((b) => {
    const xs = buyAmounts.filter((x) => x >= b.min && x < b.max);
    return { label: b.label, trades: xs.length, bnb: round6(sum(xs, (x) => x)), sharePct: buyAmounts.length ? round2((xs.length / buyAmounts.length) * 100) : null };
  });
  const eqMap = new Map();
  for (const t of buys) {
    if (!(t.bnb > 0)) continue;
    const k = t.bnb.toFixed(4);
    if (!eqMap.has(k)) eqMap.set(k, { amountBnb: Number(k), wallets: new Set(), trades: 0, totalBnb: 0 });
    const g = eqMap.get(k);
    g.wallets.add(t.wallet || '(unknown)');
    g.trades++;
    g.totalBnb += t.bnb;
  }
  const sameAmountGroups = [...eqMap.values()]
    .filter((g) => g.wallets.size >= 3)
    .map((g) => ({ amountBnb: g.amountBnb, wallets: g.wallets.size, trades: g.trades, totalBnb: round6(g.totalBnb), sampleWallets: [...g.wallets].slice(0, 5) }))
    .sort((a, b) => b.wallets - a.wallets || b.trades - a.trades)
    .slice(0, 10);
  const blockMap = new Map();
  for (const t of buys) {
    if (!blockMap.has(t.bn)) blockMap.set(t.bn, { blockNumber: t.bn, buyTrades: 0, wallets: new Set(), buyBnb: 0, amounts: [] });
    const b = blockMap.get(t.bn);
    b.buyTrades++; b.wallets.add(t.wallet || '(unknown)'); b.buyBnb += t.bnb; b.amounts.push(t.bnb);
  }
  const topBlocks = [...blockMap.values()]
    .sort((a, b) => b.wallets.size - a.wallets.size || b.buyBnb - a.buyBnb)
    .slice(0, 10)
    .map((b) => ({
      blockNumber: b.blockNumber,
      buyTrades: b.buyTrades,
      buyWallets: b.wallets.size,
      buyBnb: round6(b.buyBnb),
      medianBuyBnb: round6(median(b.amounts)),
      maxBuyBnb: round6(Math.max(...b.amounts)),
    }));
  const multiWalletBlockBuys = [...blockMap.values()].filter((b) => b.wallets.size >= 2).reduce((s, b) => s + b.buyTrades, 0);
  return {
    from: isFinite(fromMs) ? new Date(fromMs).toISOString() : null,
    to: isFinite(toMs_) ? new Date(toMs_).toISOString() : null,
    ticks: arr.length,
    buys: buys.length,
    sells: sells.length,
    buyBnb: round6(totalBuyBnb),
    sellBnb: round6(sum(sells, (t) => t.bnb)),
    netBnb: round6(totalBuyBnb - sum(sells, (t) => t.bnb)),
    wallets: wallets.length,
    buyWallets: buyWallets.length,
    avgBuyBnb: buyAmounts.length ? round6(totalBuyBnb / buyAmounts.length) : null,
    medianBuyBnb: round6(median(buyAmounts)),
    maxBuyBnb: buyAmounts.length ? round6(Math.max(...buyAmounts)) : null,
    smallBuySharePct: buyAmounts.length ? round2((smallBuyCount / buyAmounts.length) * 100) : null,
    top5BuySharePct: totalBuyBnb > 0 ? round2((top5BuyBnb / totalBuyBnb) * 100) : null,
    topWallets,
    sizeBuckets,
    sameAmountGroups,
    topBlocks,
    multiWalletBlockBuySharePct: buys.length ? round2((multiWalletBlockBuys / buys.length) * 100) : null,
  };
}

function volumePhases(ticks) {
  if (!ticks || !ticks.length) return [];
  const t0 = ticks[0].t;
  const phases = [
    { key: 'first_60s', label: '前 60s', from: 0, to: 60 },
    { key: 'min_1_3', label: '1-3min', from: 60, to: 180 },
    { key: 'min_3_10', label: '3-10min', from: 180, to: 600 },
    { key: 'after_10min', label: '10min+', from: 600, to: Infinity },
  ];
  return phases.map((p) => {
    const fromMs = t0 + p.from * 1000;
    const toMs_ = p.to === Infinity ? Infinity : t0 + p.to * 1000 - 1;
    const s = windowStats(ticks, fromMs, toMs_);
    return { key: p.key, label: p.label, fromSec: p.from, toSec: p.to === Infinity ? null : p.to, ...s };
  });
}

function signalContexts(ticks, signals, opts = {}) {
  const focusSec = opts.focusSec != null ? Number(opts.focusSec) : 60;
  const subWindows = [...new Set([10, 30, 60].filter((s) => s <= focusSec))];
  const offsets = [5, 10, 30, 60, 300];
  const out = [];
  for (const s of signals || []) {
    const t = toMs(s.created_at || s.createdAt);
    if (t == null) continue;
    const anchorIdx = ticks.findLastIndex ? ticks.findLastIndex((tk) => tk.t <= t) : (() => { let idx = -1; for (let i = 0; i < ticks.length; i++) if (ticks[i].t <= t) idx = i; return idx; })();
    const anchorTick = anchorIdx >= 0 ? ticks[anchorIdx] : null;
    const pre = {};
    for (const w of subWindows) pre[`${w}s`] = windowStats(ticks, t - w * 1000, t);
    const post = windowStats(ticks, t, t + focusSec * 1000);
    const priceAt = {};
    for (const off of offsets) {
      const target = t + off * 1000;
      let px = null;
      for (const tk of ticks) { if (tk.t > target) break; px = tk.price; }
      priceAt[`+${off}s`] = px != null ? { price: roundPrice(px), changePct: anchorTick ? pct(anchorTick.price, px) : null } : null;
    }
    const tail = ticks.filter((tk) => tk.t > t);
    let maxPx = -Infinity; let minPx = Infinity; let maxAt = null; let minAt = null;
    for (const tk of tail) {
      if (tk.price > maxPx) { maxPx = tk.price; maxAt = tk.t; }
      if (tk.price < minPx) { minPx = tk.price; minAt = tk.t; }
    }
    out.push({
      signalId: s.id ?? null,
      signalType: s.signal_type || s.signalType || null,
      executed: s.executed === true,
      createdAt: s.created_at || s.createdAt || null,
      anchorPrice: anchorTick ? roundPrice(anchorTick.price) : null,
      anchorTickAt: anchorTick ? new Date(anchorTick.t).toISOString() : null,
      preWindows: pre,
      postFocus: post,
      priceAt,
      afterSignal: tail.length ? {
        maxPrice: roundPrice(maxPx),
        minPrice: roundPrice(minPx),
        maxAfterPct: anchorTick ? pct(anchorTick.price, maxPx) : null,
        minAfterPct: anchorTick ? pct(anchorTick.price, minPx) : null,
        timeToMaxSec: maxAt != null ? round2((maxAt - t) / 1000) : null,
        timeToMinSec: minAt != null ? round2((minAt - t) / 1000) : null,
      } : null,
    });
  }
  return out;
}

function summarizeTickSeries(ticks, rawRows) {
  const outliers = (rawRows || []).filter((r) => r && r.price_outlier === true).length;
  if (!ticks || !ticks.length) {
    return { totalTicks: (rawRows || []).length, reliableTicks: 0, outlierTicks: outliers };
  }
  const startMs = ticks[0].t;
  const lastMs = ticks[ticks.length - 1].t;
  const buys = ticks.filter((t) => t.type === 'buy');
  const sells = ticks.filter((t) => t.type === 'sell');
  let peak = ticks[0];
  for (const t of ticks) if (t.price > peak.price) peak = t;
  const wallets = new Set();
  const blocks = new Set();
  for (const t of ticks) { if (t.wallet) wallets.add(t.wallet); blocks.add(t.bn); }
  const first = ticks[0];
  const last = ticks[ticks.length - 1];
  const buyBnb = sum(buys, (t) => t.bnb);
  const sellBnb = sum(sells, (t) => t.bnb);
  return {
    totalTicks: (rawRows || []).length,
    reliableTicks: ticks.length,
    outlierTicks: outliers,
    firstTickAt: new Date(startMs).toISOString(),
    lastTickAt: new Date(lastMs).toISOString(),
    durationSec: round2((lastMs - startMs) / 1000),
    firstPrice: roundPrice(first.price),
    lastPrice: roundPrice(last.price),
    peakPrice: roundPrice(peak.price),
    peakAt: new Date(peak.t).toISOString(),
    timeToPeakSec: round2((peak.t - startMs) / 1000),
    maxGainPct: pct(first.price, peak.price),
    finalGainPct: pct(first.price, last.price),
    drawdownFromPeakPct: pct(peak.price, last.price),
    buyTrades: buys.length,
    sellTrades: sells.length,
    buyBnb: round6(buyBnb),
    sellBnb: round6(sellBnb),
    netBnb: round6(buyBnb - sellBnb),
    wallets: wallets.size,
    blocks: blocks.size,
  };
}

// ───────────────────────── 实验 / 策略包 / 事件摘要 ─────────────────────────

function summarizeExperiment(exp) {
  if (!isObj(exp)) return null;
  const c = isObj(exp.config) ? exp.config : {};
  const pickWs = (ws) => {
    if (!isObj(ws)) return null;
    const keys = ['buySignalCooldownMs', 'buySignalMaxPerToken', 'signalDebounceMs', 'signalDebounceMaxWaitMs', 'signalGatePerTickEval', 'signalGateReal', 'factorSellFilter', 'cards', 'perCardBNB', 'gmgnPreBuy', 'tpaGate'];
    const out = {};
    for (const k of keys) if (ws[k] !== undefined) out[k] = ws[k];
    return Object.keys(out).length ? out : null;
  };
  return {
    id: exp.id ?? null,
    name: exp.experiment_name ?? null,
    tradingMode: exp.trading_mode ?? null,
    status: exp.status ?? null,
    createdAt: exp.created_at ?? null,
    platform: c.platform ?? null,
    blockchain: c.blockchain ?? null,
    pointTypes: c.pointTypes ?? null,
    sellPointTypes: c.sellPointTypes ?? null,
    strategyId: c.strategyId ?? null,
    positionManagement: c.positionManagement ?? null,
    backtest: c.backtest ?? null,
    fourmemeWs: pickWs(c.fourmemeWs),
    flapWs: pickWs(c.flapWs),
  };
}

function summarizePack(pack) {
  if (!isObj(pack)) return null;
  const d = isObj(pack.definition) ? pack.definition : {};
  const legs = (arr) => (Array.isArray(arr) ? arr : []).map((l, i) => ({
    index: i,
    id: l.id ?? l.legId ?? null,
    name: l.name ?? null,
    action: l.action ?? null,
    priority: l.priority ?? null,
    buyPhase: l.buyPhase ?? null,
    cards: l.cards ?? null,
    maxExecutions: l.maxExecutions ?? null,
    cooldownSec: l.cooldownSec ?? null,
    bypassDebounce: l.bypassDebounce ?? null,
    sellDebounce: l.sellDebounce ?? null,
    condition: l.condition ?? null,
    narrativeTriggerCondition: l.narrativeTriggerCondition ?? null,
    narrativeCallCondition: l.narrativeCallCondition ?? null,
    signalGate: isObj(l.signalGate) ? {
      maxTriggers: l.signalGate.maxTriggers ?? null,
      fpRetry: l.signalGate.fpRetry ?? null,
      cheatRecheck: l.signalGate.cheatRecheck ?? null,
      bpPassLevels: l.signalGate.bpPassLevels || null,
    } : null,
  }));
  let modules = null;
  if (isObj(d.modules)) {
    modules = {};
    for (const [k, v] of Object.entries(d.modules)) {
      modules[k] = isObj(v) ? { enabled: v.enabled ?? null, version: v.version ?? v.v ?? null } : v;
    }
  }
  return {
    id: pack.id ?? null,
    name: pack.name ?? null,
    version: pack.version ?? null,
    updatedAt: pack.updated_at ?? null,
    buyLegs: legs(d.buyLegs),
    sellLegs: legs(d.sellLegs),
    modules,
  };
}

function summarizeEvents(rows) {
  return (rows || []).map((e) => {
    const p = isObj(e.payload) ? e.payload : {};
    return {
      id: e.id ?? null,
      kind: e.kind ?? null,
      platform: e.platform ?? null,
      blockTime: e.block_time ?? null,
      createdAt: e.created_at ?? null,
      payload: {
        symbol: p.symbol ?? null,
        name: p.name ?? null,
        creator: p.creator ?? null,
        txHash: p.txHash ?? p.tx_hash ?? null,
        blockNumber: p.blockNumber ?? p.block_number ?? null,
        quoteToken: p.quoteToken ?? p.quote_token ?? null,
        eventTsSec: p.eventTsSec ?? null,
        rawKeys: Object.keys(p),
      },
    };
  });
}

// ───────────────────────── 主报告组装（纯函数） ─────────────────────────

function buildCaseReport(raw, opts = {}) {
  const expId = opts.expId || (raw.experiment && raw.experiment.id) || null;
  const token = String(opts.token || '').toLowerCase();
  const rows = Array.isArray(raw.ticks) ? raw.ticks : [];
  const ticks = normalizeTicks(rows);
  const signals = [...(raw.signals || [])].sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  const shape = rows.length ? gShape.computeShapeProfile(rows, { address: token, symbol: opts.symbol || null }) : null;
  const earlyLimit = opts.earlyTicks != null ? Number(opts.earlyTicks) : 120;
  const klineMax = opts.klineMaxBars != null ? Number(opts.klineMaxBars) : null;
  const max1m = opts.klineMaxBars1m != null ? Number(opts.klineMaxBars1m) : (klineMax || 360);
  const max5m = opts.klineMaxBars5m != null ? Number(opts.klineMaxBars5m) : (klineMax || 288);
  let k1 = []; let k5 = [];
  if (ticks.length) {
    const startMs = ticks[0].t;
    k1 = gShape.buildKlineBars(ticks.map((t) => ({ ...t, time: t.t })), startMs, 60000);
    k5 = gShape.buildKlineBars(ticks.map((t) => ({ ...t, time: t.t })), startMs, 300000);
  }
  const sigSummaries = signals.map((s) => summarizeSignal(s, opts));
  const t0 = ticks.length ? ticks[0].t : null;
  const warnings = [];
  if (!raw.experiment) warnings.push('experiment_not_found');
  if (!signals.length) warnings.push('no_signals_for_token_in_experiment');
  if (!ticks.length) warnings.push('no_reliable_ticks');
  if (raw.ticksTruncated) warnings.push('ticks_truncated_at_max_ticks');
  if (!raw.profile) warnings.push('no_token_profile_row');
  if (!raw.strategyPack) warnings.push('strategy_pack_not_found');

  const signalCounts = { BUY: 0, SELL: 0, OBSERVE: 0, other: 0 };
  for (const s of sigSummaries) {
    const k = s.signalType === 'BUY' || s.signalType === 'SELL' || s.signalType === 'OBSERVE' ? s.signalType : 'other';
    signalCounts[k]++;
  }
  const buys = sigSummaries.filter((s) => s.signalType === 'BUY');
  const blockedBuy = buys.filter((s) => s.executed !== true && s.gateLayer && s.gateLayer.pass === false);
  const tradesSummary = summarizeTrades(raw.trades || [], opts);
  const tickSummary = summarizeTickSeries(ticks, rows);
  const evSym = (raw.events || []).map((e) => (isObj(e.payload) && (e.payload.symbol || e.payload.name)) || null).find(Boolean);
  const evName = (raw.events || []).map((e) => (isObj(e.payload) && e.payload.name) || null).find(Boolean);
  const evPlatform = (raw.events || []).map((e) => e.platform || null).find(Boolean) || null;

  return {
    schemaVersion: SCHEMA_VERSION,
    kind: 'strategy-loop-case-inspect',
    generatedAt: new Date().toISOString(),
    case: {
      expId,
      token,
      sourceUrl: opts.sourceUrl || null,
      symbol: opts.symbol || evSym || null,
      name: opts.name || evName || null,
      platform: evPlatform || null,
    },
    experiment: summarizeExperiment(raw.experiment),
    strategyPack: summarizePack(raw.strategyPack),
    token: {
      address: token,
      symbol: opts.symbol || evSym || null,
      name: opts.name || evName || null,
      platform: evPlatform || null,
      profile: raw.profile || null,
    },
    events: summarizeEvents(raw.events || []),
    summary: {
      signalCounts,
      executedSignals: sigSummaries.filter((s) => s.executed === true).length,
      blockedBuySignals: blockedBuy.length,
      blockedBuyPrimaryArms: [...new Set(blockedBuy.map((s) => (s.gateLayer && s.gateLayer.primary && (s.gateLayer.primary.code || s.gateLayer.primary.gate)) || null).filter(Boolean))],
      tradeCounts: {
        total: tradesSummary.total,
        successful: tradesSummary.successful,
        failed: tradesSummary.failed,
        buyCount: tradesSummary.buyCount,
        sellCount: tradesSummary.sellCount,
        totalBuyBnb: tradesSummary.totalBuyBnb,
        totalSellBnb: tradesSummary.totalSellBnb,
        netPnlBnb: tradesSummary.netPnlBnb,
        roiPct: tradesSummary.roiPct,
      },
      firstSignalAt: sigSummaries.length ? sigSummaries[0].createdAt : null,
      lastSignalAt: sigSummaries.length ? sigSummaries[sigSummaries.length - 1].createdAt : null,
      ticks: {
        totalTicks: tickSummary.totalTicks,
        reliableTicks: tickSummary.reliableTicks,
        durationSec: tickSummary.durationSec ?? null,
        firstTickAt: tickSummary.firstTickAt ?? null,
        lastTickAt: tickSummary.lastTickAt ?? null,
        maxGainPct: tickSummary.maxGainPct ?? null,
        drawdownFromPeakPct: tickSummary.drawdownFromPeakPct ?? null,
      },
      shape: shape && !shape.error ? shape.shape : null,
      shapeLabel: shape && !shape.error ? shape.shapeLabel : null,
      description: shape && !shape.error ? shape.description : (shape && shape.description) || null,
    },
    shapeProfile: shape && !shape.error ? {
      shape: shape.shape,
      shapeLabel: shape.shapeLabel,
      first60s: shape.first60s,
      trend: shape.trend,
      description: shape.description,
    } : null,
    signals: sigSummaries,
    trades: tradesSummary,
    ticks: {
      summary: tickSummary,
      earlyTicks: {
        limit: earlyLimit,
        returned: Math.min(ticks.length, earlyLimit),
        totalReliable: ticks.length,
        rows: ticks.slice(0, earlyLimit).map((t) => ({
          id: t.id,
          t: t.t,
          time: new Date(t.t).toISOString(),
          priceBnb: roundPrice(t.price),
          bnbAmount: round6(t.bnb),
          type: t.type,
          wallet: t.wallet,
          blockNumber: t.bn,
          logIndex: t.li,
          txHash: t.txHash || null,
        })),
      },
      klines: {
        kline1m: { totalBars: k1.length, truncated: k1.length > max1m, bars: k1.slice(0, max1m) },
        kline5m: { totalBars: k5.length, truncated: k5.length > max5m, bars: k5.slice(0, max5m) },
      },
      volumePhases: volumePhases(ticks),
      participation: {
        first60s: t0 != null ? computeParticipation(ticks, { fromMs: t0, toMs: t0 + 60000, topWallets: opts.topWallets }) : null,
        first180s: t0 != null ? computeParticipation(ticks, { fromMs: t0, toMs: t0 + 180000, topWallets: opts.topWallets }) : null,
        all: computeParticipation(ticks, { topWallets: opts.topWallets }),
      },
      signalContexts: signalContexts(ticks, signals, { focusSec: opts.focusSec }),
    },
    notes: [
      '只读数据包；「为什么没买/为什么被拦」先看 signals（含未成交信号）的 gateLayer/factorCheck.blockedGates 与 strategyPack 腿条件，再看 signalContexts 的价格/成交路径。',
      '若无信号行（零信号）：说明触发层未触发或该类型/腿未激活/触发配额耗尽；需结合 strategyPack.buyLegs.condition、trendFactors 与 182 日志/单票回放进一步定位。',
      'trades.rounds 为按成交时间 FIFO 近似配对（多轮混杂时仅作参考，精确回合以引擎回合统计为准）。',
      'priceBnb 为链上 BNB 计价（1e-9 量级正常）；signal.metadata.price 与 trades.unit_price 口径可能不同，勿直接混比。',
    ],
    dataWarnings: warnings,
  };
}

// ───────────────────────── DB 拉取（只有 CLI main 调用） ─────────────────────────

async function fetchTicksForToken(db, token, maxTicks) {
  const out = [];
  let cur = null;
  let truncated = false;
  for (;;) {
    let q = db.from('wss_price_ticks').select(TICK_COLS).eq('token_address', token);
    if (cur != null) q = q.gt('id', cur);
    const { data, error } = await q.order('id', { ascending: true }).limit(1000);
    if (error) throw new Error(`ticks 查询失败 ${token}: ${error.message}`);
    if (!data || !data.length) break;
    out.push(...data);
    if (maxTicks && out.length >= maxTicks) {
      if (out.length > maxTicks) out.length = maxTicks;
      truncated = true;
      break;
    }
    if (data.length < 1000) break;
    cur = data[data.length - 1].id;
  }
  return { rows: out, truncated };
}

async function fetchCaseRaw(db, { expId, token, maxTicks }) {
  const { data: expRows, error: e1 } = await db.from('experiments')
    .select('id,experiment_name,trading_mode,status,created_at,config')
    .eq('id', expId).limit(1);
  if (e1) throw new Error(`experiments 查询失败: ${e1.message}`);
  if (!expRows || !expRows.length) throw new Error(`实验不存在: ${expId}`);
  const experiment = expRows[0];

  const { data: eventRows, error: e2 } = await db.from('wss_events')
    .select('id,kind,platform,token_address,payload,block_time,created_at')
    .eq('token_address', token).order('block_time', { ascending: true }).limit(500);
  if (e2) throw new Error(`wss_events 查询失败: ${e2.message}`);

  const { data: profileRows, error: e3 } = await db.from('token_profiles')
    .select('*').eq('token_address', token).limit(1);
  if (e3) throw new Error(`token_profiles 查询失败: ${e3.message}`);

  const { data: signalRows, error: e4 } = await db.from('strategy_signals')
    .select('id,token_address,token_symbol,signal_type,action,confidence,reason,metadata,created_at,executed')
    .eq('experiment_id', expId).eq('token_address', token)
    .order('created_at', { ascending: true }).limit(2000);
  if (e4) throw new Error(`strategy_signals 查询失败: ${e4.message}`);

  const { data: tradeRows, error: e5 } = await db.from('trades')
    .select('id,experiment_id,token_symbol,token_address,trade_direction,trade_status,input_currency,output_currency,input_amount,output_amount,unit_price,success,created_at,executed_at,signal_id,metadata,chain,sold_cards')
    .eq('experiment_id', expId).eq('token_address', token)
    .order('created_at', { ascending: true }).limit(2000);
  if (e5) throw new Error(`trades 查询失败: ${e5.message}`);

  let strategyPack = null;
  const strategyId = experiment.config && experiment.config.strategyId;
  if (strategyId) {
    const { data: packRows, error: e6 } = await db.from('strategy_library')
      .select('id,name,version,definition,updated_at').eq('id', strategyId).limit(1);
    if (e6) throw new Error(`strategy_library 查询失败: ${e6.message}`);
    if (packRows && packRows.length) strategyPack = packRows[0];
  }

  const { rows: tickRows, truncated } = await fetchTicksForToken(db, token, maxTicks);

  return {
    experiment,
    strategyPack,
    events: eventRows || [],
    profile: profileRows && profileRows.length ? profileRows[0] : null,
    signals: signalRows || [],
    trades: tradeRows || [],
    ticks: tickRows,
    ticksTruncated: !!truncated,
  };
}

// ───────────────────────── CLI ─────────────────────────

function parseArgs(argv) {
  const out = {
    urls: [], cases: [], tokens: [], exp: null, out: null, outDir: null, ticksOut: null,
    earlyTicks: 120, klineMaxBars: null, focusSec: 60, maxTicks: 200000, fullMetadata: false, topWallets: 10,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--exp') out.exp = argv[++i];
    else if (a === '--token') out.tokens.push(...String(argv[++i] || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
    else if (a === '--url' || a === '--case-url') out.urls.push(argv[++i]);
    else if (a === '--case') out.cases.push(argv[++i]);
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--out-dir') out.outDir = argv[++i];
    else if (a === '--ticks-out') out.ticksOut = argv[++i];
    else if (a === '--early-ticks') out.earlyTicks = Math.max(0, Number(argv[++i]) || 0);
    else if (a === '--kline-max-bars') out.klineMaxBars = Math.max(1, Number(argv[++i]) || 0);
    else if (a === '--focus-sec') out.focusSec = Math.max(1, Number(argv[++i]) || 60);
    else if (a === '--max-ticks') out.maxTicks = Math.max(0, Number(argv[++i]) || 0);
    else if (a === '--top-wallets') out.topWallets = Math.max(1, Number(argv[++i]) || 10);
    else if (a === '--full-metadata') out.fullMetadata = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`未知参数: ${a}`);
  }
  return out;
}

function collectCaseInputs(args) {
  const list = [];
  const seen = new Set();
  const add = (c, sourceUrl = null) => {
    const key = `${c.expId}|${c.token}`;
    if (seen.has(key)) return;
    seen.add(key);
    list.push({ expId: c.expId, token: c.token, sourceUrl });
  };
  for (const u of args.urls) { const c = parseCaseUrl(u); add(c, u); }
  for (const spec of args.cases) add(parseCaseSpec(spec), /\/experiment\//.test(String(spec)) ? spec : null);
  if (args.exp && args.tokens.length) {
    for (const t of args.tokens) add({ expId: String(args.exp).toLowerCase(), token: t });
  } else if (args.exp && !args.cases.length && !args.urls.length) {
    throw new Error('给出 --exp 时必须同时给 --token 或 --case / --url');
  }
  if (!list.length) throw new Error('未提供 case：请用 --url <signals页URL> 或 --case <expId>:<token> 或 --exp + --token');
  return list;
}

function writeNormalizedTicks(file, rows) {
  const ticks = normalizeTicks(rows);
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const lines = ticks.map((t) => JSON.stringify({
    id: t.id, t: t.t, time: new Date(t.t).toISOString(), priceBnb: t.price, bnbAmount: t.bnb,
    type: t.type, wallet: t.wallet, blockNumber: t.bn, logIndex: t.li, txHash: t.txHash || null,
  }));
  fs.writeFileSync(path.resolve(file), lines.join('\n') + (lines.length ? '\n' : ''));
  return ticks.length;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('用法：node case-inspect.cjs --url <signals页URL> | --case <expId>:<token> | --exp <expId> --token <addr[,addr2]> [--out <file>] [--out-dir <dir>] [--ticks-out <file|dir>] [--full-metadata]');
    return;
  }
  const cases = collectCaseInputs(args);
  require(require.resolve('dotenv', { paths: [REPO_ROOT] })).config({ path: path.join(REPO_ROOT, 'config/.env') });
  const { dbManager } = require(path.join(REPO_ROOT, 'src/services/dbManager.js'));
  const db = dbManager.getClient();
  const reports = [];
  for (const c of cases) {
    const raw = await fetchCaseRaw(db, { expId: c.expId, token: c.token, maxTicks: args.maxTicks });
    const report = buildCaseReport(raw, {
      expId: c.expId, token: c.token, sourceUrl: c.sourceUrl,
      earlyTicks: args.earlyTicks, klineMaxBars: args.klineMaxBars,
      focusSec: args.focusSec, fullMetadata: args.fullMetadata, topWallets: args.topWallets,
    });
    reports.push(report);
    if (args.ticksOut) {
      const target = cases.length > 1 || args.outDir
        ? path.join(args.ticksOut, `ticks-${c.token}.jsonl`)
        : args.ticksOut;
      const n = writeNormalizedTicks(target, raw.ticks);
      console.log(`TICKS_OUT ${target} ticks=${n}`);
    }
    if (args.outDir) {
      const file = path.join(args.outDir, `case-${c.token}.inspect.json`);
      fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
      fs.writeFileSync(path.resolve(file), JSON.stringify(report, null, 2) + '\n');
      console.log(`CASE_INSPECT_OK ${path.resolve(file)} token=${c.token} signals=${report.signals.length} trades=${report.trades.total} ticks=${report.ticks.summary.reliableTicks}`);
    }
  }
  if (args.out) {
    const abs = path.resolve(args.out);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const payload = reports.length === 1 && !args.outDir ? reports[0] : { schemaVersion: SCHEMA_VERSION, kind: 'strategy-loop-case-inspect-batch', generatedAt: new Date().toISOString(), cases: reports };
    fs.writeFileSync(abs, JSON.stringify(payload, null, 2) + '\n');
    console.log(`CASE_INSPECT_OK ${abs} cases=${reports.length}`);
  } else if (!args.outDir) {
    const payload = reports.length === 1 ? reports[0] : { schemaVersion: SCHEMA_VERSION, kind: 'strategy-loop-case-inspect-batch', generatedAt: new Date().toISOString(), cases: reports };
    console.log(JSON.stringify(payload, null, 2));
  }
}

module.exports = {
  SCHEMA_VERSION,
  parseCaseUrl, parseCaseSpec,
  summarizeSignal, summarizeTrades, summarizeExperiment, summarizePack, summarizeEvents,
  normalizeTicks, windowStats, computeParticipation, volumePhases, signalContexts,
  summarizeTickSeries, buildCaseReport,
};

if (require.main === module) {
  main().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
}
