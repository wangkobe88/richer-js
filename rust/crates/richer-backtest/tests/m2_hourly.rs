//! M2 hourly pure functions tests (spec §4.3, Node test A1–A5 equivalents).

use std::collections::HashSet;

use richer_backtest::stats::hourly_pure::*;

fn iso(s: &str) -> String {
    richer_backtest::time_iso::to_iso_string(
        richer_backtest::time_iso::js_date_parse_ms(s),
    )
    .unwrap()
}

fn hour_ms(s: &str) -> f64 {
    richer_backtest::time_iso::js_date_parse_ms(s)
}

#[test]
fn a1_a2_bucketing() {
    let (by_hour, skipped) = bucket_tokens_by_hour(&[
        TokenHourRow {
            platform: Some("fourmeme".into()),
            discovered_at: Some(iso("2026-11-18T01:10:00Z")),
        },
        TokenHourRow {
            platform: Some("fourmeme".into()),
            discovered_at: Some(iso("2026-11-18T01:50:00Z")),
        },
        TokenHourRow {
            platform: Some("flap".into()),
            discovered_at: Some(iso("2026-11-18T02:20:00Z")),
        },
        TokenHourRow {
            platform: Some("flap".into()),
            discovered_at: None,
        },
    ]);
    assert_eq!(
        by_hour
            .get(hour_ms("2026-11-18T01:00:00Z"))
            .unwrap()
            .get("fourmeme"),
        2.0
    );
    assert_eq!(
        by_hour
            .get(hour_ms("2026-11-18T02:00:00Z"))
            .unwrap()
            .get("flap"),
        1.0
    );
    assert_eq!(skipped, 1);

    let set: HashSet<String> = ["0xt1".to_string()].into_iter().collect();
    let (gby, unplaced) = bucket_graduations_by_hour(
        &[
            GradHourRow {
                platform: Some("fourmeme".into()),
                token_address: Some("0xt1".into()),
                block_time: Some(iso("2026-11-18T04:00:00Z")),
            },
            GradHourRow {
                platform: Some("fourmeme".into()),
                token_address: Some("0xother".into()),
                block_time: Some(iso("2026-11-18T04:30:00Z")),
            },
            GradHourRow {
                platform: Some("flap".into()),
                token_address: Some("0xt1".into()),
                block_time: None,
            },
        ],
        &set,
    );
    let cell = gby
        .get(hour_ms("2026-11-18T04:00:00Z"))
        .unwrap()
        .get("fourmeme")
        .unwrap();
    assert_eq!((cell.total, cell.discovered), (2.0, 1.0));
    assert_eq!(unplaced, 1);
}

#[test]
fn a3_heat_thresholds() {
    assert_eq!(compute_heat_label("fourmeme", Some(150.0), Some(0.0)), Some("hot"));
    assert_eq!(compute_heat_label("fourmeme", Some(60.0), Some(0.0)), Some("active"));
    assert_eq!(compute_heat_label("fourmeme", Some(15.0), Some(0.0)), Some("calm"));
    assert_eq!(compute_heat_label("fourmeme", Some(14.0), Some(0.0)), Some("cold"));
    assert_eq!(compute_heat_label("gang", Some(12.0), Some(0.0)), Some("active"));
    assert_eq!(compute_heat_label("fourmeme", Some(12.0), Some(0.0)), Some("cold"));
    assert_eq!(compute_heat_label("gang", Some(0.0), Some(1.0)), Some("calm"));
    assert_eq!(compute_heat_label("total", Some(100.0), None), None);
    // spec Node examples
    assert_eq!(compute_heat_label("flap", Some(0.0), Some(6.0)), Some("hot"));
    assert_eq!(compute_heat_label("total", Some(0.0), Some(36.0)), Some("hot"));
    assert_eq!(compute_heat_label("x", Some(1.0), Some(1.0)), Some("cold"));
    // expandPlatforms
    assert_eq!(expand_platforms(Some("both")), vec!["fourmeme", "flap"]);
    assert_eq!(expand_platforms(Some("gang")), vec!["gang"]);
    assert_eq!(expand_platforms(Some("flap")), vec!["flap"]);
    assert_eq!(expand_platforms(Some("fourmeme")), vec!["fourmeme"]);
    assert_eq!(expand_platforms(Some("weird")), vec!["fourmeme"]);
    assert_eq!(expand_platforms(None), vec!["fourmeme"]);
}

