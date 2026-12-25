//! Pure-Rust secp256k1 / RLP / legacy EIP-155 signing vectors.
//!
//! Vectors in `fixtures/m5_signer_vectors.json` were generated offline with
//! `ethers@6.16.0` (`Wallet.address`, `Wallet.signTransaction`,
//! `Transaction.from(raw)`, `SigningKey.sign`, `encodeRlp`), Node `crypto`
//! SHA-256/HMAC, and an independent BigInt RFC6979 reference for `k`.
//! Private keys are TEST-ONLY and must never be funded.

use serde_json::Value;

use richer_core::crypto::{hmac_sha256, sha256};
use richer_engine::traders::signer::{
    address_from_private_key, address_from_public_key, bytes_to_0x_hex, encode_unsigned_legacy,
    legacy_v, minimal_be_u256, minimal_be_u64, mod_inverse, parse_private_key_bytes,
    parse_private_key_str, public_key_compressed, public_key_uncompressed, recover_address,
    recover_public_key, rfc6979_k, rlp_encode_bytes, rlp_encode_list, rlp_encode_u256,
    rlp_encode_u64, rlp_encode_u128, sign_digest, sign_legacy_tx, transaction_hash, LegacyTxData,
    RlpItem, SecpPoint, SECP256K1_FIELD_MODULUS, SECP256K1_ORDER,
};
use richer_engine::traders::uint::U256;
use richer_engine::traders::util::{hex_decode, hex_encode_lower, keccak256, validate_private_key_hex};
use richer_engine::traders::signer::{field_add, field_inverse, field_mul, field_sub};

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

fn u256_0x(s: &str) -> U256 {
    U256::from_hex_str(s).unwrap_or_else(|e| panic!("bad hex {s}: {e}"))
}

fn hex32(v: &U256) -> String {
    format!("0x{}", hex_encode_lower(&v.to_be_bytes_32()))
}

fn array32(values: &[u8]) -> [u8; 32] {
    let mut out = [0u8; 32];
    assert_eq!(values.len(), 32);
    out.copy_from_slice(values);
    out
}

fn rlp_item_from_json(v: &Value) -> RlpItem {
    match v {
        Value::String(s) => RlpItem::Bytes(bytes_of(s)),
        Value::Array(items) => RlpItem::List(items.iter().map(rlp_item_from_json).collect()),
        _ => panic!("unsupported rlp json"),
    }
}

fn tx_from_json(v: &Value) -> LegacyTxData {
    let to = v["to"].as_str().expect("to string");
    let to_bytes = if to.is_empty() {
        None
    } else {
        let raw = bytes_of(to);
        assert_eq!(raw.len(), 20);
        let mut arr = [0u8; 20];
        arr.copy_from_slice(&raw);
        Some(arr)
    };
    LegacyTxData {
        chain_id: v["chainId"].as_u64().expect("chainId"),
        nonce: v["nonce"].as_u64().expect("nonce"),
        gas_price: u256_dec(v["gasPrice"].as_str().expect("gasPrice")),
        gas_limit: u256_dec(v["gasLimit"].as_str().expect("gasLimit")),
        to: to_bytes,
        value: u256_dec(v["value"].as_str().expect("value")),
        data: bytes_of(v["data"].as_str().expect("data")),
    }
}

#[test]
fn keccak256_matches_ethers_and_known_vectors() {
    let v = vectors();
    let list = v["hashVectors"]["keccak"].as_array().expect("keccak vectors");
    assert!(list.len() >= 8);
    for case in list {
        let input = case["inputUtf8"].as_str().expect("input");
        let expected = case["digest"].as_str().expect("digest");
        let got = keccak256(input.as_bytes());
        assert_eq!(format!("0x{}", hex_encode_lower(&got)), expected, "input={input:?}");
    }
    // Canonical Ethereum vectors (independent of the fixture oracle).
    assert_eq!(
        hex_encode_lower(&keccak256(b"")),
        "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470"
    );
    assert_eq!(
        hex_encode_lower(&keccak256(b"abc")),
        "4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45"
    );
    // Distinct from NIST SHA3-256 padding.
    assert_ne!(
        hex_encode_lower(&keccak256(b"abc")),
        "3a985da74fe225b2045c172d6bd390bd855f086e3e9d525b46bfe24511431532"
    );
}

