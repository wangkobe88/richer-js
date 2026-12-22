#!/usr/bin/env node
'use strict';
/**
 * P-20261222-0625-sellpoint-buy Round0e peakMcapBnb 单测（零 DB 零网络）：
 *   peakMcapBnb = round4(_relHighestPriceBnb * totalSupply)；缺失/非正 → null fail-closed。
 * 覆盖：初值 null / 条件 null 拒 / 峰更新 / sell 回落不改峰 / 尘 tick 不推进 / 新峰刷新 /
 *       totalSupply 缺失 null / 与 athVsLaunchPct 同源 / defer 两阶段一致 / full·subset·cheap Object.is。
 * 用法：node test/_test_peak_mcap_factor.cjs
 */
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src', 'strategies', 'ConditionEvaluator.js'));

const T0 = 1800000000000;
const TOKEN = '0x' + 'cd'.repeat(20);
const KEYS = ['peakMcapBnb'];
let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; console.log('  ✓', name); }
    catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const silent = { info() {}, warn() {}, error() {}, debug() {} };
function mkFA() {
    return new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, silent);
}
function newTokenFA(supply = 1e9) {
    const fa = mkFA();
    const info = { createdAtMs: T0, symbol: 'PK', platform: 'flap' };
    if (supply !== undefined) info.totalSupply = supply;
    fa.registerToken(TOKEN, info);
    return fa;
}
let seq = 0;
function tick(o = {}) {
    const s = ++seq;
    return Object.assign({
        token_address: TOKEN, trade_type: 'buy', trader_address: '0xwA', sender_address: '0xwA',
        price_bnb: 1e-6, bnb_amount: 0.1, token_amount: 100,
        block_number: 100 + s, log_index: s, timestamp: T0 + s * 1000,
        tx_hash: '0x' + s, platform: 'flap',
    }, o);
}
function feed(fa, rows, opts) {
    for (const r of rows) fa.processTick(r, Object.assign({ emitFactors: false }, opts || {}));
}
const nowOf = (fa) => T0 + 999999;

console.log('A. peakMcapBnb 真值表 / 边界 / 同源');
check('A1 空态 null；ConditionEvaluator peakMcapBnb <= 50 对 null 恒 false fail-closed', () => {
    const fa = newTokenFA();
    const f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.peakMcapBnb, null);
    const ce = new ConditionEvaluator();
    assert.strictEqual(ce.evaluate('peakMcapBnb <= 50', { peakMcapBnb: f.peakMcapBnb }), false);
    const sub = fa.buildTriggerFactorMap(TOKEN, nowOf(fa), KEYS);
    assert.strictEqual(sub.peakMcapBnb, null);
});

check('A2 首 reliable tick 赋值 round4(price*supply)；>=0.002 可靠；尘 tick 不推进', () => {
    const fa = newTokenFA(1e9);
    feed(fa, [tick({ block_number: 100, price_bnb: 5e-8, bnb_amount: 0.1, log_index: 1 })]);
    let f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.peakMcapBnb, 50, '5e-8 * 1e9 = 50');
    assert.strictEqual(new ConditionEvaluator().evaluate('peakMcapBnb <= 50', { peakMcapBnb: f.peakMcapBnb }), true, '恰线 <=50 过');

    // 尘 tick 微量但价格更高：priceReliable=false → 不更新 _relHighestPriceBnb
    feed(fa, [tick({ block_number: 101, price_bnb: 1e-5, bnb_amount: 0.001, log_index: 2 })]);
    f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.peakMcapBnb, 50, '尘 tick 不推进峰');
    assert.strictEqual(fa._states.get(TOKEN)._relHighestPriceBnb, 5e-8);
});

check('A3 新峰刷新（round4）；sell 回落不改峰；再涨创新高再刷新', () => {
    const fa = newTokenFA(1e9);
    feed(fa, [
        tick({ block_number: 100, price_bnb: 1e-6, bnb_amount: 0.1, log_index: 1 }),
        tick({ block_number: 101, price_bnb: 1.23456789e-6, bnb_amount: 0.1, log_index: 2 }),
    ]);
    let f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.peakMcapBnb, 1234.5679, 'round4(1234.56789)');
    feed(fa, [tick({ block_number: 102, trade_type: 'sell', price_bnb: 0.8e-6, bnb_amount: 0.1, log_index: 3, sender_address: '0xs1', trader_address: '0xs1' })]);
    f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.peakMcapBnb, 1234.5679, '卖出回落不改历史峰');
    feed(fa, [tick({ block_number: 103, trade_type: 'buy', price_bnb: 2e-6, bnb_amount: 0.1, log_index: 4 })]);
    f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.peakMcapBnb, 2000, '2e-6 * 1e9 = 2000');
    // 卖出方向创出可靠价新高同样推进峰（_relHighestPriceBnb 不区分买卖）
    feed(fa, [tick({ block_number: 104, trade_type: 'sell', price_bnb: 3e-6, bnb_amount: 0.1, log_index: 5, sender_address: '0xs2', trader_address: '0xs2' })]);
    f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.peakMcapBnb, 3000, 'sell 3e-6 * 1e9 = 3000 新峰');
});

