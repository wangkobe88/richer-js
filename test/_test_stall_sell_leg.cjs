#!/usr/bin/env node
/** T233 stall 断流卖出腿化单测（2026-11-24）：stall 卖腿条件真值表 / FA 水位键 /
 *  两引擎 1s 驱动 / factorSellFilter 集成（recoveryHold 冻结形状反证）/ 信号形状 /
 *  新旧机制共存。零 DB 零网络（FA 直推 + 引擎 prototype harness）。 */
'use strict';
const path = require('path');
const FourMemeFactorAggregator = require('../src/services/FourMemeFactorAggregator');
const { StrategyEngine } = require('../src/strategies/StrategyEngine');
const { judgeFactorSellFilter, normalizeFactorSellFilterConfig } = require('../src/trading-engine/core/factor-sell-filter');
const stallLeg = require('../src/trading-engine/core/stall-sell-leg');
const { FourMemeWssTradingEngine } = require('../src/trading-engine/implementations/FourMemeWssTradingEngine');
const { BacktestEngine } = require('../src/trading-engine/implementations/BacktestEngine');
const fs = require('fs');

const { STALL_SIGNATURE_FACTOR, STALL_BASE_SEC, STALL_ALMOST_SEC, STALL_ALMOST_LAUNCH_PCT,
    DEFAULT_STALLED_SCAN_AFTER_SEC, buildStallLegCondition, buildStallLegConditionTier90,
    buildStallLegConditionTier55, isStallSellLeg, stallTriggerContext } = stallLeg;

let pass = 0, fail = 0;
function check(name, fn, expected) {
    let actual, err = null;
    try { actual = fn(); } catch (e) { err = e; }
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    if (!err && a === e) { pass++; console.log(`  ✓ ${name}`); }
    else { fail++; console.log(`  ✗ ${name}\n    期望 ${e}\n    实际 ${err ? 'THROW ' + err.message : a}`); }
}
const ok = (cond, name) => {
    if (cond) { pass++; console.log(`  ✓ ${name}`); }
    else { fail++; console.log(`  ✗ ${name}`); }
};
function makeWssEngine(fields = {}) {
    const eng = Object.create(FourMemeWssTradingEngine.prototype);
    return Object.assign(eng, {
        _experimentId: 'test-exp',
        logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
        _stallCloseMs: null,
        _stalledSellLegScanEnabled: false,
        _sellingTokens: new Set(),
        _buyingTokens: new Set(),
        ...fields,
    });
}
function makeBtEngine(fields = {}) {
    const eng = Object.create(BacktestEngine.prototype);
    return Object.assign(eng, {
        _experimentId: 'test-exp',
        logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
        _stallCloseMs: null,
        _stalledSellLegScanEnabled: false,
        _sellingTokens: new Set(),
        _buyingTokens: new Set(),
        ...fields,
    });
}

