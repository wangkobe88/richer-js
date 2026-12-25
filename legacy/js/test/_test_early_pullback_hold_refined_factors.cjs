#!/usr/bin/env node
'use strict';
/**
 * T447 P-20261221-1208-early-pullback-hold-refined 六新 FA 键单测（零 DB 零网络）：
 *   postPeakLowAgeSec / reboundFromPostPeakLowPct / maxDrawdownFromPeakPct / upLegNetBnb /
 *   waveBuyerStillLongPct / buyTickBnb
 *
 * 覆盖：
 *   A. 真值表/边界：首可靠价初始化、严格新峰重置、相等高点不刷新、更低低点重置、相等低点不重置、
 *      尘 tick<0.001 / outlier / chainLate / 非可靠价行 / acceptPrice 拒绝行（DB flag=false 数据面含）
 *   B. 200 组随机序列 vs 独立暴力参考实现逐值对拍（含 180s deque 边界/并列取最晚/均低）
 *   C. full vs subset 快路径 Object.is 逐键对拍；_TRIGGER_CHEAP_KEYS 一致
 *   D. 直推 vs defer 两阶段：终态六键逐位等价 + 乱序钱包段收敛 + pending 首评 null fail-closed
 *      + 锚点 tick 及之前 wallet 段未 Apply 完 → null
 *   E. prune/复流边界（state 删后重建，新键从零起无残留）
 *   F. 源码锁：新代码区域禁 Date.now；getFactorKeys 自动收六键；空态 null fail-closed
 *   G. buyTickBnb 同秒/同块 tie-break（与 anchorTickIsBuy 同锚同定序）、非买单/无行 null、0.09995~0.1 边界
 *
 * 用法：node test/_test_early_pullback_hold_refined_factors.cjs
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src', 'strategies', 'ConditionEvaluator.js'));

const FA_PATH = path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js');
const T0 = 1800000000000;
const TOKEN = '0x' + 'ab'.repeat(20);
const NEW_KEYS = ['postPeakLowAgeSec', 'reboundFromPostPeakLowPct', 'maxDrawdownFromPeakPct', 'upLegNetBnb', 'waveBuyerStillLongPct', 'buyTickBnb'];
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}

const silent = { info() {}, warn() {}, error() {}, debug() {} };
function mkFA() {
  return new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, silent);
}
function newTokenFA(createdAtMs = T0) {
  const fa = mkFA();
  fa.registerToken(TOKEN, { createdAtMs, totalSupply: 1e9, symbol: 'EPR', platform: 'flap' });
  return fa;
}
let seq = 0;
function tick(o = {}) {
  const out = Object.assign({
    token_address: TOKEN, trade_type: 'buy', trader_address: '0xwA', sender_address: '0xwA',
    price_bnb: 1e-8, bnb_amount: 0.1, token_amount: 100, block_number: 1000 + (++seq),
    log_index: 1, timestamp: T0, tx_hash: '0x' + seq, platform: 'flap',
  }, o);
  return out;
}
function feed(fa, rows, opts) {
  for (const r of rows) fa.processTick(r, Object.assign({ emitFactors: false }, opts || {}));
}
const pick = (f) => Object.fromEntries(NEW_KEYS.map((k) => [k, f[k]]));
const r2 = (v) => parseFloat(v.toFixed(2));
const r1 = (v) => parseFloat(v.toFixed(1));
const r4 = (v) => parseFloat(v.toFixed(4));

// ─────────── A. 真值表/边界 ───────────
console.log('A. 真值表与边界');
check('A1 空态/无可靠价 → 五键 null；无活动环 → buyTickBnb null；有证据首可靠价 → 三价键 0 / upLegNet=当行净额', () => {
  const fa = newTokenFA();
  const f0 = fa.buildFactorMap(TOKEN, T0);
  for (const k of NEW_KEYS) assert.strictEqual(f0[k], null, `空态 ${k}`);
  // 非可靠价行（0.0015 < 0.002）只入数据面，不建峰
  fa.processTick(tick({ timestamp: T0, bnb_amount: 0.0015, token_amount: 10, block_number: 100, log_index: 1 }), { emitFactors: false });
  const f1 = fa.buildFactorMap(TOKEN, T0 + 1000);
  assert.strictEqual(f1.postPeakLowAgeSec, null);
  assert.strictEqual(f1.upLegNetBnb, null);
  assert.strictEqual(f1.waveBuyerStillLongPct, null);
  // 首可靠价（buy 0.2 BNB at T0+1s）→ peak=low=该价，age=0，rebound=0，dd=0，upLegNet=当行净买 0.2
  fa.processTick(tick({ timestamp: T0 + 1000, price_bnb: 1e-8, bnb_amount: 0.2, token_amount: 20, block_number: 101, log_index: 1 }), { emitFactors: false });
  const f2 = fa.buildFactorMap(TOKEN, T0 + 1000);
  assert.strictEqual(f2.postPeakLowAgeSec, 0);
  assert.strictEqual(f2.reboundFromPostPeakLowPct, 0);
  assert.strictEqual(f2.maxDrawdownFromPeakPct, 0);
  assert.strictEqual(f2.upLegNetBnb, 0.2);
  assert.strictEqual(f2.waveBuyerStillLongPct, 100);
  // asOf 喂入 now：不加新 tick，age 随 asOf 走（禁 Date.now 口径）
  assert.strictEqual(fa.buildFactorMap(TOKEN, T0 + 1000 + 15500).postPeakLowAgeSec, 15.5);
});

check('A2 相等高点不刷新峰/low/age；相等低点不重置 age；严格更低低点重置 age/dd；新峰 low=peak/age=0 且 upLegNet 重算', () => {
  const fa = newTokenFA();
  const P = 1.0e-8;
  feed(fa, [
    tick({ timestamp: T0, price_bnb: P, bnb_amount: 0.3, token_amount: 30, block_number: 200, log_index: 1 }), // peak=1.0e-8, upNet=0.3
    tick({ timestamp: T0 + 2000, price_bnb: 0.8e-8, bnb_amount: 0.05, token_amount: 5, block_number: 201, log_index: 1 }), // low=0.8e-8 @+2s
    tick({ timestamp: T0 + 4000, price_bnb: 0.8e-8, bnb_amount: 0.05, token_amount: 5, block_number: 202, log_index: 1 }), // 相等低点不重置
    tick({ timestamp: T0 + 6000, price_bnb: P, bnb_amount: 0.05, token_amount: 5, block_number: 203, log_index: 1 }), // 相等高点不刷新
  ]);
  let f = fa.buildFactorMap(TOKEN, T0 + 6000);
  assert.strictEqual(f.postPeakLowAgeSec, 4); // 自 +2s 起，不被 +4s 等低刷新
  assert.strictEqual(f.maxDrawdownFromPeakPct, 20);
  assert.strictEqual(f.reboundFromPostPeakLowPct, r2((1.0 / 0.8 - 1) * 100));
  assert.strictEqual(f.upLegNetBnb, 0.3); // 未创新高，锁存不变
  // 更低低点 0.7e-8 @+8s
  fa.processTick(tick({ timestamp: T0 + 8000, price_bnb: 0.7e-8, bnb_amount: 0.05, token_amount: 5, block_number: 204, log_index: 1 }), { emitFactors: false });
  f = fa.buildFactorMap(TOKEN, T0 + 10000);
  assert.strictEqual(f.postPeakLowAgeSec, 2);
  assert.strictEqual(f.maxDrawdownFromPeakPct, 30);
  // 新峰 1.2e-8 @+12s：low=peak → age 0 / rebound 0 / dd 0；upLegNet 区间=waveBase(deque 最低=0.7e-8 @+8s)..P1
  fa.processTick(tick({ timestamp: T0 + 12000, price_bnb: 1.2e-8, bnb_amount: 0.4, token_amount: 40, block_number: 205, log_index: 1 }), { emitFactors: false });
  f = fa.buildFactorMap(TOKEN, T0 + 12000);
  assert.strictEqual(f.postPeakLowAgeSec, 0);
  assert.strictEqual(f.reboundFromPostPeakLowPct, 0);
  assert.strictEqual(f.maxDrawdownFromPeakPct, 0);
  // waveBase 是可靠价 deque 最低 0.7e-8(+8s) 的 tick（seq），区间旧行 0.05+0.05+0.05+0.05 卖/买计算：
  // +8s tick buy 0.05 + +12s buy 0.4 = 0.45（不含其后?）；+2s/+4s/+6s 在 waveBase 之前
  assert.strictEqual(f.upLegNetBnb, 0.45);
});

check('A3 尘 tick<0.001 不进状态/不建峰/不入数据面；非可靠价 0.001~0.002 入数据面但不建峰', () => {
  const fa = newTokenFA();
  feed(fa, [
    tick({ timestamp: T0, price_bnb: 1.0e-8, bnb_amount: 0.0005, token_amount: 5, block_number: 300, log_index: 1 }), // dust
    tick({ timestamp: T0 + 1000, price_bnb: 1.0e-8, bnb_amount: 0.0015, token_amount: 15, block_number: 302, log_index: 1 }), // 非可靠数据面
    tick({ timestamp: T0 + 2000, price_bnb: 1.0e-8, bnb_amount: 0.3, token_amount: 30, block_number: 303, log_index: 1 }), // 首可靠峰（waveBase=自身）
  ]);
  let f = fa.buildFactorMap(TOKEN, T0 + 2000);
  assert.strictEqual(f.upLegNetBnb, 0.3); // 尘不入；非可靠在 waveBase 之前不入区间
  assert.strictEqual(f.waveBuyerStillLongPct, 100); // 首峰前数据面买行钱包仅 0xwA
  // 新峰：价格更高，waveBase 仍首峰（最低）；区间包含非可靠行 0.0015
  fa.processTick(tick({ timestamp: T0 + 3000, price_bnb: 1.1e-8, bnb_amount: 0.2, token_amount: 20, block_number: 304, log_index: 1 }), { emitFactors: false });
  f = fa.buildFactorMap(TOKEN, T0 + 3000);
  assert.strictEqual(f.upLegNetBnb, 0.5); // 0.3 + 0.2（非可靠行 0.0015 在旧峰之前，不在 waveBase..P1）
  // 把非可靠行放在 waveBase 与 P1 之间：新票
  const fa2 = newTokenFA();
  feed(fa2, [
    tick({ timestamp: T0, price_bnb: 1.0e-8, bnb_amount: 0.3, token_amount: 30, block_number: 310, log_index: 1 }), // peak (lowest price -> waveBase)
    tick({ timestamp: T0 + 1000, price_bnb: 1.05e-8, bnb_amount: 0.0015, token_amount: 15, block_number: 311, log_index: 1 }), // non-reliable buy +0.0015
    tick({ timestamp: T0 + 2000, price_bnb: 1.05e-8, trade_type: 'sell', bnb_amount: 0.0012, token_amount: 12, block_number: 312, log_index: 1 }), // non-reliable sell -0.0012
    tick({ timestamp: T0 + 3000, price_bnb: 1.2e-8, bnb_amount: 0.1, token_amount: 10, block_number: 313, log_index: 1 }), // new peak
  ]);
  const f2 = fa2.buildFactorMap(TOKEN, T0 + 3000);
  assert.strictEqual(f2.upLegNetBnb, r4(0.3 + 0.0015 - 0.0012 + 0.1));
});

check('A4 outlier 不入数据面/可靠链；DB price_outlier=false 但 acceptPrice 拒绝行入数据面不入可靠链（静态 prefBuy/prefSell 口径）', () => {
  // (1) 显式 row flag outlier=true 不入数据面
  const fa = newTokenFA();
  feed(fa, [
    tick({ timestamp: T0, price_bnb: 1.0e-8, bnb_amount: 0.3, token_amount: 30, block_number: 400, log_index: 1 }),
    tick({ timestamp: T0 + 1000, price_bnb: 1.05e-8, bnb_amount: 5.0, token_amount: 500, block_number: 401, log_index: 1, price_outlier: true }),
    tick({ timestamp: T0 + 2000, price_bnb: 1.2e-8, bnb_amount: 0.2, token_amount: 20, block_number: 402, log_index: 1 }),
  ]);
  let f = fa.buildFactorMap(TOKEN, T0 + 2000);
  assert.strictEqual(f.upLegNetBnb, 0.5); // 5.0 被排除；waveBase=首可靠 1e-8（deque 最旧/最低）→ 0.3? 实际上 pop>= 保留相等中最新? 仅一个 1e-8 → 0.3+0.2=0.5
  // (2) 计算 outlier（无 row flag，3000x 尖价；前置 ≥3 笔已接受价）：被 acceptPrice 拒绝 → 不入可靠/数据面
  const fa2 = newTokenFA();
  feed(fa2, [
    tick({ timestamp: T0, price_bnb: 1.0e-8, bnb_amount: 0.3, token_amount: 30, block_number: 410, log_index: 1 }),
    tick({ timestamp: T0 + 500, price_bnb: 1.0e-8, bnb_amount: 0.1, token_amount: 10, block_number: 411, log_index: 1 }),
    tick({ timestamp: T0 + 800, price_bnb: 1.0e-8, bnb_amount: 0.05, token_amount: 5, block_number: 411, log_index: 2 }),
    tick({ timestamp: T0 + 1000, price_bnb: 3.0e-5, bnb_amount: 5.0, token_amount: 500, block_number: 412, log_index: 1 }), // 3000x outlier
    tick({ timestamp: T0 + 2000, price_bnb: 1.2e-8, bnb_amount: 0.2, token_amount: 20, block_number: 413, log_index: 1 }),
  ]);
  f = fa2.buildFactorMap(TOKEN, T0 + 2000);
  assert.strictEqual(f.maxDrawdownFromPeakPct, 0); // 3000x 未成为峰
  assert.strictEqual(f.upLegNetBnb, r4(0.05 + 0.2)); // waveBase=最新相等低 1e-8(+800ms) → 0.05+0.2；outlier 行不入数据面
  // (3) DB 行 flag=false 且被本引擎 acceptPrice 拒绝：数据面含、可靠价链不含
  const fa3 = newTokenFA();
  feed(fa3, [
    tick({ timestamp: T0, price_bnb: 1.0e-8, bnb_amount: 0.3, token_amount: 30, block_number: 420, log_index: 1 }),
    tick({ timestamp: T0 + 500, price_bnb: 1.0e-8, bnb_amount: 0.1, token_amount: 10, block_number: 421, log_index: 1 }),
    tick({ timestamp: T0 + 800, price_bnb: 1.0e-8, bnb_amount: 0.05, token_amount: 5, block_number: 421, log_index: 2 }),
    tick({ timestamp: T0 + 1000, price_bnb: 3.0e-5, bnb_amount: 5.0, token_amount: 500, block_number: 422, log_index: 1, price_outlier: false }),
    tick({ timestamp: T0 + 2000, price_bnb: 1.2e-8, bnb_amount: 0.2, token_amount: 20, block_number: 423, log_index: 1 }),
  ]);
  f = fa3.buildFactorMap(TOKEN, T0 + 2000);
  assert.strictEqual(f.maxDrawdownFromPeakPct, 0); // 拒绝行不进可靠链（不是峰）
  assert.strictEqual(f.upLegNetBnb, r4(0.05 + 5.0 + 0.2)); // 但数据面含该行（与静态 pref 数组一致）
  // waveBuyerSet 也含该拒绝行的钱包：P1 为最后一行 → 0..P1 买入钱包 A/B/C 全在集合且净>0 → 100%
  const fa5 = newTokenFA();
  feed(fa5, [
    tick({ timestamp: T0, price_bnb: 1.0e-8, bnb_amount: 0.3, token_amount: 30, sender_address: '0xA', trader_address: '0xA', block_number: 430, log_index: 1 }),
    tick({ timestamp: T0 + 500, price_bnb: 1.0e-8, bnb_amount: 0.1, token_amount: 10, sender_address: '0xA', trader_address: '0xA', block_number: 431, log_index: 1 }),
    tick({ timestamp: T0 + 800, price_bnb: 1.0e-8, bnb_amount: 0.05, token_amount: 5, sender_address: '0xA', trader_address: '0xA', block_number: 431, log_index: 2 }),
    tick({ timestamp: T0 + 1000, price_bnb: 3.0e-5, bnb_amount: 5.0, token_amount: 500, sender_address: '0xB', trader_address: '0xB', block_number: 432, log_index: 1, price_outlier: false }),
    tick({ timestamp: T0 + 2000, price_bnb: 1.2e-8, bnb_amount: 0.2, token_amount: 20, sender_address: '0xC', trader_address: '0xC', block_number: 433, log_index: 1 }),
  ]);
  const f5 = fa5.buildFactorMap(TOKEN, T0 + 2000);
  assert.strictEqual(f5.waveBuyerStillLongPct, 100);
  assert.strictEqual(f5.upLegNetBnb, r4(0.05 + 5.0 + 0.2));
});

check('A5 chainLate：迟到旧块不进可靠链（不刷新峰/低点），数据面照计（流量段语义）；180s 窗口边界与并列最低取最晚', () => {
  const fa = newTokenFA();
  feed(fa, [
    tick({ timestamp: T0, price_bnb: 1.0e-8, bnb_amount: 0.3, token_amount: 30, block_number: 500, log_index: 5 }), // peak
    tick({ timestamp: T0 + 1000, price_bnb: 0.9e-8, bnb_amount: 0.1, token_amount: 10, block_number: 501, log_index: 1 }), // low 0.9
    // 迟到旧块（bn 500 < 501? 实际 _lastChainBlock=501, logIdx 2 <= lastLog 1? use bn 500 li 9 < lastBlock 501）
    tick({ timestamp: T0 + 1200, price_bnb: 0.5e-8, bnb_amount: 0.05, token_amount: 5, block_number: 500, log_index: 99 }), // chainLate 低假价
  ]);
  let f = fa.buildFactorMap(TOKEN, T0 + 1200);
  assert.strictEqual(f.maxDrawdownFromPeakPct, 10); // 0.5e-8 未成为 low
  assert.strictEqual(f.postPeakLowAgeSec, 0.2); // low 时刻仍 +1s
  assert.strictEqual(f.upLegNetBnb, 0.3); // 锁存
  // 180s 窗口：两可靠低价并列取最晚（pop>=），新峰时 waveBase 落在较晚并列低点
  const fa2 = newTokenFA();
  feed(fa2, [
    tick({ timestamp: T0, price_bnb: 1.0e-8, bnb_amount: 0.3, token_amount: 30, block_number: 510, log_index: 1 }), // peak; later waveBase?
    tick({ timestamp: T0 + 1000, price_bnb: 0.8e-8, bnb_amount: 0.2, token_amount: 20, block_number: 511, log_index: 1 }), // low1 0.8
    tick({ timestamp: T0 + 2000, price_bnb: 0.8e-8, bnb_amount: 0.1, token_amount: 10, block_number: 512, log_index: 1 }), // low2 equal 0.8 (latest tie)
    tick({ timestamp: T0 + 3000, price_bnb: 1.2e-8, bnb_amount: 0.4, token_amount: 40, block_number: 513, log_index: 1 }), // new peak
  ]);
  f = fa2.buildFactorMap(TOKEN, T0 + 3000);
  // waveBase = low2 (+2s) → 区间 = +2s(+0.1) + +3s(+0.4) = 0.5（low1 0.2 被排除）
  assert.strictEqual(f.upLegNetBnb, 0.5);
  // 超过 180s 的最低价被移出 deque：tick at +181s lower price then new peak +182s
  const fa3 = newTokenFA();
  feed(fa3, [
    tick({ timestamp: T0, price_bnb: 1.0e-8, bnb_amount: 0.3, token_amount: 30, block_number: 520, log_index: 1 }),
    tick({ timestamp: T0 + 1000, price_bnb: 0.5e-8, bnb_amount: 2.0, token_amount: 200, block_number: 521, log_index: 1 }), // very low at old time
    tick({ timestamp: T0 + 190000, price_bnb: 0.9e-8, bnb_amount: 0.1, token_amount: 10, block_number: 540, log_index: 1 }),
    tick({ timestamp: T0 + 191000, price_bnb: 1.2e-8, bnb_amount: 0.2, token_amount: 20, block_number: 541, log_index: 1 }), // new peak
  ]);
  f = fa3.buildFactorMap(TOKEN, T0 + 191000);
  // 180s 窗只含 ts >= 11000 → 0.9e-8(+190s) 为 waveBase → 区间=0.1+0.2=0.3
  assert.strictEqual(f.upLegNetBnb, 0.3);
});

// ─────────── B. 200 随机序列 vs 独立暴力参考 ───────────
console.log('B. 200 组随机序列 vs 独立暴力参考实现');
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function bruteRef(rows, now) {
  // rows: data-plane rows sorted feed order. Independent static-style recompute (no incremental state).
  const all = rows.map((r, idx) => ({ idx, ...r }));
  let recent = [];
  const reliable = [];
  for (const r of all) {
    let accepted = true;
    if (recent.length >= 3) {
      const s = [...recent, r.price].sort((a, b) => a - b);
      const mid = s[Math.floor(s.length / 2)];
      if (mid > 0 && (r.price > mid * 1000 || r.price < mid / 1000)) accepted = false;
    }
    if (accepted) { recent.push(r.price); if (recent.length > 5) recent.shift(); }
    const rel = accepted && r.price > 0 && r.bnb >= 0.002 && r.bnb >= 0.001;
    if (rel) reliable.push({ idx: r.idx, ts: r.ts, price: r.price });
  }
  // data-plane rows exactly = rows (caller supplies only data-plane rows)
  const prefBuy = [0], prefSell = [0];
  for (const r of all) {
    prefBuy.push(prefBuy[prefBuy.length - 1] + (r.buy ? r.bnb : 0));
    prefSell.push(prefSell[prefSell.length - 1] + (r.buy ? 0 : r.bnb));
  }
  let peak = 0, low = 0, lowAt = 0, peakIdx = -1, upNet = null, hasPeak = false;
  const dq = [];
  for (const rt of reliable) {
    while (dq.length && dq[dq.length - 1].price >= rt.price) dq.pop();
    dq.push(rt);
    while (dq.length && dq[0].ts < rt.ts - 180000) dq.shift();
    if (!hasPeak || rt.price > peak) {
      hasPeak = true; peak = rt.price; peakIdx = rt.idx; low = rt.price; lowAt = rt.ts;
      const wb = dq[0];
      upNet = r4((prefBuy[peakIdx + 1] - prefBuy[wb.idx]) - (prefSell[peakIdx + 1] - prefSell[wb.idx]));
    } else if (rt.price < low) {
      low = rt.price; lowAt = rt.ts;
    }
  }
  let waveSet = null, stillLongPct = null;
  if (hasPeak) {
    waveSet = new Set();
    for (let k = 0; k <= peakIdx; k++) if (all[k].buy && all[k].wallet) waveSet.add(all[k].wallet);
    if (waveSet.size > 0) {
      const net = new Map();
      for (const r of all) {
        if (!r.wallet || !(r.tok > 0)) continue;
        net.set(r.wallet, (net.get(r.wallet) || 0) + (r.buy ? r.tok : -r.tok));
      }
      let c = 0;
      for (const w of waveSet) if ((net.get(w) || 0) > 0) c++;
      stillLongPct = r1(100 * c / waveSet.size);
    }
  }
  const lastRel = reliable.length ? reliable[reliable.length - 1].price : 0;
  return {
    postPeakLowAgeSec: hasPeak ? r2(Math.max(0, (now - lowAt) / 1000)) : null,
    reboundFromPostPeakLowPct: hasPeak && low > 0 && lastRel > 0 ? r2((lastRel / low - 1) * 100) : null,
    maxDrawdownFromPeakPct: hasPeak ? r2((peak - low) / peak * 100) : null,
    upLegNetBnb: hasPeak ? upNet : null,
    waveBuyerStillLongPct: stillLongPct,
  };
}
check('B1 200 组随机序列（含相等价/180s 跨窗/非可靠行/多钱包/随机买卖）逐键 Object.is ≡ 暴力参考', () => {
  const rnd = mulberry32(20261221);
  let checked = 0;
  for (let k = 0; k < 200; k++) {
    const fa = newTokenFA();
    const n = 6 + Math.floor(rnd() * 26);
    const nW = 1 + Math.floor(rnd() * 5);
    let ts = T0 + Math.floor(rnd() * 5000);
    let price = 1e-8;
    const rows = [];
    const ticks = [];
    for (let i = 0; i < n; i++) {
      ts += Math.floor(rnd() < 0.15 ? 30000 + rnd() * 200000 : 500 + rnd() * 3000);
      // 价格随机游走（±30%）+ 偶发相等价 + 小概率回落
      const roller = rnd();
      if (roller < 0.12) { /* equal price */ }
      else if (roller < 0.6) price *= 1 + rnd() * 0.25;
      else price *= 0.72 + rnd() * 0.26;
      price = Math.max(1e-9, price);
      const isBuy = rnd() < 0.58;
      const dustRoll = rnd();
      let bnb;
      if (dustRoll < 0.08) bnb = 0.0002 + rnd() * 0.0007; // dust excluded
      else if (dustRoll < 0.35) bnb = 0.001 + rnd() * 0.0009; // non-reliable data plane
      else bnb = 0.002 + rnd() * 0.8;
      const wallet = 'w' + Math.floor(rnd() * nW);
      const tok = bnb > 0.001 ? Math.max(0, Math.round((bnb / price) / 1e6) * 1e6 / 1e6) : 0;
      const t = tick({
        timestamp: ts, trade_type: isBuy ? 'buy' : 'sell', price_bnb: price, bnb_amount: bnb,
        token_amount: tok, sender_address: wallet, trader_address: wallet,
        block_number: 10000 + k * 100 + i, log_index: 1, tx_hash: `0xr${k}_${i}`, price_outlier: false,
      });
      ticks.push(t);
      if (bnb >= 0.001 && price > 0) {
        rows.push({ ts, price, bnb, buy: isBuy, wallet, tok });
      }
    }
    feed(fa, ticks);
    const now = ts + Math.floor(rnd() * 5000);
    const got = pick(fa.buildFactorMap(TOKEN, now));
    const want = bruteRef(rows, now);
    // buyTickBnb 单独由 anchor 语义规定，不在参考内
    delete got.buyTickBnb;
    assert.deepStrictEqual(got, want, `第 ${k} 组（${n} tick / ${rows.length} data rows）`);
    checked++;
  }
  assert.strictEqual(checked, 200);
});

