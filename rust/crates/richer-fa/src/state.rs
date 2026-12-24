//! Per-token state (`_createEmptyState`, baseline 093732b3).
//!
//! T4a actively reads/writes the typed fields; the remaining fields listed in
//! spec §3.3 are reserved here with their JS initial values for later slices.

use std::cell::RefCell;
use std::rc::Rc;

use indexmap::{IndexMap, IndexSet};
use richer_core::jsnum::JsValue;
use serde_json::Value;

use crate::cls_tracks::ClsTick;
use crate::config::FactorParams;
use crate::dip::{DipHighPoint, DipState, ShakeoutState};
use crate::epr::{EprChainKey, EprDequePoint, EprHeapEntry};
use crate::types::{
    Bar5mCurrent, BcRingEntry, BlkCur, BlockBuyAgg, BlockFlow, BundleBlockEntry, BundleEvent,
    BurstArmState, BuyBlockEntry, DumpBest, EntryPremise, EntrySmallSellBlock, FirstBigBuyer,
    FlapFitTick, FollowAnchor, HolderEvent, HolderHistoryBlockRec, HolderHistorySnap,
    HolderSeriesPoint, InflowEntity, LaunchFirstBuy, LaunchFrozen, MachineFlowEv,
    PendingBundleBlock, PendingBuyFire, PositionState, PrevBlockStat, PriceSeriesPoint,
    QuietExitSnap, RtAmountBucket, SbEqSell, SecCurrent, SellBlockEntry, SellEvent, SlamEvent,
    SlowDevBuyEv, SmartPosPeak, TimeMs, TradedBlockPrice, WalletDumpRec, WalletEvent, WashDir,
};
use crate::util::{value_to_number, value_to_opt_f64};


fn value_num_prop(v: &Value, key: &str) -> f64 {
    match v.get(key) {
        Some(val) => value_to_number(val),
        None => f64::NAN,
    }
}

macro_rules! define_token_state {
    ($( $field:ident : $ty:ty = $default:expr ),* $(,)?) => {
        #[derive(Debug, Clone)]
        pub struct TokenState {
            pub token_address: String,
            pub created_at_ms: TimeMs,
            // Non-serialized bookkeeping for T4a / future slices
            pub(crate) traded_chain_attached: bool,
            /// True when `createdAtMs` was patched to JS `null` (Number.isFinite
            /// must be false; arithmetic sees +0 via `created_at_ms`).
            pub created_at_ms_null: bool,
            $( pub $field: $ty, )*
        }

        impl TokenState {
            pub fn new(token_address: String, created_at_ms: TimeMs) -> Self {
                Self {
                    token_address,
                    created_at_ms,
                    traded_chain_attached: false,
                    created_at_ms_null: false,
                    $( $field: $default, )*
                }
            }
        }
    };
}

