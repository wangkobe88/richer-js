//! Production `MachineRosterGateway` for `build-machine-wallets-roster`.
//!
//! Mirrors `scripts/build-machine-wallets-roster.cjs`:
//! `gmgn_wallet_profiles` select `address,tags` order address asc limit 1000
//! plus optional `.gt('address', after)` keyset cursor.

use richer_engine::r#abstract::live::adapters::prod::{PgFilter, SelectSpec};
use richer_strategy::JsVal;

use super::ProdStore;
use crate::daily_tools::MachineRosterGateway;

pub struct ProdMachineRosterGateway {
    store: ProdStore,
}

impl ProdMachineRosterGateway {
    pub fn new(store: ProdStore) -> Self {
        Self { store }
    }
}

impl MachineRosterGateway for ProdMachineRosterGateway {
    fn profiles_page(
        &mut self,
        after: Option<&str>,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        let mut spec = SelectSpec::new()
            .columns("address,tags")
            .order("address", true)
            .limit(limit);
        if let Some(a) = after {
            spec = spec.filter(PgFilter::gt("address", a));
        }
        self.store.select_rows("gmgn_wallet_profiles", &spec)
    }
}
