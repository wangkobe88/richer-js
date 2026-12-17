#!/usr/bin/env node
/**
 * 一次性脚本：从 w3-base（2f53059e，现行 PT163/FP83 策略）整包克隆 config，
 * 创建「近期新一轮金狗 190 票」Case 集合回测实验——只换数据源（backtest 段→caseCollectionId），
 * 策略包/门链/机制段全保真。本地跑（单行读写轻查询）。用后可删。
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager');

const BASE_ID = '2f53059e-4508-45d8-854f-6973248a597d';        // t313x38-w3-base（PT163/FP83 现行策略）
const COLLECTION_ID = 'afd3c34f-19d7-431a-a13f-19d94f9aab0c';  // 近期新一轮金狗（190 票）
const NEW_NAME = 'jindog190-pt163-case';
const DRY = process.argv.includes('--dry');

(async () => {
  const db = dbManager.getClient();
  const { data: base, error } = await db.from('experiments').select('*').eq('id', BASE_ID).single();
  if (error || !base) throw new Error('基底实验不存在: ' + BASE_ID + ' ' + (error && error.message));

  // 集合成员数与同步状态护栏
  const { count, error: ce } = await db.from('case_collection_tokens').select('*', { count: 'exact', head: true }).eq('collection_id', COLLECTION_ID);
  if (ce) throw new Error('集合查询失败: ' + ce.message);
  const { data: unsynced, error: ue } = await db.from('case_collection_tokens')
    .select('sync_state').eq('collection_id', COLLECTION_ID).neq('sync_state', 'synced').limit(1);
  if (ue) throw new Error('sync 查询失败: ' + ue.message);
  if (unsynced && unsynced.length) throw new Error('集合存在未 synced 成员，回测会 fail-fast');
  if (!count) throw new Error('集合为空');

  const cfg = JSON.parse(JSON.stringify(base.config || {}));
  cfg.name = NEW_NAME;
  cfg.description = '近期新一轮金狗 190 票 Case 集合回测（现行策略：主包 trading-standard-v1 v122 / PT163 / FP83 / SPT4，克隆自 w3-base 2f53059e，仅换数据源）';
  delete cfg.strategyResolved; // 陈旧审计（引擎启动重解析）

  cfg.backtest = {
    caseCollectionId: COLLECTION_ID,
    signalGateReal: base.config?.backtest?.signalGateReal === true,
    initialBalance: base.config?.backtest?.initialBalance ?? 100,
  };

  const row = {
    experiment_name: NEW_NAME,
    experiment_description: '近期新一轮金狗 190 票 Case 集合回测：现行策略（pack v122 / PT163 / FP83 / SPT4，单做市缺省）——克隆 w3-base 2f53059e 整包 config，仅换数据源 backtest.caseCollectionId；门链真调继承',
    status: 'stopped',
    trading_mode: 'backtest',
    strategy_type: base.strategy_type,
    blockchain: base.blockchain || 'bsc',
    kline_type: base.kline_type || '1m',
    config: cfg,
  };

  if (DRY) {
    console.log('── DRY RUN ──');
    console.log('基底:', BASE_ID, '|', base.experiment_name, '|', base.trading_mode);
    console.log('集合:', COLLECTION_ID, '| 成员数', count, '| 全 synced');
    console.log('新实验名:', NEW_NAME);
    console.log('backtest 段:', JSON.stringify(cfg.backtest));
    console.log('strategyId:', cfg.strategyId);
    console.log('platform:', cfg.platform);
    process.exit(0);
  }

  const { data: inserted, error: insErr } = await db.from('experiments').insert(row).select('id').single();
  if (insErr) throw new Error('插入失败: ' + insErr.message);
  console.log('✅ 新实验:', inserted.id, '|', NEW_NAME);
  console.log('backtest 段:', JSON.stringify(cfg.backtest));
  process.exit(0);
})().catch((e) => { console.error('❌ 失败:', e.message); process.exit(1); });
