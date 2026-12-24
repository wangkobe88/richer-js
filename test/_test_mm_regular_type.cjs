#!/usr/bin/env node
/**
 * T313 做市识别两版并存（PT144 落地 / PT145 补齐四条臂，2026-12-10）单测——零 DB 零网络。
 *
 * 用户裁定（2026-12-10）：「整理一下当前正在回测的策略，老的做市臂不要删除，可以给一个"强势做市币"的名字，
 * 然后再增加一个新的 普通做市币 买入臂，也就是正在迭代的新做市臂」；沿用 2026-12-08 裁定「之前的做市币识别
 * point Type 不要动，改个名字设置为不激活，然后增加一个新的，一个旧版本一个新版本」。
 *
 *   A. 注册表条目：旧=强势做市币（改名 + 不激活 + 判据不动）/ 新=普通做市币（缺省激活）/ 排位 /
 *      ★新判据 ≡ 最后一轮对拍变体 a2g80f20_sp110_b70_not10（落地的就是回测过的那一份）
 *   B. 两层同文：注册表判据 ↔ 主包专属腿（新腿 P26 追加末位、signalGate 同 P20；旧腿 P20 原样）/ preFilter 区间（红线 14）
 *   C. 类型 policy 经决策核：替换式 armed，只拦四条做市门臂（卖压偏重 / 臭名昭著钱包重仓 / 巨大购买块 / 大单钱包已出货）；
 *      常规臂只展示不拦；旧类型 policy 不变；四条臂的激活方恰为普通做市币一类
 *   D. 卖侧做市专属逻辑认两个类型：清单单一真相源 / 包内三条卖腿条件与辅助函数对锁 / 条件表达式真值表 / 门层源码锁
 *   E. 阶梯行为：缺省只认新类型 / 实验级重新启用旧类型 / 关掉新类型回落
 *   F. web 收益页短名表
 *
 * 用法：node test/_test_mm_regular_type.cjs
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const MM = require(path.join(ROOT, 'src/market-analysis/market-maker-types.js'));
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const GL = require(path.join(ROOT, 'src/trading-engine/core/gate-layer.js'));
const { PACK_DEFINITION: PACK } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
const { validatePack } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
const FourMemeFactorAggregator = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const SPTR = require(path.join(ROOT, 'src/market-analysis/sell-point-type-router.js'));

const OLD_ID = 'market_maker_rhythm_pit';
const LOW_ID = 'market_maker_low_pit';
const NEW_ID = 'market_maker_regular_pit';
const OLD = R.POINT_TYPES.find((t) => t.id === OLD_ID);
const NEW = R.POINT_TYPES.find((t) => t.id === NEW_ID);
const FOUR_ARMS = ['mm_heavy_sell_pressure', 'mm_notorious_holder', 'mm_giant_buy_block', 'mm_big_buyer_dumping'];
// PT146（T313 续十七）：激活清单追加第五条臂 mm_pure_pair_share（同块成对买入占比过高；2026-12-10 用户问「同块 ≥2 钱包一起买的占累计买额 ≥92% 这个策略，回测了吗？」）
const FIFTH = 'mm_pure_pair_share';
const FIVE_ARMS = [...FOUR_ARMS, FIFTH];
// PT147（T313 续十八）：激活清单追加两条点位形态臂 mm_fast_block_pull（区块角度拉盘过快）+ mm_pulse_leg（上涨腿一跳成形）
const SIXTH = 'mm_fast_block_pull', SEVENTH = 'mm_pulse_leg';
const SEVEN_ARMS = [...FIVE_ARMS, SIXTH, SEVENTH];
// PT151（T313 续二十七）：激活清单追加第八条臂 mm_burst_then_dry（短时突拉后流动性消减 maxBlockBuyBnb>=1.41 ∧ postPeakLiqPct<15）
const EIGHTH = 'mm_burst_then_dry';
const EIGHT_ARMS = [...SEVEN_ARMS, EIGHTH];
// PT158（T313 续三十三）：激活清单追加第九条臂 mm_holder_stall（持有人增长停滞 holderTrendMedianUp==0）
const NINTH = 'mm_holder_stall';
const NINE_ARMS = [...EIGHT_ARMS, NINTH];
// PT161（T313 续三十五）：激活清单在 mm_giant_buy_block 之后插入第十条臂 mm_double_giant_block（两个最大单块买入额之和 top2BlockBuyBnb>=2.6B）
const TENTH = 'mm_double_giant_block';
const TEN_ARMS = [...NINE_ARMS.slice(0, 3), TENTH, ...NINE_ARMS.slice(3)];
// PT175（T325）：普通做市币 policy 追加第十一条臂 mm_multi_wallet_bundle（多钱包捆绑买盘占比过高 bundle4WalletBuyerSharePct>=60；
// 仅普通做市币激活，mm_early_confirm 不激活）
const ELEVENTH = 'mm_multi_wallet_bundle';
const ELEVEN_ARMS = [...TEN_ARMS, ELEVENTH];
// PT177（T326）：普通做市币 policy 追加第十二条臂 mm_exact_roundtrip（原数买回原数卖回；仅普通做市币激活，mm_early_confirm 不激活）
const TWELFTH = 'mm_exact_roundtrip';
// PT178（T329）：普通做市币 policy 追加第十三条臂 mm_big_block_buy（单块大买单拉盘 maxBlockBuyBnb>=1.3；仅普通做市币激活，mm_early_confirm 不激活）
const THIRTEENTH = 'mm_big_block_buy';
const THIRTEEN_ARMS = [...ELEVEN_ARMS, TWELFTH, THIRTEENTH];
// PT180（T334）：普通做市币 policy 追加第十四条臂 mm_first_block_pump_fade（首块急拉后买盘衰减；仅普通做市币激活，mm_early_confirm 不激活）
const FOURTEENTH = 'mm_first_block_pump_fade';
const FOURTEEN_ARMS = [...THIRTEEN_ARMS, FOURTEENTH];
// PT181（T335）：普通做市币 + 早买确认 policy 追加第十五条臂 mm_famous_heavy（famous 买前参与过重 famousBuySharePct>=8）
const FIFTEENTH = 'mm_famous_heavy';
const FIFTEEN_ARMS = [...FOURTEEN_ARMS, FIFTEENTH];
// PT202（T357）：普通做市币 + 早买确认 policy 追加第十六条臂 mm_thin_main_blocks（前期两主买区块金额过小 top2BlockBuyBnb<=1.51）
const SIXTEENTH = 'mm_thin_main_blocks';
const SIXTEEN_ARMS = [...FIFTEEN_ARMS, SIXTEENTH];
// PT202（T358）：普通做市币 policy 追加第十七条臂 mm_tail_quiet（买点前尾窗买盘空白 tailBuyBnb6s<=0.99；仅普通做市币激活，mm_early_confirm 不激活）
const SEVENTEENTH = 'mm_tail_quiet';
const SEVENTEEN_ARMS = [...SIXTEEN_ARMS, SEVENTEENTH];
// PT225（T375）：普通做市币 policy 追加第十八条臂 mm_low_block_liquidity（低单块成交额弱庄 blockLiquidityMedBnb<=0.22，豁免 buyCountRatioPct>=73.9 ∧ bigBuyersCount>=8；仅普通做市币激活，mm_early_confirm 不激活）
const EIGHTEENTH = 'mm_low_block_liquidity';
const EIGHTEEN_ARMS = [...SEVENTEEN_ARMS, EIGHTEENTH];
// PT227（T383）：做市系四类型 policy 追加第十九条臂 mm_micro_bundle_streak（连续小额多钱包捆绑块 microBundleBlockStreak>=3）
const NINETEENTH = 'mm_micro_bundle_streak';
const NINETEEN_ARMS = [...EIGHTEEN_ARMS, NINETEENTH];
// PT235（T389）：做市系四类型 policy 追加第二十条臂 mm_uniform_buy_amount（买单额度同区间 buyAmountCoreRatio<=2.2 ∧ buyAmountCoreCount>=10）
const TWENTIETH = 'mm_uniform_buy_amount';
const TWENTY_ARMS = [...NINETEEN_ARMS, TWENTIETH];
// PT280（T394）：做市系四类型 policy 追加第二十一条臂 mm_dev_partial_sell（dev 自买仓已部分减持 devSelfBuy>=7.5 ∧ 留存比 (50%,75%]）
const TWENTY_FIRST = 'mm_dev_partial_sell';
const TWENTY_SECOND = 'mm_holder_recent4_weak';
const TWENTY_THIRD = 'mm_machine_net_buy_heavy';
const TWENTY_ONE_ARMS = [...TWENTY_ARMS, TWENTY_FIRST, TWENTY_SECOND, TWENTY_THIRD, 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_reg_effective_buyers_thin'];
// PT231（T384）：停用两臂 mm_pure_pair_share（FIFTH）与 mm_famous_heavy（FIFTEENTH）——从做市系四类型 policy 激活清单删除（代码留档休眠无激活方）
const DORMANT_ARMS = [FIFTH, FIFTEENTH];
const REGULAR_ARMS = [...TWENTY_ONE_ARMS.filter((a) => !DORMANT_ARMS.includes(a)), 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_reg_launch_bundle_cluster_dom'];

// 旧判据（T240 / T298 一线，PT137 定稿 + T304 dev 子句；T362 首块口径修正：firstBlockBuyShare<0.25 → firstBlockBuyAmountSharePct<25）
const OLD_COND = 'tokenAgeSec >= 3 AND (actTotalBnb >= 3.75 OR currentVsLaunchPct <= 100) '
    + 'AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 85 '
    + 'AND bundleBlockDensityPct >= 55 '
    + 'AND firstBlockBuyAmountSharePct < 25 '
    + 'AND tradedBlkCount >= 7 '
    + 'AND minMaxBlockSpan >= 7 '
    + 'AND bundle2WalletBnbSharePct >= 60 '
    + 'AND launchBundleClusterSharePct <= 40 '
    + 'AND currentVsLaunchPct >= 212 AND currentVsLaunchPct <= 600 '
    + 'AND marketBnbPerWallet10m >= 0.26 '
    + 'AND sinceLaunchTrades <= 80 AND tradedBlkCount <= 20 '
    + 'AND famousBuySharePct <= 20 AND famousHoldSharePct <= 15 '
    + 'AND (famousLifetimeBuyN >= 1 OR currentVsLaunchPct <= 100 OR (blockLiquidityMedBnb >= 0.83 AND blockLiquidityCv <= 0.72)) '
    + 'AND top1HolderSupplyPct <= 15 AND top2HolderCircPct <= 40 '
    + 'AND (devSelfBuySupplyPct IS NULL OR devSelfBuySupplyPct < 7.5 OR devHoldSupplyPct <= 0 OR devHoldSupplyPct IS NULL)';
// T409 低位做市币判据（= 原强势做市币判据只把 curVs 上界 600→100；policy 同 OLD_POLICY）
const LOW_COND = OLD_COND.replace('AND tradedBlkCount >= 7 ', 'AND tradedBlkCount >= 8 ').replace('AND minMaxBlockSpan >= 7 ', 'AND minMaxBlockSpan >= 8 ').replace('currentVsLaunchPct >= 212 AND currentVsLaunchPct <= 600', 'currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 100').replace(' AND marketBnbPerWallet10m >= 0.26', '').replace(' OR (blockLiquidityMedBnb >= 0.83 AND blockLiquidityCv <= 0.72)', '');
// 新判据（= 对拍变体 a2g80f20_sp110_b70_not10 逐字）
const NEW_COND = 'tokenAgeSec >= 3 AND actTotalBnb >= 2.5 '
    + 'AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 '
    + 'AND bundle2WalletBnbSharePct >= 60 '
    + 'AND firstBlockBuySupplyPct < 25 '
    + 'AND launchBundleClusterSharePct <= 40 '
    + 'AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 '
    + 'AND tradedBlkCount >= 8 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 8';
const NEW_POLICY = {
    factorCheckArms: 'skip',
    factorCheckArmActivate: REGULAR_ARMS,
    actFront: 'pass',
    cheatCheck: 'skip',
    buyPoint: 'stuffingOnly',
};
// PT183（T336）：早买确认 policy 追加早买专属臂 mm_early_high_ath（athVsFloorPct>=150；普通做市币不含）
const EARLY_ONLY_ARM = 'mm_early_high_ath';
// PT188（T337）：早买确认 policy 追加早买专属臂 mm_early_low_exact_sell（exactRoundTripSellSharePct<20；普通做市币不含）
const EARLY_ONLY_ARM2 = 'mm_early_low_exact_sell';
// PT190（T341 续二）：mm_pulse_leg 仅普通做市币激活，早买确认 policy 不含它
const EARLY_POLICY = { ...NEW_POLICY, factorCheckArmActivate: ['confirm_age_stale', ...TEN_ARMS.filter((a) => a !== SEVENTH && a !== FIFTH), EARLY_ONLY_ARM, EARLY_ONLY_ARM2, SIXTEENTH, NINETEENTH, TWENTIETH, TWENTY_FIRST, 'mm_no_buyer_after_first_wave', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'mm_early_real_holders_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'mm_early_post_peak_liq_high', 'mm_early_block_liq_uniform', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant'] };
const OLD_POLICY = { factorCheckArms: 'skip', factorCheckArmActivate: ['mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_thin_main_blocks', 'mm_small_bundle_share_high', 'mm_early_huge_block_buy'], actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' };
const OLD_LABEL = '强势做市币-每块有交易-机械阶梯拉盘-中途深砸次低价坑-闪电毕业暴拉币';
const NEW_LABEL = '普通做市币-每块有交易-同块钱包成对买入-台阶式拉盘-中途回调次低价坑';

let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; console.log('  ✓', name); }
    catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

// ── 因子门干净快照（各常规臂都不命中；_test_mm_notorious_holder_arm 同款）──
function cleanSnapshot() {
    return {
        ticks: 40, anchorTickCount: 40, ageSec: 25,
        totalVolumeBnb: 12, totalBuyBnb: 8, totalSellBnb: 4, uniqueWallets: 25,
        derived: {
            pvp: { reason: null, bigBuyers: 5, retailOnly: false },
            activity: { level: 'high', branch: 'high_alive' },
            tail: { reason: null, branch: 'ok' },
            famous: { reason: null, branch: 'none' },
            launch: { dom: 10 },
            win60: { buys: 20, sells: 5, buyBnb: 5, sellBnb: 1 },
            win30: { buys: 12, sells: 3, buyBnb: 3, sellBnb: 0.5 },
            win120: { buys: 30, sells: 8, buyBnb: 7, sellBnb: 1.5, tpm: 30 },
        },
    };
}
/** 引擎 _gateLayerEvaluate 给因子门的入参（按 fp 模式分派 armAllow / armAdd——逐条镜像） */
const engineFpOpts = (act, tf) => ({
    ...(act.fp === 'cheatOnly' ? { armClass: 'cheat' } : {}),
    ...(act.fp !== 'skip' && act.fpExempt.length ? { armExempt: act.fpExempt } : {}),
    ...(act.fp === 'skip' && act.fpActiveArms.length ? { armAllow: act.fpActiveArms } : {}),
    ...(act.fp !== 'skip' && act.fpActiveArms.length ? { armAdd: act.fpActiveArms } : {}),
    ...(tf ? { trendFactors: tf } : {}),
});
const triple = (r, id) => { const row = r.gates.find((g) => g.id === id); return [row.hit, row.activated, row.blocked]; };
const AF_RAW = { status: 'assessed', path: 'mid_full', act: 'mid', sbw: 'none', arm: null };
const CHEAT_RAW = { status: 'analyzed', grade: 'healthy', reasons: [], levels: { stallBurstWave: null }, model: 'factor@CF1' };
const BP_RAW = { status: 'assessed', assessment: { bucket: 'neutral', prob: null, rule: 'policy_stuffing_only' }, dimensions: null, anchors: null, model: 'BPF3', usage: null, stuffingEqWallets: 0 };
/** 注册表真 policy 经决策核（prep = 干净快照 + 给定 trendFactors） */
const decideReal = (typeId, tf, snap) => {
    const act = GL.resolveGateActivation(R.POINT_TYPES.find((t) => t.id === typeId).policy);
    const snapshot = snap || cleanSnapshot();
    const fp = { status: 'assessed', ...FP.evaluateFactorPreBuy(snapshot, engineFpOpts(act, tf)) };
    const prep = { ok: true, token: '0x' + 'ab'.repeat(20), snapshot, pull: { anchorTickCount: 40, capped: false, partial: false }, meta: {} };
    return { act, fp, dec: GL.decideGateLayer({ activation: act, prep, fp, af: AF_RAW, cheat: CHEAT_RAW, bp: BP_RAW }) };
};

