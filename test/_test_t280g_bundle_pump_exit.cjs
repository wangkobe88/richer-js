#!/usr/bin/env node
/** T280g 捆绑拉盘作弊离场（2026-12-01 用户裁定 0x8ea194 案「两次连续大数量捆绑买入应该立即卖出」）
 *  + T288（2026-12-02 用户裁定「这两个捆绑块，需要间隔很近，并且捆绑钱包数量再大一些」）：间距键 + 订单无关块表
 *  + 钱包数线做成 FA 参数（缺省维持 5——22 票集合七臂对拍：抬到 6/7/8 均净负，取值待用户裁定）
 *  + T315 续四（2026-12-09 用户裁定「那就改成 ≥3 簇」，主包 v108——只存在一天即被续六取代）：簇数线 2 → 3
 *  + T338（2026-12-16 用户「高热票容易卖飞，建议提高一下卖出条件」→ 三臂对拍后裁定「那就落 hot15 吧」，主包 v132 → v133）：**加高热豁免子句 `AND actTotalBnb15s < 1.9`**
 *    （近 15 秒成交额 ≥1.9 BNB 的热票不触发全清，留仓交给其它卖腿；键缺失/非有限数 fail-closed 不触发）
 *  + T315 续六（2026-12-09 用户裁定「那就改为 最新一笔是卖出才离场…不需要探究太多了」，主包 v109）：**回到两簇 + anchorTickIsBuy == 0**
 *    （最新一笔 tick 是卖出才离场——拉盘后出现回落才认）。现行真值表：两簇 ∧ 间距 ≤30s 之后——
 *      · 最新一笔仍是买单（簇自己的买入 / 散买 flush）→ 不触发；   · 来一笔卖出 tick → 触发；
 *      · 最新 tick 未知（anchorTickIsBuy null）→ 不触发（fail-closed）；· 间距 >30s / 超高市值 → 不触发。
 *    A4 / B2 / B3 / B8 / B8b / B9 / D0 / D3 / D3b / D8 / E1 / E1b / E3 / C2 按续六口径改写；F 段 = 续六真值表 + 事故现场反证。
 *    对拍依据（三臂，新臂全豁免 + famous 冻结关）：本臂 Δ +0.63 / +0.41 / +0.73 B（三窗皆正）＞ ≥3 簇臂 +0.67 / −0.56 / +0.76 ＞ 原腿。
 *  零 DB 零网络：
 *   A. FA entryBundleBuyClusters 计数真值表（首买锚 / flush 语义 / 钱包数线缺省 5 / 金额线 / 卖出不进聚合器）
 *   B. T288 相邻簇最小间距键 entryBundlePairGapSec 真值表 + 事故现场反证（铁匠形状不触发、案源形状触发）
 *   C. 快照透传 / 部署包腿在位与条件可被三防线认得 */
