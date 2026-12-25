#!/usr/bin/env node
'use strict';
/**
 * M3 tpa-sell-gate（TPA conviction/gate · factor-sell-filter · sell-gate-layer · 卖侧辅助）
 * JS oracle fixtures 录制器。零 DB 零网络。
 *
 * 用法：
 *   node scripts/rust-parity/record-m3-tpa-sell-fixtures.cjs [--out <dir>] [--self-check] [--only <domain>]
 * 输出：rust/fixtures/analysis/tpa-sell/{tpa-conviction,tpa-gate,sell-gate-layer,sell-side-analysis}.json + index.json
 *
 * 期望值全部来自真实 JS 模块执行（harness = scripts/rust-parity/m3-tpa-sell-harness.cjs），
 * 编码沿用 scripts/rust-parity/core-fixture-codec.cjs（$jsNumber/$jsUndefined/$jsMap/$jsThrow）。
 * 详见 docs/rust-migration/specs/richer-analysis/tpa-sell-gate.md §6.3。
 */
process.env.TZ = 'UTC';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const H = require('./m3-tpa-sell-harness.cjs');
const REQ_GL = () => require(path.join(ROOT, 'src/trading-engine/core/gate-layer.js'));
const { encode, decode, validateEncoded, sha256Hex } = H;

const GENERATED_BY = 'scripts/rust-parity/record-m3-tpa-sell-fixtures.cjs';
const BASELINE_COMMIT = H.BASELINE_COMMIT;
const SPEC_REL = H.SPEC_REL;
const DEFAULT_OUT = path.join(ROOT, 'rust', 'fixtures', 'analysis', 'tpa-sell');
const SPEC_SHA256 = sha256Hex(fs.readFileSync(path.join(ROOT, SPEC_REL)));
const NODE_VERSION = process.version;

const T0 = 1760000000000;
const TOK = '0x7777777777777777777777777777777777777777';
const A = '0xaaaa111111111111111111111111111111111111';
const B = '0xbbbb222222222222222222222222222222222222';
const CF = '0xcccc333333333333333333333333333333333333';
const D = '0xdddd444444444444444444444444444444444444';
const E = '0xeeee555555555555555555555555555555555555';
const F = '0xffff666666666666666666666666666666666666';
const G = '0x9999777777777777777777777777777777777777';
const X = '0x8888000000000000000000000000000000000000';
const NOW = T0 + 60000;

function mkTick(addr, tok, ts, side = 'buy', bnb = 0.1, tokens = 1000, extra = {}) {
  return Object.assign({
    token_address: tok, trade_type: side,
    trader_address: null, sender_address: addr,
    bnb_amount: bnb, price_usd: 0.5, price_bnb: 8e-10,
    token_amount: tokens,
    block_time: new Date(ts).toISOString(), timestamp: ts,
    block_number: Math.floor(ts / 3000), tx_hash: '0x' + ts.toString(16), log_index: 1,
  }, extra);
}

const SCENARIO_TICKS = [
  mkTick(A, TOK, T0 + 10000, 'buy', 0.5, 1000),
  mkTick(A, TOK, T0 + 30000, 'sell', 0.12, 200),
  mkTick(B, TOK, T0 + 11000, 'buy', 0.3, 600),
  mkTick(CF, TOK, T0 + 12000, 'buy', 0.2, 400),
  mkTick(D, TOK, T0 + 45000, 'buy', 0.15, 300),
  mkTick(E, TOK, T0 + 40000, 'buy', 0.25, 500),
  mkTick(E, TOK, T0 + 50000, 'sell', 0.2, 500),
  mkTick(F, TOK, T0 + 20000, 'buy', 0.1, 200),
  mkTick(F, TOK, T0 + 55000, 'sell', 0.06, 100),
  mkTick(G, TOK, T0 + 59000, 'buy', 0.0001, 999),
  mkTick(A, TOK, T0 + 70000, 'buy', 0.9, 5000),
];
const NET_MAP = new Map([[A, 800], [B, 600], [CF, 400], [D, 300], [F, 100]]);

function acfg(extra = {}) {
  return Object.assign({ enabled: true, machineHold: { enabled: true } }, extra);
}
function normCfg(raw) {
  const r = H.mods().Legacy.normalizeFactorSellFilterConfig(raw);
  if (r.error) throw new Error(`fixture config invalid: ${r.error}`);
  return r.normalized;
}
const FSF_CFG = normCfg(acfg());
const FSF_DEF = normCfg({ enabled: true });

function o(ops, op, expectId, input) {
  ops.push({ op, expectId, input: input === undefined ? {} : input });
  return ops;
}
function fx(id, description, sourceTest, ops, notes) {
  return { id, description, sourceTest, ops, notes: notes || null };
}

// ───────────────────────── 1. tpa-conviction.json ─────────────────────────