check('A4 totalSupply 缺失/0 → null fail-closed', () => {
    const fa = newTokenFA(null);
    feed(fa, [tick({ block_number: 100, price_bnb: 1e-6, bnb_amount: 0.1, log_index: 1 })]);
    const f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.peakMcapBnb, null);
    const fa0 = newTokenFA(0);
    feed(fa0, [tick({ block_number: 100, price_bnb: 1e-6, bnb_amount: 0.1, log_index: 2 })]);
    assert.strictEqual(fa0.buildFactorMap(TOKEN, nowOf(fa0)).peakMcapBnb, null);
});

check('A5 与 athVsLaunchPct 同源 _relHighestPriceBnb（比值一致）', () => {
    const fa = newTokenFA(1e9);
    feed(fa, [
        tick({ block_number: 100, price_bnb: 5e-8, bnb_amount: 0.1, log_index: 1 }),
        tick({ block_number: 101, price_bnb: 1.5e-7, bnb_amount: 0.1, log_index: 2 }),
    ]);
    const st = fa._states.get(TOKEN);
    const f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(st._relHighestPriceBnb, 1.5e-7);
    assert.strictEqual(f.peakMcapBnb, parseFloat((st._relHighestPriceBnb * st.totalSupply).toFixed(4)));
    assert.strictEqual(f.peakMcapBnb, 150);
    // athVsLaunchPct = (peak/first - 1)*100 = (150/50 - 1)*100 = 200
    assert.strictEqual(f.athVsLaunchPct, 200, 'athVsLaunchPct 与 peakMcapBnb 同源比值一致');
});

check('A6 defer 两阶段一致 + full·subset·cheap 三路径 Object.is 一致', () => {
    const rows = [
        tick({ block_number: 100, price_bnb: 5e-8, bnb_amount: 0.1, log_index: 1 }),
        tick({ block_number: 101, price_bnb: 1.5e-7, bnb_amount: 0.1, log_index: 2 }),
        tick({ block_number: 102, trade_type: 'sell', price_bnb: 1e-7, bnb_amount: 0.1, log_index: 3, sender_address: '0xs1', trader_address: '0xs1' }),
    ];
    const direct = newTokenFA(1e9);
    const defer = newTokenFA(1e9);
    feed(direct, rows);
    for (const t of rows) defer.processTick(t, { deferWallet: true, emitFactors: false });
    for (const t of [...rows].reverse()) defer.applyWalletTick(t, { emitFactors: false });
    const now = nowOf(direct);
    const fd = direct.buildFactorMap(TOKEN, now);
    const ff = defer.buildFactorMap(TOKEN, now);
    assert.ok(Object.is(fd.peakMcapBnb, ff.peakMcapBnb), `defer 一致: ${fd.peakMcapBnb} vs ${ff.peakMcapBnb}`);
    assert.strictEqual(fd.peakMcapBnb, 150);
    const sub = direct.buildTriggerFactorMap(TOKEN, now, KEYS);
    const cheap = direct.buildTriggerFactorMap(TOKEN, now, new Set(FA.TRIGGER_CHEAP_KEYS));
    assert.ok(Object.is(fd.peakMcapBnb, sub.peakMcapBnb), 'full vs subset');
    assert.ok(Object.is(fd.peakMcapBnb, cheap.peakMcapBnb), 'full vs cheap');
    assert.ok(FA.TRIGGER_CHEAP_KEYS.includes('peakMcapBnb'));
    // 空态三路径 Object.is null
    const fa0 = newTokenFA(1e9);
    const f0 = fa0.buildFactorMap(TOKEN, now);
    const s0 = fa0.buildTriggerFactorMap(TOKEN, now, KEYS);
    const c0 = fa0.buildTriggerFactorMap(TOKEN, now, new Set(FA.TRIGGER_CHEAP_KEYS));
    assert.ok(Object.is(f0.peakMcapBnb, s0.peakMcapBnb) && Object.is(f0.peakMcapBnb, c0.peakMcapBnb), '空态三路径 null 一致');
});

console.log(`\n_test_peak_mcap_factor: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
