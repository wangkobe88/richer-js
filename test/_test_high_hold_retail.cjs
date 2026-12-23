#!/usr/bin/env node
'use strict';
// T317 「高点站住的散户票」（high_hold_retail）全套单测——零 DB 零网络
// 覆盖：
//   A. FA 滚动窗口地板键（minMcap180s / minCurVs180sPct / relTrades180s / minMcap300s / minCurVs300sPct；relTrades300s 已随死键清理删除）：
//      纯函数 windowFloorStats 真值表 / ★200 组随机序列暴力对拍（_dualWindowFloorStats ≡ 两次 windowFloorStats ≡ 独立参考实现）/
//      真 FA 端到端（未满窗 null、满 180s/300s 出值、窗内跌穿、尘/outlier 过滤、超 600s 裁剪后走 _relPriceTrendLastPruned 延续价）/
//      ★两阶段喂食（deferWallet）恰计一次 ≡ 直推 / 探针收键
//   B. 注册表条目：id / active:false / label / 判据全文 / policy（全豁免+塞单门）/ 版本 PT169 / assertPointTypesValid
//   C. ★排位锁：unfired_low_activity → high_hold_retail → normal；缺省有效阶梯不变（T315/T321 三类型已删）
//   D. 判据边界真值表 + null fail-closed + 样例形状正例与超上限/死尸/首块大买暴拉/捆绑块刷盘/零名单参与/接刀/此刻在跌反例（T317 续：chg5Pct >= 0；T317 续二：上限放回 25；T317 续三：firstBlockBuySupplyPct < 29 + 案源 4 票 & 26% 档 3 张大赢家真实 fire 帧回归；T317 续四：捆绑块扫筹 → 拿着不卖 → 小单托价 三条件子句真值表；
//      T317 续六：名单参与子句真值表 + 案源读数回归〔含同模板赢家被拒的如实留档〕）
//   E. ★★两层同文锁：注册表判据 ≡ 主包 P27 腿判据；不含算术运算符；页面词法可解析
//   F. 腿形状锁：priority 27 / 末位不漂移 / buyPhase:'first' / cards:4 / signalGate / ★红线 14（FA preFilter 区间并集不变）
//   G. 分类端到端：未激活落 normal / 实验级激活归 high_hold_retail / 不抢做市与持续上涨 / 真 FA 端到端 180s 站住命中 + 此刻在跌反例 + 首块扫货 ≥29% 反例（且验证不随后续成交稀释）
//   H. 收益页短名表 POINT_TYPE_SHORT 含本类型且宽度 ≤4 全角宽
//   I. ★T317 续四 捆绑块扫筹 → 拿着不卖 → 小单托价（PT168）：FA 两键 maxBlockBuyWallets / postSweepMedBlockBuyBnb——
//      纯函数 _sweepBlockStats 真值表（扫筹块选取 / 并列定序 / 中位数 / 与 Map 插入序无关）+ 真 FA 端到端（无尘埃门口径 + ★事故现场反证：
//      带 0.01B 尘埃门的块表会滤掉「小单」）+ ★两阶段喂食乱序回推 ≡ 直推 + ★★案源帧回归（10 张模板票 975 笔真实 ticks 逐笔转写喂真 FA
//      = 182 真重放读数；6 张亏/平票被子句拒、4 张同模板赢家放行；最近的亏票 0.0207 < 线 0.027 < 最近的赢家 0.0335）+ 分类端到端
//   J. ★T317 续六 名单参与（PT169）：真 FA 分类端到端——famous 名单钱包〔地址从名单文件机器读取、测试钩子注入〕买过才归本类型；
//      同一张票没有名单钱包买过 → 落 normal（事故现场反证=只覆写名单参与即归本类型）；聪明钱名单同样算参与
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const { POINT_TYPES, POINT_TYPE_VERSION, classifyPointType, assertPointTypesValid, effectivePointTypeActive } = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
const { validatePack } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));

const ID = 'high_hold_retail';
const LABEL = '高点站住的散户票：拉升后长时间不跌穿市值底线、非快拉接盘';
const COND = 'tokenAgeSec >= 180 AND minMcap180s >= 10 AND relTrades180s >= 6 '
  + 'AND marketCap <= 25 AND holdersExDust >= 15 AND (famousLifetimeBuyN >= 1 OR smartLifetimeBuyN >= 1) '
  + 'AND firstBlockBuySupplyPct < 29 '
  + 'AND (maxBlockBuyWallets < 15 OR maxBlockBuyCircPct < 50 '
  + 'OR postSweepMedBlockBuyBnb > 0.027 OR postSweepMedBlockBuyBnb IS NULL) '
  + 'AND actTotalBnb30s <= 4.5 AND anchorTickIsBuy == 1 AND chg5Pct >= 0 '
  + 'AND (fallLegSec < 15 OR fallLegSec IS NULL) AND riseLegAmplPct >= 7';
const NEW_FA_KEYS = ['minMcap180s', 'minCurVs180sPct', 'relTrades180s', 'minMcap300s', 'minCurVs300sPct'];
const SWEEP_KEYS = ['maxBlockBuyWallets', 'postSweepMedBlockBuyBnb']; // T317 续四（PT168）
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

// T317 续六：famous 名单钱包地址从名单文件机器读取（不手敲），经测试钩子注入模块级集合；用完还原「未加载」态
const FAMOUS_ROSTER = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'rosters', 'famous-copy-wallets.json'), 'utf8'));
const FAMOUS_W = String(FAMOUS_ROSTER.wallets[0]).toLowerCase();
const withFamous = (fn) => { FA.setFamousCopyWalletsForTest(new Set([FAMOUS_W])); try { return fn(); } finally { FA.setFamousCopyWalletsForTest(null); } };
const W = FA.windowFloorStats;
const DW = FA._dualWindowFloorStats;

console.log('A. FA 滚动窗口地板键（relTrades300s 已删）');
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
check('A5 探针收键：getFactorKeys() 含全部 5 个新键 + T317 续四两键', () => {
  const keys = mkFA().getFactorKeys();
  for (const k of [...NEW_FA_KEYS, ...SWEEP_KEYS]) assert.ok(keys.has(k), `缺少键 ${k}`);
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
  });
}
check('A9 ★两阶段喂食（deferWallet）：价格段先喂、钱包段乱序回推 → 5 键与直推逐位全等（恰计一次）', () => {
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
  assert.deepStrictEqual(ENTRY.policy, {
    factorCheckArms: 'skip',
    factorCheckArmActivate: ['high_hold_peak_dry', 'high_hold_long_gap', 'high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_thin_roundtrip', 'high_hold_thin_turnover', 'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'high_hold_anchor_whale_buy', 'high_hold_net_buy_negative', 'high_hold_sybil_cluster_overhang', 'high_hold_burst_wave_sell_heavy', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low'],
    actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly',
  });
});
check('B2 版本 PT175（PT169=本臂名单参与子句；PT171=T319 续二 mm_early_confirm；PT175=删 T315/T321 休眠类型）+ assertPointTypesValid 过 FA 真键集', () => {
  assert.strictEqual(POINT_TYPE_VERSION, 'PT320');
  assertPointTypesValid([...mkFA().getFactorKeys()]);
});

