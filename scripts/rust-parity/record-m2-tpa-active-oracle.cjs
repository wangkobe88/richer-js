#!/usr/bin/env node
'use strict';
/**
 * M2 TPA-active E2E JS oracle recorder (conviction-v1 / TPA gate / walletHistory).
 * Zero DB / zero network / frozen clock. Expected values come from real JS modules:
 *   src/market-analysis/tpa-conviction.js + src/market-analysis/tpa-gate.js
 * Output: rust/fixtures/analysis/tpa-sell/tpa-active-oracle.json (schema v1).
 * Usage: node scripts/rust-parity/record-m2-tpa-active-oracle.cjs
 */
process.env.TZ = 'UTC';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..', '..');
const { encode, sha256 } = require('./core-fixture-codec.cjs');
const C = require(path.join(ROOT, 'src/market-analysis/tpa-conviction.js'));
const T = require(path.join(ROOT, 'src/market-analysis/tpa-gate.js'));

const GENERATED_BY = 'scripts/rust-parity/record-m2-tpa-active-oracle.cjs';
const BASELINE_COMMIT = '093732b3';
const SPEC_REL = 'docs/rust-migration/specs/richer-analysis/tpa-sell-gate.md';
const SOURCE_FILES = [
  'src/market-analysis/tpa-conviction.js',
  'src/market-analysis/tpa-gate.js',
];

function sha256File(rel) {
  return crypto
    .createHash('sha256')
    .update(fs.readFileSync(path.join(ROOT, rel)))
    .digest('hex');
}

const T0 = 1700000000000;
const ASOF = T0 + 26500;
const A = '0xaaaa111111111111111111111111111111111111';
const B = '0xbbbb222222222222222222222222222222222222';
const CC = '0xcccc333333333333333333333333333333333333';
const D = '0xdddd444444444444444444444444444444444444';
const E = '0xeeee555555555555555555555555555555555555';
const H = '0xhist';

function tick(w, side, bnb, tok, ts, extra = {}) {
  return Object.assign({
    token_address: '0xtok', trade_type: side, sender_address: w, trader_address: '0xtrader',
    bnb_amount: bnb, token_amount: tok, timestamp: ts, price_usd: 1, price_bnb: 0.0005,
    block_time: new Date(ts).toISOString(), price_outlier: false,
  }, extra);
}

const CASES = [];
function add(id, kind, input, expect) {
  CASES.push({ id, kind, input: encode(input), expect: encode(expect) });
}
function addThrow(id, kind, input, message) {
  CASES.push({ id, kind, input: encode(input), expectThrow: message });
}

// ── E2E hit scenario (same ticks/net as prod_engine_tpa_active_hit_e2e) ──
const hitTicks = [
  tick(A, 'buy', 0.5, 1000, T0 + 2000),
  tick(A, 'sell', 0.2, 250, T0 + 3000),
  tick(B, 'buy', 0.3, 600, T0 + 4000),
  tick(CC, 'buy', 0.2, 400, T0 + 5000),
  tick(D, 'buy', 0.001, 10, T0 + 25000),
];
const hitNet = new Map([[A, 750], [B, 600], [CC, 400], [D, 10]]);
const hitInput = { tokenTicks: hitTicks, netTokens: hitNet, asOfMs: ASOF };
const hitConv = C.computeConviction(hitInput);
add('e2e_hit_conviction', 'conviction', hitInput, hitConv);
add('e2e_hit_gate', 'convictionGate', { conviction: hitConv, lines: C.DEFAULT_CONVICTION_LINES }, C.evaluateConvictionGate(hitConv));
const hitTpaInput = {
  lines: T.DEFAULT_LINES, score: 1.17, ratio: null, ratioInfinite: true,
  zhuang: {
    zhuangScore: null, retailScore: null, newWalletScore: 1.17, neutralScore: null,
    minZR: null, gapZR: null, zhuangPct: 0, newWalletPct: 100, retailPct: 0, neutralPct: 0,
    holderCount: 4,
  },
  walletHoldingPct: 0.18, gmgnUserPct: null, gmgnExempt: false, holdersAnalyzed: 4,
  topHoldersSummary: [], durationMs: 0, asOfMs: ASOF,
  conviction: hitConv, convictionLines: C.DEFAULT_CONVICTION_LINES, convictionEnabled: true,
  walletHistory: { available: true, score: 0, top3Score: 0, holdersWithHistory: 0 },
};
const hitTpa = T.evaluateTpaGate(hitTpaInput);
add('e2e_hit_tpa_evaluate', 'tpaEvaluate', hitTpaInput, hitTpa);
add('e2e_hit_tpa_row', 'tpaRow', { activation: 'active', tpa: hitTpa }, T.buildTpaGateRow('active', hitTpa));
add('e2e_hit_tpa_snapshot', 'tpaSnapshot', { tpa: hitTpa }, T.buildTpaFactorsSnapshot(hitTpa));

