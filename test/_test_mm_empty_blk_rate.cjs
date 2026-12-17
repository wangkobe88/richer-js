#!/usr/bin/env node
/**
 * T372 强势做市币无空块因子 `emptyBlkRateSinceMcap11Pct` 单测——零 DB 零网络。
 *
 * 用户裁定（2026-12-17）：「强势做市币……主要希望捕获那种在内盘停留极短，一下子拉盘出内盘的币，
 * 强势做市币几乎没有空块」+「mcap ≥ 11 BNB，空块率 ≤60%，尽量降低误伤」。
 * 口径：锚定首个块末市值 ≥11 BNB 的有交易块 → 最新有交易块；空块数=相邻有交易块块号差−1 之和；
 * 空块率=100×空块数÷块跨度（最新块号−锚定块号+1）；未达 11 BNB / totalSupply 缺 / 链不足 2 块 /
 * 锚定后跨度 <8 块 → null。
 *
 * T372 修订（2026-12-18 用户裁定「这个门只能针对 强势做市币」）：筛除逻辑不再写进强势做市币点位类型
 * condition / 主包 P20（分类期过滤会改判到后续类型、波及普通做市币等），改显式激活因子门臂
 * `mm_empty_blk_rate`（FP115：emptyBlkRateSinceMcap11Pct > 60，null/缺席 fail-open）——
 * 仅 market_maker_rhythm_pit.policy.factorCheckArmActivate 激活；分类判据回到 PT220 原文。
 *
 *   A. 因子公式与 null 语义（边界 11 BNB、跨度 8、空块计数；案源 0xdfe1661a 实形 = 67.57）
 *   B. FA 全量 / 子集快速路径逐键一致 + getFactorKeys + TRIGGER_CHEAP_KEYS + FactorBuilder 透传
 *   C. 门臂注册 / 版本锁 / 激活方唯一=强势做市币 / 注册表与主包条件不再含键
 *   D. 分类行为不受门臂影响：67.57 仍归强势做市币
 *   E. 门层真值表与激活面：强势做市币 >60 拒、≤60/null/缺键过；其它类型不激活该臂
 *
 * 用法：node test/_test_mm_empty_blk_rate.cjs
 */
'use strict';

const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const GL = require(path.join(ROOT, 'src/trading-engine/core/gate-layer.js'));
const { PACK_DEFINITION: PACK } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
const { buildFactorValuesForTimeSeries } = require(path.join(ROOT, 'src/trading-engine/core/FactorBuilder.js'));

let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; console.log(`  ✅ ${name}`); }
    catch (e) { fail++; console.log(`  ❌ ${name}: ${e.message}`); }
}
const FAKE_LOGGER = { info() {}, warn() {}, error() {}, debug() {} };
const KEY = 'emptyBlkRateSinceMcap11Pct';
const newFA = () => new FA({}, FAKE_LOGGER);

function mkChain(blksPrices, supply = 1e9) {
    return {
        _tradedBlockPrices: blksPrices.map(([b, p]) => ({ blockNumber: b, ts: b * 450, price: p })),
        totalSupply: supply,
    };
}
const rate = (chain, supply) => newFA()._emptyBlkRateSinceMcapAnchorPct(mkChain(chain, supply));

