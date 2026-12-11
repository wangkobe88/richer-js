#!/usr/bin/env node
/**
 * T313 续二十一 续「持续上涨家族·大单买入」单测（FP78 steady_big_order 显式激活臂 + PT148 三个家族类型的激活清单；2026-12-11 用户
 * 「每一个策略，我认为不仅仅需要看数据，还是要想清楚背后的逻辑，因为数据量不大，怕出现过拟合数据的情况。这一批大单的票我看了，
 * 感觉门可以落，背后的原因是，买入额度比较大但是整体活跃度又不好，那就意味着参与者往往是“弱庄”。落这一个门吧」）——零 DB 零网络。
 *
 * 臂 = FA 键 bundledAvgTradeBnb300 >= 0.168（T236 缓慢发育点位的捆绑口径平均交易额：买点前 300 秒内 Σ买入 ÷ 捆绑有效实体数——
 * 同块等额簇并成一个实体；空窗=0 有证据零值）。零新增 FA 键、零新增取数（fire 因子表透传）。激活方=持续上涨 / 聪明钱持续上涨 /
 * 疑似弱庄三个类型（三份清单逐字相同）。全档=交易台账 T313 续二十 / 续二十一 / 续二十一 续。
 *
 * 覆盖：
 *   A. 纯函数真值表（恰线 / 零值 / 缺证据 fail-open）+ 版本
 *   B. FA 键口径锁（真实聚合器逐 tick 喂）：独立钱包 / 同块等额簇并实体 / 300 秒窗 / 卖出不进分子 / 尘买 / 空窗零值 /
 *      ★两阶段喂食恰计一次且 ≡ 直推 / ★钱包段乱序回推读数不变
 *   C. 显式激活约束（注册表）：激活面恰三个家族类型、三份清单逐字相同、末位；做市清单不变；门层激活解析
 *   D. 门层分派：未激活只展示 / 激活拦 / cheatOnly 不拦 / ★门行末位与链序 / 门行文案 / 突变撤激活 / 差集可撤 /
 *      其余类型逐个放行 / ★案源帧回归（贴线上下）
 *   E. 引擎级端到端（真 FA → fire 因子表 → 三个家族类型的真 policy → 决策核）+ FactorBuilder 快照透传
 *   F. 接线源码锁（因子门 / 注册表 / FA 环写点 / 信号页镜像与模板版本 / 主包不变）
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const PTR = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const { buildFactorValuesForTimeSeries } = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'FactorBuilder.js'));
const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));

process.exitCode = 1; // 待定 promise 不保活 → 事件循环排空以 0 假成功（T314 教训）：跑完才置 0
let passed = 0, failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}
const near = (a, b, eps = 5e-5) => Math.abs(a - b) < eps; // 键按 4 位小数发射（0.4/11 → 0.0364），容差取半个末位

// ─────────── FA 夹具 ───────────
const TOK = '0xtokenbigorder';
const T0 = 1790802000000;
const DEV = '0xdev0000000000000000000000000000000000001';
const W = (i) => `0xw${String(i).padStart(4, '0')}00000000000000000000000000000000000aa`;
let _li = 0;
const mk = (o) => Object.assign({
    token_address: TOK, trade_type: 'buy', trader_address: W(99), sender_address: W(99),
    price_bnb: 1e-6, price_usd: 6e-4, bnb_amount: 0.1, token_amount: 1e6,
    block_number: 100, timestamp: T0 + 1000, tx_hash: '0xtx', log_index: _li++,
}, o);
const newFA = () => {
    const fa = new FA({}, { info() {}, warn() {}, error() {} });
    fa.registerToken(TOK, { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: DEV });
    return fa;
};
const buy = (w, bnb, o) => mk(Object.assign({ sender_address: w, trade_type: 'buy', bnb_amount: bnb, token_amount: Math.round(bnb * 1e9) }, o || {}));
const sell = (w, bnb, o) => mk(Object.assign({ sender_address: w, trade_type: 'sell', bnb_amount: bnb, token_amount: Math.round(bnb * 1e9) }, o || {}));
const key = (fa, at) => fa.buildFactorMap(TOK, at || T0 + 10000).bundledAvgTradeBnb300;
const KEY = 'bundledAvgTradeBnb300';

console.log('A. 纯函数真值表 + 版本');
{
    const arm = FP.armSteadyBigOrder;
    check('A1 常量 0.168（B / 实体）；因子门版本 FP78；注册表版本 PT148', () => {
        assert.strictEqual(FP.STEADY_BIG_ORDER_MIN_AVG_BNB, 0.168);
        assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP80'); assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT151');
    });
    check('A2 真值表：恰线 0.168 命中 / 0.1679 不命中 / 0.1689 命中 / 空窗零值 0 不命中（有证据零值）', () => {
        assert.deepStrictEqual(arm({ [KEY]: 0.168 }), { hit: true, avgBnb: 0.168 });
        assert.deepStrictEqual(arm({ [KEY]: 0.1679 }), { hit: false, avgBnb: 0.1679 });
        assert.deepStrictEqual(arm({ [KEY]: 0.1689 }), { hit: true, avgBnb: 0.1689 });
        assert.deepStrictEqual(arm({ [KEY]: 0 }), { hit: false, avgBnb: 0 });
    });
    check('A3 缺证据 fail-open：null / undefined / NaN / 字符串 / ±Infinity → 不命中且值如实 null；入参 null / undefined / 空对象同', () => {
        for (const v of [null, undefined, NaN, '0.2', Infinity, -Infinity]) assert.deepStrictEqual(arm({ [KEY]: v }), { hit: false, avgBnb: null }, `值 ${String(v)}`);
        assert.deepStrictEqual(arm(null), { hit: false, avgBnb: null });
        assert.deepStrictEqual(arm(undefined), { hit: false, avgBnb: null });
        assert.deepStrictEqual(arm({}), { hit: false, avgBnb: null });
    });
    check('A4 负数（不可能出现的读数）→ 不命中', () => assert.strictEqual(arm({ [KEY]: -1 }).hit, false));
}

console.log('B. FA 键 bundledAvgTradeBnb300（真实聚合器逐 tick 喂；T236 口径锁）');
{
    check('B1 三个独立钱包各买 0.2 B（不同块）→ Σ0.6 ÷ 3 实体 = 0.2（命中）', () => {
        const fa = newFA();
        fa.processTick(buy(W(1), 0.2, { block_number: 1, timestamp: T0 + 1000, log_index: 1 }));
        fa.processTick(buy(W(2), 0.2, { block_number: 2, timestamp: T0 + 2000, log_index: 2 }));
        fa.processTick(buy(W(3), 0.2, { block_number: 3, timestamp: T0 + 3000, log_index: 3 }));
        assert.ok(near(key(fa), 0.2), `${key(fa)}`);
        assert.strictEqual(fa.buildFactorMap(TOK, T0 + 10000).bundledEffBuyers300, 3);
    });
    check('B2 ★同块等额簇并成一个实体：5 个钱包同块各买 0.1 + 1 个独立钱包买 0.1 → Σ0.6 ÷ (6−5+1)=2 实体 = 0.3（命中：买盘由少数「实体」构成）', () => {
        const fa = newFA();
        for (let i = 1; i <= 5; i++) fa.processTick(buy(W(i), 0.1, { block_number: 1, timestamp: T0 + 1000, log_index: i }));
        fa.processTick(buy(W(6), 0.1, { block_number: 2, timestamp: T0 + 2000, log_index: 6 }));
        assert.ok(near(key(fa), 0.3), `${key(fa)}`);
        assert.strictEqual(fa.buildFactorMap(TOK, T0 + 10000).bundledEffBuyers300, 2);
    });
    check('B3 十个独立钱包各买 0.1（不同块）→ 0.1（不命中：散户密集）', () => {
        const fa = newFA();
        for (let i = 1; i <= 10; i++) fa.processTick(buy(W(i), 0.1, { block_number: i, timestamp: T0 + i * 1000, log_index: i }));
        assert.ok(near(key(fa), 0.1), `${key(fa)}`);
    });
    check('B4 窗 300 秒：cutoff（now − 300000ms）之前的买入不计、恰在 cutoff 上计', () => {
        const fa = newFA();
        fa.processTick(buy(W(1), 0.2, { block_number: 1, timestamp: T0 + 1000, log_index: 1 }));   // 两个大单买家
        fa.processTick(buy(W(2), 0.2, { block_number: 2, timestamp: T0 + 2000, log_index: 2 }));
        for (let i = 3; i <= 12; i++) fa.processTick(buy(W(i), 0.02, { block_number: i, timestamp: T0 + 290000, log_index: i })); // 窗尾 10 个小买单
        // now=T0+300000：cutoff=T0 → 早期两笔仍在窗内 → Σ0.6 ÷ 12 = 0.05
        assert.ok(near(key(fa, T0 + 300000), 0.05), `${key(fa, T0 + 300000)}`);
        // now=T0+302000：cutoff=T0+2000 → T0+1000 那笔出窗；T0+2000 那笔恰在 cutoff 上仍计 → Σ0.4 ÷ 11
        assert.ok(near(key(fa, T0 + 302000), 0.4 / 11), `${key(fa, T0 + 302000)}`);
        // now=T0+303000：两笔大单都出窗 → 只剩 10 个小买单 0.2 ÷ 10 = 0.02
        assert.ok(near(key(fa, T0 + 303000), 0.02), `${key(fa, T0 + 303000)}`);
    });
    check('B5 卖出不进分子；同一钱包重复买入计分子、不增实体', () => {
        const fa = newFA();
        fa.processTick(buy(W(1), 0.2, { block_number: 1, timestamp: T0 + 1000, log_index: 1 }));
        fa.processTick(buy(W(1), 0.2, { block_number: 2, timestamp: T0 + 2000, log_index: 2 })); // 复购
        fa.processTick(buy(W(2), 0.2, { block_number: 3, timestamp: T0 + 3000, log_index: 3 }));
        fa.processTick(sell(W(3), 5, { block_number: 4, timestamp: T0 + 4000, log_index: 4 }));
        assert.ok(near(key(fa), 0.6 / 2), `${key(fa)}`); // Σ0.6 ÷ 2 钱包
    });
    check('B6 尘买（<0.001 B）不进簇检测、但算独立实体：5 个钱包各买 0.0005 + 1 个钱包买 0.5 → 0.5025 ÷ 6（不命中）', () => {
        const fa = newFA();
        for (let i = 1; i <= 5; i++) fa.processTick(buy(W(i), 0.0005, { block_number: 1, timestamp: T0 + 1000, log_index: i }));
        fa.processTick(buy(W(6), 0.5, { block_number: 2, timestamp: T0 + 2000, log_index: 6 }));
        assert.ok(near(key(fa), 0.5025 / 6), `${key(fa)}`);
    });
    check('B7 空窗 → 0（有证据零值，不是 null）；无任何买入 → 0', () => {
        const fa = newFA();
        assert.strictEqual(key(fa), 0);
        fa.processTick(buy(W(1), 0.2, { block_number: 1, timestamp: T0 + 1000, log_index: 1 }));
        assert.strictEqual(key(fa, T0 + 1000 + 300001), 0);
        assert.strictEqual(FP.armSteadyBigOrder(fa.buildFactorMap(TOK, T0 + 1000 + 300001)).hit, false);
    });
    const seq = () => [
        buy(W(1), 0.1, { block_number: 1, timestamp: T0 + 1000, log_index: 1 }),
        buy(W(2), 0.1, { block_number: 1, timestamp: T0 + 1000, log_index: 2 }),   // 同块等额簇
        buy(W(3), 0.1, { block_number: 1, timestamp: T0 + 1000, log_index: 3 }),
        buy(W(4), 0.1, { block_number: 2, timestamp: T0 + 2000, log_index: 4 }),
        buy(W(5), 0.3, { block_number: 3, timestamp: T0 + 3000, log_index: 5 }),
        sell(W(6), 2, { block_number: 4, timestamp: T0 + 4000, log_index: 6 }),
        buy(W(7), 0.0004, { block_number: 5, timestamp: T0 + 5000, log_index: 7 }), // 尘买
    ];
    // 期望：分子 0.1×4 + 0.3 + 0.0004 = 0.7004；实体 = 6 买家 − 3 簇成员 + 1 簇 = 4（W1/2/3 同块等额并成一个实体；W4、W5、W7 各自独立）
    _li = 100;
    const direct = newFA();
    for (const t of seq()) direct.processTick({ ...t });
    const fd = key(direct, T0 + 9000);
    check('B8 ★两阶段喂食（价格段 sender 未定值 → 钱包段回推）：键 ≡ 直推 0.7004 ÷ 4 = 0.1751（钱包段恰计一次；两段都计会翻倍）', () => {
        _li = 100;
        const two = newFA();
        for (const t of seq()) {
            const base = { ...t };
            two.processTick({ ...base, sender_address: null }, { deferWallet: true });
            two.applyWalletTick(base);
        }
        assert.ok(near(fd, 0.7004 / 4), `直推 ${fd}`);
        assert.ok(Object.is(key(two, T0 + 9000), fd), `两阶段 ${key(two, T0 + 9000)} ≠ 直推 ${fd}`);
        assert.strictEqual(two._states.get(TOK)._slowDevBuyRing.length, 6, '环内只有 6 行买行（卖出 1 行不进环）');
    });
    check('B9 ★钱包段乱序回推（实时两阶段喂食的常态）：倒序 / 随机序到达，读数与直推逐位相同', () => {
        let bad = null;
        for (let trial = 0; trial < 60 && !bad; trial++) {
            _li = 100;
            const two = newFA();
            const rows = seq();
            for (const t of rows) two.processTick({ ...t, sender_address: null }, { deferWallet: true });
            const order = rows.map((_, i) => i);
            if (trial === 0) order.reverse(); else for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(((trial * 131 + i * 17) % (i + 1))); [order[i], order[j]] = [order[j], order[i]]; }
            for (const i of order) two.applyWalletTick(rows[i]);
            const v = key(two, T0 + 9000);
            if (!Object.is(v, fd)) bad = { trial, v, fd };
        }
        assert.strictEqual(bad, null, JSON.stringify(bad));
    });
}

console.log('C. 显式激活约束（注册表）');
{
    const FAM = ['smart_money_trend_climb', 'steady_trend_climb', 'suspected_weak_zhuang'];
    const pol = (id) => PTR.POINT_TYPES.find((t) => t.id === id).policy;
    check('C1 ★激活面恰=持续上涨 / 聪明钱持续上涨 / 疑似弱庄 三类型；聪明钱 ≡ 弱庄 = 家族公共 16 条（末位 steady_big_order），持续上涨 = 家族公共 16 + 仅持续上涨 1（PT149 起末位 steady_low_density，见 _test_steady_low_density_arm）', () => {
        const who = PTR.POINT_TYPES.filter((t) => t && t.policy && (t.policy.factorCheckArmActivate || []).includes('steady_big_order')).map((t) => t.id).sort();
        assert.deepStrictEqual(who, [...FAM].sort());
        const fam = ['smart_money_trend_climb', 'suspected_weak_zhuang'].map((id) => JSON.stringify(pol(id).factorCheckArmActivate));
        assert.strictEqual(new Set(fam).size, 1, '聪明钱 / 弱庄 两份清单逐字相同（家族公共清单）');
        const a = pol('steady_trend_climb').factorCheckArmActivate;
        assert.strictEqual(a.length, 17); assert.strictEqual(a[15], 'steady_big_order'); assert.strictEqual(a[14], 'dev_unwound'); assert.strictEqual(a[16], 'steady_low_density');
        assert.deepStrictEqual(pol('smart_money_trend_climb').factorCheckArmActivate, a.slice(0, 16), '家族公共清单 = 持续上涨清单前 16 条');
        assert.deepStrictEqual(pol('suspected_weak_zhuang'), { ...pol('steady_trend_climb'), factorCheckArmActivate: a.slice(0, 16) }, '弱庄 policy = 持续上涨 policy 去掉仅持续上涨激活的臂');
        assert.strictEqual(new Set(a).size, 17, '清单无重复');
    });
    check('C2 门层激活解析：三个类型 fp=skip；聪明钱 / 弱庄 16 条、末位=本臂，持续上涨 17 条、本臂倒数第二（PT149 起末位 steady_low_density）；显式激活臂集含本臂且倒数第三（FP80 起末位 mm_burst_then_dry、倒数第二 steady_low_density）', () => {
        for (const id of FAM) {
            const a = GL.resolveGateActivation(pol(id));
            assert.strictEqual(a.fp, 'skip'); assert.strictEqual(a.fpActiveArms[a.fpActiveArms.length - (id === 'steady_trend_climb' ? 2 : 1)], 'steady_big_order', id); assert.strictEqual(a.fpActiveArms.length, id === 'steady_trend_climb' ? 17 : 16);
        }
        assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has('steady_big_order'));
        assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][FP.ACTIVATION_ONLY_ARM_CODES.size - 3], 'steady_big_order');
    });
    check('C3 普通做市币清单（八条——PT151 起末位 mm_burst_then_dry、不含本臂）；其余类型逐个不含', () => {
        const mm = pol('market_maker_regular_pit').factorCheckArmActivate;
        assert.deepStrictEqual(mm, ['mm_heavy_sell_pressure', 'mm_notorious_holder', 'mm_giant_buy_block', 'mm_big_buyer_dumping', 'mm_pure_pair_share', 'mm_fast_block_pull', 'mm_pulse_leg', 'mm_burst_then_dry']);
        for (const t of PTR.POINT_TYPES) {
            if (!t || !t.policy || FAM.includes(t.id)) continue;
            assert.ok(!(t.policy.factorCheckArmActivate || []).includes('steady_big_order'), t.id);
        }
    });
}

console.log('D. 门层分派');
{
    const ARM = 'steady_big_order';
    const clean = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} });
    const HIT = { [KEY]: 0.198 };
    const row = (r, id) => r.gates.find((g) => g.id === id);
    const triple = (r, id) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
    check('D1 注册：门码 / 类别=参与结构', () => {
        assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
        assert.strictEqual(FP.factorGateCategory(ARM), 'participation'); assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
    });
    const r0 = FP.evaluateFactorPreBuy(clean(), { trendFactors: HIT });
    check('D2 无激活（常规臂链）：命中照算展示，恒不激活不拦、pass=true；类别 participation', () => {
        assert.deepStrictEqual([r0.pass, ...triple(r0, ARM), row(r0, ARM).category], [true, true, false, false, 'participation']);
        assert.strictEqual(r0.pass, !r0.gates.some((g) => g.blocked));
        assert.ok(r0.rawHits.includes(ARM), '原始命中码留痕');
    });
    const r1 = FP.evaluateFactorPreBuy(clean(), { armAllow: [ARM], trendFactors: HIT });
    check('D3 allow 激活：拒 reason=steady_big_order、门行三元组全真', () => assert.deepStrictEqual([r1.pass, r1.reason, r1.arms, ...triple(r1, ARM)], [false, ARM, [ARM], true, true, true]));
    const r2 = FP.evaluateFactorPreBuy(clean(), { armClass: 'cheat', trendFactors: HIT });
    check('D4 cheatOnly 不激活（显式激活臂不进常规臂链）', () => assert.deepStrictEqual([...triple(r2, ARM), r2.pass], [true, false, false, true]));
    check('D5 门行位置：steady_big_order 在 mm_pulse_leg / mm_fast_block_pull 之后（PT149 起门行末位=参与密度低臂）；链序：与更前的臂同命中 → 领拒因=更前的臂，本臂仍计入拦截集', () => {
        const ids = r1.gates.map((g) => g.id);
        assert.deepStrictEqual(ids.slice(-5), ['mm_fast_block_pull', 'mm_pulse_leg', ARM, 'steady_low_density', 'mm_burst_then_dry']);
        const both = FP.evaluateFactorPreBuy({ ...clean(), buyDerived: { launchSquad: { domPct: 40, waveWallets: 1 } } }, { armAllow: [ARM, 'launch_bundle_dom'], trendFactors: HIT });
        assert.strictEqual(both.reason, 'launch_bundle_dom', '领拒因=链序在前的臂');
        assert.deepStrictEqual([...triple(both, ARM)], [true, true, true], '因子门内命中臂全部计入拦截集');
        const later = FP.evaluateFactorPreBuy(clean(), { armAllow: [ARM, 'rise_leg_too_short'], trendFactors: { [KEY]: 0.3, riseLegSec: 10, riseLegStartVsFirstPct: 0 } });
        assert.strictEqual(later.reason, 'rise_leg_too_short', '链序在前的臂先拒');
        assert.deepStrictEqual([...triple(later, ARM)], [true, true, true]);
    });
    check('D6 门行文案：label=参与结构·大单买入；value 含读数；判据线含 >=0.168 与机制（弱庄）', () => {
        assert.strictEqual(row(r1, ARM).label, '参与结构·大单买入');
        assert.ok(row(r1, ARM).value.includes('0.198'), row(r1, ARM).value);
        assert.ok(row(r1, ARM).line.includes(`>=${FP.STEADY_BIG_ORDER_MIN_AVG_BNB}B`) && row(r1, ARM).line.includes('弱庄'), row(r1, ARM).line);
        const rm = FP.evaluateFactorPreBuy(clean(), { armAllow: [ARM], trendFactors: {} });
        assert.ok(row(rm, ARM).value.includes('键缺席') && row(rm, ARM).line === row(r1, ARM).line, row(rm, ARM).value);
    });
    const engineOpts = (policy) => {
        const a = GL.resolveGateActivation(policy);
        const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
        if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
        return o;
    };
    const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(clean(), { ...engineOpts(policy), trendFactors: tf });
    const steady = PTR.POINT_TYPES.find((t) => t.id === 'steady_trend_climb').policy;
    check('D7 ★注册表真 policy 经真门层分派：三个家族类型同一帧都拒 reason=steady_big_order；差集可撤', () => {
        const out = ['steady_trend_climb', 'smart_money_trend_climb', 'suspected_weak_zhuang'].map((id) => { const r = viaReg(PTR.POINT_TYPES.find((t) => t.id === id).policy, HIT); return [r.pass, r.reason]; });
        assert.deepStrictEqual(out, [[false, ARM], [false, ARM], [false, ARM]]);
        const re = viaReg({ ...steady, factorCheckArmExempt: [ARM] }, HIT);
        assert.deepStrictEqual([re.pass, ...triple(re, ARM)], [true, true, false, false]);
    });
    check('D8 突变撤激活：任一家族类型清单去掉本臂 → 同一帧放行（拦截完全来自注册表激活）', () => {
        assert.strictEqual(viaReg({ ...steady, factorCheckArmActivate: steady.factorCheckArmActivate.filter((c) => c !== ARM) }, HIT).pass, true);
        assert.strictEqual(viaReg(steady, {}).pass, true, '键缺席=现行基线行为（fail-open）');
        assert.strictEqual(viaReg(steady, { [KEY]: 0 }).pass, true, '空窗零值不拦');
    });
    check('D9 其余类型逐个经真门层分派：同一帧一律放行且本臂不激活（含 unfired 叠加式 / 做市 / normal）', () => {
        for (const t of PTR.POINT_TYPES) {
            if (!t || !t.policy || ['steady_trend_climb', 'suspected_weak_zhuang', 'smart_money_trend_climb'].includes(t.id)) continue;
            const r = viaReg(t.policy, HIT);
            assert.strictEqual(r.pass, true, `${t.id} 不应被本臂拦`);
            assert.strictEqual(row(r, ARM).activated, false, `${t.id} 不应激活本臂`);
        }
    });
    check('D10 ★案源帧回归（引擎落库的持续上涨家族买点 fire 因子表读数）：贴线上下逐张', () => {
        const FR = [
            // [票, 地址, 类型, 读数, 应否拦]
            ['最优解', '0x466debda2c8efe206840f67e36691531bdfb7777', 'steady_trend_climb', 0.1689, true],
            ['井外之蛙', '0xb21cad37b8a8eb7e402b513289d0b1c306b47777', 'smart_money_trend_climb', 0.1742, true],
            ['钢铁瞎', '0x1ec676aa5c7426c84f710b020a92b518a07c7777', 'steady_trend_climb', 0.1779, true],
            ['Nasduck', '0xf77342b7b8369f702e88457a20d8873bc1bd7777', 'smart_money_trend_climb', 0.1869, true],
            ['ANANTA', '0x2fadaa5bdcd3e2e9a30c8de52bf95d9d1d54ffff', 'suspected_weak_zhuang', 0.198, true],
            ['币安2027', '0xbef1e4be8a27c1d1018958a3257100f7515b7777', 'steady_trend_climb', 0.1955, true],
            ['MooCha', '0xbc7840e565f4fdf52d34c4c835d998e6d9497777', 'steady_trend_climb', 0.1679, false],
            ['金羊协议', '0xddb200dad73a90e0256e6172ea7ff34544db7777', 'steady_trend_climb', 0.1658, false],
            ['多宝', '0xfbd6c2d87ae1305b2d49d79e8955940c48067777', 'steady_trend_climb', 0.1627, false],
            ['💯', '0x503d7332c91f68e7f1ba99a02d1baaafcf057777', 'steady_trend_climb', 0.1536, false],
            ['小鼠航天员', '0x979d45859965e0bee9e0e82376f0789a73937777', 'steady_trend_climb', 0.134, false],
            ['暴涨羊', '0xe49ecf2924866aa817036a8713c0021650377777', 'smart_money_trend_climb', 0.0402, false],
        ];
        for (const [sym, a, type, v, block] of FR) {
            const r = viaReg(PTR.POINT_TYPES.find((t) => t.id === type).policy, { [KEY]: v });
            assert.deepStrictEqual([r.pass, row(r, ARM).hit, r.reason === ARM], [!block, block, block], `${sym} ${a} ${v}`);
            assert.strictEqual(FP.armSteadyBigOrder({ [KEY]: v }).hit, block, `${sym} 纯函数`);
        }
    });
}

console.log('E. 引擎级端到端（真 FA → fire 因子表 → 三个家族类型的真 policy → 决策核）');
{
    const ARM = 'steady_big_order';
    const clean = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} });
    const FAM = ['steady_trend_climb', 'smart_money_trend_climb', 'suspected_weak_zhuang'];
    const onlyArm = (id) => { // 真 policy + 差集掉其余 15 条臂（只留本臂：形状夹具 unrelated 的臂不参与）
        const p = PTR.POINT_TYPES.find((t) => t.id === id).policy;
        return { ...p, factorCheckArmExempt: p.factorCheckArmActivate.filter((c) => c !== ARM) };
    };
    const decide = (fa, id, at) => {
        const f = fa.buildFactorMap(TOK, at);
        return { f, r: FP.evaluateFactorPreBuy(clean(), { armAllow: GL.resolveGateActivation(onlyArm(id)).fpActiveArms, trendFactors: f }) };
    };
    check('E1 三个独立钱包各买 0.2 B（真 FA 键 0.2）→ 三个家族类型的真 policy 下都拒 reason=steady_big_order', () => {
        const fa = newFA();
        fa.processTick(buy(W(1), 0.2, { block_number: 1, timestamp: T0 + 1000, log_index: 1 }));
        fa.processTick(buy(W(2), 0.2, { block_number: 2, timestamp: T0 + 2000, log_index: 2 }));
        fa.processTick(buy(W(3), 0.2, { block_number: 3, timestamp: T0 + 3000, log_index: 3 }));
        for (const id of FAM) {
            const { f, r } = decide(fa, id, T0 + 20000);
            assert.ok(near(f[KEY], 0.2), `${id} 键 ${f[KEY]}`);
            assert.deepStrictEqual([r.pass, r.reason, r.gates.find((g) => g.id === ARM).blocked], [false, ARM, true], id);
        }
    });
    check('E2 十个独立钱包各买 0.1（真 FA 键 0.1）→ 三个家族类型都放行（命中为假）', () => {
        const fa = newFA();
        for (let i = 1; i <= 10; i++) fa.processTick(buy(W(i), 0.1, { block_number: i, timestamp: T0 + i * 1000, log_index: i }));
        for (const id of FAM) {
            const { f, r } = decide(fa, id, T0 + 20000);
            assert.deepStrictEqual([f[KEY], r.pass, r.gates.find((g) => g.id === ARM).hit], [0.1, true, false], id);
        }
    });
    check('E3 ★同块等额簇形状（5 钱包同块各 0.1 + 1 独立 0.1 → 0.3）→ 拒：簇并成一个实体后仍是「少数人堆量」', () => {
        const fa = newFA();
        for (let i = 1; i <= 5; i++) fa.processTick(buy(W(i), 0.1, { block_number: 1, timestamp: T0 + 1000, log_index: i }));
        fa.processTick(buy(W(6), 0.1, { block_number: 2, timestamp: T0 + 2000, log_index: 6 }));
        for (const id of FAM) assert.deepStrictEqual([decide(fa, id, T0 + 20000).r.pass, decide(fa, id, T0 + 20000).r.reason], [false, ARM], id);
    });
    check('E4 FactorBuilder 快照透传（不落库即丢的键）：null 保真', () => {
        const snap = buildFactorValuesForTimeSeries({ [KEY]: 0.1751 });
        assert.strictEqual(snap[KEY], 0.1751);
        assert.strictEqual(buildFactorValuesForTimeSeries({})[KEY], null);
    });
}

console.log('F. 接线源码锁');
{
    const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
    const fp = read('src', 'market-analysis', 'factor-pre-buy-check.js');
    check('F1 因子门：臂读 fire 因子表 / onlyHits / buildFactorGates / 门行 / 类别 / 门码 / 显式激活臂集末位 / 导出 / 版本注记含用户机制原话', () => {
        assert.ok(fp.includes('const steadyBigOrder = armSteadyBigOrder(opts.trendFactors || null);'));
        assert.ok(fp.includes('...mmFastBlockPullCode, ...mmPulseLegCode, ...steadyBigOrderCode, ...steadyLowDensityCode, ...mmBurstThenDryCode];'));
        assert.ok(fp.includes('mmFastBlockPull, mmPulseLeg, steadyBigOrder, steadyLowDensity, mmBurstThenDry, holderTrendLoss, bundleExtreme,'));
        assert.ok(fp.includes("id: 'steady_big_order', label: '参与结构·大单买入',"));
        assert.ok(fp.includes("steady_big_order: 'participation'") && fp.includes("steady_big_order: ['steady_big_order']"));
        assert.ok(fp.includes("'mm_fast_block_pull', 'mm_pulse_leg', 'steady_big_order', 'steady_low_density', 'mm_burst_then_dry']);"));
        assert.ok(fp.includes('STEADY_BIG_ORDER_MIN_AVG_BNB, armSteadyBigOrder,'));
        assert.ok(/FP78=T313 续二十一 续/.test(fp) && fp.includes('买入额度比较大但是整体活跃度又不好') && fp.includes('落这一个门吧'));
        assert.ok(fp.includes("const STEADY_BIG_ORDER_MIN_AVG_BNB = 0.168;") && fp.includes('return { hit: v >= STEADY_BIG_ORDER_MIN_AVG_BNB, avgBnb: v };'));
    });
    check('F2 注册表：版本注记 PT148；带引号的臂码恰出现 2 次（steady 清单 + 弱庄条目；聪明钱类型展开清单并剔除仅持续上涨激活的臂）；版本号已 bump', () => {
        const r = read('src', 'market-analysis', 'point-type-router.js');
        assert.ok(/PT148=T313 续二十一 续/.test(r), '版本行仍写明 PT148=本臂（PT149 起不再是行首那一段）');
        assert.strictEqual((r.match(/'steady_big_order'/g) || []).length, 2);
        assert.ok(r.includes("factorCheckArmActivate: STEADY_TREND_CLIMB_POLICY.factorCheckArmActivate.filter((c) => !STEADY_ONLY_ARM_ACTIVATE.includes(c)),"), '聪明钱类型展开持续上涨清单并剔除仅持续上涨激活的臂（PT149 起）');
        assert.ok(/const POINT_TYPE_VERSION = 'PT151';/.test(r));
    });
    check('F3 FA：环写点在 _applyWalletAggregation（直推 / defer 唯一汇合点）内、钱包 null 行不进环；读点 now 入参、窗 slowDevAvgWinMs；发射键', () => {
        const fa = read('src', 'services', 'FourMemeFactorAggregator.js');
        const iAgg = fa.indexOf('    _applyWalletAggregation(state, tick, vars) {');
        const iApply = fa.indexOf('    applyWalletTick(tick, opts = {}) {');
        const write = fa.indexOf('state._slowDevBuyRing.push({');
        assert.ok(iAgg > 0 && iAgg < write && write < iApply, '写点须在 _applyWalletAggregation 内');
        assert.strictEqual(fa.split('state._slowDevBuyRing.push({').length - 1, 1, '环写点恰一处');
        assert.ok(fa.slice(write - 400, write).includes('if (isBuy && walletAddr) {'), '钱包 null 行不进环');
        const rd = fa.indexOf('    _bundledAvgTradeFactors(state, now) {');
        assert.ok(rd > 0 && fa.slice(rd, rd + 900).includes('const cutoff = now - this._fp.slowDevAvgWinMs;'));
        assert.ok(fa.includes('bundledAvgTradeBnb300: Number((bundledAvg.winBuyBnb / bundledAvg.effBuyers).toFixed(4)),'));
    });
    check('F4 信号页镜像 + 模板脚本版本已 bump（≥454）', () => {
        assert.ok(/steady_big_order:\s*'participation'/.test(read('src', 'web', 'static', 'js', 'experiment_signals.js')));
        const t = read('src', 'web', 'templates', 'experiment_signals.html');
        const v = Number((t.match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
        assert.ok(v >= 454, `模板版本 ${v}`);
    });
    check('F5 ★主包不变（policy 只在注册表；触发层不动）：部署脚本的主包定义不含本臂码，持续上涨腿判据仍 ≡ 注册表判据常量', () => {
        const pack = JSON.stringify(PACK_DEFINITION);
        assert.ok(!pack.includes('steady_big_order'));
        const steadyLeg = (PACK_DEFINITION.legs || PACK_DEFINITION.buyLegs || []).find((l) => /steady|持续上涨/.test(JSON.stringify(l)) && String(l.condition || '').startsWith('tokenAgeSec >= 60'));
        assert.ok(steadyLeg, '主包里的持续上涨腿');
        assert.strictEqual(steadyLeg.condition, PTR.STEADY_TREND_CLIMB_CONDITION);
    });
}

console.log(`\n持续上涨家族·大单买入（T313 续二十一 续）单测：${passed} 通过，${failed} 失败`);
if (failed === 0) process.exitCode = 0;
