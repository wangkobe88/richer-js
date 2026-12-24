//! Pure-Rust gzip (RFC1952) + DEFLATE (RFC1951) codec.
//!
//! The offline registry has no `flate2`, so this module provides:
//! - full inflate: stored / fixed Huffman / dynamic Huffman, overlapping copies,
//!   CRC32 + ISIZE validation (truncated/corrupt streams are errors, never EOF)
//! - deflate: LZ77 + fixed Huffman (valid stream; compressed bytes need not match
//!   Node zlib per spec TC-OQ-1 — decompressed payload is byte-exact)
//!
//! Header written matches Node's `1f8b0800000000000013`. Empty input produces a
//! valid gzip member whose gunzip output is 0 bytes (size differs from Node's 20).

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

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GzipError(pub String);

impl std::fmt::Display for GzipError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for GzipError {}

/// Decompress one RFC1952 gzip member, validating CRC32 and ISIZE.
pub fn gunzip(data: &[u8]) -> Result<Vec<u8>, GzipError> {
    if data.len() < 18 {
        return Err(GzipError("gzip: stream too short".into()));
    }
    if data[0] != 0x1f || data[1] != 0x8b {
        return Err(GzipError("gzip: invalid magic".into()));
    }
    if data[2] != 8 {
        return Err(GzipError("gzip: unsupported compression method".into()));
    }
    let flg = data[3];
    let mut pos = 10usize;
    // FEXTRA
    if flg & 0x04 != 0 {
        if pos + 2 > data.len() {
            return Err(GzipError("gzip: truncated FEXTRA".into()));
        }
        let xlen = u16::from_le_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2 + xlen;
    }
    // FNAME
    if flg & 0x08 != 0 {
        pos = skip_cstr(data, pos, "FNAME")?;
    }
    // FCOMMENT
    if flg & 0x10 != 0 {
        pos = skip_cstr(data, pos, "FCOMMENT")?;
    }
    // FHCRC
    if flg & 0x02 != 0 {
        pos += 2;
    }
    if pos + 8 > data.len() {
        return Err(GzipError("gzip: truncated header".into()));
    }
    let trailer_start = data.len() - 8;
    if pos > trailer_start {
        return Err(GzipError("gzip: invalid trailer position".into()));
    }
    let deflate = &data[pos..trailer_start];
    let out = inflate(deflate)?;
    let crc_expected = u32::from_le_bytes([
        data[trailer_start],
        data[trailer_start + 1],
        data[trailer_start + 2],
        data[trailer_start + 3],
    ]);
    let isize_expected = u32::from_le_bytes([
        data[trailer_start + 4],
        data[trailer_start + 5],
        data[trailer_start + 6],
        data[trailer_start + 7],
    ]);
    let crc_actual = crc32(&out);
    if crc_actual != crc_expected {
        return Err(GzipError(format!(
            "gzip: CRC mismatch (expected {:08x}, got {:08x})",
            crc_expected, crc_actual
        )));
    }
    let isize_actual = (out.len() as u64 & 0xFFFF_FFFF) as u32;
    if isize_actual != isize_expected {
        return Err(GzipError(format!(
            "gzip: ISIZE mismatch (expected {}, got {})",
            isize_expected, isize_actual
        )));
    }
    Ok(out)
}

fn skip_cstr(data: &[u8], mut pos: usize, name: &str) -> Result<usize, GzipError> {
    while pos < data.len() {
        if data[pos] == 0 {
            return Ok(pos + 1);
        }
        pos += 1;
    }
    Err(GzipError(format!("gzip: unterminated {}", name)))
}

/// Compress bytes into one gzip member (fixed Huffman DEFLATE, LZ77 matching).
pub fn gzip(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len() / 2 + 32);
    out.extend_from_slice(&[0x1f, 0x8b, 0x08, 0x00, 0, 0, 0, 0, 0x00, 0x13]);
    deflate_fixed(data, &mut out);
    out.extend_from_slice(&crc32(data).to_le_bytes());
    out.extend_from_slice(&((data.len() as u64 & 0xFFFF_FFFF) as u32).to_le_bytes());
    out
}

// ── inflate ──

struct BitReader<'a> {
    data: &'a [u8],
    pos: usize,
    buf: u64,
    bits: u32,
}

