#!/usr/bin/env node
'use strict';
/**
 * P-20261223-0157-near-grad-rebase 零 DB 零网络单测：near_graduation_mm pointType v2（rebase 到现行 main）
 *   A. 注册表/版本/排位/policy/active:false/无 premise/非做市/短名表/模板版本
 *   B. trigger 真值表与边界（0.7 / 0.95 / actTotalBnb30s 2 / devSelfBuySupplyPct 5 / quoteToken null vs string / platform）
 *   C. FA quoteToken 键（写点/真值表/write-once/getFactorKeys/subset 快路径 + P42 全触发键集快路径不回落完整构建/端到端分类）
 *   D. 临时 A/B 包：主包 v184 不动（DB 实际 21 买/40 卖；代码 PACK_DEFINITION 22 买含 T467 未部署 P41）；临时包 22 买/40 卖；P42 两层同文/字段/SG 同 P31；
 *      34 条排除（30 通用 + 4 弱庄检测）+ 6 条正向腿单测锁 near 恒假；既有 28 类型与 NULL 手工买逐位等价；卖腿签名保持
 *   E. 三通道 quote_token 透传源码锁（window/source/case_ticks 同列同组装 + CaseCollectionService 复制）
 * 用法：node test/_test_near_graduation_mm.cjs
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const SPTR = require(path.join(ROOT, 'src/market-analysis/sell-point-type-router.js'));
const MM = require(path.join(ROOT, 'src/market-analysis/market-maker-types.js'));
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
const T = require(path.join(ROOT, 'scripts/tmp-neargrad-ab-pack.cjs'));
const SGL = require(path.join(ROOT, 'src/trading-engine/core/sell-gate-layer.js'));
const { isProfitLockExitCondition } = require(path.join(ROOT, 'src/market-analysis/profit-lock-exit.js'));
const { validatePack } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
const { resolveEnginePremise } = require(path.join(ROOT, 'src/trading-engine/core/entry-premise.js'));

const TYPE_ID = 'near_graduation_mm';
const CONDITION = "platform == 'flap' AND quoteToken IS NULL AND graduationProgress >= 0.7 AND graduationProgress < 0.95 AND actTotalBnb30s >= 2 AND devSelfBuySupplyPct >= 5";
const EXPECTED_POLICY = { factorCheckArms: 'skip', factorCheckArmActivate: [], actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' };

let passed = 0;
let failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.stack || e.message}`); }
}

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const ce = new ConditionEvaluator();
const T0 = 1790802000000;
const ADDR = '0x' + 'a'.repeat(40);
const mkTick = (o = {}) => Object.assign({
    token_address: ADDR, trade_type: 'buy', trader_address: '0xdev', sender_address: '0xdev',
    price_bnb: 1e-8, price_usd: 6e-6, bnb_amount: 1, token_amount: 1e6,
    block_number: 100, timestamp: T0 + 1000, tx_hash: '0xtx', log_index: 1, platform: 'flap', quote_token: null,
}, o);
const newFA = (platform = 'flap') => new FA({}, { info() {}, warn() {}, error() {} });

// ─────────── A. 注册表 / 版本 / 排位 / 短名 ───────────
console.log('A. 注册表 / 版本 / 排位 / policy / 短名 / 模板');
const ENTRY = R.POINT_TYPES.find((t) => t.id === TYPE_ID);
check('A1 版本 PT324 / FP176 / SPT8；类型数 29；位置 [26]early_sell_absorption_rebound → [27]near_graduation_mm → [28]normal', () => {
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT324');
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
    assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
    assert.strictEqual(R.POINT_TYPES.length, 29);
    const ids = R.POINT_TYPES.map((t) => t.id);
    assert.strictEqual(ids[23], 'high_hold_retail');
    assert.strictEqual(ids[24], 'epr_absorption');
    assert.strictEqual(ids[25], 'early_pullback_hold_refined');
    assert.strictEqual(ids[26], 'early_sell_absorption_rebound');
    assert.strictEqual(ids[27], TYPE_ID);
    assert.strictEqual(ids[28], 'normal');
    assert.strictEqual(ids[ids.length - 1], 'normal');
    assert.strictEqual(ids.indexOf(TYPE_ID), 27);
    assert.strictEqual(new Set(ids).size, ids.length);
});
check('A2 注册表条目：active:false / label / condition 逐字 / policy / 无 premise / 非做市类型', () => {
    assert.ok(ENTRY, '缺 near_graduation_mm 条目');
    assert.strictEqual(ENTRY.active, false);
    assert.strictEqual(ENTRY.label, '内盘后期做市币-临近毕业-做市节奏/庄筹码绑定-散户高热');
    assert.strictEqual(ENTRY.condition, CONDITION);
    assert.deepStrictEqual(ENTRY.policy, EXPECTED_POLICY);
    assert.strictEqual(ENTRY.premise, undefined);
    assert.ok(!('premise' in ENTRY));
    assert.strictEqual(MM.isMarketMakerBuyType(TYPE_ID), false);
    assert.ok(!MM.MARKET_MAKER_BUY_TYPES.includes(TYPE_ID));
});
check('A3 condition 形状：6 纯 AND / 0 OR；引用 5 因子全在 FA 键集；无 age 子句 → preFilter 区间提取 null', () => {
    assert.strictEqual((CONDITION.match(/\bAND\b/g) || []).length, 5, '6 子句 = 5 个 AND');
    assert.ok(!/\bOR\b/.test(CONDITION));
    const keys = [...ConditionEvaluator.collectFactorKeys(CONDITION)].sort();
    assert.deepStrictEqual(keys, ['actTotalBnb30s', 'devSelfBuySupplyPct', 'graduationProgress', 'platform', 'quoteToken']);
    const fa = newFA();
    const faKeys = fa.getFactorKeys();
    for (const k of keys) assert.ok(faKeys.has(k), `FA 键集缺 ${k}`);
    const range = ConditionEvaluator.extractBuyRangeFromCondition(CONDITION);
    assert.strictEqual(range, null, '无 age 子句 → 不改 preFilter 区间并集');
    assert.doesNotThrow(() => R.assertPointTypesValid(faKeys));
});
check('A4 短名表 29 键与注册表对锁（near_graduation_mm=后期做市）；模板 ?v=6.27', () => {
    const js = read('src/web/static/js/experiment_token_returns.js');
    const block = js.slice(js.indexOf('const POINT_TYPE_SHORT = {'), js.indexOf('};', js.indexOf('const POINT_TYPE_SHORT = {')));
    const keys = [...block.matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*):\s*'/gm)].map((m) => m[1]);
    const names = [...block.matchAll(/^\s*[A-Za-z_][A-Za-z0-9_]*:\s*'([^']+)'/gm)].map((m) => m[1]);
    assert.strictEqual(keys.length, 29, `短名表 29 键，实得 ${keys.length}`);
    assert.deepStrictEqual([...keys].sort(), R.POINT_TYPES.map((t) => t.id).sort());
    assert.strictEqual(new Set(names).size, names.length);
    assert.ok(/near_graduation_mm:\s*'后期做市'/.test(block));
    const html = read('src/web/templates/experiment_token_returns.html');
    assert.ok(html.includes('experiment_token_returns.js?v=6.27'));
    assert.ok(!html.includes('experiment_token_returns.js?v=6.26'));
});

// ─────────── B. trigger 真值表与边界 ───────────
console.log('B. trigger 真值表与边界');
const BASE = { platform: 'flap', quoteToken: null, graduationProgress: 0.7, actTotalBnb30s: 2, devSelfBuySupplyPct: 5 };
const evalTrig = (o) => ce.evaluate(ENTRY.condition, { ...BASE, ...o });
check('B1 基帧真；platform 仅 flap（fourmeme/gang/null/missing 假）', () => {
    assert.strictEqual(evalTrig({}), true);
    assert.strictEqual(evalTrig({ platform: 'fourmeme' }), false);
    assert.strictEqual(evalTrig({ platform: 'gang' }), false);
    assert.strictEqual(evalTrig({ platform: null }), false);
    const noPlat = { quoteToken: null, graduationProgress: 0.7, actTotalBnb30s: 2, devSelfBuySupplyPct: 5 };
    assert.strictEqual(ce.evaluate(ENTRY.condition, noPlat), false);
});
check('B2 quoteToken：null 放行 / 非空字符串（quote 盘）拒 / 缺失键≡null（fail-open 披露）', () => {
    assert.strictEqual(evalTrig({ quoteToken: null }), true);
    assert.strictEqual(evalTrig({ quoteToken: '0x55d398326f99059ff775485246999027b3197955' }), false);
    assert.strictEqual(evalTrig({ quoteToken: '0xabc' }), false);
    const noQt = { platform: 'flap', graduationProgress: 0.7, actTotalBnb30s: 2, devSelfBuySupplyPct: 5 };
    assert.strictEqual(ce.evaluate(ENTRY.condition, noQt), true, '缺 quoteToken 键 ≡ null（数据缺列时 fail-open 方向，已披露）');
});
check('B3 边界 graduationProgress：0.7 含 / 0.95 不含 / null 假', () => {
    for (const [v, want] of [[0.6999, false], [0.7, true], [0.8, true], [0.949999, true], [0.95, false], [0.9501, false], [null, false], [NaN, false]]) {
        assert.strictEqual(evalTrig({ graduationProgress: v }), want, `graduationProgress=${v}`);
    }
    const miss = { platform: 'flap', quoteToken: null, actTotalBnb30s: 2, devSelfBuySupplyPct: 5 };
    assert.strictEqual(ce.evaluate(ENTRY.condition, miss), false, '缺 graduationProgress 假');
});
check('B4 边界 actTotalBnb30s >= 2 与 devSelfBuySupplyPct >= 5（含等号 / null 假）', () => {
    for (const [v, want] of [[1.9999, false], [2, true], [2.0001, true], [null, false]]) {
        assert.strictEqual(evalTrig({ actTotalBnb30s: v }), want, `actTotalBnb30s=${v}`);
    }
    for (const [v, want] of [[4.9999, false], [5, true], [5.0001, true], [null, false]]) {
        assert.strictEqual(evalTrig({ devSelfBuySupplyPct: v }), want, `devSelfBuySupplyPct=${v}`);
    }
});

// ─────────── C. FA quoteToken 键 ───────────
console.log('C. FA quoteToken 键 / 写点 / 子集与端到端');
check('C1 getFactorKeys 含 quoteToken（实例探针自动收键）与既有键', () => {
    const keys = newFA().getFactorKeys();
    assert.ok(keys.has('quoteToken'));
    for (const k of ['platform', 'graduationProgress', 'actTotalBnb30s', 'devSelfBuySupplyPct']) assert.ok(keys.has(k));
});
check('C2 quoteToken 真值表：BNB tick.quote_token=null→null；quote 串→小写；缺键→null；write-once 首非空', () => {
    // null → null
    const fa = newFA('flap');
    fa.registerToken(ADDR, { createdAtMs: T0, totalSupply: 1e9, symbol: 'N', platform: 'flap' });
    fa.processTick(mkTick({ quote_token: null }));
    let f = fa.buildFactorMap(ADDR, T0 + 2000);
    assert.ok(Object.prototype.hasOwnProperty.call(f, 'quoteToken'));
    assert.strictEqual(f.quoteToken, null);
    // 首空后到非空 → 捕获并小写
    fa.processTick(mkTick({ quote_token: '0xAbCdEf0000000000000000000000000000000001', log_index: 2, block_number: 101 }));
    f = fa.buildFactorMap(ADDR, T0 + 3000);
    assert.strictEqual(f.quoteToken, '0xabcdef0000000000000000000000000000000001');
    // write-once：之后不同串 / null 不覆盖
    fa.processTick(mkTick({ quote_token: '0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF', log_index: 3, block_number: 102 }));
    fa.processTick(mkTick({ quote_token: null, log_index: 4, block_number: 103 }));
    assert.strictEqual(fa.buildFactorMap(ADDR, T0 + 4000).quoteToken, '0xabcdef0000000000000000000000000000000001');
    // tick 缺 quote_token 键 → null
    const faMiss = newFA('flap');
    faMiss.registerToken(ADDR, { createdAtMs: T0, totalSupply: 1e9, symbol: 'N', platform: 'flap' });
    const tNoKey = mkTick();
    delete tNoKey.quote_token;
    faMiss.processTick(tNoKey);
    assert.strictEqual(faMiss.buildFactorMap(ADDR, T0 + 2000).quoteToken, null);
    // 非 flap（fourmeme）+ quote_token=null → null（platform 门仍排除）
    const faFm = newFA('fourmeme');
    faFm.registerToken(ADDR, { createdAtMs: T0, totalSupply: 1e9, symbol: 'N', platform: 'fourmeme' });
    faFm.processTick(mkTick({ platform: 'fourmeme', quote_token: null }));
    assert.strictEqual(faFm.buildFactorMap(ADDR, T0 + 2000).quoteToken, null);
});
check('C3 子集快速路径 quoteToken/graduationProgress 逐键一致；P42 全触发键集走子集快路径（不再回落完整构建）；cheap 标量预筛含两键', () => {
    const fa = newFA('flap');
    fa.registerToken(ADDR, { createdAtMs: T0, totalSupply: 1e9, symbol: 'N', platform: 'flap' });
    fa.processTick(mkTick({ quote_token: null, bnb_amount: 1 }));
    fa.processTick(mkTick({ quote_token: '0xABC0000000000000000000000000000000000001', log_index: 2, block_number: 101 }));
    const now = T0 + 2000;
    const full = fa.buildFactorMap(ADDR, now);
    // quoteToken 在 _SUBSET_FAST_KEY_LIST：只要求 quoteToken 时走子集快路径，只返回 1 键且同值
    const subQt = fa.buildTriggerFactorMap(ADDR, now, new Set(['quoteToken']));
    assert.strictEqual(Object.keys(subQt).length, 1);
    assert.ok(Object.is(full.quoteToken, subQt.quoteToken));
    // graduationProgress 同：单键子集快路径只返回 1 键且与全量同值
    const subGp = fa.buildTriggerFactorMap(ADDR, now, new Set(['graduationProgress']));
    assert.strictEqual(Object.keys(subGp).length, 1);
    assert.ok(Object.is(full.graduationProgress, subGp.graduationProgress));
    // P42 触发键集：graduationProgress 已补入 _SUBSET_FAST_KEY_LIST → 子集快路径（不回落完整构建），逐键一致且只返回 5 个请求键
    const p41Keys = ConditionEvaluator.collectFactorKeys(CONDITION);
    assert.ok(p41Keys.has('graduationProgress') && p41Keys.has('quoteToken'));
    assert.strictEqual(fa._canUseSubsetFactorMap(p41Keys), true);
    const fast = fa.buildTriggerFactorMap(ADDR, now, p41Keys);
    assert.strictEqual(Object.keys(fast).length, p41Keys.size, 'P42 触发键集应走子集快路径且只返回请求键');
    for (const k of p41Keys) assert.ok(Object.is(full[k], fast[k]), `P42 子集快路径逐键不一致 ${k}: ${full[k]} vs ${fast[k]}`);
    // cheap 标量预筛含 platform/quoteToken/graduationProgress/devSelfBuySupplyPct（actTotalBnb30s 属活动环留子集快路径）
    const cheapSet = new Set(FA.TRIGGER_CHEAP_KEYS);
    assert.ok(cheapSet.has('quoteToken') && cheapSet.has('graduationProgress'));
    assert.strictEqual(cheapSet.has('actTotalBnb30s'), false);
    const cheapP41 = new Set([...p41Keys].filter((k) => cheapSet.has(k)));
    assert.strictEqual(cheapP41.size, 4);
    const cheap = fa.buildTriggerFactorMap(ADDR, now, cheapP41);
    for (const k of cheapP41) assert.ok(Object.is(full[k], cheap[k]), `P42 cheap 逐键不一致 ${k}`);
});
check('C4 端到端：flap BNB 盘 ticks → FA 因子 → 注册表 active:false 落 normal；实验激活 → near_graduation_mm；quote 盘/ fourmeme 不落', () => {
    const mk = (platform, quoteToken) => {
        const fa = newFA(platform);
        fa.registerToken(ADDR, { createdAtMs: T0, totalSupply: 1000, symbol: 'N', platform, createTxHash: '0xcreate' });
        fa.processTick(mkTick({
            platform, quote_token: quoteToken, tx_hash: '0xcreate', bnb_amount: 12, token_amount: 60,
            price_bnb: 1e-8, token_amount: 60, trader_address: '0xdev', sender_address: '0xdev',
        }), { emitFactors: false });
        return fa.buildFactorMap(ADDR, T0 + 2000);
    };
    const fBnb = mk('flap', null);
    assert.strictEqual(fBnb.platform, 'flap');
    assert.strictEqual(fBnb.quoteToken, null);
    assert.ok(fBnb.graduationProgress >= 0.7 && fBnb.graduationProgress < 0.95, `progress=${fBnb.graduationProgress}`);
    assert.ok(fBnb.actTotalBnb30s >= 2 && fBnb.devSelfBuySupplyPct >= 5);
    const activeNear = { [TYPE_ID]: true, normal: true };
    const rDefault = R.classifyPointType(fBnb);
    assert.strictEqual(rDefault.type, 'normal', '注册表 active:false 缺省不分类');
    const rOn = R.classifyPointType(fBnb, activeNear);
    assert.strictEqual(rOn.type, TYPE_ID);
    assert.strictEqual(rOn.version, 'PT324');
    assert.deepStrictEqual(rOn.policy, EXPECTED_POLICY);
    assert.deepStrictEqual(Object.keys(rOn.snapshot).sort(), ['actTotalBnb30s', 'devSelfBuySupplyPct', 'graduationProgress', 'platform', 'quoteToken']);
    assert.strictEqual(rOn.snapshot.quoteToken, null);
    const fQuote = mk('flap', '0xabc0000000000000000000000000000000000001');
    assert.strictEqual(R.classifyPointType(fQuote, activeNear).type, 'normal', 'quote 盘不落 near');
    const fFm = mk('fourmeme', null);
    assert.strictEqual(R.classifyPointType(fFm, activeNear).type, 'normal', 'fourmeme 不落 near');
});

// ─────────── D. 临时 A/B 包 / 卖出侧处置 ───────────
console.log('D. 临时 A/B 包（P42 + 34 排除 + 6 正向恒假）');
// DB 主包 v184 = 代码 PACK_DEFINITION 去掉 T467 未部署 P41（S1 mm_early_organic_absorption）→ 21 买/40 卖
const BASE_V184 = JSON.parse(JSON.stringify(PACK_DEFINITION));
BASE_V184.buyLegs = BASE_V184.buyLegs.filter((l) => l.priority !== 41);
const TEMP_DEF = T.buildTempPackDefinition(BASE_V184);
const BASE_BY_ID = new Map(BASE_V184.sellLegs.map((l) => [l.id, l]));
const TEMP_BY_ID = new Map(TEMP_DEF.sellLegs.map((l) => [l.id, l]));
const P42 = TEMP_DEF.buyLegs[TEMP_DEF.buyLegs.length - 1];
const P31 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 31);
check('D1 主包 v184 不动：DB 基底 21 买 / 40 卖 + canonical sha256 锁（f4c8…）；代码主包 22 买含未部署 P41、无 P42/near', () => {
    assert.strictEqual(T.BASE_PACK_NAME, 'trading-standard-v1');
    assert.strictEqual(T.BASE_VERSION_EXPECTED, 184);
    assert.strictEqual(T.BASE_BUY_LEGS_EXPECTED, 21);
    assert.strictEqual(T.BASE_SELL_LEGS_EXPECTED, 40);
    assert.strictEqual(T.BASE_DEFINITION_SHA256, 'f4c8b86683cb4f2049a62b78b9a108ea2e96f7804015f53f39a06c5ffce6cb43');
    assert.strictEqual(BASE_V184.buyLegs.length, 21);
    assert.strictEqual(BASE_V184.sellLegs.length, 40);
    assert.strictEqual(PACK_DEFINITION.buyLegs.length, 22); // T467 S1 P41 追加在代码，未部署（DB v184 仍 21 买）
    assert.strictEqual(PACK_DEFINITION.sellLegs.length, 40);
    assert.ok(!PACK_DEFINITION.buyLegs.some((l) => l.priority === 42 || l.pointType === TYPE_ID));
    assert.throws(() => T.buildTempPackDefinition(PACK_DEFINITION), /基底形状不是 v184/);
});
check('D2 临时包 22 买 / 40 卖；P42 字段/SG 同 P31/condition 两层同文；无 premise；validatePack 通过', () => {
    assert.strictEqual(TEMP_DEF.buyLegs.length, 22);
    assert.strictEqual(TEMP_DEF.sellLegs.length, 40);
    assert.strictEqual(P42.action, 'buy');
    assert.strictEqual(P42.priority, 42);
    assert.strictEqual(P42.pointType, TYPE_ID);
    assert.strictEqual(P42.condition, ENTRY.condition);
    assert.strictEqual(P42.condition, CONDITION);
    assert.strictEqual(P42.buyPhase, 'first');
    assert.strictEqual(P42.cards, 4);
    assert.strictEqual(P42.maxExecutions, null);
    assert.strictEqual(P42.premise, undefined);
    assert.deepStrictEqual(P42.signalGate, P31.signalGate);
    assert.deepStrictEqual(P42.signalGate, { maxTriggers: 3, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 30 });
    assert.deepStrictEqual(TEMP_DEF.buyLegs.slice(0, 21), BASE_V184.buyLegs, '主包 v184 的 21 买腿原样');
    const v = validatePack(TEMP_DEF);
    assert.strictEqual(v.valid, true, v.errors.join('；'));
    assert.ok(!TEMP_DEF.sellLegs.some((l) => l.id === 'nearGradDeepStop' || /near_graduation_mm/.test(l.id)));
});
check('D3 卖腿处置：顺序/字段不变；34 条追加排除子句（含 stallStop 整体括起）；6 条正向腿原样', () => {
    assert.deepStrictEqual(TEMP_DEF.sellLegs.map((l) => l.id), BASE_V184.sellLegs.map((l) => l.id));
    assert.strictEqual(T.EXCLUDED_34.length, 34);
    assert.strictEqual(T.GENERIC_EXCLUDED_30.length, 30);
    assert.strictEqual(T.WEAK_ZHUANG_EXCLUDED_4.length, 4);
    for (const leg of TEMP_DEF.sellLegs) {
        const old = BASE_BY_ID.get(leg.id);
        const { condition: cNew, ...restNew } = leg;
        const { condition: cOld, ...restOld } = old;
        assert.deepStrictEqual(restNew, restOld, `卖腿除 condition 外字段被改动 ${leg.id}`);
        if (T.EXCLUDED_34.includes(leg.id)) {
            assert.strictEqual(cNew, T.appendExclusion(cOld), `排除子句不符 ${leg.id}`);
            assert.strictEqual(cNew, '(' + cOld + ') AND ' + T.EXCLUSION_CLAUSE);
        } else {
            assert.ok(T.STRUCTURALLY_FALSE_6.includes(leg.id), `未知未处置卖腿 ${leg.id}`);
            assert.strictEqual(cNew, cOld, `正向腿应原样 ${leg.id}`);
        }
    }
    // stallStop 顶层 OR 必须整体括起（否则 OR 优先级会漏掉一侧）
    const stallNew = TEMP_BY_ID.get('stallStop').condition;
    assert.ok(stallNew.startsWith('((') && stallNew.endsWith(')) AND ' + T.EXCLUSION_CLAUSE));
});

// 目标 fixture：每条被排除卖腿在旧条件下可触发（验证排除真的拦下 near_graduation_mm）
const FIXTURES = {
    stallStop: { idleSecSinceLastSubstantialTick: 120, tradesPerSecSinceLaunch: 0, sinceLaunchTrades: 0, tradesNetBuyRatioLongWin: 90, holdersExSybil: 0 },
    profitLockExitMega: { mcapPeakBnb: 40, drawdownFromHighestSinceLastBuy: -20 },
    profitLockExitUltra: { mcapPeakBnb: 27, drawdownFromHighestSinceLastBuy: -25 },
    profitLockExitHigh: { mcapPeakBnb: 15, drawdownFromHighestSinceLastBuy: -30 },
    profitLockExitMid: { mcapPeakBnb: 10, drawdownFromHighestSinceLastBuy: -40 },
    profitLockExitLow: { mcapPeakBnb: 0, drawdownFromHighestSinceLastBuy: -45 },
    downtrendStopAMm: { marketCap: 6, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15, boughtByPointType: 'market_maker_regular_pit', profitPercent: -25 },
    downtrendStopAUltra: { marketCap: 27, fallLegSecAfterEntry: 30, fallLegDepthPctAfterEntry: 30 },
    downtrendStopAHigh: { marketCap: 13.4, fallLegSecAfterEntry: 30, fallLegDepthPctAfterEntry: 20 },
    downtrendStopAMid: { marketCap: 8.1, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15, chg5Pct: 0, actBuyBnb: 0, actSellBnb: 1 },
    downtrendStopALow: { marketCap: 6, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15 },
    downtrendStopAFloor: { marketCap: 5, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15 },
    downtrendStopBMm: { marketCap: 6, fallLegSecAfterEntry: 0, fallLegDepthPctAfterEntry: 25, boughtByPointType: 'market_maker_regular_pit', profitPercent: -25 },
    downtrendStopBUltra: { marketCap: 27, fallLegSecAfterEntry: 30, fallLegDepthPctAfterEntry: 30 },
    downtrendStopBHigh: { marketCap: 13.4, fallLegSecAfterEntry: 30, fallLegDepthPctAfterEntry: 25 },
    downtrendStopBMid: { marketCap: 8.1, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 25, chg5Pct: 0, actBuyBnb: 0, actSellBnb: 1 },
    downtrendStopBLow: { marketCap: 6, fallLegSecAfterEntry: 0, fallLegDepthPctAfterEntry: 25 },
    downtrendStopBFloor: { marketCap: 5, fallLegSecAfterEntry: 0, fallLegDepthPctAfterEntry: 25 },
    hardStopLoss: { profitPercent: -30, boughtByPointType: null },
    graduationTakeProfit1: { graduationProgress: 0.9 },
    spikeUpTrim: { chg5Pct: 30, profitPercent: 20 },
    profitTakeProfit100: { profitPercent: 101, fallLegDepthPct: 5 },
    downtrendStopFMm: { marketCap: 6, fallLegSecAfterEntry: 5, fallLegDepthPctAfterEntry: 15, anchorTickIsBuy: 0, boughtByPointType: 'market_maker_regular_pit', profitPercent: -25 },
    downtrendStopFUltra: { marketCap: 27, fallLegSecAfterEntry: 30, fallLegDepthPctAfterEntry: 30, anchorTickIsBuy: 0 },
    downtrendStopFHigh: { marketCap: 13.4, fallLegSecAfterEntry: 30, fallLegDepthPctAfterEntry: 20, anchorTickIsBuy: 0 },
    downtrendStopFMid: { marketCap: 8.1, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15, anchorTickIsBuy: 0, chg5Pct: 0, actBuyBnb: 0, actSellBnb: 1 },
    downtrendStopFLow: { marketCap: 6, fallLegSecAfterEntry: 5, fallLegDepthPctAfterEntry: 15, anchorTickIsBuy: 0 },
    weakZhuangTime60: { realHoldDuration: 60 },
    weakZhuangTime180: { realHoldDuration: 180 },
    weakZhuangTime300: { realHoldDuration: 300 },
    weakZhuangProfit50: { profitPercent: 50 },
    bundlePumpExit: { entryBundleBuyClusters: 2, entryBundlePairGapSec: 30, anchorTickIsBuy: 0, actTotalBnb15s: 1.8, marketCap: 20 },
    highProfitNoBackingExit: { peakProfitPct: 180, tokenAgeSec: 30, famousLifetimeBuyBnb: 0.4 },
    entrySmallSellBundleExit: { secSinceEntrySmallSellBundle: 30, drawdownFromHighestSinceLastBuy: -20 },
    mmShapeBreak: { boughtByPointType: 'market_maker_rhythm_pit', blockGapLe1Pct64: 60, marketCap: 20, drawdownFromHighestSinceLastBuy: -40, profitPercent: -20 },
    mmBreakdownExit: { boughtByPointType: 'market_maker_rhythm_pit', currentVsLaunchPct: 10, profitPercent: -10, actTotalBnb: 0.1 },
    mmStrongShapeLostExit: { boughtByPointType: 'market_maker_rhythm_pit', mmShapeBrokenStrictSec: 5, profitPercent: 0 },
    mmInnerTradesExit: { boughtByPointType: 'market_maker_rhythm_pit', sinceLaunchTrades: 120 },
    dipBounceExit: { boughtByPointType: 'late_pit_shakeout_reclaim', drawdownFromHighestSinceLastBuy: -10 },
    premiseFailExit: { entryPremiseFailed: 1 },
};
const EXISTING_TYPE_IDS = R.POINT_TYPES.filter((t) => t.id !== TYPE_ID).map((t) => t.id);
assert.strictEqual(EXISTING_TYPE_IDS.length, 28);
let _seed = 20261223;
const rnd = () => { _seed = (_seed * 1103515245 + 12345) % 2147483648; return _seed / 2147483648; };
const NUM_POOL = [null, -100, -50, -30, -25, -20, -10, -5, 0, 0.05, 0.1, 0.5, 1, 5, 6, 8.1, 10, 13.4, 15, 20, 25, 27, 30, 40, 50, 55, 60, 75, 80, 100, 120, 180, 300, 1800, 3600];

check('D4 34 条排除真值表：每条旧条件可触发；对 near_graduation_mm 恒假（旧条件可真的 31 条被拦）；其余分支等价', () => {
    let oldTrueNear = 0;
    let mmOnly = 0;
    for (const id of T.EXCLUDED_34) {
        const old = BASE_BY_ID.get(id).condition;
        const neu = TEMP_BY_ID.get(id).condition;
        const fx = FIXTURES[id];
        assert.ok(fx, `缺 fixture ${id}`);
        // 旧条件在 fixture 上可触发（既有类型/manual 路径）；新条件同值
        const fxOn = { ...fx };
        if (!('boughtByPointType' in fxOn)) fxOn.boughtByPointType = null;
        assert.strictEqual(ce.evaluate(old, fxOn), true, `${id} fixture 未满足旧条件`);
        assert.strictEqual(ce.evaluate(neu, fxOn), true, `${id} 非 near 时新条件不应改变`);
        // near 类型：新条件恒假；记录旧条件可真的条数（3 条 Mm 腿本就要求做市类型）
        const fxNear = { ...fx, boughtByPointType: TYPE_ID };
        assert.strictEqual(ce.evaluate(neu, fxNear), false, `${id} 新条件必须拦 near_graduation_mm`);
        const oldNear = ce.evaluate(old, fxNear);
        if (oldNear) oldTrueNear++; else mmOnly++;
        // 既有 28 类型 + NULL 逐值等价（fixture + 随机帧）
        const allKeys = [...new Set([...ConditionEvaluator.collectFactorKeys(old), ...ConditionEvaluator.collectFactorKeys(neu)])];
        for (const ptype of [null, ...EXISTING_TYPE_IDS]) {
            assert.strictEqual(
                ce.evaluate(old, { ...fx, boughtByPointType: ptype }),
                ce.evaluate(neu, { ...fx, boughtByPointType: ptype }),
                `${id} 既有类型 ${ptype} fixture 等价`);
            for (let j = 0; j < 4; j++) {
                const frame = { boughtByPointType: ptype };
                for (const k of allKeys) {
                    if (k === 'boughtByPointType') continue;
                    frame[k] = NUM_POOL[Math.floor(rnd() * NUM_POOL.length)];
                }
                assert.strictEqual(ce.evaluate(old, frame), ce.evaluate(neu, frame), `${id} 类型 ${ptype} 随机帧等价 ${JSON.stringify(frame)}`);
            }
        }
    }
    assert.strictEqual(oldTrueNear, 31, `旧条件对 near 可真的应为 31 条（3 条 Mm 腿要求做市类型），实得 ${oldTrueNear}`);
    assert.strictEqual(mmOnly, 3);
    assert.strictEqual(oldTrueNear + mmOnly, 34);
});
check('D5 6 条正向 boughtByPointType/前提腿对 near_graduation_mm 恒假（前提腿结构锁：类型无 premise 不 arm）', () => {
    for (const id of T.STRUCTURALLY_FALSE_6) {
        const leg = TEMP_BY_ID.get(id);
        assert.ok(leg);
        if (id === 'premiseFailExit') {
            // 条件本身只认 entryPremiseFailed==1：near 无 premise → 题前不 arm（resolveEnginePremise 无本类型；FA 默认 0）
            assert.strictEqual(ce.evaluate(leg.condition, { boughtByPointType: TYPE_ID, entryPremiseFailed: 0 }), false);
            assert.strictEqual(ce.evaluate(leg.condition, { boughtByPointType: TYPE_ID, entryPremiseFailed: 1 }), true, '条件依赖 premise 机制');
            assert.strictEqual(ENTRY.premise, undefined);
            const activeNear = Object.fromEntries(R.POINT_TYPES.map((t) => [t.id, t.id === TYPE_ID || t.id === 'normal']));
            const res = resolveEnginePremise(R.POINT_TYPES, activeNear, TEMP_DEF.buyLegs);
            assert.ok(!res.byType || !res.byType[TYPE_ID], 'near_graduation_mm 不得进入 premise byType');
            assert.strictEqual(res.enabled, false, '仅激活 near+normal 时 premise 机制不启用');
            const fa = newFA('flap');
            fa.registerToken(ADDR, { createdAtMs: T0, totalSupply: 1000, symbol: 'N', platform: 'flap' });
            fa.processTick(mkTick({ quote_token: null, bnb_amount: 12, token_amount: 60, tx_hash: '0xcreate' }), { emitFactors: false });
            assert.strictEqual(fa.buildFactorMap(ADDR, T0 + 3000).entryPremiseFailed, 0, '未 arm 前提 → entryPremiseFailed=0');
        } else {
            const fx = { ...FIXTURES[id], boughtByPointType: TYPE_ID };
            // 即便其余条件全满足（fixture），near 类型不命中任何正向 boughtByPointType 腿
            assert.strictEqual(ce.evaluate(leg.condition, fx), false, `${id} 对 near 恒假`);
            // 原条件对对应旧类型可触发（防误删/误判）
            const oldFx = { ...FIXTURES[id] };
            assert.strictEqual(ce.evaluate(leg.condition, oldFx), true, `${id} 对原类型应可触发`);
        }
    }
});
check('D6 卖侧签名保持：stall/downtrend/spike/profitLock 识别与弱庄检测腿字段不变；sell-gate-layer 无本类型代码', () => {
    const sigOf = (leg) => SGL.evaluateSellGateArms({}, {}, { conditionText: leg.condition, sellKind: leg.sellKind, passGate: leg.passGate });
    for (const id of T.EXCLUDED_34) {
        const old = BASE_BY_ID.get(id);
        const neu = TEMP_BY_ID.get(id);
        const a = sigOf(old); const b = sigOf(neu);
        for (const k of ['stallLeg', 'downtrendLeg', 'spikeLeg', 'profitLockLeg']) {
            assert.strictEqual(b[k], a[k], `${id} 签名 ${k} 变化`);
        }
    }
    assert.strictEqual(sigOf(TEMP_BY_ID.get('stallStop')).stallLeg, true);
    for (const leg of TEMP_DEF.sellLegs.filter((l) => /^downtrendStop/.test(l.id))) {
        assert.strictEqual(sigOf(leg).downtrendLeg, true, `${leg.id} 应保持 downtrend 签名`);
    }
    for (const id of ['profitLockExitMega', 'profitLockExitUltra', 'profitLockExitHigh', 'profitLockExitMid', 'profitLockExitLow']) {
        const leg = TEMP_BY_ID.get(id);
        assert.strictEqual(sigOf(leg).profitLockLeg, true);
        assert.strictEqual(isProfitLockExitCondition(leg.condition), true);
        assert.ok(leg.condition.includes('mcapPeakBnb') && leg.condition.includes('drawdownFromHighestSinceLastBuy'));
    }
    assert.strictEqual(sigOf(TEMP_BY_ID.get('spikeUpTrim')).spikeLeg, true);
    for (const id of T.WEAK_ZHUANG_EXCLUDED_4) {
        const leg = TEMP_BY_ID.get(id);
        assert.strictEqual(leg.sellKind, 'detection');
        assert.strictEqual(leg.passGate, 'weak_zhuang');
    }
    assert.ok(!read('src/trading-engine/core/sell-gate-layer.js').includes(TYPE_ID), 'sell-gate-layer.js 不应含 near_graduation_mm 代码');
});

// ─────────── E. 三通道 quote_token 透传源码锁 ───────────
console.log('E. 三通道 quote_token 透传 / CaseCollectionService 复制');
check('E1 BacktestEngine：TICK_SELECT_COLUMNS 含 quote_token；tick 组装透传；window/source/case_ticks 同列同组装', () => {
    const src = read('src/trading-engine/implementations/BacktestEngine.js');
    assert.ok(/TICK_SELECT_COLUMNS = '[^']*quote_token/.test(src));
    assert.ok(/quote_token:\s*row\.quote_token\s*\|\|\s*null/.test(src));
    assert.ok(/from\(this\._caseCollectionId \? 'case_ticks' : 'wss_price_ticks'\)/.test(src));
    // 拉取侧统一走 TICK_SELECT_COLUMNS（countFetch 与 keyset 两处，含 window/source 的 wss_price_ticks 与 case_ticks）
    const selCount = (src.match(/\.select\(TICK_SELECT_COLUMNS/g) || []).length;
    assert.ok(selCount >= 2, `TICK_SELECT_COLUMNS 采用点应 ≥2，实得 ${selCount}`);
    assert.ok(/async _loadRawTickRows\(/.test(src) && /this\._fetchPlatformTicksRows\(/.test(src));
    assert.ok(/this\._loadRawTickRows\(supabase, addresses\)/.test(src), '_loadWssTicks 走统一 raw 装载（window/source 同路径）');
});
check('E2 CaseCollectionService：wss_price_ticks select 含 quote_token 且 case_ticks upsert 复制 quote_token', () => {
    const src = read('src/web/services/CaseCollectionService.js');
    assert.ok(/\.select\('id, token_address,[^']*quote_token[^']*'\)/.test(src));
    assert.ok(/quote_token:\s*r\.quote_token,/.test(src));
});

console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
if (failed > 0) process.exit(1);
