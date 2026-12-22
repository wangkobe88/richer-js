#!/usr/bin/env node
'use strict';
// 零 DB 零网络单测：实验 Case 分析与解决任务（v0.2.21）——case-inspect.cjs 纯函数 + 配置/文档/契约接线
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PLUGIN = path.join(ROOT, 'plugins', 'strategy-loop');
const P = path.join(PLUGIN, 'scripts');
const ci = require(path.join(P, 'case-inspect.cjs'));
const store = require(path.join(P, 'proposal-store.cjs'));

let failed = 0;
function check(name, fn) {
  try { fn(); console.log(`ok - ${name}`); }
  catch (e) { failed++; console.error(`FAIL - ${name}: ${e.stack || e.message}`); }
}

const BASE = Date.parse('2026-12-20T00:00:00Z');
const iso = (sec) => new Date(BASE + sec * 1000).toISOString();

function rawTick(sec, price, bnb, type, wallet, bn, li, extra = {}) {
  return {
    id: 1000 + Math.round(sec * 10) + (li || 0),
    price_bnb: price, bnb_amount: bnb, block_time: iso(sec), block_number: bn, log_index: li || 1,
    trade_type: type, sender_address: wallet, trader_address: wallet, price_outlier: false, tx_hash: `0xtx${Math.round(sec)}`,
    ...extra,
  };
}
function normTick(sec, price, bnb, type, wallet, bn, li) {
  const r = rawTick(sec, price, bnb, type, wallet, bn, li);
  return { id: r.id, t: BASE + sec * 1000, price, bnb, bn, li: r.log_index, type, wallet, txHash: r.tx_hash };
}

check('parseCaseUrl / parseCaseSpec: signals 页 URL 与 expId:token', () => {
  const u = 'http://localhost:3010/experiment/fd24a205-e3ed-45ea-be47-c8c6a9c0a113/signals#token=0x1c7913AB9431719f60d03230b8c0816DD7ab7777';
  const r = ci.parseCaseUrl(u);
  assert.strictEqual(r.expId, 'fd24a205-e3ed-45ea-be47-c8c6a9c0a113');
  assert.strictEqual(r.token, '0x1c7913ab9431719f60d03230b8c0816dd7ab7777');
  const r2 = ci.parseCaseUrl('http://localhost:3010/experiment/fd24a205-e3ed-45ea-be47-c8c6a9c0a113/signals?token=0xE93b98e3c6e5f4d07de26eccfd212ac7b7707777');
  assert.strictEqual(r2.token, '0xe93b98e3c6e5f4d07de26eccfd212ac7b7707777');
  assert.throws(() => ci.parseCaseUrl('http://localhost:3010/experiment/abc/signals'), /无法从 URL 解析/);
  const spec = ci.parseCaseSpec('fd24a205-e3ed-45ea-be47-c8c6a9c0a113:0x8F65a33f45025af3aa636708eb203f121e6A7777');
  assert.strictEqual(spec.token, '0x8f65a33f45025af3aa636708eb203f121e6a7777');
  assert.throws(() => ci.parseCaseSpec('bad'), /--case/);
});

check('summarizeSignal: 门链拦截臂/因子值、pointType 快照、卖侧门层与去抖', () => {
  const buyRow = {
    id: 's1', signal_type: 'BUY', created_at: iso(1), executed: false, reason: '买入策略 P26·首买',
    metadata: {
      pointType: { type: 'market_maker_regular_pit', label: '普通做市币', version: 'PT282', snapshot: { actTotalBnb: 8.4, tokenAgeSec: 15.5 }, policy: { factorCheckArmActivate: ['mm_heavy_sell_pressure', 'mm_giant_buy_block'] } },
      signalGate: { legId: 'buy_1_26', triggerNo: 1, maxTriggers: 3, fpRetry: 0 },
      gateLayer: { pass: false, primary: { gate: 'fp', code: 'factor_gate_mm_heavy_sell_pressure' }, summary: { hit: 8, total: 108, blocked: 8, activated: 22 }, snapshot: { complete: true } },
      factorCheck: {
        pass: false, status: 'assessed', reason: 'mm_heavy_sell_pressure', version: 'FP141',
        gates: [
          { id: 'mm_heavy_sell_pressure', code: 'factor_gate_mm_heavy_sell_pressure', label: '做市·卖压过重', value: '1.8B', line: '≥1.0B', blocked: true, activated: true, hit: true, category: 'anti_cheat' },
          { id: 'high_hold_60s_band', blocked: true, label: '60秒涨幅带', value: '98%', activated: true, category: 'entry' },
          { id: 'mm_thin_main_blocks', blocked: false, label: '主买块过薄', value: '0.12B', activated: true, hit: false, category: 'anti_cheat' },
          { id: 'other_inactive', blocked: false, activated: false, value: 'x' },
        ],
      },
      actFrontGate: { policy: 'actFront:pass', status: 'policy_pass', computed: { act: 'low', arm: 'near_dead', sbw: 'none', path: 'reject_low', trace: { buyN: 185, sellN: 95 } } },
      cheatCheck: { policy: 'cheatCheck:skip', status: 'policy_pass', computed: { grade: 'healthy', model: 'factor@CF1' }, levels: { stallBurstWave: null } },
      buyPoint: { passed: true, status: 'assessed', policy: 'stuffingOnly', assessment: { bucket: 'neutral', rule: 'policy_stuffing_only', prob: null }, passLevels: ['good', 'neutral'], stuffingEqWallets: 4 },
      tpaGate: { policy: 'tpaCheck:skip', status: 'policy_pass' },
      trendFactors: { age: 0.26, marketCap: 14.7, buyCount: 72 },
      execution_status: 'failed', execution_reason: 'factor_gate_mm_heavy_sell_pressure',
    },
  };
  const s = ci.summarizeSignal(buyRow);
  assert.strictEqual(s.signalType, 'BUY');
  assert.strictEqual(s.pointType.type, 'market_maker_regular_pit');
  assert.strictEqual(s.pointType.snapshot.actTotalBnb, 8.4);
  assert.strictEqual(s.signalGate.legId, 'buy_1_26');
  assert.strictEqual(s.gateLayer.pass, false);
  assert.strictEqual(s.gateLayer.primary.code, 'factor_gate_mm_heavy_sell_pressure');
  assert.strictEqual(s.factorCheck.blockedCount, 2);
  assert.strictEqual(s.factorCheck.blockedGates[0].arm, 'mm_heavy_sell_pressure');
  assert.strictEqual(s.factorCheck.blockedGates[0].value, '1.8B');
  assert.strictEqual(s.factorCheck.relevantGates.length, 3, '只保留 blocked/activated 门');
  assert.strictEqual(s.actFrontGate.act, 'low');
  assert.strictEqual(s.cheatCheck.grade, 'healthy');
  assert.strictEqual(s.buyPoint.bucket, 'neutral');
  assert.strictEqual(s.trendFactors.age, 0.26);
  assert.strictEqual(s.metadata, undefined, '默认不带完整 metadata');

  const sellRow = {
    id: 's2', signal_type: 'SELL', created_at: iso(300), executed: true,
    metadata: {
      sellPointType: { type: 'mid_cap', label: '中等市值（小涨幅）', version: 'SPT6', snapshot: { marketCap: 9.4 } },
      sellGateLayer: { v: 'SG7', pass: true, rows: [
        { id: 'famous_hold', label: 'famous 在场不卖', kind: 'filter', blocked: false, activated: true, exempt: null, value: '浮盈=-28%', line: '180s 内大买∧60s卖出<0.4' },
        { id: 'smart_hold', label: '聪明钱在场不卖', kind: 'filter', blocked: false, activated: false, exempt: 'smart_unwound', value: '剩余=0%' },
        { id: 'strong_downtrend_hold', label: '强下跌趋势', kind: 'filter', blocked: true, activated: true, value: '腿=20s 深度=18%', line: '15s/15%' },
      ] },
      sellDebounce: { mode: 'window', type: 'mid_cap', ticks: 27, waitMs: 8001, minTicks: 5, debounceMs: 8000 },
      tradeResult: { success: true, tradeId: 't1', reason: null },
      trendFactors: { age: 4.07, marketCap: 9.41 },
    },
  };
  const ss = ci.summarizeSignal(sellRow);
  assert.strictEqual(ss.sellPointType.type, 'mid_cap');
  assert.strictEqual(ss.sellGateLayer.pass, true);
  assert.strictEqual(ss.sellGateLayer.blocked.length, 1);
  assert.strictEqual(ss.sellGateLayer.blocked[0].arm, 'strong_downtrend_hold');
  assert.strictEqual(ss.sellGateLayer.exemptions.length, 1);
  assert.strictEqual(ss.sellGateLayer.exemptions[0].exempt, 'smart_unwound');
  assert.strictEqual(ss.sellGateLayer.rows.length, 3);
  assert.strictEqual(ss.sellDebounce.waitMs, 8001);
  assert.strictEqual(ss.tradeResult.success, true);
});

