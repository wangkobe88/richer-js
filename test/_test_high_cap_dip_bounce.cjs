#!/usr/bin/env node
'use strict';
// T387 高市值后程票「坑位反弹」（high_cap_dip_bounce）单测——零 DB 零网络
// 覆盖：
//   A. FA 状态机四键（dipActive / dipTriggerDropPct / dipPreHighMcap / dipReboundPct）：
//      15s 滚动高点触发 -12% / 15s 事件存活 / 坑底与反弹 % / 60s 冷却 / dust & outlier 不进 / supply 缺失 null /
//      subset 快速路径与完整路径逐键 Object.is 对拍 / getFactorKeys 探针
//   B. 注册表条目：id / active:false / label / 判据全文 / policy（全豁免+塞单门、零 FP 臂）/ assertPointTypesValid
//      排位：high_hold_retail → high_cap_dip_bounce → normal
//   C. 判据边界真值表 + 分类端到端（缺省不激活落 normal / 激活后归 high_cap_dip_bounce）
//   D. 两层同文锁：注册表判据 ≡ 主包 P32 买腿 condition；主包 P32 形状锁（priority 32 / 末位 / buyPhase first /
//      cards 4 / signalGate maxTriggers 3 / triggerCooldownSec 30）；validatePack 通过
//   E. 专属卖腿 dipBounceExit：条件真值表 + 主包末位追加（index 19 → sell_19_0）+ sell-gate-layer 在场门豁免
//   F. 收益页短名表含本类型
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const PTR = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const { POINT_TYPES, POINT_TYPE_VERSION, classifyPointType, assertPointTypesValid, effectivePointTypeActive, HIGH_CAP_DIP_BOUNCE_CONDITION } = PTR;
const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
const { validatePack } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
const DIP_EXIT = require(path.join(ROOT, 'src/market-analysis/dip-bounce-exit.js'));

const ID = 'high_cap_dip_bounce';
const LABEL = '高市值后程坑位反弹：15 秒内自高点急跌≥12% 后自坑底反弹确认';
const COND = 'tokenAgeSec >= 180 AND dipActive == 1 AND dipTriggerDropPct <= -12 '
  + 'AND dipPreHighMcap >= 20 AND dipPreHighMcap <= 25 AND dipReboundPct >= 2';
const NEW_FA_KEYS = ['dipActive', 'dipTriggerDropPct', 'dipPreHighMcap', 'dipReboundPct'];
const T0 = 1700000000000;

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const mkFA = () => new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, null);
let _seq = 0;
const mkTick = (addr, { type = 'buy', ts, price, bnb = 0.01, w = '0xw1', outlier = false, platform = 'flap', blk } = {}) => ({
  token_address: addr, trade_type: type, trader_address: w, sender_address: w, price_bnb: price,
  bnb_amount: bnb, token_amount: price > 0 ? bnb / price : 0,
  block_number: blk != null ? blk : ++_seq, log_index: 1,
  timestamp: ts, tx_hash: `0x${_seq}`, price_outlier: outlier, platform,
});
const mk = (addr, totalSupply = 1e9) => { const fa = mkFA(); fa.registerToken(addr, { createdAtMs: T0, totalSupply, symbol: 'X', platform: 'flap' }); return fa; };
const feed = (fa, addr, spec) => fa.processTick(mkTick(addr, spec), { emitFactors: false });
const fmap = (fa, addr, now) => fa.buildFactorMap(addr, now);