#[test]
fn sha256_and_hmac_sha256_match_node_vectors() {
    let v = vectors();
    for case in v["hashVectors"]["sha256"].as_array().expect("sha256") {
        let input = case["inputUtf8"].as_str().expect("input");
        let expected = case["digest"].as_str().expect("digest");
        assert_eq!(
            format!("0x{}", hex_encode_lower(&sha256(input.as_bytes()))),
            expected,
            "sha256 input len={}",
            input.len()
        );
        let via_support = richer_engine::support::crypto::sha256(input.as_bytes());
        assert_eq!(via_support, sha256(input.as_bytes()));
    }
    for case in v["hashVectors"]["hmacSha256"].as_array().expect("hmac") {
        let key = case["keyUtf8"].as_str().expect("key");
        let msg = case["msgUtf8"].as_str().expect("msg");
        let got = hmac_sha256(key.as_bytes(), msg.as_bytes());
        assert_eq!(hex_encode_lower(&got), case["digest"].as_str().expect("digest"));
        assert_eq!(richer_engine::support::crypto::hmac_sha256(key.as_bytes(), msg.as_bytes()), got);
    }
    // RFC 4231 test case 1.
    assert_eq!(
        hex_encode_lower(&hmac_sha256(b"Jefe", b"what do ya want for nothing?")),
        "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
    );
}

#[test]
fn private_key_vectors_derive_ethers_addresses_and_public_keys() {
    let v = vectors();
    let list = v["keyVectors"].as_array().expect("key vectors");
    assert!(list.len() >= 8, "key vectors include the leading-zero-address key (N4)");
    // N4: 20-byte address derivation must preserve leading zero bytes and
    // still produce the EIP-55 checksummed form.
    let lz = list
        .iter()
        .find(|k| k["address"].as_str().map(|a| a.starts_with("0x000")).unwrap_or(false))
        .expect("leading-zero-address key vector present");
    assert_eq!(
        lz["address"].as_str().unwrap(),
        "0x0002F330d7D8E33f0462cE2c79AC922dDC903377"
    );
    for case in list {
        let pk = case["privateKey"].as_str().expect("privateKey");
        let key = parse_private_key_str(pk).unwrap();
        assert_eq!(
            address_from_private_key(&key).unwrap(),
            case["address"].as_str().expect("address")
        );
        let uncompressed = public_key_uncompressed(&key).unwrap();
        let compressed = public_key_compressed(&key).unwrap();
        assert_eq!(
            bytes_to_0x_hex(&uncompressed),
            case["publicKeyUncompressed"].as_str().expect("pub")
        );
        assert_eq!(
            bytes_to_0x_hex(&compressed),
            case["publicKeyCompressed"].as_str().expect("pub")
        );
        assert_eq!(uncompressed.len(), 65);
        assert_eq!(uncompressed[0], 0x04);
        assert_eq!(compressed.len(), 33);
        assert!(
            address_from_public_key(&uncompressed).unwrap()
                == case["address"].as_str().expect("address")
        );
        // 64-byte raw X||Y form.
        assert!(address_from_public_key(&uncompressed[1..]).unwrap()
            == case["address"].as_str().expect("address"));
        // 32 raw bytes + bare 64-hex string parse to the same key.
        assert_eq!(parse_private_key_bytes(&bytes_of(pk)).unwrap(), key);
        assert_eq!(
            parse_private_key_str(pk.strip_prefix("0x").expect("0x")).unwrap(),
            key
        );
    }
}

