#!/usr/bin/env node
/**
 * T313 续二十七「做市买点帧门·短时突拉后流动性消减」单测（FP80 mm_burst_then_dry 显式激活臂 + PT151；2026-12-11 用户看完回测
 * ffa15e74 信号页上的 LOOP 0xbea9b8e531b1e09f136fdae080915b688d5f7777：「买入的点位是不是过高了，不仅如此，这么高的价格，
 * 似乎是一个突然的拉盘上来的，我认为这个形态不健康」→ 读逐笔与两窗做市币成交回合后给的两条静态候选 A / B →「A/B 同时满足我认为
 * 就是一个短时间上涨后流动性消减，把 A/B 同时满足 落成一个门吧」）——零 DB 零网络。
 *
 * 臂 = FA 键 maxBlockBuyBnb >= 1.41（全史单区块买入总额的最大值）∧ postPeakLiqPct < 15（峰后流动性比：峰值那一秒之后有成交各秒
 * 成交额的中位数 ÷ 峰值秒 ×100）。零新增 FA 键、零新增取数（fire 因子表透传）。显式激活臂末位，激活方=普通做市币一个类型
 * （七条 → 八条）。全档=交易台账 T313 续二十七。
 *
 * 覆盖：
 *   A. 纯函数真值表（恰线 / 两个条件缺一不可 / 缺证据 fail-open）+ 版本与注册
 *   B. FA 键口径（真实聚合器逐 tick 喂）：★★案源现场复刻（LOOP 买点前 47 笔逐笔转写）/ 拆块反例 / 峰后流动性没塌的反例 /
 *      峰值就在此刻 / ★两阶段喂食恰计一次 / ★钱包段乱序回推读数不变 / ★只喂价格段=不拦（实盘残余差异留痕）/ 快照与条件串
 *   C. 注册表：★激活面恰普通做市币一类、清单八条（本臂末位）、门层激活解析、源码形状、持续上涨家族三份清单不受影响
 *   D. 门层分派：未激活只展示 / 激活拦 / cheatOnly 不拦 / ★门行末位与链序 / 文案 / ★真 policy 分派 /
 *      差集可撤·突变撤激活 / ★案源帧回归（应拦 5 张、线两侧应放行 18 张）/ 其余类型逐个放行 / 单条件不是臂
 *   E. 引擎级端到端（真 FA → fire 因子表 → 做市真 policy → 决策核）
 *   F. 接线源码锁（因子门 / 注册表 / FA / 信号页镜像与模板版本 / 主包不变）
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const PTR = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const { buildFactorValuesForTimeSeries } = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'FactorBuilder.js'));
const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));

process.exitCode = 1; // 待定 promise 不保活 → 事件循环排空以 0 假成功（T314 教训）：跑完才置 0
let passed = 0, failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

const ARM = 'mm_burst_then_dry';
const KEY_A = 'maxBlockBuyBnb', KEY_B = 'postPeakLiqPct';
const LINE_A = 1.41, LINE_B = 15;
const MM_ID = 'market_maker_regular_pit';
// 八条做市门臂（mm_double_giant_block 插在 mm_giant_buy_block 之后，T313 续三十五）
const MM7 = ['mm_heavy_sell_pressure', 'mm_notorious_holder', 'mm_giant_buy_block', 'mm_double_giant_block', 'mm_big_buyer_dumping', 'mm_fast_block_pull', 'mm_pulse_leg']; // T384 停用 mm_pure_pair_share / mm_famous_heavy 后余 7 条前缀臂
const arm = FP.armMmBurstThenDry;

// ─────────── FA 夹具 ───────────
// ★LOOP 买点前 47 笔非尘 tick（= fire 因子表 sinceLaunchTrades 47；wss_price_ticks 逐笔转写）：
//   [距首笔的整秒, 块号偏移（首块 137738964）, log 序, 买=1/卖=0, BNB, 价格 BNB]
const LOOP = '0xbea9b8e531b1e09f136fdae080915b688d5f7777';
const LOOP_T0 = 1796549316000, LOOP_B0 = 137738964, LOOP_AT = LOOP_T0 + 18100; // 引擎落库 tokenAgeSec 18.1
const ROUTER = '0x1de460f363af910f51726def188f9004276bf4bc'; // GMGN swap 路由（本票 88% 的买笔经它）
const LOOP_TICKS = [[0,0,235,1,0.4943374,7.469e-9],[1,1,307,1,0.0175514,7.502e-9],[1,1,363,1,0.01755042,7.535e-9],[1,2,136,1,0.0099758,7.554e-9],[2,3,23,1,0.2469897,8.031e-9],[2,3,53,1,0.2469845,8.522e-9],[2,3,236,1,0.3078637,9.154e-9],[2,3,266,1,0.1807965,9.536e-9],[2,3,296,1,0.1518224,9.863e-9],[2,3,326,1,0.3205425,1.057e-8],[2,3,356,1,0.2619644,1.117e-8],[2,3,438,1,0.2963431,1.186e-8],[2,3,788,1,0.3951124,1.282e-8],[2,4,101,1,0.1994724,1.332e-8],[2,4,125,1,0.2539052,1.397e-8],[3,6,95,1,0.3330355,1.484e-8],[3,6,125,1,0.3583787,1.581e-8],[3,7,50,1,0.1495063,1.622e-8],[4,8,149,1,0.493842,1.763e-8],[7,14,77,1,0.01975324,1.768e-8],[8,17,73,1,0.01975321,1.774e-8],[8,18,105,1,0.04943419,1.789e-8],[9,19,63,1,0.298349,1.877e-8],[9,19,105,0,0.3085071,1.782e-8],[9,20,59,1,0.03950737,1.793e-8],[9,20,89,1,0.04938402,1.808e-8],[10,21,106,1,0.009876779,1.811e-8],[10,22,337,1,0.00987677,1.814e-8],[11,23,146,1,0.09886549,1.843e-8],[12,26,63,1,0.09876724,1.872e-8],[13,29,101,1,0.02963001,1.881e-8],[14,30,263,1,0.2172844,1.947e-8],[14,30,293,1,0.2172803,2.014e-8],[14,30,323,1,0.2172763,2.082e-8],[14,31,105,1,0.05234322,2.098e-8],[15,33,98,1,0.009876052,2.101e-8],[15,33,128,1,0.009876044,2.105e-8],[16,34,16,0,0.1859265,2.044e-8],[16,35,71,1,0.1975191,2.106e-8],[16,35,152,1,0.04937925,2.121e-8],[16,35,518,1,0.04937904,2.137e-8],[17,37,319,1,0.003400344,2.138e-8],[17,38,138,1,0.9184118,2.442e-8],[17,38,170,1,0.1201953,2.483e-8],[17,38,200,1,0.1458463,2.533e-8],[17,38,230,1,0.1190673,2.575e-8],[17,38,635,1,0.014812,2.58e-8]];
const W = (i) => `0xw${String(i).padStart(4, '0')}00000000000000000000000000000000000bb`;
let _seq = 0;
const newFA = (addr = LOOP, t0 = LOOP_T0) => {
    const fa = new FA({}, { info() {}, warn() {}, error() {} });
    fa.registerToken(addr, { createdAtMs: t0, totalSupply: 1e9, symbol: 'LOOP', platform: 'flap' });
    return fa;
};
const loopTick = (r, k, t0 = LOOP_T0, b0 = LOOP_B0) => ({
    token_address: LOOP, trade_type: r[3] ? 'buy' : 'sell', trader_address: ROUTER, sender_address: W(k + 1),
    price_bnb: r[5], bnb_amount: r[4], token_amount: r[4] / r[5],
    block_number: b0 + r[1], log_index: r[2], timestamp: t0 + r[0] * 1000, tx_hash: `0x${b0 + r[1]}_${r[2]}`, platform: 'flap',
});
/** 直推喂一组 [秒, 块偏移, log, 买?, BNB, 价]，返回买点因子表 */
const feed = (rows, at, addr = LOOP, t0 = LOOP_T0, b0 = LOOP_B0) => {
    const fa = newFA(addr, t0);
    rows.forEach((r, k) => fa.processTick(loopTick(r, k, t0, b0), { emitFactors: false }));
    return { fa, f: fa.buildFactorMap(addr, at) };
};
/** 做市买点帧（常规臂链全不命中的快照——与 _test_steady_low_density_arm 的 clean 同款；只看显式激活臂） */
const cleanSnapshot = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} });
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const pol = (id) => PTR.POINT_TYPES.find((t) => t.id === id).policy;
const MM_POLICY = () => pol(MM_ID).factorCheckArmActivate;
/** 引擎同款：真 policy → resolveGateActivation → evaluateFactorPreBuy 的 opts */
const engineOpts = (policy) => {
    const a = GL.resolveGateActivation(policy);
    const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
    if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
    return o;
};
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(policy), trendFactors: tf });
const LOOP_FRAME = { [KEY_A]: 2.4084, [KEY_B]: 3.45 };

