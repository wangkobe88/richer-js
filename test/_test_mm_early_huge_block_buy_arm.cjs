#!/usr/bin/env node
'use strict';
// 2026-12-21 实验 Case 立门·早买巨块买单臂 mm_early_huge_block_buy（FP178 / PT322）
// 案源：实盘实验 9dab9702 票 ViceCity 0x3c209418…7777（flap，PT290/FP149，09:23:50.55Z P24 organic 买 0.2B）——
//   买点前 1.6s block 140616317 买入 2.6247 B（4 钱包，单笔 1.98B）把价顶到 +241% launch 高位；fire 后 2s 见顶回落，
//   profitLockExit fire 口径 −28.08%（实盘 −34.72%）。用户「不是 1 个 BNB 出头，是 2.6 个，立一个 2 为阈值的门，或者更高」。
//   普通做市币 mm_big_block_buy（1.35）在 organic 五窗 120 回合上命中 56 回合、命中组 ROI +20.7% vs 留集 16.08%（反证）；
//   按用户裁定抬到 2 以上，取数据空档 (2.3862, 2.6247) 内 2.42。
// 判据 = FA 既有键 maxBlockBuyBnb >= 2.42（零新 FA 键；键缺席/null/非有限数 fail-open；0=有证据零值）。
// 显式激活臂（base-arms 进 GATE_ARM_CODES/ACTIVATION_ONLY，仅 policy factorCheckArmActivate 列出才拦；
//   A/B 激活方=mm_early_organic_momentum 末位）。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FA = require('../src/services/FourMemeFactorAggregator.js');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const R = require('../src/market-analysis/point-type-router.js');

process.exitCode = 1;
let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; console.log('  ✓', name); }
    catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const ARM = 'mm_early_huge_block_buy';
const KEY = 'maxBlockBuyBnb';
const ROOT = path.join(__dirname, '..');
const T0 = 1700000000000;
const noopLogger = { info() {}, warn() {}, error() {}, debug() {} };
const W = (n) => '0x' + String(n).padStart(40, '0');
let SEQ = 0;
function tick(addr, { type = 'buy', blk = 100, li = 1, ts = T0 + 1000, bnb = 0.1, tok = 100, price = 1e-8, w = W(1) } = {}) {
    return {
        token_address: addr, trade_type: type, trader_address: w, sender_address: w,
        price_bnb: price, price_usd: price * 500, bnb_amount: bnb, token_amount: tok,
        block_number: blk, log_index: li, timestamp: ts, tx_hash: `0x${blk}_${li}_${SEQ++}`,
        platform: 'fourmeme', price_outlier: false,
    };
}
function freshFA(addr) {
    const fa = new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, noopLogger);
    fa.registerToken(addr, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T', platform: 'fourmeme', launchPriceBnb: 1e-8 });
    return fa;
}
function cleanSnapshot() {
    return { ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} };
}
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const arm = FP.armMmEarlyHugeBlockBuy;