check('summarizeTrades: 买入记录/近似回合/盈亏/ROI', () => {
  const rows = [
    { id: 'tr1', signal_id: 's1', trade_direction: 'buy', trade_status: 'success', success: true, input_currency: 'BNB', input_amount: 0.004, output_currency: 'TOK', output_amount: 294086.5, unit_price: 6.1e-6, created_at: iso(126), executed_at: iso(126.5), metadata: { cardTrade: { cards: 4 }, txHash: '0x1', pointType: 'high_hold_retail', factors: { huge: true } } },
    { id: 'tr2', signal_id: 's2', trade_direction: 'sell', trade_status: 'success', success: true, input_currency: 'TOK', input_amount: 294086.5, output_currency: 'BNB', output_amount: 0.003, unit_price: 5.2e-6, created_at: iso(300), executed_at: iso(301), metadata: { sellPercentage: 100, txHash: '0x2', bnbReceived: 0.003 } },
    { id: 'tr3', signal_id: 's3', trade_direction: 'buy', trade_status: 'failed', success: false, input_currency: 'BNB', input_amount: 0.004, output_currency: 'TOK', output_amount: 0, created_at: iso(310), metadata: { reason: 'fail' } },
  ];
  const t = ci.summarizeTrades(rows);
  assert.strictEqual(t.total, 3);
  assert.strictEqual(t.successful, 2);
  assert.strictEqual(t.failed, 1);
  assert.strictEqual(t.totalBuyBnb, 0.004);
  assert.strictEqual(t.totalSellBnb, 0.003);
  assert.strictEqual(t.netPnlBnb, -0.001);
  assert.strictEqual(t.roiPct, -25);
  assert.strictEqual(t.rounds.length, 1);
  assert.strictEqual(t.rounds[0].buyBnb, 0.004);
  assert.strictEqual(t.rounds[0].sellBnb, 0.003);
  assert.strictEqual(t.rounds[0].roiPct, -25);
  assert.strictEqual(t.rounds[0].holdSec, 174);
  assert.strictEqual(t.list[0].metadata.pointType, 'high_hold_retail');
  assert.strictEqual(t.list[0].metadata.factors, undefined, 'factors 不进默认摘要');
});

