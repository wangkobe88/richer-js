//! Pure helpers for `exp-cleanup` (M3-T12, `scripts/exp-cleanup.cjs`,
//! baseline 093732b3): `selectCandidates`, `parseArgs`, `chunkArray`,
//! `isTransientError`, `md5Hex` + a small JS-compatible regex engine (no
//! external regex dependency, per repo convention) and RFC 1321 MD5 (no new
//! crate dependency).
//!
//! Zero DB / network / clock: every function is deterministic.

use std::collections::HashSet;

use richer_analysis::jsutil::{floor, prop};
use richer_analysis::jstime::date_parse_value;
use richer_core::jsnum;
use richer_strategy::JsVal;

// ───────────────────────────── MD5 (RFC 1321) ─────────────────────────────

const MD5_S: [u32; 64] = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9,
    14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15,
    21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_K: [u32; 64] = [
    0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
    0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
    0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
    0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
    0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
    0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
    0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
    0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
];

/// `md5Hex(buf)` (`crypto.createHash('md5')`).
pub fn md5_hex(buf: &[u8]) -> String {
    let mut a0: u32 = 0x67452301;
    let mut b0: u32 = 0xefcdab89;
    let mut c0: u32 = 0x98badcfe;
    let mut d0: u32 = 0x10325476;

    let bit_len = (buf.len() as u64).wrapping_mul(8);
    let mut msg: Vec<u8> = Vec::with_capacity(buf.len() + 72);
    msg.extend_from_slice(buf);
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    for i in 0..8 {
        msg.push(((bit_len >> (8 * i)) & 0xff) as u8);
    }

    let mut chunk_start = 0usize;
    while chunk_start < msg.len() {
        let mut m = [0u32; 16];
        for (i, slot) in m.iter_mut().enumerate() {
            let base = chunk_start + i * 4;
            let b0v = msg.get(base).copied().unwrap_or(0) as u32;
            let b1v = msg.get(base + 1).copied().unwrap_or(0) as u32;
            let b2v = msg.get(base + 2).copied().unwrap_or(0) as u32;
            let b3v = msg.get(base + 3).copied().unwrap_or(0) as u32;
            *slot = b0v | (b1v << 8) | (b2v << 16) | (b3v << 24);
        }
        let mut a = a0;
        let mut b = b0;
        let mut c = c0;
        let mut d = d0;
        for i in 0..64 {
            let (f, g) = match i {
                0..=15 => ((b & c) | ((!b) & d), i),
                16..=31 => ((d & b) | ((!d) & c), (5 * i + 1) % 16),
                32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | (!d)), (7 * i) % 16),
            };
            let f2 = f.wrapping_add(a).wrapping_add(MD5_K[i]).wrapping_add(m[g]);
            let s = MD5_S[i];
            let temp = d;
            d = c;
            c = b;
            b = b.wrapping_add(f2.rotate_left(s));
            a = temp;
        }
        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
        chunk_start += 64;
    }
    let mut out = String::with_capacity(32);
    for word in [a0, b0, c0, d0] {
        for i in 0..4 {
            let byte = ((word >> (8 * i)) & 0xff) as u8;
            out.push_str(&format!("{:02x}", byte));
        }
    }
    out
}

// ────────────────── JS-compatible safe-subset regex engine ──────────────────
//
// `--match <正则>` in `exp-cleanup` (unified + legacy list/readback) is JS
// `new RegExp(pattern, 'i')`. This engine implements a **safe subset** of
// JS RegExp semantics (non-`u`, ignore-case) used by the cleanup tool:
// literals, `.` (excludes \n \r U+2028 U+2029), `^`/`$` (non-multiline),
// alternation, (non-)capturing groups, quantifiers `* + ? {m} {m,} {m,n}`
// (lazy suffix accepted — match-existence is unaffected), character classes
// with ranges and `\d \D \s \S \w \W`, escapes `\n \r \t \f \v \0 \xHH \uHHHH
// \cX` plus JS identity escapes, and word boundaries `\b \B`.
//
// Unsupported JS constructs (lookahead/lookbehind, named groups/backrefs,
// numbered backrefs, Unicode property escapes `\p`/`\P`, legacy octal) are
// **fail-fast** (spec DIV-M3-TOOLS-003): `compile_regex` returns an explicit
// error and callers abort before reading/deleting candidates. Invalid syntax (`(`, `a{2,1}`, `[z-a]`,
// unmatched `)` ...) likewise returns JS-style SyntaxError messages.
//
// Matching runs on UTF-16 code units to match JS non-`u` code-unit semantics.

#[derive(Debug, Clone)]
enum ClassItem {
    Range(u16, u16),
    Digit(bool),
    Space(bool),
    Word(bool),
}

#[derive(Debug, Clone)]
enum Node {
    Empty,
    Char(u16),
    Any,
    /// Character class compiled for ignore-case semantics: `chars` holds the
    /// canonicalized code-unit set (ranges expanded at compile time),
    /// `escapes` holds `\d \D \s \S \w \W` predicates.
    Class {
        negated: bool,
        ci: bool,
        chars: HashSet<u16>,
        escapes: Vec<ClassItem>,
    },
    Start,
    End,
    /// `\b` (`negated=false`) / `\B` (`negated=true`).
    WordBoundary(bool),
    Seq(Vec<Node>),
    Alt(Vec<Node>),
    Repeat { node: Box<Node>, min: usize, max: Option<usize> },
}

enum ClassAtom {
    Char(u16),
    Item(ClassItem),
}

enum BraceParse {
    Valid { min: usize, max: Option<usize>, consumed: usize },
    OutOfOrder,
    Invalid,
}

fn u_ch(c: char) -> u16 {
    c as u16
}

fn hex_val(u: u16) -> Option<u16> {
    match u {
        0x30..=0x39 => Some(u - 0x30),
        0x41..=0x46 => Some(u - 0x41 + 10),
        0x61..=0x66 => Some(u - 0x61 + 10),
        _ => None,
    }
}

fn is_ascii_digit(u: u16) -> bool {
    (0x30..=0x39).contains(&u)
}

fn is_ascii_word(u: u16) -> bool {
    (0x30..=0x39).contains(&u)
        || (0x41..=0x5A).contains(&u)
        || (0x61..=0x7A).contains(&u)
        || u == u_ch('_')
}

/// JS `\s` whitespace code-unit set (ECMA-262 WhiteSpace + LineTerminator).
fn js_is_space(u: u16) -> bool {
    matches!(
        u,
        0x0009..=0x000D
            | 0x0020
            | 0x00A0
            | 0x1680
            | 0x2000..=0x200A
            | 0x2028
            | 0x2029
            | 0x202F
            | 0x205F
            | 0x3000
            | 0xFEFF
    )
}

