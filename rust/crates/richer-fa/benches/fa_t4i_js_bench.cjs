#!/usr/bin/env node
'use strict';
/**
 * M1-T4i JS baseline benchmark (same deterministic 120-tick rich state as
 * `rust/crates/richer-fa/benches/fa_t4i_bench.rs`; zero DB/network).
 *
 * Run:
 *   node rust/crates/richer-fa/benches/fa_t4i_js_bench.cjs
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const FA_PATH = path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js');
const src = fs.readFileSync(FA_PATH, 'utf8');
const m = src.match(/const _SUBSET_FAST_KEY_LIST = \[([\s\S]*?)\n\];/);
if (!m) throw new Error('cannot read _SUBSET_FAST_KEY_LIST');
const FAST_KEYS = [];
for (const line of m[1].split('\n')) {
    const code = line.replace(/\/\/.*$/, '');
    for (const mm of code.matchAll(/'([^']*)'/g)) FAST_KEYS.push(mm[1]);
}
const FA = require(FA_PATH);
const CHEAP_KEYS = [...FA.TRIGGER_CHEAP_KEYS];
if (FAST_KEYS.length !== 176 || CHEAP_KEYS.length !== 108) {
    throw new Error(`key list sizes fast=${FAST_KEYS.length} cheap=${CHEAP_KEYS.length}`);
}

const T0 = 1700000000000;
const TOKEN = '0xrich';
const wallets = ['0xa0', '0xa1', '0xa2', '0xa3', '0xa4', '0xa5', '0xa6'];

function buildRich() {
    FA.setSmartBotWalletsForTest(new Set(['0xa0', '0xa1']));
    FA.setSniperWalletsForTest(new Set(['0xa2']));
    FA.setCopyWalletsForTest(new Set(['0xa1', '0xa3']));
    FA.setFamousCopyWalletsForTest(new Set(['0xa0', '0xa1', '0xa2', '0xa3']));
    FA.setNotoriousWalletsForTest(new Set(['0xa4']));
    FA.setSmartMoneyWalletsForTest(new Set(['0xa0', '0xa5']));
    FA.setMachineWalletsForTest(new Set(['0xa6']));
    FA.setCheatCrewWalletsForTest(new Set(['0xa5', '0xa6']));
    FA.setSybilClustersForTest(new Set(['0xa2', '0xa3']));
    FA.setFamousBehaviorGroupsForTest(new Map([
        ['0xa0', 'scalper'],
        ['0xa1', 'swing'],
        ['0xa2', 'holder'],
        ['0xa3', 'partial'],
    ]));
    const cfg = {
        fourmemeWs: { maxTrackedTokens: 400, factorParams: {} },
        maintainClassifierTracks: true,
        ignoreLaunchPriceBnb: false,
        flapP0CachePath: null,
    };
    const logger = { info() {}, warn() {}, error() {}, debug() {} };
    const fa = new FA(cfg, logger);
    fa.setFreshWalletProfiles([['0xa0', 0.8], ['0xa1', 0.0], ['0xa2', 0.0]]);
    fa.registerToken(TOKEN, {
        createdAtMs: T0,
        totalSupply: 1_000_000_000,
        platform: 'fourmeme',
        launchPriceBnb: 4.496173469e-9,
    });
    let prevPrice = 5e-9;
    for (let i = 0; i < 120; i++) {
        const wallet = wallets[i % wallets.length];
        const isBuy = !(i % 5 === 3 || i % 11 === 7);
        const base = 5e-9 * (1 + (((i * 7) % 31)) * 0.01);
        const price = prevPrice * 0.95 + base * 0.05;
        prevPrice = price;
        const bnb = 0.01 + (i % 6) * 0.01;
        const blk = 100 + Math.floor(i / 2);
        const ts = T0 + 1000 + i * 1000;
        fa.processTick({
            token_address: TOKEN,
            trade_type: isBuy ? 'buy' : 'sell',
            trader_address: wallet,
            sender_address: wallet,
            price_bnb: price,
            price_usd: price * 600,
            bnb_amount: bnb,
            token_amount: 100000 + i * 1000,
            offers: 0,
            funds_bnb: 0,
            block_number: blk,
            timestamp: ts,
            tx_hash: `0xrich${i}`,
            log_index: i,
            price_outlier: false,
        }, { emitFactors: false, deferWallet: false });
    }
    return fa;
}

function stats(samples) {
    samples.sort((a, b) => a - b);
    const n = samples.length;
    const mean = samples.reduce((a, b) => a + b, 0) / n;
    const median = n % 2 ? samples[(n - 1) >> 1] : (samples[n / 2 - 1] + samples[n / 2]) / 2;
    const p95 = samples[Math.min(n - 1, Math.floor(n * 0.95))];
    return { mean, median, p95 };
}

function bench(label, warmup, iters, fn) {
    for (let i = 0; i < warmup; i++) fn();
    const samples = new Array(iters);
    for (let i = 0; i < iters; i++) {
        const t = process.hrtime.bigint();
        fn();
        samples[i] = Number(process.hrtime.bigint() - t) / 1000;
    }
    const s = stats(samples);
    console.log(
        `${label.padEnd(28)} mean=${s.mean.toFixed(2).padStart(9)}us ` +
        `median=${s.median.toFixed(2).padStart(9)}us p95=${s.p95.toFixed(2).padStart(9)}us ` +
        `(warmup=${warmup}, N=${iters})`
    );
    return s.median;
}

const fa = buildRich();
const now = T0 + 1000 + 120 * 1000 + 5000;
const full = fa.buildFactorMap(TOKEN, now);
if (!full || Object.keys(full).length !== 490) {
    throw new Error(`JS full key count=${full ? Object.keys(full).length : 'null'}`);
}
console.log(`state: 120 ticks, full keys=${Object.keys(full).length} env=${process.platform}/${process.arch}`);
const smallReq = [
    'age', 'tokenAgeSec', 'currentPriceBnb', 'marketCap',
    'tradesPerSecSinceLaunch', 'actTotalBnb30s', 'chg5Pct', 'max10sDropPct',
];
const fullMed = bench('js full buildFactorMap', 200, 1000, () => fa.buildFactorMap(TOKEN, now));
const fastMed = bench('js trigger fast(176)', 500, 3000, () => fa.buildTriggerFactorMap(TOKEN, now, FAST_KEYS));
const cheapMed = bench('js trigger cheap(108->110)', 500, 3000, () => fa.buildTriggerFactorMap(TOKEN, now, CHEAP_KEYS));
const smallMed = bench('js trigger subset(8)', 1000, 5000, () => fa.buildTriggerFactorMap(TOKEN, now, smallReq));
console.log(
    `ratios: fast/full=${(fullMed / fastMed).toFixed(2)}x cheap/full=${(fullMed / cheapMed).toFixed(2)}x ` +
    `small/full=${(fullMed / smallMed).toFixed(2)}x`
);