check('windowStats / volumePhases / signalContexts: 前后窗、价格路径、MFE/MAE', () => {
  const ticks = [
    normTick(0, 1e-8, 0.5, 'buy', 'w1', 10, 1),
    normTick(1, 1.1e-8, 0.5, 'buy', 'w2', 10, 2),
    normTick(20, 1.5e-8, 0.05, 'buy', 'w3', 11, 1),
    normTick(65, 2e-8, 0.3, 'buy', 'w4', 12, 1),
    normTick(130, 1.6e-8, 0.2, 'sell', 'w1', 13, 1),
    normTick(200, 2.4e-8, 0.1, 'buy', 'w5', 14, 1),
    normTick(300, 1.2e-8, 0.4, 'sell', 'w2', 15, 1),
  ];
  const w = ci.windowStats(ticks, BASE, BASE + 60000);
  assert.strictEqual(w.ticks, 3);
  assert.strictEqual(w.buyTrades, 3);
  assert.strictEqual(w.buyBnb, 1.05);
  assert.strictEqual(w.volBnb, 1.05);
  assert.strictEqual(w.wallets, 3);
  assert.strictEqual(w.priceStart, 1e-8);
  assert.strictEqual(w.priceEnd, 1.5e-8);
  assert.strictEqual(w.changePct, 50);
  assert.strictEqual(w.rangePct, 50);
  const wInf = ci.windowStats(ticks, BASE + 600000, Infinity);
  assert.strictEqual(wInf.ticks, 0);
  assert.strictEqual(wInf.from, new Date(BASE + 600000).toISOString());
  assert.strictEqual(wInf.to, null);

  const phases = ci.volumePhases(ticks);
  assert.strictEqual(phases.length, 4);
  assert.strictEqual(phases[0].key, 'first_60s');
  assert.strictEqual(phases[0].volBnb, 1.05);
  assert.strictEqual(phases[1].key, 'min_1_3');
  assert.strictEqual(phases[1].ticks, 2);
  assert.strictEqual(phases[2].key, 'min_3_10');
  assert.strictEqual(phases[2].ticks, 2);
  assert.strictEqual(phases[3].key, 'after_10min');
  assert.strictEqual(phases[3].to, null);

  const signals = [
    { id: 's1', signal_type: 'BUY', created_at: iso(21), executed: true },
    { id: 's2', signal_type: 'SELL', created_at: iso(255), executed: true },
  ];
  const ctx = ci.signalContexts(ticks, signals, { focusSec: 60 });
  assert.strictEqual(ctx.length, 2);
  assert.strictEqual(ctx[0].anchorPrice, 1.5e-8);
  assert.strictEqual(ctx[0].preWindows['10s'].ticks, 1, '10s 窗内只有 20s tick');
  assert.strictEqual(ctx[0].preWindows['30s'].ticks, 3);
  assert.strictEqual(ctx[0].preWindows['60s'].ticks, 3);
  assert.strictEqual(ctx[0].postFocus.ticks, 1);
  assert.strictEqual(ctx[0].priceAt['+5s'].price, 1.5e-8);
  assert.strictEqual(ctx[0].priceAt['+5s'].changePct, 0);
  assert.strictEqual(ctx[0].priceAt['+60s'].price, 2e-8);
  assert.strictEqual(ctx[0].priceAt['+60s'].changePct, 33.33);
  assert.strictEqual(ctx[0].priceAt['+300s'].changePct, -20);
  assert.strictEqual(ctx[0].afterSignal.maxAfterPct, 60);
  assert.strictEqual(ctx[0].afterSignal.minAfterPct, -20);
  assert.strictEqual(ctx[0].afterSignal.timeToMaxSec, 179);
  assert.strictEqual(ctx[1].anchorPrice, 2.4e-8);
  assert.strictEqual(ctx[1].afterSignal.maxAfterPct, -50);
});

check('computeParticipation: 钱包、金额分档、等额簇、区块捆绑', () => {
  const ticks = [
    normTick(0, 1e-8, 0.5, 'buy', 'w1', 10, 1),
    normTick(1, 1e-8, 0.5, 'buy', 'w2', 10, 2),
    normTick(2, 1e-8, 0.02, 'buy', 'w3', 11, 1),
    normTick(3, 1e-8, 0.02, 'buy', 'w6', 11, 2),
    normTick(4, 1e-8, 0.02, 'buy', 'w7', 11, 3),
    normTick(20, 1e-8, 0.3, 'buy', 'w1', 20, 1),
    normTick(30, 1e-8, 0.2, 'sell', 'w3', 30, 1),
    normTick(400, 1e-8, 0.1, 'buy', 'w8', 40, 1),
  ];
  const p = ci.computeParticipation(ticks, { fromMs: BASE, toMs: BASE + 60000 });
  assert.strictEqual(p.buys, 6);
  assert.strictEqual(p.sells, 1);
  assert.strictEqual(p.buyWallets, 5);
  assert.strictEqual(p.buyBnb, 1.36);
  assert.strictEqual(p.sellBnb, 0.2);
  assert.strictEqual(p.netBnb, 1.16);
  assert.strictEqual(p.smallBuySharePct, 50, '0.02 三笔占 6 笔一半');
  const tiny = p.sizeBuckets.find((b) => b.label === '<0.05 BNB');
  assert.strictEqual(tiny.trades, 3);
  const big = p.sizeBuckets.find((b) => b.label === '>=0.5 BNB');
  assert.strictEqual(big.trades, 2);
  assert.strictEqual(p.sameAmountGroups.length, 1);
  assert.strictEqual(p.sameAmountGroups[0].amountBnb, 0.02);
  assert.strictEqual(p.sameAmountGroups[0].wallets, 3);
  assert.strictEqual(p.sameAmountGroups[0].trades, 3);
  assert.strictEqual(p.topBlocks[0].blockNumber, 11);
  assert.strictEqual(p.topBlocks[0].buyWallets, 3);
  assert.strictEqual(p.topBlocks[0].medianBuyBnb, 0.02);
  assert.strictEqual(p.topBlocks[1].blockNumber, 10);
  assert.strictEqual(p.topBlocks[1].buyWallets, 2);
  assert.strictEqual(p.multiWalletBlockBuySharePct, 83.33, '6 笔买中 5 笔在≥2钱包块（10/11块）');
  assert.strictEqual(p.topWallets[0].wallet, 'w1');
  assert.strictEqual(p.topWallets[0].buyBnb, 0.8);
});

