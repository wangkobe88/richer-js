#!/usr/bin/env node
/**
 * T268 疑似弱庄币体系单测（2026-11-30 用户裁定「把这一类代币，从 持续爬升 这一臂中拆分出去，
 * 作为 疑似弱庄币」+「卖出侧不加类型，直接增加一个门」）——零 DB 零网络。
 *
 * 覆盖：
 *   A. 买侧 pointType 判据真值表：suspected_weak_zhuang=steady 判据全文 ∧ launchPullbackN==0 ∧
 *      lvb<1.49 ∧ tradedBlkConcPct<30；边界值；非弱庄回落 steady；排位（弱庄在 steady 前=形状子集优先认领）
 *   B. latch 键：markEntryWeakZhuang 写一次（首买定终身）/ 非布尔 no-op / 未锁存 null /
 *      发射形状 / FactorBuilder 快照透传
 *   C. 第九门 weak_zhuang_heat_hold 真值表：domain（entryWeakZhuangShape==1）/ 触发腿签名
 *      （condition 引用 entryWeakZhuangShape）/ 热度线 0.19（0.189 不拦 / 0.19 拦）/ null fail-open /
 *      非弱庄腿 offBy=leg_not_weak_zhuang_time / 恒开无 policy 维度 / 断流·下跌腿不受拦
 *   D. 版本 / 源码口径（版本号≥PT93、SG5、两引擎 markEntryWeakZhuang 调用点、卖腿四条在部署包）
 */
'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const SGL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'sell-gate-layer.js'));
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const FactorBuilder = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'FactorBuilder.js'));

let passed = 0, failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}

// steady 判据全文命中的因子表（弱庄三键可调）
const WEAK_FRAME = {
    tokenAgeSec: 120, currentVsLaunchPct: 35, priceMa60SlopePct: 10, actTotalBnb30s: 0.5,
    athVsFloorPct: 40, actTotalBnb: 0.2, chg10Pct: 1, chg30Pct: 2, anchorTickIsBuy: 1,
    mcapFromPeakPct: 5, lifetimeBuyVolumeBnb: 1.0, sinceLastFamousBigBuySec: 999,
    quietSpanMs: 0, actTotalBnb300s: 1.0, maxBlockBuyCircPct: 0, tradesRouterPct: 50,
    freshWalletHoldPct: 30, riseLegSec: 60, surgeStartSec: 20, tradedBlkConcPct: 20,
    tradedBlkChg5Pct: 5, famousFollowSlotMaxWallets: 2, gmgnRouterBuySharePct: 50,
    riseConcentrationPct: 30, launchPullbackN: 0,
};