// ─────────── C. full vs subset ───────────
console.log('C. full vs subset 快路径 / cheap 预筛键');
check('C1 六键在 _SUBSET_FAST_KEY_LIST / _TRIGGER_CHEAP_KEYS；buildTriggerFactorMap 六键 Object.is ≡ full，只返回六键', () => {
  const fa = newTokenFA();
  const rows = [
    tick({ timestamp: T0, price_bnb: 1.0e-8, bnb_amount: 0.3, token_amount: 30, sender_address: 'wA', trader_address: 'wA', block_number: 700, log_index: 1 }),
    tick({ timestamp: T0 + 1000, price_bnb: 0.8e-8, bnb_amount: 0.1, token_amount: 10, sender_address: 'wB', trader_address: 'wB', block_number: 701, log_index: 1 }),
    tick({ timestamp: T0 + 2000, price_bnb: 1.2e-8, bnb_amount: 0.2, token_amount: 20, sender_address: 'wC', trader_address: 'wC', block_number: 702, log_index: 1 }),
  ];
  feed(fa, rows);
  const now = T0 + 2500;
  const full = fa.buildFactorMap(TOKEN, now);
  const sub = fa.buildTriggerFactorMap(TOKEN, now, new Set(NEW_KEYS));
  assert.deepStrictEqual(Object.keys(sub).sort(), [...NEW_KEYS].sort());
  for (const k of NEW_KEYS) assert.ok(Object.is(full[k], sub[k]), `${k}: full=${full[k]} sub=${sub[k]}`);
  const cheap = fa.buildTriggerFactorMap(TOKEN, now, new Set(FA.TRIGGER_CHEAP_KEYS));
  for (const k of NEW_KEYS) {
    assert.ok(FA.TRIGGER_CHEAP_KEYS.includes(k), `cheap 清单缺 ${k}`);
    assert.ok(Object.is(full[k], cheap[k]), `cheap ${k}: full=${full[k]} cheap=${cheap[k]}`);
  }
  // getFactorKeys 自动收六键
  const keys = new FA({}).getFactorKeys();
  for (const k of NEW_KEYS) assert.ok(keys.has(k), `getFactorKeys 缺 ${k}`);
});

