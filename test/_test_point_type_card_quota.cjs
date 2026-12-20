#!/usr/bin/env node
'use strict';
/**
 * 2026-12-20 用户裁定：实盘/虚拟盘支持 pointType 单独设置卡牌额度（config.pointTypes.cardQuota）。
 * 零 DB 零网络单测：
 *   A. resolvePointTypeCardQuota 真值表 + fail-fast（含 resolvePointTypeOverride 联检）
 *   B. FourMemeWssTradingEngine._buyAmountFor：卡牌/旧模式 × 全额/半额/未配置/manual 最高优先
 *   C. FourMemeWssTradingEngine._calculateBuyAmount（虚拟现金门）：半额后金额/不足返 0
 *   D. BacktestEngine._calculateBuyAmount：同口径（含现金门 0）
 *   E. 卡账本张数不被额度缩放（卖腿 cards 比例语义不变）+ metadata 留痕 + 克隆工具 applyPointTypeQuota
 */
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const { FourMemeWssTradingEngine } = require(path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine.js'));
const { BacktestEngine } = require(path.join(ROOT, 'src/trading-engine/implementations/BacktestEngine.js'));

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.error('  ✗ ' + name + ' → ' + e.message); }
}
function throwsWith(fn, needle) {
  try { fn(); } catch (e) {
    assert.ok(String(e.message).includes(needle), `错误信息不含「${needle}」: ${e.message}`);
    return;
  }
  assert.fail('未抛出');
}
const sig = (type, cards = 4) => ({ cards, metadata: type ? { pointType: { type } } : {} });

console.log('A. resolvePointTypeCardQuota / resolvePointTypeOverride 联检');
{
  const { resolvePointTypeCardQuota, resolvePointTypeOverride } = R;
  check('A1 无覆盖段/无 cardQuota → null（存量零变化）', () => {
    assert.strictEqual(resolvePointTypeCardQuota(undefined), null);
    assert.strictEqual(resolvePointTypeCardQuota(null), null);
    assert.strictEqual(resolvePointTypeCardQuota({ active: { normal: true } }), null);
  });
  check('A2 合法覆盖 → 独立拷贝（不改写源对象）', () => {
    const cfg = { active: { normal: true, high_hold_retail: true }, cardQuota: { high_hold_retail: 0.5, mm_early_organic_momentum: 1 } };
    const q = resolvePointTypeCardQuota(cfg);
    assert.deepStrictEqual(q, { high_hold_retail: 0.5, mm_early_organic_momentum: 1 });
    q.high_hold_retail = 1;
    assert.strictEqual(cfg.cardQuota.high_hold_retail, 0.5, '返回副本不得改写实验 config');
    assert.deepStrictEqual(resolvePointTypeOverride(cfg), cfg.active, 'resolvePointTypeOverride 仍只返回 active 表');
  });
  check('A3 脏 cardQuota fail-fast（形状/空/未知类型/越界/非数）', () => {
    throwsWith(() => resolvePointTypeCardQuota([]), '须为对象');
    throwsWith(() => resolvePointTypeCardQuota({ active: { normal: true }, cardQuota: [] }), 'cardQuota 须为对象');
    throwsWith(() => resolvePointTypeCardQuota({ active: { normal: true }, cardQuota: 'half' }), 'cardQuota 须为对象');
    throwsWith(() => resolvePointTypeCardQuota({ active: { normal: true }, cardQuota: {} }), 'cardQuota 为空');
    throwsWith(() => resolvePointTypeCardQuota({ active: { normal: true }, cardQuota: { nope: 0.5 } }), '未知类型 "nope"');
    throwsWith(() => resolvePointTypeCardQuota({ active: { normal: true }, cardQuota: { high_hold_retail: 0 } }), '须为 (0,1] 的数');
    throwsWith(() => resolvePointTypeCardQuota({ active: { normal: true }, cardQuota: { high_hold_retail: -0.5 } }), '须为 (0,1] 的数');
    throwsWith(() => resolvePointTypeCardQuota({ active: { normal: true }, cardQuota: { high_hold_retail: 1.5 } }), '须为 (0,1] 的数');
    throwsWith(() => resolvePointTypeCardQuota({ active: { normal: true }, cardQuota: { high_hold_retail: NaN } }), '须为 (0,1] 的数');
    throwsWith(() => resolvePointTypeCardQuota({ active: { normal: true }, cardQuota: { high_hold_retail: '0.5' } }), '须为 (0,1] 的数');
  });
  check('A4 resolvePointTypeOverride 与 cardQuota 联检：脏配额同样 throw；未知键仍拒绝', () => {
    throwsWith(() => resolvePointTypeOverride({ active: { normal: true }, cardQuota: { high_hold_retail: 0 } }), 'cardQuota');
    throwsWith(() => resolvePointTypeOverride({ active: { normal: true }, foo: 1 }), '未知键 foo');
    const o = resolvePointTypeOverride({ active: { normal: true }, cardQuota: { high_hold_retail: 0.5 } });
    assert.deepStrictEqual(o, { normal: true });
  });
}

