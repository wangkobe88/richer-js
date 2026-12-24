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

// ─────────────────────── mini JS regex engine (test only) ───────────────────────

#[derive(Debug, Clone)]
enum ClassItem {
    Range(char, char),
    Digit(bool),
    Space(bool),
    Word(bool),
}

#[derive(Debug, Clone)]
enum Node {
    Empty,
    Char(char),
    Any,
    Class { negated: bool, items: Vec<ClassItem> },
    Start,
    End,
    Seq(Vec<Node>),
    Alt(Vec<Node>),
    Repeat { node: Box<Node>, min: usize, max: Option<usize> },
}

struct Parser {
    chars: Vec<char>,
    pos: usize,
}

impl Parser {
    fn peek(&self) -> Option<char> {
        self.chars.get(self.pos).copied()
    }
    fn next(&mut self) -> Option<char> {
        let c = self.peek()?;
        self.pos += 1;
        Some(c)
    }
    fn parse_alt(&mut self) -> Result<Node, String> {
        let mut branches = vec![self.parse_seq()?];
        while self.peek() == Some('|') {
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
            if c == ')' || c == '|' {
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
        match self.peek() {
            Some('*') => {
                self.pos += 1;
                Ok(Node::Repeat { node: Box::new(atom), min: 0, max: None })
            }
            Some('+') => {
                self.pos += 1;
                Ok(Node::Repeat { node: Box::new(atom), min: 1, max: None })
            }
            Some('?') => {
                self.pos += 1;
                Ok(Node::Repeat { node: Box::new(atom), min: 0, max: Some(1) })
            }
            Some('{') => {
                if let Some((min, max, consumed)) = self.try_parse_brace_quantifier() {
                    self.pos += consumed;
                    Ok(Node::Repeat { node: Box::new(atom), min, max })
                } else {
                    Ok(atom)
                }
            }
            _ => Ok(atom),
        }
    }
    fn try_parse_brace_quantifier(&self) -> Option<(usize, Option<usize>, usize)> {
        let mut i = self.pos + 1;
        let mut min_digits = String::new();
        while let Some(c) = self.chars.get(i).copied() {
            if c.is_ascii_digit() {
                min_digits.push(c);
                i += 1;
            } else {
                break;
            }
        }
        if min_digits.is_empty() {
            return None;
        }
        let min: usize = min_digits.parse().ok()?;
        let mut max: Option<usize> = Some(min);
        match self.chars.get(i).copied() {
            Some('}') => {
                return Some((min, max, i + 1 - self.pos));
            }
            Some(',') => {
                i += 1;
                let mut max_digits = String::new();
                while let Some(c) = self.chars.get(i).copied() {
                    if c.is_ascii_digit() {
                        max_digits.push(c);
                        i += 1;
                    } else {
                        break;
                    }
                }
                if self.chars.get(i).copied() != Some('}') {
                    return None;
                }
                if max_digits.is_empty() {
                    max = None;
                } else {
                    max = Some(max_digits.parse().ok()?);
                }
                if let Some(mx) = max {
                    if mx < min {
                        return None;
                    }
                }
                return Some((min, max, i + 1 - self.pos));
            }
            _ => None,
        }
    }
    fn parse_atom(&mut self) -> Result<Node, String> {
        let c = match self.next() {
            Some(c) => c,
            None => return Ok(Node::Empty),
        };
        match c {
            '^' => Ok(Node::Start),
            '$' => Ok(Node::End),
            '.' => Ok(Node::Any),
            '(' => {
                if self.peek() == Some('?') && self.chars.get(self.pos + 1) == Some(&':') {
                    self.pos += 2;
                }
                let inner = self.parse_alt()?;
                if self.next() != Some(')') {
                    return Err("Unterminated group".to_string());
                }
                Ok(inner)
            }
            '[' => self.parse_class(),
            '\\' => {
                let e = self.next().ok_or_else(|| "\\ at end of pattern".to_string())?;
                Ok(escape_node(e))
            }
            '*' | '+' | '?' => Err("Nothing to repeat".to_string()),
            ')' => Err("Unmatched )".to_string()),
            other => Ok(Node::Char(other)),
        }
    }
    fn parse_class(&mut self) -> Result<Node, String> {
        let negated = if self.peek() == Some('^') {
            self.pos += 1;
            true
        } else {
            false
        };
        let mut items: Vec<ClassItem> = Vec::new();
        loop {
            let c = self.next().ok_or_else(|| "Unterminated character class".to_string())?;
            if c == ']' {
                break;
            }
            let item_char: Option<char>;
            if c == '\\' {
                let e = self.next().ok_or_else(|| "\\ at end of pattern".to_string())?;
                match e {
                    'd' => {
                        items.push(ClassItem::Digit(false));
                        item_char = None;
                    }
                    'D' => {
                        items.push(ClassItem::Digit(true));
                        item_char = None;
                    }
                    's' => {
                        items.push(ClassItem::Space(false));
                        item_char = None;
                    }
                    'S' => {
                        items.push(ClassItem::Space(true));
                        item_char = None;
                    }
                    'w' => {
                        items.push(ClassItem::Word(false));
                        item_char = None;
                    }
                    'W' => {
                        items.push(ClassItem::Word(true));
                        item_char = None;
                    }
                    'n' => item_char = Some('\n'),
                    'r' => item_char = Some('\r'),
                    't' => item_char = Some('\t'),
                    other => item_char = Some(other),
                }
            } else {
                item_char = Some(c);
            }
            if let Some(ch) = item_char {
                if self.peek() == Some('-') && self.chars.get(self.pos + 1) != Some(&']') {
                    self.pos += 1;
                    let end = self.next().ok_or_else(|| "Unterminated character class".to_string())?;
                    let end_ch = if end == '\\' {
                        self.next().ok_or_else(|| "\\ at end of pattern".to_string())?
                    } else {
                        end
                    };
                    items.push(ClassItem::Range(ch, end_ch));
                } else {
                    items.push(ClassItem::Range(ch, ch));
                }
            }
        }
        Ok(Node::Class { negated, items })
    }
}

fn escape_node(e: char) -> Node {
    match e {
        'd' => Node::Class { negated: false, items: vec![ClassItem::Digit(false)] },
        'D' => Node::Class { negated: false, items: vec![ClassItem::Digit(true)] },
        's' => Node::Class { negated: false, items: vec![ClassItem::Space(false)] },
        'S' => Node::Class { negated: false, items: vec![ClassItem::Space(true)] },
        'w' => Node::Class { negated: false, items: vec![ClassItem::Word(false)] },
        'W' => Node::Class { negated: false, items: vec![ClassItem::Word(true)] },
        'n' => Node::Char('\n'),
        'r' => Node::Char('\r'),
        't' => Node::Char('\t'),
        other => Node::Char(other),
    }
}

fn char_eq(a: char, b: char, ci: bool) -> bool {
    if ci {
        a.to_lowercase().eq(b.to_lowercase())
    } else {
        a == b
    }
}

fn class_matches(c: char, items: &[ClassItem], ci: bool) -> bool {
    for it in items {
        let hit = match it {
            ClassItem::Range(lo, hi) => {
                if ci {
                    let lc = c.to_lowercase().next().unwrap_or(c);
                    let lo_l = lo.to_lowercase().next().unwrap_or(*lo);
                    let hi_l = hi.to_lowercase().next().unwrap_or(*hi);
                    (lc >= lo_l && lc <= hi_l) || (c >= *lo && c <= *hi)
                } else {
                    c >= *lo && c <= *hi
                }
            }
            ClassItem::Digit(neg) => c.is_ascii_digit() != *neg,
            ClassItem::Space(neg) => c.is_whitespace() != *neg,
            ClassItem::Word(neg) => (c.is_ascii_alphanumeric() || c == '_') != *neg,
        };
        if hit {
            return true;
        }
    }
    false
}

pub struct JsRegex {
    ast: Node,
    ci: bool,
}

pub fn compile_regex(pattern: &str, ci: bool) -> Result<JsRegex, String> {
    let mut p = Parser { chars: pattern.chars().collect(), pos: 0 };
    let ast = p.parse_alt()?;
    if p.pos < p.chars.len() {
        return Err(format!("Unexpected token in regex: {}", pattern));
    }
    Ok(JsRegex { ast, ci })
}

fn ends(node: &Node, text: &[char], pos: usize, ci: bool) -> Vec<usize> {
    match node {
        Node::Empty => vec![pos],
        Node::Char(c) => match text.get(pos) {
            Some(t) if char_eq(*t, *c, ci) => vec![pos + 1],
            _ => Vec::new(),
        },
        Node::Any => match text.get(pos) {
            Some(t) if *t != '\n' && *t != '\r' => vec![pos + 1],
            _ => Vec::new(),
        },
        Node::Class { negated, items } => match text.get(pos) {
            Some(t) => {
                let hit = class_matches(*t, items, ci);
                if hit != *negated {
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
                None => *min + text.len() + 1,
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
        let chars: Vec<char> = text.chars().collect();
        for start in 0..=chars.len() {
            if !ends(&self.ast, &chars, start, self.ci).is_empty() {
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
