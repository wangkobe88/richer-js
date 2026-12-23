#!/usr/bin/env node
'use strict';
// 2026-12-21 实验 Case 立门·早买前同钱包原数卖回离场臂 mm_early_same_wallet_roundtrip（FP150 / PT292）
// 判据 = FA 既有键 exactRoundTripSellSharePct >= 60 ∧ crossWalletExactSellCount <= 0
//   （卖单中 ≥60% 原数卖回且跨钱包同额配对=0 → 原数卖回全部为同钱包往返=早期买家原数卖回离场，非跨钱包对倒）
// 零新 FA 键；键缺席/null/非有限数 fail-open；显式激活臂（base-arms 未进任何 policy）。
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
const ARM = 'mm_early_same_wallet_roundtrip';
const K_SHARE = 'exactRoundTripSellSharePct';
const K_CROSS = 'crossWalletExactSellCount';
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
const arm = FP.armMmEarlySameWalletRoundtrip;

console.log('A. 臂纯函数 / 真 FA 口径');
check('A1 真值表：share 60 恰线命中；59.99 不命中；cross 0 命中、cross 1 不命中；null/缺键/NaN/字符串/±Infinity fail-open', () => {
    assert.deepStrictEqual(arm({ [K_SHARE]: 60, [K_CROSS]: 0 }), { hit: true, sellSharePct: 60, crossSellCount: 0 });
    assert.strictEqual(arm({ [K_SHARE]: 59.99, [K_CROSS]: 0 }).hit, false);
    assert.strictEqual(arm({ [K_SHARE]: 66.67, [K_CROSS]: 0 }).hit, true, '案源帧 66.67/0 命中');
    assert.strictEqual(arm({ [K_SHARE]: 100, [K_CROSS]: 0 }).hit, true);
    assert.strictEqual(arm({ [K_SHARE]: 66.67, [K_CROSS]: 1 }).hit, false, 'cross=1 不命中');
    assert.strictEqual(arm({ [K_SHARE]: 100, [K_CROSS]: 2 }).hit, false);
    assert.strictEqual(arm({ [K_SHARE]: 0, [K_CROSS]: 0 }).hit, false, '0 有证据零值不命中');
    for (const bad of [null, undefined, NaN, '66.67', Infinity, -Infinity, true, {}]) {
        const r = arm({ [K_SHARE]: bad, [K_CROSS]: 0 });
        assert.strictEqual(r.hit, false, `share bad=${String(bad)}`);
        assert.strictEqual(r.sellSharePct, null);
        const r2 = arm({ [K_SHARE]: 66.67, [K_CROSS]: bad });
        assert.strictEqual(r2.hit, false, `cross bad=${String(bad)}`);
        assert.strictEqual(r2.crossSellCount, null);
    }
    for (const tf of [null, undefined, {}]) {
        assert.strictEqual(arm(tf).hit, false);
        assert.strictEqual(arm(tf).sellSharePct, null);
        assert.strictEqual(arm(tf).crossSellCount, null);
    }
});
check('A2 真 FA 端到端：2/3 卖单同钱包原数卖回 + 1 笔非原数 → exactPct=66.67 / cross=0 命中；跨地址同额配对 → cross>0 不命中', () => {
    const a = '0xb005000000000000000000000000000000007777';
    const fa = freshFA(a);
    let blk = 100;
    fa.processTick(tick(a, { blk: blk++, li: 1, ts: T0 + 100, tok: 100, w: W(1) }), { emitFactors: false });
    fa.processTick(tick(a, { blk: blk++, li: 1, ts: T0 + 200, tok: 200, w: W(2) }), { emitFactors: false });
    fa.processTick(tick(a, { blk: blk++, li: 1, ts: T0 + 300, tok: 50, w: W(3) }), { emitFactors: false });
    fa.processTick(tick(a, { blk: blk++, li: 1, ts: T0 + 400, tok: 300, w: W(4) }), { emitFactors: false });
    fa.processTick(tick(a, { blk: blk++, li: 1, ts: T0 + 500, type: 'sell', tok: 100, w: W(1) }), { emitFactors: false });
    fa.processTick(tick(a, { blk: blk++, li: 1, ts: T0 + 600, type: 'sell', tok: 200, w: W(2) }), { emitFactors: false });
    fa.processTick(tick(a, { blk: blk++, li: 1, ts: T0 + 700, type: 'sell', tok: 10, w: W(3) }), { emitFactors: false });
    const f = fa.buildFactorMap(a, T0 + 800);
    assert.strictEqual(f[K_SHARE], 66.67);
    assert.strictEqual(f[K_CROSS], 0);
    assert.strictEqual(arm(f).hit, true);

    // 跨钱包同额配对：w5 卖出 tok=300（精确等于 w4 的买入量、非本钱包买入）→ cross ≥1 → 不命中
    const b = '0xb005000000000000000000000000000000008888';
    const fb = freshFA(b);
    fb.processTick(tick(b, { blk: 100, li: 1, ts: T0 + 100, tok: 300, w: W(4) }), { emitFactors: false });
    fb.processTick(tick(b, { blk: 101, li: 1, ts: T0 + 200, type: 'sell', tok: 300, w: W(5) }), { emitFactors: false });
    const f2 = fb.buildFactorMap(b, T0 + 300);
    assert.strictEqual(f2[K_SHARE], 100);
    assert.ok(f2[K_CROSS] >= 1, 'cross=' + f2[K_CROSS]);
    assert.strictEqual(arm(f2).hit, false, '跨钱包配对不是同钱包往返离场');
});
check('A3 探针含既有键 exactRoundTripSellSharePct / crossWalletExactSellCount（零新增 FA 键）', () => {
    const fa = new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, noopLogger);
    assert.ok(fa.getFactorKeys().has(K_SHARE));
    assert.ok(fa.getFactorKeys().has(K_CROSS));
});