define_token_state! {
    registered: bool = false,
    total_supply: f64 = 0.0,
    name: Option<String> = None,
    symbol: Option<String> = None,
    creator_address: Option<String> = None,
    create_tx_hash: Option<String> = None,
    _dev_self_buy_tokens: f64 = 0.0,
    _dev_wallets: IndexSet<String> = IndexSet::new(),
    platform: Option<String> = None,
    graduated: bool = false,
    quote_token: Option<String> = None,
    launch_price_bnb: f64 = 0.0,
    _launch_fit_ticks: Vec<FlapFitTick> = Vec::new(),
    pool_inflow_bnb: f64 = 0.0,
    graduation_threshold_bnb: Option<f64> = None,

    first_tick_at: Option<TimeMs> = None,
    first_block_number: Option<i64> = None,
    _first_block_buy_tokens: f64 = 0.0,
    _first_block_buy_bnb_amount: f64 = 0.0,
    _first_block_last_rel_price_bnb: f64 = 0.0,
    _sec_vol: Vec<Option<f64>> = Vec::new(),
    _post_peak_buy_bnb: f64 = 0.0,
    _post_peak_buy_cnt: f64 = 0.0,
    _post_peak_small_buy_bnb08: f64 = 0.0,
    _post_peak_small_buy_cnt10: f64 = 0.0,
    last_tick_at: Option<TimeMs> = None,
    _max_tick_gap_sec: Option<f64> = None,
    _max_tick_gap_after20_trades_sec: Option<f64> = None,
    _last_long_tick_gap_end_at: Option<TimeMs> = None,
    _last_tick_gap_sec: Option<f64> = None,
    _last_tick_gap_blocks: Option<i64> = None,
    _entry_bundle_buy_clusters: i64 = 0,
    _bundle_counting_since: Option<TimeMs> = None,
    _bundle_blocks: Option<IndexMap<i64, BundleBlockEntry>> = None,
    _bundle_max_buy_block: Option<i64> = None,
    _entry_bundle_pair_min_gap_sec: Option<f64> = None,
    _bundle_cluster_ts: Option<Value> = None,
    last_substantial_tick_at: Option<TimeMs> = None,
    tick_count: i64 = 0,

    first_price_bnb: f64 = 0.0,
    current_price_bnb: f64 = 0.0,
    highest_price_bnb: f64 = 0.0,
    highest_price_at: Option<TimeMs> = None,
    last_price_at: Option<TimeMs> = None,
    last_implied_bnb_usd: f64 = 0.0,
    last_funds_bnb: f64 = 0.0,
    last_offers: f64 = 0.0,
    _recent_prices: Vec<f64> = Vec::new(),
    _price_series: Vec<PriceSeriesPoint> = Vec::new(),
    _rel_price_trend: Vec<Value> = Vec::new(),
    _rel_price_trend_last_pruned: Option<Value> = None,
    _dip_high_deque: Vec<DipHighPoint> = Vec::new(),
    _dip_state: Option<DipState> = None,
    _dip_last_trigger_ts: Option<TimeMs> = None,
    _shakeout_state: Option<ShakeoutState> = None,
    _mm_shape_broken_since_ms: Option<TimeMs> = None,
    _mm_shape_last_eval_ms: Option<TimeMs> = None,
    _mm_shape_strict_broken_since_ms: Option<TimeMs> = None,
    _mm_shape_strict_last_eval_ms: Option<TimeMs> = None,
    _organic_shape_last_ms: Option<f64> = None,
    _organic_shape_last_eval_ms: Option<f64> = None,
    _traded_block_prices: Vec<TradedBlockPrice> = Vec::new(),
    _traded_block_count: i64 = 0,
    _max5s_rise_pct: f64 = 0.0,
    _max10s_drop_pct: f64 = 0.0,
    _early_buy_bnb: f64 = 0.0,
    _early_famous_buy_bnb: f64 = 0.0,
    _holder_series: Vec<HolderSeriesPoint> = Vec::new(),
    _holder_ex_sniper_start_block: Option<i64> = None,
    _holder_distinct_blocks: i64 = 0,
    _holder_history_snapshots: Vec<HolderHistorySnap> = Vec::new(),
    _holder_history_blocks_map: Option<IndexMap<i64, HolderHistoryBlockRec>> = None,
    _holder_history_dirty: bool = false,
    _holder_history_deferred: bool = false,

    trade_count: i64 = 0,
    buy_count: i64 = 0,
    sell_count: i64 = 0,
    total_buy_bnb: f64 = 0.0,
    total_sell_bnb: f64 = 0.0,
    total_buy_tokens: f64 = 0.0,
    total_sell_tokens: f64 = 0.0,
    total_router_buy_bnb: f64 = 0.0,
    gmgn_router_buy_bnb: f64 = 0.0,
    _wash_dirs: IndexMap<String, WashDir> = IndexMap::new(),
    unique_traders: IndexSet<String> = IndexSet::new(),
    _wallet_net_tokens: IndexMap<String, f64> = IndexMap::new(),
    _wallet_routed_buy_bnb: IndexMap<String, f64> = IndexMap::new(),
    _smart_bot_buy_bnb: IndexMap<String, f64> = IndexMap::new(),
    holder_count: i64 = 0,
    _holder_dust_tokens: f64 = 0.0,
    holder_count_ex_dust: i64 = 0,
    _big_buyer_cohort: IndexSet<String> = IndexSet::new(),
    big_buyers_count: i64 = 0,
    big_buyers_held_dust: i64 = 0,
    _total_trades: i64 = 0,
    _slow_dev_buy_ring: Vec<SlowDevBuyEv> = Vec::new(),
    _block_gap_ring: Vec<f64> = Vec::new(),
    _block_gap_last: Option<i64> = None,
    _buy_block_count: i64 = 0,
    _bundle_block_count: i64 = 0,
    _buy_blocks: Option<IndexMap<i64, BuyBlockEntry>> = None,
    _buy_max_block: Option<i64> = None,
    _buy_block_win_ring: Option<Vec<i64>> = None,
    _bundle2_wallet_bnb: f64 = 0.0,
    _total_buy_block_bnb: f64 = 0.0,
    _block_liq_map: Option<IndexMap<i64, f64>> = None,
    _sell_block_map: Option<IndexMap<i64, SellBlockEntry>> = None,
    _entry_small_sell_blocks: Option<IndexMap<i64, EntrySmallSellBlock>> = None,
    _entry_small_sell_bundle_candidate_blocks: Option<IndexSet<i64>> = None,
    _entry_small_sell_bundle_prune_at: TimeMs = 0.0,
    _wallet_first_buy_block: Option<IndexMap<String, i64>> = None,
    _blk_cur: Option<BlkCur> = None,
    _prev_closed_blk_close: Option<f64> = None,
    _prev_block_stat: Option<PrevBlockStat> = None,
    _sell_streak_blocks: i64 = 0,

    _epr_has_peak: bool = false,
    _epr_peak_price: f64 = 0.0,
    _epr_peak_at: TimeMs = 0.0,
    _epr_peak_seq: i64 = -1,
    _epr_peak_key: Option<EprChainKey> = None,
    _epr_post_peak_low: f64 = 0.0,
    _epr_post_peak_low_at: TimeMs = 0.0,
    _epr_row_seq: i64 = 0,
    _epr_cum_buy: f64 = 0.0,
    _epr_cum_sell: f64 = 0.0,
    _epr_rel_deque: Vec<EprDequePoint> = Vec::new(),
    _epr_up_leg_net_bnb: Option<f64> = None,
    _epr_pending_wallet: IndexMap<String, i64> = IndexMap::new(),
    _epr_pending_count: i64 = 0,
    _epr_wallet_net: IndexMap<String, f64> = IndexMap::new(),
    _epr_wallet_first_buy_key: IndexMap<String, EprChainKey> = IndexMap::new(),
    _epr_wave_members: IndexSet<String> = IndexSet::new(),
    _epr_wave_buyer_count: i64 = 0,
    _epr_wave_still_long_count: i64 = 0,
    _epr_pending_heap: Vec<EprHeapEntry> = Vec::new(),

    _recent_ticks: Vec<Value> = Vec::new(),
    _activity_events: Vec<Value> = Vec::new(),
    _blk_flow: IndexMap<i64, BlockFlow> = IndexMap::new(),
    _blk_flow_max: i64 = -1,
    _act_block_ts: Option<IndexMap<i64, TimeMs>> = None,
    _wallet_first_seen_ts: IndexMap<String, TimeMs> = IndexMap::new(),
    _bundle_events: Vec<BundleEvent> = Vec::new(),
    _wallet_first_buy_ts: IndexMap<String, TimeMs> = IndexMap::new(),
    _block_buy_agg: IndexMap<i64, BlockBuyAgg> = IndexMap::new(),
    _max_block_buy_tokens: f64 = 0.0,
    _max_block_buy_bnb: f64 = 0.0,
    _max_block_buy_blk: Option<i64> = None,
    _max_block_buy_bnb_blk: Option<i64> = None,
    _second_block_buy_bnb: f64 = 0.0,
    _second_block_buy_blk: Option<i64> = None,
    _max_buy_block_wallets: Option<Rc<RefCell<IndexSet<String>>>> = None,
    _block_buy_wallets_all: IndexMap<i64, IndexSet<String>> = IndexMap::new(),
    _block_buy_bnb_all: IndexMap<i64, f64> = IndexMap::new(),
    _block_first_ts_all: IndexMap<i64, TimeMs> = IndexMap::new(),
    _block_tick_count_all: IndexMap<i64, i64> = IndexMap::new(),
    _multi_wallet_block_buyers: IndexSet<String> = IndexSet::new(),
    _block_buy_wallet_bnb_all: IndexMap<i64, IndexMap<String, f64>> = IndexMap::new(),
    _small_bundle5_block_qualified: Option<IndexSet<i64>> = None,
    _small_bundle5_wallet_block_count: Option<IndexMap<String, i64>> = None,
    _max_single_buy_tick_bnb: f64 = 0.0,
    _buy_amounts_all: Vec<f64> = Vec::new(),
    _rt_wallet_buy_tok: IndexMap<String, f64> = IndexMap::new(),
    _rt_wallet_sell_tok: IndexMap<String, f64> = IndexMap::new(),
    _rt_wallet_exact_count: i64 = 0,
    _rt_amt_book: IndexMap<String, RtAmountBucket> = IndexMap::new(),
    _rt_total_sells: i64 = 0,
    _rt_exact_sell_count: i64 = 0,
    _rt_cross_exact_sell_count: i64 = 0,
    _sb_eq_bnb_pair_count: i64 = 0,
    _sb_eq_bnb_sell_count: i64 = 0,
    _sb_eq_bnb_block_sells: IndexMap<i64, Vec<SbEqSell>> = IndexMap::new(),
    _sb_eq_bnb_arrival_seq: i64 = 0,
    _even_buy_buckets: IndexMap<String, IndexSet<String>> = IndexMap::new(),
    _circ_tokens: f64 = 0.0,

    _launch_window_closed: bool = false,
    _launch_frozen: Option<LaunchFrozen> = None,
    _launch_wallet_buys: IndexMap<String, f64> = IndexMap::new(),
    _launch_first_buys: IndexMap<String, LaunchFirstBuy> = IndexMap::new(),
    _launch_buy_bnb: f64 = 0.0,
    _launch_blk_first_ts: IndexMap<i64, TimeMs> = IndexMap::new(),
    _launch_wallet_sells: IndexMap<String, f64> = IndexMap::new(),
    _launch_block_sell_wallets: IndexMap<i64, IndexSet<String>> = IndexMap::new(),
    _launch_block_buys: IndexMap<i64, IndexMap<String, f64>> = IndexMap::new(),

    _positions: IndexMap<String, PositionState> = IndexMap::new(),
    _last_position_key: Option<String> = None,
    _first_block_buyer_bnb: IndexMap<String, f64> = IndexMap::new(),
    _slam_ring: Option<Vec<SlamEvent>> = None,
    _pending_buy_fire: Option<PendingBuyFire> = None,
    _bought_by_point_type: Option<String> = None,
    _entry_act_total_bnb30s: Option<f64> = None,
    _entry_weak_zhuang_shape: Option<i64> = None,
    _entry_premise: Option<EntryPremise> = None,
    _last_exit_kind: Option<String> = None,
    _last_exit_at: Option<TimeMs> = None,
    _rebought: Option<i64> = None,
    _last_exit_weak_zhuang: Option<i64> = None,

    // Lazy JS fields (undefined until first write)
    // Lazy JS fields carry three states: None = undefined (initial),
    // Some(None) = null (patchTokenState null), Some(Some(v)) = concrete value.
    _recent_cum_bnb: Option<Option<f64>> = None,
    _recent_cum_start_ts: Option<Option<TimeMs>> = None,
    _rt_arrival_seq: Option<Option<i64>> = None,
    // _bcRing: None = undefined (initial), Some(None) = null (patch), Some(Some(vec)) = array.
    _bc_ring: Option<Option<Vec<BcRingEntry>>> = None,
    // _bcArm: None = undefined (initial), Some(None) = null, Some(Some(v)) = object.
    _bc_arm: Option<Option<BurstArmState>> = None,

    _first_buy_at: Option<TimeMs> = None,
    _first_block_buy_bnb: f64 = 0.0,
    _buyer_addresses: IndexSet<String> = IndexSet::new(),
    _seller_addresses: IndexSet<String> = IndexSet::new(),
    _gmgn_buyer_seen: IndexSet<String> = IndexSet::new(),
    _gmgn_buyer_profiled: i64 = 0,
    _buyer_volume: IndexMap<String, f64> = IndexMap::new(),
    _seller_volume: IndexMap<String, f64> = IndexMap::new(),
    _wallet_dump: IndexMap<String, WalletDumpRec> = IndexMap::new(),
    _dump_arrival_seq: i64 = 0,
    _dump_best: Option<DumpBest> = None,
    _sec_current: Option<SecCurrent> = None,
    _sec_closes: Vec<f64> = Vec::new(),
    _bar5m_current: Option<Bar5mCurrent> = None,
    _bar5m_closes: Vec<f64> = Vec::new(),
    _rel_price_bnb: f64 = 0.0,
    _rel_first_price_bnb: f64 = 0.0,
    _first_buy_price_bnb: f64 = 0.0,
    _first_trade_at_ms: TimeMs = 0.0,
    _min_rel_price_bnb: f64 = 0.0,
    _famous_near_launch_buys: i64 = 0,
    _famous_near_launch_buy_bnb: f64 = 0.0,
    _famous_launch_zone_buy_bnb: f64 = 0.0,
    _famous_launch_zone_sell_bnb: f64 = 0.0,
    _max_equal_bundle_wallets: i64 = 0,
    _pending_bundle_block: Option<PendingBundleBlock> = None,
    _famous_big_buy_last_at: Option<TimeMs> = None,
    _famous_any_buy_last_at: Option<TimeMs> = None,
    _famous_sell_events: Vec<SellEvent> = Vec::new(),
    _famous_sell_pend_at: Option<TimeMs> = None,
    _famous_follow_max_wallets: i64 = 0,
    _famous_follow_anchors: Vec<FollowAnchor> = Vec::new(),
    _famous_lifetime_buy_bnb: f64 = 0.0,
    _famous_lifetime_buy_wallets: IndexSet<String> = IndexSet::new(),
    _famous_buy_wallets_ex_notorious: IndexSet<String> = IndexSet::new(),
    _famous_grp_buy_wallets: Option<IndexMap<String, IndexSet<String>>> = None,
    _famous_grp_buy_bnb: Option<IndexMap<String, f64>> = None,
    _famous_grp_last_buy_at: Option<IndexMap<String, TimeMs>> = None,
    _famous_grp_pos_net: Option<IndexMap<String, f64>> = None,
    _smart_lifetime_buy_wallets: IndexSet<String> = IndexSet::new(),
    _smart_pos_peak: IndexMap<String, SmartPosPeak> = IndexMap::new(),
    _smart_pos_arrival_seq: i64 = 0,
    _smart_big_buy_last_at: Option<TimeMs> = None,
    _smart_sell_events: Vec<SellEvent> = Vec::new(),
    _smart_any_buy_last_at: Option<TimeMs> = None,
    _machine_flow_ring: Vec<MachineFlowEv> = Vec::new(),
    _inflow_entities: IndexMap<crate::types::JsKey, usize> = IndexMap::new(),
    // Internal arena backing shared inflow entities (JS shared object refs).
    _inflow_entity_pool: Vec<InflowEntity> = Vec::new(),
    _inflow_event_at: Option<TimeMs> = None,
    _rel_highest_price_bnb: f64 = 0.0,
    _rel_highest_at: TimeMs = 0.0,
    _cur_block: Option<i64> = None,
    _cur_block_close: Option<f64> = None,
    _cur_block_high: Option<f64> = None,
    _prev_block_close: Option<f64> = None,
    _max_block_drop_pct: Option<f64> = None,
    _max_block_rise_pct: Option<f64> = None,
    _block_rise_ring: Vec<Value> = Vec::new(),
    _block_close_ring: Vec<f64> = Vec::new(),
    _quiet_span_ms: f64 = 0.0,
    _quiet_surge_start_ts: Option<TimeMs> = None,
    _quiet_surge_buy_bnb: f64 = 0.0,
    _quiet_surge_sell_bnb: f64 = 0.0,
    _burst_stall_ms: f64 = 0.0,
    _burst_wave_start_ts: Option<TimeMs> = None,
    _burst_wave_buy_bnb: f64 = 0.0,
    _burst_wave_sell_bnb: f64 = 0.0,
    _burst_wave_buy_n: i64 = 0,
    _trend_run_max_price: f64 = 0.0,
    _trend_pullback_n: i64 = 0,
    _trend_max_pullback_pct: f64 = 0.0,
    _quiet_exit_price_bnb: Option<f64> = None,
    _first_big_buyer: Option<FirstBigBuyer> = None,
    _wallet_events: Vec<WalletEvent> = Vec::new(),
    _quiet_exit_snap: Option<QuietExitSnap> = None,
    _last_chain_block: Option<i64> = None,
    _last_chain_log_idx: Option<i64> = None,
    _holder_events: Vec<HolderEvent> = Vec::new(),
    _holder_series_dirty: bool = false,
    _cls_ticks: Vec<ClsTick> = Vec::new(),
    _rel_highest_price_usd: f64 = 0.0,
    _after_first9s_peak_price_bnb: f64 = 0.0,
    _running_min_after_first9s_bnb: f64 = f64::INFINITY,
    _before_first9s_peak_min_bnb: f64 = f64::INFINITY,
    _after_first9s_reliable_count: i64 = 0,
    _last_big_tick_at: Option<TimeMs> = None,
    data_collection_round: i64 = 1,
    // Lazy JS fields: None=undefined, Some(None)=null, Some(Some(v))=number.
    _all_hold_tokens: Option<Option<f64>> = None,
    _fresh_hold_tokens: Option<Option<f64>> = None,
}

