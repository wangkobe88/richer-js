#!/usr/bin/env node
/**
 * T293 最后一分钟涌入的买单大多是超小额臂单测（FP64 tiny_buy_crowd；2026-12-02 用户看 w1102 实验 a47a80a9
 * 票 链上领头羊 0xc2867c3e…7777：「3 个大额交易，加上一大堆的小交易……能不能用『腿内后期全部都是超小额』拦一下」
 * →「或者说大多数都是超小额」→「那就按照 原始笔数 >=5 落吧」→ 尘线「minTickBnb = 0.001 感觉可以稍微大一点」
 * 「在这个因子里头」）——零 DB 零网络。
 *
 * 覆盖：
 *   A. FA 两键 buyCount60s / tinyBuySharePct60s：探针收键 / 案源本尊逐笔转写 / 窗口闭区间与上界 / 尘线与小额线边界 /
 *      原始笔数口径（同钱包重复买、同块同额多钱包都按笔计——与 crowdWallets30s 捆绑合一对照）/ 占比两位小数 /
 *      窗内 0 笔=null / as-of 注入防前视 / 环裁剪不穿窗 / 常量单一真相源
 *   B. 臂判据真值表：笔数 4/5、占比 74.99/75、键缺席 null fail-open、trace 键、12 张命中票逐键转写（案源帧回归）、
 *      ★「成交多但不是超小额」不拦（事故现场反证：去掉占比子句=最后一分钟成交多的赢家被拦）
 *   C. 激活范围（wash 同款显式激活臂）：无 allow 恒算展示不拦；armClass=cheat 不激活；allow 含本臂才拦；
 *      allow 不含不拦；★注册表全类型防线（仅 steady / 弱庄 激活）；policy 映射 fpActiveArms；门行值与类别；
 *      叠加式 unfired 现行 policy 不拦；与 crowd_buy_in 同命中由后者领拒（链序）
 *   D. 版本 / 常量 / FactorBuilder 快照透传 / 源码口径 / 对锁（门行文案 ↔ FA 常量；信号页镜像）
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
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
const NOW = T0 + 600000;
function newFA() {
    const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
    fa.registerToken('0xtoken', { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
    return fa;
}
let seq = 0;
function tk(fa, o) {
    return fa.processTick(Object.assign({
        token_address: '0xtoken', trade_type: 'buy', trader_address: null, sender_address: null,
        price_bnb: 1e-9, price_usd: 5, bnb_amount: 0.02, token_amount: 1000,
        block_number: 100, timestamp: NOW, tx_hash: '0xtx', log_index: seq++,
    }, o, { log_index: o.log_index ?? (seq++) }), {});
}
// 买点之前 agoMs 毫秒的一笔买入
const buyAgo = (fa, agoMs, bnb, extra) => tk(fa, Object.assign({ timestamp: NOW - agoMs, bnb_amount: bnb }, extra || {}));

// 案源本尊 链上领头羊 0xc2867c3e…7777（w1102 实验 a47a80a9，P19 fire 2026-11-04T01:18:34.2Z，票龄 402.2s）买前逐笔转写：
// [距买点秒, 单笔 BNB]（按时间正序）；最后 60 秒内 13 笔、其中 11 笔 <0.049（84.62%）
const CASE_TICKS = [
    [71.2, 0.0330], [63.2, 0.0194], [58.2, 0.0327], [54.2, 0.0396], [50.2, 0.0209], [50.2, 0.0750], [45.2, 0.0248],
    [32.2, 0.0149], [26.2, 0.0127], [21.2, 0.0162], [15.2, 0.0052], [11.2, 0.0223], [5.2, 0.0208], [0.2, 0.1426], [0.2, 0.0137],
];
// 三窗 v88 现行仍买 360 张里本口径命中的 12 张（买前 60s 单笔 ≥0.0029B 的买入笔数 / 其中 <0.049B 的笔数）
const HIT_FRAMES = [
    ['🅿️', 11, 9], ['黑洞燃烧', 24, 22], ['扁头', 8, 6], ['$FLYP', 8, 6], ['币安一直都在', 7, 6], ['ヤントウ羊头', 9, 8],
    ['吉羊羊', 9, 7], ['POSTBOX', 9, 7], ['SXSI', 50, 46], ['链上领头羊', 13, 11], ['xFirmity', 27, 21], ['하콩템', 6, 5],
];
const LINES = FourMemeFactorAggregator.TINY_BUY_CROWD_LINES;

console.log('A. FA 两键 buyCount60s / tinyBuySharePct60s');
{
    const fa = newFA();
    const keys = new Set(fa.getFactorKeys ? fa.getFactorKeys() : Object.keys(fa.buildFactorMap('0xtoken', T0 + 1000)));
    check('A1 getFactorKeys 探针含两键（未知因子三防线自动认得）',
        () => assert.ok(['buyCount60s', 'tinyBuySharePct60s'].every((k) => keys.has(k))));

    const fa2 = newFA();
    for (const [ago, b] of CASE_TICKS) buyAgo(fa2, ago * 1000, b);
    const f = fa2.buildFactorMap('0xtoken', NOW);
    check('A2 ★案源本尊逐笔转写：最后 60s 13 笔、其中 11 笔 <0.049 → buyCount60s=13 / tinyBuySharePct60s=84.62（63.2s / 71.2s 两笔窗外不计）',
        () => assert.deepStrictEqual([f.buyCount60s, f.tinyBuySharePct60s], [13, 84.62]));

    // 窗口下界闭区间 + ★无上界（act* 窗同款「无上界容忍」——不照 crowdWallets30s 的 e.ts > now）：
    //   实时买评估 buildFactorMap(token, Date.now()) 的 now 是墙钟、tick.ts 是区块时间；墙钟略滞后时带上界会把刚到达的
    //   fire tick 自己排除（本键比回测少数笔）；环里只有已到达的行，无前视。回放 now=当前 tick 时刻、环内恒无更晚的行 → 零变化
    const fa3 = newFA();
    buyAgo(fa3, 60000, 0.03); buyAgo(fa3, 60001, 0.03); buyAgo(fa3, 59999, 0.03); tk(fa3, { timestamp: NOW + 700, bnb_amount: 0.03 });
    const f3 = fa3.buildFactorMap('0xtoken', NOW);
    check('A3 ★窗口下界闭区间：恰 now−60000 计入、now−60001 不计；ts 晚于 now 的已到达行（墙钟滞后 0.7s 的 fire tick）照计 → 3 笔 100%（事故现场反证：恢复 e.ts > now 上界=本条失败，实时比回测少数笔）',
        () => assert.deepStrictEqual([f3.buyCount60s, f3.tinyBuySharePct60s], [3, 100]));

    // 尘线 / 小额线边界
    const fa4 = newFA();
    buyAgo(fa4, 1000, LINES.dustBnb);          // 恰尘线 → 计入（≥）
    buyAgo(fa4, 2000, LINES.dustBnb - 0.00001); // 略低于尘线 → 尘买单不计
    buyAgo(fa4, 3000, 0.00099);                 // < minTickBnb 0.001 的尘 tick（回放里会进活动环）→ 不计
    buyAgo(fa4, 4000, 0); buyAgo(fa4, 5000, 0.03, { bnb_amount: NaN }); // 0 / NaN 金额行不计
    buyAgo(fa4, 6000, LINES.tinyBnb);           // 恰 0.049 → 计入笔数但不算小额
    buyAgo(fa4, 7000, LINES.tinyBnb - 0.00001); // 略低于小额线 → 小额
    buyAgo(fa4, 8000, 0.03, { trade_type: 'sell' }); // 卖出不计
    const f4 = fa4.buildFactorMap('0xtoken', NOW);
    check('A4 ★尘线与小额线边界：恰 0.0029 计入 / 略低不计 / <0.001 尘 tick 不计 / 0 与 NaN 不计 / 卖出不计 → 3 笔；恰 0.049 不算小额 → 66.67%',
        () => assert.deepStrictEqual([f4.buyCount60s, f4.tinyBuySharePct60s], [3, 66.67]));

    // 原始笔数口径：同钱包重复买、同块同额多钱包都按笔计（与 crowdWallets30s 捆绑合一对照）
    const fa5 = newFA();
    for (let i = 0; i < 5; i++) tk(fa5, { timestamp: NOW - 5000, bnb_amount: 0.03, trader_address: '0xw' + i, block_number: 777, log_index: i });
    tk(fa5, { timestamp: NOW - 4000, bnb_amount: 0.03, trader_address: '0xw0', block_number: 778, log_index: 0 });
    const f5 = fa5.buildFactorMap('0xtoken', NOW);
    check('A5 ★原始笔数口径：同块同额 5 钱包 + 同钱包跨块再买 → buyCount60s=6（crowdWallets30s 捆绑合一=2；用户裁定「原始笔数 >=5」）',
        () => assert.deepStrictEqual([f5.buyCount60s, f5.tinyBuySharePct60s, f5.crowdWallets30s], [6, 100, 2]));

    const fa6 = newFA();
    buyAgo(fa6, 1000, 0.03); buyAgo(fa6, 2000, 0.03); buyAgo(fa6, 3000, 0.06);
    const f6 = fa6.buildFactorMap('0xtoken', NOW);
    check('A6 占比两位小数（2/3 → 66.67）', () => assert.deepStrictEqual([f6.buyCount60s, f6.tinyBuySharePct60s], [3, 66.67]));

    const fa7 = newFA();
    const f7 = fa7.buildFactorMap('0xtoken', NOW);
    check('A7 窗内 0 笔：buyCount60s=0（有证据零值）/ tinyBuySharePct60s=null（缺证据）', () => assert.deepStrictEqual([f7.buyCount60s, f7.tinyBuySharePct60s], [0, null]));

    // 引擎时序=先喂后读：回放每笔 tick 喂完立刻按该 tick 时刻取因子，环里恒无更晚的行
    const fa8 = newFA();
    for (const [ago, b] of CASE_TICKS) { if (ago >= 45.2) buyAgo(fa8, ago * 1000, b); } // 只喂到 45.2s 前的那一笔（共 7 笔）
    const fa8c = fa8.buildFactorMap('0xtoken', NOW - 40000); // as-of=此刻（NOW−40s）：窗=[NOW−100s, ∞)，只见已喂的 7 笔
    for (const [ago, b] of CASE_TICKS) { if (ago < 45.2) buyAgo(fa8, ago * 1000, b); } // 再喂其余 8 笔
    const fa8a = fa8.buildFactorMap('0xtoken', NOW);
    const fa8b = fa8.buildFactorMap('0xtoken', NOW + 61000);
    check('A8 ★now 注入防前视（先喂后读的引擎时序）：只喂前 7 笔、as-of=NOW−40s → 7 笔 85.71%；喂完全部后 as-of=NOW → 13 笔 84.62%；as-of=NOW+61s → 0 笔 null（读点无 Date.now，读数只由入参 now 与环内容决定）',
        () => assert.deepStrictEqual([fa8c.buyCount60s, fa8c.tinyBuySharePct60s, fa8a.buyCount60s, fa8a.tinyBuySharePct60s, fa8b.buyCount60s, fa8b.tinyBuySharePct60s], [7, 85.71, 13, 84.62, 0, null]));

    // 环裁剪不穿窗：_pruneActivityEvents 的 cutoff=max(2×activityWinMs, activityWinLongMs)=6 分钟 ≫ 60s
    const fa9 = newFA();
    for (let i = 0; i < 400; i++) buyAgo(fa9, 400000 - i * 500, 0.02); // 400 秒内 400 笔
    for (const [ago, b] of CASE_TICKS) buyAgo(fa9, ago * 1000, b);
    const f9 = fa9.buildFactorMap('0xtoken', NOW);
    check('A9 环裁剪不穿窗（前 400 秒 400 笔后再喂案源 15 笔）：窗内读数不变 13 / 84.62',
        () => assert.deepStrictEqual([f9.buyCount60s, f9.tinyBuySharePct60s], [13, 84.62]));

    check('A10 常量单一真相源（静态挂载）：窗 60000ms / 尘线 0.0029 / 小额线 0.049',
        () => assert.deepStrictEqual({ ...LINES }, { windowMs: 60000, dustBnb: 0.0029, tinyBnb: 0.049 }));
    const srcFa = fs.readFileSync(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
    const fnBody = srcFa.slice(srcFa.indexOf('_tinyBuyCrowdFactors(state, now) {'), srcFa.indexOf('bundle* 原料裁剪'));
    check('A11 源码口径：读点禁 Date.now / 键内显式「≥ 尘线」过滤（回放≡实时——回放主循环对全部行调 processTick，实时 collector 不喂 <0.001 的尘 tick）/ 两键发射在场',
        () => {
            const fnCode = fnBody.split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n'); // 去注释后查代码（注释里可以提到墙钟）
            assert.ok(!/Date\.now/.test(fnCode), '读点代码出现 Date.now');
            assert.ok(fnBody.includes('if (!(b >= TINY_BUY_CROWD_DUST_BNB)) continue;'));
            assert.ok(fnBody.includes('if (!e.buy || e.ts < lo) continue;') && !/e\.ts\s*>\s*now/.test(fnCode), '读点代码须无上界（实时墙钟口径：带上界=墙钟滞后时 fire tick 被自己排除；注释里可提到上界）');
            assert.ok(srcFa.includes('buyCount60s: tinyBuyCrowd.count,') && srcFa.includes('tinyBuySharePct60s: tinyBuyCrowd.tinySharePct,'));
        });
}

console.log('B. 臂判据真值表（买前 60s 买入 ≥5 笔 ∧ <0.049B 占比 ≥75%）');
{
    const arm = FP.armTinyBuyCrowd;
    check('B1 笔数边界 4 不拦 / 5 拦；占比边界 74.99 不拦 / 75 拦',
        () => {
            assert.strictEqual(arm({ buyCount60s: 4, tinyBuySharePct60s: 100 }).hit, false);
            assert.strictEqual(arm({ buyCount60s: 5, tinyBuySharePct60s: 75 }).hit, true);
            assert.strictEqual(arm({ buyCount60s: 5, tinyBuySharePct60s: 74.99 }).hit, false);
            assert.strictEqual(arm({ buyCount60s: 50, tinyBuySharePct60s: 100 }).hit, true);
        });
    check('B2 键缺席 / 单键 null / 入参 null / 占比 null = fail-open 不拦（宁漏不冒充）',
        () => {
            assert.strictEqual(arm({ buyCount60s: 13, tinyBuySharePct60s: null }).hit, false);
            assert.strictEqual(arm({ buyCount60s: null, tinyBuySharePct60s: 84.62 }).hit, false);
            assert.strictEqual(arm({}).hit, false);
            assert.strictEqual(arm(null).hit, false);
        });
    check('B3 trace 键：命中带 buyCount / tinySharePct；未命中 null 键照实',
        () => {
            assert.deepStrictEqual(arm({ buyCount60s: 13, tinyBuySharePct60s: 84.62 }), { hit: true, buyCount: 13, tinySharePct: 84.62 });
            assert.deepStrictEqual(arm({ buyCount60s: 3 }), { hit: false, buyCount: 3, tinySharePct: null });
            assert.deepStrictEqual(arm({}), { hit: false, buyCount: null, tinySharePct: null });
        });
    check('B4 ★案源本尊 fire 帧命中（13 笔 / 84.62%）', () => assert.strictEqual(arm({ buyCount60s: 13, tinyBuySharePct60s: 84.62 }).hit, true));
    check('B5 ★12 张命中票逐键转写全部命中（三窗 v88 现行仍买；含 6 张大亏与 4 张小赢——扁头 6/8 恰线 75% 拦）',
        () => {
            for (const [sym, n, tiny] of HIT_FRAMES) {
                const share = parseFloat((tiny / n * 100).toFixed(2));
                assert.strictEqual(arm({ buyCount60s: n, tinyBuySharePct60s: share }).hit, true, `${sym} ${n}笔/${tiny}小 应命中`);
            }
        });
    check('B6 ★★事故现场反证：最后一分钟成交多但超小额占比 <75% 的票不拦——占比子句去掉后（只看笔数）这些赢家全被拦（三窗同样 ≥5 笔的 247 张里 <50% 的 186 张 ROI +16.6%）',
        () => {
            // 对照帧（买前 60s 笔数 / 小额笔数）：都是成交多的票，占比不到 75%
            for (const [n, tiny] of [[24, 11], [50, 20], [9, 4], [13, 6], [30, 15]]) {
                const share = parseFloat((tiny / n * 100).toFixed(2));
                assert.ok(n >= 5, '帧须满足笔数门槛');
                assert.strictEqual(arm({ buyCount60s: n, tinyBuySharePct60s: share }).hit, false, `${n}笔/${tiny}小 不应拦`);
            }
            // 突变：只看笔数（占比子句失效）→ 上述票全部被拦 = 反证成立
            const mutated = (tf) => (tf.buyCount60s >= 5);
            for (const [n, tiny] of [[24, 11], [50, 20], [9, 4], [13, 6], [30, 15]]) assert.strictEqual(mutated({ buyCount60s: n }), true);
        });
    check('B7 「全部都是超小额」单独不拦：占比 100% 但不足 5 笔（门槛是用户裁定的「原始笔数 >=5」）',
        () => assert.strictEqual(arm({ buyCount60s: 4, tinyBuySharePct60s: 100 }).hit, false));
}

console.log('C. 激活范围（wash 同款显式激活臂：policy factorCheckArmActivate 列出才拦）');
{
    const base = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: { activity: { nearTail10BuyN: 3 } }, cheatDerived: {} });
    const CASE = { buyCount60s: 13, tinyBuySharePct60s: 84.62 };
    const r1 = FP.evaluateFactorPreBuy(base(), { trendFactors: CASE });
    const s1 = r1.gates.find((g) => g.id === 'tiny_buy_crowd');
    check('C1 无 allow：命中照算展示（hit 真）但恒不激活不拦、pass=true、参与结构类',
        () => assert.deepStrictEqual([r1.pass, s1.hit, s1.activated, s1.blocked, s1.category, s1.label], [true, true, false, false, 'participation', '参与结构·最后一分钟涌入的买单大多是超小额']));
    const r2 = FP.evaluateFactorPreBuy(base(), { armClass: 'cheat', trendFactors: CASE });
    const s2 = r2.gates.find((g) => g.id === 'tiny_buy_crowd');
    check('C2 armClass=cheat：不激活（' + "'all'/'cheatOnly' 拦截集零变化" + '）',
        () => assert.deepStrictEqual([r2.pass, s2.activated, s2.blocked], [true, false, false]));
    const r3 = FP.evaluateFactorPreBuy(base(), { armAllow: ['tiny_buy_crowd'], trendFactors: CASE });
    const s3 = r3.gates.find((g) => g.id === 'tiny_buy_crowd');
    check('C3 ★★allow 激活：拒 tiny_buy_crowd、门行三元组全真',
        () => assert.deepStrictEqual([r3.pass, r3.reason, r3.arms, s3.hit, s3.activated, s3.blocked], [false, 'tiny_buy_crowd', ['tiny_buy_crowd'], true, true, true]));
    const r4 = FP.evaluateFactorPreBuy(base(), { armAllow: ['wash_wallet_cluster'], trendFactors: CASE });
    const s4 = r4.gates.find((g) => g.id === 'tiny_buy_crowd');
    check('C4 allow 仅 wash：命中不拦（激活集外）', () => assert.deepStrictEqual([r4.pass, s4.hit, s4.activated, s4.blocked], [true, true, false, false]));

    const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
    const pts = R.POINT_TYPES;
    check('C5a ★用户裁定防线：tiny_buy_crowd 仅 steady 家族（steady_trend_climb / suspected_weak_zhuang / smart_money_trend_climb〔T305 起 steady 子集类型〕）激活，其它类型（含 unfired——其唯一命中是一张赢家）激活集零命中',
        () => {
            for (const pt of pts) {
                if (!pt || !pt.policy) continue;
                const act = pt.policy.factorCheckArmActivate || [];
                if (pt.id === 'smart_money_trend_climb' || pt.id === 'steady_trend_climb' || pt.id === 'suspected_weak_zhuang') assert.ok(act.includes('tiny_buy_crowd'), `${pt.id} 必须激活`);
                else assert.ok(!act.includes('tiny_buy_crowd'), `类型 ${pt.id} 激活了 tiny_buy_crowd`);
            }
        });
    const steady = pts.find((t) => t.id === 'steady_trend_climb').policy;
    const weak = pts.find((t) => t.id === 'suspected_weak_zhuang').policy;
    check('C5b 弱庄 policy = 持续上涨去掉仅持续上涨激活的臂（PT149 起；弱庄=steady 子集形状）', () => assert.deepStrictEqual(weak, { ...steady, factorCheckArmActivate: steady.factorCheckArmActivate.filter((c) => c !== 'market_newborn_hot') }, '弱庄 = 持续上涨去掉「仅持续上涨激活」的臂（PT149 起 steady_low_density 只在持续上涨）'));
    const act = GL.resolveGateActivation(steady);
    check('C5 policy 映射：steady policy → fp=skip（替换式）且 fpActiveArms 含 tiny_buy_crowd',
        () => { assert.strictEqual(act.fp, 'skip'); assert.ok(act.fpActiveArms.includes('tiny_buy_crowd')); });
    check('C6 门行展示值：笔数 / 占比 + 参与结构类别',
        () => assert.deepStrictEqual([s3.value, s3.category, s3.id], ['买前60s买入13笔 超小额占比84.62%', 'participation', 'tiny_buy_crowd']));
    const unfired = pts.find((t) => t.id === 'unfired_low_activity').policy;
    const actU = GL.resolveGateActivation(unfired);
    const r6 = FP.evaluateFactorPreBuy(base(), { armAdd: actU.fpActiveArms, armExempt: unfired.factorCheckArmExempt, trendFactors: CASE });
    const s6 = r6.gates.find((g) => g.id === 'tiny_buy_crowd');
    check('C7 ★叠加式（unfired 现行 policy 全臂链 + 激活清单）：本臂命中·未激活·不拦 → 放行',
        () => assert.deepStrictEqual([r6.pass, s6.hit, s6.activated, s6.blocked], [true, true, false, false]));
    const r8 = FP.evaluateFactorPreBuy(base(), { armAllow: [...act.fpActiveArms], trendFactors: { ...CASE, crowdWallets30s: 14 } });
    check('C8 与 crowd_buy_in 同命中：由链序在前的 crowd_buy_in 领拒因，两门行同 blocked',
        () => assert.deepStrictEqual([r8.reason, r8.gates.find((g) => g.id === 'crowd_buy_in').blocked, r8.gates.find((g) => g.id === 'tiny_buy_crowd').blocked], ['crowd_buy_in', true, true]));
    // C9 注册表真 policy 经真门层：steady / 弱庄 拦、unfired 放行（不是手写清单）
    // 引擎同款分派：fp=skip（替换式）→ armAllow；其余（全臂链 / cheatOnly 叠加式）→ armAdd
    const viaReg = (policy, tf) => {
        const a = GL.resolveGateActivation(policy);
        const o = { trendFactors: tf, ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
        if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
        return FP.evaluateFactorPreBuy(base(), o);
    };
    const rs = viaReg(steady, CASE); const rw = viaReg(weak, CASE); const ru = viaReg(unfired, CASE);
    check('C9 ★注册表真 policy 经真门层分派：steady 拒 / 弱庄拒 reason=tiny_buy_crowd；unfired（叠加式、清单不含本臂）本臂门行不拦（事故现场反证：把注册表里的激活撤掉=steady 改判放行，本条失败）',
        () => assert.deepStrictEqual([rs.reason, rw.reason, ru.gates.find((g) => g.id === 'tiny_buy_crowd').blocked, ru.reason === 'tiny_buy_crowd'], ['tiny_buy_crowd', 'tiny_buy_crowd', false, false]));
    const noAct = { ...steady, factorCheckArmActivate: steady.factorCheckArmActivate.filter((c) => c !== 'tiny_buy_crowd') };
    check('C9b 突变：steady 清单撤掉本臂 → 同一帧放行（证明拦截完全来自注册表激活）',
        () => assert.strictEqual(viaReg(noAct, CASE).pass, true));
}

console.log('D. 版本 / 常量 / 快照透传 / 源码口径 / 对锁');
{
    check('D1 FP 版本=FP65（T294 起；T293 最后一分钟涌入的买单大多是超小额臂现行）', () => assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176'));
    check('D2 臂常量：笔数 5 / 占比 75', () => assert.deepStrictEqual([FP.TINY_BUY_CROWD_MIN_BUYS, FP.TINY_BUY_CROWD_MIN_SHARE_PCT], [5, 75]));
    const fb = FactorBuilder.buildFactorValuesForTimeSeries({ buyCount60s: 13, tinyBuySharePct60s: 84.62 });
    const fbNull = FactorBuilder.buildFactorValuesForTimeSeries({});
    check('D3 FactorBuilder 快照透传（键在场 ?? null——缺键不丢键；不透传=臂读不到键恒 fail-open）',
        () => {
            assert.deepStrictEqual([fb.buyCount60s, fb.tinyBuySharePct60s], [13, 84.62]);
            assert.deepStrictEqual([fbNull.buyCount60s, fbNull.tinyBuySharePct60s], [null, null]);
        });
    const src = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
    check('D4 源码口径：常量 + 臂函数 + onlyHits 与 buildFactorGates 接线 + 版本注记',
        () => {
            assert.ok(src.includes('const TINY_BUY_CROWD_MIN_BUYS = 5;') && src.includes('const TINY_BUY_CROWD_MIN_SHARE_PCT = 75;'));
            assert.ok(src.includes('function armTinyBuyCrowd(tf)'));
            assert.ok(src.includes('...tinyBuyCrowdCode, ...dustPaddedCrowdCode, ...launchBundleDomCode, ...devUnwoundCode, ...mmHeavySellPressureCode, ...mmNotoriousHolderCode, ...mmGiantBuyBlockCode, ...mmDoubleGiantBlockCode, ...mmBigBuyerDumpingCode, ...priorBuyersGoneCode, ...mmPurePairShareCode, ...mmFastBlockPullCode, ...mmPulseLegCode, ...mmBurstThenDryCode, ...mmHolderStallCode, ...highHoldPeakDryCode, ...highHoldLongGapCode, ...mmMultiWalletBundleCode, ...highHoldChg60BandCode, ...mmExactRoundtripCode, ...mmBigBlockBuyCode, ...highHoldMean180PremiumCode, ...mmFirstBlockPumpFadeCode, ...mmFamousHeavyCode, ...highHoldMachineNetBuyCode, ...mmEarlyHighAthCode, ...mmEarlyLowExactSellCode, ...marketNewbornHotCode, ...highHoldThinRoundtripCode, ...highHoldThinTurnoverCode, ...highHoldMa60DeepFallCode, ...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];') && src.includes('tinyBuyCrowd, dustPaddedCrowd, launchBundleDom, devUnwound, mmHeavySellPressure, mmNotoriousHolder, mmGiantBuyBlock, mmDoubleGiantBlock, mmBigBuyerDumping, priorBuyersGone, mmPurePairShare, mmFastBlockPull, mmPulseLeg, mmBurstThenDry, mmHolderStall, highHoldPeakDry, highHoldLongGap, mmMultiWalletBundle, highHoldChg60Band, mmExactRoundtrip, mmBigBlockBuy, highHoldMean180Premium, mmFirstBlockPumpFade, mmFamousHeavy, highHoldMachineNetBuy, mmEarlyHighAth, mmEarlyLowExactSell, marketNewbornHot, highHoldThinRoundtrip, highHoldThinTurnover, highHoldMa60DeepFall, highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss,'), 'onlyHits / buildFactorGates 接线（T294 起末位 + dust_padded_crowd；T295 起 + launch_bundle_dom）');
            assert.ok(src.includes('tiny_buy_crowd: [\'tiny_buy_crowd\']') && src.includes("tiny_buy_crowd: 'participation'"));
            assert.ok(src.includes('// FP64=T293'));
        });
    check('D5 ACTIVATION_ONLY_ARM_CODES 含 tiny_buy_crowd（不进常规臂链）', () => assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has('tiny_buy_crowd')));
    // 对锁：门行文案里的三个数 ↔ FA 常量（因子门模块零依赖 FA，文案是手写数——改常量忘改文案即失败）
    const line = FP.evaluateFactorPreBuy({ ticks: [{ dt: 400 }], wallets: [{}], buyDerived: {}, cheatDerived: {} }, { trendFactors: { buyCount60s: 13, tinyBuySharePct60s: 84.62 } }).gates.find((g) => g.id === 'tiny_buy_crowd').line;
    check('D6 ★对锁：门行判据文案的 笔数 / 小额线 / 占比 / 尘线 / 窗口 ↔ 臂常量与 FA 常量逐一相同',
        () => {
            assert.ok(line.includes(`买入>=${FP.TINY_BUY_CROWD_MIN_BUYS}笔`));
            assert.ok(line.includes(`单笔<${LINES.tinyBnb}B占比>=${FP.TINY_BUY_CROWD_MIN_SHARE_PCT}%`));
            assert.ok(line.includes(`单笔>=${LINES.dustBnb}B 才计`));
            assert.ok(line.includes(`买前${LINES.windowMs / 1000}s买入`));
        });
    const srcRouter = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
    check('D7 注册表版本 PT115 + 版本注记含 T293 + 两臂码各恰出现 2 次（steady + 弱庄）',
        () => {
            assert.strictEqual(require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js')).POINT_TYPE_VERSION, 'PT323');
            assert.ok(srcRouter.includes('// PT114=T293'));
            assert.strictEqual((srcRouter.match(/'tiny_buy_crowd'/g) || []).length, 2);
        });
    const srcWeb = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
    check('D8 信号页镜像：FACTOR_GATE_CATEGORY_BY_ID 含 tiny_buy_crowd → participation（镜像对锁）',
        () => assert.ok(/tiny_buy_crowd:\s*'participation'/.test(srcWeb)));
}

console.log(`\n最后一分钟涌入的买单大多是超小额臂单测：${passed} 通过，${failed} 失败`);
process.exit(failed > 0 ? 1 : 0);