console.log('A. 买侧 pointType 判据真值表');
{
    check('A1 弱庄形状命中：steady 全文 ∧ 三键（pullbackN=0 / lvb 1.0 / conc 20）→ suspected_weak_zhuang',
        () => assert.strictEqual(R.classifyPointType({ ...WEAK_FRAME }).type, 'suspected_weak_zhuang'));
    check('A2 边界：lvb 1.489 命中 / 1.49 出（回落 steady）',
        () => {
            assert.strictEqual(R.classifyPointType({ ...WEAK_FRAME, lifetimeBuyVolumeBnb: 1.489 }).type, 'suspected_weak_zhuang');
            assert.strictEqual(R.classifyPointType({ ...WEAK_FRAME, lifetimeBuyVolumeBnb: 1.49 }).type, 'steady_trend_climb');
        });
    check('A3 边界：conc 29.99 命中 / 30 出；conc null 命中（IS NULL 臂）',
        () => {
            assert.strictEqual(R.classifyPointType({ ...WEAK_FRAME, tradedBlkConcPct: 29.99 }).type, 'suspected_weak_zhuang');
            assert.strictEqual(R.classifyPointType({ ...WEAK_FRAME, tradedBlkConcPct: 30 }).type, 'steady_trend_climb');
            assert.strictEqual(R.classifyPointType({ ...WEAK_FRAME, tradedBlkConcPct: null }).type, 'suspected_weak_zhuang');
        });
    check('A4 pullbackN=1 出（有过回调的票不是弱庄无回调形状）',
        () => assert.strictEqual(R.classifyPointType({ ...WEAK_FRAME, launchPullbackN: 1 }).type, 'steady_trend_climb'));
    check('A5 弱庄三键不满足但 steady 全文满足 → 回落 steady（原类型零变化）',
        () => assert.strictEqual(R.classifyPointType({ ...WEAK_FRAME, lifetimeBuyVolumeBnb: 3 }).type, 'steady_trend_climb'));
    check('A6 注册表排位：suspected_weak_zhuang 在 steady_trend_climb 之前（形状子集优先认领）',
        () => {
            const pts = Array.isArray(R.POINT_TYPES) ? R.POINT_TYPES : Object.values(R.POINT_TYPES);
            const idx = (id) => pts.findIndex((p) => p.id === id);
            assert.ok(idx('suspected_weak_zhuang') >= 0 && idx('suspected_weak_zhuang') < idx('steady_trend_climb'));
        });
    check('A7 版本号 ≥PT93（弱庄立版；T275 PT97、T279 PT98 / T280 PT99）且新类型 active:true、policy 同 steady（全豁+显式激活臂集）',
        () => {
            assert.strictEqual(R.POINT_TYPE_VERSION, 'PT117'); // T274 起 PT96、T275 PT97、T279 回补类型立版 PT98、T289 PT112、纠正过错式买入两臂 PT113（PT93=弱庄类型立版）
            const pts = Array.isArray(R.POINT_TYPES) ? R.POINT_TYPES : Object.values(R.POINT_TYPES);
            const wz = pts.find((p) => p.id === 'suspected_weak_zhuang');
            const st = pts.find((p) => p.id === 'steady_trend_climb');
            assert.strictEqual(wz.active, true);
            assert.deepStrictEqual(wz.policy, st.policy);
        });
}