function buildConvictionFixtures() {
  const fixtures = [];

  // 1) tpa_conviction_config
  {
    const ops = [];
    o(ops, 'conviction.constants', 'cfg_constants');
    o(ops, 'conviction.resolveConfig', 'cfg_default_empty', {});
    o(ops, 'conviction.resolveConfig', 'cfg_null', { cfg: null });
    o(ops, 'conviction.resolveConfig', 'cfg_enabled_null', { cfg: { enabled: null } });
    o(ops, 'conviction.resolveConfig', 'cfg_enabled_zero', { cfg: { enabled: 0 } });
    o(ops, 'conviction.resolveConfig', 'cfg_enabled_false', { cfg: { enabled: false } });
    o(ops, 'conviction.resolveConfig', 'cfg_override_lines', { cfg: { enabled: false, zhuangTopN: 5, top3BuyBnbRef: 4, lines: { convictionThr: 70 } } });
    o(ops, 'conviction.resolveConfig', 'cfg_string_numbers', { cfg: { zhuangTopN: '5', bigSharePct: '6', lines: { zhuangStrengthThr: '70', zhuangDumpLine: '0.9' } } });
    o(ops, 'conviction.resolveConfig', 'cfg_wallet_history_disabled', { cfg: { walletHistory: { enabled: false } } });
    o(ops, 'conviction.resolveConfig', 'cfg_wallet_history_disabled_null_enabled', { cfg: { walletHistory: { enabled: null } } });
    o(ops, 'conviction.resolveConfig', 'cfg_exclude_custom', { cfg: { walletHistory: { excludeCategories: ['x', 'y'] } } });
    o(ops, 'conviction.resolveConfig', 'cfg_exclude_empty', { cfg: { walletHistory: { excludeCategories: [] } } });
    o(ops, 'conviction.resolveConfig', 'cfg_lines_all_partial', { cfg: { lines: { zhuangDumpLine: 0.000001, zhuangStrengthThr: 0, retailWillingnessThr: 100, convictionThr: 100 } } });
    o(ops, 'conviction.resolveConfig', 'cfg_throw_topn_zero', { cfg: { zhuangTopN: 0 } });
    o(ops, 'conviction.resolveConfig', 'cfg_throw_topn_float', { cfg: { zhuangTopN: 1.5 } });
    o(ops, 'conviction.resolveConfig', 'cfg_throw_bigshare_zero', { cfg: { bigSharePct: 0 } });
    o(ops, 'conviction.resolveConfig', 'cfg_throw_bigshare_101', { cfg: { bigSharePct: 101 } });
    o(ops, 'conviction.resolveConfig', 'cfg_throw_retailref_zero', { cfg: { retailCountRef: 0 } });
    o(ops, 'conviction.resolveConfig', 'cfg_throw_top3ref_zero', { cfg: { top3BuyBnbRef: 0 } });
    o(ops, 'conviction.resolveConfig', 'cfg_throw_window_zero', { cfg: { recentWindowSec: 0 } });
    o(ops, 'conviction.resolveConfig', 'cfg_throw_mintick_neg', { cfg: { minTickBnb: -1 } });
    o(ops, 'conviction.resolveConfig', 'cfg_throw_line_strength_101', { cfg: { lines: { zhuangStrengthThr: 101 } } });
    o(ops, 'conviction.resolveConfig', 'cfg_throw_line_strength_nan', { cfg: { lines: { retailWillingnessThr: NaN } } });
    o(ops, 'conviction.resolveConfig', 'cfg_throw_line_conv_neg', { cfg: { lines: { convictionThr: -1 } } });
    o(ops, 'conviction.resolveConfig', 'cfg_throw_dump_zero', { cfg: { lines: { zhuangDumpLine: 0 } } });
    o(ops, 'conviction.resolveConfig', 'cfg_throw_dump_1_2', { cfg: { lines: { zhuangDumpLine: 1.2 } } });
    o(ops, 'conviction.resolveConfig', 'cfg_throw_line_str_x', { cfg: { lines: { zhuangStrengthThr: 'x' } } });
    o(ops, 'conviction.resolveConfig', 'cfg_throw_exclude_null', { cfg: { walletHistory: { excludeCategories: null } } });
    o(ops, 'conviction.resolveConfig', 'cfg_throw_exclude_empty_str', { cfg: { walletHistory: { excludeCategories: [''] } } });
    o(ops, 'conviction.resolveConfig', 'cfg_throw_exclude_nonstr', { cfg: { walletHistory: { excludeCategories: [1] } } });
    o(ops, 'conviction.resolveConfig', 'cfg_throw_exclude_string', { cfg: { walletHistory: { excludeCategories: 'wash' } } });
    fixtures.push(fx('tpa_conviction_config',
      'conviction-v1 配置解析：默认/覆盖/lines 逐键合并/仅 enabled===false 关闭/excludeCategories 校验/全部非法 throw 文案逐字',
      '_test_tpa_conviction.cjs A1-A3 / F5 / spec §3.1.1', ops));
  }

  // 2) tpa_conviction_scenario
  {
    const ops = [];
    const base = { tokenTicks: SCENARIO_TICKS, netTokens: NET_MAP, asOfMs: NOW };
    o(ops, 'conviction.compute', 'scenario_standard', base);
    o(ops, 'conviction.compute', 'scenario_dust_raised_0002', {
      tokenTicks: SCENARIO_TICKS.map((t) => (t.sender_address === G ? { ...t, bnb_amount: 0.002 } : t)),
      netTokens: NET_MAP, asOfMs: NOW,
    });
    o(ops, 'conviction.compute', 'scenario_single_holder_missing_ledger', {
      tokenTicks: [mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 1000)],
      netTokens: new Map([[A, 1000], [X, 50]]), asOfMs: NOW,
    });
    o(ops, 'conviction.compute', 'scenario_net_array', {
      tokenTicks: [mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 1000), mkTick(B, TOK, T0 + 2000, 'buy', 0.2, 500)],
      netTokens: [[A, 800], [B, 500]], asOfMs: NOW,
    });
    o(ops, 'conviction.compute', 'scenario_net_plain_object', {
      tokenTicks: [mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 1000), mkTick(B, TOK, T0 + 2000, 'buy', 0.2, 500)],
      netTokens: { [A]: 800, [B]: 500 }, asOfMs: NOW,
    });
    o(ops, 'conviction.compute', 'scenario_net_string_numbers', {
      tokenTicks: [mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 1000), mkTick(B, TOK, T0 + 2000, 'buy', 0.2, 500)],
      netTokens: new Map([[A, '800'], [B, '500']]), asOfMs: NOW,
    });
    o(ops, 'conviction.compute', 'scenario_net_NaN_negative', {
      tokenTicks: [mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 1000)],
      netTokens: new Map([[A, 800], [B, NaN], [CF, -5], [D, 0], [E, 'x']]), asOfMs: NOW,
    });
    o(ops, 'conviction.compute', 'scenario_timestamp_missing_fallback_blocktime', {
      tokenTicks: [{ ...mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 1000), timestamp: undefined }],
      netTokens: new Map([[A, 1000]]), asOfMs: NOW,
    });
    o(ops, 'conviction.compute', 'scenario_timestamp_nan_fallback_blocktime', {
      tokenTicks: [{ ...mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 1000), timestamp: NaN }],
      netTokens: new Map([[A, 1000]]), asOfMs: NOW,
    });
    o(ops, 'conviction.compute', 'scenario_timestamp_zero_wins', {
      tokenTicks: [{
        ...mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 1000),
        timestamp: 0, block_time: new Date(T0 + 1000).toISOString(),
      }],
      netTokens: new Map([[A, 1000]]), asOfMs: NOW,
    });
    o(ops, 'conviction.compute', 'scenario_timestamp_infinity_fallback', {
      tokenTicks: [{ ...mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 1000), timestamp: Infinity }],
      netTokens: new Map([[A, 1000]]), asOfMs: NOW,
    });
    o(ops, 'conviction.compute', 'scenario_missing_time_skipped', {
      tokenTicks: [{ ...mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 1000), timestamp: undefined, block_time: undefined }],
      netTokens: new Map([[A, 1000]]), asOfMs: NOW,
    });
    o(ops, 'conviction.compute', 'scenario_invalid_blocktime_text', {
      tokenTicks: [{ ...mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 1000), timestamp: undefined, block_time: 'not-a-date' }],
      netTokens: new Map([[A, 1000]]), asOfMs: NOW,
    });
    o(ops, 'conviction.compute', 'scenario_trade_type_other', {
      tokenTicks: [
        mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 1000),
        mkTick(B, TOK, T0 + 2000, 'transfer', 0.2, 500),
      ],
      netTokens: new Map([[A, 1000]]), asOfMs: NOW,
    });
    o(ops, 'conviction.compute', 'scenario_wallet_precedence', {
      tokenTicks: [
        { ...mkTick(null, TOK, T0 + 1000, 'buy', 0.5, 1000), wallet: A, sender_address: B, trader_address: CF },
        { ...mkTick(null, TOK, T0 + 2000, 'buy', 0.3, 600), sender_address: '', trader_address: B },
        { ...mkTick(null, TOK, T0 + 3000, 'buy', 0.2, 400), wallet: '', sender_address: null, trader_address: CF },
        { ...mkTick(null, TOK, T0 + 4000, 'buy', 0.1, 100), wallet: '', sender_address: '', trader_address: '' },
      ],
      netTokens: new Map([[A, 500], [B, 500], [CF, 400]]), asOfMs: NOW,
    });
    o(ops, 'conviction.compute', 'scenario_token_amount_string_negative', {
      tokenTicks: [
        mkTick(A, TOK, T0 + 1000, 'buy', 0.5, '1000'),
        mkTick(B, TOK, T0 + 2000, 'buy', 0.2, -500),
        mkTick(CF, TOK, T0 + 3000, 'buy', 0.2, 'bad'),
      ],
      netTokens: new Map([[A, 1000], [B, 500], [CF, 100]]), asOfMs: NOW,
    });
    o(ops, 'conviction.compute', 'scenario_topn_gt_holders', {
      tokenTicks: [mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 1000), mkTick(B, TOK, T0 + 2000, 'buy', 0.2, 500)],
      netTokens: new Map([[A, 1000], [B, 500]]), asOfMs: NOW,
      config: { zhuangTopN: 10 },
    });
    o(ops, 'conviction.compute', 'scenario_bigshare_exact_line', {
      tokenTicks: [
        mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 950),
        mkTick(B, TOK, T0 + 2000, 'buy', 0.2, 50),
      ],
      netTokens: new Map([[A, 950], [B, 50]]), asOfMs: NOW,
    });
    fixtures.push(fx('tpa_conviction_scenario',
      'computeConviction 标准场景/尘 tick 反证/净持仓三容器/时间源边界/钱包回落/trade_type 其它/字符串与负 token_amount/topN 超过持仓者数/bigSharePct 恰线（全部字段+舍入）',
      '_test_tpa_conviction.cjs B1-B4 / spec §3.1.2 数值例 + §4.3 #1', ops));
  }

  // 3) tpa_conviction_unavailable
  {
    const ops = [];
    const tid = T0 + 1000;
    const hit = (name, p) => o(ops, 'conviction.compute', name, p);
    hit('unavail_empty_ticks', { tokenTicks: [], netTokens: NET_MAP, asOfMs: NOW });
    hit('unavail_ticks_null', { tokenTicks: null, netTokens: NET_MAP, asOfMs: NOW });
    hit('unavail_ticks_string', { tokenTicks: 'x', netTokens: NET_MAP, asOfMs: NOW });
    hit('unavail_ticks_object', { tokenTicks: {}, netTokens: NET_MAP, asOfMs: NOW });
    hit('unavail_asof_null', { tokenTicks: [mkTick(A, TOK, tid)], netTokens: NET_MAP, asOfMs: null });
    hit('unavail_asof_undefined', { tokenTicks: [mkTick(A, TOK, tid)], netTokens: NET_MAP });
    hit('unavail_asof_zero', { tokenTicks: [mkTick(A, TOK, tid)], netTokens: NET_MAP, asOfMs: 0 });
    hit('unavail_asof_negative', { tokenTicks: [mkTick(A, TOK, tid)], netTokens: NET_MAP, asOfMs: -5 });
    hit('unavail_asof_nan', { tokenTicks: [mkTick(A, TOK, tid)], netTokens: NET_MAP, asOfMs: NaN });
    hit('unavail_asof_infinity', { tokenTicks: [mkTick(A, TOK, tid)], netTokens: NET_MAP, asOfMs: Infinity });
    hit('unavail_net_null', { tokenTicks: [mkTick(A, TOK, tid)], netTokens: null, asOfMs: NOW });
    hit('unavail_net_number', { tokenTicks: [mkTick(A, TOK, tid)], netTokens: 5, asOfMs: NOW });
    hit('unavail_net_string', { tokenTicks: [mkTick(A, TOK, tid)], netTokens: 'abc', asOfMs: NOW });
    hit('unavail_net_empty_array', { tokenTicks: [mkTick(A, TOK, tid)], netTokens: [], asOfMs: NOW });
    hit('unavail_net_empty_map', { tokenTicks: [mkTick(A, TOK, tid)], netTokens: new Map(), asOfMs: NOW });
    hit('unavail_future_tick', { tokenTicks: [mkTick(A, TOK, NOW + 1)], netTokens: NET_MAP, asOfMs: NOW });
    hit('unavail_all_dust', { tokenTicks: [mkTick(A, TOK, tid, 'buy', 0.0001, 1000)], netTokens: NET_MAP, asOfMs: NOW });
    hit('unavail_all_zero_bnb_default_min', { tokenTicks: [mkTick(A, TOK, tid, 'buy', 0, 1000)], netTokens: NET_MAP, asOfMs: NOW });
    hit('unavail_all_no_wallet', {
      tokenTicks: [{ ...mkTick(null, TOK, tid), sender_address: null, trader_address: null }],
      netTokens: NET_MAP, asOfMs: NOW,
    });
    hit('unavail_precedence_empty_over_asof', { tokenTicks: [], netTokens: null, asOfMs: null });
    hit('unavail_precedence_asof_over_net', { tokenTicks: [mkTick(A, TOK, tid)], netTokens: null, asOfMs: null });
    hit('unavail_precedence_net_over_ticks', { tokenTicks: [mkTick(A, TOK, NOW + 1)], netTokens: null, asOfMs: NOW });
    hit('unavail_throw_config_before_early_return', { tokenTicks: [], netTokens: null, asOfMs: null, config: { zhuangTopN: 0 } });
    fixtures.push(fx('tpa_conviction_unavailable',
      'computeConviction 五种 unavailable reason 及优先级（no_token_ticks → no_as_of_ms → no_net_tokens → no_ticks_in_window → no_positive_holders）；配置非法先 throw',
      '_test_tpa_conviction.cjs B5 / spec §3.1.2', ops));
  }

  // 4) tpa_conviction_edges
  {
    const ops = [];
    // dust boundary: bnb===minTickBnb counts
    o(ops, 'conviction.compute', 'edge_dust_exact_min_counts', {
      tokenTicks: [
        mkTick(A, TOK, T0 + 1000, 'buy', 0.001, 1000),
        mkTick(B, TOK, T0 + 2000, 'buy', 0.000999999, 500),
      ],
      netTokens: new Map([[A, 1000]]), asOfMs: NOW,
    });
    // minTickBnb 0: bnb 0 counts, negative excluded, non-number bnb => 0 counts
    o(ops, 'conviction.compute', 'edge_min0_zero_and_negative', {
      tokenTicks: [
        mkTick(A, TOK, T0 + 1000, 'buy', 0, 1000),
        mkTick(B, TOK, T0 + 2000, 'buy', -0.001, 500),
        mkTick(CF, TOK, T0 + 3000, 'buy', 'bad', 400),
      ],
      netTokens: new Map([[A, 1000], [CF, 400]]), asOfMs: NOW, config: { minTickBnb: 0 },
    });
    // asOf boundary ts===asOf included, ts>asOf excluded
    o(ops, 'conviction.compute', 'edge_asof_equal_included', {
      tokenTicks: [
        mkTick(A, TOK, NOW, 'buy', 0.5, 1000),
        mkTick(B, TOK, NOW + 1, 'buy', 0.5, 1000),
      ],
      netTokens: new Map([[A, 1000], [B, 1000]]), asOfMs: NOW,
    });
    // window boundary closed interval
    o(ops, 'conviction.compute', 'edge_window_start_inclusive', {
      tokenTicks: [
        mkTick(A, TOK, NOW - 30000, 'buy', 0.5, 1000),
        mkTick(B, TOK, NOW - 30001, 'buy', 0.5, 1000),
        mkTick(CF, TOK, NOW - 30000, 'sell', 0.25, 100),
        mkTick(D, TOK, NOW - 30001, 'sell', 0.25, 100),
      ],
      netTokens: new Map([[A, 1000], [B, 1000]]), asOfMs: NOW,
    });
    // timestamp priority over block_time (different values)
    o(ops, 'conviction.compute', 'edge_timestamp_wins_over_older_blocktime', {
      tokenTicks: [
        { ...mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 1000), timestamp: T0 + 1000, block_time: new Date(T0 + 90000).toISOString() },
      ],
      netTokens: new Map([[A, 1000]]), asOfMs: NOW,
    });
    o(ops, 'conviction.compute', 'edge_timestamp_wins_over_newer_blocktime', {
      tokenTicks: [
        { ...mkTick(A, TOK, T0 + 90000, 'buy', 0.5, 1000), timestamp: T0 + 90000, block_time: new Date(T0 + 1000).toISOString() },
      ],
      netTokens: new Map([[A, 1000]]), asOfMs: NOW,
    });
    // negative/out-of-order ticks accumulation: sell before buy
    o(ops, 'conviction.compute', 'edge_out_of_order_sell_before_buy', {
      tokenTicks: [
        mkTick(A, TOK, T0 + 2000, 'sell', 0.1, 200),
        mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 1000),
      ],
      netTokens: new Map([[A, 800]]), asOfMs: NOW,
    });
    // duplicate timestamp ordering / stable? net tokens ties: holders sort stable (insertion order)
    o(ops, 'conviction.compute', 'edge_holder_sort_tie_insertion_order', {
      tokenTicks: [mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 1000), mkTick(B, TOK, T0 + 2000, 'buy', 0.5, 1000)],
      netTokens: new Map([[B, 500], [A, 500]]), asOfMs: NOW,
    });
    // holders with ledger missing / bTok 0 (only non-buy tick) -> holdFrac null
    o(ops, 'conviction.compute', 'edge_holder_without_buy_ledger', {
      tokenTicks: [mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 1000), mkTick(B, TOK, T0 + 2000, 'sell', 0.2, 100)],
      netTokens: new Map([[A, 1000], [B, 100]]), asOfMs: NOW,
    });
    // recent window 0.0001? min 0.001; test custom recentWindowSec 10
    o(ops, 'conviction.compute', 'edge_recent_window_custom_10s', {
      tokenTicks: [
        mkTick(A, TOK, NOW - 10000, 'buy', 0.5, 1000),
        mkTick(B, TOK, NOW - 10001, 'buy', 0.5, 1000),
        mkTick(CF, TOK, NOW - 10000, 'sell', 0.2, 200),
      ],
      netTokens: new Map([[A, 1000], [B, 1000]]), asOfMs: NOW, config: { recentWindowSec: 10 },
    });
    // rounding half values: produce r1/r2/r4 .5 boundaries
    o(ops, 'conviction.compute', 'edge_rounding_half_cases', {
      tokenTicks: [
        mkTick(A, TOK, T0 + 1000, 'buy', 1, 1001),
        mkTick(B, TOK, T0 + 2000, 'buy', 1, 999),
        mkTick(CF, TOK, T0 + 3000, 'sell', 0.5, 3),
      ],
      netTokens: new Map([[A, 1001], [B, 999]]), asOfMs: NOW, config: { top3BuyBnbRef: 3, bigSharePct: 50 },
    });
    // empty string wallet falsy fallback
    o(ops, 'conviction.compute', 'edge_wallet_empty_string_fallback', {
      tokenTicks: [
        { ...mkTick(null, TOK, T0 + 1000, 'buy', 0.5, 1000), wallet: '', sender_address: '', trader_address: A },
        { ...mkTick(null, TOK, T0 + 2000, 'buy', 0.2, 500), wallet: 0, sender_address: null, trader_address: B },
      ],
      netTokens: new Map([[A, 1000], [B, 500]]), asOfMs: NOW,
    });
    fixtures.push(fx('tpa_conviction_edges',
      'computeConviction 边界：尘线恰值/minTickBnb=0/timestamp 与时间源优先级/asOf 与窗口闭区间/卖先买后/持仓排序平手/无买入账本/recentWindowSec 覆盖/舍入半值/钱包假值回落',
      'spec §3.1.2 + §4.3 #1 差分 fuzz 点', ops));
  }

  // 5) tpa_wallet_history
  {
    const ops = [];
    const WH_T0 = T0;
    const histBuy = (tok, ts, priceUsd, extra = {}) => ({
      token_address: tok, trade_type: 'buy',
      trader_address: null, sender_address: A,
      bnb_amount: 0.1, price_usd: priceUsd, price_bnb: 1e-9,
      token_amount: 100,
      block_time: new Date(ts).toISOString(), timestamp: ts,
      block_number: 1, tx_hash: '0x1', log_index: 1,
      ...extra,
    });
    const histTick = (tok, ts, priceUsd, extra = {}) => ({
      token_address: tok, trade_type: 'buy',
      price_usd: priceUsd, price_bnb: 0,
      block_time: new Date(ts).toISOString(), timestamp: ts,
      ...extra,
    });
    const T1 = '0x' + '1'.repeat(40);
    const T2 = '0x' + '2'.repeat(40);
    const T3 = '0x' + '3'.repeat(40);
    const T4 = '0x' + '4'.repeat(40);
    const T5 = '0x' + '5'.repeat(40);
    const whOps = (id, input) => o(ops, 'conviction.walletHistory', id, input);

    // F1: 3x 5x
    whOps('wh_3x_5x', {
      walletTicks: [histBuy(T1, WH_T0 + 1000, 1), histBuy(T2, WH_T0 + 1000, 1), histBuy(T3, WH_T0 + 1000, 1)],
      tokens: { [T1]: [histTick(T1, WH_T0 + 2000, 5)], [T2]: [histTick(T2, WH_T0 + 2000, 5)], [T3]: [histTick(T3, WH_T0 + 2000, 5)] },
      asOfMs: WH_T0 + 60000,
    });
    // 5x 2x
    whOps('wh_5x_2x', {
      walletTicks: [T1, T2, T3, T4, T5].map((t) => histBuy(t, WH_T0 + 1000, 1)),
      tokens: Object.fromEntries([T1, T2, T3, T4, T5].map((t) => [t, [histTick(t, WH_T0 + 2000, 2)]])),
      asOfMs: WH_T0 + 60000,
    });
    // 5x 1x
    whOps('wh_5x_1x', {
      walletTicks: [T1, T2, T3, T4, T5].map((t) => histBuy(t, WH_T0 + 1000, 1)),
      tokens: Object.fromEntries([T1, T2, T3, T4, T5].map((t) => [t, [histTick(t, WH_T0 + 2000, 1)]])),
      asOfMs: WH_T0 + 60000,
    });
    // F2 categories excluded
    whOps('wh_f2_excluded_categories', {
      walletTicks: [histBuy(T1, WH_T0 + 1000, 1), histBuy(T2, WH_T0 + 1000, 1), histBuy(T3, WH_T0 + 1000, 1), histBuy(T4, WH_T0 + 1000, 1)],
      tokens: Object.fromEntries([T1, T2, T3, T4].map((t) => [t, [histTick(t, WH_T0 + 2000, 10)]])),
      categories: { [T1]: 'wash', [T2]: 'high_mcap_wash', [T3]: 'pump_dump', [T4]: 'normal' },
      asOfMs: WH_T0 + 60000,
    });
    // F3 asOf + current token
    whOps('wh_f3_asof_and_current', {
      walletTicks: [histBuy(T1, WH_T0 + 1000, 1), histBuy(T2, WH_T0 + 1000, 1), histBuy(TOK, WH_T0 + 1000, 1)],
      tokens: {
        [T1]: [histTick(T1, WH_T0 + 2000, 2), histTick(T1, WH_T0 + 70000, 10)],
        [T2]: [histTick(T2, WH_T0 + 2000, 5)],
        [TOK]: [histTick(TOK, WH_T0 + 2000, 5)],
      },
      asOfMs: WH_T0 + 60000, currentTokenAddress: TOK,
    });
    // F4 outlier
    whOps('wh_f4_outlier_true', {
      walletTicks: [histBuy(T1, WH_T0 + 1000, 1)],
      tokens: { [T1]: [histTick(T1, WH_T0 + 2000, 5), histTick(T1, WH_T0 + 3000, 1e6, { price_outlier: true })] },
      asOfMs: WH_T0 + 60000,
    });
    whOps('wh_outlier_truthy_nonboolean_not_skipped', {
      walletTicks: [histBuy(T1, WH_T0 + 1000, 1)],
      tokens: { [T1]: [histTick(T1, WH_T0 + 2000, 5), histTick(T1, WH_T0 + 3000, 10, { outlier: 1 })] },
      asOfMs: WH_T0 + 60000,
    });
    whOps('wh_outlier_flag_false_not_skipped', {
      walletTicks: [histBuy(T1, WH_T0 + 1000, 1)],
      tokens: { [T1]: [histTick(T1, WH_T0 + 2000, 5, { price_outlier: false })] },
      asOfMs: WH_T0 + 60000,
    });
    // first buy tie / earlier update
    whOps('wh_first_buy_ts_tie_keeps_first', {
      walletTicks: [histBuy(T1, WH_T0 + 1000, 2), histBuy(T1, WH_T0 + 1000, 10)],
      tokens: { [T1]: [histTick(T1, WH_T0 + 2000, 20)] },
      asOfMs: WH_T0 + 60000,
    });
    whOps('wh_first_buy_earlier_ts_updates_price', {
      walletTicks: [histBuy(T1, WH_T0 + 2000, 10), histBuy(T1, WH_T0 + 1000, 2)],
      tokens: { [T1]: [histTick(T1, WH_T0 + 2000, 20), histTick(T1, WH_T0 + 1000, 4)] },
      asOfMs: WH_T0 + 60000,
    });
    // price fallback price_usd invalid -> price_bnb; both invalid skip
    whOps('wh_price_fallback_to_bnb', {
      walletTicks: [
        histBuy(T1, WH_T0 + 1000, 0, { price_bnb: 2 }),
        histBuy(T2, WH_T0 + 1000, 'bad', { price_bnb: 4 }),
        histBuy(T3, WH_T0 + 1000, -1, { price_bnb: 0 }),
      ],
      tokens: {
        [T1]: [histTick(T1, WH_T0 + 2000, -1, { price_bnb: 10 })],
        [T2]: [histTick(T2, WH_T0 + 2000, 8, { price_bnb: 0 })],
      },
      asOfMs: WH_T0 + 60000,
    });
    // series boundary ts < f.ts / === / asOf
    whOps('wh_series_ts_bounds', {
      walletTicks: [histBuy(T1, WH_T0 + 1000, 1), histBuy(T2, WH_T0 + 1000, 1)],
      tokens: {
        [T1]: [histTick(T1, WH_T0 + 999, 100), histTick(T1, WH_T0 + 1000, 3), histTick(T1, WH_T0 + 60001, 100)],
        [T2]: [histTick(T2, WH_T0 + 60000, 4), histTick(T2, WH_T0 + 60001, 100)],
      },
      asOfMs: WH_T0 + 60000,
    });
    // mult===2 hit2x, mult===1 counted no score, best starts 1
    whOps('wh_mult_exact_2_and_1', {
      walletTicks: [histBuy(T1, WH_T0 + 1000, 1), histBuy(T2, WH_T0 + 1000, 1), histBuy(T3, WH_T0 + 1000, 1)],
      tokens: {
        [T1]: [histTick(T1, WH_T0 + 2000, 2)],
        [T2]: [histTick(T2, WH_T0 + 2000, 1)],
        [T3]: [histTick(T3, WH_T0 + 2000, 0.5)],
      },
      asOfMs: WH_T0 + 60000,
    });
    // callbacks throwing / missing / nonfunction / category nonfunction
    whOps('wh_callbacks_throw', {
      walletTicks: [histBuy(T1, WH_T0 + 1000, 1), histBuy(T2, WH_T0 + 1000, 1)],
      tokens: { [T1]: [histTick(T1, WH_T0 + 2000, 5)], [T2]: [histTick(T2, WH_T0 + 2000, 5)] },
      throwTokens: [T1], throwCategories: [T2],
      asOfMs: WH_T0 + 60000,
    });
    whOps('wh_no_token_ticks_accessor', { walletTicks: [histBuy(T1, WH_T0 + 1000, 1)], asOfMs: WH_T0 + 60000, getTokenTicksMode: 'nonfunction' });
    whOps('wh_getTokenTicks_missing', { walletTicks: [histBuy(T1, WH_T0 + 1000, 1)], asOfMs: WH_T0 + 60000, getTokenTicksMode: 'missing' });
    whOps('wh_getTokenCategory_missing', {
      walletTicks: [histBuy(T1, WH_T0 + 1000, 1)],
      tokens: { [T1]: [histTick(T1, WH_T0 + 2000, 5)] },
      asOfMs: WH_T0 + 60000, getTokenCategoryMode: 'missing',
    });
    whOps('wh_series_nulls_empty', {
      walletTicks: [histBuy(T1, WH_T0 + 1000, 1), histBuy(T2, WH_T0 + 1000, 1), histBuy(T3, WH_T0 + 1000, 1)],
      tokens: { [T1]: null, [T2]: [], [T3]: [null, histTick(T3, WH_T0 + 2000, 5)] },
      asOfMs: WH_T0 + 60000,
    });
    whOps('wh_wallet_ticks_sell_ignored_token_empty', {
      walletTicks: [
        histBuy(T1, WH_T0 + 1000, 1),
        { ...histBuy(T2, WH_T0 + 1000, 1), trade_type: 'sell' },
        { ...histBuy('', WH_T0 + 1000, 1), token_address: '' },
        null,
        histBuy(TOK, WH_T0 + 1000, 1),
      ],
      tokens: { [T1]: [histTick(T1, WH_T0 + 2000, 5)] },
      asOfMs: WH_T0 + 60000, currentTokenAddress: TOK,
    });
    whOps('wh_disabled', { walletTicks: [histBuy(T1, WH_T0 + 1000, 1)], asOfMs: WH_T0 + 60000, config: { walletHistory: { enabled: false } } });
    whOps('wh_no_wallet_ticks', { walletTicks: [], asOfMs: WH_T0 + 60000 });
    whOps('wh_no_wallet_ticks_null', { walletTicks: null, asOfMs: WH_T0 + 60000 });
    whOps('wh_no_as_of', { walletTicks: [histBuy(T1, WH_T0 + 1000, 1)], asOfMs: 0 });
    whOps('wh_throw_bad_config', { walletTicks: [histBuy(T1, WH_T0 + 1000, 1)], asOfMs: WH_T0 + 60000, config: { walletHistory: { excludeCategories: null } } });
    whOps('wh_exclude_empty_keeps_wash', {
      walletTicks: [histBuy(T1, WH_T0 + 1000, 1)],
      tokens: { [T1]: [histTick(T1, WH_T0 + 2000, 5)] },
      categories: { [T1]: 'wash' }, asOfMs: WH_T0 + 60000,
      config: { walletHistory: { excludeCategories: [] } },
    });
    whOps('wh_exclude_custom_x', {
      walletTicks: [histBuy(T1, WH_T0 + 1000, 1), histBuy(T2, WH_T0 + 1000, 1)],
      tokens: { [T1]: [histTick(T1, WH_T0 + 2000, 5)], [T2]: [histTick(T2, WH_T0 + 2000, 5)] },
      categories: { [T1]: 'x', [T2]: 'wash' }, asOfMs: WH_T0 + 60000,
      config: { walletHistory: { excludeCategories: ['x'] } },
    });
    fixtures.push(fx('tpa_wallet_history',
      'computeWalletHistoryQuality：3×5x/5×2x/5×1x、流水盘剔类、asOf 与当前代币、outlier 严格 true、首买平手/更早更新、price_usd→price_bnb 回退、闭区间、恰线 hit2x、回调抛错降级、accessor 缺失、disabled/unavailable、配置非法 throw',
      '_test_tpa_conviction.cjs F1-F5 / spec §3.1.3', ops));
  }

  // 6) tpa_wallet_history_agg
  {
    const ops = [];
    const it = (netTokens, score, counted) => ({ netTokens, score, counted });
    o(ops, 'conviction.aggregateHistory', 'agg_standard', {
      items: [it(100, 10, 1), it(100, 0, 0), it(100, 5, 2), it(100, 1, 1)],
    });
    o(ops, 'conviction.aggregateHistory', 'agg_null', { items: null });
    o(ops, 'conviction.aggregateHistory', 'agg_string', { items: 'abc' });
    o(ops, 'conviction.aggregateHistory', 'agg_object', { items: { a: 1 } });
    o(ops, 'conviction.aggregateHistory', 'agg_empty', { items: [] });
    o(ops, 'conviction.aggregateHistory', 'agg_top3_index_quirk', {
      items: [it(0, 10, 1), it(100, 5, 1), it(100, 1, 1), it(100, 9, 1)],
    });
    o(ops, 'conviction.aggregateHistory', 'agg_skip_negative_placeholders', {
      items: [it(-5, 10, 1), it(0, 10, 1), it(50, 2, 1), it(50, 4, 1)],
    });
    o(ops, 'conviction.aggregateHistory', 'agg_string_and_null_elements', {
      items: [null, 'x', it('100', '3', '1'), {}, it(100, undefined, undefined)],
    });
    o(ops, 'conviction.aggregateHistory', 'agg_counted_negative_and_string', {
      items: [it(100, 2, -1), it(100, 2, '1'), it(100, 2, 'x'), it(100, 2, 0)],
    });
    o(ops, 'conviction.aggregateHistory', 'agg_score_nan_and_nonfinite', {
      items: [it(100, NaN, 1), it(100, Infinity, 1), it(100, '4', 1)],
    });
    o(ops, 'conviction.aggregateHistory', 'agg_all_nonpositive', {
      items: [it(0, 5, 1), it(-1, 5, 1)],
    });
    o(ops, 'conviction.aggregateHistory', 'agg_single_positive', {
      items: [it(10, 3, 1)],
    });
    fixtures.push(fx('tpa_wallet_history_agg',
      'aggregateWalletHistoryQuality：净持仓加权/top3 原始索引 quirk/非数组/null 元素/字符串数字/counted 计数/全非正/单项',
      '_test_tpa_conviction.cjs F6 / spec §3.1.4', ops));
  }

  // 7) tpa_conviction_gate
  {
    const ops = [];
    const mkConv = (over = {}) => ({
      available: true,
      zhuang: { top1HoldFrac: 1 },
      retail: { willingness: 90 },
      zhuangStrength: 90,
      retailWillingness: 90,
      convictionScore: 90,
      ...over,
    });
    const g = (id, conviction, lines, hasLines = true) => {
      const input = { conviction };
      if (hasLines) input.lines = lines;
      o(ops, 'conviction.gate', id, input);
    };
    g('gate_standard_scenario', H.mods().C.computeConviction({ tokenTicks: SCENARIO_TICKS, netTokens: NET_MAP, asOfMs: NOW }), H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_pass', mkConv(), H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_dumped_07999', mkConv({ zhuang: { top1HoldFrac: 0.7999 } }), H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_dumped_exact_08_pass', mkConv({ zhuang: { top1HoldFrac: 0.8 } }), H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_dumped_nan_not_hit', mkConv({ zhuang: { top1HoldFrac: NaN } }), H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_dumped_infinity_not_hit', mkConv({ zhuang: { top1HoldFrac: Infinity } }), H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_dumped_neg_infinity_not_hit', mkConv({ zhuang: { top1HoldFrac: -Infinity } }), H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_weak_exact_65', mkConv({ zhuangStrength: 65 }), H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_weak_651_pass', mkConv({ zhuangStrength: 65.1 }), H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_weak_neg_infinity_hits', mkConv({ zhuangStrength: -Infinity }), H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_weak_nan_pass', mkConv({ zhuangStrength: NaN }), H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_weak_string_not_number', mkConv({ zhuangStrength: '60' }), H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_retail_exact_60', mkConv({ retail: { willingness: 60 } }), H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_retail_601_pass', mkConv({ retail: { willingness: 60.1 } }), H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_retail_nan_pass', mkConv({ retail: { willingness: NaN } }), H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_conv_exact_60', mkConv({ convictionScore: 60 }), H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_conv_601_pass', mkConv({ convictionScore: 60.1 }), H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_conv_nan_pass', mkConv({ convictionScore: NaN }), H.mods().C.DEFAULT_CONVICTION_LINES);
    const all = { available: true, zhuang: { top1HoldFrac: 0.1 }, retail: { willingness: 10 }, zhuangStrength: 10, convictionScore: 10 };
    g('gate_priority_all_dumped', all, H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_priority_weak', { ...all, zhuang: { top1HoldFrac: 1 } }, H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_priority_low_retail', { ...all, zhuang: { top1HoldFrac: 1 }, zhuangStrength: 90 }, H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_priority_low_conv', { ...all, zhuang: { top1HoldFrac: 1 }, zhuangStrength: 90, retail: { willingness: 90 } }, H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_missing_zhuang_retail_objects', { available: true, zhuangStrength: 90, convictionScore: 90 }, H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_unavailable_null', null, H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_unavailable_false', { available: false, zhuangStrength: 1 }, H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_unavailable_missing_flag', { zhuangStrength: 1 }, H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_unavailable_string_true', { available: 'true', zhuangStrength: 1 }, H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_unavailable_zero', { available: 0, zhuangStrength: 1 }, H.mods().C.DEFAULT_CONVICTION_LINES);
    g('gate_invalid_lines_throws_even_unavailable', null, { zhuangStrengthThr: 'x' });
    g('gate_custom_lines_partial', mkConv({ zhuangStrength: 55 }), { zhuangStrengthThr: 50 });
    g('gate_lines_omitted', mkConv(), undefined, false);
    fixtures.push(fx('tpa_conviction_gate',
      'evaluateConvictionGate：四码优先级/恰线（≤、dumped 严格 <）/NaN 与 ±Infinity quirk（仅 top1HoldFrac 有 finite 检查）/线条缺失/unavailable fail-open/lines 非法先 throw',
      '_test_tpa_conviction.cjs C1-C7 / spec §3.1.5 + O-7', ops));
  }

  return fixtures;
}

// ───────────────────────── 2. tpa-gate.json ─────────────────────────

const baseProfile = (over = {}) => Object.assign({
  rawTotal: 5, tokenCount: 5,
  buckets: { total: 5, dust: 0, tiny: 0, small: 0, medium: 5, big: 0 },
  dustRatio: 0, lowRatio: 0, lowTinyRatio: 0,
  badAction: false, totalBnb: 1, tickCount: 5, aggregatedTradeCount: 5, avgBnb: 0.2,
  buyCount: 5, sellCount: 0, largeTradeCount: 0, effectiveTradeCount: 5,
  tier2CrashBlockSellCount: 0, tier2Ratio: 0, badCount14d: 0, badRatio: 0,
  earlyLargeBuyCount: 0, crashLargeSellCount: 0, badBuyCount: 0, badSellCount: 0,
  badBuyRatio: 0, badSellRatio: 0, avgHoldSeconds: 0, medianHoldSeconds: null,
  firstSeenMs: null, source: 'realtime', dataThroughMs: null,
}, over);

const baseBuilt = (over = {}) => Object.assign({
  rawTotal: 12, tokenCount: 10, tickCount: 33, totalBnb: 4.5, aggregatedTradeCount: 20,
  avgBnb: 0.225, buyCount: 17, sellCount: 16, largeTradeCount: 2, effectiveTradeCount: 25,
  effectiveTokenCount: 8,
  buckets: { total: 10, dust: 3, tiny: 2, small: 1, medium: 3, big: 1 },
  dustRatio: 0.3, lowRatio: 0.2, lowTinyRatio: 0.1,
  avgHoldSeconds: 123.4, medianHoldSeconds: 99, firstSeenMs: T0,
  badAction: false, badCount14d: 2, badBuyCount: 1, badSellCount: 1,
  earlyLargeBuyCount: 3, crashLargeSellCount: 1, badBuyRatio: 0.1, badSellRatio: 0.2,
  badRatio: 0.15, tier2CrashBlockSellCount: 1, tier2Ratio: 0.05,
}, over);

function buildGateFixtures() {
  const fixtures = [];

  // 1) tpa_gate_pure
  {
    const ops = [];
    o(ops, 'tpaGate.constants', 'pure_constants');
    o(ops, 'tpaGate.resolveLines', 'lines_empty', { cfg: {} });
    o(ops, 'tpaGate.resolveLines', 'lines_null_cfg', { cfg: null });
    o(ops, 'tpaGate.resolveLines', 'lines_null', { cfg: { lines: null } });
    o(ops, 'tpaGate.resolveLines', 'lines_empty_obj', { cfg: { lines: {} } });
    o(ops, 'tpaGate.resolveLines', 'lines_partial_score_string', { cfg: { lines: { scoreThr: '1.5' } } });
    o(ops, 'tpaGate.resolveLines', 'lines_score_string_x_throw', { cfg: { lines: { scoreThr: 'x' } } });
    o(ops, 'tpaGate.resolveLines', 'lines_ratio_infinity_throw', { cfg: { lines: { ratioThr: Infinity } } });
    o(ops, 'tpaGate.resolveLines', 'lines_null_values_defaults', { cfg: { lines: { scoreThr: null, ratioThr: undefined } } });

    const base = { lines: H.mods().TPA.DEFAULT_LINES, score: 3, ratio: 5, ratioInfinite: false, gmgnExempt: false, holdersAnalyzed: 10, topHoldersSummary: [], zhuang: {} };
    const ev = (id, inp) => o(ops, 'tpaGate.evaluate', id, { input: inp });
    ev('eval_legacy_pass', base);
    ev('eval_legacy_score_exact_2_hit', { ...base, score: 2.0 });
    ev('eval_legacy_score_201_pass', { ...base, score: 2.01 });
    ev('eval_legacy_score_negative_hit', { ...base, score: -1 });
    ev('eval_legacy_ratio_exact_03_hit', { ...base, score: 5, ratio: 0.3 });
    ev('eval_legacy_ratio_0299_hit', { ...base, score: 5, ratio: 0.299 });
    ev('eval_legacy_ratio_0301_pass', { ...base, score: 5, ratio: 0.301 });
    ev('eval_legacy_ratio_infinite_pass', { ...base, score: 5, ratio: null, ratioInfinite: true });
    ev('eval_legacy_ratio_null_pass', { ...base, score: null, ratio: null, ratioInfinite: false });
    ev('eval_legacy_gmgn_exempt_truthy', { ...base, score: 0.5, ratio: 0.1, gmgnExempt: 'yes' });
    ev('eval_legacy_gmgn_exempt_zero', { ...base, score: 0.5, ratio: 0.1, gmgnExempt: 0 });
    ev('eval_lines_empty_no_merge', { ...base, lines: {}, score: 1, ratio: 0.1 });
    ev('eval_lines_partial_no_merge', { ...base, lines: { scoreThr: 1 }, score: 1.5, ratio: 0.1 });
    ev('eval_fields_passthrough', {
      ...base, score: 1.567, ratio: 1.417,
      zhuang: { zhuangScore: 1, retailScore: 2, newWalletScore: 3, neutralScore: 4, minZR: 5, gapZR: 6, zhuangPct: 11, newWalletPct: 12, retailPct: 13, neutralPct: 14, holderCount: 7 },
      walletHoldingPct: 4.2, gmgnUserPct: 33.3, holdersAnalyzed: 12, topHoldersSummary: [1, 2, 3, 4, 5, 6],
      durationMs: 88, asOfMs: T0, ratioInfinite: false, score: 3, ratio: 5,
    });
    ev('eval_conviction_pass_legacy_hit_D2', {
      ...base, lines: H.mods().TPA.DEFAULT_LINES, score: 1.2, ratio: null, ratioInfinite: false,
      conviction: { available: true, zhuang: { top1HoldFrac: 1 }, retail: { willingness: 90 }, zhuangStrength: 90, retailWillingness: 90, convictionScore: 90 },
      convictionEnabled: true,
    });
    ev('eval_conviction_hit', {
      ...base, score: 5, ratio: 5,
      conviction: { available: true, zhuang: { top1HoldFrac: 0.5 }, retail: { willingness: 90 }, zhuangStrength: 90, retailWillingness: 90, convictionScore: 90 },
    });
    ev('eval_conviction_disabled_with_object', {
      ...base, score: 5, ratio: 5,
      conviction: { available: true, zhuangStrength: 77, retailWillingness: 66, convictionScore: 71.5 },
      convictionEnabled: false,
    });
    ev('eval_conviction_missing_flag_enabled_default', {
      ...base, score: 5, ratio: 5,
      conviction: { available: false, reason: 'no_token_ticks', zhuangStrength: 12 },
    });
    ev('eval_conviction_missing_object_enabled_flag', { ...base, score: 1, convictionEnabled: true });
    ev('eval_conviction_gmgn_exempt_precedence', {
      ...base, gmgnExempt: 1,
      conviction: { available: true, zhuang: { top1HoldFrac: 0.1 }, retail: { willingness: 1 }, zhuangStrength: 1, convictionScore: 1 },
    });
    ev('eval_conviction_lines_empty_object', {
      ...base,
      conviction: { available: true, zhuang: { top1HoldFrac: 1 }, retail: { willingness: 90 }, zhuangStrength: 90, retailWillingness: 90, convictionScore: 90 },
      convictionLines: {},
    });
    ev('eval_conviction_lines_invalid_throw', {
      ...base, score: 5, ratio: 5,
      conviction: { available: true },
      convictionLines: { zhuangStrengthThr: 'x' },
    });
    ev('eval_conviction_lines_invalid_not_thrown_when_disabled', {
      ...base, score: 5, ratio: 5,
      conviction: { available: true }, convictionEnabled: false,
      convictionLines: { zhuangStrengthThr: 'x' },
    });
    ev('eval_legacy_score_string_coercion_O8', { ...base, score: '1.2' });
    ev('eval_legacy_score_string_bad_O8', { ...base, score: 'abc' });
    ev('eval_legacy_ratio_string_coercion_O8', { ...base, score: 5, ratio: '0.2' });
    ev('eval_input_minimal_undefined_fields', {});

    // buildTpaGateRow
    const row = (id, activation, tpa) => o(ops, 'tpaGate.buildRow', id, { activation, tpa });
    const convHitTpa = {
      status: 'assessed', model: 'conviction-v1', hit: true, code: 'low_retail_willingness',
      zhuangStrength: 69.7, retailWillingness: 44.1, convictionScore: 56.9, holdersAnalyzed: 6,
      conviction: { available: true, zhuang: { top1HoldFrac: 1 }, retail: { willingness: 44.1 } },
      lines: H.mods().TPA.DEFAULT_LINES, convictionLines: H.mods().C.DEFAULT_CONVICTION_LINES,
    };
    row('row_conviction_hit_active', 'active', convHitTpa);
    row('row_conviction_hit_skip', 'skip', convHitTpa);
    row('row_conviction_unavailable', 'active', {
      ...convHitTpa, hit: false, code: null,
      conviction: { available: false, reason: 'no_token_ticks' },
    });
    row('row_conviction_unavailable_no_reason', 'active', {
      ...convHitTpa, hit: false, code: null, conviction: { available: false },
    });
    row('row_conviction_null_hf', 'active', {
      ...convHitTpa, hit: false, code: null,
      conviction: { available: true, zhuang: { top1HoldFrac: null } },
    });
    row('row_conviction_lines_empty_object_N12', 'active', {
      ...convHitTpa, convictionLines: {},
    });
    const legacyHitTpa = {
      status: 'assessed', model: 'legacy', hit: true, code: 'low_score',
      score: 1.2, ratio: null, ratioInfinite: false, holdersAnalyzed: 5,
      lines: H.mods().TPA.DEFAULT_LINES, convictionLines: null,
    };
    row('row_legacy_hit_score_1_2', 'active', legacyHitTpa);
    row('row_legacy_score_rounding', 'active', { ...legacyHitTpa, score: 1.235, ratio: 1.205 });
    row('row_legacy_ratio_infinite', 'active', { ...legacyHitTpa, score: null, ratio: null, ratioInfinite: true });
    row('row_legacy_both_null', 'active', { ...legacyHitTpa, score: null, ratio: null, ratioInfinite: false });
    row('row_activation_null', null, convHitTpa);
    row('row_insufficient_data', 'active', { status: 'insufficient_data', reason: 'no_positive_holders', lines: H.mods().TPA.DEFAULT_LINES });
    row('row_fail_skip', 'skip', { status: 'fail', reason: 'boom', lines: H.mods().TPA.DEFAULT_LINES });
    row('row_null_tpa_active', 'active', null);
    row('row_null_tpa_skip', 'skip', null);
    row('row_unknown_status', 'active', { status: 'weird' });

    // buildTpaFactorsSnapshot
    const snap = (id, tpa) => o(ops, 'tpaGate.factorsSnapshot', id, { tpa });
    snap('snap_legacy_full', {
      status: 'assessed', model: 'legacy', score: 1.5, ratio: 2.5, ratioInfinite: false,
      zhuangScore: 1, retailScore: 2, newWalletScore: 3, neutralScore: 4, minZR: 0.1, gapZR: 0.2,
      zhuangPct: 10, newWalletPct: 20, retailPct: 30, neutralPct: 40, zhuangHolderCount: 3,
      walletHoldingPct: 5, gmgnUserPct: 10, gmgnExempt: 0, durationMs: 12,
      zhuangStrength: null, retailWillingness: null, convictionScore: null,
      conviction: null, walletHistory: null,
    });
    snap('snap_conviction_full', {
      status: 'assessed', model: 'conviction-v1', score: 1.5, ratio: null, ratioInfinite: true,
      zhuangScore: 1, retailScore: 2, newWalletScore: 3, neutralScore: 4, minZR: 0.1, gapZR: 0.2,
      zhuangPct: 10, newWalletPct: 20, retailPct: 30, neutralPct: 40, zhuangHolderCount: 7,
      walletHoldingPct: 5, gmgnUserPct: 10, gmgnExempt: 1, durationMs: 0,
      zhuangStrength: 69.7, retailWillingness: 44.1, convictionScore: 56.9,
      conviction: {
        available: true,
        zhuang: { retention: 0.9, top3BuyBnbSum: 1.235, top1HoldFrac: 1 },
        retail: { retention: 0.4, holderCount: 2, recentSellRatio: 0.3 },
      },
      walletHistory: { available: true, score: 3.322, top3Score: null, holderCount: 4, holdersWithHistory: 2 },
    });
    snap('snap_conviction_wallethistory_unavailable', {
      status: 'assessed', model: 'conviction-v1', score: null, ratio: null, ratioInfinite: false,
      zhuangHolderCount: 0, gmgnExempt: 0, durationMs: 1,
      zhuangStrength: undefined, retailWillingness: 0, convictionScore: 0,
      conviction: { available: false, reason: 'no_token_ticks' },
      walletHistory: { available: false, score: 5 },
    });
    snap('snap_model_fallback_legacy', { status: 'assessed' });
    snap('snap_rounding_half', {
      status: 'assessed', model: 'conviction-v1',
      conviction: {
        available: true,
        zhuang: { retention: 0.8945, top3BuyBnbSum: 0.00005, top1HoldFrac: 0.8 },
        retail: { retention: 0.4055, holderCount: 2, recentSellRatio: 0.4875 },
      },
    });
    snap('snap_positions_undefined', {
      status: 'assessed', model: 'legacy',
      zhuangStrength: null, retailWillingness: null, convictionScore: null,
    });
    snap('snap_empty_tpa', { status: 'assessed' });
    snap('snap_null', null);
    snap('snap_fail', { status: 'fail', reason: 'boom' });
    snap('snap_insufficient', { status: 'insufficient_data' });

    fixtures.push(fx('tpa_gate_pure',
      'tpa-gate 纯函数核：resolveTpaLines 默认/字符串强制/非法 throw；evaluateTpaGate legacy×conviction×gmgnExempt×enabled×lines={}×convictionLines={}×非法 convictionLines $jsThrow；buildTpaGateRow 五态/文案/舍入/∞；buildTpaFactorsSnapshot 34 键/可空转换/rounding/walletHistory',
      '_test_tpa_gate.cjs A1-A4 / _test_tpa_conviction.cjs D1-D6 / spec §3.2.1', ops));
  }

  // 2) tpa_gate_merge
  {
    const ops = [];
    const m = (id, hasExp, exp) => o(ops, 'tpaGate.mergeConfig', id, hasExp ? { exp } : {});
    m('merge_missing', false);
    m('merge_null', true, null);
    m('merge_undefined', true, undefined);
    m('merge_string', true, 'abc');
    m('merge_array', true, [1, 2]);
    m('merge_number', true, 5);
    m('merge_empty_obj', true, {});
    m('merge_partial_top', true, { profileLookbackDays: 7, maxHoldersToAnalyze: 5 });
    m('merge_walletScore_null', true, { walletScore: null });
    m('merge_walletScore_partial_no_params', true, { walletScore: { enabled: true, topN: 5 } });
    m('merge_walletScore_params_null', true, { walletScore: { enabled: true, params: null } });
    m('merge_walletScore_params_override', true, { walletScore: { enabled: true, strategy: 'v1', topNMode: 'top', params: { largeTradeBnb: 0.5, x: 1 } } });
    m('merge_gmgnFilter_null', true, { gmgnFilter: null });
    m('merge_gmgnFilter_partial', true, { gmgnFilter: { enabled: true } });
    m('merge_gmgnFilter_enabled_string', true, { gmgnFilter: { enabled: 'true', exemptPct: 20 } });
    m('merge_conviction_null', true, { conviction: null });
    m('merge_conviction_partial', true, { conviction: { zhuangTopN: 5, lines: { convictionThr: 75 } } });
    m('merge_conviction_lines_empty', true, { conviction: { lines: {} } });
    m('merge_conviction_nonobject', true, { conviction: 5 });
    m('merge_lines_partial_no_submerge', true, { lines: { scoreThr: 1 } });
    m('merge_lines_null', true, { lines: null });
    m('merge_unknown_key', true, { foo: 'bar' });
    fixtures.push(fx('tpa_gate_merge',
      'mergeConfig：null/非对象/数组/字符串；walletScore null/缺 params/params null/params 覆盖；gmgnFilter null/部分/脏 enabled；conviction null/部分/lines 部分/非对象；exp.lines 无子键合并；未知键透传',
      '_test_tpa_gate.cjs / spec §3.2.1 / O-3', ops));
  }

  // 3) tpa_gate_index
  {
    const ops = [];
    const svc = (id, input) => o(ops, 'tpaGate.service', id, input);
    const ticks3 = [
      mkTick(A, TOK, T0 + 1000), mkTick(B, TOK, T0 + 2000), mkTick(A, TOK, T0 + 3000),
      { ...mkTick(null, TOK, T0 + 4000), trader_address: '0xraw' },
      { ...mkTick(null, TOK, T0 + 5000), trader_address: null },
    ];
    svc('index_set_standard', {
      clock: { mode: 'fixed', value: T0 },
      steps: [
        { op: 'setWalletTicksIndex', ticks: ticks3 },
        { op: 'state', keys: ['_walletTicksPreloaded', '_tokenTicksPreloaded'] },
      ],
    });
    svc('index_set_wallet_keys', {
      steps: [
        { op: 'setWalletTicksIndex', ticks: ticks3 },
        { op: 'state', keys: ['_walletTicksPreloaded'] },
      ],
    });
    svc('index_set_empty_clears', {
      steps: [
        { op: 'setWalletTicksIndex', ticks: ticks3 },
        { op: 'setWalletTicksIndex', ticks: [] },
        { op: 'state', keys: ['_walletTicksPreloaded', '_tokenTicksPreloaded'] },
      ],
    });
    svc('index_set_null_nonarray', {
      steps: [
        { op: 'setWalletTicksIndex', ticks: null },
        { op: 'setWalletTicksIndex', ticks: 'x' },
        { op: 'state', keys: ['_walletTicksPreloaded', '_tokenTicksPreloaded'] },
      ],
    });
    svc('index_set_missing_blocktime_warn', {
      steps: [
        { op: 'setWalletTicksIndex', ticks: [
          { token_address: TOK, sender_address: A, trader_address: null },
          { ...mkTick(B, TOK, T0 + 1000), block_time: undefined },
          mkTick(A, TOK, T0 + 2000),
        ] },
      ],
    });
    svc('index_init_ingest', {
      clock: { mode: 'fixed', value: T0 + 1234 },
      steps: [
        { op: 'ingestWalletTick', tick: mkTick(A, TOK, T0 + 1) },
        { op: 'initWalletTicksBuffer' },
        { op: 'ingestWalletTick', tick: null },
        { op: 'ingestWalletTick', tick: mkTick(A, TOK, T0 + 1000, 'buy', 0.00001, 10) },
        { op: 'ingestWalletTick', tick: { ...mkTick(null, TOK, T0 + 2000), sender_address: null, trader_address: '0xraw' } },
        { op: 'ingestWalletTick', tick: { ...mkTick(null, TOK, T0 + 3000), sender_address: null, trader_address: null } },
        { op: 'state', keys: ['_walletTicksPreloaded', '_tokenTicksPreloaded', '_liveTicksBufferStartMs'] },
      ],
    });
    // trim standard with 24h retain
    svc('index_trim_standard', {
      clock: { mode: 'fixed', value: T0 },
      config: { liveTicksRetainHours: 24 },
      steps: [
        { op: 'initWalletTicksBuffer' },
        { op: 'setLiveStart', ms: T0 },
        { op: 'ingestWalletTick', tick: mkTick(A, TOK, T0 + 0) },
        { op: 'ingestWalletTick', tick: mkTick(A, TOK, T0 + 3600e3) },
        { op: 'trimWalletTicksBuffer', nowMs: T0 + 25 * 3600e3 },
        { op: 'trimWalletTicksBuffer', nowMs: T0 + 25 * 3600e3 },
        { op: 'trimWalletTicksBuffer', nowMs: T0 + 24 * 3600e3 },
        { op: 'state', keys: ['_walletTicksPreloaded', '_tokenTicksPreloaded', '_liveTicksBufferStartMs', '_liveTicksTrimmedRows'] },
      ],
    });
    svc('index_trim_default_null', {
      steps: [
        { op: 'initWalletTicksBuffer' },
        { op: 'trimWalletTicksBuffer', nowMs: T0 },
      ],
    });
    svc('index_trim_not_initialized', {
      config: { liveTicksRetainHours: 1 },
      steps: [{ op: 'trimWalletTicksBuffer', nowMs: T0 }],
    });
    svc('index_trim_cutoff_before_start', {
      clock: { mode: 'fixed', value: T0 },
      config: { liveTicksRetainHours: 1 },
      steps: [
        { op: 'initWalletTicksBuffer' },
        { op: 'trimWalletTicksBuffer', nowMs: T0 + 1000 },
        { op: 'state', keys: ['_liveTicksBufferStartMs'] },
      ],
    });
    // B9: wallet & token each 2 rows, trim 1 each -> {rows:1,wallets:0}
    svc('index_trim_wallet_and_token_rows_B9', {
      clock: { mode: 'fixed', value: T0 },
      config: { liveTicksRetainHours: 1 },
      steps: [
        { op: 'initWalletTicksBuffer' },
        { op: 'setLiveStart', ms: T0 },
        { op: 'ingestWalletTick', tick: mkTick(A, TOK, T0) },
        { op: 'ingestWalletTick', tick: mkTick(A, TOK, T0 + 3600e3) },
        { op: 'trimWalletTicksBuffer', nowMs: T0 + 3600e3 + 1000 },
        { op: 'state', keys: ['_walletTicksPreloaded', '_tokenTicksPreloaded'] },
      ],
    });
    // token-only rows trim -> rows 0
    svc('index_trim_token_only_rows_B9', {
      clock: { mode: 'fixed', value: T0 },
      config: { liveTicksRetainHours: 1 },
      steps: [
        { op: 'initWalletTicksBuffer' },
        { op: 'setLiveStart', ms: T0 },
        { op: 'ingestWalletTick', tick: { ...mkTick(null, TOK, T0), sender_address: null, trader_address: null } },
        { op: 'ingestWalletTick', tick: { ...mkTick(null, TOK, T0), sender_address: null, trader_address: null } },
        { op: 'ingestWalletTick', tick: mkTick(A, '0xother', T0 + 3600e3) },
        { op: 'setLiveStart', ms: T0 },
        { op: 'trimWalletTicksBuffer', nowMs: T0 + 3600e3 + 1000 },
        { op: 'state', keys: ['_walletTicksPreloaded', '_tokenTicksPreloaded'] },
      ],
    });
    svc('index_trim_wallet_emptied_and_null_tick', {
      clock: { mode: 'fixed', value: T0 },
      config: { liveTicksRetainHours: 1 },
      steps: [
        { op: 'initWalletTicksBuffer' },
        { op: 'setLiveStart', ms: T0 },
        { op: 'ingestWalletTick', tick: mkTick(A, TOK, T0) },
        { op: 'ingestWalletTick', tick: mkTick(B, TOK, T0 + 3600e3) },
        { op: 'trimWalletTicksBuffer', nowMs: T0 + 3600e3 + 1000 },
        { op: 'state', keys: ['_walletTicksPreloaded', '_tokenTicksPreloaded', '_liveTicksTrimmedRows'] },
      ],
    });
    svc('index_trim_timestamp_priority_and_null_row', {
      clock: { mode: 'fixed', value: T0 },
      config: { liveTicksRetainHours: 1 },
      steps: [
        { op: 'initWalletTicksBuffer' },
        { op: 'setLiveStart', ms: T0 },
        { op: 'ingestWalletTick', tick: { ...mkTick(A, TOK, T0 + 2 * 3600e3), timestamp: T0 + 2 * 3600e3, block_time: new Date(T0).toISOString() } },
        { op: 'ingestWalletTick', tick: { ...mkTick(A, TOK, T0), timestamp: T0, block_time: new Date(T0 + 2 * 3600e3).toISOString() } },
        { op: 'trimWalletTicksBuffer', nowMs: T0 + 3600e3 + 1000 },
        { op: 'state', keys: ['_walletTicksPreloaded'] },
      ],
    });
    svc('index_destroy_clears', {
      steps: [
        { op: 'initWalletTicksBuffer' },
        { op: 'ingestWalletTick', tick: mkTick(A, TOK, T0) },
        { op: 'presetCache', walletProfiles: [[A, { ts: T0, profile: { tokenCount: 1 } }]], tokenProfiles: [[TOK, null]] },
        { op: 'destroy' },
        { op: 'state', keys: ['_walletTicksPreloaded', '_tokenTicksPreloaded', '_liveTicksBufferStartMs', '_walletProfileCache', '_tokenProfileCache'] },
      ],
    });
    fixtures.push(fx('tpa_gate_index',
      'TpaGateService 内存索引：setWalletTicksIndex（wallet=sender||trader/双 null/空数组清空/缺 block_time warn）；init/ingest（未 init no-op/null 安全/sender 回退）；trim（timestamp 优先/cutoff/幂等/回拨/空钱包删键/token 同裁/B9 返回 rows 仅计钱包删行/start 单调）；destroy',
      '_test_tpa_gate.cjs B1-B4 / _test_tpa_conviction.cjs E1 / spec §3.2.2 / QA B9', ops));
  }

  // 4) tpa_gate_evaluate
  {
    const ops = [];
    const evalScript = (id, input) => o(ops, 'tpaGate.service', id, input);
    const profA = baseProfile();
    const profB = baseProfile({ rawTotal: 3, tokenCount: 3, buckets: { total: 3, dust: 0, tiny: 0, small: 0, medium: 3, big: 0 }, totalBnb: 0.5, avgBnb: 0.1, buyCount: 3, effectiveTradeCount: 3 });
    const tickBuyA = mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 2000);
    const tickBuyB = mkTick(B, TOK, T0 + 2000, 'buy', 0.3, 1000);
    const faState = (pairs, extra = {}) => ({
      walletNetTokens: pairs,
      walletRoutedBuyBnb: [],
      creatorAddress: null, totalSupply: 1e9, totalBuyTokens: 3000, totalSellTokens: 0,
      ...extra,
    });
    // C2 assess with pre-filled profile cache + token ticks
    evalScript('eval_assess_c2', {
      clock: { mode: 'fixed', value: T0 },
      steps: [
        { op: 'setWalletTicksIndex', ticks: [tickBuyA, tickBuyB] },
        { op: 'presetCache', walletProfiles: [[A, { ts: NOW - 1000, profile: profA }], [B, { ts: NOW - 1000, profile: profB }]], tokenProfiles: [[TOK, null]] },
        { op: 'evaluate', tokenAddress: TOK, faState: faState([[A, 2000], [B, 1000]]), asOfMs: NOW },
      ],
    });
    // C3 live buffer path
    evalScript('eval_live_buffer_c3', {
      clock: { mode: 'fixed', value: T0 },
      steps: [
        { op: 'initWalletTicksBuffer' },
        { op: 'ingestWalletTick', tick: tickBuyA },
        { op: 'presetCache', walletProfiles: [[A, { ts: NOW - 1000, profile: profA }]], tokenProfiles: [[TOK, null]] },
        { op: 'evaluate', tokenAddress: TOK, faState: faState([[A, 2000]]), asOfMs: NOW },
      ],
    });
    // D1 insufficient_data
    evalScript('eval_insufficient_D1', {
      clock: { mode: 'fixed', value: T0 },
      steps: [
        { op: 'setWalletTicksIndex', ticks: [tickBuyA] },
        { op: 'evaluate', tokenAddress: TOK, faState: faState([]), asOfMs: NOW },
      ],
    });
    // D2 fail pipeline exception (override via walletScore:null O-3)
    evalScript('eval_fail_walletScore_null_O3', {
      config: { walletScore: null },
      clock: { mode: 'fixed', value: T0 },
      steps: [
        { op: 'setWalletTicksIndex', ticks: [tickBuyA] },
        { op: 'presetCache', walletProfiles: [[A, { ts: NOW - 1000, profile: profA }]], tokenProfiles: [[TOK, null]] },
        { op: 'evaluate', tokenAddress: TOK, faState: faState([[A, 2000]]), asOfMs: NOW },
      ],
    });
    // D3 gmgnExempt: A1 direct 400, A2 routed 3600 -> pct 90
    const profGM = baseProfile({ rawTotal: 4, tokenCount: 4, buckets: { total: 4, dust: 0, tiny: 0, small: 0, medium: 4, big: 0 }, totalBnb: 0.6, avgBnb: 0.15, buyCount: 4, effectiveTradeCount: 4 });
    evalScript('eval_gmgn_exempt_D3', {
      config: { gmgnFilter: { enabled: true, exemptPct: 60 } },
      clock: { mode: 'fixed', value: T0 },
      steps: [
        { op: 'setWalletTicksIndex', ticks: [
          mkTick(A, TOK, T0 + 1000, 'buy', 0.1, 400),
          mkTick(B, TOK, T0 + 2000, 'buy', 0.9, 3600),
        ] },
        { op: 'presetCache', walletProfiles: [[A, { ts: NOW - 1000, profile: profA }]], tokenProfiles: [[TOK, null]] },
        { op: 'evaluate', tokenAddress: TOK, faState: faState([[A, 400], [B, 3600]], { walletRoutedBuyBnb: [[B, 0.9]] }), asOfMs: NOW },
      ],
    });
    // D4 default conviction path with 2 holders
    evalScript('eval_conviction_default_D4', {
      clock: { mode: 'fixed', value: T0 },
      steps: [
        { op: 'setWalletTicksIndex', ticks: [tickBuyA, tickBuyB] },
        { op: 'presetCache', walletProfiles: [[A, { ts: NOW - 1000, profile: profA }], [B, { ts: NOW - 1000, profile: profB }]], tokenProfiles: [[TOK, null]] },
        { op: 'evaluate', tokenAddress: TOK, faState: faState([[A, 2000], [B, 1000]]), asOfMs: NOW },
      ],
    });
    // D4b conviction disabled -> legacy model
    evalScript('eval_conviction_disabled_D4b', {
      config: { conviction: { enabled: false } },
      clock: { mode: 'fixed', value: T0 },
      steps: [
        { op: 'setWalletTicksIndex', ticks: [tickBuyA, tickBuyB] },
        { op: 'presetCache', walletProfiles: [[A, { ts: NOW - 1000, profile: profA }], [B, { ts: NOW - 1000, profile: profB }]], tokenProfiles: [[TOK, null]] },
        { op: 'evaluate', tokenAddress: TOK, faState: faState([[A, 2000], [B, 1000]]), asOfMs: NOW },
      ],
    });
    // D5 top5 summary with 6 holders
    const holders6 = ['0xd1', '0xd2', '0xd3', '0xd4', '0xd5', '0xd6'].map((p, i) => '0x' + p.slice(2).padEnd(40, '0'));
    const ticks6 = holders6.map((a, i) => mkTick(a, TOK, T0 + 1000 + i * 1000, 'buy', 0.5, 1000 + i));
    evalScript('eval_top5_summary_D5', {
      clock: { mode: 'fixed', value: T0 },
      steps: [
        { op: 'setWalletTicksIndex', ticks: ticks6 },
        { op: 'presetCache', walletProfiles: holders6.map((a) => [a, { ts: NOW - 1000, profile: profA }]), tokenProfiles: [[TOK, null]] },
        { op: 'evaluate', tokenAddress: TOK, faState: faState(holders6.map((a, i) => [a, 1000 + i])), asOfMs: NOW },
      ],
    });
    // no index: conviction no_token_ticks, walletHistory disabled_or_no_index
    evalScript('eval_no_index_unavailable', {
      clock: { mode: 'fixed', value: T0 },
      steps: [
        { op: 'presetCache', walletProfiles: [[A, { ts: NOW - 1000, profile: profA }]], tokenProfiles: [[TOK, null]] },
        { op: 'evaluate', tokenAddress: TOK, faState: faState([[A, 2000]]), asOfMs: NOW },
      ],
    });
    // walletHistory end-to-end
    const TH = '0x' + '1'.repeat(40);
    const TH2 = '0x' + '2'.repeat(40);
    evalScript('eval_wallet_history_e2e', {
      clock: { mode: 'fixed', value: T0 },
      steps: [
        { op: 'setWalletTicksIndex', ticks: [
          tickBuyA,
          { ...mkTick(A, TH, T0 - 10000, 'buy', 0.1, 100) },
          { ...mkTick(A, TH2, T0 - 9000, 'buy', 0.1, 100) },
          // current token ticks for conviction + history token price series sharing token index
          { ...mkTick(A, TH, T0 - 5000, 'buy', 0.1, 100) },
          { ...mkTick(X, TH, T0 - 5000, 'buy', 0.1, 100), price_usd: 5, price_bnb: 5e-9 },
          { ...mkTick(X, TH2, T0 - 5000, 'buy', 0.1, 100), price_usd: 10, price_bnb: 10e-9 },
        ] },
        { op: 'presetCache', walletProfiles: [[A, { ts: NOW - 1000, profile: profA }]], tokenProfiles: [[TOK, null], [TH, { category: 'wash' }], [TH2, { category: 'normal' }]] },
        { op: 'evaluate', tokenAddress: TOK, faState: faState([[A, 2000]]), asOfMs: NOW },
      ],
    });
    // cache TTL negative delta hits cache; asOf omitted fallback
    evalScript('eval_cache_negative_delta_hit', {
      clock: { mode: 'fixed', value: T0 + 5000 },
      steps: [
        { op: 'setWalletTicksIndex', ticks: [tickBuyA] },
        { op: 'presetCache', walletProfiles: [[A, { ts: NOW + 1000, profile: profA }]], tokenProfiles: [[TOK, null]] },
        { op: 'evaluate', tokenAddress: TOK, faState: faState([[A, 2000]]), asOfMs: NOW },
      ],
    });
    evalScript('eval_asof_missing_uses_clock', {
      clock: { mode: 'fixed', value: T0 + 7777 },
      steps: [
        { op: 'setWalletTicksIndex', ticks: [tickBuyA] },
        { op: 'presetCache', walletProfiles: [[A, { ts: T0 + 7777 - 100, profile: profA }]], tokenProfiles: [[TOK, null]] },
        { op: 'evaluate', tokenAddress: TOK, faState: faState([[A, 2000]]) },
      ],
    });
    evalScript('eval_gmgn_exemptPct_zero_boundary', {
      config: { gmgnFilter: { enabled: true, exemptPct: 0 } },
      clock: { mode: 'fixed', value: T0 },
      steps: [
        { op: 'setWalletTicksIndex', ticks: [tickBuyA] },
        { op: 'presetCache', walletProfiles: [[A, { ts: NOW - 1000, profile: profA }]], tokenProfiles: [[TOK, null]] },
        { op: 'evaluate', tokenAddress: TOK, faState: faState([[A, 2000]], { walletRoutedBuyBnb: [] }), asOfMs: NOW },
      ],
    });
    fixtures.push(fx('tpa_gate_evaluate',
      'TpaGateService.evaluate 内存路径（零 DB，_getClient=throwing；预填 _walletProfileCache 注入画像→锁 TPA wrapper；score/zhuang 字段由真实 wallet-scorer 计算=O-2 依赖）：assess/insufficient/fail(O-3 walletScore:null)/gmgnExempt/top5/无索引 unavailable/conviction 启用与回退/walletHistory 端到端/cache 负差命中/asOf 缺省回落时钟/gmgnFilter exemptPct 0',
      '_test_tpa_gate.cjs C2/D1-D5 / _test_tpa_conviction.cjs E2 / spec §3.2.3 / QA O-2/O-3', ops,
      'O-2：画像输入经 _walletProfileCache 注入（不调 builder）；score/ratio/zhuang* 字段由真实 wallet-scorer 计算（其权威 spec 另立）。'));
  }

  // 5) tpa_gate_helpers
  {
    const ops = [];
    const svcCall = (id, input) => o(ops, 'tpaGate.service', id, input);
    svcCall('helper_pack_profile_full', {
      steps: [
        { op: 'call', method: '_packProfile', args: [baseBuilt(), { source: 'realtime' }] },
      ],
    });
    svcCall('helper_pack_profile_empty_built', {
      steps: [{ op: 'call', method: '_packProfile', args: [{}] }],
    });
    svcCall('helper_pack_profile_highfreq_199', {
      steps: [{ op: 'call', method: '_packProfile', args: [baseBuilt({ rawTotal: 199, tokenCount: 199, dustRatio: 0.3, lowRatio: 0.2, lowTinyRatio: 0.1 }), { source: 'realtime' }] }],
    });
    svcCall('helper_pack_profile_highfreq_200', {
      steps: [{ op: 'call', method: '_packProfile', args: [baseBuilt({ rawTotal: 250, tokenCount: 200, dustRatio: 0.3, lowRatio: 0.2, lowTinyRatio: 0.1 }), { source: 'x' }] }],
    });
    svcCall('helper_pack_profile_nullish_and_truthy', {
      steps: [{
        op: 'call', method: '_packProfile',
        args: [{
          rawTotal: 5, tokenCount: 5, buckets: null, dustRatio: null, lowRatio: undefined, lowTinyRatio: 0.4,
          badAction: 'yes', totalBnb: null, tickCount: undefined, aggregatedTradeCount: null,
          avgBnb: null, buyCount: null, sellCount: null, largeTradeCount: null, effectiveTradeCount: null,
          tier2CrashBlockSellCount: null, tier2Ratio: undefined, badCount14d: null, badRatio: null,
          earlyLargeBuyCount: null, crashLargeSellCount: null, badBuyCount: null, badSellCount: null,
          badBuyRatio: null, badSellRatio: null, avgHoldSeconds: null, medianHoldSeconds: null,
          firstSeenMs: null,
        }, {}],
      }],
    });
    const np = (id, r) => svcCall(id, { steps: [{ op: 'call', method: '_normalizeTokenProfile', args: [r] }] });
    np('helper_normalize_profile_null', null);
    np('helper_normalize_profile_undefined', undefined);
    np('helper_normalize_profile_empty', {});
    np('helper_normalize_profile_full', {
      category: 'wash',
      profile: {
        category: 'other', flash_crash_period: { peakTime: 1, floorTime: 2 }, violent_crash_blocks: [10, 11],
        first_tick_time: '2026-12-24T00:00:00.000Z', classified_at: '2026-12-24T00:00:01.000Z', category_visible_at: '2026-12-24T00:00:02.000Z',
      },
      classified_at: '2026-12-24T00:00:03.000Z', category_visible_at: '2026-12-24T00:00:04.000Z',
    });
    np('helper_normalize_profile_from_inner', {
      profile: {
        category: 'normal', first_tick_time: 1766000000000,
        classified_at: '2026-12-24T00:00:01.000Z', category_visible_at: '2026-12-24T00:00:02.000Z',
      },
    });
    np('helper_normalize_profile_bad_dates_and_times', {
      category: 'x',
      profile: {
        first_tick_time: 'not-a-date', classified_at: 'bad-date', category_visible_at: 'also-bad',
        violent_crash_blocks: [],
      },
    });
    np('helper_normalize_profile_empty_strings', {
      category: '',
      profile: { category: '', first_tick_time: '', classified_at: '', category_visible_at: '' },
    });
    np('helper_normalize_profile_toplevel_empty_fallback_inner', {
      category: null,
      profile: { category: 'inner', first_tick_time: null, flash_crash_period: [] },
    });

    svcCall('helper_build_holding_factors', {
      steps: [
        { op: 'call', method: '_buildHoldingFactors', args: [{ totalSupply: 1e9, totalBuyTokens: 50000, totalSellTokens: 10000 }] },
        { op: 'call', method: '_buildHoldingFactors', args: [{ totalSupply: 0, totalBuyTokens: 100, totalSellTokens: 50 }] },
        { op: 'call', method: '_buildHoldingFactors', args: [{}] },
        { op: 'call', method: '_buildHoldingFactors', args: [{ totalSupply: -1, totalBuyTokens: 10, totalSellTokens: 20 }] },
        { op: 'call', method: '_buildHoldingFactors', args: [{ totalSupply: 3, totalBuyTokens: 2, totalSellTokens: 1 }] },
      ],
    });
    svcCall('helper_gmgn_share_stats', {
      steps: [
        { op: 'call', method: '_gmgnShareStats', args: [{ _walletNetTokens: new Map([[A, 400], [B, 3600]]), _walletRoutedBuyBnb: new Map([[B, 0.9]]) }] },
        { op: 'call', method: '_gmgnShareStats', args: [{ _walletNetTokens: new Map([[A, 400], [B, 3600]]) }] },
        { op: 'call', method: '_gmgnShareStats', args: [{ _walletNetTokens: new Map([[A, 0], [B, -1]]), _walletRoutedBuyBnb: new Map() }] },
        { op: 'call', method: '_gmgnShareStats', args: [{ _walletNetTokens: new Map([[A, 1], [B, 2], [CF, 3]]), _walletRoutedBuyBnb: new Map([[A, 1], [B, 0.1]]) }] },
        { op: 'call', method: '_gmgnShareStats', args: [{}] },
      ],
    });
    svcCall('helper_collect_top_holders_and_gmgn_user', {
      steps: [
        { op: 'call', method: '_collectTopHolders', args: [{ _walletNetTokens: new Map([[A, 100], [B, 100], [CF, 50], [D, 0], [E, -1]]) }] },
        { op: 'call', method: '_collectTopHolders', args: [{ _walletNetTokens: new Map([[A, 100], [B, 100], [CF, 50]]) }] },
        { op: 'call', method: '_collectTopHolders', args: [{}] },
        { op: 'call', method: '_isGmgnUser', args: [{ _walletRoutedBuyBnb: new Map([[A, 1], [B, 0]]) }, A] },
        { op: 'call', method: '_isGmgnUser', args: [{ _walletRoutedBuyBnb: new Map([[A, 1], [B, 0]]) }, B] },
        { op: 'call', method: '_isGmgnUser', args: [{ _walletRoutedBuyBnb: new Map([[A, 1]]) }, null] },
        { op: 'call', method: '_isGmgnUser', args: [{}, A] },
      ],
    });
    svcCall('helper_collect_top_holders_gmgn_filter_and_max', {
      config: { gmgnFilter: { enabled: true, exemptPct: 60 }, maxHoldersToAnalyze: 2 },
      steps: [
        { op: 'call', method: '_collectTopHolders', args: [{
          _walletNetTokens: new Map([[A, 100], [B, 200], [CF, 300], [D, 400]]),
          _walletRoutedBuyBnb: new Map([[D, 1], [CF, 0]]),
        }] },
      ],
    });
    svcCall('helper_compute_float_stats', {
      steps: [
        { op: 'call', method: '_computeFloatStats', args: [[{ net: 100 }, { net: 250.5 }]] },
        { op: 'call', method: '_computeFloatStats', args: [[]] },
        { op: 'call', method: '_computeFloatStats', args: [[{ net: '100' }, { net: '250' }]] },
      ],
    });
    svcCall('helper_constructor_validations', {
      steps: [
        { op: 'call', method: '_computeFloatStats', args: [[{ net: 1 }]] },
      ],
    });
    const singleStep = (id, op, input) => o(ops, op, id, input);
    // constructor errors are easiest as separate op invocations (throw before steps)
    o(ops, 'tpaGate.service', 'helper_ctor_gmgn_exemptPct_neg_throw', { config: { gmgnFilter: { enabled: true, exemptPct: -1 } }, steps: [] });
    o(ops, 'tpaGate.service', 'helper_ctor_gmgn_exemptPct_101_throw', { config: { gmgnFilter: { enabled: true, exemptPct: 101 } }, steps: [] });
    o(ops, 'tpaGate.service', 'helper_ctor_gmgn_exemptPct_string_throw', { config: { gmgnFilter: { enabled: true, exemptPct: 'x' } }, steps: [] });
    o(ops, 'tpaGate.service', 'helper_ctor_gmgn_enabled_string_is_off', { config: { gmgnFilter: { enabled: 'true', exemptPct: 60 } }, steps: [{ op: 'call', method: '_isGmgnUser', args: [{ _walletRoutedBuyBnb: new Map([[A, 1]]) }, A] }] });
    o(ops, 'tpaGate.service', 'helper_ctor_retain_hours_negative_throw', { config: { liveTicksRetainHours: -1 }, steps: [] });
    o(ops, 'tpaGate.service', 'helper_ctor_retain_hours_zero_throw', { config: { liveTicksRetainHours: 0 }, steps: [] });
    o(ops, 'tpaGate.service', 'helper_ctor_retain_hours_nan_throw', { config: { liveTicksRetainHours: NaN }, steps: [] });
    o(ops, 'tpaGate.service', 'helper_ctor_retain_hours_string_throw', { config: { liveTicksRetainHours: 'x' }, steps: [] });
    o(ops, 'tpaGate.cacheEviction', 'helper_cache_eviction_200001_clears', { prefill: 200001, asOfMs: NOW });
    o(ops, 'tpaGate.cacheEviction', 'helper_cache_eviction_199999_stays', { prefill: 199999, asOfMs: NOW });

    fixtures.push(fx('tpa_gate_helpers',
      'TpaGateService 辅助：_packProfile 30 键全字段/isHighFreq=200 恰线/空 built/?? 缺省；_normalizeTokenProfile 全分支（null/空/first_tick_time 字符串 vs 数字/顶层优先/Date.parse 失败 NaN/空串 falsy）；_buildHoldingFactors/_gmgnShareStats/_collectTopHolders/_isGmgnUser/_computeFloatStats；构造期 gmgnFilter.exemptPct 与 liveTicksRetainHours 校验；_walletProfileCache>200000 clear',
      '_test_tpa_gate.cjs / spec §3.2.2/§3.2.4/§3.2.5 / QA B10', ops));
  }

  // 6) tpa_gate_align
  {
    const ops = [];
    const ticks = [{ token_address: '0xt1' }, { token_address: '0xt2' }];
    const alignCase = (id, align, tokenProfileCache, extra = {}) => o(ops, 'tpaGate.alignStub', id, Object.assign({
      align, ticks, tokenProfileCache, asOfMs: 1000, config: { profileLookbackDays: 14 },
    }, extra));
    alignCase('align_false_keeps_future_visible', false, [['0xt1', { category: 'wash', categoryVisibleAtMs: 2000 }]]);
    alignCase('align_true_null_when_visible_after_asof', true, [['0xt1', { category: 'wash', categoryVisibleAtMs: 2000 }]]);
    alignCase('align_true_keep_when_visible_equal_asof', true, [['0xt1', { category: 'wash', categoryVisibleAtMs: 1000 }]]);
    alignCase('align_true_visible_before_asof', true, [['0xt1', { category: 'wash', categoryVisibleAtMs: 500 }]]);
    alignCase('align_true_fallback_classifiedAt_null_when_after', true, [['0xt1', { category: 'wash', classifiedAtMs: 1001 }]]);
    alignCase('align_true_fallback_classifiedAt_keep_equal', true, [['0xt1', { category: 'wash', classifiedAtMs: 1000 }]]);
    alignCase('align_true_visible_at_null_fallback_classifiedAt', true, [['0xt1', { category: 'wash', categoryVisibleAtMs: null, classifiedAtMs: 1500 }]]);
    alignCase('align_true_both_null_keeps', true, [['0xt1', { category: 'wash', categoryVisibleAtMs: null, classifiedAtMs: null }]]);
    alignCase('align_true_null_profile_untouched', true, [['0xt1', null]]);
    alignCase('align_true_no_asof_keeps', true, [['0xt1', { category: 'wash', categoryVisibleAtMs: 2000 }]], { asOfMs: 0 });
    alignCase('align_true_largeTradeBnb_default_and_override', true, [['0xt1', { category: 'wash', categoryVisibleAtMs: 500 }]], { config: { walletScore: { enabled: true, params: { largeTradeBnb: 0.5 } } } });
    alignCase('align_true_ticks_empty', true, [['0xt1', { category: 'wash', categoryVisibleAtMs: 2000 }]], { ticks: [] });
    alignCase('align_true_multiple_tokens_order', true, [['0xt1', { category: 'a', categoryVisibleAtMs: 2000 }], ['0xt2', { category: 'b', categoryVisibleAtMs: 500 }]]);
    fixtures.push(fx('tpa_gate_align',
      '_buildProfileFromTicks wrapper + _alignClassifiedAsOf（builder 桩捕获 tokenProfiles/opts；categoryVisibleAtMs ?? classifiedAtMs 严格 > asOf 置 null；老数据回退；largeTradeBnb 默认 1.0 vs walletScore.params 覆盖）',
      'spec §3.2.4/§6.3 / QA B10；O-2：builder 为桩，仅锁 TPA 侧 wrapper 行为', ops,
      'builder 桩仅返回固定标记对象；不冒充 wallet-profile-builder 真值（O-2）。'));
  }

  // 7) tpa_gate_clock
  {
    const ops = [];
    const profA = baseProfile();
    o(ops, 'tpaGate.service', 'clock_init_uses_fixed_now', {
      clock: { mode: 'fixed', value: T0 + 12345 },
      steps: [
        { op: 'initWalletTicksBuffer' },
        { op: 'state', keys: ['_liveTicksBufferStartMs'] },
      ],
    });
    o(ops, 'tpaGate.service', 'clock_trim_default_now_uses_clock', {
      clock: { mode: 'fixed', value: T0 + 2 * 3600e3 },
      config: { liveTicksRetainHours: 1 },
      steps: [
        { op: 'initWalletTicksBuffer' },
        { op: 'setLiveStart', ms: T0 },
        { op: 'ingestWalletTick', tick: mkTick(A, TOK, T0) },
        { op: 'trimWalletTicksBuffer' },
        { op: 'state', keys: ['_liveTicksBufferStartMs', '_walletTicksPreloaded'] },
      ],
    });
    o(ops, 'tpaGate.service', 'clock_trim_explicit_now_overrides_clock', {
      clock: { mode: 'fixed', value: T0 + 10 * 3600e3 },
      config: { liveTicksRetainHours: 1 },
      steps: [
        { op: 'initWalletTicksBuffer' },
        { op: 'setLiveStart', ms: T0 },
        { op: 'ingestWalletTick', tick: mkTick(A, TOK, T0) },
        { op: 'trimWalletTicksBuffer', nowMs: T0 + 30 * 60e3 },
        { op: 'state', keys: ['_liveTicksBufferStartMs'] },
      ],
    });
    o(ops, 'tpaGate.service', 'clock_evaluate_asof_fallback_and_duration', {
      clock: { mode: 'fixed', value: T0 + 5555 },
      steps: [
        { op: 'setWalletTicksIndex', ticks: [mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 2000)] },
        { op: 'presetCache', walletProfiles: [[A, { ts: T0 + 5555 - 100, profile: profA }]], tokenProfiles: [[TOK, null]] },
        { op: 'evaluate', tokenAddress: TOK, faState: { walletNetTokens: [[A, 2000]], walletRoutedBuyBnb: [] }, asOfMs: null },
      ],
    });
    o(ops, 'tpaGate.service', 'clock_evaluate_asof_invalid_variants', {
      clock: { mode: 'fixed', value: T0 + 9000 },
      steps: [
        { op: 'setWalletTicksIndex', ticks: [mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 2000)] },
        { op: 'presetCache', walletProfiles: [[A, { ts: T0 + 9000 - 100, profile: profA }]], tokenProfiles: [[TOK, null]] },
        { op: 'evaluate', tokenAddress: TOK, faState: { walletNetTokens: [[A, 2000]], walletRoutedBuyBnb: [] }, asOfMs: 0 },
        { op: 'evaluate', tokenAddress: TOK, faState: { walletNetTokens: [[A, 2000]], walletRoutedBuyBnb: [] }, asOfMs: -1 },
        { op: 'evaluate', tokenAddress: TOK, faState: { walletNetTokens: [[A, 2000]], walletRoutedBuyBnb: [] }, asOfMs: NaN },
      ],
    });
    o(ops, 'tpaGate.service', 'clock_preload_ms_and_since_iso', {
      clock: { mode: 'fixed', value: T0 + 100000 },
      config: { liveTicksPreloadMinutes: 10 },
      steps: [
        { op: 'initWalletTicksBuffer' },
        { op: 'preloadRecentWalletTicks', db: { tables: { wss_price_ticks: { rows: [
          { id: 2, trader_address: '0xw', sender_address: '0xw', token_address: TOK, bnb_amount: 0.1, price_usd: 0.5, trade_type: 'buy', block_time: new Date(T0 + 100000 - 1000).toISOString(), block_number: 2 },
          { id: 1, trader_address: '0xw', sender_address: '0xw', token_address: TOK, bnb_amount: 0.1, price_usd: 0.5, trade_type: 'buy', block_time: new Date(T0 + 100000 - 20 * 60000).toISOString(), block_number: 1 },
        ] } } } },
        { op: 'state', keys: ['_liveTicksBufferStartMs'] },
      ],
    });
    o(ops, 'tpaGate.service', 'clock_seq_init_then_trim', {
      clock: { mode: 'seq', values: [T0, T0 + 1000, T0 + 2 * 3600e3] },
      config: { liveTicksRetainHours: 1 },
      steps: [
        { op: 'initWalletTicksBuffer' },
        { op: 'state', keys: ['_liveTicksBufferStartMs'] },
        { op: 'setNow', value: T0 + 2 * 3600e3 },
        { op: 'setLiveStart', ms: T0 },
        { op: 'ingestWalletTick', tick: mkTick(A, TOK, T0) },
        { op: 'trimWalletTicksBuffer' },
        { op: 'state', keys: ['_liveTicksBufferStartMs'] },
      ],
    });
    fixtures.push(fx('tpa_gate_clock',
      '固定/序列 Clock 注入：initWalletTicksBuffer/trimWalletTicksBuffer 缺省 now；evaluate asOfMs 缺失/null/0/-1/NaN 回落时钟、durationMs（固定时钟=0）；preloadRecentWalletTicks ms/sinceIso 由注入时钟决定（禁止真墙钟）',
      'spec §3.2.3/§3.2.2 / O-5', ops));
  }

  // 8) tpa_gate_db
  {
    const ops = [];
    const svcDb = (id, input) => o(ops, 'tpaGate.service', id, input);
    const nowDb = T0 + 1000000;
    const tickRow = (id, addr, tok, btMs, extra = {}) => Object.assign({
      id, trader_address: addr, sender_address: addr, token_address: tok,
      bnb_amount: 0.1, price_usd: 0.5, trade_type: 'buy',
      block_time: new Date(btMs).toISOString(), block_number: id,
    }, extra);
    // preload empty table
    svcDb('db_preload_empty_table', {
      clock: { mode: 'fixed', value: nowDb },
      config: { liveTicksPreloadMinutes: 10 },
      steps: [
        { op: 'initWalletTicksBuffer' },
        { op: 'preloadRecentWalletTicks', db: { tables: { wss_price_ticks: { rows: [] } } } },
        { op: 'state', keys: ['_liveTicksBufferStartMs', '_walletTicksPreloaded'] },
      ],
    });
    // preload standard window filter
    const rowsPre = [
      tickRow(5, '0xw5', TOK, nowDb - 60000),
      tickRow(4, '0xw4', TOK, nowDb - 300000),
      tickRow(3, '0xw3', TOK, nowDb - 900000),
      tickRow(2, '0xw2', TOK, nowDb - 1200000),
      tickRow(1, '0xw1', TOK, nowDb - 1500000),
    ];
    svcDb('db_preload_standard_window', {
      clock: { mode: 'fixed', value: nowDb },
      config: { liveTicksPreloadMinutes: 10 },
      steps: [
        { op: 'initWalletTicksBuffer' },
        { op: 'preloadRecentWalletTicks', db: { tables: { wss_price_ticks: { rows: rowsPre } } }, maxQueries: 5 },
        { op: 'state', keys: ['_liveTicksBufferStartMs', '_walletTicksPreloaded', '_tokenTicksPreloaded'] },
      ],
    });
    // preload auto window maxMinutes
    svcDb('db_preload_auto_max_minutes', {
      clock: { mode: 'fixed', value: nowDb },
      config: { liveTicksPreloadMinutes: 0, liveTicksPreloadMaxMinutes: 2 },
      steps: [
        { op: 'initWalletTicksBuffer' },
        { op: 'preloadRecentWalletTicks', db: { tables: { wss_price_ticks: { rows: [
          tickRow(2, '0xw', TOK, nowDb - 60000),
          tickRow(1, '0xw', TOK, nowDb - 3 * 60000),
        ] } } }, maxQueries: 3 },
        { op: 'state', keys: ['_liveTicksBufferStartMs'] },
      ],
    });
    // preload pagination with generated 1500 rows
    svcDb('db_preload_pagination_generated', {
      clock: { mode: 'fixed', value: nowDb },
      config: { liveTicksPreloadMinutes: 10, liveTicksPreloadMaxMinutes: 1440 },
      steps: [
        { op: 'initWalletTicksBuffer' },
        { op: 'preloadRecentWalletTicks', db: { tables: { wss_price_ticks: { generate: {
          kind: 'descStream', count: 1500, startId: 5000, pageSize: 1000,
          blockTimeStartMs: nowDb - 1000, blockTimeStepMs: 100,
        } } } }, maxQueries: 4 },
        { op: 'stateSummary' },
      ],
    });
    // preload errors
    svcDb('db_preload_error_first_query', {
      clock: { mode: 'fixed', value: nowDb },
      steps: [
        { op: 'initWalletTicksBuffer' },
        { op: 'preloadRecentWalletTicks', db: { tables: { wss_price_ticks: { rows: rowsPre } }, errors: [{ queryIndex: 1, message: 'boom-head' }] } },
      ],
    });
    svcDb('db_preload_error_page_two', {
      clock: { mode: 'fixed', value: nowDb },
      steps: [
        { op: 'initWalletTicksBuffer' },
        { op: 'preloadRecentWalletTicks', db: {
          tables: { wss_price_ticks: { generate: { kind: 'descStream', count: 1500, startId: 5000, pageSize: 1000, blockTimeStartMs: nowDb - 1000, blockTimeStepMs: 100 } } },
          errors: [{ queryIndex: 3, message: 'boom-page2' }],
        } },
      ],
    });
    svcDb('db_preload_not_initialized_throw', {
      clock: { mode: 'fixed', value: nowDb },
      steps: [{ op: 'preloadRecentWalletTicks', db: { tables: { wss_price_ticks: { rows: [] } } } }],
    });
    svcDb('db_preload_after_init_state', {
      clock: { mode: 'fixed', value: nowDb },
      steps: [
        { op: 'initWalletTicksBuffer' },
        { op: 'state', keys: ['_liveTicksBufferStartMs'] },
      ],
    });
    svcDb('db_preload_minutes_negative_returns_null', {
      config: { liveTicksPreloadMinutes: -1 },
      steps: [
        { op: 'initWalletTicksBuffer' },
        { op: 'preloadRecentWalletTicks', db: { tables: { wss_price_ticks: { rows: [] } } } },
      ],
    });
    // MAX_PAGES shrink (4000 pages)
    svcDb('db_preload_max_pages_shrink', {
      clock: { mode: 'fixed', value: nowDb },
      config: { liveTicksPreloadMinutes: 10, liveTicksPreloadMaxMinutes: 1440 },
      steps: [
        { op: 'initWalletTicksBuffer' },
        { op: 'preloadRecentWalletTicks', db: { tables: { wss_price_ticks: { generate: {
          kind: 'descStream', count: 4001, startId: 10000, pageSize: 1,
          blockTimeStartMs: nowDb - 1000, blockTimeStepMs: 0,
        } } } }, maxQueries: 2 },
        { op: 'state', keys: ['_liveTicksBufferStartMs'] },
      ],
    });
    // preloadTokenProfiles: 250 tokens -> 3 chunks, maxActive 3
    const toks250 = Array.from({ length: 250 }, (_, i) => '0xtok' + String(i).padStart(3, '0'));
    const tpRows = toks250.slice(0, 120).map((a, i) => ({
      token_address: a, category: i % 2 ? 'wash' : null,
      profile: { first_tick_time: '2026-12-24T00:00:00.000Z' },
      classified_at: '2026-12-24T00:00:01.000Z', category_visible_at: null,
    }));
    svcDb('db_preload_token_profiles_chunks', {
      steps: [
        { op: 'preloadTokenProfiles', tokenAddrs: toks250, db: { tables: { token_profiles: { rows: tpRows } } }, maxQueries: 4 },
        { op: 'stateSummary' },
      ],
    });
    svcDb('db_preload_token_profiles_chunk_failure_not_written', {
      steps: [
        { op: 'preloadTokenProfiles', tokenAddrs: toks250, db: {
          tables: { token_profiles: { rows: tpRows } },
          errors: [{ queryIndex: 2, message: 'chunk-boom' }],
        }, maxQueries: 4 },
        { op: 'stateSummary' },
      ],
    });
    svcDb('db_preload_token_profiles_empty_and_cached', {
      steps: [
        { op: 'preloadTokenProfiles', tokenAddrs: [], db: { tables: { token_profiles: { rows: [] } } } },
        { op: 'presetCache', tokenProfiles: [['0xa', { category: 'x' }]] },
        { op: 'preloadTokenProfiles', tokenAddrs: ['0xa'], db: { tables: { token_profiles: { rows: [] } } } },
        { op: 'stateSummary' },
      ],
    });
    // prewarm
    svcDb('db_prewarm_token_profiles', {
      steps: [
        { op: 'prewarmTokenProfiles', db: { tables: { token_profiles: { rows: [] } } } },
        { op: 'initWalletTicksBuffer' },
        { op: 'prewarmTokenProfiles', db: { tables: { token_profiles: { rows: [] } } } },
        { op: 'ingestWalletTick', tick: mkTick(A, '0xt1', T0) },
        { op: 'ingestWalletTick', tick: mkTick(A, '0xt2', T0 + 1000) },
        { op: 'prewarmTokenProfiles', db: { tables: { token_profiles: { rows: [
          { token_address: '0xt1', category: 'wash', profile: {}, classified_at: null, category_visible_at: null },
        ] } } }, maxQueries: 2 },
        { op: 'stateSummary' },
      ],
    });
    // _queryTokenProfileChunk duplicates + error
    svcDb('db_query_token_profile_chunk_dups_first', {
      steps: [
        { op: '_queryTokenProfileChunk', batch: ['0xt1', '0xt2'], db: { tables: { token_profiles: { rows: [
          { token_address: '0xt1', category: 'first', profile: {} },
          { token_address: '0xt1', category: 'second', profile: {} },
          { token_address: '0xt2', category: 'x', profile: {} },
        ] } } } },
      ],
    });
    svcDb('db_query_token_profile_chunk_error_null', {
      steps: [
        { op: '_queryTokenProfileChunk', batch: ['0xt1'], db: { tables: { token_profiles: { rows: [] } }, errors: [{ queryIndex: 1, message: 'q-boom' }] } },
      ],
    });
    // _fetchTokenProfiles failure writes null
    svcDb('db_fetch_token_profiles_failure_writes_null', {
      steps: [
        { op: '_fetchTokenProfiles', tokenAddrs: ['0xt1', '0xt2'], db: { tables: { token_profiles: { rows: [] } }, errors: [{ queryIndex: 1, message: 'fetch-boom' }] } },
        { op: 'stateSummary' },
      ],
    });
    svcDb('db_fetch_token_profiles_cached_skip', {
      steps: [
        { op: 'presetCache', tokenProfiles: [['0xt1', { category: 'x' }]] },
        { op: '_fetchTokenProfiles', tokenAddrs: ['0xt1', '0xt2'], db: { tables: { token_profiles: { rows: [
          { token_address: '0xt2', category: 'wash', profile: { first_tick_time: 123 } },
        ] } } } },
        { op: 'stateSummary' },
      ],
    });
    // _fetchWalletTicks DB path
    svcDb('db_fetch_wallet_ticks_standard', {
      steps: [
        { op: '_fetchWalletTicks', address: A, sinceIso: new Date(T0).toISOString(), asOfIso: new Date(T0 + 10000).toISOString(), db: { tables: { wss_price_ticks: { rows: [
          tickRow(1, A, TOK, T0 + 1000),
          tickRow(2, '0xother', TOK, T0 + 2000),
          tickRow(3, A, TOK, T0 + 12000),
        ] } } }, maxQueries: 3 },
      ],
    });
    svcDb('db_fetch_wallet_ticks_error_throw', {
      steps: [
        { op: '_fetchWalletTicks', address: A, sinceIso: new Date(T0).toISOString(), asOfIso: new Date(T0 + 10000).toISOString(), db: { tables: { wss_price_ticks: { rows: [] } }, errors: [{ queryIndex: 1, message: 'db-err' }] } },
      ],
    });
    // _fetchWalletTicksBatch DB branch
    const rowsBatch = [
      tickRow(1, A, TOK, T0 + 1000),
      { ...tickRow(2, null, TOK, T0 + 2000), sender_address: null, trader_address: '0xraw' },
      { ...tickRow(3, '0xthird', TOK, T0 + 3000), sender_address: null, trader_address: '0xthird' },
      tickRow(4, B, TOK, T0 + 4000),
      tickRow(5, '0xnotqueried', TOK, T0 + 5000),
    ];
    svcDb('db_fetch_wallet_ticks_batch_db', {
      steps: [
        { op: '_fetchWalletTicksBatch', addresses: [A, B, '0xraw'], sinceIso: new Date(T0).toISOString(), asOfIso: new Date(T0 + 10000).toISOString(), db: { tables: { wss_price_ticks: { rows: rowsBatch } } }, maxQueries: 3 },
      ],
    });
    svcDb('db_fetch_wallet_ticks_batch_error_throw', {
      steps: [
        { op: '_fetchWalletTicksBatch', addresses: [A], sinceIso: new Date(T0).toISOString(), asOfIso: new Date(T0 + 10000).toISOString(), db: { tables: { wss_price_ticks: { rows: [] } }, errors: [{ queryIndex: 1, message: 'batch-err' }] } },
      ],
    });
    svcDb('db_fetch_wallet_ticks_batch_memory_path_no_db', {
      steps: [
        { op: 'setWalletTicksIndex', ticks: [
          mkTick(A, TOK, T0 + 1000),
          mkTick(A, TOK, T0 + 5000),
          mkTick(A, TOK, T0 + 9999),
          mkTick(A, TOK, T0 + 10000),
        ] },
        { op: '_fetchWalletTicksBatch', addresses: [A], sinceIso: new Date(T0).toISOString(), asOfIso: new Date(T0 + 10000).toISOString(), db: { tables: { wss_price_ticks: { rows: [] } } } },
      ],
    });
    // buffer pre-gap counter (live start later than since)
    svcDb('db_fetch_wallet_ticks_prebuffer_counter', {
      clock: { mode: 'fixed', value: T0 + 500000 },
      steps: [
        { op: 'initWalletTicksBuffer' },
        { op: '_fetchWalletTicksBatch', addresses: [A], sinceIso: new Date(T0).toISOString(), asOfIso: new Date(T0 + 1000000).toISOString(), db: { tables: { wss_price_ticks: { rows: [] } } } },
        { op: 'state', keys: ['_fetchTicksPreBufferN'] },
      ],
    });
    fixtures.push(fx('tpa_gate_db',
      'TpaGateService DB adapter 契约（假 supabase 零网络）：preloadRecentWalletTicks（最新 id 首查/倒序游标分页/窗口过滤/auto maxMinutes/升序 ingest/起点 min/空表/错误 throw/MAX_PAGES=4000 收缩 warn）；preloadTokenProfiles（100 批×≤8 并发/失败批不写 cache/miss 写 null/幂等）；prewarmTokenProfiles；_fetchTokenProfiles（失败写 null、已缓存跳过）；_queryTokenProfileChunk（重复取首/失败 null+warn）；_fetchWalletTicks/_fetchWalletTicksBatch（or 过滤形状、sender||trader 归组、错误文案、内存分支零 DB、preBuffer 计数）',
      'spec §3.2.2/§3.2.4/§6.3 / QA B10（现 JS 单测未覆盖，新增 fixture）', ops));
  }


  // 8b) tpa_gate_activation (extra: tpaCheck 激活 / gate row / policy projection)
  {
    const ops = [];
    const act = (id, hasPolicy, policy) => o(ops, 'tpaGate.gateActivation', id, hasPolicy ? { policy } : {});
    act('tpa_act_missing', false);
    act('tpa_act_null', true, null);
    act('tpa_act_empty', true, {});
    act('tpa_act_active', true, { tpaCheck: 'active' });
    act('tpa_act_string_yes', true, { tpaCheck: 'yes' });
    act('tpa_act_boolean_true', true, { tpaCheck: true });
    act('tpa_act_skip', true, { tpaCheck: 'skip' });
    act('tpa_act_full_policy', true, { factorCheckArms: 'skip', tpaCheck: 'active', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'skip', factorCheckArmActivate: ['a'], factorCheckArmExempt: ['b'] });
    const basePrep = { ok: true, pull: { anchorTickCount: 10, capped: false, complete: true } };
    const actTpa = H.mods().GL_ACT = (() => {
      const GL = REQ_GL();
      return GL.resolveGateActivation({ factorCheckArms: 'skip', tpaCheck: 'active', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'skip' });
    })();
    const actSkip = REQ_GL().resolveGateActivation({ factorCheckArms: 'skip', tpaCheck: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'skip' });
    const tpaHit = {
      status: 'assessed', pass: false, hit: true, code: 'low_score', score: 1, ratio: 5, ratioInfinite: false,
      zhuangScore: 0.5, retailScore: 0.4, newWalletScore: 0.3, neutralScore: 0.2, minZR: 0.1, gapZR: 0.2,
      zhuangPct: 10, newWalletPct: 20, retailPct: 30, neutralPct: 40, zhuangHolderCount: 1,
      walletHoldingPct: 2, gmgnUserPct: 5, gmgnExempt: 0, holdersAnalyzed: 5, durationMs: 0, asOfMs: T0,
      lines: H.mods().TPA.DEFAULT_LINES, conviction: { available: true }, legacyHit: true, model: 'legacy',
      zhuangStrength: 1, retailWillingness: 2, convictionScore: 3, walletHistory: null,
    };
    const tpaPass = { ...tpaHit, pass: true, hit: false, code: null, score: 5 };
    const dec = (id, activation, extra) => o(ops, 'tpaGate.decideGateLayerTpa', id, Object.assign({
      activation, prep: basePrep,
      fp: { status: 'assessed', pass: true }, af: null, cheat: null, bp: null,
    }, extra));
    dec('tpa_decide_active_hit', actTpa, { tpa: tpaHit });
    dec('tpa_decide_active_pass', actTpa, { tpa: tpaPass });
    dec('tpa_decide_skip_ignores_tpa', actSkip, { tpa: tpaHit });
    dec('tpa_decide_insufficient_fail_open', actTpa, { tpa: { status: 'insufficient_data', reason: 'no_positive_holders', lines: H.mods().TPA.DEFAULT_LINES, durationMs: 0 } });
    dec('tpa_decide_fail_fail_open', actTpa, { tpa: { status: 'fail', reason: 'boom', lines: H.mods().TPA.DEFAULT_LINES, durationMs: 0 } });
    dec('tpa_decide_no_result', actTpa, {});
    dec('tpa_decide_fp_reject_not_reached', actTpa, { fp: { status: 'assessed', pass: false, reason: 'x' }, tpa: tpaHit });
    o(ops, 'tpaGate.gateLayerRows', 'tpa_rows_active_hit', {
      fp: null, activation: actTpa, tpa: tpaHit, af: null, cheat: null, bp: null, prep: basePrep,
    });
    o(ops, 'tpaGate.gateLayerRows', 'tpa_rows_active_pass', {
      fp: null, activation: actTpa, tpa: tpaPass, af: null, cheat: null, bp: null, prep: basePrep,
    });
    o(ops, 'tpaGate.gateLayerRows', 'tpa_rows_skip_no_tpa_row', {
      fp: null, activation: actSkip, tpa: tpaHit, af: null, cheat: null, bp: null, prep: basePrep,
    });
    o(ops, 'tpaGate.gateLayerRows', 'tpa_rows_active_null_tpa', {
      fp: null, activation: actTpa, tpa: null, af: null, cheat: null, bp: null, prep: basePrep,
    });
    fixtures.push(fx('tpa_gate_activation',
      'tpaCheck 激活与 policy：resolveGateActivation（仅 tpaCheck==="active" 激活，其余 skip）；decideGateLayer TPA 段投影（assessed hit 拒 tpa_gate_<code> / pass / skip policy_pass / insufficient_data·fail fail-open / no_result error / FP 拒 not_reached）；buildGateLayerRows 仅 activation.tpa==="active" 产 tpa_position 行（tpa=null 行值 null）',
      '_test_tpa_gate.cjs E2-E5 / spec §3.2.5 / §6.4', ops));
  }

  return fixtures;
}