console.log('C. 排位锁');
check('B3 因子门 FP173；high_hold_peak_dry 阈值 15（P-20261222-0400-hhr-peak-dry-rel15：恰线 15 拦 / 16 放）；policy 激活清单不变', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP173');
  assert.strictEqual(FP.HIGH_HOLD_PEAK_DRY_MAX_REL_TRADES_60S, 15);
  assert.strictEqual(FP.armHighHoldPeakDry({ postPeakLiqPct: 8, athVsLaunchPct: 100, relTrades60s: 15 }).hit, true);
  assert.strictEqual(FP.armHighHoldPeakDry({ postPeakLiqPct: 8, athVsLaunchPct: 100, relTrades60s: 16 }).hit, false);
  assert.strictEqual(FP.armHighHoldPeakDry({ postPeakLiqPct: 8, athVsLaunchPct: 100, relTrades60s: null }).hit, false);
  assert.strictEqual(FP.armHighHoldPeakDry({ postPeakLiqPct: 8, athVsLaunchPct: 100, relTrades60s: NaN }).hit, false);
  assert.ok(ENTRY.policy.factorCheckArmActivate.includes('high_hold_peak_dry'));
  assert.strictEqual(ENTRY.policy.factorCheckArmActivate.length, 19);
});

check('C1 排位：mm_early_confirm（T319 续二）→ unfired_low_activity → high_hold_retail → normal（T315/T321 三类型已删）', () => {
  const ids = POINT_TYPES.map((t) => t.id);
  const idx = ids.indexOf(ID);
  assert.strictEqual(ids[idx - 1], 'unfired_low_activity');
  assert.strictEqual(ids[idx - 2], 'market_maker_late_pit');
  assert.strictEqual(ids[idx - 3], 'late_pit_shakeout_reclaim');
  assert.strictEqual(ids[idx - 4], 'mm_early_confirm');
  assert.strictEqual(ids[idx + 1], 'epr_sellpoint');
  assert.strictEqual(ids[idx + 2], 'epr_sellpoint_broad');
  assert.strictEqual(ids[idx + 3], 'early_pullback_hold_refined');
  assert.strictEqual(ids[idx + 4], 'early_sell_absorption_rebound');
  assert.strictEqual(ids[idx + 5], 'normal');
  assert.strictEqual(ids[ids.length - (1)], 'normal');
  assert.strictEqual(POINT_TYPES.length, 28); // T429 + T447 + 卖点早买/famous/peakcap/effective_buy/mm_absorption/void（不影响本类型相对排位）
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
  holdersExDust: 15, famousLifetimeBuyN: 2, smartLifetimeBuyN: 0, firstBlockBuySupplyPct: 28.99,
  maxBlockBuyWallets: 0, maxBlockBuyCircPct: 0, postSweepMedBlockBuyBnb: null,
  actTotalBnb30s: 4.5,
  anchorTickIsBuy: 1, chg5Pct: 0, fallLegSec: 14.9, riseLegAmplPct: 7,
};
check('D1 全线恰过（含 fallLegSec=0 / null、chg5Pct=0 持平、firstBlockBuySupplyPct=0 / 28.99）→ true', () => {
  assert.strictEqual(ev.evaluate(ast, GOOD), true);
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, fallLegSec: 0 }), true);
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, fallLegSec: null }), true);
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, firstBlockBuySupplyPct: 0 }), true);
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, chg5Pct: 0 }), true, '近 5 秒持平=不跌，放行');
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, chg5Pct: 12.5, marketCap: 15.9 }), true, '慢涨/急涨都放行（不封上涨动量）');
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, riseLegAmplPct: 6.99 }), false, '上涨腿振幅 <7% 不归本类型');
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, riseLegAmplPct: null }), false, '上涨腿振幅缺失/null 不归本类型');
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
    ['★买点前无 famous ∧ 无聪明钱参与（T317 续六）', { famousLifetimeBuyN: 0, smartLifetimeBuyN: 0 }],
    ['首块买入占总供应量恰线 29%（T317 续三 strict < 29）', { firstBlockBuySupplyPct: 29 }],
    ['首块买入占总供应量 29.65%（Wojak 档）', { firstBlockBuySupplyPct: 29.65 }],
    ['首块买入占总供应量 38.86%（30 钱包同块扫货档）', { firstBlockBuySupplyPct: 38.86 }],
    ['近 30s 成交 >4.5B（爆量脉冲接盘）', { actTotalBnb30s: 4.51 }],
    ['最新一笔是卖出', { anchorTickIsBuy: 0 }],
    ['买点此刻仍在跌（哪怕只跌 0.01%——T317 续）', { chg5Pct: -0.01 }],
    ['买点此刻微跌 −0.9%', { chg5Pct: -0.9 }],
    ['买点此刻急跌 −8%', { chg5Pct: -8 }],
    ['持续下跌腿 >=15s', { fallLegSec: 15 }],
    ['当前上涨腿振幅不足 7%', { riseLegAmplPct: 6.99 }],
    ['★捆绑块刷盘三条件同时成立（T317 续四：20 钱包块 ∧ 块钱包持仓 88% ∧ 块后每块买中位 0.01B）', { maxBlockBuyWallets: 20, maxBlockBuyCircPct: 88, postSweepMedBlockBuyBnb: 0.01 }],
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
    // （续六起显式给 famousLifetimeBuyN=1：本条只测首块子句；名单参与子句见 D5）
    assert.strictEqual(ev.evaluate(ast, { ...f, famousLifetimeBuyN: 1, riseLegAmplPct: 10 }), false, `${name} 应被 firstBlockBuySupplyPct < 29 挡掉`);
    // 事故现场反证：只把 firstBlockBuySupplyPct 改回 28.9 → 其余 9 子句全过（说明确实是本子句挡住）
    assert.strictEqual(ev.evaluate(ast, { ...f, famousLifetimeBuyN: 1, riseLegAmplPct: 10, firstBlockBuySupplyPct: 28.9 }), true, `${name} 其余子句应全过`);
  }
  for (const [name, f] of mustKeep) {
    assert.strictEqual(ev.evaluate(ast, { ...f, famousLifetimeBuyN: 1, riseLegAmplPct: 10 }), true, `${name}（26% 档大赢家）必须保留`);
  }
});
check('D3 除 fallLegSec 外任意关键因子 null → fail-closed false', () => {
  for (const k of ['tokenAgeSec', 'minMcap180s', 'relTrades180s', 'marketCap', 'holdersExDust', 'famousLifetimeBuyN', 'firstBlockBuySupplyPct', 'actTotalBnb30s', 'anchorTickIsBuy', 'chg5Pct', 'riseLegAmplPct']) {
    assert.strictEqual(ev.evaluate(ast, { ...GOOD, [k]: null }), false, `${k}=null 必须为 false`);
  }
});

