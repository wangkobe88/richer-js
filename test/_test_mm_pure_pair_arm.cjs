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
/** 喂一组买入并读两个键：{ share: bundle2WalletBnbSharePct, density: bundleBlockDensityPct }。
 *  walletOrder = 钱包段回推序（行下标数组：价格段先按链上序喂 deferWallet，再按这个顺序 applyWalletTick）；null = 直推（无两阶段喂食） */
function tableOf(blocks, walletOrder) {
  const fa = mkFA(); const addr = '0xc92100000000000000000000000000000007777';
  fa.registerToken(addr, { createdAtMs: T0, totalSupply: 1e9, symbol: 'C', platform: 'fourmeme' });
  const rows = [];
  for (const [blk, buys] of blocks) { let li = 0; for (const [w, bnb] of buys) rows.push(tick(addr, { blk, li: ++li, ts: T0 + 1000, bnb, w })); }
  if (walletOrder === null) { for (const r of rows) fa.processTick(r, { emitFactors: false }); }
  else {
    for (const r of rows) fa.processTick(r, { emitFactors: false, deferWallet: true });
    for (const i of walletOrder) fa.applyWalletTick(rows[i]);
  }
  const f = fa.buildFactorMap(addr, T0 + 1000);
  return { share: f[KEY], density: f.bundleBlockDensityPct };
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
const MM4 = ['mm_heavy_sell_pressure', 'mm_notorious_holder', 'mm_giant_buy_block', 'mm_double_giant_block', 'mm_big_buyer_dumping'];
const W = (n) => '0x' + String(n).padStart(40, '0');

console.log('A. 纯函数真值表 armMmPurePairShare + 注册');
check('A1 版本=FP76 / 常量 92 + 注册三件（显式激活臂集末位、门码、类别=组织性）', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
  assert.strictEqual(FP.MM_PURE_PAIR_MIN_SHARE_PCT, 92);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(FP.factorGateCategory(ARM), 'organized');
  const _act = [...FP.ACTIVATION_ONLY_ARM_CODES];
  const tail = _act.slice(_act.indexOf('dev_unwound'), _act.indexOf('mm_post_peak_small_buy_dominant') + 1);
  assert.strictEqual(tail[7], ARM, '显式激活臂集倒数第八位（其后 FP77 两条点位形态臂、FP80 短时突拉后流动性消减臂、FP81 持有人增长停滞臂、T317 续七两条高点站住臂、T325 多钱包捆绑臂、T317 续八 60 秒涨幅倒 U 带臂）');
  assert.deepStrictEqual(tail.slice(8), ['mm_fast_block_pull', 'mm_pulse_leg', 'mm_burst_then_dry', 'mm_holder_stall', 'high_hold_peak_dry', 'high_hold_long_gap', 'mm_multi_wallet_bundle', 'high_hold_60s_band', 'mm_exact_roundtrip', 'mm_big_block_buy', 'high_hold_mean180_premium', 'mm_first_block_pump_fade', 'mm_famous_heavy', 'high_hold_machine_net_buy', 'mm_early_high_ath', 'mm_early_low_exact_sell', 'market_newborn_hot', 'high_hold_thin_roundtrip', 'high_hold_thin_turnover', 'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_recent_block_rise', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'mm_holder_recent4_weak', 'mm_top2_bundle_hold_low', 'mm_machine_net_buy_heavy', 'mm_early_real_holders_thin', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'high_hold_anchor_whale_buy', 'mm_late_weak_rebound_pit', 'high_hold_net_buy_negative', 'mm_early_post_peak_liq_high', 'mm_early_micro_bundle_single', 'mm_reg_effective_buyers_thin', 'mm_early_block_liq_uniform', 'mm_early_first_block_share_high', 'high_hold_sybil_cluster_overhang', 'high_hold_block_liquidity_heavy', 'high_hold_burst_wave_sell_heavy', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_early_huge_block_buy', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant'], 'FP77 起末位两条 + FP80 + FP81 + T317 续七两条高点站住臂 + T325 多钱包捆绑臂 + T317 续八 + T334 + T317 续十二');
  assert.deepStrictEqual(tail.slice(0, 7), ['dev_unwound', 'mm_heavy_sell_pressure', 'mm_notorious_holder', 'mm_giant_buy_block', 'mm_double_giant_block', 'mm_big_buyer_dumping', 'prior_buyers_gone'], '其前七位（T304 → FP83 → FP75 的追加次序）');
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

// T351（2026-12-17 用户裁定「blockGapLe1Pct16 >= 90 ∧ 0.55 <= maxBlockBuyBnb <= 0.8 ∧ 块流动性CV <= 0.65 ∧
//   块成交额中位 >= 0.4 ∧ bigBuyersCount >= 4 可以落一下」）做市典型票豁免真值表
const EXEMPT_BASE = {
  [KEY]: 99.18, blockGapLe1Pct16: 93.33, maxBlockBuyBnb: 0.75,
  blockLiquidityCv: 0.63, blockLiquidityMedBnb: 0.4633, bigBuyersCount: 4,
};
const ex = (over) => { const o = { ...EXEMPT_BASE, ...over }; for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k]; return o; };
check('A4 T351 典型做市豁免：FLAPPY 形状全过 → hit=false/exempt=true；share=92 恰线同样豁免；share<92 exempt=false', () => {
  const r = FP.armMmPurePairShare(EXEMPT_BASE);
  assert.deepStrictEqual([r.hit, r.exempt, r.sharePct], [false, true, 99.18]);
  const r92 = FP.armMmPurePairShare(ex({ [KEY]: 92 }));
  assert.deepStrictEqual([r92.hit, r92.exempt], [false, true], 'share=92 命中本臂但豁免成立 → 不拦');
  const r9199 = FP.armMmPurePairShare(ex({ [KEY]: 91.99 }));
  assert.deepStrictEqual([r9199.hit, r9199.exempt], [false, false], 'share<92 本来就不命中，不算豁免');
});
check('A5 T351 豁免五条件恰线（>=90 / 0.55~0.8 / <=0.65 / >=0.4 / >=4）逐键边界', () => {
  const hit = (over) => FP.armMmPurePairShare(ex(over));
  assert.deepStrictEqual([hit({ blockGapLe1Pct16: 90 }).hit, hit({ blockGapLe1Pct16: 90 }).exempt], [false, true], 'gap 恰 90');
  assert.strictEqual(hit({ blockGapLe1Pct16: 89.99 }).hit, true, 'gap 89.99 不豁免');
  assert.deepStrictEqual([hit({ maxBlockBuyBnb: 0.55 }).hit, hit({ maxBlockBuyBnb: 0.55 }).exempt], [false, true], 'maxBlk 恰 0.55');
  assert.strictEqual(hit({ maxBlockBuyBnb: 0.5499 }).hit, true, 'maxBlk 0.5499 不豁免');
  assert.deepStrictEqual([hit({ maxBlockBuyBnb: 0.8 }).hit, hit({ maxBlockBuyBnb: 0.8 }).exempt], [false, true], 'maxBlk 恰 0.8');
  assert.strictEqual(hit({ maxBlockBuyBnb: 0.8001 }).hit, true, 'maxBlk 0.8001 不豁免');
  assert.deepStrictEqual([hit({ blockLiquidityCv: 0.65 }).hit, hit({ blockLiquidityCv: 0.65 }).exempt], [false, true], 'cv 恰 0.65');
  assert.strictEqual(hit({ blockLiquidityCv: 0.6501 }).hit, true, 'cv 0.6501 不豁免');
  assert.deepStrictEqual([hit({ blockLiquidityMedBnb: 0.4 }).hit, hit({ blockLiquidityMedBnb: 0.4 }).exempt], [false, true], 'med 恰 0.4');
  assert.strictEqual(hit({ blockLiquidityMedBnb: 0.3999 }).hit, true, 'med 0.3999 不豁免');
  assert.deepStrictEqual([hit({ bigBuyersCount: 4 }).hit, hit({ bigBuyersCount: 4 }).exempt], [false, true], 'big 恰 4');
  assert.strictEqual(hit({ bigBuyersCount: 3 }).hit, true, 'big 3 不豁免');
});
check('A6 T351 豁免键缺证据 fail-closed：任一键空缺/null/NaN/字符串 → 豁免不成立、照常拦（hit=true）', () => {
  for (const k of ['blockGapLe1Pct16', 'maxBlockBuyBnb', 'blockLiquidityCv', 'blockLiquidityMedBnb', 'bigBuyersCount']) {
    for (const bad of [undefined, null, NaN, '1']) {
      const r = FP.armMmPurePairShare(ex({ [k]: bad }));
      assert.strictEqual(r.hit, true, `${k}=${String(bad)} 应照常拦`);
      assert.strictEqual(r.exempt, false, `${k}=${String(bad)} 不应豁免`);
    }
  }
});

// T352（2026-12-17 用户裁定「riseSpeed <= 1000 ∧ riseLegSec >= 2 《这个吧，既然这个最好」）单卖方块第二豁免分支真值表
const SOLO_BASE = {
  [KEY]: 99.18,
  singleSellerBlockSellBnb: 1.02, tradesNetBuyRatioLongWin: 70, riseSpeed: 300, riseLegSec: 10,
};
const solo = (over) => { const o = { ...SOLO_BASE, ...over }; for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k]; return o; };
check('A7 T352 单卖方块豁免：四条件全过 → hit=false/exempt=true/exemptBy=solo_sell；share=92 恰线同样豁免；share<92 不命中不算豁免', () => {
  const r = FP.armMmPurePairShare(SOLO_BASE);
  assert.deepStrictEqual([r.hit, r.exempt, r.sharePct, r.exemptBy], [false, true, 99.18, 'solo_sell']);
  const r92 = FP.armMmPurePairShare(solo({ [KEY]: 92 }));
  assert.deepStrictEqual([r92.hit, r92.exempt, r92.exemptBy], [false, true, 'solo_sell'], 'share=92 命中本臂但豁免成立');
  const r9199 = FP.armMmPurePairShare(solo({ [KEY]: 91.99 }));
  assert.deepStrictEqual([r9199.hit, r9199.exempt, r9199.exemptBy], [false, false, null], 'share<92 本来就不命中');
  assert.deepStrictEqual(FP.MM_PURE_PAIR_SOLO_SELL_EXEMPT, { minSingleSellerBlockSellBnb: 0.8, minTradesNetBuyRatioLongWin: 62, maxRiseSpeed: 1000, minRiseLegSec: 2 });
});
check('A8 T352 豁免四条件恰线（>=0.8 / >=62 / <=1000 / >=2）逐键边界', () => {
  const hit = (over) => FP.armMmPurePairShare(solo(over));
  assert.deepStrictEqual([hit({ singleSellerBlockSellBnb: 0.8 }).hit, hit({ singleSellerBlockSellBnb: 0.8 }).exemptBy], [false, 'solo_sell'], 'solo 恰 0.8');
  assert.strictEqual(hit({ singleSellerBlockSellBnb: 0.7999 }).hit, true, 'solo 0.7999 不豁免');
  assert.deepStrictEqual([hit({ tradesNetBuyRatioLongWin: 62 }).hit, hit({ tradesNetBuyRatioLongWin: 62 }).exemptBy], [false, 'solo_sell'], 'netLong 恰 62');
  assert.strictEqual(hit({ tradesNetBuyRatioLongWin: 61.99 }).hit, true, 'netLong 61.99 不豁免');
  assert.deepStrictEqual([hit({ riseSpeed: 1000 }).hit, hit({ riseSpeed: 1000 }).exemptBy], [false, 'solo_sell'], 'riseSpeed 恰 1000');
  assert.strictEqual(hit({ riseSpeed: 1000.01 }).hit, true, 'riseSpeed 1000.01 不豁免');
  assert.deepStrictEqual([hit({ riseLegSec: 2 }).hit, hit({ riseLegSec: 2 }).exemptBy], [false, 'solo_sell'], 'riseLegSec 恰 2');
  assert.strictEqual(hit({ riseLegSec: 1.99 }).hit, true, 'riseLegSec 1.99 不豁免');
});
check('A9 T352 豁免键缺证据 fail-closed（任一空缺/null/NaN/字符串 → 本分支不成立照常拦）+ 与 T351 分支 OR 独立', () => {
  for (const k of ['singleSellerBlockSellBnb', 'tradesNetBuyRatioLongWin', 'riseSpeed', 'riseLegSec']) {
    for (const bad of [undefined, null, NaN, '1']) {
      const r = FP.armMmPurePairShare(solo({ [k]: bad }));
      assert.strictEqual(r.hit, true, `${k}=${String(bad)} 应照常拦`);
      assert.strictEqual(r.exempt, false, `${k}=${String(bad)} 不应豁免`);
      assert.strictEqual(r.exemptBy, null);
    }
  }
  // OR 独立：只有典型做市分支 → typical_mm；只有单卖方分支 → solo_sell；两者全过 → typical_mm 先认领；典型缺一键但单卖方完整 → 仍 solo_sell 豁免
  assert.strictEqual(FP.armMmPurePairShare(EXEMPT_BASE).exemptBy, 'typical_mm');
  assert.strictEqual(FP.armMmPurePairShare(SOLO_BASE).exemptBy, 'solo_sell');
  assert.strictEqual(FP.armMmPurePairShare({ ...EXEMPT_BASE, ...SOLO_BASE }).exemptBy, 'typical_mm');
  const partialTypical = { ...EXEMPT_BASE, ...SOLO_BASE }; delete partialTypical.blockLiquidityCv;
  const r = FP.armMmPurePairShare(partialTypical);
  assert.deepStrictEqual([r.hit, r.exempt, r.exemptBy], [false, true, 'solo_sell'], '典型做市缺键不成立时单卖方分支仍可独立豁免');
  assert.deepStrictEqual([FP.isMmPurePairExempt(SOLO_BASE), FP.isMmPurePairSoloSellExempt(EXEMPT_BASE)], [false, false], '两判定互不串用');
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
check('B8 ★★乱序回推收敛（T313 续十九 修复；事故现场反证=修复前读 66.67）：块 101 的钱包段晚于块 102 到达，读数与链上序相同=40', () => {
  // 实时两阶段喂食下 sender 解析有快慢路，相邻块的钱包段会交错到达。修复前 =「当前打开块」标量按到达序闭合：链上最新块 102
  //   被提前闭合、块 101 成了「开着的块」永不计入 → 66.67。现行 = 块表按块号闭合（FA `_buyBlockTrack`）：
  //   块 101 的钱包段晚到时本块已闭合且计过一次 → 按当前内容重判并做差量修正。
  const d = shareOf([[100, [[W(1), 0.1], [W(2), 0.1]]], [101, [[W(3), 0.3]]], [102, [[W(4), 0.1]]]], { defer: true, order: 'late101' });
  assert.ok(Math.abs(d - 40) < 1e-9, `乱序回推 ${d}`);
  assert.ok(Math.abs(40 - shareOf([[100, [[W(1), 0.1], [W(2), 0.1]]], [101, [[W(3), 0.3]]], [102, [[W(4), 0.1]]]])) < 1e-9, '直推 = 40');
});
check('B9 ★晚到的钱包段把已闭合的单钱包块补成「同块 ≥2 钱包」块 → 分子分母同步修正（不是只加分子）', () => {
  // 块 101 有两笔：w3 0.3B（先到）、w5 0.2B（钱包段晚到）。先到时块 101 以 {w3} 计入分母 0.3、不计分子；
  //   w5 晚到 → 块 101 = {w3,w5} 0.5B 成为 ≥2 钱包块：分子 +0.5、分母 +0.2（差量）。链上序真值 = (0.2+0.5)÷(0.2+0.5) = 100
  const blocks = [[100, [[W(1), 0.1], [W(2), 0.1]]], [101, [[W(3), 0.3], [W(5), 0.2]]], [102, [[W(4), 0.1]]]];
  const chain = tableOf(blocks, [0, 1, 2, 3, 4]);
  assert.ok(Math.abs(chain.share - 100) < 1e-9, `链上序 ${chain.share}`);
  const late = tableOf(blocks, [0, 1, 2, 4, 3]); // 块 101 的 w5 最后到
  assert.ok(Math.abs(late.share - 100) < 1e-9, `晚到 ${late.share}`);
});
check('B10 ★晚到的钱包段落在「从没当过最大块」的已闭合块里 → 立即闭合计一次（不漏计）；密度键同样收敛', () => {
  // 钱包段序：w1(100) → w3(101) → w4(102) → w5(103) → w6(104) → w2(100，最晚到)。
  //   w2 到达时块 100 早已闭合（以 {w1} 0.1 计过：分母 0.1、不计分子、块数 1）→ 重判：{w1,w2} 0.2 成为 ≥2 钱包块
  //   → 分子 +0.2、分母 +0.1（差量，不重计块数）。
  //   链上序真值：闭合 100（0.2，≥2 钱包）/ 101（0.3，大额=做市块）/ 102（0.1）/ 103（0.1）→ 占比 0.2÷0.7 = 28.57；密度 1÷4 = 25
  const blocks = [[100, [[W(1), 0.1], [W(2), 0.1]]], [101, [[W(3), 0.3]]], [102, [[W(4), 0.1]]], [103, [[W(5), 0.1]]], [104, [[W(6), 0.05]]]];
  const chain = tableOf(blocks, [0, 1, 2, 3, 4, 5]);
  assert.ok(Math.abs(chain.share - 28.57) < 0.01, `链上序占比 ${chain.share}`);
  assert.ok(Math.abs(chain.density - 25) < 0.01, `链上序密度 ${chain.density}`);
  const late = tableOf(blocks, [0, 2, 3, 4, 5, 1]);
  assert.deepStrictEqual(late, chain, `晚到 ${JSON.stringify(late)}`);
  assert.deepStrictEqual(tableOf(blocks, null), chain, '直推 = 两阶段链上序');
});
check('B11 ★★全排列暴力对拍：7 笔买单的钱包段以任意顺序回推（5040 种），同块占比与做市块密度终值都 = 链上序', () => {
  // 块 100 {w1 0.1, w2 0.1}｜101 {w3 0.3}｜102 {w4 0.1, w5 0.2}｜103 {w6 0.1}｜104 {w7 0.05}（最大买入块，开着不计）
  //   链上序：闭合 100（0.2，≥2 钱包）/ 101（0.3，大额=做市块）/ 102（0.3，≥2 钱包）/ 103（0.1）
  //   → 占比 (0.2+0.3)÷(0.2+0.3+0.3+0.1) = 55.56；密度 1÷4 = 25
  const blocks = [[100, [[W(1), 0.1], [W(2), 0.1]]], [101, [[W(3), 0.3]]], [102, [[W(4), 0.1], [W(5), 0.2]]], [103, [[W(6), 0.1]]], [104, [[W(7), 0.05]]]];
  const truth = tableOf(blocks, null); // 直推 = 链上序
  assert.ok(Math.abs(truth.share - 55.56) < 0.01, `直推占比 ${truth.share}`);
  assert.ok(Math.abs(truth.density - 25) < 0.01, `直推密度 ${truth.density}`);
  assert.deepStrictEqual(tableOf(blocks, [0, 1, 2, 3, 4, 5, 6]), truth, '两阶段链上序 = 直推');
  const idx = [0, 1, 2, 3, 4, 5, 6]; let n = 0; const bad = [];
  const permute = (k) => {
    if (k === idx.length) { n++; const r = tableOf(blocks, idx); if (Math.abs(r.share - truth.share) > 1e-9 || Math.abs(r.density - truth.density) > 1e-9) bad.push(idx.join(',') + '=' + JSON.stringify(r)); return; }
    for (let i = k; i < idx.length; i++) { [idx[k], idx[i]] = [idx[i], idx[k]]; permute(k + 1); [idx[k], idx[i]] = [idx[i], idx[k]]; }
  };
  permute(0);
  assert.strictEqual(n, 5040, '排列数');
  assert.deepStrictEqual(bad.slice(0, 5), [], `${bad.length} 种到达序不收敛`);
});

check('B12 ★已是做市块 / 已是「≥2 钱包」块的闭合块再来晚到的钱包段 → 计数不双计、新增金额按差量进分子分母', () => {
  // 行下标：0 w1(100) 1 w2(100) 2 w7(100) 3 w3(101) 4 w4(101) 5 w5(102) 6 w6(103) 7 w8(104)
  // 钱包段序 [0,1,3,5,6,7,2,4]：w1 w2(100) → w3(101) → w5(102) → w6(103) → w8(104) → w7(100，晚到) → w4(101，最晚到)。
  //   w7 到达时块 100 已以 {w1,w2} 0.2（≥2 钱包、非做市块）计过 → 变 {w1,w2,w7} 0.3：仍 ≥2 钱包（分子只加差量 +0.1）、成为做市块（计数 +1）。
  //   w4 到达时块 101 已以 {w3} 0.3（大额=做市块、非 ≥2 钱包）计过 → 变 {w3,w4} 0.35：成为 ≥2 钱包（分子 +0.35）、仍是做市块（计数不变，不双计）。
  //   链上序真值：闭合 100（0.3）/ 101（0.35）/ 102（0.1）/ 103（0.1）→ 占比 0.65÷0.85 = 76.47；密度 2÷4 = 50
  const blocks = [[100, [[W(1), 0.1], [W(2), 0.1], [W(7), 0.1]]], [101, [[W(3), 0.3], [W(4), 0.05]]], [102, [[W(5), 0.1]]], [103, [[W(6), 0.1]]], [104, [[W(8), 0.05]]]];
  const chain = tableOf(blocks, [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.ok(Math.abs(chain.share - 76.47) < 0.01, `链上序占比 ${chain.share}`);
  assert.ok(Math.abs(chain.density - 50) < 0.01, `链上序密度 ${chain.density}`);
  assert.deepStrictEqual(tableOf(blocks, [0, 1, 3, 5, 6, 7, 2, 4]), chain, '晚到 w7 / w4');
  assert.deepStrictEqual(tableOf(blocks, [0, 1, 3, 5, 6, 7, 4, 2]), chain, '晚到 w4 / w7');
  assert.deepStrictEqual(tableOf(blocks, null), chain, '直推 = 两阶段链上序');
});
check('B13 T351 FA 新键 blockLiquidityMedBnb / blockLiquidityCv：逐 tick 买+卖按块累计 → 中位（升序第 floor(n/2) 个）/总体 CV；直推=两阶段 defer；缺证据 null', () => {
  const addr = '0xc92200000000000000000000000000000007777';
  const mk = () => { const fa = mkFA(); fa.registerToken(addr, { createdAtMs: T0, totalSupply: 1e9, symbol: 'L', platform: 'fourmeme' }); return fa; };
  // 块 100: 买 0.2 + 买 0.1 + 卖 0.1 = 0.4；块 101: 买 0.2 = 0.2；块 102: 卖 0.1 = 0.1；块 103: 买 0.05 = 0.05
  //   升序 [0.05, 0.1, 0.2, 0.4] → 中位取 floor(4/2)=2 → 0.2；均值 0.1875；总体标准差 = sqrt((0.2125²+0.0125²+0.0875²+0.1375²)/4)=0.134045；CV=0.7149→0.715
  const rows = [
    tick(addr, { type: 'buy', blk: 100, li: 1, ts: T0 + 1000, bnb: 0.2, w: W(1) }),
    tick(addr, { type: 'buy', blk: 100, li: 2, ts: T0 + 1000, bnb: 0.1, w: W(2) }),
    tick(addr, { type: 'sell', blk: 100, li: 3, ts: T0 + 1000, bnb: 0.1, w: W(3) }),
    tick(addr, { type: 'buy', blk: 101, li: 1, ts: T0 + 1500, bnb: 0.2, w: W(1) }),
    tick(addr, { type: 'sell', blk: 102, li: 1, ts: T0 + 2000, bnb: 0.1, w: W(3) }),
    tick(addr, { type: 'buy', blk: 103, li: 1, ts: T0 + 2500, bnb: 0.05, w: W(4) }),
  ];
  const f1 = (() => { const fa = mk(); for (const r of rows) fa.processTick(r, { emitFactors: false }); return fa.buildFactorMap(addr, T0 + 2500); })();
  assert.strictEqual(f1.blockLiquidityMedBnb, 0.2);
  assert.ok(Math.abs(f1.blockLiquidityCv - 0.715) < 0.002, `cv=${f1.blockLiquidityCv}`);
  // 两阶段 defer：价格段喂全部（块成交额在此段累计）→ 钱包段回推不影响
  const fa2 = mk(); for (const r of rows) fa2.processTick(r, { emitFactors: false, deferWallet: true });
  for (const r of [...rows].reverse()) fa2.applyWalletTick(r);
  const f2 = fa2.buildFactorMap(addr, T0 + 2500);
  assert.strictEqual(f2.blockLiquidityMedBnb, f1.blockLiquidityMedBnb);
  assert.strictEqual(f2.blockLiquidityCv, f1.blockLiquidityCv);
  // 单块：med=块额，cv=null（<2 块缺证据 fail-closed）；无 tick：均为 null
  const fa3 = mk(); fa3.processTick(tick(addr, { blk: 200, li: 1, ts: T0 + 1000, bnb: 0.3, w: W(1) }), { emitFactors: false });
  const f3 = fa3.buildFactorMap(addr, T0 + 1000);
  assert.strictEqual(f3.blockLiquidityMedBnb, 0.3); assert.strictEqual(f3.blockLiquidityCv, null);
  const fa4 = mk(); const f4 = fa4.buildFactorMap('0xc92200000000000000000000000000000007777', T0 + 1000);
  assert.strictEqual(f4.blockLiquidityMedBnb, null); assert.strictEqual(f4.blockLiquidityCv, null);
});

check('B14 T352 FA 新键 singleSellerBlockSellBnb：块内卖出钱包恰 1 个的块累计卖出 BNB（同钱包多卖算 1 卖方；2 卖方块排除；纯买块无卖不计；同块买入不碍事）；直推=两阶段 defer 乱序；无卖出=0 有证据零值', () => {
  const addr = '0xc92400000000000000000000000000000007777';
  const mk = () => { const fa = mkFA(); fa.registerToken(addr, { createdAtMs: T0, totalSupply: 1e9, symbol: 'S', platform: 'fourmeme' }); return fa; };
  // 块 100: 卖 w1 0.3 + w1 0.2（同钱包两笔=1 个卖方）→ 计 0.5
  // 块 101: 卖 w2 0.4 + w3 0.1（2 个卖方）→ 排除
  // 块 102: 买 w4 0.5 + 卖 w5 0.35（同块有买入但卖方仅 1 个）→ 计 0.35
  // 块 103: 只买 w4 0.2 → 无卖出不计
  // 合计 0.85
  const rows = [
    tick(addr, { type: 'sell', blk: 100, li: 1, ts: T0 + 1000, bnb: 0.3, w: W(1) }),
    tick(addr, { type: 'sell', blk: 100, li: 2, ts: T0 + 1000, bnb: 0.2, w: W(1) }),
    tick(addr, { type: 'sell', blk: 101, li: 1, ts: T0 + 1500, bnb: 0.4, w: W(2) }),
    tick(addr, { type: 'sell', blk: 101, li: 2, ts: T0 + 1500, bnb: 0.1, w: W(3) }),
    tick(addr, { type: 'buy', blk: 102, li: 1, ts: T0 + 2000, bnb: 0.5, w: W(4) }),
    tick(addr, { type: 'sell', blk: 102, li: 2, ts: T0 + 2000, bnb: 0.35, w: W(5) }),
    tick(addr, { type: 'buy', blk: 103, li: 1, ts: T0 + 2500, bnb: 0.2, w: W(4) }),
  ];
  const f1 = (() => { const fa = mk(); for (const r of rows) fa.processTick(r, { emitFactors: false }); return fa.buildFactorMap(addr, T0 + 2500); })();
  assert.strictEqual(f1.singleSellerBlockSellBnb, 0.85);
  // 两阶段 defer：钱包段乱序回推（倒序）读数不变（真 sender 口径、Set 幂等、金额累加交换律）
  const fa2 = mk(); for (const r of rows) fa2.processTick(r, { emitFactors: false, deferWallet: true });
  for (const r of [...rows].reverse()) fa2.applyWalletTick(r);
  const f2 = fa2.buildFactorMap(addr, T0 + 2500);
  assert.strictEqual(f2.singleSellerBlockSellBnb, f1.singleSellerBlockSellBnb);
  // 无卖出 → 0（有证据零值）
  const fa3 = mk(); fa3.processTick(tick(addr, { blk: 200, li: 1, ts: T0 + 1000, bnb: 0.3, w: W(1) }), { emitFactors: false });
  assert.strictEqual(fa3.buildFactorMap(addr, T0 + 1000).singleSellerBlockSellBnb, 0);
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
check('C3b T351 豁免在 armed 模式下放行（hit=false/activated=true/blocked=false；门行 value 留痕「典型做市豁免」）+ 门行判据线写明新键/线值', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: EXEMPT_BASE, armAllow: [ARM] });
  assert.strictEqual(r.pass, true); assert.strictEqual(r.reason, null); assert.deepStrictEqual(r.arms, []);
  assert.deepStrictEqual(triple(r, ARM), [false, true, false]);
  const row = r.gates.find((g) => g.id === ARM);
  assert.ok(row.value.includes('99.18') && row.value.includes('典型做市豁免'), row.value);
  for (const s of ['blockGapLe1Pct16>=90', '0.55<=maxBlockBuyBnb<=0.8', 'blockLiquidityCv<=0.65', 'blockLiquidityMedBnb>=0.4', 'bigBuyersCount>=4']) {
    assert.ok(row.line.includes(s), `line 缺 ${s}: ${row.line}`);
  }
});
check('C4 与做市四门同清单：链序=卖压门 → 臭名门 → 巨大购买块 → 出货门 → 本臂（领拒因=链序在前的臂）；差集可撤', () => {
  const allow = [...MM4, ARM];
  const all = FP.evaluateFactorPreBuy(cleanSnapshot(), {
    armAllow: allow,
    trendFactors: { ...HIT, blkNetBuyRatioPct: -20, currentVsLaunchPct: 150, notoriousWalletCircPct: 15, notoriousWalletSupplyPct: 10, maxBlockBuyBnb: 4, top2BlockBuyBnb: 3, dumpingBuyerMaxBuyBnb: 2, dumpingBuyerLastSellSec: 1 },
  });
  assert.strictEqual(all.reason, 'mm_heavy_sell_pressure'); assert.deepStrictEqual(all.arms, allow);
  const only = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: allow, trendFactors: HIT });
  assert.strictEqual(only.reason, ARM, '前四门未命中时本臂领拒');
  const ex = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: allow, armExempt: [ARM], trendFactors: HIT });
  assert.strictEqual(ex.pass, true); assert.deepStrictEqual(triple(ex, ARM), [true, false, false]);
});
check('C5 ★T384：注册表真 policy 已停用本臂（普通做市币激活清单不含本臂；resolveGateActivation 原样进 fpActiveArms）', () => {
  const mm = R.POINT_TYPES.find((t) => t.id === 'market_maker_regular_pit');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT323');
  assert.ok(!mm.policy.factorCheckArmActivate.includes(ARM), 'T384 停用：mm_pure_pair_share 不在普通做市币激活清单');
  assert.ok(mm.policy.factorCheckArmActivate.includes('mm_fast_block_pull') && mm.policy.factorCheckArmActivate.includes('mm_pulse_leg'));
  const act = GL.resolveGateActivation(mm.policy);
  assert.strictEqual(act.fp, 'skip');
  assert.ok(!act.fpActiveArms.includes(ARM));
  assert.deepStrictEqual(act.fpActiveArms, mm.policy.factorCheckArmActivate);
});
check('C6 ★T384：全注册表无任何类型激活本臂（代码留档休眠）；命中帧在持续上涨上只展示不拦', () => {
  const on = R.POINT_TYPES.filter((t) => Array.isArray(t.policy && t.policy.factorCheckArmActivate) && t.policy.factorCheckArmActivate.includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, [], 'T384 停用后无激活方');
  const steady = R.POINT_TYPES.find((t) => t.id === 'steady_trend_climb').policy;
  assert.ok(!steady.factorCheckArmActivate.includes(ARM));
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: steady.factorCheckArmActivate, trendFactors: HIT });
  assert.deepStrictEqual(triple(r, ARM), [true, false, false], '持续上涨的信号上本臂只展示');
});

