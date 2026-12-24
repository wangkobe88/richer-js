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

fn single_case_map(mut it: impl Iterator<Item = char>) -> Option<char> {
    let first = it.next()?;
    if it.next().is_some() {
        return None;
    }
    Some(first)
}

/// JS non-`u` ignore-case Canonicalize: if `toUpperCase` yields exactly one
/// code unit and it is not the blocked "non-ASCII → ASCII" fold, return that
/// uppercase code unit; otherwise return the original. No non-ASCII
/// `to_lowercase` folding (e.g. `ß` stays `ß`; `ẞ` stays `ẞ`; `σ`/`ς` → `Σ`).
fn canonicalize(u: u16) -> u16 {
    let ch = match char::from_u32(u as u32) {
        Some(c) => c,
        None => return u,
    };
    let up = match single_case_map(ch.to_uppercase()) {
        Some(c) => c,
        None => return u,
    };
    let code = up as u32;
    if code > 0xFFFF || (u >= 128 && code < 128) {
        return u;
    }
    code as u16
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