console.log('B. 版本/注册/base-arms 未激活');
check('B1 版本 FP176 / PT323；常量 60 / 0；显式激活臂倒数第二、门码倒数第二、类别=participation；门码 90 / 显式 88', () => {    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT323');
    assert.strictEqual(FP.MM_EARLY_SAME_WALLET_ROUNDTRIP_MIN_SELL_SHARE_PCT, 60);
    assert.strictEqual(FP.MM_EARLY_SAME_WALLET_ROUNDTRIP_MAX_CROSS_SELLS, 0);
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 91);
    assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 89);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(10))[0], ARM);
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(10))[0], ARM);
    assert.strictEqual(FP.factorGateCategory(ARM), 'participation');
});
check('B2 激活面：仅 mm_early_confirm 激活（policy 末位第 32 条）；其余类型不含本臂；真 policy 命中拒', () => {
    const on = R.POINT_TYPES.filter((x) => ((x.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((x) => x.id);
    assert.deepStrictEqual(on, ['mm_early_confirm']);
    const early = R.POINT_TYPES.find((x) => x.id === 'mm_early_confirm').policy.factorCheckArmActivate;
    assert.strictEqual(early.length, 33);
    assert.strictEqual(early[early.length - 2], ARM);
    const reg = R.POINT_TYPES.find((x) => x.id === 'mm_early_confirm').policy;
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: reg.factorCheckArmActivate, trendFactors: { [K_SHARE]: 66.67, [K_CROSS]: 0 } });
    assert.deepStrictEqual([r.pass, r.reason], [false, ARM]);
    assert.deepStrictEqual(triple(r), [true, true, true]);
});
check('B3 显式激活/单独拆除：armAllow=[本臂] 命中拒 reason=本臂；share=50 或 cross=1 放行；缺键 fail-open', () => {
    const hit = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [K_SHARE]: 66.67, [K_CROSS]: 0 } });
    assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
    assert.deepStrictEqual(triple(hit), [true, true, true]);
    assert.ok(hit.rawHits.includes(ARM));
    for (const tf of [{ [K_SHARE]: 50, [K_CROSS]: 0 }, { [K_SHARE]: 66.67, [K_CROSS]: 1 }, { [K_SHARE]: null, [K_CROSS]: 0 }, {}]) {
        const ok = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: tf });
        assert.deepStrictEqual([ok.pass, ok.reason], [true, null], JSON.stringify(tf));
        assert.deepStrictEqual(triple(ok), [false, true, false], JSON.stringify(tf));
    }
    const off = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [], trendFactors: { [K_SHARE]: 66.67, [K_CROSS]: 0 } });
    assert.deepStrictEqual([off.pass, off.reason], [true, null]);
    assert.deepStrictEqual(triple(off), [true, false, false]);
});

