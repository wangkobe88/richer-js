#!/usr/bin/env node
/**
 * T318「聪明钱大持仓基本卖完就放行卖出」单测（smartHold.unwoundReleasePct；2026-12-14 用户假设
 * 「如果 famous 已经把大持仓基本都卖出了，恐怕还是跟着卖更好」→「针对 smart_hold 的 R ≤ 0.2 释放跑引擎
 * A/B 验证」）——零 DB 零网络。
 *
 * 机制：FA 新键 smartBigPosRemainPct（大持仓 smart 钱包此刻 Σ净持仓 ÷ Σ峰值净持仓 ×100；null=本票从未有过
 * 大持仓的 smart 钱包）+ smartBigPosWallets；卖出过滤门层 smart_hold 在实验级
 * fourmemeWs.factorSellFilter.smartHold.unwoundReleasePct>0 且剩余比 ≤ 线时不拦。**缺省开 = 20**（2026-12-15 用户裁定
 * 「T318 是否设为缺省开，可以」；显式写 0 才关——E / F / G / H 段对「缺省 / 显式 20 / 显式 0」三种配置都锁）。
 *
 * 覆盖：
 *   A. FA 两键真值表（单钱包 / 大持仓线与恰线 / 多钱包合计口径 / 平均成本 / 卖超按 0 / 大小写 / 参数覆盖 / 名单未加载 /
 *      prune 复流重注册）
 *   B. ★两阶段喂食恰计一次 ≡ 直推
 *   C. ★新键不改任何既有键（同一 tick 序列，登记函数打桩与否，除两新键外全因子表逐位相同）
 *   D. ★与到达序无关：同一钱包的事件乱序回推（暴力：随机序列 × 随机到达排列，逐到达对拍「已到达集合按链上序重放」的参考值）
 *      + 压实路径（尾部超上限后迟到一行）
 *   E. 门层真值表：状态臂 / 时间窗臂 × 剩余比（null·100·30·20·19.9·0）× 缺省与显式 20；显式 0=关（零行为变化）；famous_hold 不受影响；
 *      豁免码 / 行值列 / 线列；只改 smart_hold 一行；enabled=false / policy skip / 非数守卫；线=100 边界
 *   F. 配置归一化（缺省 20 / 显式 0=关 / 显式值 / 非法值拒启）
 *   G. ★案源帧回归（PT163 五基线里仅被 smart_hold 独拦、静态 R≤0.2 的真实帧逐笔转写：丁未 / 筷子 / myCoin——
 *      引擎键读数 = 静态脚本的独立参考实现；显式关拦、缺省放行）
 *   H. 接线源码锁（FA 写点 / 读点 / 发射；FactorBuilder 白名单；门层读键；豁免文案表；启动日志文案；引擎入口）
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const Legacy = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'factor-sell-filter.js'));
const SGL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'sell-gate-layer.js'));
const { AbstractTradingEngine } = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'AbstractTradingEngine.js'));
const { buildFactorValuesForTimeSeries } = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'FactorBuilder.js'));

const SRC = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
let passed = 0, failed = 0;
process.exitCode = 1; // 待定 promise 不保活时事件循环排空不以 0 假成功
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
const near = (a, b, eps = 1e-9) => a != null && b != null && Math.abs(a - b) <= eps;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// ─────────── FA 夹具 ───────────
const TOK = '0xtokensu';
const T0 = 1790900000000;
const RETAIL = '0xretail000000000000000000000000000000000001';
const A = '0xsmart0000000000000000000000000000000000000a';
const A_UP = '0xSMART0000000000000000000000000000000000000A'; // 大小写混写形态（名单侧小写）
const B = '0xsmart0000000000000000000000000000000000000b';
const SMALL = '0xsmart000000000000000000000000000000000000c';
let _blk = 100, _li = 0;
const mk = (o) => Object.assign({
    token_address: TOK, trade_type: 'buy', trader_address: RETAIL, sender_address: RETAIL,
    price_bnb: 1e-6, price_usd: 6e-4, bnb_amount: 0.1, token_amount: 1e6,
    block_number: _blk, timestamp: T0 + (_blk - 100) * 1000, tx_hash: '0xtx' + (++_li), log_index: _li, price_outlier: false,
}, o);
const newFA = (cfg) => {
    const fa = new FA({ fourmemeWs: cfg || {} }, { info() {}, warn() {}, error() {} });
    fa.registerToken(TOK, { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
    return fa;
};
const tick = (w, type, bnb, tok, o) => { _blk++; return mk(Object.assign({ sender_address: w, trade_type: type, bnb_amount: bnb, token_amount: tok }, o || {})); };
const fm = (fa) => fa.buildFactorMap(TOK, T0 + (_blk - 100) * 1000 + 500);
const reset = (roster) => { _blk = 100; _li = 0; FA.setSmartMoneyWalletsForTest(roster); };
const ROSTER = new Set([A, B, SMALL]);

console.log('A. FA 两键真值表');
{
    reset(null);
    let fa = newFA();
    fa.processTick(tick(A, 'buy', 0.5, 1e8));
    check('A1 名单未加载 → smartBigPosRemainPct=null / smartBigPosWallets=0（缺证据不释放）', () => { const f = fm(fa); assert.strictEqual(f.smartBigPosRemainPct, null); assert.strictEqual(f.smartBigPosWallets, 0); });

    reset(ROSTER);
    fa = newFA();
    fa.processTick(tick(RETAIL, 'buy', 1.0, 5e8));
    check('A2 无 smart 钱包 → null / 0', () => { const f = fm(fa); assert.strictEqual(f.smartBigPosRemainPct, null); assert.strictEqual(f.smartBigPosWallets, 0); });
    fa.processTick(tick(A, 'buy', 0.5, 1e8));
    check('A3 大持仓钱包建仓（峰值成本 0.5B ≥ 线 0.1B）→ 剩余比 100 / 钱包数 1', () => { const f = fm(fa); assert.ok(near(f.smartBigPosRemainPct, 100)); assert.strictEqual(f.smartBigPosWallets, 1); });
    fa.processTick(tick(A, 'sell', 0.2, 4e7));
    check('A4 卖掉 40% → 剩余比 60', () => assert.ok(near(fm(fa).smartBigPosRemainPct, 60)));
    fa.processTick(tick(A, 'sell', 0.3, 6.1e7));   // 卖超：净持仓 −1e6 按 0
    check('A5 卖超（净持仓为负）按 0 → 剩余比 0（不是负数）', () => assert.ok(near(fm(fa).smartBigPosRemainPct, 0)));
    fa.processTick(tick(A, 'buy', 0.1, 5e6));      // 回补：净 5e6 ÷ 峰值 1e8 = 5%
    check('A6 回补 5e6（净持仓 = −1e6 + 5e6 = 4e6）→ 剩余比 4%（峰值 1e8 不回退；卖超的部分不抵扣回补量）', () => assert.ok(near(fm(fa).smartBigPosRemainPct, 4)));

    reset(ROSTER);
    fa = newFA();
    fa.processTick(tick(SMALL, 'buy', 0.05, 1e7));
    check('A7 只有峰值成本 < 线（0.05B）的小钱包 → null / 0（不算大持仓）', () => { const f = fm(fa); assert.strictEqual(f.smartBigPosRemainPct, null); assert.strictEqual(f.smartBigPosWallets, 0); });
    fa.processTick(tick(A_UP, 'buy', 0.1, 2e7));
    check('A8 ★恰线：峰值成本 = 0.1B（≥ 线）算大持仓；钱包地址大小写无关 → 剩余比 100 / 钱包数 1', () => { const f = fm(fa); assert.ok(near(f.smartBigPosRemainPct, 100)); assert.strictEqual(f.smartBigPosWallets, 1); });
    fa.processTick(tick(B, 'buy', 0.3, 6e7));
    fa.processTick(tick(A, 'sell', 0.1, 2e7));
    check('A9 多钱包合计口径（非单钱包 max）：(A 0 + B 6e7) ÷ (A 2e7 + B 6e7) = 75', () => { const f = fm(fa); assert.ok(near(f.smartBigPosRemainPct, 75)); assert.strictEqual(f.smartBigPosWallets, 2); });

    reset(ROSTER);
    fa = newFA();
    fa.processTick(tick(A, 'buy', 0.04, 4e7));     // 价 1e-6：0.04B / 4e7
    fa.processTick(tick(A, 'buy', 0.36, 3.6e7, { price_bnb: 1e-5 })); // 第二笔贵 10 倍
    check('A10 平均成本口径：峰值成本 = 峰值净持仓 7.6e7 × 平均价（0.4B ÷ 7.6e7）= 0.4B ≥ 线 → 钱包数 1、剩余比 100', () => { const f = fm(fa); assert.strictEqual(f.smartBigPosWallets, 1); assert.ok(near(f.smartBigPosRemainPct, 100)); const st = fa._states.get(TOK)._smartPosPeak.get(A).cur; assert.ok(near(st.bt, 7.6e7, 1e-3) && near(st.bb, 0.4, 1e-9) && near(st.pc, 0.4, 1e-9), JSON.stringify(st)); });

    reset(ROSTER);
    fa = newFA({ factorParams: { smartUnwindBigPosBnb: 0.6 } });
    fa.processTick(tick(A, 'buy', 0.5, 1e8));
    check('A11 factorParams.smartUnwindBigPosBnb 可覆盖：线抬到 0.6B → 0.5B 的仓位不算大持仓 → null', () => assert.strictEqual(fm(fa).smartBigPosRemainPct, null));

    reset(ROSTER);
    fa = newFA();
    fa.processTick(tick(A, 'buy', 0.5, 1e8));
    fa.processTick(tick(A, 'sell', 0.5, 1e8));
    assert.ok(near(fm(fa).smartBigPosRemainPct, 0));
    assert.strictEqual(fa.pruneStaleTokens(60 * 1000, new Set(), T0 + 3600 * 1000), 1);                 // prune
    fa.registerToken(TOK, { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null }); // 复流路径同款重注册
    fa.processTick(tick(A, 'buy', 0.2, 2e7));
    check('A12 prune 复流重注册：峰值表从空起 → 新峰=当前持仓 → 剩余比 100（=不释放，fail 方向保守）', () => assert.ok(near(fm(fa).smartBigPosRemainPct, 100)));
}

console.log('B. ★两阶段喂食恰计一次 ≡ 直推（实时路径：价格段 deferWallet → 钱包段 applyWalletTick）');
{
    const seq = () => [
        tick(A, 'buy', 0.5, 1e8), tick(RETAIL, 'buy', 0.3, 3e8), tick(A, 'sell', 0.2, 4e7),
        tick(B, 'buy', 0.3, 6e7), tick(A, 'sell', 0.3, 6e7), tick(B, 'sell', 0.31, 6e7),
    ];
    reset(ROSTER); const direct = newFA(); for (const t of seq()) direct.processTick({ ...t });
    const fd = fm(direct);
    reset(ROSTER); const two = newFA();
    for (const t of seq()) { const base = { ...t }; two.processTick({ ...base, sender_address: null }, { deferWallet: true }); two.applyWalletTick(base); }
    const ft = fm(two);
    check('B1 ★钱包段恰计一次：两阶段下剩余比 = 0 / 钱包数 2（两段都计=买入翻倍，峰值与净持仓同倍、但平均成本会偏）', () => { assert.strictEqual(ft.smartBigPosRemainPct, 0); assert.strictEqual(ft.smartBigPosWallets, 2); });
    check('B2 两阶段 ≡ 直推：逐钱包游标（净持仓 / 峰值 / 累计买入）逐位相同', () => {
        const d = direct._states.get(TOK)._smartPosPeak, t = two._states.get(TOK)._smartPosPeak;
        for (const w of [A, B]) for (const k of ['net', 'pk', 'pc', 'bt', 'bb']) assert.ok(Object.is(d.get(w).cur[k], t.get(w).cur[k]), `${w}.${k}: ${d.get(w).cur[k]} ≠ ${t.get(w).cur[k]}`);
        assert.ok(near(d.get(A).cur.bb, 0.5) && near(d.get(A).cur.bt, 1e8) && near(d.get(B).cur.pk, 6e7));
    });
    check('B3 信号快照透传：buildFactorValuesForTimeSeries 带两新键', () => { const s = buildFactorValuesForTimeSeries(fd); assert.ok(Object.is(s.smartBigPosRemainPct, fd.smartBigPosRemainPct)); assert.ok(Object.is(s.smartBigPosWallets, fd.smartBigPosWallets)); });
}

console.log('C. ★新键不改任何既有键（登记函数打桩 vs 正常，同一 tick 序列）');
{
    const seq = () => [tick(RETAIL, 'buy', 1.0, 5e8), tick(A, 'buy', 0.5, 1e8), tick(B, 'buy', 0.3, 6e7), tick(A, 'sell', 0.2, 4e7), tick(A, 'buy', 0.1, 1e7), tick(B, 'sell', 0.3, 6e7), tick(A, 'sell', 0.4, 7e7)];
    reset(ROSTER); const on = newFA(); for (const t of seq()) on.processTick({ ...t });
    reset(ROSTER); const off = newFA(); off._noteSmartPosition = () => {}; for (const t of seq()) off.processTick({ ...t });
    const f1 = fm(on), f2 = fm(off);
    check(`C1 除两新键外全因子表逐位相同（${Object.keys(f1).length} 键）`, () => {
        assert.ok(f1.smartBigPosRemainPct !== f2.smartBigPosRemainPct, '两新键应不同（打桩侧=null）');
        assert.strictEqual(f2.smartBigPosRemainPct, null); assert.strictEqual(f2.smartBigPosWallets, 0);
        for (const k of Object.keys(f1)) { if (k === 'smartBigPosRemainPct' || k === 'smartBigPosWallets') continue; assert.ok(Object.is(f1[k], f2[k]), `${k}: ${JSON.stringify(f1[k])} ≠ ${JSON.stringify(f2[k])}`); }
    });
}

console.log('D. ★与到达序无关（同一钱包事件乱序回推）');
{
    // 参考实现（独立于 FA）：已到达事件按链上序重放，求每钱包 {net,pk,bt,bb,pc} → 大持仓聚合
    const ref = (evs) => {
        const by = new Map();
        for (const e of [...evs].sort((x, y) => x.s - y.s)) {
            let c = by.get(e.w); if (!c) { c = { net: 0, pk: 0, bt: 0, bb: 0, pc: 0 }; by.set(e.w, c); }
            c.net += e.tok; if (e.tok > 0) { c.bt += e.tok; c.bb += e.bn; }
            const pos = Math.max(0, c.net); c.pk = Math.max(c.pk, pos); c.pc = Math.max(c.pc, pos * (c.bt > 0 ? c.bb / c.bt : 0));
        }
        let pk = 0, net = 0, n = 0;
        for (const c of by.values()) { if (!(c.pc >= 0.1) || !(c.pk > 0)) continue; n++; pk += c.pk; net += Math.max(0, c.net); }
        return { R: n > 0 ? net / pk * 100 : null, n };
    };
    let bad = 0, tried = 0;
    for (let seed = 1; seed <= 60; seed++) {
        const rnd = rng(seed * 7919);
        const wallets = [A, B, SMALL];
        const evs = [];
        const nEv = 5 + Math.floor(rnd() * 30);
        for (let i = 0; i < nEv; i++) {
            const buy = rnd() < 0.45;
            const bn = buy ? 0.02 + rnd() * 0.5 : 0.01 + rnd() * 0.3;
            evs.push({ w: wallets[Math.floor(rnd() * wallets.length)], tok: buy ? (0.5 + rnd() * 20) * 1e6 : -(0.5 + rnd() * 20) * 1e6, bn, s: 1000 + i, arr: Math.floor(rnd() * 1e6) });
        }
        reset(ROSTER);
        const fa = newFA(); const st = fa._states.get(TOK);
        const arrived = [];
        // 到达序 = 再洗一次（与链上序无关）；对每个钱包，迟到=序键小于该钱包已见最大序键
        for (const e of [...evs].sort((x, y) => x.arr - y.arr)) {
            fa._noteSmartPosition(st, e.w, e.tok > 0, e.tok > 0 ? e.bn : 0, Math.abs(e.tok), e.s);
            arrived.push(e);
            const f = fm(fa);
            const r = ref(arrived);
            tried++;
            const okR = r.R === null ? f.smartBigPosRemainPct === null : near(f.smartBigPosRemainPct, r.R, 0.0501);   // 引擎侧保留 1 位小数
            if (!(okR && f.smartBigPosWallets === r.n)) { bad++; if (bad <= 3) console.log(`    ✗ seed ${seed}: FA ${f.smartBigPosRemainPct}/${f.smartBigPosWallets} ≠ 参考 ${r.R}/${r.n}（已到达 ${arrived.length}）`); }
        }
    }
    check(`D1 ★暴力对拍：${tried} 个「随机序列 × 随机到达序」前缀上，引擎两键 = 独立参考实现`, () => assert.strictEqual(bad, 0));

    // 压实路径：一个钱包按序 400 笔（尾部超 2×128 → 压实），再迟到一行落在已压实区之后
    reset(ROSTER);
    const fa = newFA(); const st = fa._states.get(TOK);
    const evs = [];
    for (let i = 0; i < 400; i++) { const buy = i % 3 !== 2; const bn = buy ? 0.02 : 0.01; const tok = (buy ? 1 : -0.5) * 1e6; const s = 5000 + i * 10; evs.push({ w: A, tok, bn, s }); fa._noteSmartPosition(st, A, buy, buy ? bn : 0, Math.abs(tok), s); }
    const late = { w: A, tok: 30e6, bn: 0.3, s: 5000 + 300 * 10 + 3 };   // 落在第 300~301 笔之间（未压实区内：两次压实后 base=第 1~258 笔、尾部=第 259~400 笔）
    check('D2 压实路径：400 笔后尾部事件数 ≤ 256（超 2×128 即压实到 128）且 base 已吃进前缀', () => { const p = st._smartPosPeak.get(A); assert.ok(p.evs.length <= 256 && p.base.bt > 0 && p.evs.length >= 128, `evs=${p.evs.length} base.bt=${p.base.bt}`); });
    fa._noteSmartPosition(st, A, true, late.bn, late.tok, late.s);
    const p = st._smartPosPeak.get(A);
    check('D3 迟到行落在未压实区（尾部 128 笔之内）→ 重排重放，与参考实现一致', () => {
        let c = { net: 0, pk: 0, bt: 0, bb: 0, pc: 0 };
        for (const e of [...evs, late].sort((x, y) => x.s - y.s)) { c.net += e.tok; if (e.tok > 0) { c.bt += e.tok; c.bb += e.bn; } const pos = Math.max(0, c.net); c.pk = Math.max(c.pk, pos); c.pc = Math.max(c.pc, pos * (c.bt > 0 ? c.bb / c.bt : 0)); }
        for (const k of ['net', 'pk', 'bt', 'bb', 'pc']) assert.ok(near(p.cur[k], c[k], 1e-6 * Math.max(1, Math.abs(c[k]))), `${k}: ${p.cur[k]} ≠ ${c[k]}`);
    });
}

// ─────────── 门层 ───────────
const norm = (raw) => { const r = Legacy.normalizeFactorSellFilterConfig(raw); assert.strictEqual(r.error, undefined, r.error); return r.normalized; };
const CFG_DEF = norm({ enabled: true });                                           // 缺省：2026-12-15 起开（20）
const CFG_ON = norm({ enabled: true, smartHold: { unwoundReleasePct: 20 } });     // 显式 20（须与缺省等价）
const CFG_OFF = norm({ enabled: true, smartHold: { unwoundReleasePct: 0 } });     // 显式关（= T318 之前的行为）
const CFG_100 = norm({ enabled: true, smartHold: { unwoundReleasePct: 100 } });
const LEG = { conditionText: 'profitPercent >= 100 AND fallLegDepthPctAfterEntry >= 5' };
const base = (o) => Object.assign({ profitPercent: 60, marketCap: 20, currentVsLaunchPct: 150, peakProfitPct: 90, chg5Pct: -2, chg30Pct: 5,
    sinceLastFamousBigBuySec: null, recentFamousSellBnb: 0, famousCopyWalletCircPct: 0, sinceLastFamousAnyBuySec: null,
    sinceLastSmartBigBuySec: 500, recentSmartSellBnb: 0, smartCopyWalletCircPct: 2, sinceLastSmartAnyBuySec: 500,
    machineNetBuy180: 0, actTotalBnb30s: 1, anchorTickIsBuy: 0 }, o || {});
const stateArm = (o) => base(Object.assign({ sinceLastSmartAnyBuySec: 30 }, o || {}));                  // 状态臂命中：仍持仓 ∧ 180s 内任意买
const windowArm = (o) => base(Object.assign({ sinceLastSmartBigBuySec: 40, sinceLastSmartAnyBuySec: 500, recentSmartSellBnb: 0 }, o || {})); // 时间窗臂：180s 内大买 ∧ 60s 卖出 <0.4
const smartRow = (cfg, factors, leg, policy) => { const d = SGL.decideSellGateLayer({ cfg, factors, leg: leg || LEG, policy: policy || {} }); return { pass: d.pass, rule: d.rule, row: d.rows.find((r) => r.id === 'smart_hold'), rows: d.rows }; };

console.log('E. 门层真值表（smartHold.unwoundReleasePct；2026-12-15 起缺省开 = 20）');
{
    check('E1 ★显式关的现场反证：unwoundReleasePct=0 时，大持仓已全卖光（剩余比 0）的状态臂帧照样被 smart_hold 拦（= T318 之前的行为）', () => {
        const r = smartRow(CFG_OFF, stateArm({ smartBigPosRemainPct: 0 }));
        assert.strictEqual(r.pass, false); assert.strictEqual(r.rule, 'smart_hold'); assert.strictEqual(r.row.blocked, true); assert.strictEqual(r.row.exempt, null);
    });
    check('E1b ★缺省即开（2026-12-15 用户裁定「T318 是否设为缺省开，可以」）：缺省配置下同一帧放行；缺省配置 ≡ 显式 20（归一化结果逐键相同）', () => {
        const f = stateArm({ smartBigPosRemainPct: 0 });
        const r = smartRow(CFG_DEF, f);
        assert.strictEqual(r.pass, true); assert.strictEqual(r.row.exempt, 'smart_unwound'); assert.strictEqual(r.row.hit, false);
        assert.deepStrictEqual(CFG_DEF, CFG_ON);
    });
    for (const [cfgName, cfg] of [['缺省', CFG_DEF], ['显式 20', CFG_ON]]) for (const [name, mkF] of [['状态臂', stateArm], ['时间窗臂', windowArm]]) {
        for (const [v, expectBlocked] of [[null, true], [100, true], [30, true], [20.001, true], [20, false], [19.9, false], [0, false]]) {
            check(`E2 [${cfgName}] ${name} × 剩余比 ${v} → ${expectBlocked ? '拦' : '放行'}`, () => {
                const r = smartRow(cfg, mkF({ smartBigPosRemainPct: v }));
                assert.strictEqual(r.pass, !expectBlocked, `pass=${r.pass}`);
                assert.strictEqual(r.row.hit, expectBlocked);
                if (!expectBlocked) { assert.strictEqual(r.row.exempt, 'smart_unwound'); assert.ok(r.row.value.includes('已基本卖出→放行')); assert.ok(r.row.line.includes('大持仓剩余 ≤20% 时放行（T318）')); }
                else assert.strictEqual(r.row.exempt, null);
            });
        }
    }
    check('E2b 显式关（0）：剩余比 0 / 19.9 / null 的状态臂帧一律拦，值列 / 线列无放行与 T318 字样', () => {
        for (const v of [0, 19.9, null]) { const r = smartRow(CFG_OFF, stateArm({ smartBigPosRemainPct: v })); assert.strictEqual(r.row.blocked, true, String(v)); assert.ok(!r.row.value.includes('大持仓') && !r.row.line.includes('T318')); }
    });
    check('E3 null=缺证据不释放：从未有过大持仓（两键 null / 0）→ 照拦', () => { for (const cfg of [CFG_DEF, CFG_ON]) { const r = smartRow(cfg, stateArm({ smartBigPosRemainPct: null, smartBigPosWallets: 0 })); assert.strictEqual(r.row.blocked, true); } });
    check('E4 非数守卫：剩余比为 NaN / 字符串 / undefined → 不释放', () => { for (const cfg of [CFG_DEF, CFG_ON]) for (const v of [NaN, '15', undefined]) { const r = smartRow(cfg, stateArm({ smartBigPosRemainPct: v })); assert.strictEqual(r.row.blocked, true, String(v)); } });
    check('E5 线=100 边界：任何有过大持仓的帧（剩余比 ≤100）都释放；null 仍不释放', () => {
        assert.strictEqual(smartRow(CFG_100, stateArm({ smartBigPosRemainPct: 100 })).pass, true);
        assert.strictEqual(smartRow(CFG_100, stateArm({ smartBigPosRemainPct: 0 })).pass, true);
        assert.strictEqual(smartRow(CFG_100, stateArm({ smartBigPosRemainPct: null })).pass, false);
    });
    check('E6 ★famous_hold 不受 smart 剩余比影响：famous 状态臂在场 ∧ smart 剩余比 0 → 仍被 famous_hold 拦（rule=famous_hold）', () => {
        const r = smartRow(CFG_DEF, stateArm({ smartBigPosRemainPct: 0, sinceLastFamousBigBuySec: 20, sinceLastFamousAnyBuySec: 20, famousCopyWalletCircPct: 3 }));
        assert.strictEqual(r.pass, false); assert.strictEqual(r.rule, 'famous_hold'); assert.strictEqual(r.rows.find((x) => x.id === 'smart_hold').blocked, false);
    });
    check('E7 ★只改 smart_hold 一行：同一帧（smart 剩余比 0）缺省（开）vs 显式关，其余 6 行（hit/activated/blocked/exempt/value/line）逐位相同；不变式 pass === !rows.some(blocked)', () => {
        const f = stateArm({ smartBigPosRemainPct: 0 });
        const a = smartRow(CFG_OFF, f), b = smartRow(CFG_DEF, f);
        assert.strictEqual(a.rows.length, 7);
        for (const ra of a.rows) { const rb = b.rows.find((x) => x.id === ra.id); if (ra.id === 'smart_hold') continue; for (const k of ['hit', 'activated', 'blocked', 'exempt', 'value', 'line']) assert.ok(Object.is(ra[k], rb[k]), `${ra.id}.${k}`); }
        for (const r of [a, b]) assert.strictEqual(r.pass, !r.rows.some((x) => x.blocked));
        assert.strictEqual(b.rows.filter((x) => x.blocked).length, 0);
    });
    check('E8 ★显式关的留痕逐字不变：unwoundReleasePct=0 时 smart_hold 行的值列 / 线列与 T318 之前逐字相同（不含「大持仓」「T318」）', () => {
        const r = smartRow(CFG_OFF, stateArm({ smartBigPosRemainPct: 12.3 }));
        assert.ok(!r.row.value.includes('大持仓') && !r.row.line.includes('T318'), r.row.value + ' | ' + r.row.line);
        assert.strictEqual(r.row.value, '大买距今=500s · 60s卖出=0B · 持仓占比=2% · 任意买距今=30s');
        assert.strictEqual(r.row.line, '180s 内大买 ∧ 60s 卖出 <0.4；或仍持仓 ∧ 180s 内任意新入场');
    });
    check('E8b 缺省留痕：值列尾带「· 大持仓剩余=x%」、线列尾带「；大持仓剩余 ≤20% 时放行（T318）」（信号页核对锚）', () => {
        const r = smartRow(CFG_DEF, stateArm({ smartBigPosRemainPct: 55 }));
        assert.ok(r.row.value.endsWith(' · 大持仓剩余=55%'), r.row.value);
        assert.ok(r.row.line.endsWith('；大持仓剩余 ≤20% 时放行（T318）'), r.row.line);
        const q = smartRow(CFG_DEF, stateArm({ smartBigPosRemainPct: 12.3 }));
        assert.ok(q.row.value.endsWith(' · 大持仓剩余=12.3%（已基本卖出→放行）'), q.row.value);
        assert.strictEqual(q.row.exempt, 'smart_unwound');
    });
    check('E9 开启且未释放时值列带「大持仓剩余=x%」但无放行标记', () => { const r = smartRow(CFG_DEF, stateArm({ smartBigPosRemainPct: 55 })); assert.ok(r.row.value.endsWith(' · 大持仓剩余=55%') && !r.row.value.includes('放行')); });
    check('E10 smartHold.enabled=false：门不激活（config_off），开启线也不拦', () => { const cfg = norm({ enabled: true, smartHold: { enabled: false, unwoundReleasePct: 20 } }); const r = smartRow(cfg, stateArm({ smartBigPosRemainPct: 100 })); assert.strictEqual(r.pass, true); assert.deepStrictEqual(r.row.offBy, ['config_off']); });
    check('E11 类型 policy skip：smartHold 不激活（policy_skip），与 T318 无关', () => { const r = smartRow(CFG_ON, stateArm({ smartBigPosRemainPct: 100 }), LEG, { smartHold: 'skip' }); assert.strictEqual(r.pass, true); assert.deepStrictEqual(r.row.offBy, ['policy_skip']); });
    check('E12 ★显式关的零行为变化：随机 20000 帧（剩余比随机取值 null/0~100）× unwoundReleasePct=0，smart_hold 的 hit ≡ T318 之前的判据式（测试侧重算）；缺省 ≡ 旧判据式 ∧ 非（有限数 ∧ ≤20）', () => {
        const rnd = rng(20261214); let bad = 0;
        for (let i = 0; i < 20000; i++) {
            const f = base({ sinceLastSmartBigBuySec: rnd() < 0.3 ? null : rnd() * 400, sinceLastSmartAnyBuySec: rnd() < 0.3 ? null : rnd() * 400, recentSmartSellBnb: rnd() * 0.8, smartCopyWalletCircPct: rnd() < 0.2 ? 0 : rnd() * 5,
                smartBigPosRemainPct: rnd() < 0.3 ? null : rnd() * 100, chg5Pct: rnd() < 0.2 ? 3 : -2, profitPercent: rnd() < 0.1 ? -5 : 60 });
            const leg = rnd() < 0.3 ? { conditionText: 'profitPercent <= 0 AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15' } : LEG;
            const sh = CFG_DEF.smartHold;
            const isNumL = (v) => v != null && typeof v === 'number' && Number.isFinite(v);
            const fresh = (v, m) => isNumL(v) && v <= m;
            const stateHit = sh.releaseNoBuySec > 0 && isNumL(f.smartCopyWalletCircPct) && f.smartCopyWalletCircPct > 0 && fresh(f.sinceLastSmartAnyBuySec, sh.releaseNoBuySec);
            const evidence = ( !(typeof f.recentSmartSellBnb === 'number' && Number.isFinite(f.recentSmartSellBnb) && f.recentSmartSellBnb >= sh.sellReleaseBnb) || stateHit) && (fresh(f.sinceLastSmartBigBuySec, sh.maxSinceBuySec) || stateHit);
            const oldHit = evidence && !leg.conditionText.includes('fallLegSec');
            const r0 = smartRow(CFG_OFF, f, leg), r1 = smartRow(CFG_DEF, f, leg);
            const hitDef = oldHit && !(isNumL(f.smartBigPosRemainPct) && f.smartBigPosRemainPct <= 20);
            if (r0.row.hit !== oldHit || r1.row.hit !== hitDef) { bad++; if (bad <= 3) console.log(`    ✗ frame ${i}`); }
            for (const r of [r0, r1]) if (r.pass !== !r.rows.some((x) => x.blocked)) bad++;
        }
        assert.strictEqual(bad, 0);
    });
    check('E13 引擎入口 judgeSellGateLayer（缺省注册表·高市值档）：显式关拦 → 缺省放行，放行行 exempt=smart_unwound、hit=false、pass=true', () => {
        const f = stateArm({ smartBigPosRemainPct: 0 });
        const d = SGL.judgeSellGateLayer(CFG_OFF, f, LEG, null, null);
        assert.strictEqual(d.blocked, true); assert.strictEqual(d.rule, 'smart_hold'); assert.strictEqual(d.pointType.type, 'high_cap');   // 市值 20 BNB=高市值档（famous+聪明钱+机器在场门全拦）
        const o = SGL.judgeSellGateLayer(CFG_DEF, f, LEG, null, null);
        assert.strictEqual(o.blocked, false); assert.strictEqual(o.rule, null);
        const row = o.gateLayer.rows.find((r) => r.id === 'smart_hold');
        assert.strictEqual(row.exempt, 'smart_unwound'); assert.strictEqual(row.hit, false); assert.strictEqual(row.activated, true);
    });
    check('E14 豁免文案表含 smart_unwound（信号页直接取用）', () => assert.ok(SGL.SELL_GATE_EXEMPT_LABELS.smart_unwound && SGL.SELL_GATE_EXEMPT_LABELS.smart_unwound.includes('T318')));
    // ── P-20261224-1610：late_pit 高三档 profitLockExit ∧ pp<=0 → profit_lock_loss 与 smart_unwound 的优先级/边界 ──
    const PL_LEG = { conditionText: 'mcapPeakBnb >= 15 AND mcapPeakBnb < 27 AND drawdownFromHighestSinceLastBuy <= -30' };
    const plFrame = (o) => base(Object.assign({
        boughtByPointType: 'market_maker_late_pit', tokenAgeSec: 200, mcapPeakBnb: 20, drawdownFromHighestSinceLastBuy: -31,
        profitPercent: -5, machineNetBuy180: 0, fallLegSecAfterEntry: 0, fallLegDepthPctAfterEntry: 0,
        sinceLastFamousBigBuySec: 2, famousCopyWalletCircPct: 2, sinceLastFamousAnyBuySec: 2,
        sinceLastSmartAnyBuySec: 30, smartBigPosRemainPct: 0,
    }, o || {}));
    const plRow = (r, id) => r.rows.find((x) => x.id === id);
    check('E15 ★优先级：smartUnwound 与 profit_lock_loss 同时成立 → smart_hold exempt=smart_unwound（既有 T318 优先）；famous_hold 走 profit_lock_loss', () => {
        const f = plFrame({ smartBigPosRemainPct: 0 });
        const r = smartRow(CFG_DEF, f, PL_LEG);
        assert.strictEqual(r.pass, true);
        assert.strictEqual(plRow(r, 'smart_hold').exempt, 'smart_unwound');
        assert.strictEqual(plRow(r, 'smart_hold').hit, false);
        assert.strictEqual(plRow(r, 'smart_hold').blocked, false);
        assert.strictEqual(plRow(r, 'famous_hold').exempt, 'profit_lock_loss');
        assert.strictEqual(plRow(r, 'famous_hold').blocked, false);
    });
    check('E15b smart 剩余比 >20（未释放）：smart_hold 也走 profit_lock_loss；pp=+0.01 时两者都照旧拦（pp>0 强制保留）', () => {
        const down = smartRow(CFG_DEF, plFrame({ smartBigPosRemainPct: 50, profitPercent: -5 }), PL_LEG);
        assert.strictEqual(down.pass, true);
        assert.strictEqual(plRow(down, 'smart_hold').exempt, 'profit_lock_loss');
        assert.strictEqual(plRow(down, 'famous_hold').exempt, 'profit_lock_loss');
        const up = smartRow(CFG_DEF, plFrame({ smartBigPosRemainPct: 50, profitPercent: 0.01 }), PL_LEG);
        assert.strictEqual(up.pass, false);
        assert.strictEqual(up.rule, 'famous_hold');
        assert.strictEqual(plRow(up, 'smart_hold').exempt, null);
        assert.strictEqual(plRow(up, 'smart_hold').blocked, true);
        assert.strictEqual(plRow(up, 'famous_hold').exempt, null);
        // pp>0 但 smart 已释放（≤20）：T318 的 smart_unwound 仍生效，但 famous 照旧强制拦截（pp>0 保留）
        const upUnwound = smartRow(CFG_DEF, plFrame({ smartBigPosRemainPct: 0, profitPercent: 0.01 }), PL_LEG);
        assert.strictEqual(upUnwound.pass, false);
        assert.strictEqual(upUnwound.rule, 'famous_hold');
        assert.strictEqual(plRow(upUnwound, 'smart_hold').exempt, 'smart_unwound');
        assert.strictEqual(plRow(upUnwound, 'smart_hold').blocked, false);
        assert.strictEqual(plRow(upUnwound, 'famous_hold').exempt, null);
        assert.strictEqual(plRow(upUnwound, 'famous_hold').blocked, true);
    });
    check('E16 边界：非 late_pit（逐位不变，无 profit_lock_loss）与非 profitLock 腿（late_pit pp≤0 不触发 profit_lock_loss、smart 照旧）', () => {
        for (const t of ['market_maker_regular_pit', 'mm_early_confirm', 'market_maker_rhythm_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover']) {
            const at60 = smartRow(CFG_DEF, plFrame({ boughtByPointType: t, tokenAgeSec: 60, profitPercent: -5, smartBigPosRemainPct: 50 }), PL_LEG);
            assert.strictEqual(at60.pass, true, t);
            assert.ok(at60.rows.every((x) => x.exempt !== 'profit_lock_loss'), `${t} 不应出现 profit_lock_loss`);
            assert.strictEqual(plRow(at60, 'smart_hold').exempt, 'profit_lock');
            const at200 = smartRow(CFG_DEF, plFrame({ boughtByPointType: t, tokenAgeSec: 200, profitPercent: -5, smartBigPosRemainPct: 50 }), PL_LEG);
            assert.strictEqual(at200.pass, false, t);
            assert.strictEqual(at200.rule, 'famous_hold', t);
            assert.ok(at200.rows.every((x) => x.exempt !== 'profit_lock_loss'), `${t} 不应出现 profit_lock_loss`);
        }
        const otherLeg = smartRow(CFG_DEF, plFrame({ smartBigPosRemainPct: 50 }), LEG);
        assert.strictEqual(otherLeg.pass, false);
        assert.strictEqual(otherLeg.rule, 'famous_hold');
        assert.ok(otherLeg.rows.every((x) => x.exempt !== 'profit_lock_loss'));
        assert.strictEqual(plRow(otherLeg, 'smart_hold').exempt, null);
    });
}

console.log('F. 配置归一化');
{
    check('F1 ★缺省开：整段省略 / 空对象 → unwoundReleasePct=20（2026-12-15 用户裁定设为缺省开）', () => { assert.strictEqual(norm({ enabled: true }).smartHold.unwoundReleasePct, 20); assert.strictEqual(norm({ enabled: true, smartHold: {} }).smartHold.unwoundReleasePct, 20); assert.strictEqual(norm({ enabled: true }).smartHold.enabled, true); });
    check('F1b 显式 0 → 0（关，= T318 之前的行为）', () => { assert.strictEqual(norm({ enabled: true, smartHold: { unwoundReleasePct: 0 } }).smartHold.unwoundReleasePct, 0); });
    check('F2 显式 20 / 50 原样保留；既有三键缺省不变', () => { for (const v of [20, 50]) { const s = norm({ enabled: true, smartHold: { unwoundReleasePct: v } }).smartHold; assert.strictEqual(s.unwoundReleasePct, v); assert.deepStrictEqual([s.maxSinceBuySec, s.sellReleaseBnb, s.releaseNoBuySec, s.enabled], [180, 0.4, 180, true]); } });
    check('F3 非法值拒启：>100 / 负 / 字符串 / null / NaN', () => { for (const v of [100.01, -1, '20', null, NaN]) { const r = Legacy.normalizeFactorSellFilterConfig({ enabled: true, smartHold: { unwoundReleasePct: v } }); assert.ok(r.error, String(v)); } });
    check('F4 enabled:false 整体省略段 / factorSellFilter.enabled:false → 机制关', () => { assert.strictEqual(Legacy.normalizeFactorSellFilterConfig({ enabled: false }).normalized, null); });
}

console.log('G. ★案源帧回归（PT163 五基线 · 仅被 smart_hold 独拦 · 静态 R≤0.2 的真实帧，smart 钱包成交逐笔转写）');
{
    // 转写自 scripts/famous-quality-study/07-smart-hold-unwind.cjs（dt=距被拦信号秒数；bn=BNB；tk=百万 token）
    // 参考实现（独立于引擎）：同脚本 groupUnwind——每钱包按链上序累计，peak 成本=净持仓×平均价的运行峰值，线 0.1B
    const CASES = [
        { name: 'w3 丁未（收益100%止盈 1 卡，浮盈 +109.3%）', ref: 0, refN: 1, evs: [
            { w: '0xd43e31', dt: -107, buy: true, bn: 0.158451, tk: 7.006 }, { w: '0xd43e31', dt: -94, buy: false, bn: 0.152794, tk: 7.006 }] },
        { name: 'w3 筷子（收益100%止盈 1 卡，浮盈 +184.8%）', ref: 13.773, refN: 3, evs: [
            { w: '0xd43e31', dt: -539, buy: true, bn: 0.158064, tk: 13.062 }, { w: '0x4af256', dt: -519, buy: true, bn: 0.098681, tk: 6.297 }, { w: '0x4af256', dt: -505, buy: false, bn: 0.104158, tk: 6.297 },
            { w: '0xd43e31', dt: -496, buy: false, bn: 0.047345, tk: 2.612 }, { w: '0xd43e31', dt: -465, buy: false, bn: 0.031838, tk: 2.09 }, { w: '0xd43e31', dt: -428, buy: false, bn: 0.019557, tk: 0.836 },
            { w: '0xec1e5d', dt: -268, buy: true, bn: 0.472403, tk: 13.278 }, { w: '0xd43e31', dt: -229, buy: false, bn: 0.049848, tk: 1.505 }, { w: '0xec1e5d', dt: -164, buy: false, bn: 0.38988, tk: 13.278 },
            { w: '0x12c0f1', dt: -37, buy: true, bn: 0.399667, tk: 12.989 }, { w: '0xd43e31', dt: -28, buy: false, bn: 0.019787, tk: 0.602 }, { w: '0x12c0f1', dt: -21, buy: false, bn: 0.456543, tk: 12.989 }] },
        { name: 'w2 myCoin（捆绑拉盘离场全清，浮盈 +67.3%）', ref: 9.657, refN: 6, evs: [
            { w: '0xb750f0', dt: -263, buy: true, bn: 0.199054, tk: 15.869 }, { w: '0x99ca58', dt: -262, buy: true, bn: 0.225812, tk: 15.008 }, { w: '0x1c2bff', dt: -238, buy: true, bn: 0.169495, tk: 7.468 },
            { w: '0x29935e', dt: -238, buy: true, bn: 0.154003, tk: 6.485 }, { w: '0x886697', dt: -238, buy: true, bn: 0.148419, tk: 6.126 }, { w: '0x99ca58', dt: -245, buy: false, bn: 0.142384, tk: 7.504 },
            { w: '0xee190b', dt: -199, buy: true, bn: 0.481013, tk: 11.983 }, { w: '0x1c2bff', dt: -200, buy: false, bn: 0.282844, tk: 7.468 }, { w: '0x29935e', dt: -200, buy: false, bn: 0.23185, tk: 6.485 },
            { w: '0x886697', dt: -200, buy: false, bn: 0.213648, tk: 6.126 }, { w: '0xb750f0', dt: -231, buy: false, bn: 0.362482, tk: 15.869 }, { w: '0x99ca58', dt: -231, buy: false, bn: 0.044342, tk: 1.876 },
            { w: '0xb959d8', dt: -179, buy: true, bn: 0.024841, tk: 0.513 }, { w: '0xb959d8', dt: -135, buy: true, bn: 0.024703, tk: 0.594 }, { w: '0xb959d8', dt: -108, buy: false, bn: 0.039124, tk: 1.107 },
            { w: '0xee190b', dt: -75, buy: false, bn: 0.422157, tk: 11.983 }, { w: '0x99ca58', dt: -42, buy: false, bn: 0.040256, tk: 1.407 }, { w: '0x99ca58', dt: -6, buy: true, bn: 0.05305, tk: 1.857 }] },
    ];
    for (const c of CASES) {
        const ws = [...new Set(c.evs.map((e) => e.w))];
        reset(new Set(ws));
        _blk = 1000;
        const fa = newFA();
        const T = T0 + 1000 * 1000;                       // 被拦信号时刻
        let li = 0;
        const evs = [...c.evs].sort((x, y) => x.dt - y.dt);
        for (const e of evs) {
            const blk = 1000 + e.dt;                      // 一秒一块（整秒 block_time）
            const px = e.bn / (e.tk * 1e6);
            fa.processTick(mk({ sender_address: e.w, trade_type: e.buy ? 'buy' : 'sell', bnb_amount: e.bn, token_amount: e.tk * 1e6, price_bnb: px, price_usd: px * 700,
                block_number: blk, timestamp: T + e.dt * 1000, tx_hash: '0xc' + (++li), log_index: li }));
        }
        _blk = 1000 + Math.max(...evs.map((e) => e.dt));
        const f = fa.buildFactorMap(TOK, T);
        check(`G ${c.name}：引擎键 = 静态参考（剩余比 ${c.ref}% / 大持仓钱包 ${c.refN}）；显式关拦 → 缺省放行`, () => {
            assert.ok(near(f.smartBigPosRemainPct, c.ref, 0.06), `remain ${f.smartBigPosRemainPct} ≠ ${c.ref}`);
            assert.strictEqual(f.smartBigPosWallets, c.refN);
            const leg = { conditionText: 'profitPercent >= 100 AND fallLegDepthPctAfterEntry >= 5' };
            const d = SGL.judgeSellGateLayer(CFG_OFF, f, leg, null, null);
            assert.strictEqual(d.rule, 'smart_hold', `显式关 rule=${d.rule}（浮盈 ${f.profitPercent}）`);
            const o = SGL.judgeSellGateLayer(CFG_DEF, f, leg, null, null);
            assert.strictEqual(o.blocked, false, '缺省（开）应放行');
            assert.strictEqual(o.gateLayer.rows.find((r) => r.id === 'smart_hold').exempt, 'smart_unwound');
        });
    }
}

console.log('H. 接线源码锁');
{
    const fa = SRC('src/services/FourMemeFactorAggregator.js');
    const count = (s, sub) => s.split(sub).length - 1;
    const iSet = fa.indexOf('state._walletNetTokens.set(walletAddr, _cur);');
    const iFresh = fa.indexOf('state._allHoldTokens += Math.max(0, _cur) - Math.max(0, _prev);', iSet);   // _test_fresh_wallet_hold E1 的同款锚（要求与本写点相距 <600）
    const iNote = fa.indexOf('this._noteSmartPosition(state, walletAddr, isBuy, bnbAmount, tokenAmount, _spSeq);', iSet);
    const iHolder = fa.indexOf('if (_prev <= 0 && _cur > 0) state.holderCount++;', iSet);
    check('H1 FA 写点唯一、与 _walletNetTokens 写点同块（钱包段唯一汇合点；位于 freshWalletHoldPct 增量维护之后、holderCount 跨界计数之前——不挤占其既有源码锁窗口）', () => assert.ok(iSet > 0 && iFresh > iSet && iFresh - iSet < 600 && iNote > iFresh && iNote < iHolder && count(fa, 'this._noteSmartPosition(state,') === 1, `${iSet} ${iFresh} ${iNote} ${iHolder}`));
    check('H2 FA 发射两键为普通键（字面量里不展开）+ factorParams 缺省 0.1', () => { assert.ok(fa.includes('smartBigPosRemainPct: smartBigPosRemainPct,') && fa.includes('smartBigPosWallets: smartBigPosWallets,') && fa.includes('smartUnwindBigPosBnb: 0.1,')); assert.ok(!/smartBigPos\w+:\s*\.\.\./.test(fa)); });
    check('H3 FactorBuilder 快照白名单带两键', () => { const fb = SRC('src/trading-engine/core/FactorBuilder.js'); assert.ok(fb.includes('smartBigPosRemainPct: factorResults.smartBigPosRemainPct ?? null,') && fb.includes('smartBigPosWallets: factorResults.smartBigPosWallets ?? null,')); });
    const sgl = SRC('src/trading-engine/core/sell-gate-layer.js');
    check('H4 门层读 smartBigPosRemainPct；释放判据 = 开关 >0 ∧ 有限数 ∧ ≤ 线', () => assert.ok(sgl.includes('const smartRemain = f.smartBigPosRemainPct;') && sgl.includes('const smartUnwoundOn = !!sh && isNum(sh.unwoundReleasePct) && sh.unwoundReleasePct > 0;') && sgl.includes('const smartUnwound = smartUnwoundOn && isNum(smartRemain) && smartRemain <= sh.unwoundReleasePct;')));
    check('H5 famous_hold 判据不读 smart 剩余比（只动 smart_hold 一行）', () => { const i = sgl.indexOf('const famousEvidence'); const j = sgl.indexOf('const famousHit'); assert.ok(i > 0 && j > i && !sgl.slice(i, j).includes('smartRemain') && !sgl.slice(i, j).includes('smartUnwound')); });
    check('H6 决策核无 Date.now', () => assert.ok(!/Date\.now\s*\(/.test(sgl)));
    check('H7 旧判定函数 judgeFactorSellFilter 不读新键（对拍基线判据一字不改）', () => { const l = SRC('src/trading-engine/core/factor-sell-filter.js'); const i = l.indexOf('function judgeFactorSellFilter(config, factors, leg)'); assert.ok(i > 0 && !l.slice(i).includes('unwoundReleasePct') && !l.slice(i).includes('smartBigPosRemainPct')); });
    // 启动日志：裸对象调用基类方法（两引擎同款入口 _initFactorSellFilter）
    const run = (raw) => { const logs = []; const self = { _experimentId: 'exp', _sellPointTypePolicyById: null, logger: { info: (_e, _t, m) => logs.push(m), warn() {}, error() {} } }; AbstractTradingEngine.prototype._initFactorSellFilter.call(self, raw); return { logs: logs.join('\n'), cfg: self._factorSellFilterCfg }; };
    check('H8 启动日志：缺省含「大持仓剩余 ≤20% 时放行（T318）」且归一化值 = 20（部署核对锚）；显式 0 不含；显式 20 同缺省', () => {
        const def = run({ enabled: true });
        assert.ok(def.logs.includes('大持仓剩余 ≤20% 时放行（T318）'), def.logs.slice(0, 400));
        assert.strictEqual(def.cfg.smartHold.unwoundReleasePct, 20);
        const off = run({ enabled: true, smartHold: { unwoundReleasePct: 0 } });
        assert.ok(!off.logs.includes('T318'));
        assert.strictEqual(off.cfg.smartHold.unwoundReleasePct, 0);
        const on = run({ enabled: true, smartHold: { unwoundReleasePct: 20 } });
        assert.ok(on.logs.includes('大持仓剩余 ≤20% 时放行（T318）'), on.logs.slice(0, 400));
        assert.strictEqual(on.cfg.smartHold.unwoundReleasePct, 20);
    });
    check('H8b ★源码锁：SMART_HOLD_DEFAULTS.unwoundReleasePct 缺省 = 20（2026-12-15 用户裁定设为缺省开——改回 0 是行为变更，须另行裁定）', () => {
        const l = SRC('src/trading-engine/core/factor-sell-filter.js');
        const i = l.indexOf('const SMART_HOLD_DEFAULTS = Object.freeze({'), j = l.indexOf('});', i);
        const blk = l.slice(i, j);
        assert.ok(i > 0 && j > i && /^\s*unwoundReleasePct:\s*20,/m.test(blk), blk);
    });
    check('H9 非法配置经引擎入口 throw 拒启', () => assert.throws(() => run({ enabled: true, smartHold: { unwoundReleasePct: 150 } }), /factorSellFilter 配置非法/));
}

console.log(`\n${failed === 0 ? '✅' : '❌'} _test_smart_unwound_release：通过 ${passed} / 失败 ${failed}`);
if (failed > 0) process.exitCode = 1; else process.exitCode = 0;