// ─────────── D. 两阶段/乱序/首评滞后 ───────────
console.log('D. 直推 vs defer 两阶段 / 乱序收敛 / completeness 守卫');
function scenarioTicks() {
  return [
    tick({ timestamp: T0, price_bnb: 1.0e-8, bnb_amount: 0.3, token_amount: 30, sender_address: '0xA', trader_address: '0xr', block_number: 800, log_index: 1, tx_hash: '0xd1' }),
    tick({ timestamp: T0 + 1000, price_bnb: 0.8e-8, bnb_amount: 0.1, token_amount: 10, sender_address: '0xB', trader_address: '0xr', block_number: 801, log_index: 1, tx_hash: '0xd2' }),
    tick({ timestamp: T0 + 2000, price_bnb: 1.2e-8, bnb_amount: 0.2, token_amount: 20, sender_address: '0xC', trader_address: '0xr', block_number: 802, log_index: 1, tx_hash: '0xd3' }),
    tick({ timestamp: T0 + 3000, price_bnb: 1.2e-8, trade_type: 'sell', bnb_amount: 0.05, token_amount: 5, sender_address: '0xA', trader_address: '0xr', block_number: 803, log_index: 1, tx_hash: '0xd4' }),
    tick({ timestamp: T0 + 4000, price_bnb: 1.05e-8, bnb_amount: 0.15, token_amount: 15, sender_address: '0xD', trader_address: '0xr', block_number: 804, log_index: 1, tx_hash: '0xd5' }),
  ];
}
check('D1 直推 ≡ 两阶段 defer（价格段先/钱包段后，含 sender 后补）；乱序钱包段 5 种排列终态六键逐位相同', () => {
  const now = T0 + 5000;
  const rows = scenarioTicks();
  const direct = newTokenFA();
  feed(direct, rows);
  const want = pick(direct.buildFactorMap(TOKEN, now));
  assert.strictEqual(want.waveBuyerStillLongPct, r1(100 * 4 / 4)); // A/B/C/D 买行、A 卖 5 < 买 30 → 全正? D net 15>0
  // 价格为 1.2e-8 的新峰在 tick3；waveBuyerSet = buys rows 0..2 (A,B,C)；钱包净持仓到当前帧：A 30-5=25>0、B 10>0、C 20>0、D 15 不在首波集合
  // → 3/3 = 100%
  const orders = [
    [0, 1, 2, 3, 4],
    [4, 3, 2, 1, 0],
    [2, 0, 4, 1, 3],
    [1, 4, 0, 3, 2],
    [3, 1, 0, 2, 4],
  ];
  for (const ord of orders) {
    const fa = newTokenFA();
    // 价格段先喂（sender 故意置空模拟 collector 未解析），钱包段再按 ord 乱序回推真 sender
    for (const r of rows) fa.processTick(Object.assign({}, r, { sender_address: null, trader_address: '0xrouter' }), { deferWallet: true, emitFactors: false });
    // 价格段刚喂完：pending>0 → waveBuyerStillLongPct null fail-closed；价格键已可得
    const mid = fa.buildFactorMap(TOKEN, now);
    assert.strictEqual(mid.waveBuyerStillLongPct, null, 'pending 未清空须 fail-closed null');
    assert.strictEqual(mid.maxDrawdownFromPeakPct, want.maxDrawdownFromPeakPct);
    for (let i = 0; i < ord.length - 1; i++) {
      fa.applyWalletTick(rows[ord[i]], { emitFactors: false });
      if (i < ord.length - 2) assert.strictEqual(fa.buildFactorMap(TOKEN, now).waveBuyerStillLongPct, null, '仍 pending 须 null');
    }
    fa.applyWalletTick(rows[ord[ord.length - 1]], { emitFactors: false });
    assert.strictEqual(fa._states.get(TOKEN)._eprPendingCount, 0);
    const got = pick(fa.buildFactorMap(TOKEN, now));
    assert.deepStrictEqual(got, want, `乱序 ${ord.join(',')}`);
  }
});
check('D2 乱序钱包段：P1 边界前才到的老买行（链序键 ≤ P1）回溯入集合；边界后的买行不入', () => {
  // 先喂价格段（全部），再乱序钱包段：最后才回推 tick0 的老买单（链序键 ≤ P1）
  const now = T0 + 5000;
  const rows = scenarioTicks();
  const fa = newTokenFA();
  for (const r of rows) fa.processTick(Object.assign({}, r, { sender_address: null, trader_address: '0xrouter' }), { deferWallet: true, emitFactors: false });
  for (const r of [...rows].reverse()) fa.applyWalletTick(r, { emitFactors: false });
  assert.strictEqual(fa.buildFactorMap(TOKEN, now).waveBuyerStillLongPct, 100);
});
check('D3 首评滞后语义锁定：defer 价格段后所有 wallet 未 Apply 时 waveBuyerStillLongPct=null（不冒充）；apply 后重评得值', () => {
  const fa = newTokenFA();
  const rows = scenarioTicks();
  for (const r of rows) fa.processTick(Object.assign({}, r, { sender_address: null, trader_address: '0xrouter' }), { deferWallet: true, emitFactors: false });
  assert.strictEqual(fa.buildFactorMap(TOKEN, T0 + 5000).waveBuyerStillLongPct, null);
  fa.applyWalletTick(rows[4], { emitFactors: false });
  assert.strictEqual(fa.buildFactorMap(TOKEN, T0 + 5000).waveBuyerStillLongPct, null);
  for (let i = 0; i < 4; i++) fa.applyWalletTick(rows[i], { emitFactors: false });
  assert.strictEqual(fa.buildFactorMap(TOKEN, T0 + 5000).waveBuyerStillLongPct, 100);
});
check('D4 walletNet 数据面严格排除 outlier 行（不得复用含 outlier 的 _walletNetTokens）：outlier 买的钱包不在集合/不净多', () => {
  const fa = newTokenFA();
  feed(fa, [
    tick({ timestamp: T0, price_bnb: 1.0e-8, bnb_amount: 0.3, token_amount: 30, sender_address: '0xA', trader_address: '0xA', block_number: 900, log_index: 1, tx_hash: '0xe1' }),
    tick({ timestamp: T0 + 1000, price_bnb: 1.0e-8, bnb_amount: 0.5, token_amount: 50, sender_address: '0xB', trader_address: '0xB', block_number: 901, log_index: 1, tx_hash: '0xe2', price_outlier: true }),
    tick({ timestamp: T0 + 2000, price_bnb: 1.1e-8, bnb_amount: 0.2, token_amount: 20, sender_address: '0xC', trader_address: '0xC', block_number: 902, log_index: 1, tx_hash: '0xe3' }),
  ]);
  const f = fa.buildFactorMap(TOKEN, T0 + 2000);
  // outlier B 行不入数据面 → 首波集合 {A,C}，均净>0 → 100；B 不在集合
  assert.strictEqual(f.waveBuyerStillLongPct, 100);
  // 若 B 被错计入集合且净>0 也还是 100，需构造 B 卖出清仓影响：B outlier 买单 + 非 outlier 卖单：
  const fa2 = newTokenFA();
  feed(fa2, [
    tick({ timestamp: T0, price_bnb: 1.0e-8, bnb_amount: 0.3, token_amount: 30, sender_address: '0xA', trader_address: '0xA', block_number: 910, log_index: 1 }),
    tick({ timestamp: T0 + 1000, price_bnb: 1.0e-8, bnb_amount: 0.5, token_amount: 50, sender_address: '0xB', trader_address: '0xB', block_number: 911, log_index: 1, price_outlier: true }),
    tick({ timestamp: T0 + 2000, price_bnb: 1.1e-8, trade_type: 'sell', bnb_amount: 0.4, token_amount: 40, sender_address: '0xB', trader_address: '0xB', block_number: 912, log_index: 1 }),
  ]);
  const f2 = fa2.buildFactorMap(TOKEN, T0 + 2000);
  // 数据面 B 的 sell 使其 net -40；若错误把 outlier buy 计入 B net 则 +50-40=+10>0；
  // 正确：B 从无数据面买行（outlier 被排除）→ 不在 waveBuyerSet → 集合只有 A → 100%
  assert.strictEqual(f2.waveBuyerStillLongPct, 100);
});