console.log('D4. ★T317 续四 捆绑块扫筹 → 拿着不卖 → 小单托价 子句（三条同时成立才拒；其余子句用 GOOD 全过）');
const CLAUSE = '(maxBlockBuyWallets < 15 OR maxBlockBuyCircPct < 50 OR postSweepMedBlockBuyBnb > 0.027 OR postSweepMedBlockBuyBnb IS NULL)';
const clauseAst = ev.parseCondition('tokenAgeSec >= 180 AND ' + CLAUSE);
const SWEEP = { maxBlockBuyWallets: 20, maxBlockBuyCircPct: 88, postSweepMedBlockBuyBnb: 0.01 }; // 币安英雄 / GOAT / 宝贝狗 / 团结 形状
check('D4a 判据里含本子句原文（两层同文的前提），三条同时成立 → 整条 false', () => {
  assert.ok(COND.includes(CLAUSE), '判据缺子句');
  assert.strictEqual(ev.evaluate(clauseAst, { ...GOOD, ...SWEEP }), false);
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, ...SWEEP }), false);
});
check('D4b 三条各自单独成立都不拒（缺一不可）：只缺扫筹块 / 只缺持仓 / 托价单不小', () => {
  assert.strictEqual(ev.evaluate(clauseAst, { ...GOOD, ...SWEEP, maxBlockBuyWallets: 14 }), true, '只缺扫筹块（<15 钱包）');
  assert.strictEqual(ev.evaluate(clauseAst, { ...GOOD, ...SWEEP, maxBlockBuyCircPct: 49.9 }), true, '只缺持仓（<50%）');
  assert.strictEqual(ev.evaluate(clauseAst, { ...GOOD, ...SWEEP, postSweepMedBlockBuyBnb: 0.0271 }), true, '托价单不小（>0.027）');
});
check('D4c 三条线的恰线：钱包 14 拒不了 / 15 可拒；持仓 49.9 拒不了 / 50 可拒；中位 0.027 可拒 / 0.0271 拒不了（strict >）', () => {
  for (const [patch, want] of [[{ maxBlockBuyWallets: 14 }, true], [{ maxBlockBuyWallets: 15 }, false],
    [{ maxBlockBuyCircPct: 49.9 }, true], [{ maxBlockBuyCircPct: 50 }, false],
    [{ postSweepMedBlockBuyBnb: 0.0269 }, false], [{ postSweepMedBlockBuyBnb: 0.027 }, false], [{ postSweepMedBlockBuyBnb: 0.0271 }, true]]) {
    assert.strictEqual(ev.evaluate(clauseAst, { ...GOOD, ...SWEEP, ...patch }), want, JSON.stringify(patch));
  }
});
check('D4d 缺证据方向：块后无买入块（中位 null）→ 不拒（IS NULL 臂）；没有买入块（钱包 0 / 持仓 0）→ 不拒；中位已是小单而另两键缺席 → 拒（fail-closed）', () => {
  assert.strictEqual(ev.evaluate(clauseAst, { ...GOOD, ...SWEEP, postSweepMedBlockBuyBnb: null }), true, '中位 null=之后无买入块，IS NULL 臂放行');
  assert.strictEqual(ev.evaluate(clauseAst, { ...GOOD, maxBlockBuyWallets: 0, maxBlockBuyCircPct: 0, postSweepMedBlockBuyBnb: null }), true);
  assert.strictEqual(ev.evaluate(clauseAst, { ...GOOD, maxBlockBuyWallets: null, maxBlockBuyCircPct: null, postSweepMedBlockBuyBnb: null }), true, '中位 null 恒放行，不看另两键');
  assert.strictEqual(ev.evaluate(clauseAst, { ...GOOD, maxBlockBuyWallets: null, maxBlockBuyCircPct: 88, postSweepMedBlockBuyBnb: 0.01 }), false, '钱包数缺席 + 小单 → 拒');
  assert.strictEqual(ev.evaluate(clauseAst, { ...GOOD, maxBlockBuyWallets: 20, maxBlockBuyCircPct: null, postSweepMedBlockBuyBnb: 0.01 }), false, '持仓缺席 + 小单 → 拒');
});
check('D4e ★案源读数回归（182 真 FA 重放值）：用户点名的 4 张全拒；同模板赢家扭羊歌 / GOAT(w4) / BNB DOG / 何一羊来 全留', () => {
  const reject = [
    ['币安英雄', { maxBlockBuyWallets: 35, maxBlockBuyCircPct: 88.9, postSweepMedBlockBuyBnb: 0.0207 }],
    ['GOAT', { maxBlockBuyWallets: 33, maxBlockBuyCircPct: 90.1, postSweepMedBlockBuyBnb: 0.007 }],
    ['宝贝狗', { maxBlockBuyWallets: 20, maxBlockBuyCircPct: 55.2, postSweepMedBlockBuyBnb: 0.0099 }],
    ['团结', { maxBlockBuyWallets: 20, maxBlockBuyCircPct: 88.9, postSweepMedBlockBuyBnb: 0.0078 }],
    ['加密领头羊（首块版）', { maxBlockBuyWallets: 30, maxBlockBuyCircPct: 88.3, postSweepMedBlockBuyBnb: 0.0189 }],
    ['万众一心（首块版）', { maxBlockBuyWallets: 15, maxBlockBuyCircPct: 85.7, postSweepMedBlockBuyBnb: 0.0199 }],
  ];
  const keep = [
    ['扭羊歌 +125.5%', { maxBlockBuyWallets: 30, maxBlockBuyCircPct: 83, postSweepMedBlockBuyBnb: 0.064 }],
    ['GOAT(w4) +53.6%', { maxBlockBuyWallets: 30, maxBlockBuyCircPct: 79.7, postSweepMedBlockBuyBnb: 0.1177 }],
    ['BNB DOG +24.8%（离线最近的赢家）', { maxBlockBuyWallets: 30, maxBlockBuyCircPct: 87.6, postSweepMedBlockBuyBnb: 0.0335 }],
    ['何一羊来 +17.1%', { maxBlockBuyWallets: 30, maxBlockBuyCircPct: 93, postSweepMedBlockBuyBnb: 0.0639 }],
  ];
  for (const [name, f] of reject) assert.strictEqual(ev.evaluate(clauseAst, { ...GOOD, ...f }), false, `${name} 应被拒`);
  for (const [name, f] of keep) assert.strictEqual(ev.evaluate(clauseAst, { ...GOOD, ...f }), true, `${name} 必须放行`);
  // 线落在数据空档里：被拒的最高中位 < 0.027 < 放行的最低中位
  const rMax = Math.max(...reject.map(([, f]) => f.postSweepMedBlockBuyBnb)), kMin = Math.min(...keep.map(([, f]) => f.postSweepMedBlockBuyBnb));
  assert.ok(rMax < 0.027 && 0.027 < kMin, `空档破坏：拒 ${rMax} / 留 ${kMin}`);
});