/// JS non-`u` ignore-case Canonicalize pinned to **Node v23.4.0 / V8 12.9
/// (Unicode 16.0)**, independent of the rustc stdlib Unicode version:
///
/// - ASCII is folded to uppercase (`a-z` → `A-Z`; other ASCII unchanged).
/// - Non-ASCII: `toUpperCase` yields exactly one UTF-16 code unit and it is
///   not the blocked non-ASCII→ASCII fold → return that uppercase code unit;
///   otherwise return the original code unit (no non-ASCII `to_lowercase`
///   folding: `ß` stays `ß`, `ẞ` stays `ẞ`, `σ`/`ς` → `Σ`, `ǅ`/`ǆ` → `Ǆ`).
///
/// The table lists all `u >= 0x80` where Node 16.0 Canonicalize(u) != u
/// (1140 entries, sorted; all other code units map to themselves). It is
/// generated from Node v23.4.0 `String.prototype.toUpperCase()` with the
/// Unicode-unaware guard above and validated against the actual V8 RegExp
/// `/i` equivalence relation over all 65,536 BMP code units (every class
/// representative tested against every code unit: 0 mismatches). Pinning the
/// table avoids rustc 1.100.1's newer Unicode table folding 7 extra pairs
/// absent from Node 16.0 (U+0277, U+027C, U+A7CE, U+A7D2, U+A7D4, U+AB4B,
/// U+AB4C), which previously caused class/literal false positives.
const NODE_UNICODE16_CANON: &[(u16, u16)] = &[
    (0x00B5, 0x039C), (0x00E0, 0x00C0), (0x00E1, 0x00C1), (0x00E2, 0x00C2), (0x00E3, 0x00C3), (0x00E4, 0x00C4),
    (0x00E5, 0x00C5), (0x00E6, 0x00C6), (0x00E7, 0x00C7), (0x00E8, 0x00C8), (0x00E9, 0x00C9), (0x00EA, 0x00CA),
    (0x00EB, 0x00CB), (0x00EC, 0x00CC), (0x00ED, 0x00CD), (0x00EE, 0x00CE), (0x00EF, 0x00CF), (0x00F0, 0x00D0),
    (0x00F1, 0x00D1), (0x00F2, 0x00D2), (0x00F3, 0x00D3), (0x00F4, 0x00D4), (0x00F5, 0x00D5), (0x00F6, 0x00D6),
    (0x00F8, 0x00D8), (0x00F9, 0x00D9), (0x00FA, 0x00DA), (0x00FB, 0x00DB), (0x00FC, 0x00DC), (0x00FD, 0x00DD),
    (0x00FE, 0x00DE), (0x00FF, 0x0178), (0x0101, 0x0100), (0x0103, 0x0102), (0x0105, 0x0104), (0x0107, 0x0106),
    (0x0109, 0x0108), (0x010B, 0x010A), (0x010D, 0x010C), (0x010F, 0x010E), (0x0111, 0x0110), (0x0113, 0x0112),
    (0x0115, 0x0114), (0x0117, 0x0116), (0x0119, 0x0118), (0x011B, 0x011A), (0x011D, 0x011C), (0x011F, 0x011E),
    (0x0121, 0x0120), (0x0123, 0x0122), (0x0125, 0x0124), (0x0127, 0x0126), (0x0129, 0x0128), (0x012B, 0x012A),
    (0x012D, 0x012C), (0x012F, 0x012E), (0x0133, 0x0132), (0x0135, 0x0134), (0x0137, 0x0136), (0x013A, 0x0139),
    (0x013C, 0x013B), (0x013E, 0x013D), (0x0140, 0x013F), (0x0142, 0x0141), (0x0144, 0x0143), (0x0146, 0x0145),
    (0x0148, 0x0147), (0x014B, 0x014A), (0x014D, 0x014C), (0x014F, 0x014E), (0x0151, 0x0150), (0x0153, 0x0152),
    (0x0155, 0x0154), (0x0157, 0x0156), (0x0159, 0x0158), (0x015B, 0x015A), (0x015D, 0x015C), (0x015F, 0x015E),
    (0x0161, 0x0160), (0x0163, 0x0162), (0x0165, 0x0164), (0x0167, 0x0166), (0x0169, 0x0168), (0x016B, 0x016A),
    (0x016D, 0x016C), (0x016F, 0x016E), (0x0171, 0x0170), (0x0173, 0x0172), (0x0175, 0x0174), (0x0177, 0x0176),
    (0x017A, 0x0179), (0x017C, 0x017B), (0x017E, 0x017D), (0x0180, 0x0243), (0x0183, 0x0182), (0x0185, 0x0184),
    (0x0188, 0x0187), (0x018C, 0x018B), (0x0192, 0x0191), (0x0195, 0x01F6), (0x0199, 0x0198), (0x019A, 0x023D),
    (0x019B, 0xA7DC), (0x019E, 0x0220), (0x01A1, 0x01A0), (0x01A3, 0x01A2), (0x01A5, 0x01A4), (0x01A8, 0x01A7),
    (0x01AD, 0x01AC), (0x01B0, 0x01AF), (0x01B4, 0x01B3), (0x01B6, 0x01B5), (0x01B9, 0x01B8), (0x01BD, 0x01BC),
    (0x01BF, 0x01F7), (0x01C5, 0x01C4), (0x01C6, 0x01C4), (0x01C8, 0x01C7), (0x01C9, 0x01C7), (0x01CB, 0x01CA),
    (0x01CC, 0x01CA), (0x01CE, 0x01CD), (0x01D0, 0x01CF), (0x01D2, 0x01D1), (0x01D4, 0x01D3), (0x01D6, 0x01D5),
    (0x01D8, 0x01D7), (0x01DA, 0x01D9), (0x01DC, 0x01DB), (0x01DD, 0x018E), (0x01DF, 0x01DE), (0x01E1, 0x01E0),
    (0x01E3, 0x01E2), (0x01E5, 0x01E4), (0x01E7, 0x01E6), (0x01E9, 0x01E8), (0x01EB, 0x01EA), (0x01ED, 0x01EC),
    (0x01EF, 0x01EE), (0x01F2, 0x01F1), (0x01F3, 0x01F1), (0x01F5, 0x01F4), (0x01F9, 0x01F8), (0x01FB, 0x01FA),
    (0x01FD, 0x01FC), (0x01FF, 0x01FE), (0x0201, 0x0200), (0x0203, 0x0202), (0x0205, 0x0204), (0x0207, 0x0206),
    (0x0209, 0x0208), (0x020B, 0x020A), (0x020D, 0x020C), (0x020F, 0x020E), (0x0211, 0x0210), (0x0213, 0x0212),
    (0x0215, 0x0214), (0x0217, 0x0216), (0x0219, 0x0218), (0x021B, 0x021A), (0x021D, 0x021C), (0x021F, 0x021E),
    (0x0223, 0x0222), (0x0225, 0x0224), (0x0227, 0x0226), (0x0229, 0x0228), (0x022B, 0x022A), (0x022D, 0x022C),
    (0x022F, 0x022E), (0x0231, 0x0230), (0x0233, 0x0232), (0x023C, 0x023B), (0x023F, 0x2C7E), (0x0240, 0x2C7F),
    (0x0242, 0x0241), (0x0247, 0x0246), (0x0249, 0x0248), (0x024B, 0x024A), (0x024D, 0x024C), (0x024F, 0x024E),
    (0x0250, 0x2C6F), (0x0251, 0x2C6D), (0x0252, 0x2C70), (0x0253, 0x0181), (0x0254, 0x0186), (0x0256, 0x0189),
    (0x0257, 0x018A), (0x0259, 0x018F), (0x025B, 0x0190), (0x025C, 0xA7AB), (0x0260, 0x0193), (0x0261, 0xA7AC),
    (0x0263, 0x0194), (0x0264, 0xA7CB), (0x0265, 0xA78D), (0x0266, 0xA7AA), (0x0268, 0x0197), (0x0269, 0x0196),
    (0x026A, 0xA7AE), (0x026B, 0x2C62), (0x026C, 0xA7AD), (0x026F, 0x019C), (0x0271, 0x2C6E), (0x0272, 0x019D),
    (0x0275, 0x019F), (0x027D, 0x2C64), (0x0280, 0x01A6), (0x0282, 0xA7C5), (0x0283, 0x01A9), (0x0287, 0xA7B1),
    (0x0288, 0x01AE), (0x0289, 0x0244), (0x028A, 0x01B1), (0x028B, 0x01B2), (0x028C, 0x0245), (0x0292, 0x01B7),
    (0x029D, 0xA7B2), (0x029E, 0xA7B0), (0x0345, 0x0399), (0x0371, 0x0370), (0x0373, 0x0372), (0x0377, 0x0376),
    (0x037B, 0x03FD), (0x037C, 0x03FE), (0x037D, 0x03FF), (0x03AC, 0x0386), (0x03AD, 0x0388), (0x03AE, 0x0389),
    (0x03AF, 0x038A), (0x03B1, 0x0391), (0x03B2, 0x0392), (0x03B3, 0x0393), (0x03B4, 0x0394), (0x03B5, 0x0395),
    (0x03B6, 0x0396), (0x03B7, 0x0397), (0x03B8, 0x0398), (0x03B9, 0x0399), (0x03BA, 0x039A), (0x03BB, 0x039B),
    (0x03BC, 0x039C), (0x03BD, 0x039D), (0x03BE, 0x039E), (0x03BF, 0x039F), (0x03C0, 0x03A0), (0x03C1, 0x03A1),
    (0x03C2, 0x03A3), (0x03C3, 0x03A3), (0x03C4, 0x03A4), (0x03C5, 0x03A5), (0x03C6, 0x03A6), (0x03C7, 0x03A7),
    (0x03C8, 0x03A8), (0x03C9, 0x03A9), (0x03CA, 0x03AA), (0x03CB, 0x03AB), (0x03CC, 0x038C), (0x03CD, 0x038E),
    (0x03CE, 0x038F), (0x03D0, 0x0392), (0x03D1, 0x0398), (0x03D5, 0x03A6), (0x03D6, 0x03A0), (0x03D7, 0x03CF),
    (0x03D9, 0x03D8), (0x03DB, 0x03DA), (0x03DD, 0x03DC), (0x03DF, 0x03DE), (0x03E1, 0x03E0), (0x03E3, 0x03E2),
    (0x03E5, 0x03E4), (0x03E7, 0x03E6), (0x03E9, 0x03E8), (0x03EB, 0x03EA), (0x03ED, 0x03EC), (0x03EF, 0x03EE),
    (0x03F0, 0x039A), (0x03F1, 0x03A1), (0x03F2, 0x03F9), (0x03F3, 0x037F), (0x03F5, 0x0395), (0x03F8, 0x03F7),
    (0x03FB, 0x03FA), (0x0430, 0x0410), (0x0431, 0x0411), (0x0432, 0x0412), (0x0433, 0x0413), (0x0434, 0x0414),
    (0x0435, 0x0415), (0x0436, 0x0416), (0x0437, 0x0417), (0x0438, 0x0418), (0x0439, 0x0419), (0x043A, 0x041A),
    (0x043B, 0x041B), (0x043C, 0x041C), (0x043D, 0x041D), (0x043E, 0x041E), (0x043F, 0x041F), (0x0440, 0x0420),
    (0x0441, 0x0421), (0x0442, 0x0422), (0x0443, 0x0423), (0x0444, 0x0424), (0x0445, 0x0425), (0x0446, 0x0426),
    (0x0447, 0x0427), (0x0448, 0x0428), (0x0449, 0x0429), (0x044A, 0x042A), (0x044B, 0x042B), (0x044C, 0x042C),
    (0x044D, 0x042D), (0x044E, 0x042E), (0x044F, 0x042F), (0x0450, 0x0400), (0x0451, 0x0401), (0x0452, 0x0402),
    (0x0453, 0x0403), (0x0454, 0x0404), (0x0455, 0x0405), (0x0456, 0x0406), (0x0457, 0x0407), (0x0458, 0x0408),
    (0x0459, 0x0409), (0x045A, 0x040A), (0x045B, 0x040B), (0x045C, 0x040C), (0x045D, 0x040D), (0x045E, 0x040E),
    (0x045F, 0x040F), (0x0461, 0x0460), (0x0463, 0x0462), (0x0465, 0x0464), (0x0467, 0x0466), (0x0469, 0x0468),
    (0x046B, 0x046A), (0x046D, 0x046C), (0x046F, 0x046E), (0x0471, 0x0470), (0x0473, 0x0472), (0x0475, 0x0474),
    (0x0477, 0x0476), (0x0479, 0x0478), (0x047B, 0x047A), (0x047D, 0x047C), (0x047F, 0x047E), (0x0481, 0x0480),
    (0x048B, 0x048A), (0x048D, 0x048C), (0x048F, 0x048E), (0x0491, 0x0490), (0x0493, 0x0492), (0x0495, 0x0494),
    (0x0497, 0x0496), (0x0499, 0x0498), (0x049B, 0x049A), (0x049D, 0x049C), (0x049F, 0x049E), (0x04A1, 0x04A0),
    (0x04A3, 0x04A2), (0x04A5, 0x04A4), (0x04A7, 0x04A6), (0x04A9, 0x04A8), (0x04AB, 0x04AA), (0x04AD, 0x04AC),
    (0x04AF, 0x04AE), (0x04B1, 0x04B0), (0x04B3, 0x04B2), (0x04B5, 0x04B4), (0x04B7, 0x04B6), (0x04B9, 0x04B8),
    (0x04BB, 0x04BA), (0x04BD, 0x04BC), (0x04BF, 0x04BE), (0x04C2, 0x04C1), (0x04C4, 0x04C3), (0x04C6, 0x04C5),
    (0x04C8, 0x04C7), (0x04CA, 0x04C9), (0x04CC, 0x04CB), (0x04CE, 0x04CD), (0x04CF, 0x04C0), (0x04D1, 0x04D0),
    (0x04D3, 0x04D2), (0x04D5, 0x04D4), (0x04D7, 0x04D6), (0x04D9, 0x04D8), (0x04DB, 0x04DA), (0x04DD, 0x04DC),
    (0x04DF, 0x04DE), (0x04E1, 0x04E0), (0x04E3, 0x04E2), (0x04E5, 0x04E4), (0x04E7, 0x04E6), (0x04E9, 0x04E8),
    (0x04EB, 0x04EA), (0x04ED, 0x04EC), (0x04EF, 0x04EE), (0x04F1, 0x04F0), (0x04F3, 0x04F2), (0x04F5, 0x04F4),
    (0x04F7, 0x04F6), (0x04F9, 0x04F8), (0x04FB, 0x04FA), (0x04FD, 0x04FC), (0x04FF, 0x04FE), (0x0501, 0x0500),
    (0x0503, 0x0502), (0x0505, 0x0504), (0x0507, 0x0506), (0x0509, 0x0508), (0x050B, 0x050A), (0x050D, 0x050C),
    (0x050F, 0x050E), (0x0511, 0x0510), (0x0513, 0x0512), (0x0515, 0x0514), (0x0517, 0x0516), (0x0519, 0x0518),
    (0x051B, 0x051A), (0x051D, 0x051C), (0x051F, 0x051E), (0x0521, 0x0520), (0x0523, 0x0522), (0x0525, 0x0524),
    (0x0527, 0x0526), (0x0529, 0x0528), (0x052B, 0x052A), (0x052D, 0x052C), (0x052F, 0x052E), (0x0561, 0x0531),
    (0x0562, 0x0532), (0x0563, 0x0533), (0x0564, 0x0534), (0x0565, 0x0535), (0x0566, 0x0536), (0x0567, 0x0537),
    (0x0568, 0x0538), (0x0569, 0x0539), (0x056A, 0x053A), (0x056B, 0x053B), (0x056C, 0x053C), (0x056D, 0x053D),
    (0x056E, 0x053E), (0x056F, 0x053F), (0x0570, 0x0540), (0x0571, 0x0541), (0x0572, 0x0542), (0x0573, 0x0543),
    (0x0574, 0x0544), (0x0575, 0x0545), (0x0576, 0x0546), (0x0577, 0x0547), (0x0578, 0x0548), (0x0579, 0x0549),
    (0x057A, 0x054A), (0x057B, 0x054B), (0x057C, 0x054C), (0x057D, 0x054D), (0x057E, 0x054E), (0x057F, 0x054F),
    (0x0580, 0x0550), (0x0581, 0x0551), (0x0582, 0x0552), (0x0583, 0x0553), (0x0584, 0x0554), (0x0585, 0x0555),
    (0x0586, 0x0556), (0x10D0, 0x1C90), (0x10D1, 0x1C91), (0x10D2, 0x1C92), (0x10D3, 0x1C93), (0x10D4, 0x1C94),
    (0x10D5, 0x1C95), (0x10D6, 0x1C96), (0x10D7, 0x1C97), (0x10D8, 0x1C98), (0x10D9, 0x1C99), (0x10DA, 0x1C9A),
    (0x10DB, 0x1C9B), (0x10DC, 0x1C9C), (0x10DD, 0x1C9D), (0x10DE, 0x1C9E), (0x10DF, 0x1C9F), (0x10E0, 0x1CA0),
    (0x10E1, 0x1CA1), (0x10E2, 0x1CA2), (0x10E3, 0x1CA3), (0x10E4, 0x1CA4), (0x10E5, 0x1CA5), (0x10E6, 0x1CA6),
    (0x10E7, 0x1CA7), (0x10E8, 0x1CA8), (0x10E9, 0x1CA9), (0x10EA, 0x1CAA), (0x10EB, 0x1CAB), (0x10EC, 0x1CAC),
    (0x10ED, 0x1CAD), (0x10EE, 0x1CAE), (0x10EF, 0x1CAF), (0x10F0, 0x1CB0), (0x10F1, 0x1CB1), (0x10F2, 0x1CB2),
    (0x10F3, 0x1CB3), (0x10F4, 0x1CB4), (0x10F5, 0x1CB5), (0x10F6, 0x1CB6), (0x10F7, 0x1CB7), (0x10F8, 0x1CB8),
    (0x10F9, 0x1CB9), (0x10FA, 0x1CBA), (0x10FD, 0x1CBD), (0x10FE, 0x1CBE), (0x10FF, 0x1CBF), (0x13F8, 0x13F0),
    (0x13F9, 0x13F1), (0x13FA, 0x13F2), (0x13FB, 0x13F3), (0x13FC, 0x13F4), (0x13FD, 0x13F5), (0x1C80, 0x0412),
    (0x1C81, 0x0414), (0x1C82, 0x041E), (0x1C83, 0x0421), (0x1C84, 0x0422), (0x1C85, 0x0422), (0x1C86, 0x042A),
    (0x1C87, 0x0462), (0x1C88, 0xA64A), (0x1C8A, 0x1C89), (0x1D79, 0xA77D), (0x1D7D, 0x2C63), (0x1D8E, 0xA7C6),
    (0x1E01, 0x1E00), (0x1E03, 0x1E02), (0x1E05, 0x1E04), (0x1E07, 0x1E06), (0x1E09, 0x1E08), (0x1E0B, 0x1E0A),
    (0x1E0D, 0x1E0C), (0x1E0F, 0x1E0E), (0x1E11, 0x1E10), (0x1E13, 0x1E12), (0x1E15, 0x1E14), (0x1E17, 0x1E16),
    (0x1E19, 0x1E18), (0x1E1B, 0x1E1A), (0x1E1D, 0x1E1C), (0x1E1F, 0x1E1E), (0x1E21, 0x1E20), (0x1E23, 0x1E22),
    (0x1E25, 0x1E24), (0x1E27, 0x1E26), (0x1E29, 0x1E28), (0x1E2B, 0x1E2A), (0x1E2D, 0x1E2C), (0x1E2F, 0x1E2E),
    (0x1E31, 0x1E30), (0x1E33, 0x1E32), (0x1E35, 0x1E34), (0x1E37, 0x1E36), (0x1E39, 0x1E38), (0x1E3B, 0x1E3A),
    (0x1E3D, 0x1E3C), (0x1E3F, 0x1E3E), (0x1E41, 0x1E40), (0x1E43, 0x1E42), (0x1E45, 0x1E44), (0x1E47, 0x1E46),
    (0x1E49, 0x1E48), (0x1E4B, 0x1E4A), (0x1E4D, 0x1E4C), (0x1E4F, 0x1E4E), (0x1E51, 0x1E50), (0x1E53, 0x1E52),
    (0x1E55, 0x1E54), (0x1E57, 0x1E56), (0x1E59, 0x1E58), (0x1E5B, 0x1E5A), (0x1E5D, 0x1E5C), (0x1E5F, 0x1E5E),
    (0x1E61, 0x1E60), (0x1E63, 0x1E62), (0x1E65, 0x1E64), (0x1E67, 0x1E66), (0x1E69, 0x1E68), (0x1E6B, 0x1E6A),
    (0x1E6D, 0x1E6C), (0x1E6F, 0x1E6E), (0x1E71, 0x1E70), (0x1E73, 0x1E72), (0x1E75, 0x1E74), (0x1E77, 0x1E76),
    (0x1E79, 0x1E78), (0x1E7B, 0x1E7A), (0x1E7D, 0x1E7C), (0x1E7F, 0x1E7E), (0x1E81, 0x1E80), (0x1E83, 0x1E82),
    (0x1E85, 0x1E84), (0x1E87, 0x1E86), (0x1E89, 0x1E88), (0x1E8B, 0x1E8A), (0x1E8D, 0x1E8C), (0x1E8F, 0x1E8E),
    (0x1E91, 0x1E90), (0x1E93, 0x1E92), (0x1E95, 0x1E94), (0x1E9B, 0x1E60), (0x1EA1, 0x1EA0), (0x1EA3, 0x1EA2),
    (0x1EA5, 0x1EA4), (0x1EA7, 0x1EA6), (0x1EA9, 0x1EA8), (0x1EAB, 0x1EAA), (0x1EAD, 0x1EAC), (0x1EAF, 0x1EAE),
    (0x1EB1, 0x1EB0), (0x1EB3, 0x1EB2), (0x1EB5, 0x1EB4), (0x1EB7, 0x1EB6), (0x1EB9, 0x1EB8), (0x1EBB, 0x1EBA),
    (0x1EBD, 0x1EBC), (0x1EBF, 0x1EBE), (0x1EC1, 0x1EC0), (0x1EC3, 0x1EC2), (0x1EC5, 0x1EC4), (0x1EC7, 0x1EC6),
    (0x1EC9, 0x1EC8), (0x1ECB, 0x1ECA), (0x1ECD, 0x1ECC), (0x1ECF, 0x1ECE), (0x1ED1, 0x1ED0), (0x1ED3, 0x1ED2),
    (0x1ED5, 0x1ED4), (0x1ED7, 0x1ED6), (0x1ED9, 0x1ED8), (0x1EDB, 0x1EDA), (0x1EDD, 0x1EDC), (0x1EDF, 0x1EDE),
    (0x1EE1, 0x1EE0), (0x1EE3, 0x1EE2), (0x1EE5, 0x1EE4), (0x1EE7, 0x1EE6), (0x1EE9, 0x1EE8), (0x1EEB, 0x1EEA),
    (0x1EED, 0x1EEC), (0x1EEF, 0x1EEE), (0x1EF1, 0x1EF0), (0x1EF3, 0x1EF2), (0x1EF5, 0x1EF4), (0x1EF7, 0x1EF6),
    (0x1EF9, 0x1EF8), (0x1EFB, 0x1EFA), (0x1EFD, 0x1EFC), (0x1EFF, 0x1EFE), (0x1F00, 0x1F08), (0x1F01, 0x1F09),
    (0x1F02, 0x1F0A), (0x1F03, 0x1F0B), (0x1F04, 0x1F0C), (0x1F05, 0x1F0D), (0x1F06, 0x1F0E), (0x1F07, 0x1F0F),
    (0x1F10, 0x1F18), (0x1F11, 0x1F19), (0x1F12, 0x1F1A), (0x1F13, 0x1F1B), (0x1F14, 0x1F1C), (0x1F15, 0x1F1D),
    (0x1F20, 0x1F28), (0x1F21, 0x1F29), (0x1F22, 0x1F2A), (0x1F23, 0x1F2B), (0x1F24, 0x1F2C), (0x1F25, 0x1F2D),
    (0x1F26, 0x1F2E), (0x1F27, 0x1F2F), (0x1F30, 0x1F38), (0x1F31, 0x1F39), (0x1F32, 0x1F3A), (0x1F33, 0x1F3B),
    (0x1F34, 0x1F3C), (0x1F35, 0x1F3D), (0x1F36, 0x1F3E), (0x1F37, 0x1F3F), (0x1F40, 0x1F48), (0x1F41, 0x1F49),
    (0x1F42, 0x1F4A), (0x1F43, 0x1F4B), (0x1F44, 0x1F4C), (0x1F45, 0x1F4D), (0x1F51, 0x1F59), (0x1F53, 0x1F5B),
    (0x1F55, 0x1F5D), (0x1F57, 0x1F5F), (0x1F60, 0x1F68), (0x1F61, 0x1F69), (0x1F62, 0x1F6A), (0x1F63, 0x1F6B),
    (0x1F64, 0x1F6C), (0x1F65, 0x1F6D), (0x1F66, 0x1F6E), (0x1F67, 0x1F6F), (0x1F70, 0x1FBA), (0x1F71, 0x1FBB),
    (0x1F72, 0x1FC8), (0x1F73, 0x1FC9), (0x1F74, 0x1FCA), (0x1F75, 0x1FCB), (0x1F76, 0x1FDA), (0x1F77, 0x1FDB),
    (0x1F78, 0x1FF8), (0x1F79, 0x1FF9), (0x1F7A, 0x1FEA), (0x1F7B, 0x1FEB), (0x1F7C, 0x1FFA), (0x1F7D, 0x1FFB),
    (0x1FB0, 0x1FB8), (0x1FB1, 0x1FB9), (0x1FBE, 0x0399), (0x1FD0, 0x1FD8), (0x1FD1, 0x1FD9), (0x1FE0, 0x1FE8),
    (0x1FE1, 0x1FE9), (0x1FE5, 0x1FEC), (0x214E, 0x2132), (0x2170, 0x2160), (0x2171, 0x2161), (0x2172, 0x2162),
    (0x2173, 0x2163), (0x2174, 0x2164), (0x2175, 0x2165), (0x2176, 0x2166), (0x2177, 0x2167), (0x2178, 0x2168),
    (0x2179, 0x2169), (0x217A, 0x216A), (0x217B, 0x216B), (0x217C, 0x216C), (0x217D, 0x216D), (0x217E, 0x216E),
    (0x217F, 0x216F), (0x2184, 0x2183), (0x24D0, 0x24B6), (0x24D1, 0x24B7), (0x24D2, 0x24B8), (0x24D3, 0x24B9),
    (0x24D4, 0x24BA), (0x24D5, 0x24BB), (0x24D6, 0x24BC), (0x24D7, 0x24BD), (0x24D8, 0x24BE), (0x24D9, 0x24BF),
    (0x24DA, 0x24C0), (0x24DB, 0x24C1), (0x24DC, 0x24C2), (0x24DD, 0x24C3), (0x24DE, 0x24C4), (0x24DF, 0x24C5),
    (0x24E0, 0x24C6), (0x24E1, 0x24C7), (0x24E2, 0x24C8), (0x24E3, 0x24C9), (0x24E4, 0x24CA), (0x24E5, 0x24CB),
    (0x24E6, 0x24CC), (0x24E7, 0x24CD), (0x24E8, 0x24CE), (0x24E9, 0x24CF), (0x2C30, 0x2C00), (0x2C31, 0x2C01),
    (0x2C32, 0x2C02), (0x2C33, 0x2C03), (0x2C34, 0x2C04), (0x2C35, 0x2C05), (0x2C36, 0x2C06), (0x2C37, 0x2C07),
    (0x2C38, 0x2C08), (0x2C39, 0x2C09), (0x2C3A, 0x2C0A), (0x2C3B, 0x2C0B), (0x2C3C, 0x2C0C), (0x2C3D, 0x2C0D),
    (0x2C3E, 0x2C0E), (0x2C3F, 0x2C0F), (0x2C40, 0x2C10), (0x2C41, 0x2C11), (0x2C42, 0x2C12), (0x2C43, 0x2C13),
    (0x2C44, 0x2C14), (0x2C45, 0x2C15), (0x2C46, 0x2C16), (0x2C47, 0x2C17), (0x2C48, 0x2C18), (0x2C49, 0x2C19),
    (0x2C4A, 0x2C1A), (0x2C4B, 0x2C1B), (0x2C4C, 0x2C1C), (0x2C4D, 0x2C1D), (0x2C4E, 0x2C1E), (0x2C4F, 0x2C1F),
    (0x2C50, 0x2C20), (0x2C51, 0x2C21), (0x2C52, 0x2C22), (0x2C53, 0x2C23), (0x2C54, 0x2C24), (0x2C55, 0x2C25),
    (0x2C56, 0x2C26), (0x2C57, 0x2C27), (0x2C58, 0x2C28), (0x2C59, 0x2C29), (0x2C5A, 0x2C2A), (0x2C5B, 0x2C2B),
    (0x2C5C, 0x2C2C), (0x2C5D, 0x2C2D), (0x2C5E, 0x2C2E), (0x2C5F, 0x2C2F), (0x2C61, 0x2C60), (0x2C65, 0x023A),
    (0x2C66, 0x023E), (0x2C68, 0x2C67), (0x2C6A, 0x2C69), (0x2C6C, 0x2C6B), (0x2C73, 0x2C72), (0x2C76, 0x2C75),
    (0x2C81, 0x2C80), (0x2C83, 0x2C82), (0x2C85, 0x2C84), (0x2C87, 0x2C86), (0x2C89, 0x2C88), (0x2C8B, 0x2C8A),
    (0x2C8D, 0x2C8C), (0x2C8F, 0x2C8E), (0x2C91, 0x2C90), (0x2C93, 0x2C92), (0x2C95, 0x2C94), (0x2C97, 0x2C96),
    (0x2C99, 0x2C98), (0x2C9B, 0x2C9A), (0x2C9D, 0x2C9C), (0x2C9F, 0x2C9E), (0x2CA1, 0x2CA0), (0x2CA3, 0x2CA2),
    (0x2CA5, 0x2CA4), (0x2CA7, 0x2CA6), (0x2CA9, 0x2CA8), (0x2CAB, 0x2CAA), (0x2CAD, 0x2CAC), (0x2CAF, 0x2CAE),
    (0x2CB1, 0x2CB0), (0x2CB3, 0x2CB2), (0x2CB5, 0x2CB4), (0x2CB7, 0x2CB6), (0x2CB9, 0x2CB8), (0x2CBB, 0x2CBA),
    (0x2CBD, 0x2CBC), (0x2CBF, 0x2CBE), (0x2CC1, 0x2CC0), (0x2CC3, 0x2CC2), (0x2CC5, 0x2CC4), (0x2CC7, 0x2CC6),
    (0x2CC9, 0x2CC8), (0x2CCB, 0x2CCA), (0x2CCD, 0x2CCC), (0x2CCF, 0x2CCE), (0x2CD1, 0x2CD0), (0x2CD3, 0x2CD2),
    (0x2CD5, 0x2CD4), (0x2CD7, 0x2CD6), (0x2CD9, 0x2CD8), (0x2CDB, 0x2CDA), (0x2CDD, 0x2CDC), (0x2CDF, 0x2CDE),
    (0x2CE1, 0x2CE0), (0x2CE3, 0x2CE2), (0x2CEC, 0x2CEB), (0x2CEE, 0x2CED), (0x2CF3, 0x2CF2), (0x2D00, 0x10A0),
    (0x2D01, 0x10A1), (0x2D02, 0x10A2), (0x2D03, 0x10A3), (0x2D04, 0x10A4), (0x2D05, 0x10A5), (0x2D06, 0x10A6),
    (0x2D07, 0x10A7), (0x2D08, 0x10A8), (0x2D09, 0x10A9), (0x2D0A, 0x10AA), (0x2D0B, 0x10AB), (0x2D0C, 0x10AC),
    (0x2D0D, 0x10AD), (0x2D0E, 0x10AE), (0x2D0F, 0x10AF), (0x2D10, 0x10B0), (0x2D11, 0x10B1), (0x2D12, 0x10B2),
    (0x2D13, 0x10B3), (0x2D14, 0x10B4), (0x2D15, 0x10B5), (0x2D16, 0x10B6), (0x2D17, 0x10B7), (0x2D18, 0x10B8),
    (0x2D19, 0x10B9), (0x2D1A, 0x10BA), (0x2D1B, 0x10BB), (0x2D1C, 0x10BC), (0x2D1D, 0x10BD), (0x2D1E, 0x10BE),
    (0x2D1F, 0x10BF), (0x2D20, 0x10C0), (0x2D21, 0x10C1), (0x2D22, 0x10C2), (0x2D23, 0x10C3), (0x2D24, 0x10C4),
    (0x2D25, 0x10C5), (0x2D27, 0x10C7), (0x2D2D, 0x10CD), (0xA641, 0xA640), (0xA643, 0xA642), (0xA645, 0xA644),
    (0xA647, 0xA646), (0xA649, 0xA648), (0xA64B, 0xA64A), (0xA64D, 0xA64C), (0xA64F, 0xA64E), (0xA651, 0xA650),
    (0xA653, 0xA652), (0xA655, 0xA654), (0xA657, 0xA656), (0xA659, 0xA658), (0xA65B, 0xA65A), (0xA65D, 0xA65C),
    (0xA65F, 0xA65E), (0xA661, 0xA660), (0xA663, 0xA662), (0xA665, 0xA664), (0xA667, 0xA666), (0xA669, 0xA668),
    (0xA66B, 0xA66A), (0xA66D, 0xA66C), (0xA681, 0xA680), (0xA683, 0xA682), (0xA685, 0xA684), (0xA687, 0xA686),
    (0xA689, 0xA688), (0xA68B, 0xA68A), (0xA68D, 0xA68C), (0xA68F, 0xA68E), (0xA691, 0xA690), (0xA693, 0xA692),
    (0xA695, 0xA694), (0xA697, 0xA696), (0xA699, 0xA698), (0xA69B, 0xA69A), (0xA723, 0xA722), (0xA725, 0xA724),
    (0xA727, 0xA726), (0xA729, 0xA728), (0xA72B, 0xA72A), (0xA72D, 0xA72C), (0xA72F, 0xA72E), (0xA733, 0xA732),
    (0xA735, 0xA734), (0xA737, 0xA736), (0xA739, 0xA738), (0xA73B, 0xA73A), (0xA73D, 0xA73C), (0xA73F, 0xA73E),
    (0xA741, 0xA740), (0xA743, 0xA742), (0xA745, 0xA744), (0xA747, 0xA746), (0xA749, 0xA748), (0xA74B, 0xA74A),
    (0xA74D, 0xA74C), (0xA74F, 0xA74E), (0xA751, 0xA750), (0xA753, 0xA752), (0xA755, 0xA754), (0xA757, 0xA756),
    (0xA759, 0xA758), (0xA75B, 0xA75A), (0xA75D, 0xA75C), (0xA75F, 0xA75E), (0xA761, 0xA760), (0xA763, 0xA762),
    (0xA765, 0xA764), (0xA767, 0xA766), (0xA769, 0xA768), (0xA76B, 0xA76A), (0xA76D, 0xA76C), (0xA76F, 0xA76E),
    (0xA77A, 0xA779), (0xA77C, 0xA77B), (0xA77F, 0xA77E), (0xA781, 0xA780), (0xA783, 0xA782), (0xA785, 0xA784),
    (0xA787, 0xA786), (0xA78C, 0xA78B), (0xA791, 0xA790), (0xA793, 0xA792), (0xA794, 0xA7C4), (0xA797, 0xA796),
    (0xA799, 0xA798), (0xA79B, 0xA79A), (0xA79D, 0xA79C), (0xA79F, 0xA79E), (0xA7A1, 0xA7A0), (0xA7A3, 0xA7A2),
    (0xA7A5, 0xA7A4), (0xA7A7, 0xA7A6), (0xA7A9, 0xA7A8), (0xA7B5, 0xA7B4), (0xA7B7, 0xA7B6), (0xA7B9, 0xA7B8),
    (0xA7BB, 0xA7BA), (0xA7BD, 0xA7BC), (0xA7BF, 0xA7BE), (0xA7C1, 0xA7C0), (0xA7C3, 0xA7C2), (0xA7C8, 0xA7C7),
    (0xA7CA, 0xA7C9), (0xA7CD, 0xA7CC), (0xA7D1, 0xA7D0), (0xA7D7, 0xA7D6), (0xA7D9, 0xA7D8), (0xA7DB, 0xA7DA),
    (0xA7F6, 0xA7F5), (0xAB53, 0xA7B3), (0xAB70, 0x13A0), (0xAB71, 0x13A1), (0xAB72, 0x13A2), (0xAB73, 0x13A3),
    (0xAB74, 0x13A4), (0xAB75, 0x13A5), (0xAB76, 0x13A6), (0xAB77, 0x13A7), (0xAB78, 0x13A8), (0xAB79, 0x13A9),
    (0xAB7A, 0x13AA), (0xAB7B, 0x13AB), (0xAB7C, 0x13AC), (0xAB7D, 0x13AD), (0xAB7E, 0x13AE), (0xAB7F, 0x13AF),
    (0xAB80, 0x13B0), (0xAB81, 0x13B1), (0xAB82, 0x13B2), (0xAB83, 0x13B3), (0xAB84, 0x13B4), (0xAB85, 0x13B5),
    (0xAB86, 0x13B6), (0xAB87, 0x13B7), (0xAB88, 0x13B8), (0xAB89, 0x13B9), (0xAB8A, 0x13BA), (0xAB8B, 0x13BB),
    (0xAB8C, 0x13BC), (0xAB8D, 0x13BD), (0xAB8E, 0x13BE), (0xAB8F, 0x13BF), (0xAB90, 0x13C0), (0xAB91, 0x13C1),
    (0xAB92, 0x13C2), (0xAB93, 0x13C3), (0xAB94, 0x13C4), (0xAB95, 0x13C5), (0xAB96, 0x13C6), (0xAB97, 0x13C7),
    (0xAB98, 0x13C8), (0xAB99, 0x13C9), (0xAB9A, 0x13CA), (0xAB9B, 0x13CB), (0xAB9C, 0x13CC), (0xAB9D, 0x13CD),
    (0xAB9E, 0x13CE), (0xAB9F, 0x13CF), (0xABA0, 0x13D0), (0xABA1, 0x13D1), (0xABA2, 0x13D2), (0xABA3, 0x13D3),
    (0xABA4, 0x13D4), (0xABA5, 0x13D5), (0xABA6, 0x13D6), (0xABA7, 0x13D7), (0xABA8, 0x13D8), (0xABA9, 0x13D9),
    (0xABAA, 0x13DA), (0xABAB, 0x13DB), (0xABAC, 0x13DC), (0xABAD, 0x13DD), (0xABAE, 0x13DE), (0xABAF, 0x13DF),
    (0xABB0, 0x13E0), (0xABB1, 0x13E1), (0xABB2, 0x13E2), (0xABB3, 0x13E3), (0xABB4, 0x13E4), (0xABB5, 0x13E5),
    (0xABB6, 0x13E6), (0xABB7, 0x13E7), (0xABB8, 0x13E8), (0xABB9, 0x13E9), (0xABBA, 0x13EA), (0xABBB, 0x13EB),
    (0xABBC, 0x13EC), (0xABBD, 0x13ED), (0xABBE, 0x13EE), (0xABBF, 0x13EF), (0xFF41, 0xFF21), (0xFF42, 0xFF22),
    (0xFF43, 0xFF23), (0xFF44, 0xFF24), (0xFF45, 0xFF25), (0xFF46, 0xFF26), (0xFF47, 0xFF27), (0xFF48, 0xFF28),
    (0xFF49, 0xFF29), (0xFF4A, 0xFF2A), (0xFF4B, 0xFF2B), (0xFF4C, 0xFF2C), (0xFF4D, 0xFF2D), (0xFF4E, 0xFF2E),
    (0xFF4F, 0xFF2F), (0xFF50, 0xFF30), (0xFF51, 0xFF31), (0xFF52, 0xFF32), (0xFF53, 0xFF33), (0xFF54, 0xFF34),
    (0xFF55, 0xFF35), (0xFF56, 0xFF36), (0xFF57, 0xFF37), (0xFF58, 0xFF38), (0xFF59, 0xFF39), (0xFF5A, 0xFF3A),
];

