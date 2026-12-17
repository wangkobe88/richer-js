#!/usr/bin/env node
'use strict';
/**
 * 2026-12-17 回测提速第四批 · FA 热点等价性单测（零 DB 零网络）
 *   A. _max5sRiseOfLast（增量式 5s 窗）逐步 ≡ 旧全量 _max5sRiseOf（随机序列含零价/尘 tick/窗口边界）
 *   B. riseConcentrationPct 单趟桶化（arr>64）≡ 旧逐桶全扫实现（随机序列含乱序 ts）
 *   C. flap 惰性 P₀ 拟合跨进程缓存：命中/落盘/同输入同 P₀；与纯函数 fitFlapP0Bnb 逐位相同
 *   D. _acceptPrice 排序网络中位数 ≡ 旧复制+sort 中位数（随机序列含离群价）
 * 用法：node test/_test_fa_backtest_speedups.cjs
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const { fitFlapP0Bnb } = require(path.join(ROOT, 'src/market-analysis/launch-price.js'));

process.exitCode = 1;
let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.stack || e.message}`); }
}
const LOG = { info() {}, warn() {}, error() {}, debug() {} };
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── A. max5sRise 旧全量实现（参照）──
function max5sRiseRef(arr, curMax) {
  let best = curMax || 0;
  const dq = [];
  for (const pt of arr) {
    while (dq.length && pt.ts - dq[0].ts > 5000) dq.shift();
    if (dq.length && dq[0].price > 0) {
      const rise = pt.price / dq[0].price - 1;
      if (rise > best) best = rise;
    }
    while (dq.length && dq[dq.length - 1].price >= pt.price) dq.pop();
    dq.push(pt);
  }
  return best;
}

console.log('A. max5sRise 增量式逐 tick ≡ 旧全量扫描');
check('A1 300 笔随机序列（含尘值/零价/非单调间隔）逐步 Object.is', () => {
  const rng = mulberry32(20261217);
  const fa = new FA({}, LOG);
  const token = '0x' + 'a'.repeat(40);
  const T0 = 1758500000000;
  fa.registerToken(token, { createdAtMs: T0 - 5000, totalSupply: 1e9, symbol: 'T' });
  let ts = T0, block = 1000, price = 5e-9;
  const allRel = [];
  let expected = 0;
  let seq = 0;
  for (let i = 0; i < 300; i++) {
    const r = rng();
    price = Math.max(price * (0.85 + rng() * 0.35), 1e-10);
    const p = r < 0.06 ? 0 : price; // 偶发零价（非可靠）
    const bnb = rng() < 0.12 ? 0.0005 : 0.01 + rng() * 1.2; // 尘值 / 可靠
    ts += Math.round(20 + rng() * 1400);
    block += rng() < 0.5 ? 1 : 0;
    const tk = {
      token_address: token, trade_type: rng() < 0.55 ? 'buy' : 'sell',
      trader_address: '0x' + '1'.repeat(40), sender_address: '0x' + '1'.repeat(40),
      price_bnb: p, price_usd: p * 600, bnb_amount: bnb, token_amount: bnb / Math.max(p, 1e-12),
      block_number: block, timestamp: ts, tx_hash: '0x' + (++seq), log_index: seq, price_outlier: false,
    };
    fa.processTick(tk, { emitFactors: false });
    const reliable = p > 0 && bnb >= 0.002;
    if (reliable) allRel.push({ ts, price: p });
    expected = max5sRiseRef(allRel, expected);
    const st = fa.getTokenState(token);
    assert.ok(Object.is(st._max5sRisePct, expected), `i=${i} got=${st._max5sRisePct} exp=${expected}`);
  }
});
check('A2 零价落在 5s 窗内：旧实现跳过该窗，新实现同', () => {
  const fa = new FA({}, LOG);
  const token = '0x' + 'b'.repeat(40);
  const T0 = 1758510000000;
  fa.registerToken(token, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T' });
  const mk = (i, price, ts) => ({
    token_address: token, trade_type: 'buy', trader_address: '0x' + '2'.repeat(40), sender_address: '0x' + '2'.repeat(40),
    price_bnb: price, price_usd: price * 600, bnb_amount: 0.1, token_amount: 1e6,
    block_number: 100 + i, timestamp: ts, tx_hash: '0xz' + i, log_index: i, price_outlier: false,
  });
  // 100 -> 0（零价跳过价格链接收，故不会进 _relPriceTrend）→ 200：链上零价不入趋势，不构成窗
  fa.processTick(mk(0, 1e-8, T0), { emitFactors: false });
  fa.processTick(mk(1, 0, T0 + 1000), { emitFactors: false });
  fa.processTick(mk(2, 2e-8, T0 + 2000), { emitFactors: false });
  const st = fa.getTokenState(token);
  assert.ok(Object.is(st._max5sRisePct, max5sRiseRef([{ ts: T0, price: 1e-8 }, { ts: T0 + 2000, price: 2e-8 }], 0)));
  assert.ok(st._max5sRisePct > 0.99);
});

// ── B. riseConcentration 单趟桶化 ≡ 旧逐桶全扫 ──
function detectRef(arr, thrPct) {
  if (!arr || arr.length < 2) return { points: [], legs: [], lastDir: null, ext: null };
  const points = []; let dir = 0; let ext = arr[0]; let runMax = arr[0], runMin = arr[0];
  for (let i = 1; i < arr.length; i++) {
    const t = arr[i]; const p = t.price;
    if (dir === 0) {
      if (p >= runMax.price) { runMax = t; ext = t; }
      else if (p <= runMin.price) { runMin = t; ext = t; }
      else {
        const fmax = (p / runMax.price - 1) * 100, fmin = (p / runMin.price - 1) * 100;
        if (fmax <= -thrPct) { points.push({ dt: runMax.ts, price: runMax.price, kind: 'high' }); dir = -1; ext = t; }
        else if (fmin >= thrPct) { points.push({ dt: runMin.ts, price: runMin.price, kind: 'low' }); dir = 1; ext = t; }
      }
    } else if (dir === 1) {
      if (p >= ext.price) ext = t;
      else if ((p / ext.price - 1) * 100 <= -thrPct) { points.push({ dt: ext.ts, price: ext.price, kind: 'high' }); dir = -1; ext = t; }
    } else {
      if (p <= ext.price) ext = t;
      else if ((p / ext.price - 1) * 100 >= thrPct) { points.push({ dt: ext.ts, price: ext.price, kind: 'low' }); dir = 1; ext = t; }
    }
  }
  return { points, lastDir: dir, ext };
}
function concOldRef(arr, legStart, lastP) {
  let maxBucketRise = null;
  for (let k = 0; ; k++) {
    const lo = legStart.ts + k * 10000, hi = lo + 10000;
    if (lastP.ts <= lo) break;
    let base = legStart.price, end = null;
    for (const p of arr) { if (p.ts <= lo) base = p.price; if (p.ts <= hi) end = p.price; }
    if (end === null) break;
    if (base > 0) {
      const rise = parseFloat(((end / base - 1) * 100).toFixed(2));
      if (maxBucketRise === null || rise > maxBucketRise) maxBucketRise = rise;
    }
    if (hi >= lastP.ts) break;
  }
  return maxBucketRise;
}
console.log('B. riseConcentration 单趟桶化 ≡ 旧逐桶全扫');
check('B1 120 组随机序列（len>64，含乱序 ts 扰动）逐位与旧实现相同', () => {
  const rng = mulberry32(777);
  let tested = 0;
  for (let t = 0; t < 220; t++) {
    const arr = []; let ts = 1000000, price = 100;
    const n = 70 + Math.floor(rng() * 350);
    for (let i = 0; i < n; i++) {
      price *= 0.9 + rng() * 0.25;
      arr.push({ ts, price, blk: i });
      ts += Math.round(10 + rng() * 300);
    }
    if (t % 7 === 0) for (let k = 0; k < 5; k++) { const i = Math.floor(rng() * n); arr[i] = { ...arr[i], ts: arr[i].ts - Math.floor(rng() * 5000) }; }
    const sw = detectRef(arr, 5);
    const lastP = arr[arr.length - 1];
    let legStart = null;
    if (sw.lastDir === 1) { const lp = sw.points[sw.points.length - 1]; legStart = { ts: lp.dt, price: lp.price }; }
    else if (sw.lastDir === 0 && lastP.price > arr[0].price) { let minP = arr[0]; for (const p of arr) if (p.price < minP.price) minP = p; legStart = minP; }
    if (!legStart || !(legStart.price > 0)) continue;
    const ampl = parseFloat(((lastP.price / legStart.price - 1) * 100).toFixed(2));
    if (!(ampl >= 5)) continue;
    const fa = new FA({}, LOG);
    const state = {
      _relPriceTrend: arr, _trendPullbackN: 0, _trendMaxPullbackPct: 0, _relFirstPriceBnb: 0,
      _positions: new Map(), _lastPositionKey: null, _tradedBlockPrices: [], _blockBuyAgg: new Map(),
    };
    const out = fa._trendCognitionFactors(state, lastP.ts, new Set(['riseConcentrationPct', 'riseLegAmplPct']));
    const maxRise = concOldRef(arr, legStart, lastP);
    const exp = maxRise !== null && ampl > 0 ? parseFloat((maxRise / ampl * 100).toFixed(2)) : null;
    assert.ok(Object.is(out.riseConcentrationPct, exp), `t=${t} got=${out.riseConcentrationPct} exp=${exp}`);
    assert.ok(Object.is(out.riseLegAmplPct, ampl));
    tested++;
  }
  assert.ok(tested >= 100, `tested=${tested}`);
});

// ── C. flap P₀ 拟合缓存 ──
console.log('C. flap 惰性 P₀ 拟合跨进程缓存');
check('C1 首跑落盘 / 第二实例命中不重算 / 与纯函数逐位相同 / 不同输入不串缓存', () => {
  const cachePath = path.join(os.tmpdir(), `fa-p0-cache-${process.pid}-${Date.now()}.jsonl`);
  const T0 = 1758520000000;
  const tok = '0x' + 'f'.repeat(40);
  function mkTicks(seedP) {
    const arr = []; let ts = T0, block = 200000, price = 5.5e-9;
    for (let i = 0; i < 36; i++) {
      const bnb = 0.05 + (i % 5) * 0.02;
      const buy = i % 3 !== 0;
      const amt = bnb / price * 1e6;
      arr.push({
        token_address: tok, trade_type: buy ? 'buy' : 'sell', trader_address: '0x' + '1'.repeat(40), sender_address: '0x' + '1'.repeat(40),
        price_bnb: price * seedP, price_usd: price * seedP * 600, bnb_amount: bnb, token_amount: amt,
        block_number: block, timestamp: ts, tx_hash: '0x' + seedP + i, log_index: i, platform: 'flap', price_outlier: false,
      });
      ts += 500; if (i % 2 === 0) block++; price *= buy ? 1.015 : 0.995;
    }
    return arr;
  }
  const ticks = mkTicks(1);
  const expected = fitFlapP0Bnb(ticks.slice(0, 35).map(t => ({ trade_type: t.trade_type, bnb_amount: t.bnb_amount, token_amount: t.token_amount, price_bnb: t.price_bnb })));
  assert.ok(expected > 0 && Number.isFinite(expected));
  const run = (rows) => {
    const fa = new FA({ flapP0CachePath: cachePath }, LOG);
    fa.registerToken(tok, { createdAtMs: T0 - 1000, totalSupply: 1e9, platform: 'flap' });
    for (const tk of rows) fa.processTick(tk, { emitFactors: false });
    return fa.getTokenState(tok).launchPriceBnb;
  };
  try {
    const p1 = run(ticks);
    assert.ok(Object.is(p1, expected), `cache miss result ${p1} != ${expected}`);
    const lines1 = fs.readFileSync(cachePath, 'utf8').trim().split('\n');
    assert.strictEqual(lines1.length, 1);
    assert.ok(/^[0-9a-f]{40} /.test(lines1[0]));
    const p2 = run(ticks);
    assert.ok(Object.is(p2, expected), 'cache hit result mismatch');
    const lines2 = fs.readFileSync(cachePath, 'utf8').trim().split('\n');
    assert.strictEqual(lines2.length, 1, '命中不应重复写入');
    const ticks2 = mkTicks(1.0001);
    const expected2 = fitFlapP0Bnb(ticks2.slice(0, 35).map(t => ({ trade_type: t.trade_type, bnb_amount: t.bnb_amount, token_amount: t.token_amount, price_bnb: t.price_bnb })));
    const p3 = run(ticks2);
    assert.ok(Object.is(p3, expected2), '不同输入应独立计算');
    const lines3 = fs.readFileSync(cachePath, 'utf8').trim().split('\n');
    assert.strictEqual(lines3.length, 2);
  } finally {
    try { fs.unlinkSync(cachePath); } catch (_) { /* 清理 */ }
  }
});

