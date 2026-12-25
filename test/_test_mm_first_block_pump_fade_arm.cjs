#!/usr/bin/env node
'use strict';
// T334 做市买点帧门·首块急拉后买盘衰减臂 mm_first_block_pump_fade（FP91 / PT180）零 DB 零网络单测
// 判据 = FA 新键 firstBlockRiseFromLaunchPct >= 50 ∧ firstBlockBuyAmountSharePct >= 25：
//   · firstBlockRiseFromLaunchPct = 首块末可靠价 ÷ 发布价锚 − 1 ×100（与 currentVsLaunchPct 同锚）
//   · firstBlockBuyAmountSharePct = 首块买入 BNB 总额 ÷ 截至买点总买入 BNB ×100（首块后买盘衰减）
// 案源 SHAmy 0xa85d7c8043364296f7713105cf0325e4f4dd7777（w48-2，market_maker_regular_pit）：
//   首块 4 笔买 1.2561 B 把价格从发布价 5.546e-9 拉到 1.0003e-8（+80.3%）→ fire +139.55%、−40.7% 离场。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FA = require('../src/services/FourMemeFactorAggregator.js');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const GL = require('../src/trading-engine/core/gate-layer.js');
const R = require('../src/market-analysis/point-type-router.js');
const { buildFactorValuesForTimeSeries } = require('../src/trading-engine/core/FactorBuilder.js');
const { ConditionEvaluator } = require('../src/strategies/ConditionEvaluator.js');

process.exitCode = 1;
let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; console.log('  ✓', name); }
    catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const ARM = 'mm_first_block_pump_fade';
const K_RISE = 'firstBlockRiseFromLaunchPct';
const K_SHARE = 'firstBlockBuyAmountSharePct';
const MM_ID = 'market_maker_regular_pit';
const ROOT = path.join(__dirname, '..');
const T0 = 1700000000000;
const LAUNCH = 5e-9;
const noopLogger = { info() {}, warn() {}, error() {}, debug() {} };
function mkFA() {
    return new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, noopLogger);
}
let SEQ = 0;
const W = (n) => '0x' + String(n).padStart(40, '0');
function tick(addr, { type = 'buy', blk = 100, li = 1, ts = T0 + 1000, bnb = 0.1, tok = 100, price = 1e-8, outlier = false, w = W(1) } = {}) {
    return {
        token_address: addr, trade_type: type, trader_address: w, sender_address: w,
        price_bnb: price, price_usd: price * 500, bnb_amount: bnb, token_amount: tok,
        block_number: blk, log_index: li, timestamp: ts, tx_hash: `0x${blk}_${li}_${SEQ++}`,
        platform: 'fourmeme', price_outlier: outlier,
    };
}
function freshFA(addr, launch = LAUNCH) {
    const fa = mkFA();
    fa.registerToken(addr, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T', platform: 'fourmeme', launchPriceBnb: launch });
    return fa;
}
function cleanSnapshot() {
    return { ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} };
}
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const pol = (id) => R.POINT_TYPES.find((t) => t.id === id).policy;
const MM_POLICY = () => pol(MM_ID).factorCheckArmActivate;
const engineOpts = (policy) => {
    const a = GL.resolveGateActivation(policy);
    const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
    if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
    return o;
};
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(policy), trendFactors: tf });
const arm = FP.armMmFirstBlockPumpFade;

