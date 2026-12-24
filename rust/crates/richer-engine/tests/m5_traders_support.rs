//! M5 support services: CryptoUtils, ExecutorService/routes, manual-trades
//! routes, live-wallets, TelegramNotifier, ExperimentEventService.

#[path = "m5_traders_common/mod.rs"]
mod common;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use common::*;
use richer_engine::r#abstract::live::adapters::{
    EventStore, ExecutorStore, ManualTradeStore, StoreError, TelegramHttp, TelegramHttpResponse,
    TokenDiscoveryStore,
};
use richer_engine::support::crypto::{
    base64_decode, base64_encode, is_evm_plain_private_key, scrypt_sync_32, CryptoUtils,
    RandomSource,
};
use richer_engine::traders::util::{hex_decode, hex_encode_lower};
use richer_engine::support::event::{ExperimentEventService, RecordingEventLogger};
use richer_engine::support::executors::{
    crypto_secret_encryptor, live_wallets, safe_row_keys, ExecutorRoutes, ExecutorService,
    ManualTradeRoutes, SAFE_COLUMNS,
};
use richer_engine::support::telegram::{notify_live_alert, TelegramNotifier};
use richer_engine::r#abstract::live::adapters::{
    RecordingConsole, RecordingLiveLogger,
};
use richer_engine::traits::LogLevel;
use serde_json::{json, Value};

// ───────────────────────────── crypto ─────────────────────────────

struct FixedRandom;
impl RandomSource for FixedRandom {
    fn random_bytes(&self, len: usize) -> Result<Vec<u8>, String> {
        Ok(vec![0xABu8; len])
    }
}

const KEY: &str = "test-encryption-key-1234567890abcdef";
const NEW_VEC: &str = "MDAwMTAyMDMwNDA1MDYwNzA4MDkwYTBiMGMwZDBlMGY6MTAxMTEyMTMxNDE1MTYxNzE4MTkxYTFiMWMxZDFlMWY6ZWEzNDVlNjA2MzdlY2YxZTAzN2FhY2NlZDNkY2EzMjA3ODEyNTM3ZjNkZTc3ZGNlMTZhNzhhYjhlNjkwYjRkMDU3NTJmZmEzMWIzZjEyMTJmOTY4NTI2ODhhNzMwYjE1MDMxMjhmZmE0MTBlZDgzYjUzNjU2NWIxNDBkN2QxNmM3OTNkZTY1ZjM1YjQ1NjhiNmI3NjUxY2JlYjVjNTI5OA==";
const OLD_VEC: &str = "MTAxMTEyMTMxNDE1MTYxNzE4MTkxYTFiMWMxZDFlMWY6MTcxNTAyMzMzYTA3ODg4MzkyZmFiYmZmNWVkYzg4YTI=";
const OLD_PLAIN: &str = "hello-old";
const NEW_PLAIN: &str = "0x1111111111111111111111111111111111111111111111111111111111111111";

#[test]
fn crypto_scrypt_node_vectors() {
    let salt = hex_decode("000102030405060708090a0b0c0d0e0f").unwrap();
    let k1 = scrypt_sync_32(KEY.as_bytes(), &salt);
    assert_eq!(
        hex_encode_lower(&k1),
        "f42f2369654ded78d13a0586717e5bd272295cf86d7257bf7455969af8c7d55b"
    );
    let k2 = scrypt_sync_32(KEY.as_bytes(), b"salt");
    assert_eq!(
        hex_encode_lower(&k2),
        "684987d97c6d9ce49a7f7d09e17f375c3bfdb103411c0c39c8af5eb8b2dba632"
    );
}

#[test]
fn crypto_decrypt_new_old_and_errors() {
    let cu = CryptoUtils::with_key_only(KEY);
    assert_eq!(cu.decrypt(NEW_VEC).unwrap(), NEW_PLAIN);
    assert_eq!(cu.decrypt(OLD_VEC).unwrap(), OLD_PLAIN);
    assert_eq!(cu.decrypt("").unwrap(), "");

    // deterministic encrypt reproduces the exact Node vector
    let salt = hex_decode("000102030405060708090a0b0c0d0e0f").unwrap();
    let iv = hex_decode("101112131415161718191a1b1c1d1e1f").unwrap();
    let enc = cu.encrypt_with_salt_iv(NEW_PLAIN, &salt, &iv).unwrap();
    assert_eq!(enc, NEW_VEC);

    // bad formats: final message always 数据解密失败, inner log preserved
    let bad1 = base64_encode(b"a:b:c:d");
    assert_eq!(cu.decrypt(&bad1).unwrap_err(), "数据解密失败");
    assert!(cu.logs().iter().any(|l| l == "解密失败: 无效的加密数据格式"));
    let bad2 = base64_encode(b"zz:zz:zz");
    assert_eq!(cu.decrypt(&bad2).unwrap_err(), "数据解密失败");
    let _ = cu.take_logs();
    assert!(cu.take_logs().is_empty());

    // missing key: decrypt must fail 数据解密失败 (never temp-key success)
    let no_key = CryptoUtils::without_key(Some(Arc::new(FixedRandom)));
    assert_eq!(no_key.decrypt(NEW_VEC).unwrap_err(), "数据解密失败");
    assert_eq!(no_key.encrypt("x").unwrap_err(), "数据加密失败");

    // env-driven key
    let env = FixedEnv::new(&[("ENCRYPTION_KEY", KEY)]);
    let cu2 = CryptoUtils::from_env(&env, Some(Arc::new(FixedRandom)));
    assert_eq!(cu2.decrypt(NEW_VEC).unwrap(), NEW_PLAIN);
    assert_eq!(cu2.encrypt("").unwrap(), "");

    // encrypt() random path produces decryptable payload
    let random_cu = CryptoUtils::with_key(KEY, Some(Arc::new(FixedRandom)));
    let ct = random_cu.encrypt("private-key").unwrap();
    assert_eq!(random_cu.decrypt(&ct).unwrap(), "private-key");
    assert_eq!(base64_decode(&base64_encode(b"abc")) , b"abc");

    // base64 lenient decode
    assert_eq!(base64_decode("YWJj"), b"abc");
    assert_eq!(base64_decode("YWJj\n"), b"abc");
    assert_eq!(base64_decode("-_"), vec![0xfb]);
}

