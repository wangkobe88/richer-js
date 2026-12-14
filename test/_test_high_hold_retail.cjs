#!/usr/bin/env node
'use strict';
// T317 「高点站住的散户票」（high_hold_retail）全套单测——零 DB 零网络
// 覆盖：
//   A. FA 滚动窗口地板 6 键（minMcap180s / minCurVs180sPct / relTrades180s / minMcap300s / minCurVs300sPct / relTrades300s）：
//      纯函数 windowFloorStats 真值表 / ★200 组随机序列暴力对拍（_dualWindowFloorStats ≡ 两次 windowFloorStats ≡ 独立参考实现）/
//      真 FA 端到端（未满窗 null、满 180s/300s 出值、窗内跌穿、尘/outlier 过滤、超 600s 裁剪后走 _relPriceTrendLastPruned 延续价）/
//      ★两阶段喂食（deferWallet）恰计一次 ≡ 直推 / 探针收键
//   B. 注册表条目：id / active:false / label / 判据全文 / policy（全豁免+塞单门）/ 版本 PT167 / assertPointTypesValid
//   C. ★排位锁：unfired_low_activity → high_hold_retail → even_liquidity_release → early_liquidity_entry → normal；缺省有效阶梯不变
//   D. 判据 10 子句边界真值表 + null fail-closed + 样例形状正例与超上限/死尸/首块大买暴拉/接刀/此刻在跌反例（T317 续：chg5Pct >= 0；T317 续二：上限放回 25；T317 续三：firstBlockBuySupplyPct < 29 + 案源 4 票 & 26% 档 3 张大赢家真实 fire 帧回归）
//   E. ★★两层同文锁：注册表判据 ≡ 主包 P27 腿判据；不含算术运算符；页面词法可解析
//   F. 腿形状锁：priority 27 / 末位不漂移 / buyPhase:'first' / cards:4 / signalGate / ★红线 14（FA preFilter 区间并集不变）
//   G. 分类端到端：未激活落 normal / 实验级激活归 high_hold_retail / 不抢做市与持续上涨 / 真 FA 端到端 180s 站住命中 + 此刻在跌反例 + 首块扫货 ≥29% 反例（且验证不随后续成交稀释）
//   H. 收益页短名表 POINT_TYPE_SHORT 含本类型且宽度 ≤4 全角宽
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const { POINT_TYPES, POINT_TYPE_VERSION, classifyPointType, assertPointTypesValid, effectivePointTypeActive } = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
const { validatePack } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));

const ID = 'high_hold_retail';
const LABEL = '高点站住的散户票：拉升后长时间不跌穿市值底线、非快拉接盘';
const COND = 'tokenAgeSec >= 180 AND minMcap180s >= 10 AND relTrades180s >= 6 '
  + 'AND marketCap <= 25 AND holdersExDust >= 15 AND firstBlockBuySupplyPct < 29 '
  + 'AND actTotalBnb30s <= 4.5 AND anchorTickIsBuy == 1 AND chg5Pct >= 0 '
  + 'AND (fallLegSec < 15 OR fallLegSec IS NULL)';
const NEW_FA_KEYS = ['minMcap180s', 'minCurVs180sPct', 'relTrades180s', 'minMcap300s', 'minCurVs300sPct', 'relTrades300s'];
const T0 = 1700000000000;

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const mkFA = () => new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, null);
const mkTick = (addr, { type = 'buy', blk, li = 1, ts, price, bnb = 0.2, w = '0xw1', outlier = false, platform = 'flap' } = {}) => ({
  token_address: addr, trade_type: type, trader_address: w, sender_address: w, price_bnb: price,
  bnb_amount: bnb, token_amount: price > 0 ? bnb / price : 0, block_number: blk, log_index: li,
  timestamp: ts, tx_hash: `0x${blk}_${li}_${ts}_${w}`, price_outlier: outlier, platform,
});

const W = FA.windowFloorStats;
const DW = FA._dualWindowFloorStats;