console.log('D. 门行展示 / 探针 / 透传 / 镜像 / 接线');
check('D1 门行倒数第五位=mm_pure_pair_share（prior_buyers_gone 之后；其后 FP77 两条点位形态臂、FP78 大单买入臂、FP79 参与密度低臂）；label / 值 / 判据线写明键与口径 / 类别=组织性', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: HIT, armAllow: [ARM] });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - (81)], ARM);
  assert.strictEqual(ids[ids.length - (82)], 'prior_buyers_gone');
  assert.strictEqual(ids[ids.length - (83)], 'mm_big_buyer_dumping');
  assert.strictEqual(ids[ids.length - (80)], 'mm_fast_block_pull');
  assert.strictEqual(ids[ids.length - (79)], 'mm_pulse_leg');
  assert.strictEqual(ids[ids.length - (78)], 'mm_burst_then_dry');
  assert.strictEqual(ids[ids.length - (77)], 'mm_holder_stall');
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
  assert.ok(src.includes('...mmBigBuyerDumpingCode, ...priorBuyersGoneCode, ...mmPurePairShareCode, ...mmFastBlockPullCode, ...mmPulseLegCode, ...mmBurstThenDryCode, ...mmHolderStallCode, ...highHoldPeakDryCode, ...highHoldLongGapCode, ...mmMultiWalletBundleCode, ...highHoldChg60BandCode, ...mmExactRoundtripCode, ...mmBigBlockBuyCode, ...highHoldMean180PremiumCode, ...mmFirstBlockPumpFadeCode, ...mmFamousHeavyCode, ...highHoldMachineNetBuyCode, ...mmEarlyHighAthCode, ...mmEarlyLowExactSellCode, ...marketNewbornHotCode, ...highHoldThinRoundtripCode, ...highHoldThinTurnoverCode, ...highHoldMa60DeepFallCode, ...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'), 'onlyHits 接线');
  assert.ok(src.includes('mmBigBuyerDumping, priorBuyersGone, mmPurePairShare, mmFastBlockPull, mmPulseLeg, mmBurstThenDry, mmHolderStall, highHoldPeakDry, highHoldLongGap, mmMultiWalletBundle, highHoldChg60Band, mmExactRoundtrip, mmBigBlockBuy, highHoldMean180Premium, mmFirstBlockPumpFade, mmFamousHeavy, highHoldMachineNetBuy, mmEarlyHighAth, mmEarlyLowExactSell, marketNewbornHot, highHoldThinRoundtrip, highHoldThinTurnover, highHoldMa60DeepFall, highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss'), 'buildFactorGates 接线');
  assert.ok(src.includes("const mmPurePairShare = evalArm('mm_pure_pair_share', () => armMmPurePairShare(opts.trendFactors || null));"), '臂读 fire 因子表（不是门层快照）');
  const faSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
  assert.ok(faSrc.includes('this._buyBlockTrack(state, Number(blockNumber), walletAddr, bnbAmount);'), 'FA 买入块表写点（钱包段汇合点）');
  assert.ok(faSrc.includes('state._bundle2WalletBnb += (after.two ? after.bnb : 0) - (before && before.two ? before.bnb : 0);'), 'FA 分子累计（差量修正）');
  assert.ok(faSrc.includes('state._bundleBlockCount += (after.bundle ? 1 : 0) - (before && before.bundle ? 1 : 0);'), 'FA 做市块计数（差量修正）');
  for (const gone of ['_curBuyBlock', '_curBuyWallets', '_curBuyHasLarge', '_curBuyBlockBnb']) assert.ok(!faSrc.includes(gone), `旧的「当前打开块」标量须删净：${gone}`);
  assert.ok(faSrc.includes(`${KEY}: state._totalBuyBlockBnb > 0`), 'FA 读点');
});

