//! Production pure-Rust signer wallet + ProdTraderFactory integration tests.
//! Zero real network: all RPC access goes through an in-memory `ChainRpc`.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use richer_engine::r#abstract::live::adapters::prod::{
    ProdTraderFactory, Secp256k1WalletFactory, SignerWallet,
};
use richer_engine::r#abstract::live::adapters::{
    AddressCodec, ChainRpc, FeeData, LegacyTx, LiveClock, ManualLiveClock, PendingNonce,
    PureAddressCodec, RecordingLatencySink, RecordingLiveLogger, RpcError, TxReceipt, TxRequest,
    TxResponse, Wallet, WalletFactory,
};
use richer_engine::traders::signer::bytes_to_0x_hex;
use richer_engine::traders::uint::U256;
use richer_engine::traders::util::hex_decode;
use richer_engine::traits::TraderFactory;

const VECTORS_JSON: &str = include_str!("fixtures/m5_signer_vectors.json");

fn vectors() -> Value {
    serde_json::from_str(VECTORS_JSON).expect("valid vector fixture")
}

fn bytes_of(hex_value: &str) -> Vec<u8> {
    hex_decode(hex_value).unwrap_or_else(|e| panic!("bad hex {hex_value}: {e}"))
}

fn u256_dec(s: &str) -> U256 {
    U256::from_dec_str(s).unwrap_or_else(|e| panic!("bad decimal {s}: {e}"))
}

struct RecordingRpc {
    code: String,
    nonce: u64,
    balance: U256,
    network_calls: AtomicUsize,
    nonce_calls: Mutex<Vec<(String, String)>>,
}

impl RecordingRpc {
    fn new(code: &str, nonce: u64) -> Self {
        Self {
            code: code.to_string(),
            nonce,
            balance: U256::ZERO,
            network_calls: AtomicUsize::new(0),
            nonce_calls: Mutex::new(Vec::new()),
        }
    }
    fn network_calls(&self) -> usize {
        self.network_calls.load(Ordering::SeqCst)
    }
    fn nonce_calls(&self) -> Vec<(String, String)> {
        self.nonce_calls.lock().unwrap().clone()
    }
    fn note(&self) -> Result<(), RpcError> {
        self.network_calls.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }
}

impl ChainRpc for RecordingRpc {
    fn get_chain_id(&self) -> Result<U256, RpcError> {
        self.note()?;
        Ok(U256::from_u64(56))
    }
    fn get_balance(&self, _addr: &str) -> Result<U256, RpcError> {
        self.note()?;
        Ok(self.balance)
    }
    fn get_code(&self, _addr: &str) -> Result<String, RpcError> {
        self.note()?;
        Ok(self.code.clone())
    }
    fn call(&self, _to: &str, _data: &[u8], _tag: Option<&str>) -> Result<Vec<u8>, RpcError> {
        self.note()?;
        Ok(Vec::new())
    }
    fn get_fee_data(&self) -> Result<FeeData, RpcError> {
        self.note()?;
        Ok(FeeData::default())
    }
    fn estimate_gas(&self, _tx: &TxRequest) -> Result<U256, RpcError> {
        self.note()?;
        Ok(U256::from_u64(21000))
    }
    fn get_transaction_count(&self, addr: &str, block_tag: &str) -> Result<u64, RpcError> {
        self.note()?;
        self.nonce_calls
            .lock()
            .unwrap()
            .push((addr.to_string(), block_tag.to_string()));
        Ok(self.nonce)
    }
    fn broadcast_raw_transaction(&self, _raw: &[u8]) -> Result<TxResponse, RpcError> {
        self.note()?;
        Ok(TxResponse {
            hash: "0x0".to_string(),
        })
    }
    fn get_transaction(&self, _hash: &str) -> Result<Option<TxResponse>, RpcError> {
        self.note()?;
        Ok(None)
    }
    fn get_transaction_receipt(&self, _hash: &str) -> Result<Option<TxReceipt>, RpcError> {
        self.note()?;
        Ok(None)
    }
    fn wait_for_transaction(
        &self,
        _hash: &str,
        _confirmations: u64,
        _timeout_ms: f64,
    ) -> Result<TxReceipt, RpcError> {
        self.note()?;
        Err(RpcError::timeout("timeout"))
    }
    fn get_block_number(&self) -> Result<u64, RpcError> {
        self.note()?;
        Ok(1)
    }
}

fn legacy_tx_from_vector(v: &Value) -> LegacyTx {
    LegacyTx {
        chain_id: v["chainId"].as_u64().expect("chainId"),
        nonce: v["nonce"].as_u64().expect("nonce"),
        gas_price: u256_dec(v["gasPrice"].as_str().expect("gasPrice")),
        gas_limit: u256_dec(v["gasLimit"].as_str().expect("gasLimit")),
        to: v["to"].as_str().expect("to").to_string(),
        value: u256_dec(v["value"].as_str().expect("value")),
        data: bytes_of(v["data"].as_str().expect("data")),
    }
}