check('buildCaseReport: 端到端数据包（信号/成交/前期 ticks/1m/5m K 线/形态/告警）', () => {
  const raw = {
    experiment: {
      id: 'exp1', experiment_name: '测试实验', trading_mode: 'live', status: 'stopped', created_at: iso(0),
      config: {
        platform: 'both', blockchain: 'bsc', strategyId: 'pack1',
        pointTypes: { active: { high_hold_retail: true, market_maker_regular_pit: true } },
        fourmemeWs: { buySignalCooldownMs: 3000, buySignalMaxPerToken: 15, signalDebounceMs: 200 },
      },
    },
    strategyPack: {
      id: 'pack1', name: 'trading-standard-v1', version: 175, updated_at: iso(0),
      definition: {
        buyLegs: [{ action: 'buy', priority: 26, buyPhase: 'first', cards: 4, condition: 'tokenAgeSec >= 3 AND actTotalBnb >= 2.5', signalGate: { maxTriggers: 3, fpRetry: 0 } }],
        sellLegs: [{ id: 'stallStop', action: 'sell', priority: 0, cards: 'all', condition: 'idleSecSinceLastSubstantialTick >= 55', cooldownSec: 10, bypassDebounce: true }],
        modules: { cheatCheck: { enabled: true, version: 'v2' }, buyPointCheck: { enabled: true, version: 'v2' } },
      },
    },
    events: [{ id: 1, kind: 'token_create', platform: 'flap', block_time: iso(0), created_at: iso(0), payload: { symbol: 'TST', name: 'Test Token', creator: '0xc', txHash: '0xcreate', blockNumber: 9 } }],
    profile: { token_address: '0xabc', category: 'low_quality', max_change_percent: 120 },
    signals: [
      {
        id: 's1', signal_type: 'BUY', created_at: iso(21), executed: false, reason: '买入策略 P26·首买',
        metadata: {
          pointType: { type: 'market_maker_regular_pit', label: '普通做市币', snapshot: { actTotalBnb: 3.5 } },
          signalGate: { legId: 'buy_1_26', triggerNo: 1 },
          gateLayer: { pass: false, primary: { gate: 'fp', code: 'factor_gate_mm_heavy_sell_pressure' } },
          factorCheck: { pass: false, gates: [{ id: 'mm_heavy_sell_pressure', code: 'factor_gate_mm_heavy_sell_pressure', label: '卖压', value: '1.8B', blocked: true, activated: true }] },
          trendFactors: { age: 0.35, actTotalBnb: 3.5 },
        },
      },
      {
        id: 's2', signal_type: 'BUY', created_at: iso(126), executed: true, reason: '买入策略 P27·首买',
        metadata: {
          pointType: { type: 'high_hold_retail', label: '高点站住', snapshot: { marketCap: 13, tokenAgeSec: 180 } },
          signalGate: { legId: 'buy_2_27', triggerNo: 1 },
          gateLayer: { pass: true, primary: null },
          factorCheck: { pass: true, gates: [] },
          trendFactors: { age: 2.1, marketCap: 13 },
        },
      },
      {
        id: 's3', signal_type: 'SELL', created_at: iso(300), executed: true,
        metadata: {
          sellPointType: { type: 'mid_cap', label: '中等市值' },
          sellGateLayer: { pass: true, rows: [{ id: 'famous_hold', blocked: false, activated: true, value: 'ok' }] },
          sellDebounce: { mode: 'window', waitMs: 8001, ticks: 27 },
          tradeResult: { success: true, tradeId: 'tr2' },
        },
      },
    ],
    trades: [
      { id: 'tr1', signal_id: 's2', trade_direction: 'buy', trade_status: 'success', success: true, input_currency: 'BNB', input_amount: 0.004, output_currency: 'TST', output_amount: 294086.5, unit_price: 6.1e-6, created_at: iso(126), executed_at: iso(126.5), metadata: { cardTrade: { cards: 4 }, txHash: '0x1' } },
      { id: 'tr2', signal_id: 's3', trade_direction: 'sell', trade_status: 'success', success: true, input_currency: 'TST', input_amount: 294086.5, output_currency: 'BNB', output_amount: 0.003, unit_price: 5.2e-6, created_at: iso(300), executed_at: iso(301), metadata: { sellPercentage: 100 } },
    ],
    ticks: [
      rawTick(0, 1e-8, 0.5, 'buy', 'w1', 10, 1),
      rawTick(1, 1.1e-8, 0.5, 'buy', 'w2', 10, 2),
      rawTick(2, 1.2e-8, 0.02, 'buy', 'w3', 11, 1),
      rawTick(3, 1.2e-8, 0.02, 'buy', 'w6', 11, 2),
      rawTick(4, 1.2e-8, 0.02, 'buy', 'w7', 11, 3),
      rawTick(20, 1.5e-8, 0.05, 'buy', 'w3', 12, 1),
      rawTick(65, 2e-8, 0.3, 'buy', 'w4', 13, 1),
      rawTick(130, 1.9e-8, 0.2, 'sell', 'w1', 14, 1),
      rawTick(200, 2.4e-8, 0.1, 'buy', 'w5', 15, 1),
      rawTick(300, 1.4e-8, 0.2, 'sell', 'w2', 16, 1),
      rawTick(301, 1.4e-8, 0.01, 'buy', 'w9', 16, 2, { price_outlier: true }),
    ],
    ticksTruncated: false,
  };
  const rep = ci.buildCaseReport(raw, { expId: 'exp1', token: '0xabc', sourceUrl: 'http://x/experiment/exp1/signals#token=0xabc', earlyTicks: 5, focusSec: 60 });
  assert.strictEqual(rep.kind, 'strategy-loop-case-inspect');
  assert.strictEqual(rep.case.expId, 'exp1');
  assert.strictEqual(rep.case.symbol, 'TST');
  assert.strictEqual(rep.case.platform, 'flap');
  assert.strictEqual(rep.experiment.pointTypes.active.high_hold_retail, true);
  assert.strictEqual(rep.experiment.fourmemeWs.buySignalCooldownMs, 3000);
  assert.strictEqual(rep.strategyPack.name, 'trading-standard-v1');
  assert.strictEqual(rep.strategyPack.buyLegs.length, 1);
  assert.strictEqual(rep.strategyPack.buyLegs[0].condition, 'tokenAgeSec >= 3 AND actTotalBnb >= 2.5');
  assert.strictEqual(rep.strategyPack.modules.cheatCheck.version, 'v2');
  assert.strictEqual(rep.events.length, 1);
  assert.strictEqual(rep.signals.length, 3);
  assert.deepStrictEqual(rep.summary.signalCounts, { BUY: 2, SELL: 1, OBSERVE: 0, other: 0 });
  assert.strictEqual(rep.summary.executedSignals, 2);
  assert.strictEqual(rep.summary.blockedBuySignals, 1);
  assert.deepStrictEqual(rep.summary.blockedBuyPrimaryArms, ['factor_gate_mm_heavy_sell_pressure']);
  assert.strictEqual(rep.summary.tradeCounts.roiPct, -25);
  assert.strictEqual(rep.trades.rounds.length, 1);
  assert.strictEqual(rep.ticks.summary.totalTicks, 11);
  assert.strictEqual(rep.ticks.summary.reliableTicks, 10, 'outlier 被剔除但计数');
  assert.strictEqual(rep.ticks.summary.outlierTicks, 1);
  assert.strictEqual(rep.ticks.summary.peakPrice, 2.4e-8);
  assert.strictEqual(rep.ticks.summary.maxGainPct, 140);
  assert.strictEqual(rep.ticks.earlyTicks.returned, 5);
  assert.strictEqual(rep.ticks.earlyTicks.totalReliable, 10);
  assert.strictEqual(rep.ticks.earlyTicks.rows[0].priceBnb, 1e-8);
  assert.strictEqual(rep.ticks.earlyTicks.rows[0].txHash, '0xtx0');
  assert.strictEqual(rep.ticks.klines.kline1m.totalBars, 5, '只对有 tick 的 1m 桶出 K 线（240-300s 空桶不造行）');
  assert.strictEqual(rep.ticks.klines.kline5m.totalBars, 2);
  assert.ok(rep.ticks.klines.kline1m.bars[0].volBnb > 0);
  assert.strictEqual(rep.ticks.volumePhases.length, 4);
  assert.strictEqual(rep.ticks.participation.first60s.buys, 6);
  assert.strictEqual(rep.ticks.participation.first60s.sameAmountGroups[0].amountBnb, 0.02);
  assert.strictEqual(rep.ticks.participation.first60s.topBlocks[0].blockNumber, 11);
  assert.strictEqual(rep.ticks.signalContexts.length, 3);
  assert.strictEqual(rep.ticks.signalContexts[1].anchorPrice, 2e-8, '126s 信号锚在 65s 的 2e-8（130s tick 尚未到）');
  assert.ok(rep.shapeProfile && rep.shapeProfile.shape);
  assert.ok(rep.shapeProfile.description.includes('首60s'));
  assert.deepStrictEqual(rep.dataWarnings, []);

  // 空数据 → 明确告警，不编造
  const empty = ci.buildCaseReport({ experiment: null, signals: [], trades: [], ticks: [], events: [] }, { expId: 'e', token: '0x0' });
  assert.ok(empty.dataWarnings.includes('no_signals_for_token_in_experiment'));
  assert.ok(empty.dataWarnings.includes('no_reliable_ticks'));
  assert.ok(empty.dataWarnings.includes('experiment_not_found'));
  assert.strictEqual(empty.ticks.summary.reliableTicks, 0);
  assert.strictEqual(empty.ticks.klines.kline1m.totalBars, 0);
});

