#!/usr/bin/env node
'use strict';
// T382：强势做市币·首块多钱包小额捆绑臂 mm_first_block_small_bundle（FP118 / PT229；与 T383/T384 合并）零 DB 零网络单测
// 起因：用户看 t380 五窗 w0 票 QRT 0x2414ced6c862aca861292f8235cb99b5fa217777 信号页：
//   「归类为强势做市币有点扯淡，小额捆绑参与太多了，庄一看就没钱，这个代币的第一批购买还是小额，
//   这个形态我认为不能成立为 强势做市币」→ 裁定「感觉给强势币加个因子门吧。但是也要测试一下
//   (launchFirstBlockWallets < 4 OR 该中位 >= 0.145) 的误伤情况」。
// 判据 = FA 新键 firstBlockBuyPerWalletMedianBnb < 0.145（首块内各买入钱包块内累计买入额中位 BNB）
//   ∧ launchFirstBlockWallets >= 4（首块买入钱包数 ≥4）——即分类 pass 条件
//   (launchFirstBlockWallets < 4 OR 中位 >= 0.145) 的补集。任一键缺席/非有限数 fail-open 不命中。
// 五窗 t380 强势做市币命中 QRT −0.052 / FLAPKI 0（t370 执行 −0.072）/ OSKAK −0.026（3 票全 ≤0、
//   零赢家）；阈值 0.13~0.16 命中集不变，下一个 ≥4 钱包首块中位边界 Billy 0.1665。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const PTR = require('../src/market-analysis/point-type-router.js');
const FA = require('../src/services/FourMemeFactorAggregator.js');
const { PACK_DEFINITION: PACK } = require('../scripts/deploy-trading-strategy.cjs');
const { buildFactorValuesForTimeSeries } = require('../src/trading-engine/core/FactorBuilder.js');

const ARM = 'mm_first_block_small_bundle';
const MM_ID = 'market_maker_rhythm_pit';
const KEY = 'firstBlockBuyPerWalletMedianBnb';
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const arm = FP.armMmFirstBlockSmallBundle;
const pol = (id) => PTR.POINT_TYPES.find((t) => t.id === id).policy;
const RHYTHM_POLICY = () => pol(MM_ID).factorCheckArmActivate;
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
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: policy.factorCheckArmActivate, armExempt: policy.factorCheckArmExempt, trendFactors: tf });

