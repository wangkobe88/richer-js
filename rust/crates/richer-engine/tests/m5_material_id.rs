//! M5 `extractNarrativeMaterialId` (B7 option (a)): URL classification and
//! material-id priority rules.

use richer_engine::material_id::{extract_all_urls, extract_narrative_material_id};
use serde_json::json;

fn mid(raw: serde_json::Value) -> Option<String> {
    extract_narrative_material_id(&raw)
}

#[test]
fn no_url_and_blacklisted_and_dex_and_images() {
    assert_eq!(mid(json!(null)), None);
    assert_eq!(mid(json!({"name": "TKN", "symbol": "T"})), None);
    assert_eq!(mid(json!({"meta": "not a url"})), None);
    // blacklisted domains are not websites; when classified into telegram/etc no material id
    assert_eq!(mid(json!({"links": ["https://t.me/foo"]})), None);
    assert_eq!(mid(json!({"links": ["https://four.meme/token/0x"]})), None);
    assert_eq!(mid(json!({"links": ["https://www.google.com/"]})), None);
    // DEX links are skipped entirely
    assert_eq!(mid(json!({"links": ["https://pancakeswap.finance/swap?x=1"]})), None);
    assert_eq!(mid(json!({"links": ["https://dexscreener.com/bsc/0x1"]})), None); // blacklisted domain
}

#[test]
fn fourmeme_and_flap_and_simple_website() {
    // four.meme raw_api_data without URL → null
    assert_eq!(
        mid(json!({"source": "wss_token_create", "name": "Four", "symbol": "FOUR"})),
        None
    );
    // flap meta ipfs URL → standalone website (path preserved)
    assert_eq!(
        mid(json!({"source": "wss_token_create", "meta": "https://ipfs.io/ipfs/QmTest"})),
        Some("web:ipfs.io/ipfs/QmTest".to_string())
    );
    // www stripped; locale prefix and trailing slash normalized
    assert_eq!(
        mid(json!({"site": "https://www.Example.com/en-US/blog/post/"})),
        Some("web:example.com/blog/post".to_string())
    );
    assert_eq!(
        mid(json!({"site": "https://example.com/"})),
        Some("web:example.com".to_string())
    );
}

#[test]
fn twitter_tweet_community_account_priority() {
    assert_eq!(
        mid(json!({"t": "https://x.com/user/status/1891234567890123456"})),
        Some("1891234567890123456".to_string())
    );
    // JS extractStatusId regex requires single path segment before /status/ →
    // i/web/status URLs classify as tweet but extract no id (no fallback to website)
    assert_eq!(
        mid(json!({"t": "https://twitter.com/i/web/status/42"})),
        None
    );
    assert_eq!(
        mid(json!({"t": "https://x.com/i/communities/12345"})),
        Some("12345".to_string())
    );
    assert_eq!(
        mid(json!({"t": "https://twitter.com/ElonMusk"})),
        Some("tw:elonmusk".to_string())
    );
    // system paths excluded → no account match
    assert_eq!(mid(json!({"t": "https://x.com/home"})), None);
    assert_eq!(mid(json!({"t": "https://x.com/explore"})), None);
    // tweet beats account/site; trailing punctuation cleaned
    assert_eq!(
        mid(json!({
            "bio": "see https://twitter.com/someone/status/987654321.",
            "account": "https://x.com/other",
            "site": "https://example.org/post"
        })),
        Some("987654321".to_string())
    );
    // account beats website
    assert_eq!(
        mid(json!({"account": "https://x.com/Other", "site": "https://example.org/post"})),
        Some("tw:other".to_string())
    );
}

#[test]
fn binance_square_priority_before_websites() {
    assert_eq!(
        mid(json!({"links": ["https://www.binance.com/en/square/post/12345", "https://example.org/x"]})),
        Some("bs:12345".to_string())
    );
}

