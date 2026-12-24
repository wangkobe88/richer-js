//! B9 benchmark / memory smoke (manual):
//!   BENCH_ROWS=27000 cargo test --release -p richer-backtest --test m2_perf -- --ignored --nocapture

use std::time::Instant;

use richer_backtest::engine_load::{load_wss_ticks, EngineLoadConfig};
use richer_backtest::gzip;
use richer_backtest::logging::RecordingLogger;
use richer_backtest::runtime::RecordingSleeper;
use richer_backtest::tick_cache::codec::{TickCacheError, TickRow};
use richer_backtest::tick_cache::store;
use richer_backtest::tick_source::TickQueryClient;

struct UnusedClient;
impl TickQueryClient for UnusedClient {
    fn head_id(&mut self, _c: Option<&str>) -> Result<Option<f64>, TickCacheError> {
        Err(TickCacheError("not called in frozen bench".into()))
    }
    fn probe_chunk(
        &mut self,
        _c: Option<&str>,
        _p: &str,
        _q: &richer_backtest::tick_source::ProbeQuery,
    ) -> Result<Vec<f64>, TickCacheError> {
        Err(TickCacheError("not called in frozen bench".into()))
    }
    fn anchor_exists(&mut self, _c: Option<&str>, _id: f64) -> Result<bool, TickCacheError> {
        Err(TickCacheError("not called in frozen bench".into()))
    }
    fn count_fetch_chunk(
        &mut self,
        _c: Option<&str>,
        _q: &richer_backtest::tick_source::CountFetchQuery,
    ) -> Result<richer_backtest::tick_source::CountFetchPage, TickCacheError> {
        Err(TickCacheError("not called in frozen bench".into()))
    }
    fn keyset_page(
        &mut self,
        _c: Option<&str>,
        _q: &richer_backtest::tick_source::KeysetQuery,
    ) -> Result<Vec<TickRow>, TickCacheError> {
        Err(TickCacheError("not called in frozen bench".into()))
    }
}

fn synth_row(i: usize) -> TickRow {
    let id = i as f64 + 1.0;
    let token = if i % 2 == 0 { "0xaaaa" } else { "0xbbbb" };
    let block_number = 4_999_999f64 - (i as f64);
    let block_time = richer_backtest::time_iso::to_iso_string(
        1_797_234_600_000.0 + (i as f64) * 37.0,
    )
    .unwrap();
    let raw = format!(
        "{{\"id\":{},\"token_address\":\"{}\",\"trade_type\":\"{}\",\"trader_address\":\"0xtrader{}\",\"sender_address\":\"0xsender{}\",\"price_bnb\":0.00000{},\"price_usd\":0.000{},\"bnb_amount\":0.0{},\"token_amount\":{},\"block_number\":{},\"block_time\":\"{}\",\"tx_hash\":\"0x{:064x}\",\"log_index\":{},\"price_outlier\":false,\"platform\":\"{}\",\"quote_token\":null}}",
        id,
        token,
        if i % 2 == 0 { "buy" } else { "sell" },
        i % 97,
        i % 53,
        i % 999,
        i % 9999,
        i % 999,
        (i + 1) * 100,
        block_number,
        block_time,
        i + 1,
        i % 5,
        if i % 2 == 0 { "fourmeme" } else { "flap" },
    );
    TickRow::from_raw(raw).unwrap()
}

#[test]
#[ignore]
fn bench_engine_load_rows() {
    let rows_n: usize = std::env::var("BENCH_ROWS")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(27_000);
    let mut rows: Vec<TickRow> = (0..rows_n).map(synth_row).collect();
    let payload_bytes: usize = rows.iter().map(|r| r.raw.len() + 1).sum();
    let dir = std::env::temp_dir().join(format!(
        "richer-m2-perf-{}-{}",
        std::process::id(),
        rows_n
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let scope = dir.join("src-bench");
    let data_path = scope.join("fourmeme.jsonl.gz");
    let meta_path = scope.join("fourmeme.meta.json");
    let delta_path = scope.join("fourmeme.delta.jsonl");
    let saved_at = "2026-12-24T08:37:40.316Z";
    let t0 = Instant::now();
    let wr = store::write_sorted(
        &data_path,
        &meta_path,
        &mut rows,
        Some(&["0xaaaa".to_string(), "0xbbbb".to_string()]),
        Some(richer_backtest::tick_cache::codec::TICK_SELECT_COLUMNS),
        Some(&delta_path),
        saved_at,
    )
    .unwrap();
    let write_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let gz_size = std::fs::metadata(&data_path).unwrap().len();
    drop(rows);
    let t1 = Instant::now();
    let loaded = store::stream_read(&data_path, false, None).unwrap();
    let stream_read_ms = t1.elapsed().as_secs_f64() * 1000.0;
    assert_eq!(loaded.len(), wr.rows);
    drop(loaded);
    let logger = RecordingLogger::new();
    let sleeper = RecordingSleeper::new();
    let mut client = UnusedClient;
    let cfg = EngineLoadConfig {
        platforms: vec!["fourmeme".into()],
        addresses: vec!["0xaaaa".into(), "0xbbbb".into()],
        source_experiment_id: Some("src-bench".into()),
        tick_cache_scope_key: None,
        case_collection_id: None,
        token_address_filter: None,
        cache_enabled: true,
        force_refresh_cache: false,
        frozen_tick_cache: true,
        config_frozen_tick_cache: true,
        env_frozen: false,
        strip_sender_address: false,
        start_time_filter: None,
        end_time_filter: None,
        max_tick_rows: None,
        experiment_id: Some("bt-bench".into()),
    };
    let t2 = Instant::now();
    let outcome = load_wss_ticks(&mut client, &cfg, &dir, &logger, &sleeper, 1_798_101_460_316.0)
        .unwrap();
    let load_ms = t2.elapsed().as_secs_f64() * 1000.0;
    assert_eq!(outcome.ticks.len(), rows_n);
    println!(
        "BENCH rows={} payloadBytes={} gzipBytes={} writeMs={:.1} streamReadMs={:.1} frozenLoadMs={:.1} parsedPerRow=2",
        rows_n, payload_bytes, gz_size, write_ms, stream_read_ms, load_ms
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
#[ignore]
fn bench_gzip_stream_memory_shape() {
    let n = 16 * 1024 * 1024usize;
    let mut data = Vec::with_capacity(n);
    let pat = b"line-of-json-like-data-abcdefghijklmnopqrstuvwxyz-0123456789\n";
    while data.len() < n {
        let take = pat.len().min(n - data.len());
        data.extend_from_slice(&pat[..take]);
    }
    let t0 = Instant::now();
    let gz = gzip::gzip(&data);
    let enc_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let t1 = Instant::now();
    let out = gzip::gunzip(&gz).unwrap();
    let dec_ms = t1.elapsed().as_secs_f64() * 1000.0;
    assert_eq!(out.len(), data.len());
    assert!(out == data);
    println!(
        "BENCH_GZIP inputBytes={} gzipBytes={} encodeMs={:.1} decodeMs={:.1}",
        data.len(),
        gz.len(),
        enc_ms,
        dec_ms
    );
}
