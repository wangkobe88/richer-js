//! `richer-analysis::case_collection` unit tests (M3-T9): A–J key semantics +
//! incident anti-examples (B11 quirks) with an in-memory fake repo (zero DB,
//! zero network, injected fixed clock).

use richer_analysis::case_collection::fake::{FakeCaseRepo, RepoCall};
use richer_analysis::case_collection::{
    is_uuid, js_slice_utf16, normalize_tag, normalize_tags, normalize_token_address, validate_collection_input,
    CaseCollectionService, Filter, SelectMode,
    LIST_TOKENS_LIMIT, SYNC_EVENT_LIMIT, SYNC_LEASE_MS, SYNC_MAX_ROWS_PER_RUN, SYNC_TICK_PAGE,
};
use richer_analysis::jsutil::prop;
use richer_analysis::jstime::to_iso_string;
use richer_core::FixedClock;
use richer_strategy::JsVal;

const NOW_MS: f64 = 1767225600000.0; // 2026-01-01T00:00:00.000Z
const COL: &str = "c1";
const ADDR: &str = "0x0000000000000000000000000000000000000001";
const ADDR2: &str = "0x0000000000000000000000000000000000000002";
const ADDR3: &str = "0x0000000000000000000000000000000000000003";

fn s(v: &str) -> JsVal {
    JsVal::str(v)
}
fn n(v: f64) -> JsVal {
    JsVal::Number(v)
}
fn null() -> JsVal {
    JsVal::Null
}
fn obj(entries: Vec<(&str, JsVal)>) -> JsVal {
    JsVal::object_pairs(entries)
}

fn make_member(col: &str, addr: &str, platform: &str, state: &str) -> JsVal {
    obj(vec![
        ("id", s("m1")),
        ("collection_id", s(col)),
        ("token_address", s(addr)),
        ("platform", s(platform)),
        ("note", s("")),
        ("token_meta", obj(vec![])),
        ("sync_state", s(state)),
        ("sync_error", null()),
        ("sync_started_at", null()),
        ("tick_count", n(0.0)),
        ("event_count", n(0.0)),
        ("tick_watermark_id", n(0.0)),
        ("event_watermark_id", n(0.0)),
        ("last_synced_at", null()),
        ("added_at", s("2026-01-01T00:00:00.000Z")),
    ])
}

fn tick_row(id: f64, token: &str, platform: &str, tx: &str, li: f64) -> JsVal {
    obj(vec![
        ("id", n(id)),
        ("token_address", s(token)),
        ("platform", s(platform)),
        ("tx_hash", s(tx)),
        ("log_index", n(li)),
        ("trade_type", s("buy")),
        ("trader_address", s("0xr")),
        ("sender_address", s("0xs")),
        ("price_bnb", s("0.001")),
        ("price_usd", s("0.7")),
        ("bnb_amount", s("0.1")),
        ("token_amount", s("100")),
        ("price_outlier", JsVal::Bool(false)),
        ("block_number", n(100.0 + id)),
        ("block_time", s("2026-01-01T00:00:00.000Z")),
        ("received_at", s("2026-01-01T00:00:00.000Z")),
        ("quote_token", null()),
    ])
}

fn event_row(id: f64, token: &str, kind: &str) -> JsVal {
    obj(vec![
        ("id", n(id)),
        ("token_address", s(token)),
        ("platform", s("fourmeme")),
        ("kind", s(kind)),
        ("payload", obj(vec![("symbol", s("T"))])),
        ("block_time", s("2026-01-01T00:00:00.000Z")),
    ])
}

fn find_row(repo: &FakeCaseRepo, table: &str, addr: &str) -> JsVal {
    repo.table(table)
        .iter()
        .find(|r| prop(r, "token_address").js_to_string() == addr)
        .cloned()
        .unwrap_or_else(|| panic!("row {table}/{addr} not found"))
}

fn member_fields(repo: &FakeCaseRepo, addr: &str) -> (String, String, f64, f64, f64, f64) {
    let r = find_row(repo, "case_collection_tokens", addr);
    (
        prop(&r, "sync_state").js_to_string(),
        prop(&r, "sync_error").js_to_string(),
        prop(&r, "tick_watermark_id").js_to_number(),
        prop(&r, "event_watermark_id").js_to_number(),
        prop(&r, "tick_count").js_to_number(),
        prop(&r, "event_count").js_to_number(),
    )
}

fn select_specs(repo: &FakeCaseRepo, table: &str) -> Vec<richer_analysis::case_collection::SelectSpec> {
    repo.calls
        .iter()
        .filter_map(|c| match c {
            RepoCall::Select(sp) if sp.table == table => Some(sp.clone()),
            _ => None,
        })
        .collect()
}

#[test]
fn a_validators_and_constants() {
    assert_eq!(
        normalize_token_address(Some(&s("  0xABCDEF0000000000000000000000000000001234  "))).unwrap(),
        "0xabcdef0000000000000000000000000000001234"
    );
    let e = normalize_token_address(Some(&s("0x123"))).unwrap_err();
    assert_eq!(e.status, Some(400));
    assert_eq!(e.message, "tokenAddress 形状非法（须 0x + 40 位 hex）: 0x123");
    let (name, desc) = validate_collection_input(Some(&s("  x  ")), Some(&s(" y "))).unwrap();
    assert_eq!((name.as_str(), desc.as_str()), ("x", "y"));
    assert_eq!(
        validate_collection_input(Some(&s("  ")), None).unwrap_err().message,
        "name 必填（非空字符串）"
    );
    assert_eq!(normalize_tag(Some(&s("  tag  "))).unwrap(), "tag");
    assert_eq!(
        normalize_tags(Some(&s(" a, b ,a"))).unwrap(),
        vec!["a".to_string(), "b".to_string()]
    );
    assert_eq!(normalize_tags(None).unwrap(), Vec::<String>::new());
    assert!(is_uuid("11111111-1111-1111-1111-111111111111"));
    assert!(is_uuid("ABCdef11-1111-1111-1111-111111111111"));
    assert!(!is_uuid("not-a-uuid"));
    assert_eq!(SYNC_TICK_PAGE, 500);
    assert_eq!(SYNC_EVENT_LIMIT, 1000);
    assert_eq!(SYNC_MAX_ROWS_PER_RUN, 200000.0);
    assert_eq!(LIST_TOKENS_LIMIT, 10000);
}

