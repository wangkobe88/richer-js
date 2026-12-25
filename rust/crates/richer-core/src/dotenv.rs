//! Node `dotenv@16.6.1` compatible `.env` parser and `populate` semantics.
//!
//! This is the single shared implementation used by the Rust engine,
//! collector, web server, and CLI adapters so every production path agrees
//! with the JS side (`dotenv.config()` / `dotenv.parse()`).
//!
//! Semantics mirrored from `dotenv@16.6.1/lib/main.js`:
//! - `\r\n` / `\r` normalized to `\n` before matching.
//! - The LINE regex is replayed with the same greedy/backtracking order:
//!   `^` line starts (including U+2028/U+2029), optional `export ` prefix,
//!   `KEY` `[\w.-]+`, `=` or `: ` separators, quoted (`'`, `"`, `` ` ``) or
//!   unquoted values, inline/trailing `#` comments, multi-line quoted values,
//!   trailing whitespace and `$` anchored to JS line terminators.
//! - Value processing: JS `trim()` (incl. U+FEFF, excluding U+0085), strip one
//!   matching outer quote pair, then expand literal `\n` / `\r` only when the
//!   trimmed value started with `"`.
//! - Later duplicate keys in the same source overwrite earlier values; the
//!   key keeps its first insertion position. `__proto__` is ignored like JS
//!   `obj['__proto__'] = 'str'` (no own property created).
//! - `populate` is fill-missing (`override=false` default): existing keys are
//!   never overwritten (process env wins over `.env`).
//! - Files are decoded as UTF-8 lossily (`String::from_utf8_lossy`, invalid
//!   byte sequences become U+FFFD), matching Node `fs.readFileSync(path,
//!   'utf8')` used by `dotenv.config()`.

use std::collections::BTreeMap;
use std::io;
use std::path::Path;

const EXPORT: [char; 6] = ['e', 'x', 'p', 'o', 'r', 't'];

/// JS `WhiteSpace` + `LineTerminator` set (ECMAScript `\s` / `trim`).
fn is_js_ws(c: char) -> bool {
    matches!(
        c,
        '\u{0009}'
            | '\u{000A}'
            | '\u{000B}'
            | '\u{000C}'
            | '\u{000D}'
            | '\u{0020}'
            | '\u{00A0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200A}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202F}'
            | '\u{205F}'
            | '\u{3000}'
            | '\u{FEFF}'
    )
}

/// JS `LineTerminator`: `\n`, `\r`, U+2028, U+2029.
fn is_line_terminator(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

fn is_key_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-'
}

#[derive(Clone, Copy, Default)]
struct Caps {
    key: Option<(usize, usize)>,
    value: Option<(usize, usize)>,
}

#[derive(Clone, Copy, Debug)]
struct MatchResult {
    /// JS `lastIndex` after this match (end of match; `$` is zero-width).
    end: usize,
    key: (usize, usize),
    value: Option<(usize, usize)>,
}

type Cont<'a> = &'a mut dyn FnMut(usize, Caps) -> Option<MatchResult>;

fn ws_star(chars: &[char], pos: usize, caps: Caps, cont: Cont<'_>) -> Option<MatchResult> {
    let mut end = pos;
    while end < chars.len() && is_js_ws(chars[end]) {
        end += 1;
    }
    let mut p = end;
    loop {
        if let Some(m) = cont(p, caps) {
            return Some(m);
        }
        if p == pos {
            return None;
        }
        p -= 1;
    }
}

fn ws_lazy(chars: &[char], pos: usize, caps: Caps, cont: Cont<'_>) -> Option<MatchResult> {
    let mut end = pos;
    while end < chars.len() && is_js_ws(chars[end]) {
        end += 1;
    }
    for p in pos..=end {
        if let Some(m) = cont(p, caps) {
            return Some(m);
        }
    }
    None
}

fn ws_lazy_plus(chars: &[char], pos: usize, caps: Caps, cont: Cont<'_>) -> Option<MatchResult> {
    let mut end = pos;
    while end < chars.len() && is_js_ws(chars[end]) {
        end += 1;
    }
    if end == pos {
        return None;
    }
    for p in (pos + 1)..=end {
        if let Some(m) = cont(p, caps) {
            return Some(m);
        }
    }
    None
}

/// `(?:export\s+)?` — greedy optional present, falls back to absent.
fn export_opt(chars: &[char], pos: usize, caps: Caps, cont: Cont<'_>) -> Option<MatchResult> {
    if chars[pos..].starts_with(&EXPORT) {
        let after_export = pos + EXPORT.len();
        let mut end = after_export;
        while end < chars.len() && is_js_ws(chars[end]) {
            end += 1;
        }
        if end > after_export {
            let mut p = end;
            loop {
                if let Some(m) = cont(p, caps) {
                    return Some(m);
                }
                if p == after_export + 1 {
                    break;
                }
                p -= 1;
            }
        }
    }
    cont(pos, caps)
}

