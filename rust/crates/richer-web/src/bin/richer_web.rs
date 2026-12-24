//! `richer-web` local server binary (M6 W1+W2+W3+W4). Local-only deployment contract:
//! binds loopback by default; remote hosts must not start the web server
//! (`no-web-server-on-remote`). Startup validates DB env exactly like JS
//! `dbManager.getClient()` (fail-fast) and checks the system `curl` dependency
//! used by the production PostgREST adapter (no network connection at boot).

use std::process::ExitCode;
use std::sync::Arc;

use richer_core::time::SystemClock;
use richer_web::app::{WebApp, WebAppState};
use richer_web::config::{
    default_repo_root, parse_cli_args, resolve_env_file, CliArgs, WebEnv,
};
use richer_web::crypto::{OsRandom, WebCrypto};
use richer_web::db_http::{check_curl_available, PostgrestCurlDb};
use richer_web::ids::RandomIds;
use richer_web::fs::{RealFs, WebRoots};
use richer_web::logger::{Log, StdLogger};
use richer_web::server::Server;
use richer_web::services::ave_client::CurlAveHttp;
use richer_web::services::wallet_analysis::{SystemSleeper, ThreadSpawner};
use richer_web::time_fmt::WebClock;
use richer_web::w7::CurlHttpFetch;

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("[richer-web] 启动失败: {message}");
            ExitCode::from(1)
        }
    }
}

fn run() -> Result<(), String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let parsed = parse_cli_args(args)?;
    if parsed.help {
        print_help();
        return Ok(());
    }
    let repo_root = match parsed.repo_root.clone() {
        Some(path) => path,
        None => default_repo_root(),
    };
    let env_file = resolve_env_file(&parsed, &repo_root);
    let env = WebEnv::from_process_env_and_file(&env_file)?;
    startup(&parsed, repo_root, env)
}

fn startup(parsed: &CliArgs, repo_root: std::path::PathBuf, env: WebEnv) -> Result<(), String> {
    // JS constructor order: Logger (creates ./logs) before service init.
    let clock: Arc<dyn WebClock> = Arc::new(SystemClock);
    let logger = Arc::new(StdLogger::new(repo_root.join("logs"), clock.clone())?);

    // Same eager validation as JS constructor (dbManager.getClient()).
    let db_config = env.db_config()?;
    check_curl_available().map_err(|e| format!("DB adapter 启动检查失败: {e}"))?;
    let default_config = env.load_default_config(&repo_root)?;
    let port = env.web_port()?;
    let roots = WebRoots::from_repo_root(&repo_root);

    let crypto = Arc::new(WebCrypto::from_env_value(
        env.encryption_key(),
        Some(Arc::new(OsRandom)),
    ));
    let ids = Arc::new(RandomIds::new(Arc::new(OsRandom)));
    let db = Arc::new(PostgrestCurlDb::new(db_config.clone()));
    let state = WebAppState::new(
        clock,
        env,
        db,
        Arc::new(RealFs),
        logger.clone(),
        roots,
    )
    .with_default_config(default_config)
    .with_crypto(crypto)
    .with_ids(ids)
    .with_http_client(Arc::new(CurlHttpFetch))
    .with_ave_http(Arc::new(CurlAveHttp::new()))
    .with_sleeper(Arc::new(SystemSleeper))
    .with_task_spawner(Arc::new(ThreadSpawner));
    let app = Arc::new(WebApp::new(state));
    let server = Server::bind(&parsed.host, port, app)
        .map_err(|err| format!("监听 {}:{} 失败: {}", parsed.host, port, err))?;
    let actual_port = server.local_addr().port();

    logger.info("WebServer", "========================================");
    logger.info("WebServer", "🚀 Richer-js Web服务器已启动");
    logger.info("WebServer", "========================================");
    logger.info(
        "WebServer",
        &format!("📊 监控面板: http://localhost:{actual_port}/experiments"),
    );
    logger.info(
        "WebServer",
        &format!("🔧 API文档: http://localhost:{actual_port}/api"),
    );
    logger.info(
        "WebServer",
        &format!("💚 健康检查: http://localhost:{actual_port}/health"),
    );
    logger.info(
        "WebServer",
        &format!(
            "WEB_PORT={actual_port}（host={}，db key source={:?}，url={}）",
            parsed.host, db_config.key_source, db_config.url
        ),
    );
    logger.info("WebServer", "========================================");

    server
        .serve()
        .map_err(|err| format!("服务运行失败: {err}"))
}

fn print_help() {
    println!(
        "richer-web — richer-js Web server core (M6 W1+W2+W3+W4)\n\n用法: richer-web [--env-file <path>] [--repo-root <path>] [--host <addr>]\n\n默认 env 文件: <repo-root>/config/.env（已存在的环境变量不被覆盖）；默认端口 WEB_PORT，缺省 3000；默认只监听 127.0.0.1（本地部署红线）。"
    );
}
