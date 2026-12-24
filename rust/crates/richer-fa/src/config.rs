//! Configuration and `FACTOR_PARAM_DEFAULTS` (56 entries, baseline 093732b3).

use std::collections::BTreeMap;

use serde_json::Value;

use crate::util::{js_truthy_f64, value_strict_number_opt, value_to_number};

/// 56 factor parameters (snake_case field names correspond to the JS camelCase
/// keys in `FACTOR_PARAM_DEFAULTS`; see [`FactorParams::set_by_js_key`]).
#[derive(Debug, Clone)]
pub struct FactorParams {
    pub min_price_update_bnb: f64,
    pub first_block_window_ms: f64,
    pub trend_window_ms: f64,
    pub trend_min_reliable_ticks: f64,
    pub trend_abs_min_ticks: f64,
    pub crash_speed_window_ms: f64,
    pub crash_speed_min_dt_ms: f64,
    pub flex_fall_swing_pct: f64,
    pub big_holder_min_cum_buy_bnb: f64,
    pub sec_rsi_max_bars: f64,
    pub market_cohort_win_ms: f64,
    pub market_mature_ms: f64,
    pub market_min_cohort: f64,
    pub cls_first_window_ms: f64,
    pub cls_big_tick_bnb: f64,
    pub cls_ticks_window_ms: f64,
    pub cls_ticks_max_per_token: f64,
    pub smart_bot_min_buy_bnb: f64,
    pub graduation_anchor_bnb: f64,
    pub graduation_funds_bnb: f64,
    pub graduation_buy_keep: f64,
    pub graduation_sell_take: f64,
    pub bar5m_rsi_max_bars: f64,
    pub rise_min_ticks: f64,
    pub rise_min_elapsed_min: f64,
    pub activity_win_ms: f64,
    pub activity_win_long_ms: f64,
    pub machine_flow_win_ms: f64,
    pub machine_flow_margin_ms: f64,
    pub famous_big_buy_bnb: f64,
    pub big_buyer_cohort_min_bnb: f64,
    pub famous_sell_win_ms: f64,
    pub smart_big_buy_bnb: f64,
    pub smart_sell_win_ms: f64,
    pub smart_unwind_big_pos_bnb: f64,
    pub inflow_min_first_bnb: f64,
    pub inflow_window_ms: f64,
    pub inflow_price_tol: f64,
    pub inflow_max_chain_bnb: f64,
    pub inflow_ready_hold_ms: f64,
    pub inflow_mirror_amt_tol: f64,
    pub inflow_presence_min_ratio: f64,
    pub net_buy_win_blocks: f64,
    pub net_buy_win_trades: f64,
    pub bundle_pump_min_wallets: f64,
    pub holder_dust_bnb: f64,
    pub net_buy_win_long_trades: f64,
    pub bundle_win_ms: f64,
    pub slow_dev_avg_win_ms: f64,
    pub early_uniform_dust_bnb: f64,
    pub launch_bundle_win_ms: f64,
    pub quiet_threshold_ms: f64,
    pub substantial_tick_bnb: f64,
    pub first_big_buyer_min_bnb: f64,
    pub quiet_exit_active_win_ms: f64,
    pub quiet_exit_tail_win_ms: f64,
}

impl Default for FactorParams {
    fn default() -> Self {
        Self {
            min_price_update_bnb: 0.002,
            first_block_window_ms: 3000.0,
            trend_window_ms: 30000.0,
            trend_min_reliable_ticks: 5.0,
            trend_abs_min_ticks: 3.0,
            crash_speed_window_ms: 10000.0,
            crash_speed_min_dt_ms: 3000.0,
            flex_fall_swing_pct: 8.0,
            big_holder_min_cum_buy_bnb: 1.0,
            sec_rsi_max_bars: 60.0,
            market_cohort_win_ms: 2400000.0,
            market_mature_ms: 600000.0,
            market_min_cohort: 30.0,
            cls_first_window_ms: 9000.0,
            cls_big_tick_bnb: 0.05,
            cls_ticks_window_ms: 60000.0,
            cls_ticks_max_per_token: 1500.0,
            smart_bot_min_buy_bnb: 0.02,
            graduation_anchor_bnb: 72.0,
            graduation_funds_bnb: 15.99808481559237,
            graduation_buy_keep: 0.98,
            graduation_sell_take: 1.0204,
            bar5m_rsi_max_bars: 30.0,
            rise_min_ticks: 8.0,
            rise_min_elapsed_min: 0.1,
            activity_win_ms: 10000.0,
            activity_win_long_ms: 360000.0,
            machine_flow_win_ms: 180000.0,
            machine_flow_margin_ms: 60000.0,
            famous_big_buy_bnb: 0.09,
            big_buyer_cohort_min_bnb: 0.19,
            famous_sell_win_ms: 60000.0,
            smart_big_buy_bnb: 0.02,
            smart_sell_win_ms: 60000.0,
            smart_unwind_big_pos_bnb: 0.1,
            inflow_min_first_bnb: 0.05,
            inflow_window_ms: 600000.0,
            inflow_price_tol: 0.02,
            inflow_max_chain_bnb: 5.0,
            inflow_ready_hold_ms: 60000.0,
            inflow_mirror_amt_tol: 0.01,
            inflow_presence_min_ratio: 0.0,
            net_buy_win_blocks: 20.0,
            net_buy_win_trades: 20.0,
            bundle_pump_min_wallets: 5.0,
            holder_dust_bnb: 0.015,
            net_buy_win_long_trades: 100.0,
            bundle_win_ms: 10000.0,
            slow_dev_avg_win_ms: 300000.0,
            early_uniform_dust_bnb: 0.01,
            launch_bundle_win_ms: 90000.0,
            quiet_threshold_ms: 60000.0,
            substantial_tick_bnb: 0.01,
            first_big_buyer_min_bnb: 0.3,
            quiet_exit_active_win_ms: 600000.0,
            quiet_exit_tail_win_ms: 180000.0,
        }
    }
}

