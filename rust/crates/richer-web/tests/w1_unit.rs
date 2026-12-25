//! W1 zero-DB / zero-network unit tests (pipeline, config, auth, static,
//! pages, body parsing, clock injection, logging, service-key red line).

mod support;

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;

use richer_core::time::FixedClock;
use richer_web::app::{WebApp, WebAppState};
use richer_web::auth::{build_cookie, AuthDecision};
use richer_web::body::{parse_json_strict, parse_request_body, parse_urlencoded};
use richer_web::config::{
    parse_cli_args, parse_dotenv, resolve_env_file, CliArgs, KeySource, WebEnv,
    DEFAULT_ALLOWED_ORIGIN,
};
use richer_web::db::{DbCall, FakeDb, UnavailableDb, WebDb};
use richer_web::fs::{MemoryFs, WebFs, WebRoots};
use richer_web::http::{parse_cookies, parse_query, query_get, QueryValue, Request};
use richer_web::logger::{Log, MemoryLogger};
use richer_web::pages::{strip_optional_trailing_slash, DISABLED_PAGES, PAGE_ROUTES};
use richer_web::static_files::{handle as static_handle, StaticOutcome};
use richer_web::time_fmt::{http_date_from_ms, iso_from_ms, iso_now, WebClock};
use richer_web::w1::API_INDEX_JSON;
use richer_strategy::strategy::value::JsVal;
use serde_json::{json, Value};

const FIXED_MS: i64 = 1_798_156_800_000;

fn env_with(pairs: &[(&str, &str)]) -> WebEnv {
    let mut env = WebEnv::new();
    for (k, v) in pairs {
        env.insert(*k, *v);
    }
    env
}

fn fixture_env() -> WebEnv {
    env_with(&[
        ("SUPABASE_URL", "http://127.0.0.1:9"),
        ("SUPABASE_ANON_KEY", "anon-key"),
        ("SUPABASE_SERVICE_KEY", "svc-key"),
    ])
}

struct Built {
    app: WebApp,
    logger: Arc<MemoryLogger>,
    db: Arc<FakeDb>,
}

fn build_app(
    env: WebEnv,
    now_ms: f64,
    fs: Arc<dyn WebFs>,
    roots: WebRoots,
    limit: Option<usize>,
) -> Built {
    let clock: Arc<dyn WebClock> = Arc::new(FixedClock::new(now_ms));
    let db = Arc::new(FakeDb::new());
    let logger = Arc::new(MemoryLogger::new());
    let mut state = WebAppState::new(clock, env, db.clone(), fs, logger.clone(), roots);
    if let Some(limit) = limit {
        state = state.with_body_limit(limit);
    }
    let app = WebApp::new(state);
    Built { app, logger, db }
}

fn default_app() -> Built {
    build_app(
        fixture_env(),
        FIXED_MS as f64,
        Arc::new(richer_web::RealFs),
        WebRoots::default_repo_root(),
        None,
    )
}

fn req(method: &str, target: &str) -> Request {
    Request::new(method, target)
}

fn body_text(resp: &richer_web::Response) -> String {
    String::from_utf8_lossy(&resp.body).into_owned()
}

#[test]
fn config_port_origins_token_and_db_redline() {
    let empty = WebEnv::new();
    assert_eq!(empty.web_port().expect("default port"), 3000);
    assert_eq!(empty.allowed_origins(), vec![DEFAULT_ALLOWED_ORIGIN.to_string()]);
    assert_eq!(empty.api_token(), None);
    assert_eq!(empty.web_base_url(), "http://localhost:3010");
    assert_eq!(
        empty.db_config().expect_err("missing url"),
        "SUPABASE_URL 环境变量未设置"
    );

    let empty_port = env_with(&[("WEB_PORT", "")]);
    assert_eq!(empty_port.web_port().expect("empty falls back"), 3000);
    assert_eq!(
        env_with(&[("WEB_PORT", "3010")]).web_port().expect("port"),
        3010
    );
    assert!(env_with(&[("WEB_PORT", "abc")]).web_port().is_err());
    assert!(env_with(&[("WEB_PORT", "70000")]).web_port().is_err());

    let origins = env_with(&[("ALLOWED_ORIGINS", "http://a.test, http://b.test,x")]);
    assert_eq!(
        origins.allowed_origins(),
        vec![
            "http://a.test".to_string(),
            " http://b.test".to_string(),
            "x".to_string()
        ]
    );
    assert_eq!(env_with(&[("ALLOWED_ORIGINS", "")]).allowed_origins(), vec!["".to_string()]);

    assert_eq!(env_with(&[("API_TOKEN", "")]).api_token(), None);
    assert_eq!(env_with(&[("API_TOKEN", "T")]).api_token(), Some("T"));

    assert_eq!(
        env_with(&[("SUPABASE_URL", "http://x")])
            .db_config()
            .expect_err("missing key"),
        "SUPABASE_ANON_KEY 或 SUPABASE_SERVICE_KEY 环境变量未设置"
    );
    let svc = env_with(&[
        ("SUPABASE_URL", "http://x"),
        ("SUPABASE_ANON_KEY", "anon"),
        ("SUPABASE_SERVICE_KEY", "svc"),
    ])
    .db_config()
    .expect("service");
    assert_eq!(svc.key, "svc");
    assert_eq!(svc.key_source, KeySource::ServiceKey);
    let fallback = env_with(&[
        ("SUPABASE_URL", "http://x"),
        ("SUPABASE_ANON_KEY", "anon"),
        ("SUPABASE_SERVICE_KEY", ""),
    ])
    .db_config()
    .expect("anon fallback");
    assert_eq!(fallback.key, "anon");
    assert_eq!(fallback.key_source, KeySource::AnonFallback);

    // /api/supabase-config projection omits undefined keys and never exposes service key.
    assert_eq!(
        env_with(&[("SUPABASE_URL", "u")]).supabase_config_json(),
        json!({"supabaseUrl": "u"})
    );
    assert_eq!(
        env_with(&[("SUPABASE_ANON_KEY", "a")]).supabase_config_json(),
        json!({"supabaseAnonKey": "a"})
    );
    assert_eq!(empty.supabase_config_json(), json!({}));
    let both = env_with(&[
        ("SUPABASE_URL", "u"),
        ("SUPABASE_ANON_KEY", "a"),
        ("SUPABASE_SERVICE_KEY", "secret-service"),
    ]);
    let cfg_text = both.supabase_config_json().to_string();
    assert!(cfg_text.contains("\"supabaseUrl\""));
    assert!(!cfg_text.contains("secret-service"));

    // Debug redacts secrets.
    let dbg = format!("{both:?}");
    assert!(dbg.contains("<redacted>"));
    assert!(!dbg.contains("secret-service"));
    assert!(!dbg.contains("a\""));
    assert!(!format!("{:?}", both.db_config()).contains("secret-service"));
}

#[test]
fn config_dotenv_cli_and_default_json() {
    let parsed: BTreeMap<_, _> = parse_dotenv(
        "WEB_PORT=3010\n# c\nexport API_TOKEN='T'\nSUPABASE_URL=\"http://x\" # comment\nA: b\nDUP=1\nDUP=2\n",
    )
    .into_iter()
    .collect();
    assert_eq!(parsed.get("WEB_PORT").map(String::as_str), Some("3010"));
    assert_eq!(parsed.get("API_TOKEN").map(String::as_str), Some("T"));
    assert_eq!(parsed.get("SUPABASE_URL").map(String::as_str), Some("http://x"));
    assert_eq!(parsed.get("A").map(String::as_str), Some("b"));
    assert_eq!(parsed.get("DUP").map(String::as_str), Some("2"));

    let args = parse_cli_args(["--env-file", "/tmp/x.env", "--repo-root", "/repo", "--host", "0.0.0.0"])
        .expect("args");
    assert_eq!(args.env_file.as_deref(), Some(Path::new("/tmp/x.env")));
    assert_eq!(args.repo_root.as_deref(), Some(Path::new("/repo")));
    assert_eq!(args.host, "0.0.0.0");
    assert!(parse_cli_args(["--nope"]).is_err());
    assert_eq!(
        resolve_env_file(&CliArgs::default(), Path::new("/repo")),
        Path::new("/repo/config/.env").to_path_buf()
    );

    // Missing env file is a no-op (dotenv behavior).
    let mut env = env_with(&[("KEEP", "1")]);
    let missing = std::env::temp_dir().join(format!("richer-web-missing-{}.env", std::process::id()));
    richer_web::config::load_env_file_into(&missing, &mut env).expect("missing ok");
    assert_eq!(env.get("KEEP"), Some("1"));

    // Default config readable from repo root (read-only).
    let repo = richer_web::config::default_repo_root();
    let loaded = fixture_env().load_default_config(&repo).expect("default.json");
    assert!(loaded.is_object());
}

