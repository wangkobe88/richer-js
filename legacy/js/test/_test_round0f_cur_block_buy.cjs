#!/usr/bin/env node
'use strict';
/**
 * P-20261222-0625-sellpoint-buy Round0f curBlockBuyBnb 单测（零 DB 零网络）：
 *   curBlockBuyBnb = round4(state._blkCur.buyBnb)（price 段纯读既有块状态；有块无买=0；无块=null fail-closed）。
 * 覆盖：空态 null / 条件 null 拒 / 多买累加与 4 位舍入 / 卖不增 / 块切换清零 / 空块 0 / 无块号 null /
 *       迟到旧块忽略 / defer 两阶段一致 / full·subset·cheap Object.is / 同源反证（total 与 sellShare） /
 *       FactorBuilder 透传 / getFactorKeys / 字面量普通键无对象展开 / 新代码禁 Date.now。
 * 用法：node test/_test_round0f_cur_block_buy.cjs
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src', 'strategies', 'ConditionEvaluator.js'));
const { buildFactorValuesForTimeSeries } = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'FactorBuilder.js'));
const FA_PATH = path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js');
const KEY = 'curBlockBuyBnb';
const T0 = 1800000000000;
const TOKEN = '0x' + 'ef'.repeat(20);
let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; console.log('  ✓', name); }
    catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const silent = { info() {}, warn() {}, error() {}, debug() {} };
function mkFA() { return new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, silent); }
function newTokenFA() {
    const fa = mkFA();
    fa.registerToken(TOKEN, { createdAtMs: T0, totalSupply: 1e9, symbol: 'CB', platform: 'flap' });
    return fa;
}
let seq = 0;
function tick(o = {}) {
    const s = ++seq;
    return Object.assign({
        token_address: TOKEN, trade_type: 'buy', trader_address: '0xwA', sender_address: '0xwA',
        price_bnb: 1e-6, bnb_amount: 0.1, token_amount: 100,
        block_number: 100, log_index: s, timestamp: T0 + s * 1000,
        tx_hash: '0x' + s, platform: 'flap',
    }, o);
}
function feed(fa, rows, opts) { for (const r of rows) fa.processTick(r, Object.assign({ emitFactors: false }, opts || {})); }
const nowOf = (fa) => T0 + 999999;

console.log('A. curBlockBuyBnb 真值表 / 边界 / 同源');
check('A1 空态 null；无块号 tick 不创建 _blkCur（仍 null）；条件裸比较 null 恒 false fail-closed', () => {
    const fa = newTokenFA();
    let f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.curBlockBuyBnb, null);
    const ce = new ConditionEvaluator();
    assert.strictEqual(ce.evaluate('curBlockBuyBnb >= 0.05', { curBlockBuyBnb: f.curBlockBuyBnb }), false);
    feed(fa, [tick({ block_number: null, log_index: null, bnb_amount: 0.5 })]);
    f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.curBlockBuyBnb, null, '无块号不创建 _blkCur');
    assert.strictEqual(fa._states.get(TOKEN)._blkCur, null);
});

check('A2 多买累加 / 卖不增 / 4 位舍入 / 条件 0.05 恰线', () => {
    const fa = newTokenFA();
    feed(fa, [
        tick({ block_number: 100, trade_type: 'buy', bnb_amount: 0.03, log_index: 1 }),
        tick({ block_number: 100, trade_type: 'buy', bnb_amount: 0.02, log_index: 2 }),
    ]);
    let f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.curBlockBuyBnb, 0.05);
    assert.strictEqual(new ConditionEvaluator().evaluate('curBlockBuyBnb >= 0.05', { curBlockBuyBnb: f.curBlockBuyBnb }), true);
    // 卖 tick 增加总流量/卖占比但不增买入额
    feed(fa, [tick({ block_number: 100, trade_type: 'sell', bnb_amount: 0.2, log_index: 3, sender_address: '0xs1', trader_address: '0xs1' })]);
    f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.curBlockBuyBnb, 0.05, '卖不增');
    assert.strictEqual(f.curBlockTotalBnb, 0.25);
    assert.strictEqual(f.curBlockSellSharePct, 80);
    // 4 位舍入
    const faR = newTokenFA();
    feed(faR, [
        tick({ block_number: 100, trade_type: 'buy', bnb_amount: 0.12345, log_index: 4 }),
        tick({ block_number: 100, trade_type: 'buy', bnb_amount: 0.00006, log_index: 5 }),
    ]);
    assert.strictEqual(faR.buildFactorMap(TOKEN, nowOf(faR)).curBlockBuyBnb, 0.1235, 'round4(0.12351)=0.1235');
    // 0.0499 不过线
    const faU = newTokenFA();
    feed(faU, [tick({ block_number: 100, trade_type: 'buy', bnb_amount: 0.0499, log_index: 6 })]);
    const fU = faU.buildFactorMap(TOKEN, nowOf(faU));
    assert.strictEqual(fU.curBlockBuyBnb, 0.0499);
    assert.strictEqual(new ConditionEvaluator().evaluate('curBlockBuyBnb >= 0.05', { curBlockBuyBnb: fU.curBlockBuyBnb }), false);
});

check('A3 块切换清零 / 新块纯卖=0 / 空块(无 bnb) =0 / 迟到旧块忽略', () => {
    const fa = newTokenFA();
    feed(fa, [tick({ block_number: 100, trade_type: 'buy', bnb_amount: 0.3, log_index: 1 })]);
    assert.strictEqual(fa.buildFactorMap(TOKEN, nowOf(fa)).curBlockBuyBnb, 0.3);
    feed(fa, [tick({ block_number: 101, trade_type: 'sell', bnb_amount: 0.2, log_index: 2, sender_address: '0xs1', trader_address: '0xs1' })]);
    let f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.curBlockBuyBnb, 0, '块切换只读新块 → 纯卖块买额 0（有证据零值）');
    feed(fa, [tick({ block_number: 101, trade_type: 'buy', bnb_amount: 0.2, log_index: 3 })]);
    f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.curBlockBuyBnb, 0.2);
    // 迟到旧块（块号 100）整段忽略，当前块 buyBnb 不变
    feed(fa, [tick({ block_number: 100, trade_type: 'buy', bnb_amount: 0.9, log_index: 50 })]);
    f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.curBlockBuyBnb, 0.2, '迟到旧块不污染当前块');
    // 空块：新块只收到 bnb=0 的买 tick
    feed(fa, [tick({ block_number: 102, trade_type: 'buy', bnb_amount: 0, log_index: 51 })]);
    f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.curBlockBuyBnb, 0, '有块无买额 → 0');
});

check('A4 同源反证：curBlockBuyBnb 与 curBlockTotalBnb / curBlockSellSharePct 同一 _blkCur 状态机（total=buy+sell）', () => {
    const fa = newTokenFA();
    const blocks = [
        tick({ block_number: 100, trade_type: 'buy', bnb_amount: 0.17, log_index: 1 }),
        tick({ block_number: 100, trade_type: 'sell', bnb_amount: 0.31, log_index: 2 }),
        tick({ block_number: 100, trade_type: 'buy', bnb_amount: 0.08, log_index: 3 }),
        tick({ block_number: 101, trade_type: 'sell', bnb_amount: 0.4, log_index: 4 }),
        tick({ block_number: 101, trade_type: 'buy', bnb_amount: 0.21, log_index: 5 }),
    ];
    feed(fa, [blocks[0], blocks[1], blocks[2]]);
    let f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.curBlockBuyBnb, 0.25);
    assert.strictEqual(f.curBlockTotalBnb, 0.56);
    assert.strictEqual(f.curBlockSellSharePct, parseFloat((100 * 0.31 / 0.56).toFixed(2)));
    // buy = total - sell；用 share 反推 sell = total*share/100，应≈buy（容忍 2 位 share 舍入）
    const sellDerived = f.curBlockTotalBnb * f.curBlockSellSharePct / 100;
    assert.ok(Math.abs((f.curBlockTotalBnb - sellDerived) - f.curBlockBuyBnb) < 0.002);
    feed(fa, [blocks[3], blocks[4]]);
    f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.curBlockBuyBnb, 0.21);
    assert.strictEqual(f.curBlockTotalBnb, 0.61);
    assert.strictEqual(f.curBlockSellSharePct, parseFloat((100 * 0.4 / 0.61).toFixed(2)));
});

check('A5 defer 两阶段一致（价格段写块买额；钱包段乱序回推不改）', () => {
    const rows = [
        tick({ block_number: 100, trade_type: 'buy', bnb_amount: 0.06, log_index: 1 }),
        tick({ block_number: 100, trade_type: 'sell', bnb_amount: 0.1, log_index: 2, sender_address: '0xs1', trader_address: '0xs1' }),
        tick({ block_number: 101, trade_type: 'buy', bnb_amount: 0.12, log_index: 3 }),
        tick({ block_number: 101, trade_type: 'buy', bnb_amount: 0.05, log_index: 4 }),
    ];
    const direct = newTokenFA();
    const defer = newTokenFA();
    feed(direct, rows);
    for (const t of rows) defer.processTick(t, { deferWallet: true, emitFactors: false });
    for (const t of [...rows].reverse()) defer.applyWalletTick(t, { emitFactors: false });
    const now = nowOf(direct);
    const fd = direct.buildFactorMap(TOKEN, now);
    const ff = defer.buildFactorMap(TOKEN, now);
    assert.ok(Object.is(fd.curBlockBuyBnb, ff.curBlockBuyBnb), `defer: ${fd.curBlockBuyBnb} vs ${ff.curBlockBuyBnb}`);
    assert.strictEqual(fd.curBlockBuyBnb, 0.17);
});

check('A6 full / subset / cheap Object.is 一致（非平凡 + 空态 null）；TRIGGER_CHEAP_KEYS / 子集清单 / FactorBuilder / getFactorKeys', () => {
    const fa = newTokenFA();
    feed(fa, [
        tick({ block_number: 100, trade_type: 'buy', bnb_amount: 0.07, log_index: 1 }),
        tick({ block_number: 100, trade_type: 'sell', bnb_amount: 0.1, log_index: 2, sender_address: '0xs1', trader_address: '0xs1' }),
        tick({ block_number: 100, trade_type: 'buy', bnb_amount: 0.03, log_index: 3 }),
    ]);
    const now = nowOf(fa);
    const full = fa.buildFactorMap(TOKEN, now);
    const subset = fa.buildTriggerFactorMap(TOKEN, now, [KEY]);
    const cheap = fa.buildTriggerFactorMap(TOKEN, now, new Set(FA.TRIGGER_CHEAP_KEYS));
    assert.ok(Object.prototype.hasOwnProperty.call(full, KEY));
    assert.ok(Object.is(full[KEY], subset[KEY]), `full≠subset ${full[KEY]} vs ${subset[KEY]}`);
    assert.ok(Object.is(full[KEY], cheap[KEY]), `full≠cheap ${full[KEY]} vs ${cheap[KEY]}`);
    assert.strictEqual(full[KEY], 0.1);
    assert.ok(FA.TRIGGER_CHEAP_KEYS.includes(KEY));
    assert.ok(new FA({}).getFactorKeys().has(KEY));
    const snap = buildFactorValuesForTimeSeries({ curBlockBuyBnb: 0.1 });
    assert.strictEqual(snap.curBlockBuyBnb, 0.1, 'FactorBuilder 自动透传');
    const snapNull = buildFactorValuesForTimeSeries({ curBlockBuyBnb: null });
    assert.strictEqual(snapNull.curBlockBuyBnb, null);
    const fa0 = newTokenFA();
    const f0 = fa0.buildFactorMap(TOKEN, now);
    const s0 = fa0.buildTriggerFactorMap(TOKEN, now, [KEY]);
    const c0 = fa0.buildTriggerFactorMap(TOKEN, now, new Set(FA.TRIGGER_CHEAP_KEYS));
    assert.strictEqual(f0[KEY], null);
    assert.ok(Object.is(f0[KEY], s0[KEY]) && Object.is(f0[KEY], c0[KEY]), '空态三路径 null 一致');
    const src = fs.readFileSync(FA_PATH, 'utf8');
    const fast0 = src.indexOf('const _SUBSET_FAST_KEY_LIST = [');
    const fast1 = src.indexOf('];', fast0);
    assert.ok(src.slice(fast0, fast1).includes(`'${KEY}'`), '_SUBSET_FAST_KEY_LIST 缺 curBlockBuyBnb');
    const cheap0 = src.indexOf('const _TRIGGER_CHEAP_KEY_LIST = [');
    const cheap1 = src.indexOf('];', cheap0);
    assert.ok(src.slice(cheap0, cheap1).includes(`'${KEY}'`), '_TRIGGER_CHEAP_KEY_LIST 缺 curBlockBuyBnb');
    const mapStart = src.indexOf('    _buildFactorMap(state, now, opts = null) {');
    const litStart = src.indexOf('        const factors = {', mapStart);
    const litEnd = src.indexOf('\n        };', litStart);
    const literal = src.slice(litStart, litEnd);
    assert.ok(literal.includes(`${KEY}: `), '因子表字面量缺普通键 curBlockBuyBnb');
    assert.ok(!/\.\.\./.test(literal), '因子表字面量不得出现对象展开');
    const h0 = src.indexOf('    _updateCurBlockTick(state, blockNumber, isBuy, bnbAmount, ts) {');
    const h1 = src.indexOf('T443 入场后小额捆绑砸盘读点', h0);
    const helperSrc = src.slice(h0, h1);
    assert.ok(h0 > 0 && h1 > h0);
    assert.ok(!/Date\.now/.test(helperSrc), 'curBlockBuyBnb 写点/读点区禁 Date.now');
    assert.ok(helperSrc.includes('_curBlockPriceFactors(state)'));
});

console.log(`\n_test_round0f_cur_block_buy: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
