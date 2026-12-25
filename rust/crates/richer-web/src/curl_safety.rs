//! Safe failure diagnostics for the production `curl` adapters in
//! `richer-web` (`db_http::PostgrestCurlDb`, `w7::CurlHttpFetch`,
//! `services::ave_client::CurlAveHttp`).
//!
//! Mirrors `richer_supabase::curl_transport::curl_failure_message` (M4 B4):
//! raw curl stderr can echo the full request URL (including path/query
//! secrets such as the apidance key or malformed-URL paths), `Authorization`
//! headers, and response bodies, so failures are mapped to fixed diagnostics
//! using only the exit code. Callers may pass captured stderr explicitly but
//! it is deliberately never included.

/// Map a curl non-zero exit to a fixed diagnostic message (exit-code only).
/// `stderr` is accepted for callers/tests to pass captured output explicitly
/// but is never echoed.
pub fn curl_failure_message(exit_code: Option<i32>, timeout_ms: u64, stderr: &str) -> String {
    let _ = stderr;
    match exit_code {
        Some(28) => format!(
            "请求超时（超过 {} 秒）",
            richer_core::jsnum::number_to_string(timeout_ms as f64 / 1000.0)
        ),
        Some(3) => "curl URL 格式非法（请求未发出, exit 3）".to_string(),
        Some(2) => "curl 参数或初始化失败（exit 2）".to_string(),
        Some(5) => "curl 代理解析失败（exit 5）".to_string(),
        Some(6) => "curl 域名解析失败（exit 6）".to_string(),
        Some(7) => "curl 连接失败（exit 7）".to_string(),
        Some(code)
            if matches!(
                code,
                35 | 51 | 53 | 54 | 58 | 59 | 60 | 64 | 66 | 77 | 80 | 82 | 83 | 90 | 91
            ) =>
        {
            format!("curl TLS/证书校验失败（exit {code}）")
        }
        Some(code) if matches!(code, 52 | 55 | 56 | 92) => {
            format!("curl 传输中断（exit {code}）")
        }
        Some(code) => format!("curl 请求失败（exit {code}）"),
        None => "curl 请求失败（被信号终止）".to_string(),
    }
}
