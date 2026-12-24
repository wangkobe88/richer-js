//! M5 static guard: production src must stay free of wall-clock / panic /
//! unsafe / unwrap-style constructs (abstract-engine-mechanisms.md §11.1).

use std::fs;
use std::path::PathBuf;

fn src_files(dir: &PathBuf, out: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            src_files(&path, out);
        } else if path.extension().and_then(|e| e.to_str()) == Some("rs") {
            out.push(path);
        }
    }
}

#[test]
fn production_src_has_no_forbidden_patterns() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    src_files(&root, &mut files);
    assert!(!files.is_empty());
    let forbidden: [(&str, &str); 8] = [
        (".unwrap()", "unwrap()"),
        (".expect(", "expect()"),
        ("panic!(", "panic!"),
        ("unreachable!(", "unreachable!"),
        ("SystemTime", "SystemTime"),
        ("Date.now", "Date.now"),
        (".round()", ".round()"),
        ("unsafe ", "unsafe block/fn"),
    ];
    let mut hits = Vec::new();
    for file in files {
        let text = fs::read_to_string(&file).unwrap();
        for (lineno, line) in text.lines().enumerate() {
            let trimmed = line.trim_start();
            // Comments/doc comments are allowed to mention forbidden identifiers.
            if trimmed.starts_with("//") || trimmed.starts_with("/*") || trimmed.starts_with('*') {
                continue;
            }
            for (pat, label) in forbidden {
                if line.contains(pat) {
                    hits.push(format!(
                        "{}:{}: {} in `{}`",
                        file.display(),
                        lineno + 1,
                        label,
                        line.trim()
                    ));
                }
            }
        }
    }
    assert!(hits.is_empty(), "forbidden patterns found:\n{}", hits.join("\n"));
}
