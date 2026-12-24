//! T4d 75-key factor emission (spec §5), with neededKeys shared-gate /
//! placeholder semantics (§5.5).

use indexmap::IndexSet;
use richer_core::jsnum;

use crate::concentration::{max_block_buy_circ_pct, sweep_block_stats, sybil_stats};
use crate::config::FactorParams;
use crate::famous::{famous_sell_window_bnb, smart_sell_window_bnb};
use crate::inflow::smart_inflow_ready;
use crate::shared::SharedFaState;
use crate::smart::smart_big_pos_read;
use crate::state::TokenState;
use crate::types::{
    FactorValue, TimeMs, BIG_HOLDER_FACTOR_KEYS, BUNDLE_CLUSTER_FACTOR_KEYS, CIRC_DEN_FACTOR_KEYS,
    COUNTERPARTY_FACTOR_KEYS, FAMOUS_GROUP_FACTOR_KEYS, SWEEP_BLOCK_FACTOR_KEYS, SYBIL_FACTOR_KEYS,
};
use crate::util::{
    js_math_max_values, js_max2, js_or_zero, round_fixed, value_to_opt_f64, value_truthy,
};


fn has_addr(set: &IndexSet<String>, addr: &str) -> bool {
    if addr
        .bytes()
        .all(|b| b.is_ascii() && !b.is_ascii_uppercase())
    {
        set.contains(addr)
    } else {
        set.contains(&addr.to_lowercase())
    }
}

fn need(key: &str, needed: Option<&IndexSet<String>>) -> bool {
    match needed {
        None => true,
        Some(set) => set.contains(key),
    }
}

fn need_any(keys: &[&str], needed: Option<&IndexSet<String>>) -> bool {
    match needed {
        None => true,
        Some(set) => keys.iter().any(|k| set.contains(*k)),
    }
}

fn opt_num(v: Option<f64>) -> FactorValue {
    match v {
        Some(x) => FactorValue::Number(x),
        None => FactorValue::Null,
    }
}

fn since_sec(now: TimeMs, last: TimeMs) -> f64 {
    round_fixed((now - last) / 1000.0, 1)
}

#[derive(Debug, Clone, Copy)]
struct FamousGrpVal {
    buy_n: f64,
    buy_bnb: f64,
    hold: f64,
    since: Option<f64>,
}

const FAMOUS_GRP_ZERO: FamousGrpVal = FamousGrpVal {
    buy_n: 0.0,
    buy_bnb: 0.0,
    hold: 0.0,
    since: None,
};

