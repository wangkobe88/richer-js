//! Port of `scripts/daily-model-update/lib/parse.js` (baseline 093732b3):
//! stdout protocol parsers shared by daily step3/step4/step5. Pure, zero deps.
//! Regex semantics are hand-matched (no external regex dependency per O-15).

use serde_json::{json, Map, Value};

fn is_ws_char(c: char) -> bool {
    c.is_whitespace()
}

fn is_word_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn parse_u64_prefix(s: &str) -> Option<(u64, usize)> {
    let bytes = s.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == 0 {
        return None;
    }
    let n: u64 = s[..i].parse().ok()?;
    Some((n, i))
}

fn parse_u64_all(s: &str) -> Option<u64> {
    if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse().ok()
}

fn parse_comma_int(s: &str) -> Option<i64> {
    let cleaned: String = s.chars().filter(|&c| c != ',').collect();
    if cleaned.is_empty() || !cleaned.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    cleaned.parse::<i64>().ok()
}

fn skip_ws(s: &str) -> (&str, usize) {
    let mut i = 0usize;
    for (idx, c) in s.char_indices() {
        if !is_ws_char(c) {
            return (&s[idx..], i);
        }
        i = idx + c.len_utf8();
    }
    ("", i)
}

fn skip_spaces(s: &str) -> (&str, usize) {
    let mut i = 0usize;
    for (idx, c) in s.char_indices() {
        if c != ' ' {
            return (&s[idx..], i);
        }
        i = idx + c.len_utf8();
    }
    ("", i)
}

fn skip_ws0(s: &str) -> &str {
    skip_ws(s).0
}

/// `^token 全集\s+(\d+)$`
fn match_token_line(line: &str) -> Option<u64> {
    let rest = line.strip_prefix("token 全集")?;
    let (rest, skipped) = skip_ws(rest);
    if skipped == 0 {
        return None;
    }
    parse_u64_all(rest)
}

/// `^ticks\s+(\d+)\s*\/\s*(\d+)\s*token（(\d+)ms）`
fn match_ticks_line(line: &str) -> Option<(u64, u64, u64)> {
    let rest = line.strip_prefix("ticks")?;
    let (rest0, sk) = skip_ws(rest);
    if sk == 0 {
        return None;
    }
    let (a, la) = parse_u64_prefix(rest0)?;
    let rest = skip_ws0(&rest0[la..]);
    let rest = rest.strip_prefix('/')?;
    let rest = skip_ws0(rest);
    let (b, lb) = parse_u64_prefix(rest)?;
    let rest = skip_ws0(&rest[lb..]);
    let rest = rest.strip_prefix("token（")?;
    let (c, lc) = parse_u64_prefix(rest)?;
    let rest = &rest[lc..];
    let _ = rest.strip_prefix("ms）")?;
    Some((a, b, c))
}

/// `^写入 token_profiles\s+(\d+)\s*行（source=offline,\s*([^）]+)）`
fn match_write_line(line: &str) -> Option<(u64, String)> {
    let rest = line.strip_prefix("写入 token_profiles")?;
    let (rest0, sk) = skip_ws(rest);
    if sk == 0 {
        return None;
    }
    let (a, la) = parse_u64_prefix(rest0)?;
    let rest = skip_ws0(&rest0[la..]);
    let rest = rest.strip_prefix("行（source=offline,")?;
    let rest = skip_ws0(rest);
    let end = rest.find('）')?;
    let ver = rest[..end].trim().to_string();
    Some((a, ver))
}

