#!/usr/bin/env node
/**
 * T276 全史急跌窗因子 max10sDropPct 单测（再点火回补腿「作弊式砸盘不买」判据；2026-12-01 用户意见
 * 「这种在第二次购入前，出现了作弊式砸盘，不要买」+ 看完 진돗개 页面后「没问题，就这么干吧」）——零 DB 零网络。
 *
 * 口径：任意 ≤10 秒（MAX_DROP_WINDOW_MS，含端点）的时间窗内，自窗内最高可靠价到窗内末价的最大跌幅 %
 *      （全史锁存不回退；0=无下跌 有证据零值）。原料=_relPriceTrend 可靠价链（chainLate/outlier/尘不进）。
 *
 * 覆盖：
 *   A. 口径真值表：首笔 0 / 一笔砸出（币安分红形状）/ 跨块分散急跌（진돗개 形状）/ 慢跌不算 /
 *      窗边界（恰 10s 算、10.001s 不算）/ 窗内最高价不是窗内首价 / 回升后再跌按再跌前的最高价算 / 先涨后跌回起点
 *   B. 锁存与原料：长序列裁剪后不回退 / 尘 tick 的假跌不计 / 后面更小的跌不改写、更大的跌才改写
 *   C. 随机序列暴力对拍（O(n²) 枚举全部窗口 vs 写点增量值，600 序列 × 逐 tick）
 *   D. 探针 + 信号快照透传 + 源码口径（窗常量 / 写点在裁剪之前 / 纯函数禁 Date.now）
 *   E. 事故现场反证：진돗개 形状下单块最大跌幅 maxBlockDropPct < 30（单块口径放行），max10sDropPct ≥ 37（10 秒口径拦住）
 *
 * 用法：node scripts/_test_max10s_drop_factor.cjs
 */
'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const FA_PATH = path.join(ROOT, 'src/services/FourMemeFactorAggregator.js');
const FourMemeFactorAggregator = require(FA_PATH);
const FactorBuilder = require(path.join(ROOT, 'src/trading-engine/core/FactorBuilder.js'));

let passed = 0, failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}

