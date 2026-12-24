#!/usr/bin/env node
/**
 * T363 做市币-后段做市（market_maker_late_pit / PT217 / 主包 P31）零 DB 零网络单测。
 * T363 修订（2026-12-17）：用户「形成做市币形态的窗口需要有一定长度才行；要求高一点，不应该会增加这么多交易」
 * ——窗口加长：tokenAgeSec>=90 / actTotalBnb60s>=4 / actTradesPerSec30s>=1.5 / blockGapLe1Pct64>=60 /
 * bundle2WalletBnbShareWin32Pct>=60（32 闭合买入块）/ tradedBlkWin60s>=16。
 *
 * 用户指令（2026-12-17）：「增加一个新的买入臂，理念跟做市币基本一致，但是侧重于代币发出后一段时间
 * 才形成做市形态的代币。例如 tradesPerSecSinceLaunch ≥ 1.5 / tradedBlkCount ≤ 70 需要改成基于
 * 窗口，而不是从代币发出后算。其它的因子可能也要做一些调整。」两个正例（本地真 FA 重放核实）：
 *   - SFM 0xd7ab9513476ec7f2a27b1d5965ddcfe771637777（w0 金狗，flap）：08:52:38 北京 bn139780515
 *   - 咩咩羊 0xf131160fdce2b0e6a6c4196177fcad5f6a837777（flap quote 盘）：10:15:14 北京 bn139791528
 *
 * A. 新 FA 窗口键口径：actTradesPerSec / actTradesPerSec30s / tradedBlkWin30s / tradedBlkWin60s / bundle2WalletBnbShareWinPct / bundle2WalletBnbShareWin32Pct（含边界与 defer 乱序）；
 *    子集快速路径逐键等于全量；FactorBuilder 时序快照透传
 * B. 注册表条目 PT217：active:true 缺省激活 / 判据逐字 / policy 全豁+塞单门（显式激活两臂，PT217 删 mm_heavy_sell_pressure）/ 排位紧跟 mm_early_confirm；
 *    判据引用的键全在 FA 键集；SFM / MMY 实盘帧真值表 + 每条子句边界
 * C. 两层同文：主包 P31 绑定新类型、condition ≡ 注册表、signalGate 同 P26、buyPhase first / cards 4；
 *    preFilter 红线 14（下界 90s=1.5min，不抬首回合并集下界 0.05）；validatePack 通过
 * D. 做市类型清单 4 类 + 卖侧/回补条件字面量同步（mmShapeBreak / mmStopLoss / hardStopLoss /
 *    P22 / P23 / mmBreakdownExit）+ 新类型真值表
 * E. web 收益页短名「后段做市」
 *
 * 用法：node test/_test_mm_late_type.cjs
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
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const { buildFactorValuesForTimeSeries } = require(path.join(ROOT, 'src/trading-engine/core/FactorBuilder.js'));

const LATE_ID = 'market_maker_late_pit';
const LATE = R.POINT_TYPES.find((t) => t.id === LATE_ID);
const LATE_COND = 'tokenAgeSec >= 120 '
    + 'AND tokenAgeSec < 450 AND lifetimeTradeVolumeBnb >= 4.8 '
    + 'AND actTotalBnb >= 2.5 AND actTotalBnb30s >= 2.5 AND actTotalBnb60s >= 4 '
    + 'AND actTradesPerSec >= 2.5 AND actTradesPerSec30s >= 1.5 '
    + 'AND blockGapLe1Pct16 >= 80 AND blockGapLe1Pct64 >= 60 '
    + 'AND bundle2WalletBnbShareWin32Pct >= 60 '
    + 'AND firstBlockBuySupplyPct < 25 '
    + 'AND tradedBlkWin60s >= 16 '
    + 'AND minMaxBlockSpan >= 8 '
    + 'AND priceVsMean180Pct >= 10 AND chg30Pct >= 10 '
    + 'AND athVsLaunchPct <= 300 '
    + 'AND currentVsLaunchPct <= 300';
const LATE_ARMS = ['mm_late_no_pit_drop', 'mm_exact_roundtrip', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_recent_block_rise', 'mm_top2_bundle_hold_low', 'mm_late_weak_rebound_pit', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_reg_post_gap_buy_thin']; // T384 停用 mm_famous_heavy（做市系全类型删除，代码留档休眠）；T389 追加买单额度同区间臂；PT334 末位追加既有臂 mm_reg_post_gap_buy_thin（10→11）
const LATE_POLICY = { factorCheckArms: 'skip', factorCheckArmActivate: LATE_ARMS, actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' };

let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; console.log('  ✓', name); }
    catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const noopLogger = { info() {}, warn() {}, error() {}, debug() {} };
const T0 = 1765900000000;
const ADDR = '0x' + 'ab'.repeat(20);
let seq = 0;
function mkFA(factorParams) {
    const cfg = { fourmemeWs: { maxTrackedTokens: 1000, ...(factorParams ? { factorParams } : {}) }, maintainClassifierTracks: false };
    const fa = new FA(cfg, noopLogger);
    fa.registerToken(ADDR, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'LATE', platform: 'fourmeme' });
    return fa;
}
function tick({ type = 'buy', blk, li, ts, bnb = 0.1, w = '0xw1', price = 1e-8 } = {}) {
    return {
        token_address: ADDR, trade_type: type, trader_address: w, sender_address: w,
        price_bnb: price, bnb_amount: bnb, token_amount: bnb / price,
        block_number: blk, log_index: li !== undefined ? li : ++seq,
        timestamp: ts, tx_hash: `0x${blk}_${++seq}`, platform: 'fourmeme',
    };
}

// ═══════════════════════════════════════════════════════════════════════════
console.log('A. 新 FA 窗口键口径');
check('A1 actTradesPerSec = activityWinMs 窗内笔数 ÷ 窗长（1.5 / 1.4 边界；窗外旧 tick 不计；空窗 0；factorParams 覆盖）', () => {
    const fa = mkFA();
    const now = T0 + 9000;
    const old = tick({ blk: 1, ts: now - 10000 - 1, w: '0xold' });
    fa.processTick(old, { emitFactors: false });
    for (let i = 0; i < 15; i++) {
        // 15 笔落在最近 10s 内（最后 1 笔 ts = now - 100ms ≤ now）
        fa.processTick(tick({ blk: 2 + i, ts: now - 8500 + i * 500, w: `0xw${i}` }), { emitFactors: false });
    }
    let f = fa.buildFactorMap(ADDR, now);
    assert.strictEqual(f.actTrades, 15);
    assert.strictEqual(f.actTradesPerSec, 1.5, '15 笔 / 10s = 1.5');

    const fa1 = mkFA();
    for (let i = 0; i < 14; i++) fa1.processTick(tick({ blk: 2 + i, ts: now - 8500 + i * 500, w: `0xw${i}` }), { emitFactors: false });
    assert.strictEqual(fa1.buildFactorMap(ADDR, now).actTradesPerSec, 1.4, '14 笔 / 10s = 1.4');

    const faEmpty = mkFA();
    assert.strictEqual(faEmpty.buildFactorMap(ADDR, now).actTradesPerSec, 0, '空窗有证据零值 0');

    const fa2s = mkFA({ activityWinMs: 2000 });
    for (let i = 0; i < 4; i++) fa2s.processTick(tick({ blk: 2 + i, ts: now - 1500 + i * 400, w: `0xw${i}` }), { emitFactors: false });
    for (let i = 0; i < 10; i++) fa2s.processTick(tick({ blk: 20 + i, ts: now - 2500 - i * 100, w: `0xo${i}` }), { emitFactors: false });
    assert.strictEqual(fa2s.buildFactorMap(ADDR, now).actTradesPerSec, 2, 'activityWinMs=2000：4 笔 / 2s = 2（窗外 10 笔不计）');
});

check('A1b actTradesPerSec30s = 近 30s 窗内笔数 ÷ 30（30s 窗加长版：10s 瞬时爆发放行；30s 13 笔=0.4333 <1.5 不通过）', () => {
    const fa = mkFA();
    const now = T0 + 40000;
    // 10s 内 20 笔（actTradesPerSec=2 过 10s 线）但 30s 内只有 20 笔 → 30s 笔速 0.6667 <1.5
    for (let i = 0; i < 20; i++) fa.processTick(tick({ blk: 2 + (i % 6), ts: now - 8000 + i * 350, w: `0xw${i}` }), { emitFactors: false });
    // 另外 25 笔在 30s 窗外（35~40s 前）
    for (let i = 0; i < 25; i++) fa.processTick(tick({ blk: 20 + (i % 6), ts: now - 40000 + i * 200, w: `0xo${i}` }), { emitFactors: false });
    const f = fa.buildFactorMap(ADDR, now);
    assert.strictEqual(f.actTrades, 20);
    assert.strictEqual(f.actTradesPerSec, 2);
    assert.strictEqual(f.actTradesPerSec30s, 0.6667, '20 笔 / 30s = 0.6667（窗外 25 笔不计）');

    const fa45 = mkFA();
    for (let i = 0; i < 45; i++) fa45.processTick(tick({ blk: 2 + (i % 10), ts: now - 28000 + i * 600, w: `0xw${i}` }), { emitFactors: false });
    assert.strictEqual(fa45.buildFactorMap(ADDR, now).actTradesPerSec30s, 1.5, '45 笔 / 30s = 1.5 恰线');
    const faEmpty = mkFA();
    assert.strictEqual(faEmpty.buildFactorMap(ADDR, now).actTradesPerSec30s, 0, '空窗 0');
});

check('A2 tradedBlkWin30s = 近 30s 有成交的 distinct 块数（同块多笔算 1；买卖都算；>30s 旧块不计；缺块号不计；空 0）', () => {
    const fa = mkFA();
    const now = T0 + 30000;
    // 块 100 两笔（同块同笔秒）+ 块 99 旧行（ts = now - 30001，窗外）
    fa.processTick(tick({ blk: 99, ts: now - 30001, li: 1, w: '0xold' }), { emitFactors: false });
    fa.processTick(tick({ blk: 100, ts: now - 30000, li: 2, w: '0xa' }), { emitFactors: false });
    fa.processTick(tick({ blk: 100, ts: now - 30000, li: 3, w: '0xb' }), { emitFactors: false });
    fa.processTick(tick({ type: 'sell', blk: 101, ts: now - 10000, li: 4, w: '0xc' }), { emitFactors: false });
    fa.processTick(tick({ blk: 102, ts: now - 1000, li: 5, w: '0xd' }), { emitFactors: false });
    fa.processTick(tick({ blk: null, ts: now - 500, li: 6, w: '0xe' }), { emitFactors: false });
    assert.strictEqual(fa.buildFactorMap(ADDR, now).tradedBlkWin30s, 3, '块 100/101/102（99 窗外、null 不计）');

    // now 推进 1ms：cutoff=now-29999 > 块 100 的 ts=now-30000 → 块 100 滑出 30s 窗
    assert.strictEqual(fa.buildFactorMap(ADDR, now + 1).tradedBlkWin30s, 2, '30s 窗半开：块 100 滑出');

    // 同块晚到 tick 带更大 ts → 块按最新事件 ts 计（仍算 1 块）
    fa.processTick(tick({ blk: 100, ts: now + 100, li: 7, w: '0xf' }), { emitFactors: false });
    assert.strictEqual(fa.buildFactorMap(ADDR, now + 1000).tradedBlkWin30s, 3, '同块新 ts 刷新块窗口位置、块数不重复');

    const faEmpty = mkFA();
    assert.strictEqual(faEmpty.buildFactorMap(ADDR, now).tradedBlkWin30s, 0, '无成交有证据零值 0');
});

check('A2b tradedBlkWin60s = 近 60s 有成交 distinct 块数（60s 窗加长版：30s 窗旧块仍计、60s 窗滑出）', () => {
    const fa = mkFA();
    const now = T0 + 60000;
    // 块 90 在 55s 前（30s 窗外但 60s 窗内），块 100/101 在最近 10s；块 88 在 60.001s 前（60s 窗外）
    fa.processTick(tick({ blk: 88, ts: now - 60001, li: 1, w: '0xold' }), { emitFactors: false });
    fa.processTick(tick({ blk: 90, ts: now - 55000, li: 2, w: '0xa' }), { emitFactors: false });
    fa.processTick(tick({ blk: 100, ts: now - 5000, li: 3, w: '0xb' }), { emitFactors: false });
    fa.processTick(tick({ blk: 100, ts: now - 4900, li: 4, w: '0xc' }), { emitFactors: false });
    fa.processTick(tick({ type: 'sell', blk: 101, ts: now - 1000, li: 5, w: '0xd' }), { emitFactors: false });
    const f = fa.buildFactorMap(ADDR, now);
    assert.strictEqual(f.tradedBlkWin30s, 2, '30s 窗只剩块 100/101');
    assert.strictEqual(f.tradedBlkWin60s, 3, '60s 窗含块 90/100/101（88 滑出、100 同块只算一次）');
    assert.strictEqual(fa.buildFactorMap(ADDR, now + 5000).tradedBlkWin60s, 3, 'now+5s：块 90 仍在 60s 窗边界内');
    assert.strictEqual(fa.buildFactorMap(ADDR, now + 5001).tradedBlkWin60s, 2, 'now+5001：块 90 滑出 60s 窗');
    const faEmpty = mkFA();
    assert.strictEqual(faEmpty.buildFactorMap(ADDR, now).tradedBlkWin60s, 0, '空窗 0');
});

check('A3 bundle2WalletBnbShareWinPct = 最近 16 个已闭合买入块中同块 ≥2 钱包块 BNB 占比（开着的最大块排除；无闭合块 null）', () => {
    // 无买入 / 仅开着块 → null
    const fa0 = mkFA();
    assert.strictEqual(fa0.buildFactorMap(ADDR, T0 + 100).bundle2WalletBnbShareWinPct, null, '无买入 → null');
    fa0.processTick(tick({ blk: 100, ts: T0, bnb: 0.5, w: '0xa' }), { emitFactors: false });
    fa0.processTick(tick({ blk: 100, ts: T0 + 1, bnb: 0.5, w: '0xb' }), { emitFactors: false });
    assert.strictEqual(fa0.buildFactorMap(ADDR, T0 + 100).bundle2WalletBnbShareWinPct, null, '仅最大块开着（未闭合）→ null');

    // 关闭块：100 双钱包 0.5 / 101 单钱包 0.5 → 50.00；102 开着双钱包 0.6 不计
    const fa = mkFA();
    const add = (blk, buys, ts) => {
        let li = 0;
        for (const [w, bnb] of buys) fa.processTick(tick({ blk, ts, li: ++li, bnb, w }), { emitFactors: false });
    };
    add(100, [['0xa', 0.25], ['0xb', 0.25]], T0);
    add(101, [['0xa', 0.5]], T0 + 10);
    add(102, [['0xa', 0.3], ['0xb', 0.3]], T0 + 20);
    assert.strictEqual(fa.buildFactorMap(ADDR, T0 + 100).bundle2WalletBnbShareWinPct, 50, '闭合块 100/101 = 50.00（102 未闭合不计）');

    // 103 单钱包 0.2 → 102 闭合成窗：total=0.5+0.5+0.6=1.6, two=0.5+0.6=1.1 → 68.75
    add(103, [['0xa', 0.2]], T0 + 30);
    assert.strictEqual(fa.buildFactorMap(ADDR, T0 + 100).bundle2WalletBnbShareWinPct, 68.75, '闭合块 100/101/102 = 68.75');

    // 全史占比同时在场且不同（验证窗口键独立于累计键）：全史闭合块 100/101/102（开着的 103 不计）→ 同 68.75；
    // 加块 104 使 103 落窗：全史 total=1.8 two=1.1 → 61.11；窗口仍同（<16 块）
    add(104, [['0xa', 0.1]], T0 + 40);
    const f = fa.buildFactorMap(ADDR, T0 + 100);
    assert.strictEqual(f.bundle2WalletBnbSharePct, 61.11);
    assert.strictEqual(f.bundle2WalletBnbShareWinPct, 61.11);
});

check('A4 ★16 块窗口上限：只取最近 16 个已闭合买入块（旧双钱包块滑出）；与累计占比不同', () => {
    const fa = mkFA();
    let ts = T0;
    // 块 1..4 双钱包（各 0.5+0.5=1.0），块 5..19 单钱包（各 1.0），块 20 双钱包（0.5+0.5=1.0），块 21 开着单钱包
    let li = 0;
    for (let blk = 1; blk <= 21; blk++) {
        const two = (blk <= 4) || blk === 20;
        if (two) {
            fa.processTick(tick({ blk, ts, li: ++li, bnb: 0.5, w: '0xa' }), { emitFactors: false });
            fa.processTick(tick({ blk, ts: ts + 1, li: ++li, bnb: 0.5, w: '0xb' }), { emitFactors: false });
        } else {
            fa.processTick(tick({ blk, ts, li: ++li, bnb: 1.0, w: '0xa' }), { emitFactors: false });
        }
        ts += 100;
    }
    const f = fa.buildFactorMap(ADDR, ts + 100);
    // 闭合块 = 1..20；最近 16 个 = 5..20：仅块 20 双钱包 → 1/16 = 6.25%
    assert.strictEqual(f.bundle2WalletBnbShareWinPct, 6.25, '最近 16 块里 1/16 双钱包 = 6.25');
    // 累计键（闭合块 1..20）：双钱包 1..4 + 20 = 5 块 / 20 块 = 25%
    assert.strictEqual(f.bundle2WalletBnbSharePct, 25, '累计口径 5/20 = 25（证明窗口键与累计键不同）');
    // T363 修订：Win32Pct 取最近 32 块（此例只有 20 个闭合买入块 → 与全闭合块同口径 25%）
    assert.strictEqual(f.bundle2WalletBnbShareWin32Pct, 25, '闭合块不足 32 时 Win32Pct=全部闭合块 5/20=25%');
});

check('A4b ★Win32Pct 32 块窗口：旧双钱包块在 Win16 之外、仍在 Win32 内；第 33 块后滑出', () => {
    const fa = mkFA();
    let ts = T0; let li = 0;
    // 块 1..16 双钱包（各 0.5+0.5），块 17..33 单钱包（各 1.0），块 34 开着（使 33 闭合）
    for (let blk = 1; blk <= 34; blk++) {
        const two = blk <= 16;
        if (two) {
            fa.processTick(tick({ blk, ts, li: ++li, bnb: 0.5, w: '0xa' }), { emitFactors: false });
            fa.processTick(tick({ blk, ts: ts + 1, li: ++li, bnb: 0.5, w: '0xb' }), { emitFactors: false });
        } else {
            fa.processTick(tick({ blk, ts, li: ++li, bnb: 1.0, w: '0xa' }), { emitFactors: false });
        }
        ts += 100;
    }
    const f = fa.buildFactorMap(ADDR, ts + 100);
    // 闭合块 1..33：Win16 = 块 18..33 全单 → 0%；Win32 = 块 2..33，含 15 个双钱包块（块 2..16）→ 15/32=46.88%
    assert.strictEqual(f.bundle2WalletBnbShareWinPct, 0, 'Win16 最近 16 块（18..33）全单钱包 = 0%');
    assert.strictEqual(f.bundle2WalletBnbShareWin32Pct, 46.88, 'Win32 最近 32 块（2..33）含 15 个双钱包 = 46.88%');
});

check('A5 ★两阶段喂食（deferWallet）钱包段乱序回推：窗口键与直推逐位相同（含已闭合块晚到钱包段差量修正）', () => {
    const blocks = [
        [100, [['0xa', 0.25], ['0xb', 0.25]]],
        [101, [['0xa', 0.5]]],
        [102, [['0xa', 0.3], ['0xb', 0.3]]],
        [103, [['0xa', 0.2]]],
    ];
    // 直推
    const direct = mkFA();
    let li = 0; const rows = [];
    for (const [blk, buys] of blocks) for (const [w, bnb] of buys) rows.push(tick({ blk, ts: T0 + blk, li: ++li, bnb, w }));
    for (const r of rows) direct.processTick(r, { emitFactors: false });
    const expected = direct.buildFactorMap(ADDR, T0 + 1000).bundle2WalletBnbShareWinPct;
    assert.strictEqual(expected, 68.75);

    // defer：价格段按链上序喂；钱包段乱序回推（块 103 → 102 → 101 → 100，块内逆序）
    const deferred = mkFA();
    for (const r of rows) deferred.processTick(r, { emitFactors: false, deferWallet: true });
    assert.strictEqual(rows.length, 6);
    const order = [rows[5], rows[4], rows[3], rows[2], rows[1], rows[0]]; // 103a, 102b, 102a, 101a, 100b, 100a
    for (const r of order) deferred.applyWalletTick(r);
    const got = deferred.buildFactorMap(ADDR, T0 + 1000).bundle2WalletBnbShareWinPct;
    assert.strictEqual(got, expected, '乱序 defer 读数值须与直推一致（订单无关）');

    // 对照：旧累计键在同一次乱序下也应一致（T313 续十九已修）；此处确保新键也无序相关
    assert.strictEqual(deferred.buildFactorMap(ADDR, T0 + 1000).bundle2WalletBnbSharePct,
        direct.buildFactorMap(ADDR, T0 + 1000).bundle2WalletBnbSharePct);
});

check('A6 子集快速路径（buildTriggerFactorMap）六新键逐键等于全量；FactorBuilder 时序快照透传六键', () => {
    const fa = mkFA();
    let li = 0;
    const now = T0 + 9000;
    for (let i = 0; i < 15; i++) {
        fa.processTick(tick({ blk: 10 + (i % 7), ts: now - 8000 + i * 500, li: ++li, bnb: 0.1, w: `0xw${i}` }), { emitFactors: false });
    }
    fa.processTick(tick({ blk: 8, ts: now - 100, li: ++li, bnb: 0.2, w: '0xw0' }), { emitFactors: false });
    const keys = new Set(['actTradesPerSec', 'actTradesPerSec30s', 'tradedBlkWin30s', 'tradedBlkWin60s', 'bundle2WalletBnbShareWinPct', 'bundle2WalletBnbShareWin32Pct']);
    const full = fa.buildFactorMap(ADDR, now);
    const sub = fa.buildTriggerFactorMap(ADDR, now, keys);
    assert.strictEqual(Object.keys(sub).length, 6, '真子集快速路径只返回被引用键');
    for (const k of keys) assert.ok(Object.is(full[k], sub[k]), `${k}: full=${full[k]} sub=${sub[k]}`);
    assert.strictEqual(full.actTradesPerSec, 1.6, '16 笔 / 10s = 1.6');
    assert.strictEqual(full.actTradesPerSec30s, 0.5333, '16 笔 / 30s = 0.5333');
    assert.strictEqual(full.tradedBlkWin30s, 8, '8 个 distinct 块');
    assert.strictEqual(full.tradedBlkWin60s, 8, '8 个 distinct 块（60s 窗含全部）');
    assert.notStrictEqual(full.bundle2WalletBnbShareWinPct, null);
    assert.notStrictEqual(full.bundle2WalletBnbShareWin32Pct, null);

    const snap = buildFactorValuesForTimeSeries({ actTradesPerSec: 1.5, actTradesPerSec30s: 1.5, tradedBlkWin30s: 9,
        tradedBlkWin60s: 17, bundle2WalletBnbShareWinPct: 61.5, bundle2WalletBnbShareWin32Pct: 62.5 });
    assert.strictEqual(snap.actTradesPerSec, 1.5);
    assert.strictEqual(snap.actTradesPerSec30s, 1.5);
    assert.strictEqual(snap.tradedBlkWin30s, 9);
    assert.strictEqual(snap.tradedBlkWin60s, 17);
    assert.strictEqual(snap.bundle2WalletBnbShareWinPct, 61.5);
    assert.strictEqual(snap.bundle2WalletBnbShareWin32Pct, 62.5);
    const snapNull = buildFactorValuesForTimeSeries({});
    for (const k of ['actTradesPerSec', 'actTradesPerSec30s', 'tradedBlkWin30s', 'tradedBlkWin60s', 'bundle2WalletBnbShareWinPct', 'bundle2WalletBnbShareWin32Pct']) {
        assert.strictEqual(snapNull[k], null, `${k} 缺键 → null`);
    }
});

// ═══════════════════════════════════════════════════════════════════════════
console.log('B. 注册表条目与判据真值表');
check('B1 注册表条目：PT217 / active:true 缺省激活 / label / condition ≡ 草案 / policy 全豁+塞单门（两臂）/ 排位紧跟 mm_early_confirm', () => {
    assert.ok(LATE, 'market_maker_late_pit 缺失');
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
    assert.strictEqual(LATE.policy.factorCheckArmActivate.length, 11, 'PT334：late_pit 11 臂');
    assert.strictEqual(LATE.policy.factorCheckArmActivate.slice(-1)[0], 'mm_reg_post_gap_buy_thin', 'PT334：末位 mm_reg_post_gap_buy_thin');
    assert.strictEqual(LATE.active, true, 'T363 续五落定：缺省激活');
    assert.strictEqual(LATE.label, '做市币-后段做市-每块有交易-同块钱包成对买入-台阶式拉盘-中途回调次低价坑');
    assert.strictEqual(LATE.condition, LATE_COND);
    assert.deepStrictEqual(LATE.policy, LATE_POLICY);
    assert.ok(!('premise' in LATE), '后段做市不挂买入前提确认');
    const ids = R.POINT_TYPES.map((t) => t.id);
    assert.strictEqual(ids.indexOf('late_pit_shakeout_reclaim'), ids.indexOf('mm_early_confirm') + 1, 'T387 方案A 候选臂紧随早买待确认');
    assert.strictEqual(ids.indexOf(LATE_ID), ids.indexOf('late_pit_shakeout_reclaim') + 1, 'late_pit 紧随候选臂');
    assert.strictEqual(ids[ids.indexOf(LATE_ID) + 1], 'unfired_low_activity');
    const eff = R.POINT_TYPES.filter((t) => t.active !== false).map((t) => t.id);
    assert.ok(eff.includes(LATE_ID), '缺省有效阶梯含后段做市');
});

check('B2 判据引用键全在 FA 键集；注册表自校验通过；validateCondition 通过', () => {
    const fa = new FA({}, noopLogger);
    const keys = new Set(fa.getFactorKeys());
    R.assertPointTypesValid([...keys]);
    const used = [...new Set(LATE_COND.match(/[A-Za-z_][A-Za-z0-9_]*/g))].filter((k) => !['AND', 'OR', 'IS', 'NULL', 'NOT'].includes(k));
    for (const k of used) assert.ok(keys.has(k), `判据键 ${k} 不在 FA 键集`);
    assert.deepStrictEqual(used.sort(), ['actTotalBnb', 'actTotalBnb30s', 'actTotalBnb60s', 'actTradesPerSec', 'actTradesPerSec30s',
        'athVsLaunchPct', 'blockGapLe1Pct16', 'blockGapLe1Pct64', 'bundle2WalletBnbShareWin32Pct', 'chg30Pct', 'currentVsLaunchPct', 'firstBlockBuySupplyPct',
        'lifetimeTradeVolumeBnb', 'minMaxBlockSpan', 'priceVsMean180Pct', 'tokenAgeSec', 'tradedBlkWin60s'].sort());
    const ev = new ConditionEvaluator();
    assert.strictEqual(ev.validateCondition(LATE_COND, keys).valid, true);
});

