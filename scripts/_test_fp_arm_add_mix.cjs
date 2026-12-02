#!/usr/bin/env node
/**
 * T286 因子门「臂差集 ∧ 显式激活臂集」同类型崩溃修复 + 叠加式显式激活（2026-12-01）——零 DB 零网络。
 *
 * 事故现场：unfired_low_activity 自 T282 起 policy 同带 factorCheckArmExempt + factorCheckArmActivate
 *   （此前无任何类型同时带两者）。gateActivated 的 allow 分支对 gatePolicy.exempt（Set）调 `.includes`
 *   → TypeError「exempt.includes is not a function」→ evaluateFactorPreBuy 整段抛异常 → service
 *   `catch` 打 WARN「因子门异常（fail-open 放行）」返回 status:'error' → 决策核视同放行。
 *   T282 / T283 / T285 三次 unfired 69 票集合回测：因子门异常 105 / 105 / 72 条——unfired 信号的
 *   **全部** FP 臂（不只新加的两条）在这三次跑批里都没工作；rise_leg_absent / crowd_buy_in「零拦截」。
 * 事故的另一半（语义缺口）：引擎对任何 fp 模式都传 armAllow，而 filterArmsByClass 的 allow 分支
 *   =「只留 allow 内臂码」——全臂链类型一旦带激活清单，即便不崩，常规臂链也会被整条替换。
 *
 * 修复：① gateActivated 把 exempt 归一化为数组；② 新 opts.armAdd（叠加式：常规臂链照常 + policy
 *   显式激活的显式激活臂命中码并入有效拦截集，差集仍可撤）；③ 引擎按 fp 模式分派——skip → armAllow
 *   （替换式，steady/弱庄 不变）、其余 → armAdd。
 *
 * 覆盖：
 *   A. 事故现场反证（原崩溃调用形状不再抛 / gateActivated 直调 / 源码锁）
 *   B. 叠加式语义（unfired 现行形状）
 *   C. 既有三种形状零变化（替换式 / 全臂链+exempt / 纯全臂链）
 *   D. 全类型 policy 防线（任何注册表形状都不得抛）+ 引擎分派源码锁
 *   E. 结构锁（无混合门）+ 版本
 *   F. T289 spike_end_entry 买点是上涨腿的最后一跳（判据真值表 / 激活面=仅 unfired〔PT112〕：unfired 现行形状拦、steady·弱庄 与其余类型只展示 / 叠加式·替换式语义 / 差集可撤 / 结构锁 / 夹具=注册表对锁）
 *
 * 用法：node scripts/_test_fp_arm_add_mix.cjs
 */
'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const PTR = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));

let passed = 0, failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}

// ── 夹具──
/** 干净盘（常规臂全不命中；nearTail10BuyN:3 = 尾段有买单，PVP 不命中） */
const clean = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: { activity: { nearTail10BuyN: 3 } }, cheatDerived: {} });
/** 常规臂 PVP 命中（像样买方缺席） */
const pvpHit = () => ({ ticks: [{ dt: 400 }], wallets: [], buyDerived: {}, cheatDerived: {} });
/** CD400 常规臂命中（贴锚砸块零承接） */
const cd400Hit = () => Object.assign(clean(), { cheatDerived: { nearDumpQualBlocks: 1, nearDumpMinAbsorbBnb: 0.01 } });

const RISE = { riseLegSec: 0, fallLegSec: 15 };       // FP60 买点正在下跌腿 命中
const RISE_NO = { riseLegSec: 30, fallLegSec: 0 };    // 不命中
const CROWD = { crowdWallets30s: 15 };                // FP59 买前涌入钱包过多 命中
const WASH = { buyCountRatioPct: 81.6, washWalletCount: 6 }; // FP49 对倒钱包簇 命中
const TAIL = { riseLegSec: 30, riseLegAmplPct: 14, riseLegTailJumpSharePct: 60 }; // FP62 买点是上涨腿的最后一跳 命中（相机 / MOYNOK 形状）

const UNFIRED = { armExempt: ['act_low'], armAdd: ['crowd_buy_in', 'rise_leg_absent', 'spike_end_entry'] }; // unfired 现行形状（PT112；与注册表对锁见 F9）
const UNFIRED_PRE_T289 = { armExempt: ['act_low'], armAdd: ['crowd_buy_in', 'rise_leg_absent'] }; // unfired 激活前形状（PT111 及更早；对拍的对照臂）
const row = (r, id) => { const g = r.gates.find((x) => x.id === id); assert.ok(g, `缺门行 ${id}`); return g; };
const triple = (r, id) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const inv = (r) => r.pass === !r.gates.some((g) => g.blocked);
    /** 复刻引擎统一门层的 opts 分派（AbstractTradingEngine._gateLayerEvaluate） */
