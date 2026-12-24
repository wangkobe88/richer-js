//! M3 analysis-tools CLI tests part 2: build-token-profiles + golden-dog-miss.
//! Zero DB / zero network (fake gateways).

use std::cell::RefCell;
use std::fs;
use std::path::PathBuf;
use std::rc::Rc;

use richer_analysis::jsutil::prop;
use richer_cli::build_token_profiles::{
    parse_args as btp_parse_args, read_resume_file, run_with_opts as btp_run,
    token_create_keyset_filter, universe_fingerprint, BuildEnv, TokenProfileGateway,
};
use richer_cli::golden_dog_miss::{
    parse_args as gd_parse_args, run_with_env as gd_run, GoldenDogEnv, GoldenDogGateway,
};
use richer_core::{Clock, FixedClock};
use richer_strategy::JsVal;
use serde_json::{json, Value};

fn jv(tag: &str, v: Value) -> JsVal {
    let holder = richer_analysis::jsutil::decode_fixture(&json!({ tag: v })).unwrap();
    prop(&holder, tag)
}

fn tmp_dir(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!(
        "richer-tools2-{}-{}-{}",
        tag,
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    fs::create_dir_all(&p).unwrap();
    p
}

fn fixed_clock(ms: f64) -> Rc<dyn Clock> {
    Rc::new(FixedClock::new(ms))
}

// ───────────────────────── build-token-profiles ─────────────────────────

#[test]
fn btp_pure_functions() {
    assert_eq!(
        token_create_keyset_filter(None),
        None
    );
    assert_eq!(
        token_create_keyset_filter(Some(&("2026-01-01T00:00:00Z".into(), "0xA".into()))),
        Some("block_time.gt.2026-01-01T00:00:00Z,and(block_time.eq.2026-01-01T00:00:00Z,token_address.gt.0xA)".into())
    );
    let toks: Vec<String> = vec!["0xa".into(), "0xb".into(), "0xc".into()];
    assert_eq!(
        universe_fingerprint(&toks, 2000),
        "# universe=3 first=0xa last=0xc chunk=2000 classifier=bsc-v3"
    );
    assert_eq!(
        universe_fingerprint(&[], 7),
        "# universe=0 first= last= chunk=7 classifier=bsc-v3"
    );

    let dir = tmp_dir("btp-resume");
    let f = dir.join("resume.txt").to_string_lossy().to_string();
    // no file → empty
    assert!(read_resume_file(&f, "fp").unwrap().is_empty());
    // fingerprint mismatch
    fs::write(&f, "# universe=1 first=a last=a chunk=2000 classifier=bsc-v3\n0\n").unwrap();
    let err = read_resume_file(&f, "other").unwrap_err();
    assert!(err.contains("续跑文件指纹不符，拒跑"));
    // valid + later comment lines ignored + blank lines ignored
    fs::write(
        &f,
        "# fp\n0\n\n# later comment\n2\n",
    )
    .unwrap();
    let done = read_resume_file(&f, "# fp").unwrap();
    assert!(done.contains(&0));
    assert!(done.contains(&2));
    assert_eq!(done.len(), 2);
    // invalid non-# line
    fs::write(&f, "# fp\nx\n").unwrap();
    assert!(read_resume_file(&f, "# fp")
        .unwrap_err()
        .contains("续跑文件格式非法（非块号行）"));
    // missing head
    fs::write(&f, "0\n").unwrap();
    assert!(read_resume_file(&f, "# fp")
        .unwrap_err()
        .contains("续跑文件缺首行指纹，拒跑"));
}

#[test]
fn btp_parse_args_errors() {
    let e = |a: &[&str]| btp_parse_args(&a.iter().map(|s| s.to_string()).collect::<Vec<_>>());
    assert_eq!(e(&[]).unwrap_err(), "须给 --experiment <experimentId> 或 --days <N>（可同时给）");
    assert_eq!(e(&["--days", "0"]).unwrap_err(), "--days 非法: 0（须为正数）");
    assert_eq!(e(&["--days", "abc"]).unwrap_err(), "--days 非法: NaN（须为正数）");
    assert_eq!(e(&["--x"]).unwrap_err(), "未知参数: --x");
    let a = e(&["--experiment", "exp1", "--days", "14", "--resume", "r.txt"]).unwrap();
    assert_eq!(a.experiment.as_deref(), Some("exp1"));
    assert_eq!(a.days, Some(14.0));
    assert_eq!(a.resume.as_deref(), Some("r.txt"));
}

struct FakeBtpGateway {
    exp_row: Option<JsVal>,
    exp_tokens_pages: Vec<Vec<JsVal>>,
    latest: Option<JsVal>,
    create_pages: Vec<Vec<JsVal>>,
    create_calls: Rc<RefCell<Vec<String>>>,
    ticks_by_token: Vec<(String, Vec<JsVal>)>,
    upserts: Rc<RefCell<Vec<Vec<JsVal>>>>,
}

impl TokenProfileGateway for FakeBtpGateway {
    fn experiment_row(&mut self, _id: &str) -> Result<Option<JsVal>, String> {
        Ok(self.exp_row.clone())
    }
    fn experiment_tokens_page(&mut self, _e: &str, offset: usize, limit: usize) -> Result<Vec<JsVal>, String> {
        let idx = offset / limit;
        Ok(self.exp_tokens_pages.get(idx).cloned().unwrap_or_default())
    }
    fn latest_tick(&mut self) -> Result<Option<JsVal>, String> {
        Ok(self.latest.clone())
    }
    fn token_create_page(
        &mut self,
        from: &str,
        to: &str,
        cursor: Option<&(String, String)>,
        _limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        self.create_calls.borrow_mut().push(format!(
            "{}~{}|{}",
            from,
            to,
            cursor.map(|(b, a)| format!("{}#{}", b, a)).unwrap_or_default()
        ));
        let idx = self.create_calls.borrow().len() - 1;
        Ok(self.create_pages.get(idx).cloned().unwrap_or_default())
    }
    fn ticks_page(&mut self, batch: &[String], offset: usize, limit: usize) -> Result<Vec<JsVal>, String> {
        let mut out = Vec::new();
        for t in batch {
            if let Some((tok, rows)) = self.ticks_by_token.iter().find(|(k, _)| k == t) {
                let _ = tok;
                if offset < rows.len() {
                    let end = (offset + limit).min(rows.len());
                    out.extend(rows[offset..end].iter().cloned());
                }
            }
        }
        Ok(out)
    }
    fn upsert_token_profiles(&mut self, batch: &[JsVal]) -> Result<(), String> {
        self.upserts.borrow_mut().push(batch.to_vec());
        Ok(())
    }
}

fn slim_db_tick(i: usize, token: &str) -> JsVal {
    let ts = 1767225600000.0 + (i as f64) * 1000.0;
    let iso = richer_analysis::jstime::to_iso_string(ts).unwrap();
    jv(
        "t",
        json!({
            "token_address": token,
            "trader_address": format!("0xW{}", i % 3),
            "trade_type": if i % 2 == 0 { "buy" } else { "sell" },
            "block_time": iso,
            "block_number": 100 + i,
            "log_index": i % 3,
            "bnb_amount": 0.02,
            "price_bnb": 1.0 + (i as f64) * 0.05,
            "price_usd": 1.0,
            "price_outlier": false,
        }),
    )
}

#[test]
fn btp_experiment_run_protocol_and_rows() {
    let tok_a = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_string();
    let tok_b = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".to_string();
    let exp_tokens = vec![
        jv("x", json!({"token_address": tok_a, "raw_api_data": {"totalSupply": 1000}, "created_at": "2026-01-01T00:00:00Z"})),
        jv("x", json!({"token_address": tok_b, "raw_api_data": null, "created_at": "2026-01-01T00:00:01Z"})),
    ];
    let ticks: Vec<JsVal> = (0..12).map(|i| slim_db_tick(i, &tok_a)).collect();
    // deliberately shuffled row order to exercise chain-order sort
    let mut shuffled = ticks.clone();
    shuffled.reverse();
    let upserts = Rc::new(RefCell::new(Vec::new()));
    let gw = FakeBtpGateway {
        exp_row: Some(jv("x", json!({"id": "exp-12345678", "config": {"backtest": {"sourceExperimentId": "src-99999999"}}}))),
        exp_tokens_pages: vec![exp_tokens],
        latest: None,
        create_pages: vec![],
        create_calls: Rc::new(RefCell::new(Vec::new())),
        ticks_by_token: vec![(tok_a.clone(), shuffled)],
        upserts: upserts.clone(),
    };
    let mut env = BuildEnv {
        clock: fixed_clock(1_767_225_600_000.0),
        gateway: Box::new(gw),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code = btp_run(
        &["--experiment".into(), "exp-12345678".into()],
        Some(2000),
        &mut env,
    );
    assert_eq!(code, 0, "stderr={:?} logs={:?}", env.stderr, env.logs);
    assert_eq!(env.logs[0], "实验 exp-1234 → 代币源实验 src-9999");
    assert_eq!(env.logs[1], "--experiment token 2");
    assert_eq!(env.logs[2], "token 全集 2");
    assert!(env.logs[3].starts_with("[进度] 块 1/1（累计 token 2/2）ticks 12 已写 2（0s）"));
    assert_eq!(env.logs[4], "ticks 12 / 1 token（0ms）");
    assert_eq!(env.logs[5], "写入 token_profiles 2 行（source=offline, bsc-v3）");
    assert_eq!(env.logs[6], "── 分类分布 ──");
    // distribution has 2 entries summing to 2
    assert_eq!(env.logs.len(), 9);
    let up = upserts.borrow();
    assert_eq!(up.len(), 1);
    let rows = &up[0];
    assert_eq!(rows.len(), 2);
    let r_a = &rows[0];
    assert_eq!(prop(r_a, "token_address").js_to_string(), tok_a);
    assert_eq!(prop(r_a, "classifier_version").js_to_string(), "bsc-v3");
    let prof = prop(r_a, "profile");
    assert_eq!(prop(&prof, "version").js_to_string(), "1");
    let cs = prop(&prof, "config_snapshot");
    assert_eq!(prop(&cs, "qualityMarketCapThreshold").js_to_string(), "8000");
    let r_b = &rows[1];
    assert_eq!(prop(r_b, "category").js_to_string(), "low_activity");
    let prof_b = prop(r_b, "profile");
    assert_eq!(prop(&prof_b, "reason").js_to_string(), "low_activity: 无 ticks");
    assert!(matches!(prop(&prof_b, "config_snapshot"), JsVal::Undefined));
    assert_eq!(prop(&prof_b, "class_info"), JsVal::Null);
}

#[test]
fn btp_days_slices_keyset_and_supply() {
    // days=2 window; first slice returns 1000 rows? keep small: simulate full page then empty.
    let t0 = 1767225600000.0; // 2026-01-01T00:00:00Z
    let latest = jv("x", json!({"id": 10, "block_time": "2026-01-02T00:00:00.000Z"}));
    let row1 = jv("x", json!({"token_address": "0xa1", "platform": "flap", "payload": {}, "block_time": "2026-01-01T00:00:00.000Z"}));
    let row2 = jv("x", json!({"token_address": "0xa2", "platform": "fourmeme", "payload": {"totalSupply": 500}, "block_time": "2026-01-01T00:00:00.000Z"}));
    let calls = Rc::new(RefCell::new(Vec::new()));
    let upserts = Rc::new(RefCell::new(Vec::new()));
    let gw = FakeBtpGateway {
        exp_row: None,
        exp_tokens_pages: vec![],
        latest: Some(latest),
        create_pages: vec![vec![row1, row2]],
        create_calls: calls.clone(),
        ticks_by_token: vec![],
        upserts: upserts.clone(),
    };
    let mut env = BuildEnv {
        clock: fixed_clock(t0 + 86_400_000.0),
        gateway: Box::new(gw),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code = btp_run(&["--days".into(), "1".into()], Some(2000), &mut env);
    assert_eq!(code, 0, "stderr={:?}", env.stderr);
    assert_eq!(env.logs[0], "--days 1：自最新 ticks 2026-01-02T00:00:00.000Z 回溯至 2026-01-01T00:00:00.000Z，新建 token 2");
    assert_eq!(env.logs[1], "token 全集 2");
    assert_eq!(env.logs[2], "[进度] 块 1/1（累计 token 2/2）ticks 0 已写 2（0s）");
    assert_eq!(env.logs[3], "ticks 0 / 0 token（0ms）");
    assert_eq!(env.logs[4], "写入 token_profiles 2 行（source=offline, bsc-v3）");
    // one slice, one page call with null cursor
    let c = calls.borrow();
    assert_eq!(c.len(), 1);
    assert!(c[0].starts_with("2026-01-01T00:00:00.000Z~2026-01-02T00:00:00.001Z|"));
    // both tokens have no ticks → low_activity 2
    assert_eq!(env.logs[5], "── 分类分布 ──");
    assert_eq!(env.logs[6], "  low_activity        2");
}

#[test]
fn btp_resume_skip_and_mismatch() {
    let dir = tmp_dir("btp-run-resume");
    let resume = dir.join("r.txt").to_string_lossy().to_string();
    let tok = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_string();
    let exp_tokens = vec![jv("x", json!({"token_address": tok, "raw_api_data": {"totalSupply": 100}, "created_at": "2026-01-01T00:00:00Z"}))];
    let fp = format!("# universe=1 first={} last={} chunk=2000 classifier=bsc-v3", tok, tok);
    fs::write(&resume, format!("{}\n0\n", fp)).unwrap();
    let upserts = Rc::new(RefCell::new(Vec::new()));
    let gw = FakeBtpGateway {
        exp_row: Some(jv("x", json!({"id": "exp", "config": {}}))),
        exp_tokens_pages: vec![exp_tokens.clone()],
        latest: None,
        create_pages: vec![],
        create_calls: Rc::new(RefCell::new(Vec::new())),
        ticks_by_token: vec![],
        upserts: upserts.clone(),
    };
    let mut env = BuildEnv {
        clock: fixed_clock(1_767_225_600_000.0),
        gateway: Box::new(gw),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code = btp_run(
        &["--experiment".into(), "exp".into(), "--resume".into(), resume.clone()],
        Some(2000),
        &mut env,
    );
    assert_eq!(code, 0, "stderr={:?}", env.stderr);
    assert!(env.logs.iter().any(|l| l.contains("已完成 1 块，跳过")));
    assert!(upserts.borrow().is_empty());
    assert!(env.logs.iter().any(|l| l == "写入 token_profiles 0 行（source=offline, bsc-v3）"));

    // Mismatch fingerprint → FATAL exit1
    let resume2 = dir.join("r2.txt").to_string_lossy().to_string();
    fs::write(&resume2, "# old\n0\n").unwrap();
    let gw2 = FakeBtpGateway {
        exp_row: Some(jv("x", json!({"id": "exp", "config": {}}))),
        exp_tokens_pages: vec![exp_tokens],
        latest: None,
        create_pages: vec![],
        create_calls: Rc::new(RefCell::new(Vec::new())),
        ticks_by_token: vec![],
        upserts: Rc::new(RefCell::new(Vec::new())),
    };
    let mut env2 = BuildEnv {
        clock: fixed_clock(1_767_225_600_000.0),
        gateway: Box::new(gw2),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code2 = btp_run(
        &["--experiment".into(), "exp".into(), "--resume".into(), resume2],
        Some(2000),
        &mut env2,
    );
    assert_eq!(code2, 1);
    assert!(env2.stderr[0].starts_with("FATAL 续跑文件指纹不符，拒跑"));
}

// ───────────────────────── golden-dog-miss ─────────────────────────

struct FakeGdGateway {
    exp_row: Option<JsVal>,
    tokens: Vec<JsVal>,
    window_creates: Vec<JsVal>,
    profiles: Vec<JsVal>,
    creates: Vec<JsVal>,
    graduations: Vec<JsVal>,
    pack: Option<JsVal>,
    signals: Vec<JsVal>,
    ticks: Vec<JsVal>,
    batch_sizes: Rc<RefCell<Vec<usize>>>,
}

impl GoldenDogGateway for FakeGdGateway {
    fn experiment_row(&mut self, _e: &str) -> Result<Option<JsVal>, String> {
        Ok(self.exp_row.clone())
    }
    fn experiment_tokens_page(&mut self, _e: &str, offset: usize, limit: usize) -> Result<Vec<JsVal>, String> {
        if offset >= self.tokens.len() {
            return Ok(vec![]);
        }
        let end = (offset + limit).min(self.tokens.len());
        Ok(self.tokens[offset..end].to_vec())
    }
    fn window_token_creates_page(&mut self, _s: &str, _e: &str, offset: usize, limit: usize) -> Result<Vec<JsVal>, String> {
        if offset >= self.window_creates.len() {
            return Ok(vec![]);
        }
        let end = (offset + limit).min(self.window_creates.len());
        Ok(self.window_creates[offset..end].to_vec())
    }
    fn token_profiles_batch(&mut self, tokens: &[String]) -> Result<Vec<JsVal>, String> {
        self.batch_sizes.borrow_mut().push(tokens.len());
        Ok(self
            .profiles
            .iter()
            .filter(|p| tokens.contains(&prop(p, "token_address").js_to_string()))
            .cloned()
            .collect())
    }
    fn token_creates_batch(&mut self, tokens: &[String], offset: usize, limit: usize) -> Result<Vec<JsVal>, String> {
        if offset > 0 {
            return Ok(vec![]);
        }
        let _ = limit;
        Ok(self
            .creates
            .iter()
            .filter(|p| tokens.contains(&prop(p, "token_address").js_to_string()))
            .cloned()
            .collect())
    }
    fn graduations_batch(&mut self, tokens: &[String], offset: usize, limit: usize) -> Result<Vec<JsVal>, String> {
        if offset > 0 {
            return Ok(vec![]);
        }
        let _ = limit;
        Ok(self
            .graduations
            .iter()
            .filter(|p| tokens.contains(&prop(p, "token_address").js_to_string()))
            .cloned()
            .collect())
    }
    fn strategy_library_get(&mut self, _key: &str) -> Result<Option<JsVal>, String> {
        Ok(self.pack.clone())
    }
    fn signals_page(&mut self, _e: &str, offset: usize, limit: usize) -> Result<Vec<JsVal>, String> {
        if offset >= self.signals.len() {
            return Ok(vec![]);
        }
        let end = (offset + limit).min(self.signals.len());
        Ok(self.signals[offset..end].to_vec())
    }
    fn ticks_page(&mut self, _token: &str, offset: usize, limit: usize) -> Result<Vec<JsVal>, String> {
        if offset >= self.ticks.len() {
            return Ok(vec![]);
        }
        let end = (offset + limit).min(self.ticks.len());
        Ok(self.ticks[offset..end].to_vec())
    }
}

fn gd_env(root: PathBuf, gw: FakeGdGateway) -> GoldenDogEnv {
    GoldenDogEnv {
        root,
        clock: fixed_clock(1_767_225_600_000.0),
        gateway: Box::new(gw),
        logs: Vec::new(),
        stderr: Vec::new(),
    }
}

#[test]
fn gd_arg_parse_contract() {
    assert_eq!(gd_parse_args(&[]).unwrap_err(), "usage");
    assert_eq!(gd_parse_args(&["--exp".into()]).unwrap_err(), "usage");
    assert_eq!(
        gd_parse_args(&["--window".into(), "2026-01-01".into()]).unwrap_err(),
        "usage"
    );
    assert_eq!(
        gd_parse_args(&["--exp".into(), "e".into(), "--window".into(), "a".into(), "b".into()])
            .unwrap_err(),
        "__mutex__"
    );
    let a = gd_parse_args(&[
        "--exp".into(),
        "exp1".into(),
        "--min-gain".into(),
        "300".into(),
        "--only".into(),
        "0xAA".into(),
        "--deep".into(),
        "--dry".into(),
    ])
    .unwrap();
    assert_eq!(a.exp.as_deref(), Some("exp1"));
    assert_eq!(a.min_gain, 300.0);
    assert_eq!(a.only.as_deref(), Some("0xaa"));
    assert!(a.deep && a.dry);
    assert_eq!(a.pack, "trading-standard-v1");
    assert_eq!(a.exclude, vec!["wash", "high_mcap_wash", "pump_dump"]);
    // N8: empty strings are falsy like JS `argVal(k) || default`
    assert_eq!(
        gd_parse_args(&["--exp".into(), "".into()]).unwrap_err(),
        "usage"
    );
    assert_eq!(
        gd_parse_args(&["--window".into(), "".into(), "".into()]).unwrap_err(),
        "usage"
    );
    let b = gd_parse_args(&[
        "--exp".into(),
        "e".into(),
        "--pack".into(),
        "".into(),
        "--exclude-cat".into(),
        "".into(),
        "--min-gain".into(),
        "".into(),
    ])
    .unwrap();
    assert_eq!(b.pack, "trading-standard-v1");
    assert_eq!(b.exclude, vec!["wash", "high_mcap_wash", "pump_dump"]);
    assert_eq!(b.min_gain, 500.0);
}

fn gd_fixture_gateway() -> FakeGdGateway {
    let tok_a = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    let tok_b = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    let tok_c = "0xcccccccccccccccccccccccccccccccccccccccc";
    FakeGdGateway {
        exp_row: Some(jv("x", json!({
            "config": {"strategyId": "pack-uuid"},
            "status": "stopped", "stopped_at": "2026-01-02T00:00:00Z", "experiment_name": "exp"
        }))),
        tokens: vec![
            jv("x", json!({"token_address": tok_a, "token_symbol": "AAA", "platform": "fourmeme", "status": "sold", "discovered_at": "2026-01-01T00:00:00Z"})),
            jv("x", json!({"token_address": tok_b, "token_symbol": "BBB", "platform": "flap", "status": "discovered", "discovered_at": "2026-01-01T00:00:00Z"})),
            jv("x", json!({"token_address": tok_c, "token_symbol": "CCC", "platform": "fourmeme", "status": "discovered", "discovered_at": "2026-01-01T01:00:00Z"})),
        ],
        window_creates: vec![],
        profiles: vec![
            jv("x", json!({"token_address": tok_a, "category": "quality", "peak_mcap_usd": 9000, "max_change_percent": 900, "final_change_percent": 800, "classifier_version": "bsc-v3"})),
            jv("x", json!({"token_address": tok_b, "category": "wash", "peak_mcap_usd": 9000, "max_change_percent": 2000, "final_change_percent": 1, "classifier_version": "bsc-v3"})),
            jv("x", json!({"token_address": tok_c, "category": "quality", "peak_mcap_usd": 9000, "max_change_percent": 800, "final_change_percent": 700, "classifier_version": "bsc-v3"})),
        ],
        creates: vec![
            jv("x", json!({"token_address": tok_a, "platform": "fourmeme", "block_time": "2026-01-01T00:00:00Z", "payload": {"blockNumber": 100, "symbol": "AAA", "totalSupply": 1000}})),
            jv("x", json!({"token_address": tok_c, "platform": "fourmeme", "block_time": "2026-01-01T01:00:00Z", "payload": {"blockNumber": 500, "symbol": "CCC", "totalSupply": 1000}})),
        ],
        graduations: vec![
            jv("x", json!({"token_address": tok_a, "block_time": "2026-01-01T00:00:01Z", "payload": {"blockNumber": 102}})),
        ],
        pack: Some(jv("x", json!({
            "id": "pack-uuid", "name": "trading-standard-v1", "version": 7,
            "definition": {
                "modules": {"cheatCheck": "v2", "buyPointCheck": "v2"},
                "buyLegs": [
                    {"id": "P26", "priority": 26, "condition": "tradeCount >= 1", "pointType": "market_maker_regular_pit"},
                    {"id": "P27", "priority": 27, "condition": "tradeCount >= 2", "pointType": "high_hold_retail"}
                ],
                "sellLegs": []
            }
        }))),
        signals: vec![],
        ticks: vec![],
        batch_sizes: Rc::new(RefCell::new(Vec::new())),
    }
}

#[test]
fn gd_exp_dry_buckets_and_fast_graduation() {
    let root = tmp_dir("gd-exp");
    let gw = gd_fixture_gateway();
    let mut env = gd_env(root.clone(), gw);
    let code = gd_run(&["--exp".into(), "exp-12345678".into(), "--dry".into()], &mut env);
    assert_eq!(code, 0, "stderr={:?} logs={:?}", env.stderr, env.logs);
    assert_eq!(
        env.logs[0],
        "== 宇宙 == exp 实验 exp-1234；token 数=3（去重 3）"
    );
    let gold_line = "== 金狗 == 涨幅 ≥ 500% 且 分类在场 ∉ {wash,high_mcap_wash,pump_dump} 且 非快出内盘(<4块)：1 只（快出内盘剔除 1 只）";
    // JS run.mjs prints the golden-dog banner exactly once (B1).
    assert_eq!(env.logs.iter().filter(|l| *l == gold_line).count(), 1);
    assert_eq!(env.logs[1], gold_line);
    assert_eq!(
        env.logs[2],
        "   0xcccccccccccccccccccccccccccccccccccccccc  CCC        800%  quality [discovered]"
    );
    assert!(env.logs.iter().any(|l| l.contains("[剔除·快出内盘 2块]")));
    assert!(env.logs.iter().any(|l| l.contains("== 分桶汇总 ==")));
    assert!(env.logs.iter().any(|l| l.contains("D·D3_OR_D4: 1")));
    // dry: output dir mentioned, no data dir created
    assert!(env.logs.last().unwrap().contains("D4") || env.logs.iter().any(|l| l.contains("[dry-run] 未写文件")));
    let data_dir = root.join("scripts/golden-dog-miss/data");
    assert!(!data_dir.exists());
}

#[test]
fn gd_window_list_dry_and_deep_d4() {
    let root = tmp_dir("gd-win");
    let tok_c = "0xcccccccccccccccccccccccccccccccccccccccc";
    let mut gw = gd_fixture_gateway();
    gw.window_creates = vec![jv("x", json!({"token_address": tok_c, "block_time": "2026-01-01T01:00:00Z", "platform": "fourmeme"}))];
    gw.signals = vec![];
    // 12 ticks for deep replay
    gw.ticks = (0..12)
        .map(|i| {
            let iso = richer_analysis::jstime::to_iso_string(1767225600000.0 + (i as f64) * 500.0).unwrap();
            jv("x", json!({
                "token_address": tok_c, "trade_type": if i % 2 == 0 {"buy"} else {"sell"},
                "trader_address": format!("0xW{}", i % 3), "sender_address": null,
                "price_bnb": 1.0 + (i as f64)*0.02, "bnb_amount": 0.02, "token_amount": 100.0,
                "block_number": 100 + i, "block_time": iso, "tx_hash": format!("0x{:064x}", i+1),
                "log_index": 0, "price_outlier": false, "platform": "fourmeme"
            }))
        })
        .collect();
    // --list --dry: no writes
    let mut env = gd_env(root.clone(), gd_fixture_gateway_window_only(tok_c));
    let code = gd_run(
        &["--window".into(), "2026-01-01T00:00:00Z".into(), "2026-01-02T00:00:00Z".into(), "--list".into(), "--dry".into()],
        &mut env,
    );
    assert_eq!(code, 0, "stderr={:?}", env.stderr);
    assert!(env.logs.iter().any(|l| l == "[--list] 仅圈金狗，不做归因"));
    assert!(!root.join("scripts/golden-dog-miss/data").exists());

    // --deep --dry: D4 theory hit via mine-ladder (tradeCount>=1)
    let mut env2 = gd_env(root.clone(), gw);
    let code2 = gd_run(
        &[
            "--window".into(),
            "2026-01-01T00:00:00Z".into(),
            "2026-01-02T00:00:00Z".into(),
            "--pack".into(),
            "trading-standard-v1".into(),
            "--deep".into(),
            "--dry".into(),
        ],
        &mut env2,
    );
    assert_eq!(code2, 0, "stderr={:?} logs={:?}", env2.stderr, env2.logs);
    assert!(
        env2.logs.iter().any(|l| l.contains("D·D4: 1")),
        "logs={:?}",
        env2.logs
    );
    assert!(env2.logs.iter().any(|l| l.contains("== 理论命中但未买（D4，重点 review） == 1 只")));
}

fn gd_fixture_gateway_window_only(tok_c: &str) -> FakeGdGateway {
    let mut gw = gd_fixture_gateway();
    gw.window_creates = vec![jv("x", json!({"token_address": tok_c, "block_time": "2026-01-01T01:00:00Z", "platform": "fourmeme"}))];
    gw
}