#[test]
fn a4_hour_series_and_null_propagation() {
    let mut tby = TokensByHour::default();
    tby.buckets.push((
        hour_ms("2026-11-18T01:00:00Z"),
        HourPlatformCounts {
            entries: vec![("fourmeme".into(), 2.0)],
        },
    ));
    let mut gby = GradsByHour::default();
    gby.buckets.push((
        hour_ms("2026-11-18T01:00:00Z"),
        HourPlatformGrad {
            entries: vec![(
                "flap".into(),
                GradCounts {
                    total: 1.0,
                    discovered: 1.0,
                },
            )],
        },
    ));
    let failed = vec!["flap".to_string()];
    let hours = build_hour_series(
        hour_ms("2026-11-18T00:30:00Z"),
        hour_ms("2026-11-18T03:00:00Z"),
        &tby,
        &gby,
        &failed,
        None,
    );
    assert_eq!(hours.len(), 3);
    assert_eq!(hours[0].hour_start, "2026-11-18T00:00:00.000Z");
    assert_eq!(hours[1].hour_start, "2026-11-18T01:00:00.000Z");
    assert_eq!(hours[2].hour_start, "2026-11-18T02:00:00.000Z");
    let h1 = &hours[1];
    assert_eq!(h1.platform_cell("fourmeme").unwrap().new_tokens, 2.0);
    let flap = h1.platform_cell("flap").unwrap();
    assert_eq!(flap.grad_total, None);
    assert_eq!(flap.grad_discovered, None);
    assert_eq!(h1.total.grad_total, None);
    assert_eq!(h1.total.grad_discovered, None);
    assert_eq!(h1.heat_of("flap"), None);
    assert_eq!(h1.heat_of("total"), None);
    assert_eq!(h1.heat_of("fourmeme"), Some("cold"));
    // end <= start -> empty
    assert!(build_hour_series(1000.0, 1000.0, &tby, &gby, &failed, None).is_empty());

    // explicit platformList controls keys (even for empty hours)
    let hours2 = build_hour_series(
        hour_ms("2026-11-18T01:00:00Z"),
        hour_ms("2026-11-18T02:00:00Z"),
        &tby,
        &gby,
        &failed,
        Some(&["fourmeme".to_string(), "flap".to_string()]),
    );
    assert_eq!(hours2.len(), 1);
    assert_eq!(hours2[0].platforms.len(), 2);
    assert_eq!(hours2[0].platform_cell("flap").unwrap().new_tokens, 0.0);
    assert_eq!(hours2[0].platform_cell("flap").unwrap().grad_total, None);
}

fn mk(hour: u32, new_tokens: f64, grad: Option<f64>) -> HourPoint {
    let iso = format!("2026-11-18T{:02}:00:00.000Z", hour);
    let ms = hour_ms(&iso);
    HourPoint {
        hour_start: iso,
        hour_ms: ms,
        platforms: vec![(
            "fourmeme".to_string(),
            HourCell {
                new_tokens,
                grad_total: grad,
                grad_discovered: grad,
            },
        )],
        total: HourCell {
            new_tokens,
            grad_total: grad,
            grad_discovered: grad,
        },
        heat: Vec::new(),
    }
}