'use strict';
const assert = require('assert');
const path = require('path');
const FA = require(path.join(__dirname, '..', 'src', 'services', 'FourMemeFactorAggregator.js'));
const FactorBuilder = require(path.join(__dirname, '..', 'src', 'trading-engine', 'core', 'FactorBuilder.js'));
const { ConditionEvaluator } = require(path.join(__dirname, '..', 'src', 'strategies', 'ConditionEvaluator.js'));
const EV = new ConditionEvaluator();
const PACK = require(path.join(__dirname, '..', 'scripts', 'deploy-trading-strategy.cjs')).PACK_DEFINITION;
const LEG = PACK.sellLegs.find((l) => l.id === 'bundlePumpExit');
let passed = 0, failed = 0;
const check = (name, fn) => { try { fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e.message}`); } };
const T0 = 1790802000000;
let li = 0;
const mk = (addr, ts, bn, bnb, w, buy = true) => ({ token_address: addr, trade_type: buy ? 'buy' : 'sell', trader_address: w, sender_address: null, price_bnb: 0.000001, price_usd: 0, bnb_amount: bnb, token_amount: 100000, block_number: bn, timestamp: ts, tx_hash: '0x' + (li++), log_index: li });
// totalSupply=1e7 × price_bnb=1e-6 → marketCap=10 BNB（<27 非超高市值）——T288 续「豁免超高市值」后，
// fire 真值表须落在非豁免域；超高豁免本身由 B8b 直接以 marketCap 维度专测（不改 price 常量以免牵动其它键）
const newFa = (addr) => { const fa = new FA({ fourmemeWs: {} }, { info() {}, warn() {}, error() {} }); fa.registerToken(addr, { createdAtMs: T0, totalSupply: 1e7, symbol: 'B', creatorAddress: null }); return fa; };
/** 一个簇：块 bn、首笔时刻 ts、n 个钱包各买 per BNB（每笔相隔 100ms——flush 判定看块号，不看块内时长） */
const cluster = (fa, addr, ts, bn, n, per = 0.1) => { for (let i = 0; i < n; i++) fa.processTick(mk(addr, ts + i * 100, bn, per, `w${bn}_${i}`)); };
/** 下一块的一笔散买 → flush 上一块聚合器（引擎是惰性 flush：后续没有买入 tick 就不会判簇） */
const flushAt = (fa, addr, ts, bn) => fa.processTick(mk(addr, ts, bn, 0.01, `wflush${bn}`));
const buyAt = (fa, addr, t) => fa.setBuyState(addr, { buyPriceBnb: 0.000001, buyTime: t, buySignalAt: t, buyPriceUsd: null });
const fm = (fa, addr, t) => fa.buildFactorMap(addr, t);
const fire = (m) => EV.evaluate(LEG.condition, m);
/** 一笔卖出 tick（块 bn、时刻 ts）→ 最新一笔 tick 变成卖出（anchorTickIsBuy=0）；卖出 tick 不进捆绑聚合器、不改簇计数 */
const sellAt = (fa, addr, ts, bn, bnb = 0.05) => fa.processTick(mk(addr, ts, bn, bnb, `wsell${bn}`, false));
/** T288 口径（v91 ~ v107：两簇 + 间距 ≤30s，不看最新 tick）——只用于「同一张因子表在旧口径下会触发」的反证 */
const OLD288 = 'entryBundleBuyClusters >= 2 AND entryBundlePairGapSec <= 30 AND (marketCap < 27 OR marketCap IS NULL)';
/** v108 口径（≥3 簇，不看最新 tick）——同上，只作反证 */
const OLD108 = 'entryBundleBuyClusters >= 3 AND entryBundlePairGapSec <= 30 AND (marketCap < 27 OR marketCap IS NULL)';

console.log('A. FA entryBundleBuyClusters 计数（簇 = 同块 ≥5 钱包买入〔factorParams.bundlePumpMinWallets 缺省〕∧ 合计 ≥0.2B）');
{
  const A = '0xt'; const fa = newFa(A);
  fa.processTick(mk(A, T0 + 1000, 100, 0.05, '0xa1'));
  fa.processTick(mk(A, T0 + 1100, 100, 0.04, '0xa2'));
  fa.processTick(mk(A, T0 + 2000, 101, 0.06, '0xa3'));
  check('A1 首买锚缺失（_bundleCountingSince=null）→ 簇全不计（0）、间距键 null', () => {
    const m = fm(fa, A, T0 + 2500);
    assert.strictEqual(m.entryBundleBuyClusters, 0); assert.strictEqual(m.entryBundlePairGapSec, null);
  });
  buyAt(fa, A, T0 + 3000);
  cluster(fa, A, T0 + 5000, 200, 8, 0.09); // 簇1：8 钱包 0.72B（同块聚合中）
  check('A2 同块聚合中不计数（flush 前后语义）', () => {
    const m = fm(fa, A, T0 + 5500);
    assert.strictEqual(m.entryBundleBuyClusters, 0); assert.strictEqual(m.entryBundlePairGapSec, null);
  });
  flushAt(fa, A, T0 + 6000, 201);
  check('A3 簇1 flush：8 钱包 0.72B ≥(8, 0.2) → 1；只有一个簇 → 间距 null → 卖腿条件 false', () => {
    const m = fm(fa, A, T0 + 6500);
    assert.strictEqual(m.entryBundleBuyClusters, 1); assert.strictEqual(m.entryBundlePairGapSec, null); assert.strictEqual(fire(m), false);
  });
  cluster(fa, A, T0 + 7000, 202, 8, 0.06); // 簇2：8 钱包 0.48B
  flushAt(fa, A, T0 + 9500, 203);
  check('A4 簇2 flush → 2；相邻间距 = 2.0s（7000−5000）——最新一笔仍是买单（散买 flush）→ T315 续六起卖腿条件 false（T288 口径同一张因子表上 true = 当初在这里卖飞的那一步）', () => {
    const m = fm(fa, A, T0 + 10000);
    assert.strictEqual(m.entryBundleBuyClusters, 2); assert.strictEqual(m.entryBundlePairGapSec, 2); assert.strictEqual(m.anchorTickIsBuy, 1);
    assert.strictEqual(fire(m), false);
    assert.strictEqual(EV.evaluate(OLD288, m), true);
  });
  sellAt(fa, A, T0 + 10400, 204);
  check('A4b ★T315 续六：来一笔卖出 tick（+10.4s）→ 最新一笔是卖出 → 条件 true（簇计数与间距不变——卖出 tick 不进聚合器）', () => {
    const m = fm(fa, A, T0 + 10800);
    assert.strictEqual(m.entryBundleBuyClusters, 2); assert.strictEqual(m.entryBundlePairGapSec, 2); assert.strictEqual(m.anchorTickIsBuy, 0);
    assert.strictEqual(fire(m), true);
  });
  cluster(fa, A, T0 + 11000, 205, 4, 0.1); flushAt(fa, A, T0 + 12000, 206);
  check('A5 小簇（4 钱包 0.4B）不计（钱包数线缺省 5——防正常散买误报）', () => {
    const m = fm(fa, A, T0 + 12500);
    assert.strictEqual(m.entryBundleBuyClusters, 2); assert.strictEqual(m.entryBundlePairGapSec, 2);
  });
  cluster(fa, A, T0 + 13000, 207, 8, 0.02); flushAt(fa, A, T0 + 14000, 208);
  check('A6 金额线：8 钱包合计 0.16B < 0.2B 不计', () => { assert.strictEqual(fm(fa, A, T0 + 14500).entryBundleBuyClusters, 2); });
  check('A7 卖出 tick 不进聚合器', () => {
    const Q = '0xq'; const fa2 = newFa(Q); buyAt(fa2, Q, T0 + 1000);
    for (let i = 0; i < 5; i++) fa2.processTick(mk(Q, T0 + 2000 + i * 100, 100, 0.10, `s${i}`, false));
    flushAt(fa2, Q, T0 + 2500, 101);
    assert.strictEqual(fm(fa2, Q, T0 + 2600).entryBundleBuyClusters, 0);
  });
}

console.log('B. T288 相邻簇最小间距键 entryBundlePairGapSec（秒；不足两簇 null；单调锁存取小）');
{
  check('B1 ★事故现场反证·铁匠形状：8 钱包（+142.8s）与 9 钱包（+355.8s）两簇间隔 213s → 计数 2、间距 213 → 卖腿条件 false（T280g 首版条件 entryBundleBuyClusters >= 2 在同一张因子表上是 true）', () => {
    const X = '0xb1'; const fa = newFa(X); buyAt(fa, X, T0);
    cluster(fa, X, T0 + 142800, 300, 8, 0.1); flushAt(fa, X, T0 + 143000, 301);
    cluster(fa, X, T0 + 355800, 302, 9, 0.1); flushAt(fa, X, T0 + 356000, 303);
    const m = fm(fa, X, T0 + 357000);
    assert.strictEqual(m.entryBundleBuyClusters, 2); assert.strictEqual(m.entryBundlePairGapSec, 213);
    assert.strictEqual(fire(m), false);
    assert.strictEqual(EV.evaluate('entryBundleBuyClusters >= 2', m), true);
  });
  check('B2 ★案源形状·0x8ea194：9 钱包（+12s）/ 9 钱包（+14s）间隔 2s → 最新一笔仍是买单 → T315 续六起此刻不触发（T288 口径同一张因子表上 true）；随后出现卖出 tick → 计数 2、间距 2、anchorTickIsBuy=0 → 条件 true（原案源在本版重新触发）', () => {
    const X = '0xb2'; const fa = newFa(X); buyAt(fa, X, T0);
    cluster(fa, X, T0 + 12000, 300, 9, 0.03); flushAt(fa, X, T0 + 13000, 301);
    cluster(fa, X, T0 + 14000, 302, 9, 0.03); flushAt(fa, X, T0 + 15000, 303);
    const m = fm(fa, X, T0 + 16000);
    assert.strictEqual(m.entryBundleBuyClusters, 2); assert.strictEqual(m.entryBundlePairGapSec, 2); assert.strictEqual(m.anchorTickIsBuy, 1);
    assert.strictEqual(fire(m), false);
    assert.strictEqual(EV.evaluate(OLD288, m), true, 'T288 口径下该形状在买单上就触发');
    sellAt(fa, X, T0 + 16000, 304, 0.05);
    const m2 = fm(fa, X, T0 + 17000);
    assert.strictEqual(m2.entryBundleBuyClusters, 2); assert.strictEqual(m2.entryBundlePairGapSec, 2); assert.strictEqual(m2.anchorTickIsBuy, 0);
    assert.strictEqual(fire(m2), true);
  });
  check('B3 最小间距锁存：簇 A(+0) → B(+100s) → C(+105s)——A、B 相距 100s 不成对，B、C 相距 5s → 键=5（取小，不被前面的 100 顶住）→ true', () => {
    const X = '0xb3'; const fa = newFa(X); buyAt(fa, X, T0);
    cluster(fa, X, T0 + 1000, 300, 8, 0.1); flushAt(fa, X, T0 + 2000, 301);
    const m1 = fm(fa, X, T0 + 2500); assert.strictEqual(m1.entryBundlePairGapSec, null); assert.strictEqual(fire(m1), false);
    cluster(fa, X, T0 + 101000, 302, 8, 0.1); flushAt(fa, X, T0 + 102000, 303);
    const m2 = fm(fa, X, T0 + 103000); assert.strictEqual(m2.entryBundleBuyClusters, 2); assert.strictEqual(m2.entryBundlePairGapSec, 100); assert.strictEqual(fire(m2), false);
    cluster(fa, X, T0 + 106000, 304, 8, 0.1); flushAt(fa, X, T0 + 107000, 305);
    const m3 = fm(fa, X, T0 + 108000); assert.strictEqual(m3.entryBundleBuyClusters, 3); assert.strictEqual(m3.entryBundlePairGapSec, 5); assert.strictEqual(fire(m3), false, '最新一笔仍是买单：不触发');
    sellAt(fa, X, T0 + 108500, 306);
    const m4 = fm(fa, X, T0 + 109000); assert.strictEqual(m4.entryBundlePairGapSec, 5); assert.strictEqual(fire(m4), true);
  });
  check('B4 单调取小：两对都远（213s 之后 300s）→ 键仍 213（不被更大的 300 顶掉）→ false', () => {
    const X = '0xb4'; const fa = newFa(X); buyAt(fa, X, T0);
    cluster(fa, X, T0 + 1000, 300, 8, 0.1); flushAt(fa, X, T0 + 2000, 301);
    cluster(fa, X, T0 + 214000, 302, 8, 0.1); flushAt(fa, X, T0 + 215000, 303);
    cluster(fa, X, T0 + 514000, 304, 8, 0.1); flushAt(fa, X, T0 + 515000, 305);
    const m = fm(fa, X, T0 + 516000);
    assert.strictEqual(m.entryBundleBuyClusters, 3); assert.strictEqual(m.entryBundlePairGapSec, 213); assert.strictEqual(fire(m), false);
  });
  check('B5 相邻=在「够格的簇」序列里相邻：9 钱包(+0) → 4 钱包小簇(+3s，不计、不打断) → 9 钱包(+47s) → 计数 2、间距 47（페비콘形状；按 30s 线不触发、60s 线触发）', () => {
    const X = '0xb5'; const fa = newFa(X); buyAt(fa, X, T0);
    cluster(fa, X, T0 + 1000, 300, 9, 0.08); flushAt(fa, X, T0 + 2000, 301);
    cluster(fa, X, T0 + 4000, 302, 4, 0.1); flushAt(fa, X, T0 + 5000, 303);
    cluster(fa, X, T0 + 48000, 304, 9, 0.1); flushAt(fa, X, T0 + 49000, 305);
    const m = fm(fa, X, T0 + 50000);
    assert.strictEqual(m.entryBundleBuyClusters, 2); assert.strictEqual(m.entryBundlePairGapSec, 47);
    assert.strictEqual(fire(m), false);
    assert.strictEqual(EV.evaluate('entryBundleBuyClusters >= 2 AND entryBundlePairGapSec <= 60', m), true);
  });
  check('B6 首买前的簇不参与配对：首买前 8 钱包簇 + 首买后 2s 的 8 钱包簇 → 计数 1、间距 null → false', () => {
    const X = '0xb6'; const fa = newFa(X);
    cluster(fa, X, T0 + 1000, 300, 8, 0.1); flushAt(fa, X, T0 + 2000, 301);
    buyAt(fa, X, T0 + 3000);
    cluster(fa, X, T0 + 5000, 302, 8, 0.1); flushAt(fa, X, T0 + 6000, 303);
    const m = fm(fa, X, T0 + 7000);
    assert.strictEqual(m.entryBundleBuyClusters, 1); assert.strictEqual(m.entryBundlePairGapSec, null); assert.strictEqual(fire(m), false);
  });
  check('B7 跨首买时刻的那个块：聚合器首笔早于首买 → flush 后也不计（锚看块内首笔时刻）', () => {
    const X = '0xb7'; const fa = newFa(X);
    cluster(fa, X, T0 + 2000, 300, 4, 0.1);
    buyAt(fa, X, T0 + 2500);
    cluster(fa, X, T0 + 2600, 300, 4, 0.1); // 同块续 4 钱包 → 块内共 8 钱包 0.8B，但首笔 T0+2000 < 首买 T0+2500
    flushAt(fa, X, T0 + 3000, 301);
    const m = fm(fa, X, T0 + 3500);
    assert.strictEqual(m.entryBundleBuyClusters, 0); assert.strictEqual(m.entryBundlePairGapSec, null);
  });
  check('B8 间距恰线 + 最新 tick（T315 续六：两簇 ∧ 间距 ≤30s ∧ anchorTickIsBuy == 0）：30.0s → true；30.5s → false；最新一笔是买单 / 未知 → false；单簇 / 间距 null → false', () => {
    const B = (o) => EV.evaluate(LEG.condition, { actTotalBnb15s: 0, ...o });
    assert.strictEqual(B({ entryBundleBuyClusters: 2, entryBundlePairGapSec: 30, anchorTickIsBuy: 0 }), true);
    assert.strictEqual(B({ entryBundleBuyClusters: 2, entryBundlePairGapSec: 30.5, anchorTickIsBuy: 0 }), false);
    assert.strictEqual(B({ entryBundleBuyClusters: 2, entryBundlePairGapSec: 2, anchorTickIsBuy: 1 }), false);
    assert.strictEqual(B({ entryBundleBuyClusters: 2, entryBundlePairGapSec: 2 }), false, 'anchorTickIsBuy 缺失（null）= 最新 tick 未知 → fail-closed');
    assert.strictEqual(B({ entryBundleBuyClusters: 3, entryBundlePairGapSec: 2, anchorTickIsBuy: 1 }), false, '三簇但最新是买单也不触发');
    assert.strictEqual(B({ entryBundleBuyClusters: 1, entryBundlePairGapSec: 2, anchorTickIsBuy: 0 }), false);
    assert.strictEqual(B({ entryBundleBuyClusters: 2, entryBundlePairGapSec: null, anchorTickIsBuy: 0 }), false);
    // T338 高热豁免恰线
    assert.strictEqual(B({ entryBundleBuyClusters: 2, entryBundlePairGapSec: 2, anchorTickIsBuy: 0, actTotalBnb15s: 1.89 }), true, '线下一分照触发');
    assert.strictEqual(B({ entryBundleBuyClusters: 2, entryBundlePairGapSec: 2, anchorTickIsBuy: 0, actTotalBnb15s: 1.9 }), false, '恰线=热票豁免');
    assert.strictEqual(B({ entryBundleBuyClusters: 2, entryBundlePairGapSec: 2, anchorTickIsBuy: 0, actTotalBnb15s: 5 }), false);
    assert.strictEqual(EV.evaluate(LEG.condition, { entryBundleBuyClusters: 2, entryBundlePairGapSec: 2, anchorTickIsBuy: 0 }), false, 'actTotalBnb15s 缺失 → fail-closed 不触发');
  });
  check('B8b 超高市值豁免（T288 续 2026-12-07 用户裁定「豁免超高市值」）：marketCap >= 27 → 不触发；<27 / null / 0=未知 → 照触发', () => {
    const fire2 = (mc) => EV.evaluate(LEG.condition, { entryBundleBuyClusters: 2, entryBundlePairGapSec: 2, anchorTickIsBuy: 0, actTotalBnb15s: 0, marketCap: mc });
    assert.strictEqual(fire2(26.99), true, '线下一分照触发');
    assert.strictEqual(fire2(27), false, '恰线=超高市值豁免');
    assert.strictEqual(fire2(100), false, '远超高不触发');
    assert.strictEqual(fire2(0), true, '市值不可得=0（totalSupply/价格缺失）→ fail-open 照触发');
    assert.strictEqual(fire2(null), true, 'IS NULL 臂照触发');
  });
  check('B9 牛屁形状：7 钱包(+110.8s) → 5 钱包(+206.8s) → 6 钱包(+207.8s)——缺省钱包数线 5 下三簇都够格：计数 3、最小间距 1（后两簇）；最新一笔仍是买单 → 不触发；出现卖出 tick → 触发', () => {
    const X = '0xb9'; const fa = newFa(X); buyAt(fa, X, T0);
    cluster(fa, X, T0 + 110800, 300, 7, 0.06); flushAt(fa, X, T0 + 111000, 301);
    cluster(fa, X, T0 + 206800, 302, 5, 0.1); flushAt(fa, X, T0 + 207000, 303);
    cluster(fa, X, T0 + 207800, 304, 6, 0.07); flushAt(fa, X, T0 + 208000, 305);
    const m = fm(fa, X, T0 + 209000);
    assert.strictEqual(m.entryBundleBuyClusters, 3); assert.strictEqual(m.entryBundlePairGapSec, 1); assert.strictEqual(fire(m), false, '最新一笔仍是买单');
    sellAt(fa, X, T0 + 209500, 306);
    assert.strictEqual(fire(fm(fa, X, T0 + 210000)), true, '出现卖出 tick → 触发');
  });
  check('B10 小数间距：1234ms → 1.23', () => {
    const X = '0xc0'; const fa = newFa(X); buyAt(fa, X, T0);
    cluster(fa, X, T0 + 1000, 300, 8, 0.1); flushAt(fa, X, T0 + 2000, 301);
    cluster(fa, X, T0 + 2234, 302, 8, 0.1); flushAt(fa, X, T0 + 3000, 303);
    assert.strictEqual(fm(fa, X, T0 + 3500).entryBundlePairGapSec, 1.23);
  });
}

console.log('D. 实时两阶段喂食（价格段先到、钱包段后回填且可乱序）——T288 顺序聚合器 → 订单无关块表');
{
  const ROUTER = '0xrouter';
  const mkArrival = (addr, ts, bn, bnb) => mk(addr, ts, bn, bnb, ROUTER); // 到站：sender 未知，只有聚合路由
  const mkWallet = (addr, ts, bn, bnb, w) => ({ ...mk(addr, ts, bn, bnb, ROUTER), sender_address: w }); // 回填：真实 sender
  // 两个 8 钱包簇（+12s / +14s，间隔 2s），各跟一个散买块让它闭合
  const scenario = () => {
    const rows = [];
    for (let i = 0; i < 8; i++) rows.push([T0 + 12000 + i * 100, 910, 0.11, `a${i}`]);
    rows.push([T0 + 13000, 911, 0.03, 'x1']);
    for (let i = 0; i < 8; i++) rows.push([T0 + 14000 + i * 100, 912, 0.06, `b${i}`]);
    rows.push([T0 + 15000, 913, 0.02, 'x2']);
    return rows;
  };
  const direct = (addr) => { const fa = newFa(addr); buyAt(fa, addr, T0); for (const [ts, bn, bnb, w] of scenario()) fa.processTick(mk(addr, ts, bn, bnb, w)); return { fa, m: fm(fa, addr, T0 + 20000) }; };
  /** 价格段按到达序全喂（sender 未知），返回 fa 与「钱包段回填前」的因子表 */
  const priceOnly = (addr) => { const fa = newFa(addr); buyAt(fa, addr, T0); for (const [ts, bn, bnb] of scenario()) fa.processTick(mkArrival(addr, ts, bn, bnb), { deferWallet: true, emitFactors: false }); return { fa, mid: fm(fa, addr, T0 + 16000) }; };
  const applyWallet = (fa, addr, rows) => { for (const [ts, bn, bnb, w] of rows) fa.applyWalletTick(mkWallet(addr, ts, bn, bnb, w), { emitFactors: false }); };
  const D0 = direct('0xd0');
  check('D0 直推路径基准：两簇计数 2、间距 2、最新一笔是买单 → T315 续六起条件 false（T288 口径同一张因子表上 true）；来一笔卖出 → true', () => {
    assert.strictEqual(D0.m.entryBundleBuyClusters, 2); assert.strictEqual(D0.m.entryBundlePairGapSec, 2); assert.strictEqual(D0.m.anchorTickIsBuy, 1);
    assert.strictEqual(fire(D0.m), false);
    assert.strictEqual(EV.evaluate(OLD288, D0.m), true);
    sellAt(D0.fa, '0xd0', T0 + 20500, 920);
    const m2 = fm(D0.fa, '0xd0', T0 + 21000);
    assert.strictEqual(m2.entryBundleBuyClusters, 2); assert.strictEqual(m2.entryBundlePairGapSec, 2); assert.strictEqual(fire(m2), true);
  });
  const P0 = priceOnly('0xd2');
  check('D2 价格段全到齐、钱包段一笔未回填：块表已登记（首笔时刻在）但钱包数为 0 → 簇计数 0、间距 null（钱包未知时绝不冒充成簇）', () => {
    const st = P0.fa._states.get('0xd2');
    const block910 = st._bundleBlocks.get(910);
    assert.strictEqual(block910.firstTs, T0 + 12000, '价格段登记的首笔时刻');
    assert.strictEqual(block910.wallets.size, 0, '钱包段未到：块表里还没有任何钱包');
    assert.strictEqual(P0.mid.entryBundleBuyClusters, 0); assert.strictEqual(P0.mid.entryBundlePairGapSec, null); assert.strictEqual(fire(P0.mid), false);
  });
  /** T280g 首版顺序聚合器（钱包段内、块号一变即 flush）的逐字复刻——只用于事故现场反证 */
  const legacySeq = (rows) => { let agg = null; let n = 0; for (const [, bn, bnb, w] of rows) { if (!agg || agg.bn !== bn) { if (agg && agg.wallets.size >= 5 && agg.total >= 0.2) n++; agg = { bn, wallets: new Set(), total: 0 }; } if (w) agg.wallets.add(w); agg.total += bnb; } return n; };
  check('D8 ★事故现场反证·钱包段跨块交错回推（910×4 → 912×4 → 910×4 → 912×4）：T280g 首版顺序聚合器把每个块拆成两个 4 钱包的半块（<5 不成簇）→ 计数 0（漏检）；现行块表实现 → 计数 2、间距 2', () => {
    const X = '0xd8'; const rows = scenario(); const first = rows.filter((r) => r[1] === 910); const second = rows.filter((r) => r[1] === 912); const rest = rows.filter((r) => r[1] !== 910 && r[1] !== 912);
    const order = [...rest, ...first.slice(0, 4), ...second.slice(0, 4), ...first.slice(4), ...second.slice(4)];
    assert.strictEqual(legacySeq(order), 0, '首版算法逐字复刻：应漏检');
    const fa = priceOnly(X).fa; applyWallet(fa, X, order);
    const m = fm(fa, X, T0 + 20000);
    assert.strictEqual(m.entryBundleBuyClusters, 2); assert.strictEqual(m.entryBundlePairGapSec, 2);
    assert.strictEqual(m.anchorTickIsBuy, 1);
    assert.strictEqual(fire(m), false, '最新一笔仍是买单：现行条件不触发');
    assert.strictEqual(EV.evaluate(OLD288, m), true, 'T288 口径下触发（块表实现不漏检）');
    sellAt(fa, X, T0 + 20500, 920);
    assert.strictEqual(fire(fm(fa, X, T0 + 21000)), true, '钱包段乱序回填后来一笔卖出 → 触发');
  });
  check('D3 钱包段回填后（倒序回填）≡ 直推：计数 2、间距 2 → 最新是买单时 false；卖出 tick 后 true（与 D0 逐值相同）', () => {
    applyWallet(P0.fa, '0xd2', [...scenario()].reverse());
    const m = fm(P0.fa, '0xd2', T0 + 20000);
    assert.strictEqual(m.entryBundleBuyClusters, 2); assert.strictEqual(m.entryBundlePairGapSec, 2); assert.strictEqual(m.anchorTickIsBuy, 1);
    assert.strictEqual(fire(m), false); assert.strictEqual(EV.evaluate(OLD288, m), true);
    sellAt(P0.fa, '0xd2', T0 + 20500, 920);
    assert.strictEqual(fire(fm(P0.fa, '0xd2', T0 + 21000)), true);
  });
  /** 三簇形状（两簇后面再来第三簇 +16s，各跟一个散买块让它闭合）——续六下簇数不再加分，只用来验证两阶段喂食的判定时序 */
  const scenario3 = () => [...scenario(), ...Array.from({ length: 8 }, (_, i) => [T0 + 16000 + i * 100, 914, 0.03, `c${i}`]), [T0 + 17000, 915, 0.02, 'x3']]; // 第三簇 8×0.03=0.24B（≥0.2 成簇；总 15s 内成交 <1.9 不触发 T338 高热豁免）
  check('D3b 两阶段喂食：三簇形状下价格段全到、钱包段乱序回填 → 最新是买单不触发；钱包段到齐后来一笔卖出 → 触发', () => {
    const X = '0xd3b'; const rows = scenario3();
    const faD = newFa(X); buyAt(faD, X, T0); for (const [ts, bn, bnb, w] of rows) faD.processTick(mk(X, ts, bn, bnb, w));
    const mD = fm(faD, X, T0 + 25000);
    assert.strictEqual(mD.entryBundleBuyClusters, 3); assert.strictEqual(mD.entryBundlePairGapSec, 2); assert.strictEqual(fire(mD), false);
    const PF = newFa(X); buyAt(PF, X, T0); for (const [ts, bn, bnb] of rows) PF.processTick(mkArrival(X, ts, bn, bnb), { deferWallet: true, emitFactors: false });   // 价格段全到、钱包段一笔未回填
    const P = { fa: PF, mid: fm(PF, X, T0 + 25000) };
    assert.strictEqual(P.mid.entryBundleBuyClusters, 0); assert.strictEqual(fire(P.mid), false);
    applyWallet(P.fa, X, [...rows].filter((r) => r[1] >= 914)); // 第三簇先回填 → 只有 1 簇
    const m1 = fm(P.fa, X, T0 + 25000); assert.strictEqual(m1.entryBundleBuyClusters, 1); assert.strictEqual(fire(m1), false);
    applyWallet(P.fa, X, [...rows].filter((r) => r[1] < 914).reverse()); // 前两簇乱序后到 → 3 簇
    const m3 = fm(P.fa, X, T0 + 25000); assert.strictEqual(m3.entryBundleBuyClusters, 3); assert.strictEqual(m3.entryBundlePairGapSec, 2); assert.strictEqual(fire(m3), false, '最新一笔仍是买单');
    sellAt(P.fa, X, T0 + 25500, 920);
    assert.strictEqual(fire(fm(P.fa, X, T0 + 26000)), true);
  });
  check('D4 钱包段跨块乱序（第二簇整块先回填、第一簇整块后回填）≡ 间距仍 2（相邻间距按首笔时刻排序，与评估顺序无关）', () => {
    const X = '0xd4'; const fa = priceOnly(X).fa; const rows = scenario();
    applyWallet(fa, X, rows.filter((r) => r[1] >= 912)); // 第二簇及其后的散买块先回填
    const m1 = fm(fa, X, T0 + 16000); assert.strictEqual(m1.entryBundleBuyClusters, 1); assert.strictEqual(m1.entryBundlePairGapSec, null);
    applyWallet(fa, X, rows.filter((r) => r[1] < 912)); // 第一簇后回填
    const m2 = fm(fa, X, T0 + 16000); assert.strictEqual(m2.entryBundleBuyClusters, 2); assert.strictEqual(m2.entryBundlePairGapSec, 2);
  });
  check('D5 晚到的钱包段补判：第一簇只回填 4 个（<5）不算；第 5 个到 → 此刻计簇', () => {
    const X = '0xd5'; const fa = priceOnly(X).fa; const rows = scenario(); const first = rows.filter((r) => r[1] === 910);
    applyWallet(fa, X, rows.filter((r) => r[1] !== 910));
    applyWallet(fa, X, first.slice(0, 4));
    assert.strictEqual(fm(fa, X, T0 + 16000).entryBundleBuyClusters, 1);
    applyWallet(fa, X, first.slice(4));
    const m = fm(fa, X, T0 + 16000); assert.strictEqual(m.entryBundleBuyClusters, 2); assert.strictEqual(m.entryBundlePairGapSec, 2);
  });
  check('D6 契约反证：钱包段的块号不是价格段登记过的块 → fail-loud 抛错（不静默建块）', () => {
    const X = '0xd6'; const fa = newFa(X); buyAt(fa, X, T0);
    fa.processTick(mkArrival(X, T0 + 1000, 700, 0.1), { deferWallet: true, emitFactors: false });
    assert.throws(() => fa.applyWalletTick(mkWallet(X, T0 + 1000, 701, 0.1, 'wz'), { emitFactors: false }), /两阶段喂食契约被破坏/);
  });
  check('D7 块表裁剪：300 个单笔买入块之后块表 ≤256；已计的簇与间距不回退', () => {
    const X = '0xd7'; const fa = newFa(X); buyAt(fa, X, T0);
    for (const [ts, bn, bnb, w] of scenario()) fa.processTick(mk(X, ts, bn, bnb, w));
    for (let i = 0; i < 300; i++) fa.processTick(mk(X, T0 + 20000 + i * 500, 1000 + i, 0.05, `s${i}`));
    const st = fa._states.get(X);
    assert.ok(st._bundleBlocks.size <= 256, `块表 ${st._bundleBlocks.size}`);
    const m = fm(fa, X, T0 + 200000);
    assert.strictEqual(m.entryBundleBuyClusters, 2); assert.strictEqual(m.entryBundlePairGapSec, 2);
  });
}

console.log('E. 钱包数线是 FA 参数（factorParams.bundlePumpMinWallets，缺省 5；实验级可覆盖——调线 / 对拍臂不改代码）');
{
  const run = (addr, cfg) => { const fa = new FA(cfg, { info() {}, warn() {}, error() {} }); fa.registerToken(addr, { createdAtMs: T0, totalSupply: 1e7, symbol: 'E', creatorAddress: null }); buyAt(fa, addr, T0); cluster(fa, addr, T0 + 1000, 800, 5, 0.1); flushAt(fa, addr, T0 + 2000, 801); cluster(fa, addr, T0 + 3000, 802, 6, 0.1); flushAt(fa, addr, T0 + 4000, 803); return { m: fm(fa, addr, T0 + 5000), fa }; };
  check('E1 缺省（无 factorParams）：5/6 钱包两簇间隔 2s → 计数 2、间距 2、最新是买单 → 现行条件 false（T288 口径 true——钱包数线缺省 5 的计数口径不变，22 票集合七臂对拍里 5 是最好的一档）；卖出 tick 后 true', () => {
    const { m, fa } = run('0xe1', { fourmemeWs: {} });
    assert.strictEqual(m.entryBundleBuyClusters, 2); assert.strictEqual(m.entryBundlePairGapSec, 2);
    assert.strictEqual(fire(m), false); assert.strictEqual(EV.evaluate(OLD288, m), true);
    sellAt(fa, '0xe1', T0 + 5500, 804);
    assert.strictEqual(fire(fm(fa, '0xe1', T0 + 6000)), true);
  });
  check('E1b ★T315 续六：三簇（5 / 6 / 7 钱包，间隔 2s）但最新一笔是买单 → 不触发（v108 口径在同一张因子表上 true）；来一笔卖出 → 触发', () => {
    const fa = new FA({ fourmemeWs: {} }, { info() {}, warn() {}, error() {} }); fa.registerToken('0xe1b', { createdAtMs: T0, totalSupply: 1e7, symbol: 'E1B', creatorAddress: null }); buyAt(fa, '0xe1b', T0);
    cluster(fa, '0xe1b', T0 + 1000, 800, 5, 0.1); flushAt(fa, '0xe1b', T0 + 2000, 801); cluster(fa, '0xe1b', T0 + 3000, 802, 6, 0.1); flushAt(fa, '0xe1b', T0 + 4000, 803);
    const m2 = fm(fa, '0xe1b', T0 + 4500); assert.strictEqual(m2.entryBundleBuyClusters, 2); assert.strictEqual(fire(m2), false);
    cluster(fa, '0xe1b', T0 + 5000, 804, 7, 0.1); flushAt(fa, '0xe1b', T0 + 6000, 805);
    const m3 = fm(fa, '0xe1b', T0 + 6500); assert.strictEqual(m3.entryBundleBuyClusters, 3); assert.strictEqual(m3.entryBundlePairGapSec, 2);
    assert.strictEqual(fire(m3), false, '三簇但最新是买单'); assert.strictEqual(EV.evaluate(OLD108, m3), true, 'v108 口径下触发');
    sellAt(fa, '0xe1b', T0 + 7000, 806);
    assert.strictEqual(fire(fm(fa, '0xe1b', T0 + 7500)), true);
  });
  check('E2 实验级覆盖 8（用户 2026-12-02「捆绑钱包数量再大一些」的首个取值）：5/6 钱包两簇全部不够格 → 计数 0 → false（对拍：22 票集合 −0.6781 B，梗 / WEIPAY / 章鱼 / 牛屁 / Gigacz 这些 5~6 钱包近邻簇的卖对票全部丢失）', () => {
    const { m } = run('0xe2', { fourmemeWs: { factorParams: { bundlePumpMinWallets: 8 } } });
    assert.strictEqual(m.entryBundleBuyClusters, 0); assert.strictEqual(m.entryBundlePairGapSec, null); assert.strictEqual(fire(m), false);
  });
  check('E3 部分覆盖不影响缺省：实验只带别的 factorParams（如 netBuyWinTrades:12——现存实验的真实形状）→ 钱包数线仍 5（两簇、最新是买单 → 现行条件 false、T288 口径 true；卖出 tick 后 true）', () => {
    const { m, fa } = run('0xe3', { fourmemeWs: { factorParams: { netBuyWinTrades: 12 } } });
    assert.strictEqual(m.entryBundleBuyClusters, 2); assert.strictEqual(fire(m), false); assert.strictEqual(EV.evaluate(OLD288, m), true);
    sellAt(fa, '0xe3', T0 + 5500, 804);
    assert.strictEqual(fire(fm(fa, '0xe3', T0 + 6000)), true);
  });
  check('E4 覆盖 7：7 钱包够格、6 钱包不够格 → 只有 1 簇、间距 null → false', () => {
    const fa = new FA({ fourmemeWs: { factorParams: { bundlePumpMinWallets: 7 } } }, { info() {}, warn() {}, error() {} }); fa.registerToken('0xe4', { createdAtMs: T0, totalSupply: 1e7, symbol: 'E4', creatorAddress: null }); buyAt(fa, '0xe4', T0);
    cluster(fa, '0xe4', T0 + 1000, 800, 7, 0.1); flushAt(fa, '0xe4', T0 + 2000, 801); cluster(fa, '0xe4', T0 + 3000, 802, 6, 0.1); flushAt(fa, '0xe4', T0 + 4000, 803);
    const m = fm(fa, '0xe4', T0 + 5000); assert.strictEqual(m.entryBundleBuyClusters, 1); assert.strictEqual(m.entryBundlePairGapSec, null); assert.strictEqual(fire(m), false);
  });
  check('E5 覆盖 8 下牛屁形状（7 → 5 → 6 钱包）全部不够格 → 计数 0（对拍里该票改由尖刺 / 百%止盈落袋，+268% → +226%）', () => {
    const X = '0xe5'; const fa = new FA({ fourmemeWs: { factorParams: { bundlePumpMinWallets: 8 } } }, { info() {}, warn() {}, error() {} }); fa.registerToken(X, { createdAtMs: T0, totalSupply: 1e7, symbol: 'E5', creatorAddress: null }); buyAt(fa, X, T0);
    cluster(fa, X, T0 + 110800, 300, 7, 0.06); flushAt(fa, X, T0 + 111000, 301); cluster(fa, X, T0 + 206800, 302, 5, 0.1); flushAt(fa, X, T0 + 207000, 303); cluster(fa, X, T0 + 207800, 304, 6, 0.07); flushAt(fa, X, T0 + 208000, 305);
    const m = fm(fa, X, T0 + 209000); assert.strictEqual(m.entryBundleBuyClusters, 0); assert.strictEqual(fire(m), false);
  });
}

console.log('C. 投影与包');
{
  check('C1 FactorBuilder 快照透传（两键；缺键=null）', () => {
    const o = FactorBuilder.buildFactorValuesForTimeSeries({ entryBundleBuyClusters: 2, entryBundlePairGapSec: 2 });
    assert.strictEqual(o.entryBundleBuyClusters, 2); assert.strictEqual(o.entryBundlePairGapSec, 2);
    const e = FactorBuilder.buildFactorValuesForTimeSeries({});
    assert.strictEqual(e.entryBundleBuyClusters, null); assert.strictEqual(e.entryBundlePairGapSec, null);
  });
  check('C2 部署包 bundlePumpExit 腿：两簇 ∧ 相邻间距 ≤30s ∧ 最新一笔是卖出 ∧ 近 15s 成交 <1.9B ∧ 非超高市值 全清 bypass P2 冷却 10s（T315 续六 + T338；位置不变）', () => {
    assert.ok(LEG, '腿在位');
    assert.strictEqual(LEG.condition, 'entryBundleBuyClusters >= 2 AND entryBundlePairGapSec <= 30 AND anchorTickIsBuy == 0 AND actTotalBnb15s < 1.9 AND (marketCap < 27 OR marketCap IS NULL)');
    assert.strictEqual(LEG.bypassDebounce, true);
    assert.strictEqual(LEG.priority, 2);
    assert.strictEqual(LEG.cooldownSec, 10);
    assert.strictEqual(PACK.sellLegs[27].id, 'bundlePumpExit', '捆绑拉盘腿位置 id 27（T440 拆分后索引）');
    assert.ok(!PACK.sellLegs.some((l) => l.id === 'mmStopLoss'), 'T373 做市币止损腿 mmStopLoss 已从主包删除');
    assert.strictEqual(PACK.sellLegs[28].id, 'mmBreakdownExit', 'T342 做市币破位即卖后续追加（T440 拆分后索引 28）');
    assert.deepStrictEqual(PACK.sellLegs.slice(29, 34).map((l) => l.id), ['profitLockExitMega', 'profitLockExitUltra', 'profitLockExitHigh', 'profitLockExitMid', 'profitLockExitLow'], 'T360 高点回撤锁利 → T440 拆五档五腿');
    assert.strictEqual(PACK.sellLegs[34].id, 'premiseFailExit', 'T367 早买前提失效因子卖腿追加');
    assert.strictEqual(PACK.sellLegs[PACK.sellLegs.length - 5].id, 'dipBounceExit', 'T387 方案A 续三 波段坑位反弹专属卖腿追加');
    assert.strictEqual(PACK.sellLegs[PACK.sellLegs.length - 4].id, 'mmStrongShapeLostExit', 'T399 强势做市币形态失位卖腿追加');
    assert.strictEqual(PACK.sellLegs[PACK.sellLegs.length - 3].id, 'mmInnerTradesExit', 'T409 强势做市币内盘交易次数过多卖腿追加');
    assert.strictEqual(PACK.sellLegs[PACK.sellLegs.length - 2].id, 'entrySmallSellBundleExit', 'T443 买入后小额捆绑砸盘确认离场卖腿追加');
    assert.strictEqual(PACK.sellLegs[PACK.sellLegs.length - 1].id, 'highProfitNoBackingExit', 'P-20261222-0406 高点无背书止盈卖腿追加（末位）');
  });
  check('C3 getFactorKeys 探针含两键 + 腿条件过三防线校验（未知因子被拦的反证一并）', () => {
    const fa = new FA({ fourmemeWs: {} }, { info() {}, warn() {}, error() {} });
    const KEYS = fa.getFactorKeys();
    assert.ok(KEYS.has('entryBundleBuyClusters') && KEYS.has('entryBundlePairGapSec') && KEYS.has('actTotalBnb15s'));
    const ev = new ConditionEvaluator();
    assert.deepStrictEqual(ev.validateCondition(ev.parseCondition(LEG.condition), KEYS).errors, []);
    const bad = ev.validateCondition(ev.parseCondition(LEG.condition.replace('entryBundlePairGapSec', 'entryBundlePairGap')), KEYS).errors;
    assert.ok(Array.isArray(bad) && bad.length > 0, '未知键应被拦');
  });
}

console.log('F. T315 续六 回到两簇 + anchorTickIsBuy == 0（2026-12-09 用户看完三臂对拍后裁定「那就改为 最新一笔是卖出才离场，这个策略是在 famous 阻挡卖出的前提下搞的，也未必准…不需要探究太多了」）');
{
  check('F1 ★事故现场反证·新臂持仓形状（春绿蛙 0x1c61595724a8e8aa3b57fd5743a129d92fd37777：买入后不久连续两个捆绑簇，T288 口径在第二簇的买单上全清在 −27%、之后又涨 4 倍）：两簇后最新一笔仍是买单 → 现行条件 false；同一张因子表在 T288 口径下是 true', () => {
    const X = '0xf1'; const fa = newFa(X); buyAt(fa, X, T0);
    cluster(fa, X, T0 + 8000, 400, 6, 0.06); flushAt(fa, X, T0 + 9000, 401);
    cluster(fa, X, T0 + 10000, 402, 5, 0.07); flushAt(fa, X, T0 + 11000, 403);
    const m = fm(fa, X, T0 + 12000);
    assert.strictEqual(m.entryBundleBuyClusters, 2); assert.strictEqual(m.entryBundlePairGapSec, 2); assert.strictEqual(m.anchorTickIsBuy, 1); assert.strictEqual(m.marketCap, 10);
    assert.strictEqual(fire(m), false);
    assert.strictEqual(EV.evaluate(OLD288, m), true);
  });
  check('F2 同一形状出现卖出 tick（+12s）→ anchorTickIsBuy=0 → 现行条件 true', () => {
    const X = '0xf2'; const fa = newFa(X); buyAt(fa, X, T0);
    cluster(fa, X, T0 + 8000, 400, 6, 0.06); flushAt(fa, X, T0 + 9000, 401);
    cluster(fa, X, T0 + 10000, 402, 5, 0.07); flushAt(fa, X, T0 + 11000, 403);
    sellAt(fa, X, T0 + 12000, 404);
    const m = fm(fa, X, T0 + 13000);
    assert.strictEqual(m.entryBundleBuyClusters, 2); assert.strictEqual(m.entryBundlePairGapSec, 2); assert.strictEqual(m.anchorTickIsBuy, 0); assert.strictEqual(fire(m), true);
  });
  check('F3 卖出 tick 之后又来买单（+14s）→ 最新一笔翻回买入 → 条件翻假（每次评估看当时最新的一笔：卖点需要「此刻正在回落」）', () => {
    const X = '0xf3'; const fa = newFa(X); buyAt(fa, X, T0);
    cluster(fa, X, T0 + 8000, 400, 6, 0.06); flushAt(fa, X, T0 + 9000, 401);
    cluster(fa, X, T0 + 10000, 402, 5, 0.07); flushAt(fa, X, T0 + 11000, 403);
    sellAt(fa, X, T0 + 12000, 404);
    assert.strictEqual(fire(fm(fa, X, T0 + 12500)), true);
    fa.processTick(mk(X, T0 + 14000, 405, 0.05, 'wbuy405'));
    assert.strictEqual(fire(fm(fa, X, T0 + 14500)), false);
  });
  check('F4 间距 >30s / 间距 null / 超高市值：即便是卖出 tick 也不触发（既有约束在新子句下照常生效）', () => {
    const F = (o) => EV.evaluate(LEG.condition, { actTotalBnb15s: 0, anchorTickIsBuy: 0, ...o });
    assert.strictEqual(F({ entryBundleBuyClusters: 2, entryBundlePairGapSec: 31, marketCap: 10 }), false);
    assert.strictEqual(F({ entryBundleBuyClusters: 2, entryBundlePairGapSec: null, marketCap: 10 }), false);
    assert.strictEqual(F({ entryBundleBuyClusters: 2, entryBundlePairGapSec: 2, marketCap: 27 }), false);
    assert.strictEqual(F({ entryBundleBuyClusters: 4, entryBundlePairGapSec: 2, marketCap: 26.99 }), true);
    assert.strictEqual(F({ entryBundleBuyClusters: 2, entryBundlePairGapSec: 2, marketCap: 10, actTotalBnb15s: 1.9 }), false, '热票豁免');
  });
  check('F5 腿形状不变：cards all / bypassDebounce / priority 2 / cooldownSec 10 / 位置 id sell_27_2（T440 拆分后）；描述带 T315 续六 留痕', () => {
    assert.strictEqual(LEG.cards, 'all'); assert.strictEqual(LEG.bypassDebounce, true); assert.strictEqual(LEG.priority, 2); assert.strictEqual(LEG.cooldownSec, 10);
    assert.strictEqual(PACK.sellLegs.indexOf(LEG), 27);
    assert.ok(/T315 续六/.test(LEG.description) && /anchorTickIsBuy == 0/.test(LEG.description) && /T338/.test(LEG.description) && /actTotalBnb15s/.test(LEG.description), '描述应留痕 T315 续六 + T338');
  });
}
console.log('G. T338 高热豁免子句 actTotalBnb15s < 1.9（2026-12-16 用户「高热票容易卖飞，建议提高一下卖出条件」→ 三臂对拍后裁定「那就落 hot15 吧」）');
{
  check('G1 ★事故现场反证：15 秒内成交 2.0B 的热票（两簇 + 卖出 tick 全满足，其余子句全真）→ 现行条件 false、旧口径（v132 无 actTotalBnb15s 子句）在同一张因子表上 true', () => {
    const X = '' + '0xg1'; const fa = newFa(X); buyAt(fa, X, T0);
    cluster(fa, X, T0 + 2000, 500, 8, 0.12); flushAt(fa, X, T0 + 3000, 501);   // 0.96 + 0.01
    cluster(fa, X, T0 + 4000, 502, 8, 0.12); flushAt(fa, X, T0 + 5000, 503);   // 0.96 + 0.01 → 15s 内约 1.94B
    sellAt(fa, X, T0 + 6000, 504, 0.05);
    const m = fm(fa, X, T0 + 7000);
    assert.strictEqual(m.entryBundleBuyClusters, 2); assert.strictEqual(m.entryBundlePairGapSec, 2); assert.strictEqual(m.anchorTickIsBuy, 0);
    assert.ok(m.actTotalBnb15s >= 1.9, '热票读数 actTotalBnb15s=' + m.actTotalBnb15s);
    const OLD = 'entryBundleBuyClusters >= 2 AND entryBundlePairGapSec <= 30 AND anchorTickIsBuy == 0 AND (marketCap < 27 OR marketCap IS NULL)';
    assert.strictEqual(EV.evaluate(OLD, m), true, '旧口径（v132）同表触发');
    assert.strictEqual(fire(m), false, 'T338：热票豁免');
  });
  check('G2 冷票（同形状但 15 秒成交 <1.9B）→ 现行条件 true；15 秒窗滑过后成交额降下来 → 重新可触发', () => {
    const X = '' + '0xg2'; const fa = newFa(X); buyAt(fa, X, T0);
    cluster(fa, X, T0 + 2000, 500, 6, 0.05); flushAt(fa, X, T0 + 3000, 501);  // 0.30 + 0.01
    cluster(fa, X, T0 + 4000, 502, 6, 0.05); flushAt(fa, X, T0 + 5000, 503);  // 0.30 + 0.01
    sellAt(fa, X, T0 + 6000, 504, 0.05);
    const m = fm(fa, X, T0 + 7000);
    assert.ok(m.actTotalBnb15s < 1.9, '冷票读数 actTotalBnb15s=' + m.actTotalBnb15s);
    assert.strictEqual(fire(m), true);
    // 窗口滑过：T0+19000 时 cutoff=T0+4000，T0+2000 的簇块不在 15s 窗内 → 读数下降
    const m2 = fm(fa, X, T0 + 19000);
    assert.ok(m2.actTotalBnb15s < m.actTotalBnb15s, '滑窗应衰减');
  });
}
console.log(`\nT280g+T288+T315 续六+T338 捆绑拉盘离场单测：${passed} 通过，${failed} 失败`);
process.exit(failed ? 1 : 0);
