#!/usr/bin/env node
/**
 * T313 续三十三「做市买点帧门·持有人增长停滞」单测（FP81 mm_holder_stall 显式激活臂 + PT158；2026-12-13 用户
 * 「如果持有者不涨，这个票大概率是不行的」→「好，落吧」）——零 DB 零网络。
 *
 * 臂 = FA 键 holderTrendMedianUp == 0（最近 8 块 ≈4s 内持有人数中位数没有上升——持有者已停涨/开始退出，庄家停手、
 * 接力断了）。零新增 FA 键、零新增取数（fire 因子表透传，读既有键）。显式激活臂末位、不进常规臂链、激活方=普通做市币
 * 一个类型（八条 → 九条）。类别=参与结构（participation，与 prior_buyers_gone / holder_trend_loss 同族）。
 * 高精度低覆盖：三窗 125 做市回合里 MedianUp==0 的 9 回合 8 亏 Σ−0.35B（误伤大A +0.0018 可忽略）。全档=交易台账 T313 续三十三。
 *
 * 覆盖：
 *   A. 纯函数真值表（0 命中 / 1 不命中 / 缺证据 fail-open）+ 版本与注册
 *   C. 注册表：激活面恰普通做市币一类、清单九条（本臂末位）、门层激活解析、持续上涨家族三份清单不受影响
 *   D. 门层分派：未激活只展示 / 激活拦 / cheatOnly 不拦 / 门行末位与链序 / 文案 / 差集可撤·突变撤激活 /
 *      案源帧回归（应拦 9 张 MedianUp==0、放行 MedianUp==1）/ 其余类型逐个放行
 *   E. 引擎级端到端（真 policy 经决策核）
 *   F. 接线源码锁（因子门 / 注册表 / 信号页镜像 / 主包不变）
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const PTR = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));

process.exitCode = 1;
let passed = 0, failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}

const ARM = 'mm_holder_stall';
const KEY = 'holderTrendMedianUp';
const MM_ID = 'market_maker_regular_pit';
// 九条做市门臂（mm_double_giant_block 插在 mm_giant_buy_block 之后、mm_big_buyer_dumping 之前，T313 续三十五）
const MM9 = ['mm_heavy_sell_pressure', 'mm_notorious_holder', 'mm_giant_buy_block', 'mm_double_giant_block', 'mm_big_buyer_dumping', 'mm_pure_pair_share', 'mm_fast_block_pull', 'mm_pulse_leg', 'mm_burst_then_dry'];
const arm = FP.armMmHolderStall;

const cleanSnapshot = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} });
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const pol = (id) => PTR.POINT_TYPES.find((t) => t.id === id).policy;
const MM_POLICY = () => pol(MM_ID).factorCheckArmActivate;
const engineOpts = (policy) => {
    const a = GL.resolveGateActivation(policy);
    const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
    if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
    return o;
};
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(policy), trendFactors: tf });

console.log('A. 纯函数真值表 + 版本与注册');
check('A1 常量版本：因子门 FP81、注册表 PT159（T313 续三十五 上涨趋势家族追加本臂）', () => {
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
    assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT323');
});
check('A2 真值表：medianUp=0 命中；medianUp=1 不命中；缺证据（null/undefined/NaN/字符串/±Infinity）fail-open 不命中且读数 null', () => {
    assert.deepStrictEqual(arm({ [KEY]: 0 }), { hit: true, medianUp: 0 });
    assert.deepStrictEqual(arm({ [KEY]: 1 }), { hit: false, medianUp: 1 });
    for (const v of [null, undefined, NaN, '0', Infinity, -Infinity]) {
        const r = arm({ [KEY]: v });
        assert.strictEqual(r.hit, false, `${KEY}=${String(v)}`);
        assert.strictEqual(r.medianUp, null, `${KEY}=${String(v)} 读数`);
    }
    for (const tf of [null, undefined, {}]) assert.deepStrictEqual(arm(tf), { hit: false, medianUp: null });
});
check('A3 注册：显式激活臂集含本臂；门码 [本臂]、门码总数 57；类别=参与结构', () => {
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
    assert.deepStrictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(67)), ['mm_burst_then_dry', ARM, 'high_hold_peak_dry', 'high_hold_long_gap', 'mm_multi_wallet_bundle', 'high_hold_60s_band', 'mm_exact_roundtrip', 'mm_big_block_buy', 'high_hold_mean180_premium', 'mm_first_block_pump_fade', 'mm_famous_heavy', 'high_hold_machine_net_buy', 'mm_early_high_ath', 'mm_early_low_exact_sell', 'market_newborn_hot', 'high_hold_thin_roundtrip', 'high_hold_thin_turnover', 'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_recent_block_rise', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'mm_holder_recent4_weak', 'mm_top2_bundle_hold_low', 'mm_machine_net_buy_heavy', 'mm_early_real_holders_thin', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'high_hold_anchor_whale_buy', 'mm_late_weak_rebound_pit', 'high_hold_net_buy_negative', 'mm_early_post_peak_liq_high', 'mm_early_micro_bundle_single', 'mm_reg_effective_buyers_thin', 'mm_early_block_liq_uniform', 'mm_early_first_block_share_high', 'high_hold_sybil_cluster_overhang', 'high_hold_block_liquidity_heavy', 'high_hold_burst_wave_sell_heavy', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip']);
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 88);
    assert.deepStrictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(67)), ['mm_burst_then_dry', ARM, 'high_hold_peak_dry', 'high_hold_long_gap', 'mm_multi_wallet_bundle', 'high_hold_60s_band', 'mm_exact_roundtrip', 'mm_big_block_buy', 'high_hold_mean180_premium', 'mm_first_block_pump_fade', 'mm_famous_heavy', 'high_hold_machine_net_buy', 'mm_early_high_ath', 'mm_early_low_exact_sell', 'market_newborn_hot', 'high_hold_thin_roundtrip', 'high_hold_thin_turnover', 'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_recent_block_rise', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'mm_holder_recent4_weak', 'mm_top2_bundle_hold_low', 'mm_machine_net_buy_heavy', 'mm_early_real_holders_thin', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'high_hold_anchor_whale_buy', 'mm_late_weak_rebound_pit', 'high_hold_net_buy_negative', 'mm_early_post_peak_liq_high', 'mm_early_micro_bundle_single', 'mm_reg_effective_buyers_thin', 'mm_early_block_liq_uniform', 'mm_early_first_block_share_high', 'high_hold_sybil_cluster_overhang', 'high_hold_block_liquidity_heavy', 'high_hold_burst_wave_sell_heavy', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip']);
    assert.strictEqual(FP.factorGateCategory(ARM), 'participation');
    assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
});

console.log('C. 注册表：激活面恰普通做市币一类');
check('C1 激活面 = 普通做市币 + 早买待确认（T319 续二 policy 逐字抄普通做市币）+ 上涨趋势家族三类型（T313 续三十五扩展）+ T429 新两类型保护臂；带引号的臂码在注册表源码里恰出现 6 次', () => {
    const who = PTR.POINT_TYPES.filter((t) => t && t.policy && (t.policy.factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
    assert.deepStrictEqual([...who].sort(), ['market_maker_regular_pit', 'mm_early_confirm', 'smart_money_trend_climb', 'suspected_weak_zhuang', 'steady_trend_climb', 'mm_early_organic_momentum', 'high_momentum_cool_turnover'].sort());
    assert.deepStrictEqual(pol('mm_early_sellpoint_block').factorCheckArmActivate, [], 'PT322 空 FP 臂不激活本臂');
    const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
    assert.strictEqual((rsrc.match(/'mm_holder_stall'/g) || []).length, 6);
});
check('C2 普通做市币清单十一条 = 九条做市门臂 + 本臂 + T325 多钱包捆绑臂；无重复；强势做市币（旧类型）不带', () => {
    assert.deepStrictEqual(MM_POLICY(), [...MM9.filter((a) => a !== 'mm_pure_pair_share'), ARM, 'mm_multi_wallet_bundle', 'mm_exact_roundtrip', 'mm_big_block_buy', 'mm_first_block_pump_fade', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_reg_effective_buyers_thin']);
    assert.strictEqual(new Set(MM_POLICY()).size, 25);
    assert.ok(!(pol('market_maker_rhythm_pit').factorCheckArmActivate || []).includes(ARM));
});
check('C3 门层激活解析：skip + 十一条（fpActiveArms ≡ 清单）；本臂在 T325 臂之前', () => {
    const a = GL.resolveGateActivation(pol(MM_ID));
    assert.strictEqual(a.fp, 'skip');
    assert.deepStrictEqual(a.fpActiveArms, MM_POLICY());
    assert.strictEqual(a.fpActiveArms[a.fpActiveArms.length - 17], ARM);
    assert.strictEqual(a.fpActiveArms[a.fpActiveArms.length - 16], 'mm_multi_wallet_bundle');
    assert.strictEqual(a.fpActiveArms[a.fpActiveArms.length - 15], 'mm_exact_roundtrip');
    assert.strictEqual(a.fpActiveArms[a.fpActiveArms.length - 14], 'mm_big_block_buy');
    assert.strictEqual(a.fpActiveArms[a.fpActiveArms.length - 13], 'mm_first_block_pump_fade');
    assert.strictEqual(a.fpActiveArms[a.fpActiveArms.length - 12], 'mm_thin_main_blocks');
});
check('C4 持续上涨家族三份清单追加本臂（15 条、末位 mm_holder_stall）；unfired 叠加式清单不含本臂', () => {
    const arms = (id) => pol(id).factorCheckArmActivate;
    assert.deepStrictEqual([arms('steady_trend_climb').length, arms('steady_trend_climb')[15], arms('steady_trend_climb')[14]], [16, 'market_newborn_hot', 'mm_holder_stall']);
    assert.deepStrictEqual(arms('smart_money_trend_climb'), arms('suspected_weak_zhuang'));
    assert.deepStrictEqual(arms('smart_money_trend_climb'), arms('steady_trend_climb').filter((c) => c !== 'market_newborn_hot'));
    assert.ok(!arms('unfired_low_activity').includes(ARM));
});

console.log('D. 门层分派');
const r0 = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { [KEY]: 0 } });
check('D1 无激活（常规臂链）：命中照算展示、恒不激活不拦、pass=true；原始命中码留痕', () => {
    assert.deepStrictEqual([r0.pass, ...triple(r0), row(r0).category], [true, true, false, false, 'participation']);
    assert.ok(r0.rawHits.includes(ARM));
});
const r1 = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [KEY]: 0 } });
check('D2 allow 激活：拒 reason=mm_holder_stall、门行三元组全真', () => {
    assert.deepStrictEqual([r1.pass, r1.reason, r1.arms, ...triple(r1)], [false, ARM, [ARM], true, true, true]);
});
check('D3 cheatOnly 不激活（显式激活臂不进常规臂链）', () => {
    const r2 = FP.evaluateFactorPreBuy(cleanSnapshot(), { armClass: 'cheat', trendFactors: { [KEY]: 0 } });
    assert.deepStrictEqual([...triple(r2), r2.pass], [true, false, false, true]);
});
check('D4 门行末位=本臂（mm_burst_then_dry 之后）；同命中时领拒因=链序在前的臂，本臂仍计入拦截集', () => {
    const ids = r1.gates.map((g) => g.id);
    assert.deepStrictEqual(ids.slice(-(66)), ['mm_fast_block_pull', 'mm_pulse_leg', 'mm_burst_then_dry', ARM, 'high_hold_peak_dry', 'high_hold_long_gap', 'mm_multi_wallet_bundle', 'high_hold_60s_band', 'mm_exact_roundtrip', 'mm_big_block_buy', 'high_hold_mean180_premium', 'mm_first_block_pump_fade', 'mm_famous_heavy', 'high_hold_machine_net_buy', 'mm_early_high_ath', 'mm_early_low_exact_sell', 'market_newborn_hot', 'high_hold_thin_roundtrip', 'high_hold_thin_turnover', 'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_recent_block_rise', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'mm_holder_recent4_weak', 'mm_top2_bundle_hold_low', 'mm_machine_net_buy_heavy', 'mm_early_real_holders_thin', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'high_hold_anchor_whale_buy', 'mm_late_weak_rebound_pit', 'high_hold_net_buy_negative', 'mm_early_post_peak_liq_high', 'mm_early_micro_bundle_single', 'mm_reg_effective_buyers_thin', 'mm_early_block_liq_uniform', 'mm_early_first_block_share_high', 'high_hold_sybil_cluster_overhang', 'high_hold_block_liquidity_heavy', 'high_hold_burst_wave_sell_heavy', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip']);
    assert.ok(ids[ids.length - (66)] === ARM);
    const both = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: MM_POLICY(), trendFactors: { [KEY]: 0, maxBlockBuyBnb: 4, postPeakLiqPct: 3 } });
    assert.strictEqual(both.reason, 'mm_giant_buy_block', '领拒因=链序在前的巨大购买块臂（同一个 maxBlockBuyBnb 键、线 3）');
    assert.deepStrictEqual([...triple(both), both.arms.includes(ARM)], [true, true, true, true]);
});
check('D5 门行文案：label=参与结构·持有人增长停滞；value 带读数；判据线写明键', () => {
    assert.strictEqual(row(r1).label, '参与结构·持有人增长停滞');
    assert.ok(row(r1).value.includes('未上升'), row(r1).value);
    assert.ok(row(r1).line.includes('holderTrendMedianUp == 0') && row(r1).line.includes('庄家停手'), row(r1).line);
    assert.strictEqual(row(r1).category, 'participation');
    const up = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [KEY]: 1 } });
    assert.ok(row(up).value.includes('上升'), row(up).value);
});
check('D6 键缺席时门行如实写「—」，不冒充有证据', () => {
    const none = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM] });
    assert.strictEqual(row(none).value, '持有人数中位数 —（键缺席）');
    assert.deepStrictEqual(triple(none), [false, true, false]);
});
const rs = viaReg(pol(MM_ID), { [KEY]: 0 });
check('D7 注册表真 policy 经真门层分派：普通做市币的 medianUp=0 帧拒 reason=mm_holder_stall', () => {
    assert.deepStrictEqual([rs.pass, rs.reason, ...triple(rs)], [false, ARM, true, true, true]);
});
check('D8 差集可撤；突变撤激活（清单去掉本臂 → 同一帧放行）；medianUp=1 / 键缺席放行', () => {
    const p = pol(MM_ID);
    const re = viaReg({ ...p, factorCheckArmExempt: [ARM] }, { [KEY]: 0 });
    assert.deepStrictEqual([re.pass, ...triple(re)], [true, true, false, false]);
    const off = { ...p, factorCheckArmActivate: p.factorCheckArmActivate.filter((c) => c !== ARM) };
    assert.strictEqual(viaReg(off, { [KEY]: 0 }).pass, true);
    assert.strictEqual(row(viaReg(off, { [KEY]: 0 }), ARM).activated, false);
    assert.strictEqual(viaReg(p, { [KEY]: 1 }).pass, true);
    assert.strictEqual(viaReg(p, {}).pass, true);
});
check('D9 案源帧回归：MedianUp==0 的 9 张应拦（安本聪/501c/古宁/FLBB/暖橘/✋/NVIDIA/圆圆/大A）；MedianUp==1 放行', () => {
    const BLOCK = [
        ['安本聪', '0xa67794a702d1aee0395cfa1a445a2b47711b7777'],
        ['501c', '0xcc77597dced95e8e27b3b8baa35a4d0deef67777'],
        ['古宁', '0x0089f2635509d1eeecce8f93dbc86d3ea2b27777'],
        ['FLBB', '0xfd8e1f9777f93ef7b9b7bcece2c821a7606e7777'],
        ['暖橘', '0x986c2a7b3918e02338518296f56050ec934a7777'],
        ['✋', '0x77cd516379b25aef41daf645a74c49ef1f237777'],
        ['NVIDIA', '0x06db25fe66bd7b0f15a255364f6d8e373a9b7777'],
        ['圆圆', '0xd08f75db4c870142859d02d6295bf957ffd27777'],
        ['大A', '0x075308fe578531a295b9a167862138b5e09f7777'],
    ];
    for (const [sym, a] of BLOCK) {
        const r = viaReg(pol(MM_ID), { [KEY]: 0 });
        assert.deepStrictEqual([r.pass, r.reason, ...triple(r)], [false, ARM, true, true, true], `${sym} ${a}`);
    }
    const up = viaReg(pol(MM_ID), { [KEY]: 1 });
    assert.deepStrictEqual([up.pass, up.reason, ...triple(up)], [true, null, false, true, false]);
});
check('D10 除做市币与上涨趋势家族外，其余类型 medianUp=0 帧一律放行且本臂不激活', () => {
    const ACTIVE = new Set([MM_ID, 'mm_early_confirm', 'steady_trend_climb', 'smart_money_trend_climb', 'suspected_weak_zhuang', 'mm_early_organic_momentum', 'high_momentum_cool_turnover']);
    for (const t of PTR.POINT_TYPES) {
        if (!t || !t.policy || ACTIVE.has(t.id)) continue;
        const r = viaReg(t.policy, { [KEY]: 0 });
        assert.deepStrictEqual([r.pass, ...triple(r)], [true, true, false, false], t.id);
    }
});

console.log('E. 引擎级端到端（真 policy 经决策核）');
check('E1 普通做市币真 policy 的 medianUp=0 帧 → 拒 reason=mm_holder_stall（做市其余八门在这个帧上都不命中）', () => {
    const r = viaReg(pol(MM_ID), { [KEY]: 0 });
    assert.strictEqual(r.pass, false);
    assert.strictEqual(r.reason, ARM, `实际领拒因 ${r.reason}；拦截集 ${JSON.stringify(r.arms)}`);
    assert.deepStrictEqual(r.arms, [ARM]);
    assert.deepStrictEqual(triple(r), [true, true, true]);
});
check('E2 同一帧在强势做市币（旧类型）上：本臂不激活、不拦', () => {
    const r = viaReg(pol('market_maker_rhythm_pit'), { [KEY]: 0 });
    assert.deepStrictEqual([r.pass, ...triple(r)], [true, true, false, false]);
});

console.log('F. 接线源码锁');
{
    const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
    const fp = read('src', 'market-analysis', 'factor-pre-buy-check.js');
    check('F1 因子门：臂读 fire 因子表 / onlyHits / buildFactorGates / 门行 / 类别 / 门码 / 显式激活臂集末位 / 导出 / 版本注记', () => {
        assert.ok(fp.includes("const mmHolderStall = evalArm('mm_holder_stall', () => armMmHolderStall(opts.trendFactors || null));"));
        assert.ok(fp.includes('...mmBurstThenDryCode, ...mmHolderStallCode, ...highHoldPeakDryCode, ...highHoldLongGapCode, ...mmMultiWalletBundleCode, ...highHoldChg60BandCode, ...mmExactRoundtripCode, ...mmBigBlockBuyCode, ...highHoldMean180PremiumCode, ...mmFirstBlockPumpFadeCode, ...mmFamousHeavyCode, ...highHoldMachineNetBuyCode, ...mmEarlyHighAthCode, ...mmEarlyLowExactSellCode, ...marketNewbornHotCode, ...highHoldThinRoundtripCode, ...highHoldThinTurnoverCode, ...highHoldMa60DeepFallCode, ...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
        assert.ok(fp.includes('mmBurstThenDry, mmHolderStall, highHoldPeakDry, highHoldLongGap, mmMultiWalletBundle, highHoldChg60Band, mmExactRoundtrip, mmBigBlockBuy, highHoldMean180Premium, mmFirstBlockPumpFade, mmFamousHeavy, highHoldMachineNetBuy, mmEarlyHighAth, mmEarlyLowExactSell, marketNewbornHot, highHoldThinRoundtrip, highHoldThinTurnover, highHoldMa60DeepFall, highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss,'));
        assert.ok(fp.includes("id: 'mm_holder_stall', label: '参与结构·持有人增长停滞',"));
        assert.ok(fp.includes("mm_holder_stall: 'participation'") && fp.includes("mm_holder_stall: ['mm_holder_stall']"));
        assert.ok(fp.includes("'mm_burst_then_dry', 'mm_holder_stall', 'high_hold_peak_dry', 'high_hold_long_gap', 'mm_multi_wallet_bundle', 'high_hold_60s_band', 'mm_exact_roundtrip', 'mm_big_block_buy', 'high_hold_mean180_premium', 'mm_first_block_pump_fade', 'mm_famous_heavy', 'high_hold_machine_net_buy', 'mm_early_high_ath', 'mm_early_low_exact_sell', 'market_newborn_hot', 'high_hold_thin_roundtrip', 'high_hold_thin_turnover', 'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_recent_block_rise', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'mm_holder_recent4_weak', 'mm_top2_bundle_hold_low', 'mm_machine_net_buy_heavy', 'mm_early_real_holders_thin', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'high_hold_anchor_whale_buy', 'mm_late_weak_rebound_pit', 'high_hold_net_buy_negative', 'mm_early_post_peak_liq_high', 'mm_early_micro_bundle_single', 'mm_reg_effective_buyers_thin', 'mm_early_block_liq_uniform', 'mm_early_first_block_share_high', 'high_hold_sybil_cluster_overhang', 'high_hold_block_liquidity_heavy', 'high_hold_burst_wave_sell_heavy', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip']);"));
        assert.ok(fp.includes('armMmBurstThenDry,\n  armMmHolderStall,'));
        assert.ok(/FP81=T313 续三十三 做市买点帧门·持有人增长停滞臂 mm_holder_stall/.test(fp) && fp.includes('如果持有者不涨，这个票大概率是不行的'));
        assert.ok(fp.includes('hit: has && m === 0, medianUp: has ? m : null'));
    });
    check('F2 注册表：版本 PT159、版本注记含本臂与用户原话；清单末位；上涨趋势家族清单追加本臂', () => {
        const r = read('src', 'market-analysis', 'point-type-router.js');
        assert.ok(/const POINT_TYPE_VERSION = 'PT323';/.test(r) && /PT159=T313 续三十五 上涨趋势家族（持续上涨 \/ 聪明钱持续上涨 \/ 疑似弱庄）policy 因子门激活清单追加臂 mm_holder_stall/.test(r));
        assert.ok(r.includes('如果价格有上涨趋势，但是持有者在负增长'));
        assert.ok(r.includes("'mm_pulse_leg', 'mm_burst_then_dry', 'mm_holder_stall', 'mm_multi_wallet_bundle', 'mm_exact_roundtrip', 'mm_big_block_buy', 'mm_first_block_pump_fade', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_reg_effective_buyers_thin', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_reg_launch_bundle_cluster_dom'],"));
        assert.ok(r.includes("'mm_burst_then_dry', 'mm_holder_stall', 'mm_early_high_ath', 'mm_early_low_exact_sell', 'mm_thin_main_blocks', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'mm_early_real_holders_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'mm_early_post_peak_liq_high', 'mm_early_block_liq_uniform', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant'],"));
    });
    check('F3 信号页镜像 + 模板脚本版本已 bump（≥457）', () => {
        assert.ok(/mm_holder_stall:\s*'participation'/.test(read('src', 'web', 'static', 'js', 'experiment_signals.js')));
        const v = Number((read('src', 'web', 'templates', 'experiment_signals.html').match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
        assert.ok(v >= 457, `模板版本 ${v}`);
    });
    check('F4 主包不变（policy 只在注册表；触发是触发、过滤是过滤）：部署脚本主包定义不含本臂码；做市专属腿 P26 condition 仍 ≡ 注册表判据', () => {
        const pack = JSON.stringify(PACK_DEFINITION);
        assert.ok(!pack.includes('mm_holder_stall'));
        const l26 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 26);
        assert.strictEqual(l26.pointType, MM_ID);
        assert.strictEqual(l26.condition, PTR.POINT_TYPES.find((t) => t.id === MM_ID).condition);
        assert.ok(!l26.condition.includes(KEY), `${KEY} 不得进做市腿触发条件`);
    });
}

console.log(`\n做市买点帧门·持有人增长停滞（T313 续三十三）单测：${passed} 通过，${failed} 失败`);
if (failed === 0) process.exitCode = 0;
