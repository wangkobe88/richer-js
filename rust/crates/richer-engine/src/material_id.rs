//! `extractNarrativeMaterialId(rawApiData)` — pure URL classification /
//! material-id extractor (abstract-engine-mechanisms.md §8.5, B7 option (a)).
//!
//! Port of the subset of `src/narrative/utils/{url-classifier,material-id-extractor}.mjs`
//! required for the `narrative_material_id` column. No regex crate dependency;
//! the JS patterns are implemented with deterministic string scanners.

use indexmap::IndexSet;
use serde_json::Value;

const NON_STANDALONE_DOMAINS: [&str; 26] = [
    "t.me",
    "telegram.org",
    "discord.gg",
    "discord.com",
    "pancakeswap.finance",
    "pancakeswap.com",
    "uniswap.org",
    "dexscreener.com",
    "dextools.io",
    "geckoterminal.com",
    "ave.ai",
    "birdeye.so",
    "jupiter.ag",
    "raydium.io",
    "google.com",
    "bing.com",
    "baidu.com",
    "facebook.com",
    "linkedin.com",
    "tinyurl.com",
    "bit.ly",
    "t.co",
    "lnkd.in",
    "four.meme",
    "pump.fun",
    "moonshot.money",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ItemType {
    Tweet,
    Account,
    Community,
    Video,
    Post,
    Reel,
    Profile,
    Channel,
    UserProfile,
    Note,
    Article,
    Website,
    Other,
}

#[derive(Debug, Clone)]
struct ClassifiedItem {
    kind: ItemType,
    platform: &'static str,
    url: String,
}

// ───────────────────────────── URL scanning helpers ─────────────────────────────

fn is_url_ws(ch: char) -> bool {
    // JS regex `[^\s<>"]` whitespace class `\s`.
    matches!(
        ch,
        ' ' | '\t'
            | '\r'
            | '\n'
            | '\u{0b}'
            | '\u{0c}'
            | '\u{00a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    ) || ch == '<'
        || ch == '>'
        || ch == '"'
}

/// `extractAllUrls(data)`: traverse up to depth 20; find `https?://[^\s<>"]+`
/// (case-insensitive scheme) in every string; trim trailing `[.,;:!?)>]+`;
/// dedupe preserving first-seen order.
pub fn extract_all_urls(data: &Value) -> Vec<String> {
    let mut seen: IndexSet<String> = IndexSet::new();
    traverse_urls(data, 0, &mut seen);
    seen.into_iter().collect()
}

fn traverse_urls(v: &Value, depth: usize, out: &mut IndexSet<String>) {
    if depth > 20 {
        return;
    }
    match v {
        Value::String(s) => {
            for url in find_urls_in_string(s) {
                out.insert(url);
            }
        }
        Value::Array(items) => {
            for item in items {
                traverse_urls(item, depth + 1, out);
            }
        }
        Value::Object(map) => {
            for val in map.values() {
                traverse_urls(val, depth + 1, out);
            }
        }
        _ => {}
    }
}

fn find_urls_in_string(s: &str) -> Vec<String> {
    let bytes = s.as_bytes();
    let lower = s.to_ascii_lowercase();
    let mut out = Vec::new();
    let mut i = 0usize;
    while i + 7 <= bytes.len() {
        if bytes[i].is_ascii() {
            let rest = &lower[i..];
            let starts = rest.starts_with("http://") || rest.starts_with("https://");
            if starts {
                // Find end at whitespace / < > "
                let mut end = i;
                for (off, ch) in s[i..].char_indices() {
                    if is_url_ws(ch) {
                        break;
                    }
                    end = i + off + ch.len_utf8();
                }
                let raw = &s[i..end];
                let cleaned = raw
                    .trim_end_matches(|c: char| matches!(c, '.' | ',' | ';' | ':' | '!' | '?' | ')' | '>'));
                if !cleaned.is_empty() {
                    out.push(cleaned.to_string());
                }
                i = if end > i { end } else { i + 1 };
                continue;
            }
        }
        // Advance by one UTF-8 char (or one ASCII byte) without slicing mid-char.
        i += s[i..].chars().next().map(|c| c.len_utf8()).unwrap_or(1);
    }
    out
}

struct ParsedUrl {
    host: String,
    path: String,
}

/// Minimal WHATWG-URL-ish parser: scheme://authority/path?query#hash.
fn parse_url(url: &str) -> Option<ParsedUrl> {
    let lower = url.to_ascii_lowercase();
    let scheme_end = if lower.starts_with("http://") {
        7
    } else if lower.starts_with("https://") {
        8
    } else {
        return None;
    };
    let rest_raw = &url[scheme_end..];
    // WHATWG special http(s) schemes treat `\` as `/`.
    let rest_norm;
    let rest: &str = if rest_raw.contains('\\') {
        rest_norm = rest_raw.replace('\\', "/");
        rest_norm.as_str()
    } else {
        rest_raw
    };
    let auth_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let auth = &rest[..auth_end];
    let mut hostport = auth.rsplit('@').next().unwrap_or(auth);
    // Strip port (ignore IPv6 in brackets for this subset).
    if let Some(colon) = hostport.rfind(':') {
        if hostport[colon + 1..].chars().all(|c| c.is_ascii_digit()) && !hostport.starts_with('[') {
            hostport = &hostport[..colon];
        }
    }
    let host = hostport.to_ascii_lowercase();
    if host.is_empty() {
        return None;
    }
    let after_auth = &rest[auth_end..];
    let path_start = after_auth.starts_with('/');
    let raw_path = if path_start {
        &after_auth[..after_auth.find(['?', '#']).unwrap_or(after_auth.len())]
    } else {
        "/"
    };
    let path = normalize_dot_segments(raw_path);
    Some(ParsedUrl { host, path })
}

/// WHATWG URL path dot-segment resolution (`.` / `..`, incl. `%2e` forms).
fn normalize_dot_segments(path: &str) -> String {
    if !path.starts_with('/') {
        return path.to_string();
    }
    let mut trailing_slash = false;
    if path.ends_with('/') && path.len() > 1 {
        trailing_slash = true;
    }
    let mut segs: Vec<&str> = Vec::new();
    for seg in path[1..].split('/') {
        let lo = seg.to_ascii_lowercase();
        let is_single = lo == "." || lo == "%2e";
        let is_double =
            lo == ".." || lo == ".%2e" || lo == "%2e." || lo == "%2e%2e";
        if is_double {
            segs.pop();
            trailing_slash = true;
        } else if is_single {
            trailing_slash = true;
        } else {
            segs.push(seg);
            trailing_slash = false;
        }
    }
    let mut out = String::from("/");
    out.push_str(&segs.join("/"));
    if trailing_slash && !out.ends_with('/') {
        out.push('/');
    }
    out
}

fn host_is_twitter_like(host: &str) -> bool {
    matches!(
        host,
        "twitter.com" | "www.twitter.com" | "x.com" | "www.x.com"
    )
}

fn ci_find(haystack: &str, needle: &str) -> Option<usize> {
    let h = haystack.to_ascii_lowercase();
    let n = needle.to_ascii_lowercase();
    h.find(&n)
}

fn ci_contains(haystack: &str, needle: &str) -> bool {
    ci_find(haystack, needle).is_some()
}

fn is_word_dash(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || ch == '_' || ch == '-'
}

fn digits_len_after(s: &str, start: usize) -> usize {
    s[start..].chars().take_while(|c| c.is_ascii_digit()).count()
}

fn word_prefix_len(s: &str, start: usize) -> usize {
    let mut bytes = 0;
    for ch in s[start..].chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            bytes += ch.len_utf8();
        } else {
            break;
        }
    }
    bytes
}

