#!/usr/bin/env node
/**
 * T268 疑似弱庄币体系单测（2026-11-30 用户裁定「把这一类代币，从 持续爬升 这一臂中拆分出去，
 * 作为 疑似弱庄币」+「卖出侧不加类型，直接增加一个门」；T29X 2026-12-03 用户裁定卖出信号二分类——
 * 第九门 weak_zhuang_heat_hold〔变热→拦住〕改为通过门 weak_zhuang〔弱庄且未变热→通过〕）——零 DB 零网络。
 *
 * 覆盖：
 *   A. 买侧 pointType 判据真值表：suspected_weak_zhuang=steady 判据全文 ∧ launchPullbackN==0 ∧
 *      lvb<1.49 ∧ tradedBlkConcPct<30；边界值；非弱庄回落 steady；排位（弱庄在 steady 前=形状子集优先认领）
 *   B. latch 键：markEntryWeakZhuang 写一次（首买定终身）/ 非布尔 no-op / 未锁存 null /
 *      发射形状 / FactorBuilder 快照透传
 *   C. 通过门 weak_zhuang 真值表：判据=弱庄(entryWeakZhuangShape==1)∧未热(actTotalBnb30s<0.19)；
 *      检测腿 binding（sellKind='detection' + passGate='weak_zhuang'）；blocked=activated∧!hit；
 *      未检出/变热→拦截留痕；act30 缺失 fail-open 归未热；entryWeakZhuangShape null fail-closed；
 *      主动信号 offBy=not_detection_signal / 绑定其它通过门 offBy=bound_to_other_pass_gate
 *   D. 版本 / 源码口径（版本号≥PT93、SG8、两引擎 markEntryWeakZhuang 调用点、卖腿四条检测腿在部署包）
 */
'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const SGL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'sell-gate-layer.js'));
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const FactorBuilder = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'FactorBuilder.js'));

let passed = 0, failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}

// steady 判据全文命中的因子表（弱庄三键可调）
const WEAK_FRAME = {
    tokenAgeSec: 120, currentVsLaunchPct: 45, priceMa60SlopePct: 10, actTotalBnb30s: 0.5,
    athVsFloorPct: 40, actTotalBnb: 0.2, chg10Pct: 1, chg30Pct: 2, anchorTickIsBuy: 1,
    mcapFromPeakPct: 5, lifetimeBuyVolumeBnb: 1.0, sinceLastFamousBigBuySec: 999,
    quietSpanMs: 0, actTotalBnb300s: 1.0, maxBlockBuyCircPct: 0, tradesRouterPct: 50,
    freshWalletHoldPct: 30, riseLegSec: 60, surgeStartSec: 20, tradedBlkConcPct: 20,
    tradedBlkChg5Pct: 5, famousFollowSlotMaxWallets: 2, gmgnRouterBuySharePct: 50,
    riseConcentrationPct: 30, launchPullbackN: 0,
};

