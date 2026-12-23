#!/usr/bin/env node
'use strict';
// 2026-12-23 实验 Case（live 监督 QCAT 0x766329c8…7777）立门·显式激活臂 mm_early_first_block_supply_high
// （FP176 / PT323）：
//   判据 = FA 既有键 firstBlockBuySupplyPct >= 14.5（首个成交块内全部买入 token 量 ÷ 总供应量 ×100
//   >=14.5% = 首块筹码集中/狙击、早买动能承接派发 → 拒）；零新 FA 键；
//   null/缺键/NaN/字符串/±Infinity fail-open；仅 mm_early_organic_momentum policy 末位激活（11→12 臂）。
//   不改 P24 触发腿 / 共享 MM_ORGANIC_MOMENTUM_BASE_CONDITION / HMCT / 其余 26 类型 / 主包。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FA = require('../src/services/FourMemeFactorAggregator.js');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const R = require('../src/market-analysis/point-type-router.js');

process.exitCode = 1;
let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; console.log('  ✓', name); }
    catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const ARM = 'mm_early_first_block_supply_high';
const KEY = 'firstBlockBuySupplyPct';
const ROOT = path.join(__dirname, '..');
const T0 = 1700000000000;
const noopLogger = { info() {}, warn() {}, error() {}, debug() {} };
const W = (n) => '0x' + String(n).padStart(40, '0');
let SEQ = 0;
function tick(addr, { type = 'buy', blk = 100, li = 1, ts = T0 + 1000, bnb = 0.1, tok = 100, price = 1e-8, w = W(1) } = {}) {
    return {
        token_address: addr, trade_type: type, trader_address: w, sender_address: w,
        price_bnb: price, price_usd: price * 500, bnb_amount: bnb, token_amount: tok,
        block_number: blk, log_index: li, timestamp: ts, tx_hash: `0x${blk}_${li}_${SEQ++}`,
        platform: 'fourmeme', price_outlier: false,
    };
}
function freshFA(addr) {
    const fa = new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, noopLogger);
    fa.registerToken(addr, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T', platform: 'fourmeme', launchPriceBnb: 1e-8 });
    return fa;
}
function cleanSnapshot() {
    return { ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} };
}
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const arm = FP.armMmEarlyFirstBlockSupplyHigh;

console.log('A. 臂纯函数 / 真 FA 口径');
check('A1 真值表：恰线 14.5 命中；14.4999 不命中；案源 14.5394 命中；null/缺键/NaN/字符串/±Infinity fail-open', () => {
    const r = arm({ [KEY]: 14.5 });
    assert.deepStrictEqual([r.hit, r.firstBlockBuySupplyPct], [true, 14.5]);
    assert.strictEqual(arm({ [KEY]: 14.4999 }).hit, false, '线下一档不命中');
    assert.strictEqual(arm({ [KEY]: 14.5394 }).hit, true, '案源 QCAT fire 帧 14.5394 命中');
    assert.strictEqual(arm({ [KEY]: 20 }).hit, true);
    assert.strictEqual(arm({ [KEY]: 0 }).hit, false, '0 有证据零值放行');
    for (const bad of [null, undefined, NaN, '14.5394', Infinity, -Infinity, true, {}, []]) {
        const b = arm({ [KEY]: bad });
        assert.strictEqual(b.hit, false, `bad=${String(bad)}`);
        assert.strictEqual(b.firstBlockBuySupplyPct, null);
    }
    for (const tf of [null, undefined, {}]) {
        const b = arm(tf);
        assert.strictEqual(b.hit, false);
        assert.strictEqual(b.firstBlockBuySupplyPct, null);
    }
});
check('A2 真 FA 端到端：首块买 145e6 / 1e9 = 14.5 → 命中；首块买 141.8e6 = 14.18 → 不命中；后续块不稀释', () => {
    const a = '0xa001000000000000000000000000000000007777';
    const fa = freshFA(a);
    // 首块 100：买 145e6（14.5% 总供应），后块 101/102 买小额 → 占比不稀释
    fa.processTick(tick(a, { blk: 100, li: 1, ts: T0 + 100, bnb: 1.5, tok: 145e6, w: W(1) }), { emitFactors: false });
    fa.processTick(tick(a, { blk: 101, li: 1, ts: T0 + 200, bnb: 0.1, tok: 10e6, w: W(2) }), { emitFactors: false });
    fa.processTick(tick(a, { blk: 102, li: 1, ts: T0 + 300, bnb: 0.1, tok: 10e6, w: W(3) }), { emitFactors: false });
    const f = fa.buildFactorMap(a, T0 + 400);
    assert.ok(Math.abs(f[KEY] - 14.5) < 1e-6, 'firstBlockBuySupplyPct=' + f[KEY]);
    assert.strictEqual(arm(f).hit, true);

    const b = '0xa001000000000000000000000000000000008888';
    const fb = freshFA(b);
    fb.processTick(tick(b, { blk: 100, li: 1, ts: T0 + 100, bnb: 1.4, tok: 141.8e6, w: W(1) }), { emitFactors: false });
    const f2 = fb.buildFactorMap(b, T0 + 200);
    assert.ok(Math.abs(f2[KEY] - 14.18) < 1e-6, 'firstBlockBuySupplyPct=' + f2[KEY]);
    assert.strictEqual(arm(f2).hit, false);
});
check('A3 探针含既有键 firstBlockBuySupplyPct（零新增 FA 键）', () => {
    const fa = new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, noopLogger);
    assert.ok(fa.getFactorKeys().has(KEY));
});

