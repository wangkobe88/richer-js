#!/usr/bin/env node
/**
 * 单测：T265 卖腿被卖出过滤门拦截后按腿起冷却——零 DB 零网络。
 *
 * 背景（2026-11-30 用户裁定，卖出体系重整）：「断流止损……冷却时间 10 秒，也就是如果断流，
 * 每 10 秒发出一次全卖信号，这个信号可能被后续的因子过滤拒绝」。
 * 改动前 cooldownSec 只在成交后起算（recordStrategyExecution，卖出成功才写）；被门拦截时
 * 什么都不记——该腿每 tick / 每 1 秒断流驱动重试，又因为引擎每次只评估一条卖腿
 * （StrategyEngine.evaluate 按优先级升序返回首条成立的腿），被拦的高优先级腿会一直挡住
 * 低优先级腿（含硬止损）。事故现场反证见 C3。
 *
 *   A TokenPool.touchStrategyCooldown：只写时钟、不计次
 *   B StrategyEngine.evaluate：冷却中跳过、低优先级腿顶上、期满恢复；touch 不消耗 maxExecutions
 *   C 端到端（真实 TokenPool + StrategyEngine + 两引擎桩对象）：被拦 → 冷却 → 硬止损顶上 →
 *     期满重试；被拦的断流腿不再挡住硬止损（C3 反证：去掉 touch 即复现事故）
 *   D 实时引擎调用矩阵（_evaluateSellPath / _reconfirmAndSell）
 *   E 回测引擎调用矩阵（虚拟时钟 nowTs 原样透传）
 *   F 源码锁（接线 / 两处 blocked 分支 / 不计次）
 */
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const SRC = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let pass = 0;
let fail = 0;
const failures = [];
function ok(cond, msg, got) {
    if (cond) { pass++; return; }
    fail++;
    const line = `  ✗ ${msg}${got !== undefined ? ` | got=${JSON.stringify(got)}` : ''}`;
    failures.push(line);
    console.error(line);
}

const silent = { info() {}, warn() {}, error() {}, debug() {} };
const TokenPool = require('../src/core/token-pool');
const { StrategyEngine } = require('../src/strategies/StrategyEngine');
const { FourMemeWssTradingEngine } = require('../src/trading-engine/implementations/FourMemeWssTradingEngine');
const { BacktestEngine } = require('../src/trading-engine/implementations/BacktestEngine');

const T0 = 1_750_000_000_000; // 任意虚拟时刻（ms）
const SEC = 1000;
const ADDR = '0xt265';
const near = (a, b, tol) => typeof a === 'number' && Number.isFinite(a) && Math.abs(a - b) <= tol;

// ── A. TokenPool.touchStrategyCooldown ─────────────────────────────────────────
console.log('A. TokenPool.touchStrategyCooldown');
{
    const pool = new TokenPool(silent);
    pool.addToken({ token: ADDR, chain: 'bsc', symbol: 'T265', created_at: 1 });
    const tok = pool.getToken(ADDR, 'bsc');

    // A1 未建条目：新建 {count:0, lastExecuted:T0}
    ok(pool.touchStrategyCooldown(ADDR, 'bsc', 'stallStop', T0) === true, 'A1 touch 返回 true');
    let rec = tok.strategyExecutions.stallStop;
    ok(rec && rec.count === 0 && rec.lastExecuted === T0, 'A1 touch 新建条目 {count:0, lastExecuted:T0}（不计次）', rec);

    // A2 已有成交记录：只改时钟，count 保持
    pool.recordStrategyExecution(ADDR, 'bsc', 'stallStop', T0 + 60 * SEC);
    rec = tok.strategyExecutions.stallStop;
    assert.strictEqual(rec.count, 1);
    pool.touchStrategyCooldown(ADDR, 'bsc', 'stallStop', T0 + 70 * SEC);
    ok(tok.strategyExecutions.stallStop.count === 1 && tok.strategyExecutions.stallStop.lastExecuted === T0 + 70 * SEC,
        'A2 成交后再 touch：count 保持 1、lastExecuted 更新', tok.strategyExecutions.stallStop);

    // A3 缺省时间戳=墙钟（实时引擎 _startSellLegCooldown 显式传 now，缺省仅供其它调用方）
    const before = Date.now();
    pool.touchStrategyCooldown(ADDR, 'bsc', 'legWall');
    const after = Date.now();
    const wall = tok.strategyExecutions.legWall.lastExecuted;
    ok(wall >= before && wall <= after, 'A3 缺省 timestamp=Date.now()', { before, wall, after });

    // A4 token 不存在 → false（不抛、不建幽灵条目）
    ok(pool.touchStrategyCooldown('0xnope', 'bsc', 'stallStop', T0) === false, 'A4 token 不存在返回 false');

    // A5 与 recordStrategyExecution 的分工：record 计次+写钟；touch 只写钟
    pool.touchStrategyCooldown(ADDR, 'bsc', 'legMax', T0);
    pool.touchStrategyCooldown(ADDR, 'bsc', 'legMax', T0 + SEC);
    pool.touchStrategyCooldown(ADDR, 'bsc', 'legMax', T0 + 2 * SEC);
    ok(tok.strategyExecutions.legMax.count === 0, 'A5 连续 3 次 touch：count 仍为 0（maxExecutions 只数成交）',
        tok.strategyExecutions.legMax);
    pool.recordStrategyExecution(ADDR, 'bsc', 'legMax', T0 + 3 * SEC);
    ok(tok.strategyExecutions.legMax.count === 1, 'A5 record 后 count=1');
}

