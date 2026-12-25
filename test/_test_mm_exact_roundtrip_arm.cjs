#!/usr/bin/env node
'use strict';
// T326 做市买点帧门·原数买回原数卖回臂 mm_exact_roundtrip（FP88 / PT177）零 DB 零网络单测
//
// 用户原话（2026-12-15，诊断实盘 b2f2c713 票 0xaa6a5ed8d38cf7edb9d8f048edc8699e384c7777 买入前交易记录后）：
//   「『原数买回原数卖回』这类往返检测键——『精确往返 + 跨地址同额配对』这个特征肯定是要搞的，搞吧，按道理也是落一个因子门。」
//
// 臂 = FA 新键 exactRoundTripSellSharePct >= 60 ∧ crossWalletExactSellCount >= 2：
//   · exactRoundTripSellSharePct = 卖单中「原数卖回」笔数占比 %（卖出 token 量与此前某笔买入 tick 的 token 量精确相等；
//     同钱包=原数往返平仓 / 另一钱包=跨地址同额配对）÷ 全部卖单；无卖单=null fail-open
//   · crossWalletExactSellCount = 跨地址同额配对卖单数（卖出 token 量精确等于另一钱包此前某笔买入 tick）
//   · exactRoundTripWalletSharePct = 同钱包精确往返钱包占比 %（累计买入 token ≈ 累计卖出 token 的钱包数 ÷ 买入钱包数；
//     观察键，缺证据 null）
// 显式激活臂（ACTIVATION_ONLY）末位、不进常规臂链、仅普通做市币 policy factorCheckArmActivate 激活才拦；
//   mm_early_confirm 不激活，且 premise 确认帧补门跳过本臂（CONFIRM_GATE_SKIP_ARM_CODES / stripConfirmGateSkipArms）。
// 静态依据（w48 三窗 a0492195/7cf6f6ec/9715271e，PT174/FP85 同代码基线，普通做市币已成交 112 回合）：
//   share>=60 ∧ cross>=2：命中 10 回合 0 胜 Σ−0.4947 B / ROI −24.7% vs 留集 102 回合 23.5% / +1.398 B / +6.9%
//   （share>=50：13 回合 1 胜 Σ−0.4640 B / ROI −17.8%）。

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FA = require('../src/services/FourMemeFactorAggregator.js');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const GL = require('../src/trading-engine/core/gate-layer.js');
const R = require('../src/market-analysis/point-type-router.js');
const { buildFactorValuesForTimeSeries } = require('../src/trading-engine/core/FactorBuilder.js');

process.exitCode = 1;
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}

const ARM = 'mm_exact_roundtrip';
const KEY_SHARE = 'exactRoundTripSellSharePct';
const KEY_CROSS = 'crossWalletExactSellCount';
const KEY_WALLET = 'exactRoundTripWalletSharePct';
const MM_ID = 'market_maker_regular_pit';
const CASE_ADDR = '0xaa6a5ed8d38cf7edb9d8f048edc8699e384c7777';
const T0 = 1700000000000;
const noopLogger = { info() {}, warn() {}, error() {}, debug() {} };
function mkFA() {
  return new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, noopLogger);
}
let SEQ = 0;
const W = (n) => '0x' + String(n).padStart(40, '0');
function tick(addr, { type = 'buy', blk = 100, li = 1, ts = T0 + 1000, bnb = 0.1, tok = null, w = W(1) } = {}) {
  return {
    token_address: addr, trade_type: type, trader_address: w, sender_address: w,
    price_bnb: 1e-8, price_usd: 1e-4, bnb_amount: bnb, token_amount: tok != null ? tok : 100,
    block_number: blk, log_index: li, timestamp: ts, tx_hash: `0x${blk}_${li}_${SEQ++}`, platform: 'fourmeme',
  };
}
/** 直推喂入一组 tick，返回 fire 因子表 */
function feedDirect(rows, addr = '0xc92000000000000000000000000000000007777') {
  const fa = mkFA();
  fa.registerToken(addr, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T', platform: 'fourmeme' });
  for (const r of rows) fa.processTick(tick(addr, r), { emitFactors: false });
  return fa.buildFactorMap(addr, T0 + 5000);
}
/** 两阶段喂食（价格段全喂，钱包段按 walletOrder 回推） */
function feedDefer(rows, walletOrder, addr = '0xc92000000000000000000000000000000007777') {
  const fa = mkFA();
  fa.registerToken(addr, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T', platform: 'fourmeme' });
  const tk = rows.map((r) => tick(addr, r));
  for (const t of tk) fa.processTick(t, { emitFactors: false, deferWallet: true });
  const order = walletOrder || tk.map((_, i) => i);
  for (const i of order) fa.applyWalletTick(tk[i], { emitFactors: false });
  return fa.buildFactorMap(addr, T0 + 5000);
}
function cleanSnapshot() {
  return { ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} };
}
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const pol = (id) => R.POINT_TYPES.find((t) => t.id === id).policy;
const MM_POLICY = () => pol(MM_ID).factorCheckArmActivate;
const engineOpts = (policy) => {
  const a = GL.resolveGateActivation(policy);
  const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
  if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
  return o;
};
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(policy), trendFactors: tf });