// ───────────────────────── 3. sell-gate-layer.json ─────────────────────────

function buildSellGateFixtures() {
  const fixtures = [];
  const FAME = { sinceLastFamousBigBuySec: 5, recentFamousSellBnb: 0 };
  const SMART = { sinceLastSmartBigBuySec: 5, recentSmartSellBnb: 0 };
  const MACHINE = { machineNetBuy180: 0.5, chg30Pct: -2 };
  const ALL_EV = { ...FAME, ...SMART, ...MACHINE };
  const STALL_TXT = 'idleSecSinceLastSubstantialTick >= 55 AND (currentVsLaunchPct > 10 OR currentVsLaunchPct IS NULL)';
  const FALL_TXT = "boughtByPointType == 'steady_trend_climb' AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15";
  const FLEX_FALL_TXT = "boughtByPointType == 'steady_trend_climb' AND fallLegSecFlexAfterEntry >= 15 AND fallLegDepthPctFlexAfterEntry >= 15";
  const SPIKE_LEG = { id: 'spike', conditionText: 'chg5Pct >= 30 AND profitPercent >= 20' };
  const SPIKE_DOWN_LEG = { id: 'spk-down', conditionText: 'profitPercent > 100 AND chg5Pct < 0 AND chg30Pct < 0' };
  const PL = H.mods().PL;
  const PL_LEG_HIGH = { id: 'profitLockExitHigh', condition: PL.PROFIT_LOCK_SELL_LEGS[2].condition };
  const PL_LEG_MID = { id: 'profitLockExitMid', condition: PL.PROFIT_LOCK_SELL_LEGS[3].condition };
  const PL_LEG_MEGA = { id: 'profitLockExitMega', condition: PL.PROFIT_LOCK_SELL_LEGS[0].condition };
  const PL_LEG_LEGACY = { id: 'profitLockExit', condition: PL.buildProfitLockCondition().replace(/mcapPeakBnb/g, 'marketCap') };
  const DIP_LEG = { id: 'dipBounceExit', condition: H.mods().DB.DIP_BOUNCE_EXIT_CONDITION };
  const SMALL_LEG = { id: 'entrySmallSellBundleExit', condition: H.mods().ESB.ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION };
  const HP_LEG = { id: 'highProfitNoBackingExit', condition: H.mods().HP.HIGH_PROFIT_NO_BACKING_EXIT_CONDITION };
  const PF_LEG = { id: 'premiseFailExit', condition: H.mods().PF.PREMISE_FAIL_EXIT_CONDITION };

  // 1) fsf_normalize
  {
    const ops = [];
    o(ops, 'fsf.constants', 'norm_constants');
    const n = (id, hasRaw, raw) => o(ops, 'fsf.normalize', id, hasRaw ? { raw } : {});
    n('norm_missing_raw', false);
    n('norm_null', true, null);
    n('norm_undefined', true, undefined);
    n('norm_false', true, false);
    n('norm_number', true, 5);
    n('norm_string', true, 'yes');
    n('norm_array', true, []);
    n('norm_empty_obj', true, {});
    n('norm_enabled_true_defaults', true, { enabled: true });
    n('norm_enabled_true_famous_null', true, { enabled: true, famousHold: null });
    n('norm_enabled_true_famous_empty', true, { enabled: true, famousHold: {} });
    n('norm_enabled_false', true, { enabled: false });
    n('norm_enabled_null', true, { enabled: null });
    n('norm_enabled_undefined_with_key', true, { enabled: undefined });
    n('norm_enabled_string_yes', true, { enabled: 'yes' });
    n('norm_enabled_number_1', true, { enabled: 1 });
    n('norm_unknown_top_key', true, { enabled: true, nope: 1 });
    n('norm_unknown_top_key_order', true, { zzz: 1, enabled: true, aaa: 2 });
    n('norm_famous_not_object', true, { enabled: true, famousHold: [] });
    n('norm_famous_string', true, { enabled: true, famousHold: 'x' });
    n('norm_famous_arms_present', true, { enabled: true, famousHold: { arms: ['profitPercent > 100'] } });
    n('norm_famous_arms_undefined_key_still_error', true, { enabled: true, famousHold: { arms: undefined } });
    n('norm_famous_unknown_key', true, { enabled: true, famousHold: { nope: 1 } });
    n('norm_famous_negative', true, { enabled: true, famousHold: { sellReleaseBnb: -1 } });
    n('norm_famous_nan', true, { enabled: true, famousHold: { maxSinceBuySec: NaN } });
    n('norm_famous_infinity', true, { enabled: true, famousHold: { maxSinceBuySec: Infinity } });
    n('norm_famous_string_number_rejected', true, { enabled: true, famousHold: { maxSinceBuySec: '180' } });
    n('norm_famous_override', true, { enabled: true, famousHold: { maxSinceBuySec: 300, sellReleaseBnb: 0.6, minProfitPct: 100, almostLaunchPct: 0, cheapExitBuyBnb: 0, releaseNoBuySec: 0 } });
    n('norm_famous_zero_ok', true, { enabled: true, famousHold: { minProfitPct: 0, sellReleaseBnb: 0, releaseNoBuySec: 0, cheapExitBuyBnb: 0 } });
    n('norm_famous_custom_plus_extra_keys', true, { enabled: true, famousHold: { maxSinceBuySec: 10 }, smartHold: { enabled: false }, recoveryHold: { enabled: false }, machineHold: { enabled: true } });
    // smartHold
    n('norm_smart_null', true, { enabled: true, smartHold: null });
    n('norm_smart_empty_enabled', true, { enabled: true, smartHold: {} });
    n('norm_smart_disabled', true, { enabled: true, smartHold: { enabled: false } });
    n('norm_smart_not_object', true, { enabled: true, smartHold: [] });
    n('norm_smart_enabled_nonbool', true, { enabled: true, smartHold: { enabled: 'false' } });
    n('norm_smart_unknown_key', true, { enabled: true, smartHold: { nope: 1 } });
    n('norm_smart_negative', true, { enabled: true, smartHold: { maxSinceBuySec: -1 } });
    n('norm_smart_nan', true, { enabled: true, smartHold: { sellReleaseBnb: NaN } });
    n('norm_smart_infinity', true, { enabled: true, smartHold: { releaseNoBuySec: Infinity } });
    n('norm_smart_unwound_0', true, { enabled: true, smartHold: { unwoundReleasePct: 0 } });
    n('norm_smart_unwound_100', true, { enabled: true, smartHold: { unwoundReleasePct: 100 } });
    n('norm_smart_unwound_100_1', true, { enabled: true, smartHold: { unwoundReleasePct: 100.1 } });
    n('norm_smart_unwound_negative', true, { enabled: true, smartHold: { unwoundReleasePct: -1 } });
    // recoveryHold
    n('norm_recovery_null', true, { enabled: true, recoveryHold: null });
    n('norm_recovery_empty', true, { enabled: true, recoveryHold: {} });
    n('norm_recovery_disabled', true, { enabled: true, recoveryHold: { enabled: false } });
    n('norm_recovery_not_object', true, { enabled: true, recoveryHold: 5 });
    n('norm_recovery_unknown_key', true, { enabled: true, recoveryHold: { nope: 1 } });
    n('norm_recovery_minChg5Pct_negative_ok', true, { enabled: true, recoveryHold: { minChg5Pct: -1.5 } });
    n('norm_recovery_minPeak_negative_reject', true, { enabled: true, recoveryHold: { minPeakProfitPct: -1 } });
    n('norm_recovery_maxLaunch_negative_reject', true, { enabled: true, recoveryHold: { maxLaunchPct: -0.1 } });
    n('norm_recovery_nan', true, { enabled: true, recoveryHold: { minChg5Pct: NaN } });
    // machineHold
    n('norm_machine_omitted_default_off', true, { enabled: true });
    n('norm_machine_empty_segment_enables', true, { enabled: true, machineHold: {} });
    n('norm_machine_enabled_false', true, { enabled: true, machineHold: { enabled: false } });
    n('norm_machine_enabled_true', true, { enabled: true, machineHold: { enabled: true } });
    n('norm_machine_not_object', true, { enabled: true, machineHold: 'x' });
    n('norm_machine_enabled_nonbool', true, { enabled: true, machineHold: { enabled: 1 } });
    n('norm_machine_unknown_key', true, { enabled: true, machineHold: { nope: 1 } });
    n('norm_machine_negative_minNetBuy_ACCEPTED_O4', true, { enabled: true, machineHold: { minNetBuyBnb: -1 } });
    n('norm_machine_negative_maxChg_ACCEPTED', true, { enabled: true, machineHold: { maxChg30Pct: -5 } });
    n('norm_machine_infinity_reject', true, { enabled: true, machineHold: { minNetBuyBnb: Infinity } });
    n('norm_order_smart_before_recovery', true, { enabled: true, smartHold: { nope: 1 }, recoveryHold: { nope: 1 } });
    n('norm_order_recovery_before_machine', true, { enabled: true, recoveryHold: { nope: 1 }, machineHold: { nope: 1 } });
    fixtures.push(fx('fsf_normalize',
      'normalizeFactorSellFilterConfig：全合法/非法形状与逐字 error；默认值（machineHold 缺省关/段在场即开）；arms 退役；smartHold.unwoundReleasePct 0~100；recoveryHold 仅 minChg5Pct 可负；O-4 machineHold.minNetBuyBnb<0 被接受 quirk；校验顺序',
      '_test_factor_sell_filter.cjs A/U/K/L / spec §3.3.2 / QA O-4', ops));
  }

  // 2) fsf_judge
  {
    const ops = [];
    const j = (id, config, factors, leg, compact = false) => {
      const opName = compact ? 'fsf.judgeCompact' : 'fsf.judge';
      const input = { config, factors };
      if (leg !== undefined) input.leg = leg;
      o(ops, opName, id, input);
    };
    const jf = (id, factors, config = FSF_DEF, leg) => j(id, config, factors, leg);
    jf('judge_default_cfg', null, { profitPercent: 500, sinceLastFamousBigBuySec: 1, recentFamousSellBnb: 0 });
    jf('judge_no_famous_segment', {}, { profitPercent: 500 });
    jf('judge_pp105_famous_hit_43', { profitPercent: 105.6, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.287 });
    jf('judge_pp_non_gov_37', { profitPercent: 20, currentVsLaunchPct: 9 });
    jf('judge_curvs_exact_10_gov_43', { profitPercent: 20, currentVsLaunchPct: 10, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.287 });
    jf('judge_recovery_non_gov_37', { profitPercent: 20, currentVsLaunchPct: 9, peakProfitPct: 97, chg5Pct: 6.2 });
    jf('judge_recovery_hit_in_gov', { profitPercent: 20, currentVsLaunchPct: 23.5, peakProfitPct: 97, chg5Pct: 6.2 });
    jf('judge_since_last_null_pass', { profitPercent: 105, sinceLastFamousBigBuySec: null, recentFamousSellBnb: 0 });
    jf('judge_since_180_1_pass', { profitPercent: 105, sinceLastFamousBigBuySec: 180.1, recentFamousSellBnb: 0 });
    jf('judge_since_180_hit', { profitPercent: 105, sinceLastFamousBigBuySec: 180, recentFamousSellBnb: 0 });
    jf('judge_recent_sell_04_pass', { profitPercent: 105, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.4 });
    jf('judge_recent_sell_03999_hit', { profitPercent: 105, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.3999 });
    jf('judge_recent_sell_null_hit', { profitPercent: 105, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: null });
    jf('judge_recent_sell_nan_hit', { profitPercent: 105, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: NaN });
    jf('judge_pp_50_exact_hit', { profitPercent: 50, sinceLastFamousBigBuySec: 10, recentFamousSellBnb: 0 });
    jf('judge_pp_499_pass', { profitPercent: 49.9, sinceLastFamousBigBuySec: 10, recentFamousSellBnb: 0 });
    jf('judge_state_arm_s1', { profitPercent: 105, sinceLastFamousBigBuySec: null, recentFamousSellBnb: 0, famousCopyWalletCircPct: 2.5, sinceLastFamousAnyBuySec: 120 });
    jf('judge_state_arm_s3_sell_064', { profitPercent: 105, sinceLastFamousBigBuySec: null, recentFamousSellBnb: 0.64, famousCopyWalletCircPct: 2.5, sinceLastFamousAnyBuySec: 14 });
    jf('judge_state_arm_s4_out', { profitPercent: 105, sinceLastFamousBigBuySec: null, recentFamousSellBnb: 0, famousCopyWalletCircPct: 2.5, sinceLastFamousAnyBuySec: 180.1 });
    jf('judge_state_arm_s5_exact', { profitPercent: 105, sinceLastFamousBigBuySec: null, recentFamousSellBnb: 0, famousCopyWalletCircPct: 2.5, sinceLastFamousAnyBuySec: 180 });
    jf('judge_state_arm_s6_any_null', { profitPercent: 105, sinceLastFamousBigBuySec: null, recentFamousSellBnb: 0, famousCopyWalletCircPct: 2.5, sinceLastFamousAnyBuySec: null });
    jf('judge_state_arm_s7_circ0', { profitPercent: 105, sinceLastFamousBigBuySec: null, recentFamousSellBnb: 0, famousCopyWalletCircPct: 0, sinceLastFamousAnyBuySec: 10 });
    jf('judge_state_arm_releaseNoBuy_0_off', { profitPercent: 105, sinceLastFamousBigBuySec: null, recentFamousSellBnb: 0, famousCopyWalletCircPct: 2.5, sinceLastFamousAnyBuySec: 14 }, normCfg({ enabled: true, famousHold: { releaseNoBuySec: 0 } }));
    jf('judge_cheap_exit_s11', { profitPercent: 105, sinceLastFamousBigBuySec: null, recentFamousSellBnb: 0.05, famousCopyWalletCircPct: 2.5, sinceLastFamousAnyBuySec: 5, sinceEntryFamousNearLaunchBuyBnb: 0.25 });
    jf('judge_cheap_exit_off_when_line_0', { profitPercent: 105, sinceLastFamousBigBuySec: null, recentFamousSellBnb: 0.05, famousCopyWalletCircPct: 2.5, sinceLastFamousAnyBuySec: 5, sinceEntryFamousNearLaunchBuyBnb: 0.25 }, normCfg({ enabled: true, famousHold: { cheapExitBuyBnb: 0 } }));
    jf('judge_smart_hit', { profitPercent: 105, sinceLastSmartBigBuySec: 5, recentSmartSellBnb: 0 }, FSF_DEF);
    jf('judge_smart_disabled_pass', { profitPercent: 105, sinceLastSmartBigBuySec: 5, recentSmartSellBnb: 0 }, normCfg({ enabled: true, smartHold: { enabled: false } }));
    jf('judge_machine_hit', { profitPercent: 105, machineNetBuy180: 0.5, chg30Pct: -2 }, FSF_CFG);
    jf('judge_machine_default_off_pass', { profitPercent: 105, machineNetBuy180: 0.5, chg30Pct: -2 }, FSF_DEF);
    jf('judge_machine_o4_negative_thr_hit', { profitPercent: 105, machineNetBuy180: -0.5, chg30Pct: 0 }, normCfg({ enabled: true, machineHold: { minNetBuyBnb: -1 } }));
    jf('judge_priority_famous_over_smart_machine', { profitPercent: 105, ...ALL_EV }, FSF_CFG);
    jf('judge_priority_smart_over_machine', { profitPercent: 105, ...SMART, ...MACHINE }, FSF_CFG);
    jf('judge_priority_machine_over_recovery', { profitPercent: 20, currentVsLaunchPct: 15, ...MACHINE, peakProfitPct: 100, chg5Pct: 5 }, FSF_CFG);
    jf('judge_famous_downtrend_exempt_T257b', { profitPercent: -15, currentVsLaunchPct: 15, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15, ...FAME });
    jf('judge_famous_downtrend_depth_14_99_not_exempt', { profitPercent: -15, currentVsLaunchPct: 15, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 14.99, ...FAME });
    jf('judge_famous_downtrend_leg_signature', { profitPercent: 105, ...FAME }, FSF_DEF, { condition: FALL_TXT });
    jf('judge_famous_downtrend_leg_ast_signature', { profitPercent: 105, ...FAME }, FSF_DEF, { condition: {}, conditionText: FALL_TXT });
    jf('judge_famous_flex_keys_do_not_exempt', { profitPercent: -15, currentVsLaunchPct: 15, fallLegSecFlexAfterEntry: 15, fallLegDepthPctFlexAfterEntry: 15, ...FAME });
    jf('judge_mm_loss_gap64_75_not_exempt', { profitPercent: -5, currentVsLaunchPct: 15, boughtByPointType: 'market_maker_rhythm_pit', blockGapLe1Pct64: 75, ...FAME });
    jf('judge_mm_loss_gap64_74_99_exempt', { profitPercent: -5, currentVsLaunchPct: 15, boughtByPointType: 'market_maker_rhythm_pit', blockGapLe1Pct64: 74.99, ...FAME });
    jf('judge_mm_loss_idle_55_exempt', { profitPercent: -5, currentVsLaunchPct: 15, boughtByPointType: 'market_maker_regular_pit', idleSecSinceLastSubstantialTick: 55, ...FAME });
    jf('judge_mm_loss_idle_54_99_not_exempt', { profitPercent: -5, currentVsLaunchPct: 15, boughtByPointType: 'market_maker_regular_pit', idleSecSinceLastSubstantialTick: 54.99, ...FAME });
    jf('judge_stall_recovery_exempt_T233', { profitPercent: 20, currentVsLaunchPct: 20, peakProfitPct: 118, chg5Pct: 3 }, FSF_DEF, { condition: STALL_TXT });
    jf('judge_recovery_stall_leg_no_hit', { profitPercent: 20, currentVsLaunchPct: 20, peakProfitPct: 118, chg5Pct: 3 }, FSF_DEF, { condition: STALL_TXT });
    jf('judge_recovery_enabled_false_pass', { profitPercent: 20, currentVsLaunchPct: 20, peakProfitPct: 118, chg5Pct: 3 }, normCfg({ enabled: true, recoveryHold: { enabled: false } }));
    jf('judge_recovery_peak_79_no', { profitPercent: 20, currentVsLaunchPct: 20, peakProfitPct: 79, chg5Pct: 3 });
    jf('judge_recovery_curvs_40_exact_hit', { profitPercent: 20, currentVsLaunchPct: 40, peakProfitPct: 80, chg5Pct: 0.01 });
    jf('judge_recovery_chg5_zero_no', { profitPercent: 20, currentVsLaunchPct: 20, peakProfitPct: 80, chg5Pct: 0 });
    jf('judge_nan_infinity_factors', { profitPercent: Infinity, sinceLastFamousBigBuySec: -Infinity, recentFamousSellBnb: NaN, currentVsLaunchPct: NaN });
    jf('judge_compact_pp105', { profitPercent: 105.6, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.287 }, FSF_DEF, undefined, true);
    jf('judge_compact_no_config', {}, { profitPercent: 500 }, undefined, true);
    jf('judge_leg_missing_field', { profitPercent: 105.6, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.287 }, null, undefined);
    fixtures.push(fx('fsf_judge',
      'judgeFactorSellFilter：全分支/priority famous>smart>machine>recovery/管辖边界 pp50·curVs10/状态臂/cheapExit/T246/T257b/T257 腿签名/fallLegSecFlex 不享旧链豁免/stall 签名 recovery 不拦/machine 开关与 O-4 负阈值/NaN·Infinity/info 两形状',
      '_test_factor_sell_filter.cjs B-H/S/U/L/O/T219/T233/T246/T257 / spec §3.3.3', ops));
  }

  // 3) fsf_info_nongov_37
  {
    const ops = [];
    const j = (id, factors, compact) => o(ops, compact ? 'fsf.judgeCompact' : 'fsf.judge', id, { config: FSF_DEF, factors });
    j('info37_pp20_curvs9_pass', { profitPercent: 20, currentVsLaunchPct: 9 });
    j('info37_pp20_curvs9_recovery_hit', { profitPercent: 20, currentVsLaunchPct: 9, peakProfitPct: 97, chg5Pct: 6.2 });
    j('info37_pp20_no_curvs', { profitPercent: 20 });
    j('info37_pp_null_curvs9', { profitPercent: null, currentVsLaunchPct: 9 });
    j('info37_pp499_curvs9', { profitPercent: 49.9, currentVsLaunchPct: 9 });
    j('info37_keys_order_compact', { profitPercent: 20, currentVsLaunchPct: 9 }, true);
    j('info37_keys_order_compact_hit', { profitPercent: 20, currentVsLaunchPct: 9, peakProfitPct: 97, chg5Pct: 6.2 }, true);
    fixtures.push(fx('fsf_info_nongov_37',
      'QA B1：非管辖 info 恰 37 键（6 键 famous/smart 状态键缺席不补 null）；含非管辖 recovery_hold 命中仍 37 键；compact 锁键序',
      'QA B1 / spec §3.3.3 / §6.3', ops));
  }

  // 4) fsf_info_gov_43
  {
    const ops = [];
    const j = (id, factors, compact) => o(ops, compact ? 'fsf.judgeCompact' : 'fsf.judge', id, { config: FSF_DEF, factors });
    j('info43_pp105_famous_hit', { profitPercent: 105.6, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.287 });
    j('info43_pp20_curvs10_pass', { profitPercent: 20, currentVsLaunchPct: 10 });
    j('info43_pp50_curvs5_hit', { profitPercent: 50, currentVsLaunchPct: 5, sinceLastFamousBigBuySec: 10, recentFamousSellBnb: 0 });
    j('info43_keys_order_compact', { profitPercent: 20, currentVsLaunchPct: 10 }, true);
    j('info43_smart_hit_compact', { profitPercent: 105, sinceLastSmartBigBuySec: 5, recentSmartSellBnb: 0 }, true);
    j('info43_famous_state_arm_keys', { profitPercent: 105, sinceLastFamousBigBuySec: null, recentFamousSellBnb: 0, famousCopyWalletCircPct: 2.5, sinceLastFamousAnyBuySec: 14 });
    fixtures.push(fx('fsf_info_gov_43',
      'QA B1：管辖内 info 恰 43 键（末尾追加 famous/smart 状态键 6 键，含 releaseNoBuySec/smartReleaseNoBuySec）',
      'QA B1 / spec §3.3.3 / §6.3', ops));
  }

  // 5) sgl_activation
  {
    const ops = [];
    const act = (id, hasPolicy, policy) => o(ops, 'sgl.activation', id, hasPolicy ? { policy } : {});
    act('act_missing', false);
    act('act_null', true, null);
    act('act_empty', true, {});
    act('act_famous_recovery_skip', true, { famousHold: 'skip', recoveryHold: 'skip', nope: 'skip' });
    act('act_stall_skip', true, { stallQuietHold: 'skip' });
    act('act_stall_object', true, { stallQuietHold: { mode: 'filter' } });
    act('act_activity_object', true, { activityHold: { minActBnb30s: 0.49, maxLossPct: 10 } });
    act('act_activity_skip_stall_object', true, { activityHold: 'skip', stallQuietHold: { mode: 'filter' } });
    act('act_dirty_strings_active', true, { stallQuietHold: 'active', activityHold: 'active' });
    act('act_falsy_object_dims', true, { stallQuietHold: null, activityHold: '' });
    act('act_false_object_dim', true, { stallQuietHold: false, activityHold: 0 });
    act('act_truthy_number_dim', true, { stallQuietHold: 1, activityHold: true });
    act('act_non_skip_strings', true, { famousHold: 'active', smartHold: null, machineHold: 'x', recoveryHold: false });
    fixtures.push(fx('sgl_activation',
      'resolveSellGateActivation：6 键激活表；前四门仅 skip 关；对象维度 truthy 且非 skip 才激活；脏字符串 active quirk（N11）；键序固定',
      '_test_sell_gate_layer.cjs A4-A7b / spec §3.4.2', ops));
  }

  // 6) sgl_arms
  {
    const ops = [];
    const arm = (id, cfg, factors, leg, hasPolicy, policy) => {
      const input = { cfg, factors, leg: leg === undefined ? null : leg };
      if (hasPolicy) input.policy = policy;
      o(ops, 'sgl.arms', id, input);
    };
    arm('arms_no_cfg', null, { profitPercent: 105, ...FAME }, null);
    arm('arms_default_famous_evidence', FSF_DEF, { profitPercent: 105, currentVsLaunchPct: 15, ...FAME }, null);
    arm('arms_all_evidence', FSF_CFG, { profitPercent: 105, currentVsLaunchPct: 15, peakProfitPct: 100, chg5Pct: 3, ...ALL_EV, fallLegSecAfterEntry: 0, fallLegDepthPctAfterEntry: 0, entryActTotalBnb30s: 0.3, drawdownFromHighestSinceLastBuy: -1, idleSecSinceLastSubstantialTick: 60 }, null);
    arm('arms_spike_active', FSF_DEF, { profitPercent: 105, currentVsLaunchPct: 15, chg5Pct: 35, ...ALL_EV }, SPIKE_LEG, true, { spikeExempt: 'active' });
    arm('arms_spike_inactive_policy_absent', FSF_DEF, { profitPercent: 105, currentVsLaunchPct: 15, chg5Pct: 35, ...ALL_EV }, SPIKE_LEG);
    arm('arms_spike_down_leg_not_match', FSF_DEF, { profitPercent: 105, currentVsLaunchPct: 15, ...ALL_EV }, SPIKE_DOWN_LEG, true, { spikeExempt: 'active' });
    arm('arms_dip_bounce_exempt', FSF_CFG, { profitPercent: 105, currentVsLaunchPct: 15, ...ALL_EV }, DIP_LEG);
    arm('arms_entry_small_bundle_exempt', FSF_CFG, { profitPercent: 105, currentVsLaunchPct: 15, ...ALL_EV }, SMALL_LEG);
    arm('arms_high_profit_leg_no_exempt', FSF_CFG, { profitPercent: 105, currentVsLaunchPct: 15, ...ALL_EV }, HP_LEG);
    arm('arms_profit_lock_high_age90_regular', FSF_CFG, { profitPercent: 105, currentVsLaunchPct: 15, ...ALL_EV, mcapPeakBnb: 20, tokenAgeSec: 90 }, PL_LEG_HIGH);
    arm('arms_profit_lock_high_age90_late_pit', FSF_CFG, { profitPercent: 105, currentVsLaunchPct: 15, ...ALL_EV, mcapPeakBnb: 20, tokenAgeSec: 90, boughtByPointType: 'market_maker_late_pit' }, PL_LEG_HIGH);
    arm('arms_profit_lock_high_age90_1_not_exempt', FSF_CFG, { profitPercent: 105, currentVsLaunchPct: 15, ...ALL_EV, mcapPeakBnb: 20, tokenAgeSec: 90.1 }, PL_LEG_HIGH);
    arm('arms_profit_lock_low_tier_any_age', FSF_CFG, { profitPercent: 105, currentVsLaunchPct: 15, ...ALL_EV, mcapPeakBnb: 14.99, tokenAgeSec: 5000 }, PL_LEG_HIGH);
    arm('arms_profit_lock_mid_low_14_99', FSF_CFG, { profitPercent: 105, currentVsLaunchPct: 15, ...ALL_EV, mcapPeakBnb: 12, tokenAgeSec: 5000 }, PL_LEG_MID);
    arm('arms_profit_lock_mega_high_age90', FSF_CFG, { profitPercent: 105, currentVsLaunchPct: 15, ...ALL_EV, mcapPeakBnb: 40, tokenAgeSec: 0 }, PL_LEG_MEGA);
    arm('arms_profit_lock_legacy_basis_marketCap', FSF_CFG, { profitPercent: 105, currentVsLaunchPct: 15, ...ALL_EV, marketCap: 12, mcapPeakBnb: 50, tokenAgeSec: 5000 }, PL_LEG_LEGACY);
    arm('arms_profit_lock_high_missing_age_fail_closed', FSF_CFG, { profitPercent: 105, currentVsLaunchPct: 15, ...ALL_EV, mcapPeakBnb: 20 }, PL_LEG_HIGH);
    arm('arms_mm_shape_broken_regular_3s', FSF_CFG, { profitPercent: -5, currentVsLaunchPct: 15, ...FAME, boughtByPointType: 'market_maker_regular_pit', mmShapeBrokenSec: 3 }, { condition: "boughtByPointType == 'market_maker_regular_pit' AND profitPercent <= -10" });
    arm('arms_mm_shape_broken_regular_2_99s', FSF_CFG, { profitPercent: -5, currentVsLaunchPct: 15, ...FAME, boughtByPointType: 'market_maker_regular_pit', mmShapeBrokenSec: 2.99 }, { condition: "boughtByPointType == 'market_maker_regular_pit' AND profitPercent <= -10" });
    arm('arms_mm_shape_broken_late_pit_not_exempt', FSF_CFG, { profitPercent: -5, currentVsLaunchPct: 15, ...FAME, boughtByPointType: 'market_maker_late_pit', mmShapeBrokenSec: 3 }, { condition: "boughtByPointType == 'market_maker_late_pit' AND profitPercent <= -10" });
    arm('arms_mm_shape_broken_non_downside_leg', FSF_CFG, { profitPercent: 5, currentVsLaunchPct: 15, ...FAME, boughtByPointType: 'market_maker_regular_pit', mmShapeBrokenSec: 3 }, { condition: "boughtByPointType == 'market_maker_regular_pit' AND profitPercent > 20" });
    arm('arms_downtrend_confirmed_exempt', FSF_DEF, { profitPercent: -5, currentVsLaunchPct: 15, ...FAME, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15 }, null);
    arm('arms_downtrend_confirmed_depth_14_99', FSF_DEF, { profitPercent: -5, currentVsLaunchPct: 15, ...FAME, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 14.99 }, null);
    arm('arms_flex_fall_keys', FSF_DEF, { profitPercent: -5, currentVsLaunchPct: 15, ...FAME, fallLegSecFlexAfterEntry: 20, fallLegDepthPctFlexAfterEntry: 20 }, { condition: FLEX_FALL_TXT });
    arm('arms_flex_fall_keys_on_nonflex_leg', FSF_DEF, { profitPercent: -5, currentVsLaunchPct: 15, ...FAME, fallLegSecFlexAfterEntry: 20, fallLegDepthPctFlexAfterEntry: 20 }, { condition: FALL_TXT });
    arm('arms_downtrend_leg_signature_hit_false', FSF_DEF, { profitPercent: 105, currentVsLaunchPct: 15, ...FAME, fallLegSecAfterEntry: 4, fallLegDepthPctAfterEntry: 4 }, { condition: FALL_TXT });
    arm('arms_stall_recovery_exempt_false', FSF_DEF, { profitPercent: 20, currentVsLaunchPct: 20, peakProfitPct: 118, chg5Pct: 3 }, { condition: STALL_TXT });
    arm('arms_recovery_exempt_null_no_exemption', FSF_DEF, { profitPercent: 20, currentVsLaunchPct: 20, peakProfitPct: 118, chg5Pct: 3 }, null);
    arm('arms_recovery_exempt_dip', FSF_DEF, { profitPercent: 20, currentVsLaunchPct: 20, peakProfitPct: 118, chg5Pct: 3, entryActTotalBnb30s: 1 }, DIP_LEG);
    arm('arms_recovery_exempt_profit_lock_low', FSF_DEF, { profitPercent: 20, currentVsLaunchPct: 20, peakProfitPct: 118, chg5Pct: 3, mcapPeakBnb: 12, tokenAgeSec: 5000 }, PL_LEG_MID);
    arm('arms_smart_unwound_20_exact', FSF_DEF, { profitPercent: 105, currentVsLaunchPct: 15, ...SMART, smartBigPosRemainPct: 20 }, null);
    arm('arms_smart_unwound_20_01', FSF_DEF, { profitPercent: 105, currentVsLaunchPct: 15, ...SMART, smartBigPosRemainPct: 20.01 }, null);
    arm('arms_smart_unwound_remain_null', FSF_DEF, { profitPercent: 105, currentVsLaunchPct: 15, ...SMART, smartBigPosRemainPct: null }, null);
    arm('arms_smart_unwound_off_by_config', normCfg({ enabled: true, smartHold: { unwoundReleasePct: 0 } }), { profitPercent: 105, currentVsLaunchPct: 15, ...SMART, smartBigPosRemainPct: 10 }, null);
    arm('arms_famous_cheap_exit_boundary', FSF_DEF, { profitPercent: 30, currentVsLaunchPct: 15, sinceLastFamousBigBuySec: 5, sinceEntryFamousNearLaunchBuyBnb: 0.2, recentFamousSellBnb: 0.01 }, null);
    arm('arms_famous_cheap_exit_recent_sell_zero', FSF_DEF, { profitPercent: 30, currentVsLaunchPct: 15, sinceLastFamousBigBuySec: 5, sinceEntryFamousNearLaunchBuyBnb: 0.2, recentFamousSellBnb: 0 }, null);
    arm('arms_stall_quiet_filter_mode_hit', FSF_DEF, { entryActTotalBnb30s: 0.3, drawdownFromHighestSinceLastBuy: -1, idleSecSinceLastSubstantialTick: 60 }, { condition: STALL_TXT }, true, { stallQuietHold: { mode: 'filter' } });
    arm('arms_stall_quiet_lowact_exact_049_no', FSF_DEF, { entryActTotalBnb30s: 0.49, drawdownFromHighestSinceLastBuy: -1, idleSecSinceLastSubstantialTick: 60 }, { condition: STALL_TXT }, true, { stallQuietHold: { mode: 'filter' } });
    arm('arms_stall_quiet_drawdown_exact_minus3_no', FSF_DEF, { entryActTotalBnb30s: 0.3, drawdownFromHighestSinceLastBuy: -3, idleSecSinceLastSubstantialTick: 60 }, { condition: STALL_TXT }, true, { stallQuietHold: { mode: 'filter' } });
    arm('arms_stall_quiet_extend_idle_119_no', FSF_DEF, { entryActTotalBnb30s: 0.3, drawdownFromHighestSinceLastBuy: -1, idleSecSinceLastSubstantialTick: 119.99 }, { condition: STALL_TXT }, true, { stallQuietHold: { mode: 'extend', extendIdleSec: 120 } });
    arm('arms_stall_quiet_extend_idle_120_hit', FSF_DEF, { entryActTotalBnb30s: 0.3, drawdownFromHighestSinceLastBuy: -1, idleSecSinceLastSubstantialTick: 120 }, { condition: STALL_TXT }, true, { stallQuietHold: { mode: 'extend', extendIdleSec: 120 } });
    arm('arms_stall_quiet_skip_policy', FSF_DEF, { entryActTotalBnb30s: 0.3, drawdownFromHighestSinceLastBuy: -1, idleSecSinceLastSubstantialTick: 60 }, { condition: STALL_TXT }, true, { stallQuietHold: 'skip' });
    arm('arms_stall_quiet_dirty_string_N11', FSF_DEF, { entryActTotalBnb30s: 0.3, drawdownFromHighestSinceLastBuy: -1, idleSecSinceLastSubstantialTick: 60 }, { condition: STALL_TXT }, true, { stallQuietHold: 'active' });
    arm('arms_activity_hold_hit_objects', FSF_DEF, { profitPercent: -5, actTotalBnb30s: 0.49 }, { condition: FALL_TXT }, true, { activityHold: {} });
    arm('arms_activity_hold_profit0_no', FSF_DEF, { profitPercent: 0, actTotalBnb30s: 1 }, { condition: FALL_TXT }, true, { activityHold: {} });
    arm('arms_activity_hold_minus10_exact_no', FSF_DEF, { profitPercent: -10, actTotalBnb30s: 1 }, { condition: FALL_TXT }, true, { activityHold: {} });
    arm('arms_activity_hold_minus9_99_hit', FSF_DEF, { profitPercent: -9.99, actTotalBnb30s: 1 }, { condition: FALL_TXT }, true, { activityHold: {} });
    arm('arms_activity_hold_minus10_01_no', FSF_DEF, { profitPercent: -10.01, actTotalBnb30s: 1 }, { condition: FALL_TXT }, true, { activityHold: {} });
    arm('arms_activity_hold_act_exact_049_hit', FSF_DEF, { profitPercent: -5, actTotalBnb30s: 0.49 }, { condition: FALL_TXT }, true, { activityHold: {} });
    arm('arms_activity_hold_act_0489_no', FSF_DEF, { profitPercent: -5, actTotalBnb30s: 0.4899 }, { condition: FALL_TXT }, true, { activityHold: {} });
    arm('arms_activity_hold_skip_policy', FSF_DEF, { profitPercent: -5, actTotalBnb30s: 1 }, { condition: FALL_TXT }, true, { activityHold: 'skip' });
    arm('arms_activity_hold_dirty_string_N11', FSF_DEF, { profitPercent: -5, actTotalBnb30s: 1 }, { condition: FALL_TXT }, true, { activityHold: 'active' });
    arm('arms_activity_hold_profit_lock_low_exempt', FSF_DEF, { profitPercent: -5, actTotalBnb30s: 1, mcapPeakBnb: 12, tokenAgeSec: 5000 }, PL_LEG_MID, true, { activityHold: {} });
    arm('arms_weak_zhuang_detected_not_hot', FSF_DEF, { entryWeakZhuangShape: 1, actTotalBnb30s: 0.1 }, { id: 'wz', sellKind: 'detection', passGate: 'weak_zhuang', condition: 'realHoldDuration >= 60' });
    arm('arms_weak_zhuang_detected_hot_exact_019', FSF_DEF, { entryWeakZhuangShape: 1, actTotalBnb30s: 0.19 }, { id: 'wz', sellKind: 'detection', passGate: 'weak_zhuang', condition: 'realHoldDuration >= 60' });
    arm('arms_weak_zhuang_shape_zero', FSF_DEF, { entryWeakZhuangShape: 0, actTotalBnb30s: 0.1 }, { id: 'wz', sellKind: 'detection', passGate: 'weak_zhuang', condition: 'realHoldDuration >= 60' });
    arm('arms_weak_zhuang_act_missing_fail_open_not_hot', FSF_DEF, { entryWeakZhuangShape: 1 }, { id: 'wz', sellKind: 'detection', passGate: 'weak_zhuang', condition: 'realHoldDuration >= 60' });
    arm('arms_weak_zhuang_shape_string_1_not_detected', FSF_DEF, { entryWeakZhuangShape: '1', actTotalBnb30s: 0.1 }, { id: 'wz', sellKind: 'detection', passGate: 'weak_zhuang', condition: 'realHoldDuration >= 60' });
    arm('arms_weak_zhuang_active_leg_not_detection', FSF_DEF, { entryWeakZhuangShape: 1, actTotalBnb30s: 0.1 }, { id: 'n', condition: 'realHoldDuration >= 60' });
    arm('arms_weak_zhuang_bound_other_pass_gate', FSF_DEF, { entryWeakZhuangShape: 1, actTotalBnb30s: 0.1 }, { id: 'wz2', sellKind: 'detection', passGate: 'other', condition: 'realHoldDuration >= 60' });
    arm('arms_nan_infinity_guards', FSF_CFG, { profitPercent: Infinity, currentVsLaunchPct: -Infinity, peakProfitPct: NaN, chg5Pct: NaN, sinceLastFamousBigBuySec: NaN, recentFamousSellBnb: Infinity, machineNetBuy180: NaN, chg30Pct: -Infinity }, null);
    arm('arms_leg_ast_shape_condition_text', FSF_DEF, { profitPercent: 105, currentVsLaunchPct: 15, ...FAME }, { id: 'ast', condition: { type: 'and' }, conditionText: 'peakProfitPct >= 80' });
    arm('arms_leg_null', FSF_DEF, { profitPercent: 105, currentVsLaunchPct: 15, ...FAME }, null);
    arm('arms_leg_empty_condition_obj', FSF_DEF, { profitPercent: 105, currentVsLaunchPct: 15, ...FAME }, { id: 'e', condition: {} });
    arm('arms_policy_undefined_vs_null', FSF_DEF, { entryActTotalBnb30s: 0.3, drawdownFromHighestSinceLastBuy: -1, idleSecSinceLastSubstantialTick: 60 }, { condition: STALL_TXT }, true, null);
    fixtures.push(fx('sgl_arms',
      'evaluateSellGateArms 全字段：各门证据/豁免链序/recovery.exempt 三态 false|null|string/flex fall/stall·downtrend 腿签名/dipBounce·entrySmall·mmShape·profitLock 新老档·late_pit 例外/weak_zhuang 通过门/activity_hold·stall_quiet 对象维度与 N11 脏字符串/NaN·Infinity 守卫/空配置守卫',
      '_test_sell_gate_layer.cjs A/C/E/J/K/L / _test_weak_zhuang_system.cjs C / spec §3.4.3', ops));
  }

  // 7) sgl_decide
  {
    const ops = [];
    const dec = (id, cfg, factors, leg, policy) => {
      const input = { cfg, factors, leg: leg === undefined ? null : leg };
      if (policy !== undefined) input.policy = policy;
      o(ops, 'sgl.decide', id, input);
    };
    dec('decide_no_cfg', null, { marketCap: 20, ...FAME }, null);
    dec('decide_empty_cfg', {}, { marketCap: 20, ...FAME }, null);
    dec('decide_default_famous_mid', FSF_DEF, { marketCap: 10, ...FAME }, null);
    dec('decide_default_famous_low_skip', FSF_DEF, { marketCap: 7, ...FAME }, null);
    dec('decide_default_famous_high', FSF_DEF, { marketCap: 20, ...FAME }, null);
    dec('decide_default_smart_high', FSF_DEF, { marketCap: 20, ...SMART }, null);
    dec('decide_default_machine_high_config_on', FSF_CFG, { marketCap: 20, ...MACHINE }, null);
    dec('decide_machine_default_off_config_off', FSF_DEF, { marketCap: 27, ...MACHINE }, null);
    dec('decide_smart_disabled_config_off', normCfg({ enabled: true, smartHold: { enabled: false } }), { marketCap: 20, ...SMART }, null);
    dec('decide_recovery_disabled_config_off', normCfg({ enabled: true, recoveryHold: { enabled: false } }), { marketCap: 20, peakProfitPct: 100, currentVsLaunchPct: 15, chg5Pct: 3 }, null);
    dec('decide_mega_cap_famous_skip', FSF_DEF, { marketCap: 50, tokenAgeAtMcap40Sec: 0, boughtByPointType: 'market_maker_regular_pit', ...FAME }, null);
    dec('decide_object_stall_policy_filter', FSF_DEF, { marketCap: 7, entryActTotalBnb30s: 0.3, drawdownFromHighestSinceLastBuy: -1, idleSecSinceLastSubstantialTick: 60 }, { condition: STALL_TXT }, { stallQuietHold: { mode: 'filter' } });
    dec('decide_object_activity_policy_empty', FSF_DEF, { marketCap: 10, profitPercent: -5, actTotalBnb30s: 1 }, { condition: FALL_TXT }, { activityHold: {} });
    dec('decide_stall_policy_skip', FSF_DEF, { marketCap: 7, entryActTotalBnb30s: 0.3, drawdownFromHighestSinceLastBuy: -1, idleSecSinceLastSubstantialTick: 60 }, { condition: STALL_TXT }, { stallQuietHold: 'skip' });
    dec('decide_detection_weak_pass', FSF_DEF, { marketCap: 7, entryWeakZhuangShape: 1, actTotalBnb30s: 0.1 }, { id: 'wz', sellKind: 'detection', passGate: 'weak_zhuang', condition: 'realHoldDuration >= 60' });
    dec('decide_detection_weak_block', FSF_DEF, { marketCap: 7, entryWeakZhuangShape: 0, actTotalBnb30s: 0.1 }, { id: 'wz', sellKind: 'detection', passGate: 'weak_zhuang', condition: 'realHoldDuration >= 60' });
    dec('decide_detection_no_cfg_pass', null, { entryWeakZhuangShape: 1, actTotalBnb30s: 0.1 }, { id: 'wz', sellKind: 'detection', passGate: 'weak_zhuang', condition: 'realHoldDuration >= 60' });
    dec('decide_detection_no_cfg_block', null, { entryWeakZhuangShape: 0, actTotalBnb30s: 0.1 }, { id: 'wz', sellKind: 'detection', passGate: 'weak_zhuang', condition: 'realHoldDuration >= 60' });
    dec('decide_detection_bound_other_no_cfg', null, { entryWeakZhuangShape: 1, actTotalBnb30s: 0.1 }, { id: 'wz2', sellKind: 'detection', passGate: 'other', condition: 'realHoldDuration >= 60' });
    dec('decide_multi_priority_famous_over_smart', FSF_CFG, { marketCap: 20, ...ALL_EV, profitPercent: 105, currentVsLaunchPct: 15 }, null);
    dec('decide_spike_exempt_active', FSF_DEF, { marketCap: 20, ...ALL_EV, profitPercent: 105, currentVsLaunchPct: 15, chg5Pct: 35 }, SPIKE_LEG, { spikeExempt: 'active' });
    dec('decide_smart_unwound_pass', FSF_DEF, { marketCap: 20, ...SMART, smartBigPosRemainPct: 10, profitPercent: 105, currentVsLaunchPct: 15 }, null);
    dec('decide_profit_lock_high_late_pit', FSF_CFG, { marketCap: 20, ...ALL_EV, profitPercent: 105, currentVsLaunchPct: 15, mcapPeakBnb: 20, tokenAgeSec: 50, boughtByPointType: 'market_maker_late_pit' }, PL_LEG_HIGH);
    dec('decide_dip_bounce_exempt', FSF_CFG, { marketCap: 20, ...ALL_EV, profitPercent: 105, currentVsLaunchPct: 15 }, DIP_LEG);
    dec('decide_entry_small_exempt', FSF_CFG, { marketCap: 20, ...ALL_EV, profitPercent: 105, currentVsLaunchPct: 15 }, SMALL_LEG);
    dec('decide_high_profit_no_exempt', FSF_CFG, { marketCap: 20, ...ALL_EV, profitPercent: 105, currentVsLaunchPct: 15 }, HP_LEG);
    // typeMatrix: all 7 sellPointTypes × presence combos
    const matrixCases = [
      { factors: { marketCap: 5, ...ALL_EV } },
      { factors: { marketCap: 7, ...ALL_EV } },
      { factors: { marketCap: 10, ...ALL_EV } },
      { factors: { marketCap: 20, ...ALL_EV } },
      { factors: { marketCap: 30, ...ALL_EV } },
      { factors: { marketCap: 50, tokenAgeAtMcap40Sec: 0, boughtByPointType: 'market_maker_regular_pit', ...ALL_EV } },
      { factors: { marketCap: 50, tokenAgeAtMcap40Sec: 181, boughtByPointType: 'market_maker_regular_pit', ...ALL_EV } },
      { factors: { marketCap: 10, boughtByPointType: 'mm_early_confirm', profitPercent: -25, ...ALL_EV } },
      { factors: { marketCap: 10, boughtByPointType: 'mm_early_confirm', profitPercent: -24.99, ...ALL_EV } },
      { factors: { marketCap: 20, peakProfitPct: 118, currentVsLaunchPct: 20, chg5Pct: 3 } },
      { factors: { marketCap: 7, peakProfitPct: 118, currentVsLaunchPct: 20, chg5Pct: 3 } },
      { factors: { marketCap: 20, profitPercent: 105, currentVsLaunchPct: 15, boughtByPointType: 'high_hold_retail', ...FAME } },
      { factors: { marketCap: 20, ...FAME }, leg: null },
      { factors: { marketCap: 20, ...SMART } },
      { factors: { marketCap: 20, ...MACHINE }, leg: null },
    ];
    o(ops, 'sgl.typeMatrix', 'type_matrix_7_types', { cfg: FSF_CFG, cases: matrixCases });
    // policy override matrix
    o(ops, 'sgl.typeMatrix', 'type_matrix_policy_override', {
      cfg: FSF_CFG,
      cases: [
        { factors: { marketCap: 20, ...FAME }, policyById: { high_cap: { famousHold: 'skip' }, '*': { recoveryHold: 'skip' } } },
        { factors: { marketCap: 20, ...FAME }, policyById: { '*': { famousHold: 'skip' }, high_cap: { famousHold: 'active' } } },
        { factors: { marketCap: 10, ...ALL_EV }, policyById: { '*': { stallQuietHold: { mode: 'extend', extendIdleSec: 120 } } } },
        { factors: { marketCap: 10, ...ALL_EV }, policyById: { '*': { activityHold: { minActBnb30s: 0.5, maxLossPct: 20 } } } },
        { factors: { marketCap: 20, ...FAME }, activeById: { market_maker_loss: false, low_cap: true, normal: true } },
      ],
    });
    o(ops, 'sgl.typeMatrix', 'type_matrix_config_variants', {
      cfg: FSF_DEF,
      cases: [
        { factors: { marketCap: 20, ...ALL_EV }, activeById: { market_maker_loss: false } },
        { factors: { marketCap: 13.4, ...FAME } },
        { factors: { marketCap: 8.1, ...SMART } },
        { factors: { marketCap: 6, ...MACHINE }, leg: null },
      ],
    });
    fixtures.push(fx('sgl_decide',
      'decideSellGateLayer 全量决策：!hasCfg 全部 config_off；7 门独立与叠加；policy skip/对象维度；machineHold 默认关 config_off；检测腿弱庄通过/拦截；多证据链序 famous>smart>machine>recovery；spikeExempt/profitLock late_pit/dipBounce/entrySmall/highProfit；typeMatrix 7 类型×组合+policy 覆盖+activeById',
      '_test_sell_gate_layer.cjs C/D/M / spec §3.4.4 / §3.5', ops));
  }

  // 8) sgl_rows (rowValue/rowLine/summarize/section exact strings)
  {
    const ops = [];
    const dec = (id, cfg, factors, leg, policy, hasPolicy) => {
      const input = { cfg, factors, leg: leg === undefined ? null : leg };
      if (hasPolicy) input.policy = policy;
      o(ops, 'sgl.decide', id, input);
    };
    dec('rows_activity_hold_value', FSF_DEF, { marketCap: 10, profitPercent: -5, actTotalBnb30s: 0.49 }, { condition: FALL_TXT }, { activityHold: {} }, true);
    dec('rows_activity_non_fall_leg', FSF_DEF, { marketCap: 10, profitPercent: -5, actTotalBnb30s: 0.49 }, null, { activityHold: {} }, true);
    dec('rows_activity_act_missing', FSF_DEF, { marketCap: 10, profitPercent: -5 }, { condition: FALL_TXT }, { activityHold: {} }, true);
    dec('rows_stall_quiet_value', FSF_DEF, { marketCap: 7, entryActTotalBnb30s: 0.3, drawdownFromHighestSinceLastBuy: -1, idleSecSinceLastSubstantialTick: 60 }, { condition: STALL_TXT }, { stallQuietHold: { mode: 'filter' } }, true);
    dec('rows_stall_non_stall_leg', FSF_DEF, { marketCap: 7, entryActTotalBnb30s: 0.3, drawdownFromHighestSinceLastBuy: -1, idleSecSinceLastSubstantialTick: 60 }, null, { stallQuietHold: { mode: 'filter' } }, true);
    dec('rows_stall_extend_line', FSF_DEF, { marketCap: 7 }, { condition: STALL_TXT }, { stallQuietHold: { mode: 'extend', extendIdleSec: 90 } }, true);
    dec('rows_stall_disabled_line', FSF_DEF, { marketCap: 7 }, { condition: STALL_TXT }, undefined, false);
    dec('rows_weak_zhuang_detection_value', FSF_DEF, { marketCap: 7, entryWeakZhuangShape: 1, actTotalBnb30s: 0.1 }, { id: 'wz', sellKind: 'detection', passGate: 'weak_zhuang', condition: 'realHoldDuration >= 60' }, undefined, false);
    dec('rows_weak_zhuang_nondetection_prefix', FSF_DEF, { marketCap: 7, entryWeakZhuangShape: 0, actTotalBnb30s: 0.2 }, null, undefined, false);
    dec('rows_weak_zhuang_other_gate_prefix', FSF_DEF, { marketCap: 7, entryWeakZhuangShape: 1, actTotalBnb30s: 0.1 }, { id: 'wz2', sellKind: 'detection', passGate: 'other', condition: 'realHoldDuration >= 60' }, undefined, false);
    dec('rows_smart_unwound_suffix', FSF_DEF, { marketCap: 20, ...SMART, smartBigPosRemainPct: 10, profitPercent: 105, currentVsLaunchPct: 15 }, null, undefined, false);
    dec('rows_smart_unwound_off_no_suffix', normCfg({ enabled: true, smartHold: { unwoundReleasePct: 0 } }), { marketCap: 20, ...SMART, smartBigPosRemainPct: 10, profitPercent: 105, currentVsLaunchPct: 15 }, null, undefined, false);
    dec('rows_famous_mm_shape_suffix', FSF_DEF, { marketCap: 20, ...FAME, profitPercent: 105, currentVsLaunchPct: 15, boughtByPointType: 'market_maker_regular_pit', mmShapeBrokenSec: 4.5 }, null, undefined, false);
    dec('rows_famous_fmt_neg_zero', FSF_DEF, { marketCap: 20, profitPercent: -0.00005, currentVsLaunchPct: 0, sinceLastFamousBigBuySec: 0, recentFamousSellBnb: 0, famousCopyWalletCircPct: 0, sinceLastFamousAnyBuySec: 0 }, null, undefined, false);
    dec('rows_missing_values_dash', FSF_DEF, { marketCap: 20, profitPercent: NaN, currentVsLaunchPct: Infinity, sinceLastFamousBigBuySec: undefined, recentFamousSellBnb: null, famousCopyWalletCircPct: -Infinity, sinceLastFamousAnyBuySec: undefined }, null, undefined, false);
    dec('rows_recovery_missing_dash', FSF_DEF, { marketCap: 20 }, null, undefined, false);
    dec('rows_rounding_fmt', { ...FSF_DEF, famousHold: { ...FSF_DEF.famousHold, maxSinceBuySec: 180, sellReleaseBnb: 0.4, releaseNoBuySec: 180 } }, { marketCap: 20, profitPercent: 1.23456, currentVsLaunchPct: 9.87654, sinceLastFamousBigBuySec: 0.00004, recentFamousSellBnb: 0.12345, famousCopyWalletCircPct: 12.34567, sinceLastFamousAnyBuySec: 179.99996 }, null, undefined, false);
    dec('rows_machine_value', FSF_CFG, { marketCap: 20, machineNetBuy180: 0.5, chg30Pct: -2 }, null, undefined, false);
    dec('rows_trigger_rule_t257_ast', FSF_DEF, { marketCap: 20, ...FAME, profitPercent: 105, currentVsLaunchPct: 15, fallLegSecAfterEntry: 1, fallLegDepthPctAfterEntry: 1 }, { id: 'fall', condition: {}, conditionText: FALL_TXT }, undefined, false);
    // summarize directly
    o(ops, 'sgl.summarize', 'summarize_mixed_rows', {
      rows: [
        { id: 'a', hit: true, activated: true, blocked: true, exempt: null },
        { id: 'b', hit: true, activated: false, blocked: false, exempt: 'profit_lock' },
        { id: 'c', hit: false, activated: true, blocked: true, exempt: false },
        { id: 'd', hit: false, activated: true, blocked: false, exempt: 0 },
        { id: 'e', hit: 1, activated: 1, blocked: 0, exempt: '' },
      ],
    });
    o(ops, 'sgl.summarize', 'summarize_nonarray', { rows: null });
    // buildSellGateLayerSection
    const decObj = {
      pass: false, rule: 'famous_hold', primary: { gate: 'famous_hold', code: 'famous_hold' },
      activation: H.mods().SGL.resolveSellGateActivation({}),
      summary: { total: 7, activated: 2, hit: 1, exempt: 0, blocked: 1 },
      rows: [{ id: 'famous_hold' }],
    };
    o(ops, 'sgl.buildSection', 'section_with_pointType', {
      dec: decObj, pointType: { type: 'high_cap', label: '高市值（已经大涨）', version: 'SPT8', note: 'n', policy: {}, snapshot: { marketCap: 20 } },
    });
    o(ops, 'sgl.buildSection', 'section_null_pointType', { dec: decObj, pointType: null });
    o(ops, 'sgl.buildSection', 'section_pass_true_only', { dec: { ...decObj, pass: 'yes' }, pointType: undefined });
    fixtures.push(fx('sgl_rows',
      '门行/汇总/段字符串逐字：rowValue fmt（1e4 舍入/-0/缺证据 —/activity·stall·weak 前缀/smart T318 段/famous mmShape 段）、rowLine（enabled 参数/T318/T269/activity/stall 文案）、triggerRule T257/T233/T443、summarize truthy exempt、buildSellGateLayerSection 形状',
      '_test_sell_gate_layer.cjs J/K/L / spec §3.4.4', ops));
  }

  // 9) sgl_judge
  {
    const ops = [];
    const j = (id, cfg, factors, leg, activeById, policyById) => {
      const input = { cfg, factors, leg: leg === undefined ? null : leg };
      if (activeById !== undefined) input.activeById = activeById;
      if (policyById !== undefined) input.policyById = policyById;
      o(ops, 'sgl.judge', id, input);
    };
    const js = (id, cfg, factors, leg, activeById, policyById) => {
      const input = { cfg, factors, leg: leg === undefined ? null : leg };
      if (activeById !== undefined) input.activeById = activeById;
      if (policyById !== undefined) input.policyById = policyById;
      o(ops, 'sgl.judgeSummary', id, input);
    };
    j('judge_famous_mid_cap_blocked', FSF_DEF, { marketCap: 10, ...FAME }, null);
    j('judge_famous_low_cap_policy_skip', FSF_DEF, { marketCap: 7, ...FAME }, null);
    j('judge_mega_cap_famous_skip', FSF_DEF, { marketCap: 50, tokenAgeAtMcap40Sec: 0, boughtByPointType: 'market_maker_regular_pit', ...FAME }, null);
    j('judge_non_gov_info_37_propagation', FSF_DEF, { marketCap: 10, profitPercent: 20, currentVsLaunchPct: 5, sinceLastFamousBigBuySec: 5, recentFamousSellBnb: 0 }, null);
    j('judge_recovery_high_cap', FSF_DEF, { marketCap: 20, peakProfitPct: 118, currentVsLaunchPct: 20, chg5Pct: 3 }, null);
    j('judge_smart_unwound_pass', FSF_DEF, { marketCap: 20, ...SMART, smartBigPosRemainPct: 10 }, null);
    js('judge_spike_exempt', FSF_DEF, { marketCap: 20, ...ALL_EV, profitPercent: 105, currentVsLaunchPct: 15, chg5Pct: 35 }, SPIKE_LEG, undefined, { high_cap: { spikeExempt: 'active' } });
    js('judge_dip_bounce_exempt', FSF_CFG, { marketCap: 20, ...ALL_EV, profitPercent: 105, currentVsLaunchPct: 15 }, DIP_LEG);
    js('judge_entry_small_exempt', FSF_CFG, { marketCap: 20, ...ALL_EV, profitPercent: 105, currentVsLaunchPct: 15 }, SMALL_LEG);
    js('judge_high_profit_no_exempt', FSF_CFG, { marketCap: 20, ...ALL_EV, profitPercent: 105, currentVsLaunchPct: 15 }, HP_LEG);
    js('judge_premise_fail_no_exempt', FSF_CFG, { marketCap: 20, ...ALL_EV, profitPercent: 105, currentVsLaunchPct: 15 }, PF_LEG);
    js('judge_profit_lock_low_any_gate', FSF_CFG, { marketCap: 20, ...ALL_EV, profitPercent: 105, currentVsLaunchPct: 15, mcapPeakBnb: 12, tokenAgeSec: 5000 }, PL_LEG_MID);
    js('judge_profit_lock_high_late_pit', FSF_CFG, { marketCap: 20, ...ALL_EV, profitPercent: 105, currentVsLaunchPct: 15, mcapPeakBnb: 20, tokenAgeSec: 90, boughtByPointType: 'market_maker_late_pit' }, PL_LEG_HIGH);
    js('judge_profit_lock_legacy_marketCap', FSF_CFG, { marketCap: 20, ...ALL_EV, profitPercent: 105, currentVsLaunchPct: 15, marketCap: 12, mcapPeakBnb: 50, tokenAgeSec: 5000 }, PL_LEG_LEGACY);
    js('judge_stall_recovery_trigger_T233', FSF_DEF, { marketCap: 7, peakProfitPct: 118, currentVsLaunchPct: 20, chg5Pct: 3, profitPercent: 20 }, { id: 'stall', condition: STALL_TXT });
    js('judge_stall_quiet_on_override', FSF_DEF, { marketCap: 7, entryActTotalBnb30s: 0.3, drawdownFromHighestSinceLastBuy: -1, idleSecSinceLastSubstantialTick: 60 }, { condition: STALL_TXT }, undefined, { low_cap: { stallQuietHold: { mode: 'filter' } } });
    js('judge_activity_hold_on_override', FSF_DEF, { marketCap: 10, profitPercent: -5, actTotalBnb30s: 1 }, { condition: FALL_TXT }, undefined, { mid_cap: { activityHold: {} } });
    js('judge_weak_detection_pass', FSF_DEF, { marketCap: 7, entryWeakZhuangShape: 1, actTotalBnb30s: 0.1 }, { id: 'wz', sellKind: 'detection', passGate: 'weak_zhuang', condition: 'realHoldDuration >= 60' });
    js('judge_weak_detection_block', FSF_DEF, { marketCap: 7, entryWeakZhuangShape: 0, actTotalBnb30s: 0.1 }, { id: 'wz', sellKind: 'detection', passGate: 'weak_zhuang', condition: 'realHoldDuration >= 60' });
    js('judge_spt_classify_examples', FSF_DEF, { marketCap: 40, tokenAgeAtMcap40Sec: 180, boughtByPointType: 'market_maker_regular_pit' }, null);
    js('judge_spt_classify_loss', FSF_DEF, { boughtByPointType: 'mm_early_confirm', profitPercent: -25, marketCap: 10 }, null);
    js('judge_spt_classify_normal_string_cap', FSF_DEF, { marketCap: 'abc' }, null);
    fixtures.push(fx('sgl_judge',
      'judgeSellGateLayer 主路径：classification→policy→decision；info 来自旧 judge（非管辖 37/管辖 43）；pointType 快照/policy/note/version；gateLayer section；7 类型矩阵实测例；dipBounce/entrySmall/mmShape/profitLock/weak_zhuang/spike/activity/stall 覆盖',
      '_test_sell_gate_layer.cjs C/E/F/J/K/L / _test_weak_zhuang_system.cjs C/E / spec §3.4.4', ops));
  }

  // 10) sgl_judge_early
  {
    const ops = [];
    o(ops, 'sgl.judge', 'judge_early_null_cfg_null_leg', { cfg: null, factors: {}, leg: null });
    o(ops, 'sgl.judge', 'judge_early_empty_cfg_null_leg', { cfg: {}, factors: {}, leg: null });
    o(ops, 'sgl.judge', 'judge_early_null_cfg_factors_famous', { cfg: null, factors: { marketCap: 20, ...FAME }, leg: null });
    o(ops, 'sgl.judge', 'judge_early_null_cfg_non_detection_leg', { cfg: null, factors: { marketCap: 20, ...FAME }, leg: { id: 'p', condition: 'profitPercent > 100' } });
    o(ops, 'sgl.judge', 'judge_early_detection_leg_no_cfg_pass', { cfg: null, factors: { entryWeakZhuangShape: 1, actTotalBnb30s: 0.1 }, leg: { id: 'wz', sellKind: 'detection', passGate: 'weak_zhuang', condition: 'realHoldDuration >= 60' } });
    o(ops, 'sgl.judge', 'judge_early_detection_leg_no_cfg_block', { cfg: null, factors: { entryWeakZhuangShape: 0, actTotalBnb30s: 0.1 }, leg: { id: 'wz', sellKind: 'detection', passGate: 'weak_zhuang', condition: 'realHoldDuration >= 60' } });
    o(ops, 'sgl.judge', 'judge_early_config_enabled_false_normalized', { cfg: normCfg({ enabled: false }), factors: { marketCap: 20, ...FAME }, leg: null });
    fixtures.push(fx('sgl_judge_early',
      'QA B2：judgeSellGateLayer 恒返回 5 键（早退 pointType:null,gateLayer:null 均在）；无 cfg 检测腿仍进决策核走 weak_zhuang 通过门；与引擎包装层 3 键早退区分',
      'QA B1/B2 / _test_weak_zhuang_system.cjs E1/E4/E6 / spec §3.4.4', ops));
  }

  // 11) sf_evaluate_early
  {
    const ops = [];
    const evScript = (id, input) => o(ops, 'tpaGate.engineEvaluateScript', id, input);
    const token = { token: '0xabc', symbol: 'TST' };
    const legP7 = { id: 'sell_3_7', name: 'P7', condition: 'profitPercent > 100' };
    evScript('early_config_null_non_detection_3keys', {
      config: null, token,
      calls: [{ strategy: legP7, factors: { marketCap: 20, profitPercent: 105, sinceLastFamousBigBuySec: 42, recentFamousSellRnb: 0, recentFamousSellBnb: 0.287 }, nowTs: 1, includeResult: true }],
    });
    evScript('early_config_undefined_non_detection', {
      token, calls: [{ strategy: null, factors: null, nowTs: 1, includeResult: true }],
    });
    evScript('early_detection_no_cfg_pass', {
      config: null, token,
      calls: [{ strategy: { id: 'wz', name: '弱庄检测', sellKind: 'detection', passGate: 'weak_zhuang', condition: 'realHoldDuration >= 60' }, factors: { entryWeakZhuangShape: 1, actTotalBnb30s: 0.1 }, nowTs: 123, includeResult: true }],
    });
    evScript('early_detection_no_cfg_block_log_persist', {
      config: null, token,
      calls: [{ strategy: { id: 'wz', name: '弱庄检测', sellKind: 'detection', passGate: 'weak_zhuang', condition: 'realHoldDuration >= 60' }, factors: { entryWeakZhuangShape: 0, actTotalBnb30s: 0.1 }, nowTs: 123, includeResult: true }],
    });
    evScript('engine_block_dedup_and_reset', {
      config: FSF_DEF, token, logSeen: null,
      calls: [
        { strategy: legP7, factors: { marketCap: 20, profitPercent: 105.6, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.287 }, nowTs: 123456 },
        { strategy: legP7, factors: { marketCap: 20, profitPercent: 105.6, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.287 }, nowTs: 124000 },
        { strategy: legP7, factors: { marketCap: 20, profitPercent: 105.6, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.287, currentVsLaunchPct: 15 }, nowTs: 124500 },
        { strategy: legP7, factors: { marketCap: 7, profitPercent: 105.6, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.287 }, nowTs: 130000 },
        { strategy: legP7, factors: { marketCap: 20, profitPercent: 105.6, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.287 }, nowTs: 140000 },
      ],
    });
    evScript('engine_two_legs_same_token_independent', {
      config: FSF_DEF, token,
      calls: [
        { strategy: legP7, factors: { marketCap: 20, profitPercent: 105.6, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.287 }, nowTs: 1 },
        { strategy: { id: 'sell_0_2', name: 'P2', condition: 'profitPercent <= -40' }, factors: { marketCap: 20, profitPercent: 105.6, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.287 }, nowTs: 2 },
      ],
    });
    evScript('engine_config_null_non_detection_token_null', {
      config: null, token: null,
      calls: [{ strategy: null, factors: null, nowTs: 1, includeResult: true }],
    });
    evScript('engine_weak_detection_block_with_cfg_logs_weak', {
      config: FSF_DEF, token,
      calls: [{ strategy: { id: 'wz', name: '弱庄检测', sellKind: 'detection', passGate: 'weak_zhuang', condition: 'realHoldDuration >= 60' }, factors: { entryWeakZhuangShape: 0, actTotalBnb30s: 0.1 }, nowTs: 5, includeResult: true }],
    });
    // engineInit
    o(ops, 'tpaGate.engineInit', 'engine_init_null_cfg_early_return', { rawCfg: null });
    o(ops, 'tpaGate.engineInit', 'engine_init_undefined_cfg_early_return', {});
    o(ops, 'tpaGate.engineInit', 'engine_init_enabled_true_ok', { rawCfg: { enabled: true }, experimentId: 'exp-init' });
    o(ops, 'tpaGate.engineInit', 'engine_init_enabled_true_machine_ok', { rawCfg: { enabled: true, machineHold: { enabled: true } } });
    o(ops, 'tpaGate.engineInit', 'engine_init_policy_override_log', { rawCfg: { enabled: true }, policyById: { '*': { activityHold: {} } } });
    o(ops, 'tpaGate.engineInit', 'engine_init_enabled_false_TYPEERROR_O13', { rawCfg: { enabled: false } });
    o(ops, 'tpaGate.engineInit', 'engine_init_invalid_unknown_key_throw', { rawCfg: { enabled: true, nope: 1 } });
    o(ops, 'tpaGate.engineInit', 'engine_init_invalid_arms_throw', { rawCfg: { enabled: true, famousHold: { arms: [] } } });
    o(ops, 'tpaGate.engineInit', 'engine_init_invalid_enabled_string_throw', { rawCfg: { enabled: 'yes' } });
    // persist signal
    const resBlocked = {
      blocked: true, rule: 'famous_hold',
      info: { profitPercent: 105.6, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.287 },
      pointType: { type: 'high_cap', label: '高市值（已经大涨）', version: 'SPT8', policy: {}, snapshot: { marketCap: 20 }, note: 'n' },
      gateLayer: { v: 'SG8', pass: false, sellPointType: { type: 'high_cap', label: 'L', version: 'SPT8' }, activation: {}, summary: {}, primary: { gate: 'famous_hold', code: 'famous_hold' }, rows: [] },
    };
    o(ops, 'tpaGate.persistSignal', 'persist_signal_handcrafted_blocked', {
      experimentId: 'exp-persist', nowTs: 123456,
      token: { token: '0xabc', symbol: 'TST' },
      strategy: { id: 'sell_3_7', name: 'P7', condition: 'profitPercent > 100' },
      factors: { currentPrice: 1.2, profitPercent: 105.6 },
      res: resBlocked,
    });
    o(ops, 'tpaGate.persistSignal', 'persist_signal_stall_leg', {
      experimentId: 'exp-persist', nowTs: NaN,
      token: { token: '0xabc' },
      strategy: { id: 'sell_0_0', name: '断流', condition: STALL_TXT },
      factors: { currentPrice: null, profitPercent: null, idleSecSinceLastSubstantialTick: 93, currentVsLaunchPct: 20 },
      res: { blocked: true, rule: 'famous_hold', info: null },
    });
    o(ops, 'tpaGate.persistSignal', 'persist_signal_no_pointType_no_gateLayer', {
      experimentId: 'exp-persist', nowTs: 0,
      token: { token: '0xabc', symbol: null },
      strategy: { id: 'leg', name: null, condition: 'profitPercent > 1' },
      factors: {},
      res: { blocked: true, rule: 'smart_hold', info: null },
    });
    o(ops, 'tpaGate.persistSignal', 'persist_signal_handcrafted_dip', {
      experimentId: 'exp-persist', nowTs: 1766000000000,
      token: { token: '0xdip', symbol: 'DIP' },
      strategy: DIP_LEG,
      factors: { currentPrice: 0.5, profitPercent: -10 },
      res: { blocked: true, rule: 'recovery_hold', info: { a: 1 }, pointType: null, gateLayer: null },
    });
    fixtures.push(fx('sf_evaluate_early',
      '引擎包装层（M5 契约面）：_factorSellFilterEvaluate 无配置非检测腿早退 3 键（无 pointType/gateLayer）；检测腿无配置过 weak_zhuang 通过门 5 键；拦截日志+落行同 key 去重/放行重置；两腿独立；_initFactorSellFilter 成功日志摘要/null 早退/非法 throw/O-13 {enabled:false} TypeError；_persistFactorSellFilterSignal TradeSignal 全字段（signal.reason 带 🛡、metadata.execution_reason 不带、stallClose/sellPointType/sellGateLayer 条件段、createdAt 由 nowTs/时钟）',
      '_test_factor_sell_filter.cjs G/H / _test_sell_gate_layer.cjs F / _test_weak_zhuang_system.cjs E3 / QA B2/B6/O-13 / spec §3.4.5', ops));
  }

  // 12) sgl_legacy_parity
  {
    const ops = [];
    const curated = [
      { cfg: 'defOn', factors: { profitPercent: 105.6, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.287 }, leg: null },
      { cfg: 'defOn', factors: { profitPercent: 20, currentVsLaunchPct: 9 }, leg: null },
      { cfg: 'defOn', factors: { profitPercent: 20, currentVsLaunchPct: 10, sinceLastFamousBigBuySec: 5, recentFamousSellBnb: 0 }, leg: null },
      { cfg: 'defOn', factors: { profitPercent: 20, currentVsLaunchPct: 9, peakProfitPct: 97, chg5Pct: 6.2 }, leg: null },
      { cfg: 'defOn', factors: { profitPercent: 20, currentVsLaunchPct: 23.5, peakProfitPct: 97, chg5Pct: 6.2 }, leg: null },
      { cfg: 'defOn', factors: { profitPercent: 105, sinceLastFamousBigBuySec: 180, recentFamousSellBnb: 0 }, leg: null },
      { cfg: 'defOn', factors: { profitPercent: 105, sinceLastFamousBigBuySec: 180.1, recentFamousSellBnb: 0 }, leg: null },
      { cfg: 'defOn', factors: { profitPercent: 105, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.3999 }, leg: null },
      { cfg: 'defOn', factors: { profitPercent: 105, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.4 }, leg: null },
      { cfg: 'defOn', factors: { profitPercent: 105, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: NaN }, leg: null },
      { cfg: 'defOn', factors: { profitPercent: 50, sinceLastFamousBigBuySec: 10, recentFamousSellBnb: 0 }, leg: null },
      { cfg: 'defOn', factors: { profitPercent: 49.9, sinceLastFamousBigBuySec: 10, recentFamousSellBnb: 0 }, leg: null },
      { cfg: 'defOn', factors: { profitPercent: 105, sinceLastFamousBigBuySec: null, recentFamousSellBnb: 0.64, famousCopyWalletCircPct: 2.5, sinceLastFamousAnyBuySec: 14 }, leg: null },
      { cfg: 'defOn', factors: { profitPercent: 105, sinceLastFamousBigBuySec: null, recentFamousSellBnb: 0, famousCopyWalletCircPct: 2.5, sinceLastFamousAnyBuySec: 180.1 }, leg: null },
      { cfg: 'defOn', factors: { profitPercent: 105, sinceLastSmartBigBuySec: 5, recentSmartSellBnb: 0 }, leg: null },
      { cfg: 'defOn', factors: { profitPercent: 105, machineNetBuy180: 0.5, chg30Pct: -2 }, leg: null },
      { cfg: 'machineOn', factors: { profitPercent: 105, machineNetBuy180: 0.5, chg30Pct: -2 }, leg: null },
      { cfg: 'smartOff', factors: { profitPercent: 105, sinceLastSmartBigBuySec: 5, recentSmartSellBnb: 0 }, leg: null },
      { cfg: 'defOn', factors: { profitPercent: 105, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0 }, leg: 'stallStr' },
      { cfg: 'defOn', factors: { profitPercent: 105, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0 }, leg: 'fallStr' },
      { cfg: 'defOn', factors: { profitPercent: -15, currentVsLaunchPct: 15, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15, sinceLastFamousBigBuySec: 5, recentFamousSellBnb: 0 }, leg: null },
      { cfg: 'defOn', factors: { profitPercent: -15, currentVsLaunchPct: 15, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 12, sinceLastFamousBigBuySec: 5, recentFamousSellBnb: 0 }, leg: null },
      { cfg: 'defOn', factors: { profitPercent: -5, currentVsLaunchPct: 15, boughtByPointType: 'market_maker_rhythm_pit', blockGapLe1Pct64: 75, sinceLastFamousBigBuySec: 5, recentFamousSellBnb: 0 }, leg: null },
      { cfg: 'defOn', factors: { profitPercent: -5, currentVsLaunchPct: 15, boughtByPointType: 'market_maker_rhythm_pit', blockGapLe1Pct64: 74.99, sinceLastFamousBigBuySec: 5, recentFamousSellBnb: 0 }, leg: null },
      { cfg: 'defOn', factors: { profitPercent: -5, currentVsLaunchPct: 15, boughtByPointType: 'market_maker_regular_pit', idleSecSinceLastSubstantialTick: 55, sinceLastFamousBigBuySec: 5, recentFamousSellBnb: 0 }, leg: null },
      { cfg: 'defOn', factors: { profitPercent: -5, currentVsLaunchPct: 15, boughtByPointType: 'market_maker_regular_pit', idleSecSinceLastSubstantialTick: 54.99, sinceLastFamousBigBuySec: 5, recentFamousSellBnb: 0 }, leg: null },
      { cfg: 'defOn', factors: { profitPercent: 30, sinceLastFamousBigBuySec: null, recentFamousSellBnb: 0.05, famousCopyWalletCircPct: 2.5, sinceLastFamousAnyBuySec: 5, sinceEntryFamousNearLaunchBuyBnb: 0.25 }, leg: null },
      { cfg: 'defOn', factors: { profitPercent: 20, currentVsLaunchPct: 20, peakProfitPct: 118, chg5Pct: 3 }, leg: 'stallStr' },
      { cfg: 'defOn', factors: { profitPercent: 105, boughtByPointType: 'market_maker_late_pit', fallLegSecAfterEntry: 20, fallLegDepthPctAfterEntry: 20 }, leg: 'fallAst' },
      { cfg: 'wide', factors: { profitPercent: 105, sinceLastFamousBigBuySec: 250, recentFamousSellBnb: 0.1 }, leg: null },
      { cfg: 'wide', factors: { profitPercent: 105, sinceLastFamousBigBuySec: 250, recentFamousSellBnb: 0.2 }, leg: null },
      { cfg: 'cheap0', factors: { profitPercent: 30, sinceLastFamousBigBuySec: 5, recentFamousSellBnb: 0.01, sinceEntryFamousNearLaunchBuyBnb: 0.25 }, leg: null },
      { cfg: 'disabled', factors: { profitPercent: 105, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.287 }, leg: null },
      { cfg: 'null', factors: { profitPercent: 105, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.287 }, leg: null },
      { cfg: 'famousDefault', factors: { profitPercent: 105, sinceLastFamousBigBuySec: 42, recentFamousSellRnb: 0, recentFamousSellBnb: 0.287 }, leg: null },
    ];
    o(ops, 'sgl.legacyParity', 'parity_curated_frames', { mode: 'frames', frames: curated });
    o(ops, 'sgl.legacyParity', 'parity_grid_201600', { mode: 'grid' });
    o(ops, 'sgl.legacyParity', 'parity_fuzz_400000', { mode: 'fuzz', seed: 20261129, n: 400000 });
    o(ops, 'sgl.decideInvariants', 'parity_decide_invariants_30000', { seed: 1129, n: 30000 });
    fixtures.push(fx('sgl_legacy_parity',
      '旧链对拍：注入旧管辖 policy（pp≥minProfitPct ∨ curVs≥almostLaunchPct → 在场门激活，stall/activity 显式 skip）的 decideSellGateLayer vs judgeFactorSellFilter，blocked+rule 逐位一致；curated 35 帧逐帧结果 + 201,600 核心交叉 + 400,000 种子随机帧（mulberry32 seed=20261129, PARITY_POOLS）+ 30,000 帧随机 policy 不变式 fuzz（digest 可重放）',
      '_test_sell_gate_layer.cjs B1-B4/D1-D3 / spec §4.3 #9', ops,
      'fuzz/grid 输出为 {frames|n,mismatches,blockedCount,rulesSeen,digest}；digest=sha256(逐帧 "blocked:rule:pass:rule" 连接)。PRNG/pools 定义见 harness PARITY_POOLS / mulberry32。'));
  }

  // 13) spike_leg_signature
  {
    const ops = [];
    o(ops, 'sgl.constants', 'spike_constants');
    const strings = [
      'chg5Pct >= 30',
      'chg5Pct>=30',
      'chg5Pct  >=',
      'chg5Pct\t>= 1',
      'chg5Pct\n>= 1',
      'chg5Pct\r>= 1',
      'chg5Pct\v>= 1',
      'chg5Pct\f>= 1',
      'chg5Pct\u00a0>= 1',
      'chg5Pct\u1680>= 1',
      'chg5Pct\u2000>= 1',
      'chg5Pct\u200a>= 1',
      'chg5Pct\u2028>= 1',
      'chg5Pct\u2029>= 1',
      'chg5Pct\u202f>= 1',
      'chg5Pct\u205f>= 1',
      'chg5Pct\u3000>= 1',
      'chg5Pct\ufeff>= 1',
      'chg5Pct\u0085>= 1',
      'chg5Pct\u200b>= 1',
      'xchg5Pct >= 30',
      '_chg5Pct >= 30',
      'é chg5Pct >= 1',
      '中文chg5Pct >= 1',
      '-chg5Pct >= 1',
      '2chg5Pct >= 1',
      'chg5Pct < 30',
      'chg5Pct <= 30',
      'CHG5PCT >= 30',
      'chg5Pct2 >= 30',
      'chg5Pct >= 30 AND profitPercent >= 20',
      '',
      ' profitPercent > 100 ',
    ];
    o(ops, 'sgl.spikeRegex', 'spike_explicit_table', { strings });
    // deterministic pseudo-random fuzz strings (recorded explicitly)
    const rnd = (() => { let a = 424242; return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();
    const pieces = ['chg5Pct', 'chg5Pct ', 'x', 'xchg5Pct', 'é', '中', '_', '2', '-', '>', '=', '>=', ' <', ' ', '\t', '\n', '\u00a0', '\u0085', '\u3000', '\ufeff', '\u200b', 'AND', 'profitPercent'];
    const fuzzStrings = [];
    for (let i = 0; i < 160; i++) {
      const n = 1 + Math.floor(rnd() * 5);
      let s = '';
      for (let k = 0; k < n; k++) s += pieces[Math.floor(rnd() * pieces.length)];
      fuzzStrings.push(s);
    }
    o(ops, 'sgl.spikeRegex', 'spike_fuzz_recorded_strings', { strings: fuzzStrings });
    // integration via judge: spike exemption & non-match
    o(ops, 'sgl.judge', 'spike_judge_exempt_active_nbsp', {
      cfg: FSF_DEF, factors: { marketCap: 20, ...ALL_EV, profitPercent: 105, currentVsLaunchPct: 15, chg5Pct: 35 },
      leg: { id: 'sp', conditionText: 'chg5Pct\u00a0>= 30 AND profitPercent >= 20' },
      policyById: { high_cap: { spikeExempt: 'active' } },
    });
    o(ops, 'sgl.judge', 'spike_judge_nonmatch_chg5_lt', {
      cfg: FSF_DEF, factors: { marketCap: 20, ...ALL_EV, profitPercent: 105, currentVsLaunchPct: 15, chg5Pct: 35 },
      leg: { id: 'sp', conditionText: 'profitPercent > 100 AND chg5Pct < 0 AND chg30Pct < 0' },
      policyById: { high_cap: { spikeExempt: 'active' } },
    });
    o(ops, 'sgl.judge', 'spike_judge_unicode_u0085_nonmatch', {
      cfg: FSF_DEF, factors: { marketCap: 20, ...ALL_EV, profitPercent: 105, currentVsLaunchPct: 15, chg5Pct: 35 },
      leg: { id: 'sp', conditionText: 'chg5Pct\u0085>= 30' },
      policyById: { high_cap: { spikeExempt: 'active' } },
    });
    fixtures.push(fx('spike_leg_signature',
      'QA B7：SPIKE_LEG_SIGNATURE_RE JS ASCII \\b / JS \\s 语义（NBSP/tab/U+3000/U+FEFF 属 \\s；U+0085/U+200B 不属；é/中文非 ASCII word 边界成立；xchg5Pct/_chg5Pct 不匹配）+ 160 条录制随机文本差分 + 门层 spikeExempt 集成',
      'QA B7 / spec §3.4.1 / §4.3 #13', ops));
  }

  return fixtures;
}

// ───────────────────────── 4. sell-side-analysis.json ─────────────────────────

function buildSellSideFixtures() {
  const fixtures = [];
  const TOK = '0x' + '7'.repeat(40);

  // 1) profit_lock
  {
    const ops = [];
    o(ops, 'profitLock.constants', 'pl_constants');
    const PL = H.mods().PL;
    const customTiers = PL.PROFIT_LOCK_MCAP_TIERS.map((t) => (t.minMcap === 27 ? { ...t, drawdownPct: -15 } : t));
    o(ops, 'profitLock.buildCondition', 'pl_build_default', {});
    o(ops, 'profitLock.buildCondition', 'pl_build_custom_tighten_27', { tiers: customTiers });
    o(ops, 'profitLock.buildCondition', 'pl_build_single_tier', { tiers: [PL.PROFIT_LOCK_MCAP_TIERS[0]] });
    o(ops, 'profitLock.buildCondition', 'pl_build_empty_tiers', { tiers: [] });
    const condTexts = [
      PL.buildProfitLockCondition(),
      PL.buildProfitLockCondition().replace(/mcapPeakBnb/g, 'marketCap'),
      PL.PROFIT_LOCK_SELL_LEGS[0].condition,
      PL.PROFIT_LOCK_SELL_LEGS[4].condition,
      "boughtByPointType == 'market_maker_regular_pit' AND blockGapLe1Pct64 < 75 AND ((marketCap >= 8.1 AND marketCap < 13.4 AND drawdownFromHighestSinceLastBuy <= -30) OR marketCap < 8.1 AND drawdownFromHighestSinceLastBuy <= -40)",
      "boughtByPointType == 'late_pit_shakeout_reclaim' AND (drawdownFromHighestSinceLastBuy <= -10 OR realHoldDuration >= 1800)",
      "boughtByPointType == 'steady_trend_climb' AND profitPercent <= -30 AND drawdownFromHighestSinceLastBuy <= -20",
      'drawdownFromHighestSinceLastBuy <= -20',
      'mcapPeakBnb >= 40',
      'marketCap >= 10 AND drawdownFromHighestSinceLastBuy <= -40',
      "boughtByPointType == 'market_maker_regular_pit' AND marketCap >= 10 AND drawdownFromHighestSinceLastBuy <= -40",
      null,
      '',
    ];
    o(ops, 'profitLock.signature', 'pl_signature_matrix', { condTexts });
    // 14×14 grid truth table
    const caps = [null, undefined, 0, 5, 9.99, 10, 14.99, 15, 20, 26.99, 27, 39.99, 40, 60];
    const dds = [null, undefined, 0, -19.99, -20, -24.99, -25, -29.99, -30, -39.99, -40, -44.99, -45, -60];
    const frames = [];
    for (const m of caps) for (const dd of dds) {
      const f = { boughtByPointType: 'market_maker_regular_pit', marketCap: 12.3, drawdownFromHighestSinceLastBuy: dd };
      if (m !== undefined) f.mcapPeakBnb = m; else f.mcapPeakBnb = undefined;
      frames.push(f);
    }
    o(ops, 'profitLock.evalFrames', 'pl_grid_14x14_default', { frames });
    const customFrames = [
      { mcapPeakBnb: 30, drawdownFromHighestSinceLastBuy: -16 },
      { mcapPeakBnb: 30, drawdownFromHighestSinceLastBuy: -17 },
      { mcapPeakBnb: 30, drawdownFromHighestSinceLastBuy: -15 },
      { mcapPeakBnb: 30, drawdownFromHighestSinceLastBuy: -25 },
      { mcapPeakBnb: 40, drawdownFromHighestSinceLastBuy: -20 },
      { mcapPeakBnb: 16.355, drawdownFromHighestSinceLastBuy: -39.197214934806176 },
      { mcapPeakBnb: 16.355, marketCap: 45, drawdownFromHighestSinceLastBuy: -29.9 },
      { mcapPeakBnb: 16.355, marketCap: 45, drawdownFromHighestSinceLastBuy: -30 },
      { mcapPeakBnb: 9.944, marketCap: 45, drawdownFromHighestSinceLastBuy: -39.2 },
      { mcapPeakBnb: 9.944, marketCap: 45, drawdownFromHighestSinceLastBuy: -45 },
      { mcapPeakBnb: NaN, drawdownFromHighestSinceLastBuy: -60 },
      { mcapPeakBnb: 20, drawdownFromHighestSinceLastBuy: NaN },
      { mcapPeakBnb: Infinity, drawdownFromHighestSinceLastBuy: -60 },
    ];
    o(ops, 'profitLock.evalFrames', 'pl_truth_frames_default', { frames: customFrames });
    o(ops, 'profitLock.evalFrames', 'pl_custom_tiers_frames', { tiers: customTiers, frames: customFrames });
    fixtures.push(fx('profit_lock',
      'profit-lock-exit：常量/tiers 5 档完整对象（含 key/label/nameLabel，Low label≠nameLabel）/PROFIT_LOCK_SELL_LEGS 5 腿完整对象与 description 全文/腿名/tierClause/buildProfitLockCondition（默认/定制/单档/空）/新旧与做市·dipBounce 条件签名矩阵/14×14 真值网格 与 案源帧（mcapPeakBnb 分档不受当前 marketCap 影响/缺证据 fail-closed）',
      '_test_profit_lock_exit.cjs A-F / QA B3 / spec §3.6.1', ops));
  }

  // 2) sell_side_exits
  {
    const ops = [];
    const { DB, PF, HP, ESB } = H.mods();
    o(ops, 'sellSide.constants', 'exits_constants');
    const sigTexts = [
      DB.DIP_BOUNCE_EXIT_CONDITION,
      "boughtByPointType == 'late_pit_shakeout_reclaim' AND drawdownFromHighestSinceLastBuy <= -5",
      "drawdownFromHighestSinceLastBuy <= -10 OR realHoldDuration >= 1800",
      null,
      '',
    ];
    o(ops, 'sellSide.signature', 'exit_sig_dipbounce', { kind: 'dipBounce', condTexts: sigTexts });
    const hpTexts = [
      HP.HIGH_PROFIT_NO_BACKING_EXIT_CONDITION,
      'peakProfitPct >= 180 AND tokenAgeSec >= 30 AND famousLifetimeBuyBnb < 0.47',
      'peakProfitPct >= 180 AND famousLifetimeBuyBnb < 0.47',
      'profitPercent <= -30',
      null,
      undefined,
      '',
    ];
    o(ops, 'sellSide.signature', 'exit_sig_highProfit', { kind: 'highProfit', condTexts: hpTexts });
    const pfTexts = [
      PF.PREMISE_FAIL_EXIT_CONDITION,
      'entryPremiseFailed == 1',
      'profitPercent > 10',
      'xentryPremiseFailed == 1',
      null,
      '',
    ];
    o(ops, 'sellSide.signature', 'exit_sig_premiseFail', { kind: 'premiseFail', condTexts: pfTexts });
    const esbTexts = [
      ESB.ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION,
      'entrySmallSellBundleWallets >= 5',
      'secSinceEntrySmallSellBundle <= 30',
      'profitPercent > 1',
      null,
      '',
    ];
    o(ops, 'sellSide.signature', 'exit_sig_smallBundle', { kind: 'smallBundle', condTexts: esbTexts });
    const mmTexts = [
      "boughtByPointType == 'market_maker_regular_pit' AND profitPercent <= -10",
      "boughtByPointType == 'market_maker_rhythm_pit' AND drawdownFromHighestSinceLastBuy <= -5",
      "boughtByPointType == 'market_maker_late_pit' AND profitPercent <= -10",
      "boughtByPointType == 'steady_trend_climb' AND profitPercent <= -10",
      "boughtByPointType != 'market_maker_regular_pit' AND profitPercent <= -10",
      "boughtByPointType == 'market_maker_regular_pit' AND profitPercent >= 10",
      "boughtByPointType == 'market_maker_regular_pit'",
      DB.DIP_BOUNCE_EXIT_CONDITION,
      HP.HIGH_PROFIT_NO_BACKING_EXIT_CONDITION,
      null,
      '',
    ];
    o(ops, 'sellSide.signature', 'exit_sig_mmDownside', { kind: 'mmDownside', condTexts: mmTexts });
    o(ops, 'sellSide.signature', 'exit_sig_mmShapeExemptTypes', {
      kind: 'mmShapeExemptType',
      condTexts: [...H.mods().MM.MM_SHAPE_EXEMPT_BUY_TYPES, 'market_maker_late_pit', 'high_hold_retail', null, undefined],
    });
    o(ops, 'sellSide.signature', 'exit_sig_isMarketMakerType', {
      kind: 'isMarketMakerType',
      condTexts: [...H.mods().MMT.MARKET_MAKER_BUY_TYPES, 'market_maker_low_pit', 'late_pit_shakeout_reclaim', 'steady_trend_climb', null, undefined],
    });
    // dipBounce condition truth table
    const dipFrames = [
      { boughtByPointType: 'late_pit_shakeout_reclaim', drawdownFromHighestSinceLastBuy: -10, realHoldDuration: 0 },
      { boughtByPointType: 'late_pit_shakeout_reclaim', drawdownFromHighestSinceLastBuy: -9.99, realHoldDuration: 0 },
      { boughtByPointType: 'late_pit_shakeout_reclaim', drawdownFromHighestSinceLastBuy: 0, realHoldDuration: 1800 },
      { boughtByPointType: 'late_pit_shakeout_reclaim', drawdownFromHighestSinceLastBuy: 0, realHoldDuration: 1799 },
      { boughtByPointType: 'late_pit_shakeout_reclaim', drawdownFromHighestSinceLastBuy: null, realHoldDuration: 1800 },
      { boughtByPointType: 'late_pit_shakeout_reclaim', drawdownFromHighestSinceLastBuy: null, realHoldDuration: 0 },
      { boughtByPointType: 'market_maker_regular_pit', drawdownFromHighestSinceLastBuy: -20, realHoldDuration: 1800 },
      { boughtByPointType: null, drawdownFromHighestSinceLastBuy: -20, realHoldDuration: 1800 },
      {},
    ];
    o(ops, 'sellSide.evalFrames', 'exit_eval_dipBounce', { condition: DB.DIP_BOUNCE_EXIT_CONDITION, frames: dipFrames });
    // premiseFail condition truth table
    const pfFrames = [
      { entryPremiseFailed: 1 }, { entryPremiseFailed: 0 }, { entryPremiseFailed: 2 },
      { entryPremiseFailed: true }, { entryPremiseFailed: '1' },
      { entryPremiseFailed: null }, { entryPremiseFailed: undefined }, {},
    ];
    o(ops, 'sellSide.evalFrames', 'exit_eval_premiseFail', { condition: PF.PREMISE_FAIL_EXIT_CONDITION, frames: pfFrames });
    // high profit condition truth table
    const hpFrames = [];
    for (const peak of [null, 179.99, 180, 300]) {
      for (const age of [null, 0, 29.99, 30, 60]) {
        for (const fam of [null, 0, 0.469, 0.47, 0.48]) {
          const f = { peakProfitPct: peak, tokenAgeSec: age, famousLifetimeBuyBnb: fam };
          hpFrames.push(f);
        }
      }
    }
    hpFrames.push({}, { peakProfitPct: 200, tokenAgeSec: 60 }, { peakProfitPct: 200, famousLifetimeBuyBnb: 0 }, { tokenAgeSec: 60, famousLifetimeBuyBnb: 0 });
    o(ops, 'sellSide.evalFrames', 'exit_eval_highProfit', { condition: HP.HIGH_PROFIT_NO_BACKING_EXIT_CONDITION, frames: hpFrames });
    // gate-layer consumption: dipBounce exemption (QA B10), entrySmall, highProfit no exemption, premiseFail no exemption, mmShape only famous
    const FAME = { sinceLastFamousBigBuySec: 5, recentFamousSellBnb: 0 };
    const SMART = { sinceLastSmartBigBuySec: 5, recentSmartSellBnb: 0 };
    const MACHINE = { machineNetBuy180: 0.5, chg30Pct: -2 };
    const jsum = (id, cfg, factors, leg, activeById, policyById) => {
      const input = { cfg, factors, leg };
      if (activeById !== undefined) input.activeById = activeById;
      if (policyById !== undefined) input.policyById = policyById;
      o(ops, 'sgl.judgeSummary', id, input);
    };
    const cfgAll = normCfg({ enabled: true });
    jsum('exit_gate_dipBounce_exempt', cfgAll, { marketCap: 20, profitPercent: 105, currentVsLaunchPct: 15, ...FAME, ...SMART, ...MACHINE }, { id: 'dipBounceExit', condition: DB.DIP_BOUNCE_EXIT_CONDITION });
    jsum('exit_gate_entrySmall_exempt', cfgAll, { marketCap: 20, profitPercent: 105, currentVsLaunchPct: 15, ...FAME, ...SMART, ...MACHINE }, { id: 'entrySmallSellBundleExit', condition: ESB.ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION });
    jsum('exit_gate_highProfit_no_exempt', cfgAll, { marketCap: 20, profitPercent: 105, currentVsLaunchPct: 15, ...FAME, ...SMART, ...MACHINE }, { id: 'highProfitNoBackingExit', condition: HP.HIGH_PROFIT_NO_BACKING_EXIT_CONDITION });
    jsum('exit_gate_premiseFail_no_exempt', cfgAll, { marketCap: 20, profitPercent: 105, currentVsLaunchPct: 15, ...FAME, ...SMART, ...MACHINE }, { id: 'premiseFailExit', condition: PF.PREMISE_FAIL_EXIT_CONDITION });
    jsum('exit_gate_mmShape_only_famous_exempt', cfgAll, { marketCap: 20, profitPercent: -5, currentVsLaunchPct: 15, ...FAME, ...SMART, boughtByPointType: 'market_maker_regular_pit', mmShapeBrokenSec: 4 }, { id: 'mmBreakdownExit', condition: "boughtByPointType == 'market_maker_regular_pit' AND profitPercent <= -10" });
    fixtures.push(fx('sell_side_exits',
      'dip-bounce / premise-fail / high-profit-no-backing / entry-small / mm-shape 常量与整腿对象（description 逐字）；签名 helper 正负例（dipBounce 精确子串/mmDownside 排除 != 与无亏损子句/highProfit 三子串/…）；条件求值边界（恰线、null/undefined/0、买类型）；门层消费（dipBounce 四在场门豁免=QA B10 新覆盖、entrySmall 豁免、highProfit/premiseFail 无豁免、mmShape 仅 famous）',
      '_test_high_profit_no_backing_exit.cjs A/B / _test_entry_small_sell_bundle_exit.cjs / _test_mm_shape_monitor.cjs / _test_profit_lock_exit.cjs A6 / QA B10 / spec §3.6', ops));
  }

  // 3) stall_restart
  {
    const ops = [];
    o(ops, 'stallRestart.constants', 'sr_constants');
    const full = (over = {}) => Object.assign({
      burstLastGapSec: 94, stallRestartExitSide: 'BUY', stallRestartExitBnb: 0.1977,
      stallRestartExitToAnchorSec: 0, stallRestartWaveRows: 1, stallRestartEarlyWallets: 17,
      stallRestartVolPreBnb: 2.3, stallRestartHolders: 9, stallRestartBuyers: 15,
      stallRestartRetention: 0.6, athVsLaunchPct: 37.9,
    }, over);
    const e = (id, hasKey, d) => o(ops, 'stallRestart.evaluate', id, hasKey ? { d } : {});
    e('sr_full_hit', true, full());
    e('sr_full_missing_buyers_still_hit', true, full({ stallRestartBuyers: null }));
    e('sr_d_null', true, null);
    e('sr_d_missing', false);
    e('sr_d_undefined', true, undefined);
    e('sr_d_empty_obj', true, {});
    e('sr_d_zero', true, 0);
    e('sr_d_false', true, false);
    e('sr_d_empty_string', true, '');
    e('sr_d_nan', true, NaN);
    e('sr_d_five', true, 5);
    e('sr_d_abc', true, 'abc');
    e('sr_d_true', true, true);
    e('sr_d_infinity', true, Infinity);
    e('sr_d_neg_infinity', true, -Infinity);
    e('sr_d_all_legs_null', true, full({ burstLastGapSec: null, stallRestartExitSide: null, stallRestartExitBnb: null, stallRestartExitToAnchorSec: null, stallRestartWaveRows: null, stallRestartEarlyWallets: null, stallRestartVolPreBnb: null, stallRestartHolders: null, stallRestartBuyers: null, stallRestartRetention: null, athVsLaunchPct: null }));
    const boundaryCases = [
      ['sr_stall_59', full({ burstLastGapSec: 59 })],
      ['sr_stall_60', full({ burstLastGapSec: 60 })],
      ['sr_stall_string_60', full({ burstLastGapSec: '60' })],
      ['sr_exit_sell', full({ stallRestartExitSide: 'SELL' })],
      ['sr_exit_lowercase_buy', full({ stallRestartExitSide: 'buy' })],
      ['sr_exit_bnb_00299', full({ stallRestartExitBnb: 0.0299 })],
      ['sr_exit_bnb_003', full({ stallRestartExitBnb: 0.03 })],
      ['sr_wave_rows_0', full({ stallRestartWaveRows: 0 })],
      ['sr_wave_rows_1_0', full({ stallRestartWaveRows: 1.0 })],
      ['sr_wave_rows_2', full({ stallRestartWaveRows: 2 })],
      ['sr_wave_rows_string_1', full({ stallRestartWaveRows: '1' })],
      ['sr_anchor_0', full({ stallRestartExitToAnchorSec: 0 })],
      ['sr_anchor_2', full({ stallRestartExitToAnchorSec: 2 })],
      ['sr_anchor_2001', full({ stallRestartExitToAnchorSec: 2.001 })],
      ['sr_anchor_neg', full({ stallRestartExitToAnchorSec: -0.001 })],
      ['sr_early_11', full({ stallRestartEarlyWallets: 11 })],
      ['sr_early_12', full({ stallRestartEarlyWallets: 12 })],
      ['sr_holders_5', full({ stallRestartHolders: 5 })],
      ['sr_holders_6', full({ stallRestartHolders: 6 })],
      ['sr_holders_0_buyers_0', full({ stallRestartHolders: 0, stallRestartBuyers: 0, stallRestartRetention: 0 })],
      ['sr_retention_0549', full({ stallRestartRetention: 0.549 })],
      ['sr_retention_055', full({ stallRestartRetention: 0.55 })],
      ['sr_ath_799', full({ athVsLaunchPct: 79.9 })],
      ['sr_ath_80', full({ athVsLaunchPct: 80 })],
      ['sr_ath_null', full({ athVsLaunchPct: null })],
      ['sr_vol_4999', full({ stallRestartVolPreBnb: 4.999 })],
      ['sr_vol_5', full({ stallRestartVolPreBnb: 5 })],
      ['sr_vol_null', full({ stallRestartVolPreBnb: null })],
      ['sr_all_fail_multi', { burstLastGapSec: 10, stallRestartExitSide: 'SELL', stallRestartExitBnb: 0, stallRestartExitToAnchorSec: 5, stallRestartWaveRows: 3, stallRestartEarlyWallets: 1, stallRestartHolders: 1, stallRestartRetention: 0.1, athVsLaunchPct: 100, stallRestartVolPreBnb: 99 }],
      ['sr_nan_keys', full({ burstLastGapSec: NaN, stallRestartExitBnb: NaN, waveRows: undefined })],
      ['sr_infinity_keys', full({ burstLastGapSec: Infinity, stallRestartExitBnb: Infinity, stallRestartRetention: Infinity, athVsLaunchPct: NaN, stallRestartVolPreBnb: -Infinity })],
    ];
    for (const [id, d] of boundaryCases) e(id, true, d);
    fixtures.push(fx('stall_restart',
      'evaluateStallRestart：常量/六腿边界（59/60、0.0299/0.03、2/2.001、11/12、5/6、0.549/0.55、79.9/80、4.999/5）；d=null/undefined/{}/0/false/""/NaN/5/"abc"/true/Infinity（legs 11 键恒在值与 $jsUndefined/$jsNumber 编码；d=0 fail 恰 6 项；其余非命中 9 项顺序）；buyers 只留痕不判',
      '_test_stall_restart.cjs A / QA B8/N6 / spec §3.6.5', ops));
  }

  // 4) pp_top_buyers
  {
    const ops = [];
    o(ops, 'pp.constants', 'pp_constants');
    const W = (s) => '0x' + String(s).repeat(40).slice(0, 40);
    const buyerRows = [
      { trade_type: 'buy', bnb_amount: 0.05, sender_address: null, trader_address: W('1a') },
      { trade_type: 'buy', bnb_amount: 0.05, sender_address: W('2b'), trader_address: W('9z') },
      { trade_type: 'sell', bnb_amount: 5, sender_address: W('3c') },
      { trade_type: 'buy', bnb_amount: 0.06, sender_address: W('2b') },
      { trade_type: 'buy', bnb_amount: 0.04, sender_address: W('2b') },
    ];
    const t = (id, input, jsOnly = false) => {
      const opDef = { op: 'pp.selectTopBuyers', expectId: id, input };
      if (jsOnly) opDef.jsOnly = true;
      ops.push(opDef);
    };
    t('pp_top_a1_sender_fallback_precedence', { rows: buyerRows });
    t('pp_top_aggregate_sort_desc', { rows: [
      { trade_type: 'buy', bnb_amount: 0.05, sender_address: '0xaa' },
      { trade_type: 'buy', bnb_amount: 0.06, sender_address: '0xBB' },
      { trade_type: 'buy', bnb_amount: 0.04, sender_address: '0xAa' },
    ] });
    t('pp_top_dust_aggregated_boundary', { rows: [
      { trade_type: 'buy', bnb_amount: 0.005, sender_address: '0xaa' },
      { trade_type: 'buy', bnb_amount: 0.005, sender_address: '0xaa' },
      { trade_type: 'buy', bnb_amount: 0.005, sender_address: '0xaa' },
      { trade_type: 'buy', bnb_amount: 0.009, sender_address: '0xbb' },
      { trade_type: 'buy', bnb_amount: 0.01, sender_address: '0xcc' },
      { trade_type: 'buy', bnb_amount: 0.0099, sender_address: '0xdd' },
    ] });
    t('pp_top_minBuy_zero_includes_zero_bnb', { rows: [
      { trade_type: 'buy', bnb_amount: 0, sender_address: '0xaa' },
      { trade_type: 'buy', bnb_amount: null, sender_address: '0xbb' },
      { trade_type: 'buy', bnb_amount: '', sender_address: '0xcc' },
      { trade_type: 'buy', bnb_amount: 'bad', sender_address: '0xdd' },
      { trade_type: 'buy', bnb_amount: '0.05', sender_address: '0xee' },
    ], opts: { minBuyBnb: 0 } });
    t('pp_top_minBuy_negative_fallback_default', { rows: [
      { trade_type: 'buy', bnb_amount: 0.005, sender_address: '0xaa' },
      { trade_type: 'buy', bnb_amount: 0.02, sender_address: '0xbb' },
    ], opts: { minBuyBnb: -1 } });
    t('pp_top_sort_tie_preserves_insertion', { rows: [
      { trade_type: 'buy', bnb_amount: 0.1, sender_address: '0xbb' },
      { trade_type: 'buy', bnb_amount: 0.1, sender_address: '0xaa' },
      { trade_type: 'buy', bnb_amount: 0.1, sender_address: '0xcc' },
    ] });
    t('pp_top_toFixed4_rounding', { rows: [
      { trade_type: 'buy', bnb_amount: 0.123456, sender_address: '0xaa' },
      { trade_type: 'buy', bnb_amount: 0.00004, sender_address: '0xbb' },
      { trade_type: 'buy', bnb_amount: 0.99995, sender_address: '0xcc' },
    ] });
    t('pp_top_default_top10_of_15', { rows: Array.from({ length: 15 }, (_, i) => ({ trade_type: 'buy', bnb_amount: 0.05, sender_address: W((i + 10).toString(16)) })) });
    t('pp_top_topN_3', { rows: Array.from({ length: 5 }, (_, i) => ({ trade_type: 'buy', bnb_amount: 0.05 + i * 0.01, sender_address: '0x' + i })), opts: { topN: 3 } });
    t('pp_top_topN_nan_fallback_default', { rows: Array.from({ length: 12 }, (_, i) => ({ trade_type: 'buy', bnb_amount: 0.05, sender_address: '0x' + i })), opts: { topN: NaN } });
    t('pp_top_topN_0_fallback', { rows: Array.from({ length: 12 }, (_, i) => ({ trade_type: 'buy', bnb_amount: 0.05, sender_address: '0x' + i })), opts: { topN: 0 } });
    t('pp_top_topN_neg_fallback', { rows: Array.from({ length: 12 }, (_, i) => ({ trade_type: 'buy', bnb_amount: 0.05, sender_address: '0x' + i })), opts: { topN: -1 } });
    t('pp_top_topN_float_floor_0', { rows: [{ trade_type: 'buy', bnb_amount: 0.05, sender_address: '0xaa' }], opts: { topN: 0.5 } });
    t('pp_top_topN_float_floor_1', { rows: [{ trade_type: 'buy', bnb_amount: 0.05, sender_address: '0xaa' }, { trade_type: 'buy', bnb_amount: 0.05, sender_address: '0xbb' }], opts: { topN: 1.9 } });
    t('pp_top_opts_empty_obj', { rows: [{ trade_type: 'buy', bnb_amount: 0.05, sender_address: '0xaa' }], opts: {} });
    t('pp_top_rows_null', { rows: null });
    t('pp_top_rows_missing', {});
    t('pp_top_rows_undefined_explicit', { rows: undefined });
    t('pp_top_rows_false', { rows: false });
    t('pp_top_rows_zero', { rows: 0 });
    t('pp_top_rows_empty_string', { rows: '' });
    t('pp_top_rows_string_char_iter_jsOnly', { rows: 'abc' }, true);
    t('pp_top_rows_object_throw_jsOnly', { rows: {} }, true);
    t('pp_top_rows_number_throw_jsOnly', { rows: 5 }, true);
    t('pp_top_opts_null_throw', { rows: [], opts: null });
    t('pp_top_rows_bad_elements', { rows: [
      null, false, { trade_type: 'buy', sender_address: null, trader_address: null },
      { trade_type: 'buy', sender_address: '', trader_address: '' },
      { trade_type: 'buy', sender_address: 123, trader_address: null },
      { trade_type: 'buy', sender_address: W('ab') },
      { sender_address: W('cd') },
      { trade_type: 'BUY', sender_address: W('ef') },
    ] });
    t('pp_top_casefold_sender_trader', { rows: [
      { trade_type: 'buy', bnb_amount: 0.05, sender_address: '0xAbCd', trader_address: '0xZZZZ' },
      { trade_type: 'buy', bnb_amount: 0.03, sender_address: null, trader_address: '0xABCD' },
    ] });
    fixtures.push(fx('pp_top_buyers',
      'selectTopBuyers：sender||trader(小写) COALESCE/buy-only/同钱包聚合排序(稳定平手)/尘门聚合后边界/minBuyBnb=0 与负值回落/topN 缺省·NaN·0·负·浮点 floor/rows falsy→[]（null/undefined/false/0/""）/字符串按字符迭代/对象与数字 TypeError（jsOnly）/opts=null TypeError/bnb 字符串·null/toFixed(4)',
      '_test_participant_profile.cjs A1-A5 / QA B5 / spec §3.6.6', ops,
      'jsOnlyExpectIds：pp_top_rows_string_char_iter_jsOnly / pp_top_rows_object_throw_jsOnly / pp_top_rows_number_throw_jsOnly（Value 层 JS 动态类型 quirk；Rust typed 入口不接字符串/对象/数字 tickRows）。'));
  }

  // 5) pp_aggregate
  {
    const ops = [];
    const NOW = 1766000000;
    const W = (s) => '0x' + String(s).repeat(40).slice(0, 40);
    const pRow = (addr, o = {}) => ({
      address: addr, tags: o.tags !== undefined ? o.tags : [], created_at_sec: o.createdAt !== undefined ? o.createdAt : null,
      token_num: o.tok !== undefined ? o.tok : null, realized_profit: o.rp !== undefined ? o.rp : null,
      winrate: o.wr !== undefined ? o.wr : null,
    });
    const a = (id, input, jsOnly = false) => {
      const opDef = { op: 'pp.aggregate', expectId: id, input };
      if (jsOnly) opDef.jsOnly = true;
      ops.push(opDef);
    };
    const top = (prefix, n) => Array.from({ length: n }, (_, i) => ({ wallet: W(prefix + (i + 1)), bnb: 0.1 }));
    // B1 miss
    a('pp_agg_b1_miss_not_in_denominator', {
      topBuyers: [{ wallet: W('1a'), bnb: 0.1 }, { wallet: W('2b'), bnb: 0.09 }],
      profiles: new Map([[W('1a'), pRow(W('1a'), { tok: 300, rp: -50, wr: 0.2 })]]),
      opts: { nowSec: NOW },
    });
    // B2 down median even
    const t4 = [1, 2, 3, 4].map((i) => ({ wallet: W('a' + i), bnb: 0.1 }));
    a('pp_agg_b2_down_median_even', {
      topBuyers: t4,
      profiles: new Map(t4.map((t, i) => [t.wallet, pRow(t.wallet, { tok: [10, 20, 30, 40][i] })])),
    });
    // odd median / single
    a('pp_agg_median_odd', {
      topBuyers: t4.slice(0, 3),
      profiles: new Map(t4.slice(0, 3).map((t, i) => [t.wallet, pRow(t.wallet, { tok: [10, 100, 30][i] })])),
    });
    a('pp_agg_median_single', {
      topBuyers: t4.slice(0, 1),
      profiles: new Map([[t4[0].wallet, pRow(t4[0].wallet, { tok: 42, rp: -0.005, wr: 0.123 })]]),
    });
    // B3 small loser boundaries
    const rps = [0, -2000, -2000.0001, -100, 500];
    const tB3 = rps.map((_, i) => ({ wallet: W('b' + i), bnb: 0.1 }));
    a('pp_agg_b3_small_loser_band', {
      topBuyers: tB3,
      profiles: new Map(tB3.map((t, i) => [t.wallet, pRow(t.wallet, { rp: rps[i] })])),
    });
    // B4 young
    const tB4 = [1, 2, 3].map((i) => ({ wallet: W('c' + i), bnb: 0.1 }));
    a('pp_agg_b4_young', {
      topBuyers: tB4,
      profiles: new Map([
        [W('c1'), pRow(W('c1'), { createdAt: NOW - 10 * 86400 })],
        [W('c2'), pRow(W('c2'), { createdAt: NOW - 40 * 86400 })],
        [W('c3'), pRow(W('c3'), { createdAt: null })],
      ]),
      opts: { nowSec: NOW },
    });
    a('pp_agg_b4_young_missing_now_null', {
      topBuyers: tB4,
      profiles: new Map([
        [W('c1'), pRow(W('c1'), { createdAt: NOW - 10 * 86400 })],
        [W('c2'), pRow(W('c2'), { createdAt: NOW - 40 * 86400 })],
      ]),
    });
    a('pp_agg_young_denominator_zero_negative', {
      topBuyers: [
        { wallet: W('d1'), bnb: 0.1 }, { wallet: W('d2'), bnb: 0.1 },
        { wallet: W('d3'), bnb: 0.1 }, { wallet: W('d4'), bnb: 0.1 },
      ],
      profiles: new Map([
        [W('d1'), pRow(W('d1'), { createdAt: NOW - 30 * 86400 })],
        [W('d2'), pRow(W('d2'), { createdAt: NOW - 30 * 86400 - 1 })],
        [W('d3'), pRow(W('d3'), { createdAt: 0 })],
        [W('d4'), pRow(W('d4'), { createdAt: -100 })],
      ]),
      opts: { nowSec: NOW },
    });
    a('pp_agg_young_nowSec_zero_negative', {
      topBuyers: tB4,
      profiles: new Map([[W('c1'), pRow(W('c1'), { createdAt: 1000 })], [W('c2'), pRow(W('c2'), { createdAt: 0 })]]),
      opts: { nowSec: 0 },
    });
    a('pp_agg_young_nowSec_string_nan_null', {
      topBuyers: tB4,
      profiles: new Map([[W('c1'), pRow(W('c1'), { createdAt: NOW - 1000 })]]),
      opts: { nowSec: NaN },
    });
    a('pp_agg_young_nowSec_string', {
      topBuyers: tB4,
      profiles: new Map([[W('c1'), pRow(W('c1'), { createdAt: NOW - 1000 })]]),
      opts: { nowSec: '1766000000' },
    });
    // B5 bot tags
    const tB5 = [1, 2, 3, 4].map((i) => ({ wallet: W('d' + i), bnb: 0.1 }));
    a('pp_agg_b5_bot_tags', {
      topBuyers: tB5,
      profiles: new Map(tB5.map((t, i) => [t.wallet, pRow(t.wallet, { tags: [['gmgn'], ['gmgn_go'], ['arbitrager'], ['smart_degen', 'kol']][i] })])),
    });
    a('pp_agg_tags_nonarray_and_numeric', {
      topBuyers: tB5.slice(0, 3),
      profiles: new Map([
        [tB5[0].wallet, pRow(tB5[0].wallet, { tags: 'gmgn' })],
        [tB5[1].wallet, pRow(tB5[1].wallet, { tags: [1, null, 'gmgn'] })],
        [tB5[2].wallet, pRow(tB5[2].wallet, { tags: null })],
      ]),
    });
    // B6 med profit immune
    const tB6 = [-100, -200, -300, -5e9].map((_, i) => ({ wallet: W('e' + i), bnb: 0.1 }));
    a('pp_agg_b6_median_realized_immune', {
      topBuyers: tB6,
      profiles: new Map(tB6.map((t, i) => [t.wallet, pRow(t.wallet, { rp: [-100, -200, -300, -5e9][i] })])),
    });
    a('pp_agg_b6_null_rp_excluded', {
      topBuyers: [{ wallet: W('e9'), bnb: 0.1 }, { wallet: W('e8'), bnb: 0.1 }],
      profiles: new Map([[W('e9'), pRow(W('e9'), { rp: null })], [W('e8'), pRow(W('e8'), { rp: -100 })]]),
    });
    // B7 winrate
    const tB7 = [1, 2, 3].map((i) => ({ wallet: W('f' + i), bnb: 0.1 }));
    a('pp_agg_b7_winrate_passthrough', {
      topBuyers: tB7,
      profiles: new Map(tB7.map((t, i) => [t.wallet, pRow(t.wallet, { wr: [0.2, 0.3, 0.45][i] })])),
    });
    // field coercion quirks: '' -> 0, 'x' -> null, null -> null, undefined
    a('pp_agg_field_coercion', {
      topBuyers: [
        { wallet: W('1'), bnb: 0.1 }, { wallet: W('2'), bnb: 0.1 },
        { wallet: W('3'), bnb: 0.1 }, { wallet: W('4'), bnb: 0.1 },
        { wallet: W('5'), bnb: 0.1 },
      ],
      profiles: new Map([
        [W('1'), { address: W('1'), tags: [], created_at_sec: '', token_num: '', realized_profit: '', winrate: '' }],
        [W('2'), { address: W('2'), tags: [], created_at_sec: 'x', token_num: 'x', realized_profit: 'x', winrate: 'x' }],
        [W('3'), { address: W('3'), tags: [], created_at_sec: null, token_num: null, realized_profit: null, winrate: null }],
        [W('4'), { address: W('4') }],
        [W('5'), { address: W('5'), tags: [], created_at_sec: '1766000000', token_num: '5', realized_profit: '-10', winrate: '0.5' }],
      ]),
      opts: { nowSec: NOW },
    });
    // B8 empty input
    a('pp_agg_b8_empty', { topBuyers: [], profiles: new Map(), opts: { nowSec: NOW } });
    a('pp_agg_empty_no_opts', { topBuyers: [], profiles: new Map() });
    // all miss
    a('pp_agg_all_miss', { topBuyers: tB7, profiles: new Map(), opts: { nowSec: NOW } });
    // topBuyers falsy variants
    a('pp_agg_top_null', { topBuyers: null, profiles: new Map(), opts: {} });
    a('pp_agg_top_undefined', { topBuyers: undefined, profiles: new Map() });
    a('pp_agg_top_false', { topBuyers: false, profiles: new Map() });
    a('pp_agg_top_zero', { topBuyers: 0, profiles: new Map() });
    a('pp_agg_top_empty_string', { topBuyers: '', profiles: new Map() });
    a('pp_agg_top_object_throw_jsOnly', { topBuyers: {}, profiles: new Map() }, true);
    a('pp_agg_top_number_throw_jsOnly', { topBuyers: 5, profiles: new Map() }, true);
    a('pp_agg_top_string_char_iter_jsOnly', { topBuyers: 'ab', profiles: new Map() }, true);
    a('pp_agg_opts_null_throw', { topBuyers: [], profiles: new Map(), opts: null });
    a('pp_agg_profiles_missing_throws', { topBuyers: [{ wallet: '0xaa', bnb: 0.1 }] });
    a('pp_agg_rounding_toFixed1', {
      topBuyers: [1, 2, 3, 4, 5, 6, 7].map((i) => ({ wallet: W('r' + i), bnb: 0.1 })),
      profiles: new Map([
        [W('r1'), pRow(W('r1'), { rp: -1, tags: ['gmgn'] })],
        [W('r2'), pRow(W('r2'), { rp: -1 })],
        [W('r3'), pRow(W('r3'), { rp: 1 })],
        [W('r4'), pRow(W('r4'), { rp: 1 })],
        [W('r5'), pRow(W('r5'), { rp: 1 })],
        [W('r6'), pRow(W('r6'), { rp: 1 })],
        [W('r7'), pRow(W('r7'), { rp: 1 })],
      ]),
    }),
    // selected vs profiled counts: duplicate wallets? topBuyers array length vs hit
    a('pp_agg_selected_counts_array_len', {
      topBuyers: [{ wallet: W('dup'), bnb: 0.1 }, { wallet: W('dup'), bnb: 0.2 }, { wallet: W('miss'), bnb: 0.3 }],
      profiles: new Map([[W('dup'), pRow(W('dup'), { tok: 1 })]]),
    });
    fixtures.push(fx('pp_aggregate',
      'aggregateParticipantProfile：miss 不进分母/下中位（偶数取 n/2-1）/小亏带 (-2000,0] 边界/youngPct 分子 createdAtSec>0 而分母只排 null 的细节/nowSec null·0·负·NaN·字符串/bot 标签/中位数免疫 -5e9/null 字段不冒充 0/字符串数字 coerc（空串→0、"x"→null）/空输入与 falsy topBuyers TypeError（jsOnly）/opts=null TypeError/profiles 缺失 throw/百分比 toFixed(1)',
      '_test_participant_profile.cjs B1-B8 / QA B4/B6/B8 / spec §3.6.6', ops,
      'jsOnlyExpectIds：pp_agg_top_object_throw_jsOnly / pp_agg_top_number_throw_jsOnly / pp_agg_top_string_char_iter_jsOnly（Value 层 JS iterable quirk）。'));
  }

  return fixtures;
}

// ───────────────────────── 元数据与写盘 ─────────────────────────

const DOMAIN_DEFS = [
  {
    domain: 'tpa_conviction',
    relFile: 'tpa-conviction.json',
    module: 'richer-analysis::tpa_sell::tpa_conviction',
    jsModules: [
      'src/market-analysis/tpa-conviction.js',
    ],
    build: buildConvictionFixtures,
  },
  {
    domain: 'tpa_gate',
    relFile: 'tpa-gate.json',
    module: 'richer-analysis::tpa_sell::tpa_gate',
    jsModules: [
      'src/market-analysis/tpa-gate.js',
      'src/market-analysis/tpa-conviction.js',
      'src/services/wallet-scorer.js',
      'src/services/wallet-profile-builder.js',
      'src/trading-engine/core/AbstractTradingEngine.js',
      'src/trading-engine/entities/TradeSignal.js',
      'src/trading-engine/core/factor-sell-filter.js',
      'src/trading-engine/core/sell-gate-layer.js',
      'src/market-analysis/sell-point-type-router.js',
      'src/market-analysis/mm-shape-monitor.js',
      'src/market-analysis/entry-small-sell-bundle-exit.js',
      'src/market-analysis/profit-lock-exit.js',
      'src/market-analysis/dip-bounce-exit.js',
      'src/trading-engine/core/stall-sell-leg.js',
      'src/market-analysis/market-maker-types.js',
      'src/services/FourMemeFactorAggregator.js',
      'src/trading-engine/core/gate-layer.js',
    ],
    build: buildGateFixtures,
  },
  {
    domain: 'sell_gate_layer',
    relFile: 'sell-gate-layer.json',
    module: 'richer-analysis::tpa_sell::sell_gate_layer',
    jsModules: [
      'src/trading-engine/core/factor-sell-filter.js',
      'src/trading-engine/core/sell-gate-layer.js',
      'src/market-analysis/sell-point-type-router.js',
      'src/market-analysis/market-maker-types.js',
      'src/trading-engine/core/stall-sell-leg.js',
      'src/trading-engine/core/entry-premise.js',
      'src/market-analysis/profit-lock-exit.js',
      'src/market-analysis/dip-bounce-exit.js',
      'src/market-analysis/entry-small-sell-bundle-exit.js',
      'src/market-analysis/mm-shape-monitor.js',
      'src/strategies/ConditionEvaluator.js',
      'src/trading-engine/core/AbstractTradingEngine.js',
      'src/trading-engine/entities/TradeSignal.js',
    ],
    build: buildSellGateFixtures,
  },
  {
    domain: 'sell_side_analysis',
    relFile: 'sell-side-analysis.json',
    module: 'richer-analysis::tpa_sell::sell_side_analysis',
    jsModules: [
      'src/market-analysis/profit-lock-exit.js',
      'src/market-analysis/dip-bounce-exit.js',
      'src/market-analysis/premise-fail-exit.js',
      'src/market-analysis/high-profit-no-backing-exit.js',
      'src/market-analysis/stall-restart.js',
      'src/market-analysis/participant-profile.js',
      'src/market-analysis/act-stage.js',
      'src/trading-engine/core/entry-premise.js',
      'src/trading-engine/core/stall-sell-leg.js',
      'src/market-analysis/sell-point-type-router.js',
      'src/market-analysis/market-maker-types.js',
      'src/market-analysis/entry-small-sell-bundle-exit.js',
      'src/market-analysis/mm-shape-monitor.js',
      'src/trading-engine/core/factor-sell-filter.js',
      'src/trading-engine/core/sell-gate-layer.js',
      'src/strategies/ConditionEvaluator.js',
    ],
    build: buildSellSideFixtures,
  },
];

function sourceShaMap(files) {
  const out = {};
  for (const rel of files) out[rel] = sha256Hex(fs.readFileSync(path.join(ROOT, rel)));
  return out;
}

function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = canonical(v[k]);
    return out;
  }
  return v;
}

