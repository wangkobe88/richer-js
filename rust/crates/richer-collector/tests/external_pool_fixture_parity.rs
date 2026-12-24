//! Pool-discovery fixture parity (73 cases).

mod external_support;

use external_support::pool::run_pool_op;
use external_support::*;
use serde_json::Value;

#[test]
fn pool_discovery_fixture_parity() {
    let fixture = load_fixture("external-market-pool-discovery.json");
    let cases = fixture.get("cases").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    assert_eq!(cases.len(), 75);
    for case in cases {
        let id = case.get("id").and_then(|v| v.as_str()).unwrap_or("");
        let op = case.get("op").and_then(|v| v.as_str()).unwrap_or("");
        let input = case.get("input").cloned().unwrap_or(Value::Null);
        let actual = run_pool_op(op, &input);
        assert_fixture_case(&case, actual, id);
    }
}

#[test]
fn create_provider_flags() {
    use richer_collector::external_market::chain_configs::BSC;
    use richer_collector::external_market::pool_discovery::create_provider;
    let p = create_provider("http://127.0.0.1:8545", &BSC, None);
    assert_eq!(p.timeout_ms, 8000.0);
    assert_eq!(p.conn_timeout_ms, 8000.0);
    assert_eq!(p.batch_max_count, 1);
    assert!(p.static_network);
    let p2 = create_provider("http://127.0.0.1:8545", &BSC, Some(1234.0));
    assert_eq!(p2.timeout_ms, 1234.0);
    // JS opts.fetchTimeoutMs ?? 8000 preserves 0 / negative / fractional values.
    assert_eq!(create_provider("http://127.0.0.1:8545", &BSC, Some(1.5)).timeout_ms, 1.5);
    assert_eq!(create_provider("http://127.0.0.1:8545", &BSC, Some(-5.0)).timeout_ms, -5.0);
    assert_eq!(create_provider("http://127.0.0.1:8545", &BSC, Some(0.0)).timeout_ms, 0.0);
}

mod discover_cache_contract {
    use indexmap::IndexMap;
    use richer_collector::external_market::chain_configs::BSC;
    use richer_collector::external_market::pool_discovery::{
        discover_main_pool, BlockTag, DiscoverOptions, EvmRpc, Observations, QuoteDecimalsCache,
        QuoteRateCache, QuoteRateEntry, QuoteRatePool, RpcError, Slot0,
    };
    use richer_collector::external_market::U256;
    use richer_core::decimal::{Decimal, DECIMAL60};
    use std::cell::RefCell;
    use std::sync::Arc;

    const TOKEN: &str = "0x1111111111111111111111111111111111111111";
    const QUOTE: &str = "0x2222222222222222222222222222222222222222";
    const PAIR_T: &str = "0x3333333333333333333333333333333333333333";
    const PAIR_Q: &str = "0x5555555555555555555555555555555555555555";
    const PAIR_TQ: &str = "0x7777777777777777777777777777777777777777";

    struct CountingProvider {
        decimals_calls: RefCell<Vec<String>>,
        pair_calls: RefCell<Vec<(String, String)>>,
        quote_pool_available: bool,
    }

    impl CountingProvider {
        fn new(quote_pool_available: bool) -> Self {
            Self {
                decimals_calls: RefCell::new(Vec::new()),
                pair_calls: RefCell::new(Vec::new()),
                quote_pool_available,
            }
        }
        fn decimals_count(&self, addr: &str) -> usize {
            self.decimals_calls.borrow().iter().filter(|x| x.as_str() == addr).count()
        }
        fn total_decimals_calls(&self) -> usize {
            self.decimals_calls.borrow().len()
        }
        fn pair_called(&self, a: &str, b: &str) -> bool {
            self.pair_calls.borrow().iter().any(|(x, y)| {
                (x == a && y == b) || (x == b && y == a)
            })
        }
    }

    fn u(s: &str) -> U256 {
        U256::from_dec_str(s).unwrap()
    }