#[test]
fn d_event_step_reconcile_and_over_limit() {
    let clock = FixedClock::new(NOW_MS);
    // Reconcile mismatch: 2 rows vs count 3.
    let mut repo = FakeCaseRepo::new();
    repo.tables.insert(
        "case_collection_tokens".into(),
        vec![make_member(COL, ADDR, "fourmeme", "pending")],
    );
    repo.set_select_response(
        "wss_events:select",
        vec![event_row(1.0, ADDR, "token_create"), event_row(2.0, ADDR, "graduation")],
        Some(3),
    );
    let mut svc = CaseCollectionService::new(&clock);
    let mut log = richer_analysis::case_collection::CaptureCaseCollectionLogger::new();
    let err = svc.sync_token(&mut repo, &mut log, &s(COL), ADDR).unwrap_err();
    assert_eq!(err.message, "事件步对账失配（无序页 2 ≠ count 3）");
    let (state, sync_error, _, _, _, _) = member_fields(&repo, ADDR);
    assert_eq!(state, "failed");
    assert_eq!(sync_error, "事件步对账失配（无序页 2 ≠ count 3）");
    assert!(repo.table("case_events").is_empty());
    // Query shape: unordered + count exact + limit 1000 + gt watermark.
    let q = select_specs(&repo, "wss_events").pop().unwrap();
    assert_eq!(q.columns, "id, kind, platform, payload, block_time");
    assert!(q.count_exact && !q.head);
    assert_eq!(q.limit, Some(1000));
    assert!(q.order.is_none());
    assert_eq!(
        q.filters.ops,
        vec![
            Filter::Eq("token_address".into(), s(ADDR)),
            Filter::In(
                "kind".into(),
                vec![s("token_create"), s("graduation"), s("token_quote_set")]
            ),
            Filter::Gt("id".into(), n(0.0)),
        ]
    );

    // count null + non-empty rows → mismatch with literal "null".
    let mut repo2 = FakeCaseRepo::new();
    repo2.tables.insert(
        "case_collection_tokens".into(),
        vec![make_member(COL, ADDR, "fourmeme", "pending")],
    );
    repo2.set_select_response("wss_events:select", vec![event_row(1.0, ADDR, "token_create")], None);
    let mut svc2 = CaseCollectionService::new(&clock);
    let mut log2 = richer_analysis::case_collection::CaptureCaseCollectionLogger::new();
    let err2 = svc2.sync_token(&mut repo2, &mut log2, &s(COL), ADDR).unwrap_err();
    assert_eq!(err2.message, "事件步对账失配（无序页 1 ≠ count null）");

    // Over limit: count 1001 → fail-loud before any insert.
    let mut repo3 = FakeCaseRepo::new();
    repo3.tables.insert(
        "case_collection_tokens".into(),
        vec![make_member(COL, ADDR, "fourmeme", "pending")],
    );
    repo3.set_select_response("wss_events:select", vec![], Some(1001));
    let mut svc3 = CaseCollectionService::new(&clock);
    let mut log3 = richer_analysis::case_collection::CaptureCaseCollectionLogger::new();
    let err3 = svc3.sync_token(&mut repo3, &mut log3, &s(COL), ADDR).unwrap_err();
    assert_eq!(
        err3.message,
        "事件行 1001 超上限 1000（数据形状异常，宁拒不漏）"
    );
    assert!(repo3
        .calls
        .iter()
        .all(|c| !matches!(c, RepoCall::Insert(sp) if sp.table == "case_events")));
}

#[test]
fn b11_event_crash_window_duplicate_insert_quirk() {
    let clock = FixedClock::new(NOW_MS);
    let mut repo = FakeCaseRepo::new();
    let mut member = make_member(COL, ADDR, "fourmeme", "pending");
    richer_analysis::jsutil::obj_set(&mut member, "event_watermark_id", n(0.0));
    repo.tables.insert("case_collection_tokens".into(), vec![member]);
    repo.tables.insert(
        "wss_events".into(),
        vec![
            event_row(5.0, ADDR, "token_create"),
            event_row(6.0, ADDR, "graduation"),
            event_row(7.0, ADDR, "heartbeat"), // not one of the 3 kinds
        ],
    );
    // Crash window: event rows were inserted previously but watermark update
    // never happened (event_watermark_id still 0).
    repo.tables.insert(
        "case_events".into(),
        vec![obj(vec![
            ("source_event_id", n(5.0)),
            ("collection_id", s(COL)),
            ("token_address", s(ADDR)),
            ("kind", s("token_create")),
            ("platform", s("fourmeme")),
            ("payload", obj(vec![("symbol", s("T"))])),
            ("block_time", s("2026-01-01T00:00:00.000Z")),
        ])],
    );
    let mut svc = CaseCollectionService::new(&clock);
    let mut log = richer_analysis::case_collection::CaptureCaseCollectionLogger::new();
    svc.sync_token(&mut repo, &mut log, &s(COL), ADDR).unwrap();

    // Plain insert (NOT upsert) re-inserts source_event_id=5 → duplicate rows.
    let events = repo.table("case_events");
    assert_eq!(events.len(), 3);
    let dup_count = events
        .iter()
        .filter(|r| prop(r, "source_event_id").js_to_number() == 5.0)
        .count();
    assert_eq!(dup_count, 2, "crash-window retry duplicates event rows (B11 quirk)");
    assert!(repo.calls.iter().all(|c| !matches!(c, RepoCall::Upsert(u) if u.table == "case_events")));
    let event_inserts: Vec<_> = repo
        .calls
        .iter()
        .filter_map(|c| match c {
            RepoCall::Insert(sp) if sp.table == "case_events" => Some(sp),
            _ => None,
        })
        .collect();
    assert_eq!(event_inserts.len(), 1);
    assert_eq!(event_inserts[0].rows.len(), 2);
    assert!(!event_inserts[0].object_body, "case_events insert passes an array");

    let (state, _, _, ev_wm, _, ev_count) = member_fields(&repo, ADDR);
    assert_eq!(state, "synced");
    assert_eq!(ev_wm, 6.0);
    assert_eq!(ev_count, 3.0, "event_count reconcile counts duplicate rows");

    // Watermark now advanced: rerun inserts nothing.
    svc.sync_token(&mut repo, &mut log, &s(COL), ADDR).unwrap();
    assert_eq!(repo.table("case_events").len(), 3);
    assert_eq!(
        repo.calls
            .iter()
            .filter(|c| matches!(c, RepoCall::Insert(sp) if sp.table == "case_events"))
            .count(),
        1
    );
}