// ══════════════════════════════════════════════════════════════════════════════════
console.log(`A. 注册表条目（版本 ${R.POINT_TYPE_VERSION}）`);
check('A1 旧类型「强势做市币」：id 不变、active:true（T362 重新激活）、label、判据（T362 首块口径）与 policy', () => {
    assert.ok(OLD, '旧类型缺失');
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
    assert.strictEqual(OLD.active, true);
    assert.strictEqual(OLD.label, OLD_LABEL);
    assert.strictEqual(OLD.condition, OLD_COND);
    assert.deepStrictEqual(OLD.policy, OLD_POLICY);
    assert.deepStrictEqual(OLD.policy.factorCheckArmActivate, ['mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_thin_main_blocks', 'mm_small_bundle_share_high', 'mm_early_huge_block_buy'], 'T372 无空块率臂 + T383 连续小额捆绑块臂 + T389 买单额度同区间 + T394 dev 部分减持 + T399 前期主买波次超小额多钱包捆绑 + PT334 末位巨块臂');
});
check('A2 新类型「普通做市币」：id / active:true / label / 判据 / policy（skip + 显式激活十一条臂）逐字', () => {
    assert.ok(NEW, '新类型缺失');
    assert.strictEqual(NEW.active, true);
    assert.strictEqual(NEW.label, NEW_LABEL);
    assert.strictEqual(NEW.condition, NEW_COND);
    assert.deepStrictEqual(NEW.policy, NEW_POLICY);
});
check('A3 ★排位：新类型紧随旧类型之后（持续上涨 → 旧做市 → 新做市 → 未火低活）；缺省有效阶梯里新类型的位置 = 旧类型原来的位置；normal 仍末位', () => {
    const ids = R.POINT_TYPES.map((t) => t.id);
    assert.strictEqual(ids.indexOf(LOW_ID), ids.indexOf(OLD_ID) + 1, 'T409 低位做市币紧随强势做市币');
    assert.strictEqual(ids.indexOf('mm_early_organic_momentum'), ids.indexOf(LOW_ID) + 1, 'T429 新类型 A 紧随低位做市币');
    assert.strictEqual(ids.indexOf('high_momentum_cool_turnover'), ids.indexOf('mm_early_organic_momentum') + 1, 'T429 新类型 B 紧随 A');
    assert.strictEqual(ids.indexOf('mm_early_organic_absorption'), ids.indexOf('high_momentum_cool_turnover') + 1, '新类型 mm_early_organic_absorption 插在 HMCT 之后');
    assert.strictEqual(ids.indexOf(NEW_ID), ids.indexOf('high_momentum_cool_turnover') + 2, '普通做市币紧随新类型');
    assert.strictEqual(ids[ids.indexOf(OLD_ID) - 1], 'steady_trend_climb');
    assert.strictEqual(ids[ids.indexOf(NEW_ID) + 1], 'mm_early_sellpoint_block', 'P-20261222-0625 卖点早买插在普通做市币之后、早买待确认之前');
    assert.strictEqual(ids[ids.indexOf('mm_early_sellpoint_block') + 1], 'mm_early_sellpoint_famous', 'Round0d 卖点派发插在卖点早买紧后');
    assert.strictEqual(ids[ids.indexOf('mm_early_sellpoint_famous') + 1], 'mm_early_sellpoint_peakcap', 'Round0e 卖点峰限插在卖点派发紧后');
    assert.strictEqual(ids[ids.indexOf('mm_early_sellpoint_peakcap') + 1], 'mm_early_sellpoint_effective_buy', 'Round0f 卖点买额插在卖点峰限后');
    assert.strictEqual(ids[ids.indexOf('mm_early_sellpoint_effective_buy') + 1], 'mm_early_absorption_rebound', 'Round0f 做市承接插在卖点买额后');
    assert.strictEqual(ids[ids.indexOf('mm_early_absorption_rebound') + 1], 'mm_early_sellpoint', 'Round0g 卖点精选插在做市承接后');
    assert.strictEqual(ids[ids.indexOf('mm_early_sellpoint') + 1], 'mm_early_confirm', '卖点精选紧邻早买待确认之前');
    assert.strictEqual(ids[ids.indexOf('mm_early_confirm') + 1], 'late_pit_shakeout_reclaim', 'T387 方案A 洗盘后收复紧随早买待确认之后');
    assert.strictEqual(ids[ids.indexOf('late_pit_shakeout_reclaim') + 1], 'market_maker_late_pit', 'T363 后段做市紧随其后');
    assert.strictEqual(ids[ids.indexOf('market_maker_late_pit') + 1], 'unfired_low_activity');
    const eff = R.POINT_TYPES.filter((t) => t.active !== false).map((t) => t.id);
    assert.ok(eff.includes(OLD_ID), 'T362 起缺省有效阶梯里有旧做市类型（强势做市币）');
    assert.strictEqual(eff[0], OLD_ID, 'PT280 停用 downtrend_recovery_reentry / stall_recovery_reentry 后，缺省有效阶梯首位=强势做市币');
    assert.strictEqual(eff[eff.indexOf(OLD_ID) + 1], 'mm_early_organic_momentum', 'T435 默认激活 T429 两类型后，缺省下强势做市币其后为 mm_early_organic_momentum → high_momentum_cool_turnover → 普通做市币');
    assert.strictEqual(eff[eff.indexOf(OLD_ID) + 3], NEW_ID, 'T410 停用低位做市币 + T435 激活两类型后，普通做市币仍紧随其后');
    assert.strictEqual(eff.includes(LOW_ID), false, 'T410 起低位做市币缺省不激活');
    assert.deepStrictEqual(eff.slice(eff.indexOf(NEW_ID) + 1, eff.indexOf(NEW_ID) + 6), ['mm_early_sellpoint', 'mm_early_confirm', 'market_maker_late_pit', 'quiet_hold_low_turnover', 'epr_absorption'],
        '普通做市币之后：卖点精选 → 早买待确认 → 后段做市 → quiet_hold_low_turnover（Golden G1，active:true）→ epr_absorption（落定上线，active:true）→ early_pullback_hold_refined 等');
    assert.strictEqual(ids[ids.length - (1)], 'normal');
    assert.strictEqual(R.POINT_TYPES.length, 29); // T429 + T447 + Round0d/Round0e/Round0f/Round0g 新类型
});
check('A4 注册表自校验过 FA 真键集；新判据引用的键全在 FA 键集', () => {
    const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
    const keys = new Set(fa.getFactorKeys());
    R.assertPointTypesValid([...keys]);
    const used = [...new Set(NEW_COND.match(/[A-Za-z_][A-Za-z0-9_]*/g))].filter((k) => !['AND', 'OR', 'IS', 'NULL', 'NOT'].includes(k));
    for (const k of used) assert.ok(keys.has(k), `新判据引用的键 ${k} 不在 FA 键集`);
    assert.deepStrictEqual(used.sort(), ['actTotalBnb', 'blockGapLe1Pct16', 'bundle2WalletBnbSharePct', 'currentVsLaunchPct', 'firstBlockBuySupplyPct',
        'launchBundleClusterSharePct', 'minMaxBlockSpan', 'tokenAgeSec', 'tradedBlkCount', 'tradesPerSecSinceLaunch'].sort());
});
check('A5 ★★落地的就是最后一轮对拍的那一份：新判据与激活清单 ≡ scripts/tmp-t313-patch-registry.cjs 的变体 a2g80f20_sp110_b70_not10', () => {
    const src = read('scripts', 'tmp-t313-patch-registry.cjs');
    const a = src.indexOf('const VARIANTS = {');
    const b = src.indexOf('\n};', a) + 3;
    assert.ok(a > 0 && b > a, '补丁脚本里找不到 VARIANTS');
    const VARIANTS = new Function('return (' + src.slice(a + 'const VARIANTS = '.length, b).replace(/;\s*$/, '') + ')')();
    const v = VARIANTS.a2g80f20_sp110_b70_not10;
    assert.ok(v && typeof v === 'object', '变体缺失');
    assert.strictEqual(NEW.condition, v.condition.replace('firstBlockBuySupplyPct < 20', 'firstBlockBuySupplyPct < 25').replace('currentVsLaunchPct <= 600', 'currentVsLaunchPct <= 300'), '新判据 = 对拍变体 + T376 首块占比放宽 20→25 + T385 curVs 上界收紧 600→300');
    assert.deepStrictEqual(NEW.policy.factorCheckArmActivate.slice(0, 2), v.activateArms, '激活清单前两条 ≠ 对拍变体（卖压偏重 / 臭名昭著钱包重仓）');
    assert.deepStrictEqual(NEW.policy.factorCheckArmActivate.slice(2, 4), ['mm_giant_buy_block', TENTH], '落库计划补齐的另两条臂 + PT161 插在巨大购买块之后的第十条臂');
    assert.deepStrictEqual(NEW.policy.factorCheckArmActivate.slice(4, 5), ['mm_big_buyer_dumping'], '落库计划第四条臂');
    assert.ok(!NEW.policy.factorCheckArmActivate.includes(FIFTH), 'T384 停用：PT146 第五条臂 mm_pure_pair_share 已从激活清单删除（休眠留档）');
    assert.deepStrictEqual(NEW.policy.factorCheckArmActivate.slice(5, 7), [SIXTH, SEVENTH], 'PT147 追加的两条点位形态臂');
    assert.deepStrictEqual(NEW.policy.factorCheckArmActivate.slice(7), [EIGHTH, NINTH, ELEVENTH, TWELFTH, THIRTEENTH, FOURTEENTH, SIXTEENTH, SEVENTEENTH, EIGHTEENTH, NINETEENTH, TWENTIETH, TWENTY_FIRST, TWENTY_SECOND, TWENTY_THIRD, 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_reg_effective_buyers_thin', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_reg_launch_bundle_cluster_dom'], 'PT151 / PT158 / PT175 / PT177 / PT178 / PT180 / PT202 / T358 / T375 / T383 / T389 / T394 + P-20261222-0400 reg-launch-bundle 追加臂（T335 FIFTEENTH 已被 T384 停用）');
});