check('B3 ★正例帧真值表（PT280 T421 后）：咩咩羊原帧 actTotalBnb=1.5425/chg30Pct=5.35 被新四线拒（补足后命中）；SFM 延迟帧 age90（athVsLaunchPct=688.8）被 ath<=300 拒', () => {
    const ev = new ConditionEvaluator();
    // MMY（0xf13116…7777，flap quote 盘，2026-12-17 10:15:14 北京，age 26137s，扫帧读数）
    const mmy = {
        tokenAgeSec: 300, lifetimeTradeVolumeBnb: 50,
        actTotalBnb: 1.5425, actTotalBnb30s: 3.1056, actTotalBnb60s: 5.62,
        actTradesPerSec: 3, actTradesPerSec30s: 2.3,
        blockGapLe1Pct16: 87.5, blockGapLe1Pct64: 81.25, bundle2WalletBnbShareWin32Pct: 65.01,
        firstBlockBuySupplyPct: 9.2493, tradedBlkWin60s: 62, minMaxBlockSpan: 43,
        priceVsMean180Pct: 13.76, chg30Pct: 5.35, athVsLaunchPct: 366.2, currentVsLaunchPct: 150,
        dipActive: 1, dipTriggerDropPct: -12, dipReboundPct: 2,
    };
    // T421：原 MMY 帧被 actTotalBnb>=2.5 与 chg30Pct>=10 拒（旧线 >=1.4 / >=0 曾命中）
    assert.strictEqual(ev.evaluate(LATE_COND, mmy), false, 'MMY 原帧应按 T421 新线被拒（actTotalBnb 1.54<2.5 / chg30Pct 5.35<10）');
    assert.strictEqual(ev.evaluate(LATE_COND, { ...mmy, actTotalBnb: 2.5 }), false, '只补 actTotalBnb 仍被 chg30Pct>=10 拒');
    assert.strictEqual(ev.evaluate(LATE_COND, { ...mmy, chg30Pct: 10 }), false, '只补 chg30Pct 仍被 actTotalBnb>=2.5 拒');
    assert.strictEqual(ev.evaluate(LATE_COND, { ...mmy, actTotalBnb: 2.5, chg30Pct: 10 }), false, '补 act/chg 仍被 athVsLaunchPct=366.2 > 300 拒');
    const mmyPass = { ...mmy, actTotalBnb: 2.5, chg30Pct: 10, athVsLaunchPct: 300 };
    assert.strictEqual(ev.evaluate(LATE_COND, mmyPass), true, 'MMY 补足 actTotalBnb=2.5 / chg30Pct=10 / athVsLaunchPct=300 后应命中（其余子句不变）');
    assert.strictEqual(ev.evaluate(LATE_COND, { ...mmyPass, tokenAgeSec: 119.99 }), false, '年龄下界：age=119.99 不通过（>=120）');
    assert.strictEqual(ev.evaluate(LATE_COND, { ...mmyPass, tokenAgeSec: 120 }), true, '年龄下界：age=120 恰线通过');
    assert.strictEqual(ev.evaluate(LATE_COND, { ...mmyPass, tokenAgeSec: 449.99 }), true, '年龄上界：age=449.99 恰线通过');
    assert.strictEqual(ev.evaluate(LATE_COND, { ...mmyPass, tokenAgeSec: 450 }), false, '高龄上限：age=450 不通过（<450）');
    assert.strictEqual(ev.evaluate(LATE_COND, { ...mmyPass, tokenAgeSec: 26137 }), false, '高龄上限：老币 26137s 不通过');
    // SFM（0xd7ab95…7777，flap）：初版 age60 首帧仍被 actTradesPerSec30s>=1.5（0.9）拒，后续 age90 帧满足；
    // age90 扫帧（bn139780582，actTotalBnb 5.585 / act30 12.9243 / actPs30 3.33 / gap16 100 / b2w32 86.2 / blkW60 47 / pv82.47 / chg30 104.02）满足判据
    const sfmDelay = {
        tokenAgeSec: 120, lifetimeTradeVolumeBnb: 30,
        actTotalBnb: 5.585, actTotalBnb30s: 12.9243, actTotalBnb60s: 16.0,
        actTradesPerSec: 4.5, actTradesPerSec30s: 3.33,
        blockGapLe1Pct16: 100, blockGapLe1Pct64: 85.0, bundle2WalletBnbShareWin32Pct: 86.2,
        firstBlockBuySupplyPct: 2.2018, tradedBlkWin60s: 47, minMaxBlockSpan: 55,
        priceVsMean180Pct: 82.47, chg30Pct: 104.02, athVsLaunchPct: 688.8, currentVsLaunchPct: 230,
        dipActive: 1, dipTriggerDropPct: -12, dipReboundPct: 2,
    };
    assert.strictEqual(ev.evaluate(LATE_COND, sfmDelay), false, 'SFM 延迟帧被 athVsLaunchPct<=300 高买上限拒（688.8；旧 500 已拒，PT280 更严）');
    // 反证：SFM 初版 age60 首帧被 age>=90 拒绝（PT211 另被 30s 笔速 0.9<1.5 拒）
    const sfmOld = { ...sfmDelay, tokenAgeSec: 60, athVsLaunchPct: 150, actTotalBnb: 3.10458, actTotalBnb30s: 3.70454, actTotalBnb60s: 5.51,
        actTradesPerSec: 2, actTradesPerSec30s: 0.9, tradedBlkWin60s: 19, bundle2WalletBnbShareWin32Pct: 62.97,
        blockGapLe1Pct64: 76.74, minMaxBlockSpan: 19, priceVsMean180Pct: 57.4, chg30Pct: 101.29, currentVsLaunchPct: 120,
        dipActive: 1, dipTriggerDropPct: -12, dipReboundPct: 2 };
    assert.strictEqual(ev.evaluate(LATE_COND, sfmOld), false, 'SFM 初版首帧（age60）不即时触发');
});