console.log('D5. ★T317 续六 名单参与子句（PT169：买点前 famous 名单或聪明钱名单至少一个钱包买过；其余子句用 GOOD 全过）');
const PART = '(famousLifetimeBuyN >= 1 OR smartLifetimeBuyN >= 1)';
const partAst = ev.parseCondition('tokenAgeSec >= 180 AND ' + PART);
const ZERO = { famousLifetimeBuyN: 0, smartLifetimeBuyN: 0 };
check('D5a 判据含子句原文；零参与 → 整条 false；只有 famous / 只有 smart / 两者都有 → 子句 true、整条 true', () => {
  assert.ok(COND.includes(PART), '判据缺名单参与子句');
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, ...ZERO }), false);
  for (const part of [{ famousLifetimeBuyN: 1, smartLifetimeBuyN: 0 }, { famousLifetimeBuyN: 0, smartLifetimeBuyN: 1 }, { famousLifetimeBuyN: 3, smartLifetimeBuyN: 2 }]) {
    assert.strictEqual(ev.evaluate(partAst, { ...GOOD, ...part }), true, JSON.stringify(part));
    assert.strictEqual(ev.evaluate(ast, { ...GOOD, ...part }), true, JSON.stringify(part));
  }
});
check('D5b 与首块 / 捆绑块子句互不替代：名单参与了仍受首块、捆绑块子句约束', () => {
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, ...ZERO, famousLifetimeBuyN: 1, firstBlockBuySupplyPct: 29 }), false, '名单参与了但首块 ≥29% 仍拒');
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, ...ZERO, smartLifetimeBuyN: 1, maxBlockBuyWallets: 20, maxBlockBuyCircPct: 88, postSweepMedBlockBuyBnb: 0.01 }), false, '名单参与了但捆绑块三条件成立仍拒');
});
check('D5c 缺证据方向：两键都 null → 拒（两名单都未加载=两键恒 0=恒拒 fail-closed）；任一键缺席而另一键 >=1 → 过', () => {
  assert.strictEqual(ev.evaluate(partAst, { ...GOOD, famousLifetimeBuyN: null, smartLifetimeBuyN: null }), false);
  assert.strictEqual(ev.evaluate(partAst, { ...GOOD, famousLifetimeBuyN: null, smartLifetimeBuyN: 1 }), true);
  assert.strictEqual(ev.evaluate(partAst, { ...GOOD, famousLifetimeBuyN: 1, smartLifetimeBuyN: null }), true);
});
check('D5d ★案源读数回归（182 引擎 fire 帧）：danking / PQSH（0/0，用户点名「活跃度非常低、作弊币」）被拒；呵呵（7/5）/ 福气（6/4）子句放行；同为零参与的扭羊歌 / 狗自拉 / SEAL 也被拒=用户知情接受的代价', () => {
  const rej = [
    ['danking −37.5%', { tokenAgeSec: 427.4, minMcap180s: 10.2522, relTrades180s: 26, marketCap: 10.9504, holdersExDust: 21, firstBlockBuySupplyPct: 17.0218, maxBlockBuyWallets: 10, maxBlockBuyCircPct: 0, postSweepMedBlockBuyBnb: 0.0197, actTotalBnb30s: 0.0588, anchorTickIsBuy: 1, chg5Pct: 0.27, fallLegSec: 0, ...ZERO }],
    ['PQSH −38.7%', { tokenAgeSec: 346.25, minMcap180s: 10.0271, relTrades180s: 16, marketCap: 12.5493, holdersExDust: 16, firstBlockBuySupplyPct: 20.1804, maxBlockBuyWallets: 5, maxBlockBuyCircPct: 0, postSweepMedBlockBuyBnb: 0.1559, actTotalBnb30s: 0.195, anchorTickIsBuy: 1, chg5Pct: 0.18, fallLegSec: 0, ...ZERO }],
    ['扭羊歌 +125.5%（同模板赢家、零参与）', { tokenAgeSec: 298, minMcap180s: 10.2, relTrades180s: 83, marketCap: 19.5, holdersExDust: 44, firstBlockBuySupplyPct: 0.0751, maxBlockBuyWallets: 30, maxBlockBuyCircPct: 83, postSweepMedBlockBuyBnb: 0.064, actTotalBnb30s: 0.63, anchorTickIsBuy: 1, chg5Pct: 5, fallLegSec: 0, ...ZERO }],
    ['狗自拉 +192%（零参与）', { tokenAgeSec: 237.65, minMcap180s: 10.1804, relTrades180s: 23, marketCap: 11.0758, holdersExDust: 15, firstBlockBuySupplyPct: 26.3711, actTotalBnb30s: 0.7167, anchorTickIsBuy: 1, chg5Pct: 5.73, fallLegSec: 0, ...ZERO }],
    ['SEAL +119%（零参与）', { tokenAgeSec: 368.75, minMcap180s: 22.9129, relTrades180s: 63, marketCap: 24.2639, holdersExDust: 58, firstBlockBuySupplyPct: 26.0534, actTotalBnb30s: 2.7868, anchorTickIsBuy: 1, chg5Pct: 5.9, fallLegSec: 0, ...ZERO }],
  ];
  const keep = [
    ['呵呵 −38.9%（7 famous / 5 smart）', { famousLifetimeBuyN: 7, smartLifetimeBuyN: 5 }],
    ['福气 −41.2%（6 / 4）', { famousLifetimeBuyN: 6, smartLifetimeBuyN: 4 }],
    ['暴力雪球 +136%（1 / 3）', { famousLifetimeBuyN: 1, smartLifetimeBuyN: 3 }],
  ];
  for (const [name, f] of rej) {
    assert.strictEqual(ev.evaluate(ast, { riseLegAmplPct: 10, ...f }), false, `${name} 应被名单参与子句拒`);
    // 事故现场反证：只补上名单参与 → 其余子句全过（说明确实是本子句挡住）
    assert.strictEqual(ev.evaluate(ast, { riseLegAmplPct: 10, ...f, famousLifetimeBuyN: 1 }), true, `${name} 其余子句应全过`);
  }
  for (const [name, f] of keep) assert.strictEqual(ev.evaluate(partAst, { ...GOOD, ...f }), true, `${name} 子句放行`);
  // 如实留档：最差 25 名里零参与只有 3 张——本子句不解决那 22 张有参与的亏票
  assert.strictEqual(rej.length, 5);
  assert.strictEqual(keep.length, 3);
});

