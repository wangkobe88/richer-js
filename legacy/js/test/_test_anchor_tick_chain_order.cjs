#!/usr/bin/env node
/**
 * T291 anchorTickIsBuy 链上最新一笔定序（零 DB 零网络）
 *
 * 事故现场（2026-12-02 用户看 w1102 回测 a47a80a9 信号页问「买入点位的触发，不是对应卖出行为吗？」
 * ——GCB 0x0f063eeb…7777，主包 v88 P19 持续趋势臂）：同一秒先买后卖两笔 tick，旧实现
 * `if (e.ts > maxTsSeen)`（严格大于）在并列时取该秒**先入环的一笔** → anchorTickIsBuy=1 →
 * P19 的 `anchorTickIsBuy == 1` 子句过关，买在首买钱包砸盘制造出的下跌腿起点（fallLegSec=0.2），
 * 53 秒后剩余筹码全砸 −33.83%。买单见顶那一帧 P19 本来是假的（两道集中度门拦）。
 *
 *   A. 真值表：ts 最大；同秒并列按块号、块内按 logIndex；完全同位 / 无坐标=后入环者胜；
 *      无坐标行不抢带坐标行；无行=0
 *   B. 序无关：到达序≠链序（直推乱序喂入 / defer 两阶段钱包段乱序回推）终态=链序终态
 *   C. ★事故现场反证：GCB 13 笔真实 tick 喂真 FA + 主包真腿（deploy 脚本 PACK_DEFINITION）
 *      ——fire 帧 anchorTickIsBuy=0、P19 为假且唯一为假的合取项就是 `anchorTickIsBuy == 1`；
 *      把键覆写成旧值 1 → P19 为真（=去掉修复即复现）
 *   D. 源码口径锁：事件环带 li；锚定序不再是无并列处理的严格大于
 *   E. 事件环加字段不动 act* 族（同环同源键逐位不变）
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FourMemeFactorAggregator = require('../src/services/FourMemeFactorAggregator');
const { ConditionEvaluator } = require('../src/strategies/ConditionEvaluator');
const { tokenMetaFromCreatePayload } = require('../src/trading-engine/core/token-create-meta');

const T0 = 1793628233000; // 2026-11-02T14:03:53Z（GCB 出生秒；与事故 fixture 同基准）
const T60 = T0 + 60000;
let passed = 0;
function check(name, fn) { try { fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exit(1); } }
const silent = { info() {}, warn() {}, error() {}, debug() {} };
function newFA() {
  const fa = new FourMemeFactorAggregator({}, silent);
  fa.registerToken('0xtoken', { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
  return fa;
}
// 缺省不带链序坐标（bn/li）——需要坐标的用例显式传
function tick(o) {
  return Object.assign({
    token_address: '0xtoken', trade_type: 'buy', trader_address: null, sender_address: null,
    price_bnb: 1e-9, price_usd: 5, bnb_amount: 0.1, token_amount: 100,
    block_number: undefined, timestamp: T60, tx_hash: '0xtx', log_index: undefined,
  }, o);
}
const feed = (fa, ticks) => { for (const t of ticks) fa.processTick(t, { emitFactors: false }); };
const anchorOf = (ticks, asOf = T60 + 200) => { const fa = newFA(); feed(fa, ticks); return fa.buildFactorMap('0xtoken', asOf).anchorTickIsBuy; };
const permutations = (arr) => arr.length <= 1 ? [arr] : arr.flatMap((x, i) => permutations(arr.slice(0, i).concat(arr.slice(i + 1))).map(p => [x, ...p]));

console.log('A. 真值表：ts 最大 → 同秒按块号 → 同块按 logIndex → 完全同位后入环者胜');
{
  check('A1 事故形状：同秒买→卖（块 131253818 买 / 块 131253819 卖）→ 0（旧实现=1）', () => {
    assert.strictEqual(anchorOf([
      tick({ trade_type: 'buy', block_number: 131253818, log_index: 154 }),
      tick({ trade_type: 'sell', block_number: 131253819, log_index: 144 }),
    ]), 0);
  });
  check('A2 同秒卖→买：买块号大但 logIndex 小——块号优先 → 1（旧实现=0）', () => {
    assert.strictEqual(anchorOf([
      tick({ trade_type: 'sell', block_number: 100, log_index: 5 }),
      tick({ trade_type: 'buy', block_number: 101, log_index: 2 }),
    ]), 1);
  });
  check('A3 同块买→卖（li 5 → li 9）→ 0', () => {
    assert.strictEqual(anchorOf([
      tick({ trade_type: 'buy', block_number: 200, log_index: 5 }),
      tick({ trade_type: 'sell', block_number: 200, log_index: 9 }),
    ]), 0);
  });
  check('A4 同块卖→买（li 5 → li 9）→ 1', () => {
    assert.strictEqual(anchorOf([
      tick({ trade_type: 'sell', block_number: 200, log_index: 5 }),
      tick({ trade_type: 'buy', block_number: 200, log_index: 9 }),
    ]), 1);
  });
  check('A5 同秒三笔 买(300,1)→买(301,1)→卖(301,2)：块号同再比 logIndex → 0', () => {
    assert.strictEqual(anchorOf([
      tick({ trade_type: 'buy', block_number: 300, log_index: 1 }),
      tick({ trade_type: 'buy', block_number: 301, log_index: 1 }),
      tick({ trade_type: 'sell', block_number: 301, log_index: 2 }),
    ]), 0);
  });
  check('A6 不同秒仍取 max ts：更早一秒的买单不抢锚 → 0；更早一秒的卖单不拦买 → 1', () => {
    assert.strictEqual(anchorOf([
      tick({ trade_type: 'buy', block_number: 900, log_index: 1, timestamp: T60 - 1000 }),
      tick({ trade_type: 'sell', block_number: 901, log_index: 1 }),
    ]), 0);
    assert.strictEqual(anchorOf([
      tick({ trade_type: 'sell', block_number: 900, log_index: 1, timestamp: T60 - 1000 }),
      tick({ trade_type: 'buy', block_number: 901, log_index: 1 }),
    ]), 1);
  });
  check('A7 完全同位（块号·logIndex 全同）：后入环者胜（回放喂序即链序）', () => {
    assert.strictEqual(anchorOf([
      tick({ trade_type: 'buy', block_number: 200, log_index: 7 }),
      tick({ trade_type: 'sell', block_number: 200, log_index: 7 }),
    ]), 0);
    assert.strictEqual(anchorOf([
      tick({ trade_type: 'sell', block_number: 200, log_index: 7 }),
      tick({ trade_type: 'buy', block_number: 200, log_index: 7 }),
    ]), 1);
  });
  check('A8 无坐标裸 tick（单测形状）：后入环者胜', () => {
    assert.strictEqual(anchorOf([tick({ trade_type: 'buy' }), tick({ trade_type: 'sell' })]), 0);
    assert.strictEqual(anchorOf([tick({ trade_type: 'sell' }), tick({ trade_type: 'buy' })]), 1);
  });
  check('A9 无坐标行不抢带坐标行（同秒）', () => {
    assert.strictEqual(anchorOf([
      tick({ trade_type: 'sell', block_number: 500, log_index: 3 }),
      tick({ trade_type: 'buy' }),
    ]), 0);
    assert.strictEqual(anchorOf([
      tick({ trade_type: 'buy', block_number: 500, log_index: 3 }),
      tick({ trade_type: 'sell' }),
    ]), 1);
  });
  check('A10 ts 优先：更晚一秒的 tick 即使无坐标也接锚', () => {
    assert.strictEqual(anchorOf([
      tick({ trade_type: 'sell', block_number: 500, log_index: 3 }),
      tick({ trade_type: 'buy', timestamp: T60 + 1000 }),
    ], T60 + 1200), 1);
  });
  check('A11 无行 → 0（fail-closed 不变）', () => {
    assert.strictEqual(anchorOf([]), 0);
  });
}

console.log('B. 序无关：到达序≠链序，终态=链序终态');
{
  const g1 = [ // 链上最新=块 302 的买 → 1
    tick({ trade_type: 'buy', block_number: 300, log_index: 1 }),
    tick({ trade_type: 'sell', block_number: 301, log_index: 1 }),
    tick({ trade_type: 'buy', block_number: 302, log_index: 1 }),
  ];
  const g2 = [ // 链上最新=块 301 的 li=2 卖 → 0
    tick({ trade_type: 'buy', block_number: 300, log_index: 1 }),
    tick({ trade_type: 'buy', block_number: 301, log_index: 1 }),
    tick({ trade_type: 'sell', block_number: 301, log_index: 2 }),
  ];
  check('B1 直推路径乱序喂入：两组各 6 种到达序结论恒定（1 / 0）', () => {
    for (const p of permutations([0, 1, 2])) {
      assert.strictEqual(anchorOf(p.map(i => g1[i])), 1, 'g1 到达序 ' + p.join(''));
      assert.strictEqual(anchorOf(p.map(i => g2[i])), 0, 'g2 到达序 ' + p.join(''));
    }
  });
  check('B2 defer 两阶段（价格段按到达序、钱包段乱序回推）：终态同链序', () => {
    for (const p of permutations([0, 1, 2])) {
      for (const [g, want] of [[g1, 1], [g2, 0]]) {
        const fa = newFA();
        // 价格段=同一秒内 2→0→1 的到达序（WSS 批内乱序）；钱包段=p 的回推序
        for (const i of [2, 0, 1]) fa.processTick(g[i], { deferWallet: true, emitFactors: false });
        for (const i of p) fa.applyWalletTick(g[i], { emitFactors: false });
        assert.strictEqual(fa.buildFactorMap('0xtoken', T60 + 200).anchorTickIsBuy, want, '回推序 ' + p.join(''));
      }
    }
  });
  check('B3 anchor15sMaxBuyBnb 不受定序影响（15s 窗内最大单笔买入额）', () => {
    const fa = newFA();
    feed(fa, [
      tick({ trade_type: 'buy', bnb_amount: 0.33, block_number: 300, log_index: 1, timestamp: T60 - 5000 }),
      tick({ trade_type: 'buy', bnb_amount: 0.12, block_number: 301, log_index: 1 }),
      tick({ trade_type: 'sell', bnb_amount: 0.4, block_number: 302, log_index: 1 }),
    ]);
    const f = fa.buildFactorMap('0xtoken', T60 + 200);
    assert.strictEqual(f.anchorTickIsBuy, 0);
    assert.strictEqual(f.anchor15sMaxBuyBnb, 0.33);
  });
}

console.log('C. ★事故现场反证：GCB 0x0f063eeb…7777 真实 tick × 主包真腿 P19');
{
  const { PACK_DEFINITION } = require('../scripts/deploy-trading-strategy.cjs');
  // T370：P19 持续趋势臂已从主包删除；用注册表 steady_trend_climb 类型判据（仍在，active:false）做锚定事故回归
  const STEADY_TYPE = require('../src/market-analysis/point-type-router.js').POINT_TYPES.find(t => t.id === 'steady_trend_climb');
  const leg = { pointType: 'steady_trend_climb', condition: STEADY_TYPE.condition };
  assert.ok(leg && /anchorTickIsBuy == 1/.test(leg.condition), '注册表 steady_trend_climb 判据须含 anchorTickIsBuy == 1 子句');
  assert.ok(!PACK_DEFINITION.buyLegs.some(l => l.priority === 19), 'T370 后主包不含 P19');
  // wss_price_ticks 13 行（2026-11-02，flap；按 (block_number, log_index) 链上真序）：
  // [timestamp, trade_type, trader, sender, price_bnb, price_usd, bnb_amount, token_amount, block_number, log_index]
  const R = '0x1de460f363af910f51726def188f9004276bf4bc', G = '0x9e698d361bb2375bd335dad156accbbad45bf364';
  const S = {
    dev: '0x624a7af8b3fe44f9d381100963676712367b3c56',      // 首买 1 BNB；+61s 在见顶同秒砸 0.3403 B
    flip1: '0x30c3d3fa677f1ecd5461d0034fa57ba68b77faff',
    b1: '0x00bbebb4522ad6bdf2b363872b9b5cc0661acda1',       // 同块涌入买家（后清仓）
    b2: '0x74e1b7b417cdf272dc0eb3336a65cc20d69069e0',       // 同块涌入买家（后清仓）
    b3: '0xa5fe9c5118251475bda4fbf23e55b64e85a51f8c',       // 见顶买单（0.0995 B，+4 秒即卖）
    dev2: '0x030d39fc017dcb45bceb65815b0de75154b0d573',     // 首买钱包剩余 114,105,659 枚经此发起地址全砸
  };
  const RAW = [
    [1793628233000, 'buy', '0x90497450f2a706f1951b5bdda52b4e5d16f34c06', S.dev, 7.479088108e-9, 0.000005266329391962608, 1, 153711975.3828892, 131253683, 180],
    [1793628241000, 'buy', R, S.flip1, 8.00196382e-9, 0.000005634507395842994, 0.2475, 31672896.483823117, 131253701, 300],
    [1793628253000, 'sell', R, S.flip1, 7.479088108e-9, 0.000005266329391962608, 0.2401245, 31672896.483823117, 131253726, 44],
    [1793628290000, 'buy', R, S.b1, 8.172438876e-9, 0.0000057572267222557445, 0.3264346631140093, 41336271.236009724, 131253809, 21],
    [1793628290000, 'buy', R, S.b2, 8.942632655e-9, 0.000006299804069489971, 0.3467653368859907, 40157099.508595735, 131253809, 38],
    [1793628294000, 'buy', G, S.b3, 9.170032777e-9, 0.0000064600003192126, 0.0995, 10877776.609935353, 131253818, 154], // 峰值价买单
    [1793628294000, 'sell', R, S.dev, 8.381179784e-9, 0.000005904278141275196, 0.3402738277435372, 39606316.01980943, 131253819, 144], // 同秒砸盘=事故 tick
    [1793628298000, 'sell', G, S.b3, 8.1823191e-9, 0.000005764187030004478, 0.08827891688672748, 10877776.609935353, 131253827, 62],
    [1793628307000, 'sell', R, S.b1, 7.823479265e-9, 0.000005511395627288842, 0.1620561632014399, 20668135.618004862, 131253848, 106],
    [1793628307000, 'sell', R, S.b2, 7.49701327e-9, 0.00000528141057890366, 0.15069627751680273, 20078549.754297867, 131253848, 133],
    [1793628319000, 'sell', R, S.b2, 7.190563586e-9, 0.0000050655263934699995, 0.14447211216304703, 20078549.754297867, 131253874, 236],
    [1793628319000, 'sell', R, S.b1, 6.894331938e-9, 0.000004856840493737923, 0.14261162828814516, 20668135.618004862, 131253874, 263],
    [1793628347000, 'sell', G, S.dev2, 5.546337995e-9, 0.0000039066278026718986, 0.6914846142003005, 114105659.36307977, 131253935, 106], // 剩余筹码全砸→回地板
  ];
  const ticks = RAW.map(r => ({
    token_address: '0x0f063eeb8d7535ff252d2aaa31b4ae890e497777', timestamp: r[0], trade_type: r[1],
    trader_address: r[2], sender_address: r[3], price_bnb: r[4], price_usd: r[5],
    bnb_amount: r[6], token_amount: r[7], block_number: r[8], log_index: r[9],
    tx_hash: '0xtx', price_outlier: false, platform: 'flap', quote_token: null,
  }));
  const TOKEN = '0x0f063eeb8d7535ff252d2aaa31b4ae890e497777';
  // 引擎同款 meta（flap totalSupply=FLAP_TOTAL_SUPPLY 常量；出生=token_create 行 block_time）
  const tm = tokenMetaFromCreatePayload('flap', { symbol: 'GCB', creator: '0x90497450f2a706f1951b5bdda52b4e5d16f34c06' }, '2026-11-02T14:03:53Z');
  const fa = new FourMemeFactorAggregator({}, silent);
  fa.registerToken(TOKEN, {
    createdAtMs: tm.createdAtSec * 1000, totalSupply: tm.totalSupply, symbol: tm.symbol, name: tm.name,
    creatorAddress: tm.creator, platform: tm.platform,
  });
  // 新钱包画像集：fire 帧 freshWalletHoldPct=44.74%=三个涌入买家持仓 ÷ 全部持仓——首买 1 BNB 的
  // 钱包非新钱包、其余皆新钱包（由信号行反推；不注入则 freshWalletHoldPct=null、P19 恒假=反证空洞）
  fa.setFreshWalletProfiles(new Map([[S.dev, 0.5]]));

  const ce = new ConditionEvaluator();
  const conj = [];
  const flat = (node, out) => { if (node && node.type === 'AND') { flat(node.left, out); flat(node.right, out); } else out.push(node); };
  flat(ce.parseCondition(leg.condition), conj);
  const falseConj = (f) => conj.filter(c => { try { return ce._evaluateNode(c, f) !== true; } catch (e) { return true; } });
  const FIRE = 1793628294200; // 14:04:54.200=去抖到期（信号行 created_at）

  // C1 买单见顶帧（只喂到块 131253818 的买单）
  for (const t of ticks.slice(0, 6)) fa.processTick(t, { emitFactors: false });
  const fTop = fa.buildFactorMap(TOKEN, 1793628294000);
  check('C1 买单见顶帧：锚=买（1）；P19 为假——两道集中度门拦住（与锚子句无关）', () => {
    assert.strictEqual(fTop.anchorTickIsBuy, 1);
    assert.ok(fTop.tradedBlkConcPct >= 60, `tradedBlkConcPct=${fTop.tradedBlkConcPct}`);
    assert.ok(fTop.riseConcentrationPct >= 85, `riseConcentrationPct=${fTop.riseConcentrationPct}`);
    assert.strictEqual(ce.evaluate(leg.condition, fTop), false);
  });

  // C2~C6 fire 帧（再喂同秒砸盘卖单）
  fa.processTick(ticks[6], { emitFactors: false });
  const fFire = fa.buildFactorMap(TOKEN, FIRE);
  check('C2 fire 帧：买在下跌腿起点（fallLegSec=0.2 / fallLegDepthPct=8.6）；锚=链上最新一笔=卖单 → anchorTickIsBuy=0', () => {
    assert.strictEqual(fFire.fallLegSec, 0.2);
    assert.strictEqual(fFire.fallLegDepthPct, 8.6);
    assert.strictEqual(fFire.anchorTickIsBuy, 0); // 旧实现=1
  });
  check('C3 ★fire 帧 P19 为假，且唯一为假的合取项就是 `anchorTickIsBuy == 1`', () => {
    assert.strictEqual(ce.evaluate(leg.condition, fFire), false);
    const bad = falseConj(fFire);
    assert.strictEqual(bad.length, 1, '为假的合取项应恰 1 个：' + JSON.stringify(bad));
    assert.deepStrictEqual(bad[0], { type: 'COMPARISON', operator: '==', left: 'anchorTickIsBuy', right: '1' });
  });
  check('C4 ★反证：键覆写成旧值 1（=去掉修复）→ 同一帧 P19 为真=事故复现', () => {
    assert.strictEqual(ce.evaluate(leg.condition, Object.assign({}, fFire, { anchorTickIsBuy: 1 })), true);
  });
  const legsTrue = (f) => PACK_DEFINITION.buyLegs.map((l, i) => [i, l]).filter(([, l]) => { try { return ce.evaluate(l.condition, f) === true; } catch (e) { return false; } }).map(([i]) => i);
  check('C5 fire 帧全腿扫描：修后主包 8 腿无一为真；键=旧值 1 时注册表 P19 判据为真（事故复现）', () => {
    assert.deepStrictEqual(legsTrue(fFire), []);
    assert.strictEqual(ce.evaluate(leg.condition, Object.assign({}, fFire, { anchorTickIsBuy: 1 })), true);
  });
  check('C6 其后每帧链上最新一笔都是卖单 → anchorTickIsBuy 恒 0（砸盘后不再有买点）', () => {
    for (const t of ticks.slice(7)) {
      fa.processTick(t, { emitFactors: false });
      const f = fa.buildFactorMap(TOKEN, t.timestamp + 200);
      assert.strictEqual(f.anchorTickIsBuy, 0, `块 ${t.block_number}`);
    }
  });
}

console.log('D. 源码口径锁');
{
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
  check('D1 事件环带链序坐标 li（与 bn 同点入环）', () => {
    assert.ok(src.includes('bn: tick.block_number, li: tick.log_index });'), '事件环 push 须带 li: tick.log_index');
  });
  check('D2 锚定序不再是「无并列处理的严格大于」；同秒并列按块号、块内 logIndex（>=：同位后入环者胜）', () => {
    assert.ok(!src.includes('if (e.ts > maxTsSeen) { maxTsSeen = e.ts; maxTsBuy = e.buy ? 1 : 0; }'), '旧严格大于行须已移除');
    assert.ok(src.includes('eb > anchorBlk || (eb === anchorBlk && el >= anchorLog)'), '同秒并列定序表达式须在位');
  });
}

console.log('E. 事件环加字段不动 act* 族（同环同源键逐位不变）');
{
  const KEYS = ['actTotalBnb15s', 'actTotalBnb30s', 'actTotalBnb60s', 'actTotalBnb90s', 'actTotalBnb300s',
    'actBuyBnb', 'actSellBnb', 'actNetBnb', 'actTotalBnb', 'actTrades', 'actTraders', 'actBuyers', 'actSellers',
    'actNewTraders', 'anchor15sMaxBuyBnb', 'anchorTickIsBuy', 'splitBuyBnb90', 'splitBuyWallets90'];
  const mk = (withCoords) => [0, 1, 2, 3, 4].map(i => tick({
    trade_type: i % 2 ? 'sell' : 'buy', trader_address: 'w' + (i % 3), bnb_amount: 0.1 + 0.05 * i,
    timestamp: T60 - 9000 + i * 1500,
    block_number: withCoords ? 700 + i : undefined, log_index: withCoords ? i * 7 : undefined,
  }));
  const a = newFA(); feed(a, mk(false));
  const b = newFA(); feed(b, mk(true));
  const fa_ = a.buildFactorMap('0xtoken', T60 + 200), fb_ = b.buildFactorMap('0xtoken', T60 + 200);
  check('E1 带不带 bn/li：act* 族 / anchor15sMaxBuyBnb / anchorTickIsBuy（不同秒由 ts 定序）逐位相同', () => {
    for (const k of KEYS) assert.deepStrictEqual(fb_[k], fa_[k], k);
  });
}

console.log(`\n全部通过：${passed} 项`);
