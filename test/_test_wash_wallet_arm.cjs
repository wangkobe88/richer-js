#!/usr/bin/env node
/**
 * T253b 反作弊识别·对倒钱包簇臂单测（2026-11-28 用户裁定「买笔占比如果特别大……
 * 又出现很多对倒，则说明形态不很正常」+网格拍板「买笔>80 ∧ ≥0.02B wash≥4」）
 * ——零 DB 零网络。
 *
 * 覆盖：
 *   A. FA 两键写点口径：≥0.02B 尘门边界 / 双向交集计对倒、单边不计 / buyCountRatioPct
 *      精确值（toFixed(2)）/ 无交易 null / defer 双段（价格段跳过、wallet 段真 sender
 *      补跑恰一次、幂等布尔置位）
 *   B. 臂判据真值表：80/80.1 边界、wash 3/4 边界、null 缺证据 fail-open 不拦
 *   C. 激活范围（T253b 显式激活臂）：allow 在场才拦；'all'/'cheatOnly' 恒不拦
 *      （算了只展示）；armed 下常规臂照常让位
 *   D. 版本 / 探针 / 快照透传 / 源码口径（WASH_TICK_MIN_BNB=0.02、双写点门）
 *
 * 用法：node test/_test_wash_wallet_arm.cjs
 */
'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');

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
const washKeys = (f) => ({ ratio: f.buyCountRatioPct, wash: f.washWalletCount });

console.log('A. FA 两键写点口径（≥0.02B 尘门 / 双向交集 / defer 双段）');
{
    // A1 尘门边界：0.0199 不记、0.02 记
    const fa = newFA();
    fa.processTick(mkTick({ sender_address: '0xw1', trade_type: 'buy', bnb_amount: 0.0199, block_number: 100 }));
    fa.processTick(mkTick({ sender_address: '0xw1', trade_type: 'sell', bnb_amount: 0.02, block_number: 101 }));
    let f = fa.buildFactorMap('0xtoken', T0 + 2000);
    check('A1 尘门边界：0.0199 买不记方向、0.02 卖记 → 单边 0 对倒；ratio=50（1 买 1 卖）',
        () => assert.deepStrictEqual(washKeys(f), { ratio: 50, wash: 0 }));
    // A2 双向交集：同钱包买+卖 ≥0.02 才算对倒；两钱包对倒 → 2
    fa.processTick(mkTick({ sender_address: '0xw1', trade_type: 'buy', bnb_amount: 0.02, block_number: 102 }));
    fa.processTick(mkTick({ sender_address: '0xw2', trade_type: 'buy', bnb_amount: 0.05, block_number: 103 }));
    fa.processTick(mkTick({ sender_address: '0xw2', trade_type: 'sell', bnb_amount: 0.05, block_number: 104 }));
    f = fa.buildFactorMap('0xtoken', T0 + 3000);
    check('A2 双向交集计对倒：w1 补买 0.02 → 1 个；w2 买+卖 → 2 个；ratio=60（3 买 2 卖）',
        () => assert.deepStrictEqual(washKeys(f), { ratio: 60, wash: 2 }));
    // A3 小钱包双写幂等：同一 tick 重复 feed 计数不变（布尔置位）
    fa.processTick(mkTick({ sender_address: '0xw2', trade_type: 'buy', bnb_amount: 0.02, block_number: 105 }));
    f = fa.buildFactorMap('0xtoken', T0 + 4000);
    check('A3 幂等：w2 重复买不增对倒数', () => assert.strictEqual(f.washWalletCount, 2));
    // A4 无交易 null（新注册未 feed）
    const fa2 = newFA();
    const f2 = fa2.buildFactorMap('0xtoken', T0 + 1000);
    check('A4 零交易：buyCountRatioPct=null（缺证据非 0）、washWalletCount=0（有证据零值）',
        () => assert.deepStrictEqual(washKeys(f2), { ratio: null, wash: 0 }));
}
{
    // A5 defer 双段：价格段 sender 未解析（假值=trader 聚合路由）跳过、wallet 段真 sender 补跑恰一次
    const fa = newFA();
    const r1 = mkTick({ sender_address: null, trader_address: '0xaggrouter', trade_type: 'buy', bnb_amount: 0.03, block_number: 100, log_index: 0 });
    fa.processTick(r1, { deferWallet: true });
    let f = fa.buildFactorMap('0xtoken', T0 + 1000);
    check('A5a defer 价格段：sender 未解析 → 不记对倒方向（wash 仍 0）', () => assert.strictEqual(f.washWalletCount, 0));
    // collector 回查完成后补喂 wallet 段（真 sender）
    fa.applyWalletTick(Object.assign({}, r1, { sender_address: '0xreal1' }));
    fa.applyWalletTick(Object.assign({}, r1, { sender_address: '0xreal1', trade_type: 'sell' }));
    fa.applyWalletTick(Object.assign({}, r1, { sender_address: '0xreal1', trade_type: 'sell' })); // 幂等重复补喂
    f = fa.buildFactorMap('0xtoken', T0 + 2000);
    check('A5b wallet 段真 sender 补跑：buy+sell 同钱包 → 1 个对倒；重复补喂幂等（ratio=计数段 1 买 100）',
        () => assert.deepStrictEqual(washKeys(f), { ratio: 100, wash: 1 }));
    // A5c 直推路径（无 defer）：价格段真实 sender 直接记（写点①）；wallet 段写点②的
    // vars.deferred 门只在 applyWalletTick（defer 专用入口）置位——生产直推行不会双喂
    const fa3 = newFA();
    const r2 = mkTick({ sender_address: '0xdirect1', trade_type: 'buy', bnb_amount: 0.04, block_number: 100, log_index: 0 });
    fa3.processTick(r2); // 直推：写点①记
    let f3 = fa3.buildFactorMap('0xtoken', T0 + 1000);
    check('A5c 直推路径：写点①记方向（ratio=100）；无 wallet 段补喂 → 对倒 0',
        () => assert.deepStrictEqual(washKeys(f3), { ratio: 100, wash: 0 }));
}