fn canonicalize(u: u16) -> u16 {
    if u < 128 {
        return if (0x61..=0x7A).contains(&u) { u - 32 } else { u };
    }
    match NODE_UNICODE16_CANON.binary_search_by_key(&u, |&(k, _)| k) {
        Ok(i) => NODE_UNICODE16_CANON[i].1,
        Err(_) => u,
    }
}

/// Compile a parsed character class into its canonicalized membership set.
fn build_class(negated: bool, items: Vec<ClassItem>, ci: bool) -> Node {
    let mut chars: HashSet<u16> = HashSet::new();
    let mut escapes: Vec<ClassItem> = Vec::new();
    for item in items {
        match item {
            ClassItem::Range(lo, hi) => {
                for v in lo..=hi {
                    chars.insert(if ci { canonicalize(v) } else { v });
                }
            }
            other => escapes.push(other),
        }
    }
    Node::Class { negated, ci, chars, escapes }
}

struct Parser {
    pat: Vec<u16>,
    pos: usize,
    ci: bool,
}

impl Parser {
    fn peek(&self) -> Option<u16> {
        self.pat.get(self.pos).copied()
    }
    fn peek_n(&self, n: usize) -> Option<u16> {
        self.pat.get(self.pos + n).copied()
    }
    fn next(&mut self) -> Option<u16> {
        let c = self.peek()?;
        self.pos += 1;
        Some(c)
    }
    fn parse_alt(&mut self) -> Result<Node, String> {
        let mut branches = vec![self.parse_seq()?];
        while self.peek() == Some(u_ch('|')) {
            self.pos += 1;
            branches.push(self.parse_seq()?);
        }
        if branches.len() == 1 {
            Ok(branches.remove(0))
        } else {
            Ok(Node::Alt(branches))
        }
    }
    fn parse_seq(&mut self) -> Result<Node, String> {
        let mut items: Vec<Node> = Vec::new();
        while let Some(c) = self.peek() {
            if c == u_ch(')') || c == u_ch('|') {
                break;
            }
            items.push(self.parse_term()?);
        }
        if items.is_empty() {
            Ok(Node::Empty)
        } else if items.len() == 1 {
            Ok(items.remove(0))
        } else {
            Ok(Node::Seq(items))
        }
    }
    fn parse_term(&mut self) -> Result<Node, String> {
        let atom = self.parse_atom()?;
        let quant: Option<(usize, Option<usize>)> = match self.peek() {
            Some(c) if c == u_ch('*') => {
                self.pos += 1;
                Some((0, None))
            }
            Some(c) if c == u_ch('+') => {
                self.pos += 1;
                Some((1, None))
            }
            Some(c) if c == u_ch('?') => {
                self.pos += 1;
                Some((0, Some(1)))
            }
            Some(c) if c == u_ch('{') => match self.parse_brace_at(self.pos) {
                BraceParse::Valid { min, max, consumed } => {
                    self.pos += consumed;
                    Some((min, max))
                }
                BraceParse::OutOfOrder => {
                    return Err("numbers out of order in {} quantifier".to_string());
                }
                BraceParse::Invalid => None,
            },
            _ => None,
        };
        if let Some((min, max)) = quant {
            if matches!(atom, Node::Start | Node::End | Node::WordBoundary(_)) {
                return Err("Nothing to repeat".to_string());
            }
            // Lazy suffix (`*?`, `+?`, `??`, `{m,n}?`): match-existence is same.
            if self.peek() == Some(u_ch('?')) {
                self.pos += 1;
            }
            Ok(Node::Repeat { node: Box::new(atom), min, max })
        } else {
            Ok(atom)
        }
    }
    fn parse_digits(&self, mut i: usize) -> (Option<usize>, usize) {
        let mut val: Option<usize> = Some(0);
        let start = i;
        while let Some(c) = self.pat.get(i).copied() {
            if !is_ascii_digit(c) {
                break;
            }
            let d = (c - 0x30) as usize;
            val = match val {
                Some(v) => v.checked_mul(10).and_then(|v| v.checked_add(d)),
                None => None,
            };
            i += 1;
        }
        if i == start {
            (None, i)
        } else {
            (val, i)
        }
    }
    fn parse_brace_at(&self, start: usize) -> BraceParse {
        let mut i = start + 1;
        let (min_opt, next_i) = self.parse_digits(i);
        if next_i == i {
            return BraceParse::Invalid;
        }
        i = next_i;
        let min = min_opt.unwrap_or(usize::MAX);
        match self.pat.get(i).copied() {
            Some(c) if c == u_ch('}') => BraceParse::Valid {
                min,
                max: Some(min),
                consumed: i + 1 - start,
            },
            Some(c) if c == u_ch(',') => {
                i += 1;
                let digits_start = i;
                let (max_opt, next_i) = self.parse_digits(i);
                i = next_i;
                if self.pat.get(i).copied() != Some(u_ch('}')) {
                    return BraceParse::Invalid;
                }
                let max = if i == digits_start {
                    None
                } else {
                    Some(max_opt.unwrap_or(usize::MAX))
                };
                if let Some(mx) = max {
                    if mx < min {
                        return BraceParse::OutOfOrder;
                    }
                }
                BraceParse::Valid { min, max, consumed: i + 1 - start }
            }
            _ => BraceParse::Invalid,
        }
    }
    fn parse_atom(&mut self) -> Result<Node, String> {
        let c = match self.next() {
            Some(c) => c,
            None => return Ok(Node::Empty),
        };
        if c == u_ch('^') {
            return Ok(Node::Start);
        }
        if c == u_ch('$') {
            return Ok(Node::End);
        }
        if c == u_ch('.') {
            return Ok(Node::Any);
        }
        if c == u_ch('(') {
            if self.peek() == Some(u_ch('?')) {
                if self.peek_n(1) == Some(u_ch(':')) {
                    self.pos += 2;
                } else {
                    let pair = (self.peek_n(1), self.peek_n(2));
                    let is_lookbehind = pair.0 == Some(u_ch('<'))
                        && matches!(pair.1, Some(x) if x == u_ch('=') || x == u_ch('!'));
                    let is_lookahead = pair.0 == Some(u_ch('=')) || pair.0 == Some(u_ch('!'));
                    let is_named = pair.0 == Some(u_ch('<'));
                    if is_lookbehind {
                        return Err(
                            "Unsupported regex construct (JS-safe subset): lookbehind".to_string()
                        );
                    }
                    if is_lookahead {
                        return Err(
                            "Unsupported regex construct (JS-safe subset): lookahead".to_string()
                        );
                    }
                    if is_named {
                        return Err(
                            "Unsupported regex construct (JS-safe subset): named group".to_string()
                        );
                    }
                    return Err("Invalid group".to_string());
                }
            }
            let inner = self.parse_alt()?;
            if self.next() != Some(u_ch(')')) {
                return Err("Unterminated group".to_string());
            }
            return Ok(inner);
        }
        if c == u_ch('[') {
            return self.parse_class();
        }
        if c == u_ch('\\') {
            return self.parse_escape_outside();
        }
        if c == u_ch('*') || c == u_ch('+') || c == u_ch('?') {
            return Err("Nothing to repeat".to_string());
        }
        if c == u_ch('{') {
            return match self.parse_brace_at(self.pos - 1) {
                BraceParse::Valid { .. } | BraceParse::OutOfOrder => {
                    Err("Nothing to repeat".to_string())
                }
                BraceParse::Invalid => Ok(Node::Char(c)),
            };
        }
        if c == u_ch(')') {
            return Err("Unmatched ')'".to_string());
        }
        Ok(Node::Char(c))
    }
    fn parse_class(&mut self) -> Result<Node, String> {
        let negated = if self.peek() == Some(u_ch('^')) {
            self.pos += 1;
            true
        } else {
            false
        };
        let mut items: Vec<ClassItem> = Vec::new();
        loop {
            let c = self.next().ok_or_else(|| "Unterminated character class".to_string())?;
            if c == u_ch(']') {
                break;
            }
            let atom = if c == u_ch('\\') {
                self.parse_class_escape()?
            } else {
                ClassAtom::Char(c)
            };
            if let ClassAtom::Char(lo) = atom {
                if self.peek() == Some(u_ch('-'))
                    && self.peek_n(1).is_some()
                    && self.peek_n(1) != Some(u_ch(']'))
                {
                    let next_is_multi_escape = self.peek_n(1) == Some(u_ch('\\'))
                        && matches!(
                            self.peek_n(2),
                            Some(x) if x == u_ch('d')
                                || x == u_ch('D')
                                || x == u_ch('s')
                                || x == u_ch('S')
                                || x == u_ch('w')
                                || x == u_ch('W')
                        );
                    self.pos += 1; // consume '-'
                    if next_is_multi_escape {
                        // JS: `[a-\d]` = 'a', '-', \d (range endpoint can't be a class escape)
                        items.push(ClassItem::Range(lo, lo));
                        items.push(ClassItem::Range(u_ch('-'), u_ch('-')));
                        continue;
                    }
                    let end_atom = if self.peek() == Some(u_ch('\\')) {
                        self.pos += 1;
                        Some(self.parse_class_escape()?)
                    } else {
                        match self.next() {
                            Some(x) => Some(ClassAtom::Char(x)),
                            None => None,
                        }
                    };
                    match end_atom {
                        Some(ClassAtom::Char(hi)) => {
                            if hi < lo {
                                return Err(
                                    "Range out of order in character class".to_string()
                                );
                            }
                            items.push(ClassItem::Range(lo, hi));
                        }
                        Some(ClassAtom::Item(item)) => {
                            items.push(ClassItem::Range(lo, lo));
                            items.push(ClassItem::Range(u_ch('-'), u_ch('-')));
                            items.push(item);
                        }
                        None => {
                            return Err("Unterminated character class".to_string());
                        }
                    }
                    continue;
                }
                items.push(ClassItem::Range(lo, lo));
            } else if let ClassAtom::Item(item) = atom {
                items.push(item);
            }
        }
        Ok(build_class(negated, items, self.ci))
    }
    fn read_hex_escape(&mut self, n: usize, fallback: u16) -> u16 {
        // `self.pos` points at the first digit after `\x` / `\u`.
        if self.pos + n <= self.pat.len() {
            let mut val: u16 = 0;
            let mut ok = true;
            for k in 0..n {
                match hex_val(self.pat[self.pos + k]) {
                    Some(h) => val = (val << 4) | h,
                    None => {
                        ok = false;
                        break;
                    }
                }
            }
            if ok {
                self.pos += n;
                return val;
            }
        }
        fallback
    }
    fn read_control_escape(&mut self) -> Result<u16, String> {
        match self.peek() {
            Some(x)
                if (0x41..=0x5A).contains(&x) || (0x61..=0x7A).contains(&x) =>
            {
                self.pos += 1;
                let code = if (0x41..=0x5A).contains(&x) { x } else { x - 32 };
                Ok(code % 32)
            }
            _ => Err(
                "Unsupported regex construct (JS-safe subset): control escape \\c".to_string(),
            ),
        }
    }
    fn parse_escape_outside(&mut self) -> Result<Node, String> {
        let e = self.next().ok_or_else(|| "\\ at end of pattern".to_string())?;
        if e == u_ch('d') {
            return Ok(build_class(false, vec![ClassItem::Digit(false)], self.ci));
        }
        if e == u_ch('D') {
            return Ok(build_class(false, vec![ClassItem::Digit(true)], self.ci));
        }
        if e == u_ch('s') {
            return Ok(build_class(false, vec![ClassItem::Space(false)], self.ci));
        }
        if e == u_ch('S') {
            return Ok(build_class(false, vec![ClassItem::Space(true)], self.ci));
        }
        if e == u_ch('w') {
            return Ok(build_class(false, vec![ClassItem::Word(false)], self.ci));
        }
        if e == u_ch('W') {
            return Ok(build_class(false, vec![ClassItem::Word(true)], self.ci));
        }
        if e == u_ch('b') {
            return Ok(Node::WordBoundary(false));
        }
        if e == u_ch('B') {
            return Ok(Node::WordBoundary(true));
        }
        if e == u_ch('n') {
            return Ok(Node::Char(u_ch('\n')));
        }
        if e == u_ch('r') {
            return Ok(Node::Char(u_ch('\r')));
        }
        if e == u_ch('t') {
            return Ok(Node::Char(u_ch('\t')));
        }
        if e == u_ch('f') {
            return Ok(Node::Char(0x0C));
        }
        if e == u_ch('v') {
            return Ok(Node::Char(0x0B));
        }
        if e == u_ch('0') {
            if matches!(self.peek(), Some(x) if is_ascii_digit(x)) {
                return Err(
                    "Unsupported regex construct (JS-safe subset): legacy octal escape".to_string(),
                );
            }
            return Ok(Node::Char(0));
        }
        if (u_ch('1')..=u_ch('9')).contains(&e) {
            return Err(
                "Unsupported regex construct (JS-safe subset): backreference".to_string(),
            );
        }
        if e == u_ch('x') {
            let v = self.read_hex_escape(2, u_ch('x'));
            return Ok(Node::Char(v));
        }
        if e == u_ch('u') {
            let v = self.read_hex_escape(4, u_ch('u'));
            return Ok(Node::Char(v));
        }
        if e == u_ch('c') {
            return Ok(Node::Char(self.read_control_escape()?));
        }
        if e == u_ch('k') {
            return Err(
                "Unsupported regex construct (JS-safe subset): named backreference".to_string(),
            );
        }
        if e == u_ch('p') || e == u_ch('P') {
            return Err(
                "Unsupported regex construct (JS-safe subset): Unicode property escape".to_string(),
            );
        }
        // JS non-`u` identity escape (e.g. `\/`, `\-`, `\e`, non-ASCII char).
        Ok(Node::Char(e))
    }
    fn parse_class_escape(&mut self) -> Result<ClassAtom, String> {
        let e = self.next().ok_or_else(|| "\\ at end of pattern".to_string())?;
        if e == u_ch('d') {
            return Ok(ClassAtom::Item(ClassItem::Digit(false)));
        }
        if e == u_ch('D') {
            return Ok(ClassAtom::Item(ClassItem::Digit(true)));
        }
        if e == u_ch('s') {
            return Ok(ClassAtom::Item(ClassItem::Space(false)));
        }
        if e == u_ch('S') {
            return Ok(ClassAtom::Item(ClassItem::Space(true)));
        }
        if e == u_ch('w') {
            return Ok(ClassAtom::Item(ClassItem::Word(false)));
        }
        if e == u_ch('W') {
            return Ok(ClassAtom::Item(ClassItem::Word(true)));
        }
        if e == u_ch('b') {
            return Ok(ClassAtom::Char(0x08));
        }
        if e == u_ch('B') {
            return Ok(ClassAtom::Char(u_ch('B')));
        }
        if e == u_ch('n') {
            return Ok(ClassAtom::Char(u_ch('\n')));
        }
        if e == u_ch('r') {
            return Ok(ClassAtom::Char(u_ch('\r')));
        }
        if e == u_ch('t') {
            return Ok(ClassAtom::Char(u_ch('\t')));
        }
        if e == u_ch('f') {
            return Ok(ClassAtom::Char(0x0C));
        }
        if e == u_ch('v') {
            return Ok(ClassAtom::Char(0x0B));
        }
        if e == u_ch('0') {
            if matches!(self.peek(), Some(x) if is_ascii_digit(x)) {
                return Err(
                    "Unsupported regex construct (JS-safe subset): legacy octal escape".to_string(),
                );
            }
            return Ok(ClassAtom::Char(0));
        }
        if (u_ch('1')..=u_ch('9')).contains(&e) {
            return Err(
                "Unsupported regex construct (JS-safe subset): backreference".to_string(),
            );
        }
        if e == u_ch('x') {
            let v = self.read_hex_escape(2, u_ch('x'));
            return Ok(ClassAtom::Char(v));
        }
        if e == u_ch('u') {
            let v = self.read_hex_escape(4, u_ch('u'));
            return Ok(ClassAtom::Char(v));
        }
        if e == u_ch('c') {
            return Ok(ClassAtom::Char(self.read_control_escape()?));
        }
        if e == u_ch('k') {
            return Err(
                "Unsupported regex construct (JS-safe subset): named backreference".to_string(),
            );
        }
        if e == u_ch('p') || e == u_ch('P') {
            return Err(
                "Unsupported regex construct (JS-safe subset): Unicode property escape".to_string(),
            );
        }
        Ok(ClassAtom::Char(e))
    }
}

