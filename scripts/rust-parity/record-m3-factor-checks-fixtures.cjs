#!/usr/bin/env node
'use strict';
/**
 * M3 factor-checks JS oracle fixture 录制器（零 DB 零网络，固定时钟 UTC）。
 *
 * 用法：
 *   node scripts/rust-parity/record-m3-factor-checks-fixtures.cjs          # 录制并写 rust/fixtures/analysis/factor-checks/
 *   node scripts/rust-parity/record-m3-factor-checks-fixtures.cjs --check  # 确定性重放：重算并与现有文件逐字节比对（不写）
 *
 * 所有 expected 均由真实 JS 源码执行得出（harness executeFixture / 真实 require），禁止手算；
 * 编码协议：scripts/rust-parity/core-fixture-codec.cjs（$jsNumber/$jsUndefined/$jsSet/$jsMap/$jsThrow）。
 * 例外：module_registry.json 顶层 specAuthoritativeTables.runtime_v1_gate_table 为 Rust Gate 0
 * 策略表（spec §10.7 明文非 JS oracle；权威实现=richer-strategy gate0.rs）。
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const codec = require('./core-fixture-codec.cjs');
const H = require('./m3-factor-checks-harness.cjs');
const { encode, decode, validateEncoded, sha256 } = codec;

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'analysis', 'factor-checks');
const SPEC_REL = 'docs/rust-migration/specs/richer-analysis/factor-checks.md';
const BASELINE_COMMIT = '093732b360a3301b47c136114567afcf3b8284df';
const GENERATED_BY = 'scripts/rust-parity/record-m3-factor-checks-fixtures.cjs';
const SPEC_SHA256 = sha256(fs.readFileSync(path.join(ROOT, SPEC_REL), 'utf8'));
assert.strictEqual(SPEC_SHA256, '7c487073fff4709470bb0efc96bd5550307ad6885f281270eb4498ad9711b269', 'spec sha256 不是 QA PASS 的 r3');

const SOURCE_FILES = [
    'src/market-analysis/factor-pre-buy-check.js',
    'src/market-analysis/factor-responders.js',
    'src/trading-engine/core/gate-layer.js',
    'src/market-analysis/module-registry.js',
    'src/market-analysis/act-judge.js',
    'src/market-analysis/act-stage.js',
    'src/market-analysis/CheatCheckService.js',
    'src/market-analysis/BuyPointCheckService.js',
    'src/market-analysis/point-type-router.js',
    'src/market-analysis/cheat-grade.js',
    'src/market-analysis/cheat-result-mapper.js',
    'src/market-analysis/buy-point-result-mapper.js',
    'src/market-analysis/tpa-gate.js',
    'src/market-analysis/stall-restart.js',
    'src/market-analysis/cheat-snapshot.js',
    'src/market-analysis/buy-point-snapshot.js',
    'src/market-analysis/llm/cheat-questions.mjs',
    'src/market-analysis/llm/buy-point-questions.mjs',
    'docs/rust-migration/pointtype-arm-matrix.json',
];
const SOURCE_SHA256 = {};
for (const f of SOURCE_FILES.slice().sort()) {
    SOURCE_SHA256[f] = sha256(fs.readFileSync(path.join(ROOT, f), 'utf8'));
}

const M = H.mods();
const FP = M.FP;
const FR = M.FR;
const GL = M.GL;
const MR = M.MR;
const AJ = M.AJ;
const AS = M.AS;
const CCA = M.CCA;
const BPS = M.BPS;
const BPM = M.BPM;
const PTR = M.PTR;
const MATRIX = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/rust-migration/pointtype-arm-matrix.json'), 'utf8'));

// ────────────────────────── 小工具 ──────────────────────────
const hasOwn = (o, k) => o !== null && o !== undefined && Object.prototype.hasOwnProperty.call(o, k);
const mkOp = (expectId, op, input = {}) => ({ expectId, op, input });
const mkCall = (expectId, module, fn, args = []) => mkOp(expectId, 'js.callExport', { module, fn, args });
const mkFpCall = (expectId, fn, args = []) => mkOp(expectId, 'fp.callExport', { fn, args });
const mkEval = (expectId, args, extra = {}) => mkOp(expectId, 'fp.evaluateSummary', { args, ...extra });
const mkFull = (expectId, args) => mkOp(expectId, 'fp.evaluateFull', { args });

const W = (maxBuyBnb) => ({ maxBuyBnb });
const cleanSnap = (over = {}) => Object.assign({
    ticks: [{ dt: 400 }],
    wallets: [W(0.2994)],
    buyDerived: { activity: { nearTail10BuyN: 3, nearTail10SellBnb: 0.2 } },
    cheatDerived: {},
}, over);
const snapFamThin = () => cleanSnap({
    buyDerived: {
        activity: { nearTail10BuyN: 3, nearTail10SellBnb: 0.2 },
        famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5 },
    },
    cheatDerived: { totalBuyBnb: 1 },
});
const snapFamDump = () => cleanSnap({
    buyDerived: {
        activity: { nearTail10BuyN: 3 },
        famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5 },
        chg30Pct: -20,
    },
    cheatDerived: { totalBuyBnb: 10 },
});
const snapFamFollowExempt = () => cleanSnap({
    buyDerived: {
        activity: { nearTail10BuyN: 3 },
        famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5, famousFollowBnb: 0.1 },
    },
    cheatDerived: { totalBuyBnb: 1 },
});

// ────────────────────────── 文件级 fixture 构建 ──────────────────────────
const ALL_FILES = [];
const GLOBAL_EXPECT_IDS = new Set();

/** 稳定 pretty 序列化：对象逐键多行；纯值数组与矩阵元组数组内联压缩（避免 80,660 投影缩进膨胀） */
function prettySerialize(v, indent = 0) {
    const pad = '  '.repeat(indent);
    if (v === null) return 'null';
    const t = typeof v;
    if (t !== 'object') {
        const j = JSON.stringify(v);
        if (j === undefined) throw new Error('prettySerialize: undefined 值不可序列化');
        return j;
    }
    if (Array.isArray(v)) {
        if (v.length === 0) return '[]';
        const flat = v.every((x) => x === null || typeof x !== 'object' || Array.isArray(x));
        if (flat) {
            if (v.every((x) => Array.isArray(x)) && v.length > 20) {
                return '[\n' + v.map((x) => `${pad}  ${JSON.stringify(x)}`).join(',\n') + `\n${pad}]`;
            }
            return JSON.stringify(v);
        }
        return '[\n' + v.map((x) => `${pad}  ${prettySerialize(x, indent + 1)}`).join(',\n') + `\n${pad}]`;
    }
    const keys = Object.keys(v);
    if (!keys.length) return '{}';
    return '{\n' + keys.map((k) => `${pad}  ${JSON.stringify(k)}: ${prettySerialize(v[k], indent + 1)}`).join(',\n') + `\n${pad}}`;
}
function serializeDoc(v) { return prettySerialize(v, 0) + '\n'; }

function assertNoPathLeak(text, label) {
    for (const needle of [ROOT, '/Users/', '/home/', 'C:\\\\Users']) {
        if (text.includes(needle)) throw new Error(`${label}: fixture 泄漏本机路径 ${needle}`);
    }
}

async function finalizeFile(spec) {
    const {
        file, module, jsModule, description, clock, extra = {},
    } = spec;
    const fixturesRaw = [];
    const allExpectIds = [];
    const allJsOnly = [];
    for (const fx of spec.fixtures) {
        if (!Array.isArray(fx.ops)) throw new Error(`${file}/${fx.id}: ops 须为数组`);
        const opsEncoded = fx.ops.map((o) => encode(o));
        validateEncoded(opsEncoded, `${file}/${fx.id}.ops`);
        // 首次真实 JS 执行（ops 输入为 JS 值）
        const runner1 = new H.M3FactorChecksFixtureRunner({ ops: fx.ops });
        await runner1.run();
        const expect = runner1.expect;
        validateEncoded(expect, `${file}/${fx.id}.expect`);
        const expectIds = Object.keys(expect);
        assert.strictEqual(expectIds.length, runner1.opCount, `${file}/${fx.id}: expect 数量不一致`);
        // 解码重放：从编码后的 ops 还原再执行，期望逐键逐序一致
        const decodedOps = opsEncoded.map((o) => decode(o));
        const runner2 = new H.M3FactorChecksFixtureRunner({ ops: decodedOps });
        await runner2.run();
        assert.strictEqual(JSON.stringify(runner2.expect), JSON.stringify(expect), `${file}/${fx.id}: 重放 expect 不一致（含键序）`);
        // 编码重放：验证执行器 verify 路径（decoded ops + encoded expect）
        const verifyOut = await H.executeFixture({ ops: decodedOps, expect }, { verify: true });
        assert.strictEqual(JSON.stringify(verifyOut.expect), JSON.stringify(expect));
        const jsOnly = fx.ops.filter((o) => o.jsOnly === true).map((o) => o.expectId);
        for (const id of expectIds) {
            if (GLOBAL_EXPECT_IDS.has(id)) throw new Error(`expectId 全局重复: ${id}`);
            GLOBAL_EXPECT_IDS.add(id);
            allExpectIds.push(id);
        }
        allJsOnly.push(...jsOnly);
        fixturesRaw.push({
            id: fx.id,
            description: fx.description,
            sourceTest: fx.sourceTest || null,
            notes: fx.notes || null,
            ops: opsEncoded,
            expect,
        });
    }
    const raw = {
        schemaVersion: 1,
        file,
        module,
        jsModule,
        baselineCommit: BASELINE_COMMIT,
        nodeVersion: process.version,
        generatedBy: GENERATED_BY,
        spec: SPEC_REL,
        specSha256: SPEC_SHA256,
        sourceSha256: SOURCE_SHA256,
        clock: clock || { tz: 'UTC', frozenNowMs: H.FIXED_NOW, note: '服务层 op 临时冻结 Date.now；纯函数模块零时钟' },
        encoding: {
            codec: 'scripts/rust-parity/core-fixture-codec.cjs',
            conventions: '$jsNumber: NaN/Infinity/-Infinity/-0；$jsUndefined；$jsSet；$jsMap；$jsThrow{name,message}；缺失键≠null',
        },
        description,
        ...extra,
        expectIds: allExpectIds,
        jsOnlyExpectIds: allJsOnly,
        fixtures: fixturesRaw,
    };
    validateEncoded(raw.fixtures, `${file}.fixtures`);
    raw.fixtureSha256 = sha256(prettySerialize(raw, 0));
    const copy = { ...raw };
    delete copy.fixtureSha256;
    assert.strictEqual(sha256(prettySerialize(copy, 0)), raw.fixtureSha256, `${file}: fixtureSha256 不自洽`);
    const text = serializeDoc(raw);
    assertNoPathLeak(text, file);
    ALL_FILES.push({ file, raw, text });
    return raw;
}

function logical(id, description, sourceTest, ops, notes = null) {
    return { id, description, sourceTest, notes, ops };
}