console.log('A. FA 坑位状态机四键');
check('A1 触发：15s 内自高点跌 -20% → dipActive=1 / drop=-20 / preHighMcap=25 / rebound=0', () => {
  const a = '0xa1', fa = mk(a);
  feed(fa, a, { ts: T0 + 200000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 205000, price: 2.0e-8 });
  const f = fmap(fa, a, T0 + 205000);
  assert.strictEqual(f.dipActive, 1);
  assert.strictEqual(f.dipTriggerDropPct, -20);
  assert.strictEqual(f.dipPreHighMcap, 25);
  assert.strictEqual(f.dipReboundPct, 0);
});
check('A2 坑底更新 + 自坑底反弹 %；触发跌幅/坑前市值保持触发时点值', () => {
  const a = '0xa2', fa = mk(a);
  feed(fa, a, { ts: T0 + 200000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 205000, price: 2.0e-8 });
  feed(fa, a, { ts: T0 + 206000, price: 1.8e-8 }); // 新坑底
  feed(fa, a, { ts: T0 + 207000, price: 1.9e-8 }); // 反弹 5.555…
  const f = fmap(fa, a, T0 + 207000);
  assert.strictEqual(f.dipActive, 1);
  assert.strictEqual(f.dipTriggerDropPct, -20);
  assert.strictEqual(f.dipPreHighMcap, 25);
  assert.strictEqual(f.dipReboundPct, 5.56);
});
check('A3 15s 事件存活超时：ts-trigTs>15000 后 dipActive=0 / dipPreHighMcap=null', () => {
  const a = '0xa3', fa = mk(a);
  feed(fa, a, { ts: T0 + 200000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 205000, price: 2.0e-8 });
  feed(fa, a, { ts: T0 + 220000, price: 2.0e-8 }); // 恰 15s 仍存活
  assert.strictEqual(fmap(fa, a, T0 + 220000).dipActive, 1);
  feed(fa, a, { ts: T0 + 221000, price: 2.0e-8 }); // >15s
  const f = fmap(fa, a, T0 + 221000);
  assert.strictEqual(f.dipActive, 0);
  assert.strictEqual(f.dipPreHighMcap, null);
  assert.strictEqual(f.dipReboundPct, 0);
});
check('A4 60s 冷却：事件结束但距上次触发 <=60s 不重新触发；>60s 后可再触发', () => {
  const a = '0xa4', fa = mk(a);
  feed(fa, a, { ts: T0 + 200000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 205000, price: 2.0e-8 }); // 触发
  feed(fa, a, { ts: T0 + 225000, price: 1.9e-8 }); // 事件过期
  assert.strictEqual(fmap(fa, a, T0 + 225000).dipActive, 0);
  feed(fa, a, { ts: T0 + 229000, price: 2.2e-8 }); // 新近高点
  feed(fa, a, { ts: T0 + 230000, price: 1.85e-8 }); // -15.9% 但距 205000 仅 25s → 冷却中
  assert.strictEqual(fmap(fa, a, T0 + 230000).dipActive, 0);
  feed(fa, a, { ts: T0 + 266000, price: 2.2e-8 }); // 距上次触发 61s
  feed(fa, a, { ts: T0 + 267000, price: 1.85e-8 }); // -15.9% → 冷却已过
  const f = fmap(fa, a, T0 + 267000);
  assert.strictEqual(f.dipActive, 1);
  assert.strictEqual(f.dipTriggerDropPct, -15.91);
  assert.strictEqual(f.dipPreHighMcap, 22);
});
check('A5 15s 滚动高点滑出：旧高点不再参与跌幅计算', () => {
  const a = '0xa5', fa = mk(a);
  feed(fa, a, { ts: T0 + 200000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 216000, price: 2.0e-8 }); // 距高点 16s > 15s → 窗口内仅本价 → 不触发
  const f = fmap(fa, a, T0 + 216000);
  assert.strictEqual(f.dipActive, 0);
  assert.strictEqual(f.dipTriggerDropPct, 0);
});
check('A6 dust（bnb<minPriceUpdateBnb=0.002）/ 离群毒价 不进可靠价流：不触发坑位', () => {
  const a = '0xa6', fa = mk(a);
  // 先凑满 _acceptPrice 判离群所需的 >=3 笔已接受价（旧价，不污染 15s 滚动高点窗）
  feed(fa, a, { ts: T0 + 180000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 181000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 182000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 200000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 202000, price: 2.0e-8, bnb: 0.001 }); // 尘价（<0.002）→ 不进可靠价流
  assert.strictEqual(fmap(fa, a, T0 + 202000).dipActive, 0);
  feed(fa, a, { ts: T0 + 203000, price: 1e-14 }); // 毒价（偏离中位 >1000x → _acceptPrice 拒）
  assert.strictEqual(fmap(fa, a, T0 + 203000).dipActive, 0);
  feed(fa, a, { ts: T0 + 204000, price: 2.0e-8 }); // 正常可靠价触发
  assert.strictEqual(fmap(fa, a, T0 + 204000).dipActive, 1);
});
check('A7 totalSupply=0：事件仍存活但 dipPreHighMcap=null（缺证据 fail-closed）', () => {
  const a = '0xa7', fa = mk(a, 0);
  feed(fa, a, { ts: T0 + 200000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 205000, price: 2.0e-8 });
  const f = fmap(fa, a, T0 + 205000);
  assert.strictEqual(f.dipActive, 1);
  assert.strictEqual(f.dipPreHighMcap, null);
  assert.strictEqual(new ConditionEvaluator().evaluate(new ConditionEvaluator().parseCondition(COND), f), false);
});
check('A8 subset 快速路径与完整路径逐键 Object.is 对拍（四键）+ getFactorKeys 探针含四键', () => {
  const a = '0xa8', fa = mk(a);
  feed(fa, a, { ts: T0 + 200000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 205000, price: 2.0e-8 });
  feed(fa, a, { ts: T0 + 206000, price: 1.8e-8 });
  feed(fa, a, { ts: T0 + 207000, price: 1.9e-8 });
  const now = T0 + 207000;
  const full = fa.buildFactorMap(a, now);
  const sub = fa.buildTriggerFactorMap(a, now, new Set([...NEW_FA_KEYS, 'tokenAgeSec']));
  for (const k of NEW_FA_KEYS) assert.ok(Object.is(full[k], sub[k]), `${k} ${full[k]} vs ${sub[k]}`);
  const keys = new Set(fa.getFactorKeys());
  for (const k of NEW_FA_KEYS) assert.ok(keys.has(k), `getFactorKeys 缺 ${k}`);
});

