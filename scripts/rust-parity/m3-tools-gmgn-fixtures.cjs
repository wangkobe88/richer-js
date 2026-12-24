#!/usr/bin/env node
'use strict';
/**
 * M3-T7 GMGN tools JS oracle fixture recorder:
 *   tools.gmgn_wallet_profiles  (build-gmgn-wallet-profiles.cjs under fake
 *     PostgREST + scripted GMGN API sandbox: exitCode/stdout/stderr/sleeps/
 *     queries/upserts/apiCalls)
 *   tools.gmgn_token_forensics  (gmgn-token-forensics.cjs under fake
 *     PostgREST + scripted GMGN API sandbox)
 *
 * Zero real DB / network / API key. Expected values come from the real JS
 * scripts under sandbox preloads. Deterministic (fixed Date / TZ=UTC).
 *
 * Usage:
 *   node scripts/rust-parity/m3-tools-gmgn-fixtures.cjs          # record
 *   node scripts/rust-parity/m3-tools-gmgn-fixtures.cjs --check  # byte compare
 */
process.env.TZ = 'UTC';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'analysis', 'tools');
const SPEC_REL = 'docs/rust-migration/specs/tools/analysis-tools.md';
const BASELINE_COMMIT = '093732b3';
const GENERATED_BY = 'scripts/rust-parity/m3-tools-gmgn-fixtures.cjs';
const FROZEN_NOW = 1767225600000; // 2026-01-01T00:00:00.000Z
const NOW_SEC = FROZEN_NOW / 1000;
const PROFILES_SCRIPT = path.join(ROOT, 'scripts', 'build-gmgn-wallet-profiles.cjs');
const FORENSICS_SCRIPT = path.join(ROOT, 'scripts', 'gmgn-token-forensics.cjs');
const PROFILES_SANDBOX = path.join(ROOT, 'scripts', 'rust-parity', 'm3-tools-gmgn-profiles-sandbox.cjs');
const FORENSICS_SANDBOX = path.join(ROOT, 'scripts', 'rust-parity', 'm3-tools-gmgn-forensics-sandbox.cjs');
const codec = require('./core-fixture-codec.cjs');
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// ── helpers ──
const W = (n) => '0x' + n.toString(16).padStart(40, '0');
const T = (n) => W(0x10000 + n);
const iso = (offMs) => new Date(FROZEN_NOW + offMs).toISOString();
const TICK_BT = iso(-3600 * 1000);
const ENV_KEY = { GMGN_API_KEY: 'test-key' };
const DAY_MS = 86400 * 1000;

function tick(id, token, sender, trader, bnb, opts = {}) {
  const row = {
    id,
    token_address: token,
    sender_address: sender,
    trader_address: trader,
    bnb_amount: bnb,
    trade_type: opts.trade_type !== undefined ? opts.trade_type : 'buy',
    block_time: opts.block_time !== undefined ? opts.block_time : TICK_BT,
  };
  return row;
}

function apiData(data) { return { type: 'data', data }; }
function apiErr(apiError, message) { return { type: 'error', apiError, message }; }
function apiTransport(message) { return { type: 'transport', message }; }

