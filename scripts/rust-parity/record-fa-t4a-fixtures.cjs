#!/usr/bin/env node
'use strict';
/**
 * M1-T4a FourMemeFactorAggregator JS oracle fixture 录制器（零 DB 零网络）。
 *
 * 用法：node scripts/rust-parity/record-fa-t4a-fixtures.cjs [--out <dir>]
 * 输出：rust/fixtures/fa/t4a/<fixtureId>.json（schemaVersion 1；协议见
 *       docs/rust-migration/specs/richer-fa/M1-T4a-spec.md §9.1 与 core-pure-modules.md §13.0.1）
 *       + 每个文件附 baselineCommit / nodeVersion / sourceSha256 / fixtureSha256（可重跑校验）
 *
 * 说明：
 *   - 所有 expected 由真实 require 当前 JS 源码运行得出（每 fixture 重新 require FA 以重置模块级状态）。
 *   - fixture 的 factors 期望投影为 T4a 38 键（spec §1.1）；每处均断言 JS 全量 factors 含全部 38 键。
 *     JS 全量键数/sha 记录在 getFactorKeys 的 jsOracle（fa-t4a-keys-001 附 fullKeys 490 列表）。
 *   - ops 以编码后 JSON 落盘；执行前 encode→decode 往返（同时验证编码协议）。
 *   - Date.now 固定为 fixture clock（可被 op.now / instance clockNowMs 覆盖）。
 *   - flapP0CachePath 占位符 "__TMP__" 映射到每 fixture 独立临时目录并在结束后清理。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'fa', 't4a');
const BASELINE_COMMIT = '093732b3';
const GENERATED_BY = 'scripts/rust-parity/record-fa-t4a-fixtures.cjs';

const H = require('./fa-t4a-fixture-harness.cjs');
const {
    T4A_KEYS, T4A_KEY_HASH, EXPECTED_T4A_KEY_HASH, GRADUAL_KEYS,
    DEFAULT_STATE_FIELDS, encode, decode, validateEncoded, sha256,
} = H;
const { fitFlapP0Bnb: jsFitFlapP0Bnb } = require(path.join(ROOT, 'src', 'market-analysis', 'launch-price.js'));

const T0 = 1700000000000;

const SOURCE_PATHS = [
    'src/services/FourMemeFactorAggregator.js',
    'src/market-analysis/launch-price.js',
    'src/trading-engine/pre-check/aggregator-routers.js',
    'src/market-analysis/cheat-grade.js',
    'src/market-analysis/buy-point-snapshot.js',
    'src/market-analysis/sell-point-type-router.js',
    'src/market-analysis/mm-shape-monitor.js',
    'src/market-analysis/entry-small-sell-bundle-exit.js',
    'src/trading-engine/core/burst-cooldown-exit.js',
    'src/trading-engine/TrendDetector.js',
    'src/trading-engine/HolderTrendDetector.js',
];
const SOURCE_SHA256 = Object.fromEntries(SOURCE_PATHS.map((rel) => [
    rel,
    crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex'),
]));

const STATE_FIELDS_EMPTY = DEFAULT_STATE_FIELDS.filter((k) => k !== '_allHoldTokens' && k !== '_freshHoldTokens');
const STATE_FIELDS_POST_TICK = STATE_FIELDS_EMPTY.filter((k) => ![
    '_relHighestPriceBnb', '_relHighestAt', '_recentCumBnb', '_recentCumStartTs',
    '_rtArrivalSeq',
].includes(k));
const STATE_FIELDS_NO_ALLHOLD = STATE_FIELDS_POST_TICK.filter((k) => k !== '_allHoldTokens' && k !== '_freshHoldTokens');

// ───────────────────────── 通用构造辅助 ─────────────────────────

function cfg(overrides = {}) {
    return {
        fourmemeWs: { maxTrackedTokens: 300, factorParams: {}, ...(overrides.fourmemeWs || {}) },
        maintainClassifierTracks: overrides.maintainClassifierTracks !== undefined ? overrides.maintainClassifierTracks : true,
        ignoreLaunchPriceBnb: overrides.ignoreLaunchPriceBnb === true,
        flapP0CachePath: overrides.flapP0CachePath !== undefined ? overrides.flapP0CachePath : null,
    };
}

function sharedInit() {
    return {
        freshWalletProfiles: null,
        sybilClusters: null,
        rosters: {
            smartBot: null, sniper: null, copy: null, gmgnProfiled: null, famousCopy: null,
            notorious: null, smartMoney: null, famousBehavior: null, machine: null, cheatCrew: null,
        },
    };
}

function tick(token, o = {}) {
    return Object.assign({
        token_address: token,
        trade_type: 'buy',
        trader_address: '0xtraderA',
        sender_address: '0xsenderA',
        price_bnb: 0.00001,
        price_usd: 0.006,
        bnb_amount: 0.01,
        token_amount: 1000,
        offers: 0,
        funds_bnb: 0,
        block_number: 100,
        timestamp: T0 + 1000,
        tx_hash: '0xtx1',
        log_index: 1,
    }, o);
}

function without(obj, keys) {
    const out = Object.assign({}, obj);
    for (const k of keys) delete out[k];
    return out;
}

function mkDef(id, def) {
    return {
        id,
        description: def.description,
        config: def.config || cfg(),
        clock: def.clock || { nowMs: T0 },
        shared: def.shared || sharedInit(),
        ops: def.ops,
        seed: def.seed,
        notes: def.notes,
        includeFullFactorKeys: def.includeFullFactorKeys === true,
    };
}

function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
        a |= 0;
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function synthTicks(n, R, h, lb = 0.99) {
    const N0 = 1e9 + h;
    const k = N0 * R;
    let eth = 0;
    let N = N0;
    const out = [];
    for (let i = 0; i < n; i++) {
        const g = 0.1 + 0.02 * Math.sin(i);
        const de = lb * g;
        eth += de;
        const N2 = k / (eth + R);
        out.push({
            trade_type: 'buy',
            bnb_amount: g,
            token_amount: N - N2,
            price_bnb: k / (N2 * N2),
        });
        N = N2;
    }
    return out;
}

/** spec §3.5.5 / launch-price.md 锚定的 mkTicks(1) 前 35 笔（sha1 19cb3cad… / p0 2.91637548546756e-10） */
function mkTicksAnchor(seedP = 1) {
    const arr = [];
    let ts = 1758520000000;
    let block = 200000;
    let price = 5.5e-9;
    for (let i = 0; i < 36; i++) {
        const bnb = 0.05 + (i % 5) * 0.02;
        const buy = i % 3 !== 0;
        const amt = bnb / price * 1e6;
        arr.push({
            trade_type: buy ? 'buy' : 'sell',
            bnb_amount: bnb,
            token_amount: amt,
            price_bnb: price * seedP,
        });
        ts += 500;
        if (i % 2 === 0) block++;
        price *= buy ? 1.015 : 0.995;
    }
    return arr.slice(0, 35);
}

function flapP0Fingerprint(ticks) {
    let fp = 'flap-fit-v1|' + ticks.length + '|';
    for (let i = 0; i < ticks.length; i++) {
        const t = ticks[i];
        fp += t.trade_type + ',' + t.bnb_amount + ',' + t.token_amount + ',' + t.price_bnb + '|';
    }
    return crypto.createHash('sha1').update(fp).digest('hex');
}

/** 与 JS `_fitFlapP0` 逐字同形的指纹文本（notes 记录用；SHA1 由 flapP0Fingerprint 对锁）。 */
function flapP0FingerprintText(ticks) {
    let fp = 'flap-fit-v1|' + ticks.length + '|';
    for (let i = 0; i < ticks.length; i++) {
        const t = ticks[i];
        fp += t.trade_type + ',' + t.bnb_amount + ',' + t.token_amount + ',' + t.price_bnb + '|';
    }
    return fp;
}

function f64BitsHex(x) {
    if (typeof x !== 'number' || !Number.isFinite(x)) return null;
    const b = Buffer.alloc(8);
    b.writeDoubleBE(x);
    return b.toString('hex');
}

// ───────────────────────── 各 fixture 定义 ─────────────────────────

/* 1. default-001：仅 registerToken 后 build（无 tick）38 键空态默认值 + 无 state build null */
function buildDefault001() {
    const token = '0xdefault';
    const ops = [
        {
            op: 'registerToken', token,
            info: { createdAtMs: T0, totalSupply: 1e9, symbol: 'DEF' },
            expectId: 'reg',
        },
        { op: 'buildFactorMap', token, now: T0 + 60000, expectId: 'snap' },
        { op: 'buildFactorMap', token: '0xmissing', now: T0 + 60000, expectId: 'missing' },
        { op: 'getTrackedTokens', expectId: 'tracked' },
        { op: 'getTokenState', token, fields: STATE_FIELDS_EMPTY, expectId: 'state' },
        { op: 'getStats', expectId: 'stats' },
        { op: 'getPreFilterSkipped', expectId: 'pfSkipped' },
    ];
    return mkDef('fa-t4a-default-001', {
        description: '仅 registerToken(createdAtMs=T0) 后 buildFactorMap(now=T0+60000)：38 键空态默认（停用投影默认值集中锁）；无 state build 返回 null',
        ops,
    });
}

/* 2. basic-001：注册 → 多 tick 买卖混排（价格/USD/资金/outlier/chainLate）→ 检查点 build + events */
function buildBasic001() {
    const token = '0xbasic';
    const ops = [
        {
            op: 'registerToken', token,
            info: {
                createdAtMs: T0, totalSupply: 1e9, symbol: 'BAS', name: 'Basic',
                platform: 'fourmeme', creatorAddress: '0xdev', launchPriceBnb: 5e-9,
            },
            expectId: 'reg',
        },
        {
            op: 'processTick',
            tick: tick(token, {
                trade_type: 'buy', trader_address: '0xbuyer1', sender_address: '0xbuyer1',
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.01, token_amount: 1000,
                offers: 5, funds_bnb: 2, block_number: 100, timestamp: T0 + 1000,
                tx_hash: '0xbt1', log_index: 1,
            }),
            expectId: 'pt1',
        },
        {
            op: 'processTick',
            tick: tick(token, {
                trade_type: 'sell', trader_address: '0xseller1', sender_address: '0xseller1',
                price_bnb: 1.5e-5, price_usd: 0.009, bnb_amount: 0.02, token_amount: 500,
                funds_bnb: 3, block_number: 101, timestamp: T0 + 2000,
                tx_hash: '0xbt2', log_index: 2,
            }),
            expectId: 'pt2',
        },
        {
            op: 'processTick',
            tick: tick(token, {
                trade_type: 'buy', trader_address: '0xbuyer2', sender_address: '0xbuyer2',
                price_bnb: 2e-5, price_usd: 0.012, bnb_amount: 0.03, token_amount: 1000,
                funds_bnb: 0.5, offers: 0, block_number: 102, timestamp: T0 + 3000,
                tx_hash: '0xbt3', log_index: 3,
            }),
            expectId: 'pt3',
        },
        { op: 'buildFactorMap', token, now: T0 + 5000, expectId: 'snap1' },
        {
            op: 'processTick',
            tick: tick(token, {
                trade_type: 'buy', trader_address: '0xbuyer3', sender_address: '0xbuyer3',
                price_bnb: 0.02, price_usd: 12, bnb_amount: 0.04, token_amount: 100,
                block_number: 103, timestamp: T0 + 4000, tx_hash: '0xbt4', log_index: 4,
            }),
            expectId: 'ptOutlier',
        },
        {
            op: 'processTick',
            tick: tick(token, {
                trade_type: 'buy', trader_address: '0xlate', sender_address: '0xlate',
                price_bnb: 3e-5, price_usd: 0.018, bnb_amount: 0.05, token_amount: 200,
                block_number: 101, timestamp: T0 + 3500, tx_hash: '0xbt5', log_index: 2,
            }),
            expectId: 'ptLate',
        },
        { op: 'buildFactorMap', token, now: T0 + 7000, expectId: 'snap2' },
        { op: 'getStats', expectId: 'stats' },
        { op: 'getInstanceState', expectId: 'inst' },
        { op: 'getTokenState', token, fields: STATE_FIELDS_POST_TICK, expectId: 'state' },
        // 钱包口径（sender||trader）：3 个真 sender 经同一 GMGN 聚合路由买入 → uniqueTraderCount=1 / buyWallets=3 / holders=3
        { op: 'registerToken', token: '0xdenom', info: { createdAtMs: T0, totalSupply: 1e9, symbol: 'DEN' } },
        {
            op: 'processTick', tick: tick('0xdenom', {
                trade_type: 'buy', trader_address: '0x1de460f363af910f51726def188f9004276bf4bc', sender_address: '0xeoa1',
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.01, token_amount: 1000,
                block_number: 300, timestamp: T0 + 10000, tx_hash: '0xdn1', log_index: 1,
            }), opts: { emitFactors: false },
        },
        {
            op: 'processTick', tick: tick('0xdenom', {
                trade_type: 'buy', trader_address: '0x1de460f363af910f51726def188f9004276bf4bc', sender_address: '0xeoa2',
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.01, token_amount: 1000,
                block_number: 301, timestamp: T0 + 11000, tx_hash: '0xdn2', log_index: 2,
            }), opts: { emitFactors: false },
        },
        {
            op: 'processTick', tick: tick('0xdenom', {
                trade_type: 'buy', trader_address: '0x1de460f363af910f51726def188f9004276bf4bc', sender_address: '0xeoa3',
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.01, token_amount: 1000,
                block_number: 302, timestamp: T0 + 12000, tx_hash: '0xdn3', log_index: 3,
            }), opts: { emitFactors: false },
        },
        { op: 'buildFactorMap', token: '0xdenom', now: T0 + 20000, expectId: 'snapDenom' },
        { op: 'getTokenState', token: '0xdenom', fields: ['uniqueTraders', '_buyerAddresses', '_walletNetTokens', 'holderCount'], expectId: 'stateDenom' },
    ];
    return mkDef('fa-t4a-basic-001', {
        description: '38 键正常路径：价格/USD/资金/outlier/chainLate 混排；processTick 返回捕获 {factors,priceAccepted,priceOutlier}；events 全量 38 键投影与顺序；getInstanceState.stats',
        ops,
    });
}

/* 3. defer-001：两阶段 defer + 乱序 applyWalletTick + 同序直推对照 + 双 emit 事件 */
function buildDefer001() {
    const token = '0xdefer';
    const cfgDefault = cfg();
    const t1 = tick(token, {
        trade_type: 'buy', trader_address: '0xrouter', sender_address: '0xw1',
        price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.03, token_amount: 1000,
        block_number: 200, timestamp: T0 + 1000, tx_hash: '0xdf1', log_index: 1,
    });
    const t2 = tick(token, {
        trade_type: 'buy', trader_address: '0xw2', sender_address: '0xw2',
        price_bnb: 1.2e-5, price_usd: 0.0072, bnb_amount: 0.02, token_amount: 2000,
        block_number: 201, timestamp: T0 + 2000, tx_hash: '0xdf2', log_index: 2,
    });
    const t3 = tick(token, {
        trade_type: 'sell', trader_address: '0xw1', sender_address: '0xw1',
        price_bnb: 1.1e-5, price_usd: 0.0066, bnb_amount: 0.03, token_amount: 500,
        block_number: 202, timestamp: T0 + 3000, tx_hash: '0xdf3', log_index: 3,
    });
    // 价格段 defer：tick 的 sender 未解析（trader 可能是路由/占位）；wallet 段用真 sender 补喂
    const priceTick = (t) => Object.assign({}, t, { sender_address: null });
    const ops = [
        { op: 'newFa', instance: 'faDirect', config: cfgDefault, clockNowMs: T0 },
        { op: 'useInstance', instance: 'default' },
        { op: 'registerToken', token, info: { createdAtMs: T0, totalSupply: 1e9, symbol: 'DEF' }, expectId: 'reg' },
        { op: 'setFreshWalletProfiles', winrates: [['0xw2', 0.4]], expectId: 'freshSet' },
        { op: 'processTick', tick: priceTick(t1), opts: { deferWallet: true }, expectId: 'pt1' },
        { op: 'processTick', tick: priceTick(t2), opts: { deferWallet: true }, expectId: 'pt2' },
        { op: 'processTick', tick: priceTick(t3), opts: { deferWallet: true }, expectId: 'pt3' },
        { op: 'buildFactorMap', token, now: T0 + 3500, expectId: 'lag' },
        { op: 'getStats', expectId: 'statsBeforeApply' },
        { op: 'applyWalletTick', tick: t3, expectId: 'wt3' },
        { op: 'applyWalletTick', tick: t1, expectId: 'wt1' },
        { op: 'applyWalletTick', tick: t2, expectId: 'wt2' },
        { op: 'buildFactorMap', token, now: T0 + 4000, expectId: 'snapDefer' },
        { op: 'getStats', expectId: 'statsAfterApply' },
        { op: 'getTokenState', token, fields: STATE_FIELDS_POST_TICK, expectId: 'stateDefer' },
        { op: 'getInstanceState', expectId: 'instDefer' },
        // 同序直推对照（emitFactors:false 不产生事件）
        { op: 'registerToken', instance: 'faDirect', token, info: { createdAtMs: T0, totalSupply: 1e9, symbol: 'DEF' } },
        { op: 'processTick', instance: 'faDirect', tick: t1, opts: { emitFactors: false } },
        { op: 'processTick', instance: 'faDirect', tick: t2, opts: { emitFactors: false } },
        { op: 'processTick', instance: 'faDirect', tick: t3, opts: { emitFactors: false } },
        { op: 'buildFactorMap', instance: 'faDirect', token, now: T0 + 4000, expectId: 'snapDirect' },
        { op: 'getTokenState', instance: 'faDirect', token, fields: STATE_FIELDS_POST_TICK, expectId: 'stateDirect' },
        { op: 'getStats', instance: 'faDirect', expectId: 'statsDirect' },
    ];
    return mkDef('fa-t4a-defer-001', {
        description: '两阶段 defer（3 tick 价格段 emit 滞后：holders=0/buyWallets=0/sinceLaunchTrades=0/wash=0/fresh 滞后）→ 乱序 applyWalletTick(t3,t1,t2) 补喂并双 emit（events 共 6 条）；同序直推对照终态一致；freshWalletHoldPct toFixed(2) 精确',
        ops,
    });
}

/* 4. chainlate-001：迟到旧块/同(block,li)/缺 block/li；outlier 1000× 恰等 vs 超界 */
function buildChainlate001() {
    const tokA = '0xca';
    const tokB = '0xcb';
    const ops = [
        { op: 'getStats', expectId: 'stats0' },
        { op: 'registerToken', token: tokA, info: { createdAtMs: T0, totalSupply: 1e9, symbol: 'CA' } },
        { op: 'registerToken', token: tokB, info: { createdAtMs: T0, totalSupply: 1e9, symbol: 'CB' } },
        {
            op: 'processTick', tick: tick(tokA, {
                trade_type: 'buy', trader_address: '0xt1', sender_address: '0xt1',
                price_bnb: 1e-8, price_usd: 6e-6, bnb_amount: 0.01, token_amount: 1000,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xcl1', log_index: 1,
            }), opts: { emitFactors: false }, expectId: 'a1',
        },
        {
            op: 'processTick', tick: tick(tokA, {
                trade_type: 'buy', trader_address: '0xt2', sender_address: '0xt2',
                price_bnb: 2e-8, price_usd: 1.2e-5, bnb_amount: 0.01, token_amount: 1000,
                block_number: 101, timestamp: T0 + 2000, tx_hash: '0xcl2', log_index: 1,
            }), opts: { emitFactors: false }, expectId: 'a2',
        },
        {
            op: 'processTick', tick: tick(tokA, {
                trade_type: 'buy', trader_address: '0xt3', sender_address: '0xt3',
                price_bnb: 3e-8, price_usd: 1.8e-5, bnb_amount: 0.01, token_amount: 1000,
                block_number: 102, timestamp: T0 + 3000, tx_hash: '0xcl3', log_index: 1,
            }), opts: { emitFactors: false }, expectId: 'a3',
        },
        {
            // 恰等 1000× 中位数（median=2e-8 → 2e-5）：严格 > 不触发 → 接受
            op: 'processTick', tick: tick(tokA, {
                trade_type: 'buy', trader_address: '0xt4', sender_address: '0xt4',
                price_bnb: 2e-5, price_usd: 0.012, bnb_amount: 0.01, token_amount: 1000,
                block_number: 103, timestamp: T0 + 4000, tx_hash: '0xcl4', log_index: 1,
            }), opts: { emitFactors: false }, expectId: 'exact1000',
        },
        { op: 'buildFactorMap', token: tokA, now: T0 + 4500, expectId: 'snapA1' },
        {
            // 同 (block,li) 重复行 → chainLate
            op: 'processTick', tick: tick(tokA, {
                trade_type: 'buy', trader_address: '0xt5', sender_address: '0xt5',
                price_bnb: 4e-5, price_usd: 0.024, bnb_amount: 0.02, token_amount: 1000,
                block_number: 103, timestamp: T0 + 5000, tx_hash: '0xcl5', log_index: 1,
            }), opts: { emitFactors: false }, expectId: 'dupBlockLi',
        },
        {
            // 迟到旧块 + 更旧 ts（ts 更早不回拨 lastTickAt）
            op: 'processTick', tick: tick(tokA, {
                trade_type: 'buy', trader_address: '0xt6', sender_address: '0xt6',
                price_bnb: 5e-5, price_usd: 0.03, bnb_amount: 0.03, token_amount: 1000,
                block_number: 102, timestamp: T0 + 500, tx_hash: '0xcl6', log_index: 9,
            }), opts: { emitFactors: false }, expectId: 'lateOld',
        },
        { op: 'getTokenState', token: tokA, fields: ['currentPriceBnb', 'highestPriceBnb', 'lastTickAt', '_lastChainBlock', '_lastChainLogIdx', '_firstTradeAtMs', '_minRelPriceBnb'], expectId: 'stateA_late' },
        {
            // 缺 block/log_index：链证据缺失 fail-open（接受价格，不判迟到）
            // 价 2.5e-5 在 median(3e-8)*1000=3e-5 内 → 非 outlier，仅验缺链证据接受
            op: 'processTick', tick: without(tick(tokA, {
                trade_type: 'buy', trader_address: '0xt7', sender_address: '0xt7',
                price_bnb: 2.5e-5, price_usd: 0.015, bnb_amount: 0.01, token_amount: 1000,
                block_number: 104, timestamp: T0 + 6000, tx_hash: '0xcl7', log_index: 9,
            }), ['block_number', 'log_index']), opts: { emitFactors: false }, expectId: 'noChainEvidence',
        },
        { op: 'buildFactorMap', token: tokA, now: T0 + 7000, expectId: 'snapA2' },
        { op: 'getTokenState', token: tokA, fields: STATE_FIELDS_POST_TICK, expectId: 'stateA' },
        // tokB: 3 accepted 1e-8/2e-8/3e-8 → 超 1000×（2.0001e-5 > 2e-5）拒；outlier 行刷新 lastImpliedBnbUsd
        {
            op: 'processTick', tick: tick(tokB, {
                trade_type: 'buy', trader_address: '0xb1', sender_address: '0xb1',
                price_bnb: 1e-8, price_usd: 6e-6, bnb_amount: 0.01, token_amount: 1000,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xcb1', log_index: 1,
            }), opts: { emitFactors: false },
        },
        {
            op: 'processTick', tick: tick(tokB, {
                trade_type: 'buy', trader_address: '0xb2', sender_address: '0xb2',
                price_bnb: 2e-8, price_usd: 1.2e-5, bnb_amount: 0.01, token_amount: 1000,
                block_number: 101, timestamp: T0 + 2000, tx_hash: '0xcb2', log_index: 1,
            }), opts: { emitFactors: false },
        },
        {
            op: 'processTick', tick: tick(tokB, {
                trade_type: 'buy', trader_address: '0xb3', sender_address: '0xb3',
                price_bnb: 3e-8, price_usd: 1.8e-5, bnb_amount: 0.01, token_amount: 1000,
                block_number: 102, timestamp: T0 + 3000, tx_hash: '0xcb3', log_index: 1,
            }), opts: { emitFactors: false },
        },
        { op: 'getTokenState', token: tokB, fields: ['lastImpliedBnbUsd', 'currentPriceBnb', 'highestPriceBnb'], expectId: 'stateB_beforeOutlier' },
        {
            op: 'processTick', tick: tick(tokB, {
                trade_type: 'buy', trader_address: '0xb4', sender_address: '0xb4',
                price_bnb: 2.0001e-5, price_usd: 0.024, bnb_amount: 0.01, token_amount: 1000,
                block_number: 103, timestamp: T0 + 4000, tx_hash: '0xcb4', log_index: 1,
            }), opts: { emitFactors: false }, expectId: 'outlierRejected',
        },
        { op: 'buildFactorMap', token: tokB, now: T0 + 5000, expectId: 'snapB' },
        { op: 'getTokenState', token: tokB, fields: STATE_FIELDS_POST_TICK, expectId: 'stateB' },
        { op: 'getStats', expectId: 'stats' },
    ];
    return mkDef('fa-t4a-chainlate-001', {
        description: 'chainLate（同(block,li)/旧块）+ 缺 block/li fail-open；outlier 恰等 1000× 接受 vs 超界拒；流量/计数/lifetime 照计；chainLateTicks 动态键；outlier 行刷新 lastImpliedBnbUsd；lastTickAt 不回拨',
        ops,
    });
}

