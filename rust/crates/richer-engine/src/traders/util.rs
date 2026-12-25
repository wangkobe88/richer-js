//! Pure EVM utilities: Keccak-256 (Ethereum variant), EIP-55 address checksum,
//! hex helpers and ethers-ish address error messages.

use crate::traders::uint::U256;

const ROUND_CONSTANTS: [u64; 24] = [
    0x0000000000000001, 0x0000000000008082, 0x800000000000808a, 0x8000000080008000,
    0x000000000000808b, 0x0000000080000001, 0x8000000080008081, 0x8000000000008009,
    0x000000000000008a, 0x0000000000000088, 0x0000000080008009, 0x000000008000000a,
    0x000000008000808b, 0x800000000000008b, 0x8000000000008089, 0x8000000000008003,
    0x8000000000008002, 0x8000000000000080, 0x000000000000800a, 0x800000008000000a,
    0x8000000080008081, 0x8000000000008080, 0x0000000080000001, 0x8000000080008008,
];

const ROTATIONS: [u32; 25] = [
    0, 1, 62, 28, 27, // y=0 (x=0..4)
    36, 44, 6, 55, 20, // y=1
    3, 10, 43, 25, 39, // y=2
    41, 45, 15, 21, 8, // y=3
    18, 2, 61, 56, 14, // y=4
];

fn rotl64(v: u64, n: u32) -> u64 {
    if n == 0 {
        v
    } else {
        v.rotate_left(n)
    }
}

fn keccak_f(state: &mut [u64; 25]) {
    for rc in ROUND_CONSTANTS.iter() {
        // theta
        let mut c = [0u64; 5];
        for x in 0..5 {
            c[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
        }
        let mut d = [0u64; 5];
        for x in 0..5 {
            let prev = c[(x + 4) % 5];
            let next = c[(x + 1) % 5];
            d[x] = prev ^ rotl64(next, 1);
        }
        for y in 0..5 {
            for x in 0..5 {
                state[x + 5 * y] ^= d[x];
            }
        }
        // rho + pi
        let mut b = [0u64; 25];
        for y in 0..5 {
            for x in 0..5 {
                let idx = x + 5 * y;
                let v = state[idx];
                let r = ROTATIONS[idx];
                let nx = y;
                let ny = (2 * x + 3 * y) % 5;
                b[nx + 5 * ny] = rotl64(v, r);
            }
        }
        // chi
        for y in 0..5 {
            for x in 0..5 {
                let i = x + 5 * y;
                let b1 = b[(x + 1) % 5 + 5 * y];
                let b2 = b[(x + 2) % 5 + 5 * y];
                state[i] = b[i] ^ ((!b1) & b2);
            }
        }
        // iota
        state[0] ^= *rc;
    }
}

/// Keccak-256 (padding 0x01 ... 0x80; Ethereum / ethers `keccak256`).
pub fn keccak256(data: &[u8]) -> [u8; 32] {
    const RATE: usize = 136;
    let mut state = [0u64; 25];
    let mut offset = 0usize;
    while offset + RATE <= data.len() {
        absorb_block(&mut state, &data[offset..offset + RATE]);
        keccak_f(&mut state);
        offset += RATE;
    }
    let mut block = [0u8; RATE];
    let rem = data.len() - offset;
    for i in 0..rem {
        block[i] = data[offset + i];
    }
    block[rem] ^= 0x01;
    block[RATE - 1] ^= 0x80;
    absorb_block(&mut state, &block);
    keccak_f(&mut state);
    let mut out = [0u8; 32];
    for i in 0..4 {
        let lane = state[i];
        for k in 0..8 {
            out[i * 8 + k] = ((lane >> (8 * k)) & 0xff) as u8;
        }
    }
    out
}

fn absorb_block(state: &mut [u64; 25], block: &[u8]) {
    for i in 0..(block.len() / 8) {
        let mut lane = 0u64;
        for k in 0..8 {
            lane |= (block[i * 8 + k] as u64) << (8 * k);
        }
        state[i] ^= lane;
    }
}

pub fn hex_encode_lower(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{:02x}", b));
    }
    s
}

pub fn hex_encode_0x(bytes: &[u8]) -> String {
    format!("0x{}", hex_encode_lower(bytes))
}

pub fn hex_decode(s: &str) -> Result<Vec<u8>, String> {
    let body = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")).unwrap_or(s);
    if body.len() % 2 != 0 {
        return Err("invalid hex length".to_string());
    }
    let bytes = body.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    let mut i = 0usize;
    while i < bytes.len() {
        let hi = (bytes[i] as char).to_digit(16).ok_or_else(|| "invalid hex".to_string())?;
        let lo = (bytes.get(i + 1).copied().unwrap_or(b'0') as char)
            .to_digit(16)
            .ok_or_else(|| "invalid hex".to_string())?;
        out.push(((hi << 4) | lo) as u8);
        i += 2;
    }
    Ok(out)
}

pub fn is_hex_address(s: &str) -> bool {
    match s.strip_prefix("0x") {
        Some(body) => {
            body.len() == 40 && body.chars().all(|c| c.is_ascii_hexdigit())
        }
        None => false,
    }
}

