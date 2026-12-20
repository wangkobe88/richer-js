#!/usr/bin/env node
'use strict';
/**
 * 182 远程预检（只读）：输出当前工作树版本、基线模板配置、策略包版本、是否有回测在跑。
 * 用法（在远程工作树内）：
 *   node plugins/strategy-loop/scripts/inspect-baseline.cjs --template <expId>
 */
const path = require('path');
const REPO_ROOT = process.env.RJ_ROOT || path.resolve(__dirname, '..', '..', '..');

async function main() {
  const argv = process.argv.slice(2);
  const arg = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  const templateId = arg('--template');
  if (!templateId) { console.error('用法：node inspect-baseline.cjs --template <expId>'); process.exit(2); }
  require(require.resolve('dotenv', { paths: [REPO_ROOT] })).config({ path: path.join(REPO_ROOT, 'config/.env') });
  const R = require(path.join(REPO_ROOT, 'src/market-analysis/point-type-router.js'));
  const FP = require(path.join(REPO_ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
  const S = require(path.join(REPO_ROOT, 'src/market-analysis/sell-point-type-router.js'));
  const { dbManager } = require(path.join(REPO_ROOT, 'src/services/dbManager.js'));
  const db = dbManager.getClient();

  const expQ = await db.from('experiments').select('id,experiment_name,trading_mode,status,config').eq('id', templateId).maybeSingle();
  if (expQ.error) throw new Error(expQ.error.message);
  if (!expQ.data) throw new Error(`基线模板不存在: ${templateId}`);
  const exp = expQ.data;
  const cfg = exp.config || {};
  const bt = cfg.backtest || {};
  let pack = null;
  if (cfg.strategyId) {
    const p = await db.from('strategy_library').select('id,name,version').eq('id', cfg.strategyId).maybeSingle();
    if (p.error) throw new Error(p.error.message);
    pack = p.data || null;
  }
  const runningQ = await db.from('experiments').select('id,experiment_name,status,trading_mode')
    .eq('trading_mode', 'backtest').in('status', ['running', 'initializing']);
  if (runningQ.error) throw new Error(runningQ.error.message);
  // 与引擎同口径：实验覆盖只覆盖列出的键，未列出的新类型沿用注册表缺省（旧激活表会缺新类型键）
  const override = (cfg.pointTypes && cfg.pointTypes.active) || null;
  const effectiveTable = R.effectivePointTypeActive(R.resolvePointTypeOverride(cfg.pointTypes));
  const effectiveActive = R.POINT_TYPES.map((t) => t.id).filter((id) => effectiveTable[id] === true);
  console.log(JSON.stringify({
    head: process.env.LOOP_HEAD || null,
    versions: {
      pointType: R.POINT_TYPE_VERSION,
      factorPrebuy: FP.FACTOR_PREBUY_VERSION,
      sellPointType: S.SELL_POINT_TYPE_VERSION,
    },
    template: {
      id: exp.id,
      name: exp.experiment_name,
      trading_mode: exp.trading_mode,
      status: exp.status,
      strategyId: cfg.strategyId || null,
      backtest: bt,
      pointTypesOverride: override,
      effectiveActiveTypes: effectiveActive,
      sellPointTypesActive: (cfg.sellPointTypes && cfg.sellPointTypes.active) || null,
      sellPointTypesPolicy: (cfg.sellPointTypes && cfg.sellPointTypes.policy) || null,
      platform: cfg.platform || null,
      positionManagement: cfg.positionManagement || null,
    },
    pack,
    runningBacktests: runningQ.data || [],
  }, null, 2));
}

if (require.main === module) {
  main().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
}
module.exports = { main };
