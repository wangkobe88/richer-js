#!/usr/bin/env node
/**
 * 回测 normal 信号落库开关（backtest.writeNormalSignals）——本地零 DB 零网络单测
 *
 * 背景（2026-12-17 用户裁定）：回测信号里 ~80% 是点位类型兜底 normal（未归入任何
 * 点位类型、丢弃不交易）的 blocked 行；多数实验不关心 normal 信号，只有少数实验
 * （normal 桶课题）需要。实验层配置 backtest.writeNormalSignals 缺省不写（false）：
 * 仅跳过 strategy_signals 的 insert/update，触发记账（_sgRecordTrigger）/指标
 * （totalSignals）/日志/回放结果零变化；设 true 恢复写库。
 *
 * 用例：
 *   A. 源码锁：配置读取缺省 false / 预分类先于 insert / normal 分支守卫
 *   B. 缺省（不写）normal：零 insert、零 update、触发记账与 totalSignals 照旧、返回 blocked
 *   C. writeNormalSignals=true：恢复 insert + pointType/blocked 两次 metadata 更新
 *   D. 非 normal 类型：缺省仍 insert（开关只影响 normal 兜底行）
 *
 * 用法：node test/_test_backtest_skip_normal_signal.cjs
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { BacktestEngine } = require('../src/trading-engine/implementations/BacktestEngine');

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  ✅ ${name}`); }
  else { failed++; console.error(`  ❌ ${name}${detail ? ` | ${detail}` : ''}`); }
}

const BT_PATH = path.join(__dirname, '../src/trading-engine/implementations/BacktestEngine.js');
const BT = fs.readFileSync(BT_PATH, 'utf8');

const TOKEN = '0xNoNormal0000000000000000000000000000001';
const TOKEN_OBJ = { token: TOKEN, chain: 'bsc', symbol: 'NRM', strategyExecutions: { preset: 1 } };

const STRAT = {
  id: 'buy_0_1', name: '买入策略 P1', action: 'buy', priority: 1, cards: 4,
  signalGate: { maxTriggers: 1, cheatRecheck: false, bpPassLevels: ['good', 'neutral'] },
};

function makeStub(over = {}) {
  const inserts = [];
  const updates = [];
  const calls = [];
  const logs = [];
  const stub = {
    _experimentId: 'bt-normal-test',
    _buyingTokens: new Set(),
    _tokenBlacklist: new Map(),
    _narrativeBlockedTokens: new Set(),
    _tokenMeta: new Map(),
    _buySignalThrottle: { admit: () => ({ ok: true }) },
    _strategyEngine: {
      evaluate: () => STRAT,
      evaluateCondition: () => true,
      getAllStrategies: () => [{ id: STRAT.id }],
    },
    _tokenPool: {
      initStrategyExecutions: () => {},
      getCurrentRound: () => 0,
      getLastPairReturnRate: () => 0,
    },
    _factorAggregator: {
      getTokenState: () => ({}),
      markBuyFire: () => {},
      clearBuyFire: () => {},
    },
    logger: {
      info: (id, tag, msg) => logs.push(String(msg)),
      warn: () => {},
      error: (id, tag, msg) => logs.push('ERR:' + String(msg)),
      debug: () => {},
    },
    _signalGateReal: true,
    _signalGateExcludedIds: () => null,
    _sgExcludedIds: null,
    _sgTriggerCount: () => 0,
    _sgRecordTrigger: (addr, legId) => calls.push(`sgRecordTrigger:${legId}`),
    _classifyPointType: () => {
      calls.push('classify');
      return { type: 'normal', label: '普通兜底', policy: {}, version: 'PT279', snapshot: {} };
    },
    _premiseEnabled: false,
    _gateLayerUnified: true,
    _gateLayerEvaluate: async () => ({
      pass: false, primary: { gate: 'bp', reason: 'bp_gate_insufficient_history' },
      reason: 'bp_gate_insufficient_history',
    }),
    _fpRetryOnReject: async () => { calls.push('fpRetryOnReject'); },
    _updateSignalMetadata: async (sid, patch) => { updates.push({ sid, patch }); },
    _updateSignalStatus: async (sid, st) => { updates.push({ sid, patch: { _status: st } }); },
    _writeBufferEnabled: true,
    _writeBuffer: {
      addSignalInsert(row) { inserts.push(row); },
      addSignalUpdate(sid, data) { updates.push({ sid, patch: data }); },
    },
    metrics: { totalSignals: 0, executedSignals: 0 },
    _mapGmgnRiskFactors: (r) => r,
    __inserts: inserts,
    __updates: updates,
    __calls: calls,
    __logs: logs,
  };
  Object.assign(stub, over);
  return stub;
}

const FACTORS = {
  currentPrice: 2e-6,
  currentPriceBnb: 3e-9,
  age: 10,
  tokenAgeSec: 600,
  tradeCount: 40,
  buyWallets: 3,
  buyVolumeBnb: 1.2,
};

async function run(stub) {
  return BacktestEngine.prototype._evaluateBuyPath.call(
    stub, TOKEN_OBJ, FACTORS, { platform: 'fourmeme' }, 1_700_000_000_000);
}

async function main() {
  console.log('A. 源码锁（配置缺省 false + 预分类先于 insert + normal 分支守卫）');
  {
    check('A1 开关读取 backtestConfig.writeNormalSignals === true（缺省 false=不写）',
      BT.includes('this._writeNormalSignals = backtestConfig.writeNormalSignals === true;'));
    const iCls = BT.indexOf('const _ptInfo = _signalGateLegReal ? this._classifyPointType(factorResults) : null;');
    const iIns = BT.indexOf('this._writeBuffer.addSignalInsert(tradeSignal.toDatabaseFormat());');
    check('A2 点位类型预分类先于信号 insert（normal 不落库开关依赖此序）',
      iCls > 0 && iIns > 0 && iCls < iIns, `cls=${iCls} ins=${iIns}`);
    check('A3 normal 分支保留触发记账（_sgRecordTrigger 在 normal 早退分支内）',
      BT.includes("if (!opts.resume) this._sgRecordTrigger(tokenAddress, strategy.id, nowTs);"));
    check('A4 跳过守卫要求 !opts.resume（续跑路径沿用既有 signalId 行为不变）',
      BT.includes('const _skipNormalSignalWrite = !opts.resume && !!_ptInfo && _ptInfo.type === \'normal\''));
    check('A5 跳过开关只认 writeNormalSignals === true 的显式打开（无兜底）',
      BT.includes("&& this._writeNormalSignals !== true;"));
  }

  console.log('B. 缺省（不写 normal 信号）');
  {
    const stub = makeStub(); // _writeNormalSignals 未设 = 缺省不写
    const r = await run(stub);
    check('B1 仍返回未归入任何点位类型（丢弃不交易）',
      r.success === false && /未归入任何点位类型/.test(r.reason), JSON.stringify(r));
    check('B2 零 signal insert、零 update（strategy_signals 不落行）',
      stub.__inserts.length === 0 && stub.__updates.length === 0,
      `ins=${stub.__inserts.length} upd=${stub.__updates.length}`);
    check('B3 触发记账照旧恰 1 次（触发预算语义不变）',
      stub.__calls.filter((c) => c === 'sgRecordTrigger:' + STRAT.id).length === 1, JSON.stringify(stub.__calls));
    check('B4 指标 totalSignals 照旧 +1（回放日志/信号数与旧行为一致）',
      stub.metrics.totalSignals === 1, `totalSignals=${stub.metrics.totalSignals}`);
    check('B5 分类恰 1 次且日志仍有「点位类型未捕捉」行',
      stub.__calls.filter((c) => c === 'classify').length === 1
      && stub.__logs.some((l) => l.includes('点位类型未捕捉')),
      JSON.stringify(stub.__calls));
  }

  console.log('C. writeNormalSignals=true（必要时候打开：恢复旧写库行为）');
  {
    const stub = makeStub({ _writeNormalSignals: true });
    const r = await run(stub);
    check('C1 仍返回未归入任何点位类型', r.success === false && /未归入任何点位类型/.test(r.reason));
    check('C2 signal insert 恰 1 行（带 trendFactors/price 等初始 metadata）',
      stub.__inserts.length === 1 && stub.__inserts[0].experiment_id === 'bt-normal-test'
      && stub.__inserts[0].metadata && stub.__inserts[0].metadata.trendFactors,
      `ins=${stub.__inserts.length}`);
    check('C3 pointType + blocked 两次 metadata 更新照旧（与旧行为同形状）',
      stub.__updates.length === 2
      && stub.__updates.some((u) => u.patch && u.patch.pointType && u.patch.pointType.type === 'normal')
      && stub.__updates.some((u) => u.patch && (u.patch.execution_status === 'blocked'
        || (u.patch.metadata && u.patch.metadata.execution_status === 'blocked'))),
      JSON.stringify(stub.__updates.map((u) => Object.keys(u.patch || {}))));
    check('C4 触发记账/totalSignals 照旧',
      stub.__calls.filter((c) => c === 'sgRecordTrigger:' + STRAT.id).length === 1
      && stub.metrics.totalSignals === 1);
  }

  console.log('D. 非 normal 类型：缺省仍 insert（开关只影响 normal 兜底行）');
  {
    const stub = makeStub({
      _classifyPointType: () => ({ type: 'market_maker_regular_pit', label: '普通做市币', policy: {}, version: 'PT279', snapshot: {} }),
    });
    const r = await run(stub);
    check('D1 非 normal 仍 insert 且进 pointType 更新（门层 BP 拒为 stub 预期）',
      stub.__inserts.length === 1
      && stub.__updates.some((u) => u.patch && u.patch.pointType && u.patch.pointType.type === 'market_maker_regular_pit')
      && r.success === false && /bp_gate_insufficient_history/.test(String(r.reason)),
      `ins=${stub.__inserts.length} upd=${JSON.stringify(stub.__updates.map((u) => Object.keys(u.patch || {})))} r=${JSON.stringify(r)}`);
  }

  console.log(`\n${'='.repeat(60)}`);
  console.log(`回测 normal 信号落库开关单测：${passed} 通过，${failed} 失败`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error('单测运行异常:', e); process.exit(1); });
