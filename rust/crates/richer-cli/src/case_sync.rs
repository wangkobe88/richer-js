//! `case-sync` CLI (M3-T9, `scripts/sync-case-collection.cjs`, baseline
//! `093732b3`). Shares `richer-analysis::case_collection` with M6 web.
//!
//! Exit codes: 0 = all OK (incl. lease yield / removed member silent OK);
//! 1 = usage / data error / outer exception; 2 = some tokens failed.
//! Output text (ASCII/中文) matches the JS script byte-for-byte.

use std::io::Write;
use std::rc::Rc;

use richer_analysis::case_collection::{
    CaseCollectionLogger, CaseCollectionRepo, CaseCollectionService, QueryFilters, SelectSpec,
};
use richer_core::Clock;
use richer_strategy::JsVal;

pub struct CaseSyncEnv {
    pub clock: Rc<dyn Clock>,
    pub repo: Box<dyn CaseCollectionRepo>,
    pub stdout: String,
    pub stderr: String,
}

impl CaseSyncEnv {
    pub fn new(clock: Rc<dyn Clock>, repo: Box<dyn CaseCollectionRepo>) -> Self {
        Self {
            clock,
            repo,
            stdout: String::new(),
            stderr: String::new(),
        }
    }
}

struct CliLogger<'a> {
    stdout: &'a mut String,
    stderr: &'a mut String,
}

impl CliLogger<'_> {
    fn out_raw(&mut self, s: &str) {
        self.stdout.push_str(s);
    }
    fn out_line(&mut self, s: &str) {
        self.stdout.push_str(s);
        self.stdout.push('\n');
    }
    fn err_line(&mut self, s: &str) {
        self.stderr.push_str(s);
        self.stderr.push('\n');
    }
}

impl CaseCollectionLogger for CliLogger<'_> {
    fn info(&mut self, message: &str) {
        self.out_line(message);
    }
    fn warn(&mut self, message: &str) {
        self.err_line(message);
    }
}

/// JS `arg(name)` from `scripts/sync-case-collection.cjs`.
fn arg(argv: &[String], name: &str) -> Option<String> {
    let flag = format!("--{}", name);
    let i = argv.iter().position(|a| a == &flag)?;
    let next = argv.get(i + 1)?;
    if next.is_empty() || next.starts_with("--") {
        None
    } else {
        Some(next.clone())
    }
}

fn js_str(v: JsVal) -> String {
    v.js_to_string()
}

/// Run `case-sync` against an injected environment; returns exit code.
pub fn run_with_env(argv: &[String], env: &mut CaseSyncEnv) -> i32 {
    let CaseSyncEnv {
        clock,
        repo,
        stdout,
        stderr,
    } = env;
    let mut logger = CliLogger { stdout, stderr };
    let mut svc = CaseCollectionService::new(clock.as_ref());

    let results = run_body(argv, repo.as_mut(), &mut svc, &mut logger);
    match results {
        Ok(code) => code,
        Err(err) => {
            logger.err_line(&format!("同步失败: {}", err.message));
            1
        }
    }
}

struct CaseError {
    message: String,
}