console.log('A. 因子公式与 null 语义');
check('A1 链不足 2 块 / 缺链 → null', () => {
    assert.strictEqual(rate([]), null);
    assert.strictEqual(rate([[100, 2e-8]]), null);
    assert.strictEqual(newFA()._emptyBlkRateSinceMcapAnchorPct({ totalSupply: 1e9 }), null);
});
check('A2 totalSupply 缺失/0 → null', () => {
    assert.strictEqual(rate([[100, 2e-8], [101, 2e-8], [102, 2e-8], [103, 2e-8], [104, 2e-8], [105, 2e-8], [106, 2e-8], [107, 2e-8]], 0), null);
    assert.strictEqual(rate([[100, 2e-8], [101, 2e-8], [102, 2e-8], [103, 2e-8], [104, 2e-8], [105, 2e-8], [106, 2e-8], [107, 2e-8]], null), null);
});
check('A3 从未达到 11 BNB（10.99 亦不到）→ null', () => {
    const ch = [[100, 1.099e-8], [101, 1.099e-8], [102, 1.099e-8], [103, 1.099e-8], [104, 1.099e-8], [105, 1.099e-8], [106, 1.099e-8], [107, 1.099e-8], [108, 1.099e-8]];
    assert.strictEqual(rate(ch), null);
});
check('A4 恰 11 BNB 计为锚定（>= 边界）；全连续块空块率=0', () => {
    const ch = [];
    for (let b = 100; b <= 108; b++) ch.push([b, b === 100 ? 1.100e-8 : 5e-9]);
    assert.strictEqual(rate(ch), 0);
});
check('A5 锚定后跨度 <8 块 → null（防短样本误伤）；恰 8 块出值', () => {
    // 锚定在块 100，最新块 106 → span=7 → null
    const ch7 = [[100, 1.2e-8], [101, 5e-9], [102, 5e-9], [103, 5e-9], [104, 5e-9], [105, 5e-9], [106, 5e-9]];
    assert.strictEqual(rate(ch7), null);
    // 最新块 107 → span=8：块 100..107 中有交易块 100/103/107 → gaps 3,4 → empty=2+3=5 → 62.5
    const ch8 = [[100, 1.2e-8], [103, 5e-9], [107, 5e-9]];
    assert.strictEqual(rate(ch8), 62.5);
});
check('A6 只有锚定块之前的空块不计；锚定取首个 ≥11 BNB 块（早于锚定的大 mcap 不存在）', () => {
    // 块 90..99 稀疏但 mcap<11；块 100 首达 11；100..107 连续 → empty=0
    const ch = [[90, 5e-9], [95, 5e-9], [99, 5e-9], [100, 1.1e-8], [101, 1.1e-8], [102, 1.1e-8], [103, 1.1e-8], [104, 1.1e-8], [105, 1.1e-8], [106, 1.1e-8], [107, 1.1e-8]];
    assert.strictEqual(rate(ch), 0);
    // 后续跌回 11 以下不改变锚定块
    const ch2 = [[100, 1.1e-8], [101, 5e-9], [104, 5e-9], [107, 5e-9]];
    // gaps 1,3,3 → empty 0+2+2=4 / span 8 → 50
    assert.strictEqual(rate(ch2), 50);
});
check('A7 案源 0xdfe1661a 实形：锚定块 67（11.85 BNB）→ 跨度 37、空块 25 → 67.57（>60）', () => {
    const closes = [
        [66, 6.881119744e-9], [67, 11.845078326e-9], [68, 12.236364085e-9], [71, 9.338884015e-9],
        [81, 8.474665287e-9], [88, 7.210e-9], [92, 7.507712888e-9], [93, 11.49e-9],
        [94, 12.66e-9], [95, 12.26e-9], [97, 13.33e-9], [98, 13.55e-9], [103, 12.12e-9],
    ];
    assert.strictEqual(rate(closes), 67.57);
});
check('A8 同块多笔去重口径：链本身就是 distinct 块链，不含同块重复块号', () => {
    // 块 100..107 全部有交易 → 0%；若退化为 tick 级同块多笔也不会改变（链结构保证）
    const ch = [];
    for (let b = 100; b <= 107; b++) ch.push([b, 1.2e-8]);
    assert.strictEqual(rate(ch), 0);
});

console.log('B. FA 发射面（全量 / 子集快速路径一致 + 键集 + 透传）');
{
    const fa = newFA();
    const state = fa._createEmptyState('T372_ADDR', 1000);
    state.totalSupply = 1e9;
    state._tradedBlockPrices = mkChain([[100, 1.2e-8], [103, 5e-9], [107, 5e-9]])._tradedBlockPrices;
    const now = 1000 + 5000;
    check('B1 全量 _buildFactorMap 发射该键且值=62.5', () => {
        const full = fa._buildFactorMap(state, now);
        assert.strictEqual(full[KEY], 62.5);
    });
    check('B2 子集快速路径 _buildSubsetFactorMap 与全量逐值 Object.is', () => {
        const full = fa._buildFactorMap(state, now);
        const sub = fa._buildSubsetFactorMap(state, now, new Set([KEY]));
        assert.deepStrictEqual(Object.keys(sub), [KEY]);
        assert.ok(Object.is(sub[KEY], full[KEY]), `${sub[KEY]} vs ${full[KEY]}`);
    });
    check('B3 buildTriggerFactorMap（已注册 state、neededKeys 仅本键）走子集且值与全量一致', () => {
        fa._states.set('T372_ADDR', state);
        const sub = fa.buildTriggerFactorMap('T372_ADDR', now, new Set([KEY]));
        assert.strictEqual(sub[KEY], 62.5);
    });
    check('B4 getFactorKeys 收录本键；TRIGGER_CHEAP_KEYS 收录本键', () => {
        assert.ok(newFA().getFactorKeys().has(KEY));
        assert.ok(FA.TRIGGER_CHEAP_KEYS.includes(KEY));
    });
    check('B5 FactorBuilder 时序快照透传本键（未在白名单也全量透传）', () => {
        const snap = buildFactorValuesForTimeSeries({ [KEY]: 67.57 });
        assert.strictEqual(snap[KEY], 67.57);
    });
}

