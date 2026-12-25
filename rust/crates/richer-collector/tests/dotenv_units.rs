//! Collector dotenv loader parity (`richer_core::dotenv`, Node dotenv@16.6.1).
//! Zero DB / zero network. Synthetic fixture values only.

use richer_collector::adapters::load_dotenv_file;
use richer_collector::config::EnvConfig;

fn tmp_path(tag: &str) -> std::path::PathBuf {
    std::env::temp_dir().join(format!(
        "richer-collector-dotenv-{tag}-{}-{}.env",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ))
}

#[test]
fn load_dotenv_file_matches_shared_parser_and_fill_missing() {
    let path = tmp_path("edges");
    std::fs::write(
        &path,
        concat!(
            "\u{FEFF}BOM_FIRST=bom_value\r\n",
            "ENCRYPTION_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAA#\n",
            "INLINE_COMMENT=abc # trailing comment\n",
            "HASH_NO_SPACE=abc#def\n",
            "COMMENT_ONLY_EMPTY= #comment\n",
            "HASH_LEADING=#comment\n",
            "QUOTED_TRAILING=\"hello\" # tail\n",
            "export EXPORT_KEY=from_export\n",
            "COLON_SEP: colon_value\n",
            "UNCLOSED=\"unclosed\n",
            "MULTI=\"line1\n",
            "line2\"\n",
            "DUP=first\n",
            "DUP=second\n",
            "KEEP=file\n",
            "ESC=\"a\\nb\\rc\"\n",
        ),
    )
    .unwrap();
    let mut env = EnvConfig::from_pairs(&[
        ("KEEP", "proc"),
        ("ANKR_WS_URL", "wss://proc"),
        ("RICHER_ENGINE_TEST_MODE", "1"),
    ]);
    load_dotenv_file(&path, &mut env);
    let _ = std::fs::remove_file(&path);

    // Existing process/env values never overridden (dotenv.config() default).
    assert_eq!(env.get("KEEP"), Some("proc"));
    assert_eq!(env.get("ANKR_WS_URL"), Some("wss://proc"));
    assert_eq!(env.get("RICHER_ENGINE_TEST_MODE"), Some("1"));

    // B1 + B2 shared-parser semantics.
    let key = env.get("ENCRYPTION_KEY").expect("ENCRYPTION_KEY");
    assert_eq!(key.len(), 26);
    assert!(!key.ends_with('#'));
    assert_eq!(env.get("BOM_FIRST"), Some("bom_value"));
    assert_eq!(env.get("INLINE_COMMENT"), Some("abc"));
    assert_eq!(env.get("HASH_NO_SPACE"), Some("abc"));
    assert_eq!(env.get("COMMENT_ONLY_EMPTY"), Some(""));
    assert_eq!(env.get("HASH_LEADING"), Some(""));
    assert_eq!(env.get("QUOTED_TRAILING"), Some("hello"));
    assert_eq!(env.get("EXPORT_KEY"), Some("from_export"));
    assert_eq!(env.get("export EXPORT_KEY"), None);
    assert_eq!(env.get("COLON_SEP"), Some("colon_value"));
    assert_eq!(env.get("UNCLOSED"), Some("\"unclosed"));
    assert_eq!(env.get("MULTI"), Some("line1\nline2"));
    assert_eq!(env.get("DUP"), Some("second"));
    assert_eq!(env.get("ESC"), Some("a\nb\rc"));
}

#[test]
fn load_dotenv_file_missing_is_noop() {
    let missing = tmp_path("missing");
    let mut env = EnvConfig::from_pairs(&[("KEEP", "1")]);
    load_dotenv_file(&missing, &mut env);
    assert_eq!(env.vars.len(), 1);
    assert_eq!(env.get("KEEP"), Some("1"));
}

#[test]
fn load_dotenv_file_non_utf8_bytes_are_lossily_decoded_n_d() {
    // QA N-d: invalid UTF-8 bytes become U+FFFD (Node fs.readFileSync utf8
    // parity) instead of causing the whole file to be ignored.
    let path = tmp_path("bytes");
    let mut bytes: Vec<u8> = vec![0xef, 0xbb, 0xbf];
    bytes.extend_from_slice(b"A=\"x");
    bytes.push(0xff);
    bytes.extend_from_slice(b"y\"\r\nENCRYPTION_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAA#\r\nKEEP=file\r\n");
    std::fs::write(&path, &bytes).unwrap();
    let mut env = EnvConfig::from_pairs(&[("KEEP", "proc")]);
    load_dotenv_file(&path, &mut env);
    let _ = std::fs::remove_file(&path);
    assert_eq!(env.get("A"), Some("x\u{fffd}y"));
    assert_eq!(env.get("KEEP"), Some("proc"));
    assert_eq!(
        env.get("ENCRYPTION_KEY"),
        Some("AAAAAAAAAAAAAAAAAAAAAAAAAA")
    );
}
