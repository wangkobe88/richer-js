//! Production DB gateways for the M3 GMGN tools
//! (`build-gmgn-wallet-profiles`, `gmgn-token-forensics`).
//!
//! DB query shapes mirror `scripts/build-gmgn-wallet-profiles.cjs` and
//! `scripts/gmgn-token-forensics.cjs`:
//! - `gmgn_wallet_profiles` probe: select `buy_count` limit 1.
//! - `wss_price_ticks` stage-1 keyset: select
//!   `id,token_address,sender_address,trader_address,bnb_amount`
//!   `.in('trade_type',['buy','sell'])` `.gte('bnb_amount',min_bnb)`
//!   order id asc limit 1000 + (`gte('id', since_id)` when since_id>0 else
//!   `gt('block_time', since_iso)`) + optional `gt('id', after_id)`.
//! - `gmgn_wallet_profiles` existing: select `address,fetched_at,fetch_count`
//!   `.in('address', batch)`.
//! - `gmgn_wallet_profiles` upsert onConflict `address`.
//! - forensics `wss_events` select `kind,block_time,payload,platform` eq
//!   token_address limit 10.
//! - forensics `wss_price_ticks` select
//!   `block_time,trade_type,sender_address,trader_address,bnb_amount,price_bnb`
//!   eq token_address order block_time asc range(from, to) inclusive.
//! - forensics `gmgn_wallet_profiles` select `address,tags,created_at_sec,
//!   token_num,realized_profit,winrate,last_active_sec` `.in('address', batch)`
//!   and single-row upsert onConflict `address`.
//!
//! These gateways cover the DB half of each tool; the external GMGN HTTP half
//! (`build-gmgn-wallet-profiles --commit` stage 3 and
//! `gmgn-token-forensics --fetch-miss`) is wired in the CLI entrypoints via
//! `gmgn_client::CurlGmgnTransport` (safe `curl -K` 0600, `X-APIKEY` header,
//! Normal Auth GET `/v1/user/wallet_stats`). `gmgn-token-forensics` without
//! `--fetch-miss` and `build-gmgn-wallet-profiles` dry stages make zero GMGN
//! HTTP requests. `UnavailableGmgnTransport` remains only for tests / explicit
//! no-network host injection.

use richer_core::jsnum;
use richer_engine::r#abstract::live::adapters::prod::{PgFilter, SelectSpec};
use richer_strategy::JsVal;

use super::ProdStore;
use crate::gmgn_token_forensics::GmgnForensicsGateway;
use crate::gmgn_wallet_profiles::{GmgnProfilesGateway, ProfilesTicksQuery};

pub struct ProdGmgnProfilesGateway {
    store: ProdStore,
}

impl ProdGmgnProfilesGateway {
    pub fn new(store: ProdStore) -> Self {
        Self { store }
    }
}

impl GmgnProfilesGateway for ProdGmgnProfilesGateway {
    fn probe_table(&mut self) -> Result<Vec<JsVal>, String> {
        let spec = SelectSpec::new().columns("buy_count").limit(1);
        self.store.select_rows("gmgn_wallet_profiles", &spec)
    }

    fn ticks_page(&mut self, q: &ProfilesTicksQuery) -> Result<Vec<JsVal>, String> {
        let min_bnb = jsnum::number_to_string(q.min_bnb);
        let mut spec = SelectSpec::new()
            .columns("id,token_address,sender_address,trader_address,bnb_amount")
            .filter(PgFilter::in_(
                "trade_type",
                vec!["buy".to_string(), "sell".to_string()],
            ))
            .filter(PgFilter::gte("bnb_amount", min_bnb))
            .order("id", true)
            .limit(q.page_size);
        if q.since_id > 0.0 {
            spec = spec.filter(PgFilter::gte("id", jsnum::number_to_string(q.since_id)));
        } else {
            spec = spec.filter(PgFilter::gt("block_time", q.since_iso.clone()));
        }
        if let Some(after) = q.after_id {
            spec = spec.filter(PgFilter::gt("id", jsnum::number_to_string(after)));
        }
        self.store.select_rows("wss_price_ticks", &spec)
    }

    fn existing_profiles(&mut self, batch: &[String]) -> Result<Vec<JsVal>, String> {
        if batch.is_empty() {
            return Ok(Vec::new());
        }
        let spec = SelectSpec::new()
            .columns("address,fetched_at,fetch_count")
            .filter(PgFilter::in_("address", batch.to_vec()));
        self.store.select_rows("gmgn_wallet_profiles", &spec)
    }

    fn upsert_profiles(&mut self, batch: &[JsVal]) -> Result<(), String> {
        self.store
            .upsert_rows("gmgn_wallet_profiles", batch, Some("address"))
    }
}

pub struct ProdGmgnForensicsGateway {
    store: ProdStore,
}

impl ProdGmgnForensicsGateway {
    pub fn new(store: ProdStore) -> Self {
        Self { store }
    }
}

fn inclusive_limit(from: usize, to: usize) -> Result<usize, String> {
    if to < from {
        return Err(format!("分页区间非法：from={}, to={}", from, to));
    }
    Ok(to - from + 1)
}

impl GmgnForensicsGateway for ProdGmgnForensicsGateway {
    fn events(&mut self, token: &str) -> Result<Vec<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("kind,block_time,payload,platform")
            .eq("token_address", token)
            .limit(10);
        self.store.select_rows("wss_events", &spec)
    }

    fn ticks_page(&mut self, token: &str, from: usize, to: usize) -> Result<Vec<JsVal>, String> {
        let limit = inclusive_limit(from, to)?;
        let spec = SelectSpec::new()
            .columns("block_time,trade_type,sender_address,trader_address,bnb_amount,price_bnb")
            .eq("token_address", token)
            .order("block_time", true)
            .offset(from)
            .limit(limit);
        self.store.select_rows("wss_price_ticks", &spec)
    }

    fn profiles_batch(&mut self, batch: &[String]) -> Result<Vec<JsVal>, String> {
        if batch.is_empty() {
            return Ok(Vec::new());
        }
        let spec = SelectSpec::new()
            .columns("address,tags,created_at_sec,token_num,realized_profit,winrate,last_active_sec")
            .filter(PgFilter::in_("address", batch.to_vec()));
        self.store.select_rows("gmgn_wallet_profiles", &spec)
    }

    fn upsert_profile(&mut self, row: &JsVal) -> Result<(), String> {
        self.store
            .upsert_rows("gmgn_wallet_profiles", &[row.clone()], Some("address"))
    }
}