console.log('E. 引擎级端到端（真 FA → fire 因子表 → 真决策核）');
check('E1 成对形状（B1）→ fire 因子表里键=100 → 做市 policy 下本臂拦；混合形状（B2）→ 40 → 放行', () => {
  const faPair = shareOf([[100, [[W(1), 0.1], [W(2), 0.1]]], [101, [[W(3), 0.1], [W(4), 0.1]]], [102, [[W(5), 0.1]]]], { last: false });
  const fPair = faPair.buildFactorMap('0xc92000000000000000000000000000000007777', T0 + 1000);
  const allow = R.POINT_TYPES.find((t) => t.id === 'market_maker_regular_pit').policy.factorCheckArmActivate;
  const rPair = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: fPair, armAllow: allow });
  assert.deepStrictEqual(triple(rPair, ARM), [true, false, false], 'T384 停用后真 policy 下本臂只展示不拦');
  assert.notStrictEqual(rPair.reason, ARM);
  const faMix = shareOf([[100, [[W(1), 0.1], [W(2), 0.1]]], [101, [[W(3), 0.3]]], [102, [[W(4), 0.1]]]], { last: false });
  const fMix = faMix.buildFactorMap('0xc92000000000000000000000000000000007777', T0 + 1000);
  const rMix = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { ...fMix, blockLiquidityMedBnb: 0.9, tailBuyBnb6s: 9, top2BlockBuyBnb: 2, firstBlockRiseFromLaunchPct: 10, firstBlockBuyAmountSharePct: 10 }, armAllow: allow });
  assert.deepStrictEqual(triple(rMix, ARM), [false, false, false], 'T384 停用后本臂未激活');
  assert.strictEqual(rMix.pass, false, 'G1：mm_reg_effective_buyers_thin 激活后该极小合成帧（有效买家少）被新臂拦');
  assert.strictEqual(rMix.reason, 'mm_reg_effective_buyers_thin');
});