// ══════════════════════════════════════════════════════════════════════════════════
console.log('B. 两层同文（注册表判据 ↔ 主包专属腿）');
const byPrio = (n) => PACK.buyLegs.find((l) => l.priority === n);
const L26 = byPrio(26);
const L20 = byPrio(20);
check('B1 ★新腿 P26：绑定新类型、condition ≡ 注册表新判据、首买腿 / 不限次 / 4 卡、signalGate 同 P20（T317 起追加 P27 高点站住、T319 续二起追加 P29 早买待确认；T315/T321 三条休眠腿已删）', () => {
    assert.ok(L26, '缺 P26');
    assert.strictEqual(PACK.buyLegs.length, 22);
    assert.strictEqual(PACK.buyLegs[3], L26, 'T371 后买腿数组：P20(0)/P22(1)/P23(2)/P26(3)/P27(4)/P29(5)/P31(6)/P32(7)/P21低位(8)/T429 P24(9)/P25(10)/P33(11)/P34(12)/P28(13)/Round0d P35(14)/Round0e P36(15)/P37(16)');
    assert.strictEqual(L26.action, 'buy');
    assert.strictEqual(L26.pointType, NEW_ID);
    assert.strictEqual(L26.condition, NEW.condition);
    assert.strictEqual(L26.buyPhase, 'first');
    assert.strictEqual(L26.maxExecutions, null);
    assert.strictEqual(L26.cards, 4);
    assert.deepStrictEqual(L26.signalGate, { maxTriggers: 3, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 3 });
    assert.deepStrictEqual(L26.signalGate, L20.signalGate, 'signalGate 与旧做市腿相同（对拍包就是只换 P20 判据得来的）');
});
check('B2 ★旧腿 P20 原样：绑定旧类型、condition ≡ 注册表旧判据（T409 起 curVs 下界 238.92）', () => {
    assert.strictEqual(L20.priority, 20);
    assert.strictEqual(L20.pointType, OLD_ID);
    assert.strictEqual(L20.condition, OLD.condition);
});
check('B2b T409 低位做市腿 P21：追加数组末位、绑定 market_maker_low_pit、condition ≡ 注册表低位判据、policy 同强势做市币', () => {
    const L21 = byPrio(21);
    assert.ok(L21, '缺 P21');
    assert.strictEqual(PACK.buyLegs[8], L21, 'P21 追加买腿数组末位（既有位置 id 零漂移）');
    assert.strictEqual(L21.pointType, LOW_ID);
    const LOW = R.POINT_TYPES.find((t) => t.id === LOW_ID);
    assert.ok(LOW && LOW.active === false, 'T410 起低位做市币 active:false 留档');
    assert.strictEqual(L21.condition, LOW.condition);
    assert.strictEqual(LOW.condition, LOW_COND);
    // PT334：快出内盘臂末位追加 mm_early_huge_block_buy；低位臂（非目标）保持六臂不动
    assert.deepStrictEqual(LOW.policy, { ...OLD_POLICY, factorCheckArmActivate: OLD_POLICY.factorCheckArmActivate.filter((a) => a !== 'mm_early_huge_block_buy') });
    assert.strictEqual(LOW.policy.factorCheckArmActivate.length, 6);
    assert.ok(!LOW.policy.factorCheckArmActivate.includes('mm_early_huge_block_buy'));
    assert.strictEqual(L21.buyPhase, 'first');
    assert.strictEqual(L21.maxExecutions, null);
    assert.strictEqual(L21.cards, 4);
    assert.deepStrictEqual(L21.signalGate, L20.signalGate);
});
check('B3 主包校验通过；腿↔类型绑定清单含 P20↔旧类型与 P26↔新类型；做市类型绑定腿清单（13 类）含 P41 mm_early_organic_absorption', () => {
    assert.strictEqual(validatePack(PACK).valid, true);
    const bind = R.assertLegPointTypeBindings(PACK.buyLegs, true);
    assert.ok(bind.some((b) => b.priority === 20 && b.pointType === OLD_ID));
    assert.ok(bind.some((b) => b.priority === 26 && b.pointType === NEW_ID && b.index === 3));
    assert.deepStrictEqual(bind.filter((b) => MM.isMarketMakerBuyType(b.pointType)).map((b) => b.priority), [20, 26, 29, 31, 24, 25, 28, 35, 36, 38, 39, 40, 41], '做市类型清单（13 类）：移出 P32/P21，纳入 P24/P25/P28/P35/P36/P38/P39/P40 + P41 mm_early_organic_absorption（未激活）');
});
check('B4 ★preFilter 票龄区间（红线 14）：新腿与旧腿同为下界 3 秒、无上界——旧腿随类型停用后并集下界不抬回 15 秒', () => {
    assert.deepStrictEqual(ConditionEvaluator.extractBuyRangeFromCondition(L26.condition), { minAgeMinutes: 0.05 });
    assert.deepStrictEqual(ConditionEvaluator.extractBuyRangeFromCondition(L20.condition), { minAgeMinutes: 0.05 });
    const firstRegDefault = PACK.buyLegs.filter((l) => l.buyPhase === 'first');
    assert.ok(firstRegDefault.some((l) => l.priority === 26));
    assert.strictEqual(Math.min(...firstRegDefault.map((l) => ConditionEvaluator.extractBuyRangeFromCondition(l.condition)).filter(Boolean).map((r) => r.minAgeMinutes ?? -Infinity)), 0.05);
});