console.log('A. FA 滚动窗口地板 6 键');
check('A1 纯函数：空序列 / 非正 now / 未满窗 → minPrice=null（fail-closed）', () => {
  assert.deepStrictEqual(W(null, null, T0 + 200000, 180), { minPrice: null, relTrades: 0 });
  assert.deepStrictEqual(W([], null, T0 + 200000, 180), { minPrice: null, relTrades: 0 });
  assert.deepStrictEqual(W([{ ts: T0, price: 1e-8 }], null, 0, 180), { minPrice: null, relTrades: 0 });
  // 首笔在 now-179s：未满 180s，无延续锚点 → minPrice=null，但 relTrades 如实计数
  assert.deepStrictEqual(W([{ ts: T0 + 1000, price: 1e-8 }, { ts: T0 + 100000, price: 1.2e-8 }], null, T0 + 180000, 180),
    { minPrice: null, relTrades: 2 });
});
check('A2 纯函数：恰满窗 / 窗内跌穿 / 延续价低于窗内价 / 同秒多笔取末笔作延续锚', () => {
  // 恰满 180s：首笔在 cutoff=T0，窗内 2 笔 → 延续价纳入 minPrice 但不计入 relTrades
  assert.deepStrictEqual(
    W([{ ts: T0, price: 1.5e-8 }, { ts: T0 + 60000, price: 1.2e-8 }, { ts: T0 + 180000, price: 1.4e-8 }], null, T0 + 180000, 180),
    { minPrice: 1.2e-8, relTrades: 2 },
  );
  // 延续价本身最低（说明 t=cutoff 时刻低于底线）→ 纳入 minPrice
  assert.deepStrictEqual(
    W([{ ts: T0, price: 0.9e-8 }, { ts: T0 + 10000, price: 1.2e-8 }, { ts: T0 + 180000, price: 1.3e-8 }], null, T0 + 180000, 180),
    { minPrice: 0.9e-8, relTrades: 2 },
  );
  // 同秒多笔在 ts === cutoff：先 0.5e-8 后 1.1e-8 → cutoff 时刻末价是 1.1e-8，不应被同秒更早一笔拖低
  assert.deepStrictEqual(
    W([{ ts: T0, price: 0.5e-8 }, { ts: T0, price: 1.1e-8 }, { ts: T0 + 90000, price: 1.3e-8 }], null, T0 + 180000, 180),
    { minPrice: 1.1e-8, relTrades: 1 },
  );
});
check('A3 纯函数：ts > now 严格忽略（防前视）+ 停滞超 600s 走 lastPruned 延续锚', () => {
  const arr = [
    { ts: T0, price: 1.2e-8 },
    { ts: T0 + 100000, price: 1.5e-8 },
    { ts: T0 + 200000, price: 0.3e-8 }, // 未来点（ts > now）绝不计入
  ];
  assert.deepStrictEqual(W(arr, null, T0 + 180000, 180), { minPrice: 1.2e-8, relTrades: 1 });
  // arr 里所有点都在窗内（之前因 >600s 停滞被 splice），靠 lastPruned 补延续锚
  assert.deepStrictEqual(
    W([{ ts: T0 + 700000, price: 1.3e-8 }], { ts: T0 + 50000, price: 1.1e-8 }, T0 + 700000, 180),
    { minPrice: 1.1e-8, relTrades: 1 },
  );
  // lastPruned 晚于 cutoff 不生效
  assert.deepStrictEqual(
    W([{ ts: T0 + 700000, price: 1.3e-8 }], { ts: T0 + 600000, price: 1.1e-8 }, T0 + 700000, 180),
    { minPrice: null, relTrades: 1 },
  );
});
check('A4 ★暴力对拍：200 组随机序列 × 含同秒并列/未来点/lastPruned：_dualWindowFloorStats ≡ 两次 windowFloorStats ≡ 独立参考实现', () => {
  let seed = 20261214;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const ref = (arr, lp, now, winSec) => {
    const cut = now - winSec * 1000;
    const valid = arr.filter((p) => p.ts <= now && p.price > 0);
    const inWin = valid.filter((p) => p.ts > cut);
    const before = valid.filter((p) => p.ts <= cut);
    let anchor = before.length ? before[before.length - 1] : null;
    if (!anchor && lp && lp.ts <= cut && lp.price > 0) anchor = lp;
    if (!anchor) return { minPrice: null, relTrades: inWin.length };
    let mn = anchor.price;
    for (const p of inWin) if (p.price < mn) mn = p.price;
    return { minPrice: mn, relTrades: inWin.length };
  };
  for (let trial = 0; trial < 200; trial++) {
    const n = Math.floor(rnd() * 35);
    let t = T0 + Math.floor(rnd() * 100) * 1000;
    const lp = rnd() < 0.4 ? { ts: t - Math.floor(1 + rnd() * 400) * 1000, price: (5 + rnd() * 20) * 1e-9 } : null;
    const arr = [];
    for (let i = 0; i < n; i++) {
      // 偶尔同秒并列（step=0）
      t += rnd() < 0.2 ? 0 : Math.floor(1 + rnd() * 25) * 1000;
      arr.push({ ts: t, price: (5 + rnd() * 25) * 1e-9 });
    }
    const now = T0 + Math.floor(rnd() * 600) * 1000;
    const w180 = W(arr, lp, now, 180);
    const w300 = W(arr, lp, now, 300);
    const dual = DW(arr, lp, now);
    const r180 = ref(arr, lp, now, 180);
    const r300 = ref(arr, lp, now, 300);
    assert.deepStrictEqual(w180, r180, `trial=${trial} w180 vs ref`);
    assert.deepStrictEqual(w300, r300, `trial=${trial} w300 vs ref`);
    assert.strictEqual(dual.min180, r180.minPrice, `trial=${trial} dual.min180`);
    assert.strictEqual(dual.cnt180, r180.relTrades, `trial=${trial} dual.cnt180`);
    assert.strictEqual(dual.min300, r300.minPrice, `trial=${trial} dual.min300`);
    assert.strictEqual(dual.cnt300, r300.relTrades, `trial=${trial} dual.cnt300`);
  }
});
check('A5 探针收键：getFactorKeys() 含全部 6 个新键', () => {
  const keys = mkFA().getFactorKeys();
  for (const k of NEW_FA_KEYS) assert.ok(keys.has(k), `缺少键 ${k}`);
});
{
  // 真 FA 端到端：市值、涨幅、未满窗 null、满 180s/300s、超 600s 裁剪后走 lastPruned、outlier/尘不进
  const fa = mkFA();
  const a = '0xhhr00000000000000000000000000000000007777';
  fa.registerToken(a, { createdAtMs: T0, totalSupply: 1e9, symbol: 'HHR', platform: 'flap' });
  fa.processTick(mkTick(a, { blk: 100, li: 1, ts: T0 + 1000, price: 1.2e-8, bnb: 0.3, w: '0xw1' }), { emitFactors: false });
  check('A6 真 FA 未满 180s → minMcap180s / minCurVs180sPct / 300s 均为 null', () => {
    const f = fa.buildFactorMap(a, T0 + 100000);
    assert.strictEqual(f.minMcap180s, null);
    assert.strictEqual(f.minCurVs180sPct, null);
    assert.strictEqual(f.minMcap300s, null);
    assert.strictEqual(f.minCurVs300sPct, null);
    assert.strictEqual(f.relTrades180s, 1);
    assert.strictEqual(f.relTrades300s, 1);
  });
  // 先喂 3 笔正常价建立 _recentPrices 中位数，再喂一笔真离群暴跌 1e-12（偏离 >1000×，由 FA 自身 _acceptPrice 判 priceOutlier=true）
  // 和一笔低于 minPriceUpdateBnb (0.002) 的尘单暴跌 1e-9，验证两者均不污染 minMcap180s
  fa.processTick(mkTick(a, { blk: 101, li: 1, ts: T0 + 10000, price: 1.2e-8, bnb: 0.2, w: '0xw1b' }), { emitFactors: false });
  fa.processTick(mkTick(a, { blk: 102, li: 1, ts: T0 + 20000, price: 1.2e-8, bnb: 0.2, w: '0xw1c' }), { emitFactors: false });
  const outRes = fa.processTick(mkTick(a, { blk: 105, li: 1, ts: T0 + 50000, price: 1e-12, bnb: 0.2, w: '0xw2' }), { emitFactors: false });
  fa.processTick(mkTick(a, { blk: 106, li: 1, ts: T0 + 55000, price: 1e-9, bnb: 0.001, w: '0xw2b' }), { emitFactors: false });
  for (let i = 1; i <= 6; i++) {
    fa.processTick(mkTick(a, { blk: 110 + i, li: 1, ts: T0 + 1000 + i * 30000, price: (1.1 + i * 0.05) * 1e-8, bnb: 0.2, w: `0xw${i + 2}` }), { emitFactors: false });
  }
  check('A7 真 FA 满 180s 未满 300s：180s 出精确值（真离群与尘单均不污染）、300s 仍 null', () => {
    assert.strictEqual(outRes.priceOutlier, true, 'FA 应把 1e-12 毒价判为 priceOutlier');
    const f = fa.buildFactorMap(a, T0 + 181000);
    assert.ok(Math.abs(f.minMcap180s - 11.5) < 1e-9, `minMcap180s=${f.minMcap180s}`);
    // 延续价 at T0+1000 是 1.2e-8，窗内可靠成交 = 2 笔(10s/20s) + 6 笔 = 8 笔，最低是 i=1 的 1.15e-8 → mcap=11.5B
    assert.strictEqual(f.relTrades180s, 8);
    assert.ok(f.minCurVs180sPct > 100 && f.minCurVs180sPct < 115, `minCurVs180sPct=${f.minCurVs180sPct}`);
    assert.strictEqual(f.minMcap300s, null);
    assert.strictEqual(f.minCurVs300sPct, null);
  });
  // 继续推超过 64 笔并跨越 600s 触发 _pruneRelPriceTrend，再停滞 200s 后复苏
  for (let i = 0; i < 70; i++) {
    fa.processTick(mkTick(a, { blk: 200 + i, li: 1, ts: T0 + 200000 + i * 2000, price: 1.3e-8, bnb: 0.1, w: `0xp${i % 10}` }), { emitFactors: false });
  }
  // 此时末笔在 T0+338000，再跳跃 700s 到 T0+1038000，触发裁剪（头段全被剪掉，仅剩最新 1 笔，_relPriceTrendLastPruned 接住延续价 1.3e-8）
  fa.processTick(mkTick(a, { blk: 900, li: 1, ts: T0 + 1038000, price: 1.4e-8, bnb: 0.2, w: '0xlast' }), { emitFactors: false });
  check('A8 ★超 600s 裁剪后走 _relPriceTrendLastPruned 精确延续：180s/300s 仍读出 13B、relTrades=1', () => {
    const st = fa._states.get(a);
    assert.ok(st._relPriceTrendLastPruned && st._relPriceTrendLastPruned.price === 1.3e-8, 'lastPruned 未记录');
    assert.strictEqual(st._relPriceTrend.length, 1, '旧点已被裁剪');
    const f = fa.buildFactorMap(a, T0 + 1038000);
    assert.ok(Math.abs(f.minMcap180s - 13) < 1e-9, `minMcap180s=${f.minMcap180s}`);
    assert.ok(Math.abs(f.minMcap300s - 13) < 1e-9, `minMcap300s=${f.minMcap300s}`);
    assert.strictEqual(f.relTrades180s, 1);
    assert.strictEqual(f.relTrades300s, 1);
  });
}
check('A9 ★两阶段喂食（deferWallet）：价格段先喂、钱包段乱序回推 → 6 键与直推逐位全等（恰计一次）', () => {
  const rows = [
    { blk: 100, li: 1, ts: T0 + 0,      price: 1.1e-8, bnb: 0.3, type: 'buy',  w: '0xa' },
    { blk: 110, li: 1, ts: T0 + 30000,  price: 1.2e-8, bnb: 0.2, type: 'buy',  w: '0xb' },
    { blk: 120, li: 1, ts: T0 + 60000,  price: 1.05e-8,bnb: 0.2, type: 'sell', w: '0xc' },
    { blk: 130, li: 1, ts: T0 + 100000, price: 1.3e-8, bnb: 0.3, type: 'buy',  w: '0xd' },
    { blk: 140, li: 1, ts: T0 + 140000, price: 1.25e-8,bnb: 0.2, type: 'buy',  w: '0xe' },
    { blk: 150, li: 1, ts: T0 + 180000, price: 1.4e-8, bnb: 0.2, type: 'buy',  w: '0xf' },
    { blk: 160, li: 1, ts: T0 + 300000, price: 1.35e-8,bnb: 0.2, type: 'buy',  w: '0xg' },
  ];
  const dFA = mkFA(), defFA = mkFA();
  const A1 = '0xhhr00000000000000000000000000000000008888', A2 = '0xhhr00000000000000000000000000000000009999';
  dFA.registerToken(A1, { createdAtMs: T0, totalSupply: 1e9, symbol: 'D', platform: 'flap' });
  defFA.registerToken(A2, { createdAtMs: T0, totalSupply: 1e9, symbol: 'E', platform: 'flap' });
  const deferredBuf = [];
  for (const r of rows) {
    dFA.processTick(mkTick(A1, r), { emitFactors: false });
    const res = defFA.processTick(mkTick(A2, { ...r, w: '0xrouter' }), { emitFactors: false, deferWallet: true });
    deferredBuf.push({ ...mkTick(A2, r), price_accepted: res.priceAccepted });
  }
  for (const t of deferredBuf.reverse()) defFA.applyWalletTick(t);
  const f1 = dFA.buildFactorMap(A1, T0 + 300000);
  const f2 = defFA.buildFactorMap(A2, T0 + 300000);
  for (const k of NEW_FA_KEYS) assert.strictEqual(f2[k], f1[k], `${k}: defer=${f2[k]} direct=${f1[k]}`);
});

