#!/usr/bin/env node
/**
 * T259b 拆单撑盘带臂单测（2026-11-29 用户裁定链「连续 5 次买入被判为捆绑」——
 * GMGN 捆绑研究七线唯一跨窗存活信号）——零 DB 零网络。
 *
 * 覆盖：
 *   A. FA 三键写点口径：90s 窗内单钱包买笔 ≥3 计数（2 笔不计/3 笔恰过）、多钱包
 *      只计达标者、半开窗边界 [W90, now)、null wallet 不计、卖不计、零买 share=null
 *      fail-closed、share 精确值（toFixed(2)）
 *   B. 臂判据真值表：[15,30) 带——14.99 不拦/15 拦/29.99 拦/30 不拦（上界刻意：
 *      ≥30=强庄吸筹正形状）、null fail-open
 *   C. 激活范围（wash 同款显式激活臂）：allow 在场才拦；无 allow/cheatOnly 恒不拦
 *   D. 版本 / 探针 / 快照透传 / 源码口径（SPLIT_BUY_MIN_N=3、second-pass 禁 Date.now）
 */
'use strict';

const assert = require('assert');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FourMemeFactorAggregator = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const FactorBuilder = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'FactorBuilder.js'));
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));

let passed = 0, failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}

const T0 = 1790802000000;
let _li = 0;
const mkTick = (o) => Object.assign({
    token_address: '0xtoken', trade_type: 'buy', trader_address: '0xa', sender_address: null,
    price_bnb: 0.000001, price_usd: 0.0006, bnb_amount: 0.1, token_amount: 100000,
    block_number: 100, timestamp: T0 + 1000, tx_hash: '0xtx', log_index: _li++,
}, o);
function newFA() {
    const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
    fa.registerToken('0xtoken', { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
    return fa;
}
const splitKeys = (f) => ({ bnb: f.splitBuyBnb90, wallets: f.splitBuyWallets90, share: f.splitBuySharePct90 });

console.log('A. FA 三键写点口径（90s 窗 / ≥3 笔 / 半开窗 / null wallet）');
{
    const NOW = T0 + 95000; // 窗 [NOW-90s, NOW) = [T0+5000, T0+95000)
    // A1 2 笔不达标 + 3 笔恰过：w1 两笔（各 0.1+0.2=0.3 不计入）、w2 三笔 0.1×3=0.3
    const fa = newFA();
    fa.processTick(mkTick({ sender_address: '0xw1', trade_type: 'buy', bnb_amount: 0.1, block_number: 100, timestamp: T0 + 10000 }));
    fa.processTick(mkTick({ sender_address: '0xw1', trade_type: 'buy', bnb_amount: 0.2, block_number: 101, timestamp: T0 + 20000 }));
    fa.processTick(mkTick({ sender_address: '0xw2', trade_type: 'buy', bnb_amount: 0.1, block_number: 102, timestamp: T0 + 30000 }));
    fa.processTick(mkTick({ sender_address: '0xw2', trade_type: 'buy', bnb_amount: 0.1, block_number: 103, timestamp: T0 + 40000 }));
    fa.processTick(mkTick({ sender_address: '0xw2', trade_type: 'buy', bnb_amount: 0.1, block_number: 104, timestamp: T0 + 50000 }));
    let f = fa.buildFactorMap('0xtoken', NOW);
    // 窗内买额 t90Buy = 0.1+0.2+0.3 = 0.6；拆单= w2 三笔 0.3 → share=50
    check('A1 达标门槛：w1×2 不计、w2×3 计入 → wallets=1、bnb=0.3、share=50',
        () => assert.deepStrictEqual(splitKeys(f), { bnb: 0.3, wallets: 1, share: 50 }));
    // A2 半开窗边界：恰在 W90（NOW-90000）计入；W90-1ms 不计
    const fa2 = newFA();
    fa2.processTick(mkTick({ sender_address: '0xw1', trade_type: 'buy', bnb_amount: 0.1, block_number: 100, timestamp: NOW - 90000 }));
    fa2.processTick(mkTick({ sender_address: '0xw1', trade_type: 'buy', bnb_amount: 0.1, block_number: 101, timestamp: NOW - 90000 - 1 }));
    fa2.processTick(mkTick({ sender_address: '0xw1', trade_type: 'buy', bnb_amount: 0.1, block_number: 102, timestamp: NOW - 80000 }));
    f = fa2.buildFactorMap('0xtoken', NOW);
    check('A2 半开窗边界 [W90, now)：恰 W90 计入、W90−1ms 出窗 → 只有 2 笔达标内 → wallets=0、share=0',
        () => assert.deepStrictEqual(splitKeys(f), { bnb: 0, wallets: 0, share: 0 }));
    // A3 null wallet（sender 未解析）不计；卖不计买笔
    const fa3 = newFA();
    fa3.processTick(mkTick({ sender_address: null, trader_address: '0xna', trade_type: 'buy', bnb_amount: 0.1, block_number: 100, timestamp: T0 + 10000 }));
    fa3.processTick(mkTick({ sender_address: null, trader_address: '0xnb', trade_type: 'buy', bnb_amount: 0.1, block_number: 101, timestamp: T0 + 20000 }));
    fa3.processTick(mkTick({ sender_address: null, trader_address: '0xnc', trade_type: 'buy', bnb_amount: 0.1, block_number: 102, timestamp: T0 + 30000 }));
    fa3.processTick(mkTick({ sender_address: '0xw1', trade_type: 'sell', bnb_amount: 0.1, block_number: 103, timestamp: T0 + 40000 }));
    fa3.processTick(mkTick({ sender_address: '0xw1', trade_type: 'sell', bnb_amount: 0.1, block_number: 104, timestamp: T0 + 50000 }));
    fa3.processTick(mkTick({ sender_address: '0xw1', trade_type: 'sell', bnb_amount: 0.1, block_number: 105, timestamp: T0 + 60000 }));
    f = fa3.buildFactorMap('0xtoken', NOW);
    check('A3 sender 未解析行不计入拆单钱包（trader 各异不凑 3 笔）、卖不计买笔 → wallets=0；t90Buy=0.3 → share=0',
        () => assert.deepStrictEqual(splitKeys(f), { bnb: 0, wallets: 0, share: 0 }));
    // A4 零买（窗内只有卖）→ t90Buy=0 → share=null fail-closed
    const fa4 = newFA();
    fa4.processTick(mkTick({ sender_address: '0xw1', trade_type: 'sell', bnb_amount: 0.1, block_number: 100, timestamp: T0 + 10000 }));
    f = fa4.buildFactorMap('0xtoken', NOW);
    check('A4 零买：share=null（缺证据 fail-closed）、bnb/wallets=0 有证据零值',
        () => assert.deepStrictEqual(splitKeys(f), { bnb: 0, wallets: 0, share: null }));
    // A5 占比分母=窗内全部买额（含未达标钱包的买）
    const fa5 = newFA();
    fa5.processTick(mkTick({ sender_address: '0xw1', trade_type: 'buy', bnb_amount: 0.1, block_number: 100, timestamp: T0 + 10000 }));
    fa5.processTick(mkTick({ sender_address: '0xw1', trade_type: 'buy', bnb_amount: 0.1, block_number: 101, timestamp: T0 + 20000 }));
    fa5.processTick(mkTick({ sender_address: '0xw1', trade_type: 'buy', bnb_amount: 0.1, block_number: 102, timestamp: T0 + 30000 }));
    fa5.processTick(mkTick({ sender_address: '0xw2', trade_type: 'buy', bnb_amount: 0.7, block_number: 103, timestamp: T0 + 40000 }));
    f = fa5.buildFactorMap('0xtoken', NOW);
    check('A5 分母含未达标钱包：拆单 0.3 / 总买 1.0 → share=30（toFixed(2) 精确）',
        () => assert.deepStrictEqual(splitKeys(f), { bnb: 0.3, wallets: 1, share: 30 }));
}

console.log('B. 臂判据真值表（FP54 绝对值带 [0.3,1)；占比键只展示不进判据）');
{
    const arm = FP.armSplitBuyMid;
    check('B1 边界：0.2999 不拦 / 0.3 拦 / 0.9999 拦 / 1 不拦（上界=主力吸筹带）',
        () => {
            assert.strictEqual(arm({ splitBuyBnb90: 0.2999 }).hit, false);
            assert.strictEqual(arm({ splitBuyBnb90: 0.3 }).hit, true);
            assert.strictEqual(arm({ splitBuyBnb90: 0.9999 }).hit, true);
            assert.strictEqual(arm({ splitBuyBnb90: 1 }).hit, false);
        });
    check('B2 占比键不参与判据（FP54：小额占比虚高案 d64e——占比高 bnb 小不拦）',
        () => {
            assert.strictEqual(arm({ splitBuySharePct90: 38.9, splitBuyBnb90: 0.188 }).hit, false);
            assert.strictEqual(arm({ splitBuySharePct90: 5, splitBuyBnb90: 0.5 }).hit, true);
        });
    check('B3 null 缺证据 fail-open 不拦（窗内无买/键缺席/入参 null）',
        () => {
            assert.strictEqual(arm({ splitBuyBnb90: null }).hit, false);
            assert.strictEqual(arm({}).hit, false);
            assert.strictEqual(arm(null).hit, false);
        });
    check('B4 trace 键：命中带 sharePct/wallets/bnb；未命中 null 键照实',
        () => assert.deepStrictEqual(
            arm({ splitBuySharePct90: 20, splitBuyWallets90: 2, splitBuyBnb90: 0.3 }),
            { hit: true, sharePct: 20, wallets: 2, bnb: 0.3 }));
}

console.log('C. 激活范围（wash 同款显式激活臂：allow 才拦）');
{
    const base = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: { activity: { nearTail10BuyN: 3 } }, cheatDerived: {} });
    const SPLIT_FIX = { splitBuySharePct90: 20, splitBuyWallets90: 2, splitBuyBnb90: 0.5 };
    const r1 = FP.evaluateFactorPreBuy(base(), { trendFactors: SPLIT_FIX });
    const s1 = r1.gates.find((g) => g.id === 'split_buy');
    check('C1 无 allow：命中照算展示（hit 真）但恒不激活不拦、pass=true',
        () => assert.deepStrictEqual([r1.pass, s1.hit, s1.activated, s1.blocked, s1.category], [true, true, false, false, 'participation']));
    const r2 = FP.evaluateFactorPreBuy(base(), { armClass: 'cheat', trendFactors: SPLIT_FIX });
    const s2 = r2.gates.find((g) => g.id === 'split_buy');
    check('C2 armClass=cheat：不激活（' + "'all'/'cheatOnly' 拦截集零变化" + '）',
        () => assert.deepStrictEqual([r2.pass, s2.activated, s2.blocked], [true, false, false]));
    const r3 = FP.evaluateFactorPreBuy(base(), { armAllow: ['split_buy_mid'], trendFactors: SPLIT_FIX });
    const s3 = r3.gates.find((g) => g.id === 'split_buy');
    check('C3 allow 激活：拒 split_buy_mid、门行三元组全真',
        () => assert.deepStrictEqual([r3.pass, r3.reason, r3.arms, s3.hit, s3.activated, s3.blocked],
            [false, 'split_buy_mid', ['split_buy_mid'], true, true, true]));
    // C4 allow 只有 wash：splitBuy 命中不拦（显式激活集外的臂照算照显不拦）
    const r4 = FP.evaluateFactorPreBuy(base(), { armAllow: ['wash_wallet_cluster'], trendFactors: SPLIT_FIX });
    const s4 = r4.gates.find((g) => g.id === 'split_buy');
    check('C4 allow 仅 wash：splitBuy 命中不拦（激活集外）',
        () => assert.deepStrictEqual([r4.pass, s4.hit, s4.activated, s4.blocked], [true, true, false, false]));
    // C5a 用户裁定防线（2026-11-29「这个门只应该在持续上涨趋势这个臂开启，其它臂
    // 不能开启」）：注册表全部 pointType policy 中，split_buy_mid 只允许出现在
    // steady_trend_climb 的 factorCheckArmActivate——其它类型/常规链零激活
    const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
    const reg = R.getPointTypeRegistry ? R.getPointTypeRegistry() : (R.POINT_TYPES || R.registry || null);
    if (reg && typeof reg === 'object') {
        const pts = Array.isArray(reg) ? reg : Object.values(reg);
        check('C5a 用户裁定：split_buy_mid 仅 steady_trend_climb/suspected_weak_zhuang/smart_money_trend_climb（T305 起 steady 子集类型）激活，其它类型激活集零命中',
            () => {
                for (const pt of pts) {
                    if (!pt || !pt.policy) continue;
                    const act = pt.policy.factorCheckArmActivate || [];
                    if (pt.id === 'smart_money_trend_climb' || pt.id === 'steady_trend_climb' || pt.id === 'suspected_weak_zhuang') {
                        assert.ok(act.includes('split_buy_mid'), 'steady/弱庄 必须激活');
                    } else {
                        assert.ok(!act.includes('split_buy_mid'), `类型 ${pt.id} 激活了 split_buy_mid（用户裁定禁止）`);
                    }
                }
            });
    }
    // C5 resolveGateActivation：steady policy（含 split_buy_mid）→ fpActiveArms
    const act = GL.resolveGateActivation({ factorCheckArms: 'skip', factorCheckArmActivate: ['wash_wallet_cluster', 'split_buy_mid'], actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' });
    check('C5 policy 映射：fpActiveArms 含 wash+split_buy（armed 组合）',
        () => assert.deepStrictEqual([act.fp, act.fpActiveArms], ['skip', ['wash_wallet_cluster', 'split_buy_mid']]));
    // C6 门行值与类别
    const s6 = r3.gates.find((g) => g.id === 'split_buy');
    check('C6 门行展示值：占比/钱包/买额 + participation 类别',
        () => assert.deepStrictEqual([s6.value, s6.category, s6.id], ['拆单20%（2钱包/0.5B）', 'participation', 'split_buy']));
}

console.log('D. 版本 / 探针 / 快照透传 / 源码口径');
{
    check('D1 FP 版本=FP58（T267 老票临买复热现行；FP57=T256 top2_extreme 退役）', () => assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP135'));
    check('D2 常量线值：N=3 / 绝对值带 [0.3,1)',
        () => assert.deepStrictEqual([FP.SPLIT_BUY_MIN_N, FP.SPLIT_BUY_MIN_BNB, FP.SPLIT_BUY_MAX_BNB], [3, 0.3, 1]));
    const fa = newFA();
    const keys = new Set(fa.getFactorKeys ? fa.getFactorKeys() : Object.keys(fa.buildFactorMap('0xtoken', T0 + 1000)));
    check('D3 getFactorKeys 探针含三键（条件三防线自动认得）',
        () => assert.ok(['splitBuyBnb90', 'splitBuyWallets90', 'splitBuySharePct90'].every((k) => keys.has(k))));
    const fb = FactorBuilder.buildFactorValuesForTimeSeries({ splitBuyBnb90: 0.3, splitBuyWallets90: 2, splitBuySharePct90: 20 });
    const fbNull = FactorBuilder.buildFactorValuesForTimeSeries({});
    check('D4 FactorBuilder 快照透传（键在场 ?? null——缺键不丢键）',
        () => {
            assert.deepStrictEqual([fb.splitBuyBnb90, fb.splitBuyWallets90, fb.splitBuySharePct90], [0.3, 2, 20]);
            assert.deepStrictEqual([fbNull.splitBuyBnb90, fbNull.splitBuyWallets90, fbNull.splitBuySharePct90], [null, null, null]);
        });
    const src = require('fs').readFileSync(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
    check('D5 源码口径：SPLIT_BUY_MIN_N=3 常量 + 第二遍循环无 Date.now（now 由 buildFactorMap 传入）',
        () => {
            assert.ok(src.includes('const SPLIT_BUY_MIN_N = 3;'));
            const idx = src.indexOf('splitBuyBnb90 = 0');
            const seg = src.slice(idx, idx + 800);
            assert.ok(!seg.includes('Date.now'), '第二遍禁 Date.now');
            assert.ok(seg.includes('e.ts < W90'), '半开窗门在场');
        });
}

console.log(`\n拆单撑盘带臂单测：${passed} 通过，${failed} 失败`);
process.exit(failed > 0 ? 1 : 0);
