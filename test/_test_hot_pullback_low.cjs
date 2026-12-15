#!/usr/bin/env node
'use strict';
// T321 「热门票前期大幅回调低点」（hot_pullback_low）全套单测——零 DB 零网络
// 覆盖：
//   A. FA 回调低点四键（athPullbackDepthPct / bounceFromPullbackLowPct / secSinceAthPeak / riseToAthSec）：
//      真 FA 端到端真值表 / ★创新高即重置 / 尘 tick 不进链 / ★两阶段喂食恰计一次 / now 由入参决定 /
//      缺证据 null / ★200 组随机序列暴力对拍（真 FA ≡ 独立参考实现；既有峰值键 athVsLaunchPct 同步对拍=新键写点不动既有峰值链）/
//      探针收键 / 源码锁（写点恰两处且紧邻可靠价链全时峰更新；预计算块零 Date.now）
//   B. 注册表条目：id / active:false / label / 判据全文 / policy（全豁免+塞单门）/ 版本 PT170 / assertPointTypesValid
//   C. ★排位锁：unfired_low_activity → hot_pullback_low → high_hold_retail → even_liquidity_release → early_liquidity_entry → normal；缺省有效阶梯不变
//   D. 判据九子句边界真值表 + null fail-closed + ★案源读数回归（用户点名的 6 张票：182 仿真重放读数转写——同款形态命中 / 秒拉与深砸不接 如实留档）
//   E. ★★两层同文锁：注册表判据 ≡ 主包 P28 腿判据；无算术运算符；全部因子在 FA 键集；validatePack
//   F. 腿形状锁：末位 P28（P27 退为倒数第二位=既有腿位置 id 不漂移）/ pointType / first / cards:4 / signalGate
//      + ★红线 14（FA preFilter 区间并集不变：新腿票龄区间 [40s,300s] 被既有并集完整覆盖——含做市 / 关做市两种配置）
//   G. 分类端到端：缺省未激活落 normal / 实验级激活归本类型且带 9 键快照 / 现行激活类型全排在本类型之前 /
//      ★同时满足 high_hold_retail 判据的回调低点帧归本类型（排位在前=如实标「回调低点入场」）/
//      ★真 FA 端到端：真实拉升 → 回调 25% → 低点第一笔抬价买单 → 归本类型；四个反例（秒拉 / 深砸 ≥40% / 最新一笔是卖单 / 已反弹 >15%）
//   H. 收益页短名表 POINT_TYPE_SHORT 含本类型且 ≤4 全角宽
process.exitCode = 1; // 待定 promise 不保活时事件循环排空不以 0 假成功（全部跑完才置 0）
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const { POINT_TYPES, POINT_TYPE_VERSION, classifyPointType, assertPointTypesValid, effectivePointTypeActive } = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
const { validatePack } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));

const ID = 'hot_pullback_low';
const LABEL = '热门票前期大幅回调低点：有真实拉升·自高点回落25%~40%·低点第一笔抬价买单';
const COND = 'tokenAgeSec >= 40 AND tokenAgeSec <= 300 AND marketCap >= 13 '
  + 'AND athPullbackDepthPct >= 25 AND athPullbackDepthPct < 40 '
  + 'AND secSinceAthPeak <= 150 AND riseToAthSec >= 60 '
  + 'AND anchorTickIsBuy == 1 AND bounceFromPullbackLowPct >= 1 AND bounceFromPullbackLowPct <= 15';
const KEYS = ['athPullbackDepthPct', 'bounceFromPullbackLowPct', 'secSinceAthPeak', 'riseToAthSec'];
const T0 = 1700000000000;
const DUST = 0.002; // FA minPriceUpdateBnb 缺省：低于此额的 tick 不进可靠价链
const A = '0xabc00000000000000000000000000000000007777';

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const mkFA = () => new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, null);
const mkTick = (addr, { type = 'buy', blk, li = 1, ts, price, bnb = 0.2, w = '0xw1' } = {}) => ({
  token_address: addr, trade_type: type, trader_address: w, sender_address: w, price_bnb: price,
  bnb_amount: bnb, token_amount: price > 0 ? bnb / price : 0, block_number: blk, log_index: li,
  timestamp: ts, tx_hash: `0x${blk}_${li}_${ts}_${w}`, price_outlier: false, platform: 'flap',
});
const four = (f) => KEYS.map((k) => f[k]);
// 真实拉升：0.5s 首笔 10B → 80s 涨到 20B（拉升用时 80s）
const RISE = [{ dt: 0.5, p: 10 }];
for (let s = 5; s <= 80; s += 5) RISE.push({ dt: s, p: 10 + s * 0.125 });
// 逐笔喂价（p=市值 B；价格 = p × 1e-9，按 10 亿供应量换算），在 probe 时刻（该笔喂完后的 asOf=该笔时刻）取因子表
const run = (rows, probe, addr = A, createdAtMs = T0) => {
  const fa = mkFA();
  fa.registerToken(addr, { createdAtMs, totalSupply: 1e9, symbol: 'X', platform: 'flap' });
  const out = {};
  rows.forEach((r, i) => {
    fa.processTick(mkTick(addr, { blk: 100 + i, ts: T0 + r.dt * 1000, price: r.p * 1e-9, type: r.type || 'buy', bnb: r.bnb == null ? 0.2 : r.bnb, w: r.w || `0xw${i}` }), { emitFactors: false });
    if (!probe || probe.has(r.dt)) out[r.dt] = fa.buildFactorMap(addr, T0 + r.dt * 1000);
  });
  return { fa, out };
};