#[test]
fn a5_merge_buckets_and_summary() {
    let m4 = merge_hour_buckets(&[mk(10, 3.0, Some(0.0)), mk(11, 4.0, Some(0.0)), mk(12, 5.0, Some(0.0))], Some(4.0));
    assert_eq!(m4.len(), 2);
    assert_eq!(m4[0].hour_start, "2026-11-18T08:00:00.000Z");
    assert_eq!(m4[0].total.new_tokens, 7.0);
    assert_eq!(m4[1].hour_start, "2026-11-18T12:00:00.000Z");
    assert_eq!(m4[1].total.new_tokens, 5.0);

    // 1d cross-day does not merge
    let mut day2 = mk(1, 2.0, Some(0.0));
    day2.hour_start = "2026-11-19T01:00:00.000Z".into();
    day2.hour_ms = hour_ms(&day2.hour_start);
    let m24 = merge_hour_buckets(&[mk(23, 1.0, Some(0.0)), day2], Some(24.0));
    assert_eq!(m24.len(), 2);

    // null propagation
    let mn = merge_hour_buckets(&[mk(10, 8.0, None), mk(11, 8.0, Some(2.0))], Some(4.0));
    assert_eq!(mn[0].total.grad_total, None);
    assert_eq!(mn[0].platform_cell("fourmeme").unwrap().grad_total, None);

    // heat recomputed after merge: 35+35=70 -> active
    let mh = merge_hour_buckets(&[mk(10, 35.0, Some(0.0)), mk(11, 35.0, Some(0.0))], Some(4.0));
    assert_eq!(mh[0].heat_of("fourmeme"), Some("active"));

    // invalid hourStart rows skipped; granularity defaults
    let mut bad = mk(10, 1.0, Some(0.0));
    bad.hour_start = "not-a-date".into();
    let mg = merge_hour_buckets(&[bad, mk(11, 2.0, Some(0.0))], Some(0.0));
    assert_eq!(mg.len(), 1);
    assert_eq!(mg[0].total.new_tokens, 2.0);

    // buildSummary: Node example 3 buckets with failed flap
    let failed = vec!["flap".to_string()];
    let hours = vec![
        HourPoint {
            hour_start: "2026-11-18T01:00:00.000Z".into(),
            hour_ms: hour_ms("2026-11-18T01:00:00Z"),
            platforms: vec![
                (
                    "fourmeme".into(),
                    HourCell { new_tokens: 2.0, grad_total: Some(1.0), grad_discovered: Some(1.0) },
                ),
                (
                    "flap".into(),
                    HourCell { new_tokens: 0.0, grad_total: None, grad_discovered: None },
                ),
            ],
            total: HourCell { new_tokens: 2.0, grad_total: None, grad_discovered: None },
            heat: vec![
                ("fourmeme".into(), Some("cold")),
                ("flap".into(), None),
                ("total".into(), None),
            ],
        },
        HourPoint {
            hour_start: "2026-11-18T02:00:00.000Z".into(),
            hour_ms: hour_ms("2026-11-18T02:00:00Z"),
            platforms: vec![
                (
                    "fourmeme".into(),
                    HourCell { new_tokens: 0.0, grad_total: Some(0.0), grad_discovered: Some(0.0) },
                ),
                (
                    "flap".into(),
                    HourCell { new_tokens: 1.0, grad_total: None, grad_discovered: None },
                ),
            ],
            total: HourCell { new_tokens: 1.0, grad_total: None, grad_discovered: None },
            heat: vec![
                ("fourmeme".into(), Some("cold")),
                ("flap".into(), None),
                ("total".into(), None),
            ],
        },
        HourPoint {
            hour_start: "2026-11-18T03:00:00.000Z".into(),
            hour_ms: hour_ms("2026-11-18T03:00:00Z"),
            platforms: vec![
                (
                    "fourmeme".into(),
                    HourCell { new_tokens: 0.0, grad_total: Some(0.0), grad_discovered: Some(0.0) },
                ),
                (
                    "flap".into(),
                    HourCell { new_tokens: 0.0, grad_total: None, grad_discovered: None },
                ),
            ],
            total: HourCell { new_tokens: 0.0, grad_total: None, grad_discovered: None },
            heat: vec![
                ("fourmeme".into(), Some("cold")),
                ("flap".into(), None),
                ("total".into(), None),
            ],
        },
    ];
    let _ = failed;
    let platforms = vec!["fourmeme".into(), "flap".into()];
    let summary = build_summary(&hours, &platforms);
    assert_eq!(summary.platforms[0].0, "total");
    assert_eq!(summary.platforms[1].0, "fourmeme");
    assert_eq!(summary.total.new_tokens, 3.0);
    assert_eq!(summary.total.grad_total, None);
    let total_heat = summary.heat_counts.iter().find(|(k, _)| k == "total").unwrap();
    assert_eq!((total_heat.1.hot, total_heat.1.active, total_heat.1.calm, total_heat.1.cold), (0, 0, 0, 0));
    let fm_heat = summary.heat_counts.iter().find(|(k, _)| k == "fourmeme").unwrap();
    assert_eq!(fm_heat.1.cold, 3);
    assert!(summary.peak_hour.is_none());

    // peakHour: first peak wins tie; finite; null grad excluded
    let mut h_a = mk(10, 10.0, Some(2.0)); // 20
    h_a.hour_start = "2026-11-18T10:00:00.000Z".into();
    let mut h_b = mk(11, 13.0, Some(2.0)); // 23
    h_b.hour_start = "2026-11-18T11:00:00.000Z".into();
    let s2 = build_summary(&[h_a, h_b.clone()], &["fourmeme".into()]);
    let peak = s2.peak_hour.unwrap();
    assert_eq!(peak.hour_start, "2026-11-18T11:00:00.000Z");
    assert_eq!(peak.score, 23.0);
    // tie keeps earlier
    let mut h_c = mk(12, 13.0, Some(2.0));
    h_c.hour_start = "2026-11-18T12:00:00.000Z".into();
    let s3 = build_summary(&[h_b.clone(), h_c], &["fourmeme".into()]);
    assert_eq!(s3.peak_hour.unwrap().hour_start, "2026-11-18T11:00:00.000Z");
}
