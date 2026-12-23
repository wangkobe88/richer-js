#!/usr/bin/env node
'use strict';
/**
 * P-20261223-0915-hmct-low-quality-liquidity 新 FA 键 lowQualityBuySharePct 单测（零 DB 零网络）：
 *   lowQualityBuySharePct = round(100 * LQBuyBnb / totalBuyBnb, 2)
 *   LQBuyBnb = Σ_块 [ blockQ ? blockBuyBnb : blockRosterLqBnb ]
 *   blockQ = 块内不同买入钱包数 >= 5 ∧ 块内每钱包平均买入 < 0.2 BNB（与 T446 同资格重判）
 *   roster = notorious(5 址) ∪ machine(v3) ∪ sybil 大簇(主 + manual，复用 loadSybilClusters 口径)
 *   块级并集去重（blockQ 命中时该块整块只计一次）；only buy ∧ bnb>0 ∧ walletAddr ∧ blockNumber!=null；
 *   wallet=COALESCE(sender,trader)，名单匹配统一 toLowerCase；totalBuyBnb<=0 → null；
 *   名单未加载/空集合 → 该集合贡献 0；尘 tick 由喂食方尘门（collector / 回测 dustTickGate）挡在 FA 之外。
 *
 *   A. 键集/版本/空态探针
 *   B. 精确公式与块级并集去重（noto 在小额块内只计一次；非名单钱包计入块总额；多名单重叠只计一次）
 *   C. 块资格边界（4→5 钱包 / 平均 0.199 vs 0.2 严格小于 / 块内多笔累计 / 掉线与跨线）
 *   D. defer 乱序两段喂食 = 直推逐位一致（到达序无关收敛）
 *   E. null 语义（无买入/唯卖出→null；空名单→0；空名单仍计小额块）
 *   F. 与 T446 smallBundle5WalletBuyerSharePct 同源边界对拍
 *   G. 尘门职责（FA.processTick 无尘门；collector/回测尘门在场）
 *   H. _buildFactorMap 普通键 / getFactorKeys 自动收键 / FactorBuilder 快照透传 / 字面量禁展开
 *
 * 用法：node test/_test_low_quality_buy_share.cjs
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const { buildFactorValuesForTimeSeries } = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'FactorBuilder.js'));

process.exitCode = 1;
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}

const KEY = 'lowQualityBuySharePct';
const T0 = 1700000000000;
const ADDR = '0xca460000000000000000000000000000009999';
const noopLogger = { info() {}, warn() {}, error() {}, debug() {} };
const W = (n) => '0x' + String(n).padStart(40, '0');

function mkFA() {
  return new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, noopLogger);
}
function tick(addr, { type = 'buy', blk, li = 1, ts = T0 + 1000, bnb = 0.1, w = W(1) } = {}) {
  return {
    token_address: addr, trade_type: type, trader_address: w, sender_address: w,
    price_bnb: 1e-8, bnb_amount: bnb, token_amount: bnb / 1e-8,
    block_number: blk, log_index: li, timestamp: ts, tx_hash: `0x${blk}_${li}_${w.slice(-4)}`, platform: 'fourmeme',
  };
}
function setRosters({ noto = [], machine = [], sybil = [] } = {}) {
  FA.setNotoriousWalletsForTest(new Set(noto));
  FA.setMachineWalletsForTest(new Set(machine));
  FA.setSybilClustersForTest(new Set(sybil));
}
function resetRosters() {
  FA.setNotoriousWalletsForTest(null);
  FA.setMachineWalletsForTest(null);
  FA.setSybilClustersForTest(null);
}
/** 直推喂入 blocks = [[blk, [[wallet, bnb], ...]], ...] + extra 行；返回 {fa, f, st} */
function feedDirect(blocks, extra = []) {
  const fa = mkFA();
  fa.registerToken(ADDR, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T', platform: 'fourmeme' });
  for (const [blk, buys] of blocks) {
    let li = 0;
    for (const [w, bnb] of buys) fa.processTick(tick(ADDR, { blk, li: ++li, bnb, w }), { emitFactors: false });
  }
  for (const r of extra) fa.processTick(tick(ADDR, r), { emitFactors: false });
  const f = fa.buildFactorMap(ADDR, T0 + 1000);
  const st = fa._states.get(ADDR);
  return { fa, f, st };
}
/** 两阶段喂食（deferWallet：价格段全喂，钱包段按 walletOrder 乱序回推） */
function feedDefer(blocks, walletOrder) {
  const fa = mkFA();
  fa.registerToken(ADDR, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T', platform: 'fourmeme' });
  const rows = [];
  for (const [blk, buys] of blocks) {
    let li = 0;
    for (const [w, bnb] of buys) rows.push(tick(ADDR, { blk, li: ++li, bnb, w }));
  }
  for (const r of rows) fa.processTick(r, { emitFactors: false, deferWallet: true });
  const order = walletOrder || rows.map((_, i) => i);
  for (const i of order) fa.applyWalletTick(rows[i]);
  const f = fa.buildFactorMap(ADDR, T0 + 1000);
  const st = fa._states.get(ADDR);
  return { fa, f, st };
}
const fiveWallets = (blk, baseW, bnb) => [blk, [0, 1, 2, 3, 4].map((i) => [W(baseW + i), bnb])];

console.log('A. 键集 / 版本 / 空态探针');
check('A1 版本 FP176 / PT323；getFactorKeys 自动收键（新键在列）', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT323');
  const keys = mkFA().getFactorKeys();
  assert.ok(keys.has(KEY), 'getFactorKeys 必须收录 lowQualityBuySharePct');
});
check('A2 空状态探针：无买入 totalBuyBnb=0 → null（键仍被字面量收录）', () => {
  const fa = mkFA();
  fa.registerToken(ADDR, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T', platform: 'fourmeme' });
  const f = fa.buildFactorMap(ADDR, T0 + 1000);
  assert.ok(Object.prototype.hasOwnProperty.call(f, KEY));
  assert.strictEqual(f[KEY], null);
});

console.log('B. 精确公式与块级并集去重');
check('B1 非名单普通块：LQ=0（0 有证据零值，非 null）', () => {
  setRosters({});
  const { f } = feedDirect([[100, [[W(1), 0.5], [W(2), 0.5]]]]);
  assert.strictEqual(f[KEY], 0);
  resetRosters();
});
check('B2 noto 钱包在小额合格块内只计一次（块级并集：整块计 blockBuyBnb，不再另加 roster）', () => {
  setRosters({ noto: [W(1)] });
  // 块 100：w1(noto) 0.05 + w2..w5 各 0.05 → 5 钱包 / 0.25 → avg 0.05<0.2 → blockQ ⇒ 整块 0.25
  // 块 101：w6 单买 0.75（非名单，非合格块）→ 分母 totalBuyBnb=1.0
  const { f, st } = feedDirect([
    fiveWallets(100, 1, 0.05),
    [101, [[W(6), 0.75]]],
  ]);
  assert.strictEqual(st.totalBuyBnb, 1.0);
  assert.strictEqual(st._lqBuyBnb, 0.25, 'noto 钱包在块内只计一次（不得 0.25+0.05）');
  assert.strictEqual(f[KEY], 25);
  resetRosters();
});
check('B3 非名单钱包在小额合格块内计入块总额；非合格块内仅名单钱包计入 roster 部分', () => {
  setRosters({ noto: [W(1)], machine: [W(10)] });
  // 块 100：5 钱包各 0.05（w1 noto + w2..w5 非名单）→ 合格块 0.25 全计
  // 块 101：w10(machine) 0.4 + w11 0.6 → 2 钱包非合格 ⇒ roster 0.4
  // total = 0.25+1.0 = 1.25 → LQ = 0.65 → 52.00
  const { f, st } = feedDirect([
    fiveWallets(100, 1, 0.05),
    [101, [[W(10), 0.4], [W(11), 0.6]]],
  ]);
  assert.strictEqual(st.totalBuyBnb, 1.25);
  assert.strictEqual(st._lqBuyBnb, 0.65);
  assert.strictEqual(f[KEY], 52);
  resetRosters();
});
check('B4 名单重叠（noto ∩ sybil）只计一次；大小写归一匹配', () => {
  const HEX_W = '0x' + 'ab'.repeat(20);
  setRosters({ noto: [HEX_W], sybil: [HEX_W, W(8)] });
  // 注意 setNotoriousWalletsForTest 会 toLowerCase；HEX_W 同时在 noto+sybil 只计一次
  const { f, st } = feedDirect([[100, [[HEX_W, 0.5], [W(8), 0.5]]]]);
  assert.strictEqual(st._lqBuyBnb, 1.0, '双名单钱包不得重复计数');
  assert.strictEqual(f[KEY], 100);
  // tick 钱包大写时名单匹配统一 toLowerCase
  const fa = mkFA();
  fa.registerToken(ADDR, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T', platform: 'fourmeme' });
  fa.processTick(tick(ADDR, { blk: 100, li: 1, bnb: 1.0, w: HEX_W.toUpperCase().replace('0X', '0x') }), { emitFactors: false });
  const f2 = fa.buildFactorMap(ADDR, T0 + 1000);
  assert.strictEqual(f2[KEY], 100);
  resetRosters();
});

console.log('C. 块资格边界（4→5 钱包 / 平均 0.199 vs 0.2 / 多笔累计 / 掉线）');
check('C1 4 钱包块（avg<0.2）不合格 → 0；5 钱包 avg=0.199 合格 → 100', () => {
  setRosters({});
  const { f: f4 } = feedDirect([[100, [1, 2, 3, 4].map((i) => [W(i), 0.1])]]);
  assert.strictEqual(f4[KEY], 0, '4 钱包不够');
  const { f: f5 } = feedDirect([[100, [0, 1, 2, 3, 4].map((i) => [W(i + 1), 0.199])]]);
  assert.strictEqual(f5[KEY], 100, '5 钱包 avg=0.199<0.2 合格');
  resetRosters();
});
check('C2 avg 恰 0.2 不合格（严格小于）；0.1998 合格', () => {
  setRosters({});
  const { f: fEq } = feedDirect([fiveWallets(100, 1, 0.2)]);
  assert.strictEqual(fEq[KEY], 0, 'avg=0.2 恰线不合格');
  const { f: fBelow } = feedDirect([fiveWallets(100, 1, 0.1998)]);
  assert.strictEqual(fBelow[KEY], 100);
  resetRosters();
});
check('C3 块内多笔累计：同钱包复购只算一个钱包；第 5 个钱包加入后整块（含此前累积）转合格', () => {
  setRosters({});
  // 4 钱包：w1 买两次共 0.1（0.05+0.05），w2..w4 各 0.05 → 4 钱包 total 0.25 → 不合格 → 0
  const { f: f4 } = feedDirect([[100, [[W(1), 0.05], [W(2), 0.05], [W(3), 0.05], [W(4), 0.05], [W(1), 0.05]]]]);
  assert.strictEqual(f4[KEY], 0);
  // 再加第 5 个钱包 w5 买 0.01 → 5 钱包 total 0.26 avg 0.052<0.2 → 整块 0.26 合格；total=0.26 → 100
  const { f: f5, st } = feedDirect([[100, [[W(1), 0.05], [W(2), 0.05], [W(3), 0.05], [W(4), 0.05], [W(1), 0.05], [W(5), 0.01]]]]);
  assert.strictEqual(st._lqBuyBnb, 0.26);
  assert.strictEqual(f5[KEY], 100);
  resetRosters();
});
check('C4 掉线（跨线后大额抬均值）整块退出：5×0.1 合格后再买 1.0 → 1.5/5=0.3 不合格 → LQ 归 0', () => {
  setRosters({});
  const { f, st } = feedDirect([
    [100, [[W(1), 0.1], [W(2), 0.1], [W(3), 0.1], [W(4), 0.1], [W(5), 0.1]]],
    [100, [[W(1), 1.0]]],
  ]);
  assert.strictEqual(st._lqBuyBnb, 0);
  assert.strictEqual(f[KEY], 0);
  resetRosters();
});
check('C5 块内名单钱包复购累计进 roster；掉线后 roster 部分仍按名单累计（非合格块口径）', () => {
  setRosters({ noto: [W(1)] });
  // 块 100：w1(noto) 0.1 + w2..w5 各 0.1 → 合格 0.5；再 w1 买 1.0 → total 1.5/5=0.3 掉线
  // 掉线后口径 = rosterLqBnb = w1 累计 1.1；另一买入 w6 0.4 → total 1.9；LQ=1.1 → 57.89%
  const { f, st } = feedDirect([
    [100, [[W(1), 0.1], [W(2), 0.1], [W(3), 0.1], [W(4), 0.1], [W(5), 0.1], [W(1), 1.0]]],
    [101, [[W(6), 0.4]]],
  ]);
  assert.ok(Math.abs(st._lqBuyBnb - 1.1) < 1e-12, `_lqBuyBnb=${st._lqBuyBnb}`);
  assert.strictEqual(f[KEY], 57.89);
  resetRosters();
});

console.log('D. defer 乱序两段喂食 = 直推逐位一致');
check('D1 直推 vs 两阶段同序：_lqBuyBnb 与因子值逐位相同', () => {
  setRosters({ noto: [W(1)], machine: [W(6)], sybil: [W(3)] });
  const blocks = [
    fiveWallets(100, 1, 0.05),
    [101, [[W(6), 0.4], [W(11), 0.6]]],
    [102, [[W(1), 0.2], [W(1), 0.3]]],
    fiveWallets(103, 20, 0.1),
  ];
  const d = feedDirect(blocks);
  const f = feedDefer(blocks);
  assert.strictEqual(d.f[KEY], f.f[KEY]);
  assert.strictEqual(d.st._lqBuyBnb, f.st._lqBuyBnb);
  assert.strictEqual(d.st.totalBuyBnb, f.st.totalBuyBnb);
  resetRosters();
});
check('D2 钱包段 4 种乱序回推：与直推逐位一致（块贡献纯函数 → 到达序无关）', () => {
  setRosters({ noto: [W(1), W(6)], machine: [W(3)], sybil: [W(21)] });
  const blocks = [
    [[100, [1, 2, 3, 4, 5].map((i) => [W(i), 0.05])], [101, [[W(6), 0.4], [W(11), 0.6]]], [102, [[W(1), 0.2], [W(3), 0.1]]], [103, [[W(21), 0.3], [W(22), 0.3]]]],
  ][0];
  const direct = feedDirect(blocks);
  const n = blocks.reduce((s, [, b]) => s + b.length, 0);
  const orders = [
    Array.from({ length: n }, (_, i) => i).reverse(),
    Array.from({ length: n }, (_, i) => (i % 2 ? i : Math.max(0, i - 1))),
    Array.from({ length: n }, (_, i) => (i * 7 + 3) % n),
    Array.from({ length: n }, (_, i) => (n - 1 - i)),
  ];
  for (const ord of orders) {
    // 去重并保证是 0..n-1 的排列
    const seen = new Set(); const perm = [];
    for (const x of ord) if (!seen.has(x)) { seen.add(x); perm.push(x); }
    for (let i = 0; i < n; i++) if (!seen.has(i)) perm.push(i);
    const r = feedDefer(blocks, perm);
    assert.strictEqual(r.f[KEY], direct.f[KEY], `perm=${perm}`);
    assert.strictEqual(r.st._lqBuyBnb, direct.st._lqBuyBnb, `perm=${perm}`);
    assert.ok(Object.is(r.f[KEY], direct.f[KEY]));
  }
  resetRosters();
});

console.log('E. null 语义与空名单');
check('E1 无买入 / 只有卖出 → null；名单未加载(null)或空集合 + 普通大额买单 → 0', () => {
  setRosters({});
  const { f: f0 } = feedDirect([]);
  assert.strictEqual(f0[KEY], null);
  const { f: fSell } = feedDirect([], [{ type: 'sell', blk: 100, li: 1, bnb: 0.5, w: W(9) }]);
  assert.strictEqual(fSell[KEY], null);
  // 空名单 + 非合格块（2 钱包）
  const { f: fBig } = feedDirect([[100, [[W(1), 0.5], [W(2), 0.5]]]]);
  assert.strictEqual(fBig[KEY], 0, '名单空→该集合贡献 0（0 是有效零值，非 null）');
  // 名单未加载（null）
  resetRosters();
  const { f: fNull } = feedDirect([[100, [[W(1), 0.5], [W(2), 0.5]]]]);
  assert.strictEqual(fNull[KEY], 0);
});
check('E2 名单空集合时小额合格块仍按公式贡献（LQ 不只来自名单）', () => {
  setRosters({});
  const { f, st } = feedDirect([fiveWallets(100, 1, 0.1), [101, [[W(9), 0.5]]]]);
  assert.strictEqual(st.totalBuyBnb, 1.0);
  assert.strictEqual(st._lqBuyBnb, 0.5);
  assert.strictEqual(f[KEY], 50);
  resetRosters();
});
check('E3 缺 blockNumber 的买入：分母计（totalBuyBnb）但不进分子（仅 blockNumber!=null 更新）', () => {
  setRosters({ noto: [W(1)] });
  // block_number=null 时 tick.block_number=null → processTick blockNumber=null，walletAddr 有值但块段跳过
  const fa = mkFA();
  fa.registerToken(ADDR, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T', platform: 'fourmeme' });
  fa.processTick({ ...tick(ADDR, { blk: null, li: 1, bnb: 0.5, w: W(1) }), block_number: null }, { emitFactors: false });
  const st = fa._states.get(ADDR);
  const f = fa.buildFactorMap(ADDR, T0 + 1000);
  assert.strictEqual(st.totalBuyBnb, 0.5);
  assert.strictEqual(st._lqBuyBnb, 0);
  assert.strictEqual(f[KEY], 0);
  resetRosters();
});
check('E4 非尘小数精确 4 位以内：LQ + 小项舍入到 2 位（round half up 由 toFixed 实现）', () => {
  setRosters({ noto: [W(1)] });
  // 块 100：w1(noto) 0.1 + w2 0.1 → 不合格块 roster=0.1；块 101：w3 0.2 → total=0.4 → 25%
  const { f } = feedDirect([[100, [[W(1), 0.1], [W(2), 0.1]]], [101, [[W(3), 0.2]]]]);
  assert.strictEqual(f[KEY], 25);
  resetRosters();
});

console.log('F. 与 T446 smallBundle5WalletBuyerSharePct 同源边界对拍');
check('F1 单块口径：T446 share>0 ⇔ blockQ 合格 ⇔（空名单下）lowQualityBuySharePct=100', () => {
  setRosters({});
  for (const [n, bnb, qualified] of [[4, 0.1, false], [5, 0.2, false], [5, 0.199, true], [6, 0.1, true]]) {
    const blk = [100, Array.from({ length: n }, (_, i) => [W(i + 1), bnb])];
    const { f } = feedDirect([blk]);
    if (qualified) {
      assert.ok(f.smallBundle5WalletBuyerSharePct > 0, `n=${n} bnb=${bnb} T446 应合格`);
      assert.strictEqual(f[KEY], 100, `n=${n} bnb=${bnb} LQ 应=100`);
    } else {
      assert.strictEqual(f.smallBundle5WalletBuyerSharePct, 0, `n=${n} bnb=${bnb} T446 应不合格`);
      assert.strictEqual(f[KEY], 0, `n=${n} bnb=${bnb} LQ 应=0`);
    }
  }
  resetRosters();
});
check('F2 源码同源：_trackLowQualityBuyShareBlock 复用 SMALL_BUNDLE_BLOCK_MIN_WALLETS / MAX_PER_WALLET_AVG_BNB 常量', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
  const i = src.indexOf('_trackLowQualityBuyShareBlock(state,');
  assert.ok(i > 0, '缺 _trackLowQualityBuyShareBlock');
  const body = src.slice(i, i + 2200);
  assert.ok(body.includes('SMALL_BUNDLE_BLOCK_MIN_WALLETS'));
  assert.ok(body.includes('SMALL_BUNDLE_BLOCK_MAX_PER_WALLET_AVG_BNB'));
  // 与 T446 同资格判式（>=5 钱包 ∧ 块均买额 <0.2 BNB；整数交叉相乘等价）
  assert.ok(/_oldSize >= SMALL_BUNDLE_BLOCK_MIN_WALLETS && entry\.total < _maxAvgMicro \* _oldSize/.test(body));
  assert.ok(/_newSize >= SMALL_BUNDLE_BLOCK_MIN_WALLETS && entry\.total < _maxAvgMicro \* _newSize/.test(body));
});

console.log('G. 尘门职责（尘 tick 不入分子分母：喂食方尘门拦截）');
check('G1 FA.processTick 无尘门（品口径同 T446）；collector 两处尘门 + 回测 dustTickGate 缺省开', () => {
  const faSrc = fs.readFileSync(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
  const ptStart = faSrc.indexOf('processTick(tick, opts = {})');
  const ptEnd = faSrc.indexOf('applyWalletTick(tick, opts = {})', ptStart);
  assert.ok(ptStart > 0 && ptEnd > ptStart);
  const ptBody = faSrc.slice(ptStart, ptEnd);
  assert.ok(!/minTickBnb/.test(ptBody.slice(0, 4000)), 'FA.processTick 自身不得设尘门（尘门职责在喂食方）');
  const colF = fs.readFileSync(path.join(ROOT, 'src', 'collectors', 'flap-ankr-ws-collector.js'), 'utf8');
  const colM = fs.readFileSync(path.join(ROOT, 'src', 'collectors', 'fourmeme-ankr-ws-collector.js'), 'utf8');
  assert.ok(/decoded\.bnbAmount < this\._minTickBnb\) return null;/.test(colF) && (colF.match(/decoded\.bnbAmount < this\._minTickBnb\) return null;/g) || []).length === 2, 'flap collector 尘门两处');
  assert.ok(/decoded\.bnbAmount < this\._minTickBnb\) return null;/.test(colM) && (colM.match(/decoded\.bnbAmount < this\._minTickBnb\) return null;/g) || []).length === 2, 'four.meme collector 尘门两处');
  const beSrc = fs.readFileSync(path.join(ROOT, 'src', 'trading-engine', 'implementations', 'BacktestEngine.js'), 'utf8');
  assert.ok(beSrc.includes('this._dustTickGate = backtestConfig.dustTickGate !== false;'), '回测 dustTickGate 缺省开');
  assert.ok(beSrc.includes('if (this._dustTickGate && Number(tick.bnb_amount) < this._minTickBnb) {'), '回测喂 FA 前尘门在场');
});

console.log('H. 读点写法 / 字面量禁展开 / FactorBuilder 透传');
check('H1 字面量普通键（const 先算）+ 无对象展开；FactorBuilder 快照透传同值', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
  const start = src.indexOf('    _buildFactorMap(state, now, opts = null) {');
  const litStart = src.indexOf('        const factors = {', start);
  const litEnd = src.indexOf('\n        };', litStart);
  const literal = src.slice(litStart, litEnd);
  assert.ok(literal.includes('lowQualityBuySharePct: _lowQualityBuySharePct,'), '普通键写入');
  assert.ok(/const _lowQualityBuySharePct = state\.totalBuyBnb > 0/.test(src.slice(start, litStart)), '先算 const');
  assert.ok(!/\.\.\./.test(literal), '因子表字面量区域不得出现展开');
  setRosters({ noto: [W(1)] });
  const { f } = feedDirect([[100, [[W(1), 0.6], [W(2), 0.4]]]]);
  const snapshot = buildFactorValuesForTimeSeries(f);
  assert.strictEqual(snapshot[KEY], 60);
  resetRosters();
});

resetRosters();
console.log(`\n_test_low_quality_buy_share: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
