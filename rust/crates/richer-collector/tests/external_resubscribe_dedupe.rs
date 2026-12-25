//! Regression tests for the Rust-only duplicate `eth_subscribe` window
//! (QA M4 external watcher N11 / supplier N1).
//!
//! In the pure client (`AnkrWsClient`), the transport `ready_state` can flip to
//! `WS_OPEN` before the host's first `pump` processes the queued `Open` event
//! and invokes `on_open`. If `add_subscription` sends on raw `WS_OPEN`, the
//! later `on_open -> resubscribe_all` sends the same subscription a second time
//! (duplicate ack / duplicate notifications). These deterministic fake-transport
//! tests lock the single-subscribe invariant across every lifecycle window.

mod external_support;

use std::rc::Rc;

use external_support::ws::{FakeClock, FakeTimerRuntime, FakeTransport};
use richer_collector::external_market::ankr_ws_client::{
    AnkrWsClient, AnkrWsClientConfig, ClientEvent, WS_CLOSED, WS_OPEN,
};
use richer_core::time::Clock;
use serde_json::{json, Value};

const START_MS: f64 = 1_700_000_000_000.0;

fn new_stack() -> (AnkrWsClient, FakeTransport, FakeTimerRuntime) {
    let clock = FakeClock::new(START_MS);
    let clock_dyn: Rc<dyn Clock> = Rc::new(clock.clone());
    let rt = FakeTimerRuntime::new(START_MS, clock);
    let ws = FakeTransport::new();
    let cfg = AnkrWsClientConfig::with_defaults("wss://rpc.example/ws/SECRET_NEVER_PRINTED");
    let client = AnkrWsClient::new(cfg, clock_dyn).expect("client construct");
    (client, ws, rt)
}

fn set_ready(ws: &mut FakeTransport, state: u8) {
    let w = ws.instances.last().expect("socket").clone();
    w.borrow_mut().ready_state = state;
}

fn frames(ws: &FakeTransport, socket_idx: usize) -> Vec<Value> {
    ws.instances[socket_idx]
        .borrow()
        .frames_sent
        .iter()
        .map(|s| serde_json::from_str::<Value>(s).expect("valid JSON frame"))
        .collect()
}

fn subscribe_frames(ws: &FakeTransport, socket_idx: usize) -> Vec<Value> {
    frames(ws, socket_idx)
        .into_iter()
        .filter(|f| f.get("method").and_then(|m| m.as_str()) == Some("eth_subscribe"))
        .collect()
}

fn ack_frame(id: &Value, sub_id: &str) -> String {
    json!({"jsonrpc": "2.0", "id": id.clone(), "result": sub_id}).to_string()
}

fn notification_frame(sub_id: &str, block: i64) -> String {
    json!({
        "jsonrpc": "2.0",
        "method": "eth_subscription",
        "params": {
            "subscription": sub_id,
            "result": {"blockNumber": format!("0x{block:x}"), "data": "0x"}
        }
    })
    .to_string()
}

fn notifications(client: &mut AnkrWsClient) -> Vec<(String, Value)> {
    std::mem::take(&mut client.events)
        .into_iter()
        .filter_map(|ev| match ev {
            ClientEvent::Notification(name, log) => Some((name, log)),
            _ => None,
        })
        .collect()
}

fn params_for(addr: &str, topics: &[&str]) -> Value {
    json!(["logs", {"address": addr, "topics": [topics]}])
}