// ────────────────────────── FP 119 门/120 臂边界表 ──────────────────────────
function buildArmCases() {
    const FP = M.FP;
function cleanSnap(over = {}) {
  return Object.assign({
    ticks: [{ dt: 400 }],
    wallets: [{ maxBuyBnb: 0.2994 }],
    buyDerived: { activity: { nearTail10BuyN: 3, nearTail10SellBnb: 0.2 } },
    cheatDerived: {},
  }, over);
}
const ARM_CASES = [];
function addSimpleTf(gate, key, op, v, eps) {
  const cases = [];
  cases.push(['hit', { [key]: op==='gt'? v+eps : op==='lt'? v-eps : v }, true]);
  cases.push(['inside', { [key]: op==='ge'||op==='gt' ? v+1 : (op==='le'||op==='lt' ? v-1 : v) }, true]);
  if (op === 'ge' || op === 'gt') cases.push(['miss_below', { [key]: op==='ge' ? v-eps : v }, false]);
  if (op === 'le' || op === 'lt') cases.push(['miss_above', { [key]: op==='le' ? v+eps : v }, false]);
  if (op === 'eq') cases.push(['miss_above', { [key]: v+1 }, false]);
  ARM_CASES.push({ gate, code: gate, keys: [key], cases: cases.map(([name, tf, expectHit]) => ({ name, tf, expectHit })) });
}
function addTf(gate, code, keys, cases, optsExtra) {
  ARM_CASES.push({ gate, code, keys, cases: cases.map(([name, tf, expectHit]) => ({ name, tf, expectHit })), optsExtra });
}
function addSnap(gate, code, cases) {
  ARM_CASES.push({ gate, code, keys: [], cases: cases.map(([name, snap, tf, expectHit]) => ({ name, snapshot: snap, tf, expectHit })) });
}

addSimpleTf('quiet_hold_post_bigbuy_churn_high','tradesPerSecSinceFirstBigBuy05','ge',0.33,0.01);
addSimpleTf('quiet_hold_mcap_low','marketCap','le',15,0.01);
addSimpleTf('quiet_hold_top2_concentrated','top2HolderCircPct','ge',20,0.01);
addSimpleTf('hhr_weak_rebound_low','reboundFromLow5sPct','le',7,0.01);
addSimpleTf('organic_max_block_buy_wallets_low','maxBlockBuyWallets','le',4,0.01);
addSimpleTf('hhr_price_vs_mean180_low','priceVsMean180Pct','le',1.56,0.01);
addSimpleTf('hmct_holders_ex_dust_low','holdersExDust','le',21,0.01);
addSimpleTf('organic_dev_selfbuy_high','devSelfBuySupplyPct','ge',7.5,0.01);
addSimpleTf('confirm_age_stale','tokenAgeSec','ge',8,0.01);
addSimpleTf('epr_rebound_chase_5s_high','chg5Pct','ge',20,0.01);
addSimpleTf('mm_late_shape_broken','mmShapeBrokenStrictSec','ge',5,0.01);
addSimpleTf('mm_late_no_pit_drop','maxBlockDropPct','le',5,0.01);
addSimpleTf('epr_abs_max_block_buy_wallets_low','maxBlockBuyWallets','le',5,0.01);
addSimpleTf('epr_abs_mcap_from_peak_high','mcapFromPeakPct','ge',40,0.01);
addSimpleTf('epr_abs_fall_stale','fallLegSec','ge',9,0.01);
addSimpleTf('mm_early_fall_leg_stale','fallLegSec','ge',0.55,0.001);
addSimpleTf('mm_early_sellpoint_famous_sell_high','recentFamousSellBnb','gt',0.795,0.0001);
addTf('holder_trend_loss','holder_trend_loss',['holderTrendSlope','holderTrendGrowthRatio'],[
 ['hit',{holderTrendSlope:-0.05,holderTrendGrowthRatio:-25},true],
 ['inside',{holderTrendSlope:-0.06,holderTrendGrowthRatio:-30},true],
 ['miss_slope',{holderTrendSlope:-0.049,holderTrendGrowthRatio:-25},false],
 ['miss_growth',{holderTrendSlope:-0.05,holderTrendGrowthRatio:-24},false],
 ['nonfinite_neg_inf_hit',{holderTrendSlope:-Infinity,holderTrendGrowthRatio:-Infinity},true],
 ['nonfinite_pos_inf_miss',{holderTrendSlope:Infinity,holderTrendGrowthRatio:-30},false],
 ['nonfinite_nan_miss',{holderTrendSlope:NaN,holderTrendGrowthRatio:-30},false],
]);
addTf('wash_wallet','wash_wallet_cluster',['buyCountRatioPct','washWalletCount'],[
 ['hit',{buyCountRatioPct:80.0001,washWalletCount:6},true],
 ['inside',{buyCountRatioPct:90,washWalletCount:10},true],
 ['miss_ratio',{buyCountRatioPct:80,washWalletCount:6},false],
 ['miss_wallets',{buyCountRatioPct:81,washWalletCount:5},false],
 ['nonfinite_inf_hit',{buyCountRatioPct:Infinity,washWalletCount:Infinity},true],
 ['nonfinite_nan_miss',{buyCountRatioPct:NaN,washWalletCount:6},false],
 ['nonfinite_neg_inf_miss',{buyCountRatioPct:-Infinity,washWalletCount:6},false],
]);
addTf('split_buy','split_buy_mid',['splitBuyBnb90'],[
 ['hit',{splitBuyBnb90:0.3},true],['inside',{splitBuyBnb90:0.5},true],
 ['miss_low',{splitBuyBnb90:0.2999},false],['miss_high',{splitBuyBnb90:1},false],
 ['nonfinite_inf_miss',{splitBuyBnb90:Infinity},false],
 ['nonfinite_nan_miss',{splitBuyBnb90:NaN},false],
 ['nonfinite_neg_inf_miss',{splitBuyBnb90:-Infinity},false],
 ['nonfinite_neg_zero_hit',{splitBuyBnb90:-0},false],
]);
addTf('gap_split','gap_split_shape',['legMaxGapSec','legGapRatioPct','legPrePostBuyRatioPct'],[
 ['hit',{legMaxGapSec:95,legGapRatioPct:90,legPrePostBuyRatioPct:400.01},true],
 ['inside',{legMaxGapSec:100,legGapRatioPct:95,legPrePostBuyRatioPct:500},true],
 ['miss_rr',{legMaxGapSec:95,legGapRatioPct:90,legPrePostBuyRatioPct:400},false],
 ['miss_sec',{legMaxGapSec:94,legGapRatioPct:90,legPrePostBuyRatioPct:500},false],
 ['miss_ratio',{legMaxGapSec:95,legGapRatioPct:89,legPrePostBuyRatioPct:500},false],
 ['nonfinite_inf_hit',{legMaxGapSec:Infinity,legGapRatioPct:Infinity,legPrePostBuyRatioPct:Infinity},true],
 ['nonfinite_neg_inf_miss',{legMaxGapSec:-Infinity,legGapRatioPct:90,legPrePostBuyRatioPct:500},false],
 ['nonfinite_nan_miss',{legMaxGapSec:NaN,legGapRatioPct:90,legPrePostBuyRatioPct:500},false],
]);
addTf('late_reheat','late_reheat',['tokenAgeSec','actTotalBnb30s'],[
 ['hit',{tokenAgeSec:300,actTotalBnb30s:0.3},true],
 ['inside',{tokenAgeSec:400,actTotalBnb30s:1},true],
 ['miss_age',{tokenAgeSec:299,actTotalBnb30s:0.3},false],
 ['miss_act',{tokenAgeSec:300,actTotalBnb30s:0.2999},false],
 ['nonfinite_inf_hit',{tokenAgeSec:Infinity,actTotalBnb30s:Infinity},true],
 ['nonfinite_neg_inf_miss',{tokenAgeSec:-Infinity,actTotalBnb30s:0.3},false],
 ['nonfinite_nan_miss',{tokenAgeSec:NaN,actTotalBnb30s:0.3},false],
]);
addSimpleTf('crowd_buy_in','crowdWallets30s','ge',12,0.001);
addTf('rise_leg_absent','rise_leg_absent',['riseLegSec','fallLegSec'],[
 ['hit',{riseLegSec:0,fallLegSec:0.1},true],['hit_neg_zero_rise',{riseLegSec:-0,fallLegSec:0.1},true],
 ['miss_fall0',{riseLegSec:0,fallLegSec:0},false],['miss_rise',{riseLegSec:0.1,fallLegSec:0.1},false],
 ['miss_nan',{riseLegSec:NaN,fallLegSec:0.1},false],
]);
addSimpleTf('spike_end_entry','riseLegTailJumpSharePct','ge',50,0.01);
addSimpleTf('rise_leg_too_short','riseLegSec','lt',30,0.01);
addSimpleTf('rise_leg_start_high','riseLegStartVsFirstPct','gt',30,0.01);
addTf('tiny_buy_crowd','tiny_buy_crowd',['buyCount60s','tinyBuySharePct60s'],[
 ['hit',{buyCount60s:5,tinyBuySharePct60s:75},true],['inside',{buyCount60s:8,tinyBuySharePct60s:90},true],
 ['miss_count',{buyCount60s:4,tinyBuySharePct60s:75},false],['miss_share',{buyCount60s:5,tinyBuySharePct60s:74.99},false],
]);
// launch_bundle_dom
addSnap('launch_bundle_dom','launch_bundle_dom',[
 ['hit', cleanSnap({buyDerived:{activity:{nearTail10BuyN:3,nearTail10SellBnb:0.2},launchSquad:{domPct:30}}}), {}, true],
 ['inside', cleanSnap({buyDerived:{launchSquad:{domPct:50}}}), {}, true],
 ['miss', cleanSnap({buyDerived:{launchSquad:{domPct:29.99}}}), {}, false],
 ['nonfinite_inf_hit', cleanSnap({buyDerived:{launchSquad:{domPct:Infinity}}}), {}, true],
 ['nonfinite_neg_inf_miss', cleanSnap({buyDerived:{launchSquad:{domPct:-Infinity}}}), {}, false],
 ['nonfinite_nan_miss', cleanSnap({buyDerived:{launchSquad:{domPct:NaN}}}), {}, false],
 ['string_miss', cleanSnap({buyDerived:{launchSquad:{domPct:'30'}}}), {}, false],
 ['missing_squad', cleanSnap({buyDerived:{}}), {}, false],
]);
addTf('dev_unwound','dev_unwound',['devSelfBuySupplyPct','devHoldSupplyPct'],[
 ['hit',{devSelfBuySupplyPct:7.5,devHoldSupplyPct:3.75},true],
 ['hit_dust',{devSelfBuySupplyPct:7.5,devHoldSupplyPct:1},true],
 ['inside_high',{devSelfBuySupplyPct:10,devHoldSupplyPct:6},true],
 ['miss_hold1_01',{devSelfBuySupplyPct:7.5,devHoldSupplyPct:1.01},false],
 ['miss_hold3_74',{devSelfBuySupplyPct:7.5,devHoldSupplyPct:3.74},false],
 ['miss_sb',{devSelfBuySupplyPct:7.49,devHoldSupplyPct:4},false],
]);
addTf('mm_heavy_sell_pressure','mm_heavy_sell_pressure',['blkNetBuyRatioPct','currentVsLaunchPct'],[
 ['hit',{blkNetBuyRatioPct:-0.01,currentVsLaunchPct:110.01},true],
 ['inside',{blkNetBuyRatioPct:-10,currentVsLaunchPct:200},true],
 ['miss_net',{blkNetBuyRatioPct:0,currentVsLaunchPct:111},false],
 ['miss_cv',{blkNetBuyRatioPct:-1,currentVsLaunchPct:110},false],
]);
addTf('mm_notorious_holder','mm_notorious_holder',['notoriousWalletCircPct','notoriousWalletSupplyPct'],[
 ['hit',{notoriousWalletCircPct:10,notoriousWalletSupplyPct:10},true],
 ['inside',{notoriousWalletCircPct:20,notoriousWalletSupplyPct:20},true],
 ['miss_circ',{notoriousWalletCircPct:9.99,notoriousWalletSupplyPct:10},false],
 ['miss_supply',{notoriousWalletCircPct:10,notoriousWalletSupplyPct:9.99},false],
]);
addTf('mm_giant_buy_block','mm_giant_buy_block',['maxBlockBuyBnb'],[
 ['hit',{maxBlockBuyBnb:3.2},true],['inside',{maxBlockBuyBnb:4},true],['miss',{maxBlockBuyBnb:3.1999},false],
 ['nonfinite_inf_miss',{maxBlockBuyBnb:Infinity},false],['nonfinite_nan_miss',{maxBlockBuyBnb:NaN},false],
 ['string_miss',{maxBlockBuyBnb:'3.2'},false],
]);
addTf('mm_double_giant_block','mm_double_giant_block',['top2BlockBuyBnb'],[
 ['hit',{top2BlockBuyBnb:2.6},true],['inside',{top2BlockBuyBnb:3},true],['miss',{top2BlockBuyBnb:2.5999},false],
]);
addTf('mm_big_buyer_dumping','mm_big_buyer_dumping',['dumpingBuyerMaxBuyBnb','dumpingBuyerLastSellSec'],[
 ['hit',{dumpingBuyerMaxBuyBnb:1.5,dumpingBuyerLastSellSec:10},true],
 ['inside',{dumpingBuyerMaxBuyBnb:2,dumpingBuyerLastSellSec:0},true],
 ['miss_sec',{dumpingBuyerMaxBuyBnb:1.5,dumpingBuyerLastSellSec:10.01},false],
 ['miss_buy',{dumpingBuyerMaxBuyBnb:1.499,dumpingBuyerLastSellSec:0},false],
 ['miss_neg',{dumpingBuyerMaxBuyBnb:-1,dumpingBuyerLastSellSec:0},false],
]);
addTf('mm_pure_pair_share','mm_pure_pair_share',['bundle2WalletBnbSharePct','blockGapLe1Pct16','maxBlockBuyBnb','blockLiquidityCv','blockLiquidityMedBnb','bigBuyersCount','singleSellerBlockSellBnb','tradesNetBuyRatioLongWin','riseSpeed','riseLegSec'],[
 ['hit',{bundle2WalletBnbSharePct:92},true],
 ['miss_share91_99',{bundle2WalletBnbSharePct:91.99},false],
 ['miss_typical_exempt',{bundle2WalletBnbSharePct:92,blockGapLe1Pct16:90,maxBlockBuyBnb:0.55,blockLiquidityCv:0.65,blockLiquidityMedBnb:0.4,bigBuyersCount:4},false],
 ['miss_typical_exempt_wide',{bundle2WalletBnbSharePct:95,blockGapLe1Pct16:90,maxBlockBuyBnb:0.8,blockLiquidityCv:0.6,blockLiquidityMedBnb:0.5,bigBuyersCount:5},false],
 ['hit_typical_gap89',{bundle2WalletBnbSharePct:92,blockGapLe1Pct16:89.9,maxBlockBuyBnb:0.6,blockLiquidityCv:0.6,blockLiquidityMedBnb:0.5,bigBuyersCount:4},true],
 ['hit_typical_missing',{bundle2WalletBnbSharePct:92,blockGapLe1Pct16:90,maxBlockBuyBnb:0.6,blockLiquidityMedBnb:0.5,bigBuyersCount:4},true],
 ['hit_typical_maxblk_bad',{bundle2WalletBnbSharePct:92,blockGapLe1Pct16:90,maxBlockBuyBnb:0.81,blockLiquidityCv:0.6,blockLiquidityMedBnb:0.5,bigBuyersCount:4},true],
 ['hit_typical_med_bad',{bundle2WalletBnbSharePct:92,blockGapLe1Pct16:90,maxBlockBuyBnb:0.6,blockLiquidityCv:0.6,blockLiquidityMedBnb:0.39,bigBuyersCount:4},true],
 ['hit_typical_big_bad',{bundle2WalletBnbSharePct:92,blockGapLe1Pct16:90,maxBlockBuyBnb:0.6,blockLiquidityCv:0.6,blockLiquidityMedBnb:0.5,bigBuyersCount:3},true],
 ['miss_solo_exempt',{bundle2WalletBnbSharePct:92,singleSellerBlockSellBnb:0.8,tradesNetBuyRatioLongWin:62,riseSpeed:1000,riseLegSec:2},false],
 ['hit_solo_missing',{bundle2WalletBnbSharePct:92,singleSellerBlockSellBnb:0.8,tradesNetBuyRatioLongWin:62,riseSpeed:1000},true],
 ['hit_solo_net_bad',{bundle2WalletBnbSharePct:92,singleSellerBlockSellBnb:0.8,tradesNetBuyRatioLongWin:61.9,riseSpeed:1000,riseLegSec:2},true],
 ['hit_solo_leg_bad',{bundle2WalletBnbSharePct:92,singleSellerBlockSellBnb:0.8,tradesNetBuyRatioLongWin:62,riseSpeed:1000,riseLegSec:1.99},true],
 ['hit_solo_speed_bad',{bundle2WalletBnbSharePct:92,singleSellerBlockSellBnb:0.8,tradesNetBuyRatioLongWin:62,riseSpeed:1000.1,riseLegSec:2},true],
]);
addSimpleTf('mm_fast_block_pull','tradedBlkChg10Pct','ge',50,0.01);
addSimpleTf('mm_pulse_leg','riseConcentrationPct','ge',98,0.01);
addTf('mm_burst_then_dry','mm_burst_then_dry',['maxBlockBuyBnb','postPeakLiqPct'],[
 ['hit',{maxBlockBuyBnb:1.41,postPeakLiqPct:14.99},true],['inside',{maxBlockBuyBnb:2,postPeakLiqPct:5},true],
 ['miss_mb',{maxBlockBuyBnb:1.409,postPeakLiqPct:10},false],['miss_liq',{maxBlockBuyBnb:1.5,postPeakLiqPct:15},false],
]);
addSimpleTf('mm_holder_stall','holderTrendMedianUp','eq',0,1);
addTf('high_hold_peak_dry','high_hold_peak_dry',['postPeakLiqPct','athVsLaunchPct','relTrades60s'],[
 ['hit',{postPeakLiqPct:8,athVsLaunchPct:100,relTrades60s:15},true],
 ['inside',{postPeakLiqPct:5,athVsLaunchPct:120,relTrades60s:5},true],
 ['miss_liq',{postPeakLiqPct:8.01,athVsLaunchPct:100,relTrades60s:15},false],
 ['miss_ath',{postPeakLiqPct:5,athVsLaunchPct:99.99,relTrades60s:15},false],
 ['miss_rel',{postPeakLiqPct:5,athVsLaunchPct:100,relTrades60s:15.01},false],
]);
addTf('high_hold_long_gap','high_hold_long_gap',['maxTickGapSec','secSinceLastLongTickGap'],[
 ['hit',{maxTickGapSec:300,secSinceLastLongTickGap:599.99},true],
 ['inside',{maxTickGapSec:400,secSinceLastLongTickGap:100},true],
 ['miss_gap',{maxTickGapSec:299,secSinceLastLongTickGap:100},false],
 ['miss_recovery',{maxTickGapSec:300,secSinceLastLongTickGap:600},false],
]);
addTf('mm_multi_wallet_bundle','mm_multi_wallet_bundle',['bundle4WalletBuyerSharePct','bundle4WalletPerWalletMedianBnb'],[
 ['hit',{bundle4WalletBuyerSharePct:60,bundle4WalletPerWalletMedianBnb:0.1399},true],
 ['inside',{bundle4WalletBuyerSharePct:70,bundle4WalletPerWalletMedianBnb:0.1},true],
 ['miss_share',{bundle4WalletBuyerSharePct:59.99,bundle4WalletPerWalletMedianBnb:0.1},false],
 ['miss_med',{bundle4WalletBuyerSharePct:60,bundle4WalletPerWalletMedianBnb:0.14},false],
]);
addTf('high_hold_60s_band','high_hold_60s_band',['chg60Pct'],[
 ['hit_low',{chg60Pct:-10.01},true],['hit_high',{chg60Pct:45.01},true],
 ['inside_low',{chg60Pct:-20},true],['inside_high',{chg60Pct:60},true],
 ['miss_low_edge',{chg60Pct:-10},false],['miss_high_edge',{chg60Pct:45},false],['miss_mid',{chg60Pct:0},false],
]);
addTf('mm_exact_roundtrip','mm_exact_roundtrip',['exactRoundTripSellSharePct','crossWalletExactSellCount'],[
 ['hit',{exactRoundTripSellSharePct:85,crossWalletExactSellCount:2},true],
 ['inside',{exactRoundTripSellSharePct:95,crossWalletExactSellCount:5},true],
 ['miss_share',{exactRoundTripSellSharePct:84.99,crossWalletExactSellCount:2},false],
 ['miss_cross',{exactRoundTripSellSharePct:85,crossWalletExactSellCount:1},false],
]);
addSimpleTf('mm_big_block_buy','maxBlockBuyBnb','ge',2.6,0.001);
addSimpleTf('high_hold_mean180_premium','priceVsMean180Pct','gt',25,0.01);
addTf('mm_first_block_pump_fade','mm_first_block_pump_fade',['firstBlockRiseFromLaunchPct','firstBlockBuyAmountSharePct'],[
 ['hit',{firstBlockRiseFromLaunchPct:50,firstBlockBuyAmountSharePct:25},true],
 ['inside',{firstBlockRiseFromLaunchPct:80,firstBlockBuyAmountSharePct:40},true],
 ['miss_rise',{firstBlockRiseFromLaunchPct:49.99,firstBlockBuyAmountSharePct:25},false],
 ['miss_share',{firstBlockRiseFromLaunchPct:50,firstBlockBuyAmountSharePct:24.99},false],
]);
addSimpleTf('mm_famous_heavy','famousBuySharePct','ge',12,0.01);
addSimpleTf('high_hold_machine_net_buy','machineNetBuy180','ge',0.149,0.0001);
addSimpleTf('mm_early_high_ath','athVsFloorPct','ge',200,0.01);
addSimpleTf('mm_early_low_exact_sell','exactRoundTripSellSharePct','lt',20,0.01);
addSimpleTf('market_newborn_hot','marketNewbornCount1h','ge',98,0.01);
addTf('high_hold_thin_roundtrip','high_hold_thin_roundtrip',['exactRoundTripSellSharePct','crossWalletExactSellCount','actAvgTradeBnb','marketAvgTradeBnb10m'],[
 ['hit',{exactRoundTripSellSharePct:60,crossWalletExactSellCount:2,actAvgTradeBnb:0.1,marketAvgTradeBnb10m:1},true],
 ['inside',{exactRoundTripSellSharePct:80,crossWalletExactSellCount:3,actAvgTradeBnb:0.05,marketAvgTradeBnb10m:1},true],
 ['miss_avg',{exactRoundTripSellSharePct:60,crossWalletExactSellCount:2,actAvgTradeBnb:0.101,marketAvgTradeBnb10m:1},false],
 ['miss_share',{exactRoundTripSellSharePct:59.99,crossWalletExactSellCount:2,actAvgTradeBnb:0.1,marketAvgTradeBnb10m:1},false],
 ['miss_cross',{exactRoundTripSellSharePct:60,crossWalletExactSellCount:1,actAvgTradeBnb:0.1,marketAvgTradeBnb10m:1},false],
 ['miss_mkt0',{exactRoundTripSellSharePct:60,crossWalletExactSellCount:2,actAvgTradeBnb:0.1,marketAvgTradeBnb10m:0},false],
]);
addTf('high_hold_thin_turnover','high_hold_thin_turnover',['marketCap','actTotalBnb60s'],[
 ['hit',{marketCap:12,actTotalBnb60s:0.3599},true],
 ['inside',{marketCap:20,actTotalBnb60s:0.1},true],
 ['miss_vol',{marketCap:12,actTotalBnb60s:0.36},false],
 ['miss_mc',{marketCap:11.99,actTotalBnb60s:0.1},false],
 ['miss_mc0',{marketCap:0,actTotalBnb60s:0},false],
]);
addSimpleTf('high_hold_ma60_deep_fall','priceMa60SlopePct','lt',-15,0.01);
addTf('high_hold_near_peak_high_cap','high_hold_near_peak_high_cap',['marketCap','mcapFromPeakPct'],[
 ['hit',{marketCap:25,mcapFromPeakPct:20},true],
 ['inside',{marketCap:40,mcapFromPeakPct:10},true],
 ['miss_mc',{marketCap:24.99,mcapFromPeakPct:10},false],
 ['miss_peak',{marketCap:25,mcapFromPeakPct:20.01},false],
]);
// snapshot arms added below after building ticks
function mkBuyTicks(n, bnb=0.05, dtBase=100) {
  const arr = [];
  for (let i=0;i<n;i++) arr.push({ dt: dtBase+i, side:'BUY', bnb, tok:100, wallet:'0xw'+i, priceBnb:1, block:100+i, txHash:'0xt'+i });
  arr.push({ dt:400 });
  return arr;
}
function mkSellSeller(wallet, tok, dt, priceBnb=1, bnb=0.05) {
  return { dt, side:'SELL', bnb, tok, wallet, priceBnb, block:300+dt, txHash:'0xs'+dt+wallet };
}
// dust padded crowd & prior & holder shrink added by caller after helpers? define ticks here
const ticksDustHit = [{dt:400}, ...Array.from({length:6},(_,i)=>({dt:341+i*10,side:'BUY',bnb:0.001,tok:10,wallet:'0xd'+i}))];
const ticksDustN4 = [{dt:400}, ...Array.from({length:4},(_,i)=>({dt:350+i*10,side:'BUY',bnb:0.001,tok:10,wallet:'0xd'+i}))];
const ticksDustBigShare = [{dt:400}, ...Array.from({length:6},(_,i)=>({dt:350+i*10,side:'BUY',bnb:i<2?0.2:0.01,tok:10,wallet:'0xd'+i}))];
// base tf for dust is {} (base miss)
addSnap('dust_padded_crowd','dust_padded_crowd',[
 ['hit', cleanSnap({ticks:ticksDustHit}), {}, true],
 ['hit_capped', cleanSnap({ticks:ticksDustHit, capped:true}), {}, true],
 ['miss_base_hit', cleanSnap({ticks:ticksDustHit}), {buyCount60s:5,tinyBuySharePct60s:75}, false],
 ['miss_all_n4', cleanSnap({ticks:ticksDustN4}), {}, false],
 ['miss_tiny_share', cleanSnap({ticks:ticksDustBigShare}), {}, false],
 ['fail_open_null', cleanSnap({ticks:null}), {}, false],
 ['fail_open_missing', cleanSnap({ticks:undefined}), {}, false],
]);
// prior buyers gone builders
function priorTicks(nBuy, nSell, buyBnb=0.05, sellTok=100, dtEnd=400) {
  const arr=[];
  for(let i=0;i<nBuy;i++) arr.push({dt:100+i, side:'BUY', bnb:buyBnb, tok:100, se:'0xp'+i});
  for(let i=0;i<nSell;i++) arr.push({dt:200+i, side:'SELL', bnb:0.05, tok:sellTok, se:'0xp'+i});
  arr.push({dt:dtEnd});
  return arr;
}
const ticksPriorHit = priorTicks(5,4);
const ticksPriorDecent4 = priorTicks(4,1);
const ticksPriorHold = priorTicks(5,5);
const ticksPriorAllHold = priorTicks(5,0);
const ticksPriorTokMissing = [...priorTicks(5,1), {dt:300, side:'SELL', bnb:0.05, tok:0, se:'0xzz'}];
const ticksPriorCapped = ticksPriorHit;
const ticksPriorAnchorMissing = [{}];
const ticksPriorDust = [{dt:400},{dt:100,side:'BUY',bnb:0.0005,tok:100,se:'0xa'},{dt:101,side:'BUY',bnb:0.05,tok:100,se:'0xb'}];
addSnap('prior_buyers_gone','prior_buyers_gone',[
 ['hit_5_1', cleanSnap({ticks:ticksPriorHit}), {}, true],
 ['hit_5_0', cleanSnap({ticks:ticksPriorHold}), {}, true],
 ['miss_all_hold', cleanSnap({ticks:ticksPriorAllHold}), {}, false],
 ['miss_decent4', cleanSnap({ticks:ticksPriorDecent4}), {}, false],
 ['fail_open_capped', cleanSnap({ticks:ticksPriorCapped, capped:true}), {}, false],
 ['fail_open_tok_missing', cleanSnap({ticks:ticksPriorTokMissing}), {}, false],
 ['fail_open_anchor_missing', cleanSnap({ticks:ticksPriorAnchorMissing}), {}, false],
 ['miss_dust_ignored', cleanSnap({ticks:ticksPriorDust}), {}, false],
 ['fail_open_null', cleanSnap({ticks:null}), {}, false],
 ['fail_open_missing', cleanSnap({ticks:undefined}), {}, false],
]);
// holder shrink ticks
function shrinkTicksHit() {
  const arr = [];
  for (let i=0;i<5;i++) arr.push({dt:1+i, side:'BUY', bnb:0.05, tok:100, wallet:'0xh'+i, priceBnb:1+i*0.1, block:1, txHash:'0xb'+i});
  arr.push({dt:10, side:'BUY', bnb:0.05, tok:100, wallet:'0xh5', priceBnb:2, block:2, txHash:'0xb5'});
  for (let i=0;i<5;i++) arr.push({dt:11, side:'SELL', bnb:0.05, tok:100, wallet:'0xh'+i, priceBnb:1.5, block:3, txHash:'0xs'+i});
  return arr;
}
const shrinkHit = shrinkTicksHit();
const shrinkTiePeak = (() => { const a=shrinkTicksHit(); // add second peak equal price earlier/later? tie keeps earliest
  return a; })();
const shrinkNoPrice = [{dt:1, side:'BUY', bnb:0.05, tok:100, wallet:'0xw', priceBnb:0, block:1}];
const shrinkOutlier = [{dt:1, side:'BUY', bnb:0.05, tok:100, wallet:'0xw', priceBnb:10, outlier:true, block:1}];
const shrinkDtMissing = [{dt:null, side:'BUY', bnb:0.05, tok:100, wallet:'0xw', priceBnb:1, block:1}];
const shrinkTokMissing = [{dt:1, side:'BUY', bnb:0.05, tok:0, wallet:'0xw', priceBnb:1, block:1}];
const shrinkWalletMissing = [{dt:1, side:'BUY', bnb:0.05, tok:100, priceBnb:1, block:1}];
const shrinkDust = [{dt:1, side:'BUY', bnb:0.0005, tok:100, wallet:'0xw', priceBnb:1, block:1}];
const shrinkMiss = (() => { // 5 buyers peak then 4 sell? holdersAtHigh 5 now 1 delta -4 growth -80 -> hit; need miss: 10 holders peak then 1 sells -> delta -1 growth -10 hit; need 20 holders peak -> sell 1 => delta -1 growth -5 miss
  const arr=[]; for(let i=0;i<20;i++) arr.push({dt:1, side:'BUY', bnb:0.05, tok:100, wallet:'0xh'+i, priceBnb:1+i*0.01, block:1});
  arr.push({dt:20, side:'SELL', bnb:0.05, tok:100, wallet:'0xh0', priceBnb:1, block:2});
  return arr;
})();
const shrinkGrowthHit = (() => { // delta > -5 but growth <= -10: 20 holders at peak, 19 now -> delta -1 growth -5 miss; need high 30 now 26 delta -4 growth -13.33 hit
  const arr=[]; for(let i=0;i<30;i++) arr.push({dt:1, side:'BUY', bnb:0.05, tok:100, wallet:'0xh'+i, priceBnb:1+i*0.001, block:1});
  for(let i=0;i<4;i++) arr.push({dt:30, side:'SELL', bnb:0.05, tok:100, wallet:'0xh'+i, priceBnb:1, block:2});
  return arr;
})();
const shrinkGrowthMiss = (() => {
  const arr=[]; for(let i=0;i<20;i++) arr.push({dt:1, side:'BUY', bnb:0.05, tok:100, wallet:'0xh'+i, priceBnb:1+i*0.001, block:1});
  arr.push({dt:30, side:'SELL', bnb:0.05, tok:100, wallet:'0xh0', priceBnb:1, block:2});
  return arr;
})();
addSnap('high_hold_holder_shrink','high_hold_holder_shrink',[
 ['hit', cleanSnap({ticks:shrinkHit}), {}, true],
 ['hit_growth', cleanSnap({ticks:shrinkGrowthHit}), {}, true],
 ['miss_growth', cleanSnap({ticks:shrinkGrowthMiss}), {}, false],
 ['fail_open_capped', cleanSnap({ticks:shrinkHit, capped:true}), {}, false],
 ['fail_open_no_ticks', cleanSnap({ticks:[]}), {}, false],
 ['fail_open_dt_missing', cleanSnap({ticks:shrinkDtMissing}), {}, false],
 ['fail_open_no_price', cleanSnap({ticks:shrinkNoPrice}), {}, false],
 ['fail_open_outlier_only', cleanSnap({ticks:shrinkOutlier}), {}, false],
 ['fail_open_tok_missing', cleanSnap({ticks:shrinkTokMissing}), {}, false],
 ['fail_open_wallet_missing', cleanSnap({ticks:shrinkWalletMissing}), {}, false],
 ['fail_open_dust_only', cleanSnap({ticks:shrinkDust}), {}, false],
 ['fail_open_null', cleanSnap({ticks:null}), {}, false],
 ['fail_open_missing', cleanSnap({ticks:undefined}), {}, false],
]);
// fam_holding boundary via snapshot & allow
const famThinSnap = cleanSnap({buyDerived:{activity:{nearTail10BuyN:3,nearTail10SellBnb:0.2},famousTraces:{wallets:['0xf1'],groupBuyBnb:1,groupSellBnb:0.5}}, cheatDerived:{totalBuyBnb:1}});
const famDumpSnap = cleanSnap({buyDerived:{activity:{nearTail10BuyN:3,nearTail10SellBnb:0.2},famousTraces:{wallets:['0xf1'],groupBuyBnb:1,groupSellBnb:0.5},chg30Pct:-20}, cheatDerived:{totalBuyBnb:10}});
const famFollowSnap = cleanSnap({buyDerived:{activity:{nearTail10BuyN:3,nearTail10SellBnb:0.2},famousTraces:{wallets:['0xf1'],groupBuyBnb:1,groupSellBnb:0.5,famousFollowBnb:0.1}}, cheatDerived:{totalBuyBnb:1}});
ARM_CASES.push({ gate:'fam_holding', code:'fam_holding_thin', keys:[], specialFamous:true, cases:[
 ['hit_thin', famThinSnap, ['fam_holding_thin'], true],
 ['inside_thin', famThinSnap, ['fam_holding_thin'], true],
 ['hit_dumping', famDumpSnap, ['fam_holding_dumping'], true],
 ['miss_follow_exempt', famFollowSnap, ['fam_holding_thin'], false],
 ['miss_clear', cleanSnap({buyDerived:{famousTraces:{wallets:['0xf1'],groupBuyBnb:1,groupSellBnb:0.8},chg30Pct:-10},cheatDerived:{totalBuyBnb:10}}), ['fam_holding_thin'], false],
 ['fail_open_null', cleanSnap({buyDerived:{famousTraces:null}}), ['fam_holding_thin'], false],
 ['fail_open_missing', cleanSnap({buyDerived:{}}), ['fam_holding_thin'], false],
].map(([name,snap,allow,expectHit])=>({name,snapshot:snap,opts:{armAllow:allow,pruneInactiveArms:true,trendFactors:{}},expectHit}))});

// ── rows 62..119 ──
addTf('mm_thin_main_blocks','mm_thin_main_blocks',['launchBuyBundleWaves','launchBundleWaveMinWallets','launchBundleWaveMaxWalletBnb'],[
 ['hit',{launchBuyBundleWaves:2,launchBundleWaveMinWallets:8,launchBundleWaveMaxWalletBnb:0.17},true],
 ['inside',{launchBuyBundleWaves:3,launchBundleWaveMinWallets:10,launchBundleWaveMaxWalletBnb:0.1},true],
 ['miss_waves',{launchBuyBundleWaves:1,launchBundleWaveMinWallets:8,launchBundleWaveMaxWalletBnb:0.17},false],
 ['miss_wallets',{launchBuyBundleWaves:2,launchBundleWaveMinWallets:7,launchBundleWaveMaxWalletBnb:0.17},false],
 ['miss_max',{launchBuyBundleWaves:2,launchBundleWaveMinWallets:8,launchBundleWaveMaxWalletBnb:0.1701},false],
]);
addTf('mm_tail_quiet','mm_tail_quiet',['tailBuyBnb6s','prevTickGapBlocks'],[
 ['hit',{tailBuyBnb6s:0.99,prevTickGapBlocks:5},true],
 ['inside',{tailBuyBnb6s:0.5,prevTickGapBlocks:10},true],
 ['miss_buy',{tailBuyBnb6s:0.991,prevTickGapBlocks:5},false],
 ['miss_gap',{tailBuyBnb6s:0.99,prevTickGapBlocks:4},false],
]);
addTf('mm_low_block_liquidity','mm_low_block_liquidity',['blockLiquidityMedBnb','buyCountRatioPct','bigBuyersCount'],[
 ['hit',{blockLiquidityMedBnb:0.22},true],
 ['inside',{blockLiquidityMedBnb:0.1},true],
 ['miss_exempt',{blockLiquidityMedBnb:0.22,buyCountRatioPct:73.9,bigBuyersCount:8},false],
 ['hit_exempt_bcr_low',{blockLiquidityMedBnb:0.22,buyCountRatioPct:73.8,bigBuyersCount:8},true],
 ['hit_exempt_big_low',{blockLiquidityMedBnb:0.22,buyCountRatioPct:73.9,bigBuyersCount:7},true],
 ['miss_med',{blockLiquidityMedBnb:0.221},false],
]);
addSimpleTf('mm_micro_bundle_streak','microBundleBlockStreak','ge',3,0.01);
addTf('mm_first_block_small_bundle','mm_first_block_small_bundle',['launchFirstBlockWallets','firstBlockBuyMaxWalletBnb','firstBlockBuyTotalBnb'],[
 ['hit',{launchFirstBlockWallets:4,firstBlockBuyMaxWalletBnb:0.17,firstBlockBuyTotalBnb:0.49},true],
 ['inside',{launchFirstBlockWallets:6,firstBlockBuyMaxWalletBnb:0.1,firstBlockBuyTotalBnb:0.7},true],
 ['miss_w',{launchFirstBlockWallets:3,firstBlockBuyMaxWalletBnb:0.17,firstBlockBuyTotalBnb:0.49},false],
 ['miss_max',{launchFirstBlockWallets:4,firstBlockBuyMaxWalletBnb:0.171,firstBlockBuyTotalBnb:0.49},false],
 ['miss_total',{launchFirstBlockWallets:4,firstBlockBuyMaxWalletBnb:0.17,firstBlockBuyTotalBnb:0.489},false],
]);
addTf('mm_uniform_buy_amount','mm_uniform_buy_amount',['buyAmountCoreRatio','buyAmountCoreCount'],[
 ['hit',{buyAmountCoreRatio:2.2,buyAmountCoreCount:10},true],
 ['inside',{buyAmountCoreRatio:1.5,buyAmountCoreCount:20},true],
 ['miss_ratio',{buyAmountCoreRatio:2.21,buyAmountCoreCount:10},false],
 ['miss_count',{buyAmountCoreRatio:2.2,buyAmountCoreCount:9},false],
]);
addTf('mm_dev_partial_sell','mm_dev_partial_sell',['devSelfBuySupplyPct','devHoldSupplyPct'],[
 ['hit',{devSelfBuySupplyPct:8,devHoldSupplyPct:6},true],
 ['hit2',{devSelfBuySupplyPct:10,devHoldSupplyPct:7.5},true],
 ['miss_sb75',{devSelfBuySupplyPct:7.5,devHoldSupplyPct:6},false],
 ['miss_low',{devSelfBuySupplyPct:10,devHoldSupplyPct:5.0001},false],
 ['miss_exact50',{devSelfBuySupplyPct:10,devHoldSupplyPct:5.625},false],
 ['miss_high',{devSelfBuySupplyPct:10,devHoldSupplyPct:7.5001},false],
]);
addTf('mm_no_buyer_after_first_wave','mm_no_buyer_after_first_wave',['launchFirstSecondBuyBnb','launchPostFirstSecondMaxWalletBuyBnb'],[
 ['hit',{launchFirstSecondBuyBnb:1.47,launchPostFirstSecondMaxWalletBuyBnb:0.2099},true],
 ['inside',{launchFirstSecondBuyBnb:2,launchPostFirstSecondMaxWalletBuyBnb:0.1},true],
 ['miss_max',{launchFirstSecondBuyBnb:1.47,launchPostFirstSecondMaxWalletBuyBnb:0.21},false],
 ['miss_bnb',{launchFirstSecondBuyBnb:1.469,launchPostFirstSecondMaxWalletBuyBnb:0.1},false],
]);
addSimpleTf('mm_recent_block_rise','recentMaxBlockRisePct','ge',40,0.01);
addSimpleTf('mm_post_peak_dry','postPeakLiqPct','lt',16,0.01);
addTf('mm_first_big_buy_blocks','mm_first_big_buy_blocks',['tradedBlkCountSinceFirstBigBuy05','tradedBlkCountSinceFirstBigBuy08'],[
 ['hit_05',{tradedBlkCountSinceFirstBigBuy05:4},true],
 ['hit_08',{tradedBlkCountSinceFirstBigBuy08:4},true],
 ['inside',{tradedBlkCountSinceFirstBigBuy05:0,tradedBlkCountSinceFirstBigBuy08:0},true],
 ['miss_both',{tradedBlkCountSinceFirstBigBuy05:5,tradedBlkCountSinceFirstBigBuy08:5},false],
]);
addSimpleTf('mm_first_big_buy_stale','tokenAgeSecSinceFirstBigBuy08','gt',20,0.01);
addTf('mm_launch_break_big_age','mm_launch_break_big_age',['minVsFirstPricePct','tokenAgeSecSinceFirstBigBuy08'],[
 ['hit',{minVsFirstPricePct:-0.01,tokenAgeSecSinceFirstBigBuy08:11.01},true],
 ['inside',{minVsFirstPricePct:-5,tokenAgeSecSinceFirstBigBuy08:20},true],
 ['miss_price',{minVsFirstPricePct:0,tokenAgeSecSinceFirstBigBuy08:12},false],
 ['miss_age',{minVsFirstPricePct:-0.01,tokenAgeSecSinceFirstBigBuy08:11},false],
]);
addSimpleTf('mm_holder_recent4_no_growth','holderRecent4BlockNetChange','le',0,0.01);
addTf('mm_holder_fast_drawdown_rebound','mm_holder_fast_drawdown_rebound',['holderFastDrawdownHit','holderFastDrawdownAbs','holderFastDrawdownDropBlocks','holderFastDrawdownRecoveryBlocks','holderFastDrawdownRecoveryMs','holderFastDrawdownReboundJump'],[
 ['hit',{holderFastDrawdownHit:1,holderFastDrawdownAbs:3,holderFastDrawdownDropBlocks:3,holderFastDrawdownRecoveryBlocks:4,holderFastDrawdownRecoveryMs:2000,holderFastDrawdownReboundJump:5},true],
 ['inside',{holderFastDrawdownHit:1,holderFastDrawdownAbs:10,holderFastDrawdownDropBlocks:1,holderFastDrawdownRecoveryBlocks:2,holderFastDrawdownRecoveryMs:1000,holderFastDrawdownReboundJump:10},true],
 ['miss_hit0',{holderFastDrawdownHit:0,holderFastDrawdownAbs:3,holderFastDrawdownDropBlocks:3,holderFastDrawdownRecoveryBlocks:4,holderFastDrawdownRecoveryMs:2000,holderFastDrawdownReboundJump:5},false],
 ['miss_abs',{holderFastDrawdownHit:1,holderFastDrawdownAbs:2.99,holderFastDrawdownDropBlocks:3,holderFastDrawdownRecoveryBlocks:4,holderFastDrawdownRecoveryMs:2000,holderFastDrawdownReboundJump:5},false],
 ['miss_dropblocks',{holderFastDrawdownHit:1,holderFastDrawdownAbs:3,holderFastDrawdownDropBlocks:4,holderFastDrawdownRecoveryBlocks:4,holderFastDrawdownRecoveryMs:2000,holderFastDrawdownReboundJump:5},false],
 ['miss_recblocks',{holderFastDrawdownHit:1,holderFastDrawdownAbs:3,holderFastDrawdownDropBlocks:3,holderFastDrawdownRecoveryBlocks:5,holderFastDrawdownRecoveryMs:2000,holderFastDrawdownReboundJump:5},false],
 ['miss_ms',{holderFastDrawdownHit:1,holderFastDrawdownAbs:3,holderFastDrawdownDropBlocks:3,holderFastDrawdownRecoveryBlocks:4,holderFastDrawdownRecoveryMs:2001,holderFastDrawdownReboundJump:5},false],
 ['miss_jump',{holderFastDrawdownHit:1,holderFastDrawdownAbs:3,holderFastDrawdownDropBlocks:3,holderFastDrawdownRecoveryBlocks:4,holderFastDrawdownRecoveryMs:2000,holderFastDrawdownReboundJump:4.99},false],
 ['missing_metric',{holderFastDrawdownHit:1,holderFastDrawdownAbs:3,holderFastDrawdownDropBlocks:3,holderFastDrawdownRecoveryBlocks:4,holderFastDrawdownRecoveryMs:2000},false],
]);
addTf('high_hold_gap90','high_hold_gap90',['maxTickGapAfter20TradesSec','famousLifetimeBuyBnb'],[
 ['hit',{maxTickGapAfter20TradesSec:90.01,famousLifetimeBuyBnb:0.99},true],
 ['inside',{maxTickGapAfter20TradesSec:200,famousLifetimeBuyBnb:0.1},true],
 ['miss_gap',{maxTickGapAfter20TradesSec:90,famousLifetimeBuyBnb:0.99},false],
 ['miss_famous',{maxTickGapAfter20TradesSec:90.01,famousLifetimeBuyBnb:1.0},false],
]);
addTf('high_hold_launch_mcap_dump','high_hold_launch_mcap_dump',['marketCap','firstPrice','currentPrice','earlyReturn'],[
 ['hit',{marketCap:25,firstPrice:1,currentPrice:0.99,earlyReturn:-0.1},true],
 ['inside',{marketCap:30,firstPrice:1,currentPrice:0.9,earlyReturn:-20},true],
 ['miss_cp',{marketCap:25,firstPrice:1,currentPrice:1.01,earlyReturn:-0.1},false],
 ['miss_early',{marketCap:30,firstPrice:1,currentPrice:0.9,earlyReturn:0},false],
 ['miss_mc0',{marketCap:0,firstPrice:1,currentPrice:1,earlyReturn:-1},false],
 ['miss_fp0',{marketCap:25,firstPrice:0,currentPrice:1,earlyReturn:-1},false],
 ['miss_cp0',{marketCap:25,firstPrice:1,currentPrice:0,earlyReturn:-1},false],
]);
addSimpleTf('mm_holder_recent4_weak','holderTrendRecent4RiseCount','lt',2,0.01);
addTf('mm_top2_bundle_hold_low','mm_top2_bundle_hold_low',['top2BundleClusterHoldCircPct','famousLifetimeBuyBnb'],[
 ['hit',{top2BundleClusterHoldCircPct:12,famousLifetimeBuyBnb:0.99},true],
 ['inside',{top2BundleClusterHoldCircPct:10,famousLifetimeBuyBnb:0.5},true],
 ['miss_top2',{top2BundleClusterHoldCircPct:12.01,famousLifetimeBuyBnb:0.99},false],
 ['miss_famous',{top2BundleClusterHoldCircPct:12,famousLifetimeBuyBnb:1.0},false],
]);
addSimpleTf('mm_machine_net_buy_heavy','machineNetBuy180','ge',0.45,0.001);
addSimpleTf('mm_early_real_holders_thin','holdersExSybil','le',2,0.01);
addSimpleTf('high_hold_sell_tick_heavy','buyCountRatioPct','le',56.71,0.01);
addSimpleTf('high_hold_act90_heavy','actTotalBnb90s','ge',6.7491026058394485,0.0001);
addSimpleTf('mm_reg_blk_net_buy_weak','blkNetBuyRatioPct','le',45,0.01);
addSimpleTf('mm_reg_act15s_overheated','actTotalBnb15s','ge',8,0.01);
addTf('mm_reg_post_gap_buy_thin','mm_reg_post_gap_buy_thin',['legPostGapBuyBnb','legMaxGapSec'],[
 ['hit',{legPostGapBuyBnb:0.594,legMaxGapSec:0.01},true],
 ['inside',{legPostGapBuyBnb:0.1,legMaxGapSec:5},true],
 ['miss_buy',{legPostGapBuyBnb:0.595,legMaxGapSec:0.01},false],
 ['miss_gap',{legPostGapBuyBnb:0.594,legMaxGapSec:0},false],
]);
addSimpleTf('mm_early_wave_crowd','launchFirstWaveWallets','ge',20,0.01);
addSimpleTf('mm_early_first_block_pump','firstBlockRiseFromLaunchPct','ge',71.84,0.01);
addSimpleTf('mm_early_weak_momentum','earlyReturn','le',32.45,0.01);
addSimpleTf('mm_early_never_dipped_floor','launchMinVsFloorPct','ge',59.83,0.01);
addSimpleTf('mm_early_low_block_net_buy','blkNetBuyRatioPct','le',15.56,0.01);
addSimpleTf('mm_early_holders_crowded','holdersExDust','ge',24,0.01);
addSimpleTf('high_hold_anchor_whale_buy','anchor15sMaxBuyBnb','ge',0.2943118412427969,0.0001);
addSimpleTf('mm_late_weak_rebound_pit','reboundFromLow5sPct','le',14.58,0.01);
addSimpleTf('high_hold_net_buy_negative','tradesNetBuyRatioLongWin','le',15,0.01);
addSimpleTf('mm_early_post_peak_liq_high','postPeakLiqPct','ge',56.8,0.01);
addSimpleTf('mm_early_micro_bundle_single','microBundleBlockStreak','ge',1,0.01);
addTf('mm_reg_effective_buyers_thin','mm_reg_effective_buyers_thin',['bundledEffBuyers300','buyCount60s'],[
 ['hit',{bundledEffBuyers300:14,buyCount60s:1},true],
 ['inside',{bundledEffBuyers300:5,buyCount60s:10},true],
 ['miss_buyers',{bundledEffBuyers300:14.01,buyCount60s:1},false],
 ['miss_buycount',{bundledEffBuyers300:14,buyCount60s:0},false],
]);
addSimpleTf('mm_early_block_liq_uniform','blockLiquidityCv','le',0.423,0.0001);
addSimpleTf('mm_early_first_block_share_high','firstBlockBuyAmountSharePct','ge',37.62,0.01);
addSimpleTf('high_hold_sybil_cluster_overhang','sybilClusterHolderCircPct','ge',40,0.01);
addSimpleTf('high_hold_block_liquidity_heavy','blockLiquidityMedBnb','ge',0.1988,0.0001);
addSimpleTf('high_hold_burst_wave_sell_heavy','burstWaveSellBnb','ge',3.02,0.001);
addSimpleTf('mm_early_age_since_first_big_buy_recent','tokenAgeSecSinceFirstBigBuy05','le',3.8,0.01);
addTf('mm_early_same_wallet_roundtrip','mm_early_same_wallet_roundtrip',['exactRoundTripSellSharePct','crossWalletExactSellCount'],[
 ['hit',{exactRoundTripSellSharePct:60,crossWalletExactSellCount:0},true],
 ['inside',{exactRoundTripSellSharePct:90,crossWalletExactSellCount:0},true],
 ['miss_share',{exactRoundTripSellSharePct:59.99,crossWalletExactSellCount:0},false],
 ['miss_cross',{exactRoundTripSellSharePct:60,crossWalletExactSellCount:1},false],
 ['miss_neg',{exactRoundTripSellSharePct:60,crossWalletExactSellCount:-1},false],
]);
addTf('mm_early_huge_block_buy','mm_early_huge_block_buy',['maxBlockBuyBnb','blockLiquidityMedBnb','blockLiquidityCv'],[
 ['hit',{maxBlockBuyBnb:2.42},true],
 ['inside',{maxBlockBuyBnb:3},true],
 ['miss_exempt',{maxBlockBuyBnb:2.42,blockLiquidityMedBnb:0.83,blockLiquidityCv:0.72},false],
 ['hit_med_low',{maxBlockBuyBnb:2.42,blockLiquidityMedBnb:0.82,blockLiquidityCv:0.72},true],
 ['hit_cv_high',{maxBlockBuyBnb:2.42,blockLiquidityMedBnb:0.83,blockLiquidityCv:0.721},true],
 ['miss_mb',{maxBlockBuyBnb:2.419},false],
]);
addTf('mm_small_bundle_share_high','mm_small_bundle_share_high',['smallBundle5WalletBuyerSharePct','maxSingleBuyTickBnb','top1HolderCircPct'],[
 ['hit',{smallBundle5WalletBuyerSharePct:60.01},true],
 ['inside',{smallBundle5WalletBuyerSharePct:80},true],
 ['miss_share60',{smallBundle5WalletBuyerSharePct:60},false],
 ['miss_exempt',{smallBundle5WalletBuyerSharePct:61,maxSingleBuyTickBnb:0.5,top1HolderCircPct:20},false],
 ['hit_single_low',{smallBundle5WalletBuyerSharePct:61,maxSingleBuyTickBnb:0.49,top1HolderCircPct:20},true],
 ['hit_top1_high',{smallBundle5WalletBuyerSharePct:61,maxSingleBuyTickBnb:0.5,top1HolderCircPct:20.01},true],
]);
addTf('mm_post_peak_small_buy_dominant','mm_post_peak_small_buy_dominant',['postPeakLiqPct','postPeakSmallBuyShareBnbPct','postPeakSmallBuyShareCntPct'],[
 ['hit',{postPeakLiqPct:26.99,postPeakSmallBuyShareBnbPct:20,postPeakSmallBuyShareCntPct:70},true],
 ['inside',{postPeakLiqPct:10,postPeakSmallBuyShareBnbPct:30,postPeakSmallBuyShareCntPct:80},true],
 ['miss_liq',{postPeakLiqPct:27,postPeakSmallBuyShareBnbPct:20,postPeakSmallBuyShareCntPct:70},false],
 ['miss_bnb',{postPeakLiqPct:10,postPeakSmallBuyShareBnbPct:19.99,postPeakSmallBuyShareCntPct:70},false],
 ['miss_cnt',{postPeakLiqPct:10,postPeakSmallBuyShareBnbPct:20,postPeakSmallBuyShareCntPct:69.99},false],
]);
addSimpleTf('epr_gmgn_crowd_high','gmgnUserPct','ge',75,0.01);
addSimpleTf('epr_launch_below_140','currentVsLaunchPct','lt',140,0.01);
addSimpleTf('epr_launch_above_240','currentVsLaunchPct','gt',240,0.01);
addSimpleTf('epr_lifetime_volume_high','lifetimeTradeVolumeBnb','ge',30,0.01);
addSimpleTf('epr_first_block_pump','firstBlockRiseFromLaunchPct','ge',150,0.01);
addSimpleTf('mm_reg_launch_bundle_cluster_dom','launchBundleClusterSharePct','ge',25.2,0.01);
addSimpleTf('high_hold_launch_big_buy_thin','launchBigBuyBnb','le',1.01,0.0001);
addSimpleTf('high_hold_rise_concentration_low','riseConcentrationEndPct','le',50.1,0.01);
addTf('hmct_sybil_cluster_thin','hmct_sybil_cluster_thin',['sybilClusterHolderCircPct','holdersExSybil','holders','buyVolumeBnbExSybil'],[
 ['hit_hes',{sybilClusterHolderCircPct:0,holdersExSybil:1,holders:2},true],
 ['hit_bv',{sybilClusterHolderCircPct:0,holdersExSybil:2,holders:2,buyVolumeBnbExSybil:0.1},true],
 ['inside',{sybilClusterHolderCircPct:-1,holdersExSybil:0,holders:2},true],
 ['miss_sy',{sybilClusterHolderCircPct:0.01,holdersExSybil:1,holders:2},false],
 ['miss_no_evidence',{sybilClusterHolderCircPct:0,holdersExSybil:2,holders:2},false],
 ['miss_bv0',{sybilClusterHolderCircPct:0,holdersExSybil:2,holders:2,buyVolumeBnbExSybil:0},false],
]);
addSimpleTf('hmct_chg30_overextended','chg30Pct','ge',211.5,0.01);

// add null/missing cases to all tf-only entries
for (const e of ARM_CASES) {
  if (e.specialFamous || e.cases.some(c=>c.snapshot !== undefined)) {
    // snapshot arms already include fail_open; still add generic if no fail_open names
    if (!e.cases.some(c=>c.name==='fail_open_null')) {
      // for snapshot arms with tf keys only (dust) add
    }
    continue;
  }
  if (e.keys && e.keys.length) {
    const nullTf = {}; for (const k of e.keys) nullTf[k]=null;
    if (!e.cases.some(c=>c.name==='fail_open_null')) e.cases.push({name:'fail_open_null', tf:nullTf, expectHit:false});
    if (!e.cases.some(c=>c.name==='fail_open_missing')) e.cases.push({name:'fail_open_missing', tf:{}, expectHit:false});
  }
}


    for (const e of ARM_CASES) {
        if (e.cases.length < 6) {
            const need = 6 - e.cases.length;
            for (let k = 0; k < need; k++) {
                if (e.keys && e.keys.length && !e.cases.some((c) => c.name === 'miss_nan')) {
                    const tf = {}; for (const key of e.keys) tf[key] = NaN;
                    e.cases.push({ name: 'miss_nan', tf, expectHit: false });
                } else if (!e.cases.some((c) => c.name === 'miss_extra_' + k)) {
                    const tf = {}; if (e.keys) for (const key of e.keys) tf[key] = 0;
                    e.cases.push({ name: 'miss_extra_' + k, tf, expectHit: false });
                }
            }
        }
    }
    return ARM_CASES;
}


// ══════════════════════════════════════════════════════════════════════
// 1. registry_constants.json + orders_and_hashes.json
// ══════════════════════════════════════════════════════════════════════
const RETIRED_GATES = ['pvp', 'launch_squad', 'big_buy_defer', 'holder_scatter', 'even_split_crew',
    'tail_dip_knife', 'stall_restart', 'act_idle', 'act_dust', 'act_near_dead', 'cd400', 'dump_pair',
    'cd405', 'burst_weak', 'lifecycle_burst', 'lifecycle_sell', 'tail_no_buyer', 'launch_fail_dead',
    'oversell_residual', 'arb_bot_holdings', 'fam_harvest', 'tail_activity', 'fam_dom_fall',
    'fam_low_exit', 'fam_early_flip', 'malicious_dump', 'crash_numeric', 'crash_form'];
const RETIRED_FN_EXPORTS = ['judgeRetailPvp', 'judgeActivityLevel', 'judgeTailPhaseActivity',
    'judgeFamousDominanceFall', 'armLaunchFailDead', 'armOversellResidual', 'armArbBotHoldings',
    'armTailNoBuyerSellPressure', 'armFamousLowExit', 'famousBreachExemptPct', 'armFamousEarlyFlip',
    'armDumpNoAbsorption', 'armDumpPairLowAbsorption', 'armBurstBundledWave', 'armBurstWeakWave',
    'armLifecycleBurstResidual', 'armLifecycleSellResidual', 'armLaunchSquad', 'armBigBuyDefer',
    'armHolderScatter', 'armEvenSplitCrew', 'armTailDipKnife', 'tailDipOrganicExempt'];
const RETAINED_JUDGES = ['judgeMaliciousDump', 'judgeCrashNumeric', 'judgeCrashForm', 'burstContextBackgroundCold'];
const RETAINED_CONSTANTS = ['MD_MIN_SELL_BNB', 'MD_MIN_DROP_PCT', 'MD_MIN_SELLERS', 'MD_MAX_FOLLOW_RATIO',
    'MD_WHALE_MIN_SELL_BNB', 'MD_WHALE_MIN_TOP_SELLER_PCT', 'MD_ANCHOR_MAX_SEC', 'MD_ANCHOR_MAX_BUY_RATIO',
    'MD_TOTAL_VOLUME_EXEMPT_BNB', 'CRASH_CHG5_DEEP', 'CRASH_CHG_SAME_DEPTH_GAP', 'SWING_NEAR_SEC',
    'SWING_VS_HIGH_PCT', 'SWING_RISE_MIN_SEC', 'SWING_RISE_MIN_PCT', 'DIP_WAVE_PCT', 'DIP_UNRECOVERED_PCT',
    'DIP_MAX_SEC_AGO', 'DIP5_MIN_PCT', 'ARM_A_TAIL_SELL_BNB', 'ARM_A_DUST_BUY_BNB', 'ARM_A_MIN_BUY_N',
    'ARM_A_BIG_SINGLE', 'ARM_A_NEAR_BUY_BNB', 'CRASHFORM_VS_ATH_MAX', 'CRASHFORM_CHG30_MAX',
    'CRASHFORM_NEAR_DN5_MAX', 'CRASHFORM_MIN_GAP_MAX', 'CRASHFORM_CHG5_MAX', 'CRASHFORM_TAIL_BUY_N_MAX',
    'BURST_CONTEXT_PRESEG_MIN_BNB', 'BURST_CONTEXT_PRESEG_MIN_TICKS'];

async function buildRegistryConstantsFile() {
    const ops = [
        mkOp('fp_version_constants', 'fp.versionConstants', {}),
        mkOp('fp_gate_arm_codes_exact', 'fp.gateRegistry', {}),
        mkOp('fp_gate_row_order', 'fp.gateRowOrderAndLabels', {}),
        mkOp('fp_gate_labels_categories', 'fp.gateRowOrderAndLabels', {}),
        mkOp('fp_gate_categories_const', 'fp.probeExports', {
            functions: [],
            constants: ['FACTOR_GATE_CATEGORIES', 'FACTOR_GATE_CATEGORY_BY_ID'],
            gateIds: [],
        }),
        mkFull('fp_gate_rows_clean_full', [cleanSnap()]),
        mkFpCall('fp_gate_rows_unassessed_parts', 'buildFactorGates', [{ trendFactors: {}, famous: { hit: 0, branch: 'roster_missing', reason: null, trace: {} }, gatePolicy: {} }]),
        mkFpCall('fp_factor_gate_category_wash', 'factorGateCategory', ['wash_wallet']),
        mkFpCall('fp_factor_gate_category_retired_pvp', 'factorGateCategory', ['pvp']),
        mkFpCall('fp_factor_gate_category_retired_stall', 'factorGateCategory', ['stall_restart']),
        mkFpCall('fp_factor_gate_category_unknown', 'factorGateCategory', ['__no_such_gate__']),
        mkFpCall('fp_factor_gate_category_empty', 'factorGateCategory', ['']),
        mkFpCall('fp_factor_gate_category_null', 'factorGateCategory', [null]),
        mkFpCall('fp_is_mm_pure_pair_exempt_true', 'isMmPurePairExempt', [{ blockGapLe1Pct16: 90, maxBlockBuyBnb: 0.55, blockLiquidityCv: 0.65, blockLiquidityMedBnb: 0.4, bigBuyersCount: 4 }]),
        mkFpCall('fp_is_mm_pure_pair_exempt_missing', 'isMmPurePairExempt', [{ blockGapLe1Pct16: 90 }]),
        mkFpCall('fp_is_mm_pure_pair_solo_exempt_true', 'isMmPurePairSoloSellExempt', [{ singleSellerBlockSellBnb: 0.8, tradesNetBuyRatioLongWin: 62, riseSpeed: 1000, riseLegSec: 2 }]),
        mkFpCall('fp_is_mm_pure_pair_solo_exempt_missing', 'isMmPurePairSoloSellExempt', [{ singleSellerBlockSellBnb: 0.8 }]),
        mkOp('fp_legacy_exports_absent', 'fp.probeExports', {
            functions: RETIRED_FN_EXPORTS,
            constants: [],
            gateIds: RETIRED_GATES,
        }),
        mkOp('fp_retained_judges_present', 'fp.probeExports', {
            functions: RETAINED_JUDGES,
            constants: RETAINED_CONSTANTS,
            gateIds: ['malicious_dump', 'crash_numeric', 'crash_form', 'crash_form_legacy'],
        }),
    ];
    return finalizeFile({
        file: 'registry_constants.json',
        module: 'richer-analysis::factor_checks::registry',
        jsModule: ['src/market-analysis/factor-pre-buy-check.js', 'src/trading-engine/core/gate-layer.js', 'src/market-analysis/factor-responders.js'],
        description: 'FP183 注册表常量面：版本常量、GATE_ARM_CODES 119 门/120 臂码、117 激活臂/12 confirm-skip/9 类/152 映射、6 个 sha256 锚、119 行门序/label、未裁剪完整 119 门行模板（label/value/line/键序/hit/code/activated/blocked）、已删 28 门+24 旧函数负例、保留三 judge 与常量',
        fixtures: [
            logical('fp_version_constants', '版本常量与 GL2 路径集合', '_test_factor_responders A / _test_gate_layer 常量 / spec §10.1',
                [ops[0]]),
            logical('fp_gate_arm_codes_exact', 'GATE_ARM_CODES 全对象 + gateIds 119 + armCodes 120 + activationOnly 117 + confirmGateSkip 12 + hashes', '_test_factor_prebuy_check A / spec §10.1',
                [ops[1]]),
            logical('fp_gate_row_order', '119 门行序与 rowIdsSha', '_test_factor_prebuy_check A2 / spec §10.1',
                [ops[2]]),
            logical('fp_gate_labels_categories', '119 门 id:label 与 FACTOR_GATE_CATEGORIES/MAP + factorGateCategory 已知/历史保留/未知/null + isMmPurePair*Exempt 导出', '_test_factor_gate_categories / spec §1.1 §10.1',
                [ops[3], ops[4], ...ops.slice(7, 17)]),
            logical('fp_gate_templates_clean', '未裁剪 evaluateFactorPreBuy 完整 119 门行（模板逐字）+ buildFactorGates 空 parts 占位文案（未评估/—）', '_test_factor_prebuy_check A4/B / _test_gate_layer A6 / spec §2.5.2 §2.6',
                [ops[5], ops[6]]),
            logical('fp_legacy_exports_absent', '已删 28 门名与 24 旧函数导出负例', '_test_factor_prebuy_check A1/A3 / spec §10.1',
                [ops[17]]),
            logical('fp_retained_judges_present', '保留三 judge 纯函数与常量在场（非门链）', '_test_crash_form_gate A11 / spec §2.5.5',
                [ops[18]]),
        ],
    });
}