console.log('A. 买侧 pointType 判据真值表');
{
    // PT216：steady_trend_climb 注册表缺省关——本段真值表显式开启 steady（其余用注册表缺省：弱庄自身缺省激活）
    const WEAK_ON = Object.fromEntries(R.POINT_TYPES.map((t) => [t.id, t.id === 'steady_trend_climb' || t.id === 'suspected_weak_zhuang' || t.active !== false]));
    const classifyW = (fx) => R.classifyPointType(fx, WEAK_ON);
    check('A1 弱庄形状命中：steady 全文 ∧ 三键（pullbackN=0 / lvb 1.0 / conc 20）→ suspected_weak_zhuang',
        () => assert.strictEqual(classifyW({ ...WEAK_FRAME }).type, 'suspected_weak_zhuang'));
    check('A2 边界：lvb 1.489 命中 / 1.49 出（回落 steady）',
        () => {
            assert.strictEqual(classifyW({ ...WEAK_FRAME, lifetimeBuyVolumeBnb: 1.489 }).type, 'suspected_weak_zhuang');
            assert.strictEqual(classifyW({ ...WEAK_FRAME, lifetimeBuyVolumeBnb: 1.49 }).type, 'steady_trend_climb');
        });
    check('A3 边界：conc 29.99 命中 / 30 出；conc null 命中（IS NULL 臂）',
        () => {
            assert.strictEqual(classifyW({ ...WEAK_FRAME, tradedBlkConcPct: 29.99 }).type, 'suspected_weak_zhuang');
            assert.strictEqual(classifyW({ ...WEAK_FRAME, tradedBlkConcPct: 30 }).type, 'steady_trend_climb');
            assert.strictEqual(classifyW({ ...WEAK_FRAME, tradedBlkConcPct: null }).type, 'suspected_weak_zhuang');
        });
    check('A4 pullbackN=1 出（有过回调的票不是弱庄无回调形状）',
        () => assert.strictEqual(classifyW({ ...WEAK_FRAME, launchPullbackN: 1 }).type, 'steady_trend_climb'));
    check('A5 弱庄三键不满足但 steady 全文满足 → 回落 steady（原类型零变化）',
        () => assert.strictEqual(classifyW({ ...WEAK_FRAME, lifetimeBuyVolumeBnb: 3 }).type, 'steady_trend_climb'));
    check('A6 注册表排位：suspected_weak_zhuang 在 steady_trend_climb 之前（形状子集优先认领）',
        () => {
            const pts = Array.isArray(R.POINT_TYPES) ? R.POINT_TYPES : Object.values(R.POINT_TYPES);
            const idx = (id) => pts.findIndex((p) => p.id === id);
            assert.ok(idx('suspected_weak_zhuang') >= 0 && idx('suspected_weak_zhuang') < idx('steady_trend_climb'));
        });
    check('A7 版本号 ≥PT93（弱庄立版）且新类型 active:false（PT225 默认不开启）、policy 同 steady 去掉仅持续上涨激活的臂（当前仅 market_newborn_hot 为持续上涨专属）',
        () => {
            assert.strictEqual(R.POINT_TYPE_VERSION, 'PT325'); // PT152=回退大单/低密度两臂，三份清单恢复逐字相同 15 条；PT138=聪明钱买过的持续上涨独立类型（排弱庄之后、steady 之前——弱庄优先认领不变）
            const pts = Array.isArray(R.POINT_TYPES) ? R.POINT_TYPES : Object.values(R.POINT_TYPES);
            const wz = pts.find((p) => p.id === 'suspected_weak_zhuang');
            const st = pts.find((p) => p.id === 'steady_trend_climb');
            assert.strictEqual(wz.active, false);
            assert.deepStrictEqual(wz.policy, { ...st.policy, factorCheckArmActivate: st.policy.factorCheckArmActivate.filter((c) => !R.STEADY_ONLY_ARM_ACTIVATE.includes(c)) }, '弱庄 policy = 持续上涨 policy 去掉 STEADY_ONLY_ARM_ACTIVATE');
        });
}