check('E2 T351 端到端（真 FA）：7 块连续、每块两钱包各 0.3B 成对买（share=100 / 块额 0.6 / 均匀 CV=0 / 中位 0.6 / gap16=100 / 大户数 14）→ 新键全过 → 本臂豁免不拦', () => {
  const fa = mkFA(); const addr = '0xc92300000000000000000000000000000007777';
  fa.registerToken(addr, { createdAtMs: T0, totalSupply: 1e9, symbol: 'E', platform: 'fourmeme' });
  let n = 0;
  for (let blk = 100; blk <= 106; blk++) {
    for (let k = 0; k < 2; k++) fa.processTick(tick(addr, { blk, li: k + 1, ts: T0 + (blk - 100) * 500 + k, bnb: 0.3, w: W(++n) }), { emitFactors: false });
  }
  const f = fa.buildFactorMap(addr, T0 + 4000);
  assert.strictEqual(f.bundle2WalletBnbSharePct, 100);
  assert.ok(f.blockGapLe1Pct16 >= 90, `gap16=${f.blockGapLe1Pct16}`);
  assert.ok(f.maxBlockBuyBnb >= 0.55 && f.maxBlockBuyBnb <= 0.8, `maxBlk=${f.maxBlockBuyBnb}`);
  assert.ok(f.blockLiquidityCv <= 0.65, `cv=${f.blockLiquidityCv}`);
  assert.ok(f.blockLiquidityMedBnb >= 0.4, `med=${f.blockLiquidityMedBnb}`);
  assert.ok(f.bigBuyersCount >= 4, `big=${f.bigBuyersCount}`);
  const arm = FP.armMmPurePairShare(f);
  assert.deepStrictEqual([arm.hit, arm.exempt], [false, true]);
  const allow = R.POINT_TYPES.find((t) => t.id === 'market_maker_regular_pit').policy.factorCheckArmActivate;
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: f, armAllow: allow });
  // 其他臂可能命中（本 fixture 的因子值），但本臂必须不拦（豁免+未激活）
  assert.deepStrictEqual(triple(r, ARM), [false, false, false]);
});