console.log('B. 注册表条目');
const ENTRY = POINT_TYPES.find((t) => t.id === ID);
check('B1 条目存在 / active:false / label / 判据全文 / policy 全豁免+塞单门', () => {
  assert.ok(ENTRY, '注册表缺少 high_hold_retail');
  assert.strictEqual(ENTRY.active, false);
  assert.strictEqual(ENTRY.label, LABEL);
  assert.strictEqual(ENTRY.condition, COND);
  assert.deepStrictEqual(ENTRY.policy, { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' });
});
check('B2 版本 PT167 且 assertPointTypesValid 过 FA 真键集', () => {
  assert.strictEqual(POINT_TYPE_VERSION, 'PT167');
  assertPointTypesValid([...mkFA().getFactorKeys()]);
});

console.log('C. 排位锁');
check('C1 排位：unfired_low_activity → high_hold_retail → even_liquidity_release → early_liquidity_entry → normal', () => {
  const ids = POINT_TYPES.map((t) => t.id);
  const idx = ids.indexOf(ID);
  assert.strictEqual(ids[idx - 1], 'unfired_low_activity');
  assert.strictEqual(ids[idx + 1], 'even_liquidity_release');
  assert.strictEqual(ids[idx + 2], 'early_liquidity_entry');
  assert.strictEqual(ids[ids.length - 1], 'normal');
  assert.strictEqual(POINT_TYPES.length, 14);
});
check('C2 缺省有效阶梯不含本类型（对既有活跃类型零行为变化）', () => {
  const eff = effectivePointTypeActive(null);
  assert.strictEqual(eff[ID], false);
});

console.log('D. 判据真值表与边界');
const ev = new ConditionEvaluator();
const ast = ev.parseCondition(COND);
const GOOD = {
  tokenAgeSec: 180, minMcap180s: 10, relTrades180s: 6, marketCap: 25,
  holdersExDust: 15, firstBlockBuySupplyPct: 28.99, actTotalBnb30s: 4.5,
  anchorTickIsBuy: 1, chg5Pct: 0, fallLegSec: 14.9,
};
check('D1 全线恰过（含 fallLegSec=0 / null、chg5Pct=0 持平、firstBlockBuySupplyPct=0 / 28.99）→ true', () => {
  assert.strictEqual(ev.evaluate(ast, GOOD), true);
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, fallLegSec: 0 }), true);
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, fallLegSec: null }), true);
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, firstBlockBuySupplyPct: 0 }), true);
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, chg5Pct: 0 }), true, '近 5 秒持平=不跌，放行');
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, chg5Pct: 12.5, marketCap: 15.9 }), true, '慢涨/急涨都放行（不封上涨动量）');
  // T317 续二（PT166）：上限 16 → 25——16~25 B 的高位横住票重新可买（「市值这一刀等优化到最后再砍」）
  for (const mc of [16.01, 18, 20, 24.99, 25]) assert.strictEqual(ev.evaluate(ast, { ...GOOD, marketCap: mc }), true, `市值 ${mc} B 应放行`);
});
check('D2 10 子句逐条破线 → 全部 false（含超上限 / 死尸零成交 / 少人 / 首块暴拉≥29% / 爆量 / 卖单 / 此刻在跌 / 长下跌腿）', () => {
  const badCases = [
    ['票龄不足 180s', { tokenAgeSec: 179.9 }],
    ['180s 曾跌穿 10B', { minMcap180s: 9.99 }],
    ['180s 成交不足 6 笔（死尸冻结）', { relTrades180s: 5 }],
    ['当前市值 >25B（超出上限）', { marketCap: 25.01 }],
    ['当前市值 30B', { marketCap: 30 }],
    ['有效持币人不足 15', { holdersExDust: 14 }],
    ['首块买入占总供应量恰线 29%（T317 续三 strict < 29）', { firstBlockBuySupplyPct: 29 }],
    ['首块买入占总供应量 29.65%（Wojak 档）', { firstBlockBuySupplyPct: 29.65 }],
    ['首块买入占总供应量 38.86%（30 钱包同块扫货档）', { firstBlockBuySupplyPct: 38.86 }],
    ['近 30s 成交 >4.5B（爆量脉冲接盘）', { actTotalBnb30s: 4.51 }],
    ['最新一笔是卖出', { anchorTickIsBuy: 0 }],
    ['买点此刻仍在跌（哪怕只跌 0.01%——T317 续）', { chg5Pct: -0.01 }],
    ['买点此刻微跌 −0.9%', { chg5Pct: -0.9 }],
    ['买点此刻急跌 −8%', { chg5Pct: -8 }],
    ['持续下跌腿 >=15s', { fallLegSec: 15 }],
  ];
  for (const [desc, patch] of badCases) {
    assert.strictEqual(ev.evaluate(ast, { ...GOOD, ...patch }), false, desc);
  }
});
check('D2b ★「急跌后已回稳」放行：30 秒前急跌 −12%，但近 5 秒已不跌 → 规则只看此刻（四窗该类 81 票 +14.1%，全场最好）', () => {
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, chg30Pct: -12, chg10Pct: 0.8, chg5Pct: 0.3 }), true);
});
check('D2c ★T317 续三案源帧回归：引擎落库真实 fire 帧逐键转写——4 张首块暴拉票全拒 / 26% 档 3 张大赢家全留', () => {
  const mustReject = [
    ['赵长鹏 0xd48d…ffff', { tokenAgeSec: 255.9, minMcap180s: 15.8633, relTrades180s: 7, marketCap: 19.1872, holdersExDust: 33, firstBlockBuySupplyPct: 32.0436, actTotalBnb30s: 0.0192, anchorTickIsBuy: 1, chg5Pct: 0.06, fallLegSec: 0 }],
    ['Wojak 0x7fa2…7777', { tokenAgeSec: 200.5, minMcap180s: 11.009, relTrades180s: 109, marketCap: 21.1654, holdersExDust: 28, firstBlockBuySupplyPct: 29.6457, actTotalBnb30s: 0.7501, anchorTickIsBuy: 1, chg5Pct: 0.04, fallLegSec: 0 }],
    ['牛马人生 0xf5de…ffff', { tokenAgeSec: 182.95, minMcap180s: 17.1841, relTrades180s: 7, marketCap: 18.0564, holdersExDust: 31, firstBlockBuySupplyPct: 38.86, actTotalBnb30s: 0.2336, anchorTickIsBuy: 1, chg5Pct: 3.89, fallLegSec: 0 }],
    ['BNB DOG 0xc1b4…ffff', { tokenAgeSec: 182.8, minMcap180s: 17.4514, relTrades180s: 10, marketCap: 20.5043, holdersExDust: 33, firstBlockBuySupplyPct: 38.6207, actTotalBnb30s: 0.0638, anchorTickIsBuy: 1, chg5Pct: 0.47, fallLegSec: 0 }],
  ];
  const mustKeep = [
    ['狗自拉 0x4090…7777 (+192%)', { tokenAgeSec: 237.65, minMcap180s: 10.1804, relTrades180s: 23, marketCap: 11.0758, holdersExDust: 15, firstBlockBuySupplyPct: 26.3711, actTotalBnb30s: 0.7167, anchorTickIsBuy: 1, chg5Pct: 5.73, fallLegSec: 0 }],
    ['暴力雪球 0x606b…7777 (+136%)', { tokenAgeSec: 183.85, minMcap180s: 19.4497, relTrades180s: 252, marketCap: 24.537, holdersExDust: 64, firstBlockBuySupplyPct: 26.5798, actTotalBnb30s: 0.3619, anchorTickIsBuy: 1, chg5Pct: 0.82, fallLegSec: 0 }],
    ['SEAL 0xd80b…7777 (+119%)', { tokenAgeSec: 368.75, minMcap180s: 22.9129, relTrades180s: 63, marketCap: 24.2639, holdersExDust: 58, firstBlockBuySupplyPct: 26.0534, actTotalBnb30s: 2.7868, anchorTickIsBuy: 1, chg5Pct: 5.9, fallLegSec: 0 }],
  ];
  for (const [name, f] of mustReject) {
    assert.strictEqual(ev.evaluate(ast, f), false, `${name} 应被 firstBlockBuySupplyPct < 29 挡掉`);
    // 事故现场反证：只把 firstBlockBuySupplyPct 改回 28.9 → 其余 9 子句全过（说明确实是本子句挡住）
    assert.strictEqual(ev.evaluate(ast, { ...f, firstBlockBuySupplyPct: 28.9 }), true, `${name} 其余 9 子句应全过`);
  }
  for (const [name, f] of mustKeep) {
    assert.strictEqual(ev.evaluate(ast, f), true, `${name}（26% 档大赢家）必须保留`);
  }
});
check('D3 除 fallLegSec 外任意关键因子 null → fail-closed false', () => {
  for (const k of ['tokenAgeSec', 'minMcap180s', 'relTrades180s', 'marketCap', 'holdersExDust', 'firstBlockBuySupplyPct', 'actTotalBnb30s', 'anchorTickIsBuy', 'chg5Pct']) {
    assert.strictEqual(ev.evaluate(ast, { ...GOOD, [k]: null }), false, `${k}=null 必须为 false`);
  }
});

