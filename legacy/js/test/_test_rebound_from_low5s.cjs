#!/usr/bin/env node
/**
 * T299 续六 5 秒低点反弹幅度因子 reboundFromLow5sPct 单测（零 DB 零网络）
 *
 * 覆盖：
 *   A. 空序列 / 仅尘 tick / 仅 outlier → null（fail-closed）
 *   B. 一路下跌（末价即 5s 最低价）→ 0；先砸后弹 → 精确 (last/min - 1) * 100
 *   C. 窗口边界：恰好 5000ms 内低点计入、5001ms 之外旧低点不计入（防深插针永久锁死）
 *   D. 断流冻结（cutoff 基准=末 tick ts，不随 now 漂移）+ 尘/outlier/chainLate 隔离
 *   E. 真实案源形状还原（牛 0x8f532088：-45.8% → -25.3% → +37.82% vs 阴跌 0%）
 *   F. getFactorKeys 探针收键 + ConditionEvaluator 校验 + FactorBuilder 透传 + 源码锁
 */
'use strict';

const fs = require('fs');
const path = require('path');
const FourMemeFactorAggregator = require('../src/services/FourMemeFactorAggregator');
const { ConditionEvaluator } = require('../src/strategies/ConditionEvaluator');
const { buildFactorValuesForTimeSeries } = require('../src/trading-engine/core/FactorBuilder');

let pass = 0, fail = 0;
function ok(cond, msg, detail) {
  if (cond) { pass++; return; }
  fail++;
  console.error(`✗ ${msg}` + (detail !== undefined ? ` | got=${JSON.stringify(detail)}` : ''));
}