const T0 = 1790802000000;
const S = 1000;
let _li = 0;
function mkTick(o) {
    return Object.assign({
        token_address: '0xtoken', trade_type: 'buy', trader_address: '0xa', sender_address: null,
        price_bnb: 0.000001, price_usd: 0.0006, bnb_amount: 0.1, token_amount: 100000,
        block_number: 100, timestamp: T0 + 1000, tx_hash: '0xtx', log_index: _li++,
    }, o);
}
function newFA() {
    const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
    fa.registerToken('0xtoken', { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
    return fa;
}
// 序列元素 [距 T0 的秒数, 相对价(首价=100), 块号?]；bnb_amount 0.1 ≥ minPriceUpdateBnb 0.002 → 可靠价入链
const BASE = 0.000001;
const feed = (fa, seq) => { for (const [sec, mult, blk] of seq) fa.processTick(mkTick({ timestamp: T0 + sec * S, price_bnb: BASE * mult, block_number: blk == null ? 100 : blk })); };
const val = (fa, sec) => fa.buildFactorMap('0xtoken', T0 + sec * S).max10sDropPct;
const near = (a, b, eps = 0.011) => Math.abs(a - b) <= eps;

console.log('A. 口径真值表');
{
    const fa = newFA();
    check('A1 未喂价：0（有证据零值，不冒充 null）', () => assert.strictEqual(val(fa, 0), 0));
    feed(fa, [[1, 100]]);
    check('A1b 首笔（窗内无更早价）：0', () => assert.strictEqual(val(fa, 1), 0));

    // 币安分红形状：1.64B 单笔把价格砸下来
    const fa2 = newFA();
    feed(fa2, [[1, 100], [4, 64]]);
    check('A2 一笔砸出 100→64：36.00', () => assert.strictEqual(val(fa2, 4), 36));

    // 진돗개 形状：几笔 0.3~0.38B 分散在 9 秒里，逐笔即时跌幅 0 / 2 / 15 / 37.2
    const fa3 = newFA();
    feed(fa3, [[1, 100]]);
    feed(fa3, [[4, 98]]);
    const s2 = val(fa3, 4);
    feed(fa3, [[7, 85]]);
    const s3 = val(fa3, 7);
    feed(fa3, [[10, 62.8]]);
    check('A3 跨块分散急跌 100→98→85→62.8（9 秒内）：逐步 0 / 2 / 15 / 37.2（窗内最高=起点 100）', () => {
        assert.strictEqual(s2, 2);
        assert.strictEqual(s3, 15);
        assert.ok(near(val(fa3, 10), 37.2), `实际 ${val(fa3, 10)}`);
    });

    // 慢跌：19% 摊在 24 秒里，任何 10 秒窗内都没有跌幅
    const fa4 = newFA();
    feed(fa4, [[1, 100], [13, 90], [25, 81]]);
    check('A4 慢跌 100→90（12s 后）→81（再 12s）：0（窗内无更早价，19% 跨 24 秒不算）', () => assert.strictEqual(val(fa4, 25), 0));
    const fa4b = newFA();
    feed(fa4b, [[1, 100], [9, 95], [17, 85.5]]);
    check('A4b 两步各 10%（隔 8 秒）：10.00（自窗内最高 95 起算；100 已出窗不计 → 不是 14.5）', () => assert.ok(near(val(fa4b, 17), 10), `实际 ${val(fa4b, 17)}`));

    // 窗边界
    const fa5 = newFA();
    feed(fa5, [[1, 100], [11, 70]]);
    check('A5 窗含端点：两笔 ts 差恰 10.000s → 30.00', () => assert.ok(near(val(fa5, 11), 30), `实际 ${val(fa5, 11)}`));
    const fa5b = newFA();
    feed(fa5b, [[1, 100], [11.001, 70]]);
    check('A5b 出窗：ts 差 10.001s → 0', () => assert.strictEqual(val(fa5b, 11.001), 0));

    const fa6 = newFA();
    feed(fa6, [[1, 100], [3, 130], [6, 91]]);
    check('A6 窗内最高价不是窗内首价 100→130→91：30.00（自 130 起算，不是 9）', () => assert.ok(near(val(fa6, 6), 30), `实际 ${val(fa6, 6)}`));

    const fa7 = newFA();
    feed(fa7, [[1, 100], [2, 80], [9, 95], [18, 66.5]]);
    check('A7 回升后再跌 100→80→95→66.5：前段 20 锁存；末笔窗内只有 95 → 30.00（100 已出窗）', () => assert.ok(near(val(fa7, 18), 30), `实际 ${val(fa7, 18)}`));

    const fa8 = newFA();
    feed(fa8, [[1, 100], [2, 150], [5, 100]]);
    check('A8 先涨后跌回起点 100→150→100：33.33（回到起点也是 33% 的急跌）', () => assert.ok(near(val(fa8, 5), 33.33), `实际 ${val(fa8, 5)}`));
}

console.log('B. 锁存与原料');
{
    // 长序列：砸出后喂 700 笔 1 秒一步的爬升（跨 700s > 价格链保留窗 600s → 砸盘那两笔被裁出价格链），锁存值不回退
    const fa = newFA();
    feed(fa, [[1, 100], [3, 64]]);
    const seq = []; for (let i = 0; i < 700; i++) seq.push([4 + i, 64 * Math.pow(1.004, i)]);
    feed(fa, seq);
    check('B1 砸出后 700 笔爬升（砸盘两笔已被裁出价格链）：仍 36.00（全史锁存，不随裁剪丢失）', () => {
        const st = fa._states.get('0xtoken');
        assert.ok(st._relPriceTrend.length < 700, `价格链应被裁剪，实际长度 ${st._relPriceTrend.length}`);
        assert.ok(st._relPriceTrend[0].ts > T0 + 3 * S, '砸盘那两笔（ts ≤ +3s）应已不在价格链里');
        assert.strictEqual(val(fa, 703), 36);
    });
    // 尘 tick：< minPriceUpdateBnb 的 tick 只落表不进因子——价格再离谱也不进可靠价链
    const n0 = fa._states.get('0xtoken')._relPriceTrend.length;
    fa.processTick(mkTick({ timestamp: T0 + 704 * S, price_bnb: BASE * 0.5, bnb_amount: 0.0001, token_amount: 100 }));
    check('B2 尘 tick（0.0001B）的「假跌 99.5%」不计：价格链长度不变、键值不变', () => {
        assert.strictEqual(fa._states.get('0xtoken')._relPriceTrend.length, n0);
        assert.strictEqual(val(fa, 704), 36);
    });
    // 后面更小的跌不改写；更大的跌才改写（新起一段：首段砸 36% → 17 秒后跌 20% 不改写 → 再跌 20% 仍不改写 → 跌 45% 才改写）
    const fa3 = newFA();
    feed(fa3, [[1, 100], [3, 64]]);
    feed(fa3, [[20, 51.2]]);
    const s1 = val(fa3, 20);
    feed(fa3, [[22, 40.96]]);
    const s2 = val(fa3, 22);
    feed(fa3, [[25, 28.16]]);
    check('B3 之后 20% 的跌不改写（仍 36）；再出现 45% 的跌才改写 → 45.00', () => {
        assert.strictEqual(s1, 36);
        assert.strictEqual(s2, 36);
        assert.ok(near(val(fa3, 25), 45), `实际 ${val(fa3, 25)}`);
    });
    // 同价横盘：0 不被改写、不产生 null
    const fa2 = newFA();
    feed(fa2, [[1, 100], [2, 100], [3, 100]]);
    check('B4 同价横盘：0（不是 null——裸比较 <= 线恒真，不误拦）', () => assert.strictEqual(val(fa2, 3), 0));
}

console.log('C. 随机序列暴力对拍（逐 tick：枚举全部 ≤10s 窗口 O(n²) vs 写点增量值）');
{
    let seed = 20261201;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const W = 10000;
    let worst = 0; let n = 0; let maxSeen = 0;
    for (let run = 0; run < 600; run++) {
        const fa = newFA('0xtoken');
        let t = T0 + S; let p = 100; const pts = [];
        const len = 2 + Math.floor(rnd() * 40);
        for (let i = 0; i < len; i++) {
            t += Math.floor(300 + rnd() * 4200); // 0.3s ~ 4.5s
            const r = rnd();
            // 三成概率出急跌（-5% ~ -45%），其余 ±12% 随机游走
            const step = r < 0.3 ? (1 - (0.05 + rnd() * 0.4)) : (1 + (rnd() - 0.5) * 0.24);
            p *= step;
            fa.processTick(mkTick({ timestamp: t, price_bnb: BASE * p, block_number: 100 + i }));
            const st = fa._states.get('0xtoken');
            const arr = st._relPriceTrend;
            // 暴力：以每个点为窗末，窗内（ts 差 ≤ W）最高价 → 末价
            let brute = 0;
            for (let b = 0; b < arr.length; b++) {
                let hi = arr[b].price;
                for (let a = 0; a <= b; a++) if (arr[b].ts - arr[a].ts <= W && arr[a].price > hi) hi = arr[a].price;
                const d = (1 - arr[b].price / hi) * 100;
                if (d > brute) brute = d;
            }
            const got = fa.buildFactorMap('0xtoken', t).max10sDropPct;
            const diff = Math.abs(got - Number(brute.toFixed(2)));
            if (diff > worst) worst = diff;
            if (brute > maxSeen) maxSeen = brute;
            n++;
        }
    }
    check(`C1 ${n} 个 tick 全部与暴力枚举一致（最大偏差 ${worst.toFixed(4)}；序列里出现过的最大急跌 ${maxSeen.toFixed(1)}%）`, () => assert.ok(worst <= 0.011, `最大偏差 ${worst}`));
}

console.log('D. 探针 + 信号快照透传 + 源码口径');
{
    const fa = newFA();
    check('D1 getFactorKeys 探针含 max10sDropPct（未知因子三防线自动认得）', () => assert.ok(fa.getFactorKeys().has('max10sDropPct')));
    const snap = FactorBuilder.buildFactorValuesForTimeSeries({ max10sDropPct: 37.2, tokenAgeSec: 5 });
    check('D2 信号快照（trendFactors）透传该键（白名单外全量 FA 因子随信号快照透传）', () => assert.strictEqual(snap.max10sDropPct, 37.2));
    const src = fs.readFileSync(FA_PATH, 'utf8');
    check('D3 源码口径：窗常量 MAX_DROP_WINDOW_MS = 10000', () => assert.ok(/const MAX_DROP_WINDOW_MS = 10000;/.test(src)));
    const iWrite = src.indexOf('state._max10sDropPct = _max10sDropOf(state._relPriceTrend, state._max10sDropPct);');
    const iPrune = src.indexOf('this._pruneRelPriceTrend(state, ts);', iWrite);
    const iPush = src.indexOf('state._relPriceTrend.push({ ts, price: priceBnb });', iWrite - 2000);
    check('D4 源码口径：写点在可靠价 push 之后、价格链裁剪之前（裁剪只动窗外的旧点）', () => {
        assert.ok(iWrite > 0, '写点缺失');
        assert.ok(iPush > 0 && iPush < iWrite, '写点须在 _relPriceTrend.push 之后');
        assert.ok(iPrune > iWrite, '写点须在 _pruneRelPriceTrend 之前');
    });
    const fnSrc = src.slice(src.indexOf('function _max10sDropOf('), src.indexOf('function _priceMaSlopeOf('));
    check('D5 纯函数禁 Date.now（回测虚拟时钟由 tick ts 驱动）', () => assert.ok(!/Date\.now/.test(fnSrc) && /_max10sDropOf\(arr, curMax\)/.test(fnSrc)));
    check('D6 发射点：0=无下跌有证据零值（不发射 null）', () => {
        feed(fa, [[1, 100], [2, 101]]);
        const f = fa.buildFactorMap('0xtoken', T0 + 2 * S);
        assert.strictEqual(f.max10sDropPct, 0);
        assert.ok(Object.prototype.hasOwnProperty.call(f, 'max10sDropPct'));
    });
}

console.log('E. 事故现场反证：진돗개 形状（几笔 0.3~0.38B 分散在多个块、10 秒 −37%）');
{
    const fa = newFA();
    feed(fa, [[1, 100, 100], [4, 98, 101], [7, 85, 102], [10, 62.8, 103], [12, 62, 104]]);
    const f = fa.buildFactorMap('0xtoken', T0 + 12 * S);
    check('E1 单块最大跌幅 < 30 → 「maxBlockDropPct <= 30」放行（单块口径漏检）', () => assert.ok(f.maxBlockDropPct < 30, `maxBlockDropPct=${f.maxBlockDropPct}`));
    check('E2 全史急跌窗 ≥ 37 → 「max10sDropPct <= 30」拦住', () => assert.ok(f.max10sDropPct >= 37, `max10sDropPct=${f.max10sDropPct}`));
    check('E3 对照：T269 fallLegMaxDrop3sPct 是 3 秒窗——同一形状下 3 秒窗内最大跌幅远小于 10 秒窗（窗宽不同的两个键并存）', () => {
        const d3 = Math.max(1 - 98 / 100, 1 - 85 / 98, 1 - 62.8 / 85) * 100; // 3 秒内相邻两笔
        assert.ok(near(d3, 26.12) && f.max10sDropPct > d3 + 10, `3 秒窗 ${d3.toFixed(2)} vs 10 秒窗 ${f.max10sDropPct}`);
    });
}

console.log(`\n${failed === 0 ? '✅ 全部通过' : '❌ 有失败'}：${passed} 通过 / ${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