#[test]
fn crypto_config_and_private_key_sniff() {
    let cu = CryptoUtils::with_key(KEY, Some(Arc::new(FixedRandom)));
    let original = json!({
        "wallet": {"privateKey": "0x1111111111111111111111111111111111111111111111111111111111111111"},
        "name": "x"
    });
    let enc = cu.encrypt_config(&original).unwrap();
    assert_eq!(enc["wallet"]["privateKeyEncrypted"], true);
    assert_ne!(enc["wallet"]["privateKey"], original["wallet"]["privateKey"]);
    let dec = cu.decrypt_config(&enc).unwrap();
    assert_eq!(dec["wallet"]["privateKey"], original["wallet"]["privateKey"]);
    assert!(dec["wallet"].get("privateKeyEncrypted").is_none());
    // non-object config returned as-is
    assert_eq!(cu.encrypt_config(&json!(5)).unwrap(), json!(5));
    assert_eq!(cu.decrypt_config(&json!("s")).unwrap(), json!("s"));
    // wrong key config decryption error message
    let other = CryptoUtils::with_key_only("another-key");
    assert_eq!(
        other.decrypt_config(&enc).unwrap_err(),
        "私钥解密失败，请检查ENCRYPTION_KEY配置"
    );
    assert!(other
        .logs()
        .iter()
        .any(|l| l.starts_with("私钥解密失败: 数据解密失败")));

    // isEvmPlainPrivateKey: lenient 0x + len 66 (O-12 accepted parity)
    assert!(is_evm_plain_private_key(Some(&format!("0x{}", "z".repeat(64)))));
    assert!(is_evm_plain_private_key(Some(&format!("0x{}", "1".repeat(64)))));
    assert!(!is_evm_plain_private_key(Some(&format!("1{}", "1".repeat(64)))));
    assert!(!is_evm_plain_private_key(Some("0x1234")));
    assert!(!is_evm_plain_private_key(None));
    let emoji = format!("0x{}😀", "1".repeat(63));
    assert!(!is_evm_plain_private_key(Some(&emoji)));
}

// ───────────────────────────── fake stores ─────────────────────────────

#[derive(Default)]
struct FakeExecutorStore {
    rows: Mutex<Vec<Value>>,
    live_exps: Mutex<Vec<Value>>,
    wallet_exps: Mutex<Vec<Value>>,
    fail_get: Mutex<Option<StoreError>>,
    fail_insert: Mutex<Option<StoreError>>,
    fail_update: Mutex<Option<StoreError>>,
    deleted: Mutex<Vec<String>>,
    next_id: Mutex<u64>,
}

impl ExecutorStore for FakeExecutorStore {
    fn list_executors(&self) -> Result<Vec<Value>, StoreError> {
        Ok(self.rows.lock().unwrap().clone())
    }
    fn get_executor(&self, id: &str) -> Result<Option<Value>, StoreError> {
        if let Some(e) = self.fail_get.lock().unwrap().clone() {
            return Err(e);
        }
        // simulate PGRST116 via fail_get? simpler find
        Ok(self
            .rows
            .lock()
            .unwrap()
            .iter()
            .find(|r| r.get("id").and_then(|v| v.as_str()) == Some(id))
            .cloned())
    }
    fn insert_executor(&self, row: &Value) -> Result<Value, StoreError> {
        if let Some(e) = self.fail_insert.lock().unwrap().clone() {
            return Err(e);
        }
        let mut id = self.next_id.lock().unwrap();
        *id += 1;
        // emulate select(SAFE_COLUMNS) (no auth_token)
        let inserted = json!({
            "id": format!("exe-{}", *id),
            "name": row["name"],
            "address": row["address"],
            "blockchain": row["blockchain"],
            "reserve_native": row["reserve_native"],
            "created_at": "2026-12-24T00:00:00.000Z",
            "updated_at": "2026-12-24T00:00:00.000Z"
        });
        self.rows.lock().unwrap().push(inserted.clone());
        Ok(inserted)
    }
    fn update_executor(&self, id: &str, patch: &Value) -> Result<Value, StoreError> {
        if let Some(e) = self.fail_update.lock().unwrap().clone() {
            return Err(e);
        }
        let mut rows = self.rows.lock().unwrap();
        let pos = rows
            .iter()
            .position(|r| r.get("id").and_then(|v| v.as_str()) == Some(id));
        match pos {
            None => Err(StoreError::with_code("PGRST116", "no rows")),
            Some(p) => {
                if let (Some(dst), Some(src)) = (rows[p].as_object_mut(), patch.as_object()) {
                    for (k, v) in src {
                        if k != "auth_token" {
                            dst.insert(k.clone(), v.clone());
                        }
                    }
                }
                Ok(rows[p].clone())
            }
        }
    }
    fn delete_executor(&self, id: &str) -> Result<(), StoreError> {
        self.deleted.lock().unwrap().push(id.to_string());
        Ok(())
    }
    fn list_live_experiments(&self) -> Result<Vec<Value>, StoreError> {
        Ok(self.live_exps.lock().unwrap().clone())
    }
    fn list_live_experiments_for_wallets(&self, _limit: usize) -> Result<Vec<Value>, StoreError> {
        Ok(self.wallet_exps.lock().unwrap().clone())
    }
}

#[derive(Default)]
struct FakeManualStore {
    exps: Mutex<HashMap<String, Value>>,
    token_counts: Mutex<HashMap<(String, String), i64>>,
    open_requests: Mutex<Vec<Value>>,
    recent: Mutex<Vec<Value>>,
    inserted: Mutex<Vec<Value>>,
    finalized: Mutex<Vec<(String, Value)>>,
    locks: Mutex<Vec<(String, String, String, bool)>>,
    next_id: Mutex<u64>,
    fail_insert: Mutex<Option<StoreError>>,
}