fn char_eq(a: u16, b: u16, ci: bool) -> bool {
    if ci {
        canonicalize(a) == canonicalize(b)
    } else {
        a == b
    }
}

fn class_matches(
    c: u16,
    negated: bool,
    ci: bool,
    chars: &HashSet<u16>,
    escapes: &[ClassItem],
) -> bool {
    let target = if ci { canonicalize(c) } else { c };
    let mut hit = chars.contains(&target);
    if !hit {
        for it in escapes {
            let h = match it {
                ClassItem::Range(lo, hi) => c >= *lo && c <= *hi,
                ClassItem::Digit(neg) => is_ascii_digit(c) != *neg,
                ClassItem::Space(neg) => js_is_space(c) != *neg,
                ClassItem::Word(neg) => is_ascii_word(c) != *neg,
            };
            if h {
                hit = true;
                break;
            }
        }
    }
    hit != negated
}

#[derive(Debug, Clone)]
pub struct JsRegex {
    ast: Node,
    ci: bool,
}

pub fn compile_regex(pattern: &str, ci: bool) -> Result<JsRegex, String> {
    let mut p = Parser { pat: pattern.encode_utf16().collect(), pos: 0, ci };
    let ast = p.parse_alt()?;
    if p.pos < p.pat.len() {
        if p.pat[p.pos] == u_ch(')') {
            return Err("Unmatched ')'".to_string());
        }
        return Err(format!("Unexpected token in regex: {}", pattern));
    }
    Ok(JsRegex { ast, ci })
}

