#!/usr/bin/env node
/**
 * T245 上涨趋势认知因子族单测（steady_trend_climb 趋势质量维度，2026-11-28 计划）
 * ——零 DB 零网络。
 *
 * 十键（FourMemeFactorAggregator，zigzag detectSwings 复用 + act 环密度派生）：
 *   zigzag 7 键（原料=_relPriceTrend 链序可靠价，TREND_SWING_PCT=5 摆动阈值（2026-11-28 全票校准 5/8/10/12/15 定 5））：
 *   - riseLegSec：当前上涨腿已持续秒数（下跌腿=0 有证据零值；未定向/点数<2=null）
 *   - riseLegAmplPct：当前上涨腿累计涨幅 %（无腿=null）
 *   - riseConcentrationPct：腿内最大 10s 桶涨幅占比 %（均匀性主键；腿涨幅<5%=null）
 *   - launchPullbackN：发出后 ≥5% 回调次数（0=从无回调 有证据零值）
 *   - launchMaxPullbackPct：历史最大单腿回调深度 %（无回调=0）
 *   - riseLegStartVsFirstPct：当前腿起点价 vs 首可靠价 %（≈0=趋势含发出点）
 *   - swingDirSwitchN：最近 300s 方向切换次数（0=单向明确）
 *   密度 3 键（原料=_activityEvents 环，10s 窗；量<0.05B 比值失真=null）：
 *   - actTradersPerBnb：每 BNB 独立钱包数 / actNewTradersRatio：新钱包占比 % /
 *     actAvgTradeBnb：笔均成交额 BNB
 *
 * 覆盖：
 *   A. zigzag 状态机：单点全 null / 匀速爬升 riseLegSec 随 now 推进 / 8% 浅回调
 *      不分段 / 12% 深回调切段（N=1 + 下跌腿 riseLegSec=0）/ 未定向全 null
 *   B. 浓度桶数学：半开边界归属 / 单桶 100 / 两桶等涨幅 ≈47.6 / 腿涨幅 4.99% null
 *   C. 回调族：从无回调 0 值 / 三跌腿计数与最深 / 起点 vs 首价三态 / switchN 300s 窗
 *   D. 密度键：0.0499 null / 0.05 出值 / 零独立钱包 0 与 null 分形 / defer 乱序
 *   E. 探针+快照+源码口径（TREND_SWING_PCT=5 / 禁 Date.now / 白名单 ?? null）
 *   F.(文件内 E) T269 fallLegMaxDrop3sPct：直线砸盘=下跌腿自确认高点起 3s 内最大跌幅——一笔砸出 / 腿级锁存 / 慢跌 /
 *      窗外跌幅不算 / 腿未满窗 / 无腿 null / dir=0 早期下跌 / 探针+快照+源码口径
 *
 * 用法：node scripts/_test_uptrend_cognition_factors.cjs
 */
