#!/usr/bin/env node
/**
 * T316 同策略回测建行：以实盘 312fab43 为数据源（backtest.sourceExperimentId 旧通道=experiment_tokens），
 * 策略=钉包 t316bt-main-v122-pt163（实盘进程加载的 v122 + PT163/FP83）。在隔离工作树 e27abdda 内跑。
 *
 * 做法不变式：
 *  - config = 实盘 config 整包复制 → 剥 wallet/virtual/live 专属段 → strategyId=钉包 → 剥陈旧 strategyResolved
 *    → 写入 backtest 段；trading_mode='backtest'（memory clone-script-trading-mode-trap：误写 virtual=实时虚拟盘）
 *  - fourmemeWs 段保留实盘 ops（buySignalMaxPerToken=15 / signalGatePerTickEval=false / factorSellFilter / gmgnPreBuy 等原样）
 *  - 写前 --dry 打印计划；写后回读逐键断言
 * 用法：node scripts/tmp-t316bt-create.cjs [--commit]
 */
'use strict';
const crypto = require('crypto');
const path = require('path');
const ROOT = path.join(__dirname, '..');

const SRC = '312fab43-7f27-4ed4-b316-30b031fad1db';
const PINNED_PACK = '5d0f0a00-176b-487f-acea-bc9e2350224b';
const NAME = 't316bt-live312fab43-same-strategy';
const WINDOW = { startTime: '2026-12-14T08:41:45Z', endTime: '2026-12-14T14:00:00Z' };

async function main() {
  const commit = process.argv.includes('--commit');
  const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
  const c = await dbManager.getClient();

  // ── 闸门：树内版本（红线 15）──
  const { POINT_TYPE_VERSION } = require(path.join(ROOT, 'src/market-analysis/point-type-router'));
  const { FACTOR_PREBUY_VERSION } = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check'));
  const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
  if (POINT_TYPE_VERSION !== 'PT163' || FACTOR_PREBUY_VERSION !== 'FP83') throw new Error(`树内版本不符: ${POINT_TYPE_VERSION}/${FACTOR_PREBUY_VERSION}`);
  if (PACK_DEFINITION.buyLegs.length !== 23) throw new Error('树内主包买腿数不是 23');

  const { data: src, error: e1 } = await c.from('experiments').select('*').eq('id', SRC).single();
  if (e1 || !src) throw new Error('源实验读取失败: ' + (e1 ? e1.message : 'not found'));
  if (src.trading_mode !== 'live') throw new Error('源实验不是 live: ' + src.trading_mode);
  const { data: pack, error: e2 } = await c.from('strategy_library').select('id,name,version,definition').eq('id', PINNED_PACK).single();
  if (e2 || !pack) throw new Error('钉包读取失败');
  const sortKeys = (v) => Array.isArray(v) ? v.map(sortKeys) : (v && typeof v === 'object') ? Object.keys(v).sort().reduce((o, k) => { o[k] = sortKeys(v[k]); return o; }, {}) : v;
  if (JSON.stringify(sortKeys(pack.definition)) !== JSON.stringify(sortKeys(PACK_DEFINITION))) throw new Error('钉包定义 ≠ 树内 e27abdda PACK_DEFINITION');

  const cfg = JSON.parse(JSON.stringify(src.config));
  delete cfg.wallet; delete cfg.virtual;
  if (cfg.fourmemeWs) { delete cfg.fourmemeWs.live; delete cfg.fourmemeWs.gmgnPreBuy; }
  delete cfg.strategyResolved;
  cfg.strategyId = PINNED_PACK;
  cfg.name = NAME;
  cfg.backtest = {
    sourceExperimentId: SRC,
    ...WINDOW,
    signalGateReal: true,
    // 回测口径对齐实盘启动时的缺省（尘 tick 门开、亚秒块时钟开=2026-12-06 用户裁定的现行缺省，与实盘 200ms 去抖形态一致）
    dustTickGate: true,
    blockClock: true,
  };
  cfg.description = 'T316 同策略回测：数据源=实盘 312fab43（窗口 2026-12-14T08:41:45Z~14:00:00Z，实盘运行段）| 策略=钉包 t316bt-main-v122-pt163（=实盘进程加载的 v122 + PT163/FP83/SPT4/SG7）| 与实盘逐票对拍';

  const { data: dup } = await c.from('experiments').select('id,experiment_name,status').eq('experiment_name', NAME).maybeSingle();
  if (dup) { console.log('已存在同名实验: ' + dup.id + ' status=' + dup.status + '（不重复建）'); console.log('NEW_ID=' + dup.id); process.exit(0); }

  const row = {
    id: crypto.randomUUID(),
    experiment_name: NAME,
    experiment_description: cfg.description,
    trading_mode: 'backtest',
    strategy_type: src.strategy_type,
    blockchain: src.blockchain,
    kline_type: src.kline_type,
    status: 'stopped',
    config: cfg,
  };
  console.log('计划写入：trading_mode=' + row.trading_mode + ' platform=' + cfg.platform + ' strategyId=' + cfg.strategyId
    + ' backtest=' + JSON.stringify(cfg.backtest));
  console.log('fourmemeWs keys=' + Object.keys(cfg.fourmemeWs).join(','));
  console.log('positionManagement=' + JSON.stringify(cfg.positionManagement));
  if (!commit) { console.log('[dry] 未写库'); process.exit(0); }
  const { error: ie } = await c.from('experiments').insert(row);
  if (ie) throw new Error('写入失败: ' + ie.message);
  const { data: back } = await c.from('experiments').select('*').eq('id', row.id).single();
  const bcfg = back.config;
  const checks = {
    trading_mode_backtest: back.trading_mode === 'backtest',
    no_wallet: !('wallet' in bcfg),
    no_live_section: !('live' in bcfg.fourmemeWs),
    no_gmgnPreBuy: !('gmgnPreBuy' in bcfg.fourmemeWs),
    pinned_pack: bcfg.strategyId === PINNED_PACK,
    source_channel: bcfg.backtest.sourceExperimentId === SRC,
    signalGateReal: bcfg.backtest.signalGateReal === true,
    window: bcfg.backtest.startTime === WINDOW.startTime && bcfg.backtest.endTime === WINDOW.endTime,
    perCard_0_001: bcfg.positionManagement && bcfg.positionManagement.perCardBNB === 0.001,
    platform_both: bcfg.platform === 'both',
    ops_kept: bcfg.fourmemeWs.buySignalMaxPerToken === 15 && bcfg.fourmemeWs.signalGatePerTickEval === false
      && bcfg.fourmemeWs.factorSellFilter && bcfg.fourmemeWs.factorSellFilter.enabled === true,
  };
  console.log('回读断言:', JSON.stringify(checks));
  if (Object.values(checks).some((v) => !v)) throw new Error('回读断言失败');
  console.log('NEW_ID=' + row.id);
  process.exit(0);
}
main().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