fn ends(node: &Node, text: &[u16], pos: usize, ci: bool) -> Vec<usize> {
    match node {
        Node::Empty => vec![pos],
        Node::Char(c) => match text.get(pos) {
            Some(t) if char_eq(*t, *c, ci) => vec![pos + 1],
            _ => Vec::new(),
        },
        Node::Any => match text.get(pos) {
            Some(t)
                if *t != 0x0A && *t != 0x0D && *t != 0x2028 && *t != 0x2029 =>
            {
                vec![pos + 1]
            }
            _ => Vec::new(),
        },
        Node::Class { negated, ci: class_ci, chars, escapes } => match text.get(pos) {
            Some(t) => {
                if class_matches(*t, *negated, *class_ci, chars, escapes) {
                    vec![pos + 1]
                } else {
                    Vec::new()
                }
            }
            None => Vec::new(),
        },
        Node::Start => {
            if pos == 0 {
                vec![pos]
            } else {
                Vec::new()
            }
        }
        Node::End => {
            if pos == text.len() {
                vec![pos]
            } else {
                Vec::new()
            }
        }
        Node::WordBoundary(negated) => {
            let prev_word = pos > 0 && is_ascii_word(text[pos - 1]);
            let next_word = pos < text.len() && is_ascii_word(text[pos]);
            let boundary = prev_word != next_word;
            if boundary != *negated {
                vec![pos]
            } else {
                Vec::new()
            }
        }
        Node::Seq(items) => {
            let mut cur = vec![pos];
            for it in items {
                let mut next: Vec<usize> = Vec::new();
                for p in cur {
                    for q in ends(it, text, p, ci) {
                        if !next.contains(&q) {
                            next.push(q);
                        }
                    }
                }
                cur = next;
                if cur.is_empty() {
                    break;
                }
            }
            cur
        }
        Node::Alt(branches) => {
            let mut out: Vec<usize> = Vec::new();
            for b in branches {
                for q in ends(b, text, pos, ci) {
                    if !out.contains(&q) {
                        out.push(q);
                    }
                }
            }
            out
        }
        Node::Repeat { node, min, max } => {
            let cap = match max {
                Some(m) => *m,
                None => min.saturating_add(text.len()).saturating_add(1),
            };
            let mut results: Vec<usize> = Vec::new();
            if *min == 0 {
                results.push(pos);
            }
            let mut frontier: HashSet<usize> = HashSet::new();
            frontier.insert(pos);
            let mut prev_frontier: Option<HashSet<usize>> = None;
            for k in 1..=cap {
                let mut next: HashSet<usize> = HashSet::new();
                for p in frontier.iter().copied() {
                    for q in ends(node, text, p, ci) {
                        next.insert(q);
                    }
                }
                if next.is_empty() {
                    break;
                }
                if k >= *min {
                    for q in next.iter().copied() {
                        if !results.contains(&q) {
                            results.push(q);
                        }
                    }
                }
                if prev_frontier.as_ref() == Some(&next) {
                    if k < *min {
                        // Stable zero-width frontier: iteration `min` yields the same set.
                        for q in next.iter().copied() {
                            if !results.contains(&q) {
                                results.push(q);
                            }
                        }
                    }
                    break;
                }
                prev_frontier = Some(next.clone());
                frontier = next;
            }
            results
        }
    }
}