#[test]
fn open_before_first_pump_add_subscription_sends_exactly_once() {
    // QA N11 / supplier N1 reproduction at the client layer: transport OPEN is
    // visible before the host pumps the transport Open event into `on_open`.
    let (mut client, mut ws, mut rt) = new_stack();
    client.connect(&mut ws, &mut rt);
    set_ready(&mut ws, WS_OPEN);
    assert!(client.is_open(&ws));
    assert_eq!(client.stats.connects, 0, "on_open has not been pumped yet");

    let params_a = params_for("0xaaa", &["0xt1", "0xt2"]);
    let params_b = params_for("0xbbb", &["0xt1"]);
    client.add_subscription("pool:0xaaa", Some(params_a.clone()), &mut ws, &mut rt);
    client.add_subscription("pool:0xbbb", Some(params_b.clone()), &mut ws, &mut rt);
    // Not sent before the socket's Open event is processed.
    assert_eq!(subscribe_frames(&ws, 0).len(), 0);
    assert_eq!(client.pending_count(), 0);

    // First host pump handles the queued Open event once.
    client.on_open(&mut ws, &mut rt);
    let subs = subscribe_frames(&ws, 0);
    assert_eq!(subs.len(), 2, "exactly one eth_subscribe per subscription");
    assert_eq!(subs[0]["method"], "eth_subscribe");
    assert_eq!(subs[0]["params"], params_a);
    assert_eq!(subs[1]["params"], params_b);

    // Re-adding the same name while in-flight joins the waiter without
    // emitting another subscribe frame.
    let dup_promise =
        client.add_subscription("pool:0xaaa", Some(params_a.clone()), &mut ws, &mut rt);
    assert_eq!(subscribe_frames(&ws, 0).len(), 2);

    // Ack both subscriptions; subscribe_acks stays 1 per subscription.
    client.on_message(&ack_frame(&subs[0]["id"], "0xs1"), &mut ws, &mut rt);
    client.on_message(&ack_frame(&subs[1]["id"], "0xs2"), &mut ws, &mut rt);
    assert_eq!(client.stats.subscribe_acks, 2);
    assert_eq!(client.pending_count(), 0);
    assert_eq!(
        client
            .promise_state(dup_promise)
            .and_then(|p| p.settled.clone()),
        Some(Ok(Value::String("0xs1".to_string())))
    );

    // Each real notification is delivered exactly once.
    client.on_message(&notification_frame("0xs1", 10), &mut ws, &mut rt);
    client.on_message(&notification_frame("0xs2", 11), &mut ws, &mut rt);
    let got = notifications(&mut client);
    assert_eq!(got.len(), 2);
    assert_eq!(got[0].0, "pool:0xaaa");
    assert_eq!(got[1].0, "pool:0xbbb");
    assert_eq!(client.stats.notifications, 2);
    assert_eq!(client.stats.unknown_notifications, 0);
    assert_eq!(subscribe_frames(&ws, 0).len(), 2);
}

#[test]
fn subscribe_before_open_sends_once_on_open() {
    let (mut client, mut ws, mut rt) = new_stack();
    client.connect(&mut ws, &mut rt);
    assert!(!client.is_open(&ws));
    let params = params_for("0xaaa", &["0xt1"]);
    client.add_subscription("pool:0xaaa", Some(params.clone()), &mut ws, &mut rt);
    assert_eq!(subscribe_frames(&ws, 0).len(), 0);

    set_ready(&mut ws, WS_OPEN);
    client.on_open(&mut ws, &mut rt);
    let subs = subscribe_frames(&ws, 0);
    assert_eq!(subs.len(), 1);
    assert_eq!(subs[0]["params"], params);

    client.on_message(&ack_frame(&subs[0]["id"], "0xs1"), &mut ws, &mut rt);
    client.on_message(&notification_frame("0xs1", 1), &mut ws, &mut rt);
    assert_eq!(client.stats.subscribe_acks, 1);
    assert_eq!(notifications(&mut client).len(), 1);
    assert_eq!(subscribe_frames(&ws, 0).len(), 1);
}

