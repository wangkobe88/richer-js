'use strict';
// A1 K5（loop-20261224-0330Z-buyarm-wp，FP181）14 条既有显式激活/因子门臂阈值收紧：零 DB 零网络边界 + fail-open 单测
const assert = require('assert');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));

let fail = 0;
function check(n, fn) { try { fn(); console.log('  ✓ ' + n); } catch (e) { fail++; console.error('  ✗ ' + n + ' → ' + e.message); } }
const clean = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2 }], buyDerived: {}, cheatDerived: {} });
const rows = () => FP.evaluateFactorPreBuy(clean(), {}).gates;
const lineOf = (id) => (rows().find((g) => g.id === id) || {}).line || '';

console.log('A. 版本与常量');
check('版本 FP181 / PT330 不变；14 常量精确值', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP182');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT332');
  assert.strictEqual(FP.MM_REG_ACT15S_OVERHEATED_MIN_BNB, 8.0);
  assert.strictEqual(FP.MM_REG_BLK_NET_BUY_WEAK_MAX_PCT, 45);
  assert.strictEqual(FP.MM_NOTORIOUS_MIN_SUPPLY_PCT, 10);
  assert.strictEqual(FP.MM_BIG_BLOCK_BUY_MIN_BNB, 2.6);
  assert.strictEqual(FP.MM_HOLDER_RECENT4_WEAK_MIN_RISES, 2);
  assert.strictEqual(FP.MM_EXACT_ROUNDTRIP_MIN_SELL_SHARE_PCT, 85);
  assert.strictEqual(FP.MM_TOP2_BUNDLE_HOLD_LOW_MAX_PCT, 12);
  assert.strictEqual(FP.MM_EARLY_HIGH_ATH_MIN_PCT, 200);
  assert.strictEqual(FP.MM_EARLY_WAVE_CROWD_MIN_WALLETS, 20);
  assert.strictEqual(FP.HIGH_HOLD_CHG60_MIN_PCT, -10);
  assert.strictEqual(FP.HIGH_HOLD_CHG60_MAX_PCT, 45);
  assert.strictEqual(FP.HIGH_HOLD_PRICE_VS_MEAN180_MAX_PCT, 25);
  assert.strictEqual(FP.HIGH_HOLD_NEAR_PEAK_HIGH_CAP_MIN_MCAP_BNB, 25);
  assert.strictEqual(FP.HIGH_HOLD_THIN_ROUNDTRIP_MAX_AVG_TRADE_RATIO, 0.1);
});

