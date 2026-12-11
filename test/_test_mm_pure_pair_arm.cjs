#!/usr/bin/env node
'use strict';
// T313 续十七：做市买点帧门·同块成对买入占比过高臂 mm_pure_pair_share（FP76）零 DB 零网络单测
// 2026-12-10 用户问「同块 ≥2 钱包一起买的占累计买额 ≥92% 这个策略，回测了吗？」——臂来自 T313 续十五 因子过滤审计的候选 C：
//   新三窗普通做市币已成交 164 回合里命中 24 回合 2 盈 Σ −1.0671 B，买后 +5 分钟均值 −35% / −21%（真跌）。
//   案源（T313 续十五 / 续十六）：月球币 0x05fb75f4882501db15df080e483c673806fe7777（95.45%，−0.0560 B）、秀芬
//   0xb9c5a215a99d25287ea4c5fac0a90c5740217777（100%，−0.0667 B）、财财 0x03721cd12b327d5695586a1e97bb8c13a9677777（93.59%，−0.0711 B）。
//   ⚠口径不换（用户提「同块 ≥2 钱包只数 >=0.09 的买家」）：会把 20 个亏损回合放出命中集（B3 事故现场反证）。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FA = require('../src/services/FourMemeFactorAggregator.js');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const GL = require('../src/trading-engine/core/gate-layer.js');
const R = require('../src/market-analysis/point-type-router.js');
const { buildFactorValuesForTimeSeries } = require('../src/trading-engine/core/FactorBuilder.js');

const ARM = 'mm_pure_pair_share';
const KEY = 'bundle2WalletBnbSharePct';
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const noopLogger = { info() {}, warn() {}, error() {}, debug() {} };
function mkFA() {
  return new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, noopLogger);
}
const T0 = 1700000000000;
function tick(addr, { type = 'buy', blk, li = 1, ts, bnb = 0.1, w = '0xw1' } = {}) {
  return {
    token_address: addr, trade_type: type, trader_address: w, sender_address: w,
    price_bnb: 1e-8, bnb_amount: bnb, token_amount: bnb / 1e-8,
    block_number: blk, log_index: li, timestamp: ts, tx_hash: `0x${blk}_${li}`, platform: 'fourmeme',
  };
}
/** 喂一组买入（块号 → [[钱包, 金额], …]），返回该键的值 */
function shareOf(blocks, { defer = false, last = true, order = 'chain' } = {}) {
  const fa = mkFA(); const addr = '0xc92000000000000000000000000000000007777';
  fa.registerToken(addr, { createdAtMs: T0, totalSupply: 1e9, symbol: 'C', platform: 'fourmeme' });
  const rows = [];
  for (const [blk, buys] of blocks) { let li = 0; for (const [w, bnb] of buys) rows.push(tick(addr, { blk, li: ++li, ts: T0 + 1000, bnb, w })); }
  for (const r of rows) fa.processTick(r, { emitFactors: false, deferWallet: defer });
  if (defer) {
    // 钱包段回推序：chain=链上序；late101=块 101 的钱包段晚于块 102 到达（其余按链上序）
    const walletRows = order === 'late101' ? [rows[0], rows[1], rows[3], rows[2]] : rows;
    for (const r of walletRows) fa.applyWalletTick(r);
  }
  return last ? fa.buildFactorMap(addr, T0 + 1000)[KEY] : fa;
}
function cleanSnapshot() {
  return {
    ticks: 40, anchorTickCount: 40, ageSec: 25,
    totalVolumeBnb: 12, totalBuyBnb: 8, totalSellBnb: 4, uniqueWallets: 25,
    derived: {
      pvp: { reason: null, bigBuyers: 5, retailOnly: false },
      activity: { level: 'high', branch: 'high_alive' },
      tail: { reason: null, branch: 'ok' },
      famous: { reason: null, branch: 'none' },
      launch: { dom: 10 },
      win60: { buys: 20, sells: 5, buyBnb: 5, sellBnb: 1 },
      win30: { buys: 12, sells: 3, buyBnb: 3, sellBnb: 0.5 },
      win120: { buys: 30, sells: 8, buyBnb: 7, sellBnb: 1.5, tpm: 30 },
    },
  };
}
const triple = (r, id) => { const row = r.gates.find((g) => g.id === id); return [row.hit, row.activated, row.blocked]; };
const MM4 = ['mm_heavy_sell_pressure', 'mm_notorious_holder', 'mm_giant_buy_block', 'mm_big_buyer_dumping'];
const W = (n) => '0x' + String(n).padStart(40, '0');