async function materializeDomain(def) {
  const rawFixtures = def.build();
  const fixtures = [];
  const fileExpectIds = [];
  const fileJsOnly = [];
  for (const f of rawFixtures) {
    if (!f.id) throw new Error(`${def.domain}: fixture 缺 id`);
    const expectIds = [];
    const seen = new Set();
    const opsOut = [];
    const expect = {};
    for (const opDef of f.ops) {
      if (!opDef.expectId) throw new Error(`${f.id}: op 缺 expectId`);
      if (seen.has(opDef.expectId)) throw new Error(`${f.id}: expectId 重复 ${opDef.expectId}`);
      seen.add(opDef.expectId);
      expectIds.push(opDef.expectId);
      const inputEnc = encode(opDef.input === undefined ? {} : opDef.input);
      validateEncoded(inputEnc);
      let expectedEnc;
      try {
        const got = await H.executeOp(opDef.op, opDef.input === undefined ? {} : opDef.input);
        expectedEnc = encode(got);
        validateEncoded(expectedEnc);
      } catch (e) {
        const err = e instanceof Error ? e : new Error(String(e));
        expectedEnc = encode(err);
        validateEncoded(expectedEnc);
      }
      const opEntry = { op: opDef.op, expectId: opDef.expectId, input: inputEnc };
      if (opDef.jsOnly === true) opEntry.jsOnly = true;
      opsOut.push(opEntry);
      expect[opDef.expectId] = expectedEnc;
      if (opDef.jsOnly === true) {
        if (fileJsOnly.includes(opDef.expectId)) throw new Error(`${f.id}: jsOnlyExpectIds 重复 ${opDef.expectId}`);
        fileJsOnly.push(opDef.expectId);
      }
    }
    for (const eid of fileExpectIds) {
      if (seen.has(eid)) throw new Error(`${def.domain}: expectId 跨 fixture 重复 ${eid}`);
    }
    for (const eid of expectIds) fileExpectIds.push(eid);
    const outFixture = {
      id: f.id,
      description: f.description,
      sourceTest: f.sourceTest || null,
      notes: f.notes || null,
      ops: opsOut,
      expect,
    };
    fixtures.push(outFixture);
  }
  const shaMap = sourceShaMap(def.jsModules);
  const doc = {
    schemaVersion: 1,
    file: def.relFile,
    module: def.module,
    jsModule: def.jsModules,
    baselineCommit: BASELINE_COMMIT,
    nodeVersion: NODE_VERSION,
    generatedBy: GENERATED_BY,
    spec: SPEC_REL,
    specSha256: SPEC_SHA256,
    sourceSha256: shaMap,
    clock: { tz: 'UTC', frozenNowMs: H.FROZEN_NOW_MS, note: '所有 service 路径显式注入固定/序列 Clock（见各 fixture op input.clock）；禁止真墙钟' },
    tolerance: { nonFloat: 'exact', floatAbs: 1e-9, floatRel: 1e-9, note: '非浮点/整数/布尔/字符串/数组序严格；浮点 abs/rel ≤1e-9；缺失 ≠ null ≠ undefined；$jsNumber 区分 NaN/±Infinity/-0' },
    encoding: 'scripts/rust-parity/core-fixture-codec.cjs',
    expectIds: fileExpectIds,
    jsOnlyExpectIds: fileJsOnly,
    fixtures,
  };
  return { def, doc };
}