async function buildOrdersAndHashesFile() {
    const ops = [
        mkOp('orders_registry_only_hits_row_confirm', 'fp.orders', {}),
    ];
    return finalizeFile({
        file: 'orders_and_hashes.json',
        module: 'richer-analysis::factor_checks::registry',
        jsModule: ['src/market-analysis/factor-pre-buy-check.js'],
        description: '四份顺序逐项序列化：GATE_ARM_CODES 键序 119、onlyHits 字面+追加顺序 117（源码解析，集合校验=ACTIVATION_ONLY）、buildFactorGates 行序 119、CONFIRM_GATE_SKIP 12；并附 activationOnly 117 顺序',
        fixtures: [
            logical('orders_and_hashes', '四份顺序（registry/onlyHits/gateRow/confirmSkip）+ 激活臂顺序', '_test_factor_prebuy_check A/B / _test_gate_layer A2 / spec §2.3 §2.6 §10.2',
                ops, 'onlyHits 顺序按 spec §10.2 由源码 onlyHits 字面/追加 if-push 解析（JS 非导出），并断言 117 唯一且集合==ACTIVATION_ONLY_ARM_CODES；其余顺序直接取 JS 运行时对象/求值结果'),
        ],
    });
}

// ══════════════════════════════════════════════════════════════════════
// 2. fp_arms_boundary.json
// ══════════════════════════════════════════════════════════════════════
async function buildArmsBoundaryFile() {
    const armCases = buildArmCases();
    const ops = [];
    const gateToCase = {};
    for (const e of armCases) {
        gateToCase[e.gate] = e;
        for (const c of e.cases) {
            const expectId = `arm_${e.gate}__${c.name}`;
            let snapshot;
            let opts;
            if (c.snapshot) snapshot = c.snapshot;
            else snapshot = cleanSnap();
            if (c.opts) opts = c.opts;
            else opts = { armAllow: [e.code], pruneInactiveArms: true, trendFactors: c.tf || {} };
            ops.push(mkEval(expectId, [snapshot, opts], { gateId: e.gate, invariants: true }));
        }
    }
    // 未激活（pruneInactive:false / 默认策略）行断言：显式激活臂命中只展示不拦；常规臂照拦
    const REGULAR = new Set(FP.REGULAR_ARM_CODES || []);
    const armCodeSet = new Set(Object.values(FP.GATE_ARM_CODES).flat().filter((c) => !FP.ACTIVATION_ONLY_ARM_CODES.has(c)));
    for (const e of armCases) {
        const hitCase = e.cases.find((c) => c.expectHit === true);
        if (!hitCase) continue;
        const snapshot = hitCase.snapshot || cleanSnap();
        const opts = hitCase.opts
            ? { trendFactors: {} }
            : { trendFactors: hitCase.tf || {} };
        const expectId = `arm_${e.gate}__unactivated_default_policy`;
        ops.push(mkEval(expectId, [snapshot, opts], { gateId: e.gate }));
        const rCheck = FP.evaluateFactorPreBuy(snapshot, opts);
        const rowCheck = rCheck.gates.find((g) => g.id === e.gate);
        assert.ok(rowCheck && rowCheck.hit === true, `未激活断言 ${e.gate}: 默认策略 hit 非 true`);
        const isRegularGate = e.gate === 'fam_holding' || e.gate === 'holder_trend_loss';
        if (isRegularGate) {
            assert.strictEqual(rowCheck.activated, true, `${e.gate}: 常规门应 activated=true`);
            assert.strictEqual(rowCheck.blocked, true, `${e.gate}: 常规门命中应 blocked=true`);
        } else {
            assert.strictEqual(rowCheck.activated, false, `${e.gate}: 显式激活门默认应 activated=false`);
            assert.strictEqual(rowCheck.blocked, false, `${e.gate}: 显式激活门命中默认应 blocked=false`);
        }
    }
    return finalizeFile({
        file: 'fp_arms_boundary.json',
        module: 'richer-analysis::factor_checks::arms',
        jsModule: ['src/market-analysis/factor-pre-buy-check.js'],
        description: '119 门/120 臂全量边界表（每门 ≥6 例：hit/inside/两侧 miss/fail_open_null/fail_open_missing；无 finite 臂含 NaN/±Infinity/-0/字符串；多键/豁免/OR 分支；快照臂 ticks/capped 边界）；另录默认策略（未激活）门行 hit=true/activated=false/blocked=false（常规两门 activated=true）',
        fixtures: [
            logical('fp_arms_boundary', '119 门全量参数化边界 + 默认策略未激活门行', 'test/_test_*_arm.cjs 全域 + _test_factor_prebuy_check + _test_mm_holder_history_gates + spec §2.4 §2.7 §10.3',
                ops, '每例经 evaluateFactorPreBuy(clean, {armAllow:[code], pruneInactiveArms:true, trendFactors})；expect 为 {pass,reason,arms,rawHits,famous,trace,gateCount,row(完整门行),invariants}。多码门 armAllow 查找按 gateId 定位门行。'),
        ],
    });
}

// ══════════════════════════════════════════════════════════════════════
// 3. fp_special_arms.json（famous/prior/lastMin/dust/holderShrink/保留三 judge）
// ══════════════════════════════════════════════════════════════════════
async function buildSpecialArmsFile() {
    const A = [];

    // ── fp_famous_danger_table ──
    {
        const ops = [];
        const F = (name, snapshot) => ops.push(mkFpCall(`famous_${name}`, 'judgeFamousDanger', [snapshot]));
        const S = (bd, cd = {}) => cleanSnap({ buyDerived: bd, cheatDerived: cd });
        F('roster_missing_empty_snapshot', {});
        F('roster_missing_no_buyderived', { cheatDerived: {} });
        F('no_famous_empty_wallets', S({ famousTraces: { wallets: [] } }));
        F('no_famous_empty_object', S({ famousTraces: {} }));
        F('no_famous_groupBuyPct_undefined', S({ famousTraces: { wallets: [] } }));
        F('no_famous_groupBuyPct_string', S({ famousTraces: { wallets: [], groupBuyPct: '20' } }));
        F('no_famous_groupBuyPct_zero', S({ famousTraces: { wallets: [], groupBuyPct: 0 } }));
        F('thin_hit_exact', S({ famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.69 } }, { totalBuyBnb: 1.99 }));
        F('thin_hit_1_999999', S({ famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.69 } }, { totalBuyBnb: 1.999999 }));
        F('thin_clear_total_2_chg_neg10', S({ famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.69 }, chg30Pct: -10 }, { totalBuyBnb: 2 }));
        F('thin_follow_exempt_0_05', S({ famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5, famousFollowBnb: 0.05 } }, { totalBuyBnb: 1 }));
        F('thin_follow_exempt_0_1999', S({ famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5, famousFollowBnb: 0.1999 } }, { totalBuyBnb: 1 }));
        F('thin_follow_not_exempt_0_2', S({ famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5, famousFollowBnb: 0.2 } }, { totalBuyBnb: 1 }));
        F('thin_follow_not_exempt_0_049', S({ famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5, famousFollowBnb: 0.049 } }, { totalBuyBnb: 1 }));
        F('thin_follow_absent', S({ famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5 } }, { totalBuyBnb: 1 }));
        F('thin_follow_string', S({ famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5, famousFollowBnb: '0.1' } }, { totalBuyBnb: 1 }));
        F('dumping_hit_minus15_01', S({ famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5 }, chg30Pct: -15.01 }, { totalBuyBnb: 10 }));
        F('dumping_miss_minus15', S({ famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5 }, chg30Pct: -15 }, { totalBuyBnb: 10 }));
        F('sold_ratio_0_70_clear', S({ famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.7 }, chg30Pct: -50 }, { totalBuyBnb: 10 }));
        F('sold_ratio_0_6999_thin', S({ famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.6999 } }, { totalBuyBnb: 1 }));
        F('groupBuy_zero_clear', S({ famousTraces: { wallets: ['0xf1'], groupBuyBnb: 0, groupSellBnb: 1 }, chg30Pct: -50 }, { totalBuyBnb: 1 }));
        F('groupBuy_string_clear', S({ famousTraces: { wallets: ['0xf1'], groupBuyBnb: '1', groupSellBnb: 0.5 }, chg30Pct: -50 }, { totalBuyBnb: 1 }));
        F('trace_all_values', S({ famousTraces: { wallets: ['0xf1', '0xf2'], groupBuyBnb: 10, groupSellBnb: 5.1234, groupBuyPct: 33.333, presenceNetBnb: -0.25 }, chg30Pct: 12.5 }, { totalBuyBnb: 1.5 }));
        F('trace_nonnumber_fields', S({ famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5, groupBuyPct: 'x', presenceNetBnb: 'y' }, chg30Pct: 'z' }, { totalBuyBnb: 'w' }));
        F('throwing_null_snapshot', null);
        // evaluateFactorPreBuy 常规臂 fam_holding 行渲染（thin/dump/follow exempt/clear）
        ops.push(mkEval('famous_eval_thin_row', [S({ famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5 } }, { totalBuyBnb: 1 })], { gateId: 'fam_holding' }));
        ops.push(mkEval('famous_eval_dump_row', [snapFamDump()], { gateId: 'fam_holding' }));
        ops.push(mkEval('famous_eval_follow_exempt_row', [snapFamFollowExempt()], { gateId: 'fam_holding' }));
        ops.push(mkEval('famous_eval_clear_row', [S({ famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.8 }, chg30Pct: -10 }, { totalBuyBnb: 10 })], { gateId: 'fam_holding' }));
        A.push(logical('fp_famous_danger_table', 'judgeFamousDanger 全分支（roster_missing/no_famous/thin/dumping/follow 豁免边界/trace 类型容错）+ fam_holding 门行四态', '_test_gate_layer A1/A2/_test_factor_prebuy_check B1-B5 / spec §2.5.1',
            ops));
    }

    // ── fp_prior_buyers_gone_table ──
    {
        const ops = [];
        const mkBuy = (i, bnb = 0.05, tok = 100, o = {}) => ({ dt: 100 + i, side: 'BUY', bnb, tok, se: `0xp${i}`, ...o });
        const mkSell = (i, tok = 100, o = {}) => ({ dt: 200 + i, side: 'SELL', bnb: 0.05, tok, se: `0xp${i}`, ...o });
        const mkHold = (n, sellN, o = {}) => {
            const arr = [];
            for (let i = 0; i < n; i++) arr.push(mkBuy(i, o.buyBnb || 0.05, 100, o.buyOver || {}));
            for (let i = 0; i < sellN; i++) arr.push(mkSell(i, 100, o.sellOver || {}));
            arr.push({ dt: 400 });
            return arr;
        };
        const addCase = (name, snapshot) => {
            ops.push(mkFpCall(`prior_${name}__stats`, 'priorBuyersStats', [snapshot]));
            ops.push(mkFpCall(`prior_${name}__arm`, 'armPriorBuyersGone', [snapshot]));
        };
        addCase('empty_snapshot', {});
        addCase('null_snapshot', null);
        addCase('ticks_empty', { ticks: [] });
        addCase('capped', { ticks: mkHold(5, 4), capped: true });
        addCase('anchor_missing_nodt', { ticks: [{}] });
        addCase('anchor_missing_dt_string', { ticks: [{ dt: '400' }] });
        addCase('tok_missing_buy', { ticks: [{ dt: 100, side: 'BUY', bnb: 0.05, se: '0xw' }, { dt: 400 }] });
        addCase('tok_missing_zero_sell', { ticks: [{ dt: 100, side: 'SELL', bnb: 0.05, tok: 0, se: '0xw' }, { dt: 400 }] });
        addCase('tok_missing_negative', { ticks: [{ dt: 100, side: 'BUY', bnb: 0.05, tok: -5, se: '0xw' }, { dt: 400 }] });
        addCase('dust_ignored', { ticks: [{ dt: 100, side: 'BUY', bnb: 0.0009, tok: 100, se: '0xd' }, mkBuy(0), { dt: 400 }] });
        addCase('dust_exact_0_001_included', { ticks: [{ dt: 100, side: 'BUY', bnb: 0.001, tok: 100, se: '0xa' }, { dt: 101, side: 'BUY', bnb: 0.001, tok: 100, se: '0xb' }, { dt: 102, side: 'BUY', bnb: 0.001, tok: 100, se: '0xc' }, { dt: 103, side: 'BUY', bnb: 0.001, tok: 100, se: '0xd' }, { dt: 104, side: 'BUY', bnb: 0.001, tok: 100, se: '0xe' }, { dt: 400 }] });
        addCase('bnb_bad_ignored', { ticks: [{ dt: 100, side: 'BUY', bnb: 0, tok: 100, se: '0xa' }, { dt: 101, side: 'BUY', bnb: -1, tok: 100, se: '0xb' }, { dt: 102, side: 'BUY', bnb: NaN, tok: 100, se: '0xc' }, { dt: 400 }] });
        addCase('cut_boundary_dt_eq_cut_included', { ticks: [{ dt: 397, side: 'BUY', bnb: 0.05, tok: 100, se: '0xa' }, { dt: 398, side: 'BUY', bnb: 0.05, tok: 100, se: '0xb' }, { dt: 400 }] });
        addCase('cut_boundary_after_excluded_buy', { ticks: [mkBuy(0), mkBuy(1), mkBuy(2), mkBuy(3), { dt: 398, side: 'BUY', bnb: 0.05, tok: 100, se: '0xlate' }, { dt: 400 }] });
        addCase('cut_boundary_after_excluded_sell', { ticks: [...mkHold(5, 0).slice(0, 5), { dt: 398, side: 'SELL', bnb: 0.05, tok: 100, se: '0xp0' }, { dt: 400 }] });
        addCase('wallet_unknown_skipped', { ticks: [{ dt: 100, side: 'BUY', bnb: 0.05, tok: 100 }, { dt: 101, side: 'BUY', bnb: 0.05, tok: 100, se: '', tr: '' }, mkBuy(0), { dt: 400 }] });
        addCase('wallet_case_sensitive', { ticks: [{ dt: 100, side: 'BUY', bnb: 0.05, tok: 100, se: '0xAA' }, { dt: 101, side: 'BUY', bnb: 0.05, tok: 100, se: '0xaa' }, { dt: 400 }] });
        addCase('wallet_se_fallback_tr', { ticks: [{ dt: 100, side: 'BUY', bnb: 0.05, tok: 100, tr: '0xt1' }, { dt: 101, side: 'BUY', bnb: 0.05, tok: 100, se: '0xs1', tr: '0xt1' }, { dt: 400 }] });
        addCase('decent_exact_0_03', { ticks: [{ dt: 100, side: 'BUY', bnb: 0.03, tok: 100, se: '0x1' }, { dt: 101, side: 'BUY', bnb: 0.0299, tok: 100, se: '0x2' }, { dt: 400 }] });
        addCase('holdPct_21_5_23_81', { ticks: mkHold(21, 16) });
        addCase('holdPct_5_1_20', { ticks: mkHold(5, 4) });
        addCase('holdPct_5_5_100', { ticks: mkHold(5, 0) });
        addCase('holdPct_5_0_0', { ticks: mkHold(5, 5) });
        addCase('decent4_hold1_25', { ticks: mkHold(4, 3) });
        addCase('decent8_hold2_25_exact_miss', { ticks: mkHold(8, 6) });
        addCase('buy_rounding_4dp', { ticks: [{ dt: 100, side: 'BUY', bnb: 0.012345, tok: 100, se: '0x1' }, { dt: 101, side: 'BUY', bnb: 0.012345, tok: 100, se: '0x2' }, { dt: 102, side: 'SELL', bnb: 0.00675, tok: 1, se: '0x1' }, { dt: 400 }] });
        addCase('buy_then_full_sell_then_rebuy', { ticks: [{ dt: 100, side: 'BUY', bnb: 0.03, tok: 100, se: '0x1' }, { dt: 101, side: 'SELL', bnb: 0.01, tok: 100, se: '0x1' }, { dt: 102, side: 'BUY', bnb: 0.03, tok: 100, se: '0x1' }, { dt: 400 }] });
        addCase('dt_nan_ignored', { ticks: [{ dt: NaN, side: 'BUY', bnb: 0.05, tok: 100, se: '0x1' }, { dt: 400 }, mkBuy(0)] });
        addCase('tick_null_in_array', { ticks: [null, { dt: 400 }, mkBuy(0)] });
        addCase('tok_string_number', { ticks: [{ dt: 100, side: 'BUY', bnb: 0.05, tok: '100', se: '0x1' }, { dt: 400 }] });
        // 门行 value 渲染（holdPct toFixed(1) / 缺失 reason / 未评估）
        const renderSnaps = {
            v_5_1: { ticks: mkHold(5, 4) },
            v_4_1: { ticks: mkHold(4, 3) },
            v_21_5: { ticks: mkHold(21, 16) },
            v_5_5: { ticks: mkHold(5, 0) },
            v_5_0: { ticks: mkHold(5, 5) },
            v_capped: { ticks: mkHold(5, 4), capped: true },
            v_anchor_missing: { ticks: [{}] },
            v_empty_ticks: { ticks: [] },
        };
        for (const [nm, snap] of Object.entries(renderSnaps)) {
            ops.push(mkEval(`prior_render_${nm}`, [snap, { armAllow: ['prior_buyers_gone'], pruneInactiveArms: true, trendFactors: {} }], { gateId: 'prior_buyers_gone' }));
        }
        A.push(logical('fp_prior_buyers_gone_table', 'priorBuyersStats / armPriorBuyersGone 全分支（capped/no_ticks/anchor_missing/tok_missing/dust/cut=dt 边界/钱包原样大小写/舍入/比率/wallet 回退）+ 门行 value 渲染', '_test_prior_buyers_gone_arm / spec §2.5.2 §10.3 §10.9',
            ops));
    }

    // ── fp_last_min_buy_stats_table ──
    {
        const ops = [];
        const T = (name, snapshot) => ops.push(mkFpCall(`lastmin_${name}`, 'lastMinBuyStatsAll', [snapshot]));
        T('null_snapshot', null);
        T('no_ticks_array', {});
        T('empty_ticks', { ticks: [] });
        T('no_dt', { ticks: [{ side: 'BUY', bnb: 0.01 }, { dt: null, side: 'BUY', bnb: 0.01 }] });
        const winTicks = [
            { dt: 100, side: 'BUY', bnb: 0.02 },
            { dt: 40, side: 'BUY', bnb: 0.02 }, // lower bound exclusive (tEnd-60=40)
            { dt: 41, side: 'BUY', bnb: 0.02 },
            { dt: 50, side: 'SELL', bnb: 0.02 },
            { dt: 51, side: 'BUY', bnb: 0 },
            { dt: 52, side: 'BUY', bnb: -1 },
            { dt: 53, side: 'BUY', bnb: NaN },
            { dt: 54, side: 'BUY', bnb: 0.049 },
            { dt: 55, side: 'BUY', bnb: 0.0489 },
            { dt: 56, side: 'BUY', bnb: 0.0029 },
            { dt: 57, side: 'BUY', bnb: 0.0028 },
            { dt: 58, side: 'BUY', bnb: 0.1 },
        ];
        T('window_boundaries', { ticks: winTicks });
        T('adds_tend_sell', { ticks: [{ dt: 10, side: 'BUY', bnb: 0.01 }, { dt: 100, side: 'SELL', bnb: 0.01 }] });
        T('share_rounding_2_of_3', { ticks: [{ dt: 1, side: 'BUY', bnb: 0.01 }, { dt: 2, side: 'BUY', bnb: 0.01 }, { dt: 3, side: 'BUY', bnb: 0.2 }, { dt: 4 }] });
        T('share_100', { ticks: [{ dt: 1, side: 'BUY', bnb: 0.01 }, { dt: 2 }] });
        T('capped_ignored', { capped: true, ticks: [{ dt: 1, side: 'BUY', bnb: 0.01 }, { dt: 2 }] });
        T('tick_null_rows', { ticks: [null, { dt: 1, side: 'BUY', bnb: 0.01 }, { dt: 2 }] });
        T('nan_dt_poisons_tend', { ticks: [{ dt: 10, side: 'BUY', bnb: 0.01 }, { dt: NaN, side: 'SELL', bnb: 0.01 }, { dt: 400 }] });
        A.push(logical('fp_last_min_buy_stats_table', 'lastMinBuyStatsAll 窗口界、含尘、坏行、占比舍入、卖单/tEnd、capped 不检查', '_test_tiny_buy_crowd_arm / _test_dust_padded_crowd_arm / spec §2.5.3 §10.3',
            ops));
    }

    // ── fp_dust_padded_crowd_complement ──
    {
        const ops = [];
        const ticksHit = [{ dt: 400 }, ...Array.from({ length: 6 }, (_, i) => ({ dt: 350 + i * 8, side: 'BUY', bnb: 0.001, tok: 10, wallet: `0xd${i}` }))];
        const ticksN4 = [{ dt: 400 }, ...Array.from({ length: 4 }, (_, i) => ({ dt: 350 + i * 8, side: 'BUY', bnb: 0.001, tok: 10, wallet: `0xd${i}` }))];
        const ticksBigShare = [{ dt: 400 }, ...Array.from({ length: 6 }, (_, i) => ({ dt: 350 + i * 8, side: 'BUY', bnb: i < 2 ? 0.2 : 0.01, tok: 10, wallet: `0xd${i}` }))];
        const cases = [
            ['base_hit_all_hit', { buyCount60s: 5, tinyBuySharePct60s: 75 }, { ticks: ticksHit }],
            ['base_miss_all_hit', {}, { ticks: ticksHit }],
            ['base_miss_all_n4', {}, { ticks: ticksN4 }],
            ['base_miss_share_low', {}, { ticks: ticksBigShare }],
            ['base_miss_capped_all_hit', {}, { ticks: ticksHit, capped: true }],
            ['base_miss_no_ticks', {}, { ticks: null }],
            ['base_miss_empty_ticks', {}, { ticks: [] }],
        ];
        for (const [nm, tf, snapOver] of cases) {
            const snap = cleanSnap(snapOver);
            ops.push(mkFpCall(`dust_${nm}__arm`, 'armDustPaddedCrowd', [tf, snap]));
            ops.push(mkFpCall(`dust_${nm}__tiny`, 'armTinyBuyCrowd', [tf]));
            ops.push(mkEval(`dust_${nm}__eval_both`, [snap, { armAllow: ['tiny_buy_crowd', 'dust_padded_crowd'], pruneInactiveArms: true, trendFactors: tf }], { gateId: 'dust_padded_crowd' }));
        }
        A.push(logical('fp_dust_padded_crowd_complement', 'armDustPaddedCrowd 两臂互补/并集/capped 不拦/baseHit 留痕 + 两臂同 allow 决策', '_test_dust_padded_crowd_arm / spec §2.5.3 Q14',
            ops));
    }

    // ── fp_holder_shrink_table ──
    {
        const ops = [];
        const mkRow = (o) => ({ dt: 1, side: 'BUY', bnb: 0.05, tok: 100, wallet: '0xw', priceBnb: 1, block: 1, ...o });
        const hitTicks = [];
        for (let i = 0; i < 5; i++) hitTicks.push(mkRow({ dt: 1 + i, wallet: `0xh${i}`, priceBnb: 1 + i * 0.1 }));
        hitTicks.push(mkRow({ dt: 10, wallet: '0xh5', priceBnb: 2 }));
        for (let i = 0; i < 5; i++) hitTicks.push(mkRow({ dt: 11, side: 'SELL', wallet: `0xh${i}`, priceBnb: 1.5, bnb: 0.05 }));
        const growthHit = [];
        for (let i = 0; i < 30; i++) growthHit.push(mkRow({ dt: 1, wallet: `0xh${i}`, priceBnb: 1 + i * 0.001 }));
        for (let i = 0; i < 4; i++) growthHit.push(mkRow({ dt: 30, side: 'SELL', wallet: `0xh${i}`, priceBnb: 1 }));
        const growthMiss = [];
        for (let i = 0; i < 20; i++) growthMiss.push(mkRow({ dt: 1, wallet: `0xh${i}`, priceBnb: 1 + i * 0.001 }));
        growthMiss.push(mkRow({ dt: 30, side: 'SELL', wallet: '0xh0', priceBnb: 1 }));
        const tiePeak = [
            mkRow({ dt: 1, wallet: '0xa', priceBnb: 2 }),
            mkRow({ dt: 2, wallet: '0xb', priceBnb: 2 }),
            mkRow({ dt: 3, side: 'SELL', wallet: '0xa', priceBnb: 1 }),
            mkRow({ dt: 4, side: 'SELL', wallet: '0xb', priceBnb: 1 }),
        ];
        const cases = [
            ['hit_delta5', hitTicks, true],
            ['hit_growth', growthHit, true],
            ['miss_growth_small', growthMiss, false],
            ['tie_peak_earliest', tiePeak, false],
            ['no_ticks_snapshot', null, false],
            ['missing_ticks', { ticks: undefined }, false],
            ['empty_ticks', { ticks: [] }, false],
            ['capped', { ticks: hitTicks, capped: true }, false],
            ['dt_missing', { ticks: [mkRow({ dt: null })] }, false],
            ['no_price', { ticks: [mkRow({ priceBnb: 0 })] }, false],
            ['outlier_only', { ticks: [mkRow({ priceBnb: 10, outlier: true })] }, false],
            ['tok_missing', { ticks: [mkRow({ tok: 0 })] }, false],
            ['wallet_missing', { ticks: [{ dt: 1, side: 'BUY', bnb: 0.05, tok: 100, priceBnb: 1 }] }, false],
            ['dust_only', { ticks: [mkRow({ bnb: 0.0005 })] }, false],
            ['sell_before_buy', { ticks: [mkRow({ dt: 1, side: 'SELL', wallet: '0xs', priceBnb: 2 }), mkRow({ dt: 2, wallet: '0xb', priceBnb: 1 })] }, false],
            ['nonbuy_side_crosses', { ticks: [mkRow({ dt: 1, wallet: '0xa', priceBnb: 2 }), mkRow({ dt: 2, side: 'OTHER', wallet: '0xa' })] }, false],
            ['second_pass_bnb_zero_skipped', { ticks: [mkRow({ dt: 1, wallet: '0xa', priceBnb: 2 }), mkRow({ dt: 2, bnb: 0, wallet: '0xa', priceBnb: 1 })] }, false],
            ['wallet_fallback_se_tr', { ticks: [{ dt: 1, side: 'BUY', bnb: 0.05, tok: 100, se: '0xSe', priceBnb: 1 }, { dt: 2, side: 'SELL', bnb: 0.05, tok: 100, tr: '0xse', priceBnb: 1 }] }, false],
        ];
        for (const [nm, snapOrTicks, expectHit] of cases) {
            let snap;
            if (snapOrTicks === null) snap = { ticks: null };
            else if (Array.isArray(snapOrTicks)) snap = { ticks: snapOrTicks };
            else snap = snapOrTicks;
            ops.push(mkFpCall(`shrink_${nm}__stats`, 'holderShrinkStats', [snap]));
            ops.push(mkFpCall(`shrink_${nm}__arm`, 'armHighHoldHolderShrink', [snap]));
        }
        // 门行 value 渲染
        const render = {
            hit: { ticks: hitTicks },
            no_price: { ticks: [mkRow({ priceBnb: 0 })] },
            capped: { ticks: hitTicks, capped: true },
            no_data: {},
        };
        for (const [nm, snap] of Object.entries(render)) {
            ops.push(mkEval(`shrink_render_${nm}`, [snap, { armAllow: ['high_hold_holder_shrink'], pruneInactiveArms: true, trendFactors: {} }], { gateId: 'high_hold_holder_shrink' }));
        }
        A.push(logical('fp_holder_shrink_table', 'holderShrinkStats / armHighHoldHolderShrink 全分支（峰秒/并列峰/outlier/dust/tok/wallet 缺/growthPct 舍入/capped/跨 0 计数）+ 门行 value', '_test_high_hold_gate_arms / spec §2.5.4 §10.3',
            ops));
    }

    // ── retained judges ──
    {
        // malicious dump
        const mdOps = [];
        const md = (name, bd) => mdOps.push(mkFpCall(`md_${name}`, 'judgeMaliciousDump', [bd]));
        md('null', null);
        md('single_legs', { dumpBlock: { sellBnb: 0.5, dropPct: -10, sellers: 4, followBuyRatio: 0.49 } });
        md('ratio_0_5_miss', { dumpBlock: { sellBnb: 0.5, dropPct: -10, sellers: 4, followBuyRatio: 0.5 } });
        md('single_whale_anchor', { dumpBlock: { sellBnb: 1, dropPct: -5, sellers: 1, topSellerPct: 30, followBuyBnb: 0.29, secToAnchor: 9.9 } });
        md('anchor_sec_10_miss', { dumpBlock: { sellBnb: 1, dropPct: -5, sellers: 1, topSellerPct: 30, followBuyBnb: 0.29, secToAnchor: 10 } });
        md('anchor_ratio_0_30_miss', { dumpBlock: { sellBnb: 1, dropPct: -5, sellers: 1, topSellerPct: 30, followBuyBnb: 0.3, secToAnchor: 5 } });
        md('anchor_ratio_0_2999_hit', { dumpBlock: { sellBnb: 1, dropPct: -5, sellers: 1, topSellerPct: 30, followBuyBnb: 0.2999, secToAnchor: 5 } });
        md('anchor_sell_zero', { dumpBlock: { sellBnb: 0, dropPct: -5, sellers: 1, topSellerPct: 30, followBuyBnb: 0.1, secToAnchor: 5 } });
        md('single_whale', { dumpBlock: { sellBnb: 1, dropPct: -5, sellers: 1, topSellerPct: 30, followBuyRatio: 0.4 } });
        md('single_legs_whale', { dumpBlock: { sellBnb: 1, dropPct: -10, sellers: 4, topSellerPct: 30, followBuyRatio: 0.4 } });
        md('single_whale_top_29_9', { dumpBlock: { sellBnb: 1, dropPct: -5, sellers: 1, topSellerPct: 29.9, followBuyRatio: 0.4 } });
        md('pair_row2', { dumpBlock: { sellBnb: 0.5, dropPct: -10, sellers: 4, followBuyRatio: 0.4 }, dump2Block: { sellBnb: 1, dropPct: -12, sellers: 5, topSellerPct: 40, followBuyRatio: 0.2 } });
        md('pair_only_d2_valid', { dumpBlock: { sellBnb: 0.1, dropPct: -10, sellers: 4, followBuyRatio: 0.4 }, dump2Block: { sellBnb: 1, dropPct: -12, sellers: 5, followBuyRatio: 0.2 } });
        md('exempt_total_volume', { totalVolumeBnb: 20, dumpBlock: { sellBnb: 0.5, dropPct: -10, sellers: 4, followBuyRatio: 0.4 } });
        md('exempt_total_volume_19_9', { totalVolumeBnb: 19.9, dumpBlock: { sellBnb: 0.5, dropPct: -10, sellers: 4, followBuyRatio: 0.4 } });
        md('anchor_obs_blocked', { totalVolumeBnb: 25, dumpBlock: { sellBnb: 1, dropPct: -5, sellers: 1, topSellerPct: 30, followBuyBnb: 0.29, secToAnchor: 5 } });
        md('pair_obs_blocked_ratio_absent', { totalVolumeBnb: 25, dumpBlock: { sellBnb: 0.5, dropPct: -10, sellers: 4 }, dump2Block: { sellBnb: 0.6, dropPct: -11, sellers: 4 } });
        md('invalid_missing_sell', { dumpBlock: { dropPct: -10, sellers: 4, followBuyRatio: 0.4 } });
        md('nonfinite_values', { dumpBlock: { sellBnb: Infinity, dropPct: -10, sellers: 4, followBuyRatio: 0.4 } });
        A.push(logical('fp_retained_judge_malicious_dump_table', 'judgeMaliciousDump 全分支（single/pair/legs/whale/anchor/ratio 边界/总成交额豁免/贴锚 obsBlocked）', '_test_factor_prebuy_check / spec §2.5.5 §10.3',
            mdOps));

        // crash numeric
        const cnOps = [];
        const cn = (name, bd) => cnOps.push(mkFpCall(`cn_${name}`, 'judgeCrashNumeric', [bd]));
        cn('null', null);
        cn('rebound_kit', { chg5Pct: 1, recentDip5UnrecoveredPct: -19.9 });
        cn('rebound_kit_boundary', { chg5Pct: 0.0001, recentDip5UnrecoveredPct: -20 });
        cn('momentum', { chg5Pct: -11, chg10Pct: -12 });
        cn('momentum_gap_5_01', { chg5Pct: -11, chg10Pct: -16.01 });
        cn('momentum_gap_5_exact', { chg5Pct: -11, chg10Pct: -16 });
        cn('swing', { chg5Pct: -1, chg10Pct: -1, swingRiseSec: 60, swingRisePct: 20, secSinceSwingHigh: 60, currentVsSwingHighPct: -25 });
        cn('swing_rise_short', { chg5Pct: -1, swingRiseSec: 59.9, swingRisePct: 20, secSinceSwingHigh: 60, currentVsSwingHighPct: -25 });
        cn('wave_aftermath', { chg5Pct: -1, swingRiseSec: 60, swingRisePct: 20, recentDip5Pct: -15, recentDip5SecAgo: 30, recentDip5UnrecoveredPct: -20 });
        cn('momentum_priority', { chg5Pct: -11, chg10Pct: -12, swingRiseSec: 60, swingRisePct: 20, secSinceSwingHigh: 1, currentVsSwingHighPct: -50 });
        cn('arm_b_buyforce', { chg5Pct: -1, recentDip5Pct: -18, recentDip5SecAgo: 30, recentDip5UnrecoveredPct: -25, activity: { nearTail10BuyN: 3, nearTail10BuyBnb: 0.1 } });
        cn('arm_b', { chg5Pct: -1, recentDip5Pct: -18, recentDip5SecAgo: 30, recentDip5UnrecoveredPct: -20 });
        cn('arm_b_pass', { chg5Pct: -1, recentDip5Pct: -18, recentDip5SecAgo: 30, recentDip5UnrecoveredPct: -19.99 });
        cn('arm_a_tail', { chg5Pct: -1, activity: { nearTail10BuyBnb: 0.01, nearTail10SellBnb: 0.4 }, win: {} });
        cn('arm_a_tail5_zero', { chg5Pct: -1, activity: { nearTail10BuyBnb: 0.2, nearTail5BuyN: 0, nearTail10SellBnb: 0.4 }, win: {} });
        cn('arm_a_tail_sell_low', { chg5Pct: -1, activity: { nearTail10BuyBnb: 0.01, nearTail10SellBnb: 0.39 }, win: {} });
        cn('arm_a_near_dead', { chg5Pct: -1, activity: { nearTail10BuyBnb: null, nearTail10SellBnb: null }, win: { 120: { buyBnb: 0, sellBnb: 0.4 } } });
        cn('near_swap_exempt', { chg5Pct: -1, activity: { nearTail10BuyBnb: 0.01, nearTail10SellBnb: 0.4 }, win: { 120: { buyBnb: 0.5, maxBuyBnb: 0.19, sellBnb: 0.4 } } });
        cn('near_swap_buy_0_49', { chg5Pct: -1, activity: { nearTail10BuyBnb: 0.01, nearTail10SellBnb: 0.4 }, win: { 120: { buyBnb: 0.49, maxBuyBnb: 0.3, sellBnb: 0.4 } } });
        cn('chg5_zero_no_arm_a', { chg5Pct: 0, activity: { nearTail10BuyBnb: 0.01, nearTail10SellBnb: 0.4 }, win: { 120: { buyBnb: 0, sellBnb: 0.4 } } });
        cn('pass', { chg5Pct: -1, activity: { nearTail10BuyBnb: 0.2, nearTail10SellBnb: 0.01 }, win: { 120: { buyBnb: 1, maxBuyBnb: 0.5, sellBnb: 0.1 } } });
        cn('nonfinite', { chg5Pct: NaN, chg10Pct: Infinity });
        A.push(logical('fp_retained_judge_crash_numeric_table', 'judgeCrashNumeric 全分支（rebound_kit/打断三臂/臂 B/臂 A/近窗换手反锚/pass）', '_test_factor_prebuy_check / spec §2.5.5 §10.3',
            cnOps));

        // crash form
        const cfOps = [];
        const cfBase = (o = {}) => ({
            chg5Pct: -4.6, chg10Pct: -4.6, chg30Pct: 9.7, currentVsAthPct: -24.4, nearMaxDn5Pct: -25.5, curVsMinGapPct: 10.9,
            recentDip5Pct: -10.6, activity: { nearTail10BuyN: 0, nearTail10SellBnb: 0.11 }, ...o,
        });
        const cfAct = (o) => cfBase({ activity: { nearTail10BuyN: 0, nearTail10SellBnb: 0.11, ...o } });
        const cf = (name, bd) => cfOps.push(mkFpCall(`cf_${name}`, 'judgeCrashForm', [bd]));
        cf('null', null);
        cf('hit_all', cfBase());
        cf('hint_vs_ath', cfBase({ currentVsAthPct: -25.01, nearMaxDn5Pct: -5, curVsMinGapPct: 30 }));
        cf('hint_chg30', cfBase({ currentVsAthPct: -8, chg30Pct: -25.01, nearMaxDn5Pct: -5, curVsMinGapPct: 30 }));
        cf('hint_near_dn5', cfBase({ currentVsAthPct: -8, chg30Pct: 9.7, nearMaxDn5Pct: -15.01, curVsMinGapPct: 30 }));
        cf('hint_min_gap', cfBase({ currentVsAthPct: -8, chg30Pct: 9.7, nearMaxDn5Pct: -5, curVsMinGapPct: 2 }));
        cf('no_hint', cfBase({ currentVsAthPct: -7.6, chg30Pct: -7.6, nearMaxDn5Pct: -12, curVsMinGapPct: 5 }));
        cf('boundary_chg30_25', cfBase({ chg30Pct: -25, currentVsAthPct: -24.99, nearMaxDn5Pct: -14.99, curVsMinGapPct: 2.01 }));
        cf('boundary_miss_24_99', cfBase({ chg30Pct: -24.99, currentVsAthPct: -24.99, nearMaxDn5Pct: -14.99, curVsMinGapPct: 2.01 }));
        cf('boundary_vs_ath_25', cfBase({ currentVsAthPct: -25, chg30Pct: -24.99, nearMaxDn5Pct: -14.99, curVsMinGapPct: 2.01 }));
        cf('boundary_near_dn5_15', cfBase({ nearMaxDn5Pct: -15, currentVsAthPct: -24.99, chg30Pct: -24.99, curVsMinGapPct: 2.01 }));
        cf('boundary_gap_2', cfBase({ curVsMinGapPct: 2, currentVsAthPct: -24.99, chg30Pct: -24.99, nearMaxDn5Pct: -14.99 }));
        cf('hint_missing_others', cfBase({ currentVsAthPct: null, chg30Pct: null, curVsMinGapPct: null }));
        cf('all_hints_null', cfBase({ currentVsAthPct: null, chg30Pct: null, nearMaxDn5Pct: null, curVsMinGapPct: null }));
        cf('rebounding_line_eq', cfBase({ chg5Pct: -1.5 }));
        cf('rebounding_line_above', cfBase({ chg5Pct: -1.49 }));
        cf('rebounding_pos', cfBase({ chg5Pct: 6.4 }));
        cf('turnover_present', cfAct({ nearTail10BuyN: 1 }));
        cf('no_sell', cfAct({ nearTail10SellBnb: 0 }));
        cf('anchors_missing_dip', cfBase({ recentDip5Pct: null }));
        cf('anchors_missing_chg5', cfBase({ chg5Pct: null }));
        cf('anchors_missing_tailbuy', cfAct({ nearTail10BuyN: null }));
        cf('anchors_missing_tailsell', cfAct({ nearTail10SellBnb: null }));
        A.push(logical('fp_retained_crash_form_table', 'judgeCrashForm 真值表 A1-A12（提示臂四选一/边界/回调/换手/卖停/锚缺席）', '_test_crash_form_gate A1-A12 / spec §2.5.5',
            cfOps));

        // burst context background cold
        const bcOps = [];
        const bc = (name, cd) => bcOps.push(mkFpCall(`bc_${name}`, 'burstContextBackgroundCold', [cd]));
        bc('cold', { burstPreSegBnbPerMin: 0.49, burstPreSegTicksPerMin: 5.99 });
        bc('hot_bnb', { burstPreSegBnbPerMin: 0.5, burstPreSegTicksPerMin: 5 });
        bc('hot_ticks', { burstPreSegBnbPerMin: 0.1, burstPreSegTicksPerMin: 6 });
        bc('missing_bnb', { burstPreSegTicksPerMin: 5 });
        bc('string_values', { burstPreSegBnbPerMin: '0.1', burstPreSegTicksPerMin: '1' });
        bc('nan_values', { burstPreSegBnbPerMin: NaN, burstPreSegTicksPerMin: 1 });
        bc('null_arg', null);
        A.push(logical('fp_burst_context_table', 'burstContextBackgroundCold 边界（0.5/6 线与缺键/非数/cd null 抛错）', '_test_factor_prebuy_check / spec §2.5.5',
            bcOps));
    }

    return finalizeFile({
        file: 'fp_special_arms.json',
        module: 'richer-analysis::factor_checks::special_arms',
        jsModule: ['src/market-analysis/factor-pre-buy-check.js'],
        description: '特殊纯函数/快照统计臂与保留旧判据全表：famous（famous 两法与豁免）、prior_buyers_gone（收益统计/门行 value）、last_min_buy_stats、dust_padded_crowd 互补、holder_shrink（峰后持币）、judgeMaliciousDump / judgeCrashNumeric / judgeCrashForm / burstContextBackgroundCold',
        fixtures: A,
    });
}

