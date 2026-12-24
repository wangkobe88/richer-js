//! Web crypto seam over the single shared implementation
//! `richer-core::crypto` (no duplicated scrypt/AES). External error contract:
//! missing ENCRYPTION_KEY fails fast and never generates temporary keys (OQ-16).

use std::sync::Arc;

pub use richer_core::crypto::{
    base64_decode, base64_encode, hex_decode_lenient, hex_encode, is_evm_plain_private_key,
    scrypt_n_r_p, scrypt_sync_32, zeroize, CryptoUtils, RandomSource,
};

// ───────────────────────────── Web crypto seam ─────────────────────────────

/// Injected encrypt/decrypt surface for W2 routes (create live wallet).
pub trait CryptoService: Send + Sync {
    fn encrypt(&self, text: &str) -> Result<String, String>;
    fn decrypt(&self, text: &str) -> Result<String, String>;
}

/// Production-style wrapper over `CryptoUtils` driven by `ENCRYPTION_KEY`.
/// Missing key fails fast (OQ-16; no temporary key fallback).
pub struct WebCrypto {
    inner: Option<std::sync::Mutex<CryptoUtils>>,
}

impl WebCrypto {
    pub fn new(key: Option<String>, random: Option<Arc<dyn RandomSource>>) -> Self {
        let inner = match key {
            Some(k) if !k.is_empty() => {
                Some(std::sync::Mutex::new(CryptoUtils::with_key(k, random)))
            }
            _ => None,
        };
        Self { inner }
    }

    pub fn from_env_value(key: Option<&str>, random: Option<Arc<dyn RandomSource>>) -> Self {
        Self::new(key.map(str::to_string), random)
    }

    /// Deterministic salt/iv helper for tests needing exact ciphertext.
    pub fn encrypt_with_salt_iv(&self, text: &str, salt: &[u8], iv: &[u8]) -> Result<String, String> {
        match &self.inner {
            Some(c) => {
                let guard = match c.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                guard.encrypt_with_salt_iv(text, salt, iv)
            }
            None => Err(MISSING_KEY_ERROR.to_string()),
        }
    }
}

pub const MISSING_KEY_ERROR: &str =
    "未设置 ENCRYPTION_KEY，无法加密敏感数据（请在 config/.env 配置固定密钥）";

impl CryptoService for WebCrypto {
    fn encrypt(&self, text: &str) -> Result<String, String> {
        if text.is_empty() {
            return Ok(text.to_string());
        }
        match &self.inner {
            Some(c) => {
                let guard = match c.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                guard.encrypt(text)
            }
            None => Err(MISSING_KEY_ERROR.to_string()),
        }
    }

    fn decrypt(&self, text: &str) -> Result<String, String> {
        match &self.inner {
            Some(c) => {
                let guard = match c.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                guard.decrypt(text)
            }
            None => Err("数据解密失败".to_string()),
        }
    }
}

/// Fixture deterministic byte stream: each call yields `(counter & 0xff)` and
/// increments the shared counter. Mirrors the recorder's `crypto.randomBytes`
/// stub so JS-produced Node ciphertext matches Rust byte-for-byte.
pub struct DeterministicRandom {
    counter: std::sync::Mutex<u64>,
}

impl DeterministicRandom {
    pub fn new() -> Self {
        Self {
            counter: std::sync::Mutex::new(0),
        }
    }
}

impl Default for DeterministicRandom {
    fn default() -> Self {
        Self::new()
    }
}

impl RandomSource for DeterministicRandom {
    fn random_bytes(&self, len: usize) -> Result<Vec<u8>, String> {
        let mut guard = match self.counter.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        let mut out = Vec::with_capacity(len);
        for _ in 0..len {
            out.push((*guard & 0xff) as u8);
            *guard = guard.wrapping_add(1);
        }
        Ok(out)
    }
}

/// OS randomness via `/dev/urandom` (Unix local deployment; no crypto crate).
pub struct OsRandom;

impl RandomSource for OsRandom {
    fn random_bytes(&self, len: usize) -> Result<Vec<u8>, String> {
        use std::io::Read;
        let mut buf = vec![0u8; len];
        let mut file = std::fs::File::open("/dev/urandom")
            .map_err(|e| format!("打开 /dev/urandom 失败: {e}"))?;
        file.read_exact(&mut buf)
            .map_err(|e| format!("读取 /dev/urandom 失败: {e}"))?;
        Ok(buf)
    }
}