console.log('B. 版本/注册/激活面（A/B 处理臂=organic 末位）');
check('B1 版本 FP176 / PT323；常量 14.5；闸码末位、显式激活集末位、类别=participation；门码 108 / 显式 106', () => {
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT323');
    assert.strictEqual(FP.MM_EARLY_FIRST_BLOCK_SUPPLY_HIGH_MIN_PCT, 14.5);
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 108);
    assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 106);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-1)[0], ARM);
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-1)[0], ARM);
    assert.strictEqual(FP.factorGateCategory(ARM), 'participation');
    assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
    assert.ok(!FP.CONFIRM_GATE_SKIP_ARM_CODES.has(ARM), '不加入确认帧跳过集');
});
check('B2 激活面：仅 mm_early_organic_momentum 激活（policy 12 条、末位）；regular 28 / early 34 / HMCT 14 不含本臂', () => {
    const on = R.POINT_TYPES.filter((x) => ((x.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((x) => x.id);
    assert.deepStrictEqual(on, ['mm_early_organic_momentum']);
    const organic = R.POINT_TYPES.find((x) => x.id === 'mm_early_organic_momentum').policy;
    assert.strictEqual(organic.factorCheckArmActivate.length, 12);
    assert.strictEqual(organic.factorCheckArmActivate[11], ARM);
    assert.strictEqual(R.POINT_TYPES.find((x) => x.id === 'market_maker_regular_pit').policy.factorCheckArmActivate.length, 28);
    assert.strictEqual(R.POINT_TYPES.find((x) => x.id === 'mm_early_confirm').policy.factorCheckArmActivate.length, 34);
    assert.strictEqual(R.POINT_TYPES.find((x) => x.id === 'high_momentum_cool_turnover').policy.factorCheckArmActivate.length, 14);
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: organic.factorCheckArmActivate, trendFactors: { [KEY]: 14.5394 } });
    assert.deepStrictEqual([r.pass, r.reason], [false, ARM]);
    assert.deepStrictEqual(triple(r), [true, true, true]);
});
check('B3 显式激活/单独拆除：armAllow=[本臂] 命中拒；14.4999 / 缺键 / null fail-open；未激活只展示不拦', () => {
    const hit = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [KEY]: 14.5394 } });
    assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
    assert.deepStrictEqual(triple(hit), [true, true, true]);
    assert.ok(hit.rawHits.includes(ARM));
    for (const tf of [{ [KEY]: 14.4999 }, { [KEY]: null }, {}]) {
        const ok = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: tf });
        assert.deepStrictEqual([ok.pass, ok.reason], [true, null], JSON.stringify(tf));
        assert.deepStrictEqual(triple(ok), [false, true, false], JSON.stringify(tf));
    }
    const off = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [], trendFactors: { [KEY]: 14.5394 } });
    assert.deepStrictEqual([off.pass, off.reason], [true, null]);
    assert.deepStrictEqual(triple(off), [true, false, false]);
});
check('B4 触发腿/共享 base/HMCT/其它 26 类型逐键不变：P24 与 HMCT 条件仍含 firstBlockBuySupplyPct < 25；其余类型 policy 不含本臂', () => {
    const base = R.MM_ORGANIC_MOMENTUM_BASE_CONDITION;
    assert.ok(base.includes('firstBlockBuySupplyPct < 25'), '共享 base 上界未动');
    const organic = R.POINT_TYPES.find((x) => x.id === 'mm_early_organic_momentum');
    const hmct = R.POINT_TYPES.find((x) => x.id === 'high_momentum_cool_turnover');
    assert.strictEqual(organic.condition, R.MM_EARLY_ORGANIC_MOMENTUM_CONDITION);
    assert.strictEqual(hmct.condition, R.HIGH_MOMENTUM_COOL_TURNOVER_CONDITION);
    assert.ok(organic.condition.includes(base) && hmct.condition.includes(base));
    assert.strictEqual(organic.condition.split('firstBlockBuySupplyPct').length - 1, 1, '触发腿只出现一次上界子句');
    for (const t of R.POINT_TYPES) {
        if (t.id === 'mm_early_organic_momentum') continue;
        assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(ARM), t.id + ' 不含本臂');
        assert.ok(!String(t.condition || '').includes('firstBlockBuySupplyPct >= 14.5'), t.id + ' 触发腿零改动');
    }
});