check('proposal-store/team-loop: case_analysis source 可用 + 团队参与者/owner 接线', () => {
  const p = store.createProposal({
    id: 'P-20261221-1',
    source: 'case_analysis',
    type: 'gate_arm',
    track: 'experiment_case_analysis',
    subflow: 'case_analysis',
    direction: 'add_gate_arm',
    problemClass: 'front_heavy_liquidity_small_bundle',
    caseRefs: [{ expId: 'e1', token: '0xabc' }],
    prevalenceEvidence: { relatedTokens: 5, windows: ['w0', 'w1'] },
    mustPayCostAssessment: '非必须支付成本：同类形态在近窗重复出现',
    title: '普通做市币新增原子臂',
    targetType: 'market_maker_regular_pit',
    mechanism: '后段小额捆绑买入、流动性前大后小，庄家无钱继续拉盘，追高必接盘。',
    change: { files: ['src/market-analysis/factor-pre-buy-check.js'], armName: 'mm_test_case_arm', condition: 'actTotalBnb <= 1.2', conditionShape: 'atomic', conditionCount: 1 },
  });
  assert.strictEqual(p.status, 'proposed');
  assert.ok(store.SOURCES.includes('case_analysis'));
  const sim = store.assessGateSimplicity(p, { team: { gateSimplicity: { maxConditionsPerArm: 2, allowOrComposite: false, legacyCompositeArms: [] } } });
  assert.strictEqual(sim.ok, true);
  const tl = fs.readFileSync(path.join(P, 'team-loop.cjs'), 'utf8');
  assert.ok(tl.includes("p.source === 'case_analysis'") && tl.includes("'loop-case-analyst'"));
});