console.log('E. 两层同文与主包 P27 腿');
const L27 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 27);
check('E1 ★两层同文：注册表判据 ≡ 主包 P27 判据；无算术运算符；页面词法可解析', () => {
  assert.ok(L27, '主包缺少 P27');
  assert.strictEqual(L27.condition, ENTRY.condition);
  assert.ok(!/[+\-*/]/.test(L27.condition), '判据不得含算术运算符');
  assert.strictEqual(validatePack(PACK_DEFINITION).valid, true);
});
check('E2 腿形状：买腿 22 条（旧 20 条序不变 + 末位追加 P30 epr_sellpoint / P30b epr_sellpoint_broad）/ pointType / first / cards 4 / signalGate', () => {
  assert.strictEqual(PACK_DEFINITION.buyLegs.length, 22);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 18], L27);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 17].priority, 29);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 16].priority, 31);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 15].priority, 32);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 14].priority, 21);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 13].priority, 24);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 12].priority, 25);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 11].priority, 33);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 10].priority, 34);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 9].priority, 28);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 8].priority, 35);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 7].priority, 36);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 6].priority, 37);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 5].priority, 38);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 4].priority, 39);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 3].priority, 40);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 2].priority, 30);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 2].pointType, 'epr_sellpoint');
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 1].priority, 30);
  assert.strictEqual(PACK_DEFINITION.buyLegs[PACK_DEFINITION.buyLegs.length - 1].pointType, 'epr_sellpoint_broad');
  assert.strictEqual(L27.action, 'buy');
  assert.strictEqual(L27.pointType, ID);
  assert.strictEqual(L27.buyPhase, 'first');
  assert.strictEqual(L27.maxExecutions, null);
  assert.strictEqual(L27.cards, 4);
  assert.deepStrictEqual(L27.signalGate, { maxTriggers: 3, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 30 });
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
  assert.strictEqual(r.snapshot.maxBlockBuyWallets, 0);
});
check('F2 真 FA 端到端：20 个散户（其中 1 个是 famous 名单钱包）在 180s 内持续把市值稳在 11~14B → 显式激活后分类为 high_hold_retail', () => withFamous(() => {
  const fa = mkFA();
  const a = '0xhhr0000000000000000000000000000000000abcd';
  fa.registerToken(a, { createdAtMs: T0, totalSupply: 1e9, symbol: 'TROLL2', platform: 'flap' });
  // t=0..180s，20 个不同散户分批温和买入，价格从 1.1e-8 缓步站稳在 1.3e-8（mcap 11~13B）
  for (let i = 0; i < 20; i++) {
    fa.processTick(mkTick(a, {
      blk: 100 + i * 20, li: 1, ts: T0 + i * 9500,
      price: (1.1 + (i % 5) * 0.05) * 1e-8, bnb: 0.15, w: i === 7 ? FAMOUS_W : `0xretail${i}`, // 续六：第 8 个买家换成 famous 名单钱包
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
}));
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
  // 事故现场反证（续六起判据多了名单参与子句——这张票的 30 个买家都不是名单钱包，所以分两步证）：
  // ① 只补上名单参与（famousLifetimeBuyN=1）→ 仍落 normal（说明确实是首块子句在挡，不是名单参与子句）
  assert.strictEqual(classifyPointType({ ...f, famousLifetimeBuyN: 1 }, effOn).type, 'normal', '名单参与了也挡住=首块子句在起作用');
  // ② 再把 firstBlockBuySupplyPct 覆写成 28.9 → 立刻归 high_hold_retail（首块子句是最后一个为假的合取项）
  assert.strictEqual(classifyPointType({ ...f, famousLifetimeBuyN: 1, firstBlockBuySupplyPct: 28.9 }, effOn).type, ID);
});

console.log('G. 前端短名表');
check('G1 experiment_token_returns.js POINT_TYPE_SHORT 含 high_hold_retail 且 ≤4 全角宽', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_token_returns.js'), 'utf8');
  const m = src.match(/high_hold_retail:\s*'([^']+)'/);
  assert.ok(m, 'POINT_TYPE_SHORT 缺少 high_hold_retail');
  assert.strictEqual(m[1], '高点站住');
  assert.ok(m[1].length <= 4);
});

