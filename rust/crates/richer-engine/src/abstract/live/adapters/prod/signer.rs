//! Production `WalletFactory` / `Wallet` backed by the pure-Rust secp256k1
//! signer (`traders::signer`). Replaces the old fail-loud
//! `SECP256K1_SIGNER_UNAVAILABLE` placeholder: no external crate, no `unsafe`,
//! no network in signing, deterministic RFC6979 low-S signatures byte-identical
//! to ethers v6 `Wallet.signTransaction` for legacy (type=0) transactions.

use std::sync::Arc;

use crate::r#abstract::live::adapters::{
    ready_pending_nonce, ChainRpc, LegacyTx, PendingNonce, Wallet, WalletFactory,
};
use crate::traders::signer::{
    address_from_private_key, bytes_to_0x_hex, parse_private_key_bytes, parse_private_key_str,
    sign_legacy_tx, LegacyTxData,
};
use crate::traders::util::{get_address, hex_decode};
use richer_core::crypto::zeroize;

fn parse_to_address(to: &str) -> Result<Option<[u8; 20]>, String> {
    if to.is_empty() {
        return Ok(None);
    }
    let normalized = get_address(to)?;
    let body = match normalized.strip_prefix("0x") {
        Some(b) => b,
        None => return Err(format!("invalid to address: {}", to)),
    };
    let bytes = hex_decode(body).map_err(|e| format!("invalid to address: {}", e))?;
    if bytes.len() != 20 {
        return Err("invalid to address length".to_string());
    }
    let mut out = [0u8; 20];
    out.copy_from_slice(&bytes);
    Ok(Some(out))
}

/// Live wallet holding an in-memory 32-byte key (best-effort zeroized on
/// drop) plus its derived EIP-55 address and injected RPC provider.
///
/// Secret-material caveats (QA N8): only `key` is zeroized in `Drop`.
/// `private_key()` materializes a plaintext `0x`-hex `String` (required by the
/// `BaseTrader` / `share_signer_from` contract, matching JS
/// `wallet.privateKey`) and that `String` (and `BaseTrader.wallet_private_key`)
/// is not zeroized. `begin_pending_nonce()` runs `get_nonce("pending")`
/// synchronously inside the trait method and returns an already-ready handle
/// (JS prefetches asynchronously and returns immediately).
pub struct SignerWallet {
    key: [u8; 32],
    address: String,
    provider: Arc<dyn ChainRpc>,
}

impl Drop for SignerWallet {
    fn drop(&mut self) {
        zeroize(&mut self.key);
    }
}

impl SignerWallet {
    pub fn from_secret(secret: [u8; 32], provider: Arc<dyn ChainRpc>) -> Result<Self, String> {
        let key = parse_private_key_bytes(&secret)?;
        let address = address_from_private_key(&key)?;
        Ok(Self {
            key,
            address,
            provider,
        })
    }

    pub fn from_private_key_str(
        private_key: &str,
        provider: Arc<dyn ChainRpc>,
    ) -> Result<Self, String> {
        let key = parse_private_key_str(private_key)?;
        let address = address_from_private_key(&key)?;
        Ok(Self {
            key,
            address,
            provider,
        })
    }

    pub fn provider(&self) -> &Arc<dyn ChainRpc> {
        &self.provider
    }
}

impl Wallet for SignerWallet {
    fn address(&self) -> String {
        self.address.clone()
    }

    fn private_key(&self) -> Option<String> {
        Some(bytes_to_0x_hex(&self.key))
    }

    fn get_nonce(&self, block_tag: &str) -> Result<u64, String> {
        self.provider
            .get_transaction_count(&self.address, block_tag)
            .map_err(|e| e.message)
    }

    fn begin_pending_nonce(&self) -> Arc<dyn PendingNonce> {
        ready_pending_nonce(self.get_nonce("pending"))
    }

    fn sign_legacy_tx(&self, tx: &LegacyTx) -> Result<Vec<u8>, String> {
        let data = LegacyTxData {
            chain_id: tx.chain_id,
            nonce: tx.nonce,
            gas_price: tx.gas_price,
            gas_limit: tx.gas_limit,
            to: parse_to_address(&tx.to)?,
            value: tx.value,
            data: tx.data.clone(),
        };
        let signed = sign_legacy_tx(&self.key, &data)?;
        Ok(signed.raw)
    }
}

/// Pure-Rust production `WalletFactory`: validates the private key, derives the
/// EIP-55 address and returns a `SignerWallet`. Invalid keys fail loud.
///
/// Error-text contract (ethers v6 parity, QA N1): wrong-length keys return
/// `Invalid private key length` / `invalid private key (... value="[REDACTED]")`
/// and out-of-range keys (`0` or `>= n`) return `Expected valid bigint: 0 <
/// bigint < curve.n` — none of these echo the secret. Malformed-hex keys
/// (non-hex characters) return ethers' `invalid BytesLike value (... value=
/// "<input>" ...)` message, which echoes the malformed input exactly as
/// `new ethers.Wallet` does; this error is never produced for a well-formed
/// private key, and callers must not log it.
#[derive(Debug, Default, Clone, Copy)]
pub struct Secp256k1WalletFactory;

impl Secp256k1WalletFactory {
    pub fn new() -> Self {
        Self
    }
}

impl WalletFactory for Secp256k1WalletFactory {
    fn create(
        &self,
        private_key: &str,
        provider: Arc<dyn ChainRpc>,
    ) -> Result<Arc<dyn Wallet>, String> {
        let wallet = SignerWallet::from_private_key_str(private_key, provider)?;
        Ok(Arc::new(wallet))
    }
}