const ORACLE_FIXTURE_FILE = 'tpa-active-oracle.json';

/**
 * M2 TPA-active JS oracle fixture (recorded by record-m2-tpa-active-oracle.cjs)
 * shares this directory but uses a `cases` schema. When present in `outDir`,
 * register it in index.json (5th file) so re-running this recorder keeps the
 * directory index complete. Missing in temp `--out` regen dirs without a copy
 * is tolerated.
 */
function readOracleIndexEntry(outDir) {
  const abs = path.join(outDir, ORACLE_FIXTURE_FILE);
  if (!fs.existsSync(abs)) return null;
  const buf = fs.readFileSync(abs);
  const doc = JSON.parse(buf.toString('utf8'));
  if (!Array.isArray(doc.cases)) throw new Error(`${ORACLE_FIXTURE_FILE}: 缺 cases 数组`);
  const ids = doc.cases.map((c) => {
    if (!c || typeof c.id !== 'string' || !c.id) throw new Error(`${ORACLE_FIXTURE_FILE}: case 缺 id`);
    return c.id;
  });
  if (new Set(ids).size !== ids.length) throw new Error(`${ORACLE_FIXTURE_FILE}: case id 重复`);
  return {
    domain: 'tpa_active_oracle',
    file: ORACLE_FIXTURE_FILE,
    bytes: buf.length,
    sha256: sha256Hex(buf),
    fixtureCount: doc.cases.length,
    fixtureIds: ids,
    opCount: doc.cases.length,
    expectCount: doc.cases.length,
    expectIds: ids,
    jsOnlyExpectIds: [],
  };
}