// ── E2E pass scenario ──
const passTicks = [
  tick(A, 'buy', 0.8, 1000, T0 + 2000),
  tick(B, 'buy', 0.7, 600, T0 + 3000),
  tick(CC, 'buy', 0.5, 400, T0 + 4000),
  tick(D, 'buy', 0.01, 10, T0 + 25000),
];
const passNet = new Map([[A, 1000], [B, 600], [CC, 400], [D, 10]]);
const passInput = { tokenTicks: passTicks, netTokens: passNet, asOfMs: ASOF };
const passConv = C.computeConviction(passInput);
add('e2e_pass_conviction', 'conviction', passInput, passConv);
add('e2e_pass_gate', 'convictionGate', { conviction: passConv, lines: C.DEFAULT_CONVICTION_LINES }, C.evaluateConvictionGate(passConv));

// ── Hit order / boundaries / missing / NaN ──
const lineObj = { ...C.DEFAULT_CONVICTION_LINES };
const convBase = () => ({ available: true, zhuang: { top1HoldFrac: 1 }, retail: { willingness: 90 }, zhuangStrength: 90, retailWillingness: 90, convictionScore: 90 });
const gateCases = [
  ['gate_dumped_below', { ...convBase(), zhuang: { top1HoldFrac: 0.799999 } }],
  ['gate_dumped_exact_08', { ...convBase(), zhuang: { top1HoldFrac: 0.8 } }],
  ['gate_order_all_four_hit', { available: true, zhuang: { top1HoldFrac: 0.1 }, retail: { willingness: 1 }, zhuangStrength: 1, convictionScore: 1 }],
  ['gate_order_dumped_beats_weak', { available: true, zhuang: { top1HoldFrac: 0.1 }, retail: { willingness: 1 }, zhuangStrength: 1, convictionScore: 1 }],
  ['gate_order_weak_beats_retail', { available: true, zhuang: { top1HoldFrac: 1 }, retail: { willingness: 1 }, zhuangStrength: 65, convictionScore: 1 }],
  ['gate_order_retail_beats_conviction', { available: true, zhuang: { top1HoldFrac: 1 }, retail: { willingness: 60 }, zhuangStrength: 90, convictionScore: 1 }],
  ['gate_conviction_exact_60', { available: true, zhuang: { top1HoldFrac: 1 }, retail: { willingness: 61 }, zhuangStrength: 90, convictionScore: 60 }],
  ['gate_weak_exact_65', { available: true, zhuang: { top1HoldFrac: 1 }, retail: { willingness: 61 }, zhuangStrength: 65, convictionScore: 90 }],
  ['gate_retail_exact_60', { available: true, zhuang: { top1HoldFrac: 1 }, retail: { willingness: 60 }, zhuangStrength: 66, convictionScore: 90 }],
  ['gate_nan_holdfrac_not_hit', { available: true, zhuang: { top1HoldFrac: NaN }, retail: { willingness: 90 }, zhuangStrength: 90, convictionScore: 90 }],
  ['gate_inf_holdfrac_not_hit', { available: true, zhuang: { top1HoldFrac: Infinity }, retail: { willingness: 90 }, zhuangStrength: 90, convictionScore: 90 }],
  ['gate_nan_strength_pass', { available: true, zhuang: { top1HoldFrac: 1 }, retail: { willingness: 90 }, zhuangStrength: NaN, convictionScore: 90 }],
  ['gate_neg_inf_strength_hits', { available: true, zhuang: { top1HoldFrac: 1 }, retail: { willingness: 90 }, zhuangStrength: -Infinity, convictionScore: 90 }],
  ['gate_missing_objects', { available: true }],
  ['gate_unavailable_null', null],
  ['gate_unavailable_false', { available: false, zhuangStrength: 1 }],
  ['gate_unavailable_zero', { available: 0, zhuangStrength: 1 }],
  ['gate_unavailable_string_true', { available: 'true', zhuangStrength: 1 }],
];
for (const [id, conviction] of gateCases) {
  add(id, 'convictionGate', { conviction, lines: lineObj }, C.evaluateConvictionGate(conviction, lineObj));
}
// evaluateTpaGate custom convictionLines / gmgnExempt / model variants
add('tpa_gmgn_exempt_overrides_conviction', 'tpaEvaluate', {
  lines: T.DEFAULT_LINES, score: 0.1, ratio: 0.1, ratioInfinite: false, gmgnExempt: true,
  conviction: { available: true, zhuang: { top1HoldFrac: 0 }, retail: { willingness: 0 }, zhuangStrength: 0, convictionScore: 0 },
  convictionLines: C.DEFAULT_CONVICTION_LINES, convictionEnabled: true, holdersAnalyzed: 1,
}, T.evaluateTpaGate({
  lines: T.DEFAULT_LINES, score: 0.1, ratio: 0.1, ratioInfinite: false, gmgnExempt: true,
  conviction: { available: true, zhuang: { top1HoldFrac: 0 }, retail: { willingness: 0 }, zhuangStrength: 0, convictionScore: 0 },
  convictionLines: C.DEFAULT_CONVICTION_LINES, convictionEnabled: true, holdersAnalyzed: 1,
}));
add('tpa_conviction_disabled_legacy', 'tpaEvaluate', {
  lines: { scoreThr: 2, ratioThr: 0.3 }, score: 1, ratio: 0.1, ratioInfinite: false, gmgnExempt: false,
  conviction: { available: true, zhuangStrength: 99 }, convictionEnabled: false, holdersAnalyzed: 3,
}, T.evaluateTpaGate({
  lines: { scoreThr: 2, ratioThr: 0.3 }, score: 1, ratio: 0.1, ratioInfinite: false, gmgnExempt: false,
  conviction: { available: true, zhuangStrength: 99 }, convictionEnabled: false, holdersAnalyzed: 3,
}));
addThrow('tpa_invalid_conviction_lines_throws', 'tpaThrows', {
  lines: T.DEFAULT_LINES, score: 1, ratio: 0.1, ratioInfinite: false,
  conviction: { available: true }, convictionLines: { zhuangStrengthThr: 'x' }, convictionEnabled: true,
}, (() => { try { T.evaluateTpaGate({ conviction: { available: true }, convictionLines: { zhuangStrengthThr: 'x' } }); } catch (e) { return e.message; } return null; })());

