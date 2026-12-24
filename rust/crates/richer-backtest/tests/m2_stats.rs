//! M2 Stats tests: official FIFO PnL, tie-breakers, from_returns, getTrades
//! pagination, stats log format, round attribution A-F + dust divergence,
//! experiment attribution + reconcile, printTypeTable byte-exact.

use std::cell::RefCell;
use std::cmp::Ordering;

use richer_backtest::js_json::{self, JsonValue};
use richer_backtest::stats::compare::{compare_trades, sort_trades};
use richer_backtest::stats::pnl_fifo::{
    self, format_stats_written_line, TokenPnL, TradesPage, TradesPageError, TradesRepository,
};
use richer_backtest::stats::round_attribution::{
    self, attribute_experiment, attribute_rounds, format_experiment_summary_line,
    format_type_table, BuyClass, TypeAgg,
};
use richer_core::FixedClock;

fn jv(s: &str) -> JsonValue {
    js_json::parse_json(s).unwrap()
}

fn num(s: &str) -> JsonValue {
    JsonValue::String(s.to_string())
}

#[allow(clippy::too_many_arguments)]
fn trade_dir(
    addr: &str,
    dir: Option<&str>,
    input: &str,
    output: &str,
    created: &str,
    executed: Option<&str>,
    id: &str,
) -> JsonValue {
    let mut entries = vec![
        ("id".to_string(), JsonValue::String(id.to_string())),
        ("token_address".to_string(), JsonValue::String(addr.to_string())),
        ("input_amount".to_string(), num(input)),
        ("output_amount".to_string(), num(output)),
        ("trade_status".to_string(), JsonValue::String("success".into())),
        ("created_at".to_string(), JsonValue::String(created.to_string())),
    ];
    if let Some(d) = dir {
        entries.push(("trade_direction".to_string(), JsonValue::String(d.to_string())));
    }
    if let Some(e) = executed {
        entries.push(("executed_at".to_string(), JsonValue::String(e.to_string())));
    }
    JsonValue::Object(entries)
}

fn trade_full(
    addr: &str,
    dir: &str,
    input: &str,
    output: &str,
    created: &str,
    executed: Option<&str>,
    id: &str,
) -> JsonValue {
    let mut v = trade_dir(addr, Some(dir), input, output, created, executed, id);
    if let JsonValue::Object(entries) = &mut v {
        entries.push(("status".to_string(), JsonValue::String("success".into())));
        entries.push(("success".to_string(), JsonValue::Bool(true)));
    }
    v
}

const CREATED: &str = "2026-10-04T22:18:20+00:00";

fn close(a: f64, b: f64) -> bool {
    (a - b).abs() <= 1e-9 * a.abs().max(b.abs()).max(1.0)
}

