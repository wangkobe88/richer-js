#!/usr/bin/env node
/**
 * T441 新增买入 pointType `pullback_relaunch`（回调后再启动）单测——零 DB 零网络。
 *
 * 背景（loop-20261221-0820Z P-20261221-0820-pullback-relaunch；skeptic approve_for_ab）：
 *   首波已真实冲高（athVsFloorPct >= 60）→ 回撤 20%~45% 坑内 → 低位缩量企稳
 *   （actTotalBnb30s 0.1~0.49）→ 5% 摆动上涨腿刚确认（riseLegAmplPct 5~8）+ 近 5s 上冲
 *   （chg5Pct >= 5）+ 最新一笔为买单（anchorTickIsBuy == 1）；票龄 >= 30s、市值 >= 5 BNB。
 *   active:false 试验期；排 high_hold_retail 之后 normal 之前；主包买腿数组末位追加 P33（两层同文）。
 *   零新 FA 键、零卖腿改动、FP149 / SPT8 不变；PT291 → PT292。
 *
 * 覆盖：
 *   A. 注册表：版本 / 排位 / active:false / label / 判据常量逐字 / policy / 全键在 FA 键集与快路径键集
 *   B. 判据真值表：11 子句逐句边界（恰线过 / 越线拒）/ NULL·NaN·缺键 fail-closed
 *   C. 两层同文与主包 P33：condition 逐字相等 / 腿形状 / 买腿 11→12 / 既有 11 腿零漂移 / 卖腿零改动 /
 *      validatePack / 红线 14 age preFilter 并集仍 [3s, ∞)
 *   D. 分类：缺省 active:false 落 normal；显式激活归 pullback_relaunch 且带 8 键快照
 *   E. 真实 FA 端到端：喂 tick 套帧 → 8 键满足 → 显式激活命中；末笔改卖单 → anchorTickIsBuy 0 不命中
 *   F. 版本锁 / 短名 / 模板 ?v= / 未知因子 fail-fast
 *
 * 用法：node test/_test_pullback_relaunch.cjs
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');

const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const SPTR = require(path.join(ROOT, 'src/market-analysis/sell-point-type-router.js'));
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const { PACK_DEFINITION: PACK } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
const { validatePack } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));

let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { fail++; console.log('  ✗ ' + name + '\n    ' + e.message); }
}
const noopLogger = { info() {}, warn() {}, error() {}, debug() {} };
const mkFA = () => new FA({}, noopLogger);

const ID = 'pullback_relaunch';
const LABEL = '回调后再启动：首波冲高-回撤20%~45%-回稳后再拉升';
const SHORT = '回调再启';
const COND = 'tokenAgeSec >= 30 AND athVsFloorPct >= 60 AND mcapFromPeakPct >= 20 AND mcapFromPeakPct <= 45 AND marketCap >= 5 AND riseLegAmplPct >= 5 AND riseLegAmplPct <= 8 AND chg5Pct >= 5 AND actTotalBnb30s >= 0.1 AND actTotalBnb30s <= 0.49 AND anchorTickIsBuy == 1';
const POLICY = { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' };
const ENTRY = R.POINT_TYPES.find((t) => t.id === ID);
const IDS = R.POINT_TYPES.map((t) => t.id);
const ev = new ConditionEvaluator();

// 满足全部 11 子句的基准帧（都取带内值）
const GOOD = {
    tokenAgeSec: 60,
    athVsFloorPct: 100,
    mcapFromPeakPct: 30,
    marketCap: 8,
    riseLegAmplPct: 6,
    chg5Pct: 6,
    actTotalBnb30s: 0.2,
    anchorTickIsBuy: 1,
};

console.log(`A. 注册表（${R.POINT_TYPE_VERSION}）`);
check('A1 版本 PT292 / FP149 / SPT8（FP/卖侧零改动）', () => {
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT292');
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP149');
    assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
});
check('A2 新类型在场 / active:false / label / 排位 high_hold_retail 之后 normal 之前 / id 唯一 / normal 末位', () => {
    assert.ok(ENTRY, '缺少 pullback_relaunch');
    assert.strictEqual(ENTRY.active, false, '试验期 active:false');
    assert.strictEqual(ENTRY.label, LABEL);
    assert.strictEqual(IDS.indexOf(ID), IDS.indexOf('high_hold_retail') + 1, '紧随 high_hold_retail');
    assert.strictEqual(IDS.indexOf(ID), IDS.indexOf('normal') - 1, '在 normal 之前');
    assert.strictEqual(IDS[IDS.length - 1], 'normal');
    assert.strictEqual(new Set(IDS).size, IDS.length, 'id 唯一');
});
check('A3 判据逐字同任务定义；导出常量 === 条目 condition；11 条纯 AND 原子子句、0 OR、无算术运算符', () => {
    assert.strictEqual(R.PULLBACK_RELAUNCH_CONDITION, COND);
    assert.strictEqual(ENTRY.condition, COND);
    assert.strictEqual(ENTRY.condition.split(' AND ').length, 11);
    assert.ok(!/\bOR\b/.test(ENTRY.condition), '不得含 OR');
    assert.ok(!/[+\-*/]/.test(ENTRY.condition), '判据不得含算术运算符');
});
check('A4 policy = 全豁+塞单门（factorCheckArms skip / actFront pass / cheatCheck skip / buyPoint stuffingOnly）；零显式保护臂', () => {
    assert.deepStrictEqual(ENTRY.policy, POLICY);
    assert.ok(!('factorCheckArmActivate' in ENTRY.policy), '初版零保护臂');
    assert.ok(!('factorCheckArmExempt' in ENTRY.policy));
});
check('A5 判据引用的 8 键全部为 FA 既有键（零新 FA 键）；assertPointTypesValid / validateCondition 通过；全在 _SUBSET_FAST_KEY_LIST', () => {
    const fa = mkFA();
    const keys = new Set(fa.getFactorKeys());
    assert.doesNotThrow(() => R.assertPointTypesValid([...keys]));
    const used = [...new Set(COND.match(/[A-Za-z_][A-Za-z0-9_]*/g) || [])]
        .filter((k) => !['AND', 'OR', 'IS', 'NOT', 'NULL'].includes(k));
    assert.deepStrictEqual(used.sort(), ['actTotalBnb30s', 'anchorTickIsBuy', 'athVsFloorPct', 'chg5Pct', 'marketCap', 'mcapFromPeakPct', 'riseLegAmplPct', 'tokenAgeSec']);
    for (const k of used) assert.ok(keys.has(k), `${k} 不在 FA 键集`);
    assert.strictEqual(ev.validateCondition(ev.parseCondition(COND), keys).valid, true);
    const faSrc = fs.readFileSync(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'), 'utf8');
    const start = faSrc.indexOf('const _SUBSET_FAST_KEY_LIST = [');
    const end = faSrc.indexOf('];', start);
    assert.ok(start > 0 && end > start, '未定位快路径键清单');
    const fast = new Set([...faSrc.slice(start, end).matchAll(/'([A-Za-z_][A-Za-z0-9_]*)'/g)].map((m) => m[1]));
    for (const k of used) assert.ok(fast.has(k), `${k} 不在 _SUBSET_FAST_KEY_LIST（新腿会回落慢路径）`);
});
check('A6 注册表缺省 active:false；实验级覆盖可显式启用且 normal 恒 true', () => {
    const def = R.effectivePointTypeActive(null);
    assert.strictEqual(def[ID], false);
    assert.strictEqual(def.normal, true);
    const on = R.effectivePointTypeActive({ [ID]: true });
    assert.strictEqual(on[ID], true);
    assert.strictEqual(on.normal, true);
});

console.log('B. 判据真值表（11 子句边界 / NULL·NaN·缺键 fail-closed）');
check('B1 正例帧真值 = true；11 子句逐句边界：恰线过 / 越线拒', () => {
    assert.strictEqual(ev.evaluate(COND, GOOD), true);
    const cases = [
        ['tokenAgeSec', 30, 29.99],
        ['athVsFloorPct', 60, 59.99],
        ['mcapFromPeakPct', 20, 19.99], // 下界恰线过 / 下界下越拒
        ['mcapFromPeakPct', 45, 45.01], // 上界恰线过 / 上界上越拒
        ['marketCap', 5, 4.99],
        ['riseLegAmplPct', 5, 4.99],   // 下界恰线过 / 下界下越拒
        ['riseLegAmplPct', 8, 8.01],   // 上界恰线过 / 上界上越拒
        ['chg5Pct', 5, 4.99],
        ['actTotalBnb30s', 0.1, 0.099],   // 下界恰线过 / 下界下越拒
        ['actTotalBnb30s', 0.49, 0.4901], // 上界恰线过 / 上界上越拒
        ['anchorTickIsBuy', 1, 0],
    ];
    for (const [k, passVal, failVal] of cases) {
        assert.strictEqual(ev.evaluate(COND, { ...GOOD, [k]: passVal }), true, `${k}=${passVal} 应过线`);
        assert.strictEqual(ev.evaluate(COND, { ...GOOD, [k]: failVal }), false, `${k}=${failVal} 应拒`);
    }
});
check('B2 逐键 NULL / NaN / undefined / 缺键 → fail-closed（恒 false）', () => {
    for (const k of Object.keys(GOOD)) {
        assert.strictEqual(ev.evaluate(COND, { ...GOOD, [k]: null }), false, `${k}=null 应拒`);
        assert.strictEqual(ev.evaluate(COND, { ...GOOD, [k]: NaN }), false, `${k}=NaN 应拒`);
        assert.strictEqual(ev.evaluate(COND, { ...GOOD, [k]: undefined }), false, `${k}=undefined 应拒`);
        const missing = { ...GOOD };
        delete missing[k];
        assert.strictEqual(ev.evaluate(COND, missing), false, `缺 ${k} 应拒`);
    }
    assert.strictEqual(ev.evaluate(COND, {}), false);
    assert.strictEqual(R.classifyPointType(null).type, 'normal', 'null 因子表 fail-safe 落 normal');
    assert.strictEqual(R.classifyPointType({}).type, 'normal');
});
check('B3 单子句越界互不替代（每次只动一个键，其余保持正例）', () => {
    assert.strictEqual(ev.evaluate(COND, { ...GOOD, athVsFloorPct: 60, mcapFromPeakPct: 45, riseLegAmplPct: 8, actTotalBnb30s: 0.49, tokenAgeSec: 30, marketCap: 5, chg5Pct: 5 }), true, '全部恰线仍应成立');
    assert.strictEqual(ev.evaluate(COND, { ...GOOD, athVsFloorPct: 60, mcapFromPeakPct: 45.01 }), false);
    assert.strictEqual(ev.evaluate(COND, { ...GOOD, riseLegAmplPct: 8, chg5Pct: 4.99 }), false);
    assert.strictEqual(ev.evaluate(COND, { ...GOOD, actTotalBnb30s: 0.49, anchorTickIsBuy: 0 }), false);
});

console.log('C. 两层同文与主包 P33（零卖腿改动 / 红线 14）');
const P33 = PACK.buyLegs.find((l) => l.priority === 33);
const L = (p) => PACK.buyLegs.find((l) => l.priority === p);
check('C1 两层同文：注册表判据 ≡ 主包 P33 condition（逐字同一字符串）', () => {
    assert.ok(P33, '主包缺少 P33');
    assert.strictEqual(P33.condition, ENTRY.condition);
    assert.strictEqual(P33.condition, COND);
});
check('C2 主包买腿 11→12：P33 追加数组末位；既有 11 腿顺序/priority/condition 零改动；仅 P33 绑定 pullback_relaunch', () => {
    assert.strictEqual(PACK.buyLegs.length, 12);
    assert.strictEqual(PACK.buyLegs[11], P33);
    assert.deepStrictEqual(PACK.buyLegs.map((l) => l.priority), [20, 22, 23, 26, 27, 29, 31, 32, 21, 24, 25, 33]);
    assert.deepStrictEqual(PACK.buyLegs.filter((l) => l.pointType === ID).map((l) => l.priority), [33]);
    // 既有 11 腿绑定与条件锚（防夹带改写）
    assert.strictEqual(L(20).pointType, 'market_maker_rhythm_pit');
    assert.strictEqual(L(22).pointType, 'downtrend_recovery_reentry');
    assert.strictEqual(L(23).pointType, 'stall_recovery_reentry');
    assert.strictEqual(L(26).pointType, 'market_maker_regular_pit');
    assert.strictEqual(L(27).pointType, 'high_hold_retail');
    assert.strictEqual(L(29).pointType, 'mm_early_confirm');
    assert.strictEqual(L(31).pointType, 'market_maker_late_pit');
    assert.strictEqual(L(32).pointType, 'late_pit_shakeout_reclaim');
    assert.strictEqual(L(21).pointType, 'market_maker_low_pit');
    assert.strictEqual(L(24).pointType, 'mm_early_organic_momentum');
    assert.strictEqual(L(25).pointType, 'high_momentum_cool_turnover');
    assert.strictEqual(L(26).condition, R.MM_REGULAR_PIT_CONDITION);
    assert.strictEqual(L(20).condition, R.POINT_TYPES.find((t) => t.id === 'market_maker_rhythm_pit').condition);
    assert.strictEqual(L(27).condition, R.POINT_TYPES.find((t) => t.id === 'high_hold_retail').condition);
});
check('C3 P33 腿形状：action buy / priority 33 / pointType / buyPhase first / maxExecutions null / cards 4 / signalGate 同 P27 款 / 描述在场', () => {
    assert.strictEqual(P33.action, 'buy');
    assert.strictEqual(P33.priority, 33);
    assert.strictEqual(P33.pointType, ID);
    assert.strictEqual(P33.buyPhase, 'first');
    assert.strictEqual(P33.maxExecutions, null);
    assert.strictEqual(P33.cards, 4);
    assert.deepStrictEqual(P33.signalGate, {
        maxTriggers: 3, recheckCondition: null, fpRetry: 0,
        bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 30,
    });
    assert.ok(typeof P33.description === 'string' && P33.description.includes('pullback_relaunch') && P33.description.includes('T441'));
    assert.strictEqual(validatePack(PACK).valid, true, JSON.stringify(validatePack(PACK).errors));
});
check('C4 卖侧零改动：sellLegs 仍 38 条且无 pullback_relaunch 绑定（SPT8 不变）', () => {
    assert.strictEqual(PACK.sellLegs.length, 38);
    assert.ok(!PACK.sellLegs.some((l) => (l.condition || '').includes(ID)));
});
check('C5 红线 14：P33 tokenAgeSec>=30 → range {minAgeMinutes:0.5}；首回合买腿 preFilter 并集下界仍 0.05（3s）且上界无界', () => {
    assert.deepStrictEqual(ConditionEvaluator.extractBuyRangeFromCondition(P33.condition), { minAgeMinutes: 0.5 });
    const first = PACK.buyLegs.filter((l) => l.buyPhase === 'first');
    const ranges = first.map((l) => ConditionEvaluator.extractBuyRangeFromCondition(l.condition)).filter(Boolean);
    const minLo = Math.min(...ranges.map((r) => r.minAgeMinutes ?? -Infinity));
    assert.strictEqual(minLo, 0.05, '并集下界仍 3s');
    assert.ok(ranges.some((r) => (r.minAgeMinutes ?? -Infinity) <= 0.05 && (r.maxAgeMinutes ?? Infinity) === Infinity), '并集上界仍 ∞（[3s, ∞) 不变）');
});

console.log('D. 分类（缺省不生效 / 显式激活生效）');
check('D1 缺省 active:false → 同帧落 normal；显式只开 pullback_relaunch → 归本类型且 policy / 8 键快照 / 版本正确', () => {
    assert.strictEqual(R.classifyPointType(GOOD).type, 'normal');
    const eff = Object.fromEntries(IDS.map((id) => [id, id === 'normal' || id === ID]));
    const r = R.classifyPointType(GOOD, eff);
    assert.strictEqual(r.type, ID);
    assert.strictEqual(r.label, LABEL);
    assert.deepStrictEqual(r.policy, POLICY);
    assert.strictEqual(r.version, 'PT292');
    assert.deepStrictEqual(Object.keys(r.snapshot).sort(), ['actTotalBnb30s', 'anchorTickIsBuy', 'athVsFloorPct', 'chg5Pct', 'marketCap', 'mcapFromPeakPct', 'riseLegAmplPct', 'tokenAgeSec']);
    assert.strictEqual(r.snapshot.athVsFloorPct, 100);
});
check('D2 负例同帧：缺 chg5Pct 等 → 显式激活也落 normal（不误配）', () => {
    const eff = Object.fromEntries(IDS.map((id) => [id, id === 'normal' || id === ID]));
    assert.strictEqual(R.classifyPointType({ ...GOOD, chg5Pct: null }, eff).type, 'normal');
    assert.strictEqual(R.classifyPointType({ ...GOOD, anchorTickIsBuy: 0 }, eff).type, 'normal');
});

console.log('E. 真实 FA 端到端');
function mkTick(a, { blk, li, ts, price, bnb, type, w }) {
    return {
        token_address: a, trade_type: type, trader_address: w, sender_address: w,
        price_bnb: price, bnb_amount: bnb, token_amount: bnb / price,
        block_number: blk, timestamp: ts,
        tx_hash: '0x' + blk.toString(16).padStart(8, '0'), log_index: li,
    };
}
check('E1 真 FA 喂 tick：首波冲高 +86.8% → 回撤 22.0% → 低量企稳再启 +6.5% → 8 键全满足；显式激活命中，缺省落 normal', () => {
    const fa = mkFA();
    const T0 = 1758900000000;
    const a = '0xpb00000000000000000000000000000000000001';
    fa.registerToken(a, { createdAtMs: T0, totalSupply: 1e9, symbol: 'PB', platform: 'fourmeme' });
    // 6.5 → 7.2 → 7.0（确认摆动低点 6.5）→ 8.4（首波峰）→ 7.0（确认摆动高点 8.4）→ 6.15（回调低点）→ 6.55（上涨腿 +6.5%）
    const ticks = [
        [100, 1, T0 + 1000, 6.5e-9, 0.05, 'buy', '0xw1'],
        [101, 1, T0 + 2000, 7.2e-9, 0.02, 'buy', '0xw2'],
        [102, 1, T0 + 3000, 7.0e-9, 0.02, 'buy', '0xw3'],
        [103, 1, T0 + 4000, 8.4e-9, 0.02, 'buy', '0xw4'],
        [104, 1, T0 + 5000, 7.0e-9, 0.02, 'sell', '0xw5'],
        [105, 1, T0 + 6000, 6.15e-9, 0.02, 'sell', '0xw6'],
        [106, 1, T0 + 50000, 6.55e-9, 0.15, 'buy', '0xw7'],
    ];
    for (const t of ticks) fa.processTick(mkTick(a, { blk: t[0], li: t[1], ts: t[2], price: t[3], bnb: t[4], type: t[5], w: t[6] }), { emitFactors: false });
    const f = fa.buildFactorMap(a, T0 + 50000);
    assert.ok(f.tokenAgeSec >= 30 && f.athVsFloorPct >= 60 && f.mcapFromPeakPct >= 20 && f.mcapFromPeakPct <= 45
        && f.marketCap >= 5 && f.riseLegAmplPct >= 5 && f.riseLegAmplPct <= 8 && f.chg5Pct >= 5
        && f.actTotalBnb30s >= 0.1 && f.actTotalBnb30s <= 0.49 && f.anchorTickIsBuy === 1,
        JSON.stringify({ age: f.tokenAgeSec, ath: f.athVsFloorPct, dd: f.mcapFromPeakPct, mc: f.marketCap, amp: f.riseLegAmplPct, chg5: f.chg5Pct, act30: f.actTotalBnb30s, buy: f.anchorTickIsBuy }));
    assert.strictEqual(ev.evaluate(COND, f), true);
    assert.strictEqual(R.classifyPointType(f).type, 'normal', '缺省未激活落 normal');
    const eff = Object.fromEntries(IDS.map((id) => [id, id === 'normal' || id === ID]));
    assert.strictEqual(R.classifyPointType(f, eff).type, ID, '显式激活命中');
});
check('E2 真 FA 负例：同序列末笔改卖单 → anchorTickIsBuy=0 → 不命中（显式激活也落 normal）', () => {
    const fa = mkFA();
    const T0 = 1758900000000;
    const a = '0xpb00000000000000000000000000000000000002';
    fa.registerToken(a, { createdAtMs: T0, totalSupply: 1e9, symbol: 'PB2', platform: 'fourmeme' });
    const ticks = [
        [100, 1, T0 + 1000, 6.5e-9, 0.05, 'buy', '0xw1'],
        [101, 1, T0 + 2000, 7.2e-9, 0.02, 'buy', '0xw2'],
        [102, 1, T0 + 3000, 7.0e-9, 0.02, 'buy', '0xw3'],
        [103, 1, T0 + 4000, 8.4e-9, 0.02, 'buy', '0xw4'],
        [104, 1, T0 + 5000, 7.0e-9, 0.02, 'sell', '0xw5'],
        [105, 1, T0 + 6000, 6.15e-9, 0.02, 'sell', '0xw6'],
        [106, 1, T0 + 50000, 6.55e-9, 0.15, 'sell', '0xw7'],
    ];
    for (const t of ticks) fa.processTick(mkTick(a, { blk: t[0], li: t[1], ts: t[2], price: t[3], bnb: t[4], type: t[5], w: t[6] }), { emitFactors: false });
    const f = fa.buildFactorMap(a, T0 + 50000);
    assert.strictEqual(f.anchorTickIsBuy, 0);
    assert.strictEqual(ev.evaluate(COND, f), false);
    const eff = Object.fromEntries(IDS.map((id) => [id, id === 'normal' || id === ID]));
    assert.strictEqual(R.classifyPointType(f, eff).type, 'normal');
});

console.log('F. 短名 / 模板版本 / 未知因子 fail-fast');
check('F1 收益页 POINT_TYPE_SHORT 含 pullback_relaunch: 回调再启（≤4 全角宽、无拉丁字母）', () => {
    const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_token_returns.js'), 'utf8');
    const m = js.match(/pullback_relaunch:\s*'([^']+)'/);
    assert.ok(m, 'POINT_TYPE_SHORT 缺 pullback_relaunch');
    assert.strictEqual(m[1], SHORT);
    assert.ok(m[1].length <= 4 && !/[A-Za-z]/.test(m[1]));
});
check('F2 模板脚本 ?v=6.18（由 6.17 +1）', () => {
    const tpl = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_token_returns.html'), 'utf8');
    assert.ok(tpl.includes('/static/js/experiment_token_returns.js?v=6.18'));
    assert.ok(!tpl.includes('/static/js/experiment_token_returns.js?v=6.17'));
});
check('F3 未知因子 fail-fast：validateCondition 对未知键 invalid；去掉引用键 → assertPointTypesValid throw（未知因子拦截）', () => {
    const keys = new Set(mkFA().getFactorKeys());
    assert.strictEqual(ev.validateCondition(ev.parseCondition(COND), keys).valid, true);
    keys.delete('athVsFloorPct');
    const v = ev.validateCondition(ev.parseCondition(COND), keys);
    assert.strictEqual(v.valid, false);
    assert.ok(v.errors && v.errors.some((e) => String(e).includes('athVsFloorPct')), JSON.stringify(v.errors));
    assert.throws(() => R.assertPointTypesValid([...keys]), /未知因子: athVsFloorPct/);
    const unknown = ev.validateCondition(ev.parseCondition('tokenAgeSec >= 30 AND noSuchKeyXyz >= 1'), new Set(mkFA().getFactorKeys()));
    assert.strictEqual(unknown.valid, false);
});

console.log(`\npullback_relaunch 单测：${pass} 通过，${fail} 失败`);
if (fail > 0) process.exit(1);