// ── computeConviction: retail components / attrition / recent sell pressure ──
// 16 non-top holders (breadth saturates 1); some sell partially, some fully; recent 30s window has sells.
const retailTicks = [
  tick(A, 'buy', 0.5, 1000, T0 + 5000),
  tick(B, 'buy', 0.4, 500, T0 + 6000),
  tick(CC, 'buy', 0.3, 300, T0 + 7000),
];
const retailNet = new Map([[A, 1000], [B, 500], [CC, 300]]);
for (let i = 0; i < 16; i++) {
  const w = '0x' + (i + 100).toString(16).padStart(40, '0');
  const buyTok = 100 + i;
  retailTicks.push(tick(w, 'buy', 0.05, buyTok, T0 + 8000 + i * 100));
  if (i < 4) {
    retailTicks.push(tick(w, 'sell', 0.02, Math.floor(buyTok / 2), T0 + 9000 + i * 100));
    retailNet.set(w, buyTok - Math.floor(buyTok / 2));
  } else if (i < 10) {
    // fully dumped (still in FA net map as 0? not positive; omit from net map to mimic all-sold)
    retailTicks.push(tick(w, 'sell', 0.04, buyTok, T0 + 9500 + i * 100));
  } else {
    retailNet.set(w, buyTok);
  }
}
// recent sell pressure tick right at window start and one just before window start.
retailTicks.push(tick(A, 'sell', 0.05, 50, ASOF - 30000)); // ts == windowStart => recent
retailTicks.push(tick(A, 'sell', 0.07, 70, ASOF - 30001)); // just before => not recent
const retailInput = { tokenTicks: retailTicks, netTokens: retailNet, asOfMs: ASOF };
add('conviction_retail_components', 'conviction', retailInput, C.computeConviction(retailInput));