function mkFa() {
  const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
  fa.registerToken('0xtok', { createdAtMs: 1000000, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
  return fa;
}

let _txSeq = 0;
function tick(ts, priceBnb, opts = {}) {
  const bnbAmount = opts.bnb ?? 0.2;
  const seq = ++_txSeq;
  return {
    token_address: '0xtok',
    timestamp: ts,
    price_bnb: priceBnb,
    price_usd: priceBnb > 0 ? priceBnb * 600 : null,
    bnb_amount: bnbAmount,
    token_amount: bnbAmount / priceBnb,
    trade_type: opts.type ?? 'sell',
    trader_address: opts.trader ?? '0x1111111111111111111111111111111111111111',
    sender_address: opts.trader ?? '0x1111111111111111111111111111111111111111',
    block_number: opts.bn ?? Math.floor(ts / 1000),
    log_index: opts.li ?? seq,
    tx_hash: '0x' + seq.toString(16).padStart(8, '0'),
    price_outlier: opts.outlier ?? false,
  };
}

// ── A. 空序列 / 仅尘 tick → null ──
{
  const fa = mkFa();
  ok(fa.buildFactorMap('0xtok', 1005000).reboundFromLow5sPct === null, 'A1 空序列 → null');
  fa.processTick(tick(1001000, 1e-8, { bnb: 0.0001 })); // 尘 tick 不进可靠价链
  ok(fa.buildFactorMap('0xtok', 1002000).reboundFromLow5sPct === null, 'A2 仅尘 tick → null');
}

// ── B. 阴跌 → 0；先砸后弹 → 精确反弹 % ──
{
  const fa = mkFa();
  fa.processTick(tick(1000000, 100e-9, { bn: 10, li: 1, type: 'buy' }));
  fa.processTick(tick(1001000, 80e-9, { bn: 11, li: 1, type: 'sell' }));
  fa.processTick(tick(1002000, 60e-9, { bn: 12, li: 1, type: 'sell' }));
  ok(fa.buildFactorMap('0xtok', 1002000).reboundFromLow5sPct === 0, 'B1 末价即 5s 最低 → 0');

  fa.processTick(tick(1003000, 75e-9, { bn: 13, li: 1, type: 'buy' }));
  // (75 / 60 - 1) * 100 = 25.0
  ok(fa.buildFactorMap('0xtok', 1003000).reboundFromLow5sPct === 25, 'B2 60→75 精确反弹 25%', fa.buildFactorMap('0xtok', 1003000).reboundFromLow5sPct);
}

// ── C. 5s 窗口精确边界（含 5000ms，不含 5001ms —— 防早期插针永久锁死） ──
{
  const fa = mkFa();
  fa.processTick(tick(1000000, 100e-9, { bn: 1, li: 1, type: 'buy' }));
  fa.processTick(tick(1001000, 50e-9, { bn: 2, li: 1, type: 'sell' })); // 深插针低点 @ t=1001s
  fa.processTick(tick(1005000, 75e-9, { bn: 6, li: 1, type: 'sell' }));
  fa.processTick(tick(1006000, 70e-9, { bn: 7, li: 1, type: 'sell' })); // 距 1001s 恰 5000ms（含内）
  const at5000 = fa.buildFactorMap('0xtok', 1006000).reboundFromLow5sPct;
  ok(at5000 === 40, 'C1 恰 5000ms 低点仍计入（70/50-1=40%）', at5000);

  // 1ms 后（t=1006001）：1001000 滑出 5s 窗，新窗最低=70 → 70/70-1=0（解除插针锁死）
  fa.processTick(tick(1006001, 70e-9, { bn: 8, li: 1, type: 'sell' }));
  const at5001 = fa.buildFactorMap('0xtok', 1006001).reboundFromLow5sPct;
  ok(at5001 === 0, 'C2 5001ms 滑出窗口后旧插针不再锁死 → 0%', at5001);
}

// ── D. 断流冻结 + outlier/尘隔离 ──
{
  const fa = mkFa();
  fa.processTick(tick(1000000, 100e-9, { bn: 1, li: 1, type: 'buy' }));
  fa.processTick(tick(1001000, 50e-9, { bn: 2, li: 1, type: 'sell' }));
  fa.processTick(tick(1002000, 60e-9, { bn: 3, li: 1, type: 'buy' })); // +20%
  // 过 30 秒无新 tick，now 远超 5s：应冻结在末 tick 时刻读数 20
  ok(fa.buildFactorMap('0xtok', 1032000).reboundFromLow5sPct === 20, 'D1 断流冻结在末 tick 时刻（不随 now 归零）');
  // 注入尘 tick 极低价（<minPriceUpdateBnb 0.002）不应污染可靠价链
  fa.processTick(tick(1003000, 10e-9, { bn: 4, li: 1, type: 'sell', bnb: 0.001 }));
  ok(fa.buildFactorMap('0xtok', 1003000).reboundFromLow5sPct === 20, 'D2 尘 tick 低价不进可靠价链');
  // 注入迟到旧块（chainLate）低价不应污染可靠价链
  fa.processTick(tick(1004000, 10e-9, { bn: 2, li: 0, type: 'sell', bnb: 0.5 }));
  ok(fa.buildFactorMap('0xtok', 1004000).reboundFromLow5sPct === 20, 'D3 chainLate 旧块低价不进可靠价链');
}

// ── E. 案源还原：牛 0x8f532088（买入价→-45.8%→弹回 -25.3%） ──
{
  const fa = mkFa();
  const base = 2.124e-8;
  fa.processTick(tick(1998000, base * 1.000, { bn: 99, li: 1, type: 'buy' }));   // 买入价 0%
  fa.processTick(tick(2000000, base * 0.731, { bn: 100, li: 1, type: 'sell' })); // -26.9%
  fa.processTick(tick(2001000, base * 0.542, { bn: 101, li: 1, type: 'sell' })); // -45.8%
  fa.processTick(tick(2002000, base * 0.747, { bn: 102, li: 1, type: 'buy' }));  // -25.3%
  const f = fa.buildFactorMap('0xtok', 2002000);
  // (0.747 / 0.542 - 1) * 100 = 37.82
  ok(Math.abs(f.reboundFromLow5sPct - 37.82) < 0.05, 'E1 牛 0x8f53 真实回弹 37.82%', f.reboundFromLow5sPct);
  ok(f.chg5Pct < 0 && f.reboundFromLow5sPct >= 10, 'E2 此时 chg5 仍负但 reboundFromLow5sPct 清晰捕获回弹', { chg5: f.chg5Pct, reb: f.reboundFromLow5sPct });
}

// ── F. 探针收键 + ConditionEvaluator + FactorBuilder 透传 + 源码锁 ──
{
  const fa = mkFa();
  const keys = new Set(fa.getFactorKeys());
  ok(keys.has('reboundFromLow5sPct'), 'F1 getFactorKeys 含 reboundFromLow5sPct');

  const ev = new ConditionEvaluator();
  const cond = "boughtByPointType == 'market_maker_rhythm_pit' AND profitPercent <= -25 AND anchorTickIsBuy == 0 AND reboundFromLow5sPct < 10";
  const v = ev.validateCondition(ev.parseCondition(cond), keys);
  ok(v.valid === true, 'F2 mmStopLoss 新条件通过未知因子校验', v);

  ok(ev.evaluate(cond, { boughtByPointType: 'market_maker_rhythm_pit', profitPercent: -30, anchorTickIsBuy: 0, reboundFromLow5sPct: 0 }) === true, 'F3 卖单且无回弹 → 触发止损');
  ok(ev.evaluate(cond, { boughtByPointType: 'market_maker_rhythm_pit', profitPercent: -30, anchorTickIsBuy: 1, reboundFromLow5sPct: 0 }) === false, 'F4 买单 → 不止损');
  ok(ev.evaluate(cond, { boughtByPointType: 'market_maker_rhythm_pit', profitPercent: -30, anchorTickIsBuy: 0, reboundFromLow5sPct: 12 }) === false, 'F5 已回弹 ≥10% → 不止损');
  ok(ev.evaluate(cond, { boughtByPointType: 'market_maker_rhythm_pit', profitPercent: -30, anchorTickIsBuy: 0, reboundFromLow5sPct: null }) === false, 'F6 null → fail-closed 不触发');

  const snap = buildFactorValuesForTimeSeries({ reboundFromLow5sPct: 12.34 });
  ok(snap.reboundFromLow5sPct === 12.34, 'F7 FactorBuilder 快照透传 reboundFromLow5sPct', snap.reboundFromLow5sPct);

  const src = fs.readFileSync(path.join(__dirname, '../src/services/FourMemeFactorAggregator.js'), 'utf8');
  ok(src.includes("reboundFromLow5sPct: _need('reboundFromLow5sPct') ? _reboundFromWindowLow(state._relPriceTrend, 5) : null"),
    'F8 源码锁：FA 使用 _reboundFromWindowLow(state._relPriceTrend, 5)（按需构建守卫）');
}

console.log(`reboundFromLow5sPct（T299 续六）单测：${pass} 通过，${fail} 失败`);
if (fail > 0) process.exit(1);