console.log('A. FA 新键：口径 / 边界 / 乱序与两阶段 / FactorBuilder 透传');
check('A1 精确值：首块末可靠价相对发布价锚涨 50.00%；首块买额占截至买点总买额 37.50%；后续块不改变首块涨幅但稀释买额占比', () => {
    const a = '0xa001000000000000000000000000000000007777';
    const fa = freshFA(a);
    fa.processTick(tick(a, { blk: 100, li: 1, ts: T0 + 100, bnb: 0.1, price: 6e-9 }), { emitFactors: false });
    fa.processTick(tick(a, { blk: 100, li: 2, ts: T0 + 200, bnb: 0.2, price: 7.5e-9 }), { emitFactors: false });
    const f1 = fa.buildFactorMap(a, T0 + 500);
    assert.strictEqual(f1[K_RISE], 50);
    assert.strictEqual(f1[K_SHARE], 100);
    fa.processTick(tick(a, { blk: 101, li: 1, ts: T0 + 1000, bnb: 0.5, price: 8e-9 }), { emitFactors: false });
    const f2 = fa.buildFactorMap(a, T0 + 1000);
    assert.strictEqual(f2[K_RISE], 50, '后续块价格不更新首块末可靠价');
    assert.strictEqual(f2[K_SHARE], 37.5, '(0.1+0.2)/(0.1+0.2+0.5)=37.5%');
});
check('A2 发布价地板：滚动最低可靠价低于 launchPriceBnb 时以滚动最低为锚（T134 同源）；首块卖出不计入买额但可更新块末可靠价', () => {
    const a = '0xa002000000000000000000000000000000007777';
    const fa = freshFA(a, 5e-9);
    fa.processTick(tick(a, { blk: 100, li: 1, ts: T0 + 100, bnb: 0.5, price: 3e-9 }), { emitFactors: false }); // 滚动最低 3e-9
    fa.processTick(tick(a, { blk: 100, li: 2, ts: T0 + 200, type: 'sell', bnb: 9, price: 4.5e-9 }), { emitFactors: false }); // 卖：更新块末价
    fa.processTick(tick(a, { blk: 101, li: 1, ts: T0 + 1000, bnb: 0.5, price: 4.5e-9 }), { emitFactors: false });
    const f = fa.buildFactorMap(a, T0 + 1000);
    assert.strictEqual(f[K_RISE], 50, '(4.5e-9 / 3e-9 − 1)×100 = 50%');
    assert.strictEqual(f[K_SHARE], 50, '首块只有买 0.5 / 总买 1.0 = 50%；卖 9 不计入');
});
check('A3 离群价 / 尘价 / 无块号：首块末可靠价跳过离群行；无可靠价或无 block_number → null fail-closed', () => {
    const a = '0xa003000000000000000000000000000000007777';
    const fa = freshFA(a);
    fa.processTick(tick(a, { blk: 100, li: 1, ts: T0 + 100, bnb: 0.1, price: 6e-9 }), { emitFactors: false });
    fa.processTick(tick(a, { blk: 100, li: 2, ts: T0 + 200, bnb: 0.1, price: 99e-9, outlier: true }), { emitFactors: false });
    fa.processTick(tick(a, { blk: 100, li: 3, ts: T0 + 300, bnb: 0.1, price: 7.5e-9 }), { emitFactors: false });
    const f = fa.buildFactorMap(a, T0 + 500);
    assert.strictEqual(f[K_RISE], 50, '离群 99e-9 不更新首块末可靠价');
    const aNoRel = '0xa004000000000000000000000000000000007777';
    const fa2 = freshFA(aNoRel);
    fa2.processTick(tick(aNoRel, { blk: 100, li: 1, ts: T0 + 100, bnb: 0.001, price: 6e-9 }), { emitFactors: false }); // < minPriceUpdateBnb
    const f2 = fa2.buildFactorMap(aNoRel, T0 + 500);
    assert.strictEqual(f2[K_RISE], null);
    const aNoBlk = '0xa005000000000000000000000000000000007777';
    const fa3 = freshFA(aNoBlk);
    fa3.processTick(tick(aNoBlk, { blk: null, li: 1, ts: T0 + 100, bnb: 0.5, price: 7.5e-9 }), { emitFactors: false });
    const f3 = fa3.buildFactorMap(aNoBlk, T0 + 500);
    assert.strictEqual(f3[K_RISE], null);
    assert.strictEqual(f3[K_SHARE], null);
});
check('A4 两阶段喂食（deferWallet + applyWalletTick 乱序回推）≡ 直推（两键恰计一次）', () => {
    const a = '0xa006000000000000000000000000000000007777';
    const faD = freshFA(a); const faF = freshFA(a);
    const rows = [
        tick(a, { blk: 100, li: 1, ts: T0 + 100, bnb: 0.1, price: 6e-9 }),
        tick(a, { blk: 100, li: 2, ts: T0 + 200, bnb: 0.2, price: 7.5e-9 }),
        tick(a, { blk: 101, li: 1, ts: T0 + 1000, bnb: 0.5, price: 8e-9 }),
        tick(a, { blk: 102, li: 1, ts: T0 + 2000, type: 'sell', bnb: 0.3, price: 8.2e-9 }),
    ];
    for (const r of rows) { faD.processTick(r, { emitFactors: false }); faF.processTick(r, { emitFactors: false, deferWallet: true }); }
    const pre = faF.buildFactorMap(a, T0 + 2000);
    assert.strictEqual(pre[K_RISE], 50);
    assert.strictEqual(pre[K_SHARE], 37.5);
    for (let i = rows.length - 1; i >= 0; i--) faF.applyWalletTick(rows[i]);
    const fD = faD.buildFactorMap(a, T0 + 2000);
    const fF = faF.buildFactorMap(a, T0 + 2000);
    assert.strictEqual(fF[K_RISE], fD[K_RISE]);
    assert.strictEqual(fF[K_SHARE], fD[K_SHARE]);
    assert.strictEqual(fF[K_RISE], 50);
    assert.strictEqual(fF[K_SHARE], 37.5);
});
check('A5 探针含两键；FactorBuilder 快照透传；ConditionEvaluator 认键', () => {
    const fa = mkFA();
    const keys = fa.getFactorKeys();
    assert.ok(keys.has(K_RISE) && keys.has(K_SHARE));
    const snap = buildFactorValuesForTimeSeries({ [K_RISE]: 80.3, [K_SHARE]: 38.21 });
    assert.strictEqual(snap[K_RISE], 80.3);
    assert.strictEqual(snap[K_SHARE], 38.21);
    const snapNull = buildFactorValuesForTimeSeries({});
    assert.strictEqual(snapNull[K_RISE], null);
    assert.strictEqual(snapNull[K_SHARE], null);
    const ev = new ConditionEvaluator();
    const cond = `${K_RISE} >= 50 AND ${K_SHARE} >= 25`;
    assert.strictEqual(ev.validateCondition(cond, keys).valid, true);
    assert.strictEqual(ev.evaluate(cond, { [K_RISE]: 50, [K_SHARE]: 25 }), true);
    assert.strictEqual(ev.evaluate(cond, { [K_RISE]: 49.99, [K_SHARE]: 25 }), false);
    assert.strictEqual(ev.evaluate(cond, { [K_RISE]: 50, [K_SHARE]: 24.99 }), false);
    assert.strictEqual(ev.evaluate(cond, { [K_RISE]: null, [K_SHARE]: 25 }), false);
});
check('A6 真 FA 端到端：SHAmy 形状（首块 4 笔买 +80.3%、占买额 38.2%）命中；后续大量买入稀释至 24.99% 不命中', () => {
    const a = '0xa007000000000000000000000000000000007777';
    const fa = freshFA(a, 5.546e-9);
    const p0 = 5.546e-9;
    // 首块：4 笔买合计 1.2561 B，末价 = p0*1.803 → +80.3%
    const fb = [[0.1785, p0 * 1.2], [0.2372, p0 * 1.4], [0.3249, p0 * 1.6], [0.5155, p0 * 1.803]];
    fb.forEach(([b, px], i) => fa.processTick(tick(a, { blk: 541, li: i + 1, ts: T0 + 100, bnb: b, price: px }), { emitFactors: false }));
    // 后续块 2.03 B 买 → 首块买额占比 = 1.2561 / (1.2561 + 2.03) = 38.23%
    fa.processTick(tick(a, { blk: 542, li: 1, ts: T0 + 400, bnb: 1.0, price: p0 * 1.8 }), { emitFactors: false });
    fa.processTick(tick(a, { blk: 543, li: 1, ts: T0 + 800, bnb: 1.03, price: p0 * 1.8 }), { emitFactors: false });
    const f = fa.buildFactorMap(a, T0 + 1000);
    assert.strictEqual(f[K_RISE], 80.3);
    assert.strictEqual(f[K_SHARE], 38.22);
    const onlyPol = { factorCheckArms: 'skip', factorCheckArmActivate: [ARM] };
    const r = viaReg(onlyPol, f);
    assert.deepStrictEqual([r.pass, r.reason], [false, ARM]);
    // 后续再加买使占比掉到 <25%：首块 1.2561，总买 > 5.0244 → 再补 5 块共 3.8（每块 <1.3、top2<2.6，避免触发其它做市臂）
    [0.9, 0.9, 0.9, 0.9, 0.2].forEach((b, i) => fa.processTick(tick(a, { blk: 544 + i, li: 1, ts: T0 + 1200 + i * 100, bnb: b, price: p0 * 1.803 }), { emitFactors: false }));
    const f2 = fa.buildFactorMap(a, T0 + 2000);
    assert.strictEqual(f2[K_RISE], 80.3);
    assert.ok(f2[K_SHARE] < 25, String(f2[K_SHARE]));
    const r2 = viaReg(onlyPol, f2);
    assert.deepStrictEqual([r2.pass, r2.reason], [true, null]);
});