#[test]
fn rlp_encoding_matches_ethers_vectors_and_boundaries() {
    let v = vectors();
    let list = v["rlpVectors"].as_array().expect("rlp vectors");
    assert!(list.len() >= 18);
    for case in list {
        let item = rlp_item_from_json(&case["rlp"]);
        let expected = bytes_of(case["expect"].as_str().expect("expect"));
        assert_eq!(item.encode(), expected, "rlp={}", case["rlp"]);
    }
    // N5: committed fixture covers 3-byte length prefixes (>= 65536 bytes)
    // for both bytes and list payloads, alongside the 55/56 boundary above.
    let has_prefix = |prefix: &str| {
        list.iter()
            .any(|c| c["expect"].as_str().map(|e| e.starts_with(prefix)).unwrap_or(false))
    };
    assert!(has_prefix("0xb9ffff"), "bytes(65535) 2-byte max length prefix");
    assert!(has_prefix("0xba010000"), "bytes(65536) 3-byte length prefix");
    assert!(has_prefix("0xba011170"), "bytes(70000) 3-byte length prefix");
    assert!(has_prefix("0xfa010004"), "list payload 65540 3-byte length prefix");
    // Programmatic boundary assertions (independent of fixture text).
    let b65535 = rlp_encode_bytes(&vec![0xaau8; 65535]);
    assert_eq!(&b65535[..3], &[0xb9, 0xff, 0xff]);
    assert_eq!(b65535.len(), 3 + 65535);
    let b65536 = rlp_encode_bytes(&vec![0xaau8; 65536]);
    assert_eq!(&b65536[..4], &[0xba, 0x01, 0x00, 0x00]);
    assert_eq!(b65536.len(), 4 + 65536);
    let b70000 = rlp_encode_bytes(&vec![0xaau8; 70000]);
    assert_eq!(&b70000[..4], &[0xba, 0x01, 0x11, 0x70]);
    assert_eq!(b70000.len(), 4 + 70000);
    let list_65536 = rlp_encode_list(&[RlpItem::Bytes(vec![0xaau8; 65536])]);
    assert_eq!(&list_65536[..4], &[0xfa, 0x01, 0x00, 0x04]);
    assert_eq!(list_65536.len(), 4 + 65540);
    // Integer minimal big-endian encoding.
    assert_eq!(rlp_encode_u64(0), vec![0x80]);
    assert_eq!(rlp_encode_u64(1), vec![0x01]);
    assert_eq!(rlp_encode_u64(0x7f), vec![0x7f]);
    assert_eq!(rlp_encode_u64(0x80), vec![0x81, 0x80]);
    assert_eq!(rlp_encode_u64(255), vec![0x81, 0xff]);
    assert_eq!(rlp_encode_u64(256), vec![0x82, 0x01, 0x00]);
    assert_eq!(rlp_encode_u64(0x123456), vec![0x83, 0x12, 0x34, 0x56]);
    assert_eq!(rlp_encode_u128(1u128 << 64), vec![0x89, 0x01, 0, 0, 0, 0, 0, 0, 0, 0]);
    assert_eq!(rlp_encode_u256(&U256::ZERO), vec![0x80]);
    assert_eq!(rlp_encode_u256(&U256::from_u64(1)), vec![0x01]);
    assert_eq!(
        rlp_encode_u256(&U256::from_u64(0x1_0000_0000)),
        vec![0x85, 0x01, 0x00, 0x00, 0x00, 0x00]
    );
    assert!(minimal_be_u64(0).is_empty());
    assert!(minimal_be_u256(&U256::ZERO).is_empty());
    assert_eq!(minimal_be_u64(0x0100), vec![0x01, 0x00]);
    // Empty list and nested lists.
    assert_eq!(RlpItem::List(vec![]).encode(), vec![0xc0]);
    assert_eq!(rlp_encode_list(&[RlpItem::Bytes(vec![1]), RlpItem::Bytes(vec![2])]), vec![0xc2, 0x01, 0x02]);
}