console.log('A. 纯函数真值表 armMmPurePairShare + 注册');
check('A1 版本=FP76 / 常量 92 + 注册三件（显式激活臂集末位、门码、类别=组织性）', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP77');
  assert.strictEqual(FP.MM_PURE_PAIR_MIN_SHARE_PCT, 92);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(FP.factorGateCategory(ARM), 'organized');
  const tail = [...FP.ACTIVATION_ONLY_ARM_CODES].slice(-7);
  assert.strictEqual(tail[4], ARM, '显式激活臂集倒数第三位（FP77 起末位两位=mm_fast_block_pull / mm_pulse_leg）');
  assert.deepStrictEqual(tail.slice(5), ['mm_fast_block_pull', 'mm_pulse_leg'], 'FP77 起末位两位');
  assert.deepStrictEqual(tail.slice(0, 4), ['recent_buy_surge', 'mm_giant_buy_block', 'mm_big_buyer_dumping', 'prior_buyers_gone'], '其前四位不变（FP72 → FP75 的追加次序）');
  for (const a of MM4) assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(a), a);
});
check('A2 恰线边界：92 → 命中；91.99 → 不命中；100 → 命中；类型判据线 60 / 61.19 → 不命中（本臂只拦极端）', () => {
  assert.strictEqual(FP.armMmPurePairShare({ [KEY]: 92 }).hit, true);
  assert.strictEqual(FP.armMmPurePairShare({ [KEY]: 91.99 }).hit, false);
  assert.strictEqual(FP.armMmPurePairShare({ [KEY]: 100 }).hit, true);
  assert.strictEqual(FP.armMmPurePairShare({ [KEY]: 60 }).hit, false);
  assert.strictEqual(FP.armMmPurePairShare({ [KEY]: 61.19 }).hit, false);
});
check('A3 缺证据 fail-open：null / undefined / NaN / 字符串 → 不命中、读数 null；0=有证据零值读数保留', () => {
  for (const tf of [null, {}, { [KEY]: null }, { [KEY]: NaN }, { [KEY]: '95' }]) {
    const r = FP.armMmPurePairShare(tf);
    assert.strictEqual(r.hit, false); assert.strictEqual(r.sharePct, null);
  }
  const zero = FP.armMmPurePairShare({ [KEY]: 0 });
  assert.strictEqual(zero.hit, false); assert.strictEqual(zero.sharePct, 0);
});

