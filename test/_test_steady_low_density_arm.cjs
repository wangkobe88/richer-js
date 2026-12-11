#!/usr/bin/env node
/**
 * T313 续二十五「持续上涨·参与密度低」单测（FP79 steady_low_density 显式激活臂 + PT149——现行版本号随新臂顺延，断言同步；2026-12-11 用户「“actTradersPerBnb <= 6.74”
 * 可以先落一个门」，此前用户问「类型是不是要局限在 持续上涨 这一类上更合适？」——按类型拆：密度低的证据几乎全在持续上涨一类，
 * 疑似弱庄一类命中的全是赢家、聪明钱一类两窗方向不一 → ★仅持续上涨一个类型激活）——零 DB 零网络。
 *
 * 臂 = FA 键 actTradersPerBnb <= 6.74（T245 上涨趋势认知密度键：买点前 10 秒内的独立钱包数 ÷ 成交额 B——买卖都算、保留两位小数、
 * 窗内成交额 <0.05 B 时为 null）。零新增 FA 键、零新增取数（fire 因子表透传）。注册表里新增模块级 STEADY_ONLY_ARM_ACTIVATE
 * （仅持续上涨激活的臂：追加在持续上涨清单末位；聪明钱子集类型展开时剔除、弱庄条目不带）——自此聪明钱 ≡ 弱庄 = 家族公共 16 条，
 * 持续上涨 = 家族公共 16 条 + 仅持续上涨 1 条。全档=交易台账 T313 续二十 / 续二十五。
 *
 * 覆盖：
 *   A. 纯函数真值表（恰线 / 零值 / 缺证据 fail-open）+ 版本
 *   B. FA 键口径锁（真实聚合器逐 tick 喂）：买卖都算 / 10 秒窗边界 / 失真线 / 独立钱包去重 / 两位小数 /
 *      ★两阶段喂食恰计一次 / ★钱包段乱序回推读数不变 / ★只喂价格段=键缺席 / 快照透传
 *   C. 注册表：★激活面恰持续上涨一类、三份清单的新关系、家族公共臂不受影响、门层激活解析、源码形状
 *   D. 门层分派：未激活只展示 / 激活拦 / cheatOnly 不拦 / ★门行末位与链序 / 文案 / ★真 policy 分派（聪明钱·弱庄同一帧放行）/
 *      差集可撤·突变撤激活 / ★与大单臂叠加 / ★案源帧回归
 *   E. 引擎级端到端（真 FA → fire 因子表 → 三个家族类型的真 policy → 决策核）
 *   F. 接线源码锁（因子门 / 注册表 / FA / 信号页镜像与模板版本 / 主包不变）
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
const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

// ─────────── FA 夹具 ───────────
const TOK = '0xtokendensity';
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
const tick = (w, bnb, o) => mk(Object.assign({ sender_address: w, bnb_amount: bnb, token_amount: Math.round(bnb * 1e9) }, o || {}));
const KEY = 'actTradersPerBnb';
const key = (fa, at) => fa.buildFactorMap(TOK, at).actTradersPerBnb;
const NOW = T0 + 11000; // 夹具里最后一笔 tick 之后

console.log('A. 纯函数真值表 + 版本');
{
    const arm = FP.armSteadyLowDensity;
    check('A1 常量 6.74（独立钱包 / B）；现行因子门 / 注册表版本（本臂落地时 FP79 / PT149）', () => {
        assert.strictEqual(FP.STEADY_LOW_DENSITY_MAX_TRADERS_PER_BNB, 6.74);
        assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP80'); assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT151');
    });
    check('A2 真值表：恰线 6.74 命中 / 6.75 不命中 / 0 命中 / 1.16 命中 / 24.6 不命中', () => {
        assert.deepStrictEqual(arm({ [KEY]: 6.74 }), { hit: true, tradersPerBnb: 6.74 });
        assert.deepStrictEqual(arm({ [KEY]: 6.75 }), { hit: false, tradersPerBnb: 6.75 });
        assert.deepStrictEqual(arm({ [KEY]: 0 }), { hit: true, tradersPerBnb: 0 });
        assert.strictEqual(arm({ [KEY]: 1.16 }).hit, true);
        assert.strictEqual(arm({ [KEY]: 24.6 }).hit, false);
    });
    check('A3 缺证据 fail-open：null / undefined / NaN / 字符串 / ±Infinity → 不命中且值如实 null；入参 null / undefined / 空对象同', () => {
        for (const v of [null, undefined, NaN, '6', Infinity, -Infinity]) assert.deepStrictEqual(arm({ [KEY]: v }), { hit: false, tradersPerBnb: null }, `值 ${String(v)}`);
        assert.deepStrictEqual(arm(null), { hit: false, tradersPerBnb: null });
        assert.deepStrictEqual(arm(undefined), { hit: false, tradersPerBnb: null });
        assert.deepStrictEqual(arm({}), { hit: false, tradersPerBnb: null });
    });
    check('A4 比较方向是 <=：负数（独立钱包数 ÷ 成交额不可能为负）按口径会命中——不另设防线，由键口径保证不出现', () => assert.strictEqual(arm({ [KEY]: -1 }).hit, true));
}

console.log('B. FA 键 actTradersPerBnb（真实聚合器逐 tick 喂；T245 口径锁）');
{
    check('B1 三个独立钱包成交额合计 0.5 B（两买一卖）→ 3 ÷ 0.5 = 6（买卖都算：钱包进分子、成交额进分母）', () => {
        const fa = newFA();
        fa.processTick(tick(W(1), 0.1667, { block_number: 1, log_index: 1 }));
        fa.processTick(tick(W(2), 0.1666, { trade_type: 'sell', block_number: 2, timestamp: T0 + 2000, log_index: 2 }));
        fa.processTick(tick(W(3), 0.1667, { block_number: 3, timestamp: T0 + 3000, log_index: 3 }));
        assert.strictEqual(key(fa, NOW), 6);
    });
    check('B2 十个独立钱包各 0.1 B → 10 ÷ 1 = 10（不命中：散户密集）', () => {
        const fa = newFA();
        for (let i = 1; i <= 10; i++) fa.processTick(tick(W(i), 0.1, { block_number: i, timestamp: T0 + i * 1000, log_index: i }));
        assert.strictEqual(key(fa, NOW), 10);
    });
    check('B3 ★窗 10 秒：恰好 10 秒的那一笔仍计；再多 1 毫秒出窗（窗空 → null 不是 0）；窗外更早的大额成交不计', () => {
        const fa = newFA();
        for (let i = 1; i <= 3; i++) fa.processTick(tick(W(i), 0.1667, { block_number: i, timestamp: T0 + 1000, log_index: i }));
        fa.processTick(tick(W(4), 5, { block_number: 0, timestamp: T0 - 1000, log_index: 0 })); // 12 秒前的一笔大额
        assert.strictEqual(key(fa, T0 + 11000), 6, '恰好 10 秒');
        assert.strictEqual(key(fa, T0 + 11001), null, '10 秒零 1 毫秒：三笔都出窗、12 秒前那笔也在窗外');
        const fb = newFA();
        fb.processTick(tick(W(1), 0.1667, { block_number: 1, timestamp: T0 + 1000, log_index: 1 }));
        fb.processTick(tick(W(4), 5, { block_number: 0, timestamp: T0 - 1000, log_index: 0 }));
        assert.strictEqual(key(fb, T0 + 11000), 6, '12 秒前的大额不在窗内（只算窗内那一笔：1 ÷ 0.1667）');
    });
    check('B4 ★失真线：窗内成交额 <0.05 B → null（缺证据）→ 本臂不命中', () => {
        const fa = newFA();
        fa.processTick(tick(W(1), 0.02, { block_number: 1, log_index: 1 }));
        assert.strictEqual(key(fa, NOW), null);
        assert.strictEqual(FP.armSteadyLowDensity(fa.buildFactorMap(TOK, NOW)).hit, false);
    });
    check('B5 ★独立钱包数：同一钱包（同一 sender 经不同路由 trader）四笔只算一个 → 1 ÷ 0.4 = 2.5（命中）；sender 未定值时回落 trader', () => {
        const fa = newFA();
        for (let i = 0; i < 4; i++) fa.processTick(tick(W(1), 0.1, { trader_address: W(50 + i), timestamp: T0 + 1000 + i * 100, block_number: 1, log_index: i + 1 }));
        assert.strictEqual(key(fa, NOW), 2.5);
        const fb = newFA();
        fb.processTick(tick(null, 0.1, { trader_address: W(7), block_number: 1, log_index: 1 }));
        assert.strictEqual(key(fb, NOW), 10);
    });
    check('B6 两位小数 + 恰线：3 钱包 0.45 B → 6.67 命中；3 钱包 0.44 B → 6.82 不命中；3 钱包 0.4 B → 7.5 不命中', () => {
        const mk3 = (bnb) => { const fa = newFA(); for (let i = 1; i <= 3; i++) fa.processTick(tick(W(i), bnb, { block_number: i, log_index: i })); return key(fa, NOW); };
        assert.strictEqual(mk3(0.15), 6.67); assert.strictEqual(mk3(0.15), 6.67);
        assert.strictEqual(mk3(0.1466666667), 6.82);
        assert.strictEqual(mk3(0.1333333333), 7.5);
    });
    check('B7 空窗 → null（不是 0）', () => assert.strictEqual(key(newFA(), NOW), null));
    const seq = () => [
        tick(W(1), 0.1667, { block_number: 1, log_index: 1 }),
        tick(W(2), 0.1666, { trade_type: 'sell', timestamp: T0 + 2000, block_number: 2, log_index: 2 }),
        tick(W(1), 0.1, { timestamp: T0 + 3000, block_number: 3, log_index: 3, trader_address: W(77) }),
        tick(W(3), 0.0667, { timestamp: T0 + 4000, block_number: 4, log_index: 4 }),
    ]; // W1 0.2667 + W2 0.1666 + W3 0.0667 = 0.5；三个钱包 → 6
    _li = 100;
    const direct = newFA();
    for (const t of seq()) direct.processTick({ ...t });
    const fd = key(direct, T0 + 9000);
    check('B8 ★两阶段喂食（价格段 sender 未定值 → 钱包段回推）：键 ≡ 直推 6（钱包段恰计一次）', () => {
        _li = 100;
        const two = newFA();
        for (const t of seq()) {
            const base = { ...t };
            two.processTick({ ...base, sender_address: null }, { deferWallet: true });
            two.applyWalletTick(base);
        }
        assert.strictEqual(fd, 6);
        assert.ok(Object.is(key(two, T0 + 9000), fd), `${key(two, T0 + 9000)} ≠ ${fd}`);
    });
    check('B9 ★钱包段乱序回推（实时两阶段喂食的常态）：倒序 / 随机序到达 80 次，读数与直推逐位相同', () => {
        let bad = null;
        for (let trial = 0; trial < 80 && !bad; trial++) {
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
    check('B10 ★实时残余差异留痕：只喂了价格段（钱包段还没回推）→ 键缺席 null → 本臂不命中（fail-open，不冒充）', () => {
        _li = 100;
        const only = newFA();
        for (const t of seq()) only.processTick({ ...t, sender_address: null }, { deferWallet: true });
        assert.strictEqual(key(only, T0 + 9000), null);
        assert.strictEqual(only.buildFactorMap(TOK, T0 + 9000).actTotalBnb, 0);
    });
    check('B11 FactorBuilder 快照透传（不落库即丢的键）：null 保真', () => {
        assert.strictEqual(buildFactorValuesForTimeSeries({ [KEY]: 5.06 })[KEY], 5.06);
        assert.strictEqual(buildFactorValuesForTimeSeries({})[KEY], null);
    });
}

console.log('C. 注册表：★仅持续上涨一类激活');
{
    const pol = (id) => PTR.POINT_TYPES.find((t) => t.id === id).policy;
    const arms = (id) => pol(id).factorCheckArmActivate;
    const STEADY = 'steady_trend_climb', SMART = 'smart_money_trend_climb', WEAK = 'suspected_weak_zhuang';
    check('C1 ★激活面恰=持续上涨一类；聪明钱子集类型与疑似弱庄都不带', () => {
        const who = PTR.POINT_TYPES.filter((t) => t && t.policy && (t.policy.factorCheckArmActivate || []).includes('steady_low_density')).map((t) => t.id);
        assert.deepStrictEqual(who, [STEADY]);
        for (const id of [SMART, WEAK]) assert.ok(!arms(id).includes('steady_low_density'), id);
    });
    check('C2 ★三份清单的新关系：持续上涨 17 条 = 家族公共 16 + 仅持续上涨 1（末位）；聪明钱 ≡ 弱庄（逐字）= 持续上涨前 16 条；常量恰 [steady_low_density]', () => {
        assert.deepStrictEqual(PTR.STEADY_ONLY_ARM_ACTIVATE, ['steady_low_density']);
        assert.deepStrictEqual(arms(STEADY).slice(16), PTR.STEADY_ONLY_ARM_ACTIVATE);
        assert.strictEqual(arms(STEADY).length, 17); assert.strictEqual(arms(STEADY)[16], 'steady_low_density'); assert.strictEqual(arms(STEADY)[15], 'steady_big_order');
        assert.deepStrictEqual(arms(SMART), arms(WEAK));
        assert.deepStrictEqual(arms(SMART), arms(STEADY).slice(0, 16));
        assert.strictEqual(arms(SMART).length, 16);
        assert.strictEqual(new Set(arms(STEADY)).size, 17, '清单无重复');
        for (const c of PTR.STEADY_ONLY_ARM_ACTIVATE) assert.ok(!arms(SMART).includes(c) && !arms(WEAK).includes(c), `仅持续上涨的臂 ${c} 不得进另两类`);
    });
    check('C3 ★家族公共臂不受影响：大单臂等 16 条仍是三个类型同进同出；做市八条臂（PT151 起末位 mm_burst_then_dry）不变；仅持续上涨那一臂是清单里唯一的三类不同项', () => {
        for (const c of arms(WEAK)) {
            const who = PTR.POINT_TYPES.filter((t) => t && t.policy && (t.policy.factorCheckArmActivate || []).includes(c)).map((t) => t.id);
            for (const id of [SMART, STEADY, WEAK]) assert.ok(who.includes(id), `家族公共臂 ${c} 仍须在 ${id} 的清单里`); // 有的公共臂另有激活方（如 crowd_buy_in 的 unfired 叠加式），这里只锁「三类都含」
        }
        assert.deepStrictEqual(PTR.POINT_TYPES.filter((t) => t.policy && (t.policy.factorCheckArmActivate || []).includes('steady_big_order')).map((t) => t.id).sort(), [SMART, STEADY, WEAK].sort());
        assert.deepStrictEqual(arms('market_maker_regular_pit'), ['mm_heavy_sell_pressure', 'mm_notorious_holder', 'mm_giant_buy_block', 'mm_big_buyer_dumping', 'mm_pure_pair_share', 'mm_fast_block_pull', 'mm_pulse_leg', 'mm_burst_then_dry']);
    });
    check('C4 门层激活解析：持续上涨 skip + 17 条（末位本臂）；聪明钱 / 弱庄 skip + 16 条（末位 steady_big_order）；显式激活臂集含本臂且倒数第二（FP80 起末位=mm_burst_then_dry）', () => {
        const a = GL.resolveGateActivation(pol(STEADY)), b = GL.resolveGateActivation(pol(SMART)), c = GL.resolveGateActivation(pol(WEAK));
        assert.deepStrictEqual([a.fp, a.fpActiveArms.length, a.fpActiveArms[16]], ['skip', 17, 'steady_low_density']);
        assert.deepStrictEqual([b.fp, b.fpActiveArms.length, b.fpActiveArms[15]], ['skip', 16, 'steady_big_order']);
        assert.deepStrictEqual([c.fp, c.fpActiveArms.length, c.fpActiveArms[15]], ['skip', 16, 'steady_big_order']);
        assert.deepStrictEqual(b, c);
        assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has('steady_low_density'));
        assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][FP.ACTIVATION_ONLY_ARM_CODES.size - 2], 'steady_low_density');
    });
    const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
    check('C5 注册表源码形状：带引号的臂码恰出现 1 次；常量在持续上涨 policy 之前定义；持续上涨清单末位展开常量；聪明钱条目展开时剔除；导出在场', () => {
        assert.strictEqual((rsrc.match(/'steady_low_density'/g) || []).length, 1);
        const iC = rsrc.indexOf('const STEADY_ONLY_ARM_ACTIVATE = '), iP = rsrc.indexOf('const STEADY_TREND_CLIMB_POLICY = {');
        assert.ok(iC > 0 && iC < iP, '常量先于 policy 定义');
        assert.ok(rsrc.includes('...STEADY_ONLY_ARM_ACTIVATE],'), '持续上涨清单末位展开常量');
        assert.ok(rsrc.includes('factorCheckArmActivate: STEADY_TREND_CLIMB_POLICY.factorCheckArmActivate.filter((c) => !STEADY_ONLY_ARM_ACTIVATE.includes(c)),'));
        assert.ok(/PT149=T313 续二十五/.test(rsrc), '版本注记链里仍写明 PT149=T313 续二十五（PT151 起前面还有 PT151=续二十七 与 PT150 的说明）');
        assert.ok(/const POINT_TYPE_VERSION = 'PT151';/.test(rsrc));
    });
    check('C6 其余类型逐个不含（含 unfired 叠加式 / 做市 / famous 坑 / normal）', () => {
        for (const t of PTR.POINT_TYPES) {
            if (!t || !t.policy || t.id === STEADY) continue;
            assert.ok(!(t.policy.factorCheckArmActivate || []).includes('steady_low_density'), t.id);
        }
    });
}

console.log('D. 门层分派');
{
    const ARM = 'steady_low_density';
    const clean = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} });
    const HIT = { [KEY]: 5.06 };
    const row = (r, id) => r.gates.find((g) => g.id === id);
    const triple = (r, id) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
    const pol = (id) => PTR.POINT_TYPES.find((t) => t.id === id).policy;
    const engineOpts = (policy) => {
        const a = GL.resolveGateActivation(policy);
        const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
        if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
        return o;
    };
    const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(clean(), { ...engineOpts(policy), trendFactors: tf });
    check('D1 注册：门码 / 类别=参与结构', () => {
        assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
        assert.strictEqual(FP.factorGateCategory(ARM), 'participation'); assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
    });
    const r0 = FP.evaluateFactorPreBuy(clean(), { trendFactors: HIT });
    check('D2 无激活（常规臂链）：命中照算展示，恒不激活不拦、pass=true；原始命中码留痕', () => {
        assert.deepStrictEqual([r0.pass, ...triple(r0, ARM), row(r0, ARM).category], [true, true, false, false, 'participation']);
        assert.strictEqual(r0.pass, !r0.gates.some((g) => g.blocked));
        assert.ok(r0.rawHits.includes(ARM));
    });
    const r1 = FP.evaluateFactorPreBuy(clean(), { armAllow: [ARM], trendFactors: HIT });
    check('D3 allow 激活：拒 reason=steady_low_density、门行三元组全真', () => assert.deepStrictEqual([r1.pass, r1.reason, r1.arms, ...triple(r1, ARM)], [false, ARM, [ARM], true, true, true]));
    const r2 = FP.evaluateFactorPreBuy(clean(), { armClass: 'cheat', trendFactors: HIT });
    check('D4 cheatOnly 不激活（显式激活臂不进常规臂链）', () => assert.deepStrictEqual([...triple(r2, ARM), r2.pass], [true, false, false, true]));
    check('D5 ★门行倒数第二=steady_low_density（steady_big_order / mm_pulse_leg / mm_fast_block_pull 之后；FP80 起末位=做市·短时突拉后流动性消减臂）；链序：与更前的臂同命中 → 领拒因=更前的臂，本臂仍计入拦截集', () => {
        const ids = r1.gates.map((g) => g.id);
        assert.deepStrictEqual(ids.slice(-5), ['mm_fast_block_pull', 'mm_pulse_leg', 'steady_big_order', ARM, 'mm_burst_then_dry']);
        const both = FP.evaluateFactorPreBuy({ ...clean(), buyDerived: { launchSquad: { domPct: 40, waveWallets: 1 } } }, { armAllow: [ARM, 'launch_bundle_dom'], trendFactors: HIT });
        assert.strictEqual(both.reason, 'launch_bundle_dom', '领拒因=链序在前的臂');
        assert.deepStrictEqual([...triple(both, ARM)], [true, true, true]);
    });
    check('D6 门行文案：label=参与结构·参与密度低；value 含读数；判据线含 <=6.74 与「仅持续上涨激活」', () => {
        assert.strictEqual(row(r1, ARM).label, '参与结构·参与密度低');
        assert.ok(row(r1, ARM).value.includes('5.06'), row(r1, ARM).value);
        assert.ok(row(r1, ARM).line.includes(`<=${FP.STEADY_LOW_DENSITY_MAX_TRADERS_PER_BNB}`) && row(r1, ARM).line.includes('仅持续上涨激活'), row(r1, ARM).line);
        const rm = FP.evaluateFactorPreBuy(clean(), { armAllow: [ARM], trendFactors: {} });
        assert.ok(row(rm, ARM).value.includes('键缺席') && row(rm, ARM).line === row(r1, ARM).line, row(rm, ARM).value);
    });
    const rs = viaReg(pol('steady_trend_climb'), HIT);
    check('D7 ★注册表真 policy 经真门层分派：持续上涨拒 reason=steady_low_density', () => assert.deepStrictEqual([rs.pass, rs.reason, ...triple(rs, ARM)], [false, ARM, true, true, true]));
    check('D8 ★★事故现场反证：同一帧在聪明钱子集类型 / 疑似弱庄上放行且本臂不激活——ANANTA（弱庄，密度 2.93，+2.2%）/ 富贵羊（弱庄，5.26，+23.0%）/ 量子Coin（弱庄，5.58，+2.8%）/ Duck you（聪明钱，3.11，+27.8%）都不该被这条臂拦', () => {
        const FR = [
            ['ANANTA', '0x2fadaa5bdcd3e2e9a30c8de52bf95d9d1d54ffff', 'suspected_weak_zhuang', 2.93, 2.2],
            ['富贵羊', '0x0d92feca5a2f69e5b527501f826066a854497777', 'suspected_weak_zhuang', 5.26, 23.0],
            ['量子Coin', '0x9aebc2b8857ef99eb6080fd3c4118d48e2047777', 'suspected_weak_zhuang', 5.58, 2.8],
            ['Duck you', '0xa64b927d094ba0fdaa4e787ee40bfe536c7e7777', 'smart_money_trend_climb', 3.11, 27.8],
            ['虾猫', '0xf562689620d6aa2395676801ff6de0c5df7b7777', 'smart_money_trend_climb', 4.03, -3.7],
        ];
        for (const [sym, a, type, v] of FR) {
            const r = viaReg(pol(type), { [KEY]: v });
            assert.strictEqual(r.pass, true, `${sym} ${a} 密度 ${v} 在 ${type} 上应放行`);
            assert.deepStrictEqual([...triple(r, ARM)], [true, false, false], `${sym}：命中但未激活`);
        }
    });
    check('D9 差集可撤；突变撤激活（注册表常量清空 → 同一帧放行：拦截完全来自注册表激活）；键缺席 / 窗空零值边界不拦', () => {
        const steady = pol('steady_trend_climb');
        const re = viaReg({ ...steady, factorCheckArmExempt: [ARM] }, HIT);
        assert.deepStrictEqual([re.pass, ...triple(re, ARM)], [true, true, false, false]);
        const familyOnly = { ...steady, factorCheckArmActivate: steady.factorCheckArmActivate.filter((c) => !PTR.STEADY_ONLY_ARM_ACTIVATE.includes(c)) };
        assert.strictEqual(viaReg(familyOnly, HIT).pass, true);
        assert.strictEqual(viaReg(steady, {}).pass, true, '键缺席=缺证据不拦');
        assert.strictEqual(viaReg(steady, { [KEY]: null }).pass, true);
        assert.strictEqual(viaReg(steady, { [KEY]: 7.54 }).pass, true, '线上一律不拦');
    });
    check('D10 ★与大单臂叠加（叠在已落地的大单买入臂之上）：只命中本臂 → reason=steady_low_density；只命中大单 → steady_big_order；两臂同命中 → 领拒因 steady_big_order（链序在前）、本臂仍计入拦截集', () => {
        const f = (tf) => { const r = viaReg(pol('steady_trend_climb'), tf); return [r.pass, r.reason, ...triple(r, ARM), ...triple(r, 'steady_big_order')]; };
        assert.deepStrictEqual(f({ [KEY]: 5.06, bundledAvgTradeBnb300: 0.11 }), [false, ARM, true, true, true, false, true, false]);
        assert.deepStrictEqual(f({ [KEY]: 7.54, bundledAvgTradeBnb300: 0.2 }), [false, 'steady_big_order', false, true, false, true, true, true]);
        assert.deepStrictEqual(f({ [KEY]: 6.17, bundledAvgTradeBnb300: 0.2046 }), [false, 'steady_big_order', true, true, true, true, true, true]);
        assert.deepStrictEqual(f({ [KEY]: 7.54, bundledAvgTradeBnb300: 0.1144 }), [true, null, false, true, false, false, true, false]);
    });
    check('D11 ★案源帧回归（引擎落库的持续上涨买点 fire 因子表读数）：命中 8 张拦、未命中 4 张放', () => {
        const FR = [
            ['Ktxx', '0x06964e4663c2d9b0173fc2f1c0ef4565647b4444', 1.16, true],
            ['火龙果2·0', '0xb00e57c00921dc6e268c7048baffc3ee2a567777', 2.98, true],
            ['NATIVE', '0xd405d5ebb60f5622bc072abddcc29e0ecbbb7777', 3.16, true],
            ['ALM', '0xe320b3ddd0d2a90e3359acb2bb2b19e153857777', 5.06, true],
            ['最优解', '0x466debda2c8efe206840f67e36691531bdfb7777', 5.65, true],
            ['Fynd', '0xd319ba14ed06a53bf4a2da6cc1bdd00c3aae7777', 6.73, true],
            ['nothing', '0x1f831833258e097f6df0121a28d38192b1867777', 6.74, true],
            ['AfterQuant', '0xcb4214c872faca0ddc0137f79676b4042a427777', 6.99, false],
            ['2', '0xd770667bf593a41e41fba490d0cb87e72dde7777', 7.16, false],
            ['多闪仔仔', '0xeed2750f2b4ac4d3db6391bbcf90faca58277777', 7.54, false],
            ['领头羊', '0x0eb0bd2c033d4498bd08fdb9c0bdc3b811de7777', 24.6, false],
        ];
        for (const [sym, a, v, block] of FR) {
            const r = viaReg(pol('steady_trend_climb'), { [KEY]: v });
            assert.deepStrictEqual([r.pass, row(r, ARM).hit, r.reason === ARM], [!block, block, block], `${sym} ${a} ${v}`);
            assert.strictEqual(FP.armSteadyLowDensity({ [KEY]: v }).hit, block, `${sym} 纯函数`);
        }
    });
    check('D12 其余类型逐个经真门层分派：同一帧一律放行且本臂不激活（含 unfired 叠加式 / 做市 / normal）', () => {
        for (const t of PTR.POINT_TYPES) {
            if (!t || !t.policy || t.id === 'steady_trend_climb') continue;
            const r = viaReg(t.policy, HIT);
            assert.strictEqual(r.pass, true, `${t.id} 不应被本臂拦`);
            assert.strictEqual(row(r, ARM).activated, false, `${t.id} 不应激活本臂`);
        }
    });
}

console.log('E. 引擎级端到端（真 FA → fire 因子表 → 三个家族类型的真 policy → 决策核）');
{
    const ARM = 'steady_low_density';
    const clean = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} });
    const FAM = ['steady_trend_climb', 'smart_money_trend_climb', 'suspected_weak_zhuang'];
    // 真 policy + 差集掉其余家族臂（只留本臂与大单臂：形状夹具 unrelated 的臂不参与）
    const slim = (id) => { const p = PTR.POINT_TYPES.find((t) => t.id === id).policy; return { ...p, factorCheckArmExempt: p.factorCheckArmActivate.filter((c) => c !== ARM && c !== 'steady_big_order') }; };
    const decide = (fa, id, at) => { const f = fa.buildFactorMap(TOK, at); return { f, r: FP.evaluateFactorPreBuy(clean(), { armAllow: GL.resolveGateActivation(slim(id)).fpActiveArms, trendFactors: f }) }; };
    check('E1 低密度帧（三个独立钱包 0.5 B → 真 FA 键 6）→ 持续上涨真 policy 拒 reason=steady_low_density；聪明钱 / 弱庄同一帧放行（不激活）', () => {
        const fa = newFA();
        fa.processTick(tick(W(1), 0.1667, { block_number: 1, log_index: 1 }));
        fa.processTick(tick(W(2), 0.1666, { trade_type: 'sell', timestamp: T0 + 2000, block_number: 2, log_index: 2 }));
        fa.processTick(tick(W(3), 0.1667, { block_number: 3, timestamp: T0 + 3000, log_index: 3 }));
        for (const id of FAM) {
            const { f, r } = decide(fa, id, NOW);
            assert.strictEqual(f[KEY], 6, `${id} 键 ${f[KEY]}`);
            if (id === 'steady_trend_climb') assert.deepStrictEqual([r.pass, r.reason, r.gates.find((g) => g.id === ARM).blocked], [false, ARM, true]);
            else assert.deepStrictEqual([r.pass, r.reason, r.gates.find((g) => g.id === ARM).activated], [true, null, false], id);
        }
    });
    check('E2 密集帧（十个独立钱包各 0.1 B → 真 FA 键 10）→ 三个家族类型都放行', () => {
        const fa = newFA();
        for (let i = 1; i <= 10; i++) fa.processTick(tick(W(i), 0.1, { block_number: i, timestamp: T0 + i * 1000, log_index: i }));
        for (const id of FAM) { const { f, r } = decide(fa, id, NOW); assert.deepStrictEqual([f[KEY], r.pass, r.gates.find((g) => g.id === ARM).hit], [10, true, false], id); }
    });
    check('E3 键缺席帧（只喂了价格段、钱包段没回推）→ 三个家族类型都放行（缺证据不冒充）', () => {
        const fa = newFA();
        fa.processTick({ ...tick(W(1), 0.1667, { block_number: 1, log_index: 1 }), sender_address: null }, { deferWallet: true });
        for (const id of FAM) { const { f, r } = decide(fa, id, NOW); assert.deepStrictEqual([f[KEY], r.pass], [null, true], id); }
    });
}

console.log('F. 接线源码锁');
{
    const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
    const fp = read('src', 'market-analysis', 'factor-pre-buy-check.js');
    check('F1 因子门：臂读 fire 因子表 / onlyHits / buildFactorGates / 门行 / 类别 / 门码 / 显式激活臂集末位 / 导出 / 版本注记含用户原话', () => {
        assert.ok(fp.includes('const steadyLowDensity = armSteadyLowDensity(opts.trendFactors || null);'));
        assert.ok(fp.includes('...mmPulseLegCode, ...steadyBigOrderCode, ...steadyLowDensityCode, ...mmBurstThenDryCode];'));
        assert.ok(fp.includes('mmPulseLeg, steadyBigOrder, steadyLowDensity, mmBurstThenDry, holderTrendLoss, bundleExtreme,'));
        assert.ok(fp.includes("id: 'steady_low_density', label: '参与结构·参与密度低',"));
        assert.ok(fp.includes("steady_low_density: 'participation'") && fp.includes("steady_low_density: ['steady_low_density']"));
        assert.ok(fp.includes("'steady_big_order', 'steady_low_density', 'mm_burst_then_dry']);"));
        assert.ok(fp.includes('STEADY_LOW_DENSITY_MAX_TRADERS_PER_BNB, armSteadyLowDensity,'));
        assert.ok(/FP79=T313 续二十五/.test(fp) && fp.includes('可以先落一个门') && fp.includes('类型是不是要局限在 持续上涨 这一类上更合适'));
        assert.ok(fp.includes("const STEADY_LOW_DENSITY_MAX_TRADERS_PER_BNB = 6.74;") && fp.includes('return { hit: v <= STEADY_LOW_DENSITY_MAX_TRADERS_PER_BNB, tradersPerBnb: v };'));
    });
    check('F2 注册表：版本 PT151（PT149=本臂落地时的版本，注记链里仍在）、版本注记写明「仅持续上涨一个类型激活」、臂码恰 1 次、常量定义 / 末位展开 / 聪明钱剔除 / 导出', () => {
        const r = read('src', 'market-analysis', 'point-type-router.js');
        assert.ok(/const POINT_TYPE_VERSION = 'PT151'; \/\/ PT151=T313 续二十七/.test(r) && /PT149=T313 续二十五/.test(r) && r.includes('仅持续上涨一个类型激活'));
        assert.strictEqual((r.match(/'steady_low_density'/g) || []).length, 1);
        assert.ok(r.includes("const STEADY_ONLY_ARM_ACTIVATE = ['steady_low_density'];"));
        assert.ok(r.includes('...STEADY_ONLY_ARM_ACTIVATE],'));
        assert.ok(r.includes('factorCheckArmActivate: STEADY_TREND_CLIMB_POLICY.factorCheckArmActivate.filter((c) => !STEADY_ONLY_ARM_ACTIVATE.includes(c)),'));
        assert.deepStrictEqual(PTR.STEADY_ONLY_ARM_ACTIVATE, ['steady_low_density']);
    });
    check('F3 FA：键口径源码（失真线 0.05 B / 两位小数 / 分母=买+卖 / 分子=独立钱包数）', () => {
        const fa = read('src', 'services', 'FourMemeFactorAggregator.js');
        assert.ok(fa.includes('const ACT_DENSITY_MIN_BNB = 0.05;'));
        assert.ok(fa.includes('actTradersPerBnb: (buyBnb + sellBnb) >= ACT_DENSITY_MIN_BNB'));
        assert.ok(fa.includes('? parseFloat((traders.size / (buyBnb + sellBnb)).toFixed(2)) : null,'));
    });
    check('F4 信号页镜像 + 模板脚本版本已 bump（≥455）', () => {
        assert.ok(/steady_low_density:\s*'participation'/.test(read('src', 'web', 'static', 'js', 'experiment_signals.js')));
        const v = Number((read('src', 'web', 'templates', 'experiment_signals.html').match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
        assert.ok(v >= 455, `模板版本 ${v}`);
    });
    check('F5 ★主包不变（policy 只在注册表；触发层不动）：部署脚本的主包定义不含本臂码，持续上涨腿判据仍 ≡ 注册表判据常量', () => {
        const pack = JSON.stringify(PACK_DEFINITION);
        assert.ok(!pack.includes('steady_low_density'));
        const steadyLeg = (PACK_DEFINITION.buyLegs || []).find((l) => String(l.condition || '').startsWith('tokenAgeSec >= 60'));
        assert.ok(steadyLeg, '主包里的持续上涨腿');
        assert.strictEqual(steadyLeg.condition, PTR.STEADY_TREND_CLIMB_CONDITION);
    });
}

console.log(`\n持续上涨·参与密度低（T313 续二十五）单测：${passed} 通过，${failed} 失败`);
if (failed === 0) process.exitCode = 0;