console.log('A. FA 回调低点四键');
check('A1 探针收键：getFactorKeys() 含四键', () => {
  const keys = mkFA().getFactorKeys();
  for (const k of KEYS) assert.ok(keys.has(k), `缺少键 ${k}`);
});
check('A2 真 FA 真值表：拉升用时 / 回撤深度 / 反弹 / 距高点秒数（逐笔精确值）', () => {
  const { out } = run([...RISE, { dt: 81, p: 19, type: 'sell' }, { dt: 100, p: 15, type: 'sell' }, { dt: 101, p: 15.3 }], new Set([80, 81, 100, 101]));
  assert.deepStrictEqual(four(out[80]), [0, 0, 0, 80], '高点上：深度 0 / 反弹 0 / 距高点 0 / 拉升用时 80s');
  assert.deepStrictEqual(four(out[81]), [5, 0, 1, 80], '卖到 19B：深度 5%');
  assert.deepStrictEqual(four(out[100]), [25, 0, 20, 80], '卖到 15B：深度恰 25%（现价=低点 → 反弹 0）');
  assert.deepStrictEqual(four(out[101]), [25, 2, 21, 80], '买单 15.3B：低点仍是 15B（深度不变）、反弹 2%、距高点 21s、拉升用时不变');
  assert.strictEqual(out[101].tokenAgeSec, 101);
  assert.ok(Math.abs(out[101].marketCap - 15.3) < 1e-9, `marketCap=${out[101].marketCap}`);
  assert.strictEqual(out[101].anchorTickIsBuy, 1);
  assert.strictEqual(out[100].anchorTickIsBuy, 0);
});
check('A3 ★创新高即重置：再创新高后深度回 0、反弹回 0、拉升用时与距高点按新高重算；旧低点不再影响', () => {
  const { out } = run([...RISE, { dt: 90, p: 12, type: 'sell' }, { dt: 95, p: 11, type: 'sell' }, { dt: 96, p: 20.5 }, { dt: 100, p: 18.5, type: 'sell' }], new Set([95, 96, 100]));
  assert.deepStrictEqual(four(out[95]), [45, 0, 15, 80], '深跌到 11B：深度 45%');
  assert.deepStrictEqual(four(out[96]), [0, 0, 0, 96], '新高 20.5B：全部重置');
  assert.deepStrictEqual(four(out[100]), [parseFloat((100 * (1 - 18.5 / 20.5)).toFixed(2)), 0, 4, 96], '回落后深度按新高点算');
});
check('A4 尘 tick 不进可靠价链：尘单（<0.002B）低价不改低点（深度 / 反弹不变）；任意接受价轨的既有键 mcapFromPeakPct 如实跟随（两轨刻意分开）', () => {
  const { out } = run([...RISE, { dt: 100, p: 15, type: 'sell' }, { dt: 101, p: 15.3 }, { dt: 102, p: 14, type: 'sell', bnb: 0.001 }], new Set([101, 102]));
  assert.deepStrictEqual(four(out[101]), [25, 2, 21, 80]);
  assert.deepStrictEqual(four(out[102]), [25, 2, 22, 80], '尘单 14B 不改低点');
  assert.strictEqual(out[102].mcapFromPeakPct, 30, '任意接受价轨的回撤键跟到 30%');
});
check('A5 now 由入参决定（禁 Date.now）：同一份 state 换 asOf → 距高点秒数随时钟走，拉升用时 / 深度 / 反弹不变', () => {
  const { fa } = run([...RISE, { dt: 100, p: 15, type: 'sell' }]);
  const at = (sec) => fa.buildFactorMap(A, T0 + sec * 1000);
  assert.strictEqual(at(200).secSinceAthPeak, 120);
  assert.strictEqual(at(400).secSinceAthPeak, 320);
  assert.deepStrictEqual(four(at(400)), [25, 0, 320, 80]);
  assert.strictEqual(at(50).secSinceAthPeak, -30, 'asOf 早于高点时不取绝对值不冒充（调用方自担）');
});
check('A6 缺证据方向：只有尘 tick（未见可靠价）→ 四键全 null（裸比较恒 false）；创建锚缺失（置 0）→ 仅拉升用时 null', () => {
  const { out } = run([{ dt: 1, p: 10, bnb: 0.001 }, { dt: 2, p: 9, bnb: 0.001 }], new Set([2]));
  assert.deepStrictEqual(four(out[2]), [null, null, null, null]);
  // registerToken 缺创建锚时会落成 Date.now()（生产里恒有值）——这里把 state 的创建锚置 0 来测缺证据方向
  const B2 = '0xabc00000000000000000000000000000000008888';
  const noC = run([{ dt: 1, p: 10 }, { dt: 60, p: 8, type: 'sell' }], null, B2);
  noC.fa._states.get(B2).createdAtMs = 0;
  assert.deepStrictEqual(four(noC.fa.buildFactorMap(B2, T0 + 60000)), [20, 0, 59, null]);
});
check('A7 ★两阶段喂食（deferWallet）：价格段先喂、钱包段乱序回推 → 四键与直推逐位全等（写点只在价格段=每 tick 恰计一次）', () => {
  const rows = [...RISE, { dt: 90, p: 17, type: 'sell' }, { dt: 100, p: 15, type: 'sell' }, { dt: 101, p: 15.3 }, { dt: 104, p: 14.2, type: 'sell' }, { dt: 110, p: 15 }];
  const dFA = run(rows, null).fa;
  const B = '0xabc00000000000000000000000000000000009999';
  const eFA = mkFA();
  eFA.registerToken(B, { createdAtMs: T0, totalSupply: 1e9, symbol: 'E', platform: 'flap' });
  const buf = [];
  rows.forEach((r, i) => {
    const t = mkTick(B, { blk: 100 + i, ts: T0 + r.dt * 1000, price: r.p * 1e-9, type: r.type || 'buy', bnb: 0.2, w: `0xw${i}` });
    const res = eFA.processTick({ ...t, trader_address: '0xrouter', sender_address: null }, { emitFactors: false, deferWallet: true });
    buf.push({ ...t, price_accepted: res.priceAccepted });
  });
  for (const t of buf.reverse()) eFA.applyWalletTick(t);
  for (const sec of [80, 90, 100, 101, 104, 110, 300]) {
    assert.deepStrictEqual(four(eFA.buildFactorMap(B, T0 + sec * 1000)), four(dFA.buildFactorMap(A, T0 + sec * 1000)), `asOf=${sec}s`);
  }
});
check('A8 ★暴力对拍：200 组随机价格序列（同秒并列 / 尘单 / 买卖混合 / 新高复位）——真 FA 四键 ≡ 独立参考实现；既有峰值键 athVsLaunchPct 同步对拍', () => {
  let seed = 20261215;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  let compared = 0;
  for (let trial = 0; trial < 200; trial++) {
    const addr = '0xabc0000000000000000000000000000' + String(trial).padStart(8, '0');
    const fa = mkFA();
    fa.registerToken(addr, { createdAtMs: T0, totalSupply: 1e9, symbol: 'Z', platform: 'flap' });
    const n = 5 + Math.floor(rnd() * 60);
    let t = 0, price = 10;
    let peak = null, peakAt = null, low = null, first = null, lastRel = null; // 参考实现：只在可靠价 tick 上维护
    for (let i = 0; i < n; i++) {
      t += rnd() < 0.2 ? 0 : Math.floor(rnd() * 12); // 同秒并列 20%
      price = Math.max(1, price * (1 + (rnd() - 0.5) * 0.2)); // ±10% 随机游走
      const bnb = rnd() < 0.12 ? 0.001 : 0.05 + rnd() * 0.4; // 12% 尘单
      const p8 = Math.round(price * 100) / 100; // 价格步长 0.01B（消浮点噪声）
      const type = rnd() < 0.5 ? 'buy' : 'sell';
      fa.processTick(mkTick(addr, { blk: 100 + i, ts: T0 + t * 1000, price: p8 * 1e-9, bnb, type, w: `0xw${i % 7}` }), { emitFactors: false });
      const rel = bnb >= DUST;
      if (rel) {
        if (first === null) first = p8;
        if (peak === null || p8 > peak) { peak = p8; peakAt = t; low = p8; } else if (p8 < low) low = p8;
        lastRel = p8;
      }
      if (i % 7 === 6 || i === n - 1) {
        const asOf = t + Math.floor(rnd() * 40);
        const f = fa.buildFactorMap(addr, T0 + asOf * 1000);
        const ref = peak === null ? [null, null, null, null] : [
          parseFloat((100 * (1 - low / peak)).toFixed(2)),
          parseFloat((100 * (lastRel / low - 1)).toFixed(2)),
          Number((asOf - peakAt).toFixed(1)),
          Number(peakAt.toFixed(1)),
        ];
        if (rel) assert.deepStrictEqual(four(f), ref, `trial=${trial} i=${i} asOf=${asOf}`);
        if (peak !== null) assert.strictEqual(f.athVsLaunchPct, parseFloat((((peak / first) - 1) * 100).toFixed(2)), `trial=${trial} athVsLaunchPct（既有峰值键不受新写点影响）`);
        compared++;
      }
    }
  }
  assert.ok(compared >= 200, `对拍次数 ${compared}`);
});
check('A9 源码锁：_relLowSinceAthBnb 写点恰两处且都紧跟可靠价链全时峰更新；四键预计算块零 Date.now；state 初值在册', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'), 'utf8');
  assert.strictEqual(src.split('_relLowSinceAthBnb = priceBnb').length - 1, 2, '写点应恰两处（创新高重置 + 新低）');
  const iRel = src.indexOf('const priceReliable =');
  const iPeak = src.indexOf('state._relHighestAt = ts;');
  const iW1 = src.indexOf('_relLowSinceAthBnb = priceBnb');
  const iW2 = src.lastIndexOf('_relLowSinceAthBnb = priceBnb');
  assert.ok(0 < iRel && iRel < iPeak && iPeak < iW1 && iW1 - iPeak < 400 && iW2 > iW1 && iW2 - iW1 < 400, '两处写点须在 priceReliable 块内、紧邻全时峰更新');
  assert.ok(/_relLowSinceAthBnb: 0,\s+\/\/ T321/.test(src), 'state 初值');
  const iA = src.indexOf('// T321 回调低点四键（「热门票前期大幅回调低点」');
  const iB = src.indexOf('const factors = {', iA);
  assert.ok(iA > 0 && iB > iA && iB - iA < 2500, '预计算块定位');
  assert.ok(!/Date\.now\s*\(/.test(src.slice(iA, iB)), '预计算块不得调用 Date.now()');
});