fn word_dash_prefix_len(s: &str, start: usize) -> usize {
    let mut bytes = 0;
    for ch in s[start..].chars() {
        if is_word_dash(ch) {
            bytes += ch.len_utf8();
        } else {
            break;
        }
    }
    bytes
}

// ───────────────────────────── classifyUrl ─────────────────────────────

fn is_image_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    const EXTS: [&str; 8] = [
        ".jpg", ".jpeg", ".png", ".gif", ".bmp", ".webp", ".svg", ".ico",
    ];
    if EXTS.iter().any(|e| lower.ends_with(e)) {
        return true;
    }
    for e in EXTS {
        if lower.contains(&format!("{}?", e)) {
            return true;
        }
    }
    const PATTERNS: [&str; 6] = [
        "/images/",
        "/img/",
        "/photos/",
        "/avatars/",
        "/icons/",
        "static.four.meme",
    ];
    PATTERNS.iter().any(|p| lower.contains(p))
}

fn is_twitter_tweet(url: &str) -> bool {
    // /^https?:\/\/(www\.)?(twitter|x)\.com\/(i\/web\/|[\w-]+\/)status\/\d+/
    let rest = if let Some(r) = url.strip_prefix("https://") {
        r
    } else if let Some(r) = url.strip_prefix("http://") {
        r
    } else {
        return false;
    };
    let rest = rest.strip_prefix("www.").unwrap_or(rest);
    let rest = if let Some(r) = rest.strip_prefix("twitter.com/") {
        r
    } else if let Some(r) = rest.strip_prefix("x.com/") {
        r
    } else {
        return false;
    };
    let after = if let Some(r) = rest.strip_prefix("i/web/") {
        r
    } else {
        let l = word_dash_prefix_len(rest, 0);
        if l == 0 || !rest[l..].starts_with('/') {
            return false;
        }
        &rest[l + 1..]
    };
    if let Some(r) = after.strip_prefix("status/") {
        digits_len_after(r, 0) > 0
    } else {
        false
    }
}