console.log('A. 臂纯函数 / 真 FA 口径');
check('A1 真值表：恰线 2.42 命中；2.4199 不命中；案源 2.6247 命中；空档边界 2.3862 不命中；null/缺键/NaN/字符串/±Infinity fail-open', () => {
    const r = arm({ [KEY]: 2.42 });
    assert.deepStrictEqual([r.hit, r.maxBlockBuyBnb, r.exempt, r.exemptBy], [true, 2.42, false, null]);
    assert.strictEqual(arm({ [KEY]: 2.4199 }).hit, false);
    assert.strictEqual(arm({ [KEY]: 2.3862 }).hit, false, '空档下沿不命中');
    assert.strictEqual(arm({ [KEY]: 2.6247 }).hit, true, '案源 ViceCity 帧 2.6247（无 cv/med 豁免键）命中');
    assert.strictEqual(arm({ [KEY]: 3.2 }).hit, true);
    assert.strictEqual(arm({ [KEY]: 0 }).hit, false, '0 有证据零值不命中');
    for (const bad of [null, undefined, NaN, '2.6247', Infinity, -Infinity, true, {}]) {
        const b = arm({ [KEY]: bad });
        assert.strictEqual(b.hit, false, `bad=${String(bad)}`);
        assert.strictEqual(b.maxBlockBuyBnb, null);
    }
    for (const tf of [null, undefined, {}]) {
        assert.strictEqual(arm(tf).hit, false);
        assert.strictEqual(arm(tf).maxBlockBuyBnb, null);
    }
});
check('A1b 形态豁免（T445 续）：整体大额块（blockLiquidityMedBnb>=0.83 ∧ blockLiquidityCv<=0.72）→ 不拦；缺 cv/med → 照拦（fail-closed）', () => {
    // 埃隆皇帝案源帧（+146.5%）：2.9264 / med 1.213 / cv 0.612 → 豁免
    const e = arm({ [KEY]: 2.9264, blockLiquidityMedBnb: 1.213, blockLiquidityCv: 0.612 });
    assert.deepStrictEqual([e.hit, e.exempt, e.exemptBy], [false, true, 'uniform_large_blocks']);
    // APARTMENT 帧（med 1.482 / cv 0.673）→ 同样整体大额豁免
    const a = arm({ [KEY]: 2.7008, blockLiquidityMedBnb: 1.482, blockLiquidityCv: 0.673 });
    assert.deepStrictEqual([a.hit, a.exempt], [false, true]);
    // Pampuh（med 0.678 <0.83 ∧ cv 1.007 >0.72）/ ViceCity（med 0.297 ∧ cv 1.287）→ 照拦
    assert.deepStrictEqual([arm({ [KEY]: 3.093, blockLiquidityMedBnb: 0.678, blockLiquidityCv: 1.007 }).hit, arm({ [KEY]: 3.093, blockLiquidityMedBnb: 0.678, blockLiquidityCv: 1.007 }).exempt], [true, false]);
    assert.deepStrictEqual([arm({ [KEY]: 2.6247, blockLiquidityMedBnb: 0.297, blockLiquidityCv: 1.287 }).hit, arm({ [KEY]: 2.6247, blockLiquidityMedBnb: 0.297, blockLiquidityCv: 1.287 }).exempt], [true, false]);
    // 恰线：med 0.83 ∧ cv 0.72 → 豁免；med 0.8299 或 cv 0.7201 → 照拦
    assert.strictEqual(arm({ [KEY]: 2.5, blockLiquidityMedBnb: 0.83, blockLiquidityCv: 0.72 }).exempt, true);
    assert.strictEqual(arm({ [KEY]: 2.5, blockLiquidityMedBnb: 0.8299, blockLiquidityCv: 0.72 }).hit, true);
    assert.strictEqual(arm({ [KEY]: 2.5, blockLiquidityMedBnb: 0.83, blockLiquidityCv: 0.7201 }).hit, true);
    // 缺 cv / med / 非有限数 → 豁免不成立照常拦（fail-closed）
    for (const tf of [
        { [KEY]: 2.5, blockLiquidityMedBnb: 1.2 },
        { [KEY]: 2.5, blockLiquidityCv: 0.5 },
        { [KEY]: 2.5, blockLiquidityMedBnb: null, blockLiquidityCv: 0.5 },
        { [KEY]: 2.5, blockLiquidityMedBnb: 1.2, blockLiquidityCv: NaN },
    ]) {
        const r = arm(tf);
        assert.strictEqual(r.hit, true, JSON.stringify(tf));
        assert.strictEqual(r.exempt, false, JSON.stringify(tf));
    }
    // 未达巨块线时即便 cv/med 合格也不算豁免命中
    const low = arm({ [KEY]: 1.5, blockLiquidityMedBnb: 1.213, blockLiquidityCv: 0.612 });
    assert.deepStrictEqual([low.hit, low.exempt], [false, false]);
});
check('A2 真 FA 端到端：同块 1.98+0.3+0.3+0.0447 = 2.6247 → maxBlockBuyBnb 命中；同块 2.38+0.0 = 2.38 → 不命中', () => {
    const a = '0xb006000000000000000000000000000000007777';
    const fa = freshFA(a);
    // 案源形状：单块 4 钱包 2.6247 B
    fa.processTick(tick(a, { blk: 100, li: 1, ts: T0 + 100, bnb: 1.98, w: W(1) }), { emitFactors: false });
    fa.processTick(tick(a, { blk: 100, li: 2, ts: T0 + 100, bnb: 0.3, w: W(2) }), { emitFactors: false });
    fa.processTick(tick(a, { blk: 100, li: 3, ts: T0 + 100, bnb: 0.3, w: W(3) }), { emitFactors: false });
    fa.processTick(tick(a, { blk: 100, li: 4, ts: T0 + 100, bnb: 0.0447, w: W(4) }), { emitFactors: false });
    fa.processTick(tick(a, { blk: 101, li: 1, ts: T0 + 200, bnb: 0.05, w: W(5) }), { emitFactors: false });
    fa.processTick(tick(a, { blk: 102, li: 1, ts: T0 + 300, bnb: 0.05, w: W(6) }), { emitFactors: false });
    fa.processTick(tick(a, { blk: 103, li: 1, ts: T0 + 400, bnb: 0.05, w: W(7) }), { emitFactors: false });
    const f = fa.buildFactorMap(a, T0 + 500);
    assert.ok(Math.abs(f[KEY] - 2.6247) < 1e-9, 'maxBlockBuyBnb=' + f[KEY]);
    assert.strictEqual(arm(f).hit, true, `单块巨峰 + 小碎块（med=${f.blockLiquidityMedBnb} cv=${f.blockLiquidityCv}）照拦`);

    // 空档内的 2.38 B 块 → 不命中
    const b = '0xb006000000000000000000000000000000008888';
    const fb = freshFA(b);
    fb.processTick(tick(b, { blk: 100, li: 1, ts: T0 + 100, bnb: 2.38, w: W(1) }), { emitFactors: false });
    const f2 = fb.buildFactorMap(b, T0 + 200);
    assert.ok(Math.abs(f2[KEY] - 2.38) < 1e-9, 'maxBlockBuyBnb=' + f2[KEY]);
    assert.strictEqual(arm(f2).hit, false);
});
check('A2b 真 FA 端到端·整体大额块豁免：7 块 0.75~2.9 均匀大额 → maxBlockBuyBnb 命中但形态豁免放行', () => {
    const c = '0xb006000000000000000000000000000000009999';
    const fc = freshFA(c);
    const buys = [1.2, 2.9, 0.8, 0.9, 1.3, 1.0, 2.4];
    buys.forEach((b, i) => fc.processTick(tick(c, { blk: 100 + i, li: 1, ts: T0 + (i + 1) * 100, bnb: b, w: W(10 + i) }), { emitFactors: false }));
    const f = fc.buildFactorMap(c, T0 + 1000);
    assert.ok(f[KEY] >= 2.9, 'maxBlockBuyBnb=' + f[KEY]);
    assert.ok(f.blockLiquidityMedBnb >= 1.0 && f.blockLiquidityCv <= 0.72, `med=${f.blockLiquidityMedBnb} cv=${f.blockLiquidityCv}`);
    const r = arm(f);
    assert.deepStrictEqual([r.hit, r.exempt, r.exemptBy], [false, true, 'uniform_large_blocks']);
});
check('A3 探针含既有键 maxBlockBuyBnb（零新增 FA 键）', () => {
    const fa = new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, noopLogger);
    assert.ok(fa.getFactorKeys().has(KEY));
});