console.log('E. 两层同文与主包 P27 腿');
const L27 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 27);
check('E1 ★两层同文：注册表判据 ≡ 主包 P27 判据；无算术运算符；页面词法可解析', () => {
  assert.ok(L27, '主包缺少 P27');
  assert.strictEqual(L27.condition, ENTRY.condition);
  assert.ok(!/[+\-*/]/.test(L27.condition), '判据不得含算术运算符');
  assert.strictEqual(validatePack(PACK_DEFINITION).valid, true);
});
check('E2 腿形状：追加买腿数组末位（既有 23 腿位置 id 不漂移）/ pointType / first / cards 4 / signalGate', () => {
  assert.strictEqual(PACK_DEFINITION.buyLegs.length, 24);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 1], L27);
  assert.strictEqual(L27.action, 'buy');
  assert.strictEqual(L27.pointType, ID);
  assert.strictEqual(L27.buyPhase, 'first');
  assert.strictEqual(L27.maxExecutions, null);
  assert.strictEqual(L27.cards, 4);
  assert.deepStrictEqual(L27.signalGate, { maxTriggers: 1, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'] });
});
check('E3 ★红线 14（FA preFilter 区间并集不变）：P27 票龄下界 180s、无上界，开启后不降低既有 3s / 15s 并集下界', () => {
  const r27 = ConditionEvaluator.extractBuyRangeFromCondition(L27.condition);
  assert.deepStrictEqual(r27, { minAgeMinutes: 3 });
  const unionMin = (legs) => Math.min(...legs.map((l) => {
    const r = ConditionEvaluator.extractBuyRangeFromCondition(l.condition);
    return (r && r.minAgeMinutes != null) ? r.minAgeMinutes : -Infinity;
  }));
  const firstLegs = PACK_DEFINITION.buyLegs.filter((l) => l.buyPhase === 'first');
  const activeBase = firstLegs.filter((l) => !l.pointType || effectivePointTypeActive(null)[l.pointType]);
  const withHhr = [...activeBase, L27];
  assert.strictEqual(unionMin(withHhr), unionMin(activeBase), '含做市配置下 preFilter 下界不变（3s）');
  const noMmBase = activeBase.filter((l) => l.pointType !== 'market_maker_regular_pit');
  assert.strictEqual(unionMin([...noMmBase, L27]), unionMin(noMmBase), '关做市配置下 preFilter 下界不变（15s）');
});