console.log('B. FourMemeWssTradingEngine._buyAmountFor 额度缩放');
{
  const eng = Object.create(FourMemeWssTradingEngine.prototype);
  eng._cardsEnabled = true;
  eng._perCardBNB = 0.05;
  eng._tradeAmount = 0.1;
  eng._pointTypeCardQuota = { high_hold_retail: 0.5, mm_early_organic_momentum: 1, mm_early_confirm: 0.25 };
  check('B1 未配置类型 / 无 pointType → 全额（0.05×4=0.2）', () => {
    assert.strictEqual(eng._buyAmountFor(sig('market_maker_regular_pit')), 0.2);
    assert.strictEqual(eng._buyAmountFor({ cards: 4 }), 0.2);
    assert.strictEqual(eng._buyAmountFor(sig(null, 4)), 0.2);
  });
  check('B2 半额 0.5 → 0.1；0.25 → 0.05；1=全额 0.2（恰值）', () => {
    assert.strictEqual(eng._buyAmountFor(sig('high_hold_retail')), 0.1);
    assert.strictEqual(eng._buyAmountFor(sig('mm_early_confirm')), 0.05);
    assert.strictEqual(eng._buyAmountFor(sig('mm_early_organic_momentum')), 0.2);
  });
  check('B3 manualAmountBnb 最高优先（不被任何 pointType 额度缩放/劫持）', () => {
    assert.strictEqual(eng._buyAmountFor({ manualAmountBnb: 0.033, cards: 4, metadata: { pointType: { type: 'high_hold_retail' } } }), 0.033);
    assert.strictEqual(eng._buyAmountFor({ manualAmountBnb: 0, cards: 4, metadata: { pointType: { type: 'high_hold_retail' } } }), 0.1);
  });
  check('B4 旧模式（无卡牌） tradeAmount 同样按额度缩放；未配置保持 0.1', () => {
    const e2 = Object.create(FourMemeWssTradingEngine.prototype);
    e2._cardsEnabled = false;
    e2._perCardBNB = null;
    e2._tradeAmount = 0.1;
    e2._pointTypeCardQuota = { high_hold_retail: 0.5 };
    assert.strictEqual(e2._buyAmountFor(sig('high_hold_retail')), 0.05);
    assert.strictEqual(e2._buyAmountFor(sig('market_maker_regular_pit')), 0.1);
    assert.strictEqual(e2._buyAmountFor({}), 0.1);
  });
  check('B5 无 quota 解析（_pointTypeCardQuota=null）→ 存量逐位不变', () => {
    const e3 = Object.create(FourMemeWssTradingEngine.prototype);
    e3._cardsEnabled = true; e3._perCardBNB = 0.05; e3._tradeAmount = 0.1; e3._pointTypeCardQuota = null;
    assert.strictEqual(e3._buyAmountFor(sig('high_hold_retail')), 0.2);
    assert.strictEqual(e3._pointTypeCardQuotaFor(sig('high_hold_retail')).ratio, 1);
  });
}

