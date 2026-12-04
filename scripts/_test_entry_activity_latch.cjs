#!/usr/bin/env node
/**
 * 单测：FA 锁存键 entryActTotalBnb30s（T265 续二 2026-11-30）——零 DB 零网络。
 *
 * 用户裁定：「增加一个低活跃度代币断流信号过滤门，如果代币在买入点位之前，活跃度就很低，那么它的断流在
 * 价格基本不降的前提下，就要宽松些」——「买入点位之前活跃度低」的判据源 = 买信号 fire 时刻前 30s 成交额
 * （FA markEntryActivity 锁存，因子键 entryActTotalBnb30s；卖出门层第七门 stall_quiet_hold 读它）。
 *
 *   A 未锁存 = null（未持仓字面量与主表同；null = 证据不足 → 门不生效，断流止损照常）
 *   B 锁存值 = 买入点位时刻（asOf）前 30s 成交额，与同刻 actTotalBnb30s 逐位相同；锁存后不随时间 / 新 tick 漂移
 *   C 写一次（首买定终身）；非有限 asOf / 未注册 token no-op（不写脏值）；clearBuyState 不重置
 *   D 探针收键（未知因子三防线自动认得）
 *   E 两引擎买成交点接线源码锁 + 回测续跑锚（原信号登记时刻，与实盘 signal.timestamp 对齐）
 *   F 端到端：锁存值 → 第七门结论（低活跃未跌的断流信号拦 / 活跃度不低或未锁存照常放行）
 *
 * 用法：node scripts/_test_entry_activity_latch.cjs
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FourMemeFactorAggregator = require('../src/services/FourMemeFactorAggregator');

const ROOT = path.resolve(__dirname, '..');
const SRC = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const T0 = 1700000000000;
let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exit(1); }
}
/** 浮点求和容差比较（环内累加次序带来的 1e-16 级噪声不算差异） */
const near = (a, b) => typeof a === 'number' && Number.isFinite(a) && Math.abs(a - b) < 1e-9;
function newFA() {
  const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
  fa.registerToken('0xtoken', { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
  return fa;
}
let seq = 0;
function mkTick(o) {
  return Object.assign({
    token_address: '0xtoken', trade_type: 'buy', trader_address: null, sender_address: null,
    price_bnb: 1e-9, price_usd: 5, bnb_amount: 1, token_amount: 1000,
    block_number: 100, timestamp: T0 + 1000, tx_hash: '0xtx', log_index: 0,
  }, o, { log_index: o.log_index ?? (seq++) });
}
/** 三笔成交：+1s 买 0.2 / +20s 买 0.1 / +40s 买 0.3 */
function feed(fa) {
  fa.processTick(mkTick({ timestamp: T0 + 1000, trader_address: 'wA', bnb_amount: 0.2 }), {});
  fa.processTick(mkTick({ timestamp: T0 + 20000, trader_address: 'wB', bnb_amount: 0.1 }), {});
  fa.processTick(mkTick({ timestamp: T0 + 40000, trader_address: 'wC', bnb_amount: 0.3 }), {});
}

console.log('A. 未锁存 = null');
{
  const fa = newFA();
  feed(fa);
  check('A1 未锁存：主表 entryActTotalBnb30s=null（同刻 actTotalBnb30s 有值——两键独立）', () => {
    const f = fa.buildFactorMap('0xtoken', T0 + 45000);
    assert.ok(near(f.actTotalBnb30s, 0.4)); // [+15s, +45s) = +20s 0.1 + +40s 0.3
    assert.strictEqual(f.entryActTotalBnb30s, null);
  });
  check('A2 15s/30s/60s 窗与锁存键互不影响（未锁存不影响既有键）', () => {
    const f = fa.buildFactorMap('0xtoken', T0 + 45000);
    assert.ok(near(f.actTotalBnb15s, 0.3), String(f.actTotalBnb15s)); // [+30s, +45s) 只含 +40s 那笔
    assert.ok(near(f.actTotalBnb60s, 0.6), String(f.actTotalBnb60s)); // 三笔全含
  });
}

console.log('B. 锁存值 = 买入点位时刻前 30s 成交额');
{
  const fa = newFA();
  feed(fa);
  const FIRE = T0 + 45000; // 30s 窗 [FIRE−30000, FIRE) = [+15s, +45s) → 0.1 + 0.3
  fa.markEntryActivity('0xtoken', FIRE);
  check('B1 ★ 锁存=asOf 前 30s 成交额（与同刻 actTotalBnb30s 逐位相同）', () => {
    const f = fa.buildFactorMap('0xtoken', FIRE);
    assert.ok(near(f.entryActTotalBnb30s, 0.4), String(f.entryActTotalBnb30s));
    assert.ok(near(f.actTotalBnb30s, 0.4), String(f.actTotalBnb30s));
  });
  check('B2 ★ 锁存后不随时间漂移：晚 40s 评估，actTotalBnb30s 已变、锁存键不变', () => {
    const f = fa.buildFactorMap('0xtoken', FIRE + 40000);
    assert.strictEqual(f.actTotalBnb30s, 0); // [+55s, +85s) 窗内无成交
    assert.ok(near(f.entryActTotalBnb30s, 0.4), String(f.entryActTotalBnb30s));
  });
  check('B3 ★ 锁存后不随新 tick 漂移：锁存后再来 0.9 BNB 买，锁存键不变', () => {
    fa.processTick(mkTick({ timestamp: FIRE + 2000, trader_address: 'wD', bnb_amount: 0.9 }), {});
    const f = fa.buildFactorMap('0xtoken', FIRE + 3000);
    assert.ok(near(f.actTotalBnb30s, 1.3), String(f.actTotalBnb30s));
    assert.ok(near(f.entryActTotalBnb30s, 0.4), String(f.entryActTotalBnb30s));
  });
  check('B4 as-of 防前视：锁存后才到的成交不计入（asOf 传 fire 时刻，环里有更晚的行也只算窗口内）', () => {
    const fa2 = newFA();
    feed(fa2);
    fa2.processTick(mkTick({ timestamp: T0 + 40000, trader_address: 'wE', bnb_amount: 5 }), {}); // fire 之前 5s 的大单才计入
    const fa3 = newFA();
    feed(fa3);
    fa3.processTick(mkTick({ timestamp: T0 + 50000, trader_address: 'wE', bnb_amount: 5 }), {}); // fire 之后 5s 的大单不计入
    fa2.markEntryActivity('0xtoken', T0 + 45000);
    fa3.markEntryActivity('0xtoken', T0 + 45000);
    assert.ok(near(fa2.buildFactorMap('0xtoken', T0 + 45000).entryActTotalBnb30s, 5.4));
    assert.ok(near(fa3.buildFactorMap('0xtoken', T0 + 45000).entryActTotalBnb30s, 0.4));
  });
}

console.log('C. 写一次 / no-op / 不随清仓重置');
{
  const fa = newFA();
  feed(fa);
  fa.markEntryActivity('0xtoken', T0 + 45000);
  fa.markEntryActivity('0xtoken', T0 + 70000); // 第二次（别的时刻）不覆盖
  check('C1 ★ 写一次（首买定终身，与 markBoughtByPointType 同构）', () => {
    assert.ok(near(fa.buildFactorMap('0xtoken', T0 + 70000).entryActTotalBnb30s, 0.4));
  });
  fa.clearBuyState('0xtoken');
  check('C2 clearBuyState 不重置锁存（卖出清账后键仍在——该票不会再被策略买第二次）', () => {
    assert.ok(near(fa.buildFactorMap('0xtoken', T0 + 70000).entryActTotalBnb30s, 0.4));
  });
  check('C3 非有限 asOf → no-op（不写脏值）', () => {
    for (const bad of [NaN, undefined, null, '45000', Infinity, {}]) {
      const f = newFA();
      feed(f);
      f.markEntryActivity('0xtoken', bad);
      assert.strictEqual(f.buildFactorMap('0xtoken', T0 + 45000).entryActTotalBnb30s, null, `asOf=${String(bad)}`);
    }
  });
  check('C4 未注册 token / 空 token → no-op 不抛', () => {
    const f = newFA();
    f.markEntryActivity('0xunknown', T0 + 45000);
    f.markEntryActivity(undefined, T0 + 45000);
    assert.strictEqual(f.buildFactorMap('0xtoken', T0 + 45000).entryActTotalBnb30s, null);
  });
  check('C5 买入点位前零成交 → 锁存 0（有证据零值，非 null）', () => {
    const f = newFA();
    f.markEntryActivity('0xtoken', T0 + 45000);
    assert.strictEqual(f.buildFactorMap('0xtoken', T0 + 45000).entryActTotalBnb30s, 0);
  });
}

console.log('D. 探针收键');
{
  const keys = new FourMemeFactorAggregator({}).getFactorKeys();
  check('D1 getFactorKeys 含 entryActTotalBnb30s（未知因子三防线自动认得；卖腿条件串可直接引用）', () => {
    assert.ok(keys.has('entryActTotalBnb30s'));
  });
}

console.log('E. 两引擎买成交点接线（源码锁）');
{
  const FM = SRC('src/trading-engine/implementations/FourMemeWssTradingEngine.js');
  const BT = SRC('src/trading-engine/implementations/BacktestEngine.js');
  const AB = SRC('src/trading-engine/core/AbstractTradingEngine.js');
  const count = (s, sub) => s.split(sub).length - 1;
  check('E1 ★ 实时引擎策略买成交点：markBoughtByPointType 之后 markEntryActivity——续跑取 resume.signalRegisteredAt（原信号登记时刻）、缺省取 signal.timestamp（fire 时刻）', () => {
    const i = FM.indexOf('this._factorAggregator.markEntryActivity(token.token,');
    const j = FM.lastIndexOf('this._factorAggregator.markBoughtByPointType(token.token,', i);
    assert.ok(i > 0 && j > 0 && i - j < 700, `锚点距离 ${i - j}`);
    assert.ok(/markEntryActivity\(token\.token,\s*opts\.resume && Number\.isFinite\(opts\.resume\.signalRegisteredAt\)\s*\? opts\.resume\.signalRegisteredAt\s*:\s*\(signal\.timestamp instanceof Date \? signal\.timestamp\.getTime\(\) : Date\.now\(\)\)\);/.test(FM),
      '实时买成交点 markEntryActivity 须为「续跑取 signalRegisteredAt / 缺省取 signal.timestamp」形状');
    assert.strictEqual(count(FM, 'markEntryActivity('), 1); // 手工买 / 重启恢复不锁存（=null=门不生效）
  });
  check('E1b ★事故现场反证：续跑路径锁存到重试时刻的旧形状（裸 signal.timestamp）不得回潮', () => {
    assert.ok(!/markEntryActivity\(token\.token,\s*signal\.timestamp instanceof Date/.test(FM),
      'markEntryActivity 裸读 signal.timestamp：T203 续跑时 signal 每次重建=new Date()=重试时刻≠原 fire');
  });
  check('E2 ★ 回测买成交点：首评 asOf=成交虚拟时刻（fire==成交同 tick）；续跑取原信号登记时刻', () => {
    assert.ok(BT.includes('this._factorAggregator.markEntryActivity(token.token,'));
    assert.ok(BT.includes('opts.resume && Number.isFinite(opts.resume.signalRegisteredAt) ? opts.resume.signalRegisteredAt : nowTs);'));
    assert.strictEqual(count(BT, 'markEntryActivity('), 1);
  });
  check('E3 ★ 续跑携带原信号登记时刻（回测续跑的 fireTs 是重评 tick ≠ 原 fire——不带回去则实盘 signal.timestamp 与回测窗口错位）', () => {
    assert.ok(AB.includes('signalRegisteredAt: p.registeredAt }'));
  });
}

console.log('F. 端到端：锁存值 → 第七门结论');
{
  const Legacy = require('../src/trading-engine/core/factor-sell-filter');
  const SGL = require('../src/trading-engine/core/sell-gate-layer');
  const SPTR = require('../src/market-analysis/sell-point-type-router');
  // 第七门缺省关闭（A/B 否证：集合窗 filter −1.24pt / extend −0.78pt；用户举例的 FLAP人生 0x7955…7777 开门后 +0.004 → −0.043 B）
  const ON = SPTR.resolveSellPointTypePolicyOverride({ '*': { stallQuietHold: { mode: 'filter' } } }); // 显式启用
  const CFG = Legacy.normalizeFactorSellFilterConfig({ enabled: true }).normalized;
  const STALL = { id: 'sell_0_0', condition: 'idleSecSinceLastSubstantialTick >= 55' };
  const mkF = (latched, extra) => {
    const f = Object.assign({}, latched);
    f.marketCap = 7;
    f.idleSecSinceLastSubstantialTick = 60;
    f.drawdownFromHighestSinceLastBuy = -1;
    return Object.assign(f, extra || {});
  };
  const lowFA = newFA();
  feed(lowFA);
  lowFA.markEntryActivity('0xtoken', T0 + 45000); // 0.4 < 0.49
  const lowF = lowFA.buildFactorMap('0xtoken', T0 + 45000);
  const highFA = newFA();
  feed(highFA);
  highFA.processTick(mkTick({ timestamp: T0 + 30000, trader_address: 'wZ', bnb_amount: 0.2 }), {});
  highFA.markEntryActivity('0xtoken', T0 + 45000); // 0.6 ≥ 0.49
  const highF = highFA.buildFactorMap('0xtoken', T0 + 45000);
  const noFA = newFA();
  feed(noFA);
  const noF = noFA.buildFactorMap('0xtoken', T0 + 45000); // 未锁存
  check('F0 ★ 第七门缺省关闭——同一「买入点位前低活跃 ∧ 价格未跌」的断流信号照常放行（原始判定照算：命中·未激活）', () => {
    const r = SGL.judgeSellGateLayer(CFG, mkF(lowF), STALL);
    assert.strictEqual(r.blocked, false);
    const w = r.gateLayer.rows.find((x) => x.id === 'stall_quiet_hold');
    assert.strictEqual(w.hit, true);
    assert.strictEqual(w.activated, false);
    assert.strictEqual(w.offBy.join(','), 'policy_skip');
  });
  check('F1 ★ 买入点位前低活跃（0.4B/30s）∧ 价格未跌 → 断流信号被第七门过滤（显式启用时）', () => {
    const r = SGL.judgeSellGateLayer(CFG, mkF(lowF), STALL, null, ON);
    assert.strictEqual(r.blocked, true);
    assert.strictEqual(r.rule, 'stall_quiet_hold');
    const w = r.gateLayer.rows.find((x) => x.id === 'stall_quiet_hold');
    assert.strictEqual(w.value, '买点前30s成交=0.4B · 距买入后峰值=-1% · 断流=60s');
  });
  check('F2 ★ 买入点位前活跃度不低（0.6B/30s）→ 同一断流信号照常放行', () => {
    const r = SGL.judgeSellGateLayer(CFG, mkF(highF), STALL, null, ON);
    assert.strictEqual(r.blocked, false);
    assert.strictEqual(r.gateLayer.rows.find((x) => x.id === 'stall_quiet_hold').hit, false);
  });
  check('F3 ★ 未锁存（null=手工买 / 重启恢复）→ 门不生效，断流止损照常（不拿残缺证据放宽保命腿）', () => {
    const r = SGL.judgeSellGateLayer(CFG, mkF(noF), STALL, null, ON);
    assert.strictEqual(r.blocked, false);
    assert.strictEqual(r.gateLayer.rows.find((x) => x.id === 'stall_quiet_hold').hit, false);
  });
  check('F4 ★ FLAP人生 0x7955…7777 型帧（低活跃票断流时价格丝毫未跌）：显式启用后——价格未跌被过滤、价格明显下跌（≤−3%）才接受断流卖出（⚠引擎 A/B：该门启用后在本集合为负，缺省关闭）', () => {
    const before = Legacy.judgeFactorSellFilter(CFG, mkF(lowF, { drawdownFromHighestSinceLastBuy: 1.9 }), STALL); // 修正前门链
    const held = SGL.judgeSellGateLayer(CFG, mkF(lowF, { drawdownFromHighestSinceLastBuy: 1.9 }), STALL, null, ON); // 价格 +1.9%（未跌）
    const sold = SGL.judgeSellGateLayer(CFG, mkF(lowF, { drawdownFromHighestSinceLastBuy: -3.5 }), STALL, null, ON); // 价格跌 3.5%
    assert.strictEqual(before.blocked, false);
    assert.strictEqual(held.blocked, true);
    assert.strictEqual(held.rule, 'stall_quiet_hold');
    assert.strictEqual(sold.blocked, false);
  });
}

console.log(`\nentryActTotalBnb30s 锁存单测：${passed} 通过`);