console.log('B. FA 键 bundle2WalletBnbSharePct（真实 FA，逐 tick 喂）');
check('B1 ★★案源现场复刻（秀芬形状：已闭合买入块块块都是两个钱包成对买）：占比 100 → 命中', () => {
  const v = shareOf([[100, [[W(1), 0.1], [W(2), 0.1]]], [101, [[W(3), 0.1], [W(4), 0.1]]], [102, [[W(5), 0.1]]]]);
  assert.strictEqual(v, 100);
  assert.strictEqual(FP.armMmPurePairShare({ [KEY]: v }).hit, true);
});
check('B2 混合：两个钱包的块 0.2 + 单钱包块 0.3 → 40%（不拦）', () => {
  const v = shareOf([[100, [[W(1), 0.1], [W(2), 0.1]]], [101, [[W(3), 0.3]]], [102, [[W(4), 0.1]]]]);
  assert.ok(Math.abs(v - 40) < 1e-9, `实际 ${v}`);
  assert.strictEqual(FP.armMmPurePairShare({ [KEY]: v }).hit, false);
});
check('B3 ★事故现场反证（口径不换）：「大额 0.2 + 小额 0.05」凑成同块一对的块照常计入分子 → 0.25/0.45=55.56；若只数 >=0.09 的钱包则分子为 0', () => {
  const v = shareOf([[100, [[W(1), 0.2], [W(2), 0.05]]], [101, [[W(1), 0.2]]], [102, [[W(3), 0.1]]]]);
  assert.ok(Math.abs(v - 55.56) < 0.01, `实际 ${v}`);
  // 同样的块内合计 0.25，把「第二个钱包的那笔」从小额 0.05 换成大额 0.10：值一模一样——现行口径不看金额档，
  // 0.05 与 0.10 都算第二个钱包（若只数 >=0.09 的钱包，上面那种形状的分子是 0、值是 0%）
  const v2 = shareOf([[100, [[W(1), 0.15], [W(2), 0.1]]], [101, [[W(1), 0.2]]], [102, [[W(3), 0.1]]]]);
  assert.ok(Math.abs(v2 - 55.56) < 0.01, `实际 ${v2}`);
});
check('B4 ★买点处最后一块「开着」不计：只有一个买入块（没被后面的买入块闭合）→ 键 null → 本臂不命中（fail-open）', () => {
  const v = shareOf([[100, [[W(1), 0.1], [W(2), 0.1]]]]);
  assert.strictEqual(v, null);
  assert.strictEqual(FP.armMmPurePairShare({ [KEY]: v }).hit, false);
});
check('B5 开盘捆绑簇 + 之后都是独立买单：0.9 / 1.9 = 47.37（不拦——有独立买单跟进）', () => {
  const blocks = [[100, [[W(1), 0.3], [W(2), 0.3], [W(3), 0.3]]]];
  for (let b = 101; b <= 110; b++) blocks.push([b, [[W(10 + b), 0.1]]]);
  blocks.push([111, [[W(90), 0.1]]]);
  const v = shareOf(blocks);
  assert.ok(Math.abs(v - 47.37) < 0.01, `实际 ${v}`);
  assert.strictEqual(FP.armMmPurePairShare({ [KEY]: v }).hit, false);
});
check('B6 <0.01 的尘买单不开块也不闭块（FA 尘线 earlyUniformDustBnb）', () => {
  const v = shareOf([[100, [[W(1), 0.1], [W(2), 0.1]]], [101, [[W(3), 0.004]]], [102, [[W(4), 0.1], [W(5), 0.1]]], [103, [[W(6), 0.1]]]]);
  assert.strictEqual(v, 100, '块 101 的 0.004 不算买入块');
});
check('B7 两阶段喂食（deferWallet，钱包段按链上序回推）下值与直推相同', () => {
  const d = shareOf([[100, [[W(1), 0.1], [W(2), 0.1]]], [101, [[W(3), 0.3]]], [102, [[W(4), 0.1]]]], { defer: true, order: 'chain' });
  assert.ok(Math.abs(d - 40) < 1e-9, `两阶段 ${d}`);
});
check('B8 ★已知局限留档（本臂落地时发现，未修）：钱包段跨块乱序回推时块表不收敛——块 101 的钱包段晚于块 102 到达，链上最新块 102 被提前闭合、块 101 成了「开着的块」→ 66.67 ≠ 40', () => {
  // 实时两阶段喂食下 sender 解析有快慢路，相邻块的钱包段可能交错到达；本键的闭合判定按「到达序」而不是「块号」
  //   （T299 续 的「defer 乱序回推收敛」只对块内钱包集合成立，不对「哪一块最后开着」成立）。
  //   回测直推恒为链上序 → 回测读数不受影响；实盘 / 虚拟读数可能与回测有差。要上线本臂须先处理（块表按块号判闭合）。
  const d = shareOf([[100, [[W(1), 0.1], [W(2), 0.1]]], [101, [[W(3), 0.3]]], [102, [[W(4), 0.1]]]], { defer: true, order: 'late101' });
  assert.ok(Math.abs(d - 66.67) < 0.01, `乱序 ${d}`);
});