function buildProfilesCases() {
  const cases = [];

  // 1. dry-run default rank-by tokens + commit=false quirk + probe not called
  {
    const TA = T(1), TB = T(2), TC = T(3);
    const ticks = [
      tick(1, TA, W(1), W(99), 0.5),
      tick(2, TA, null, W(2), 0.2, { trade_type: 'sell' }),
      tick(3, TB, '', W(1), 0.3),
      tick(4, TC.toUpperCase(), W(1).toUpperCase(), null, 0.4),
      tick(5, TB, W(3), W(4), 0.004),
      tick(6, TB, W(4), null, 0.5, { trade_type: 'transfer' }),
      tick(7, TB, W(5), null, 0.6, { block_time: iso(-30 * DAY_MS) }),
      tick(8, TB, W(2), null, null),
      tick(9, null, W(2), null, 0.5),
      tick(10, TB, W(6), null, 0.7, { block_time: iso(-2 * DAY_MS) }),
      tick(11, TC, W(7), null, 0.8, { block_time: iso(-2 * DAY_MS) }),
      tick(12, TA, W(8), null, 0.15, { block_time: iso(-2 * DAY_MS) }),
      tick(13, TA, W(6), null, 0.1, { block_time: iso(-2 * DAY_MS) }),
      tick(14, TB, W(9), null, 0.5, { block_time: iso(-2 * DAY_MS) }),
    ];
    cases.push({
      id: 'gp_dry_rank_tokens',
      description: 'dry-run default tokens rank: sender||trader coalesce, token-case dedupe, min-bnb/trade_type/block_time filters, tie insertion order, commit=false quirk, probe skipped',
      args: ['--days', '14', '--commit', 'false'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_price_ticks: ticks, gmgn_wallet_profiles: [] },
      failures: { probe: { message: 'probe must not run in dry-run' } },
      apiResponses: {},
    });
  }

  // 2. rank-by trades + custom limit/min-bnb/period
  {
    const TA = T(1), TB = T(2);
    const ticks = [
      tick(1, TA, W(11), null, 0.5),
      tick(2, TB, W(11), null, 0.5),
      tick(3, TA, W(11), null, 0.5),
      tick(4, TA, W(12), null, 0.6),
      tick(5, TA, W(12), null, 0.6),
      tick(6, TA, W(12), null, 0.6),
      tick(7, TA, W(13), null, 1.0),
      tick(8, TA, W(13), null, 1.0),
      tick(9, TA, W(14), null, 0.49),
    ];
    cases.push({
      id: 'gp_dry_rank_trades_limit',
      description: 'rank-by trades with --limit 2 / --min-bnb 0.5 / --period 7d; tie keeps insertion order; coverage pct',
      args: ['--rank-by', 'trades', '--limit', '2', '--min-bnb', '0.5', '--period', '7d'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_price_ticks: ticks, gmgn_wallet_profiles: [] },
      apiResponses: {},
    });
  }

  // 3. rank-by bnb + --since-id path (gte id replaces block_time)
  {
    const TA = T(1), TB = T(2), TC = T(3);
    const old = iso(-100 * DAY_MS);
    const ticks = [
      tick(1, TA, W(21), null, 9.9, { block_time: TICK_BT }),
      tick(2, TA, W(21), null, 9.9, { block_time: TICK_BT }),
      tick(3, TA, W(22), null, 9.9, { block_time: TICK_BT }),
      tick(4, TA, W(22), null, 9.9, { block_time: TICK_BT }),
      tick(5, TB, W(21), null, 0.9, { block_time: old }),
      tick(6, TA, W(22), null, 0.8, { block_time: old }),
      tick(7, TB, W(21), null, 1.2, { block_time: old }),
      tick(8, TC, W(22), null, 0.3, { block_time: old }),
      tick(9, T(4), W(23), null, '0.7', { block_time: old }),
    ];
    cases.push({
      id: 'gp_dry_rank_bnb_since_id',
      description: 'rank-by bnb + --since-id 5 uses gte(id) instead of gt(block_time); numeric-string bnb_amount coerced',
      args: ['--rank-by', 'bnb', '--since-id', '5', '--days', '99', '--limit', '10'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_price_ticks: ticks, gmgn_wallet_profiles: [] },
      apiResponses: {},
    });
  }

  // 4. unvalidated --since-id / --max-ban quirk + unknown args ignored
  {
    const ticks = [tick(1, T(1), W(31), null, 0.5)];
    cases.push({
      id: 'gp_quirk_unvalidated_since_id_max_ban',
      description: '--since-id abc → NaN (falls back to block_time path), --max-ban xyz unvalidated, unknown args ignored',
      args: ['--since-id', 'abc', '--max-ban', 'xyz', '--unknown', 'foo', '--days', '7'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_price_ticks: ticks, gmgn_wallet_profiles: [] },
      apiResponses: {},
    });
  }

  // 5. empty ticks table
  cases.push({
    id: 'gp_empty_table',
    description: 'empty wss_price_ticks → scan newline + 0 rows + 无钱包 exit 0; zero sleeps',
    args: ['--days', '14'],
    env: ENV_KEY,
    clock: FROZEN_NOW,
    tables: { wss_price_ticks: [], gmgn_wallet_profiles: [] },
    failures: { probe: { message: 'probe must not run without commit' } },
    apiResponses: {},
  });

  // 6. rows returned but all skipped (missing wallet/token) → stat 0; rowsScanned counts them
  {
    const ticks = [
      tick(1, null, W(41), null, 0.5),
      tick(2, T(1), null, null, 0.5),
    ];
    cases.push({
      id: 'gp_only_skipped_rows',
      description: 'rows pass filters but token/wallet missing → rowsScanned=2, wallets=0, 无钱包 exit 0',
      args: ['--days', '14'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_price_ticks: ticks, gmgn_wallet_profiles: [] },
      apiResponses: {},
    });
  }

  // 7. 1001-row keyset pagination (2 pages; compact rows via --since-id)
  {
    const rows = [];
    for (let i = 1; i <= 1001; i++) {
      rows.push({
        id: i,
        token_address: T((i % 12) + 1),
        sender_address: W((i % 15) + 100),
        trader_address: null,
        bnb_amount: 0.05,
        trade_type: i % 2 === 0 ? 'sell' : 'buy',
      });
    }
    cases.push({
      id: 'gp_pagination_1001',
      description: '1001 rows → keyset page 1 (1000) + page 2 (1) with after_id=1000; two scan progress lines and sleeps',
      args: ['--since-id', '1', '--days', '14', '--limit', '10'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_price_ticks: rows, gmgn_wallet_profiles: [] },
      apiResponses: {},
    });
  }

  // 8. commit basic: 56 targets, fresh skip, strict > boundary, prev fetch_count, apiRow quirks, 50-row flush
  {
    const wallets = [];
    for (let i = 1; i <= 56; i++) wallets.push(W(500 + i));
    const ticks = wallets.map((w, idx) => ({
      id: idx + 1,
      token_address: T(1),
      sender_address: w,
      trader_address: null,
      bnb_amount: 0.1,
      trade_type: 'buy',
      block_time: TICK_BT,
    }));
    const freshSince = iso(-7 * DAY_MS);
    const existing = [
      { address: wallets[0], fetched_at: iso(-7 * DAY_MS + 1), fetch_count: 5 },
      { address: wallets[1], fetched_at: freshSince, fetch_count: 3 },
      { address: wallets[2], fetched_at: null, fetch_count: 0 },
      { address: wallets[3], fetched_at: iso(-400 * DAY_MS) },
      { address: wallets[4], fetched_at: iso(-400 * DAY_MS), fetch_count: '2' },
    ];
    const apiResponses = {
      [wallets[1]]: apiData({
        common: { tags: ['gmgn', 'kol'], created_at: 1700000000, fund_from_address: '0xABCDEF0000000000000000000000000000000001' },
        pnl_stat: { token_num: 293, winrate: 0.31 },
        buy: 23, sell: 551, realized_profit: -123.4, last_timestamp: 1760000000, native_balance_bnb: 0.5,
      }),
      [wallets[2]]: apiData({
        common: { tags: 'not-array', created_at: null, fund_from_address: '' },
        pnl_stat: { token_num: null, winrate: '' },
        buy: null, realized_profit: '123.5', last_timestamp: null, native_balance_bnb: 'abc',
      }),
      [wallets[3]]: apiData({
        common: { tags: ['a', 1, true, null], created_at: '1700000000', fund_from_address: '0xAbCd' },
        pnl_stat: {},
        buy: 0, sell: 0, realized_profit: 0, last_timestamp: 0, native_balance_bnb: 0,
      }),
      [wallets[4]]: apiData(null),
      [wallets[5]]: apiData('not-an-object'),
      [wallets[6]]: apiData({ common: null, pnl_stat: { token_num: 5, winrate: 0.5 }, buy: 1 }),
      [wallets[7]]: apiData([]),
    };
    cases.push({
      id: 'gp_commit_basic_inc',
      description: 'commit: fresh strict > skip, fetch_count || 0 + 1 (incl string quirk), apiRow num(null)=0 vs undefined=null, 50-row flush',
      args: ['--commit'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_price_ticks: ticks, gmgn_wallet_profiles: existing },
      apiResponses,
    });
  }

  // 9. commit: all targets fresh → todo 0
  {
    const wallets = [W(601), W(602), W(603)];
    const ticks = wallets.map((w, idx) => tick(idx + 1, T(1), w, null, 0.1));
    const existing = wallets.map((w) => ({ address: w, fetched_at: iso(-DAY_MS), fetch_count: 1 }));
    cases.push({
      id: 'gp_commit_fresh_all_skip',
      description: 'commit: all targets fresh → [inc] skip all, todo 0, no API calls, done exit 0',
      args: ['--commit'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_price_ticks: ticks, gmgn_wallet_profiles: existing },
      apiResponses: {},
    });
  }

  // 10. 429 retry then success (banStreak resets on success)
  {
    const w1 = W(701), w2 = W(702);
    const ticks = [
      tick(1, T(1), w1, null, 0.2),
      tick(2, T(2), w1, null, 0.2),
      tick(3, T(1), w2, null, 0.1),
    ];
    const apiResponses = {
      [w1]: [
        apiErr('RATE_LIMIT_EXCEEDED', 'slow down'),
        apiData({ common: { tags: ['gmgn'] }, pnl_stat: { token_num: 3, winrate: 0.2 }, buy: 1, sell: 2, realized_profit: 5, last_timestamp: 1760000000, native_balance_bnb: 1 }),
      ],
      [w2]: apiData({ common: { tags: [] }, pnl_stat: { token_num: 1, winrate: 0 }, buy: 0, sell: 0, realized_profit: -1, last_timestamp: 0, native_balance_bnb: 0 }),
    };
    cases.push({
      id: 'gp_rate_limit_retry_then_ok',
      description: '429 RATE_LIMIT_EXCEEDED → 30s pause + retry same wallet (i--), success resets banStreak; per-wallet interval sleeps',
      args: ['--commit', '--interval-ms', '50', '--max-ban', '5'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_price_ticks: ticks, gmgn_wallet_profiles: [] },
      apiResponses,
    });
  }

  // 11. 429 MAX_BAN → flush(true) + [stop] exit 2
  {
    const w1 = W(801), w2 = W(802);
    const ticks = [
      tick(1, T(1), w1, null, 0.2),
      tick(2, T(1), w2, null, 0.1),
    ];
    const apiResponses = {
      [w1]: apiData({ common: { tags: ['gmgn'] }, pnl_stat: { token_num: 7, winrate: 0.5 }, buy: 3, sell: 4, realized_profit: 10, last_timestamp: 1760000000, native_balance_bnb: 2 }),
      [w2]: [apiErr('RATE_LIMIT_BANNED', 'banned')],
    };
    cases.push({
      id: 'gp_rate_limit_max_ban_exit2',
      description: 'consecutive MAX_BAN=2 rate-limit rounds → best-effort flush(true) of pending rows, [stop], exit 2',
      args: ['--commit', '--interval-ms', '50', '--max-ban', '2'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_price_ticks: ticks, gmgn_wallet_profiles: [] },
      apiResponses,
    });
  }

  // 12. 429 MAX_BAN with stop flush failure swallowed → still exit 2, ok count remains
  {
    const w1 = W(811), w2 = W(812);
    const ticks = [
      tick(1, T(1), w1, null, 0.2),
      tick(2, T(1), w2, null, 0.1),
    ];
    const apiResponses = {
      [w1]: apiData({ common: { tags: [] }, pnl_stat: { token_num: 1, winrate: 0 }, buy: 1, sell: 1, realized_profit: 1, last_timestamp: 1, native_balance_bnb: 1 }),
      [w2]: [apiErr('RATE_LIMIT_BANNED', 'banned')],
    };
    cases.push({
      id: 'gp_rate_limit_max_ban_flush_fail_exit2',
      description: 'MAX_BAN stop flush(true) fails → .catch(()=>{}) swallowed; [stop] says 已落 1 行 although 0 landed; exit 2; stderr empty',
      args: ['--commit', '--interval-ms', '50', '--max-ban', '2'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_price_ticks: ticks, gmgn_wallet_profiles: [] },
      failures: { upsert: { atCalls: [1], message: 'boom' } },
      apiResponses,
    });
  }

  // 13. mid-loop flush(false) failure → exit 3 + two fatal stderr lines
  {
    const wallets = [];
    for (let i = 1; i <= 50; i++) wallets.push(W(900 + i));
    const ticks = wallets.map((w, idx) => tick(idx + 1, T(1), w, null, 0.1));
    cases.push({
      id: 'gp_loop_flush_fail_exit3',
      description: '50th success triggers flush(false) upsert failure → two [fatal] stderr lines (50 rows dropped), exit 3 (no progress for i=49, no sleep)',
      args: ['--commit', '--interval-ms', '50'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_price_ticks: ticks, gmgn_wallet_profiles: [] },
      failures: { upsert: { atCalls: [1], message: 'boom' } },
      apiResponses: {},
    });
  }

  // 14. final flush(true) failure → outer catch exit 1
  {
    const wallets = [W(951), W(952), W(953)];
    const ticks = wallets.map((w, idx) => tick(idx + 1, T(1), w, null, 0.1));
    cases.push({
      id: 'gp_final_flush_fail_exit1',
      description: 'final flush(true) upsert failure → outer catch [fatal] Error: ... exit 1 (not 3), pending rows not landed',
      args: ['--commit', '--interval-ms', '50'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_price_ticks: ticks, gmgn_wallet_profiles: [] },
      failures: { upsert: { atCalls: [1], message: 'final boom' } },
      apiResponses: {},
    });
  }

  // 15. fail ratio >20% → warn + exit 1; first 5 fail lines only
  {
    const wallets = [];
    for (let i = 1; i <= 6; i++) wallets.push(W(960 + i));
    const ticks = wallets.map((w, idx) => tick(idx + 1, T(1), w, null, 0.1));
    const apiResponses = {
      [wallets[0]]: apiTransport('net down'),
      [wallets[1]]: apiErr('INTERNAL_ERROR', 'oops'),
      [wallets[2]]: apiTransport('net down 2'),
      [wallets[3]]: apiErr('INTERNAL_ERROR', 'oops 2'),
      [wallets[4]]: apiTransport('net down 3'),
      [wallets[5]]: apiTransport('net down 4'),
    };
    cases.push({
      id: 'gp_fail_ratio_exit1',
      description: '6/6 API failures (transport + non-rate-limit apiError): only first 5 [fail] lines, fail ratio >20% → [warn] exit 1, stderr empty',
      args: ['--commit', '--interval-ms', '50'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_price_ticks: ticks, gmgn_wallet_profiles: [] },
      apiResponses,
    });
  }

  // 16. fail ratio exactly 0.2 → exit 0 (not > 20%)
  {
    const wallets = [];
    for (let i = 1; i <= 10; i++) wallets.push(W(970 + i));
    const ticks = wallets.map((w, idx) => tick(idx + 1, T(1), w, null, 0.1));
    const apiResponses = {
      [wallets[0]]: apiTransport('e1'),
      [wallets[1]]: apiTransport('e2'),
    };
    cases.push({
      id: 'gp_fail_ratio_boundary_ok',
      description: '2 fail / 10 todo = 0.2 (not >0.2) → no warn, exit 0; only last-progress fetch line at i=9',
      args: ['--commit', '--interval-ms', '50'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_price_ticks: ticks, gmgn_wallet_profiles: [] },
      apiResponses,
    });
  }

  // 17. commit probe error
  {
    const ticks = [tick(1, T(1), W(981), null, 0.1)];
    cases.push({
      id: 'gp_probe_error_commit',
      description: '--commit probe error → [fatal] Error: 表结构预检失败... exit 1 before scan',
      args: ['--commit'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_price_ticks: ticks, gmgn_wallet_profiles: [] },
      failures: { probe: { message: 'column "buy_count" does not exist' } },
      apiResponses: {},
    });
  }

  // 18. missing table error
  {
    const ticks = [tick(1, T(1), W(991), null, 0.1)];
    cases.push({
      id: 'gp_existing_table_missing',
      description: 'existingRows error matching /relation .* does not exist/ → dedicated migrations message exit 1',
      args: ['--commit'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_price_ticks: ticks, gmgn_wallet_profiles: [] },
      failures: { existing: { message: 'relation "public.gmgn_wallet_profiles" does not exist' } },
      apiResponses: {},
    });
  }

  // 19. generic existing error
  {
    const ticks = [tick(1, T(1), W(992), null, 0.1)];
    cases.push({
      id: 'gp_existing_generic_error',
      description: 'existingRows generic error → profiles 表读失败 exit 1',
      args: ['--commit'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_price_ticks: ticks, gmgn_wallet_profiles: [] },
      failures: { existing: { message: 'connection reset by peer' } },
      apiResponses: {},
    });
  }

  // 20. existing batch 2 failure (51 targets → batches 50 + 1)
  {
    const wallets = [];
    for (let i = 1; i <= 51; i++) wallets.push(W(1000 + i));
    const ticks = wallets.map((w, idx) => tick(idx + 1, T(1), w, null, 0.1));
    cases.push({
      id: 'gp_existing_batch_failure_at2',
      description: '51 targets → existing query batches 50+1; 2nd batch error → profiles 表读失败 exit 1 (no API calls)',
      args: ['--commit'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_price_ticks: ticks, gmgn_wallet_profiles: [] },
      failures: { existing: { atCalls: [2], message: 'batch2 boom' } },
      apiResponses: {},
    });
  }

  // 21. ticks page error → outer catch
  {
    cases.push({
      id: 'gp_ticks_error_at_page1',
      description: 'ticks page error → [fatal] Error: ticks 拉取失败: db timeout exit 1 (stdout header only)',
      args: [],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_price_ticks: [tick(1, T(1), W(1010), null, 0.1)], gmgn_wallet_profiles: [] },
      failures: { ticksPage: { atCalls: [1], message: 'db timeout' } },
      apiResponses: {},
    });
  }

  // 22. validation errors
  const validation = [
    ['gp_err_missing_api_key', ['--days', '14'], {}, 'GMGN_API_KEY 缺失（config/.env）'],
    ['gp_err_days_zero_first', ['--days', '0', '--limit', '0'], ENV_KEY, '--days 非法: 0'],
    ['gp_err_days_no_value', ['--days', '--commit'], ENV_KEY, '--days 非法: true'],
    ['gp_err_limit_nan', ['--limit', 'abc'], ENV_KEY, '--limit 非法: abc'],
    ['gp_err_min_bnb_neg', ['--min-bnb', '-0.5'], ENV_KEY, '--min-bnb 非法: -0.5'],
    ['gp_err_interval_zero', ['--interval-ms', '0'], ENV_KEY, '--interval-ms 非法: 0'],
    ['gp_err_refresh_days_bad', ['--refresh-days', 'foo'], ENV_KEY, '--refresh-days 非法: foo'],
    ['gp_err_rank_by', ['--rank-by', 'xyz'], ENV_KEY, '--rank-by 非法: xyz'],
    ['gp_err_period', ['--period', '1d'], ENV_KEY, '--period 非法: 1d'],
    ['gp_err_rank_by_flag_true', ['--rank-by', '--days', '7'], ENV_KEY, '--rank-by 非法: true'],
  ];
  for (const [id, args, env, msg] of validation) {
    cases.push({
      id,
      description: `top-level validation throw → Error: ${msg} exit 1`,
      args,
      env,
      clock: FROZEN_NOW,
      tables: { wss_price_ticks: [], gmgn_wallet_profiles: [] },
      apiResponses: {},
    });
  }

  return cases;
}

