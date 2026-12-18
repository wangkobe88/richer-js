#!/usr/bin/env node
'use strict';
/**
 * T370 买腿腿级触发冷却 signalGate.triggerCooldownSec（秒）零 DB 零网络单测
 * （T377：缺省 null → 1 秒；T386：缺省 1 → 3 秒——触发层全局默认冷却 3s，腿显式值覆盖）：
 *   A. normalizeSignalGate：triggerCooldownSec 缺省 3 / 合法正数保留 / 非法值 fail-fast / 未知键仍在
 *   B. AbstractTradingEngine._sgRecordTrigger / _signalGateExcludedIds：
 *      - 记录 count + 触发时刻
 *      - 冷却窗内（上次触发后 < triggerCooldownSec 秒）排除本腿；恰线放行（半开窗）
 *      - 门拒也起算（触发记账发生在门上之前，与 maxTriggers 同源）
 *      - maxTriggers 耗尽仍永久排除（不因冷却期满复活）
 *      - 缺省 3s 的腿 3s 内排除、恰线放行；显式 30s 腿照旧 30s
 *      - per-token / per-leg 隔离
 *      - nowMs 缺失时只做耗尽排除
 *   C. 两引擎接线源码锁：_signalSourceLastTriggerAt 初始化 + 全部调用点传时刻参数
 *      回测=虚拟时刻（fireTs/nowTs，防前视）；实时=Date.now()。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const { normalizeSignalGate } = require(path.join(ROOT, 'src/strategies/StrategyEngine.js'));
const { AbstractTradingEngine } = require(path.join(ROOT, 'src/trading-engine/core/AbstractTradingEngine.js'));

let pass = 0;
function ok(name, cond, extra) {
  if (!cond) { console.error('  ✗', name, extra !== undefined ? '→ ' + extra : ''); process.exitCode = 1; return; }
  pass++; console.log('  ✓', name);
}

console.log('A. normalizeSignalGate.triggerCooldownSec');
ok('A1 缺省 3（T386 触发层全局默认冷却 3 秒）', normalizeSignalGate({}).normalized.triggerCooldownSec === 3);
ok('A2 合法 30 保留（腿显式值覆盖缺省）', normalizeSignalGate({ triggerCooldownSec: 30 }).normalized.triggerCooldownSec === 30);
ok('A3 合法字符串 Number 强转', normalizeSignalGate({ triggerCooldownSec: '15' }).normalized.triggerCooldownSec === 15);
for (const v of [0, -1, 3601, 'abc', NaN, Infinity]) {
  const r = normalizeSignalGate({ triggerCooldownSec: v });
  ok(`A4 非法 ${JSON.stringify(v)} fail-fast`, r.normalized === null && /triggerCooldownSec/.test(r.error || ''));
}
ok('A5 与 maxTriggers/fpRetry 共存', (() => {
  const n = normalizeSignalGate({ maxTriggers: 3, triggerCooldownSec: 30, fpRetry: 0 }).normalized;
  return n.maxTriggers === 3 && n.triggerCooldownSec === 30 && n.fpRetry === 0;
})());

console.log('B. 触发冷却排除语义（AbstractTradingEngine 纯方法）');
function mkCtx(strategies) {
  return {
    _signalSourceTriggerCounts: new Map(),
    _signalSourceLastTriggerAt: new Map(),
    _strategyEngine: { getAllStrategies: () => strategies },
    _sgRecordTrigger: AbstractTradingEngine.prototype._sgRecordTrigger,
    _signalGateExcludedIds: AbstractTradingEngine.prototype._signalGateExcludedIds,
  };
}
{
  const legs = [
    { id: 'late', signalGate: { maxTriggers: 3, triggerCooldownSec: 30 } },
    { id: 'early', signalGate: normalizeSignalGate({ maxTriggers: 3 }).normalized },
    { id: 'exhaust', signalGate: { maxTriggers: 1, triggerCooldownSec: 30 } },
  ];
  const ctx = mkCtx(legs);
  ok('B0 缺省归一化腿自带 triggerCooldownSec=3', legs[1].signalGate.triggerCooldownSec === 3);
  ok('B1 无触发 → null', ctx._signalGateExcludedIds('0xtok', 1000) === null);
  ctx._sgRecordTrigger('0xtok', 'late', 1000);
  ctx._sgRecordTrigger('0xtok', 'early', 1000);
  ok('B2 触发后冷却窗内排除 late 与 early（门拒同算：记账即起算）',
    (() => { const ex = ctx._signalGateExcludedIds('0xtok', 1000 + 2999); return ex && ex.has('late') && ex.has('early'); })());
  ok('B3 恰线 3s（半开窗）放行 early、late 仍在 30s 冷却',
    (() => { const ex = ctx._signalGateExcludedIds('0xtok', 1000 + 3000); return ex && ex.has('late') && !ex.has('early'); })());
  ok('B3b 恰线 30s（半开窗）放行 late', ctx._signalGateExcludedIds('0xtok', 1000 + 30000) === null);
  ctx._sgRecordTrigger('0xtok', 'exhaust', 1000);
  ok('B5 maxTriggers 耗尽且冷却中也排除', (() => { const ex = ctx._signalGateExcludedIds('0xtok', 1000 + 1000); return ex && ex.has('exhaust'); })());
  ok('B6 maxTriggers 耗尽冷却期满仍永久排除', (() => { const ex = ctx._signalGateExcludedIds('0xtok', 1000 + 600000); return ex && ex.has('exhaust'); })());
  ok('B7 per-token 隔离：别的 token 不受 cool 影响', ctx._signalGateExcludedIds('0xtok2', 1000 + 100) === null);
  ok('B8 nowMs 缺失只做耗尽排除', (() => { const ex = ctx._signalGateExcludedIds('0xtok'); return ex && ex.has('exhaust') && !ex.has('late'); })());
  // 第二次触发刷新冷却锚
  ctx._sgRecordTrigger('0xtok', 'late', 5000);
  ok('B9 再次触发刷新冷却锚（5000+29999 仍在冷却）', ctx._signalGateExcludedIds('0xtok', 5000 + 29999)?.has('late') === true);
  ok('B10 计数=2 未达 maxTriggers=3（冷却期外可再次评估）', ctx._signalGateExcludedIds('0xtok', 5000 + 30000)?.has('late') !== true);
}

console.log('C. 两引擎接线源码锁');
{
  const ENG = fs.readFileSync(path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine.js'), 'utf8');
  const BT = fs.readFileSync(path.join(ROOT, 'src/trading-engine/implementations/BacktestEngine.js'), 'utf8');
  const ABS = fs.readFileSync(path.join(ROOT, 'src/trading-engine/core/AbstractTradingEngine.js'), 'utf8');
  const SE = fs.readFileSync(path.join(ROOT, 'src/strategies/StrategyEngine.js'), 'utf8');
  ok('C1 实时引擎初始化 _signalSourceLastTriggerAt', ENG.includes('this._signalSourceLastTriggerAt = new Map();'));
  ok('C2 回测引擎初始化 _signalSourceLastTriggerAt', BT.includes('this._signalSourceLastTriggerAt = new Map();'));
  ok('C3 实时引擎记账全部传 Date.now()（3 处）',
    (ENG.match(/_sgRecordTrigger\(tokenAddress, strategy\.id, Date\.now\(\)\)/g) || []).length === 3
    && !/_sgRecordTrigger\(tokenAddress, strategy\.id\)/.test(ENG));
  ok('C4 实时引擎排除集调用全部传时刻（2 处）',
    (ENG.match(/_signalGateExcludedIds\(tokenAddress, Date\.now\(\)\)/g) || []).length === 2
    && !/_signalGateExcludedIds\(tokenAddress\)/.test(ENG));
  ok('C5 回测引擎记账全部传虚拟 nowTs（3 处）',
    (BT.match(/_sgRecordTrigger\(tokenAddress, strategy\.id, nowTs\)/g) || []).length === 3
    && !/_sgRecordTrigger\(tokenAddress, strategy\.id\)/.test(BT));
  ok('C6 回测引擎排除集传 fireTs/nowTs（preFilter cheap 用 fireTs、evaluate 用 nowTs）',
    BT.includes('this._signalGateExcludedIds(tokenAddress, fireTs)')
    && BT.includes('this._signalGateExcludedIds(tokenAddress, nowTs)')
    && !/_signalGateExcludedIds\(tokenAddress\)/.test(BT));
  ok('C7 基类排除集读 triggerCooldownSec 并比较 nowMs - last < sec*1000',
    ABS.includes('s.signalGate.triggerCooldownSec') && ABS.includes('nowMs - last < cdSec * 1000'));
  ok('C8 基类记账写触发时刻（Number.isFinite(nowMs) → _signalSourceLastTriggerAt.set）',
    ABS.includes("this._signalSourceLastTriggerAt.get(tokenAddress)") && ABS.includes('t.set(legId, nowMs);'));
  ok('C9 normalizeSignalGate 白名单含 triggerCooldownSec 且缺省 3（T386）',
    SE.includes("'triggerCooldownSec'") && SE.includes('triggerCooldownSec: 3'));
}
console.log(`\nsignalGate 腿级触发冷却单测：${pass} 通过`);