console.log('B. latch 键 entryWeakZhuangShape');
{
    const T0 = 1790802000000;
    const mkFA = () => {
        const fa = new FA({}, { info() {}, warn() {}, error() {} });
        fa.registerToken('0xt', { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
        return fa;
    };
    check('B1 未锁存：entryWeakZhuangShape=null（null=时间腿不触发、门不生效）',
        () => assert.strictEqual(mkFA().buildFactorMap('0xt', T0 + 1000).entryWeakZhuangShape, null));
    const fa1 = mkFA();
    fa1.markEntryWeakZhuang('0xt', true);
    check('B2 写 true→1；写一次（false 不覆盖）',
        () => {
            assert.strictEqual(fa1.buildFactorMap('0xt', T0 + 1000).entryWeakZhuangShape, 1);
            fa1.markEntryWeakZhuang('0xt', false);
            assert.strictEqual(fa1.buildFactorMap('0xt', T0 + 2000).entryWeakZhuangShape, 1);
        });
    const fa2 = mkFA();
    fa2.markEntryWeakZhuang('0xt', false);
    check('B3 写 false→0（非弱庄类型买入）',
        () => assert.strictEqual(fa2.buildFactorMap('0xt', T0 + 1000).entryWeakZhuangShape, 0));
    const fa3 = mkFA();
    fa3.markEntryWeakZhuang('0xt', 'yes');
    check('B4 非布尔 no-op 不写脏值 → null；未知 token no-op 不 throw',
        () => {
            assert.strictEqual(fa3.buildFactorMap('0xt', T0 + 1000).entryWeakZhuangShape, null);
            assert.doesNotThrow(() => mkFA().markEntryWeakZhuang('0xnope', true));
        });
    const fb = FactorBuilder.buildFactorValuesForTimeSeries({ entryWeakZhuangShape: 1 });
    const fbNull = FactorBuilder.buildFactorValuesForTimeSeries({});
    check('B5 FactorBuilder 快照透传（键在场 ?? null）',
        () => assert.deepStrictEqual([fb.entryWeakZhuangShape, fbNull.entryWeakZhuangShape], [1, null]));
    check('B6 getFactorKeys 探针含 entryWeakZhuangShape（卖腿条件三防线自动认得）',
        () => {
            const keys = new Set(mkFA().getFactorKeys());
            assert.ok(keys.has('entryWeakZhuangShape'));
        });
}

console.log('C. 通过门 weak_zhuang 真值表');
{
    const CFG = { famousHold: { maxSinceBuySec: 50, sellReleaseBnb: 10, releaseNoBuySec: 0 }, smartHold: { maxSinceBuySec: 0, sellReleaseBnb: 10, releaseNoBuySec: 0 }, machineHold: { minNetBuyBnb: 10, maxChg30Pct: 0 }, recoveryHold: { minPeakProfitPct: 100, maxLaunchPct: 100, minChg5Pct: -100 } };
    const WZ_LEG = { id: 'weakZhuangTime60', sellKind: 'detection', passGate: 'weak_zhuang', condition: 'realHoldDuration >= 60' };
    const PROACTIVE_LEG = { id: 'downtrendStopA', condition: 'fallLegSec >= 15 AND fallLegDepthPct >= 15' };
    const OTHER_PASS_LEG = { id: 'someDetection', sellKind: 'detection', passGate: 'other_form', condition: 'realHoldDuration >= 60' };
    const gate = (factors, leg, policy) => {
        const r = SGL.decideSellGateLayer({ cfg: CFG, factors, leg, policy: policy || {} });
        const row = r.rows.find((x) => x.id === 'weak_zhuang');
        return { r, row };
    };
    check('C1 通过：弱庄票 ∧ 未热（0.1）→ hit=true、blocked=false、放行卖',
        () => {
            const { r, row } = gate({ entryWeakZhuangShape: 1, actTotalBnb30s: 0.1, marketCap: 10 }, WZ_LEG);
            assert.deepStrictEqual([r.pass, r.rule, row.hit, row.activated, row.blocked],
                [true, null, true, true, false]);
        });
    check('C2 变热线 0.19：0.189 通过（未热卖）/ 0.19 拦截留痕（类整数线纪律 0.2→0.19）',
        () => {
            const a = gate({ entryWeakZhuangShape: 1, actTotalBnb30s: 0.189, marketCap: 10 }, WZ_LEG);
            const b = gate({ entryWeakZhuangShape: 1, actTotalBnb30s: 0.19, marketCap: 10 }, WZ_LEG);
            assert.deepStrictEqual([a.row.hit, a.r.pass, b.row.hit, b.r.pass], [true, true, false, false]);
        });
    check('C3 未检出（非弱庄 latch=0）→ hit=false、blocked=true、拦截留痕（不卖）',
        () => {
            const { r, row } = gate({ entryWeakZhuangShape: 0, actTotalBnb30s: 0.1, marketCap: 10 }, WZ_LEG);
            assert.deepStrictEqual([row.hit, row.activated, row.blocked, r.pass], [false, true, true, false]);
        });
    check('C4 null 缺证据：entryWeakZhuangShape null → 不过（fail-closed）；act30 缺失归未热（fail-open）',
        () => {
            const a = gate({ entryWeakZhuangShape: null, actTotalBnb30s: 0.1, marketCap: 10 }, WZ_LEG);
            const b = gate({ entryWeakZhuangShape: 1, marketCap: 10 }, WZ_LEG);
            assert.deepStrictEqual([a.r.pass, b.row.hit, b.r.pass], [false, true, true]);
        });
    check('C5 主动信号不受本通过门拦（offBy=not_detection_signal）',
        () => {
            const { r, row } = gate({ entryWeakZhuangShape: 1, actTotalBnb30s: 0.1, marketCap: 10 }, PROACTIVE_LEG);
            assert.deepStrictEqual([row.activated, row.blocked, r.pass], [false, false, true]);
            assert.ok(row.offBy.includes('not_detection_signal'));
        });
    check('C6 检测腿绑定其它通过门 → 本门不参与（offBy=bound_to_other_pass_gate）',
        () => {
            const { row } = gate({ entryWeakZhuangShape: 1, actTotalBnb30s: 0.1, marketCap: 10 }, OTHER_PASS_LEG);
            assert.deepStrictEqual([row.activated, row.blocked], [false, false]);
            assert.ok(row.offBy.includes('bound_to_other_pass_gate'));
        });
    check('C7 恒开无 policy 维度：任何类型 policy 下激活只由检测腿 binding 决定（policy 不写本门键）',
        () => {
            const r = gate({ entryWeakZhuangShape: 1, actTotalBnb30s: 0.1, marketCap: 10 }, WZ_LEG, { famousHold: 'skip', nope: 1 });
            assert.deepStrictEqual([r.row.activated, r.row.hit, r.row.blocked], [true, true, false]);
        });
    check('C8 门行文案：值=弱庄标记·近30s成交·热度；线=判据',
        () => {
            const { row } = gate({ entryWeakZhuangShape: 1, actTotalBnb30s: 0.1, marketCap: 10 }, WZ_LEG);
            assert.ok(row.value.includes('弱庄标记=是') && row.value.includes('近30s成交=0.1B') && row.value.includes('未热（卖出）'));
            assert.ok(row.line.includes('0.19') && row.line.includes('未热'));
        });
    check('C9 非检测腿门行值=触发腿=非检测信号 + 判据值恒展示（弱庄标记/近30s成交/热度）',
        () => {
            const { row } = gate({ entryWeakZhuangShape: 1, actTotalBnb30s: 1, marketCap: 10 }, PROACTIVE_LEG);
            assert.ok(row.value.startsWith('触发腿=非检测信号 · '));
            assert.ok(row.value.includes('弱庄标记=是') && row.value.includes('近30s成交=1B') && row.value.includes('热度=变热（持有）'));
        });
    check('C10 版本：SELL_GATE_LAYER_VERSION=SG8、链首=weak_zhuang（通过门）',
        () => assert.deepStrictEqual([SGL.SELL_GATE_LAYER_VERSION, SGL.SELL_GATE_CHAIN[0]],
            ['SG8', 'weak_zhuang']));
}

console.log('D. 源码口径');
{
    const src = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
    check('D1 两引擎买成交点调用 markEntryWeakZhuang（suspected_weak_zhuang 判定）',
        () => {
            for (const p of ['src/trading-engine/implementations/FourMemeWssTradingEngine.js', 'src/trading-engine/implementations/BacktestEngine.js']) {
                assert.ok(src(p).includes("markEntryWeakZhuang(token.token,") || src(p).includes("markEntryWeakZhuang(token.token, "), p);
            }
        });
    check('D2 FA 写一次守卫 + 常量线 0.19',
        () => {
            const f = src('src/services/FourMemeFactorAggregator.js');
            assert.ok(f.includes('_entryWeakZhuangShape != null) return; // 写一次'));
            const g = src('src/trading-engine/core/sell-gate-layer.js');
            assert.ok(g.includes('const WEAK_ZHUANG_HEAT_MIN_ACT30_BNB = 0.19;'));
        });
    check('D3 部署包四条弱庄检测腿在场（condition 已剥 entryWeakZhuangShape 前缀 + sellKind/passGate）',
        () => {
            const d = src('scripts/deploy-trading-strategy.cjs');
            for (const id of ['weakZhuangTime60', 'weakZhuangTime180', 'weakZhuangTime300', 'weakZhuangProfit50']) {
                assert.ok(d.includes(`"id": "${id}"`), id);
            }
            assert.strictEqual((d.match(/"sellKind": "detection"/g) || []).length, 4);
            assert.strictEqual((d.match(/"passGate": "weak_zhuang"/g) || []).length, 4);
            assert.strictEqual((d.match(/entryWeakZhuangShape == 1 AND/g) || []).length, 0);
        });
    check('D5 门层通过门在链首、旧过滤门 weak_zhuang_heat_hold 已移除',
        () => {
            const g = src('src/trading-engine/core/sell-gate-layer.js');
            assert.ok(g.includes("weak_zhuang: Object.freeze({ label: '弱庄币且未变热（检测通过）', policyKey: null, kind: 'pass' })"));
            assert.ok(!g.includes('weak_zhuang_heat_hold: Object.freeze'));
            assert.ok(g.includes("const SELL_PASS_GATE_IDS = Object.freeze(['weak_zhuang']);"));
        });
    check('D6 两引擎卖腿白名单透传 sellKind/passGate（漏透传=检测腿退化主动腿、通过门失效、宽条件无条件卖出——T297 回测事故）',
        () => {
            for (const p of ['src/trading-engine/implementations/FourMemeWssTradingEngine.js', 'src/trading-engine/implementations/BacktestEngine.js']) {
                const s = src(p);
                assert.ok(s.includes('sellKind: s.sellKind || null,'), p + ' 缺 sellKind 透传');
                assert.ok(s.includes('passGate: s.passGate || null,'), p + ' 缺 passGate 透传');
            }
        });
    check('D4 买侧判据=steady 全文 ∧ 三键（源码含 launchPullbackN == 0 ∧ lvb < 1.49 ∧ conc < 30）',
        () => {
            const r = src('src/market-analysis/point-type-router.js');
            assert.ok(r.includes("AND launchPullbackN == 0") && r.includes('lifetimeBuyVolumeBnb < 1.49') && r.includes('tradedBlkConcPct < 30 OR tradedBlkConcPct IS NULL'));
        });
}

console.log('E. 包装层无配置绕过（D2 2026-12-04 事故现场反证）');
{
    const { AbstractTradingEngine } = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'AbstractTradingEngine.js'));
    const FSF = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'factor-sell-filter.js'));
    const mkBare = (cfg) => {
        const infos = [], warns = [], persisted = [];
        const obj = Object.create(AbstractTradingEngine.prototype);
        obj._experimentId = 'test-d2';
        obj._factorSellFilterCfg = cfg;
        obj._sellPointTypeActiveById = null;
        obj._sellPointTypePolicyById = null;
        obj.logger = {
            info: (...a) => infos.push(a.join(' ')),
            warn: (...a) => warns.push(a.join(' ')),
        };
        obj._persistFactorSellFilterSignal = async (token, strategy, factors, res, nowTs) => {
            persisted.push({ token, strategy, factors, res, nowTs });
        };
        return { obj, infos, warns, persisted };
    };
    const TOK = { token: '0xd200000000000000000000000000000000007777', symbol: 'NORMAL' };
    const WZ60 = { id: 'weakZhuangTime60', name: '弱庄60秒检测', sellKind: 'detection', passGate: 'weak_zhuang', condition: 'realHoldDuration >= 60' };
    const PRO = { id: 'downtrendStopA', name: '下跌止损A', condition: 'fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15' };
    const nonWeakFx = { realHoldDuration: 61, profitPercent: 12, entryWeakZhuangShape: 0, actTotalBnb30s: 0.05, marketCap: 7 };
    const weakColdFx = { realHoldDuration: 61, profitPercent: 12, entryWeakZhuangShape: 1, actTotalBnb30s: 0.1, marketCap: 7 };

    check('E1 ★事故现场反证：factorSellFilterCfg=null + 非弱庄正常票持有 61s → weakZhuangTime60 必须被通过门拦（修复前早退 blocked=false 导致 61s 全清）',
        () => {
            const { obj } = mkBare(null);
            const r = obj._factorSellFilterEvaluate(TOK, WZ60, nonWeakFx, 1700000000000);
            assert.strictEqual(r.blocked, true);
            assert.strictEqual(r.rule, 'weak_zhuang');
            assert.ok(r.gateLayer && r.gateLayer.pass === false);
        });
    check('E2 无配置 + 弱庄未热票（entryWeakZhuangShape=1 ∧ act30=0.1<0.19）→ 通过门放行卖出',
        () => {
            const { obj, infos, persisted } = mkBare(null);
            const r = obj._factorSellFilterEvaluate(TOK, WZ60, weakColdFx, 1700000000000);
            assert.strictEqual(r.blocked, false);
            assert.ok(r.gateLayer && r.gateLayer.pass === true);
            assert.strictEqual(infos.length, 0);
            assert.strictEqual(persisted.length, 0);
        });
    check('E3 无配置 + 非检测腿 → 保持旧早退原形状 {blocked:false,rule:null,info:null}、零日志零落库',
        () => {
            const { obj, infos, warns, persisted } = mkBare(null);
            const r = obj._factorSellFilterEvaluate(TOK, PRO, nonWeakFx, 1700000000000);
            assert.deepStrictEqual(r, { blocked: false, rule: null, info: null });
            assert.strictEqual('gateLayer' in r, false);
            assert.strictEqual('pointType' in r, false);
            assert.strictEqual(infos.length, 0);
            assert.strictEqual(warns.length, 0);
            assert.strictEqual(persisted.length, 0);
        });
    check('E4 显式 {enabled:false} 归一化成 null + 检测腿 → 同 E1 照样拦非弱庄票',
        () => {
            const norm = FSF.normalizeFactorSellFilterConfig({ enabled: false }).normalized;
            assert.strictEqual(norm, null);
            const { obj } = mkBare(norm);
            const r = obj._factorSellFilterEvaluate(TOK, WZ60, nonWeakFx, 1700000000000);
            assert.strictEqual(r.blocked, true);
            assert.strictEqual(r.rule, 'weak_zhuang');
        });
    check('E5 无配置拦截日志清晰可读（含 weak_zhuang 与 弱庄标记=否，无 undefined 串；warns=0）',
        () => {
            const { obj, infos, warns } = mkBare(null);
            obj._factorSellFilterEvaluate(TOK, WZ60, nonWeakFx, 1700000000000);
            assert.strictEqual(infos.length, 1);
            assert.ok(infos[0].includes('weak_zhuang'), infos[0]);
            assert.ok(infos[0].includes('弱庄标记=否'), infos[0]);
            assert.ok(!infos[0].includes('undefined'), `日志含 undefined: ${infos[0]}`);
            assert.strictEqual(warns.length, 0);
        });
    check('E6 无配置拦截留痕：persist 收到 res.info===null + gateLayer.rows weak_zhuang blocked=true；真 _persistFactorSellFilterSignal 落行不崩且缺 sellPointType',
        () => {
            const { obj, persisted } = mkBare(null);
            obj._factorSellFilterEvaluate(TOK, WZ60, nonWeakFx, 1700000000000);
            assert.strictEqual(persisted.length, 1);
            assert.strictEqual(persisted[0].res.info, null);
            const wz = persisted[0].res.gateLayer.rows.find((x) => x.id === 'weak_zhuang');
            assert.ok(wz && wz.blocked === true);
            // 同步验证真 _persistFactorSellFilterSignal（打桩 TradeSignal 拦截落库对象）
            const tsModPath = require.resolve(path.join(ROOT, 'src', 'trading-engine', 'entities', 'TradeSignal.js'));
            const tsMod = require(tsModPath);
            const RealTS = tsMod.TradeSignal;
            const saved = [];
            tsMod.TradeSignal = class {
                constructor(d) { Object.assign(this, d); saved.push(this); }
                async save() { return 'sig-d2'; }
            };
            try {
                AbstractTradingEngine.prototype._persistFactorSellFilterSignal.call(obj, TOK, WZ60, nonWeakFx, persisted[0].res, 1700000000000);
                assert.strictEqual(saved.length, 1);
                assert.strictEqual(saved[0].metadata.execution_status, 'blocked');
                assert.ok(saved[0].metadata.sellGateLayer && saved[0].metadata.sellGateLayer.pass === false);
                assert.strictEqual('sellPointType' in saved[0].metadata, false);
            } finally {
                tsMod.TradeSignal = RealTS;
            }
        });
    check('E7 同 (token|leg) 连续拦截去重（不重复打日志/落行）；放行一次后清键可再记',
        () => {
            const { obj, infos, persisted } = mkBare(null);
            obj._factorSellFilterEvaluate(TOK, WZ60, nonWeakFx, 1700000000000);
            obj._factorSellFilterEvaluate(TOK, WZ60, nonWeakFx, 1700000005000);
            assert.strictEqual(infos.length, 1);
            assert.strictEqual(persisted.length, 1);
            obj._factorSellFilterEvaluate(TOK, WZ60, weakColdFx, 1700000010000); // 放行清键
            obj._factorSellFilterEvaluate(TOK, WZ60, nonWeakFx, 1700000015000);
            assert.strictEqual(infos.length, 2);
            assert.strictEqual(persisted.length, 2);
        });
    check('E8 源码锁：包装层早退带 && !_detectionLeg 且保留原 judgeSellGateLayer 5 参调用',
        () => {
            const ab = fs.readFileSync(path.join(ROOT, 'src', 'trading-engine', 'core', 'AbstractTradingEngine.js'), 'utf8');
            assert.ok(ab.includes('if (!this._factorSellFilterCfg && !_detectionLeg) return { blocked: false, rule: null, info: null };'));
            assert.ok(ab.includes('judgeSellGateLayer(this._factorSellFilterCfg, factors, strategy, this._sellPointTypeActiveById, this._sellPointTypePolicyById)'));
        });
}

console.log(`\n疑似弱庄币体系单测：${passed} 通过，${failed} 失败`);
process.exit(failed > 0 ? 1 : 0);