check('B4 每条子句边界（含等号/严格不等/null fail-closed）：恰线通过、差 0.01 不通过', () => {
    const ev = new ConditionEvaluator();
    const base = {
        tokenAgeSec: 120, lifetimeTradeVolumeBnb: 4.8,
        actTotalBnb: 2.5, actTotalBnb30s: 2.5, actTotalBnb60s: 4,
        actTradesPerSec: 2.5, actTradesPerSec30s: 1.5,
        blockGapLe1Pct16: 80, blockGapLe1Pct64: 60, bundle2WalletBnbShareWin32Pct: 60,
        firstBlockBuySupplyPct: 24.99, tradedBlkWin60s: 16,
        minMaxBlockSpan: 8, priceVsMean180Pct: 10, chg30Pct: 10, athVsLaunchPct: 300, currentVsLaunchPct: 300,
    };
    assert.strictEqual(ev.evaluate(LATE_COND, base), true, '全部恰线应通过（<25 与 >= 含等号）');
    const failCases = [
        ['tokenAgeSec', 119.99], ['tokenAgeSec', 450], ['lifetimeTradeVolumeBnb', 4.79],
        ['actTotalBnb', 2.49], ['actTotalBnb30s', 2.49], ['actTotalBnb60s', 3.99],
        ['actTradesPerSec', 2.49], ['actTradesPerSec30s', 1.49],
        ['blockGapLe1Pct16', 79.99], ['blockGapLe1Pct64', 59.99], ['bundle2WalletBnbShareWin32Pct', 59.99],
        ['firstBlockBuySupplyPct', 25], ['tradedBlkWin60s', 15],
        ['minMaxBlockSpan', 7], ['priceVsMean180Pct', 9.99], ['chg30Pct', 9.99], ['athVsLaunchPct', 300.01], ['currentVsLaunchPct', 300.01],
    ];
    for (const [k, v] of failCases) {
        assert.strictEqual(ev.evaluate(LATE_COND, { ...base, [k]: v }), false, `${k}=${v} 应不通过`);
    }
    for (const k of ['tokenAgeSec', 'lifetimeTradeVolumeBnb',
        'actTotalBnb', 'actTradesPerSec', 'chg30Pct',
        'actTradesPerSec30s', 'actTotalBnb60s', 'blockGapLe1Pct64',
        'bundle2WalletBnbShareWin32Pct', 'tradedBlkWin60s', 'priceVsMean180Pct', 'athVsLaunchPct', 'currentVsLaunchPct']) {
        assert.strictEqual(ev.evaluate(LATE_COND, { ...base, [k]: null }), false, `${k}=null fail-closed`);
    }
});