#[test]
fn config_dotenv_matches_node_dotenv_16_6_1_edges() {
    let src = concat!(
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
        "ESCAPED=\"a\\nb\\rc\"\n",
    );
    let parsed: BTreeMap<_, _> = parse_dotenv(src).into_iter().collect();
    let key = parsed.get("ENCRYPTION_KEY").expect("ENCRYPTION_KEY");
    assert_eq!(key.len(), 26);
    assert!(!key.ends_with('#'));
    assert_eq!(parsed.get("BOM_FIRST").map(String::as_str), Some("bom_value"));
    assert_eq!(parsed.get("INLINE_COMMENT").map(String::as_str), Some("abc"));
    assert_eq!(parsed.get("HASH_NO_SPACE").map(String::as_str), Some("abc"));
    assert_eq!(parsed.get("COMMENT_ONLY_EMPTY").map(String::as_str), Some(""));
    assert_eq!(parsed.get("HASH_LEADING").map(String::as_str), Some(""));
    assert_eq!(parsed.get("QUOTED_TRAILING").map(String::as_str), Some("hello"));
    assert_eq!(parsed.get("EXPORT_KEY").map(String::as_str), Some("from_export"));
    assert!(!parsed.contains_key("export EXPORT_KEY"));
    assert_eq!(parsed.get("COLON_SEP").map(String::as_str), Some("colon_value"));
    assert_eq!(parsed.get("UNCLOSED").map(String::as_str), Some("\"unclosed"));
    assert_eq!(parsed.get("MULTI").map(String::as_str), Some("line1\nline2"));
    assert_eq!(parsed.get("DUP").map(String::as_str), Some("second"));
    assert_eq!(parsed.get("ESCAPED").map(String::as_str), Some("a\nb\rc"));

    // Web env file loader: fill-missing (process env wins), shared parser edges.
    let path = std::env::temp_dir().join(format!(
        "richer-web-dotenv-{}-{}.env",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    std::fs::write(&path, "KEEP=file\nNEW=\"a#b\" # c\nHASH=abc#tail\n").unwrap();
    let mut env = env_with(&[("KEEP", "proc")]);
    richer_web::config::load_env_file_into(&path, &mut env).expect("load env");
    let _ = std::fs::remove_file(&path);
    assert_eq!(env.get("KEEP"), Some("proc"));
    assert_eq!(env.get("NEW"), Some("a#b"));
    assert_eq!(env.get("HASH"), Some("abc"));
}

#[test]
fn web_env_loader_non_utf8_bytes_are_lossily_decoded_n_d() {
    // QA N-d: invalid UTF-8 bytes decode to U+FFFD like Node
    // `fs.readFileSync(path, 'utf8')`; file is parsed rather than rejected.
    let path = std::env::temp_dir().join(format!(
        "richer-web-dotenv-bytes-{}-{}.env",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    let mut bytes: Vec<u8> = Vec::new();
    bytes.extend_from_slice(b"A=\"x");
    bytes.push(0xff);
    bytes.extend_from_slice(b"y\"\r\nKEEP=file\r\nWEB_PORT=3010\r\n");
    std::fs::write(&path, &bytes).unwrap();
    let mut env = env_with(&[("KEEP", "proc")]);
    richer_web::config::load_env_file_into(&path, &mut env).expect("load bytes env");
    let _ = std::fs::remove_file(&path);
    assert_eq!(env.get("A"), Some("x\u{fffd}y"));
    assert_eq!(env.get("KEEP"), Some("proc"));
    assert_eq!(env.get("WEB_PORT"), Some("3010"));
}

#[test]
fn time_format_matches_js_dates() {
    assert_eq!(iso_from_ms(FIXED_MS as f64).expect("iso"), "2026-12-25T00:00:00.000Z");
    assert_eq!(
        iso_from_ms(1_700_000_000_123.0).expect("iso"),
        "2023-11-14T22:13:20.123Z"
    );
    assert_eq!(iso_from_ms(0.0).expect("iso"), "1970-01-01T00:00:00.000Z");
    assert_eq!(
        iso_from_ms(-1.0).expect("iso"),
        "1969-12-31T23:59:59.999Z"
    );
    assert_eq!(
        iso_from_ms(951_782_400_000.0).expect("iso"),
        "2000-02-29T00:00:00.000Z"
    );
    assert_eq!(
        http_date_from_ms(FIXED_MS as f64 + 604_800_000.0).expect("http date"),
        "Fri, 01 Jan 2027 00:00:00 GMT"
    );
    assert!(iso_from_ms(f64::NAN).is_err());
    assert!(iso_from_ms(f64::INFINITY).is_err());
    assert!(iso_from_ms(8_640_000_000_000_001.0).is_err());
    let bad_clock = FixedClock::new(f64::NAN);
    assert!(iso_now(&bad_clock).is_err());
}

#[test]
fn json_and_urlencoded_edge_cases() {
    let jv = |v: Value| JsVal::from_json_value(&v);
    assert_eq!(parse_json_strict(""), Ok(jv(json!({}))));
    assert_eq!(parse_json_strict("{}"), Ok(jv(json!({}))));
    assert_eq!(parse_json_strict("[]"), Ok(jv(json!([]))));
    assert_eq!(
        parse_json_strict("{\"a\":[1,true,null,\"x\\u0041\"]}"),
        Ok(jv(json!({"a":[1,true,null,"xA"]})))
    );
    // V8 messages (sampled from Node v23 probes)
    let cases = [
        ("{", "Expected property name or '}' in JSON at position 1 (line 1 column 2)"),
        ("{\"a\":\"x\\u12\"}", "Bad Unicode escape in JSON at position 11 (line 1 column 12)"),
        ("{\"a\":trux}", "Unexpected token 'x', \"{\"a\":trux}\" is not valid JSON"),
        ("{\"a\":-}", "No number after minus sign in JSON at position 6 (line 1 column 7)"),
        ("{\"a\":00}", "Unexpected number in JSON at position 6 (line 1 column 7)"),
        ("{\"a\":1.}", "Unterminated fractional number in JSON at position 7 (line 1 column 8)"),
        ("{\"a\":1e+}", "Exponent part is missing a number in JSON at position 8 (line 1 column 9)"),
        ("[1 2]", "Expected ',' or ']' after array element in JSON at position 3 (line 1 column 4)"),
        ("{\"a\":1, \"b\"}", "Expected ':' after property name in JSON at position 11 (line 1 column 12)"),
        ("   ", "Unexpected end of JSON input"),
        ("\n\n  xxxxxxxx", "Unexpected token 'x', \"\n\n  xxxxxxxx\" is not valid JSON"),
        ("{\"a\":1,\"b\":2,\"c\":x,\"d\":3}", "Unexpected token 'x', ...\"\"b\":2,\"c\":x,\"d\":3}\" is not valid JSON"),
        ("[x, \"123456789012345678901234567890\"]", "Unexpected token 'x', \"[x, \"123456\"... is not valid JSON"),
    ];
    for (input, expected) in cases {
        assert_eq!(parse_json_strict(input), Err(expected.to_string()), "input={input:?}");
    }

    assert_eq!(
        parse_urlencoded("a[][b]=1&a[][c]=2"),
        json!({"a":[{"b":"1","c":"2"}]})
    );
    assert_eq!(
        parse_urlencoded("a[0]=x&a[2]=y&a[1]=z"),
        json!({"a":["x","z","y"]})
    );
    assert_eq!(parse_urlencoded(""), json!({}));
}

#[test]
fn body_middleware_contract() {
    let mut r = req("POST", "/x");
    r.set_header("content-type", "application/json");
    r.body = b"{\"a\":1}".to_vec();
    r.declared_len = Some(r.body.len());
    parse_request_body(&mut r, 100).expect("valid");
    assert_eq!(r.parsed_body, Some(JsVal::from_json_value(&json!({"a":1}))));

    let mut form = req("POST", "/x");
    form.set_header("content-type", "application/x-www-form-urlencoded");
    form.body = b"a[b]=1&x=1&x=2".to_vec();
    form.declared_len = Some(form.body.len());
    parse_request_body(&mut form, 100).expect("form");
    assert_eq!(
        form.parsed_body,
        Some(JsVal::from_json_value(&json!({"a":{"b":"1"},"x":["1","2"]})))
    );

    // unsupported charset takes precedence over size limit (body-parser order)
    let mut bad_charset = req("POST", "/x");
    bad_charset.set_header("content-type", "application/json; charset=latin1");
    bad_charset.body = vec![b'a'; 50];
    bad_charset.declared_len = Some(50);
    assert_eq!(
        parse_request_body(&mut bad_charset, 10).expect_err("charset").message,
        "unsupported charset \"LATIN1\""
    );

    // too large / size mismatch
    let mut big = req("POST", "/x");
    big.set_header("content-type", "application/json");
    big.body = vec![b'a'; 12];
    big.declared_len = Some(12);
    assert_eq!(
        parse_request_body(&mut big, 10).expect_err("limit").message,
        "request entity too large"
    );
    let mut short = req("POST", "/x");
    short.set_header("content-type", "application/json");
    short.body = b"{}".to_vec();
    short.declared_len = Some(3);
    short.body_size_mismatch = true;
    assert_eq!(
        parse_request_body(&mut short, 100).expect_err("mismatch").message,
        "request size did not match content length"
    );

    // unmatched content type is not parsed / not limited
    let mut plain = req("POST", "/x");
    plain.set_header("content-type", "text/plain");
    plain.body = vec![b'a'; 100];
    plain.declared_len = Some(100);
    parse_request_body(&mut plain, 10).expect("skip");
    assert_eq!(plain.parsed_body, None);
}

#[test]
fn query_and_cookie_parsing() {
    let q = parse_query("token=T&token=T&a=1+2&bad=%ZZ");
    assert_eq!(
        query_get(&q, "token"),
        Some(&QueryValue::Multi(vec!["T".into(), "T".into()]))
    );
    assert_eq!(query_get(&q, "a").and_then(QueryValue::as_single), Some("1 2"));
    assert_eq!(query_get(&q, "missing"), None);

    let cookies = parse_cookies("a=1; api_token=\"T\"; a=2; empty=");
    assert_eq!(cookies.get("a").map(String::as_str), Some("1"));
    assert_eq!(cookies.get("api_token").map(String::as_str), Some("T"));
    assert_eq!(cookies.get("empty").map(String::as_str), Some(""));
}

#[test]
fn core_routes_and_supabase_config() {
    let built = default_app();
    let redirect = built.app.handle(req("GET", "/"));
    assert_eq!(redirect.status, 302);
    assert_eq!(redirect.header("Location"), Some("/experiments"));
    assert_eq!(redirect.header("Content-Type"), Some("text/plain; charset=utf-8"));
    assert_eq!(redirect.header("Vary"), Some("Origin, Accept"));
    assert_eq!(body_text(&redirect), "Found. Redirecting to /experiments");

    // res.redirect Accept negotiation (Express res.format)
    let mut html_req = req("GET", "/");
    html_req.set_header("accept", "text/html,application/xhtml+xml");
    let html_redirect = built.app.handle(html_req);
    assert_eq!(html_redirect.status, 302);
    assert_eq!(html_redirect.header("Content-Type"), Some("text/html; charset=utf-8"));
    assert_eq!(html_redirect.header("Vary"), Some("Origin, Accept"));
    assert_eq!(body_text(&html_redirect), "<p>Found. Redirecting to /experiments</p>");
    let mut json_req = req("GET", "/");
    json_req.set_header("accept", "application/json");
    let empty_redirect = built.app.handle(json_req);
    assert_eq!(empty_redirect.status, 302);
    assert_eq!(empty_redirect.header("Content-Type"), None);
    assert_eq!(empty_redirect.header("Content-Length"), Some("0"));
    assert!(empty_redirect.body.is_empty());

    let health = built.app.handle(req("GET", "/health"));
    assert_eq!(health.status, 200);
    assert_eq!(health.header("Content-Type"), Some("application/json; charset=utf-8"));
    assert_eq!(health.header("Content-Length"), Some("76"));
    assert_eq!(
        body_text(&health),
        "{\"status\":\"ok\",\"timestamp\":\"2026-12-25T00:00:00.000Z\",\"service\":\"richer-js\"}"
    );

    let api = built.app.handle(req("GET", "/api"));
    assert_eq!(api.status, 200);
    assert_eq!(api.body.as_slice(), API_INDEX_JSON.as_bytes());

    let trailing = built.app.handle(req("GET", "/HEALTH/"));
    assert_eq!(trailing.status, 200);

    let cfg = built.app.handle(req("GET", "/api/supabase-config"));
    assert_eq!(cfg.status, 200);
    assert_eq!(
        body_text(&cfg),
        "{\"supabaseUrl\":\"http://127.0.0.1:9\",\"supabaseAnonKey\":\"anon-key\"}"
    );
    assert!(!body_text(&cfg).contains("svc-key"));

    let missing_env = build_app(WebEnv::new(), FIXED_MS as f64, Arc::new(richer_web::RealFs), WebRoots::default_repo_root(), None);
    let cfg_missing = missing_env.app.handle(req("GET", "/api/supabase-config"));
    assert_eq!(body_text(&cfg_missing), "{}");

    let nf = built.app.handle(req("GET", "/nope"));
    assert_eq!(nf.status, 404);
    assert_eq!(body_text(&nf), "{\"success\":false,\"error\":\"Not found\"}");
    let wrong_method = built.app.handle(req("POST", "/health"));
    assert_eq!(wrong_method.status, 404);
    let double_slash = built.app.handle(req("GET", "/health//"));
    assert_eq!(double_slash.status, 404);
}

#[test]
fn head_and_options_semantics() {
    let built = default_app();
    let head = built.app.handle(req("HEAD", "/health"));
    assert_eq!(head.status, 200);
    assert_eq!(head.header("Content-Length"), Some("76"));
    assert!(head.body.is_empty());
    assert_eq!(head.header("Content-Type"), Some("application/json; charset=utf-8"));

    built.logger.clear();
    // OPTIONS short-circuits before body parsing (invalid JSON body ignored)
    let mut opts = req("OPTIONS", "/api/does-not-exist");
    opts.set_header("content-type", "application/json");
    opts.set_header("origin", "http://localhost:3000");
    opts.set_header("access-control-request-method", "POST");
    opts.body = b"{bad".to_vec();
    opts.declared_len = Some(4);
    let resp = built.app.handle(opts);
    assert_eq!(resp.status, 204);
    assert_eq!(resp.header("Content-Length"), Some("0"));
    assert_eq!(resp.header("Access-Control-Allow-Origin"), Some("http://localhost:3000"));
    assert_eq!(resp.header("Access-Control-Allow-Credentials"), Some("true"));
    assert!(resp.body.is_empty());
    assert!(built.logger.records().is_empty(), "CORS preflight must not log");
}

#[test]
fn auth_matrix_pipeline_order_and_cookie() {
    let mut env = fixture_env();
    env.insert("API_TOKEN", "T");
    let built = build_app(env, FIXED_MS as f64, Arc::new(richer_web::RealFs), WebRoots::default_repo_root(), None);

    let denied = built.app.handle(req("GET", "/api/x"));
    assert_eq!(denied.status, 401);
    assert_eq!(denied.header("Content-Type"), Some("application/json; charset=utf-8"));
    assert_eq!(
        body_text(&denied),
        "{\"error\":\"未授权访问，请在 URL 中添加 ?token=xxx\"}"
    );
    assert_eq!(denied.header("Vary"), Some("Origin"));
    assert_eq!(denied.header("Access-Control-Allow-Credentials"), Some("true"));
    assert!(built.logger.records().is_empty(), "auth deny happens before request log");

    let denied_text = built.app.handle(req("GET", "/api"));
    assert_eq!(denied_text.status, 401);
    assert_eq!(denied_text.header("Content-Type"), Some("text/html; charset=utf-8"));
    assert_eq!(body_text(&denied_text), "未授权访问，请在 URL 中添加 ?token=xxx");

    let ok = built.app.handle(req("GET", "/api/x?token=T"));
    assert_eq!(ok.status, 404);
    assert_eq!(
        ok.header("Set-Cookie"),
        Some("api_token=T; Max-Age=604800; Path=/; Expires=Fri, 01 Jan 2027 00:00:00 GMT; HttpOnly; SameSite=Strict")
    );
    assert_eq!(
        built.logger.records().last().map(|r| r.message.clone()),
        Some("2026-12-25T00:00:00.000Z GET /api/x".to_string())
    );

    // static hit bypasses auth and sets no cookie even with ?token=T
    let static_hit = built.app.handle(req("GET", "/static/js/simple-init.js?token=T"));
    assert_eq!(static_hit.status, 200);
    assert_eq!(static_hit.header("Set-Cookie"), None);
    // static prefix quirk `startsWith('/static')` bypasses `/staticky`
    assert_eq!(built.app.handle(req("GET", "/staticky")).status, 404);
    // uppercase /STATIC does not bypass auth
    assert_eq!(built.app.handle(req("GET", "/STATIC/js/simple-init.js")).status, 401);

    // duplicate query token is an array -> denied; invalid query + valid cookie -> allowed
    assert_eq!(built.app.handle(req("GET", "/api/x?token=T&token=T")).status, 401);
    let mut cookie_req = req("GET", "/api/x?token=bad");
    cookie_req.set_header("cookie", "other=1; api_token=T");
    assert_eq!(built.app.handle(cookie_req).status, 404);

    // body parse error runs before auth (Express middleware order)
    let mut bad_body = req("POST", "/api/x");
    bad_body.set_header("content-type", "application/json");
    bad_body.body = b"{bad".to_vec();
    bad_body.declared_len = Some(4);
    let resp = built.app.handle(bad_body);
    assert_eq!(resp.status, 500);
    assert!(body_text(&resp).contains("Expected property name or '}'"));
}

#[test]
fn auth_check_and_cookie_unit() {
    let clock = FixedClock::from_i64(FIXED_MS);
    let allow_deny = richer_web::auth::check(&req("GET", "/api/x?token=T"), "T", &clock).expect("check");
    match allow_deny {
        AuthDecision::Allow { set_cookie } => {
            assert_eq!(
                set_cookie.as_deref(),
                Some("api_token=T; Max-Age=604800; Path=/; Expires=Fri, 01 Jan 2027 00:00:00 GMT; HttpOnly; SameSite=Strict")
            );
        }
        other => panic!("unexpected: {other:?}"),
    }
    // cookie-parser decodeURIComponent failure leaves the raw value unchanged
    let cookies = parse_cookies("api_token=T%ZZ; other=a%20b");
    assert_eq!(cookies.get("api_token").map(String::as_str), Some("T%ZZ"));
    assert_eq!(cookies.get("other").map(String::as_str), Some("a b"));
    assert_eq!(
        build_cookie("a b", FIXED_MS as f64).expect("cookie"),
        "api_token=a%20b; Max-Age=604800; Path=/; Expires=Fri, 01 Jan 2027 00:00:00 GMT; HttpOnly; SameSite=Strict"
    );
    let bad_clock = FixedClock::new(f64::NAN);
    assert!(richer_web::auth::check(&req("GET", "/api/x?token=T"), "T", &bad_clock).is_err());
}

#[test]
fn static_file_rules_and_headers() {
    let roots = WebRoots::from_repo_root("/repo");
    let fs = MemoryFs::new()
        .with_dir("/repo/src/web/static")
        .with_file("/repo/src/web/static/js/a.js", b"console.log(1);".to_vec())
        .with_file("/repo/src/web/static/css/a.css", b"body{}".to_vec())
        .with_file("/repo/src/web/static/img/a.png", vec![0x89, 0x50, 0x4e, 0x47])
        .with_file("/repo/src/web/static/raw.bin", vec![0, 1, 2]);
    let r = req("GET", "/static/js/a.js");
    match static_handle(&r, &roots, &fs) {
        StaticOutcome::Handled(resp) => {
            assert_eq!(resp.status, 200);
            assert_eq!(resp.header("Content-Type"), Some("text/javascript; charset=utf-8"));
            assert_eq!(
                resp.header("Cache-Control"),
                Some("no-store, no-cache, must-revalidate, proxy-revalidate")
            );
            assert_eq!(resp.header("Pragma"), Some("no-cache"));
            assert_eq!(resp.header("Expires"), Some("0"));
            assert_eq!(resp.header("Accept-Ranges"), Some("bytes"));
            assert_eq!(resp.header("ETag"), None);
            assert_eq!(resp.header("Last-Modified"), None);
        }
        other => panic!("unexpected {other:?}"),
    }
    for (path, ct) in [
        ("/static/css/a.css", "text/css; charset=utf-8"),
        ("/static/img/a.png", "image/png"),
        ("/static/raw.bin", "application/octet-stream"),
    ] {
        match static_handle(&req("GET", path), &roots, &fs) {
            StaticOutcome::Handled(resp) => {
                assert_eq!(resp.header("Content-Type"), Some(ct));
                assert_eq!(resp.header("Cache-Control"), Some("public, max-age=0"));
                assert_eq!(resp.header("Accept-Ranges"), Some("bytes"));
            }
            other => panic!("unexpected {other:?}"),
        }
    }
    // traversal / encoded traversal / missing fall through
    for path in [
        "/static/../web-server.js",
        "/static/%2e%2e/web-server.js",
        "/static/..%2fweb-server.js",
        "/static/a/b",
        "/static/js/",
        "/static/",
        "/static/missing.js",
    ] {
        match static_handle(&req("GET", path), &roots, &fs) {
            StaticOutcome::NotHandled => {}
            other => panic!("expected NotHandled for {path}, got {other:?}"),
        }
    }
    // inner traversal / double slash normalize within root
    for path in [
        "/static/js/../js/a.js",
        "/static//js/a.js",
        "/STATIC/js/a.js",
    ] {
        match static_handle(&req("GET", path), &roots, &fs) {
            StaticOutcome::Handled(resp) => assert_eq!(resp.status, 200, "path={path}"),
            other => panic!("expected handled for {path}, got {other:?}"),
        }
    }
    // POST falls through
    assert!(matches!(
        static_handle(&req("POST", "/static/js/a.js"), &roots, &fs),
        StaticOutcome::NotHandled
    ));
    // dir redirects and body
    match static_handle(&req("GET", "/static/js"), &roots, &fs) {
        StaticOutcome::Handled(resp) => {
            assert_eq!(resp.status, 301);
            assert_eq!(resp.header("Location"), Some("/static/js/"));
            assert_eq!(resp.header("Content-Type"), Some("text/html; charset=UTF-8"));
            assert!(String::from_utf8_lossy(&resp.body).contains("Redirecting to /static/js/"));
        }
        other => panic!("unexpected {other:?}"),
    }
    match static_handle(&req("GET", "/static/js?x=1"), &roots, &fs) {
        StaticOutcome::Handled(resp) => {
            assert_eq!(resp.status, 301);
            assert_eq!(resp.header("Location"), Some("/static/js/?x=1"));
        }
        other => panic!("unexpected {other:?}"),
    }

    // file with trailing slash / dot-segment dir redirects (serve-static)
    assert!(matches!(
        static_handle(&req("GET", "/static/js/a.js/"), &roots, &fs),
        StaticOutcome::NotHandled
    ));
    match static_handle(&req("GET", "/static/js/.."), &roots, &fs) {
        StaticOutcome::Handled(resp) => {
            assert_eq!(resp.status, 301);
            assert_eq!(resp.header("Location"), Some("/static/js/../"));
        }
        other => panic!("unexpected {other:?}"),
    }
    match static_handle(&req("GET", "/static/."), &roots, &fs) {
        StaticOutcome::Handled(resp) => {
            assert_eq!(resp.status, 301);
            assert_eq!(resp.header("Location"), Some("/static/./"));
        }
        other => panic!("unexpected {other:?}"),
    }

    // index.html default + dotfiles ignored
    let fs2 = MemoryFs::new()
        .with_dir("/repo/src/web/static")
        .with_file("/repo/src/web/static/sub/index.html", b"<html>idx</html>".to_vec())
        .with_file("/repo/src/web/static/.hidden", b"secret".to_vec());
    match static_handle(&req("GET", "/static/sub/"), &roots, &fs2) {
        StaticOutcome::Handled(resp) => {
            assert_eq!(resp.status, 200);
            assert_eq!(resp.header("Content-Type"), Some("text/html; charset=utf-8"));
            assert_eq!(resp.body, b"<html>idx</html>");
        }
        other => panic!("unexpected {other:?}"),
    }
    assert!(matches!(
        static_handle(&req("GET", "/static/.hidden"), &roots, &fs2),
        StaticOutcome::NotHandled
    ));
    assert!(matches!(
        static_handle(&req("GET", "/static/sub"), &roots, &fs2),
        StaticOutcome::Handled(_)
    ));
    // If-None-Match: * -> 304 empty; Range -> 206 slice
    let mut inm = req("GET", "/static/js/a.js");
    inm.set_header("if-none-match", "*");
    match static_handle(&inm, &roots, &fs) {
        StaticOutcome::Handled(resp) => {
            assert_eq!(resp.status, 304);
            assert!(resp.body.is_empty());
        }
        other => panic!("unexpected {other:?}"),
    }
    let mut range = req("GET", "/static/js/a.js");
    range.set_header("range", "bytes=0-6");
    match static_handle(&range, &roots, &fs) {
        StaticOutcome::Handled(resp) => {
            assert_eq!(resp.status, 206);
            assert_eq!(resp.header("Content-Range"), Some("bytes 0-6/15"));
            assert_eq!(resp.body, b"console");
        }
        other => panic!("unexpected {other:?}"),
    }
}

#[test]
fn pages_real_repo_bytes_and_disabled_x_pages() {
    let built = default_app();
    let repo = richer_web::config::default_repo_root();
    for route in PAGE_ROUTES {
        let path = match route.pattern {
            richer_web::pages::PagePattern::Static(p) => p.to_string(),
            richer_web::pages::PagePattern::ParamSuffix { prefix, suffix } => {
                format!("{prefix}abc{suffix}")
            }
            richer_web::pages::PagePattern::ParamOnly { prefix } => format!("{prefix}abc"),
        };
        let resp = built.app.handle(req("GET", &path));
        assert_eq!(resp.status, 200, "page {path}");
        assert_eq!(resp.header("Content-Type"), Some("text/html; charset=utf-8"));
        assert_eq!(resp.header("Cache-Control"), Some("public, max-age=0"));
        let expected = std::fs::read(repo.join("src/web/templates").join(route.template))
            .expect("template file");
        assert_eq!(resp.body, expected, "template bytes for {path}");
    }
    assert_eq!(PAGE_ROUTES.len(), 27);
    assert_eq!(DISABLED_PAGES.len(), 5);
    for (pattern, _) in DISABLED_PAGES {
        let path = pattern.replace(":id", "abc");
        let resp = built.app.handle(req("GET", &path));
        assert_eq!(resp.status, 404, "X page {path} must 404");
        assert_eq!(body_text(&resp), "{\"success\":false,\"error\":\"Not found\"}");
    }
    assert_eq!(strip_optional_trailing_slash("/health/"), "/health");
    assert_eq!(strip_optional_trailing_slash("/"), "/");
    assert_eq!(strip_optional_trailing_slash("/health//"), "/health/");
}

#[test]
fn missing_template_is_500_enored_and_logs_error() {
    let roots = WebRoots::from_repo_root("/repo");
    let fs = Arc::new(MemoryFs::new());
    let built = build_app(fixture_env(), FIXED_MS as f64, fs, roots, None);
    let resp = built.app.handle(req("GET", "/experiments"));
    assert_eq!(resp.status, 500);
    assert_eq!(resp.header("Content-Type"), Some("application/json; charset=utf-8"));
    assert_eq!(
        body_text(&resp),
        "{\"success\":false,\"error\":\"ENOENT: no such file or directory, stat '/repo/src/web/templates/experiments.html'\"}"
    );
    assert_eq!(resp.header("Vary"), Some("Origin"));
    let logs = built.logger.records();
    assert_eq!(logs.len(), 2);
    assert_eq!(logs[0].level, "INFO");
    assert!(logs[0].message.ends_with(" GET /experiments"));
    assert_eq!(logs[1].level, "ERROR");
    assert!(logs[1].message.contains("服务器错误: ENOENT"));
    assert!(built.db.calls().is_empty());
}

#[test]
fn logging_contract_and_static_bypass() {
    let built = default_app();
    built.app.handle(req("GET", "/static/css/style.css"));
    assert!(built.logger.records().is_empty(), "static hit bypasses logger");

    built.app.handle(req("GET", "/static/missing.js"));
    let logs = built.logger.records();
    assert_eq!(logs.len(), 1);
    assert_eq!(logs[0].level, "INFO");
    assert_eq!(
        logs[0].message,
        "2026-12-25T00:00:00.000Z GET /static/missing.js"
    );

    built.logger.clear();
    let mut bad = req("POST", "/api/nope");
    bad.set_header("content-type", "application/json");
    bad.body = b"{bad".to_vec();
    bad.declared_len = Some(4);
    let resp = built.app.handle(bad);
    assert_eq!(resp.status, 500);
    let logs = built.logger.records();
    assert_eq!(logs.len(), 1);
    assert_eq!(logs[0].level, "ERROR");
    assert!(logs[0].message.contains("服务器错误:"));
    assert!(built.db.calls().is_empty());
}

#[test]
fn invalid_clock_returns_500_error_json() {
    let built = build_app(fixture_env(), f64::NAN, Arc::new(richer_web::RealFs), WebRoots::default_repo_root(), None);
    let resp = built.app.handle(req("GET", "/health"));
    assert_eq!(resp.status, 500);
    assert_eq!(
        body_text(&resp),
        "{\"success\":false,\"error\":\"Invalid time value\"}"
    );
    assert_eq!(resp.header("Vary"), Some("Origin"));
    assert_eq!(built.logger.records().last().map(|r| r.level), Some("ERROR"));
}

#[test]
fn body_limit_pipeline_and_db_zero_calls() {
    let built = build_app(
        fixture_env(),
        FIXED_MS as f64,
        Arc::new(richer_web::RealFs),
        WebRoots::default_repo_root(),
        Some(10),
    );
    let mut req_big = req("POST", "/api/nope");
    req_big.set_header("content-type", "application/json");
    req_big.body = b"{\"a\":12345678}".to_vec();
    req_big.declared_len = Some(req_big.body.len());
    let resp = built.app.handle(req_big);
    assert_eq!(resp.status, 500);
    assert_eq!(
        body_text(&resp),
        "{\"success\":false,\"error\":\"request entity too large\"}"
    );

    let mut req_ok = req("POST", "/api/nope");
    req_ok.set_header("content-type", "application/json");
    req_ok.body = b"{\"a\":1}".to_vec();
    req_ok.declared_len = Some(req_ok.body.len());
    assert_eq!(built.app.handle(req_ok).status, 404);

    // Every W1 route leaves the fake DB untouched.
    for target in ["/", "/health", "/api", "/api/supabase-config", "/experiments", "/nope"] {
        built.app.handle(req("GET", target));
    }
    assert!(built.db.calls().is_empty());
}

#[test]
fn db_traits_and_fake_recording() {
    let db = FakeDb::from_fixture(
        Some(&json!({"experiments": [{"id": "e1"}]})),
        Some(&json!({"experiments.select": {"message": "boom", "code": "XX000"}})),
    )
    .expect("fake db");
    assert_eq!(db.key_source(), None);
    let call = DbCall::new("experiments", "select");
    let err = db.execute(&call).expect_err("configured error");
    assert_eq!(err.message, "boom");
    assert_eq!(db.calls().len(), 1);
    assert_eq!(db.calls_json()[0]["table"], "experiments");
    assert_eq!(db.calls_json()[0]["op"], "select");

    let mem = MemoryFs::new().with_file("/a", b"x".to_vec());
    assert_eq!(mem.kind(Path::new("/a")), richer_web::fs::FsKind::File);

    let unavailable = UnavailableDb;
    assert!(unavailable.execute(&DbCall::new("t", "select")).is_err());
    assert_eq!(unavailable.key_source(), None);

    let svc_db = FakeDb::new().with_key_source(KeySource::ServiceKey);
    assert_eq!(svc_db.key_source(), Some(KeySource::ServiceKey));
}

#[test]
fn app_state_exposes_injected_fields() {
    let env = env_with(&[("API_TOKEN", "T"), ("ALLOWED_ORIGINS", "http://a.test")]);
    let built = build_app(env, FIXED_MS as f64, Arc::new(richer_web::RealFs), WebRoots::default_repo_root(), Some(123));
    assert_eq!(built.app.api_token(), Some("T"));
    assert_eq!(built.app.allowed_origins(), &["http://a.test".to_string()]);
    assert_eq!(built.app.body_limit_bytes(), 123);
    assert_eq!(built.app.state().repo_root(), &WebRoots::default_repo_root().repo_root);
    assert_eq!(built.app.state().default_config, Value::Null);
    let _log: &dyn Log = built.logger.as_ref();
}


fn req_with_headers(method: &str, target: &str, headers: &[(&str, &str)]) -> Request {
    let mut r = req(method, target);
    for (k, v) in headers {
        r.set_header(k, *v);
    }
    r
}

#[test]
fn static_range_semantics_send_compat() {
    let built = default_app();
    let err = built.app.handle(req_with_headers(
        "GET",
        "/static/css/style.css",
        &[("range", "bytes=999999-")],
    ));
    assert_eq!(err.status, 500);
    assert_eq!(err.header("Content-Type"), Some("text/css; charset=utf-8"));
    assert_eq!(err.header("Content-Range"), Some("bytes */15502"));
    assert_eq!(err.header("Content-Length"), Some("49"));
    assert_eq!(err.header("Cache-Control"), Some("public, max-age=0"));
    assert_eq!(err.header("Accept-Ranges"), Some("bytes"));
    assert_eq!(
        body_text(&err),
        "{\"success\":false,\"error\":\"Range Not Satisfiable\"}"
    );
    let logs = built.logger.records();
    assert_eq!(logs.len(), 1);
    assert_eq!(logs[0].level, "ERROR");
    assert!(logs[0].message.contains("Range Not Satisfiable"));

    let js_err = built.app.handle(req_with_headers(
        "GET",
        "/static/js/simple-init.js",
        &[("range", "bytes=abc")],
    ));
    assert_eq!(js_err.status, 500);
    assert_eq!(js_err.header("Content-Type"), Some("text/javascript; charset=utf-8"));
    assert_eq!(js_err.header("Content-Range"), Some("bytes */116"));
    assert_eq!(js_err.header("Content-Length"), Some("49"));
    assert_eq!(
        js_err.header("Cache-Control"),
        Some("no-store, no-cache, must-revalidate, proxy-revalidate")
    );
    assert_eq!(js_err.header("Pragma"), Some("no-cache"));
    assert_eq!(js_err.header("Expires"), Some("0"));

    for bad in [
        "bytes=10-5",
        "bytes=abc",
        "bytes=",
        "bytes=-0",
        "bytes=-999999",
        "bytes=15502-",
        "bytes=5-3",
        "bytes=--1",
    ] {
        let resp = build_app(
            fixture_env(),
            FIXED_MS as f64,
            Arc::new(richer_web::RealFs),
            WebRoots::default_repo_root(),
            None,
        )
        .app
        .handle(req_with_headers("GET", "/static/css/style.css", &[("range", bad)]));
        assert_eq!(resp.status, 500, "range {bad}");
        assert_eq!(resp.header("Content-Range"), Some("bytes */15502"), "range {bad}");
        assert_eq!(
            body_text(&resp),
            "{\"success\":false,\"error\":\"Range Not Satisfiable\"}",
            "range {bad}"
        );
    }

    let partial = built.app.handle(req_with_headers(
        "GET",
        "/static/css/style.css",
        &[("range", "bytes=0-9")],
    ));
    assert_eq!(partial.status, 206);
    assert_eq!(partial.header("Content-Range"), Some("bytes 0-9/15502"));
    assert_eq!(partial.header("Content-Length"), Some("10"));
    assert_eq!(partial.body.len(), 10);

    let suffix = built.app.handle(req_with_headers(
        "GET",
        "/static/css/style.css",
        &[("range", "bytes=-5")],
    ));
    assert_eq!(suffix.status, 206);
    assert_eq!(suffix.header("Content-Range"), Some("bytes 15497-15501/15502"));
    assert_eq!(suffix.header("Content-Length"), Some("5"));

    let clamped = built.app.handle(req_with_headers(
        "GET",
        "/static/css/style.css",
        &[("range", "bytes=0-999999")],
    ));
    assert_eq!(clamped.status, 206);
    assert_eq!(clamped.header("Content-Range"), Some("bytes 0-15501/15502"));
    assert_eq!(clamped.header("Content-Length"), Some("15502"));

    let multi_non = built.app.handle(req_with_headers(
        "GET",
        "/static/css/style.css",
        &[("range", "bytes=0-1,3-4")],
    ));
    assert_eq!(multi_non.status, 200);
    assert_eq!(multi_non.header("Content-Range"), None);
    assert_eq!(multi_non.header("Content-Length"), Some("15502"));

    let multi_adj = built.app.handle(req_with_headers(
        "GET",
        "/static/css/style.css",
        &[("range", "bytes=0-1,2-3,4-5")],
    ));
    assert_eq!(multi_adj.status, 206);
    assert_eq!(multi_adj.header("Content-Range"), Some("bytes 0-5/15502"));
    assert_eq!(multi_adj.header("Content-Length"), Some("6"));

    let multi_one = built.app.handle(req_with_headers(
        "GET",
        "/static/css/style.css",
        &[("range", "bytes=0-1,999999-")],
    ));
    assert_eq!(multi_one.status, 206);
    assert_eq!(multi_one.header("Content-Range"), Some("bytes 0-1/15502"));

    let ignored_unit = built.app.handle(req_with_headers(
        "GET",
        "/static/css/style.css",
        &[("range", "items=0-1")],
    ));
    assert_eq!(ignored_unit.status, 200);
    assert_eq!(ignored_unit.header("Content-Length"), Some("15502"));

    let spaces = built.app.handle(req_with_headers(
        "GET",
        "/static/css/style.css",
        &[("range", "bytes= 0-1")],
    ));
    assert_eq!(spaces.status, 206);
    assert_eq!(spaces.header("Content-Range"), Some("bytes 0-1/15502"));

    let stale = built.app.handle(req_with_headers(
        "GET",
        "/static/css/style.css",
        &[
            ("range", "bytes=0-1"),
            ("if-range", "Wed, 21 Oct 2015 07:28:00 GMT"),
        ],
    ));
    assert_eq!(stale.status, 200);
    assert_eq!(stale.header("Content-Length"), Some("15502"));

    // R2-B1b: empty / whitespace If-Range is treated as absent (falsy)
    for empty in ["", "   "] {
        let fresh = built.app.handle(req_with_headers(
            "GET",
            "/static/css/style.css",
            &[("range", "bytes=0-1"), ("if-range", empty)],
        ));
        assert_eq!(fresh.status, 206, "if-range={empty:?}");
        assert_eq!(fresh.header("Content-Range"), Some("bytes 0-1/15502"));
        assert_eq!(fresh.header("Content-Length"), Some("2"));
        assert_eq!(body_text(&fresh), "/*");
    }

    // R2-B1c: PNG unsatisfiable Range error gets res.send charset suffix
    let png_err = built.app.handle(req_with_headers(
        "GET",
        "/static/bsc-logo.png",
        &[("range", "bytes=999999999-")],
    ));
    assert_eq!(png_err.status, 500);
    assert_eq!(
        png_err.header("Content-Type"),
        Some("image/png; charset=utf-8")
    );
    assert_eq!(png_err.header("Content-Range"), Some("bytes */104712"));
    assert_eq!(png_err.header("Content-Length"), Some("49"));
    let png_ok = built.app.handle(req_with_headers(
        "GET",
        "/static/bsc-logo.png",
        &[("range", "bytes=0-9")],
    ));
    assert_eq!(png_ok.status, 206);
    assert_eq!(png_ok.header("Content-Type"), Some("image/png"));
    assert_eq!(png_ok.header("Content-Range"), Some("bytes 0-9/104712"));

    // R3-B1: If-None-Match present exclusively decides freshness (IMS ignored)
    for ims in [
        "Wed, 21 Oct 2015 07:28:00 GMT",
        "Wed, 21 Oct 2099 07:28:00 GMT",
    ] {
        let inm_star = built.app.handle(req_with_headers(
            "GET",
            "/static/css/style.css",
            &[("if-none-match", "*"), ("if-modified-since", ims)],
        ));
        assert_eq!(inm_star.status, 304, "ims={ims}");
        assert!(inm_star.body.is_empty());
        let inm_star_range = built.app.handle(req_with_headers(
            "GET",
            "/static/css/style.css",
            &[("if-none-match", "*"), ("if-modified-since", ims), ("range", "bytes=0-1")],
        ));
        assert_eq!(inm_star_range.status, 304, "range ims={ims}");
        assert!(inm_star_range.body.is_empty());
    }
    let inm_bad_ims = built.app.handle(req_with_headers(
        "GET",
        "/static/css/style.css",
        &[
            ("if-none-match", "W/\"nope\""),
            ("if-modified-since", "Wed, 21 Oct 2099 07:28:00 GMT"),
        ],
    ));
    assert_eq!(inm_bad_ims.status, 200);

    // R3-B2: static preconditions (etag/lastModified disabled => both fail)
    for (header_name, header_value, expected) in [
        ("if-match", "*", 500),
        ("if-match", "W/\"nope\"", 500),
        ("if-match", "", 200),
        ("if-match", "   ", 200),
        ("if-unmodified-since", "Wed, 21 Oct 2015 07:28:00 GMT", 500),
        ("if-unmodified-since", "Wed, 21 Oct 2099 07:28:00 GMT", 500),
        ("if-unmodified-since", "garbage", 200),
        ("if-unmodified-since", "", 200),
    ] {
        let resp = built.app.handle(req_with_headers(
            "GET",
            "/static/css/style.css",
            &[(header_name, header_value)],
        ));
        assert_eq!(resp.status, expected, "{header_name}={header_value:?}");
        if expected == 500 {
            assert_eq!(resp.header("Content-Type"), Some("text/css; charset=utf-8"));
            assert_eq!(resp.header("Cache-Control"), Some("public, max-age=0"));
            assert_eq!(resp.header("Accept-Ranges"), Some("bytes"));
            assert_eq!(resp.header("Content-Length"), Some("47"));
            assert_eq!(
                body_text(&resp),
                "{\"success\":false,\"error\":\"Precondition Failed\"}"
            );
        }
    }
    let if_match_range = built.app.handle(req_with_headers(
        "GET",
        "/static/css/style.css",
        &[("if-match", "*"), ("range", "bytes=0-1")],
    ));
    assert_eq!(if_match_range.status, 500);
    assert_eq!(if_match_range.header("Content-Range"), None);
    assert_eq!(
        body_text(&if_match_range),
        "{\"success\":false,\"error\":\"Precondition Failed\"}"
    );
}

fn parse_body_raw(
    content_type: Option<&str>,
    encoding: Option<&str>,
    bytes: Vec<u8>,
    limit: usize,
) -> Result<Option<Value>, String> {
    let mut r = req("POST", "/api/nope");
    if let Some(ct) = content_type {
        r.set_header("content-type", ct);
    }
    if let Some(enc) = encoding {
        r.set_header("content-encoding", enc);
    }
    r.declared_len = Some(bytes.len());
    r.body = bytes;
    richer_web::body::parse_request_body(&mut r, limit)
        .map(|_| r.parsed_body.and_then(|v| richer_web::js::jsval_to_value(&v)))
        .map_err(|e| e.message)
}

#[test]
fn body_semantics_b3_b4_unit() {
    // B3a: +json media types are not matched by express.json.
    for ct in [
        "application/vnd.api+json",
        "application/json-patch+json",
        "application/merge-patch+json",
    ] {
        assert_eq!(
            parse_body_raw(Some(ct), None, b"{bad".to_vec(), 1024),
            Ok(None),
            "ct={ct}"
        );
    }

    // B3b: UTF-8 BOM stripped before strict/JSON parse.
    let bom_empty = vec![0xEF, 0xBB, 0xBF, b'{', b'}'];
    assert_eq!(
        parse_body_raw(Some("application/json"), None, bom_empty, 1024),
        Ok(Some(json!({})))
    );
    let bom_bad = vec![0xEF, 0xBB, 0xBF, b'{', b'b', b'a', b'd'];
    assert_eq!(
        parse_body_raw(Some("application/json"), None, bom_bad, 1024),
        Err("Expected property name or '}' in JSON at position 1 (line 1 column 2)".to_string())
    );

    // B3c: urlencoded parameterLimit = 1000.
    let form1000: String = (0..1000).map(|i| format!("k{i}=1")).collect::<Vec<_>>().join("&");
    let form1001: String = (0..1001).map(|i| format!("k{i}=1")).collect::<Vec<_>>().join("&");
    assert!(parse_body_raw(
        Some("application/x-www-form-urlencoded"),
        None,
        form1000.clone().into_bytes(),
        1_000_000
    )
    .is_ok());
    assert_eq!(
        parse_body_raw(
            Some("application/x-www-form-urlencoded"),
            None,
            form1001.clone().into_bytes(),
            1_000_000
        ),
        Err("too many parameters".to_string())
    );
    assert_eq!(
        parse_body_raw(
            Some("application/x-www-form-urlencoded"),
            None,
            format!("{form1000}&").into_bytes(),
            1_000_000
        ),
        Err("too many parameters".to_string())
    );

    // urlencoded charset is restricted to utf-8 / iso-8859-1; latin1 decodes.
    assert_eq!(
        parse_body_raw(
            Some("application/x-www-form-urlencoded; charset=utf-16le"),
            None,
            vec![0x61, 0x00, 0x3D, 0x00],
            1024
        ),
        Err("unsupported charset \"UTF-16LE\"".to_string())
    );
    assert_eq!(
        parse_body_raw(
            Some("application/x-www-form-urlencoded; charset=iso-8859-1"),
            None,
            vec![0x61, 0x3D, 0xE9],
            1024
        ),
        Ok(Some(json!({"a": "\u{e9}"})))
    );

    // UTF-16 JSON (LE/BE/utf-16) decode + BOM strip.
    let mut utf16le = vec![0xFF, 0xFE];
    for unit in "{\"a\":1}".encode_utf16() {
        utf16le.extend_from_slice(&unit.to_le_bytes());
    }
    assert_eq!(
        parse_body_raw(
            Some("application/json; charset=utf-16le"),
            None,
            utf16le.clone(),
            1024
        ),
        Ok(Some(json!({"a": 1})))
    );
    let mut no_bom = Vec::new();
    for unit in "{\"a\":1}".encode_utf16() {
        no_bom.extend_from_slice(&unit.to_le_bytes());
    }
    assert_eq!(
        parse_body_raw(
            Some("application/json; charset=utf-16le"),
            None,
            no_bom,
            1024
        ),
        Ok(Some(json!({"a": 1})))
    );
    let mut utf16be = vec![0xFE, 0xFF];
    for unit in "{\"a\":1}".encode_utf16() {
        utf16be.extend_from_slice(&unit.to_be_bytes());
    }
    assert_eq!(
        parse_body_raw(
            Some("application/json; charset=utf-16be"),
            None,
            utf16be,
            1024
        ),
        Ok(Some(json!({"a": 1})))
    );

    // B4 gzip/deflate (valid binaries from recorded Node zlib fixtures).
    let gz = support::decode_base64("H4sIAAAAAAAAE6tWSlSyMqwFAK+sG1YHAAAA").expect("gz");
    let df = support::decode_base64("eJyrVkpUsjKsBQAIKgIJ").expect("df");
    for enc in ["gzip", "deflate"] {
        let bytes = if enc == "gzip" { gz.clone() } else { df.clone() };
        assert_eq!(
            parse_body_raw(Some("application/json"), Some(enc), bytes.clone(), 1024),
            Ok(Some(json!({"a": 1}))),
            "enc={enc}"
        );
        // limit applies to decompressed bytes ("{\"a\":1}" = 7 bytes)
        assert_eq!(
            parse_body_raw(Some("application/json"), Some(enc), bytes.clone(), 5),
            Err("request entity too large".to_string())
        );
        assert_eq!(
            parse_body_raw(Some("application/json"), Some(enc), bytes, 7),
            Ok(Some(json!({"a": 1})))
        );
    }
    assert_eq!(
        parse_body_raw(
            Some("application/json"),
            Some("gzip"),
            b"notgzip".to_vec(),
            1024
        ),
        Err("incorrect header check".to_string())
    );
    assert_eq!(
        parse_body_raw(
            Some("application/json"),
            Some("compress"),
            b"{\"a\":1}".to_vec(),
            1024
        ),
        Err("unsupported content encoding \"compress\"".to_string())
    );
    assert_eq!(
        parse_body_raw(Some("application/json"), Some("identity"), b"{\"a\":1}".to_vec(), 1024),
        Ok(Some(json!({"a": 1})))
    );

    // Extreme JSON numbers: JS JSON.parse accepts as ±Infinity / 0.
    for text in [
        "{\"a\":1e400}",
        "{\"a\":-1e400}",
        "{\"a\":1e309}",
        "{\"a\":1e308}",
        "{\"a\":1e-400}",
        "{\"a\":-1e-400}",
        "[1e400]",
    ] {
        assert!(parse_json_strict(text).is_ok(), "text={text}");
    }
    let big = format!("{{\"a\":1{}}}", "0".repeat(400));
    assert!(parse_json_strict(&big).is_ok());
    // B2/B5: ±Infinity is carried natively by the JS value model (no sentinel
    // object), and JSON.stringify output at the response/DB boundary maps it to null.
    let inf = parse_json_strict("{\"a\":1e400}").expect("parsed");
    assert!(matches!(inf.prop("a"), JsVal::Number(n) if n == f64::INFINITY));
    let inf_plain = richer_web::js::jsval_to_value(&inf).expect("plain");
    assert_eq!(
        richer_web::jsjson::stringify(&inf_plain),
        "{\"a\":null}"
    );
    let ninf = parse_json_strict("{\"a\":-1e400}").expect("parsed");
    assert!(matches!(ninf.prop("a"), JsVal::Number(n) if n == f64::NEG_INFINITY));
    let bigv = parse_json_strict(&big).expect("parsed");
    assert!(matches!(bigv.prop("a"), JsVal::Number(n) if n == f64::INFINITY));
    // B5: user objects shaped like legacy markers are ordinary objects.
    let marker_obj = parse_json_strict("{\"$jsNonFiniteNumber\":\"Infinity\"}").expect("obj");
    assert!(
        matches!(marker_obj.prop("$jsNonFiniteNumber"), JsVal::String(s) if s == "Infinity"),
        "legacy marker-shaped user object must stay a plain object: {marker_obj:?}"
    );
    let marker_plain = richer_web::js::jsval_to_value(&marker_obj).expect("plain");
    assert_eq!(marker_plain, json!({"$jsNonFiniteNumber":"Infinity"}));
}

#[test]
fn b2_v8_context_and_literal_mismatch() {
    let cases = [
        (
            "{\"a\":1,\"b\":x}",
            "Unexpected token 'x', \"{\"a\":1,\"b\":x}\" is not valid JSON",
        ),
        (
            "1234567890x",
            "Unexpected token '1', \"1234567890x\" is not valid JSON",
        ),
        (
            "{\"a\":n1}",
            "Unexpected number in JSON at position 6 (line 1 column 7)",
        ),
        (
            "{\"a\":n\"x\"}",
            "Unexpected string in JSON at position 6 (line 1 column 7)",
        ),
        (
            "[n1]",
            "Unexpected number in JSON at position 2 (line 1 column 3)",
        ),
    ];
    for (input, expected) in cases {
        assert_eq!(parse_json_strict(input), Err(expected.to_string()), "input={input:?}");
    }
}


#[test]
fn page_send_file_range_and_conditions() {
    let content = b"<!DOCTYPE html><html>hello</html>";
    let body_str = String::from_utf8_lossy(content).to_string();
    let size = content.len();
    let mtime_ms = 1_797_516_163_598.0;
    let path = "/repo/src/web/templates/experiments.html";
    let fs = Arc::new(
        MemoryFs::new()
            .with_file(path, content.to_vec())
            .with_mtime(path, mtime_ms),
    );
    let roots = WebRoots::from_repo_root("/repo");
    let built = build_app(fixture_env(), FIXED_MS as f64, fs, roots, None);
    let etag = format!("W/\"{:x}-{:x}\"", size, 1_797_516_163_598i64);
    assert_eq!(etag, "W/\"21-1a2844ffa0e\"");

    let ok = built.app.handle(req("GET", "/experiments"));
    assert_eq!(ok.status, 200);
    assert_eq!(ok.header("Content-Type"), Some("text/html; charset=utf-8"));
    assert_eq!(ok.header("Cache-Control"), Some("public, max-age=0"));
    assert_eq!(ok.header("Accept-Ranges"), Some("bytes"));
    assert_eq!(ok.header("ETag"), Some(etag.as_str()));
    assert_eq!(ok.header("Last-Modified"), Some("Thu, 17 Dec 2026 14:02:43 GMT"));
    assert_eq!(body_text(&ok), body_str);

    let part = built.app.handle(req_with_headers(
        "GET",
        "/experiments",
        &[("range", "bytes=0-4")],
    ));
    assert_eq!(part.status, 206);
    assert_eq!(part.header("Content-Range"), Some("bytes 0-4/33"));
    assert_eq!(part.header("Content-Length"), Some("5"));
    assert_eq!(part.header("Content-Type"), Some("text/html; charset=utf-8"));
    assert_eq!(part.header("ETag"), Some(etag.as_str()));
    assert_eq!(body_text(&part), "<!DOC");

    let head_part = built.app.handle(req_with_headers(
        "HEAD",
        "/experiments",
        &[("range", "bytes=0-4")],
    ));
    assert_eq!(head_part.status, 206);
    assert_eq!(head_part.header("Content-Length"), Some("5"));
    assert!(head_part.body.is_empty());

    for bad in ["bytes=999999-", "bytes=abc", "bytes=10-5"] {
        let err = built.app.handle(req_with_headers(
            "GET",
            "/experiments",
            &[("range", bad)],
        ));
        assert_eq!(err.status, 500, "range {bad}");
        assert_eq!(err.header("Content-Range"), Some("bytes */33"), "range {bad}");
        assert_eq!(err.header("Content-Type"), Some("text/html; charset=utf-8"));
        assert_eq!(err.header("Content-Length"), Some("49"));
        assert_eq!(
            body_text(&err),
            "{\"success\":false,\"error\":\"Range Not Satisfiable\"}"
        );
    }

    let inm_star = built.app.handle(req_with_headers(
        "GET",
        "/experiments",
        &[("if-none-match", "*")],
    ));
    assert_eq!(inm_star.status, 304);
    assert!(inm_star.body.is_empty());
    assert_eq!(inm_star.header("Content-Type"), None);
    assert_eq!(inm_star.header("Content-Length"), None);
    assert_eq!(inm_star.header("ETag"), Some(etag.as_str()));
    assert_eq!(inm_star.header("Cache-Control"), Some("public, max-age=0"));

    let inm_etag = built.app.handle(req_with_headers(
        "GET",
        "/experiments",
        &[("if-none-match", etag.as_str())],
    ));
    assert_eq!(inm_etag.status, 304);
    let inm_bad = built.app.handle(req_with_headers(
        "GET",
        "/experiments",
        &[("if-none-match", "W/\"nope\"")],
    ));
    assert_eq!(inm_bad.status, 200);

    let ims_future = built.app.handle(req_with_headers(
        "GET",
        "/experiments",
        &[("if-modified-since", "Wed, 21 Oct 2099 07:28:00 GMT")],
    ));
    assert_eq!(ims_future.status, 304);
    let ims_exact = built.app.handle(req_with_headers(
        "GET",
        "/experiments",
        &[("if-modified-since", "Thu, 17 Dec 2026 14:02:43 GMT")],
    ));
    assert_eq!(ims_exact.status, 304);
    let ims_past = built.app.handle(req_with_headers(
        "GET",
        "/experiments",
        &[("if-modified-since", "Wed, 21 Oct 2015 07:28:00 GMT")],
    ));
    assert_eq!(ims_past.status, 200);

    let if_match_star = built.app.handle(req_with_headers(
        "GET",
        "/experiments",
        &[("if-match", "*")],
    ));
    assert_eq!(if_match_star.status, 200);
    let if_match_ok = built.app.handle(req_with_headers(
        "GET",
        "/experiments",
        &[("if-match", etag.as_str())],
    ));
    assert_eq!(if_match_ok.status, 200);
    let if_match_bad = built.app.handle(req_with_headers(
        "GET",
        "/experiments",
        &[("if-match", "W/\"nope\"")],
    ));
    assert_eq!(if_match_bad.status, 500);
    assert_eq!(if_match_bad.header("Content-Length"), Some("47"));
    assert_eq!(
        body_text(&if_match_bad),
        "{\"success\":false,\"error\":\"Precondition Failed\"}"
    );

    let ius_future = built.app.handle(req_with_headers(
        "GET",
        "/experiments",
        &[("if-unmodified-since", "Wed, 21 Oct 2099 07:28:00 GMT")],
    ));
    assert_eq!(ius_future.status, 200);
    let ius_past = built.app.handle(req_with_headers(
        "GET",
        "/experiments",
        &[("if-unmodified-since", "Wed, 21 Oct 2015 07:28:00 GMT")],
    ));
    assert_eq!(ius_past.status, 500);
    assert_eq!(body_text(&ius_past), "{\"success\":false,\"error\":\"Precondition Failed\"}");

    let ir_etag = built.app.handle(req_with_headers(
        "GET",
        "/experiments",
        &[("range", "bytes=0-4"), ("if-range", etag.as_str())],
    ));
    assert_eq!(ir_etag.status, 206);
    let ir_etag_bad = built.app.handle(req_with_headers(
        "GET",
        "/experiments",
        &[("range", "bytes=0-4"), ("if-range", "W/\"nope\"")],
    ));
    assert_eq!(ir_etag_bad.status, 200);
    let ir_date_ok = built.app.handle(req_with_headers(
        "GET",
        "/experiments",
        &[("range", "bytes=0-4"), ("if-range", "Thu, 17 Dec 2026 14:02:43 GMT")],
    ));
    assert_eq!(ir_date_ok.status, 206);
    let ir_date_future = built.app.handle(req_with_headers(
        "GET",
        "/experiments",
        &[("range", "bytes=0-4"), ("if-range", "Wed, 21 Oct 2099 07:28:00 GMT")],
    ));
    assert_eq!(ir_date_future.status, 206);
    let ir_date_past = built.app.handle(req_with_headers(
        "GET",
        "/experiments",
        &[("range", "bytes=0-4"), ("if-range", "Wed, 21 Oct 2015 07:28:00 GMT")],
    ));
    assert_eq!(ir_date_past.status, 200);
    let ir_garbage = built.app.handle(req_with_headers(
        "GET",
        "/experiments",
        &[("range", "bytes=0-4"), ("if-range", "garbage")],
    ));
    assert_eq!(ir_garbage.status, 200);
    let ir_empty = built.app.handle(req_with_headers(
        "GET",
        "/experiments",
        &[("range", "bytes=0-4"), ("if-range", "")],
    ));
    assert_eq!(ir_empty.status, 206);

    // R3-B1: page INM exact/star + old IMS -> 304 (INM takes precedence)
    for inm in [etag.as_str(), "*"] {
        let resp = built.app.handle(req_with_headers(
            "GET",
            "/experiments",
            &[
                ("if-none-match", inm),
                ("if-modified-since", "Wed, 21 Oct 2015 07:28:00 GMT"),
            ],
        ));
        assert_eq!(resp.status, 304, "inm={inm}");
        assert!(resp.body.is_empty());
        assert_eq!(resp.header("Content-Type"), None);
        assert_eq!(resp.header("Content-Length"), None);
    }
    let inm_bad_future = built.app.handle(req_with_headers(
        "GET",
        "/experiments",
        &[
            ("if-none-match", "W/\"nope\""),
            ("if-modified-since", "Wed, 21 Oct 2099 07:28:00 GMT"),
        ],
    ));
    assert_eq!(inm_bad_future.status, 200);
}