// ══════════════════════════════════════════════════════════════════════
// 4. fp_activation_modes.json
// ══════════════════════════════════════════════════════════════════════
async function buildActivationModesFile() {
    const RISE = { riseLegSec: 0, fallLegSec: 15 };
    const RISE_NO = { riseLegSec: 30, fallLegSec: 0 };
    const CROWD = { crowdWallets30s: 15 };
    const WASH = { buyCountRatioPct: 81.6, washWalletCount: 6 };
    const TAIL = { riseLegSec: 30, riseLegAmplPct: 14, riseLegTailJumpSharePct: 60 };
    const HOLDER = { holderTrendSlope: -0.06, holderTrendGrowthRatio: -30 };
    const UNFIRED = { armExempt: ['act_low'], armAdd: ['crowd_buy_in', 'rise_leg_absent', 'spike_end_entry'] };
    const clean = cleanSnap();
    const pvpHit = snapFamThin();

    const defaultOps = [];
    const D = (name, args, extra = {}) => defaultOps.push(mkEval(`mode_${name}`, args, extra));
    D('clean_default', [clean], { gateId: 'fam_holding' });
    D('clean_default_prune', [clean, { pruneInactiveArms: true }], { includeGateIds: true });
    D('fam_thin_default', [pvpHit], { gateId: 'fam_holding' });
    D('fam_dumping_default', [snapFamDump()], { gateId: 'fam_holding' });
    D('fam_follow_exempt_default', [snapFamFollowExempt()], { gateId: 'fam_holding' });
    D('holder_loss_default', [clean, { trendFactors: HOLDER }], { gateId: 'holder_trend_loss' });
    D('holder_loss_single_key', [clean, { trendFactors: { holderTrendSlope: -0.06 } }], { gateId: 'holder_trend_loss' });
    D('fam_plus_holder', [pvpHit, { trendFactors: HOLDER }], { gateId: 'holder_trend_loss' });
    D('fam_plus_holder_fam_row', [pvpHit, { trendFactors: HOLDER }], { gateId: 'fam_holding' });
    D('fam_exempt_thin', [pvpHit, { armExempt: ['fam_holding_thin'] }], { gateId: 'fam_holding' });
    D('fam_exempt_both', [pvpHit, { armExempt: ['fam_holding_thin', 'fam_holding_dumping'] }], { gateId: 'fam_holding' });
    D('fam_dump_exempt_thin', [snapFamDump(), { armExempt: ['fam_holding_thin'] }], { gateId: 'fam_holding' });
    D('fam_thin_cheat_class', [pvpHit, { armClass: 'cheat' }], { gateId: 'fam_holding' });
    D('clean_cheat_class', [clean, { armClass: 'cheat' }], { gateId: 'wash_wallet' });
    D('enable_famous_false', [pvpHit, { enableFamous: false }], { gateId: 'fam_holding' });
    D('enable_famous_zero_still_enabled', [pvpHit, { enableFamous: 0 }], { gateId: 'fam_holding' });
    D('enable_famous_null_still_enabled', [pvpHit, { enableFamous: null }], { gateId: 'fam_holding' });
    D('armclass_all_garbage_null', [pvpHit, { armClass: 'all' }], { gateId: 'fam_holding' });
    D('armexempt_string_ignored', [pvpHit, { armExempt: 'fam_holding_thin' }], { gateId: 'fam_holding' });
    D('armexempt_empty_array', [pvpHit, { armExempt: [] }], { gateId: 'fam_holding' });
    D('family_tail_hit_unactivated', [clean, { trendFactors: TAIL }], { gateId: 'spike_end_entry' });
    D('trend_removed_no_trend_rows', [clean, { trendFactors: { riseLegSec: 4.2, surgeStartSec: null } }], { includeGateIds: true });
    D('a4_short_rise_unactivated', [clean, { trendFactors: { riseLegSec: 4.2 } }], { gateId: 'rise_leg_too_short' });

    const allowOps = [];
    const AL = (name, args, extra = {}) => allowOps.push(mkEval(`allow_${name}`, args, extra));
    AL('wash_replace', [clean, { armAllow: ['wash_wallet_cluster'], pruneInactiveArms: true, trendFactors: WASH }], { gateId: 'wash_wallet' });
    AL('allow_empty_array_equiv_default', [clean, { armAllow: [], pruneInactiveArms: true, trendFactors: WASH }], { gateId: 'wash_wallet' });
    AL('high_hold_peak_dry', [clean, { armAllow: ['high_hold_peak_dry'], pruneInactiveArms: true, trendFactors: { postPeakLiqPct: 1, athVsLaunchPct: 200, relTrades60s: 5 } }], { gateId: 'high_hold_peak_dry', includeGateIds: true });
    AL('allow_dumping_hit_thin_gap', [pvpHit, { armAllow: ['fam_holding_dumping'], pruneInactiveArms: true, trendFactors: {} }], { gateId: 'fam_holding', includeGateIds: true });
    AL('allow_thin_hit_thin', [pvpHit, { armAllow: ['fam_holding_thin'], pruneInactiveArms: true, trendFactors: {} }], { gateId: 'fam_holding' });
    AL('allow_both_fam_holder_reason_holder', [pvpHit, { armAllow: ['fam_holding_thin', 'holder_trend_loss'], pruneInactiveArms: true, trendFactors: HOLDER }], { gateId: 'fam_holding' });
    AL('allow_wash_plus_exempt', [clean, { armAllow: ['wash_wallet_cluster'], armExempt: ['wash_wallet_cluster'], pruneInactiveArms: false, trendFactors: WASH }], { gateId: 'wash_wallet' });
    AL('allow_plus_armadd_ignored', [pvpHit, { armAllow: ['rise_leg_absent'], armAdd: ['rise_leg_absent'], pruneInactiveArms: true, trendFactors: RISE }], { gateId: 'rise_leg_absent' });
    AL('allow_regular_fam_thin', [snapFamThin(), { armAllow: ['fam_holding_thin'], pruneInactiveArms: true, trendFactors: {} }], { gateId: 'fam_holding' });
    AL('allow_regular_fam_thin_unpruned', [snapFamThin(), { armAllow: ['fam_holding_thin'], trendFactors: {} }], { gateId: 'fam_holding' });
    AL('allow_prune_wash_single_row', [cpClean(), { armAllow: ['wash_wallet_cluster'], pruneInactiveArms: true, trendFactors: WASH }], { gateId: 'wash_wallet', includeGateIds: true });
    AL('allow_armadd_both_allow_wins', [pvpHit, { armAllow: ['rise_leg_absent'], armAdd: ['rise_leg_absent'], trendFactors: RISE }], { gateId: 'rise_leg_absent' });
    AL('allow_prune_empty_array_no_allow_gates', [clean, { armAllow: [], pruneInactiveArms: true, trendFactors: WASH }], { includeGateIds: true });

    const addOps = [];
    const AD = (name, args, extra = {}) => addOps.push(mkEval(`add_${name}`, args, extra));
    AD('unfired_rise_absent', [clean, { ...UNFIRED, trendFactors: RISE }], { gateId: 'rise_leg_absent' });
    AD('unfired_crowd', [clean, { ...UNFIRED, trendFactors: CROWD }], { gateId: 'crowd_buy_in' });
    AD('unfired_rise_no', [clean, { ...UNFIRED, trendFactors: RISE_NO }], { gateId: 'rise_leg_absent' });
    AD('unfired_fam_plus_rise_none', [pvpHit, { ...UNFIRED, trendFactors: RISE_NO }], { gateId: 'fam_holding' });
    AD('unfired_fam_plus_rise', [pvpHit, { ...UNFIRED, trendFactors: RISE }], { gateId: 'rise_leg_absent' });
    AD('unfired_fam_plus_rise_famrow', [pvpHit, { ...UNFIRED, trendFactors: RISE }], { gateId: 'fam_holding' });
    AD('unfired_holder_plus_rise', [clean, { ...UNFIRED, trendFactors: { ...RISE, ...HOLDER } }], { gateId: 'holder_trend_loss' });
    AD('add_only_crowd_not_rise', [clean, { armExempt: ['act_low'], armAdd: ['crowd_buy_in'], trendFactors: RISE }], { gateId: 'rise_leg_absent' });
    AD('add_exempt_removes_rise', [clean, { armExempt: ['act_low', 'rise_leg_absent'], armAdd: ['crowd_buy_in', 'rise_leg_absent'], trendFactors: RISE }], { gateId: 'rise_leg_absent' });
    AD('add_wash_on', [clean, { armExempt: ['act_low'], armAdd: ['crowd_buy_in', 'wash_wallet_cluster'], trendFactors: WASH }], { gateId: 'wash_wallet' });
    AD('add_wash_off', [clean, { ...UNFIRED, trendFactors: WASH }], { gateId: 'wash_wallet' });
    AD('cheat_only_add_rise', [clean, { armClass: 'cheat', armAdd: ['rise_leg_absent'], trendFactors: RISE }], { gateId: 'rise_leg_absent' });
    AD('cheat_only_no_add_fam', [pvpHit, { armClass: 'cheat' }], { gateId: 'fam_holding' });
    AD('tail_steady_add', [clean, { armExempt: ['act_low'], armAdd: ['crowd_buy_in', 'rise_leg_absent'], trendFactors: TAIL }], { gateId: 'spike_end_entry' });
    AD('allow_and_add_both_present_add_ignored', [clean, { armAllow: ['crowd_buy_in'], armAdd: ['rise_leg_absent'], trendFactors: { ...RISE, ...CROWD } }], { gateId: 'rise_leg_absent' });

    const pruneOps = [];
    const P = (name, args, extra = {}) => pruneOps.push(mkEval(`prune_${name}`, args, extra));
    const WASH10 = { buyCountRatioPct: 90, washWalletCount: 10 };
    P('spec_example_false', [clean, { trendFactors: WASH10 }], { includeGateIds: true });
    P('spec_example_true', [clean, { pruneInactiveArms: true, trendFactors: WASH10 }], { includeGateIds: true });
    P('allow_single_prune', [clean, { armAllow: ['wash_wallet_cluster'], pruneInactiveArms: true, trendFactors: WASH10 }], { gateId: 'wash_wallet', includeGateIds: true });
    P('prune_cheat_only_add_wash', [snapFamThin(), { armClass: 'cheat', armAdd: ['wash_wallet_cluster'], pruneInactiveArms: true, trendFactors: WASH10 }], { gateId: 'wash_wallet', includeGateIds: true });
    P('prune_regular_allow_fam_thin', [snapFamThin(), { armAllow: ['fam_holding_thin'], pruneInactiveArms: true, trendFactors: {} }], { includeGateIds: true });
    P('prune_allow_dumping_thin_hit_gap', [pvpHit, { armAllow: ['fam_holding_dumping'], pruneInactiveArms: true, trendFactors: {} }], { gateId: 'fam_holding', includeGateIds: true });
    P('prune_false_unactivated_row', [clean, { trendFactors: WASH10 }], { gateId: 'wash_wallet' });
    P('prune_true_unactivated_row_absent', [clean, { pruneInactiveArms: true, trendFactors: WASH10 }], { gateId: 'wash_wallet' });
    P('prune_fam_plus_holder_decision', [pvpHit, { pruneInactiveArms: true, trendFactors: HOLDER }], { gateId: 'fam_holding', includeGateIds: true });
    P('prune_allow_no_regular_arm_reg_disabled', [clean, { armAllow: ['wash_wallet_cluster'], pruneInactiveArms: true, trendFactors: WASH }], { includeGateIds: true });
    const prunePolicies = PTR.POINT_TYPES.map((t) => ({ id: t.id, policy: t.policy }));
    pruneOps.push(mkOp('prune_policy_matrix', 'fp.pruneMatrix', { policies: prunePolicies }));

    const filterOps = [];
    const FL = (name, args) => filterOps.push(mkFpCall(`filter_${name}`, 'filterArmsByClass', args));
    FL('allow_replace', [{ arms: ['a', 'b'] }, null, null, ['b']]);
    FL('allow_empty_array_truthy', [{ arms: ['a', 'b'] }, null, [], []]);
    FL('allow_empty_array_with_exempt', [{ arms: ['a', 'b'] }, null, ['a'], []]);
    FL('default_famous_reason_priority', [{ arms: ['holder_trend_loss', 'fam_holding_thin'], famousReason: 'fam_holding_thin' }, null]);
    FL('exempt_removes_famous_reason', [{ arms: ['fam_holding_thin'], famousReason: 'fam_holding_thin' }, null, ['fam_holding_thin']]);
    FL('exempt_holder_then_reason_remaining', [{ arms: ['holder_trend_loss', 'fam_holding_thin'], famousReason: 'fam_holding_thin' }, null, ['holder_trend_loss']]);
    FL('add_keeps_regular_and_added', [{ arms: ['holder_trend_loss', 'rise_leg_absent'], famousReason: null }, null, null, null, ['rise_leg_absent']]);
    FL('add_without_add_drops_explicit', [{ arms: ['holder_trend_loss', 'rise_leg_absent'], famousReason: null }, null, null, null, null]);
    FL('add_with_exempt', [{ arms: ['holder_trend_loss', 'rise_leg_absent'], famousReason: null }, null, ['act_low', 'rise_leg_absent'], null, ['crowd_buy_in', 'rise_leg_absent']]);
    FL('cheat_drops_regular_keeps_added', [{ arms: ['holder_trend_loss', 'rise_leg_absent'], famousReason: null }, 'cheat', [], null, ['rise_leg_absent']]);
    FL('cheat_no_add_empty', [{ arms: ['fam_holding_thin'], famousReason: 'fam_holding_thin' }, 'cheat']);
    FL('allow_priority_over_cheat_class', [{ arms: ['holder_trend_loss', 'rise_leg_absent'] }, 'cheat', [], ['holder_trend_loss']]);
    FL('allow_priority_over_cheat_regular_code', [{ arms: ['holder_trend_loss'] }, 'cheat', null, ['holder_trend_loss']]);
    FL('cheat_add_with_exempt', [{ arms: ['holder_trend_loss', 'rise_leg_absent'] }, 'cheat', ['rise_leg_absent'], null, ['rise_leg_absent']]);
    FL('dead_names_noop', [{ arms: ['holder_trend_loss'], famousReason: null }, null, ['act_low', 'arb_bot_holdings', 'oversell_residual'], null, ['crowd_buy_in']]);

    const gateActOps = [];
    const GA = (name, args) => gateActOps.push(mkFpCall(`gateact_${name}`, 'gateActivated', args));
    GA('regular_default', ['fam_holding', null, null]);
    GA('holder_regular', ['holder_trend_loss', null, null]);
    GA('explicit_default_false', ['wash_wallet', null, null]);
    GA('explicit_addonly', ['wash_wallet', null, null, null, ['wash_wallet_cluster']]);
    GA('explicit_addonly_exempt', ['wash_wallet', null, ['wash_wallet_cluster'], null, ['wash_wallet_cluster']]);
    GA('explicit_allow', ['wash_wallet', null, null, ['wash_wallet_cluster']]);
    GA('explicit_allow_cheat_class', ['wash_wallet', 'cheat', null, ['wash_wallet_cluster']]);
    GA('explicit_allow_exempt_array', ['wash_wallet', null, ['wash_wallet_cluster'], ['wash_wallet_cluster']]);
    GA('explicit_allow_exempt_set', ['wash_wallet', null, new Set(['act_low']), ['wash_wallet_cluster']]);
    GA('fam_regular_exempt_set', ['fam_holding', null, new Set(['act_low'])]);
    GA('fam_allow_dumping_gap', ['fam_holding', null, null, ['fam_holding_dumping']]);
    GA('fam_allow_thin', ['fam_holding', null, null, ['fam_holding_thin']]);
    GA('fam_allow_other', ['fam_holding', null, null, ['mm_heavy_sell_pressure']]);
    GA('fam_cheat_class', ['fam_holding', 'cheat', null]);
    GA('fam_addonly_irrelevant', ['fam_holding', 'cheat', null, null, ['fam_holding_thin']]);
    GA('rise_leg_exempt_set', ['rise_leg_absent', null, new Set(['rise_leg_absent']), ['crowd_buy_in', 'rise_leg_absent']]);
    GA('rise_leg_exempt_set_other', ['rise_leg_absent', null, new Set(['act_low']), ['crowd_buy_in', 'rise_leg_absent']]);
    GA('multi_alias_gate', ['split_buy', null, null, ['split_buy_mid']]);
    GA('unknown_gate', ['pvp', null, null]);
    GA('removed_gate', ['stall_restart', null, null]);
    GA('empty_gate_id', ['', null, null]);

    const stripOps = [];
    const addStrip = (name, policy) => stripOps.push(mkOp(`strip_${name}`, 'fp.stripConfirmGateSkipArms', { policy }));
    const pEarlyConfirm = PTR.POINT_TYPES.find((t) => t.id === 'mm_early_confirm').policy;
    const pRegular = PTR.POINT_TYPES.find((t) => t.id === 'market_maker_regular_pit').policy;
    addStrip('early_confirm', pEarlyConfirm);
    addStrip('regular_pit', pRegular);
    addStrip('unfired_no_skip_overlap', PTR.POINT_TYPES.find((t) => t.id === 'unfired_low_activity').policy);
    addStrip('null_policy', null);
    addStrip('no_activate_key', { factorCheckArms: 'skip' });
    addStrip('activate_not_array', { factorCheckArmActivate: 'mm_tail_quiet' });
    addStrip('all_skip_codes', { factorCheckArmActivate: [...FP.CONFIRM_GATE_SKIP_ARM_CODES] });

    return finalizeFile({
        file: 'fp_activation_modes.json',
        module: 'richer-analysis::factor_checks::eval',
        jsModule: ['src/market-analysis/factor-pre-buy-check.js', 'src/market-analysis/point-type-router.js'],
        description: 'evaluateFactorPreBuy 四模式（默认 / armAllow 替换 / armAdd 叠加 / armClass cheatOnly）× 臂差集/豁免/enableFamous/边界；pruneInactiveArms true vs false 全 29 policy × 5 帧矩阵；filterArmsByClass / gateActivated 直调；stripConfirmGateSkipArms（mm_early_confirm 35→32、regular 28→17、原对象不改）',
        fixtures: [
            logical('fp_activation_modes_default', '默认全臂链/famous 两法/豁免/cheatOnly/enableFamous/趋势行移除/未激活展示', '_test_factor_prebuy_check B/C/D / _test_gate_layer A / spec §2.3 §10.4', defaultOps),
            logical('fp_activation_modes_allow', 'armAllow 替换式（含多码门 allow 缝隙、allow 空数组、allow+armExempt、allow+armAdd、常规臂 allow）', '_test_fp_arm_add_mix C / _test_gate_layer A / spec §2.2.2 §2.2.3 §10.4', allowOps),
            logical('fp_activation_modes_add', 'armAdd 叠加式（unfired 形状、常规链不替换、add+exempt、cheatOnly+add、多臂链序）', '_test_fp_arm_add_mix B / spec §2.3 §10.4', addOps),
            logical('fp_prune_modes', 'pruneInactiveArms true vs false：spec §10.4 实测例、allow/cheatOnly/regular 裁剪、29 policy × 5 帧全矩阵不变式', '_test_fp_arm_prune A-F / spec §10.4', pruneOps),
            logical('fp_filter_arms_by_class', 'filterArmsByClass 直调（allow 分支优先于 armClass、exempt 撤 famousReason、add 叠加、cheat 过滤、死名无操作）', '_test_factor_prebuy_check D3 / _test_fp_arm_add_mix B10/B11 / spec §2.2.2', filterOps),
            logical('fp_gate_activated', 'gateActivated 直调（Set 差集归一化、allow/addOnly/常规多码门/已删门/未知门/armClass）', '_test_fp_arm_add_mix A1 / _test_factor_prebuy_check D4 / spec §2.2.3 A5', gateActOps),
            logical('strip_confirm_gate_skip_arms', 'stripConfirmGateSkipArms 实测前后数组（35→32 / 28→17 / 原对象不改 / 非数组/空/全 skip）', '_test_fp_arm_prune / spec §8 §10.4', stripOps),
        ],
    });
}
function cpClean() {
    return cleanSnap();
}

// ══════════════════════════════════════════════════════════════════════
// 5. fp_fuzz.json
// ══════════════════════════════════════════════════════════════════════
function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function buildFuzzCases(seed = 20261228, count = 2000) {
    const rnd = mulberry32(seed);
    const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
    const armTable = buildArmCases();
    // 收集所有键的“有趣值”池（来自边界表）
    const valuePool = new Map();
    const allKeys = [];
    for (const e of armTable) {
        for (const c of e.cases) {
            if (!c.tf) continue;
            for (const [k, v] of Object.entries(c.tf)) {
                if (!valuePool.has(k)) { valuePool.set(k, []); allKeys.push(k); }
                const pool = valuePool.get(k);
                if (typeof v === 'number' && Number.isFinite(v) && pool.length < 80) pool.push(v);
            }
        }
    }
    for (const k of allKeys) {
        const p = valuePool.get(k);
        const base = p.length ? p : [0, 1];
        // JS quirk：mm_big_buyer_dumping 门行对 lastSellSec 调 .toFixed(1)（非 number 非 null 会抛 TypeError）——
        // fuzz 该键只喂 number/null/非有限数（坏类型抛错另有专属 fixture 锁定），避免全批异常。
        const specials = k === 'dumpingBuyerLastSellSec'
            ? [null, 0, 0.3, 10, 10.01, NaN, Infinity, -Infinity, undefined]
            : [null, 0, -0, NaN, Infinity, -Infinity, '1', true, false, undefined];
        const vals = [...base.slice(0, 12), ...specials];
        valuePool.set(k, vals);
    }
    const allArmCodes = Object.values(FP.GATE_ARM_CODES).flat();
    const deadNames = ['act_low', 'arb_bot_holdings', 'oversell_residual', 'bogus_arm'];
    const armPickPool = [...allArmCodes, ...deadNames];
    const junkKeys = ['narrativeRating', 'narrativeCategory', 'buyPriceBnb', 'foo_bar', 'bogusKey'];

    const snapTemplates = () => {
        const r = rnd();
        const tk = [];
        const nTicks = Math.floor(rnd() * 5);
        for (let i = 0; i < nTicks; i++) {
            tk.push({
                dt: rnd() < 0.1 ? null : (rnd() < 0.08 ? NaN : Math.floor(rnd() * 500)),
                side: rnd() < 0.7 ? 'BUY' : (rnd() < 0.8 ? 'SELL' : 'OTHER'),
                bnb: rnd() < 0.1 ? pick([0, -1, NaN, Infinity, 0.0005, 0.05]) : +(rnd() * 0.2).toFixed(4),
                tok: rnd() < 0.1 ? null : 100,
                wallet: rnd() < 0.1 ? null : `0xw${Math.floor(rnd() * 5)}`,
                se: rnd() < 0.5 ? `0xs${Math.floor(rnd() * 5)}` : undefined,
                priceBnb: rnd() < 0.1 ? null : +(rnd() * 2).toFixed(3),
                outlier: rnd() < 0.1,
            });
        }
        if (rnd() < 0.3) tk.push({ dt: 400 });
        const bd = {
            activity: { nearTail10BuyN: pick([0, 3, 10]), nearTail10SellBnb: pick([0, 0.2, 1]) },
        };
        if (rnd() < 0.6) {
            bd.famousTraces = rnd() < 0.2 ? null : {
                wallets: rnd() < 0.2 ? [] : ['0xf1'],
                groupBuyBnb: pick([0, 1, 2, 10, null]),
                groupSellBnb: pick([0, 0.5, 0.69, 0.7, 5, null]),
                famousFollowBnb: pick([undefined, null, 0.04, 0.05, 0.1, 0.2, 0.3]),
                groupBuyPct: pick([undefined, 0, 20, 'x']),
                presenceNetBnb: pick([undefined, null, -0.2, 1]),
            };
        }
        if (rnd() < 0.25) bd.chg30Pct = pick([-30, -15, -15.01, -10, 0, 20, null]);
        if (rnd() < 0.35) bd.launchSquad = { domPct: pick([0, 29.9, 30, 50, Infinity, NaN, '30', null]) };
        if (rnd() < 0.25) bd.exactEqualBlockMaxWallets = pick([0, 7, 8, 9]);
        const cd = {};
        if (rnd() < 0.6) cd.totalBuyBnb = pick([0, 1, 1.99, 2, 10, null]);
        if (rnd() < 0.2) cd.burstPreSegBnbPerMin = pick([0.1, 0.5, 1]);
        const snap = { ticks: tk, wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: bd, cheatDerived: cd };
        if (rnd() < 0.15) snap.capped = true;
        if (rnd() < 0.08) delete snap.buyDerived;
        if (rnd() < 0.08) delete snap.cheatDerived;
        if (r0 < 0.04) snap.ticks = null;
        return snap;
    };
    // r0 placeholder fix: use let r0 per case
    let r0 = 0;

    const cases = [];
    for (let ci = 0; ci < count; ci++) {
        r0 = rnd();
        const snap = snapTemplates();
        const tf = {};
        const nKeys = rnd() < 0.1 ? 0 : 1 + Math.floor(rnd() * Math.min(12, allKeys.length));
        for (let i = 0; i < nKeys; i++) {
            const k = pick(allKeys);
            tf[k] = pick(valuePool.get(k));
        }
        if (rnd() < 0.15) tf[pick(junkKeys)] = pick([null, 0, 'x', true, NaN]);
        const opts = {};
        const mode = Math.floor(rnd() * 10);
        const pickArms = (n) => Array.from({ length: n }, () => pick(armPickPool));
        if (rnd() < 0.85) opts.trendFactors = tf;
        else opts.trendFactors = undefined;
        if (mode === 0) { /* default */ }
        else if (mode === 1) { opts.armClass = pick(['cheat', 'all', 'garbage', null]); }
        else if (mode === 2) { opts.armExempt = pickArms(Math.floor(rnd() * 4)); }
        else if (mode === 3) { opts.armAllow = pickArms(Math.floor(rnd() * 4)); opts.pruneInactiveArms = rnd() < 0.7; }
        else if (mode === 4) { opts.armAdd = pickArms(Math.floor(rnd() * 4)); opts.pruneInactiveArms = rnd() < 0.7; }
        else if (mode === 5) { opts.armAllow = pickArms(Math.floor(rnd() * 3)); opts.armAdd = pickArms(Math.floor(rnd() * 3)); opts.pruneInactiveArms = rnd() < 0.5; }
        else if (mode === 6) { opts.armClass = 'cheat'; opts.armAdd = pickArms(Math.floor(rnd() * 3)); opts.pruneInactiveArms = rnd() < 0.5; }
        else if (mode === 7) { opts.enableFamous = pick([false, null, 0, true]); }
        else if (mode === 8) { opts.armExempt = pick(['not-array', null, []]); opts.pruneInactiveArms = true; }
        else { opts.armAllow = pick([[ ], ['wash_wallet_cluster'], ['fam_holding_thin'], ['high_hold_peak_dry', 'mm_tail_quiet']]); opts.armAdd = pick([[], ['crowd_buy_in']]); opts.armExempt = pick([[], ['act_low']]); opts.pruneInactiveArms = rnd() < 0.5; }
        if (opts.armExempt !== undefined && !Array.isArray(opts.armExempt)) { /* keep raw non-array */ }
        if (opts.armExempt === null) delete opts.armExempt;
        // armExempt/armAdd/armAllow arrays from pick may contain undefined? pickArms returns strings only.
        if (!hasOwn(opts, 'trendFactors')) delete opts.trendFactors;
        cases.push({ args: [snap, opts] });
    }
    return cases;
}

async function buildFuzzFile() {
    const cases = buildFuzzCases(20261228, 2000);
    const ops = [];
    // 5 个完整 verdict 样本（可见模板/hit 行逐字）
    for (let i = 0; i < 5; i++) {
        ops.push(mkFull(`fuzz_full_sample_${i}`, cases[i].args));
    }
    ops.push(mkOp('fp_fuzz_batch_2000', 'fp.evaluateBatch', { cases }));
    return finalizeFile({
        file: 'fp_fuzz.json',
        module: 'richer-analysis::factor_checks::eval',
        jsModule: ['src/market-analysis/factor-pre-buy-check.js'],
        description: '固定种子 mulberry32(20261228) 生成 2000 组随机 snapshot × trendFactors × opts（allow/add/exempt/cheat/prune/enableFamous 混合，值域含 null/±0/NaN/±Infinity/字符串/布尔/缺键/阈值候选）；每例录 pass/reason/version/arms/rawHits/famousBranch/traceFam/gateCount/gatesDigest/invariantOk + 全批 digestAll',
        fixtures: [
            logical('fp_fuzz', '固定种子 fuzz 2000 组 + 5 个完整 verdict 样本', '_test_gate_layer A6 / _test_fp_arm_prune A / spec §10.4',
                ops, 'gatesDigest = sha256(canonicalJson(codec.encode(verdict.gates)))，canonicalJson 递归排序对象键；完整行模板由 fp_gate_templates_clean / fp_arms_boundary 锁定；fuzz 比较投影含 hit/code/activated/blocked/value/line 全字段。'),
        ],
    });
}

// ══════════════════════════════════════════════════════════════════════
// 6. responders.json（CF1/AF3/BPF3 · act-judge · act-front-route · act-stage · service 因子路径）
// ══════════════════════════════════════════════════════════════════════
const SVC_T0 = H.FIXED_NOW;
const at = (dt) => new Date(SVC_T0 + dt * 1000).toISOString();
const waddr = (n) => '0x' + String(n).padStart(4, '0') + 'aa'.repeat(18);
const svcRow = (i, side, bnb, o = {}) => ({
    block_time: at(i), block_number: o.block ?? 1000 + Math.floor(i / 2), log_index: o.li ?? i % 2,
    trade_type: side, trader_address: waddr(o.wallet ?? (i % 10)), sender_address: waddr(o.wallet ?? (i % 10)),
    bnb_amount: bnb, token_amount: 1e6, price_bnb: (1 + i * 0.01) * 1e-9, price_outlier: false,
    tx_hash: '0xtx' + (o.tx ?? i), quote_token: null,
});
const normalTicks = Array.from({ length: 10 }, (_, i) => svcRow(10 + i, i % 3 === 2 ? 'sell' : 'buy', 0.03 + i * 0.037, { wallet: 200 + i }));
const stuffingTicks = Array.from({ length: 9 }, (_, i) => svcRow(10 + i, 'buy', 0.1, { block: 2000, li: i, wallet: 100 + i, tx: 500 + i }));
const thinTicks = normalTicks.slice(0, 3);
const sparseTicks = Array.from({ length: 8 }, (_, i) => svcRow(100 + i * 25, i % 2 ? 'sell' : 'buy', 0.01, { wallet: 500 + i }));
const SVC_META = { symbol: 'TST', name: 'Test', platform: 'flap', createdAtMs: SVC_T0, creatorAddress: '0xcreator', totalSupply: 1e9 };