console.log('B. 14 阈值边界（恰线 / 越线）与 fail-open');
const BAD = [null, undefined, NaN, Infinity, -Infinity, '9'];
check('1. MM_REG_ACT15S_OVERHEATED_MIN_BNB >= 8.0', () => {
  assert.strictEqual(FP.armMmRegAct15sOverheated({ actTotalBnb15s: 8.0 }).hit, true);
  assert.strictEqual(FP.armMmRegAct15sOverheated({ actTotalBnb15s: 7.9999 }).hit, false);
  assert.strictEqual(FP.armMmRegAct15sOverheated({ actTotalBnb15s: 3.9668898916079063 }).hit, false, '旧线不再命中');
  for (const v of [null, undefined, NaN, Infinity, '8']) assert.strictEqual(FP.armMmRegAct15sOverheated({ actTotalBnb15s: v }).hit, false);
  assert.strictEqual(FP.armMmRegAct15sOverheated({}).hit, false);
});
check('2. MM_REG_BLK_NET_BUY_WEAK_MAX_PCT <= 45', () => {
  assert.strictEqual(FP.armMmRegBlkNetBuyWeak({ blkNetBuyRatioPct: 45 }).hit, true);
  assert.strictEqual(FP.armMmRegBlkNetBuyWeak({ blkNetBuyRatioPct: 45.01 }).hit, false);
  assert.strictEqual(FP.armMmRegBlkNetBuyWeak({ blkNetBuyRatioPct: 50.59 }).hit, false, '旧线不再命中');
  for (const v of [null, undefined, NaN, Infinity, '45']) assert.strictEqual(FP.armMmRegBlkNetBuyWeak({ blkNetBuyRatioPct: v }).hit, false);
  assert.strictEqual(FP.armMmRegBlkNetBuyWeak({}).hit, false);
});
check('3. MM_NOTORIOUS_MIN_SUPPLY_PCT >= 10（circ >= 10 同时）', () => {
  assert.strictEqual(FP.armMmNotoriousHolder({ notoriousWalletCircPct: 10, notoriousWalletSupplyPct: 10 }).hit, true);
  assert.strictEqual(FP.armMmNotoriousHolder({ notoriousWalletCircPct: 10, notoriousWalletSupplyPct: 9.99 }).hit, false);
  assert.strictEqual(FP.armMmNotoriousHolder({ notoriousWalletCircPct: 9.99, notoriousWalletSupplyPct: 10 }).hit, false);
  assert.strictEqual(FP.armMmNotoriousHolder({ notoriousWalletCircPct: 15, notoriousWalletSupplyPct: 5.01 }).hit, false, '旧线不再命中');
  for (const tf of [{}, null, { notoriousWalletCircPct: 15, notoriousWalletSupplyPct: null }, { notoriousWalletCircPct: NaN, notoriousWalletSupplyPct: 10 }, { notoriousWalletCircPct: 15, notoriousWalletSupplyPct: '10' }]) {
    assert.strictEqual(FP.armMmNotoriousHolder(tf).hit, false, JSON.stringify(tf));
  }
});
check('4. MM_BIG_BLOCK_BUY_MIN_BNB >= 2.6', () => {
  assert.strictEqual(FP.armMmBigBlockBuy({ maxBlockBuyBnb: 2.6 }).hit, true);
  assert.strictEqual(FP.armMmBigBlockBuy({ maxBlockBuyBnb: 2.5999 }).hit, false);
  assert.strictEqual(FP.armMmBigBlockBuy({ maxBlockBuyBnb: 1.35 }).hit, false, '旧线不再命中');
  for (const v of [null, undefined, NaN, Infinity, '2.6']) assert.strictEqual(FP.armMmBigBlockBuy({ maxBlockBuyBnb: v }).hit, false);
  assert.strictEqual(FP.armMmBigBlockBuy({}).hit, false);
});
check('5. MM_HOLDER_RECENT4_WEAK_MIN_RISES < 2', () => {
  assert.strictEqual(FP.armMmHolderRecent4Weak({ holderTrendRecent4RiseCount: 1 }).hit, true);
  assert.strictEqual(FP.armMmHolderRecent4Weak({ holderTrendRecent4RiseCount: 0 }).hit, true);
  assert.strictEqual(FP.armMmHolderRecent4Weak({ holderTrendRecent4RiseCount: 2 }).hit, false);
  assert.strictEqual(FP.armMmHolderRecent4Weak({ holderTrendRecent4RiseCount: 3 }).hit, false);
  for (const v of [null, undefined, NaN, Infinity, '1']) assert.strictEqual(FP.armMmHolderRecent4Weak({ holderTrendRecent4RiseCount: v }).hit, false);
  assert.strictEqual(FP.armMmHolderRecent4Weak({}).hit, false);
});
check('6. MM_EXACT_ROUNDTRIP_MIN_SELL_SHARE_PCT >= 85（cross >= 2 同时）', () => {
  assert.strictEqual(FP.armMmExactRoundtrip({ exactRoundTripSellSharePct: 85, crossWalletExactSellCount: 2 }).hit, true);
  assert.strictEqual(FP.armMmExactRoundtrip({ exactRoundTripSellSharePct: 84.99, crossWalletExactSellCount: 2 }).hit, false);
  assert.strictEqual(FP.armMmExactRoundtrip({ exactRoundTripSellSharePct: 85, crossWalletExactSellCount: 1 }).hit, false);
  assert.strictEqual(FP.armMmExactRoundtrip({ exactRoundTripSellSharePct: 60, crossWalletExactSellCount: 5 }).hit, false, '旧线不再命中');
  for (const tf of [{}, null, { exactRoundTripSellSharePct: null, crossWalletExactSellCount: 2 }, { exactRoundTripSellSharePct: NaN, crossWalletExactSellCount: 2 }, { exactRoundTripSellSharePct: 90, crossWalletExactSellCount: '2' }]) {
    assert.strictEqual(FP.armMmExactRoundtrip(tf).hit, false, JSON.stringify(tf));
  }
});
check('7. MM_TOP2_BUNDLE_HOLD_LOW_MAX_PCT <= 12（famous < 1.0 同时）', () => {
  assert.strictEqual(FP.armMmTop2BundleHoldLow({ top2BundleClusterHoldCircPct: 12, famousLifetimeBuyBnb: 0 }).hit, true);
  assert.strictEqual(FP.armMmTop2BundleHoldLow({ top2BundleClusterHoldCircPct: 12.01, famousLifetimeBuyBnb: 0 }).hit, false);
  assert.strictEqual(FP.armMmTop2BundleHoldLow({ top2BundleClusterHoldCircPct: 20, famousLifetimeBuyBnb: 0 }).hit, false, '旧线不再命中');
  assert.strictEqual(FP.armMmTop2BundleHoldLow({ top2BundleClusterHoldCircPct: 10, famousLifetimeBuyBnb: 1.0 }).hit, false);
  for (const tf of [{}, null, { top2BundleClusterHoldCircPct: null, famousLifetimeBuyBnb: 0 }, { top2BundleClusterHoldCircPct: 10, famousLifetimeBuyBnb: null }, { top2BundleClusterHoldCircPct: 10, famousLifetimeBuyBnb: NaN }, { top2BundleClusterHoldCircPct: '10', famousLifetimeBuyBnb: 0 }]) {
    assert.strictEqual(FP.armMmTop2BundleHoldLow(tf).hit, false, JSON.stringify(tf));
  }
});
check('8. MM_EARLY_HIGH_ATH_MIN_PCT >= 200', () => {
  assert.strictEqual(FP.armMmEarlyHighAth({ athVsFloorPct: 200 }).hit, true);
  assert.strictEqual(FP.armMmEarlyHighAth({ athVsFloorPct: 199.99 }).hit, false);
  assert.strictEqual(FP.armMmEarlyHighAth({ athVsFloorPct: 150 }).hit, false, '旧线不再命中');
  for (const v of [null, undefined, NaN, Infinity, '200']) assert.strictEqual(FP.armMmEarlyHighAth({ athVsFloorPct: v }).hit, false);
  assert.strictEqual(FP.armMmEarlyHighAth({}).hit, false);
});
check('9. MM_EARLY_WAVE_CROWD_MIN_WALLETS >= 20', () => {
  assert.strictEqual(FP.armMmEarlyWaveCrowd({ launchFirstWaveWallets: 20 }).hit, true);
  assert.strictEqual(FP.armMmEarlyWaveCrowd({ launchFirstWaveWallets: 19.99 }).hit, false);
  assert.strictEqual(FP.armMmEarlyWaveCrowd({ launchFirstWaveWallets: 14 }).hit, false, '旧线不再命中');
  for (const v of [null, undefined, NaN, Infinity, '20']) assert.strictEqual(FP.armMmEarlyWaveCrowd({ launchFirstWaveWallets: v }).hit, false);
  assert.strictEqual(FP.armMmEarlyWaveCrowd({}).hit, false);
});
check('10/11. HIGH_HOLD_CHG60 band [-10, 45]', () => {
  assert.strictEqual(FP.armHighHoldChg60Band({ chg60Pct: -10.01 }).hit, true);
  assert.strictEqual(FP.armHighHoldChg60Band({ chg60Pct: 45.01 }).hit, true);
  for (const v of [-10, 0, 20, 45]) assert.strictEqual(FP.armHighHoldChg60Band({ chg60Pct: v }).hit, false, `in-band ${v}`);
  assert.strictEqual(FP.armHighHoldChg60Band({ chg60Pct: -0.01 }).hit, false, '旧下轨不再命中');
  assert.strictEqual(FP.armHighHoldChg60Band({ chg60Pct: 15.01 }).hit, false, '旧上轨不再命中');
  for (const v of [null, undefined, NaN, Infinity, '30']) assert.strictEqual(FP.armHighHoldChg60Band({ chg60Pct: v }).hit, false);
  assert.strictEqual(FP.armHighHoldChg60Band({}).hit, false);
});
check('12. HIGH_HOLD_PRICE_VS_MEAN180_MAX_PCT > 25', () => {
  assert.strictEqual(FP.armHighHoldMean180Premium({ priceVsMean180Pct: 25.01 }).hit, true);
  assert.strictEqual(FP.armHighHoldMean180Premium({ priceVsMean180Pct: 25 }).hit, false);
  assert.strictEqual(FP.armHighHoldMean180Premium({ priceVsMean180Pct: 24.99 }).hit, false);
  assert.strictEqual(FP.armHighHoldMean180Premium({ priceVsMean180Pct: 12.01 }).hit, false, '旧线不再命中');
  for (const v of [null, undefined, NaN, Infinity, '30']) assert.strictEqual(FP.armHighHoldMean180Premium({ priceVsMean180Pct: v }).hit, false);
  assert.strictEqual(FP.armHighHoldMean180Premium({}).hit, false);
});
check('13. HIGH_HOLD_NEAR_PEAK_HIGH_CAP_MIN_MCAP_BNB >= 25（mcapFromPeakPct <= 20 同时）', () => {
  assert.strictEqual(FP.armHighHoldNearPeakHighCap({ marketCap: 25, mcapFromPeakPct: 20 }).hit, true);
  assert.strictEqual(FP.armHighHoldNearPeakHighCap({ marketCap: 24.99, mcapFromPeakPct: 5 }).hit, false);
  assert.strictEqual(FP.armHighHoldNearPeakHighCap({ marketCap: 25, mcapFromPeakPct: 20.01 }).hit, false);
  assert.strictEqual(FP.armHighHoldNearPeakHighCap({ marketCap: 24.35, mcapFromPeakPct: 15.5 }).hit, false, '旧线不再命中');
  for (const tf of [{}, null, { marketCap: null, mcapFromPeakPct: 5 }, { marketCap: 25, mcapFromPeakPct: null }, { marketCap: NaN, mcapFromPeakPct: 5 }, { marketCap: 25, mcapFromPeakPct: '10' }]) {
    assert.strictEqual(FP.armHighHoldNearPeakHighCap(tf).hit, false, JSON.stringify(tf));
  }
});
check('14. HIGH_HOLD_THIN_ROUNDTRIP_MAX_AVG_TRADE_RATIO <= 0.1（share>=60 ∧ cross>=2 同时）', () => {
  const base = { exactRoundTripSellSharePct: 60, crossWalletExactSellCount: 2, actAvgTradeBnb: 0.01, marketAvgTradeBnb10m: 0.1 };
  assert.strictEqual(FP.armHighHoldThinRoundtrip(base).hit, true);
  assert.strictEqual(FP.armHighHoldThinRoundtrip({ ...base, actAvgTradeBnb: 0.01001 }).hit, false);
  assert.strictEqual(FP.armHighHoldThinRoundtrip({ ...base, actAvgTradeBnb: 0.03 }).hit, false, '旧线 0.3 不再命中');
  for (const tf of [{}, null, { ...base, actAvgTradeBnb: null }, { ...base, actAvgTradeBnb: NaN }, { ...base, marketAvgTradeBnb10m: 0 }, { ...base, marketAvgTradeBnb10m: null }, { ...base, exactRoundTripSellSharePct: null }, { ...base, crossWalletExactSellCount: null }]) {
    assert.strictEqual(FP.armHighHoldThinRoundtrip(tf).hit, false, JSON.stringify(tf));
  }
});