console.log('A. 纯函数真值表 + 版本与注册');
check('A1 版本 FP116 / PT226；常量 4 / 0.145；注册：显式激活臂集末位、门码表末位、门码 [本臂]、类别=组织性', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP118');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT229');
  assert.strictEqual(FP.MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_WALLETS, 4);
  assert.strictEqual(FP.MM_FIRST_BLOCK_SMALL_BUNDLE_MAX_PER_WALLET_MEDIAN_BNB, 0.145);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].pop(), ARM, '显式激活臂集末位');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-2)[0], 'mm_micro_bundle_streak');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).pop(), ARM, '门码表末位');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-2)[0], 'mm_micro_bundle_streak');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 78);
  assert.strictEqual(FP.factorGateCategory(ARM), 'organized');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'organized');
  assert.ok(!FP.CONFIRM_GATE_SKIP_ARM_CODES.has(ARM), '确认帧补门不涉及（仅强势做市币 policy 激活）');
});
check('A2 合取真值表：wallets>=4 ∧ median<0.145 命中；恰线与边界；案源 QRT/FLAPKI/OSKAK 命中、赢家边界不误伤', () => {
  // 恰线：wallets=4 命中；median=0.145 不命中（< 严格）
  assert.strictEqual(arm({ launchFirstBlockWallets: 4, [KEY]: 0.1449 }).hit, true, '恰线 wallets=4 / med 0.1449 命中');
  assert.strictEqual(arm({ launchFirstBlockWallets: 4, [KEY]: 0.145 }).hit, false, '中位恰线 0.145 不命中（pass 条件 >=）');
  assert.strictEqual(arm({ launchFirstBlockWallets: 3, [KEY]: 0.01 }).hit, false, 'wallets<4 不命中（pass 条件 <4）');
  assert.strictEqual(arm({ launchFirstBlockWallets: 4.01, [KEY]: 0.1 }).hit, true);
  // 案源 QRT / FLAPKI / OSKAK
  assert.deepStrictEqual(arm({ launchFirstBlockWallets: 6, [KEY]: 0.1287 }),
    { hit: true, launchFirstBlockWallets: 6, firstBlockBuyPerWalletMedianBnb: 0.1287 }, 'QRT/FLAPKI 首块 6 钱包中位 0.1287');
  assert.deepStrictEqual(arm({ launchFirstBlockWallets: 4, [KEY]: 0.1223 }),
    { hit: true, launchFirstBlockWallets: 4, firstBlockBuyPerWalletMedianBnb: 0.1223 }, 'OSKAK 首块 4 钱包中位 0.1223');
  // 边界与赢家：Billy 5/0.1665、波比 4/0.1778、咪咪大王 4/0.1877、ONE 4/0.1912、祥祥 4/0.1973、meyao 4/0.3235、CC 1/0.04(钱包数<4)
  for (const [sym, n, med] of [
    ['Billy', 5, 0.1665], ['波比', 4, 0.1778], ['咪咪大王', 4, 0.1877], ['ONE', 4, 0.1912],
    ['祥祥美美善善', 4, 0.1973], ['mehao', 4, 0.3235], ['CC', 1, 0.04], ['三阳开泰', 1, 0.1],
  ]) assert.strictEqual(arm({ launchFirstBlockWallets: n, [KEY]: med }).hit, false, `${sym} 不误伤`);
});
check('A3 缺证据 fail-open：任一键 null/undefined/NaN/字符串/±Infinity/缺键/空对象 → 不命中；脏键归一 null', () => {
  for (const tf of [null, undefined, {}]) {
    assert.deepStrictEqual(arm(tf), { hit: false, launchFirstBlockWallets: null, firstBlockBuyPerWalletMedianBnb: null });
  }
  assert.deepStrictEqual(arm({ launchFirstBlockWallets: 6 }),
    { hit: false, launchFirstBlockWallets: 6, firstBlockBuyPerWalletMedianBnb: null });
  assert.deepStrictEqual(arm({ [KEY]: 0.1287 }),
    { hit: false, launchFirstBlockWallets: null, firstBlockBuyPerWalletMedianBnb: 0.1287 });
  for (const tf of [
    { launchFirstBlockWallets: null, [KEY]: 0.1287 }, { launchFirstBlockWallets: 6, [KEY]: null },
    { launchFirstBlockWallets: '6', [KEY]: 0.1287 }, { launchFirstBlockWallets: 6, [KEY]: '0.1287' },
    { launchFirstBlockWallets: NaN, [KEY]: 0.1287 }, { launchFirstBlockWallets: 6, [KEY]: NaN },
    { launchFirstBlockWallets: Infinity, [KEY]: 0.1287 }, { launchFirstBlockWallets: 6, [KEY]: -Infinity },
  ]) {
    const r = arm(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
    const badN = tf.launchFirstBlockWallets === null || typeof tf.launchFirstBlockWallets !== 'number' || !Number.isFinite(tf.launchFirstBlockWallets);
    const badM = tf[KEY] === null || typeof tf[KEY] !== 'number' || !Number.isFinite(tf[KEY]);
    if (badN) assert.strictEqual(r.launchFirstBlockWallets, null, JSON.stringify(tf));
    if (badM) assert.strictEqual(r.firstBlockBuyPerWalletMedianBnb, null, JSON.stringify(tf));
  }
});

console.log('B. 激活面 / 门层分派 / 链序');
check('B1 激活面：仅强势做市币（3 条：mm_empty_blk_rate → mm_micro_bundle_streak → 本臂末位）；普通做市币 / 早买确认 / 后段做市等其余类型一律不含本臂', () => {
  const on = PTR.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, [MM_ID]);
  assert.deepStrictEqual(RHYTHM_POLICY(), ['mm_empty_blk_rate', 'mm_micro_bundle_streak', ARM]);
  const rhythm = PTR.POINT_TYPES.find((t) => t.id === MM_ID);
  assert.strictEqual(rhythm.policy.factorCheckArms, 'skip');
  for (const t of PTR.POINT_TYPES) {
    if (t.id === MM_ID) continue;
    assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(ARM), `${t.id} 不应激活`);
  }
});
check('B2 真门层分派（强势做市币）：QRT 形状 → 拒 factor_gate_mm_first_block_small_bundle、门行三元组全真；赢家边界 / 键缺席 → 过且门行 [未命中, 激活, 不拦]', () => {
  const hit = viaReg(pol(MM_ID), { launchFirstBlockWallets: 6, [KEY]: 0.1287 });
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  assert.ok(hit.rawHits.includes(ARM));
  for (const tf of [
    { launchFirstBlockWallets: 5, [KEY]: 0.1665 }, // Billy 边界
    { launchFirstBlockWallets: 4, [KEY]: 0.1973 }, // 祥祥
    { launchFirstBlockWallets: 1, [KEY]: 0.04 },   // CC
    { launchFirstBlockWallets: 4, [KEY]: 0.145 },  // 恰线
    {},
  ]) {
    const ok = viaReg(pol(MM_ID), tf);
    assert.deepStrictEqual([ok.pass, ok.reason], [true, null], JSON.stringify(tf));
    assert.deepStrictEqual(triple(ok), [false, true, false], JSON.stringify(tf));
  }
});
check('B3 链序：与 mm_empty_blk_rate 同命中时领拒因=更前的 mm_empty_blk_rate；仅本臂命中时本臂领拒', () => {
  const both = viaReg(pol(MM_ID), { launchFirstBlockWallets: 6, [KEY]: 0.1287, emptyBlkRateSinceMcap11Pct: 70 });
  assert.strictEqual(both.reason, 'mm_empty_blk_rate');
  assert.ok(both.arms.includes(ARM));
  const only = viaReg(pol(MM_ID), { launchFirstBlockWallets: 6, [KEY]: 0.1287, emptyBlkRateSinceMcap11Pct: 28.57 });
  assert.strictEqual(only.reason, ARM);
  assert.deepStrictEqual(only.arms, [ARM]);
});
check('B4 pass 条件等价对锁：condition = (launchFirstBlockWallets < 4 OR 中位 >= 0.145) 与臂 hit 互为补集（全输入域抽样）', () => {
  for (const n of [0, 1, 3, 4, 6, 13]) for (const med of [0.01, 0.1287, 0.1449, 0.145, 0.1665, 0.5]) {
    const passCond = n < 4 || med >= 0.145;
    const hit = arm({ launchFirstBlockWallets: n, [KEY]: med }).hit;
    assert.strictEqual(hit, !passCond, `n=${n} med=${med}`);
  }
});

