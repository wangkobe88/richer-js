//! Production HTTP transport over the system `curl` binary (safe `-K` mode).
//!
//! Implementation moved to `richer_supabase::curl_transport` so the M4
//! collector adapters (`richer-collector`) and M5 engine adapters share one
//! audited safe-curl implementation without a reverse dependency. All public
//! items are re-exported here for existing callers/tests.

pub use richer_supabase::curl_transport::{
    build_curl_args, build_curl_config, check_curl_available, curl_config_quote,
    curl_failure_message, parse_curl_stdout, run_curl_raw, write_curl_config_file,
    CurlConfigFile, RawHttpResponse, RawHttpTransport, SafeCurlTransport,
};
