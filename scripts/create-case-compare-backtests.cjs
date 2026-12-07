#!/usr/bin/env node
/**
 * 创建 case 集合 A/B 对比的两个回测实验（策略=虚拟实验整包）：
 *   before = backtest.ignoreLaunchPriceBnb=true（旧口径：回落平台常量）
 *   after  = 无该键（新口径：每票真实发行价 P₀）
 *
 * 用法：
 *   node scripts/create-case-compare-backtests.cjs --dry-run   # 只打印预览不建
 *   node scripts/create-case-compare-backtests.cjs             # 真建两个实验
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });

const VIRTUAL = '560d4528-c8dc-4f7f-80a3-148c9af0da5d';
const COLLECTION = 'afd3c34f-19d7-431a-a13f-19d94f9aab0c';
const DRY = process.argv.includes('--dry-run');

async function main() {
  const { ExperimentFactory } = require('../src/trading-engine/factories/ExperimentFactory');
  const factory = ExperimentFactory.getInstance();
  const src = await factory.load(VIRTUAL);
  if (!src) throw new Error(`虚拟实验不存在: ${VIRTUAL}`);

  for (const [tag, ignore] of [['before-常量', true], ['after-真实P0', false]]) {
    const cfg = JSON.parse(JSON.stringify(src.config));
    delete cfg.virtual; // 虚拟盘专用，回测不需要（回测余额走 backtest.initialBalance）
    cfg.name = `P0对比-${tag}`;
    cfg.description = `${tag}口径（strategy=${src.config.strategyId}，集合=${COLLECTION}）`;
    cfg.backtest = {
      caseCollectionId: COLLECTION,
      initialBalance: 100,
      signalGateReal: true, // ⚠ 必须：trading-standard-v1 的 22 买腿全 signalGate，缺省 false=回测恒拒 → 0 信号
      ...(ignore ? { ignoreLaunchPriceBnb: true } : {}),
    };

    if (DRY) {
      console.log(`===== ${tag} 预览 =====`);
      console.log('  name:', cfg.name);
      console.log('  strategyId:', cfg.strategyId);
      console.log('  platform:', cfg.platform);
      console.log('  backtest:', JSON.stringify(cfg.backtest));
      console.log('  strategiesConfig keys:', Object.keys(cfg.strategiesConfig || {}));
      continue;
    }
    const exp = await factory.createFromConfig(cfg, 'backtest');
    console.log(`${tag.toUpperCase()}_ID=${exp.id}`);
  }
  if (DRY) console.log('\n[dry-run] 未建；去掉 --dry-run 真建');
}

main().catch((e) => { console.error('FATAL', e.message, e.stack); process.exit(1); });
