//! Pure-Rust gzip (RFC1952) + DEFLATE (RFC1951) + zlib (RFC1950) decoder used
//! by the `express.json` / `express.urlencoded` `Content-Encoding` middleware
//! (body-parser default `inflate: true`). Ported from the workspace pure inflate
//! core (`richer-backtest::gzip`), adapted to the web body-parser semantics:
//! - gzip: multi-member streams, CRC32 + ISIZE validation;
//! - deflate: zlib wrapper + Adler-32 validation;
//! - output size is bounded by the configured body limit (errors map to
//!   `request entity too large`);
//! - error texts follow Node zlib (`incorrect header check`,
//!   `unexpected end of file`, `incorrect data check`, `incorrect length check`).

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

const HISTORY_BYTES: usize = 32 * 1024;
const CRC_TABLE: [u32; 256] = make_crc_table();

const fn make_crc_table() -> [u32; 256] {
    let mut table = [0u32; 256];
    let mut i = 0;
    while i < 256 {
        let mut c = i as u32;
        let mut k = 0;
        while k < 8 {
            c = if c & 1 != 0 {
                0xEDB8_8320 ^ (c >> 1)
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

fn adler32(data: &[u8]) -> u32 {
    let mut a: u32 = 1;
    let mut b: u32 = 0;
    for &byte in data {
        a = (a + byte as u32) % 65_521;
        b = (b + a) % 65_521;
    }
    (b << 16) | a
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InflateError {
    Data(String),
    TooLarge,
}

fn data_err(message: impl Into<String>) -> InflateError {
    InflateError::Data(message.into())
}

#[derive(Clone)]
struct Huffman {
    table: Vec<(u16, u8)>,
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
    fn build(lengths: &[u8]) -> Result<Huffman, InflateError> {
        let mut max_bits = 0u8;
        for &len in lengths {
            if len > max_bits {
                max_bits = len;
            }
        }
        if max_bits == 0 || max_bits > 15 {
            return Err(data_err("invalid code lengths set"));
        }
        let mut bl_count = [0u32; 16];
        for &len in lengths {
            if len > 0 {
                bl_count[len as usize] += 1;
            }
        }
        let mut left: i64 = 1;
        for bits in 1..=15usize {
            left <<= 1;
            left -= bl_count[bits] as i64;
            if left < 0 {
                return Err(data_err("invalid code lengths set"));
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
    for slot in l.iter_mut().take(144) {
        *slot = 8;
    }
    for slot in l.iter_mut().take(256).skip(144) {
        *slot = 9;
    }
    for slot in l.iter_mut().take(280).skip(256) {
        *slot = 7;
    }
    for slot in l.iter_mut().take(288).skip(280) {
        *slot = 8;
    }
    l
}

struct Inflater<'a> {
    data: &'a [u8],
    pos: usize,
    bit_buf: u64,
    bit_count: u32,
    out: Vec<u8>,
    max_out: Option<usize>,
    history: Vec<u8>,
    hist_pos: usize,
    hist_len: usize,
    crc: u32,
    member_total: u64,
    eof: bool,
}

impl<'a> Inflater<'a> {
    fn new(data: &'a [u8], max_out: Option<usize>) -> Self {
        Self {
            data,
            pos: 0,
            bit_buf: 0,
            bit_count: 0,
            out: Vec::new(),
            max_out,
            history: vec![0u8; HISTORY_BYTES],
            hist_pos: 0,
            hist_len: 0,
            crc: 0xFFFF_FFFF,
            member_total: 0,
            eof: false,
        }
    }

    fn reset_member(&mut self) {
        self.hist_pos = 0;
        self.hist_len = 0;
        self.crc = 0xFFFF_FFFF;
        self.member_total = 0;
    }

    fn raw_byte(&mut self) -> Result<Option<u8>, InflateError> {
        if self.pos >= self.data.len() {
            self.eof = true;
            return Ok(None);
        }
        let b = self.data[self.pos];
        self.pos += 1;
        Ok(Some(b))
    }

    fn read_u16_le_raw(&mut self) -> Result<u16, InflateError> {
        let lo = match self.take_aligned_byte()? {
            Some(b) => b,
            None => return Err(data_err("unexpected end of file")),
        };
        let hi = match self.take_aligned_byte()? {
            Some(b) => b,
            None => return Err(data_err("unexpected end of file")),
        };
        Ok(u16::from_le_bytes([lo, hi]))
    }

    fn fill_bits(&mut self, n: u32) -> Result<(), InflateError> {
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

    fn read_bits(&mut self, n: u32) -> Result<u32, InflateError> {
        if n == 0 {
            return Ok(0);
        }
        self.fill_bits(n)?;
        if self.bit_count < n {
            return Err(data_err("unexpected end of file"));
        }
        let mask = (1u64 << n) - 1;
        let v = (self.bit_buf & mask) as u32;
        self.bit_buf >>= n;
        self.bit_count -= n;
        Ok(v)
    }

    fn align_byte(&mut self) {
        let drop = self.bit_count % 8;
        self.bit_buf >>= drop;
        self.bit_count -= drop;
    }

    fn take_aligned_byte(&mut self) -> Result<Option<u8>, InflateError> {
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

    fn decode_huff(&mut self, h: &Huffman) -> Result<u16, InflateError> {
        let need = h.max_bits as u32;
        self.fill_bits(need)?;
        let avail = self.bit_count.min(need);
        let mask = if need >= 64 { u64::MAX } else { (1u64 << need) - 1 };
        let idx = (self.bit_buf & mask) as usize;
        let entry = match h.table.get(idx) {
            Some(e) => *e,
            None => return Err(data_err("invalid code lengths set")),
        };
        let (sym, len) = entry;
        if len == 0 || len as u32 > avail {
            if self.eof && self.bit_count < need {
                return Err(data_err("unexpected end of file"));
            }
            return Err(data_err("invalid code lengths set"));
        }
        self.bit_buf >>= len;
        self.bit_count -= len as u32;
        Ok(sym)
    }

    fn emit_byte(&mut self, b: u8) -> Result<(), InflateError> {
        if let Some(max) = self.max_out {
            if self.out.len() >= max {
                return Err(InflateError::TooLarge);
            }
        }
        self.out.push(b);
        self.history[self.hist_pos] = b;
        self.hist_pos = (self.hist_pos + 1) % HISTORY_BYTES;
        if self.hist_len < HISTORY_BYTES {
            self.hist_len += 1;
        }
        self.crc = CRC_TABLE[((self.crc ^ b as u32) & 0xFF) as usize] ^ (self.crc >> 8);
        self.member_total += 1;
        Ok(())
    }

    fn copy_match(&mut self, distance: usize, len: usize) -> Result<(), InflateError> {
        if distance == 0 || distance > self.hist_len {
            return Err(data_err("invalid distance too far back"));
        }
        let mut src = (self.hist_pos + HISTORY_BYTES - distance) % HISTORY_BYTES;
        for _ in 0..len {
            let b = self.history[src];
            src = (src + 1) % HISTORY_BYTES;
            self.emit_byte(b)?;
        }
        Ok(())
    }

    fn read_dynamic_tables(&mut self) -> Result<(Huffman, Huffman), InflateError> {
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
            return Err(data_err("invalid code lengths set"));
        }
        let mut lens: Vec<u8> = Vec::with_capacity(total);
        while lens.len() < total {
            let sym = self.decode_huff(&cl_huff)?;
            match sym {
                0..=15 => lens.push(sym as u8),
                16 => {
                    let prev = match lens.last() {
                        Some(v) => *v,
                        None => return Err(data_err("invalid code lengths set")),
                    };
                    let rep = self.read_bits(2)? as usize + 3;
                    for _ in 0..rep {
                        if lens.len() < total {
                            lens.push(prev);
                        } else {
                            return Err(data_err("invalid code lengths set"));
                        }
                    }
                }
                17 => {
                    let rep = self.read_bits(3)? as usize + 3;
                    for _ in 0..rep {
                        if lens.len() < total {
                            lens.push(0);
                        } else {
                            return Err(data_err("invalid code lengths set"));
                        }
                    }
                }
                18 => {
                    let rep = self.read_bits(7)? as usize + 11;
                    for _ in 0..rep {
                        if lens.len() < total {
                            lens.push(0);
                        } else {
                            return Err(data_err("invalid code lengths set"));
                        }
                    }
                }
                _ => return Err(data_err("invalid code lengths set")),
            }
        }
        let lit_lens = &lens[..hlit];
        let dist_lens = &lens[hlit..];
        if lit_lens.len() <= 256 || lit_lens[256] == 0 {
            return Err(data_err("invalid code lengths set"));
        }
        let lit = Huffman::build(lit_lens)?;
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

    fn decode_huffman_block(&mut self, lit: &Huffman, dist: &Huffman) -> Result<(), InflateError> {
        loop {
            let sym = self.decode_huff(lit)? as usize;
            if sym < 256 {
                self.emit_byte(sym as u8)?;
            } else if sym == 256 {
                return Ok(());
            } else if sym <= 285 {
                let idx = sym - 257;
                let length = LEN_BASE[idx] as usize + self.read_bits(LEN_EXTRA[idx] as u32)? as usize;
                if dist.table.is_empty() {
                    return Err(data_err("invalid distance code"));
                }
                let dsym = self.decode_huff(dist)? as usize;
                if dsym >= 30 {
                    return Err(data_err("invalid distance code"));
                }
                let distance = DIST_BASE[dsym] as usize
                    + self.read_bits(DIST_EXTRA[dsym] as u32)? as usize;
                self.copy_match(distance, length)?;
            } else {
                return Err(data_err("invalid literal/length code"));
            }
        }
    }

    fn inflate_blocks(&mut self) -> Result<(), InflateError> {
        loop {
            let bfinal = self.read_bits(1)?;
            let btype = self.read_bits(2)?;
            match btype {
                0 => {
                    self.align_byte();
                    let len = self.read_bits(8)? as u16 | ((self.read_bits(8)? as u16) << 8);
                    let nlen = self.read_bits(8)? as u16 | ((self.read_bits(8)? as u16) << 8);
                    if len != !nlen {
                        return Err(data_err("invalid stored block lengths"));
                    }
                    for _ in 0..len {
                        let b = self.read_bits(8)? as u8;
                        self.emit_byte(b)?;
                    }
                }
                1 => {
                    let lit = Huffman::build(&fixed_lit_lengths())?;
                    let dist = Huffman::build(&[5u8; 32])?;
                    self.decode_huffman_block(&lit, &dist)?;
                }
                2 => {
                    let (lit, dist) = self.read_dynamic_tables()?;
                    self.decode_huffman_block(&lit, &dist)?;
                }
                _ => return Err(data_err("invalid block type")),
            }
            if bfinal == 1 {
                return Ok(());
            }
        }
    }

    fn parse_gzip_header(&mut self) -> Result<(), InflateError> {
        let header_start = self.pos;
        let remaining = self.data.len().saturating_sub(self.pos);
        if remaining < 2 {
            return Err(data_err("unexpected end of file"));
        }
        let b0 = match self.data.get(self.pos) {
            Some(b) => *b,
            None => 0,
        };
        let b1 = match self.data.get(self.pos + 1) {
            Some(b) => *b,
            None => 0,
        };
        if b0 != 0x1f || b1 != 0x8b {
            return Err(data_err("incorrect header check"));
        }
        if remaining < 10 {
            return Err(data_err("unexpected end of file"));
        }
        let head: Vec<u8> = self.data[self.pos..self.pos + 10].to_vec();
        self.pos += 10;
        // zlib inflate.c HEAD order: CM first, then reserved FLG bits.
        if head[2] != 8 {
            return Err(data_err("unknown compression method"));
        }
        let flg = head[3];
        if flg & 0xE0 != 0 {
            return Err(data_err("unknown header flags set"));
        }
        if flg & 0x04 != 0 {
            let xlen = self.read_u16_le_raw()? as usize;
            for _ in 0..xlen {
                if self.raw_byte()?.is_none() {
                    return Err(data_err("unexpected end of file"));
                }
            }
        }
        if flg & 0x08 != 0 {
            self.skip_cstr()?;
        }
        if flg & 0x10 != 0 {
            self.skip_cstr()?;
        }
        let header_end = self.pos;
        if flg & 0x02 != 0 {
            let lo = match self.take_aligned_byte()? {
                Some(b) => b,
                None => return Err(data_err("unexpected end of file")),
            };
            let hi = match self.take_aligned_byte()? {
                Some(b) => b,
                None => return Err(data_err("unexpected end of file")),
            };
            let expected = u16::from_le_bytes([lo, hi]);
            let actual = (crc32(&self.data[header_start..header_end]) & 0xFFFF) as u16;
            if actual != expected {
                return Err(data_err("header crc mismatch"));
            }
        }
        Ok(())
    }

    fn skip_cstr(&mut self) -> Result<(), InflateError> {
        loop {
            match self.raw_byte()? {
                Some(0) => return Ok(()),
                Some(_) => {}
                None => return Err(data_err("unexpected end of file")),
            }
        }
    }
}

fn read_trailer_byte(inf: &mut Inflater<'_>) -> Result<u8, InflateError> {
    match inf.take_aligned_byte()? {
        Some(b) => Ok(b),
        None => Err(data_err("unexpected end of file")),
    }
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc = CRC_TABLE[((crc ^ b as u32) & 0xFF) as usize] ^ (crc >> 8);
    }
    crc ^ 0xFFFF_FFFF
}

/// Decompress a gzip stream (multi-member, CRC32 + ISIZE validated).
pub fn gunzip(data: &[u8], max_out: Option<usize>) -> Result<Vec<u8>, InflateError> {
    if data.is_empty() {
        return Err(data_err("unexpected end of file"));
    }
    let mut inf = Inflater::new(data, max_out);
    loop {
        inf.parse_gzip_header()?;
        inf.reset_member();
        inf.inflate_blocks()?;
        inf.align_byte();
        let mut trailer = [0u8; 8];
        for slot in trailer.iter_mut() {
            *slot = read_trailer_byte(&mut inf)?;
        }
        let crc_expected = u32::from_le_bytes([trailer[0], trailer[1], trailer[2], trailer[3]]);
        let isize_expected = u32::from_le_bytes([trailer[4], trailer[5], trailer[6], trailer[7]]);
        let crc_actual = inf.crc ^ 0xFFFF_FFFF;
        if crc_actual != crc_expected {
            return Err(data_err("incorrect data check"));
        }
        let isize_actual = (inf.member_total & 0xFFFF_FFFF) as u32;
        if isize_actual != isize_expected {
            return Err(data_err("incorrect length check"));
        }
        if inf.bit_count == 0 {
            if inf.pos >= inf.data.len() {
                break;
            }
            if inf.data[inf.pos] == 0 {
                // Node zlib accepts trailing zero padding and stops there
                // (even if non-zero/gzip bytes follow the padding).
                break;
            }
        }
    }
    Ok(inf.out)
}

/// Decompress a zlib-wrapped DEFLATE stream (`Content-Encoding: deflate`).
pub fn inflate_zlib(data: &[u8], max_out: Option<usize>) -> Result<Vec<u8>, InflateError> {
    if data.len() < 2 {
        return Err(data_err("unexpected end of file"));
    }
    let cmf = data[0];
    let flg = data[1];
    let header = ((cmf as u16) << 8) | flg as u16;
    if header % 31 != 0 {
        return Err(data_err("incorrect header check"));
    }
    if (cmf & 0x0f) != 8 {
        return Err(data_err("unknown compression method"));
    }
    if (cmf >> 4) > 7 {
        return Err(data_err("invalid window size"));
    }
    if flg & 0x20 != 0 {
        return Err(data_err("Missing dictionary"));
    }
    let mut inf = Inflater::new(data, max_out);
    inf.pos = 2;
    inf.reset_member();
    inf.inflate_blocks()?;
    inf.align_byte();
    let mut trailer = [0u8; 4];
    for slot in trailer.iter_mut() {
        *slot = read_trailer_byte(&mut inf)?;
    }
    let expected = u32::from_be_bytes(trailer);
    let actual = adler32(&inf.out);
    if actual != expected {
        return Err(data_err("incorrect data check"));
    }
    Ok(inf.out)
}