check('E3 T352 端到端（真 FA）：同块成对买（share=100）+ 单卖方块卖出 1.0B（单卖方累计>=0.8）+ 净买比>=62 + riseSpeed<=1000 + riseLegSec>=2 → 单卖方分支豁免不拦（典型做市分支因 maxBlockBuyBnb<0.55 不成立）', () => {
  const fa = mkFA(); const addr = '0xc92500000000000000000000000000000007777';
  const created = T0 - 60000; // 票龄 1 分钟→约 1.07 min
  fa.registerToken(addr, { createdAtMs: created, totalSupply: 1e9, symbol: 'E3', platform: 'fourmeme' });
  const rows = [];
  let li = 0;
  for (let blk = 100; blk <= 109; blk++) {
    const ts = T0 + (blk - 100) * 400;
    const p = 1e-8 * (1 + (blk - 100) * 0.08); // 单调缓涨：riseSpeed 远低于 1000
    for (let k = 0; k < 2; k++) {
      li++;
      rows.push({ token_address: addr, trade_type: 'buy', trader_address: W(k + 1 + (blk - 100) * 2), sender_address: W(k + 1 + (blk - 100) * 2),
        price_bnb: p, bnb_amount: 0.2, token_amount: 0.2 / p, block_number: blk, log_index: li, timestamp: ts, tx_hash: `0x${blk}_${li}`, platform: 'fourmeme' });
    }
    if (blk === 101) {
      li++;
      rows.push({ token_address: addr, trade_type: 'sell', trader_address: W(99), sender_address: W(99),
        price_bnb: p, bnb_amount: 1.0, token_amount: 1.0 / p, block_number: blk, log_index: li, timestamp: ts + 200, tx_hash: `0x${blk}_${li}`, platform: 'fourmeme' });
    }
  }
  for (const r of rows) fa.processTick(r, { emitFactors: false });
  const f = fa.buildFactorMap(addr, T0 + 4000);
  assert.strictEqual(f.bundle2WalletBnbSharePct, 100, 'share');
  assert.ok(f.singleSellerBlockSellBnb >= 0.8, `solo=${f.singleSellerBlockSellBnb}`);
  assert.ok(f.tradesNetBuyRatioLongWin >= 62, `netLong=${f.tradesNetBuyRatioLongWin}`);
  assert.ok(f.riseSpeed <= 1000, `riseSpeed=${f.riseSpeed}`);
  assert.ok(f.riseLegSec >= 2, `riseLegSec=${f.riseLegSec}`);
  assert.strictEqual(FP.isMmPurePairExempt(f), false, '典型做市分支不成立（maxBlockBuyBnb=0.4<0.55）');
  assert.strictEqual(FP.isMmPurePairSoloSellExempt(f), true, '单卖方分支成立');
  const arm = FP.armMmPurePairShare(f);
  assert.deepStrictEqual([arm.hit, arm.exempt, arm.exemptBy], [false, true, 'solo_sell']);
  const allow = R.POINT_TYPES.find((t) => t.id === 'market_maker_regular_pit').policy.factorCheckArmActivate;
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: f, armAllow: allow });
  assert.deepStrictEqual(triple(r, ARM), [false, false, false]);
  const row = r.gates.find((g) => g.id === ARM);
  assert.ok(row.value.includes('单卖方豁免'), row.value);
  for (const s of ['singleSellerBlockSellBnb>=0.8', 'tradesNetBuyRatioLongWin>=62', 'riseSpeed<=1000', 'riseLegSec>=2']) {
    assert.ok(row.line.includes(s), `line 缺 ${s}: ${row.line}`);
  }
});

console.log(`_test_mm_pure_pair_arm: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