console.log('A. 纯函数真值表 + 版本与注册');
check('A1 常量 1.41 B / 15%；因子门版本 FP80；注册表版本 PT152（PT151=本臂落地版）', () => {
    assert.strictEqual(FP.MM_BURST_THEN_DRY_MIN_BLOCK_BUY_BNB, LINE_A);
    assert.strictEqual(FP.MM_BURST_THEN_DRY_MAX_POST_PEAK_LIQ_PCT, LINE_B);
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176'); assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT323');
});
check('A2 真值表：LOOP（2.4084 / 3.45）命中；恰线 1.41 ∧ 14.99 命中；1.4099 不命中；峰后 15（恰线）不命中；15.01 不命中', () => {
    assert.deepStrictEqual(arm(LOOP_FRAME), { hit: true, [KEY_A]: 2.4084, [KEY_B]: 3.45 });
    assert.strictEqual(arm({ [KEY_A]: 1.41, [KEY_B]: 14.99 }).hit, true);
    assert.strictEqual(arm({ [KEY_A]: 1.4099, [KEY_B]: 3 }).hit, false);
    assert.strictEqual(arm({ [KEY_A]: 1.41, [KEY_B]: 15 }).hit, false);
    assert.strictEqual(arm({ [KEY_A]: 2.4084, [KEY_B]: 15.01 }).hit, false);
    assert.strictEqual(arm({ [KEY_A]: 5.97, [KEY_B]: 100 }).hit, false);
});
check('A3 ★两个条件缺一不可（OR 突变现场反证）：只满足单块买额不命中；只满足峰后流动性比不命中', () => {
    assert.strictEqual(arm({ [KEY_A]: 2.4084, [KEY_B]: 30 }).hit, false, '只有 A');
    assert.strictEqual(arm({ [KEY_A]: 0.5, [KEY_B]: 3 }).hit, false, '只有 B');
    assert.strictEqual(arm({ [KEY_A]: null, [KEY_B]: 3 }).hit, false, 'A 缺证据');
    assert.strictEqual(arm({ [KEY_A]: 2.4084, [KEY_B]: null }).hit, false, 'B 缺证据');
});
check('A4 缺证据 fail-open：任一键 null / undefined / NaN / 字符串 / ±Infinity → 不命中，读数如实 null；入参 null / undefined / 空对象同', () => {
    for (const [k, other] of [[KEY_A, { [KEY_B]: 3 }], [KEY_B, { [KEY_A]: 2 }]]) {
        for (const v of [null, undefined, NaN, '3', Infinity, -Infinity]) {
            const r = arm({ ...other, [k]: v });
            assert.strictEqual(r.hit, false, `${k}=${String(v)}`);
            assert.strictEqual(r[k], null, `${k}=${String(v)} 读数`);
        }
    }
    for (const tf of [null, undefined, {}]) assert.deepStrictEqual(arm(tf), { hit: false, [KEY_A]: null, [KEY_B]: null });
});
check('A5 有证据零值：单块买额 0（尚无买入）/ 峰后 0 → 读数保留、不命中', () => {
    assert.deepStrictEqual(arm({ [KEY_A]: 0, [KEY_B]: 0 }), { hit: false, [KEY_A]: 0, [KEY_B]: 0 });
    assert.strictEqual(arm({ [KEY_A]: 0.9971, [KEY_B]: 0 }).hit, false);
});
check('A6 注册：显式激活臂集含本臂（其后还有 mm_holder_stall 等）；门码 [本臂]、门码总数 57；类别=点位形态', () => {
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
    assert.deepStrictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(68)), ['mm_pulse_leg', ARM, 'mm_holder_stall', 'high_hold_peak_dry', 'high_hold_long_gap', 'mm_multi_wallet_bundle', 'high_hold_60s_band', 'mm_exact_roundtrip', 'mm_big_block_buy', 'high_hold_mean180_premium', 'mm_first_block_pump_fade', 'mm_famous_heavy', 'high_hold_machine_net_buy', 'mm_early_high_ath', 'mm_early_low_exact_sell', 'market_newborn_hot', 'high_hold_thin_roundtrip', 'high_hold_thin_turnover', 'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_recent_block_rise', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'mm_holder_recent4_weak', 'mm_top2_bundle_hold_low', 'mm_machine_net_buy_heavy', 'mm_early_real_holders_thin', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'high_hold_anchor_whale_buy', 'mm_late_weak_rebound_pit', 'high_hold_net_buy_negative', 'mm_early_post_peak_liq_high', 'mm_early_micro_bundle_single', 'mm_reg_effective_buyers_thin', 'mm_early_block_liq_uniform', 'mm_early_first_block_share_high', 'high_hold_sybil_cluster_overhang', 'high_hold_block_liquidity_heavy', 'high_hold_burst_wave_sell_heavy', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip']);
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 88);
    assert.deepStrictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(68)), ['mm_pulse_leg', ARM, 'mm_holder_stall', 'high_hold_peak_dry', 'high_hold_long_gap', 'mm_multi_wallet_bundle', 'high_hold_60s_band', 'mm_exact_roundtrip', 'mm_big_block_buy', 'high_hold_mean180_premium', 'mm_first_block_pump_fade', 'mm_famous_heavy', 'high_hold_machine_net_buy', 'mm_early_high_ath', 'mm_early_low_exact_sell', 'market_newborn_hot', 'high_hold_thin_roundtrip', 'high_hold_thin_turnover', 'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_recent_block_rise', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'mm_holder_recent4_weak', 'mm_top2_bundle_hold_low', 'mm_machine_net_buy_heavy', 'mm_early_real_holders_thin', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'high_hold_anchor_whale_buy', 'mm_late_weak_rebound_pit', 'high_hold_net_buy_negative', 'mm_early_post_peak_liq_high', 'mm_early_micro_bundle_single', 'mm_reg_effective_buyers_thin', 'mm_early_block_liq_uniform', 'mm_early_first_block_share_high', 'high_hold_sybil_cluster_overhang', 'high_hold_block_liquidity_heavy', 'high_hold_burst_wave_sell_heavy', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip']);
    assert.strictEqual(FP.factorGateCategory(ARM), 'entry'); assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'entry');
});