#[test]
fn token_pnl_six_scenarios_and_nan_edges() {
    // 1. basic
    let trades = vec![
        trade_dir("0xT", Some("buy"), "0.4", "31688.0557", CREATED, Some("2026-10-04T22:18:20.417Z"), "a"),
        trade_dir("0xT", Some("sell"), "31688.0557", "0.2998", CREATED, Some("2026-10-04T22:18:20.420Z"), "b"),
    ];
    let p = pnl_fifo::calculate_token_pnl(&jv("\"0xT\""), &trades).unwrap();
    assert!(close(p.return_rate, -25.05));
    assert_eq!(p.total_spent, 0.4);
    assert_eq!(p.total_received, 0.2998);
    assert_eq!(p.remaining_cost, 0.0);

    // 2. oversell with no position
    let trades = vec![trade_dir("0xT", Some("sell"), "100", "0.5", CREATED, None, "a")];
    let p = pnl_fifo::calculate_token_pnl(&jv("\"0xT\""), &trades).unwrap();
    assert_eq!(p.return_rate, -50.0);
    assert_eq!(p.total_spent, 0.0);
    assert_eq!(p.total_received, 0.5);
    assert_eq!(p.remaining_cost, 0.0);

    // 3. zero-output buy skipped
    let trades = vec![
        trade_dir("0xT", Some("buy"), "0.5", "0", CREATED, None, "a"),
        trade_dir("0xT", Some("buy"), "0.1", "100", CREATED, None, "b"),
        trade_dir("0xT", Some("sell"), "100", "0.15", CREATED, None, "c"),
    ];
    let p = pnl_fifo::calculate_token_pnl(&jv("\"0xT\""), &trades).unwrap();
    assert_eq!(p.return_rate, 49.999999999999986);
    assert_eq!(p.total_spent, 0.1);
    assert_eq!(p.total_received, 0.15);
    assert_eq!(p.remaining_cost, 0.0);

    // 4. failed row filtered
    let mut trades = vec![
        trade_dir("0xT", Some("buy"), "0.2", "100", CREATED, None, "a"),
        trade_dir("0xT", Some("sell"), "100", "0.1", CREATED, None, "b"),
    ];
    if let JsonValue::Object(e) = &mut trades[1] {
        for (k, v) in e.iter_mut() {
            if k == "trade_status" {
                *v = JsonValue::String("failed".into());
            }
        }
    }
    let p = pnl_fifo::calculate_token_pnl(&jv("\"0xT\""), &trades).unwrap();
    assert_eq!(p.return_rate, 0.0);
    assert_eq!(p.total_spent, 0.2);
    assert_eq!(p.total_received, 0.0);
    assert_eq!(p.remaining_cost, 0.2);

    // 5. dust threshold 1e-8
    let trades = vec![
        trade_dir("0xT", Some("buy"), "1", "1", CREATED, None, "a"),
        trade_dir("0xT", Some("sell"), "0.999999995", "0.5", CREATED, None, "b"),
    ];
    let p = pnl_fifo::calculate_token_pnl(&jv("\"0xT\""), &trades).unwrap();
    assert_eq!(p.return_rate, -50.0);
    assert_eq!(p.total_spent, 1.0);
    assert_eq!(p.total_received, 0.5);
    assert_eq!(p.remaining_cost, 0.0);

    // 6. consecutive sells
    let trades = vec![
        trade_dir("0xT", Some("buy"), "0.2", "2000", CREATED, None, "a"),
        trade_dir("0xT", Some("sell"), "500", "0.10", CREATED, None, "b"),
        trade_dir("0xT", Some("sell"), "1500", "0.45", CREATED, None, "c"),
    ];
    let p = pnl_fifo::calculate_token_pnl(&jv("\"0xT\""), &trades).unwrap();
    assert_eq!(p.return_rate, 175.0);
    assert_eq!(p.total_spent, 0.2);
    assert_eq!(p.total_received, 0.55);
    assert_eq!(p.remaining_cost, 0.0);

    // direction fallback: trade_direction || direction || action; non-buy (null/unknown) goes sell
    let trades = vec![jv(&format!(
        r#"{{"token_address":"0xT","status":"success","action":"buy","input_amount":"0.1","output_amount":"100","trade_direction":"","created_at":"{}"}}"#,
        CREATED
    ))];
    let p = pnl_fifo::calculate_token_pnl(&jv("\"0xT\""), &trades).unwrap();
    assert_eq!(p.total_spent, 0.1);
    // unrecognized direction falls to sell branch
    let trades = vec![jv(&format!(
        r#"{{"token_address":"0xT","status":"success","trade_direction":"HOLD","input_amount":"100","output_amount":"0.3","created_at":"{}"}}"#,
        CREATED
    ))];
    let p = pnl_fifo::calculate_token_pnl(&jv("\"0xT\""), &trades).unwrap();
    assert_eq!(p.total_received, 0.3);
    assert_eq!(p.total_spent, 0.0);

    // parseFloat boundary: "0.5abc" -> 0.5 (official parseFloat), "abc" -> NaN propagates
    let trades = vec![
        trade_dir("0xT", Some("buy"), "0.5abc", "100", CREATED, None, "a"),
        trade_dir("0xT", Some("sell"), "100", "1", CREATED, None, "b"),
    ];
    let p = pnl_fifo::calculate_token_pnl(&jv("\"0xT\""), &trades).unwrap();
    assert_eq!(p.total_spent, 0.5);
    assert_eq!(p.return_rate, 100.0);
    let trades = vec![
        trade_dir("0xT", Some("buy"), "abc", "100", CREATED, None, "a"),
        trade_dir("0xT", Some("sell"), "100", "abc", CREATED, None, "b"),
    ];
    let p = pnl_fifo::calculate_token_pnl(&jv("\"0xT\""), &trades).unwrap();
    assert!(p.total_spent.is_nan());
    assert!(p.total_received.is_nan());
    assert!(p.return_rate.is_nan());
    // empty / wrong token -> null
    assert!(pnl_fifo::calculate_token_pnl(&jv("\"0xZ\""), &trades).is_none());
}