fn run_body(
    argv: &[String],
    repo: &mut dyn CaseCollectionRepo,
    svc: &mut CaseCollectionService<'_>,
    logger: &mut CliLogger<'_>,
) -> Result<i32, CaseError> {
    if argv.iter().any(|a| a == "--list") {
        let list = svc.list(repo).map_err(|e| CaseError {
            message: e.message,
        })?;
        if list.is_empty() {
            logger.out_line("（无集合）");
            return Ok(0);
        }
        for c in &list {
            logger.out_line(&format!(
                "{}  [{}]  {} 票 / synced={} pending={} failed={} syncing={} / {} ticks",
                js_str(c.prop("name")),
                js_str(c.prop("id")),
                js_str(c.prop("tokenCount")),
                js_str(c.prop("synced")),
                js_str(c.prop("pending")),
                js_str(c.prop("failed")),
                js_str(c.prop("syncing")),
                js_str(c.prop("tickTotal")),
            ));
        }
        return Ok(0);
    }

    let collection_ref = arg(argv, "collection");
    let token_addr = arg(argv, "token");
    let collection_ref = match collection_ref {
        Some(v) => v,
        None => {
            logger.err_line(
                "用法: node scripts/sync-case-collection.cjs --collection <名或uuid> [--token 0x…] | --list",
            );
            return Ok(1);
        }
    };

    let col = match svc.resolve_collection_ref(repo, &collection_ref) {
        Some(c) => c,
        None => {
            logger.err_line(&format!(
                "集合不存在: {}（--list 查看全部）",
                collection_ref
            ));
            return Ok(1);
        }
    };
    let col_id = col.prop("id");
    let col_name = js_str(col.prop("name"));

    let mut targets: Vec<JsVal> = Vec::new();
    if let Some(tok) = &token_addr {
        let addr = tok.to_lowercase();
        let q = SelectSpec::new("case_collection_tokens", "token_address, sync_state")
            .filters(
                QueryFilters::new()
                    .eq("collection_id", col_id.clone())
                    .eq_str("token_address", &addr),
            )
            .maybe_single();
        let row = match repo.select(&q) {
            Ok(resp) => resp.rows.into_iter().next().filter(|r| r.js_truthy()),
            Err(_) => None,
        };
        match row {
            Some(r) => targets.push(r),
            None => {
                logger.err_line(&format!("成员不存在: {}", addr));
                return Ok(1);
            }
        }
    } else {
        let q = SelectSpec::new("case_collection_tokens", "token_address, sync_state").filters(
            QueryFilters::new()
                .eq("collection_id", col_id.clone())
                .in_strs("sync_state", &["pending", "failed"]),
        );
        targets = match repo.select(&q) {
            Ok(resp) => resp.rows,
            Err(_) => Vec::new(),
        };
    }

    if targets.is_empty() {
        let suffix = if token_addr.is_some() {
            " 或该票已 synced"
        } else {
            ""
        };
        logger.out_line(&format!(
            "集合「{}」无待同步成员（全部 synced{}）。",
            col_name, suffix
        ));
        return Ok(0);
    }

    logger.out_line(&format!(
        "▶ 集合「{}」待同步 {} 票（串行执行，单票护栏 20 万行）",
        col_name,
        targets.len()
    ));
    let mut failed: Vec<(String, String)> = Vec::new();
    for (idx, t) in targets.iter().enumerate() {
        let done = idx + 1;
        let addr_text = js_str(t.prop("token_address"));
        let state_text = js_str(t.prop("sync_state"));
        logger.out_raw(&format!(
            "[{}/{}] {}（{}）… ",
            done,
            targets.len(),
            addr_text,
            state_text
        ));
        match svc.sync_token(repo, logger, &col_id, &addr_text) {
            Ok(()) => logger.out_line("OK"),
            Err(err) => {
                failed.push((addr_text.clone(), err.message.clone()));
                logger.out_line(&format!("FAILED: {}", err.message));
            }
        }
    }

    let status = svc.sync_status(repo, &col_id).map_err(|e| CaseError {
        message: e.message,
    })?;
    let summary = status.prop("summary");
    logger.out_line("");
    logger.out_line(&format!(
        "汇总: total={} synced={} failed={} pending={}",
        js_str(summary.prop("total")),
        js_str(summary.prop("synced")),
        js_str(summary.prop("failed")),
        js_str(summary.prop("pending")),
    ));
    if !failed.is_empty() {
        logger.err_line("");
        logger.err_line(&format!(
            "{} 票失败（sync_error 已落库，水位保留可重跑续传）:",
            failed.len()
        ));
        for (token, error) in &failed {
            logger.err_line(&format!("  {}: {}", token, error));
        }
        return Ok(2);
    }
    Ok(0)
}

/// Production binary entry: real PostgREST `CaseCollectionRepo` (service-key
/// only; shared `richer-analysis::case_collection` service). Output/exit code
/// follow the JS script.
pub fn run_cli_subcommand(args: &[String]) -> i32 {
    let clock: Rc<dyn Clock> = Rc::new(richer_core::SystemClock);
    let store = crate::prod_gateways::ProdStore::from_env();
    let repo = Box::new(crate::prod_gateways::ProdCaseCollectionRepo::new(store));
    let mut env = CaseSyncEnv::new(clock, repo);
    let code = run_with_env(args, &mut env);
    print!("{}", env.stdout);
    eprint!("{}", env.stderr);
    let _ = std::io::stdout().flush();
    let _ = std::io::stderr().flush();
    code
}
