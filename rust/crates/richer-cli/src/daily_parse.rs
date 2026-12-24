//! Port of `scripts/daily-model-update/lib/parse.js` (baseline 093732b3):
//! stdout protocol parsers shared by daily step3/step4/step5. Pure, zero deps.
//!
//! Hand-matched JS regex semantics (no external regex dependency per O-15):
//! `\s` = JS whitespace set (incl. newlines/BOM/NBSP), `.` = non-line-terminator,
//! `^`/`$` multiline line terminators, lazy `.*?` same-line scan, `\S+` greedy
//! with literal backtrack, `parseInt`/`parseFloat` number coercion.

use serde_json::{json, Map, Number, Value};

fn is_js_ws(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n'
            | '\u{0b}'
            | '\u{0c}'
            | '\r'
            | ' '
            | '\u{00a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

fn is_line_term(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

fn next_char(s: &str, pos: usize) -> Option<(char, usize)> {
    s[pos..].chars().next().map(|c| (c, pos + c.len_utf8()))
}

fn skip_ws(s: &str, mut pos: usize) -> usize {
    while let Some((c, n)) = next_char(s, pos) {
        if is_js_ws(c) {
            pos = n;
        } else {
            break;
        }
    }
    pos
}

fn skip_ws_min(s: &str, pos: usize) -> Option<usize> {
    let n = skip_ws(s, pos);
    if n > pos {
        Some(n)
    } else {
        None
    }
}

fn skip_spaces(s: &str, mut pos: usize) -> usize {
    while let Some((c, n)) = next_char(s, pos) {
        if c == ' ' {
            pos = n;
        } else {
            break;
        }
    }
    pos
}

fn strip_at(s: &str, pos: usize, lit: &str) -> Option<usize> {
    if s[pos..].starts_with(lit) {
        Some(pos + lit.len())
    } else {
        None
    }
}

fn parse_digits(s: &str, pos: usize) -> Option<(String, usize)> {
    let b = s.as_bytes();
    let mut end = pos;
    while end < b.len() && b[end].is_ascii_digit() {
        end += 1;
    }
    if end == pos {
        None
    } else {
        Some((s[pos..end].to_string(), end))
    }
}

fn num_from_digits(digits: &str) -> Value {
    let t = digits.trim_start_matches('0');
    let t = if t.is_empty() { "0" } else { t };
    if t.len() <= 15 {
        if let Ok(u) = t.parse::<u64>() {
            return Value::Number(Number::from(u));
        }
    }
    match digits.parse::<f64>() {
        Ok(f) => match Number::from_f64(f) {
            Some(n) => Value::Number(n),
            None => Value::Null,
        },
        Err(_) => Value::Null,
    }
}

fn parse_float_prefix(cap: &str) -> Option<f64> {
    // JS parseFloat on a `[\d.]+` capture: longest valid decimal prefix.
    let chars: Vec<char> = cap.chars().collect();
    let mut i = 0usize;
    let mut seen_dot = false;
    let mut seen_digit = false;
    let mut out = String::new();
    while i < chars.len() {
        let c = chars[i];
        if c.is_ascii_digit() {
            seen_digit = true;
            out.push(c);
        } else if c == '.' && !seen_dot {
            seen_dot = true;
            out.push(c);
        } else {
            break;
        }
        i += 1;
    }
    if !seen_digit {
        return None;
    }
    out.parse::<f64>().ok()
}

fn parse_comma_opt(cap: &str) -> Option<Value> {
    let cleaned: String = cap.chars().filter(|&c| c != ',').collect();
    if cleaned.is_empty() || !cleaned.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some(num_from_digits(&cleaned))
}

fn is_line_end(s: &str, pos: usize) -> bool {
    match next_char(s, pos) {
        None => true,
        Some((c, _)) => is_line_term(c),
    }
}

fn find_occurrences(s: &str, lit: &str) -> Vec<usize> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    while pos < s.len() {
        if s[pos..].starts_with(lit) {
            out.push(pos);
        }
        pos += s[pos..].chars().next().map(|c| c.len_utf8()).unwrap_or(1);
    }
    out
}

fn line_start_positions(s: &str) -> Vec<usize> {
    let mut out = vec![0usize];
    let mut pos = 0usize;
    while pos < s.len() {
        let ch = s[pos..].chars().next().unwrap_or('\0');
        pos += ch.len_utf8();
        if is_line_term(ch) {
            out.push(pos);
        }
    }
    out
}

// ───────────────────────────── parseTokenProfileRun ─────────────────────────────

/// `^token 全集\s+(\d+)$` (m)
fn match_token_line_at(s: &str, pos: usize) -> Option<Value> {
    let mut p = strip_at(s, pos, "token 全集")?;
    p = skip_ws_min(s, p)?;
    let (d, p) = parse_digits(s, p)?;
    if !is_line_end(s, p) {
        return None;
    }
    Some(num_from_digits(&d))
}

/// `^ticks\s+(\d+)\s*\/\s*(\d+)\s*token（(\d+)ms）` (m)
fn match_ticks_line_at(s: &str, pos: usize) -> Option<(Value, Value, Value)> {
    let mut p = strip_at(s, pos, "ticks")?;
    p = skip_ws_min(s, p)?;
    let (a, p1) = parse_digits(s, p)?;
    p = skip_ws(s, p1);
    p = strip_at(s, p, "/")?;
    p = skip_ws(s, p);
    let (b, p2) = parse_digits(s, p)?;
    p = skip_ws(s, p2);
    p = strip_at(s, p, "token（")?;
    let (c, p3) = parse_digits(s, p)?;
    let _ = strip_at(s, p3, "ms）")?;
    Some((
        num_from_digits(&a),
        num_from_digits(&b),
        num_from_digits(&c),
    ))
}

fn trim_js(raw: &str) -> String {
    let s = raw.trim_start_matches(is_js_ws);
    s.trim_end_matches(is_js_ws).to_string()
}

/// `^写入 token_profiles\s+(\d+)\s*行（source=offline,\s*([^）]+)）` (m)
fn match_write_line_at(s: &str, pos: usize) -> Option<(Value, String)> {
    let mut p = strip_at(s, pos, "写入 token_profiles")?;
    p = skip_ws_min(s, p)?;
    let (a, p1) = parse_digits(s, p)?;
    p = skip_ws(s, p1);
    p = strip_at(s, p, "行（source=offline,")?;
    // JS `\s*([^）]+)`: when only whitespace precedes `）`, `\s*` backtracks so
    // `[^）]+` consumes at least one whitespace char (trim → ""); only zero
    // chars between the comma and `）` fails to match. Take the raw span (no
    // pre-skip_ws) and require it non-empty, then JS-trim.
    let rest = &s[p..];
    let end_off = rest.find('）')?;
    if end_off == 0 {
        return None;
    }
    let ver = trim_js(&rest[..end_off]);
    Some((num_from_digits(&a), ver))
}

/// `^ {2}([a-z_]+) +(\d+) *$` (gm)
fn match_category_line_at(s: &str, pos: usize) -> Option<(String, Value)> {
    if !s[pos..].starts_with("  ") {
        return None;
    }
    let mut p = pos + 2;
    let b = s.as_bytes();
    let start = p;
    while p < b.len() && (b[p].is_ascii_lowercase() || b[p] == b'_') {
        p += 1;
    }
    if p == start {
        return None;
    }
    let name = s[start..p].to_string();
    let p2 = skip_spaces(s, p);
    if p2 == p {
        return None;
    }
    let (n, p3) = parse_digits(s, p2)?;
    let p4 = skip_spaces(s, p3);
    if !is_line_end(s, p4) {
        return None;
    }
    Some((name, num_from_digits(&n)))
}

/// `parseTokenProfileRun(out)`.
pub fn parse_token_profile_run(out: &str) -> Value {
    let mut tokens: Option<Value> = None;
    let mut ticks: Option<(Value, Value, Value)> = None;
    let mut written: Option<(Value, String)> = None;
    let mut cat: Map<String, Value> = Map::new();
    for pos in line_start_positions(out) {
        if tokens.is_none() {
            if let Some(v) = match_token_line_at(out, pos) {
                tokens = Some(v);
            }
        }
        if ticks.is_none() {
            if let Some(v) = match_ticks_line_at(out, pos) {
                ticks = Some(v);
            }
        }
        if written.is_none() {
            if let Some(v) = match_write_line_at(out, pos) {
                written = Some(v);
            }
        }
        if let Some((name, n)) = match_category_line_at(out, pos) {
            cat.insert(name, n);
        }
    }
    json!({
        "tokens": tokens.unwrap_or(Value::Null),
        "ticks": ticks.as_ref().map(|(t, _, _)| t.clone()).unwrap_or(Value::Null),
        "tokens_with_ticks": ticks.as_ref().map(|(_, w, _)| w.clone()).unwrap_or(Value::Null),
        "fetch_ms": ticks.as_ref().map(|(_, _, m)| m.clone()).unwrap_or(Value::Null),
        "written": written.as_ref().map(|(w, _)| w.clone()).unwrap_or(Value::Null),
        "classifier_version": written.as_ref().map(|(_, v)| Value::String(v.clone())).unwrap_or(Value::Null),
        "category_counts": Value::Object(cat),
    })
}

// ───────────────────────────── parseWalletProfilesRun ─────────────────────────────

/// `\[阶段1\]\s*(\w+)\s+(\d+)\s+行.*?HF\(count≥(\d+)\)=(\d+)`
fn try_wallet_stage1_at(s: &str, after_lit: usize) -> Option<(String, Value, Value, Value)> {
    let mut c = skip_ws(s, after_lit); // \s*
    let start = c;
    let b = s.as_bytes();
    while c < b.len() && (b[c].is_ascii_alphanumeric() || b[c] == b'_') {
        c += 1;
    }
    if c == start {
        return None;
    }
    let src = s[start..c].to_string();
    c = skip_ws_min(s, c)?;
    let (rows, c1) = parse_digits(s, c)?;
    c = skip_ws_min(s, c1)?;
    c = strip_at(s, c, "行")?;
    // .*? (non-line-terminator, lazy) then HF(count≥(\d+))=(\d+)
    loop {
        let (ch, n) = next_char(s, c)?;
        if is_line_term(ch) {
            return None;
        }
        if s[c..].starts_with("HF(count≥") {
            let q = c + "HF(count≥".len();
            if let Some((thr, q1)) = parse_digits(s, q) {
                if let Some(q2) = strip_at(s, q1, ")=") {
                    if let Some((hff, _q3)) = parse_digits(s, q2) {
                        return Some((
                            src,
                            num_from_digits(&rows),
                            num_from_digits(&thr),
                            num_from_digits(&hff),
                        ));
                    }
                }
            }
        }
        c = n;
    }
}

/// `\[阶段3\]\s+(\d+)\s+token → 有分类行\s+(\d+)`
fn try_wallet_stage3_at(s: &str, after_lit: usize) -> Option<(Value, Value)> {
    let mut c = skip_ws_min(s, after_lit)?;
    let (toks, c1) = parse_digits(s, c)?;
    c = skip_ws_min(s, c1)?;
    c = strip_at(s, c, "token → 有分类行")?;
    c = skip_ws_min(s, c)?;
    let (hit, _c2) = parse_digits(s, c)?;
    Some((num_from_digits(&toks), num_from_digits(&hit)))
}

/// `\[阶段4\]\s+(\d+)\s+个 HF 钱包 profile`
fn try_wallet_stage4_at(s: &str, after_lit: usize) -> Option<Value> {
    let mut c = skip_ws_min(s, after_lit)?;
    let (n, c1) = parse_digits(s, c)?;
    c = skip_ws_min(s, c1)?;
    let _ = strip_at(s, c, "个 HF 钱包 profile")?;
    Some(num_from_digits(&n))
}

/// `===\s*完成\s*===\s*upsert\s+(\d+)\s+行`
fn try_wallet_done_at(s: &str, after_lit: usize) -> Option<Value> {
    let mut c = skip_ws(s, after_lit);
    c = strip_at(s, c, "完成")?;
    c = skip_ws(s, c);
    c = strip_at(s, c, "===")?;
    c = skip_ws(s, c);
    c = strip_at(s, c, "upsert")?;
    c = skip_ws_min(s, c)?;
    let (n, c1) = parse_digits(s, c)?;
    c = skip_ws_min(s, c1)?;
    let _ = strip_at(s, c, "行")?;
    Some(num_from_digits(&n))
}

fn find_first_lit<T, F>(s: &str, lit: &str, mut f: F) -> Option<T>
where
    F: FnMut(&str, usize) -> Option<T>,
{
    for pos in find_occurrences(s, lit) {
        if let Some(v) = f(s, pos + lit.len()) {
            return Some(v);
        }
    }
    None
}

/// `parseWalletProfilesRun(out)`.
pub fn parse_wallet_profiles_run(out: &str) -> Value {
    let hf = find_first_lit(out, "[阶段1]", try_wallet_stage1_at);
    let tp = find_first_lit(out, "[阶段3]", try_wallet_stage3_at);
    let p4 = find_first_lit(out, "[阶段4]", try_wallet_stage4_at);
    let done = find_first_lit(out, "===", try_wallet_done_at);
    json!({
        "cache_source": hf.as_ref().map(|(src, _, _, _)| Value::String(src.clone())).unwrap_or(Value::Null),
        "rows_scanned": hf.as_ref().map(|(_, rows, _, _)| rows.clone()).unwrap_or(Value::Null),
        "threshold": hf.as_ref().map(|(_, _, thr, _)| thr.clone()).unwrap_or(json!(3)),
        "high_freq_found": hf.as_ref().map(|(_, _, _, hff)| hff.clone()).unwrap_or(Value::Null),
        "tp_tokens": tp.as_ref().map(|(t, _)| t.clone()).unwrap_or(Value::Null),
        "tp_hit": tp.as_ref().map(|(_, h)| h.clone()).unwrap_or(Value::Null),
        "hf_profiles": p4.unwrap_or(Value::Null),
        "upserted": done.unwrap_or(Value::Null),
    })
}

// ───────────────────────────── parseSybilScanRun ─────────────────────────────

/// `\[拉取\]\s*完成：DB\s+(\d+)\s+行\s*→\s*内存\s+(\d+)\s+行`
fn try_sybil_rows_at(s: &str, after_lit: usize) -> Option<(Value, Value)> {
    let mut c = skip_ws(s, after_lit);
    c = strip_at(s, c, "完成：DB")?;
    c = skip_ws_min(s, c)?;
    let (a, c1) = parse_digits(s, c)?;
    c = skip_ws_min(s, c1)?;
    c = strip_at(s, c, "行")?;
    c = skip_ws(s, c);
    c = strip_at(s, c, "→")?;
    c = skip_ws(s, c);
    c = strip_at(s, c, "内存")?;
    c = skip_ws_min(s, c)?;
    let (b, c2) = parse_digits(s, c)?;
    c = skip_ws_min(s, c2)?;
    let _ = strip_at(s, c, "行")?;
    Some((num_from_digits(&a), num_from_digits(&b)))
}

/// `\[Pass1\]\s+钱包\s+(\d+)\s+→\s*活跃（>=\s*(\d+)\s*token）(\d+)`
fn try_sybil_pass1_at(s: &str, after_lit: usize) -> Option<(Value, Value, Value)> {
    let mut c = skip_ws_min(s, after_lit)?;
    c = strip_at(s, c, "钱包")?;
    c = skip_ws_min(s, c)?;
    let (w, c1) = parse_digits(s, c)?;
    c = skip_ws_min(s, c1)?;
    c = strip_at(s, c, "→")?;
    c = skip_ws(s, c);
    c = strip_at(s, c, "活跃（>=")?;
    c = skip_ws(s, c);
    let (min_t, c2) = parse_digits(s, c)?;
    c = skip_ws(s, c2);
    c = strip_at(s, c, "token）")?;
    let (a, _c3) = parse_digits(s, c)?;
    Some((
        num_from_digits(&w),
        num_from_digits(&min_t),
        num_from_digits(&a),
    ))
}

/// `\[Pass2\]\s+token 首买索引\s+(\d+)，配对评估\s+([\d,]+)\s+次，pair 总数\s+([\d,]+)`
fn try_sybil_pass2_at(s: &str, after_lit: usize) -> Option<(Value, Option<Value>, Option<Value>)> {
    let mut c = skip_ws_min(s, after_lit)?;
    c = strip_at(s, c, "token 首买索引")?;
    c = skip_ws_min(s, c)?;
    let (t, c1) = parse_digits(s, c)?;
    c = strip_at(s, c1, "，配对评估")?;
    c = skip_ws_min(s, c)?;
    let cap_start = c;
    let b = s.as_bytes();
    while c < b.len() && (b[c].is_ascii_digit() || b[c] == b',') {
        c += 1;
    }
    if c == cap_start {
        return None;
    }
    let pe_cap = &s[cap_start..c];
    c = skip_ws_min(s, c)?;
    c = strip_at(s, c, "次，pair 总数")?;
    c = skip_ws_min(s, c)?;
    let p_start = c;
    while c < b.len() && (b[c].is_ascii_digit() || b[c] == b',') {
        c += 1;
    }
    if c == p_start {
        return None;
    }
    let p_cap = &s[p_start..c];
    Some((
        num_from_digits(&t),
        parse_comma_opt(pe_cap),
        parse_comma_opt(p_cap),
    ))
}

/// `\[缓存\]\s+pair 统计 dump →\s+\S+（([\d,]+)\s+对，([\d.]+)\s+MB）`
fn try_sybil_dump_at(
    s: &str,
    after_lit: usize,
) -> Option<(Option<Value>, Option<f64>)> {
    let mut c = skip_ws_min(s, after_lit)?; // \s+ after [缓存]
    c = strip_at(s, c, "pair 统计 dump →")?;
    c = skip_ws_min(s, c)?; // \s+ after arrow
    let run_start = c;
    let mut run_end = c;
    while let Some((ch, n)) = next_char(s, run_end) {
        if is_js_ws(ch) {
            break;
        }
        run_end = n;
    }
    if run_end == run_start {
        return None;
    }
    // `\S+` greedy backtracks to the rightmost `（` (with non-empty prefix)
    // such that the rest `（digits 对，float MB）` matches.
    let mut positions: Vec<usize> = Vec::new();
    let mut q = run_start;
    while q < run_end {
        let ch = s[q..].chars().next()?;
        if ch == '（' && q > run_start {
            positions.push(q);
        }
        q += ch.len_utf8();
    }
    for pos in positions.into_iter().rev() {
        let mut r = pos + '（'.len_utf8();
        let cap_start = r;
        let b = s.as_bytes();
        while r < b.len() && (b[r].is_ascii_digit() || b[r] == b',') {
            r += 1;
        }
        if r == cap_start {
            continue;
        }
        let pairs_cap = &s[cap_start..r];
        let mut r2 = match skip_ws_min(s, r) {
            Some(x) => x,
            None => continue,
        };
        r2 = match strip_at(s, r2, "对") {
            Some(x) => x,
            None => continue,
        };
        r2 = match strip_at(s, r2, "，") {
            Some(x) => x,
            None => continue,
        };
        let f_start = r2;
        while r2 < b.len() && (b[r2].is_ascii_digit() || b[r2] == b'.') {
            r2 += 1;
        }
        if r2 == f_start {
            continue;
        }
        let f_cap = &s[f_start..r2];
        let mut r3 = match skip_ws_min(s, r2) {
            Some(x) => x,
            None => continue,
        };
        if strip_at(s, r3, "MB）").is_none() {
            continue;
        }
        r3 += "MB）".len();
        let _ = r3;
        return Some((parse_comma_opt(pairs_cap), parse_float_prefix(f_cap)));
    }
    None
}

/// `parseSybilScanRun(out)`.
pub fn parse_sybil_scan_run(out: &str) -> Value {
    let rows = find_first_lit(out, "[拉取]", try_sybil_rows_at);
    let p1 = find_first_lit(out, "[Pass1]", try_sybil_pass1_at);
    let p2 = find_first_lit(out, "[Pass2]", try_sybil_pass2_at);
    let dump = find_first_lit(out, "[缓存]", try_sybil_dump_at);
    let (pairs, cache_mb) = match &p2 {
        Some((_, _, pe_pairs)) => (pe_pairs.clone().unwrap_or(Value::Null), dump.as_ref().and_then(|(_, m)| *m)),
        None => match &dump {
            Some((dp, m)) => (dp.clone().unwrap_or(Value::Null), *m),
            None => (Value::Null, None),
        },
    };
    let cache_mb_v = match cache_mb {
        Some(f) => Number::from_f64(f).map(Value::Number).unwrap_or(Value::Null),
        None => Value::Null,
    };
    json!({
        "rows_db": rows.as_ref().map(|(a, _)| a.clone()).unwrap_or(Value::Null),
        "rows_memory": rows.as_ref().map(|(_, b)| b.clone()).unwrap_or(Value::Null),
        "wallets_seen": p1.as_ref().map(|(w, _, _)| w.clone()).unwrap_or(Value::Null),
        "min_tokens": p1.as_ref().map(|(_, m, _)| m.clone()).unwrap_or(Value::Null),
        "active_wallets": p1.as_ref().map(|(_, _, a)| a.clone()).unwrap_or(Value::Null),
        "tokens_indexed": p2.as_ref().map(|(t, _, _)| t.clone()).unwrap_or(Value::Null),
        "pair_evals": p2.as_ref().map(|(_, pe, _)| pe.clone().unwrap_or(Value::Null)).unwrap_or(Value::Null),
        "pairs": pairs,
        "cache_mb": cache_mb_v,
    })
}

// ───────────────────────────── parseSybilBuildRun ─────────────────────────────

/// `pair 缓存:\s*(\d+)\s*条（days=(\d+|\?)，wallets 统计\s*(?:(\d+)\s*个|无（老缓存）)`
fn try_sybil_build_cache_at(
    s: &str,
    after_lit: usize,
) -> Option<(Value, Option<Value>, Option<Value>)> {
    let mut c = skip_ws(s, after_lit);
    let (cp, c1) = parse_digits(s, c)?;
    c = skip_ws(s, c1);
    c = strip_at(s, c, "条（days=")?;
    let days_val: Option<Value>;
    if s[c..].starts_with('?') {
        days_val = None;
        c += 1;
    } else {
        let (d, c2) = parse_digits(s, c)?;
        days_val = Some(num_from_digits(&d));
        c = c2;
    }
    c = strip_at(s, c, "，wallets 统计")?;
    c = skip_ws(s, c);
    if let Some((w, c1)) = parse_digits(s, c) {
        let c2 = skip_ws(s, c1);
        let _ = strip_at(s, c2, "个")?;
        return Some((num_from_digits(&cp), days_val, Some(num_from_digits(&w))));
    }
    let _ = strip_at(s, c, "无（老缓存）")?;
    Some((num_from_digits(&cp), days_val, None))
}

/// `判据模式:\s*edgeMode=(and|or)`
fn try_sybil_mode_at(s: &str, after_lit: usize) -> Option<String> {
    let c = skip_ws(s, after_lit);
    let c = strip_at(s, c, "edgeMode=")?;
    if s[c..].starts_with("and") {
        Some("and".to_string())
    } else if s[c..].starts_with("or") {
        Some("or".to_string())
    } else {
        None
    }
}

/// `一档强边\([^)]*\):\s*(\d+)\s*条`
fn try_sybil_tier_at(s: &str, after_prefix: usize) -> Option<Value> {
    let rest = &s[after_prefix..];
    let close_off = rest.find(')')?;
    let mut c = after_prefix + close_off + 1;
    c = strip_at(s, c, ":")?;
    c = skip_ws(s, c);
    let (n, c1) = parse_digits(s, c)?;
    c = skip_ws(s, c1);
    let _ = strip_at(s, c, "条")?;
    Some(num_from_digits(&n))
}

/// `分发号\(零买入纯卖 tokens>=(\d+)\):\s*(\d+)\s*个`
fn try_sybil_dist_at(s: &str, after_prefix: usize) -> Option<(Value, Value)> {
    let (dt, mut c) = parse_digits(s, after_prefix)?;
    c = strip_at(s, c, "):")?;
    c = skip_ws(s, c);
    let (d, c1) = parse_digits(s, c)?;
    c = skip_ws(s, c1);
    let _ = strip_at(s, c, "个")?;
    Some((num_from_digits(&dt), num_from_digits(&d)))
}

/// `大簇\(size>=(\d+)\):\s*(\d+)\s*个，钱包并集（含分发号）(\d+)\s*个`
fn try_sybil_cluster_at(s: &str, after_prefix: usize) -> Option<(Value, Value, Value)> {
    let (ms, mut c) = parse_digits(s, after_prefix)?;
    c = strip_at(s, c, "):")?;
    c = skip_ws(s, c);
    let (cl, c1) = parse_digits(s, c)?;
    c = skip_ws(s, c1);
    c = strip_at(s, c, "个，钱包并集（含分发号）")?;
    let (w, c2) = parse_digits(s, c)?;
    c = skip_ws(s, c2);
    let _ = strip_at(s, c, "个")?;
    Some((
        num_from_digits(&ms),
        num_from_digits(&cl),
        num_from_digits(&w),
    ))
}

/// `已写入\s+\S+（(\d+)\s*簇\s*\+\s*(\d+)\s*分发号\s*\/\s*(\d+)\s*钱包）`
fn try_sybil_write_at(s: &str, after_lit: usize) -> Option<(Value, Value, Value)> {
    let c = skip_ws_min(s, after_lit)?; // \s+ after 已写入
    let run_start = c;
    let mut run_end = c;
    while let Some((ch, n)) = next_char(s, run_end) {
        if is_js_ws(ch) {
            break;
        }
        run_end = n;
    }
    if run_end == run_start {
        return None;
    }
    let mut positions: Vec<usize> = Vec::new();
    let mut q = run_start;
    while q < run_end {
        let ch = s[q..].chars().next()?;
        if ch == '（' && q > run_start {
            positions.push(q);
        }
        q += ch.len_utf8();
    }
    for pos in positions.into_iter().rev() {
        let mut r = pos + '（'.len_utf8();
        let (cl, r1) = match parse_digits(s, r) {
            Some(x) => x,
            None => continue,
        };
        r = r1;
        r = skip_ws(s, r);
        let mut r = match strip_at(s, r, "簇") {
            Some(x) => x,
            None => continue,
        };
        r = skip_ws(s, r);
        let mut r = match strip_at(s, r, "+") {
            Some(x) => x,
            None => continue,
        };
        r = skip_ws(s, r);
        let (dist, r1) = match parse_digits(s, r) {
            Some(x) => x,
            None => continue,
        };
        r = r1;
        r = skip_ws(s, r);
        let mut r = match strip_at(s, r, "分发号") {
            Some(x) => x,
            None => continue,
        };
        r = skip_ws(s, r);
        let mut r = match strip_at(s, r, "/") {
            Some(x) => x,
            None => continue,
        };
        r = skip_ws(s, r);
        let (w, r1) = match parse_digits(s, r) {
            Some(x) => x,
            None => continue,
        };
        r = r1;
        r = skip_ws(s, r);
        if strip_at(s, r, "钱包）").is_none() {
            continue;
        }
        return Some((
            num_from_digits(&cl),
            num_from_digits(&dist),
            num_from_digits(&w),
        ));
    }
    None
}

/// `parseSybilBuildRun(out)`.
pub fn parse_sybil_build_run(out: &str) -> Value {
    let cache = find_first_lit(out, "pair 缓存:", try_sybil_build_cache_at);
    let mode = find_first_lit(out, "判据模式:", try_sybil_mode_at);
    let t1 = find_first_lit(out, "一档强边(", try_sybil_tier_at);
    let t2 = find_first_lit(out, "二档强边(", try_sybil_tier_at);
    let dist = find_first_lit(out, "分发号(零买入纯卖 tokens>=", try_sybil_dist_at);
    let cl = find_first_lit(out, "大簇(size>=", try_sybil_cluster_at);
    let write = find_first_lit(out, "已写入", try_sybil_write_at);
    json!({
        "cache_pairs": cache.as_ref().map(|(c, _, _)| c.clone()).unwrap_or(Value::Null),
        "source_days": cache.as_ref().map(|(_, d, _)| d.clone().unwrap_or(Value::Null)).unwrap_or(Value::Null),
        "wallets_stat_count": cache.as_ref().map(|(_, _, w)| w.clone().unwrap_or(Value::Null)).unwrap_or(Value::Null),
        "edge_mode": mode.map(Value::String).unwrap_or(Value::Null),
        "tier1_edges": t1.unwrap_or(Value::Null),
        "tier2_edges": t2.unwrap_or(Value::Null),
        "dist_tokens": dist.as_ref().map(|(dt, _)| dt.clone()).unwrap_or(Value::Null),
        "distributors": dist.as_ref().map(|(_, d)| d.clone()).unwrap_or(Value::Null),
        "min_size": cl.as_ref().map(|(ms, _, _)| ms.clone()).unwrap_or(Value::Null),
        "clusters": cl.as_ref().map(|(_, c, _)| c.clone()).unwrap_or(Value::Null),
        "wallets": cl.as_ref().map(|(_, _, w)| w.clone()).unwrap_or(Value::Null),
        "written_clusters": write.as_ref().map(|(c, _, _)| c.clone()).unwrap_or(Value::Null),
        "written_distributors": write.as_ref().map(|(_, d, _)| d.clone()).unwrap_or(Value::Null),
        "written_wallets": write.as_ref().map(|(_, _, w)| w.clone()).unwrap_or(Value::Null),
    })
}

/// CLI wrapper: `richer daily-parse <token|wallet|sybil-scan|sybil-build>` reads
/// stdin and prints the parsed JSON (protocol documentation / test helper).
pub fn run_cli_subcommand(args: &[String]) -> i32 {
    use std::io::Read;
    let kind = args.first().map(String::as_str).unwrap_or("");
    let mut out = String::new();
    if std::io::stdin().read_to_string(&mut out).is_err() {
        eprintln!("daily-parse: 读取 stdin 失败");
        return 1;
    }
    let parsed = match kind {
        "token" => parse_token_profile_run(&out),
        "wallet" => parse_wallet_profiles_run(&out),
        "sybil-scan" => parse_sybil_scan_run(&out),
        "sybil-build" => parse_sybil_build_run(&out),
        other => {
            eprintln!(
                "daily-parse: 未知 kind {other:?}（支持 token / wallet / sybil-scan / sybil-build）"
            );
            return 2;
        }
    };
    println!("{}", parsed);
    0
}