async function buildIndex(metas, extraEntries = []) {
  const files = [];
  const allModules = new Set();
  let totalFixtures = 0; let totalOps = 0; let totalBytes = 0; const totalJsOnly = [];
  for (const m of metas) {
    const text = JSON.stringify(m.doc, null, 2) + '\n';
    const bytes = Buffer.byteLength(text, 'utf8');
    const sha = sha256Hex(text);
    const fixtureCount = m.doc.fixtures.length;
    const opCount = m.doc.fixtures.reduce((s, f) => s + f.ops.length, 0);
    totalFixtures += fixtureCount;
    totalOps += opCount;
    totalBytes += bytes;
    for (const e of m.doc.jsOnlyExpectIds) totalJsOnly.push({ file: m.def.relFile, expectId: e });
    for (const rel of m.def.jsModules) allModules.add(rel);
    files.push({
      domain: m.def.domain,
      file: m.def.relFile,
      bytes,
      sha256: sha,
      fixtureCount,
      fixtureIds: m.doc.fixtures.map((f) => f.id),
      opCount,
      expectCount: m.doc.expectIds.length,
      expectIds: m.doc.expectIds,
      jsOnlyExpectIds: m.doc.jsOnlyExpectIds,
    });
  }
  for (const entry of extraEntries) {
    if (!entry) continue;
    totalFixtures += entry.fixtureCount;
    totalOps += entry.opCount;
    totalBytes += entry.bytes;
    files.push(entry);
  }
  return {
    schemaVersion: 1,
    generatedBy: GENERATED_BY,
    baselineCommit: BASELINE_COMMIT,
    nodeVersion: NODE_VERSION,
    spec: SPEC_REL,
    specSha256: SPEC_SHA256,
    sourceSha256: sourceShaMap([...allModules].sort()),
    clock: { tz: 'UTC', frozenNowMs: H.FROZEN_NOW_MS, note: '各 service op 通过 input.clock 注入 fixed/seq 时钟；禁止真墙钟' },
    encoding: {
      codec: 'scripts/rust-parity/core-fixture-codec.cjs',
      conventions: 'NaN/±Infinity/-0→$jsNumber; undefined→$jsUndefined; Set→$jsSet; Map→$jsMap; Error→$jsThrow; 缺失键不出现（缺失≠null≠undefined）',
    },
    rustHarness: {
      jsOracle: 'scripts/rust-parity/m3-tpa-sell-harness.cjs',
      recorder: GENERATED_BY,
      fixtureSchema: '每文件: {schemaVersion,file,module,jsModule[],baselineCommit,nodeVersion,generatedBy,spec,specSha256,sourceSha256,clock,tolerance,encoding,expectIds[],jsOnlyExpectIds[],fixtures[{id,description,sourceTest,notes,ops[{op,expectId,input(encoded),jsOnly?}],expect{expectId:encoded}}]}',
      replay: '解码 op.input → 执行同名 op（JS oracle 语义见 ops 目录）→ 编码结果与 expect[expectId] 逐位比较（$jsThrow 表示抛出同名/同 message 异常；jsOnlyExpectIds 对应 op 由 Rust typed harness 跳过，Value 层入口可选）。',
      types: {
        Tick: '{token_address,trade_type,trader_address,sender_address,bnb_amount,token_amount,price_usd,price_bnb,block_time,timestamp?,block_number,tx_hash,log_index,...}',
        Factors: 'FA 因子表对象（缺键=undefined）',
        Leg: '{id,name?,condition:Ast|string,conditionText?:string,sellKind?:"detection"|null,passGate?:string|null}',
        Cfg: 'normalizeFactorSellFilterConfig().normalized 结构（缺段守卫见各 op）',
        Policy: 'sellPointType.policy 或实验覆盖（对象维度 stallQuietHold/activityHold 可为 skip|对象；spikeExempt 可 active）',
        ExemptValue: 'null | false | string（recovery_hold 行三态）',
        ClassifiedSellPointType: '{type,label,policy,version,snapshot,note}|null',
        ClockSpec: '{mode:"fixed",value:ms} | {mode:"seq",values:[ms...]}（逐次 Date.now() 取下一值，耗尽后重复末值）',
        DbSpec: '{tables:{wss_price_ticks?:{rows?:[],generate?:{kind:"descStream",...}},token_profiles?:{rows?:[]}},errors?:[{queryIndex?,table?,method?,message}]}',
      },
      ops: H.OP_CATALOG,
      comparison: {
        nonFloat: 'exact',
        floatTolerance: { abs: 1e-9, rel: 1e-9 },
        missingVsNull: '严格区分（缺失键不出现 vs null vs $jsUndefined）',
        order: '数组顺序敏感；对象键序无关（除显式 keys 字段如 sgl.activation.keys/pl tierKeys/legKeys）',
        jsThrow: 'expect 为 {$jsThrow:{name,message}} 时 Rust 返回 Err(name,message) 逐字一致',
        jsOnly: 'jsOnlyExpectIds 对应 op 在 Rust typed harness 跳过；仍保留在 fixture 供 Value 层或未来启用',
      },
    },
    files,
    stats: {
      totalFixtures,
      totalOps,
      totalExpectIds: totalOps,
      totalJsOnly: totalJsOnly.length,
      totalBytes,
      jsOnly: totalJsOnly,
    },
    gaps: [
      'O-2：wallet-profile-builder.js / wallet-scorer.js 无权威 spec；tpa_gate_evaluate 用 _walletProfileCache 输入注入（不调 builder），但 score/ratio/zhuang* 字段由真实 wallet-scorer 计算（基线 JS oracle 已录）；Rust A3 完整对拍待 O-2 落地；tpa_gate_align 的 builder 为桩，仅锁 TPA 侧对齐逻辑。',
      'O-3：walletScore:null 的 fail 路径已录（reason: "Cannot read properties of null (reading \'strategy\')"）；Rust 是否复刻或修正待 Lead/用户裁定。',
      'O-4：machineHold.minNetBuyBnb<0 被接受 quirk 已录（fsf_normalize/fsf_judge）。',
      'O-5：durationMs 在固定 Clock 下为 0；未录真实耗时非零值（注入 Clock 逐位确定）；asOfMs 回落时钟已录；clock_seq 场景记录 Date.now 调用序列。',
      'O-6：recovery.exempt false|null|string 三态已录（sgl_arms / sgl_decide rows）。',
      'O-7：evaluateConvictionGate 非有限阈值 quirk 已录。',
      'O-8：legacy score/ratio 比较未覆盖字符串数字强制转换（仅 number/null/NaN/Infinity 与 gmgnExempt 变体；Value 层如需可扩展）。',
      'O-12：tpa-gate 模块级 _logger 共享未作为输出；只录注入 logger 的日志文本。',
      'O-13：_initFactorSellFilter({enabled:false}) TypeError 已录（sf_evaluate_early engine_init_enabled_false_TYPEERROR_O13）。',
      'tpa_gate_db：null supabase client 分支（源码 `if (!supabase) throw`）未在 fixture 触发（harness DB 步骤恒注入假 client）；其余 DB 契约已录。',
      'participant-profile 无独立 trim 导出；topN/尘门裁剪通过 selectTopBuyers 覆盖；trimWalletTicksBuffer 在 tpa_gate_index 覆盖。',
      'sell-gate-layer 引擎行为段（两引擎 _evaluateSellPath/_reconfirmAndSell/冷却/落库调度）属 M5，由 M5 对拍闭环；本 fixtures 仅锁 M3 纯函数与包装层接口（_factorSellFilterEvaluate/_persistFactorSellFilterSignal/_initFactorSellFilter）。',
    ],
  };
}