fn is_twitter_account(url: &str) -> bool {
    let parsed = match parse_url(url) {
        Some(p) => p,
        None => return false,
    };
    if !host_is_twitter_like(&parsed.host) {
        return false;
    }
    let p = &parsed.path;
    if !p.starts_with('/') {
        return false;
    }
    let body = &p[1..];
    let body = body.strip_suffix('/').unwrap_or(body);
    if body.is_empty() || body.contains('/') {
        return false;
    }
    if !body.chars().all(is_word_dash) {
        return false;
    }
    // Regex is case-sensitive: [\w-]+ plus lowercase protocol/host from URL.
    // JS URL keeps pathname case, regex [\w-] matches ASCII letters/digits/_/-.
    true
}

fn is_twitter_community(url: &str) -> bool {
    let rest = if let Some(r) = url.strip_prefix("https://") {
        r
    } else if let Some(r) = url.strip_prefix("http://") {
        r
    } else {
        return false;
    };
    let rest = rest.strip_prefix("www.").unwrap_or(rest);
    let rest = if let Some(r) = rest.strip_prefix("twitter.com/") {
        r
    } else if let Some(r) = rest.strip_prefix("x.com/") {
        r
    } else {
        return false;
    };
    match rest.strip_prefix("i/communities/") {
        Some(r) => digits_len_after(r, 0) > 0,
        None => false,
    }
}

fn is_weibo(url: &str) -> bool {
    if ci_contains(url, "weibo.com") {
        return true;
    }
    // vveib[o0]\.com | vveibo\d*\.com  (second arm requires literal `o` before digits)
    let lower = url.to_ascii_lowercase();
    let mut idx = 0usize;
    while let Some(pos) = lower[idx..].find("vveib") {
        let start = idx + pos;
        let after = &lower[start + 5..];
        if after.starts_with("o.com") || after.starts_with("0.com") {
            return true;
        }
        if let Some(after_o) = after.strip_prefix('o') {
            let digits: usize = after_o
                .chars()
                .take_while(|c| c.is_ascii_digit())
                .count();
            if after_o[digits..].starts_with(".com") {
                return true;
            }
        }
        idx = start + 5;
        if idx >= lower.len() {
            break;
        }
    }
    false
}

fn is_weibo_user_profile(url: &str) -> bool {
    // /weibo\.com\/u\/\d+/i
    let lower = url.to_ascii_lowercase();
    let mut idx = 0usize;
    while let Some(pos) = lower[idx..].find("weibo.com/u/") {
        let start = idx + pos + "weibo.com/u/".len();
        if digits_len_after(&lower, start) > 0 {
            return true;
        }
        idx = start;
    }
    false
}

fn is_instagram_post(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    for dom in ["instagram.com/", "instagr.am/"] {
        let mut idx = 0usize;
        while let Some(pos) = lower[idx..].find(dom) {
            let after = &lower[idx + pos + dom.len()..];
            if let Some(rest) = after.strip_prefix("p/") {
                if word_dash_prefix_len(rest, 0) > 0 {
                    return true;
                }
            }
            if let Some(rest) = after.strip_prefix("reel/") {
                if word_dash_prefix_len(rest, 0) > 0 {
                    return true;
                }
            }
            if let Some(rest) = after.strip_prefix("reels/") {
                if word_dash_prefix_len(rest, 0) > 0 {
                    return true;
                }
            }
            idx = idx + pos + dom.len();
        }
    }
    false
}

fn is_instagram_profile(url: &str) -> bool {
    if is_instagram_post(url) {
        return false;
    }
    // /instagram\.com\/(?!explore|accounts|...)[\w.]+\/?$/i
    let lower = url.to_ascii_lowercase();
    let marker = "instagram.com/";
    let pos = match lower.rfind(marker) {
        Some(p) => p,
        None => return false,
    };
    // Ensure the match isn't part of a longer domain? JS regex matches substring anywhere.
    let mut rest = &url[pos + marker.len()..];
    // Query/hash are not stripped by this regex; '?' fails [\w.]+/?$.
    if let Some(stripped) = rest.strip_suffix('/') {
        rest = stripped;
    }
    if rest.is_empty() {
        return false;
    }
    if !rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.') {
        return false;
    }
    const EXCLUDED: [&str; 16] = [
        "explore", "accounts", "direct", "stories", "reels", "p", "reel", "login", "signup",
        "legal", "about", "developer", "help", "api", "static", "cdn",
    ];
    const EXCLUDED2: [&str; 2] = ["graphql", "query"];
    let lrest = rest.to_ascii_lowercase();
    if EXCLUDED
        .iter()
        .chain(EXCLUDED2.iter())
        .any(|kw| lrest.starts_with(kw))
    {
        return false;
    }
    true
}