console.log('C. FourMemeWssTradingEngine._calculateBuyAmount（虚拟现金门）');
{
  const eng = Object.create(FourMemeWssTradingEngine.prototype);
  eng._cardsEnabled = true; eng._perCardBNB = 0.05; eng._tradeAmount = 0.1;
  eng._pointTypeCardQuota = { high_hold_retail: 0.5 };
  eng._experimentId = 't';
  eng.logger = { warn() {}, info() {}, error() {} };
  Object.defineProperty(eng, 'currentBalance', { value: 100, writable: true, configurable: true });
  check('C1 现金充足：半额=0.1；全额=0.2', () => {
    assert.strictEqual(eng._calculateBuyAmount(sig('high_hold_retail')), 0.1);
    assert.strictEqual(eng._calculateBuyAmount(sig('other')), 0.2);
  });
  check('C2 现金门按缩放后金额判：余额 0.15 → 半额 0.1 过、全额 0.2 返 0（不降张）', () => {
    Object.defineProperty(eng, 'currentBalance', { value: 0.15, writable: true, configurable: true });
    assert.strictEqual(eng._calculateBuyAmount(sig('high_hold_retail')), 0.1);
    assert.strictEqual(eng._calculateBuyAmount(sig('other')), 0);
  });
}

console.log('D. BacktestEngine._calculateBuyAmount 同口径');
{
  const eng = Object.create(BacktestEngine.prototype);
  eng._cardsEnabled = true; eng._perCardBNB = 0.05; eng._tradeAmount = 0.1;
  eng._pointTypeCardQuota = { high_hold_retail: 0.5 };
  Object.defineProperty(eng, 'currentBalance', { value: 100, writable: true, configurable: true });
  check('D1 回测卡牌模式：半额 0.1 / 全额 0.2 / 未配置 0.2', () => {
    assert.strictEqual(eng._calculateBuyAmount(sig('high_hold_retail')), 0.1);
    assert.strictEqual(eng._calculateBuyAmount(sig('other')), 0.2);
    assert.strictEqual(eng._calculateBuyAmount({ cards: 4 }), 0.2);
  });
  check('D2 回测现金门按缩放后金额：余额 0.15 → 半额 0.1 过、全额 0（不降张）', () => {
    Object.defineProperty(eng, 'currentBalance', { value: 0.15, writable: true, configurable: true });
    assert.strictEqual(eng._calculateBuyAmount(sig('high_hold_retail')), 0.1);
    assert.strictEqual(eng._calculateBuyAmount(sig('other')), 0);
  });
  check('D3 回测旧模式 tradeAmount 缩放', () => {
    const e2 = Object.create(BacktestEngine.prototype);
    e2._cardsEnabled = false; e2._perCardBNB = null; e2._tradeAmount = 0.1;
    e2._pointTypeCardQuota = { high_hold_retail: 0.5 };
    Object.defineProperty(e2, 'currentBalance', { value: 100, writable: true, configurable: true });
    assert.strictEqual(e2._calculateBuyAmount(sig('high_hold_retail')), 0.05);
    assert.strictEqual(e2._calculateBuyAmount(sig('other')), 0.1);
  });
}

