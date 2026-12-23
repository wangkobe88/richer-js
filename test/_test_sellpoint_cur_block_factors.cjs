#!/usr/bin/env node
'use strict';
/**
 * P-20261222-0625-sellpoint-buy 当前块四 FA 键单测（零 DB 零网络）：
 *   curBlockChgPct / curBlockTotalBnb / curBlockSellSharePct / curBlockSellBundleDump
 *
 * 覆盖：
 *   A. 真值表/边界/块切换/空块 carry-forward/迟到旧块/同块 chainLate/非可靠 tick（尘/outlier/chainLate）
 *   B. curBlockTotalBnb：同块累加 / 块切换清零 / 迟到旧块不变 / bnb=0 空块 / 4 位舍入 / 无块号 null
 *   C. curBlockSellSharePct：纯买 0 / 纯卖 100 / 混合与舍入 / 总量 0 null / 块切换 / 追加卖单调升
 *   D. curBlockSellBundleDump：T443 exact / loose05（含中位边界/4 钱包/sell<=buy/前买占比/单卖方大额/
 *      缺 wallet 行 fail-open 0 / 无当前块 null / 块切换只读新块 / defer 乱序收敛 / 恰计一次 / 数值 0-1）
 *   E. full vs subset vs cheap Object.is 一致（含新键在 TRIGGER_CHEAP_KEYS / 子集清单内）
 *   F. FactorBuilder 自动透传 / getFactorKeys 自动收键 / 热路径字面量锁 / 新代码禁 Date.now
 *   G. Round0e 新三键（prevBlockSellSharePct / prevBlockChgPct / sellStreakBlocks）：
 *      rollover 结算 / carry-forward / 舍入 / 连续卖主块计数与重置 / 空块跳过 / 迟到旧块 /
 *      defer 两阶段一致 / full·subset·cheap 逐键 Object.is 一致（peakMcapBnb 另有 _test_peak_mcap_factor.cjs）
 *
 * 用法：node test/_test_sellpoint_cur_block_factors.cjs
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src', 'strategies', 'ConditionEvaluator.js'));
const {
    ENTRY_SMALL_SELL_BUNDLE,
    ENTRY_SMALL_SELL_BUNDLE_LOOSE05,
} = require(path.join(ROOT, 'src', 'market-analysis', 'entry-small-sell-bundle-exit.js'));
const { buildFactorValuesForTimeSeries } = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'FactorBuilder.js'));

const FA_PATH = path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js');
const T0 = 1800000000000;
const TOKEN = '0x' + 'ab'.repeat(20);
const NEW_KEYS = ['curBlockChgPct', 'curBlockTotalBnb', 'curBlockSellSharePct', 'curBlockSellBundleDump'];

let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; console.log('  ✓', name); }
    catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}

const silent = { info() {}, warn() {}, error() {}, debug() {} };
function mkFA() {
    return new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, silent);
}
function newTokenFA() {
    const fa = mkFA();
    fa.registerToken(TOKEN, { createdAtMs: T0, totalSupply: 1e9, symbol: 'SP', platform: 'flap' });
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
function feed(fa, rows, opts) {
    for (const r of rows) fa.processTick(r, Object.assign({ emitFactors: false }, opts || {}));
}
const nowOf = (fa) => T0 + 999999;
const pick4 = (f) => ({ curBlockChgPct: f.curBlockChgPct, curBlockTotalBnb: f.curBlockTotalBnb, curBlockSellSharePct: f.curBlockSellSharePct, curBlockSellBundleDump: f.curBlockSellBundleDump });
function eq4(actual, expected, msg) {
    for (const k of NEW_KEYS) {
        assert.ok(Object.is(actual[k], expected[k]),
            `${msg}: ${k} actual=${String(actual[k])} expected=${String(expected[k])}`);
    }
}

// ─────────── A. 真值表 / 边界 / 块切换 / 非可靠 tick ───────────
console.log('A. 真值表 · 边界 · 块切换 · 非可靠 tick');
check('A1 空态四键 null；无块号 tick 不创建 _blkCur（四键仍 null fail-closed）', () => {
    const fa = newTokenFA();
    const f0 = fa.buildFactorMap(TOKEN, nowOf(fa));
    for (const k of NEW_KEYS) assert.strictEqual(f0[k], null, `空态 ${k}`);
    const st = fa._states.get(TOKEN);
    assert.strictEqual(st._blkCur, null);
    assert.strictEqual(st._prevClosedBlkClose, null);
    feed(fa, [tick({ block_number: null, log_index: null, bnb_amount: 0.5 })]);
    const f1 = fa.buildFactorMap(TOKEN, nowOf(fa));
    for (const k of NEW_KEYS) assert.strictEqual(f1[k], null, `无块号 ${k}`);
    assert.strictEqual(st._blkCur, null, '无块号 tick 不得创建 _blkCur');
});

check('A2 首块 chg=null / 块切换 chg 按可靠收盘算；-8.5 恰线过 / -8.49 不过（2 位舍入）；持平=0 / 上涨正数', () => {
    const fa = newTokenFA();
    feed(fa, [tick({ block_number: 100, price_bnb: 1e-6, bnb_amount: 0.1, log_index: 1 })]);
    let f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.curBlockChgPct, null, '首块无前收盘 → null');
    assert.strictEqual(f.curBlockTotalBnb, 0.1);
    assert.strictEqual(f.curBlockSellSharePct, 0);
    feed(fa, [tick({ block_number: 101, price_bnb: 0.915e-6, bnb_amount: 0.25, log_index: 2 })]);
    f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.curBlockChgPct, -8.5, '-8.5 边界值');
    assert.strictEqual(f.curBlockTotalBnb, 0.25, '块切换清零后只计新块');
    assert.strictEqual(f.curBlockSellSharePct, 0);
    const ce = new ConditionEvaluator();
    assert.strictEqual(ce.evaluate('curBlockChgPct <= -8.5', { curBlockChgPct: f.curBlockChgPct }), true);

    const fa2 = newTokenFA();
    feed(fa2, [
        tick({ block_number: 100, price_bnb: 1e-6, bnb_amount: 0.1, log_index: 3 }),
        tick({ block_number: 101, price_bnb: 0.9151e-6, bnb_amount: 0.1, log_index: 4 }),
    ]);
    const f2 = fa2.buildFactorMap(TOKEN, nowOf(fa2));
    assert.strictEqual(f2.curBlockChgPct, -8.49, '-8.49 舍入边界');
    assert.strictEqual(ce.evaluate('curBlockChgPct <= -8.5', { curBlockChgPct: f2.curBlockChgPct }), false);

    const faFlat = newTokenFA();
    feed(faFlat, [
        tick({ block_number: 100, price_bnb: 1e-6, bnb_amount: 0.1, log_index: 5 }),
        tick({ block_number: 101, price_bnb: 1e-6, bnb_amount: 0.1, log_index: 6 }),
    ]);
    assert.strictEqual(faFlat.buildFactorMap(TOKEN, nowOf(faFlat)).curBlockChgPct, 0, '持平=0');

    const faUp = newTokenFA();
    feed(faUp, [
        tick({ block_number: 100, price_bnb: 1e-6, bnb_amount: 0.1, log_index: 7 }),
        tick({ block_number: 101, price_bnb: 1.1e-6, bnb_amount: 0.1, log_index: 8 }),
    ]);
    assert.strictEqual(faUp.buildFactorMap(TOKEN, nowOf(faUp)).curBlockChgPct, 10, '上涨 +10%');
});

check('A3 同块多 tick：末笔可靠收盘胜；尘(<0.002)/outlier/同块 chainLate 不移动收盘但照计流量', () => {
    const fa = newTokenFA();
    feed(fa, [
        tick({ block_number: 100, trade_type: 'buy', price_bnb: 1e-6, bnb_amount: 0.1, log_index: 1 }),
        // 块 101：卖 0.9e-6 → 买 0.92e-6（最后可靠收盘）→ 尘 tick 0.5e-6（非可靠）→ outlier 1e-2（非可靠）
        tick({ block_number: 101, trade_type: 'sell', price_bnb: 0.9e-6, bnb_amount: 0.1, log_index: 2, sender_address: '0xsell1', trader_address: '0xsell1' }),
        tick({ block_number: 101, trade_type: 'buy', price_bnb: 0.92e-6, bnb_amount: 0.1, log_index: 3 }),
        tick({ block_number: 101, trade_type: 'buy', price_bnb: 0.5e-6, bnb_amount: 0.0015, log_index: 4 }),
        tick({ block_number: 101, trade_type: 'sell', price_bnb: 1e-2, bnb_amount: 0.2, log_index: 5, sender_address: '0xsell2', trader_address: '0xsell2' }),
    ]);
    let f = fa.buildFactorMap(TOKEN, nowOf(fa));
    // 收盘 = 0.92e-6（尘 0.0015 < minPriceUpdateBnb 0.002 / outlier 1e-2 均未推进 close）
    assert.strictEqual(f.curBlockChgPct, -8, '最后可靠收盘 0.92e-6 → -8.00%（非可靠 tick 未推进）');
    assert.strictEqual(f.curBlockTotalBnb, parseFloat((0.1 + 0.1 + 0.0015 + 0.2).toFixed(4)), '流量含尘/outlier');
    assert.strictEqual(f.curBlockSellSharePct, parseFloat((100 * 0.3 / 0.4015).toFixed(2)));
    // 同块 chainLate（log_index 4 <= 水位 5）：流量计入（+0.05 卖），清算价不动
    feed(fa, [tick({ block_number: 101, trade_type: 'sell', price_bnb: 0.2e-6, bnb_amount: 0.05, log_index: 4, sender_address: '0xsell3', trader_address: '0xsell3' })]);
    f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.curBlockChgPct, -8, 'chainLate 不移动收盘');
    assert.strictEqual(f.curBlockTotalBnb, parseFloat((0.4015 + 0.05).toFixed(4)), 'chainLate 照计流量');
    assert.strictEqual(f.curBlockSellSharePct, parseFloat((100 * 0.35 / 0.4515).toFixed(2)));
});

check('A4 空块（仅非可靠 tick）无可靠收盘 → chg null；下一块 carry-forward 沿用更早收盘', () => {
    const fa = newTokenFA();
    feed(fa, [
        tick({ block_number: 100, price_bnb: 1e-6, bnb_amount: 0.1, log_index: 1 }),
        tick({ block_number: 101, trade_type: 'sell', price_bnb: 0.5e-6, bnb_amount: 0.001, log_index: 2, sender_address: '0xs1', trader_address: '0xs1' }),
    ]);
    let f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.curBlockChgPct, null, '块 101 无可靠收盘 → null fail-closed');
    assert.strictEqual(f.curBlockTotalBnb, 0.001, '非可靠 tick 仍计流量');
    assert.strictEqual(f.curBlockSellSharePct, 100);
    feed(fa, [tick({ block_number: 102, price_bnb: 0.915e-6, bnb_amount: 0.1, log_index: 3 })]);
    f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.curBlockChgPct, -8.5, '块 101 carry-forward 块 100 收盘 1e-6 → 块 102 chg -8.5%');
    assert.strictEqual(f.curBlockTotalBnb, 0.1, '块 102 只计本块');
});

check('A5 迟到旧块 tick（block_number < 当前块）整段忽略：不改当前块流量/收盘/块号', () => {
    const fa = newTokenFA();
    feed(fa, [
        tick({ block_number: 100, price_bnb: 1e-6, bnb_amount: 0.1, log_index: 1 }),
        tick({ block_number: 101, price_bnb: 0.9e-6, bnb_amount: 0.1, log_index: 2 }),
        tick({ block_number: 102, trade_type: 'sell', price_bnb: 0.8e-6, bnb_amount: 0.1, log_index: 3, sender_address: '0xs1', trader_address: '0xs1' }),
    ]);
    const before = fa.buildFactorMap(TOKEN, nowOf(fa));
    feed(fa, [tick({ block_number: 101, trade_type: 'sell', price_bnb: 0.5e-6, bnb_amount: 0.5, log_index: 50 })]);
    const after = fa.buildFactorMap(TOKEN, nowOf(fa));
    eq4(after, before, '迟到旧块后四键逐位不变');
    assert.strictEqual(after.curBlockChgPct, parseFloat(((0.8 / 0.9 - 1) * 100).toFixed(2)));
    assert.strictEqual(after.curBlockTotalBnb, 0.1);
    assert.strictEqual(fa._states.get(TOKEN)._blkCur.bn, 102, '当前块号不回退');
});

check('A6 无块号 tick 在有块状态下不推进/不污染当前块（do not create/advance）', () => {
    const fa = newTokenFA();
    feed(fa, [tick({ block_number: 100, price_bnb: 1e-6, bnb_amount: 0.1, log_index: 1 })]);
    const before = fa.buildFactorMap(TOKEN, nowOf(fa));
    feed(fa, [tick({ block_number: null, log_index: null, bnb_amount: 0.5, trade_type: 'sell', price_bnb: 0.5e-6 })]);
    const after = fa.buildFactorMap(TOKEN, nowOf(fa));
    eq4(after, before, '无块号 tick 不污染当前块');
    assert.strictEqual(fa._states.get(TOKEN)._blkCur.bn, 100);
});

// ─────────── B. curBlockTotalBnb ───────────
console.log('B. curBlockTotalBnb');
check('B1 同块买卖累加 / 4 位舍入 / 块切换清零 / 0 成交块=0 / total=0 share=null', () => {
    const fa = newTokenFA();
    feed(fa, [
        tick({ block_number: 100, trade_type: 'buy', price_bnb: 1e-6, bnb_amount: 0.12345, log_index: 1 }),
        tick({ block_number: 100, trade_type: 'sell', price_bnb: 1e-6, bnb_amount: 0.00006, log_index: 2, sender_address: '0xs1', trader_address: '0xs1' }),
    ]);
    let f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.curBlockTotalBnb, 0.1235, '0.12345+0.00006 → 4 位舍入 0.1235');
    assert.strictEqual(f.curBlockSellSharePct, parseFloat((100 * 0.00006 / 0.12351).toFixed(2)));
    feed(fa, [tick({ block_number: 101, trade_type: 'buy', price_bnb: 1e-6, bnb_amount: 0.2, log_index: 3 })]);
    f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.curBlockTotalBnb, 0.2, '块切换清零');
    const fiz = newTokenFA();
    feed(fiz, [tick({ block_number: 100, trade_type: 'sell', price_bnb: 1e-6, bnb_amount: 0, log_index: 1 })]);
    f = fiz.buildFactorMap(TOKEN, nowOf(fiz));
    assert.strictEqual(f.curBlockTotalBnb, 0, '块存在但无 bnb>0 tick → 0');
    assert.strictEqual(f.curBlockSellSharePct, null, 'total=0 → share null fail-closed');
    assert.strictEqual(f.curBlockChgPct, null);
});

// ─────────── C. curBlockSellSharePct ───────────
console.log('C. curBlockSellSharePct');
check('C1 纯买 0 / 纯卖 100 / 混合精确与 2 位舍入 / 追加卖单调升 / 块切换重置', () => {
    const faBuy = newTokenFA();
    feed(faBuy, [tick({ block_number: 100, trade_type: 'buy', price_bnb: 1e-6, bnb_amount: 0.3, log_index: 1 })]);
    assert.strictEqual(faBuy.buildFactorMap(TOKEN, nowOf(faBuy)).curBlockSellSharePct, 0);
    const faSell = newTokenFA();
    feed(faSell, [tick({ block_number: 100, trade_type: 'sell', price_bnb: 1e-6, bnb_amount: 0.3, log_index: 2 })]);
    assert.strictEqual(faSell.buildFactorMap(TOKEN, nowOf(faSell)).curBlockSellSharePct, 100);
    const faMix = newTokenFA();
    feed(faMix, [
        tick({ block_number: 100, trade_type: 'buy', price_bnb: 1e-6, bnb_amount: 0.3, log_index: 3 }),
        tick({ block_number: 100, trade_type: 'sell', price_bnb: 1e-6, bnb_amount: 0.5, log_index: 4 }),
    ]);
    let f = faMix.buildFactorMap(TOKEN, nowOf(faMix));
    assert.strictEqual(f.curBlockSellSharePct, 62.5);
    feed(faMix, [tick({ block_number: 100, trade_type: 'sell', price_bnb: 1e-6, bnb_amount: 0.1, log_index: 5 })]);
    const f2 = faMix.buildFactorMap(TOKEN, nowOf(faMix));
    assert.ok(f2.curBlockSellSharePct > f.curBlockSellSharePct, '同块追加卖 → share 单调上升');
    assert.strictEqual(f2.curBlockSellSharePct, parseFloat((100 * 0.6 / 0.9).toFixed(2)));
    const faRound = newTokenFA();
    feed(faRound, [
        tick({ block_number: 100, trade_type: 'buy', price_bnb: 1e-6, bnb_amount: 0.2, log_index: 6 }),
        tick({ block_number: 100, trade_type: 'sell', price_bnb: 1e-6, bnb_amount: 0.1, log_index: 7 }),
    ]);
    assert.strictEqual(faRound.buildFactorMap(TOKEN, nowOf(faRound)).curBlockSellSharePct, 33.33);
    feed(faRound, [tick({ block_number: 101, trade_type: 'buy', price_bnb: 1e-6, bnb_amount: 0.2, log_index: 8 })]);
    assert.strictEqual(faRound.buildFactorMap(TOKEN, nowOf(faRound)).curBlockSellSharePct, 0, '新块重置');
});

// ─────────── D. curBlockSellBundleDump ───────────
console.log('D. curBlockSellBundleDump');
let dumpSeq = 700000;
function sellTick(o = {}) {
    return tick(Object.assign({ trade_type: 'sell', price_bnb: 1e-6, bnb_amount: 0.02, block_number: 200, log_index: ++dumpSeq }, o));
}
function buyTick(o = {}) {
    return tick(Object.assign({ trade_type: 'buy', price_bnb: 1e-6, bnb_amount: 0.02, block_number: 200, log_index: ++dumpSeq }, o));
}
function sellsBlock(n, amt, bn = 200, walletPrefix = '0xw') {
    const rows = [];
    for (let i = 0; i < n; i++) {
        rows.push({ trade_type: 'sell', bnb_amount: amt, block_number: bn, wallet: walletPrefix + i });
    }
    return rows;
}
function buildBlockFa(rows, opts = {}) {
    const fa = newTokenFA();
    for (const r of rows) {
        if (r.pre) {
            fa.processTick(tick({
                trade_type: 'buy', bnb_amount: r.preBnb ?? 0.01, block_number: r.preBlock ?? 199,
                price_bnb: 1e-6, log_index: ++dumpSeq, sender_address: r.wallet, trader_address: r.wallet,
            }), { emitFactors: false });
        }
        if (r.otherBuy) {
            fa.processTick(tick({
                trade_type: 'buy', bnb_amount: r.otherBuyBnb ?? r.otherBuy, block_number: r.otherBuyBlock ?? 200,
                price_bnb: 1e-6, log_index: ++dumpSeq, sender_address: '0xotherbuyer', trader_address: '0xotherbuyer',
            }), { emitFactors: false });
        }
        if (r.trade_type) {
            fa.processTick(tick({
                trade_type: r.trade_type, bnb_amount: r.bnb_amount, block_number: r.block_number ?? 200,
                price_bnb: 1e-6, log_index: ++dumpSeq, sender_address: r.wallet, trader_address: r.wallet,
            }), { emitFactors: false });
        }
        // postBuy = 同块卖出之后再买（到达序在后，仍算同块前买——firstBuyBlock=bn <= bn）
        if (r.postBuy) {
            fa.processTick(tick({
                trade_type: 'buy', bnb_amount: r.postBuyBnb ?? 0.01, block_number: r.block_number ?? 200,
                price_bnb: 1e-6, log_index: ++dumpSeq, sender_address: r.wallet, trader_address: r.wallet,
            }), { emitFactors: false });
        }
    }
    return fa;
}
function dumpOf(fa) { return fa.buildFactorMap(TOKEN, nowOf(fa)).curBlockSellBundleDump; }

check('D1 T443 exact：10 钱包 × 0.02 无前买 → 1（数值）；无前买占比恰 80%（2 前买/10）→ 1；同块首买也算前买', () => {
    // 10 wallets each sell 0.02, no prior buys → exact q=10 priorShare=0 → 1
    let fa = buildBlockFa(sellsBlock(10, 0.02).map((r) => ({ ...r })));
    let d = dumpOf(fa);
    assert.strictEqual(d, 1);
    assert.strictEqual(typeof d, 'number', '必须是数值 1 不是 boolean');
    // 2 prior buys (earlier block 199) / 10 → priorShare 0.2（恰线 <= 0.2+1e-9）→ 1
    const rows = sellsBlock(10, 0.02).map((r, i) => ({ ...r, pre: i < 2 }));
    fa = buildBlockFa(rows);
    assert.strictEqual(dumpOf(fa), 1, '前买 2/10=20% 恰线放行 exact');
    // 同块首买算前买：同一块内 w0/w1 先买（后到顺序亦同——min firstBuyBlock=bn ≤ bn）→ 仍 1
    const rows2 = sellsBlock(10, 0.02).map((r, i) => ({ ...r, postBuy: i < 2 }));
    fa = buildBlockFa(rows2);
    assert.strictEqual(dumpOf(fa), 1, '同块首买保守算前买（2/10）→ exact 1');
});

check('D2 T443 exact 阈值下方：9 钱包 / 0.014 下界外 / 0.16 上界外 / 前买占比 >20% → 0', () => {
    // 9 钱包 0.02 + 一笔 buy 0.3 使 sell(0.18) <= buy(0.3)（loose 的 sell>buy 不成立）→ exact q=9<10 → 0
    let rows = sellsBlock(9, 0.02).map((r) => ({ ...r }));
    rows.push({ otherBuy: 0.3 });
    assert.strictEqual(dumpOf(buildBlockFa(rows)), 0, '9 钱包 (q=9<10) → 0');
    // 10 钱包 0.014（<0.015 下界）：其中 3 个有前买（noPriorAll=7/10=70% <80%），exact q=0 → 0
    rows = sellsBlock(10, 0.014).map((r, i) => ({ ...r, pre: i < 3 }));
    assert.strictEqual(dumpOf(buildBlockFa(rows)), 0, '0.014 低于下界且不满足 loose → 0');
    // 10 钱包 0.16（>0.15 上界）：exact q=0，loose median 0.16 > 0.055 → 0
    rows = sellsBlock(10, 0.16).map((r) => ({ ...r }));
    assert.strictEqual(dumpOf(buildBlockFa(rows)), 0, '0.16 高于上界且 median>0.055 → 0');
    // 10 钱包 0.02 但 3 个有前买（priorShare 30% > 20%，noPriorAll 70% < 80%）→ 0
    rows = sellsBlock(10, 0.02).map((r, i) => ({ ...r, pre: i < 3 }));
    assert.strictEqual(dumpOf(buildBlockFa(rows)), 0, '前买占比 30% > 20% → 0');
});

check('D3 T4 loose05：5 钱包中位<=0.055 无前买 sell>buy → 1；中位/钱包数/sell<=buy 边界 → 0', () => {
    // 5 钱包各 0.055（中位恰线）→ loose 1
    assert.strictEqual(dumpOf(buildBlockFa(sellsBlock(5, 0.055).map((r) => ({ ...r })))), 1, '中位 0.055 恰线 → 1');
    // 5 钱包各 0.0551（中位 >0.055）→ 0
    assert.strictEqual(dumpOf(buildBlockFa(sellsBlock(5, 0.0551).map((r) => ({ ...r })))), 0, '中位 0.0551 → 0');
    // 奇数列中位 [0.01,0.02,0.055,0.08,0.1] → 0.055 → 1；[0.01,0.02,0.056,0.08,0.1] → 0
    const odd1 = [0.01, 0.02, 0.055, 0.08, 0.1].map((v, i) => ({ trade_type: 'sell', bnb_amount: v, block_number: 200, wallet: '0xo' + i }));
    assert.strictEqual(dumpOf(buildBlockFa(odd1)), 1, '奇数列中位 0.055 → 1');
    const odd2 = [0.01, 0.02, 0.056, 0.08, 0.1].map((v, i) => ({ trade_type: 'sell', bnb_amount: v, block_number: 200, wallet: '0xo' + i }));
    assert.strictEqual(dumpOf(buildBlockFa(odd2)), 0, '奇数列中位 0.056 → 0');
    // 偶数列中位取两中值平均：6 钱包 [0.05,0.05,0.05,0.06,0.06,0.06] 中位 0.055 → 1
    const even1 = [0.05, 0.05, 0.05, 0.06, 0.06, 0.06].map((v, i) => ({ trade_type: 'sell', bnb_amount: v, block_number: 200, wallet: '0xe' + i }));
    assert.strictEqual(dumpOf(buildBlockFa(even1)), 1, '偶数列平均中位 0.055 → 1');
    const even2 = [0.05, 0.05, 0.056, 0.06, 0.06, 0.06].map((v, i) => ({ trade_type: 'sell', bnb_amount: v, block_number: 200, wallet: '0xe' + i }));
    assert.strictEqual(dumpOf(buildBlockFa(even2)), 0, '偶数列平均中位 0.0555 → 0');
    // 4 钱包（<5）→ 0
    assert.strictEqual(dumpOf(buildBlockFa(sellsBlock(4, 0.03).map((r) => ({ ...r })))), 0, '4 钱包 → 0');
    // 5 钱包 sell<=buy：加一笔 0.5 buy → 0
    const rowsBuy = sellsBlock(5, 0.03).map((r) => ({ ...r }));
    rowsBuy.push({ otherBuy: 0.5 });
    assert.strictEqual(dumpOf(buildBlockFa(rowsBuy)), 0, 'sell<=buy → 0');
    // sell==buy 恰等 → 0（> 严格）
    const rowsEq = sellsBlock(5, 0.03).map((r) => ({ ...r }));
    rowsEq.push({ otherBuy: 0.15 });
    assert.strictEqual(dumpOf(buildBlockFa(rowsEq)), 0, 'sell==buy 不是 sell>buy → 0');
});

check('D4 loose05 前买占比边界：4/5=80% → 1；3/5=60% → 0；全部前买（含同块后到首买）→ 0', () => {
    // 5 钱包 0.03；1 个前买（89.999→前块 199）→ noPriorAll 4/5=0.8 恰线 → 1（sell 0.15 > buy 0.01）
    let rows = sellsBlock(5, 0.03).map((r, i) => ({ ...r, pre: i === 0, preBnb: 0.01 }));
    assert.strictEqual(dumpOf(buildBlockFa(rows)), 1, 'noPrior 4/5=80% 恰线 → 1');
    // 2 个前买 → noPrior 3/5=60% → 0
    rows = sellsBlock(5, 0.03).map((r, i) => ({ ...r, pre: i < 2, preBnb: 0.01 }));
    assert.strictEqual(dumpOf(buildBlockFa(rows)), 0, 'noPrior 3/5=60% → 0');
    // 单卖方大额 0.8 → 0
    const single = [{ trade_type: 'sell', bnb_amount: 0.8, block_number: 200, wallet: '0xwhale' }];
    assert.strictEqual(dumpOf(buildBlockFa(single)), 0, '单卖方 0.8 → 0');
    // 全部卖方前买（同块后到首买也算前买）→ 0
    rows = sellsBlock(10, 0.02).map((r) => ({ ...r, postBuy: true, postBuyBnb: 0.01 }));
    assert.strictEqual(dumpOf(buildBlockFa(rows)), 0, '全部卖方有前买 → 0');
    rows = sellsBlock(5, 0.03).map((r) => ({ ...r, postBuy: true, postBuyBnb: 0.01 }));
    assert.strictEqual(dumpOf(buildBlockFa(rows)), 0, 'loose 全部卖方前买 → 0');
});

check('D5 缺 wallet 卖行 → 0（fail-open 证据滞后）；无当前块 → null；块切换只读新块', () => {
    // 只有买行（无卖行）→ 当前块存在但无 e → 0
    const fa = newTokenFA();
    feed(fa, [buyTick({ block_number: 300, bnb_amount: 0.2 })]);
    assert.strictEqual(dumpOf(fa), 0, '无 wallet 卖行 → 0（不冒充 dump）');
    // 无当前块 → null（已在 A1 验证，显式再断一次）
    const fa0 = newTokenFA();
    assert.strictEqual(fa0.buildFactorMap(TOKEN, nowOf(fa0)).curBlockSellBundleDump, null);
    // 块 200 命中 dump=1 → 切到块 201（买 0.1）→ 读新块 201 → 0
    const rows = sellsBlock(10, 0.02).map((r) => ({ ...r }));
    const fa2 = buildBlockFa(rows);
    assert.strictEqual(dumpOf(fa2), 1);
    feed(fa2, [buyTick({ block_number: 201, bnb_amount: 0.1 })]);
    assert.strictEqual(dumpOf(fa2), 0, '块切换后只读当前块（旧块 200 的 dump 不串）');
    feed(fa2, [sellTick({ block_number: 201, bnb_amount: 0.02, sender_address: '0xw201', trader_address: '0xw201' })]);
    assert.strictEqual(dumpOf(fa2), 0, '新块仅 1 个卖方 → 0');
    assert.ok(fa2._states.get(TOKEN)._entrySmallSellBlocks.has(200), '旧块 entry 仍在表但不被当前块键读取');
});

check('D6 defer 两阶段乱序钱包段收敛 ≡ 直推；_trackEntrySmallSellBundle 每 tick 恰计一次（无重复计数）', () => {
    const rows = [
        { trade_type: 'buy', bnb_amount: 0.05, block_number: 199, wallet: '0xw0' },
        { trade_type: 'buy', bnb_amount: 0.05, block_number: 199, wallet: '0xw1' },
        // 块 200：10 卖方（前 2 个有前买 → priorShare 20% 恰线 → exact 1）
        ...sellsBlock(10, 0.02, 200, '0xw').map((r) => ({ ...r })),
        { trade_type: 'buy', bnb_amount: 0.02, block_number: 200, wallet: '0xbuyerA' },
    ];
    let tickSeq = 800000;
    const ticks = rows.map((r) => tick({
        trade_type: r.trade_type, bnb_amount: r.bnb_amount, block_number: r.block_number,
        price_bnb: 1e-6, log_index: ++tickSeq, sender_address: r.wallet, trader_address: r.wallet,
    }));
    const expectCount = rows.filter((r) => r.wallet && r.bnb_amount > 0).length;
    const faDirect = newTokenFA();
    const faDefer = newTokenFA();
    let callsDirect = 0, callsDefer = 0;
    const origD = faDirect._trackEntrySmallSellBundle.bind(faDirect);
    faDirect._trackEntrySmallSellBundle = function (...a) { callsDirect++; return origD(...a); };
    const origF = faDefer._trackEntrySmallSellBundle.bind(faDefer);
    faDefer._trackEntrySmallSellBundle = function (...a) { callsDefer++; return origF(...a); };
    for (const t of ticks) faDirect.processTick(t, { emitFactors: false });
    for (const t of ticks) faDefer.processTick(t, { deferWallet: true, emitFactors: false });
    for (const t of [...ticks].reverse()) faDefer.applyWalletTick(t, { emitFactors: false });
    assert.strictEqual(callsDirect, expectCount, '直推每 tick 恰计一次');
    assert.strictEqual(callsDefer, expectCount, 'defer 每 tick 恰计一次（价格段 0 + 钱包段 1）');
    const now = T0 + 3000000;
    const fd = faDirect.buildFactorMap(TOKEN, now);
    const ff = faDefer.buildFactorMap(TOKEN, now);
    eq4(pick4(ff), pick4(fd), 'defer 乱序回推 ≡ 直推');
    assert.strictEqual(fd.curBlockSellBundleDump, 1);
    const ed = faDirect._states.get(TOKEN)._entrySmallSellBlocks.get(200);
    const ef = faDefer._states.get(TOKEN)._entrySmallSellBlocks.get(200);
    assert.strictEqual(ef.perW.size, ed.perW.size);
    for (const [w, v] of ed.perW) assert.strictEqual(ef.perW.get(w), v, `perW ${w} 逐钱包相等`);
    assert.strictEqual(ef.qualCount, ed.qualCount);
});

check('D7 数值 0/1 严格语义：ConditionEvaluator == 是 ===（0 过 / 1 拒 / null 拒 / boolean false 也不算 0）', () => {
    const ce = new ConditionEvaluator();
    assert.strictEqual(ce.evaluate('curBlockSellBundleDump == 0', { curBlockSellBundleDump: 0 }), true);
    assert.strictEqual(ce.evaluate('curBlockSellBundleDump == 0', { curBlockSellBundleDump: 1 }), false);
    assert.strictEqual(ce.evaluate('curBlockSellBundleDump == 0', { curBlockSellBundleDump: null }), false);
    assert.strictEqual(ce.evaluate('curBlockSellBundleDump == 0', { curBlockSellBundleDump: undefined }), false);
    assert.strictEqual(ce.evaluate('curBlockSellBundleDump == 0', { curBlockSellBundleDump: false }), false, 'boolean false 不是数值 0');
    assert.strictEqual(ENTRY_SMALL_SELL_BUNDLE.MIN_WALLETS, 10);
    assert.strictEqual(ENTRY_SMALL_SELL_BUNDLE.MAX_PRIOR_BUY_SHARE, 0.2);
    assert.deepStrictEqual({ ...ENTRY_SMALL_SELL_BUNDLE_LOOSE05 }, { MIN_WALLETS: 5, MAX_MEDIAN_BNB: 0.055, MIN_NO_PRIOR_BUY_SHARE: 0.8 });
});

// ─────────── E. full / subset / cheap 一致 ───────────
console.log('E. full vs subset vs cheap Object.is 一致');
function seqTicks() {
    const rows = [];
    let li = 900000;
    const add = (o) => rows.push(tick(Object.assign({ log_index: ++li, price_bnb: 1e-6, bnb_amount: 0.1, trade_type: 'buy', block_number: 100, sender_address: '0xbuy' + (li % 3), trader_address: '0xbuy' + (li % 3) }, o)));
    add({ block_number: 100, price_bnb: 1e-6 });
    add({ block_number: 100, trade_type: 'sell', price_bnb: 0.98e-6, bnb_amount: 0.5, sender_address: '0xs1', trader_address: '0xs1' });
    for (let i = 0; i < 10; i++) add({ block_number: 101, trade_type: 'sell', price_bnb: 0.915e-6, bnb_amount: 0.02, sender_address: '0xsp' + i, trader_address: '0xsp' + i });
    add({ block_number: 101, trade_type: 'buy', price_bnb: 0.92e-6, bnb_amount: 0.2 });
    add({ block_number: 102, trade_type: 'sell', price_bnb: 0.80e-6, bnb_amount: 0.3, sender_address: '0xq1', trader_address: '0xq1' });
    add({ block_number: 102, trade_type: 'buy', price_bnb: 0.82e-6, bnb_amount: 0.1 });
    return rows;
}
check('E1 满量/子集/cheap 三路径四键逐键 Object.is 一致（含非平凡状态与空态）；新键在 TRIGGER_CHEAP_KEYS/子集清单', () => {
    const fa = newTokenFA();
    const rows = seqTicks();
    feed(fa, rows);
    const now = nowOf(fa);
    const full = fa.buildFactorMap(TOKEN, now);
    const subset = fa.buildTriggerFactorMap(TOKEN, now, NEW_KEYS);
    const cheapKeys = new Set(FA.TRIGGER_CHEAP_KEYS);
    const cheap = fa.buildTriggerFactorMap(TOKEN, now, cheapKeys);
    for (const k of NEW_KEYS) {
        assert.ok(Object.prototype.hasOwnProperty.call(full, k), `full 缺 ${k}`);
        assert.ok(Object.prototype.hasOwnProperty.call(subset, k), `subset 缺 ${k}`);
        assert.ok(Object.prototype.hasOwnProperty.call(cheap, k), `cheap 缺 ${k}`);
        assert.ok(Object.is(full[k], subset[k]), `full≠subset ${k}: ${String(full[k])} vs ${String(subset[k])}`);
        assert.ok(Object.is(full[k], cheap[k]), `full≠cheap ${k}: ${String(full[k])} vs ${String(cheap[k])}`);
        assert.ok(FA.TRIGGER_CHEAP_KEYS.includes(k), `TRIGGER_CHEAP_KEYS 缺 ${k}`);
    }
    assert.ok(full.curBlockChgPct !== null && full.curBlockTotalBnb > 0, '样本应非平凡');
    // 空态三路径 null 一致
    const fa0 = newTokenFA();
    const full0 = fa0.buildFactorMap(TOKEN, now);
    const sub0 = fa0.buildTriggerFactorMap(TOKEN, now, NEW_KEYS);
    const cheap0 = fa0.buildTriggerFactorMap(TOKEN, now, cheapKeys);
    for (const k of NEW_KEYS) {
        assert.strictEqual(full0[k], null);
        assert.ok(Object.is(full0[k], sub0[k]), `空态 full≠subset ${k}`);
        assert.ok(Object.is(full0[k], cheap0[k]), `空态 full≠cheap ${k}`);
    }
    // 源码锁：四键在 _SUBSET_FAST_KEY_LIST 中
    const src = fs.readFileSync(FA_PATH, 'utf8');
    const s0 = src.indexOf('const _SUBSET_FAST_KEY_LIST = [');
    const s1 = src.indexOf('];', s0);
    assert.ok(s0 > 0 && s1 > s0);
    const fastBlock = src.slice(s0, s1);
    for (const k of NEW_KEYS) assert.ok(fastBlock.includes(`'${k}'`), `_SUBSET_FAST_KEY_LIST 缺 ${k}`);
});

// ─────────── F. 透传 / 键集 / 热路径 / 源码锁 ───────────
console.log('F. FactorBuilder 透传 · getFactorKeys · 热路径 · 源码锁');
check('F1 getFactorKeys 自动收四键；FactorBuilder 自动透传（值/null 原样）', () => {
    const keys = new FA({}).getFactorKeys();
    for (const k of NEW_KEYS) assert.ok(keys.has(k), `getFactorKeys 缺 ${k}`);
    const sample = { curBlockChgPct: -8.5, curBlockTotalBnb: 0.47, curBlockSellSharePct: 51.8, curBlockSellBundleDump: 0 };
    const snap = buildFactorValuesForTimeSeries(sample);
    for (const k of NEW_KEYS) assert.strictEqual(snap[k], sample[k], `FactorBuilder 透传 ${k}`);
    const snapNull = buildFactorValuesForTimeSeries({ curBlockChgPct: null, curBlockTotalBnb: null, curBlockSellSharePct: null, curBlockSellBundleDump: null });
    for (const k of NEW_KEYS) assert.strictEqual(snapNull[k], null, `FactorBuilder null 保留 ${k}`);
    const fbSrc = fs.readFileSync(path.join(ROOT, 'src', 'trading-engine', 'core', 'FactorBuilder.js'), 'utf8');
    assert.ok(/for \(const \[k, v\] of Object\.entries\(factorResults\)\)/.test(fbSrc), 'FactorBuilder 自动透传循环须在场');
});

check('F2 热路径锁：四键以普通键写入 _buildFactorMap 字面量（先算 const，无对象展开）；新代码区无 Date.now', () => {
    const src = fs.readFileSync(FA_PATH, 'utf8');
    const mapStart = src.indexOf('    _buildFactorMap(state, now, opts = null) {');
    const litStart = src.indexOf('        const factors = {', mapStart);
    const litEnd = src.indexOf('\n        };', litStart);
    assert.ok(mapStart > 0 && litStart > mapStart && litEnd > litStart);
    const literal = src.slice(litStart, litEnd);
    for (const k of NEW_KEYS) assert.ok(literal.includes(`${k}: `), `因子表字面量缺普通键 ${k}`);
    assert.ok(!/\.\.\./.test(literal), '因子表字面量不得出现对象展开');
    // 新 helper 区域（_updateCurBlockTick 到 _entrySmallSellBundleFactors 注释前）禁 Date.now
    const h0 = src.indexOf('    _updateCurBlockTick(state, blockNumber, isBuy, bnbAmount, ts) {');
    const h1 = src.indexOf('T443 入场后小额捆绑砸盘读点', h0);
    assert.ok(h0 > 0 && h1 > h0, '找不到新 helper 区');
    const helperSrc = src.slice(h0, h1);
    assert.ok(!/Date\.now/.test(helperSrc), '新键写点/读点不得使用 Date.now（now 只走入参/状态）');
    assert.ok(helperSrc.includes('_curBlockSellBundleDump(state)'));
    assert.ok(helperSrc.includes('_curBlockPriceFactors(state)'));
});


// ─────────── G. Round0e 新三键（prevBlock* / sellStreakBlocks）───────────
console.log('G. Round0e prevBlockSellSharePct / prevBlockChgPct / sellStreakBlocks');
const R0E_BLOCK_KEYS = ['prevBlockSellSharePct', 'prevBlockChgPct', 'sellStreakBlocks'];
const pickR0E = (f) => ({ prevBlockSellSharePct: f.prevBlockSellSharePct, prevBlockChgPct: f.prevBlockChgPct, sellStreakBlocks: f.sellStreakBlocks });
function eqR0E(actual, expected, msg) {
    for (const k of R0E_BLOCK_KEYS) {
        assert.ok(Object.is(actual[k], expected[k]),
            `${msg}: ${k} actual=${String(actual[k])} expected=${String(expected[k])}`);
    }
}

check('G1 空态与首块：无上一闭合块 prev 两键 null / streak 0；块 rollover 在覆盖 _prevClosedBlkClose 前结算', () => {
    const fa = newTokenFA();
    let f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.prevBlockSellSharePct, null);
    assert.strictEqual(f.prevBlockChgPct, null);
    assert.strictEqual(f.sellStreakBlocks, 0);
    const ce = new ConditionEvaluator();
    assert.strictEqual(ce.evaluate('prevBlockSellSharePct >= 60', { prevBlockSellSharePct: f.prevBlockSellSharePct }), false);
    assert.strictEqual(ce.evaluate('prevBlockChgPct <= -5', { prevBlockChgPct: f.prevBlockChgPct }), false);
    assert.strictEqual(ce.evaluate('sellStreakBlocks >= 1', { sellStreakBlocks: f.sellStreakBlocks }), false);

    // 块 100：首块，买 0.1 @1e-6（首块无前收 → 块级 prev 仍空）
    feed(fa, [tick({ block_number: 100, trade_type: 'buy', price_bnb: 1e-6, bnb_amount: 0.1, log_index: 1 })]);
    const st = fa._states.get(TOKEN);
    assert.strictEqual(st._prevBlockStat, null, '当前块未闭合 → _prevBlockStat null');
    f = fa.buildFactorMap(TOKEN, nowOf(fa));
    eqR0E(pickR0E(f), { prevBlockSellSharePct: null, prevBlockChgPct: null, sellStreakBlocks: 0 }, '首块未闭合');

    // 块 101 首 tick 触发块 100 结算：块 100 纯买 → share 0；无前收 → chg null；streak 0
    feed(fa, [tick({ block_number: 101, trade_type: 'sell', price_bnb: 0.9e-6, bnb_amount: 0.3, log_index: 2, sender_address: '0xs1', trader_address: '0xs1' })]);
    f = fa.buildFactorMap(TOKEN, nowOf(fa));
    eqR0E(pickR0E(f), { prevBlockSellSharePct: 0, prevBlockChgPct: null, sellStreakBlocks: 0 }, '结算块 100');
    assert.strictEqual(f.curBlockSellSharePct, 100, '当前块 101 不受 prev 结算影响');
    // 块 101 继续：买 0.1 @0.95e-6 → 总 0.4 / 卖 0.3 → share 75；可靠收盘 0.95e-6
    feed(fa, [tick({ block_number: 101, trade_type: 'buy', price_bnb: 0.95e-6, bnb_amount: 0.1, log_index: 3 })]);
    f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(f.prevBlockSellSharePct, 0, '当前块内部 tick 不刷新 prevBlockStat');
    assert.strictEqual(st._blkCur.relClose, 0.95e-6);
});

check('G2 连续卖主块计数（>=50 口径）与重置 / prevBlockChgPct 恰线舍入 / 当前块 close 前收', () => {
    const fa = newTokenFA();
    feed(fa, [
        tick({ block_number: 100, trade_type: 'sell', price_bnb: 1e-6, bnb_amount: 0.2, log_index: 1, sender_address: '0xs1', trader_address: '0xs1' }),
        tick({ block_number: 101, trade_type: 'sell', price_bnb: 0.9e-6, bnb_amount: 0.2, log_index: 2, sender_address: '0xs2', trader_address: '0xs2' }),
    ]);
    let f = fa.buildFactorMap(TOKEN, nowOf(fa));
    eqR0E(pickR0E(f), { prevBlockSellSharePct: 100, prevBlockChgPct: null, sellStreakBlocks: 1 }, '块 100 结算 → 连续第 1 块（无前收 chg null）');
    assert.strictEqual(f.curBlockChgPct, -10, '当前块 101 chg 使用同一块100收盘');

    // 块 102 首 tick 结算块 101：prevShare 100；prevChg = (0.9/1 - 1)*100 = -10；streak 2
    feed(fa, [tick({ block_number: 102, trade_type: 'buy', price_bnb: 1e-6, bnb_amount: 0.1, log_index: 3 })]);
    f = fa.buildFactorMap(TOKEN, nowOf(fa));
    eqR0E(pickR0E(f), { prevBlockSellSharePct: 100, prevBlockChgPct: -10, sellStreakBlocks: 2 }, '块 101 结算 → 连续第 2 块');
    assert.strictEqual(f.curBlockChgPct, parseFloat(((1 / 0.9 - 1) * 100).toFixed(2)), '块 102 当前 chg 11.11');

    // 块 103 首 tick 结算块 102：纯买 share 0 → streak 重置 0；prevChg = (1/0.9-1)*100 = 11.11
    feed(fa, [tick({ block_number: 103, trade_type: 'sell', price_bnb: 0.95e-6, bnb_amount: 0.2, log_index: 4, sender_address: '0xs4', trader_address: '0xs4' })]);
    f = fa.buildFactorMap(TOKEN, nowOf(fa));
    eqR0E(pickR0E(f), { prevBlockSellSharePct: 0, prevBlockChgPct: parseFloat(((1 / 0.9 - 1) * 100).toFixed(2)), sellStreakBlocks: 0 }, '块 102 结算 → 重置');

    // 恰 50% 算卖主块（>=50 口径），49.99% 不算
    const faTh = newTokenFA();
    feed(faTh, [
        tick({ block_number: 100, trade_type: 'buy', price_bnb: 1e-6, bnb_amount: 0.5, log_index: 10 }),
        tick({ block_number: 100, trade_type: 'sell', price_bnb: 1e-6, bnb_amount: 0.5, log_index: 11, sender_address: '0xs1', trader_address: '0xs1' }),
        tick({ block_number: 101, trade_type: 'buy', price_bnb: 1e-6, bnb_amount: 0.5001, log_index: 12 }),
        tick({ block_number: 101, trade_type: 'sell', price_bnb: 1e-6, bnb_amount: 0.4999, log_index: 13, sender_address: '0xs2', trader_address: '0xs2' }),
    ]);
    // 块 101 首 tick 结算块 100：share 恰 50 → streak 1；首块无前收 → chg null
    f = faTh.buildFactorMap(TOKEN, nowOf(faTh));
    assert.strictEqual(f.prevBlockSellSharePct, 50);
    assert.strictEqual(f.prevBlockChgPct, null, '首块无前收 → null fail-closed');
    assert.strictEqual(f.sellStreakBlocks, 1, '恰 50% 计入连续卖主块');
    // 块 102 首 tick 结算块 101：share 49.99 → streak 重置 0
    feed(faTh, [tick({ block_number: 102, trade_type: 'buy', price_bnb: 1e-6, bnb_amount: 0.1, log_index: 14 })]);
    f = faTh.buildFactorMap(TOKEN, nowOf(faTh));
    assert.strictEqual(f.prevBlockSellSharePct, 49.99);
    assert.strictEqual(f.prevBlockChgPct, 0, '同价持平 0%');
    assert.strictEqual(f.sellStreakBlocks, 0, '49.99% < 50 → 重置');
    const faTh2 = newTokenFA();
    feed(faTh2, [
        tick({ block_number: 100, trade_type: 'buy', price_bnb: 1e-6, bnb_amount: 0.5, log_index: 15 }),
        tick({ block_number: 100, trade_type: 'sell', price_bnb: 1e-6, bnb_amount: 0.5, log_index: 16, sender_address: '0xs1', trader_address: '0xs1' }),
        tick({ block_number: 101, trade_type: 'buy', price_bnb: 1e-6, bnb_amount: 0.1, log_index: 17 }),
    ]);
    const fTh2 = faTh2.buildFactorMap(TOKEN, nowOf(faTh2));
    assert.strictEqual(fTh2.prevBlockSellSharePct, 50);
    assert.strictEqual(fTh2.sellStreakBlocks, 1, '恰 50% 计入连续卖主块');
});

check('G3 空块跳过（仅跳号无 tick 不重复计数）；旧块无可靠收盘 carry-forward prevChg=0；无前收 + 有收盘 → null', () => {
    // 空块跳过：块 100 → 块 101 → 直接块 105（块 102/103/104 无 tick 不虚拟结算）
    const fa = newTokenFA();
    feed(fa, [
        tick({ block_number: 100, trade_type: 'sell', price_bnb: 1e-6, bnb_amount: 0.2, log_index: 1, sender_address: '0xs1', trader_address: '0xs1' }),
        tick({ block_number: 101, trade_type: 'sell', price_bnb: 1e-6, bnb_amount: 0.2, log_index: 2, sender_address: '0xs2', trader_address: '0xs2' }),
    ]);
    const st = fa._states.get(TOKEN);
    assert.strictEqual(fa.buildFactorMap(TOKEN, nowOf(fa)).sellStreakBlocks, 1);
    feed(fa, [tick({ block_number: 105, trade_type: 'buy', price_bnb: 1e-6, bnb_amount: 0.1, log_index: 3 })]);
    const f = fa.buildFactorMap(TOKEN, nowOf(fa));
    assert.strictEqual(st._prevBlockStat.bn, 101, 'prevBlockStat = 最近有 tick 的上一闭合块');
    assert.strictEqual(f.prevBlockSellSharePct, 100);
    assert.strictEqual(f.sellStreakBlocks, 2, '只结算块 101 一次（空块 102/103/104 不计）');

    // 旧块仅尘 tick（无可靠收盘）：流量照计 share=100；closingClose carry 更早收盘 → prevChg=0
    const faCf = newTokenFA();
    feed(faCf, [
        tick({ block_number: 100, trade_type: 'buy', price_bnb: 1e-6, bnb_amount: 0.1, log_index: 10 }),
        tick({ block_number: 101, trade_type: 'sell', price_bnb: 0.5e-6, bnb_amount: 0.0015, log_index: 11, sender_address: '0xsd', trader_address: '0xsd' }),
        tick({ block_number: 102, trade_type: 'buy', price_bnb: 1.05e-6, bnb_amount: 0.1, log_index: 12 }),
    ]);
    const fcf = faCf.buildFactorMap(TOKEN, nowOf(faCf));
    assert.strictEqual(fcf.prevBlockSellSharePct, 100, '尘 tick 流量照计');
    assert.strictEqual(fcf.prevBlockChgPct, 0, '块 101 无可靠收盘 → carry 块 100 收盘 1e-6，对旧前收 1e-6 → 0%');
    assert.strictEqual(fcf.sellStreakBlocks, 1);
    assert.strictEqual(fcf.curBlockChgPct, 5, '块 102 当前 chg 对比 carry 收盘 1e-6');

    // 首块只有尘 tick（无收盘/无前收）→ 结算 prevChg null；下一块有可靠收盘后作为前收
    const faN = newTokenFA();
    feed(faN, [
        tick({ block_number: 100, trade_type: 'sell', price_bnb: 0.5e-6, bnb_amount: 0.0015, log_index: 20, sender_address: '0xsd', trader_address: '0xsd' }),
        tick({ block_number: 101, trade_type: 'buy', price_bnb: 1e-6, bnb_amount: 0.1, log_index: 21 }),
    ]);
    let fN = faN.buildFactorMap(TOKEN, nowOf(faN));
    assert.strictEqual(fN.prevBlockSellSharePct, 100, '块 100 只有尘 tick 卖 → share 100');
    assert.strictEqual(fN.prevBlockChgPct, null, '无前收 ∧ 无收盘 → null fail-closed');
    assert.strictEqual(fN.sellStreakBlocks, 1);
    feed(faN, [tick({ block_number: 102, trade_type: 'buy', price_bnb: 1.1e-6, bnb_amount: 0.1, log_index: 22 })]);
    fN = faN.buildFactorMap(TOKEN, nowOf(faN));
    assert.strictEqual(fN.prevBlockSellSharePct, 0, '块 101 纯买');
    assert.strictEqual(fN.prevBlockChgPct, null, '块 100 无收盘 → 块 101 结算仍无前收 null（不冒充）');
    assert.strictEqual(fN.sellStreakBlocks, 0, '块 101 纯买 → 重置');
    // 块 102 有可靠收盘 1.1e-6 并成为下一块前收 → 块 103 结算时 prevChg 10%
    feed(faN, [tick({ block_number: 103, trade_type: 'buy', price_bnb: 1.1e-6, bnb_amount: 0.1, log_index: 23 })]);
    fN = faN.buildFactorMap(TOKEN, nowOf(faN));
    assert.strictEqual(fN.prevBlockChgPct, 10, '(1.1/1.0 - 1)*100 = 10（块 101 收盘作前收）');
});

check('G4 迟到旧块不改 prev 状态；defer 两阶段（价格段 + 钱包段乱序回推）≡ 直推', () => {
    const fa = newTokenFA();
    feed(fa, [
        tick({ block_number: 100, trade_type: 'sell', price_bnb: 1e-6, bnb_amount: 0.2, log_index: 1, sender_address: '0xs1', trader_address: '0xs1' }),
        tick({ block_number: 101, trade_type: 'sell', price_bnb: 0.9e-6, bnb_amount: 0.2, log_index: 2, sender_address: '0xs2', trader_address: '0xs2' }),
        tick({ block_number: 102, trade_type: 'buy', price_bnb: 0.95e-6, bnb_amount: 0.1, log_index: 3 }),
    ]);
    const before = fa.buildFactorMap(TOKEN, nowOf(fa));
    feed(fa, [
        tick({ block_number: 100, trade_type: 'sell', price_bnb: 0.2e-6, bnb_amount: 0.5, log_index: 50, sender_address: '0xlate', trader_address: '0xlate' }),
        tick({ block_number: 101, trade_type: 'sell', price_bnb: 0.2e-6, bnb_amount: 0.5, log_index: 51, sender_address: '0xlate2', trader_address: '0xlate2' }),
    ]);
    const after = fa.buildFactorMap(TOKEN, nowOf(fa));
    eqR0E(pickR0E(after), pickR0E(before), '迟到旧块不改变 prev 三键');
    eq4({ curBlockChgPct: after.curBlockChgPct, curBlockTotalBnb: after.curBlockTotalBnb, curBlockSellSharePct: after.curBlockSellSharePct, curBlockSellBundleDump: after.curBlockSellBundleDump },
        { curBlockChgPct: before.curBlockChgPct, curBlockTotalBnb: before.curBlockTotalBnb, curBlockSellSharePct: before.curBlockSellSharePct, curBlockSellBundleDump: before.curBlockSellBundleDump }, '迟到旧块不改变当前块');

    const rows = seqTicks();
    const direct = newTokenFA();
    const defer = newTokenFA();
    feed(direct, rows);
    for (const t of rows) defer.processTick(t, { deferWallet: true, emitFactors: false });
    for (const t of [...rows].reverse()) defer.applyWalletTick(t, { emitFactors: false });
    const now = nowOf(direct);
    const fd = direct.buildFactorMap(TOKEN, now);
    const ff = defer.buildFactorMap(TOKEN, now);
    eqR0E(pickR0E(ff), pickR0E(fd), 'defer 乱序回推 ≡ 直推（prev 三键）');
    assert.strictEqual(fd.prevBlockSellSharePct, 50, '样本块 101 卖 0.2 / 总 0.4 = 50%');
    assert.strictEqual(fd.prevBlockChgPct, parseFloat(((0.92 / 0.98 - 1) * 100).toFixed(2)), '样本 prevChg 非平凡');
    assert.strictEqual(fd.sellStreakBlocks, 2, '块 100 卖 83.33% + 块 101 卖 50% → 连续 2');
});

check('G5 full / subset / cheap 三路径新键逐键 Object.is 一致（非平凡 + 空态 0/null）；清单与字面量/无 Date.now 源码锁', () => {
    const fa = newTokenFA();
    feed(fa, seqTicks());
    const now = nowOf(fa);
    const allKeys = ['peakMcapBnb', 'prevBlockSellSharePct', 'prevBlockChgPct', 'sellStreakBlocks'];
    const full = fa.buildFactorMap(TOKEN, now);
    const subset = fa.buildTriggerFactorMap(TOKEN, now, allKeys);
    const cheap = fa.buildTriggerFactorMap(TOKEN, now, new Set(FA.TRIGGER_CHEAP_KEYS));
    for (const k of allKeys) {
        assert.ok(Object.prototype.hasOwnProperty.call(full, k), `full 缺 ${k}`);
        assert.ok(Object.prototype.hasOwnProperty.call(subset, k), `subset 缺 ${k}`);
        assert.ok(Object.prototype.hasOwnProperty.call(cheap, k), `cheap 缺 ${k}`);
        assert.ok(Object.is(full[k], subset[k]), `full≠subset ${k}: ${String(full[k])} vs ${String(subset[k])}`);
        assert.ok(Object.is(full[k], cheap[k]), `full≠cheap ${k}: ${String(full[k])} vs ${String(cheap[k])}`);
        assert.ok(FA.TRIGGER_CHEAP_KEYS.includes(k), `TRIGGER_CHEAP_KEYS 缺 ${k}`);
    }
    assert.ok(full.peakMcapBnb > 0 && full.prevBlockSellSharePct !== null && full.prevBlockChgPct !== null && full.sellStreakBlocks === 2,
        '样本新键非平凡');
    const fa0 = newTokenFA();
    const f0 = fa0.buildFactorMap(TOKEN, now);
    const s0 = fa0.buildTriggerFactorMap(TOKEN, now, allKeys);
    const c0 = fa0.buildTriggerFactorMap(TOKEN, now, new Set(FA.TRIGGER_CHEAP_KEYS));
    for (const k of allKeys) {
        assert.ok(Object.is(f0[k], s0[k]), `空态 full≠subset ${k}`);
        assert.ok(Object.is(f0[k], c0[k]), `空态 full≠cheap ${k}`);
    }
    assert.strictEqual(f0.sellStreakBlocks, 0, '空态 sellStreakBlocks 有证据零值 0（非 null）');
    assert.strictEqual(f0.prevBlockSellSharePct, null);
    assert.strictEqual(f0.prevBlockChgPct, null);
    // FactorBuilder 时序快照自动透传（值/0/null 原样）
    const snapSample = buildFactorValuesForTimeSeries({
        peakMcapBnb: full.peakMcapBnb, prevBlockSellSharePct: full.prevBlockSellSharePct,
        prevBlockChgPct: full.prevBlockChgPct, sellStreakBlocks: full.sellStreakBlocks,
    });
    for (const k of allKeys) assert.strictEqual(snapSample[k], full[k], `FactorBuilder 透传 ${k}`);
    const snapEmpty = buildFactorValuesForTimeSeries({
        peakMcapBnb: null, prevBlockSellSharePct: null, prevBlockChgPct: null, sellStreakBlocks: 0,
    });
    assert.strictEqual(snapEmpty.peakMcapBnb, null);
    assert.strictEqual(snapEmpty.prevBlockSellSharePct, null);
    assert.strictEqual(snapEmpty.prevBlockChgPct, null);
    assert.strictEqual(snapEmpty.sellStreakBlocks, 0);

    const src = fs.readFileSync(FA_PATH, 'utf8');
    const fast0 = src.indexOf('const _SUBSET_FAST_KEY_LIST = [');
    const fast1 = src.indexOf('];', fast0);
    const fastBlock = src.slice(fast0, fast1);
    for (const k of allKeys) assert.ok(fastBlock.includes(`'${k}'`), `_SUBSET_FAST_KEY_LIST 缺 ${k}`);
    const mapStart = src.indexOf('    _buildFactorMap(state, now, opts = null) {');
    const litStart = src.indexOf('        const factors = {', mapStart);
    const litEnd = src.indexOf('\n        };', litStart);
    const literal = src.slice(litStart, litEnd);
    for (const k of allKeys) assert.ok(literal.includes(`${k}: `), `因子表字面量缺普通键 ${k}`);
    assert.ok(!/\.\.\./.test(literal), '因子表字面量不得出现对象展开');
    // 新 helper 写点/读点区禁 Date.now（_updateCurBlockTick 至 T443 注释前）
    const h0 = src.indexOf('    _updateCurBlockTick(state, blockNumber, isBuy, bnbAmount, ts) {');
    const h1 = src.indexOf('T443 入场后小额捆绑砸盘读点', h0);
    const helperSrc = src.slice(h0, h1);
    assert.ok(h0 > 0 && h1 > h0);
    assert.ok(!/Date\.now/.test(helperSrc), 'Round0e 新写点/读点不得使用 Date.now');
    assert.ok(helperSrc.includes('_prevBlockPriceFactors(state)'));
    assert.ok(helperSrc.includes('_peakMcapFactor(state)'));
});

console.log(`\n_test_sellpoint_cur_block_factors: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
