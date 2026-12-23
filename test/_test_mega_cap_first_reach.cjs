#!/usr/bin/env node
/**
 * T323 续二：mega_cap 档「刚发布不久首达 40 BNB」子句单测（SPT6 续二，2026-12-16 用户
 * 「300s 直观上感觉还是有点长……其实希望放行的，是代币刚发布不久，大型 fomo 后形成的尖刺」
 * → 用户选定「首达 40 时票龄 ≤ 180 秒」；信号时市值仍 ≥40 才豁免）——零 DB 零网络。
 *
 *   A. FA 新键 tokenAgeAtMcap40Sec：首次达到 40 BNB 市值（峰价×totalSupply）时的 token 年龄秒数
 *      （ts − createdAtMs）——写一次锁存 / 未到达 null / 恰线 40 / 入场即 ≥40 取入仓票龄 /
 *      回落再涨不覆写 / 新持仓重置 / 两阶段 defer 两段恰一次 / 阈值单一真相源（= SPT SELL_CAP_LINES.megaCapBnb）
 *   B. 分类真值表 + 门层端到端（mega_cap 在场门 skip vs 后期到达回落 ultra_cap 照拦）
 *   C. 对锁：条件文本 / FactorBuilder 快照透传 / getFactorKeys / 源码锁
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const { buildFactorValuesForTimeSeries } = require(path.join(ROOT, 'src/trading-engine/core/FactorBuilder.js'));
const SPTR = require(path.join(ROOT, 'src/market-analysis/sell-point-type-router.js'));
const SGL = require(path.join(ROOT, 'src/trading-engine/core/sell-gate-layer.js'));
const Legacy = require(path.join(ROOT, 'src/trading-engine/core/factor-sell-filter.js'));

let passed = 0, failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}

const TOK = '0x' + 'a1'.repeat(20);
const T0 = 1790900000000;
const CREATED = T0 - 5000; // token_create 时刻 = T0 − 5s（票龄 = ts − CREATED）
const SUPPLY = 1e9; // marketCap = priceBnb × 1e9：40 BNB ⇔ price 4e-8
let seq = 0;
function newFA() {
    const fa = new FA({}, { info() {}, warn() {}, error() {} });
    fa.registerToken(TOK, { createdAtMs: CREATED, totalSupply: SUPPLY, symbol: 'GOT', platform: 'fourmeme' });
    return fa;
}
function feed(fa, ts, priceBnb, opts = {}) {
    const li = ++seq, bn = 100 + (opts.blockOffset || seq);
    const t = {
        token_address: TOK, trade_type: opts.sell ? 'sell' : 'buy',
        trader_address: '0x' + 'b2'.repeat(20), sender_address: '0x' + 'b2'.repeat(20),
        price_bnb: priceBnb, price_usd: priceBnb * 600,
        bnb_amount: opts.bnb != null ? opts.bnb : 0.05, token_amount: 1000,
        block_number: bn, timestamp: ts,
        tx_hash: '0xtx' + li, log_index: li,
    };
    if (opts.defer) {
        fa.processTick({ ...t, sender_address: null }, { emitFactors: false, deferWallet: true });
        fa.applyWalletTick(t);
    } else {
        fa.processTick(t, { emitFactors: false });
    }
}
const mc40 = (fa, now) => fa.buildFactorMap(TOK, now).tokenAgeAtMcap40Sec;

console.log('A. FA 键 tokenAgeAtMcap40Sec 锁存语义（票龄 = ts − createdAtMs）');
{
    check('A1 探针含键；未持仓 → null；FactorBuilder 透传（旧输入 → null 不掩盖）', () => {
        const fa = newFA();
        assert.ok(fa.getFactorKeys().has('tokenAgeAtMcap40Sec'), 'getFactorKeys 不含键');
        feed(fa, T0, 1e-8);
        assert.strictEqual(fa.buildFactorMap(TOK, T0).tokenAgeAtMcap40Sec, null);
        const snap = buildFactorValuesForTimeSeries({ tokenAgeAtMcap40Sec: 66, currentPrice: 1 });
        assert.strictEqual(snap.tokenAgeAtMcap40Sec, 66);
        assert.strictEqual(buildFactorValuesForTimeSeries({ currentPrice: 1 }).tokenAgeAtMcap40Sec, null);
    });

    check('A2 首次达到 40 BNB 市值 → 当时票龄（ts − createdAtMs）；回落再涨写一次不覆写', () => {
        const fa = newFA();
        feed(fa, T0, 1e-8);
        fa.setBuyState(TOK, { buyPriceBnb: 1e-8, buyTime: T0 + 1000 }); // 买入市值 10 BNB
        feed(fa, T0 + 10000, 2e-8);           // 20 BNB
        assert.strictEqual(mc40(fa, T0 + 10000), null, '未到 40 应 null');
        feed(fa, T0 + 20000, 3.999e-8);       // 39.99 BNB
        assert.strictEqual(mc40(fa, T0 + 20000), null, '39.99 < 40 应 null');
        feed(fa, T0 + 61000, 4e-8);           // 恰 40 BNB → 票龄 = 61000 − (−5000) = 66s
        assert.strictEqual(mc40(fa, T0 + 61000), 66, '首达 40 时票龄应为 (T0+61000−(T0−5000))/1000 = 66');
        feed(fa, T0 + 70000, 2e-8);           // 回落 20
        assert.strictEqual(mc40(fa, T0 + 70000), 66, '回落后锁存应保持 66');
        feed(fa, T0 + 80000, 5e-8);           // 再涨 50
        assert.strictEqual(mc40(fa, T0 + 80000), 66, '再涨不得覆写首达票龄');
    });

    check('A3 入场即 ≥40 BNB → 入仓时票龄；新持仓重置（clear → null；再买重算）', () => {
        const fa = newFA();
        feed(fa, T0, 4.5e-8);  // 45 BNB
        fa.setBuyState(TOK, { buyPriceBnb: 4.5e-8, buyTime: T0 + 5000 });
        assert.strictEqual(mc40(fa, T0 + 6000), 10, '入场即 ≥40 → 首达票龄 = (T0+5000−(T0−5000))/1000 = 10');
        fa.clearBuyState(TOK);
        assert.strictEqual(fa.buildFactorMap(TOK, T0 + 7000).tokenAgeAtMcap40Sec, null, '清仓后无持仓应 null');
        // 再买时价格已回落 10 BNB → 重新 null，随后又到 40 → 按新买点之后的首次到达计票龄
        feed(fa, T0 + 10000, 1e-8);
        fa.setBuyState(TOK, { buyPriceBnb: 1e-8, buyTime: T0 + 11000 });
        assert.strictEqual(mc40(fa, T0 + 12000), null, '新仓未到 40 应 null');
        feed(fa, T0 + 31000, 4.2e-8);
        assert.strictEqual(mc40(fa, T0 + 31000), 36, '新仓首达票龄应为 (T0+31000−(T0−5000))/1000 = 36');
    });

    check('A4 从未到达 40 → null', () => {
        const fa = newFA();
        feed(fa, T0, 1e-8);
        fa.setBuyState(TOK, { buyPriceBnb: 1e-8, buyTime: T0 + 1000 });
        feed(fa, T0 + 10000, 3.5e-8);
        feed(fa, T0 + 20000, 2e-8);
        assert.strictEqual(mc40(fa, T0 + 20000), null);
    });

    check('A5 ★两阶段喂食（deferWallet 价格段 / applyWalletTick 钱包段）与直推逐位相同（恰一次）', () => {
        const seqTicks = [
            [T0, 1e-8], [T0 + 10000, 2e-8], [T0 + 30000, 4e-8], [T0 + 40000, 2e-8],
        ];
        const direct = newFA(), two = newFA();
        direct.setBuyState(TOK, { buyPriceBnb: 1e-8, buyTime: T0 + 1000 });
        two.setBuyState(TOK, { buyPriceBnb: 1e-8, buyTime: T0 + 1000 });
        for (const [ts, p] of seqTicks) feed(direct, ts, p, { defer: false });
        seq = 5000;
        for (const [ts, p] of seqTicks) feed(two, ts, p, { defer: true });
        assert.strictEqual(mc40(direct, T0 + 40000), 35);
        assert.strictEqual(mc40(two, T0 + 40000), 35, '两阶段应与直推同值');
    });

    check('A6 阈值单一真相源：FA 锁存线 === SPT SELL_CAP_LINES.megaCapBnb === 40', () => {
        assert.strictEqual(SPTR.SELL_CAP_LINES.megaCapBnb, 40);
        const fa = newFA();
        feed(fa, T0, 1e-8);
        fa.setBuyState(TOK, { buyPriceBnb: 1e-8, buyTime: T0 + 1000 });
        feed(fa, T0 + 5000, 3.9999999e-8); // 39.999999 < 40
        assert.strictEqual(mc40(fa, T0 + 5000), null, '略低于 40 不应锁存');
        feed(fa, T0 + 6000, 4.0000001e-8);
        assert.strictEqual(mc40(fa, T0 + 6000), 11, '略高于 40 应锁存（票龄 (6000+5000)/1000 = 11）');

        const src = fs.readFileSync(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'), 'utf8');
        assert.ok(/const \{ SELL_CAP_LINES: _SELL_CAP_LINES \} = require\('\.\.\/market-analysis\/sell-point-type-router'\)/.test(src),
            'FA 须从 SPT 注册表引入 SELL_CAP_LINES（阈值单一真相源）');
        assert.ok(/const _MEGA_CAP_MCAP_BNB = _SELL_CAP_LINES\.megaCapBnb;/.test(src), 'FA 阈值取 SELL_CAP_LINES.megaCapBnb');
        assert.ok(/pos\.mcap40TokenAgeSec = Math\.max\(0, \(ts - state\.createdAtMs\) \/ 1000\);/.test(src), 'FA 锁存值须为 ts − createdAtMs 票龄秒');
    });
}

console.log('B. 分类真值表 + 门层端到端（mega_cap vs ultra_cap 回落）');
{
    const norm = (raw) => { const r = Legacy.normalizeFactorSellFilterConfig(raw); if (r.error) throw new Error(r.error); return r.normalized; };
    const CFG = norm({ enabled: true, machineHold: { enabled: true } });
    const FAME = { sinceLastFamousBigBuySec: 5, recentFamousSellBnb: 0 };
    const SMART = { sinceLastSmartBigBuySec: 5, recentSmartSellBnb: 0 };
    const cls = (f) => SPTR.classifySellPointType(f);

    const MM = 'market_maker_regular_pit';
    check('B1 分类真值表：做市票 ∧ 市值≥40 ∧ 首达票龄≤180 → mega_cap；>180 / null / 键缺席 / 市值<40 / 非做市买入类型 → ultra_cap 或原档', () => {
        assert.strictEqual(cls({ boughtByPointType: MM, marketCap: 45, tokenAgeAtMcap40Sec: 0 }).type, 'mega_cap');
        assert.strictEqual(cls({ boughtByPointType: MM, marketCap: 45, tokenAgeAtMcap40Sec: 100 }).type, 'mega_cap');
        assert.strictEqual(cls({ boughtByPointType: MM, marketCap: 45, tokenAgeAtMcap40Sec: 180 }).type, 'mega_cap', '恰线 180 归 mega_cap（<=）');
        assert.strictEqual(cls({ boughtByPointType: MM, marketCap: 45, tokenAgeAtMcap40Sec: 180.01 }).type, 'ultra_cap');
        assert.strictEqual(cls({ boughtByPointType: MM, marketCap: 45, tokenAgeAtMcap40Sec: 278 }).type, 'ultra_cap');
        assert.strictEqual(cls({ boughtByPointType: MM, marketCap: 45, tokenAgeAtMcap40Sec: null }).type, 'ultra_cap');
        assert.strictEqual(cls({ marketCap: 45, tokenAgeAtMcap40Sec: 10 }).type, 'ultra_cap', '买入类型缺失 → ultra_cap');
        assert.strictEqual(cls({ boughtByPointType: MM, marketCap: 45 }).type, 'ultra_cap', '键缺席（旧 FA / 未持仓）→ ultra_cap');
        assert.strictEqual(cls({ boughtByPointType: MM, marketCap: 36, tokenAgeAtMcap40Sec: 50 }).type, 'ultra_cap', '信号时市值<40 → 回 ultra_cap（不豁免）');
        assert.strictEqual(cls({ boughtByPointType: MM, marketCap: 20, tokenAgeAtMcap40Sec: 50 }).type, 'high_cap');
        // SPT6 续三（2026-12-16 用户「只针对做市票 / 高点站住臂不应受影响」）：非做市买入类型即使满足条件也落 ultra_cap
        for (const bpt of ['high_hold_retail', 'steady_trend_climb', 'suspected_weak_zhuang']) {
            assert.strictEqual(cls({ boughtByPointType: bpt, marketCap: 45, tokenAgeAtMcap40Sec: 10 }).type, 'ultra_cap', `${bpt} 不应命中 mega_cap`);
        }
        for (const bpt of ['market_maker_rhythm_pit', 'mm_early_confirm']) {
            assert.strictEqual(cls({ boughtByPointType: bpt, marketCap: 45, tokenAgeAtMcap40Sec: 10 }).type, 'mega_cap', `${bpt} 属做市系应命中`);
        }
    });

    check('B2 门层端到端：早达 40（mega_cap）三个在场门不拦；后期到达 / 回落后（ultra_cap）famous 照拦', () => {
        const fast = SGL.judgeSellGateLayer(CFG, { boughtByPointType: MM, marketCap: 45, tokenAgeAtMcap40Sec: 60, ...FAME }, null);
        assert.strictEqual(fast.pointType.type, 'mega_cap');
        assert.strictEqual(fast.blocked, false);
        assert.strictEqual(fast.gateLayer.rows.find((r) => r.id === 'famous_hold').activated, false);
        const fastSmart = SGL.judgeSellGateLayer(CFG, { boughtByPointType: MM, marketCap: 45, tokenAgeAtMcap40Sec: 60, ...SMART }, null);
        assert.strictEqual(fastSmart.blocked, false);
        assert.strictEqual(fastSmart.gateLayer.rows.find((r) => r.id === 'smart_hold').activated, false);

        const late = SGL.judgeSellGateLayer(CFG, { boughtByPointType: MM, marketCap: 45, tokenAgeAtMcap40Sec: 181, ...FAME }, null);
        assert.strictEqual(late.pointType.type, 'ultra_cap');
        assert.strictEqual(late.blocked, true);
        assert.strictEqual(late.rule, 'famous_hold');
        const fallback = SGL.judgeSellGateLayer(CFG, { boughtByPointType: MM, marketCap: 36, tokenAgeAtMcap40Sec: 60, ...FAME }, null);
        assert.strictEqual(fallback.pointType.type, 'ultra_cap');
        assert.strictEqual(fallback.blocked, true);
        assert.strictEqual(fallback.rule, 'famous_hold');
        // ★非做市买入类型（高点站住等）：即使市值 45 ∧ 票龄 60s ∧ famous 在场 → mega_cap 不命中、famous 照拦
        const hhr = SGL.judgeSellGateLayer(CFG, { boughtByPointType: 'high_hold_retail', marketCap: 45, tokenAgeAtMcap40Sec: 60, ...FAME }, null);
        assert.strictEqual(hhr.pointType.type, 'ultra_cap');
        assert.strictEqual(hhr.blocked, true);
        assert.strictEqual(hhr.rule, 'famous_hold');
    });
}

console.log('C. 对锁：条件文本 / 源码');
{
    check('C1 注册表条件 = 做市系买入类型 ∧ marketCap >= 40 ∧ tokenAgeAtMcap40Sec <= 180；常量 180；键在 FA 键集/启动防线通过', () => {
        const type = SPTR.SELL_POINT_TYPES.find((t) => t.id === 'mega_cap');
        assert.strictEqual(SPTR.sellPointTypeConditionText(type), "(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'mm_early_organic_momentum' OR boughtByPointType == 'high_momentum_cool_turnover' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'mm_early_sellpoint_block' OR boughtByPointType == 'market_maker_late_pit' OR boughtByPointType == 'mm_early_sellpoint_famous' OR boughtByPointType == 'mm_early_sellpoint_peakcap' OR boughtByPointType == 'mm_early_sellpoint_effective_buy' OR boughtByPointType == 'mm_early_absorption_rebound' OR boughtByPointType == 'mm_early_sellpoint' OR boughtByPointType == 'mm_early_organic_absorption') AND marketCap >= 40 AND tokenAgeAtMcap40Sec <= 180");
        assert.strictEqual(SPTR.MEGA_CAP_FIRST_REACH_MAX_AGE_SEC, 180);
        const keys = new FA({}).getFactorKeys();
        SPTR.assertSellPointTypesValid(keys); // 未知因子会 throw
    });
}

console.log(`\nT323 续二 mega_cap 首达 40 时票龄单测：${passed} 通过 / ${failed} 失败`);
if (failed > 0) process.exit(1);