fn is_amazon_product(url: &str) -> bool {
    let parsed = match parse_url(url) {
        Some(p) => p,
        None => return false,
    };
    let host_ok = matches!(
        parsed.host.as_str(),
        "amazon.com" | "www.amazon.com" | "smile.amazon.com"
    );
    host_ok && (parsed.path.contains("/dp/") || parsed.path.contains("/gp/product/"))
}

fn is_telegram(url: &str) -> bool {
    if ci_contains(url, "telegram.org") {
        return true;
    }
    let lower = url.to_ascii_lowercase();
    let mut idx = 0usize;
    while let Some(pos) = lower[idx..].find("t.me") {
        let abs = idx + pos;
        let prev_ok = abs == 0
            || matches!(lower.as_bytes()[abs - 1], b'/' | b'@' | b'.');
        if prev_ok {
            return true;
        }
        idx = abs + 4;
        if idx >= lower.len() {
            break;
        }
    }
    false
}

fn is_binance_square(url: &str) -> bool {
    // /binance\.com\/.*\/square\//i
    let lower = url.to_ascii_lowercase();
    let mut idx = 0usize;
    while let Some(pos) = lower[idx..].find("binance.com/") {
        let after_start = idx + pos + "binance.com/".len();
        if let Some(sq) = lower[after_start..].find("/square/") {
            // `.*` allows any chars including empty; we already consumed at least 1 char after slash.
            if sq >= 1 {
                return true;
            }
            return true;
        }
        idx = after_start;
    }
    false
}

fn is_dex_url(url: &str) -> bool {
    const DOMAINS: [&str; 9] = [
        "pancakeswap.finance",
        "pancakeswap.com",
        "uniswap.org",
        "sushiswap.com",
        "curve.fi",
        "1inch.io",
        "raydium.io",
        "jupiter.ag",
        "orca.so",
    ];
    DOMAINS.iter().any(|d| ci_contains(url, d))
}

fn classify_url(url: &str) -> Option<ClassifiedItem> {
    if is_image_url(url) {
        return None;
    }
    let lower = url.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return None;
    }
    let mk = |kind: ItemType, platform: &'static str| {
        Some(ClassifiedItem {
            kind,
            platform,
            url: url.to_string(),
        })
    };
    if is_twitter_tweet(url) {
        return mk(ItemType::Tweet, "twitter");
    }
    if is_twitter_account(url) {
        return mk(ItemType::Account, "twitter");
    }
    if is_twitter_community(url) {
        return mk(ItemType::Community, "twitter");
    }
    if is_weibo_user_profile(url) {
        return mk(ItemType::UserProfile, "weibo");
    }
    if is_weibo(url) {
        return mk(ItemType::Post, "weibo");
    }
    let is_yt_channel = {
        let l = url.to_ascii_lowercase();
        l.contains("youtube.com/channel/uc") || l.contains("youtube.com/@")
    };
    // JS regex /youtube\.com\/(channel\/UC|@)/i — exact char after channel/ is 'U' 'C' (case-insensitive).
    if is_yt_channel {
        return mk(ItemType::Channel, "youtube");
    }
    if ci_contains(url, "youtube.com") || ci_contains(url, "youtu.be") {
        return mk(ItemType::Video, "youtube");
    }
    let is_tt_profile = {
        // /tiktok\.com\/@[\w.-]+\/?$/i && !/\/video\//i
        let lower = url.to_ascii_lowercase();
        !lower.contains("/video/") && {
            match lower.rfind("tiktok.com/@") {
                Some(p) => {
                    let rest = &url[p + "tiktok.com/@".len()..];
                    let body = rest.strip_suffix('/').unwrap_or(rest);
                    !body.is_empty()
                        && body
                            .chars()
                            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-')
                }
                None => false,
            }
        }
    };
    if is_tt_profile {
        return mk(ItemType::UserProfile, "tiktok");
    }
    if ci_contains(url, "tiktok.com") {
        return mk(ItemType::Video, "tiktok");
    }
    let is_douyin_profile = ci_contains(url, "douyin.com/user/");
    if is_douyin_profile {
        return mk(ItemType::UserProfile, "douyin");
    }
    if ci_contains(url, "douyin.com") {
        return mk(ItemType::Video, "douyin");
    }
    if ci_contains(url, "bilibili.com") || ci_contains(url, "b23.tv") {
        return mk(ItemType::Video, "bilibili");
    }
    if is_instagram_post(url) {
        let is_reel = {
            let lower = url.to_ascii_lowercase();
            lower.contains("/reel/") || lower.contains("/reels/")
        };
        return mk(
            if is_reel { ItemType::Reel } else { ItemType::Post },
            "instagram",
        );
    }
    if is_instagram_profile(url) {
        return mk(ItemType::UserProfile, "instagram");
    }
    if ci_contains(url, "xiaohongshu.com/user/profile/") {
        return mk(ItemType::UserProfile, "xiaohongshu");
    }
    if ci_contains(url, "xiaohongshu.com") || ci_contains(url, "xhslink.com") {
        return mk(ItemType::Note, "xiaohongshu");
    }
    if ci_contains(url, "mp.weixin.qq.com") || ci_contains(url, "wx.") {
        return mk(ItemType::Article, "weixin");
    }
    if ci_contains(url, "github.com") {
        return mk(ItemType::Other, "github");
    }
    if is_amazon_product(url) {
        return mk(ItemType::Other, "amazon");
    }
    if is_telegram(url) {
        return mk(ItemType::Channel, "telegram");
    }
    if ci_contains(url, "discord.com") || ci_contains(url, "discord.gg") {
        return mk(ItemType::Other, "discord");
    }
    if is_binance_square(url) {
        let lower = url.to_ascii_lowercase();
        if lower.contains("/square/post/") {
            return mk(ItemType::Post, "binanceSquare");
        }
        if lower.contains("/square/profile/") {
            return mk(ItemType::Profile, "binanceSquare");
        }
        return mk(ItemType::Other, "binanceSquare");
    }
    if is_dex_url(url) {
        return None;
    }
    mk(ItemType::Website, "websites")
}