const ACT_BASE = {
    spanSec: 120, tickCount: 40, ticksPerMin: 20, idlePct: 0, maxGapSec: 8,
    buyMedianBnb: 0.08, throughputBnbPerMin: 3, maxDrawdownPct: 12,
    buyN: 22, sellN: 18, totalBuyBnb: 1.8, totalSellBnb: 1.2,
    nearSegTickN: 8, nearSegTicksPerMin: 16, nearSegBuyMedianBnb: 0.08, nearSegBnbPerMin: 3,
    nearSegMaxGapSec: 6, nearSegBuyN: 5, nearSegSellN: 3,
    nearSegBuyBnb: 0.8, nearSegSellBnb: 0.5,
    nearTail10TickN: 4, nearTail10BnbPerMin: 3, nearPre20BnbPerMin: 3,
    nearTail5TickN: 2, nearTail5BuyN: 1, nearTail5BuyBnb: 0.1, nearTail10SellWallets: 2,
    nearTail10BuyN: 2, nearTail10BuyBnb: 0.1,
    nearPre10GapSec: 2, nearPre10Wallets: 5,
    actWeightedThroughputBnbPerMin: 2.5,
    burstLastGapSec: null,
};
const AD = (o) => ({ ...ACT_BASE, ...o });

async function buildRespondersFile() {
    const F = [];
    // fr_versions_models
    F.push(logical('fr_versions_models', 'CF1/AF3/BPF3 版本与 factorModel 标记 + 导出键集', '_test_factor_responders A / spec §3.1',
        [mkOp('fr_versions_models', 'fr.constants', {})]));

    // fr_build_observation
    {
        const ops = [];
        const B = (name, args) => ops.push(mkCall(`obs_${name}`, 'fr', 'buildFactorObservation', args));
        B('no_args', []);
        B('empty_obj', [{}]);
        B('null_levels', [null]);
        B('undefined_levels', [undefined]);
        B('partial', [{ equal_amount_split: 'strong', stall_burst_wave: 'weak', activity_level: 'high' }, null]);
        B('activity_empty_string', [{ activity_level: '' }]);
        B('activity_null', [{ activity_level: null }]);
        B('activity_zero', [{ activity_level: 0 }]);
        B('activity_false', [{ activity_level: false }]);
        B('activity_low', [{ activity_level: 'low' }, { routerEntryBuyPct: 5, noBuySellPct: 30 }]);
        B('unknown_ids_ignored', [{ bogus_key: 'strong', activity_level: 'high', wash_pair: 'weak' }, { anchorUnknown: 1 }]);
        B('falsy_values_preserved', [{ equal_amount_split: '', coordinated_sell_back: 0, sell_dispersion: false, stall_burst_wave: null }]);
        B('anchors_empty_obj', [{}, {}]);
        B('anchors_object', [{}, { routerEntryBuyPct: 5, noBuySellPct: 30, exactEqualBlockMaxWallets: 2 }]);
        ops.push(mkCall('cheat_levels_null', 'fr', 'cheatFactorLevels', [null]));
        ops.push(mkCall('cheat_levels_obj', 'fr', 'cheatFactorLevels', [{ derived: { routerEntryBuyPct: 0 } }]));
        ops.push(mkCall('cheat_levels_default', 'fr', 'cheatFactorLevels', []));
        F.push(logical('fr_build_observation', 'buildFactorObservation 默认/空/部分题/activity_level 各值/未知 id/anchors null vs 对象 + cheatFactorLevels 恒空', '_test_factor_responders C9-C13 / spec §3.2 §3.3',
            ops));
    }

    // fr_judge_cheat
    {
        const ops = [];
        const J = (name, args) => ops.push(mkCall(`judge_cheat_${name}`, 'fr', 'judgeCheatFactor', args));
        J('no_args', []);
        J('null', [null]);
        J('undefined', [undefined]);
        J('empty_obj', [{}]);
        J('ruleset_g23', [null, { ruleset: 'g23' }]);
        J('ruleset_g23NoE', [null, { ruleset: 'g23NoE' }]);
        J('ruleset_g23NoSlowGrind', [null, { ruleset: 'g23NoSlowGrind' }]);
        J('ruleset_bogus', [null, { ruleset: 'bogus' }]);
        J('ruleset_null', [null, { ruleset: null }]);
        J('ruleset_undefined_key', [null, { ruleset: undefined }]);
        J('snapshot_ignored', [{ derived: { routerEntryBuyPct: 0, activity_level: 'low' } }, { ruleset: 'g23NoE' }]);
        J('opts_null_throws', [null, null]);
        F.push(logical('fr_judge_cheat', 'judgeCheatFactor：CF1 恒 healthy/全 null（levels 10/buckets 10/anchors 57）/规则集差集 rawGrade+ruleset/未知规则集按 g23/opts null TypeError', '_test_factor_responders C1-C8 / spec §3.4',
            ops));
    }

    // fr_judge_act_front
    {
        const ops = [];
        const full = (name, args) => ops.push(mkCall(`af_full_${name}`, 'fr', 'judgeActFrontFactorFull', args));
        const four = (name, args) => ops.push(mkCall(`af_four_${name}`, 'fr', 'judgeActFrontFactor', args));
        const cases = [
            ['no_args', []],
            ['null', [null]],
            ['undefined', [undefined]],
            ['empty_obj', [{}]],
            ['derived_null', [{ derived: null }]],
            ['derived_false', [{ derived: false }]],
            ['derived_empty', [{ derived: {} }]],
            ['derived_zeros', [{ derived: { spanSec: 0, tickCount: 0 } }]],
            ['sparse_low', [{ derived: { spanSec: 120, tickCount: 20, ticksPerMin: 9, idlePct: 30, maxGapSec: 45, buyMedianBnb: 0.02, throughputBnbPerMin: 0.5, maxDrawdownPct: 3, buyN: 12, sellN: 8, totalBuyBnb: 0.5, totalSellBnb: 0.2 } }]],
            ['base_mid', [{ derived: AD({}) }]],
            ['near_alive_high', [{ derived: AD({ spanSec: 120, tickCount: 60, ticksPerMin: 30, buyMedianBnb: 0.1, throughputBnbPerMin: 6, maxDrawdownPct: 10, buyN: 35, sellN: 25, totalBuyBnb: 3, totalSellBnb: 2.5, nearSegBnbPerMin: 5, nearSegBuyBnb: 2.2, nearSegSellBnb: 1.5, nearSegBuyMedianBnb: 0.1, nearTail10BnbPerMin: 5.3, nearPre20BnbPerMin: 6.1, nearTail5BuyN: 6, nearTail5BuyBnb: 0.6, nearTail10SellWallets: 3, nearTail10BuyN: 4, nearTail10BuyBnb: 0.5, nearPre10GapSec: 1, nearPre10Wallets: 6, actWeightedThroughputBnbPerMin: 4.5 }) }]],
            ['coop_ultra', [{ derived: AD({ spanSec: 60, tickCount: 80, idlePct: 50, ticksPerMin: 80, buyMedianBnb: 0.05, throughputBnbPerMin: 7, maxDrawdownPct: 20, buyN: 1, sellN: 79, totalBuyBnb: 0.001, totalSellBnb: 6.2, nearTail10SellWallets: 71, nearTail10BuyN: 1, nearTail10BuyBnb: 0.001, nearSegBuyBnb: 0.001, nearSegSellBnb: 6, nearSegBuyMedianBnb: 0.001, nearSegBnbPerMin: 6, nearTail10BnbPerMin: 6, nearPre20BnbPerMin: 6, nearTail5BuyN: 0, nearTail5BuyBnb: 0, nearPre10GapSec: 1, nearPre10Wallets: 30 }) }]],
            ['sbw_burst_high', [{ derived: AD({ burstLastGapSec: 60, burstExitWaveBuyBnb: 0.5, burstExitWaveWallets: 4, burstWaveNetBnb: 0.3, burstWaveWalletNetBnb: 0.2, burstWaveWalletAvgBnb: 0.07, burstSecSinceWaveEnd: 10 }) }]],
            ['sbw_burst_low', [{ derived: AD({ spanSec: 270, tickCount: 43, ticksPerMin: 9.5, throughputBnbPerMin: 0.43, buyMedianBnb: 0.025, maxGapSec: 47, idlePct: 27, burstLastGapSec: 60, burstExitWaveBuyBnb: 0.5, burstExitWaveWallets: 4, burstWaveNetBnb: 0.3, burstWaveWalletNetBnb: 0.2, burstWaveWalletAvgBnb: 0.07, burstSecSinceWaveEnd: 10 }) }]],
            ['sbw_burst_ultra', [{ derived: AD({ spanSec: 60, tickCount: 80, idlePct: 50, ticksPerMin: 80, buyMedianBnb: 0.05, throughputBnbPerMin: 7, maxDrawdownPct: 20, buyN: 1, sellN: 79, totalBuyBnb: 0.001, totalSellBnb: 6.2, nearTail10SellWallets: 71, nearTail10BuyN: 1, nearTail10BuyBnb: 0.001, nearSegBuyBnb: 0.001, nearSegSellBnb: 6, nearSegBuyMedianBnb: 0.001, nearSegBnbPerMin: 6, nearTail10BnbPerMin: 6, nearPre20BnbPerMin: 6, nearTail5BuyN: 0, nearTail5BuyBnb: 0, nearPre10GapSec: 1, nearPre10Wallets: 30, burstLastGapSec: 60, burstExitWaveBuyBnb: 0.5, burstExitWaveWallets: 4, burstWaveNetBnb: 0.3, burstWaveWalletNetBnb: 0.2, burstWaveWalletAvgBnb: 0.07, burstSecSinceWaveEnd: 10 }) }]],
        ];
        for (const [nm, args] of cases) {
            full(nm, args);
            four(nm, args);
        }
        F.push(logical('fr_judge_act_front', 'judgeActFrontFactorFull（6 键）与 judgeActFrontFactor（4 键）：null/空/derived:{}/low/mid/high/ultra/burst 样本 + sbw burst', '_test_gate_layer B6 / _test_factor_responders B1-B5 / spec §3.5.4',
            ops));
    }

    // fr_act_front_route_table
    {
        const cases = [];
        for (const act of ['low', 'ultra', 'high', 'mid']) {
            for (const burst of [false, true]) {
                for (const wash of ['strong', 'other']) {
                    for (const coldStage of [false, true]) {
                        for (const stallRestart of [false, true]) {
                            cases.push({ args: [act, burst, wash, coldStage, stallRestart] });
                        }
                    }
                }
            }
        }
        // truthiness / 缺省 / 未知 act 边界
        const edges = [
            ['low', false, 'none'],
            ['low', true, 'none'],
            ['ultra', false, 'none'],
            ['ultra', true, 'strong'],
            ['high', false, 'strong'],
            ['high', false, 'none'],
            ['high', true, 'moderate'],
            ['high', false, null],
            ['high', false, undefined],
            ['high', false, 'Strong'],
            ['mid', true, 'strong'],
            ['low', false, 'strong', true, false],
            ['low', false, 'strong', false, true],
            ['low', false, 'none', true, true],
            ['ultra', false, null, true, true],
            [null, true, 'strong'],
            [undefined, true, 'strong'],
            ['LOW', true, 'strong'],
            ['unknown', true, 'strong'],
            [123, true, 'strong'],
            ['low', 0, 'none'],
            ['low', -0, 'none'],
            ['low', NaN, 'none'],
            ['low', '', 'none'],
            ['low', null, 'none'],
            ['low', undefined, 'none'],
            ['low', '0', 'none'],
            ['low', [], 'none'],
            ['low', {}, 'none'],
            ['low', 1, 'none'],
            ['low', false, 'none', undefined, undefined],
            ['low', false, 'none', null, null],
            ['low', false, 'none', 0, 0],
            ['low', false, 'none', '', NaN],
            ['low', false, 'none', '0', '0'],
            ['low', false, 'none', [], {}],
            ['low', false, 'none', 1, -1],
        ];
        for (const a of edges) cases.push({ args: a });
        F.push(logical('fr_act_front_route_table', 'actFrontRoute 64 组合 + truthiness/默认参数/未知 act/大小写边界 + 返回字符串全集', '_test_act_front_gate A / spec §3.5.1 §10.5',
            [mkOp('act_front_route_batch', 'act.routeBatch', { cases })]));
    }

    // fr_act_judge_rules
    {
        const ops = [];
        ops.push(mkOp('act_constants', 'act.constants', {}));
        const sbw = (name, args) => ops.push(mkCall(`sbw_${name}`, 'aj', 'judgeStallBurstWave', args));
        const BURST_KEYS = { burstLastGapSec: 60, burstExitWaveBuyBnb: 0.5, burstExitWaveWallets: 4, burstWaveNetBnb: 0.3, burstWaveWalletNetBnb: 0.2, burstWaveWalletAvgBnb: 0.07, burstSecSinceWaveEnd: 10 };
        sbw('no_args', []);
        sbw('undefined', [undefined]);
        sbw('base_burst', [BURST_KEYS]);
        sbw('buy_0_11', [{ ...BURST_KEYS, burstExitWaveBuyBnb: 0.11 }]);
        sbw('avg_0_016', [{ ...BURST_KEYS, burstWaveWalletAvgBnb: 0.016 }]);
        sbw('since_130', [{ ...BURST_KEYS, burstSecSinceWaveEnd: 130 }]);
        sbw('avg_since_null', [{ ...BURST_KEYS, burstWaveWalletAvgBnb: null, burstSecSinceWaveEnd: null }]);
        sbw('wallets_1', [{ ...BURST_KEYS, burstExitWaveWallets: 1 }]);
        sbw('net_neg', [{ ...BURST_KEYS, burstWaveNetBnb: -0.1 }]);
        sbw('wallet_net_neg', [{ ...BURST_KEYS, burstWaveWalletNetBnb: -0.05 }]);
        sbw('buy_zero', [{ ...BURST_KEYS, burstExitWaveBuyBnb: 0 }]);
        sbw('net_null', [{ ...BURST_KEYS, burstWaveNetBnb: null, burstWaveWalletNetBnb: null }]);
        sbw('gap_null', [{ ...BURST_KEYS, burstLastGapSec: null }]);
        sbw('gap_negative_ok', [{ ...BURST_KEYS, burstLastGapSec: -5 }]);
        sbw('gap_nan_none', [{ ...BURST_KEYS, burstLastGapSec: NaN }]);
        sbw('buy_0_29_exact', [{ ...BURST_KEYS, burstExitWaveBuyBnb: 0.29 }]);
        sbw('buy_0_2899', [{ ...BURST_KEYS, burstExitWaveBuyBnb: 0.2899 }]);
        sbw('avg_0_03_exact', [{ ...BURST_KEYS, burstWaveWalletAvgBnb: 0.03 }]);
        sbw('avg_0_0299', [{ ...BURST_KEYS, burstWaveWalletAvgBnb: 0.0299 }]);
        sbw('since_45_exact', [{ ...BURST_KEYS, burstSecSinceWaveEnd: 45 }]);
        sbw('since_45_01', [{ ...BURST_KEYS, burstSecSinceWaveEnd: 45.01 }]);
        sbw('net_zero_ok', [{ ...BURST_KEYS, burstWaveNetBnb: 0 }]);
        sbw('lines_override_min', [{ ...BURST_KEYS, burstExitWaveBuyBnb: 0.5 }, { lines: { BURST_WAVE_MIN_BNB: 0.6 } }]);
        sbw('lines_override_max_since', [{ ...BURST_KEYS }, { lines: { BURST_WAVE_MAX_SEC_SINCE_END: 5 } }]);
        sbw('lines_falsy_null', [BURST_KEYS, { lines: null }]);
        sbw('lines_falsy_zero', [BURST_KEYS, { lines: 0 }]);
        sbw('lines_falsy_empty_string', [BURST_KEYS, { lines: '' }]);
        sbw('lines_truthy_unknown_key', [BURST_KEYS, { lines: { NOPE: 1 } }]);
        sbw('derived_null_throws', [null]);

        const al = (name, args) => ops.push(mkCall(`act_${name}`, 'aj', 'judgeActLevel', args));
        al('no_args', []);
        al('empty_obj', [{}]);
        al('undefined_derived', [undefined]);
        al('tickcount_zero', [{ spanSec: 10, tickCount: 0 }]);
        al('tickcount_nan', [{ spanSec: 10, tickCount: NaN }]);
        al('span_inf', [{ spanSec: Infinity, tickCount: 10 }]);
        al('base_mid', [AD({})]);
        al('b1_near_dead', [AD({ spanSec: 53, tickCount: 17, idlePct: 72, maxGapSec: 26, ticksPerMin: 19, throughputBnbPerMin: 4, buyMedianBnb: 0.08, nearSegTickN: 2, nearSegBuyMedianBnb: 0.002, nearSegBnbPerMin: 0.3, nearSegBuyBnb: 0.01, nearSegSellBnb: 0.02, nearTail10BnbPerMin: 0.3, nearPre20BnbPerMin: 0.4, nearTail5BuyN: 0, nearTail5BuyBnb: 0, nearTail10SellWallets: 1, nearTail10BuyN: 0, nearTail10BuyBnb: 0 })]);
        al('b2_one_way_dead', [AD({ spanSec: 180, tickCount: 39, ticksPerMin: 14, buyMedianBnb: 0.04, throughputBnbPerMin: 3, maxDrawdownPct: 3, buyN: 36, sellN: 3, totalBuyBnb: 9, totalSellBnb: 1 })]);
        al('b3_near_dead_median', [AD({ spanSec: 72, tickCount: 24, ticksPerMin: 20, idlePct: 0, buyMedianBnb: 0.05, throughputBnbPerMin: 1.2, maxDrawdownPct: 10, buyN: 24, sellN: 0, totalBuyBnb: 1.2, totalSellBnb: 0, nearSegBuyMedianBnb: 0.0002, nearSegBnbPerMin: 0.26, nearSegBuyBnb: 0.05, nearSegSellBnb: 0 })]);
        al('b4_sparse_four_legs', [AD({ spanSec: 270, tickCount: 43, ticksPerMin: 9.5, throughputBnbPerMin: 0.43, buyMedianBnb: 0.025, maxGapSec: 47, idlePct: 27 })]);
        al('b5_dust_fake_active', [AD({ spanSec: 960, tickCount: 91, ticksPerMin: 12.5, maxGapSec: 13, idlePct: 0, buyMedianBnb: 0.0003, throughputBnbPerMin: 0.1, buyN: 87, sellN: 4, totalBuyBnb: 1.3, totalSellBnb: 0.1, nearSegTickN: null, nearTail10BnbPerMin: null, nearPre20BnbPerMin: null, nearTail5BuyN: null, nearTail5BuyBnb: null, nearTail10SellWallets: null, nearTail10BuyN: null, nearTail10BuyBnb: null })]);
        al('c1_near_decay', [AD({ spanSec: 26, tickCount: 60, ticksPerMin: 138, idlePct: 0, maxGapSec: 3, buyMedianBnb: 0.3, throughputBnbPerMin: 19.7, maxDrawdownPct: 5, nearTail10BnbPerMin: 3.9, nearPre20BnbPerMin: 33.7, nearTail5TickN: 1, nearTail5BuyN: 0, nearTail5BuyBnb: 0, nearTail10SellWallets: 1, nearTail10BuyN: 0, nearTail10BuyBnb: 0, nearSegTickN: null })]);
        al('c2_near_alive', [AD({ spanSec: 120, tickCount: 60, ticksPerMin: 30, buyMedianBnb: 0.1, throughputBnbPerMin: 6, maxDrawdownPct: 10, buyN: 35, sellN: 25, totalBuyBnb: 3, totalSellBnb: 2.5, nearSegBnbPerMin: 5, nearSegBuyBnb: 2.2, nearSegSellBnb: 1.5, nearSegBuyMedianBnb: 0.1, nearTail10BnbPerMin: 5.3, nearPre20BnbPerMin: 6.1, nearTail5BuyN: 6, nearTail5BuyBnb: 0.6, nearTail10SellWallets: 3, nearTail10BuyN: 4, nearTail10BuyBnb: 0.5, nearPre10GapSec: 1, nearPre10Wallets: 6, actWeightedThroughputBnbPerMin: 4.5 })]);
        al('c3_coop_dump', [AD({ spanSec: 60, tickCount: 80, idlePct: 50, ticksPerMin: 80, buyMedianBnb: 0.05, throughputBnbPerMin: 7, maxDrawdownPct: 20, buyN: 1, sellN: 79, totalBuyBnb: 0.001, totalSellBnb: 6.2, nearTail10SellWallets: 71, nearTail10BuyN: 1, nearTail10BuyBnb: 0.001, nearSegBuyBnb: 0.001, nearSegSellBnb: 6, nearSegBuyMedianBnb: 0.001, nearSegBnbPerMin: 6, nearTail10BnbPerMin: 6, nearPre20BnbPerMin: 6, nearTail5BuyN: 0, nearTail5BuyBnb: 0, nearPre10GapSec: 1, nearPre10Wallets: 30 })]);
        al('c3_coop_dump_low_sparse_not_overridden', [AD({ spanSec: 60, tickCount: 80, idlePct: 50, ticksPerMin: 10, buyMedianBnb: 0.001, throughputBnbPerMin: 7, maxDrawdownPct: 20, buyN: 1, sellN: 79, totalBuyBnb: 0.001, totalSellBnb: 6.2, nearTail10SellWallets: 10, nearTail10BuyN: 1, nearTail10BuyBnb: 0.001, nearSegBuyBnb: 0.001, nearSegSellBnb: 6, nearSegBuyMedianBnb: 0.001, nearSegBnbPerMin: 6, nearTail10BnbPerMin: 6, nearPre20BnbPerMin: 6, nearTail5BuyN: 0, nearTail5BuyBnb: 0, nearPre10GapSec: 1, nearPre10Wallets: 30 })]);
        al('c4_whole_window_ultra', [AD({ nearSegTickN: null, spanSec: 120, tickCount: 344, ticksPerMin: 172, maxGapSec: 2, idlePct: 0, buyMedianBnb: 0.1, throughputBnbPerMin: 20, nearTail10SellWallets: null, nearTail10BuyN: null, nearTail10BuyBnb: null, nearTail10BnbPerMin: null, nearPre20BnbPerMin: null, nearTail5BuyN: null, nearTail5BuyBnb: null, nearSegBnbPerMin: null, nearSegBuyBnb: null, nearSegSellBnb: null, nearSegBuyMedianBnb: null, nearPre10GapSec: null, nearPre10Wallets: null, actWeightedThroughputBnbPerMin: 18 })]);
        al('d1_color_denied_idle_major', [AD({ spanSec: 79, tickCount: 8, ticksPerMin: 6, maxGapSec: 74, idlePct: 93.7, buyMedianBnb: 0.02, throughputBnbPerMin: 2.4, maxDrawdownPct: 25, buyN: 3, sellN: 5, totalBuyBnb: 0.1, totalSellBnb: 1, nearSegBnbPerMin: 2.4, nearSegBuyBnb: 0.08, nearSegSellBnb: 0.98, nearSegBuyMedianBnb: 0.02, nearTail10BnbPerMin: 7.1, nearPre20BnbPerMin: 0, nearTail5BuyN: 1, nearTail5BuyBnb: 0.0867, nearTail10SellWallets: 2, nearTail10BuyN: 1, nearTail10BuyBnb: 0.0867, nearPre10GapSec: 74, nearPre10Wallets: 1 })]);
        al('d1_color_denied_near_dead', [AD({ spanSec: 79, tickCount: 8, ticksPerMin: 6, maxGapSec: 74, idlePct: 0, buyMedianBnb: 0.02, throughputBnbPerMin: 2.4, maxDrawdownPct: 25, buyN: 3, sellN: 5, totalBuyBnb: 0.1, totalSellBnb: 1, nearSegBnbPerMin: 2.4, nearSegBuyBnb: 0.08, nearSegSellBnb: 0.98, nearSegBuyMedianBnb: 0.02, nearTail10BnbPerMin: 7.1, nearPre20BnbPerMin: 0, nearTail5BuyN: 1, nearTail5BuyBnb: 0.0867, nearTail10SellWallets: 2, nearTail10BuyN: 1, nearTail10BuyBnb: 0.0867, nearPre10GapSec: 74, nearPre10Wallets: 1 })]);
        al('d2_bg_denied', [AD({ spanSec: 120, tickCount: 9, ticksPerMin: 4.5, maxGapSec: 24, idlePct: 40, buyMedianBnb: 0.05, throughputBnbPerMin: 1.3, maxDrawdownPct: 15, buyN: 5, sellN: 4, totalBuyBnb: 1.2, totalSellBnb: 1.1, nearSegBnbPerMin: 2.2, nearSegBuyBnb: 0.7, nearSegSellBnb: 0.6, nearSegBuyMedianBnb: 0.05, nearTail10BnbPerMin: 4.1, nearPre20BnbPerMin: 0, nearTail5BuyN: 5, nearTail5BuyBnb: 0.34, nearTail10SellWallets: 1, nearTail10BuyN: 5, nearTail10BuyBnb: 0.34, nearPre10GapSec: 24, nearPre10Wallets: 1, actWeightedThroughputBnbPerMin: 1.39 })]);
        al('d3_buy_pause_not_dump', [AD({ spanSec: 120, tickCount: 40, ticksPerMin: 20, idlePct: 0, maxGapSec: 6, buyMedianBnb: 0.1, throughputBnbPerMin: 5, maxDrawdownPct: 8, buyN: 20, sellN: 20, totalBuyBnb: 2.5, totalSellBnb: 2.3, nearSegTickN: 20, nearSegBuyN: 8, nearSegSellN: 7, nearSegBnbPerMin: 4, nearSegBuyBnb: 1.3, nearSegSellBnb: 0.9, nearSegBuyMedianBnb: 0.1, nearTail10BnbPerMin: 4, nearPre20BnbPerMin: 4.2, nearTail5BuyN: 0, nearTail5BuyBnb: 0, nearTail10SellWallets: 5, nearTail10BuyN: 0, nearTail10BuyBnb: 0, nearPre10GapSec: 2, nearPre10Wallets: 8 })]);
        al('e1_early_window', [AD({ spanSec: 28, tickCount: 19, ticksPerMin: 40.7, idlePct: 0, maxGapSec: 7, buyMedianBnb: 0.08, throughputBnbPerMin: 4, maxDrawdownPct: 0, buyN: 18, sellN: 1, totalBuyBnb: 27, totalSellBnb: 1, nearSegTickN: null, nearTail10SellWallets: 1, nearTail10BuyN: 12, nearTail10BuyBnb: 1.5, nearTail10BnbPerMin: 4, nearPre20BnbPerMin: 4, nearTail5BuyN: 5, nearTail5BuyBnb: 0.7, nearPre10GapSec: null, nearPre10Wallets: null })]);
        al('e2_burst_raised', [AD({ spanSec: 270, tickCount: 43, ticksPerMin: 9.5, throughputBnbPerMin: 0.43, buyMedianBnb: 0.025, maxGapSec: 47, idlePct: 27, nearSegTickN: 2, nearSegBuyMedianBnb: 0.009, nearSegBnbPerMin: 0.4, nearSegBuyBnb: 0.01, nearSegSellBnb: 0.02, nearTail10BnbPerMin: 0.4, nearPre20BnbPerMin: 0.5, nearTail5BuyN: 0, nearTail5BuyBnb: 0, nearTail10SellWallets: 1, nearTail10BuyN: 0, nearTail10BuyBnb: 0 }), { sbwBurst: true }]);
        al('e2_burst_raised_false_bool', [AD({ spanSec: 270, tickCount: 43, ticksPerMin: 9.5, throughputBnbPerMin: 0.43, buyMedianBnb: 0.025, maxGapSec: 47, idlePct: 27, nearSegTickN: 2, nearSegBuyMedianBnb: 0.009, nearSegBnbPerMin: 0.4, nearSegBuyBnb: 0.01, nearSegSellBnb: 0.02, nearTail10BnbPerMin: 0.4, nearPre20BnbPerMin: 0.5, nearTail5BuyN: 0, nearTail5BuyBnb: 0, nearTail10SellWallets: 1, nearTail10BuyN: 0, nearTail10BuyBnb: 0 }), { sbwBurst: 'true' }]);
        al('e3_burst_high_unchanged', [AD({ spanSec: 120, tickCount: 60, ticksPerMin: 30, buyMedianBnb: 0.1, throughputBnbPerMin: 6, maxDrawdownPct: 10, buyN: 35, sellN: 25, totalBuyBnb: 3, totalSellBnb: 2.5, nearSegBnbPerMin: 5, nearSegBuyBnb: 2.2, nearSegSellBnb: 1.5, nearSegBuyMedianBnb: 0.1, nearTail10BnbPerMin: 5.3, nearPre20BnbPerMin: 6.1, nearTail5BuyN: 6, nearTail5BuyBnb: 0.6, nearTail10SellWallets: 3, nearTail10BuyN: 4, nearTail10BuyBnb: 0.5, nearPre10GapSec: 1, nearPre10Wallets: 6, actWeightedThroughputBnbPerMin: 4.5 }), { sbwBurst: true }]);
        al('e4_time_structure', [AD({ spanSec: 120, tickCount: 60, ticksPerMin: 30, buyMedianBnb: 0.1, throughputBnbPerMin: 3, maxDrawdownPct: 10, buyN: 35, sellN: 25, totalBuyBnb: 3, totalSellBnb: 2.5, nearSegBnbPerMin: 2.2, nearSegBuyBnb: 0.9, nearSegSellBnb: 0.5, nearSegBuyMedianBnb: 0.1, nearTail10BnbPerMin: 2.1, nearPre20BnbPerMin: 2.0, nearTail5BuyN: 3, nearTail5BuyBnb: 0.3, nearTail10SellWallets: 2, nearTail10BuyN: 3, nearTail10BuyBnb: 0.3, nearPre10GapSec: 1, nearPre10Wallets: 6, actWeightedThroughputBnbPerMin: 1.02 })]);
        al('e5_time_structure_burst_skip', [AD({ spanSec: 120, tickCount: 60, ticksPerMin: 30, buyMedianBnb: 0.1, throughputBnbPerMin: 3, maxDrawdownPct: 10, buyN: 35, sellN: 25, totalBuyBnb: 3, totalSellBnb: 2.5, nearSegBnbPerMin: 2.2, nearSegBuyBnb: 0.9, nearSegSellBnb: 0.5, nearSegBuyMedianBnb: 0.1, nearTail10BnbPerMin: 2.1, nearPre20BnbPerMin: 2.0, nearTail5BuyN: 3, nearTail5BuyBnb: 0.3, nearTail10SellWallets: 2, nearTail10BuyN: 3, nearTail10BuyBnb: 0.3, nearPre10GapSec: 1, nearPre10Wallets: 6, actWeightedThroughputBnbPerMin: 1.02 }), { sbwBurst: true }]);
        al('f1_tail_anchors_null', [AD({ nearTail10SellWallets: null, nearTail10BuyN: null, nearTail10BuyBnb: null, nearTail10BnbPerMin: null, nearPre20BnbPerMin: null, nearTail5BuyN: null, nearTail5BuyBnb: null, nearSegBnbPerMin: 3, nearSegBuyBnb: 0.8, nearSegSellBnb: 0.5, nearSegBuyMedianBnb: 0.08, nearTail5TickN: null, nearPre10GapSec: null, nearPre10Wallets: null, actWeightedThroughputBnbPerMin: 2.5 })]);
        al('f2_bg_keys_null', [AD({ nearPre10GapSec: null, nearPre10Wallets: null, nearSegBnbPerMin: 5, nearSegBuyBnb: 2.2, nearSegSellBnb: 1.5, nearSegBuyMedianBnb: 0.1, nearTail10BnbPerMin: 5.3, nearPre20BnbPerMin: 6.1, nearTail5BuyN: 6, nearTail5BuyBnb: 0.6, nearTail10SellWallets: 3, nearTail10BuyN: 4, nearTail10BuyBnb: 0.5, actWeightedThroughputBnbPerMin: 5 })]);
        al('near_two_way', [AD({ spanSec: 120, tickCount: 40, ticksPerMin: 30, idlePct: 0, maxGapSec: 5, buyMedianBnb: 0.1, throughputBnbPerMin: 5, maxDrawdownPct: 10, buyN: 20, sellN: 20, totalBuyBnb: 2, totalSellBnb: 2, nearSegTickN: 12, nearSegBuyN: 3, nearSegSellN: 3, nearSegBnbPerMin: 2, nearSegBuyBnb: 1, nearSegSellBnb: 0.8, nearSegBuyMedianBnb: 0.1, nearTail10BnbPerMin: 2, nearPre20BnbPerMin: 0, nearTail5TickN: 1, nearTail5BuyN: 0, nearTail5BuyBnb: 0, nearTail10SellWallets: 2, nearTail10BuyN: 1, nearTail10BuyBnb: 0.01, nearPre10GapSec: 1, nearPre10Wallets: 5, actWeightedThroughputBnbPerMin: 2 })]);
        al('whole_window_high', [AD({ nearSegTickN: null, spanSec: 120, tickCount: 160, ticksPerMin: 80, idlePct: 0, maxGapSec: 2, buyMedianBnb: 0.1, throughputBnbPerMin: 10, maxDrawdownPct: 10, buyN: 80, sellN: 80, totalBuyBnb: 10, totalSellBnb: 10, nearTail10BnbPerMin: null, nearPre20BnbPerMin: null, nearTail5BuyN: null, nearTail5BuyBnb: null, nearSegBnbPerMin: null, actWeightedThroughputBnbPerMin: 10 })]);
        al('sparse_dust_override', [AD({ spanSec: 120, tickCount: 40, ticksPerMin: 10, idlePct: 0, maxGapSec: 5, buyMedianBnb: 0.1, throughputBnbPerMin: 5, maxDrawdownPct: 10, buyN: 35, sellN: 25, totalBuyBnb: 3, totalSellBnb: 2.5, avgTradeBnb: 0.01, nearSegBnbPerMin: 5, nearSegBuyBnb: 2.2, nearSegSellBnb: 1.5, nearSegBuyMedianBnb: 0.1, nearTail10BnbPerMin: 5.3, nearPre20BnbPerMin: 6.1, nearTail5BuyN: 6, nearTail5BuyBnb: 0.6, nearTail10SellWallets: 3, nearTail10BuyN: 4, nearTail10BuyBnb: 0.5, nearPre10GapSec: 1, nearPre10Wallets: 6, actWeightedThroughputBnbPerMin: 4.5 })]);
        al('near_alive_idle70_exempt', [AD({ spanSec: 120, tickCount: 60, ticksPerMin: 30, idlePct: 70, maxGapSec: 8, buyMedianBnb: 0.1, throughputBnbPerMin: 6, maxDrawdownPct: 10, buyN: 35, sellN: 25, totalBuyBnb: 3, totalSellBnb: 2.5, nearSegBnbPerMin: 5, nearSegBuyBnb: 2.2, nearSegSellBnb: 1.5, nearSegBuyMedianBnb: 0.1, nearTail10BnbPerMin: 5.3, nearPre20BnbPerMin: 6.1, nearTail5BuyN: 6, nearTail5BuyBnb: 0.6, nearTail10SellWallets: 3, nearTail10BuyN: 4, nearTail10BuyBnb: 0.5, nearPre10GapSec: 1, nearPre10Wallets: 6, actWeightedThroughputBnbPerMin: 3.5 })]);
        al('near_alive_one_way_force_cap', [AD({ spanSec: 120, tickCount: 60, ticksPerMin: 30, idlePct: 0, maxGapSec: 8, buyMedianBnb: 0.1, throughputBnbPerMin: 6, maxDrawdownPct: 3, buyN: 55, sellN: 5, totalBuyBnb: 30, totalSellBnb: 5, nearSegBnbPerMin: 5, nearSegBuyBnb: 2.2, nearSegSellBnb: 1.5, nearSegBuyMedianBnb: 0.1, nearTail10BnbPerMin: 5.3, nearPre20BnbPerMin: 6.1, nearTail5BuyN: 6, nearTail5BuyBnb: 0.6, nearTail10SellWallets: 3, nearTail10BuyN: 4, nearTail10BuyBnb: 0.5, nearPre10GapSec: 1, nearPre10Wallets: 6, actWeightedThroughputBnbPerMin: 4.5 })]);
        al('lines_override_near_alive', [AD({ spanSec: 120, tickCount: 60, ticksPerMin: 30, buyMedianBnb: 0.1, throughputBnbPerMin: 6, maxDrawdownPct: 10, buyN: 35, sellN: 25, totalBuyBnb: 3, totalSellBnb: 2.5, nearSegBnbPerMin: 5, nearSegBuyBnb: 2.2, nearSegSellBnb: 1.5, nearSegBuyMedianBnb: 0.1, nearTail10BnbPerMin: 5.3, nearPre20BnbPerMin: 6.1, nearTail5BuyN: 6, nearTail5BuyBnb: 0.6, nearTail10SellWallets: 3, nearTail10BuyN: 4, nearTail10BuyBnb: 0.5, nearPre10GapSec: 1, nearPre10Wallets: 6, actWeightedThroughputBnbPerMin: 4.5 }), { lines: { NEAR_ALIVE_BPM_MIN: 10 } }]);
        al('lines_falsy_null', [AD({}), { lines: null }]);
        al('lines_truthy_partial', [AD({}), { lines: { TPM_HIGH: 1000 } }]);
        al('derived_null_throws', [null]);
        // act-stage 边界表
        const coldVals = [
            ['79_999999', 79.999999], ['80', 80], ['80_01', 80.01], ['0', 0], ['neg_zero', -0], ['neg1', -1], ['neg50', -50],
            ['tiny_pos', 1e-9], ['null_val', null], ['undefined_val', undefined], ['string_50', '50'], ['false_val', false],
            ['true_val', true], ['nan', NaN], ['inf', Infinity], ['neg_inf', -Infinity], ['empty_obj', {}], ['empty_str', ''],
        ];
        for (const [nm, v] of coldVals) {
            ops.push(mkCall(`actstage_${nm}`, 'as', 'isColdStage', [v]));
            ops.push(mkCall(`actstage_${nm}__noarg`, 'as', 'isColdStage', Array.isArray(v) ? [] : (v === undefined ? [] : [v])));
        }
        F.push(logical('fr_act_judge_rules', 'AF3 全量规则表：ACT_JUDGE_VERSION/LINES 28 键/ACT_STAGE 线；judgeStallBurstWave 全分支/锚缺席/opts.lines 覆盖/null 抛错；judgeActLevel 证据门/trace 26+3 键/17 arm/cap/force/burst/opts.lines/null 抛错；isColdStage 20+ 边界（含缺省参数）', '_test_act_judge A-G / _test_act_front_gate / spec §3.5.2 §3.5.3',
            ops));
    }

    // fr_answer_buy_point
    {
        const ops = [];
        const AB = (name, args) => ops.push(mkCall(`bp_answer_${name}`, 'fr', 'answerBuyPointQuestions', args));
        AB('no_args', []);
        AB('null', [null]);
        AB('empty_obj', [{}]);
        AB('crash_shape', [{ buyDerived: { chg5Pct: -4.6, chg10Pct: -4.6, chg30Pct: 9.7, currentVsAthPct: -24.4, nearMaxDn5Pct: -25.5, curVsMinGapPct: 10.9, recentDip5Pct: -10.6, activity: { nearTail10BuyN: 0, nearTail10SellBnb: 0.11 } } }]);
        const emptyAns = {};
        const obs = (name, answers, anchors) => ops.push(mkOp(`bp_mapper_${name}`, 'bp.buildObservation', { answers, anchors }));
        obs('empty_anchors_missing', emptyAns, {});
        obs('exact_0', emptyAns, { exactEqualBlockMaxWallets: 0 });
        obs('exact_3', emptyAns, { exactEqualBlockMaxWallets: 3 });
        obs('exact_7', emptyAns, { exactEqualBlockMaxWallets: 7 });
        obs('exact_8', emptyAns, { exactEqualBlockMaxWallets: 8 });
        obs('anchors_null', emptyAns, null);
        obs('anchors_extra_keys', emptyAns, { exactEqualBlockMaxWallets: 7, tokenAgeSec: 19, other: 'x' });
        const crashAns = FR.answerBuyPointQuestions({ buyDerived: { chg5Pct: -4.6, chg10Pct: -4.6, chg30Pct: 9.7, currentVsAthPct: -24.4, nearMaxDn5Pct: -25.5, curVsMinGapPct: 10.9, recentDip5Pct: -10.6, activity: { nearTail10BuyN: 0, nearTail10SellBnb: 0.11 } } }).answers;
        obs('crash_shape_answers', crashAns, { exactEqualBlockMaxWallets: 0 });
        obs('crash_shape_answers_8', crashAns, { exactEqualBlockMaxWallets: 8 });
        F.push(logical('fr_answer_buy_point', 'answerBuyPointQuestions 恒 {answers:{},model:factor@BPF3,usage:null}（空/crash 形状）；下游 buy-point-result-mapper：dimensions 五键 null、塞单门 8/7/缺锚', '_test_factor_responders D / _test_crash_form_gate C / spec §3.6',
            ops));
    }

    // fr_service_factor_paths
    {
        const ops = [];
        const LOW_D = { spanSec: 120, tickCount: 20, ticksPerMin: 9, idlePct: 30, maxGapSec: 45,
            buyMedianBnb: 0.02, throughputBnbPerMin: 0.5, maxDrawdownPct: 3, buyN: 12, sellN: 8,
            totalBuyBnb: 0.5, totalSellBnb: 0.2 };
        const HIGH_D = AD({ spanSec: 120, tickCount: 60, ticksPerMin: 30, buyMedianBnb: 0.1, throughputBnbPerMin: 6,
            maxDrawdownPct: 10, buyN: 35, sellN: 25, totalBuyBnb: 3, totalSellBnb: 2.5,
            nearSegBnbPerMin: 5, nearSegBuyBnb: 2.2, nearSegSellBnb: 1.5, nearSegBuyMedianBnb: 0.1,
            nearTail10BnbPerMin: 5.3, nearPre20BnbPerMin: 6.1, nearTail5BuyN: 6, nearTail5BuyBnb: 0.6,
            nearTail10SellWallets: 3, nearTail10BuyN: 4, nearTail10BuyBnb: 0.5,
            nearPre10GapSec: 1, nearPre10Wallets: 6, actWeightedThroughputBnbPerMin: 4.5 });
        const ULTRA_D = AD({ spanSec: 60, tickCount: 80, idlePct: 50, ticksPerMin: 80, buyMedianBnb: 0.05,
            throughputBnbPerMin: 7, maxDrawdownPct: 20, buyN: 1, sellN: 79, totalBuyBnb: 0.001, totalSellBnb: 6.2,
            nearTail10SellWallets: 71, nearTail10BuyN: 1, nearTail10BuyBnb: 0.001, nearSegBuyBnb: 0.001,
            nearSegSellBnb: 6, nearSegBuyMedianBnb: 0.001, nearSegBnbPerMin: 6, nearTail10BnbPerMin: 6,
            nearPre20BnbPerMin: 6, nearTail5BuyN: 0, nearTail5BuyBnb: 0, nearPre10GapSec: 1, nearPre10Wallets: 30 });
        const BURST_FIELDS = { burstLastGapSec: 60, burstExitWaveBuyBnb: 0.5, burstExitWaveWallets: 4,
            burstWaveNetBnb: 0.3, burstWaveWalletNetBnb: 0.2, burstWaveWalletAvgBnb: 0.07, burstSecSinceWaveEnd: 10 };
        const STALL_FIELDS = { burstLastGapSec: 60, stallRestartExitSide: 'BUY', stallRestartExitBnb: 0.05,
            stallRestartExitToAnchorSec: 1, stallRestartWaveRows: 1, stallRestartEarlyWallets: 12,
            stallRestartVolPreBnb: 1, stallRestartHolders: 6, stallRestartBuyers: 10,
            stallRestartRetention: 0.6, athVsLaunchPct: 50 };
        const prebuilt = (derived, pull = {}) => ({
            ok: true, token: '0xtok', snapshot: { cheatDerived: derived },
            pull: { anchorTickCount: 12, capped: false, ...pull }, meta: {},
        });
        const AF_PRE = (name, input) => ops.push(mkOp(`svc_af_prebuilt_${name}`, 'svc.cheatActFrontPrebuilt', input));
        AF_PRE('low_reject', { config: { enabled: true, settleDelayMs: 0 }, prebuilt: prebuilt(LOW_D), tokenAddress: '0xtok' });
        AF_PRE('high_skip', { config: { enabled: true, settleDelayMs: 0 }, prebuilt: prebuilt(HIGH_D), tokenAddress: '0xtok' });
        AF_PRE('ultra_reject', { config: { enabled: true, settleDelayMs: 0 }, prebuilt: prebuilt(ULTRA_D), tokenAddress: '0xtok' });
        AF_PRE('burst_exempt', { config: { enabled: true, settleDelayMs: 0 }, prebuilt: prebuilt({ ...ULTRA_D, ...BURST_FIELDS }), tokenAddress: '0xtok' });
        AF_PRE('restart_exempt', { config: { enabled: true, settleDelayMs: 0 }, prebuilt: prebuilt({ ...LOW_D, ...STALL_FIELDS }), tokenAddress: '0xtok' });
        AF_PRE('cold_stage_mid_full', { config: { enabled: true, settleDelayMs: 0, gate: { actStageColdExempt: true } }, prebuilt: prebuilt({ ...LOW_D, athVsLaunchPct: 50 }), tokenAddress: '0xtok' });
        AF_PRE('cold_stage_ath80_reject', { config: { enabled: true, settleDelayMs: 0, gate: { actStageColdExempt: true } }, prebuilt: prebuilt({ ...LOW_D, athVsLaunchPct: 80 }), tokenAddress: '0xtok' });
        AF_PRE('cold_stage_missing_ath_reject', { config: { enabled: true, settleDelayMs: 0, gate: { actStageColdExempt: true } }, prebuilt: prebuilt(LOW_D), tokenAddress: '0xtok' });
        AF_PRE('stage_cold_disabled_no_keys', { config: { enabled: true, settleDelayMs: 0 }, prebuilt: prebuilt({ ...LOW_D, athVsLaunchPct: 50 }), tokenAddress: '0xtok' });
        AF_PRE('insufficient_ticks', { config: { enabled: true, settleDelayMs: 0, minTicks: 6 }, prebuilt: prebuilt(LOW_D, { anchorTickCount: 2 }), tokenAddress: '0xtok' });
        AF_PRE('no_cheat_derived', { config: { enabled: true, settleDelayMs: 0 }, prebuilt: { ok: true, token: '0xtok', snapshot: {}, pull: { anchorTickCount: 12, capped: false }, meta: {} }, tokenAddress: '0xtok' });
        AF_PRE('method_null_prebuilt', { config: { enabled: true, settleDelayMs: 0 }, call: 'method', methodArgs: [null], prebuilt: null, tokenAddress: '0xtok' });
        AF_PRE('judge_throws', { config: { enabled: true, settleDelayMs: 0 }, prebuilt: prebuilt(LOW_D), tokenAddress: '0xtok', depsSpec: { actFrontFactorJudgeThrow: true, throwMessage: 'boom' } });
        AF_PRE('disabled', { config: { enabled: false }, prebuilt: prebuilt(LOW_D), tokenAddress: '0xtok' });
        AF_PRE('invalid_token', { config: { enabled: true, settleDelayMs: 0 }, prebuilt: prebuilt(LOW_D), tokenAddress: '' });

        const AF_CH = (name, input) => ops.push(mkOp(`svc_af_chain_${name}`, 'svc.cheatActFrontChain', input));
        AF_CH('normal_high_skip', { config: { enabled: true, settleDelayMs: 0, minTicks: 6 }, tokenAddress: '0xtok', tokenMeta: SVC_META, depsSpec: { pullMode: 'rows', rows: normalTicks } });
        AF_CH('sparse_reject_low', { config: { enabled: true, settleDelayMs: 0, minTicks: 6 }, tokenAddress: '0xtok', tokenMeta: SVC_META, depsSpec: { pullMode: 'rows', rows: sparseTicks } });
        AF_CH('insufficient_ticks_min20', { config: { enabled: true, settleDelayMs: 0, minTicks: 20 }, tokenAddress: '0xtok', tokenMeta: SVC_META, depsSpec: { pullMode: 'rows', rows: normalTicks } });
        AF_CH('cooldown', { config: { enabled: true, settleDelayMs: 0, minTicks: 6 }, tokenAddress: '0xtok', tokenMeta: SVC_META, depsSpec: { pullMode: 'rows', rows: normalTicks, failUntil: H.FIXED_NOW + 1000 } });
        AF_CH('pull_throws', { config: { enabled: true, settleDelayMs: 0, minTicks: 6 }, tokenAddress: '0xtok', tokenMeta: SVC_META, depsSpec: { pullMode: 'throw', throwMessage: 'boom' } });
        AF_CH('disabled', { config: { enabled: false, settleDelayMs: 0 }, tokenAddress: '0xtok', tokenMeta: SVC_META, depsSpec: { pullMode: 'rows', rows: normalTicks } });
        AF_CH('invalid_token', { config: { enabled: true, settleDelayMs: 0 }, tokenAddress: '', tokenMeta: SVC_META, depsSpec: { pullMode: 'rows', rows: normalTicks } });

        const CG = (name, input) => ops.push(mkOp(`svc_cheat_gate_${name}`, 'svc.cheatGateBuyPoint', input));
        const call1 = (o = {}) => ({ tokenAddress: '0xtok', tokenMeta: SVC_META, context: {}, opts: o });
        CG('healthy_two_calls', { config: { enabled: true }, calls: [call1(), call1()], depsSpec: {} });
        CG('healthy_opts_ignored', { config: { enabled: true, gate: { alwaysRecheck: true } }, calls: [call1({ ruleset: 'g23NoE', awaitMs: 1, forceRecheck: true, recheckUnhealthy: false, anchorMs: 1 })], depsSpec: {} });
        CG('cheat_judge_stateless', { config: { enabled: true }, calls: [call1(), call1()], depsSpec: { factorJudgeResult: { status: 'analyzed', grade: 'cheat', reasons: [{ level: 'cheat', code: 'A_strong:equal_amount_split' }], levels: { equalAmountSplit: 3 }, buckets: { activityLevel: 'mid' }, anchors: {} } } });
        CG('unhealthy_judge_stateless', { config: { enabled: true }, calls: [call1(), call1()], depsSpec: { factorJudgeResult: { status: 'analyzed', grade: 'unhealthy', reasons: [{ level: 'unhealthy', code: 'E_low_activity' }], levels: {}, buckets: { activityLevel: 'low' }, anchors: {} } } });
        CG('judge_throws', { config: { enabled: true }, calls: [call1()], depsSpec: { factorJudge: 'throw', throwMessage: 'boom' } });
        CG('disabled', { config: { enabled: false }, calls: [call1()], depsSpec: {} });
        CG('invalid_token', { config: { enabled: true }, calls: [{ tokenAddress: '', tokenMeta: SVC_META, context: {}, opts: {} }], depsSpec: {} });
        CG('numeric_token_coerced', { config: { enabled: true }, calls: [{ tokenAddress: 123, tokenMeta: {}, context: {}, opts: {} }], depsSpec: {} });

        const BPRE = (name, input) => ops.push(mkOp(`svc_bp_prepare_${name}`, 'svc.bpPrepareGateLayer', input));
        BPRE('invalid_token', { config: { settleDelayMs: 0 }, tokenAddress: '', tokenMeta: SVC_META, optsSpec: { mode: 'rows', rows: normalTicks } });
        BPRE('pullTicks_absent', { config: { settleDelayMs: 0 }, tokenAddress: '0xtok', tokenMeta: SVC_META, optsSpec: { mode: 'absent' } });
        BPRE('ring_miss_null', { config: { settleDelayMs: 0 }, tokenAddress: '0xtok', tokenMeta: SVC_META, optsSpec: { mode: 'null' } });
        BPRE('ring_miss_empty_rows', { config: { settleDelayMs: 0 }, tokenAddress: '0xtok', tokenMeta: SVC_META, optsSpec: { mode: 'rows', rows: [] } });
        BPRE('ring_partial', { config: { settleDelayMs: 0 }, tokenAddress: '0xtok', tokenMeta: SVC_META, optsSpec: { mode: 'partial', rows: normalTicks } });
        BPRE('insufficient_ticks', { config: { settleDelayMs: 0, minTicks: 6 }, tokenAddress: '0xtok', tokenMeta: SVC_META, optsSpec: { mode: 'few', rows: thinTicks, fewCount: 3 } });
        BPRE('ok_normal', { config: { settleDelayMs: 0, minTicks: 6 }, tokenAddress: '0xtok', tokenMeta: SVC_META, optsSpec: { mode: 'rows', rows: normalTicks } });
        BPRE('ok_stuffing', { config: { settleDelayMs: 0, minTicks: 6 }, tokenAddress: '0xtok', tokenMeta: SVC_META, optsSpec: { mode: 'rows', rows: stuffingTicks, capped: true } });

        const BPE = (name, input) => ops.push(mkOp(`svc_bp_eval_${name}`, 'svc.bpEvaluateFactorBp', input));
        BPE('stuffing_only_normal', { config: { settleDelayMs: 0 }, tokenAddress: '0xtok', tokenMeta: SVC_META, rows: normalTicks, opts: { stuffingOnly: true } });
        BPE('stuffing_only_hit', { config: { settleDelayMs: 0 }, tokenAddress: '0xtok', tokenMeta: SVC_META, rows: stuffingTicks, opts: { stuffingOnly: true, writeRow: true } });
        BPE('full_normal_writeRow_false', { config: { settleDelayMs: 0 }, tokenAddress: '0xtok', tokenMeta: SVC_META, rows: normalTicks, opts: { writeRow: false } });
        BPE('full_stuffing_writeRow_false', { config: { settleDelayMs: 0 }, tokenAddress: '0xtok', tokenMeta: SVC_META, rows: stuffingTicks, opts: { writeRow: false } });
        BPE('full_normal_writeRow_true_persist', { config: { settleDelayMs: 0, persist: true }, tokenAddress: '0xtok', tokenMeta: SVC_META, context: { signalId: 'sig-1', experimentId: 'exp-1' }, rows: normalTicks, opts: { writeRow: true } });
        BPE('full_normal_writeRow_true_no_persist', { config: { settleDelayMs: 0, persist: false }, tokenAddress: '0xtok', tokenMeta: SVC_META, rows: normalTicks, opts: { writeRow: true } });
        BPE('full_normal_writeRow_true_persist_hit', { config: { settleDelayMs: 0, persist: true }, tokenAddress: '0xtok', tokenMeta: SVC_META, context: { signalId: 'sig-2', experimentId: 'exp-2' }, rows: stuffingTicks, opts: { writeRow: true } });
        BPE('stuffing_only_hit_writeRow_no_persist', { config: { settleDelayMs: 0, persist: false }, tokenAddress: '0xtok', tokenMeta: SVC_META, rows: stuffingTicks, opts: { stuffingOnly: true, writeRow: true } });
        ops.push(mkOp('svc_bp_factor_mode_default', 'svc.bpFactorModeDefault', {}));
        ops.push(mkOp('svc_cheat_factor_mode_default', 'svc.cheatFactorModeDefault', {}));

        F.push(logical('fr_service_factor_paths', 'CheatCheckService factorMode：gateBuyPoint healthy/cheat/unhealthy/异常/disabled/invalid/数字 token 强转（零进程态）；evaluateActFront prebuilt 全路由（low/high/ultra/burst/restart/coldStage/insufficient/no_derived/method null 抛错/judge 抛错/stageCold 键）与 chain（正常/稀疏/不足/cooldown/pull 抛错/disabled/invalid）；BuyPointCheckService prepareGateLayer 短路 + evaluateFactorBp stuffingOnly/full/writeRow/persist 隔离', '_test_factor_responders F1-F11 / _test_gate_layer B / spec §3.5.4 §7 §10.5',
            ops, '服务层 op 注入假 dbClient（零网络）、假 logger、固定 now；不触网不落库。CheatCheckService/BP 服务因子路径零 DB；prepareGateLayer 断言 dbTables=[]。'));
    }

    return finalizeFile({
        file: 'responders.json',
        module: 'richer-analysis::factor_responders',
        jsModule: ['src/market-analysis/factor-responders.js', 'src/market-analysis/act-judge.js', 'src/market-analysis/act-stage.js', 'src/market-analysis/CheatCheckService.js', 'src/market-analysis/BuyPointCheckService.js', 'src/market-analysis/buy-point-result-mapper.js'],
        description: 'CF1/AF3/BPF3 因子应答器 10 导出 + AF3 活跃度判档全量规则表 + actFrontRoute 64 组合 + act-stage + 下游 BP mapper + 服务因子模式路径（零 DB 零网络，固定时钟）',
        fixtures: F,
    });
}