// ── B. StrategyEngine.evaluate ────────────────────────────────────────────────
console.log('B. StrategyEngine.evaluate 冷却跳过');
{
    const se = new StrategyEngine({
        strategies: [
            { id: 'stallStop', name: '断流止损', action: 'sell', priority: 0, condition: 'idle >= 55', cards: 'all', cooldownSec: 10, bypassDebounce: true },
            { id: 'hardStopLoss', name: '硬止损', action: 'sell', priority: 2, condition: 'pp <= -30', cards: 'all', bypassDebounce: true },
        ],
    });
    const mkTd = (lastExecuted) => ({
        strategyExecutions: {
            stallStop: { count: 0, lastExecuted },
            hardStopLoss: { count: 0, lastExecuted: null },
        },
    });
    const both = { idle: 60, pp: -35 };       // 两腿同时成立
    const stallOnly = { idle: 60, pp: -10 };  // 仅断流腿成立

    let hit = se.evaluate(both, ADDR, T0, mkTd(null), 'sell');
    ok(hit && hit.id === 'stallStop', 'B1 未冷却：高优先级断流腿命中', hit && hit.id);

    hit = se.evaluate(both, ADDR, T0 + 9.999 * SEC, mkTd(T0), 'sell');
    ok(hit && hit.id === 'hardStopLoss', 'B2 冷却中（9.999s<10s）：断流腿跳过 → 硬止损顶上', hit && hit.id);

    hit = se.evaluate(stallOnly, ADDR, T0 + 5 * SEC, mkTd(T0), 'sell');
    ok(hit === null, 'B3 冷却中且无其它腿成立 → null（=无触发卖出策略，期满再试）', hit);

    hit = se.evaluate(stallOnly, ADDR, T0 + 10 * SEC, mkTd(T0), 'sell');
    ok(hit && hit.id === 'stallStop', 'B4 冷却期满（恰好 10s，严格小于判据）断流腿恢复', hit && hit.id);

    // B5 touch 写出的 {count:0,lastExecuted} 与 maxExecutions 共存：被拦 100 次也不耗限次
    const se2 = new StrategyEngine({
        strategies: [
            { id: 'tp', name: '限次腿', action: 'sell', priority: 0, condition: 'pp > 100', cards: 1, maxExecutions: 2, cooldownSec: 60, bypassDebounce: true },
        ],
    });
    const td = { strategyExecutions: { tp: { count: 0, lastExecuted: T0 } } };
    hit = se2.evaluate({ pp: 150 }, ADDR, T0 + 61 * SEC, td, 'sell');
    ok(hit && hit.id === 'tp', 'B5a count=0（只被拦过）冷却期满仍可触发——touch 不消耗 maxExecutions', hit && hit.id);
    const td2 = { strategyExecutions: { tp: { count: 2, lastExecuted: T0 } } };
    hit = se2.evaluate({ pp: 150 }, ADDR, T0 + 61 * SEC, td2, 'sell');
    ok(hit === null, 'B5b count=2（成交耗尽）冷却期满仍永久跳过');
}