impl JsRegex {
    /// `regex.test(text)` (unanchored search, JS non-multiline semantics).
    pub fn test(&self, text: &str) -> bool {
        let units: Vec<u16> = text.encode_utf16().collect();
        for start in 0..=units.len() {
            if !ends(&self.ast, &units, start, self.ci).is_empty() {
                return true;
            }
        }
        false
    }
}

// ───────────────────────────── pure exp-cleanup ─────────────────────────────

/// JS `chunkArray(arr, size)` — `n = Math.max(1, Math.floor(size) || 1)`.
pub fn chunk_array<T: Clone>(arr: &[T], size: f64) -> Vec<Vec<T>> {
    let f = floor(size);
    let base = if f == 0.0 || f.is_nan() { 1.0 } else { f };
    let n_f = if base < 1.0 { 1.0 } else { base };
    let n = if !n_f.is_finite() || n_f >= arr.len() as f64 {
        arr.len().max(1)
    } else {
        n_f as usize
    };
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < arr.len() {
        let end = std::cmp::min(i + n, arr.len());
        out.push(arr[i..end].to_vec());
        i += n;
    }
    out
}

const TRANSIENT_PATTERN: &str = "fetch failed|请求超时|timed out|timeout|aborted|ECONN|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket|network|502|503|504|PGRST002|schema cache|statement timeout|deadlock detected|40P01|could not serialize|40001|lock timeout|other side closed|terminated|\\{\"message\":\\s*\"\"\\}";