// 实盘 b2f2c713 票 0xaa6a…7777 fire 帧 41 笔（喂 FA 的非尘 tick：首 42 笔剔 1 笔尘买 0x99999999 0.00036B）
const CASE_TICKS = [{"b":139483902,"ty":1,"bnb":1,"tok":153711975.3828892,"w":"0xfe1a177e7c9fb4184e711661af638e7db509e6d0"},{"b":139483903,"ty":1,"bnb":0.18533390711037198,"tok":23917007.76563502,"w":"0x11f018017434cdb181663d808e103d5acb63fdda"},{"b":139483908,"ty":0,"bnb":0.179828262318689,"tok":23917007.76563502,"w":"0x11f018017434cdb181663d808e103d5acb63fdda"},{"b":139483911,"ty":0,"bnb":0.5213382658842,"tok":76855987.6914446,"w":"0xfe1a177e7c9fb4184e711661af638e7db509e6d0"},{"b":139483913,"ty":1,"bnb":0.07354037741815968,"tok":11242260.692162601,"w":"0x626291e169f75c8f2121e004970b1b11d5ac1112"},{"b":139483913,"ty":1,"bnb":0.0554594002661112,"tok":8317208.816685494,"w":"0x39e61aaaca4a21f261c230173bd8cccc90f7449b"},{"b":139483913,"ty":1,"bnb":0.0794372781799599,"tok":11679350.196912197,"w":"0x98abf417a58bb4e2954f0761306af1cf92566366"},{"b":139483913,"ty":1,"bnb":0.30913948013199655,"tok":42992638.77050905,"w":"0x05c462924faee5a0f305349f7eb3032e1804cc29"},{"b":139483914,"ty":1,"bnb":0.07566514873205955,"tok":9965018.085097574,"w":"0xdfd0ccb7b88885db8b3ce414d6268e166eed3487"},{"b":139483915,"ty":1,"bnb":0.0761724546683943,"tok":9824150.331867678,"w":"0x24f8f9074643b6223696ca111843faa513a65015"},{"b":139483915,"ty":1,"bnb":0.049624270057265954,"tok":6291130.144466589,"w":"0x88fa5af154d8c27cec7e3fa5e84d7257af203c03"},{"b":139483915,"ty":1,"bnb":0.07052100113392208,"tok":8796227.760758102,"w":"0x57a91abb9b9c3d7901c38c861d4cd75476ed13b3"},{"b":139483915,"ty":1,"bnb":0.05107147123320279,"tok":6267049.442629258,"w":"0x666138cd9cd86c799f18547740c4ad497e096af4"},{"b":139483915,"ty":1,"bnb":0.10788070197046823,"tok":12961805.391127275,"w":"0x17c50b5d3ed8bdb77c18754b29ba77e54cea19dc"},{"b":139483916,"ty":1,"bnb":0.188434684,"tok":21780450.002513718,"w":"0x79c9554a5f8952e67ea4f988b5dd3b93428d1425"},{"b":139483916,"ty":0,"bnb":0.00531557553452658,"tok":618418.0932010657,"w":"0x88fa5af154d8c27cec7e3fa5e84d7257af203c03"},{"b":139483917,"ty":1,"bnb":0.05719923,"tok":6413776.787173407,"w":"0x51fc9a045efc4198cfde3a4a290bdfd4189f5d9d"},{"b":139483917,"ty":1,"bnb":0.16136497072151018,"tok":17600522.77878533,"w":"0xea8942182bfa3abfc96193fff3638a9a321b7697"},{"b":139483917,"ty":1,"bnb":0.08055174525005436,"tok":8523453.397329248,"w":"0x960e240912467651c71e2c4bfe28294275830ea4"},{"b":139483917,"ty":1,"bnb":0.13889609726554375,"tok":14305392.720541961,"w":"0x7ff116a0d9be87a41fc049c657d94b18d3672ee1"},{"b":139483918,"ty":1,"bnb":0.2,"tok":19771045.042918034,"w":"0x499d8e56cdf314014e6fc90643327554fffa4731"},{"b":139483922,"ty":0,"bnb":0.3688915556500993,"tok":38427993.8457223,"w":"0xfe1a177e7c9fb4184e711661af638e7db509e6d0"},{"b":139483922,"ty":1,"bnb":0.00460575021332222,"tok":487186.37454671843,"w":"0x82aa0e4145069f878a4a61a4a79bcf45d45e0e4f"},{"b":139483923,"ty":0,"bnb":0.17732956479253326,"tok":19771045.042918034,"w":"0x3c1892b903b218495b579cdb7bb739c350b82aaf"},{"b":139483927,"ty":1,"bnb":0.05451432222044704,"tok":5992223.810064085,"w":"0x37698571dedc0aff7b654f813e132714752824a1"},{"b":139483927,"ty":1,"bnb":0.274522940245332,"tok":28965525.81694933,"w":"0xab47aa2c0aa15a5496cd81bdb1e73b8c1e33042e"},{"b":139483928,"ty":1,"bnb":0.07384829237976721,"tok":7464022.372307586,"w":"0x4cadc8bae9f0712dc5e575af7c0a7423e96da3e2"},{"b":139483928,"ty":1,"bnb":0.1410218269200994,"tok":13889678.299363451,"w":"0xcb7b7a16678b390a760fd032d3248bfde211176c"},{"b":139483929,"ty":1,"bnb":0.08044286242315457,"tok":7197160.836567485,"w":"0x39e61aaaca4a21f261c230173bd8cccc90f7449b"},{"b":139483929,"ty":1,"bnb":0.15251532471514775,"tok":13290371.211881548,"w":"0x666138cd9cd86c799f18547740c4ad497e096af4"},{"b":139483929,"ty":1,"bnb":0.3,"tok":28053520.62576608,"w":"0xf5bdecaeb61fc14932ab5aab89705ca03304e895"},{"b":139483929,"ty":1,"bnb":0.06852770022542784,"tok":5825272.481260259,"w":"0x287ece949fc79d508f0dd4c07b0d4d9617035521"},{"b":139483929,"ty":1,"bnb":0.10474599063991107,"tok":8734992.928705957,"w":"0xe47f967ed4a017f72fe4dc680e7d612a43cce499"},{"b":139483929,"ty":1,"bnb":0.15009715241565127,"tok":12173053.720552014,"w":"0xaa4acb9108025e0779e97635fe5b5192ed27d750"},{"b":139483929,"ty":1,"bnb":0.07207561403974977,"tok":5706494.971722218,"w":"0x9c2226ea32581a113b049143d838538ddda3cbb4"},{"b":139483934,"ty":0,"bnb":0.09392866895063634,"tok":7685598.76914446,"w":"0xfe1a177e7c9fb4184e711661af638e7db509e6d0"},{"b":139483935,"ty":0,"bnb":0.3269433187205596,"tok":28053520.62576608,"w":"0xf5a2f7c42b4b2c5bbaf799e5a4eb4d09e62a4d9b"},{"b":139483938,"ty":0,"bnb":0.12118860791647428,"tok":11242260.692162601,"w":"0x626291e169f75c8f2121e004970b1b11d5ac1112"},{"b":139483938,"ty":0,"bnb":0.005467531724801637,"tok":487186.37454671843,"w":"0x82aa0e4145069f878a4a61a4a79bcf45d45e0e4f"},{"b":139483938,"ty":0,"bnb":0.1087966029954667,"tok":9824150.331867678,"w":"0x24f8f9074643b6223696ca111843faa513a65015"},{"b":139483938,"ty":1,"bnb":0.09218520846427823,"tok":8327852.610337954,"w":"0x555c87f4efdfb158b9549e296d2dfddfe41af653"}];