#[test]
fn e_ticks_keyset_multi_page_dual_watermark_idempotent() {
    let clock = FixedClock::new(NOW_MS);
    let mut repo = FakeCaseRepo::new();
    repo.tables.insert(
        "case_collection_tokens".into(),
        vec![make_member(COL, ADDR, "fourmeme", "pending")],
    );
    let mut ticks: Vec<JsVal> = (1..=1200)
        .map(|i| tick_row(i as f64, ADDR, "fourmeme", &format!("0xtx{i}"), i as f64))
        .collect();
    // Different platform / different token must be filtered out (single-value eq).
    ticks.push(tick_row(9001.0, ADDR, "flap", "0xotherplatform", 1.0));
    ticks.push(tick_row(9002.0, ADDR2, "fourmeme", "0xothertoken", 1.0));
    repo.tables.insert("wss_price_ticks".into(), ticks);

    let mut svc = CaseCollectionService::new(&clock);
    let mut log = richer_analysis::case_collection::CaptureCaseCollectionLogger::new();
    svc.sync_token(&mut repo, &mut log, &s(COL), ADDR).unwrap();

    assert_eq!(repo.table("case_ticks").len(), 1200);
    let (state, _, tick_wm, _, tick_count, _) = member_fields(&repo, ADDR);
    assert_eq!(state, "synced");
    assert_eq!(tick_wm, 1200.0);
    assert_eq!(tick_count, 1200.0);

    // Query shape: eq token_address, eq platform (single-value), gt id, order id asc, limit 500.
    let qs = select_specs(&repo, "wss_price_ticks");
    assert_eq!(qs.len(), 3);
    for q in &qs {
        assert_eq!(q.limit, Some(500));
        assert_eq!(q.order, Some(("id".to_string(), true)));
        assert!(!q.count_exact);
        assert_eq!(q.filters.ops.len(), 3);
        assert_eq!(q.filters.ops[0], Filter::Eq("token_address".into(), s(ADDR)));
        assert_eq!(q.filters.ops[1], Filter::Eq("platform".into(), s("fourmeme")));
        assert!(matches!(q.filters.ops[2], Filter::Gt(_, _)));
        assert!(q
            .filters
            .ops
            .iter()
            .all(|f| !matches!(f, Filter::In(c, _) if c == "platform")));
    }
    assert_eq!(qs[0].filters.ops[2], Filter::Gt("id".into(), n(0.0)));
    assert_eq!(qs[1].filters.ops[2], Filter::Gt("id".into(), n(500.0)));
    assert_eq!(qs[2].filters.ops[2], Filter::Gt("id".into(), n(1000.0)));
    assert_eq!(
        qs[0].columns,
        "id, token_address, tx_hash, log_index, trade_type, trader_address, sender_address, price_bnb, price_usd, bnb_amount, token_amount, price_outlier, block_number, block_time, received_at, platform, quote_token"
    );

    // Per-batch watermark updates 500 → 1000 → 1200.
    let wm_updates: Vec<f64> = repo
        .calls
        .iter()
        .filter_map(|c| match c {
            RepoCall::Update(u) if u.table == "case_collection_tokens" => {
                let v = prop(&u.values, "tick_watermark_id");
                if matches!(v, JsVal::Undefined) {
                    None
                } else {
                    Some(v.js_to_number())
                }
            }
            _ => None,
        })
        .collect();
    assert_eq!(wm_updates, vec![500.0, 1000.0, 1200.0]);

    // Upsert shape + rows.
    let ups: Vec<_> = repo
        .calls
        .iter()
        .filter_map(|c| match c {
            RepoCall::Upsert(u) if u.table == "case_ticks" => Some(u),
            _ => None,
        })
        .collect();
    assert_eq!(ups.len(), 3);
    assert!(ups.iter().all(|u| u.on_conflict == "collection_id,tx_hash,log_index"
        && u.ignore_duplicates
        && !u.object_body));
    assert_eq!(ups[0].rows.len(), 500);
    assert_eq!(ups[1].rows.len(), 500);
    assert_eq!(ups[2].rows.len(), 200);
    let row0 = &ups[0].rows[0];
    assert_eq!(prop(row0, "source_tick_id").js_to_number(), 1.0);
    assert_eq!(prop(row0, "collection_id").js_to_string(), COL);
    assert_eq!(prop(row0, "token_address").js_to_string(), ADDR);
    assert_eq!(prop(row0, "tx_hash").js_to_string(), "0xtx1");
    assert!(matches!(prop(row0, "quote_token"), JsVal::Null));

    // Idempotent replay from watermark 0: upsert ignores duplicates.
    let mut member = find_row(&repo, "case_collection_tokens", ADDR);
    richer_analysis::jsutil::obj_set(&mut member, "tick_watermark_id", n(0.0));
    richer_analysis::jsutil::obj_set(&mut member, "sync_state", s("pending"));
    repo.tables.insert("case_collection_tokens".into(), vec![member]);
    let calls_before = repo.calls.len();
    svc.sync_token(&mut repo, &mut log, &s(COL), ADDR).unwrap();
    assert_eq!(repo.table("case_ticks").len(), 1200, "upsert ignoreDuplicates keeps count");
    assert!(repo.calls[calls_before..]
        .iter()
        .any(|c| matches!(c, RepoCall::Upsert(u) if u.table == "case_ticks")));
    let (state, _, tick_wm, _, tick_count, _) = member_fields(&repo, ADDR);
    assert_eq!(state, "synced");
    assert_eq!(tick_wm, 1200.0);
    assert_eq!(tick_count, 1200.0);

    // Rerun with full watermark: zero new queries with batch rows.
    let before = repo.calls.len();
    svc.sync_token(&mut repo, &mut log, &s(COL), ADDR).unwrap();
    let new_upserts = repo.calls[before..]
        .iter()
        .filter(|c| matches!(c, RepoCall::Upsert(u) if u.table == "case_ticks"))
        .count();
    assert_eq!(new_upserts, 0);

    // Incremental new tick.
    repo.table_mut("wss_price_ticks")
        .push(tick_row(1300.0, ADDR, "fourmeme", "0xnew", 1300.0));
    svc.sync_token(&mut repo, &mut log, &s(COL), ADDR).unwrap();
    assert_eq!(repo.table("case_ticks").len(), 1201);
    let (_, _, tick_wm, _, tick_count, _) = member_fields(&repo, ADDR);
    assert_eq!(tick_wm, 1300.0);
    assert_eq!(tick_count, 1201.0);
}

#[test]
fn f_guardrail_200000_progress_and_resume() {
    let clock = FixedClock::new(NOW_MS);
    let mut repo = FakeCaseRepo::new();
    repo.tables.insert(
        "case_collection_tokens".into(),
        vec![make_member(COL, ADDR, "fourmeme", "pending")],
    );
    repo.store_upserts = false;
    let batch_rows: Vec<JsVal> = (1..=500)
        .map(|i| tick_row(i as f64, ADDR, "fourmeme", &format!("0xtx{i}"), i as f64))
        .collect();
    repo.set_select_response("wss_price_ticks:select", batch_rows, None);
    let mut svc = CaseCollectionService::new(&clock);
    let mut log = richer_analysis::case_collection::CaptureCaseCollectionLogger::new();
    let err = svc.sync_token(&mut repo, &mut log, &s(COL), ADDR).unwrap_err();
    assert_eq!(
        err.message,
        "单次同步护栏 200000 行已复制 200000 行——置 failed 保留进度，再次点击同步续传"
    );
    let (state, sync_error, tick_wm, _, _, _) = member_fields(&repo, ADDR);
    assert_eq!(state, "failed");
    assert_eq!(
        sync_error,
        "单次同步护栏 200000 行已复制 200000 行——置 failed 保留进度，再次点击同步续传"
    );
    assert_eq!(tick_wm, 500.0, "watermark retained at last batch tail");
    let tick_selects = select_specs(&repo, "wss_price_ticks").len();
    assert_eq!(tick_selects, 400, "400 pages × 500 rows = 200000 then guard");
    let upserts = repo
        .calls
        .iter()
        .filter(|c| matches!(c, RepoCall::Upsert(u) if u.table == "case_ticks"))
        .count();
    assert_eq!(upserts, 400);

    // Resume from retained watermark 500 → only ids > 500 fetched.
    repo.responses.clear();
    repo.store_upserts = true;
    repo.table_mut("wss_price_ticks").push(tick_row(501.0, ADDR, "fourmeme", "0x501", 1.0));
    repo.table_mut("wss_price_ticks").push(tick_row(502.0, ADDR, "fourmeme", "0x502", 2.0));
    repo.table_mut("wss_price_ticks").push(tick_row(503.0, ADDR, "fourmeme", "0x503", 3.0));
    let before = repo.calls.len();
    svc.sync_token(&mut repo, &mut log, &s(COL), ADDR).unwrap();
    let resumed_q = repo.calls[before..]
        .iter()
        .find_map(|c| match c {
            RepoCall::Select(sp) if sp.table == "wss_price_ticks" => Some(sp.clone()),
            _ => None,
        })
        .unwrap();
    assert_eq!(
        resumed_q.filters.ops.last().cloned(),
        Some(Filter::Gt("id".into(), n(500.0)))
    );
    let (state, _, tick_wm, _, tick_count, _) = member_fields(&repo, ADDR);
    assert_eq!(state, "synced");
    assert_eq!(tick_wm, 503.0);
    assert_eq!(tick_count, 3.0);
    assert_eq!(repo.table("case_ticks").len(), 3);
}