impl FactorParams {
    /// JS key -> field setter. Unknown keys are ignored (JS Object.assign
    /// keeps them but they have no consumer).
    pub fn set_by_js_key(&mut self, key: &str, value: f64) -> bool {
        match key {
            "minPriceUpdateBnb" => self.min_price_update_bnb = value,
            "firstBlockWindowMs" => self.first_block_window_ms = value,
            "trendWindowMs" => self.trend_window_ms = value,
            "trendMinReliableTicks" => self.trend_min_reliable_ticks = value,
            "trendAbsMinTicks" => self.trend_abs_min_ticks = value,
            "crashSpeedWindowMs" => self.crash_speed_window_ms = value,
            "crashSpeedMinDtMs" => self.crash_speed_min_dt_ms = value,
            "flexFallSwingPct" => self.flex_fall_swing_pct = value,
            "bigHolderMinCumBuyBnb" => self.big_holder_min_cum_buy_bnb = value,
            "secRsiMaxBars" => self.sec_rsi_max_bars = value,
            "marketCohortWinMs" => self.market_cohort_win_ms = value,
            "marketMatureMs" => self.market_mature_ms = value,
            "marketMinCohort" => self.market_min_cohort = value,
            "clsFirstWindowMs" => self.cls_first_window_ms = value,
            "clsBigTickBnb" => self.cls_big_tick_bnb = value,
            "clsTicksWindowMs" => self.cls_ticks_window_ms = value,
            "clsTicksMaxPerToken" => self.cls_ticks_max_per_token = value,
            "smartBotMinBuyBnb" => self.smart_bot_min_buy_bnb = value,
            "graduationAnchorBnb" => self.graduation_anchor_bnb = value,
            "graduationFundsBnb" => self.graduation_funds_bnb = value,
            "graduationBuyKeep" => self.graduation_buy_keep = value,
            "graduationSellTake" => self.graduation_sell_take = value,
            "bar5mRsiMaxBars" => self.bar5m_rsi_max_bars = value,
            "riseMinTicks" => self.rise_min_ticks = value,
            "riseMinElapsedMin" => self.rise_min_elapsed_min = value,
            "activityWinMs" => self.activity_win_ms = value,
            "activityWinLongMs" => self.activity_win_long_ms = value,
            "machineFlowWinMs" => self.machine_flow_win_ms = value,
            "machineFlowMarginMs" => self.machine_flow_margin_ms = value,
            "famousBigBuyBnb" => self.famous_big_buy_bnb = value,
            "bigBuyerCohortMinBnb" => self.big_buyer_cohort_min_bnb = value,
            "famousSellWinMs" => self.famous_sell_win_ms = value,
            "smartBigBuyBnb" => self.smart_big_buy_bnb = value,
            "smartSellWinMs" => self.smart_sell_win_ms = value,
            "smartUnwindBigPosBnb" => self.smart_unwind_big_pos_bnb = value,
            "inflowMinFirstBnb" => self.inflow_min_first_bnb = value,
            "inflowWindowMs" => self.inflow_window_ms = value,
            "inflowPriceTol" => self.inflow_price_tol = value,
            "inflowMaxChainBnb" => self.inflow_max_chain_bnb = value,
            "inflowReadyHoldMs" => self.inflow_ready_hold_ms = value,
            "inflowMirrorAmtTol" => self.inflow_mirror_amt_tol = value,
            "inflowPresenceMinRatio" => self.inflow_presence_min_ratio = value,
            "netBuyWinBlocks" => self.net_buy_win_blocks = value,
            "netBuyWinTrades" => self.net_buy_win_trades = value,
            "bundlePumpMinWallets" => self.bundle_pump_min_wallets = value,
            "holderDustBnb" => self.holder_dust_bnb = value,
            "netBuyWinLongTrades" => self.net_buy_win_long_trades = value,
            "bundleWinMs" => self.bundle_win_ms = value,
            "slowDevAvgWinMs" => self.slow_dev_avg_win_ms = value,
            "earlyUniformDustBnb" => self.early_uniform_dust_bnb = value,
            "launchBundleWinMs" => self.launch_bundle_win_ms = value,
            "quietThresholdMs" => self.quiet_threshold_ms = value,
            "substantialTickBnb" => self.substantial_tick_bnb = value,
            "firstBigBuyerMinBnb" => self.first_big_buyer_min_bnb = value,
            "quietExitActiveWinMs" => self.quiet_exit_active_win_ms = value,
            "quietExitTailWinMs" => self.quiet_exit_tail_win_ms = value,
            _ => return false,
        }
        true
    }