#[test]
fn rfc6979_digest_signing_matches_ethers_vectors() {
    let v = vectors();
    let list = v["digestVectors"].as_array().expect("digest vectors");
    assert!(list.len() >= 26);
    // N3: committed fixture must exercise `digest_mod_n` (digest >= n) and
    // the 0 / n-1 boundaries, not only digests below n.
    let digests: Vec<&str> = list
        .iter()
        .map(|c| c["digest"].as_str().expect("digest"))
        .collect();
    let n = SECP256K1_ORDER;
    let one = U256::from_u64(1);
    for (label, value) in [
        ("zero", U256::ZERO),
        ("n_minus_1", n.checked_sub(&one).unwrap()),
        ("n", n),
        ("n_plus_1", n.checked_add(&one).unwrap()),
        ("n_plus_12345", n.checked_add(&U256::from_u64(12345)).unwrap()),
    ] {
        let expected = hex32(&value);
        assert!(digests.contains(&expected.as_str()), "missing digest boundary {label}");
    }
    assert!(
        digests.contains(&format!("0x{}", "f".repeat(64)).as_str()),
        "missing digest 2^256-1 boundary"
    );
    let order_half = SECP256K1_ORDER.div_rem(&U256::from_u64(2)).expect("div").0;
    for case in list {
        let key = parse_private_key_str(case["privateKey"].as_str().expect("pk")).unwrap();
        let digest = array32(&bytes_of(case["digest"].as_str().expect("digest")));
        let k = rfc6979_k(&key, &digest).unwrap();
        assert_eq!(hex32(&k), case["rfc6979K"].as_str().expect("k"));
        let sig = sign_digest(&key, &digest).unwrap();
        assert_eq!(hex32(&sig.r), case["r"].as_str().expect("r"));
        assert_eq!(hex32(&sig.s), case["s"].as_str().expect("s"));
        let y_parity = case["yParity"].as_u64().expect("yParity") as u8;
        assert!(sig.recovery_id < 2, "fixture recovery id should be 0/1");
        assert_eq!(sig.recovery_id, y_parity);
        assert_eq!(legacy_v(0, sig.recovery_id), case["v"].as_u64().expect("v") as u128);
        assert!(sig.s <= order_half, "low-S normalization");
        // ecrecover round trip.
        let addr = recover_address(&digest, &sig).unwrap();
        assert_eq!(addr, case["recoveredAddress"].as_str().expect("recovered"));
        assert_eq!(addr, address_from_private_key(&key).unwrap());
        let pubkey = recover_public_key(&digest, &sig).unwrap();
        assert_eq!(pubkey, public_key_uncompressed(&key).unwrap());
        // A tampered digest must not recover the signer.
        let mut other_digest = digest;
        other_digest[0] ^= 0x01;
        let other = recover_address(&other_digest, &sig).unwrap();
        assert_ne!(other, addr);
    }
}