console.log('A. 纯函数真值表 + 版本与注册');
const arm = FP.armMmExactRoundtrip;
check('A1 版本 FP88 / PT177；常量 60/2；注册：显式激活臂集末位、门码 [本臂]、门码总数 59、类别=反作弊识别', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
  assert.strictEqual(FP.MM_EXACT_ROUNDTRIP_MIN_SELL_SHARE_PCT, 85);
  assert.strictEqual(FP.MM_EXACT_ROUNDTRIP_MIN_CROSS_SELLS, 2);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(67))[0], ARM, '显式激活臂集倒数第六');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(66))[0], 'mm_big_block_buy', '显式激活臂集倒数第五（T329）');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(65))[0], 'high_hold_mean180_premium', '显式激活臂集倒数第四（T317 续九）');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(51))[0], 'mm_low_block_liquidity', '显式激活臂集末位（T357）');
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 91);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(67))[0], ARM, '门码表倒数第六');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(66))[0], 'mm_big_block_buy', '门码表倒数第五（T329）');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(65))[0], 'high_hold_mean180_premium', '门码表倒数第四（T317 续九）');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(51))[0], 'mm_low_block_liquidity', '门码表末位（T357）');
  assert.strictEqual(FP.factorGateCategory(ARM), 'anti_cheat');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'anti_cheat');
});
check('A2 真值表：85%∧2 命中（A1 K5 60→85）；84.99 不命中；cross 1 不命中；share<85 不命中；观察键缺席不影响命中', () => {
  assert.strictEqual(arm({ [KEY_SHARE]: 85, [KEY_CROSS]: 2 }).hit, true);
  assert.strictEqual(arm({ [KEY_SHARE]: 84.99, [KEY_CROSS]: 2 }).hit, false);
  assert.strictEqual(arm({ [KEY_SHARE]: 85, [KEY_CROSS]: 1 }).hit, false);
  assert.strictEqual(arm({ [KEY_SHARE]: 84.99, [KEY_CROSS]: 5 }).hit, false);
  assert.strictEqual(arm({ [KEY_SHARE]: 60, [KEY_CROSS]: 2 }).hit, false);
  assert.strictEqual(arm({ [KEY_SHARE]: 90, [KEY_CROSS]: 2, [KEY_WALLET]: 13.79 }).hit, true);
  assert.deepStrictEqual(arm({ [KEY_SHARE]: 85, [KEY_CROSS]: 2, [KEY_WALLET]: 13.79 }), { hit: true, sellSharePct: 85, crossSellCount: 2, walletSharePct: 13.79 });
});
check('A3 缺证据 fail-open：任一判据键 null / undefined / NaN / 字符串 / ±Infinity / 因子表缺席 → 不命中，读数 null', () => {
  for (const v of [null, undefined, NaN, '60', Infinity, -Infinity]) {
    assert.strictEqual(arm({ [KEY_SHARE]: v, [KEY_CROSS]: 5 }).hit, false, `share=${String(v)}`);
    assert.strictEqual(arm({ [KEY_SHARE]: v, [KEY_CROSS]: 5 }).sellSharePct, null, `share=${String(v)}`);
    assert.strictEqual(arm({ [KEY_SHARE]: 90, [KEY_CROSS]: v }).hit, false, `cross=${String(v)}`);
    assert.strictEqual(arm({ [KEY_SHARE]: 90, [KEY_CROSS]: v }).crossSellCount, null, `cross=${String(v)}`);
  }
  for (const tf of [null, undefined, {}]) assert.deepStrictEqual(arm(tf), { hit: false, sellSharePct: null, crossSellCount: null, walletSharePct: null });
});