// ══════════════════════════════════════════════════════════════════════
// 7. gate_layer.json
// ══════════════════════════════════════════════════════════════════════
const GL_PREP_OK = { ok: true, token: '0xtok', snapshot: {}, pull: { anchorTickCount: 12, capped: false }, meta: {} };
const GL_PREP_FEW = { ok: false, status: 'insufficient_ticks', anchorTickCount: 3 };
const GL_PREP_PARTIAL = { ok: false, status: 'insufficient_history', reason: 'ring_partial', anchorTickCount: 12 };
const GL_PREP_ERR = { ok: false, status: 'error', reason: 'boom' };
const GL_AF = {
    reject_low: { status: 'assessed', act: 'low', sbw: 'none', wash: null, path: 'reject_low', version: 'AF3', model: 'factor@AF3', arm: 'near_dead', trace: { idlePct: 72 } },
    reject_ultra: { status: 'assessed', act: 'ultra', sbw: 'none', wash: null, path: 'reject_ultra', version: 'AF3', model: 'factor@AF3', arm: 'whole_window_ultra', trace: { idlePct: 0 } },
    reject_wash: { status: 'assessed', act: 'high', sbw: 'none', wash: 'strong', path: 'reject_wash', version: 'AF3', model: 'factor@AF3', arm: 'near_alive', trace: { idlePct: 0 } },
    burst_exempt: { status: 'assessed', act: 'low', sbw: 'burst', wash: null, path: 'burst_exempt', version: 'AF3', model: 'factor@AF3', arm: 'whole_window', trace: { idlePct: 10 } },
    restart_exempt: { status: 'assessed', act: 'low', sbw: 'none', wash: null, path: 'restart_exempt', version: 'AF3', model: 'factor@AF3', arm: 'whole_window', trace: { idlePct: 10 } },
    high_skip: { status: 'assessed', act: 'high', sbw: 'none', wash: null, path: 'high_skip', version: 'AF3', model: 'factor@AF3', arm: 'near_alive', trace: { idlePct: 0 } },
    high_skip_burst: { status: 'assessed', act: 'high', sbw: 'burst', wash: null, path: 'high_skip', version: 'AF3', model: 'factor@AF3', arm: 'near_alive', trace: { idlePct: 0 } },
    mid_full: { status: 'assessed', act: 'mid', sbw: 'none', wash: null, path: 'mid_full', version: 'AF3', model: 'factor@AF3', arm: 'near_alive', trace: { idlePct: 12 } },
    fail_open: { status: 'assessed', act: null, sbw: null, wash: null, path: 'fail_open', version: 'AF3', model: 'factor@AF3', arm: null, trace: null },
    insufficient: { status: 'insufficient_ticks', anchorTickCount: 3 },
    fail: { status: 'fail', reason: 'cooldown' },
    error: { status: 'error', reason: 'x' },
};
const GL_CHEAT = {
    healthy: { status: 'analyzed', grade: 'healthy', reasons: [], levels: { stallBurstWave: null }, model: 'factor@CF1' },
    healthyBurst: { status: 'analyzed', grade: 'healthy', reasons: [], levels: { stallBurstWave: 1 }, model: 'factor@CF1' },
    unhealthy: { status: 'analyzed', grade: 'unhealthy', reasons: [{ code: 'E_act_low' }], levels: { stallBurstWave: null }, model: 'factor@CF1' },
    cheat: { status: 'analyzed', grade: 'cheat', reasons: [{ code: 'A_coordinated' }], levels: { stallBurstWave: null }, model: 'factor@CF1' },
    fail: { status: 'fail', reason: 'factor_error' },
};
const GL_BP = {
    good: { status: 'assessed', assessment: { bucket: 'good', prob: null, rule: 'gates_passed' }, anchors: { exactEqualBlockMaxWallets: 2 } },
    neutral: { status: 'assessed', assessment: { bucket: 'neutral', prob: null, rule: 'gates_passed' }, anchors: { exactEqualBlockMaxWallets: 2 } },
    poorStuffing: { status: 'assessed', assessment: { bucket: 'poor', prob: null, rule: 'stuffing_gate' }, anchors: { exactEqualBlockMaxWallets: 9 } },
    poorOther: { status: 'assessed', assessment: { bucket: 'poor', prob: null, rule: 'entry_gate' }, anchors: {} },
    insufficient: { status: 'insufficient_ticks', anchorTickCount: 3 },
    fail: { status: 'fail', reason: 'chain_error' },
    error: { status: 'error', reason: 'x' },
    soClear: { status: 'assessed', assessment: { bucket: 'neutral', prob: null, rule: 'policy_stuffing_only' }, policy: 'stuffingOnly', stuffingEqWallets: 2 },
    soHit: { status: 'assessed', assessment: { bucket: 'poor', prob: null, rule: 'stuffing_gate' }, policy: 'stuffingOnly', stuffingEqWallets: 9 },
};

