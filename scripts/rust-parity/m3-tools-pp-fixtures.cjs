#!/usr/bin/env node
'use strict';
/**
 * M3 analysis-tools T7 participant-profile pure JS oracle recorder.
 * Requires src/market-analysis/participant-profile.js (pure; zero DB/network).
 * Usage: node scripts/rust-parity/m3-tools-pp-fixtures.cjs [--check]
 * Output: rust/fixtures/analysis/tools/participant_profile.json
 */
process.env.TZ = 'UTC';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'analysis', 'tools');
const codec = require('./core-fixture-codec.cjs');
const { encode } = codec;
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const PP = require(path.join(ROOT, 'src/market-analysis/participant-profile.js'));
const W = (c) => '0x' + String(c).repeat(40).slice(0, 40);
const NOW = 1766000000;

const ops = [];
const add = (op, expectId, input, fn) => ops.push({ op, expectId, input: encode(input), expect: encode(fn()) });

const rowsA1 = [
  { trade_type: 'buy', bnb_amount: 0.05, sender_address: null, trader_address: W('1a') },
  { trade_type: 'buy', bnb_amount: 0.05, sender_address: W('2b'), trader_address: W('9z') },
];
add('pp.selectTopBuyers', 'stb_coalesce', { rows: rowsA1 }, () => PP.selectTopBuyers(rowsA1));
const rowsA2 = [{ trade_type: 'buy', bnb_amount: 0.02, sender_address: W('1a') }, { trade_type: 'sell', bnb_amount: 5, sender_address: W('3c') }];
add('pp.selectTopBuyers', 'stb_buy_only', { rows: rowsA2 }, () => PP.selectTopBuyers(rowsA2));
const rowsA3 = [
  { trade_type: 'buy', bnb_amount: 0.05, sender_address: W('1a') },
  { trade_type: 'buy', bnb_amount: 0.06, sender_address: W('2b') },
  { trade_type: 'buy', bnb_amount: 0.04, sender_address: W('1a') },
];
add('pp.selectTopBuyers', 'stb_aggregate_desc', { rows: rowsA3 }, () => PP.selectTopBuyers(rowsA3));
const rowsA4 = [
  { trade_type: 'buy', bnb_amount: 0.005, sender_address: W('1a') },
  { trade_type: 'buy', bnb_amount: 0.005, sender_address: W('1a') },
  { trade_type: 'buy', bnb_amount: 0.005, sender_address: W('1a') },
  { trade_type: 'buy', bnb_amount: 0.009, sender_address: W('2b') },
];
add('pp.selectTopBuyers', 'stb_dust_gate', { rows: rowsA4 }, () => PP.selectTopBuyers(rowsA4));
const rowsA5 = Array.from({ length: 15 }, (_, i) => ({ trade_type: 'buy', bnb_amount: 0.05, sender_address: W((i + 16).toString(16)) }));
add('pp.selectTopBuyers', 'stb_top10', { rows: rowsA5 }, () => PP.selectTopBuyers(rowsA5));
add('pp.selectTopBuyers', 'stb_top3', { rows: rowsA5, opts: { topN: 3 } }, () => PP.selectTopBuyers(rowsA5, { topN: 3 }));
add('pp.selectTopBuyers', 'stb_opts_invalid', { rows: rowsA5, opts: { topN: 0, minBuyBnb: -1 } }, () => PP.selectTopBuyers(rowsA5, { topN: 0, minBuyBnb: -1 }));
add('pp.selectTopBuyers', 'stb_empty', { rows: null }, () => PP.selectTopBuyers(null));
add('pp.selectTopBuyers', 'stb_falsy_addr', { rows: [{ trade_type: 'buy', bnb_amount: '0.03', sender_address: '', trader_address: null }, { trade_type: 'buy', bnb_amount: null, sender_address: W('AA') }] }, () => PP.selectTopBuyers([{ trade_type: 'buy', bnb_amount: '0.03', sender_address: '', trader_address: null }, { trade_type: 'buy', bnb_amount: null, sender_address: W('AA') }]));

