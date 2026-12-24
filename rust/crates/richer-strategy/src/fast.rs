//! Small fast-hash helpers for hot evaluator tables (zero external deps).
//!
//! The default `std::collections::HashMap` SipHash is far too slow for the
//! per-op condition parse-cache / factor-table lookups. Keys here are trusted
//! internal strings/pointers (not attacker-controlled network data), so an
//! FxHash-style multiply-rotate hasher is appropriate.

use std::collections::HashMap;
use std::hash::{BuildHasherDefault, Hasher};

const FX_K: u64 = 0x517c_c1b7_2722_0a95;

/// FxHash-style 64-bit hasher (deterministic, no random seed).
#[derive(Clone, Copy)]
pub struct FastHasher {
    hash: u64,
}

impl Default for FastHasher {
    #[inline]
    fn default() -> Self {
        // Non-zero seed so all-zero keys don't hash to 0.
        Self {
            hash: 0x9e37_79b9_7f4a_7c15,
        }
    }
}

impl FastHasher {
    #[inline(always)]
    fn add(&mut self, word: u64) {
        self.hash = (self.hash.rotate_left(5) ^ word).wrapping_mul(FX_K);
    }
}

impl Hasher for FastHasher {
    #[inline]
    fn finish(&self) -> u64 {
        self.hash
    }

    #[inline]
    fn write(&mut self, bytes: &[u8]) {
        let mut chunks = bytes.chunks_exact(8);
        for c in &mut chunks {
            let v = u64::from_ne_bytes(c.try_into().unwrap());
            self.add(v);
        }
        let rem = chunks.remainder();
        if !rem.is_empty() {
            let mut buf = [0u8; 8];
            buf[..rem.len()].copy_from_slice(rem);
            self.add(u64::from_ne_bytes(buf) ^ (rem.len() as u64));
        }
    }

    #[inline]
    fn write_u8(&mut self, i: u8) {
        self.add(i as u64);
    }

    #[inline]
    fn write_u32(&mut self, i: u32) {
        self.add(i as u64);
    }

    #[inline]
    fn write_u64(&mut self, i: u64) {
        self.add(i);
    }

    #[inline]
    fn write_i64(&mut self, i: i64) {
        self.add(i as u64);
    }

    #[inline]
    fn write_usize(&mut self, i: usize) {
        self.add(i as u64);
    }
}

pub type FastBuild = BuildHasherDefault<FastHasher>;
pub type FastHashMap<K, V> = HashMap<K, V, FastBuild>;

/// Wide non-cryptographic hash for short/medium strings (4 independent lanes
/// over 32-byte chunks, scalar tail, final avalanche). Much faster than a
/// serial 8-byte Fx loop on 100–1000 byte condition expressions.
#[inline]
pub fn fast_hash_bytes(input: &[u8]) -> u64 {
    const P1: u64 = 0x9e37_79b1_85eb_ca87;
    const P2: u64 = 0xc2b2_ae3d_27d4_eb4f;
    const P3: u64 = 0x1656_67b1_9e37_79f9;
    const P4: u64 = 0x94d0_49bb_1331_11eb;
    let len = input.len();
    let mut v1 = 0x243f_6a88_85a3_08d3u64 ^ (len as u64);
    let mut v2 = 0x1319_8a2e_0370_7344u64;
    let mut v3 = 0xa409_3822_299f_31d0u64;
    let mut v4 = 0x082e_fa98_ec4e_6c89u64;
    let mut i = 0usize;
    while i + 32 <= len {
        let a = u64::from_le_bytes(input[i..i + 8].try_into().unwrap());
        let b = u64::from_le_bytes(input[i + 8..i + 16].try_into().unwrap());
        let c = u64::from_le_bytes(input[i + 16..i + 24].try_into().unwrap());
        let d = u64::from_le_bytes(input[i + 24..i + 32].try_into().unwrap());
        v1 = (v1.wrapping_add(a)).wrapping_mul(P1).rotate_left(31);
        v2 = (v2.wrapping_add(b)).wrapping_mul(P2).rotate_left(29);
        v3 = (v3.wrapping_add(c)).wrapping_mul(P3).rotate_left(27);
        v4 = (v4.wrapping_add(d)).wrapping_mul(P4).rotate_left(25);
        i += 32;
    }
    let mut h = v1
        .rotate_left(1)
        ^ v2.rotate_left(7)
        ^ v3.rotate_left(12)
        ^ v4.rotate_left(18);
    while i + 8 <= len {
        let a = u64::from_le_bytes(input[i..i + 8].try_into().unwrap());
        h = (h ^ a).wrapping_mul(P1).rotate_left(27);
        i += 8;
    }
    if i + 4 <= len {
        let a = u32::from_le_bytes(input[i..i + 4].try_into().unwrap()) as u64;
        h = (h ^ a).wrapping_mul(P2).rotate_left(23);
        i += 4;
    }
    if i + 2 <= len {
        let a = u16::from_le_bytes(input[i..i + 2].try_into().unwrap()) as u64;
        h = (h ^ a).wrapping_mul(P3).rotate_left(19);
        i += 2;
    }
    if i < len {
        h = (h ^ input[i] as u64).wrapping_mul(P4).rotate_left(17);
    }
    // Final avalanche (splitmix64-style).
    h ^= h >> 33;
    h = h.wrapping_mul(P2);
    h ^= h >> 29;
    h = h.wrapping_mul(P3);
    h ^ (h >> 32)
}

