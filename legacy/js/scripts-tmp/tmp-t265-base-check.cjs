#!/usr/bin/env node
/**
 * T265 对拍基底配置核对（182 跑；单行读）：两个基底的 trading_mode / status / 回测通道 / 点位类型激活 /
 * 卖出过滤门配置 / 引擎级止损 / TPA 段 / 卡牌——克隆前确认对拍口径。
 * 用法：node scripts/tmp-t265-base-check.cjs <实验 id> [<实验 id> …]
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });

(async () => {
  const { dbManager } = require('../src/services/dbManager');
  const db = dbManager.getClient();
  for (const id of process.argv.slice(2)) {
    const r = await db.from('experiments').select('id, experiment_name, status, trading_mode, config').eq('id', id).limit(1);
    if (r.error) throw new Error(r.error.message);
    const e = r.data && r.data[0];
    if (!e) { console.log(`${id}: 未找到`); continue; }
    const c = e.config || {};
    const ws = c.fourmemeWs || {};
    const pick = (o, ks) => Object.fromEntries(ks.filter((k) => o && o[k] !== undefined).map((k) => [k, o[k]]));
    console.log(`\n== ${e.name} (${String(e.id).slice(0, 8)}) status=${e.status} mode=${e.trading_mode}`);
    console.log('  strategyId:', c.strategyId, '| strategyResolved.version:', c.strategyResolved && c.strategyResolved.version);
    console.log('  backtest:', JSON.stringify(pick(c.backtest || {}, ['sourceExperimentId', 'caseCollectionId', 'startTime', 'endTime', 'signalGateReal', 'stripSenderAddress', 'tickBuildSkip', 'maxTickRows'])));
    console.log('  pointTypes:', JSON.stringify(c.pointTypes || null));
    console.log('  sellPointTypes:', JSON.stringify(c.sellPointTypes || null));
    console.log('  positionManagement:', JSON.stringify(c.positionManagement || null));
    console.log('  stopLoss:', JSON.stringify(c.stopLoss === undefined ? '(无段)' : c.stopLoss));
    console.log('  factorSellFilter:', JSON.stringify(ws.factorSellFilter === undefined ? '(无段=默认全开)' : ws.factorSellFilter));
    console.log('  ws 段键:', Object.keys(ws).join(','));
    console.log('  tokenPositionAnalyzer:', JSON.stringify(c.tokenPositionAnalyzer === undefined ? '(无段)' : c.tokenPositionAnalyzer));
    console.log('  tpaCheck:', JSON.stringify(ws.tpaCheck === undefined ? '(无段)' : ws.tpaCheck));
    console.log('  顶层键:', Object.keys(c).join(','));
  }
  process.exit(0);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