check('factor-capability: 因子体系能力评估 + 新因子创建发起（v0.2.21）契约/配置/提案/决策', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'config.default.json'), 'utf8'));
  const tt = cfg.team.taskTypes.experimentCaseAnalysis;
  const fca = tt.factorCapabilityAssessment;
  assert.ok(fca && fca.enabled === true && fca.required === true);
  assert.deepStrictEqual(fca.decisionEnum, ['reuse_existing', 'atomic_gate_with_existing', 'new_factor_code']);
  assert.strictEqual(fca.newFactorProposalType, 'new_factor_code');
  assert.strictEqual(fca.newFactorDirection, 'new_factor');
  for (const k of ['key', 'type', 'meaning', 'formula', 'writePoint', 'dataSource', 'stateRequirements', 'liveTwoStageFeeding', 'fireFrameAvailable', 'backtestParity', 'nullSemantics', 'existingFactorCoverage', 'performance', 'tests', 'whitelist', 'versionBumps', 'implementationFiles']) {
    assert.ok(fca.newFactorSpecRequiredFields.includes(k), `newFactorSpecRequiredFields 含 ${k}`);
  }
  assert.ok(/allowNewFactorCode=false/.test(fca.landingPolicy));
  assert.ok(fca.rules.some((r) => r.includes('getFactorKeys')));

  // proposal-store 接受 new_factor_code 提案与新因子字段；decide 默认不自动落定
  const p = store.createProposal({
    id: 'P-20261221-2',
    source: 'case_analysis',
    type: 'new_factor_code',
    track: 'experiment_case_analysis',
    subflow: 'case_analysis',
    direction: 'new_factor',
    problemClass: 'front_heavy_liquidity_small_bundle',
    caseRefs: [{ expId: 'e1', token: '0xabc' }],
    prevalenceEvidence: { relatedTokens: 4, windows: ['w0', 'w1'] },
    mustPayCostAssessment: '非必须支付成本',
    factorCapabilityAssessments: [{ phenomenonKey: 'frontHeavyLiquidity', decision: 'new_factor_code', missingSemantics: ['分阶段流动性衰减率'] }],
    newFactorSpec: {
      key: 'liquidityDecayRatio60s', type: 'number', meaning: '后段小额捆绑买盘占比与流动性衰减的联合强度',
      formula: '(buyBnb[30,60s]/max(buyBnb[0,30s],eps)) * (smallWalletBuySharePct)', writePoint: 'buildFactorMap_tail',
      dataSource: 'tick 活动环 / FA 累计器', stateRequirements: 'asOf 注入，无 Date.now',
      liveTwoStageFeeding: '仅 price 段/钱包段说明', fireFrameAvailable: true, backtestParity: '同因子表',
      nullSemantics: '缺证据 null，条件串带 IS NULL 臂', existingFactorCoverage: '已查 mm_thin_main_blocks 等语义不同',
      performance: 'O(window) 增量维护', tests: ['test/_test_liquidity_decay_ratio.cjs'], whitelist: ['ADDED_KEYS'],
      versionBumps: 'FP/PT', implementationFiles: ['src/services/FourMemeFactorAggregator.js'],
    },
    title: '新因子 liquidityDecayRatio60s 原子门',
    targetType: 'market_maker_regular_pit',
    mechanism: '前期流动性充裕后段小额捆绑买盘占比高，庄无钱承接，追高易亏。',
    change: { files: ['src/services/FourMemeFactorAggregator.js'], armName: 'mm_liquidity_decay', condition: 'liquidityDecayRatio60s >= 1.23', conditionShape: 'atomic', conditionCount: 1 },
  });
  assert.strictEqual(p.status, 'proposed');
  assert.strictEqual(p.type, 'new_factor_code');
  assert.strictEqual(p.newFactorSpec.key, 'liquidityDecayRatio60s');
  const decide = require(path.join(P, 'decide.cjs'));
  const verdict = decide.evaluateProposal({
    type: p.type, mechanism: p.mechanism,
    ab: {
      performed: true, overall: { deltaRoiPt: 2, deltaWinRatePt: 1, treatmentRoiPct: 18, volumeDropPct: 5 },
      windows: [
        { key: 'w0', control: { roiPct: 0 }, treatment: { roiPct: 3 } },
        { key: 'w1', control: { roiPct: 0 }, treatment: { roiPct: 2 } },
      ],
      top5Miss: 0, graduationMiss: 0,
      integrity: { errorCount: 0, writeFailCount: 0, gateExceptionCount: 0, buySignalUnmatched: 0 },
    },
  }, { allowedTypes: ['gate_arm'], requireMechanism: true });
  assert.strictEqual(verdict.decision, 'hold_for_user', 'new_factor_code 默认不自动落定（allowNewFactorCode=false）');

  const agent = fs.readFileSync(path.join(PLUGIN, 'agents/loop-case-analyst.md'), 'utf8');
  for (const kw of ['因子体系能力评估', '新因子创建发起', 'factorCapabilityAssessments', 'newFactorSpec', 'new_factor_code', 'newFactorRequests', 'getFactorKeys', '对象展开', '_buildFactorMap', '_test_fourmeme_fa_factors', '两阶段喂食', 'allowNewFactorCode']) {
    assert.ok(agent.includes(kw), `case agent 含 ${kw}`);
  }
  const pb = fs.readFileSync(path.join(ROOT, 'docs/agent-playbooks/loop-case-analyst.md'), 'utf8');
  for (const kw of ['因子体系能力评估', '新因子创建', 'factorCapabilityAssessments', 'newFactorSpec', 'new_factor_code', 'newFactorRequests', 'getFactorKeys', '对象展开', '两阶段喂食']) assert.ok(pb.includes(kw), `case playbook 含 ${kw}`);
  const flow = fs.readFileSync(path.join(ROOT, 'docs/agent-playbooks/flow-experiment-case-analysis.md'), 'utf8');
  for (const kw of ['因子体系能力评估', '新因子创建发起', 'factorCapabilityAssessments', 'newFactorSpec', 'new_factor_code', 'newFactorRequests', 'allowNewFactorCode']) assert.ok(flow.includes(kw), `case flow 含 ${kw}`);
  const skill = fs.readFileSync(path.join(PLUGIN, 'skills/daily/SKILL.md'), 'utf8');
  for (const kw of ['因子体系能力评估', '新因子创建发起', 'factorCapabilityAssessments', 'newFactorSpec', 'new_factor_code', 'newFactorRequests', 'allowNewFactorCode']) assert.ok(skill.includes(kw), `SKILL 含 ${kw}`);
  const contracts = fs.readFileSync(path.join(PLUGIN, 'skills/daily/references/agent-contracts.md'), 'utf8');
  for (const kw of ['新因子创建发起契约', 'factorCapabilityAssessments', 'newFactorSpec', 'new_factor_code', 'newFactorRequests', 'allowNewFactorCode']) assert.ok(contracts.includes(kw), `contracts 含 ${kw}`);
  const schema = fs.readFileSync(path.join(PLUGIN, 'skills/daily/references/proposal-schema.md'), 'utf8');
  for (const kw of ['new_factor', 'newFactorSpec', 'new_factor_code', 'factorCapabilityAssessments', 'allowNewFactorCode']) assert.ok(schema.includes(kw), `schema 含 ${kw}`);
  const runbook = fs.readFileSync(path.join(PLUGIN, 'skills/daily/references/runbook.md'), 'utf8');
  for (const kw of ['因子体系能力评估', 'getFactorKeys', 'newFactorSpec', 'new_factor_code', 'allowNewFactorCode']) assert.ok(runbook.includes(kw), `runbook 含 ${kw}`);
  const lead = fs.readFileSync(path.join(PLUGIN, 'agents/loop-lead.md'), 'utf8');
  for (const kw of ['因子体系能力评估', 'newFactorSpec', 'new_factor_code', 'allowNewFactorCode']) assert.ok(lead.includes(kw), `lead 含 ${kw}`);
  const leadPb = fs.readFileSync(path.join(ROOT, 'docs/agent-playbooks/loop-lead.md'), 'utf8');
  for (const kw of ['因子体系能力评估', 'newFactorSpec', 'new_factor_code', 'allowNewFactorCode']) assert.ok(leadPb.includes(kw), `lead playbook 含 ${kw}`);
  const skeptic = fs.readFileSync(path.join(PLUGIN, 'agents/loop-onchain-skeptic.md'), 'utf8');
  for (const kw of ['new_factor_code', 'newFactorSpec', 'factorCapabilityAssessments']) assert.ok(skeptic.includes(kw), `skeptic 含 ${kw}`);
  const exec = fs.readFileSync(path.join(PLUGIN, 'agents/loop-ab-executor.md'), 'utf8');
  for (const kw of ['new_factor_code', 'newFactorSpec', '_buildFactorMap', 'ADDED_KEYS']) assert.ok(exec.includes(kw), `executor 含 ${kw}`);
  const readme = fs.readFileSync(path.join(PLUGIN, 'README.md'), 'utf8');
  for (const kw of ['因子体系能力评估', '新因子创建', 'newFactorSpec', 'new_factor_code', 'v0.2.21']) assert.ok(readme.includes(kw), `README 含 ${kw}`);
  const method = fs.readFileSync(path.join(ROOT, 'docs/链上量化交易方法论.md'), 'utf8');
  for (const kw of ['因子体系能力评估', 'new_factor_code', 'newFactorSpec', 'getFactorKeys']) assert.ok(method.includes(kw), `methodology 含 ${kw}`);
});