/// `^ {2}([a-z_]+) +(\d+) *$`
fn match_category_line(line: &str) -> Option<(String, i64)> {
    let rest = line.strip_prefix("  ")?;
    if rest.starts_with(' ') {
        return None;
    }
    let bytes = rest.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() && (bytes[i].is_ascii_lowercase() || bytes[i] == b'_') {
        i += 1;
    }
    if i == 0 {
        return None;
    }
    let name = rest[..i].to_string();
    let after = &rest[i..];
    let (after0, sp) = skip_spaces(after);
    if sp == 0 {
        return None;
    }
    let (n, ln) = parse_u64_prefix(after0)?;
    let tail = &after0[ln..];
    if !tail.bytes().all(|b| b == b' ') {
        return None;
    }
    Some((name, n as i64))
}

fn split_lines(out: &str) -> Vec<&str> {
    // JS `/m` `$` matches before `\r` in CRLF input; strip CR so line-local
    // matchers see the same logical line.
    out.split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l))
        .collect()
}

/// `parseTokenProfileRun(out)`.
pub fn parse_token_profile_run(out: &str) -> Value {
    let mut tokens: Option<u64> = None;
    let mut ticks: Option<(u64, u64, u64)> = None;
    let mut written: Option<(u64, String)> = None;
    let mut cat = Map::new();
    for line in split_lines(out) {
        if tokens.is_none() {
            tokens = match_token_line(line);
        }
        if ticks.is_none() {
            ticks = match_ticks_line(line);
        }
        if written.is_none() {
            written = match_write_line(line);
        }
        if let Some((name, n)) = match_category_line(line) {
            cat.insert(name, Value::Number(n.into()));
        }
    }
    json!({
        "tokens": tokens.map(|v| json!(v)).unwrap_or(Value::Null),
        "ticks": ticks.map(|(t, _, _)| json!(t)).unwrap_or(Value::Null),
        "tokens_with_ticks": ticks.map(|(_, w, _)| json!(w)).unwrap_or(Value::Null),
        "fetch_ms": ticks.map(|(_, _, m)| json!(m)).unwrap_or(Value::Null),
        "written": written.as_ref().map(|(w, _)| json!(w)).unwrap_or(Value::Null),
        "classifier_version": written.as_ref().map(|(_, v)| Value::String(v.clone())).unwrap_or(Value::Null),
        "category_counts": Value::Object(cat),
    })
}

/// Find a line-local match of an unanchored pattern given as a sequence of
/// literal chunks and capture matchers.
fn find_literal(s: &str, pat: &str) -> Option<usize> {
    s.find(pat)
}

/// Stage1 is matched against the whole output (JS regex `\s` spans newlines:
/// `[阶段1]\s*(\w+)\s+(\d+)\s+行.*?HF(count≥(\d+))=(\d+)`; `.` does not cross lines).
fn try_wallet_stage1(rest: &str) -> Option<(String, u64, u64, u64)> {
    let (r, _) = skip_ws(rest); // \s* (zero allowed)
    let bytes = r.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() && is_word_char(bytes[i] as char) {
        i += 1;
    }
    if i == 0 {
        return None;
    }
    let src = r[..i].to_string();
    let (r2, ws1) = skip_ws(&r[i..]);
    if ws1 == 0 {
        return None;
    }
    let (rows, ln) = parse_u64_prefix(r2)?;
    let (r3, ws2) = skip_ws(&r2[ln..]);
    if ws2 == 0 {
        return None;
    }
    let r3 = r3.strip_prefix("行")?;
    let seg = match r3.find('\n') {
        Some(e) => &r3[..e],
        None => r3,
    };
    let hf_key = "HF(count≥";
    let hp = seg.find(hf_key)?;
    let after = &seg[hp + hf_key.len()..];
    let (thr, lt) = parse_u64_prefix(after)?;
    let after2 = after[lt..].strip_prefix(")=")?;
    let (hff, _) = parse_u64_prefix(after2)?;
    Some((src, rows, thr, hff))
}