const engineOpts = (policy) => {
    const a = GL.resolveGateActivation(policy);
    return {
        ...(a.fp === 'cheatOnly' ? { armClass: 'cheat' } : {}),
        ...(a.fp !== 'skip' && a.fpExempt.length ? { armExempt: a.fpExempt } : {}),
        ...(a.fp === 'skip' && a.fpActiveArms.length ? { armAllow: a.fpActiveArms } : {}),
        ...(a.fp !== 'skip' && a.fpActiveArms.length ? { armAdd: a.fpActiveArms } : {}),
    };
};

console.log('A. 事故现场反证（T286：臂差集 ∧ 显式激活臂集同类型 → exempt.includes is not a function）');
{
    check('A1 ★★ gateActivated 直调（Set 差集 + allow）：返回布尔、不抛——修复前此处抛 TypeError',
        () => {
            assert.strictEqual(FP.gateActivated('rise_leg_absent', null, new Set(['act_low']), ['crowd_buy_in', 'rise_leg_absent']), true);
            assert.strictEqual(FP.gateActivated('rise_leg_absent', null, new Set(['rise_leg_absent']), ['crowd_buy_in', 'rise_leg_absent']), false, '差集撤掉激活臂');
            assert.strictEqual(FP.gateActivated('rise_leg_absent', null, new Set(['act_low']), null), false, '无 allow/add=不激活');
            assert.strictEqual(FP.gateActivated('pvp', null, new Set(['act_low']), null), true, '常规门不受影响');
        });
    check('A2 ★★ evaluateFactorPreBuy 原崩溃调用形状（armExempt + armAllow 同传）：不抛、产出完整判定——修复前抛「exempt.includes is not a function」被 service fail-open 放行',
        () => {
            const r = FP.evaluateFactorPreBuy(clean(), { armExempt: ['act_low'], armAllow: ['crowd_buy_in', 'rise_leg_absent'], trendFactors: RISE });
            assert.strictEqual(typeof r.pass, 'boolean');
            assert.ok(Array.isArray(r.gates) && r.gates.length > 40, `门行数 ${r.gates && r.gates.length}`);
            assert.ok(!/is not a function/.test(String(r.reason)), String(r.reason));
            assert.deepStrictEqual([r.pass, r.reason, ...triple(r, 'rise_leg_absent')], [false, 'rise_leg_absent', true, true, true]);
        });
    check('A3 ★ service fail-open 的触发条件已消除：unfired 现行形状下 rise_leg_absent 命中 → pass=false（此前恒放行）',
        () => {
            const r = FP.evaluateFactorPreBuy(clean(), { ...UNFIRED, trendFactors: RISE });
            assert.deepStrictEqual([r.pass, r.reason, r.arms], [false, 'rise_leg_absent', ['rise_leg_absent']]);
            assert.ok(inv(r));
        });
    check('A4 源码锁：gateActivated 把 exempt 归一化为数组、allow 分支不再对原参调 .includes',
        () => {
            const src = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
            const i = src.indexOf('function gateActivated(');
            const body = src.slice(i, src.indexOf('\nfunction ', i + 1));
            assert.ok(/const ex = Array\.isArray\(exempt\) \? exempt : \(exempt \? \[\.\.\.exempt\] : \[\]\);/.test(body), '缺归一化行');
            assert.ok(/if \(allow\) return codes\.some\(\(c\) => allow\.includes\(c\) && !ex\.includes\(c\)\);/.test(body), 'allow 分支须用归一化后的 ex');
            assert.ok(!/exempt\.includes\(/.test(body), '不得对原参 exempt 调 includes');
        });
}

console.log('B. 叠加式显式激活（opts.armAdd：全臂链类型 + factorCheckArmActivate——unfired 现行形状）');
{
    check('B1 rise_leg_absent 命中、无常规臂命中 → 拦（reason=rise_leg_absent，三元组全真）',
        () => {
            const r = FP.evaluateFactorPreBuy(clean(), { ...UNFIRED, trendFactors: RISE });
            assert.deepStrictEqual([r.pass, r.reason, ...triple(r, 'rise_leg_absent')], [false, 'rise_leg_absent', true, true, true]);
            assert.ok(r.rawHits.includes('rise_leg_absent'));
        });
    check('B2 crowd_buy_in 命中 → 拦（reason=crowd_buy_in）', () => {
        const r = FP.evaluateFactorPreBuy(clean(), { ...UNFIRED, trendFactors: CROWD });
        assert.deepStrictEqual([r.pass, r.reason, ...triple(r, 'crowd_buy_in')], [false, 'crowd_buy_in', true, true, true]);
    });
    check('B3 显式激活臂不命中 → 照常放行；门行 activated=true（本类型已激活，诚实显示可拦）', () => {
        const r = FP.evaluateFactorPreBuy(clean(), { ...UNFIRED, trendFactors: RISE_NO });
        assert.deepStrictEqual([r.pass, r.reason, ...triple(r, 'rise_leg_absent'), ...triple(r, 'crowd_buy_in')],
            [true, null, false, true, false, false, true, false]);
    });
    check('B4 ★★ 常规臂链不被替换：PVP 命中 + armAdd 在场 → 仍拦（reason=pvp_no_big_participation）——事故另一半（替换式下常规臂全被丢弃）',
        () => {
            const r = FP.evaluateFactorPreBuy(pvpHit(), { ...UNFIRED, trendFactors: RISE_NO });
            assert.deepStrictEqual([r.pass, r.reason, ...triple(r, 'pvp')], [false, 'pvp_no_big_participation', true, true, true]);
            assert.ok(!r.arms.includes('rise_leg_absent'), '未命中的显式激活臂不进有效拦截集');
        });
    check('B5 PVP 命中 + rise_leg_absent 命中：常规族优先领拒因，两门行皆 blocked（都在有效拦截集）', () => {
        const r = FP.evaluateFactorPreBuy(pvpHit(), { ...UNFIRED, trendFactors: RISE });
        assert.deepStrictEqual([r.pass, r.reason], [false, 'pvp_no_big_participation']);
        assert.deepStrictEqual([...triple(r, 'pvp'), ...triple(r, 'rise_leg_absent')], [true, true, true, true, true, true]);
        assert.ok(r.arms.includes('rise_leg_absent') && r.rawHits.includes('rise_leg_absent'));
        assert.ok(inv(r));
    });
    check('B6 CD400 命中 + rise_leg_absent 命中：臂链内常规臂在前领拒因', () => {
        const r = FP.evaluateFactorPreBuy(cd400Hit(), { ...UNFIRED, trendFactors: RISE });
        assert.deepStrictEqual([r.pass, r.reason, r.arms[0], r.arms[1]], [false, 'cd400_dump_no_absorption', 'cd400_dump_no_absorption', 'rise_leg_absent']);
        assert.deepStrictEqual(triple(r, 'rise_leg_absent'), [true, true, true]);
    });
    check('B7 ★ 未列=不激活：armAdd 只列 crowd_buy_in，rise_leg_absent 命中也不拦', () => {
        const r = FP.evaluateFactorPreBuy(clean(), { armExempt: ['act_low'], armAdd: ['crowd_buy_in'], trendFactors: RISE });
        assert.deepStrictEqual([r.pass, r.reason, ...triple(r, 'rise_leg_absent')], [true, null, true, false, false]);
    });
    check('B8 ★ 差集仍可撤：armExempt 撤掉 rise_leg_absent → 不激活不拦', () => {
        const r = FP.evaluateFactorPreBuy(clean(), { armExempt: ['act_low', 'rise_leg_absent'], armAdd: ['crowd_buy_in', 'rise_leg_absent'], trendFactors: RISE });
        assert.deepStrictEqual([r.pass, r.reason, ...triple(r, 'rise_leg_absent')], [true, null, true, false, false]);
    });
    check('B9 其它显式激活臂同款：对倒钱包簇在 armAdd 内 → 拦；不在 → 只展示', () => {
        const on = FP.evaluateFactorPreBuy(clean(), { armExempt: ['act_low'], armAdd: ['crowd_buy_in', 'wash_wallet_cluster'], trendFactors: WASH });
        const off = FP.evaluateFactorPreBuy(clean(), { ...UNFIRED, trendFactors: WASH });
        assert.deepStrictEqual([on.pass, on.reason, ...triple(on, 'wash_wallet')], [false, 'wash_wallet_cluster', true, true, true]);
        assert.deepStrictEqual([off.pass, off.reason, ...triple(off, 'wash_wallet')], [true, null, true, false, false]);
    });
    check('B10 act_low 差集在叠加式下照常生效（本类型既有豁免不被破坏）', () => {
        // filterArmsByClass 直调：actLevel=low 被差集撤 → 让位给后续臂
        const parts = { arms: [], pvpReason: null, actLevel: 'low', tailReason: null, famousReason: null };
        const r = FP.filterArmsByClass(parts, null, ['act_low'], null, ['crowd_buy_in', 'rise_leg_absent']);
        assert.deepStrictEqual([r.arms, r.reason], [[], null]);
    });
    check('B11 cheatOnly + 叠加式：作弊类臂照常 + 显式激活臂并入', () => {
        const parts = { arms: ['cd400_dump_no_absorption', 'rise_leg_absent'], pvpReason: null, actLevel: null, tailReason: null, famousReason: null };
        assert.deepStrictEqual(FP.filterArmsByClass(parts, 'cheat', [], null, ['rise_leg_absent']), { arms: ['cd400_dump_no_absorption', 'rise_leg_absent'], reason: 'cd400_dump_no_absorption' });
        assert.deepStrictEqual(FP.filterArmsByClass(parts, 'cheat', [], null, null), { arms: ['cd400_dump_no_absorption'], reason: 'cd400_dump_no_absorption' });
        const r = FP.evaluateFactorPreBuy(clean(), { armClass: 'cheat', armAdd: ['rise_leg_absent'], trendFactors: RISE });
        assert.deepStrictEqual([r.pass, r.reason], [false, 'rise_leg_absent']);
    });
    check('B12 armAllow 与 armAdd 同传：替换式优先（armAdd 被忽略），结果与只传 armAllow 逐位相同', () => {
        const a = FP.evaluateFactorPreBuy(pvpHit(), { armAllow: ['rise_leg_absent'], trendFactors: RISE });
        const b = FP.evaluateFactorPreBuy(pvpHit(), { armAllow: ['rise_leg_absent'], armAdd: ['rise_leg_absent'], trendFactors: RISE });
        assert.deepStrictEqual([a.pass, a.reason, a.arms], [b.pass, b.reason, b.arms]);
        assert.deepStrictEqual([b.pass, b.reason], [false, 'rise_leg_absent']);
    });
}

console.log('C. 既有三种形状零变化');
{
    check('C1 替换式（skip+armed：steady/弱庄）：只拦 allow 内臂码，常规臂让位', () => {
        const r = FP.evaluateFactorPreBuy(pvpHit(), { armAllow: ['crowd_buy_in', 'rise_leg_absent'], trendFactors: RISE_NO });
        assert.deepStrictEqual([r.pass, r.reason, ...triple(r, 'pvp')], [true, null, true, false, false]);
        const r2 = FP.evaluateFactorPreBuy(pvpHit(), { armAllow: ['crowd_buy_in', 'rise_leg_absent'], trendFactors: RISE });
        assert.deepStrictEqual([r2.pass, r2.reason, ...triple(r2, 'pvp'), ...triple(r2, 'rise_leg_absent')], [false, 'rise_leg_absent', true, false, false, true, true, true]);
    });
    check('C2 全臂链 + 差集（冷寂坑/独舞形状）：常规臂照拦，未列激活的显式激活臂恒不激活', () => {
        const r = FP.evaluateFactorPreBuy(pvpHit(), { armExempt: ['act_low', 'holder_trend_loss'], trendFactors: RISE });
        assert.deepStrictEqual([r.pass, r.reason, ...triple(r, 'rise_leg_absent'), ...triple(r, 'crowd_buy_in')],
            [false, 'pvp_no_big_participation', true, false, false, false, false, false]);
        const r2 = FP.evaluateFactorPreBuy(clean(), { armExempt: ['act_low'], trendFactors: RISE });
        assert.deepStrictEqual([r2.pass, r2.reason], [true, null]);
    });
    check('C3 纯全臂链（无 policy）：显式激活臂命中只展示不拦', () => {
        const r = FP.evaluateFactorPreBuy(clean(), { trendFactors: { ...RISE, ...CROWD, ...WASH } });
        assert.deepStrictEqual([r.pass, r.reason, r.arms.length], [true, null, 0]);
        assert.deepStrictEqual([...triple(r, 'rise_leg_absent'), ...triple(r, 'crowd_buy_in'), ...triple(r, 'wash_wallet')],
            [true, false, false, true, false, false, true, false, false]);
    });
    check('C4 ★ 叠加式关闭时（不传 armAdd）结果与修复前逐位相同：同输入三种调用的判定与门行三元组全等', () => {
        for (const snap of [clean(), pvpHit(), cd400Hit()]) {
            for (const tf of [RISE, RISE_NO, CROWD, WASH, undefined]) {
                for (const opts of [{}, { armExempt: ['act_low'] }, { armClass: 'cheat' }, { armAllow: ['crowd_buy_in'] }]) {
                    const r = FP.evaluateFactorPreBuy(snap, { ...opts, ...(tf ? { trendFactors: tf } : {}) });
                    assert.strictEqual(typeof r.pass, 'boolean');
                    assert.ok(inv(r), `不变式破坏 ${JSON.stringify(opts)} ${JSON.stringify(tf)}`);
                }
            }
        }
    });
}

console.log('D. 全类型 policy 防线 + 引擎分派源码锁');
{
    check('D1 ★★ 全类型 policy 防线：注册表每个类型 × 三种盘面 × 六组显式激活臂命中 → 引擎分派形状下评估不抛、产出布尔判定、不变式成立',
        () => {
            for (const t of PTR.POINT_TYPES) {
                for (const snap of [clean(), pvpHit(), cd400Hit()]) {
                    for (const tf of [RISE, CROWD, WASH, { ...RISE, ...CROWD, ...WASH }, TAIL, { ...RISE, ...CROWD, ...TAIL }]) {
                        const r = FP.evaluateFactorPreBuy(snap, { ...engineOpts(t.policy || {}), trendFactors: tf });
                        assert.strictEqual(typeof r.pass, 'boolean', `${t.id} 判定非布尔`);
                        assert.ok(!/is not a function/.test(String(r.reason)), `${t.id} reason=${r.reason}`);
                        assert.ok(inv(r), `${t.id} 不变式破坏`);
                    }
                }
            }
        });
    check('D2 ★★ 防线抓得住事故：任何类型同时带差集+激活时，policy 键全量直传（最坏调用形状）也不抛', () => {
        for (const t of PTR.POINT_TYPES) {
            const p = t.policy || {};
            const worst = { ...(p.factorCheckArms === 'cheatOnly' ? { armClass: 'cheat' } : {}),
                armExempt: p.factorCheckArmExempt || [], armAllow: p.factorCheckArmActivate || null, armAdd: p.factorCheckArmActivate || null };
            const r = FP.evaluateFactorPreBuy(clean(), { ...worst, trendFactors: { ...RISE, ...CROWD, ...WASH } });
            assert.strictEqual(typeof r.pass, 'boolean', `${t.id}`);
        }
        // 事故形状本身：unfired 的两个键同在
        const u = PTR.POINT_TYPES.find((t) => t.id === 'unfired_low_activity').policy;
        assert.ok(Array.isArray(u.factorCheckArmExempt) && Array.isArray(u.factorCheckArmActivate), 'unfired 应同时带两键');
    });
    check('D3 unfired 现行 policy：rise_leg_absent 为唯一激活方；steady/弱庄 不激活', () => {
        const act = PTR.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes('rise_leg_absent')).map((t) => t.id);
        assert.deepStrictEqual(act, ['unfired_low_activity']);
    });
    check('D4 引擎分派源码锁：skip → armAllow（替换式）、非 skip → armAdd（叠加式）；无条件透传 armAllow 的旧写法不得复活', () => {
        const src = fs.readFileSync(path.join(ROOT, 'src', 'trading-engine', 'core', 'AbstractTradingEngine.js'), 'utf8');
        assert.ok(src.includes("...(activation.fp === 'skip' && activation.fpActiveArms.length ? { armAllow: activation.fpActiveArms } : {}),"), '缺 skip→armAllow');
        assert.ok(src.includes("...(activation.fp !== 'skip' && activation.fpActiveArms.length ? { armAdd: activation.fpActiveArms } : {}),"), '缺 非skip→armAdd');
        assert.ok(!/\.\.\.\(activation\.fpActiveArms\.length \? \{ armAllow: activation\.fpActiveArms \} : \{\}\)/.test(src), '旧的无条件 armAllow 透传仍在');
        const svc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'BuyPointCheckService.js'), 'utf8');
        assert.ok(svc.includes("{ armAdd: opts.armAdd }"), 'service 未透传 armAdd');
    });
    check('D5 Jev 代/混代四挂点原门链逐字未动（不传 armAllow / armAdd——回滚基线）', () => {
        const src = fs.readFileSync(path.join(ROOT, 'src', 'trading-engine', 'core', 'AbstractTradingEngine.js'), 'utf8');
        const i = src.indexOf('svc.evaluateFactorPreBuy(tokenAddress, meta, {');
        const seg = src.slice(i, src.indexOf('const _fp4Dt', i));
        assert.ok(!/armAllow|armAdd/.test(seg), '四挂点原门链不得接入叠加式/替换式');
    });
}