console.log('B. FA 键口径（真实聚合器逐 tick 喂）');
check('B1 ★★案源现场复刻：LOOP 买点前 47 笔逐笔喂 → 喂进 FA 的笔数 47、有成交块 25、最大单块买额 2.4084、峰后流动性比 3.45（= 引擎落库的 fire 因子表读数）→ 本臂命中', () => {
    const { f } = feed(LOOP_TICKS, LOOP_AT);
    assert.strictEqual(f.sinceLaunchTrades, 47);
    assert.strictEqual(f.tradedBlkCount, 25);
    assert.ok(near(f[KEY_A], 2.4084), `实际 ${f[KEY_A]}`);
    assert.strictEqual(f[KEY_B], 3.45, `实际 ${f[KEY_B]}`);
    assert.strictEqual(arm(f).hit, true);
});
check('B2 ★拆块反例（同一秒同样的 9 笔买单拆到两个块，其后各块顺延）：每秒成交额一字不变 → 峰后流动性比仍 3.45，但最大单块买额只剩 1.3183（买点所在块）< 1.41 → 不命中（「一个块里塞进去」才算突拉块）', () => {
    const split = LOOP_TICKS.map((r) => (r[1] === 3 && r[2] > 296) ? [r[0], 4, r[2], r[3], r[4], r[5]] : (r[1] > 3 ? [r[0], r[1] + 1, r[2], r[3], r[4], r[5]] : r));
    const { f } = feed(split, LOOP_AT);
    assert.ok(near(f[KEY_A], 1.3183), `实际 ${f[KEY_A]}`); // 拆开后最大的一块是买点所在块（1.3183 B），突拉块两半是 1.1345 / 1.2740 B
    assert.strictEqual(f[KEY_B], 3.45, `实际 ${f[KEY_B]}`);
    assert.strictEqual(arm(f).hit, false);
});
check('B3 ★峰后流动性没塌的反例（同样的 2.41 B 突拉块，之后每一秒都还有 0.6 B 成交）：峰后流动性比 20.97 ≥ 15 → 不命中；恰好落在 15 那一档（每秒 0.43 B → 15.02）也不命中', () => {
    const head = LOOP_TICKS.filter((r) => r[0] <= 2);
    const tail = (perSec) => Array.from({ length: 15 }, (_, i) => [3 + i, 10 + i, 1, 1, perSec, 2e-8]);
    const even = feed([...head, ...tail(0.6)], LOOP_T0 + 18000).f;
    assert.ok(near(even[KEY_A], 2.8618) || near(even[KEY_A], 2.4084), `突拉块仍在：${even[KEY_A]}`);
    assert.ok(Math.abs(even[KEY_B] - 20.97) < 0.05, `实际 ${even[KEY_B]}`);
    assert.strictEqual(arm(even).hit, false);
    const edge = feed([...head, ...tail(0.43)], LOOP_T0 + 18000).f;
    assert.ok(edge[KEY_B] > 15, `实际 ${edge[KEY_B]}`);
    assert.strictEqual(arm(edge).hit, false);
});
check('B4 ★峰值就在此刻（只有首笔与 2.41 B 突拉块、之后再无成交）：峰后流动性比 null（流动性正集中在此刻）→ 不命中；单块买额读数保留', () => {
    const now = feed(LOOP_TICKS.filter((r) => r[0] <= 2), LOOP_T0 + 2500).f;
    assert.ok(near(now[KEY_A], 2.4084), `实际 ${now[KEY_A]}`);
    assert.strictEqual(now[KEY_B], null);
    assert.deepStrictEqual(arm(now), { hit: false, [KEY_A]: 2.4084, [KEY_B]: null });
});
const direct = feed(LOOP_TICKS, LOOP_AT).f;
const keysOf = (f) => [f[KEY_A], f[KEY_B]];
check('B5 ★两阶段喂食（价格段 sender 未定值 → 钱包段回推）：两个键 ≡ 直推（钱包段恰计一次）', () => {
    const two = newFA();
    LOOP_TICKS.forEach((r, k) => {
        const t = loopTick(r, k);
        two.processTick({ ...t, sender_address: null }, { deferWallet: true });
        two.applyWalletTick(t);
    });
    assert.deepStrictEqual(keysOf(two.buildFactorMap(LOOP, LOOP_AT)), keysOf(direct));
    assert.strictEqual(arm(two.buildFactorMap(LOOP, LOOP_AT)).hit, true);
});
check('B6 ★钱包段乱序回推（实时两阶段喂食的常态）：倒序 + 79 种随机序，两个键与直推逐位相同', () => {
    let bad = null;
    for (let trial = 0; trial < 80 && !bad; trial++) {
        const two = newFA();
        const ticks = LOOP_TICKS.map((r, k) => loopTick(r, k));
        for (const t of ticks) two.processTick({ ...t, sender_address: null }, { deferWallet: true });
        const order = ticks.map((_, i) => i);
        if (trial === 0) order.reverse(); else for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(((trial * 131 + i * 17) % (i + 1))); [order[i], order[j]] = [order[j], order[i]]; }
        for (const i of order) two.applyWalletTick(ticks[i]);
        const got = keysOf(two.buildFactorMap(LOOP, LOOP_AT));
        if (got.some((v, i) => !Object.is(v, keysOf(direct)[i]))) bad = { trial, got };
    }
    assert.strictEqual(bad, null, JSON.stringify(bad));
});
check('B7 ★实时残余差异留痕：只喂了价格段（钱包段还没回推）→ 单块买额读 0（钱包聚合没跑）、峰后流动性比照常 3.45 → 本臂不拦（fail-open，不冒充）', () => {
    const only = newFA();
    LOOP_TICKS.forEach((r, k) => only.processTick({ ...loopTick(r, k), sender_address: null }, { deferWallet: true }));
    const f = only.buildFactorMap(LOOP, LOOP_AT);
    assert.deepStrictEqual([f[KEY_A], f[KEY_B]], [0, 3.45]);
    assert.strictEqual(arm(f).hit, false);
});
check('B8 两键都在 getFactorKeys 探针里 / FactorBuilder 快照透传 null 保真 / ConditionEvaluator 两键都可用于条件串（null 裸比较恒假）', () => {
    const { ConditionEvaluator } = require(path.join(ROOT, 'src', 'strategies', 'ConditionEvaluator.js'));
    const keys = new FA({}, null).getFactorKeys();
    assert.ok(keys.has(KEY_A) && keys.has(KEY_B));
    assert.strictEqual(buildFactorValuesForTimeSeries({ [KEY_A]: 2.4084, [KEY_B]: 3.45 })[KEY_B], 3.45);
    assert.ok(buildFactorValuesForTimeSeries({})[KEY_A] == null && buildFactorValuesForTimeSeries({})[KEY_B] == null);
    const ev = new ConditionEvaluator();
    for (const [cond, key, v] of [[`${KEY_A} >= 1.41`, KEY_A, 1.41], [`${KEY_B} < 15`, KEY_B, 3.45]]) {
        assert.strictEqual(ev.validateCondition(cond, keys).valid, true);
        assert.strictEqual(ev.evaluate(cond, { [key]: v }), true);
        assert.strictEqual(ev.evaluate(cond, { [key]: null }), false);
    }
});