const pRow = (addr, o = {}) => ({ address: addr, tags: o.tags || [], created_at_sec: o.createdAt ?? null, token_num: o.tok ?? null, realized_profit: o.rp ?? null, winrate: o.wr ?? null });
const mapObj = (pairs) => new Map(pairs);
const aggCase = (id, top, map, opts) => add('pp.aggregateParticipantProfile', id, { top, prof: map, opts: opts || {} }, () => PP.aggregateParticipantProfile(top, map, opts || {}));
{
  const top = [{ wallet: W('1a'), bnb: 0.1 }, { wallet: W('2b'), bnb: 0.09 }];
  const prof = mapObj([[W('1a'), pRow(W('1a'), { tok: 300, rp: -50, wr: 0.2 })]]);
  aggCase('agg_miss_denominator', top, prof, { nowSec: NOW });
}
{
  const top = [1, 2, 3, 4].map(i => ({ wallet: W('a' + i), bnb: 0.1 }));
  const prof = mapObj(top.map((t, i) => [t.wallet, pRow(t.wallet, { tok: [10, 20, 30, 40][i] })]));
  aggCase('agg_lower_median', top, prof, {});
}
{
  const rps = [0, -2000, -2001, -100, 500];
  const top = rps.map((_, i) => ({ wallet: W('b' + i), bnb: 0.1 }));
  const prof = mapObj(top.map((t, i) => [t.wallet, pRow(t.wallet, { rp: rps[i] })]));
  aggCase('agg_small_loser_band', top, prof, {});
}
{
  const top = [1, 2, 3].map(i => ({ wallet: W('c' + i), bnb: 0.1 }));
  const prof = mapObj([
    [W('c1'), pRow(W('c1'), { createdAt: NOW - 10 * 86400 })],
    [W('c2'), pRow(W('c2'), { createdAt: NOW - 40 * 86400 })],
    [W('c3'), pRow(W('c3'), { createdAt: null })],
  ]);
  aggCase('agg_young', top, prof, { nowSec: NOW });
}
{
  const top = [1, 2, 3].map(i => ({ wallet: W('d' + i), bnb: 0.1 }));
  const prof = mapObj([
    [W('d1'), pRow(W('d1'), { tags: ['gmgn', 'x'], tok: 10, rp: -880000000, wr: 0.31, createdAt: NOW - 5 * 86400 })],
    [W('d2'), pRow(W('d2'), { tags: ['arbitrager'], tok: '20', rp: 500, wr: '0.5', createdAt: NOW - 100 * 86400 })],
    [W('d3'), pRow(W('d3'), { tags: ['other'], tok: null, rp: -100, wr: null, createdAt: null })],
  ]);
  aggCase('agg_bot_median_bigprofit', top, prof, { nowSec: NOW });
  aggCase('agg_no_nowsec', top, prof, {});
}
aggCase('agg_empty', [], mapObj([]), { nowSec: NOW });
aggCase('agg_all_miss', [{ wallet: W('1a'), bnb: 0.1 }], mapObj([]), { nowSec: NOW });

const doc = {
  schemaVersion: 1,
  fixtureId: 'tools.participant_profile',
  generatedBy: 'scripts/rust-parity/m3-tools-pp-fixtures.cjs',
  baselineCommit: '093732b3',
  spec: 'docs/rust-migration/specs/tools/analysis-tools.md',
  specSha256: sha256(fs.readFileSync(path.join(ROOT, 'docs/rust-migration/specs/tools/analysis-tools.md'))),
  nodeVersion: process.version,
  encoding: 'core-fixture-codec.cjs',
  sourceSha256: { 'src/market-analysis/participant-profile.js': sha256(fs.readFileSync(path.join(ROOT, 'src/market-analysis/participant-profile.js'))) },
  ops,
};
const text = `${JSON.stringify(doc, null, 2)}\n`;
const outPath = path.join(OUT_DIR, 'participant_profile.json');
if (process.argv.includes('--check')) {
  if (fs.readFileSync(outPath, 'utf8') !== text) { console.error('MISMATCH participant_profile.json'); process.exit(1); }
  console.log(`OK --check：participant_profile.json 字节一致（${ops.length} ops）`);
} else {
  fs.writeFileSync(outPath, text, 'utf8');
  console.log(`wrote participant_profile.json（${ops.length} ops）`);
}