// top1 holder with no ledger entry (no buy tick) => top1HoldFrac null, retention fail-open 1
const noLedgerTicks = [
  tick(B, 'buy', 0.4, 400, T0 + 1000),
  tick(CC, 'buy', 0.2, 200, T0 + 2000),
];
const noLedgerNet = new Map([[A, 900], [B, 400], [CC, 200]]);
const noLedgerInput = { tokenTicks: noLedgerTicks, netTokens: noLedgerNet, asOfMs: ASOF };
add('conviction_top1_missing_ledger', 'conviction', noLedgerInput, C.computeConviction(noLedgerInput));

// dust boundary + asOf boundary + future tick excluded + custom config topN/bigShare/window/minTick
const boundaryTicks = [
  tick(A, 'buy', 0.001, 100, T0 + 1000),          // == minTick => counted
  tick(A, 'buy', 0.000999, 100, T0 + 1000),        // < minTick => skipped
  tick(B, 'buy', 0.5, 500, ASOF),                  // ts == asOf => counted
  tick(CC, 'buy', 0.5, 500, ASOF + 1),             // ts > asOf => excluded
  tick(D, 'buy', 0.5, 500, T0 + 1000, { token_amount: '50' }),
  tick(E, 'buy', NaN, 500, T0 + 1000),             // bnb NaN => 0 < minTick => skipped
];
const boundaryNet = new Map([[A, 100], [B, 500], [CC, 500], [D, 50], [E, 500]]);
const boundaryInput = {
  tokenTicks: boundaryTicks, netTokens: boundaryNet, asOfMs: ASOF,
  config: { zhuangTopN: 2, bigSharePct: 10, retailCountRef: 4, top3BuyBnbRef: 1, recentWindowSec: 0.5, minTickBnb: 0.001, lines: { zhuangStrengthThr: 50 } },
};
add('conviction_boundary_custom_config', 'conviction', boundaryInput, C.computeConviction(boundaryInput));

// unavailable precedence & no ticks in window / no positive holders
for (const [id, inp] of [
  ['unavailable_empty_ticks', { tokenTicks: [], netTokens: new Map([[A, 1]]), asOfMs: ASOF }],
  ['unavailable_no_asof', { tokenTicks: [tick(A, 'buy', 0.1, 10, T0 + 1000)], netTokens: new Map([[A, 10]]), asOfMs: null }],
  ['unavailable_no_net', { tokenTicks: [tick(A, 'buy', 0.1, 10, T0 + 1000)], netTokens: null, asOfMs: ASOF }],
  ['unavailable_no_ticks_in_window', { tokenTicks: [tick(A, 'buy', 0.1, 10, ASOF + 10)], netTokens: new Map([[A, 10]]), asOfMs: ASOF }],
  ['unavailable_no_positive_holders', { tokenTicks: [tick(A, 'buy', 0.1, 10, T0 + 1000)], netTokens: new Map([[A, 0], [B, -5], [CC, NaN], [D, 'x']]), asOfMs: ASOF }],
]) {
  add(id, 'conviction', inp, C.computeConviction(inp));
}
// sell-first then buy tie ordering / wallet fallback (wallet > sender > trader)
const tieTicks = [
  tick(null, 'sell', 0.1, 100, T0 + 1000, { wallet: A, sender_address: '0xs', trader_address: '0xt' }),
  tick('0xw2', 'buy', 0.2, 200, T0 + 2000, { wallet: '0xw2', sender_address: '0xs2', trader_address: '0xt2' }),
  tick('0xs3', 'buy', 0.2, 200, T0 + 2000, { wallet: undefined, sender_address: '0xs3', trader_address: '0xt3' }),
  tick('0xt4', 'buy', 0.2, 200, T0 + 2000, { wallet: null, sender_address: null, trader_address: '0xt4' }),
  tick('0xn', 'buy', 0.2, 200, T0 + 2000, { wallet: null, sender_address: '', trader_address: '0xt5' }),
];
const tieNet = new Map([[A, 200], ['0xw2', 200], ['0xs3', 200], ['0xt4', 200], ['0xt5', 200]]);
const tieInput = { tokenTicks: tieTicks, netTokens: tieNet, asOfMs: ASOF };
add('conviction_wallet_fallback_and_ties', 'conviction', tieInput, C.computeConviction(tieInput));