    /// `Object.assign({}, FACTOR_PARAM_DEFAULTS, factorParams || {})` applying
    /// JS ToNumber coercion for each provided key (see spec §7.3 item 3).
    pub fn with_overrides(factor_params: Option<&Value>) -> Self {
        let mut params = Self::default();
        let map = match factor_params {
            Some(Value::Object(m)) => m,
            _ => return params,
        };
        for (k, v) in map {
            if k == "substantialTickBnb" {
                // JS constructor passes `_fp.substantialTickBnb` to
                // `setSubstantialTickBnb`, which uses `Number.isFinite(v)` without
                // ToNumber: strings/booleans/null/undefined become null. Encode
                // any non-number override as NaN so the constructor yields null.
                params.substantial_tick_bnb =
                    value_strict_number_opt(Some(v)).unwrap_or(f64::NAN);
                continue;
            }
            if k == "flexFallSwingPct" {
                // JS `_flexFallLegFactors` uses:
                // `typeof fp.flexFallSwingPct === 'number' && Number.isFinite(...) && > 0
                //   ? fp.flexFallSwingPct : 8`
                // — strict number check without ToNumber; invalid/non-number overrides
                // fall back to default 8 (not coerced strings/booleans).
                params.flex_fall_swing_pct = match value_strict_number_opt(Some(v)) {
                    Some(n) if n.is_finite() && n > 0.0 => n,
                    _ => 8.0,
                };
                continue;
            }
            let num = value_to_number(v);
            params.set_by_js_key(k, num);
        }
        params
    }