// ───────────────────────────── pattern extractors ─────────────────────────────

fn extract_status_id(url: &str) -> Option<String> {
    // /(?:x\.com|twitter\.com)\/[^/]+\/status\/(\d+)/i — earliest match across domains.
    let lower = url.to_ascii_lowercase();
    let mut best: Option<(usize, String)> = None;
    for dom in ["x.com/", "twitter.com/"] {
        let mut idx = 0usize;
        while let Some(pos) = lower[idx..].find(dom) {
            let abs = idx + pos;
            let after_start = abs + dom.len();
            if let Some(slash) = lower[after_start..].find('/') {
                let seg = &lower[after_start..after_start + slash];
                if !seg.is_empty() {
                    let rest_start = after_start + slash + 1;
                    if lower[rest_start..].starts_with("status/") {
                        let num_start = rest_start + "status/".len();
                        let cnt = digits_len_after(&lower, num_start);
                        if cnt > 0 {
                            let hit = (abs, lower[num_start..num_start + cnt].to_string());
                            if best.as_ref().map(|(p, _)| *p > hit.0).unwrap_or(true) {
                                best = Some(hit);
                            }
                        }
                    }
                }
            }
            idx = after_start;
            if idx >= lower.len() {
                break;
            }
        }
    }
    best.map(|(_, id)| id)
}

fn extract_community_id(url: &str) -> Option<String> {
    let lower = url.to_ascii_lowercase();
    let marker = "/i/communities/";
    let pos = lower.find(marker)?;
    let start = pos + marker.len();
    let cnt = digits_len_after(&lower, start);
    if cnt > 0 {
        Some(lower[start..start + cnt].to_string())
    } else {
        None
    }
}

fn extract_twitter_account(url: &str) -> Option<String> {
    // /(?:x\.com|twitter\.com)\/([\w-]+)\/?$/i
    let lower = url.to_ascii_lowercase();
    let mut best: Option<(usize, String)> = None;
    for dom in ["x.com/", "twitter.com/"] {
        let mut idx = 0usize;
        while let Some(pos) = lower[idx..].find(dom) {
            let start = idx + pos + dom.len();
            let mut rest = &lower[start..];
            if let Some(stripped) = rest.strip_suffix('/') {
                rest = stripped;
            }
            if !rest.is_empty() && rest.chars().all(is_word_dash) {
                let cand = rest.to_string();
                if let Some((prev_pos, _)) = &best {
                    if *prev_pos > pos {
                        best = Some((pos, cand));
                    }
                } else {
                    best = Some((pos, cand));
                }
            }
            idx = start;
            if idx >= lower.len() {
                break;
            }
        }
    }
    if let Some((_, username)) = best {
        const SYSTEM: [&str; 5] = ["i", "search", "explore", "home", "settings"];
        if !SYSTEM.contains(&username.as_str()) {
            return Some(format!("tw:{}", username));
        }
    }
    None
}