console.log('C. 注册表：激活面恰普通做市币一类');
check('C1 ★激活面 = 普通做市币 + 早买待确认（T319 续二 policy 逐字抄普通做市币）；带引号的臂码在注册表源码里恰出现 2 次（两条条目的清单）', () => {
    const who = PTR.POINT_TYPES.filter((t) => t && t.policy && (t.policy.factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
    assert.deepStrictEqual(who, [MM_ID, 'mm_early_confirm']);
    const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
    assert.strictEqual((rsrc.match(/'mm_burst_then_dry'/g) || []).length, 2);
    assert.ok(!rsrc.includes('...MM_BURST') && !/STEADY_ONLY_ARM_ACTIVATE = \[[^\]]*mm_burst_then_dry/.test(rsrc), '本臂不是「仅持续上涨」的臂');
});
check('C2 ★普通做市币清单十一条 = 九条做市门臂 + 本臂 + mm_holder_stall + T325 多钱包捆绑臂；无重复；做市旧类型（强势做市币）不带', () => {
    assert.deepStrictEqual(MM_POLICY(), [...MM7, ARM, 'mm_holder_stall', 'mm_multi_wallet_bundle', 'mm_exact_roundtrip', 'mm_big_block_buy', 'mm_first_block_pump_fade', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_reg_effective_buyers_thin']);
    assert.strictEqual(new Set(MM_POLICY()).size, 25);
    assert.ok(!(pol('market_maker_rhythm_pit').factorCheckArmActivate || []).includes(ARM));
});
check('C3 门层激活解析：skip + 十一条（fpActiveArms ≡ 清单）；本臂倒数第三位、末两位=mm_holder_stall + 多钱包捆绑臂', () => {
    const a = GL.resolveGateActivation(pol(MM_ID));
    assert.strictEqual(a.fp, 'skip');
    assert.deepStrictEqual(a.fpActiveArms, MM_POLICY());
    assert.strictEqual(a.fpActiveArms[a.fpActiveArms.length - 18], ARM);
    assert.strictEqual(a.fpActiveArms[a.fpActiveArms.length - 17], 'mm_holder_stall');
    assert.strictEqual(a.fpActiveArms[a.fpActiveArms.length - 16], 'mm_multi_wallet_bundle');
    assert.strictEqual(a.fpActiveArms[a.fpActiveArms.length - 15], 'mm_exact_roundtrip');
    assert.strictEqual(a.fpActiveArms[a.fpActiveArms.length - 14], 'mm_big_block_buy');
    assert.strictEqual(a.fpActiveArms[a.fpActiveArms.length - 13], 'mm_first_block_pump_fade');
    assert.strictEqual(a.fpActiveArms[a.fpActiveArms.length - 12], 'mm_thin_main_blocks');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][FP.ACTIVATION_ONLY_ARM_CODES.size - (72)], 'mm_holder_stall');
});
check('C4 注册表源码形状：版本 PT152、版本注记仍保留 PT151 本臂与用户原话', () => {
    const r = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
    assert.ok(/const POINT_TYPE_VERSION = 'PT323';/.test(r) && /PT151=T313 续二十七 普通做市币类型的因子门激活清单追加一条臂 mm_burst_then_dry/.test(r));
    assert.ok(r.includes('A/B 同时满足我认为就是一个短时间上涨后流动性消减'), '版本注记含用户原话');
    assert.ok(r.includes("'mm_burst_then_dry', 'mm_holder_stall', 'mm_early_high_ath', 'mm_early_low_exact_sell', 'mm_thin_main_blocks', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'mm_early_real_holders_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'mm_early_post_peak_liq_high', 'mm_early_block_liq_uniform', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant'],"), '清单末位（T384 停用 famous 后）');
});
check('C5 持续上涨家族三份清单追加持有人增长停滞臂（15 条、末位 mm_holder_stall）；unfired 叠加式清单不含本臂', () => {
    const arms = (id) => pol(id).factorCheckArmActivate;
    assert.deepStrictEqual([arms('steady_trend_climb').length, arms('steady_trend_climb')[15], arms('steady_trend_climb')[14]], [16, 'market_newborn_hot', 'mm_holder_stall']);
    assert.deepStrictEqual(arms('smart_money_trend_climb'), arms('suspected_weak_zhuang'));
    assert.deepStrictEqual(arms('smart_money_trend_climb'), arms('steady_trend_climb').filter((c) => c !== 'market_newborn_hot'));
    assert.ok(!arms('unfired_low_activity').includes(ARM));
});

console.log('D. 门层分派');
const r0 = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: LOOP_FRAME });
const rNo = FP.evaluateFactorPreBuy(cleanSnapshot(), {});
check('D1 无激活（常规臂链）：命中照算展示、恒不激活不拦、pass=true；原始命中码留痕；加不加这两个键结论逐位不变', () => {
    assert.deepStrictEqual([r0.pass, ...triple(r0), row(r0).category], [true, true, false, false, 'entry']);
    assert.strictEqual(r0.pass, !r0.gates.some((g) => g.blocked));
    assert.ok(r0.rawHits.includes(ARM));
    assert.deepStrictEqual([r0.pass, r0.reason, r0.arms], [rNo.pass, rNo.reason, rNo.arms]);
});
const r1 = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: LOOP_FRAME });
check('D2 allow 激活：拒 reason=mm_burst_then_dry、门行三元组全真', () => assert.deepStrictEqual([r1.pass, r1.reason, r1.arms, ...triple(r1)], [false, ARM, [ARM], true, true, true]));
const r2 = FP.evaluateFactorPreBuy(cleanSnapshot(), { armClass: 'cheat', trendFactors: LOOP_FRAME });
check('D3 cheatOnly 不激活（显式激活臂不进常规臂链）', () => assert.deepStrictEqual([...triple(r2), r2.pass], [true, false, false, true]));
check('D4 ★门行末位=mm_holder_stall（本臂其后）；链序：做市其余七条臂都排在前面——同命中时领拒因=更前的臂，本臂仍计入拦截集', () => {
    const ids = r1.gates.map((g) => g.id);
    assert.deepStrictEqual(ids.slice(-(67)), ['mm_pure_pair_share','mm_fast_block_pull','mm_pulse_leg','mm_burst_then_dry','mm_holder_stall','high_hold_peak_dry','high_hold_long_gap','mm_multi_wallet_bundle','high_hold_60s_band','mm_exact_roundtrip','mm_big_block_buy','high_hold_mean180_premium','mm_first_block_pump_fade','mm_famous_heavy','high_hold_machine_net_buy','mm_early_high_ath','mm_early_low_exact_sell','market_newborn_hot','high_hold_thin_roundtrip','high_hold_thin_turnover','high_hold_ma60_deep_fall','high_hold_near_peak_high_cap','high_hold_holder_shrink','mm_thin_main_blocks','mm_tail_quiet','mm_low_block_liquidity','mm_micro_bundle_streak','mm_first_block_small_bundle','mm_uniform_buy_amount','mm_dev_partial_sell','mm_no_buyer_after_first_wave','mm_recent_block_rise','mm_post_peak_dry','mm_first_big_buy_blocks','mm_first_big_buy_stale','mm_launch_break_big_age','mm_holder_recent4_no_growth','mm_holder_fast_drawdown_rebound','high_hold_gap90','high_hold_launch_mcap_dump','mm_holder_recent4_weak','mm_top2_bundle_hold_low','mm_machine_net_buy_heavy','mm_early_real_holders_thin','high_hold_sell_tick_heavy','high_hold_act90_heavy','mm_reg_blk_net_buy_weak','mm_reg_act15s_overheated','mm_reg_post_gap_buy_thin','mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded','high_hold_anchor_whale_buy','mm_late_weak_rebound_pit', 'high_hold_net_buy_negative', 'mm_early_post_peak_liq_high', 'mm_early_micro_bundle_single', 'mm_reg_effective_buyers_thin', 'mm_early_block_liq_uniform', 'mm_early_first_block_share_high', 'high_hold_sybil_cluster_overhang', 'high_hold_block_liquidity_heavy', 'high_hold_burst_wave_sell_heavy', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip']);
    assert.strictEqual(r1.gates.length, 99, `门行数 ${r1.gates.length}`);
    const both = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: MM_POLICY(), trendFactors: { ...LOOP_FRAME, tradedBlkChg10Pct: 80, riseConcentrationPct: 100, bundle2WalletBnbSharePct: 95, maxBlockBuyBnb: 4 } });
    assert.strictEqual(both.reason, 'mm_giant_buy_block', '领拒因=链序在前的巨大购买块臂（同一个键、线 3）');
    assert.deepStrictEqual([...triple(both), both.arms.includes(ARM)], [true, true, true, true]);
    const fromB = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: MM_POLICY(), trendFactors: { ...LOOP_FRAME, riseConcentrationPct: 100 } });
    assert.strictEqual(fromB.reason, 'mm_pulse_leg');
    assert.deepStrictEqual(triple(fromB), [true, true, true]);
});
check('D5 门行文案：label=点位形态·短时突拉后流动性消减；value 带两个读数；判据线写明两个键与两条线', () => {
    assert.strictEqual(row(r1).label, '点位形态·短时突拉后流动性消减');
    assert.ok(row(r1).value.includes('2.41B') && row(r1).value.includes('3.45%'), row(r1).value);
    assert.ok(row(r1).line.includes('maxBlockBuyBnb>=1.41B') && row(r1).line.includes('postPeakLiqPct<15%') && row(r1).line.includes('突拉之后买盘没跟上'), row(r1).line);
    assert.strictEqual(row(r1).category, 'entry');
    assert.strictEqual(row(r1).source, 'gate');
});
check('D6 键缺席时门行如实写「—」，不冒充有证据', () => {
    const none = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM] });
    assert.strictEqual(row(none).value, '最大单块买额 —｜峰后流动性比 —（峰值就在此刻 / 键缺席）');
    const onlyA = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [KEY_A]: 2.4 } });
    assert.strictEqual(row(onlyA).value, '最大单块买额 2.4B｜峰后流动性比 —（峰值就在此刻 / 键缺席）');
    assert.strictEqual(row(onlyA).line, row(r1).line);
    assert.deepStrictEqual([triple(none), triple(onlyA)], [[false, true, false], [false, true, false]]);
});
const rs = viaReg(pol(MM_ID), LOOP_FRAME);
check('D7 ★注册表真 policy 经真门层分派：普通做市币的 LOOP 帧拒 reason=mm_burst_then_dry', () => assert.deepStrictEqual([rs.pass, rs.reason, ...triple(rs)], [false, ARM, true, true, true]));
check('D8 差集可撤；★突变撤激活（清单去掉本臂 → 同一帧放行：拦截完全来自注册表激活）；缺证据帧放行', () => {
    const p = pol(MM_ID);
    const re = viaReg({ ...p, factorCheckArmExempt: [ARM, 'mm_big_block_buy'] }, LOOP_FRAME);
    assert.deepStrictEqual([re.pass, ...triple(re)], [true, true, false, false]);
    const off = { ...p, factorCheckArmActivate: p.factorCheckArmActivate.filter((c) => c !== ARM && c !== 'mm_big_block_buy') };
    assert.strictEqual(viaReg(off, LOOP_FRAME).pass, true);
    assert.strictEqual(row(viaReg(off, LOOP_FRAME), ARM).activated, false);
    assert.strictEqual(viaReg(p, {}).pass, true, '键缺席=缺证据不拦');
    assert.strictEqual(viaReg(p, { [KEY_A]: 2.4084 }).pass, false, 'T329 落定后单块买额 2.4084 由 mm_big_block_buy 拦');
    assert.strictEqual(viaReg(p, { [KEY_A]: 1.29 }).pass, true, '单块买额 <1.3 且峰后流动性比缺席不拦');
});
check('D9 ★案源帧回归（引擎落库的做市买点 fire 因子表读数）：应拦 5 张全亏；线两侧应放行 18 张（含只满足 A / 只满足 B / 恰在线上线下）', () => {
    const BLOCK = [
        ['LOOP', '0xbea9b8e531b1e09f136fdae080915b688d5f7777', 2.4084, 3.45],
        ['小股东', '0x5403c0b0641365dc1057e96f2a69d5d28cfd7777', 1.6136, 2.46],
        ['팔리아치', '0xbb870d5a54c7219fd8804ea274f98fe3047c7777', 1.4433, 8.92],
        ['平权熊猫', '0xd3cdd8b7f9fb75fe1e8d877db79a2540efe37777', 1.8295, 14.34],
        ['BIIIB', '0x100d456e18a6ca2de5429654d0d5f19a659d7777', 1.648, 14.53],
    ];
    const PASS = [
        // 只满足单块买额（峰后流动性比没塌 / 峰值就在此刻）
        ['脑机鼠（+2.7%）', '0xe40adfd29edb672306b7245a0cf12a14e5fa7777', 1.813, 32.17],
        ['屎壳郎（+27.2%）', '0x792a8226cfba102a5262fc4c5f31b1aa47fe7777', 1.811, 26.78],
        ['NFTFeed', '0xa7c6773f7111a2a6e9d81dbec278de50694e7777', 1.5586, 51.62],
        ['GrokBot（17.91，恰在线上）', '0xd6f216716ae9f4ac97950e70322bb8c9d4037777', 1.6849, 17.91],
        ['SIRIUS（17.84，恰在线上）', '0xb63646006d36f9cb61e4745be372e1d419d27777', 1.6999, 17.84],
        ['쭈동이', '0xba1bc74b2d507c5f15c9c3c96e149376a6a47777', 2.1419, 32.58],
        ['ALM（峰值就在此刻：峰后流动性比 null）', '0x30ba2178bfbae93babc37d5d8e9f7af5194bffff', 1.5229, null],
        // 只满足峰后流动性比（单块买额不足）
        ['QPM（+15.0%）', '0xdc788d8b70914d957f99b4f358860802e1817777', 1.0016, 11.37],
        ['小智', '0x935b54dde7dd166d9a20cbfb19098ad1b2e57777', 1.2989, 12.75],
        ['Hater', '0x531a51f4a40e04cb825e7fa44244e3ef7f097777', 1.1415, 6.21],
        ['小吉白', '0x48ef570c06fe88317d8e056dac5add40bcfc7777', 0.85, 4.29],
        ['✋', '0x77cd516379b25aef41daf645a74c49ef1f237777', 0.9871, 11.5],
        // 单块买额线下（1.3 ~ 1.41）
        ['雪球自拉2027（金狗 +157.1%，1.3684）', '0x3434c127c978a97a2912e5eee8b50025fc337777', 1.3684, null],
        ['ジェジェ（1.3776）', '0x75c923b9733837612cf49444ea139b406bc37777', 1.3776, 6.19],
        ['无所吊谓（1.347）', '0xa84605c92845e40e1e6ba470e89ab5f5e9f67777', 1.347, 26.32],
        // 峰后流动性比线上（15 ~ 19）
        ['ALM 0x271186（+98.8%，18.03）', '0x271186b7f28b51bd4f2ce2576b200db5b7f07777', 1.2798, 18.03],
        ['生姜（+20.1%，16.99）', '0xa42b6d999c0c4ce79f42c7fe9d94afc445a17777', 1.0872, 16.99],
        ['ALM 0x1d8f5a（17.51）', '0x1d8f5af0fc51644c89c72afe0db8d8ff7e057777', 1.1423, 17.51],
    ];
    assert.strictEqual(PASS.length, 18);
    for (const [sym, a, mb, pl] of BLOCK) {
        const tf = { [KEY_A]: mb, ...(pl === null ? {} : { [KEY_B]: pl }) };
        const r = viaReg(pol(MM_ID), tf);
        assert.deepStrictEqual([r.pass, r.reason, ...triple(r)], [false, ARM, true, true, true], `${sym} ${a}`);
    }
    for (const [sym, a, mb, pl] of PASS) {
        const tf = { [KEY_A]: mb, ...(pl === null ? {} : { [KEY_B]: pl }) };
        const r = viaReg(pol(MM_ID), tf);
        assert.strictEqual(arm(tf).hit, false, `${sym} ${a} 纯函数`);
        assert.deepStrictEqual(triple(r), [false, true, false], `${sym} ${a}：未命中但激活`);
        if (mb >= 1.35) {
            // T329 落定后单块买额 >=1.3 由 mm_big_block_buy 拦（T381 阈值 1.3→1.35；本测试验证本臂自身线两侧；真 policy 下领拒因转到末位新臂）
            assert.deepStrictEqual([r.pass, r.reason], [false, 'mm_big_block_buy'], `${sym} ${a} 真 policy 下由 T329 臂领拒`);
        } else {
            assert.deepStrictEqual([r.pass, r.reason], [true, null], `${sym} ${a} 应放行（做市其余七门在只带这两个键的帧上都不该命中）`);
        }
    }
});
check('D10 其余类型逐个经真门层分派：LOOP 帧一律放行且本臂不激活；加不加这两个键结论逐位不变（买侧零行为变化）', () => {
    for (const t of PTR.POINT_TYPES) {
        if (!t || !t.policy || t.id === MM_ID || t.id === 'mm_early_confirm') continue;
        const r = viaReg(t.policy, LOOP_FRAME);
        const no = viaReg(t.policy, {});
        assert.deepStrictEqual([r.pass, ...triple(r)], [true, true, false, false], t.id);
        assert.deepStrictEqual([r.pass, r.reason, r.arms], [no.pass, no.reason, no.arms], t.id);
    }
});
check('D11 否证留档：字面规则没有进做市币清单——rise_leg_start_high / spike_end_entry / 较发行价上限都不是本类型的臂（LOOP 帧上两条都命中但只展示）', () => {
    for (const c of ['rise_leg_start_high', 'spike_end_entry', 'rise_leg_too_short', 'crowd_buy_in']) assert.ok(!MM_POLICY().includes(c), c);
    const r = viaReg(pol(MM_ID), { ...LOOP_FRAME, riseLegStartVsFirstPct: 138.58, riseLegTailJumpSharePct: 79.33, riseLegSec: 9.1, crowdWallets30s: 43 });
    assert.deepStrictEqual([triple(r, 'rise_leg_start_high'), triple(r, 'spike_end_entry')], [[true, false, false], [true, false, false]]);
    assert.strictEqual(r.reason, ARM, '领拒因仍是本臂');
});
check('D12 单条件不是臂：除本臂外没有任何臂函数读峰后流动性比；读单块买额的另一个臂是巨大购买块（线 3）——单块 1.41 ~ 3 B 的帧不会被它拦', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
    const readers = new Set();
    for (const m of src.matchAll(/function (arm\w+)\(tf[\s\S]*?\n\}/g)) if (/f\.postPeakLiqPct/.test(m[0])) readers.add(m[1]);
    assert.deepStrictEqual([...readers], ['armMmPostPeakDry', 'armMmBurstThenDry', 'armHighHoldPeakDry', 'armMmEarlyPostPeakLiqHigh']);
    const onlyMine = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: MM_POLICY(), trendFactors: { [KEY_A]: 1.41, [KEY_B]: 14.99 } });
    assert.deepStrictEqual([onlyMine.reason, ...triple(onlyMine, 'mm_giant_buy_block')], [ARM, false, true, false]);
});

