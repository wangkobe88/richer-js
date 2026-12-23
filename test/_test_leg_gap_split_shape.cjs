#!/usr/bin/env node
/**
 * T259b 空窗分界形状四键单测（2026-11-29 用户三步裁定「落 45s/75%/1.5×」——
 *   前期上涨后停滞、后期微涨突破到买点：临近买点无动量、涨幅主体在前期、盘面异常）
 *   ——零 DB 零网络。
 *
 * 覆盖：
 *   A. FA 四键写点口径：腿内最大块间空窗/占比/空窗前段买额/后段买额（ab53 形状
 *      1.174B 前 vs 0.252B 后）；块<2 → sec/ratio null fail-closed；
 *      无腿 → 全 null/0；_blockBuyAgg 全史保留跨 prune 语义
 *   B. 因子门臂语义（FP55）：45s/75%/1.5× 边界（44.9 不拦/45 拦；74.9 不拦/75 拦；
 *      150 恰值放行/150.01 拦；null fail-open 放行）+留痕键透传
 *   C. 源码口径（FA 键在场/包腿不含子句/臂与激活集在场/steady 唯一激活方）
 */
'use strict';

const assert = require('assert');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const FactorBuilder = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'FactorBuilder.js'));

let passed = 0, failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}

const T0 = 1790802000000;
let _li = 0;
const mkTick = (o) => Object.assign({
    token_address: '0xtoken', trade_type: 'buy', trader_address: '0xa', sender_address: '0xw',
    price_bnb: 0.000001, price_usd: 0.0006, bnb_amount: 0.1, token_amount: 100000,
    block_number: 100, timestamp: T0 + 1000, tx_hash: '0xtx', log_index: _li++,
}, o);
function newFA() {
    const fa = new FA({}, { info() {}, warn() {}, error() {} });
    fa.registerToken('0xtoken', { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
    return fa;
}
const keys = (f) => ({ sec: f.legMaxGapSec, ratio: f.legGapRatioPct, pre: f.legPreGapBuyBnb, post: f.legPostGapBuyBnb, rr: f.legPrePostBuyRatioPct });

console.log('A. FA 四键写点口径（ab53 形状：前买大→96s 空窗→后买小）');
{
    const fa = newFA();
    // 摆低点（卖）+ 前段大买（4 块簇）+ 96s 空窗 + 后段小买（fire）
    fa.processTick(mkTick({ sender_address: '0xs1', trade_type: 'sell', bnb_amount: 0.05, block_number: 100, timestamp: T0 + 1000, price_bnb: 0.00000095 }));
    fa.processTick(mkTick({ sender_address: '0xb1', trade_type: 'buy', bnb_amount: 0.3, block_number: 101, timestamp: T0 + 2000, price_bnb: 0.000001 }));
    fa.processTick(mkTick({ sender_address: '0xb2', trade_type: 'buy', bnb_amount: 0.3, block_number: 102, timestamp: T0 + 3000, price_bnb: 0.00000105 }));
    fa.processTick(mkTick({ sender_address: '0xb3', trade_type: 'buy', bnb_amount: 0.3, block_number: 103, timestamp: T0 + 4000, price_bnb: 0.0000011 }));
    fa.processTick(mkTick({ sender_address: '0xb4', trade_type: 'buy', bnb_amount: 0.3, block_number: 104, timestamp: T0 + 5000, price_bnb: 0.00000115 }));
    fa.processTick(mkTick({ sender_address: '0xf1', trade_type: 'buy', bnb_amount: 0.1, block_number: 105, timestamp: T0 + 101000, price_bnb: 0.0000012 }));
    fa.processTick(mkTick({ sender_address: '0xf2', trade_type: 'buy', bnb_amount: 0.1, block_number: 106, timestamp: T0 + 102000, price_bnb: 0.00000125 }));
    const f = fa.buildFactorMap('0xtoken', T0 + 102000);
    // 腿：T0+1000 起（摆低点）→ 102s；块 100..106；最大间隔=101→105 块 = 96s；占比=96/101≈95.05
    // 前段买额=0.3×4=1.2；后段=0.1×2=0.2
    check('A1 ab53 形状：sec=96、ratio≈95.05、pre=1.2、post=0.2、rr=600',
        () => assert.deepStrictEqual(keys(f), { sec: 96, ratio: 95.05, pre: 1.2, post: 0.2, rr: 600 }));
    // 块<2（无空窗可算）→ sec/ratio null
    const fa2 = newFA();
    fa2.processTick(mkTick({ sender_address: '0xb1', trade_type: 'buy', bnb_amount: 0.3, block_number: 100, timestamp: T0 + 1000, price_bnb: 0.000001 }));
    fa2.processTick(mkTick({ sender_address: '0xb2', trade_type: 'buy', bnb_amount: 0.3, block_number: 101, timestamp: T0 + 2000, price_bnb: 0.00000105 }));
    fa2.processTick(mkTick({ sender_address: '0xb3', trade_type: 'buy', bnb_amount: 0.3, block_number: 102, timestamp: T0 + 3000, price_bnb: 0.0000011 }));
    let f2 = fa2.buildFactorMap('0xtoken', T0 + 3000);
    check('A2 块≥2 无大空窗（1s 间隔）：sec=1、ratio=50、最大空窗=首二块间→pre=0.3/post=0.6',
        () => {
            const k = keys(f2);
            assert.strictEqual(k.sec, 1);
            assert.strictEqual(k.ratio, 50);
            assert.strictEqual(k.pre, 0.3);
            assert.strictEqual(k.post, 0.6);
        });
    // 无腿（纯跌）→ 全 null/0
    const fa3 = newFA();
    fa3.processTick(mkTick({ sender_address: '0xb1', trade_type: 'buy', bnb_amount: 0.3, block_number: 100, timestamp: T0 + 1000, price_bnb: 0.000001 }));
    fa3.processTick(mkTick({ sender_address: '0xs1', trade_type: 'sell', bnb_amount: 0.05, block_number: 101, timestamp: T0 + 2000, price_bnb: 0.00000095 }));
    fa3.processTick(mkTick({ sender_address: '0xs2', trade_type: 'sell', bnb_amount: 0.05, block_number: 102, timestamp: T0 + 3000, price_bnb: 0.0000009 }));
    const f3 = fa3.buildFactorMap('0xtoken', T0 + 3000);
    check('A3 下跌中无上涨腿：sec/ratio null、pre/post 0',
        () => assert.deepStrictEqual(keys(f3), { sec: null, ratio: null, pre: 0, post: 0, rr: null }));
    // A4 全部相邻块同时间戳（BSC 同秒多块：全部间隔 0）→ 最大间隔 0、gapIdx=-1
    //   → 不越界、sec=0/ratio=0、前/后买额保持缺省（无分界可言）
    const fa4 = newFA();
    fa4.processTick(mkTick({ sender_address: '0xb1', trade_type: 'buy', bnb_amount: 0.3, block_number: 100, timestamp: T0 + 1000, price_bnb: 0.000001 }));
    fa4.processTick(mkTick({ sender_address: '0xb2', trade_type: 'buy', bnb_amount: 0.3, block_number: 101, timestamp: T0 + 1000, price_bnb: 0.00000105 }));
    fa4.processTick(mkTick({ sender_address: '0xb3', trade_type: 'buy', bnb_amount: 0.3, block_number: 102, timestamp: T0 + 1000, price_bnb: 0.0000011 }));
    const f4 = fa4.buildFactorMap('0xtoken', T0 + 2000);
    check('A4 同时间戳相邻块：sec=0、ratio=0、pre/post=0（无分界不越界）',
        () => assert.deepStrictEqual(keys(f4), { sec: 0, ratio: 0, pre: 0, post: 0, rr: null }));
}

console.log('B. 因子门臂语义（95s/90%/4× 边界——FP56 ab53 形状线）');
{
    const gate = (sec, ratio, rr, extra) => {
        const arm = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js')).armGapSplitShape(
            Object.assign({ legMaxGapSec: sec, legGapRatioPct: ratio, legPrePostBuyRatioPct: rr }, extra || {}));
        return arm;
    };
    check('B1 边界：94.9 不拦/95 拦；89.9 不拦/90 拦；400 恰值不拦、400.01 拦',
        () => {
            assert.strictEqual(gate(94.9, 91, 500).hit, false);
            assert.strictEqual(gate(95, 91, 500).hit, true);
            assert.strictEqual(gate(95, 89.9, 500).hit, false);
            assert.strictEqual(gate(95, 90, 500).hit, true);
            assert.strictEqual(gate(95, 90, 400).hit, false);    // 4 倍恰值放行
            assert.strictEqual(gate(95, 90, 400.01).hit, true);  // 4.0001× → 拦
        });
    check('B2 null fail-open 不拦（sec/ratio/rr null 缺证据宁漏不冒充）',
        () => {
            assert.strictEqual(gate(null, null, null).hit, false);
            assert.strictEqual(gate(100, null, 500).hit, false);
            assert.strictEqual(gate(null, 92, 500).hit, false);
            assert.strictEqual(gate(95, 90, null).hit, false);
        });
    check('B3 ab53 权威 fire 快照命中：96/94.86/rr=465.38 → 拦',
        () => assert.strictEqual(gate(96, 94.86, 465.38).hit, true));
    check('B3b 7 票误伤反证：202a/94fd/d4f5/150d/7ceb/04ca 全不拦（三轴交错线只放行 ab53 形状）',
        () => {
            assert.strictEqual(gate(89, 89.7, 313).hit, false);
            assert.strictEqual(gate(55, 91.4, 156).hit, false);
            assert.strictEqual(gate(52, 76.3, 185).hit, false);
            assert.strictEqual(gate(53, 81.3, 252).hit, false);
            assert.strictEqual(gate(134, 82.6, 170).hit, false);
            assert.strictEqual(gate(71, 86.4, 319).hit, false);
        });
    check('B4 留痕键：maxGapSec/gapRatioPct/prePostRatioPct/pre/post 透传',
        () => {
            const a = gate(96, 94.86, 465.38, { legPreGapBuyBnb: 1.1741, legPostGapBuyBnb: 0.2523 });
            assert.deepStrictEqual(
                { hit: a.hit, sec: a.maxGapSec, ratio: a.gapRatioPct, rr: a.prePostRatioPct, pre: a.preBuyBnb, post: a.postBuyBnb },
                { hit: true, sec: 96, ratio: 94.86, rr: 465.38, pre: 1.1741, post: 0.2523 });
        });
    // FactorBuilder 透传
    const fb = FactorBuilder.buildFactorValuesForTimeSeries({ legMaxGapSec: 96, legGapRatioPct: 95.05, legPreGapBuyBnb: 1.2, legPostGapBuyBnb: 0.2, legPrePostBuyRatioPct: 600 });
    const fbNull = FactorBuilder.buildFactorValuesForTimeSeries({});
    check('B5 FactorBuilder 快照透传（键在场 ?? null）',
        () => {
            assert.deepStrictEqual([fb.legMaxGapSec, fb.legGapRatioPct, fb.legPreGapBuyBnb, fb.legPostGapBuyBnb, fb.legPrePostBuyRatioPct], [96, 95.05, 1.2, 0.2, 600]);
            assert.deepStrictEqual([fbNull.legMaxGapSec, fbNull.legGapRatioPct, fbNull.legPreGapBuyBnb, fbNull.legPostGapBuyBnb, fbNull.legPrePostBuyRatioPct], [null, null, null, null, null]);
        });
}

console.log('C. 源码口径（FP55：腿子句已撤，判据只在因子门臂）');
{
    const faSrc = require('fs').readFileSync(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
    const packSrc = require('fs').readFileSync(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'), 'utf8');
    const fpSrc = require('fs').readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
    const ptSrc = require('fs').readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
    check('C1 FA 四键在场；包腿**不含**空窗子句（用户裁定落门层）',
        () => {
            for (const k of ['legMaxGapSec', 'legGapRatioPct', 'legPreGapBuyBnb', 'legPostGapBuyBnb', 'legPrePostBuyRatioPct']) {
                assert.ok(faSrc.includes(k), k);
            }
            assert.ok(!packSrc.includes('legMaxGapSec IS NULL'), '包腿不得再带空窗子句');
        });
    check('C2 因子门臂在场：常量 95/90/400 + armGapSplitShape + 显式激活集 + 门码',
        () => {
            assert.ok(fpSrc.includes('GAP_SPLIT_MIN_SEC = 95'));
            assert.ok(fpSrc.includes('GAP_SPLIT_MIN_RATIO_PCT = 90'));
            assert.ok(fpSrc.includes('GAP_SPLIT_MAX_PRE_POST_RATIO_PCT = 400'));
            assert.ok(fpSrc.includes('function armGapSplitShape'));
            assert.ok(fpSrc.includes("gap_split: ['gap_split_shape']"));
            assert.ok(fpSrc.includes("new Set(['wash_wallet_cluster', 'split_buy_mid', 'gap_split_shape', 'late_reheat', 'crowd_buy_in', 'rise_leg_absent', 'spike_end_entry', 'rise_leg_too_short', 'rise_leg_start_high', 'tiny_buy_crowd', 'dust_padded_crowd', 'launch_bundle_dom', 'dev_unwound',") && fpSrc.includes("'high_hold_long_gap', 'mm_multi_wallet_bundle', 'high_hold_60s_band', 'mm_exact_roundtrip', 'mm_big_block_buy', 'high_hold_mean180_premium', 'mm_first_block_pump_fade', 'mm_famous_heavy', 'high_hold_machine_net_buy', 'mm_early_high_ath', 'mm_early_low_exact_sell', 'market_newborn_hot', 'high_hold_thin_roundtrip', 'high_hold_thin_turnover', 'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_recent_block_rise', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'mm_holder_recent4_weak', 'mm_top2_bundle_hold_low', 'mm_machine_net_buy_heavy', 'mm_early_real_holders_thin', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'high_hold_anchor_whale_buy', 'mm_late_weak_rebound_pit', 'high_hold_net_buy_negative', 'mm_early_post_peak_liq_high', 'mm_early_micro_bundle_single', 'mm_reg_effective_buyers_thin', 'mm_early_block_liq_uniform', 'mm_early_first_block_share_high', 'high_hold_sybil_cluster_overhang', 'high_hold_block_liquidity_heavy', 'high_hold_burst_wave_sell_heavy', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_early_huge_block_buy', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'epr_gmgn_crowd_high', 'epr_launch_below_140', 'epr_launch_above_240', 'epr_lifetime_volume_high', 'epr_first_block_pump', 'mm_reg_launch_bundle_cluster_dom', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low', 'hmct_sybil_cluster_thin', 'hmct_chg30_overextended', 'mm_early_first_block_supply_high']);"), '显式激活集字面量（本锁自 FP59 起漏同步后续臂；T325 起补全到当前显式激活臂集末尾 mm_multi_wallet_bundle）');
        });
    check('C3 steady policy 唯一激活方（PT89 factorCheckArmActivate 含 gap_split_shape）',
        () => {
            assert.ok(ptSrc.includes("'gap_split_shape'"));
            assert.ok(/factorCheckArmActivate\s*:\s*\[[^\]]*'gap_split_shape'/.test(ptSrc), 'steady policy 激活列表含 gap_split_shape');
        });
}

console.log(`\n空窗分界形状单测：${passed} 通过，${failed} 失败`);
process.exit(failed > 0 ? 1 : 0);