console.log('E. 卡账本/审计/接线/克隆工具');
{
  const srcFM = fs.readFileSync(path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine.js'), 'utf8');
  const srcBT = fs.readFileSync(path.join(ROOT, 'src/trading-engine/implementations/BacktestEngine.js'), 'utf8');
  const srcAB = fs.readFileSync(path.join(ROOT, 'src/trading-engine/core/AbstractTradingEngine.js'), 'utf8');
  check('E1 卡账本仍按腿 cards 记（额度只缩金额，不改卖腿比例语义）', () => {
    const m = srcFM.match(/if \(this\._cardsEnabled && signal\.manualAmountBnb == null\) \{\s*\n\s*const cardsN = signal\.cards != null \? signal\.cards : 1;/g) || [];
    assert.ok(m.length >= 2, 'FourMeme virtual+live 两处 cardTrade 仍为 signal.cards 原值');
    assert.ok(/const cardsN = signal\.cards != null \? signal\.cards : 1;/.test(srcBT), 'Backtest cardTrade 仍为 signal.cards 原值');
  });
  check('E2 引擎接线：解析 cardQuota + helper + 两引擎金额缩放 + trade metadata 留痕', () => {
    assert.ok(/resolvePointTypeCardQuota\(cfg\.pointTypes\)/.test(srcAB), 'Abstract 解析 cardQuota');
    assert.ok(/cardQuota: this\._pointTypeCardQuota/.test(srcAB), 'strategyResolved.pointTypes.cardQuota 审计');
    assert.ok(/_pointTypeCardQuotaFor\(signal\)/.test(srcAB), 'Abstract helper');
    assert.ok(/pointTypeCardQuota: \{ type: _ptQuota\.type/.test(srcFM), 'FourMeme virtual metadata 留痕');
    assert.ok(/pointTypeCardQuota: \{ type: _livePtQuota\.type/.test(srcFM), 'FourMeme live metadata 留痕');
    assert.ok(/pointTypeCardQuota: \{ type: _ptQuota\.type/.test(srcBT), 'Backtest metadata 留痕');
  });
  check('E3 clone applyPointTypeQuota：合法写入/保留 active、default 剥键、非法 throw；applyPointTypes 保留既有 cardQuota', () => {
    const { applyPointTypes, applyPointTypeQuota } = require(path.join(ROOT, 'scripts/clone-experiment.cjs'));
    const cfg = { pointTypes: { active: { normal: true, high_hold_retail: true } } };
    const ch = [];
    const q = applyPointTypeQuota(cfg, '{"high_hold_retail":0.5}', ch);
    assert.deepStrictEqual(q, { high_hold_retail: 0.5 });
    assert.deepStrictEqual(cfg.pointTypes.cardQuota, { high_hold_retail: 0.5 });
    assert.deepStrictEqual(cfg.pointTypes.active, { normal: true, high_hold_retail: true });
    // 改激活覆盖不得丢 cardQuota
    applyPointTypes(cfg, 'normal,high_hold_retail', ch);
    assert.deepStrictEqual(cfg.pointTypes.cardQuota, { high_hold_retail: 0.5 });
    // default 剥 cardQuota，保留 active
    assert.strictEqual(applyPointTypeQuota(cfg, 'default', ch), null);
    assert.strictEqual('cardQuota' in cfg.pointTypes, false);
    assert.ok(cfg.pointTypes.active);
    // 非法
    throwsWith(() => applyPointTypeQuota({}, '{"high_hold_retail":0.5}', []), '已有 config.pointTypes.active');
    throwsWith(() => applyPointTypeQuota({ pointTypes: { active: { normal: true } } }, 'not-json', []), '须为 JSON 对象');
    throwsWith(() => applyPointTypeQuota({ pointTypes: { active: { normal: true } } }, '{"high_hold_retail":0}', []), '须为 (0,1] 的数');
    throwsWith(() => applyPointTypeQuota({ pointTypes: { active: { normal: true } } }, '{"nope":0.5}', []), '未知类型 "nope"');
    // --point-types default 剥整段（含 cardQuota）
    const cfg2 = { pointTypes: { active: { normal: true }, cardQuota: { high_hold_retail: 0.5 } } };
    applyPointTypes(cfg2, 'default', []);
    assert.strictEqual('pointTypes' in cfg2, false);
  });
  check('E4 克隆脚本 CLI 接线源码锁', () => {
    const src = fs.readFileSync(path.join(ROOT, 'scripts/clone-experiment.cjs'), 'utf8');
    assert.ok(/point-type-quota/.test(src));
    assert.ok(/applyPointTypeQuota\(cfg, pointTypeQuotaArg, changes\)/.test(src));
  });
}

console.log(`\npoint-type-card-quota：${pass} 通过，${fail} 失败`);
if (fail > 0) process.exit(1);