#[inline]
pub fn fast_hash_str(s: &str) -> u64 {
    fast_hash_bytes(s.as_bytes())
}

const EMPTY_IDX: u32 = u32::MAX;

/// Open-addressed string → value cache (used for the condition parse cache).
/// Stores a precomputed hash per slot and compares keys only on hash match.
pub struct StringCache<V> {
    slots: Vec<(u64, u32)>,
    entries: Vec<(String, V)>,
}

impl<V> Default for StringCache<V> {
    fn default() -> Self {
        Self::new()
    }
}

#[allow(dead_code)]
impl<V> StringCache<V> {
    pub fn new() -> Self {
        Self {
            slots: Vec::new(),
            entries: Vec::new(),
        }
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    #[inline]
    pub fn get_prehashed(&self, key: &str, hash: u64) -> Option<&V> {
        if self.slots.is_empty() {
            return None;
        }
        let mask = self.slots.len() - 1;
        let mut p = (hash as usize) & mask;
        loop {
            let (slot_hash, idx) = unsafe { *self.slots.get_unchecked(p) };
            if idx == EMPTY_IDX {
                return None;
            }
            if slot_hash == hash {
                let (k, v) = unsafe { self.entries.get_unchecked(idx as usize) };
                if k == key {
                    return Some(v);
                }
            }
            p = (p + 1) & mask;
        }
    }

    #[inline]
    pub fn get(&self, key: &str) -> Option<&V> {
        self.get_prehashed(key, fast_hash_str(key))
    }

    pub fn insert(&mut self, key: String, hash: u64, value: V) {
        if self.entries.len() * 2 + 2 > self.slots.len() {
            self.grow();
        }
        let idx = self.entries.len() as u32;
        self.entries.push((key, value));
        self.place_slot(idx, hash);
    }

    fn place_slot(&mut self, idx: u32, hash: u64) {
        let mask = self.slots.len() - 1;
        let mut p = (hash as usize) & mask;
        loop {
            let (_, existing) = unsafe { *self.slots.get_unchecked(p) };
            if existing == EMPTY_IDX {
                unsafe {
                    *self.slots.get_unchecked_mut(p) = (hash, idx);
                }
                return;
            }
            p = (p + 1) & mask;
        }
    }

    #[cold]
    fn grow(&mut self) {
        let target = ((self.entries.len() + 1) * 4).next_power_of_two().max(8);
        let mut slots = vec![(0u64, EMPTY_IDX); target];
        let mask = target - 1;
        for (idx, (k, _)) in self.entries.iter().enumerate() {
            let hash = fast_hash_str(k);
            let mut p = (hash as usize) & mask;
            loop {
                let (_, existing) = unsafe { *slots.get_unchecked(p) };
                if existing == EMPTY_IDX {
                    unsafe {
                        *slots.get_unchecked_mut(p) = (hash, idx as u32);
                    }
                    break;
                }
                p = (p + 1) & mask;
            }
        }
        self.slots = slots;
    }

    pub fn clear(&mut self) {
        self.slots.clear();
        self.entries.clear();
    }

    pub fn iter(&self) -> impl Iterator<Item = (&String, &V)> {
        self.entries.iter().map(|(k, v)| (k, v))
    }
}