console.log('C. 门行展示 / 镜像 / 接线源码锁');
check('C1 门行末位=本臂：label / value / line / 类别；键缺席值如实「—」', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { launchFirstBlockWallets: 6, [KEY]: 0.1287 } });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - 1], ARM);
  assert.strictEqual(ids[ids.length - 2], 'mm_micro_bundle_streak');
  const g = row(r);
  assert.strictEqual(g.label, '组织性·首块多钱包小额捆绑');
  assert.ok(g.value.includes('6') && g.value.includes('0.1287B'), g.value);
  assert.ok(g.line.includes('launchFirstBlockWallets >= 4') && g.line.includes(`${KEY} < 0.145B`) && g.line.includes('强势做市币'), g.line);
  assert.strictEqual(g.category, 'organized');
  const miss = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM] });
  assert.strictEqual(row(miss).hit, false);
  assert.ok(row(miss).value.includes('—'), row(miss).value);
});
check('C2 信号页类别镜像对锁 + 模板脚本版本 ≥480 + 强势做市币分类条件 / 主包 P20 条件不含新键（不改分类）', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_first_block_small_bundle:\s*'organized'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  const v = Number((html.match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
  assert.ok(v >= 481, `模板版本 ${v}`);
  const rhythm = PTR.POINT_TYPES.find((t) => t.id === MM_ID);
  assert.ok(!rhythm.condition.includes(KEY) && !rhythm.condition.includes('launchFirstBlockWallets'), '分类条件不改');
  const p20 = PACK.buyLegs.find((l) => l.priority === 20);
  assert.ok(p20 && !p20.condition.includes(KEY), '主包 P20 条件不改');
});
check('C3 接线源码锁：版本行 / 常量 / 臂函数 / 门行 / onlyHits / buildFactorGates / 导出 / 注册表 policy / 类别映射', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP118';") && fp.includes('T382 强势做市币·首块多钱包小额捆绑臂 mm_first_block_small_bundle'));
  assert.ok(fp.includes('const MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_WALLETS = 4;')
    && fp.includes('const MM_FIRST_BLOCK_SMALL_BUNDLE_MAX_PER_WALLET_MEDIAN_BNB = 0.145;'));
  assert.ok(fp.includes('function armMmFirstBlockSmallBundle(tf)'));
  const armSrc = fp.slice(fp.indexOf('function armMmFirstBlockSmallBundle(tf)'), fp.indexOf('\n}', fp.indexOf('function armMmFirstBlockSmallBundle(tf)')) + 2);
  assert.ok(armSrc.includes('n >= MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_WALLETS')
    && armSrc.includes('med < MM_FIRST_BLOCK_SMALL_BUNDLE_MAX_PER_WALLET_MEDIAN_BNB'));
  assert.ok(fp.includes("id: 'mm_first_block_small_bundle', label: '组织性·首块多钱包小额捆绑',"));
  assert.ok(fp.includes("mm_first_block_small_bundle: 'organized'") && fp.includes("mm_first_block_small_bundle: ['mm_first_block_small_bundle']"));
  assert.ok(fp.includes('...mmEmptyBlkRateCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode];'));
  assert.ok(fp.includes('mmThinMainBlocks, mmTailQuiet, mmEmptyBlkRate, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, holderTrendLoss,'));
  assert.ok(fp.includes('MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_WALLETS, MM_FIRST_BLOCK_SMALL_BUNDLE_MAX_PER_WALLET_MEDIAN_BNB, armMmFirstBlockSmallBundle,'));
  assert.ok(fp.includes("'mm_empty_blk_rate', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_first_block_small_bundle']);"), '显式激活臂集末位');
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT229';/.test(rsrc) && /PT229=2026-12-18 T382/.test(rsrc) && /PT228=2026-12-18 T384/.test(rsrc));
  assert.strictEqual((rsrc.match(/'mm_first_block_small_bundle'/g) || []).length, 1, '注册表带引号臂码恰 1 处（仅强势做市币清单）');
  assert.ok(rsrc.includes("factorCheckArmActivate: ['mm_empty_blk_rate', 'mm_micro_bundle_streak', 'mm_first_block_small_bundle'],"));
  const fa = fs.readFileSync(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
  assert.ok(fa.includes(`${KEY}: _firstBlockBuyPerWalletMedianBnb,`), 'FA 新键普通键（无展开）');
  assert.ok(fa.includes("if (_need('firstBlockBuyPerWalletMedianBnb'))"));
  const fb = fs.readFileSync(path.join(ROOT, 'src', 'trading-engine', 'core', 'FactorBuilder.js'), 'utf8');
  assert.ok(fb.includes(`${KEY}: factorResults.${KEY} ?? null,`), 'FactorBuilder 白名单透传');
});

console.log('D. 真 FA 端到端（首块每钱包买额中位 / launchFirstBlockWallets 接线）');
const noopLogger = { info() {}, warn() {}, error() {}, debug() {} };
const T0 = 1700000000000;
function mkFA() { return new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, noopLogger); }
function tick(addr, { type = 'buy', blk, li = 1, ts, bnb = 0.1, w = '0xw1' } = {}) {
  return { token_address: addr, trade_type: type, trader_address: w, sender_address: w, price_bnb: 1e-8, bnb_amount: bnb, token_amount: bnb / 1e-8, block_number: blk, log_index: li, timestamp: ts, tx_hash: `0x${blk}_${li}`, platform: 'fourmeme' };
}
function feed(firstBlockWallets, extraBuys = []) {
  const fa = mkFA(); const addr = '0x' + 'cd'.repeat(20);
  fa.registerToken(addr, { createdAtMs: T0, totalSupply: 1e9, symbol: 'FB', platform: 'fourmeme' });
  const rows = [];
  let li = 1;
  for (const [w, bnb] of firstBlockWallets) rows.push(tick(addr, { blk: 100, li: li++, ts: T0 + 500, bnb, w }));
  let blk = 101;
  for (const [w, bnb] of extraBuys) rows.push(tick(addr, { blk: blk++, li: 1, ts: T0 + 1500 + (blk - 101) * 450, bnb, w }));
  for (const r of rows) fa.processTick(r, { emitFactors: false });
  return fa.buildFactorMap(addr, T0 + 10000);
}
check('D1 真 FA：首块 4 钱包 [0.08,0.12,0.13,0.15] → 中位 0.125、launchFirstBlockWallets=4 → 臂命中并拦；后续大买单不改首块中位', () => {
  const tf = feed([['0xw1', 0.08], ['0xw2', 0.12], ['0xw3', 0.13], ['0xw4', 0.15]], [['0xbig', 1.5], ['0xbig2', 0.8]]);
  assert.strictEqual(tf[KEY], 0.125);
  assert.strictEqual(tf.launchFirstBlockWallets, 4);
  assert.deepStrictEqual(arm(tf), { hit: true, launchFirstBlockWallets: 4, firstBlockBuyPerWalletMedianBnb: 0.125 });
  const r = viaReg(pol(MM_ID), tf);
  assert.deepStrictEqual([r.pass, r.reason, r.arms], [false, ARM, [ARM]]);
});
check('D2 真 FA：首块 4 钱包 [0.2,0.2,0.2,0.2] → 中位 0.2 → 不命中放行；首块 6 钱包 QRT 案源形 [0.04,0.1188,0.1188,0.1386,0.1485,0.1485] → 中位 0.1287 命中', () => {
  const hi = feed([['0xa', 0.2], ['0xb', 0.2], ['0xc', 0.2], ['0xd', 0.2]]);
  assert.strictEqual(hi[KEY], 0.2);
  assert.strictEqual(hi.launchFirstBlockWallets, 4);
  assert.strictEqual(arm(hi).hit, false);
  const r = viaReg(pol(MM_ID), hi);
  assert.deepStrictEqual([r.pass, r.reason], [true, null]);
  const q = feed([['0xdev', 0.04], ['0x1', 0.1188], ['0x2', 0.1188], ['0x3', 0.1386], ['0x4', 0.1485], ['0x5', 0.1485]]);
  assert.strictEqual(q[KEY], 0.1287);
  assert.strictEqual(q.launchFirstBlockWallets, 6);
  assert.strictEqual(arm(q).hit, true);
});
check('D3 真 FA：抛尘首块（3 个足额 + 一堆尘额）→ 中位被钉低但 launchFirstBlockWallets=3<4 不命中；无首块买入 → 键 null 不命中', () => {
  const tf = feed([['0xs1', 0.2], ['0xs2', 0.25], ['0xs3', 0.3], ['0xd1', 0.001], ['0xd2', 0.001], ['0xd3', 0.001], ['0xd4', 0.001], ['0xd5', 0.001]]);
  assert.strictEqual(tf[KEY], 0.001, '全买入钱包合并中位（含尘）');
  assert.strictEqual(tf.launchFirstBlockWallets, 3, '尘线钱包不算 sized');
  assert.strictEqual(arm(tf).hit, false, 'wallets<4 不命中');
  const empty = mkFA();
  const addr = '0x' + 'ce'.repeat(20);
  empty.registerToken(addr, { createdAtMs: T0, totalSupply: 1e9, symbol: 'E', platform: 'fourmeme' });
  const e = empty.buildFactorMap(addr, T0 + 1000);
  assert.strictEqual(e[KEY], null);
  assert.strictEqual(arm(e).hit, false);
});
check('D4 键探针 / 子集路径 / FactorBuilder：getFactorKeys 含新键；FactorBuilder 透传', () => {
  const fa = mkFA();
  assert.ok(fa.getFactorKeys().has(KEY), 'getFactorKeys 自动收键');
  assert.strictEqual(buildFactorValuesForTimeSeries({ [KEY]: 0.1287 })[KEY], 0.1287);
  assert.ok(buildFactorValuesForTimeSeries({})[KEY] == null);
});

console.log(`\n_test_mm_first_block_small_bundle_arm: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