#[test]
fn f_failure_keeps_watermark_and_slices_sync_error() {
    let clock = FixedClock::new(NOW_MS);
    let mut repo = FakeCaseRepo::new();
    repo.tables.insert(
        "case_collection_tokens".into(),
        vec![make_member(COL, ADDR, "fourmeme", "pending")],
    );
    repo.tables.insert(
        "wss_price_ticks".into(),
        vec![
            tick_row(10.0, ADDR, "fourmeme", "0xa", 1.0),
            tick_row(20.0, ADDR, "fourmeme", "0xb", 2.0),
            tick_row(30.0, ADDR, "fourmeme", "0xc", 3.0),
        ],
    );
    repo.set_error("case_ticks:upsert", richer_analysis::case_collection::RepoError::new("disk full"));
    let mut svc = CaseCollectionService::new(&clock);
    let mut log = richer_analysis::case_collection::CaptureCaseCollectionLogger::new();
    let err = svc.sync_token(&mut repo, &mut log, &s(COL), ADDR).unwrap_err();
    assert_eq!(err.message, "case_ticks 写入失败: disk full");
    let (state, sync_error, tick_wm, _, _, _) = member_fields(&repo, ADDR);
    assert_eq!(state, "failed");
    assert_eq!(sync_error, "case_ticks 写入失败: disk full");
    assert_eq!(tick_wm, 0.0, "watermark not advanced when upsert fails");
    assert!(repo.table("case_ticks").is_empty());

    // Retry succeeds from retained watermark 0.
    repo.errors.remove("case_ticks:upsert");
    svc.sync_token(&mut repo, &mut log, &s(COL), ADDR).unwrap();
    let (state, _, tick_wm, _, tick_count, _) = member_fields(&repo, ADDR);
    assert_eq!(state, "synced");
    assert_eq!(tick_wm, 30.0);
    assert_eq!(tick_count, 3.0);

    // Long error → sync_error sliced to 500 UTF-16 code units, Err keeps full message.
    let long = "x".repeat(600);
    let mut repo2 = FakeCaseRepo::new();
    repo2.tables.insert(
        "case_collection_tokens".into(),
        vec![make_member(COL, ADDR2, "fourmeme", "pending")],
    );
    repo2.set_error("wss_price_ticks:select", richer_analysis::case_collection::RepoError::new(&long));
    let mut svc2 = CaseCollectionService::new(&clock);
    let mut log2 = richer_analysis::case_collection::CaptureCaseCollectionLogger::new();
    let err2 = svc2.sync_token(&mut repo2, &mut log2, &s(COL), ADDR2).unwrap_err();
    let full = format!("ticks 拉取失败: {long}");
    assert_eq!(err2.message, full);
    let (state2, sync_error2, _, _, _, _) = member_fields(&repo2, ADDR2);
    assert_eq!(state2, "failed");
    assert_eq!(sync_error2, js_slice_utf16(&full, 0, 500));
    assert_eq!(sync_error2.encode_utf16().count(), 500);

    // 事件步 query error prefix.
    let mut repo3 = FakeCaseRepo::new();
    repo3.tables.insert(
        "case_collection_tokens".into(),
        vec![make_member(COL, ADDR3, "fourmeme", "pending")],
    );
    repo3.set_error("wss_events:select", richer_analysis::case_collection::RepoError::new("ev boom"));
    let mut svc3 = CaseCollectionService::new(&clock);
    let mut log3 = richer_analysis::case_collection::CaptureCaseCollectionLogger::new();
    assert_eq!(
        svc3.sync_token(&mut repo3, &mut log3, &s(COL), ADDR3).unwrap_err().message,
        "事件步查询失败: ev boom"
    );
}

#[test]
fn f_member_missing_silent_and_lease_yield() {
    let clock = FixedClock::new(NOW_MS);
    // Missing member row → silent Ok, single select only.
    let mut repo = FakeCaseRepo::new();
    let mut svc = CaseCollectionService::new(&clock);
    let mut log = richer_analysis::case_collection::CaptureCaseCollectionLogger::new();
    svc.sync_token(&mut repo, &mut log, &s(COL), ADDR).unwrap();
    assert_eq!(repo.calls.len(), 1);
    assert!(matches!(&repo.calls[0], RepoCall::Select(sp) if sp.table == "case_collection_tokens" && sp.mode == SelectMode::Single));
    assert!(log.warn.is_empty());

    // Fresh syncing lease (< 10min) → yield warn, no writes.
    let mut repo = FakeCaseRepo::new();
    let mut member = make_member(COL, ADDR, "fourmeme", "syncing");
    let started = to_iso_string(NOW_MS - 60000.0).unwrap();
    richer_analysis::jsutil::obj_set(&mut member, "sync_started_at", s(&started));
    repo.tables.insert("case_collection_tokens".into(), vec![member]);
    let mut svc = CaseCollectionService::new(&clock);
    let mut log = richer_analysis::case_collection::CaptureCaseCollectionLogger::new();
    svc.sync_token(&mut repo, &mut log, &s(COL), ADDR).unwrap();
    assert_eq!(repo.calls.len(), 1, "lease yield performs no update/query");
    assert_eq!(
        log.warn,
        vec![format!("[CaseCollectionService] 同步租约冲突让位（{}@{}，租约 60s）", ADDR, COL)]
    );
    let row = find_row(&repo, "case_collection_tokens", ADDR);
    assert_eq!(prop(&row, "sync_state").js_to_string(), "syncing");
    assert_eq!(prop(&row, "sync_started_at").js_to_string(), started);

    // Boundary: 599999ms fresh → yield; 600000ms stale → takeover.
    for (age, expect_yield) in [(599999.0, true), (SYNC_LEASE_MS, false)] {
        let mut repo = FakeCaseRepo::new();
        let mut member = make_member(COL, ADDR, "fourmeme", "syncing");
        let started = to_iso_string(NOW_MS - age).unwrap();
        richer_analysis::jsutil::obj_set(&mut member, "sync_started_at", s(&started));
        repo.tables.insert("case_collection_tokens".into(), vec![member]);
        let mut svc = CaseCollectionService::new(&clock);
        let mut log = richer_analysis::case_collection::CaptureCaseCollectionLogger::new();
        svc.sync_token(&mut repo, &mut log, &s(COL), ADDR).unwrap();
        let has_syncing_update = repo.calls.iter().any(|c| {
            matches!(c, RepoCall::Update(u) if u.table == "case_collection_tokens"
                && prop(&u.values, "sync_state").js_to_string() == "syncing")
        });
        if expect_yield {
            assert!(!has_syncing_update, "age={age} must yield");
            assert_eq!(log.warn.len(), 1);
        } else {
            assert!(has_syncing_update, "age={age} stale lease takes over");
            assert!(log.warn.is_empty());
            assert_eq!(member_fields(&repo, ADDR).0, "synced");
        }
    }

    // Future started_at (negative lease age) → takeover; null started_at → takeover; non-syncing → takeover.
    for (state, started_opt) in [
        ("syncing", Some(to_iso_string(NOW_MS + 60000.0).unwrap())),
        ("syncing", None),
        ("pending", Some(started.clone())),
    ] {
        let mut repo = FakeCaseRepo::new();
        let mut member = make_member(COL, ADDR, "fourmeme", state);
        if let Some(st) = &started_opt {
            richer_analysis::jsutil::obj_set(&mut member, "sync_started_at", s(st));
        }
        repo.tables.insert("case_collection_tokens".into(), vec![member]);
        let mut svc = CaseCollectionService::new(&clock);
        let mut log = richer_analysis::case_collection::CaptureCaseCollectionLogger::new();
        svc.sync_token(&mut repo, &mut log, &s(COL), ADDR).unwrap();
        assert!(log.warn.is_empty());
        assert_eq!(member_fields(&repo, ADDR).0, "synced");
    }
}

