//! PostgREST / Supabase REST client building blocks.
//! M0: config parsing + request/headers/pagination pure logic with unit tests.
//! M1+: actual HTTP transport must mirror dbManager.js semantics
//! (service key, 72s timeout, retries, count/head, Range pagination, Prefer headers).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use richer_core::error::{RicherError, RicherResult};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SupabaseConfig {
    pub url: String,
    pub service_key: String,
}

impl SupabaseConfig {
    /// Parse from an env map (e.g. loaded from config/.env). Service key has priority.
    pub fn from_map(map: &BTreeMap<String, String>) -> RicherResult<Self> {
        let url = map
            .get("SUPABASE_URL")
            .filter(|s| !s.is_empty())
            .ok_or_else(|| RicherError::Config("SUPABASE_URL 未设置".into()))?;
        let key = map
            .get("SUPABASE_SERVICE_KEY")
            .filter(|s| !s.is_empty())
            .or_else(|| map.get("SUPABASE_ANON_KEY").filter(|s| !s.is_empty()))
            .ok_or_else(|| RicherError::Config("SUPABASE_SERVICE_KEY/ANON_KEY 未设置".into()))?;
        Ok(Self {
            url: url.trim_end_matches('/').to_string(),
            service_key: key.clone(),
        })
    }

    /// Mirrors supabase-js `.from(table)` endpoint.
    pub fn table_url(&self, table: &str) -> String {
        format!("{}/rest/v1/{}", self.url, table)
    }

    /// Required request headers (service key bypasses RLS; see CLAUDE.md red line 3).
    pub fn headers(&self) -> Vec<(&'static str, String)> {
        vec![
            ("apikey", self.service_key.clone()),
            ("Authorization", format!("Bearer {}", self.service_key)),
            ("Content-Type", "application/json".into()),
        ]
    }
}

/// PostgREST Range pagination helper (1000 rows per page, matching JS scripts).
pub fn page_ranges(total: usize, page_size: usize) -> Vec<(usize, usize)> {
    if page_size == 0 || total == 0 {
        return Vec::new();
    }
    (0..total)
        .step_by(page_size)
        .map(|start| (start, (start + page_size - 1).min(total - 1)))
        .collect()
}

/// Build a PostgREST Range header value for inclusive [start, end].
pub fn range_header(start: usize, end: usize) -> String {
    format!("{start}-{end}")
}

/// Minimal query filter representation used by migration tests/contracts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum Filter {
    Eq(String, String),
    In(String, Vec<String>),
}

impl Filter {
    pub fn as_query_pair(&self) -> (String, String) {
        match self {
            Filter::Eq(col, val) => (col.clone(), format!("eq.{val}")),
            Filter::In(col, vals) => (col.clone(), format!("in.({})", vals.join(","))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    #[test]
    fn config_prefers_service_key_and_trims_url() {
        let c = SupabaseConfig::from_map(&map(&[
            ("SUPABASE_URL", "https://example.supabase.co/"),
            ("SUPABASE_SERVICE_KEY", "svc"),
            ("SUPABASE_ANON_KEY", "anon"),
        ]))
        .unwrap();
        assert_eq!(c.url, "https://example.supabase.co");
        assert_eq!(c.service_key, "svc");
        assert_eq!(c.table_url("experiments"), "https://example.supabase.co/rest/v1/experiments");
        let h = c.headers();
        assert!(h.iter().any(|(k, v)| *k == "apikey" && v == "svc"));
        assert!(h.iter().any(|(k, v)| *k == "Authorization" && v == "Bearer svc"));
    }

    #[test]
    fn config_fallback_anon_and_missing() {
        let c = SupabaseConfig::from_map(&map(&[("SUPABASE_URL", "https://x"), ("SUPABASE_ANON_KEY", "a")])).unwrap();
        assert_eq!(c.service_key, "a");
        assert!(SupabaseConfig::from_map(&map(&[("SUPABASE_URL", "https://x")])).is_err());
    }

    #[test]
    fn pagination_ranges() {
        assert_eq!(page_ranges(0, 1000), Vec::<(usize, usize)>::new());
        assert_eq!(page_ranges(2500, 1000), vec![(0, 999), (1000, 1999), (2000, 2499)]);
        assert_eq!(range_header(1000, 1999), "1000-1999");
        assert_eq!(page_ranges(10, 0), Vec::<(usize, usize)>::new());
    }

    #[test]
    fn filters() {
        assert_eq!(Filter::Eq("id".into(), "x".into()).as_query_pair(), ("id".into(), "eq.x".into()));
        assert_eq!(
            Filter::In("experiment_id".into(), vec!["a".into(), "b".into()]).as_query_pair(),
            ("experiment_id".into(), "in.(a,b)".into())
        );
    }
}