/// `([\w.-]+)` — greedy, backtracks to the shortest non-empty prefix.
fn key_plus(chars: &[char], pos: usize, caps: Caps, cont: Cont<'_>) -> Option<MatchResult> {
    let mut end = pos;
    while end < chars.len() && is_key_char(chars[end]) {
        end += 1;
    }
    if end == pos {
        return None;
    }
    let mut p = end;
    loop {
        let mut cp = caps;
        cp.key = Some((pos, p));
        if let Some(m) = cont(p, cp) {
            return Some(m);
        }
        if p == pos + 1 {
            return None;
        }
        p -= 1;
    }
}

/// `(?:\s*=\s*?|:\s+?)`.
fn separator(chars: &[char], pos: usize, caps: Caps, cont: Cont<'_>) -> Option<MatchResult> {
    // Alternative 1: `\s*=\s*?`
    let mut max = pos;
    while max < chars.len() && is_js_ws(chars[max]) {
        max += 1;
    }
    let mut p = max;
    loop {
        if p < chars.len() && chars[p] == '=' {
            if let Some(m) = ws_lazy(chars, p + 1, caps, &mut *cont) {
                return Some(m);
            }
        }
        if p == pos {
            break;
        }
        p -= 1;
    }
    // Alternative 2: `:\s+?` (no leading whitespace allowed before `:`).
    if pos < chars.len() && chars[pos] == ':' {
        return ws_lazy_plus(chars, pos + 1, caps, &mut *cont);
    }
    None
}

/// `(?:\\'|[^'])*` followed by the closing quote literal `'`.
fn quote_body_and_close(
    chars: &[char],
    pos: usize,
    quote: char,
    group_start: usize,
    caps: Caps,
    cont: Cont<'_>,
) -> Option<MatchResult> {
    // Greedy repetition, alternative 1: backslash + quote (2 chars).
    if pos + 1 < chars.len() && chars[pos] == '\\' && chars[pos + 1] == quote {
        if let Some(m) =
            quote_body_and_close(chars, pos + 2, quote, group_start, caps, &mut *cont)
        {
            return Some(m);
        }
    }
    // Alternative 2: `[^quote]` (single char).
    if pos < chars.len() && chars[pos] != quote {
        if let Some(m) =
            quote_body_and_close(chars, pos + 1, quote, group_start, caps, &mut *cont)
        {
            return Some(m);
        }
    }
    // Stop repetition and match the closing quote.
    if pos < chars.len() && chars[pos] == quote {
        let mut cp = caps;
        cp.value = Some((group_start, pos + 1));
        if let Some(m) = cont(pos + 1, cp) {
            return Some(m);
        }
    }
    None
}

/// `\s*'(?:\\'|[^'])*'` (leading `\s*` is part of capture group 2).
fn quoted_branch(
    chars: &[char],
    pos: usize,
    quote: char,
    caps: Caps,
    cont: Cont<'_>,
) -> Option<MatchResult> {
    let mut end = pos;
    while end < chars.len() && is_js_ws(chars[end]) {
        end += 1;
    }
    let mut p = end;
    loop {
        if p < chars.len() && chars[p] == quote {
            if let Some(m) = quote_body_and_close(chars, p + 1, quote, pos, caps, &mut *cont) {
                return Some(m);
            }
        }
        if p == pos {
            break;
        }
        p -= 1;
    }
    None
}

/// `[^#\r\n]+` — greedy, backtracks to shortest non-empty prefix.
fn unquoted_branch(
    chars: &[char],
    pos: usize,
    caps: Caps,
    cont: Cont<'_>,
) -> Option<MatchResult> {
    let mut end = pos;
    while end < chars.len() && !matches!(chars[end], '#' | '\r' | '\n') {
        end += 1;
    }
    if end == pos {
        return None;
    }
    let mut p = end;
    loop {
        let mut cp = caps;
        cp.value = Some((pos, p));
        if let Some(m) = cont(p, cp) {
            return Some(m);
        }
        if p == pos + 1 {
            return None;
        }
        p -= 1;
    }
}

/// `(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?`
fn value_opt(chars: &[char], pos: usize, caps: Caps, cont: Cont<'_>) -> Option<MatchResult> {
    if let Some(m) = quoted_branch(chars, pos, '\'', caps, &mut *cont) {
        return Some(m);
    }
    if let Some(m) = quoted_branch(chars, pos, '"', caps, &mut *cont) {
        return Some(m);
    }
    if let Some(m) = quoted_branch(chars, pos, '`', caps, &mut *cont) {
        return Some(m);
    }
    if let Some(m) = unquoted_branch(chars, pos, caps, &mut *cont) {
        return Some(m);
    }
    let mut cp = caps;
    cp.value = None;
    cont(pos, cp)
}