/// `parseWalletProfilesRun(out)`.
pub fn parse_wallet_profiles_run(out: &str) -> Value {
    let mut cache_source: Option<String> = None;
    let mut rows_scanned: Option<u64> = None;
    let mut threshold: Option<u64> = None;
    let mut high_freq_found: Option<u64> = None;
    let mut tp_tokens: Option<u64> = None;
    let mut tp_hit: Option<u64> = None;
    let mut hf_profiles: Option<u64> = None;
    let mut upserted: Option<u64> = None;
    {
        let needle = "[阶段1]";
        let mut pos = 0usize;
        while let Some(rel) = out[pos..].find(needle) {
            let start = pos + rel + needle.len();
            if let Some((src, rows, thr, hff)) = try_wallet_stage1(&out[start..]) {
                cache_source = Some(src);
                rows_scanned = Some(rows);
                threshold = Some(thr);
                high_freq_found = Some(hff);
                break;
            }
            pos = start;
        }
    }
    for line in split_lines(out) {
        if tp_tokens.is_none() {
            if let Some(p) = find_literal(line, "[阶段3]") {
                let (rest, ws0) = skip_ws(&line[p + "[阶段3]".len()..]);
                if ws0 > 0 {
                    if let Some((toks, ln)) = parse_u64_prefix(rest) {
                        let (rest2, ws1) = skip_ws(&rest[ln..]);
                        if ws1 > 0 {
                            if let Some(r2) = rest2.strip_prefix("token → 有分类行") {
                                let (r3, ws2) = skip_ws(r2);
                                if ws2 > 0 {
                                    if let Some((hit, _)) = parse_u64_prefix(r3) {
                                        tp_tokens = Some(toks);
                                        tp_hit = Some(hit);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        if hf_profiles.is_none() {
            if let Some(p) = find_literal(line, "[阶段4]") {
                let (rest, ws0) = skip_ws(&line[p + "[阶段4]".len()..]);
                if ws0 > 0 {
                    if let Some((n, ln)) = parse_u64_prefix(rest) {
                        let (rest2, ws1) = skip_ws(&rest[ln..]);
                        if ws1 > 0 && rest2.starts_with("个 HF 钱包 profile") {
                            hf_profiles = Some(n);
                        }
                    }
                }
            }
        }
        if upserted.is_none() {
            if let Some(p) = line.find("===") {
                let rest = skip_ws0(&line[p + 3..]);
                if let Some(r1) = rest.strip_prefix("完成") {
                    let r2 = skip_ws0(r1);
                    if let Some(r3) = r2.strip_prefix("===") {
                        let r4 = skip_ws0(r3);
                        if let Some(r5) = r4.strip_prefix("upsert") {
                            let (r6, sp) = skip_ws(r5);
                            if sp > 0 {
                                if let Some((n, ln)) = parse_u64_prefix(r6) {
                                    let (after, ws) = skip_ws(&r6[ln..]);
                                    if ws > 0 && after.starts_with('行') {
                                        upserted = Some(n);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    json!({
        "cache_source": cache_source.map(Value::String).unwrap_or(Value::Null),
        "rows_scanned": rows_scanned.map(|v| json!(v)).unwrap_or(Value::Null),
        "threshold": threshold.map(|v| json!(v)).unwrap_or(json!(3)),
        "high_freq_found": high_freq_found.map(|v| json!(v)).unwrap_or(Value::Null),
        "tp_tokens": tp_tokens.map(|v| json!(v)).unwrap_or(Value::Null),
        "tp_hit": tp_hit.map(|v| json!(v)).unwrap_or(Value::Null),
        "hf_profiles": hf_profiles.map(|v| json!(v)).unwrap_or(Value::Null),
        "upserted": upserted.map(|v| json!(v)).unwrap_or(Value::Null),
    })
}

/// `parseSybilScanRun(out)`.
pub fn parse_sybil_scan_run(out: &str) -> Value {
    let mut rows_db: Option<u64> = None;
    let mut rows_memory: Option<u64> = None;
    let mut wallets_seen: Option<u64> = None;
    let mut min_tokens: Option<u64> = None;
    let mut active_wallets: Option<u64> = None;
    let mut tokens_indexed: Option<u64> = None;
    let mut pair_evals: Option<i64> = None;
    let mut pairs: Option<i64> = None;
    let mut cache_mb: Option<f64> = None;
    for line in split_lines(out) {
        if rows_db.is_none() {
            if let Some(p) = line.find("[拉取]") {
                let rest = skip_ws0(&line[p + "[拉取]".len()..]);
                if let Some(r1) = rest.strip_prefix("完成：DB") {
                    let (r2, ws1) = skip_ws(r1);
                    if ws1 > 0 {
                        if let Some((a, la)) = parse_u64_prefix(r2) {
                            let (r3, ws2) = skip_ws(&r2[la..]);
                            if ws2 > 0 {
                                if let Some(r4) = r3.strip_prefix("行") {
                                    let r5 = skip_ws0(r4);
                                    if let Some(r6) = r5.strip_prefix("→") {
                                        let r7 = skip_ws0(r6);
                                        if let Some(r8) = r7.strip_prefix("内存") {
                                            let (r9, ws3) = skip_ws(r8);
                                            if ws3 > 0 {
                                                if let Some((b, lb)) = parse_u64_prefix(r9) {
                                                    let (after, ws4) = skip_ws(&r9[lb..]);
                                                    if ws4 > 0 && after.starts_with('行') {
                                                        rows_db = Some(a);
                                                        rows_memory = Some(b);
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        if wallets_seen.is_none() {
            if let Some(p) = line.find("[Pass1]") {
                let (rest, ws0) = skip_ws(&line[p + "[Pass1]".len()..]);
                if ws0 > 0 {
                    if let Some(r1) = rest.strip_prefix("钱包") {
                        let (r2, ws1) = skip_ws(r1);
                        if ws1 > 0 {
                            if let Some((w, lw)) = parse_u64_prefix(r2) {
                                let (r3, ws2) = skip_ws(&r2[lw..]);
                                if ws2 > 0 {
                                    if let Some(r4) = r3.strip_prefix("→") {
                                        let r5 = skip_ws0(r4);
                                        if let Some(r6) = r5.strip_prefix("活跃（>=") {
                                            let r7 = skip_ws0(r6);
                                            if let Some((m, lm)) = parse_u64_prefix(r7) {
                                                let r8 = skip_ws0(&r7[lm..]);
                                                if let Some(r9) = r8.strip_prefix("token）") {
                                                    if let Some((a, _)) = parse_u64_prefix(r9) {
                                                        wallets_seen = Some(w);
                                                        min_tokens = Some(m);
                                                        active_wallets = Some(a);
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        if tokens_indexed.is_none() {
            if let Some(p) = line.find("[Pass2]") {
                let (rest, ws0) = skip_ws(&line[p + "[Pass2]".len()..]);
                if ws0 > 0 {
                    if let Some(r1) = rest.strip_prefix("token 首买索引") {
                        let (r2, ws1) = skip_ws(r1);
                        if ws1 > 0 {
                            if let Some((t, lt)) = parse_u64_prefix(r2) {
                                let r3 = &r2[lt..];
                                if let Some(r4) = r3.strip_prefix("，配对评估") {
                                    let (r5, ws2) = skip_ws(r4);
                                    if ws2 > 0 {
                                        let end = r5
                                            .find(|c: char| !(c.is_ascii_digit() || c == ','));
                                        if let Some(e) = end {
                                            if let Some(pe) = parse_comma_int(&r5[..e]) {
                                                let (r6, ws3) = skip_ws(&r5[e..]);
                                                if ws3 > 0 {
                                                    if let Some(r7) = r6.strip_prefix("次，pair 总数")
                                                    {
                                                        let (r8, ws4) = skip_ws(r7);
                                                        if ws4 > 0 {
                                                            let e2 = r8
                                                                .find(|c: char| {
                                                                    !(c.is_ascii_digit() || c == ',')
                                                                })
                                                                .unwrap_or(r8.len());
                                                            if e2 > 0 {
                                                                if let Some(pc) =
                                                                    parse_comma_int(&r8[..e2])
                                                                {
                                                                    tokens_indexed = Some(t);
                                                                    pair_evals = Some(pe);
                                                                    pairs = Some(pc);
                                                                }
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        if cache_mb.is_none() {
            if let Some(p) = line.find("[缓存]") {
                let (rest, ws0) = skip_ws(&line[p + "[缓存]".len()..]);
                if ws0 > 0 {
                    if let Some(r1) = rest.strip_prefix("pair 统计 dump →") {
                        let (r2, ws1) = skip_ws(r1);
                        if ws1 > 0 {
                            let path_len = r2
                                .chars()
                                .take_while(|c| !c.is_whitespace() && *c != '（')
                                .map(|c| c.len_utf8())
                                .sum::<usize>();
                            if path_len > 0 {
                                if let Some(open) = r2[path_len..].find('（') {
                                    let inside = &r2[path_len + open + '（'.len_utf8()..];
                                    let e = inside
                                        .find(|c: char| !(c.is_ascii_digit() || c == ','))
                                        .unwrap_or(inside.len());
                                    if e > 0 {
                                        if let Some(n) = parse_comma_int(&inside[..e]) {
                                            let (r3, ws2) = skip_ws(&inside[e..]);
                                            if ws2 > 0 {
                                                if let Some(r4) = r3.strip_prefix("对，") {
                                                    let r5 = skip_ws0(r4);
                                                    let e2 = r5
                                                        .find(|c: char| {
                                                            !(c.is_ascii_digit() || c == '.')
                                                        })
                                                        .unwrap_or(r5.len());
                                                    if e2 > 0 {
                                                        if let Ok(mb) = r5[..e2].parse::<f64>() {
                                                            let (r6, ws3) = skip_ws(&r5[e2..]);
                                                            if ws3 > 0
                                                                && r6.starts_with("MB")
                                                            {
                                                                cache_mb = Some(mb);
                                                                if pairs.is_none() {
                                                                    pairs = Some(n);
                                                                }
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    json!({
        "rows_db": rows_db.map(|v| json!(v)).unwrap_or(Value::Null),
        "rows_memory": rows_memory.map(|v| json!(v)).unwrap_or(Value::Null),
        "wallets_seen": wallets_seen.map(|v| json!(v)).unwrap_or(Value::Null),
        "min_tokens": min_tokens.map(|v| json!(v)).unwrap_or(Value::Null),
        "active_wallets": active_wallets.map(|v| json!(v)).unwrap_or(Value::Null),
        "tokens_indexed": tokens_indexed.map(|v| json!(v)).unwrap_or(Value::Null),
        "pair_evals": pair_evals.map(|v| json!(v)).unwrap_or(Value::Null),
        "pairs": pairs.map(|v| json!(v)).unwrap_or(Value::Null),
        "cache_mb": cache_mb.map(|v| json!(v)).unwrap_or(Value::Null),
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

/// `parseSybilBuildRun(out)`.
pub fn parse_sybil_build_run(out: &str) -> Value {
    let mut cache_pairs: Option<u64> = None;
    let mut source_days: Option<u64> = None;
    let mut wallets_stat_count: Option<u64> = None;
    let mut edge_mode: Option<String> = None;
    let mut tier1_edges: Option<u64> = None;
    let mut tier2_edges: Option<u64> = None;
    let mut dist_tokens: Option<u64> = None;
    let mut distributors: Option<u64> = None;
    let mut min_size: Option<u64> = None;
    let mut clusters: Option<u64> = None;
    let mut wallets: Option<u64> = None;
    let mut written_clusters: Option<u64> = None;
    let mut written_distributors: Option<u64> = None;
    let mut written_wallets: Option<u64> = None;
    for line in split_lines(out) {
        if cache_pairs.is_none() {
            if let Some(p) = line.find("pair 缓存:") {
                let rest = skip_ws0(&line[p + "pair 缓存:".len()..]);
                if let Some((cp, lcp)) = parse_u64_prefix(rest) {
                    let r1 = skip_ws0(&rest[lcp..]);
                    if let Some(r2) = r1.strip_prefix("条（days=") {
                        if let Some(q) = r2.find('，') {
                            let days_part = &r2[..q];
                            let after = &r2[q + '，'.len_utf8()..];
                            let days_ok = days_part == "?"
                                || (!days_part.is_empty()
                                    && days_part.bytes().all(|b| b.is_ascii_digit()));
                            if days_ok {
                                if let Some(w) = after.strip_prefix("wallets 统计") {
                                    let w2 = skip_ws0(w);
                                    let wallets_ok = if let Some((n, ln)) = parse_u64_prefix(w2) {
                                        let (r, _) = skip_ws(&w2[ln..]);
                                        if r.starts_with("个") {
                                            Some(Some(n))
                                        } else {
                                            None
                                        }
                                    } else if w2.starts_with("无（老缓存）") {
                                        Some(None)
                                    } else {
                                        None
                                    };
                                    if let Some(ws_count) = wallets_ok {
                                        cache_pairs = Some(cp);
                                        if days_part != "?" {
                                            source_days = parse_u64_all(days_part);
                                        }
                                        wallets_stat_count = ws_count;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        if edge_mode.is_none() {
            if let Some(p) = line.find("判据模式:") {
                let rest = skip_ws0(&line[p + "判据模式:".len()..]);
                if let Some(r1) = rest.strip_prefix("edgeMode=") {
                    if r1.starts_with("and") {
                        edge_mode = Some("and".to_string());
                    } else if r1.starts_with("or") {
                        edge_mode = Some("or".to_string());
                    }
                }
            }
        }
        if tier1_edges.is_none() {
            if let Some(p) = line.find("一档强边(") {
                if let Some(close) = line[p + "一档强边(".len()..].find(')') {
                    let after_paren = p + "一档强边(".len() + close + 1;
                    if let Some(r) = line[after_paren..].strip_prefix(":") {
                        let r2 = skip_ws0(r);
                        if let Some((n, ln)) = parse_u64_prefix(r2) {
                            let (tail, _) = skip_ws(&r2[ln..]);
                            if tail.starts_with("条") {
                                tier1_edges = Some(n);
                            }
                        }
                    }
                }
            }
        }
        if tier2_edges.is_none() {
            if let Some(p) = line.find("二档强边(") {
                if let Some(close) = line[p + "二档强边(".len()..].find(')') {
                    let after_paren = p + "二档强边(".len() + close + 1;
                    if let Some(r) = line[after_paren..].strip_prefix(":") {
                        let r2 = skip_ws0(r);
                        if let Some((n, ln)) = parse_u64_prefix(r2) {
                            let (tail, _) = skip_ws(&r2[ln..]);
                            if tail.starts_with("条") {
                                tier2_edges = Some(n);
                            }
                        }
                    }
                }
            }
        }
        if dist_tokens.is_none() {
            if let Some(p) = line.find("分发号(零买入纯卖 tokens>=") {
                let rest = &line[p + "分发号(零买入纯卖 tokens>=".len()..];
                if let Some((dt, ldt)) = parse_u64_prefix(rest) {
                    let after = &rest[ldt..];
                    if let Some(r1) = after.strip_prefix("):") {
                        let r2 = skip_ws0(r1);
                        if let Some((d, ld)) = parse_u64_prefix(r2) {
                            let (tail, _) = skip_ws(&r2[ld..]);
                            if tail.starts_with("个") {
                                dist_tokens = Some(dt);
                                distributors = Some(d);
                            }
                        }
                    }
                }
            }
        }
        if min_size.is_none() {
            if let Some(p) = line.find("大簇(size>=") {
                let rest = &line[p + "大簇(size>=".len()..];
                if let Some((ms, lms)) = parse_u64_prefix(rest) {
                    let after = &rest[lms..];
                    if let Some(r1) = after.strip_prefix("):") {
                        let r2 = skip_ws0(r1);
                        if let Some((c, lc)) = parse_u64_prefix(r2) {
                            let (r3, _) = skip_ws(&r2[lc..]);
                            if let Some(r4) = r3.strip_prefix("个，钱包并集（含分发号）") {
                                let r5 = skip_ws0(r4);
                                if let Some((w, lw)) = parse_u64_prefix(r5) {
                                    let (tail, _) = skip_ws(&r5[lw..]);
                                    if tail.starts_with("个") {
                                        min_size = Some(ms);
                                        clusters = Some(c);
                                        wallets = Some(w);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        if written_clusters.is_none() {
            if let Some(p) = line.find("已写入") {
                let (rest, ws0) = skip_ws(&line[p + "已写入".len()..]);
                if ws0 > 0 {
                    if let Some(open) = rest.find('（') {
                        let path_part = &rest[..open];
                        if !path_part.is_empty() && !path_part.chars().any(is_ws_char) {
                            let inside = &rest[open + '（'.len_utf8()..];
                            if let Some((c, lc)) = parse_u64_prefix(inside) {
                                let r1 = skip_ws0(&inside[lc..]);
                                if let Some(r2) = r1.strip_prefix("簇") {
                                    let r3 = skip_ws0(r2);
                                    if let Some(r4) = r3.strip_prefix("+") {
                                        let r5 = skip_ws0(r4);
                                        if let Some((d, ld)) = parse_u64_prefix(r5) {
                                            let r6 = skip_ws0(&r5[ld..]);
                                            if let Some(r7) = r6.strip_prefix("分发号") {
                                                let r8 = skip_ws0(r7);
                                                if let Some(r9) = r8.strip_prefix("/") {
                                                    let r10 = skip_ws0(r9);
                                                    if let Some((w, lw)) = parse_u64_prefix(r10) {
                                                        let (tail, _) = skip_ws(&r10[lw..]);
                                                        if tail.starts_with("钱包）") {
                                                            written_clusters = Some(c);
                                                            written_distributors = Some(d);
                                                            written_wallets = Some(w);
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    json!({
        "cache_pairs": cache_pairs.map(|v| json!(v)).unwrap_or(Value::Null),
        "source_days": source_days.map(|v| json!(v)).unwrap_or(Value::Null),
        "wallets_stat_count": wallets_stat_count.map(|v| json!(v)).unwrap_or(Value::Null),
        "edge_mode": edge_mode.map(Value::String).unwrap_or(Value::Null),
        "tier1_edges": tier1_edges.map(|v| json!(v)).unwrap_or(Value::Null),
        "tier2_edges": tier2_edges.map(|v| json!(v)).unwrap_or(Value::Null),
        "dist_tokens": dist_tokens.map(|v| json!(v)).unwrap_or(Value::Null),
        "distributors": distributors.map(|v| json!(v)).unwrap_or(Value::Null),
        "min_size": min_size.map(|v| json!(v)).unwrap_or(Value::Null),
        "clusters": clusters.map(|v| json!(v)).unwrap_or(Value::Null),
        "wallets": wallets.map(|v| json!(v)).unwrap_or(Value::Null),
        "written_clusters": written_clusters.map(|v| json!(v)).unwrap_or(Value::Null),
        "written_distributors": written_distributors.map(|v| json!(v)).unwrap_or(Value::Null),
        "written_wallets": written_wallets.map(|v| json!(v)).unwrap_or(Value::Null),
    })
}
