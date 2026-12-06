#!/usr/bin/env node

/**
 * 实验重启清 stopped_at 零 DB 单测（2026-12-06 统计监控页恒空事故衍生）
 *
 * 事故形状：虚拟实验重启（stop → 再 start）时，`_updateExperimentStatus('stopped')` /
 * `ExperimentFactory.updateStatus('stopped')` 写了 stopped_at，但切回 `running` 时
 * 只写 started_at 不清 stopped_at → running 实验残留 stopped_at < started_at。
 * 结果：ExperimentHourlyStatsService 的窗口 end(stopped_at) <= start(started_at)
 * 命中「脏窗口」早退返回 hours=[]，统计监控页恒空；详情页 duration 恒负。
 *
 * 修复口径：切到 running 时一并 `stopped_at = null`（引擎基类 + ExperimentFactory
 * + Experiment 实体 start() 三处同款）。
 *
 * 事故现场反证：拿掉 `updateData.stopped_at = null`（引擎基类或 ExperimentFactory
 * 任一处），本测 A/C 段的 captured 缺 stopped_at 键即失败。
 *
 * 零 DB 零网络：打桩 dbManager.getClient 返回捕获 updateData 的假客户端；
 * 基类方法经 prototype.call(fakeThis) 直调、工厂方法覆盖 this.supabase 直调。
 */

'use strict';

const { dbManager } = require('../src/services/dbManager');
const { AbstractTradingEngine } = require('../src/trading-engine/core/AbstractTradingEngine');
const { ExperimentFactory } = require('../src/trading-engine/factories/ExperimentFactory');
const { Experiment } = require('../src/trading-engine/entities/Experiment');

let passed = 0;
let failed = 0;

function assert(cond, msg) {
  if (cond) { passed++; console.log(`  ✅ ${msg}`); }
  else { failed++; console.error(`  ❌ ${msg}`); }
}

// 假 supabase：.from('experiments').update(data).eq('id', id) 捕获 data 返回 {error:null}
function makeFakeSupabase() {
  const updates = [];
  const client = {
    from(table) {
      return {
        update(data) {
          updates.push({ table, data });
          return { eq: async () => ({ error: null }) };
        },
      };
    },
  };
  return { client, updates };
}

async function main() {
  console.log('\n===== A 段：引擎基类 _updateExperimentStatus =====');
  {
    const fake = makeFakeSupabase();
    const orig = dbManager.getClient;
    dbManager.getClient = () => fake.client;
    try {
      const fakeThis = { _experimentId: 'exp-1', _logger: { info() {}, error() {} } };
      await AbstractTradingEngine.prototype._updateExperimentStatus.call(fakeThis, 'running');
      assert(fake.updates.length === 1 && fake.updates[0].table === 'experiments',
        'running 触发一次 experiments.update');
      const d = fake.updates[0].data;
      assert(d.status === 'running' && typeof d.started_at === 'string' && d.started_at.endsWith('Z'),
        'running 写 started_at（ISO）');
      assert(Object.prototype.hasOwnProperty.call(d, 'stopped_at') && d.stopped_at === null,
        'running 显式清 stopped_at=null（事故现场反证：去掉该行即失败）');

      await AbstractTradingEngine.prototype._updateExperimentStatus.call(fakeThis, 'stopped');
      const d2 = fake.updates[1].data;
      assert(d2.status === 'stopped' && typeof d2.stopped_at === 'string' && d2.stopped_at.endsWith('Z'),
        'stopped 仍写 stopped_at（ISO，不清空语义保留）');
    } finally {
      dbManager.getClient = orig;
    }
  }

  console.log('\n===== B 段：ExperimentFactory.updateStatus =====');
  {
    const fake = makeFakeSupabase();
    const orig = dbManager.getClient;
    dbManager.getClient = () => fake.client;
    try {
      const factory = new ExperimentFactory();
      factory.supabase = fake.client; // 覆盖构造时拿到的真客户端

      await factory.updateStatus('exp-2', 'running');
      const d = fake.updates[0].data;
      assert(d.status === 'running' && typeof d.started_at === 'string',
        'running 写 started_at');
      assert(Object.prototype.hasOwnProperty.call(d, 'stopped_at') && d.stopped_at === null,
        'running 显式清 stopped_at=null（事故现场反证）');

      await factory.updateStatus('exp-2', 'stopped');
      const d2 = fake.updates[1].data;
      assert(d2.status === 'stopped' && typeof d2.stopped_at === 'string',
        'stopped 仍写 stopped_at');
    } finally {
      dbManager.getClient = orig;
    }
  }

  console.log('\n===== C 段：Experiment 实体 start() 清内存 stoppedAt =====');
  {
    const e = new Experiment({ id: 'e-1', status: 'stopped' });
    e.stoppedAt = new Date('2026-12-06T07:24:51Z');
    e.startedAt = new Date('2026-12-06T07:25:23Z');
    const before = e.getDuration();
    assert(before < 0, `重启前内存态 duration 为负（复现事故形状）：${before}ms`);
    e.start();
    assert(e.status === 'running' && e.stoppedAt === null,
      'start() 清 stoppedAt=null（getDuration 回到 now-起始为正）');
    assert(e.getDuration() >= 0, `start() 后 duration 非负：${e.getDuration()}ms`);
  }

  console.log(`\n===== 结果：${passed} 通过 / ${failed} 失败 =====`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error('测试执行异常:', e); process.exit(1); });