console.log('C. 门臂注册 / 版本锁 / 激活方唯一=强势做市币');
const mmType = R.POINT_TYPES.find((t) => t.id === 'market_maker_rhythm_pit');
const p20 = PACK.buyLegs.find((l) => l.priority === 20);
const CLAUSE = '(emptyBlkRateSinceMcap11Pct IS NULL OR emptyBlkRateSinceMcap11Pct <= 60)';
const ARM = 'mm_empty_blk_rate';
check('C1 版本 PT224 / FP114；门臂常量与真值表（null/缺席/60 不命中，60.01/67.57 命中）', () => {
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT229');
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP118');
    assert.strictEqual(FP.MM_EMPTY_BLK_RATE_MAX_PCT, 60);
    assert.deepStrictEqual(FP.armMmEmptyBlkRate({ emptyBlkRateSinceMcap11Pct: null }), { hit: false, emptyBlkRateSinceMcap11Pct: null });
    assert.deepStrictEqual(FP.armMmEmptyBlkRate({}), { hit: false, emptyBlkRateSinceMcap11Pct: null });
    assert.deepStrictEqual(FP.armMmEmptyBlkRate({ emptyBlkRateSinceMcap11Pct: 'x' }), { hit: false, emptyBlkRateSinceMcap11Pct: null });
    assert.deepStrictEqual(FP.armMmEmptyBlkRate({ emptyBlkRateSinceMcap11Pct: 60 }), { hit: false, emptyBlkRateSinceMcap11Pct: 60 });
    assert.deepStrictEqual(FP.armMmEmptyBlkRate({ emptyBlkRateSinceMcap11Pct: 60.01 }), { hit: true, emptyBlkRateSinceMcap11Pct: 60.01 });
    assert.deepStrictEqual(FP.armMmEmptyBlkRate({ emptyBlkRateSinceMcap11Pct: 67.57 }), { hit: true, emptyBlkRateSinceMcap11Pct: 67.57 });
});
check('C2 注册三件：显式激活臂集末位 / 门码表末位 [本臂] / 类别=活跃度流动性', () => {
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-3)[0], 'mm_low_block_liquidity');
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-3)[0], 'mm_low_block_liquidity');
    assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'liquidity');
});
check('C3 激活方唯一=强势做市币（condition 与主包 P20 已撤销子句；其它类型一律不含本臂）', () => {
    const activators = R.POINT_TYPES.filter((t) => ((t.policy && t.policy.factorCheckArmActivate) || []).includes(ARM)).map((t) => t.id);
    assert.deepStrictEqual(activators, ['market_maker_rhythm_pit']);
    assert.deepStrictEqual(mmType.policy, {
        factorCheckArms: 'skip', factorCheckArmActivate: [ARM, 'mm_micro_bundle_streak', 'mm_first_block_small_bundle'], actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly',
    });
    assert.ok(mmType.condition && !mmType.condition.includes('emptyBlkRateSinceMcap11Pct'));
    assert.ok(!mmType.condition.endsWith(CLAUSE));
    assert.ok(p20);
    assert.strictEqual(p20.pointType, 'market_maker_rhythm_pit');
    assert.strictEqual(p20.condition, mmType.condition);
    assert.ok(!p20.condition.includes('emptyBlkRateSinceMcap11Pct'));
});
check('C4 注册表启动防线过 FA 真键集', () => {
    R.assertPointTypesValid(newFA().getFactorKeys());
});

console.log('D. 分类行为不受门臂影响');
const BASE = {
    tokenAgeSec: 12, actTotalBnb: 4, tradesPerSecSinceLaunch: 2, blockGapLe1Pct16: 90,
    bundle2WalletBnbSharePct: 70, launchBundleClusterSharePct: 20, currentVsLaunchPct: 150, minMaxBlockSpan: 12,
    tradedBlkCount: 20, firstBlockBuySupplyPct: 10,
    bundleBlockDensityPct: 70, firstBlockBuyAmountSharePct: 15, sinceLaunchTrades: 60,
    famousBuySharePct: 5, famousHoldSharePct: 3, famousLifetimeBuyN: 1, top1HolderSupplyPct: 5, top2HolderCircPct: 10,
    devSelfBuySupplyPct: 0, devHoldSupplyPct: 0,
};
check('D1 空块率 67.57 / 60.01 仍归强势做市币（分类判据无该键，门层负责拦）', () => {
    assert.strictEqual(R.classifyPointType({ ...BASE, emptyBlkRateSinceMcap11Pct: 67.57 }).type, 'market_maker_rhythm_pit');
    assert.strictEqual(R.classifyPointType({ ...BASE, emptyBlkRateSinceMcap11Pct: 60.01 }).type, 'market_maker_rhythm_pit');
    assert.strictEqual(R.classifyPointType({ ...BASE, emptyBlkRateSinceMcap11Pct: 0 }).type, 'market_maker_rhythm_pit');
    assert.strictEqual(R.classifyPointType({ ...BASE, emptyBlkRateSinceMcap11Pct: null }).type, 'market_maker_rhythm_pit');
});

