//! M2 parallel planner tests (R1): scope table + warm/frozen truth tables.

use richer_backtest::js_json::{self, JsonValue};
use richer_backtest::parallel_plan::{
    compute_task_scope, window_scope_key, FrozenMode, Planner, RawTask, TaskStatus,
};
use richer_backtest::tick_cache::codec;

fn jv(s: &str) -> JsonValue {
    js_json::parse_json(s).unwrap()
}

#[test]
fn scope_table_and_cache_dir_distinction() {
    assert_eq!(
        window_scope_key(1_797_234_600_000.0, 1_797_407_400_000.0).unwrap(),
        "win-20261214t075000000z_20261216t075000000z"
    );
    assert!(window_scope_key(f64::NAN, 0.0).is_err());
    assert_eq!(
        codec::build_case_cache_scope_key("ABCD-UUID"),
        "case-abcd-uuid"
    );

    // priority: source > case > window, source case preserved
    let cfg = jv(r#"{"backtest":{"sourceExperimentId":"src-abc","caseCollectionId":"ABCD-UUID","startTime":"2026-12-14T07:50:00Z","endTime":"2026-12-16T07:50:00Z"}}"#);
    let sc = compute_task_scope("id1", Some(&cfg));
    assert_eq!(sc.scope, "src:src-abc");
    assert!(sc.freezable);
    // planner src: != cache dir scope
    assert_ne!(sc.scope, "src-abc");

    let cfg = jv(r#"{"backtest":{"caseCollectionId":"ABCD-UUID"}}"#);
    let sc = compute_task_scope("id3", Some(&cfg));
    assert_eq!(sc.scope, "case:abcd-uuid");
    assert_ne!(sc.scope, codec::build_case_cache_scope_key("ABCD-UUID"));

    let cfg = jv(r#"{"backtest":{"startTime":"2026-12-14T07:50:00Z","endTime":"2026-12-16T07:50:00Z"}}"#);
    let sc = compute_task_scope("id1", Some(&cfg));
    assert_eq!(sc.scope, "win-20261214t075000000z_20261216t075000000z");
    assert_eq!(sc.scope, window_scope_key(1_797_234_600_000.0, 1_797_407_400_000.0).unwrap());

    // invalid time strings -> exp:id
    let cfg = jv(r#"{"backtest":{"startTime":"bad","endTime":"bad2"}}"#);
    let sc = compute_task_scope("id4", Some(&cfg));
    assert_eq!(sc.scope, "exp:id4");
    assert!(sc.freezable);

    // empty source/case skipped, window checked
    let cfg = jv(r#"{"backtest":{"sourceExperimentId":"","caseCollectionId":"","startTime":"","endTime":""}}"#);
    assert_eq!(compute_task_scope("id5", Some(&cfg)).scope, "exp:id5");
    // missing config
    assert_eq!(compute_task_scope("id6", None).scope, "exp:id6");
    assert!(compute_task_scope("id6", None).freezable);

    // cacheEnabled false only strict false disables freezable
    let cfg = jv(r#"{"backtest":{"sourceExperimentId":"s","cacheEnabled":false}}"#);
    assert!(!compute_task_scope("id7", Some(&cfg)).freezable);
    let cfg = jv(r#"{"backtest":{"sourceExperimentId":"s","cacheEnabled":0}}"#);
    assert!(compute_task_scope("id7", Some(&cfg)).freezable);
    let cfg = jv(r#"{"backtest":{"sourceExperimentId":"s","cacheEnabled":null}}"#);
    assert!(compute_task_scope("id7", Some(&cfg)).freezable);
}

fn planner(tasks: &[(&str, &str, bool)], mode: &str) -> Planner {
    let raw: Vec<RawTask> = tasks
        .iter()
        .map(|(id, scope, freezable)| RawTask {
            id,
            scope,
            freezable: *freezable,
        })
        .collect();
    Planner::new(&raw, FrozenMode::parse(mode).unwrap())
}

#[test]
fn auto_planner_warm_frozen_truth_table() {
    let mut p = planner(&[("A1", "A", true), ("A2", "A", true), ("B1", "B", true)], "auto");
    let r = p.next_runnable().unwrap();
    assert_eq!((r.task_index, r.frozen), (0, false));
    p.on_start(r.task_index, r.frozen).unwrap();
    assert_eq!(p.active_count(), 1);
    let r = p.next_runnable().unwrap();
    assert_eq!((r.task_index, r.frozen), (2, false), "A2 blocked by same-scope warm");
    p.on_start(r.task_index, r.frozen).unwrap();
    assert!(p.next_runnable().is_none(), "two warms running");
    // A1 succeeds -> A2 frozen while B1 warm still running (different scope)
    p.on_finish(0, true).unwrap();
    let r = p.next_runnable().unwrap();
    assert_eq!((r.task_index, r.frozen), (1, true));
    p.on_start(r.task_index, r.frozen).unwrap();
    assert_eq!(p.active_count(), 2);
    assert!(p.next_runnable().is_none());
    p.on_finish(2, true).unwrap();
    p.on_finish(1, true).unwrap();
    assert!(p.all_done());
    assert_eq!(p.active_count(), 0);
    assert_eq!(p.tasks[0].status, TaskStatus::Done);
    assert_eq!(p.tasks[1].ok, Some(true));

    // warm fails -> next same scope goes warm
    let mut p2 = planner(&[("A1", "A", true), ("A2", "A", true)], "auto");
    p2.on_start(0, false).unwrap();
    p2.on_finish(0, false).unwrap();
    let r = p2.next_runnable().unwrap();
    assert_eq!((r.task_index, r.frozen), (1, false));

    // frozen failure invalidates snapshot -> A3 back to warm
    let mut p3 = planner(
        &[("A1", "A", true), ("A2", "A", true), ("A3", "A", true)],
        "auto",
    );
    p3.on_start(0, false).unwrap();
    p3.on_finish(0, true).unwrap();
    let r = p3.next_runnable().unwrap();
    assert_eq!((r.task_index, r.frozen), (1, true));
    p3.on_start(1, true).unwrap();
    p3.on_finish(1, false).unwrap();
    let r = p3.next_runnable().unwrap();
    assert_eq!((r.task_index, r.frozen), (2, false));

    // concurrent frozen: after warm success, multiple freezable can run frozen
    let mut p4 = planner(
        &[("A1", "A", true), ("A2", "A", true), ("A3", "A", true)],
        "auto",
    );
    p4.on_start(0, false).unwrap();
    p4.on_finish(0, true).unwrap();
    let r = p4.next_runnable().unwrap();
    assert_eq!((r.task_index, r.frozen), (1, true));
    p4.on_start(1, true).unwrap();
    let r = p4.next_runnable().unwrap();
    assert_eq!((r.task_index, r.frozen), (2, true));
    p4.on_start(2, true).unwrap();
    assert_eq!(p4.active_count(), 2);

    // non-freezable must wait while frozen running in same scope
    let mut p5 = planner(
        &[("A1", "A", true), ("A2", "A", true), ("A3", "A", false)],
        "auto",
    );
    p5.on_start(0, false).unwrap();
    p5.on_finish(0, true).unwrap();
    p5.on_start(1, true).unwrap();
    assert!(
        p5.next_runnable().is_none(),
        "non-freezable waits for frozen in same scope"
    );
    p5.on_finish(1, true).unwrap();
    let r = p5.next_runnable().unwrap();
    assert_eq!((r.task_index, r.frozen), (2, false));
}

#[test]
fn off_and_all_modes() {
    // off: serial per scope, parallel across scopes
    let mut p = planner(&[("A1", "A", true), ("A2", "A", true), ("B1", "B", true)], "off");
    let r = p.next_runnable().unwrap();
    assert_eq!((r.task_index, r.frozen), (0, false));
    p.on_start(0, false).unwrap();
    let r = p.next_runnable().unwrap();
    assert_eq!((r.task_index, r.frozen), (2, false));
    p.on_start(2, false).unwrap();
    assert!(p.next_runnable().is_none());
    p.on_finish(0, true).unwrap();
    let r = p.next_runnable().unwrap();
    assert_eq!((r.task_index, r.frozen), (1, false));

    // all: freezable immediately frozen ignoring snapshot/running; non-freezable waits
    let mut p = planner(&[("A1", "A", true), ("A2", "A", true), ("A3", "A", false)], "all");
    let r = p.next_runnable().unwrap();
    assert_eq!((r.task_index, r.frozen), (0, true));
    p.on_start(0, true).unwrap();
    let r = p.next_runnable().unwrap();
    assert_eq!((r.task_index, r.frozen), (1, true), "frozen ignores same-scope freeze");
    p.on_start(1, true).unwrap();
    assert!(p.next_runnable().is_none(), "non-freezable waits frozen");
    p.on_finish(0, true).unwrap();
    assert!(p.next_runnable().is_none());
    p.on_finish(1, true).unwrap();
    let r = p.next_runnable().unwrap();
    assert_eq!((r.task_index, r.frozen), (2, false));

    // all with non-freezable first
    let mut p2 = planner(&[("A1", "A", false), ("A2", "A", true)], "all");
    let r = p2.next_runnable().unwrap();
    assert_eq!((r.task_index, r.frozen), (0, false));
    p2.on_start(0, false).unwrap();
    // freezable ignores normalRunning in all mode
    let r = p2.next_runnable().unwrap();
    assert_eq!((r.task_index, r.frozen), (1, true));

    // invalid mode
    assert_eq!(
        FrozenMode::parse("bogus").unwrap_err(),
        "未知 FROZEN_MODE: bogus"
    );
}

#[test]
fn planner_errors_and_state_queries() {
    let mut p = planner(&[("A1", "A", true)], "auto");
    assert_eq!(p.on_start(0, false), Ok(()).map(|_| ()));
    // onStart non-pending
    let err = p.on_start(0, false).unwrap_err();
    assert_eq!(err, "onStart 非 pending 任务: A1");
    // onFinish non-running
    let mut p2 = planner(&[("A1", "A", true)], "auto");
    let err = p2.on_finish(0, true).unwrap_err();
    assert_eq!(err, "onFinish 非 running 任务: A1");
    // frozenRunning underflow impossible through API; verify state
    assert_eq!(p.scope_state("A").unwrap().normal_running, true);
    assert_eq!(p.scope_state("A").unwrap().snapshot_ready, false);
    p.on_finish(0, true).unwrap();
    assert_eq!(p.scope_state("A").unwrap().normal_running, false);
    assert_eq!(p.scope_state("A").unwrap().snapshot_ready, true);
    assert!(p.all_done());
    // nextRunnable on exhausted
    assert!(p.next_runnable().is_none());
}