/// Compute all 75 T4d factor keys. `needed_keys = None` is the full path.
pub(crate) fn build_t4d_factors(
    state: &TokenState,
    now: TimeMs,
    fp: &FactorParams,
    shared: &SharedFaState,
    needed_keys: Option<&IndexSet<String>>,
    out: &mut crate::types::FactorFields,
) {
    let total_buy_bnb = state.total_buy_bnb;
    let total_supply = state.total_supply;
    let wn = &state._wallet_net_tokens;

    // ── top20 single pass ──
    let mut top20: Vec<(String, f64)> = Vec::new();
    let mut pos_total = 0.0f64;
    let mut gmgn_pos = 0.0f64;
    let mut dev_hold_net = 0.0f64;
    let has_dev = !state._dev_wallets.is_empty();
    if need_any(
        &[
            "top2HolderCircPct",
            "top2HolderSupplyPct",
            "top3HolderShare",
            "top5HolderShare",
            "sniperHolderShare",
            "gmgnUserPct",
            "devHoldSupplyPct",
        ],
        needed_keys,
    ) {
        for (addr, v) in wn.iter() {
            if *v <= 0.0 {
                continue;
            }
            pos_total += *v;
            if has_dev && has_addr(&state._dev_wallets, addr) {
                dev_hold_net += *v;
            }
            if state
                ._wallet_routed_buy_bnb
                .get(addr)
                .copied()
                .map(js_or_zero)
                .unwrap_or(0.0)
                > 0.0
            {
                gmgn_pos += *v;
            }
            let mut i = top20.len();
            while i > 0 && top20[i - 1].1 < *v {
                i -= 1;
            }
            if i >= 20 {
                continue;
            }
            top20.insert(i, (addr.clone(), *v));
            if top20.len() > 20 {
                top20.pop();
            }
        }
    }
    let n_a = top20.first().map(|x| x.1).unwrap_or(0.0);
    let n_b = top20.get(1).map(|x| x.1).unwrap_or(0.0);
    let n_c = top20.get(2).map(|x| x.1).unwrap_or(0.0);
    let n_d = top20.get(3).map(|x| x.1).unwrap_or(0.0);
    let n_e = top20.get(4).map(|x| x.1).unwrap_or(0.0);
    let holder_top3 = n_a + n_b + n_c;
    let holder_top5 = n_a + n_b + n_c + n_d + n_e;

    let gmgn_user_pct = if pos_total > 0.0 {
        round_fixed((gmgn_pos / pos_total) * 100.0, 2)
    } else {
        0.0
    };

    // ── sniperHolderShare ──
    let mut sniper_holder_share: Option<f64> = None;
    if need("sniperHolderShare", needed_keys) {
        if let Some(sn) = &shared.sniper_wallets {
            let mut sum20 = 0.0f64;
            let mut sum_sn = 0.0f64;
            for (addr, v) in &top20 {
                sum20 += *v;
                let is_creator = state
                    .creator_address
                    .as_deref()
                    .map(|c| c == addr.as_str())
                    .unwrap_or(false);
                if !is_creator && sn.contains(addr) {
                    sum_sn += *v;
                }
            }
            if sum20 > 0.0 {
                sniper_holder_share = Some(sum_sn / sum20 * 100.0);
            }
        }
    }

    // ── bigHolder ──
    let mut bh_total = 0i64;
    let mut bh_present = 0i64;
    let mut bh_share_tok = 0.0f64;
    if need_any(&BIG_HOLDER_FACTOR_KEYS, needed_keys) {
        for (addr, vol) in state._buyer_volume.iter() {
            if *vol < fp.big_holder_min_cum_buy_bnb {
                continue;
            }
            bh_total += 1;
            let net = state
                ._wallet_net_tokens
                .get(addr)
                .copied()
                .map(js_or_zero)
                .unwrap_or(0.0);
            if net > 0.0 {
                bh_present += 1;
                bh_share_tok += net;
            }
        }
    }
    let big_holder_share = if total_supply > 0.0 {
        Some(bh_share_tok / total_supply)
    } else {
        None
    };

    // ── counterparty overlap ──
    let mut counterparty_overlap_rate = 0.0f64;
    let mut counterparty_overlap_volume = 0.0f64;
    if need_any(&COUNTERPARTY_FACTOR_KEYS, needed_keys) {
        let mut overlap = 0i64;
        let mut union_count = 0i64;
        let mut union_vol = 0.0f64;
        let mut inter_vol = 0.0f64;
        for addr in state._buyer_addresses.iter() {
            let v = state
                ._buyer_volume
                .get(addr)
                .copied()
                .map(js_or_zero)
                .unwrap_or(0.0)
                + state
                    ._seller_volume
                    .get(addr)
                    .copied()
                    .map(js_or_zero)
                    .unwrap_or(0.0);
            union_count += 1;
            union_vol += v;
            if state._seller_addresses.contains(addr) {
                overlap += 1;
                inter_vol += v;
            }
        }
        for addr in state._seller_addresses.iter() {
            if state._buyer_addresses.contains(addr) {
                continue;
            }
            let v = state
                ._buyer_volume
                .get(addr)
                .copied()
                .map(js_or_zero)
                .unwrap_or(0.0)
                + state
                    ._seller_volume
                    .get(addr)
                    .copied()
                    .map(js_or_zero)
                    .unwrap_or(0.0);
            union_count += 1;
            union_vol += v;
        }
        if union_count > 0 {
            counterparty_overlap_rate = overlap as f64 / union_count as f64;
            counterparty_overlap_volume = if union_vol > 0.0 {
                inter_vol / union_vol
            } else {
                0.0
            };
        }
    }

    // ── circ denominator (neededKeys gate: Σ正净 only when requested) ──
    let mut pos_net_sum = 0.0f64;
    if need_any(&CIRC_DEN_FACTOR_KEYS, needed_keys) {
        for v in wn.values() {
            if *v > 0.0 {
                pos_net_sum += *v;
            }
        }
    }
    let circ_den = js_max2(state._circ_tokens, pos_net_sum);

    // ── maxBlockBuyCircPct / bundle neededKeys branch ──
    let need_bundle_full = match needed_keys {
        None => false,
        Some(set) => BUNDLE_CLUSTER_FACTOR_KEYS
            .iter()
            .filter(|k| **k != "maxBlockBuyCircPct")
            .any(|k| set.contains(*k)),
    };
    let max_block_buy_circ_pct_val = if needed_keys.is_none()
        || need_bundle_full
        || need("maxBlockBuyCircPct", needed_keys)
    {
        max_block_buy_circ_pct(state, circ_den)
    } else {
        0.0
    };

    // ── sweep ──
    let (max_block_buy_wallets, post_sweep_med) =
        if need_any(&SWEEP_BLOCK_FACTOR_KEYS, needed_keys) {
            let sweep = sweep_block_stats(
                &state._block_buy_wallets_all,
                &state._block_buy_bnb_all,
            );
            (sweep.max_wallets as f64, sweep.med_post_buy_bnb)
        } else {
            (0.0, None)
        };

    // ── top1 / top2 / top3 / top5 / dev ──
    let mut top1_net = 0.0f64;
    if need("top1HolderCircPct", needed_keys) || need("top1HolderSupplyPct", needed_keys) {
        for v in wn.values() {
            if *v > top1_net {
                top1_net = *v;
            }
        }
    }
    let top1_holder_circ_pct = if circ_den > 0.0 {
        top1_net / circ_den * 100.0
    } else {
        0.0
    };
    let top2_holder_circ_pct = if circ_den > 0.0 {
        (n_a + n_b) / circ_den * 100.0
    } else {
        0.0
    };
    let top1_holder_supply_pct = if total_supply > 0.0 {
        Some(top1_net / total_supply * 100.0)
    } else {
        None
    };
    let top2_holder_supply_pct = if total_supply > 0.0 {
        Some((n_a + n_b) / total_supply * 100.0)
    } else {
        None
    };
    let top3_holder_share = if total_supply > 0.0 {
        Some(holder_top3 / total_supply)
    } else {
        None
    };
    let top5_holder_share = if total_supply > 0.0 {
        Some(holder_top5 / total_supply)
    } else {
        None
    };
    let dev_self_buy_supply_pct = if total_supply > 0.0 {
        Some(state._dev_self_buy_tokens / total_supply * 100.0)
    } else {
        None
    };
    let dev_hold_supply_pct = if total_supply > 0.0 {
        Some(dev_hold_net / total_supply * 100.0)
    } else {
        None
    };

    // ── maxCopy ──
    let max_copy_wallet_holder_circ_pct: Option<f64> =
        if need("maxCopyWalletHolderCircPct", needed_keys) {
            match &shared.copy_wallets {
                None => None,
                Some(list) => {
                    let mut max_net = 0.0f64;
                    for (addr, v) in wn.iter() {
                        if *v > max_net && *v > 0.0 && has_addr(&list, addr) {
                            max_net = *v;
                        }
                    }
                    Some(if circ_den > 0.0 {
                        max_net / circ_den * 100.0
                    } else {
                        0.0
                    })
                }
            }
        } else {
            None
        };

    // ── famous copy / shares ──
    let famous_list = shared
        .famous_copy_wallets
        .as_ref()
        .filter(|s| !s.is_empty());
    let mut famous_copy_circ = 0.0f64;
    let mut famous_copy_supply = 0.0f64;
    if let Some(list) = famous_list {
        if need("famousCopyWalletCircPct", needed_keys)
            || need("famousCopyWalletSupplyPct", needed_keys)
        {
            let mut max_net = 0.0f64;
            for (addr, v) in wn.iter() {
                if *v > max_net && *v > 0.0 && has_addr(&list, addr) {
                    max_net = *v;
                }
            }
            famous_copy_circ = if circ_den > 0.0 {
                max_net / circ_den * 100.0
            } else {
                0.0
            };
            famous_copy_supply = if total_supply > 0.0 {
                max_net / total_supply * 100.0
            } else {
                0.0
            };
        }
    }
    let mut famous_buy_share = 0.0f64;
    let mut famous_hold_share = 0.0f64;
    if let Some(list) = famous_list {
        if need("famousBuySharePct", needed_keys) && total_buy_bnb > 0.0 {
            famous_buy_share = round_fixed(
                js_or_zero(state._famous_lifetime_buy_bnb) / total_buy_bnb * 100.0,
                2,
            );
        }
        if need("famousHoldSharePct", needed_keys) && pos_net_sum > 0.0 {
            let mut sum = 0.0f64;
            for (addr, v) in wn.iter() {
                if *v > 0.0 && has_addr(&list, addr) {
                    sum += *v;
                }
            }
            famous_hold_share = round_fixed(sum / pos_net_sum * 100.0, 2);
        }
    }

    // ── smartCopy ──
    let smart_copy_wallet_circ_pct = if need("smartCopyWalletCircPct", needed_keys) {
        match &shared.smart_money_wallets {
            Some(list) if !list.is_empty() => {
                let mut max_net = 0.0f64;
                for (addr, v) in wn.iter() {
                    if *v > max_net && *v > 0.0 && has_addr(&list, addr) {
                        max_net = *v;
                    }
                }
                if circ_den > 0.0 {
                    max_net / circ_den * 100.0
                } else {
                    0.0
                }
            }
            _ => 0.0,
        }
    } else {
        0.0
    };

    // ── smartBigPos ──
    let smart_bp = if need_any(&["smartBigPosRemainPct", "smartBigPosWallets"], needed_keys) {
        smart_big_pos_read(state, fp, shared)
    } else {
        crate::smart::SmartBigPos {
            remain_pct: None,
            wallets: 0,
        }
    };

    // ── famous groups (shared 16-key gate) ──
    let mut grp_vals: [FamousGrpVal; 4] = [FAMOUS_GRP_ZERO; 4];
    if need_any(&FAMOUS_GROUP_FACTOR_KEYS, needed_keys)
        && state._famous_grp_buy_wallets.is_some()
    {
        let gw = state._famous_grp_buy_wallets.as_ref();
        let gb = state._famous_grp_buy_bnb.as_ref();
        let gl = state._famous_grp_last_buy_at.as_ref();
        let gp = state._famous_grp_pos_net.as_ref();
        for (idx, g) in crate::famous::FAMOUS_BEHAVIOR_GROUPS.iter().enumerate() {
            let buy_n = gw
                .and_then(|m| m.get(*g))
                .map(|s| s.len() as f64)
                .unwrap_or(0.0);
            let buy_bnb = round_fixed(
                gb.and_then(|m| m.get(*g)).copied().map(js_or_zero).unwrap_or(0.0),
                4,
            );
            let hold = if pos_net_sum > 0.0 {
                let v = gp
                    .and_then(|m| m.get(*g))
                    .copied()
                    .map(js_or_zero)
                    .unwrap_or(0.0);
                round_fixed(v / pos_net_sum * 100.0, 2)
            } else {
                0.0
            };
            let since = gl.and_then(|m| m.get(*g)).copied().map(|t| since_sec(now, t));
            grp_vals[idx] = FamousGrpVal {
                buy_n,
                buy_bnb,
                hold,
                since,
            };
        }
    }

    // ── notorious ──
    let mut notorious_circ = 0.0f64;
    let mut notorious_supply: Option<f64> = Some(0.0);
    if need("notoriousWalletCircPct", needed_keys)
        || need("notoriousWalletSupplyPct", needed_keys)
    {
        if let Some(list) = shared
            .notorious_wallets
            .as_ref()
            .filter(|s| !s.is_empty())
        {
            let mut net = 0.0f64;
            for (addr, v) in wn.iter() {
                if *v > 0.0 && has_addr(&list, addr) {
                    net += *v;
                }
            }
            notorious_circ = if circ_den > 0.0 {
                net / circ_den * 100.0
            } else {
                0.0
            };
            notorious_supply = if total_supply > 0.0 {
                Some(net / total_supply * 100.0)
            } else {
                None
            };
        }
    }

    // ── cheatCrew ──
    let mut cheat_crew_buy_bnb = 0.0f64;
    let mut cheat_crew_wallets = 0i64;
    if need_any(&["cheatCrewBuyBnb", "cheatCrewWallets"], needed_keys) {
        if let Some(list) = shared
            .cheat_crew_wallets
            .as_ref()
            .filter(|s| !s.is_empty())
        {
            let mut sum = 0.0f64;
            let mut wallets = 0i64;
            for (addr, v) in state._buyer_volume.iter() {
                if *v > 0.0 && has_addr(&list, addr) {
                    sum += *v;
                    wallets += 1;
                }
            }
            cheat_crew_buy_bnb = jsnum::round(sum * 1e4) / 1e4;
            cheat_crew_wallets = wallets;
        }
    }

    // ── sybil ──
    let need_sybil = need_any(&SYBIL_FACTOR_KEYS, needed_keys);
    let sybil = sybil_stats(state, shared, need_sybil);
    let sybil_circ = if sybil.active {
        if circ_den > 0.0 {
            jsnum::round(sybil.cluster_net / circ_den * 1000.0) / 10.0
        } else {
            0.0
        }
    } else {
        0.0
    };
    let buy_volume_ex_sybil = if sybil.active {
        total_buy_bnb - sybil.cluster_buy_bnb
    } else {
        total_buy_bnb
    };

    // ── famous follow max ──
    let mut follow_max = if state._famous_follow_max_wallets == 0 {
        0.0
    } else {
        state._famous_follow_max_wallets as f64
    };
    for a in state._famous_follow_anchors.iter() {
        let sz = a.set.len() as f64;
        if sz > follow_max {
            follow_max = sz;
        }
    }

    // ── famous / smart flow reads ──
    let famous_pend_sec = state
        ._famous_sell_pend_at
        .map(|p| round_fixed(js_math_max_values(&[0.0, (now - p) / 1000.0]), 1));
    let since_famous_any = state._famous_any_buy_last_at.map(|t| since_sec(now, t));
    let since_famous_big = state._famous_big_buy_last_at.map(|t| since_sec(now, t));
    let recent_famous_sell = round_fixed(famous_sell_window_bnb(state, now, fp), 4);
    let since_smart_any = state._smart_any_buy_last_at.map(|t| since_sec(now, t));
    let since_smart_big = state._smart_big_buy_last_at.map(|t| since_sec(now, t));
    let recent_smart_sell = round_fixed(smart_sell_window_bnb(state, now, fp), 4);

    let machine_net_buy_180 = if need("machineNetBuy180", needed_keys) {
        let cutoff = now - fp.machine_flow_win_ms;
        let mut net = 0.0f64;
        for e in &state._machine_flow_ring {
            if e.ts >= cutoff {
                net += e.b;
            }
        }
        round_fixed(net, 4)
    } else {
        0.0
    };

    // ── dump reads ──
    let dumping_max = match &state._dump_best {
        Some(b) => round_fixed(b.mb, 4),
        None => 0.0,
    };
    let dumping_last_sell_sec = state._dump_best.as_ref().map(|b| {
        round_fixed(
            js_math_max_values(&[0.0, (now - b.last_sell_ts) / 1000.0]),
            1,
        )
    });

    // ── firstBigBuyerHoldPct (read-only; latch written by T4b) ──
    let first_big_buyer_hold_pct = match &state._first_big_buyer {
        Some(b) if b.tokens > 0.0 => {
            let net = b
                .wallet
                .as_ref()
                .and_then(|w| state._wallet_net_tokens.get(w))
                .copied()
                .map(js_or_zero)
                .unwrap_or(0.0);
            Some(round_fixed(100.0 * net / b.tokens, 2))
        }
        _ => None,
    };

    // ── smart inflow ready ──
    let smart_inflow_ready_val = smart_inflow_ready(state, now, fp);

    // ── gmgnProfiledBuyerPct ──
    let gmgn_profiled_buyer_pct = if state._gmgn_buyer_seen.is_empty() {
        None
    } else {
        Some(round_fixed(
            100.0 * (state._gmgn_buyer_profiled as f64)
                / (state._gmgn_buyer_seen.len() as f64),
            2,
        ))
    };

    // ── smartBotCount ──
    let smart_bot_count = state
        ._smart_bot_buy_bnb
        .values()
        .filter(|v| **v >= fp.smart_bot_min_buy_bnb)
        .count() as i64;

    // ── gmgnEntry 5 keys (T4d single owner) ──
    let ge: Option<&serde_json::Value> = if !state.token_address.is_empty() {
        shared
            .gmgn_entry_overrides
            .as_ref()
            .and_then(|m| m.get(&state.token_address))
            .filter(|v| value_truthy(v))
    } else {
        None
    };
    let gmgn_entry_checked = if ge.is_some() { 1.0 } else { 0.0 };
    let ge_state: Option<String> = ge.and_then(|v| {
        v.get("state").and_then(|s| match s {
            serde_json::Value::String(x) => Some(x.clone()),
            _ => None,
        })
    });
    let gmgn_entry_present: Option<f64> = match ge {
        None => None,
        Some(_) => match ge_state.as_deref() {
            Some("entered") => Some(1.0),
            Some("none") => Some(0.0),
            _ => None,
        },
    };
    let ge_count = |key: &str| -> FactorValue {
        match ge {
            None => FactorValue::Null,
            Some(v) => {
                if ge_state.as_deref() == Some("unknown") {
                    FactorValue::Null
                } else {
                    match v.get(key) {
                        None => FactorValue::Undefined,
                        Some(serde_json::Value::Null) => FactorValue::Null,
                        Some(x) => match value_to_opt_f64(Some(x)) {
                            Some(n) => FactorValue::Number(n),
                            None => FactorValue::Null,
                        },
                    }
                }
            }
        }
    };
    let gmgn_entry_renowned = ge_count("renownedWallets");
    let gmgn_entry_smart = ge_count("smartWallets");
    let gmgn_entry_whale = ge_count("whaleWallets");

    out.insert("top1HolderCircPct".into(), FactorValue::Number(top1_holder_circ_pct));
    out.insert("top1HolderSupplyPct".into(), opt_num(top1_holder_supply_pct));
    out.insert("top2HolderCircPct".into(), FactorValue::Number(top2_holder_circ_pct));
    out.insert("top2HolderSupplyPct".into(), opt_num(top2_holder_supply_pct));
    out.insert("top3HolderShare".into(), opt_num(top3_holder_share));
    out.insert("top5HolderShare".into(), opt_num(top5_holder_share));
    out.insert(
        "maxBlockBuyCircPct".into(),
        FactorValue::Number(max_block_buy_circ_pct_val),
    );
    out.insert(
        "maxBlockBuyWallets".into(),
        FactorValue::Number(max_block_buy_wallets),
    );
    out.insert("postSweepMedBlockBuyBnb".into(), opt_num(post_sweep_med));
    out.insert("bigHolderPresent".into(), FactorValue::Number(bh_present as f64));
    out.insert("bigHolderShare".into(), opt_num(big_holder_share));
    out.insert("bigHolderTotal".into(), FactorValue::Number(bh_total as f64));
    out.insert(
        "counterpartyOverlapRate".into(),
        FactorValue::Number(counterparty_overlap_rate),
    );
    out.insert(
        "counterpartyOverlapVolume".into(),
        FactorValue::Number(counterparty_overlap_volume),
    );
    out.insert("sniperHolderShare".into(), opt_num(sniper_holder_share));
    out.insert("smartBotCount".into(), FactorValue::Number(smart_bot_count as f64));
    out.insert("gmgnUserPct".into(), FactorValue::Number(gmgn_user_pct));
    out.insert(
        "gmgnProfiledBuyerPct".into(),
        opt_num(gmgn_profiled_buyer_pct),
    );
    out.insert(
        "maxCopyWalletHolderCircPct".into(),
        opt_num(max_copy_wallet_holder_circ_pct),
    );
    out.insert("famousBuySharePct".into(), FactorValue::Number(famous_buy_share));
    out.insert(
        "famousCopyWalletCircPct".into(),
        FactorValue::Number(famous_copy_circ),
    );
    out.insert(
        "famousCopyWalletSupplyPct".into(),
        FactorValue::Number(famous_copy_supply),
    );
    let famous_early = if state._early_buy_bnb > 0.0 {
        round_fixed(
            js_or_zero(state._early_famous_buy_bnb) / state._early_buy_bnb * 100.0,
            2,
        )
    } else {
        0.0
    };
    out.insert("famousEarlyBuySharePct".into(), FactorValue::Number(famous_early));
    out.insert(
        "famousFollowSlotMaxWallets".into(),
        FactorValue::Number(follow_max),
    );
    out.insert("famousHoldSharePct".into(), FactorValue::Number(famous_hold_share));
    out.insert(
        "famousLifetimeBuyBnb".into(),
        FactorValue::Number(js_or_zero(state._famous_lifetime_buy_bnb)),
    );
    out.insert(
        "famousLifetimeBuyN".into(),
        FactorValue::Number(state._famous_lifetime_buy_wallets.len() as f64),
    );
    out.insert(
        "famousParticipantWallets".into(),
        FactorValue::Number(state._famous_buy_wallets_ex_notorious.len() as f64),
    );
    out.insert("famousSellPendingSec".into(), opt_num(famous_pend_sec));
    out.insert("sinceLastFamousAnyBuySec".into(), opt_num(since_famous_any));
    out.insert("sinceLastFamousBigBuySec".into(), opt_num(since_famous_big));
    out.insert(
        "recentFamousSellBnb".into(),
        FactorValue::Number(recent_famous_sell),
    );
    let g_scalper = grp_vals[0];
    let g_swing = grp_vals[1];
    let g_holder = grp_vals[2];
    let g_partial = grp_vals[3];
    out.insert("famousHolderBuyBnb".into(), FactorValue::Number(g_holder.buy_bnb));
    out.insert("famousHolderBuyN".into(), FactorValue::Number(g_holder.buy_n));
    out.insert(
        "famousHolderHoldSharePct".into(),
        FactorValue::Number(g_holder.hold),
    );
    out.insert("famousHolderSinceBuySec".into(), opt_num(g_holder.since));
    out.insert("famousPartialBuyBnb".into(), FactorValue::Number(g_partial.buy_bnb));
    out.insert("famousPartialBuyN".into(), FactorValue::Number(g_partial.buy_n));
    out.insert(
        "famousPartialHoldSharePct".into(),
        FactorValue::Number(g_partial.hold),
    );
    out.insert("famousPartialSinceBuySec".into(), opt_num(g_partial.since));
    out.insert("famousScalperBuyBnb".into(), FactorValue::Number(g_scalper.buy_bnb));
    out.insert("famousScalperBuyN".into(), FactorValue::Number(g_scalper.buy_n));
    out.insert(
        "famousScalperHoldSharePct".into(),
        FactorValue::Number(g_scalper.hold),
    );
    out.insert("famousScalperSinceBuySec".into(), opt_num(g_scalper.since));
    out.insert("famousSwingBuyBnb".into(), FactorValue::Number(g_swing.buy_bnb));
    out.insert("famousSwingBuyN".into(), FactorValue::Number(g_swing.buy_n));
    out.insert(
        "famousSwingHoldSharePct".into(),
        FactorValue::Number(g_swing.hold),
    );
    out.insert("famousSwingSinceBuySec".into(), opt_num(g_swing.since));
    out.insert("smartBigPosRemainPct".into(), opt_num(smart_bp.remain_pct));
    out.insert(
        "smartBigPosWallets".into(),
        FactorValue::Number(smart_bp.wallets as f64),
    );
    out.insert(
        "smartCopyWalletCircPct".into(),
        FactorValue::Number(smart_copy_wallet_circ_pct),
    );
    out.insert(
        "smartLifetimeBuyN".into(),
        FactorValue::Number(state._smart_lifetime_buy_wallets.len() as f64),
    );
    out.insert("sinceLastSmartAnyBuySec".into(), opt_num(since_smart_any));
    out.insert("sinceLastSmartBigBuySec".into(), opt_num(since_smart_big));
    out.insert(
        "recentSmartSellBnb".into(),
        FactorValue::Number(recent_smart_sell),
    );
    out.insert(
        "notoriousWalletCircPct".into(),
        FactorValue::Number(notorious_circ),
    );
    out.insert("notoriousWalletSupplyPct".into(), opt_num(notorious_supply));
    out.insert(
        "cheatCrewBuyBnb".into(),
        FactorValue::Number(cheat_crew_buy_bnb),
    );
    out.insert(
        "cheatCrewWallets".into(),
        FactorValue::Number(cheat_crew_wallets as f64),
    );
    out.insert(
        "sybilClusterHolderCircPct".into(),
        FactorValue::Number(sybil_circ),
    );
    out.insert(
        "buyVolumeBnbExSybil".into(),
        FactorValue::Number(buy_volume_ex_sybil),
    );
    out.insert("devHoldSupplyPct".into(), opt_num(dev_hold_supply_pct));
    out.insert(
        "devSelfBuySupplyPct".into(),
        opt_num(dev_self_buy_supply_pct),
    );
    out.insert(
        "dumpingBuyerLastSellSec".into(),
        opt_num(dumping_last_sell_sec),
    );
    out.insert(
        "dumpingBuyerMaxBuyBnb".into(),
        FactorValue::Number(dumping_max),
    );
    out.insert(
        "firstBigBuyerHoldPct".into(),
        opt_num(first_big_buyer_hold_pct),
    );
    out.insert(
        "machineNetBuy180".into(),
        FactorValue::Number(machine_net_buy_180),
    );
    out.insert(
        "smartInflowReady".into(),
        FactorValue::Number(smart_inflow_ready_val),
    );
    out.insert(
        "gmgnEntryChecked".into(),
        FactorValue::Number(gmgn_entry_checked),
    );
    out.insert("gmgnEntryPresent".into(), opt_num(gmgn_entry_present));
    out.insert("gmgnEntryRenownedWallets".into(), gmgn_entry_renowned);
    out.insert("gmgnEntrySmartWallets".into(), gmgn_entry_smart);
    out.insert("gmgnEntryWhaleWallets".into(), gmgn_entry_whale);
    out.insert(
        "bigBuyersCount".into(),
        FactorValue::Number(state.big_buyers_count as f64),
    );
    out.insert(
        "bigBuyersHeldDust".into(),
        FactorValue::Number(state.big_buyers_held_dust as f64),
    );
}
