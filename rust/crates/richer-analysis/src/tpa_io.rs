//! TPA gate I/O seams (clock / logger / DB adapter / O-2 wallet builder & scorer).

use richer_core::Clock;
use richer_strategy::JsVal;

pub trait Logger {
    fn log(&mut self, level: &str, message: &str);
}

pub struct NoopLogger;

impl Logger for NoopLogger {
    fn log(&mut self, _level: &str, _message: &str) {}
}

pub struct VecLogger {
    pub entries: Vec<(String, String)>,
}

impl VecLogger {
    pub fn new() -> Self {
        Self {
            entries: Vec::new(),
        }
    }
}

impl Logger for VecLogger {
    fn log(&mut self, level: &str, message: &str) {
        self.entries.push((level.to_string(), message.to_string()));
    }
}

/// DB adapter contract for wallet tick pages (mirrors supabase client calls).
pub trait TickStore {
    /// `.from('wss_price_ticks').select('id').order('id',{ascending:false}).limit(1)`
    fn select_latest_tick_id(&mut self) -> Result<Option<f64>, String>;
    /// `.select(COLS).lt('id', last_id).order('id',{ascending:false}).limit(1000)`
    fn select_ticks_before_id(
        &mut self,
        last_id: f64,
        limit: usize,
    ) -> Result<Vec<JsVal>, String>;
    /// Single-holder `_fetchWalletTicks` page query (`or(and(sender null,trader eq X),sender eq X)`,
    /// `block_time > since_iso && < as_of_iso`, `id > after_id`, `order id asc`, `limit 1000`).
    fn fetch_wallet_ticks(
        &mut self,
        address: &str,
        after_id: f64,
        since_iso: &str,
        as_of_iso: &str,
        limit: usize,
    ) -> Result<Vec<JsVal>, String>;
    /// Batch `_fetchWalletTicksBatch` page query (≤100 addresses; `.or(...)`, `id > after_id`).
    fn fetch_wallet_ticks_batch(
        &mut self,
        addresses: &[String],
        after_id: f64,
        since_iso: &str,
        as_of_iso: &str,
        limit: usize,
    ) -> Result<Vec<JsVal>, String>;
}

/// DB adapter contract for token_profiles chunk queries.
/// `Err(message)` models a PostgREST `{ error: { message } }` response (JS returns null after warn).
pub trait TokenProfileRepo {
    fn query_token_profile_chunk(
        &mut self,
        batch: &[String],
    ) -> Result<Vec<JsVal>, String>;
}

/// O-2 seam: `wallet-profile-builder.js` `buildProfileFromTicks`.
pub trait WalletProfileBuilder {
    fn build_profile_from_ticks(
        &mut self,
        ticks: &[JsVal],
        token_profiles: &[(String, JsVal)],
        large_trade_bnb: f64,
        as_of_ms: f64,
    ) -> Result<JsVal, String>;
}

pub struct UnavailableProfileBuilder;

impl WalletProfileBuilder for UnavailableProfileBuilder {
    fn build_profile_from_ticks(
        &mut self,
        _ticks: &[JsVal],
        _token_profiles: &[(String, JsVal)],
        _large_trade_bnb: f64,
        _as_of_ms: f64,
    ) -> Result<JsVal, String> {
        Err("wallet-profile-builder (O-2) not migrated: inject WalletProfileBuilder".to_string())
    }
}

/// O-2 seam: `wallet-scorer.js` `scoreTokenFromHolders` / `computeZhuangRetail` /
/// `computeZhuangRetailRatio`. Write-back of per-profile score fields happens in the impl.
pub trait WalletScorer {
    fn score_token_from_holders(
        &mut self,
        wallet_profiles: &mut Vec<JsVal>,
        wallet_holding_pct: &JsVal,
        wallet_score: &JsVal,
        params_override: &JsVal,
    ) -> Result<JsVal, String>;
    fn compute_zhuang_retail(&mut self, wallet_profiles: &[JsVal]) -> JsVal;
    fn compute_zhuang_retail_ratio(&mut self, zhuang_retail: &JsVal) -> JsVal;
}

pub struct UnavailableScorer;

impl WalletScorer for UnavailableScorer {
    fn score_token_from_holders(
        &mut self,
        _wallet_profiles: &mut Vec<JsVal>,
        _wallet_holding_pct: &JsVal,
        _wallet_score: &JsVal,
        _params_override: &JsVal,
    ) -> Result<JsVal, String> {
        Err("wallet-scorer (O-2) not migrated: inject WalletScorer".to_string())
    }
    fn compute_zhuang_retail(&mut self, _wallet_profiles: &[JsVal]) -> JsVal {
        JsVal::Null
    }
    fn compute_zhuang_retail_ratio(&mut self, _zhuang_retail: &JsVal) -> JsVal {
        JsVal::Null
    }
}

pub struct TpaDeps {
    pub clock: Box<dyn Clock>,
    pub logger: Box<dyn Logger>,
    pub profile_builder: Box<dyn WalletProfileBuilder>,
    pub scorer: Box<dyn WalletScorer>,
    pub align_classified_as_of: bool,
}

impl Default for TpaDeps {
    fn default() -> Self {
        Self {
            clock: Box::new(richer_core::FixedClock::new(0.0)),
            logger: Box::new(NoopLogger),
            profile_builder: Box::new(UnavailableProfileBuilder),
            scorer: Box::new(UnavailableScorer),
            align_classified_as_of: false,
        }
    }
}
