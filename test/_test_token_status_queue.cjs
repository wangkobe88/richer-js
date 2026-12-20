#!/usr/bin/env node
/**
 * LAT-9：成交后内存态优先 + experiment_tokens 状态写排队单测（零 DB 零网络）
 *
 * 断言：
 *   1. _queueTokenStatusWrite 同 token 串行（bought 慢写未完成时 sold 写排队，顺序不颠倒）；
 *   2. 不同 token 互不阻塞；
 *   3. 单次写失败不阻断后续写（error 留痕）；队列清空后再次写入正常；
 *   4. 源码锁：_evaluateBuyPath 成功块 setBuyState 先于 tokenStatus 排队写；
 *      _executeManualBuy 同款；live 非阻塞（不 await 队列）。
 *
 * 运行：node test/_test_token_status_queue.cjs
 */
'use strict';
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const ROOT = path.resolve(__dirname, '..');
const { FourMemeWssTradingEngine } = require(path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine'));

let passed = 0;
function ok(cond, label, detail) {
  if (!cond) throw new Error(`FAIL: ${label}${detail ? ` | ${detail}` : ''}`);
  passed++;
  console.log(`  ✅ ${label}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  // 1 & 2：串行保序 + 跨 token 并行
  {
    const calls = [];
    const errors = [];
    const self = {
      _experimentId: 'exp-1',
      logger: { error: (...a) => errors.push(a), warn() {}, info() {} },
      dataService: {
        async updateTokenStatus(exp, token, status) {
          calls.push(`${token}:${status}:start`);
          await sleep(token === '0xAAA' && status === 'bought' ? 40 : 5);
          calls.push(`${token}:${status}:end`);
        },
      },
    };
    FourMemeWssTradingEngine.prototype._queueTokenStatusWrite.call(self, '0xAAA', 'bought');
    await sleep(5);
    FourMemeWssTradingEngine.prototype._queueTokenStatusWrite.call(self, '0xAAA', 'sold');
    FourMemeWssTradingEngine.prototype._queueTokenStatusWrite.call(self, '0xBBB', 'bought');
    await sleep(80);
    const a = calls.filter((c) => c.startsWith('0xAAA'));
    ok(a.join('>') === '0xAAA:bought:start>0xAAA:bought:end>0xAAA:sold:start>0xAAA:sold:end',
      `同 token 状态写严格串行保序（${a.join('>')}）`);
    const bb = calls.indexOf('0xBBB:bought:end');
    const aEnd = calls.indexOf('0xAAA:bought:end');
    ok(bb !== -1 && bb < aEnd, '不同 token 不互相阻塞（BBB 在 AAA 慢写完成前已结束）');
    ok(self._tokenStatusWriteChains.size === 0, '全部完成后队列清理');
  }

  // 3：失败不阻断 + 后续恢复
  {
    let n = 0;
    const errors = [];
    const self = {
      _experimentId: 'exp-2',
      logger: { error: (...a) => errors.push(a), warn() {}, info() {} },
      dataService: {
        async updateTokenStatus() { n++; if (n === 1) throw new Error('db down'); },
      },
    };
    await FourMemeWssTradingEngine.prototype._queueTokenStatusWrite.call(self, '0xC', 'bought');
    await FourMemeWssTradingEngine.prototype._queueTokenStatusWrite.call(self, '0xC', 'sold');
    ok(n === 2 && errors.length === 1, '首写失败留 error 日志且后续写照常执行');
  }

  // 4：源码锁（状态就绪先于 DB 写；live 非阻塞）
  {
    const src = fs.readFileSync(path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine.js'), 'utf8');
    const evalSeg = src.slice(src.indexOf('async _evaluateBuyPath('), src.indexOf('async _executeBuyLive('));
    const iState = evalSeg.indexOf('this._factorAggregator.setBuyState(token.token');
    const iQueue = evalSeg.indexOf("this._queueTokenStatusWrite(token.token, 'bought')");
    ok(iState !== -1 && iQueue !== -1 && iState < iQueue, '_evaluateBuyPath：setBuyState 在状态写之前（内存态优先）');
    ok(/if \(this\._isLive\) \{\s*this\._queueTokenStatusWrite\(token\.token, 'bought'\);/.test(src), '策略买 live 非阻塞排队写状态');
    const manSeg = src.slice(src.indexOf('async _executeManualBuy('), src.indexOf('async _executeManualSell('));
    const mState = manSeg.indexOf('this._factorAggregator.setBuyState(tokenAddress');
    const mQueue = manSeg.indexOf("this._queueTokenStatusWrite(tokenAddress, 'bought')");
    ok(mState !== -1 && mQueue !== -1 && mState < mQueue, '_executeManualBuy：setBuyState 先于状态写');
  }

  console.log(`\n✅ 全部通过（${passed} 条）`);
}
main().catch((e) => { console.error(e && e.stack ? e.stack : e); process.exit(1); });