console.log('B. 版本/注册/激活面（A/B 处理臂=organic 末位）');
check('B1 版本 FP178 / PT322；常量 2.42；显式激活臂第 90 位、门码倒数第四、类别=entry；门码 96 / 显式 94', () => {
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP183');
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
    assert.strictEqual(FP.MM_EARLY_HUGE_BLOCK_BUY_MIN_BNB, 2.42);
    assert.deepStrictEqual(FP.MM_EARLY_HUGE_BLOCK_BUY_EXEMPT, { minBlockLiquidityMedBnb: 0.83, maxBlockLiquidityCv: 0.72 });
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 119);
    assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 117);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(13))[0], ARM);
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(13))[0], ARM);
    assert.strictEqual(FP.factorGateCategory(ARM), 'entry');
    assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'entry');
    assert.ok(!FP.CONFIRM_GATE_SKIP_ARM_CODES.has(ARM), '不加入确认帧跳过集（新臂不复用早买确认确认帧）');
});
check('B2 激活面：四类型激活（organic 13 条第 9 条 / absorption 逐字继承 / rhythm_pit 7 条末位 / late_pit 11 条末位）；其余类型不含本臂；真 policy 命中拒', () => {
    const on = R.POINT_TYPES.filter((x) => ((x.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((x) => x.id);
    assert.deepStrictEqual(on, ['market_maker_rhythm_pit', 'mm_early_organic_momentum', 'mm_early_organic_absorption', 'market_maker_late_pit']);
    const organic = R.POINT_TYPES.find((x) => x.id === 'mm_early_organic_momentum').policy;
    const absorp = R.POINT_TYPES.find((x) => x.id === 'mm_early_organic_absorption').policy;
    assert.strictEqual(organic.factorCheckArmActivate.length, 13);
    assert.strictEqual(organic.factorCheckArmActivate[8], ARM);
    assert.deepStrictEqual(absorp.factorCheckArmActivate, organic.factorCheckArmActivate, '新类型逐字继承 organic 13 臂');
    // PT334（loop/case-20261224-1510Z-e4c91686 G1 combo）：rhythm_pit 6→7 末位追加、late_pit 10→11 末位追加
    const rhythm = R.POINT_TYPES.find((x) => x.id === 'market_maker_rhythm_pit').policy;
    const late = R.POINT_TYPES.find((x) => x.id === 'market_maker_late_pit').policy;
    assert.deepStrictEqual(rhythm.factorCheckArmActivate, ['mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_thin_main_blocks', 'mm_small_bundle_share_high', ARM]);
    assert.deepStrictEqual(late.factorCheckArmActivate, ['mm_late_no_pit_drop', 'mm_exact_roundtrip', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_recent_block_rise', 'mm_top2_bundle_hold_low', 'mm_late_weak_rebound_pit', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', ARM]);
    assert.strictEqual(rhythm.factorCheckArmActivate.length, 7);
    assert.strictEqual(rhythm.factorCheckArmActivate[6], ARM);
    assert.strictEqual(late.factorCheckArmActivate.length, 11);
    assert.strictEqual(late.factorCheckArmActivate[10], ARM);
    // 非目标类型不含本臂（非目标 policy 逐位不变；low_pit 与 rhythm 同组六臂但不在本组合目标面）
    for (const [id, len] of [
        ['market_maker_regular_pit', 28], ['mm_early_confirm', 35], ['high_hold_retail', 20],
        ['high_momentum_cool_turnover', 15], ['quiet_hold_low_turnover', 1],
        ['market_maker_low_pit', 6], ['unfired_low_activity', 3],
    ]) {
        const p = R.POINT_TYPES.find((x) => x.id === id).policy.factorCheckArmActivate;
        assert.ok(!p.includes(ARM), id + ' 不含本臂');
        assert.strictEqual(p.length, len, id + ' 臂数不变');
    }
    // 目标类型其余 policy 维度逐位不变
    assert.deepStrictEqual(
        { factorCheckArms: rhythm.factorCheckArms, actFront: rhythm.actFront, cheatCheck: rhythm.cheatCheck, buyPoint: rhythm.buyPoint },
        { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' });
    assert.deepStrictEqual(
        { factorCheckArms: late.factorCheckArms, actFront: late.actFront, cheatCheck: late.cheatCheck, buyPoint: late.buyPoint },
        { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' });
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: organic.factorCheckArmActivate, trendFactors: { [KEY]: 2.6247 } });
    assert.deepStrictEqual([r.pass, r.reason], [false, ARM]);
    assert.deepStrictEqual(triple(r), [true, true, true]);
    // 目标类型真 policy 同样命中拒（2.6247 / 形态豁免帧放行）
    for (const [tp, allow] of [['market_maker_rhythm_pit', rhythm.factorCheckArmActivate], ['market_maker_late_pit', late.factorCheckArmActivate]]) {
        const hit = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: allow, trendFactors: { [KEY]: 2.6247 } });
        assert.deepStrictEqual([hit.pass, hit.reason], [false, ARM], tp);
        assert.deepStrictEqual(triple(hit), [true, true, true], tp);
        const ex = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: allow, trendFactors: { [KEY]: 2.9264, blockLiquidityMedBnb: 1.213, blockLiquidityCv: 0.612 } });
        assert.deepStrictEqual([ex.pass, ex.reason], [true, null], tp + ' 埃隆皇帝形态豁免放行');
    }
});
check('B3 显式激活/单独拆除：armAllow=[本臂] 命中拒；2.4199 / 缺键 fail-open；未激活类型只展示不拦', () => {
    const hit = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [KEY]: 2.6247 } });
    assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
    assert.deepStrictEqual(triple(hit), [true, true, true]);
    assert.ok(hit.rawHits.includes(ARM));
    for (const tf of [{ [KEY]: 2.4199 }, { [KEY]: null }, {}]) {
        const ok = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: tf });
        assert.deepStrictEqual([ok.pass, ok.reason], [true, null], JSON.stringify(tf));
        assert.deepStrictEqual(triple(ok), [false, true, false], JSON.stringify(tf));
    }
    const off = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [], trendFactors: { [KEY]: 2.6247 } });
    assert.deepStrictEqual([off.pass, off.reason], [true, null]);
    assert.deepStrictEqual(triple(off), [true, false, false]);
});