/// `isTransientError(err)` for an already-stringified message.
pub fn is_transient_error_message(err: &str) -> bool {
    let m = err.trim();
    if m.is_empty() {
        return true;
    }
    if compile_regex("^\\{\"message\":\\s*\"\"\\}$", false)
        .map(|r| r.test(m))
        .unwrap_or(false)
    {
        return true;
    }
    compile_regex(TRANSIENT_PATTERN, true)
        .map(|r| r.test(m))
        .unwrap_or(false)
}

/// `isTransientError(err)` where `err` may be a JS value: object with `message`
/// uses `err.message`; otherwise `String(err == null ? '' : err)`.
pub fn is_transient_error(err: &JsVal) -> bool {
    let has_message = match err {
        JsVal::Object(entries) => entries.iter().any(|(k, _)| k == "message"),
        _ => false,
    };
    let raw = if has_message { prop(err, "message") } else { err.clone() };
    let m = match raw {
        JsVal::Null | JsVal::Undefined => String::new(),
        other => other.js_to_string(),
    };
    is_transient_error_message(&m)
}

#[derive(Debug, Clone, Default)]
pub struct SelectOpts {
    pub before_created_at: Option<JsVal>,
    pub pattern: Option<String>,
    pub keep: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct SelectResult {
    pub candidates: Vec<JsVal>,
    pub keep: Vec<JsVal>,
    pub matched_but_kept: Vec<JsVal>,
}

/// `selectCandidates(allRows, opts)`.
pub fn select_candidates(all_rows: &[JsVal], opts: &SelectOpts) -> Result<SelectResult, String> {
    let regex = match &opts.pattern {
        Some(p) if !p.is_empty() => Some(
            compile_regex(p, true)
                .map_err(|e| format!("Invalid regular expression: /{}/i: {}", p, e))?,
        ),
        _ => None,
    };
    let mut keep_explicit: Vec<String> = Vec::new();
    for k in &opts.keep {
        if !keep_explicit.contains(k) {
            keep_explicit.push(k.clone());
        }
    }
    let target_ms: Option<f64> = match &opts.before_created_at {
        Some(v) if v.js_truthy() => {
            let t = date_parse_value(v);
            if !t.is_finite() {
                return Err(format!("beforeCreatedAt 非法：{}", v.js_to_string()));
            }
            Some(t)
        }
        _ => None,
    };
    let mut candidates: Vec<JsVal> = Vec::new();
    let mut keep: Vec<JsVal> = Vec::new();
    let mut kept: Vec<JsVal> = Vec::new();
    for r in all_rows {
        let mut is_cand = matches!(prop(r, "trading_mode"), JsVal::String(ref s) if s == "backtest");
        if is_cand {
            if let Some(target) = target_ms {
                let created = prop(r, "created_at");
                let t = date_parse_value(&created);
                is_cand = t.is_finite() && t < target;
            }
        }
        if is_cand {
            if let Some(re) = &regex {
                let name_raw = prop(r, "experiment_name");
                let s = if name_raw.js_truthy() {
                    name_raw.js_to_string()
                } else {
                    String::new()
                };
                is_cand = re.test(s.trim());
            }
        }
        if is_cand {
            let id = prop(r, "id");
            let hit_keep = matches!(id, JsVal::String(ref s) if keep_explicit.contains(s));
            if hit_keep {
                is_cand = false;
                kept.push(r.clone());
            }
        }
        if is_cand {
            candidates.push(r.clone());
        } else {
            keep.push(r.clone());
        }
    }
    let present: HashSet<String> = all_rows
        .iter()
        .filter_map(|r| match prop(r, "id") {
            JsVal::String(s) => Some(s),
            _ => None,
        })
        .collect();
    for id in &keep_explicit {
        if !present.contains(id) {
            keep.push(JsVal::object_pairs([
                ("id", JsVal::str(id.clone())),
                ("experiment_name", JsVal::str("（不在库）")),
            ]));
        }
    }
    Ok(SelectResult { candidates, keep, matched_but_kept: kept })
}

#[derive(Debug, Clone)]
pub struct ExpCleanupOpts {
    pub before: Option<String>,
    pub match_pat: Option<String>,
    pub keep: Vec<String>,
    pub archive_dir: Option<String>,
    pub concurrency: f64,
    pub http_concurrency: f64,
    pub batch: f64,
    pub derived_concurrency: f64,
    pub skip_derived: bool,
    pub list: Option<String>,
    pub commit: bool,
    pub help: bool,
}

impl Default for ExpCleanupOpts {
    fn default() -> Self {
        ExpCleanupOpts {
            before: None,
            match_pat: None,
            keep: Vec::new(),
            archive_dir: None,
            concurrency: 8.0,
            http_concurrency: 24.0,
            batch: 400.0,
            derived_concurrency: 6.0,
            skip_derived: false,
            list: None,
            commit: false,
            help: false,
        }
    }
}

fn opt_truthy(v: &Option<String>) -> bool {
    matches!(v, Some(s) if !s.is_empty())
}

/// `parseArgs(argv)` — returns the same error strings as JS.
pub fn parse_args(argv: &[String]) -> Result<ExpCleanupOpts, String> {
    let mut o = ExpCleanupOpts::default();
    let mut i = 0usize;
    while i < argv.len() {
        let a = argv[i].clone();
        let take = |i: &mut usize| -> Result<String, String> {
            if *i + 1 >= argv.len() {
                return Err(format!("缺参数值：{}", a));
            }
            *i += 1;
            Ok(argv[*i].clone())
        };
        match a.as_str() {
            "--before" => o.before = Some(take(&mut i)?),
            "--match" => o.match_pat = Some(take(&mut i)?),
            "--keep" => {
                let raw = take(&mut i)?;
                o.keep = raw
                    .split(',')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
            }
            "--archive-dir" => o.archive_dir = Some(take(&mut i)?),
            "--concurrency" => o.concurrency = JsVal::str(take(&mut i)?).js_to_number(),
            "--http-concurrency" => o.http_concurrency = JsVal::str(take(&mut i)?).js_to_number(),
            "--batch" => o.batch = JsVal::str(take(&mut i)?).js_to_number(),
            "--derived-concurrency" => {
                o.derived_concurrency = JsVal::str(take(&mut i)?).js_to_number()
            }
            "--skip-derived" => o.skip_derived = true,
            "--list" => o.list = Some(take(&mut i)?),
            "--commit" => o.commit = true,
            "--help" | "-h" => o.help = true,
            other => return Err(format!("未知参数：{}", other)),
        }
        i += 1;
    }
    for (k, v) in [
        ("concurrency", o.concurrency),
        ("httpConcurrency", o.http_concurrency),
        ("derivedConcurrency", o.derived_concurrency),
    ] {
        if !(v > 0.0) {
            return Err(format!("--{} 须为正数", k));
        }
    }
    if !(o.batch > 0.0) || o.batch > 400.0 {
        return Err("--batch 须为 1..400（uuid .in() URL 长度限制）".to_string());
    }
    if !o.help && !opt_truthy(&o.list) && !opt_truthy(&o.before) && !opt_truthy(&o.match_pat) {
        return Err(
            "须给 --before <experimentId> 或 --match <正则>（或 --list <step1.json>）".to_string(),
        );
    }
    Ok(o)
}

/// Encode `ExpCleanupOpts` to a `JsVal` mirroring JS `parseArgs` output shape
/// (used by pure fixtures/tests).
pub fn opts_to_jsval(o: &ExpCleanupOpts) -> JsVal {
    let mut entries: Vec<(String, JsVal)> = Vec::new();
    entries.push((
        "before".to_string(),
        match &o.before {
            Some(s) => JsVal::str(s.clone()),
            None => JsVal::Null,
        },
    ));
    entries.push((
        "match".to_string(),
        match &o.match_pat {
            Some(s) => JsVal::str(s.clone()),
            None => JsVal::Null,
        },
    ));
    entries.push((
        "keep".to_string(),
        JsVal::array(o.keep.iter().map(|s| JsVal::str(s.clone())).collect()),
    ));
    entries.push((
        "archiveDir".to_string(),
        match &o.archive_dir {
            Some(s) => JsVal::str(s.clone()),
            None => JsVal::Null,
        },
    ));
    entries.push(("concurrency".to_string(), JsVal::Number(o.concurrency)));
    entries.push(("httpConcurrency".to_string(), JsVal::Number(o.http_concurrency)));
    entries.push(("batch".to_string(), JsVal::Number(o.batch)));
    entries.push(("derivedConcurrency".to_string(), JsVal::Number(o.derived_concurrency)));
    entries.push(("skipDerived".to_string(), JsVal::Bool(o.skip_derived)));
    entries.push((
        "list".to_string(),
        match &o.list {
            Some(s) => JsVal::str(s.clone()),
            None => JsVal::Null,
        },
    ));
    entries.push(("commit".to_string(), JsVal::Bool(o.commit)));
    if o.help {
        entries.push(("help".to_string(), JsVal::Bool(true)));
    }
    JsVal::object_from(entries)
}

/// Format a JS number the way template interpolation does.
pub fn js_num_str(x: f64) -> String {
    jsnum::number_to_string(x)
}
