#!/usr/bin/env node
'use strict';
// T313 续三十七：做市对倒豁免 bundle2WalletExWashPct（+ smartFamousBuyN 背书键）零 DB 零网络单测。
// 2026-12-13 用户「豁免最初的一批交易（不把它们作为分子/分母），因为这种做市币的前几个交易可能是大额对倒」。
// 对倒 = 同一钱包买后 30s 内卖出 ≥80% × 该笔买入（token 域）；对倒买入从 bundle2WalletExWashPct 分子分母都剔除。
// 判据（普通做市币）：(bundle2WalletExWashPct >= 60 OR smartFamousBuyN >= 2)。
// 注意：bundle2WalletBnbSharePct / bundle2WalletExWashPct 都只计「已闭合」买入块（块号 < 最大买入块）；
//   每个用例末尾用第 3 个买入块（收尾块）把第 2 块闭合，收尾块自身是最大块不计。
const assert = require('assert');
const FA = require('../src/services/FourMemeFactorAggregator.js');

const KEY = 'bundle2WalletExWashPct';
const RAW = 'bundle2WalletBnbSharePct';
const BACK = 'smartFamousBuyN';
const ADDR = '0xc92000000000000000000000000000000007777';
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
function tick({ type = 'buy', blk, li = 1, ts, bnb = 0.1, w = '0xw1' } = {}) {
  return {
    token_address: ADDR, trade_type: type, trader_address: w, sender_address: w,
    price_bnb: 1e-8, bnb_amount: bnb, token_amount: bnb / 1e-8,
    block_number: blk, log_index: li, timestamp: ts, tx_hash: `0x${blk}_${li}`, platform: 'fourmeme',
  };
}
/** 直推喂一组行（按链上序），读 [bundle2WalletExWashPct, bundle2WalletBnbSharePct, smartFamousBuyN] */
function run(rows) {
  const fa = mkFA();
  fa.registerToken(ADDR, { createdAtMs: T0, totalSupply: 1e9, symbol: 'C', platform: 'fourmeme' });
  for (const r of rows) fa.processTick(r, { emitFactors: false });
  const f = fa.buildFactorMap(ADDR, rows[rows.length - 1].timestamp + 1000);
  return { wash: f[KEY], raw: f[RAW], back: f[BACK] };
}
// 两个闭合块：块1=A 单钱包 1.0B；块2=B/C bundle 各 0.5B；收尾块3=D 0.1B（闭合块2，自身不计）
function twoClosedBlocks() {
  return [
    tick({ blk: 1, li: 1, ts: T0 + 1000, bnb: 1.0, w: '0xA' }),
    tick({ blk: 2, li: 1, ts: T0 + 2000, bnb: 0.5, w: '0xB' }),
    tick({ blk: 2, li: 2, ts: T0 + 2000, bnb: 0.5, w: '0xC' }),
    tick({ blk: 3, li: 1, ts: T0 + 3000, bnb: 0.1, w: '0xD' }),
  ];
}

// ── 基础真值表 ──
check('W1 无对倒：bundle2WalletExWashPct ≡ bundle2WalletBnbSharePct（没人卖光）', () => {
  const r = run(twoClosedBlocks());
  assert.strictEqual(r.raw, 50, '原始占比 = 100*(1.0)/(2.0)');
  assert.strictEqual(r.wash, 50, '无对倒 → 豁免后等于原始');
});

check('W2 ★对倒豁免：单钱包大额块被快速卖光（80% 恰线）→ 分母剔除，占比抬升', () => {
  const rows = twoClosedBlocks().concat([
    tick({ type: 'sell', blk: 4, li: 1, ts: T0 + 4000, bnb: 0.8, w: '0xA' }),
  ]);
  const r = run(rows);
  assert.strictEqual(r.raw, 50, '原始占比不变（块表不动）');
  assert.strictEqual(r.wash, 100, '对倒块 1.0B 从分母剔除 → 100*(1.0)/(1.0)');
});

check('W3 卖 79.9% 不够 80% → 不算对倒', () => {
  const rows = twoClosedBlocks().concat([
    tick({ type: 'sell', blk: 4, li: 1, ts: T0 + 4000, bnb: 0.799, w: '0xA' }),
  ]);
  const r = run(rows);
  assert.strictEqual(r.wash, 50, '卖 79.9% 不够线，不剔');
});

check('W4 30s 内分批卖光凑够 80% → 对倒（读点按 ts 重放，多笔卖出累计）', () => {
  // 先卖 40% 不够线、再卖 40% 凑够 80%，两笔都在买后 30s 内 → 对倒
  const rows = twoClosedBlocks().concat([
    tick({ type: 'sell', blk: 4, li: 1, ts: T0 + 4000, bnb: 0.4, w: '0xA' }),
    tick({ type: 'sell', blk: 5, li: 1, ts: T0 + 5000, bnb: 0.4, w: '0xA' }),
  ]);
  const r = run(rows);
  assert.strictEqual(r.wash, 100, '两笔卖出都在买后 30s 内，凑够 80% 判对倒 → 分母剔除');
});

check('W4b ★买后 >30s 才卖光 → 不算对倒（时间窗是「快速对倒 vs 庄家慢慢出货」的区别核心）', () => {
  // 卖出发生在买后 30s 之后，不是「快速对倒」，不剔
  const rows = twoClosedBlocks().concat([
    tick({ type: 'sell', blk: 4, li: 1, ts: T0 + 1000 + 30001, bnb: 1.0, w: '0xA' }),
  ]);
  const r = run(rows);
  assert.strictEqual(r.wash, 50, '卖出在 30s 之后，非快速对倒，不剔');
});