impl ManualTradeStore for FakeManualStore {
    fn list_open_manual_requests(
        &self,
        _experiment_id: &str,
        _statuses: &[&str],
        _limit: usize,
    ) -> Result<Vec<Value>, StoreError> {
        Ok(self.open_requests.lock().unwrap().clone())
    }
    fn claim_manual_request(&self, _request_id: &str) -> Result<bool, StoreError> {
        Ok(true)
    }
    fn finalize_manual_request(&self, request_id: &str, patch: &Value) -> Result<(), StoreError> {
        self.finalized
            .lock()
            .unwrap()
            .push((request_id.to_string(), patch.clone()));
        Ok(())
    }
    fn expire_or_fail_crashed(
        &self,
        _request_id: &str,
        _from_status: &str,
        _patch: &Value,
    ) -> Result<bool, StoreError> {
        Ok(true)
    }
    fn insert_manual_request(&self, row: &Value) -> Result<Value, StoreError> {
        if let Some(e) = self.fail_insert.lock().unwrap().clone() {
            return Err(e);
        }
        let mut id = self.next_id.lock().unwrap();
        *id += 1;
        self.inserted.lock().unwrap().push(row.clone());
        Ok(json!({
            "id": format!("req-{}", *id),
            "status": "pending",
            "requested_at": "2026-12-24T00:00:00.000Z",
            "cards": row.get("cards").cloned().unwrap_or(Value::Null)
        }))
    }
    fn list_recent_manual_requests(
        &self,
        _experiment_id: &str,
        _limit: usize,
    ) -> Result<Vec<Value>, StoreError> {
        Ok(self.recent.lock().unwrap().clone())
    }
    fn get_experiment(&self, id: &str) -> Result<Option<Value>, StoreError> {
        Ok(self.exps.lock().unwrap().get(id).cloned())
    }
    fn count_experiment_tokens(
        &self,
        experiment_id: &str,
        token_address: &str,
    ) -> Result<i64, StoreError> {
        Ok(self
            .token_counts
            .lock()
            .unwrap()
            .get(&(experiment_id.to_string(), token_address.to_string()))
            .copied()
            .unwrap_or(0))
    }
    fn list_manual_locks(
        &self,
        _experiment_id: &str,
        _column: &str,
    ) -> Result<Vec<String>, StoreError> {
        Ok(Vec::new())
    }
    fn update_manual_lock(
        &self,
        experiment_id: &str,
        token_address: &str,
        column: &str,
        locked: bool,
    ) -> Result<Option<Value>, StoreError> {
        self.locks.lock().unwrap().push((
            experiment_id.to_string(),
            token_address.to_string(),
            column.to_string(),
            locked,
        ));
        let key = if column == "manual_sell_locked" {
            "manual_sell_locked"
        } else {
            "manual_buy_locked"
        };
        Ok(Some(json!({
            "token_address": token_address,
            key: locked
        })))
    }
}

