#!/usr/bin/env node
// T336 续 探索：三窗 w48 系列回测里 bundlePumpExit（捆绑拉盘-作弊离场全清）成交卖出汇总
// 只读；输出 JSON 到 OUT 文件（默认 logs/bp-hot-sigs.json）
'use strict';
const path = require('path');
const fs = require('fs');
const ROOT = process.env.RJ_ROOT || path.join(__dirname, '..');
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config', '.env') });
const { dbManager } = require(path.join(ROOT, 'src', 'services', 'dbManager.js'));

const FIELDS = [
  'profitPercent', 'entryBundleBuyClusters', 'entryBundlePairGapSec', 'anchorTickIsBuy',
  'marketCap', 'entryMarketCap', 'holdDuration', 'realHoldDuration', 'tokenAgeSec', 'age',
  'chg3Pct', 'chg5Pct', 'chg10Pct', 'chg30Pct', 'chg60Pct',
  'actTotalBnb', 'actTotalBnb15s', 'actTotalBnb30s', 'actTotalBnb60s', 'actTotalBnb90s', 'actTotalBnb300s',
  'actBuyBnb', 'actSellBnb', 'actNetBnb', 'actTrades', 'actTraders', 'actBuyers', 'actSellers',
  'actAvgTradeBnb', 'actTradersPerBnb', 'actNewTraders', 'actNewTradersRatio',
  'holders', 'holdersExDust', 'holdersExSybil', 'tradeCount', 'uniqueTraderCount',
  'tradesPerSecSinceLaunch', 'sinceLaunchTrades', 'tradedBlkCount', 'tradedBlkChg10Pct', 'tradedBlkChg20Pct',
  'currentVsLaunchPct', 'currentVsFloorPct', 'athVsLaunchPct', 'athVsFloorPct', 'mcapPeakBnb', 'mcapFromPeakPct',
  'postPeakLiqPct', 'maxBlockBuyBnb', 'maxBlockBuyWallets', 'maxBlockBuyCircPct',
  'top1HolderCircPct', 'top2HolderCircPct', 'top5HolderShare', 'largeBuyersCount',
  'bigBuyersCount', 'bigHolderShare', 'famousBuySharePct', 'famousHoldSharePct', 'famousLifetimeBuyN',
  'smartLifetimeBuyN', 'famousCopyWalletCircPct', 'smartCopyWalletCircPct',
  'devSelfBuySupplyPct', 'devHoldSupplyPct', 'firstBlockBuyShare', 'firstBlockBuySupplyPct',
  'bundle2WalletBnbSharePct', 'launchBundleClusterSharePct', 'riseLegSec', 'fallLegSec', 'fallLegDepthPct',
  'fallLegSecAfterEntry', 'fallLegDepthPctAfterEntry', 'max10sDropPct', 'max5sRisePct',
  'idleSecSinceLastTick', 'idleSecSinceLastSubstantialTick', 'highestPrice', 'highestPriceSinceLastBuy',
  'highestPriceTimestamp', 'currentPrice', 'currentPriceBnb', 'buyPriceBnb', 'buyExecutedPriceBnb',
  'boughtByPointType', 'peakProfitPct', 'drawdownFromHighest', 'drawdownFromHighestSinceLastBuy',
  'recentBlockDropPct', 'trendStrengthScore', 'holderTrendStrengthScore', 'holderTrendGrowthRatio',
  'buyCount60s', 'tinyBuySharePct60s', 'relTrades60s', 'tradesNetBuyShortWinBnb', 'tradesNetBuyRatioLongWin',
  'tradesNetBuyRatioShortWin', 'bundleClusterSize', 'bundleClusterAmountRatio', 'evenClusterGroups',
  'bundleBlockDensityPct', 'bundleClusterSharePct', 'bundledAvgTradeBnb300', 'bundledEffBuyers300',
  'cheatActivityLevel', 'cheatNoBuySellPct', 'marketRocketRate30m', 'marketDeathRate30m', 'marketFlowBsRatio10m',
  'gmgnUserPct', 'waveCount', 'swingDirSwitchN', 'riseLegAmplPct', 'legMaxGapSec', 'quietSpanMs',
];

(async () => {
  const sb = dbManager.getClient();
  // 1) 列 w48 系列回测实验
  const { data: exps, error: e0 } = await sb.from('experiments')
    .select('id,experiment_name,trading_mode,status,created_at,config')
    .eq('trading_mode', 'backtest').like('experiment_name', '%-w48-%')
    .order('created_at', { ascending: true }).limit(200);
  if (e0) throw e0;
  console.error('w48 回测实验 ' + exps.length + ' 个');
  const out = [];
  for (const e of exps) {
    const rows = [];
    for (let off = 0; ; off += 500) {
      const { data, error } = await sb.from('strategy_signals')
        .select('id,created_at,token_address,executed,reason,metadata')
        .eq('experiment_id', e.id).eq('signal_type', 'SELL').eq('executed', true)
        .ilike('reason', '%捆绑拉盘%')
        .order('id').range(off, off + 499);
      if (error) throw error;
      rows.push(...data);
      if (data.length < 500) break;
    }
    for (const r of rows) {
      const m = r.metadata || {};
      const tf = m.trendFactors || {};
      const pick = {};
      for (const k of FIELDS) if (tf[k] !== undefined && tf[k] !== null) pick[k] = tf[k];
      out.push({
        exp: e.experiment_name, expId: e.id, token: r.token_address, at: r.created_at,
        sigId: r.id, reason: r.reason, strategyId: m.strategyId,
        sellPointType: m.sellPointType && m.sellPointType.type,
        window: e.config?.backtest ? [e.config.backtest.startTime, e.config.backtest.endTime] : null,
        tf: pick,
      });
    }
    console.error('  ' + e.experiment_name + ' ' + e.id.slice(0, 8) + ' → ' + rows.length + ' 条成交');
  }
  // 去重键 (token|at 到秒) 供后续分析
  const OUT = process.env.OUT || path.join(ROOT, 'logs', 'bp-hot-sigs.json');
  fs.writeFileSync(OUT, JSON.stringify(out));
  console.log('OUT ' + out.length + ' 条 → ' + OUT + ' (' + fs.statSync(OUT).size + ' bytes)');
  process.exit(0);
})().catch((err) => { console.error('FATAL', err.stack || err.message); process.exit(1); });