console.log('C. 门行 line 文案与阈值同步（动态插值 / 无旧数字残留）');
check('受改门行 line 反映新阈值', () => {
  assert.ok(lineOf('high_hold_60s_band').includes('chg60Pct >= -10 AND chg60Pct <= 45') && lineOf('high_hold_60s_band').includes('[-10,45]'), lineOf('high_hold_60s_band'));
  assert.ok(lineOf('high_hold_mean180_premium').includes('priceVsMean180Pct > 25%') && !lineOf('high_hold_mean180_premium').includes('12%'), lineOf('high_hold_mean180_premium'));
  assert.ok(lineOf('mm_early_high_ath').includes('athVsFloorPct>=200%') && !lineOf('mm_early_high_ath').includes('150%'), lineOf('mm_early_high_ath'));
  assert.ok(lineOf('high_hold_thin_roundtrip').includes('>=60%') && lineOf('high_hold_thin_roundtrip').includes('<= 0.1') && lineOf('high_hold_thin_roundtrip').includes('笔均的 10%') && !lineOf('high_hold_thin_roundtrip').includes('30%'), lineOf('high_hold_thin_roundtrip'));
  assert.ok(lineOf('high_hold_near_peak_high_cap').includes('marketCap >= 25') && lineOf('high_hold_near_peak_high_cap').includes('≥25 BNB'), lineOf('high_hold_near_peak_high_cap'));
  assert.ok(lineOf('mm_holder_recent4_weak').includes('holderTrendRecent4RiseCount < 2') && lineOf('mm_holder_recent4_weak').includes('上涨不足 2 步'), lineOf('mm_holder_recent4_weak'));
  assert.ok(lineOf('mm_early_wave_crowd').includes('launchFirstWaveWallets >= 20') && !lineOf('mm_early_wave_crowd').includes('>=14'), lineOf('mm_early_wave_crowd'));
  assert.ok(lineOf('mm_notorious_holder').includes('notoriousWalletSupplyPct>=10%'), lineOf('mm_notorious_holder'));
  assert.ok(lineOf('mm_big_block_buy').includes('maxBlockBuyBnb>=2.6B'), lineOf('mm_big_block_buy'));
  assert.ok(lineOf('mm_exact_roundtrip').includes('exactRoundTripSellSharePct>=85%'), lineOf('mm_exact_roundtrip'));
  assert.ok(lineOf('mm_top2_bundle_hold_low').includes('top2BundleClusterHoldCircPct <= 12'), lineOf('mm_top2_bundle_hold_low'));
  assert.ok(lineOf('mm_reg_blk_net_buy_weak').includes('blkNetBuyRatioPct <= 45%'), lineOf('mm_reg_blk_net_buy_weak'));
  assert.ok(lineOf('mm_reg_act15s_overheated').includes('actTotalBnb15s >= 8.0000B'), lineOf('mm_reg_act15s_overheated'));
});

console.log(`\n_test_wp_k5_thresholds: ${fail ? '失败 ' + fail : '全部通过'}`);
process.exitCode = fail ? 1 : 0;