// ─────────── E. prune / 复流 ───────────
console.log('E. prune / 复流边界');
check('E1 prune 删 state 后复流重建：新键从空态起（无旧峰残留），重新建峰后值重新计算', () => {
  const fa = newTokenFA();
  feed(fa, [
    tick({ timestamp: T0, price_bnb: 1.0e-8, bnb_amount: 0.3, token_amount: 30, sender_address: '0xA', trader_address: '0xA', block_number: 1000, log_index: 1 }),
    tick({ timestamp: T0 + 1000, price_bnb: 1.2e-8, bnb_amount: 0.2, token_amount: 20, sender_address: '0xB', trader_address: '0xB', block_number: 1001, log_index: 1 }),
  ]);
  assert.strictEqual(fa.buildFactorMap(TOKEN, T0 + 1000).maxDrawdownFromPeakPct, 0);
  const pruned = fa.pruneStaleTokens(5000, new Set(), T0 + 100000);
  assert.strictEqual(pruned, 1);
  assert.strictEqual(fa.getTokenState(TOKEN), null);
  fa.registerToken(TOKEN, { createdAtMs: T0 + 200000, totalSupply: 1e9, symbol: 'EPR', platform: 'flap' });
  // 复流前空态
  const before = fa.buildFactorMap(TOKEN, T0 + 200000);
  for (const k of NEW_KEYS) assert.strictEqual(before[k], null);
  // 复流后新数据独立计算
  fa.processTick(tick({ timestamp: T0 + 200000, price_bnb: 2.0e-8, bnb_amount: 0.5, token_amount: 50, sender_address: '0xZ', trader_address: '0xZ', block_number: 1200, log_index: 1 }), { emitFactors: false });
  const after = fa.buildFactorMap(TOKEN, T0 + 205000);
  assert.strictEqual(after.postPeakLowAgeSec, 5);
  assert.strictEqual(after.upLegNetBnb, 0.5);
  assert.strictEqual(after.waveBuyerStillLongPct, 100);
});