// ── walletHistory oracle ──
const wTicks = [
  { token_address: '0xone', trade_type: 'buy', sender_address: A, bnb_amount: 0.1, token_amount: 100, price_usd: 1, timestamp: T0 + 1000, block_time: new Date(T0 + 1000).toISOString() },
  { token_address: '0xtwo', trade_type: 'buy', sender_address: A, bnb_amount: 0.1, token_amount: 100, price_usd: 2, timestamp: T0 + 2000, block_time: new Date(T0 + 2000).toISOString() },
  { token_address: '0xthree', trade_type: 'buy', sender_address: A, bnb_amount: 0.1, token_amount: 100, price_usd: 5, timestamp: T0 + 3000, block_time: new Date(T0 + 3000).toISOString() },
  { token_address: '0xwash', trade_type: 'buy', sender_address: A, bnb_amount: 0.1, token_amount: 100, price_usd: 1, timestamp: T0 + 4000, block_time: new Date(T0 + 4000).toISOString() },
  { token_address: '0xtok', trade_type: 'buy', sender_address: A, bnb_amount: 0.1, token_amount: 100, price_usd: 1, timestamp: T0 + 5000, block_time: new Date(T0 + 5000).toISOString() },
  { token_address: '0xfuture', trade_type: 'buy', sender_address: A, bnb_amount: 0.1, token_amount: 100, price_usd: 1, timestamp: ASOF + 10, block_time: new Date(ASOF + 10).toISOString() },
];
const tokTicks = {
  '0xone': [{ trade_type: 'buy', price_usd: 3, timestamp: T0 + 1500 }, { trade_type: 'buy', price_usd: 99, timestamp: T0 + 900 }], // peak 3x
  '0xtwo': [{ trade_type: 'buy', price_usd: 4, timestamp: T0 + 2500 }], // 2x (4/2)
  '0xthree': [{ trade_type: 'buy', price_usd: 5, timestamp: T0 + 3500 }], // 1x
  '0xwash': [{ trade_type: 'buy', price_usd: 10, timestamp: T0 + 4500 }], // excluded category
};
for (const [id, whInput] of [
  ['wh_multi', { walletTicks: wTicks, tokenTicks: tokTicks, tokenCategories: { '0xwash': 'wash' }, asOfMs: ASOF, currentTokenAddress: '0xtok', config: {} }],
  ['wh_no_exclude', { walletTicks: wTicks, tokenTicks: tokTicks, tokenCategories: {}, asOfMs: ASOF, currentTokenAddress: '0xtok', config: {} }],
  ['wh_disabled', { walletTicks: wTicks, tokenTicks: tokTicks, tokenCategories: {}, asOfMs: ASOF, currentTokenAddress: '0xtok', config: { walletHistory: { enabled: false } } }],
  ['wh_outlier_and_window', {
    walletTicks: wTicks,
    tokenTicks: {
      '0xone': [
        { trade_type: 'buy', price_usd: 8, timestamp: T0 + 1500, price_outlier: true },
        { trade_type: 'buy', price_usd: 8, timestamp: T0 + 1600, outlier: true },
        { trade_type: 'buy', price_usd: 2, timestamp: T0 + 1700 },
        { trade_type: 'buy', price_usd: 7, timestamp: T0 + 500 },
      ],
    },
    tokenCategories: {}, asOfMs: ASOF, currentTokenAddress: '0xtok', config: { walletHistory: { excludeCategories: ['wash'] } },
  }],
]) {
  add(id, 'walletHistory', whInput, C.computeWalletHistoryQuality({
    walletTicks: whInput.walletTicks,
    getTokenTicks: (tok) => (whInput.tokenTicks ? whInput.tokenTicks[tok] : null),
    getTokenCategory: (tok) => (whInput.tokenCategories ? whInput.tokenCategories[tok] : null),
    asOfMs: whInput.asOfMs,
    currentTokenAddress: whInput.currentTokenAddress,
    config: whInput.config,
  }));
}
// E2E empty-token_profiles walletHistory: A's historical token `0xhist` is
// unclassified (category null) => 5x counted; weighted aggregation over holders.
const e2eHistTicks = hitTicks.concat([
  { token_address: H, trade_type: 'buy', sender_address: A, trader_address: '0xtrader', bnb_amount: 0.1, token_amount: 100, timestamp: T0 + 23000, price_usd: 1, price_bnb: 0.001, block_time: new Date(T0 + 23000).toISOString(), price_outlier: false },
]);
const e2eHistTokenTicks = {
  [H]: [
    { token_address: H, trade_type: 'buy', sender_address: A, trader_address: '0xtrader', bnb_amount: 0.1, token_amount: 100, timestamp: T0 + 23000, price_usd: 1, price_bnb: 0.001, block_time: new Date(T0 + 23000).toISOString(), price_outlier: false },
    { token_address: H, trade_type: 'buy', sender_address: E, trader_address: '0xtrader', bnb_amount: 0.5, token_amount: 100, timestamp: T0 + 24000, price_usd: 5, price_bnb: 0.005, block_time: new Date(T0 + 24000).toISOString(), price_outlier: false },
  ],
};
const e2eHistWh = C.computeWalletHistoryQuality({
  walletTicks: e2eHistTicks,
  getTokenTicks: (tok) => e2eHistTokenTicks[tok] || null,
  getTokenCategory: () => null,
  asOfMs: ASOF,
  currentTokenAddress: '0xtok',
  config: {},
});
add('e2e_empty_profiles_wallet_history', 'walletHistory', {
  walletTicks: e2eHistTicks,
  tokenTicks: e2eHistTokenTicks,
  tokenCategories: {},
  asOfMs: ASOF,
  currentTokenAddress: '0xtok',
  config: {},
}, e2eHistWh);
const e2eHistAgg = C.aggregateWalletHistoryQuality([
  { netTokens: 750, score: e2eHistWh.score, counted: e2eHistWh.counted },
  { netTokens: 600, score: 0, counted: 0 },
  { netTokens: 400, score: 0, counted: 0 },
  { netTokens: 10, score: 0, counted: 0 },
]);
add('e2e_empty_profiles_wallet_history_agg', 'walletHistoryAgg', {
  items: [
    { netTokens: 750, score: e2eHistWh.score, counted: e2eHistWh.counted },
    { netTokens: 600, score: 0, counted: 0 },
    { netTokens: 400, score: 0, counted: 0 },
    { netTokens: 10, score: 0, counted: 0 },
  ],
}, e2eHistAgg);