/// Find `prefix<charset>suffix` returning captured group bytes (charset length ≥1).
fn extract_videos(classified: &[ClassifiedItem]) -> Option<String> {
    let urls_of = |platform: &str| -> Vec<&ClassifiedItem> {
        classified
            .iter()
            .filter(|it| it.platform == platform)
            .collect()
    };
    // youtube (all extraction regexes are case-sensitive; channel kind handled first)
    for it in urls_of("youtube") {
        if it.kind == ItemType::Channel {
            // youtube\.com\/channel\/(UC[\w-]+)
            if let Some(pos) = it.url.find("youtube.com/channel/") {
                let after = &it.url[pos + "youtube.com/channel/".len()..];
                if let Some(rest) = after.strip_prefix("UC") {
                    let n = word_dash_prefix_len(rest, 0);
                    if n > 0 {
                        return Some(format!("yt:ch:UC{}", &rest[..n]));
                    }
                }
            }
            // youtube\.com\/@([\w.-]+)
            if let Some(pos) = it.url.find("youtube.com/@") {
                let rest = &it.url[pos + "youtube.com/@".len()..];
                let mut end = 0usize;
                for ch in rest.chars() {
                    if is_word_dash(ch) || ch == '.' {
                        end += ch.len_utf8();
                    } else {
                        break;
                    }
                }
                if end > 0 {
                    return Some(format!("yt:ch:@{}", rest[..end].to_ascii_lowercase()));
                }
            }
        }
        // youtube\.com\/watch\?v=([^&]+)
        if let Some(pos) = it.url.find("youtube.com/watch?v=") {
            let rest = &it.url[pos + "youtube.com/watch?v=".len()..];
            let end = rest.find('&').unwrap_or(rest.len());
            if end > 0 {
                return Some(format!("video:yt:{}", &rest[..end]));
            }
        }
        for p in [
            "youtu.be/",
            "youtube.com/embed/",
            "youtube.com/shorts/",
        ] {
            if let Some(pos) = it.url.find(p) {
                let rest = &it.url[pos + p.len()..];
                let end = rest.find('?').unwrap_or(rest.len());
                if end > 0 {
                    return Some(format!("video:yt:{}", &rest[..end]));
                }
            }
        }
    }
    // douyin
    for it in urls_of("douyin") {
        if it.kind == ItemType::UserProfile {
            // douyin\.com\/user\/([\w-]+)
            if let Some(pos) = it.url.find("douyin.com/user/") {
                let rest = &it.url[pos + "douyin.com/user/".len()..];
                let end = word_dash_prefix_len(rest, 0);
                if end > 0 {
                    return Some(format!("dy:user:{}", &rest[..end]));
                }
            }
        }
        // douyin\.com\/video\/(\d+)
        if let Some(pos) = it.url.find("douyin.com/video/") {
            let after = &it.url[pos + "douyin.com/video/".len()..];
            let cnt = digits_len_after(after, 0);
            if cnt > 0 {
                return Some(format!("video:dy:{}", &after[..cnt]));
            }
        }
        // douyin\.com\/.*\/(\d+) — `.*` crosses segments; take the last `/` that is
        // followed by at least one digit (greedy backtracking).
        if let Some(pos) = it.url.find("douyin.com/") {
            let rest = &it.url[pos + "douyin.com/".len()..];
            let mut found: Option<&str> = None;
            let bytes = rest.as_bytes();
            for idx in (0..bytes.len()).rev() {
                if bytes[idx] == b'/' && idx + 1 < bytes.len() && bytes[idx + 1].is_ascii_digit() {
                    found = Some(&rest[idx + 1..]);
                    break;
                }
            }
            if let Some(after) = found {
                let cnt = digits_len_after(after, 0);
                if cnt > 0 {
                    return Some(format!("video:dy:{}", &after[..cnt]));
                }
            }
        }
    }
    // tiktok
    for it in urls_of("tiktok") {
        if it.kind == ItemType::UserProfile {
            // tiktok\.com\/@([\w.-]+)
            if let Some(pos) = it.url.find("tiktok.com/@") {
                let rest = &it.url[pos + "tiktok.com/@".len()..];
                let mut end = 0usize;
                for ch in rest.chars() {
                    if is_word_dash(ch) || ch == '.' {
                        end += ch.len_utf8();
                    } else {
                        break;
                    }
                }
                if end > 0 {
                    return Some(format!("tt:user:{}", rest[..end].to_ascii_lowercase()));
                }
            }
        }
        // tiktok\.com\/@[^/]+\/video\/(\d+)
        if let Some(pos) = it.url.find("tiktok.com/@") {
            let rest = &it.url[pos + "tiktok.com/@".len()..];
            if let Some(slash) = rest.find('/') {
                if slash > 0 {
                    let after = &rest[slash + 1..];
                    if let Some(vrest) = after.strip_prefix("video/") {
                        let cnt = digits_len_after(vrest, 0);
                        if cnt > 0 {
                            return Some(format!("video:tt:{}", &vrest[..cnt]));
                        }
                    }
                }
            }
        }
        // tiktok\.com\/.*\/video\/(\d+) — `.*` crosses segments and can be empty,
        // but a `/video/` preceded by `/` after `tiktok.com/` is required.
        if let Some(pos) = it.url.find("tiktok.com/") {
            let rest = &it.url[pos + "tiktok.com/".len()..];
            // find last occurrence of `/video/` whose following chars start with a digit
            let mut found: Option<&str> = None;
            let mut scan = 0usize;
            while let Some(rel) = rest[scan..].find("/video/") {
                let after_idx = scan + rel + "/video/".len();
                if after_idx < rest.len() && rest.as_bytes()[after_idx].is_ascii_digit() {
                    found = Some(&rest[after_idx..]);
                }
                scan = after_idx;
            }
            if let Some(after) = found {
                let cnt = digits_len_after(after, 0);
                if cnt > 0 {
                    return Some(format!("video:tt:{}", &after[..cnt]));
                }
            }
        }
    }
    // bilibili
    for it in urls_of("bilibili") {
        // bilibili\.com\/video\/(BV[\w]+)
        if let Some(pos) = it.url.find("bilibili.com/video/") {
            let after = &it.url[pos + "bilibili.com/video/".len()..];
            if let Some(rest) = after.strip_prefix("BV") {
                let n = word_prefix_len(rest, 0);
                if n > 0 {
                    return Some(format!("video:bili:BV{}", &rest[..n]));
                }
            }
            // bilibili\.com\/video\/(av\d+)
            if let Some(rest) = after.strip_prefix("av") {
                let cnt = digits_len_after(rest, 0);
                if cnt > 0 {
                    return Some(format!("video:bili:av{}", &rest[..cnt]));
                }
            }
        }
        // b23\.tv\/([\w-]+)
        if let Some(pos) = it.url.find("b23.tv/") {
            let rest = &it.url[pos + "b23.tv/".len()..];
            let end = word_dash_prefix_len(rest, 0);
            if end > 0 {
                return Some(format!("video:bili:{}", &rest[..end]));
            }
        }
    }
    None
}

