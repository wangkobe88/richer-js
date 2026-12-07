#!/usr/bin/env node
/**
 * 基于当前 running 虚拟盘（e52f509c）克隆一个新的虚拟实验，改用 strategy_library 最新版策略。
 * strategyId 不变（479f3109），删除 config.strategyResolved 旧缓存 → 启动时 _resolveStrategyPack
 * 重新读 strategy_library 最新 definition（当前 v104）。
 *
 * 用法：node scripts/create-v104-virtual.cjs [--dry-run]
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });

const SOURCE = 'e52f509c-da0d-411b-9a70-2ca0f19c016e';
const DRY = process.argv.includes('--dry-run');

async function main() {
  const { ExperimentFactory } = require('../src/trading-engine/factories/ExperimentFactory');
  const factory = ExperimentFactory.getInstance();
  const src = await factory.load(SOURCE);
  if (!src) throw new Error(`源虚拟实验不存在: ${SOURCE}`);

  const cfg = JSON.parse(JSON.stringify(src.config));
  cfg.name = cfg.name.replace(/主包v\d+/, '主包v104');
  cfg.description = (cfg.description || '') + ' | 策略包升级→strategy_library 最新版（v104）';
  // 删旧解析缓存，启动时重新解析 strategy_library 最新 version
  delete cfg.strategyResolved;

  if (DRY) {
    console.log('===== 预览 =====');
    console.log('  name:', cfg.name);
    console.log('  strategyId:', cfg.strategyId);
    console.log('  platform:', cfg.platform, 'blockchain:', cfg.blockchain);
    console.log('  strategyResolved 已删:', !('strategyResolved' in cfg));
    return;
  }
  const exp = await factory.createFromConfig(cfg, 'virtual');
  console.log('NEW_VIRTUAL_ID=' + exp.id);
}

main().catch((e) => { console.error('FATAL', e.message, e.stack); process.exit(1); });
