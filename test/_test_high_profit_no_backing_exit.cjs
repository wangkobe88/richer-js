#!/usr/bin/env node
/**
 * 单测：卖侧新腿 highProfitNoBackingExit（P-20261222-0406-sell-high-profit-no-backing；零 DB 零网络）。
 *
 * 机制：peakProfitPct >= 180 AND tokenAgeSec >= 30 AND famousLifetimeBuyBnb < 0.47
 *   → 持仓期可靠价峰值浮盈曾达 180%（running max）∧ 币龄 >=30s ∧ famous 全史买入背书 <0.47 BNB
 *   → 立即全清（cards:all / bypassDebounce / P2 / 冷却 10s）。
 *   普通卖腿，受卖出门层管辖（无签名豁免）；零新 FA 键。
 *
 *   A 常量/卖腿形状/条件真值表与恰线/缺键 null 语义
 *   B 签名 helper 不被 sell-gate-layer 引用 + 受卖出门层管辖（无签名豁免，famous/smart 照拦）
 *   C FA 三键（key 全集 / validateCondition / peak running max / famous 累计 / 名单缺失失败方向）
 *   D 主包 PACK_DEFINITION：40 腿末位 / 既有末尾位置 id / validatePack / normalizeSellLegDebounce
 *   E priority-2 与 weakZhuangTime60/180/300/Profit50 同优先级前序检测腿共存（被 weak_zhuang 拦
 *     → 3600s 冷却 → 下一 tick 本腿正常被选中，不被长期遮蔽）
 *
 * 用法：node test/_test_high_profit_no_backing_exit.cjs
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
const SGL = require(path.join(ROOT, 'src/trading-engine/core/sell-gate-layer.js'));
const FB = require(path.join(ROOT, 'src/trading-engine/core/FactorBuilder.js'));
const {
  HIGH_PROFIT_NO_BACKING_EXIT: EV,
  HIGH_PROFIT_NO_BACKING_EXIT_CONDITION: COND,
  HIGH_PROFIT_NO_BACKING_EXIT_SELL_LEG: LEG,
  isHighProfitNoBackingExitCondition,
} = require(path.join(ROOT, 'src/market-analysis/high-profit-no-backing-exit.js'));

const T0 = 1700000000000;
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e && e.message || e); }
}
let _seq = 0;
function newFA() {
  const fa = new FA({}, { info() {}, warn() {}, error() {} });
  fa.registerToken('0xtoken', { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null, platform: 'flap' });
  return fa;
}
function mkTick(o = {}) {
  return Object.assign({
    token_address: '0xtoken', trade_type: 'buy', trader_address: null, sender_address: 'w0',
    price_bnb: 1e-8, price_usd: 5e-6, bnb_amount: 0.1, token_amount: 1000,
    block_number: 100, timestamp: T0 + 1000, tx_hash: '0xtx', log_index: _seq++,
    price_outlier: false, platform: 'flap',
  }, o, { log_index: o.log_index ?? _seq++ });
}

console.log('A. 常量 / 卖腿形状 / 条件真值表与恰线 / 缺键 null 语义');
check('A1 常量三线：peak>=180 / age>=30 / famous<0.47', () => {
  assert.strictEqual(EV.MIN_PEAK_PROFIT_PCT, 180);
  assert.strictEqual(EV.MIN_TOKEN_AGE_SEC, 30);
  assert.strictEqual(EV.MAX_FAMOUS_LIFETIME_BUY_BNB, 0.47);
  assert.strictEqual(EV.SIGNATURE_FACTOR, 'famousLifetimeBuyBnb');
});
check('A2 卖腿形状：id/name/action/cards/priority/bypass/cooldown/maxExecutions/条件全文/description 要点', () => {
  assert.strictEqual(LEG.id, 'highProfitNoBackingExit');
  assert.strictEqual(LEG.name, '高点无背书止盈-全清');
  assert.strictEqual(LEG.action, 'sell');
  assert.strictEqual(LEG.cards, 'all');
  assert.strictEqual(LEG.priority, 2);
  assert.strictEqual(LEG.bypassDebounce, true);
  assert.strictEqual(LEG.cooldownSec, 10);
  assert.strictEqual(LEG.maxExecutions, null);
  assert.strictEqual(LEG.condition, 'peakProfitPct >= 180 AND tokenAgeSec >= 30 AND famousLifetimeBuyBnb < 0.47');
  assert.strictEqual(LEG.condition, COND);
  assert.ok(!('sellDebounce' in LEG), '立即卖腿不携带 sellDebounce');
  assert.ok(LEG.description.includes('曾达高点+币龄到即落袋'), 'description 须含「曾达高点+币龄到即落袋」');
  assert.ok(LEG.description.includes('无 famous 背书'), 'description 须含「无 famous 背书」');
  assert.ok(LEG.description.includes('受卖出门层管辖'), 'description 须含「受卖出门层管辖」');
  assert.ok(LEG.description.includes('running max'), 'description 须说明 running max 语义');
  assert.ok(isHighProfitNoBackingExitCondition(LEG.condition));
  assert.ok(!isHighProfitNoBackingExitCondition('profitPercent <= -30'));
  assert.ok(!isHighProfitNoBackingExitCondition(null));
  assert.ok(!isHighProfitNoBackingExitCondition(undefined));
});
check('A3 ConditionEvaluator 恰线：peak 180 触发 / 179.99 不触发；age 30 触发 / 29.99 不触发；fam 0.469 触发 / 0.47 不触发 / 0 触发', () => {
  const ev = new ConditionEvaluator();
  const base = { peakProfitPct: 180, tokenAgeSec: 30, famousLifetimeBuyBnb: 0.47 };
  // peak 恰线
  assert.strictEqual(ev.evaluate(COND, { ...base, famousLifetimeBuyBnb: 0 }), true, 'peak=180 恰线触发');
  assert.strictEqual(ev.evaluate(COND, { ...base, peakProfitPct: 179.99, famousLifetimeBuyBnb: 0 }), false, 'peak=179.99 不触发');
  // age 恰线
  assert.strictEqual(ev.evaluate(COND, { ...base, tokenAgeSec: 30, famousLifetimeBuyBnb: 0 }), true, 'age=30 恰线触发');
  assert.strictEqual(ev.evaluate(COND, { ...base, tokenAgeSec: 29.99, famousLifetimeBuyBnb: 0 }), false, 'age=29.99 不触发');
  // famous 恰线（< 严格小于）
  assert.strictEqual(ev.evaluate(COND, { ...base, famousLifetimeBuyBnb: 0.469 }), true, 'fam=0.469 触发');
  assert.strictEqual(ev.evaluate(COND, { ...base, famousLifetimeBuyBnb: 0.47 }), false, 'fam=0.47 恰线不触发（严格 <）');
  assert.strictEqual(ev.evaluate(COND, { ...base, famousLifetimeBuyBnb: 0 }), true, 'fam=0 触发');
  assert.strictEqual(ev.evaluate(COND, { ...base, famousLifetimeBuyBnb: 0.48 }), false, 'fam=0.48 不触发');
  // 三子句缺一不可
  assert.strictEqual(ev.evaluate(COND, { peakProfitPct: 150, tokenAgeSec: 60, famousLifetimeBuyBnb: 0 }), false, 'peak 不足不触发');
  assert.strictEqual(ev.evaluate(COND, { peakProfitPct: 300, tokenAgeSec: 10, famousLifetimeBuyBnb: 0 }), false, 'age 不足不触发');
  assert.strictEqual(ev.evaluate(COND, { peakProfitPct: 300, tokenAgeSec: 60, famousLifetimeBuyBnb: 1.0 }), false, 'fam 有背书不触发');
  assert.strictEqual(ev.evaluate(COND, { peakProfitPct: 300, tokenAgeSec: 60, famousLifetimeBuyBnb: 0.47 }), false, 'fam=0.47 不触发');
});
check('A4 缺键/null 语义 fail-closed（peak null/undefined → false；age 0/缺失 → false；fam 0 → true 失败方向）', () => {
  const ev = new ConditionEvaluator();
  // peakProfitPct null / undefined（无持仓 / 无可靠价）→ 裸比较恒 false
  assert.strictEqual(ev.evaluate(COND, { peakProfitPct: null, tokenAgeSec: 60, famousLifetimeBuyBnb: 0 }), false, 'peak null → false');
  assert.strictEqual(ev.evaluate(COND, { peakProfitPct: undefined, tokenAgeSec: 60, famousLifetimeBuyBnb: 0 }), false, 'peak undefined → false');
  assert.strictEqual(ev.evaluate(COND, { tokenAgeSec: 60, famousLifetimeBuyBnb: 0 }), false, 'peak 缺失 → false');
  // tokenAgeSec 0 / null / 缺失（createdAtMs 缺失 → FA 输出 0）→ 条件恒 false 不误卖
  assert.strictEqual(ev.evaluate(COND, { peakProfitPct: 200, tokenAgeSec: 0, famousLifetimeBuyBnb: 0 }), false, 'age 0 → false');
  assert.strictEqual(ev.evaluate(COND, { peakProfitPct: 200, tokenAgeSec: null, famousLifetimeBuyBnb: 0 }), false, 'age null → false');
  assert.strictEqual(ev.evaluate(COND, { peakProfitPct: 200, famousLifetimeBuyBnb: 0 }), false, 'age 缺失 → false');
  // famousLifetimeBuyBnb 0 → <0.47 true（★失败方向锁定：0 语义双向——真无 famous 买 OR 名单缺失/加载失败）
  assert.strictEqual(ev.evaluate(COND, { peakProfitPct: 180, tokenAgeSec: 30, famousLifetimeBuyBnb: 0 }), true,
    'fam=0 → true（名单缺失/schema 失败时键恒 0 → <0.47 对所有 peak>=180 且 age>=30 持仓成立=广泛止盈、大赢家保护失效）');
  // famousLifetimeBuyBnb null / undefined → fail-closed（裸比较 false —— 与名单缺失时 FA 输出 0 不同）
  assert.strictEqual(ev.evaluate(COND, { peakProfitPct: 200, tokenAgeSec: 60, famousLifetimeBuyBnb: null }), false, 'fam null → false');
  assert.strictEqual(ev.evaluate(COND, { peakProfitPct: 200, tokenAgeSec: 60, famousLifetimeBuyBnb: undefined }), false, 'fam undefined → false');
});

console.log('B. 签名 helper 不被门层引用 + 受卖出门层管辖（无签名豁免）');
check('B1 sell-gate-layer 源码不含本腿签名/豁免（无签名豁免，签名 helper 不接入门层）', () => {
  const sgl = fs.readFileSync(path.join(ROOT, 'src/trading-engine/core/sell-gate-layer.js'), 'utf8');
  assert.ok(!sgl.includes('highProfitNoBackingExit') && !sgl.includes('isHighProfitNoBackingExitCondition')
    && !sgl.includes('high-profit-no-backing-exit') && !sgl.includes('high_profit_no_backing_exit'),
    'sell-gate-layer 不得引用本腿/签名 helper（无签名豁免）');
});
check('B2 本腿经 SGL 决策：famous/smart 在场仍照常拦（exempt=null），非检测腿 weak_zhuang 不参与', () => {
  const cfg = {
    famousHold: { maxSinceBuySec: 180, sellReleaseBnb: 0.4, releaseNoBuySec: 180, cheapExitBuyBnb: 0 },
    smartHold: { enabled: true, maxSinceBuySec: 180, sellReleaseBnb: 0.4, releaseNoBuySec: 180, unwoundReleasePct: 0 },
    machineHold: { enabled: true, minNetBuyBnb: 0.2, maxChg30Pct: 0 },
    recoveryHold: { enabled: true, minPeakProfitPct: 80, maxLaunchPct: 40, minChg5Pct: 0 },
  };
  const policy = { famousHold: 'active', smartHold: 'active', machineHold: 'active', recoveryHold: 'active' };
  const factors = {
    peakProfitPct: 200, tokenAgeSec: 60, famousLifetimeBuyBnb: 0,
    profitPercent: 150, currentVsLaunchPct: 30, chg5Pct: 5, chg30Pct: 0,
    sinceLastFamousBigBuySec: 10, recentFamousSellBnb: 0, famousCopyWalletCircPct: 1, sinceLastFamousAnyBuySec: 10,
    sinceLastSmartBigBuySec: 10, recentSmartSellBnb: 0, smartCopyWalletCircPct: 1, sinceLastSmartAnyBuySec: 10, smartBigPosRemainPct: null,
    machineNetBuy180: 0, entryWeakZhuangShape: 1, actTotalBnb30s: 0.1, marketCap: 10,
  };
  const dec = SGL.decideSellGateLayer({ cfg, factors, leg: LEG, policy });
  const byId = Object.fromEntries(dec.rows.map((r) => [r.id, r]));
  assert.strictEqual(byId.famous_hold.hit, true, 'famous_hold 照常命中（不做签名豁免）');
  assert.strictEqual(byId.famous_hold.exempt, null);
  assert.strictEqual(byId.famous_hold.blocked, true);
  assert.strictEqual(byId.smart_hold.hit, true, 'smart_hold 照常命中（不做签名豁免）');
  assert.strictEqual(byId.smart_hold.exempt, null);
  assert.strictEqual(byId.smart_hold.blocked, true);
  assert.strictEqual(byId.weak_zhuang.activated, false, '本腿非检测腿 → 通过门不参与');
  assert.ok(byId.weak_zhuang.offBy.includes('not_detection_signal'));
  assert.strictEqual(dec.pass, false);
  assert.strictEqual(dec.rule, 'famous_hold');
  // 无在场证据时放行（famous/smart 无 hit）
  // 清掉在场证据，并置 currentVsLaunchPct=50 避开 recovery_hold（peak>=80 ∧ curVs<=40 ∧ chg5>0）
  const clean = { ...factors, currentVsLaunchPct: 50, sinceLastFamousBigBuySec: null, recentFamousSellBnb: 0, famousCopyWalletCircPct: 0, sinceLastFamousAnyBuySec: null, sinceLastSmartBigBuySec: null, recentSmartSellBnb: 0, smartCopyWalletCircPct: 0, sinceLastSmartAnyBuySec: null };
  const dec2 = SGL.decideSellGateLayer({ cfg, factors: clean, leg: LEG, policy });
  assert.strictEqual(dec2.pass, true, '无在场门命中且非检测腿 → 放行（受门层管辖但不被无端拦）');
});

console.log('C. FA 三键（key 全集 / validateCondition / peak running max / famous 累计 / 名单缺失失败方向）');
check('C1 FA.getFactorKeys / FactorBuilder.getAvailableFactorIds 含三键；ConditionEvaluator.validateCondition valid', () => {
  const fa = new FA({}, { info() {}, warn() {}, error() {} });
  const keys = fa.getFactorKeys();
  for (const k of ['peakProfitPct', 'tokenAgeSec', 'famousLifetimeBuyBnb']) {
    assert.ok(keys.has(k), `FA getFactorKeys 缺 ${k}`);
    assert.ok(FB.getAvailableFactorIds().has(k), `FactorBuilder.getAvailableFactorIds 缺 ${k}`);
  }
  const ev = new ConditionEvaluator();
  const v = ev.validateCondition(ev.parseCondition(COND), keys);
  assert.strictEqual(v.valid, true, JSON.stringify(v.errors));
  // 反证：条件引用未知键会被拦
  const bad = ev.validateCondition(ev.parseCondition(COND.replace('famousLifetimeBuyBnb', 'famousLifetimeBuyBnbX')), keys);
  assert.strictEqual(bad.valid, false);
});
check('C2 FA 真值：peakProfitPct running max 推进/回撤不回退；famousLifetimeBuyBnb 单调累计；条件随三键评估', () => {
  FA.setFamousCopyWalletsForTest(new Set(['0xfam']));
  try {
    const fa = newFA();
    fa.processTick(mkTick({ block_number: 50, timestamp: T0 + 1000, price_bnb: 1e-8, sender_address: 'w0' }), { emitFactors: false });
    fa.setBuyState('0xtoken', { buyPriceBnb: 1e-8, buyPriceUsd: 5e-6, buyTime: T0 + 1000, buySignalAt: T0 + 1000 });
    // 峰值 3e-8 = +200%；峰 tick 的因子表须构建一次（引擎每 tick 都 build → 先推进后读取；不回填则峰不会被记录）
    fa.processTick(mkTick({ block_number: 101, timestamp: T0 + 20000, price_bnb: 3e-8, sender_address: 'wP' }), { emitFactors: false });
    const fPeak = fa.buildFactorMap('0xtoken', T0 + 20000);
    assert.ok(Math.abs(fPeak.peakProfitPct - 200) < 1e-6, `峰 tick peakProfitPct 应=200 实际 ${fPeak.peakProfitPct}`);
    // 回落到 +100%：running max 保持 200%
    fa.processTick(mkTick({ block_number: 102, timestamp: T0 + 21000, price_bnb: 2e-8, sender_address: 'wQ' }), { emitFactors: false });
    // famous 钱包买 0.3 BNB → 累计 0.3 < 0.47
    fa.processTick(mkTick({ block_number: 103, timestamp: T0 + 22000, price_bnb: 2e-8, sender_address: '0xfam', bnb_amount: 0.3 }), { emitFactors: false });
    const f1 = fa.buildFactorMap('0xtoken', T0 + 30000);
    assert.ok(Math.abs(f1.peakProfitPct - 200) < 1e-6, `peakProfitPct 应=200 实际 ${f1.peakProfitPct}`);
    assert.ok(Math.abs(f1.profitPercent - 100) < 1e-6, `当前 profitPercent 应=100 实际 ${f1.profitPercent}`);
    assert.strictEqual(f1.tokenAgeSec, 30, 'age=30（恰线）');
    assert.ok(Math.abs(f1.famousLifetimeBuyBnb - 0.3) < 1e-9, `famous 累计应=0.3 实际 ${f1.famousLifetimeBuyBnb}`);
    const ev = new ConditionEvaluator();
    assert.strictEqual(ev.evaluate(COND, f1), true, 'peak(running max)=200 / age=30 / fam=0.3 → 触发（现价 profit 仅 100 仍触发）');
    // famous 再买 0.2 → 累计 0.5 >= 0.47 → 不触发（有背书）
    fa.processTick(mkTick({ block_number: 104, timestamp: T0 + 41000, price_bnb: 2e-8, sender_address: '0xfam', bnb_amount: 0.2 }), { emitFactors: false });
    const f2 = fa.buildFactorMap('0xtoken', T0 + 42000);
    assert.ok(Math.abs(f2.famousLifetimeBuyBnb - 0.5) < 1e-9, `famous 累计应=0.5 实际 ${f2.famousLifetimeBuyBnb}`);
    assert.strictEqual(ev.evaluate(COND, f2), false, 'fam=0.5 有背书 → 不触发');
    // 非 famous 钱包买入不推进 famous 累计（主名单/普通钱包零影响）
    const faNo = newFA();
    faNo.processTick(mkTick({ block_number: 50, timestamp: T0 + 1000, price_bnb: 1e-8, sender_address: 'w0' }), { emitFactors: false });
    faNo.setBuyState('0xtoken', { buyPriceBnb: 1e-8, buyPriceUsd: 5e-6, buyTime: T0 + 1000, buySignalAt: T0 + 1000 });
    faNo.processTick(mkTick({ block_number: 101, timestamp: T0 + 20000, price_bnb: 3e-8, sender_address: 'wP' }), { emitFactors: false });
    faNo.processTick(mkTick({ block_number: 102, timestamp: T0 + 22000, price_bnb: 3e-8, sender_address: 'notFamous', bnb_amount: 0.8 }), { emitFactors: false });
    const f3 = faNo.buildFactorMap('0xtoken', T0 + 40000);
    assert.strictEqual(f3.famousLifetimeBuyBnb, 0, '非 famous 钱包买入不推进 famousLifetimeBuyBnb');
    assert.strictEqual(ev.evaluate(COND, f3), true, 'fam=0 → 触发');
  } finally {
    FA.setFamousCopyWalletsForTest(null);
  }
});
check('C3 ★失败方向：famous 名单缺失/未加载 → famousLifetimeBuyBnb 恒 0 → <0.47 对所有 peak>=180 ∧ age>=30 持仓成立（大赢家保护失效）', () => {
  // 名单加载失败 → 引擎 fail-open 置空集（_famousCopyWallets = null/空）；采集到 famous 钱包买入也不计
  FA.setFamousCopyWalletsForTest(null);
  try {
    const fa = newFA();
    fa.processTick(mkTick({ block_number: 50, timestamp: T0 + 1000, price_bnb: 1e-8, sender_address: 'w0' }), { emitFactors: false });
    fa.setBuyState('0xtoken', { buyPriceBnb: 1e-8, buyPriceUsd: 5e-6, buyTime: T0 + 1000, buySignalAt: T0 + 1000 });
    fa.processTick(mkTick({ block_number: 101, timestamp: T0 + 20000, price_bnb: 3e-8, sender_address: 'wP' }), { emitFactors: false });
    fa.processTick(mkTick({ block_number: 102, timestamp: T0 + 22000, price_bnb: 3e-8, sender_address: '0xfam', bnb_amount: 2.0 }), { emitFactors: false });
    const f = fa.buildFactorMap('0xtoken', T0 + 40000);
    assert.strictEqual(f.famousLifetimeBuyBnb, 0, '名单未加载：famousLifetimeBuyBnb 恒 0（即使 famous 钱包买了 2 BNB 也不计）');
    const ev = new ConditionEvaluator();
    assert.strictEqual(f.peakProfitPct >= 180, true);
    assert.strictEqual(f.tokenAgeSec >= 30, true);
    assert.strictEqual(ev.evaluate(COND, f), true,
      '名单缺失时条件对所有 peak>=180 且 age>=30 持仓普遍成立 → 广泛止盈卖（大赢家保护失效）=已知失败方向，启动日志须核对名单加载行');
  } finally {
    FA.setFamousCopyWalletsForTest(null);
  }
  // 空 Set（已加载但未启用）同款
  FA.setFamousCopyWalletsForTest(new Set());
  try {
    const fa = newFA();
    fa.processTick(mkTick({ block_number: 50, timestamp: T0 + 1000, price_bnb: 1e-8, sender_address: 'w0' }), { emitFactors: false });
    fa.setBuyState('0xtoken', { buyPriceBnb: 1e-8, buyPriceUsd: 5e-6, buyTime: T0 + 1000, buySignalAt: T0 + 1000 });
    fa.processTick(mkTick({ block_number: 101, timestamp: T0 + 20000, price_bnb: 3e-8, sender_address: 'wP' }), { emitFactors: false });
    fa.processTick(mkTick({ block_number: 102, timestamp: T0 + 22000, price_bnb: 3e-8, sender_address: '0xfam', bnb_amount: 1.0 }), { emitFactors: false });
    const f = fa.buildFactorMap('0xtoken', T0 + 40000);
    assert.strictEqual(f.famousLifetimeBuyBnb, 0, '空名单：famousLifetimeBuyBnb 恒 0');
    assert.strictEqual(new ConditionEvaluator().evaluate(COND, f), true, '空名单失败方向同款');
  } finally {
    FA.setFamousCopyWalletsForTest(null);
  }
});
check('C4 tokenAgeSec 缺失（createdAtMs 无锚=0）→ tokenAgeSec=0 → 条件恒 false fail-closed 不误卖', () => {
  const fa = new FA({}, { info() {}, warn() {}, error() {} });
  fa.registerToken('0xnoage', { createdAtMs: T0, totalSupply: 1e9, symbol: 'N', creatorAddress: null, platform: 'flap' });
  // 模拟 createdAtMs 缺失（无块时间锚，FA tokenAgeSec 读点兜底 0）
  fa._states.get('0xnoage').createdAtMs = 0;
  fa.processTick(mkTick({ token_address: '0xnoage', block_number: 50, timestamp: T0 + 1000, price_bnb: 1e-8 }), { emitFactors: false });
  fa.setBuyState('0xnoage', { buyPriceBnb: 1e-8, buyPriceUsd: 5e-6, buyTime: T0 + 1000, buySignalAt: T0 + 1000 });
  fa.processTick(mkTick({ token_address: '0xnoage', block_number: 101, timestamp: T0 + 20000, price_bnb: 3e-8 }), { emitFactors: false });
  fa.buildFactorMap('0xnoage', T0 + 20000);
  const f = fa.buildFactorMap('0xnoage', T0 + 40000);
  assert.strictEqual(f.tokenAgeSec, 0, 'createdAtMs 无锚 → tokenAgeSec=0');
  assert.ok(Math.abs(f.peakProfitPct - 200) < 1e-6, 'peak 仍可推进（peak=200）');
  assert.strictEqual(new ConditionEvaluator().evaluate(COND, f), false, 'age=0 → 条件恒 false（不误卖）');
});

console.log('D. 主包 PACK_DEFINITION：40 腿末位 / 既有末尾位置 id / validatePack / normalizeSellLegDebounce');
check('D1 主包 40 卖腿；末位=本腿；既有末尾位置 id 零漂移（entrySmall -2 / mmInner -3 / mmStrong -4 / dipBounce -5 / premiseFail -6）', () => {
  const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
  const L = PACK_DEFINITION.sellLegs;
  assert.strictEqual(PACK_DEFINITION.buyLegs.length, 21, '买腿 20（P-20261222-0625 追加 P28 + Round0d P35 + Round0e P36/P37 + Round0f P38/P39 + Round0g P40）');
  assert.strictEqual(L.length, 40, '卖腿 39→40');
  assert.deepStrictEqual(L[L.length - 1], JSON.parse(JSON.stringify(LEG)), '末位=highProfitNoBackingExit 字面量');
  assert.strictEqual(L[L.length - 1].id, 'highProfitNoBackingExit');
  assert.strictEqual(L[L.length - 2].id, 'entrySmallSellBundleExit');
  assert.strictEqual(L[L.length - 3].id, 'mmInnerTradesExit');
  assert.strictEqual(L[L.length - 4].id, 'mmStrongShapeLostExit');
  assert.strictEqual(L[L.length - 5].id, 'dipBounceExit');
  assert.strictEqual(L[L.length - 6].id, 'premiseFailExit');
  // 既有固定索引零漂移
  assert.strictEqual(L[0].id, 'stallStop');
  assert.strictEqual(L[27].id, 'bundlePumpExit');
  assert.strictEqual(L[28].id, 'mmBreakdownExit');
  assert.deepStrictEqual(L.slice(29, 34).map((l) => l.id), ['profitLockExitMega', 'profitLockExitUltra', 'profitLockExitHigh', 'profitLockExitMid', 'profitLockExitLow']);
  assert.strictEqual(L[34].id, 'premiseFailExit');
  // 位置 id：末位 sell_39_2
  assert.strictEqual(`sell_${L.length - 1}_${L[L.length - 1].priority}`, 'sell_39_2');
});
check('D2 validatePack(PACK_DEFINITION).valid===true；normalizeSellLegDebounce(本腿) 返回 bypass', () => {
  const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
  const { validatePack } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
  const { normalizeSellLegDebounce } = require(path.join(ROOT, 'src/strategies/StrategyEngine.js'));
  const r = validatePack(PACK_DEFINITION);
  assert.strictEqual(r.valid, true, (r.errors || []).join('; '));
  const last = PACK_DEFINITION.sellLegs[PACK_DEFINITION.sellLegs.length - 1];
  const sd = normalizeSellLegDebounce(last);
  assert.deepStrictEqual(sd, { bypass: true, params: null, error: null });
});

console.log('E. priority-2 与 weakZhuangTime60/180/300/Profit50 同优先级前序检测腿共存（不被长期遮蔽）');
check('E1 检测腿同 tick 先选（数组序在前）→ weak_zhuang 门拦 → 3600s 冷却 → 下一 tick 本腿正常被选中', () => {
  const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
  const { StrategyEngine } = require(path.join(ROOT, 'src/strategies/StrategyEngine.js'));
  const TokenPool = require(path.join(ROOT, 'src/core/token-pool.js'));
  const legs = PACK_DEFINITION.sellLegs.map((l, i) => ({ ...l, action: 'sell', id: `sell_${i}_${l.priority || 0}`, name: l.name || `卖出策略 P${l.priority}` }));
  const _log = console.log; console.log = () => {};
  let se = null;
  try { se = new StrategyEngine({ strategies: legs }); } finally { console.log = _log; }
  const weak60 = se._strategies.find((s) => s.conditionText === 'realHoldDuration >= 60' && s.id === 'sell_21_2');
  const hp = se._strategies.find((s) => s.conditionText === COND && s.id === 'sell_39_2');
  assert.ok(weak60 && hp, '弱庄 60s 检测腿与本腿均在策略引擎内');
  assert.strictEqual(weak60.priority, hp.priority, '同优先级 P2');
  const order = se._strategies.map((s) => s.id);
  assert.ok(order.indexOf(weak60.id) < order.indexOf(hp.id), '数组序：检测腿在前，本腿在后');
  for (const id of ['weakZhuangTime180', 'weakZhuangTime300', 'weakZhuangProfit50']) {
    assert.ok(PACK_DEFINITION.sellLegs.some((l) => l.id === id), `弱庄检测腿 ${id} 在位`);
  }
  // 真实 TokenPool（touchStrategyCooldown 与引擎 _startSellLegCooldown 同源）
  const pool = new TokenPool({ debug() {}, info() {}, warn() {}, error() {} });
  const TOKEN = '0xd300000000000000000000000000000000007777';
  pool.addToken({ token: TOKEN, chain: 'bsc', symbol: 'WZ', status: 'bought' });
  const tokenData = pool.getToken(TOKEN, 'bsc');
  const t = 1000000000000;
  // 因子：仅 weakZhuangTime60 条件真（realHoldDuration=60<180、profitPercent=10<50）；
  // peakProfitPct=200 / tokenAgeSec=120 / famousLifetimeBuyBnb=0 → 本腿条件真
  const factors = {
    realHoldDuration: 60, profitPercent: 10, peakProfitPct: 200, tokenAgeSec: 120, famousLifetimeBuyBnb: 0,
    entryWeakZhuangShape: 0, actTotalBnb30s: 0.1, marketCap: 10,
  };
  // tick1：检测腿先触发（同 P2 数组序在前）
  const s1 = se.evaluate(factors, TOKEN, t, tokenData, 'sell');
  assert.ok(s1 && s1.id === weak60.id, `首 tick 应选 weakZhuangTime60，实际 ${s1 && s1.id}`);
  // 被 weak_zhuang 通过门拦（非弱庄 / 未检出 → hit=false blocked=true），实判走真 SGL
  const cfg = { famousHold: { maxSinceBuySec: 50, sellReleaseBnb: 10, releaseNoBuySec: 0 }, smartHold: { maxSinceBuySec: 0, sellReleaseBnb: 10, releaseNoBuySec: 0 }, machineHold: { minNetBuyBnb: 10, maxChg30Pct: 0 }, recoveryHold: { minPeakProfitPct: 100, maxLaunchPct: 100, minChg5Pct: -100 } };
  const gdec = SGL.decideSellGateLayer({ cfg, factors, leg: s1, policy: {} });
  const wzRow = gdec.rows.find((r) => r.id === 'weak_zhuang');
  assert.deepStrictEqual([wzRow.hit, wzRow.activated, wzRow.blocked, gdec.pass, gdec.rule], [false, true, true, false, 'weak_zhuang'],
    '检测腿被 weak_zhuang 通过门拦（拦截留痕 → 引擎按腿冷却起算）');
  // 引擎拦截分支：_startSellLegCooldown → touchStrategyCooldown(nowTs)
  pool.touchStrategyCooldown(TOKEN, 'bsc', s1.id, t);
  // 下一 tick（+1s，在 3600s 冷却内）：检测腿被跳过 → 本腿正常被选中
  const s2 = se.evaluate(factors, TOKEN, t + 1000, tokenData, 'sell');
  assert.ok(s2 && s2.id === hp.id, `被拦冷却后下一 tick 应选本腿 ${hp.id}，实际 ${s2 && s2.id}`);
  assert.strictEqual(s2.conditionText, COND);
  // 再多 tick 仍能选中本腿（不被前一天检测腿长期遮蔽）
  const s3 = se.evaluate(factors, TOKEN, t + 2000, tokenData, 'sell');
  assert.ok(s3 && s3.id === hp.id);
  // 3600s 冷却期满后检测腿恢复资格再次先选（捕获只是临时让位，非永久失效）
  const s4 = se.evaluate(factors, TOKEN, t + 3600 * 1000, tokenData, 'sell');
  assert.ok(s4 && s4.id === weak60.id, `冷却期满检测腿恢复先选，实际 ${s4 && s4.id}`);
});
check('E2 本腿自身冷却 10s（被门拦同样 touchStrategyCooldown）：冷却内不重复选中、期满重选；priority 2 字段来自包', () => {
  const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
  const { StrategyEngine } = require(path.join(ROOT, 'src/strategies/StrategyEngine.js'));
  const hpLeg = PACK_DEFINITION.sellLegs.find((l) => l.id === 'highProfitNoBackingExit');
  assert.strictEqual(hpLeg.priority, 2);
  assert.strictEqual(hpLeg.cooldownSec, 10);
  const _log = console.log; console.log = () => {};
  let se = null;
  try { se = new StrategyEngine({ strategies: [{ ...hpLeg, id: 'hp', name: 'hp' }] }); } finally { console.log = _log; }
  const tokenData = { strategyExecutions: {} };
  const factors = { peakProfitPct: 200, tokenAgeSec: 120, famousLifetimeBuyBnb: 0 };
  const t = 2000000000000;
  const a = se.evaluate(factors, '0xt', t, tokenData, 'sell');
  assert.ok(a && a.id === 'hp');
  tokenData.strategyExecutions.hp = { count: 0, lastExecuted: t };
  assert.strictEqual(se.evaluate(factors, '0xt', t + 9999, tokenData, 'sell'), null, '冷却 10s 内不选');
  const b = se.evaluate(factors, '0xt', t + 10000, tokenData, 'sell');
  assert.ok(b && b.id === 'hp', '冷却恰满 10s 重新可选');
});

console.log(`\n_test_high_profit_no_backing_exit: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