fn extract_websites(classified: &[ClassifiedItem]) -> Option<String> {
    for item in classified {
        if item.platform != "websites" {
            continue;
        }
        let parsed = match parse_url(&item.url) {
            Some(p) => p,
            None => continue,
        };
        let mut hostname = parsed.host.clone();
        if let Some(rest) = hostname.strip_prefix("www.") {
            hostname = rest.to_string();
        }
        let non_standalone = NON_STANDALONE_DOMAINS
            .iter()
            .any(|d| hostname == *d || hostname.ends_with(&format!(".{}", d)));
        if non_standalone {
            continue;
        }
        // path normalize: strip locale prefix /(zh-CN|...)/ then trailing slashes
        let mut path = parsed.path.clone();
        const LOCALES: [&str; 13] = [
            "zh-cn", "zh-tw", "zh-hk", "en-us", "en", "zh", "ja", "ko", "fr", "de", "es", "pt",
            "ru",
        ];
        let locale_extra = "ar";
        if path.starts_with('/') {
            let body = &path[1..];
            let first_seg_end = body.find('/').unwrap_or(body.len());
            let first_seg = body[..first_seg_end].to_ascii_lowercase();
            if (LOCALES.contains(&first_seg.as_str()) || first_seg == locale_extra)
                && first_seg_end < body.len()
            {
                path = body[first_seg_end..].to_string();
            }
        }
        while path.len() > 1 && path.ends_with('/') {
            path.pop();
        }
        if !path.is_empty() && path != "/" {
            return Some(format!("web:{}{}", hostname, path));
        }
        return Some(format!("web:{}", hostname));
    }
    None
}

