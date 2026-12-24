//! `core/platforms.js` — platform normalisation (multi-platform unique entry).
//! `'both'` deliberately means fourmeme + flap (never gang); unknown values fall
//! back to fourmeme; every call returns a fresh Vec.

use serde_json::Value;

pub const DUAL_PLATFORM: &str = "both";

pub fn resolve_platforms(platform: Option<&str>) -> Vec<&'static str> {
    match platform {
        Some(DUAL_PLATFORM) => vec!["fourmeme", "flap"],
        Some("flap") => vec!["flap"],
        Some("gang") => vec!["gang"],
        _ => vec!["fourmeme"],
    }
}

/// Value adapter: only exact JSON strings match (`'BOTH'`, numbers, bools,
/// null, arrays, objects, `$jsNumber`/`$jsUndefined` -> `['fourmeme']`).
pub fn resolve_platforms_value(platform: Option<&Value>) -> Vec<&'static str> {
    match platform {
        Some(Value::String(s)) => resolve_platforms(Some(s)),
        _ => vec!["fourmeme"],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn resolve_platforms_table() {
        assert_eq!(DUAL_PLATFORM, "both");
        assert_eq!(resolve_platforms(Some("both")), vec!["fourmeme", "flap"]);
        assert_eq!(resolve_platforms(Some("flap")), vec!["flap"]);
        assert_eq!(resolve_platforms(Some("gang")), vec!["gang"]);
        assert_eq!(resolve_platforms(Some("fourmeme")), vec!["fourmeme"]);
        for other in [Some("BOTH"), Some("Both"), Some(""), Some(" fourmeme"), Some("gan"), None] {
            assert_eq!(resolve_platforms(other), vec!["fourmeme"]);
        }
        for v in [
            json!("both"),
            json!("flap"),
            json!("gang"),
            json!("fourmeme"),
            json!("BOTH"),
            json!(""),
            json!(null),
            json!(0),
            json!(true),
            json!([]),
            json!({}),
            json!({"$jsNumber": "NaN"}),
            json!({"$jsNumber": "Infinity"}),
            json!({"$jsUndefined": true}),
        ] {
            let got = resolve_platforms_value(Some(&v));
            let expect = match v.as_str() {
                Some("both") => vec!["fourmeme", "flap"],
                Some("flap") => vec!["flap"],
                Some("gang") => vec!["gang"],
                _ => vec!["fourmeme"],
            };
            assert_eq!(got, expect, "value {v}");
        }
        assert_eq!(resolve_platforms_value(None), vec!["fourmeme"]);
    }

    #[test]
    fn resolve_platforms_returns_new_vec() {
        let mut a = resolve_platforms(Some("both"));
        a.push("mutated");
        let b = resolve_platforms(Some("both"));
        assert_eq!(b, vec!["fourmeme", "flap"]);
        let c = resolve_platforms(Some("flap"));
        assert_ne!(a, c);
    }

    #[test]
    fn resolve_platforms_never_throws() {
        // Any input shape is safe (Value adapter accepts arbitrary JSON).
        let weird = json!({"x": [1, null, {"y": "flap"}]});
        assert_eq!(resolve_platforms_value(Some(&weird)), vec!["fourmeme"]);
        assert_eq!(resolve_platforms(Some("gang")), vec!["gang"]);
        assert!(!resolve_platforms(Some("both")).contains(&"gang"));
    }
}