#[test]
fn j_list_keyset_paging_and_guards() {
    let clock = FixedClock::new(NOW_MS);
    let mut rows: Vec<JsVal> = Vec::new();
    let mut counter = 0usize;
    for i in 0..1800 {
        counter += 1;
        let state = if i < 1700 {
            "synced"
        } else if i < 1750 {
            "failed"
        } else if i < 1780 {
            "pending"
        } else {
            "syncing"
        };
        rows.push(obj(vec![
            ("id", s(&format!("id-{:05}", counter))),
            ("collection_id", s("c-big")),
            ("token_address", s(&format!("0x{counter}"))),
            ("sync_state", s(state)),
            ("tick_count", n(10.0)),
            ("event_count", n(1.0)),
        ]));
    }
    for _ in 0..700 {
        counter += 1;
        rows.push(obj(vec![
            ("id", s(&format!("id-{:05}", counter))),
            ("collection_id", s("c-small")),
            ("token_address", s(&format!("0x{counter}"))),
            ("sync_state", s("synced")),
            ("tick_count", n(100.0)),
            ("event_count", n(1.0)),
        ]));
    }
    let cols = vec![
        obj(vec![
            ("id", s("c-big")),
            ("name", s("大集合")),
            ("description", null()),
            ("created_at", s("2026-11-01")),
            ("updated_at", s("2026-11-01")),
        ]),
        obj(vec![
            ("id", s("c-small")),
            ("name", s("小集合")),
            ("description", null()),
            ("created_at", s("2026-11-02")),
            ("updated_at", s("2026-11-02")),
        ]),
        obj(vec![
            ("id", s("c-empty")),
            ("name", s("空集合")),
            ("description", null()),
            ("created_at", s("2026-11-03")),
            ("updated_at", s("2026-11-03")),
        ]),
    ];
    let mut repo = FakeCaseRepo::new().with_max_rows(Some(1000));
    repo.tables.insert("case_collections".into(), cols);
    repo.tables.insert("case_collection_tokens".into(), rows);
    let mut svc = CaseCollectionService::new(&clock);
    let list = svc.list(&mut repo).unwrap();
    assert_eq!(list.len(), 3);
    let big = list.iter().find(|c| prop(c, "id").js_to_string() == "c-big").unwrap();
    let small = list.iter().find(|c| prop(c, "id").js_to_string() == "c-small").unwrap();
    let empty = list.iter().find(|c| prop(c, "id").js_to_string() == "c-empty").unwrap();
    assert_eq!(prop(big, "tokenCount").js_to_number(), 1800.0);
    assert_eq!(prop(big, "synced").js_to_number(), 1700.0);
    assert_eq!(prop(big, "failed").js_to_number(), 50.0);
    assert_eq!(prop(big, "pending").js_to_number(), 30.0);
    assert_eq!(prop(big, "syncing").js_to_number(), 20.0);
    assert_eq!(prop(big, "tickTotal").js_to_number(), 18000.0);
    assert_eq!(prop(big, "eventTotal").js_to_number(), 1800.0);
    assert_eq!(prop(small, "tokenCount").js_to_number(), 700.0);
    assert_eq!(prop(small, "tickTotal").js_to_number(), 70000.0);
    assert_eq!(prop(empty, "tokenCount").js_to_number(), 0.0);
    assert_eq!(prop(empty, "tickTotal").js_to_number(), 0.0);
    // Keyset pagination over max-rows=1000: 3 pages with order id asc + gt cursor.
    let pages = select_specs(&repo, "case_collection_tokens");
    assert_eq!(pages.len(), 3);
    assert_eq!(pages[0].order, Some(("id".to_string(), true)));
    assert!(pages[0].count_exact);
    assert_eq!(pages[0].limit, Some(1000));
    assert_eq!(pages[0].filters.ops, vec![]);
    assert_eq!(pages[1].filters.ops, vec![Filter::Gt("id".into(), s("id-01000"))]);
    assert_eq!(pages[2].filters.ops, vec![Filter::Gt("id".into(), s("id-02000"))]);

    // Truncated aggregate (fetched < count) → fail-loud 500.
    let mut repo2 = FakeCaseRepo::new();
    repo2.tables.insert(
        "case_collections".into(),
        vec![obj(vec![("id", s("c")), ("name", s("x"))])],
    );
    repo2.set_select_response(
        "case_collection_tokens:select",
        vec![obj(vec![("id", n(1.0)), ("collection_id", s("c")), ("sync_state", s("pending"))])],
        Some(5598),
    );
    let mut svc2 = CaseCollectionService::new(&clock);
    let err = svc2.list(&mut repo2).unwrap_err();
    assert_eq!(err.status, Some(500));
    assert_eq!(
        err.message,
        "集合成员聚合被截断：取回 1 行 < count 5598（翻页期间成员有变动，fail-loud 不出残缺汇总）"
    );

    // Over LIST_TOKENS_LIMIT (count 10001) → fail-loud 500.
    let mut repo3 = FakeCaseRepo::new();
    repo3.tables.insert(
        "case_collections".into(),
        vec![obj(vec![("id", s("c")), ("name", s("x"))])],
    );
    repo3.set_select_response(
        "case_collection_tokens:select",
        vec![obj(vec![("id", n(1.0)), ("collection_id", s("c")), ("sync_state", s("pending"))])],
        Some(10001),
    );
    let mut svc3 = CaseCollectionService::new(&clock);
    let err3 = svc3.list(&mut repo3).unwrap_err();
    assert_eq!(err3.status, Some(500));
    assert_eq!(
        err3.message,
        "集合成员行数 10001 超拉取上限 10000（数据形状异常，fail-loud）"
    );
}

