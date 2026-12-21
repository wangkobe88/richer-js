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
 *   H. T293 最后一分钟涌入的买单大多是超小额臂 tiny_buy_crowd（判据真值表 / 激活面=steady+弱庄〔PT114〕：
 *      steady·弱庄 现行形状拦、其余类型只展示 / 与 crowd_buy_in 及 T292 两臂同命中的链序 / 替换式·叠加式·差集可撤 / 结构锁 / 案源帧回归 / 版本与源码锁）
 *   G. T292 持续上涨「高而短的上涨腿」两条显式激活臂 rise_leg_too_short / rise_leg_start_high（判据真值表 / 激活面=steady+弱庄〔PT113〕：
 *      steady·弱庄 现行形状拦、其余类型只展示 / 两臂同命中的链序 / 与 rise_leg_absent 的区别 / 替换式·叠加式·差集可撤 / 结构锁 / 案源帧回归 / 版本与源码锁）
 *
 * 用法：node test/_test_fp_arm_add_mix.cjs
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
    check('E2 显式激活臂集含现行十二臂；FP 版本（T304 起钉 FP67）', () => {
        for (const c of ['wash_wallet_cluster', 'split_buy_mid', 'gap_split_shape', 'late_reheat', 'crowd_buy_in', 'rise_leg_absent', 'spike_end_entry', 'rise_leg_too_short', 'rise_leg_start_high', 'tiny_buy_crowd', 'dust_padded_crowd', 'launch_bundle_dom', 'dev_unwound']) assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(c), c);
        assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP144');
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
    check('F2c ★★ 持续上涨臂 / 弱庄臂 / 聪明钱持续上涨臂不激活（用户裁定「持续上涨臂 不在这里改，先不用动」；T305 起 steady 家族三类型）：三类型 allow 清单不含本臂 → 命中也放行；逐类型扫描——命中时拦的只有 unfired', () => {
        for (const id of ['steady_trend_climb', 'suspected_weak_zhuang', 'smart_money_trend_climb']) {
            const p = PTR.POINT_TYPES.find((t) => t.id === id).policy;
            assert.ok(!p.factorCheckArmActivate.includes('spike_end_entry'), `${id} 不得激活 spike_end_entry`);
            const base = ['wash_wallet_cluster', 'fam_holding_thin', 'fam_holding_dumping', 'holder_trend_loss', 'split_buy_mid', 'gap_split_shape', 'late_reheat', 'crowd_buy_in', 'rise_leg_too_short', 'rise_leg_start_high', 'tiny_buy_crowd', 'dust_padded_crowd', 'launch_bundle_dom', 'dev_unwound', 'mm_holder_stall'];
            assert.deepStrictEqual(p.factorCheckArmActivate, id === 'steady_trend_climb' ? [...base, 'market_newborn_hot'] : base, `${id} allow 清单须与现行一致（PT188：market_newborn_hot 仅 steady）`);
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
    check('F8 版本与源码锁：注册表 PT117；unfired policy 全文；版本注记含 T289；注册表源码里激活串只出现一次（steady / 弱庄 的替换式清单不含本臂）', () => {
        assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT286');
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

console.log('G. T292 持续上涨「高而短的上涨腿」两条显式激活臂（FP63 / PT113，2026-12-02 用户裁定「那就把『腿龄 <30s，不分起点』干掉，以及把腿高度超过 30% 干掉」→ rise_leg_too_short / rise_leg_start_high 仅 steady / 弱庄 激活〔替换式〕）');
{
    const SHORT = { riseLegSec: 24, riseLegAmplPct: 16, riseLegStartVsFirstPct: 5 };    // 腿龄 <30s（起点不高）
    const HIGH = { riseLegSec: 111, riseLegAmplPct: 15, riseLegStartVsFirstPct: 32 };    // 腿起点 >+30%（腿龄足）
    const BOTH = { riseLegSec: 24, riseLegAmplPct: 16, riseLegStartVsFirstPct: 47 };     // 两臂同命中（마찌 形状）
    const LONG = { riseLegSec: 89, riseLegAmplPct: 31, riseLegStartVsFirstPct: 1 };      // 两臂都不命中
    const steadyPolicy = PTR.POINT_TYPES.find((t) => t.id === 'steady_trend_climb').policy;
    const weakPolicy = PTR.POINT_TYPES.find((t) => t.id === 'suspected_weak_zhuang').policy;
    const STEADY = engineOpts(steadyPolicy);
    const UNFIRED_NOW = engineOpts(PTR.POINT_TYPES.find((t) => t.id === 'unfired_low_activity').policy);
    const STEADY_ALLOW = ['wash_wallet_cluster', 'fam_holding_thin', 'fam_holding_dumping', 'holder_trend_loss', 'split_buy_mid', 'gap_split_shape', 'late_reheat', 'crowd_buy_in', 'rise_leg_too_short', 'rise_leg_start_high', 'tiny_buy_crowd', 'dust_padded_crowd', 'launch_bundle_dom', 'dev_unwound', 'mm_holder_stall', 'market_newborn_hot']; // PT152 回退 steady_big_order / steady_low_density 后恢复 15 条
    check('G1 判据真值表：腿龄线=30 严格小于（29.99 / 15 / 0 命中，30 不命中）；起点线=30 严格大于（30.01 / 30.29 命中，30 / 29.96 / 负值不命中）；null / undefined / NaN / 字符串 / Infinity → 不命中且值如实 null（因子表缺席 fail-open）', () => {
        assert.strictEqual(FP.RISE_LEG_TOO_SHORT_SEC, 30);
        assert.strictEqual(FP.RISE_LEG_START_HIGH_PCT, 30);
        const s = (v) => FP.armRiseLegTooShort({ riseLegSec: v });
        assert.deepStrictEqual([s(29.99).hit, s(15).hit, s(0).hit, s(30).hit, s(89).hit], [true, true, true, false, false]);
        assert.strictEqual(s(24.2).riseLegSec, 24.2);
        for (const v of [null, undefined, NaN, '24', Infinity]) { assert.strictEqual(s(v).hit, false, String(v)); assert.strictEqual(s(v).riseLegSec, null, String(v)); }
        assert.strictEqual(FP.armRiseLegTooShort(null).hit, false, '因子表缺席');
        const h = (v) => FP.armRiseLegStartHigh({ riseLegStartVsFirstPct: v });
        assert.deepStrictEqual([h(30.01).hit, h(30.29).hit, h(46.82).hit, h(30).hit, h(29.96).hit, h(-13.63).hit], [true, true, true, false, false, false]);
        assert.strictEqual(h(31.8).startVsFirstPct, 31.8);
        for (const v of [null, undefined, NaN, '32', Infinity]) { assert.strictEqual(h(v).hit, false, String(v)); assert.strictEqual(h(v).startVsFirstPct, null, String(v)); }
        assert.strictEqual(FP.armRiseLegStartHigh(null).hit, false, '因子表缺席');
    });
    check('G2 ★激活面=持续上涨家族 steady + 弱庄 + 聪明钱持续上涨（T305 起注册表激活方恰为这三个——新类型与 steady 共用同一份 policy 常量）；全臂链（无 policy）只展示——hit=true / activated=false / blocked=false', () => {
        for (const code of ['rise_leg_too_short', 'rise_leg_start_high']) {
            const act = PTR.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(code)).map((t) => t.id).sort();
            assert.deepStrictEqual(act, ['smart_money_trend_climb', 'steady_trend_climb', 'suspected_weak_zhuang'], `${code} 激活方必须恰为 steady 家族三个（steady / 弱庄 / 聪明钱持续上涨）`);
        }
        const a = FP.evaluateFactorPreBuy(clean(), { trendFactors: BOTH });
        assert.deepStrictEqual([a.pass, a.reason, ...triple(a, 'rise_leg_too_short'), ...triple(a, 'rise_leg_start_high')], [true, null, true, false, false, true, false, false]);
        assert.ok(a.rawHits.includes('rise_leg_too_short') && a.rawHits.includes('rise_leg_start_high'), '原始命中码留痕（研究用）');
        assert.deepStrictEqual(a.arms, []);
    });
    check('G2b ★★ steady 现行形状（注册表 PT115 policy 经引擎分派）命中 → 拦：腿龄 <30s → reason=rise_leg_too_short；起点 >30% → reason=rise_leg_start_high；三元组全真、不变式成立（事故现场反证：把注册表里的激活撤掉=本条失败）；腿龄足且起点不高 / 键缺席不拦', () => {
        assert.deepStrictEqual(STEADY, { armAllow: STEADY_ALLOW }, '引擎分派形状（替换式 armAllow）');
        const s = FP.evaluateFactorPreBuy(clean(), { ...STEADY, trendFactors: SHORT });
        assert.deepStrictEqual([s.pass, s.reason, ...triple(s, 'rise_leg_too_short')], [false, 'rise_leg_too_short', true, true, true]);
        assert.deepStrictEqual(triple(s, 'rise_leg_start_high'), [false, true, false], '起点臂：已激活但本帧未命中');
        assert.deepStrictEqual(s.arms, ['rise_leg_too_short']);
        assert.ok(inv(s));
        const h = FP.evaluateFactorPreBuy(clean(), { ...STEADY, trendFactors: HIGH });
        assert.deepStrictEqual([h.pass, h.reason, ...triple(h, 'rise_leg_start_high')], [false, 'rise_leg_start_high', true, true, true]);
        assert.deepStrictEqual(triple(h, 'rise_leg_too_short'), [false, true, false]);
        assert.deepStrictEqual(h.arms, ['rise_leg_start_high']);
        assert.ok(inv(h));
        const n = FP.evaluateFactorPreBuy(clean(), { ...STEADY, trendFactors: LONG });
        assert.deepStrictEqual([n.pass, ...triple(n, 'rise_leg_too_short'), ...triple(n, 'rise_leg_start_high')], [true, false, true, false, false, true, false]);
        const z = FP.evaluateFactorPreBuy(clean(), { ...STEADY, trendFactors: {} });
        assert.deepStrictEqual([z.pass, ...triple(z, 'rise_leg_too_short'), ...triple(z, 'rise_leg_start_high')], [true, false, true, false, false, true, false]);
    });
    check('G2c 弱庄 policy = 持续上涨去掉仅持续上涨激活的臂（PT149 起；弱庄=steady 子集形状）→ 同样拦；其判据 launchPullbackN==0 使两臂结构性不命中（三窗 61 张 0 命中）', () => {
        assert.deepStrictEqual(weakPolicy, { ...steadyPolicy, factorCheckArmActivate: STEADY_ALLOW.filter((c) => c !== 'market_newborn_hot') }, '弱庄 policy = 持续上涨去掉仅持续上涨激活的臂（PT149 起）');
        assert.deepStrictEqual(engineOpts(weakPolicy), { armAllow: STEADY_ALLOW.filter((c) => c !== 'market_newborn_hot') });
        const r = FP.evaluateFactorPreBuy(clean(), { ...engineOpts(weakPolicy), trendFactors: SHORT });
        assert.deepStrictEqual([r.pass, r.reason, ...triple(r, 'rise_leg_too_short')], [false, 'rise_leg_too_short', true, true, true]);
        // 弱庄形状帧：发行以来无回调 → 当前腿起点≈首价、腿龄≈票龄（≥60s）→ 两臂都不命中
        const w = FP.evaluateFactorPreBuy(clean(), { ...engineOpts(weakPolicy), trendFactors: { riseLegSec: 128, riseLegStartVsFirstPct: 0.02, launchPullbackN: 0 } });
        assert.deepStrictEqual([w.pass, ...triple(w, 'rise_leg_too_short'), ...triple(w, 'rise_leg_start_high')], [true, false, true, false, false, true, false]);
    });
    check('G3 两臂同命中（起点高且腿短，如 마찌 24.2s / +46.82%）→ 链序 rise_leg_too_short 领拒因（腿龄证据更强）、两门行皆 blocked、arms 两码、不变式成立', () => {
        const r = FP.evaluateFactorPreBuy(clean(), { ...STEADY, trendFactors: BOTH });
        assert.deepStrictEqual([r.pass, r.reason, r.arms], [false, 'rise_leg_too_short', ['rise_leg_too_short', 'rise_leg_start_high']]);
        assert.deepStrictEqual([...triple(r, 'rise_leg_too_short'), ...triple(r, 'rise_leg_start_high')], [true, true, true, true, true, true]);
        assert.ok(inv(r));
    });
    check('G4 ★与 rise_leg_absent（FP60，仅 unfired 激活）的区别：riseLegSec=0 ∧ fallLegSec>0（买点在下跌腿里）在 steady 现行形状下——rise_leg_absent 只展示（未激活），rise_leg_too_short 三元组全真领拒（三窗 4 张 riseLegSec=0 的持续上涨票 0 胜 Σ −0.15 B）；unfired 现行形状下同一帧仍由 rise_leg_absent 领拒、rise_leg_too_short 只展示', () => {
        const r = FP.evaluateFactorPreBuy(clean(), { ...STEADY, trendFactors: RISE });
        assert.deepStrictEqual([r.pass, r.reason, ...triple(r, 'rise_leg_absent'), ...triple(r, 'rise_leg_too_short')], [false, 'rise_leg_too_short', true, false, false, true, true, true]);
        assert.strictEqual(FP.gateActivated('rise_leg_absent', null, new Set(['act_low']), STEADY.armAllow), false, 'steady allow 不含 rise_leg_absent');
        const u = FP.evaluateFactorPreBuy(clean(), { ...UNFIRED_NOW, trendFactors: RISE });
        assert.deepStrictEqual([u.pass, u.reason, ...triple(u, 'rise_leg_too_short')], [false, 'rise_leg_absent', true, false, false]);
    });
    check('G5 ★其余类型不激活（用户裁定只针对持续上涨——含 T305 聪明钱持续上涨子集）：逐类型扫描——腿龄 <30s / 起点 >30% 帧命中时拦的恰为 steady 家族三个（unfired 现行形状下短腿是常态：三窗 23 张 48% 胜 +0.0973 B；信念坑 9 张全是 7 秒腿 78% 胜）', () => {
        for (const tf of [SHORT, HIGH, BOTH]) {
            const blockers = [];
            for (const t of PTR.POINT_TYPES) {
                const r = FP.evaluateFactorPreBuy(clean(), { ...engineOpts(t.policy || {}), trendFactors: tf });
                if (r.gates.some((g) => g.blocked)) blockers.push(t.id);
                assert.ok(inv(r), `${t.id} 不变式破坏`);
            }
            assert.deepStrictEqual(blockers.sort(), ['smart_money_trend_climb', 'steady_trend_climb', 'suspected_weak_zhuang'], JSON.stringify(tf));
        }
        const u = FP.evaluateFactorPreBuy(clean(), { ...UNFIRED_NOW, trendFactors: SHORT });
        assert.deepStrictEqual([u.pass, u.reason, ...triple(u, 'rise_leg_too_short')], [true, null, true, false, false]);
    });
    check('G6 替换式 armAllow / 叠加式 armAdd / 差集可撤：armAllow 只列 rise_leg_start_high → 起点臂拦；全臂链类型 armAdd 含两臂 → 拦；armExempt 撤掉 → 命中也只展示；gateActivated 直调各臂独立', () => {
        const a = FP.evaluateFactorPreBuy(clean(), { armAllow: ['rise_leg_start_high'], trendFactors: BOTH });
        assert.deepStrictEqual([a.pass, a.reason, ...triple(a, 'rise_leg_too_short'), ...triple(a, 'rise_leg_start_high')], [false, 'rise_leg_start_high', true, false, false, true, true, true]);
        const b = FP.evaluateFactorPreBuy(clean(), { armExempt: ['act_low'], armAdd: ['crowd_buy_in', 'rise_leg_too_short', 'rise_leg_start_high'], trendFactors: SHORT });
        assert.deepStrictEqual([b.pass, b.reason, ...triple(b, 'rise_leg_too_short')], [false, 'rise_leg_too_short', true, true, true]);
        const c = FP.evaluateFactorPreBuy(clean(), { armExempt: ['act_low', 'rise_leg_too_short'], armAdd: ['rise_leg_too_short', 'rise_leg_start_high'], trendFactors: SHORT });
        assert.deepStrictEqual([c.pass, c.reason, ...triple(c, 'rise_leg_too_short')], [true, null, true, false, false]);
        const ex = new Set(['act_low']);
        assert.strictEqual(FP.gateActivated('rise_leg_too_short', null, ex, null), false, '无 allow/add=不激活');
        assert.strictEqual(FP.gateActivated('rise_leg_too_short', null, ex, ['crowd_buy_in']), false, '替换式清单未列=不激活');
        assert.strictEqual(FP.gateActivated('rise_leg_too_short', null, ex, ['crowd_buy_in', 'rise_leg_too_short']), true, '替换式激活');
        assert.strictEqual(FP.gateActivated('rise_leg_start_high', null, ex, ['crowd_buy_in', 'rise_leg_too_short']), false, '各臂独立');
        assert.strictEqual(FP.gateActivated('rise_leg_too_short', null, new Set(['rise_leg_too_short']), ['rise_leg_too_short']), false, '差集撤掉激活臂');
    });
    check('G7 结构锁：显式激活臂集 / 门键 / 类别=entry / 信号页镜像 / 门行文案带线值与读数 / 门行顺序（不足 30 秒在起点过高之前）', () => {
        for (const code of ['rise_leg_too_short', 'rise_leg_start_high']) {
            assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(code), code);
            assert.deepStrictEqual(FP.GATE_ARM_CODES[code], [code]);
            assert.strictEqual(FP.factorGateCategory(code), 'entry');
        }
        const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
        assert.ok(/\n\s*rise_leg_too_short: 'entry',/.test(js) && /\n\s*rise_leg_start_high: 'entry',/.test(js), '信号页镜像缺两臂');
        const r = FP.evaluateFactorPreBuy(clean(), { trendFactors: BOTH });
        const gs = row(r, 'rise_leg_too_short'); const gh = row(r, 'rise_leg_start_high');
        assert.ok(gs.label.includes('上涨腿不足 30 秒') && gs.line.includes('riseLegSec<30') && String(gs.value).includes('24') && gs.category === 'entry', JSON.stringify(gs).slice(0, 240));
        assert.ok(gh.label.includes('上涨腿起点过高') && gh.line.includes('riseLegStartVsFirstPct>30') && String(gh.value).includes('47') && gh.category === 'entry', JSON.stringify(gh).slice(0, 240));
        const ids = r.gates.map((g) => g.id);
        assert.ok(ids.indexOf('rise_leg_too_short') < ids.indexOf('rise_leg_start_high'), '门行顺序');
        const g0 = FP.evaluateFactorPreBuy(clean(), { trendFactors: {} });
        assert.deepStrictEqual([row(g0, 'rise_leg_too_short').hit, row(g0, 'rise_leg_start_high').hit, String(row(g0, 'rise_leg_too_short').value), String(row(g0, 'rise_leg_start_high').value)], [false, false, '腿龄-', '腿起点较首价-'], '键缺席 → 不命中、读数如实「-」');
    });
    check('G8 ★案源帧回归（三窗 v88 持续上涨成交票 fire 帧两键转写；steady 现行形状）：腿龄 <30s 27 张 / 起点 >30% 17 张里的代表票——拦谁、不拦谁逐票对账', () => {
        const run = (legSec, svf) => { const r = FP.evaluateFactorPreBuy(clean(), { ...STEADY, trendFactors: { riseLegSec: legSec, riseLegStartVsFirstPct: svf, riseLegAmplPct: 15 } }); return r.pass ? 'pass' : r.reason; };
        // 拦
        assert.strictEqual(run(15.2, 30.29), 'rise_leg_too_short', '重生 0x0c654269…7777（两臂同命中，腿龄领拒）');
        assert.strictEqual(run(24.2, 46.82), 'rise_leg_too_short', '마찌 0x176c64a2…7777');
        assert.strictEqual(run(20.2, 41.33), 'rise_leg_too_short', 'NP 0x68430dc7…7777');
        assert.strictEqual(run(21.2, 37.66), 'rise_leg_too_short', 'Anus 0xb60c21ac…7777');
        assert.strictEqual(run(18.2, 37.39), 'rise_leg_too_short', '빵쏭 0x160328bd…7777');
        assert.strictEqual(run(23.2, 36.07), 'rise_leg_too_short', 'SA 0x14840615…7777');
        assert.strictEqual(run(20.2, 13.47), 'rise_leg_too_short', 'TEMIR 0xf098d388…7777（已知代价 +79.1%）');
        assert.strictEqual(run(111.2, 31.8), 'rise_leg_start_high', '페비콘 0xd73e07b5…7777（已知代价 +205.1%）');
        assert.strictEqual(run(37.2, 31.02), 'rise_leg_start_high', '.ai 0xe63adf2d…7777（已知代价 +60.7%）');
        assert.strictEqual(run(43.2, 39.16), 'rise_leg_start_high', '莫伊诺克 0xcd08a01c…7777');
        assert.strictEqual(run(34.2, 34.46), 'rise_leg_start_high', '中国功夫 0xe5cd2dcb…7777（已知代价 +18.3%）');
        // 不拦
        assert.strictEqual(run(40.2, 19.89), 'pass', 'Moonbix 0xdf4059f6…7777（用户点名的「高而短」案源：40.2s / +19.89% 在 30s 线与 30% 线之外——知情边界，30~45s ∧ +15~20% 档 7 张 3 胜 Σ +0.32 B 不动）');
        assert.strictEqual(run(30.2, -13.63), 'pass', '大脸妹 0xd136aa91…7777（恰在线外 30.2s）');
        assert.strictEqual(run(30.2, -6.71), 'pass', 'Cashless 0xfd571fd6…7777（恰在线外 30.2s）');
        assert.strictEqual(run(57.2, 29.96), 'pass', '宝宝咪 0xb2ada41a…7777（恰在线外 +29.96%）');
        assert.strictEqual(run(38.2, 8.6), 'pass', '김현식 0x16d66818…7777（+558.4% 大赢保留）');
        assert.strictEqual(run(43.2, 15.22), 'pass', '折叠桌 0x9f2b8080…7777（+159.1% 大赢保留）');
    });
    check('G9 版本与源码锁：注册表 PT115；steady / 弱庄 policy 全文且逐字相同；版本注记含 T292（PT113 / FP63；现行 PT115 / FP65=T294）；注册表源码里两臂码各恰出现 2 次（steady + 弱庄）；因子门源码=两臂函数 / 线值 30 / onlyHits 与 buildFactorGates 接线', () => {
        assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP144');
        assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT286');
        assert.deepStrictEqual(steadyPolicy, { factorCheckArms: 'skip', factorCheckArmActivate: STEADY_ALLOW, actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' });
        assert.deepStrictEqual(weakPolicy, { ...steadyPolicy, factorCheckArmActivate: STEADY_ALLOW.filter((c) => c !== 'market_newborn_hot') }, '弱庄 policy = 持续上涨去掉仅持续上涨激活的臂（PT149 起）');
        const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
        assert.ok(/\/\/ PT113=T292 持续上涨「高而短的上涨腿」两条显式激活臂/.test(rsrc), '缺 PT113 版本注记');
        for (const code of ['rise_leg_too_short', 'rise_leg_start_high']) assert.strictEqual((rsrc.match(new RegExp(`'${code}'`, 'g')) || []).length, 2, `注册表源码里 '${code}' 应恰出现 2 次`);
        const fsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
        assert.ok(/\/\/ FP63=T292 持续上涨「高而短的上涨腿」两条显式激活臂/.test(fsrc), '缺 FP63 版本注记');
        assert.ok(fsrc.includes('function armRiseLegTooShort(tf)') && fsrc.includes('function armRiseLegStartHigh(tf)'), '臂函数');
        assert.ok(fsrc.includes('const RISE_LEG_TOO_SHORT_SEC = 30;') && fsrc.includes('const RISE_LEG_START_HIGH_PCT = 30;'), '线值单一真相源');
        assert.ok(fsrc.includes('...spikeEndEntryCode, ...riseLegTooShortCode, ...riseLegStartHighCode, ...tinyBuyCrowdCode, ...dustPaddedCrowdCode, ...launchBundleDomCode, ...devUnwoundCode, ...mmHeavySellPressureCode, ...mmNotoriousHolderCode, ...mmGiantBuyBlockCode, ...mmDoubleGiantBlockCode, ...mmBigBuyerDumpingCode, ...priorBuyersGoneCode, ...mmPurePairShareCode, ...mmFastBlockPullCode, ...mmPulseLegCode, ...mmBurstThenDryCode, ...mmHolderStallCode, ...highHoldPeakDryCode, ...highHoldLongGapCode, ...mmMultiWalletBundleCode, ...highHoldChg60BandCode, ...mmExactRoundtripCode, ...mmBigBlockBuyCode, ...highHoldMean180PremiumCode, ...mmFirstBlockPumpFadeCode, ...mmFamousHeavyCode, ...highHoldMachineNetBuyCode, ...mmEarlyHighAthCode, ...mmEarlyLowExactSellCode, ...marketNewbornHotCode, ...highHoldThinRoundtripCode, ...highHoldThinTurnoverCode, ...highHoldMa60DeepFallCode, ...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode];'), 'onlyHits 接线（腿龄在前=领拒因；T293 起末位 + tiny_buy_crowd；T294 起 + dust_padded_crowd；T295 起 + launch_bundle_dom；T304 起 + dev_unwound）');
        assert.ok(fsrc.includes('spikeEndEntry, riseLegTooShort, riseLegStartHigh, tinyBuyCrowd, dustPaddedCrowd, launchBundleDom, devUnwound, mmHeavySellPressure, mmNotoriousHolder, mmGiantBuyBlock, mmDoubleGiantBlock, mmBigBuyerDumping, priorBuyersGone, mmPurePairShare, mmFastBlockPull, mmPulseLeg, mmBurstThenDry, mmHolderStall, highHoldPeakDry, highHoldLongGap, mmMultiWalletBundle, highHoldChg60Band, mmExactRoundtrip, mmBigBlockBuy, highHoldMean180Premium, mmFirstBlockPumpFade, mmFamousHeavy, highHoldMachineNetBuy, mmEarlyHighAth, mmEarlyLowExactSell, marketNewbornHot, highHoldThinRoundtrip, highHoldThinTurnover, highHoldMa60DeepFall, highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, holderTrendLoss,'), 'buildFactorGates 接线（T293 起 + tinyBuyCrowd；T294 起 + dustPaddedCrowd；T295 起 + launchBundleDom；T304 起 + devUnwound）');
    });
}

console.log('H. T293 最后一分钟涌入的买单大多是超小额臂 tiny_buy_crowd（FP64 / PT114，2026-12-02 用户「3 个大额交易，加上一大堆的小交易……能不能用『腿内后期全部都是超小额』拦一下」→「或者说大多数都是超小额」→「那就按照 原始笔数 >=5 落吧」→ 仅 steady / 弱庄 激活〔替换式〕）');
{
    const LEG = { riseLegSec: 89, riseLegAmplPct: 20, riseLegStartVsFirstPct: 5 };   // 成熟腿帧：T292 两臂 / FP60 都不命中
    const TINY = { ...LEG, buyCount60s: 13, tinyBuySharePct60s: 84.62 };            // 案源 链上领头羊 0xc2867c3e…7777 形状
    const TINY_NO = { ...LEG, buyCount60s: 24, tinyBuySharePct60s: 45.83 };         // 成交多但不是超小额
    const FEW = { ...LEG, buyCount60s: 4, tinyBuySharePct60s: 100 };                // 不足 5 笔
    const steadyPolicy = PTR.POINT_TYPES.find((t) => t.id === 'steady_trend_climb').policy;
    const weakPolicy = PTR.POINT_TYPES.find((t) => t.id === 'suspected_weak_zhuang').policy;
    const STEADY = engineOpts(steadyPolicy);
    const STEADY_ALLOW = ['wash_wallet_cluster', 'fam_holding_thin', 'fam_holding_dumping', 'holder_trend_loss', 'split_buy_mid', 'gap_split_shape', 'late_reheat', 'crowd_buy_in', 'rise_leg_too_short', 'rise_leg_start_high', 'tiny_buy_crowd', 'dust_padded_crowd', 'launch_bundle_dom', 'dev_unwound', 'mm_holder_stall', 'market_newborn_hot']; // PT152 回退 steady_big_order / steady_low_density 后恢复 15 条
    check('H1 判据真值表：笔数线=5（≥：4 不命中、5 命中）；占比线=75（≥：74.99 不命中、75 命中）；null / undefined / NaN / 字符串 / Infinity → 不命中且值如实 null（因子表缺席 fail-open）；常量 5 / 75', () => {
        assert.strictEqual(FP.TINY_BUY_CROWD_MIN_BUYS, 5);
        assert.strictEqual(FP.TINY_BUY_CROWD_MIN_SHARE_PCT, 75);
        const a = (n, sh) => FP.armTinyBuyCrowd({ buyCount60s: n, tinySharePct60s: undefined, tinyBuySharePct60s: sh }).hit;
        assert.deepStrictEqual([a(4, 100), a(5, 75), a(5, 74.99), a(13, 84.62), a(50, 100), a(5, 0)], [false, true, false, true, true, false]);
        for (const v of [null, undefined, NaN, '13', Infinity]) { assert.strictEqual(a(v, 84.62), false, `笔数 ${String(v)}`); assert.strictEqual(a(13, v), false, `占比 ${String(v)}`); }
        assert.deepStrictEqual(FP.armTinyBuyCrowd(null), { hit: false, buyCount: null, tinySharePct: null }, '因子表缺席');
    });
    check('H2 ★激活面=持续上涨家族 steady + 弱庄 + 聪明钱持续上涨（T305 起注册表激活方恰为这三个）；全臂链（无 policy）只展示——hit=true / activated=false / blocked=false、rawHits 留痕、arms 空', () => {
        const act = PTR.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes('tiny_buy_crowd')).map((t) => t.id).sort();
        assert.deepStrictEqual(act, ['smart_money_trend_climb', 'steady_trend_climb', 'suspected_weak_zhuang'], 'tiny_buy_crowd 激活方必须恰为 steady 家族三个（steady / 弱庄 / 聪明钱持续上涨）');
        const a = FP.evaluateFactorPreBuy(clean(), { trendFactors: TINY });
        assert.deepStrictEqual([a.pass, a.reason, ...triple(a, 'tiny_buy_crowd')], [true, null, true, false, false]);
        assert.ok(a.rawHits.includes('tiny_buy_crowd'), '原始命中码留痕（研究用）');
        assert.deepStrictEqual(a.arms, []);
        assert.ok(inv(a));
    });
    check('H2b ★★ steady 现行形状（注册表 PT115 policy 经引擎分派）命中 → 拦 reason=tiny_buy_crowd、三元组全真、不变式成立（事故现场反证：把注册表里的激活撤掉=本条失败）；成交多但不是超小额 / 不足 5 笔 / 键缺席不拦', () => {
        assert.deepStrictEqual(STEADY, { armAllow: STEADY_ALLOW }, '引擎分派形状（替换式 armAllow）');
        const r = FP.evaluateFactorPreBuy(clean(), { ...STEADY, trendFactors: TINY });
        assert.deepStrictEqual([r.pass, r.reason, ...triple(r, 'tiny_buy_crowd'), r.arms], [false, 'tiny_buy_crowd', true, true, true, ['tiny_buy_crowd']]);
        assert.ok(inv(r));
        for (const tf of [TINY_NO, FEW, LEG, {}]) {
            const n = FP.evaluateFactorPreBuy(clean(), { ...STEADY, trendFactors: tf });
            assert.deepStrictEqual([n.pass, n.reason, ...triple(n, 'tiny_buy_crowd')], [true, null, false, true, false], JSON.stringify(tf));
            assert.ok(inv(n));
        }
    });
    check('H2c 弱庄 policy = 持续上涨去掉仅持续上涨激活的臂（PT149 起；弱庄=steady 子集形状）→ 同样拦（三窗 v88 弱庄 5 张 1 胜 Σ −0.0951 B：ヤントウ羊头 / 吉羊羊 / 하콩템 等）', () => {
        assert.deepStrictEqual(weakPolicy, { ...steadyPolicy, factorCheckArmActivate: STEADY_ALLOW.filter((c) => c !== 'market_newborn_hot') }, '弱庄 policy = 持续上涨去掉仅持续上涨激活的臂（PT149 起）');
        assert.deepStrictEqual(engineOpts(weakPolicy), { armAllow: STEADY_ALLOW.filter((c) => c !== 'market_newborn_hot') });
        const r = FP.evaluateFactorPreBuy(clean(), { ...engineOpts(weakPolicy), trendFactors: { ...LEG, buyCount60s: 9, tinyBuySharePct60s: 88.89 } }); // ヤントウ羊头 0xabdb3a40…7777
        assert.deepStrictEqual([r.pass, r.reason, ...triple(r, 'tiny_buy_crowd')], [false, 'tiny_buy_crowd', true, true, true]);
    });
    check('H3 链序：与 crowd_buy_in（FP59）同命中 → crowd_buy_in 领拒因（参与结构族内在前）；与 T292 腿龄臂同命中 → rise_leg_too_short 领拒因；两种情况本臂门行皆 blocked、不变式成立', () => {
        const a = FP.evaluateFactorPreBuy(clean(), { ...STEADY, trendFactors: { ...TINY, crowdWallets30s: 15 } });
        assert.deepStrictEqual([a.pass, a.reason, ...triple(a, 'crowd_buy_in'), ...triple(a, 'tiny_buy_crowd')], [false, 'crowd_buy_in', true, true, true, true, true, true]);
        assert.ok(inv(a));
        const b = FP.evaluateFactorPreBuy(clean(), { ...STEADY, trendFactors: { ...TINY, riseLegSec: 24 } });
        assert.deepStrictEqual([b.pass, b.reason, ...triple(b, 'rise_leg_too_short'), ...triple(b, 'tiny_buy_crowd')], [false, 'rise_leg_too_short', true, true, true, true, true, true]);
        assert.deepStrictEqual(b.arms, ['rise_leg_too_short', 'tiny_buy_crowd']);
        assert.ok(inv(b));
    });
    check('H4 替换式 armAllow / 叠加式 armAdd / 差集可撤：armAllow 只列本臂 → 拦；全臂链类型 armAdd 含本臂 → 拦；armExempt 撤掉 → 命中也只展示；unfired 现行形状（清单不含本臂）不拦；gateActivated 直调', () => {
        const a = FP.evaluateFactorPreBuy(clean(), { armAllow: ['tiny_buy_crowd'], trendFactors: TINY });
        assert.deepStrictEqual([a.pass, a.reason, ...triple(a, 'tiny_buy_crowd')], [false, 'tiny_buy_crowd', true, true, true]);
        const b = FP.evaluateFactorPreBuy(clean(), { armExempt: ['act_low'], armAdd: ['crowd_buy_in', 'tiny_buy_crowd'], trendFactors: TINY });
        assert.deepStrictEqual([b.pass, b.reason, ...triple(b, 'tiny_buy_crowd')], [false, 'tiny_buy_crowd', true, true, true]);
        const c = FP.evaluateFactorPreBuy(clean(), { armExempt: ['act_low', 'tiny_buy_crowd'], armAdd: ['crowd_buy_in', 'tiny_buy_crowd'], trendFactors: TINY });
        assert.deepStrictEqual([c.pass, c.reason, ...triple(c, 'tiny_buy_crowd')], [true, null, true, false, false]);
        const u = FP.evaluateFactorPreBuy(clean(), { ...engineOpts(PTR.POINT_TYPES.find((t) => t.id === 'unfired_low_activity').policy), trendFactors: TINY });
        assert.deepStrictEqual([u.pass, u.reason, ...triple(u, 'tiny_buy_crowd')], [true, null, true, false, false], 'unfired 叠加式清单不含本臂');
        const ex = new Set(['act_low']);
        assert.strictEqual(FP.gateActivated('tiny_buy_crowd', null, ex, null), false, '无 allow/add=不激活');
        assert.strictEqual(FP.gateActivated('tiny_buy_crowd', null, ex, ['crowd_buy_in']), false, '替换式清单未列=不激活');
        assert.strictEqual(FP.gateActivated('tiny_buy_crowd', null, ex, ['crowd_buy_in', 'tiny_buy_crowd']), true, '替换式激活');
        assert.strictEqual(FP.gateActivated('crowd_buy_in', null, ex, ['tiny_buy_crowd']), false, '各臂独立');
        assert.strictEqual(FP.gateActivated('tiny_buy_crowd', null, new Set(['tiny_buy_crowd']), ['tiny_buy_crowd']), false, '差集撤掉激活臂');
    });
    check('H5 ★其余类型不激活（用户裁定「只针对持续上涨」——含 T305 聪明钱持续上涨子集；未火类型唯一命中是一张赢家 蝴蝶神火 +8.7%）：逐类型扫描——命中帧下拦的恰为 steady 家族三个，全部类型不变式成立', () => {
        const blockers = [];
        for (const t of PTR.POINT_TYPES) {
            const r = FP.evaluateFactorPreBuy(clean(), { ...engineOpts(t.policy || {}), trendFactors: TINY });
            if (r.gates.some((g) => g.blocked)) blockers.push(t.id);
            assert.ok(inv(r), `${t.id} 不变式破坏`);
        }
        assert.deepStrictEqual(blockers.sort(), ['smart_money_trend_climb', 'steady_trend_climb', 'suspected_weak_zhuang']);
    });
    check('H6 结构锁：显式激活臂集 / 门键 / 类别=participation（与「买前涌入钱包过多」同族）/ 信号页镜像 / 门行文案带线值与读数 / 门行顺序（rise_leg_start_high 之后=显式激活臂末位）/ 键缺席读数如实「-」', () => {
        assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has('tiny_buy_crowd'));
        assert.deepStrictEqual(FP.GATE_ARM_CODES.tiny_buy_crowd, ['tiny_buy_crowd']);
        assert.strictEqual(FP.factorGateCategory('tiny_buy_crowd'), 'participation');
        const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
        assert.ok(/\n\s*tiny_buy_crowd: 'participation',/.test(js), '信号页镜像缺本臂');
        const r = FP.evaluateFactorPreBuy(clean(), { trendFactors: TINY });
        const g = row(r, 'tiny_buy_crowd');
        assert.ok(g.label.includes('最后一分钟涌入的买单大多是超小额') && g.line.includes('买入>=5笔') && g.line.includes('单笔<0.049B占比>=75%') && g.line.includes('单笔>=0.0029B 才计') && String(g.value) === '买前60s买入13笔 超小额占比84.62%' && g.category === 'participation', JSON.stringify(g).slice(0, 300));
        const ids = r.gates.map((x) => x.id);
        assert.ok(ids.indexOf('rise_leg_start_high') < ids.indexOf('tiny_buy_crowd'), '门行顺序：显式激活臂末位');
        const g0 = row(FP.evaluateFactorPreBuy(clean(), { trendFactors: {} }), 'tiny_buy_crowd');
        assert.deepStrictEqual([g0.hit, String(g0.value)], [false, '买前60s买入- 超小额占比-'], '键缺席 → 不命中、读数如实「-」（空值不带单位，crowd_buy_in 等门行同款）');
    });
    check('H7 ★案源帧回归（三窗 v88 现行仍买 360 张里本口径命中的 12 张——买前 60s 笔数 / 小额笔数逐键转写；steady 现行形状）：全部拦 reason=tiny_buy_crowd；对照（成交多但占比 <75%）放行', () => {
        const run = (n, tiny) => { const r = FP.evaluateFactorPreBuy(clean(), { ...STEADY, trendFactors: { ...LEG, buyCount60s: n, tinyBuySharePct60s: parseFloat((tiny / n * 100).toFixed(2)) } }); return r.pass ? 'pass' : r.reason; };
        for (const [sym, n, tiny] of [['链上领头羊 0xc2867c3e…7777（案源本尊 −15.3%）', 13, 11], ['하콩템 0x8cf34d1e…7777（−28.5%）', 6, 5], ['xFirmity 0x8f6002d6…7777（−24.6%）', 27, 21], ['SXSI 0xc3cda407…7777（−14.5%）', 50, 46], ['POSTBOX（−12.4%）', 9, 7], ['吉羊羊（−11.6%）', 9, 7], ['ヤントウ羊头（−6.1%）', 9, 8], ['币安一直都在（−0.6%）', 7, 6], ['$FLYP（+1.3% 已知代价）', 8, 6], ['扁头（+4.4% 已知代价；恰线 75%）', 8, 6], ['黑洞燃烧（+4.9% 已知代价）', 24, 22], ['🅿️（+7.2% 已知代价）', 11, 9]]) {
            assert.strictEqual(run(n, tiny), 'tiny_buy_crowd', sym);
        }
        for (const [n, tiny] of [[24, 11], [50, 20], [9, 4], [13, 6], [30, 15]]) assert.strictEqual(run(n, tiny), 'pass', `${n}笔/${tiny}小 不应拦`);
    });
    check('H8 版本与源码锁：FP65 / 注册表 PT115；steady / 弱庄 policy 全文且逐字相同；版本注记含 T293（PT114 / FP64）与 T294（PT115 / FP65）；注册表源码里本臂码恰出现 2 次（steady + 弱庄）；因子门源码=臂函数 / 线值 5·75 / onlyHits 与 buildFactorGates 接线；FA 常量（窗 60s / 尘线 0.0029 / 小额线 0.049）', () => {
        assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP144');
        assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT286');
        assert.deepStrictEqual(steadyPolicy, { factorCheckArms: 'skip', factorCheckArmActivate: STEADY_ALLOW, actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' });
        assert.deepStrictEqual(weakPolicy, { ...steadyPolicy, factorCheckArmActivate: STEADY_ALLOW.filter((c) => c !== 'market_newborn_hot') }, '弱庄 policy = 持续上涨去掉仅持续上涨激活的臂（PT149 起）');
        const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
        assert.ok(/\/\/ PT114=T293 最后一分钟涌入的买单大多是超小额/.test(rsrc), '缺 PT114 版本注记');
        assert.strictEqual((rsrc.match(/'tiny_buy_crowd'/g) || []).length, 2, "注册表源码里 'tiny_buy_crowd' 应恰出现 2 次");
        const fsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
        assert.ok(/\/\/ FP64=T293 最后一分钟涌入的买单大多是超小额/.test(fsrc), '缺 FP64 版本注记');
        assert.ok(fsrc.includes('function armTinyBuyCrowd(tf)') && fsrc.includes('const TINY_BUY_CROWD_MIN_BUYS = 5;') && fsrc.includes('const TINY_BUY_CROWD_MIN_SHARE_PCT = 75;'), '臂函数 / 线值单一真相源');
        assert.ok(fsrc.includes('...riseLegStartHighCode, ...tinyBuyCrowdCode, ...dustPaddedCrowdCode, ...launchBundleDomCode, ...devUnwoundCode, ...mmHeavySellPressureCode, ...mmNotoriousHolderCode, ...mmGiantBuyBlockCode, ...mmDoubleGiantBlockCode, ...mmBigBuyerDumpingCode, ...priorBuyersGoneCode, ...mmPurePairShareCode, ...mmFastBlockPullCode, ...mmPulseLegCode, ...mmBurstThenDryCode, ...mmHolderStallCode, ...highHoldPeakDryCode, ...highHoldLongGapCode, ...mmMultiWalletBundleCode, ...highHoldChg60BandCode, ...mmExactRoundtripCode, ...mmBigBlockBuyCode, ...highHoldMean180PremiumCode, ...mmFirstBlockPumpFadeCode, ...mmFamousHeavyCode, ...highHoldMachineNetBuyCode, ...mmEarlyHighAthCode, ...mmEarlyLowExactSellCode, ...marketNewbornHotCode, ...highHoldThinRoundtripCode, ...highHoldThinTurnoverCode, ...highHoldMa60DeepFallCode, ...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode];') && fsrc.includes('riseLegStartHigh, tinyBuyCrowd, dustPaddedCrowd, launchBundleDom, devUnwound, mmHeavySellPressure, mmNotoriousHolder, mmGiantBuyBlock, mmDoubleGiantBlock, mmBigBuyerDumping, priorBuyersGone, mmPurePairShare, mmFastBlockPull, mmPulseLeg, mmBurstThenDry, mmHolderStall, highHoldPeakDry, highHoldLongGap, mmMultiWalletBundle, highHoldChg60Band, mmExactRoundtrip, mmBigBlockBuy, highHoldMean180Premium, mmFirstBlockPumpFade, mmFamousHeavy, highHoldMachineNetBuy, mmEarlyHighAth, mmEarlyLowExactSell, marketNewbornHot, highHoldThinRoundtrip, highHoldThinTurnover, highHoldMa60DeepFall, highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, holderTrendLoss,'), 'onlyHits 与 buildFactorGates 接线（T294 起末位 + dust_padded_crowd；T295 起 + launch_bundle_dom；T304 起 + dev_unwound）');
        assert.ok(/\/\/ PT115=T294 最后一分钟买入多为超小额·靠尘埃单凑够/.test(rsrc) && /\/\/ FP65=T294 最后一分钟买入多为超小额·靠尘埃单凑够/.test(fsrc), '缺 PT115 / FP65 版本注记（T294 含尘口径互补臂——本臂的姊妹臂，详见 _test_dust_padded_crowd_arm）');
        const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
        assert.deepStrictEqual({ ...FA.TINY_BUY_CROWD_LINES }, { windowMs: 60000, dustBnb: 0.0029, tinyBnb: 0.049 });
    });
}

console.log(`\nT286 因子门差集×激活同类型修复+叠加式显式激活 & T289 买点最后一跳臂 & T292 持续上涨高而短两臂 & T293 最后一分钟超小额买单臂单测：${passed} 通过，${failed} 失败`);
process.exit(failed ? 1 : 0);