'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const FourMemeFactorAggregator = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const FactorBuilder = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'FactorBuilder.js'));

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
function newFA(factorParams) {
    const cfg = factorParams ? { fourmemeWs: { factorParams } } : {};
    const fa = new FourMemeFactorAggregator(cfg, { info() {}, warn() {}, error() {} });
    fa.registerToken('0xtoken', { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
    return fa;
}
// 价格喂入助手：每 tick 指定价与 ts（amount 0.1 ≥ minPriceUpdateBnb 0.002 → 可靠价入链）
function feedPrice(fa, seq) {
    for (const [ts, price] of seq) fa.processTick(mkTick({ timestamp: ts, price_bnb: price }));
}
const cog = (f) => ({
    sec: f.riseLegSec, surge: f.surgeStartSec, ampl: f.riseLegAmplPct, conc: f.riseConcentrationPct,
    pullN: f.launchPullbackN, pullMax: f.launchMaxPullbackPct,
    startVsFirst: f.riseLegStartVsFirstPct, switchN: f.swingDirSwitchN,
});
const BASE = 0.000001;
const P = (mult) => BASE * mult; // 相对价（首价 P(100)=1e-4 级别不 care，只 care 比例）

console.log('A. zigzag 状态机（TREND_SWING_PCT=5）');
{
    const fa = newFA();
    feedPrice(fa, [[T0 + 1000, P(100)]]);
    let f = fa.buildFactorMap('0xtoken', T0 + 1000);
    check('A1 单点 <2：zigzag 键全 null；回调族 drawdown 累计=0（有证据零值）', () => assert.deepStrictEqual(cog(f), { sec: null, surge: null, ampl: null, conc: null, pullN: 0, pullMax: 0, startVsFirst: null, switchN: null }));

    // 匀速爬升：100→120（+20%，每 5s 一步）→ dir=0 单调无中间价不确认首摆点
    // → 早期趋势语义（腿起点=序列最低点 100）
    const fa2 = newFA();
    feedPrice(fa2, [[T0 + 1000, P(100)], [T0 + 6000, P(106)], [T0 + 11000, P(112)], [T0 + 16000, P(120)]]);
    f = fa2.buildFactorMap('0xtoken', T0 + 16000);
    check('A2 早期趋势（dir0 单调涨）：riseLegSec=15（now−序列最低点）、ampl≈+20、pullN=0/max=0、switchN=0（无确认段）', () => {
        assert.strictEqual(cog(f).sec, 15);
        assert.strictEqual(cog(f).ampl, 20);
        assert.strictEqual(cog(f).pullN, 0);
        assert.strictEqual(cog(f).pullMax, 0);
        assert.strictEqual(cog(f).switchN, 0);
    });
    check('A2s surgeStartSec：连续爬升 +20% 无静默 → 阶段低点起算（=riseLegSec 同 15）', () => assert.strictEqual(cog(f).surge, 15));
    check('A2b riseLegSec 随 now 推进（虚拟钟；断流腿龄照走）', () => {
        const f2 = fa2.buildFactorMap('0xtoken', T0 + 20000);
        assert.strictEqual(cog(f2).sec, 19);
    });
    check('A2c startVsFirst：腿起点=首可靠价 100 → 0（趋势含发出点）', () => assert.strictEqual(cog(f).startVsFirst, 0));

    // 4.7% 浅回调不分段：120 → 114.4（-4.7% <5 不切峰；fromMin=+14.4 ≥5 确认谷@100、dir=1）
    fa2.processTick(mkTick({ timestamp: T0 + 21000, price_bnb: P(114.4) }));
    f = fa2.buildFactorMap('0xtoken', T0 + 21000);
    check('A3 4.7% 浅回调：确认谷不切峰（sec 照走、N=0）', () => {
        assert.strictEqual(cog(f).sec, 20);
        assert.strictEqual(cog(f).pullN, 0);
    });

    // 10% 深回调：先爬回 120 再跌 10%（108 = 120×0.9 ≥5 切峰@120、dir=-1）
    fa2.processTick(mkTick({ timestamp: T0 + 26000, price_bnb: P(120) }));
    fa2.processTick(mkTick({ timestamp: T0 + 31000, price_bnb: P(108) }));
    f = fa2.buildFactorMap('0xtoken', T0 + 31000);
    check('A4 10% 深回调：切段 pullN=1/max=10、下跌腿 riseLegSec=0（有证据零值）、ampl=null', () => {
        assert.strictEqual(cog(f).pullN, 1);
        assert.strictEqual(cog(f).pullMax, 10);
        assert.strictEqual(cog(f).sec, 0);
        assert.strictEqual(cog(f).ampl, null);
    });

    // 未定向整体下跌：价格阴跌（无中间价确认）
    const fa3 = newFA();
    feedPrice(fa3, [[T0 + 1000, P(100)], [T0 + 6000, P(99)], [T0 + 11000, P(98)]]);
    f = fa3.buildFactorMap('0xtoken', T0 + 11000);
    check('A5 未定向整体下跌：zigzag 键 null（无上涨证据）；回调族 drawdown=2（100→99 −1<5 不计？）', () => {
    // 序列 100→99→98：−1%/−1.01% 均 <5 → 回调累计 0
    assert.deepStrictEqual(cog(f), { sec: null, surge: null, ampl: null, conc: null, pullN: 0, pullMax: 0, startVsFirst: null, switchN: null });
  });
}

  // A6 surge 苏醒首笔（-32° 案型）：横盘 + 50s 静默 + 苏醒突破——苏醒首笔优先于段内次低点
  check('A6 surge 苏醒首笔（-32° 案型）：50s 静默后苏醒突破 → surge=苏醒首笔距 fire 19s', () => {
    const faw = newFA();
    faw.processTick(mkTick({ timestamp: T0 + 1000, price_bnb: P(5.5) }));
    faw.processTick(mkTick({ timestamp: T0 + 2000000, price_bnb: P(6.9707) }));
    faw.processTick(mkTick({ timestamp: T0 + 2000000 + 50000, price_bnb: P(7.1755) }));
    faw.processTick(mkTick({ timestamp: T0 + 2000000 + 51000, price_bnb: P(7.3923) }));
    faw.processTick(mkTick({ timestamp: T0 + 2000000 + 69000, price_bnb: P(8.8253) }));
    const fw = faw.buildFactorMap('0xtoken', T0 + 2000000 + 69000);
    assert.strictEqual(fw.surgeStartSec, 19);
  });
  check('A6b surge 苏醒但涨幅不足 8% → 回落阶段低点（苏醒首笔不达标不算拉升段）', () => {
    const faw = newFA();
    faw.processTick(mkTick({ timestamp: T0 + 1000, price_bnb: P(9.1161) }));
    faw.processTick(mkTick({ timestamp: T0 + 11000, price_bnb: P(9.2) }));
    faw.processTick(mkTick({ timestamp: T0 + 20000, price_bnb: P(9.6) }));
    faw.processTick(mkTick({ timestamp: T0 + 39000, price_bnb: P(9.8977) }));
    const fw = faw.buildFactorMap('0xtoken', T0 + 39000);
    assert.strictEqual(fw.surgeStartSec, 38);
  });

console.log('B. 浓度桶数学（10s 桶半开）');
{
    // 单桶：腿起点 ts 恰在桶边界场景——legStart=100@t1，桶 (t1, t1+10s] 内涨 20%
    const fa = newFA();
    feedPrice(fa, [[T0 + 1000, P(100)], [T0 + 2000, P(110)], [T0 + 4000, P(120)]]);
    // dir 0 期：120 触 fromMin=+20 ≥10 → points=[low@100]、dir=1；legs=[{100→120,+20}]
    let f = fa.buildFactorMap('0xtoken', T0 + 4000);
    check('B1 短腿（<10s）单桶：浓度=100（短促暴拉语义）', () => {
        assert.strictEqual(cog(f).ampl, 20);
        assert.strictEqual(cog(f).conc, 100);
    });
    // 两桶等涨幅：100→110（桶1，10s 内）+10%→121（桶2）总涨幅 21%，桶份额 10/21≈47.6
    const fa2 = newFA();
    feedPrice(fa2, [[T0 + 1000, P(100)], [T0 + 2000, P(110)], [T0 + 12000, P(121)]]);
    f = fa2.buildFactorMap('0xtoken', T0 + 12000);
    check('B2 两桶等涨幅：conc≈47.6（10/21）', () => {
        assert.strictEqual(cog(f).ampl, 21);
        assert.ok(Math.abs(cog(f).conc - 47.62) < 0.1, 'conc=' + cog(f).conc);
    });
    // 腿涨幅 4.99% → conc null；5.01% → 出值
    const fa3 = newFA();
    feedPrice(fa3, [[T0 + 1000, P(100)], [T0 + 2000, P(104.99)]]);
    f = fa3.buildFactorMap('0xtoken', T0 + 2000);
    check('B3 腿涨幅 4.99%：conc=null（防噪声）；ampl 照出', () => {
        assert.strictEqual(cog(f).ampl, 4.99);
        assert.strictEqual(cog(f).conc, null);
    });
    const fa4 = newFA();
    feedPrice(fa4, [[T0 + 1000, P(100)], [T0 + 2000, P(105.01)]]);
    f = fa4.buildFactorMap('0xtoken', T0 + 2000);
    check('B4 腿涨幅 5.01%：conc 出值（=100 单桶）', () => assert.strictEqual(cog(f).conc, 100));
}

console.log('C. 回调族 / 明确性');
{
    // 三跌腿序列：100→120（+20，dir0 单调）→107（-10.83 确认峰@120、dir=-1）→96（续跌）
    // →110（+14.58 确认谷@96、dir=1）→107（-2.7 <5 不切）→95（-11.2 从 110 确认峰@110）
    // →88（续跌）→97（+10.23 确认谷@88）→94（-3.1 <5 不切）
    // legs：120→96(-20)、96→110(+14.58)、110→88(-20)、88→94(+6.82) —— 下跌腿 2 段（-20、-20）
    const fa = newFA();
    feedPrice(fa, [
        [T0 + 1000, P(100)], [T0 + 3000, P(120)], [T0 + 5000, P(107)], [T0 + 7000, P(96)],
        [T0 + 9000, P(110)], [T0 + 11000, P(107)], [T0 + 13000, P(95)], [T0 + 15000, P(88)],
        [T0 + 17000, P(97)], [T0 + 19000, P(94)],
    ]);
    let f = fa.buildFactorMap('0xtoken', T0 + 19000);
    check('C1 drawdown 回调累计：pullN=4、pullMax=13.64、switchN=4（300s 内全部段）', () => {
        assert.strictEqual(cog(f).pullN, 4);
        assert.strictEqual(cog(f).pullMax, 13.64);
        assert.strictEqual(cog(f).switchN, 4);
    });
    check('C2 当前上涨腿（谷@88 ts=15000）：riseLegSec=4（19000−15000）、startVsFirst=−12（88/100−1）', () => {
        assert.strictEqual(cog(f).sec, 4);
        assert.strictEqual(cog(f).ampl, 6.82);
        assert.strictEqual(cog(f).startVsFirst, -12);
    });
    // switchN 300s 窗外不计：now 推到 300s 后，legs 全部出窗
    f = fa.buildFactorMap('0xtoken', T0 + 19000 + 301000);
    check('C3 300s 窗外：switchN=0（切换计数只数最近 300s）', () => assert.strictEqual(cog(f).switchN, 0));
    // 从无回调 0 值已在 A2 覆盖；首价缺失场景（_relFirstPriceBnb=0 不可达——registerToken 后首可靠价即首价）跳过
}

console.log('D. 密度三键（10s 窗 act 环）');
{
    // 0.0499 量 → null；0.05 → 出值。先喂窗外旧行让 0xa 首见在窗外（ratio 测非新钱包）
    const fa = newFA();
    fa.processTick(mkTick({ timestamp: T0 - 20000, bnb_amount: 0.5, trader_address: '0xa' })); // 窗外旧行（firstSeen 在窗外）
    const t = (i, amt, trader) => mkTick({ timestamp: T0 + 1000 * (i + 1), bnb_amount: amt, trader_address: trader });
    fa.processTick(t(0, 0.03, '0xa'));
    fa.processTick(t(1, 0.0199, '0xb'));
    let f = fa.buildFactorMap('0xtoken', T0 + 3000);
    check('D1 量 0.0499 <0.05：actTradersPerBnb=null（比值失真）', () => assert.strictEqual(f.actTradersPerBnb, null));
    fa.processTick(t(2, 0.05, '0xb'));
    f = fa.buildFactorMap('0xtoken', T0 + 4000);
    check('D2 量 0.05+：密度=2/0.0999≈20.02、ratio=50（0xb 新 0xa 非新）、avg≈0.0333', () => {
        assert.ok(Math.abs(f.actTradersPerBnb - 20.02) < 0.01, 'density=' + f.actTradersPerBnb);
        assert.strictEqual(f.actNewTradersRatio, 50);
        assert.ok(Math.abs(f.actAvgTradeBnb - 0.0333) < 0.0001, 'avg=' + f.actAvgTradeBnb);
    });
    // null-wallet 行：有量零独立钱包 → density=0 有证据、ratio=null
    const fa2 = newFA();
    fa2.processTick(mkTick({ timestamp: T0 + 1000, bnb_amount: 0.1, trader_address: null, sender_address: null }));
    f = fa2.buildFactorMap('0xtoken', T0 + 1000);
    check('D3 有量零独立钱包：density=0（有证据）、ratio=null', () => {
        assert.strictEqual(f.actTradersPerBnb, 0);
        assert.strictEqual(f.actNewTradersRatio, null);
        assert.strictEqual(f.actAvgTradeBnb, 0.1);
    });
    // 无交易：avg=null
    const fa3 = newFA();
    f = fa3.buildFactorMap('0xtoken', T0 + 1000);
    check('D4 无交易：三键 null（缺证据）', () => {
        assert.strictEqual(f.actAvgTradeBnb, null);
        assert.strictEqual(f.actTradersPerBnb, null);
        assert.strictEqual(f.actNewTradersRatio, null);
    });
    // defer 乱序：晚到旧行 ts 早于 cutoff 不影响窗口值
    const fa4 = newFA();
    fa4.processTick(mkTick({ timestamp: T0 + 20000, bnb_amount: 0.2, trader_address: '0xa' }));
    fa4.processTick(mkTick({ timestamp: T0 + 1000, bnb_amount: 0.5, trader_address: '0xb' })); // 旧行晚到
    f = fa4.buildFactorMap('0xtoken', T0 + 20000);
    check('D5 defer 旧行晚到：密度只计窗内行（1 钱包/0.2=5）', () => assert.strictEqual(f.actTradersPerBnb, 5));
}

console.log('E. 探针 + 快照 + 源码口径');
{
    const KEYS = ['riseLegSec', 'riseLegAmplPct', 'riseConcentrationPct', 'launchPullbackN', 'launchMaxPullbackPct', 'riseLegStartVsFirstPct', 'swingDirSwitchN', 'actTradersPerBnb', 'actNewTradersRatio', 'actAvgTradeBnb'];
    const fa = newFA();
    check('E1 getFactorKeys 探针含十键', () => {
        const keys = fa.getFactorKeys();
        for (const k of KEYS) assert.ok(keys.has(k), '缺键 ' + k);
    });
    check('E2 FactorBuilder 快照：{} 下十键在位且 null（缺键不掩盖）', () => {
        const snap = FactorBuilder.buildFactorValuesForTimeSeries({});
        for (const k of KEYS) assert.strictEqual(snap[k], null, k + ' 应 null');
    });
    const faSrc = fs.readFileSync(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
    const fbSrc = fs.readFileSync(path.join(ROOT, 'src', 'trading-engine', 'core', 'FactorBuilder.js'), 'utf8');
    check('E3 源码口径：TREND_SWING_PCT=5 / require detectSwings / _trendCognitionFactors 禁 Date.now', () => {
        assert.ok(/const TREND_SWING_PCT = 5;/.test(faSrc), '摆动阈值常量');
        assert.ok(/require\('\.\.\/market-analysis\/buy-point-snapshot'\)/.test(faSrc), 'detectSwings require');
        const body = faSrc.slice(faSrc.indexOf('_trendCognitionFactors(state, now)'), faSrc.indexOf('净买窗三键'));
        assert.ok(!/Date\.now/.test(body), '禁 Date.now');
    });
    check('E4 源码口径：FactorBuilder 白名单十行 ?? null', () => {
        for (const k of KEYS) assert.ok(fbSrc.includes(`${k}: factorResults.${k} ?? null`), k + ' 白名单行');
    });
}

console.log('D. T257 下跌趋势两键（上涨腿镜像；TREND_SWING_PCT=5）');
{
    const down = (f) => ({ sec: f.fallLegSec, depth: f.fallLegDepthPct });
    // D1 下跌腿进行中：确认高点后持续走低
    {
        const fa = newFA();
        feedPrice(fa, [[T0, P(100)], [T0 + 1000, P(110)], [T0 + 2000, P(120)], [T0 + 3000, P(112)], [T0 + 5000, P(108)]]);
        const f = fa.buildFactorMap('0xtoken', T0 + 6000);
        check('D1 下跌中：fallStart=确认高点（2000ms）→ sec=4.0、depth=(1−108/120)×100=10.0；riseLegSec=0 互斥', () => {
            assert.deepStrictEqual(down(f), { sec: 4, depth: 10 });
            assert.strictEqual(f.riseLegSec, 0);
        });
    }
    // D2 上涨腿中：fallLegSec=0 有证据零值、depth null
    {
        const fa = newFA();
        feedPrice(fa, [[T0, P(100)], [T0 + 1000, P(95)], [T0 + 2000, P(90)], [T0 + 3000, P(96)], [T0 + 4000, P(105)]]);
        const f = fa.buildFactorMap('0xtoken', T0 + 5000);
        check('D2 上涨中：fall=0/null；riseLegSec>0', () => {
            assert.strictEqual(f.fallLegSec, 0);
            assert.strictEqual(f.fallLegDepthPct, null);
            assert.ok(f.riseLegSec > 0);
        });
    }
    // D3 未定向整体下跌（单调跌、无摆动点）：fallStart=序列最高点（首点）
    {
        const fa = newFA();
        feedPrice(fa, [[T0, P(100)], [T0 + 1000, P(95)], [T0 + 2000, P(90)]]);
        const f = fa.buildFactorMap('0xtoken', T0 + 3000);
        check('D3 dir=0 整体下跌：fallStart=首点 → sec=3.0、depth=10.0', () => {
            assert.deepStrictEqual(down(f), { sec: 3, depth: 10 });
        });
    }
    // D4 未定向整体上涨：无下跌腿证据 → 双 null
    {
        const fa = newFA();
        feedPrice(fa, [[T0, P(100)], [T0 + 1000, P(105)], [T0 + 2000, P(110)]]);
        const f = fa.buildFactorMap('0xtoken', T0 + 3000);
        check('D4 dir=0 整体上涨：fall 双 null', () => assert.deepStrictEqual(down(f), { sec: null, depth: null }));
    }
    // D5 浅回撤不成腿（<5%）：从最低点起 +8% 已确认低点 → lastDir=1 上涨中
    // （detectSwings 从 min 反弹 ≥5% 即确认上涨）——浅回撤不确认下跌=上涨腿继续
    {
        const fa = newFA();
        feedPrice(fa, [[T0, P(100)], [T0 + 1000, P(110)], [T0 + 2000, P(108)]]);
        const f = fa.buildFactorMap('0xtoken', T0 + 3000);
        check('D5 浅回撤 1.8%<5%：仍在上涨腿 → fall=0/null（无下跌腿证据；rise>0）', () => {
            assert.deepStrictEqual(down(f), { sec: 0, depth: null });
            assert.ok(f.riseLegSec > 0);
        });
    }
    // D5b 确认高点后浅回撤（<5% 从高点）：下跌腿未确认 → lastDir=1 保持
    {
        const fa = newFA();
        feedPrice(fa, [[T0, P(100)], [T0 + 1000, P(95)], [T0 + 2000, P(105)], [T0 + 3000, P(110)], [T0 + 4000, P(108)]]);
        const f = fa.buildFactorMap('0xtoken', T0 + 5000);
        check('D5b 高点后浅回撤 1.8%：无确认高点 → 仍在上涨腿 fall=0/null', () => {
            assert.deepStrictEqual(down(f), { sec: 0, depth: null });
        });
    }
    // D6 点数不足（<2 点）：双 null
    {
        const fa = newFA();
        fa.processTick(mkTick({ timestamp: T0, price_bnb: P(100) }));
        const f = fa.buildFactorMap('0xtoken', T0 + 1000);
        check('D6 点数不足：fall 双 null', () => assert.deepStrictEqual(down(f), { sec: null, depth: null }));
    }
    // D7 探针与快照白名单
    {
        const fa = newFA();
        const keys = fa.getFactorKeys();
        check('D7 探针含 fallLegSec/fallLegDepthPct（条件三防线自动认得）', () => {
            assert.ok(keys.has('fallLegSec') && keys.has('fallLegDepthPct'));
        });
        const snap = FactorBuilder.buildFactorValuesForTimeSeries({});
        assert.strictEqual(snap.fallLegSec, null);
        assert.strictEqual(snap.fallLegDepthPct, null);
    }
}

console.log('E. T269 fallLegMaxDrop3sPct（直线砸盘：当前下跌腿内任意 3 秒窗口的最大跌幅 %；腿级锁存）');
{
    const d3 = (f) => f.fallLegMaxDrop3sPct;
    // E1 直线砸盘：高点 120（+2s）→ 3s 后一笔砸到 87（牛牛 0x115f…7777 形状：一笔 1.27B 卖单 3 秒砸掉 1/3）
    {
        const fa = newFA();
        feedPrice(fa, [[T0, P(100)], [T0 + 1000, P(110)], [T0 + 2000, P(120)], [T0 + 5000, P(87)]]);
        const f = fa.buildFactorMap('0xtoken', T0 + 6000);
        check('E1 ★ 直线砸盘：高点后 3s 内一笔砸出 (1−87/120)×100=27.5 → fallLegMaxDrop3sPct=27.5（=腿内跌幅；腿龄 4.0）', () => {
            assert.strictEqual(f.fallLegSec, 4);
            assert.strictEqual(f.fallLegDepthPct, 27.5);
            assert.strictEqual(d3(f), 27.5);
        });
        // E2 锁存：之后 10 秒继续跌到 80（腿内跌幅涨到 33.33）→ 3s 跌幅仍是 27.5
        feedPrice(fa, [[T0 + 15000, P(80)]]);
        const f2 = fa.buildFactorMap('0xtoken', T0 + 16000);
        check('E2 ★ 腿级锁存：腿龄 14s、腿内跌幅 33.33 → fallLegMaxDrop3sPct 仍 27.5（3 秒内砸出的跌幅不随腿龄增长；第六门 8 秒确认窗后重评仍认得这条腿是直线砸出来的）', () => {
            assert.strictEqual(f2.fallLegSec, 14);
            assert.strictEqual(f2.fallLegDepthPct, 33.33);
            assert.strictEqual(d3(f2), 27.5);
        });
    }
    // E3 慢跌：高点后每秒跌一点（3s 内只跌 5.83）
    {
        const fa = newFA();
        // ⚠zigzag 细节（detectSwings：dir=0 下首个「非新高非新低」的点会先确认前一个低点并把 ext 重置成当前点）：
        //   +3s 的 118 确认了 T0 的低点 100、ext=118——上涨腿的高点从此按 118 算（120 被让位）；此后逐点缓跌到 112 才确认高点
        feedPrice(fa, [[T0, P(100)], [T0 + 1000, P(110)], [T0 + 2000, P(120)], [T0 + 3000, P(118)], [T0 + 4000, P(116)], [T0 + 5000, P(112)]]);
        const f = fa.buildFactorMap('0xtoken', T0 + 6000);
        check('E3 慢跌：确认高点 118（+3s）后每秒跌一点，窗内最低 112 → 腿内跌幅 5.08、fallLegMaxDrop3sPct=5.08（不算直线砸盘）', () => {
            assert.strictEqual(f.fallLegSec, 3);
            assert.strictEqual(f.fallLegDepthPct, 5.08);
            assert.strictEqual(d3(f), 5.08);
        });
    }
    // E4 窗外的跌幅不算：高点 120（+2s）→ 3s 窗内无后续点 → +6s 才跌到 112
    {
        const fa = newFA();
        feedPrice(fa, [[T0, P(100)], [T0 + 1000, P(110)], [T0 + 2000, P(120)], [T0 + 6000, P(112)]]);
        const f = fa.buildFactorMap('0xtoken', T0 + 7000);
        check('E4 跌幅发生在 3s 窗之外：腿内跌幅 6.67、fallLegMaxDrop3sPct=0（有证据零值——窗内只有起点自身）', () => {
            assert.strictEqual(f.fallLegDepthPct, 6.67);
            assert.strictEqual(d3(f), 0);
        });
    }
    // E5 腿未满窗：到目前为止的跌幅（窗内再跌会更新）
    {
        const fa = newFA();
        feedPrice(fa, [[T0, P(100)], [T0 + 1000, P(110)], [T0 + 2000, P(120)], [T0 + 4000, P(110)]]);
        const f = fa.buildFactorMap('0xtoken', T0 + 4500);
        check('E5 腿未满 3s 窗：fallLegMaxDrop3sPct=到目前为止的跌幅 8.33（窗未走完，只增不减）', () => {
            assert.strictEqual(d3(f), 8.33);
            assert.strictEqual(f.fallLegSec, 2.5);
        });
        feedPrice(fa, [[T0 + 5000, P(90)]]);
        const f2 = fa.buildFactorMap('0xtoken', T0 + 5500);
        // E5b：腿起点是确认高点 120（+2s）——90 出现在 +5s，相距恰 3 秒（窗含端点）→ (1−90/120)×100=25
        check('E5b 腿内再跌（120→90 相距恰 3 秒：窗含上界端点）→ 更新为 25（只增不减）', () => {
            assert.strictEqual(d3(f2), 25);
        });
    }
    // E6 上涨腿 / 无下跌腿：null（缺证据 fail-closed——不算直线砸盘）
    {
        const fa = newFA();
        feedPrice(fa, [[T0, P(100)], [T0 + 1000, P(95)], [T0 + 2000, P(90)], [T0 + 3000, P(96)], [T0 + 4000, P(105)]]);
        const f = fa.buildFactorMap('0xtoken', T0 + 5000);
        check('E6 上涨腿中：fallLegSec=0、fallLegMaxDrop3sPct=null（无下跌腿）', () => {
            assert.strictEqual(f.fallLegSec, 0);
            assert.strictEqual(d3(f), null);
        });
        const fa2 = newFA();
        feedPrice(fa2, [[T0, P(100)], [T0 + 1000, P(105)], [T0 + 2000, P(110)]]);
        check('E6b 未定向整体上涨（无下跌证据）：null', () => assert.strictEqual(d3(fa2.buildFactorMap('0xtoken', T0 + 3000)), null));
    }
    // E7 未定向整体下跌（单调跌、无摆动点）：起点=序列最高点（首点）→ 窗内最低 70 → 30
    {
        const fa = newFA();
        feedPrice(fa, [[T0, P(100)], [T0 + 1000, P(80)], [T0 + 2000, P(70)]]);
        const f = fa.buildFactorMap('0xtoken', T0 + 3000);
        check('E7 dir=0 整体下跌：起点=首点（最高）→ 腿内跌幅 30、fallLegMaxDrop3sPct=30（早期下跌腿同款口径）', () => {
            assert.strictEqual(f.fallLegDepthPct, 30);
            assert.strictEqual(d3(f), 30);
        });
    }
    // E7b ★ 牛牛形状：腿起点是一个小高点，8 秒后一笔砸单才来——「自腿起点起算的固定 3 秒窗」看不到，「腿内任意 3 秒窗口」看得到
    {
        const fa = newFA();
        // 118（+3s，确认低点后 ext=118）→ 117（+4s）→ 117.5（+7.5s）→ 85（+10s：一笔砸掉 27.66%，距上一个点 2.5 秒）
        feedPrice(fa, [[T0, P(100)], [T0 + 1000, P(110)], [T0 + 2000, P(120)], [T0 + 3000, P(118)], [T0 + 4000, P(117)], [T0 + 7500, P(117.5)], [T0 + 10000, P(85)]]);
        const f = fa.buildFactorMap('0xtoken', T0 + 11000);
        check('E7b ★ 牛牛 0x115f…7777 形状：腿起点（+3s）后 7 秒才出现的那笔直线砸盘——fallLegMaxDrop3sPct=27.66（117.5→85，相距 2.5 秒）；腿龄 8、腿内跌幅 27.97', () => {
            assert.strictEqual(f.fallLegSec, 8);
            assert.strictEqual(f.fallLegDepthPct, 27.97);
            assert.strictEqual(d3(f), 27.66);
        });
    }
    // E7c 暴力对拍：随机价格序列上，滑动窗口最小值实现 ≡ 朴素 O(n²)「腿内任意 ≤3s 窗口最大跌幅」（腿起点取 detectSwings 同款）
    {
        const { detectSwings } = require(path.join(ROOT, 'src/market-analysis/buy-point-snapshot.js'));
        let seed = 269; const r = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
        let checked = 0; let mism = null; let legs = 0;
        for (let t = 0; t < 300 && !mism; t++) {
            const seq = []; let ts = T0; let price = P(100);
            const n = 3 + Math.floor(r() * 40);
            for (let i = 0; i < n; i++) {
                ts += 500 + Math.floor(r() * 3000);
                if (r() < 0.06) price = price * (1 - 0.25 - r() * 0.15); // 偶发直线砸盘
                else price = price * (1 + (r() - 0.5) * 0.08);
                seq.push([ts, price]);
            }
            const fa = newFA(); feedPrice(fa, seq);
            const f = fa.buildFactorMap('0xtoken', seq[seq.length - 1][0] + 1);
            const rel = seq.map(([tts, p]) => ({ dt: tts, priceBnb: p }));
            const sw = detectSwings(rel, 5);
            let startTs = null;
            if (sw.lastDir === -1) startTs = sw.points[sw.points.length - 1].dt;
            else if (sw.lastDir === 0 && !(rel[rel.length - 1].priceBnb > rel[0].priceBnb)) {
                let mx = rel[0]; for (const q of rel) if (q.priceBnb > mx.priceBnb) mx = q;
                startTs = mx.dt;
            }
            if (startTs === null) { if (d3(f) !== null && !(sw.lastDir === 0)) mism = { t, got: d3(f), sw: sw.lastDir }; continue; }
            legs++;
            const legPts = rel.filter((q) => q.dt >= startTs);
            let naive = 0;
            for (let i = 0; i < legPts.length; i++) for (let j = i + 1; j < legPts.length && legPts[j].dt - legPts[i].dt <= 3000; j++) {
                const d = (1 - legPts[j].priceBnb / legPts[i].priceBnb) * 100; if (d > naive) naive = d;
            }
            const got = d3(f);
            if (!(typeof got === 'number') || Math.abs(got - naive) > 0.011) mism = { t, got, naive: Number(naive.toFixed(2)), startTs: startTs - T0, n: seq.length };
            checked++;
        }
        check(`E7c 暴力对拍：${checked} 条随机序列（含直线砸盘；其中 ${legs} 条处于下跌腿）——滑动窗口最小值实现 ≡ 朴素 O(n²)（容差 0.011=四舍五入）${mism ? '：' + JSON.stringify(mism) : ''}`,
            () => assert.strictEqual(mism, null));
    }
    // E8 探针 + FactorBuilder 快照白名单 + 源码口径（禁 Date.now / 窗常量 3s）
    {
        const fa = newFA();
        const keys = fa.getFactorKeys();
        check('E8 探针含 fallLegMaxDrop3sPct（条件三防线自动认得）', () => assert.ok(keys.has('fallLegMaxDrop3sPct')));
        const snap = FactorBuilder.buildFactorValuesForTimeSeries({});
        check('E8b FactorBuilder 快照白名单透传：缺证据 → null（不是 undefined）', () => {
            assert.strictEqual(snap.fallLegMaxDrop3sPct, null);
            assert.ok('fallLegMaxDrop3sPct' in snap);
        });
        const src = fs.readFileSync(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'), 'utf8');
        const body = src.slice(src.indexOf('_trendCognitionFactors(state, now) {'), src.indexOf('_trendCognitionFactors(state, now) {') + 22000);
        check('E8c 源码口径：窗常量 FALL_DUMP_WINDOW_MS=3000；_trendCognitionFactors 段内无 Date.now（回测 as-of 由 now 传入）', () => {
            assert.ok(/const FALL_DUMP_WINDOW_MS = 3000;/.test(src));
            assert.ok(!/Date\.now\s*\(/.test(body));
            assert.strictEqual(fa.FALL_DUMP_WINDOW_MS, undefined); // 模块级常量，不挂实例
        });
    }
}

console.log('N. T277 买入后有效腿两键（fallLegSecAfterEntry/fallLegDepthPctAfterEntry，2026-12-01 用户裁定「买入点位不能在下跌腿里，下跌必须是新一轮下跌，或者持续下跌」）');
{
    // 夹具：爬 100→120（T0+1s~+16s）→ 浅回调不分段 → 回 120 → 跌 10% 到 108（T0+31s，
    // 切峰 @120、dir=-1：腿起点=T0+16s、腿龄 15s、深度 10%）
    const fa = newFA();
    feedPrice(fa, [[T0 + 1000, P(100)], [T0 + 6000, P(106)], [T0 + 11000, P(112)], [T0 + 16000, P(120)]]);
    fa.processTick(mkTick({ timestamp: T0 + 21000, price_bnb: P(114.4) }));
    fa.processTick(mkTick({ timestamp: T0 + 26000, price_bnb: P(120) }));
    fa.processTick(mkTick({ timestamp: T0 + 31000, price_bnb: P(108) }));
    let f = fa.buildFactorMap('0xtoken', T0 + 33000);
    check('N0 无持仓：全腿键 fallLegSec=7/depth=10（w1019 问·九天案形状——旧腿与持仓无关；腿起点=回撤前最近高点 120@T0+26s），AfterEntry 两键 null', () => {
        assert.strictEqual(f.fallLegSec, 7);
        assert.strictEqual(f.fallLegDepthPct, 10);
        assert.strictEqual(f.fallLegSecAfterEntry, null);
        assert.strictEqual(f.fallLegDepthPctAfterEntry, null);
    });
    // 持仓锚：T0+33s 买入（腿起点后 17s=旧腿）、fire 价 108（此时深度已 10%）
    fa.setBuyState('0xtoken', { buyPriceBnb: P(108), buyTime: T0 + 33000, buySignalAt: T0 + 33000, buyPriceUsd: null });
    f = fa.buildFactorMap('0xtoken', T0 + 35000);
    check('N1 旧腿停滞（买入后 2s 价格没动 108）：SecAfterEntry=2、DepthAfterEntry=0（「旧腿不算数」——问·九天案核心形状，平盘不止损）', () => {
        assert.strictEqual(f.fallLegSec, 9); // 全腿键不受持仓影响（观察口径保留）
        assert.strictEqual(f.fallLegSecAfterEntry, 2); // = min(19, hold 2)
        assert.strictEqual(f.fallLegDepthPctAfterEntry, 0); // 全腿 10 − 买入时刻已存在 10 = 0
    });
    fa.processTick(mkTick({ timestamp: T0 + 40000, price_bnb: P(100) }));
    f = fa.buildFactorMap('0xtoken', T0 + 40000);
    check('N2 旧腿延续·持续下跌（买入后 108→100）：SecAfterEntry=7、DepthAfterEntry=6.67（买入后新增 (108−100)/120×100）——「持续下跌」照常触发', () => {
        assert.strictEqual(f.fallLegSec, 14);
        assert.strictEqual(f.fallLegDepthPct, 16.67);
        assert.strictEqual(f.fallLegSecAfterEntry, 7);
        assert.strictEqual(f.fallLegDepthPctAfterEntry, 6.67);
    });
    // 反弹出新高：100→130（+30% 确认谷@100 切 dir=1 上涨腿）→ fallLegSec=0
    fa.processTick(mkTick({ timestamp: T0 + 45000, price_bnb: P(130) }));
    f = fa.buildFactorMap('0xtoken', T0 + 45000);
    check('N3 反弹确认（dir=1 上涨中）：fallLegSec=0 有证据零值 → SecAfterEntry=0、DepthAfterEntry=null（腿已重置）', () => {
        assert.strictEqual(f.fallLegSec, 0);
        assert.strictEqual(f.fallLegDepthPct, null);
        assert.strictEqual(f.fallLegSecAfterEntry, 0);
        assert.strictEqual(f.fallLegDepthPctAfterEntry, null);
    });
    // 再跌 130→120（−7.7% ≥5% 确认峰 @130）：新腿（腿起点 T0+45s 晚于买入 T0+33s）→ 全腿算
    fa.processTick(mkTick({ timestamp: T0 + 50000, price_bnb: P(120) }));
    f = fa.buildFactorMap('0xtoken', T0 + 50000);
    check('N4 新一轮下跌（腿起点在买入后）：SecAfterEntry=整条腿龄 5、DepthAfterEntry=全腿深度 7.69——「新一轮下跌」不受买入锚影响', () => {
        assert.strictEqual(f.fallLegSec, 5);
        assert.strictEqual(f.fallLegDepthPct, 7.69);
        assert.strictEqual(f.fallLegSecAfterEntry, 5);
        assert.strictEqual(f.fallLegDepthPctAfterEntry, 7.69);
    });
    // 锚缺失：fire 价 0（回测串行/缺可靠价形状）→ DepthAfterEntry null（不冒充），SecAfterEntry 照算
    const fa2 = newFA();
    feedPrice(fa2, [[T0 + 1000, P(100)], [T0 + 6000, P(106)], [T0 + 11000, P(112)], [T0 + 16000, P(120)]]);
    fa2.processTick(mkTick({ timestamp: T0 + 21000, price_bnb: P(114.4) }));
    fa2.processTick(mkTick({ timestamp: T0 + 26000, price_bnb: P(120) }));
    fa2.processTick(mkTick({ timestamp: T0 + 31000, price_bnb: P(108) }));
    fa2.setBuyState('0xtoken', { buyPriceBnb: 0, buyTime: T0 + 33000, buySignalAt: T0 + 33000, buyPriceUsd: null });
    const f2 = fa2.buildFactorMap('0xtoken', T0 + 40000);
    check('N5 持仓锚 fire 价缺失（0）：SecAfterEntry 照算（时间锚独立）、DepthAfterEntry=null 不冒充（与 profit 族同款降级；硬止损 −30 兜底）', () => {
        assert.strictEqual(f2.fallLegSecAfterEntry, 7);
        assert.strictEqual(f2.fallLegDepthPctAfterEntry, null);
    });
    // buySignalAt 缺失回落 buyTime（重启恢复锚）
    const fa3 = newFA();
    feedPrice(fa3, [[T0 + 1000, P(100)], [T0 + 6000, P(106)], [T0 + 11000, P(112)], [T0 + 16000, P(120)]]);
    fa3.processTick(mkTick({ timestamp: T0 + 21000, price_bnb: P(114.4) }));
    fa3.processTick(mkTick({ timestamp: T0 + 26000, price_bnb: P(120) }));
    fa3.processTick(mkTick({ timestamp: T0 + 31000, price_bnb: P(108) }));
    fa3.setBuyState('0xtoken', { buyPriceBnb: P(108), buyTime: T0 + 35000, buySignalAt: null, buyPriceUsd: null });
    const f3 = fa3.buildFactorMap('0xtoken', T0 + 40000);
    check('N6 buySignalAt 缺失回落 buyTime（重启恢复锚=恢复时刻近似，holdDuration 口径一致）：hold=5 → SecAfterEntry=5', () => {
        assert.strictEqual(f3.fallLegSecAfterEntry, 5);
    });
    // 腿形成晚于买入：买在第一个峰点 120@T0+16s，但摆动确认的腿起点=回撤前最近高点 120@T0+26s
    // （> 买入时刻）→ 新腿臂（fallLegSec 5 ≤ hold 15）= 全腿算、DepthAfterEntry=全腿深度（「新一轮下跌」）
    const fa4 = newFA();
    feedPrice(fa4, [[T0 + 1000, P(100)], [T0 + 6000, P(106)], [T0 + 11000, P(112)], [T0 + 16000, P(120)]]);
    fa4.processTick(mkTick({ timestamp: T0 + 21000, price_bnb: P(114.4) }));
    fa4.processTick(mkTick({ timestamp: T0 + 26000, price_bnb: P(120) }));
    fa4.processTick(mkTick({ timestamp: T0 + 31000, price_bnb: P(108) }));
    fa4.setBuyState('0xtoken', { buyPriceBnb: P(120), buyTime: T0 + 16000, buySignalAt: T0 + 16000, buyPriceUsd: null });
    const f4 = fa4.buildFactorMap('0xtoken', T0 + 31000);
    check('N7 腿形成晚于买入（买入后价格才走出这条腿）：SecAfterEntry=整条腿龄 5、DepthAfterEntry=全腿深度 10——腿起点在买入后=新腿臂', () => {
        assert.strictEqual(f4.fallLegSec, 5);
        assert.strictEqual(f4.fallLegSecAfterEntry, 5); // fallLegSec 5 ≤ hold 15 → 新腿臂
        assert.strictEqual(f4.fallLegDepthPctAfterEntry, 10);
    });
    // FactorBuilder 快照投影两键在位（时序快照不落库即丢——两处透传锁一处）
    check('N8 FactorBuilder 快照：两键透传；缺键 → null 不掩盖', () => {
        const snap = FactorBuilder.buildFactorValuesForTimeSeries({ fallLegSecAfterEntry: 5, fallLegDepthPctAfterEntry: 6.67 });
        assert.strictEqual(snap.fallLegSecAfterEntry, 5);
        assert.strictEqual(snap.fallLegDepthPctAfterEntry, 6.67);
        const snap2 = FactorBuilder.buildFactorValuesForTimeSeries({});
        assert.strictEqual(snap2.fallLegSecAfterEntry, null);
        assert.strictEqual(snap2.fallLegDepthPctAfterEntry, null);
    });
}

console.log('O. T289 riseLegTailJumpSharePct（买入前最后 3 秒完成的涨幅占当前上涨腿涨幅的百分比——「涨幅不平衡」：买点是腿的最后一跳；2026-12-02 用户「『腿的涨幅有一半以上发生在买入前最后 3 秒』这就是我的涨幅不平衡的问题」）');
{
    const tail = (f) => f.riseLegTailJumpSharePct;
    check('O0 无上涨腿 → null（单点 / 下跌腿 riseLegSec=0）', () => {
        const fa = newFA();
        feedPrice(fa, [[T0 + 1000, P(100)]]);
        assert.strictEqual(tail(fa.buildFactorMap('0xtoken', T0 + 2000)), null);
        feedPrice(fa, [[T0 + 6000, P(120)], [T0 + 11000, P(108)]]); // 跌 10% 确认峰 → 下跌腿
        const f = fa.buildFactorMap('0xtoken', T0 + 12000);
        assert.strictEqual(f.riseLegSec, 0);
        assert.strictEqual(tail(f), null);
    });
    check('O1 匀速爬升、最后 3 秒没涨（100→103→106→109→112，每 5 秒一步）→ 0（买点不在一跳上）', () => {
        const fa = newFA();
        feedPrice(fa, [[T0 + 1000, P(100)], [T0 + 6000, P(103)], [T0 + 11000, P(106)], [T0 + 16000, P(109)], [T0 + 21000, P(112)]]);
        const f = fa.buildFactorMap('0xtoken', T0 + 21000);
        assert.strictEqual(f.riseLegAmplPct, 12);
        assert.strictEqual(tail(f), 0);
    });
    check('O2 ★事故形状·前三秒还在成交、最后一跳拉开（100→102→104→105(+20s)→106(+21.5s)→112(+22s)）：窗内最低 105 → (112−105)÷(112−100)=58.33 ≥50', () => {
        const fa = newFA();
        feedPrice(fa, [[T0 + 1000, P(100)], [T0 + 6000, P(102)], [T0 + 11000, P(104)], [T0 + 20000, P(105)], [T0 + 21500, P(106)], [T0 + 22000, P(112)]]);
        const f = fa.buildFactorMap('0xtoken', T0 + 22000);
        assert.strictEqual(f.riseLegAmplPct, 12);
        assert.strictEqual(tail(f), 58.33);
    });
    check('O3 ★对照·静默后的第一跳（100→102→104(+11s)→〔静默 11 秒〕→112(+22s)）：窗内只有买点这一笔 → 0——现行大赢家（咆哮小猫 / 铁匠 / MAJOR / 中文房间 / 牢猫）都是这样买到的，不算「不平衡」', () => {
        const fa = newFA();
        feedPrice(fa, [[T0 + 1000, P(100)], [T0 + 6000, P(102)], [T0 + 11000, P(104)], [T0 + 22000, P(112)]]);
        const f = fa.buildFactorMap('0xtoken', T0 + 22000);
        assert.strictEqual(f.riseLegAmplPct, 12);
        assert.strictEqual(tail(f), 0);
    });
    check('O4 腿龄不足 3 秒（100(+1s)→108(+2s)）：窗覆盖整条腿 → 100（整条腿的涨幅全在最后 3 秒内）', () => {
        const fa = newFA();
        feedPrice(fa, [[T0 + 1000, P(100)], [T0 + 2000, P(108)]]);
        const f = fa.buildFactorMap('0xtoken', T0 + 2000);
        assert.strictEqual(f.riseLegSec, 1);
        assert.strictEqual(tail(f), 100);
    });
    check('O5 窗内先跌后拉（…→110(+20s)→108(+21s)→112(+22s)）：窗内最低 108 → (112−108)÷12=33.33', () => {
        const fa = newFA();
        feedPrice(fa, [[T0 + 1000, P(100)], [T0 + 6000, P(103)], [T0 + 11000, P(106)], [T0 + 16000, P(109)], [T0 + 20000, P(110)], [T0 + 21000, P(108)], [T0 + 22000, P(112)]]);
        assert.strictEqual(tail(fa.buildFactorMap('0xtoken', T0 + 22000)), 33.33);
    });
    check('O6 锚在链上末价点而不是 now：之后没有新 tick、asOf 推进 40 秒 → 读数不变（评估延迟 / 断流走钟不改读数）', () => {
        const fa = newFA();
        feedPrice(fa, [[T0 + 1000, P(100)], [T0 + 6000, P(102)], [T0 + 11000, P(104)], [T0 + 20000, P(105)], [T0 + 21500, P(106)], [T0 + 22000, P(112)]]);
        assert.strictEqual(tail(fa.buildFactorMap('0xtoken', T0 + 62000)), 58.33);
    });
    check('O7 随机游走不变式（300 条序列逐 tick 读取）：有上涨腿且腿有涨幅 → 必有值且 ∈[0,100]，并与朴素实现（链上取窗内最低价）逐位相同；下跌腿 / 无腿 / 腿无涨幅 → null', () => {
        let seed = 20261202; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
        let vals = 0;
        for (let k = 0; k < 300; k++) {
            const fa = newFA(); let p = P(100); let t = T0 + 1000;
            for (let i = 0; i < 40; i++) {
                p = p * (1 + (rnd() - 0.48) * 0.08); t += 500 + Math.floor(rnd() * 3000);
                fa.processTick(mkTick({ timestamp: t, price_bnb: p }));
                const f = fa.buildFactorMap('0xtoken', t);
                const v = f.riseLegTailJumpSharePct;
                const ctx = `k${k} i${i} leg=${f.riseLegSec} ampl=${f.riseLegAmplPct} v=${v}`;
                if (!(f.riseLegSec > 0) || !(f.riseLegAmplPct > 0)) { assert.strictEqual(v, null, ctx); continue; }
                assert.ok(typeof v === 'number' && v >= 0 && v <= 100, ctx);
                // 朴素实现：腿起点价由腿幅反推（腿幅已四舍五入到 0.01 → 起点价带误差，比较留 0.06 的容差）；窗=[末价点−3s, 末价点]
                const chain = fa._states.get('0xtoken')._relPriceTrend; const last = chain[chain.length - 1];
                const legStartPrice = last.price / (1 + f.riseLegAmplPct / 100);
                let m = Infinity; for (const c of chain) { if (c.ts < last.ts - 3000) continue; if (c.ts > last.ts) break; if (c.price > 0 && c.price < m) m = c.price; }
                if (m !== Infinity && last.price > legStartPrice) {
                    const naive = Math.max(0, Math.min(100, (last.price - m) / (last.price - legStartPrice) * 100)); // 同样夹 [0,100]：边界处起点价的舍入误差会被夹平
                    // 容差随腿幅缩放：腿幅四舍五入到 0.01 → 反推起点价的误差最多 0.005÷腿幅×100 个百分点（腿幅 3.34% 时 ≈0.15）
                    const tol = Math.max(0.06, 0.6 / f.riseLegAmplPct);
                    assert.ok(Math.abs(v - naive) <= tol, `${ctx} naive=${naive.toFixed(3)} tol=${tol.toFixed(3)}`);
                }
                vals++;
            }
        }
        assert.ok(vals > 1500, `有值读数 ${vals}`);
    });
    check('O8 FactorBuilder 快照透传 / 探针收键 / 源码口径（窗口常量 3000；锚=末价点 lastP.ts；禁 Date.now）', () => {
        const snap = FactorBuilder.buildFactorValuesForTimeSeries({ riseLegTailJumpSharePct: 58.33 });
        assert.strictEqual(snap.riseLegTailJumpSharePct, 58.33);
        assert.strictEqual(FactorBuilder.buildFactorValuesForTimeSeries({}).riseLegTailJumpSharePct, null);
        assert.ok(newFA().getFactorKeys().has('riseLegTailJumpSharePct'));
        const src = fs.readFileSync(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
        assert.ok(src.includes('const RISE_LEG_TAIL_WINDOW_MS = 3000;'), '窗口常量');
        assert.ok(src.includes('const winStart = lastP.ts - RISE_LEG_TAIL_WINDOW_MS;'), '窗口锚=末价点');
        const i = src.indexOf('_trendCognitionFactors(state, now) {'); const seg = src.slice(i, src.indexOf('\n    /**', i + 40) > 0 ? src.indexOf('\n    /**', i + 40) : i + 40000);
        assert.ok(!/Date\.now\(\)/.test(seg.slice(0, 30000)), '认知因子段禁 Date.now');
    });
}

console.log('P. T290 riseConcentrationEndPct（涨幅聚焦度·终点切：桶自链上末价点往回切——riseConcentrationPct〔起点切〕的镜像；2026-12-02 用户「用两种算法，一种从腿起点算，一种从腿终点算，两个结合着用，算法应该更加 solid 一些」）');
{
    const endc = (f) => f.riseConcentrationEndPct;
    const { detectSwings } = require(path.join(ROOT, 'src', 'market-analysis', 'buy-point-snapshot.js'));
    const W = 10000;
    // 引擎同款腿起点复刻（_trendCognitionFactors：lastDir==1 → 最近确认低点；dir==0 整体上涨 → 序列最低点；下跌腿 / 单点=null）
    const legStartOf = (chain) => {
        if (chain.length < 2) return null;
        const sw = detectSwings(chain.map((c) => ({ dt: c.ts, priceBnb: c.price })), 5);
        const last = chain[chain.length - 1];
        if (sw.lastDir === 1) { const lp = sw.points[sw.points.length - 1]; return { ts: lp.dt, price: lp.price }; }
        if (sw.lastDir === 0) {
            if (!(last.price > chain[0].price)) return null;
            let m = chain[0]; for (const c of chain) if (c.price < m.price) m = c;
            return { ts: m.ts, price: m.price };
        }
        return null;
    };
    // 朴素镜像（B 段起点切算法逐字翻成的「从末价点往回切」：每桶扫一遍链）
    const naiveEnd = (chain, ls, lastTs, ampl) => {
        let mx = null;
        for (let k = 0; ; k++) {
            const hi = lastTs - k * W;
            if (hi <= ls.ts) break;
            const lo = Math.max(hi - W, ls.ts); // 越过腿起点的那一桶半窗截断
            let base = ls.price, end = null;
            for (const p of chain) { if (p.ts <= lo) base = p.price; if (p.ts <= hi) end = p.price; }
            if (end === null) break;
            if (base > 0) {
                const rise = parseFloat(((end / base - 1) * 100).toFixed(2));
                if (mx === null || rise > mx) mx = rise;
            }
            if (hi - W <= ls.ts) break;
        }
        return mx !== null && ampl > 0 ? parseFloat((mx / ampl * 100).toFixed(2)) : null;
    };
    // 滑动窗上界（测试内参照，不在 FA 里）：任意 ≤10s 窗内「自窗内最低现价到窗末 tick 价」的涨幅 ÷ 腿幅——
    // 两种固定切法的每个桶都是它的一个候选窗（桶终点 tick 的窗 ⊇ 该桶），所以两键读数恒 ≤ 它
    const slideUpper = (chain, ls, lastTs, ampl) => {
        const at = (t) => { let lo = 0, hi = chain.length - 1, ans = -1; while (lo <= hi) { const mid = (lo + hi) >> 1; if (chain[mid].ts <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1; } return ans >= 0 ? chain[ans].price : null; };
        let mx = null;
        for (const p of chain) {
            if (p.ts < ls.ts || p.ts > lastTs) continue;
            const ws = Math.max(p.ts - W, ls.ts);
            let m = at(ws);
            for (const c of chain) { if (c.ts <= ws || c.ts > p.ts) continue; if (c.price < m) m = c.price; }
            if (!(m > 0)) continue;
            const cover = (p.price / m - 1) * 100;
            if (mx === null || cover > mx) mx = cover;
        }
        return mx !== null && ampl > 0 ? (mx / ampl) * 100 : null;
    };
    // ★案源 김마니 0xaea8666d…7777（w1102 实验 a47a80a9，P19 首买，−27.95%）全部 34 笔可靠价，链上真序转写：
    //   [首笔后秒数, 方向, price_bnb, bnb_amount]
    const KMM = [
        [0, "Buy", 5.5352588624477425e-9, 0.6995],
        [20, "Buy", 5.878517247381452e-9, 0.1645],
        [20, "Buy", 6.232058306768213e-9, 0.1645],
        [20, "Buy", 6.595878350867266e-9, 0.1644],
        [27, "Sell", 4.8771149503771206e-9, 0.7992],
        [31, "Buy", 4.972815075722091e-9, 0.0494],
        [36, "Sell", 4.704795401822315e-9, 0.1353],
        [36, "Sell", 4.471580903512122e-9, 0.1209],
        [36, "Sell", 4.266992133157416e-9, 0.1087],
        [36, "Buy", 4.314673144636261e-9, 0.0263],
        [36, "Sell", 4.266992133157416e-9, 0.0256],
        [61, "Sell", 4.190844683600737e-9, 0.0411], // ← 当前上涨腿起点（低点）
        [94, "Buy", 4.644056435382115e-9, 0.2469],
        [95, "Buy", 5.0233099186217365e-9, 0.1975],
        [95, "Buy", 5.42197702799647e-9, 0.1997],
        [95, "Buy", 5.626998562776768e-9, 0.0998],
        [96, "Sell", 5.42197702799647e-9, 0.0969],
        [100, "Buy", 5.624929788997052e-9, 0.0988],
        [100, "Buy", 5.831598126322215e-9, 0.0988],
        [102, "Buy", 5.873374492529462e-9, 0.0198],
        [103, "Buy", 6.298779976125694e-9, 0.1974], // ← 买点（引擎信号 14:51:49.200）
        [104, "Sell", 5.769904388739644e-9, 0.2391],
        [108, "Buy", 5.832291951034905e-9, 0.0296],
        [108, "Sell", 5.388445640615461e-9, 0.2081],
        [123, "Buy", 5.476964470163027e-9, 0.0435],
        [156, "Sell", 5.130839654367462e-9, 0.1669],
        [166, "Sell", 4.606529592033899e-9, 0.2640],
        [167, "Sell", 4.538181823838466e-9, 0.0355],
        [216, "Sell", 4.495319706396009e-9, 0.0224],
        [235, "Sell", 4.3549891799003265e-9, 0.0741],
        [235, "Sell", 4.216274712658196e-9, 0.0744],
        [235, "Buy", 4.2364872212407e-9, 0.0113],
        [235, "Sell", 4.216274712658196e-9, 0.0109],
        [252, "Sell", 4.190844683600737e-9, 0.0138],
    ];
    // 喂到第 stopSec 秒（含）为止，在 asOf 读
    const kmmAt = (stopSec, asOffMs) => {
        const fa = newFA();
        for (const [sec, type, price, bnb] of KMM) {
            if (sec > stopSec) break;
            fa.processTick(mkTick({ timestamp: T0 + 1000 + sec * 1000, price_bnb: price, bnb_amount: bnb, trade_type: type.toLowerCase(), block_number: 200 + sec * 10 }));
        }
        return fa.buildFactorMap('0xtoken', T0 + 1000 + stopSec * 1000 + asOffMs);
    };
    check('P0 null 条件与起点切逐项相同（单点 / 下跌腿 / 腿幅 4.99 / 腿龄 0 两点同刻）', () => {
        const fa = newFA();
        feedPrice(fa, [[T0 + 1000, P(100)]]);
        assert.strictEqual(endc(fa.buildFactorMap('0xtoken', T0 + 2000)), null);
        feedPrice(fa, [[T0 + 6000, P(120)], [T0 + 11000, P(108)]]); // 跌 10% 确认峰 → 下跌腿
        let f = fa.buildFactorMap('0xtoken', T0 + 12000);
        assert.strictEqual(f.riseLegSec, 0);
        assert.strictEqual(f.riseConcentrationPct, null);
        assert.strictEqual(endc(f), null);
        const fa3 = newFA();
        feedPrice(fa3, [[T0 + 1000, P(100)], [T0 + 2000, P(104.99)]]);
        f = fa3.buildFactorMap('0xtoken', T0 + 2000);
        assert.strictEqual(f.riseConcentrationPct, null);
        assert.strictEqual(endc(f), null);
        const fa5 = newFA(); // 腿起点=末价点（同刻两笔）：起点切 k=0 即 break=null → 终点切同 null
        feedPrice(fa5, [[T0 + 1000, P(100)], [T0 + 1000, P(110)]]);
        f = fa5.buildFactorMap('0xtoken', T0 + 1000);
        assert.strictEqual(f.riseLegAmplPct, 10);
        assert.strictEqual(f.riseConcentrationPct, null);
        assert.strictEqual(endc(f), null);
    });
    check('P1 ★事故形状（真实样本喂到买点）：起点切 77.83 <85 → T252 尾门放行；终点切 100——同一条腿、同一时刻', () => {
        const f = kmmAt(103, 200);
        assert.strictEqual(f.riseLegSec, 42.2);
        assert.strictEqual(f.riseLegAmplPct, 50.3);
        assert.strictEqual(f.surgeStartSec, 9.2);
        assert.strictEqual(f.riseConcentrationPct, 77.83); // = 引擎信号快照值
        assert.strictEqual(endc(f), 100);
        // 买点前一秒（+102s，最后一跳之前）：起点切 97.51 ≥85 本会被拦——最后一跳落进新桶拉大腿幅、摊低占比才放行
        const g = kmmAt(102, 200);
        assert.strictEqual(g.riseLegAmplPct, 40.15);
        assert.strictEqual(g.riseConcentrationPct, 97.51);
        assert.strictEqual(endc(g), 100);
    });
    check('P2 ★事故现场反证（桶相位）：同一波流只改「腿起点后的断流时长」0~59s——起点切随相位在 <85 与 ≥85 之间摆（只看它会漏），终点切恒 100', () => {
        // 波内 9 笔相对首笔的偏移（案源 +33/+34×3/+35/+39×2/+41/+42 秒；同秒笔错开 0.2s 不跨桶）与相对腿起点价
        const WAVE = [[0, 110.83, 'buy'], [0.8, 119.84, 'buy'], [1.0, 129.34, 'buy'], [1.2, 134.26, 'buy'], [2, 129.34, 'sell'],
            [6, 134.16, 'buy'], [6.2, 139.10, 'buy'], [8, 140.10, 'buy'], [9, 150.30, 'buy']];
        let mn = Infinity, mx = -Infinity, endMismatch = 0, below = 0, above = 0;
        const readAt = (d) => {
            const LEG0 = T0 + 60000; // 腿起点（低点 100）时刻
            const fa = newFA(); // 前置峰 → 低点 100@LEG0（=腿起点）→ 断流 d 秒 → 一波流
            feedPrice(fa, [[T0 + 11000, P(140)], [T0 + 12000, P(170)], [T0 + 13000, P(150)], [LEG0, P(100)]]); // 150 不创新高 / 新低 → 确认峰 170；100=低点
            for (const [off, m, type] of WAVE) fa.processTick(mkTick({ timestamp: LEG0 + Math.round((d + off) * 1000), price_bnb: P(m), bnb_amount: 0.1, trade_type: type }));
            return fa.buildFactorMap('0xtoken', LEG0 + (d + 9) * 1000 + 200);
        };
        for (let d = 1; d < 60; d++) {
            const f = readAt(d);
            assert.strictEqual(f.riseLegAmplPct, 50.3, `d=${d} ampl=${f.riseLegAmplPct}`);
            if (endc(f) !== 100) endMismatch++;
            mn = Math.min(mn, f.riseConcentrationPct); mx = Math.max(mx, f.riseConcentrationPct);
            if (f.riseConcentrationPct < 85) below++; else above++;
        }
        // d=0：波首笔与低点同刻——「≤腿起点时刻最近价」取到同刻的后一笔（110.83），两键同为单桶 → 相等（镜像对称，同刻多笔口径与 B 段起点切一致）
        const f0 = readAt(0);
        assert.strictEqual(f0.riseLegAmplPct, 50.3);
        assert.strictEqual(f0.riseConcentrationPct, f0.riseConcentrationEndPct);
        assert.strictEqual(endMismatch, 0, '终点切应恒 100');
        // 实测（本形状）：起点切 d≡1 (mod 10) 时 100，其余 9 个相位 58.33~79.72——59 个相位里只有 6 个 ≥85
        assert.strictEqual(mn, 58.33);
        assert.strictEqual(mx, 100);
        assert.strictEqual(above, 6, `≥85 的相位 ${above} 个`);
        assert.strictEqual(below, 53, `<85 的相位 ${below} 个`);
        // 案源相位 d=33：起点切 77.73 <85（真实样本 77.83，差异来自同秒笔错开 0.2s 与价格舍入）
        assert.ok(readAt(33).riseConcentrationPct < 85 && endc(readAt(33)) === 100);
    });
    check('P3 镜像对称：腿长恰为 10s 整数倍 → 两键读数相等（节点集合相同）；不为整数倍 → 各是一个相位采样', () => {
        const fa = newFA(); // 腿长 20s
        feedPrice(fa, [[T0 + 1000, P(100)], [T0 + 8000, P(105)], [T0 + 14000, P(110)], [T0 + 21000, P(120)]]);
        let f = fa.buildFactorMap('0xtoken', T0 + 21000);
        assert.strictEqual(f.riseConcentrationPct, 71.45);
        assert.strictEqual(endc(f), 71.45);
        const fa2 = newFA(); // 腿长 15s：同一价格路径整体平移到 0/7/13/15s——起点切仍 71.43，终点切 100
        feedPrice(fa2, [[T0 + 1000, P(100)], [T0 + 8000, P(105)], [T0 + 14000, P(110)], [T0 + 16000, P(120)]]);
        f = fa2.buildFactorMap('0xtoken', T0 + 16000);
        assert.strictEqual(f.riseConcentrationPct, 71.45);
        assert.strictEqual(endc(f), 100);
    });
    check('P3b 镜像对称·随机整数秒序列（300 条逐 tick）：腿长恰为 10s 整数倍的每一刻两键相等', () => {
        let seed = 20261203; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
        let sym = 0;
        for (let k = 0; k < 300; k++) {
            const fa = newFA(); let p = P(100); let t = T0 + 1000;
            for (let i = 0; i < 40; i++) {
                p = p * (1 + (rnd() - 0.48) * 0.08); t += 1000 * (1 + Math.floor(rnd() * 3));
                fa.processTick(mkTick({ timestamp: t, price_bnb: p }));
                const f = fa.buildFactorMap('0xtoken', t);
                if (f.riseConcentrationPct === null) continue;
                const chain = fa._states.get('0xtoken')._relPriceTrend; const last = chain[chain.length - 1]; const ls = legStartOf(chain);
                if ((last.ts - ls.ts) % W !== 0) continue;
                assert.strictEqual(endc(f), f.riseConcentrationPct, `k${k} i${i} leg=${f.riseLegSec} conc=${f.riseConcentrationPct} end=${endc(f)}`);
                sym++;
            }
        }
        assert.ok(sym >= 20, `腿长恰为 10s 整数倍的样本 ${sym}`);
    });
    check('P4 两键互补的另一面：一波流在腿头（0→10s 每 1s 涨 2%）、之后横盘、25s 才买——起点切 97.56、终点切 48.78', () => {
        const fa = newFA();
        const seq = [[T0 + 1000, P(100)]];
        for (let i = 1; i <= 10; i++) seq.push([T0 + 1000 + i * 1000, P(100 + 2 * i)]);
        seq.push([T0 + 26000, P(120.5)]); // 买点 tick（横盘 15 秒后的第一笔）
        feedPrice(fa, seq);
        const f = fa.buildFactorMap('0xtoken', T0 + 26000);
        assert.strictEqual(f.riseLegAmplPct, 20.5);
        assert.strictEqual(f.riseConcentrationPct, 97.56); // 桶 (0,10]=100→120 +20 / (10,20]=0 / (20,30]=+0.42 → 20÷20.5
        assert.strictEqual(endc(f), 48.78); // 桶 [15,25)=120→120.5 +0.42 / [5,15)=110→120 +9.09 / [0,5)=100→110 +10 → 10÷20.5
    });
    check('P5 随机游走不变式（300 条序列逐 tick）：与朴素镜像逐位相同 / null ⟺ 起点切 null / 两键 ≤ 滑动窗上界', () => {
        let seed = 20261202; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
        let vals = 0, sym = 0;
        for (let k = 0; k < 300; k++) {
            const fa = newFA(); let p = P(100); let t = T0 + 1000;
            for (let i = 0; i < 40; i++) {
                p = p * (1 + (rnd() - 0.48) * 0.08); t += 500 + Math.floor(rnd() * 3000);
                fa.processTick(mkTick({ timestamp: t, price_bnb: p }));
                const f = fa.buildFactorMap('0xtoken', t);
                const v = endc(f);
                const ctx = `k${k} i${i} leg=${f.riseLegSec} ampl=${f.riseLegAmplPct} conc=${f.riseConcentrationPct} end=${v}`;
                const chain = fa._states.get('0xtoken')._relPriceTrend; const last = chain[chain.length - 1]; const ls = legStartOf(chain);
                if (f.riseConcentrationPct === null) {
                    assert.strictEqual(v, null, ctx);
                    continue;
                }
                assert.ok(typeof v === 'number' && v >= 0, ctx);
                assert.strictEqual(v, naiveEnd(chain, ls, last.ts, f.riseLegAmplPct), ctx);
                if ((last.ts - ls.ts) % W === 0) { assert.strictEqual(v, f.riseConcentrationPct, ctx + ' 腿长=10s 整数倍'); sym++; } // 整数秒序列的专测见 P3b
                const s = slideUpper(chain, ls, last.ts, f.riseLegAmplPct);
                // 两键=舍入后的桶涨幅 ÷ 舍入后的腿幅（腿幅 ≥5 → 舍入误差 ≤0.005÷腿幅×100 个百分点），滑动窗未舍入
                const tol = 0.8 / f.riseLegAmplPct + 0.02;
                assert.ok(v <= s + tol && f.riseConcentrationPct <= s + tol, `${ctx} slide=${s && s.toFixed(3)} tol=${tol.toFixed(3)}`);
                vals++;
            }
        }
        assert.ok(vals > 3000, `有值读数 ${vals}`);
        assert.ok(sym >= 0, `腿长恰为 10s 整数倍的样本 ${sym}`);
    });
    check('P6 锚在链上末价点而不是 now：事故样本喂到买点后 asOf 再推进 40 秒（无新 tick）→ 两键读数不变', () => {
        const f = kmmAt(103, 40200);
        assert.strictEqual(f.riseConcentrationPct, 77.83);
        assert.strictEqual(endc(f), 100);
    });
    check('P7 探针收键 / FactorBuilder 快照透传 / 源码口径（锚=末价点 lastP.ts；桶宽=TREND_CONC_BUCKET_SEC；禁 Date.now）', () => {
        const snap = FactorBuilder.buildFactorValuesForTimeSeries({ riseConcentrationEndPct: 100 });
        assert.strictEqual(snap.riseConcentrationEndPct, 100);
        assert.strictEqual(FactorBuilder.buildFactorValuesForTimeSeries({}).riseConcentrationEndPct, null);
        assert.ok(newFA().getFactorKeys().has('riseConcentrationEndPct'));
        const src = fs.readFileSync(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
        assert.ok(src.includes('riseConcentrationEndPct: trendCog.riseConcentrationEndPct,'), '_buildFactorMap 发射');
        const i = src.indexOf("③'riseConcentrationEndPct");
        assert.ok(i > 0, '③\' 段在位');
        const seg = src.slice(i, src.indexOf('⑦riseLegTailJumpSharePct', i));
        assert.ok(seg.includes('for (let t = lastTs; t > legStart.ts; t -= W) nodes.push(t);'), '节点自末价点往回到腿起点');
        assert.ok(seg.includes('const W = TREND_CONC_BUCKET_SEC * 1000;'), '桶宽常量');
        assert.ok(!/Date\.now\(\)/.test(seg), '禁 Date.now');
    });
}

console.log(`\n============================================================`);
console.log(`上涨趋势认知因子族单测：${passed} 通过，${failed} 失败`);
process.exit(failed ? 1 : 0);