#[test]
fn j_sync_status_truncation_and_running_flag() {
    let clock = FixedClock::new(NOW_MS);
    let mut rows: Vec<JsVal> = Vec::new();
    for i in 0..10050usize {
        let state = if i == 0 { "weird" } else { "synced" };
        let added = to_iso_string(NOW_MS + i as f64 * 1000.0).unwrap();
        rows.push(obj(vec![
            ("collection_id", s(COL)),
            ("token_address", s(&format!("0x{i:040x}"))),
            ("sync_state", s(state)),
            ("sync_error", null()),
            ("tick_count", n(i as f64)),
            ("event_count", n(1.0)),
            ("tick_watermark_id", n(0.0)),
            ("event_watermark_id", n(0.0)),
            ("last_synced_at", null()),
            ("added_at", s(&added)),
        ]));
    }
    let mut repo = FakeCaseRepo::new();
    repo.tables.insert("case_collection_tokens".into(), rows);
    let mut svc = CaseCollectionService::new(&clock);
    // Running key must use lowercase token address.
    let first_addr = format!("0x{:040x}", 0usize);
    let r = svc.enqueue_sync(s(COL), &first_addr);
    assert!(r.queued);
    let status = svc.sync_status(&mut repo, &s(COL)).unwrap();
    let summary = prop(&status, "summary");
    let tokens = prop(&status, "tokens");
    let toks = tokens.as_array().unwrap();
    assert_eq!(toks.len(), 10000, "silent truncation at LIST_TOKENS_LIMIT (no throw)");
    assert_eq!(prop(&summary, "total").js_to_number(), 10000.0);
    assert_eq!(prop(&summary, "weird").js_to_number(), 1.0, "unknown state keyed");
    assert_eq!(prop(&summary, "synced").js_to_number(), 9999.0);
    // Ordering: added_at asc → first row is i=0 (weird), running true.
    assert_eq!(prop(&toks[0], "tokenAddress").js_to_string(), first_addr);
    assert!(prop(&toks[0], "running").js_truthy());
    assert!(!prop(&toks[1], "running").js_truthy());
    assert_eq!(prop(&toks[0], "tickCount").js_to_number(), 0.0);
    assert_eq!(prop(&toks[5], "tickCount").js_to_number(), 5.0);
    let q = select_specs(&repo, "case_collection_tokens").pop().unwrap();
    assert_eq!(q.limit, Some(10000));
    assert_eq!(q.order, Some(("added_at".to_string(), true)));
    assert_eq!(q.filters.ops, vec![Filter::Eq("collection_id".into(), s(COL))]);

    // Empty collection summary zeros.
    let mut repo2 = FakeCaseRepo::new();
    let mut svc2 = CaseCollectionService::new(&clock);
    let status2 = svc2.sync_status(&mut repo2, &s("empty")).unwrap();
    let sum2 = prop(&status2, "summary");
    assert_eq!(prop(&sum2, "total").js_to_number(), 0.0);
    assert_eq!(prop(&sum2, "synced").js_to_number(), 0.0);
    assert_eq!(prop(&sum2, "failed").js_to_number(), 0.0);
    assert_eq!(prop(&sum2, "pending").js_to_number(), 0.0);
    assert_eq!(prop(&sum2, "syncing").js_to_number(), 0.0);
}

#[test]
fn h_sweep_and_serial_chain() {
    let clock = FixedClock::new(NOW_MS);
    let boot = to_iso_string(NOW_MS).unwrap();
    let mut repo = FakeCaseRepo::new();
    let mk = |state: &str, started: Option<&str>| {
        let mut m = make_member(COL, ADDR, "fourmeme", state);
        if let Some(st) = started {
            richer_analysis::jsutil::obj_set(&mut m, "sync_started_at", s(st));
        }
        m
    };
    let old_start = to_iso_string(NOW_MS - 60000.0).unwrap();
    let new_start = to_iso_string(NOW_MS + 60000.0).unwrap();
    repo.tables.insert(
        "case_collection_tokens".into(),
        vec![
            mk("syncing", Some(&old_start)),
            mk("syncing", Some(&new_start)),
            mk("syncing", None),
            mk("failed", Some(&old_start)),
        ],
    );
    repo.tables.insert(
        "case_collections".into(),
        vec![obj(vec![("id", s(COL)), ("name", s("Alpha"))])],
    );
    let mut svc = CaseCollectionService::new_with_boot_at(&clock, boot.clone());
    svc.list(&mut repo).unwrap();
    let updates: Vec<_> = repo
        .calls
        .iter()
        .filter_map(|c| match c {
            RepoCall::Update(u) if u.table == "case_collection_tokens" => Some(u),
            _ => None,
        })
        .collect();
    assert_eq!(updates.len(), 1, "sweep runs once");
    assert_eq!(
        updates[0].filters.ops,
        vec![
            Filter::Eq("sync_state".into(), s("syncing")),
            Filter::Lt("sync_started_at".into(), s(&boot)),
        ]
    );
    let rows = repo.table("case_collection_tokens");
    assert_eq!(prop(&rows[0], "sync_state").js_to_string(), "failed");
    assert_eq!(
        prop(&rows[0], "sync_error").js_to_string(),
        "web-server 重启中断（可重试）"
    );
    assert_eq!(prop(&rows[1], "sync_state").js_to_string(), "syncing");
    assert_eq!(prop(&rows[2], "sync_state").js_to_string(), "syncing");
    assert_eq!(prop(&rows[3], "sync_state").js_to_string(), "failed");
    // Next op does not sweep again.
    svc.sync_status(&mut repo, &s(COL)).unwrap();
    assert_eq!(
        repo.calls
            .iter()
            .filter(|c| matches!(c, RepoCall::Update(u) if u.table == "case_collection_tokens" && prop(&u.values, "sync_error").js_to_string() == "web-server 重启中断（可重试）"))
            .count(),
        1
    );

    // Sweep error ignored (swept stays true; no throw).
    let mut repo_err = FakeCaseRepo::new();
    repo_err.set_error(
        "case_collection_tokens:update",
        richer_analysis::case_collection::RepoError::new("sweep-boom"),
    );
    let mut svc_err = CaseCollectionService::new_with_boot_at(&clock, boot.clone());
    assert!(svc_err.list(&mut repo_err).unwrap().is_empty());
    svc_err.sync_status(&mut repo_err, &s(COL)).unwrap();
    assert_eq!(
        repo_err
            .calls
            .iter()
            .filter(|c| matches!(c, RepoCall::Update(u) if u.table == "case_collection_tokens"))
            .count(),
        1
    );

    // Serial chain: FIFO order, dedupe, failure chain continues, warn text.
    let mut repo2 = FakeCaseRepo::new();
    repo2.tables.insert(
        "case_collection_tokens".into(),
        vec![
            make_member(COL, ADDR2, "fourmeme", "pending"),
            make_member(COL, ADDR3, "fourmeme", "pending"),
        ],
    );
    repo2.tables.insert(
        "wss_price_ticks".into(),
        vec![tick_row(1.0, ADDR3, "fourmeme", "0xt", 1.0)],
    );
    // B (ADDR2) ticks query fails once; C (ADDR3) succeeds.
    repo2.set_error_seq(
        "wss_price_ticks:select",
        vec![Some(richer_analysis::case_collection::RepoError::new("boom")), None],
    );
    let mut svc2 = CaseCollectionService::new(&clock);
    let mut log2 = richer_analysis::case_collection::CaptureCaseCollectionLogger::new();
    let r1 = svc2.enqueue_sync(s(COL), ADDR); // missing member → silent Ok
    let r2 = svc2.enqueue_sync(s(COL), ADDR2);
    let r_dup = svc2.enqueue_sync(s(COL), ADDR2);
    let r3 = svc2.enqueue_sync(s(COL), ADDR3);
    assert!(r1.queued && r2.queued && !r_dup.queued && r3.queued);
    assert_eq!(
        svc2.running_snapshot(),
        vec![
            format!("{}::{}", COL, ADDR),
            format!("{}::{}", COL, ADDR2),
            format!("{}::{}", COL, ADDR3),
        ]
    );
    assert_eq!(svc2.pending_queue_len(), 3);
    assert_eq!(svc2.drain_queue(&mut repo2, &mut log2), 3);
    assert!(svc2.running_snapshot().is_empty());
    assert_eq!(log2.warn.len(), 1);
    assert_eq!(
        log2.warn[0],
        format!(
            "[CaseCollectionService] 同步任务异常退出（{}::{}）: ticks 拉取失败: boom",
            COL, ADDR2
        )
    );
    assert_eq!(member_fields(&repo2, ADDR2).0, "failed");
    assert_eq!(member_fields(&repo2, ADDR3).0, "synced");
    // Order of member selects: ADDR, ADDR2, ADDR3.
    let order: Vec<String> = repo2
        .calls
        .iter()
        .filter_map(|c| match c {
            RepoCall::Select(sp) if sp.table == "case_collection_tokens" && sp.mode == SelectMode::Single => {
                sp.filters.ops.iter().find_map(|f| match f {
                    Filter::Eq(col, v) if col == "token_address" => Some(v.js_to_string()),
                    _ => None,
                })
            }
            _ => None,
        })
        .collect();
    assert_eq!(order, vec![ADDR.to_string(), ADDR2.to_string(), ADDR3.to_string()]);

    // enqueueSyncAll: pending/failed only, returns {queued,total}.
    let mut repo3 = FakeCaseRepo::new();
    repo3.tables.insert(
        "case_collection_tokens".into(),
        vec![
            make_member(COL, ADDR, "fourmeme", "pending"),
            make_member(COL, ADDR2, "fourmeme", "failed"),
            make_member(COL, ADDR3, "fourmeme", "synced"),
        ],
    );
    let mut svc3 = CaseCollectionService::new(&clock);
    let res = svc3.enqueue_sync_all(&mut repo3, &s(COL)).unwrap();
    assert_eq!(prop(&res, "queued").js_to_number(), 2.0);
    assert_eq!(prop(&res, "total").js_to_number(), 2.0);
    assert_eq!(svc3.running_snapshot().len(), 2);
    let q = select_specs(&repo3, "case_collection_tokens").pop().unwrap();
    assert_eq!(
        q.filters.ops,
        vec![
            Filter::Eq("collection_id".into(), s(COL)),
            Filter::In("sync_state".into(), vec![s("pending"), s("failed")]),
        ]
    );
}