// ─────────── F. 源码锁 / null fail-closed ───────────
console.log('F. 源码锁（禁 Date.now）与 null fail-closed');
check('F1 新键实现区域不含 Date.now（now 仅由 buildFactorMap(state, asOf) 入参）', () => {
  const src = fs.readFileSync(FA_PATH, 'utf8');
  const start = src.indexOf('T447 early_pullback_hold_refined 新键（price/wallet 段）');
  const end = src.indexOf('_activityFactors(state, now, neededKeys = null) {', start);
  assert.ok(start > 0 && end > start, '定位新键实现区失败');
  const region = src.slice(start, end);
  assert.ok(!/Date\.now\s*\(/.test(region), '新键实现区出现 Date.now');
  // 读点方法本身也不含 Date.now
  const s2 = src.indexOf('_earlyPullbackHoldFactors(state, now) {');
  const e2 = src.indexOf('\n    }', s2);
  assert.ok(s2 > 0 && e2 > s2);
  assert.ok(!/Date\.now/.test(src.slice(s2, e2)), '_earlyPullbackHoldFactors 不得用 Date.now');
});
check('F2 null fail-closed：所有新键 null/缺失时条件裸比较恒 false（用新 pointType 判据真值验证）', () => {
  const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
  const ce = new ConditionEvaluator();
  const cond = R.EARLY_PULLBACK_HOLD_REFINED_CONDITION;
  assert.strictEqual(ce.evaluate(cond, { tokenAgeSec: 100, athVsFloorPct: 200, maxDrawdownFromPeakPct: 40, mcapFromPeakPct: 30, postPeakLowAgeSec: 20, reboundFromPostPeakLowPct: 5, upLegNetBnb: 8, waveBuyerStillLongPct: 80, buyTickBnb: 0.2, anchorTickIsBuy: 1 }), true);
  for (const k of NEW_KEYS) {
    assert.strictEqual(ce.evaluate(cond, { tokenAgeSec: 100, athVsFloorPct: 200, maxDrawdownFromPeakPct: 40, mcapFromPeakPct: 30, postPeakLowAgeSec: 20, reboundFromPostPeakLowPct: 5, upLegNetBnb: 8, waveBuyerStillLongPct: 80, buyTickBnb: 0.2, anchorTickIsBuy: 1, [k]: null }), false, `${k}=null 应 fail-closed`);
  }
});

// ─────────── G. buyTickBnb ───────────
console.log('G. buyTickBnb（与 anchorTickIsBuy 同趟同锚定序）');
check('G1 同秒同块 tie-break：ts→block_number→log_index；完全同位后入环者胜；anchor 非买单/无行 null', () => {
  const build = (rows) => {
    const fa = newTokenFA();
    feed(fa, rows);
    const f = fa.buildFactorMap(TOKEN, T0 + 1000);
    return { buy: f.buyTickBnb, anchor: f.anchorTickIsBuy };
  };
  // 同秒：块号大者胜
  assert.deepStrictEqual(build([
    tick({ timestamp: T0, trade_type: 'buy', bnb_amount: 0.5, block_number: 100, log_index: 9 }),
    tick({ timestamp: T0, trade_type: 'buy', bnb_amount: 0.2, block_number: 101, log_index: 1 }),
  ]), { buy: 0.2, anchor: 1 });
  // 同秒同块：log_index 大者胜
  assert.deepStrictEqual(build([
    tick({ timestamp: T0, trade_type: 'buy', bnb_amount: 0.5, block_number: 100, log_index: 5 }),
    tick({ timestamp: T0, trade_type: 'buy', bnb_amount: 0.2, block_number: 100, log_index: 9 }),
  ]), { buy: 0.2, anchor: 1 });
  // 完全同位：后入环者胜（买→卖 → null）
  assert.deepStrictEqual(build([
    tick({ timestamp: T0, trade_type: 'buy', bnb_amount: 0.5, block_number: 100, log_index: 7 }),
    tick({ timestamp: T0, trade_type: 'sell', bnb_amount: 0.5, block_number: 100, log_index: 7 }),
  ]), { buy: null, anchor: 0 });
  // 卖→买同坐标：后入环者胜 → buy bnb
  assert.deepStrictEqual(build([
    tick({ timestamp: T0, trade_type: 'sell', bnb_amount: 0.5, block_number: 100, log_index: 7 }),
    tick({ timestamp: T0, trade_type: 'buy', bnb_amount: 0.1452, block_number: 100, log_index: 7 }),
  ]), { buy: 0.1452, anchor: 1 });
  // anchor 非 buy → null
  assert.deepStrictEqual(build([
    tick({ timestamp: T0, trade_type: 'buy', bnb_amount: 0.5, block_number: 100, log_index: 1 }),
    tick({ timestamp: T0 + 1000, trade_type: 'sell', bnb_amount: 0.5, block_number: 101, log_index: 1 }),
  ]), { buy: null, anchor: 0 });
  // 无环行 → null
  const faEmpty = newTokenFA();
  const fEmpty = faEmpty.buildFactorMap(TOKEN, T0);
  assert.strictEqual(fEmpty.buyTickBnb, null);
  assert.strictEqual(fEmpty.anchorTickIsBuy, 0);
});
check('G2 buyTickBnb 原值口径与 0.09995~0.1 边界（不四舍五入为静态 toFixed(4)）：0.09995 保留且条件 false，0.1 true', () => {
  const ce = new ConditionEvaluator();
  const fa = newTokenFA();
  feed(fa, [tick({ timestamp: T0, trade_type: 'buy', bnb_amount: 0.09995, block_number: 100, log_index: 1 })]);
  const f = fa.buildFactorMap(TOKEN, T0);
  assert.strictEqual(f.buyTickBnb, 0.09995);
  assert.strictEqual(ce.evaluate('buyTickBnb >= 0.1', f), false);
  feed(fa, [tick({ timestamp: T0 + 1000, trade_type: 'buy', bnb_amount: 0.1, block_number: 101, log_index: 1 })]);
  const f2 = fa.buildFactorMap(TOKEN, T0 + 1000);
  assert.strictEqual(f2.buyTickBnb, 0.1);
  assert.strictEqual(ce.evaluate('buyTickBnb >= 0.1', f2), true);
  // 锚为买但 bnb=0 → null（缺失/证据为0）
  const fa3 = newTokenFA();
  feed(fa3, [tick({ timestamp: T0, trade_type: 'buy', bnb_amount: 0.0002, block_number: 100, log_index: 1 })]);
  const f3 = fa3.buildFactorMap(TOKEN, T0);
  assert.strictEqual(f3.anchorTickIsBuy, 1);
  assert.strictEqual(f3.buyTickBnb, 0.0002);
  // 0 / 缺失：直接制造 bnb=0 的买行（非尘门上游理论上不喂，但语义须 null）
  const fa4 = newTokenFA();
  feed(fa4, [tick({ timestamp: T0, trade_type: 'buy', bnb_amount: 0, block_number: 100, log_index: 1 })]);
  const f4 = fa4.buildFactorMap(TOKEN, T0);
  assert.strictEqual(f4.anchorTickIsBuy, 1);
  assert.strictEqual(f4.buyTickBnb, null);
});

console.log(`\n_test_early_pullback_hold_refined_factors: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
