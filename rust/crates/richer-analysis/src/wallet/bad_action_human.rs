//! `wallet-scorer.js` module-singleton `bad_action_by_human` loader / TTL adapter
//! port (spec §5.10.1.4). No global state: the snapshot + loaded-at live in
//! [`BadActionHumanCache`]; callers inject the DB source trait, `Clock` now_ms,
//! and a sleep closure (zero clock reads / zero DB inside this module).

use std::collections::HashSet;

use richer_strategy::JsVal;

use crate::jsutil::{prop, str_of};

pub const BAD_ACTION_REFRESH_TTL_MS: f64 = 60_000.0;
pub const WALLETS_PAGE_SIZE: usize = 1000;
pub const WALLETS_MAX_ATTEMPTS: usize = 4;
pub const WALLETS_RETRY_BASE_MS: f64 = 2000.0;

/// DB seam mirroring `wallets` select:
/// `.select('id, address').eq('chain','bsc').contains('tags',['bad_action_by_human'])
///  .gt('id', lastId).order('id',{ascending:true}).limit(1000)`.
pub trait WalletTagsSource {
    fn query_bad_action_by_human_page(
        &mut self,
        after_id: f64,
        limit: usize,
    ) -> Result<Vec<JsVal>, String>;
}

/// Explicit state replacing JS module globals (`_badActionByHumanSet`,
/// `_badActionLoadedAt`, `_badActionRefreshInFlight`).
#[derive(Debug, Default, Clone)]
pub struct BadActionHumanCache {
    pub snapshot: Option<HashSet<String>>,
    pub loaded_at_ms: f64,
    pub refresh_in_flight: bool,
}

impl BadActionHumanCache {
    pub fn new() -> Self {
        Self::default()
    }

    /// `setBadActionByHumanSet(set)` — assigns snapshot and records `now_ms`
    /// (`Date.now()` in JS; injected here).
    pub fn set_bad_action_by_human_set(
        &mut self,
        snapshot: Option<HashSet<String>>,
        now_ms: f64,
    ) {
        self.snapshot = snapshot;
        self.loaded_at_ms = now_ms;
    }

    /// `loadBadActionByHumanSet(supabase)` (cursor pagination, pageSize=1000,
    /// 4 attempts, backoff `2000 * attempt` ms; `None` source → snapshot None).
    pub fn load_bad_action_by_human_set(
        &mut self,
        source: Option<&mut dyn WalletTagsSource>,
        now_ms: f64,
        sleep: &mut dyn FnMut(f64),
    ) -> Result<Option<HashSet<String>>, String> {
        let Some(src) = source else {
            self.snapshot = None;
            return Ok(None);
        };
        let mut last_id = 0.0f64;
        let mut addresses: HashSet<String> = HashSet::new();
        loop {
            let mut data: Option<Vec<JsVal>> = None;
            let mut last_err: Option<String> = None;
            for attempt in 1..=WALLETS_MAX_ATTEMPTS {
                match src.query_bad_action_by_human_page(last_id, WALLETS_PAGE_SIZE) {
                    Ok(rows) => {
                        data = Some(rows);
                        last_err = None;
                        break;
                    }
                    Err(e) => {
                        last_err = Some(e);
                        if attempt < WALLETS_MAX_ATTEMPTS {
                            sleep(WALLETS_RETRY_BASE_MS * attempt as f64);
                        }
                    }
                }
            }
            if let Some(e) = last_err {
                return Err(e);
            }
            let rows = data.unwrap_or_default();
            if rows.is_empty() {
                break;
            }
            for row in rows.iter() {
                if let JsVal::String(addr) = prop(row, "address") {
                    addresses.insert(addr);
                } else {
                    addresses.insert(str_of(&prop(row, "address")));
                }
            }
            let last = rows.last();
            last_id = last
                .map(|r| {
                    let n = crate::jsutil::to_num(&prop(r, "id"));
                    if n.is_finite() { n } else { 0.0 }
                })
                .unwrap_or(last_id);
            if rows.len() < WALLETS_PAGE_SIZE {
                break;
            }
        }
        self.snapshot = Some(addresses.clone());
        self.loaded_at_ms = now_ms;
        Ok(Some(addresses))
    }

    /// `maybeRefreshBadActionByHumanSet(supabase, ttlMs = 60000)`. Returns
    /// true only when a refresh actually ran and succeeded; failures keep the
    /// old snapshot and advance `loaded_at_ms` by one TTL (backoff).
    pub fn maybe_refresh_bad_action_by_human_set(
        &mut self,
        source: Option<&mut dyn WalletTagsSource>,
        now_ms: f64,
        ttl_ms: f64,
        sleep: &mut dyn FnMut(f64),
    ) -> bool {
        let ttl = if ttl_ms.is_nan() { BAD_ACTION_REFRESH_TTL_MS } else { ttl_ms };
        let Some(src) = source else {
            return false;
        };
        if now_ms - self.loaded_at_ms < ttl {
            return false;
        }
        if self.refresh_in_flight {
            return false;
        }
        self.refresh_in_flight = true;
        let res = self.load_bad_action_by_human_set(Some(src), now_ms, sleep);
        let ok = match res {
            Ok(_) => true,
            Err(_) => {
                self.loaded_at_ms = now_ms; // failed: back off one TTL, keep old set
                false
            }
        };
        self.refresh_in_flight = false;
        ok
    }
}
