#!/usr/bin/env node
'use strict';
// T313 续三：firstBlockBuySupplyPct（首个成交块内买入占总供应量 %）零 DB 零网络单测
// 覆盖：精确值 / 首块闭合后永不随后续买卖稀释（与 firstBlockBuyShare 对比）/ 卖出不计入 /
//       两阶段喂食（deferWallet + applyWalletTick）恰计一次 ≡ 直推 / totalSupply=0 或无块号 → null /
//       首块全卖 → 0 / FactorBuilder 透传 / getFactorKeys 探针与 ConditionEvaluator 校验。
const FA = require('../src/services/FourMemeFactorAggregator.js');
const { buildFactorValuesForTimeSeries } = require('../src/trading-engine/core/FactorBuilder.js');
const { ConditionEvaluator } = require('../src/strategies/ConditionEvaluator.js');

let pass = 0, fail = 0;
function ok(cond, msg, detail) {
  if (cond) { pass++; }
  else { fail++; console.error('FAIL:', msg, detail !== undefined ? JSON.stringify(detail) : ''); }
}
function approx(a, b, eps, msg) {
  ok(typeof a === 'number' && Math.abs(a - b) <= eps, msg, { actual: a, expected: b });
}

function makeFA() {
  return new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, null);
}
function mkTick(addr, { type = 'buy', blk = 100, li = 1, ts = 1700000001000, bnb = 0.5, tok = 5e7, w = '0xaaa', tx = '0x1' } = {}) {
  return {
    token_address: addr,
    trade_type: type,
    trader_address: w,
    sender_address: w,
    price_bnb: 1e-8,
    bnb_amount: bnb,
    token_amount: tok,
    block_number: blk,
    log_index: li,
    timestamp: ts,
    tx_hash: tx,
    platform: 'flap',
  };
}

// 1. 精确值：首块多笔买入累加 ÷ totalSupply × 100；首块内卖出不计入；后续块买卖不改变值（锁死不稀释）
{
  const fa = makeFA();
  const a = '0x1111000000000000000000000000000000007777';
  const t0 = 1700000000000;
  fa.registerToken(a, { createdAtMs: t0, totalSupply: 1e9, symbol: 'T1', platform: 'flap' });
  // 首块 blk=100：买 1.2e8 + 买 0.8e8 + 卖 0.5e8 → 首块买入占供应量 = 20%
  fa.processTick(mkTick(a, { blk: 100, li: 1, ts: t0 + 1000, bnb: 0.9, tok: 1.2e8, w: '0xw1', tx: '0x1' }), { emitFactors: false });
  fa.processTick(mkTick(a, { blk: 100, li: 2, ts: t0 + 1000, bnb: 0.6, tok: 0.8e8, w: '0xw2', tx: '0x2' }), { emitFactors: false });
  fa.processTick(mkTick(a, { blk: 100, li: 3, ts: t0 + 1000, type: 'sell', bnb: 0.4, tok: 0.5e8, w: '0xw1', tx: '0x3' }), { emitFactors: false });
  const f1 = fa.buildFactorMap(a, t0 + 1000);
  approx(f1.firstBlockBuySupplyPct, 20, 1e-9, '首块 1.2e8 + 0.8e8（卖出 0.5e8 不计）= 20%');

  // 后续块 blk=101, 102 大量买入（总买额翻 10 倍）：firstBlockBuyShare 显著稀释，但 firstBlockBuySupplyPct 锁死恒为 20
  fa.processTick(mkTick(a, { blk: 101, li: 1, ts: t0 + 5000, bnb: 5.0, tok: 3.0e8, w: '0xw3', tx: '0x4' }), { emitFactors: false });
  fa.processTick(mkTick(a, { blk: 102, li: 1, ts: t0 + 10000, bnb: 8.5, tok: 2.0e8, w: '0xw4', tx: '0x5' }), { emitFactors: false });
  const f2 = fa.buildFactorMap(a, t0 + 10000);
  approx(f2.firstBlockBuySupplyPct, 20, 1e-9, '后续块大买后 firstBlockBuySupplyPct 仍锁死 20%（零稀释）');
  ok(f2.firstBlockBuyShare !== null && f2.firstBlockBuyShare < 0.15, '反证：旧键 firstBlockBuyShare 已被稀释到 <0.15', f2.firstBlockBuyShare);
}