check('W5 对倒的是「同块 ≥2 钱包」块：分子分母都剔', () => {
  // 块1：A、B 各 1.0B（bundle 块 2.0B）；块2：C 单钱包 1.0B；收尾块3：D 0.1B；A 卖 0.8B 对倒
  const rows = [
    tick({ blk: 1, li: 1, ts: T0 + 1000, bnb: 1.0, w: '0xA' }),
    tick({ blk: 1, li: 2, ts: T0 + 1000, bnb: 1.0, w: '0xB' }),
    tick({ blk: 2, li: 1, ts: T0 + 2000, bnb: 1.0, w: '0xC' }),
    tick({ blk: 3, li: 1, ts: T0 + 3000, bnb: 0.1, w: '0xD' }),
    tick({ type: 'sell', blk: 4, li: 1, ts: T0 + 4000, bnb: 0.8, w: '0xA' }),
  ];
  const r = run(rows);
  assert.strictEqual(r.raw, 66.67, '原始：分母=3.0（块1 2.0 + 块2 1.0）、分子=2.0（块1 bundle）');
  assert.strictEqual(r.wash, 50, '对倒 A 的 1.0B 属 bundle 块：分母=2.0、分子=1.0 → 50');
});

check('W6 无已闭合买入块 → null（缺证据 fail-closed）', () => {
  const fa = mkFA();
  fa.registerToken(ADDR, { createdAtMs: T0, totalSupply: 1e9, symbol: 'C', platform: 'fourmeme' });
  const f = fa.buildFactorMap(ADDR, T0 + 1000);
  assert.strictEqual(f[KEY], null);
});

check('W7 两阶段喂食（deferWallet）：钱包段乱序回推后读数不变（序无关）', () => {
  const rows = twoClosedBlocks().concat([
    tick({ type: 'sell', blk: 4, li: 1, ts: T0 + 4000, bnb: 0.8, w: '0xA' }),
  ]);
  // 直推
  const faD = mkFA(); faD.registerToken(ADDR, { createdAtMs: T0, totalSupply: 1e9, symbol: 'C', platform: 'fourmeme' });
  for (const r of rows) faD.processTick(r, { emitFactors: false });
  const vD = faD.buildFactorMap(ADDR, rows[rows.length - 1].timestamp + 1000)[KEY];
  // 两阶段：价格段 deferWallet，钱包段乱序回推（卖出钱包段先到）
  const faS = mkFA(); faS.registerToken(ADDR, { createdAtMs: T0, totalSupply: 1e9, symbol: 'C', platform: 'fourmeme' });
  for (const r of rows) faS.processTick(r, { emitFactors: false, deferWallet: true });
  for (const i of [4, 3, 2, 1, 0]) faS.applyWalletTick(rows[i]);
  const vS = faS.buildFactorMap(ADDR, rows[rows.length - 1].timestamp + 1000)[KEY];
  assert.strictEqual(vS, vD, '两阶段喂食读数与直推一致（对倒匹配在钱包段，序无关）');
});

// ── 背书键 smartFamousBuyN（简单形状：名单参与数合计，已由 FA 发射）──
check('S1 smartFamousBuyN 发射、无名单命中=0、缺证据不 NaN', () => {
  const fa = mkFA();
  fa.registerToken(ADDR, { createdAtMs: T0, totalSupply: 1e9, symbol: 'C', platform: 'fourmeme' });
  fa.processTick(tick({ blk: 1, li: 1, ts: T0 + 1000, bnb: 1.0, w: '0xNoRoster' }), { emitFactors: false });
  const f = fa.buildFactorMap(ADDR, T0 + 2000);
  assert.strictEqual(typeof f[BACK], 'number', 'smartFamousBuyN 是数字');
  assert.strictEqual(f[BACK], 0, '无名单命中 → 0');
});

// ── 判据层（普通做市币）对 OR 背书臂的求值 ──
const R = require('../src/market-analysis/point-type-router.js');
const NEW_ID = 'market_maker_regular_pit';
const BASE = {
  tokenAgeSec: 12, actTotalBnb: 4, tradesPerSecSinceLaunch: 2, blockGapLe1Pct16: 90,
  bundle2WalletExWashPct: 70, firstBlockBuySupplyPct: 10, launchBundleClusterSharePct: 20,
  currentVsLaunchPct: 150, tradedBlkCount: 20, minMaxBlockSpan: 12,
};
check('C1 判据：bundle2WalletExWashPct >= 60 命中（smartFamousBuyN 缺失=0 时走 OR 左臂）', () => {
  assert.strictEqual(R.classifyPointType(BASE).type, NEW_ID);
});
check('C2 判据：bundle2WalletExWashPct < 60 且 smartFamousBuyN < 2 → 不命中', () => {
  assert.notStrictEqual(R.classifyPointType({ ...BASE, bundle2WalletExWashPct: 59.99, smartFamousBuyN: 0 }).type, NEW_ID);
});
check('C3 判据：bundle2WalletExWashPct < 60 但 smartFamousBuyN == 2 → 命中（OR 右臂背书）', () => {
  assert.strictEqual(R.classifyPointType({ ...BASE, bundle2WalletExWashPct: 59.99, smartFamousBuyN: 2 }).type, NEW_ID);
});
check('C4 判据：smartFamousBuyN == 2 且 bundle 键缺失（undefined）→ 命中（背书臂）', () => {
  const f = { ...BASE, smartFamousBuyN: 2 }; delete f.bundle2WalletExWashPct;
  assert.strictEqual(R.classifyPointType(f).type, NEW_ID);
});

console.log(`\n_test_mm_wash_exempt: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