console.log('B. 注册表条目与排位');
check('B1 条目：active:false / label / 判据全文 / policy 全豁免+塞单门（零显式 FP 臂）/ assertPointTypesValid', () => {
  const e = POINT_TYPES.find((t) => t.id === ID);
  assert.ok(e, '注册表缺少 high_cap_dip_bounce');
  assert.strictEqual(e.active, false);
  assert.strictEqual(e.label, LABEL);
  assert.strictEqual(e.condition, COND);
  assert.strictEqual(HIGH_CAP_DIP_BOUNCE_CONDITION, COND);
  assert.deepStrictEqual(e.policy, { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' });
  assertPointTypesValid([...mkFA().getFactorKeys()]);
});
check('B2 版本 PT234 + 排位 high_hold_retail → high_cap_dip_bounce → normal（总数 15）', () => {
  assert.strictEqual(POINT_TYPE_VERSION, 'PT234');
  const ids = POINT_TYPES.map((t) => t.id);
  const i = ids.indexOf(ID);
  assert.strictEqual(ids[i - 1], 'high_hold_retail');
  assert.strictEqual(ids[i + 1], 'normal');
  assert.strictEqual(ids[ids.length - 1], 'normal');
  assert.strictEqual(POINT_TYPES.length, 15);
});
check('B3 缺省有效激活表：新类型 false（不改变现行缺省阶梯）', () => {
  const eff = effectivePointTypeActive(null);
  assert.strictEqual(eff[ID], false);
});

console.log('C. 判据边界与分类');
const ev = new ConditionEvaluator();
const ast = ev.parseCondition(COND);
const GOOD = { tokenAgeSec: 180, dipActive: 1, dipTriggerDropPct: -12, dipPreHighMcap: 20, dipReboundPct: 2 };
check('C1 边界：恰线通过；各键越线各拒', () => {
  assert.strictEqual(ev.evaluate(ast, GOOD), true);
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, tokenAgeSec: 179.99 }), false);
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, dipActive: 0 }), false);
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, dipTriggerDropPct: -11.99 }), false);
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, dipPreHighMcap: 19.99 }), false);
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, dipPreHighMcap: 25.01 }), false);
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, dipPreHighMcap: 25 }), true);
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, dipReboundPct: 1.99 }), false);
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, dipPreHighMcap: null }), false);
});
check('C2 分类端到端：缺省未激活落 normal；实验级激活且真 FA 因子满足 → high_cap_dip_bounce', () => {
  const a = '0xa9', fa = mk(a);
  feed(fa, a, { ts: T0 + 200000, price: 2.5e-8 });
  feed(fa, a, { ts: T0 + 205000, price: 2.0e-8 });
  feed(fa, a, { ts: T0 + 206000, price: 1.8e-8 });
  feed(fa, a, { ts: T0 + 207000, price: 1.9e-8 });
  const f = fmap(fa, a, T0 + 207000);
  const def = classifyPointType(f, null);
  assert.notStrictEqual(def.type, ID);
  const act = effectivePointTypeActive({ [ID]: true });
  const r = classifyPointType(f, act);
  assert.strictEqual(r.type, ID);
  assert.strictEqual(r.policy.factorCheckArms, 'skip');
  assert.strictEqual(r.snapshot.dipPreHighMcap, 25);
  assert.strictEqual(r.snapshot.dipReboundPct, 5.56);
  assert.strictEqual(classifyPointType({ ...f, dipTriggerDropPct: -10 }, act).type !== ID, true);
});