    /// Introspection for tests: all 56 default values keyed by JS key.
    pub fn defaults_map() -> BTreeMap<&'static str, f64> {
        let d = Self::default();
        let mut m = BTreeMap::new();
        m.insert("minPriceUpdateBnb", d.min_price_update_bnb);
        m.insert("firstBlockWindowMs", d.first_block_window_ms);
        m.insert("trendWindowMs", d.trend_window_ms);
        m.insert("trendMinReliableTicks", d.trend_min_reliable_ticks);
        m.insert("trendAbsMinTicks", d.trend_abs_min_ticks);
        m.insert("crashSpeedWindowMs", d.crash_speed_window_ms);
        m.insert("crashSpeedMinDtMs", d.crash_speed_min_dt_ms);
        m.insert("flexFallSwingPct", d.flex_fall_swing_pct);
        m.insert("bigHolderMinCumBuyBnb", d.big_holder_min_cum_buy_bnb);
        m.insert("secRsiMaxBars", d.sec_rsi_max_bars);
        m.insert("marketCohortWinMs", d.market_cohort_win_ms);
        m.insert("marketMatureMs", d.market_mature_ms);
        m.insert("marketMinCohort", d.market_min_cohort);
        m.insert("clsFirstWindowMs", d.cls_first_window_ms);
        m.insert("clsBigTickBnb", d.cls_big_tick_bnb);
        m.insert("clsTicksWindowMs", d.cls_ticks_window_ms);
        m.insert("clsTicksMaxPerToken", d.cls_ticks_max_per_token);
        m.insert("smartBotMinBuyBnb", d.smart_bot_min_buy_bnb);
        m.insert("graduationAnchorBnb", d.graduation_anchor_bnb);
        m.insert("graduationFundsBnb", d.graduation_funds_bnb);
        m.insert("graduationBuyKeep", d.graduation_buy_keep);
        m.insert("graduationSellTake", d.graduation_sell_take);
        m.insert("bar5mRsiMaxBars", d.bar5m_rsi_max_bars);
        m.insert("riseMinTicks", d.rise_min_ticks);
        m.insert("riseMinElapsedMin", d.rise_min_elapsed_min);
        m.insert("activityWinMs", d.activity_win_ms);
        m.insert("activityWinLongMs", d.activity_win_long_ms);
        m.insert("machineFlowWinMs", d.machine_flow_win_ms);
        m.insert("machineFlowMarginMs", d.machine_flow_margin_ms);
        m.insert("famousBigBuyBnb", d.famous_big_buy_bnb);
        m.insert("bigBuyerCohortMinBnb", d.big_buyer_cohort_min_bnb);
        m.insert("famousSellWinMs", d.famous_sell_win_ms);
        m.insert("smartBigBuyBnb", d.smart_big_buy_bnb);
        m.insert("smartSellWinMs", d.smart_sell_win_ms);
        m.insert("smartUnwindBigPosBnb", d.smart_unwind_big_pos_bnb);
        m.insert("inflowMinFirstBnb", d.inflow_min_first_bnb);
        m.insert("inflowWindowMs", d.inflow_window_ms);
        m.insert("inflowPriceTol", d.inflow_price_tol);
        m.insert("inflowMaxChainBnb", d.inflow_max_chain_bnb);
        m.insert("inflowReadyHoldMs", d.inflow_ready_hold_ms);
        m.insert("inflowMirrorAmtTol", d.inflow_mirror_amt_tol);
        m.insert("inflowPresenceMinRatio", d.inflow_presence_min_ratio);
        m.insert("netBuyWinBlocks", d.net_buy_win_blocks);
        m.insert("netBuyWinTrades", d.net_buy_win_trades);
        m.insert("bundlePumpMinWallets", d.bundle_pump_min_wallets);
        m.insert("holderDustBnb", d.holder_dust_bnb);
        m.insert("netBuyWinLongTrades", d.net_buy_win_long_trades);
        m.insert("bundleWinMs", d.bundle_win_ms);
        m.insert("slowDevAvgWinMs", d.slow_dev_avg_win_ms);
        m.insert("earlyUniformDustBnb", d.early_uniform_dust_bnb);
        m.insert("launchBundleWinMs", d.launch_bundle_win_ms);
        m.insert("quietThresholdMs", d.quiet_threshold_ms);
        m.insert("substantialTickBnb", d.substantial_tick_bnb);
        m.insert("firstBigBuyerMinBnb", d.first_big_buyer_min_bnb);
        m.insert("quietExitActiveWinMs", d.quiet_exit_active_win_ms);
        m.insert("quietExitTailWinMs", d.quiet_exit_tail_win_ms);
        m
    }
}

/// Constructor config subset (JS `new FourMemeFactorAggregator(config, logger)`).
#[derive(Debug, Clone)]
pub struct FaConfig {
    pub max_tracked_tokens: f64,
    pub factor_params: FactorParams,
    pub maintain_classifier_tracks: bool,
    pub ignore_launch_price_bnb: bool,
    pub flap_p0_cache_path: Option<String>,
}

impl Default for FaConfig {
    fn default() -> Self {
        Self {
            max_tracked_tokens: 300.0,
            factor_params: FactorParams::default(),
            maintain_classifier_tracks: true,
            ignore_launch_price_bnb: false,
            flap_p0_cache_path: None,
        }
    }
}

impl FaConfig {
    pub fn from_json(config: &Value) -> Self {
        let fourmeme_ws = config.get("fourmemeWs");
        let max_tracked_tokens = match fourmeme_ws.and_then(|v| v.get("maxTrackedTokens")) {
            Some(v) => {
                let n = value_to_number(v);
                if js_truthy_f64(n) {
                    n
                } else {
                    300.0
                }
            }
            None => 300.0,
        };
        let factor_params = FactorParams::with_overrides(
            fourmeme_ws.and_then(|v| v.get("factorParams")),
        );
        let maintain_classifier_tracks =
            !matches!(config.get("maintainClassifierTracks"), Some(Value::Bool(false)));
        let ignore_launch_price_bnb =
            matches!(config.get("ignoreLaunchPriceBnb"), Some(Value::Bool(true)));
        let flap_p0_cache_path = match config.get("flapP0CachePath") {
            Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
            _ => None,
        };
        Self {
            max_tracked_tokens,
            factor_params,
            maintain_classifier_tracks,
            ignore_launch_price_bnb,
            flap_p0_cache_path,
        }
    }
}