#[test]
fn c_crud_tags_and_add_token_smoke() {
    let clock = FixedClock::new(NOW_MS);
    let mut repo = FakeCaseRepo::new();
    repo.tables.insert(
        "case_collections".into(),
        vec![obj(vec![
            ("id", s(COL)),
            ("name", s("Burst 案例")),
            ("description", s("")),
            ("created_at", s("2026-01-01T00:00:00.000Z")),
            ("updated_at", s("2026-01-01T00:00:00.000Z")),
        ])],
    );
    let mut late = event_row(7.0, ADDR, "token_create");
    richer_analysis::jsutil::obj_set(&mut late, "block_time", s("2026-01-02T00:00:00.000Z"));
    let mut early = event_row(5.0, ADDR, "token_create");
    richer_analysis::jsutil::obj_set(&mut early, "block_time", s("2026-01-01T00:00:00.000Z"));
    repo.tables.insert("wss_events".into(), vec![late, early]);
    repo.tables.insert("case_collection_tokens".into(), vec![]);
    let mut svc = CaseCollectionService::new(&clock);

    // addToken: earliest token_create chosen, note trimmed, tags persisted, auto-enqueue drained.
    let token = svc
        .add_token(
            &mut repo,
            &s(COL),
            Some(&s("  0x0000000000000000000000000000000000000001  ")),
            Some(&s("  金狗  ")),
            Some(&JsVal::array(vec![s(" a "), s("b"), s("a")])),
        )
        .unwrap();
    assert_eq!(prop(&token, "token_address").js_to_string(), ADDR);
    assert_eq!(prop(&token, "note").js_to_string(), "金狗");
    assert_eq!(prop(&prop(&token, "token_meta"), "sourceEventId").js_to_number(), 5.0);
    let tags = repo.table("case_token_tags");
    assert_eq!(tags.len(), 2);
    assert!(svc.is_running(&format!("{}::{}", COL, ADDR)));
    let mut log = richer_analysis::case_collection::CaptureCaseCollectionLogger::new();
    svc.drain_queue(&mut repo, &mut log);
    assert_eq!(member_fields(&repo, ADDR).0, "synced");

    // Duplicate in same collection → 409; cross collection allowed.
    let err = svc
        .add_token(&mut repo, &s(COL), Some(&s(ADDR)), None, None)
        .unwrap_err();
    assert_eq!(err.status, Some(409));
    assert_eq!(err.message, format!("该代币已在本集合中: {}", ADDR));
    // No token_create row → 400 (no experiment_tokens fallback).
    let err2 = svc
        .add_token(&mut repo, &s(COL), Some(&s(ADDR2)), None, None)
        .unwrap_err();
    assert_eq!(err2.status, Some(400));
    assert!(err2.message.contains("token_create"));
    // Collection missing → 404.
    let err3 = svc
        .add_token(&mut repo, &s("nope"), Some(&s(ADDR2)), None, None)
        .unwrap_err();
    assert_eq!(err3.status, Some(404));
    assert_eq!(err3.message, "集合不存在: nope");

    // getDetail / updateTokenNote / removeToken / tags / listTags / findTokensByTag.
    let detail = svc.get_detail(&mut repo, &s(COL)).unwrap();
    assert_eq!(prop(&detail, "name").js_to_string(), "Burst 案例");
    assert_eq!(prop(&detail, "tokens").as_array().unwrap().len(), 1);
    let note_row = svc
        .update_token_note(&mut repo, &s(COL), Some(&s(ADDR)), Some(&s(" new  note ")))
        .unwrap();
    assert_eq!(prop(&note_row, "note").js_to_string(), "new  note");
    let missing = svc
        .update_token_note(&mut repo, &s(COL), Some(&s(ADDR2)), Some(&s("x")))
        .unwrap_err();
    assert_eq!(missing.status, Some(404));
    assert_eq!(missing.message, format!("成员不存在: {}", ADDR2));

    let added = svc
        .add_token_tag(&mut repo, Some(&s(ADDR)), Some(&s(" hot ")))
        .unwrap();
    let tag_list: Vec<String> = prop(&added, "tags")
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t.js_to_string())
        .collect();
    assert!(tag_list.contains(&"hot".to_string()) && tag_list.contains(&"a".to_string()));
    let removed = svc
        .remove_token_tag(&mut repo, Some(&s(ADDR)), Some(&s(" a ")))
        .unwrap();
    assert!(!prop(&removed, "tags")
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t.js_to_string() == "a"));
    let missing_tag = svc
        .remove_token_tag(&mut repo, Some(&s(ADDR)), Some(&s("nope")))
        .unwrap_err();
    assert_eq!(missing_tag.status, Some(404));
    assert_eq!(missing_tag.message, format!("标签不存在: {} / nope", ADDR));

    let list_tags = svc.list_tags(&mut repo).unwrap();
    assert!(list_tags.len() >= 2);
    let found = svc.find_tokens_by_tag(&mut repo, Some(&s(" hot "))).unwrap();
    assert_eq!(prop(&found, "tag").js_to_string(), "hot");
    let found_toks = prop(&found, "tokens").as_array().unwrap().to_vec();
    assert_eq!(found_toks.len(), 1);
    let cols = prop(&found_toks[0], "collections").as_array().unwrap().to_vec();
    assert_eq!(prop(&cols[0], "collectionName").js_to_string(), "Burst 案例");
    let col_tags = svc.get_collection_tags(&mut repo, &s(COL)).unwrap();
    assert_eq!(prop(&col_tags, "tags").as_array().unwrap().len(), 2);

    // removeToken cascades its ticks/events copies.
    let mut orphan_tick = tick_row(1.0, ADDR, "fourmeme", "0x1", 1.0);
    richer_analysis::jsutil::obj_set(&mut orphan_tick, "collection_id", s(COL));
    repo.table_mut("case_ticks").push(orphan_tick);
    let mut orphan_event = event_row(5.0, ADDR, "token_create");
    richer_analysis::jsutil::obj_set(&mut orphan_event, "collection_id", s(COL));
    repo.table_mut("case_events").push(orphan_event);
    let rm = svc.remove_token(&mut repo, &s(COL), Some(&s(ADDR))).unwrap();
    assert_eq!(prop(&rm, "tokenAddress").js_to_string(), ADDR);
    assert!(repo.table("case_collection_tokens").is_empty());
    assert!(repo.table("case_ticks").is_empty());
    assert!(repo.table("case_events").is_empty());

    // listDerivedExperiments selects experiment_name (not the non-existent `name`).
    repo.tables.insert(
        "experiments".into(),
        vec![obj(vec![
            ("id", s("e1")),
            ("experiment_name", s("bt-v1")),
            ("status", s("completed")),
            ("trading_mode", s("backtest")),
            ("created_at", s("2026-01-01T00:00:00.000Z")),
            ("config", obj(vec![("backtest", obj(vec![("caseCollectionId", s(COL))]))])),
        ])],
    );
    let derived = svc.list_derived_experiments(&mut repo, &s(COL)).unwrap();
    assert_eq!(derived.len(), 1);
    assert_eq!(prop(&derived[0], "experiment_name").js_to_string(), "bt-v1");
    let q = select_specs(&repo, "experiments").pop().unwrap();
    assert_eq!(
        q.columns,
        "id, experiment_name, status, trading_mode, created_at"
    );
    assert_eq!(
        q.filters.ops,
        vec![Filter::Eq(
            "config->backtest->>caseCollectionId".into(),
            s(COL)
        )]
    );
    assert_eq!(q.order, Some(("created_at".to_string(), false)));
    assert_eq!(q.limit, Some(200));
}