impl TokenState {
    pub fn position_count(&self) -> usize {
        self._positions.len()
    }

    /// `_pruneRecentTicks(state, now)`: amortized 5min window prune.
    pub fn prune_recent_ticks_at(&mut self, now_ms: TimeMs) {
        const RATE_WINDOW_MS: f64 = 300_000.0;
        let ticks = &mut self._recent_ticks;
        if ticks.is_empty() {
            return;
        }
        let now = now_ms;
        let ts0 = value_num_prop(&ticks[0], "ts");
        if ticks.len() > 64 && now - ts0 > RATE_WINDOW_MS {
            let mut drop_n = 0usize;
            while drop_n < ticks.len() && now - value_num_prop(&ticks[drop_n], "ts") > RATE_WINDOW_MS
            {
                drop_n += 1;
            }
            if drop_n > 0 {
                ticks.drain(0..drop_n);
            }
        }
    }

    /// `_pruneActivityEvents(state, now)`.
    pub fn prune_activity_events_at(&mut self, now_ms: TimeMs, fp: &FactorParams) {
        let evts = &mut self._activity_events;
        let floor = crate::util::js_math_max_values(&[
            fp.net_buy_win_trades,
            fp.net_buy_win_long_trades,
            32.0,
        ]);
        if (evts.len() as f64) <= floor + 32.0 {
            return;
        }
        let cutoff = now_ms
            - crate::util::js_math_max_values(&[2.0 * fp.activity_win_ms, fp.activity_win_long_ms]);
        let mut i = 0usize;
        let max_cut = evts.len() as f64 - floor;
        while (i as f64) < max_cut && value_num_prop(&evts[i], "ts") < cutoff {
            i += 1;
        }
        if i > 0 {
            evts.drain(0..i);
        }
    }

    /// `_pruneBundleEvents(state, now)`.
    pub fn prune_bundle_events_at(&mut self, now_ms: TimeMs, fp: &FactorParams) {
        let cutoff = now_ms - 2.0 * fp.bundle_win_ms;
        if self._bundle_events.len() > 64 {
            let evts = &mut self._bundle_events;
            let mut i = 0usize;
            while i < evts.len() && evts[i].ts < cutoff {
                i += 1;
            }
            if i > 0 {
                evts.drain(0..i);
            }
        }
        if self._block_buy_agg.len() > 64 {
            self._block_buy_agg.retain(|_, agg| !(agg.t < cutoff));
        }
    }

    pub fn launch_fit_ticks_as_js(&self) -> Vec<JsValue> {
        self._launch_fit_ticks
            .iter()
            .map(|t| t.to_js_value())
            .collect()
    }

    /// Extract integer-or-None helper for state fields patched from JSON.
    pub fn set_opt_f64_from_value(slot: &mut Option<f64>, v: &Value) {
        *slot = value_to_opt_f64(Some(v));
    }
}