check('docs/config: 实验 Case 分析与解决任务 + 新 agent/playbook/flow/case-inspect 接线完整', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'config.default.json'), 'utf8'));
  const tt = cfg.team.taskTypes && cfg.team.taskTypes.experimentCaseAnalysis;
  assert.ok(tt && tt.enabled === true);
  assert.strictEqual(tt.id, 'experiment_case_analysis');
  assert.strictEqual(tt.name, '实验 Case 分析与解决');
  assert.strictEqual(tt.ownerAgent, 'loop-case-analyst');
  assert.strictEqual(tt.coordinatorAgent, 'loop-lead');
  assert.ok(tt.script.includes('case-inspect.cjs'));
  assert.ok(tt.flowDoc === 'docs/agent-playbooks/flow-experiment-case-analysis.md');
  assert.strictEqual(tt.proposalSource, 'case_analysis');
  assert.strictEqual(tt.track, 'experiment_case_analysis');
  assert.strictEqual(tt.requiresSystemicPrevalence, true);
  assert.strictEqual(tt.requiresEngineAb, true);
  assert.ok(/必须支付的成本/.test(tt.mustPayCostRule));
  assert.ok(Array.isArray(tt.problemClasses) && tt.problemClasses.includes('liquidity_drain') && tt.problemClasses.includes('missed_reentry_point') && tt.problemClasses.includes('front_heavy_liquidity_small_bundle'));
  assert.ok(tt.outputs.includes('findings/case-analysis.json'));
  assert.ok(cfg.team.taskTypes.regularStrategyImprovement && cfg.team.taskTypes.bossRequest);
  assert.strictEqual(cfg.team.optionalAgents.caseAnalyst.enabled, true);
  assert.strictEqual(cfg.team.optionalAgents.caseAnalyst.agent, 'loop-case-analyst');
  assert.strictEqual(cfg.team.optionalAgents.caseAnalyst.script, 'plugins/strategy-loop/scripts/case-inspect.cjs');

  for (const rel of [
    'plugins/strategy-loop/agents/loop-case-analyst.md',
    'docs/agent-playbooks/loop-case-analyst.md',
    'docs/agent-playbooks/flow-experiment-case-analysis.md',
    'plugins/strategy-loop/scripts/case-inspect.cjs',
  ]) assert.ok(fs.existsSync(path.join(ROOT, rel)), `exists ${rel}`);

  const agent = fs.readFileSync(path.join(PLUGIN, 'agents/loop-case-analyst.md'), 'utf8');
  for (const kw of ['case-inspect.cjs', '流动性逐渐流失', '更年轻', '小额捆绑', '1m/5m K 线', '必须支付的成本', '普遍/显著', 'noChangeReasons', 'prevalenceEvidence', 'mustPayCost', 'findings/case-analysis.json', '门控简单原则', '原子', 'multi_or_composite', 'loop-lead', 'proposal_ready']) {
    assert.ok(agent.includes(kw), `case agent 含 ${kw}`);
  }
  const pb = fs.readFileSync(path.join(ROOT, 'docs/agent-playbooks/loop-case-analyst.md'), 'utf8');
  for (const kw of ['case-inspect.cjs', '必须支付的成本', '普遍', '流动性逐渐流失', '再入场', '小额捆绑', '1m/5m K 线', '前期 ticks', 'noChangeReasons', '门控简单原则', 'prevalenceEvidence', 'experiment_case_analysis']) {
    assert.ok(pb.includes(kw), `case playbook 含 ${kw}`);
  }
  const flow = fs.readFileSync(path.join(ROOT, 'docs/agent-playbooks/flow-experiment-case-analysis.md'), 'utf8');
  for (const kw of ['experiment_case_analysis', 'loop-case-analyst', '必须支付的成本', '系统性', 'case-inspect.cjs', '买入记录', '前期 ticks', '1m/5m K 线', 'skeptic', '五窗 A/B', 'improvement-points']) {
    assert.ok(flow.includes(kw), `case flow 含 ${kw}`);
  }
  const skill = fs.readFileSync(path.join(PLUGIN, 'skills/daily/SKILL.md'), 'utf8');
  for (const kw of ['0.1f', 'loop-case-analyst', '实验 Case 分析与解决', 'experiment_case_analysis', '--case-url', '--case', '--task', 'case-inspect.cjs', '必须支付的成本', '系统性证据', '实验 Case 分析与解决专节', 'flow-experiment-case-analysis.md']) {
    assert.ok(skill.includes(kw), `SKILL 含 ${kw}`);
  }
  const contracts = fs.readFileSync(path.join(PLUGIN, 'skills/daily/references/agent-contracts.md'), 'utf8');
  for (const kw of ['loop-case-analyst', '实验 Case 分析与解决契约', 'experiment_case_analysis', 'case-analysis.json', 'case-analysis.md', 'isMustPayCost', 'noChangeReasons', 'prevalenceEvidence', 'mustPayCostAssessment', 'problemClass', 'caseRefs']) {
    assert.ok(contracts.includes(kw), `contracts 含 ${kw}`);
  }
  const runbook = fs.readFileSync(path.join(PLUGIN, 'skills/daily/references/runbook.md'), 'utf8');
  for (const kw of ['case-inspect.cjs', '--case-url', '必须支付的成本', '1m/5m K 线', 'noChangeReasons', 'loop-case-analyst']) assert.ok(runbook.includes(kw), `runbook 含 ${kw}`);
  const schema = fs.readFileSync(path.join(PLUGIN, 'skills/daily/references/proposal-schema.md'), 'utf8');
  for (const kw of ['case_analysis', 'experiment_case_analysis', 'caseRefs', 'prevalenceEvidence', 'mustPayCostAssessment', 'problemClass']) assert.ok(schema.includes(kw), `schema 含 ${kw}`);
  const lead = fs.readFileSync(path.join(PLUGIN, 'agents/loop-lead.md'), 'utf8');
  for (const kw of ['experiment_case_analysis', 'loop-case-analyst', '必须支付的成本', '系统性证据', '实验 Case 分析与解决专节']) assert.ok(lead.includes(kw), `lead 含 ${kw}`);
  const leadPb = fs.readFileSync(path.join(ROOT, 'docs/agent-playbooks/loop-lead.md'), 'utf8');
  for (const kw of ['实验 Case 分析与解决', 'loop-case-analyst', '必须支付的成本', 'case_analysis', 'case-inspect.cjs']) assert.ok(leadPb.includes(kw), `lead playbook 含 ${kw}`);
  const skeptic = fs.readFileSync(path.join(PLUGIN, 'agents/loop-onchain-skeptic.md'), 'utf8');
  for (const kw of ['case_analysis', 'prevalenceEvidence', 'mustPayCostAssessment', '必须支付成本']) assert.ok(skeptic.includes(kw), `skeptic 含 ${kw}`);
  const readme = fs.readFileSync(path.join(PLUGIN, 'README.md'), 'utf8');
  for (const kw of ['v0.2.21', 'loop-case-analyst', '实验 Case 分析与解决', 'case-inspect.cjs', '--case-url', '必须支付的成本']) assert.ok(readme.includes(kw), `README 含 ${kw}`);
  const pbIndex = fs.readFileSync(path.join(ROOT, 'docs/agent-playbooks/README.md'), 'utf8');
  for (const kw of ['loop-case-analyst', '实验 Case 分析与解决', 'flow-experiment-case-analysis.md', 'case-inspect.cjs']) assert.ok(pbIndex.includes(kw), `playbooks README 含 ${kw}`);
  const method = fs.readFileSync(path.join(ROOT, 'docs/链上量化交易方法论.md'), 'utf8');
  for (const kw of ['loop-case-analyst', '实验 Case 分析与解决', 'case-inspect.cjs', '必须支付的成本']) assert.ok(method.includes(kw), `methodology 含 ${kw}`);
  const pj = JSON.parse(fs.readFileSync(path.join(PLUGIN, '.claude-plugin/plugin.json'), 'utf8'));
  assert.strictEqual(pj.version, '0.2.23');
  assert.ok(pj.description.includes('实验 Case 分析与解决'));
  // CLI --help 不触 DB
  const out = execFileSync(process.execPath, [path.join(P, 'case-inspect.cjs'), '--help'], { encoding: 'utf8' });
  assert.ok(out.includes('case-inspect.cjs') && out.includes('--url') && out.includes('--ticks-out'));
});