#[test]
fn legacy_tx_signing_matches_ethers_byte_for_byte() {
    let v = vectors();
    let list = v["txVectors"].as_array().expect("tx vectors");
    assert!(list.len() >= 14);
    assert!(
        list.iter().any(|t| t["to"].as_str() == Some("0x0002f330d7d8e33f0462ce2c79ac922ddc903377")),
        "leading-zero `to` address tx vector present (N4)"
    );
    assert!(
        list.iter().any(|t| {
            t["data"]
                .as_str()
                .map(|d| d.len() == 2 + 2 * 70000)
                .unwrap_or(false)
        }),
        "70000-byte calldata tx vector present (N5)"
    );
    let order_half = SECP256K1_ORDER.div_rem(&U256::from_u64(2)).expect("div").0;
    let mut seen_chain_ids = std::collections::BTreeSet::new();
    let mut seen_contract_creation = false;
    for case in list {
        let chain_id = case["chainId"].as_u64().expect("chainId");
        seen_chain_ids.insert(chain_id);
        let key = parse_private_key_str(case["privateKey"].as_str().expect("pk")).unwrap();
        let tx = tx_from_json(case);
        if tx.to.is_none() {
            seen_contract_creation = true;
        }
        let unsigned = encode_unsigned_legacy(&tx);
        let unsigned_hash = keccak256(&unsigned);
        assert_eq!(
            format!("0x{}", hex_encode_lower(&unsigned_hash)),
            case["unsignedHash"].as_str().expect("unsignedHash"),
            "chainId={chain_id} nonce={}",
            tx.nonce
        );
        let signed = sign_legacy_tx(&key, &tx).unwrap();
        assert_eq!(
            bytes_to_0x_hex(&signed.raw),
            case["raw"].as_str().expect("raw"),
            "chainId={chain_id} nonce={}",
            tx.nonce
        );
        assert_eq!(
            bytes_to_0x_hex(&signed.hash),
            case["hash"].as_str().expect("hash")
        );
        assert_eq!(transaction_hash(&signed.raw), signed.hash);
        assert_eq!(hex32(&signed.signature.r), case["r"].as_str().expect("r"));
        assert_eq!(hex32(&signed.signature.s), case["s"].as_str().expect("s"));
        // ethers' parsed `signature.v` is normalized to 27/28; raw RLP carries
        // the EIP-155 `v = chainId*2 + 35 + parity` when chainId != 0.
        let parsed_v = case["v"].as_u64().expect("v");
        assert!(parsed_v == 27 || parsed_v == 28);
        let expected_parity = (parsed_v - 27) as u8;
        assert_eq!(signed.signature.recovery_id, expected_parity);
        let expected_v = if chain_id == 0 {
            27 + expected_parity as u128
        } else {
            chain_id as u128 * 2 + 35 + expected_parity as u128
        };
        assert_eq!(legacy_v(chain_id, signed.signature.recovery_id), expected_v);
        assert!(signed.signature.s <= order_half);
        let addr = recover_address(&unsigned_hash, &signed.signature).unwrap();
        assert_eq!(addr, case["from"].as_str().expect("from"));
        assert_eq!(addr, case["address"].as_str().expect("address"));
    }
    assert!(seen_chain_ids.contains(&56));
    assert!(seen_chain_ids.contains(&97));
    assert!(seen_chain_ids.contains(&0));
    assert!(seen_contract_creation);
}

#[test]
fn secp256k1_point_arithmetic_and_boundaries() {
    let g = SecpPoint::generator();
    let order = SECP256K1_ORDER;
    let p = SECP256K1_FIELD_MODULUS;
    let one = U256::ONE;
    let two = U256::from_u64(2);

    // Known 2G / 3G coordinates (ethers/Noble reference).
    let g2 = g.double();
    let expected_g2 = SecpPoint::from_coords(
        u256_0x("0xc6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5"),
        u256_0x("0x1ae168fea63dc339a3c58419466ceaeef7f632653266d0e1236431a950cfe52a"),
    )
    .unwrap();
    assert_eq!(g2, expected_g2);
    assert_eq!(g.add(&g), g2);
    assert_eq!(g.mul(&two), g2);
    let expected_g3 = SecpPoint::from_coords(
        u256_0x("0xf9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9"),
        u256_0x("0x388f7b0f632de8140fe337e62a37f3566500a99934c2231b6cb9fd7584b8e672"),
    )
    .unwrap();
    assert_eq!(g.mul(&U256::from_u64(3)), expected_g3);
    assert_eq!(g2.add(&g), expected_g3);
    assert_eq!(g.add(&g2), expected_g3);

    // n*G = infinity; (n-1)*G = -G = (Gx, p - Gy).
    assert_eq!(g.mul(&order), SecpPoint::Infinity);
    let n_minus_1 = order.checked_sub(&one).unwrap();
    let neg_g = g.mul(&n_minus_1);
    let (gx, gy) = match g {
        SecpPoint::Affine { x, y } => (x, y),
        SecpPoint::Infinity => panic!("G is not infinity"),
    };
    let expected_neg_g = SecpPoint::Affine {
        x: gx,
        y: field_sub(&U256::ZERO, &gy),
    };
    assert_eq!(neg_g, expected_neg_g);
    assert_eq!(g.add(&neg_g), SecpPoint::Infinity);
    assert_eq!(SecpPoint::from_coords(gx, gy).unwrap(), g);

    // Invalid coordinates rejected.
    assert!(SecpPoint::from_coords(U256::ZERO, U256::ZERO).is_err());
    assert!(SecpPoint::from_coords(gx, U256::ZERO).is_err());
    assert!(SecpPoint::from_coords(p, gy).is_err());

    // Compressed / uncompressed SEC1 encoding.
    let unc = g.to_uncompressed().unwrap();
    assert_eq!(unc.len(), 65);
    assert_eq!(unc[0], 0x04);
    let comp = g.to_compressed().unwrap();
    assert_eq!(comp.len(), 33);
    assert_eq!(comp[0], 0x02); // Gy is even
    assert_eq!(&comp[1..], &unc[1..33]);
    assert!(SecpPoint::Infinity.to_uncompressed().is_err());
    assert!(SecpPoint::Infinity.to_compressed().is_err());
}