console.log('F. 分类端到端');
check('F1 缺省未激活 → 同帧落 normal；实验级显式激活 → 归 high_hold_retail 且携带 10 键快照', () => {
  const f = { ...GOOD, marketCap: 14, currentVsLaunchPct: 120, actTotalBnb30s: 1.2, actTraders: 5 };
  assert.strictEqual(classifyPointType(f).type, 'normal');
  const effOn = { ...effectivePointTypeActive(null), [ID]: true };
  const r = classifyPointType(f, effOn);
  assert.strictEqual(r.type, ID);
  assert.deepStrictEqual(r.policy, ENTRY.policy);
  assert.strictEqual(r.snapshot.minMcap180s, 10);
  assert.strictEqual(r.snapshot.relTrades180s, 6);
  assert.strictEqual(r.snapshot.firstBlockBuySupplyPct, 28.99);
});
check('F2 真 FA 端到端：20 个散户在 180s 内持续把市值稳在 11~14B → 显式激活后分类为 high_hold_retail', () => {
  const fa = mkFA();
  const a = '0xhhr0000000000000000000000000000000000abcd';
  fa.registerToken(a, { createdAtMs: T0, totalSupply: 1e9, symbol: 'TROLL2', platform: 'flap' });
  // t=0..180s，20 个不同散户分批温和买入，价格从 1.1e-8 缓步站稳在 1.3e-8（mcap 11~13B）
  for (let i = 0; i < 20; i++) {
    fa.processTick(mkTick(a, {
      blk: 100 + i * 20, li: 1, ts: T0 + i * 9500,
      price: (1.1 + (i % 5) * 0.05) * 1e-8, bnb: 0.15, w: `0xretail${i}`,
    }), { emitFactors: false });
  }
  const f = fa.buildFactorMap(a, T0 + 19 * 9500);
  assert.ok(f.tokenAgeSec >= 180 && f.minMcap180s >= 11 && f.relTrades180s >= 6 && f.holdersExDust >= 15,
    JSON.stringify({ age: f.tokenAgeSec, minMc: f.minMcap180s, cnt: f.relTrades180s, h: f.holdersExDust, act30: f.actTotalBnb30s }));
  // 末笔价格 1.3e-8 > 前一笔 1.25e-8 → 近 5 秒在涨（chg5Pct > 0）→ 新子句放行；T317 续 真 FA 端到端
  assert.ok(f.chg5Pct > 0 && f.marketCap <= 16, JSON.stringify({ chg5: f.chg5Pct, mc: f.marketCap }));
  const effOn = { ...effectivePointTypeActive(null), [ID]: true };
  assert.strictEqual(classifyPointType(f, effOn).type, ID);
  assert.strictEqual(classifyPointType(f).type, 'normal');
});
check('F2b ★T317 续 真 FA 反例：同一张票若最后 5 秒价格在跌（末笔低于前一笔）→ 即便其余子句全过也不归本类型（落 normal）', () => {
  const fa = mkFA();
  const a = '0xhhr0000000000000000000000000000000000c0de';
  fa.registerToken(a, { createdAtMs: T0, totalSupply: 1e9, symbol: 'DROP', platform: 'flap' });
  for (let i = 0; i < 20; i++) {
    fa.processTick(mkTick(a, {
      blk: 200 + i * 20, li: 1, ts: T0 + i * 9500,
      price: (1.25 + (i % 5) * 0.05) * 1e-8, bnb: 0.15, w: `0xretail${i}`,
    }), { emitFactors: false });
  }
  // 站住之后来一笔买入、但价格比 5 秒前低（此刻仍在跌）：买单锚 ∧ 持仓站住不破 → 只差 chg5Pct 一条
  fa.processTick(mkTick(a, { blk: 700, li: 1, ts: T0 + 19 * 9500 + 2000, price: 1.2e-8, bnb: 0.15, w: '0xretail99' }), { emitFactors: false });
  const f = fa.buildFactorMap(a, T0 + 19 * 9500 + 2000);
  const othersOk = f.tokenAgeSec >= 180 && f.minMcap180s >= 11 && f.relTrades180s >= 6 && f.holdersExDust >= 15
    && f.marketCap <= 16 && f.actTotalBnb30s <= 4.5 && f.anchorTickIsBuy === 1;
  assert.ok(othersOk, JSON.stringify({ age: f.tokenAgeSec, minMc: f.minMcap180s, cnt: f.relTrades180s, h: f.holdersExDust, aBuy: f.anchorTickIsBuy }));
  assert.ok(f.chg5Pct < 0, `此刻应在跌，实得 chg5Pct=${f.chg5Pct}`);
  const effOn = { ...effectivePointTypeActive(null), [ID]: true };
  assert.strictEqual(classifyPointType(f, effOn).type, 'normal', '买点此刻在跌 → 不归本类型');
});
check('F2c ★T317 续三 真 FA 反例：首块被 30 钱包扫走 ~33% 总供应量 → 后面再站住 180s 且不跌也永久锁死不稀释、落 normal', () => {
  const fa = mkFA();
  const a = '0xhhr0000000000000000000000000000000000ffff';
  fa.registerToken(a, { createdAtMs: T0, totalSupply: 1e9, symbol: 'FB33', platform: 'fourmeme' });
  // 首块 blk=100：30 个钱包各买 1.1e7 token（合计 3.3e8 = 33% 总供应量），一口气把市值拉到 15B
  for (let i = 0; i < 30; i++) {
    fa.processTick(mkTick(a, {
      blk: 100, li: i + 1, ts: T0,
      price: (0.8 + i * 0.024) * 1e-8, bnb: 0.11, w: `0xbundle${i}`, platform: 'fourmeme',
    }), { emitFactors: false });
  }
  // 随后 185s 温和换手站住 15~17B（故意多放 15 笔后续买入，验证首块占比不被后续成交稀释）
  for (let i = 1; i <= 15; i++) {
    fa.processTick(mkTick(a, {
      blk: 110 + i * 20, li: 1, ts: T0 + i * 12500,
      price: (1.55 + (i % 4) * 0.04) * 1e-8, bnb: 0.12, w: `0xafter${i}`, platform: 'fourmeme',
    }), { emitFactors: false });
  }
  const f = fa.buildFactorMap(a, T0 + 15 * 12500);
  const othersOk = f.tokenAgeSec >= 180 && f.minMcap180s >= 10 && f.relTrades180s >= 6
    && f.marketCap <= 25 && f.holdersExDust >= 15 && f.actTotalBnb30s <= 4.5
    && f.anchorTickIsBuy === 1 && f.chg5Pct >= 0 && (f.fallLegSec === null || f.fallLegSec < 15);
  assert.ok(othersOk, JSON.stringify({ age: f.tokenAgeSec, minMc: f.minMcap180s, cnt: f.relTrades180s, mc: f.marketCap, h: f.holdersExDust, act30: f.actTotalBnb30s, chg5: f.chg5Pct, fl: f.fallLegSec }));
  assert.ok(f.firstBlockBuySupplyPct >= 29, `首块应锁死 ≥29%，实得 ${f.firstBlockBuySupplyPct}`);
  const effOn = { ...effectivePointTypeActive(null), [ID]: true };
  assert.strictEqual(classifyPointType(f, effOn).type, 'normal', '首块大买暴拉 → 永不归本类型');
  // 事故现场反证：只覆写 firstBlockBuySupplyPct=28.9 → 立刻归 high_hold_retail
  assert.strictEqual(classifyPointType({ ...f, firstBlockBuySupplyPct: 28.9 }, effOn).type, ID);
});

console.log('G. 前端短名表');
check('G1 experiment_token_returns.js POINT_TYPE_SHORT 含 high_hold_retail 且 ≤4 全角宽', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_token_returns.js'), 'utf8');
  const m = src.match(/high_hold_retail:\s*'([^']+)'/);
  assert.ok(m, 'POINT_TYPE_SHORT 缺少 high_hold_retail');
  assert.strictEqual(m[1], '高点站住');
  assert.ok(m[1].length <= 4);
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