function fTick(id, token, side, sender, trader, bnb, price, btIso) {
  return {
    id,
    token_address: token,
    block_time: btIso,
    trade_type: side,
    sender_address: sender,
    trader_address: trader,
    bnb_amount: bnb,
    price_bnb: price,
  };
}

function profRow(address, o = {}) {
  return {
    address,
    tags: o.tags !== undefined ? o.tags : [],
    created_at_sec: o.created_at_sec !== undefined ? o.created_at_sec : null,
    token_num: o.token_num !== undefined ? o.token_num : null,
    realized_profit: o.realized_profit !== undefined ? o.realized_profit : null,
    winrate: o.winrate !== undefined ? o.winrate : null,
    last_active_sec: o.last_active_sec !== undefined ? o.last_active_sec : null,
  };
}

function buildForensicsCases() {
  const cases = [];
  const TOK = '0x' + 'ab'.repeat(20);
  const TOK2 = '0x' + 'cd'.repeat(20);
  const TOK3 = '0x' + 'ef'.repeat(20);
  const EVT_CREATE = (token, payload) => ({
    kind: 'token_create',
    token_address: token,
    block_time: '2025-12-31T23:50:00.000Z',
    payload,
    platform: 'flap',
  });

  // 1. full basic
  {
    const wA = '0x' + '11'.repeat(20);
    const wB = '0x' + '22'.repeat(20);
    const wC = '0x' + '33'.repeat(20);
    const wD = '0x' + '44'.repeat(20);
    const t0 = FROZEN_NOW - 600 * 1000; // 2025-12-31T23:50:00.000Z
    const at = (sec) => new Date(t0 + sec * 1000).toISOString();
    const ticks = [
      fTick(8, TOK, 'buy', wB, null, 0.04, '2.5e-9', at(35)),
      fTick(1, TOK, 'buy', wA, '0x' + '99'.repeat(20), 0.5, 1e-9, at(0)),
      fTick(4, TOK, 'buy', null, null, null, null, at(15)),
      fTick(2, TOK, 'sell', null, wB, 0.2, 1.1e-9, at(5)),
      fTick(7, TOK, 'sell', wA, null, 0.1, 0, at(30)),
      fTick(3, TOK, 'buy', wC.toUpperCase(), null, 0.03, '0', at(10)),
      fTick(6, TOK, 'buy', wA, null, 0.02, 1.3e-9, at(25)),
      fTick(5, TOK, 'other', wD, null, 0.1, 1.2e-9, at(20)),
    ];
    const profiles = [
      profRow(wA, { tags: ['gmgn', 'kol'], created_at_sec: NOW_SEC - 10 * 86400, token_num: 293, realized_profit: -50, winrate: 0.31, last_active_sec: NOW_SEC - 3600 }),
      profRow(wB, { tags: [], created_at_sec: NOW_SEC - 40 * 86400, token_num: null, realized_profit: null, winrate: null, last_active_sec: 0 }),
    ];
    cases.push({
      id: 'gf_basic_full',
      description: 'full forensics: events limit/no-order + first token_create print, ticks order/paging, shape (px.length>1), participants coalesce/lower/else-sell, profiles hit/miss, distribution, top15, topN JSON',
      args: ['--token', TOK],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: {
        wss_events: [
          { kind: 'token_quote_set', token_address: TOK, block_time: at(-5), payload: {}, platform: 'fourmeme' },
          EVT_CREATE(TOK, { name: 'Test Coin', symbol: 'TST' }),
        ],
        wss_price_ticks: ticks,
        gmgn_wallet_profiles: profiles,
      },
      apiResponses: {},
    });
  }

  // 2. distribution edges
  {
    const wallets = [];
    for (let i = 1; i <= 12; i++) wallets.push(W(2000 + i));
    const ticks = wallets.map((w, idx) => fTick(idx + 1, TOK2, 'buy', w, null, Number((0.60 - idx * 0.05).toFixed(2)), 1e-9, iso(-1000 + idx * 1000)));
    const T1 = NOW_SEC - 100;
    const T2 = NOW_SEC - 200;
    const T3 = NOW_SEC - 300;
    const profiles = [
      profRow(wallets[0], { tags: ['gmgn'], token_num: 10, realized_profit: 0, winrate: 0, created_at_sec: NOW_SEC - 30 * 86400, last_active_sec: T1 }),
      profRow(wallets[1], { tags: ['gmgn_go', 'x'], token_num: 20, realized_profit: -2000, winrate: 0.5, created_at_sec: NOW_SEC - 30 * 86400 - 1, last_active_sec: T1 }),
      profRow(wallets[2], { tags: ['arbitrager'], token_num: 30, realized_profit: -2001, winrate: 1, created_at_sec: NOW_SEC - 10 * 86400, last_active_sec: T1 }),
      profRow(wallets[3], { tags: ['other'], token_num: 40, realized_profit: -100, winrate: null, created_at_sec: 0, last_active_sec: T1 }),
      profRow(wallets[4], { tags: null, token_num: 50, realized_profit: 500, winrate: 0.25, created_at_sec: null, last_active_sec: T2 }),
      profRow(wallets[5], { tags: [], token_num: null, realized_profit: -5e9, winrate: '0.3', created_at_sec: '123', last_active_sec: T2 }),
      profRow(wallets[6], { tags: ['x'], token_num: '15', realized_profit: null, winrate: 0.2, created_at_sec: NOW_SEC - 5 * 86400, last_active_sec: T3 }),
      profRow(wallets[7], { tags: ['gmgn'], token_num: 60, realized_profit: 123.6, winrate: 0.7, created_at_sec: NOW_SEC - 20 * 86400, last_active_sec: T3 }),
      profRow(wallets[8], { tags: [], token_num: 70, realized_profit: -50, winrate: 0.1, created_at_sec: NOW_SEC - 1, last_active_sec: T2 }),
      // wallets[9] miss
      profRow(wallets[10], { tags: ['gmgn'], token_num: 90, realized_profit: -2, winrate: 0, created_at_sec: NOW_SEC - 15 * 86400, last_active_sec: null }),
      profRow(wallets[11], { tags: ['arbitrager'], token_num: 100, realized_profit: 1000, winrate: 0.5, created_at_sec: NOW_SEC - 25 * 86400, last_active_sec: '1767000000' }),
    ];
    cases.push({
      id: 'gf_distribution_edges',
      description: 'distribution edges: lower median/p90, small-loser (-2000,0] bounds, young ≤30d boundary, string/non-finite filtering, same-second groups ≥3 order, winrate 0~1, token_create payload null',
      args: ['--token', TOK2],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: {
        wss_events: [{
          kind: 'token_create', token_address: TOK2,
          block_time: '2025-12-31T23:00:00.000Z', payload: null, platform: 'fourmeme',
        }],
        wss_price_ticks: ticks,
        gmgn_wallet_profiles: profiles,
      },
      apiResponses: {},
    });
  }

  // 3. top15 vs topN difference + all-miss distribution
  {
    const wallets = [];
    for (let i = 1; i <= 16; i++) wallets.push(W(2100 + i));
    const buys = [0.20, 0.19, 0.123456, 0.18, 0.17, 0.16, 0.15, 0.14, 0.13, 0.12, 0.05, 0.05, 0.05, 0.05, 0.05, 0.05];
    const ticks = [];
    let id = 1;
    for (let i = 0; i < 16; i++) {
      ticks.push(fTick(id++, TOK3, 'buy', wallets[i], null, buys[i], 1e-9, iso(-100000 + i * 1000)));
    }
    for (let i = 10; i < 16; i++) {
      ticks.push(fTick(id++, TOK3, 'sell', wallets[i], null, 1.0, 1e-9, iso(-50000 + i * 1000)));
    }
    cases.push({
      id: 'gf_top15_vs_topn_all_miss',
      description: 'top15 ordered by buy+sell vs anchor topN by buy only; all profiles miss → hit 0 distribution; bnb toFixed(4) rounding; selected=10 profiled=0',
      args: ['--token', TOK3],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: {
        wss_events: [EVT_CREATE(TOK3, { name: 'Top', symbol: 'TOP' })],
        wss_price_ticks: ticks,
        gmgn_wallet_profiles: [],
      },
      apiResponses: {},
    });
  }

  // 4. anchor window boundary
  {
    const wA = W(2201), wB = W(2202);
    const hi = FROZEN_NOW;
    const lo = hi - 60 * 1000;
    const ticks = [
      fTick(1, TOK, 'buy', wA, null, 0.10, 1e-9, new Date(lo - 1).toISOString()),
      fTick(2, TOK, 'buy', wA, null, 0.20, 1.1e-9, new Date(lo).toISOString()),
      fTick(3, TOK, 'sell', wB, null, 0.05, 0.9e-9, new Date(hi - 30000).toISOString()),
      fTick(4, TOK, 'buy', wB, null, 0.30, 1.2e-9, new Date(hi).toISOString()),
      fTick(5, TOK, 'buy', wA, null, 0.40, 1.3e-9, new Date(hi + 1).toISOString()),
      fTick(6, TOK, 'buy', wB, null, 0.50, 1.4e-9, new Date(hi - 3600 * 1000).toISOString()),
    ];
    cases.push({
      id: 'gf_anchor_window',
      description: '--anchor + --window 60: closed [lo, hi] filter; exact lo/hi included, ±1ms excluded; annotation line',
      args: ['--token', TOK, '--anchor', '2026-01-01T00:00:00Z', '--window', '60'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: {
        wss_events: [EVT_CREATE(TOK, { name: 'Anchor', symbol: 'ANC' })],
        wss_price_ticks: ticks,
        gmgn_wallet_profiles: [profRow(wA, { tags: ['gmgn'], token_num: 5, realized_profit: -1, winrate: 0.2, created_at_sec: NOW_SEC - 86400, last_active_sec: NOW_SEC })],
      },
      apiResponses: {},
    });
  }

  // 5. anchor without window → no filter quirk
  {
    const wA = W(2211);
    const ticks = [
      fTick(1, TOK, 'buy', wA, null, 0.10, 1e-9, iso(-3600 * 1000)),
      fTick(2, TOK, 'buy', wA, null, 0.20, 1.1e-9, iso(-1000)),
    ];
    cases.push({
      id: 'gf_anchor_no_window_quirk',
      description: '--anchor supplied without --window → no filtering, no 锚窗 line (JS quirk)',
      args: ['--token', TOK, '--anchor', '2026-01-01T00:00:00Z'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: {
        wss_events: [EVT_CREATE(TOK, { name: 'A', symbol: 'A' })],
        wss_price_ticks: ticks,
        gmgn_wallet_profiles: [],
      },
      apiResponses: {},
    });
  }

  // 6. window without anchor (+ unknown args ignored)
  {
    const wA = W(2221);
    const ticks = [
      fTick(1, TOK, 'buy', wA, null, 0.10, 1e-9, iso(-3600 * 1000)),
      fTick(2, TOK, 'buy', wA, null, 0.20, 1.1e-9, iso(-1000)),
    ];
    cases.push({
      id: 'gf_window_no_anchor_unknown_args',
      description: '--window without --anchor → no filter; unknown args ignored',
      args: ['--token', TOK, '--window', '60', '--foo', 'bar', '--baz'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: {
        wss_events: [EVT_CREATE(TOK, { name: 'A', symbol: 'A' })],
        wss_price_ticks: ticks,
        gmgn_wallet_profiles: [],
      },
      apiResponses: {},
    });
  }

  // 7. negative window quirk
  {
    const wA = W(2231);
    const ticks = [fTick(1, TOK, 'buy', wA, null, 0.10, 1e-9, iso(-3600 * 1000))];
    cases.push({
      id: 'gf_negative_window_quirk',
      description: '--window -5 (not >0) + anchor → no filtering, no 锚窗 line',
      args: ['--token', TOK, '--anchor', '2026-01-01T00:00:00Z', '--window', '-5'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: {
        wss_events: [],
        wss_price_ticks: ticks,
        gmgn_wallet_profiles: [],
      },
      apiResponses: {},
    });
  }

  // 8. anchor window empties ticks → TypeError after 盘面
  {
    const wA = W(2241);
    const ticks = [fTick(1, TOK, 'buy', wA, null, 0.10, 1e-9, iso(-3600 * 1000))];
    cases.push({
      id: 'gf_anchor_empty_window',
      description: 'anchor window excludes all ticks → 锚窗 0 行 + 盘面 0 笔 then TypeError on ticks[0].block_time.slice; exit 1',
      args: ['--token', TOK, '--anchor', '2026-01-01T00:00:00Z', '--window', '10'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_events: [], wss_price_ticks: ticks, gmgn_wallet_profiles: [] },
      apiResponses: {},
    });
  }

  // 9. invalid anchor with window → RangeError
  {
    const wA = W(2251);
    const ticks = [fTick(1, TOK, 'buy', wA, null, 0.10, 1e-9, iso(-3600 * 1000))];
    cases.push({
      id: 'gf_anchor_invalid_with_window',
      description: 'invalid anchor + window>0 → hi=NaN → filter empties ticks → new Date(NaN).toISOString RangeError; exit 1; 票 line only',
      args: ['--token', TOK, '--anchor', 'not-a-date', '--window', '60'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: {
        wss_events: [EVT_CREATE(TOK, { name: 'R', symbol: 'R' })],
        wss_price_ticks: ticks,
        gmgn_wallet_profiles: [],
      },
      apiResponses: {},
    });
  }

  // 10. no ticks (with payload null create print)
  cases.push({
    id: 'gf_no_ticks_exit1',
    description: 'no ticks → 票 line (payload null → empty name/symbol) + 无 ticks exit 1, stderr empty',
    args: ['--token', TOK],
    env: ENV_KEY,
    clock: FROZEN_NOW,
    tables: {
      wss_events: [{
        kind: 'token_create', token_address: TOK, block_time: '2025-12-31T23:00:00.000Z',
        payload: null, platform: 'flap',
      }],
      wss_price_ticks: [],
      gmgn_wallet_profiles: [],
    },
    apiResponses: {},
  });

  // 11. no events + no ticks
  cases.push({
    id: 'gf_no_events_no_ticks',
    description: 'no events & no ticks → stdout only 无 ticks, exit 1',
    args: ['--token', TOK],
    env: ENV_KEY,
    clock: FROZEN_NOW,
    tables: { wss_events: [], wss_price_ticks: [], gmgn_wallet_profiles: [] },
    apiResponses: {},
  });

  // 12. invalid token cases
  cases.push({
    id: 'gf_invalid_token_missing',
    description: 'missing --token → top-level Error: --token <0x…40hex> 必填 exit 1',
    args: [],
    env: ENV_KEY,
    clock: FROZEN_NOW,
    tables: { wss_events: [], wss_price_ticks: [], gmgn_wallet_profiles: [] },
    apiResponses: {},
  });
  cases.push({
    id: 'gf_invalid_token_short',
    description: 'short --token → top-level Error exit 1',
    args: ['--token', '0x1234'],
    env: ENV_KEY,
    clock: FROZEN_NOW,
    tables: { wss_events: [], wss_price_ticks: [], gmgn_wallet_profiles: [] },
    apiResponses: {},
  });

  // 13. uppercase token lowercased
  {
    const wA = W(2261);
    const ticks = [fTick(1, TOK, 'buy', wA, null, 0.10, 1e-9, iso(-1000))];
    cases.push({
      id: 'gf_token_uppercase',
      description: 'uppercase --token lowercased (+0X prefix) → query eq lower token',
      args: ['--token', TOK.toUpperCase()],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: {
        wss_events: [EVT_CREATE(TOK, { name: 'Up', symbol: 'UP' })],
        wss_price_ticks: ticks,
        gmgn_wallet_profiles: [],
      },
      apiResponses: {},
    });
  }

  // 14. fetch-miss top20 + row quirks + fail-continue
  {
    const wallets = [];
    for (let i = 0; i < 22; i++) wallets.push(W(2300 + i));
    const ticks = wallets.map((w, idx) => fTick(idx + 1, TOK, 'buy', w, null, Number(((22 - idx) * 0.1).toFixed(1)), 1e-9, iso(-100000 + idx * 100)));
    const apiResponses = {
      [wallets[0]]: apiData({
        common: { tags: [7, 't'], created_at: null, fund_from_address: '0xABC' },
        pnl_stat: { token_num: 12, winrate: 0.4 },
        buy: null, sell: 5, realized_profit: '-50', last_timestamp: 1767000000,
      }),
      [wallets[1]]: apiErr('RATE_LIMIT_EXCEEDED', 'rate limited cap'),
      [wallets[2]]: apiData({}),
      [wallets[3]]: apiData({ common: { tags: 'raw-string' }, pnl_stat: null, buy: 1 }),
      [wallets[4]]: apiTransport('socket hang up'),
      [wallets[5]]: apiErr('INTERNAL', ''),
    };
    cases.push({
      id: 'gf_fetch_miss_top20',
      description: '--fetch-miss: miss sorted by buy+sell top20 only; API success/err/empty-message fail; upsert fail on call2; raw tags/fund_from_address not lowered; fetch_count=1; 400ms sleeps; prof updated for stats',
      args: ['--token', TOK, '--fetch-miss'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_events: [EVT_CREATE(TOK, { name: 'Miss', symbol: 'MISS' })], wss_price_ticks: ticks, gmgn_wallet_profiles: [] },
      failures: { upsert: { atCalls: [2], message: 'upsert denied' } },
      apiResponses,
    });
  }

  // 15. --fetch-miss true (string) quirk → false
  {
    const wA = W(2401);
    const ticks = [fTick(1, TOK, 'buy', wA, null, 0.10, 1e-9, iso(-1000))];
    cases.push({
      id: 'gf_fetch_miss_string_true_quirk',
      description: '--fetch-miss true (value) → arg is string "true" ≠ true → FETCH_MISS false; no API calls; hint 可 --fetch-miss 补',
      args: ['--token', TOK, '--fetch-miss', 'true'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_events: [], wss_price_ticks: ticks, gmgn_wallet_profiles: [] },
      apiResponses: {},
    });
  }

  // 16. --fetch-miss with no misses → no 补拉
  {
    const wA = W(2451);
    const ticks = [fTick(1, TOK, 'buy', wA, null, 0.10, 1e-9, iso(-1000))];
    cases.push({
      id: 'gf_fetch_miss_all_hit',
      description: '--fetch-miss but all wallets hit profiles → no [fetch-miss] line, no API calls, no sleeps',
      args: ['--token', TOK, '--fetch-miss'],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: {
        wss_events: [],
        wss_price_ticks: ticks,
        gmgn_wallet_profiles: [profRow(wA, { tags: ['gmgn'], token_num: 3, realized_profit: 1, winrate: 0.5, created_at_sec: NOW_SEC - 86400, last_active_sec: NOW_SEC })],
      },
      apiResponses: {},
    });
  }

  // 17. events query error swallowed
  {
    const wA = W(2461);
    const ticks = [fTick(1, TOK, 'buy', wA, null, 0.10, 1e-9, iso(-1000))];
    cases.push({
      id: 'gf_events_error_swallowed',
      description: 'wss_events query error swallowed ({data} only): no 票 line, ticks/profiles still work, exit 0',
      args: ['--token', TOK],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: {
        wss_events: [EVT_CREATE(TOK, { name: 'E', symbol: 'E' })],
        wss_price_ticks: ticks,
        gmgn_wallet_profiles: [profRow(wA, { tags: [], token_num: 1, realized_profit: 0, winrate: 0, created_at_sec: NOW_SEC - 86400, last_active_sec: NOW_SEC })],
      },
      failures: { events: { message: 'events down' } },
      apiResponses: {},
    });
  }

  // 18. profiles query error swallowed → all miss
  {
    const wA = W(2471), wB = W(2472);
    const ticks = [
      fTick(1, TOK, 'buy', wA, null, 0.20, 1e-9, iso(-2000)),
      fTick(2, TOK, 'sell', wB, null, 0.10, 1e-9, iso(-1000)),
    ];
    cases.push({
      id: 'gf_profiles_error_swallowed',
      description: 'gmgn_wallet_profiles query error swallowed → hit 0/all miss distribution; topN all :miss; exit 0',
      args: ['--token', TOK],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: {
        wss_events: [EVT_CREATE(TOK, { name: 'P', symbol: 'P' })],
        wss_price_ticks: ticks,
        gmgn_wallet_profiles: [profRow(wA, { tags: ['gmgn'], token_num: 5, realized_profit: -1, winrate: 0.5, created_at_sec: NOW_SEC - 86400, last_active_sec: NOW_SEC })],
      },
      failures: { profiles: { message: 'profiles down' } },
      apiResponses: {},
    });
  }

  // 19. ticks page error swallowed → 无 ticks exit 1
  {
    cases.push({
      id: 'gf_ticks_error_swallowed_exit1',
      description: 'wss_price_ticks query error swallowed ({data:null}) → 无 ticks exit 1, stderr empty',
      args: ['--token', TOK],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: {
        wss_events: [EVT_CREATE(TOK, { name: 'T', symbol: 'T' })],
        wss_price_ticks: [fTick(1, TOK, 'buy', W(2481), null, 0.1, 1e-9, iso(-1000))],
        gmgn_wallet_profiles: [],
      },
      failures: { ticksPage: { message: 'ticks down' } },
      apiResponses: {},
    });
  }

  // 20. ticks page 2 error swallowed → partial 1000 ticks kept
  {
    const wA = W(2491);
    const rows = [];
    for (let i = 0; i < 1000; i++) {
      rows.push({
        token_address: TOK,
        block_time: iso(-1000),
        trade_type: 'buy',
        sender_address: wA,
        trader_address: null,
        bnb_amount: 0.01,
        price_bnb: 1e-9,
      });
    }
    cases.push({
      id: 'gf_ticks_page2_error_partial',
      description: '1000 first-page ticks + page-2 query error swallowed → analysis continues on partial 1000 rows; exit 0',
      args: ['--token', TOK],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: {
        wss_events: [],
        wss_price_ticks: rows,
        gmgn_wallet_profiles: [profRow(wA, { tags: ['gmgn'], token_num: 2, realized_profit: -5, winrate: 0.25, created_at_sec: NOW_SEC - 86400, last_active_sec: NOW_SEC })],
      },
      failures: { ticksPage: { atCalls: [2], message: 'page2 down' } },
      apiResponses: {},
    });
  }

  // 21. empty wallet set
  {
    const ticks = [
      fTick(1, TOK, 'buy', null, null, 0.15, 1e-9, iso(-2000)),
      fTick(2, TOK, 'sell', null, null, 0.05, 1.1e-9, iso(-1000)),
    ];
    cases.push({
      id: 'gf_no_wallets',
      description: 'ticks with no sender/trader → participants 0, empty distribution divisions (0%), top15 header only, top0 JSON',
      args: ['--token', TOK],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_events: [], wss_price_ticks: ticks, gmgn_wallet_profiles: [] },
      apiResponses: {},
    });
  }

  // 22. token_create after limit 10 ignored
  {
    const evs = [];
    for (let i = 0; i < 10; i++) {
      evs.push({ kind: 'token_quote_set', token_address: TOK, block_time: iso(-20000 + i * 100), payload: {}, platform: 'fourmeme' });
    }
    evs.push(EVT_CREATE(TOK, { name: 'Late', symbol: 'LATE' }));
    cases.push({
      id: 'gf_event_create_after_limit10',
      description: 'wss_events .limit(10) without order → token_create at row 11 treated as missing (no 票 line)',
      args: ['--token', TOK],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: {
        wss_events: evs,
        wss_price_ticks: [fTick(1, TOK, 'buy', W(2501), null, 0.1, 1e-9, iso(-1000))],
        gmgn_wallet_profiles: [],
      },
      apiResponses: {},
    });
  }

  // 23. px boundary: single reliable price tick → no 价 line
  {
    const ticks = [
      fTick(1, TOK, 'buy', W(2511), null, 0.1, 5, iso(-2000)),
      fTick(2, TOK, 'buy', W(2511), null, 0.1, null, iso(-1000)),
    ];
    cases.push({
      id: 'gf_px_single_reliable',
      description: 'px.length === 1 (single positive price tick) → no 价 min/max line',
      args: ['--token', TOK],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_events: [], wss_price_ticks: ticks, gmgn_wallet_profiles: [] },
      apiResponses: {},
    });
  }

  // 24. px boundary: string "0" excluded, string positive included
  {
    const ticks = [
      fTick(1, TOK, 'buy', W(2521), null, 0.1, '0', iso(-3000)),
      fTick(2, TOK, 'buy', W(2521), null, 0.1, 0, iso(-2000)),
      fTick(3, TOK, 'buy', W(2521), null, 0.1, '0.000000002', iso(-1000)),
      fTick(4, TOK, 'buy', W(2521), null, 0.1, 4e-9, iso(-500)),
    ];
    cases.push({
      id: 'gf_px_two_with_string_zero',
      description: 'truthy "0" / numeric 0 excluded; truthy positive string included → px.length 2 → 价 line min=2.00e-9 max=4.00e-9',
      args: ['--token', TOK],
      env: ENV_KEY,
      clock: FROZEN_NOW,
      tables: { wss_events: [], wss_price_ticks: ticks, gmgn_wallet_profiles: [] },
      apiResponses: {},
    });
  }

  return cases;
}

function runCase(script, sandbox, c) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gmgn-oracle-'));
  try {
    const specPath = path.join(tmp, 'spec.json');
    const capPath = path.join(tmp, 'capture.json');
    fs.writeFileSync(specPath, JSON.stringify({
      clock: c.clock,
      tables: c.tables || {},
      failures: c.failures || {},
      apiResponses: c.apiResponses || {},
    }));
    const env = { ...process.env, TZ: 'UTC', NODE_OPTIONS: '' };
    delete env.GMGN_API_KEY;
    delete env.GMGN_SOCKS_PROXY;
    for (const [k, v] of Object.entries(c.env || {})) env[k] = v;
    env.GMGN_SANDBOX_SPEC = specPath;
    env.GMGN_SANDBOX_CAPTURE = capPath;
    const res = spawnSync(process.execPath, ['-r', sandbox, script, ...c.args], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 120000,
      env,
    });
    if (!fs.existsSync(capPath)) {
      throw new Error(`${c.id}: capture missing (status=${res.status}, stderr=${res.stderr})`);
    }
    const raw = JSON.parse(fs.readFileSync(capPath, 'utf8'));
    if (raw.captureError) throw new Error(`${c.id}: captureError=${raw.captureError}`);
    const cap = codec.decode(raw);
    let stderr = String(cap.stderr == null ? '' : cap.stderr);
    let stderrTruncated = false;
    if (/\n\s+at /.test(stderr)) {
      stderr = stderr.split('\n')[0] + '\n';
      stderrTruncated = true;
    }
    const expect = {
      exitCode: cap.exitCode,
      stdout: cap.stdout,
      stderr,
      ...(stderrTruncated ? { stderrTruncated: true } : {}),
      sleeps: cap.sleeps,
      queries: cap.queries,
      upserts: cap.upserts,
      upsertCalls: cap.upsertCalls,
      apiCalls: cap.apiCalls,
    };
    return {
      id: c.id,
      description: c.description,
      args: c.args,
      env: c.env || {},
      clock: c.clock,
      tables: c.tables || {},
      ...(c.failures ? { failures: c.failures } : {}),
      apiResponses: c.apiResponses || {},
      expect,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function buildDoc(fixtureId, sandboxRel, sourceFiles, cases) {
  const sourceSha256 = {};
  for (const rel of sourceFiles) sourceSha256[rel] = sha256(fs.readFileSync(path.join(ROOT, rel)));
  return {
    schemaVersion: 1,
    fixtureId,
    generatedBy: GENERATED_BY,
    baselineCommit: BASELINE_COMMIT,
    spec: SPEC_REL,
    specSha256: sha256(fs.readFileSync(path.join(ROOT, SPEC_REL))),
    nodeVersion: process.version,
    clock: FROZEN_NOW,
    encoding: 'core-fixture-codec.cjs',
    sandbox: sandboxRel,
    sourceSha256,
    cases,
  };
}

function main() {
  const check = process.argv.includes('--check');
  const profilesCases = buildProfilesCases().map((c) => runCase(PROFILES_SCRIPT, PROFILES_SANDBOX, c));
  const forensicsCases = buildForensicsCases().map((c) => runCase(FORENSICS_SCRIPT, FORENSICS_SANDBOX, c));

  const profilesDoc = buildDoc(
    'tools.gmgn_wallet_profiles',
    'scripts/rust-parity/m3-tools-gmgn-profiles-sandbox.cjs',
    ['scripts/build-gmgn-wallet-profiles.cjs', 'src/core/gmgn-api/base-api.js', 'src/core/gmgn-api/portfolio-api.js'],
    profilesCases
  );
  const forensicsDoc = buildDoc(
    'tools.gmgn_token_forensics',
    'scripts/rust-parity/m3-tools-gmgn-forensics-sandbox.cjs',
    ['scripts/gmgn-token-forensics.cjs', 'src/market-analysis/participant-profile.js'],
    forensicsCases
  );
  const outputs = [
    ['gmgn_wallet_profiles.json', `${JSON.stringify(codec.encode(profilesDoc), null, 2)}\n`],
    ['gmgn_token_forensics.json', `${JSON.stringify(codec.encode(forensicsDoc), null, 2)}\n`],
  ];
  const absRe = /(?:\/(?:Users|private|home|tmp|var|root)\/|[A-Za-z]:\\)/;
  for (const [name, text] of outputs) {
    if (absRe.test(text)) throw new Error(`${name} 含本机绝对路径`);
  }
  if (check) {
    let bad = 0;
    for (const [name, text] of outputs) {
      const p = path.join(OUT_DIR, name);
      const cur = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
      if (cur !== text) {
        console.error(`MISMATCH ${name}`);
        bad++;
      }
    }
    if (bad) process.exit(1);
    console.log(`OK --check：gmgn_wallet_profiles.json（${profilesCases.length} cases）+ gmgn_token_forensics.json（${forensicsCases.length} cases）字节一致`);
    return;
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const [name, text] of outputs) {
    fs.writeFileSync(path.join(OUT_DIR, name), text, 'utf8');
  }
  console.log(`wrote gmgn_wallet_profiles.json（${profilesCases.length} cases）+ gmgn_token_forensics.json（${forensicsCases.length} cases）`);
}

try {
  main();
} catch (e) {
  console.error(e && e.stack ? e.stack : e);
  process.exit(1);
}