#[test]
fn field_and_scalar_modular_arithmetic_boundaries() {
    let p = SECP256K1_FIELD_MODULUS;
    let n = SECP256K1_ORDER;
    let one = U256::ONE;
    let two = U256::from_u64(2);
    let pm1 = field_sub(&U256::ZERO, &one);
    assert_eq!(field_add(&pm1, &one), U256::ZERO);
    assert_eq!(field_mul(&pm1, &pm1), one);
    assert_eq!(field_sub(&U256::ZERO, &one), pm1);
    assert_eq!(field_add(&p.checked_sub(&one).unwrap(), &one), U256::ZERO);
    assert_eq!(field_mul(&p.checked_sub(&one).unwrap(), &p.checked_sub(&one).unwrap()), one);
    assert_eq!(field_add(&field_sub(&U256::from_u64(12345), &U256::from_u64(999)), &U256::from_u64(999)), U256::from_u64(12345));
    let inv3 = field_inverse(&U256::from_u64(3)).unwrap();
    assert_eq!(field_mul(&inv3, &U256::from_u64(3)), one);
    let inv7 = field_inverse(&U256::from_u64(7)).unwrap();
    assert_eq!(field_mul(&inv7, &U256::from_u64(7)), one);
    assert!(field_inverse(&U256::ZERO).is_none());

    // Binary extended GCD on small odd moduli and curve order.
    assert_eq!(mod_inverse(&U256::from_u64(5), &U256::from_u64(17)), Some(U256::from_u64(7)));
    assert_eq!(mod_inverse(&U256::from_u64(2), &U256::from_u64(17)), Some(U256::from_u64(9)));
    assert!(mod_inverse(&U256::ZERO, &U256::from_u64(17)).is_none());
    assert!(mod_inverse(&U256::from_u64(3), &U256::from_u64(18)).is_none());
    let n_minus_1 = n.checked_sub(&one).unwrap();
    assert_eq!(mod_inverse(&n_minus_1, &n), Some(n_minus_1));
    let inv2 = mod_inverse(&two, &n).unwrap();
    assert_eq!(inv2.checked_mul(&two).unwrap(), n.checked_add(&one).unwrap());
    let half_n = n.div_rem(&two).unwrap().0;
    assert_eq!(half_n.checked_add(&half_n).unwrap().checked_add(&one).unwrap(), n);

    // N2: non-coprime composite moduli must return None promptly (the old
    // binary extended GCD looped forever when u == v > 1, e.g. (3, 9)).
    assert!(mod_inverse(&U256::from_u64(3), &U256::from_u64(9)).is_none());
    assert!(mod_inverse(&U256::from_u64(6), &U256::from_u64(9)).is_none());
    assert!(mod_inverse(&U256::from_u64(9), &U256::from_u64(15)).is_none());
    assert!(mod_inverse(&U256::from_u64(5), &U256::from_u64(10)).is_none());
    assert!(mod_inverse(&U256::from_u64(2), &U256::from_u64(2)).is_none());
    // Coprime composite moduli still invert correctly.
    assert_eq!(mod_inverse(&U256::from_u64(2), &U256::from_u64(9)), Some(U256::from_u64(5)));
    assert_eq!(mod_inverse(&U256::from_u64(4), &U256::from_u64(9)), Some(U256::from_u64(7)));
    // a == m -> 0 -> None; a > m reduces modulo m.
    assert!(mod_inverse(&n, &n).is_none());
    assert_eq!(mod_inverse(&n.checked_add(&one).unwrap(), &n), Some(one));
    // N2-a: odd modulus m == 1 has gcd(a, 1) == 1 but no inverse residue
    // below 1 (`reduced == 0`), so the helper returns None promptly
    // (production callers only pass prime P/N; documented edge).
    assert!(mod_inverse(&U256::from_u64(0), &U256::from_u64(1)).is_none());
    assert!(mod_inverse(&U256::from_u64(1), &U256::from_u64(1)).is_none());
    assert!(mod_inverse(&U256::from_u64(2), &U256::from_u64(1)).is_none());
    assert!(mod_inverse(&U256::ZERO, &U256::ZERO).is_none());
    // 2^256 - 1 is odd composite and divisible by 3: gcd(3, 2^256-1) = 3.
    let max = U256([u64::MAX; 4]);
    assert!(mod_inverse(&U256::from_u64(3), &max).is_none());
    assert_eq!(
        mod_inverse(&two, &max),
        Some(U256([0, 0, 0, 0x8000_0000_0000_0000]))
    );
}