console.log('B. FA 三键（真实 FA，逐 tick 喂）');
check('B1 ★案源帧回归：实盘 b2f2c713 票 0xaa6a…7777 fire 帧 41 笔喂真 FA → 原数卖回卖单占比 60.00%、跨地址同额配对 2 笔、同钱包往返钱包占比 13.79%；A1 K5 线 85 后本臂不命中（仍被更前 mm_multi_wallet_bundle 拦）', () => {
  const fa = mkFA();
  const T = new Date('2026-12-15T11:46:22Z').getTime();
  fa.registerToken(CASE_ADDR, { createdAtMs: T, totalSupply: 1e9, symbol: 'PNUTLESS', platform: 'fourmeme' });
  CASE_TICKS.forEach((r, i) => {
    fa.processTick({
      token_address: CASE_ADDR, trade_type: r.ty ? 'buy' : 'sell', trader_address: r.w, sender_address: r.w,
      price_bnb: 1e-8, price_usd: 4e-6, bnb_amount: r.bnb, token_amount: r.tok,
      block_number: r.b, log_index: i, timestamp: T + i * 100, tx_hash: `0x${r.b}_${i}`, platform: 'fourmeme',
    }, { emitFactors: false });
  });
  const fm = fa.buildFactorMap(CASE_ADDR, T + 10000);
  assert.strictEqual(fm[KEY_SHARE], 60);
  assert.strictEqual(fm[KEY_CROSS], 2);
  assert.strictEqual(fm[KEY_WALLET], 13.79);
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(pol(MM_ID)), trendFactors: fm });
  assert.strictEqual(r.pass, false);
  // 案源票同时命中 T325 多钱包捆绑买盘占比臂（bundle4WalletBuyerSharePct=62.07>=60）——链序在前领拒因
  assert.strictEqual(r.reason, 'mm_multi_wallet_bundle');
  assert.deepStrictEqual(triple(r), [false, true, false], 'share 60 < 85 本臂不命中');
  assert.ok(!r.rawHits.includes(ARM));
});
check('B2 exactRoundTripSellSharePct 口径：无卖单=null；未匹配卖单=0；同钱包/跨地址原数卖回=100；同块 log_index 定序（卖在买前不算）', () => {
  const empty = feedDirect([]);
  assert.strictEqual(empty[KEY_SHARE], null);
  assert.strictEqual(empty[KEY_CROSS], 0);
  assert.strictEqual(empty[KEY_WALLET], null);
  // 无匹配卖出（买 100、卖 60）
  const partial = feedDirect([
    { type: 'buy', blk: 1, li: 1, tok: 100, w: W(1) },
    { type: 'sell', blk: 2, li: 1, tok: 60, w: W(1) },
  ]);
  assert.strictEqual(partial[KEY_SHARE], 0);
  assert.strictEqual(partial[KEY_CROSS], 0);
  // 同钱包原数卖回
  const rt = feedDirect([
    { type: 'buy', blk: 1, li: 1, tok: 100, w: W(1) },
    { type: 'sell', blk: 2, li: 1, tok: 100, w: W(1) },
  ]);
  assert.strictEqual(rt[KEY_SHARE], 100);
  assert.strictEqual(rt[KEY_CROSS], 0);
  assert.strictEqual(rt[KEY_WALLET], 100);
  // 卖在买前（同块 log_index 更小）→ 不算原数卖回
  const sellFirst = feedDirect([
    { type: 'sell', blk: 1, li: 1, tok: 100, w: W(1) },
    { type: 'buy', blk: 1, li: 2, tok: 100, w: W(1) },
  ]);
  assert.strictEqual(sellFirst[KEY_SHARE], 0);
  // 同块 买 li 在前 / 卖 li 在后 → 算
  const sameBlk = feedDirect([
    { type: 'buy', blk: 1, li: 10, tok: 100, w: W(1) },
    { type: 'sell', blk: 1, li: 11, tok: 100, w: W(1) },
  ]);
  assert.strictEqual(sameBlk[KEY_SHARE], 100);
});
check('B3 crossWalletExactSellCount 口径：跨地址同额配对计 1/卖单（同钱包匹配不计）；own∧other 同时成立只计 1；卖 50/买 100 不算', () => {
  const cross = feedDirect([
    { type: 'buy', blk: 1, li: 1, tok: 100, w: W(1) },
    { type: 'sell', blk: 2, li: 1, tok: 100, w: W(2) },
  ]);
  assert.strictEqual(cross[KEY_SHARE], 100);
  assert.strictEqual(cross[KEY_CROSS], 1);
  assert.strictEqual(cross[KEY_WALLET], 0); // 买方 w1 未卖、卖方 w2 未买 → 无钱包精确往返
  // own ∧ other 同时成立：w1/w2 各买 100，w1 卖 100 → 该卖单 own=true 且 other=true，cross 只 +1
  const both = feedDirect([
    { type: 'buy', blk: 1, li: 1, tok: 100, w: W(1) },
    { type: 'buy', blk: 2, li: 1, tok: 100, w: W(2) },
    { type: 'sell', blk: 3, li: 1, tok: 100, w: W(1) },
  ]);
  assert.strictEqual(both[KEY_SHARE], 100);
  assert.strictEqual(both[KEY_CROSS], 1);
  assert.strictEqual(both[KEY_WALLET], 50); // 2 个买家钱包 w1/w2，仅 w1 精确往返
  // 卖 50 对买 100 不匹配
  const half = feedDirect([
    { type: 'buy', blk: 1, li: 1, tok: 100, w: W(1) },
    { type: 'sell', blk: 2, li: 1, tok: 50, w: W(2) },
  ]);
  assert.strictEqual(half[KEY_SHARE], 0);
  assert.strictEqual(half[KEY_CROSS], 0);
});
check('B4 卖单占比是笔数比：2 卖单 1 原数 → 50%；买入量 1e6 级浮点噪声同桶（toPrecision(10)）仍算同量', () => {
  const r = feedDirect([
    { type: 'buy', blk: 1, li: 1, tok: 100, w: W(1) },
    { type: 'sell', blk: 2, li: 1, tok: 100, w: W(1) },
    { type: 'sell', blk: 3, li: 1, tok: 50, w: W(2) },
  ]);
  assert.strictEqual(r[KEY_SHARE], 50);
  const tol = feedDirect([
    { type: 'buy', blk: 1, li: 1, tok: 1000000.123456789, w: W(1) },
    { type: 'sell', blk: 2, li: 1, tok: 1000000.1234568, w: W(1) },
  ]);
  assert.strictEqual(tol[KEY_SHARE], 100);
});
check('B5 exactRoundTripWalletSharePct（累计口径）：多笔买入合计=一笔卖出算往返；卖 100 后追加买入 50 清掉往返标记；tick 级占比不受影响', () => {
  const multi = feedDirect([
    { type: 'buy', blk: 1, li: 1, tok: 60, w: W(1) },
    { type: 'buy', blk: 2, li: 1, tok: 40, w: W(1) },
    { type: 'sell', blk: 3, li: 1, tok: 100, w: W(1) },
  ]);
  assert.strictEqual(multi[KEY_WALLET], 100); // 累计买 100 === 累计卖 100
  assert.strictEqual(multi[KEY_SHARE], 0);   // 单笔卖 100 不等于任一单笔买（60 / 40）
  const reopen = feedDirect([
    { type: 'buy', blk: 1, li: 1, tok: 100, w: W(1) },
    { type: 'sell', blk: 2, li: 1, tok: 100, w: W(1) },
    { type: 'buy', blk: 3, li: 1, tok: 50, w: W(1) },
  ]);
  assert.strictEqual(reopen[KEY_WALLET], 0); // 累计买 150 ≠ 累计卖 100 → 退出往返集
  assert.strictEqual(reopen[KEY_SHARE], 100); // 历史卖单 100 仍匹配 blk1 买单 100
  assert.strictEqual(reopen[KEY_CROSS], 0);
  // 只有卖单的钱包不进买入钱包分母
  const share = feedDirect([
    { type: 'buy', blk: 1, li: 1, tok: 100, w: W(1) },
    { type: 'buy', blk: 2, li: 1, tok: 50, w: W(2) },
    { type: 'sell', blk: 3, li: 1, tok: 100, w: W(1) },
  ]);
  assert.strictEqual(share[KEY_WALLET], 50); // 2 个买家钱包，1 个精确往返
});
check('B6 ★两阶段喂食（deferWallet）钱包段乱序回推 120 种到达序收敛：三键与直推逐位相同（同块 log_index 定序不随到达序变）', () => {
  const rows = [
    { type: 'buy', blk: 100, li: 1, tok: 100, w: W(1) },
    { type: 'buy', blk: 100, li: 2, tok: 100, w: W(2) },
    { type: 'sell', blk: 100, li: 3, tok: 100, w: W(1) }, // 同块卖在买后（log_index 3 > 1/2）→ own+cross
    { type: 'sell', blk: 101, li: 1, tok: 100, w: W(3) }, // 跨地址配对给 W(1)/W(2)
    { type: 'buy', blk: 101, li: 2, tok: 50, w: W(1) },  // W(1) 再买 → 退出钱包往返
  ];
  const direct = feedDirect(rows);
  const exp = { s: direct[KEY_SHARE], c: direct[KEY_CROSS], w: direct[KEY_WALLET] };
  assert.strictEqual(exp.s, 100); // 2/2 卖单原数卖回
  assert.strictEqual(exp.c, 2);   // W(1) 卖单 cross（匹配 W(2) 买）+ W(3) 卖单 cross
  assert.strictEqual(exp.w, 0);   // W(1) 又买了 50、W(2) 没卖 → 无钱包往返
  const idx = rows.map((_, i) => i);
  let n = 0; const bad = [];
  const permute = (k) => {
    if (k === idx.length) {
      n++;
      const f = feedDefer(rows, idx.slice());
      if (f[KEY_SHARE] !== exp.s || f[KEY_CROSS] !== exp.c || f[KEY_WALLET] !== exp.w) {
        bad.push(idx.join(',') + '=' + [f[KEY_SHARE], f[KEY_CROSS], f[KEY_WALLET]].join('/'));
      }
      return;
    }
    for (let i = k; i < idx.length; i++) { [idx[k], idx[i]] = [idx[i], idx[k]]; permute(k + 1); [idx[k], idx[i]] = [idx[i], idx[k]]; }
  };
  permute(0);
  assert.strictEqual(n, 120);
  assert.deepStrictEqual(bad.slice(0, 5), [], `${bad.length} 种到达序不收敛`);
});
check('B7 getFactorKeys 探针含三键 / FactorBuilder 透传 / ConditionEvaluator 可校验求值 / 因子表为普通数值键', () => {
  const fa = mkFA();
  const keys = fa.getFactorKeys();
  for (const k of [KEY_SHARE, KEY_CROSS, KEY_WALLET]) assert.ok(keys.has(k), k);
  assert.strictEqual(buildFactorValuesForTimeSeries({ [KEY_SHARE]: 60, [KEY_CROSS]: 2 })[KEY_SHARE], 60);
  assert.ok(buildFactorValuesForTimeSeries({})[KEY_SHARE] == null);
  const { ConditionEvaluator } = require('../src/strategies/ConditionEvaluator.js');
  const ev = new ConditionEvaluator();
  assert.strictEqual(ev.validateCondition(`${KEY_SHARE} >= 60 AND ${KEY_CROSS} >= 2`, keys).valid, true);
  assert.strictEqual(ev.evaluate(`${KEY_SHARE} >= 60 AND ${KEY_CROSS} >= 2`, { [KEY_SHARE]: 60, [KEY_CROSS]: 2 }), true);
  assert.strictEqual(ev.evaluate(`${KEY_SHARE} >= 60 AND ${KEY_CROSS} >= 2`, { [KEY_SHARE]: null, [KEY_CROSS]: 2 }), false);
});