async function buildGateLayerFile() {
    const F = [];
    // gl_policy_resolution
    {
        const policies = [
            ...PTR.POINT_TYPES.map((t) => ({ id: t.id, active: t.active, policy: t.policy })),
            { id: 'custom:空', active: null, policy: {} },
            { id: 'custom:FP直通', active: null, policy: { factorCheckArms: 'skip' } },
            { id: 'custom:FP作弊类', active: null, policy: { factorCheckArms: 'cheatOnly' } },
            { id: 'custom:AF直通', active: null, policy: { actFront: 'pass' } },
            { id: 'custom:作弊门跳过', active: null, policy: { cheatCheck: 'skip' } },
            { id: 'custom:BP直通', active: null, policy: { buyPoint: 'skip' } },
            { id: 'custom:全直通', active: null, policy: { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'skip' } },
            { id: 'custom:FP直通+BP全门', active: null, policy: { factorCheckArms: 'skip', actFront: 'pass', buyPoint: 'stuffingOnly' } },
            { id: 'custom:tpa active', active: null, policy: { tpaCheck: 'active' } },
        ];
        F.push(logical('gl_policy_resolution', '29 注册表 policy + 9 自定义（含 tpa active）→ resolveGateActivation / gateUsage / engineFpOpts / gateActivated 激活门表', '_test_gate_layer C / _test_fp_arm_prune F2 / spec §4.2 §4.3 §10.6',
            [mkOp('gl_policy_resolution_table', 'policy.table', { policies })]));
    }

    // gl_decide_matrix
    {
        const policies = [
            ...PTR.POINT_TYPES.map((t) => ({ name: `注册表:${t.id}`, policy: t.policy })),
            { name: '空', policy: {} },
            { name: 'FP直通', policy: { factorCheckArms: 'skip' } },
            { name: 'FP作弊类', policy: { factorCheckArms: 'cheatOnly' } },
            { name: 'AF直通', policy: { actFront: 'pass' } },
            { name: '作弊门跳过', policy: { cheatCheck: 'skip' } },
            { name: 'BP直通', policy: { buyPoint: 'skip' } },
            { name: '全直通', policy: { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'skip' } },
            { name: 'FP直通+BP全门', policy: { factorCheckArms: 'skip', actFront: 'pass', buyPoint: 'stuffingOnly' } },
        ];
        const matrixSpec = {
            preps: H.matrixPrepStates(),
            policies: policies.map((p) => p.name),
            fpStates: Object.keys({ pass: 1, rejectThin: 1, rejectWash: 1, error: 1 }),
            afStates: Object.keys(H.matrixAfStates(true)),
            cheatStates: Object.keys(H.matrixCheatStates()),
            bpStates: Object.keys(H.matrixBpStates(true)),
            fpOptsRule: 'matrixFpOptsOf：factorCheckArms=cheatOnly→armClass; factorCheckArmExempt→armExempt; factorCheckArmActivate→armAllow（不论 skip；与引擎非 skip armAdd 不同）；无 pruneInactiveArms 传参（测试 C 段口径）',
            projectionSchema: 'tuples 每项 [prepIdx, policyIdx, fpIdx, afIdx, cheatIdx, bpIdx, pass(0/1), primaryCodeIdx|null, reasonIdx|null, faProjection|null|[blocked,reason], writeBpRow(0/1), t189SbwBurst(0/1), skipCheat(0/1), sectionStatusIdx, sectionsDigest]；索引进 dictionaries 与对应数组；sectionsDigest=sha256(canonicalJson(codec.encode(decideGateLayer(...).sections)))',
            combinationFormula: '5 prep × 37 policy × (ok: 4 fp × 12 af × 5 cheat × 9 bp + 4 non-ok prep: 1×1×5×1) = 37 × (2160 + 20) = 80,660',
            fpStateProjectionNote: 'fp states 按 JS FP evaluate 真实结果预计算；仅保留 gates.activated===true 行（decideGateLayer 仅消费 activated 行；录制器校验 compact 与完整 fp 状态 80,660 组 sectionsDigestAll 逐位相同）',
            perPrepPolicy: 'prep 枚举顺序 ok/few/partial/err/absent；policy 顺序 29 POINT_TYPES + 8 自定义；fp→af→cheat→bp 顺序按矩阵枚举',
        };
        const builtFp = H.buildMatrixFpStatesByPolicy();
        assert.deepStrictEqual(builtFp.policies.map((p) => p.name), policies.map((p) => p.name));
        const matrixInput = {
            preps: H.matrixPrepStates(),
            policies: policies.map((p) => ({ name: p.name, policy: p.policy })),
            fpStatesByPolicy: builtFp.policies.map((_, pi) => builtFp.fpStatesByPolicy[pi].compact),
            afStates: H.matrixAfStates(true),
            cheatStates: H.matrixCheatStates(),
            bpStates: H.matrixBpStates(true),
        };
        F.push(logical('gl_decide_matrix', '5 取数态 × 37 policy 穷举决策矩阵：80,660 组投影（pass/primary/reason/FA 投影/落行旗标/burst 资格/让位/五段 status/sectionsDigest）+ sectionsDigestAll；输入自包含（preps/policies/afStates/cheatStates/bpStates + 按 policy 预计算的 compact fp states：activated===true 门行）', '_test_gate_layer C1 穷举对拍 80,660 组 / spec §4.6 §4.8 §10.6',
            [mkOp('gl_decide_matrix_80660', 'gl.decideMatrixBatch', { matrixSpec: matrixInput })], matrixSpec));
    }

    // gl_decide_matrix_samples + shapes
    {
        const ops = [];
        const clean = cleanSnap();
        const fpClean = (extra = {}) => ({ status: 'assessed', ...FP.evaluateFactorPreBuy(clean, { pruneInactiveArms: true, trendFactors: {}, ...extra }) });
        const fpFamThin = () => {
            const s = snapFamThin();
            return { status: 'assessed', ...FP.evaluateFactorPreBuy(s, { pruneInactiveArms: true, trendFactors: {} }) };
        };
        const defaultAct = GL.resolveGateActivation({});
        const steadyAct = GL.resolveGateActivation(PTR.POINT_TYPES.find((t) => t.id === 'steady_trend_climb').policy);
        const steadyPolicy = PTR.POINT_TYPES.find((t) => t.id === 'steady_trend_climb').policy;
        const steadyFp = () => {
            const s = cleanSnap();
            const o = H.engineFpOpts(steadyPolicy);
            o.pruneInactiveArms = true;
            o.trendFactors = { riseLegSec: 89, chg60Pct: 30 };
            return { status: 'assessed', ...FP.evaluateFactorPreBuy(s, o) };
        };
        const steadyFpWash = () => {
            const s = cleanSnap();
            const o = H.engineFpOpts(steadyPolicy);
            o.pruneInactiveArms = true;
            o.trendFactors = { buyCountRatioPct: 81.6, washWalletCount: 6 };
            return { status: 'assessed', ...FP.evaluateFactorPreBuy(s, o) };
        };
        // full sample decisions
        const full = (id, input) => ops.push(mkCall(id, 'gl', 'decideGateLayer', [input]));
        full('gl_sample_default_all_pass', {
            activation: defaultAct, prep: GL_PREP_OK,
            fp: fpClean({ trendFactors: { riseLegSec: 4.2 } }),
            af: GL_AF.mid_full, cheat: GL_CHEAT.healthy, bp: GL_BP.neutral, trendFactors: { riseLegSec: 4.2 },
        });
        full('gl_sample_all_skip', {
            activation: GL.resolveGateActivation({ factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'skip' }),
            prep: GL_PREP_OK, fp: fpClean(), af: null, cheat: null, bp: null,
        });
        full('gl_sample_prep_partial', {
            activation: defaultAct, prep: GL_PREP_PARTIAL, fp: null, af: null, cheat: GL_CHEAT.healthy, bp: null, trendFactors: { riseLegSec: 4.2 },
        });
        full('gl_sample_prep_few', {
            activation: defaultAct, prep: GL_PREP_FEW, fp: null, af: null, cheat: GL_CHEAT.healthy, bp: null,
        });
        full('gl_sample_prep_err', {
            activation: defaultAct, prep: GL_PREP_ERR, fp: null, af: null, cheat: GL_CHEAT.healthy, bp: null,
        });
        full('gl_sample_prep_absent', {
            activation: defaultAct, prep: null, fp: null, af: null, cheat: GL_CHEAT.healthy, bp: null,
        });
        full('gl_sample_fp_reject_thin', {
            activation: defaultAct, prep: GL_PREP_OK, fp: fpFamThin(), af: GL_AF.reject_low, cheat: GL_CHEAT.cheat, bp: GL_BP.poorStuffing,
        });
        full('gl_sample_fp_error_fail_open', {
            activation: defaultAct, prep: GL_PREP_OK, fp: { status: 'error', reason: 'x' }, af: GL_AF.mid_full, cheat: GL_CHEAT.healthy, bp: GL_BP.neutral,
        });
        full('gl_sample_af_reject_low_fa_projection', {
            activation: defaultAct, prep: GL_PREP_OK, fp: fpClean(), af: GL_AF.reject_low, cheat: GL_CHEAT.cheat, bp: GL_BP.neutral,
        });
        full('gl_sample_af_burst_exempt', {
            activation: defaultAct, prep: GL_PREP_OK, fp: fpClean(), af: GL_AF.burst_exempt, cheat: GL_CHEAT.healthy, bp: GL_BP.neutral,
        });
        full('gl_sample_af_high_skip_burst', {
            activation: defaultAct, prep: GL_PREP_OK, fp: fpClean(), af: GL_AF.high_skip_burst, cheat: GL_CHEAT.healthy, bp: GL_BP.neutral,
        });
        full('gl_sample_cheat_cheat_reject', {
            activation: defaultAct, prep: GL_PREP_OK, fp: fpClean(), af: GL_AF.mid_full, cheat: GL_CHEAT.cheat, bp: GL_BP.neutral,
        });
        full('gl_sample_cheat_unhealthy_reject', {
            activation: defaultAct, prep: GL_PREP_OK, fp: fpClean(), af: GL_AF.mid_full, cheat: GL_CHEAT.unhealthy, bp: GL_BP.neutral,
        });
        full('gl_sample_bp_poor_stuffing', {
            activation: defaultAct, prep: GL_PREP_OK, fp: fpClean(), af: GL_AF.mid_full, cheat: GL_CHEAT.healthy, bp: GL_BP.poorStuffing,
        });
        full('gl_sample_bp_insufficient_ticks', {
            activation: defaultAct, prep: GL_PREP_OK, fp: fpClean(), af: GL_AF.mid_full, cheat: GL_CHEAT.healthy, bp: GL_BP.insufficient,
        });
        full('gl_sample_bp_fail', {
            activation: defaultAct, prep: GL_PREP_OK, fp: fpClean(), af: GL_AF.mid_full, cheat: GL_CHEAT.healthy, bp: GL_BP.fail,
        });
        full('gl_sample_steady_armed_clean', {
            activation: steadyAct, prep: GL_PREP_OK, fp: steadyFp(), af: null, cheat: GL_CHEAT.healthy, bp: GL_BP.neutral,
        });
        full('gl_sample_steady_armed_wash_hit', {
            activation: steadyAct, prep: GL_PREP_OK, fp: steadyFpWash(), af: null, cheat: GL_CHEAT.healthy, bp: GL_BP.neutral,
        });
        full('gl_sample_regular_armed_clean', {
            activation: GL.resolveGateActivation(PTR.POINT_TYPES.find((t) => t.id === 'market_maker_regular_pit').policy),
            prep: GL_PREP_OK,
            fp: (() => {
                const o = H.engineFpOpts(PTR.POINT_TYPES.find((t) => t.id === 'market_maker_regular_pit').policy);
                o.pruneInactiveArms = true; o.trendFactors = {};
                return { status: 'assessed', ...FP.evaluateFactorPreBuy(cleanSnap(), o) };
            })(),
            af: GL_AF.mid_full, cheat: GL_CHEAT.healthy, bp: GL_BP.neutral,
        });
        full('gl_sample_tpa_active_hit', {
            activation: GL.resolveGateActivation({ tpaCheck: 'active' }),
            prep: GL_PREP_OK, fp: fpClean(),
            tpa: { status: 'assessed', pass: false, hit: true, code: 'low_score', score: 55.5, ratio: 0.5, holdersAnalyzed: 12 },
            af: GL_AF.mid_full, cheat: GL_CHEAT.healthy, bp: GL_BP.neutral,
        });
        full('gl_sample_tpa_active_insufficient', {
            activation: GL.resolveGateActivation({ tpaCheck: 'active' }),
            prep: GL_PREP_OK, fp: fpClean(),
            tpa: { status: 'insufficient_data', reason: 'thin' },
            af: GL_AF.mid_full, cheat: GL_CHEAT.healthy, bp: GL_BP.neutral,
        });
        full('gl_sample_tpa_active_absent', {
            activation: GL.resolveGateActivation({ tpaCheck: 'active' }),
            prep: GL_PREP_OK, fp: fpClean(), tpa: null,
            af: GL_AF.mid_full, cheat: GL_CHEAT.healthy, bp: GL_BP.neutral,
        });
        full('gl_sample_cheat_absent_cheat_active_failopen', {
            activation: defaultAct, prep: GL_PREP_OK, fp: fpClean(), af: GL_AF.mid_full, cheat: null, bp: GL_BP.neutral,
        });
        full('gl_sample_bp_missing_after_reached', {
            activation: defaultAct, prep: GL_PREP_OK, fp: fpClean(), af: GL_AF.mid_full, cheat: GL_CHEAT.healthy, bp: null,
        });
        F.push(logical('gl_decide_matrix_samples', 'decideGateLayer 代表全量样例（默认/全直通/5 取数态/FP 拒/error fail-open/AF 拒+FA 投影/burst/high_skip/cheat/BP 各拒/steady armed 命中/regular armed/TPA hit·insufficient·absent/cheat null/BP null）', '_test_gate_layer C3-C7 / spec §4.6 §4.8 §10.6', ops));
    }

    // gl_gate_rows_shapes + helpers
    {
        const ops = [];
        const clean = cleanSnap();
        const fpPruned = (opts = {}) => {
            const r = FP.evaluateFactorPreBuy(clean, { pruneInactiveArms: true, trendFactors: {}, ...opts });
            return { status: 'assessed', ...r };
        };
        const fpFamPruned = () => ({ status: 'assessed', ...FP.evaluateFactorPreBuy(snapFamThin(), { pruneInactiveArms: true, trendFactors: {} }) });
        const fpError = { status: 'error', reason: 'x' };
        const actDefault = GL.resolveGateActivation({});
        const rowsCalls = [
            ['rows_default_all_pass', { fp: fpPruned(), activation: actDefault, af: GL_AF.mid_full, cheat: GL_CHEAT.healthy, bp: GL_BP.neutral, prep: GL_PREP_OK }],
            ['rows_armed_wash_hit', {
                fp: fpPruned({ armAllow: ['wash_wallet_cluster'], trendFactors: { buyCountRatioPct: 81.6, washWalletCount: 6 } }),
                activation: GL.resolveGateActivation(PTR.POINT_TYPES.find((t) => t.id === 'steady_trend_climb').policy),
                af: null, cheat: GL_CHEAT.healthy, bp: GL_BP.neutral, prep: GL_PREP_OK,
            }],
            ['rows_tpa_active_assessed', {
                fp: fpPruned(), activation: GL.resolveGateActivation({ tpaCheck: 'active' }),
                tpa: { status: 'assessed', pass: true, hit: false, code: null, score: 70.2, ratio: 3.5, holdersAnalyzed: 8 },
                af: GL_AF.mid_full, cheat: GL_CHEAT.healthy, bp: GL_BP.neutral, prep: GL_PREP_OK,
            }],
            ['rows_tpa_active_null', {
                fp: fpPruned(), activation: GL.resolveGateActivation({ tpaCheck: 'active' }),
                tpa: null, af: GL_AF.mid_full, cheat: GL_CHEAT.healthy, bp: GL_BP.neutral, prep: GL_PREP_OK,
            }],
            ['rows_tpa_insufficient', {
                fp: fpPruned(), activation: GL.resolveGateActivation({ tpaCheck: 'active' }),
                tpa: { status: 'insufficient_data', reason: 'thin' }, af: GL_AF.mid_full, cheat: GL_CHEAT.healthy, bp: GL_BP.neutral, prep: GL_PREP_OK,
            }],
            ['rows_prep_partial_3rows', {
                fp: null, activation: actDefault, tpa: null, af: null, cheat: GL_CHEAT.healthy, bp: null, prep: GL_PREP_PARTIAL,
            }],
            ['rows_prep_few_3rows', {
                fp: null, activation: actDefault, tpa: null, af: null, cheat: GL_CHEAT.healthy, bp: null, prep: GL_PREP_FEW,
            }],
            ['rows_prep_err_3rows', {
                fp: null, activation: actDefault, tpa: null, af: null, cheat: GL_CHEAT.healthy, bp: null, prep: GL_PREP_ERR,
            }],
            ['rows_prep_absent_3rows', {
                fp: null, activation: actDefault, tpa: null, af: null, cheat: GL_CHEAT.healthy, bp: null, prep: null,
            }],
            ['rows_stuffing_only_hit', {
                fp: fpPruned(), activation: GL.resolveGateActivation({ buyPoint: 'stuffingOnly' }),
                af: GL_AF.mid_full, cheat: GL_CHEAT.healthy, bp: GL_BP.soHit, prep: GL_PREP_OK,
            }],
            ['rows_stuffing_only_clear', {
                fp: fpPruned(), activation: GL.resolveGateActivation({ buyPoint: 'stuffingOnly' }),
                af: GL_AF.mid_full, cheat: GL_CHEAT.healthy, bp: GL_BP.soClear, prep: GL_PREP_OK,
            }],
            ['rows_bp_skip', {
                fp: fpPruned(), activation: GL.resolveGateActivation({ buyPoint: 'skip' }),
                af: GL_AF.mid_full, cheat: GL_CHEAT.healthy, bp: null, prep: GL_PREP_OK,
            }],
            ['rows_af_pass', {
                fp: fpPruned(), activation: GL.resolveGateActivation({ actFront: 'pass' }),
                af: null, cheat: GL_CHEAT.healthy, bp: GL_BP.neutral, prep: GL_PREP_OK,
            }],
            ['rows_cheat_skip', {
                fp: fpPruned(), activation: GL.resolveGateActivation({ cheatCheck: 'skip' }),
                af: GL_AF.mid_full, cheat: null, bp: GL_BP.neutral, prep: GL_PREP_OK,
            }],
            ['rows_fp_error_no_gates', {
                fp: fpError, activation: actDefault, af: GL_AF.mid_full, cheat: GL_CHEAT.healthy, bp: GL_BP.neutral, prep: GL_PREP_OK,
            }],
            ['rows_fp_fam_thin', {
                fp: fpFamPruned(), activation: actDefault, af: GL_AF.mid_full, cheat: GL_CHEAT.healthy, bp: GL_BP.neutral, prep: GL_PREP_OK,
            }],
        ];
        for (const [id, input] of rowsCalls) ops.push(mkCall(id, 'gl', 'buildGateLayerRows', [input]));

        // buildGateLayerSection cases
        const rowSample = GL.buildGateLayerRows({
            fp: fpPruned(), activation: actDefault, af: GL_AF.mid_full, cheat: GL_CHEAT.healthy, bp: GL_BP.neutral, prep: GL_PREP_OK,
        });
        const sectionCases = [
            ['section_ok_no_point_type', { activation: actDefault, prep: GL_PREP_OK, rows: rowSample, primary: null, pass: true }],
            ['section_ok_point_type', { activation: actDefault, prep: GL_PREP_OK, rows: rowSample, primary: null, pass: true, pointTypeInfo: { type: 'steady_trend_climb', label: '趋势成形', version: 'PT333' } }],
            ['section_ok_point_type_partial', { activation: actDefault, prep: GL_PREP_OK, rows: rowSample, primary: null, pass: true, pointTypeInfo: { type: 'x' } }],
            ['section_prep_partial', { activation: actDefault, prep: GL_PREP_PARTIAL, rows: [], primary: { gate: 'bp', code: 'bp_gate_insufficient_history' }, pass: false }],
            ['section_prep_few', { activation: actDefault, prep: GL_PREP_FEW, rows: [], primary: { gate: 'bp', code: 'bp_gate_insufficient_ticks' }, pass: false }],
            ['section_prep_err', { activation: actDefault, prep: GL_PREP_ERR, rows: [], primary: { gate: 'bp', code: 'bp_gate_error' }, pass: false }],
            ['section_prep_absent', { activation: actDefault, prep: null, rows: [], primary: null, pass: true }],
            ['section_point_type_explicit_nulls', { activation: actDefault, prep: GL_PREP_OK, rows: [], primary: null, pass: true, pointTypeInfo: { type: null, label: null, version: null } }],
        ];
        for (const [id, input] of sectionCases) ops.push(mkCall(id, 'gl', 'buildGateLayerSection', [input]));

        // helpers direct
        const helperCalls = [
            ['stuffingEqWallets_num', 'stuffingEqWallets', [{ stuffingEqWallets: 9 }]],
            ['stuffingEqWallets_anchors_num', 'stuffingEqWallets', [{ anchors: { exactEqualBlockMaxWallets: 8 } }]],
            ['stuffingEqWallets_priority_num', 'stuffingEqWallets', [{ stuffingEqWallets: 2, anchors: { exactEqualBlockMaxWallets: 9 } }]],
            ['stuffingEqWallets_null', 'stuffingEqWallets', [null]],
            ['stuffingEqWallets_empty', 'stuffingEqWallets', [{}]],
            ['stuffingEqWallets_string', 'stuffingEqWallets', [{ stuffingEqWallets: '9', anchors: { exactEqualBlockMaxWallets: 7 } }]],
            ['stuffingEqWallets_nan', 'stuffingEqWallets', [{ stuffingEqWallets: NaN }]],
            ['summarize_empty', 'summarizeGateLayer', [[], null]],
            ['summarize_mixed', 'summarizeGateLayer', [[
                { id: 'a', activated: true, hit: true, blocked: true },
                { id: 'b', activated: true, hit: false, blocked: false },
                { id: 'c', activated: false, hit: true, blocked: false },
                { id: 'd', activated: true, hit: null, blocked: false },
            ], { gate: 'a', code: 'x' }]],
            ['summarize_nonarray', 'summarizeGateLayer', [null, null]],
            ['resolve_activation_null', 'resolveGateActivation', [null]],
            ['resolve_activation_empty', 'resolveGateActivation', [{}]],
            ['resolve_activation_arrays_copied', 'resolveGateActivation', [{ factorCheckArmExempt: ['a'], factorCheckArmActivate: ['b'] }]],
            ['resolve_activation_tpa_active', 'resolveGateActivation', [{ tpaCheck: 'active' }]],
            ['resolve_activation_cheat_ruleset_g23NoE', 'resolveGateActivation', [{ cheatCheck: 'g23NoE' }]],
            ['resolve_activation_cheat_ruleset_bogus', 'resolveGateActivation', [{ cheatCheck: 'bogus' }]],
            ['resolve_activation_cheat_ruleset_array', 'resolveGateActivation', [{ cheatCheck: ['g23NoE'] }]],
            ['resolve_activation_nonarray_exempt', 'resolveGateActivation', [{ factorCheckArmExempt: 'x', factorCheckArmActivate: 'y' }]],
            ['resolve_activation_all_skip', 'resolveGateActivation', [{ factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'skip' }]],
            ['gateUsage_null', 'gateUsage', [null]],
            ['gateUsage_empty', 'gateUsage', [{}]],
            ['gateUsage_skip_with_active_arms', 'gateUsage', [{ fp: 'skip', fpActiveArms: ['x'], tpa: 'active', af: 'pass', cheat: 'skip', bp: 'skip' }]],
            ['gateUsage_skip_no_active_arms', 'gateUsage', [{ fp: 'skip', fpActiveArms: [], tpa: 'skip', af: 'active', cheat: 'active', bp: 'full' }]],
            ['gateUsage_fpActiveArms_nonarray', 'gateUsage', [{ fp: 'skip', fpActiveArms: 'x' }]],
        ];
        for (const [id, fn, args] of helperCalls) ops.push(mkCall(id, 'gl', fn, args));

        const fpEffCases = [
            ['prep_fail_true', { activation: actDefault, prep: GL_PREP_FEW, fp: { status: 'assessed', pass: false } }],
            ['prep_null_true', { activation: actDefault, prep: null, fp: { status: 'assessed', pass: false } }],
            ['skip_nonarmed_true', { activation: GL.resolveGateActivation({ factorCheckArms: 'skip' }), prep: GL_PREP_OK, fp: { status: 'assessed', pass: false } }],
            ['skip_armed_assessed_fail_false', { activation: GL.resolveGateActivation({ factorCheckArms: 'skip', factorCheckArmActivate: ['x'] }), prep: GL_PREP_OK, fp: { status: 'assessed', pass: false } }],
            ['skip_armed_assessed_pass_true', { activation: GL.resolveGateActivation({ factorCheckArms: 'skip', factorCheckArmActivate: ['x'] }), prep: GL_PREP_OK, fp: { status: 'assessed', pass: true } }],
            ['fp_null_true', { activation: actDefault, prep: GL_PREP_OK, fp: null }],
            ['fp_error_true', { activation: actDefault, prep: GL_PREP_OK, fp: { status: 'error', reason: 'x' } }],
            ['fp_assessed_pass_true', { activation: actDefault, prep: GL_PREP_OK, fp: { status: 'assessed', pass: true } }],
            ['fp_assessed_fail_false', { activation: actDefault, prep: GL_PREP_OK, fp: { status: 'assessed', pass: false } }],
            ['fp_assessed_pass_nonbool_true', { activation: actDefault, prep: GL_PREP_OK, fp: { status: 'assessed', pass: 'yes' } }],
        ];
        for (const [id, input] of fpEffCases) ops.push(mkCall(`fpeff_${id}`, 'gl', 'fpEffectivePass', [input]));

        const planCases = [
            ['full_reached', { activation: actDefault, prep: GL_PREP_OK, fp: { status: 'assessed', pass: true }, af: GL_AF.mid_full, cheat: GL_CHEAT.healthy }],
            ['full_fp_reject', { activation: actDefault, prep: GL_PREP_OK, fp: { status: 'assessed', pass: false, reason: 'x' }, af: GL_AF.mid_full, cheat: GL_CHEAT.healthy }],
            ['full_af_reject', { activation: actDefault, prep: GL_PREP_OK, fp: { status: 'assessed', pass: true }, af: GL_AF.reject_low, cheat: GL_CHEAT.healthy }],
            ['full_af_skip_cheat', { activation: actDefault, prep: GL_PREP_OK, fp: { status: 'assessed', pass: true }, af: GL_AF.burst_exempt, cheat: GL_CHEAT.cheat }],
            ['full_cheat_reject', { activation: actDefault, prep: GL_PREP_OK, fp: { status: 'assessed', pass: true }, af: GL_AF.mid_full, cheat: GL_CHEAT.cheat }],
            ['stuffingOnly_reached', { activation: GL.resolveGateActivation({ buyPoint: 'stuffingOnly' }), prep: GL_PREP_OK, fp: { status: 'assessed', pass: true }, af: GL_AF.mid_full, cheat: GL_CHEAT.healthy }],
            ['bp_skip_reached', { activation: GL.resolveGateActivation({ buyPoint: 'skip' }), prep: GL_PREP_OK, fp: { status: 'assessed', pass: true }, af: GL_AF.mid_full, cheat: GL_CHEAT.healthy }],
            ['prep_fail_no_write', { activation: actDefault, prep: GL_PREP_PARTIAL, fp: { status: 'assessed', pass: true }, af: GL_AF.mid_full, cheat: GL_CHEAT.healthy }],
            ['tpa_hit_reject', { activation: GL.resolveGateActivation({ tpaCheck: 'active' }), prep: GL_PREP_OK, fp: { status: 'assessed', pass: true }, tpa: { status: 'assessed', hit: true }, af: GL_AF.mid_full, cheat: GL_CHEAT.healthy }],
            ['tpa_miss_pass', { activation: GL.resolveGateActivation({ tpaCheck: 'active' }), prep: GL_PREP_OK, fp: { status: 'assessed', pass: true }, tpa: { status: 'assessed', hit: false }, af: GL_AF.mid_full, cheat: GL_CHEAT.healthy }],
            ['tpa_insufficient_pass', { activation: GL.resolveGateActivation({ tpaCheck: 'active' }), prep: GL_PREP_OK, fp: { status: 'assessed', pass: true }, tpa: { status: 'insufficient_data' }, af: GL_AF.mid_full, cheat: GL_CHEAT.healthy }],
            ['af_pass_cheat_still', { activation: GL.resolveGateActivation({ actFront: 'pass' }), prep: GL_PREP_OK, fp: { status: 'assessed', pass: true }, af: null, cheat: GL_CHEAT.cheat }],
            ['cheat_skip_still_reached', { activation: GL.resolveGateActivation({ cheatCheck: 'skip' }), prep: GL_PREP_OK, fp: { status: 'assessed', pass: true }, af: GL_AF.mid_full, cheat: GL_CHEAT.cheat }],
            ['fp_skip_nonarmed_assessed_fail_pass', { activation: GL.resolveGateActivation({ factorCheckArms: 'skip' }), prep: GL_PREP_OK, fp: { status: 'assessed', pass: false }, af: GL_AF.mid_full, cheat: GL_CHEAT.healthy }],
            ['fp_skip_armed_assessed_fail_reject', { activation: GL.resolveGateActivation({ factorCheckArms: 'skip', factorCheckArmActivate: ['x'] }), prep: GL_PREP_OK, fp: { status: 'assessed', pass: false }, af: GL_AF.mid_full, cheat: GL_CHEAT.healthy }],
        ];
        for (const [id, input] of planCases) ops.push(mkCall(`plan_${id}`, 'gl', 'gateLayerBpPlan', [input]));

        const cheatInfoCases = [
            ['sample_full', { status: 'analyzed', grade: 'healthy', cached: true, reasons: [{ code: 'x' }], unhealthyGrades: 2, levels: { a: 1 }, buckets: { b: 2 }, anchors: { c: 3 }, strongbackerLike: 1, exempt: { code: 'activity_high' }, unblocked: true, model: 'factor@CF1' }],
            ['minimal', { status: 'analyzed', grade: 'healthy' }],
            ['fail_only', { status: 'fail', reason: 'factor_error' }],
            ['nulls', { status: 'analyzed', grade: null, cached: false, reasons: null, unhealthyGrades: null, levels: null, buckets: null, anchors: null, strongbackerLike: null, exempt: null, unblocked: false }],
            ['model_empty_string', { status: 'analyzed', grade: 'healthy', model: '' }],
            ['reasons_nonarray', { status: 'analyzed', grade: 'healthy', reasons: 'x' }],
        ];
        for (const [id, res] of cheatInfoCases) ops.push(mkCall(`cheatinfo_${id}`, 'gl', 'cheatGateInfo', [res]));

        const isHelperId = (id) => /^(stuffingEqWallets_|summarize_|resolve_activation_|gateUsage_|fpeff_|plan_|cheatinfo_)/.test(id);
        const shapeOps = ops.filter((o) => !isHelperId(o.expectId));
        const helperOps = ops.filter((o) => isHelperId(o.expectId));
        F.push(logical('gl_gate_rows_shapes', 'buildGateLayerRows 16 形态（默认 5 行/armed/TPA assessed·null·insufficient/prep 4 失败 3 行/BP stuffingOnly/skip/AF pass/cheat skip/fp error/fam thin）；buildGateLayerSection 8 形态（ok/fail/pointType）', '_test_gate_layer C3-C6 / _test_fp_arm_prune F1-F5 / spec §4.7 §10.6',
            shapeOps));
        F.push(logical('gl_helpers', 'helpers：stuffingEqWallets 三分支/NaN/字符串；summarizeGateLayer 含 hit:null；resolveGateActivation 全形状/数组拷贝；gateUsage 含 null/armed；fpEffectivePass 10 态；gateLayerBpPlan 15 组合；cheatGateInfo 6 样例', '_test_gate_layer C7/C8 / spec §4.2-§4.5 §10.6',
            helperOps));
    }

    // gl_cheat_info_compact
    {
        const ops = [];
        const fpPass = () => ({ status: 'assessed', pass: true, reason: null, version: 'FP183', famous: { hit: 0, branch: 'roster_missing', reason: null, trace: { groupBuyPct: null } }, arms: [], trace: { fam: 'roster_missing' }, gates: [], rawHits: [] });
        const fpFail = () => ({ status: 'assessed', pass: false, reason: 'fam_holding_thin', version: 'FP183', famous: { hit: 1, branch: 'fam_holding_thin', reason: 'fam_holding_thin', trace: {} }, arms: ['fam_holding_thin'], trace: { fam: 'fam_holding_thin' }, gates: [], rawHits: ['fam_holding_thin'] });
        const actDefault = GL.resolveGateActivation({});
        const cheats = {
            healthy: GL_CHEAT.healthy,
            healthy_plain: { status: 'analyzed', grade: 'healthy', reasons: [] },
            healthy_burst: GL_CHEAT.healthyBurst,
            reasons_nonempty: { status: 'analyzed', grade: 'healthy', reasons: [{ code: 'X' }] },
            levels_values: { status: 'analyzed', grade: 'healthy', reasons: [], levels: { equalAmountSplit: 'strong' } },
            buckets_values: { status: 'analyzed', grade: 'healthy', reasons: [], buckets: { activityLevel: 'high' } },
            anchors_values: { status: 'analyzed', grade: 'healthy', reasons: [], anchors: { routerEntryBuyPct: 0 } },
            maps_all_null: { status: 'analyzed', grade: 'healthy', reasons: [], levels: { a: null }, buckets: { b: null }, anchors: { c: null } },
            cached_true: { status: 'analyzed', grade: 'healthy', reasons: [], cached: true },
            cached_false: { status: 'analyzed', grade: 'healthy', reasons: [], cached: false },
            unhealthyGrades_2: { status: 'analyzed', grade: 'healthy', reasons: [], unhealthyGrades: 2 },
            unhealthyGrades_0: { status: 'analyzed', grade: 'healthy', reasons: [], unhealthyGrades: 0 },
            strongbacker_1: { status: 'analyzed', grade: 'healthy', reasons: [], strongbackerLike: 1 },
            strongbacker_0: { status: 'analyzed', grade: 'healthy', reasons: [], strongbackerLike: 0 },
            exempt_obj: { status: 'analyzed', grade: 'healthy', reasons: [], exempt: { code: 'activity_high', originalGrade: 'unhealthy' } },
            exempt_null: { status: 'analyzed', grade: 'healthy', reasons: [], exempt: null },
            unblocked_true: { status: 'analyzed', grade: 'healthy', reasons: [], unblocked: true },
            unblocked_false: { status: 'analyzed', grade: 'healthy', reasons: [], unblocked: false },
            model_present: { status: 'analyzed', grade: 'healthy', reasons: [], model: 'factor@CF1' },
            model_absent: { status: 'analyzed', grade: 'healthy', reasons: [] },
            cheat: GL_CHEAT.cheat,
            unhealthy: GL_CHEAT.unhealthy,
            fail: { status: 'fail', reason: 'factor_error' },
            min_all: { status: 'analyzed', grade: 'healthy', reasons: [], levels: null, buckets: null, anchors: null, cached: false, unhealthyGrades: 0, strongbackerLike: 0, exempt: null, unblocked: false },
        };
        // not_reached via FP reject
        for (const [nm, cheat] of Object.entries(cheats)) {
            ops.push(mkOp(`compact_not_reached_${nm}`, 'gl.cheatCompactProbe', {
                input: { activation: actDefault, prep: GL_PREP_OK, fp: fpFail(), af: GL_AF.mid_full, cheat, bp: GL_BP.neutral },
            }));
        }
        // not_reached with cheat null (no_result)
        ops.push(mkOp('compact_not_reached_cheat_null', 'gl.cheatCompactProbe', {
            input: { activation: actDefault, prep: GL_PREP_OK, fp: fpFail(), af: GL_AF.mid_full, cheat: null, bp: GL_BP.neutral },
        }));
        // not_reached via TPA hit reject
        for (const [nm, cheat] of Object.entries({ healthy: cheats.healthy, cheat: cheats.cheat, min_all: cheats.min_all })) {
            ops.push(mkOp(`compact_not_reached_tpa_${nm}`, 'gl.cheatCompactProbe', {
                input: {
                    activation: GL.resolveGateActivation({ tpaCheck: 'active' }), prep: GL_PREP_OK,
                    fp: fpPass(), tpa: { status: 'assessed', hit: true, code: 'low_score', score: 50 },
                    af: GL_AF.mid_full, cheat, bp: GL_BP.neutral,
                },
            }));
        }
        // not_reached via AF reject
        for (const [nm, cheat] of Object.entries({ healthy: cheats.healthy, cheat: cheats.cheat })) {
            ops.push(mkOp(`compact_not_reached_af_${nm}`, 'gl.cheatCompactProbe', {
                input: { activation: actDefault, prep: GL_PREP_OK, fp: fpPass(), af: GL_AF.reject_low, cheat, bp: GL_BP.neutral },
            }));
        }
        // skipped_by_act_front for all cheat variants (af burst_exempt / restart_exempt / high_skip)
        for (const afKey of ['burst_exempt', 'restart_exempt', 'high_skip', 'high_skip_burst']) {
            for (const [nm, cheat] of Object.entries(cheats)) {
                ops.push(mkOp(`compact_skip_${afKey}_${nm}`, 'gl.cheatCompactProbe', {
                    input: { activation: actDefault, prep: GL_PREP_OK, fp: fpPass(), af: GL_AF[afKey], cheat, bp: GL_BP.neutral },
                }));
            }
            ops.push(mkOp(`compact_skip_${afKey}_cheat_null`, 'gl.cheatCompactProbe', {
                input: { activation: actDefault, prep: GL_PREP_OK, fp: fpPass(), af: GL_AF[afKey], cheat: null, bp: GL_BP.neutral },
            }));
        }
        // 直接 cheatGateInfo 全字段样例（供 Rust cheat_gate_info 对拍）
        for (const [nm, cheat] of Object.entries({
            healthy: { status: 'analyzed', grade: 'healthy', reasons: [], levels: { stallBurstWave: null }, model: 'factor@CF1' },
            cheat: { status: 'analyzed', grade: 'cheat', reasons: [{ code: 'A_coordinated' }], levels: { stallBurstWave: null }, model: 'factor@CF1' },
            unhealthy: { status: 'analyzed', grade: 'unhealthy', reasons: [{ code: 'E_act_low' }], levels: { stallBurstWave: null }, model: 'factor@CF1' },
            fail: { status: 'fail', reason: 'factor_error' },
            cached: { status: 'analyzed', grade: 'healthy', cached: true, reasons: [], model: 'factor@CF1' },
            exempt: { status: 'analyzed', grade: 'healthy', exempt: { code: 'activity_high', originalGrade: 'unhealthy' }, reasons: [] },
            strongbacker: { status: 'analyzed', grade: 'healthy', strongbackerLike: 1, reasons: [] },
            unblocked: { status: 'analyzed', grade: 'healthy', unblocked: true, reasons: [] },
            model_absent: { status: 'analyzed', grade: 'healthy', reasons: [] },
        })) {
            ops.push(mkCall(`cheat_gate_info_${nm}`, 'gl', 'cheatGateInfo', [cheat]));
        }
        F.push(logical('gl_cheat_info_compact', 'cheatGateInfo 导出全字段样例 + compactCheatComputed（未导出）仅经 decideGateLayer 两分支：not_reached（FP/TPA/AF 拒）与 skipped_by_act_front（4 种 AF skip 路由 × 全 cheat 变化）逐例覆盖去空规则', '_test_gate_layer C5a/C5a2/C8 / spec §4.4 §10.6',
            ops));
    }

    return finalizeFile({
        file: 'gate_layer.json',
        module: 'richer-analysis::gate_layer',
        jsModule: ['src/trading-engine/core/gate-layer.js', 'src/market-analysis/factor-pre-buy-check.js', 'src/market-analysis/cheat-grade.js', 'src/market-analysis/buy-point-result-mapper.js', 'src/market-analysis/tpa-gate.js'],
        description: 'GL2 纯决策核 15 导出全量：policy→activation/usage 38 条；5 取数态 × 37 policy = 80,660 组 decideGateLayer 穷举投影+全量 digest；代表全量样例；门行/段落/汇总/塞单/TPA 行；cheatGateInfo 与 compactCheatComputed 两分支',
        fixtures: F,
        extra: {
            matrixMetadata: {
                module: 'richer-analysis::gate_layer',
                note: 'gl_decide_matrix 的 80,660 组投影由 harness gl.decideMatrixBatch 按固定枚举生成；矩阵元数据见 gl_decide_matrix fixture notes。',
            },
        },
    });
}

