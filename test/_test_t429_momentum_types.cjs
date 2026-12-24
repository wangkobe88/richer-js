#!/usr/bin/env node
/**
 * T429 五窗金狗漏放复盘新增两类型（PT280）单测——零 DB 零网络。
 *
 * 背景：t424b 五窗（w0~w4）金狗漏放复盘确认 12-17 后新金狗形态变化；在五窗基线被拦 BUY 信号池上
 * 静态筛得两条五窗全正子集，新增两类型（均 active:false 试验期、实验级 --point-types 启用）：
 *   1) mm_early_organic_momentum「做市币-早买·多渠道强动能」
 *      底形状（早买确认判据币龄下界 4→3）∧ gmgnRouterBuySharePct <= 60 ∧ riseSpeed >= 450
 *   2) high_momentum_cool_turnover「高位强势·换手不过热」
 *      同底形状 ∧ chg30Pct >= 175 ∧ relTrades180s <= 70（与基线已执行信号零重叠）
 * 主包买腿数组末位追加 P24/P25 两条同文腿，policy 共用九条防派发/弱筹码保护臂，卖侧零改动。
 *
 * 覆盖：
 *   A. 注册表：版本/排位（low → A → B → regular）/active:false/判据常量与 policy/FA 键集校验
 *   B. 判据真值表：临界值（<=60、>=450、>=175、<=70）/ 缺键或 null fail-closed / 与已有做市类型边界
 *   C. 分类优先级：缺省回落 regular；显式启用后新类型先于 regular/early 认领；A 先于 B
 *   D. 主包两层同文：P24/P25 位置、绑定、condition ≡ 注册表、signalGate/cards、快路径键集、红线 14 age 并集
 *   E. 保护臂均为真实显式激活臂码；web 收益页短名（≤4 字、无拉丁字母）
 *
 * 用法：node test/_test_t429_momentum_types.cjs
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');

const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const { PACK_DEFINITION: PACK } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
const { validatePack } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));

let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { fail++; console.log('  ✗ ' + name + '\n    ' + e.message); }
}

const ID_A = 'mm_early_organic_momentum';
const ID_B = 'high_momentum_cool_turnover';
const TYPE_A = R.POINT_TYPES.find((t) => t.id === ID_A);
const TYPE_B = R.POINT_TYPES.find((t) => t.id === ID_B);
const IDS = R.POINT_TYPES.map((t) => t.id);
const PROTECT_ARMS = ['mm_heavy_sell_pressure', 'mm_giant_buy_block', 'mm_big_buyer_dumping', 'mm_dev_partial_sell', 'mm_exact_roundtrip', 'mm_thin_main_blocks', 'mm_holder_stall', 'mm_holder_recent4_no_growth'];
// PT287 松绑：mm_early_organic_momentum 移除 mm_early_low_exact_sell（仅 early_confirm 校准的臂被误继承）；B 仍保留
const PROTECT_ARMS_B = [...PROTECT_ARMS, 'mm_early_low_exact_sell'];
const B_PROTECT_ARMS = [...PROTECT_ARMS_B, 'dev_unwound', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'hmct_sybil_cluster_thin', 'hmct_chg30_overextended', 'hmct_holders_ex_dust_low']; // T429 续一：B 专属追加 dev_unwound；P-20261222-0400 末位追加 hmct_sybil_cluster_thin；P-20261222-0400 追加 hmct_chg30_overextended
const BASE_COND = 'tokenAgeSec >= 3 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5';

// 满足共享底形状的基准帧（不命中强势/低位做市：act 3.0 < 3.75 且 curVs 120 > 100）
const BASE_FRAME = {
    tokenAgeSec: 10, buyCount: 30, actTotalBnb: 3.0, tradesPerSecSinceLaunch: 2, blockGapLe1Pct16: 90,
    bundle2WalletBnbSharePct: 70, firstBlockBuySupplyPct: 10, launchBundleClusterSharePct: 10,
    currentVsLaunchPct: 120, tradedBlkCount: 10, minMaxBlockSpan: 10,
    gmgnRouterBuySharePct: 50, riseSpeed: 500, chg30Pct: 200, relTrades180s: 20,
    // 其他活跃类型判据键（避免误命中）
    tokenAgeSecLegacy: null,
};
const ev = new ConditionEvaluator();

console.log(`A. 注册表（${R.POINT_TYPE_VERSION}）`);
check('A1 版本 PT292；两类型在场、PT287 起 active:true 缺省激活；排位 low → A → B → regular；normal 仍末位', () => {
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT328');
    assert.ok(TYPE_A && TYPE_B);
    assert.strictEqual(TYPE_A.active, true);
    assert.strictEqual(TYPE_B.active, true);
    assert.strictEqual(IDS.indexOf(ID_A), IDS.indexOf('market_maker_low_pit') + 1);
    assert.strictEqual(IDS.indexOf(ID_B), IDS.indexOf(ID_A) + 1);
    assert.strictEqual(IDS.indexOf('mm_early_organic_absorption'), IDS.indexOf(ID_B) + 1);
    assert.strictEqual(IDS.indexOf('market_maker_regular_pit'), IDS.indexOf('mm_early_organic_absorption') + 1);
    assert.strictEqual(IDS[IDS.length - 1], 'normal');
    assert.strictEqual(IDS.length, 28);
});
check('A2 label/判据逐字：A = 底形状 ∧ gmgnRouterBuySharePct <= 60 ∧ riseSpeed >= 450；B = 底形状 ∧ chg30Pct >= 175 ∧ relTrades180s <= 70 ∧ buyCount <= 42', () => {
    assert.strictEqual(TYPE_A.label, '做市币-早买·多渠道强动能：非GMGN主路由包场-开盘快速拉升');
    assert.strictEqual(TYPE_B.label, '高位强势·换手不过热：30秒急涨拉升-近180秒成交笔数克制');
    assert.strictEqual(R.MM_ORGANIC_MOMENTUM_BASE_CONDITION, BASE_COND);
    assert.strictEqual(TYPE_A.condition, `${BASE_COND} AND gmgnRouterBuySharePct <= 60 AND riseSpeed >= 450`);
    assert.strictEqual(TYPE_B.condition, `${BASE_COND} AND chg30Pct >= 175 AND relTrades180s <= 70 AND buyCount <= 42`);
    assert.strictEqual(TYPE_A.condition, R.MM_EARLY_ORGANIC_MOMENTUM_CONDITION);
    assert.strictEqual(TYPE_B.condition, R.HIGH_MOMENTUM_COOL_TURNOVER_CONDITION);
});
check('A3 policy：全豁 + 塞单门 + 十条保护臂（A；T445 起 +mm_early_huge_block_buy）/ 十三条（B 追加 dev_unwound / T446 / T448 / P-20261222-0400 hmct_chg30_overextended）', () => {
    const expA = {
        factorCheckArms: 'skip', factorCheckArmActivate: [...PROTECT_ARMS, 'mm_early_huge_block_buy', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'organic_dev_selfbuy_high', 'organic_max_block_buy_wallets_low'],
        actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly',
    };
    assert.deepStrictEqual(TYPE_A.policy, expA);
    assert.deepStrictEqual(TYPE_B.policy, { ...expA, factorCheckArmActivate: B_PROTECT_ARMS });
});
check('A4 FA 真键集校验通过；九条保护臂均为真实显式激活臂码', () => {
    const keys = new FA({}, { info() {}, warn() {}, error() {} }).getFactorKeys();
    assert.doesNotThrow(() => R.assertPointTypesValid(keys));
    for (const arm of [...PROTECT_ARMS, 'mm_early_low_exact_sell']) {
        assert.ok(FP.GATE_ARM_CODES[arm], `${arm} 须为真实臂码`);
        assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(arm), `${arm} 须为显式激活臂`);
    }
});
check('A5 缺省有效激活表两类型皆 true（PT287 起）；实验级覆盖可分别打开', () => {
    assert.strictEqual(R.effectivePointTypeActive(null)[ID_A], true);
    assert.strictEqual(R.effectivePointTypeActive(null)[ID_B], true);
    const eff = R.effectivePointTypeActive({ [ID_A]: true, [ID_B]: true });
    assert.strictEqual(eff[ID_A], true);
    assert.strictEqual(eff[ID_B], true);
    assert.strictEqual(eff.normal, true);
});

console.log('B. 判据真值表（边界 / 缺证据 fail-closed）');
check('B1 A：gmgnRouterBuySharePct 恰 60 过 / 60.01 拒；riseSpeed 恰 450 过 / 449.99 拒', () => {
    const good = { ...BASE_FRAME, gmgnRouterBuySharePct: 60, riseSpeed: 450, chg30Pct: 0, relTrades180s: 999 };
    assert.strictEqual(ev.evaluate(TYPE_A.condition, good), true);
    assert.strictEqual(ev.evaluate(TYPE_A.condition, { ...good, gmgnRouterBuySharePct: 60.01 }), false);
    assert.strictEqual(ev.evaluate(TYPE_A.condition, { ...good, riseSpeed: 449.99 }), false);
    assert.strictEqual(ev.evaluate(TYPE_A.condition, { ...good, gmgnRouterBuySharePct: 50, riseSpeed: 500 }), true);
});
check('B2 B：chg30Pct 恰 175 过 / 174.99 拒；relTrades180s 恰 70 过 / 70.01 拒', () => {
    const good = { ...BASE_FRAME, chg30Pct: 175, relTrades180s: 70, gmgnRouterBuySharePct: 100, riseSpeed: 0 };
    assert.strictEqual(ev.evaluate(TYPE_B.condition, good), true);
    assert.strictEqual(ev.evaluate(TYPE_B.condition, { ...good, chg30Pct: 174.99 }), false);
    assert.strictEqual(ev.evaluate(TYPE_B.condition, { ...good, relTrades180s: 70.01 }), false);
    assert.strictEqual(ev.evaluate(TYPE_B.condition, { ...good, chg30Pct: 200, relTrades180s: 20 }), true);
});
check('B3 键缺席 / null → fail-closed 不命中（gmgnRouterBuySharePct null 是 router 无买证据语义）', () => {
    const goodA = { ...BASE_FRAME, chg30Pct: 0, relTrades180s: 999 };
    assert.strictEqual(ev.evaluate(TYPE_A.condition, { ...goodA, gmgnRouterBuySharePct: null }), false);
    assert.strictEqual(ev.evaluate(TYPE_A.condition, { ...goodA, riseSpeed: null }), false);
    const goodB = { ...BASE_FRAME, gmgnRouterBuySharePct: 100, riseSpeed: 0 };
    assert.strictEqual(ev.evaluate(TYPE_B.condition, { ...goodB, chg30Pct: null }), false);
    assert.strictEqual(ev.evaluate(TYPE_B.condition, { ...goodB, relTrades180s: null }), false);
    // T429 续一：buyCount 边界（42 过 / 43 拒 / null 拒）
    assert.strictEqual(ev.evaluate(TYPE_B.condition, { ...goodB, buyCount: 42 }), true);
    assert.strictEqual(ev.evaluate(TYPE_B.condition, { ...goodB, buyCount: 43 }), false);
    assert.strictEqual(ev.evaluate(TYPE_B.condition, { ...goodB, buyCount: null }), false);
    const noBc = { ...goodB }; delete noBc.buyCount;
    assert.strictEqual(ev.evaluate(TYPE_B.condition, noBc), false);
    const noKeyA = { ...goodA }; delete noKeyA.gmgnRouterBuySharePct;
    assert.strictEqual(ev.evaluate(TYPE_A.condition, noKeyA), false);
});
check('B4 共享底形状门槛：tokenAgeSec 2.99 拒、3 过；actTotalBnb 2.09 拒；curVs 120 过 / 301 拒；cvs 100 帧仍可命中（仅归新类型前提是 rhythm 未激活）', () => {
    const goodA = { ...BASE_FRAME, chg30Pct: 0, relTrades180s: 999 };
    assert.strictEqual(ev.evaluate(TYPE_A.condition, { ...goodA, tokenAgeSec: 2.99 }), false);
    assert.strictEqual(ev.evaluate(TYPE_A.condition, { ...goodA, tokenAgeSec: 3 }), true);
    assert.strictEqual(ev.evaluate(TYPE_A.condition, { ...goodA, actTotalBnb: 2.09 }), false);
    assert.strictEqual(ev.evaluate(TYPE_A.condition, { ...goodA, actTotalBnb: 2.1 }), true);
    assert.strictEqual(ev.evaluate(TYPE_A.condition, { ...goodA, currentVsLaunchPct: 301 }), false);
    assert.strictEqual(ev.evaluate(TYPE_A.condition, { ...goodA, currentVsLaunchPct: 80 }), true);
});

console.log('C. 分类优先级（classifyPointType）');
check('C1 两类型均关（显式覆盖 false）：A/B 帧均回落 regular', () => {
    const eff = { ...R.effectivePointTypeActive(null), [ID_A]: false, [ID_B]: false };
    const frameA = { ...BASE_FRAME, chg30Pct: 0, relTrades180s: 999 };
    const frameB = { ...BASE_FRAME, gmgnRouterBuySharePct: 100, riseSpeed: 0 };
    assert.strictEqual(R.classifyPointType(frameA, eff).type, 'market_maker_regular_pit');
    assert.strictEqual(R.classifyPointType(frameB, eff).type, 'market_maker_regular_pit');
});
check('C2 只开 A（显式关 B）：A 帧归 A；B 帧（A 不成立）仍归 regular', () => {
    const eff = { ...R.effectivePointTypeActive(null), [ID_A]: true, [ID_B]: false };
    const frameA = { ...BASE_FRAME, chg30Pct: 0, relTrades180s: 999 };
    const frameB = { ...BASE_FRAME, gmgnRouterBuySharePct: 100, riseSpeed: 0 };
    assert.strictEqual(R.classifyPointType(frameA, eff).type, ID_A);
    assert.strictEqual(R.classifyPointType(frameB, eff).type, 'market_maker_regular_pit');
});
check('C3 同开 A+B：B 帧归 B；同时满足 A/B 的帧 A 先认领（排位 A → B）', () => {
    const eff = { ...R.effectivePointTypeActive(null), [ID_A]: true, [ID_B]: true };
    const frameB = { ...BASE_FRAME, gmgnRouterBuySharePct: 100, riseSpeed: 0 };
    const frameBoth = { ...BASE_FRAME };
    const rB = R.classifyPointType(frameB, eff);
    const rBoth = R.classifyPointType(frameBoth, eff);
    assert.strictEqual(rB.type, ID_B);
    assert.strictEqual(rB.policy, TYPE_B.policy);
    assert.strictEqual(rBoth.type, ID_A);
    assert.strictEqual(rBoth.policy, TYPE_A.policy);
    assert.strictEqual(rBoth.version, 'PT328');
});
check('C4 只激活 normal：两帧一律落 normal（不泄漏给新类型）', () => {
    const eff = Object.fromEntries(IDS.map((id) => [id, id === 'normal']));
    const frameA = { ...BASE_FRAME, chg30Pct: 0, relTrades180s: 999 };
    assert.strictEqual(R.classifyPointType(frameA, eff).type, 'normal');
});

console.log('D. 主包两层同文（P24/P25）');
const L24 = PACK.buyLegs.find((l) => l.priority === 24);
const L25 = PACK.buyLegs.find((l) => l.priority === 25);
check('D1 P24/P25 位于买腿数组中间原位（既有位置 id 零漂移；Round0e P36/P37 末位）；绑定新类型；condition ≡ 注册表', () => {
    assert.strictEqual(PACK.buyLegs.length, 22);
    assert.strictEqual(PACK.buyLegs[9], L24);
    assert.strictEqual(PACK.buyLegs[10], L25);
    assert.strictEqual(L24.pointType, ID_A);
    assert.strictEqual(L25.pointType, ID_B);
    assert.strictEqual(L24.condition, TYPE_A.condition);
    assert.strictEqual(L25.condition, TYPE_B.condition);
    assert.strictEqual(L24.pointType, PACK.buyLegs.find((l) => l.pointType === ID_A).pointType);
});
check('D2 腿形状：action buy / first / maxExecutions null / cards 4 / signalGate 同 P26 款（maxTriggers 3 · cooldown 3s）', () => {
    for (const l of [L24, L25]) {
        assert.strictEqual(l.action, 'buy');
        assert.strictEqual(l.buyPhase, 'first');
        assert.strictEqual(l.maxExecutions, null);
        assert.strictEqual(l.cards, 4);
        assert.deepStrictEqual(l.signalGate, { maxTriggers: 3, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 3 });
    }
    assert.strictEqual(validatePack(PACK).valid, true);
});
check('D3 新腿 condition 引用键全部落在 FA 快路径键集 _SUBSET_FAST_KEY_LIST（不因新腿回落慢路径）', () => {
    const faSrc = fs.readFileSync(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'), 'utf8');
    const start = faSrc.indexOf('const _SUBSET_FAST_KEY_LIST = [');
    const end = faSrc.indexOf('];', start);
    assert.ok(start > 0 && end > start, '未定位快路径键清单');
    const fast = new Set([...faSrc.slice(start, end).matchAll(/'([A-Za-z_][A-Za-z0-9_]*)'/g)].map((m) => m[1]));
    for (const l of [L24, L25]) {
        const keys = [...new Set((l.condition.match(/[A-Za-z_][A-Za-z0-9_]*/g) || []))]
            .filter((k) => !['AND', 'OR', 'IS', 'NOT', 'NULL'].includes(k));
        for (const k of keys) assert.ok(fast.has(k), `${l.priority} 引用键 ${k} 不在快路径清单`);
    }
});
check('D4 红线 14：P24/P25 币龄子句 = 3s（minAgeMinutes 0.05），首回合并集下界仍 0.05s', () => {
    for (const l of [L24, L25]) {
        assert.deepStrictEqual(ConditionEvaluator.extractBuyRangeFromCondition(l.condition), { minAgeMinutes: 0.05 });
    }
    const first = PACK.buyLegs.filter((l) => l.buyPhase === 'first');
    const ranges = first.map((l) => ConditionEvaluator.extractBuyRangeFromCondition(l.condition)).filter(Boolean);
    const minLo = Math.min(...ranges.map((r) => r.minAgeMinutes ?? -Infinity));
    assert.strictEqual(minLo, 0.05);
});