console.log('B. 臂判据真值表（>80 ∧ ≥6，null 缺证据 fail-open；FP52 线 4→6）');
{
    const arm = FP.armWashWalletCluster;
    check('B1 边界：80.0 不拦 / 80.1 拦；wash 5 不拦 / 6 拦',
        () => {
            assert.strictEqual(arm({ buyCountRatioPct: 80, washWalletCount: 6 }).hit, false);
            assert.strictEqual(arm({ buyCountRatioPct: 80.1, washWalletCount: 6 }).hit, true);
            assert.strictEqual(arm({ buyCountRatioPct: 81.6, washWalletCount: 5 }).hit, false);
            assert.strictEqual(arm({ buyCountRatioPct: 81.6, washWalletCount: 6 }).hit, true);
        });
    check('B2 双命中案源形状：0x658a（83.8/6）与 0xe377（87.1/8）都拦；FP52 起 0x1361（81.6/4）刻意放行',
        () => {
            assert.strictEqual(arm({ buyCountRatioPct: 83.8, washWalletCount: 6 }).hit, true);
            assert.strictEqual(arm({ buyCountRatioPct: 87.1, washWalletCount: 8 }).hit, true);
            assert.strictEqual(arm({ buyCountRatioPct: 81.6, washWalletCount: 4 }).hit, false);
        });
    check('B3 null 缺证据不拦（宁漏不冒充）：ratio null / wash null / 键缺席 / 入参 null',
        () => {
            assert.strictEqual(arm({ buyCountRatioPct: null, washWalletCount: 6 }).hit, false);
            assert.strictEqual(arm({ buyCountRatioPct: 90, washWalletCount: null }).hit, false);
            assert.strictEqual(arm({}).hit, false);
            assert.strictEqual(arm(null).hit, false);
        });
    check('B4 trace 键：命中带 ratioPct/washWallets；未命中 null 键照实',
        () => assert.deepStrictEqual(arm({ buyCountRatioPct: 81.6, washWalletCount: 6 }), { hit: true, ratioPct: 81.6, washWallets: 6 }));
}