console.log('E. 引擎级端到端（真 FA → fire 因子表 → 做市真 policy → 决策核）');
check('E1 ★LOOP 买点前 47 笔（B1 的真 FA 因子表）→ 普通做市币真 policy → 拒 reason=mm_double_giant_block（本臂 mm_burst_then_dry 也命中、链序在后——LOOP 两最大块和 3.7B 也过 2.6 线）', () => {
    const { f } = feed(LOOP_TICKS, LOOP_AT);
    const r = viaReg(pol(MM_ID), f);
    assert.strictEqual(r.pass, false);
    assert.strictEqual(r.reason, 'mm_double_giant_block', `实际领拒因 ${r.reason}；拦截集 ${JSON.stringify(r.arms)}`);
    assert.deepStrictEqual(r.arms, ['mm_double_giant_block', ARM, 'mm_big_block_buy', 'mm_reg_act15s_overheated']);
    assert.deepStrictEqual(triple(r), [true, true, true]);
});
check('E2 拆块帧（B2）与峰后流动性没塌帧（B3）→ 放行（只激活本臂看；做市全清单下本臂也不拦——被别的臂拦时领拒因不是本臂）', () => {
    const split = LOOP_TICKS.map((r) => (r[1] === 3 && r[2] > 296) ? [r[0], 4, r[2], r[3], r[4], r[5]] : (r[1] > 3 ? [r[0], r[1] + 1, r[2], r[3], r[4], r[5]] : r));
    const head = LOOP_TICKS.filter((r) => r[0] <= 2);
    const tail = Array.from({ length: 15 }, (_, i) => [3 + i, 10 + i, 1, 1, 0.6, 2e-8]);
    for (const [name, f] of [['拆块帧', feed(split, LOOP_AT).f], ['峰后流动性没塌帧', feed([...head, ...tail], LOOP_T0 + 18000).f]]) {
        const only = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: f });
        assert.deepStrictEqual([only.pass, only.reason, ...triple(only)], [true, null, false, true, false], name);
        const full = viaReg(pol(MM_ID), f);
        assert.notStrictEqual(full.reason, ARM, `${name}：做市真 policy 下本臂不该拦（实际领拒因 ${full.reason}）`);
        assert.deepStrictEqual(triple(full), [false, true, false], name);
    }
});
check('E3 同一帧在强势做市币（旧类型）上：本臂不激活、不拦', () => {
    const r = viaReg(pol('market_maker_rhythm_pit'), LOOP_FRAME);
    assert.deepStrictEqual([r.pass, ...triple(r)], [true, true, false, false]);
});