// 2. 两阶段喂食（deferWallet: true + applyWalletTick）恰计一次 ≡ 直推（防双计）
{
  const faDirect = makeFA();
  const faDefer = makeFA();
  const a = '0x2222000000000000000000000000000000007777';
  const t0 = 1700000000000;
  faDirect.registerToken(a, { createdAtMs: t0, totalSupply: 1e9, symbol: 'T2', platform: 'flap' });
  faDefer.registerToken(a, { createdAtMs: t0, totalSupply: 1e9, symbol: 'T2', platform: 'flap' });
  const ticks = [
    mkTick(a, { blk: 200, li: 1, ts: t0 + 1000, bnb: 1.0, tok: 1.5e8, w: '0xw1', tx: '0xa' }),
    mkTick(a, { blk: 200, li: 2, ts: t0 + 1000, bnb: 0.7, tok: 0.95e8, w: '0xw2', tx: '0xb' }),
    mkTick(a, { blk: 201, li: 1, ts: t0 + 2000, bnb: 0.5, tok: 0.5e8, w: '0xw3', tx: '0xc' }),
  ];
  for (const tk of ticks) {
    faDirect.processTick(tk, { emitFactors: false });
    faDefer.processTick(tk, { emitFactors: false, deferWallet: true });
  }
  // 钱包段补喂之前（价格段已计）：两阶段已与直推一致（零回查延迟）
  approx(faDefer.buildFactorMap(a, t0 + 2000).firstBlockBuySupplyPct, 24.5, 1e-9, 'deferWallet 补喂钱包段前已可读出精确值 24.5%');
  // 乱序补喂钱包段后：不重复计数，仍精确等于直推
  for (const tk of [...ticks].reverse()) faDefer.applyWalletTick(tk);
  const fD = faDirect.buildFactorMap(a, t0 + 2000);
  const fF = faDefer.buildFactorMap(a, t0 + 2000);
  approx(fF.firstBlockBuySupplyPct, fD.firstBlockBuySupplyPct, 1e-9, '两阶段补喂后 ≡ 直推（恰计一次，无双计）');
  approx(fF.firstBlockBuySupplyPct, 24.5, 1e-9, '精确值 24.5%');
}

// 3. 边界：totalSupply=0 → null；无 block_number → null；首块全卖 → 0；字符串 token_amount 正常数值累加
{
  const fa = makeFA();
  const t0 = 1700000000000;
  const aNoSup = '0x3333000000000000000000000000000000007777';
  fa.registerToken(aNoSup, { createdAtMs: t0, totalSupply: 0, symbol: 'NS', platform: 'flap' });
  fa.processTick(mkTick(aNoSup, { blk: 300, ts: t0 + 1000, tok: 1e8 }), { emitFactors: false });
  ok(fa.buildFactorMap(aNoSup, t0 + 1000).firstBlockBuySupplyPct === null, 'totalSupply=0 → null');

  const aNoBlk = '0x4444000000000000000000000000000000007777';
  fa.registerToken(aNoBlk, { createdAtMs: t0, totalSupply: 1e9, symbol: 'NB', platform: 'flap' });
  fa.processTick(mkTick(aNoBlk, { blk: null, ts: t0 + 1000, tok: 1e8 }), { emitFactors: false });
  ok(fa.buildFactorMap(aNoBlk, t0 + 1000).firstBlockBuySupplyPct === null, '未见带块号 tick → null');

  const aSellOnly = '0x5555000000000000000000000000000000007777';
  fa.registerToken(aSellOnly, { createdAtMs: t0, totalSupply: 1e9, symbol: 'SO', platform: 'flap' });
  fa.processTick(mkTick(aSellOnly, { blk: 400, type: 'sell', ts: t0 + 1000, tok: 1e8 }), { emitFactors: false });
  fa.processTick(mkTick(aSellOnly, { blk: 401, type: 'buy', ts: t0 + 2000, tok: 2e8 }), { emitFactors: false });
  ok(fa.buildFactorMap(aSellOnly, t0 + 2000).firstBlockBuySupplyPct === 0, '首块全卖 → 0（后续块买不进首块）');

  const aStr = '0x6666000000000000000000000000000000007777';
  fa.registerToken(aStr, { createdAtMs: t0, totalSupply: 1e9, symbol: 'ST', platform: 'flap' });
  fa.processTick(mkTick(aStr, { blk: 500, li: 1, ts: t0 + 1000, tok: '100000000' }), { emitFactors: false });
  fa.processTick(mkTick(aStr, { blk: 500, li: 2, ts: t0 + 1000, tok: '50000000' }), { emitFactors: false });
  approx(fa.buildFactorMap(aStr, t0 + 1000).firstBlockBuySupplyPct, 15, 1e-9, '字符串 token_amount 数值累加 = 15%');
}

// 4. 探针、FactorBuilder 快照透传、ConditionEvaluator 校验与真值边界（19.9999 过 / 20 拒 / null 拒）
{
  const keys = makeFA().getFactorKeys();
  ok(keys.has('firstBlockBuySupplyPct'), 'getFactorKeys 探针包含 firstBlockBuySupplyPct');
  const snap = buildFactorValuesForTimeSeries({ firstBlockBuySupplyPct: 18.75 });
  ok(snap.firstBlockBuySupplyPct === 18.75, 'FactorBuilder.buildFactorValuesForTimeSeries 透传 firstBlockBuySupplyPct', snap.firstBlockBuySupplyPct);
  const snapNull = buildFactorValuesForTimeSeries({});
  ok(snapNull.firstBlockBuySupplyPct === null, 'FactorBuilder 缺键透传 null', snapNull.firstBlockBuySupplyPct);

  const ev = new ConditionEvaluator();
  const cond = 'firstBlockBuySupplyPct < 20';
  const v = ev.validateCondition(cond, keys);
  ok(v.valid === true, 'ConditionEvaluator 校验通过', v);
  ok(ev.evaluate(cond, { firstBlockBuySupplyPct: 19.9999 }) === true, '19.9999 < 20 → true');
  ok(ev.evaluate(cond, { firstBlockBuySupplyPct: 20 }) === false, '20 < 20 → false');
  ok(ev.evaluate(cond, { firstBlockBuySupplyPct: 44.8 }) === false, '安安羊 44.8 < 20 → false');
  ok(ev.evaluate(cond, { firstBlockBuySupplyPct: null }) === false, 'null < 20 → false（fail-closed）');
}

console.log(`_test_first_block_buy_supply_pct: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