// ══════════════════════════════════════════════════════════════════════════════════
console.log('C. 类型 policy 经决策核');
check('C1 新类型激活态：FP 整门直通 + 显式激活十一条臂（落库计划四条 + PT146 第五条 + PT147 两条点位形态臂 + PT151 短时突拉后流动性消减臂 + PT158 持有人增长停滞臂 + PT161 双大捆绑块臂 + PT175 多钱包捆绑买盘占比臂）/ AF 直通 / cheat 跳过 / BP 只留塞单门', () => {
    const act = GL.resolveGateActivation(NEW.policy);
    assert.deepStrictEqual([act.fp, act.fpActiveArms, act.af, act.cheat, act.bp], ['skip', REGULAR_ARMS, 'pass', 'skip', 'stuffingOnly']);
    assert.deepStrictEqual(act.fpExempt, []);
});
check('C2 ★卖压偏重命中 → 门层拒 factor_gate_mm_heavy_sell_pressure；买点价 ≤110% 豁免放行', () => {
    const hit = decideReal(NEW_ID, { blkNetBuyRatioPct: -20, currentVsLaunchPct: 150, notoriousWalletCircPct: 0 });
    assert.deepStrictEqual([hit.dec.pass, hit.dec.primary, hit.dec.reason], [false, { gate: 'fp', code: 'factor_gate_mm_heavy_sell_pressure' }, '因子门拒买（mm_heavy_sell_pressure）']);
    assert.deepStrictEqual(triple(hit.dec.sections.factorCheck, 'mm_heavy_sell_pressure'), [true, true, true]);
    assert.strictEqual(hit.dec.statusUpdate.message, '因子门拒买: mm_heavy_sell_pressure');
    const low = decideReal(NEW_ID, { blkNetBuyRatioPct: -20, currentVsLaunchPct: 100, notoriousWalletCircPct: 0 });
    assert.deepStrictEqual([low.dec.pass, low.dec.primary.code], [false, 'factor_gate_mm_reg_blk_net_buy_weak'], 'T432 P3：低价 ≤110% 由新臂 mm_reg_blk_net_buy_weak 拦');
    assert.deepStrictEqual(triple(low.dec.sections.factorCheck, 'mm_reg_blk_net_buy_weak'), [true, true, true]);
});
check('C3 ★臭名昭著钱包重仓命中 → 门层拒 factor_gate_mm_notorious_holder', () => {
    const hit = decideReal(NEW_ID, { tradesNetBuyRatioLongWin: 90, currentVsLaunchPct: 150, notoriousWalletCircPct: 15, notoriousWalletSupplyPct: 10 });
    assert.deepStrictEqual([hit.dec.pass, hit.dec.primary.code], [false, 'factor_gate_mm_notorious_holder']);
    assert.deepStrictEqual(triple(hit.dec.sections.factorCheck, 'mm_notorious_holder'), [true, true, true]);
});
check('C3b ★巨大购买块命中 → 门层拒 factor_gate_mm_giant_buy_block（PT145 补齐；本臂没做过引擎对拍）', () => {
    const hit = decideReal(NEW_ID, { tradesNetBuyRatioLongWin: 90, currentVsLaunchPct: 150, notoriousWalletCircPct: 0, maxBlockBuyBnb: 3.2 });
    assert.deepStrictEqual([hit.dec.pass, hit.dec.primary.code], [false, 'factor_gate_mm_giant_buy_block']);
    assert.deepStrictEqual(triple(hit.dec.sections.factorCheck, 'mm_giant_buy_block'), [true, true, true]);
    const low = decideReal(NEW_ID, { tradesNetBuyRatioLongWin: 90, currentVsLaunchPct: 150, notoriousWalletCircPct: 0, maxBlockBuyBnb: 1.29 });
    assert.deepStrictEqual([low.dec.pass, low.dec.primary], [true, null], '单块买额 <1.3 B 不拦');
    const mid = decideReal(NEW_ID, { tradesNetBuyRatioLongWin: 90, currentVsLaunchPct: 150, notoriousWalletCircPct: 0, maxBlockBuyBnb: 2.99 });
    assert.deepStrictEqual([mid.dec.pass, mid.dec.primary.code], [false, 'factor_gate_mm_big_block_buy'], '1.3~3 B 由 T329 臂拦');
});
check('C3c ★大单钱包已出货命中 → 门层拒 factor_gate_mm_big_buyer_dumping（PT145 补齐）', () => {
    const hit = decideReal(NEW_ID, { tradesNetBuyRatioLongWin: 90, currentVsLaunchPct: 150, notoriousWalletCircPct: 0, dumpingBuyerMaxBuyBnb: 1.6, dumpingBuyerLastSellSec: 3 });
    assert.deepStrictEqual([hit.dec.pass, hit.dec.primary.code], [false, 'factor_gate_mm_big_buyer_dumping']);
    assert.deepStrictEqual(triple(hit.dec.sections.factorCheck, 'mm_big_buyer_dumping'), [true, true, true]);
    const stopped = decideReal(NEW_ID, { tradesNetBuyRatioLongWin: 90, currentVsLaunchPct: 150, notoriousWalletCircPct: 0, dumpingBuyerMaxBuyBnb: 1.6, dumpingBuyerLastSellSec: 30 });
    assert.deepStrictEqual([stopped.dec.pass, stopped.dec.primary], [true, null], '最近一笔卖出距今 >10s（已停手）不拦');
});
check('C3c ★T384：同块成对买入占比过高臂已停用（休眠留档）→ 命中只展示不拦；全注册表无任何类型激活该臂', () => {
    const tf = { tradesNetBuyRatioLongWin: 90, currentVsLaunchPct: 150, notoriousWalletCircPct: 0, maxBlockBuyBnb: 1, dumpingBuyerLastSellSec: 500, bundle2WalletBnbSharePct: 95.45 };
    const hit = decideReal(NEW_ID, tf);
    assert.deepStrictEqual([hit.dec.pass, hit.dec.primary], [true, null], 'T384 停用后普通做市币不再被本臂拦');
    assert.ok(!hit.dec.sections.factorCheck.gates.some((r) => r.id === FIFTH), 'T447 未激活臂不计算不落门行（只出现在未裁剪直调 FP 门行）');
    assert.deepStrictEqual(R.POINT_TYPES.filter((t) => ((t.policy && t.policy.factorCheckArmActivate) || []).includes(FIFTH)).map((t) => t.id), [], '全注册表无激活方');
    const steady = R.POINT_TYPES.find((t) => t.id === 'steady_trend_climb').policy;
    const fp = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: tf, armAllow: steady.factorCheckArmActivate });
    assert.deepStrictEqual(triple(fp, FIFTH), [true, false, false]);
});
check('C3d ★区块角度拉盘过快命中 → 门层拒 factor_gate_mm_fast_block_pull（PT147；链序在同块成对占比臂之后）；49.99 → 过', () => {
    const base = { tradesNetBuyRatioLongWin: 90, currentVsLaunchPct: 150, notoriousWalletCircPct: 0, maxBlockBuyBnb: 1, dumpingBuyerLastSellSec: 500, bundle2WalletBnbSharePct: 61.19 };
    const hit = decideReal(NEW_ID, { ...base, tradedBlkChg10Pct: 124.46 });
    assert.deepStrictEqual([hit.dec.pass, hit.dec.primary, hit.dec.reason], [false, { gate: 'fp', code: 'factor_gate_mm_fast_block_pull' }, '因子门拒买（mm_fast_block_pull）']);
    assert.deepStrictEqual(triple(hit.dec.sections.factorCheck, SIXTH), [true, true, true]);
    const ok = decideReal(NEW_ID, { ...base, tradedBlkChg10Pct: 49.99 });
    assert.deepStrictEqual([ok.dec.pass, ok.dec.primary], [true, null]);
    assert.deepStrictEqual(triple(ok.dec.sections.factorCheck, SIXTH), [false, true, false]);
    // 键缺席（不足 11 个有交易块）= 缺证据不拦
    assert.deepStrictEqual([decideReal(NEW_ID, base).dec.pass, decideReal(NEW_ID, { ...base, tradedBlkChg10Pct: null }).dec.pass], [true, true]);
});
check('C3e ★上涨腿一跳成形命中 → 门层拒 factor_gate_mm_pulse_leg（PT147；末位）；97.99 → 过', () => {
    const base = { tradesNetBuyRatioLongWin: 90, currentVsLaunchPct: 150, notoriousWalletCircPct: 0, maxBlockBuyBnb: 1, dumpingBuyerLastSellSec: 500, bundle2WalletBnbSharePct: 61.19 };
    const hit = decideReal(NEW_ID, { ...base, riseConcentrationPct: 100 });
    assert.deepStrictEqual([hit.dec.pass, hit.dec.primary, hit.dec.reason], [false, { gate: 'fp', code: 'factor_gate_mm_pulse_leg' }, '因子门拒买（mm_pulse_leg）']);
    assert.deepStrictEqual(triple(hit.dec.sections.factorCheck, SEVENTH), [true, true, true]);
    const ok = decideReal(NEW_ID, { ...base, riseConcentrationPct: 97.99 });
    assert.deepStrictEqual([ok.dec.pass, ok.dec.primary], [true, null]);
    // 两条同时命中：领拒因=链序在前的 mm_fast_block_pull；同块成对占比臂也命中时它领拒
    const both = decideReal(NEW_ID, { ...base, tradedBlkChg10Pct: 124.46, riseConcentrationPct: 100 });
    assert.strictEqual(both.dec.primary.code, 'factor_gate_mm_fast_block_pull');
    const cFirst = decideReal(NEW_ID, { ...base, bundle2WalletBnbSharePct: 95.45, tradedBlkChg10Pct: 124.46, riseConcentrationPct: 100 });
    assert.strictEqual(cFirst.dec.primary.code, 'factor_gate_mm_fast_block_pull', 'T384 停用成对占比臂后领拒因前移到快拉臂');
});
check('C3f ★短时突拉后流动性消减命中 → 门层拒 factor_gate_mm_burst_then_dry（PT151 第八条臂；末位；链序在上涨腿一跳成形臂之后）；只满足单块买额 → 过', () => {
    const base = { tradesNetBuyRatioLongWin: 90, currentVsLaunchPct: 150, notoriousWalletCircPct: 0, dumpingBuyerLastSellSec: 500, bundle2WalletBnbSharePct: 61.19 };
    const hit = decideReal(NEW_ID, { ...base, maxBlockBuyBnb: 2.4084, postPeakLiqPct: 3.45 });
    assert.deepStrictEqual([hit.dec.pass, hit.dec.primary, hit.dec.reason], [false, { gate: 'fp', code: 'factor_gate_mm_burst_then_dry' }, '因子门拒买（mm_burst_then_dry）']);
    assert.deepStrictEqual(triple(hit.dec.sections.factorCheck, EIGHTH), [true, true, true]);
    const ok = decideReal(NEW_ID, { ...base, maxBlockBuyBnb: 2.7, postPeakLiqPct: 20 });
    assert.deepStrictEqual([ok.dec.pass, ok.dec.primary.code], [false, 'factor_gate_mm_big_block_buy'], '本臂不命中（峰后流动性比没塌）；单块 2.7 由 T329 臂拦');
    assert.deepStrictEqual(triple(ok.dec.sections.factorCheck, EIGHTH), [false, true, false]);
});
check('C4 十一条臂都不命中 → 过；十一条臂的门行都是「激活 · 未命中」', () => {
    const ok = decideReal(NEW_ID, { tradesNetBuyRatioLongWin: 90, currentVsLaunchPct: 150, notoriousWalletCircPct: 0, maxBlockBuyBnb: 1, dumpingBuyerLastSellSec: 500, bundle2WalletBnbSharePct: 61.19, tradedBlkChg10Pct: 40, riseConcentrationPct: 60 });
    assert.deepStrictEqual([ok.dec.pass, ok.dec.primary], [true, null]);
    for (const arm of REGULAR_ARMS) assert.deepStrictEqual(triple(ok.dec.sections.factorCheck, arm), [false, true, false], arm);
});
check('C5 ★替换式 armed：常规臂命中也只展示不拦（激活臂不命中时照买）——同一张快照在常规臂链下会被拦', () => {
    // 常规臂 fam_holding_thin 命中的快照（老门 pvp 已删；激活臂都不命中）
    const snap = cleanSnapshot();
    snap.buyDerived = { famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5 } };
    snap.cheatDerived = { totalBuyBnb: 1 };
    const tf = { tradesNetBuyRatioLongWin: 90, currentVsLaunchPct: 150, notoriousWalletCircPct: 0 };
    const armed = decideReal(NEW_ID, tf, snap);
    assert.deepStrictEqual([armed.dec.pass, armed.dec.primary], [true, null], 'armed 模式只拦激活臂');
    assert.ok(!armed.dec.sections.factorCheck.gates.some((r) => r.id === 'fam_holding'), 'T447 常规臂不在 armed allow → 不计算不落门行');
    const regular = FP.evaluateFactorPreBuy(snap, { trendFactors: tf });
    assert.deepStrictEqual([regular.pass, regular.reason], [false, 'fam_holding_thin'], '对照：常规臂链下同一张快照被拦');
    assert.deepStrictEqual(triple(regular, 'fam_holding'), [true, true, true], '常规臂链下同一门行：命中·激活·拦');
});
check('C6 强势做市币 policy（T372 撤回后 + PT334 巨块臂）：armed 激活七条（含 mm_early_huge_block_buy）；常规做市门臂全部命中也不拦', () => {
    const act = GL.resolveGateActivation(OLD.policy);
    assert.deepStrictEqual([act.fp, act.fpActiveArms], ['skip', ['mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_thin_main_blocks', 'mm_small_bundle_share_high', 'mm_early_huge_block_buy']]);
    // maxBlockBuyBnb=3.2 帧带整体大额块豁免形态（med>=0.83 ∧ cv<=0.72）→ PT334 新增激活臂放行，仍只验证常规臂不拦
    const hit = decideReal(OLD_ID, { blkNetBuyRatioPct: -20, currentVsLaunchPct: 150, notoriousWalletCircPct: 15, notoriousWalletSupplyPct: 10, maxBlockBuyBnb: 3.2, dumpingBuyerMaxBuyBnb: 1.6, dumpingBuyerLastSellSec: 3, bundle2WalletBnbSharePct: 95.45, tradedBlkChg10Pct: 124.46, riseConcentrationPct: 100, blockLiquidityMedBnb: 1.2, blockLiquidityCv: 0.5 });
    assert.deepStrictEqual([hit.dec.pass, hit.dec.primary], [true, null]);
    for (const arm of [...SEVEN_ARMS, EIGHTH]) assert.ok(!hit.dec.sections.factorCheck.gates.some((r) => r.id === arm), `T447 未激活臂 ${arm} 不落门行`);
    assert.ok(hit.dec.sections.factorCheck.gates.every((r) => r.activated === true), '裁剪后门行全为激活门');
    assert.strictEqual(hit.dec.sections.factorCheck.pass, true);
});
check('C7 ★激活面：十条旧做市门臂的激活方为普通做市币 + 早买待确认（T429 新两类型保护臂另激活卖压/巨大购买块/大单钱包已出货三臂）；T325 多钱包捆绑臂仅普通做市币一类', () => {
    const activators = (arm) => R.POINT_TYPES.filter((t) => ((t.policy && t.policy.factorCheckArmActivate) || []).includes(arm)).map((t) => t.id);
    const T429 = ['mm_early_organic_momentum', 'high_momentum_cool_turnover'];
    const SP = 'mm_early_sellpoint_block';
    assert.deepStrictEqual(activators('mm_heavy_sell_pressure'), [...T429, 'mm_early_organic_absorption', NEW_ID, 'mm_early_confirm'], 'PT217 起后段做市删除卖压偏重臂 → 普通做市币 + 早买待确认 + T429 新两类型保护臂 + 新类型继承 organic 保护臂');
    assert.deepStrictEqual(activators('mm_heavy_sell_pressure'), [...T429, 'mm_early_organic_absorption', NEW_ID, 'mm_early_confirm']);
    assert.deepStrictEqual(activators('mm_notorious_holder'), [NEW_ID, 'mm_early_confirm']);
    assert.deepStrictEqual(activators('mm_giant_buy_block'), [...T429, 'mm_early_organic_absorption', NEW_ID, 'mm_early_confirm']);
    assert.deepStrictEqual(activators(TENTH), [NEW_ID, 'mm_early_confirm']);
    assert.deepStrictEqual(activators('mm_big_buyer_dumping'), [...T429, 'mm_early_organic_absorption', NEW_ID, 'mm_early_confirm']);
    assert.deepStrictEqual(activators(FIFTH), [], 'T384 停用同块成对占比臂 → 无激活方');
    assert.deepStrictEqual(activators(SIXTH), [NEW_ID, 'mm_early_confirm']);
    assert.deepStrictEqual(activators(SEVENTH), [NEW_ID], 'T341 续二 上涨腿一跳成形臂仅普通做市币激活（早买待确认不激活）');
    assert.deepStrictEqual(activators(EIGHTH), [NEW_ID, 'mm_early_confirm']);
    assert.deepStrictEqual(R.POINT_TYPES.find((t) => t.id === SP).policy, { factorCheckArms: 'skip', factorCheckArmActivate: [], actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' }, 'PT322 卖点早买空 FP 臂诊断臂');
    assert.deepStrictEqual(activators(ELEVENTH), [NEW_ID], 'T325 多钱包捆绑买盘占比臂仅普通做市币激活（早买待确认不激活）');
    assert.deepStrictEqual(activators(FOURTEENTH), [NEW_ID], 'T334 首块急拉后买盘衰减臂仅普通做市币激活（早买待确认不激活）');
    assert.deepStrictEqual(activators(FIFTEENTH), [], 'T384 停用 famous 买前参与过重臂 → 无激活方');
    assert.deepStrictEqual(activators('mm_reg_launch_bundle_cluster_dom'), [NEW_ID], 'P-20261222-0400 首买簇独占早期买盘臂仅普通做市币激活');
    assert.deepStrictEqual(NEW.policy.factorCheckArmActivate.slice(-1), ['mm_reg_launch_bundle_cluster_dom'], 'P-20261222-0400 新臂在普通做市币 policy 末位');
    for (const arm of REGULAR_ARMS) {
        assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(arm), `${arm} 须是显式激活臂`);
    }
    for (const arm of DORMANT_ARMS) assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(arm), `${arm} 休眠臂代码留档仍在显式激活臂表`);
});