console.log('B. latch 键 entryWeakZhuangShape');
{
    const T0 = 1790802000000;
    const mkFA = () => {
        const fa = new FA({}, { info() {}, warn() {}, error() {} });
        fa.registerToken('0xt', { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
        return fa;
    };
    check('B1 未锁存：entryWeakZhuangShape=null（null=时间腿不触发、门不生效）',
        () => assert.strictEqual(mkFA().buildFactorMap('0xt', T0 + 1000).entryWeakZhuangShape, null));
    const fa1 = mkFA();
    fa1.markEntryWeakZhuang('0xt', true);
    check('B2 写 true→1；写一次（false 不覆盖）',
        () => {
            assert.strictEqual(fa1.buildFactorMap('0xt', T0 + 1000).entryWeakZhuangShape, 1);
            fa1.markEntryWeakZhuang('0xt', false);
            assert.strictEqual(fa1.buildFactorMap('0xt', T0 + 2000).entryWeakZhuangShape, 1);
        });
    const fa2 = mkFA();
    fa2.markEntryWeakZhuang('0xt', false);
    check('B3 写 false→0（非弱庄类型买入）',
        () => assert.strictEqual(fa2.buildFactorMap('0xt', T0 + 1000).entryWeakZhuangShape, 0));
    const fa3 = mkFA();
    fa3.markEntryWeakZhuang('0xt', 'yes');
    check('B4 非布尔 no-op 不写脏值 → null；未知 token no-op 不 throw',
        () => {
            assert.strictEqual(fa3.buildFactorMap('0xt', T0 + 1000).entryWeakZhuangShape, null);
            assert.doesNotThrow(() => mkFA().markEntryWeakZhuang('0xnope', true));
        });
    const fb = FactorBuilder.buildFactorValuesForTimeSeries({ entryWeakZhuangShape: 1 });
    const fbNull = FactorBuilder.buildFactorValuesForTimeSeries({});
    check('B5 FactorBuilder 快照透传（键在场 ?? null）',
        () => assert.deepStrictEqual([fb.entryWeakZhuangShape, fbNull.entryWeakZhuangShape], [1, null]));
    check('B6 getFactorKeys 探针含 entryWeakZhuangShape（卖腿条件三防线自动认得）',
        () => {
            const keys = new Set(mkFA().getFactorKeys());
            assert.ok(keys.has('entryWeakZhuangShape'));
        });
}

console.log('C. 第九门 weak_zhuang_heat_hold 真值表');
{
    const CFG = { famousHold: { maxSinceBuySec: 50, sellReleaseBnb: 10, releaseNoBuySec: 0 }, smartHold: { maxSinceBuySec: 0, sellReleaseBnb: 10, releaseNoBuySec: 0 }, machineHold: { minNetBuyBnb: 10, maxChg30Pct: 0 }, recoveryHold: { minPeakProfitPct: 100, maxLaunchPct: 100, minChg5Pct: -100 }, pumpArmHold: { enabled: true } };
    const WZ_LEG = { id: 'weakZhuangTime60', condition: 'entryWeakZhuangShape == 1 AND realHoldDuration >= 60' };
    const OTHER_LEG = { id: 'downtrendStopA', condition: 'fallLegSec >= 15 AND fallLegDepthPct >= 15' };
    const STALL_LEG = { id: 'stallStop', condition: 'idleSecSinceLastSubstantialTick >= 55' };
    const gate = (factors, leg, policy) => {
        const r = SGL.decideSellGateLayer({ cfg: CFG, factors, leg, policy: policy || {} });
        const row = r.rows.find((x) => x.id === 'weak_zhuang_heat_hold');
        return { r, row };
    };
    check('C1 命中：弱庄票 ∧ 弱庄时间腿 ∧ 近30s热（0.2）→ hit/activated/blocked 全真、拦下卖信号',
        () => {
            const { r, row } = gate({ entryWeakZhuangShape: 1, actTotalBnb30s: 0.2, marketCap: 10 }, WZ_LEG);
            assert.deepStrictEqual([r.pass, r.rule, row.hit, row.activated, row.blocked],
                [false, 'weak_zhuang_heat_hold', true, true, true]);
        });
    check('C2 热度线 0.19：0.189 不拦（放行卖）/ 0.19 拦（类整数线纪律 0.2→0.19）',
        () => {
            const a = gate({ entryWeakZhuangShape: 1, actTotalBnb30s: 0.189, marketCap: 10 }, WZ_LEG);
            const b = gate({ entryWeakZhuangShape: 1, actTotalBnb30s: 0.19, marketCap: 10 }, WZ_LEG);
            assert.deepStrictEqual([a.row.hit, a.r.pass, b.row.hit, b.r.pass], [false, true, true, false]);
        });
    check('C3 幻觉破形状：热度冷却（近30s 0.1）→ 不拦放行卖（每个时点独立评估）',
        () => {
            const { r, row } = gate({ entryWeakZhuangShape: 1, actTotalBnb30s: 0.1, marketCap: 10 }, WZ_LEG);
            assert.deepStrictEqual([row.hit, row.activated, r.pass], [false, true, true]);
        });
    check('C4 null 缺证据 fail-open：actTotalBnb30s/entryWeakZhuangShape 缺失 → 不拦放行',
        () => {
            const a = gate({ entryWeakZhuangShape: 1, marketCap: 10 }, WZ_LEG);
            const b = gate({ actTotalBnb30s: 1, marketCap: 10 }, WZ_LEG);
            assert.deepStrictEqual([a.r.pass, b.r.pass], [true, true]);
        });
    check('C5 domain：非弱庄票（latch=0）弱庄时间腿也不拦（腿条件理论恒 false，防呆）',
        () => {
            const { r, row } = gate({ entryWeakZhuangShape: 0, actTotalBnb30s: 1, marketCap: 10 }, WZ_LEG);
            assert.deepStrictEqual([row.hit, row.activated, r.pass], [false, true, true]);
        });
    check('C6 触发腿特例：断流/下跌止损腿不受本门拦（弱庄票真跌起来照常卖）',
        () => {
            const a = gate({ entryWeakZhuangShape: 1, actTotalBnb30s: 1, marketCap: 10 }, STALL_LEG);
            const b = gate({ entryWeakZhuangShape: 1, actTotalBnb30s: 1, marketCap: 10 }, OTHER_LEG);
            assert.deepStrictEqual([a.row.activated, a.row.hit, b.row.activated, b.row.hit], [false, false, false, false]);
            assert.ok(a.row.offBy.includes('leg_not_weak_zhuang_time'));
        });
    check('C7 恒开无 policy 维度：任何类型 policy 下激活只由触发腿决定（policy 不写本门键）',
        () => {
            const r = gate({ entryWeakZhuangShape: 1, actTotalBnb30s: 1, marketCap: 10 }, WZ_LEG, { famousHold: 'skip', nope: 1 });
            assert.deepStrictEqual([r.row.activated, r.row.blocked], [true, true]);
        });
    check('C8 门行文案：值=弱庄标记·近30s成交·热度；线=判据',
        () => {
            const { row } = gate({ entryWeakZhuangShape: 1, actTotalBnb30s: 0.3, marketCap: 10 }, WZ_LEG);
            assert.ok(row.value.includes('弱庄标记=是') && row.value.includes('近30s成交=0.3B') && row.value.includes('持续（有人接力）'));
            assert.ok(row.line.includes('0.19') && row.line.includes('entryWeakZhuangShape'));
        });
    check('C9 非弱庄腿门行值=触发腿=非弱庄时间腿',
        () => {
            const { row } = gate({ entryWeakZhuangShape: 1, actTotalBnb30s: 1, marketCap: 10 }, OTHER_LEG);
            assert.strictEqual(row.value, '触发腿=非弱庄时间腿');
        });
    check('C10 版本：SELL_GATE_LAYER_VERSION=SG5、链序末位=weak_zhuang_heat_hold',
        () => assert.deepStrictEqual([SGL.SELL_GATE_LAYER_VERSION, SGL.SELL_GATE_CHAIN[SGL.SELL_GATE_CHAIN.length - 1]],
            ['SG5', 'weak_zhuang_heat_hold']));
}

console.log('D. 源码口径');
{
    const src = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
    check('D1 两引擎买成交点调用 markEntryWeakZhuang（suspected_weak_zhuang 判定）',
        () => {
            for (const p of ['src/trading-engine/implementations/FourMemeWssTradingEngine.js', 'src/trading-engine/implementations/BacktestEngine.js']) {
                assert.ok(src(p).includes("markEntryWeakZhuang(token.token,") || src(p).includes("markEntryWeakZhuang(token.token, "), p);
            }
        });
    check('D2 FA 写一次守卫 + 常量线 0.19',
        () => {
            const f = src('src/services/FourMemeFactorAggregator.js');
            assert.ok(f.includes('_entryWeakZhuangShape != null) return; // 写一次'));
            const g = src('src/trading-engine/core/sell-gate-layer.js');
            assert.ok(g.includes('const WEAK_ZHUANG_HEAT_MIN_ACT30_BNB = 0.19;'));
        });
    check('D3 部署包四条弱庄时间腿在场（condition 引用 entryWeakZhuangShape、P2、确认窗 1500/3/60、冷却 60）',
        () => {
            const d = src('scripts/deploy-trading-strategy.cjs');
            for (const id of ['weakZhuangTime60', 'weakZhuangTime180', 'weakZhuangTime300', 'weakZhuangProfit50']) {
                assert.ok(d.includes(`"id": "${id}"`), id);
            }
            assert.strictEqual((d.match(/entryWeakZhuangShape == 1/g) || []).length, 4);
        });
    check('D4 买侧判据=steady 全文 ∧ 三键（源码含 launchPullbackN == 0 ∧ lvb < 1.49 ∧ conc < 30）',
        () => {
            const r = src('src/market-analysis/point-type-router.js');
            assert.ok(r.includes("AND launchPullbackN == 0") && r.includes('lifetimeBuyVolumeBnb < 1.49') && r.includes('tradedBlkConcPct < 30 OR tradedBlkConcPct IS NULL'));
        });
}

console.log(`\n疑似弱庄币体系单测：${passed} 通过，${failed} 失败`);
process.exit(failed > 0 ? 1 : 0);