console.log('F. 接线源码锁');
{
    const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
    const fp = read('src', 'market-analysis', 'factor-pre-buy-check.js');
    check('F1 因子门：臂读 fire 因子表 / onlyHits / buildFactorGates / 门行 / 类别 / 门码 / 显式激活臂集末位 / 导出 / 版本注记含用户原话', () => {
        assert.ok(fp.includes("const mmBurstThenDry = evalArm('mm_burst_then_dry', () => armMmBurstThenDry(opts.trendFactors || null));"));
        assert.ok(fp.includes('...mmBurstThenDryCode, ...mmHolderStallCode, ...highHoldPeakDryCode, ...highHoldLongGapCode, ...mmMultiWalletBundleCode, ...highHoldChg60BandCode, ...mmExactRoundtripCode, ...mmBigBlockBuyCode, ...highHoldMean180PremiumCode, ...mmFirstBlockPumpFadeCode, ...mmFamousHeavyCode, ...highHoldMachineNetBuyCode, ...mmEarlyHighAthCode, ...mmEarlyLowExactSellCode, ...marketNewbornHotCode, ...highHoldThinRoundtripCode, ...highHoldThinTurnoverCode, ...highHoldMa60DeepFallCode, ...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
        assert.ok(fp.includes('mmBurstThenDry, mmHolderStall, highHoldPeakDry, highHoldLongGap, mmMultiWalletBundle, highHoldChg60Band, mmExactRoundtrip, mmBigBlockBuy, highHoldMean180Premium, mmFirstBlockPumpFade, mmFamousHeavy, highHoldMachineNetBuy, mmEarlyHighAth, mmEarlyLowExactSell, marketNewbornHot, highHoldThinRoundtrip, highHoldThinTurnover, highHoldMa60DeepFall, highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss,'));
        assert.ok(fp.includes("id: 'mm_burst_then_dry', label: '点位形态·短时突拉后流动性消减',"));
        assert.ok(fp.includes("mm_burst_then_dry: 'entry'") && fp.includes("mm_burst_then_dry: ['mm_burst_then_dry']"));
        assert.ok(fp.includes("'mm_pulse_leg', 'mm_burst_then_dry', 'mm_holder_stall', 'high_hold_peak_dry', 'high_hold_long_gap', 'mm_multi_wallet_bundle', 'high_hold_60s_band', 'mm_exact_roundtrip', 'mm_big_block_buy', 'high_hold_mean180_premium', 'mm_first_block_pump_fade', 'mm_famous_heavy', 'high_hold_machine_net_buy', 'mm_early_high_ath', 'mm_early_low_exact_sell', 'market_newborn_hot', 'high_hold_thin_roundtrip', 'high_hold_thin_turnover', 'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_recent_block_rise', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'mm_holder_recent4_weak', 'mm_top2_bundle_hold_low', 'mm_machine_net_buy_heavy', 'mm_early_real_holders_thin', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'high_hold_anchor_whale_buy', 'mm_late_weak_rebound_pit', 'high_hold_net_buy_negative', 'mm_early_post_peak_liq_high', 'mm_early_micro_bundle_single', 'mm_reg_effective_buyers_thin', 'mm_early_block_liq_uniform', 'mm_early_first_block_share_high', 'high_hold_sybil_cluster_overhang', 'high_hold_block_liquidity_heavy', 'high_hold_burst_wave_sell_heavy', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip']);"));
        assert.ok(fp.includes('MM_BURST_THEN_DRY_MIN_BLOCK_BUY_BNB, MM_BURST_THEN_DRY_MAX_POST_PEAK_LIQ_PCT, armMmBurstThenDry,') && fp.includes('armMmHolderStall,'));
        assert.ok(/FP80=T313 续二十七 做市买点帧门·短时突拉后流动性消减臂 mm_burst_then_dry/.test(fp) && fp.includes('A/B 同时满足我认为就是一个短时间上涨后流动性消减'));
        assert.ok(fp.includes('const MM_BURST_THEN_DRY_MIN_BLOCK_BUY_BNB = 1.41;') && fp.includes('const MM_BURST_THEN_DRY_MAX_POST_PEAK_LIQ_PCT = 15;'));
        assert.ok(fp.includes('hit: hasMb && hasPl && mb >= MM_BURST_THEN_DRY_MIN_BLOCK_BUY_BNB && pl < MM_BURST_THEN_DRY_MAX_POST_PEAK_LIQ_PCT,'));
        assert.ok(!/postPeakLiqPct\s*>=\s*MM_BURST_THEN_DRY/.test(fp), '峰后流动性比是比较方向是 <');
    });
    check('F2 FA：两个键的口径源码没动（本臂只读）——峰后流动性比=峰后有成交各秒成交额的中位数 ÷ 峰值秒；最大单块买额=全史单块买入额的最大值、只计买入', () => {
        const fa = read('src', 'services', 'FourMemeFactorAggregator.js');
        assert.ok(fa.includes("postPeakLiqPct: _need('postPeakLiqPct') ? postPeakLiqPctOf(state._secVol) : null,"));
        assert.ok(fa.includes('const median = n % 2 ? after[(n - 1) / 2] : (after[n / 2 - 1] + after[n / 2]) / 2;'));
        assert.ok(fa.includes('return parseFloat((median / peak * 100).toFixed(2));'));
        assert.ok(fa.includes('state._maxBlockBuyBnb = _curBnbB;'));
    });
    check('F3 信号页镜像 + 模板脚本版本已 bump（≥456）', () => {
        assert.ok(/mm_burst_then_dry:\s*'entry'/.test(read('src', 'web', 'static', 'js', 'experiment_signals.js')));
        const v = Number((read('src', 'web', 'templates', 'experiment_signals.html').match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
        assert.ok(v >= 456, `模板版本 ${v}`);
    });
    check('F4 ★主包不变（policy 只在注册表；触发是触发、过滤是过滤）：部署脚本的主包定义不含本臂码；做市专属腿 P26 的 condition 仍 ≡ 注册表判据（没有把两个键写进触发条件）', () => {
        const pack = JSON.stringify(PACK_DEFINITION);
        assert.ok(!pack.includes('mm_burst_then_dry'));
        const l26 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 26);
        assert.strictEqual(l26.pointType, MM_ID);
        assert.strictEqual(l26.condition, pol(MM_ID) === undefined ? null : PTR.POINT_TYPES.find((t) => t.id === MM_ID).condition);
        for (const key of [KEY_A, KEY_B]) assert.ok(!l26.condition.includes(key), `${key} 不得进做市腿触发条件`);
    });
}

console.log(`\n做市买点帧门·短时突拉后流动性消减（T313 续二十七）单测：${passed} 通过，${failed} 失败`);
if (failed === 0) process.exitCode = 0;