function leakCheck(text) {
  const bad = [];
  const needles = [ROOT, ROOT.replace(/\\/g, '/'), '/Users/', 'file://'];
  for (const n of needles) {
    if (n && text.includes(n)) bad.push(n);
  }
  if (/\/private\/var\/|\/tmp\//.test(text)) bad.push('tmp-path');
  return bad;
}

async function main() {
  const args = process.argv.slice(2);
  const opts = { out: DEFAULT_OUT, selfCheck: false, only: null };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--out') opts.out = path.resolve(args[++i]);
    else if (a === '--self-check') opts.selfCheck = true;
    else if (a === '--only') opts.only = args[++i];
    else if (a === '--help' || a === '-h') {
      console.log('用法: node scripts/rust-parity/record-m3-tpa-sell-fixtures.cjs [--out <dir>] [--self-check] [--only <domain>]');
      return;
    } else throw new Error(`未知参数 ${a}`);
  }
  const defs = DOMAIN_DEFS.filter((d) => !opts.only || d.domain === opts.only || d.relFile === opts.only);
  if (!defs.length) throw new Error(`未知 domain ${opts.only}（可用：${DOMAIN_DEFS.map((d) => d.domain).join(',')}）`);

  fs.mkdirSync(opts.out, { recursive: true });
  const metas = [];
  const written = [];
  for (const def of defs) {
    const meta = await materializeDomain(def);
    metas.push(meta);
    const text = JSON.stringify(meta.doc, null, 2) + '\n';
    const leaks = leakCheck(text);
    if (leaks.length) throw new Error(`${def.relFile}: 检测到路径泄漏 ${leaks.join(',')}`);
    const abs = path.join(opts.out, def.relFile);
    fs.writeFileSync(abs, text, 'utf8');
    const bytes = Buffer.byteLength(text, 'utf8');
    const sha = sha256Hex(text);
    written.push({ def, doc: meta.doc, abs, bytes, sha });
    const fixtureCount = meta.doc.fixtures.length;
    const opCount = meta.doc.fixtures.reduce((s, f) => s + f.ops.length, 0);
    console.log(`  [${def.domain}] ${def.relFile}: ${fixtureCount} fixtures / ${opCount} ops / ${meta.doc.jsOnlyExpectIds.length} jsOnly / ${bytes} bytes / sha256=${sha.slice(0, 16)}…`);
    for (const f of meta.doc.fixtures) console.log(`      - ${f.id} (${f.ops.length} ops)`);
  }
  if (!opts.only) {
    const oracleEntry = readOracleIndexEntry(opts.out);
    const index = await buildIndex(metas, oracleEntry ? [oracleEntry] : []);
    const indexText = JSON.stringify(index, null, 2) + '\n';
    const leaks = leakCheck(indexText);
    if (leaks.length) throw new Error(`index.json: 检测到路径泄漏 ${leaks.join(',')}`);
    fs.writeFileSync(path.join(opts.out, 'index.json'), indexText, 'utf8');
    console.log(`  [index] index.json 已写（fixtures=${index.stats.totalFixtures} ops=${index.stats.totalOps} jsOnly=${index.stats.totalJsOnly} bytes=${index.stats.totalBytes}）`);
  }

  if (opts.selfCheck) {
    console.log('自检：重放 + expectIds/元数据 + 字节确定性 + 路径泄漏 …');
    let bad = 0;
    const totalExpect = metas.reduce((s, m) => s + m.doc.expectIds.length, 0);
    for (const w of written) {
      const diskText = fs.readFileSync(w.abs, 'utf8');
      const disk = JSON.parse(diskText);
      // 1) metadata / expectIds
      const flat = [];
      for (const f of disk.fixtures) for (const opDef of f.ops) flat.push(opDef.expectId);
      const setDeclared = new Set(disk.expectIds);
      if (setDeclared.size !== disk.expectIds.length) { bad++; console.error(`  ✗ ${w.def.relFile}: expectIds 重复`); }
      for (const id of flat) if (!setDeclared.has(id)) { bad++; console.error(`  ✗ ${w.def.relFile}: expectIds 缺 ${id}`); }
      for (const id of disk.expectIds) if (!flat.includes(id)) { bad++; console.error(`  ✗ ${w.def.relFile}: expectIds 多出 ${id}`); }
      const jsOnlySet = new Set(disk.jsOnlyExpectIds);
      for (const id of jsOnlySet) if (!flat.includes(id)) { bad++; console.error(`  ✗ ${w.def.relFile}: jsOnlyExpectIds 含未声明 ${id}`); }
      // actual op jsOnly flags subset
      const flagged = [];
      for (const f of disk.fixtures) for (const opDef of f.ops) if (opDef.jsOnly === true) flagged.push(opDef.expectId);
      const sameJsOnly = flagged.length === disk.jsOnlyExpectIds.length && flagged.every((x) => jsOnlySet.has(x));
      if (!sameJsOnly) { bad++; console.error(`  ✗ ${w.def.relFile}: op.jsOnly 与 jsOnlyExpectIds 不一致`); }
      if (disk.baselineCommit !== BASELINE_COMMIT) { bad++; console.error(`  ✗ ${w.def.relFile}: baselineCommit 不符`); }
      if (disk.specSha256 !== SPEC_SHA256) { bad++; console.error(`  ✗ ${w.def.relFile}: specSha256 不符`); }
      for (const [rel, sha] of Object.entries(disk.sourceSha256)) {
        const real = sha256Hex(fs.readFileSync(path.join(ROOT, rel)));
        if (real !== sha) { bad++; console.error(`  ✗ ${w.def.relFile}: sourceSha256 漂移 ${rel}`); }
      }
      const leaks = leakCheck(diskText);
      if (leaks.length) { bad++; console.error(`  ✗ ${w.def.relFile}: 路径泄漏 ${leaks.join(',')}`); }
      // 2) replay every fixture
      for (const f of disk.fixtures) {
        const r = await H.replayFixture(f);
        if (!r.same) {
          bad += r.bad;
          console.error(`  ✗ 重放不一致 ${f.id}: ${JSON.stringify(r.diffs).slice(0, 800)}`);
        } else {
          console.log(`  ✓ 重放一致 ${w.def.relFile} :: ${f.id} (${r.total} ops)`);
        }
      }
      // 3) determinism: regenerate and compare bytes
      const regen = await materializeDomain(w.def);
      const regenText = JSON.stringify(regen.doc, null, 2) + '\n';
      if (regenText !== diskText) {
        bad++;
        console.error(`  ✗ 字节不一致 ${w.def.relFile}`);
      } else {
        console.log(`  ✓ 字节不变 ${w.def.relFile} sha256=${sha256Hex(regenText).slice(0, 16)}…`);
      }
    }
    if (bad > 0) { console.error(`自检失败：${bad} 项`); process.exit(1); }
    console.log(`自检通过：${totalExpect} expectIds 全部重放一致 + 字节不变 + 无路径泄漏`);
  }
}

if (require.main === module) {
  main().catch((e) => { console.error('录制失败:', e); process.exit(1); });
}

module.exports = {
  buildConvictionFixtures,
  buildGateFixtures,
  buildSellGateFixtures,
  buildSellSideFixtures,
  DOMAIN_DEFS,
};