// ══════════════════════════════════════════════════════════════════════════════════
console.log('D. 卖侧做市专属逻辑认三个类型');
check('D1 清单单一真相源（T440 按当前在役做市系 6 类重列：rhythm / organic / high_momentum / regular / early_confirm / late_pit；移出停用 low_pit / late_pit_shakeout_reclaim）、冻结；isMarketMakerBuyType 真值表', () => {
    assert.deepStrictEqual([...MM.MARKET_MAKER_BUY_TYPES], ['market_maker_rhythm_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover', NEW_ID, 'mm_early_confirm', 'mm_early_sellpoint_block', 'market_maker_late_pit', 'mm_early_sellpoint_famous', 'mm_early_sellpoint_peakcap', 'mm_early_sellpoint_effective_buy', 'mm_early_absorption_rebound', 'mm_early_sellpoint', 'mm_early_organic_absorption']);
    assert.ok(Object.isFrozen(MM.MARKET_MAKER_BUY_TYPES));
    for (const t of MM.MARKET_MAKER_BUY_TYPES) assert.ok(MM.isMarketMakerBuyType(t));
    for (const x of [undefined, null, '', 'normal', 'steady_trend_climb', 'Market_Maker_Regular_Pit', 'market_maker_regular_pit ', 0, {}, NEW_ID + 'x', LOW_ID, 'late_pit_shakeout_reclaim']) {
        assert.strictEqual(MM.isMarketMakerBuyType(x), false, `不应判为做市：${String(x)}`);
    }
    assert.strictEqual(MM.marketMakerBuyTypeCondition(), "boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'mm_early_organic_momentum' OR boughtByPointType == 'high_momentum_cool_turnover' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'mm_early_sellpoint_block' OR boughtByPointType == 'market_maker_late_pit' OR boughtByPointType == 'mm_early_sellpoint_famous' OR boughtByPointType == 'mm_early_sellpoint_peakcap' OR boughtByPointType == 'mm_early_sellpoint_effective_buy' OR boughtByPointType == 'mm_early_absorption_rebound' OR boughtByPointType == 'mm_early_sellpoint' OR boughtByPointType == 'mm_early_organic_absorption'");
    assert.strictEqual(MM.notMarketMakerBuyTypeCondition(), "boughtByPointType != 'market_maker_rhythm_pit' AND boughtByPointType != 'mm_early_organic_momentum' AND boughtByPointType != 'high_momentum_cool_turnover' AND boughtByPointType != 'market_maker_regular_pit' AND boughtByPointType != 'mm_early_confirm' AND boughtByPointType != 'mm_early_sellpoint_block' AND boughtByPointType != 'market_maker_late_pit' AND boughtByPointType != 'mm_early_sellpoint_famous' AND boughtByPointType != 'mm_early_sellpoint_peakcap' AND boughtByPointType != 'mm_early_sellpoint_effective_buy' AND boughtByPointType != 'mm_early_absorption_rebound' AND boughtByPointType != 'mm_early_sellpoint' AND boughtByPointType != 'mm_early_organic_absorption'");
});
check('D2 ★包内三条做市卖腿条件的字面量 ≡ 清单辅助函数生成的文本（新增做市识别器时清单一改、这里即红）', () => {
    const g = (id) => PACK.sellLegs.find((l) => l.id === id);
    assert.strictEqual(g('mmShapeBreak').condition, `(${MM.marketMakerBuyTypeCondition()}) AND blockGapLe1Pct64 < 75 AND ((marketCap >= 13.4 AND profitPercent <= -20) OR (marketCap >= 8.1 AND marketCap < 13.4 AND drawdownFromHighestSinceLastBuy <= -30) OR ((marketCap < 8.1 OR marketCap IS NULL) AND drawdownFromHighestSinceLastBuy <= -40)) AND fallLegSecAfterEntry >= 10`);
    assert.strictEqual(g('mmStopLoss'), undefined, 'T373：做市币止损腿 mmStopLoss 已从主包删除（下跌止损臂接管）');
    assert.strictEqual(g('hardStopLoss').condition, `profitPercent <= -30 AND ((${MM.notMarketMakerBuyTypeCondition()}) OR boughtByPointType IS NULL)`);
});
check('D3 卖出点位类型「做市币止损」档（SPT5 起）判据 ≡ 清单生成文本；版本 SPT8', () => {
    const tier = SPTR.SELL_POINT_TYPES.find((t) => t.id === 'market_maker_loss');
    assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
    assert.strictEqual(SPTR.sellPointTypeConditionText(tier), `(${MM.marketMakerBuyTypeCondition()}) AND profitPercent <= -25`);
    assert.ok(tier.active && SPTR.SELL_POINT_TYPES[0] === tier, '仍是首档');
});
check('D4 ★两条卖腿条件真值表：六个做市类型行为逐位相同（T440 新清单）；非做市 / 无买入类型（含移出的 low_pit / late_pit_shakeout_reclaim）不进做市腿、硬止损照兜底', () => {
    const ev = new ConditionEvaluator();
    const g = (id) => PACK.sellLegs.find((l) => l.id === id).condition;
    const mk = (bpt, pp, gap, anchor, mcap = 20, dd = null) => ({ boughtByPointType: bpt, profitPercent: pp, blockGapLe1Pct64: gap, anchorTickIsBuy: anchor, marketCap: mcap, drawdownFromHighestSinceLastBuy: dd, fallLegSecAfterEntry: 10 });
    for (const bpt of [OLD_ID, NEW_ID, 'mm_early_confirm', 'market_maker_late_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover']) {
        assert.strictEqual(ev.evaluate(g('mmShapeBreak'), mk(bpt, -25, 70, 0)), true, `${bpt} 形态破位`);
        assert.strictEqual(ev.evaluate(g('mmShapeBreak'), mk(bpt, 5, 70, 0)), false, `${bpt} 盈利不破位卖`);
        assert.strictEqual(ev.evaluate(g('mmShapeBreak'), mk(bpt, -25, 90, 0)), false, `${bpt} 节奏未破`);
        assert.strictEqual(ev.evaluate(g('hardStopLoss'), mk(bpt, -35, 90, 0)), false, `${bpt} 硬止损排除做市`);
    }
    for (const bpt of ['steady_trend_climb', 'unfired_low_activity', 'normal', null, undefined, LOW_ID, 'late_pit_shakeout_reclaim']) {
        assert.strictEqual(ev.evaluate(g('mmShapeBreak'), mk(bpt, -25, 70, 0)), false, `${bpt} 非做市不走形态破位`);
        assert.strictEqual(ev.evaluate(g('hardStopLoss'), mk(bpt, -35, 90, 0)), true, `${bpt} 硬止损照兜底`);
    }
    assert.strictEqual(ev.evaluate(g('hardStopLoss'), mk(OLD_ID, -35, 90, 0)), false);
    assert.strictEqual(ev.evaluate(g('hardStopLoss'), mk(NEW_ID, -35, 90, 0)), false);
    assert.strictEqual(ev.evaluate(g('hardStopLoss'), mk(LOW_ID, -35, 90, 0)), true, 'T440 移出清单的 low_pit 不再被硬止损排除');
    assert.strictEqual(ev.evaluate(g('hardStopLoss'), mk('late_pit_shakeout_reclaim', -35, 90, 0)), true, 'T440 移出清单的 late_pit_shakeout_reclaim 不再被硬止损排除');
    assert.strictEqual(ev.evaluate(g('hardStopLoss'), mk('mm_early_confirm', -35, 90, 0)), false);
    assert.strictEqual(ev.evaluate(g('hardStopLoss'), mk('mm_early_organic_momentum', -35, 90, 0)), false);
    assert.strictEqual(ev.evaluate(g('hardStopLoss'), mk('high_momentum_cool_turnover', -35, 90, 0)), false);
    assert.strictEqual(ev.evaluate(g('hardStopLoss'), mk('steady_trend_climb', -29, 90, 0)), false, '未到 -30');
    // T324：做市形态破位浮亏条件按卖出市值档拆三支（high_cap 及以上 profitPercent <= -20；mid_cap drawdownFromHighestSinceLastBuy <= -30；low_cap/normal <= -40）
    const mmCond = g('mmShapeBreak');
    const mmEval = (mcap, pp, dd) => ev.evaluate(mmCond, { boughtByPointType: NEW_ID, profitPercent: pp, blockGapLe1Pct64: 70, marketCap: mcap, drawdownFromHighestSinceLastBuy: dd, fallLegSecAfterEntry: 10 });
    assert.strictEqual(mmEval(13.4, -25, null), true, 'high_cap 下界 13.4：浮亏 −25 卖');
    assert.strictEqual(mmEval(20, -15, -50), false, 'high_cap：只看浮亏，浮亏不够不卖（回撤再深也不卖）');
    assert.strictEqual(mmEval(10, -30, -29.9), false, 'mid_cap：回撤 −29.9 不卖（浮亏 −30 不看）');
    assert.strictEqual(mmEval(10, -5, -30), true, 'mid_cap：回撤恰 −30 卖（不看浮亏）');
    assert.strictEqual(mmEval(8.1, null, -30), true, 'mid_cap 下界 8.1：回撤 −30 卖');
    assert.strictEqual(mmEval(8.0, -35, -39), false, 'low_cap：回撤 −39 不卖');
    assert.strictEqual(mmEval(8.0, null, -40), true, 'low_cap：回撤恰 −40 卖');
    assert.strictEqual(mmEval(5, -30, -39), false, 'normal：浮亏 −30 不再触发，回撤 −39 不够');
    assert.strictEqual(mmEval(5, null, -40), true, 'normal：回撤恰 −40 卖');
    assert.strictEqual(mmEval(null, -30, -39), false, 'marketCap null 归 normal 档：回撤 −39 不卖');
    assert.strictEqual(mmEval(null, null, -40), true, 'marketCap null 归 normal 档：回撤 −40 卖');
    assert.strictEqual(mmEval(undefined, -25, null), false, 'marketCap 缺席按 null 归 normal 且回撤缺失不卖');
    assert.strictEqual(mmEval(10, -25, null), false, 'mid_cap 回撤 null 不卖（fail-closed）');
});
check('D5 ★源码锁：两个卖出门层的做市亏损形态豁免、卖出点位类型的做市币止损档都从清单取；两个门层里不再有写死的做市类型比较', () => {
    for (const p of ['src/trading-engine/core/factor-sell-filter.js', 'src/trading-engine/core/sell-gate-layer.js']) {
        const s = read(...p.split('/'));
        assert.ok(/const mmLossBrokenExempt = isMarketMakerBuyType\(boughtPType\)/.test(s), `${p} 豁免须读清单`);
        assert.ok(!/boughtPType === 'market_maker_rhythm_pit'/.test(s), `${p} 不应再写死做市类型比较`);
        assert.ok(/require\('\.\.\/\.\.\/market-analysis\/market-maker-types'\)/.test(s), `${p} 须引清单模块`);
    }
    const sptr = read('src/market-analysis/sell-point-type-router.js');
    assert.ok(/condition: \(\) => `\(\$\{marketMakerBuyTypeCondition\(\)\}\) AND profitPercent <= -25`/.test(sptr), '做市币止损档须由清单生成');
    assert.ok(!/"boughtByPointType == 'market_maker_rhythm_pit' AND/.test(sptr), '卖出点位类型里不应再写死单个做市类型');
    assert.ok(new Set(new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} }).getFactorKeys()).has('boughtByPointType'), 'FA 仍发射 boughtByPointType');
});