console.log('E. 结构锁 + 版本');
{
    check('E1 无混合门：每个门的臂码要么全是显式激活臂、要么全不是（混合门下 gateActivated 只按常规码判激活）', () => {
        for (const [id, codes] of Object.entries(FP.GATE_ARM_CODES)) {
            const n = codes.filter((c) => FP.ACTIVATION_ONLY_ARM_CODES.has(c)).length;
            assert.ok(n === 0 || n === codes.length, `混合门 ${id}: ${codes.join(',')}`);
        }
    });
    check('E2 显式激活臂集含现行七臂；FP 版本 FP62', () => {
        for (const c of ['wash_wallet_cluster', 'split_buy_mid', 'gap_split_shape', 'late_reheat', 'crowd_buy_in', 'rise_leg_absent']) assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(c), c);
        assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP62');
    });
}

console.log('F. T289 spike_end_entry 买点是上涨腿的最后一跳（FP62，2026-12-02 用户「『腿的涨幅有一半以上发生在买入前最后 3 秒』这就是我的涨幅不平衡的问题」；同日裁定「1. 激活； 2. 持续上涨臂 不在这里改，先不用动」→ PT112 仅 unfired 激活〔叠加式〕）');
{
    const SPIKE = TAIL; // 命中（相机 / MOYNOK 形状）
    const SPIKE_NO = { riseLegSec: 30, riseLegAmplPct: 14, riseLegTailJumpSharePct: 49 };
    check('F1 判据真值表：线=50；恰线命中；49.99 / 0 不命中；null / undefined / NaN / 字符串 / Infinity → 不命中且值如实 null（因子表缺席 fail-open）', () => {
        assert.strictEqual(FP.SPIKE_END_ENTRY_MIN_SHARE_PCT, 50);
        const h = (v) => FP.armSpikeEndEntry({ riseLegTailJumpSharePct: v });
        assert.deepStrictEqual([h(50).hit, h(100).hit, h(49.99).hit, h(0).hit], [true, true, false, false]);
        assert.strictEqual(h(67.55).tailSharePct, 67.55);
        for (const v of [null, undefined, NaN, '60', Infinity]) { assert.strictEqual(h(v).hit, false, String(v)); assert.strictEqual(h(v).tailSharePct, null, String(v)); }
        assert.strictEqual(FP.armSpikeEndEntry(null).hit, false, '因子表缺席');
    });
    check('F2 ★激活面=仅 unfired（用户裁定「1. 激活； 2. 持续上涨臂 不在这里改」）：注册表激活方恰为 unfired_low_activity；全臂链（无 policy）与 unfired 激活前形状仍只展示——门行 hit=true / activated=false / blocked=false（其余类型主行为不变）', () => {
        const act = PTR.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes('spike_end_entry')).map((t) => t.id);
        assert.deepStrictEqual(act, ['unfired_low_activity'], '激活方必须恰为 unfired');
        const a = FP.evaluateFactorPreBuy(clean(), { trendFactors: SPIKE });
        assert.deepStrictEqual([a.pass, a.reason, ...triple(a, 'spike_end_entry')], [true, null, true, false, false]);
        assert.ok(a.rawHits.includes('spike_end_entry'), '原始命中码留痕（研究用）');
        assert.deepStrictEqual(a.arms, [], '不进有效拦截集');
        const u = FP.evaluateFactorPreBuy(clean(), { ...UNFIRED_PRE_T289, trendFactors: SPIKE });
        assert.deepStrictEqual([u.pass, ...triple(u, 'spike_end_entry')], [true, true, false, false]);
    });
    check('F2b ★★ unfired 现行形状（注册表 PT112 policy 经引擎分派）命中 → 拦：reason=spike_end_entry、三元组全真、不变式成立（事故现场反证：把注册表里的激活撤掉=本条失败）；49.99 不拦；键缺席不拦', () => {
        const o = engineOpts(PTR.POINT_TYPES.find((t) => t.id === 'unfired_low_activity').policy);
        assert.deepStrictEqual(o, UNFIRED, '引擎分派形状 ≠ 夹具 UNFIRED');
        const r = FP.evaluateFactorPreBuy(clean(), { ...o, trendFactors: SPIKE });
        assert.deepStrictEqual([r.pass, r.reason, ...triple(r, 'spike_end_entry')], [false, 'spike_end_entry', true, true, true]);
        assert.deepStrictEqual(r.arms, ['spike_end_entry']);
        assert.ok(inv(r));
        const n = FP.evaluateFactorPreBuy(clean(), { ...o, trendFactors: SPIKE_NO });
        assert.deepStrictEqual([n.pass, ...triple(n, 'spike_end_entry')], [true, false, true, false]);
        // 键缺席（无腿 / 腿无涨幅 / 快照没带键）=无证据不拦
        const z = FP.evaluateFactorPreBuy(clean(), { ...o, trendFactors: {} });
        assert.deepStrictEqual([z.pass, ...triple(z, 'spike_end_entry')], [true, false, true, false]);
    });
    check('F2c ★★ 持续上涨臂 / 弱庄臂不激活（用户裁定「持续上涨臂 不在这里改，先不用动」）：两类型 allow 清单不含本臂 → 命中也放行；逐类型扫描——命中时拦的只有 unfired', () => {
        for (const id of ['steady_trend_climb', 'suspected_weak_zhuang']) {
            const p = PTR.POINT_TYPES.find((t) => t.id === id).policy;
            assert.ok(!p.factorCheckArmActivate.includes('spike_end_entry'), `${id} 不得激活 spike_end_entry`);
            assert.deepStrictEqual(p.factorCheckArmActivate, ['wash_wallet_cluster', 'fam_holding_thin', 'fam_holding_dumping', 'holder_trend_loss', 'bundle_extreme', 'split_buy_mid', 'gap_split_shape', 'late_reheat', 'crowd_buy_in'], `${id} allow 清单须与 PT111 逐字相同`);
            const r = FP.evaluateFactorPreBuy(clean(), { ...engineOpts(p), trendFactors: SPIKE });
            assert.deepStrictEqual([r.pass, r.reason, ...triple(r, 'spike_end_entry')], [true, null, true, false, false], id);
        }
        const blockers = [];
        for (const t of PTR.POINT_TYPES) {
            const r = FP.evaluateFactorPreBuy(clean(), { ...engineOpts(t.policy || {}), trendFactors: SPIKE });
            if (r.gates.some((g) => g.blocked)) blockers.push(t.id);
            assert.ok(inv(r), `${t.id} 不变式破坏`);
        }
        assert.deepStrictEqual(blockers, ['unfired_low_activity']);
    });
    check('F3 叠加式语义（显式写全：unfired 差集 + armAdd 含 spike_end_entry）→ 拦：reason=spike_end_entry、三元组全真、不变式成立；49 不拦', () => {
        const r = FP.evaluateFactorPreBuy(clean(), { armExempt: ['act_low'], armAdd: ['crowd_buy_in', 'rise_leg_absent', 'spike_end_entry'], trendFactors: SPIKE });
        assert.deepStrictEqual([r.pass, r.reason, ...triple(r, 'spike_end_entry')], [false, 'spike_end_entry', true, true, true]);
        assert.deepStrictEqual(r.arms, ['spike_end_entry']);
        assert.ok(inv(r));
        const n = FP.evaluateFactorPreBuy(clean(), { armExempt: ['act_low'], armAdd: ['crowd_buy_in', 'rise_leg_absent', 'spike_end_entry'], trendFactors: SPIKE_NO });
        assert.deepStrictEqual([n.pass, ...triple(n, 'spike_end_entry')], [true, false, true, false]);
    });
    check('F4 替换式激活（armAllow）→ 拦；与 rise_leg_absent 同命中 → 链序 rise_leg_absent 领拒因、两门行皆 blocked', () => {
        const r = FP.evaluateFactorPreBuy(clean(), { armAllow: ['spike_end_entry'], trendFactors: SPIKE });
        assert.deepStrictEqual([r.pass, r.reason], [false, 'spike_end_entry']);
        const both = FP.evaluateFactorPreBuy(clean(), { armExempt: ['act_low'], armAdd: ['rise_leg_absent', 'spike_end_entry'], trendFactors: { ...RISE, riseLegTailJumpSharePct: 60 } });
        assert.deepStrictEqual([both.pass, both.reason], [false, 'rise_leg_absent']);
        assert.deepStrictEqual([...triple(both, 'rise_leg_absent'), ...triple(both, 'spike_end_entry')], [true, true, true, true, true, true]);
    });
    check('F5 差集仍可撤 / 无激活清单不拦：armExempt 撤掉 spike_end_entry → 命中也不拦；gateActivated 无 allow/add → false', () => {
        const r = FP.evaluateFactorPreBuy(clean(), { armExempt: ['act_low', 'spike_end_entry'], armAdd: ['spike_end_entry'], trendFactors: SPIKE });
        assert.deepStrictEqual([r.pass, r.reason, ...triple(r, 'spike_end_entry')], [true, null, true, false, false]);
        assert.strictEqual(FP.gateActivated('spike_end_entry', null, new Set(['act_low']), null), false, '无 allow/add=不激活');
        assert.strictEqual(FP.gateActivated('spike_end_entry', null, new Set(['act_low']), ['crowd_buy_in']), false, '激活清单未列=不激活');
        assert.strictEqual(FP.gateActivated('spike_end_entry', null, new Set(['act_low']), ['crowd_buy_in', 'spike_end_entry']), true, '叠加式激活');
    });
    check('F6 结构锁：显式激活臂集 / 门键 / 类别=entry / 信号页镜像 / 门行文案带线值与读数', () => {
        assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has('spike_end_entry'));
        assert.deepStrictEqual(FP.GATE_ARM_CODES.spike_end_entry, ['spike_end_entry']);
        assert.strictEqual(FP.factorGateCategory('spike_end_entry'), 'entry');
        const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
        assert.ok(/\n\s*spike_end_entry: 'entry',/.test(js), '信号页镜像缺 spike_end_entry');
        const g = row(FP.evaluateFactorPreBuy(clean(), { trendFactors: SPIKE }), 'spike_end_entry');
        assert.ok(g.label.includes('买点是上涨腿的最后一跳') && g.line.includes('riseLegTailJumpSharePct>=50') && String(g.value).includes('60') && g.category === 'entry', JSON.stringify(g).slice(0, 240));
        const g0 = row(FP.evaluateFactorPreBuy(clean(), { trendFactors: {} }), 'spike_end_entry');
        assert.deepStrictEqual([g0.hit, g0.blocked], [false, false], '键缺席 → 不命中不拦');
    });
    check('F7 ★与「整条腿是不是一笔拉起来」不是一回事：riseConcentrationPct=100（单桶拉起）但末 3 秒占比 0（腿头一跳后走稳再买）→ 激活也不命中；反之占比 100 但集中度低 → 命中', () => {
        const a = FP.evaluateFactorPreBuy(clean(), { armAdd: ['spike_end_entry'], trendFactors: { riseLegSec: 120, riseLegAmplPct: 12, riseConcentrationPct: 100, riseLegTailJumpSharePct: 0 } });
        assert.deepStrictEqual([a.pass, ...triple(a, 'spike_end_entry')], [true, false, true, false]);
        const b = FP.evaluateFactorPreBuy(clean(), { armAdd: ['spike_end_entry'], trendFactors: { riseLegSec: 20, riseLegAmplPct: 12, riseConcentrationPct: 30, riseLegTailJumpSharePct: 100 } });
        assert.deepStrictEqual([b.pass, b.reason, ...triple(b, 'spike_end_entry')], [false, 'spike_end_entry', true, true, true]);
    });
    check('F8 版本与源码锁：注册表 PT112；unfired policy 全文；版本注记含 T289；注册表源码里激活串只出现一次（steady / 弱庄 的替换式清单一字未动）', () => {
        assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT112');
        assert.deepStrictEqual(PTR.POINT_TYPES.find((t) => t.id === 'unfired_low_activity').policy,
            { factorCheckArmExempt: ['act_low'], factorCheckArmActivate: ['crowd_buy_in', 'rise_leg_absent', 'spike_end_entry'] });
        const src = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
        assert.ok(/\/\/ PT112=T289 上涨腿「涨幅不平衡」：unfired 激活 FP62 spike_end_entry/.test(src), '缺 PT112 版本注记');
        const n = (src.match(/'spike_end_entry'/g) || []).length;
        assert.strictEqual(n, 1, `注册表源码里 'spike_end_entry' 应恰出现 1 次（实际 ${n}）`);
    });
    check('F9 夹具=注册表对锁：B 段用的 UNFIRED 与引擎对 unfired 注册表 policy 的分派形状逐键相同', () => {
        const o = engineOpts(PTR.POINT_TYPES.find((t) => t.id === 'unfired_low_activity').policy);
        assert.deepStrictEqual(o, UNFIRED);
        assert.deepStrictEqual(Object.keys(o).sort(), ['armAdd', 'armExempt']);
    });
}

console.log(`\nT286 因子门差集×激活同类型修复+叠加式显式激活 & T289 买点最后一跳臂单测：${passed} 通过，${failed} 失败`);
process.exit(failed ? 1 : 0);