// E2E hit scenario with token_profiles wash row for `0xhist` => excluded.
const e2eHistWhWash = C.computeWalletHistoryQuality({
  walletTicks: e2eHistTicks,
  getTokenTicks: (tok) => e2eHistTokenTicks[tok] || null,
  getTokenCategory: (tok) => (tok === H ? 'wash' : null),
  asOfMs: ASOF,
  currentTokenAddress: '0xtok',
  config: {},
});
add('e2e_hit_profiles_wash_wallet_history', 'walletHistory', {
  walletTicks: e2eHistTicks,
  tokenTicks: e2eHistTokenTicks,
  tokenCategories: { [H]: 'wash' },
  asOfMs: ASOF,
  currentTokenAddress: '0xtok',
  config: {},
}, e2eHistWhWash);
const e2eHistWashAgg = C.aggregateWalletHistoryQuality([
  { netTokens: 750, score: e2eHistWhWash.score, counted: e2eHistWhWash.counted },
  { netTokens: 600, score: 0, counted: 0 },
  { netTokens: 400, score: 0, counted: 0 },
  { netTokens: 10, score: 0, counted: 0 },
]);
add('e2e_hit_profiles_wash_wallet_history_agg', 'walletHistoryAgg', {
  items: [
    { netTokens: 750, score: e2eHistWhWash.score, counted: e2eHistWhWash.counted },
    { netTokens: 600, score: 0, counted: 0 },
    { netTokens: 400, score: 0, counted: 0 },
    { netTokens: 10, score: 0, counted: 0 },
  ],
}, e2eHistWashAgg);