// ── C. 端到端：真实 TokenPool + StrategyEngine + 两引擎桩 ─────────────────────
console.log('C. 端到端（真实 TokenPool + StrategyEngine + 引擎桩）');
(async () => {
    // 真实主包形状的最小子集：断流止损（P0，全清，冷却 10s，立即卖）+ 硬止损（P2，全清）
    const mkWorld = ({ noopTouch = false } = {}) => {
        const pool = new TokenPool(silent);
        pool.addToken({ token: ADDR, chain: 'bsc', symbol: 'T265', created_at: 1 });
        const tok = pool.getToken(ADDR, 'bsc');
        tok.status = 'bought';
        const se = new StrategyEngine({
            strategies: [
                { id: 'stallStop', name: '断流止损', action: 'sell', priority: 0, condition: 'idle >= 55', cards: 'all', cooldownSec: 10, bypassDebounce: true },
                { id: 'hardStopLoss', name: '硬止损', action: 'sell', priority: 2, condition: 'pp <= -30', cards: 'all', bypassDebounce: true },
            ],
        });
        const calls = { gate: [], emitted: [], touch: 0 };
        const eng = Object.create(BacktestEngine.prototype);
        Object.assign(eng, {
            _experimentId: 't265', logger: silent, _sellingTokens: new Set(), _buyingTokens: new Set(),
            _tokenPool: {
                getToken: () => tok,
                touchStrategyCooldown: (...a) => { calls.touch++; return noopTouch ? true : pool.touchStrategyCooldown(...a); },
            },
            _strategyEngine: se,
            _sellConfirmDebouncer: { clear() {}, touch() {} },
            _factorSellFilterEvaluate: (t, strategy) => {
                calls.gate.push(strategy.id);
                // 断流腿恒被 famous_hold 拦；其余放行（无门层段=卖出过滤未启用的旧形状）
                return strategy.id === 'stallStop'
                    ? { blocked: true, rule: 'famous_hold' }
                    : { blocked: false };
            },
            _emitSellSignal: async (...a) => { calls.emitted.push(a[1].id); return { success: true }; },
        });
        return { pool, tok, calls, eng };
    };
    const stallOnly = { idle: 60, pp: -10 };
    const both = { idle: 60, pp: -35 };

    // C1 断流腿被拦 → 冷却起算（count 不动）→ 1 秒后硬止损顶上
    {
        const { tok, calls, eng } = mkWorld();
        const r = await eng._evaluateSellPath(tok, both, { timestamp: T0 });
        ok(r.success === false && r.reason === '因子卖出过滤拦截（famous_hold）', 'C1a 首评被拦：返回拦截原因', r);
        ok(calls.emitted.length === 0 && calls.touch === 1, 'C1a 首评被拦：不发卖信号、起 1 次冷却', calls);
        ok(tok.strategyExecutions.stallStop.count === 0 && tok.strategyExecutions.stallStop.lastExecuted === T0,
            'C1a 被拦后 stallStop={count:0,lastExecuted:T0}', tok.strategyExecutions.stallStop);
        ok(tok.strategyExecutions.hardStopLoss === undefined, 'C1a 未触达的腿不建条目（strategyExecutions 只在真实发出时写）',
            tok.strategyExecutions);

        calls.gate.length = 0;
        const r2 = await eng._evaluateSellPath(tok, both, { timestamp: T0 + 1 * SEC });
        ok(r2.success === true && calls.emitted[0] === 'hardStopLoss', 'C1b 冷却中 1s 后：硬止损顶上并发出', { r2, emitted: calls.emitted });
        ok(calls.gate.length === 1 && calls.gate[0] === 'hardStopLoss', 'C1b 冷却中断流腿不进门（evaluate 已跳过）', calls.gate);
        ok(calls.touch === 1, 'C1b 放行路径不触碰冷却（硬止损无 cooldownSec 亦不触碰）', calls.touch);
    }

    // C2 「每 10 秒发一次」：无其它腿成立时，断流腿 T0 / T0+10s / T0+20s 各进门一次，中间不进门
    {
        const { tok, calls, eng } = mkWorld();
        const tick = (sec) => eng._evaluateSellPath(tok, stallOnly, { timestamp: T0 + sec * SEC });
        await tick(0);
        await tick(1);
        await tick(5);
        await tick(9.9);
        ok(calls.gate.length === 1 && calls.gate[0] === 'stallStop', 'C2a 0~9.9s 之间 4 次评估：断流腿只进门 1 次', calls.gate);
        await tick(10);
        ok(calls.gate.length === 2 && tok.strategyExecutions.stallStop.lastExecuted === T0 + 10 * SEC,
            'C2b 10s 期满重试被拦：第 2 次进门、冷却重新起算', { gate: calls.gate, rec: tok.strategyExecutions.stallStop });
        await tick(15);
        await tick(20);
        await tick(25);
        await tick(30);
        ok(calls.gate.length === 4 && calls.touch === 4, 'C2c 30s 内共 4 次（0/10/20/30）', { gate: calls.gate, touch: calls.touch });
        ok(tok.strategyExecutions.stallStop.count === 0 && calls.emitted.length === 0, 'C2d 全程 count=0、零成交（被拦不计次）',
            { rec: tok.strategyExecutions.stallStop, emitted: calls.emitted });
    }

    // C3 事故现场反证：touch 不写钟（=改动前：被拦什么都不记）→ 被拦的断流腿每 tick 重进、硬止损永远顶不上
    {
        const { tok, calls, eng } = mkWorld({ noopTouch: true });
        for (let s = 0; s <= 30; s += 1) {
            await eng._evaluateSellPath(tok, both, { timestamp: T0 + s * SEC });
        }
        ok(calls.gate.length === 31 && calls.gate.every((id) => id === 'stallStop') && calls.emitted.length === 0,
            'C3 反证：去掉 touch——31 次评估断流腿 31 次全被拦、硬止损（pp −35 成立）零发出', { gate: calls.gate.length, emitted: calls.emitted });
    }

    // C4 实时引擎同构（墙钟）：断流腿被拦起冷却 → 1s 后硬止损顶上
    {
        const pool = new TokenPool(silent);
        pool.addToken({ token: ADDR, chain: 'bsc', symbol: 'T265', created_at: 1 });
        const tok = pool.getToken(ADDR, 'bsc');
        tok.status = 'bought';
        const se = new StrategyEngine({
            strategies: [
                { id: 'stallStop', name: '断流止损', action: 'sell', priority: 0, condition: 'idle >= 55', cards: 'all', cooldownSec: 10, bypassDebounce: true },
                { id: 'hardStopLoss', name: '硬止损', action: 'sell', priority: 2, condition: 'pp <= -30', cards: 'all', bypassDebounce: true },
            ],
        });
        const calls = { emitted: [], touch: 0 };
        const eng = Object.create(FourMemeWssTradingEngine.prototype);
        Object.assign(eng, {
            _experimentId: 't265', logger: silent, _manualSellLocks: new Set(), _sellingTokens: new Set(), _buyingTokens: new Set(),
            _tokenPool: { getToken: () => tok, touchStrategyCooldown: (...a) => { calls.touch++; return pool.touchStrategyCooldown(...a); } },
            _strategyEngine: se,
            _sellConfirmDebouncer: { clear() {}, touch() {} },
            _factorSellFilterEvaluate: (t, strategy) => (strategy.id === 'stallStop' ? { blocked: true, rule: 'famous_hold' } : { blocked: false }),
            _emitSellSignal: async (...a) => { calls.emitted.push(a[1].id); return { success: true }; },
        });
        const before = Date.now();
        await eng._evaluateSellPath(ADDR, both, { timestamp: before });
        const after = Date.now();
        ok(calls.touch === 1 && calls.emitted.length === 0, 'C4a 实时首评被拦：起冷却、零发出', calls);
        ok(near(tok.strategyExecutions.stallStop.lastExecuted, before, after - before + 1), 'C4a 实时冷却时间=墙钟（非 tick.timestamp）',
            { lastExecuted: tok.strategyExecutions.stallStop && tok.strategyExecutions.stallStop.lastExecuted, before, after });
        await eng._evaluateSellPath(ADDR, both, { timestamp: before + 1000 });
        ok(calls.emitted[0] === 'hardStopLoss', 'C4b 实时：冷却中硬止损顶上', calls.emitted);
    }

    // ── D. 实时引擎调用矩阵 ───────────────────────────────────────────────────
    console.log('D. 实时引擎调用矩阵');
    {
        const tok = { token: ADDR, symbol: 'T265', chain: 'bsc', status: 'bought' };
        const mkLive = (leg, fsf, extra = {}) => {
            const calls = { touch: [], emitted: 0, touched: 0, cleared: 0, gate: 0 };
            const eng = Object.create(FourMemeWssTradingEngine.prototype);
            Object.assign(eng, {
                _experimentId: 't', logger: silent, _manualSellLocks: new Set(), _sellingTokens: new Set(), _buyingTokens: new Set(),
                _tokenPool: { getToken: () => tok, touchStrategyCooldown: (...a) => { calls.touch.push(a); return true; } },
                _strategyEngine: { evaluate: () => leg },
                _sellConfirmDebouncer: { clear() { calls.cleared++; }, touch() { calls.touched++; } },
                _factorSellFilterEvaluate: () => { calls.gate++; return fsf; },
                _emitSellSignal: async () => { calls.emitted++; return { success: true }; },
            }, extra);
            return { eng, calls };
        };
        const windowLeg = { id: 'downtrendStopA', cooldownSec: 10, bypassDebounce: false,
            sellDebounce: { debounceMs: 2500, minTicks: 3, maxWaitMs: 60000 } };
        const blocked = { blocked: true, rule: 'smart_hold' };
        const passed = { blocked: false };
        const tick = { timestamp: 1 };

        // D1 被拦 + 带 cooldownSec → 触碰一次，四参=（token, chain, 腿 id, 墙钟）
        {
            const { eng, calls } = mkLive({ id: 'stallStop', cooldownSec: 10, bypassDebounce: true }, blocked);
            const before = Date.now();
            const r = await eng._evaluateSellPath(ADDR, {}, tick);
            ok(r.success === false && r.reason === '因子卖出过滤拦截（smart_hold）', 'D1a 被拦返回原因', r);
            ok(calls.touch.length === 1 && calls.touch[0][0] === ADDR && calls.touch[0][1] === 'bsc' && calls.touch[0][2] === 'stallStop'
                && near(calls.touch[0][3], before, Date.now() - before + 1), 'D1b touchStrategyCooldown(token, chain, legId, Date.now())', calls.touch);
            ok(calls.cleared === 1 && calls.emitted === 0 && calls.touched === 0, 'D1c 清确认窗、不发出、不 touch 去抖', calls);
        }
        // D2 被拦 + 无 cooldownSec（硬止损 / 做市破位）→ 不触碰（仍每 tick 重试=零行为变化）
        {
            const { eng, calls } = mkLive({ id: 'hardStopLoss', bypassDebounce: true }, blocked);
            await eng._evaluateSellPath(ADDR, {}, tick);
            await eng._evaluateSellPath(ADDR, {}, tick);
            ok(calls.touch.length === 0 && calls.gate === 2, 'D2 无 cooldownSec 的腿被拦不触碰冷却', calls);
        }
        // D3 放行 → 不触碰（成交后的冷却是 _executeSell 成功分支 recordStrategyExecution 的事）
        {
            const { eng, calls } = mkLive({ id: 'stallStop', cooldownSec: 10, bypassDebounce: true }, passed);
            await eng._evaluateSellPath(ADDR, {}, tick);
            ok(calls.touch.length === 0 && calls.emitted === 1, 'D3a 旁路腿放行：不触碰、立即发', calls);
        }
        {
            const { eng, calls } = mkLive(windowLeg, passed);
            await eng._evaluateSellPath(ADDR, {}, tick);
            ok(calls.touch.length === 0 && calls.touched === 1 && calls.emitted === 0, 'D3b 确认窗腿放行：不触碰、进去抖', calls);
        }
        // D4 无腿触发 → 不进门、不触碰
        {
            const { eng, calls } = mkLive(null, blocked);
            const r = await eng._evaluateSellPath(ADDR, {}, tick);
            ok(r.success === false && r.reason === '无触发卖出策略' && calls.gate === 0 && calls.touch.length === 0, 'D4 无腿触发', { r, calls });
        }
        // D5 停止卖出锁 / 卖出执行中 → 入口即拒，不触碰
        {
            const { eng, calls } = mkLive({ id: 'stallStop', cooldownSec: 10, bypassDebounce: true }, blocked,
                { _manualSellLocks: new Set([ADDR]) });
            await eng._evaluateSellPath(ADDR, {}, tick);
            ok(calls.gate === 0 && calls.touch.length === 0, 'D5a 停止卖出锁：不评估不触碰', calls);
        }
        {
            const { eng, calls } = mkLive({ id: 'stallStop', cooldownSec: 10, bypassDebounce: true }, blocked,
                { _sellingTokens: new Set([ADDR]) });
            await eng._evaluateSellPath(ADDR, {}, tick);
            ok(calls.gate === 0 && calls.touch.length === 0, 'D5b 卖出执行中：不评估不触碰', calls);
        }
        // D6 fire 重评被拦 → 同款触碰；放行 → 不触碰
        {
            const { eng, calls } = mkLive(windowLeg, blocked);
            const before = Date.now();
            const r = await eng._reconfirmAndSell(tok, {});
            ok(r.success === false && r.reason === '因子卖出过滤拦截（smart_hold）' && calls.touch.length === 1
                && calls.touch[0][2] === 'downtrendStopA' && near(calls.touch[0][3], before, Date.now() - before + 1),
                'D6a fire 重评被拦：触碰冷却（墙钟）', { r, touch: calls.touch });
        }
        {
            const { eng, calls } = mkLive(windowLeg, passed);
            await eng._reconfirmAndSell(tok, {});
            ok(calls.touch.length === 0 && calls.emitted === 1, 'D6b fire 重评放行：不触碰', calls);
        }
        {
            const { eng, calls } = mkLive({ id: 'stallStop', cooldownSec: 10, bypassDebounce: true }, blocked);
            await eng._reconfirmAndSell(tok, {});
            ok(calls.touch.length === 1, 'D6c fire 重评旁路腿被拦：同款触碰', calls.touch);
        }
        // D7 fire 重评条件恢复 → 不进门、不触碰
        {
            const { eng, calls } = mkLive(null, blocked);
            const r = await eng._reconfirmAndSell(tok, {});
            ok(r.reason === '条件恢复，不卖' && calls.gate === 0 && calls.touch.length === 0, 'D7 fire 重评条件恢复', { r, calls });
        }
    }

    // ── E. 回测引擎调用矩阵（虚拟时钟） ────────────────────────────────────────
    console.log('E. 回测引擎调用矩阵');
    {
        const tok = { token: ADDR, symbol: 'T265', chain: 'bsc', status: 'bought' };
        const mkBt = (leg, fsf) => {
            const calls = { touch: [], emitted: 0, touched: 0, gate: 0, evalTs: [] };
            const eng = Object.create(BacktestEngine.prototype);
            Object.assign(eng, {
                _experimentId: 't', logger: silent, _sellingTokens: new Set(), _buyingTokens: new Set(),
                _tokenPool: { touchStrategyCooldown: (...a) => { calls.touch.push(a); return true; } },
                _strategyEngine: { evaluate: (f, a, ts) => { calls.evalTs.push(ts); return leg; } },
                _sellConfirmDebouncer: { clear() {}, touch() { calls.touched++; } },
                _factorSellFilterEvaluate: () => { calls.gate++; return fsf; },
                _emitSellSignal: async () => { calls.emitted++; return { success: true }; },
            });
            return { eng, calls };
        };
        const blocked = { blocked: true, rule: 'recovery_hold' };
        const passed = { blocked: false };
        const stallLeg = { id: 'stallStop', cooldownSec: 10, bypassDebounce: true };
        const stopLeg = { id: 'downtrendStopA', cooldownSec: 10, bypassDebounce: false,
            sellDebounce: { debounceMs: 2500, minTicks: 3, maxWaitMs: 60000 } };

        // E1 tick 路径：冷却时刻 = tick.timestamp（=传给 evaluate 的同一虚拟时刻）
        {
            const { eng, calls } = mkBt(stallLeg, blocked);
            const r = await eng._evaluateSellPath(tok, {}, { timestamp: T0 + 7 * SEC });
            ok(r.success === false && calls.touch.length === 1 && calls.touch[0][3] === T0 + 7 * SEC
                && calls.evalTs[0] === T0 + 7 * SEC, 'E1 tick 路径被拦：冷却时刻=tick.timestamp（非 Date.now）', { r, touch: calls.touch, evalTs: calls.evalTs });
        }
        // E2 断流驱动路径（tick=null，nowTs=扫描时刻）被拦：同款
        {
            const { eng, calls } = mkBt(stallLeg, blocked);
            const r = await eng._evaluateSellPathAt(tok, {}, T0 + 65 * SEC, null);
            ok(r.success === false && calls.touch.length === 1 && calls.touch[0][3] === T0 + 65 * SEC, 'E2 断流驱动（tick=null）被拦：冷却时刻=扫描虚拟时刻', { r, touch: calls.touch });
        }
        // E3 fire 重评被拦：冷却时刻=fire 虚拟时刻
        {
            const { eng, calls } = mkBt(stopLeg, blocked);
            const r = await eng._reconfirmAndSell(tok, {}, T0 + 2.5 * SEC);
            ok(r.success === false && calls.touch.length === 1 && calls.touch[0][2] === 'downtrendStopA'
                && calls.touch[0][3] === T0 + 2.5 * SEC && calls.emitted === 0, 'E3 fire 重评被拦：冷却时刻=fire 虚拟时刻', { r, touch: calls.touch });
        }
        // E4 放行 / 无 cooldownSec / 无腿 → 不触碰
        {
            let w = mkBt(stallLeg, passed);
            await w.eng._evaluateSellPath(tok, {}, { timestamp: T0 });
            ok(w.calls.touch.length === 0 && w.calls.emitted === 1, 'E4a 放行不触碰', w.calls);
            w = mkBt(stopLeg, passed);
            await w.eng._evaluateSellPath(tok, {}, { timestamp: T0 });
            ok(w.calls.touch.length === 0 && w.calls.touched === 1, 'E4b 确认窗腿放行不触碰', w.calls);
            w = mkBt({ id: 'hardStopLoss', bypassDebounce: true }, blocked);
            await w.eng._evaluateSellPath(tok, {}, { timestamp: T0 });
            ok(w.calls.touch.length === 0, 'E4c 无 cooldownSec 被拦不触碰', w.calls);
            w = mkBt(null, blocked);
            await w.eng._evaluateSellPath(tok, {}, { timestamp: T0 });
            await w.eng._reconfirmAndSell(tok, {}, T0);
            ok(w.calls.gate === 0 && w.calls.touch.length === 0, 'E4d 无腿触发不触碰', w.calls);
        }
    }

    // ── F. 源码锁 ──────────────────────────────────────────────────────────────
    console.log('F. 源码锁');
    {
        // F1 TokenPool：touch 方法体不计次、写 lastExecuted
        const poolSrc = SRC('src/core/token-pool.js');
        const m = poolSrc.match(/touchStrategyCooldown\(tokenAddress, chain, strategyId, timestamp = Date\.now\(\)\) \{[\s\S]*?\n    \}/);
        ok(!!m, 'F1a token-pool.js 含 touchStrategyCooldown(tokenAddress, chain, strategyId, timestamp = Date.now())');
        if (m) {
            const body = m[0];
            ok(body.includes('.lastExecuted = timestamp;') && !/count(\+\+|\s*=|\s*\+=)/.test(body),
                'F1b touch 方法体写 lastExecuted、绝不改 count', body);
        }

        // F2 两引擎：定义 + 恰两处调用，且都在 fsf.blocked 分支内、紧贴 return
        const lockEngine = (rel, nowExpr, label) => {
            const src = SRC(rel);
            const total = (src.match(/this\._startSellLegCooldown\(token, strategy, /g) || []).length;
            ok(total === 2, `${label} _startSellLegCooldown 调用恰两处（首评 + fire 重评）`, total);
            const def = src.match(/_startSellLegCooldown\(token, strategy, \w+\) \{\n\s+if \(!strategy \|\| strategy\.cooldownSec == null\) return;\n\s+this\._tokenPool\.touchStrategyCooldown\(token\.token, token\.chain, strategy\.id, \w+\);\n\s+\}/);
            ok(!!def, `${label} _startSellLegCooldown 定义：无 cooldownSec 直接返回；四参=token/chain/腿 id/now`);
            const re = new RegExp(
                `if \\(fsf\\.blocked\\) \\{(?:(?!\\n {4}\\})[\\s\\S])*?\\n {6}this\\._startSellLegCooldown\\(token, strategy, ${nowExpr}\\);\\n {6}return \\{ success: false, reason: \`因子卖出过滤拦截`, 'g');
            const inBranch = (src.match(re) || []).length;
            ok(inBranch === 2, `${label} 两处调用都在 fsf.blocked 分支内、紧贴拦截 return（now=${nowExpr}）`, inBranch);
        };
        // 实时首评=Date.now()；实时 fire 重评=局部 const now = Date.now()（同款墙钟）
        lockEngine('src/trading-engine/implementations/FourMemeWssTradingEngine.js', '(?:Date\\.now\\(\\)|now)', 'F2 实时引擎');
        lockEngine('src/trading-engine/implementations/BacktestEngine.js', 'nowTs', 'F3 回测引擎');

        // F4 回测首评：nowTs 与传给 evaluate 的是同一个（不得换成 Date.now()——前视/时钟混用）
        const bt = SRC('src/trading-engine/implementations/BacktestEngine.js');
        const at = bt.match(/async _evaluateSellPathAt\(token, factors, nowTs, tick = null\) \{[\s\S]*?\n  \}/);
        ok(!!at && at[0].includes('this._strategyEngine.evaluate(factors, tokenAddress, nowTs, token, \'sell\')')
            && at[0].includes('this._startSellLegCooldown(token, strategy, nowTs)')
            && !/Date\.now\(\)/.test(at[0]), 'F4 回测 _evaluateSellPathAt 全程虚拟时钟（无 Date.now）');

        // F5 StrategyEngine：冷却判据读 lastExecuted、严格小于、cooldownSec==null 不冷却
        const se = SRC('src/strategies/StrategyEngine.js');
        ok(/if \(strategy\.cooldownSec != null && tokenData && tokenData\.strategyExecutions\) \{\n\s+const execution = tokenData\.strategyExecutions\[strategy\.id\];\n\s+if \(execution && execution\.lastExecuted != null\n\s+&& \(timestamp - execution\.lastExecuted\) < strategy\.cooldownSec \* 1000\) return false;/.test(se),
            'F5 StrategyEngine 冷却判据（_isStrategyEligible 共用过滤）：lastExecuted != null 且 (timestamp − lastExecuted) < cooldownSec×1000 → false');
        ok(se.includes('recordStrategyExecution\n                    // / touchStrategyCooldown 写入') || se.includes('/ touchStrategyCooldown 写入'),
            'F5b StrategyEngine cooldownSec 注释留痕 T265（成交与被拦都算发出）');

        // F6 成交侧计数仍是 recordStrategyExecution（卖出成功）——touch 不替代它
        ['src/trading-engine/implementations/FourMemeWssTradingEngine.js', 'src/trading-engine/implementations/BacktestEngine.js'].forEach((rel) => {
            const src = SRC(rel);
            ok(src.includes('recordStrategyExecution('), `${rel.split('/').pop()} 成交后仍 recordStrategyExecution（计次+写钟）`);
        });
    }

    console.log(`\n[${path.basename(__filename)}] 通过 ${pass} / 失败 ${fail}`);
    if (fail > 0) {
        console.error('失败项：\n' + failures.join('\n'));
        process.exit(1);
    }
})().catch((e) => { console.error(e); process.exit(1); });
