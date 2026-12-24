//! Pure-Rust gzip (RFC1952) + DEFLATE (RFC1951) codec.
//!
//! The offline registry has no `flate2`, so this module provides:
//! - streaming inflate (`GzipReader`): stored / fixed Huffman / dynamic Huffman,
//!   a 32KB sliding history ring, overlapping copies, incremental CRC32 + ISIZE,
//!   strict rejection of truncated/corrupt/extra deflate bytes (never panic)
//! - streaming deflate (`GzipWriter`): chunked LZ77 (fixed 32KB `prev` ring,
//!   bounded memory) + fixed Huffman; output staged and flushed at
//!   `DRAIN_THRESHOLD_BYTES`; compressed bytes need not match Node zlib per spec
//!   TC-OQ-1 — decompressed payload is byte-exact
//!
//! Header written matches Node's `1f8b0800000000000013`.

use std::io::{Cursor, Read, Write};

const CRC_TABLE: [u32; 256] = make_crc_table();

const fn make_crc_table() -> [u32; 256] {
    let mut table = [0u32; 256];
    let mut i = 0;
    while i < 256 {
        let mut c = i as u32;
        let mut k = 0;
        while k < 8 {
            c = if c & 1 != 0 {
                0xEDB88320 ^ (c >> 1)
            } else {
                c >> 1
            };
            k += 1;
        }
        table[i] = c;
        i += 1;
    }
    table
}

pub fn crc32(data: &[u8]) -> u32 {
    let mut c = 0xFFFF_FFFFu32;
    for &b in data {
        c = CRC_TABLE[((c ^ b as u32) & 0xFF) as usize] ^ (c >> 8);
    }
    c ^ 0xFFFF_FFFF
}