// ══════════════════════════════════════════════════════════════════════
// 8. module_registry.json
// ══════════════════════════════════════════════════════════════════════
function buildRuntimeGate0Table() {
    const JEV = ['cheatCheck', 'actFrontGate', 'buyPointCheck'];
    const cases = [];
    const mk = (id, modules, note = null) => {
        const violations = [];
        if (modules && typeof modules === 'object' && !Array.isArray(modules)) {
            for (const [name, value] of Object.entries(modules)) {
                if (!JEV.includes(name)) continue;
                if (typeof value === 'string' && value === 'v2') continue;
                const key = typeof value === 'string' ? value : null;
                const msg = `策略包 modules.${name}=${JSON.stringify(value)} 为 Jev 代（非因子代 "v2"）—— Jev v1 不迁移`;
                violations.push({ module: name, value: encode(value), key, message: msg });
            }
        }
        const errorMessage = violations.length
            ? `[T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：\n  - ${violations.map((v) => v.message).join('\n  - ')}`
            : null;
        cases.push({
            id,
            modules: encode(modules === undefined ? undefined : modules),
            allowed: violations.length === 0,
            hasViolation: violations.length > 0,
            violations,
            errorMessage,
            note,
        });
    };
    // allowed shapes（含 null/undefined/空对象/全 v2/纯代码 v1/缺模块/非对象形状）
    mk('allowed_null', null);
    mk('allowed_undefined', undefined);
    mk('allowed_empty_obj', {});
    mk('allowed_all_v2', { cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2' });
    mk('allowed_pure_code_v1', { factorCheck: 'v1', pointType: 'v1' });
    mk('allowed_point_type_v1', { pointType: 'v1' });
    mk('allowed_factor_v1_cheat_v2', { factorCheck: 'v1', cheatCheck: 'v2' });
    mk('allowed_cheat_only_v2', { cheatCheck: 'v2' });
    mk('allowed_triple_v2_plus_pure', { factorCheck: 'v1', pointType: 'v1', cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2' });
    mk('allowed_array_shape', [], '非对象形状不产违规（形状错误留给 resolveModules）');
    mk('allowed_string_shape', 'x', '非对象形状不产违规');
    mk('allowed_number_shape', 123, '非对象形状不产违规');
    mk('allowed_bool_shape', true, '非对象形状不产违规');
    // denied single module v1
    for (const m of JEV) mk(`denied_${m}_v1`, { [m]: 'v1' });
    // non-v2 non-string values
    mk('denied_cheat_v3', { cheatCheck: 'v3' });
    mk('denied_cheat_null', { cheatCheck: null });
    mk('denied_af_null', { actFrontGate: null });
    mk('denied_bp_1', { buyPointCheck: 1 });
    mk('denied_cheat_array_v1', { cheatCheck: ['v1'] });
    mk('denied_cheat_obj', { cheatCheck: { v: 'v1' } });
    mk('denied_af_false', { actFrontGate: false });
    mk('denied_bp_empty', { buyPointCheck: '' });
    // multi violation original key order（与 point_type_routing_spec.rs 权威样例逐字一致）
    mk('multi_authoritative_order', { buyPointCheck: 'v1', factorCheck: 'v1', cheatCheck: 'v1', actFrontGate: 'v1', pointType: 'v1' });
    mk('multi_reverse_order', { actFrontGate: 'v1', cheatCheck: 'v1', buyPointCheck: 'v1' });
    mk('multi_mixed_values', { cheatCheck: 'v1', actFrontGate: null, buyPointCheck: 1 });
    mk('multi_extra_modules_interleaved', { factorCheck: 'v1', buyPointCheck: 'v1', pointType: 'v1', cheatCheck: 'v3', actFrontGate: ['v1'] });
    return {
        source: 'spec-authoritative-rust-gate0',
        authoritativeImplementation: 'rust/crates/richer-strategy/src/strategy/gate0.rs',
        authoritativeTest: 'rust/crates/richer-strategy/tests/point_type_routing_spec.rs::gate0_jev_v1_runtime_fail_fast_helper',
        constants: {
            BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY: 'BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY',
            JEV_V1_MODULE_EXCLUDED_BY_GATE0: 'Jev v1 module excluded by Gate 0',
            GATE0_JEV_MODULES: JEV,
        },
        predicate: 'modules 为对象时，自有键按原序遍历；键 ∈ GATE0_JEV_MODULES 且值 !== 严格字符串 "v2" → 违规；不短路；非对象/数组/nullish → 空违规',
        messageTemplate: '策略包 modules.<module>=<JSON.stringify(value)> 为 Jev 代（非因子代 "v2"）—— Jev v1 不迁移',
        aggregateTemplate: '[T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：\\n  - <messages join "\\n  - ">',
        optionalResolveStrategyPackStrict: '可选：先对 pack_row.definition.modules 调 assert_gate0_jev_modules_allowed，Err 直接返回（优先于 resolve_strategy_pack 后段校验），Ok 再委托纯 resolve_strategy_pack（结果逐位同纯解析）；纯 resolve_strategy_pack 不调 gate、v1 三模块仍可解析',
        cases,
    };
}

async function buildModuleRegistryFile() {
    const ops = [];
    ops.push(mkOp('mr_meta_constants', 'mr.meta', {}));
    const A = (name, args) => ops.push(mkCall(`mr_assert_${name}`, 'mr', 'assertModuleKey', args));
    A('factorCheck_v1', ['factorCheck', 'v1']);
    A('cheatCheck_v1', ['cheatCheck', 'v1']);
    A('cheatCheck_v2', ['cheatCheck', 'v2']);
    A('actFrontGate_v2', ['actFrontGate', 'v2']);
    A('buyPointCheck_v2', ['buyPointCheck', 'v2']);
    A('pointType_v1', ['pointType', 'v1']);
    A('factorCheck_v2_throws', ['factorCheck', 'v2']);
    A('pointType_v2_throws', ['pointType', 'v2']);
    A('unknown_module_bogus', ['bogus', 'v1']);
    A('unknown_module_empty', ['', 'v1']);
    A('unknown_module_null', [null, 'v1']);
    A('unknown_module_undefined', [undefined, 'v1']);
    A('unknown_module_number', [123, 'v1']);
    A('unknown_module_object', [{}, 'v1']);
    A('unknown_module_array', [['factorCheck'], 'v1']);
    A('unknown_module_proto', ['__proto__', 'v1']);
    A('unknown_module_constructor', ['constructor', 'v1']);
    A('unknown_module_toString', ['toString', 'v1']);
    A('unknown_version_v3', ['cheatCheck', 'v3']);
    A('unknown_version_upper', ['cheatCheck', 'V1']);
    A('unknown_version_empty', ['cheatCheck', '']);
    A('unknown_version_null', ['cheatCheck', null]);
    A('unknown_version_undefined', ['cheatCheck', undefined]);
    A('unknown_version_number', ['cheatCheck', 1]);
    A('unknown_version_proto', ['cheatCheck', '__proto__']);
    A('unknown_version_constructor', ['cheatCheck', 'constructor']);

    const R = (name, args) => ops.push(mkCall(`mr_resolve_${name}`, 'mr', 'resolveModules', args));
    R('no_args', []);
    R('undefined', [undefined]);
    R('null', [null]);
    R('empty_obj', [{}]);
    R('all_v1', [{ factorCheck: 'v1', cheatCheck: 'v1', actFrontGate: 'v1', buyPointCheck: 'v1', pointType: 'v1' }]);
    R('factor_and_point_v1', [{ factorCheck: 'v1', pointType: 'v1' }]);
    R('three_v2', [{ cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2' }]);
    R('mixed', [{ factorCheck: 'v1', cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2', pointType: 'v1' }]);
    R('mixed_v1_v2', [{ cheatCheck: 'v1', actFrontGate: 'v2' }]);
    R('order_preserved_reverse', [{ pointType: 'v1', buyPointCheck: 'v2', actFrontGate: 'v2', cheatCheck: 'v1', factorCheck: 'v1' }]);
    R('factorCheck_v2_throws', [{ factorCheck: 'v2' }]);
    R('cheatCheck_v3_throws', [{ cheatCheck: 'v3' }]);
    R('bogus_module_throws', [{ bogus: 'v1' }]);
    R('array_shape_throws', [[]]);
    R('string_shape_throws', ['x']);
    R('number_shape_throws', [123]);
    R('bool_shape_throws', [true]);
    R('null_proto_key_throws', [{ __proto__: 'v1' }]);

    const specTable = buildRuntimeGate0Table();
    validateEncoded(specTable, 'runtime_v1_gate_table');
    return finalizeFile({
        file: 'module_registry.json',
        module: 'richer-strategy::strategy::module_registry',
        jsModule: ['src/market-analysis/module-registry.js', 'src/market-analysis/factor-pre-buy-check.js', 'src/market-analysis/factor-responders.js', 'src/market-analysis/point-type-router.js', 'src/market-analysis/llm/cheat-questions.mjs', 'src/market-analysis/llm/buy-point-questions.mjs'],
        description: 'module-registry 纯解析 JS oracle（MODULE_NAMES/FACTOR_GENERATION_KEY/listModuleVersions/isFactorGeneration/assertModuleKey 逐字错误文案/resolveModules 含 v1→D3.81·AF1·BP69、混代、null/undefined→{}、形状/未知键 throw）；另附 spec §10.7 runtime_v1_gate_table（非 JS oracle，Rust Gate 0 策略表，源标记 spec-authoritative-rust-gate0）',
        fixtures: [
            logical('pure_resolver_parity', 'module-registry 6 导出纯解析 parity（T2 richer-strategy 已有实现保持逐位一致；v1 三模块可解析）', '_test_factor_responders E / spec §5.2 §5.3 §10.7',
                ops, 'resolve_strategy_pack 既有输入（含 E1 {"cheatCheck":"v1","pointType":"v1"} → Ok、disabledLegs=[16,19]）由既有 rust/fixtures/strategy 与 point-type-routing spec 覆盖，本文件不重复录制；本文件只锁定 module-registry.js 导出。'),
        ],
        extra: {
            specAuthoritativeTables: {
                runtime_v1_gate_table: specTable,
            },
        },
    });
}

// ══════════════════════════════════════════════════════════════════════
// 9. policy_activation_table.json
// ══════════════════════════════════════════════════════════════════════
async function buildPolicyActivationFile() {
    const matrixMatch = PTR.POINT_TYPES.every((t) => {
        const m = MATRIX.pointTypes.find((x) => x.id === t.id);
        return m && m.active === t.active && JSON.stringify(m.policy) === JSON.stringify(t.policy);
    });
    assert.ok(matrixMatch, 'POINT_TYPES 与 pointtype-arm-matrix.json 29/29 policy 不一致');
    const ops = [];
    ops.push(mkOp('fp_point_type_policies', 'policy.registry', {}));
    ops.push(mkOp('fp_policy_activation_table', 'policy.table', {}));
    ops.push(mkOp('fp_dormant_arms_activation', 'policy.dormant', {}));
    const MULTI_TF = { riseLegSec: 4.2, riseLegStartVsFirstPct: 46.82, maxBlockBuyBnb: 3.2, buyCount60s: 13, tinyBuySharePct60s: 84.62 };
    for (const t of PTR.POINT_TYPES) {
        ops.push(mkOp(`fp_type_${t.id}__clean_decide`, 'policy.probeType', {
            typeId: t.id, snapshot: cleanSnap(), trendFactors: {}, prune: true, decide: true,
        }));
        ops.push(mkOp(`fp_type_${t.id}__multi_hit`, 'policy.probeType', {
            typeId: t.id, snapshot: cleanSnap(), trendFactors: MULTI_TF, prune: true, decide: false,
        }));
        ops.push(mkOp(`fp_type_${t.id}__fam_thin`, 'policy.probeType', {
            typeId: t.id, snapshot: snapFamThin(), trendFactors: {}, prune: true, decide: false,
        }));
    }
    return finalizeFile({
        file: 'policy_activation_table.json',
        module: 'richer-analysis::factor_checks::policy',
        jsModule: ['src/market-analysis/point-type-router.js', 'src/trading-engine/core/gate-layer.js', 'src/market-analysis/factor-pre-buy-check.js'],
        description: '29 个 pointType（PT333）policy 逐类型表：policy 原文、resolveGateActivation/gateUsage、engineFpOpts、gateActivated 激活门清单/计数；逐类型 clean/multi-hit/famThin 的 FP 行为与 clean decideGateLayer；matrix 29/29 policy 对锁',
        fixtures: [
            logical('fp_point_type_policies', '29 条 POINT_TYPES 原始（id/active/label/condition/policy）+ matrix 29/29 对锁', '_test_point_type_router / spec §8 §10.8',
                [ops[0]], `matrixPolicyMatch=${matrixMatch}；matrix 快照: ${MATRIX.policy || 'unknown'}`),
            logical('fp_policy_activation_table', '29 类型 policy→activation/usage/engineFpOpts/gateActivated 清单', '_test_gate_layer A / _test_fp_arm_prune F2 / spec §8',
                [ops[1]]),
            logical('fp_point_type_gate_behavior', '29 类型 × clean/multi-hit/famThin 的 evaluateFactorPreBuy（pruneInactiveArms:true）+ clean 的 decideGateLayer 摘要', '_test_fp_arm_prune A/F6 / _test_fp_arm_add_mix D / spec §8',
                ops.slice(3), 'engineOpts 规则：armClass=cheatOnly→cheat；fp!==skip && fpExempt.length→armExempt；fp===skip && fpActiveArms.length→armAllow；fp!==skip && fpActiveArms.length→armAdd；恒 pruneInactiveArms:true'),
            logical('fp_dormant_arms_activation', '10 dormant 门/臂（全注册表零激活）+ 3 惰性 policy 残留名；armAllow 可临时激活', '_test_qhlt_filter_arms A4/A5 / _test_mm_pure_pair_arm C6 / spec §0.3 §9.5 §10.8',
                [ops[2]], 'dormant 10：quiet_hold_mcap_low / quiet_hold_top2_concentrated / hhr_weak_rebound_low / mm_late_shape_broken / mm_pure_pair_share / mm_famous_heavy / high_hold_machine_net_buy / mm_early_micro_bundle_single / mm_early_first_block_share_high / high_hold_block_liquidity_heavy'),
        ],
    });
}

// ══════════════════════════════════════════════════════════════════════
// 10. js_num_and_strings.json
// ══════════════════════════════════════════════════════════════════════
async function buildJsNumFile() {
    const ops = [];
    const num = (id, kind, input) => ops.push(mkOp(id, 'js.numProbe', { kind, ...input }));
    // toFixed / number_to_string 边界
    num('js_tf_0_3599_div_12', 'ratioToFixed', { a: 0.3599, b: 12, digits: 2 });
    num('js_tf_0_36_div_12', 'ratioToFixed', { a: 0.36, b: 12, digits: 2 });
    num('js_tf_1_005', 'toFixed', { value: 1.005, digits: 2 });
    num('js_tf_2_675', 'toFixed', { value: 2.675, digits: 2 });
    num('js_tf_0_615', 'toFixed', { value: 0.615, digits: 2 });
    num('js_tf_1_455', 'toFixed', { value: 1.455, digits: 2 });
    num('js_tf_0_5', 'toFixed', { value: 0.5, digits: 2 });
    num('js_tf_2_5', 'toFixed', { value: 2.5, digits: 2 });
    num('js_tf_tie_round_2_5', 'toFixed', { value: 2.5, digits: 0 });
    num('js_tf_tie_round_3_5', 'toFixed', { value: 3.5, digits: 0 });
    num('js_tf_neg_zero', 'toFixed', { value: -0, digits: 2 });
    num('js_tf_1e_minus_7', 'toFixed', { value: 1e-7, digits: 2 });
    num('js_tf_1e_21', 'toFixed', { value: 1e21, digits: 2 });
    num('js_tf_nan', 'toFixed', { value: NaN, digits: 2 });
    num('js_tf_inf', 'toFixed', { value: Infinity, digits: 2 });
    num('js_tf_neg_inf', 'toFixed', { value: -Infinity, digits: 2 });
    num('js_tf_roundtrip_1_005', 'numberToFixedRoundTrip', { value: 1.005, digits: 2 });
    num('js_tf_roundtrip_0_3599', 'numberToFixedRoundTrip', { value: 0.3599 / 12 * 100, digits: 2 });
    num('js_pf_2_of_3', 'parseFloatRatio', { a: 2, b: 3, digits: 2 });
    num('js_pf_1_of_3', 'parseFloatRatio', { a: 1, b: 3, digits: 2 });
    num('js_pf_parseFloatToFixed', 'parseFloatToFixed', { value: 23.81, digits: 1 });
    num('js_n2s_neg_zero', 'numberToString', { value: -0 });
    num('js_n2s_1e_minus_7', 'numberToString', { value: 1e-7 });
    num('js_n2s_1e_21', 'numberToString', { value: 1e21 });
    num('js_n2s_1e_20', 'numberToString', { value: 1e20 });
    num('js_n2s_point1_plus_point2', 'numberToString', { value: 0.1 + 0.2 });
    num('js_n2s_nan', 'numberToString', { value: NaN });
    num('js_n2s_inf', 'numberToString', { value: Infinity });
    num('js_n2s_neg_inf', 'numberToString', { value: -Infinity });
    num('js_n2s_0_000001', 'numberToString', { value: 0.000001 });
    num('js_n2s_0_0000001', 'numberToString', { value: 0.0000001 });
    num('js_divide_0_3599_12', 'divide', { a: 0.3599, b: 12 });
    // 门行 value 实际渲染（d() / toFixed / JS number 插值）
    ops.push(mkEval('js_row_turnover_0_3599', [cleanSnap(), { armAllow: ['high_hold_thin_turnover'], pruneInactiveArms: true, trendFactors: { marketCap: 12, actTotalBnb60s: 0.3599 } }], { gateId: 'high_hold_thin_turnover' }));
    ops.push(mkEval('js_row_turnover_0_36', [cleanSnap(), { armAllow: ['high_hold_thin_turnover'], pruneInactiveArms: true, trendFactors: { marketCap: 12, actTotalBnb60s: 0.36 } }], { gateId: 'high_hold_thin_turnover' }));
    ops.push(mkEval('js_row_launch_bundle_dom_inf', [cleanSnap({ buyDerived: { activity: { nearTail10BuyN: 3, nearTail10SellBnb: 0.2 }, launchSquad: { domPct: Infinity } } }), { armAllow: ['launch_bundle_dom'], pruneInactiveArms: true, trendFactors: {} }], { gateId: 'launch_bundle_dom' }));
    ops.push(mkEval('js_row_launch_bundle_dom_nan', [cleanSnap({ buyDerived: { launchSquad: { domPct: NaN } } }), { armAllow: ['launch_bundle_dom'], pruneInactiveArms: true, trendFactors: {} }], { gateId: 'launch_bundle_dom' }));
    ops.push(mkEval('js_row_dev_partial_retainPct', [cleanSnap(), { armAllow: ['mm_dev_partial_sell'], pruneInactiveArms: true, trendFactors: { devSelfBuySupplyPct: 10, devHoldSupplyPct: 7.5 } }], { gateId: 'mm_dev_partial_sell' }));
    ops.push(mkEval('js_row_wash_inf', [cleanSnap(), { armAllow: ['wash_wallet_cluster'], pruneInactiveArms: true, trendFactors: { buyCountRatioPct: Infinity, washWalletCount: Infinity } }], { gateId: 'wash_wallet' }));
    ops.push(mkEval('js_row_holder_shrink_delta', [cleanSnap({ ticks: (() => {
        const arr = [];
        for (let i = 0; i < 5; i++) arr.push({ dt: 1 + i, side: 'BUY', bnb: 0.05, tok: 100, wallet: `0xh${i}`, priceBnb: 1 + i * 0.1, block: 1 });
        arr.push({ dt: 10, side: 'BUY', bnb: 0.05, tok: 100, wallet: '0xh5', priceBnb: 2, block: 2 });
        for (let i = 0; i < 5; i++) arr.push({ dt: 11, side: 'SELL', bnb: 0.05, tok: 100, wallet: `0xh${i}`, priceBnb: 1.5, block: 3 });
        return arr;
    })() }), { armAllow: ['high_hold_holder_shrink'], pruneInactiveArms: true, trendFactors: {} }], { gateId: 'high_hold_holder_shrink' }));
    // 门行 value 的 null/undefined 渲染（d 输出 '-'）：e.g. split_buy with NaN? value uses sharePct? include
    ops.push(mkEval('js_row_prior_null_reason', [{ ticks: [{}] }, { armAllow: ['prior_buyers_gone'], pruneInactiveArms: true, trendFactors: {} }], { gateId: 'prior_buyers_gone' }));
    ops.push(mkEval('js_row_prior_unassessed', [{ ticks: [] }, { armAllow: ['prior_buyers_gone'], pruneInactiveArms: true, trendFactors: {} }], { gateId: 'prior_buyers_gone' }));

    // 坏输入 TypeError 契约
    const badOps = [];
    badOps.push(mkFull('bad_eval_null_snapshot', [null]));
    badOps.push(mkFull('bad_eval_undefined_snapshot', [undefined]));
    badOps.push(mkFull('bad_eval_null_opts', [cleanSnap(), null]));
    badOps.push(mkFull('bad_eval_undefined_snapshot_opts', [undefined, {}]));
    badOps.push(mkFull('bad_eval_default_null', [null, undefined]));
    badOps.push(mkFull('ok_eval_clean_no_opts', [cleanSnap()]));
    badOps.push(mkFull('ok_eval_clean_undefined_opts', [cleanSnap(), undefined]));
    badOps.push(mkFull('ok_eval_clean_null_trendFactors', [cleanSnap(), { trendFactors: null }]));
    badOps.push(mkFull('ok_eval_empty_snapshot', [{}]));
    badOps.push(mkFull('ok_eval_armallow_empty', [cleanSnap(), { armAllow: [] }]));
    badOps.push(mkFull('ok_eval_armadd_empty', [cleanSnap(), { armAdd: [] }]));
    badOps.push(mkFull('ok_eval_armallow_and_add', [cleanSnap(), { armAllow: [], armAdd: ['wash_wallet_cluster'], trendFactors: { buyCountRatioPct: 90, washWalletCount: 7 } }]));
    badOps.push(mkFull('ok_eval_armadd_empty_then_allow_null', [cleanSnap(), { armAllow: null, armAdd: ['wash_wallet_cluster'], trendFactors: { buyCountRatioPct: 90, washWalletCount: 7 } }]));
    badOps.push(mkFpCall('bad_judge_famous_null', 'judgeFamousDanger', [null]));
    badOps.push(mkCall('bad_act_stall_null', 'aj', 'judgeStallBurstWave', [null]));
    badOps.push(mkCall('bad_act_level_null', 'aj', 'judgeActLevel', [null]));
    badOps.push(mkCall('bad_act_level_opts_null', 'aj', 'judgeActLevel', [{}, null]));
    badOps.push(mkCall('bad_act_stall_opts_null', 'aj', 'judgeStallBurstWave', [{}, null]));
    badOps.push({ ...mkEval('bad_row_big_buyer_dumping_string_lastSellSec', [cleanSnap(), { trendFactors: { dumpingBuyerMaxBuyBnb: 2, dumpingBuyerLastSellSec: '1' } }]), jsOnly: true });
    badOps.push(mkFpCall('ok_arm_big_buyer_dumping_string_lastSellSec_no_throw', 'armMmBigBuyerDumping', [{ dumpingBuyerMaxBuyBnb: 2, dumpingBuyerLastSellSec: '1' }]));

    return finalizeFile({
        file: 'js_num_and_strings.json',
        module: 'richer-analysis::factor_checks::jsnum',
        jsModule: ['src/market-analysis/factor-pre-buy-check.js', 'src/market-analysis/act-judge.js'],
        description: 'JS 数值/字符串边界：toFixed 舍入平局/NaN/±Infinity/-0/1e±；numberToString 指数格式；ratio/parseFloat 舍入；门行 value 的 d()/toFixed/Infinity/NaN/百分比渲染；坏输入 TypeError 逐字（null/undefined snapshot、opts null）与关键默认值契约',
        fixtures: [
            logical('js_num_and_strings', 'JS number/string 与门行渲染实际值', '_test_gate_layer C / _test_mm_pure_pair_arm / spec §10.9',
                ops),
            logical('fp_bad_input_contract', 'evaluateFactorPreBuy null/undefined/opts null TypeError 与空 opts/空数组等价缺省', '_test_factor_prebuy_check A4/B6 / spec §2.1.1 §10.9 §12.2',
                badOps),
        ],
    });
}

// ══════════════════════════════════════════════════════════════════════
// 主流程 / index / 自检
// ══════════════════════════════════════════════════════════════════════
const OP_CATALOG = {
    'fp.versionConstants': '→ 版本常量与 GL2 路径集合（9 键）',
    'fp.gateRegistry': '→ GATE_ARM_CODES 全对象 + gateIds 119/armCodes 120/activationOnly 117/confirmGateSkip 12/cheatClass/regular/categories/categoryById/counts/hashes',
    'fp.gateRowOrderAndLabels': '→ 119 行 id 序 + rowIdsSha + id:label + rowLabelsSha + categoryCounts',
    'fp.probeExports': '{functions,constants,gateIds} → 导出 typeof/值、门 id 在场布尔、exportKeys（负例用）',
    'fp.evaluateFull': '{args:[snapshot,opts?]} → evaluateFactorPreBuy 完整 JSON（139 行门模板/famous/trace/rawHits）',
    'fp.evaluateSummary': '{args,snapshot/opts,gateId?,includeGateIds?,includeRows?,invariants?} → {pass,reason,version,arms,rawHits,famous,trace,gateCount,hasArmClass,armClass[,gateIds,row,invariants]}',
    'fp.callExport': '{fn,args} → 调用 factor-pre-buy-check.js 导出的纯函数（judgeFamousDanger/priorBuyersStats/arm*/holderShrinkStats/lastMinBuyStatsAll/filterArmsByClass/gateActivated/保留 judge）',
    'fp.onlyHitsOrder': '→ 117 臂 onlyHits 顺序（源码 onlyHits 字面量+追加 if-push 解析，集合==ACTIVATION_ONLY）',
    'fp.orders': '→ {registryOrder, onlyHitsOrder, gateRowOrder, confirmGateSkip, activationOnly, counts}',
    'fp.pruneMatrix': '{policies:[{id,policy}]} → 29 policy × 5 帧 prune false/true 对照 + allInvariantOk',
    'fp.evaluateBatch': '{cases:[{args:[snapshot,opts]}]} → 批量投影 {pass,reason,version,arms,rawHits,famousBranch,traceFam,gateCount,gatesDigest,invariantOk} + digestAll',
    'fp.stripConfirmGateSkipArms': '{policy} → {result,sameRef,originalUnchanged,beforeCount,afterCount}',
    'js.numProbe': '{kind,value|a,b,digits} → toFixed/numberToString/numberToFixedRoundTrip/ratioToFixed/parseFloatRatio/parseFloatToFixed/divide 真实 JS 值',
    'js.callExport': '{module:fp|fr|gl|mr|aj|as|bpm|cca|ptr, fn, args} → 调用任意纯函数导出（async resolveModules 会 await；抛错→$jsThrow）',
    'act.constants': '→ {ACT_JUDGE_VERSION,LINES 28 键,lineKeys,lineCount,ACT_STAGE_HOT_MIN_ATH_VS_PCT}',
    'act.routeBatch': '{cases:[{args:[...]}]} → actFrontRoute 批量结果 + uniquePaths + count',
    'fr.constants': '→ CF1/AF3/BPF3 + factorModel 值 + 导出键集',
    'policy.registry': '→ 29 条 POINT_TYPES {id,active,label,condition,policy}',
    'policy.table': '{policies?} → 每 policy {activation,usage,engineFpOpts,activatedGateIds,activatedGateCount}',
    'policy.dormant': '→ 全注册表零激活门/臂清单（dormant）+ armAllow 可激活校验 + policy 残留惰性名（inertPolicyNames：act_low/arb_bot_holdings/oversell_residual）',
    'policy.probeType': '{typeId,snapshot,trendFactors,prune,decide} → engineFpOpts + FP 摘要（含 gateIds）+ 可选 decideGateLayer 摘要',
    'bp.buildObservation': '{answers,anchors} → buy-point-result-mapper.buildBuyPointObservation 完整观测',
    'svc.stallRestart': '{derived} → evaluateStallRestart（tpa-sell owner；仅服务 prebuilt 接线参考）',
    'svc.cheatGateBuyPoint': '{config,calls[],depsSpec:{factorMode,factorJudge:default|throw,factorJudgeResult}} → CheatCheckService 实例 gateBuyPoint 多调用结果 + stats + logs + dbTables + state 尺寸 + factorMode + version',
    'svc.cheatActFrontPrebuilt': '{config,prebuilt,call:default|method,methodArgs,depsSpec} → evaluateActFront(prebuilt) 或 _actFrontFactorFromPrebuilt 结果 + stats + routed + logs + dbTables',
    'svc.cheatActFrontChain': '{config,tokenAddress,tokenMeta,context,opts,depsSpec:{pullMode:rows|throw|few,rows,throwMessage,failUntil}} → evaluateActFront 因子 chain 结果 + stats + routed + logs + dbTables',
    'svc.bpPrepareGateLayer': '{config,tokenAddress,tokenMeta,context,optsSpec:{mode:absent|null|rows|partial|few|custom,rows,capped}} → prepareGateLayer 投影 + stats + logs + dbTables',
    'svc.bpEvaluateFactorBp': '{config,tokenAddress,tokenMeta,context,rows,opts,prebuiltMode} → prepareGateLayer + evaluateFactorBp 结果 + stats + logs + dbTables + inserts + factorMode + version',
    'svc.bpFactorModeDefault': '→ BuyPointCheckService 缺省 factorMode/version/enabled',
    'svc.cheatFactorModeDefault': '→ CheatCheckService 缺省 factorMode/version/enabled',
    'gl.decideMatrixBatch': '{} → 80,660 组字典压缩投影 {count,preps,policies,fpNames,afNames,cheatNames,bpNames,dictionaries:{reasons,primaryCodes,sectionStatuses},tupleSchema,tuples,sectionsDigestAll}',
    'gl.decideSummary': '{input} → decideGateLayer 摘要 {pass,primary,reason,statuses,statusUpdate,faProjection,writeBpRow,t189SbwBurst,skipCheat,gateRowIds,sectionsDigest}',
    'gl.cheatCompactProbe': '{input} → {pass,skipCheat,cheatCheck,primary}（cheatCheck.computed 录制 compactCheatComputed 两分支）',
    'gl.callExport': '{fn,args} → gate-layer.js 导出（decideGateLayer 完整/buildGateLayerRows/buildGateLayerSection/resolveGateActivation/gateUsage/cheatGateInfo/gateLayerBpPlan/fpEffectivePass/summarizeGateLayer/stuffingEqWallets）',
    'mr.meta': '→ MODULE_NAMES/FACTOR_GENERATION_KEY/listModuleVersions/isFactorGeneration 真值表/exportKeys',
};

const RUST_BOUNDARY_TYPES = {
    JsVal: 'fixture 输入输出经 core-fixture-codec：$jsNumber(NaN/±Infinity/-0)、$jsUndefined、$jsSet、$jsMap、$jsThrow{name,message}；缺失键不出现（缺失≠null≠undefined）。',
    FpSnapshot: 'buyDerived.{activity,famousTraces,launchSquad,chg30Pct,exactEqualBlockMaxWallets}、cheatDerived.totalBuyBnb/burstPreSeg*、ticks[{dt:int|null,side,bnb,tok,wallet,se,tr,priceBnb,outlier}]、capped 布尔；用 typed f64 保留 NaN/±Inf/-0。',
    FpTrendFactors: '有序对象（缺键/显式 null/undefined 三分）；数值按 f64（含非有限）。快照与因子表均不得被 evaluate 修改。',
    FpVerdict: '{pass,reason,version,famous{hit,branch,reason,trace},arms,armClass?(仅 cheat 时),gates[GateRow],rawHits,trace{fam}}；键序敏感，可选键 armClass 缺省不出现。',
    GateRow: '{category,id,label,value:string|number|null,line,hit:bool,code:string|null,activated:bool,blocked:bool,source:"gate",group:"fp"}；多码门 build 中间态 hitCode 在 finalize 时移除。',
    GateLayerDecision: '{pass,primary:{gate,code}|null,reason:string|null,sections:{factorCheck,tpaGate,actFrontGate,cheatCheck,buyPoint},statusUpdate:{message,reason}|null,faProjection:{blocked,reason}|null,writeBpRow,t189SbwBurst,skipCheat,prep}；sections.factorCheck.gates 含 FP 激活行+TPA/AF/cheat/BP 门行原序。',
    GateLayerInput: '{activation(必), prep, fp, tpa?, af, cheat, bp, passLevels?, trendFactors?}；fp 必须为 service 包装 {status:"assessed",...} 形状；tpa/af/cheat/bp 可为 null 或非 assessed 形状。',
    PolicyActivation: '{fp:"skip"|"cheatOnly"|"all", fpExempt:string[], fpActiveArms:string[], tpa:"active"|"skip", af:"pass"|"active", cheat:"skip"|"active", cheatRuleset, bp:"skip"|"stuffingOnly"|"full"} 键序固定。',
    ActDerived: 'act-judge 输入 derived 全数值锚（缺键/null/非数/NaN/±Inf 经 num()→null；字符串不强制转换）。',
    ActRoute: 'actFrontRoute(act, burst, wash, coldStage=false, stallRestart=false) → 7 个字符串之一；默认仅对 undefined 生效，真值按 JS truthiness。',
    AfPrebuilt: 'CheatCheckService._actFrontFactorFromPrebuilt(prebuilt): prebuilt.pull.anchorTickCount 与 prebuilt.snapshot.cheatDerived；服务配置 minTicks/cheatCheck.gate.actStageColdExempt。',
    ModuleRegistry: 'MODULE_NAMES 5；listModuleVersions 5 键；resolveModules 按 Object.entries 插入序逐个 assertModuleKey + 异步 resolve（v1 Jev ESM 动态 import）。',
    Gate0Table: 'runtime_v1_gate_table 顶层在 module_registry.json 的 specAuthoritativeTables（非 JS oracle）；inputs/值均 codec 编码；key=字符串值 or null。',
    Errors: '纯函数抛错以 $jsThrow{name:"TypeError"|"Error",message} 逐字锁定（evaluateFactorPreBuy(null/undefined/opts=null)；resolveModules 形状/未知模块/版本键；judgeStallBurstWave(null) 等）。',
};

const INJECTION_CONTRACTS = {
    services: {
        dbClient: '假 PostgREST 客户端（from(table).select/eq/lte/order/limit 返回 Promise<{data,error}>；insert 记录行并返回 {error:null 或 insertError}）；零网络。',
        logger: '捕获 logger.{info,warn,error,debug}(tag, service, msg) 到 logs[{level,args}]；服务 _log 以 member call 调用保持 receiver。',
        now: 'deps.now = () => FIXED_NOW (1700000000000)；购买期 op 同时临时冻结 global.Date.now 并在 finally 恢复。',
        loadLlm: 'neverLlm（因子代路径不得调用，调用即抛 Error("因子代不应加载 Jev / LLM 模块")）。',
        'deps.pullTicks': 'svc.cheatActFrontChain / svc.bpPrepareGateLayer / svc.bpEvaluateFactorBp 按 declarative pullMode 注入 (token, anchorMs)=>{rows,anchorTickCount,capped,partial?}；throw 模式注入抛错。',
        'cheat deps.factorJudge': 'depsSpec.factorJudge="throw" → 抛错；depsSpec.factorJudgeResult → 固定返回对象；缺省真实 judgeCheatFactor。',
        'cheat deps.actFrontFactorJudgeFull': 'depsSpec.actFrontFactorJudgeThrow=true → 抛错；缺省真实 judgeActFrontFactorFull。',
        'cheat 内部冷却': 'svc.cheatActFrontChain depsSpec.failUntil → 直接写入 svc._failUntil(token,value) 以录制 cooldown 短路（仅测试注入，不改生产语义）。',
        'bp arbBotWallets': 'deps.arbBotWallets=new Set() 避免构造期查库；prepareGateLayer 断言 dbTables=[]。',
    },
    cacheState: '零跨用例共享可变状态：每 op 新建 service/fakeDb/logger；纯函数模块只读常量。',
    clock: 'TZ=UTC；FIXED_NOW=1700000000000（2023-11-14T22:13:20.000Z）；确定性重放 + --check 字节比对。',
};

function buildIndex() {
    const files = ALL_FILES.map(({ file, raw, text }) => ({
        file,
        module: raw.module,
        bytes: Buffer.byteLength(text, 'utf8'),
        sha256: sha256(text),
        fixtureSha256: raw.fixtureSha256,
        fixtureIds: raw.fixtures.map((f) => f.id),
        opCount: raw.fixtures.reduce((a, f) => a + f.ops.length, 0),
        expectCount: raw.expectIds.length,
        expectIds: raw.expectIds,
        jsOnlyExpectIds: raw.jsOnlyExpectIds,
    }));
    const totalBytes = ALL_FILES.reduce((a, f) => a + Buffer.byteLength(f.text, 'utf8'), 0);
    const totalOps = files.reduce((a, f) => a + f.opCount, 0);
    const totalExpect = files.reduce((a, f) => a + f.expectCount, 0);
    const logicalCount = files.reduce((a, f) => a + f.fixtureIds.length, 0);
    const logicalFixtureIds = files.flatMap((f) => f.fixtureIds);
    const jsOnly = {};
    for (const f of files) if (f.jsOnlyExpectIds.length) jsOnly[f.file] = f.jsOnlyExpectIds;
    const mrRaw = ALL_FILES.find((f) => f.file === 'module_registry.json').raw;
    const gate0 = mrRaw.specAuthoritativeTables.runtime_v1_gate_table;
    const index = {
        schemaVersion: 1,
        generatedBy: GENERATED_BY,
        baselineCommit: BASELINE_COMMIT,
        nodeVersion: process.version,
        spec: SPEC_REL,
        specSha256: SPEC_SHA256,
        sourceSha256: SOURCE_SHA256,
        clock: { tz: 'UTC', frozenNowMs: H.FIXED_NOW, note: '服务层 op 冻结 Date.now；纯函数模块零时钟' },
        encoding: {
            codec: 'scripts/rust-parity/core-fixture-codec.cjs',
            conventions: '$jsNumber: NaN/Infinity/-Infinity/-0；$jsUndefined；$jsSet；$jsMap；$jsThrow{name,message}；缺失键≠null',
        },
        harness: 'scripts/rust-parity/m3-factor-checks-harness.cjs',
        directoryConvention: { chosen: 'rust/fixtures/analysis/factor-checks/' },
        fileCount: files.length,
        fixtureCount: logicalCount,
        logicalFixtureCount: logicalCount,
        logicalFixtureIds,
        totalOps,
        totalExpectIds: totalExpect,
        totalBytes,
        jsOnlyExpectIdsByFile: jsOnly,
        files,
        opCatalog: OP_CATALOG,
        rustBoundaryTypes: RUST_BOUNDARY_TYPES,
        injectionContracts: INJECTION_CONTRACTS,
        specAuthoritativeTables: {
            'module_registry.json/runtime_v1_gate_table': {
                source: gate0.source,
                caseCount: gate0.cases.length,
                authoritativeImplementation: gate0.authoritativeImplementation,
                note: '非 JS oracle；仅此项为 spec 权威手写期望（QA r3）。其余所有 expect 均由真实 JS 执行录得。',
            },
        },
        notRecordedHere: {
            holder_concentration: 'holder-concentration-factor.js 归 richer-fa T4h / richer-core fa_shared_constants（core fixture 已录），本目录不重复。',
            stall_restart_full: 'stall-restart.js 全量判据归 tpa-sell-gate spec §3.6.5（tpa-sell fixtures 已覆盖）；本目录仅经 svc prebuilt 消费其 hit 结果。',
            tpa_gate_full: 'TPA conviction/gate 判据与 buildTpaGateRow 行模板归 tpa-sell-gate spec；本目录仅录 gate-layer 注入 TPA 行的输出与 TPA 分支决策。',
            cheat_gate_grade: 'cheat-grade.js 规则集/通道/黄金集归 cheat-analysis spec；本目录只消费 gradeObservation/levelsFromObservation 的 CF1 空观测产物与 gate-layer 结果。',
            buy_point_full: 'BuyPointCheckService 全链/BP snapshot 归 buy-point-analysis spec；本目录只录 evaluateFactorBp 因子分支与 BPF3 应答器 + mapper 下游。',
            resolve_strategy_pack: 'richer-strategy T2 已有 strategy fixtures / point_type_routing_spec E1（v1 合法解析 disabledLegs=[16,19]）；本文件的 pure_resolver_parity 仅锁 module-registry.js 导出。',
            af1_jev_old_chain: 'CheatCheckService 旧 AF1 Jev 链（v1，不迁）的 read_error/fail_open 路由文案不在因子代路径范围；本目录 fr_service_factor_paths 只按 spec §3.5.4 录因子代 assess/Fail 文案（factorMode=true）。',
            baseline_red_tests: 'spec §11.2 基线 27 红例为陈旧断言，不作为 oracle；本目录全部按当前 JS 源码真实执行录制。',
        },
        specGapsAndNotes: [
            'GATE_ARM_CODES 119 门 / 120 臂码；matrix gateArms.codes 119 项错含 4 门 id 缺 5 臂码（spec §0.2）；本目录用真实 GATE_ARM_CODES 值（120 臂码）与 gateIds（119）两套并列。',
            'REGULAR_ARM_CODES 未导出：fixture 的 regularArmCodes 由 GATE_ARM_CODES 全子码 − ACTIVATION_ONLY_ARM_CODES 同式派生（与 JS L3386 一致）。',
            'onlyHits 顺序非 JS 导出：按 spec §10.2 解析源码 onlyHits 字面量 + 后续 if-push（16 行）并用 JS 断言 117 唯一且集合==ACTIVATION_ONLY_ARM_CODES；其余顺序为 JS 运行时对象/求值结果。',
            'compactCheatComputed 未导出：按 spec §4.4/§10.6 仅通过 decideGateLayer 的 sections.cheatCheck.computed 两分支（not_reached / skipped_by_act_front）录制；未直接调用内部函数。',
            'gl_decide_matrix 的 fp 状态是 JS FP 真实输出投影（仅保留 activated===true 行，因 decideGateLayer 只消费 activated 行）；录制器额外校验 compact 与完整 fp 状态 80,660 组 sectionsDigestAll 逐位一致（见 harness gl.decideMatrixBatch）。',
            'matrix 37 policy 为 29 注册表 + 8 自定义且不含 tpa active（spec §4.8）；tpa active 仅出现在 gl_policy_resolution 与 gl_decide_matrix_samples。',
            'gate-layer 行内 TPA 行由 tpa-gate.buildTpaGateRow 产出；Rust 按 spec §4.7 注入 builder，本目录只录输出行（不复制判据）。',
            '_actFrontFactorChain 的 cooldown 路径在服务链内只读取 _failUntil（因子链本身不写该 Map）；fixture 通过测试注入 depsSpec.failUntil 写入 private Map 触发真实短路分支，并在 injectionContracts 标注。',
            '_actFrontFactorFromPrebuilt 异常路径用 direct method + null prebuilt 真实触发 catch（TypeError 文案由 JS 给出）；BP evaluateFactorBp chain_error 路径日志含 e.stack（本机路径）故未录制该异常路径，避免路径泄漏；该分支归 buy-point-analysis 服务 owner。',
            'js_num_and_strings 的 toFixed 平局按 JS IEEE-754/规范实现直接录实际字符串（例如 1.005.toFixed(2) 受二进制表示影响），Rust 须用 jsnum::to_fixed 逐位复刻。',
            '发现 JS quirk（spec §2.1.2“字符串/布尔/对象输入 typeof 检查失败→hit=false不抛错”与 §12.2“buildFactorGates 不抛”不完全成立）：trendFactors 中 dumpingBuyerMaxBuyBnb 为有限正数且 dumpingBuyerLastSellSec 为非 number 非 null（字符串/布尔）时，armMmBigBuyerDumping 原样回填 lastSellSec，buildFactorGates 行模板 bd.lastSellSec.toFixed(1) 抛 TypeError；已录 bad_row_big_buyer_dumping_string_lastSellSec 并标 jsOnly（DIV-M3-factor-checks-001），fuzz 该键避开坏类型，其余字符串/布尔键仍保留。',
            'evaluateFactorPreBuy 坏输入 TypeError message 含 V8 措辞（Cannot read properties of null/undefined (reading ...)）；Rust 按 spec §2.1.1/§12.2 映射为等价 JsTypeError/Err，服务层 catch fail-open。',
            'llm/cheat-questions.mjs、llm/buy-point-questions.mjs 参与 module-registry v1 解析（D3.81/AF1/BP69）；Gate 0 运行时拒绝归 richer-strategy gate0.rs（非本目录 JS 行为）。',
        ],
        validation: {
            replay: '每个逻辑 fixture 的 ops 编码→解码→重跑 expect 逐键（含键序）一致',
            determinism: 'node record-m3-factor-checks-fixtures.cjs --check 重算并与落盘逐字节比对',
            pathLeak: '已断言 fixture/index 文本不含本机绝对路径前缀',
            encoding: 'ops/expect 经 core-fixture-codec.validateEncoded',
        },
    };
    return index;
}

async function buildAll() {
    ALL_FILES.length = 0;
    GLOBAL_EXPECT_IDS.clear();
    await buildRegistryConstantsFile();
    await buildOrdersAndHashesFile();
    await buildArmsBoundaryFile();
    await buildSpecialArmsFile();
    await buildActivationModesFile();
    await buildFuzzFile();
    await buildRespondersFile();
    await buildGateLayerFile();
    await buildModuleRegistryFile();
    await buildPolicyActivationFile();
    await buildJsNumFile();
    const index = buildIndex();
    const indexText = serializeDoc(index);
    assertNoPathLeak(indexText, 'index.json');
    validateEncoded(index, 'index.json');
    return { files: ALL_FILES.map((f) => ({ file: f.file, text: f.text, raw: f.raw })), index, indexText };
}

async function main() {
    const check = process.argv.includes('--check');
    const { files, index, indexText } = await buildAll();
    if (check) {
        let mismatch = 0;
        for (const f of files) {
            const p = path.join(OUT_DIR, f.file);
            const existing = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
            if (existing !== f.text) { console.error(`MISMATCH ${f.file}`); mismatch++; }
        }
        const idxPath = path.join(OUT_DIR, 'index.json');
        const existingIdx = fs.existsSync(idxPath) ? fs.readFileSync(idxPath, 'utf8') : null;
        if (existingIdx !== indexText) { console.error('MISMATCH index.json'); mismatch++; }
        if (mismatch) process.exit(1);
        console.log(`OK --check：${files.length} files + index 字节一致（${index.totalOps} ops / ${index.totalExpectIds} expectIds / ${index.totalBytes} bytes）`);
        return;
    }
    fs.mkdirSync(OUT_DIR, { recursive: true });
    for (const f of files) {
        const p = path.join(OUT_DIR, f.file);
        if (fs.existsSync(p)) {
            const old = fs.readFileSync(p, 'utf8');
            if (old !== f.text) console.log(`  update ${f.file}`);
        }
        fs.writeFileSync(p, f.text, 'utf8');
    }
    fs.writeFileSync(path.join(OUT_DIR, 'index.json'), indexText, 'utf8');
    console.log(`已写 ${files.length} files + index.json → ${path.relative(ROOT, OUT_DIR)}`);
    console.log(`合计：${index.totalOps} ops / ${index.totalExpectIds} expectIds / ${index.fileCount} files / ${index.logicalFixtureCount} logical fixtures / ${index.totalBytes} bytes`);
    for (const f of index.files) {
        console.log(`  ${f.file}: fixtures=${f.fixtureIds.length} ops=${f.opCount} expectIds=${f.expectCount} bytes=${f.bytes} sha=${f.sha256.slice(0, 12)}…`);
    }
}

if (require.main === module) {
    main().catch((e) => {
        console.error(e && e.stack ? e.stack : e);
        process.exit(1);
    });
}

module.exports = { buildAll };