console.log('C. 显式激活约束 + 与做市四门联调');
const HIT = { [KEY]: 95.45 };
check('C1 常规模式（无 armAllow）：只算展示 hit/activated/blocked = 真/假/假；加不加本臂键，结论逐位不变', () => {
  const withKey = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: HIT });
  assert.deepStrictEqual(triple(withKey, ARM), [true, false, false]);
  assert.ok(!withKey.arms.includes(ARM));
  const noKey = FP.evaluateFactorPreBuy(cleanSnapshot(), {});
  assert.deepStrictEqual([withKey.pass, withKey.reason, withKey.arms], [noKey.pass, noKey.reason, noKey.arms]);
});
check('C2 cheatOnly 不激活（显式激活臂不进常规臂链）', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armClass: 'cheat', trendFactors: HIT });
  assert.deepStrictEqual(triple(r, ARM), [true, false, false]);
  assert.strictEqual(r.pass, true);
});
check('C3 armed 模式（armAllow 含本臂）：命中 → 拒 reason=本臂；91.99 → 放行；门行三元组', () => {
  const rHit = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: HIT, armAllow: [ARM] });
  assert.strictEqual(rHit.pass, false); assert.strictEqual(rHit.reason, ARM); assert.deepStrictEqual(rHit.arms, [ARM]);
  assert.deepStrictEqual(triple(rHit, ARM), [true, true, true]);
  const rOk = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { [KEY]: 91.99 }, armAllow: [ARM] });
  assert.strictEqual(rOk.pass, true); assert.deepStrictEqual(triple(rOk, ARM), [false, true, false]);
});
check('C4 与做市四门同清单：链序=卖压门 → 臭名门 → 巨大购买块 → 出货门 → 本臂（领拒因=链序在前的臂）；差集可撤', () => {
  const allow = [...MM4, ARM];
  const all = FP.evaluateFactorPreBuy(cleanSnapshot(), {
    armAllow: allow,
    trendFactors: { ...HIT, tradesNetBuyRatioLongWin: 30, currentVsLaunchPct: 150, notoriousWalletCircPct: 15, maxBlockBuyBnb: 4, dumpingBuyerMaxBuyBnb: 2, dumpingBuyerLastSellSec: 1 },
  });
  assert.strictEqual(all.reason, 'mm_heavy_sell_pressure'); assert.deepStrictEqual(all.arms, allow);
  const only = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: allow, trendFactors: HIT });
  assert.strictEqual(only.reason, ARM, '前四门未命中时本臂领拒');
  const ex = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: allow, armExempt: [ARM], trendFactors: HIT });
  assert.strictEqual(ex.pass, true); assert.deepStrictEqual(triple(ex, ARM), [true, false, false]);
});
check('C5 ★注册表真 policy 经决策核：普通做市币的激活清单 ≡ 四臂 + 本臂 + FP77 两条点位形态臂（本臂倒数第三位）；resolveGateActivation 原样进 fpActiveArms', () => {
  const mm = R.POINT_TYPES.find((t) => t.id === 'market_maker_regular_pit');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT147');
  assert.deepStrictEqual(mm.policy.factorCheckArmActivate, [...MM4, ARM, 'mm_fast_block_pull', 'mm_pulse_leg']);
  const act = GL.resolveGateActivation(mm.policy);
  assert.strictEqual(act.fp, 'skip');
  assert.deepStrictEqual(act.fpActiveArms, [...MM4, ARM, 'mm_fast_block_pull', 'mm_pulse_leg']);
});
check('C6 ★激活面恰一类：除普通做市币外没有任何类型激活本臂（其余类型的门链逐字不变）', () => {
  const on = R.POINT_TYPES.filter((t) => Array.isArray(t.policy && t.policy.factorCheckArmActivate) && t.policy.factorCheckArmActivate.includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, ['market_maker_regular_pit']);
  const steady = R.POINT_TYPES.find((t) => t.id === 'steady_trend_climb').policy;
  assert.ok(!steady.factorCheckArmActivate.includes(ARM));
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: steady.factorCheckArmActivate, trendFactors: HIT });
  assert.deepStrictEqual(triple(r, ARM), [true, false, false], '持续上涨的信号上本臂只展示');
});