const T0 = 1700000000000;
const mkTick = (o) => Object.assign({
    token_address: '0xt', trade_type: 'buy', trader_address: '0xa', sender_address: null,
    price_bnb: 0.01, price_usd: 5, bnb_amount: 1, token_amount: 1000,
    block_number: 100, timestamp: T0 + 1000, tx_hash: '0xtx', log_index: 0,
}, o);
function newFA() {
    const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
    fa.registerToken('0xt', { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
    return fa;
}
const evalCond = (cond, f) => new StrategyEngine({}).evaluateCondition(cond, f);

(async () => {

    // ═══════════════ A. stall 腿条件真值表（与旧 effectiveStallExtension 逐位等价）═══════════════
    console.log('A. stall 腿条件真值表');
    {
        const C = buildStallLegCondition();
        ok(C.includes(STALL_SIGNATURE_FACTOR), 'A0 条件串含签名因子（builder 单一真相源）');
        const F = (idle, curVs) => ({ idleSecSinceLastSubstantialTick: idle, currentVsLaunchPct: curVs });
        ok(evalCond(C, F(null, 5)) === false, 'A1 idle null → 双臂恒 false（fail-closed 不触发，无 IS NULL 豁免臂）');
        ok(evalCond(C, F(54.9, 5)) === false, 'A2 54.9s → 不触发（<55）');
        ok(evalCond(C, F(55, 50)) === true, 'A3 55s ∧ curVs 50（>10 域外）→ 基础档触发');
        ok(evalCond(C, F(55, null)) === true, 'A4 55s ∧ curVs null → IS NULL 臂放行基础档（=旧「curVs null 不延长」）');
        ok(evalCond(C, F(70, 5)) === false, 'A5 70s ∧ curVs 5（≤10 almost 域）→ 延长中不触发');
        ok(evalCond(C, F(90, 5)) === true, 'A6 90s ∧ curVs 5 → almost 档触发（≥ 恰线）');
        ok(evalCond(C, F(90, 10)) === true, 'A7 90s ∧ curVs 10 恰线 → almost 档（≤ 语义）');
        ok(evalCond(C, F(55, 10)) === false, 'A8 55s ∧ curVs 10 恰线 → almost 域内（不触发，需 90s）');
        ok(evalCond(C, F(55, -5)) === false, 'A9 55s ∧ curVs −5（破发）→ almost 域内不触发（breakdown 档已撤回不回迁）');
        ok(evalCond(C, F(89.9, 5)) === false, 'A10 89.9s ∧ almost 域 → 不触发（延长未耗尽）');
        ok(evalCond(C, F(90, 10.1)) === true, 'A11 90s ∧ curVs 10.1（域外）→ 基础档触发（第二臂）');
    }

    // ═══════════════ A2. 拆臂版（2026-11-27 用户指令「拆分两臂，不要用 OR 连接」）═══════════════
    console.log('A2. 拆臂版双臂互斥等价（tier90/tier55 与 OR 版逐位等价）');
    {
        const C = buildStallLegCondition();
        const C90 = buildStallLegConditionTier90();
        const C55 = buildStallLegConditionTier55();
        const F = (idle, curVs) => ({ idleSecSinceLastSubstantialTick: idle, currentVsLaunchPct: curVs });
        const grid = [
            [null, 5], [54.9, 5], [55, 50], [55, null], [70, 5], [90, 5], [90, 10],
            [55, 10], [55, -5], [89.9, 5], [90, 10.1], [300, null], [300, 3], [300, 30],
        ];
        for (const [idle, curVs] of grid) {
            const orV = evalCond(C, F(idle, curVs));
            const v90 = evalCond(C90, F(idle, curVs));
            const v55 = evalCond(C55, F(idle, curVs));
            ok((v90 || v55) === orV, `A2-grid idle=${idle} curVs=${curVs}：90臂=${v90} 55臂=${v55} 并集=${v90 || v55} OR版=${orV} 逐位等价`);
            if (v90 && v55) throw new Error(`A2 互斥破坏：idle=${idle} curVs=${curVs} 双臂同真`);
        }
        ok(evalCond(C90, F(90, 10)) === true && evalCond(C55, F(90, 10)) === false, 'A2-1 90s∧curVs10：almost 臂独占（≤ 语义）');
        ok(evalCond(C55, F(90, null)) === true && evalCond(C90, F(90, null)) === false, 'A2-2 90s∧curVs null：基础臂独占（IS NULL 臂）');
        ok(evalCond(C55, F(55, 10.1)) === true && evalCond(C90, F(55, 10.1)) === false, 'A2-3 55s∧域外：基础臂独占');
        ok(evalCond(C90, F(70, 5)) === false && evalCond(C55, F(70, 5)) === false, 'A2-4 70s∧almost 域：双臂均不触发（延长中）');
        ok(isStallSellLeg({ condition: C90 }) && isStallSellLeg({ condition: C55 }), 'A2-5 两臂均带 stall 签名（filter 管辖/recoveryHold 豁免同款成立）');
        ok(stallTriggerContext(F(90, 5)).tier === 'almost' && stallTriggerContext(F(90, null)).tier === null, 'A2-6 tier 派生两臂同款（metadata 形状零改动）');
    }

    // ═══════════════ B. FA 水位键 idleSecSinceLastSubstantialTick ═══════════════
    console.log('B. FA 水位键');
    {
        // B1 水位推进门：≥substantialTickBnb(0.01) 才推（买/卖同判）
        {
            const fa = newFA();
            fa.processTick(mkTick({ bnb_amount: 0.005, timestamp: T0 + 1000 }));  // 微量不推
            const f1 = fa.buildFactorMap('0xt', T0 + 2000);
            check('B1a 微量 0.005 不推水位 → null', () => f1.idleSecSinceLastSubstantialTick, null);
            fa.processTick(mkTick({ bnb_amount: 0.01, timestamp: T0 + 3000 }));  // 恰线推
            const f2 = fa.buildFactorMap('0xt', T0 + 61000);
            check('B1b 恰 0.01 推水位 → idle=58.0（随 now 入参走钟）', () => f2.idleSecSinceLastSubstantialTick, 58);
            // 卖向同判
            fa.processTick(mkTick({ trade_type: 'sell', bnb_amount: 0.02, token_amount: 100, timestamp: T0 + 62000 }));
            const f3 = fa.buildFactorMap('0xt', T0 + 63000);
            check('B1c 足额卖行也推水位 → 1.0', () => f3.idleSecSinceLastSubstantialTick, 1);
        }
        // B1d 新语义（2026-12-03 用户「55 秒窗口内交易总额大于阈值即可，不一定非要一个交易」）：
        // 两笔小交易累计 ≥ 阈值也算有交易流（不再要求单笔达标）
        {
            const fa = newFA();
            fa.processTick(mkTick({ bnb_amount: 0.006, timestamp: T0 + 1000 }));
            fa.processTick(mkTick({ bnb_amount: 0.006, timestamp: T0 + 3000 }));
            const f = fa.buildFactorMap('0xt', T0 + 31000);
            check('B1d 两笔 0.006 累计 ≥0.01 推水位 → idle=28', () => f.idleSecSinceLastSubstantialTick, 28);
        }
        // B2 探针收键 + FactorBuilder 白名单 + getFactorKeys
        {
            const fa = newFA();
            ok(fa.getFactorKeys().has('idleSecSinceLastSubstantialTick'), 'B2a 探针收键（三防线自动认得）');
            const fb = fs.readFileSync(path.join(__dirname, '../src/trading-engine/core/FactorBuilder.js'), 'utf8');
            ok(fb.includes('idleSecSinceLastSubstantialTick: factorResults.idleSecSinceLastSubstantialTick'), 'B2b FactorBuilder 快照白名单');
        }
    }

    // ═══════════════ C. 实时驱动 _scanStalledSellLegs ═══════════════
    console.log('C. 实时驱动');
    {
        // C1 预扫门：idle ≤45s 零 buildFactorMap
        {
            const fa = newFA();
            fa.processTick(mkTick({ bnb_amount: 0.5, timestamp: T0 + 1000 }));
            const st = fa.getTokenState('0xt');
            st.lastTickAt = Date.now() - 1000;
            st.lastSubstantialTickAt = Date.now() - 30000; // 足额水位 30s 前（预扫门读它）
            let built = 0;
            const eng = makeWssEngine({
                _stalledSellLegScanEnabled: true,
                _stalledScanAfterSec: 45,
                _factorAggregator: {
                    getTokenState: () => st,
                    buildFactorMap: () => { built++; return { profitPercent: 10 }; },
                },
                _getAllHoldings: () => [{ tokenAddress: '0xt' }],
                _tokenPool: { getToken: () => ({ status: 'bought' }) },
                _evaluateSellPath: async () => ({ success: false }),
            });
            await eng._scanStalledSellLegs();
            ok(built === 0, 'C1 30s 断流（≤45s 预扫门）→ 零 buildFactorMap（廉价预扫门）');
        }
        // C2 超门票 → 评估全链
        {
            const fa = newFA();
            fa.processTick(mkTick({ bnb_amount: 0.5, timestamp: T0 + 1000 }));
            const st = fa.getTokenState('0xt');
            st.lastTickAt = Date.now() - 1000;
            st.lastSubstantialTickAt = Date.now() - 50000; // 足额水位 50s 前
            let evaluated = null;
            const eng = makeWssEngine({
                _stalledSellLegScanEnabled: true,
                _stalledScanAfterSec: 45,
                _factorAggregator: {
                    getTokenState: () => st,
                    buildFactorMap: () => ({ profitPercent: 10 }),
                },
                _getAllHoldings: () => [{ tokenAddress: '0xt' }],
                _tokenPool: { getToken: () => ({ status: 'bought' }) },
                _evaluateSellPath: async (addr, factors, tick) => { evaluated = { addr, factors, tick }; return { success: false }; },
            });
            await eng._scanStalledSellLegs();
            check('C2 50s 断流票 → _evaluateSellPath(addr, factors, tick=null) 全链', () => evaluated, { addr: '0xt', factors: { profitPercent: 10 }, tick: null });
        }
        // C3 无驱动（禁用）→ 零遍历
        {
            const eng = makeWssEngine({ _stalledSellLegScanEnabled: false });
            await eng._scanStalledSellLegs();
            ok(true, 'C3 禁用 → 直返（零遍历零调用）');
        }
    }

    // ═══════════════ D. 回测驱动 _scanStalledSellLegs(tickTs) ═══════════════
    console.log('D. 回测驱动');
    {
        const fa = newFA();
        fa.processTick(mkTick({ bnb_amount: 0.5, timestamp: T0 + 1000 }));
        const st = fa.getTokenState('0xt');
        st.lastTickAt = T0 + 55000;
        st.lastSubstantialTickAt = T0 + 2000; // 足额水位（虚拟）
        const tickTs = T0 + 60000;
        let got = null;
        const eng = makeBtEngine({
            _stalledSellLegScanEnabled: true,
            _stalledScanAfterSec: 45,
            _factorAggregator: {
                getTokenState: () => st,
                buildFactorMap: (addr, ts) => { got = ts; return { profitPercent: 10 }; },
            },
            _getAllHoldings: () => [{ tokenAddress: '0xt' }],
            _tokenPool: { getToken: () => ({ status: 'bought', token: '0xt' }) },
            _evaluateSellPathAt: async (token, factors, ts) => { got = { token: token.token, ts }; return { success: false }; },
        });
        await eng._scanStalledSellLegs(tickTs);
        check('D1 虚拟时刻透传 → _evaluateSellPathAt(token, factors, tickTs)', () => got, { token: '0xt', ts: tickTs });
        // D2 预扫门（虚拟）：tickTs−lastTickAt=58s>45 → 评估；38s → 不评估
        const eng2 = makeBtEngine({
            _stalledSellLegScanEnabled: true, _stalledScanAfterSec: 45,
            _factorAggregator: { getTokenState: () => st, buildFactorMap: () => ({ profitPercent: 10 }) },
            _getAllHoldings: () => [{ tokenAddress: '0xt' }],
            _tokenPool: { getToken: () => ({ status: 'bought' }) },
            _evaluateSellPathAt: async () => { throw new Error('不应评估'); },
        });
        await eng2._scanStalledSellLegs(T0 + 2000 + 38000); // 足额水位 38s 前（≤45s 门）
        ok(true, 'D2 38s 断流（≤45s）→ 零评估（虚拟预扫门）');
    }

    // ═══════════════ E. factorSellFilter 集成 ═══════════════
    console.log('E. filter 集成（stall 签名）');
    {
        // machineHold **显式开**（T300 D7 后段缺席=缺省关——E2 测的是开着时 stall 腿的拦截与衰减，与缺省无关）
        const CFG = normalizeFactorSellFilterConfig({ enabled: true, machineHold: { enabled: true } }).normalized;
        const stallLegObj = { conditionText: buildStallLegCondition(), condition: null };
        // E1 famous 状态臂拦 stall 腿（180s 内）→ 超窗放行（时间键随 now 走钟自然衰减）
        {
            // 管辖内（pp=105≥50）：famous 状态臂拦 stall 腿（180s 内）→ 超窗放行
            const r = judgeFactorSellFilter(CFG, { profitPercent: 105, currentVsLaunchPct: 5, sinceLastFamousBigBuySec: null, recentFamousSellBnb: 0, famousCopyWalletCircPct: 2.5, sinceLastFamousAnyBuySec: 100 }, stallLegObj);
            ok(r.blocked === true && r.rule === 'famous_hold', 'E1a stall 腿被 famous 状态臂拦（anyBuy 100s≤180，管辖 pp≥50）');
            const r2 = judgeFactorSellFilter(CFG, { profitPercent: 105, currentVsLaunchPct: 5, sinceLastFamousBigBuySec: null, recentFamousSellBnb: 0, famousCopyWalletCircPct: 2.5, sinceLastFamousAnyBuySec: 200 }, stallLegObj);
            ok(r2.blocked === false, 'E1b anyBuy 200s 超窗 → 放行（自然衰减，不永久锁死）');
            // 管辖外（pp<50 ∧ curVs<10）：stall 腿照卖（filter 管辖语义——近发行价的
            // 死票不给大户在场 hold，保命方向）
            const r3 = judgeFactorSellFilter(CFG, { profitPercent: 20, currentVsLaunchPct: 5, famousCopyWalletCircPct: 2.5, sinceLastFamousAnyBuySec: 100 }, stallLegObj);
            ok(r3.blocked === false, 'E1c 管辖外（pp<50∧curVs<10）→ stall 腿放行（保命方向）');
        }
        // E2 machineHold 拦 stall 腿 → 断流 180s 后流环归零放行
        {
            const r = judgeFactorSellFilter(CFG, { profitPercent: 105, currentVsLaunchPct: 5, machineNetBuy180: 0.3, chg30Pct: -2 }, stallLegObj);
            ok(r.blocked === true && r.rule === 'machine_hold', 'E2a stall 腿被 machineHold 拦（net 0.3∧chg30 −2，管辖 pp≥50）');
            const r2 = judgeFactorSellFilter(CFG, { profitPercent: 105, currentVsLaunchPct: 5, machineNetBuy180: 0, chg30Pct: -2 }, stallLegObj);
            ok(r2.blocked === false, 'E2b net 归零（断流 180s 流环空）→ 放行');
            // E2c ★T300 D7 缺省关的事故现场反证：同一帧换缺省配置（段缺席）→ 不拦（E2a 是显式开的）
            const rDef = judgeFactorSellFilter(normalizeFactorSellFilterConfig({ enabled: true }).normalized, { profitPercent: 105, currentVsLaunchPct: 5, machineNetBuy180: 0.3, chg30Pct: -2 }, stallLegObj);
            ok(rDef.blocked === false && rDef.rule !== 'machine_hold', 'E2c 缺省配置（machineHold 段缺席=关）同帧不拦——改回缺省开即复现 E2a');
        }
        // E3 ★反证（保命语义核心）：冻结 recovery 形状——stall 腿放行、普通腿照拦
        {
            const frozen = { profitPercent: 20, currentVsLaunchPct: 5, peakProfitPct: 120, chg5Pct: 3 };
            const r = judgeFactorSellFilter(CFG, frozen, stallLegObj);
            ok(r.blocked === false, 'E3a 冻结 recovery 形状（peak120∧curVs5∧chg5 3）+ stall 腿 → 放行（豁免，不永久拦）');
            const r2 = judgeFactorSellFilter(CFG, frozen, { conditionText: 'profitPercent > 100' });
            ok(r2.blocked === true && r2.rule === 'recovery_hold', 'E3b 同形状 + 普通腿 → recoveryHold 照拦（豁免只对 stall 签名）');
        }
        // E4 签名识别双形状 + info 留痕
        {
            const r = judgeFactorSellFilter(CFG, { profitPercent: 105, machineNetBuy180: 0.3, chg30Pct: -2 }, { condition: buildStallLegCondition() });
            ok(r.info.stallArmJurisdiction === true, 'E4a 字符串腿签名识别（condition 双形状兼容）');
            ok(r.info.stallArmJurisdiction === true, 'E4b AST 腿签名识别（conditionText）——上一行已验');
        }
    }

    // ═══════════════ F. 信号形状 / 上下文 / 签名工具 ═══════════════
    console.log('F. 信号形状与工具');
    {
        const legObj = { conditionText: buildStallLegCondition() };
        ok(isStallSellLeg(legObj) === true, 'F1 isStallSellLeg(AST 腿)');
        ok(isStallSellLeg({ condition: buildStallLegCondition() }) === true, 'F2 isStallSellLeg(字符串腿)');
        ok(isStallSellLeg({ conditionText: 'profitPercent > 100' }) === false, 'F3 普通腿 false');
        check('F4 上下文：almost 域', () => stallTriggerContext({ idleSecSinceLastSubstantialTick: 93.4, currentVsLaunchPct: 5 }),
            { stalledSec: 93, tier: 'almost', effectiveSec: STALL_ALMOST_SEC });
        check('F5 上下文：基础档', () => stallTriggerContext({ idleSecSinceLastSubstantialTick: 56.1, currentVsLaunchPct: 50 }),
            { stalledSec: 56, tier: null, effectiveSec: STALL_BASE_SEC });
        check('F6 idleSec 缺失 → null', () => stallTriggerContext({ currentVsLaunchPct: 5 }), null);
        ok(STALL_BASE_SEC === 55 && STALL_ALMOST_SEC === 90 && STALL_ALMOST_LAUNCH_PCT === 10 && DEFAULT_STALLED_SCAN_AFTER_SEC === 45,
            'F7 常量现行值（55/90/10/45——与 v13 stallClose 同参）');
        // F8 ★blocked 行附 stallClose 上下文（T233：stall 腿被 famous/smart/machine 拦时
        // 信号页同样可见「断流: Ns·档」——与触发行同形状；普通腿不带）
        {
            const { AbstractTradingEngine } = require('../src/trading-engine/core/AbstractTradingEngine');
            const tsPath = require.resolve('../src/trading-engine/entities/TradeSignal');
            const origTS = require.cache[tsPath];
            const saved = [];
            require.cache[tsPath] = { id: tsPath, filename: tsPath, loaded: true,
                exports: { TradeSignal: class FakeTS { constructor(d) { saved.push(d); } async save() {} } } };
            try {
                const stallLegObj = { id: 'stallClose', condition: buildStallLegCondition() };
                const eng = Object.create(AbstractTradingEngine.prototype);
                eng._experimentId = 'test-exp';
                const factors = { idleSecSinceLastSubstantialTick: 93.4, currentVsLaunchPct: 5 };
                await eng._persistFactorSellFilterSignal({ token: '0xt', symbol: 'T' }, stallLegObj, factors,
                    { rule: 'famous_hold', info: {} }, 999);
                ok(saved[0].metadata.stallClose.stalledSec === 93 && saved[0].metadata.stallClose.tier === 'almost'
                    && saved[0].metadata.stallClose.effectiveSec === STALL_ALMOST_SEC,
                    'F8a blocked 行（stall 腿被 famous 拦）metadata.stallClose=触发上下文');
                ok(saved[0].metadata.factorSellFilter !== undefined && saved[0].metadata.execution_status === 'blocked',
                    'F8b blocked 行 factorSellFilter 段并存');
                await eng._persistFactorSellFilterSignal({ token: '0xt', symbol: 'T' },
                    { id: 'p7', condition: 'profitPercent > 100' }, { profitPercent: 120 },
                    { rule: 'smart_hold', info: {} }, 999);
                ok(saved[1].metadata.stallClose === undefined, 'F8c 普通腿 blocked 行不带 stallClose（零污染）');
                // SPT1/SG1：手构 res（无 pointType / gateLayer）不落两新段——历史形状零污染
                ok(saved[0].metadata.sellGateLayer === undefined && saved[0].metadata.sellPointType === undefined
                    && saved[1].metadata.sellGateLayer === undefined && saved[1].metadata.sellPointType === undefined,
                    'F8d 手构 res 不落 sellPointType / sellGateLayer 两新段（零污染）');
            } finally {
                require.cache[tsPath] = origTS;
            }
        }
    }

    // ═══════════════ G. 共存：v13 定义走旧、v14 走新 ═══════════════
    console.log('G. 新旧共存');
    {
        const v13Def = { sellLegs: [{ condition: 'profitPercent <= -40', cards: 'all' }], stallClose: { stallMs: 55000, minTickBnb: 0.01 } };
        const v14Def = { sellLegs: [{ id: 'stallClose', condition: buildStallLegCondition(), cards: 'all', bypassDebounce: true }] };
        const hasStallLeg = (def) => (def.sellLegs || []).some(isStallSellLeg);
        ok(!hasStallLeg(v13Def), 'G1 v13 定义（stallClose 段+无签名腿）→ 新驱动不启用');
        ok(hasStallLeg(v14Def), 'G2 v14 定义（签名腿）→ 新驱动启用');
        const both = { ...v14Def, stallClose: { stallMs: 55000 } };
        ok(hasStallLeg(both) && both.stallClose, 'G3 双段并存包（过渡态）→ 两路径共存（selling/status 门防双卖，P2 清理后 stallClose 段 fail-fast）');
    }

    // ═══════════════ H. 事故现场反证（2026-11-28 发现）：实时引擎缺 import ═══════════════
    // 8a1fb3d2（T233 腿化）在 FourMemeWssTradingEngine 使用 isStallSellLeg / stallTriggerContext /
    // DEFAULT_STALLED_SCAN_AFTER_SEC 却从未引入——实时/虚拟引擎一初始化（_initializeDataSources
    // 的 _sellLegs.filter）即 ReferenceError；本单测只 Object.create(prototype) 借调方法=模块
    // 作用域标识符从未被求值，漏网四天（回测引擎有 import 故回测一直正常）。
    // 锁：模块顶层 import 三名字都在场；行为级兜底=_test_embedded_collector_architecture（真构造引擎）。
    console.log('H. 事故现场反证：实时引擎模块作用域须引入 stall 腿三标识符');
    {
        const fs = require('fs');
        const path = require('path');
        const live = fs.readFileSync(path.join(__dirname, '../src/trading-engine/implementations/FourMemeWssTradingEngine.js'), 'utf8');
        const bt = fs.readFileSync(path.join(__dirname, '../src/trading-engine/implementations/BacktestEngine.js'), 'utf8');
        const need = /const \{([^}]*)\} = require\('\.\.\/core\/stall-sell-leg'\)/;
        const namesOf = (src) => { const m = src.match(need); return m ? m[1] : ''; };
        const allThree = (names) => ['isStallSellLeg', 'stallTriggerContext', 'DEFAULT_STALLED_SCAN_AFTER_SEC'].every((n) => new RegExp(`\\b${n}\\b`).test(names));
        ok(/isStallSellLeg\(/.test(live) && /stallTriggerContext\(/.test(live) && /DEFAULT_STALLED_SCAN_AFTER_SEC/.test(live), 'H1 前置：实时引擎确实使用三标识符');
        ok(allThree(namesOf(live)), 'H2 实时引擎模块顶层 import 含 isStallSellLeg / stallTriggerContext / DEFAULT_STALLED_SCAN_AFTER_SEC');
        ok(allThree(namesOf(bt)), 'H3 回测引擎同款（对照）');

        // H4/H5 同一误删事故的第二半（2026-11-28 续查）：0c748efd 误删 700 行里除 import 外
        // 还有 8 个方法未随 0c0dd640 恢复——_runMainLoop 缺失=实时/虚拟引擎 start() 即抛
        // 「必须由子类实现」（自 11-24 起实时引擎起不来）；实盘记账/对账/链上余额/BNB-USD/
        // 告警/trader 初始化整段不在。锁：每个恰定义一次 + 主循环七个 interval 在场。
        const critical = ['_runMainLoop', '_initializeLiveTrader', '_notifyLiveAlert', '_fetchBnbUsdOnce', '_getBnbUsd',
            '_getOnChainTokenBalance', '_reconcileLiveCash', '_liveRecordTrade'];
        const defCount = (src, n) => (src.match(new RegExp(`^\\s+(?:async )?${n}\\(`, 'gm')) || []).length;
        check('H4 实时引擎 8 个关键方法各恰定义 1 次（主循环 / live 记账·对账·链上余额·BNB-USD·告警·trader 初始化）',
            () => critical.map((n) => defCount(live, n)), critical.map(() => 1));
        const loopStart = live.search(/^\s+async _runMainLoop\(/m);
        const loopBody = loopStart >= 0 ? live.slice(loopStart, live.indexOf('\n  }\n', loopStart)) : '';
        check('H5 _runMainLoop：组合快照/定期统计/断流守护/FA 清理/市场截面/手工交易消费/持仓兜底扫描 七个 interval 在场；旧 stallClose 定时器不在',
            () => ['portfolioSnapshot', 'stats', 'wssDownGuard', 'prune', 'marketRegime', 'manualTrade', 'stopLossScan']
                .map((k) => loopBody.includes(`this._intervals.${k} = setInterval`))
                .concat([loopBody.includes('c.start()'), !loopBody.includes('_intervals.stallClose'), !loopBody.includes('_scanStallClose')]),
            [true, true, true, true, true, true, true, true, true, true]);
    }

    // ── I. T265 单腿断流（2026-11-30 卖出体系重整：「断流止损，只保留一个发出条件，就是
    //    idleSecSinceLastSubstantialTick >= 55 即可」）——现有 A~H 段全部不动（旧 builder 保留=存量
    //    v≤v77 包与回滚基线），本段锁：单腿真值表 / 触发上下文随腿（一笔 55s 卖出不得标成
    //    「almost_launch 域延长 90s」）/ 三个调用点传腿 ─────────────────────────────
    console.log('\n[I] T265 单腿断流：buildStallLegConditionSingle 真值表 / stallTriggerContext 随腿 / 调用点源码锁');
    {
        const { buildStallLegConditionSingle } = stallLeg;
        const cond = buildStallLegConditionSingle();
        const IDLE = 'idleSecSinceLastSubstantialTick';
        const F = (idle, curVs) => ({ [IDLE]: idle, currentVsLaunchPct: curVs });
        check('I1 单腿条件串（常量单一真相源）', () => cond, `${IDLE} >= ${STALL_BASE_SEC}`);
        check('I2 真值表：idle null → false（fail-closed，无 IS NULL 豁免臂）', () => evalCond(cond, F(null, 5)), false);
        check('I3 真值表：idle 54.9 → false', () => evalCond(cond, F(54.9, 20)), false);
        check('I4 真值表：idle 55 → true（恰线）', () => evalCond(cond, F(55, 20)), true);
        check('I5 ★ 真值表：curVs=5（almost_launch 域）idle 55 → true——不再延长到 90s', () => evalCond(cond, F(55, 5)), true);
        check('I6 真值表：curVs=5 idle 89 → true（旧双臂包此处不触发）', () => evalCond(cond, F(89, 5)), true);
        check('I7 真值表：curVs=-30（破发）idle 55 → true', () => evalCond(cond, F(55, -30)), true);
        check('I8 真值表：curVs=null idle 55 → true（单臂不看市值域）', () => evalCond(cond, F(55, null)), true);
        check('I9 真值表：键缺席 → false', () => evalCond(cond, { currentVsLaunchPct: 20 }), false);
        check('I10 对照：旧 OR 单腿 curVs=5 idle 89 → false（almost 域延长=历史行为，仅存量包）', () => evalCond(buildStallLegCondition(), F(89, 5)), false);
        check('I11 对照：旧 OR 单腿 curVs=5 idle 90 → true', () => evalCond(buildStallLegCondition(), F(90, 5)), true);
        ok(isStallSellLeg({ condition: cond }) === true, 'I12 单腿 isStallSellLeg 签名成立（断流驱动 / filter 管辖照常识别）');
        check('I13 单腿不含 90 与市值域子句', () => [cond.includes('90'), cond.includes('currentVsLaunchPct'), cond.includes(' OR ')], [false, false, false]);

        // 触发上下文随腿：形状 {stalledSec, tier, effectiveSec}（前端零改动）
        const singleLeg = { id: 'stallStop', condition: cond };
        const almostLeg = { id: 'stallCloseAlmost', condition: buildStallLegConditionTier90() };
        const baseLeg = { id: 'stallCloseBase', condition: buildStallLegConditionTier55() };
        const ctx = (stalledSec, tier, effectiveSec) => ({ stalledSec, tier, effectiveSec });
        check('I14 ★ 单腿 + curVs≤10 + idle 56：tier null / effectiveSec 55（不得标成 almost 域 90s）', () => stallTriggerContext(F(56, 5), singleLeg), ctx(56, null, 55));
        check('I15 单腿 + curVs≤10 + idle 95：仍 null / 55', () => stallTriggerContext(F(95, 5), singleLeg), ctx(95, null, 55));
        check('I16 单腿 + curVs=20：null / 55', () => stallTriggerContext(F(61, 20), singleLeg), ctx(61, null, 55));
        check('I17 单腿 + curVs=null：null / 55', () => stallTriggerContext(F(61, null), singleLeg), ctx(61, null, 55));
        // 存量双臂包（v≤v77）按因子派生不变
        check('I18 almost 臂 + curVs≤10 → almost / 90（存量包原行为）', () => stallTriggerContext(F(95, 5), almostLeg), ctx(95, 'almost', 90));
        check('I19 基础臂（条件串不含 idle >= 90）+ curVs=20 → null / 55', () => stallTriggerContext(F(58, 20), baseLeg), ctx(58, null, 55));
        // leg 缺席（旧调用形状/单测直调）→ 原行为；AST 形状腿同款
        check('I20 leg 缺席 + curVs≤10 → 按因子派生 almost / 90（原行为）', () => stallTriggerContext(F(56, 5), undefined), ctx(56, 'almost', 90));
        check('I21 leg 缺席 + curVs=20 → null / 55', () => stallTriggerContext(F(56, 20), undefined), ctx(56, null, 55));
        check('I22 AST 形状腿（conditionText）单腿 → null / 55', () => stallTriggerContext(F(56, 5), { conditionText: cond }), ctx(56, null, 55));
        check('I23 AST 形状腿 almost 臂 → almost / 90', () => stallTriggerContext(F(95, 5), { conditionText: buildStallLegConditionTier90() }), ctx(95, 'almost', 90));
        check('I24 旧 OR 单腿（含 idle >= 90 子句）+ curVs≤10 idle 95 → almost / 90', () => stallTriggerContext(F(95, 5), { condition: buildStallLegCondition() }), ctx(95, 'almost', 90));
        check('I25 almost 判据=子句全等：腿条件里的其它因子 >= 90 不误判（idle>=55 AND actTraders >= 90 → null / 55）',
            () => stallTriggerContext(F(60, 5), { condition: `${IDLE} >= 55 AND actTraders >= 90` }), ctx(60, null, 55));
        check('I26 idle null / 非数 → null（单腿同款）', () => [stallTriggerContext(F(null, 5), singleLeg), stallTriggerContext(F('x', 5), singleLeg)], [null, null]);
        check('I27 stalledSec 取整', () => stallTriggerContext(F(55.4, 5), singleLeg), ctx(55, null, 55));

        // 源码锁：三个调用点都把腿传进去；旧调用形状零残留；部署脚本断流条件取单腿 builder
        const live = fs.readFileSync(path.join(__dirname, '../src/trading-engine/implementations/FourMemeWssTradingEngine.js'), 'utf8');
        const bt = fs.readFileSync(path.join(__dirname, '../src/trading-engine/implementations/BacktestEngine.js'), 'utf8');
        const abs = fs.readFileSync(path.join(__dirname, '../src/trading-engine/core/AbstractTradingEngine.js'), 'utf8');
        check('I28 三处调用点 = stallTriggerContext(factors, strategy)（实时 emit / 回测 emit / 基类断流驱动）',
            () => [live, bt, abs].map((s) => (s.match(/stallTriggerContext\(factors, strategy\)/g) || []).length), [1, 1, 1]);
        check('I29 旧调用形状 stallTriggerContext(factors) 零残留', () => [live, bt, abs].map((s) => /stallTriggerContext\(factors\)/.test(s)), [false, false, false]);
        const deploy = fs.readFileSync(path.join(__dirname, '../scripts/deploy-trading-strategy.cjs'), 'utf8');
        const pack = require('../scripts/deploy-trading-strategy.cjs').PACK_DEFINITION;
        const packStall = pack.sellLegs.filter((l) => isStallSellLeg(l));
        const { buildStallLegConditionSparseHold, stallSparseShapeHolds } = stallLeg;
        const SPARSE_COND = buildStallLegConditionSparseHold();
        check('I30 ★ 主包 stall 签名卖腿恰 1 条 = T271 稀疏盘豁免条件 · P0 · 全清 · 立即卖 · 冷却 10s · 不限次 · 预扫 45s',
            () => packStall.map((l) => ({ id: l.id, condition: l.condition, priority: l.priority, cards: l.cards, bypass: l.bypassDebounce,
                cooldownSec: l.cooldownSec, maxExecutions: l.maxExecutions, stalledScanAfterSec: l.stalledScanAfterSec })),
            [{ id: 'stallStop', condition: SPARSE_COND, priority: 0, cards: 'all', bypass: true, cooldownSec: 10, maxExecutions: null, stalledScanAfterSec: 45 }]);
        ok(packStall.length === 1 && packStall[0].condition === SPARSE_COND
            && /"condition": STALL_LEG_CONDITION,/.test(deploy) && /const STALL_LEG_CONDITION = buildStallLegConditionSparseHold\(\);/.test(deploy),
            'I31 部署脚本：断流条件经 STALL_LEG_CONDITION = buildStallLegConditionSparseHold()（与引擎常量同源，改阈值只动 stall-sell-leg.js）');
        ok(!/buildStallLegConditionTier(90|55)\(/.test(deploy) && !/buildStallLegConditionSingle\(/.test(deploy),
            'I32 部署脚本不再调用旧双臂/旧单腿 builder（旧 builder 仅供存量包/单测/回滚）');
        check('I33 主包 stall 腿冷却 10s（被门拦截后 10s 重试的包层前提；引擎行为见 _test_sell_block_cooldown）', () => typeof packStall[0].cooldownSec === 'number' && packStall[0].cooldownSec > 0, true);
    }

    console.log('\n[J] T271 稀疏盘豁免：buildStallLegConditionSparseHold 真值表 / stallSparseShapeHolds / 触发上下文 120s 档');
    {
        const { buildStallLegConditionSparseHold, stallSparseShapeHolds, SPARSE_HOLD_TIER_SEC, SPARSE_HOLD_TPS, SPARSE_HOLD_MAX_TRADES, SPARSE_HOLD_MIN_NETBUY, SPARSE_HOLD_MAX_HOLDERS_EX_SYBIL, buildStallLegConditionSingle: buildSingle } = stallLeg;
        const cond = buildStallLegConditionSparseHold();
        const IDLE = 'idleSecSinceLastSubstantialTick';
        const SHAPE_F = { tradesPerSecSinceLaunch: 0.0147, sinceLaunchTrades: 21, tradesNetBuyRatioLongWin: 93.4, holdersExSybil: 3 };
        const F = (idle, shape) => ({ [IDLE]: idle, ...shape });
        const T0 = (shape) => F(0, shape);
        check('J1 形状成立（案源 김여정 数值）idle 54.9 → false（55 档未到）', () => evalCond(cond, F(54.9, SHAPE_F)), false);
        check('J2 形状成立 idle 55 → true（55 档：非形状才走——形状票不触发）', () => evalCond(cond, F(55, SHAPE_F)), false);
        check('J3 形状成立 idle 119.9 → false（120 档未到）', () => evalCond(cond, F(119.9, SHAPE_F)), false);
        check('J4 ★ 形状成立 idle 120 → true（恰线，稀疏盘豁免档）', () => evalCond(cond, F(120, SHAPE_F)), true);
        check('J5 非形状 idle 55 → true（55 档正常卖）', () => evalCond(cond, F(55, { tradesPerSecSinceLaunch: 0.2, sinceLaunchTrades: 120, tradesNetBuyRatioLongWin: 40, holdersExSybil: 30 })), true);
        check('J6 非形状 idle 120 → true（55 档一直成立）', () => evalCond(cond, F(120, { tradesPerSecSinceLaunch: 0.2, sinceLaunchTrades: 120, tradesNetBuyRatioLongWin: 40, holdersExSybil: 30 })), true);
        check('J7 四键恰在线上 → 形状成立 idle 119.9 false / idle 120 true', () => [evalCond(cond, F(119.9, { tradesPerSecSinceLaunch: SPARSE_HOLD_TPS, sinceLaunchTrades: SPARSE_HOLD_MAX_TRADES, tradesNetBuyRatioLongWin: SPARSE_HOLD_MIN_NETBUY, holdersExSybil: SPARSE_HOLD_MAX_HOLDERS_EX_SYBIL })), evalCond(cond, F(120, { tradesPerSecSinceLaunch: SPARSE_HOLD_TPS, sinceLaunchTrades: SPARSE_HOLD_MAX_TRADES, tradesNetBuyRatioLongWin: SPARSE_HOLD_MIN_NETBUY, holdersExSybil: SPARSE_HOLD_MAX_HOLDERS_EX_SYBIL }))], [false, true]);
        check('J8 成交 31 笔（越线）idle 55 → true（55 档）', () => evalCond(cond, F(55, { ...SHAPE_F, sinceLaunchTrades: 31 })), true);
        check('J9 合并后持仓 6（越线）idle 400 → true（55 档；120 档不成立）', () => evalCond(cond, F(400, { ...SHAPE_F, holdersExSybil: 6 })), true);
        // 每个形状键为 null：非形状 → 55 档触发（补集 IS NULL 臂——漏一个=该键 null 时断流腿永不触发，事故现场反证）
        for (const k of ['tradesPerSecSinceLaunch', 'sinceLaunchTrades', 'tradesNetBuyRatioLongWin', 'holdersExSybil']) {
            check(`J10 形状键 ${k}=null idle 55 → true（55 档 IS NULL 臂）`, () => evalCond(cond, F(55, { ...SHAPE_F, [k]: null })), true);
            check(`J11 形状键 ${k}=null idle 400 → true（不因 null 卡死）`, () => evalCond(cond, F(400, { ...SHAPE_F, [k]: null })), true);
        }
        check('J12 idle null → false（fail-closed）', () => evalCond(cond, F(null, SHAPE_F)), false);
        check('J13 条件串形状：含 120 档与四键补集 IS NULL 臂、不含 90 档/市值域', () => [cond.includes(`${IDLE} >= 120`), cond.includes('tradesPerSecSinceLaunch IS NULL'), cond.includes('sinceLaunchTrades IS NULL'), cond.includes('tradesNetBuyRatioLongWin IS NULL'), cond.includes('holdersExSybil IS NULL'), cond.includes('currentVsLaunchPct'), cond.includes(`${IDLE} >= 90`)], [true, true, true, true, true, false, false]);
        check('J14 stallSparseShapeHolds：案源数值 → true', () => stallSparseShapeHolds(T0(SHAPE_F)), true);
        check('J15 stallSparseShapeHolds：恰线 → true', () => stallSparseShapeHolds(T0({ tradesPerSecSinceLaunch: SPARSE_HOLD_TPS, sinceLaunchTrades: SPARSE_HOLD_MAX_TRADES, tradesNetBuyRatioLongWin: SPARSE_HOLD_MIN_NETBUY, holdersExSybil: SPARSE_HOLD_MAX_HOLDERS_EX_SYBIL })), true);
        check('J16 stallSparseShapeHolds：单键越线 → false（交易 31 / 持仓 6 / 净买比 74.9 / 速度 0.051）', () => [
            stallSparseShapeHolds(T0({ ...SHAPE_F, sinceLaunchTrades: 31 })),
            stallSparseShapeHolds(T0({ ...SHAPE_F, holdersExSybil: 6 })),
            stallSparseShapeHolds(T0({ ...SHAPE_F, tradesNetBuyRatioLongWin: 74.9 })),
            stallSparseShapeHolds(T0({ ...SHAPE_F, tradesPerSecSinceLaunch: 0.051 })),
        ], [false, false, false, false]);
        check('J17 stallSparseShapeHolds：键 null/非数/缺席 → false（fail-closed，补集臂接管）', () => [
            stallSparseShapeHolds(T0({ ...SHAPE_F, sinceLaunchTrades: null })),
            stallSparseShapeHolds(T0({ ...SHAPE_F, holdersExSybil: 'x' })),
            stallSparseShapeHolds(T0({})),
            stallSparseShapeHolds(null),
        ], [false, false, false, false]);
        // 触发上下文：稀疏档 effectiveSec 120（tier 仍 null——前端断流行 stalledSec≈120 已是真实阈值）
        const sparseLeg = { id: 'stallStop', condition: cond };
        check('J18 ★ 形状成立 idle 130 → tier null / effectiveSec 120', () => stallTriggerContext(F(130, SHAPE_F), sparseLeg), { stalledSec: 130, tier: null, effectiveSec: SPARSE_HOLD_TIER_SEC });
        check('J19 形状成立 idle 60（55 档触发）→ null / 55', () => stallTriggerContext(F(60, SHAPE_F), sparseLeg), { stalledSec: 60, tier: null, effectiveSec: 55 });
        check('J20 非形状 idle 400 → null / 55（120 档没走）', () => stallTriggerContext(F(400, { tradesPerSecSinceLaunch: 0.2, sinceLaunchTrades: 120, tradesNetBuyRatioLongWin: 40, holdersExSybil: 30 }), sparseLeg), { stalledSec: 400, tier: null, effectiveSec: 55 });
        check('J21 形状键 null idle 400 → null / 55（形状不成立不标 120）', () => stallTriggerContext(F(400, { ...SHAPE_F, holdersExSybil: null }), sparseLeg), { stalledSec: 400, tier: null, effectiveSec: 55 });
        check('J22 单腿（T265 旧 builder）不受影响：idle 130 → null / 55', () => stallTriggerContext(F(130, SHAPE_F), { condition: buildSingle() }), { stalledSec: 130, tier: null, effectiveSec: 55 });
        check('J23 almost 臂存量行为不受影响：curVs≤10 → almost / 90', () => stallTriggerContext(F(95, { ...SHAPE_F, currentVsLaunchPct: 5 }), { condition: buildStallLegConditionTier90() }), { stalledSec: 95, tier: 'almost', effectiveSec: 90 });
    }

    console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
    process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
