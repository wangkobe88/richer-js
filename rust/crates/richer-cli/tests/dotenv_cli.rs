//! CLI dotenv lookup parity (N1): `read_dotenv_key` and `resolve_dotenv_key_with`
//! use the shared `richer_core::dotenv` parser (Node dotenv@16.6.1 semantics).
//! Zero network / DB; synthetic values only.

use std::cell::Cell;
use std::ffi::OsString;
use std::path::PathBuf;

use richer_cli::gmgn_wallet_profiles::{read_dotenv_key, resolve_dotenv_key_with};

fn tmp_root(tag: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!(
        "richer-cli-dotenv-{tag}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    std::fs::create_dir_all(root.join("config")).unwrap();
    root
}

#[test]
fn read_dotenv_key_last_duplicate_wins_and_truncates_inline_hash_n1() {
    let root = tmp_root("dup");
    std::fs::write(
        root.join("config").join(".env"),
        concat!(
            "\u{FEFF}# comment\r\n",
            "GMGN_API_KEY=first\r\n",
            "OTHER=1\r\n",
            "GMGN_API_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAA#\r\n",
        ),
    )
    .unwrap();
    let got = read_dotenv_key(&root, "GMGN_API_KEY");
    let _ = std::fs::remove_dir_all(&root);
    let key = got.expect("GMGN_API_KEY present");
    assert_eq!(key.len(), 26, "unquoted trailing # must be truncated");
    assert!(!key.ends_with('#'));
    assert_eq!(key, "AAAAAAAAAAAAAAAAAAAAAAAAAA");
}

#[test]
fn read_dotenv_key_shared_parser_quotes_export_colon_multiline() {
    let root = tmp_root("edges");
    std::fs::write(
        root.join("config").join(".env"),
        concat!(
            "QUOTED=\"hello # world\" # tail\n",
            "export EXPORTED='from_export'\n",
            "COLON: colon_value\n",
            "UNCLOSED=\"unclosed\n",
            "MULTI=\"line1\nline2\"\n",
            "DUP=first\nDUP=second\n",
        ),
    )
    .unwrap();
    assert_eq!(
        read_dotenv_key(&root, "QUOTED").as_deref(),
        Some("hello # world")
    );
    assert_eq!(
        read_dotenv_key(&root, "EXPORTED").as_deref(),
        Some("from_export")
    );
    assert_eq!(
        read_dotenv_key(&root, "COLON").as_deref(),
        Some("colon_value")
    );
    assert_eq!(
        read_dotenv_key(&root, "UNCLOSED").as_deref(),
        Some("\"unclosed")
    );
    assert_eq!(
        read_dotenv_key(&root, "MULTI").as_deref(),
        Some("line1\nline2")
    );
    assert_eq!(read_dotenv_key(&root, "DUP").as_deref(), Some("second"));
    assert_eq!(read_dotenv_key(&root, "MISSING"), None);
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn resolve_dotenv_key_process_env_wins_and_skips_root_read() {
    let root = tmp_root("precedence");
    std::fs::write(root.join("config").join(".env"), "GMGN_API_KEY=file_value\n").unwrap();

    let called = Cell::new(false);
    let got = resolve_dotenv_key_with(Some(OsString::from("proc_value")), "GMGN_API_KEY", || {
        called.set(true);
        Some(root.clone())
    });
    assert_eq!(got.as_deref(), Some("proc_value"));
    assert!(!called.get(), "process env present must not evaluate root/read file");

    // Present-but-empty process env still wins (Node hasOwnProperty semantics).
    let got_empty = resolve_dotenv_key_with(Some(OsString::from("")), "GMGN_API_KEY", || {
        panic!("root must not be evaluated when process env is present")
    });
    assert_eq!(got_empty.as_deref(), Some(""));

    // Absent process env falls back to config/.env using the shared parser.
    let got_file = resolve_dotenv_key_with(None, "GMGN_API_KEY", || Some(root.clone()));
    assert_eq!(got_file.as_deref(), Some("file_value"));

    // No root available => None.
    let got_none = resolve_dotenv_key_with(None, "GMGN_API_KEY", || None);
    assert_eq!(got_none, None);
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn read_dotenv_key_non_utf8_bytes_are_lossily_decoded_n_d() {
    // QA N-d: Node `fs.readFileSync(path, 'utf8')` decodes invalid bytes to
    // U+FFFD and keeps parsing; `read_dotenv_key` must not return None.
    let root = tmp_root("bytes");
    let mut bytes: Vec<u8> = vec![0xef, 0xbb, 0xbf];
    bytes.extend_from_slice(b"GMGN_API_KEY=\"k");
    bytes.push(0xff);
    bytes.extend_from_slice(b"z\"\r\nOTHER=1\r\n");
    std::fs::write(root.join("config").join(".env"), &bytes).unwrap();
    let got = read_dotenv_key(&root, "GMGN_API_KEY");
    let other = read_dotenv_key(&root, "OTHER");
    let _ = std::fs::remove_dir_all(&root);
    assert_eq!(got.as_deref(), Some("k\u{fffd}z"));
    assert_eq!(other.as_deref(), Some("1"));
}
