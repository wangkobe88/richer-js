#!/usr/bin/env node
/**
 * LAT-2：SenderResolver.waitTokenIdle 事件驱动化单测（零 DB 零网络）
 *
 * 断言：
 *   1. done 水位推进即唤醒 waiter（经 _pushResolved → setImmediate），不靠 25ms 轮询；
 *   2. watermark 语义保持：调用时刻的 target 快照，等待期新入队行不拉长等待；
 *   3. deadline 帽：永不完成 → 到时返回 false，waiter 表清空（不泄漏）；
 *   4. stop() 释放全部 waiter 返回 false；
 *   5. pendingFor 口径不变；多 waiter 同时满足一起唤醒。
 *
 * 运行：node test/_test_wait_token_idle_event.cjs
 */

'use strict';
const assert = require('assert');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { SenderResolver } = require(path.join(ROOT, 'src/collectors/sender-resolver'));

let passed = 0;
function ok(cond, label, detail) {
  if (!cond) throw new Error(`FAIL: ${label}${detail ? ` | ${detail}` : ''}`);
  passed++;
  console.log(`  ✅ ${label}`);
}

const quietLogger = { info() {}, warn() {}, error() {}, debug() {}, log() {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  // 1. 事件驱动唤醒 + 延迟显著低于旧 25ms 轮询
  {
    const r = new SenderResolver({ concurrency: 0 }, quietLogger);
    const pushed = [];
    r.submit({ tickRow: { token_address: '0xtok1', tx_hash: 'h1' }, trader: '0xrouter', txHash: 'h1', pushRow: (x) => pushed.push(x) });
    ok(r.pendingFor('0xtok1') === 1, '入队后 pending=1');
    const t0 = Date.now();
    const p = r.waitTokenIdle('0xtok1', 2000);
    // 模拟解析完成（_pushResolved 是水位推进唯一写点）
    r._pushResolved(r._backlog[0], '0xeoa');
    const ok1 = await p;
    const elapsed = Date.now() - t0;
    ok(ok1 === true, 'done 推进后 waiter resolve(true)');
    ok(elapsed <= 20, `事件驱动唤醒及时（${elapsed}ms ≤ 20ms，旧轮询可达 25ms）`);
    ok(r.pendingFor('0xtok1') === 0, 'pending 归零');
    ok(r._idleWaiters.size === 0, 'waiter 表清空');
  }

  // 2. watermark 语义：调用时 target 快照，等待期新入队不拉长等待
  {
    const r = new SenderResolver({ concurrency: 0 }, quietLogger);
    const pushed = [];
    r.submit({ tickRow: { token_address: '0xtok2', tx_hash: 'h1' }, trader: '0xrouter', txHash: 'h1', pushRow: (x) => pushed.push(x) });
    const p = r.waitTokenIdle('0xtok2', 500);
    // 等待启动后再入队一行（enq=2）
    r.submit({ tickRow: { token_address: '0xtok2', tx_hash: 'h2' }, trader: '0xrouter', txHash: 'h2', pushRow: (x) => pushed.push(x) });
    ok(r.pendingFor('0xtok2') === 2, '等待期新入队后 pending=2');
    // 只完成第一行 → 应已满足 target=1
    const first = r._backlog.find((x) => x.tickRow.tx_hash === 'h1');
    r._pushResolved(first, '0xeoa');
    const ok2 = await p;
    ok(ok2 === true, '只完成调用时刻 target 行即唤醒（不被后入队行拉长）');
    ok(r.pendingFor('0xtok2') === 1, '后入队行仍 pending=1');
  }

  // 3. deadline 帽 + 清理
  {
    const r = new SenderResolver({ concurrency: 0 }, quietLogger);
    r.submit({ tickRow: { token_address: '0xtok3', tx_hash: 'h1' }, trader: '0xrouter', txHash: 'h1', pushRow: () => {} });
    const t0 = Date.now();
    const res = await r.waitTokenIdle('0xtok3', 60);
    ok(res === false && Date.now() - t0 >= 45, 'deadline 到返回 false');
    ok(r._idleWaiters.size === 0, 'deadline 后 waiter 清理');
  }

  // 4. 多 waiter 同时满足
  {
    const r = new SenderResolver({ concurrency: 0 }, quietLogger);
    r.submit({ tickRow: { token_address: '0xtok4', tx_hash: 'h1' }, trader: '0xrouter', txHash: 'h1', pushRow: () => {} });
    const p1 = r.waitTokenIdle('0xtok4', 500);
    const p2 = r.waitTokenIdle('0xtok4', 500);
    r._pushResolved(r._backlog[0], '0xeoa');
    const [r1, r2] = await Promise.all([p1, p2]);
    ok(r1 === true && r2 === true, '多 waiter 同时唤醒');
    ok(r._idleWaiters.size === 0, '多 waiter 清理');
  }

  // 5. stop 释放 waiter（false）
  {
    const r = new SenderResolver({ concurrency: 0 }, quietLogger);
    r.submit({ tickRow: { token_address: '0xtok5', tx_hash: 'h1' }, trader: '0xrouter', txHash: 'h1', pushRow: () => {} });
    const p = r.waitTokenIdle('0xtok5', 5000);
    await sleep(5);
    await r.stop();
    const res = await p;
    ok(res === false, 'stop 释放 waiter 返回 false');
    ok(r._idleWaiters.size === 0, 'stop 后 waiter 表空');
  }

  console.log(`\n✅ 全部通过（${passed} 条）`);
}

main().catch((e) => { console.error(e && e.stack ? e.stack : e); process.exit(1); });