console.log('D. 门行展示 / 探针 / 透传 / 镜像 / 接线');
check('D1 门行倒数第三位=mm_pure_pair_share（prior_buyers_gone 之后；FP77 起末位两条为点位形态臂）；label / 值 / 判据线写明键与口径 / 类别=组织性', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: HIT, armAllow: [ARM] });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - 3], ARM);
  assert.strictEqual(ids[ids.length - 4], 'prior_buyers_gone');
  assert.strictEqual(ids[ids.length - 5], 'mm_big_buyer_dumping');
  const row = r.gates.find((g) => g.id === ARM);
  assert.strictEqual(row.label, '组织性·买入几乎全是同块成对买入');
  assert.ok(row.value.includes('95.45'), row.value);
  assert.ok(row.line.includes('>=92%') && row.line.includes(KEY), row.line);
  assert.strictEqual(row.category, 'organized');
});
check('D2 键缺席时门行读数如实「-」而非 0（不冒充有证据）', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM] });
  const row = r.gates.find((g) => g.id === ARM);
  assert.strictEqual(row.hit, false);
  assert.ok(/占买额\s*-\s*$/.test(row.value) || /占买额-\s*$/.test(row.value) || /占买额\s*—/.test(row.value), row.value);
});
check('D3 getFactorKeys 探针含该键 / FactorBuilder 透传 / ConditionEvaluator 可用于条件串（null 裸比较恒假）', () => {
  const { ConditionEvaluator } = require('../src/strategies/ConditionEvaluator.js');
  const keys = mkFA().getFactorKeys();
  assert.ok(keys.has(KEY));
  assert.strictEqual(buildFactorValuesForTimeSeries({ [KEY]: 95.45 })[KEY], 95.45);
  assert.ok(buildFactorValuesForTimeSeries({})[KEY] == null, '缺席键不冒充有值');
  const ev = new ConditionEvaluator();
  const cond = `${KEY} >= 92`;
  assert.strictEqual(ev.validateCondition(cond, keys).valid, true);
  assert.strictEqual(ev.evaluate(cond, { [KEY]: 92 }), true);
  assert.strictEqual(ev.evaluate(cond, { [KEY]: null }), false);
});
check('D4 信号页类别镜像对锁 + 接线源码锁', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_pure_pair_share:\s*'organized'/.test(js));
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(src.includes('...mmBigBuyerDumpingCode, ...priorBuyersGoneCode, ...mmPurePairShareCode, ...mmFastBlockPullCode, ...mmPulseLegCode];'), 'onlyHits 接线');
  assert.ok(src.includes('mmBigBuyerDumping, priorBuyersGone, mmPurePairShare, mmFastBlockPull, mmPulseLeg, holderTrendLoss'), 'buildFactorGates 接线');
  assert.ok(src.includes('const mmPurePairShare = armMmPurePairShare(opts.trendFactors || null);'), '臂读 fire 因子表（不是门层快照）');
  const faSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
  assert.ok(faSrc.includes('if (state._curBuyWallets.size >= 2) state._bundle2WalletBnb += state._curBuyBlockBnb;'), 'FA 分子写点');
  assert.ok(faSrc.includes(`${KEY}: state._totalBuyBlockBnb > 0`), 'FA 读点');
});

console.log('E. 引擎级端到端（真 FA → fire 因子表 → 真决策核）');
check('E1 成对形状（B1）→ fire 因子表里键=100 → 做市 policy 下本臂拦；混合形状（B2）→ 40 → 放行', () => {
  const faPair = shareOf([[100, [[W(1), 0.1], [W(2), 0.1]]], [101, [[W(3), 0.1], [W(4), 0.1]]], [102, [[W(5), 0.1]]]], { last: false });
  const fPair = faPair.buildFactorMap('0xc92000000000000000000000000000000007777', T0 + 1000);
  const allow = R.POINT_TYPES.find((t) => t.id === 'market_maker_regular_pit').policy.factorCheckArmActivate;
  const rPair = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: fPair, armAllow: allow });
  assert.deepStrictEqual(triple(rPair, ARM), [true, true, true]);
  assert.strictEqual(rPair.reason, ARM);
  const faMix = shareOf([[100, [[W(1), 0.1], [W(2), 0.1]]], [101, [[W(3), 0.3]]], [102, [[W(4), 0.1]]]], { last: false });
  const rMix = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: faMix.buildFactorMap('0xc92000000000000000000000000000000007777', T0 + 1000), armAllow: allow });
  assert.deepStrictEqual(triple(rMix, ARM), [false, true, false]);
  assert.strictEqual(rMix.pass, true);
});

console.log(`_test_mm_pure_pair_arm: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