fn crc_update(crc: u32, b: u8) -> u32 {
    CRC_TABLE[((crc ^ b as u32) & 0xFF) as usize] ^ (crc >> 8)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GzipError(pub String);

impl std::fmt::Display for GzipError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for GzipError {}

#[derive(Clone)]
struct Huffman {
    table: Vec<(u16, u8)>, // (symbol, code_len); code_len=0 invalid
    max_bits: u8,
}

fn reverse_bits(mut code: u32, len: u8) -> u32 {
    let mut r = 0u32;
    for _ in 0..len {
        r = (r << 1) | (code & 1);
        code >>= 1;
    }
    r
}

impl Huffman {
    fn build(lengths: &[u8]) -> Result<Huffman, GzipError> {
        let max_bits = lengths.iter().copied().max().unwrap_or(0);
        if max_bits == 0 || max_bits > 15 {
            return Err(GzipError("deflate: invalid Huffman code lengths".into()));
        }
        let mut bl_count = [0u32; 16];
        for &l in lengths {
            if l > 0 {
                bl_count[l as usize] += 1;
            }
        }
        // Check over-subscription (Kraft inequality).
        let mut left: i64 = 1;
        for bits in 1..=15usize {
            left <<= 1;
            left -= bl_count[bits] as i64;
            if left < 0 {
                return Err(GzipError("deflate: over-subscribed Huffman tree".into()));
            }
        }
        let mut next_code = [0u32; 16];
        let mut code = 0u32;
        for bits in 1..=15usize {
            code = (code + bl_count[bits - 1]) << 1;
            next_code[bits] = code;
        }
        let size = 1usize << max_bits;
        let mut table = vec![(0u16, 0u8); size];
        for (sym, &len) in lengths.iter().enumerate() {
            if len == 0 {
                continue;
            }
            let c = next_code[len as usize];
            next_code[len as usize] += 1;
            let rev = reverse_bits(c, len) as usize;
            let step = 1usize << len;
            let mut idx = rev;
            while idx < size {
                table[idx] = (sym as u16, len);
                idx += step;
            }
        }
        Ok(Huffman { table, max_bits })
    }
}

fn fixed_lit_lengths() -> Vec<u8> {
    let mut l = vec![0u8; 288];
    for i in 0..=143 {
        l[i] = 8;
    }
    for i in 144..=255 {
        l[i] = 9;
    }
    for i in 256..=279 {
        l[i] = 7;
    }
    for i in 280..=287 {
        l[i] = 8;
    }
    l
}

const LEN_BASE: [u16; 29] = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
    163, 195, 227, 258,
];
const LEN_EXTRA: [u8; 29] = [
    0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DIST_BASE: [u16; 30] = [
    1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537,
    2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA: [u8; 30] = [
    0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13,
    13,
];

const DEFLATE_HISTORY_BYTES: usize = 32 * 1024;
const STREAM_OUTPUT_CHUNK: usize = 64 * 1024;
const GZIP_READ_INPUT_CHUNK: usize = 8 * 1024;

// ── Streaming inflate ──

enum DecodeStage {
    BlockHeader,
    Stored {
        remaining: usize,
        final_block: bool,
    },
    Huffman {
        final_block: bool,
        lit: Huffman,
        dist: Huffman,
    },
    Done,
}

/// Streaming RFC1952 gzip decoder (one member). Reads compressed bytes
/// incrementally; optional trailing bytes after the trailer are ignored like
/// Node `zlib.gunzipSync` (extra bytes *before* the trailer corrupt the
/// trailer checks and are rejected).
pub struct GzipReader<R: Read> {
    reader: R,
    in_buf: [u8; GZIP_READ_INPUT_CHUNK],
    in_pos: usize,
    in_len: usize,
    bit_buf: u64,
    bit_count: u32,
    stage: DecodeStage,
    pending: Vec<u8>,
    pending_pos: usize,
    history: Vec<u8>,
    hist_pos: usize,
    hist_len: usize,
    crc: u32,
    total: u64,
    done: bool,
}

impl<R: Read> GzipReader<R> {
    pub fn new(reader: R) -> Result<Self, GzipError> {
        let mut r = Self {
            reader,
            in_buf: [0u8; GZIP_READ_INPUT_CHUNK],
            in_pos: 0,
            in_len: 0,
            bit_buf: 0,
            bit_count: 0,
            stage: DecodeStage::BlockHeader,
            pending: Vec::new(),
            pending_pos: 0,
            history: vec![0u8; DEFLATE_HISTORY_BYTES],
            hist_pos: 0,
            hist_len: 0,
            crc: 0xFFFF_FFFF,
            total: 0,
            done: false,
        };
        r.parse_header()?;
        Ok(r)
    }

    fn raw_byte(&mut self) -> Result<Option<u8>, GzipError> {
        if self.in_pos >= self.in_len {
            let n = self
                .reader
                .read(&mut self.in_buf)
                .map_err(|e| GzipError(format!("gzip: read failed: {}", e)))?;
            self.in_pos = 0;
            self.in_len = n;
            if n == 0 {
                return Ok(None);
            }
        }
        let b = self.in_buf[self.in_pos];
        self.in_pos += 1;
        Ok(Some(b))
    }

    fn parse_header(&mut self) -> Result<(), GzipError> {
        let mut head = [0u8; 10];
        for slot in head.iter_mut() {
            match self.raw_byte()? {
                Some(b) => *slot = b,
                None => return Err(GzipError("gzip: stream too short".into())),
            }
        }
        if head[0] != 0x1f || head[1] != 0x8b {
            return Err(GzipError("gzip: invalid magic".into()));
        }
        if head[2] != 8 {
            return Err(GzipError("gzip: unsupported compression method".into()));
        }
        let flg = head[3];
        if flg & 0x04 != 0 {
            let lo = self
                .raw_byte()?
                .ok_or_else(|| GzipError("gzip: truncated FEXTRA".into()))?;
            let hi = self
                .raw_byte()?
                .ok_or_else(|| GzipError("gzip: truncated FEXTRA".into()))?;
            let xlen = u16::from_le_bytes([lo, hi]) as usize;
            for _ in 0..xlen {
                if self.raw_byte()?.is_none() {
                    return Err(GzipError("gzip: truncated FEXTRA".into()));
                }
            }
        }
        if flg & 0x08 != 0 {
            self.skip_cstr("FNAME")?;
        }
        if flg & 0x10 != 0 {
            self.skip_cstr("FCOMMENT")?;
        }
        if flg & 0x02 != 0 {
            for _ in 0..2 {
                if self.raw_byte()?.is_none() {
                    return Err(GzipError("gzip: truncated header".into()));
                }
            }
        }
        Ok(())
    }

    fn skip_cstr(&mut self, name: &str) -> Result<(), GzipError> {
        loop {
            match self.raw_byte()? {
                Some(0) => return Ok(()),
                Some(_) => {}
                None => return Err(GzipError(format!("gzip: unterminated {}", name))),
            }
        }
    }

    fn fill_bits(&mut self, n: u32) -> Result<(), GzipError> {
        while self.bit_count < n {
            match self.raw_byte()? {
                Some(b) => {
                    self.bit_buf |= (b as u64) << self.bit_count;
                    self.bit_count += 8;
                }
                None => break,
            }
        }
        Ok(())
    }

    fn read_bits(&mut self, n: u32) -> Result<u32, GzipError> {
        if n == 0 {
            return Ok(0);
        }
        self.fill_bits(n)?;
        if self.bit_count < n {
            return Err(GzipError("deflate: unexpected end of stream".into()));
        }
        let v = (self.bit_buf & ((1u64 << n) - 1)) as u32;
        self.bit_buf >>= n;
        self.bit_count -= n;
        Ok(v)
    }

    fn align_byte(&mut self) {
        let drop = self.bit_count % 8;
        self.bit_buf >>= drop;
        self.bit_count -= drop;
    }

    fn take_aligned_byte(&mut self) -> Result<Option<u8>, GzipError> {
        if self.bit_count >= 8 {
            let v = (self.bit_buf & 0xFF) as u8;
            self.bit_buf >>= 8;
            self.bit_count -= 8;
            return Ok(Some(v));
        }
        if self.bit_count == 0 {
            return self.raw_byte();
        }
        self.fill_bits(8)?;
        if self.bit_count >= 8 {
            let v = (self.bit_buf & 0xFF) as u8;
            self.bit_buf >>= 8;
            self.bit_count -= 8;
            Ok(Some(v))
        } else {
            Ok(None)
        }
    }

    fn decode_huff(&mut self, h: &Huffman) -> Result<u16, GzipError> {
        let need = h.max_bits as u32;
        self.fill_bits(need)?;
        let avail = self.bit_count.min(need);
        let idx = (self.bit_buf & ((1u64 << need.min(64)) - 1)) as usize;
        let (sym, len) = h.table[idx];
        if len == 0 || len as u32 > avail {
            return Err(GzipError("deflate: invalid Huffman code".into()));
        }
        self.bit_buf >>= len;
        self.bit_count -= len as u32;
        Ok(sym)
    }

    fn emit_byte(&mut self, b: u8) {
        self.pending.push(b);
        self.history[self.hist_pos] = b;
        self.hist_pos = (self.hist_pos + 1) % DEFLATE_HISTORY_BYTES;
        if self.hist_len < DEFLATE_HISTORY_BYTES {
            self.hist_len += 1;
        }
        self.crc = crc_update(self.crc, b);
        self.total += 1;
    }

    fn copy_match(&mut self, distance: usize, len: usize) -> Result<(), GzipError> {
        if distance == 0 || distance > self.hist_len {
            return Err(GzipError("deflate: distance exceeds window".into()));
        }
        let mut src = (self.hist_pos + DEFLATE_HISTORY_BYTES - distance) % DEFLATE_HISTORY_BYTES;
        for _ in 0..len {
            let b = self.history[src];
            src = (src + 1) % DEFLATE_HISTORY_BYTES;
            self.emit_byte(b);
        }
        Ok(())
    }

    fn read_dynamic_tables(&mut self) -> Result<(Huffman, Huffman), GzipError> {
        let hlit = self.read_bits(5)? as usize + 257;
        let hdist = self.read_bits(5)? as usize + 1;
        let hclen = self.read_bits(4)? as usize + 4;
        const ORDER: [usize; 19] = [
            16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
        ];
        let mut cl_lens = [0u8; 19];
        for i in 0..hclen {
            cl_lens[ORDER[i]] = self.read_bits(3)? as u8;
        }
        let cl_huff = Huffman::build(&cl_lens)?;
        let total = hlit + hdist;
        if total > 286 + 30 {
            return Err(GzipError("deflate: invalid HLIT/HDIST".into()));
        }
        let mut lens: Vec<u8> = Vec::with_capacity(total);
        while lens.len() < total {
            let sym = self.decode_huff(&cl_huff)?;
            match sym {
                0..=15 => lens.push(sym as u8),
                16 => {
                    if lens.is_empty() {
                        return Err(GzipError("deflate: repeat with no previous length".into()));
                    }
                    let prev = *lens.last().unwrap_or(&0);
                    let rep = self.read_bits(2)? as usize + 3;
                    for _ in 0..rep {
                        if lens.len() < total {
                            lens.push(prev);
                        } else {
                            return Err(GzipError("deflate: code length overrun".into()));
                        }
                    }
                }
                17 => {
                    let rep = self.read_bits(3)? as usize + 3;
                    for _ in 0..rep {
                        if lens.len() < total {
                            lens.push(0);
                        } else {
                            return Err(GzipError("deflate: code length overrun".into()));
                        }
                    }
                }
                18 => {
                    let rep = self.read_bits(7)? as usize + 11;
                    for _ in 0..rep {
                        if lens.len() < total {
                            lens.push(0);
                        } else {
                            return Err(GzipError("deflate: code length overrun".into()));
                        }
                    }
                }
                _ => return Err(GzipError("deflate: invalid code length symbol".into())),
            }
        }
        let lit_lens = &lens[..hlit];
        let dist_lens = &lens[hlit..];
        if lit_lens.len() <= 256 {
            return Err(GzipError("deflate: missing end-of-block code".into()));
        }
        if lit_lens[256] == 0 {
            return Err(GzipError("deflate: end-of-block code length 0".into()));
        }
        let lit = Huffman::build(lit_lens)?;
        // A distance tree with all zero lengths is legal when no distance codes
        // are used; keep an empty table so decoding errors only if a distance appears.
        let dist = if dist_lens.iter().all(|&x| x == 0) {
            Huffman {
                table: Vec::new(),
                max_bits: 0,
            }
        } else {
            Huffman::build(dist_lens)?
        };
        Ok((lit, dist))
    }

    fn finish_deflate(&mut self) -> Result<(), GzipError> {
        // Align to next byte boundary. Remaining padding bits in the last
        // deflate byte are ignored (Node accepts non-zero padding).
        let drop = self.bit_count % 8;
        if drop > 0 {
            self.bit_buf >>= drop;
            self.bit_count -= drop;
        }
        let mut trailer = [0u8; 8];
        for slot in trailer.iter_mut() {
            match self.take_aligned_byte()? {
                Some(b) => *slot = b,
                None => return Err(GzipError("gzip: stream too short".into())),
            }
        }
        let crc_expected = u32::from_le_bytes([trailer[0], trailer[1], trailer[2], trailer[3]]);
        let isize_expected = u32::from_le_bytes([trailer[4], trailer[5], trailer[6], trailer[7]]);
        let crc_actual = self.crc ^ 0xFFFF_FFFF;
        if crc_actual != crc_expected {
            return Err(GzipError(format!(
                "gzip: CRC mismatch (expected {:08x}, got {:08x})",
                crc_expected, crc_actual
            )));
        }
        let isize_actual = (self.total & 0xFFFF_FFFF) as u32;
        if isize_actual != isize_expected {
            return Err(GzipError(format!(
                "gzip: ISIZE mismatch (expected {}, got {})",
                isize_expected, isize_actual
            )));
        }
        // Extra bytes after the trailer (if any were prefetched or remain in the
        // reader) are ignored, matching Node zlib.gunzipSync.
        self.stage = DecodeStage::Done;
        self.done = true;
        Ok(())
    }

    fn produce(&mut self) -> Result<(), GzipError> {
        if self.done {
            return Ok(());
        }
        let stage = std::mem::replace(&mut self.stage, DecodeStage::Done);
        match stage {
            DecodeStage::Done => {
                self.done = true;
                Ok(())
            }
            DecodeStage::BlockHeader => {
                let bfinal = self.read_bits(1)?;
                let btype = self.read_bits(2)?;
                match btype {
                    0 => {
                        self.align_byte();
                        let len = self.read_bits(8)? as u16
                            | ((self.read_bits(8)? as u16) << 8);
                        let nlen = self.read_bits(8)? as u16
                            | ((self.read_bits(8)? as u16) << 8);
                        if len != !nlen {
                            return Err(GzipError(
                                "deflate: stored block LEN/NLEN mismatch".into(),
                            ));
                        }
                        self.stage = DecodeStage::Stored {
                            remaining: len as usize,
                            final_block: bfinal == 1,
                        };
                        Ok(())
                    }
                    1 => {
                        let lit = Huffman::build(&fixed_lit_lengths())?;
                        let dist = Huffman::build(&[5u8; 32])?;
                        self.stage = DecodeStage::Huffman {
                            final_block: bfinal == 1,
                            lit,
                            dist,
                        };
                        Ok(())
                    }
                    2 => {
                        let (lit, dist) = self.read_dynamic_tables()?;
                        self.stage = DecodeStage::Huffman {
                            final_block: bfinal == 1,
                            lit,
                            dist,
                        };
                        Ok(())
                    }
                    _ => Err(GzipError("deflate: invalid block type 3".into())),
                }
            }
            DecodeStage::Stored {
                mut remaining,
                final_block,
            } => {
                while remaining > 0 {
                    let b = self.read_bits(8)? as u8;
                    self.emit_byte(b);
                    remaining -= 1;
                    if self.pending.len() >= STREAM_OUTPUT_CHUNK {
                        self.stage = DecodeStage::Stored {
                            remaining,
                            final_block,
                        };
                        return Ok(());
                    }
                }
                if final_block {
                    self.finish_deflate()?;
                } else {
                    self.stage = DecodeStage::BlockHeader;
                }
                Ok(())
            }
            DecodeStage::Huffman {
                final_block,
                lit,
                dist,
            } => {
                loop {
                    if self.pending.len() >= STREAM_OUTPUT_CHUNK {
                        self.stage = DecodeStage::Huffman {
                            final_block,
                            lit,
                            dist,
                        };
                        return Ok(());
                    }
                    let sym = self.decode_huff(&lit)? as usize;
                    if sym < 256 {
                        self.emit_byte(sym as u8);
                    } else if sym == 256 {
                        if final_block {
                            self.finish_deflate()?;
                        } else {
                            self.stage = DecodeStage::BlockHeader;
                        }
                        return Ok(());
                    } else if sym <= 285 {
                        let idx = sym - 257;
                        let len =
                            LEN_BASE[idx] as usize + self.read_bits(LEN_EXTRA[idx] as u32)? as usize;
                        if dist.table.is_empty() {
                            return Err(GzipError(
                                "deflate: distance code used without tree".into(),
                            ));
                        }
                        let dsym = self.decode_huff(&dist)? as usize;
                        if dsym >= 30 {
                            return Err(GzipError("deflate: invalid distance symbol".into()));
                        }
                        let distance = DIST_BASE[dsym] as usize
                            + self.read_bits(DIST_EXTRA[dsym] as u32)? as usize;
                        self.copy_match(distance, len)?;
                    } else {
                        return Err(GzipError(
                            "deflate: invalid literal/length symbol".into(),
                        ));
                    }
                }
            }
        }
    }

    /// Fill `out` with up to `out.len()` decompressed bytes; 0 = EOF (all
    /// bytes including gzip trailer validated).
    pub fn read_chunk(&mut self, out: &mut [u8]) -> Result<usize, GzipError> {
        if out.is_empty() {
            return Ok(0);
        }
        loop {
            if self.pending_pos < self.pending.len() {
                let n = (self.pending.len() - self.pending_pos).min(out.len());
                out[..n]
                    .copy_from_slice(&self.pending[self.pending_pos..self.pending_pos + n]);
                self.pending_pos += n;
                if self.pending_pos == self.pending.len() {
                    self.pending.clear();
                    self.pending_pos = 0;
                }
                return Ok(n);
            }
            if self.done {
                return Ok(0);
            }
            self.produce()?;
            if self.pending.is_empty() {
                if self.done {
                    return Ok(0);
                }
                // Stage transitions without output (e.g. block header) -> loop.
            }
        }
    }

    pub fn read_to_end_vec(&mut self) -> Result<Vec<u8>, GzipError> {
        let mut out = Vec::new();
        let mut buf = [0u8; STREAM_OUTPUT_CHUNK];
        loop {
            let n = self.read_chunk(&mut buf)?;
            if n == 0 {
                break;
            }
            out.extend_from_slice(&buf[..n]);
        }
        Ok(out)
    }
}

/// Decompress one gzip member, validating CRC32 and ISIZE. Extra bytes before
/// the trailer are rejected (trailer checks fail); bytes after the trailer are
/// ignored like Node `zlib.gunzipSync`.
pub fn gunzip(data: &[u8]) -> Result<Vec<u8>, GzipError> {
    let mut r = GzipReader::new(Cursor::new(data))?;
    r.read_to_end_vec()
}

// ── Streaming deflate (fixed Huffman + bounded LZ77) ──

const GZIP_INPUT_CHUNK_BYTES: usize = 256 * 1024;

struct DeflateOut {
    out: Vec<u8>,
    buf: u64,
    bits: u32,
}

impl DeflateOut {
    fn new() -> Self {
        Self {
            out: Vec::new(),
            buf: 0,
            bits: 0,
        }
    }
    fn write_bits(&mut self, value: u32, n: u32) {
        self.buf |= (value as u64 & ((1u64 << n) - 1)) << self.bits;
        self.bits += n;
        while self.bits >= 8 {
            self.out.push((self.buf & 0xFF) as u8);
            self.buf >>= 8;
            self.bits -= 8;
        }
    }
    fn flush_bits(&mut self) {
        if self.bits > 0 {
            self.out.push((self.buf & 0xFF) as u8);
            self.buf = 0;
            self.bits = 0;
        }
    }
}

fn fixed_lit_code(sym: usize) -> (u32, u8) {
    // Returns bit-reversed code (LSB-first stream) and bit length.
    if sym <= 143 {
        (reverse_bits(0x30 + sym as u32, 8), 8)
    } else if sym <= 255 {
        (reverse_bits(0x190 + (sym - 144) as u32, 9), 9)
    } else if sym <= 279 {
        (reverse_bits((sym - 256) as u32, 7), 7)
    } else {
        (reverse_bits(0xC0 + (sym - 280) as u32, 8), 8)
    }
}

fn emit_litlen(bw: &mut DeflateOut, sym: usize) {
    let (code, len) = fixed_lit_code(sym);
    bw.write_bits(code, len as u32);
}

fn emit_length(bw: &mut DeflateOut, len: usize, dist: usize) {
    let mut idx = 0usize;
    for (i, &base) in LEN_BASE.iter().enumerate() {
        if len >= base as usize {
            idx = i;
        }
    }
    emit_litlen(bw, 257 + idx);
    let extra = LEN_EXTRA[idx] as u32;
    if extra > 0 {
        bw.write_bits((len - LEN_BASE[idx] as usize) as u32, extra);
    }
    let mut didx = 0usize;
    for (i, &base) in DIST_BASE.iter().enumerate() {
        if dist >= base as usize {
            didx = i;
        }
    }
    let dcode = reverse_bits(didx as u32, 5);
    bw.write_bits(dcode, 5);
    let dextra = DIST_EXTRA[didx] as u32;
    if dextra > 0 {
        bw.write_bits((dist - DIST_BASE[didx] as usize) as u32, dextra);
    }
}

fn deflate_fixed_block(bw: &mut DeflateOut, data: &[u8], final_block: bool) {
    bw.write_bits(if final_block { 1 } else { 0 }, 1);
    bw.write_bits(1, 2); // fixed Huffman
    const HASH_BITS: usize = 15;
    const HASH_SIZE: usize = 1 << HASH_BITS;
    const MAX_MATCH: usize = 258;
    const MIN_MATCH: usize = 3;
    const MAX_DIST: usize = 32768;
    let mut head = vec![-1i32; HASH_SIZE];
    // Fixed 32KB ring: `prev[pos % 32768]` holds the previous position with
    // the same 3-byte hash. Bounded at 128KB regardless of input size (old
    // `vec![-1; data.len()]` cost 4 bytes per input byte).
    let mut prev = vec![-1i32; MAX_DIST];
    let hash3 = |i: usize| -> usize {
        (((data[i] as usize) << 10) ^ ((data[i + 1] as usize) << 5) ^ (data[i + 2] as usize))
            & (HASH_SIZE - 1)
    };
    let mut i = 0usize;
    while i < data.len() {
        let mut best_len = 0usize;
        let mut best_dist = 0usize;
        if i + MIN_MATCH <= data.len() {
            let h = hash3(i);
            let mut cur = head[h];
            let mut chain = 0;
            while cur >= 0 && chain < 32 {
                let p = cur as usize;
                if p >= i || i - p > MAX_DIST {
                    break;
                }
                let dist = i - p;
                if data[p] == data[i] {
                    let max_len = MAX_MATCH.min(data.len() - i);
                    let mut l = 0usize;
                    while l < max_len && data[p + l] == data[i + l] {
                        l += 1;
                    }
                    if l > best_len {
                        best_len = l;
                        best_dist = dist;
                        if l == MAX_MATCH {
                            break;
                        }
                    }
                }
                cur = prev[p & (MAX_DIST - 1)];
                chain += 1;
            }
            prev[i & (MAX_DIST - 1)] = head[h];
            head[h] = i as i32;
        }
        if best_len >= MIN_MATCH {
            emit_length(bw, best_len, best_dist);
            // insert skipped positions into hash chain
            let end = (i + best_len).min(data.len());
            let mut j = i + 1;
            while j < end {
                if j + MIN_MATCH <= data.len() {
                    let h = hash3(j);
                    prev[j & (MAX_DIST - 1)] = head[h];
                    head[h] = j as i32;
                }
                j += 1;
            }
            i += best_len;
        } else {
            emit_litlen(bw, data[i] as usize);
            i += 1;
        }
    }
    emit_litlen(bw, 256);
}

/// Streaming gzip writer. Input is compressed in bounded chunks (each emitted
/// as a fixed-Huffman deflate block); compressed output is staged and flushed
/// to the inner writer whenever staging reaches `drain_threshold`
/// (`DRAIN_THRESHOLD_BYTES` = 4MB by default), bounding peak memory.
pub struct GzipWriter<W: Write> {
    inner: W,
    def: DeflateOut,
    pending: Vec<u8>,
    crc: u32,
    total: u64,
    bytes_written: u64,
    drain_threshold: usize,
    flush_count: usize,
}

impl<W: Write> GzipWriter<W> {
    pub fn new(inner: W) -> Self {
        Self::with_drain_threshold(
            inner,
            crate::tick_cache::codec::DRAIN_THRESHOLD_BYTES,
        )
    }

    pub fn with_drain_threshold(inner: W, drain_threshold: usize) -> Self {
        let mut def = DeflateOut::new();
        def.out
            .extend_from_slice(&[0x1f, 0x8b, 0x08, 0x00, 0, 0, 0, 0, 0x00, 0x13]);
        Self {
            inner,
            def,
            pending: Vec::with_capacity(GZIP_INPUT_CHUNK_BYTES),
            crc: 0xFFFF_FFFF,
            total: 0,
            bytes_written: 0,
            drain_threshold: drain_threshold.max(1),
            flush_count: 0,
        }
    }

    fn flush_staged(&mut self) -> Result<(), GzipError> {
        if self.def.out.is_empty() {
            return Ok(());
        }
        self.inner
            .write_all(&self.def.out)
            .map_err(|e| GzipError(format!("gzip: write failed: {}", e)))?;
        self.bytes_written += self.def.out.len() as u64;
        self.flush_count += 1;
        self.def.out.clear();
        Ok(())
    }

    fn maybe_drain(&mut self) -> Result<(), GzipError> {
        if self.def.out.len() >= self.drain_threshold {
            self.flush_staged()?;
        }
        Ok(())
    }

    fn emit_pending_chunk(&mut self, final_block: bool) -> Result<(), GzipError> {
        let chunk = std::mem::replace(
            &mut self.pending,
            Vec::with_capacity(GZIP_INPUT_CHUNK_BYTES),
        );
        deflate_fixed_block(&mut self.def, &chunk, final_block);
        self.maybe_drain()
    }

    pub fn write_bytes(&mut self, data: &[u8]) -> Result<(), GzipError> {
        let mut off = 0usize;
        while off < data.len() {
            let space = GZIP_INPUT_CHUNK_BYTES - self.pending.len();
            let take = space.min(data.len() - off);
            for &b in &data[off..off + take] {
                self.crc = crc_update(self.crc, b);
            }
            self.total += take as u64;
            self.pending.extend_from_slice(&data[off..off + take]);
            off += take;
            if self.pending.len() >= GZIP_INPUT_CHUNK_BYTES {
                self.emit_pending_chunk(false)?;
            }
        }
        Ok(())
    }

    /// Emit final block + trailer, flush all staged bytes, return (inner, gzip size).
    pub fn finish(mut self) -> Result<(W, u64), GzipError> {
        self.emit_pending_chunk(true)?;
        self.def.flush_bits();
        let crc_final = self.crc ^ 0xFFFF_FFFF;
        self.def
            .out
            .extend_from_slice(&crc_final.to_le_bytes());
        let isize_val = (self.total & 0xFFFF_FFFF) as u32;
        self.def.out.extend_from_slice(&isize_val.to_le_bytes());
        self.flush_staged()?;
        Ok((self.inner, self.bytes_written))
    }

    pub fn flush_count(&self) -> usize {
        self.flush_count
    }
}

/// Compress bytes into one gzip member (streaming encoder wrapper).
pub fn gzip(data: &[u8]) -> Vec<u8> {
    let mut w = GzipWriter::new(Vec::new());
    if w.write_bytes(data).is_err() {
        return Vec::new();
    }
    match w.finish() {
        Ok((out, _)) => out,
        Err(_) => Vec::new(),
    }
}