// ══════════════════════════════════════════════════════════════════════════════════
console.log('E. 阶梯行为');
// 同时满足新旧两版判据的因子表（旧判据独有的键全给过线值）
const BOTH = {
    tokenAgeSec: 12, actTotalBnb: 4, tradesPerSecSinceLaunch: 2, blockGapLe1Pct16: 90,
    bundle2WalletBnbSharePct: 70, launchBundleClusterSharePct: 20, currentVsLaunchPct: 300, marketBnbPerWallet10m: 0.5, minMaxBlockSpan: 12,
    tradedBlkCount: 20, firstBlockBuySupplyPct: 10,
    bundleBlockDensityPct: 70, firstBlockBuyAmountSharePct: 15, sinceLaunchTrades: 60,
    famousBuySharePct: 5, famousHoldSharePct: 3, famousLifetimeBuyN: 1, top1HolderSupplyPct: 5, top2HolderCircPct: 10,
    devSelfBuySupplyPct: 0, devHoldSupplyPct: 0,
};
const OFF_OLD = R.effectivePointTypeActive({ [OLD_ID]: false });
const OFF_NEW = R.effectivePointTypeActive({ [NEW_ID]: false });
const OFF_OLD_LOW = R.effectivePointTypeActive({ [OLD_ID]: false, [LOW_ID]: false });
check('E1 ★缺省：同时满足两版判据 → 强势做市币先认领（T362 重新激活、排位在普通做市币之前）、带旧类型 policy 与判据快照键', () => {
    const r = R.classifyPointType(BOTH);
    assert.strictEqual(r.type, OLD_ID);
    assert.deepStrictEqual(r.policy, OLD_POLICY);
    assert.strictEqual(r.version, 'PT334');
    assert.strictEqual(r.label, OLD_LABEL);
    assert.deepStrictEqual(Object.keys(r.snapshot).sort(), ['actTotalBnb', 'blockGapLe1Pct16', 'bundle2WalletBnbSharePct', 'bundleBlockDensityPct',
        'currentVsLaunchPct', 'devHoldSupplyPct', 'devSelfBuySupplyPct', 'famousBuySharePct', 'famousHoldSharePct', 'famousLifetimeBuyN',
        'firstBlockBuyAmountSharePct', 'launchBundleClusterSharePct', 'marketBnbPerWallet10m', 'minMaxBlockSpan', 'sinceLaunchTrades', 'tokenAgeSec', 'top1HolderSupplyPct',
        'top2HolderCircPct', 'tradedBlkCount', 'tradesPerSecSinceLaunch'].sort());
});
check('E2 实验级停用强势做市币：同时满足两版 → 归普通做市币、带新类型 policy 与快照键（T362 起缺省是旧类型先认领）', () => {
    const r = R.classifyPointType(BOTH, OFF_OLD);
    assert.strictEqual(r.type, NEW_ID);
    assert.deepStrictEqual(r.policy, NEW_POLICY);
    assert.strictEqual(r.version, 'PT334');
    assert.strictEqual(r.label, NEW_LABEL);
    assert.deepStrictEqual(Object.keys(r.snapshot).sort(), ['actTotalBnb', 'blockGapLe1Pct16', 'bundle2WalletBnbSharePct', 'currentVsLaunchPct', 'firstBlockBuySupplyPct',
        'launchBundleClusterSharePct', 'minMaxBlockSpan', 'tokenAgeSec', 'tradedBlkCount', 'tradesPerSecSinceLaunch'].sort());
});
check('E3 只满足旧判据（首块买入占总供应 ≥25%）：缺省归强势做市币；停用旧类型后不归任何做市类型（回落后续类型）', () => {
    const f = { ...BOTH, firstBlockBuySupplyPct: 25 };
    const r = R.classifyPointType(f);
    assert.strictEqual(r.type, OLD_ID);
    assert.deepStrictEqual(r.policy, OLD_POLICY);
    const off = R.classifyPointType(f, OFF_OLD);
    assert.ok(off.type !== NEW_ID && off.type !== OLD_ID && off.type !== 'mm_early_confirm', `停用旧类型后落点 ${off.type}`);
    assert.deepStrictEqual(off.policy, {});
});
check('E4 只满足新判据（捆绑密度 <55、块数 50）：缺省归普通做市币（旧判据不成立）；停用旧类型后仍是普通做市币', () => {
    const f = { ...BOTH, bundleBlockDensityPct: 30, tradedBlkCount: 50 };
    assert.strictEqual(R.classifyPointType(f).type, NEW_ID);
    assert.strictEqual(R.classifyPointType(f, OFF_OLD).type, NEW_ID);
});
check('E5 实验级停用普通做市币：BOTH 缺省仍归强势做市币；两者都停用 → 回落早买待确认（与 T465 mm_early_sellpoint 并存）；新判据子句逐条拆掉（停用旧类型下）都不再归普通做市币', () => {
    assert.strictEqual(R.classifyPointType(BOTH, OFF_NEW).type, OLD_ID);
    const offBoth = R.effectivePointTypeActive({ [OLD_ID]: false, [NEW_ID]: false });
    const r2 = R.classifyPointType(BOTH, offBoth);
    // T465 补充：mm_early_sellpoint 与 mm_early_confirm 并存；BOTH 不满足卖点（无卖主块），紧随的 mm_early_confirm 命中
    assert.strictEqual(r2.type, 'mm_early_confirm');
    assert.deepStrictEqual(r2.policy, EARLY_POLICY);
    // 新判据十一子句逐条拆掉：停用旧类型下都不再归普通做市币（没有哪条子句是摆设）
    const broken = [{ tokenAgeSec: 2.9 }, { actTotalBnb: 2.49 }, { tradesPerSecSinceLaunch: 1.49 }, { blockGapLe1Pct16: 79.99 }, { bundle2WalletBnbSharePct: 59.99 },
        { firstBlockBuySupplyPct: 25 }, { launchBundleClusterSharePct: 40.01 }, { currentVsLaunchPct: 79.99 }, { currentVsLaunchPct: 300.01 },
        { tradedBlkCount: 7 }, { tradedBlkCount: 70.01 }, { minMaxBlockSpan: 7.99 }];
    for (const patch of broken) {
        const out = R.classifyPointType({ ...BOTH, ...patch }, OFF_OLD_LOW);
        assert.notStrictEqual(out.type, NEW_ID, `子句未起作用：${JSON.stringify(patch)}`);
    }
    for (const ok of [{ tokenAgeSec: 3 }, { actTotalBnb: 2.5 }, { tradesPerSecSinceLaunch: 1.5 }, { blockGapLe1Pct16: 80 }, { bundle2WalletBnbSharePct: 60 },
        { firstBlockBuySupplyPct: 24.99 }, { launchBundleClusterSharePct: 40 }, { currentVsLaunchPct: 80 }, { currentVsLaunchPct: 300 },
        { tradedBlkCount: 8 }, { tradedBlkCount: 70 }, { minMaxBlockSpan: 8 }]) {
        assert.strictEqual(R.classifyPointType({ ...BOTH, ...ok }, OFF_OLD_LOW).type, NEW_ID, `恰线应命中：${JSON.stringify(ok)}`);
    }
});