console.log('C. 激活范围（T253b 显式激活臂：allow 才拦）');
{
    const base = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: { activity: { nearTail10BuyN: 3 } }, cheatDerived: {} });
    const WASH_FIX = { buyCountRatioPct: 81.6, washWalletCount: 6 };
    // C1 常规臂链（无 allow）：命中照算、不拦
    const r1 = FP.evaluateFactorPreBuy(base(), { trendFactors: WASH_FIX });
    const w1 = r1.gates.find((g) => g.id === 'wash_wallet');
    check('C1 无 allow：对倒命中照算展示（hit 真）但恒不激活不拦、pass=true',
        () => assert.deepStrictEqual([r1.pass, w1.hit, w1.activated, w1.blocked, w1.category], [true, true, false, false, 'anti_cheat']));
    // C2 cheatOnly 同样不拦（不进 CHEAT_CLASS_ARM_CODES）
    const r2 = FP.evaluateFactorPreBuy(base(), { armClass: 'cheat', trendFactors: WASH_FIX });
    const w2 = r2.gates.find((g) => g.id === 'wash_wallet');
    check('C2 armClass=cheat：对倒臂不激活（' + "'all'/'cheatOnly' 拦截集零变化" + '）',
        () => assert.deepStrictEqual([r2.pass, w2.activated, w2.blocked], [true, false, false]));
    // C3 allow 激活：命中 → 拒 wash_wallet_cluster
    const r3 = FP.evaluateFactorPreBuy(base(), { armAllow: ['wash_wallet_cluster'], trendFactors: WASH_FIX });
    const w3 = r3.gates.find((g) => g.id === 'wash_wallet');
    check('C3 allow 激活：拒 wash_wallet_cluster、wash 门行三元组全真',
        () => assert.deepStrictEqual([r3.pass, r3.reason, r3.arms, w3.hit, w3.activated, w3.blocked],
            [false, 'wash_wallet_cluster', ['wash_wallet_cluster'], true, true, true]));
    // C4 armed 下常规臂照常让位：cd400 命中 + allow 在场 → 放行（只激活对倒臂）
    const cd400Fix = Object.assign(base(), { cheatDerived: { nearDumpQualBlocks: 1, nearDumpMinAbsorbBnb: 0.01 } });
    const r4 = FP.evaluateFactorPreBuy(cd400Fix, { armAllow: ['wash_wallet_cluster'], trendFactors: WASH_FIX });
    const cd4 = r4.gates.find((g) => g.id === 'cd400');
    const w4 = r4.gates.find((g) => g.id === 'wash_wallet');
    check('C4 armed 下常规臂让位：cd400 原始命中 hit 真、未激活不拦；wash 命中照拦',
        () => assert.deepStrictEqual([r4.pass, r4.reason, cd4.hit, cd4.activated, cd4.blocked, w4.blocked],
            [false, 'wash_wallet_cluster', true, false, false, true]));
    // C5 resolveGateActivation 映射：factorCheckArmActivate → fpActiveArms；fp 保持 skip（armed）
    const act = GL.resolveGateActivation({ factorCheckArms: 'skip', factorCheckArmActivate: ['wash_wallet_cluster'], actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' });
    check('C5 policy 映射：fp=skip + fpActiveArms=[wash_wallet_cluster]（armed 组合）',
        () => assert.deepStrictEqual([act.fp, act.fpActiveArms, act.af, act.cheat, act.bp], ['skip', ['wash_wallet_cluster'], 'pass', 'skip', 'stuffingOnly']));
    // C6 门行值与类别
    const w6 = r3.gates.find((g) => g.id === 'wash_wallet');
    check('C6 门行展示值：买笔/对倒户数 + anti_cheat 类别',
        () => assert.deepStrictEqual([w6.value, w6.category, w6.id], ['买笔81.6% 对倒6户', 'anti_cheat', 'wash_wallet']));
}

console.log('C+. T256 参与结构三臂真值表（slope∧ratio 联立 / bundle≥70 / top2≥70）');
{
    check('C+1 holderTrend：slope≤−0.05 ∧ ratio≤−25 双真才拦；单真不拦（联立语义）；null 任一缺席 fail-open',
        () => {
            const a = FP.armHolderTrendLoss;
            assert.strictEqual(a({ holderTrendSlope: -0.05, holderTrendGrowthRatio: -25 }).hit, true); // 恰值双真
            assert.strictEqual(a({ holderTrendSlope: -0.05, holderTrendGrowthRatio: -24.9 }).hit, false); // ratio 出线
            assert.strictEqual(a({ holderTrendSlope: -0.049, holderTrendGrowthRatio: -25 }).hit, false); // slope 出线
            assert.strictEqual(a({ holderTrendSlope: -0.06, holderTrendGrowthRatio: null }).hit, false); // null 缺席
            assert.strictEqual(a({}).hit, false);
        });
    check('C+2 bundle≥70：恰值过线、69.9 不拦、null fail-open（top2_extreme FP57 退役不再断言；T311 起带流通量门槛 lifetimeBuyVolumeBnb）',
        () => {
            assert.strictEqual(FP.armBundleExtreme({ bundleClusterHoldCircPct: 70, lifetimeBuyVolumeBnb: 50 }).hit, true);
            assert.strictEqual(FP.armBundleExtreme({ bundleClusterHoldCircPct: 69.9, lifetimeBuyVolumeBnb: 50 }).hit, false);
            assert.strictEqual(FP.armBundleExtreme({}).hit, false);
            assert.strictEqual(FP.armBundleExtreme({ bundleClusterHoldCircPct: 70, lifetimeBuyVolumeBnb: 1.35 }).hit, false); // T311 薄票不拦
            assert.strictEqual(FP.armTop2Extreme, undefined, 'armTop2Extreme 已整链删除');
        });
    check('C+3 全链：命中进 arms（' + "'all' 类型照拦" + '）；armed（steady 激活集含两码）命中拦',
        () => {
            const FIX = { holderTrendSlope: -0.06, holderTrendGrowthRatio: -30, bundleClusterHoldCircPct: 75, top2HolderCircPct: 80, lifetimeBuyVolumeBnb: 50 };
            const base = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: { activity: { nearTail10BuyN: 3 } }, cheatDerived: {} });
            const r1 = FP.evaluateFactorPreBuy(base(), { trendFactors: FIX });
            assert.deepStrictEqual([r1.pass, r1.arms], [false, ['holder_trend_loss', 'bundle_extreme']]);
            const w1 = r1.gates.find((g) => g.id === 'holder_trend_loss');
            assert.deepStrictEqual([w1.hit, w1.activated, w1.blocked, w1.category], [true, true, true, 'participation']);
            // armed：steady 激活集（含三码）→ 命中拦
            const r2 = FP.evaluateFactorPreBuy(base(), { armAllow: ['holder_trend_loss', 'bundle_extreme'], trendFactors: FIX });
            assert.strictEqual(r2.pass, false);
            assert.deepStrictEqual(r2.arms.sort(), ['bundle_extreme', 'holder_trend_loss']);
            // 门行值
            const t = r2.gates.find((g) => g.id === 'holder_trend_loss');
            assert.strictEqual(t.value, '斜率-0.06 增长率-30%');
        });
}