console.log('C. 门行 / 镜像 / 源码接线 / 案源帧');
check('C1 门行=本臂（末位）：label / value / line / category；缺键显示 —', () => {
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [KEY]: 14.5394 } });
    const ids = r.gates.map((g) => g.id);
    assert.strictEqual(ids.indexOf(ARM), 4, '门行紧随 mm_early_fall_leg_stale（显式激活臂前缀段末位）');
    assert.strictEqual(ids[ids.indexOf(ARM) - 1], 'mm_early_fall_leg_stale');
    assert.strictEqual(ids.length, 108);
    const g = row(r);
    assert.strictEqual(g.label, '参与结构·早买首块买入占总供应过高');
    assert.strictEqual(g.category, 'participation');
    assert.strictEqual(g.value, 14.5394);
    assert.ok(g.line.includes('firstBlockBuySupplyPct >= 14.5'), g.line);
    assert.ok(g.line.includes('fail-open') && g.line.includes('factorCheckArmActivate') && g.line.includes('mm_early_organic_momentum'), g.line);
    const miss = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: {} });
    assert.strictEqual(row(miss).value, null);
    assert.strictEqual(row(miss).hit, false);
});
check('C2 信号页类别镜像 + 模板 ?v=525 + 源码接线锁 + 门行类别两层同文', () => {
    const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
    assert.ok(new RegExp(`${ARM}:\\s*'participation'`).test(js), '信号页镜像');
    const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
    assert.ok(html.includes('experiment_signals.js?v=525'), '模板版本 525');
    const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
    assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP176';"));
    assert.ok(fp.includes('function armMmEarlyFirstBlockSupplyHigh(tf)'));
    assert.ok(fp.includes('const MM_EARLY_FIRST_BLOCK_SUPPLY_HIGH_MIN_PCT = 14.5;'));
    assert.ok(fp.includes("const mmEarlyFirstBlockSupplyHigh = evalArm('mm_early_first_block_supply_high', () => armMmEarlyFirstBlockSupplyHigh(opts.trendFactors || null));"));
    assert.ok(fp.includes("if (mmEarlyFirstBlockSupplyHighCode.length) onlyHits.push(...mmEarlyFirstBlockSupplyHighCode);"));
    assert.ok(fp.includes('hmctSybilClusterThin, hmctChg30Overextended, mmEarlyFirstBlockSupplyHigh, holderTrendLoss,'));
    assert.ok(fp.includes('MM_EARLY_FIRST_BLOCK_SUPPLY_HIGH_MIN_PCT, armMmEarlyFirstBlockSupplyHigh,'));
    assert.ok(fp.includes("mm_early_first_block_supply_high: 'participation',"));
    assert.ok(fp.includes("mm_early_first_block_supply_high: ['mm_early_first_block_supply_high'],"));
    assert.ok(fp.includes("id: 'mm_early_first_block_supply_high', label: '参与结构·早买首块买入占总供应过高',"));
    assert.ok(fp.includes("'hmct_sybil_cluster_thin', 'hmct_chg30_overextended', 'mm_early_first_block_supply_high']);"));
    const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
    assert.ok(/const POINT_TYPE_VERSION = 'PT323';/.test(rsrc));
    assert.ok(rsrc.includes("'mm_holder_stall', 'mm_holder_recent4_no_growth', 'mm_early_huge_block_buy', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_early_first_block_supply_high'],"));
    // 两层同文：FP 类别表 = JS 镜像类别表（本臂键）
    assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
});
check('C3 案源帧（live QCAT 14.5394）：organic 真 policy 命中拒；14.4999 放行', () => {
    const organic = R.POINT_TYPES.find((x) => x.id === 'mm_early_organic_momentum').policy;
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: organic.factorCheckArmActivate, trendFactors: { [KEY]: 14.5394 } });
    assert.strictEqual(r.pass, false);
    assert.strictEqual(r.reason, ARM);
    assert.deepStrictEqual(triple(r), [true, true, true]);
    const ok = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: organic.factorCheckArmActivate, trendFactors: { [KEY]: 14.4999 } });
    assert.deepStrictEqual([ok.pass, ok.reason], [true, null]);
    assert.deepStrictEqual(triple(ok), [false, true, false]);
});

console.log(`\n_test_qcat_first_block_supply_high: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