// ── D. _acceptPrice 排序网络中位数 ≡ 旧复制+sort ──
console.log('D. _acceptPrice 免分配中位数 ≡ 旧 copied sort 中位数');
check('D1 400 步随机价格（含离群跳变）接受/拒绝序列与最终窗口逐位一致', () => {
  const rng = mulberry32(4242);
  const fa = new FA({}, LOG);
  const token = '0x' + 'd'.repeat(40);
  const T0 = 1758530000000;
  fa.registerToken(token, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T' });
  const acceptedRef = [];
  let ts = T0, block = 1e5;
  for (let i = 0; i < 400; i++) {
    let p = acceptedRef.length ? acceptedRef[acceptedRef.length - 1] * (0.9 + rng() * 0.2) : 1e-8;
    if (rng() < 0.12) p *= 5000; // 离群跳变（应被中位数门拒收）
    ts += 500; block++; // 同块不重复? 每步新块
    fa.processTick({
      token_address: token, trade_type: 'buy', trader_address: '0x' + '3'.repeat(40), sender_address: '0x' + '3'.repeat(40),
      price_bnb: p, price_usd: p * 600, bnb_amount: 0.1, token_amount: 1e6,
      block_number: block, timestamp: ts, tx_hash: '0xd' + i, log_index: i, price_outlier: false,
    }, { emitFactors: false });
    let mid = null;
    if (acceptedRef.length >= 3) {
      const sorted = [...acceptedRef].sort((a, b) => a - b);
      mid = sorted[Math.floor(sorted.length / 2)];
    }
    const accepted = !(mid > 0 && (p > mid * 1000 || p < mid / 1000));
    if (accepted) {
      acceptedRef.push(p);
      if (acceptedRef.length > 5) acceptedRef.shift();
    }
    const st = fa.getTokenState(token);
    assert.ok(st._recentPrices.length <= 5);
    if (accepted) assert.ok(Object.is(st._recentPrices[st._recentPrices.length - 1], p));
    // 价格接受链现价应等于最后一个被接受价
    if (acceptedRef.length) assert.ok(Object.is(st.currentPriceBnb, acceptedRef[acceptedRef.length - 1]));
  }
  assert.ok(acceptedRef.length > 0);
});

// ── E. evaluateTri 预编译闭包 ≡ 旧 _evaluateNodeTri（随机帧暴力对拍）──
console.log('E. evaluateTri 编译版 ≡ 旧三值递归');
check('E1 随机条件 × 随机因子帧 × 随机 knownKeys 与旧实现逐例相同', () => {
  const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
  const ce = new ConditionEvaluator();
  const rng = mulberry32(5150);
  const conds = [
    'a >= 1 AND b < 2 OR c IS NULL',
    "(platform != 'flap' OR missing1 IS NOT NULL) AND a > 0",
    'a == 1 AND (b != 2 OR c >= 3) AND missing2 IS NULL',
    "platform == 'flap' AND (c IS NULL OR b <= 0) OR a != 0",
    '(a > b OR b > c) AND (d IS NULL OR d > 1)',
    'missing3 < 10 OR a <= missing4',
  ].map(c => ce.parseCondition(c));
  for (let it = 0; it < 800; it++) {
    const factors = {};
    for (const k of ['a', 'b', 'c', 'd', 'missing1', 'missing2']) {
      const r = rng();
      if (r < 0.15) factors[k] = null;
      else if (r < 0.25) factors[k] = undefined;
      else if (r < 0.35) factors[k] = -Math.floor(rng() * 5);
      else factors[k] = Math.floor(rng() * 6) / 2;
    }
    const pr = rng();
    factors.platform = pr < 0.33 ? 'flap' : pr < 0.66 ? 'fourmeme' : null;
    const known = new Set();
    for (const k of ['a', 'b', 'c', 'd', 'missing1', 'missing2', 'missing3', 'missing4', 'platform']) {
      if (rng() < 0.72) known.add(k);
    }
    for (const ast of conds) {
      const ref = ce._evaluateNodeTri(ast, factors, known);
      const got = ce.evaluateTri(ast, factors, known);
      assert.ok(Object.is(got, ref), `it=${it} got=${got} ref=${ref}`);
    }
  }
});

// ── F. roundtrip 桶增量维护 ≡ 全量参考（直接 / 两阶段乱序回推）──
console.log('F. 原数往返桶增量维护：直推 / 乱序 defer 收敛 ≡ 独立全量参考');
check('F1 30 组随机序列 × 随机钱包段回推序，exact/cross 计数与旧全量重算一致', () => {
  const rng = mulberry32(6060);
  function refCount(rows) {
    const buckets = new Map();
    for (const r of rows) {
      const key = r.tokenAmount.toPrecision(10);
      let bk = buckets.get(key);
      if (!bk) { bk = { buyMin: new Map(), sells: [] }; buckets.set(key, bk); }
      if (r.isBuy) {
        const p = bk.buyMin.get(r.wallet);
        if (p === undefined || r.ord < p) bk.buyMin.set(r.wallet, r.ord);
      } else bk.sells.push({ w: r.wallet, ord: r.ord });
    }
    let exact = 0, cross = 0;
    for (const bk of buckets.values()) {
      let min1 = Infinity, w1 = null, min2 = Infinity;
      for (const [w, o] of bk.buyMin) { if (o < min1) { min2 = min1; min1 = o; w1 = w; } else if (o < min2) min2 = o; }
      for (const sl of bk.sells) {
        const ownOrd = bk.buyMin.get(sl.w);
        const own = ownOrd !== undefined && ownOrd < sl.ord;
        const otherOrd = w1 !== sl.w ? min1 : min2;
        const oth = otherOrd < sl.ord;
        if (own || oth) exact++;
        if (oth) cross++;
      }
    }
    return { exact, cross };
  }
  const wallets = ['0x' + '1'.repeat(40), '0x' + '2'.repeat(40), '0x' + '3'.repeat(40), '0x' + '4'.repeat(40), '0x' + '5'.repeat(40)];
  const amts = [1000, 1000, 2500, 2500, 4000];
  const token = '0x' + 'e'.repeat(40);
  for (let seed = 0; seed < 30; seed++) {
    const rows = [];
    let ord = 100;
    for (let i = 0; i < 50; i++) {
      ord += 1 + Math.floor(rng() * 9);
      rows.push({
        wallet: wallets[Math.floor(rng() * wallets.length)], isBuy: rng() < 0.55,
        tokenAmount: amts[Math.floor(rng() * amts.length)], ord,
        block: Math.floor(ord / 1000) + 1, li: ord % 1000,
      });
    }
    const mkTk = (r) => ({
      token_address: token, trade_type: r.isBuy ? 'buy' : 'sell', trader_address: r.wallet, sender_address: r.wallet,
      price_bnb: 1e-8, price_usd: 1e-6, bnb_amount: 0.1, token_amount: r.tokenAmount,
      block_number: r.block, log_index: r.li, timestamp: 1758500000000 + r.ord, tx_hash: '0x' + seed + '_' + r.ord, price_outlier: false,
    });
    const ref = refCount(rows.map(r => ({ ...r, ord: r.block * 1e7 + r.li })));
    const faD = new FA({}, LOG);
    faD.registerToken(token, { createdAtMs: 1758500000000, totalSupply: 1e9 });
    for (const r of rows) faD.processTick(mkTk(r), { emitFactors: false });
    const stD = faD.getTokenState(token);
    assert.strictEqual(stD._rtExactSellCount, ref.exact, `seed=${seed} exact`);
    assert.strictEqual(stD._rtCrossExactSellCount, ref.cross, `seed=${seed} cross`);
    const faF = new FA({}, LOG);
    faF.registerToken(token, { createdAtMs: 1758500000000, totalSupply: 1e9 });
    const raw = rows.map(mkTk);
    for (const tk of raw) faF.processTick(tk, { emitFactors: false, deferWallet: true });
    const order = raw.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    for (const i of order) faF.applyWalletTick(raw[i], { emitFactors: false });
    const stF = faF.getTokenState(token);
    assert.strictEqual(stF._rtExactSellCount, ref.exact, `seed=${seed} defer exact`);
    assert.strictEqual(stF._rtCrossExactSellCount, ref.cross, `seed=${seed} defer cross`);
  }
});

console.log(`\n回测提速第四批 FA 热点单测：${passed} 通过 / ${failed} 失败`);
process.exitCode = failed > 0 ? 1 : 0;