check('两项必答问题（v0.2.23）：是否参与本代币交易 + 更优买卖点规则（agent/playbook/flow/SKILL/contracts/README/config）', () => {
  const agent = fs.readFileSync(path.join(PLUGIN, 'agents/loop-case-analyst.md'), 'utf8');
  for (const kw of ['两项必答问题', '是否应该参与', '流动性提供', '自然形成', '资金实力', '拉盘意向', '作弊味道', '热门', '强庄', '砸盘', '冷门', 'participationAssessment', 'pricePointAssessment', 'tokenNature', 'providerProfile', 'capitalStrength', 'pumpIntent', 'cheatingFlavor', 'betterEntry', 'betterExit', 'observedBetter', 'ruleStatement', 'observableCondition', '严禁']) {
    assert.ok(agent.includes(kw), `case agent 含 ${kw}`);
  }
  const pb = fs.readFileSync(path.join(ROOT, 'docs/agent-playbooks/loop-case-analyst.md'), 'utf8');
  for (const kw of ['两项必答问题', 'participationAssessment', 'pricePointAssessment', 'tokenNature', 'capitalStrength', 'pumpIntent', 'cheatingFlavor', '热门', '强庄', '砸盘', '冷门', 'betterEntry', 'betterExit', 'observedBetter', 'ruleStatement']) assert.ok(pb.includes(kw), `case playbook 含 ${kw}`);
  const flow = fs.readFileSync(path.join(ROOT, 'docs/agent-playbooks/flow-experiment-case-analysis.md'), 'utf8');
  for (const kw of ['两项必答问题', 'participationAssessment', 'pricePointAssessment', 'observedBetter', '更便宜', '更高']) assert.ok(flow.includes(kw), `case flow 含 ${kw}`);
  const skill = fs.readFileSync(path.join(PLUGIN, 'skills/daily/SKILL.md'), 'utf8');
  for (const kw of ['两项必答问题', 'participationAssessment', 'pricePointAssessment', 'observedBetter', 'tokenNature']) assert.ok(skill.includes(kw), `SKILL 含 ${kw}`);
  const contracts = fs.readFileSync(path.join(PLUGIN, 'skills/daily/references/agent-contracts.md'), 'utf8');
  for (const kw of ['两项必答问题契约', 'participationAssessment', 'pricePointAssessment', 'tokenNature', 'providerProfile', 'observedBetter', 'ruleStatement']) assert.ok(contracts.includes(kw), `contracts 含 ${kw}`);
  const readme = fs.readFileSync(path.join(PLUGIN, 'README.md'), 'utf8');
  for (const kw of ['两项必答问题', 'participationAssessment', 'pricePointAssessment', 'v0.2.23']) assert.ok(readme.includes(kw), `README 含 ${kw}`);
  const method = fs.readFileSync(path.join(ROOT, 'docs/链上量化交易方法论.md'), 'utf8');
  for (const kw of ['两项必答问题', 'participationAssessment', 'pricePointAssessment', 'observedBetter']) assert.ok(method.includes(kw), `methodology 含 ${kw}`);
  const cfg = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'config.default.json'), 'utf8'));
  const ra = cfg.team.taskTypes.experimentCaseAnalysis.requiredAnswers;
  assert.strictEqual(ra.enabled, true);
  assert.strictEqual(ra.required, true);
  assert.deepStrictEqual(ra.questions.map(q => q.id), ['participationAssessment', 'pricePointAssessment']);
  assert.ok(ra.questions[0].verdictEnum.includes('participate') && ra.questions[0].verdictEnum.includes('avoid') && ra.questions[0].verdictEnum.includes('conditional'));
  assert.deepStrictEqual(ra.questions[0].tokenNatureEnum, ['liquidity_provided', 'organic', 'hybrid', 'unclear']);
  assert.strictEqual(ra.questions[1].rulesMustBeExAnte, true);
  assert.ok(ra.questions[1].observedBetterRule.includes('严禁'));
});

if (failed > 0) {
  console.error(`\n${failed} 项失败`);
  process.exit(1);
}
console.log('\nALL PASS');
