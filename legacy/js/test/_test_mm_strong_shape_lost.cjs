#!/usr/bin/env node
/**
 * 单测：T399 强势做市币严格形态持续监测（mmShapeBrokenStrictSec 因子 + 形态失位卖腿条件）——零 DB 零网络。
 *
 *   A 严格形态判据 isMmShapeAliveStrict 真值表 / 边界 / 缺证据 / 与宽松线区分
 *   B FA 严格状态机 _noteMmShapeStrictState / _mmShapeBrokenStrictSecAt：锁存 / 计时 / 恢复清零 / 缺证据清零 / 单调守卫 / 同刻
 *   C FA 因子发射：完整构建尾部发射 mmShapeBrokenStrictSec；getFactorKeys 收录；neededKeys 路径只读；FactorBuilder 白名单
 *   D 卖腿条件字面量（mmStrongShapeLostExit）：ConditionEvaluator 真值表（案源帧触发 / 边界 / 等回撤或利润回落 / 非强势不触发 / 缺因子 fail-closed）
 *
 * 用法：node test/_test_mm_strong_shape_lost.cjs
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const MM = require('../src/market-analysis/mm-shape-monitor');
const FA = require('../src/services/FourMemeFactorAggregator');
const { ConditionEvaluator } = require('../src/strategies/ConditionEvaluator');

let pass = 0;
let fail = 0;
function ok(cond, name, extra) {
    if (cond) { pass++; } else { fail++; console.error(`❌ ${name}${extra !== undefined ? ' | ' + JSON.stringify(extra) : ''}`); }
}

const ALIVE = {
    blockGapLe1Pct16: 85,
    tradesPerSecSinceLaunch: 1.5,
    actTotalBnb: 2.5,
    bundle2WalletBnbSharePct: 60,
    bundle2WalletBnbShareWinPct: 60,
    currentVsLaunchPct: 80,
};

// ── 强势做市币形态失位卖腿条件（对拍包 t399-mm-strong-shape-pack / 待裁定主包） ──
const STRONG_SHAPE_LOST_COND = "boughtByPointType == 'market_maker_rhythm_pit' AND mmShapeBrokenStrictSec >= 5 AND (profitPercent <= 20 OR drawdownFromHighestSinceLastBuy <= -10)";

console.log('A. 严格形态判据');
{
    ok(MM.isMmShapeAliveStrict(ALIVE) === true, 'A1 买入档值全过 → 严格线内');
    ok(MM.isMmShapeAliveStrict({ ...ALIVE, blockGapLe1Pct16: 75 }) === true, 'A2 gap16=75 恰线 → 仍 alive');
    ok(MM.isMmShapeAliveStrict({ ...ALIVE, blockGapLe1Pct16: 74.99 }) === false, 'A3 gap16=74.99 破位');
    ok(MM.isMmShapeAliveStrict({ ...ALIVE, tradesPerSecSinceLaunch: 1.25 }) === true, 'A4 tps=1.25 恰线 → 仍 alive');
    ok(MM.isMmShapeAliveStrict({ ...ALIVE, tradesPerSecSinceLaunch: 1.24 }) === false, 'A5 tps=1.24 破位');
    ok(MM.isMmShapeAliveStrict({ ...ALIVE, actTotalBnb: 1.0 }) === true, 'A6 actTotalBnb=1.0 恰线 → 仍 alive');
    ok(MM.isMmShapeAliveStrict({ ...ALIVE, actTotalBnb: 0.99 }) === false, 'A7 actTotalBnb=0.99 破位');
    ok(MM.isMmShapeAliveStrict({ ...ALIVE, bundle2WalletBnbSharePct: 50 }) === true, 'A8 b2 share=50 恰线 → 仍 alive');
    ok(MM.isMmShapeAliveStrict({ ...ALIVE, bundle2WalletBnbSharePct: 49.99 }) === false, 'A9 b2 share=49.99 破位');
    ok(MM.isMmShapeAliveStrict({ ...ALIVE, bundle2WalletBnbShareWinPct: 50 }) === true, 'A10 b2win=50 恰线 → 仍 alive');
    ok(MM.isMmShapeAliveStrict({ ...ALIVE, bundle2WalletBnbShareWinPct: 49.99 }) === false, 'A11 b2win=49.99 破位');
    ok(MM.isMmShapeAliveStrict({ ...ALIVE, currentVsLaunchPct: 75 }) === true, 'A12 curVs=75 恰线 → 仍 alive');
    ok(MM.isMmShapeAliveStrict({ ...ALIVE, currentVsLaunchPct: 74.99 }) === false, 'A13 curVs=74.99 破位');
    ok(MM.isMmShapeAliveStrict({ ...ALIVE, currentVsLaunchPct: 100000 }) === true, 'A14 curVs 不设上界');
    ok(MM.isMmShapeAliveStrict({ ...ALIVE, currentVsLaunchPct: -1 }) === false, 'A15 破发负值破位');
    for (const k of MM.MM_SHAPE_STRICT_KEYS) {
        ok(MM.isMmShapeAliveStrict({ ...ALIVE, [k]: null }) === null, `A16 缺证据 ${k}=null → null`);
        ok(MM.isMmShapeAliveStrict({ ...ALIVE, [k]: undefined }) === null, `A17 缺证据 ${k}=undefined → null`);
        ok(MM.isMmShapeAliveStrict({ ...ALIVE, [k]: NaN }) === null, `A18 缺证据 ${k}=NaN → null`);
    }
    ok(MM.isMmShapeAliveStrict(null) === null, 'A19 factors=null → null');
    // 与宽松线的区分：宽松线内（>=60 / >=40）但严格线已破
    ok(MM.isMmShapeAliveLoose({ ...ALIVE, blockGapLe1Pct16: 65, actTotalBnb: 1.5, tradesPerSecSinceLaunch: 1.3, bundle2WalletBnbSharePct: 55, bundle2WalletBnbShareWinPct: 55, currentVsLaunchPct: 78 }) === true, 'A20 同帧宽松线内');
    ok(MM.isMmShapeAliveStrict({ ...ALIVE, blockGapLe1Pct16: 65, actTotalBnb: 1.5, tradesPerSecSinceLaunch: 1.3, bundle2WalletBnbSharePct: 55, bundle2WalletBnbShareWinPct: 55, currentVsLaunchPct: 78 }) === false, 'A21 同帧严格线破位（gap16=65<75）');
    ok(JSON.stringify(MM.MM_SHAPE_STRICT_LINES) === JSON.stringify({
        blockGapLe1Pct16: 75, tradesPerSecSinceLaunch: 1.25, actTotalBnb: 1.0,
        bundle2WalletBnbSharePct: 50, bundle2WalletBnbShareWinPct: 50,
    }), 'A22 严格线常量集锁');
    ok(MM.MM_SHAPE_STRICT_CUR_VS_FLOOR_PCT === 75, 'A23 价位带严格线 = 75%');
    ok(JSON.stringify(MM.MM_SHAPE_STRICT_KEYS) === JSON.stringify(MM.MM_SHAPE_LOOSE_KEYS), 'A24 严格/宽松同一组六键');
}

// ── B. FA 严格状态机 ──────────────────────────────────────────────────────────
console.log('B. FA 严格状态机');
{
    const fa = new FA({}, { info() {}, warn() {}, error() {}, debug() {} });
    const st = { _mmShapeStrictBrokenSinceMs: null, _mmShapeStrictLastEvalMs: null, _mmShapeBrokenSinceMs: null, _mmShapeLastEvalMs: null };
    const T = (s) => 1797506950000 + s * 1000;
    fa._noteMmShapeStrictState(st, T(0), ALIVE);
    ok(st._mmShapeStrictBrokenSinceMs === null && fa._mmShapeBrokenStrictSecAt(st, T(0)) === 0, 'B1 alive → 无破位起点 / 时长 0');
    fa._noteMmShapeStrictState(st, T(1), { ...ALIVE, blockGapLe1Pct16: 74.9 });
    ok(st._mmShapeStrictBrokenSinceMs === T(1), 'B2 首次严格破位锁存起点');
    ok(fa._mmShapeBrokenStrictSecAt(st, T(1)) === 0, 'B3 破位首帧时长 0.0');
    ok(fa._mmShapeBrokenStrictSecAt(st, T(4)) === 3, 'B4 同起点持续破位 → 3.0s');
    fa._noteMmShapeStrictState(st, T(4), { ...ALIVE, currentVsLaunchPct: 70 });
    ok(st._mmShapeStrictBrokenSinceMs === T(1) && fa._mmShapeBrokenStrictSecAt(st, T(4)) === 3, 'B5 持续破位不重置起点');
    fa._noteMmShapeStrictState(st, T(6), ALIVE);
    ok(st._mmShapeStrictBrokenSinceMs === null && fa._mmShapeBrokenStrictSecAt(st, T(6)) === 0, 'B6 恢复严格形态 → 清零');
    fa._noteMmShapeStrictState(st, T(10), { ...ALIVE, actTotalBnb: 0.5 });
    fa._noteMmShapeStrictState(st, T(15), { ...ALIVE, actTotalBnb: 0.5 });
    ok(fa._mmShapeBrokenStrictSecAt(st, T(15)) === 5, 'B7 恰 5.0s 读数');
    fa._noteMmShapeStrictState(st, T(16), { ...ALIVE, bundle2WalletBnbShareWinPct: null });
    ok(st._mmShapeStrictBrokenSinceMs === null && fa._mmShapeBrokenStrictSecAt(st, T(16)) === 0, 'B8 缺证据清零（fail-closed）');
    fa._noteMmShapeStrictState(st, T(20), { ...ALIVE, currentVsLaunchPct: 60 });
    const since20 = st._mmShapeStrictBrokenSinceMs;
    fa._noteMmShapeStrictState(st, T(15), ALIVE);
    ok(st._mmShapeStrictBrokenSinceMs === since20 && st._mmShapeStrictLastEvalMs === T(20), 'B9 now 回退被忽略（状态不倒退）');
    ok(fa._mmShapeBrokenStrictSecAt(st, T(15)) === 0, 'B10 now 早于破位起点 → 读数 0');
    fa._noteMmShapeStrictState(st, T(20), ALIVE);
    ok(st._mmShapeStrictBrokenSinceMs === null, 'B11 同刻重评恢复 → 清零');
    fa._noteMmShapeStrictState(st, undefined, ALIVE);
    ok(st._mmShapeStrictBrokenSinceMs === null, 'B12 非法 now 忽略');
    // 与宽松状态机独立：只推进严格状态机不动宽松字段
    ok(st._mmShapeBrokenSinceMs === null && st._mmShapeLastEvalMs === null, 'B13 严格状态机不触碰宽松状态字段');
    fa._noteMmShapeStrictState(st, T(30), { ...ALIVE, blockGapLe1Pct16: 50 });
    const looseBefore = st._mmShapeBrokenSinceMs;
    fa._noteMmShapeState(st, T(31), { ...ALIVE, blockGapLe1Pct16: 50 });
    ok(looseBefore === null && st._mmShapeBrokenSinceMs === T(31) && st._mmShapeLastEvalMs === T(31)
        && st._mmShapeStrictBrokenSinceMs === T(30), 'B14 宽松状态机独立推进、不改严格破位起点');
}

// ── C. FA 因子发射 ───────────────────────────────────────────────────────────
console.log('C. FA 因子发射');
{
    const fa = new FA({}, { info() {}, warn() {}, error() {}, debug() {} });
    ok(fa.getFactorKeys().has('mmShapeBrokenStrictSec'), 'C1 getFactorKeys 收录 mmShapeBrokenStrictSec');
    const TOKEN = '0xT399strongshape0000000000000000000001';
    const T0 = 1797506946000;
    fa.registerToken(TOKEN, { createdAtMs: T0, totalSupply: 1e9, symbol: 'T399', creatorAddress: '0xcreator' });
    const mk = (bn, ts, addr, price, bnb) => ({
        token_address: TOKEN, trade_type: 'buy', trader_address: addr, sender_address: addr,
        price_bnb: price, price_usd: 3e-6, bnb_amount: bnb, token_amount: 1e8,
        block_number: bn, timestamp: ts, tx_hash: '0x' + bn + addr.slice(-4), log_index: 1,
    });
    fa.processTick(mk(100, T0, '0xaaa1', 1e-8, 0.2), { emitFactors: false });
    fa.processTick(mk(101, T0 + 1000, '0xaaa1', 1e-8, 0.2), { emitFactors: false });
    fa.processTick(mk(102, T0 + 2000, '0xaaa1', 1e-8, 0.2), { emitFactors: false });
    // 三笔同近块 → gap16=100>=75，但 act=0.6<1.0 / tps 低 → 严格线破位
    const f1 = fa.buildFactorMap(TOKEN, T0 + 2000);
    ok(f1 && typeof f1.mmShapeBrokenStrictSec === 'number' && f1.mmShapeBrokenStrictSec === 0, 'C2 破位首帧读数 0（数值型）', f1 && f1.mmShapeBrokenStrictSec);
    const st = fa._states.get(TOKEN);
    ok(st._mmShapeStrictBrokenSinceMs === T0 + 2000, 'C3 完整构建推进严格状态机锁存起点');
    const f2 = fa.buildFactorMap(TOKEN, T0 + 7000);
    ok(f2 && f2.mmShapeBrokenStrictSec === 5, 'C4 5 秒后读数 5.0（无新 tick 也按 now 走）', f2 && f2.mmShapeBrokenStrictSec);
    const before = st._mmShapeStrictBrokenSinceMs;
    const sub = fa.buildTriggerFactorMap(TOKEN, T0 + 8000, new Set(['mmShapeBrokenStrictSec']));
    ok(sub && sub.mmShapeBrokenStrictSec === 6 && st._mmShapeStrictBrokenSinceMs === before && st._mmShapeStrictLastEvalMs === T0 + 7000,
        'C5 neededKeys 子集路径发射读数但不推进状态机', sub && sub.mmShapeBrokenStrictSec);
    const fb = fs.readFileSync(path.join(__dirname, '..', 'src', 'trading-engine', 'core', 'FactorBuilder.js'), 'utf8');
    ok(fb.includes('mmShapeBrokenStrictSec: factorResults.mmShapeBrokenStrictSec ?? null,'), 'C6 FactorBuilder 快照白名单透传');
    const rsrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
    ok(rsrc.includes('factors.mmShapeBrokenStrictSec = this._mmShapeBrokenStrictSecAt(state, now);'), 'C7 FA 完整构建尾部发射普通键（无展开）');
}

// ── D. 卖腿条件字面量（ConditionEvaluator 真值表） ────────────────────────────
console.log('D. 卖腿条件字面量');
{
    const ce = new ConditionEvaluator();
    const valid = ce.validateCondition(ce.parseCondition(STRONG_SHAPE_LOST_COND), new FA({}, { info() {}, warn() {}, error() {}, debug() {} }).getFactorKeys());
    ok(!valid || valid.valid !== false, 'D1 条件引用因子键全部在 getFactorKeys 内（未知因子防线）', valid);
    const { PACK_DEFINITION } = require('../scripts/deploy-trading-strategy.cjs');
    const leg = PACK_DEFINITION.sellLegs.find((l) => l.id === 'mmStrongShapeLostExit');
    ok(PACK_DEFINITION.sellLegs.length === 40 && PACK_DEFINITION.sellLegs[PACK_DEFINITION.sellLegs.length - 4].id === 'mmStrongShapeLostExit' && PACK_DEFINITION.sellLegs[PACK_DEFINITION.sellLegs.length - 3].id === 'mmInnerTradesExit' && PACK_DEFINITION.sellLegs[PACK_DEFINITION.sellLegs.length - 2].id === 'entrySmallSellBundleExit' && PACK_DEFINITION.sellLegs[PACK_DEFINITION.sellLegs.length - 1].id === 'highProfitNoBackingExit' && leg.id === 'mmStrongShapeLostExit' && leg.condition === STRONG_SHAPE_LOST_COND
        && leg.priority === 1 && leg.cards === 'all' && leg.bypassDebounce === true && leg.cooldownSec === 10 && leg.maxExecutions == null,
        'D0 主包卖腿 mmStrongShapeLostExit 字面量与对拍包/A-B 条件一致（T443 39 腿 + P-20261222-0406 highProfitNoBackingExit = 40 腿；本腿倒数第四，其后 mmInnerTradesExit / entrySmallSellBundleExit / 末位 highProfitNoBackingExit；P1 / 全清 / 立即卖 / 冷却 10s）', leg);
    const base = { boughtByPointType: 'market_maker_rhythm_pit', mmShapeBrokenStrictSec: 5, profitPercent: 20, drawdownFromHighestSinceLastBuy: 0 };
    ok(ce.evaluate(STRONG_SHAPE_LOST_COND, base) === true, 'D2 恰线 pp=20 → 触发（<= 含恰线）');
    ok(ce.evaluate(STRONG_SHAPE_LOST_COND, { ...base, profitPercent: 20.01 }) === false, 'D3 pp=20.01 且回撤 0 → 不触发');
    ok(ce.evaluate(STRONG_SHAPE_LOST_COND, { ...base, profitPercent: 52.1, drawdownFromHighestSinceLastBuy: -12 }) === true, 'D4 案源 MiMo 帧（严格破位 5s+ · pp 52.1 · 回撤 -12）→ 触发');
    ok(ce.evaluate(STRONG_SHAPE_LOST_COND, { ...base, profitPercent: 52.1, drawdownFromHighestSinceLastBuy: -9.99 }) === false, 'D5 回撤未到 -10 且 pp>20 → 不触发（等回撤确认）');
    ok(ce.evaluate(STRONG_SHAPE_LOST_COND, { ...base, mmShapeBrokenStrictSec: 4.9 }) === false, 'D6 破位 4.9s < 5s → 不触发');
    ok(ce.evaluate(STRONG_SHAPE_LOST_COND, { ...base, boughtByPointType: 'market_maker_regular_pit' }) === false, 'D7 普通做市币 → 不触发（强势专属）');
    ok(ce.evaluate(STRONG_SHAPE_LOST_COND, { ...base, boughtByPointType: 'mm_early_confirm' }) === false, 'D8 早买待确认 → 不触发');
    ok(ce.evaluate(STRONG_SHAPE_LOST_COND, { ...base, mmShapeBrokenStrictSec: null }) === false, 'D9 mmShapeBrokenStrictSec=null → fail-closed 不触发');
    ok(ce.evaluate(STRONG_SHAPE_LOST_COND, { ...base, mmShapeBrokenStrictSec: undefined }) === false, 'D10 mmShapeBrokenStrictSec 缺失 → fail-closed 不触发');
}

console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