#[test]
fn k_checked_tostring_errors_get_detail_and_add_token() {
    let clock = FixedClock::new(NOW_MS);
    let mut svc = CaseCollectionService::new(&clock);
    let mut repo = FakeCaseRepo::new();
    repo.tables.insert("case_collections".into(), vec![]);
    let bad_id = obj(vec![("toString", n(1.0))]);
    let err = svc.get_detail(&mut repo, &bad_id).unwrap_err();
    assert_eq!(err.status, None);
    assert_eq!(err.message, "Cannot convert object to primitive value");
    // Select happened before the error template (W2 checked ToPrimitive order).
    assert!(select_specs(&repo, "case_collections").len() == 1);

    let mut repo2 = FakeCaseRepo::new();
    let mut svc2 = CaseCollectionService::new(&clock);
    let err = svc2
        .add_token(&mut repo2, &bad_id, Some(&s(ADDR)), None, None)
        .unwrap_err();
    assert_eq!(err.status, None);
    assert_eq!(err.message, "Cannot convert object to primitive value");
    // Collection existence lookup ran (miss → template); no member/tag writes.
    assert!(select_specs(&repo2, "case_collections").len() == 1);
    assert!(!repo2
        .calls
        .iter()
        .any(|c| matches!(c, RepoCall::Insert(i) if i.table == "case_collection_tokens")));
}

#[test]
fn k_list_order_before_filters_and_find_tokens_col_order() {
    let clock = FixedClock::new(NOW_MS);
    let mut svc = CaseCollectionService::new(&clock);
    let mut repo = FakeCaseRepo::new();
    repo.tables.insert(
        "case_collections".into(),
        vec![obj(vec![
            ("id", s(COL)),
            ("name", s("A")),
            ("description", s("")),
            ("created_at", s("2026-01-01T00:00:00.000Z")),
            ("updated_at", s("2026-01-01T00:00:00.000Z")),
        ])],
    );
    let members: Vec<JsVal> = (1..=1001)
        .map(|i| {
            obj(vec![
                ("id", n(i as f64)),
                ("collection_id", s(COL)),
                ("sync_state", s("synced")),
                ("tick_count", n(1.0)),
                ("event_count", n(0.0)),
            ])
        })
        .collect();
    repo.tables.insert("case_collection_tokens".into(), members);
    let listed = svc.list(&mut repo).unwrap();
    assert_eq!(listed.len(), 1);
    let token_pages: Vec<_> = select_specs(&repo, "case_collection_tokens")
        .into_iter()
        .filter(|sp| sp.mode == SelectMode::Many)
        .collect();
    assert_eq!(token_pages.len(), 2);
    assert!(token_pages.iter().all(|sp| sp.order_before_filters));
    assert_eq!(
        token_pages[1].filters.ops,
        vec![Filter::Gt("id".into(), n(1000.0))]
    );

    // findTokensByTag: collection ids passed to `.in('id', ...)` follow the
    // memberships insertion order (JS Map/Set order), not HashMap iteration.
    let mut repo2 = FakeCaseRepo::new();
    repo2.tables.insert(
        "case_token_tags".into(),
        vec![
            obj(vec![("token_address", s(ADDR2)), ("tag", s("hot"))]),
            obj(vec![("token_address", s(ADDR)), ("tag", s("hot"))]),
        ],
    );
    repo2.tables.insert(
        "case_collection_tokens".into(),
        vec![
            obj(vec![
                ("token_address", s(ADDR2)),
                ("collection_id", s("c2")),
                ("sync_state", s("synced")),
                ("note", s("")),
            ]),
            obj(vec![
                ("token_address", s(ADDR)),
                ("collection_id", s("c1")),
                ("sync_state", s("pending")),
                ("note", s("")),
            ]),
        ],
    );
    repo2.tables.insert(
        "case_collections".into(),
        vec![
            obj(vec![("id", s("c1")), ("name", s("One"))]),
            obj(vec![("id", s("c2")), ("name", s("Two"))]),
        ],
    );
    let mut svc2 = CaseCollectionService::new(&clock);
    let found = svc2.find_tokens_by_tag(&mut repo2, Some(&s("hot"))).unwrap();
    let tokens = prop(&found, "tokens").as_array().unwrap().to_vec();
    assert_eq!(tokens.len(), 2);
    let col_select = select_specs(&repo2, "case_collections").pop().unwrap();
    let ids = match col_select.filters.ops.first() {
        Some(Filter::In(col, vals)) if col == "id" => vals.clone(),
        other => panic!("expected In id, got {:?}", other),
    };
    assert_eq!(ids, vec![s("c2"), s("c1")]);
}

#[test]
fn k_owned_service_dequeue_complete() {
    use richer_analysis::case_collection::OwnedCaseCollectionService;
    let clock = std::sync::Arc::new(FixedClock::new(NOW_MS));
    let mut svc = OwnedCaseCollectionService::new(clock);
    let r1 = svc.enqueue_sync(s(COL), ADDR);
    let r2 = svc.enqueue_sync(s(COL), ADDR2);
    let rdup = svc.enqueue_sync(s(COL), ADDR);
    assert!(r1.queued && r2.queued && !rdup.queued);
    assert_eq!(svc.running_snapshot(), vec![format!("{}::{}", COL, ADDR), format!("{}::{}", COL, ADDR2)]);
    let job = svc.dequeue_job().expect("job");
    assert_eq!(job.key, format!("{}::{}", COL, ADDR));
    // Still running until complete_job.
    assert!(svc.is_running(&job.key));
    let mut log = richer_analysis::case_collection::CaptureCaseCollectionLogger::new();
    svc.complete_job(&job, Err(richer_analysis::case_collection::CaseCollectionError::plain("boom")), &mut log);
    assert!(!svc.is_running(&job.key));
    assert_eq!(
        log.warn[0],
        format!("[CaseCollectionService] 同步任务异常退出（{}）: boom", job.key)
    );
}