#[test]
fn invalid_keys_and_signatures_fail_loud() {
    let digest = [0x11u8; 32];
    assert!(parse_private_key_str("").is_err());
    assert!(parse_private_key_str("0x11").is_err());
    assert!(parse_private_key_str("0x").is_err());
    assert_eq!(
        parse_private_key_str("0x11").unwrap_err(),
        "Invalid private key length"
    );
    let bad_hex = format!("0x{}", "g".repeat(64));
    assert!(parse_private_key_str(&bad_hex).is_err());
    let zero = format!("0x{}", "0".repeat(64));
    let zero_err = parse_private_key_str(&zero).unwrap_err();
    assert!(zero_err.contains("Expected valid bigint: 0 < bigint < curve.n"), "{zero_err}");
    let order_err = parse_private_key_str(&hex32(&SECP256K1_ORDER)).unwrap_err();
    assert!(order_err.contains("Expected valid bigint: 0 < bigint < curve.n"), "{order_err}");
    let over = SECP256K1_ORDER.checked_add(&U256::ONE).unwrap();
    assert!(parse_private_key_str(&hex32(&over)).is_err());
    assert!(parse_private_key_bytes(&[0u8; 32]).is_err());
    assert!(parse_private_key_bytes(&[1u8; 31]).is_err());
    assert!(public_key_uncompressed(&[0u8; 32]).is_err());
    assert!(address_from_private_key(&[0u8; 32]).is_err());
    assert!(sign_digest(&[0u8; 32], &digest).is_err());
    let order_bytes = SECP256K1_ORDER.to_be_bytes_32();
    assert!(sign_digest(&order_bytes, &digest).is_err());
    let one_key = {
        let mut k = [0u8; 32];
        k[31] = 1;
        k
    };
    let tx = LegacyTxData {
        chain_id: 56,
        nonce: 0,
        gas_price: U256::from_u64(1),
        gas_limit: U256::from_u64(21000),
        to: Some([0x11u8; 20]),
        value: U256::ZERO,
        data: Vec::new(),
    };
    assert!(sign_legacy_tx(&[0u8; 32], &tx).is_err());

    // Tampered signatures / recovery inputs fail loud.
    let sig = sign_digest(&one_key, &digest).unwrap();
    let mut bad = sig;
    bad.r = U256::ZERO;
    assert!(recover_public_key(&digest, &bad).is_err());
    let mut bad = sig;
    bad.s = U256::ZERO;
    assert!(recover_public_key(&digest, &bad).is_err());
    let mut bad = sig;
    bad.r = SECP256K1_ORDER;
    assert!(recover_public_key(&digest, &bad).is_err());
    let mut bad = sig;
    bad.recovery_id = 4;
    assert!(recover_public_key(&digest, &bad).is_err());
    // Invalid public key shapes.
    assert!(address_from_public_key(&[0x04u8; 63]).is_err());
    assert!(address_from_public_key(&[]).is_err());
    let mut wrong_prefix = public_key_uncompressed(&one_key).unwrap();
    wrong_prefix[0] = 0x05;
    assert!(address_from_public_key(&wrong_prefix).is_err());
}