console.log('C. 门行 / 镜像 / 源码接线');
check('C1 门行末位=本臂：label / value / line / category；缺键显示 —', () => {
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [K_SHARE]: 66.67, [K_CROSS]: 0 } });
    const ids = r.gates.map((g) => g.id);
    assert.strictEqual(ids[ids.length - (9)], ARM);
    assert.strictEqual(ids.length, 107);
    const g = row(r);
    assert.strictEqual(g.label, '参与结构·早买前同钱包原数卖回离场');
    assert.strictEqual(g.category, 'participation');
    assert.ok(g.value.includes('66.67%') && g.value.includes(' 0'), g.value);
    assert.ok(g.line.includes('exactRoundTripSellSharePct >= 60%') && g.line.includes('crossWalletExactSellCount <= 0'), g.line);
    assert.ok(g.line.includes('fail-open') && g.line.includes('factorCheckArmActivate'), g.line);
    const miss = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: {} });
    assert.ok(row(miss).value.includes('—'));
    assert.strictEqual(row(miss).hit, false);
});
check('C2 信号页类别镜像 + 模板 ?v=509 + 源码接线锁 + 触发层/主包零改动', () => {
    const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
    assert.ok(new RegExp(`${ARM}:\\s*'participation'`).test(js), '信号页镜像');
    const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
    assert.ok(html.includes('experiment_signals.js?v=509'), '模板版本 509');
    const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
    assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP176';"));
    assert.ok(fp.includes('function armMmEarlySameWalletRoundtrip(tf)'));
    assert.ok(fp.includes('...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
    assert.ok(fp.includes('mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, mmEarlyFirstBlockSupplyHigh, holderTrendLoss,'));
    assert.ok(fp.includes('MM_EARLY_SAME_WALLET_ROUNDTRIP_MIN_SELL_SHARE_PCT, MM_EARLY_SAME_WALLET_ROUNDTRIP_MAX_CROSS_SELLS, armMmEarlySameWalletRoundtrip,'));
    assert.ok(fp.includes("mm_early_same_wallet_roundtrip: 'participation',"));
    assert.ok(fp.includes("mm_early_same_wallet_roundtrip: ['mm_early_same_wallet_roundtrip'],"));
    const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
    assert.ok(/const POINT_TYPE_VERSION = 'PT323';/.test(rsrc));
    assert.ok(rsrc.includes("'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant'],"));    for (const id of ['market_maker_regular_pit', 'mm_early_confirm']) {
        const tp = R.POINT_TYPES.find((t) => t.id === id);
        assert.ok(!tp.condition.includes('exactRoundTripSellSharePct'), id + ' 触发条件零改动');
    }
});
check('C3 案源帧（小团子 76853db3）：exactRoundTripSellSharePct=66.67 · crossWalletExactSellCount=0 → armAllow 下命中拒', () => {
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [K_SHARE]: 66.67, [K_CROSS]: 0 } });
    assert.strictEqual(r.pass, false);
    assert.strictEqual(r.reason, ARM);
    assert.deepStrictEqual(triple(r), [true, true, true]);
});

console.log(`\n_test_mm_early_same_wallet_roundtrip_arm: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