console.log('C. 门行 / 镜像 / 源码接线');
check('C1 门行=本臂（其后 T446/T448/C1 三臂）：label / value / line / category；缺键显示 —', () => {
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [KEY]: 2.6247 } });
    const ids = r.gates.map((g) => g.id);
    assert.strictEqual(ids[ids.length - (13)], ARM);
    assert.strictEqual(ids.length, 119);
    const g = row(r);
    assert.strictEqual(g.label, '点位形态·早买巨块买单拉盘');
    assert.strictEqual(g.category, 'entry');
    assert.ok(g.value.includes('2.6247B'), g.value);
    assert.ok(g.line.includes('maxBlockBuyBnb >= 2.42B'), g.line);
    assert.ok(g.line.includes('fail-open') && g.line.includes('factorCheckArmActivate'), g.line);
    const miss = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: {} });
    assert.ok(row(miss).value.includes('—'));
    assert.strictEqual(row(miss).hit, false);
});
check('C2 信号页类别镜像 + 模板 ?v=516 + 源码接线锁 + 触发层/主包零改动', () => {
    const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
    assert.ok(new RegExp(`${ARM}:\\s*'entry'`).test(js), '信号页镜像');
    const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
    assert.ok(html.includes('experiment_signals.js?v=531'), '模板版本 511');
    const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
    assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP183';"));
    assert.ok(fp.includes('function armMmEarlyHugeBlockBuy(tf)'));
    assert.ok(fp.includes('const MM_EARLY_HUGE_BLOCK_BUY_MIN_BNB = 2.42;'));
    assert.ok(fp.includes("const mmEarlyHugeBlockBuy = evalArm('mm_early_huge_block_buy', () => armMmEarlyHugeBlockBuy(opts.trendFactors || null));"));
    assert.ok(fp.includes("...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];"));
    assert.ok(fp.includes('mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, holderTrendLoss,'));
    assert.ok(fp.includes('MM_EARLY_HUGE_BLOCK_BUY_MIN_BNB, MM_EARLY_HUGE_BLOCK_BUY_EXEMPT, armMmEarlyHugeBlockBuy,'));
    assert.ok(fp.includes('const MM_EARLY_HUGE_BLOCK_BUY_EXEMPT = Object.freeze({'));
    assert.ok(fp.includes("mm_early_huge_block_buy: 'entry',"));
    assert.ok(fp.includes("mm_early_huge_block_buy: ['mm_early_huge_block_buy'],"));
    assert.ok(fp.includes("id: 'mm_early_huge_block_buy', label: '点位形态·早买巨块买单拉盘',"));
    const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
    assert.ok(/const POINT_TYPE_VERSION = 'PT334';/.test(rsrc));
    assert.ok(rsrc.includes("'mm_holder_stall', 'mm_holder_recent4_no_growth', 'mm_early_huge_block_buy', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'organic_dev_selfbuy_high', 'organic_max_block_buy_wallets_low'],"));
    // PT334 两处 policy 源码字符串锁（rhythm 6→7 末位 / late 10→11 末位；非目标 low_pit 同组六臂保持不含）
    assert.ok(rsrc.includes("factorCheckArmActivate: ['mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_thin_main_blocks', 'mm_small_bundle_share_high', 'mm_early_huge_block_buy'],"));
    assert.ok(rsrc.includes("factorCheckArmActivate: ['mm_late_no_pit_drop', 'mm_exact_roundtrip', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_recent_block_rise', 'mm_top2_bundle_hold_low', 'mm_late_weak_rebound_pit', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_early_huge_block_buy'],"));
    const lowPitSrc = rsrc.slice(rsrc.indexOf("id: 'market_maker_low_pit'"), rsrc.indexOf("T429"));
    assert.ok(!lowPitSrc.includes(ARM), '非目标 market_maker_low_pit policy 不含本臂');
    for (const id of ['market_maker_regular_pit', 'mm_early_confirm', 'high_momentum_cool_turnover']) {
        const tp = R.POINT_TYPES.find((t) => t.id === id);
        assert.ok(!tp.condition.includes('maxBlockBuyBnb'), id + ' 触发条件零改动');
        assert.ok(!(tp.policy || {}).factorCheckArmActivate.includes(ARM), id + ' policy 不含本臂');
    }
});
check('C3 案源帧（ViceCity 9dab9702）：maxBlockBuyBnb=2.6247 → organic 真 policy 命中拒', () => {
    const organic = R.POINT_TYPES.find((x) => x.id === 'mm_early_organic_momentum').policy;
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: organic.factorCheckArmActivate, trendFactors: { maxBlockBuyBnb: 2.6247 } });
    assert.strictEqual(r.pass, false);
    assert.strictEqual(r.reason, ARM);
    assert.deepStrictEqual(triple(r), [true, true, true]);
});

console.log(`\n_test_mm_early_huge_block_buy_arm: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