#[test]
fn executor_service_crud_safe_columns_and_errors() {
    let store = Arc::new(FakeExecutorStore::default());
    let clock = Arc::new(richer_engine::r#abstract::live::adapters::ManualLiveClock::new(1_700_000_000_000.0));
    let cu_enc = crypto_secret_encryptor(
        Some(KEY.to_string()),
        Some(Arc::new(FixedRandom)),
    );
    let svc = ExecutorService::new(store.clone(), cu_enc, clock);

    let created = svc
        .create(&json!({
            "name": "main", "address": "0x1111111111111111111111111111111111111111",
            "auth_token": "0x2222222222222222222222222222222222222222222222222222222222222222"
        }))
        .unwrap();
    assert!(created.get("auth_token").is_none());
    assert_eq!(created["reserve_native"], 0.01);
    assert_eq!(SAFE_COLUMNS, "id, name, address, blockchain, reserve_native, created_at, updated_at");
    assert_eq!(safe_row_keys().len(), 7);

    // required error
    let e = svc.create(&json!({"name": "", "address": "a", "auth_token": "b"})).unwrap_err();
    assert_eq!(e.message, "name, address, auth_token 为必填项");
    assert_eq!(e.status, Some(400));

    // PGRST116 → get_by_id null
    *store.fail_get.lock().unwrap() = Some(StoreError::with_code("PGRST116", "no rows"));
    assert!(svc.get_by_id("nope").unwrap().is_none());
    *store.fail_get.lock().unwrap() = None;

    // 23505 → friendly 400
    *store.fail_insert.lock().unwrap() = Some(StoreError::with_code("23505", "dup"));
    let e = svc
        .create(&json!({"name": "a", "address": "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "auth_token": "cipher"}))
        .unwrap_err();
    assert_eq!(e.message, "该地址已存在执行器: 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    assert_eq!(e.status, Some(400));
    *store.fail_insert.lock().unwrap() = None;

    // update: empty patch
    let e = svc.update("exe-1", &json!({"auth_token": ""})).unwrap_err();
    assert_eq!(e.message, "无可更新字段");
    assert_eq!(e.status, Some(400));
    // update: PGRST116 → 404
    *store.fail_update.lock().unwrap() = Some(StoreError::with_code("PGRST116", "no rows"));
    let e = svc.update("missing", &json!({"name": "x"})).unwrap_err();
    assert_eq!(e.message, "执行器不存在: missing");
    assert_eq!(e.status, Some(404));
    // update: 23505 → 400 with address
    *store.fail_update.lock().unwrap() = Some(StoreError::with_code("23505", "dup"));
    let e = svc.update("exe-1", &json!({"address": "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"})).unwrap_err();
    assert_eq!(e.message, "该地址已存在执行器: 0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    *store.fail_update.lock().unwrap() = None;

    // remove with linked live experiment → 400 + linked
    *store.live_exps.lock().unwrap() = vec![json!({
        "id": "exp1", "experiment_name": "live-a",
        "config": {"wallet": {"executorId": "exe-1"}}
    })];
    let e = svc.remove("exe-1").unwrap_err();
    assert_eq!(e.message, "该执行器关联了 1 个 live 实验，请先解除关联（实验: live-a）");
    assert_eq!(e.status, Some(400));
    assert_eq!(e.linked.unwrap()[0]["id"], "exp1");
    // remove unlinked ok
    *store.live_exps.lock().unwrap() = vec![];
    assert!(svc.remove("exe-1").unwrap());
}

#[test]
fn executor_routes_validation_and_live_wallets() {
    let store = Arc::new(FakeExecutorStore::default());
    let clock = Arc::new(richer_engine::r#abstract::live::adapters::ManualLiveClock::new(1_700_000_000_000.0));
    let svc = ExecutorService::new(
        store.clone(),
        crypto_secret_encryptor(Some(KEY.to_string()), None),
        clock,
    );
    let routes = ExecutorRoutes { service: svc };

    let r = routes.post(&json!({"name": "  ", "address": "0x1", "auth_token": "x"}));
    assert_eq!((r.status, r.body["error"].as_str().unwrap()), (400, "name 必填"));
    let r = routes.post(&json!({"name": "n", "address": "0x1", "auth_token": "x"}));
    assert_eq!(r.body["error"], "address 必须是 EVM 地址（0x + 40 hex）");
    let r = routes.post(&json!({"name": "n", "address": "0x1111111111111111111111111111111111111111", "auth_token": ""}));
    assert_eq!(r.body["error"], "auth_token 必填（明文私钥或密文）");
    let r = routes.post(&json!({"name": "n", "address": "0x1111111111111111111111111111111111111111", "auth_token": "x", "reserve_native": -1}));
    assert_eq!(r.body["error"], "reserve_native 必须为非负数（BNB）");
    let r = routes.post(&json!({"name": " main ", "address": "0x1111111111111111111111111111111111111111", "auth_token": "cipher", "reserve_native": "0.5"}));
    assert_eq!(r.status, 201);
    assert_eq!(r.body["data"]["name"], "main");
    assert_eq!(r.body["data"]["reserve_native"], 0.5);

    // PUT narrow validation: no name/auth_token required
    let r = routes.put("exe-1", &json!({}));
    assert_eq!(r.status, 400);
    assert_eq!(r.body["error"], "无可更新字段");
    let r = routes.put("exe-1", &json!({"address": "bad"}));
    assert_eq!(r.body["error"], "address 必须是 EVM 地址（0x + 40 hex）");
    let r = routes.put("exe-1", &json!({"reserve_native": -2}));
    assert_eq!(r.body["error"], "reserve_native 必须为非负数（BNB）");

    // live-wallets dedupe / source / skip executor
    *store.wallet_exps.lock().unwrap() = vec![
        json!({"id": "e1", "experiment_name": "E1", "config": {"wallet": {"address": "0xAAA", "privateKey": "enc"}}}),
        json!({"id": "e2", "experiment_name": "E2", "config": {"wallet": {"address": "0xaaa", "privateKey": "enc"}}}),
        json!({"id": "e3", "config": {"name": "cfg-name", "wallet": {"address": "0xBBB"}}}),
        json!({"id": "e4", "experiment_name": "E4", "config": {"wallet": {"address": "0xCCC", "executorId": "x"}}}),
    ];
    let w = live_wallets(store.as_ref()).unwrap();
    assert_eq!(w.len(), 2);
    assert_eq!(w[0]["experimentId"], "e1");
    assert_eq!(w[0]["source"], "eoa");
    assert_eq!(w[1]["experimentName"], "cfg-name");
    assert_eq!(w[1]["source"], "baw");
    assert!(!serde_json::to_string(&w).unwrap().contains("privateKey"));
}

#[test]
fn manual_trade_routes_validation_and_lock_messages() {
    let store = Arc::new(FakeManualStore::default());
    store.exps.lock().unwrap().insert(
        "exp1".to_string(),
        json!({"id": "exp1", "trading_mode": "live", "status": "running"}),
    );
    store.exps.lock().unwrap().insert(
        "bt".to_string(),
        json!({"id": "bt", "trading_mode": "backtest", "status": "stopped"}),
    );
    store
        .token_counts
        .lock()
        .unwrap()
        .insert(("exp1".to_string(), "0x1111111111111111111111111111111111111111".to_string()), 1);
    let routes = ManualTradeRoutes::new(store.clone());
    let tok = "0x1111111111111111111111111111111111111111";

    let r = routes.post_manual_trade("exp1", &json!({"tokenAddress": "bad", "direction": "buy"}));
    assert_eq!(r.status, 400);
    assert_eq!(r.body["error"], "tokenAddress 必须是 EVM 地址（0x + 40 hex）");
    let r = routes.post_manual_trade("exp1", &json!({"tokenAddress": tok, "direction": "x"}));
    assert_eq!(r.body["error"], "direction 必须是 'buy' 或 'sell'");
    let r = routes.post_manual_trade("exp1", &json!({"tokenAddress": tok, "direction": "buy", "cards": 0}));
    assert_eq!(r.body["error"], "cards 必须是 [1, 1000] 整数（按卡张数）");
    let r = routes.post_manual_trade("exp1", &json!({"tokenAddress": tok, "direction": "buy", "cards": 2, "amountBnb": 0.1}));
    assert_eq!(r.body["error"], "买入 amountBnb 与 cards 二选一（cards=按卡计价，amountBnb=显式金额）");
    let r = routes.post_manual_trade("exp1", &json!({"tokenAddress": tok, "direction": "buy"}));
    assert_eq!(r.body["error"], "买入必填 amountBnb 或 cards（BNB 金额 >0 或按卡张数）");
    let r = routes.post_manual_trade("exp1", &json!({"tokenAddress": tok, "direction": "buy", "amountBnb": 100.1}));
    assert_eq!(r.body["error"], "amountBnb 超过硬上限 100 BNB（手滑防线）");
    let r = routes.post_manual_trade("exp1", &json!({"tokenAddress": tok, "direction": "sell", "cards": 1, "sellPct": 0.5}));
    assert_eq!(r.body["error"], "卖出 sellPct 与 cards 二选一（cards=按卡张数，sellPct=余仓比例）");
    let r = routes.post_manual_trade("exp1", &json!({"tokenAddress": tok, "direction": "sell", "sellPct": 0}));
    assert_eq!(r.body["error"], "sellPct 必须在 (0, 1]（余仓比例）");

    // backtest rejected
    let r = routes.post_manual_trade("bt", &json!({"tokenAddress": tok, "direction": "buy", "amountBnb": 0.1}));
    assert_eq!(r.status, 400);
    assert_eq!(r.body["error"], "手工交易不支持 backtest 实验（当前 backtest）——无实验进程消费者，命令将永久滞留");
    // unknown exp → 404
    let r = routes.post_manual_trade("nope", &json!({"tokenAddress": tok, "direction": "buy", "amountBnb": 0.1}));
    assert_eq!((r.status, r.body["error"].as_str().unwrap()), (404, "实验不存在"));
    // token not in pool
    let r = routes.post_manual_trade("exp1", &json!({"tokenAddress": "0x2222222222222222222222222222222222222222", "direction": "buy", "amountBnb": 0.1}));
    assert_eq!(r.body["error"], "token 不在本实验代币池（引擎未发现过该票），拒绝落命令");

    // success buy with cards: amount_bnb null; warning null when running
    let r = routes.post_manual_trade("exp1", &json!({"tokenAddress": tok, "direction": "buy", "cards": 2}));
    assert_eq!(r.status, 201);
    assert_eq!(r.body["warning"], Value::Null);
    let ins = store.inserted.lock().unwrap().last().cloned().unwrap();
    assert_eq!(ins["amount_bnb"], Value::Null);
    assert_eq!(ins["sell_pct"], Value::Null);
    assert_eq!(ins["cards"], 2);
    // success sell default pct 1
    let r = routes.post_manual_trade("exp1", &json!({"tokenAddress": tok, "direction": "sell"}));
    assert_eq!(r.status, 201);
    let ins = store.inserted.lock().unwrap().last().cloned().unwrap();
    assert_eq!(ins["sell_pct"], 1.0);
    assert_eq!(ins["amount_bnb"], Value::Null);
    // non-running warning
    store.exps.lock().unwrap().insert(
        "stopped".to_string(),
        json!({"id": "stopped", "trading_mode": "virtual", "status": "stopped"}),
    );
    store
        .token_counts
        .lock()
        .unwrap()
        .insert(("stopped".to_string(), tok.to_string()), 1);
    let r = routes.post_manual_trade("stopped", &json!({"tokenAddress": tok, "direction": "buy", "amountBnb": 0.5}));
    assert_eq!(r.body["warning"], "实验当前状态 stopped（非 running）：命令将滞留 pending，实验启动后 10min 内消费或过期");

    // lock messages
    let r = routes.put_manual_sell_lock("exp1", &json!({"tokenAddress": tok, "locked": "yes"}));
    assert_eq!(r.body["error"], "locked 必须是 boolean（true=停止卖出 / false=恢复卖出）");
    let r = routes.put_manual_buy_lock("exp1", &json!({"tokenAddress": tok, "locked": "yes"}));
    assert_eq!(r.body["error"], "locked 必须是 boolean（true=禁止买入 / false=恢复买入）");
    let r = routes.put_manual_sell_lock("exp1", &json!({"tokenAddress": "0x3333333333333333333333333333333333333333", "locked": true}));
    assert_eq!(r.body["error"], "token 不在本实验代币池，拒绝写锁");
    let r = routes.put_manual_buy_lock("exp1", &json!({"tokenAddress": tok, "locked": true}));
    assert_eq!(r.status, 200);
    assert_eq!(r.body["data"]["manual_buy_locked"], true);
}

// ───────────────────────────── telegram / event ─────────────────────────────

struct FakeTelegramHttp {
    responses: Mutex<Vec<Result<TelegramHttpResponse, String>>>,
    requests: Mutex<Vec<(String, Value)>>,
}
impl FakeTelegramHttp {
    fn new(responses: Vec<Result<TelegramHttpResponse, String>>) -> Arc<Self> {
        Arc::new(Self {
            responses: Mutex::new(responses),
            requests: Mutex::new(Vec::new()),
        })
    }
}
impl TelegramHttp for FakeTelegramHttp {
    fn post_json(&self, url: &str, payload: &Value) -> Result<TelegramHttpResponse, String> {
        self.requests.lock().unwrap().push((url.to_string(), payload.clone()));
        let mut q = self.responses.lock().unwrap();
        if q.is_empty() {
            Ok(TelegramHttpResponse {
                status: 200,
                status_text: "OK".into(),
                body: r#"{"ok":true,"result":{"message_id":1}}"#.into(),
            })
        } else {
            q.remove(0)
        }
    }
}

#[derive(Default)]
struct FakeTelegramDb {
    discovery: Mutex<Option<Value>>,
    buys: Mutex<Option<i64>>,
}
impl TokenDiscoveryStore for FakeTelegramDb {
    fn get_token_discovery(
        &self,
        _token_address: &str,
        _experiment_id: &str,
    ) -> Result<Option<Value>, StoreError> {
        Ok(self.discovery.lock().unwrap().clone())
    }
}
impl EventStore for FakeTelegramDb {
    fn insert_experiment_event(&self, _row: &Value) -> Result<(), StoreError> {
        Ok(())
    }
    fn count_buy_signals(
        &self,
        _token_address: &str,
        _experiment_id: &str,
        _created_at: &str,
    ) -> Result<Option<i64>, StoreError> {
        Ok(*self.buys.lock().unwrap())
    }
}

#[test]
fn telegram_notifier_contract() {
    let clock = Arc::new(richer_engine::r#abstract::live::adapters::ManualLiveClock::new(1_700_000_000_000.0));
    let http = FakeTelegramHttp::new(vec![]);
    let console = Arc::new(RecordingConsole::new());
    let env = FixedEnv::new(&[("TELEGRAM_BOT_TOKEN", "TOK"), ("TELEGRAM_CHAT_ID", "CHAT")]);
    // enabled not strictly true → disabled
    let n = TelegramNotifier::new(&json!({"enabled": "true"}), &env, http.clone(), clock.clone(), console.clone());
    assert!(!n.enabled);
    assert_eq!(n.send_message("hi").unwrap(), Value::Null);
    assert!(http.requests.lock().unwrap().is_empty());

    // enabled true + creds
    let n2 = TelegramNotifier::new(&json!({"enabled": true}), &env, http.clone(), clock.clone(), console.clone());
    assert!(n2.enabled);
    assert_eq!(n2.api_url, "https://api.telegram.org/botTOK");
    assert_eq!(n2.web_base_url, "http://localhost:3010");
    assert_eq!(n2.gmgn_base_url, "https://gmgn.ai");
    assert_eq!(n2.send_message("hello").unwrap()["message_id"], 1);
    {
        let reqs = http.requests.lock().unwrap();
        assert_eq!(reqs[0].0, "https://api.telegram.org/botTOK/sendMessage");
        assert_eq!(reqs[0].1["chat_id"], "CHAT");
        assert_eq!(reqs[0].1["text"], "hello");
        assert_eq!(reqs[0].1["parse_mode"], "Markdown");
        assert_eq!(reqs[0].1["disable_web_page_preview"], true);
    }

    // missing creds + enabled true → warn once, disabled, apiUrl placeholder
    let console2 = Arc::new(RecordingConsole::new());
    let empty_env = FixedEnv::new(&[]);
    let n3 = TelegramNotifier::new(&json!({"enabled": true}), &empty_env, http.clone(), clock.clone(), console2.clone());
    assert!(!n3.enabled);
    assert!(n3.warned_no_creds);
    assert_eq!(n3.api_url, "https://api.telegram.org/bot<missing-credentials>");
    assert_eq!(
        console2.entries()[0],
        ("warn".to_string(), "[TelegramNotifier] 已启用通知但缺少 TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID 环境变量——通知静默禁用".to_string())
    );

    // retry backoff: 3 attempts, 2 sleeps 2s / 4s; then success
    let http2 = FakeTelegramHttp::new(vec![
        Err("net1".into()),
        Ok(TelegramHttpResponse { status: 500, status_text: "Internal".into(), body: r#"{"description":"bad"}"#.into() }),
        Ok(TelegramHttpResponse { status: 200, status_text: "OK".into(), body: r#"{"ok":true,"result":7}"#.into() }),
    ]);
    let clock2 = Arc::new(richer_engine::r#abstract::live::adapters::ManualLiveClock::new(1000.0));
    let n4 = TelegramNotifier::new(&json!({"enabled": true}), &env, http2.clone(), clock2.clone(), Arc::new(RecordingConsole::new()));
    assert_eq!(n4.send_with_retry("m", None).unwrap(), json!(7));
    assert_eq!(clock2.sleeps(), vec![2000.0, 4000.0]);
    // error message shape on non-2xx
    let err = n4.send_message("x"); // next response 500? queue exhausted → default ok; use fresh
    let _ = err;
    let http3 = FakeTelegramHttp::new(vec![Ok(TelegramHttpResponse { status: 400, status_text: "Bad Request".into(), body: r#"{"description":"chat not found"}"#.into() })]);
    let n5 = TelegramNotifier::new(&json!({"enabled": true}), &env, http3, clock2.clone(), Arc::new(RecordingConsole::new()));
    assert_eq!(n5.send_message("x").unwrap_err(), "Telegram API error: 400 - chat not found");
    let http4 = FakeTelegramHttp::new(vec![Ok(TelegramHttpResponse { status: 200, status_text: "OK".into(), body: r#"{"ok":false}"#.into() })]);
    let n6 = TelegramNotifier::new(&json!({"enabled": true}), &env, http4, clock2.clone(), Arc::new(RecordingConsole::new()));
    assert_eq!(n6.send_message("x").unwrap_err(), "Telegram API error: Unknown error");

    // utils
    assert_eq!(n2.build_gmgn_url("0xabc", Some("ethereum")), "https://gmgn.ai/eth/token/0xabc");
    assert_eq!(n2.build_gmgn_url("0xabc", None), "https://gmgn.ai/bsc/token/0xabc");
    assert_eq!(n2.build_gmgn_url("0xabc", Some("flap")), "https://gmgn.ai/bsc/token/0xabc");
    assert_eq!(n2.shorten_address("0x1111111111111111111111111111111111111111"), "0x1111...1111");
    assert_eq!(n2.shorten_address("0x1234"), "0x1234");
    assert_eq!(n2.format_number(0.0, 2), "0");
    assert_eq!(n2.format_number(f64::NAN, 2), "N/A");
    assert_eq!(n2.format_number(1_500_000.0, 2), "1.50M");
    assert_eq!(n2.format_number(12.345, 2), "12.35");
    assert_eq!(n2.format_number(0.005, 2), "0.00500000");
    assert_eq!(n2.format_percent(12.34), "+12.3%");
    assert_eq!(n2.format_percent(-1.25), "-1.3%");
    assert_eq!(n2.format_percent(f64::NAN), "N/A");
    assert_eq!(n2.format_date(0.0), "1970-01-01 00:00:00");

    // testConnection: no getMe; success true; disabled also true (sendMessage null)
    let http5 = FakeTelegramHttp::new(vec![]);
    let n7 = TelegramNotifier::new(&json!({"enabled": true}), &env, http5.clone(), clock2.clone(), Arc::new(RecordingConsole::new()));
    assert_eq!(n7.test_connection().unwrap(), true);
    assert_eq!(http5.requests.lock().unwrap()[0].0, "https://api.telegram.org/botTOK/sendMessage");
    let http6 = FakeTelegramHttp::new(vec![Ok(TelegramHttpResponse { status: 500, status_text: "E".into(), body: "{}".into() })]);
    let n8 = TelegramNotifier::new(&json!({"enabled": true}), &env, http6, clock2.clone(), Arc::new(RecordingConsole::new()));
    assert!(n8.test_connection().is_err());

    // _notifyLiveAlert helper: always error log, warn on telegram failure
    let logs = RecordingLiveLogger::new();
    let http_fail = FakeTelegramHttp::new(vec![Err("down".into())]);
    let n_fail = TelegramNotifier::new(&json!({"enabled": true}), &env, http_fail, clock2.clone(), Arc::new(RecordingConsole::new()));
    notify_live_alert(&logs, "exp1", Some(&n_fail), "T", "MSG");
    let entries = logs.entries();
    assert_eq!(entries[0].level, LogLevel::Error);
    assert_eq!(entries[0].module, "LiveAlert");
    assert_eq!(entries[0].message, "T | MSG");
    assert_eq!(entries[1].level, LogLevel::Warn);
    assert_eq!(entries[1].message, "Telegram 推送失败: down");

    // sendSignalNotification no `type` arg; action buy/sell split
    let db = Arc::new(FakeTelegramDb::default());
    *db.discovery.lock().unwrap() = Some(json!({"discovered_at": "2026-12-24T00:00:00Z", "raw_api_data": {"launch_price": 1.0}}));
    *db.buys.lock().unwrap() = Some(3);
    let mut n9 = TelegramNotifier::new(&json!({"enabled": true}), &env, FakeTelegramHttp::new(vec![]), clock2.clone(), Arc::new(RecordingConsole::new()));
    n9.set_db_manager(db.clone());
    let signal = json!({
        "token_address": "0x1111111111111111111111111111111111111111",
        "token_symbol": "TOK", "experiment_id": "exp1", "action": "buy",
        "executed": true, "chain": "bsc", "created_at": "2026-12-24T00:00:00Z",
        "metadata": {"trendFactors": {"fdv": 1234.5, "earlyReturn": 10.0}, "regularFactors": {}}
    });
    let msg = n9.format_buy_signal_message(&signal, &json!({}), None, &json!({}), Some(3));
    assert!(msg.contains("🟢 买入 #3 【✅已执行】 | *TOK* | `0x1111...1111` | BSC"));
    assert!(msg.contains("市值: `1.2K`"));
    assert!(msg.contains("涨幅: `+10.0%`"));
    assert!(msg.contains("❓ 无叙事分析数据"));
    assert!(msg.contains("🔗 [GMGN](https://gmgn.ai/bsc/token/0x1111111111111111111111111111111111111111) | [信号](http://localhost:3010/experiment/exp1/signals"));
    let sell_sig = json!({
        "token_address": "0x1111111111111111111111111111111111111111",
        "token_symbol": "TOK", "experiment_id": "exp1", "action": "sell",
        "executed": false, "chain": "bsc",
        "metadata": {"execution_reason": "reject reason", "cards": "all", "holdDuration": 3_720_000.0, "profitPercent": -5.0,
            "trendFactors": {"fdv": 500}}
    });
    let smsg = n9.format_sell_signal_message(&sell_sig, &json!({}), &json!({}));
    assert!(smsg.contains("🔴 卖出【🚫被拒绝】"));
    assert!(smsg.contains("利润: 📉`-5.0%`"));
    assert!(smsg.contains("持仓: `1时2分`"));
    assert!(smsg.contains("卖出: `全部`"));
    assert!(smsg.contains("🚫 reject reason"));

    // stats message 4 args
    let stats = json!({"tokenCount": 5, "profitCount": 2, "lossCount": 3, "winRate": 40, "totalReturn": 12.5,
        "bnbChange": 0.5, "totalSpent": 1.0, "totalReceived": 1.5, "calculatedAt": "2026-12-24T00:00:00.000Z"});
    let msg = n9.format_stats_message("exp12345678", "", &stats, "live");
    assert!(msg.starts_with("🔴 *实验统计报告*"));
    assert!(msg.contains("📊 *实验 exp12345* (实盘)"));
    assert!(msg.contains("• 胜率: `40.0%`"));
    assert!(msg.contains("• 总收益率: `12.50%`"));
    assert!(msg.contains("[📋 实验页面](http://localhost:3010/experiment/exp12345678)"));
    assert!(msg.contains("🕐 计算时间: `2026-12-24 00:00:00`"));
}

struct FakeEventStore {
    rows: Mutex<Vec<Value>>,
    fail: Mutex<Option<String>>,
    buy_count: Mutex<Option<i64>>,
    counts: Mutex<Vec<(String, String, String)>>,
}
impl EventStore for FakeEventStore {
    fn insert_experiment_event(&self, row: &Value) -> Result<(), StoreError> {
        if let Some(msg) = self.fail.lock().unwrap().clone() {
            return Err(StoreError::new(msg));
        }
        self.rows.lock().unwrap().push(row.clone());
        Ok(())
    }
    fn count_buy_signals(
        &self,
        token_address: &str,
        experiment_id: &str,
        created_at: &str,
    ) -> Result<Option<i64>, StoreError> {
        self.counts.lock().unwrap().push((
            token_address.to_string(),
            experiment_id.to_string(),
            created_at.to_string(),
        ));
        Ok(*self.buy_count.lock().unwrap())
    }
}

#[test]
fn experiment_event_service_contract() {
    let store = Arc::new(FakeEventStore {
        rows: Mutex::new(Vec::new()),
        fail: Mutex::new(None),
        buy_count: Mutex::new(Some(4)),
        counts: Mutex::new(Vec::new()),
    });
    let env = FixedEnv::new(&[]);
    let logger = Arc::new(RecordingEventLogger::new());
    let svc = ExperimentEventService::new(Some(store.clone()), &env, logger.clone());
    let exp_info = json!({"id": "exp1", "name": "Exp One", "mode": "live", "blockchain": "bsc"});

    // buy signal (rejected) with execution reason chain + preBuyCheckResult
    let buy_signal = json!({
        "experiment_id": "exp1", "token_address": "0xabc", "token_symbol": "TOK",
        "action": "buy", "executed": false, "chain": "bsc", "created_at": "2026-12-24T00:00:00Z",
        "metadata": {
            "trendFactors": {"fdv": 10, "earlyReturn": 5},
            "regularFactors": {"fdv": 20},
            "execution_reason": "",
            "preBuyCheckResult": {"reason": "r1", "checkReason": "r2"}
        }
    });
    svc.create_event(&buy_signal, &exp_info);
    let rows = store.rows.lock().unwrap().clone();
    assert_eq!(rows.len(), 1);
    let row = &rows[0];
    let keys: Vec<&str> = row.as_object().unwrap().keys().map(|s| s.as_str()).collect();
    assert_eq!(keys, vec!["experiment_id", "experiment_name", "experiment_mode", "token_address", "token_symbol", "action", "executed", "chain", "summary", "details"]);
    assert_eq!(row["experiment_name"], "Exp One");
    assert_eq!(row["experiment_mode"], "live");
    assert_eq!(row["summary"]["signalIndex"], 4);
    assert_eq!(row["summary"]["marketCap"], 20); // rf.fdv ?? tf.fdv
    assert_eq!(row["summary"]["earlyReturn"], 5);
    assert_eq!(row["details"]["executionReason"], "r1");
    assert_eq!(row["details"]["gmgnUrl"], "https://gmgn.ai/bsc/token/0xabc");
    assert_eq!(row["details"]["signalsUrl"], "http://localhost:3010/experiment/exp1/signals#token=0xabc");
    // returned undefined: no return value (compile-time ())
    let ret: () = svc.create_event(&buy_signal, &exp_info);
    assert_eq!(ret, ());

    // sell signal: sellPrice = tf.currentPrice (no dual key), profit/cards
    let sell_signal = json!({
        "experiment_id": "exp1", "token_address": "0xtok", "token_symbol": "T",
        "action": "sell", "executed": false, "metadata": {
            "execution_reason": "why",
            "cards": "all",
            "trendFactors": {"currentPrice": 2.5, "buyPrice": 1.0, "highestPrice": 3.0,
                "drawdownFromHighest": -16.7, "profitPercent": 150.0, "holdDuration": 60,
                "fdv": 99, "earlyReturn": 7},
            "regularFactors": {}
        }
    });
    svc.create_event(&sell_signal, &json!({"id": "exp1", "mode": "live", "blockchain": "all"}));
    let rows = store.rows.lock().unwrap().clone();
    let srow = &rows[2];
    assert_eq!(srow["chain"], "bsc"); // blockchain all → bsc
    assert_eq!(srow["summary"]["cards"], "all");
    assert_eq!(srow["summary"]["marketCap"], 99);
    assert_eq!(srow["summary"]["profitPercent"], 150.0);
    assert_eq!(srow["details"]["sellPrice"], 2.5);
    assert!(srow["details"].get("currentPrice").is_none());
    assert_eq!(srow["details"]["executionReason"], "why");
    assert_eq!(srow["experiment_name"], Value::Null); // || null

    // executed sell: no executionReason
    let ok_sell = json!({
        "token_address": "0xtok", "action": "sell", "executed": true,
        "metadata": {"trendFactors": {"currentPrice": 2.5}, "execution_reason": "ignored"}
    });
    svc.create_event(&ok_sell, &json!({"id": "e2", "name": "N", "mode": "backtest", "blockchain": "eth"}));
    let rows = store.rows.lock().unwrap().clone();
    let orow = &rows[3];
    assert_eq!(orow["chain"], "eth");
    assert!(orow["details"].get("executionReason").is_none());
    assert_eq!(orow["details"]["signalsUrl"], "http://localhost:3010/experiment/e2/signals#token=0xtok");

    // store failure swallowed + logged 写入事件失败; missing experimentInfo logged 创建事件异常; never throws
    *store.fail.lock().unwrap() = Some("db down".into());
    svc.create_event(&buy_signal, &exp_info);
    svc.create_event(&buy_signal, &Value::Null);
    let entries = logger.entries();
    assert!(entries.iter().any(|(m, msg, err)| m == "EventService" && msg == "写入事件失败" && err == "db down"));
    assert!(entries.iter().any(|(m, msg, _)| m == "EventService" && msg == "创建事件异常"));

    // nullish summaries omitted
    *store.fail.lock().unwrap() = None;
    let minimal = json!({"token_address": "0xmin", "action": "unknown", "chain": "bsc"});
    svc.create_event(&minimal, &json!({"id": "e3", "blockchain": "bsc"}));
    let rows = store.rows.lock().unwrap().clone();
    let mrow = &rows[4];
    assert_eq!(mrow["action"], "unknown");
    assert!(mrow["summary"].as_object().unwrap().is_empty());
    assert!(mrow["details"].get("executionReason").is_none());
}

#[test]
fn telegram_timezone_injection_and_stats_falsy_counts() {
    let env = FixedEnv::new(&[("TELEGRAM_BOT_TOKEN", "TOK"), ("TELEGRAM_CHAT_ID", "CHAT")]);
    let clock = Arc::new(richer_engine::r#abstract::live::adapters::ManualLiveClock::new(0.0));
    let http = FakeTelegramHttp::new(vec![]);
    let console = Arc::new(RecordingConsole::new());
    let base = TelegramNotifier::new(
        &json!({"enabled": true}),
        &env,
        http.clone(),
        clock.clone(),
        console.clone(),
    );
    // Default injection = UTC (host must inject local offset; no OS timezone read).
    assert_eq!(base.format_date(0.0), "1970-01-01 00:00:00");

    // CST +480: epoch and cross-day local date fields (JS Date.getHours local).
    let cst = base.clone().with_timezone_offset_minutes(480);
    assert_eq!(cst.format_date(0.0), "1970-01-01 08:00:00");
    // 2026-12-24T20:00:00Z -> +480 crosses into 2026-12-25 04:00:00.
    let stats = json!({
        "tokenCount": null,
        "profitCount": false,
        "lossCount": "",
        "winRate": 0,
        "totalReturn": null,
        "bnbChange": 0,
        "totalSpent": false,
        "totalReceived": "",
        "calculatedAt": "2026-12-24T20:00:00.000Z"
    });
    let msg = cst.format_stats_message("exp12345678", "", &stats, "live");
    assert!(msg.contains("• 交易代币: `0`个"), "{msg}");
    assert!(msg.contains("• 盈利代币: `0`个"), "{msg}");
    assert!(msg.contains("• 亏损代币: `0`个"), "{msg}");
    assert!(msg.contains("• 胜率: `0.0%`"), "{msg}");
    assert!(msg.contains("• 总收益率: `0.00%`"), "{msg}");
    assert!(msg.contains("• BNB变化: `0.0000`"), "{msg}");
    assert!(msg.contains("• 总花费: `0.0000`"), "{msg}");
    assert!(msg.contains("• 总收入: `0.0000`"), "{msg}");
    assert!(
        msg.contains("🕐 计算时间: `2026-12-25 04:00:00`"),
        "cross-day CST local time missing: {msg}"
    );

    // Config-based injection also supported; negative offset handles UTC-5.
    let est = TelegramNotifier::new(
        &json!({"enabled": true, "timezoneOffsetMinutes": -300}),
        &env,
        http.clone(),
        clock.clone(),
        console.clone(),
    );
    assert_eq!(est.format_date(0.0), "1969-12-31 19:00:00");
    let stats2 = json!({
        "tokenCount": 5, "profitCount": 2, "lossCount": 3,
        "winRate": 40, "totalReturn": 12.5,
        "bnbChange": 0.5, "totalSpent": 1.0, "totalReceived": 1.5,
        "calculatedAt": "2026-12-24T00:00:00.000Z"
    });
    let msg2 = base.format_stats_message("exp1", "demo", &stats2, "virtual");
    assert!(msg2.contains("🕐 计算时间: `2026-12-24 00:00:00`"));
    assert!(msg2.contains("• 交易代币: `5`个"));
    assert_eq!(base.format_date(f64::NAN), "NaN-NaN-NaN NaN:NaN:NaN");
    let bad_time = json!({"tokenCount": 1, "calculatedAt": "not-a-date"});
    let msg3 = base.format_stats_message("exp1", "demo", &bad_time, "live");
    assert!(msg3.contains("🕐 计算时间: `NaN-NaN-NaN NaN:NaN:NaN`"), "{msg3}");
}