console.log('E. FA 快路径市场截面键补齐（T416 marketBnbPerWallet10m 引用但清单漏列）');
check('E1 子集快速路径市场截面键逐位等于全量（含 marketBnbPerWallet10m 非 null）', () => {
    const fa = new FA({}, { info() {}, warn() {}, error() {} });
    FA.setMarketFeedEnabled(false);
    FA.setMarketFeedEnabled(true);
    try {
        const T0 = 1758900000000; // 分钟对齐
        const tok = '0xmkt';
        fa.registerToken(tok, { createdAtMs: T0, totalSupply: 1e9, symbol: 'MKT' });
        const mk = (i, ts, bnb) => ({
            token_address: tok, trade_type: 'buy', trader_address: '0xM', sender_address: '0xM',
            price_bnb: 1e-8, bnb_amount: bnb, token_amount: 100, block_number: 900000 + i,
            timestamp: ts, tx_hash: '0x' + i.toString(16).padStart(8, '0'), log_index: 0,
        });
        fa.processTick(mk(1, T0 + 1000, 1), { emitFactors: false });
        fa.processTick(mk(2, T0 + 2000, 1), { emitFactors: false });
        const now = T0 + 3000;
        const keys = ['marketBnbPerWallet10m', 'marketAvgTradeBnb10m', 'marketActiveWallets10m', 'marketFlowBsRatio10m', 'tokenAgeSec', 'actTotalBnb'];
        const full = fa.buildFactorMap(tok, now);
        const sub = fa.buildTriggerFactorMap(tok, now, keys);
        assert.strictEqual(Object.keys(sub).length, keys.length, '快路径只返回 neededKeys');
        for (const k of keys) assert.ok(Object.is(full[k], sub[k]), `${k} full≠sub`);
        assert.strictEqual(sub.marketBnbPerWallet10m, 2, '总 2 BNB ÷ 1 活跃钱包 = 2 BNB');
    } finally {
        FA.setMarketFeedEnabled(false);
    }
});

console.log('F. 前端短名');
check('E1 收益页 POINT_TYPE_SHORT 含两新类型（≤4 字、无拉丁字母）', () => {
    const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_token_returns.js'), 'utf8');
    for (const [id, short] of [[ID_A, '强动早买'], [ID_B, '强势换手']]) {
        const m = js.match(new RegExp(`${id}:\\s*'([^']+)'`));
        assert.ok(m, `短名表缺 ${id}`);
        assert.strictEqual(m[1], short);
        assert.ok(m[1].length <= 4 && !/[A-Za-z]/.test(m[1]));
    }
});

console.log(`\nT429 新类型/买腿单测：${pass} 通过，${fail} 失败`);
if (fail > 0) process.exit(1);