/// `(?:#.*)?` — `.` excludes JS line terminators.
fn comment_opt(chars: &[char], pos: usize, caps: Caps, cont: Cont<'_>) -> Option<MatchResult> {
    if pos < chars.len() && chars[pos] == '#' {
        let mut end = pos + 1;
        while end < chars.len() && !is_line_terminator(chars[end]) {
            end += 1;
        }
        let mut p = end;
        loop {
            if let Some(m) = cont(p, caps) {
                return Some(m);
            }
            if p == pos + 1 {
                break;
            }
            p -= 1;
        }
    }
    cont(pos, caps)
}

/// `\s*(?:#.*)?(?:$|$)`.
fn trailing(chars: &[char], pos: usize, caps: Caps, cont: Cont<'_>) -> Option<MatchResult> {
    ws_star(chars, pos, caps, &mut |p, caps| {
        comment_opt(chars, p, caps, &mut *cont)
    })
}

fn anchor_end(chars: &[char], pos: usize, caps: Caps) -> Option<MatchResult> {
    if pos == chars.len() || is_line_terminator(chars[pos]) {
        if let Some(key) = caps.key {
            return Some(MatchResult {
                end: pos,
                key,
                value: caps.value,
            });
        }
    }
    None
}

fn match_at(chars: &[char], start: usize) -> Option<MatchResult> {
    let caps = Caps::default();
    let mut c_end = |p: usize, caps: Caps| anchor_end(chars, p, caps);
    let mut c_trailing = |p: usize, caps: Caps| trailing(chars, p, caps, &mut c_end);
    let mut c_value = |p: usize, caps: Caps| value_opt(chars, p, caps, &mut c_trailing);
    let mut c_sep = |p: usize, caps: Caps| separator(chars, p, caps, &mut c_value);
    let mut c_key = |p: usize, caps: Caps| key_plus(chars, p, caps, &mut c_sep);
    let mut c_export = |p: usize, caps: Caps| export_opt(chars, p, caps, &mut c_key);
    ws_star(chars, start, caps, &mut c_export)
}

/// JS `String.prototype.trim()` on the value string (also trims U+FEFF).
fn js_trim(raw: &str) -> Vec<char> {
    let chars: Vec<char> = raw.chars().collect();
    let start = chars
        .iter()
        .position(|c| !is_js_ws(*c))
        .unwrap_or(chars.len());
    let end = chars
        .iter()
        .rposition(|c| !is_js_ws(*c))
        .map(|i| i + 1)
        .unwrap_or(start);
    chars[start..end].to_vec()
}

fn is_quote_char(c: char) -> bool {
    matches!(c, '\'' | '"' | '`')
}

/// JS `value.replace(/^(['"`])([\s\S]*)\1$/mg, '$2')`.
///
/// Runs on the trimmed pre-expansion value. `m` anchors apply at value start
/// and after JS line terminators, so U+2028/U+2029 (and `\n` in quoted
/// multi-line values) inside an unquoted-looking value can still expose an
/// inner quoted line segment. `g` applies non-overlapping replacements from
/// left to right; greedy `[\s\S]*` picks the farthest same-quote character
/// that ends a line (or the string).
fn strip_outer_quotes_multiline(chars: &[char]) -> Vec<char> {
    let len = chars.len();
    let mut line_starts = Vec::with_capacity(8);
    line_starts.push(0usize);
    for (i, c) in chars.iter().enumerate() {
        if is_line_terminator(*c) && i + 1 < len {
            line_starts.push(i + 1);
        }
    }
    let mut out: Vec<char> = Vec::with_capacity(len);
    let mut copy_from = 0usize;
    let mut last_index = 0usize;
    for s in line_starts {
        if s < last_index {
            continue;
        }
        let quote = match chars.get(s).copied() {
            Some(q) if is_quote_char(q) => q,
            _ => continue,
        };
        // Greedy `[\s\S]*` then backreference then `$`: find the largest
        // closing quote index j >= s + 1 followed by end-of-line/string.
        let mut closing = None;
        let mut j = len;
        while j > s + 1 {
            j -= 1;
            if chars[j] == quote {
                let at_line_end = j + 1 == len || is_line_terminator(chars[j + 1]);
                if at_line_end {
                    closing = Some(j);
                    break;
                }
            }
        }
        if let Some(j) = closing {
            out.extend_from_slice(&chars[copy_from..s]);
            out.extend_from_slice(&chars[s + 1..j]);
            copy_from = j + 1;
            last_index = j + 1;
        }
    }
    out.extend_from_slice(&chars[copy_from..]);
    out
}