// ══════════════════════════════════════════════════════════════════════════════════
check('E6 ★T362 首块口径：判据读 firstBlockBuyAmountSharePct（<25 过/恰线不过），不再读 3 秒脉冲窗键 firstBlockBuyShare；案源 0x7bb9…7777 P26 帧真值命中强势做市币', () => {
    // 反证：firstBlockBuyShare 高（0.663，3 秒窗）但首块口径 11.51% → 过
    const src = { ...BOTH, firstBlockBuyShare: 0.663, firstBlockBuyAmountSharePct: 11.51 };
    assert.strictEqual(R.classifyPointType({ ...src, tokenAgeSec: 5.35, actTotalBnb: 8.29, tradesPerSecSinceLaunch: 6.73,
        blockGapLe1Pct16: 100, bundleBlockDensityPct: 70, tradedBlkCount: 11, minMaxBlockSpan: 11,
        bundle2WalletBnbSharePct: 98.13, launchBundleClusterSharePct: 25.3, currentVsLaunchPct: 260, sinceLaunchTrades: 36,
        famousBuySharePct: 4.3, famousHoldSharePct: 4.9, famousLifetimeBuyN: 1, top1HolderSupplyPct: 9.38, top2HolderCircPct: 24.02,
        devSelfBuySupplyPct: 2.68, devHoldSupplyPct: 2.68 }).type, OLD_ID, '案源 P26 帧：首块口径 11.51%<25 → 强势做市币');
    // 反向：firstBlockBuyShare 低（0.1）但 firstBlockBuyAmountSharePct 恰线 25 → 不归强势做市币（旧键不再参与）
    const exact = { ...BOTH, firstBlockBuyShare: 0.1, firstBlockBuyAmountSharePct: 25 };
    assert.strictEqual(R.classifyPointType(exact).type, NEW_ID, '首块口径恰线 25 → 不归强势做市币（<25 严格），落普通做市币');
    assert.strictEqual(R.classifyPointType({ ...exact, firstBlockBuyAmountSharePct: 24.99 }).type, OLD_ID, '24.99 < 25 → 命中强势做市币');
    assert.strictEqual(R.classifyPointType({ ...BOTH, firstBlockBuyAmountSharePct: null }).type, NEW_ID,
        'null（未见首块）比较恒 false → 不归强势做市币（fail-closed，回落普通做市币）');
});
console.log('F. web 收益页短名表');
check('F1 两个做市类型都有短名（强势做市 / 普通做市——短名表规则 ≤4 全角宽，注册表 label 里是全名）；模板脚本版本已过 6.15', () => {
    const js = read('src/web/static/js/experiment_token_returns.js');
    assert.ok(/market_maker_rhythm_pit:\s*'强势做市'/.test(js));
    assert.ok(/market_maker_regular_pit:\s*'普通做市'/.test(js));
    assert.ok(/market_maker_low_pit:\s*'低位做市'/.test(js));
    assert.ok(/mm_early_confirm:\s*'早买确认'/.test(js));
    assert.ok(!/market_maker_rhythm_pit:\s*'做市节奏'/.test(js));
    const html = read('src/web/templates/experiment_token_returns.html');
    const m = html.match(/experiment_token_returns\.js\?v=(\d+)\.(\d+)/);
    assert.ok(m && Number(m[1]) * 100 + Number(m[2]) > 615, '模板里的脚本版本须高于 6.15（改名后浏览器要拿到新短名表）');
});

console.log(`\n_test_mm_regular_type: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
