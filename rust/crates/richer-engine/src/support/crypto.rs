//! `CryptoUtils` (traders-live §4.10.2) — thin M5 wrapper over the single
//! shared implementation in `richer-core::crypto` (scrypt N=16384/r=8/p=1 +
//! AES-256-CBC, new/old formats, zeroize, `数据解密失败`/`数据加密失败`).
//! Only `from_env` (engine `EnvConfig` trait) lives here.

use std::sync::Arc;

use serde_json::Value;

use crate::traits::EnvConfig;

pub use richer_core::crypto::{
    base64_decode, base64_encode, hex_decode_lenient, hex_encode, hmac_sha256,
    is_evm_plain_private_key, scrypt_n_r_p, scrypt_sync_32, sha256, zeroize, RandomSource,
};

pub struct CryptoUtils {
    inner: richer_core::crypto::CryptoUtils,
}

impl CryptoUtils {
    pub fn with_key(key: impl Into<String>, random: Option<Arc<dyn RandomSource>>) -> Self {
        Self {
            inner: richer_core::crypto::CryptoUtils::with_key(key, random),
        }
    }

    pub fn with_key_only(key: impl Into<String>) -> Self {
        Self {
            inner: richer_core::crypto::CryptoUtils::with_key_only(key),
        }
    }

    pub fn without_key(random: Option<Arc<dyn RandomSource>>) -> Self {
        Self {
            inner: richer_core::crypto::CryptoUtils::without_key(random),
        }
    }

    /// Contract: read ENCRYPTION_KEY from injected env; missing key → decrypt
    /// always fails `数据解密失败` (never silently generate temp keys).
    pub fn from_env(env: &dyn EnvConfig, random: Option<Arc<dyn RandomSource>>) -> Self {
        let key = env.get_env("ENCRYPTION_KEY").filter(|s| !s.is_empty());
        match key {
            Some(k) => Self::with_key(k, random),
            None => Self::without_key(random),
        }
    }

    pub fn has_key(&self) -> bool {
        self.inner.has_key()
    }

    pub fn logs(&self) -> Vec<String> {
        self.inner.logs()
    }

    pub fn take_logs(&self) -> Vec<String> {
        self.inner.take_logs()
    }

    pub fn encrypt_with_salt_iv(
        &self,
        text: &str,
        salt: &[u8],
        iv: &[u8],
    ) -> Result<String, String> {
        self.inner.encrypt_with_salt_iv(text, salt, iv)
    }

    pub fn encrypt(&self, text: &str) -> Result<String, String> {
        self.inner.encrypt(text)
    }

    pub fn decrypt(&self, encrypted_text: &str) -> Result<String, String> {
        self.inner.decrypt(encrypted_text)
    }

    pub fn encrypt_config(&self, config: &Value) -> Result<Value, String> {
        self.inner.encrypt_config(config)
    }

    pub fn decrypt_config(&self, config: &Value) -> Result<Value, String> {
        self.inner.decrypt_config(config)
    }
}

impl crate::traits::WalletDecryptor for CryptoUtils {
    fn decrypt(&self, ciphertext: &str) -> Result<String, String> {
        CryptoUtils::decrypt(self, ciphertext)
    }
}