console.log('B. 注册表条目');
const ENTRY = POINT_TYPES.find((t) => t.id === ID);
check('B1 条目存在 / active:false / label / 判据全文 / policy 全豁免+塞单门', () => {
  assert.ok(ENTRY, '注册表缺少 hot_pullback_low');
  assert.strictEqual(ENTRY.active, false);
  assert.strictEqual(ENTRY.label, LABEL);
  assert.strictEqual(ENTRY.condition, COND);
  assert.deepStrictEqual(ENTRY.policy, { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' });
});
check('B2 版本 PT171（PT170=T321 本类型；PT171=T319 续二 mm_early_confirm）且 assertPointTypesValid 过 FA 真键集', () => {
  assert.strictEqual(POINT_TYPE_VERSION, 'PT171');
  assertPointTypesValid([...mkFA().getFactorKeys()]);
});

console.log('C. 排位锁');
check('C1 排位：mm_early_confirm（T319 续二）→ unfired_low_activity → hot_pullback_low → high_hold_retail → even_liquidity_release → early_liquidity_entry → normal；共 16 类型、id 唯一', () => {
  const ids = POINT_TYPES.map((t) => t.id);
  const idx = ids.indexOf(ID);
  assert.strictEqual(ids[idx - 1], 'unfired_low_activity');
  assert.strictEqual(ids[ids.indexOf('unfired_low_activity') - 1], 'mm_early_confirm');
  assert.strictEqual(ids[idx + 1], 'high_hold_retail');
  assert.strictEqual(ids[idx + 2], 'even_liquidity_release');
  assert.strictEqual(ids[idx + 3], 'early_liquidity_entry');
  assert.strictEqual(ids[ids.length - 1], 'normal');
  assert.strictEqual(POINT_TYPES.length, 16);
  assert.strictEqual(new Set(ids).size, ids.length, 'id 唯一');
});
check('C2 缺省有效阶梯不含本类型（对既有激活类型零行为变化）；有效阶梯逐项锁定', () => {
  const eff = effectivePointTypeActive(null);
  assert.strictEqual(eff[ID], false);
  const ladder = POINT_TYPES.filter((t) => eff[t.id] === true).map((t) => t.id);
  assert.deepStrictEqual(ladder, ['downtrend_recovery_reentry', 'stall_recovery_reentry', 'famous_holder_cold_pit', 'strongbacker_solo_dance', 'suspected_weak_zhuang', 'smart_money_trend_climb', 'steady_trend_climb', 'market_maker_regular_pit', 'mm_early_confirm', 'unfired_low_activity', 'normal']);
});

console.log('D. 判据九子句真值表与边界');
const ev = new ConditionEvaluator();
const ast = ev.parseCondition(COND);
const GOOD = { tokenAgeSec: 100, marketCap: 15, athPullbackDepthPct: 30, secSinceAthPeak: 30, riseToAthSec: 80, anchorTickIsBuy: 1, bounceFromPullbackLowPct: 3 };
check('D1 全线恰过（含票龄 40 / 300、市值 13、深度 25 / 39.99、距高点 150、拉升 60、反弹 1 / 15）→ true', () => {
  assert.strictEqual(ev.evaluate(ast, GOOD), true);
  for (const [k, v] of [['tokenAgeSec', 40], ['tokenAgeSec', 300], ['marketCap', 13], ['athPullbackDepthPct', 25], ['athPullbackDepthPct', 39.99], ['secSinceAthPeak', 150], ['riseToAthSec', 60], ['bounceFromPullbackLowPct', 1], ['bounceFromPullbackLowPct', 15]]) {
    assert.strictEqual(ev.evaluate(ast, { ...GOOD, [k]: v }), true, `${k}=${v}`);
  }
});
check('D2 九子句逐条破线 → 全部 false（票龄 39.99 / 300.1、市值 12.99、深度 24.99 / 恰 40、距高点 150.1、拉升 59.9 / 15、卖单、反弹 0.99 / 15.01）', () => {
  const bad = [
    ['票龄 39.99s（出生即回调）', { tokenAgeSec: 39.99 }], ['票龄 300.1s', { tokenAgeSec: 300.1 }],
    ['入场市值 12.99B', { marketCap: 12.99 }], ['回调不足 25%', { athPullbackDepthPct: 24.99 }], ['★深砸：回调恰 40%（strict < 40）', { athPullbackDepthPct: 40 }], ['回调 55%', { athPullbackDepthPct: 55 }],
    ['高点在 150.1s 前', { secSinceAthPeak: 150.1 }], ['★秒拉：拉升用时 59.9s', { riseToAthSec: 59.9 }], ['拉升用时 15s', { riseToAthSec: 15 }],
    ['最新一笔是卖出', { anchorTickIsBuy: 0 }], ['反弹不足 1%（还在低点上）', { bounceFromPullbackLowPct: 0.99 }], ['反弹 15.01%（已弹起来）', { bounceFromPullbackLowPct: 15.01 }],
  ];
  for (const [desc, patch] of bad) assert.strictEqual(ev.evaluate(ast, { ...GOOD, ...patch }), false, desc);
});
check('D3 七键任一 null / undefined → fail-closed false', () => {
  for (const k of [...KEYS, 'tokenAgeSec', 'marketCap', 'anchorTickIsBuy']) {
    assert.strictEqual(ev.evaluate(ast, { ...GOOD, [k]: null }), false, `${k}=null`);
    assert.strictEqual(ev.evaluate(ast, { ...GOOD, [k]: undefined }), false, `${k}=undefined`);
  }
});
check('D4 ★「不接高点」的结构保证：判据为真时现价 ∈ 历史高点的 60.6%~86.25%（深度 25~40% ∧ 反弹 1~15%）——至少低于高点 13.75%', () => {
  const curOverPeak = (d, b) => (1 - d / 100) * (1 + b / 100);
  assert.ok(Math.abs(curOverPeak(40, 1) - 0.606) < 1e-12 && Math.abs(curOverPeak(25, 15) - 0.8625) < 1e-12);
  for (let d = 25; d < 40; d += 0.5) for (let b = 1; b <= 15; b += 0.5) {
    const r = curOverPeak(d, b);
    assert.ok(r >= 0.606 - 1e-12 && r <= 0.8625 + 1e-12, `d=${d} b=${b} → ${r}`);
  }
});
check('D5 ★案源读数回归（182 仿真重放、用户点名的 6 张票）：同款形态命中 4 帧；点名处的秒拉第一波回调不接（多子句同时破线，逐条反证）', () => {
  const hit = [
    ['海贼王 17:44:19（比点名 17:50:01 早 6 分钟；1 分钟内 +34%）', { tokenAgeSec: 210, marketCap: 13.4, athPullbackDepthPct: 26, secSinceAthPeak: 12, riseToAthSec: 198, anchorTickIsBuy: 1, bounceFromPullbackLowPct: 11.1 }],
    ['屋顶上的华人 15:28:48（第二波回调；先到 +20%、随后 5 分钟内 −36%）', { tokenAgeSec: 118, marketCap: 19.3, athPullbackDepthPct: 27, secSinceAthPeak: 37, riseToAthSec: 81, anchorTickIsBuy: 1, bounceFromPullbackLowPct: 1.2 }],
    ['替罪羊 15:46:00（事后先到 −15%，如实留档）', { tokenAgeSec: 144, marketCap: 15.3, athPullbackDepthPct: 37, secSinceAthPeak: 53, riseToAthSec: 91, anchorTickIsBuy: 1, bounceFromPullbackLowPct: 4.0 }],
    ['大牛 14:03:15（第二波回调；事后先到 −15%，如实留档）', { tokenAgeSec: 215, marketCap: 14.9, athPullbackDepthPct: 31, secSinceAthPeak: 30, riseToAthSec: 185, anchorTickIsBuy: 1, bounceFromPullbackLowPct: 1.8 }],
  ];
  const miss = [
    ['屋顶上的华人 15:27:28（点名；秒拉 15s + 回调 45%）', { tokenAgeSec: 37, marketCap: 14.2, athPullbackDepthPct: 45.4, secSinceAthPeak: 22, riseToAthSec: 15, anchorTickIsBuy: 1, bounceFromPullbackLowPct: 4.6 }, ['tokenAgeSec', 'athPullbackDepthPct', 'riseToAthSec']],
    ['大牛 14:00:12（点名；秒拉 26s + 市值 9.1B）', { tokenAgeSec: 32, marketCap: 9.1, athPullbackDepthPct: 33.6, secSinceAthPeak: 6, riseToAthSec: 26, anchorTickIsBuy: 1, bounceFromPullbackLowPct: 1.4 }, ['tokenAgeSec', 'marketCap', 'riseToAthSec']],
    ['WAJAK 13:24:12（点名；秒拉 36s + 回调 41%）', { tokenAgeSec: 57, marketCap: 13.6, athPullbackDepthPct: 41.2, secSinceAthPeak: 21, riseToAthSec: 36, anchorTickIsBuy: 1, bounceFromPullbackLowPct: 1.5 }, ['athPullbackDepthPct', 'riseToAthSec']],
  ];
  for (const [name, f] of hit) assert.strictEqual(ev.evaluate(ast, f), true, `${name} 应命中`);
  for (const [name, f, culprits] of miss) {
    assert.strictEqual(ev.evaluate(ast, f), false, `${name} 应不接`);
    // 事故现场反证：只补回其中一个破线子句仍不接（多子句同时破线）；全部补回 → 其余子句全过（说明确实是这几条在挡）
    for (const k of culprits) assert.strictEqual(ev.evaluate(ast, { ...f, [k]: GOOD[k] }), false, `${name}：只修 ${k} 仍应不接`);
    assert.strictEqual(ev.evaluate(ast, { ...f, ...Object.fromEntries(culprits.map((k) => [k, GOOD[k]])) }), true, `${name}：破线子句全部补回 → 其余子句全过`);
  }
});

console.log('E. 两层同文与主包 P28 腿');
const L28 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 28);
const L27 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 27);
check('E1 ★★两层同文：注册表判据 ≡ 主包 P28 判据；无算术运算符；判据引用的因子全在 FA 键集（三防线同口径）；validatePack 通过', () => {
  assert.ok(L28, '主包缺少 P28');
  assert.strictEqual(L28.condition, ENTRY.condition);
  assert.ok(!/[+\-*/]/.test(L28.condition), '判据不得含算术运算符');
  const keys = new Set(mkFA().getFactorKeys());
  const v = ev.validateCondition(ev.parseCondition(L28.condition), keys);
  assert.ok(v.valid === true || (Array.isArray(v.errors) && v.errors.length === 0), JSON.stringify(v));
  assert.strictEqual(validatePack(PACK_DEFINITION).valid, true);
});
check('E2 腿形状：P28 位置不漂移（T319 续二 起末位是 P29，P28 退为倒数第二位、P27 倒数第三位）/ pointType / first / cards 4 / signalGate 同 P27', () => {
  const B = PACK_DEFINITION.buyLegs;
  assert.strictEqual(B.length, 26);
  assert.strictEqual(B[B.length - 2], L28);
  assert.strictEqual(B[B.length - 3], L27);
  assert.strictEqual(B[B.length - 1].priority, 29);
  assert.strictEqual(L28.action, 'buy');
  assert.strictEqual(L28.pointType, ID);
  assert.strictEqual(L28.buyPhase, 'first');
  assert.strictEqual(L28.maxExecutions, null);
  assert.strictEqual(L28.cards, 4);
  assert.deepStrictEqual(L28.signalGate, { maxTriggers: 1, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'] });
  assert.deepStrictEqual(L28.signalGate, L27.signalGate);
});
check('E3 ★红线 14（FA preFilter 区间并集不变）：新腿票龄区间 [40s,300s] 被既有首买腿并集完整覆盖——缺省激活 / 缺省激活+本臂 / 关做市+本臂 三种配置下并集的上下界都不变', () => {
  const r = ConditionEvaluator.extractBuyRangeFromCondition(L28.condition);
  assert.ok(r && Math.abs(r.minAgeMinutes - 40 / 60) < 1e-12 && r.maxAgeMinutes === 5, JSON.stringify(r));
  const rangeOf = (l) => ConditionEvaluator.extractBuyRangeFromCondition(l.condition);
  const lo = (legs) => Math.min(...legs.map((l) => { const x = rangeOf(l); return (x && x.minAgeMinutes != null) ? x.minAgeMinutes : -Infinity; }));
  const hi = (legs) => legs.some((l) => { const x = rangeOf(l); return !x || x.maxAgeMinutes == null; }) ? Infinity : Math.max(...legs.map((l) => rangeOf(l).maxAgeMinutes));
  const covers = (legs, a, b) => legs.some((l) => { const x = rangeOf(l); return !x || ((x.minAgeMinutes == null || x.minAgeMinutes <= a) && (x.maxAgeMinutes == null || x.maxAgeMinutes >= b)); });
  const firstLegs = PACK_DEFINITION.buyLegs.filter((l) => l.buyPhase === 'first');
  const eff = effectivePointTypeActive(null);
  const on = (l) => !l.pointType || eff[l.pointType] || l.pointType === ID;
  for (const [name, base] of [
    ['缺省激活（含做市；本臂未激活=不组装）', firstLegs.filter((l) => !l.pointType || eff[l.pointType])],
    ['缺省激活 + 本臂', firstLegs.filter(on)],
    ['关做市 + 本臂', firstLegs.filter((l) => on(l) && l.pointType !== 'market_maker_regular_pit')],
  ]) {
    assert.ok(covers(base, r.minAgeMinutes, r.maxAgeMinutes), `${name}：新腿区间应被既有并集覆盖`);
    assert.strictEqual(lo([...base, L28]), lo(base), `${name}：并集下界不变`);
    assert.strictEqual(hi([...base, L28]), hi(base), `${name}：并集上界不变`);
  }
});

console.log('F. 分类端到端');
const effOn = { ...effectivePointTypeActive(null), [ID]: true };
check('F1 缺省未激活 → 同帧落 normal；实验级显式激活 → 归 hot_pullback_low、带本类型 policy 与 label、快照恰 9 键', () => {
  assert.strictEqual(classifyPointType(GOOD).type, 'normal');
  const r = classifyPointType(GOOD, effOn);
  assert.strictEqual(r.type, ID);
  assert.strictEqual(r.label, LABEL);
  assert.deepStrictEqual(r.policy, ENTRY.policy);
  assert.strictEqual(r.version, 'PT171');
  assert.deepStrictEqual(Object.keys(r.snapshot).sort(), [...Object.keys(GOOD)].sort());
});
check('F2 现行激活类型全部排在本类型之前（首匹配：本类型不抢任何现行类型的票）；本类型之后只有缺省未激活的试验类型', () => {
  const ids = POINT_TYPES.map((t) => t.id);
  const idx = ids.indexOf(ID);
  const def = effectivePointTypeActive(null);
  for (const t of ids.slice(0, idx)) assert.ok(def[t] === true || t === 'market_maker_rhythm_pit', `${t} 应为缺省激活且排在本类型之前`);
  assert.deepStrictEqual(ids.slice(idx + 1).filter((t) => def[t] === true), ['normal'], '本类型之后缺省激活的只有 normal 兜底');
  assert.deepStrictEqual(ids.slice(idx + 1).filter((t) => def[t] !== true), ['high_hold_retail', 'even_liquidity_release', 'early_liquidity_entry']);
});
check('F3 ★同时满足 high_hold_retail 判据的回调低点帧 → 归本类型（排位在前=如实标「回调低点入场」）；只开 high_hold_retail 时归它（存量实验零变化）', () => {
  const HHR = { tokenAgeSec: 200, minMcap180s: 10.5, relTrades180s: 40, marketCap: 15, holdersExDust: 30, famousLifetimeBuyN: 2, smartLifetimeBuyN: 0, firstBlockBuySupplyPct: 10, maxBlockBuyWallets: 3, maxBlockBuyCircPct: 5, postSweepMedBlockBuyBnb: 0.2, actTotalBnb30s: 1.2, anchorTickIsBuy: 1, chg5Pct: 0.5, fallLegSec: null };
  const both = { ...effectivePointTypeActive(null), [ID]: true, high_hold_retail: true };
  const hhrOnly = classifyPointType(HHR, both);
  assert.strictEqual(hhrOnly.type, 'high_hold_retail', '前置：高点站住真帧');
  const f = { ...HHR, athPullbackDepthPct: 30, secSinceAthPeak: 40, riseToAthSec: 150, bounceFromPullbackLowPct: 3 };
  assert.strictEqual(classifyPointType(f, both).type, ID, '两类型都开 → 回调低点在前');
  assert.strictEqual(classifyPointType(f, { ...both, [ID]: false }).type, 'high_hold_retail', '只开高点站住 → 归 high_hold_retail');
  assert.strictEqual(classifyPointType(HHR, both).type, 'high_hold_retail', '不满足回调低点判据的高点站住帧仍归 high_hold_retail');
});
// 真 FA 端到端：真实拉升 riseSec 秒到 20B → 20 秒后开始回落 → 低点 lowB → 下一笔 lastB（type）
const mkShapeFA = (riseSec, lowB, lastB, lastType = 'buy') => {
  const rows = [{ dt: 0.5, p: 10 }];
  const steps = Math.max(1, Math.round(riseSec / 5));
  for (let i = 1; i <= steps; i++) rows.push({ dt: Math.round(i * riseSec / steps), p: 10 + 10 * i / steps });
  rows.push({ dt: riseSec + 20, p: lowB + 0.4, type: 'sell' }, { dt: riseSec + 23, p: lowB, type: 'sell' }, { dt: riseSec + 24, p: lastB, type: lastType });
  const r = run(rows, new Set([riseSec + 24]));
  return { ...r, f: r.out[riseSec + 24] };
};
check('F4 ★真 FA 端到端：真实拉升 80s 到 20B → 回落到 15B（−25%）→ 低点后第一笔买单 15.4B → 归 hot_pullback_low（缺省未激活时落 normal）', () => {
  const { f } = mkShapeFA(80, 15, 15.4);
  assert.deepStrictEqual(four(f), [25, 2.67, 24, 80], JSON.stringify(four(f)));
  assert.ok(f.tokenAgeSec >= 104 && f.marketCap >= 15.39 && f.anchorTickIsBuy === 1, JSON.stringify({ age: f.tokenAgeSec, mc: f.marketCap, b: f.anchorTickIsBuy }));
  assert.strictEqual(classifyPointType(f, effOn).type, ID, JSON.stringify(f));
  assert.strictEqual(classifyPointType(f).type, 'normal');
});
check('F5 ★真 FA 四个反例：秒拉（20 秒冲顶）/ 深砸 ≥40% / 最新一笔是卖单 / 已反弹 >15% → 全部落 normal', () => {
  const cases = [
    ['秒拉：20 秒从 10B 冲到 20B 后回调 25%', mkShapeFA(20, 15, 15.4), 'riseToAthSec'],
    ['深砸：低点 11.9B（−40.5%）后的第一笔买单 12.1B', mkShapeFA(80, 11.9, 12.1), 'athPullbackDepthPct'],
    ['最新一笔是卖单：低点之后不是买单而是再一笔卖单 15.5B', mkShapeFA(80, 15, 15.5, 'sell'), 'anchorTickIsBuy'],
    ['已反弹 >15%：低点 15B 后第一笔买单 17.3B（+15.3%）', mkShapeFA(80, 15, 17.3), 'bounceFromPullbackLowPct'],
  ];
  for (const [name, { f }, culprit] of cases) {
    assert.strictEqual(classifyPointType(f, effOn).type, 'normal', `${name} → ${JSON.stringify(four(f))}`);
    // 事故现场反证：只把破线的那一个键补回线内 → 立刻归本类型（说明确实是这一条在挡）
    const fixed = { ...f, [culprit]: GOOD[culprit] };
    if (culprit !== 'athPullbackDepthPct') assert.strictEqual(classifyPointType(fixed, effOn).type, ID, `${name}：只修 ${culprit} 应归本类型`);
    else assert.strictEqual(classifyPointType({ ...fixed, marketCap: 15 }, effOn).type, ID, `${name}：修回深度与市值应归本类型`);
  }
});

console.log('G. 前端短名表');
check('G1 experiment_token_returns.js POINT_TYPE_SHORT 含 hot_pullback_low 且 ≤4 全角宽', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_token_returns.js'), 'utf8');
  const m = src.match(/hot_pullback_low:\s*'([^']+)'/);
  assert.ok(m, 'POINT_TYPE_SHORT 缺少 hot_pullback_low');
  assert.strictEqual(m[1], '回调低点');
  assert.ok(m[1].length <= 4);
});

console.log(`\n_test_hot_pullback_low: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1; else process.exitCode = 0;
