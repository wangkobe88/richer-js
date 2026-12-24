//! TPA gate I/O seams (clock / logger / DB adapter / O-2 wallet builder & scorer).

use std::collections::HashSet;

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
///
/// The adapter must be `Sync` + take `&self` so the bounded worker pool below can issue
/// overlapping requests (JS `preloadTokenProfiles` uses `Math.min(8, chunks.length)`
/// concurrent workers). Interior mutability belongs in the adapter.
pub trait TokenProfileRepo: Sync {
    fn query_token_profile_chunk(
        &self,
        batch: &[String],
    ) -> Result<Vec<JsVal>, String>;

    /// Query multiple token-profile chunks with a real bounded worker pool
    /// (`min(max_workers, chunks.len())` worker threads in flight, JS
    /// `Math.min(8, chunks.length)`). Results preserve input batch order (failures stay
    /// at their chunk index so cache writes/log order are deterministic).
    fn query_token_profile_chunks(
        &self,
        batches: &[Vec<String>],
        max_workers: usize,
    ) -> Vec<Result<Vec<JsVal>, String>> {
        let n = batches.len();
        if n == 0 {
            return Vec::new();
        }
        let workers = max_workers.max(1).min(n);
        let next = std::sync::atomic::AtomicUsize::new(0);
        let slots: Vec<std::sync::Mutex<Option<Result<Vec<JsVal>, String>>>> =
            (0..n).map(|_| std::sync::Mutex::new(None)).collect();
        std::thread::scope(|scope| {
            for _ in 0..workers {
                scope.spawn(|| loop {
                    let i = next.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    if i >= n {
                        break;
                    }
                    let r = self.query_token_profile_chunk(&batches[i]);
                    match slots[i].lock() {
                        Ok(mut g) => *g = Some(r),
                        Err(p) => *p.into_inner() = Some(r),
                    }
                });
            }
        });
        slots
            .into_iter()
            .map(|m| match m.into_inner() {
                Ok(Some(r)) => r,
                Ok(None) => Err("token_profiles chunk worker did not produce a result".to_string()),
                Err(p) => match p.into_inner() {
                    Some(r) => r,
                    None => Err("token_profiles chunk worker panicked".to_string()),
                },
            })
            .collect()
    }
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

/// O-2 seam: `wallet-scorer.js` `scoreTokenFromHolders` / `computeZhuangRetail` /
/// `computeZhuangRetailRatio`. Write-back of per-profile score fields happens in the impl.
///
/// `bad_action_by_human` is an explicit immutable snapshot (spec §5.10.1) shared by
/// `scoreV1` and `classifyHolderDetail` within one evaluation chain — never module state.
pub trait WalletScorer {
    fn score_token_from_holders(
        &mut self,
        wallet_profiles: &mut Vec<JsVal>,
        wallet_holding_pct: &JsVal,
        wallet_score: &JsVal,
        params_override: &JsVal,
    ) -> Result<JsVal, String>;
    fn compute_zhuang_retail(&mut self, wallet_profiles: &[JsVal]) -> Result<JsVal, String>;
    fn compute_zhuang_retail_ratio(&mut self, zhuang_retail: &JsVal) -> JsVal;

    /// Explicit human-tag snapshot injection (`None` ≡ JS module state `null`,
    /// `Some(empty)` ≡ JS empty `Set`: `loaded:true`, no hits). Default no-op for
    /// custom scorers.
    fn set_bad_human_snapshot(&mut self, _snapshot: Option<HashSet<String>>) {}
}

/// JS `TpaGateService._getClient()` seam. Called unconditionally at the top of
/// `_computeWalletProfilesBatch` (even when every holder is cached) and in
/// `_fetchAndBuildProfile`; an `Err` models a throwing `_getClient` getter.
/// Returning `Ok(())` models a client handle whose `.from()` is never touched on
/// cache hits (zero-DB test double = handle that throws only when used).
pub trait ClientProvider {
    fn get_client(&mut self) -> Result<(), String>;
}

/// Explicit zero-DB client provider: models a handle whose `.from()` is never
/// touched on cache hits (the JS `_getClient()` getter still runs). Tests that
/// exercise `get_client` without a DB must inject this explicitly instead of
/// leaving `client_provider` unset (which is a wiring error and fails loud).
pub struct ZeroDbClientProvider;

impl ClientProvider for ZeroDbClientProvider {
    fn get_client(&mut self) -> Result<(), String> {
        Ok(())
    }
}

pub struct TpaDeps {
    pub clock: Box<dyn Clock>,
    pub logger: Box<dyn Logger>,
    pub profile_builder: Box<dyn WalletProfileBuilder>,
    pub scorer: Box<dyn WalletScorer>,
    pub align_classified_as_of: bool,
    pub client_provider: Option<Box<dyn ClientProvider>>,
}

impl Default for TpaDeps {
    fn default() -> Self {
        Self {
            clock: Box::new(richer_core::FixedClock::new(0.0)),
            logger: Box::new(NoopLogger),
            profile_builder: Box::new(crate::wallet::tpa_adapter::RealWalletProfileBuilder),
            scorer: Box::new(crate::wallet::tpa_adapter::RealWalletScorer::default()),
            align_classified_as_of: false,
            client_provider: Some(Box::new(ZeroDbClientProvider)),
        }
    }
}