fn extract_other(classified: &[ClassifiedItem]) -> Option<String> {
    // weibo (all regexes case-sensitive)
    for it in classified.iter().filter(|i| i.platform == "weibo") {
        if it.kind == ItemType::UserProfile {
            // weibo\.com\/u\/(\d+)
            if let Some(pos) = it.url.find("weibo.com/u/") {
                let start = pos + "weibo.com/u/".len();
                let cnt = digits_len_after(&it.url, start);
                if cnt > 0 {
                    return Some(format!("wb:user:{}", &it.url[start..start + cnt]));
                }
            }
        }
        // weibo\.com\/\d+\/(\w+)
        if let Some(pos) = it.url.find("weibo.com/") {
            let start = pos + "weibo.com/".len();
            let cnt = digits_len_after(&it.url, start);
            if cnt > 0 && it.url[start + cnt..].starts_with('/') {
                let after = &it.url[start + cnt + 1..];
                let wl = word_prefix_len(after, 0);
                if wl > 0 {
                    return Some(format!("wb:{}", &after[..wl]));
                }
            }
        }
        if let Some(pos) = it.url.find("weibo.com/detail/") {
            let start = pos + "weibo.com/detail/".len();
            let cnt = digits_len_after(&it.url, start);
            if cnt > 0 {
                return Some(format!("wb:{}", &it.url[start..start + cnt]));
            }
        }
        if let Some(pos) = it.url.find("weibo.com/status/") {
            let start = pos + "weibo.com/status/".len();
            let cnt = digits_len_after(&it.url, start);
            if cnt > 0 {
                return Some(format!("wb:{}", &it.url[start..start + cnt]));
            }
        }
    }
    // xiaohongshu (case-sensitive, \w+ no dash)
    for it in classified.iter().filter(|i| i.platform == "xiaohongshu") {
        for marker in [
            "xiaohongshu.com/explore/",
            "xiaohongshu.com/discovery/item/",
            "xhslink.com/",
        ] {
            if let Some(pos) = it.url.find(marker) {
                let rest = &it.url[pos + marker.len()..];
                let end = word_prefix_len(rest, 0);
                if end > 0 {
                    return Some(format!("xhs:{}", &rest[..end]));
                }
            }
        }
    }
    // instagram (post regex has i flag; match earliest domain occurrence in string)
    for it in classified.iter().filter(|i| i.platform == "instagram") {
        if matches!(it.kind, ItemType::Post | ItemType::Reel) {
            // /(?:instagram\.com|instagr\.am)\/(?:p|reel|reels)\/([\w-]+)/i
            let lower = it.url.to_ascii_lowercase();
            let mut best: Option<(usize, String)> = None;
            for dom in ["instagram.com/", "instagr.am/"] {
                let mut idx = 0usize;
                while let Some(rel) = lower[idx..].find(dom) {
                    let abs = idx + rel;
                    let after_lower = &lower[abs + dom.len()..];
                    for pre in ["p/", "reel/", "reels/"] {
                        if after_lower.starts_with(pre) {
                            let start = abs + dom.len() + pre.len();
                            let rest = &it.url[start..];
                            let end = word_dash_prefix_len(rest, 0);
                            if end > 0 {
                                let cand = (abs, rest[..end].to_string());
                                if best.as_ref().map(|(p, _)| *p > abs).unwrap_or(true) {
                                    best = Some(cand);
                                }
                            }
                        }
                    }
                    idx = abs + dom.len();
                    if idx >= lower.len() {
                        break;
                    }
                }
            }
            if let Some((_, id)) = best {
                return Some(format!("ig:{}", id));
            }
        }
        if it.kind == ItemType::UserProfile {
            // /instagram\.com\/([\w.]+)\/?$/i
            let lower = it.url.to_ascii_lowercase();
            if lower.ends_with('/') {
                // trailing slash allowed by `\/?$`
            }
            if let Some(pos) = lower.rfind("instagram.com/") {
                let mut rest = &lower[pos + "instagram.com/".len()..];
                if let Some(stripped) = rest.strip_suffix('/') {
                    rest = stripped;
                }
                if !rest.is_empty()
                    && rest
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.')
                {
                    return Some(format!("ig:user:{}", rest));
                }
            }
        }
    }
    // weixin (case-sensitive, [\w-]+)
    for it in classified.iter().filter(|i| i.platform == "weixin") {
        if let Some(pos) = it.url.find("mp.weixin.qq.com/s/") {
            let rest = &it.url[pos + "mp.weixin.qq.com/s/".len()..];
            let end = word_dash_prefix_len(rest, 0);
            if end > 0 {
                return Some(format!("wx:{}", &rest[..end]));
            }
        }
    }
    None
}

/// `extractNarrativeMaterialId(rawApiData) -> Option<String>`.
pub fn extract_narrative_material_id(raw_api_data: &Value) -> Option<String> {
    if raw_api_data.is_null() {
        return None;
    }
    let urls = extract_all_urls(raw_api_data);
    if urls.is_empty() {
        return None;
    }
    let mut classified: Vec<ClassifiedItem> = Vec::new();
    for url in &urls {
        if let Some(item) = classify_url(url) {
            classified.push(item);
        }
    }
    // Priority 1: Twitter tweet/community id
    for it in &classified {
        if it.platform == "twitter" && matches!(it.kind, ItemType::Tweet | ItemType::Community) {
            if let Some(id) = extract_status_id(&it.url) {
                return Some(id);
            }
            if let Some(id) = extract_community_id(&it.url) {
                return Some(id);
            }
        }
    }
    // Priority 2: Twitter account
    for it in &classified {
        if it.platform == "twitter" && it.kind == ItemType::Account {
            if let Some(id) = extract_twitter_account(&it.url) {
                return Some(id);
            }
        }
    }
    // Priority 2.5: Binance Square post id
    for it in &classified {
        if it.platform == "binanceSquare" && it.kind == ItemType::Post {
            // /\/square\/post\/(\d+)/i
            let lower = it.url.to_ascii_lowercase();
            if let Some(pos) = lower.find("/square/post/") {
                let start = pos + "/square/post/".len();
                let cnt = digits_len_after(&lower, start);
                if cnt > 0 {
                    return Some(format!("bs:{}", &lower[start..start + cnt]));
                }
            }
        }
    }
    // Priority 3: standalone websites
    if let Some(id) = extract_websites(&classified) {
        return Some(id);
    }
    // Priority 4: videos
    if let Some(id) = extract_videos(&classified) {
        return Some(id);
    }
    // Priority 5: other platforms
    extract_other(&classified)
}