impl<'a> BitReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self {
            data,
            pos: 0,
            buf: 0,
            bits: 0,
        }
    }

    fn ensure(&mut self, n: u32) {
        while self.bits < n && self.pos < self.data.len() {
            self.buf |= (self.data[self.pos] as u64) << self.bits;
            self.pos += 1;
            self.bits += 8;
        }
    }

    fn read_bits(&mut self, n: u32) -> Result<u32, GzipError> {
        if n == 0 {
            return Ok(0);
        }
        self.ensure(n);
        if self.bits < n {
            return Err(GzipError("deflate: unexpected end of stream".into()));
        }
        let v = (self.buf & ((1u64 << n) - 1)) as u32;
        self.buf >>= n;
        self.bits -= n;
        Ok(v)
    }

    fn align_byte(&mut self) {
        let drop = self.bits % 8;
        self.buf >>= drop;
        self.bits -= drop;
    }

    fn read_byte_aligned(&mut self) -> Result<u8, GzipError> {
        if self.bits >= 8 {
            let v = (self.buf & 0xFF) as u8;
            self.buf >>= 8;
            self.bits -= 8;
            Ok(v)
        } else if self.bits == 0 {
            if self.pos >= self.data.len() {
                return Err(GzipError("deflate: truncated stored block".into()));
            }
            let v = self.data[self.pos];
            self.pos += 1;
            Ok(v)
        } else {
            self.ensure(8);
            if self.bits < 8 {
                return Err(GzipError("deflate: truncated stored block".into()));
            }
            let v = (self.buf & 0xFF) as u8;
            self.buf >>= 8;
            self.bits -= 8;
            Ok(v)
        }
    }
}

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

    fn decode(&self, br: &mut BitReader) -> Result<u16, GzipError> {
        let need = self.max_bits as u32;
        br.ensure(need);
        let avail = br.bits.min(need);
        let idx = (br.buf & ((1u64 << need.min(64)) - 1)) as usize;
        let (sym, len) = self.table[idx];
        if len == 0 || len as u32 > avail {
            return Err(GzipError("deflate: invalid Huffman code".into()));
        }
        br.buf >>= len;
        br.bits -= len as u32;
        Ok(sym)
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

fn inflate(data: &[u8]) -> Result<Vec<u8>, GzipError> {
    let mut br = BitReader::new(data);
    let mut out: Vec<u8> = Vec::new();
    loop {
        let bfinal = br.read_bits(1)?;
        let btype = br.read_bits(2)?;
        match btype {
            0 => {
                br.align_byte();
                let len = br.read_byte_aligned()? as u16
                    | ((br.read_byte_aligned()? as u16) << 8);
                let nlen = br.read_byte_aligned()? as u16
                    | ((br.read_byte_aligned()? as u16) << 8);
                if len != !nlen {
                    return Err(GzipError("deflate: stored block LEN/NLEN mismatch".into()));
                }
                for _ in 0..len {
                    out.push(br.read_byte_aligned()?);
                }
            }
            1 | 2 => {
                let (lit, dist) = if btype == 1 {
                    let dl = vec![5u8; 32];
                    // distance tree is complete with 32 codes length 5
                    let lit = Huffman::build(&fixed_lit_lengths())?;
                    (lit, Huffman::build(&dl)?)
                } else {
                    dynamic_tables(&mut br)?
                };
                inflate_block(&mut br, &lit, &dist, &mut out)?;
            }
            _ => return Err(GzipError("deflate: invalid block type 3".into())),
        }
        if bfinal == 1 {
            break;
        }
    }
    // Ignore trailing padding bits inside the last byte; trailing whole bytes
    // are not allowed in a gzip member's deflate payload.
    let trailing_bits = br.bits;
    let trailing_bytes = br.data.len().saturating_sub(br.pos);
    if trailing_bits >= 8 || trailing_bytes > 0 {
        // Remaining bits must be zero padding (< 8 bits). If any whole byte or
        // >=8 bits remain, the deflate stream had extra data.
        // (Some encoders may leave padding; the gzip trailer starts right after
        // the deflate stream, so we only see exactly the deflate slice here.)
        if trailing_bytes > 0 {
            return Err(GzipError("deflate: trailing data after final block".into()));
        }
    }
    Ok(out)
}

fn dynamic_tables(br: &mut BitReader) -> Result<(Huffman, Huffman), GzipError> {
    let hlit = br.read_bits(5)? as usize + 257;
    let hdist = br.read_bits(5)? as usize + 1;
    let hclen = br.read_bits(4)? as usize + 4;
    const ORDER: [usize; 19] = [
        16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
    ];
    let mut cl_lens = [0u8; 19];
    for i in 0..hclen {
        cl_lens[ORDER[i]] = br.read_bits(3)? as u8;
    }
    let cl_huff = Huffman::build(&cl_lens)?;
    let total = hlit + hdist;
    if total > 286 + 30 {
        return Err(GzipError("deflate: invalid HLIT/HDIST".into()));
    }
    let mut lens: Vec<u8> = Vec::with_capacity(total);
    while lens.len() < total {
        let sym = cl_huff.decode(br)?;
        match sym {
            0..=15 => lens.push(sym as u8),
            16 => {
                if lens.is_empty() {
                    return Err(GzipError("deflate: repeat with no previous length".into()));
                }
                let prev = *lens.last().unwrap_or(&0);
                let rep = br.read_bits(2)? as usize + 3;
                for _ in 0..rep {
                    if lens.len() < total {
                        lens.push(prev);
                    } else {
                        return Err(GzipError("deflate: code length overrun".into()));
                    }
                }
            }
            17 => {
                let rep = br.read_bits(3)? as usize + 3;
                for _ in 0..rep {
                    if lens.len() < total {
                        lens.push(0);
                    } else {
                        return Err(GzipError("deflate: code length overrun".into()));
                    }
                }
            }
            18 => {
                let rep = br.read_bits(7)? as usize + 11;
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
    // A distance tree with all zero lengths is legal when no distance codes are
    // used; build a dummy table so decoding errors only if a distance appears.
    let dist = if dist_lens.iter().all(|&x| x == 0) {
        Huffman::build(&[0u8; 32]).unwrap_or(Huffman {
            table: Vec::new(),
            max_bits: 0,
        })
    } else {
        Huffman::build(dist_lens)?
    };
    Ok((lit, dist))
}

fn inflate_block(
    br: &mut BitReader,
    lit: &Huffman,
    dist: &Huffman,
    out: &mut Vec<u8>,
) -> Result<(), GzipError> {
    loop {
        let sym = lit.decode(br)? as usize;
        if sym < 256 {
            out.push(sym as u8);
        } else if sym == 256 {
            return Ok(());
        } else if sym <= 285 {
            let idx = sym - 257;
            let len = LEN_BASE[idx] as usize + br.read_bits(LEN_EXTRA[idx] as u32)? as usize;
            if dist.table.is_empty() {
                return Err(GzipError("deflate: distance code used without tree".into()));
            }
            let dsym = dist.decode(br)? as usize;
            if dsym >= 30 {
                return Err(GzipError("deflate: invalid distance symbol".into()));
            }
            let distance =
                DIST_BASE[dsym] as usize + br.read_bits(DIST_EXTRA[dsym] as u32)? as usize;
            if distance == 0 || distance > out.len() {
                return Err(GzipError("deflate: distance exceeds window".into()));
            }
            let start = out.len() - distance;
            for k in 0..len {
                let b = out[start + k];
                out.push(b);
            }
        } else {
            return Err(GzipError("deflate: invalid literal/length symbol".into()));
        }
    }
}

// ── deflate (LZ77 + fixed Huffman) ──

struct BitWriter<'a> {
    out: &'a mut Vec<u8>,
    buf: u64,
    bits: u32,
}

impl<'a> BitWriter<'a> {
    fn new(out: &'a mut Vec<u8>) -> Self {
        Self {
            out,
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
    fn finish(self) {
        if self.bits > 0 {
            self.out.push((self.buf & 0xFF) as u8);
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

fn emit_litlen(bw: &mut BitWriter, sym: usize) {
    let (code, len) = fixed_lit_code(sym);
    bw.write_bits(code, len as u32);
}

fn emit_length(bw: &mut BitWriter, len: usize, dist: usize) {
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

fn deflate_fixed(data: &[u8], out: &mut Vec<u8>) {
    let mut bw = BitWriter::new(out);
    // final block, fixed Huffman
    bw.write_bits(1, 1);
    bw.write_bits(1, 2);
    const HASH_BITS: usize = 15;
    const HASH_SIZE: usize = 1 << HASH_BITS;
    const MAX_MATCH: usize = 258;
    const MIN_MATCH: usize = 3;
    const MAX_DIST: usize = 32768;
    let mut head = vec![-1i32; HASH_SIZE];
    let mut prev = vec![-1i32; data.len()];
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
                let dist = i - p;
                if dist > MAX_DIST {
                    break;
                }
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
                cur = prev[p];
                chain += 1;
            }
            prev[i] = head[h];
            head[h] = i as i32;
        }
        if best_len >= MIN_MATCH {
            emit_length(&mut bw, best_len, best_dist);
            // insert skipped positions into hash chain
            let end = (i + best_len).min(data.len());
            let mut j = i + 1;
            while j < end {
                if j + MIN_MATCH <= data.len() {
                    let h = hash3(j);
                    prev[j] = head[h];
                    head[h] = j as i32;
                }
                j += 1;
            }
            i += best_len;
        } else {
            emit_litlen(&mut bw, data[i] as usize);
            i += 1;
        }
    }
    emit_litlen(&mut bw, 256);
    bw.finish();
}