pub fn lower_address(s: &str) -> String {
    s.to_lowercase()
}

/// EIP-55 checksum address from a lowercase/uppercase 0x-prefixed hex string.
pub fn to_checksum_address(addr: &str) -> String {
    let body = addr
        .strip_prefix("0x")
        .or_else(|| addr.strip_prefix("0X"))
        .unwrap_or(addr)
        .to_lowercase();
    let hash = keccak256(body.as_bytes());
    let mut out = String::from("0x");
    for (i, ch) in body.chars().enumerate() {
        if ch.is_ascii_alphabetic() {
            let nibble = if i % 2 == 0 {
                (hash[i / 2] >> 4) & 0x0f
            } else {
                hash[i / 2] & 0x0f
            };
            if nibble >= 8 {
                out.push(ch.to_ascii_uppercase());
            } else {
                out.push(ch);
            }
        } else {
            out.push(ch);
        }
    }
    out
}

/// `ethers.getAddress` semantics + error messages (ethers v6.16.0): accepts
/// both `0x`-prefixed and bare 40-hex-char addresses; mixed case is validated
/// against its EIP-55 checksum, all-lower/all-upper is checksummed.
pub fn get_address(input: &str) -> Result<String, String> {
    // ethers getAddress accepts lowercase `0x` prefix or a bare 40-hex body;
    // uppercase `0X` is INVALID_ARGUMENT (not stripped).
    let body = input.strip_prefix("0x").unwrap_or(input);
    if body.len() != 40 || !body.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(format!(
            "invalid address (argument=\"address\", value=\"{}\", code=INVALID_ARGUMENT, version=6.16.0)",
            input
        ));
    }
    let has_lower = body.chars().any(|c| c.is_ascii_lowercase());
    let has_upper = body.chars().any(|c| c.is_ascii_uppercase());
    let checksummed = to_checksum_address(body);
    if has_lower && has_upper {
        let expected = checksummed.strip_prefix("0x").unwrap_or(&checksummed);
        if expected == body {
            Ok(checksummed)
        } else {
            // ethers normalizes the error value to 0x-prefixed lowercase body.
            Err(format!(
                "bad address checksum (argument=\"address\", value=\"0x{}\", code=INVALID_ARGUMENT, version=6.16.0)",
                body
            ))
        }
    } else {
        Ok(checksummed)
    }
}

/// `ethers.Wallet` private key validation messages (after BaseTrader prepends
/// 0x and checks length == 66).
///
/// Secret handling (ethers v6.16.0 parity, QA N1):
/// - length errors return `invalid private key (... value="[REDACTED]" ...)`
///   and out-of-range values (`0` or `>= n`) return the fixed
///   `Expected valid bigint: 0 < bigint < curve.n` — neither echoes the key;
/// - malformed hex (non-hex characters, and a missing `0x` prefix on direct
///   calls) returns ethers' `invalid BytesLike value (... value="<input>" ...)`
///   text, which DOES echo the input string. This matches `new ethers.Wallet`
///   for the same input (ethers-parity contract, O-18) and is locked by tests.
///   Callers must not log this error for malformed keys.
pub fn validate_private_key_hex(pk: &str) -> Result<(), String> {
    let body = pk.strip_prefix("0x").unwrap_or(pk);
    if pk.strip_prefix("0x").is_none() {
        return Err(format!(
            "invalid BytesLike value (argument=\"value\", value=\"{}\", code=INVALID_ARGUMENT, version=6.16.0)",
            pk
        ));
    }
    if body.len() != 64 {
        return Err(format!(
            "invalid private key (argument=\"privateKey\", value=\"[REDACTED]\", code=INVALID_ARGUMENT, version=6.16.0)"
        ));
    }
    if !body.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(format!(
            "invalid BytesLike value (argument=\"value\", value=\"{}\", code=INVALID_ARGUMENT, version=6.16.0)",
            pk
        ));
    }
    // 0 and >= curve order are rejected by ethers Wallet (secp256k1 n).
    let n = "fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141";
    let v = U256::from_hex_str(body).map_err(|_| {
        format!(
            "invalid BytesLike value (argument=\"value\", value=\"{}\", code=INVALID_ARGUMENT, version=6.16.0)",
            pk
        )
    })?;
    let order = U256::from_hex_str(n).map_err(|_| "invalid secp256k1 order".to_string())?;
    if v.is_zero() || v >= order {
        return Err("Expected valid bigint: 0 < bigint < curve.n".to_string());
    }
    Ok(())
}

/// Function 4-byte selector from signature string (e.g. `buyTokenAMAP(address,uint256,uint256)`).
pub fn function_selector(signature: &str) -> [u8; 4] {
    let h = keccak256(signature.as_bytes());
    [h[0], h[1], h[2], h[3]]
}

pub fn selector_hex(signature: &str) -> String {
    hex_encode_0x(&function_selector(signature))
}

pub fn short_addr(addr: &str) -> String {
    addr.chars().take(10).collect()
}

pub fn slice_prefix(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}