console.log('I. ★T317 续四 捆绑块扫筹 → 拿着不卖 → 小单托价：FA 两键（PT168）');
const SB = FA.sweepBlockStats;
const buildMaps = (spec) => {
  const w = new Map(), b = new Map();
  for (const [bn, ws, bnb] of spec) { if (ws) w.set(bn, new Set(ws)); if (bnb != null) b.set(bn, bnb); }
  return [w, b];
};
const RES = (maxWallets, sweepBlk, postBlkN, med) => ({ maxWallets, sweepBlk, postBlkN, medPostBuyBnb: med });
check('I1 纯函数真值表：空表 / 单块 / 扫筹块=钱包数最多的块（不是买入额最大的块）/ 中位取升序第 floor(n/2) 个 / 之后无买入块 null / 零额块不计', () => {
  assert.strictEqual(typeof SB, 'function');
  assert.deepStrictEqual(SB(new Map(), new Map()), RES(0, null, 0, null));
  assert.deepStrictEqual(SB(...buildMaps([[100, ['a', 'b', 'c'], 1.2]])), RES(3, 100, 0, null));
  // 块 102 买入额最大（3.0）但只有 2 个钱包 → 扫筹块是 4 钱包的块 101；之后两块 [3.0, 0.01] 升序第 1 个 = 3.0（上中位）
  assert.deepStrictEqual(SB(...buildMaps([[100, ['a'], 0.05], [101, ['a', 'b', 'c', 'd'], 2.0], [102, ['e', 'f'], 3.0], [103, ['g'], 0.01]])), RES(4, 101, 2, 3));
  // 奇数个：5 块 → 升序第 2 个 = 0.03；买入额为 0 的块不计
  assert.deepStrictEqual(SB(...buildMaps([[50, ['a', 'b'], 2.0], [51, ['c'], 0.01], [52, ['c'], 0.02], [53, ['c'], 0.03], [54, ['c'], 0.2], [55, ['c'], 0.5], [56, ['c'], 0]])), RES(2, 50, 5, 0.03));
});
check('I2 纯函数并列定序（与 Map 插入序无关）：钱包数并列取买入额大者；买入额也并列取块号小者；倒序插入结果逐位相同', () => {
  const a = buildMaps([[100, ['a', 'b'], 1.0], [105, ['c', 'd'], 2.0], [110, ['e'], 0.3]]);
  const b = buildMaps([[110, ['e'], 0.3], [105, ['c', 'd'], 2.0], [100, ['a', 'b'], 1.0]]);
  assert.deepStrictEqual(SB(...a), RES(2, 105, 1, 0.3));
  assert.deepStrictEqual(SB(...b), RES(2, 105, 1, 0.3));
  const c = buildMaps([[100, ['a', 'b'], 1.0], [105, ['c', 'd'], 1.0], [110, ['e'], 0.3]]);
  const d = buildMaps([[110, ['e'], 0.3], [105, ['c', 'd'], 1.0], [100, ['a', 'b'], 1.0]]);
  assert.deepStrictEqual(SB(...c), RES(2, 100, 2, 1.0));
  assert.deepStrictEqual(SB(...d), RES(2, 100, 2, 1.0));
});
check('I3 ★暴力对拍：200 组随机块表 × 4 种插入序 ≡ 独立参考实现（钱包数最多 → 买入额大 → 块号小；之后各块买入额上中位）', () => {
  let seed = 20261215;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const ref = (blocks) => {
    if (!blocks.length) return RES(0, null, 0, null);
    const best = [...blocks].sort((x, y) => y.ws.length - x.ws.length || y.bnb - x.bnb || x.bn - y.bn)[0];
    const post = blocks.filter((x) => x.bn > best.bn && x.bnb > 0).map((x) => x.bnb).sort((x, y) => x - y);
    return RES(best.ws.length, best.bn, post.length, post.length ? parseFloat(post[Math.floor(post.length / 2)].toFixed(4)) : null);
  };
  const mapsOf = (blocks) => {
    const w = new Map(), b = new Map();
    for (const x of blocks) { w.set(x.bn, new Set(x.ws)); b.set(x.bn, x.bnb); }
    return [w, b];
  };
  const shuffle = (arr) => { const a = [...arr]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  for (let t = 0; t < 200; t++) {
    const nb = 1 + Math.floor(rnd() * 30);
    const blocks = [];
    for (let i = 0; i < nb; i++) {
      const nw = 1 + Math.floor(rnd() * (rnd() < 0.15 ? 6 : 3)); // 钱包表里的块至少 1 个钱包（与 _blockBuyWalletsAll 同语义）
      blocks.push({ bn: 100 + Math.floor(rnd() * 40), ws: Array.from({ length: nw }, (_, k) => 'w' + k), bnb: Math.round(rnd() * 400) / 100 });
    }
    // 同块号合并（Map 语义：后写覆盖 → 这里避免同块号，保证参考实现与 Map 一一对应）
    const seen = new Set(); const uniq = blocks.filter((x) => (seen.has(x.bn) ? false : (seen.add(x.bn), true)));
    uniq.sort((x, y) => x.bn - y.bn);
    const want = ref(uniq);
    for (const order of [uniq, [...uniq].reverse(), shuffle(uniq), shuffle(uniq)]) {
      assert.deepStrictEqual(SB(...mapsOf(order)), want, `trial=${t}`);
    }
  }
});
{
  // 真 FA：扫筹块 15 钱包各买 0.15B；之后每块 3 笔 0.008B 的小单（<0.01B）
  const T1 = 1700000000000;
  const A = '0xhhr0000000000000000000000000000000000eeee';
  const mk = (a, r) => ({ token_address: a, trade_type: 'buy', trader_address: r.w, sender_address: r.w, price_bnb: 2e-8,
    bnb_amount: r.bnb, token_amount: r.bnb / 2e-8, block_number: r.blk, log_index: r.li, timestamp: T1 + r.ms, tx_hash: `0x${r.blk}_${r.li}_${r.ms}`, platform: 'flap' });
  const rows = [];
  for (let i = 0; i < 15; i++) rows.push({ blk: 100, li: i + 1, ms: 0, w: `0xcrew${i}`, bnb: 0.15 });
  let k = 0;
  for (let b = 101; b <= 106; b++) for (let j = 0; j < 3; j++) rows.push({ blk: b, li: j + 1, ms: (b - 100) * 1000, w: `0xretail${k++ % 9}`, bnb: 0.008 });
  const sweepRows = rows.filter((r) => r.blk === 100);
  check('I4 真 FA 端到端：扫筹块 15 钱包 → maxBlockBuyWallets=15；之后 6 块每块 3×0.008B → 块后每块买入中位=0.024（四位小数）', () => {
    const fa = mkFA();
    fa.registerToken(A, { createdAtMs: T1, totalSupply: 1e9, symbol: 'SW', platform: 'flap' });
    for (const r of rows) fa.processTick(mk(A, r), { emitFactors: false });
    const f = fa.buildFactorMap(A, T1 + 7000);
    assert.strictEqual(f.maxBlockBuyWallets, 15);
    assert.strictEqual(f.postSweepMedBlockBuyBnb, 0.024);
    assert.strictEqual(f.maxBlockBuyCircPct >= 50, true, '扫筹块钱包持仓占流通应 >=50');
  });
  check('I5 ★事故现场反证：「小单」口径——带 0.01B 尘埃门的 _buyBlocks 块表里扫筹块之后一块都没有（0.008B 全被滤掉），用它算中位数=null；本案新表 _blockBuyBnbAll 6 块俱全', () => {
    const fa = mkFA();
    fa.registerToken(A, { createdAtMs: T1, totalSupply: 1e9, symbol: 'SW', platform: 'flap' });
    for (const r of rows) fa.processTick(mk(A, r), { emitFactors: false });
    const st = fa._states.get(A);
    const postDusted = [...st._buyBlocks.keys()].filter((bn) => bn > 100);
    assert.deepStrictEqual(postDusted, [], '0.01B 尘埃门块表不应含 0.008B 的块');
    assert.strictEqual(SB(st._blockBuyWalletsAll, st._buyBlocks ? new Map([...st._buyBlocks].map(([bn, e]) => [bn, e.bnb])) : new Map()).medPostBuyBnb, null, '用带尘埃门的块表 → 中位数缺证据');
    const postAll = [...st._blockBuyBnbAll.keys()].filter((bn) => bn > 100);
    assert.strictEqual(postAll.length, 6);
  });
  check('I6 ★两阶段喂食（deferWallet）：价格段先喂、钱包段倒序回推 → 两键 + 持仓键与直推逐位相同（恰计一次、乱序收敛）', () => {
    const dFA = mkFA(), defFA = mkFA();
    const A1 = A + '1', A2 = A + '2';
    dFA.registerToken(A1, { createdAtMs: T1, totalSupply: 1e9, symbol: 'D', platform: 'flap' });
    defFA.registerToken(A2, { createdAtMs: T1, totalSupply: 1e9, symbol: 'E', platform: 'flap' });
    const buf = [];
    for (const r of rows) {
      dFA.processTick(mk(A1, r), { emitFactors: false });
      const res = defFA.processTick(mk(A2, { ...r, w: '0xrouter' }), { emitFactors: false, deferWallet: true });
      buf.push({ ...mk(A2, r), price_accepted: res.priceAccepted });
    }
    for (const t of buf.reverse()) defFA.applyWalletTick(t);
    const f1 = dFA.buildFactorMap(A1, T1 + 7000), f2 = defFA.buildFactorMap(A2, T1 + 7000);
    for (const key of [...SWEEP_KEYS, 'maxBlockBuyCircPct']) assert.strictEqual(f2[key], f1[key], `${key}: defer=${f2[key]} direct=${f1[key]}`);
    assert.strictEqual(f2.maxBlockBuyWallets, 15);
    assert.strictEqual(f2.postSweepMedBlockBuyBnb, 0.024);
  });
  check('I7 非单调（「推迟不是剔除」语义）：之后无买入块 null → 1 块小单 0.024 → 来一块 0.3B 大单变 0.3 → 再来一块小单回 0.024', () => {
    const fa = mkFA();
    fa.registerToken(A, { createdAtMs: T1, totalSupply: 1e9, symbol: 'SW', platform: 'flap' });
    for (const r of sweepRows) fa.processTick(mk(A, r), { emitFactors: false });
    assert.strictEqual(fa.buildFactorMap(A, T1 + 1000).postSweepMedBlockBuyBnb, null);
    fa.processTick(mk(A, { blk: 101, li: 1, ms: 1000, w: '0xretail0', bnb: 0.008 }), { emitFactors: false });
    fa.processTick(mk(A, { blk: 101, li: 2, ms: 1000, w: '0xretail1', bnb: 0.008 }), { emitFactors: false });
    fa.processTick(mk(A, { blk: 101, li: 3, ms: 1000, w: '0xretail2', bnb: 0.008 }), { emitFactors: false });
    assert.strictEqual(fa.buildFactorMap(A, T1 + 2000).postSweepMedBlockBuyBnb, 0.024);
    fa.processTick(mk(A, { blk: 102, li: 1, ms: 2000, w: '0xbig', bnb: 0.3 }), { emitFactors: false });
    assert.strictEqual(fa.buildFactorMap(A, T1 + 3000).postSweepMedBlockBuyBnb, 0.3);
    for (let j = 0; j < 3; j++) fa.processTick(mk(A, { blk: 103, li: j + 1, ms: 3000, w: `0xretail${j}`, bnb: 0.008 }), { emitFactors: false });
    assert.strictEqual(fa.buildFactorMap(A, T1 + 4000).postSweepMedBlockBuyBnb, 0.024);
  });
}
{
  // 分类端到端：首块 1 钱包小买（首块占比 <29%）→ 第 2 块 15 钱包扫筹 → 之后 200 秒小单托价
  const T2 = 1700000000000;
  const build = (suffix, postBnb, roster = true) => {
    const a = `0xhhr0000000000000000000000000000000000${suffix}`;
    const fa = mkFA();
    fa.registerToken(a, { createdAtMs: T2, totalSupply: 1e9, symbol: 'TP', platform: 'flap' });
    const mkT = (blk, li, ms, w, bnb, price) => ({ token_address: a, trade_type: 'buy', trader_address: w, sender_address: w, price_bnb: price,
      bnb_amount: bnb, token_amount: bnb / price, block_number: blk, log_index: li, timestamp: T2 + ms, tx_hash: `0x${blk}_${li}_${ms}_${w}`, platform: 'flap' });
    fa.processTick(mkT(200, 1, 0, '0xfirst', 0.05, 1.1e-8), { emitFactors: false });
    for (let i = 0; i < 15; i++) fa.processTick(mkT(201, i + 1, 1000, `0xcrew${i}`, 0.15, 1.5e-8), { emitFactors: false });
    let k = 0;
    for (let s = 2; s <= 200; s++) {
      const price = 2.0e-8 * (1 + s * 0.001); // 慢爬：200 秒 +20% → 市值 20~24B
      for (let j = 0; j < 2; j++) {
        // 续六：s===10 的第一笔买家换成 famous 名单钱包（名单经测试钩子注入；roster=false 时不含名单钱包）
        const isRoster = roster && s === 10 && j === 0;
        fa.processTick(mkT(201 + s, j + 1, s * 1000, isRoster ? FAMOUS_W : `0xretail${k++ % 9}`, postBnb, price), { emitFactors: false });
      }
    }
    const now = T2 + 200 * 1000;
    const f = fa.buildFactorMap(a, now);
    return { a, f, fa };
  };
  const effOn = { ...effectivePointTypeActive(null), [ID]: true };
  check('I8 ★分类端到端：扫筹块 15 钱包 + 之后 200 秒每块 2×0.008B 小单托价（中位 0.016B）→ 其余子句全过，仍落 normal（被捆绑块子句拒）', () => withFamous(() => {
    const { f } = build('a1', 0.008);
    const others = f.tokenAgeSec >= 180 && f.minMcap180s >= 10 && f.relTrades180s >= 6 && f.marketCap <= 25 && f.holdersExDust >= 15
      && f.firstBlockBuySupplyPct < 29 && f.actTotalBnb30s <= 4.5 && f.anchorTickIsBuy === 1 && f.chg5Pct >= 0 && (f.fallLegSec === null || f.fallLegSec < 15);
    assert.ok(others, JSON.stringify({ age: f.tokenAgeSec, minMc: f.minMcap180s, cnt: f.relTrades180s, mc: f.marketCap, h: f.holdersExDust, fb: f.firstBlockBuySupplyPct, act30: f.actTotalBnb30s, aBuy: f.anchorTickIsBuy, chg5: f.chg5Pct }));
    assert.strictEqual(f.maxBlockBuyWallets, 15);
    assert.ok(f.maxBlockBuyCircPct >= 50, '块钱包持仓 ' + f.maxBlockBuyCircPct);
    assert.strictEqual(f.postSweepMedBlockBuyBnb, 0.016);
    assert.strictEqual(classifyPointType(f, effOn).type, 'normal');
    // 事故现场反证：只把中位数覆写成 0.1（托价单不小）→ 立刻归本类型
    assert.strictEqual(classifyPointType({ ...f, postSweepMedBlockBuyBnb: 0.1 }, effOn).type, ID);
    // 只撤掉扫筹块（钱包数 14）→ 也归本类型
    assert.strictEqual(classifyPointType({ ...f, maxBlockBuyWallets: 14 }, effOn).type, ID);
  }));
  check('I9 ★分类端到端（同模板赢家）：扫筹之后每块 2×0.05B 真买盘（中位 0.1B）→ 归 high_hold_retail', () => withFamous(() => {
    const { f } = build('a2', 0.05);
    assert.strictEqual(f.maxBlockBuyWallets, 15);
    assert.strictEqual(f.postSweepMedBlockBuyBnb, 0.1);
    assert.ok(f.famousLifetimeBuyN >= 1, '名单钱包买过 ' + f.famousLifetimeBuyN);
    assert.strictEqual(classifyPointType(f, effOn).type, ID);
  }));
  check('I11 ★★T317 续六 分类端到端：同一张「同模板赢家」票若没有任何名单钱包买过 → 其余子句全过，仍落 normal（被名单参与子句拒）', () => withFamous(() => {
    const { f } = build('a3', 0.05, false);
    assert.strictEqual(f.famousLifetimeBuyN, 0); assert.strictEqual(f.smartLifetimeBuyN, 0);
    assert.strictEqual(f.maxBlockBuyWallets, 15); assert.strictEqual(f.postSweepMedBlockBuyBnb, 0.1);
    assert.strictEqual(classifyPointType(f, effOn).type, 'normal');
    // 事故现场反证：只覆写名单参与 → 立刻归本类型（说明确实是本子句挡住）
    assert.strictEqual(classifyPointType({ ...f, famousLifetimeBuyN: 1 }, effOn).type, ID);
    assert.strictEqual(classifyPointType({ ...f, smartLifetimeBuyN: 1 }, effOn).type, ID);
  }));
  check('I12 ★聪明钱名单同样算参与：经测试钩子注入一个聪明钱钱包并让它买过 → smartLifetimeBuyN=1 → 归 high_hold_retail', () => {
    const SMART_W = '0xsmarttest0000000000000000000000000001'.padEnd(44, '0'); // 测试地址（非名单文件地址；钩子小写归一）
    FA.setSmartMoneyWalletsForTest(new Set([SMART_W]));
    try {
      const T4 = 1700000000000, a = '0xhhr0000000000000000000000000000000000b003';
      const fa = mkFA();
      fa.registerToken(a, { createdAtMs: T4, totalSupply: 1e9, symbol: 'SP', platform: 'flap' });
      const mkT = (blk, li, ms, w, bnb, price) => ({ token_address: a, trade_type: 'buy', trader_address: w, sender_address: w, price_bnb: price,
        bnb_amount: bnb, token_amount: bnb / price, block_number: blk, log_index: li, timestamp: T4 + ms, tx_hash: `0x${blk}_${li}_${ms}_${w}`, platform: 'flap' });
      for (let i = 0; i < 20; i++) fa.processTick(mkT(300 + i * 20, 1, i * 9500, i === 4 ? SMART_W : `0xretail${i}`, 0.15, (1.1 + (i % 5) * 0.05) * 1e-8), { emitFactors: false });
      const f = fa.buildFactorMap(a, T4 + 19 * 9500);
      assert.strictEqual(f.smartLifetimeBuyN, 1); assert.strictEqual(f.famousLifetimeBuyN, 0);
      assert.strictEqual(classifyPointType(f, effOn).type, ID);
    } finally { FA.setSmartMoneyWalletsForTest(null); }
  });
}
check('I10 ★★案源帧回归：10 张模板票 975 笔真实 ticks（买点 fire tick 之前、尘门 0.001、链上序）逐笔转写喂真 FA = 182 真 FA 重放读数；6 张亏/平票被子句拒、4 张同模板赢家放行', () => {
  const fx = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', '_fixture_high_hold_sweep_tokens.json'), 'utf8'));
  assert.strictEqual(fx.length, 10);
  assert.strictEqual(fx.reduce((n, t) => n + t.rows.length, 0), 975);
  const T3 = 1700000000000, BN0 = 50000000;
  const rowsOut = [];
  for (const t of fx) {
    assert.ok(/^0x[0-9a-f]{40}$/.test(t.addr), '地址格式 ' + t.sym);
    const fa = mkFA();
    fa.registerToken(t.addr, { createdAtMs: T3, totalSupply: t.supply, symbol: t.sym, platform: t.platform });
    let last = 0;
    t.rows.forEach(([dbn, li, isBuy, w, price, bnb, tokK, dt], k) => {
      last = dt;
      fa.processTick({ token_address: t.addr, trade_type: isBuy ? 'buy' : 'sell', trader_address: '0xf' + w, sender_address: '0xf' + w,
        price_bnb: price, bnb_amount: bnb, token_amount: tokK * 1000, block_number: BN0 + dbn, log_index: li,
        timestamp: T3 + dt, tx_hash: '0xt' + k, platform: t.platform }, { emitFactors: false });
    });
    const f = fa.buildFactorMap(t.addr, T3 + last);
    assert.strictEqual(f.maxBlockBuyWallets, t.expect.maxW, `${t.sym} maxBlockBuyWallets`);
    assert.ok(Math.abs(f.postSweepMedBlockBuyBnb - t.expect.med) <= 1e-9, `${t.sym} postSweepMedBlockBuyBnb ${f.postSweepMedBlockBuyBnb} ≠ ${t.expect.med}`);
    assert.ok(Math.abs(f.maxBlockBuyCircPct - t.expect.hold) <= 0.11, `${t.sym} maxBlockBuyCircPct ${f.maxBlockBuyCircPct} ≠ ${t.expect.hold}`);
    const pass = ev.evaluate(clauseAst, { ...GOOD, maxBlockBuyWallets: f.maxBlockBuyWallets, maxBlockBuyCircPct: f.maxBlockBuyCircPct, postSweepMedBlockBuyBnb: f.postSweepMedBlockBuyBnb });
    assert.strictEqual(pass, t.tag.endsWith('keep'), `${t.sym}（${t.tag}，${t.roi}%）子句结论 ${pass}`);
    rowsOut.push({ tag: t.tag, sym: t.sym, roi: t.roi, maxW: f.maxBlockBuyWallets, med: f.postSweepMedBlockBuyBnb, hold: f.maxBlockBuyCircPct, pass });
  }
  // 用户在 V3 里点名的 4 张全在「被拒」里；同模板赢家全在「放行」里
  for (const sym of ['币安英雄', 'GOAT', '宝贝狗', '团结']) assert.ok(rowsOut.some((r) => r.sym === sym && !r.pass && r.roi < -50), sym);
  for (const sym of ['扭羊歌']) assert.ok(rowsOut.some((r) => r.sym === sym && r.pass && r.roi > 100), sym);
  const rej = rowsOut.filter((r) => !r.pass), keep = rowsOut.filter((r) => r.pass);
  assert.strictEqual(rej.length, 6); assert.strictEqual(keep.length, 4);
  assert.ok(rej.every((r) => r.roi < 2) && keep.every((r) => r.roi > 10), '被拒集无赢家、放行集全是赢家');
  // 线 0.027 落在数据空档：被拒的最高中位 < 0.027 < 放行的最低中位
  assert.ok(Math.max(...rej.map((r) => r.med)) < 0.027 && 0.027 < Math.min(...keep.map((r) => r.med)));
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