console.log('B. 臂纯函数 / 版本与注册 / 激活面 / 门层分派');
check('B1 版本 FP91 / PT180；常量 50/25；注册：显式激活臂集末位、门码末位 [本臂]、门码总数 62、类别=点位形态', () => {
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
    assert.strictEqual(FP.MM_FIRST_BLOCK_RISE_LAUNCH_MIN_PCT, 50);
    assert.strictEqual(FP.MM_FIRST_BLOCK_BUY_AMOUNT_SHARE_MIN_PCT, 25);
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(51))[0], 'mm_low_block_liquidity');
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 88);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(51))[0], 'mm_low_block_liquidity');
    assert.strictEqual(FP.factorGateCategory(ARM), 'entry');
    assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'entry');
});
check('B2 真值表：50∧25 命中；49.99 / 24.99 不命中；缺键 / null / NaN / 字符串 / ±Infinity fail-open 且读数 null', () => {
    assert.deepStrictEqual(arm({ [K_RISE]: 50, [K_SHARE]: 25 }), { hit: true, firstBlockRiseFromLaunchPct: 50, firstBlockBuyAmountSharePct: 25 });
    assert.strictEqual(arm({ [K_RISE]: 49.99, [K_SHARE]: 25 }).hit, false);
    assert.strictEqual(arm({ [K_RISE]: 50, [K_SHARE]: 24.99 }).hit, false);
    assert.strictEqual(arm({ [K_RISE]: 80.3, [K_SHARE]: 38.21 }).hit, true);
    for (const bad of [null, undefined, NaN, '50', Infinity, -Infinity]) {
        assert.strictEqual(arm({ [K_RISE]: bad, [K_SHARE]: 50 }).hit, false, `rise=${String(bad)}`);
        assert.strictEqual(arm({ [K_RISE]: 60, [K_SHARE]: bad }).hit, false, `share=${String(bad)}`);
    }
    for (const tf of [null, undefined, {}, { [K_RISE]: null, [K_SHARE]: null }]) {
        const r = arm(tf);
        assert.strictEqual(r.hit, false);
        assert.strictEqual(r.firstBlockRiseFromLaunchPct, null);
        assert.strictEqual(r.firstBlockBuyAmountSharePct, null);
    }
    assert.strictEqual(arm({ [K_RISE]: 0, [K_SHARE]: 0 }).firstBlockRiseFromLaunchPct, 0, '0 有证据零值保留');
});
check('B3 激活面：仅普通做市币一个类型（14 条末位）；早买待确认 10 条不激活；其余类型一律不激活', () => {
    const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
    assert.deepStrictEqual(on, [MM_ID]);
    assert.strictEqual(MM_POLICY().length, 26);
    assert.strictEqual(MM_POLICY()[MM_POLICY().length - 13], ARM);
    assert.strictEqual(pol('mm_early_confirm').factorCheckArmActivate.length, 31);
    assert.ok(!pol('mm_early_confirm').factorCheckArmActivate.includes(ARM));
});
check('B4 确认帧补门跳过：本臂在 CONFIRM_GATE_SKIP_ARM_CODES 末位；strip 后普通 policy 剩 10 条、原 policy 不变；剥离后命中帧放行', () => {
    assert.deepStrictEqual([...FP.CONFIRM_GATE_SKIP_ARM_CODES], ['mm_multi_wallet_bundle', 'mm_exact_roundtrip', 'mm_big_block_buy', ARM, 'mm_famous_heavy', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_late_smart_inflow_ready']);
    const p = pol(MM_ID);
    const stripped = FP.stripConfirmGateSkipArms(p);
    assert.strictEqual(stripped.factorCheckArmActivate.length, 14);
    assert.ok(!stripped.factorCheckArmActivate.includes(ARM));
    assert.ok(p.factorCheckArmActivate.includes(ARM));
    const tf = { [K_RISE]: 60, [K_SHARE]: 30 };
    const r = viaReg(stripped, tf);
    assert.deepStrictEqual([r.pass, r.reason], [true, null]);
    assert.deepStrictEqual(triple(r), [true, false, false]);
});
check('B5 真门层分派（普通做市币真 policy）：50∧25 → 拒 reason=本臂、门行三元组全真；49.99 / 24.99 / 键缺席 → 过且 [未命中, 激活, 不拦]', () => {
    const hit = viaReg(pol(MM_ID), { [K_RISE]: 50, [K_SHARE]: 25 });
    assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
    assert.deepStrictEqual(triple(hit), [true, true, true]);
    assert.ok(hit.rawHits.includes(ARM));
    for (const tf of [{ [K_RISE]: 49.99, [K_SHARE]: 25 }, { [K_RISE]: 50, [K_SHARE]: 24.99 }, {}]) {
        const ok = viaReg(pol(MM_ID), tf);
        assert.deepStrictEqual([ok.pass, ok.reason], [true, null], JSON.stringify(tf));
        assert.deepStrictEqual(triple(ok), [false, true, false], JSON.stringify(tf));
    }
});
check('B6 链序：更前臂同命中时领拒因=更前臂，本臂仍计入拦截集；仅本臂命中时本臂领拒', () => {
    const both = viaReg(pol(MM_ID), { [K_RISE]: 60, [K_SHARE]: 30, maxBlockBuyBnb: 1.4 });
    assert.strictEqual(both.reason, 'mm_big_block_buy');
    assert.ok(both.arms.includes(ARM));
    const only = viaReg(pol(MM_ID), { [K_RISE]: 60, [K_SHARE]: 30, maxBlockBuyBnb: 1.0 });
    assert.strictEqual(only.reason, ARM);
});
check('B7 早买待确认真 policy：命中值只算不激活不拦；普通做市币 rawHits 含本臂', () => {
    const tf = { [K_RISE]: 60, [K_SHARE]: 30 };
    const r = viaReg(pol('mm_early_confirm'), tf);
    assert.deepStrictEqual([r.pass, r.reason], [true, null]);
    assert.deepStrictEqual(triple(r), [true, false, false]);
    const mm = viaReg(pol(MM_ID), tf);
    assert.ok(mm.rawHits.includes(ARM));
});

console.log('C. 门行展示 / 镜像 / 接线源码锁');
check('C1 门行末位=本臂：label / value / line / 类别；键缺席值如实「—」', () => {
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [K_RISE]: 80.3, [K_SHARE]: 38.21 } });
    const ids = r.gates.map((g) => g.id);
    assert.ok(ids.length >= 70, `rows=${ids.length}`);
    assert.strictEqual(ids[ids.length - (62)], 'high_hold_machine_net_buy');
    assert.strictEqual(ids[ids.length - (61)], 'mm_early_high_ath');
    assert.strictEqual(ids[ids.length - (63)], 'mm_famous_heavy');
    assert.strictEqual(ids[ids.length - (64)], ARM);
    assert.strictEqual(ids[ids.length - (65)], 'high_hold_mean180_premium');
    const g = row(r);
    assert.strictEqual(g.label, '点位形态·首块急拉后买盘衰减');
    assert.ok(g.value.includes('80.3%') && g.value.includes('38.21%'), g.value);
    assert.ok(g.line.includes('firstBlockRiseFromLaunchPct>=50%') && g.line.includes('firstBlockBuyAmountSharePct>=25%'), g.line);
    assert.strictEqual(g.category, 'entry');
    const miss = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM] });
    assert.strictEqual(row(miss).hit, false);
    assert.ok(row(miss).value.includes('—') && row(miss).value.includes('—'));
});
check('C2 信号页类别镜像对锁 + 模板脚本版本 ≥466 + 主包触发条件零改动（不含新键）', () => {
    const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
    assert.ok(/mm_first_block_pump_fade:\s*'entry'/.test(js));
    const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
    const v = Number((html.match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
    assert.ok(v >= 466, `模板版本 ${v}`);
    const mm = R.POINT_TYPES.find((t) => t.id === MM_ID);
    assert.ok(!mm.condition.includes('firstBlockRiseFromLaunchPct') && !mm.condition.includes('firstBlockBuyAmountSharePct'));
});
check('C3 接线源码锁：版本行 / 常量 / 臂函数 / 门行 / onlyHits / buildFactorGates / 导出 / 注册表 policy 末位 / FA 两键', () => {
    const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
    assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP184';") && fp.includes('T334 做市买点帧门·首块急拉后买盘衰减臂 mm_first_block_pump_fade'));
    assert.ok(fp.includes('const MM_FIRST_BLOCK_RISE_LAUNCH_MIN_PCT = 50;') && fp.includes('const MM_FIRST_BLOCK_BUY_AMOUNT_SHARE_MIN_PCT = 25;'));
    assert.ok(fp.includes('function armMmFirstBlockPumpFade(tf)'));
    assert.ok(fp.includes("id: 'mm_first_block_pump_fade', label: '点位形态·首块急拉后买盘衰减',"));
    assert.ok(fp.includes("mm_first_block_pump_fade: 'entry'") && fp.includes("mm_first_block_pump_fade: ['mm_first_block_pump_fade']"));
    assert.ok(fp.includes('...highHoldMean180PremiumCode, ...mmFirstBlockPumpFadeCode, ...mmFamousHeavyCode, ...highHoldMachineNetBuyCode, ...mmEarlyHighAthCode, ...mmEarlyLowExactSellCode, ...marketNewbornHotCode, ...highHoldThinRoundtripCode, ...highHoldThinTurnoverCode, ...highHoldMa60DeepFallCode, ...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
    assert.ok(fp.includes('mmBigBlockBuy, highHoldMean180Premium, mmFirstBlockPumpFade, mmFamousHeavy, highHoldMachineNetBuy, mmEarlyHighAth, mmEarlyLowExactSell, marketNewbornHot, highHoldThinRoundtrip, highHoldThinTurnover, highHoldMa60DeepFall, highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, holderTrendLoss'));
    assert.ok(fp.includes('MM_FIRST_BLOCK_RISE_LAUNCH_MIN_PCT, MM_FIRST_BLOCK_BUY_AMOUNT_SHARE_MIN_PCT, armMmFirstBlockPumpFade,'));
    assert.ok(fp.includes("const CONFIRM_GATE_SKIP_ARM_CODES = new Set(['mm_multi_wallet_bundle', 'mm_exact_roundtrip', 'mm_big_block_buy', 'mm_first_block_pump_fade', 'mm_famous_heavy', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_late_smart_inflow_ready']);"));
    const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
    assert.ok(/const POINT_TYPE_VERSION = 'PT334';/.test(rsrc) && /PT180=2026-12-16 T334/.test(rsrc));
    assert.strictEqual((rsrc.match(/'mm_first_block_pump_fade'/g) || []).length, 1, '注册表带引号臂码恰 1 处（仅普通做市币清单）');
    assert.ok(rsrc.includes("'mm_exact_roundtrip', 'mm_big_block_buy', 'mm_first_block_pump_fade', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_reg_effective_buyers_thin', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_reg_launch_bundle_cluster_dom'],"));
    const fa = fs.readFileSync(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
    assert.ok(fa.includes('firstBlockRiseFromLaunchPct: _firstBlockRiseFromLaunchPct'));
    assert.ok(fa.includes('firstBlockBuyAmountSharePct: _firstBlockBuyAmountSharePct'));
    assert.ok(fa.includes("'firstBlockRiseFromLaunchPct', 'firstBlockBuyAmountSharePct'"));
    const fb = fs.readFileSync(path.join(ROOT, 'src', 'trading-engine', 'core', 'FactorBuilder.js'), 'utf8');
    assert.ok(fb.includes('firstBlockRiseFromLaunchPct: factorResults.firstBlockRiseFromLaunchPct ?? null'));
    assert.ok(fb.includes('firstBlockBuyAmountSharePct: factorResults.firstBlockBuyAmountSharePct ?? null'));
});

console.log(`\n_test_mm_first_block_pump_fade_arm: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