console.log('E. 门层真值表与激活面');
function cleanSnapshot() {
    return {
        ticks: 40, anchorTickCount: 40, ageSec: 25,
        totalVolumeBnb: 12, totalBuyBnb: 8, totalSellBnb: 4, uniqueWallets: 25,
        derived: {
            pvp: { reason: null, bigBuyers: 5, retailOnly: false },
            activity: { level: 'high', branch: 'high_alive' },
            tail: { reason: null, branch: 'ok' },
            famous: { reason: null, branch: 'none' },
            launch: { dom: 10 },
            win60: { buys: 20, sells: 5, buyBnb: 5, sellBnb: 1 },
            win30: { buys: 12, sells: 3, buyBnb: 3, sellBnb: 0.5 },
            win120: { buys: 30, sells: 8, buyBnb: 7, sellBnb: 1.5, tpm: 30 },
        },
    };
}
const AF_RAW = { status: 'assessed', path: 'mid_full', act: 'mid', sbw: 'none', arm: null };
const CHEAT_RAW = { status: 'analyzed', grade: 'healthy', reasons: [], levels: { stallBurstWave: null }, model: 'factor@CF1' };
const BP_RAW = { status: 'assessed', assessment: { bucket: 'neutral', prob: null, rule: 'policy_stuffing_only' }, dimensions: null, anchors: null, model: 'BPF3', usage: null, stuffingEqWallets: 0 };
function runType(typeId, tf) {
    const type = R.POINT_TYPES.find((t) => t.id === typeId);
    const act = GL.resolveGateActivation(type.policy);
    const tp = { ...type.policy };
    const snapshot = cleanSnapshot();
    const fp = { status: 'assessed', ...FP.evaluateFactorPreBuy(snapshot, {
        ...(act.fp === 'skip' && act.fpActiveArms.length ? { armAllow: act.fpActiveArms } : {}),
        ...(act.fp !== 'skip' && act.fpActiveArms.length ? { armAdd: act.fpActiveArms } : {}),
        ...(tf ? { trendFactors: tf } : {}),
    }) };
    const prep = { ok: true, token: '0x' + 'ab'.repeat(20), snapshot, pull: { anchorTickCount: 40, capped: false, partial: false }, meta: {} };
    const dec = GL.decideGateLayer({ activation: act, prep, fp, af: AF_RAW, cheat: CHEAT_RAW, bp: BP_RAW });
    const row = (fp.gates || []).find((g) => g.id === ARM);
    return { act, fp, dec, row };
}
check('E1 强势做市币 armed：空块率 67.57 → 拒 factor_gate_mm_empty_blk_rate；门行 [命中, 激活, 拦]', () => {
    const r = runType('market_maker_rhythm_pit', { emptyBlkRateSinceMcap11Pct: 67.57 });
    assert.deepStrictEqual([r.act.fp, r.act.fpActiveArms], ['skip', [ARM, 'mm_micro_bundle_streak', 'mm_first_block_small_bundle']]);
    assert.deepStrictEqual([r.dec.pass, r.dec.primary], [false, { gate: 'fp', code: 'factor_gate_mm_empty_blk_rate' }]);
    assert.deepStrictEqual([r.row.hit, r.row.activated, r.row.blocked], [true, true, true]);
});
check('E2 强势做市币：60 / null / 缺键 → 过；门行 [未命中, 激活, 不拦]', () => {
    for (const v of [60, null, undefined]) {
        const r = runType('market_maker_rhythm_pit', v === undefined ? {} : { emptyBlkRateSinceMcap11Pct: v });
        assert.deepStrictEqual([r.dec.pass, r.dec.primary], [true, null]);
        assert.deepStrictEqual([r.row.hit, r.row.activated, r.row.blocked], [false, true, false]);
    }
});
check('E3 其它类型不激活本臂：同一帧 67.57 在普通做市币 / 早买待确认 / 后段做市 policy 下不拦（门行 activated=false）', () => {
    for (const id of ['market_maker_regular_pit', 'mm_early_confirm', 'market_maker_late_pit']) {
        const r = runType(id, { emptyBlkRateSinceMcap11Pct: 67.57 });
        assert.deepStrictEqual([r.dec.pass, r.dec.primary], [true, null], id);
        assert.deepStrictEqual([r.row.hit, r.row.activated, r.row.blocked], [true, false, false], id);
    }
    const all = R.POINT_TYPES.filter((t) => t.id !== 'market_maker_rhythm_pit');
    for (const t of all) {
        assert.ok(!((t.policy && t.policy.factorCheckArmActivate) || []).includes(ARM), `${t.id} 不应激活 ${ARM}`);
    }
});

console.log(`\n_test_mm_empty_blk_rate: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
