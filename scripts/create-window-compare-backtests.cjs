#!/usr/bin/env node
/**
 * 创建「恢复虚拟盘之后数据窗口」的 A/B 对比回测（策略=虚拟实验整包）：
 *   before = backtest.ignoreLaunchPriceBnb=true（旧口径：回落平台常量）
 *   after  = 无该键（新口径：每票真实发行价 P₀）
 *
 * 通道：sourceExperimentId（源实验=恢复后的虚拟盘 e52f509c，读 experiment_tokens.launch_price_bnb）
 *     + startTime/endTime 限定回放窗（虚拟盘恢复时刻 → 数据最新）。
 *   —— 不能用「时间窗口通道（startTime+endTime 无源 id）」：那条通道读 wss_events 的
 *      token_create payload，不含 launchPriceBnb，真实 P₀ 会回落常量，A/B 无效。
 *
 * 用法：
 *   node scripts/create-window-compare-backtests.cjs --dry-run   # 只打印预览
 *   node scripts/create-window-compare-backtests.cjs             # 真建两个实验
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });

const argv = process.argv.slice(2);
const arg = (k, dflt) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : dflt; };
const SOURCE = arg('--source', 'e52f509c-da0d-411b-9a70-2ca0f19c016e');
const START_TIME = arg('--start', '2026-12-07T00:23:51Z');
const END_TIME = arg('--end', '2026-12-07T09:00:00Z');
const TAG = arg('--tag', '窗口');
const DRY = argv.includes('--dry-run');

async function main() {
  const { ExperimentFactory } = require('../src/trading-engine/factories/ExperimentFactory');
  const factory = ExperimentFactory.getInstance();
  const src = await factory.load(SOURCE);
  if (!src) throw new Error(`源虚拟实验不存在: ${SOURCE}`);

  for (const [tag, ignore] of [['before-常量', true], ['after-真实P0', false]]) {
    const cfg = JSON.parse(JSON.stringify(src.config));
    delete cfg.virtual;
    cfg.name = `${TAG}P0对比-${tag}`;
    cfg.description = `${tag}口径（strategy=${src.config.strategyId}，源实验=${SOURCE}，窗口=${START_TIME}~${END_TIME}）`;
    cfg.backtest = {
      sourceExperimentId: SOURCE,
      startTime: START_TIME,
      endTime: END_TIME,
      initialBalance: 100,
      signalGateReal: true, // ⚠ 必须：22 买腿全 signalGate，缺省 false=回测恒拒 → 0 信号
      ...(ignore ? { ignoreLaunchPriceBnb: true } : {}),
    };

    if (DRY) {
      console.log(`===== ${tag} 预览 =====`);
      console.log('  name:', cfg.name);
      console.log('  strategyId:', cfg.strategyId);
      console.log('  backtest:', JSON.stringify(cfg.backtest));
      continue;
    }
    const exp = await factory.createFromConfig(cfg, 'backtest');
    console.log(`${tag.toUpperCase()}_ID=${exp.id}`);
  }
  if (DRY) console.log('\n[dry-run] 未建；去掉 --dry-run 真建');
}

main().catch((e) => { console.error('FATAL', e.message, e.stack); process.exit(1); });