    impl EvmRpc for CountingProvider {
        fn block_number(&self) -> Result<u64, RpcError> {
            Ok(100)
        }
        fn get_pair(&self, token_a: &str, token_b: &str, _block: BlockTag) -> Result<String, RpcError> {
            let a = token_a.to_lowercase();
            let b = token_b.to_lowercase();
            self.pair_calls.borrow_mut().push((a.clone(), b.clone()));
            let pair = |x: &str, y: &str| (a == x && b == y) || (a == y && b == x);
            if pair(TOKEN, BSC.wbnb) {
                return Ok(PAIR_T.to_string());
            }
            if self.quote_pool_available && pair(QUOTE, BSC.wbnb) {
                return Ok(PAIR_Q.to_string());
            }
            if self.quote_pool_available && pair(TOKEN, QUOTE) {
                return Ok(PAIR_TQ.to_string());
            }
            Ok("0x0000000000000000000000000000000000000000".to_string())
        }
        fn get_pool(&self, _factory: &str, _a: &str, _b: &str, _fee: u32, _block: BlockTag) -> Result<String, RpcError> {
            Ok("0x0000000000000000000000000000000000000000".to_string())
        }
        fn get_reserves(&self, pair: &str, _block: BlockTag) -> Result<(U256, U256, u32), RpcError> {
            if pair.eq_ignore_ascii_case(PAIR_T) {
                // token0=TOKEN reserve 20, token1=WBNB reserve 400 -> TVL $ enough
                return Ok((u("2000000000000000000000"), u("400000000000000000000"), 1_699_999_000));
            }
            if pair.eq_ignore_ascii_case(PAIR_Q) {
                // token0=QUOTE 1000e18, token1=WBNB 500e18 -> 0.5 WBNB per QUOTE
                return Ok((u("1000000000000000000000"), u("500000000000000000000"), 1_699_999_000));
            }
            if pair.eq_ignore_ascii_case(PAIR_TQ) {
                // token0=TOKEN 2000e18, token1=QUOTE 1000e18
                return Ok((u("2000000000000000000000"), u("1000000000000000000000"), 1_699_999_000));
            }
            Err(RpcError::new("unknown pair"))
        }
        fn token0(&self, pair: &str, _block: BlockTag) -> Result<String, RpcError> {
            if pair.eq_ignore_ascii_case(PAIR_T) {
                Ok(TOKEN.to_string())
            } else if pair.eq_ignore_ascii_case(PAIR_TQ) {
                Ok(TOKEN.to_string())
            } else if pair.eq_ignore_ascii_case(PAIR_Q) {
                Ok(QUOTE.to_string())
            } else {
                Err(RpcError::new("unknown pair"))
            }
        }
        fn token1(&self, pair: &str, _block: BlockTag) -> Result<String, RpcError> {
            if pair.eq_ignore_ascii_case(PAIR_TQ) {
                Ok(QUOTE.to_string())
            } else {
                Ok(BSC.wbnb.to_string())
            }
        }
        fn decimals(&self, token: &str, _block: BlockTag) -> Result<u64, RpcError> {
            let t = token.to_lowercase();
            self.decimals_calls.borrow_mut().push(t);
            Ok(18)
        }
        fn symbol(&self, _token: &str, _block: BlockTag) -> Result<String, RpcError> {
            Ok("TOK".to_string())
        }
        fn balance_of(&self, _token: &str, _owner: &str, _block: BlockTag) -> Result<U256, RpcError> {
            Ok(U256::zero())
        }
        fn slot0(&self, _pool: &str, _block: BlockTag) -> Result<Slot0, RpcError> {
            Err(RpcError::new("no v3"))
        }
        fn liquidity(&self, _pool: &str, _block: BlockTag) -> Result<U256, RpcError> {
            Ok(U256::zero())
        }
        fn observations(&self, _pool: &str, _index: u16, _block: BlockTag) -> Result<Observations, RpcError> {
            Err(RpcError::new("no v3"))
        }
    }

    fn base_opts() -> DiscoverOptions {
        let mut o = DiscoverOptions::default();
        o.bnb_usd = Some(Decimal::from_str_with(DECIMAL60, "400").unwrap());
        o
    }

    #[test]
    fn discover_main_pool_empty_caller_cache_is_shared_and_written_back() {
        let p = CountingProvider::new(false);
        let mut opts = base_opts();
        opts.decimals_cache = Some(IndexMap::new());
        let mut qd = QuoteDecimalsCache::new();
        let r = discover_main_pool(&p, &BSC, TOKEN, &mut opts, &mut qd, 1_700_000_000).unwrap();
        assert!(r.chosen.is_some());
        // JS: initial readDecimals writes TOKEN; ctx reuses caller Map -> TOKEN cache hit.
        assert_eq!(p.decimals_count(TOKEN), 1);
        assert_eq!(p.decimals_count(&BSC.wbnb.to_lowercase()), 1);
        assert_eq!(p.total_decimals_calls(), 2);
        let cache = opts.decimals_cache.as_ref().unwrap();
        assert_eq!(cache.get(TOKEN), Some(&18));
        assert_eq!(cache.get(&BSC.wbnb.to_lowercase()), Some(&18));
        assert_eq!(cache.len(), 2);
    }