#[test]
fn signer_wallet_signs_legacy_tx_with_zero_rpc_and_matches_ethers() {
    let v = vectors();
    let txs = v["txVectors"].as_array().expect("txs");
    let tx0 = &txs[0];
    let pk = tx0["privateKey"].as_str().expect("pk");
    let expected_addr = tx0["address"].as_str().expect("address");
    let rpc = Arc::new(RecordingRpc::new("0x6000", 7));
    let factory = Secp256k1WalletFactory::new();
    let wallet = factory
        .create(pk, rpc.clone())
        .unwrap_or_else(|e| panic!("create failed: {e}"));
    assert_eq!(wallet.address(), expected_addr);
    assert_eq!(wallet.private_key().as_deref(), Some(pk));

    let ltx = legacy_tx_from_vector(tx0);
    let raw = wallet.sign_legacy_tx(&ltx).unwrap();
    assert_eq!(
        bytes_to_0x_hex(&raw),
        tx0["raw"].as_str().expect("raw")
    );
    assert_eq!(rpc.network_calls(), 0, "signing must be offline (zero RPC)");

    // Contract creation (empty `to`) vector.
    let creation = txs
        .iter()
        .find(|t| t["to"].as_str() == Some(""))
        .expect("contract creation vector");
    let creation_raw = wallet
        .sign_legacy_tx(&legacy_tx_from_vector(creation))
        .unwrap();
    assert_eq!(
        bytes_to_0x_hex(&creation_raw),
        creation["raw"].as_str().expect("raw")
    );
    assert_eq!(rpc.network_calls(), 0);

    // Nonce queries do go through the injected provider (`getNonce('pending')`).
    assert_eq!(wallet.get_nonce("pending").unwrap(), 7);
    assert_eq!(
        rpc.nonce_calls(),
        vec![(expected_addr.to_string(), "pending".to_string())]
    );
    let pending: Arc<dyn PendingNonce> = wallet.begin_pending_nonce();
    assert_eq!(pending.wait().unwrap(), 7);
    assert_eq!(wallet.get_nonce("latest").unwrap(), 7);
    assert_eq!(rpc.nonce_calls().len(), 3);
}

#[test]
fn signer_wallet_rejects_bad_keys_and_bad_to_without_leaking_secret() {
    let v = vectors();
    let key = bytes_of(v["keyVectors"][0]["privateKey"].as_str().expect("pk"));
    let mut secret = [0u8; 32];
    secret.copy_from_slice(&key);
    let rpc = Arc::new(RecordingRpc::new("0x6000", 0));
    let rpc_dyn: Arc<dyn ChainRpc> = rpc.clone();
    let wallet = SignerWallet::from_secret(secret, rpc_dyn.clone()).unwrap();
    assert_eq!(wallet.address(), v["keyVectors"][0]["address"].as_str().unwrap());
    assert_eq!(rpc.network_calls(), 0);

    assert!(SignerWallet::from_private_key_str("0x11", rpc_dyn.clone()).is_err());
    let zero_key = format!("0x{}", "0".repeat(64));
    let err = SignerWallet::from_private_key_str(&zero_key, rpc_dyn.clone())
        .err()
        .expect("zero key must fail");
    assert!(err.contains("Expected valid bigint: 0 < bigint < curve.n"), "{err}");
    assert!(!err.contains(&"0".repeat(64)), "error must not echo the secret");

    let mut ltx = LegacyTx {
        chain_id: 56,
        nonce: 1,
        gas_price: U256::from_u64(1),
        gas_limit: U256::from_u64(21000),
        to: "0x1234".to_string(),
        value: U256::ZERO,
        data: Vec::new(),
    };
    assert!(wallet.sign_legacy_tx(&ltx).is_err());
    ltx.to = "0x7e5F4552091A69125d5DfCb7b8C2659029395Bdf".to_string(); // bad EIP-55 checksum
    assert!(wallet.sign_legacy_tx(&ltx).is_err());
    ltx.to = wallet.address(); // valid checksummed address
    assert!(wallet.sign_legacy_tx(&ltx).is_ok());
    assert_eq!(
        wallet.private_key().as_deref(),
        Some(v["keyVectors"][0]["privateKey"].as_str().unwrap())
    );
    assert_eq!(rpc.network_calls(), 0);
}