check('B5 policy 经决策核：显式激活两臂（原数往返 / 连续小额多钱包捆绑块；PT217 删卖压偏重臂、T384 停 famous 过重臂）+ AF pass + cheat skip + BP stuffingOnly；命中激活臂拒，卖压偏重/famous/其余做市臂命中不拦，塞单门仍拦', () => {
    const act = GL.resolveGateActivation(LATE.policy);
    assert.deepStrictEqual([act.fp, act.fpActiveArms, act.af, act.cheat, act.bp], ['skip', LATE_ARMS, 'pass', 'skip', 'stuffingOnly']);
    assert.deepStrictEqual(act.fpExempt, []);

    const snap = {
        ticks: 40, anchorTickCount: 40, ageSec: 90,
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
    const prep = { ok: true, token: '0x' + 'ab'.repeat(20), snapshot: snap, pull: { anchorTickCount: 40, capped: false, partial: false }, meta: {} };
    const AF_RAW = { status: 'assessed', path: 'mid_full', act: 'mid', sbw: 'none', arm: null };
    const CHEAT_RAW = { status: 'analyzed', grade: 'healthy', reasons: [], levels: { stallBurstWave: null }, model: 'factor@CF1' };
    const BP_RAW = { status: 'assessed', assessment: { bucket: 'neutral', prob: null, rule: 'policy_stuffing_only' }, dimensions: null, anchors: null, model: 'BPF3', usage: null, stuffingEqWallets: 0 };
    const evalDec = (tf, bp = BP_RAW) => {
        const fp = { status: 'assessed', ...FP.evaluateFactorPreBuy(snap, { trendFactors: tf, armAllow: act.fpActiveArms }) };
        return { fp, dec: GL.decideGateLayer({ activation: act, prep, fp, af: AF_RAW, cheat: CHEAT_RAW, bp }) };
    };
    // 干净帧：过
    const clean = evalDec({});
    assert.deepStrictEqual([clean.fp.pass, clean.dec.pass, clean.dec.primary], [true, true, null]);
    // 激活两臂逐条：触发帧当场拒（armed 模式只拦激活臂）；PT217：卖压偏重臂已从本类型 policy 删除 → 命中也不拦
    const h = evalDec({ blkNetBuyRatioPct: -20, currentVsLaunchPct: 150 });
    assert.deepStrictEqual([h.fp.pass, h.dec.pass, h.dec.primary], [true, true, null], 'PT217 卖压偏重臂不在后段做市激活清单 → 命中只展示不拦');
    assert.ok(!act.fpActiveArms.includes('mm_heavy_sell_pressure'), '卖压偏重臂不在后段做市激活清单');
    const hEx = evalDec({ blkNetBuyRatioPct: -20, currentVsLaunchPct: 100 });
    assert.deepStrictEqual([hEx.fp.pass, hEx.dec.pass], [true, true]);
    const ex = evalDec({ exactRoundTripSellSharePct: 90, crossWalletExactSellCount: 2 });
    assert.deepStrictEqual([ex.fp.pass, ex.fp.reason, ex.dec.pass, ex.dec.primary], [false, 'mm_exact_roundtrip', false, { gate: 'fp', code: 'factor_gate_mm_exact_roundtrip' }]);
    // PT334 新增激活臂 mm_reg_post_gap_buy_thin：上涨腿断档后买盘薄 → 触发帧当场拒；证据门 maxGap=0 fail-open 放行
    const gap = evalDec({ legPostGapBuyBnb: 0.4924, legMaxGapSec: 4 });
    assert.deepStrictEqual([gap.fp.pass, gap.fp.reason, gap.dec.pass, gap.dec.primary], [false, 'mm_reg_post_gap_buy_thin', false, { gate: 'fp', code: 'factor_gate_mm_reg_post_gap_buy_thin' }]);
    const noGap = evalDec({ legPostGapBuyBnb: 0.1, legMaxGapSec: 0 });
    assert.deepStrictEqual([noGap.fp.pass, noGap.dec.pass], [true, true], 'maxGap=0 无空档证据 → fail-open');
    const winGap = evalDec({ legPostGapBuyBnb: 0.6188, legMaxGapSec: 4 });
    assert.deepStrictEqual([winGap.fp.pass, winGap.dec.pass], [true, true], '空档后买盘充足（0.6188 > 0.594）→ 放行');
    const fam = evalDec({ famousBuySharePct: 12 });
    assert.deepStrictEqual([fam.fp.pass, fam.dec.pass, fam.dec.primary], [true, true, null], 'T384 停用 famous 臂后命中只展示不拦');
    assert.ok(!act.fpActiveArms.includes('mm_famous_heavy'), 'famous 臂不在后段做市激活清单');
    // 未激活做市臂（如卖压偏重〔PT217 起〕/ 巨大购买块 / 臭名昭著 / 快速拉盘等）命中不拦（policy 只挂两条）
    const un = evalDec({ notoriousWalletCircPct: 15, notoriousWalletSupplyPct: 10, maxBlockBuyBnb: 3.2, dumpingBuyerMaxBuyBnb: 1.6, dumpingBuyerLastSellSec: 3,
        bundle2WalletBnbSharePct: 95.45, tradedBlkChg10Pct: 124.46, riseConcentrationPct: 100, tradesNetBuyRatioLongWin: 90 });
    assert.deepStrictEqual([un.fp.pass, un.dec.pass, un.dec.primary], [true, true, null], '未激活做市臂命中只展示不拦');
    // BP 塞单门仍在：BP 桶 poor → 仍拒
    const bpPoor = { ...BP_RAW, assessment: { bucket: 'poor', prob: 0.9, rule: 'r' } };
    const cleanPoor = evalDec({}, bpPoor);
    assert.deepStrictEqual([cleanPoor.dec.pass, cleanPoor.dec.primary], [false, { gate: 'bp', code: 'bp_gate_assessment' }], 'BP 桶 poor 仍拦（塞单门在场）');
    // 对照：普通做市币同一张「未激活臂全命中」因子表被常规做市币自身激活臂拦
    const reg = R.POINT_TYPES.find((t) => t.id === 'market_maker_regular_pit');
    const actReg = GL.resolveGateActivation(reg.policy);
    const tfAll = { notoriousWalletCircPct: 15, notoriousWalletSupplyPct: 10, maxBlockBuyBnb: 3.2, dumpingBuyerMaxBuyBnb: 1.6, dumpingBuyerLastSellSec: 3,
        bundle2WalletBnbSharePct: 95.45, tradedBlkChg10Pct: 124.46, riseConcentrationPct: 100, tradesNetBuyRatioLongWin: 90 };
    const fpRegRaw = FP.evaluateFactorPreBuy(snap, { trendFactors: tfAll, armAllow: actReg.fpActiveArms });
    assert.strictEqual(fpRegRaw.pass, false, '对照：普通做市币激活臂对同一因子表命中');
});

check('B6 PT334 激活面与非目标不变：mm_reg_post_gap_buy_thin 激活方=regular_pit+late_pit；late_pit 11 臂末位；非目标类型 policy 逐位不变', () => {
    const activators = (arm) => R.POINT_TYPES.filter((t) => ((t.policy && t.policy.factorCheckArmActivate) || []).includes(arm)).map((t) => t.id);
    assert.deepStrictEqual(activators('mm_reg_post_gap_buy_thin'), ['market_maker_regular_pit', 'market_maker_late_pit'], '该臂激活方=普通做市币+后段做市');
    assert.strictEqual(LATE.policy.factorCheckArmActivate.length, 11);
    assert.strictEqual(LATE.policy.factorCheckArmActivate.slice(-1)[0], 'mm_reg_post_gap_buy_thin');
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has('mm_reg_post_gap_buy_thin'), '既存显式激活臂登记不变');
    // 非目标类型逐位不变：regular_pit 仍 28 臂、末位不变；mm_early_confirm 仍 35 臂
    const reg = R.POINT_TYPES.find((t) => t.id === 'market_maker_regular_pit');
    const early = R.POINT_TYPES.find((t) => t.id === 'mm_early_confirm');
    assert.strictEqual(reg.policy.factorCheckArmActivate.length, 28);
    assert.strictEqual(reg.policy.factorCheckArmActivate.slice(-1)[0], 'mm_reg_launch_bundle_cluster_dom', 'regular_pit 末位不变');
    assert.strictEqual(early.policy.factorCheckArmActivate.length, 35);
    const cand = R.POINT_TYPES.find((t) => t.id === 'late_pit_shakeout_reclaim');
    assert.ok(!cand.policy.factorCheckArmActivate.includes('mm_reg_post_gap_buy_thin'), '非目标 sibling 候选不激活');
});
// ═══════════════════════════════════════════════════════════════════════════
console.log('C. 两层同文（注册表 ↔ 主包 P31）与 preFilter 红线 14');
const byPrio = (n) => PACK.buyLegs.find((l) => l.priority === n);
const L31 = byPrio(31);
const L26 = byPrio(26);
check('C1 ★P31：追加末位 / 绑定 market_maker_late_pit / condition ≡ 注册表 / buyPhase first / maxExecutions null / cards 4 / signalGate 同 P26', () => {
    assert.ok(L31, '缺 P31');
    assert.strictEqual(PACK.buyLegs.length, 22);
    assert.strictEqual(PACK.buyLegs[PACK.buyLegs.length - 16], L31, 'P31 在 P32 候选腿之前');
    assert.strictEqual(PACK.buyLegs[PACK.buyLegs.length - 15].priority, 32, 'T387 方案A 新增候选买腿 P32');
    assert.strictEqual(PACK.buyLegs[PACK.buyLegs.length - 14].priority, 21, 'T409 新增 P21 低位做市币');
    assert.strictEqual(PACK.buyLegs[PACK.buyLegs.length - 13].priority, 24, 'T429 新增 P24 早买多渠道强动能末位区');
    assert.strictEqual(PACK.buyLegs[PACK.buyLegs.length - 12].priority, 25, 'T429 新增 P25 高位强势换手不过热末位');
    assert.strictEqual(PACK.buyLegs[PACK.buyLegs.length - 11].priority, 33, 'T447 新增 P33 回落再启末位');
    assert.strictEqual(PACK.buyLegs[PACK.buyLegs.length - 10].priority, 34, '落定 B 新增 P34 repeat 末位');
    assert.strictEqual(PACK.buyLegs[PACK.buyLegs.length - 9].priority, 28, 'P-20261222-0625 卖点早买 P28');
    assert.strictEqual(PACK.buyLegs[PACK.buyLegs.length - 8].priority, 35, 'Round0d P35 卖点派发');
    assert.strictEqual(PACK.buyLegs[PACK.buyLegs.length - 7].priority, 36, 'Round0e P36 卖点峰限');
    assert.strictEqual(PACK.buyLegs[PACK.buyLegs.length - 6].priority, 37, 'Round0e P37 承接反弹');
    assert.strictEqual(PACK.buyLegs[PACK.buyLegs.length - 5].priority, 38, 'Round0f P38 卖点买额');
    assert.strictEqual(PACK.buyLegs[PACK.buyLegs.length - 4].priority, 39, 'Round0f P39 做市承接');
    assert.strictEqual(PACK.buyLegs[PACK.buyLegs.length - 3].priority, 40, 'Round0g P40 卖点精选');
    assert.strictEqual(PACK.buyLegs[PACK.buyLegs.length - 2].priority, 30, 'P-20261223-0157 epr_absorption P30');
    assert.strictEqual(PACK.buyLegs[PACK.buyLegs.length - 1].priority, 41, 'P-20261223-0927 mm_early_organic_absorption 新增臂 P41（未激活）');
    assert.strictEqual(L31.action, 'buy');
    assert.strictEqual(L31.pointType, LATE_ID);
    assert.strictEqual(L31.condition, LATE.condition, '两层逐字同文');
    assert.strictEqual(L31.buyPhase, 'first');
    assert.strictEqual(L31.maxExecutions, null);
    assert.strictEqual(L31.cards, 4);
    assert.deepStrictEqual(L31.signalGate, { maxTriggers: 3, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 30 });
    assert.strictEqual(L26.signalGate.maxTriggers, 3, 'T377 触发次数 5→3');
    assert.strictEqual(L26.signalGate.triggerCooldownSec, 3, 'T386 前期腿触发层冷却 3s（P31 显式 30s 不变）');
    assert.strictEqual(validatePack(PACK).valid, true);
    const bind = R.assertLegPointTypeBindings(PACK.buyLegs, true);
    assert.ok(bind.some((b) => b.priority === 31 && b.pointType === LATE_ID), '腿↔类型绑定清单含 P31');
    assert.deepStrictEqual(bind.filter((b) => MM.isMarketMakerBuyType(b.pointType)).map((b) => b.priority), [20, 26, 29, 31, 24, 25, 28, 35, 36, 38, 39, 40, 41], '做市类型清单（13 类；移出 P32/P21，纳入 P24/P25/P28/P35/P36/P38/P39/P40 + P41 mm_early_organic_absorption）');
});
check('C2 ★红线 14：P31 age 子句区间 = {minAgeMinutes: 2, maxAgeMinutes: 7.5}（120s–450s），不压低/不抬首回合并集下界（首回合并集恒 0.05）', () => {
    assert.deepStrictEqual(ConditionEvaluator.extractBuyRangeFromCondition(L31.condition), { minAgeMinutes: 2, maxAgeMinutes: 7.5 });
    const first = PACK.buyLegs.filter((l) => l.buyPhase === 'first');
    // 首回合中非「特定类型专属且其类型缺省不激活」的腿：至少 P26（3s=0.05）在场 → 并集下界 0.05 不变
    const ranges = first.map((l) => ConditionEvaluator.extractBuyRangeFromCondition(l.condition)).filter(Boolean);
    const minLo = Math.min(...ranges.map((r) => r.minAgeMinutes ?? -Infinity));
    assert.strictEqual(minLo, 0.05, '首回合并集下界仍为 0.05（P31 的 1.5 在上方，不改变并集）');
    // 后段做市「非首回合下界 >= 首回合最小下界」也成立（2 >= 0.05，红线 14 要求）
    assert.ok(2 >= minLo);
});