console.log('D. 版本 / 探针 / 快照透传 / 源码口径');
{
    check('D1 FP 版本=FP62（FP52 wash 线 → FP58 T267 老票临买复热 → FP59 T280e 买前涌入 → FP60 T283 买点下跌腿 → FP61 T286 差集×激活同类型修复 → FP62 T289 买点是上涨腿的最后一跳 → FP63 T292 上涨腿不足 30 秒 + 上涨腿起点过高 → FP64 T293 最后一分钟涌入的买单大多是超小额）', () => assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP80'));
    check('D2 getFactorKeys 探针含两键（条件三防线自动认得）', () => {
        const fa = newFA();
        const keys = fa.getFactorKeys();
        assert.ok(keys.has('buyCountRatioPct') && keys.has('washWalletCount'));
    });
    check('D3 FactorBuilder 快照透传（键在场 ?? null——缺键不丢键）', () => {
        const fb = FactorBuilder.buildFactorValuesForTimeSeries({ buyCountRatioPct: 81.6, washWalletCount: 6 });
        assert.deepStrictEqual([fb.buyCountRatioPct, fb.washWalletCount], [81.6, 6]);
        const fbNull = FactorBuilder.buildFactorValuesForTimeSeries({});
        assert.deepStrictEqual([fbNull.buyCountRatioPct, fbNull.washWalletCount], [null, null]);
    });
    check('D4 源码口径：尘门常量 0.02 / processTick 写点 !deferWallet 门 / wallet 段 deferred 门',
        () => {
            const src = fs.readFileSync(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
            assert.ok(/const WASH_TICK_MIN_BNB = 0\.02;/.test(src), '尘门常量');
            assert.ok(/if \(!deferWallet && bnbAmount >= WASH_TICK_MIN_BNB && walletAddr\) \{/.test(src), '写点①直推门');
            assert.ok(/if \(vars\.deferred === true && bnbAmount >= WASH_TICK_MIN_BNB && walletAddr\) \{/.test(src), '写点②defer 门');
            assert.ok(/buyCountRatioPct: state\.tradeCount > 0/.test(src), 'ratio 键 null 语义');
        });
}

console.log(`\n对倒钱包簇臂单测：${passed} 通过，${failed} 失败`);
process.exit(failed > 0 ? 1 : 0);