fn transform_value(raw: &str) -> String {
    let trimmed = js_trim(raw);
    let maybe_quote = trimmed.first().copied();
    let stripped = strip_outer_quotes_multiline(&trimmed);
    let mut value: String = stripped.into_iter().collect();
    if maybe_quote == Some('"') {
        value = value.replace("\\n", "\n").replace("\\r", "\r");
    }
    value
}

fn normalize_lines(src: &str) -> Vec<char> {
    // JS: lines.replace(/\r\n?/mg, '\n')
    let mut out = Vec::with_capacity(src.len());
    let mut chars = src.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            out.push('\n');
        } else {
            out.push(c);
        }
    }
    out
}

/// Parse dotenv source exactly like Node `dotenv@16.6.1` `parse()`.
///
/// Returns `(key, value)` pairs in **first-insertion order** (in-file duplicate
/// keys update the existing position with the last value; `__proto__` is
/// skipped like JS's prototype setter, which creates no own property).
///
/// Ordering caveat (QA N-b): this `Vec` order is NOT the JS
/// `Object.keys(parsed)` enumeration order for integer-index-like keys. JS
/// objects enumerate array-index keys (`"0"`..`"4294967294"`, canonical decimal
/// without leading zeros) first in ascending numeric order, then remaining
/// string keys in insertion order. Example: `parse("9=nine\n2=two\na=1\n1=one\n")`
/// yields `["9","2","a","1"]` here while JS `Object.keys` yields
/// `["1","2","9","a"]`. Values and the key set are identical; only the `Vec`
/// order differs. All production consumers read through [`parse_to_map`] /
/// `populate_fill_missing` / a `BTreeMap` (order-insensitive), so this is a
/// documented representation difference, not a semantic divergence.
pub fn parse(src: &str) -> Vec<(String, String)> {
    let chars = normalize_lines(src);
    let len = chars.len();
    let mut line_starts = Vec::with_capacity(16);
    line_starts.push(0usize);
    for (i, c) in chars.iter().enumerate() {
        if is_line_terminator(*c) && i + 1 <= len {
            line_starts.push(i + 1);
        }
    }

    let mut out: Vec<(String, String)> = Vec::new();
    let mut cursor = 0usize;
    for start in line_starts {
        if start < cursor {
            continue;
        }
        let result = match_at(&chars, start);
        if let Some(m) = result {
            let key: String = chars[m.key.0..m.key.1].iter().collect();
            let raw_value: String = match m.value {
                Some((a, b)) => chars[a..b].iter().collect(),
                None => String::new(),
            };
            let value = transform_value(&raw_value);
            if key != "__proto__" {
                if let Some(entry) = out.iter_mut().find(|(k, _)| *k == key) {
                    entry.1 = value;
                } else {
                    out.push((key, value));
                }
            }
            cursor = m.end;
        }
    }
    out
}

/// Parse dotenv source into a map (same values/semantics as [`parse`];
/// key order is the `BTreeMap` sorted order and therefore carries no
/// JS object enumeration-order contract).
pub fn parse_to_map(src: &str) -> BTreeMap<String, String> {
    parse(src).into_iter().collect()
}

/// Node `dotenv.populate(env, parsed, { override: false })`: fill only keys
/// absent from `existing` (existing keys win).
pub fn populate_fill_missing(
    existing: &mut BTreeMap<String, String>,
    parsed: impl IntoIterator<Item = (String, String)>,
) {
    for (k, v) in parsed {
        existing.entry(k).or_insert(v);
    }
}

/// Read a `.env` file as UTF-8 with invalid byte sequences replaced by U+FFFD
/// (`String::from_utf8_lossy`), matching Node `fs.readFileSync(path, 'utf8')`
/// as used by `dotenv.config()` (QA N-d). This is the single shared file
/// reader for all production `.env` paths (engine/collector/web/CLI).
/// Missing files and other I/O errors are returned to the caller.
pub fn read_utf8_lossy(path: &Path) -> io::Result<String> {
    let bytes = std::fs::read(path)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Read a dotenv file and fill only missing keys in `existing`. Missing files
/// or I/O errors are returned to the caller (callers choose their existing
/// ignore/error policy). File bytes are decoded through [`read_utf8_lossy`].
pub fn load_file_fill_missing(
    path: &Path,
    existing: &mut BTreeMap<String, String>,
) -> io::Result<()> {
    let content = read_utf8_lossy(path)?;
    populate_fill_missing(existing, parse(&content));
    Ok(())
}