    #[test]
    fn discover_main_pool_prefilled_caller_cache_hits_and_does_not_repoll() {
        let p = CountingProvider::new(false);
        let mut opts = base_opts();
        let mut cache = IndexMap::new();
        cache.insert(TOKEN.to_string(), 18);
        cache.insert(BSC.wbnb.to_lowercase(), 18);
        opts.decimals_cache = Some(cache);
        let mut qd = QuoteDecimalsCache::new();
        let r = discover_main_pool(&p, &BSC, TOKEN, &mut opts, &mut qd, 1_700_000_000).unwrap();
        assert!(r.chosen.is_some());
        assert_eq!(p.total_decimals_calls(), 0);
        assert_eq!(opts.decimals_cache.as_ref().unwrap().len(), 2);
    }

    #[test]
    fn discover_main_pool_absent_cache_uses_internal_cache_like_js() {
        let p = CountingProvider::new(false);
        let mut opts = base_opts();
        opts.decimals_cache = None;
        let mut qd = QuoteDecimalsCache::new();
        let r = discover_main_pool(&p, &BSC, TOKEN, &mut opts, &mut qd, 1_700_000_000).unwrap();
        assert!(r.chosen.is_some());
        // JS initial readDecimals(undefined) does not cache -> candidate reads TOKEN again.
        assert_eq!(p.decimals_count(TOKEN), 2);
        assert_eq!(p.decimals_count(&BSC.wbnb.to_lowercase()), 1);
        assert_eq!(p.total_decimals_calls(), 3);
        assert!(opts.decimals_cache.is_none());
    }

    #[test]
    fn discover_main_pool_empty_quote_rates_cache_shared_and_reused() {
        let q = QUOTE.to_string();
        let mut opts = base_opts();
        opts.decimals_cache = Some(IndexMap::new());
        opts.quote_rates = Some(QuoteRateCache::new());
        opts.extra_quotes = Some(vec![q.clone()]);
        let mut qd = QuoteDecimalsCache::new();
        let p = CountingProvider::new(true);
        let r = discover_main_pool(&p, &BSC, TOKEN, &mut opts, &mut qd, 1_700_000_000).unwrap();
        assert!(r.chosen.is_some());
        assert!(p.pair_called(QUOTE, &BSC.wbnb.to_lowercase()));
        let cache = opts.quote_rates.as_ref().unwrap();
        let entry = cache.get(&q).expect("caller quoteRates must be updated");
        assert!(entry.rate.gt_f64(0.0));
        let rate_first = entry.rate.to_string();
        assert!(cache.get(&q).is_some());

        // Second discovery with same caller Map reuses quoteRates (no new QUOTE/WBNB getPair).
        let p2 = CountingProvider::new(true);
        let _ = discover_main_pool(&p2, &BSC, TOKEN, &mut opts, &mut qd, 1_700_000_000).unwrap();
        assert!(!p2.pair_called(QUOTE, &BSC.wbnb.to_lowercase()));
        assert_eq!(
            opts.quote_rates.as_ref().unwrap().get(&q).map(|e| e.rate.to_string()),
            Some(rate_first)
        );
    }

    #[test]
    fn discover_main_pool_prefilled_quote_rates_cache_hits_without_rpc() {
        let q = QUOTE.to_string();
        let mut opts = base_opts();
        opts.decimals_cache = Some(IndexMap::new());
        let mut rates = QuoteRateCache::new();
        rates.insert(
            q.clone(),
            Arc::new(QuoteRateEntry {
                pool: QuoteRatePool {
                    address: None,
                    version: 2,
                    token0: String::new(),
                    token1: String::new(),
                    decimals0: 18,
                    decimals1: 18,
                    token: q.clone(),
                    quote: BSC.wbnb.to_string(),
                    fee_tier: None,
                },
                rate: Decimal::from_str_with(DECIMAL60, "0.5").unwrap(),
            }),
        );
        opts.quote_rates = Some(rates);
        opts.extra_quotes = Some(vec![q.clone()]);
        let mut qd = QuoteDecimalsCache::new();
        let p = CountingProvider::new(true);
        let r = discover_main_pool(&p, &BSC, TOKEN, &mut opts, &mut qd, 1_700_000_000).unwrap();
        assert!(r.chosen.is_some());
        assert!(!p.pair_called(QUOTE, &BSC.wbnb.to_lowercase()));
        let cached = r
            .candidates
            .iter()
            .find(|c| c.quote == q)
            .and_then(|c| c.bnb_per_quote.as_ref())
            .expect("quote candidate rate");
        assert_eq!(cached.to_string(), "0.5");
        assert_eq!(opts.quote_rates.as_ref().unwrap().get(&q).unwrap().rate.to_string(), "0.5");
    }
}