// ═══════════════════════════════════════════════════════════════════════════
console.log('D. 做市类型清单四类与卖侧/回补条件同步');
check('D1 清单（T440 按当前在役做市系 6 类重列，含后段做市）；marketMakerBuyTypeCondition / not 文本含后段做市', () => {
    assert.deepStrictEqual([...MM.MARKET_MAKER_BUY_TYPES],
        ['market_maker_rhythm_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover', 'market_maker_regular_pit', 'mm_early_confirm', 'mm_early_sellpoint_block', 'market_maker_late_pit', 'mm_early_sellpoint_famous', 'mm_early_sellpoint_peakcap', 'mm_early_sellpoint_effective_buy', 'mm_early_absorption_rebound', 'mm_early_sellpoint', 'mm_early_organic_absorption']);
    assert.ok(MM.isMarketMakerBuyType(LATE_ID));
    const pos = MM.marketMakerBuyTypeCondition();
    const neg = MM.notMarketMakerBuyTypeCondition();
    assert.ok(pos.includes("boughtByPointType == 'market_maker_late_pit'"));
    assert.ok(neg.includes("boughtByPointType != 'market_maker_late_pit'"));
});
check('D2 包内做市卖腿/回补/破位即卖条件字面量 ≡ 清单辅助函数（含新类型）；hardStopLoss 排除含新类型', () => {
    const g = (id) => PACK.sellLegs.find((l) => l.id === id);
    assert.strictEqual(g('mmShapeBreak').condition, `(${MM.marketMakerBuyTypeCondition()}) AND blockGapLe1Pct64 < 75 AND ((marketCap >= 13.4 AND profitPercent <= -20) OR (marketCap >= 8.1 AND marketCap < 13.4 AND drawdownFromHighestSinceLastBuy <= -30) OR ((marketCap < 8.1 OR marketCap IS NULL) AND drawdownFromHighestSinceLastBuy <= -40)) AND fallLegSecAfterEntry >= 10`);
    assert.strictEqual(g('mmStopLoss'), undefined, 'T373：做市币止损腿 mmStopLoss 已从主包删除（下跌止损臂接管）');
    assert.strictEqual(g('hardStopLoss').condition, `profitPercent <= -30 AND ((${MM.notMarketMakerBuyTypeCondition()}) OR boughtByPointType IS NULL)`);
    assert.ok(g('mmBreakdownExit').condition.startsWith(`(${MM.marketMakerBuyTypeCondition()}) AND currentVsLaunchPct < 70 AND profitPercent <= -10 AND `), 'mmBreakdownExit 含新类型 + T396 低位门槛');
    assert.ok(byPrio(22).condition.startsWith(`(${MM.marketMakerBuyTypeCondition()}) AND lastExitKind == 'downtrend'`), 'P22 回补含新类型');
    assert.ok(byPrio(23).condition.startsWith(`(${MM.marketMakerBuyTypeCondition()}) AND lastExitKind == 'stall'`), 'P23 回补含新类型');
});
check('D3 新类型卖侧真值表：形态破位 / 硬止损排除与其它做市类型逐位相同', () => {
    const ev = new ConditionEvaluator();
    const g = (id) => PACK.sellLegs.find((l) => l.id === id).condition;
    const mk = (bpt, pp, gap, anchor, mcap = 20, dd = null) => ({ boughtByPointType: bpt, profitPercent: pp, blockGapLe1Pct64: gap, anchorTickIsBuy: anchor, marketCap: mcap, drawdownFromHighestSinceLastBuy: dd, fallLegSecAfterEntry: 10 });
    for (const bpt of ['market_maker_rhythm_pit', 'market_maker_regular_pit', 'mm_early_confirm', LATE_ID, 'mm_early_organic_momentum', 'high_momentum_cool_turnover']) {
        assert.strictEqual(ev.evaluate(g('mmShapeBreak'), mk(bpt, -25, 70, 0)), true, `${bpt} 形态破位`);
        assert.strictEqual(ev.evaluate(g('mmShapeBreak'), mk(bpt, 5, 70, 0)), false, `${bpt} 盈利不破位卖`);
        assert.strictEqual(ev.evaluate(g('mmShapeBreak'), mk(bpt, -25, 90, 0)), false, `${bpt} 节奏未破`);
        assert.strictEqual(ev.evaluate(g('hardStopLoss'), mk(bpt, -35, 90, 0)), false, `${bpt} 做市类型不进硬止损`);
    }
    assert.strictEqual(ev.evaluate(g('mmShapeBreak'), mk('normal', -25, 70, 0)), false, 'normal 不进做市破位');
    assert.strictEqual(ev.evaluate(g('hardStopLoss'), mk('normal', -35, 90, 0)), true, 'normal 硬止损兜底');
    assert.strictEqual(ev.evaluate(g('hardStopLoss'), mk(null, -35, 90, 0)), true, '无买入类型硬止损兜底');
});

// ═══════════════════════════════════════════════════════════════════════════
console.log('E. web 收益页短名');
check('E1 POINT_TYPE_SHORT 含 market_maker_late_pit: 后段做市', () => {
    const js = read('src/web/static/js/experiment_token_returns.js');
    assert.ok(/market_maker_late_pit:\s*'后段做市'/.test(js), '短名表缺后段做市');
});

console.log(`\n_test_mm_late_type: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