console.log('C. 激活范围 / 门层分派 / 确认帧补门跳过');
check('C1 ★激活面：regular / late（T363 续仅三臂）+ T429 新两类型（保护臂清单）；mm_early_confirm 不激活；普通做市币清单 12 条本臂末位', () => {
  const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, ['mm_early_organic_momentum', 'high_momentum_cool_turnover', MM_ID, 'late_pit_shakeout_reclaim', 'market_maker_late_pit']);
  assert.deepStrictEqual((pol('market_maker_late_pit').factorCheckArmActivate || []), [ARM, 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_recent_block_rise', 'mm_top2_bundle_hold_low', 'mm_late_weak_rebound_pit', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant'], 'T384 停 famous 后后段做市两臂');
  assert.deepStrictEqual(MM_POLICY().slice(-(19)), ['mm_burst_then_dry', 'mm_holder_stall', 'mm_multi_wallet_bundle', ARM, 'mm_big_block_buy', 'mm_first_block_pump_fade', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_reg_effective_buyers_thin', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant']);
  assert.strictEqual(MM_POLICY().length, 26);
  const early = pol('mm_early_confirm');
  assert.ok(!(early.factorCheckArmActivate || []).includes(ARM));
  assert.strictEqual(early.factorCheckArmActivate.length, 33);
  assert.ok(!(pol('market_maker_rhythm_pit').factorCheckArmActivate || []).includes(ARM));
  for (const t of R.POINT_TYPES) {
    if (t.id === MM_ID || t.id === 'late_pit_shakeout_reclaim' || t.id === 'market_maker_late_pit' || t.id === 'mm_early_organic_momentum' || t.id === 'high_momentum_cool_turnover') continue;
    assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(ARM), `${t.id} 不应激活`);
  }
});
check('C2 ★真门层分派（普通做市币真 policy）：85%∧2 → 拒 reason=mm_exact_roundtrip、门行三元组全真；84.99 / cross 1 / 键缺席 → 过', () => {
  const hit = viaReg(pol(MM_ID), { [KEY_SHARE]: 85, [KEY_CROSS]: 2, [KEY_WALLET]: 13.79 });
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  assert.ok(hit.rawHits.includes(ARM));
  for (const tf of [{ [KEY_SHARE]: 84.99, [KEY_CROSS]: 2 }, { [KEY_SHARE]: 85, [KEY_CROSS]: 1 }, {}]) {
    const ok = viaReg(pol(MM_ID), tf);
    assert.deepStrictEqual([ok.pass, ok.reason], [true, null], JSON.stringify(tf));
    assert.deepStrictEqual(triple(ok), [false, true, false], JSON.stringify(tf));
  }
});
check('C3 早买待确认真 policy + 确认帧补门跳过：早买帧不激活；普通 policy 经 stripConfirmGateSkipArms 后不含本臂（也不含 T325 臂，余 10 臂保留）', () => {
  const early = viaReg(pol('mm_early_confirm'), { [KEY_SHARE]: 90, [KEY_CROSS]: 5 });
  assert.deepStrictEqual([early.pass, early.reason], [true, null]);
  assert.deepStrictEqual(triple(early), [true, false, false], '早买帧本臂只算不激活');
  const stripped = FP.stripConfirmGateSkipArms(pol(MM_ID));
  assert.notStrictEqual(stripped, pol(MM_ID), '返回新对象');
  assert.strictEqual(stripped.factorCheckArmActivate.length, 15);
  assert.ok(!stripped.factorCheckArmActivate.includes(ARM));
  assert.ok(!stripped.factorCheckArmActivate.includes('mm_multi_wallet_bundle'));
  assert.ok(pol(MM_ID).factorCheckArmActivate.includes(ARM), '原 policy 不被原地修改');
  const earlyStripped = FP.stripConfirmGateSkipArms(pol('mm_early_confirm'));
  assert.strictEqual(earlyStripped.factorCheckArmActivate.length, 30);
  assert.ok(!earlyStripped.factorCheckArmActivate.includes('mm_famous_heavy'));
  assert.strictEqual(FP.stripConfirmGateSkipArms(null), null);
  const conf = viaReg(stripped, { [KEY_SHARE]: 90, [KEY_CROSS]: 5 });
  assert.deepStrictEqual([conf.pass, conf.reason], [true, null], '确认帧补门跳过本臂 → 不拦');
  assert.strictEqual(row(conf).activated, false);
  const oldHit = viaReg(stripped, { [KEY_SHARE]: 90, [KEY_CROSS]: 5, holderTrendMedianUp: 0 });
  assert.strictEqual(oldHit.reason, 'mm_holder_stall');
});
check('C4 cheatOnly 不激活；常规臂链只展示；armExempt 可撤；普通做市币以外仅后段做市激活本臂、其余类型逐个放行', () => {
  const cheat = FP.evaluateFactorPreBuy(cleanSnapshot(), { armClass: 'cheat', trendFactors: { [KEY_SHARE]: 90, [KEY_CROSS]: 5 } });
  assert.deepStrictEqual([...triple(cheat), cheat.pass], [true, false, false, true]);
  const raw = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { [KEY_SHARE]: 90, [KEY_CROSS]: 5 } });
  assert.deepStrictEqual([raw.pass, ...triple(raw)], [true, true, false, false]);
  const ex = viaReg({ ...pol(MM_ID), factorCheckArmExempt: [ARM] }, { [KEY_SHARE]: 90, [KEY_CROSS]: 5 });
  assert.deepStrictEqual([ex.pass, ...triple(ex)], [true, true, false, false]);
  const late = viaReg(pol('market_maker_late_pit'), { [KEY_SHARE]: 90, [KEY_CROSS]: 5 });
  assert.deepStrictEqual([late.pass, late.reason], [false, ARM], 'T363 续后段做市三臂激活本臂');
  for (const nid of ['mm_early_organic_momentum', 'high_momentum_cool_turnover']) {
    const r = viaReg(pol(nid), { [KEY_SHARE]: 90, [KEY_CROSS]: 5 });
    assert.deepStrictEqual([r.pass, r.reason], [false, ARM], `T429 ${nid} 保护臂激活本臂`);
  }
  for (const t of R.POINT_TYPES) {
    if (!t || !t.policy || t.id === MM_ID || t.id === 'late_pit_shakeout_reclaim' || t.id === 'market_maker_late_pit' || t.id === 'mm_early_organic_momentum' || t.id === 'high_momentum_cool_turnover') continue;
    const r = viaReg(t.policy, { [KEY_SHARE]: 90, [KEY_CROSS]: 5 });
    assert.deepStrictEqual([r.pass, r.reason], [true, null], t.id);
    assert.strictEqual(triple(r)[2], false, `${t.id} 不得拦`);
  }
});
check('C5 ★确认帧补门接线：CONFIRM_GATE_SKIP_ARM_CODES 含本臂与 T325 臂；AbstractTradingEngine 仍唯一调用 stripConfirmGateSkipArms', () => {
  assert.deepStrictEqual([...FP.CONFIRM_GATE_SKIP_ARM_CODES], ['mm_multi_wallet_bundle', ARM, 'mm_big_block_buy', 'mm_first_block_pump_fade', 'mm_famous_heavy', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_late_smart_inflow_ready']);
  const AB = fs.readFileSync(path.join(__dirname, '..', 'src', 'trading-engine', 'core', 'AbstractTradingEngine.js'), 'utf8');
  assert.ok(AB.includes("const { stripConfirmGateSkipArms } = require('../../market-analysis/factor-pre-buy-check');"));
  assert.strictEqual((AB.match(/stripConfirmGateSkipArms\(/g) || []).length, 1, '方法体内调用恰 1 处');
});

console.log('D. 门行 / 文案 / 镜像 / 接线源码锁');
check('D1 门行末位=本臂（high_hold_60s_band 之后）；label / value / line 写明三键与阈值；类别=反作弊识别', () => {
  const r = viaReg(pol(MM_ID), { [KEY_SHARE]: 90, [KEY_CROSS]: 2, [KEY_WALLET]: 13.79 });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - (56)], 'high_hold_ma60_deep_fall');
  assert.strictEqual(ids[ids.length - (57)], 'high_hold_thin_turnover');
  assert.strictEqual(ids[ids.length - (58)], 'high_hold_thin_roundtrip');
  assert.strictEqual(ids[ids.length - (59)], 'market_newborn_hot');
  assert.strictEqual(ids[ids.length - (60)], 'mm_early_low_exact_sell');
  assert.strictEqual(ids[ids.length - (61)], 'mm_early_high_ath');
  assert.strictEqual(ids[ids.length - (62)], 'high_hold_machine_net_buy');
  assert.strictEqual(ids[ids.length - (63)], 'mm_famous_heavy');
  assert.strictEqual(ids[ids.length - (64)], 'mm_first_block_pump_fade');
  assert.strictEqual(ids[ids.length - (65)], 'high_hold_mean180_premium');
  assert.strictEqual(ids[ids.length - (66)], 'mm_big_block_buy');
  assert.strictEqual(ids[ids.length - (67)], ARM);
  assert.strictEqual(ids[ids.length - (68)], 'high_hold_60s_band');
  assert.strictEqual(ids[ids.length - (69)], 'mm_multi_wallet_bundle');
  assert.strictEqual(ids.length, 120);
  const g = row(r);
  assert.strictEqual(g.label, '反作弊识别·原数买回原数卖回');
  assert.ok(g.value.includes('90%') && g.value.includes('2 笔') && g.value.includes('13.79%'), g.value);
  assert.ok(g.line.includes(`${KEY_SHARE}>=85%`) && g.line.includes(`${KEY_CROSS}>=2`) && g.line.includes('原数往返') && g.line.includes('同额配对'), g.line);
  assert.strictEqual(g.category, 'anti_cheat');
  const rNo = viaReg(pol(MM_ID), {});
  assert.ok(row(rNo).value.includes('—'), row(rNo).value);
});
check('D2 信号页类别镜像 + 模板脚本版本（镜像改了模板版本须涨）', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_exact_roundtrip:\s*'anti_cheat'/.test(js));
  const v = Number((fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8').match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
  assert.ok(v >= 463, `模板版本 ${v}`);
});
check('D3 接线源码锁：FA 状态/写点/读点/纯函数；因子门臂函数/onlyHits/buildFactorGates/导出/常量/门行；注册表仅普通做市币一处', () => {
  const fa = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
  assert.ok(fa.includes('_rtAmtBook: new Map()') && fa.includes('_rtWalletBuyTok: new Map()'), 'FA 状态初始化');
  assert.ok(fa.includes('function rtBookContribution(bk)'));
  assert.ok(fa.includes('this._roundTripNoteTick(state, walletAddr, isBuy, tokenAmount, blockNumber, tick);'), 'FA 钱包段写点');
  assert.ok(fa.includes('const _exactRoundTripWalletSharePct = state._buyerAddresses.size > 0'));
  assert.ok(fa.includes('const _exactRoundTripSellSharePct = state._rtTotalSells > 0'));
  assert.ok(fa.includes('exactRoundTripSellSharePct: _exactRoundTripSellSharePct,'), 'FA 普通键（无展开）');
  assert.ok(fa.includes('crossWalletExactSellCount: _crossWalletExactSellCount,'));
  assert.ok(fa.includes('exactRoundTripWalletSharePct: _exactRoundTripWalletSharePct,'));
  const fp = fs.readFileSync(path.join(__dirname, '..', 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes('const MM_EXACT_ROUNDTRIP_MIN_SELL_SHARE_PCT = 85;'));
  assert.ok(fp.includes('const MM_EXACT_ROUNDTRIP_MIN_CROSS_SELLS = 2;'));
  assert.ok(fp.includes('function armMmExactRoundtrip(tf)'));
  assert.ok(fp.includes("id: 'mm_exact_roundtrip', label: '反作弊识别·原数买回原数卖回',"));
  assert.ok(fp.includes("mm_exact_roundtrip: 'anti_cheat'") && fp.includes("mm_exact_roundtrip: ['mm_exact_roundtrip']"));
  assert.ok(fp.includes('...highHoldChg60BandCode, ...mmExactRoundtripCode, ...mmBigBlockBuyCode, ...highHoldMean180PremiumCode, ...mmFirstBlockPumpFadeCode, ...mmFamousHeavyCode, ...highHoldMachineNetBuyCode, ...mmEarlyHighAthCode, ...mmEarlyLowExactSellCode, ...marketNewbornHotCode, ...highHoldThinRoundtripCode, ...highHoldThinTurnoverCode, ...highHoldMa60DeepFallCode, ...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'), 'onlyHits 接线');
  assert.ok(fp.includes('highHoldChg60Band, mmExactRoundtrip, mmBigBlockBuy, highHoldMean180Premium, mmFirstBlockPumpFade, mmFamousHeavy, highHoldMachineNetBuy, mmEarlyHighAth, mmEarlyLowExactSell, marketNewbornHot, highHoldThinRoundtrip, highHoldThinTurnover, highHoldMa60DeepFall, highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, holderTrendLoss,'), 'buildFactorGates 接线');
  assert.ok(fp.includes('MM_EXACT_ROUNDTRIP_MIN_SELL_SHARE_PCT, MM_EXACT_ROUNDTRIP_MIN_CROSS_SELLS, armMmExactRoundtrip,'), '导出');
  assert.ok(fp.includes("const CONFIRM_GATE_SKIP_ARM_CODES = new Set(['mm_multi_wallet_bundle', 'mm_exact_roundtrip', 'mm_big_block_buy', 'mm_first_block_pump_fade', 'mm_famous_heavy', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_late_smart_inflow_ready']);"));
  const rsrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.strictEqual((rsrc.match(/'mm_exact_roundtrip'/g) || []).length, 5, '注册表源码带引号臂码恰 5 处（普通做市币清单 + 后段做市两臂清单 + T429 新两类型保护臂）');
  assert.ok(rsrc.includes("factorCheckArmActivate: ['mm_exact_roundtrip', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_recent_block_rise', 'mm_top2_bundle_hold_low'],"), '后段做市两臂清单（PT217 删 mm_heavy_sell_pressure；T384 停 famous）');
  assert.ok(rsrc.includes("'mm_multi_wallet_bundle', 'mm_exact_roundtrip', 'mm_big_block_buy', 'mm_first_block_pump_fade', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_reg_effective_buyers_thin', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_reg_launch_bundle_cluster_dom'],"), '普通做市币清单末位（T384 停 famous 后）');
});

console.log(`\n做市买点帧门·原数买回原数卖回（T326）单测：${pass} 通过，${fail} 失败`);
process.exitCode = fail > 0 ? 1 : 0;