#[test]
fn prod_trader_factory_builds_fourmeme_flap_pcs_with_real_shared_signer() {
    let v = vectors();
    let tx0 = &v["txVectors"][0];
    let pk = tx0["privateKey"].as_str().expect("pk");
    let expected_addr = tx0["address"].as_str().expect("address");

    let rpc: Arc<dyn ChainRpc> = Arc::new(RecordingRpc::new("0x6000", 5));
    let clock: Arc<dyn LiveClock> = Arc::new(ManualLiveClock::new(0.0));
    let logger = Arc::new(RecordingLiveLogger::new());
    let latency = Arc::new(RecordingLatencySink::new());
    let factory = ProdTraderFactory::new(
        rpc.clone(),
        clock,
        logger,
        latency,
        Arc::new(Secp256k1WalletFactory::new()),
    );

    let mut fourmeme = factory
        .create_with_config(
            "fourmeme",
            Some("https://rpc.example"),
            &json!({"trading": {"maxGasPrice": 10}}),
        )
        .unwrap_or_else(|e| panic!("fourmeme create failed: {e}"));
    fourmeme
        .set_wallet(pk)
        .unwrap_or_else(|e| panic!("fourmeme set_wallet failed: {e}"));
    assert_eq!(fourmeme.wallet_address().as_deref(), Some(expected_addr));
    assert_eq!(fourmeme.wallet_private_key().as_deref(), Some(pk));
    assert_eq!(
        fourmeme.network_rpc_url().as_deref(),
        Some("https://rpc.example")
    );
    assert!(!fourmeme.is_pcs_trader());

    let mut flap = factory
        .create("flap", Some("https://rpc.example"))
        .unwrap_or_else(|e| panic!("flap create failed: {e}"));
    flap.set_wallet(pk)
        .unwrap_or_else(|e| panic!("flap set_wallet failed: {e}"));
    flap.share_signer_from(fourmeme.as_ref())
        .unwrap_or_else(|e| panic!("flap share_signer_from failed: {e}"));
    assert_eq!(flap.wallet_address().as_deref(), Some(expected_addr));
    assert_eq!(flap.wallet_private_key().as_deref(), Some(pk));

    let mut pcs = factory
        .create("pancakeswap-v2", Some("https://rpc.example"))
        .unwrap_or_else(|e| panic!("pcs create failed: {e}"));
    pcs.set_wallet(pk)
        .unwrap_or_else(|e| panic!("pcs set_wallet failed: {e}"));
    pcs.share_signer_from(fourmeme.as_ref())
        .unwrap_or_else(|e| panic!("pcs share_signer_from failed: {e}"));
    assert!(pcs.is_pcs_trader());
    assert_eq!(pcs.wallet_address().as_deref(), Some(expected_addr));
    assert_eq!(pcs.wallet_private_key().as_deref(), Some(pk));

    // Prefetch hook reaches the shared signer's pending-nonce path (fake RPC).
    pcs.prefetch_pending_nonce();
    fourmeme.prefetch_pending_nonce();
    flap.prefetch_pending_nonce();
    // Unknown kind still fails loud.
    let err = match factory.create("gang", None) {
        Err(e) => e,
        Ok(_) => panic!("gang must stay unsupported"),
    };
    assert!(err.contains("不支持的交易器类型: gang"), "{err}");
}