#[test]
fn private_key_error_messages_match_documented_ethers_parity() {
    let v = vectors();
    let errs = v["errorVectors"].as_array().expect("error vectors");
    let case = |id: &str| -> &Value {
        errs.iter()
            .find(|c| c["id"].as_str() == Some(id))
            .unwrap_or_else(|| panic!("missing error vector {id}"))
    };
    assert!(errs.len() >= 12);

    // Malformed-hex keys: documented ethers-parity behavior (QA N1) — both
    // `new ethers.Wallet` and the Rust paths echo the offending input string.
    for id in ["malformed_hex_0x", "malformed_hex_bare", "one_char_bad", "containing_space"] {
        let c = case(id);
        let input = c["input"].as_str().expect("input");
        let ethers_err = c["ethersError"].as_str().expect("ethersError");
        assert_eq!(
            parse_private_key_str(input).unwrap_err(),
            ethers_err,
            "parse_private_key_str({id}) must match ethers v6 text"
        );
        let normalized = if input.starts_with("0x") {
            input.to_string()
        } else {
            format!("0x{}", input)
        };
        assert_eq!(
            validate_private_key_hex(&normalized).unwrap_err(),
            ethers_err,
            "validate_private_key_hex({id}) must match ethers v6 text"
        );
        // The malformed input is echoed by design here (ethers parity).
        assert!(ethers_err.contains(input.strip_prefix("0x").unwrap_or(input)));
    }
    // Direct util call without the 0x prefix also echoes the input (documented;
    // production entry points always normalize to 0x first).
    let bare_bad = "g".repeat(64);
    let direct_err = validate_private_key_hex(&bare_bad).unwrap_err();
    assert!(direct_err.contains(&bare_bad), "{direct_err}");

    // Out-of-range keys: fixed message, never echoes the key material.
    for id in ["zero", "order_n", "order_plus_1", "all_f"] {
        let c = case(id);
        let input = c["input"].as_str().expect("input");
        let ethers_err = c["ethersError"].as_str().expect("ethersError");
        assert_eq!(ethers_err, "Expected valid bigint: 0 < bigint < curve.n");
        let err = parse_private_key_str(input).unwrap_err();
        assert_eq!(err, "Expected valid bigint: 0 < bigint < curve.n");
        assert_eq!(validate_private_key_hex(input).unwrap_err(), err);
        let body = input.strip_prefix("0x").unwrap_or(input);
        assert!(!err.contains(body), "range error must not echo the key: {err}");
    }

    // Wrong-length keys: fixed length error at parse layer, ethers' redacted
    // `invalid private key` text at validate_private_key_hex layer.
    for id in ["short_0x1234", "short_bare", "empty", "only_0x"] {
        let c = case(id);
        let input = c["input"].as_str().expect("input");
        let ethers_err = c["ethersError"].as_str().expect("ethersError");
        assert!(ethers_err.contains("value=\"[REDACTED]\""), "{id}: {ethers_err}");
        assert_eq!(parse_private_key_str(input).unwrap_err(), "Invalid private key length");
        let normalized = if input.starts_with("0x") {
            input.to_string()
        } else {
            format!("0x{}", input)
        };
        let err = validate_private_key_hex(&normalized).unwrap_err();
        assert_eq!(
            err,
            "invalid private key (argument=\"privateKey\", value=\"[REDACTED]\", code=INVALID_ARGUMENT, version=6.16.0)"
        );
        if !input.is_empty() && input != "0x" {
            assert!(!err.contains(input.strip_prefix("0x").unwrap_or(input)));
        }
    }
}