/* 5. identity-001：registerToken 全字段规则 + tick 回填 + launchPriceBnb/graduationThreshold set/write-once */
function buildIdentity001() {
    const t1 = '0xid1';
    const ops = [
        {
            op: 'registerToken', token: t1,
            info: {
                totalSupply: 1e9, name: 'N', symbol: 'S', creatorAddress: '0xDEV_UPPER',
                createTxHash: '0xcreate1', platform: 'flap', launchPriceBnb: 5e-9, graduationThresholdBnb: 12.5,
            },
            expectId: 'reg1',
        },
        { op: 'getTokenState', token: t1, fields: STATE_FIELDS_EMPTY, expectId: 'st1' },
        {
            op: 'registerToken', token: t1,
            info: {
                createdAtMs: T0 - 5000, totalSupply: 0, name: '', symbol: '', creatorAddress: '0xOTHER',
                createTxHash: '0xcreate2', platform: 'fourmeme', launchPriceBnb: 6e-9, graduationThresholdBnb: 20,
            },
            expectId: 'reg2',
        },
        { op: 'getTokenState', token: t1, fields: STATE_FIELDS_EMPTY, expectId: 'st2' },
        { op: 'registerToken', token: t1, info: { createdAtMs: T0 + 1000, name: 'NEW' }, expectId: 'reg3' },
        { op: 'getStats', expectId: 'stats1' },
        {
            op: 'processTick', tick: tick(t1, {
                trade_type: 'buy', trader_address: '0xidtrader', sender_address: '0xidsender',
                quote_token: '0xQUOTE_ABC', platform: 'flap',
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.01, token_amount: 1000,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xit1', log_index: 1,
            }), opts: { emitFactors: false },
        },
        { op: 'getTokenState', token: t1, fields: ['quoteToken', 'platform', 'createdAtMs', 'name', 'tickCount', '_devWallets'], expectId: 'st3' },
        // setLaunchPriceBnb write-once / 非法 no-op / 未知 token 不建 state
        { op: 'registerToken', token: '0xid2', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' } },
        { op: 'setLaunchPriceBnb', token: '0xid2', p0Bnb: 7e-9, expectId: 'setp1' },
        { op: 'setLaunchPriceBnb', token: '0xid2', p0Bnb: 8e-9, expectId: 'setp2' },
        { op: 'setLaunchPriceBnb', token: '0xid2', p0Bnb: 0, expectId: 'setp3' },
        { op: 'setLaunchPriceBnb', token: '0xid2', p0Bnb: -1, expectId: 'setp4' },
        { op: 'setLaunchPriceBnb', token: '0xid2', p0Bnb: NaN, expectId: 'setp5' },
        { op: 'setLaunchPriceBnb', token: '0xmissing', p0Bnb: 9e-9, expectId: 'setp6' },
        { op: 'getTokenState', token: '0xid2', fields: ['launchPriceBnb', 'platform'], expectId: 'stId2' },
        // 自动建 state（未 register）：platform 从 tick 回填
        {
            op: 'processTick', tick: tick('0xid3', {
                trade_type: 'buy', trader_address: '0xid3t', sender_address: '0xid3s',
                platform: 'gang', quote_token: null,
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.01, token_amount: 1000,
                block_number: 101, timestamp: T0 + 2000, tx_hash: '0xit2', log_index: 2,
            }), opts: { emitFactors: false },
        },
        { op: 'getTokenState', token: '0xid3', fields: ['registered', 'createdAtMs', 'platform', 'firstTickAt', 'firstBlockNumber', 'tickCount', 'quoteToken'], expectId: 'stId3' },
        // 平台 tick 回填到已 register 但无 platform 的 state
        { op: 'registerToken', token: '0xid4', info: { createdAtMs: T0, totalSupply: 1e9 } },
        {
            op: 'processTick', tick: tick('0xid4', {
                trade_type: 'buy', trader_address: '0xid4t', sender_address: '0xid4s',
                platform: 'flap', quote_token: '0xQ4',
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.01, token_amount: 1000,
                block_number: 102, timestamp: T0 + 3000, tx_hash: '0xit3', log_index: 3,
            }), opts: { emitFactors: false },
        },
        { op: 'getTokenState', token: '0xid4', fields: ['platform', 'quoteToken', 'poolInflowBnb'], expectId: 'stId4' },
        // graduationThresholdBnb set-once（0/null 不落，有值后不覆盖）
        { op: 'registerToken', token: '0xid5', info: { createdAtMs: T0, graduationThresholdBnb: 0 } },
        { op: 'registerToken', token: '0xid5', info: { graduationThresholdBnb: 50 } },
        { op: 'registerToken', token: '0xid5', info: { graduationThresholdBnb: 15 } },
        { op: 'registerToken', token: '0xid5', info: { graduationThresholdBnb: null } },
        { op: 'getTokenState', token: '0xid5', fields: ['graduationThresholdBnb', 'platform'], expectId: 'stId5' },
        { op: 'getTrackedTokens', expectId: 'tracked' },
        { op: 'getStats', expectId: 'stats2' },
        { op: 'getInstanceState', expectId: 'inst' },
    ];
    return mkDef('fa-t4a-identity-001', {
        description: 'registerToken 全字段规则：createdAtMs 缺省注入钟/更早覆盖、totalSupply/name/symbol/creator/createTxHash/platform/launchPriceBnb/graduationThresholdBnb；_devWallets 小写；quoteToken 小写；tick platform 回填；setLaunchPriceBnb write-once/非法 no-op；重复注册 tokensRegistered++',
        ops,
    });
}

/* 6. holders-001：holders/exDust/fresh 三态与边界 */
function buildHolders001() {
    const tokenDust = '0xdust';
    const cfgDust = cfg({ fourmemeWs: { factorParams: { holderDustBnb: 0.002 } } });
    const cfgDust0 = cfg({ fourmemeWs: { factorParams: { holderDustBnb: 0 } } });
    const cfgDustNaN = cfg({ fourmemeWs: { factorParams: { holderDustBnb: NaN } } });

    const t = (w, trade, tok, bnb, blk, li, extra = {}) => tick(tokenDust, Object.assign({
        trade_type: trade, trader_address: w, sender_address: w,
        price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: bnb, token_amount: tok,
        block_number: blk, timestamp: T0 + blk * 10, tx_hash: '0xd' + blk, log_index: li,
    }, extra));

    const ops = [
        { op: 'newFa', instance: 'faDust0', config: cfgDust0, clockNowMs: T0 },
        { op: 'newFa', instance: 'faDustNaN', config: cfgDustNaN, clockNowMs: T0 },
        { op: 'newFa', instance: 'faDustDefault', config: cfg(), clockNowMs: T0 },
        { op: 'useInstance', instance: 'default' },
        { op: 'registerToken', token: tokenDust, info: { createdAtMs: T0, totalSupply: 1e9, symbol: 'DUST' } },
        // A/B: w1 300>200, w2 100<200, w3 5000>200；首可靠价冻结 T=0.002/1e-5=200
        { op: 'processTick', tick: t('w1', 'buy', 300, 0.003, 100, 1), opts: { emitFactors: false } },
        { op: 'processTick', tick: t('w2', 'buy', 100, 0.001, 101, 1), opts: { emitFactors: false } },
        { op: 'processTick', tick: t('w3', 'buy', 5000, 0.05, 102, 1), opts: { emitFactors: false } },
        { op: 'buildFactorMap', token: tokenDust, now: T0 + 4000, expectId: 'f1' },
        { op: 'getTokenState', token: tokenDust, fields: ['_walletNetTokens', '_holderDustTokens', 'holderCount', 'holderCountExDust', '_allHoldTokens', '_freshHoldTokens', '_relFirstPriceBnb'], expectId: 's1' },
        // 卖剩渣：w1 卖 250 剩 50（≤200）→ holders 不变 3，exDust 2→1
        { op: 'processTick', tick: t('w1', 'sell', 250, 0.0025, 103, 1), opts: { emitFactors: false } },
        { op: 'buildFactorMap', token: tokenDust, now: T0 + 5000, expectId: 'f2' },
        // tokenAmount=0：holder 不变，但 K 组 buyer 入账
        { op: 'processTick', tick: t('w4', 'buy', 0, 0.01, 104, 1), opts: { emitFactors: false } },
        { op: 'buildFactorMap', token: tokenDust, now: T0 + 6000, expectId: 'f3' },
        // 尘钱包 w2 清仓：holders 3→2，exDust 仍 1
        { op: 'processTick', tick: t('w2', 'sell', 100, 0.001, 105, 1), opts: { emitFactors: false } },
        { op: 'buildFactorMap', token: tokenDust, now: T0 + 7000, expectId: 'f4' },
        // w3 清仓：holders 2→1（w1 渣 50），exDust 1→0
        { op: 'processTick', tick: t('w3', 'sell', 5000, 0.05, 106, 1), opts: { emitFactors: false } },
        { op: 'buildFactorMap', token: tokenDust, now: T0 + 8000, expectId: 'f5' },
        { op: 'getTokenState', token: tokenDust, fields: STATE_FIELDS_POST_TICK, expectId: 's2' },
        // holderDustBnb:0 → 退化为 holders；10 尘钱包 + 1 大钱包
        { op: 'registerToken', instance: 'faDust0', token: '0xd0', info: { createdAtMs: T0, totalSupply: 1e9 } },
        {
            op: 'processTick', instance: 'faDust0', tick: tick('0xd0', {
                trade_type: 'buy', trader_address: 'wbig', sender_address: 'wbig',
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.05, token_amount: 5000,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xd0a', log_index: 1,
            }), opts: { emitFactors: false },
        },
    ];
    for (let i = 1; i <= 10; i++) {
        ops.push({
            op: 'processTick', instance: 'faDust0', tick: tick('0xd0', {
                trade_type: 'buy', trader_address: 'ws' + i, sender_address: 'ws' + i,
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.0015, token_amount: 150,
                block_number: 100 + i, timestamp: T0 + 1000 + i, tx_hash: '0xd0s' + i, log_index: 1,
            }), opts: { emitFactors: false },
        });
    }
    ops.push(
        { op: 'buildFactorMap', instance: 'faDust0', token: '0xd0', now: T0 + 13000, expectId: 'fDust0' },
        // holderDustBnb: NaN → >0 假 → 不固化不重扫 → exDust ≡ holders
        { op: 'registerToken', instance: 'faDustNaN', token: '0xdnan', info: { createdAtMs: T0, totalSupply: 1e9 } },
        {
            op: 'processTick', instance: 'faDustNaN', tick: tick('0xdnan', {
                trade_type: 'buy', trader_address: 'wbig', sender_address: 'wbig',
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.05, token_amount: 5000,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xdna', log_index: 1,
            }), opts: { emitFactors: false },
        },
        {
            op: 'processTick', instance: 'faDustNaN', tick: tick('0xdnan', {
                trade_type: 'buy', trader_address: 'ws1', sender_address: 'ws1',
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.0015, token_amount: 150,
                block_number: 101, timestamp: T0 + 2000, tx_hash: '0xdns', log_index: 1,
            }), opts: { emitFactors: false },
        },
        { op: 'getTokenState', instance: 'faDustNaN', token: '0xdnan', fields: ['_holderDustTokens', 'holderCountExDust', 'holderCount'], expectId: 'sDustNaN' },
        { op: 'buildFactorMap', instance: 'faDustNaN', token: '0xdnan', now: T0 + 3000, expectId: 'fDustNaN' },
        // 无可靠价退化：全行 bnb<minPriceUpdateBnb → _holderDustTokens=0 → exDust≡holders
        { op: 'useInstance', instance: 'default' },
        { op: 'registerToken', token: '0xcost', info: { createdAtMs: T0, totalSupply: 1e9 } },
        {
            op: 'processTick', tick: tick('0xcost', {
                trade_type: 'buy', trader_address: 'wc1', sender_address: 'wc1',
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.0015, token_amount: 300,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xc1', log_index: 1,
            }), opts: { emitFactors: false },
        },
        {
            op: 'processTick', tick: tick('0xcost', {
                trade_type: 'buy', trader_address: 'wc2', sender_address: 'wc2',
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.0015, token_amount: 150,
                block_number: 101, timestamp: T0 + 2000, tx_hash: '0xc2', log_index: 1,
            }), opts: { emitFactors: false },
        },
        { op: 'getTokenState', token: '0xcost', fields: ['_holderDustTokens', 'holderCount', 'holderCountExDust', '_relFirstPriceBnb'], expectId: 'sCost' },
        { op: 'buildFactorMap', token: '0xcost', now: T0 + 3000, expectId: 'fCost' },
        // defer 乱序：token 0xdeferhold (default holderDustBnb=0.015)
        { op: 'registerToken', token: '0xdeferhold', info: { createdAtMs: T0, totalSupply: 1e9 } },
        {
            op: 'processTick', tick: tick('0xdeferhold', {
                trade_type: 'buy', trader_address: '0xdh1', sender_address: null,
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.05, token_amount: 5000,
                block_number: 300, timestamp: T0 + 1000, tx_hash: '0xdh1', log_index: 1,
            }), opts: { emitFactors: false, deferWallet: true },
        },
        {
            op: 'processTick', tick: tick('0xdeferhold', {
                trade_type: 'buy', trader_address: '0xdh2', sender_address: null,
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.01, token_amount: 1000,
                block_number: 301, timestamp: T0 + 2000, tx_hash: '0xdh2', log_index: 2,
            }), opts: { emitFactors: false, deferWallet: true },
        },
        {
            op: 'processTick', tick: tick('0xdeferhold', {
                trade_type: 'sell', trader_address: '0xdh1', sender_address: null,
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.01, token_amount: 4000,
                block_number: 302, timestamp: T0 + 3000, tx_hash: '0xdh3', log_index: 3,
            }), opts: { emitFactors: false, deferWallet: true },
        },
        {
            op: 'applyWalletTick', tick: tick('0xdeferhold', {
                trade_type: 'sell', trader_address: '0xdh1', sender_address: '0xdh1',
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.01, token_amount: 4000,
                block_number: 302, timestamp: T0 + 3000, tx_hash: '0xdh3', log_index: 3,
            }), opts: { emitFactors: false },
        },
        {
            op: 'applyWalletTick', tick: tick('0xdeferhold', {
                trade_type: 'buy', trader_address: '0xdh1', sender_address: '0xdh1',
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.05, token_amount: 5000,
                block_number: 300, timestamp: T0 + 1000, tx_hash: '0xdh1', log_index: 1,
            }), opts: { emitFactors: false },
        },
        {
            op: 'applyWalletTick', tick: tick('0xdeferhold', {
                trade_type: 'buy', trader_address: '0xdh2', sender_address: '0xdh2',
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.01, token_amount: 1000,
                block_number: 301, timestamp: T0 + 2000, tx_hash: '0xdh2', log_index: 2,
            }), opts: { emitFactors: false },
        },
        { op: 'buildFactorMap', token: '0xdeferhold', now: T0 + 4000, expectId: 'fDeferHold' },
        // F: 首可靠价晚到 → 冻结 T 并全 map 重扫纠正（先尘行 T=0，后可靠行触发重扫）
        { op: 'registerToken', token: '0xrescan', info: { createdAtMs: T0, totalSupply: 1e9 } },
        {
            op: 'processTick', tick: tick('0xrescan', {
                trade_type: 'buy', trader_address: 'wr1', sender_address: 'wr1',
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.0015, token_amount: 150,
                block_number: 500, timestamp: T0 + 1000, tx_hash: '0xrs1', log_index: 1,
            }), opts: { emitFactors: false },
        },
        { op: 'buildFactorMap', token: '0xrescan', now: T0 + 2000, expectId: 'fRescanBefore' },
        {
            op: 'processTick', tick: tick('0xrescan', {
                trade_type: 'buy', trader_address: 'wr2', sender_address: 'wr2',
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.05, token_amount: 5000,
                block_number: 501, timestamp: T0 + 3000, tx_hash: '0xrs2', log_index: 2,
            }), opts: { emitFactors: false },
        },
        { op: 'getTokenState', token: '0xrescan', fields: ['_holderDustTokens', 'holderCount', 'holderCountExDust'], expectId: 'sRescan' },
        { op: 'buildFactorMap', token: '0xrescan', now: T0 + 4000, expectId: 'fRescanAfter' },
        // 默认 holderDustBnb=0.015：T=0.015/1e-5=1500；1000 token 尘钱包不计
        { op: 'registerToken', instance: 'faDustDefault', token: '0xddef', info: { createdAtMs: T0, totalSupply: 1e9 } },
        {
            op: 'processTick', instance: 'faDustDefault', tick: tick('0xddef', {
                trade_type: 'buy', trader_address: 'wbig', sender_address: 'wbig',
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.05, token_amount: 5000,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xdd1', log_index: 1,
            }), opts: { emitFactors: false },
        },
        {
            op: 'processTick', instance: 'faDustDefault', tick: tick('0xddef', {
                trade_type: 'buy', trader_address: 'wsmall', sender_address: 'wsmall',
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.01, token_amount: 1000,
                block_number: 101, timestamp: T0 + 2000, tx_hash: '0xdd2', log_index: 2,
            }), opts: { emitFactors: false },
        },
        { op: 'getTokenState', instance: 'faDustDefault', token: '0xddef', fields: ['_holderDustTokens', 'holderCount', 'holderCountExDust'], expectId: 'sDustDefault' },
        { op: 'buildFactorMap', instance: 'faDustDefault', token: '0xddef', now: T0 + 3000, expectId: 'fDustDefault' },
        // fresh 注入三态：先 setFreshWalletProfiles(null)（空集=全 fresh）
        { op: 'setFreshWalletProfiles', winrates: null, expectId: 'freshNull' },
        { op: 'registerToken', token: '0xfresh1', info: { createdAtMs: T0, totalSupply: 1e9 } },
        {
            op: 'processTick', tick: tick('0xfresh1', {
                trade_type: 'buy', trader_address: 'wfresh', sender_address: 'wfresh',
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.05, token_amount: 2000,
                block_number: 400, timestamp: T0 + 1000, tx_hash: '0xf1', log_index: 1,
            }), opts: { emitFactors: false },
        },
        { op: 'buildFactorMap', token: '0xfresh1', now: T0 + 2000, expectId: 'fFresh1' },
        { op: 'getTokenState', token: '0xfresh1', fields: ['_allHoldTokens', '_freshHoldTokens'], expectId: 'sFresh1' },
        // winrate 0 / 0.4 / NaN / null（Number||0）
        { op: 'setFreshWalletProfiles', winrates: [['0x2222', 0], ['0x3333', 0.4], ['0x4444', NaN], ['0x5555', null]] },
        { op: 'registerToken', token: '0xfresh2', info: { createdAtMs: T0, totalSupply: 1e9 } },
        {
            op: 'processTick', tick: tick('0xfresh2', {
                trade_type: 'buy', trader_address: '0x1111', sender_address: '0x1111',
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.01, token_amount: 1000,
                block_number: 400, timestamp: T0 + 1000, tx_hash: '0xf2a', log_index: 1,
            }), opts: { emitFactors: false },
        },
        {
            op: 'processTick', tick: tick('0xfresh2', {
                trade_type: 'buy', trader_address: '0x3333', sender_address: '0x3333',
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.02, token_amount: 2000,
                block_number: 401, timestamp: T0 + 2000, tx_hash: '0xf2b', log_index: 2,
            }), opts: { emitFactors: false },
        },
        {
            op: 'processTick', tick: tick('0xfresh2', {
                trade_type: 'buy', trader_address: '0x2222', sender_address: '0x2222',
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.03, token_amount: 3000,
                block_number: 402, timestamp: T0 + 3000, tx_hash: '0xf2c', log_index: 3,
            }), opts: { emitFactors: false },
        },
        {
            op: 'processTick', tick: tick('0xfresh2', {
                trade_type: 'buy', trader_address: '0x4444', sender_address: '0x4444',
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.01, token_amount: 1000,
                block_number: 403, timestamp: T0 + 3500, tx_hash: '0xf2d', log_index: 4,
            }), opts: { emitFactors: false },
        },
        {
            op: 'processTick', tick: tick('0xfresh2', {
                trade_type: 'buy', trader_address: '0x5555', sender_address: '0x5555',
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.01, token_amount: 1000,
                block_number: 404, timestamp: T0 + 3750, tx_hash: '0xf2e', log_index: 5,
            }), opts: { emitFactors: false },
        },
        { op: 'buildFactorMap', token: '0xfresh2', now: T0 + 4000, expectId: 'fFresh2' },
        { op: 'getTokenState', token: '0xfresh2', fields: ['_allHoldTokens', '_freshHoldTokens', '_walletNetTokens'], expectId: 'sFresh2' },
        // 大小写 quirk：_isFreshWallet 用原始 walletAddr 查小写键 Map
        { op: 'setFreshWalletProfiles', winrates: [['0xabc', 0.5]] },
        { op: 'registerToken', token: '0xfresh3', info: { createdAtMs: T0, totalSupply: 1e9 } },
        {
            op: 'processTick', tick: tick('0xfresh3', {
                trade_type: 'buy', trader_address: '0xABC', sender_address: '0xABC',
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.01, token_amount: 1000,
                block_number: 400, timestamp: T0 + 1000, tx_hash: '0xf3a', log_index: 1,
            }), opts: { emitFactors: false },
        },
        {
            op: 'processTick', tick: tick('0xfresh3', {
                trade_type: 'buy', trader_address: '0xabc', sender_address: '0xabc',
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.02, token_amount: 1000,
                block_number: 401, timestamp: T0 + 2000, tx_hash: '0xf3b', log_index: 2,
            }), opts: { emitFactors: false },
        },
        { op: 'buildFactorMap', token: '0xfresh3', now: T0 + 3000, expectId: 'fFresh3' },
        { op: 'getTokenState', token: '0xfresh3', fields: ['_allHoldTokens', '_freshHoldTokens', '_walletNetTokens'], expectId: 'sFresh3' },
    );
    return mkDef('fa-t4a-holders-001', {
        description: 'holders/holdersExDust/freshWalletHoldPct：跨 0、tokenAmount=0、卖剩渣、首可靠价冻结重扫、holderDustBnb 0/0.015/NaN、无可靠价退化、defer 乱序、fresh 未注入/null/空 map/winrate 0/0.5/大小写 quirk',
        config: cfgDust,
        ops,
        notes: 'default 实例 holderDustBnb=0.002；fresh 为模块级共享，按顺序先测未注入（null）再注入各态',
    });
}

/* 7. sybil-001：holdersExSybil 三态 + resetShared */
function buildSybil001() {
    const token = '0xsyb';
    const ops = [
        { op: 'registerToken', token, info: { createdAtMs: T0, totalSupply: 1e9 } },
        { op: 'setSybilClustersForTest', wallets: null, expectId: 'setNull' },
        { op: 'processTick', tick: tick(token, { trade_type: 'buy', trader_address: '0xAAA', sender_address: '0xAAA', bnb_amount: 0.01, token_amount: 1000, block_number: 100, timestamp: T0 + 1000, tx_hash: '0xs1', log_index: 1 }), opts: { emitFactors: false } },
        { op: 'processTick', tick: tick(token, { trade_type: 'buy', trader_address: '0xbbb', sender_address: '0xbbb', bnb_amount: 0.01, token_amount: 2000, block_number: 101, timestamp: T0 + 2000, tx_hash: '0xs2', log_index: 2 }), opts: { emitFactors: false } },
        { op: 'processTick', tick: tick(token, { trade_type: 'buy', trader_address: '0xccc', sender_address: '0xccc', bnb_amount: 0.01, token_amount: 3000, block_number: 102, timestamp: T0 + 3000, tx_hash: '0xs3', log_index: 3 }), opts: { emitFactors: false } },
        { op: 'processTick', tick: tick(token, { trade_type: 'buy', trader_address: '0xddd', sender_address: '0xddd', bnb_amount: 0.01, token_amount: 500, block_number: 103, timestamp: T0 + 4000, tx_hash: '0xs4', log_index: 4 }), opts: { emitFactors: false } },
        { op: 'processTick', tick: tick(token, { trade_type: 'sell', trader_address: '0xddd', sender_address: '0xddd', bnb_amount: 0.01, token_amount: 500, block_number: 104, timestamp: T0 + 5000, tx_hash: '0xs5', log_index: 5 }), opts: { emitFactors: false } },
        { op: 'buildFactorMap', token, now: T0 + 6000, expectId: 'fNull' },
        { op: 'setSybilClustersForTest', wallets: [] },
        { op: 'buildFactorMap', token, now: T0 + 6000, expectId: 'fEmpty' },
        { op: 'setSybilClustersForTest', wallets: ['0xaaa', '0xbbb'] },
        { op: 'buildFactorMap', token, now: T0 + 6000, expectId: 'fTwo' },
        { op: 'setSybilClustersForTest', wallets: ['0xaaa', '0xbbb', '0xddd'] },
        { op: 'buildFactorMap', token, now: T0 + 6000, expectId: 'fThree' },
        { op: 'getTokenState', token, fields: ['holderCount', 'holderCountExDust', '_walletNetTokens'], expectId: 'state' },
        { op: 'resetShared', expectId: 'reset' },
        // resetShared 后新实例：sybil 恢复 null（不扣减）、fresh 回到未注入(null)
        { op: 'newFa', instance: 'faC', config: cfg(), clockNowMs: T0 },
        { op: 'registerToken', instance: 'faC', token: '0xsybc', info: { createdAtMs: T0, totalSupply: 1e9 } },
        {
            op: 'processTick', instance: 'faC', tick: tick('0xsybc', {
                trade_type: 'buy', trader_address: '0xAAA', sender_address: '0xAAA',
                bnb_amount: 0.01, token_amount: 1000, price_bnb: 1e-5, price_usd: 0.006,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xsc1', log_index: 1,
            }), opts: { emitFactors: false },
        },
        {
            op: 'processTick', instance: 'faC', tick: tick('0xsybc', {
                trade_type: 'buy', trader_address: '0xbbb', sender_address: '0xbbb',
                bnb_amount: 0.01, token_amount: 2000, price_bnb: 1e-5, price_usd: 0.006,
                block_number: 101, timestamp: T0 + 2000, tx_hash: '0xsc2', log_index: 2,
            }), opts: { emitFactors: false },
        },
        { op: 'buildFactorMap', instance: 'faC', token: '0xsybc', now: T0 + 6000, expectId: 'fReset' },
        { op: 'getPreFilterSkipped', instance: 'faC', expectId: 'pf' },
    ];
    return mkDef('fa-t4a-sybil-001', {
        description: 'holdersExSybil 三态：roster null/空/非空（正净持仓匹配小写键；负/零净不扣；大小写键）；resetShared 后新实例 sybil null/fresh 未注入恢复',
        ops,
        notes: 'resetShared 在 JS 侧通过公开 setter 清旧模块 sybil/rosters/fresh 并 reload FA 供后续新实例；只在新实例上断言 reset 后语义（避免 JS 无法 un-inject 旧实例 fresh 的局限）',
    });
}

/* 8. wash-001：washWalletCount 边界/双向/两阶段/空钱包 */
function buildWash001() {
    const token = '0xwash';
    const tokD = '0xwashdefer';
    const w = (addr, trade, bnb, blk, li, extra = {}) => tick(token, Object.assign({
        trade_type: trade, trader_address: addr, sender_address: addr,
        price_bnb: 1e-6, price_usd: 0.0006, bnb_amount: bnb, token_amount: 10000,
        block_number: blk, timestamp: T0 + blk * 10, tx_hash: '0xw' + blk, log_index: li,
    }, extra));
    const ops = [
        { op: 'registerToken', token, info: { createdAtMs: T0, totalSupply: 1e9 } },
        { op: 'processTick', tick: w('0xw1', 'buy', 0.019999, 100, 1), opts: { emitFactors: false } },
        { op: 'processTick', tick: w('0xw1', 'sell', 0.02, 101, 2), opts: { emitFactors: false } },
        { op: 'buildFactorMap', token, now: T0 + 2000, expectId: 'f1' },
        { op: 'getTokenState', token, fields: ['_washDirs'], expectId: 's1' },
        { op: 'processTick', tick: w('0xw1', 'buy', 0.02, 102, 3), opts: { emitFactors: false } },
        { op: 'processTick', tick: w('0xw2', 'buy', 0.05, 103, 4), opts: { emitFactors: false } },
        { op: 'processTick', tick: w('0xw2', 'sell', 0.05, 104, 5), opts: { emitFactors: false } },
        { op: 'processTick', tick: w('0xw3', 'buy', 0.04, 105, 6), opts: { emitFactors: false } },
        { op: 'processTick', tick: w('0xw4', 'sell', 0.04, 106, 7), opts: { emitFactors: false } },
        { op: 'processTick', tick: w('0xw2', 'buy', 0.02, 107, 8), opts: { emitFactors: false } },
        { op: 'buildFactorMap', token, now: T0 + 3000, expectId: 'f2' },
        { op: 'getTokenState', token, fields: ['_washDirs'], expectId: 's2' },
        // walletAddr null 行：不记方向
        { op: 'processTick', tick: without(w(null, 'buy', 0.05, 108, 9), ['trader_address', 'sender_address']), opts: { emitFactors: false } },
        { op: 'buildFactorMap', token, now: T0 + 4000, expectId: 'f3' },
        { op: 'getTokenState', token, fields: ['_washDirs'], expectId: 's3' },
        // defer 两阶段
        { op: 'registerToken', token: tokD, info: { createdAtMs: T0, totalSupply: 1e9 } },
        {
            op: 'processTick', tick: tick(tokD, {
                trade_type: 'buy', trader_address: '0xaggrouter', sender_address: null,
                price_bnb: 1e-6, price_usd: 0.0006, bnb_amount: 0.03, token_amount: 10000,
                block_number: 200, timestamp: T0 + 1000, tx_hash: '0xwd1', log_index: 1,
            }), opts: { emitFactors: false, deferWallet: true },
        },
        { op: 'buildFactorMap', token: tokD, now: T0 + 1500, expectId: 'fD1' },
        {
            op: 'applyWalletTick', tick: tick(tokD, {
                trade_type: 'buy', trader_address: '0xaggrouter', sender_address: '0xreal1',
                price_bnb: 1e-6, price_usd: 0.0006, bnb_amount: 0.03, token_amount: 10000,
                block_number: 200, timestamp: T0 + 1000, tx_hash: '0xwd1', log_index: 1,
            }), opts: { emitFactors: false },
        },
        { op: 'buildFactorMap', token: tokD, now: T0 + 1600, expectId: 'fD2' },
        {
            op: 'applyWalletTick', tick: tick(tokD, {
                trade_type: 'sell', trader_address: '0xaggrouter', sender_address: '0xreal1',
                price_bnb: 1e-6, price_usd: 0.0006, bnb_amount: 0.02, token_amount: 10000,
                block_number: 200, timestamp: T0 + 1000, tx_hash: '0xwd1', log_index: 1,
            }), opts: { emitFactors: false },
        },
        {
            op: 'applyWalletTick', tick: tick(tokD, {
                trade_type: 'sell', trader_address: '0xaggrouter', sender_address: '0xreal1',
                price_bnb: 1e-6, price_usd: 0.0006, bnb_amount: 0.02, token_amount: 10000,
                block_number: 200, timestamp: T0 + 1000, tx_hash: '0xwd1', log_index: 1,
            }), opts: { emitFactors: false },
        },
        { op: 'buildFactorMap', token: tokD, now: T0 + 1800, expectId: 'fD3' },
        { op: 'getTokenState', token: tokD, fields: ['_washDirs', '_totalTrades'], expectId: 'sD' },
    ];
    return mkDef('fa-t4a-wash-001', {
        description: 'washWalletCount：0.019999 vs 0.02 边界、单边/双边、重复幂等、walletAddr null 不记、defer 价格段跳过/wallet 段补跑；_washDirs $jsMap',
        ops,
    });
}

/* 9. accum-001：lifetime/prune 复流/双实例隔离/两阶段计数/circTokens/age 0/负龄/buyCountRatio */
function buildAccum001() {
    const token = '0xacc';
    const cfgPrune = cfg({ fourmemeWs: { maxTrackedTokens: 300, factorParams: { substantialTickBnb: 0 } } });
    const ops = [
        { op: 'registerToken', token, info: { createdAtMs: T0, totalSupply: 1e9 } },
        {
            op: 'processTick', tick: tick(token, {
                trade_type: 'buy', trader_address: '0xa1', sender_address: '0xa1',
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.01, token_amount: 1000,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xac1', log_index: 1,
            }), opts: { emitFactors: false },
        },
        {
            op: 'processTick', tick: tick(token, {
                trade_type: 'buy', trader_address: '0xa2', sender_address: '0xa2',
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.02, token_amount: 2000,
                block_number: 101, timestamp: T0 + 2000, tx_hash: '0xac2', log_index: 2,
            }), opts: { emitFactors: false },
        },
        {
            op: 'processTick', tick: tick(token, {
                trade_type: 'sell', trader_address: '0xa1', sender_address: '0xa1',
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.005, token_amount: 500,
                block_number: 102, timestamp: T0 + 3000, tx_hash: '0xac3', log_index: 3,
            }), opts: { emitFactors: false },
        },
        {
            op: 'processTick', tick: tick(token, {
                trade_type: 'buy', trader_address: '0xa3', sender_address: '0xa3',
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.015, token_amount: 1500,
                block_number: 103, timestamp: T0 + 4000, tx_hash: '0xac4', log_index: 4,
            }), opts: { emitFactors: false },
        },
        {
            op: 'processTick', tick: tick(token, {
                trade_type: 'sell', trader_address: '0xa2', sender_address: '0xa2',
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.002, token_amount: 200,
                block_number: 104, timestamp: T0 + 5000, tx_hash: '0xac5', log_index: 5,
            }), opts: { emitFactors: false },
        },
        { op: 'buildFactorMap', token, now: T0 + 10000, expectId: 'f1' },
        { op: 'getTokenState', token, fields: STATE_FIELDS_POST_TICK, expectId: 'state1' },
        { op: 'getInstanceState', expectId: 'inst1' },
        // 两阶段：价格段后 tradeCount 已增、sinceLaunchTrades 滞后
        { op: 'registerToken', token: '0xacc2', info: { createdAtMs: T0, totalSupply: 1e9 } },
        {
            op: 'processTick', tick: tick('0xacc2', {
                trade_type: 'buy', trader_address: '0xb1', sender_address: null,
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.03, token_amount: 1000,
                block_number: 110, timestamp: T0 + 1000, tx_hash: '0xad1', log_index: 1,
            }), opts: { emitFactors: false, deferWallet: true },
        },
        { op: 'buildFactorMap', token: '0xacc2', now: T0 + 2000, expectId: 'fLag' },
        {
            op: 'applyWalletTick', tick: tick('0xacc2', {
                trade_type: 'buy', trader_address: '0xb1', sender_address: '0xb1',
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.03, token_amount: 1000,
                block_number: 110, timestamp: T0 + 1000, tx_hash: '0xad1', log_index: 1,
            }), opts: { emitFactors: false },
        },
        { op: 'buildFactorMap', token: '0xacc2', now: T0 + 2000, expectId: 'fBoth' },
        { op: 'getStats', expectId: 'statsDeferred' },
        // age 0 / 负龄 → tradesPerSecSinceLaunch null
        { op: 'registerToken', token: '0xage0', info: { createdAtMs: T0, totalSupply: 1e9 } },
        { op: 'buildFactorMap', token: '0xage0', now: T0, expectId: 'fAge0' },
        { op: 'registerToken', token: '0xageneg', info: { createdAtMs: T0 + 5000, totalSupply: 1e9 } },
        { op: 'buildFactorMap', token: '0xageneg', now: T0, expectId: 'fAgeNeg' },
        // 双实例隔离（同 SharedFaState）
        { op: 'newFa', instance: 'faA', config: cfg(), clockNowMs: T0 },
        { op: 'newFa', instance: 'faB', config: cfg(), clockNowMs: T0 },
        { op: 'registerToken', instance: 'faA', token: '0xiso', info: { createdAtMs: T0, totalSupply: 1e9 } },
        { op: 'registerToken', instance: 'faB', token: '0xiso', info: { createdAtMs: T0, totalSupply: 1e9 } },
        {
            op: 'processTick', instance: 'faA', tick: tick('0xiso', {
                trade_type: 'buy', trader_address: '0xi1', sender_address: '0xi1',
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.02, token_amount: 1000,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xis1', log_index: 1,
            }), opts: { emitFactors: false },
        },
        {
            op: 'processTick', instance: 'faB', tick: tick('0xiso', {
                trade_type: 'buy', trader_address: '0xi2', sender_address: '0xi2',
                price_bnb: 2e-5, price_usd: 0.012, bnb_amount: 0.03, token_amount: 2000,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xis2', log_index: 1,
            }), opts: { emitFactors: false },
        },
        { op: 'buildFactorMap', instance: 'faA', token: '0xiso', now: T0 + 5000, expectId: 'fA' },
        { op: 'buildFactorMap', instance: 'faB', token: '0xiso', now: T0 + 5000, expectId: 'fB' },
        { op: 'getInstanceState', instance: 'faA', expectId: 'instA' },
        { op: 'getInstanceState', instance: 'faB', expectId: 'instB' },
        // prune 复流：重挂 _tradedBlockPrices/_tradedBlockCount；lifetime 留存
        { op: 'newFa', instance: 'faReflow', config: cfgPrune, clockNowMs: T0 },
        { op: 'registerToken', instance: 'faReflow', token: '0xref', info: { createdAtMs: T0, totalSupply: 1e9 } },
        {
            op: 'processTick', instance: 'faReflow', tick: tick('0xref', {
                trade_type: 'buy', trader_address: '0xr1', sender_address: '0xr1',
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.01, token_amount: 1000,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xrf1', log_index: 1,
            }), opts: { emitFactors: false },
        },
        {
            op: 'processTick', instance: 'faReflow', tick: tick('0xref', {
                trade_type: 'buy', trader_address: '0xr2', sender_address: '0xr2',
                price_bnb: 1.1e-5, price_usd: 0.0066, bnb_amount: 0.01, token_amount: 1000,
                block_number: 101, timestamp: T0 + 2000, tx_hash: '0xrf2', log_index: 2,
            }), opts: { emitFactors: false },
        },
        { op: 'getTokenState', instance: 'faReflow', token: '0xref', fields: ['_tradedBlockPrices', '_tradedBlockCount', '_circTokens'], expectId: 'stBeforePrune' },
        { op: 'pruneStaleTokens', instance: 'faReflow', maxAgeMs: 1000, heldTokens: [], nowMs: T0 + 10000, expectId: 'prune1' },
        { op: 'getTokenState', instance: 'faReflow', token: '0xref', fields: ['createdAtMs'], expectId: 'stPruned' },
        { op: 'getInstanceState', instance: 'faReflow', expectId: 'instPruned' },
        {
            op: 'processTick', instance: 'faReflow', tick: tick('0xref', {
                trade_type: 'buy', trader_address: '0xr3', sender_address: '0xr3',
                price_bnb: 1.2e-5, price_usd: 0.0072, bnb_amount: 0.01, token_amount: 1000,
                block_number: 200, timestamp: T0 + 5000, tx_hash: '0xrf3', log_index: 3,
            }), opts: { emitFactors: false },
        },
        { op: 'getTokenState', instance: 'faReflow', token: '0xref', fields: ['registered', 'createdAtMs', 'tickCount', '_tradedBlockPrices', '_tradedBlockCount'], expectId: 'stReflowAuto' },
        { op: 'buildFactorMap', instance: 'faReflow', token: '0xref', now: T0 + 6000, expectId: 'fReflowAuto' },
        {
            op: 'registerToken', instance: 'faReflow', token: '0xref',
            info: { createdAtMs: T0, totalSupply: 1e9, symbol: 'REF' },
            expectId: 'regReflow',
        },
        { op: 'getTokenState', instance: 'faReflow', token: '0xref', fields: ['registered', 'createdAtMs', 'tickCount', '_tradedBlockPrices', '_tradedBlockCount'], expectId: 'stReflowRegistered' },
        { op: 'getInstanceState', instance: 'faReflow', expectId: 'instReflowFinal' },
        { op: 'buildFactorMap', instance: 'faReflow', token: '0xref', now: T0 + 60000, expectId: 'fReflowRegistered' },
        // 复流直接 re-register（无中间 auto-state tick）：旧链/旧 count 原样重挂
        { op: 'registerToken', instance: 'faReflow', token: '0xref2', info: { createdAtMs: T0, totalSupply: 1e9 } },
        {
            op: 'processTick', instance: 'faReflow', tick: tick('0xref2', {
                trade_type: 'buy', trader_address: '0xr21', sender_address: '0xr21',
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.01, token_amount: 1000,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xrf21', log_index: 1,
            }), opts: { emitFactors: false },
        },
        {
            op: 'processTick', instance: 'faReflow', tick: tick('0xref2', {
                trade_type: 'buy', trader_address: '0xr22', sender_address: '0xr22',
                price_bnb: 1.1e-5, price_usd: 0.0066, bnb_amount: 0.01, token_amount: 1000,
                block_number: 101, timestamp: T0 + 2000, tx_hash: '0xrf22', log_index: 2,
            }), opts: { emitFactors: false },
        },
        { op: 'pruneStaleTokens', instance: 'faReflow', maxAgeMs: 1000, heldTokens: [], nowMs: T0 + 10000, expectId: 'prune2' },
        { op: 'registerToken', instance: 'faReflow', token: '0xref2', info: { createdAtMs: T0, totalSupply: 1e9 } },
        { op: 'getTokenState', instance: 'faReflow', token: '0xref2', fields: ['registered', 'createdAtMs', '_tradedBlockPrices', '_tradedBlockCount'], expectId: 'stReflow2' },
        { op: 'getInstanceState', instance: 'faReflow', expectId: 'instReflow2' },
    ];
    return mkDef('fa-t4a-accum-001', {
        description: '买卖混排 lifetime*/tradeCount/_totalTrades/buyCountRatioPct/tradesPerSecSinceLaunch/_circTokens；prune 后复流 register 重挂块链（Q16 边界）+ lifetime 留存；双实例隔离；龄 0/负龄 null',
        ops,
        notes: 'faReflow 使用 substantialTickBnb:0 避免 T4b _recentCum 写点干扰；prune 后自动建 state 的新块链被 register 重挂的旧块链覆盖（JS 事实，Q16）',
    });
}

/* 10. grad-001：毕业进度四路径 + noteGraduation 学习 */
function buildGrad001() {
    const ops = [
        // four.meme 72 路径（patchTokenState 复现 seededState）
        { op: 'registerToken', token: '0xfm1', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' } },
        { op: 'patchTokenState', token: '0xfm1', fields: { firstTickAt: T0 + 5000, _relFirstPriceBnb: 1e-8, _relPriceBnb: 1e-8 } },
        { op: 'buildFactorMap', token: '0xfm1', now: T0 + 60000, expectId: 'fFm1' },
        { op: 'registerToken', token: '0xfm2', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' } },
        { op: 'patchTokenState', token: '0xfm2', fields: { _relPriceBnb: 0 } },
        { op: 'buildFactorMap', token: '0xfm2', now: T0 + 60000, expectId: 'fFm2' },
        { op: 'registerToken', token: '0xfm3', info: { createdAtMs: T0, totalSupply: 0, platform: 'fourmeme' } },
        { op: 'patchTokenState', token: '0xfm3', fields: { _relPriceBnb: 1e-8 } },
        { op: 'buildFactorMap', token: '0xfm3', now: T0 + 60000, expectId: 'fFm3' },
        // flap 资金口径累积
        { op: 'registerToken', token: '0xflap1', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' } },
        {
            op: 'processTick', tick: tick('0xflap1', {
                trade_type: 'buy', trader_address: '0xf1', sender_address: '0xf1',
                price_bnb: 5e-9, price_usd: 3e-6, bnb_amount: 16.3246, token_amount: 1000,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xgr1', log_index: 1,
            }), opts: { emitFactors: false },
        },
        { op: 'buildFactorMap', token: '0xflap1', now: T0 + 2000, expectId: 'fFlap1' },
        {
            op: 'processTick', tick: tick('0xflap1', {
                trade_type: 'sell', trader_address: '0xf2', sender_address: '0xf2',
                price_bnb: 5e-9, price_usd: 3e-6, bnb_amount: 1.0, token_amount: 1000,
                block_number: 101, timestamp: T0 + 2000, tx_hash: '0xgr2', log_index: 2,
            }), opts: { emitFactors: false },
        },
        { op: 'buildFactorMap', token: '0xflap1', now: T0 + 3000, expectId: 'fFlap2' },
        { op: 'getTokenState', token: '0xflap1', fields: ['poolInflowBnb', 'platform', 'quoteToken', 'graduated'], expectId: 'stFlap1' },
        // BNB 盘 noteGraduation 学习（null 键 write-once）
        { op: 'registerToken', token: '0xflapb', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' } },
        {
            op: 'processTick', tick: tick('0xflapb', {
                trade_type: 'buy', trader_address: '0xfb', sender_address: '0xfb',
                price_bnb: 5e-9, price_usd: 3e-6, bnb_amount: 15.9, token_amount: 1000,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xgb1', log_index: 1,
            }), opts: { emitFactors: false },
        },
        { op: 'noteGraduation', token: '0xflapb', fundsBnb: 15.9, quoteToken: null },
        { op: 'noteGraduation', token: '0xflapb', fundsBnb: 20, quoteToken: null },
        { op: 'buildFactorMap', token: '0xflapb', now: T0 + 2000, expectId: 'fFlapB' },
        { op: 'getTokenState', token: '0xflapb', fields: ['graduated', 'poolInflowBnb'], expectId: 'stFlapB' },
        // quote 盘学习：大小写归一；write-once；未学 quote 回落全局
        { op: 'registerToken', token: '0xflapq', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' } },
        {
            op: 'processTick', tick: tick('0xflapq', {
                trade_type: 'buy', trader_address: '0xfq', sender_address: '0xfq',
                price_bnb: 5e-9, price_usd: 3e-6, bnb_amount: 10, token_amount: 1000,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xga1', log_index: 1,
                quote_token: '0xQUOTE_Q',
            }), opts: { emitFactors: false },
        },
        { op: 'noteGraduation', token: '0xflapq', fundsBnb: 16.2, quoteToken: '0xQUOTE_Q' },
        { op: 'noteGraduation', token: '0xflapq', fundsBnb: 25, quoteToken: '0xquote_q' },
        { op: 'buildFactorMap', token: '0xflapq', now: T0 + 2000, expectId: 'fFlapQ' },
        { op: 'getTokenState', token: '0xflapq', fields: ['graduated', 'quoteToken', 'platform', 'poolInflowBnb'], expectId: 'stFlapQ' },
        { op: 'registerToken', token: '0xflapq2', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' } },
        {
            op: 'processTick', tick: tick('0xflapq2', {
                trade_type: 'buy', trader_address: '0xfq2', sender_address: '0xfq2',
                price_bnb: 5e-9, price_usd: 3e-6, bnb_amount: 10, token_amount: 1000,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xga2', log_index: 1,
                quote_token: '0xquote_r',
            }), opts: { emitFactors: false },
        },
        { op: 'buildFactorMap', token: '0xflapq2', now: T0 + 2000, expectId: 'fFlapQ2' },
        { op: 'getTokenState', token: '0xflapq2', fields: ['graduated', 'quoteToken', 'platform', 'poolInflowBnb'], expectId: 'stFlapQ2' },
        // noteGraduation 非 flap / 缺失 state / funds null/0/负
        { op: 'noteGraduation', token: '0xfm1', fundsBnb: 24.9, quoteToken: null },
        { op: 'getTokenState', token: '0xfm1', fields: ['graduated'], expectId: 'stFmGrad' },
        { op: 'noteGraduation', token: '0xnostate', fundsBnb: 15.9, quoteToken: null, expectId: 'gradNoState' },
        { op: 'registerToken', token: '0xflapnull', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' } },
        { op: 'noteGraduation', token: '0xflapnull', fundsBnb: null, quoteToken: '0xqnull' },
        { op: 'noteGraduation', token: '0xflapnull', fundsBnb: 0, quoteToken: '0xqzero' },
        { op: 'noteGraduation', token: '0xflapnull', fundsBnb: -1, quoteToken: '0xqneg' },
        { op: 'getTokenState', token: '0xflapnull', fields: ['graduated'], expectId: 'stFlapNull' },
        // gang ??15 / set-once / 净额系数 1.0 / noteGraduation 不学
        { op: 'registerToken', token: '0xgang1', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'gang', graduationThresholdBnb: 15 } },
        {
            op: 'processTick', tick: tick('0xgang1', {
                trade_type: 'buy', trader_address: '0xg1', sender_address: '0xg1',
                price_bnb: 5e-9, price_usd: 3e-6, bnb_amount: 4.95, token_amount: 1000,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xgg1', log_index: 1,
            }), opts: { emitFactors: false },
        },
        {
            op: 'processTick', tick: tick('0xgang1', {
                trade_type: 'buy', trader_address: '0xg2', sender_address: '0xg2',
                price_bnb: 5e-9, price_usd: 3e-6, bnb_amount: 0.495, token_amount: 1000,
                block_number: 101, timestamp: T0 + 2000, tx_hash: '0xgg2', log_index: 2,
            }), opts: { emitFactors: false },
        },
        {
            op: 'processTick', tick: tick('0xgang1', {
                trade_type: 'sell', trader_address: '0xg3', sender_address: '0xg3',
                price_bnb: 5e-9, price_usd: 3e-6, bnb_amount: 0.98, token_amount: 1000,
                block_number: 102, timestamp: T0 + 3000, tx_hash: '0xgg3', log_index: 3,
            }), opts: { emitFactors: false },
        },
        {
            op: 'processTick', tick: tick('0xgang1', {
                trade_type: 'sell', trader_address: '0xg4', sender_address: '0xg4',
                price_bnb: 5e-9, price_usd: 3e-6, bnb_amount: 0.1, token_amount: 1000,
                block_number: 103, timestamp: T0 + 4000, tx_hash: '0xgg4', log_index: 4,
            }), opts: { emitFactors: false },
        },
        { op: 'buildFactorMap', token: '0xgang1', now: T0 + 5000, expectId: 'fGang1' },
        { op: 'noteGraduation', token: '0xgang1', fundsBnb: 20, quoteToken: null },
        { op: 'getTokenState', token: '0xgang1', fields: ['graduated', 'poolInflowBnb', 'graduationThresholdBnb', 'platform'], expectId: 'stGang1' },
        { op: 'registerToken', token: '0xgang2', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'gang' } },
        {
            op: 'processTick', tick: tick('0xgang2', {
                trade_type: 'buy', trader_address: '0xg5', sender_address: '0xg5',
                price_bnb: 0, price_usd: 0, bnb_amount: 3.0, token_amount: 0,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xgg5', log_index: 1,
            }), opts: { emitFactors: false },
        },
        { op: 'buildFactorMap', token: '0xgang2', now: T0 + 2000, expectId: 'fGang2' },
        { op: 'registerToken', token: '0xgang3', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'gang', graduationThresholdBnb: null } },
        { op: 'registerToken', token: '0xgang3', info: { graduationThresholdBnb: 50 } },
        { op: 'registerToken', token: '0xgang3', info: { graduationThresholdBnb: 15 } },
        { op: 'registerToken', token: '0xgang3', info: { graduationThresholdBnb: null } },
        { op: 'getTokenState', token: '0xgang3', fields: ['graduationThresholdBnb'], expectId: 'stGang3' },
        // tick platform 回填 + quoteToken 小写
        { op: 'registerToken', token: '0xlate', info: { createdAtMs: T0, totalSupply: 1e9 } },
        {
            op: 'processTick', tick: tick('0xlate', {
                trade_type: 'buy', trader_address: '0xl1', sender_address: '0xl1',
                price_bnb: 5e-9, price_usd: 3e-6, bnb_amount: 2.0, token_amount: 1000,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xgl1', log_index: 1,
                platform: 'flap', quote_token: '0xLATEQ',
            }), opts: { emitFactors: false },
        },
        { op: 'buildFactorMap', token: '0xlate', now: T0 + 2000, expectId: 'fLate' },
        { op: 'getTokenState', token: '0xlate', fields: ['platform', 'quoteToken', 'poolInflowBnb'], expectId: 'stLate' },
        { op: 'getInstanceState', expectId: 'instGrad' },
    ];
    return mkDef('fa-t4a-grad-001', {
        description: 'graduationProgress 四路径：four.meme 72 锚（有/无可靠价/无 supply）、flap 0.98/1.0204 累积、gang 1.0/1.0 + 阈值 ??15/set-once；noteGraduation 仅 flap 学习（write-once/null/quote 小写/多 quote）；非 flap/缺失 state/funds null/0/负；platform/quoteToken tick 回填',
        ops,
    });
}

/* 11. p0-001：flap 35 笔拟合 + _perTokenLaunch + 缓存指纹/命中 + ignoreLaunchPriceBnb */
function buildP0_001() {
    const ticks35 = mkTicksAnchor(1);
    const tickOpsFor = (instance, token, list, optsInstance) => {
        const out = [];
        list.forEach((tk, i) => {
            const t = tick(token, {
                trade_type: tk.trade_type, trader_address: '0xw' + (i % 3), sender_address: '0xw' + (i % 3),
                price_bnb: tk.price_bnb, price_usd: tk.price_bnb * 400,
                bnb_amount: tk.bnb_amount, token_amount: tk.token_amount,
                block_number: 100 + i, timestamp: T0 + 1000 + i * 1000,
                tx_hash: '0xp0' + i, log_index: i,
            });
            const op = { op: 'processTick', tick: t, opts: { emitFactors: false } };
            if (instance) op.instance = instance;
            out.push(op);
        });
        return out;
    };

    const ops = [
        // 无缓存路径：真实 t4a 流程 35 笔自动拟合
        { op: 'registerToken', token: '0xp0', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' } },
        ...tickOpsFor(null, '0xp0', ticks35),
        { op: 'getTokenState', token: '0xp0', fields: ['launchPriceBnb', '_launchFitTicks', 'platform'], expectId: 'stP0' },
        { op: 'perTokenLaunch', token: '0xp0', expectId: 'ptlP0' },
        // _perTokenLaunch 分支
        { op: 'registerToken', token: '0xpt1', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'flap', launchPriceBnb: 7.97e-9 } },
        { op: 'perTokenLaunch', token: '0xpt1', expectId: 'ptl1' },
        { op: 'registerToken', token: '0xpt2', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' } },
        { op: 'perTokenLaunch', token: '0xpt2', expectId: 'ptl2' },
        { op: 'registerToken', token: '0xpt3', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' } },
        { op: 'perTokenLaunch', token: '0xpt3', expectId: 'ptl3' },
        { op: 'registerToken', token: '0xpt4', info: { createdAtMs: T0, totalSupply: 1e9 } },
        { op: 'perTokenLaunch', token: '0xpt4', expectId: 'ptl4' },
        // ignoreLaunchPriceBnb=true：忽略 state.launchPriceBnb 回落常量；不攒拟合
        { op: 'newFa', instance: 'faIgnore', config: cfg({ ignoreLaunchPriceBnb: true }), clockNowMs: T0 },
        { op: 'registerToken', instance: 'faIgnore', token: '0xign', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'flap', launchPriceBnb: 7.97e-9 } },
        { op: 'perTokenLaunch', instance: 'faIgnore', token: '0xign', expectId: 'ptlIgnore' },
        ...tickOpsFor('faIgnore', '0xign', ticks35),
        { op: 'getTokenState', instance: 'faIgnore', token: '0xign', fields: ['launchPriceBnb', '_launchFitTicks'], expectId: 'stIgnore' },
        { op: 'perTokenLaunch', instance: 'faIgnore', token: '0xign', expectId: 'ptlIgnore2' },
        // 缓存路径：首跑写入 1 行；重复命中不重写；第二实例从文件加载命中
        { op: 'newFa', instance: 'faCache', config: cfg({ flapP0CachePath: '__TMP__/p0.cache' }), clockNowMs: T0 },
        { op: 'registerToken', instance: 'faCache', token: '0xp0c', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' } },
        ...tickOpsFor('faCache', '0xp0c', ticks35),
        { op: 'getTokenState', instance: 'faCache', token: '0xp0c', fields: ['launchPriceBnb', '_launchFitTicks'], expectId: 'stCache' },
        { op: 'readCacheFile', instance: 'faCache', path: '__TMP__/p0.cache', expectId: 'cacheText1' },
        { op: 'getInstanceState', instance: 'faCache', expectId: 'instCache1' },
        { op: 'fitFlapP0', instance: 'faCache', ticks: ticks35, expectId: 'fitHitSame' },
        { op: 'readCacheFile', instance: 'faCache', path: '__TMP__/p0.cache', expectId: 'cacheText2' },
        { op: 'newFa', instance: 'faCache2', config: cfg({ flapP0CachePath: '__TMP__/p0.cache' }), clockNowMs: T0 },
        { op: 'fitFlapP0', instance: 'faCache2', ticks: ticks35, expectId: 'fitHitSecondInstance' },
        { op: 'readCacheFile', instance: 'faCache2', path: '__TMP__/p0.cache', expectId: 'cacheText3' },
        { op: 'getInstanceState', instance: 'faCache2', expectId: 'instCache2' },
        { op: 'getLoggerWarnCount', instance: 'faCache', expectId: 'warnCache' },
    ];
    return mkDef('fa-t4a-p0-001', {
        description: 'flap 35 笔可靠 tick 自动拟合 P₀ 逐位；ignoreLaunchPriceBnb=true 忽略 P₀ 且不拟合；_perTokenLaunch 四分支；_fitFlapP0 指纹 sha1/缓存首跑写 1 行/重复命中不重写/二实例加载命中同值',
        ops,
        notes: 'P0 输入 ticks=mkTicks(1) 前 35 笔（与 launch-price.md §4.1 锚一致：sha1 19cb3cadefc9dbe3941e2ce6b02e34739654b5a4 / p0 2.91637548546756e-10）；sha1/p0 均由真实 JS 运行产生',
    });
}

/* 12. p0-cache-001：文件缓存解析/ENOENT/mkdir+写失败 warn/重复覆盖/行格式 */
function buildP0Cache001() {
    const ticks35 = mkTicksAnchor(1);
    const ticksHash = flapP0Fingerprint(ticks35);
    const badLines = [
        'a'.repeat(40) + ' 2.5',
        'b'.repeat(40) + ' 5',
        'c'.repeat(40) + '\t5.5',
        'd'.repeat(40) + ' NaN',
        'e'.repeat(40) + ' 0.0',
        'f'.repeat(40) + ' 0x10',
        'g'.repeat(40) + ' Infinity',
        'h'.repeat(40) + ' 2.5',
        'h'.repeat(40) + ' 3.5',
        'i'.repeat(40) + ' 1e-3',
        'j'.repeat(40) + ' 1',
        'k'.repeat(40) + ' 1.0',
    ].join('\n') + '\n';
    const ops = [
        // path null 直算
        { op: 'fitFlapP0', ticks: ticks35, expectId: 'directP0' },
        { op: 'getInstanceState', expectId: 'instDirect' },
        // ENOENT：目录自动建、静默空缓存、写 1 行
        { op: 'newFa', instance: 'faNoent', config: cfg({ flapP0CachePath: '__TMP__/newdir/p0.cache' }), clockNowMs: T0 },
        { op: 'fitFlapP0', instance: 'faNoent', ticks: ticks35, expectId: 'noentP0' },
        { op: 'readCacheFile', instance: 'faNoent', path: '__TMP__/newdir/p0.cache', expectId: 'noentText' },
        { op: 'getInstanceState', instance: 'faNoent', expectId: 'instNoent' },
        { op: 'getLoggerWarnCount', instance: 'faNoent', expectId: 'warnNoent' },
        // 路径指向目录（read/append EISDIR 只 warn；map 已 set）
        { op: 'newFa', instance: 'faBad', config: cfg({ flapP0CachePath: '__TMP__' }), clockNowMs: T0 },
        { op: 'fitFlapP0', instance: 'faBad', ticks: ticks35, expectId: 'badP0' },
        { op: 'getInstanceState', instance: 'faBad', expectId: 'instBad' },
        { op: 'getLoggerWarnCount', instance: 'faBad', expectId: 'warnBad' },
        // 父路径是普通文件 → mkdir/read/append 全失败只 warn（p0 返回 + 内存 map 已 set）
        { op: 'writeCacheFile', path: '__TMP__/afile', text: 'not a dir' },
        { op: 'newFa', instance: 'faBad2', config: cfg({ flapP0CachePath: '__TMP__/afile/p0.cache' }), clockNowMs: T0 },
        { op: 'fitFlapP0', instance: 'faBad2', ticks: ticks35, expectId: 'bad2P0' },
        { op: 'getInstanceState', instance: 'faBad2', expectId: 'instBad2' },
        { op: 'getLoggerWarnCount', instance: 'faBad2', expectId: 'warnBad2' },
        // 预置非法行解析 + 新写一行；重复 hash 后者覆盖
        { op: 'writeCacheFile', path: '__TMP__/pre.cache', text: badLines },
        { op: 'newFa', instance: 'faParse', config: cfg({ flapP0CachePath: '__TMP__/pre.cache' }), clockNowMs: T0 },
        { op: 'fitFlapP0', instance: 'faParse', ticks: ticks35, expectId: 'parseP0' },
        { op: 'getInstanceState', instance: 'faParse', expectId: 'instParse' },
        { op: 'readCacheFile', instance: 'faParse', path: '__TMP__/pre.cache', expectId: 'parseText' },
        { op: 'fitFlapP0', instance: 'faParse', ticks: ticks35, expectId: 'parseHit' },
        { op: 'readCacheFile', instance: 'faParse', path: '__TMP__/pre.cache', expectId: 'parseText2' },
        // fit 返回 null（空 ticks/单 tick）→ 不写缓存行、不 set map
        { op: 'newFa', instance: 'faNullFit', config: cfg({ flapP0CachePath: '__TMP__/nullfit.cache' }), clockNowMs: T0 },
        { op: 'fitFlapP0', instance: 'faNullFit', ticks: [], expectId: 'nullFit0' },
        { op: 'fitFlapP0', instance: 'faNullFit', ticks: [{ trade_type: 'buy', bnb_amount: 0.1, token_amount: 1e7, price_bnb: 5e-9 }], expectId: 'nullFit1' },
        { op: 'getInstanceState', instance: 'faNullFit', expectId: 'instNullFit' },
        { op: 'getLoggerWarnCount', instance: 'faNullFit', expectId: 'warnNullFit' },
        // 预置命中：指纹命中直接返回缓存值（不重算不写文件）
        { op: 'writeCacheFile', path: '__TMP__/hit.cache', text: `${ticksHash} 9.99\n` },
        { op: 'newFa', instance: 'faHit', config: cfg({ flapP0CachePath: '__TMP__/hit.cache' }), clockNowMs: T0 },
        { op: 'fitFlapP0', instance: 'faHit', ticks: ticks35, expectId: 'hitP0' },
        { op: 'readCacheFile', instance: 'faHit', path: '__TMP__/hit.cache', expectId: 'hitText' },
    ];
    return mkDef('fa-t4a-p0-cache-001', {
        description: 'flap P0 缓存：path=null 直算；ENOENT 静默建目录；目录路径读/写失败只 warn（p0 返回+内存 cache 已 set）；非法行（len<43、line[40] tab、NaN/0/Infinity、0x10/1e-3 接受、重复 hash 后者覆盖）；预置指纹命中返回缓存值且不重写；行格式 `${sha1} ${p0}\\n`',
        ops,
        notes: `ticks35=mkTicks(1) 前 35 笔；指纹 sha1=${ticksHash}（输入预置缓存行使用）`,
    });
}

/* 13. prefilter-001：区间并集/边界/缺省 -∞/NaN/清除/shouldSkip 同点 */
function buildPrefilter001() {
    const token = '0xpf';
    const ops = [
        { op: 'registerToken', token, info: { createdAtMs: T0, totalSupply: 1e9, symbol: 'PF' } },
        {
            op: 'processTick', tick: tick(token, {
                trade_type: 'buy', trader_address: '0xpf1', sender_address: '0xpf1',
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.01, token_amount: 1000,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xpf1', log_index: 1,
            }), opts: { emitFactors: false },
        },
        { op: 'setPreFilter', ranges: [{ minAgeMinutes: 1.33, maxAgeMinutes: 30 }], expectId: 'set1' },
        { op: 'getPreFilter', expectId: 'pf1' },
        { op: 'buildFactorMap', token, now: T0 + 0.5 * 60000, expectId: 'b0_5' },
        { op: 'buildFactorMap', token, now: T0 + 31 * 60000, expectId: 'b31' },
        { op: 'buildFactorMap', token, now: T0 + 5 * 60000, expectId: 'b5' },
        { op: 'getPreFilterSkipped', expectId: 'sk1' },
        // 严格不等号边界
        { op: 'setPreFilter', ranges: [{ minAgeMinutes: 2, maxAgeMinutes: 10 }] },
        { op: 'buildFactorMap', token, now: T0 + 2 * 60000, expectId: 'b2' },
        { op: 'buildFactorMap', token, now: T0 + 10 * 60000, expectId: 'b10' },
        { op: 'buildFactorMap', token, now: T0 + 1.999 * 60000, expectId: 'b1999' },
        { op: 'buildFactorMap', token, now: T0 + 10.001 * 60000, expectId: 'b10001' },
        { op: 'getPreFilterSkipped', expectId: 'sk2' },
        // 多区间并集
        { op: 'setPreFilter', ranges: [{ minAgeMinutes: 0, maxAgeMinutes: 1 }, { minAgeMinutes: 5, maxAgeMinutes: 6 }] },
        { op: 'buildFactorMap', token, now: T0 + 0.5 * 60000, expectId: 'u1' },
        { op: 'buildFactorMap', token, now: T0 + 5.5 * 60000, expectId: 'u2' },
        { op: 'buildFactorMap', token, now: T0 + 3 * 60000, expectId: 'uGap' },
        { op: 'getPreFilterSkipped', expectId: 'sk3' },
        // 缺省下界 -Infinity（负 age 不误杀）
        { op: 'setPreFilter', ranges: [{ maxAgeMinutes: 2 }] },
        { op: 'getPreFilter', expectId: 'pfMinInf' },
        { op: 'buildFactorMap', token, now: T0 - 0.026 * 60000, expectId: 'negAge' },
        { op: 'buildFactorMap', token, now: T0 + 2.1 * 60000, expectId: 'over2' },
        { op: 'getPreFilterSkipped', expectId: 'sk4' },
        // 空数组/null 清除
        { op: 'setPreFilter', ranges: [] },
        { op: 'getPreFilter', expectId: 'pfClearArr' },
        { op: 'buildFactorMap', token, now: T0 + 999 * 60000, expectId: 'b999' },
        { op: 'setPreFilter', ranges: null },
        { op: 'getPreFilter', expectId: 'pfClearNull' },
        { op: 'buildFactorMap', token, now: T0 + 999 * 60000, expectId: 'b999b' },
        // 单对象 → 包成一项
        { op: 'setPreFilter', ranges: { minAgeMinutes: 0, maxAgeMinutes: 3 } },
        { op: 'getPreFilter', expectId: 'pfSingle' },
        { op: 'buildFactorMap', token, now: T0 + 3 * 60000, expectId: 'single3' },
        { op: 'buildFactorMap', token, now: T0 + 3.001 * 60000, expectId: 'single3001' },
        { op: 'getPreFilterSkipped', expectId: 'sk5' },
        // NaN 界
        { op: 'setPreFilter', ranges: [{ minAgeMinutes: NaN, maxAgeMinutes: 10 }] },
        { op: 'getPreFilter', expectId: 'pfNaN' },
        { op: 'buildFactorMap', token, now: T0 + 5 * 60000, expectId: 'nan5' },
        { op: 'buildFactorMap', token, now: T0 + 11 * 60000, expectId: 'nan11' },
        { op: 'setPreFilter', ranges: [{ minAgeMinutes: NaN, maxAgeMinutes: NaN }] },
        { op: 'buildFactorMap', token, now: T0 + 100 * 60000, expectId: 'nanAll' },
        { op: 'getPreFilterSkipped', expectId: 'sk6' },
        // 缺省上界 Infinity
        { op: 'setPreFilter', ranges: [{ minAgeMinutes: 1 }] },
        { op: 'getPreFilter', expectId: 'pfMaxInf' },
        { op: 'buildFactorMap', token, now: T0 + 0 * 60000, expectId: 'min0' },
        { op: 'buildFactorMap', token, now: T0 + 5 * 60000, expectId: 'min5' },
        { op: 'getPreFilterSkipped', expectId: 'sk7' },
        // shouldSkipTickBuild 与 build 同结果同计数
        { op: 'setPreFilter', ranges: [{ minAgeMinutes: 5, maxAgeMinutes: 10 }] },
        { op: 'getPreFilterSkipped', expectId: 'sk8_before' },
        { op: 'shouldSkipTickBuild', token, now: T0 + 0 * 60000, expectId: 'skip0' },
        { op: 'getPreFilterSkipped', expectId: 'sk8_after1' },
        { op: 'buildFactorMap', token, now: T0 + 0 * 60000, expectId: 'build0' },
        { op: 'getPreFilterSkipped', expectId: 'sk8_after2' },
        { op: 'shouldSkipTickBuild', token: '0xmissing', now: T0 + 0 * 60000, expectId: 'skipMissing' },
        { op: 'shouldSkipTickBuild', token, now: T0 + 7 * 60000, expectId: 'skip7' },
        { op: 'getPreFilterSkipped', expectId: 'sk8_end' },
        { op: 'getInstanceState', expectId: 'inst' },
    ];
    return mkDef('fa-t4a-prefilter-001', {
        description: 'setPreFilter 并集/边界恰等不跳/缺省下界 -∞（负 age 不误杀）/空数组与 null 清除/单对象/NaN 界/缺省上界 ∞；shouldSkipTickBuild 与 build 同结果同计数；preFilterSkipped 累加（不含持仓豁免，T4f）',
        ops,
    });
}

/* 14. prune-001：超龄严格 >/held/容量稳定/保护占满/复流重挂 */
function buildPrune001() {
    const ops = [
        // faP1: 超龄严格 > + 容量稳定排序（并列保持 Map 插入序）
        { op: 'newFa', instance: 'faP1', config: cfg({ fourmemeWs: { maxTrackedTokens: 3 } }), clockNowMs: T0 },
        { op: 'registerToken', instance: 'faP1', token: '0xpa', info: { createdAtMs: T0 - 10000, totalSupply: 1e9 } },
        {
            op: 'processTick', instance: 'faP1', tick: tick('0xpa', {
                trade_type: 'buy', trader_address: '0xpa1', sender_address: '0xpa1',
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.01, token_amount: 1000,
                block_number: 100, timestamp: T0 - 5000, tx_hash: '0xpr1', log_index: 1,
            }), opts: { emitFactors: false },
        },
        { op: 'registerToken', instance: 'faP1', token: '0xpb', info: { createdAtMs: T0 - 20000, totalSupply: 1e9 } },
        { op: 'registerToken', instance: 'faP1', token: '0xpc', info: { createdAtMs: T0 - 10000, totalSupply: 1e9 } },
        {
            op: 'processTick', instance: 'faP1', tick: tick('0xpc', {
                trade_type: 'buy', trader_address: '0xpc1', sender_address: '0xpc1',
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.01, token_amount: 1000,
                block_number: 101, timestamp: T0 - 5000, tx_hash: '0xpr2', log_index: 1,
            }), opts: { emitFactors: false },
        },
        { op: 'registerToken', instance: 'faP1', token: '0xpd', info: { createdAtMs: T0 - 1000, totalSupply: 1e9 } },
        { op: 'getTrackedTokens', instance: 'faP1', expectId: 'trk0' },
        { op: 'pruneStaleTokens', instance: 'faP1', maxAgeMs: 10000, heldTokens: [], nowMs: T0, expectId: 'pr1' },
        { op: 'getTrackedTokens', instance: 'faP1', expectId: 'trk1' },
        { op: 'registerToken', instance: 'faP1', token: '0xpe', info: { createdAtMs: T0, totalSupply: 1e9 } },
        // 容量：pa/pc 同 lastAlive（并列按插入序先删 pa）；excess=1
        { op: 'pruneStaleTokens', instance: 'faP1', maxAgeMs: 100000, heldTokens: [], nowMs: T0, expectId: 'pr2' },
        { op: 'getTrackedTokens', instance: 'faP1', expectId: 'trk2' },
        { op: 'getStats', instance: 'faP1', expectId: 'statsP1' },
        // 恰等边界（独立实例，避免容量淘汰干扰）：now-lastAlive === maxAgeMs 不删；+1ms 才删
        { op: 'newFa', instance: 'faBoundary', config: cfg({ fourmemeWs: { maxTrackedTokens: 10 } }), clockNowMs: T0 },
        { op: 'registerToken', instance: 'faBoundary', token: '0xexact', info: { createdAtMs: T0, totalSupply: 1e9 } },
        {
            op: 'processTick', instance: 'faBoundary', tick: tick('0xexact', {
                trade_type: 'buy', trader_address: '0xex1', sender_address: '0xex1',
                price_bnb: 1e-5, price_usd: 6e-6, bnb_amount: 0.01, token_amount: 1000,
                block_number: 102, timestamp: T0 + 1000, tx_hash: '0xpr3', log_index: 1,
            }), opts: { emitFactors: false },
        },
        { op: 'pruneStaleTokens', instance: 'faBoundary', maxAgeMs: 5000, heldTokens: [], nowMs: T0 + 6000, expectId: 'prExactEqual' },
        { op: 'getTrackedTokens', instance: 'faBoundary', expectId: 'trkExactEqual' },
        { op: 'pruneStaleTokens', instance: 'faBoundary', maxAgeMs: 5000, heldTokens: [], nowMs: T0 + 6001, expectId: 'prExactOver' },
        { op: 'getTrackedTokens', instance: 'faBoundary', expectId: 'trkExactOver' },
        // faP2: heldTokens 保护 + 保护集占满容量不越删 + nowMs 缺省用注入钟
        { op: 'newFa', instance: 'faP2', config: cfg({ fourmemeWs: { maxTrackedTokens: 2 } }), clockNowMs: T0 },
        { op: 'registerToken', instance: 'faP2', token: '0xh1', info: { createdAtMs: T0 - 50000, totalSupply: 1e9 } },
        { op: 'registerToken', instance: 'faP2', token: '0xh2', info: { createdAtMs: T0 - 50000, totalSupply: 1e9 } },
        { op: 'pruneStaleTokens', instance: 'faP2', maxAgeMs: 1, heldTokens: ['0xh1', '0xh2'], nowMs: T0, expectId: 'prHeld0' },
        { op: 'registerToken', instance: 'faP2', token: '0xh3', info: { createdAtMs: T0 - 40000, totalSupply: 1e9 } },
        { op: 'pruneStaleTokens', instance: 'faP2', maxAgeMs: 1, heldTokens: ['0xh1', '0xh2'], nowMs: T0, expectId: 'prHeldFull' },
        { op: 'getTrackedTokens', instance: 'faP2', expectId: 'trkHeldFull' },
        { op: 'pruneStaleTokens', instance: 'faP2', maxAgeMs: 1, heldTokens: [], nowMs: T0, expectId: 'prNoHold' },
        { op: 'getTrackedTokens', instance: 'faP2', expectId: 'trkNoHold' },
        // 大小写敏感 held：token '0xHOLD' 传 '0xhold' 不保护
        { op: 'newFa', instance: 'faP3', config: cfg(), clockNowMs: T0 },
        { op: 'registerToken', instance: 'faP3', token: '0xHOLD', info: { createdAtMs: T0 - 50000, totalSupply: 1e9 } },
        { op: 'pruneStaleTokens', instance: 'faP3', maxAgeMs: 1000, heldTokens: ['0xhold'], nowMs: T0, expectId: 'prCaseSensitive' },
        { op: 'getTrackedTokens', instance: 'faP3', expectId: 'trkCaseSensitive' },
        // nowMs 缺省（Date.now 注入钟）
        { op: 'registerToken', instance: 'faP3', token: '0xNOWDEF', info: { createdAtMs: T0 - 50000, totalSupply: 1e9 } },
        { op: 'pruneStaleTokens', instance: 'faP3', maxAgeMs: 1000, heldTokens: [], expectId: 'prDefaultNow' },
        { op: 'getStats', instance: 'faP3', expectId: 'statsP3' },
    ];
    return mkDef('fa-t4a-prune-001', {
        description: 'pruneStaleTokens：超龄严格 >/恰等不删、heldTokens 大小写敏感保护、容量最久淘汰（稳定排序并列保持 Map 插入序）、保护集占满不越删、nowMs 缺省注入钟；prunedTokens/trackedTokens',
        ops,
    });
}

/* 15. keys-001：空实例 getFactorKeys（JS 490 / T4a 61） */
function buildKeys001() {
    const ops = [
        { op: 'setMarketFeedEnabled', on: false },
        { op: 'getFactorKeys', now: T0, expectId: 'keys' },
        { op: 'getPreFilterSkipped', expectId: 'pfSkipped' },
        { op: 'getStats', expectId: 'stats' },
        { op: 'getTrackedTokens', expectId: 'tracked' },
        { op: 'getInstanceState', expectId: 'inst' },
    ];
    return mkDef('fa-t4a-keys-001', {
        description: '空实例（preFilter=null、market feed off）getFactorKeys：JS 实测 490 键（sha 07d95b24…）为超集；T4a 期望集合恰 61 键（38 literal + 23 渐进，排序 $jsSet）；探针不入 _states / 不增 stats / 不增 preFilterSkipped',
        ops,
        includeFullFactorKeys: true,
    });
}

/* 16. keys-prefilter-001：getFactorKeys 探针 preFilter 副作用 */
function buildKeysPrefilter001() {
    const ops = [
        { op: 'setPreFilter', ranges: [{ minAgeMinutes: 5, maxAgeMinutes: 10 }] },
        { op: 'getFactorKeys', now: T0, expectId: 'keysOut1' },
        { op: 'getPreFilterSkipped', expectId: 'skOut1' },
        { op: 'getFactorKeys', now: T0, expectId: 'keysOut2' },
        { op: 'getPreFilterSkipped', expectId: 'skOut2' },
        { op: 'getStats', expectId: 'statsOut' },
        { op: 'getTrackedTokens', expectId: 'trackedOut' },
        { op: 'getInstanceState', expectId: 'instOut' },
        { op: 'newFa', instance: 'faIn', config: cfg(), clockNowMs: T0 },
        { op: 'setPreFilter', instance: 'faIn', ranges: [{ minAgeMinutes: -1, maxAgeMinutes: 10 }] },
        { op: 'getFactorKeys', instance: 'faIn', now: T0, expectId: 'keysIn' },
        { op: 'getPreFilterSkipped', instance: 'faIn', expectId: 'skIn' },
        { op: 'getStats', instance: 'faIn', expectId: 'statsIn' },
        { op: 'getInstanceState', instance: 'faIn', expectId: 'instIn' },
    ];
    return mkDef('fa-t4a-keys-prefilter-001', {
        description: 'getFactorKeys 探针副作用：先 setPreFilter([5,10]) → 探针 age≈0 出窗 → JS 返回 23 键且 preFilterSkipped 0→1（两次调用→2）；区间含 0（[-1,10]）→ 全量（JS 490 / T4a 61）且 skipped=0；探针不入 _states',
        ops,
    });
}

/* 17. errors-001：throw/无效输入/null/空操作 */
function buildErrors001() {
    const ops = [
        { op: 'getStats', expectId: 'stats0' },
        { op: 'registerToken', token: '', info: { createdAtMs: T0 }, expectId: 'regEmpty' },
        { op: 'registerToken', token: null, info: { createdAtMs: T0 }, expectId: 'regNull' },
        { op: 'getTrackedTokens', expectId: 'trackedAfterEmpty' },
        { op: 'getStats', expectId: 'statsAfterEmpty' },
        { op: 'processTick', tick: tick('', {}), expectId: 'ptEmptyToken' },
        { op: 'processTick', tick: without(tick('0xerr', {}), ['timestamp']), expectId: 'ptNoTs' },
        { op: 'processTick', tick: tick('0xerr', { timestamp: 0 }), expectId: 'ptTs0' },
        { op: 'getStats', expectId: 'statsAfterInvalid' },
        { op: 'buildFactorMap', token: '0xmissing', now: T0, expectId: 'bfmMissing' },
        { op: 'buildTriggerFactorMap', token: '0xmissing', now: T0, neededKeys: null, expectId: 'btrMissing' },
        {
            op: 'applyWalletTick',
            tick: tick('0xmissing', { timestamp: T0, block_number: 100, log_index: 1 }),
            expectId: 'throwNoState',
        },
        { op: 'getStats', expectId: 'statsAfterThrow' },
        { op: 'applyWalletTick', tick: tick('', { timestamp: T0 }), expectId: 'awEmptyToken' },
        { op: 'applyWalletTick', tick: tick('0xmissing', { timestamp: 0 }), expectId: 'awTs0' },
        { op: 'getStats', expectId: 'statsAfterAwInvalid' },
        { op: 'getTokenState', token: '0xmissing', fields: ['registered'], expectId: 'stateMissing' },
        { op: 'setLaunchPriceBnb', token: '0xmissing', p0Bnb: 5e-9, expectId: 'setpMissing' },
        { op: 'noteGraduation', token: '0xmissing', fundsBnb: 15, quoteToken: null, expectId: 'gradMissing' },
        { op: 'pruneStaleTokens', maxAgeMs: 1000, heldTokens: [], nowMs: T0, expectId: 'pruneEmpty' },
        // 无效 tick 后有效 tick 正常计数
        {
            op: 'processTick', tick: tick('0xerr', {
                trade_type: 'buy', trader_address: '0xe1', sender_address: '0xe1',
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.01, token_amount: 1000,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xe1', log_index: 1,
            }), opts: { emitFactors: false }, expectId: 'ptValid',
        },
        { op: 'getStats', expectId: 'statsFinal' },
        { op: 'getTrackedTokens', expectId: 'trackedFinal' },
    ];
    return mkDef('fa-t4a-errors-001', {
        description: 'applyWalletTick 缺 state 抛错逐字文案（$jsThrow）；无效 token/timestamp 返回 null 且不计数；registerToken 假值 no-op；buildFactorMap/buildTriggerFactorMap 无 state null；抛错/无效调用不增 walletDeferredApplied/ticksProcessed',
        ops,
    });
}

/* 18. emit-off-001：emitFactors:false */
function buildEmitOff001() {
    const token = '0xoff';
    const t = tick(token, {
        trade_type: 'buy', trader_address: '0xoff1', sender_address: '0xoff1',
        price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.01, token_amount: 1000,
        block_number: 100, timestamp: T0 + 1000, tx_hash: '0xoff1', log_index: 1,
    });
    const ops = [
        { op: 'registerToken', token, info: { createdAtMs: T0, totalSupply: 1e9 } },
        { op: 'getStats', expectId: 'stats0' },
        { op: 'processTick', tick: t, opts: { emitFactors: false, deferWallet: true }, expectId: 'pt1' },
        { op: 'getStats', expectId: 'stats1' },
        { op: 'applyWalletTick', tick: t, opts: { emitFactors: false }, expectId: 'wt1' },
        { op: 'getStats', expectId: 'stats2' },
        {
            op: 'processTick', tick: tick(token, {
                trade_type: 'sell', trader_address: '0xoff2', sender_address: '0xoff2',
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.01, token_amount: 500,
                block_number: 101, timestamp: T0 + 2000, tx_hash: '0xoff2', log_index: 2,
            }), opts: { emitFactors: false }, expectId: 'pt2',
        },
        { op: 'getStats', expectId: 'stats3' },
        { op: 'getTokenState', token, fields: ['tradeCount', '_totalTrades', 'currentPriceBnb', 'holders'], expectId: 'state' },
    ];
    return mkDef('fa-t4a-emit-off-001', {
        description: 'processTick/applyWalletTick emitFactors:false：返回 factors=null、events 为空、factorsEmitted 不增；ticksProcessed/pricesAccepted/walletDeferredApplied 正常更新',
        ops,
    });
}

/* 19. state-001：registerToken 全字段规则 + 状态观察 + patchTokenState seededState */
function buildState001() {
    const token = '0xs1';
    const ops = [
        {
            op: 'registerToken', token,
            info: {
                createdAtMs: T0, totalSupply: 1e9, name: 'Tok', symbol: 'TOK', creatorAddress: '0xDEV',
                createTxHash: '0xtx', platform: 'flap', launchPriceBnb: 4.5e-9, graduationThresholdBnb: 12,
            },
            expectId: 'reg1',
        },
        { op: 'getTokenState', token, fields: STATE_FIELDS_EMPTY, expectId: 'st1' },
        {
            op: 'registerToken', token,
            info: {
                createdAtMs: T0 - 5000, totalSupply: 0, name: '', symbol: '', creatorAddress: '0xdev2',
                createTxHash: '0xother', platform: 'fourmeme', launchPriceBnb: 3e-9, graduationThresholdBnb: 1,
            },
            expectId: 'reg2',
        },
        { op: 'getTokenState', token, fields: STATE_FIELDS_EMPTY, expectId: 'st2' },
        { op: 'getTrackedTokens', expectId: 'tracked' },
        // patchTokenState 复现 seededState
        { op: 'registerToken', token: '0xs2', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' } },
        {
            op: 'patchTokenState', token: '0xs2',
            fields: {
                firstTickAt: T0 + 5000, _relFirstPriceBnb: 5.7e-9, _relPriceBnb: 5.7e-9, quoteToken: '0xq',
            },
            expectId: 'patch',
        },
        {
            op: 'getTokenState', token: '0xs2',
            fields: ['firstTickAt', '_relFirstPriceBnb', '_relPriceBnb', 'quoteToken', 'platform', 'createdAtMs'],
            expectId: 'stS2',
        },
        { op: 'buildFactorMap', token: '0xs2', now: T0 + 60000, expectId: 'snapS2' },
        { op: 'getTokenState', token: '0xmissing', fields: ['registered'], expectId: 'stMissing' },
        { op: 'getInstanceState', expectId: 'inst' },
        // 注入开关：burst ring 严格 true；substantialTickBnb Number.isFinite && >0
        { op: 'setBurstCrewRingEnabled', value: true, expectId: 'setRingTrue' },
        { op: 'getInstanceState', expectId: 'instRingTrue' },
        { op: 'setBurstCrewRingEnabled', value: 1, expectId: 'setRingOne' },
        { op: 'getInstanceState', expectId: 'instRingOne' },
        { op: 'setSubstantialTickBnb', value: 0.05, expectId: 'setSub1' },
        { op: 'getInstanceState', expectId: 'instSub1' },
        { op: 'setSubstantialTickBnb', value: 0, expectId: 'setSub0' },
        { op: 'getInstanceState', expectId: 'instSub0' },
        { op: 'setSubstantialTickBnb', value: NaN, expectId: 'setSubNaN' },
        { op: 'getInstanceState', expectId: 'instSubNaN' },
        { op: 'setSubstantialTickBnb', value: '0.1', expectId: 'setSubStr' },
        { op: 'getInstanceState', expectId: 'instSubStr' },
    ];
    return mkDef('fa-t4a-state-001', {
        description: 'registerToken 全字段规则逐项（createdAtMs/totalSupply/name/symbol/creator/createTxHash/platform/launchPriceBnb/graduationThresholdBnb）；getTrackedTokens/getTokenState/getInstanceState；patchTokenState 种 seededState（firstTickAt/_relFirstPriceBnb/_relPriceBnb/quoteToken）',
        ops,
    });
}

/* 20. multi-instance-001：多实例隔离 + SharedFaState 共享 + resetShared */
function buildMultiInstance001() {
    const mkShared = () => {
        const s = sharedInit();
        s.freshWalletProfiles = [['0x2222', 0]];
        s.sybilClusters = ['0xbbb1', '0xbbb2'];
        return s;
    };
    const tok = '0xshared';
    const ops = [
        { op: 'newFa', instance: 'faA', config: cfg(), clockNowMs: T0 },
        { op: 'newFa', instance: 'faB', config: cfg(), clockNowMs: T0 },
        { op: 'registerToken', instance: 'faA', token: tok, info: { createdAtMs: T0, totalSupply: 1e9 } },
        { op: 'registerToken', instance: 'faB', token: tok, info: { createdAtMs: T0, totalSupply: 1e9 } },
        {
            op: 'processTick', instance: 'faA', tick: tick(tok, {
                trade_type: 'buy', trader_address: '0x2222', sender_address: '0x2222',
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.01, token_amount: 1000,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xmi1', log_index: 1,
            }), opts: { emitFactors: false },
        },
        {
            op: 'processTick', instance: 'faA', tick: tick(tok, {
                trade_type: 'buy', trader_address: '0xbbb1', sender_address: '0xbbb1',
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.01, token_amount: 1000,
                block_number: 101, timestamp: T0 + 2000, tx_hash: '0xmi2', log_index: 2,
            }), opts: { emitFactors: false },
        },
        { op: 'buildFactorMap', instance: 'faA', token: tok, now: T0 + 5000, expectId: 'fA1' },
        { op: 'buildFactorMap', instance: 'faB', token: tok, now: T0 + 5000, expectId: 'fB0' },
        {
            op: 'processTick', instance: 'faB', tick: tick(tok, {
                trade_type: 'buy', trader_address: '0xother', sender_address: '0xother',
                price_bnb: 2e-5, price_usd: 0.012, bnb_amount: 0.02, token_amount: 2000,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xmi3', log_index: 1,
            }), opts: { emitFactors: false },
        },
        { op: 'buildFactorMap', instance: 'faA', token: tok, now: T0 + 6000, expectId: 'fA2' },
        { op: 'buildFactorMap', instance: 'faB', token: tok, now: T0 + 6000, expectId: 'fB2' },
        { op: 'getInstanceState', instance: 'faA', expectId: 'instA' },
        { op: 'getInstanceState', instance: 'faB', expectId: 'instB' },
        { op: 'getTokenState', instance: 'faA', token: tok, fields: ['_walletNetTokens', '_allHoldTokens', '_freshHoldTokens', 'holderCount', 'holderCountExDust'], expectId: 'stA' },
        { op: 'getTokenState', instance: 'faB', token: tok, fields: ['_walletNetTokens', '_allHoldTokens', '_freshHoldTokens', 'holderCount', 'holderCountExDust'], expectId: 'stB' },
        // resetShared 后新实例：fresh 未注入(null)、sybil null
        { op: 'resetShared', expectId: 'reset' },
        { op: 'newFa', instance: 'faC', config: cfg(), clockNowMs: T0 },
        { op: 'registerToken', instance: 'faC', token: tok, info: { createdAtMs: T0, totalSupply: 1e9 } },
        {
            op: 'processTick', instance: 'faC', tick: tick(tok, {
                trade_type: 'buy', trader_address: '0x2222', sender_address: '0x2222',
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.01, token_amount: 1000,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xmi4', log_index: 1,
            }), opts: { emitFactors: false },
        },
        { op: 'buildFactorMap', instance: 'faC', token: tok, now: T0 + 5000, expectId: 'fC' },
        { op: 'getInstanceState', instance: 'faC', expectId: 'instC' },
        { op: 'getTokenState', instance: 'faC', token: tok, fields: ['_allHoldTokens', '_freshHoldTokens', 'holderCount'], expectId: 'stC' },
    ];
    return mkDef('fa-t4a-multi-instance-001', {
        description: 'newFa faA/faB 共享 SharedFaState（fresh/sybil 同值生效）；同票累计实例级隔离（_lifetimeVolumes/块链/计数）；resetShared 后新实例 fresh 未注入(null) + sybil null；getInstanceState 对比',
        shared: mkShared(),
        ops,
        notes: 'JS 无 un-inject API：resetShared 通过公开 setter 清旧模块共享面并 reload FA 模块，后续 newFa 实例拿到默认 SharedFaState；fixture 不在 resetShared 后查询旧实例 fresh',
    });
}

/* 21. trigger-facade-001 */
function buildTriggerFacade001() {
    const token = '0xtf';
    const ops = [
        { op: 'registerToken', token, info: { createdAtMs: T0, totalSupply: 1e9 } },
        {
            op: 'processTick', tick: tick(token, {
                trade_type: 'buy', trader_address: '0xtf1', sender_address: '0xtf1',
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.01, token_amount: 1000,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xtf1', log_index: 1,
            }), opts: { emitFactors: false },
        },
        { op: 'buildFactorMap', token, now: T0 + 60000, expectId: 'bfm' },
        { op: 'buildTriggerFactorMap', token, now: T0 + 60000, neededKeys: null, expectId: 'btrNull' },
        { op: 'buildTriggerFactorMap', token, now: T0 + 60000, expectId: 'btrOmitted' },
        { op: 'buildTriggerFactorMap', token: '0xmissing', now: T0 + 60000, neededKeys: null, expectId: 'missing' },
        { op: 'buildFactorMap', token: '0xmissing', now: T0 + 60000, expectId: 'missingBfm' },
    ];
    return mkDef('fa-t4a-trigger-facade-001', {
        description: 'buildTriggerFactorMap(token, now, null) 与缺省 neededKeys 等价 buildFactorMap；无 state 返回 null；neededKeys=[] 属 M1-T4i 不进 T4a 运行集',
        ops,
    });
}

/* 22. encode-001：特殊编码协议往返 */
function buildEncode001() {
    const ops = [
        { op: 'registerToken', token: '0xe1', info: { createdAtMs: T0, totalSupply: 1e9 } },
        { op: 'processTick', tick: tick('0xe1', { trade_type: 'buy', trader_address: '0xt1', sender_address: '0xs1', bnb_amount: 0.03, token_amount: 1000, block_number: 100, timestamp: T0 + 1000, tx_hash: '0xe1a', log_index: 1 }), opts: { emitFactors: false } },
        { op: 'processTick', tick: tick('0xe1', { trade_type: 'sell', trader_address: '0xt2', sender_address: '0xs2', bnb_amount: 0.03, token_amount: 300, block_number: 101, timestamp: T0 + 2000, tx_hash: '0xe1b', log_index: 2 }), opts: { emitFactors: false } },
        { op: 'getTokenState', token: '0xe1', fields: ['uniqueTraders', '_walletNetTokens', '_washDirs', '_buyerAddresses', '_sellerAddresses', '_devWallets', '_allHoldTokens', '_freshHoldTokens'], expectId: 'stE1' },
        { op: 'getInstanceState', expectId: 'instE1' },
        // 惰性字段 $jsUndefined
        { op: 'registerToken', token: '0xe2', info: { createdAtMs: T0, totalSupply: 1e9 } },
        { op: 'getTokenState', token: '0xe2', fields: ['_recentCumBnb', '_recentCumStartTs', '_rtArrivalSeq', '_bcRing', '_bcArm'], expectId: 'stLazy' },
        // 特殊数值输入/输出（$jsNumber NaN/Infinity/-Infinity/-0 + $jsUndefined）
        { op: 'patchTokenState', token: '0xe2', fields: { lastImpliedBnbUsd: NaN, lastFundsBnb: Infinity, lastOffers: -0, highestPriceBnb: -Infinity } },
        { op: 'getTokenState', token: '0xe2', fields: ['lastImpliedBnbUsd', 'lastFundsBnb', 'lastOffers', 'highestPriceBnb'], expectId: 'stSpecials' },
        // $jsSet / $jsMap patch 输入输出
        { op: 'registerToken', token: '0xe4', info: { createdAtMs: T0, totalSupply: 1e9 } },
        { op: 'patchTokenState', token: '0xe4', fields: { _walletNetTokens: new Map([['0xw1', 100], ['0xw2', -5]]), _washDirs: new Map([['0xw1', { b: true, s: true }]]), _devWallets: new Set(['0xdevx']) } },
        { op: 'getTokenState', token: '0xe4', fields: ['_walletNetTokens', '_washDirs', '_devWallets'], expectId: 'stMaps' },
        // preFilter 缺省 ±Infinity / NaN 编码
        { op: 'setPreFilter', ranges: [{ maxAgeMinutes: 5 }] },
        { op: 'getPreFilter', expectId: 'pfInf' },
        { op: 'setPreFilter', ranges: [{ minAgeMinutes: NaN }] },
        { op: 'getPreFilter', expectId: 'pfNaNInf' },
        { op: 'setPreFilter', ranges: null },
        // getFactorKeys $jsSet 排序编码
        { op: 'getFactorKeys', now: T0, expectId: 'keys' },
        // $jsThrow
        { op: 'applyWalletTick', tick: tick('0xmissing', { timestamp: T0 }), expectId: 'throw1' },
        // $jsUndefined 输入：tick.timestamp === undefined → 返回 null
        {
            op: 'processTick',
            tick: without(tick('0xundef', { timestamp: undefined }), ['timestamp']),
            opts: { emitFactors: false },
            expectId: 'ptUndefTs',
        },
        { op: 'processTick', tick: tick('0xundef', { timestamp: undefined }), opts: { emitFactors: false }, expectId: 'ptUndefTs2' },
        // NaN 字段输入（tick price/bnb/token 非有限 → ||0）
        { op: 'registerToken', token: '0xe3', info: { createdAtMs: T0, totalSupply: 1e9 } },
        {
            op: 'processTick', tick: tick('0xe3', {
                trade_type: 'buy', trader_address: '0xn1', sender_address: '0xn1',
                price_bnb: NaN, price_usd: NaN, bnb_amount: NaN, token_amount: NaN,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xe3a', log_index: 1,
            }), opts: { emitFactors: false },
        },
        { op: 'buildFactorMap', token: '0xe3', now: T0 + 2000, expectId: 'fNaN' },
    ];
    return mkDef('fa-t4a-encode-001', {
        description: '编码协议往返：$jsNumber(NaN/±Infinity/-0)、$jsUndefined(惰性字段/patched undefined)、$jsSet(排序 getFactorKeys + Set 状态)、$jsMap(_walletNetTokens/_washDirs/lifetime)、$jsThrow(applyWalletTick 缺 state)；NaN tick 字段 ||0',
        ops,
    });
}

/* 23. defer-order-001：确定性随机流直推 vs 乱序 defer 终态 */
function buildDeferOrder001() {
    const rng = mulberry32(424242);
    const TOK = '0xord';
    const senders = [
        '0xAa01', '0xAa02', '0xAa03', '0xAa04', '0xAa05', '0xAa06', '0xAa07', '0xAa08',
    ];
    const ticks = [];
    let ts = T0 + 1000;
    let block = 1000;
    let li = 0;
    let price = 1e-5;
    for (let i = 0; i < 120; i++) {
        const isBuy = rng() < 0.55;
        price = Math.max(1e-9, price * (1 + (rng() - 0.5) * 0.04));
        const bnb = Math.round((0.002 + rng() * 0.05) * 1e6) / 1e6;
        const tokenAmount = Math.max(1, Math.round(bnb / price));
        const sender = senders[Math.floor(rng() * senders.length)];
        const trader = rng() < 0.2 ? '0x1de460f363af910f51726def188f9004276bf4bc' : '0xtr' + (i % 5);
        if (i > 0 && rng() < 0.5) block += 1;
        li += 1;
        ts += 200 + Math.floor(rng() * 600);
        ticks.push({
            token_address: TOK,
            trade_type: isBuy ? 'buy' : 'sell',
            trader_address: trader,
            sender_address: sender,
            price_bnb: price,
            price_usd: price * 600,
            bnb_amount: bnb,
            token_amount: tokenAmount,
            offers: 0, funds_bnb: 0,
            block_number: block,
            timestamp: ts,
            tx_hash: '0xo' + i.toString(16).padStart(4, '0'),
            log_index: li,
        });
    }
    // 确定性乱序 wallet apply 序（每 3 批交错 + 批内倒序）
    const order = [];
    const n = ticks.length;
    for (let base = 0; base < n; base += 20) {
        const chunk = [];
        for (let i = base; i < Math.min(n, base + 20); i++) chunk.push(i);
        chunk.reverse();
        for (let j = 0; j + 1 < chunk.length; j += 2) {
            order.push(chunk[j + 1], chunk[j]);
        }
        if (chunk.length % 2 === 1) order.push(chunk[chunk.length - 1]);
    }
    const ops = [
        { op: 'newFa', instance: 'faD', config: cfg(), clockNowMs: T0 },
        { op: 'newFa', instance: 'faF', config: cfg(), clockNowMs: T0 },
        { op: 'registerToken', instance: 'faD', token: TOK, info: { createdAtMs: T0, totalSupply: 1e9 } },
        { op: 'registerToken', instance: 'faF', token: TOK, info: { createdAtMs: T0, totalSupply: 1e9 } },
    ];
    for (const t of ticks) {
        ops.push({ op: 'processTick', instance: 'faD', tick: t, opts: { emitFactors: false } });
    }
    for (const t of ticks) {
        ops.push({
            op: 'processTick', instance: 'faF',
            tick: Object.assign({}, t, { sender_address: null }),
            opts: { emitFactors: false, deferWallet: true },
        });
    }
    for (const idx of order) {
        ops.push({ op: 'applyWalletTick', instance: 'faF', tick: ticks[idx], opts: { emitFactors: false } });
    }
    const fields = [
        'tokenAddress', 'createdAtMs', 'totalSupply', 'platform', 'firstTickAt', 'firstBlockNumber',
        'lastTickAt', 'tickCount', 'firstPriceBnb', 'currentPriceBnb', 'highestPriceBnb', 'highestPriceAt',
        'lastPriceAt', 'lastImpliedBnbUsd', '_recentPrices', 'tradeCount', 'buyCount', 'sellCount',
        'totalBuyBnb', 'totalSellBnb', 'totalBuyTokens', 'totalSellTokens', 'uniqueTraders',
        '_walletNetTokens', '_washDirs', 'holderCount', '_holderDustTokens', 'holderCountExDust',
        '_totalTrades', '_buyerAddresses', '_buyerVolume', '_sellerAddresses', '_sellerVolume',
        '_allHoldTokens', '_freshHoldTokens', '_tradedBlockPrices', '_tradedBlockCount', '_circTokens',
        '_relPriceBnb', '_relFirstPriceBnb', '_firstBuyPriceBnb', '_firstTradeAtMs', '_minRelPriceBnb',
        '_firstBuyAt', '_firstBlockBuyBnb', '_firstBlockBuyTokens', '_firstBlockBuyBnbAmount',
        '_firstBlockLastRelPriceBnb', '_lastChainBlock', '_lastChainLogIdx',
    ];
    const endNow = ticks[ticks.length - 1].timestamp + 1000;
    ops.push(
        { op: 'buildFactorMap', instance: 'faD', token: TOK, now: endNow, expectId: 'fDirect' },
        { op: 'buildFactorMap', instance: 'faF', token: TOK, now: endNow, expectId: 'fDefer' },
        { op: 'getTokenState', instance: 'faD', token: TOK, fields, expectId: 'stDirect' },
        { op: 'getTokenState', instance: 'faF', token: TOK, fields, expectId: 'stDefer' },
        { op: 'getInstanceState', instance: 'faD', expectId: 'instDirect' },
        { op: 'getInstanceState', instance: 'faF', expectId: 'instDefer' },
    );
    return mkDef('fa-t4a-defer-order-001', {
        description: '120 tick 确定性 PRNG 流：直推 vs 价格段 defer+乱序 applyWalletTick 终态 38 键与状态快照；整数/集合/状态逐位、浮点按 compare 容差',
        ops,
        seed: 424242,
        notes: 'wallet apply 乱序序由确定性算法按 20 条分块倒序交错；两臂各自期望由 JS 实际输出录制（集合插入序=各自到达序）',
    });
}

/* 24. random-001..003：200 tick 随机流 */
function buildRandomFixture(index, seed, factorParams) {
    const rng = mulberry32(seed);
    const T0r = T0 + index * 1000000;
    const tokDirect = `0xrnd${index}d`;
    const tokDefer = `0xrnd${index}f`;
    const senders = Array.from({ length: 10 }, (_, i) => `0xs${index}_${i}`);
    const config = cfg({ fourmemeWs: { maxTrackedTokens: 300, factorParams } });
    const N = 200;
    const BATCH = 20;
    const directTicks = [];
    const deferTicks = [];
    let ts = T0r + 1000;
    let block = 5000 + index * 1000;
    let li = 0;
    let price = 1e-5 * (1 + index * 0.2);
    const genStream = (token, isDefer) => {
        const out = [];
        // 每 fixture 重新起 PRNG 子序列以确保确定性同源
        const r2 = mulberry32(seed * 31 + index * 7 + (isDefer ? 1 : 0));
        let t = ts + (isDefer ? 0 : 0);
        let b = block;
        let l = li;
        let p = price;
        for (let i = 0; i < N; i++) {
            const mode = r2();
            const isBuy = r2() < 0.55;
            const sender = senders[Math.floor(r2() * senders.length)];
            const trader = r2() < 0.15 ? '0x1de460f363af910f51726def188f9004276bf4bc' : 'xtrader_' + index + '_' + (i % 7);
            if (mode < 0.08) {
                // 缺字段 / 非法 timestamp 行（返回 null）
                out.push({ invalid: 'no_ts', tick: Object.assign({
                    token_address: token, trade_type: isBuy ? 'buy' : 'sell', trader_address: trader,
                    sender_address: isDefer ? null : sender, price_bnb: p, price_usd: p * 600,
                    bnb_amount: 0.01, token_amount: 100, block_number: b, timestamp: undefined,
                    tx_hash: `0xr${index}_${isDefer ? 'f' : 'd'}_${i}`, log_index: ++l,
                }) });
                continue;
            }
            p = Math.max(1e-9, p * (1 + (r2() - 0.5) * 0.08));
            let pp = p;
            let tradeType = isBuy ? 'buy' : 'sell';
            let bnb = Math.round((0.0005 + r2() * 0.06) * 1e6) / 1e6;
            let tokAmt = Math.max(1, Math.round(bnb / pp));
            const special = r2();
            if (special < 0.04) { tradeType = 'unknown'; } // 非 buy → sell
            else if (special < 0.07) { bnb = 0; tokAmt = 0; }
            else if (special < 0.10) { bnb = -0.01; tokAmt = -100; }
            else if (special < 0.13) { pp = p * 2500; } // outlier
            else if (special < 0.15) { pp = 0; }
            else if (special < 0.18) { bnb = r2() < 0.5 ? 0.02 : 0.019999; tokAmt = Math.max(1, Math.round(bnb / Math.max(pp, 1e-12))); }
            if (r2() < 0.4) { /* same block */ } else { b += 1; }
            l += 1;
            t += 300 + Math.floor(r2() * 900);
            const tickObj = {
                token_address: token,
                trade_type: tradeType,
                trader_address: trader,
                sender_address: isDefer ? null : sender,
                price_bnb: pp,
                price_usd: pp > 0 ? pp * 600 : 0,
                bnb_amount: bnb,
                token_amount: tokAmt,
                offers: r2() < 0.2 ? Math.floor(r2() * 10) : 0,
                funds_bnb: r2() < 0.2 ? Math.round(r2() * 100) / 10 : 0,
                block_number: b,
                timestamp: t,
                tx_hash: `0xr${index}_${isDefer ? 'f' : 'd'}_${i}`,
                log_index: l,
            };
            const chainMode = r2();
            if (chainMode < 0.04) {
                // 同 (block,li) 重复迟到行（保留稍后继续链）
                tickObj.block_number = b - 1;
                tickObj.log_index = 1;
            } else if (chainMode < 0.08) {
                delete tickObj.block_number;
            } else if (chainMode < 0.11) {
                delete tickObj.log_index;
            }
            // 非 defer 行：sender 使用选定真 sender；defer 价格段 sender=null，wallet 段带真 sender
            out.push({
                tick: tickObj,
                apply: Object.assign({}, tickObj, { sender_address: sender, price_accepted: pp > 0 && bnb >= factorParams.minPriceUpdateBnb }),
            });
        }
        return out;
    };
    const direct = genStream(tokDirect, false);
    const defer = genStream(tokDefer, true);
    const ops = [
        { op: 'registerToken', token: tokDirect, info: { createdAtMs: T0r, totalSupply: 1e9, platform: 'fourmeme' } },
        { op: 'registerToken', token: tokDefer, info: { createdAtMs: T0r, totalSupply: 1e9, platform: 'fourmeme' } },
    ];
    let expectedIdSeq = 1;
    let maxTsProcessed = T0r + 1000;
    for (let batchStart = 0; batchStart < N; batchStart += BATCH) {
        const batchEnd = Math.min(N, batchStart + BATCH);
        // direct 批：逐 tick processTick
        for (let i = batchStart; i < batchEnd; i++) {
            const row = direct[i];
            if (row.invalid) {
                if (i === batchStart) {
                    ops.push({ op: 'processTick', tick: row.tick, opts: { emitFactors: false }, expectId: `invD${expectedIdSeq++}` });
                } else {
                    ops.push({ op: 'processTick', tick: row.tick, opts: { emitFactors: false } });
                }
                continue;
            }
            if (typeof row.tick.timestamp === 'number' && Number.isFinite(row.tick.timestamp)) {
                maxTsProcessed = Math.max(maxTsProcessed, row.tick.timestamp);
            }
            ops.push({ op: 'processTick', tick: row.tick, opts: { emitFactors: false } });
        }
        // defer 批：先全部价格段，再乱序 wallet 段（批内倒序交错）
        const deferBatch = [];
        for (let i = batchStart; i < batchEnd; i++) {
            const row = defer[i];
            if (row.invalid) {
                if (i === batchStart) {
                    ops.push({ op: 'processTick', tick: row.tick, opts: { emitFactors: false, deferWallet: true }, expectId: `invF${expectedIdSeq++}` });
                } else {
                    ops.push({ op: 'processTick', tick: row.tick, opts: { emitFactors: false, deferWallet: true } });
                }
                continue;
            }
            if (typeof row.tick.timestamp === 'number' && Number.isFinite(row.tick.timestamp)) {
                maxTsProcessed = Math.max(maxTsProcessed, row.tick.timestamp);
            }
            ops.push({ op: 'processTick', tick: row.tick, opts: { emitFactors: false, deferWallet: true } });
            deferBatch.push(row);
        }
        for (let j = deferBatch.length - 1; j >= 0; j -= 2) {
            ops.push({ op: 'applyWalletTick', tick: deferBatch[j].apply, opts: { emitFactors: false } });
        }
        for (let j = deferBatch.length - 2; j >= 0; j -= 2) {
            ops.push({ op: 'applyWalletTick', tick: deferBatch[j].apply, opts: { emitFactors: false } });
        }
        // 检查点：每批 build 两 token（now 取已处理 tick 的最大 timestamp + 500）
        const now = maxTsProcessed + 500;
        ops.push({ op: 'buildFactorMap', token: tokDirect, now, expectId: `cpD_${batchEnd}` });
        ops.push({ op: 'buildFactorMap', token: tokDefer, now, expectId: `cpF_${batchEnd}` });
    }
    const fields = [
        'tokenAddress', 'createdAtMs', 'totalSupply', 'platform', 'firstTickAt', 'firstBlockNumber',
        'lastTickAt', 'tickCount', 'firstPriceBnb', 'currentPriceBnb', 'highestPriceBnb', 'highestPriceAt',
        'lastPriceAt', 'lastImpliedBnbUsd', '_recentPrices', 'tradeCount', 'buyCount', 'sellCount',
        'totalBuyBnb', 'totalSellBnb', 'totalBuyTokens', 'totalSellTokens', 'uniqueTraders',
        '_walletNetTokens', '_washDirs', 'holderCount', '_holderDustTokens', 'holderCountExDust',
        '_totalTrades', '_buyerAddresses', '_buyerVolume', '_sellerAddresses', '_sellerVolume',
        '_allHoldTokens', '_freshHoldTokens', '_tradedBlockPrices', '_tradedBlockCount', '_circTokens',
        '_relPriceBnb', '_relFirstPriceBnb', '_firstBuyPriceBnb', '_firstTradeAtMs', '_minRelPriceBnb',
        '_firstBuyAt', '_firstBlockBuyBnb', '_firstBlockBuyTokens', '_firstBlockBuyBnbAmount',
        '_firstBlockLastRelPriceBnb', '_lastChainBlock', '_lastChainLogIdx',
    ];
    const endNow = maxTsProcessed + 2000;
    ops.push(
        { op: 'buildFactorMap', token: tokDirect, now: endNow, expectId: 'finalD' },
        { op: 'buildFactorMap', token: tokDefer, now: endNow, expectId: 'finalF' },
        { op: 'getTokenState', token: tokDirect, fields, expectId: 'stateD' },
        { op: 'getTokenState', token: tokDefer, fields, expectId: 'stateF' },
        { op: 'getStats', expectId: 'statsEnd' },
    );
    return mkDef(`fa-t4a-random-00${index}`, {
        description: `确定性 PRNG 200 tick 随机流（seed=${seed}）：direct/defer+钱包乱序、chainLate 重复/缺 block/li、outlier 2500×、0/负/缺字段、dust、wash 边界、随机 factorParams=${JSON.stringify(factorParams)}；每 20 tick 检查点 38 键全量`,
        config,
        clock: { nowMs: T0r },
        ops,
        seed,
        notes: `PRNG mulberry32(seed=${seed})；所有期望由真实 JS 运行录制`,
    });
}

/* 25. prune-helpers-001：_pruneRecentTicks/_pruneActivityEvents/_pruneBundleEvents */
function buildPruneHelpers001() {
    const token = '0xph';
    const mkState = (overrides = {}) => Object.assign({
        registered: true, createdAtMs: T0, totalSupply: 1e9, tokenAddress: token,
    }, overrides);
    const now = 1000000;
    const ringRecent = [];
    for (let i = 0; i < 10; i++) ringRecent.push({ ts: 600000, isBuy: true, bnb: 0.01, priceBnb: 1e-5, priceReliable: true, blockNumber: i });
    for (let i = 0; i < 60; i++) ringRecent.push({ ts: 800000, isBuy: true, bnb: 0.01, priceBnb: 1e-5, priceReliable: true, blockNumber: 100 + i });

    const actA = [];
    for (let i = 0; i < 20; i++) actA.push({ ts: 100000, w: 'wa', buy: true, bnb: 0.01, bn: i, li: 1 });
    for (let i = 0; i < 20; i++) actA.push({ ts: 500000, w: 'wb', buy: true, bnb: 0.01, bn: 100 + i, li: 1 });
    for (let i = 0; i < 100; i++) actA.push({ ts: 900000, w: 'wc', buy: true, bnb: 0.01, bn: 200 + i, li: 1 });
    const actAllOld = [];
    for (let i = 0; i < 140; i++) actAllOld.push({ ts: 1000, w: 'wo', buy: true, bnb: 0.01, bn: i, li: 1 });

    const bundleA = [];
    for (let i = 0; i < 10; i++) bundleA.push({ ts: now - 30000, w: 'w1', bnb: 0.01, bn: i });
    for (let i = 0; i < 60; i++) bundleA.push({ ts: now - 10000, w: 'w2', bnb: 0.01, bn: 100 + i });
    const blockAggA = new Map();
    for (let i = 0; i < 10; i++) blockAggA.set(i, { t: now - 30000, b: 1000, bnbB: 0.01, wallets: new Set(['w']) });
    for (let i = 0; i < 60; i++) blockAggA.set(100 + i, { t: now - 10000, b: 1000, bnbB: 0.01, wallets: new Set(['w']) });

    const ops = [
        { op: 'registerToken', token, info: { createdAtMs: T0, totalSupply: 1e9 } },
        // recent ticks: length 70>64, head old → 裁到 60
        { op: 'patchTokenState', token, fields: { _recentTicks: ringRecent.map((e) => Object.assign({}, e)) } },
        { op: 'pruneRecentTicks', token, now, expectId: 'pr1' },
        { op: 'getTokenState', token, fields: ['_recentTicks'], expectId: 'sRecent1' },
        // length 64 boundary：head old 不裁
        {
            op: 'patchTokenState', token,
            fields: { _recentTicks: Array.from({ length: 64 }, (_, i) => ({ ts: i === 0 ? 0 : 900000, isBuy: true, bnb: 0.01, priceBnb: 1e-5, priceReliable: true, blockNumber: i })) },
        },
        { op: 'pruneRecentTicks', token, now },
        { op: 'getTokenState', token, fields: ['_recentTicks'], expectId: 'sRecentBoundary' },
        // 恰等 now-ts === RATE_WINDOW_MS 保留
        {
            op: 'patchTokenState', token,
            fields: { _recentTicks: Array.from({ length: 65 }, (_, i) => ({ ts: i === 0 ? now - 300000 : 900000, isBuy: true, bnb: 0.01, priceBnb: 1e-5, priceReliable: true, blockNumber: i })) },
        },
        { op: 'pruneRecentTicks', token, now },
        { op: 'getTokenState', token, fields: ['_recentTicks'], expectId: 'sRecentEqBoundary' },
        // activityEvents: 140 -> 删 40 留 100（尾部 floor 永不裁）
        { op: 'patchTokenState', token, fields: { _activityEvents: actA } },
        { op: 'pruneActivityEvents', token, now, expectId: 'pa1' },
        { op: 'getTokenState', token, fields: ['_activityEvents'], expectId: 'sAct1' },
        // floor tail 保护：全旧 140 → 裁到 100（仍全旧）
        { op: 'patchTokenState', token, fields: { _activityEvents: actAllOld } },
        { op: 'pruneActivityEvents', token, now },
        { op: 'getTokenState', token, fields: ['_activityEvents'], expectId: 'sActFloor' },
        // length 132 = floor+32 不裁
        { op: 'patchTokenState', token, fields: { _activityEvents: Array.from({ length: 132 }, (_, i) => ({ ts: 0, w: 'w', buy: true, bnb: 0.01, bn: i, li: 1 })) } },
        { op: 'pruneActivityEvents', token, now },
        { op: 'getTokenState', token, fields: ['_activityEvents'], expectId: 'sActBoundary' },
        // bundleEvents / _blockBuyAgg: >64 裁剪，<=64 不动
        { op: 'patchTokenState', token, fields: { _bundleEvents: bundleA, _blockBuyAgg: blockAggA } },
        { op: 'pruneBundleEvents', token, now, expectId: 'pb1' },
        { op: 'getTokenState', token, fields: ['_bundleEvents', '_blockBuyAgg'], expectId: 'sBundle1' },
        {
            op: 'patchTokenState', token,
            fields: {
                _bundleEvents: Array.from({ length: 64 }, (_, i) => ({ ts: 0, w: 'w', bnb: 0.01, bn: i })),
                _blockBuyAgg: new Map(Array.from({ length: 64 }, (_, i) => [i, { t: 0, b: 1, bnbB: 0.01, wallets: new Set(['w']) }])),
            },
        },
        { op: 'pruneBundleEvents', token, now },
        { op: 'getTokenState', token, fields: ['_bundleEvents', '_blockBuyAgg'], expectId: 'sBundleBoundary' },
        // factorParams 覆盖（floor=150：netBuyWinTrades 150）
        {
            op: 'newFa', instance: 'faFp',
            config: cfg({ fourmemeWs: { factorParams: { netBuyWinTrades: 150, netBuyWinLongTrades: 50, activityWinMs: 5000, activityWinLongMs: 100000, bundleWinMs: 5000 } } }),
            clockNowMs: T0,
        },
        { op: 'registerToken', instance: 'faFp', token, info: { createdAtMs: T0, totalSupply: 1e9 } },
        {
            op: 'patchTokenState', instance: 'faFp', token,
            fields: { _activityEvents: Array.from({ length: 200 }, (_, i) => ({ ts: i < 20 ? 0 : 950000, w: 'wf', buy: true, bnb: 0.01, bn: i, li: 1 })) },
        },
        { op: 'pruneActivityEvents', instance: 'faFp', token, now },
        { op: 'getTokenState', instance: 'faFp', token, fields: ['_activityEvents'], expectId: 'sActFp' },
        {
            op: 'patchTokenState', instance: 'faFp', token,
            fields: {
                _bundleEvents: Array.from({ length: 70 }, (_, i) => ({ ts: i < 10 ? now - 20000 : now - 5000, w: 'w', bnb: 0.01, bn: i })),
            },
        },
        { op: 'pruneBundleEvents', instance: 'faFp', token, now },
        { op: 'getTokenState', instance: 'faFp', token, fields: ['_bundleEvents'], expectId: 'sBundleFp' },
    ];
    return mkDef('fa-t4a-prune-helpers-001', {
        description: 'T4a 纯裁剪 helper：_pruneRecentTicks（len>64 且头出窗、恰等边界保留）、_pruneActivityEvents（floor=max(netBuyWinTrades,netBuyWinLongTrades,32)，环尾 floor 永不裁，strict < cutoff）、_pruneBundleEvents（events/blockBuyAgg 各自独立 >64 裁剪）；factorParams 覆盖',
        ops,
    });
}


/* 28. subst-tick-type-001（T4a QA 回修）：factorParams.substantialTickBnb 非 number 类型输入
 *     （Number.isFinite 语义：字符串/布尔/null/0/负 → null；正常正数 → 原值；缺省 → 0.01）
 *     记录构造成功/失败形状（newFa 返回 undefined 或 $jsThrow）与 getInstanceState().substantialTickBnb */
function buildSubstTickType001() {
    const cases = [
        ['str', '字符串 "0.5"', { substantialTickBnb: '0.5' }],
        ['true', '布尔 true', { substantialTickBnb: true }],
        ['false', '布尔 false', { substantialTickBnb: false }],
        ['null', 'null', { substantialTickBnb: null }],
        ['zero', '数字 0', { substantialTickBnb: 0 }],
        ['neg', '数字 -1', { substantialTickBnb: -1 }],
        ['valid', '数字 0.02', { substantialTickBnb: 0.02 }],
        ['absent', '缺省（factorParams 无该键）', null],
    ];
    const ops = [];
    for (const [suffix, label, fp] of cases) {
        const inst = 'faSubst_' + suffix;
        const config = fp === null ? cfg() : cfg({ fourmemeWs: { factorParams: fp } });
        ops.push({ op: 'newFa', instance: inst, config, clockNowMs: T0, expectId: 'mk_' + suffix });
        ops.push({ op: 'getInstanceState', instance: inst, expectId: 'inst_' + suffix });
    }
    return mkDef('fa-t4a-subst-tick-type-001', {
        description: 'factorParams.substantialTickBnb 类型对照：字符串"0.5"/true/false/null/0/-1/0.02/缺省；构造成功($jsUndefined)或失败($jsThrow)形状 + getInstanceState().substantialTickBnb（Number.isFinite && >0 才落值，否则 null；缺省 0.01）',
        ops,
        notes: '每 case 独立 newFa 实例（clockNowMs=T0）；newFa 带 expectId 记录构造返回/异常形状；getInstanceState 断言 substantialTickBnb',
    });
}

/* 29. p0-malformed-001（T4a QA 回修）：fitFlapP0 对 35 笔缺失字段/null/字符串/布尔/混合输入的
 *     P0 值、指纹文本/SHA1 与 __TMP__ 缓存文件行（行文本含 sha1 + p0，无绝对路径） */
function buildP0Malformed001() {
    const base = mkTicksAnchor(1);
    const mutate = (fn) => base.map((t, i) => fn(Object.assign({}, t), i));

    const lists = {
        missing: mutate((o, i) => {
            const m = i % 7;
            if (m === 0) delete o.bnb_amount;
            else if (m === 1) delete o.token_amount;
            else if (m === 2) delete o.price_bnb;
            else if (m === 3) delete o.trade_type;
            else if (m === 4) { delete o.bnb_amount; delete o.price_bnb; }
            else if (m === 5) { delete o.token_amount; delete o.trade_type; }
            else { for (const k of Object.keys(o)) delete o[k]; }
            return o;
        }),
        null: mutate((o, i) => {
            const m = i % 6;
            if (m === 0) o.trade_type = null;
            else if (m === 1) o.bnb_amount = null;
            else if (m === 2) o.token_amount = null;
            else if (m === 3) o.price_bnb = null;
            else if (m === 4) { o.bnb_amount = null; o.price_bnb = null; }
            else { o.trade_type = null; o.bnb_amount = null; o.token_amount = null; o.price_bnb = null; }
            return o;
        }),
        string: mutate((o, i) => {
            if (i % 9 === 0) o.trade_type = 'BUY';
            else if (i % 9 === 1) o.trade_type = 'sell';
            o.bnb_amount = String(o.bnb_amount);
            o.token_amount = String(o.token_amount);
            o.price_bnb = String(o.price_bnb);
            if (i % 11 === 5) o.price_bnb = '5e-9';
            return o;
        }),
        bool: mutate((o, i) => {
            const m = i % 8;
            if (m === 0) o.trade_type = true;
            else if (m === 1) o.trade_type = false;
            else if (m === 2) o.bnb_amount = true;
            else if (m === 3) o.token_amount = true;
            else if (m === 4) o.price_bnb = true;
            else if (m === 5) o.bnb_amount = true;
            else if (m === 6) o.token_amount = true;
            else o.price_bnb = true;
            return o;
        }),
        mixed: mutate((o, i) => {
            const m = i % 8;
            if (m === 0) return { trade_type: 'buy', bnb_amount: String(o.bnb_amount), token_amount: o.token_amount, price_bnb: o.price_bnb };
            if (m === 1) return { trade_type: 'sell', bnb_amount: null, token_amount: o.token_amount, price_bnb: o.price_bnb };
            if (m === 2) return { bnb_amount: o.bnb_amount, token_amount: o.token_amount, price_bnb: o.price_bnb };
            if (m === 3) return { trade_type: 'buy', bnb_amount: true, token_amount: String(o.token_amount), price_bnb: String(o.price_bnb) };
            if (m === 4) return { trade_type: 'buy', bnb_amount: o.bnb_amount, token_amount: o.token_amount, price_bnb: null };
            if (m === 5) return { trade_type: true, bnb_amount: o.bnb_amount, token_amount: null, price_bnb: o.price_bnb };
            if (m === 6) return {};
            return { trade_type: 'buy', bnb_amount: o.bnb_amount };
        }),
    };

    const specs = [
        ['missing', lists.missing],
        ['null', lists.null],
        ['string', lists.string],
        ['bool', lists.bool],
        ['mixed', lists.mixed],
    ];
    const ops = [];
    const meta = [];
    for (const [key, ticks] of specs) {
        const fpText = flapP0FingerprintText(ticks);
        const sha1 = crypto.createHash('sha1').update(fpText).digest('hex');
        if (sha1 !== flapP0Fingerprint(ticks)) {
            throw new Error(`p0-malformed: 指纹文本 helper 与 flapP0Fingerprint 不一致 (${key})`);
        }
        const p0 = jsFitFlapP0Bnb(ticks);
        meta.push({ case: key, p0, p0BitsHex: f64BitsHex(p0), sha1, fingerprintText: fpText });
        const inst = 'faP0' + key[0].toUpperCase() + key.slice(1);
        const cachePath = `__TMP__/p0-malformed-${key}.cache`;
        ops.push({ op: 'newFa', instance: inst, config: cfg({ flapP0CachePath: cachePath }), clockNowMs: T0, expectId: `mk_${key}` });
        ops.push({ op: 'fitFlapP0', instance: inst, ticks, expectId: `p0_${key}` });
        ops.push({ op: 'readCacheFile', instance: inst, path: cachePath, expectId: `cacheLine_${key}` });
        ops.push({ op: 'getInstanceState', instance: inst, expectId: `inst_${key}` });
        ops.push({ op: 'fitFlapP0', instance: inst, ticks, expectId: `p0Hit_${key}` });
        ops.push({ op: 'readCacheFile', instance: inst, path: cachePath, expectId: `cacheLineHit_${key}` });
        ops.push({ op: 'getLoggerWarnCount', instance: inst, expectId: `warn_${key}` });
    }
    // 第二个实例从同一 __TMP__ 缓存文件加载命中（mixed）
    const mixedCache = '__TMP__/p0-malformed-mixed.cache';
    ops.push({ op: 'newFa', instance: 'faP0MixedReload', config: cfg({ flapP0CachePath: mixedCache }), clockNowMs: T0, expectId: 'mk_mixedReload' });
    ops.push({ op: 'fitFlapP0', instance: 'faP0MixedReload', ticks: lists.mixed, expectId: 'p0_mixedReload' });
    ops.push({ op: 'getInstanceState', instance: 'faP0MixedReload', expectId: 'inst_mixedReload' });
    ops.push({ op: 'readCacheFile', instance: 'faP0MixedReload', path: mixedCache, expectId: 'cacheLine_mixedReload' });
    ops.push({ op: 'getLoggerWarnCount', instance: 'faP0MixedReload', expectId: 'warn_mixedReload' });
    // path=null 直算对照（mixed）
    ops.push({ op: 'newFa', instance: 'faP0NoCache', config: cfg(), clockNowMs: T0, expectId: 'mk_mixedNoCache' });
    ops.push({ op: 'fitFlapP0', instance: 'faP0NoCache', ticks: lists.mixed, expectId: 'p0_mixedNoCache' });
    ops.push({ op: 'getInstanceState', instance: 'faP0NoCache', expectId: 'inst_mixedNoCache' });
    ops.push({ op: 'getLoggerWarnCount', instance: 'faP0NoCache', expectId: 'warn_mixedNoCache' });

    return mkDef('fa-t4a-p0-malformed-001', {
        description: 'fitFlapP0 畸形输入（35 笔，基于 mkTicks(1)）：缺失字段 / null / 字符串数值字段 / 布尔字段（trade_type 与数值字段 true）/ 混合；记录 P0、指纹文本/SHA1（note + 缓存行/内存 cache map）、__TMP__ 缓存文件首写行与重复命中不重写、二实例加载命中、path=null 直算对照',
        ops,
        notes: `P0 位型(hex)/SHA1/指纹文本: ${JSON.stringify(meta)}`,
    });
}

/* 30. lazy-patch-null-001（T4a QA 回修）：_recentCumBnb/_recentCumStartTs/_rtArrivalSeq/
 *     _bcRing/_bcArm 初始 undefined → patch null → patch undefined → 具体值 → 混合，逐次 getTokenState 编码 */
function buildLazyPatchNull001() {
    const token = '0xlazy';
    const fields = ['_recentCumBnb', '_recentCumStartTs', '_rtArrivalSeq', '_bcRing', '_bcArm'];
    const allNull = Object.fromEntries(fields.map((f) => [f, null]));
    const allUndef = Object.fromEntries(fields.map((f) => [f, undefined]));
    const ops = [
        { op: 'registerToken', token, info: { createdAtMs: T0, totalSupply: 1e9, symbol: 'LAZY' }, expectId: 'reg' },
        { op: 'getTokenState', token, fields, expectId: 'stInitial' },
        { op: 'patchTokenState', token, fields: allNull, expectId: 'patchNull' },
        { op: 'getTokenState', token, fields, expectId: 'stNull' },
        { op: 'patchTokenState', token, fields: allUndef, expectId: 'patchUndefined' },
        { op: 'getTokenState', token, fields, expectId: 'stUndefined' },
        {
            op: 'patchTokenState', token,
            fields: {
                _recentCumBnb: 1.5,
                _recentCumStartTs: 1234,
                _rtArrivalSeq: 7,
                _bcRing: [{ ms: T0 + 1000, side: 'buy', w: '0xw1', bnb: 0.01 }],
                _bcArm: { t0Ms: T0 + 2000, ownWallets: [] },
            },
            expectId: 'patchConcrete',
        },
        { op: 'getTokenState', token, fields, expectId: 'stConcrete' },
        {
            op: 'patchTokenState', token,
            fields: {
                _recentCumBnb: undefined,
                _recentCumStartTs: null,
                _rtArrivalSeq: 0,
                _bcRing: null,
                _bcArm: undefined,
            },
            expectId: 'patchMixed',
        },
        { op: 'getTokenState', token, fields, expectId: 'stMixed' },
    ];
    return mkDef('fa-t4a-lazy-patch-null-001', {
        description: '惰性字段编码：register 后初始 undefined（$jsUndefined）→ patchTokenState 全部赋 null → 全部赋 undefined → 具体值（数值/时间戳/序号/数组/对象）→ 混合（undefined/null/0/null/undefined）；每步 getTokenState 显式 5 字段编码（覆盖初始 undefined）',
        ops,
        notes: '_bcRing/_bcArm 具体值取普通数组/对象（不用 Set，避免编码形态干扰 null-vs-undefined 对照）；patch 返回 undefined 形状也由 expectId 锁定',
    });
}

/* 31. patch-token-address-001（T4a QA 回修）：register 0xold → patchTokenState tokenAddress=0xnew
 *     → processTick(0xold) → buildFactorMap(0xold) + lifetime 键（lifetimeVolumes=0xnew / tradedBlockCountsByToken=0xold） */
function buildPatchTokenAddress001() {
    const oldTok = '0xold';
    const newTok = '0xnew';
    const ops = [
        { op: 'registerToken', token: oldTok, info: { createdAtMs: T0, totalSupply: 1e9, symbol: 'OLD' }, expectId: 'reg' },
        { op: 'getTokenState', token: oldTok, fields: ['tokenAddress', 'registered', 'createdAtMs'], expectId: 'stBefore' },
        { op: 'patchTokenState', token: oldTok, fields: { tokenAddress: newTok }, expectId: 'patch' },
        { op: 'getTokenState', token: oldTok, fields: ['tokenAddress', 'registered'], expectId: 'stPatched' },
        { op: 'getTokenState', token: newTok, fields: ['tokenAddress'], expectId: 'stNewMissing' },
        {
            op: 'processTick',
            tick: tick(oldTok, {
                trade_type: 'buy', trader_address: '0xpa1', sender_address: '0xpa1',
                price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.01, token_amount: 1000,
                block_number: 100, timestamp: T0 + 1000, tx_hash: '0xpa1', log_index: 1,
            }),
            expectId: 'pt1',
        },
        {
            op: 'processTick',
            tick: tick(oldTok, {
                trade_type: 'sell', trader_address: '0xpa2', sender_address: '0xpa2',
                price_bnb: 1.2e-5, price_usd: 0.0072, bnb_amount: 0.004, token_amount: 400,
                block_number: 101, timestamp: T0 + 2000, tx_hash: '0xpa2', log_index: 2,
            }),
            expectId: 'pt2',
        },
        { op: 'buildFactorMap', token: oldTok, now: T0 + 3000, expectId: 'snapOld' },
        { op: 'buildFactorMap', token: newTok, now: T0 + 3000, expectId: 'snapNewMissing' },
        {
            op: 'getTokenState', token: oldTok,
            fields: ['tokenAddress', 'tradeCount', 'buyCount', 'sellCount', 'totalBuyBnb', 'totalSellBnb', 'totalBuyTokens', 'totalSellTokens', 'tickCount', 'lastTickAt'],
            expectId: 'stFinal',
        },
        { op: 'getInstanceState', expectId: 'inst' },
        { op: 'getStats', expectId: 'stats' },
    ];
    return mkDef('fa-t4a-patch-token-address-001', {
        description: 'tokenAddress patch：_states 键仍为 0xold，state.tokenAddress=0xnew；processTick(0xold) 后 lifetimeVolumes 键=0xnew（processTick/buildFactorMap 读 state.tokenAddress），tradedBlockCountsByToken 键=0xold；getTokenState(0xnew)=null；事件 tokenAddress=0xold；lifetimeBuy/SellVolumeBnb 走 0xnew',
        ops,
        notes: '断言点：inst.lifetimeVolumes $jsMap 仅 0xnew 键；inst.tradedBlockCountsByToken $jsMap 仅 0xold 键（计数 2）；snapOld.lifetimeBuyVolumeBnb/sell 为累计值；snapNewMissing=null',
    });
}

/* 32. trade-type-null-001（T4a QA 回修）：processTick/applyWalletTick 事件 payload trade_type
 *     null vs 字段缺失对照（trade_type 输出见 events；因子/状态差异对照） */
function buildTradeTypeNull001() {
    const stateFields = [
        'tradeCount', 'buyCount', 'sellCount', 'totalBuyBnb', 'totalSellBnb',
        'totalBuyTokens', 'totalSellTokens', 'uniqueTraders',
        '_buyerAddresses', '_sellerAddresses', '_walletNetTokens', 'holderCount',
        '_firstTradeAtMs', '_firstBuyPriceBnb',
    ];
    const baseFields = (token, extra = {}) => tick(token, Object.assign({
        trader_address: '0xw1', sender_address: '0xw1',
        price_bnb: 1e-5, price_usd: 0.006, bnb_amount: 0.02, token_amount: 2000,
        block_number: 100, timestamp: T0 + 1000, tx_hash: '0xnt', log_index: 1,
    }, extra));
    const nullTick = (token, extra = {}) => baseFields(token, Object.assign({ trade_type: null }, extra));
    const missingTick = (token, extra = {}) => without(baseFields(token, extra), ['trade_type']);

    const tokPN = '0xptn';
    const tokPM = '0xptm';
    const tokAN = '0xawtn';
    const tokAM = '0xawtm';
    const ops = [
        // processTick：null vs 字段缺失
        { op: 'registerToken', token: tokPN, info: { createdAtMs: T0, totalSupply: 1e9, symbol: 'PN' } },
        { op: 'registerToken', token: tokPM, info: { createdAtMs: T0, totalSupply: 1e9, symbol: 'PM' } },
        {
            op: 'processTick',
            tick: nullTick(tokPN, { trader_address: '0xptw', sender_address: '0xptw', tx_hash: '0xpt1' }),
            expectId: 'ptNull',
        },
        {
            op: 'processTick',
            tick: missingTick(tokPM, { trader_address: '0xptw', sender_address: '0xptw', tx_hash: '0xpt1' }),
            expectId: 'ptMissing',
        },
        { op: 'buildFactorMap', token: tokPN, now: T0 + 2000, expectId: 'snapPtNull' },
        { op: 'buildFactorMap', token: tokPM, now: T0 + 2000, expectId: 'snapPtMissing' },
        { op: 'getTokenState', token: tokPN, fields: stateFields, expectId: 'stPtNull' },
        { op: 'getTokenState', token: tokPM, fields: stateFields, expectId: 'stPtMissing' },
        // applyWalletTick：价格段 defer（emitFactors:false）→ wallet 段 trade_type null vs 缺失
        { op: 'registerToken', token: tokAN, info: { createdAtMs: T0, totalSupply: 1e9, symbol: 'AN' } },
        { op: 'registerToken', token: tokAM, info: { createdAtMs: T0, totalSupply: 1e9, symbol: 'AM' } },
        {
            op: 'processTick',
            tick: baseFields(tokAN, {
                trade_type: 'buy', trader_address: '0xrouter', sender_address: null,
                bnb_amount: 0.03, token_amount: 3000, block_number: 200,
                timestamp: T0 + 2000, tx_hash: '0xaw1', log_index: 1,
            }),
            opts: { deferWallet: true, emitFactors: false },
            expectId: 'ptDeferNull',
        },
        {
            op: 'processTick',
            tick: baseFields(tokAM, {
                trade_type: 'buy', trader_address: '0xrouter', sender_address: null,
                bnb_amount: 0.03, token_amount: 3000, block_number: 200,
                timestamp: T0 + 2000, tx_hash: '0xaw1', log_index: 1,
            }),
            opts: { deferWallet: true, emitFactors: false },
            expectId: 'ptDeferMissing',
        },
        {
            op: 'applyWalletTick',
            tick: nullTick(tokAN, {
                trader_address: '0xaww', sender_address: '0xaww',
                bnb_amount: 0.03, token_amount: 3000, block_number: 200,
                timestamp: T0 + 2000, tx_hash: '0xaw1', log_index: 1,
            }),
            expectId: 'awNull',
        },
        {
            op: 'applyWalletTick',
            tick: missingTick(tokAM, {
                trader_address: '0xaww', sender_address: '0xaww',
                bnb_amount: 0.03, token_amount: 3000, block_number: 200,
                timestamp: T0 + 2000, tx_hash: '0xaw1', log_index: 1,
            }),
            expectId: 'awMissing',
        },
        { op: 'buildFactorMap', token: tokAN, now: T0 + 3000, expectId: 'snapAwNull' },
        { op: 'buildFactorMap', token: tokAM, now: T0 + 3000, expectId: 'snapAwMissing' },
        { op: 'getTokenState', token: tokAN, fields: stateFields, expectId: 'stAwNull' },
        { op: 'getTokenState', token: tokAM, fields: stateFields, expectId: 'stAwMissing' },
        { op: 'getStats', expectId: 'stats' },
    ];
    return mkDef('fa-t4a-trade-type-null-001', {
        description: 'trade_type null vs 字段缺失：processTick 事件 payload 保留 null / $jsUndefined，applyWalletTick 事件同款；两票除 token_address 外输入逐键相同（同钱包/同价/同块/同时刻/tx_hash），因子与状态逐键一致——processTick 直推两者均非 buy（buyCount=0/sellCount=1/totalSellBnb=0.02），applyWalletTick 两者均不改变价格段 buy 计数（buyCount=1/sellCount=0）',
        ops,
        notes: 'events 共 4 条：两条 processTick（null/缺失）+ 两条 applyWalletTick（null/缺失）；price段 defer 用 emitFactors:false 不产事件；除事件 tick.trade_type（null vs $jsUndefined）外两臂因子/状态全同',
    });
}

// ───────────────────────── 执行/落盘/自检 ─────────────────────────

function finalizeFixture(def) {
    const id = def.id;
    const encodedOps = encode(def.ops);
    const decodedOps = decode(encodedOps);
    const decodedDef = {
        ...def,
        ops: decodedOps,
        config: decode(encode(def.config)),
        clock: decode(encode(def.clock)),
        shared: decode(encode(def.shared)),
    };
    const out = H.executeFixture(decodedDef);
    const fixture = {
        schemaVersion: 1,
        fixtureId: id,
        slice: 'M1-T4a',
        file: id + '.json',
        module: 'richer-fa::t4a',
        baselineCommit: BASELINE_COMMIT,
        nodeVersion: process.version,
        generatedBy: GENERATED_BY,
        sourceSha256: SOURCE_SHA256,
        description: def.description,
        projection: {
            sliceKeys: T4A_KEYS,
            sliceKeyCount: T4A_KEYS.length,
            sliceKeySha256: T4A_KEY_HASH,
            fullFactorsProjected: true,
        },
        config: encode(def.config),
        clock: encode(def.clock),
        shared: encode(def.shared),
    };
    if (def.seed !== undefined) fixture.seed = def.seed;
    if (def.notes) fixture.notes = def.notes;
    if (def.includeFullFactorKeys) fixture.includeFullFactorKeys = true;
    fixture.ops = encodedOps;
    fixture.expect = out.expect;
    fixture.events = encode(out.events);
    if (out.jsOracle) fixture.jsOracle = encode(out.jsOracle);
    const body = JSON.stringify(fixture, null, 2);
    fixture.fixtureSha256 = sha256(body);
    return fixture;
}

function selfCheck(fixture, filePath) {
    // fixtureSha256 可重算
    const copy = Object.assign({}, fixture);
    const recorded = copy.fixtureSha256;
    delete copy.fixtureSha256;
    const recomputed = sha256(JSON.stringify(copy, null, 2));
    if (recomputed !== recorded) throw new Error(`${fixture.fixtureId}: fixtureSha256 不匹配`);
    // 编码校验
    validateEncoded(fixture.ops, `ops[${fixture.fixtureId}]`);
    validateEncoded(fixture.expect, `expect[${fixture.fixtureId}]`);
    validateEncoded(fixture.events, `events[${fixture.fixtureId}]`);
    validateEncoded(fixture.config, `config[${fixture.fixtureId}]`);
    if (fixture.jsOracle) validateEncoded(fixture.jsOracle, `jsOracle[${fixture.fixtureId}]`);
    // 文件回读校验
    const text = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(text);
    if (parsed.fixtureId !== fixture.fixtureId) throw new Error(`${fixture.fixtureId}: 回读 fixtureId 不符`);
    const parsedCopy = Object.assign({}, parsed);
    const parsedSha = parsedCopy.fixtureSha256;
    delete parsedCopy.fixtureSha256;
    if (sha256(JSON.stringify(parsedCopy, null, 2)) !== parsedSha) {
        throw new Error(`${fixture.fixtureId}: 文件重算 sha 不符`);
    }
    // expect 键 = ops 中声明的 expectId 集合
    const declared = new Set();
    for (const op of fixture.ops) if (op.expectId !== undefined) declared.add(op.expectId);
    const actual = new Set(Object.keys(fixture.expect));
    for (const id of declared) if (!actual.has(id)) throw new Error(`${fixture.fixtureId}: expect 缺 ${id}`);
    for (const id of actual) if (!declared.has(id)) throw new Error(`${fixture.fixtureId}: expect 多 ${id}`);
    return { id: fixture.fixtureId, ops: fixture.ops.length, expectIds: actual.size, events: fixture.events.length };
}

function main() {
    if (T4A_KEY_HASH !== EXPECTED_T4A_KEY_HASH) {
        throw new Error(`38 键 sha256 不符: ${T4A_KEY_HASH}`);
    }
    const args = process.argv.slice(2);
    let outDir = OUT_DIR;
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--out' && args[i + 1]) { outDir = path.resolve(args[++i]); }
        else if (args[i] === '--help' || args[i] === '-h') {
            console.log('用法: node scripts/rust-parity/record-fa-t4a-fixtures.cjs [--out <dir>]');
            process.exit(0);
        }
    }
    fs.mkdirSync(outDir, { recursive: true });
    // 清理旧 t4a json（只清 .json 文件）
    for (const f of fs.readdirSync(outDir)) {
        if (f.endsWith('.json')) fs.unlinkSync(path.join(outDir, f));
    }

    const defs = [
        buildDefault001(),
        buildBasic001(),
        buildDefer001(),
        buildChainlate001(),
        buildIdentity001(),
        buildHolders001(),
        buildSybil001(),
        buildWash001(),
        buildAccum001(),
        buildGrad001(),
        buildP0_001(),
        buildP0Cache001(),
        buildPrefilter001(),
        buildPrune001(),
        buildKeys001(),
        buildKeysPrefilter001(),
        buildErrors001(),
        buildEmitOff001(),
        buildState001(),
        buildMultiInstance001(),
        buildTriggerFacade001(),
        buildEncode001(),
        buildDeferOrder001(),
        buildRandomFixture(1, 20261224, { minPriceUpdateBnb: 0.001, holderDustBnb: 0.01 }),
        buildRandomFixture(2, 20261225, { holderDustBnb: 0, minPriceUpdateBnb: 0.002 }),
        buildRandomFixture(3, 20261226, { holderDustBnb: 0.005, graduationBuyKeep: 0.97, graduationSellTake: 1.03, graduationFundsBnb: 16.5, minPriceUpdateBnb: 0.001 }),
        buildPruneHelpers001(),
        buildSubstTickType001(),
        buildP0Malformed001(),
        buildLazyPatchNull001(),
        buildPatchTokenAddress001(),
        buildTradeTypeNull001(),
    ];

    const ids = new Set();
    const summary = [];
    const fixtures = [];
    for (const def of defs) {
        if (!def.id || ids.has(def.id)) throw new Error(`fixture id 重复/缺失: ${def.id}`);
        ids.add(def.id);
        const fixture = finalizeFixture(def);
        const file = path.join(outDir, fixture.fixtureId + '.json');
        fs.writeFileSync(file, JSON.stringify(fixture, null, 2) + '\n', 'utf8');
        const info = selfCheck(fixture, file);
        summary.push(info);
        fixtures.push(fixture);
    }

    // 全局自检
    const keyFixture = fixtures.find((f) => f.fixtureId === 'fa-t4a-keys-001');
    if (!keyFixture || !keyFixture.jsOracle || !keyFixture.jsOracle.getFactorKeys || !keyFixture.jsOracle.getFactorKeys[0]) {
        throw new Error('fa-t4a-keys-001 缺 jsOracle');
    }
    const oracle0 = keyFixture.jsOracle.getFactorKeys[0];
    if (oracle0.fullKeyCount !== 490) throw new Error(`JS getFactorKeys 期望 490 键，实测 ${oracle0.fullKeyCount}`);
    if (oracle0.fullKeysSha256 !== '07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039') {
        throw new Error(`JS 全量键 sha 不符: ${oracle0.fullKeysSha256}`);
    }
    const keysExpect = keyFixture.expect.keys;
    if (!keysExpect || !keysExpect.$jsSet || keysExpect.$jsSet.length !== 61) {
        throw new Error(`fa-t4a-keys-001 期望投影应为 61 键，实际 ${keysExpect && keysExpect.$jsSet ? keysExpect.$jsSet.length : '?'}`);
    }
    const p0Fixture = fixtures.find((f) => f.fixtureId === 'fa-t4a-p0-001');
    if (p0Fixture) {
        const p0 = p0Fixture.expect.stP0 && p0Fixture.expect.stP0.launchPriceBnb;
        if (p0 !== 2.91637548546756e-10) throw new Error(`fa-t4a-p0-001 拟合 P0 与锚不符: ${p0}`);
        const line = p0Fixture.expect.cacheText1;
        if (line !== '19cb3cadefc9dbe3941e2ce6b02e34739654b5a4 2.91637548546756e-10\n') {
            throw new Error(`fa-t4a-p0-001 缓存行与锚不符: ${JSON.stringify(line)}`);
        }
    }
    // T4a 键集合 = 38 literal + 23 渐进（与 JS 全集一致性的子集校验）
    const unionSorted = [...new Set([...T4A_KEYS, ...GRADUAL_KEYS])].sort();
    if (JSON.stringify(unionSorted) !== JSON.stringify(keysExpect.$jsSet)) {
        throw new Error('fa-t4a-keys-001 61 键集 != 38+23 排序');
    }

    // 新 fixtures（T4a QA 回修）自检锚点
    const subst = fixtures.find((f) => f.fixtureId === 'fa-t4a-subst-tick-type-001');
    if (subst) {
        for (const k of ['str', 'true', 'false', 'null', 'zero', 'neg']) {
            if (subst.expect['mk_' + k].$jsUndefined !== true) throw new Error(`subst ${k}: newFa 应成功返回 undefined`);
            if (subst.expect['inst_' + k].substantialTickBnb !== null) throw new Error(`subst ${k}: substantialTickBnb 应 null`);
        }
        if (subst.expect.inst_valid.substantialTickBnb !== 0.02) throw new Error('subst valid: 应 0.02');
        if (subst.expect.inst_absent.substantialTickBnb !== 0.01) throw new Error('subst absent: 应 0.01');
    }
    const p0m = fixtures.find((f) => f.fixtureId === 'fa-t4a-p0-malformed-001');
    if (p0m) {
        for (const key of ['missing', 'null', 'string', 'bool', 'mixed']) {
            const line = p0m.expect['cacheLine_' + key];
            if (typeof line !== 'string' || !/^[0-9a-f]{40} [0-9.eE+-]+\n$/.test(line)) {
                throw new Error(`p0-malformed ${key}: 缓存行形态异常 ${JSON.stringify(line)}`);
            }
            if (line.includes('__TMP__') || line.includes(ROOT)) throw new Error(`p0-malformed ${key}: 缓存行泄漏路径`);
            if (p0m.expect['cacheLineHit_' + key] !== line) throw new Error(`p0-malformed ${key}: 命中重写缓存行`);
            const em = p0m.expect['inst_' + key].flapP0Cache.$jsMap;
            if (!em || em.length !== 1 || em[0][0] !== line.slice(0, 40)) throw new Error(`p0-malformed ${key}: flapP0Cache 与缓存行不一致`);
        }
        if (p0m.expect.p0_mixedNoCache !== p0m.expect.p0_mixed) throw new Error('p0-malformed mixed: path=null 直算与缓存路径不一致');
    }
    const lazy = fixtures.find((f) => f.fixtureId === 'fa-t4a-lazy-patch-null-001');
    if (lazy) {
        const lazyFields = ['_recentCumBnb', '_recentCumStartTs', '_rtArrivalSeq', '_bcRing', '_bcArm'];
        for (const f of lazyFields) {
            if (!lazy.expect.stInitial[f] || lazy.expect.stInitial[f].$jsUndefined !== true) throw new Error(`lazy: 初始 ${f} 应 $jsUndefined`);
            if (lazy.expect.stNull[f] !== null) throw new Error(`lazy: null patch ${f} 应 null`);
            if (!lazy.expect.stUndefined[f] || lazy.expect.stUndefined[f].$jsUndefined !== true) throw new Error(`lazy: undefined patch ${f} 应 $jsUndefined`);
        }
    }
    const pta = fixtures.find((f) => f.fixtureId === 'fa-t4a-patch-token-address-001');
    if (pta) {
        const lv = pta.expect.inst.lifetimeVolumes.$jsMap;
        if (!lv || lv.length !== 1 || lv[0][0] !== '0xnew') throw new Error('patch-token-address: lifetimeVolumes 键应 0xnew');
        const counts = pta.expect.inst.tradedBlockCountsByToken.$jsMap;
        if (!counts || counts.length !== 1 || counts[0][0] !== '0xold' || counts[0][1] !== 2) throw new Error('patch-token-address: tradedBlockCountsByToken 键应 0xold=2');
        if (pta.expect.snapNewMissing !== null) throw new Error('patch-token-address: buildFactorMap(0xnew) 应 null');
    }
    const ttn = fixtures.find((f) => f.fixtureId === 'fa-t4a-trade-type-null-001');
    if (ttn) {
        if (ttn.events.length !== 4) throw new Error('trade-type-null: events 应 4 条');
        const tt = ttn.events.map((e) => e.tick.trade_type);
        if (!(tt[0] === null && tt[1] && tt[1].$jsUndefined === true && tt[2] === null && tt[3] && tt[3].$jsUndefined === true)) {
            throw new Error(`trade-type-null: events trade_type 形态异常 ${JSON.stringify(tt)}`);
        }
        if (JSON.stringify(ttn.expect.snapPtNull) !== JSON.stringify(ttn.expect.snapPtMissing)) throw new Error('trade-type-null: processTick 两臂因子应一致');
        if (JSON.stringify(ttn.expect.snapAwNull) !== JSON.stringify(ttn.expect.snapAwMissing)) throw new Error('trade-type-null: applyWalletTick 两臂因子应一致');
        if (JSON.stringify(ttn.expect.stPtNull) !== JSON.stringify(ttn.expect.stPtMissing)) throw new Error('trade-type-null: processTick 两臂状态应一致');
        if (JSON.stringify(ttn.expect.stAwNull) !== JSON.stringify(ttn.expect.stAwMissing)) throw new Error('trade-type-null: applyWalletTick 两臂状态应一致');
    }

    // 期望总览输出
    console.log(`M1-T4a fixtures 录制完成：${fixtures.length} 个文件 -> ${path.relative(ROOT, outDir)}/`);
    console.log(`38 键 sha256 = ${T4A_KEY_HASH}（与 spec 一致）`);
    console.log(`JS getFactorKeys 全量 490 键 sha256 = ${oracle0.fullKeysSha256}`);
    let totalOps = 0;
    let totalExpect = 0;
    let totalEvents = 0;
    for (const s of summary) {
        totalOps += s.ops; totalExpect += s.expectIds; totalEvents += s.events;
        console.log(`  ${s.id}: ops=${s.ops} expectIds=${s.expectIds} events=${s.events}`);
    }
    console.log(`合计：${fixtures.length} fixtures / ${totalOps} ops / ${totalExpect} expectIds / ${totalEvents} events`);
}

if (require.main === module) {
    main();
}

module.exports = { main, buildDefault001 };
