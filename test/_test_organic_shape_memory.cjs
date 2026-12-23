#!/usr/bin/env node
'use strict';
/**
 * P-20261223-0927-mm-early-organic-absorption 新 FA 键 secSinceOrganicShape 单测（零 DB 零网络）
 *
 * 规格（proposal.newFactorSpec）覆盖：
 *   A. 空 state 两字段 null → buildFactorMap 输出 secSinceOrganicShape=null → 条件 false
 *   B. 14 子句全真帧 at T0 → 输出 0.0 且 latch=T0（真实 tick 序列 + 直接状态机）
 *   C. 30 边界：T0+29.99 → 29.99 <= 30 真；T0+30.01 → 30.01 <= 30 假
 *   D. 再次 true at T2 → 键归 0.0（最近一次重置）
 *   E. 单调守卫：now<lastEval 不推进不清零不倒退；同 now 重评允许；非有限 now → null
 *   F. 两阶段同 ts：价格段 false/钱包段 true → latch=ts；true/false → latch 保留=ts
 *   G. 谓词 vs ConditionEvaluator 随机/边界对拍（含 null/缺键/非有限）+ 14 子句逐条边界
 *   H. 子集路径（neededKeys=新键+5 条件键）强制物化 12 有机依赖键，与完整 buildFactorMap 逐键 Object.is
 *   I. cheap 预筛路径（TRIGGER_CHEAP_KEYS∩候选键）与全触发子集路径推进同一 latch；ctl 形状零污染
 *   J. defer 两阶段 processTick(deferWallet:true)+applyWalletTick 对拍直推；live 混时钟域 tick-ts/墙钟交错
 *   K. 源码锁：新方法不含墙上时钟调用；_buildFactorMap 字面量无对象展开
 *   L. 白名单：_SUBSET_FAST_KEY_LIST / _TRIGGER_CHEAP_KEY_LIST / getFactorKeys 收键
 *   M. 条件两层同文：注册表常量 === 注册表 condition === 主包 P41 新腿 condition；7 纯 AND/0 OR（S1 L=20）
 *   N. MM：新类型在 MARKET_MAKER_BUY_TYPES（13）；marketMakerBuyTypeCondition/not 含新类型；MM 卖腿/P22/P23 同步
 *   O. preFilter：主包买腿 age 区间并集（新腿 tokenAgeSec>=3 下界 3s 无上界）
 *
 * 用法：node test/_test_organic_shape_memory.cjs
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const SPTR = require(path.join(ROOT, 'src/market-analysis/sell-point-type-router.js'));
const MM = require(path.join(ROOT, 'src/market-analysis/market-maker-types.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
const DEPLOY = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));

const KEY = 'secSinceOrganicShape';
const COND = 'tokenAgeSec >= 3 AND secSinceOrganicShape >= 20 AND secSinceOrganicShape <= 30 AND sellStreakBlocks >= 1 AND curBlockTotalBnb >= 0.3 AND curBlockSellSharePct <= 70 AND curBlockSellBundleDump == 0';
const T0 = 1700000000000;
const TOKEN = '0x' + 'cc'.repeat(20);
const ROUTER = '0x9689992f5b5c09447f15906d8d11214944488341';
const TICKS_AT_MS = 4600;
const ce = new ConditionEvaluator();
const organicCond = R.MM_EARLY_ORGANIC_MOMENTUM_CONDITION;

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const mkFA = () => new FA({ fourmemeWs: { maxTrackedTokens: 100 } }, { info() {}, warn() {}, error() {} });
const emptyState = () => ({ _organicShapeLastMs: null, _organicShapeLastEvalMs: null });

// 14 子句恰在线上的全真因子帧（边界值；tokenAgeSec=3 等）
const GOOD = {
  tokenAgeSec: 3,
  actTotalBnb: 2.1,
  tradesPerSecSinceLaunch: 1.5,
  blockGapLe1Pct16: 80,
  bundle2WalletBnbSharePct: 60,
  firstBlockBuySupplyPct: 24.99,
  launchBundleClusterSharePct: 40,
  currentVsLaunchPct: 80,
  tradedBlkCount: 5,
  minMaxBlockSpan: 5,
  gmgnRouterBuySharePct: 60,
  riseSpeed: 450,
};
const BAD = { ...GOOD, riseSpeed: 449.99 };

// 真实 tick 序列：8 块（每块 3 买 1 卖；价格每步 ×1.07；trader=非 GMGN 聚合路由；2e9 supply）
function makeOrganicTicks() {
  let seq = 0;
  const out = [];
  const mk = (o) => {
    seq++;
    return {
      token_address: TOKEN,
      trade_type: o.buy ? 'buy' : 'sell',
      trader_address: ROUTER,
      sender_address: o.wallet,
      price_bnb: o.price,
      price_usd: o.price * 600,
      bnb_amount: o.bnb,
      token_amount: o.bnb / o.price,
      block_number: o.blk,
      log_index: seq,
      timestamp: o.ts,
      tx_hash: '0x' + seq.toString(16).padStart(8, '0'),
      platform: 'flap',
    };
  };
  let blk = 100, price = 4e-9;
  for (let b = 0; b < 8; b++) {
    const t = T0 + 600 + b * 450;
    const p1 = price * 1.07;
    const p2 = p1 * 1.07;
    out.push(mk({ buy: true, wallet: '0xw' + b + 'a', price: p1, bnb: 0.35, blk, ts: t + 50 }));
    out.push(mk({ buy: true, wallet: '0xw' + b + 'b', price: p1, bnb: 0.35, blk, ts: t + 150 }));
    out.push(mk({ buy: true, wallet: '0xw' + b + 'c', price: p2, bnb: 0.35, blk, ts: t + 250 }));
    out.push(mk({ buy: false, wallet: '0xw' + b + 'a', price: p2, bnb: 0.05, blk, ts: t + 350 }));
    price = p2;
    blk++;
  }
  return out;
}
function feedDirect(fa, ticks) {
  fa.registerToken(TOKEN, { createdAtMs: T0, totalSupply: 2e9, symbol: 'ORG', platform: 'flap' });
  for (const tk of ticks) fa.processTick(tk, { emitFactors: false });
}
function feedDefer(fa, ticks, reverseWallet) {
  fa.registerToken(TOKEN, { createdAtMs: T0, totalSupply: 2e9, symbol: 'ORG', platform: 'flap' });
  for (const tk of ticks) fa.processTick(tk, { emitFactors: false, deferWallet: true });
  const order = reverseWallet ? [...ticks].reverse() : ticks;
  for (const tk of order) fa.applyWalletTick(tk);
}
const NOW = T0 + TICKS_AT_MS;
const CAND_KEYS = [KEY, 'tokenAgeSec', 'sellStreakBlocks', 'curBlockTotalBnb', 'curBlockSellSharePct', 'curBlockSellBundleDump'];
const DEP_KEYS = FA.ORGANIC_SHAPE_DEPENDENCY_KEYS;

console.log('A. 空 state / 空因子');
check('A1 _createEmptyState 两字段 null；clearBuyState 不重置这两个字段', () => {
  const fa = mkFA();
  const st = fa._createEmptyState(TOKEN, T0);
  assert.strictEqual(st._organicShapeLastMs, null);
  assert.strictEqual(st._organicShapeLastEvalMs, null);
  const src = fs.readFileSync(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'), 'utf8');
  const m = src.match(/clearBuyState\(tokenAddress, positionKey = 'default'\) \{[\s\S]*?\n    \}/);
  assert.ok(m, '找不到 clearBuyState');
  assert.ok(!/_organicShape/.test(m[0]), 'clearBuyState 不得重置有机形状记忆');
});
check('A2 新 state 完整 buildFactorMap → secSinceOrganicShape=null 且条件 false（fail-closed）', () => {
  const fa = mkFA();
  fa.registerToken(TOKEN, { createdAtMs: T0, totalSupply: 2e9, symbol: 'ORG', platform: 'flap' });
  const f = fa.buildFactorMap(TOKEN, T0 + 3000);
  assert.strictEqual(f[KEY], null);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(f, KEY), true);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, [KEY]: f[KEY] }), false);
  const st = fa._states.get(TOKEN);
  assert.strictEqual(st._organicShapeLastMs, null);
  assert.strictEqual(st._organicShapeLastEvalMs, T0 + 3000);
});

console.log('B. 14 子句全真帧 → 0.0 且 latch=T0');
check('B1 真实 tick 序列 buildFactorMap：输出 0.0、latch=now、同帧条件真', () => {
  const fa = mkFA();
  const ticks = makeOrganicTicks();
  feedDirect(fa, ticks);
  const f = fa.buildFactorMap(TOKEN, NOW);
  for (const k of DEP_KEYS) assert.ok(Object.prototype.hasOwnProperty.call(f, k), `缺依赖键 ${k}`);
  assert.strictEqual(FA.isOrganicShapeMatched(f), true, '序列应命中 organic 14 子句');
  assert.strictEqual(f[KEY], 0);
  assert.strictEqual(Object.is(f[KEY], 0), true);
  const st = fa._states.get(TOKEN);
  assert.strictEqual(st._organicShapeLastMs, NOW);
  assert.strictEqual(st._organicShapeLastEvalMs, NOW);
  // S1 L=20：当前帧 organic 满足（键=0）被下界排除 → 条件 false；把键置于 [20,30] 窗内 → 条件 true
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, [KEY]: f[KEY], sellStreakBlocks: 1, curBlockTotalBnb: 0.3, curBlockSellSharePct: 70, curBlockSellBundleDump: 0 }), false);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, [KEY]: 20, sellStreakBlocks: 1, curBlockTotalBnb: 0.3, curBlockSellSharePct: 70, curBlockSellBundleDump: 0 }), true);
});
check('B2 状态机直调：GOOD at T0 → 0.0 / latch=T0', () => {
  const fa = mkFA();
  const st = emptyState();
  const v = fa._noteOrganicShapeState(st, T0, GOOD);
  assert.strictEqual(v, 0);
  assert.strictEqual(st._organicShapeLastMs, T0);
  assert.strictEqual(st._organicShapeLastEvalMs, T0);
});

console.log('C/D/E. 30s 边界 / 再次命中重置 / 单调守卫');
check('C1 30 边界：T0+29.99s → 29.99（<=30 真）；T0+30.01s → 30.01（<=30 假）', () => {
  const fa = mkFA();
  const st = emptyState();
  fa._noteOrganicShapeState(st, T0, GOOD);
  const v2999 = fa._noteOrganicShapeState(st, T0 + 29990, BAD);
  assert.strictEqual(v2999, 29.99);
  assert.strictEqual(ce.evaluate(`${KEY} <= 30`, { [KEY]: v2999 }), true);
  const v3001 = fa._noteOrganicShapeState(st, T0 + 30010, BAD);
  assert.strictEqual(v3001, 30.01);
  assert.strictEqual(ce.evaluate(`${KEY} <= 30`, { [KEY]: v3001 }), false);
});
check('C2 记录保留语义：未再命中时秒数持续增长、永不清零（null 只在从未命中）', () => {
  const fa = mkFA();
  const st = emptyState();
  fa._noteOrganicShapeState(st, T0, BAD);
  assert.strictEqual(st._organicShapeLastMs, null);
  assert.strictEqual(fa._noteOrganicShapeState(st, T0 + 5000, BAD), null);
  fa._noteOrganicShapeState(st, T0 + 6000, GOOD);
  assert.strictEqual(fa._noteOrganicShapeState(st, T0 + 36000, BAD), 30);
  assert.strictEqual(fa._noteOrganicShapeState(st, T0 + 36600, BAD), 30.6);
});
check('D1 再次 true at T2 → 键归 0.0（最近一次重置）', () => {
  const fa = mkFA();
  const st = emptyState();
  fa._noteOrganicShapeState(st, T0, GOOD);
  assert.strictEqual(fa._noteOrganicShapeState(st, T0 + 10000, BAD), 10);
  const T2 = T0 + 20000;
  const v = fa._noteOrganicShapeState(st, T2, GOOD);
  assert.strictEqual(v, 0);
  assert.strictEqual(st._organicShapeLastMs, T2);
  assert.strictEqual(fa._noteOrganicShapeState(st, T2 + 5000, BAD), 5);
});
check('E1 单调守卫：now<lastEval 不推进不清零不倒退；同 now 重评允许；非有限 now → null', () => {
  const fa = mkFA();
  const st = emptyState();
  assert.strictEqual(fa._noteOrganicShapeState(st, T0, GOOD), 0);
  // 早于 lastEval 的 as-of 调用：skip（lastMs 不倒退、不覆写）
  assert.strictEqual(fa._noteOrganicShapeState(st, T0 - 1000, GOOD), null);
  assert.strictEqual(st._organicShapeLastMs, T0);
  assert.strictEqual(st._organicShapeLastEvalMs, T0);
  // 推进到 T0+5000（未命中）：lastEval 推前，lastMs 保留
  assert.strictEqual(fa._noteOrganicShapeState(st, T0 + 5000, BAD), 5);
  assert.strictEqual(st._organicShapeLastMs, T0);
  assert.strictEqual(st._organicShapeLastEvalMs, T0 + 5000);
  // 早于 lastEval 的命中帧：skip——不把 lastMs 覆写为 T0+4000
  assert.strictEqual(fa._noteOrganicShapeState(st, T0 + 4000, GOOD), 4);
  assert.strictEqual(st._organicShapeLastMs, T0);
  assert.strictEqual(st._organicShapeLastEvalMs, T0 + 5000);
  // 同 now 重评允许（now === lastEval）：命中则 lastMs=now
  assert.strictEqual(fa._noteOrganicShapeState(st, T0 + 5000, GOOD), 0);
  assert.strictEqual(st._organicShapeLastMs, T0 + 5000);
  assert.strictEqual(st._organicShapeLastEvalMs, T0 + 5000);
  // 非有限 now：不改状态、返回 null
  for (const badNow of [NaN, Infinity, -Infinity, undefined, null, '123']) {
    const snapMs = st._organicShapeLastMs, snapEval = st._organicShapeLastEvalMs;
    assert.strictEqual(fa._noteOrganicShapeState(st, badNow, GOOD), null, `now=${String(badNow)}`);
    assert.strictEqual(st._organicShapeLastMs, snapMs);
    assert.strictEqual(st._organicShapeLastEvalMs, snapEval);
  }
});

console.log('F. 两阶段同 ts 重评');
check('F1 价格段 false / 钱包段 true（同 ts）→ latch=ts；true / false → latch 保留=ts；两者 true 幂等', () => {
  const fa = mkFA();
  const T = T0 + 1234;
  const st1 = emptyState();
  assert.strictEqual(fa._noteOrganicShapeState(st1, T, BAD), null);
  assert.strictEqual(st1._organicShapeLastMs, null);
  assert.strictEqual(st1._organicShapeLastEvalMs, T);
  assert.strictEqual(fa._noteOrganicShapeState(st1, T, GOOD), 0);
  assert.strictEqual(st1._organicShapeLastMs, T);

  const st2 = emptyState();
  assert.strictEqual(fa._noteOrganicShapeState(st2, T, GOOD), 0);
  assert.strictEqual(fa._noteOrganicShapeState(st2, T, BAD), 0);
  assert.strictEqual(st2._organicShapeLastMs, T, '同刻第二次 false 不得清 latch');
  assert.strictEqual(st2._organicShapeLastEvalMs, T);
});

console.log('G. 谓词 vs ConditionEvaluator 对拍 / 14 子句边界');
check('G1 GOOD 真；逐子句边界真/假与 ConditionEvaluator 一致', () => {
  assert.strictEqual(FA.isOrganicShapeMatched(GOOD), true);
  assert.strictEqual(ce.evaluate(organicCond, GOOD), true);
  const cases = [
    ['tokenAgeSec', [2.999, 3]],
    ['actTotalBnb', [2.09999, 2.1]],
    ['tradesPerSecSinceLaunch', [1.4999, 1.5]],
    ['blockGapLe1Pct16', [79.99, 80]],
    ['bundle2WalletBnbSharePct', [59.99, 60]],
    ['firstBlockBuySupplyPct', [25, 25.001]], // 25 假；25.001 真（<25 反向）
    ['launchBundleClusterSharePct', [40.01, 40]],
    ['currentVsLaunchPct', [79.99, 80]],
    ['currentVsLaunchPct', [300, 300.01]],
    ['tradedBlkCount', [4, 5]],
    ['tradedBlkCount', [70, 71]],
    ['minMaxBlockSpan', [4, 5]],
    ['gmgnRouterBuySharePct', [60.01, 60]],
    ['riseSpeed', [449.99, 450]],
  ];
  for (const [k, [bad, good]] of cases) {
    const fb = { ...GOOD, [k]: bad };
    const fg = { ...GOOD, [k]: good };
    const wantBad = ce.evaluate(organicCond, fb);
    const wantGood = ce.evaluate(organicCond, fg);
    assert.strictEqual(FA.isOrganicShapeMatched(fb), wantBad, `${k}=${bad} 应=${wantBad}`);
    assert.strictEqual(FA.isOrganicShapeMatched(fg), wantGood, `${k}=${good} 应=${wantGood}`);
  }
  // firstBlockBuySupplyPct 严格 <25
  assert.strictEqual(FA.isOrganicShapeMatched({ ...GOOD, firstBlockBuySupplyPct: 25 }), false);
  assert.strictEqual(FA.isOrganicShapeMatched({ ...GOOD, firstBlockBuySupplyPct: 24.999 }), true);
});
check('G2 随机因子表（含 null/缺键/字符串/边界）organicMatched === ConditionEvaluator === true', () => {
  let seed = 20261223;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const pool = {
    tokenAgeSec: [0, 2.999, 3, 4.6, null, undefined, '5'],
    actTotalBnb: [0, 2.0999, 2.1, 8.8, null, undefined],
    tradesPerSecSinceLaunch: [0, 1.4999, 1.5, 6.9, null, undefined],
    blockGapLe1Pct16: [0, 79.99, 80, 100, null, undefined],
    bundle2WalletBnbSharePct: [0, 59.99, 60, 100, null, undefined],
    firstBlockBuySupplyPct: [0, 24.99, 25, 30, null, undefined],
    launchBundleClusterSharePct: [0, 40, 40.01, 12.5, null, undefined],
    currentVsLaunchPct: [0, 79.99, 80, 175.9, 300, 300.01, null, undefined],
    tradedBlkCount: [0, 4, 5, 8, 70, 71, null, undefined],
    minMaxBlockSpan: [0, 4, 5, 8, null, undefined],
    gmgnRouterBuySharePct: [0, 60, 60.01, null, undefined],
    riseSpeed: [0, 449.99, 450, 2294, null, undefined],
  };
  const keys = Object.keys(pool);
  for (let i = 0; i < 2000; i++) {
    const f = {};
    for (const k of keys) {
      const arr = pool[k];
      if (rnd() < 0.06) continue; // 缺键
      f[k] = arr[Math.floor(rnd() * arr.length)];
    }
    const want = ce.evaluate(organicCond, f) === true;
    assert.strictEqual(FA.isOrganicShapeMatched(f), want, `i=${i} f=${JSON.stringify(f)}`);
  }
  // 非有限 → 子句 false（规格：任一非有限 → 该子句 false）
  for (const nf of [Infinity, -Infinity, NaN]) {
    assert.strictEqual(FA.isOrganicShapeMatched({ ...GOOD, riseSpeed: nf }), false, String(nf));
    assert.strictEqual(FA.isOrganicShapeMatched({ ...GOOD, tokenAgeSec: nf }), false, String(nf));
  }
});

console.log('H. 子集路径强制物化 12 有机依赖键 + 与完整路径 Object.is 对拍');
check('H1 buildTriggerFactorMap(secSinceOrganicShape+5 条件键) vs buildFactorMap：6 键 + 12 依赖键逐键 Object.is，latch 相等', () => {
  const ticks = makeOrganicTicks();
  const faFull = mkFA(); feedDirect(faFull, ticks);
  const faSub = mkFA(); feedDirect(faSub, ticks);
  const full = faFull.buildFactorMap(TOKEN, NOW);
  const sub = faSub.buildTriggerFactorMap(TOKEN, NOW, new Set(CAND_KEYS));
  assert.ok(sub, 'subset 返回 null');
  // 12 有机依赖键必须被强制物化并逐键相等
  for (const k of DEP_KEYS) {
    assert.ok(Object.prototype.hasOwnProperty.call(sub, k), `subset 缺有机依赖键 ${k}`);
    assert.ok(Object.is(full[k], sub[k]), `依赖键 ${k} full=${String(full[k])} sub=${String(sub[k])}`);
  }
  for (const k of CAND_KEYS) {
    assert.ok(Object.prototype.hasOwnProperty.call(sub, k), `subset 缺条件键 ${k}`);
    assert.ok(Object.is(full[k], sub[k]), `条件键 ${k} full=${String(full[k])} sub=${String(sub[k])}`);
  }
  assert.strictEqual(sub[KEY], 0);
  assert.strictEqual(sub[KEY], full[KEY]);
  const stF = faFull._states.get(TOKEN), stS = faSub._states.get(TOKEN);
  assert.strictEqual(stS._organicShapeLastMs, stF._organicShapeLastMs);
  assert.strictEqual(stS._organicShapeLastEvalMs, stF._organicShapeLastEvalMs);
  assert.strictEqual(stS._organicShapeLastMs, NOW);
  // 子集快速路径输出键集 = neededKeys ∪ 12 依赖键（不塌成完整 400+ 键）
  assert.strictEqual(Object.keys(sub).length, new Set([...CAND_KEYS, ...DEP_KEYS]).size);
});
check('H2 子集路径未命中有机子句时有机依赖键仍逐键对拍（非 0 值/ null 语义一致）', () => {
  const ticks = makeOrganicTicks();
  const faFull = mkFA(); feedDirect(faFull, ticks);
  const faSub = mkFA(); feedDirect(faSub, ticks);
  // 先在各实例上构建命中帧（NOW）推进 latch，再在出 10s 活跃窗的 later 帧重评（actTotalBnb 归 0 → organicMatched false）
  faFull.buildFactorMap(TOKEN, NOW);
  faSub.buildTriggerFactorMap(TOKEN, NOW, new Set(CAND_KEYS));
  const later = NOW + 12000;
  const full = faFull.buildFactorMap(TOKEN, later);
  const sub = faSub.buildTriggerFactorMap(TOKEN, later, new Set(CAND_KEYS));
  assert.ok(sub);
  for (const k of DEP_KEYS) assert.ok(Object.is(full[k], sub[k]), `依赖键 ${k} 不相等`);
  for (const k of CAND_KEYS) assert.ok(Object.is(full[k], sub[k]), `条件键 ${k} 不相等`);
  assert.strictEqual(sub[KEY], 12);
  assert.strictEqual(sub[KEY], full[KEY]);
  assert.strictEqual(faSub._states.get(TOKEN)._organicShapeLastMs, faFull._states.get(TOKEN)._organicShapeLastMs);
});

console.log('I. cheap 预筛路径 / ctl 零污染');
check('I1 _triggerCheapKeys 形状（候选键∩TRIGGER_CHEAP_KEYS）走子集路径：12 依赖键物化、latch 与完整路径一致', () => {
  const ticks = makeOrganicTicks();
  const cheapSet = new Set(CAND_KEYS.filter((k) => FA.TRIGGER_CHEAP_KEYS.includes(k)));
  assert.ok(cheapSet.has(KEY), 'cheap 集应含 secSinceOrganicShape');
  assert.strictEqual(cheapSet.size, 6, '候选 6 条件键都应在 TRIGGER_CHEAP_KEYS');
  const faFull = mkFA(); feedDirect(faFull, ticks);
  const faCheap = mkFA(); feedDirect(faCheap, ticks);
  const full = faFull.buildFactorMap(TOKEN, NOW);
  const cheap = faCheap.buildTriggerFactorMap(TOKEN, NOW, cheapSet);
  assert.ok(cheap);
  for (const k of DEP_KEYS) {
    assert.ok(Object.prototype.hasOwnProperty.call(cheap, k), `cheap 缺依赖键 ${k}`);
    assert.ok(Object.is(full[k], cheap[k]), `cheap 依赖键 ${k} 不一致`);
  }
  assert.strictEqual(cheap[KEY], 0);
  assert.strictEqual(cheap[KEY], full[KEY]);
  assert.strictEqual(faCheap._states.get(TOKEN)._organicShapeLastMs, NOW);
  assert.strictEqual(faCheap._states.get(TOKEN)._organicShapeLastMs, faFull._states.get(TOKEN)._organicShapeLastMs);
  assert.strictEqual(faCheap._states.get(TOKEN)._organicShapeLastEvalMs, faFull._states.get(TOKEN)._organicShapeLastEvalMs);
});
check('I2 cheap → 全触发子集同 now 幂等：latch 不二次变化；非匹配帧 cheap 仍推进 lastEval', () => {
  const ticks = makeOrganicTicks();
  const fa = mkFA(); feedDirect(fa, ticks);
  const cheapSet = new Set(CAND_KEYS.filter((k) => FA.TRIGGER_CHEAP_KEYS.includes(k)));
  const c1 = fa.buildTriggerFactorMap(TOKEN, NOW, cheapSet);
  const st = fa._states.get(TOKEN);
  assert.strictEqual(c1[KEY], 0);
  assert.strictEqual(st._organicShapeLastMs, NOW);
  const sub = fa.buildTriggerFactorMap(TOKEN, NOW, new Set(CAND_KEYS));
  assert.strictEqual(sub[KEY], 0);
  assert.strictEqual(st._organicShapeLastMs, NOW);
  assert.strictEqual(st._organicShapeLastEvalMs, NOW);
  // 失败帧（later）：cheap 仍推进 lastEval（与完整路径一致），lastMs 保留
  const later = NOW + 12000;
  const c2 = fa.buildTriggerFactorMap(TOKEN, later, cheapSet);
  assert.ok(c2[KEY] > 0);
  assert.strictEqual(st._organicShapeLastEvalMs, later);
  assert.strictEqual(st._organicShapeLastMs, NOW);
});
check('I3 ctl 形状（neededKeys 不含新键）：零额外键、零状态变化（subset 与 opts 回退路径）', () => {
  const ticks = makeOrganicTicks();
  const fa = mkFA(); feedDirect(fa, ticks);
  const st = fa._states.get(TOKEN);
  assert.strictEqual(st._organicShapeLastMs, null);
  assert.strictEqual(st._organicShapeLastEvalMs, null);
  // subset 快路径：只返回 requested keys
  const ctlKeys = new Set(['tokenAgeSec', 'sellStreakBlocks', 'curBlockTotalBnb', 'curBlockSellSharePct', 'curBlockSellBundleDump']);
  const sub = fa.buildTriggerFactorMap(TOKEN, NOW, ctlKeys);
  assert.ok(sub);
  assert.deepStrictEqual(Object.keys(sub).sort(), [...ctlKeys].sort());
  assert.ok(!Object.prototype.hasOwnProperty.call(sub, KEY));
  assert.strictEqual(st._organicShapeLastMs, null);
  assert.strictEqual(st._organicShapeLastEvalMs, null);
  // opts.neededKeys 回退路径（含清单外键 → _buildFactorMap opts 路径）：不含新键 → 不发射/不推进
  const before = { ms: st._organicShapeLastMs, ev: st._organicShapeLastEvalMs };
  const slow = fa._buildFactorMap(st, NOW, { neededKeys: new Set(['tokenAgeSec']) });
  assert.ok(slow);
  assert.ok(!Object.prototype.hasOwnProperty.call(slow, KEY));
  assert.deepStrictEqual({ ms: st._organicShapeLastMs, ev: st._organicShapeLastEvalMs }, before);
});
check('I4 opts.neededKeys 回退路径含新键（清单外键触发慢路径）：强制 12 依赖键、推进并发射键（与完整路径一致）', () => {
  const ticks = makeOrganicTicks();
  const faFull = mkFA(); feedDirect(faFull, ticks);
  const faSlow = mkFA(); feedDirect(faSlow, ticks);
  const full = faFull.buildFactorMap(TOKEN, NOW);
  // 'sbEqBnbPairCount' 不在 _SUBSET_FAST_KEY_SET → 走 _buildFactorMap({neededKeys})
  const optsKeys = new Set([KEY, 'sbEqBnbPairCount']);
  const slow = faSlow._buildFactorMap(faSlow._states.get(TOKEN), NOW, { neededKeys: optsKeys });
  assert.ok(Object.prototype.hasOwnProperty.call(slow, KEY));
  assert.strictEqual(slow[KEY], 0);
  assert.strictEqual(slow[KEY], full[KEY]);
  for (const k of DEP_KEYS) assert.ok(Object.is(slow[k], full[k]), `opts 回退依赖键 ${k} 不一致`);
  assert.strictEqual(faSlow._states.get(TOKEN)._organicShapeLastMs, NOW);
  assert.strictEqual(faSlow._states.get(TOKEN)._organicShapeLastEvalMs, NOW);
});

console.log('J. defer 两阶段 / live 混时钟域');
check('J1 defer 两阶段（含钱包段乱序回推）vs 直推：块末 fireTs latch 与键值一致', () => {
  const ticks = makeOrganicTicks();
  const faDirect = mkFA(); feedDirect(faDirect, ticks);
  const faDefer = mkFA(); feedDefer(faDefer, ticks, false);
  const faDeferRev = mkFA(); feedDefer(faDeferRev, ticks, true);
  for (const [name, fa] of [['defer', faDefer], ['deferRev', faDeferRev]]) {
    const dFull = faDirect.buildFactorMap(TOKEN, NOW);
    const fMap = fa.buildTriggerFactorMap(TOKEN, NOW, new Set(CAND_KEYS));
    for (const k of CAND_KEYS) assert.ok(Object.is(fMap[k], dFull[k]), `${name} 条件键 ${k} 不一致`);
    for (const k of DEP_KEYS) assert.ok(Object.is(fMap[k], dFull[k]), `${name} 依赖键 ${k} 不一致`);
    assert.strictEqual(fa._states.get(TOKEN)._organicShapeLastMs, faDirect._states.get(TOKEN)._organicShapeLastMs, `${name} latch lastMs`);
    assert.strictEqual(fa._states.get(TOKEN)._organicShapeLastEvalMs, NOW);
  }
});
check('J2 live 混时钟域（tick-ts 与墙上时钟交错）：单水位单调守卫——墙钟推前水位后，ts 更早的 tick build 跳过推进、不倒退不覆写；ts 追平后恢复', () => {
  const fa = mkFA();
  const st = emptyState();
  const T = T0;
  // tick-ts 命中帧：latch=T
  assert.strictEqual(fa._noteOrganicShapeState(st, T, GOOD), 0);
  assert.strictEqual(st._organicShapeLastMs, T);
  // 引擎墙上时钟 build（T+3000，未命中）：推进 eval，保留 lastMs
  const wall = T + 3000;
  assert.strictEqual(fa._noteOrganicShapeState(st, wall, BAD), 3);
  assert.strictEqual(st._organicShapeLastEvalMs, wall);
  assert.strictEqual(st._organicShapeLastMs, T);
  // 随后的 tick-ts build（T+2000 < wall）：被守卫跳过（不把 lastMs 覆写成 T+2000）；出值仍按 lastMs 现算
  assert.strictEqual(fa._noteOrganicShapeState(st, T + 2000, GOOD), 2);
  assert.strictEqual(st._organicShapeLastEvalMs, wall, 'eval 不倒退');
  assert.strictEqual(st._organicShapeLastMs, T, '跳过的帧不得覆写 lastMs');
  // 更早的 tick-ts build（T+500，在 [lastMs, lastEval) 内）：守卫跳过推进；出值按 formula 读 lastMs=T → 0.5（不泄未来）
  assert.strictEqual(fa._noteOrganicShapeState(st, T + 500, GOOD), 0.5);
  assert.strictEqual(st._organicShapeLastMs, T);
  // now < lastMs：守卫跳过且读键 null（不输出负值/不泄未来）
  assert.strictEqual(fa._noteOrganicShapeState(st, T - 500, GOOD), null);
  assert.strictEqual(st._organicShapeLastMs, T);
  // tick ts 追平/越过水位后恢复推进：命中 → 重置 lastMs
  const resumed = T + 4000;
  assert.strictEqual(fa._noteOrganicShapeState(st, resumed, GOOD), 0);
  assert.strictEqual(st._organicShapeLastMs, resumed);
  assert.strictEqual(st._organicShapeLastEvalMs, resumed);
});

console.log('K. 源码锁');
check('K1 新方法 _noteOrganicShapeState / _isOrganicShapeMatched 不含墙上时钟调用；_buildFactorMap 字面量区无对象展开', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'), 'utf8');
  const m1 = src.match(/_noteOrganicShapeState\(state, now, factors\) \{[\s\S]*?\n    \}/);
  assert.ok(m1, '找不到 _noteOrganicShapeState');
  assert.ok(!/Date\.now/.test(m1[0]), '_noteOrganicShapeState 不得含 Date.now');
  const m2 = src.match(/function _isOrganicShapeMatched\(factors\) \{[\s\S]*?\n\}/);
  assert.ok(m2, '找不到 _isOrganicShapeMatched');
  assert.ok(!/Date\.now/.test(m2[0]), '_isOrganicShapeMatched 不得含 Date.now');
  const start = src.indexOf('    _buildFactorMap(state, now, opts = null) {');
  const litStart = src.indexOf('        const factors = {', start);
  const litEnd = src.indexOf('\n        };', litStart);
  assert.ok(start > 0 && litStart > 0 && litEnd > litStart, '找不到因子表字面量');
  assert.ok(!/\.\.\./.test(src.slice(litStart, litEnd)), '因子表字面量区不得出现展开');
  // 新键发射在字面量之后（普通赋值；完整路径段）
  const tailPos = src.indexOf(`factors.${KEY} = this._noteOrganicShapeState`, litEnd);
  assert.ok(tailPos > litEnd, '新键应在字面量之后普通赋值发射');
});

console.log('L. 白名单 / getFactorKeys');
check('L1 getFactorKeys 收键；TRIGGER_CHEAP_KEYS 含新键；DEP_KEYS 全在 subset 支持清单（buildTriggerFactorMap 可走快路径）', () => {
  const fa = mkFA();
  const keys = fa.getFactorKeys();
  assert.ok(keys.has(KEY), 'getFactorKeys 缺 secSinceOrganicShape');
  assert.ok(FA.TRIGGER_CHEAP_KEYS.includes(KEY), 'TRIGGER_CHEAP_KEYS 缺新键');
  assert.strictEqual(DEP_KEYS.length, 12);
  assert.strictEqual(new Set(DEP_KEYS).size, 12);
  const ticks = makeOrganicTicks();
  const fa2 = mkFA(); feedDirect(fa2, ticks);
  // 若任一键不在 subset 清单会回退完整路径（输出 400+ 键）——验证走的是 fast subset
  const sub = fa2.buildTriggerFactorMap(TOKEN, NOW, new Set(CAND_KEYS));
  assert.strictEqual(Object.keys(sub).length, new Set([...CAND_KEYS, ...DEP_KEYS]).size);
  // 全部新条件键必须是 FA 既有/新收键
  for (const k of CAND_KEYS) assert.ok(keys.has(k), `条件键 ${k} 不在 getFactorKeys`);
});

console.log('M/N/O. 条件两层同文 / MM 清单 / preFilter');
check('M1 条件 7 纯 AND/0 OR 逐字（S1 L=20）：注册表常量 === 注册表 condition === 主包 P41 leg condition', () => {
  const T = R.POINT_TYPES.find((t) => t.id === 'mm_early_organic_absorption');
  assert.ok(T);
  assert.strictEqual(R.MM_EARLY_ORGANIC_ABSORPTION_CONDITION, COND);
  assert.strictEqual(T.condition, COND);
  assert.ok(!/\bOR\b/.test(COND), '不得含 OR');
  assert.strictEqual(COND.split(' AND ').length, 7);
  assert.deepStrictEqual(COND.split(' AND '), [
    'tokenAgeSec >= 3',
    'secSinceOrganicShape >= 20',
    'secSinceOrganicShape <= 30',
    'sellStreakBlocks >= 1',
    'curBlockTotalBnb >= 0.3',
    'curBlockSellSharePct <= 70',
    'curBlockSellBundleDump == 0',
  ]);
  const leg = DEPLOY.PACK_DEFINITION.buyLegs.find((l) => l.pointType === 'mm_early_organic_absorption');
  assert.ok(leg, '主包缺 P41 新腿');
  assert.strictEqual(leg.condition, COND);
  assert.strictEqual(leg.priority, 41);
  assert.strictEqual(leg.buyPhase, 'first');
  assert.strictEqual(leg.cards, 4);
  assert.strictEqual(leg.maxExecutions, null);
  assert.deepStrictEqual(leg.signalGate, { maxTriggers: 3, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 3 });
  // 追加不替换：P24 organic 保留
  const organ = DEPLOY.PACK_DEFINITION.buyLegs.find((l) => l.pointType === 'mm_early_organic_momentum');
  assert.ok(organ && organ.priority === 24);
  assert.strictEqual(organ.condition, R.MM_EARLY_ORGANIC_MOMENTUM_CONDITION);
});
check('N1 MM 清单 13 项含新类型；MM 条件/非 MM 条件含新类型；MM 卖腿与 P22/P23 同步含新类型', () => {
  assert.strictEqual(MM.MARKET_MAKER_BUY_TYPES.length, 13);
  assert.ok(MM.isMarketMakerBuyType('mm_early_organic_absorption'));
  assert.ok(MM.marketMakerBuyTypeCondition().includes("boughtByPointType == 'mm_early_organic_absorption'"));
  assert.ok(MM.notMarketMakerBuyTypeCondition().includes("boughtByPointType != 'mm_early_organic_absorption'"));
  const def = DEPLOY.PACK_DEFINITION;
  // P22/P23 回补买腿
  for (const pt of ['downtrend_recovery_reentry', 'stall_recovery_reentry']) {
    const l = def.buyLegs.find((x) => x.pointType === pt);
    if (l) assert.ok(l.condition.includes('mm_early_organic_absorption'), `${pt} 回补条件缺新类型`);
  }
  // MM 相关卖腿：mmShapeBreak / mmBreakdownExit / 下跌止损 Mm 分支 / hardStopLoss NOT_MM
  const byId = new Map(def.sellLegs.map((l) => [l.id, l]));
  for (const id of ['mmShapeBreak', 'mmBreakdownExit', 'hardStopLoss']) {
    assert.ok(byId.get(id).condition.includes('mm_early_organic_absorption'), `${id} 缺新类型`);
  }
  for (const id of ['downtrendStopAMm', 'downtrendStopBMm', 'downtrendStopFMm']) {
    assert.ok(byId.get(id), `缺卖腿 ${id}`);
    assert.ok(byId.get(id).condition.includes('mm_early_organic_absorption'), `${id} 缺新类型`);
  }
  assert.ok(byId.get('hardStopLoss').condition.includes("boughtByPointType != 'mm_early_organic_absorption'"));
  // registry P22/P23 conditions 同步
  for (const id of ['downtrend_recovery_reentry', 'stall_recovery_reentry']) {
    assert.ok(R.POINT_TYPES.find((t) => t.id === id).condition.includes('mm_early_organic_absorption'));
  }
});
check('O1 preFilter：主包买腿 age 区间并集（P41 新腿 tokenAgeSec>=3，与 organic 同下界，无上界）', () => {
  const legs = DEPLOY.PACK_DEFINITION.buyLegs;
  const rangesOf = (arr) => arr
    .map((l) => ConditionEvaluator.extractBuyRangeFromCondition(l.condition))
    .filter((r) => r != null);
  const newLeg = legs.find((l) => l.pointType === 'mm_early_organic_absorption');
  assert.ok(newLeg);
  const rNew = ConditionEvaluator.extractBuyRangeFromCondition(COND);
  assert.deepStrictEqual(rNew, { minAgeMinutes: 0.05 });
  assert.strictEqual(rNew.maxAgeMinutes, undefined);
  assert.deepStrictEqual(rangesOf([newLeg]), [rNew]);
  // 包并集下界 3s、上界 ∞
  const all = rangesOf(legs);
  const minLower = Math.min(...all.map((r) => (r.minAgeMinutes ?? -Infinity)));
  const maxUpper = Math.max(...all.map((r) => (r.maxAgeMinutes ?? Infinity)));
  assert.strictEqual(minLower, 0.05);
  assert.strictEqual(maxUpper, Infinity);
});

console.log(`\n_summary: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