// aggregate: top3 raw-index quirk + non-positive net + counted
const aggItems = [
  { netTokens: 100, score: 2.5, counted: 1 },
  { netTokens: 50, score: 1.0, counted: 1 },
  { netTokens: 0, score: 99, counted: 0 },
  { netTokens: 25, score: 3.0, counted: 2 },
  { netTokens: 10, score: 0.5, counted: 0 },
];
add('wh_aggregate', 'walletHistoryAgg', { items: aggItems }, C.aggregateWalletHistoryQuality(aggItems));

// ── config / constants ──
add('resolve_config_default', 'convictionConfig', {}, C.resolveConvictionConfig({}));
add('resolve_config_custom', 'convictionConfig', {
  enabled: false, zhuangTopN: 5, bigSharePct: 10, retailCountRef: 20, top3BuyBnbRef: 3,
  recentWindowSec: 60, minTickBnb: 0.002, lines: { convictionThr: 70, zhuangDumpLine: 0.9 },
  walletHistory: { enabled: false, excludeCategories: ['x'] },
}, C.resolveConvictionConfig({
  enabled: false, zhuangTopN: 5, bigSharePct: 10, retailCountRef: 20, top3BuyBnbRef: 3,
  recentWindowSec: 60, minTickBnb: 0.002, lines: { convictionThr: 70, zhuangDumpLine: 0.9 },
  walletHistory: { enabled: false, excludeCategories: ['x'] },
}));
addThrow('resolve_config_bad_exclude', 'convictionConfigThrows', { walletHistory: { excludeCategories: [''] } },
  (() => { try { C.resolveConvictionConfig({ walletHistory: { excludeCategories: [''] } }); } catch (e) { return e.message; } return null; })());

const sourceSha256 = {};
for (const rel of SOURCE_FILES) sourceSha256[rel] = sha256File(rel);

const outPath = path.join(ROOT, 'rust/fixtures/analysis/tpa-sell/tpa-active-oracle.json');
const out = {
  schemaVersion: 1,
  file: 'tpa-active-oracle.json',
  module: 'richer-analysis::tpa_active_oracle',
  jsModule: SOURCE_FILES,
  baselineCommit: BASELINE_COMMIT,
  nodeVersion: process.version,
  generatedBy: GENERATED_BY,
  spec: SPEC_REL,
  specSha256: sha256File(SPEC_REL),
  sourceSha256,
  clock: { tz: 'UTC', t0: T0, asOfMs: ASOF },
  tolerance: { nonFloat: 'exact', floatAbs: 1e-9, floatRel: 1e-9 },
  encoding: 'scripts/rust-parity/core-fixture-codec.cjs',
  cases: CASES,
};
fs.writeFileSync(outPath, JSON.stringify(out, null, 2) + '\n');
console.log(`wrote ${outPath} (${CASES.length} cases, sha256 ${sha256(JSON.stringify(out))})`);