console.log('D. 两层同文与主包 P32 形状锁');
const P32 = PACK_DEFINITION.buyLegs.find((l) => l.pointType === ID);
check('D1 主包 P32 存在：priority 32 / 末位 / buyPhase first / cards 4 / signalGate {3,30,0,good+neutral} / 判据 ≡ 注册表', () => {
  assert.ok(P32, '主包缺 P32');
  assert.strictEqual(P32.action, 'buy');
  assert.strictEqual(P32.priority, 32);
  assert.strictEqual(P32.condition, COND);
  assert.strictEqual(P32.buyPhase, 'first');
  assert.strictEqual(P32.cards, 4);
  assert.deepStrictEqual(P32.signalGate, { maxTriggers: 3, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 30 });
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 1], P32);
  assert.strictEqual(PACK_DEFINITION.buyLegs.filter((l) => l.priority === 32).length, 1);
});
check('D2 validatePack(PACK_DEFINITION) 通过', () => {
  const r = validatePack(PACK_DEFINITION);
  assert.strictEqual(r.valid, true, (r.errors || []).join(';'));
});

console.log('E. 专属卖腿 dipBounceExit');
const sellEv = new ConditionEvaluator();
const sellAst = sellEv.parseCondition(DIP_EXIT.DIP_BOUNCE_EXIT_CONDITION);
const HOLD = { boughtByPointType: ID, drawdownFromHighestSinceLastBuy: 0, realHoldDuration: 0 };
check('E1 条件：本类型 ∧（自最高点回撤 <= -10% ∨ 持有 >= 1800s）；其它类型不触发', () => {
  assert.strictEqual(DIP_EXIT.DIP_BOUNCE_EXIT_CONDITION,
    "boughtByPointType == 'high_cap_dip_bounce' AND (drawdownFromHighestSinceLastBuy <= -10 OR realHoldDuration >= 1800)");
  assert.strictEqual(sellEv.evaluate(sellAst, { ...HOLD, drawdownFromHighestSinceLastBuy: -10 }), true);
  assert.strictEqual(sellEv.evaluate(sellAst, { ...HOLD, drawdownFromHighestSinceLastBuy: -9.99 }), false);
  assert.strictEqual(sellEv.evaluate(sellAst, { ...HOLD, realHoldDuration: 1800 }), true);
  assert.strictEqual(sellEv.evaluate(sellAst, { ...HOLD, realHoldDuration: 1799.9 }), false);
  assert.strictEqual(sellEv.evaluate(sellAst, { boughtByPointType: 'high_hold_retail', drawdownFromHighestSinceLastBuy: -30, realHoldDuration: 5000 }), false);
  assert.strictEqual(sellEv.evaluate(sellAst, { ...HOLD, drawdownFromHighestSinceLastBuy: null }), false);
});
check('E2 主包卖腿末位追加：index 19 → sell_19_0；既有 19 腿位置不动', () => {
  const sl = PACK_DEFINITION.sellLegs;
  assert.strictEqual(sl.length, 20);
  assert.strictEqual(sl[19].id, 'dipBounceExit');
  assert.strictEqual(sl[19].condition, DIP_EXIT.DIP_BOUNCE_EXIT_CONDITION);
  assert.strictEqual(sl[19].priority, 0);
  assert.strictEqual(sl[19].cards, 'all');
  assert.strictEqual(sl[19].bypassDebounce, true);
  assert.strictEqual(sl[0].id, 'stallStop');
  assert.strictEqual(sl[17].id, 'profitLockExit');
  assert.strictEqual(sl[18].id, 'premiseFailExit');
});
check('E3 sell-gate-layer 在场门豁免：dipBounceExit 腿 famous/smart/machine/recovery 证据在场不拦，其它腿照拦', () => {
  const { normalizeFactorSellFilterConfig } = require(path.join(ROOT, 'src/trading-engine/core/factor-sell-filter.js'));
  const { decideSellGateLayer } = require(path.join(ROOT, 'src/trading-engine/core/sell-gate-layer.js'));
  const cfg = normalizeFactorSellFilterConfig({ enabled: true, machineHold: { enabled: true } }).normalized;
  const factors = {
    boughtByPointType: ID,
    // famous 在场：180s 内有 famous 大买、近 60s 无卖 → famousEvidence true
    sinceLastFamousBigBuySec: 10, recentFamousSellBnb: 0,
    // smart 在场：180s 内有大买、近 60s 无卖
    sinceLastSmartBigBuySec: 10, recentSmartSellBnb: 0,
    // machine：180s 净买 >= 0.2 ∧ chg30 <= 0
    machineNetBuy180: 0.5, chg30Pct: -5,
    // recovery：peakProfit >= 80 ∧ curVs <= 40 ∧ chg5 > 0
    peakProfitPct: 90, currentVsLaunchPct: 30, chg5Pct: 1,
    // 卖出点位类型策略（high_cap）：在场门全激活、强下跌线 30s·20%
    profitPercent: -5, tokenAgeSec: 300,
  };
  const policy = { strongDowntrend: { minLegSec: 30, minDepthPct: 20 } };
  const leg = { id: 'dipBounceExit', condition: DIP_EXIT.DIP_BOUNCE_EXIT_CONDITION };
  const res = decideSellGateLayer({ cfg, factors, leg, policy });
  const by = Object.fromEntries(res.rows.map((r) => [r.id, r]));
  assert.strictEqual(res.pass, true, JSON.stringify(res.primary));
  for (const g of ['famous_hold', 'smart_hold', 'machine_hold', 'recovery_hold']) {
    assert.strictEqual(by[g].hit, false, `${g} 应被豁免`);
    assert.strictEqual(by[g].exempt, 'dip_bounce_exit', `${g} exempt 码`);
  }
  // 对照：同一份因子用其它腿（不含签名）→ 在场门照拦
  const other = { id: 'generic', condition: 'profitPercent <= -10' };
  const res2 = decideSellGateLayer({ cfg, factors, leg: other, policy });
  const by2 = Object.fromEntries(res2.rows.map((r) => [r.id, r]));
  assert.strictEqual(by2.famous_hold.hit, true);
  assert.strictEqual(by2.smart_hold.hit, true);
  assert.strictEqual(by2.machine_hold.hit, true);
  assert.strictEqual(res2.pass, false);
});

console.log('F. 收益页短名表');
check('F1 POINT_TYPE_SHORT 含 high_cap_dip_bounce（≤4 全角宽）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_token_returns.js'), 'utf8');
  const m = src.match(/high_cap_dip_bounce\s*:\s*'([^']+)'/);
  assert.ok(m, '短名表缺 high_cap_dip_bounce');
  assert.ok(m[1].length <= 4, '短名需 ≤4 汉字');
});

console.log(`\n结果: pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