#[test]
fn production_signer_error_messages_match_documented_ethers_parity() {
    // QA N1: all three production-facing key entry points must behave per the
    // documented contract — malformed hex echoes input exactly like ethers
    // v6.16.0 (`new ethers.Wallet` recorded in fixture `errorVectors`);
    // out-of-range and wrong-length errors never echo the key material.
    let v = vectors();
    let errs = v["errorVectors"].as_array().expect("error vectors");
    let case = |id: &str| -> &Value {
        errs.iter()
            .find(|c| c["id"].as_str() == Some(id))
            .unwrap_or_else(|| panic!("missing error vector {id}"))
    };
    let rpc: Arc<dyn ChainRpc> = Arc::new(RecordingRpc::new("0x6000", 0));
    let factory = Secp256k1WalletFactory::new();
    let codec = PureAddressCodec;

    // Malformed hex: factory.create, SignerWallet::from_private_key_str and
    // PureAddressCodec::parse_private_key all echo the input per ethers.
    for id in ["malformed_hex_0x", "malformed_hex_bare", "one_char_bad", "containing_space"] {
        let c = case(id);
        let input = c["input"].as_str().expect("input");
        let ethers_err = c["ethersError"].as_str().expect("ethersError");
        let factory_err = match factory.create(input, rpc.clone()) {
            Err(e) => e,
            Ok(_) => panic!("malformed key accepted by factory: {id}"),
        };
        assert_eq!(factory_err, ethers_err, "factory.create({id})");
        let wallet_err = SignerWallet::from_private_key_str(input, rpc.clone())
            .err()
            .unwrap_or_else(|| panic!("malformed key accepted by wallet: {id}"));
        assert_eq!(wallet_err, ethers_err, "SignerWallet::from_private_key_str({id})");
        let codec_err = codec
            .parse_private_key(input)
            .err()
            .unwrap_or_else(|| panic!("malformed key accepted by codec: {id}"));
        assert_eq!(codec_err, ethers_err, "PureAddressCodec::parse_private_key({id})");
    }

    // Out-of-range keys: fixed curve-order error, no key echo, all 3 paths.
    for id in ["zero", "order_n", "order_plus_1", "all_f"] {
        let c = case(id);
        let input = c["input"].as_str().expect("input");
        let expected = "Expected valid bigint: 0 < bigint < curve.n";
        assert_eq!(c["ethersError"].as_str().expect("ethersError"), expected);
        let factory_err = match factory.create(input, rpc.clone()) {
            Err(e) => e,
            Ok(_) => panic!("invalid key accepted by factory: {id}"),
        };
        assert_eq!(factory_err, expected);
        let wallet_err = SignerWallet::from_private_key_str(input, rpc.clone())
            .err()
            .unwrap_or_else(|| panic!("invalid key accepted by wallet: {id}"));
        assert_eq!(wallet_err, expected);
        let codec_err = codec
            .parse_private_key(input)
            .err()
            .unwrap_or_else(|| panic!("invalid key accepted by codec: {id}"));
        assert_eq!(codec_err, expected);
        let body = input.strip_prefix("0x").unwrap_or(input);
        for err in [&factory_err, &wallet_err, &codec_err] {
            assert!(!err.contains(body), "range error must not echo key: {err}");
        }
    }

    // Wrong-length keys: parse layers reject with the fixed length error
    // (matching BaseTrader's pre-check); none echo the input; direct
    // codec/factory calls take the redacted ethers `invalid private key` path
    // only when the string is 0x-prefixed and wrong length.
    for id in ["short_0x1234", "short_bare", "empty", "only_0x"] {
        let c = case(id);
        let input = c["input"].as_str().expect("input");
        let ethers_err = c["ethersError"].as_str().expect("ethersError");
        assert!(ethers_err.contains("value=\"[REDACTED]\""), "{ethers_err}");
        let factory_err = match factory.create(input, rpc.clone()) {
            Err(e) => e,
            Ok(_) => panic!("short key accepted by factory: {id}"),
        };
        assert_eq!(factory_err, "Invalid private key length", "{id}");
        let wallet_err = SignerWallet::from_private_key_str(input, rpc.clone())
            .err()
            .unwrap_or_else(|| panic!("short key accepted by wallet: {id}"));
        assert_eq!(wallet_err, "Invalid private key length", "{id}");
        let codec_err = codec
            .parse_private_key(input)
            .err()
            .unwrap_or_else(|| panic!("short key accepted by codec: {id}"));
        // Codec/factory length pre-checks fire before ethers validation for all
        // wrong-length inputs (matching BaseTrader).
        assert_eq!(codec_err, "Invalid private key length", "{id}");
        if !input.is_empty() && input != "0x" {
            let body = input.strip_prefix("0x").unwrap_or(input);
            for err in [&factory_err, &wallet_err, &codec_err] {
                assert!(!err.contains(body), "length error must not echo key: {err}");
            }
        }
    }
}

#[test]
fn trader_set_wallet_malformed_key_raw_parity_and_boundary_redaction_n1_r() {
    use richer_engine::r#abstract::live::redact_private_key_echo;
    let bad = format!("0x{}g", "1".repeat(63));
    let rpc = Arc::new(RecordingRpc::new("0x6000", 0));
    let factory = ProdTraderFactory::new(
        rpc,
        Arc::new(ManualLiveClock::new(0.0)),
        Arc::new(RecordingLiveLogger::new()),
        Arc::new(RecordingLatencySink::new()),
        Arc::new(Secp256k1WalletFactory::new()),
    );
    let mut fm = factory
        .create("fourmeme", Some("https://rpc.example"))
        .expect("create fourmeme trader");
    // Trader/BaseTrader layer keeps ethers v6 parity text (echoes malformed
    // input); redaction happens only at the engine/CLI boundary.
    let raw = fm.set_wallet(&bad).unwrap_err();
    assert!(raw.contains(&bad), "trader layer should keep ethers parity echo: {raw}");
    assert!(raw.contains("Failed to set wallet"), "{raw}");
    let safe = redact_private_key_echo(&raw);
    assert!(!safe.contains(&bad), "redacted error leaked key: {safe}");
    assert!(safe.contains("value=\"[REDACTED]\""), "{safe}");
    assert!(safe.contains("invalid BytesLike value"), "{safe}");
    assert!(safe.contains("code=INVALID_ARGUMENT"), "{safe}");
    assert!(safe.contains("Failed to set wallet"), "{safe}");
}