#[test]
fn tie_breaker_order_and_sell_first_counterexample() {
    // same created_at; executed_at decides buy before sell regardless return order
    let buy = trade_dir("0xT", Some("buy"), "0.4", "31688.0557", CREATED, Some("2026-10-04T22:18:20.417Z"), "zzzz");
    let sell = trade_dir("0xT", Some("sell"), "31688.0557", "0.2998", CREATED, Some("2026-10-04T22:18:20.420Z"), "aaaa");
    assert_eq!(compare_trades(&buy, &sell), Ordering::Less);
    let trades = vec![sell.clone(), buy.clone()];
    let p = pnl_fifo::calculate_token_pnl(&jv("\"0xT\""), &trades).unwrap();
    assert!(close(p.return_rate, -25.05));

    // reversed executed_at -> sell first (+74.95)
    let buy2 = trade_dir("0xT", Some("buy"), "0.4", "31688.0557", CREATED, Some("2026-10-04T22:18:20.420Z"), "aaaa");
    let sell2 = trade_dir("0xT", Some("sell"), "31688.0557", "0.2998", CREATED, Some("2026-10-04T22:18:20.417Z"), "zzzz");
    let p2 = pnl_fifo::calculate_token_pnl(&jv("\"0xT\""), &vec![buy2, sell2]).unwrap();
    assert!(close(p2.return_rate, 74.95), "{}", p2.return_rate);

    // executed_at missing falls back to Date(0); createdAt priority over executed_at
    let a = trade_dir("0xT", Some("buy"), "1", "1", "2026-10-04T22:18:21+00:00", Some("2026-10-04T22:18:20.000Z"), "a");
    let b = trade_dir("0xT", Some("sell"), "1", "1", "2026-10-04T22:18:20+00:00", Some("2026-10-04T22:18:25.000Z"), "b");
    assert_eq!(compare_trades(&a, &b), Ordering::Greater, "created_at primary");

    // id tie: lowercase UUIDs ordered by fixed codepoint order
    let u1 = trade_dir("0xT", Some("buy"), "1", "1", CREATED, None, "00000000-0000-0000-0000-00000000000b");
    let u2 = trade_dir("0xT", Some("buy"), "1", "1", CREATED, None, "00000000-0000-0000-0000-00000000000a");
    let sorted = sort_trades(&[u1, u2]);
    assert_eq!(sorted[0].get("id").unwrap().as_str().unwrap(), "00000000-0000-0000-0000-00000000000a");
    // missing id sorts as "undefined" (u < u? 'u' > '0')
    let missing = jv(r#"{"created_at":"2026-10-04T22:18:20+00:00"}"#);
    let zero = trade_dir("0xT", Some("buy"), "1", "1", CREATED, None, "00000000-0000-0000-0000-00000000000a");
    assert_eq!(compare_trades(&zero, &missing), Ordering::Less);
}

#[test]
fn from_returns_empty_and_quirk() {
    let returns = vec![
        TokenPnL { return_rate: 0.0, total_spent: 1.0, total_received: 1.2, remaining_cost: 0.0 },
        TokenPnL { return_rate: -10.0, total_spent: 2.0, total_received: 1.8, remaining_cost: 0.0 },
        TokenPnL { return_rate: 25.0, total_spent: 1.0, total_received: 0.0, remaining_cost: 1.25 },
    ];
    let st = pnl_fifo::calculate_stats_from_returns(&returns);
    assert_eq!(st.total_tokens, 3);
    assert_eq!(st.profit_count, 1);
    assert_eq!(st.loss_count, 1);
    assert_eq!(st.win_rate, 33.33333333333333);
    assert_eq!(st.total_return, 6.25);
    assert_eq!(st.bnb_change, 0.25);
    assert_eq!(st.total_spent, 4.0);
    assert_eq!(st.total_received, 4.25);

    let empty = pnl_fifo::calculate_stats_from_returns(&[]);
    assert_eq!(
        (empty.total_tokens, empty.profit_count, empty.loss_count, empty.win_rate, empty.total_return, empty.bnb_change, empty.total_spent, empty.total_received),
        (0, 0, 0, 0.0, 0.0, 0.0, 0.0, 0.0)
    );
    // totalSpent=0 -> totalReturn 0
    let z = pnl_fifo::calculate_stats_from_returns(&[TokenPnL {
        return_rate: 0.0,
        total_spent: 0.0,
        total_received: 0.5,
        remaining_cost: 0.0,
    }]);
    assert_eq!(z.total_return, 0.0);
    assert_eq!(z.bnb_change, 0.5);
}

struct FakeTradesRepo {
    pages: RefCell<Vec<TradesPage>>,
    calls: RefCell<Vec<(String, usize, usize, bool, bool)>>,
}

impl TradesRepository for FakeTradesRepo {
    fn select_page(
        &mut self,
        experiment_id: &str,
        offset: usize,
        limit: usize,
        order_created_at_asc: bool,
        order_id_asc: bool,
    ) -> TradesPage {
        self.calls.borrow_mut().push((
            experiment_id.to_string(),
            offset,
            limit,
            order_created_at_asc,
            order_id_asc,
        ));
        let mut pages = self.pages.borrow_mut();
        if pages.is_empty() {
            TradesPage { data: vec![], error: None }
        } else {
            pages.remove(0)
        }
    }
}

#[test]
fn get_trades_pagination_errors_and_orchestration() {
    let mut repo = FakeTradesRepo {
        pages: RefCell::new(vec![
            TradesPage {
                data: (0..1000).map(|i| jv(&format!(r#"{{"id":"{}","token_address":"0xT"}}"#, i))).collect(),
                error: None,
            },
            TradesPage {
                data: (0..50).map(|i| jv(&format!(r#"{{"id":"{}","token_address":"0xT"}}"#, i))).collect(),
                error: None,
            },
        ]),
        calls: RefCell::new(Vec::new()),
    };
    let rows = pnl_fifo::get_trades(&mut repo, "exp-1").unwrap();
    assert_eq!(rows.len(), 1050);
    let calls = repo.calls.borrow().clone();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0], ("exp-1".to_string(), 0, 1000, true, true));
    assert_eq!(calls[1], ("exp-1".to_string(), 1000, 1000, true, true));

    for code in ["42P01", "PGRST116"] {
        let mut repo = FakeTradesRepo {
            pages: RefCell::new(vec![TradesPage {
                data: vec![],
                error: Some(TradesPageError {
                    code: Some(code.to_string()),
                    message: "no table".into(),
                }),
            }]),
            calls: RefCell::new(Vec::new()),
        };
        assert_eq!(pnl_fifo::get_trades(&mut repo, "e").unwrap(), Vec::<JsonValue>::new());
    }
    let mut repo = FakeTradesRepo {
        pages: RefCell::new(vec![TradesPage {
            data: vec![],
            error: Some(TradesPageError {
                code: Some("500".into()),
                message: "boom".into(),
            }),
        }]),
        calls: RefCell::new(Vec::new()),
    };
    let err = pnl_fifo::get_trades(&mut repo, "e").unwrap_err();
    assert_eq!(err.0, "查询交易数据失败: boom");

    // calculate_experiment_stats empty
    let mut empty_repo = FakeTradesRepo {
        pages: RefCell::new(vec![TradesPage { data: vec![], error: None }]),
        calls: RefCell::new(Vec::new()),
    };
    let clock = FixedClock::from_i64(1_798_101_460_316);
    let st = pnl_fifo::calculate_experiment_stats(&mut empty_repo, "exp-1", &clock).unwrap();
    assert_eq!(st.to_json().stringify(), r#"{"tokenCount":0,"profitCount":0,"lossCount":0,"winRate":0,"totalReturn":0,"bnbChange":0,"totalSpent":0,"totalReceived":0,"calculatedAt":"2026-12-24T08:37:40.316Z"}"#);

    // calculate_experiment_stats multi-token, first-appearance order; failed-only token skipped
    let trades = vec![
        trade_full("0xA", "buy", "0.4", "100", CREATED, Some("2026-10-04T22:18:20.417Z"), "a1"),
        trade_full("0xA", "sell", "100", "0.2998", CREATED, Some("2026-10-04T22:18:20.420Z"), "a2"),
        trade_full("0xB", "buy", "1", "100", CREATED, None, "b1"),
        trade_full("0xB", "buy", "1", "100", CREATED, None, "b2"),
        trade_full("0xC", "sell", "100", "0.5", CREATED, None, "c1"),
    ];
    let mut repo = FakeTradesRepo {
        pages: RefCell::new(vec![TradesPage { data: trades, error: None }]),
        calls: RefCell::new(Vec::new()),
    };
    let st = pnl_fifo::calculate_experiment_stats(&mut repo, "exp-1", &clock).unwrap();
    assert_eq!(st.token_count, 3);
    assert_eq!(st.profit_count, 0);
    assert_eq!(st.loss_count, 2);
    assert!(close(st.win_rate, 0.0));
    assert!(close(st.total_spent, 2.4));
    // A received .2998 remaining 0; B received 0 remaining 2; C received .5 remaining 0
    assert!(close(st.total_received, 2.7998));
    assert!(close(st.bnb_change, 0.3998));
}

#[test]
fn stats_log_format_lines() {
    let st = pnl_fifo::ExperimentStats {
        token_count: 3,
        profit_count: 1,
        loss_count: 1,
        win_rate: 33.33333333333333,
        total_return: 6.25,
        bnb_change: 0.25,
        total_spent: 4.0,
        total_received: 4.25,
        calculated_at: "x".into(),
    };
    assert_eq!(
        format_stats_written_line(&st),
        "📊 收益统计已写入: 3 票 | 胜率 33.3% | 净额 +0.2500 BNB | 收益率 +6.25%"
    );
    let st2 = pnl_fifo::ExperimentStats {
        token_count: 2,
        profit_count: 1,
        loss_count: 1,
        win_rate: 50.0,
        total_return: -3.085,
        bnb_change: -0.1234,
        total_spent: 4.0,
        total_received: 3.8766,
        calculated_at: "x".into(),
    };
    assert_eq!(
        format_stats_written_line(&st2),
        "📊 收益统计已写入: 2 票 | 胜率 50.0% | 净额 -0.1234 BNB | 收益率 -3.08%"
    );
    // -0 is >= 0 -> '+' prefix and 0.0000
    let st3 = pnl_fifo::ExperimentStats {
        token_count: 1,
        profit_count: 0,
        loss_count: 0,
        win_rate: 0.0,
        total_return: -0.0,
        bnb_change: -0.0,
        total_spent: 1.0,
        total_received: 1.0,
        calculated_at: "x".into(),
    };
    assert_eq!(
        format_stats_written_line(&st3),
        "📊 收益统计已写入: 1 票 | 胜率 0.0% | 净额 +0.0000 BNB | 收益率 +0.00%"
    );
    assert_eq!(
        pnl_fifo::format_stats_failure_line("boom"),
        "回测结束 stats 计算失败（终态不受影响）: boom"
    );
}

#[test]
fn round_attribution_accident_cases_a_to_f() {
    let mut classify_ok = |_t: &JsonValue| Some(BuyClass { type_: "TypeA".into(), sym: None });

    // A
    let trades = vec![
        trade_full("0xA", "buy", "0.2", "1000", CREATED, Some("2026-10-04T22:18:20.001Z"), "a1"),
        trade_full("0xA", "sell", "1000", "0.15", CREATED, Some("2026-10-04T22:18:20.002Z"), "a2"),
        trade_full("0xA", "buy", "0.2", "800", CREATED, Some("2026-10-04T22:18:20.003Z"), "a3"),
        trade_full("0xA", "sell", "800", "0.28", CREATED, Some("2026-10-04T22:18:20.004Z"), "a4"),
    ];
    let r = attribute_rounds(&trades, &mut classify_ok);
    assert_eq!(r.rounds.len(), 2);
    assert!(close(r.rounds[0].pnl, -0.05));
    assert!(close(r.rounds[1].pnl, 0.08));
    assert!(close(r.token_pnl, 0.03));
    assert_eq!(r.rounds[0].type_, "TypeA");

    // B consecutive sells
    let trades = vec![
        trade_full("0xA", "buy", "0.2", "2000", CREATED, Some("2026-10-04T22:18:20.001Z"), "b1"),
        trade_full("0xA", "sell", "500", "0.10", CREATED, Some("2026-10-04T22:18:20.002Z"), "b2"),
        trade_full("0xA", "sell", "1500", "0.45", CREATED, Some("2026-10-04T22:18:20.003Z"), "b3"),
    ];
    let r = attribute_rounds(&trades, &mut classify_ok);
    assert_eq!(r.rounds.len(), 1);
    assert!(close(r.rounds[0].received, 0.55));
    assert!(close(r.rounds[0].pnl, 0.35));

    // C batch sell then re-add
    let trades = vec![
        trade_full("0xA", "buy", "0.2", "2000", CREATED, Some("2026-10-04T22:18:20.001Z"), "c1"),
        trade_full("0xA", "sell", "1000", "0.22", CREATED, Some("2026-10-04T22:18:20.002Z"), "c2"),
        trade_full("0xA", "buy", "0.2", "900", CREATED, Some("2026-10-04T22:18:20.003Z"), "c3"),
        trade_full("0xA", "sell", "1000", "0.18", CREATED, Some("2026-10-04T22:18:20.004Z"), "c4"),
        trade_full("0xA", "sell", "900", "0.24", CREATED, Some("2026-10-04T22:18:20.005Z"), "c5"),
    ];
    let r = attribute_rounds(&trades, &mut classify_ok);
    assert_eq!(r.rounds.len(), 2);
    assert!(close(r.rounds[0].received, 0.40));
    assert!(close(r.rounds[0].pnl, 0.20));
    assert!(close(r.rounds[1].received, 0.24));
    assert!(close(r.rounds[1].pnl, 0.04));
    assert!(close(r.token_pnl, 0.24));

    // D open position
    let trades = vec![
        trade_full("0xA", "buy", "0.2", "1000", CREATED, Some("2026-10-04T22:18:20.001Z"), "d1"),
        trade_full("0xA", "sell", "400", "0.05", CREATED, Some("2026-10-04T22:18:20.002Z"), "d2"),
    ];
    let r = attribute_rounds(&trades, &mut classify_ok);
    assert!(close(r.rounds[0].remaining_cost, 0.12));
    assert!(close(r.rounds[0].pnl, -0.03));
    assert!(close(r.token_pnl, -0.03));
    let off = pnl_fifo::calculate_token_pnl(&jv("\"0xA\""), &trades).unwrap();
    assert!(close(off.total_received + off.remaining_cost - off.total_spent, r.token_pnl));

    // E same second four trades, input shuffled, ids opposite to execution order
    let trades = vec![
        trade_full("0xA", "sell", "800", "0.28", CREATED, Some("2026-10-04T22:18:20.004Z"), "00000000-0000-0000-0000-000000000001"),
        trade_full("0xA", "buy", "0.2", "1000", CREATED, Some("2026-10-04T22:18:20.001Z"), "00000000-0000-0000-0000-000000000004"),
        trade_full("0xA", "sell", "1000", "0.15", CREATED, Some("2026-10-04T22:18:20.002Z"), "00000000-0000-0000-0000-000000000003"),
        trade_full("0xA", "buy", "0.2", "800", CREATED, Some("2026-10-04T22:18:20.003Z"), "00000000-0000-0000-0000-000000000002"),
    ];
    let r = attribute_rounds(&trades, &mut classify_ok);
    assert_eq!(r.rounds.len(), 2);
    assert!(close(r.rounds[0].pnl, -0.05));
    assert!(close(r.rounds[1].pnl, 0.08));
    let off = pnl_fifo::calculate_token_pnl(&jv("\"0xA\""), &trades).unwrap();
    assert!(close(off.return_rate, 0.03 / 0.4 * 100.0));

    // F classify null -> unknown; only trade_direction read
    let trades = vec![
        trade_full("0xA", "buy", "0.2", "100", CREATED, None, "f1"),
        trade_full("0xA", "sell", "100", "0.25", CREATED, None, "f2"),
        // missing trade_direction falls into sell branch (even with direction buy)
        jv(&format!(
            r#"{{"id":"f3","token_address":"0xA","status":"success","direction":"buy","input_amount":"50","output_amount":"0.1","created_at":"{}"}}"#,
            CREATED
        )),
    ];
    let mut classify_none = |_t: &JsonValue| -> Option<BuyClass> { None };
    let r = attribute_rounds(&trades, &mut classify_none);
    assert_eq!(r.rounds.len(), 1);
    assert_eq!(r.rounds[0].type_, "unknown");
    assert!(close(r.rounds[0].pnl, 0.05));
    // f3 has no queue -> token-level received only (not attributed to round)
    assert!(close(r.rounds[0].received, 0.25));
    assert!(close(r.rounds[0].pnl, 0.05));
    assert!(close(r.token_pnl, 0.15));
}

#[test]
fn dust_divergence_pinned_and_reconcile_throws() {
    let raw_sell = format!("{}", 1.0 - 5e-9);
    let trades = vec![
        trade_full("0xT", "buy", "1", "1", CREATED, Some("2026-10-04T22:18:20.001Z"), "a1"),
        trade_full("0xT", "sell", &raw_sell, "0.5", CREATED, Some("2026-10-04T22:18:20.002Z"), "a2"),
    ];
    let official = pnl_fifo::calculate_token_pnl(&jv("\"0xT\""), &trades).unwrap();
    assert_eq!(official.return_rate, -50.0);
    assert_eq!(official.remaining_cost, 0.0);
    let off_pnl = official.total_received + official.remaining_cost - official.total_spent;
    assert_eq!(off_pnl, -0.5);

    let mut classify = |_t: &JsonValue| Some(BuyClass { type_: "t".into(), sym: None });
    let mine = attribute_rounds(&trades, &mut classify);
    assert_eq!(mine.rounds[0].remaining_cost, 4.999999969612645e-9);
    assert_eq!(mine.rounds[0].pnl, -0.49999999500000003);
    assert_eq!(mine.token_pnl, -0.49999999500000003);
    let diff = (mine.token_pnl - off_pnl).abs();
    assert_eq!(diff, 4.999999969612645e-9);
    assert!(diff > 1e-9);

    // CLI reconcile throws on this divergence (fixed two thresholds)
    let err = attribute_experiment("exp123456", &trades, &[]).unwrap_err();
    assert!(err.0.starts_with("对账失败 exp12345 票 0xT：回合口径 -0.49999999500000003 ≠ 引擎官方 -0.5"), "{}", err.0);
}

#[test]
fn experiment_attribution_by_type_signals_and_mismatched_flags() {
    let trades = vec![
        trade_full("0xA", "buy", "0.2", "1000", CREATED, Some("2026-10-04T22:18:20.001Z"), "a1"),
        trade_full("0xA", "sell", "1000", "0.15", CREATED, Some("2026-10-04T22:18:20.002Z"), "a2"),
        trade_full("0xA", "buy", "0.2", "800", CREATED, Some("2026-10-04T22:18:20.004Z"), "a3"),
        trade_full("0xA", "sell", "800", "0.28", CREATED, Some("2026-10-04T22:18:20.005Z"), "a4"),
        trade_full("0xB", "buy", "0.1", "100", "2026-10-04T22:19:00.000Z", Some("2026-10-04T22:19:00.001Z"), "b1"),
        trade_full("0xB", "sell", "100", "0.12", "2026-10-04T22:19:01.000Z", Some("2026-10-04T22:19:01.001Z"), "b2"),
    ];
    let signals = vec![
        jv(r#"{"token_address":"0xA","token_symbol":"AAA","created_at":"2026-10-04T22:18:20.002999999+00:00","metadata":{"pointType":{"type":"TypeA"}}}"#),
        jv(r#"{"token_address":"0xA","token_symbol":"AAA","created_at":"2026-10-04T22:18:20.005+00:00","metadata":{"pointType":{"type":"TypeB"}}}"#),
        jv(r#"{"token_address":"0xB","token_symbol":"BBB","created_at":"2026-10-04T22:19:00.000Z","metadata":{"pointType":{"type":"TypeA"}}}"#),
    ];
    let res = attribute_experiment("exp-abcdef-1234", &trades, &signals).unwrap();
    assert_eq!(res.unmatched, 0);
    assert_eq!(res.by_type.len(), 2);
    // byType insertion order: TypeA then TypeB
    assert_eq!(res.by_type[0].0, "TypeA");
    assert_eq!(res.by_type[0].1.n, 2);
    assert_eq!(res.by_type[0].1.w, 1); // -0.05 no, +0.02 yes? B: .12-.1=.02 > EPS
    assert!(close(res.by_type[0].1.pnl, -0.03)); // -0.05 + 0.02
    assert!(close(res.by_type[0].1.cost, 0.3));
    assert_eq!(res.by_type[1].0, "TypeB");
    assert_eq!(res.by_type[1].1.n, 1);
    assert_eq!(res.by_type[1].1.w, 1);
    assert!(close(res.by_type[1].1.pnl, 0.08));
    assert_eq!(res.per_token.len(), 2);
    assert_eq!(res.st.total_tokens, 2);
    assert_eq!(res.st.profit_count, 2);
    assert_eq!(res.st.loss_count, 0);
    assert!(close(res.st.bnb_change, 0.05)); // A 0.03 + B 0.02

    // tolerance: diff exactly 3000ms -> unmatched; 2999ms matched
    let buy_signal = |ms: i64| {
        let ts = 1_791_152_300_000i64 + ms; // 2026-10-04T22:18:20Z
        let iso = richer_backtest::time_iso::to_iso_string(ts as f64).unwrap();
        jv(&format!(
            r#"{{"token_address":"0xA","token_symbol":"AAA","created_at":"{}","metadata":{{"pointType":{{"type":"TypeA"}}}}}}"#,
            iso
        ))
    };
    let one_buy = vec![trade_full("0xA", "buy", "0.2", "1000", "2026-10-04T22:18:20.000Z", None, "a1")];
    let at_3000 = attribute_experiment("exp-abcdef", &one_buy, &[buy_signal(3000)]).unwrap();
    assert_eq!(at_3000.unmatched, 1);
    assert_eq!(at_3000.by_type[0].0, "unknown");
    let at_2999 = attribute_experiment("exp-abcdef", &one_buy, &[buy_signal(2999)]).unwrap();
    assert_eq!(at_2999.unmatched, 0);
    assert_eq!(at_2999.by_type[0].0, "TypeA");

    // mismatched success flags
    let mut bad = trade_full("0xA", "buy", "1", "1", CREATED, None, "x");
    if let JsonValue::Object(e) = &mut bad {
        for (k, v) in e.iter_mut() {
            if k == "success" {
                *v = JsonValue::Bool(false);
            }
        }
    }
    let err = attribute_experiment("exp-1", &[bad], &[]).unwrap_err();
    assert_eq!(err.0, "成交成功字段不一致：1 行的 success 列 ≠ trade_status 列（请先核对数据）");
}

#[test]
fn print_type_table_matches_node_oracle() {
    let mut by_type: Vec<(String, TypeAgg)> = vec![
        (
            "normal".to_string(),
            TypeAgg { n: 3, w: 2, pnl: 0.1234, cost: 1.5, rois: vec![10.0, -5.0, 20.0] },
        ),
        (
            "market_maker_regular_pit".to_string(),
            TypeAgg { n: 2, w: 0, pnl: -0.05, cost: 0.4, rois: vec![-10.0, -15.0] },
        ),
    ];
    let expected = "\n回合口径分类型：\n类型                          | 回合  胜率 | 净额(B)    | 成本(B)  | ROI(净额/成本) | 逐轮中位 | 逐轮均值\nnormal                       |   3  67% |    +0.1234 |     1.50 |          8.23% | +  10.0% | +  8.33%\nmarket_maker_regular_pit     |   2   0% |    -0.0500 |     0.40 |        -12.50% |  -10.0% | -12.50%\n合计（回合口径）                   |   5  40% |    +0.0734 |     1.90 |          3.86% |";
    assert_eq!(format_type_table("回合口径分类型：", &by_type), expected);

    // NaN med/mean formatting (empty rois)
    by_type.push((
        "empty_rois".to_string(),
        TypeAgg { n: 1, w: 0, pnl: 0.0, cost: 0.0, rois: vec![] },
    ));
    let out = format_type_table("t", &by_type);
    assert!(out.contains("   NaN%"), "{}", out);
    assert!(out.contains("   NaN% |    NaN%"), "{}", out);

    let exp = attribute_experiment(
        "exp-1",
        &[trade_full("0xA", "buy", "0.2", "100", CREATED, None, "a"),
           trade_full("0xA", "sell", "100", "0.25", CREATED, None, "b")],
        &[jv(&format!(
            r#"{{"token_address":"0xA","token_symbol":"AAA","created_at":"{}","metadata":{{"pointType":{{"type":"TypeA"}}}}}}"#,
            CREATED
        ))],
    )
    .unwrap();
    let line = format_experiment_summary_line("exp-1", &exp);
    assert!(line.contains("━━ exp-1 ━━ 引擎官方：1 票 胜 1（100.0%）净额 +0.0500 B 收益率 25.00% ｜ 逐票对账全部通过 ｜ 买信号未匹配 0"), "{}", line);

    // merge_by_type
    let mut merged: Vec<(String, TypeAgg)> = Vec::new();
    round_attribution::merge_by_type(&mut merged, &exp.by_type);
    round_attribution::merge_by_type(&mut merged, &exp.by_type);
    assert_eq!(merged.len(), 1);
    assert_eq!(merged[0].1.n, 2);
    assert_eq!(merged[0].1.w, 2);
}