#[test]
fn videos_priority_and_extractors() {
    assert_eq!(
        mid(json!({"v": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"})),
        Some("video:yt:dQw4w9WgXcQ".to_string())
    );
    assert_eq!(
        mid(json!({"v": "https://youtu.be/abc123?t=10"})),
        Some("video:yt:abc123".to_string())
    );
    assert_eq!(
        mid(json!({"v": "https://www.youtube.com/channel/UC12345abc"})),
        Some("yt:ch:UC12345abc".to_string())
    );
    assert_eq!(
        mid(json!({"v": "https://youtube.com/@MyHandle"})),
        Some("yt:ch:@myhandle".to_string())
    );
    assert_eq!(
        mid(json!({"v": "https://www.douyin.com/video/7123456789"})),
        Some("video:dy:7123456789".to_string())
    );
    assert_eq!(
        mid(json!({"v": "https://www.douyin.com/user/MS4wLjABAAAA"})),
        Some("dy:user:MS4wLjABAAAA".to_string())
    );
    assert_eq!(
        mid(json!({"v": "https://www.tiktok.com/@user/video/7123456"})),
        Some("video:tt:7123456".to_string())
    );
    assert_eq!(
        mid(json!({"v": "https://tiktok.com/@UserName"})),
        Some("tt:user:username".to_string())
    );
    assert_eq!(
        mid(json!({"v": "https://www.bilibili.com/video/BV1abcDEF"})),
        Some("video:bili:BV1abcDEF".to_string())
    );
    assert_eq!(
        mid(json!({"v": "https://bilibili.com/video/av12345"})),
        Some("video:bili:av12345".to_string())
    );
    // YouTube beats TikTok when both present
    assert_eq!(
        mid(json!({"a": "https://www.tiktok.com/@u/video/777", "b": "https://youtu.be/zzz"})),
        Some("video:yt:zzz".to_string())
    );
}

#[test]
fn other_platforms_weibo_xhs_instagram_weixin() {
    assert_eq!(
        mid(json!({"v": "https://weibo.com/123456/AbCdEf"})),
        Some("wb:AbCdEf".to_string())
    );
    assert_eq!(
        mid(json!({"v": "https://weibo.com/status/999"})),
        Some("wb:999".to_string())
    );
    assert_eq!(
        mid(json!({"v": "https://weibo.com/u/1234567890"})),
        Some("wb:user:1234567890".to_string())
    );
    assert_eq!(
        mid(json!({"v": "https://www.xiaohongshu.com/explore/abc123XYZ"})),
        Some("xhs:abc123XYZ".to_string())
    );
    assert_eq!(
        mid(json!({"v": "https://xhslink.com/xyz"})),
        Some("xhs:xyz".to_string())
    );
    assert_eq!(
        mid(json!({"v": "https://www.instagram.com/p/ABC_def-1/"})),
        Some("ig:ABC_def-1".to_string())
    );
    assert_eq!(
        mid(json!({"v": "https://instagram.com/SomeUser/"})),
        Some("ig:user:someuser".to_string())
    );
    assert_eq!(
        mid(json!({"v": "https://mp.weixin.qq.com/s/AbC123-xyz"})),
        Some("wx:AbC123-xyz".to_string())
    );
}

#[test]
fn url_extraction_traversal_dedupes_and_cleans() {
    let urls = extract_all_urls(&json!({
        "a": "Visit https://example.com/a, and https://example.com/b!",
        "nested": ["http://foo.bar/x)", {"deep": "https://example.com/a"}],
        "num": 123
    }));
    assert_eq!(
        urls,
        vec![
            "https://example.com/a".to_string(),
            "https://example.com/b".to_string(),
            "http://foo.bar/x".to_string()
        ]
    );
    // image URLs are ignored by classification
    assert_eq!(mid(json!({"logo": "https://example.com/logo.png"})), None);
    assert_eq!(mid(json!({"pic": "https://static.four.meme/img/x"})), None);
}

#[test]
fn b3_qa_counterexamples() {
    let cases: &[(&str, Option<&str>)] = &[
        // youtube query/param capture semantics
        ("https://www.youtube.com/watch?v=abc&t=1", Some("video:yt:abc")),
        ("https://www.youtube.com/watch?v=abc?x=1", Some("video:yt:abc?x=1")),
        // vveib domain variants
        ("https://vveib.com/x", Some("web:vveib.com/x")),
        ("https://vveib0123.com/x", Some("web:vveib0123.com/x")),
        ("https://vveibo0123.com/x", None),
        // douyin generic cross-segment
        ("https://www.douyin.com/foo/123/bar", Some("video:dy:123")),
        ("https://www.douyin.com/foo/123/?x", Some("video:dy:123")),
        ("https://www.douyin.com/foo/123/bar/", Some("video:dy:123")),
        // tiktok prefix constraint
        ("https://www.tiktok.com/video/123", None),
        ("https://www.tiktok.com/foo/video/123", Some("video:tt:123")),
        ("https://www.tiktok.com/@user/video/123", Some("video:tt:123")),
        // BV / weibo / xhs \w without dash; weixin keeps dash
        ("https://www.bilibili.com/video/BVabc-def", Some("video:bili:BVabc")),
        ("https://weibo.com/123/abc-def", Some("wb:abc")),
        ("https://www.xiaohongshu.com/explore/abc-def", Some("xhs:abc")),
        ("https://mp.weixin.qq.com/s/abc-def", Some("wx:abc-def")),
        // URL dot-segment normalization
        ("https://example.com/a/../b", Some("web:example.com/b")),
        ("https://example.com/a/./b/", Some("web:example.com/a/b")),
        ("https://example.com/a/../../b", Some("web:example.com/b")),
        // whitespace truncation (NBSP / FF)
        ("https://a.com/x\u{00A0}y", Some("web:a.com/x")),
        ("https://a.com/x\u{000C}y", Some("web:a.com/x")),
        // instagram earliest match across domains
        ("https://instagr.am/p/aaa?u=https://instagram.com/p/bbb", Some("ig:aaa")),
        ("https://instagram.com/p/bbb?u=https://instagr.am/p/aaa", Some("ig:bbb")),
        // case sensitivity in extraction regexes (no i flag)
        ("https://Weibo.com/123/abc", None),
        ("https://WEIBO.com/123/abc", None),
        ("https://www.XIAOHONGSHU.com/explore/abc", None),
        ("https://MP.WEIXIN.QQ.COM/s/abc", None),
        ("https://www.bilibili.com/video/BVabc-def", Some("video:bili:BVabc")),
        ("https://B23.tv/abc", None),
        ("https://www.DOUYIN.com/user/abc", None),
        // instagram post is /i
        ("https://instagram.com/P/AbC", Some("ig:AbC")),
    ];
    for (url, expect) in cases {
        let got = extract_narrative_material_id(&serde_json::json!({ "t": url }));
        assert_eq!(got.as_deref(), *expect, "url={}", url);
    }
}