#[test]
fn subscribe_after_on_open_or_pump_sends_once() {
    let (mut client, mut ws, mut rt) = new_stack();
    client.connect(&mut ws, &mut rt);
    set_ready(&mut ws, WS_OPEN);
    // Normal first-pump open handling with no registered subscriptions yet.
    client.on_open(&mut ws, &mut rt);
    let events = std::mem::take(&mut client.events);
    assert!(matches!(events.first(), Some(ClientEvent::Open)));

    let params = params_for("0xaaa", &["0xt1"]);
    client.add_subscription("pool:0xaaa", Some(params.clone()), &mut ws, &mut rt);
    let subs = subscribe_frames(&ws, 0);
    assert_eq!(subs.len(), 1);
    assert_eq!(subs[0]["params"], params);

    // Adding the same subscription again after ack returns the cached sub id
    // and sends nothing.
    client.on_message(&ack_frame(&subs[0]["id"], "0xs1"), &mut ws, &mut rt);
    let p = client.add_subscription("pool:0xaaa", Some(params), &mut ws, &mut rt);
    assert_eq!(subscribe_frames(&ws, 0).len(), 1);
    assert_eq!(
        client.promise_state(p).and_then(|s| s.settled.clone()),
        Some(Ok(Value::String("0xs1".to_string())))
    );

    client.on_message(&notification_frame("0xs1", 1), &mut ws, &mut rt);
    assert_eq!(notifications(&mut client).len(), 1);
    assert_eq!(client.stats.subscribe_acks, 1);
}

#[test]
fn subscribe_after_first_pump_cycle_on_same_open_socket_stays_single() {
    // Equivalent to "pump 后订阅" at host level: transport Open was drained by
    // a pump cycle (on_open called once), then a subscription is added, then
    // further pump/timer activity.
    let (mut client, mut ws, mut rt) = new_stack();
    client.connect(&mut ws, &mut rt);
    set_ready(&mut ws, WS_OPEN);
    client.on_open(&mut ws, &mut rt);
    let open_events: Vec<ClientEvent> = std::mem::take(&mut client.events);
    assert!(matches!(open_events.first(), Some(ClientEvent::Open)));
    let params = params_for("0xaaa", &["0xt1", "0xt2"]);
    client.add_subscription("pool:0xaaa", Some(params.clone()), &mut ws, &mut rt);
    assert_eq!(subscribe_frames(&ws, 0).len(), 1);
    // Let timers run well past ping/heartbeat intervals: no resubscribe.
    let mut opt = Some(client);
    rt.advance(120_000.0, &mut opt, &mut ws);
    let client = opt.expect("client");
    assert_eq!(subscribe_frames(&ws, 0).len(), 1);
    assert!(client.events.iter().all(|e| !matches!(e, ClientEvent::Open)));
}

#[test]
fn reconnect_resubscribes_exactly_once() {
    let (mut client, mut ws, mut rt) = new_stack();
    client.connect(&mut ws, &mut rt);
    set_ready(&mut ws, WS_OPEN);
    client.on_open(&mut ws, &mut rt);
    let params = params_for("0xaaa", &["0xt1"]);
    client.add_subscription("pool:0xaaa", Some(params.clone()), &mut ws, &mut rt);
    let first = subscribe_frames(&ws, 0);
    assert_eq!(first.len(), 1);
    client.on_message(&ack_frame(&first[0]["id"], "0xs1"), &mut ws, &mut rt);
    assert_eq!(client.stats.subscribe_acks, 1);

    // Socket closes; teardown resets requested/open state and schedules reconnect.
    set_ready(&mut ws, WS_CLOSED);
    client.on_socket_close("1006", "", &mut ws, &mut rt);
    assert_eq!(client.stats.reconnects, 1);
    assert!(client.has_reconnect_timer());
    assert_eq!(subscribe_frames(&ws, 0).len(), 1, "no resend before reconnect");

    // Fire the reconnect timer: new socket created, still CONNECTING.
    let mut opt = Some(client);
    rt.advance(2_000.0, &mut opt, &mut ws);
    let mut client = opt.expect("client");
    assert_eq!(ws.instances.len(), 2);
    assert_eq!(subscribe_frames(&ws, 1).len(), 0);
    assert!(!client.is_open(&ws));

    // New socket opens: resubscribe exactly once on the new socket.
    set_ready(&mut ws, WS_OPEN);
    client.on_open(&mut ws, &mut rt);
    let second = subscribe_frames(&ws, 1);
    assert_eq!(second.len(), 1);
    assert_eq!(second[0]["method"], "eth_subscribe");
    assert_eq!(second[0]["params"], params);
    assert_eq!(client.stats.connects, 2);
    assert_eq!(client.stats.reconnects, 1);

    client.on_message(&ack_frame(&second[0]["id"], "0xs2"), &mut ws, &mut rt);
    client.on_message(&notification_frame("0xs2", 5), &mut ws, &mut rt);
    assert_eq!(client.stats.subscribe_acks, 2);
    let got = notifications(&mut client);
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].0, "pool:0xaaa");
    assert_eq!(subscribe_frames(&ws, 0).len(), 1);
    assert_eq!(subscribe_frames(&ws, 1).len(), 1);
}

#[test]
fn close_before_open_processed_then_reconnect_resubscribes_once() {
    // Transport OPEN (raw) + add_subscription, but the host never pumped the
    // Open event before the socket closed. Reconnect must still send once.
    let (mut client, mut ws, mut rt) = new_stack();
    client.connect(&mut ws, &mut rt);
    set_ready(&mut ws, WS_OPEN);
    let params = params_for("0xaaa", &["0xt1"]);
    client.add_subscription("pool:0xaaa", Some(params.clone()), &mut ws, &mut rt);
    assert_eq!(subscribe_frames(&ws, 0).len(), 0);

    set_ready(&mut ws, WS_CLOSED);
    client.on_socket_close("1006", "", &mut ws, &mut rt);
    let mut opt = Some(client);
    rt.advance(2_000.0, &mut opt, &mut ws);
    let mut client = opt.expect("client");
    assert_eq!(ws.instances.len(), 2);
    set_ready(&mut ws, WS_OPEN);
    client.on_open(&mut ws, &mut rt);
    let subs = subscribe_frames(&ws, 1);
    assert_eq!(subs.len(), 1);
    assert_eq!(subs[0]["params"], params);
    assert_eq!(subscribe_frames(&ws, 0).len(), 0);
    assert_eq!(client.stats.connects, 1);
    assert_eq!(client.stats.reconnects, 1);
}

#[test]
fn multiple_subscriptions_same_topic_different_params_keep_unique_keys() {
    let (mut client, mut ws, mut rt) = new_stack();
    client.connect(&mut ws, &mut rt);
    set_ready(&mut ws, WS_OPEN);
    client.on_open(&mut ws, &mut rt);

    let p_a = params_for("0xaaa", &["0xt1"]);
    let p_b = params_for("0xbbb", &["0xt1"]);
    let p_a_alt = params_for("0xaaa", &["0xt2"]);
    client.add_subscription("pool:0xaaa", Some(p_a.clone()), &mut ws, &mut rt);
    client.add_subscription("pool:0xbbb", Some(p_b.clone()), &mut ws, &mut rt);
    client.add_subscription("pool:0xaaa:alt", Some(p_a_alt.clone()), &mut ws, &mut rt);

    let subs = subscribe_frames(&ws, 0);
    assert_eq!(subs.len(), 3);
    let mut params_seen: Vec<Value> = subs.iter().map(|f| f["params"].clone()).collect();
    params_seen.sort_by(|a, b| a.to_string().cmp(&b.to_string()));
    let mut expected = vec![p_a, p_b, p_a_alt];
    expected.sort_by(|a, b| a.to_string().cmp(&b.to_string()));
    assert_eq!(params_seen, expected);

    for (i, frame) in subs.iter().enumerate() {
        client.on_message(
            &ack_frame(&frame["id"], &format!("0xs{i}")),
            &mut ws,
            &mut rt,
        );
    }
    assert_eq!(client.stats.subscribe_acks, 3);
    for i in 0..3 {
        client.on_message(
            &notification_frame(&format!("0xs{i}"), i as i64),
            &mut ws,
            &mut rt,
        );
    }
    let got = notifications(&mut client);
    assert_eq!(got.len(), 3);
    let mut names: Vec<String> = got.into_iter().map(|(n, _)| n).collect();
    names.sort();
    assert_eq!(
        names,
        vec![
            "pool:0xaaa".to_string(),
            "pool:0xaaa:alt".to_string(),
            "pool:0xbbb".to_string()
        ]
    );
}
