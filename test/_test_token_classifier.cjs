#!/usr/bin/env node
/**
 * pumpfun 回迁批 3.1 token 分类器测试（零 DB，合成 tick）
 *
 * 1) 分类阈值场景（classifyToken 单一真相）：
 *    合成闪崩→wash、慢拉横盘→normal、high_mcap_wash 保留/暴力 block 降级/ratio-null、
 *    graduation 断流收割、内盘慢砸 pump_dump、quality、8-9K 早峰→normal、
 *    low_quality、low_activity。
 * 2) computeFirstIdleVisibleAt 双触发（idle 空窗 / bigIdle 见证 / 无见证不外推 / minTicks 门）。
 * 3) FA 仪表对拍：同一序列（含尘 tick + 毒价）喂 FA.processTick 后用 OPB._buildMetrics(state)
 *    构造 metrics，与离线 computeTickMetrics(ticks) 逐项相等——在线/离线单一口径硬门槛。
 * 4) FA _clsTicks 动态保留（peak 后全留、pre-peak 滑出 60s 窗裁剪、1500 上限、尘 tick 记录）
 *    + _lastBigTickAt + _relHighestPriceUsd「BNB 峰 tick 处 USD 快照」语义。
 * 5) OnlineProfileBuilder 触发门：enabled/minTicks/minAge/idle gap/bigTickIdle/profiled 去重/
 *    扫描入口（_classifyAndPersist 打桩，零 DB）。
 * 6) 重启过渡期全史路径（2026-09-27 修复）：mapDbTickRow 映射、未注册 token（registered!==true）
 *    走 wss_price_ticks 全史 + classifyToken（base=真实首价，失真首例 0.05% vs +292% 的回归）、
 *    失败 fail-closed 解除 _profiled 待重试、registered 路径不查全史（dbManager 打桩，零真实 DB）。
 *
 * 用法：node test/_test_token_classifier.cjs
 */

const path = require('path');
const ROOT = path.resolve(__dirname, '..');

const {
  classifyToken, computeTickMetrics, findFlashCrashPeriod, findBlockDump, computeFirstIdleVisibleAt,
  CLASSIFIER_VERSION,
} = require('../scripts/shared/token-classifier');
const { MIN_TICKS } = require('../scripts/shared/classifier-constants');
const { OnlineProfileBuilder } = require(path.join(ROOT, 'src/services/OnlineProfileBuilder'));
const FourMemeFactorAggregator = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator'));

let passed = 0;
let failed = 0;
const failures = [];
function ok(cond, msg, got) {
    if (cond) { passed++; return; }
    failed++;
    const line = `  ✗ ${msg}${got !== undefined ? ` | got=${typeof got === 'number' ? got : JSON.stringify(got)}` : ''}`;
    failures.push(line);
    console.error(line);
}
function approx(a, b, eps, msg) {
    ok(Math.abs(a - b) <= eps, `${msg} (期望 ${b}±${eps})`, a);
}

// ─────────── 合成工具 ───────────
const BNB_USD = 600;
const SUPPLY = 1e9;
const T0 = 1758500000000;
const s = (sec) => T0 + sec * 1000;
/** mc(USD) → priceBnb */
const pb = (mc) => mc / (BNB_USD * SUPPLY);

/** slim tick（分类器统一输入 shape） */
function slim(sec, priceBnb, o = {}) {
    return {
        ts: s(sec),
        isBuy: o.isBuy ?? true,
        bnbAmount: o.bnb ?? 0.01,
        priceBnb,
        priceUsd: o.usd !== undefined ? o.usd : priceBnb * BNB_USD,
        blockNumber: o.block ?? Math.floor(sec / 3),
        priceReliable: o.rel ?? true,
    };
}

/** FA 原生 tick（processTick 输入 shape） */
let txSeq = 0;
let liSeq = 0; // log_index 全局递增（链上块内严格递增；恒 0 会被 FA chainLate 复合水位误拦）
function native(sec, priceBnb, o = {}) {
    return {
        token_address: o.token ?? 'TOK_TEST',
        trade_type: (o.isBuy ?? true) ? 'buy' : 'sell',
        trader_address: o.trader ?? '0xtrader01',
        price_bnb: priceBnb,
        price_usd: o.usd !== undefined ? o.usd : (priceBnb > 0 ? priceBnb * BNB_USD : null),
        bnb_amount: o.bnb ?? 0.01,
        token_amount: o.tok ?? 1000,
        block_number: o.block ?? Math.floor(sec / 3),
        timestamp: s(sec),
        tx_hash: '0x' + (++txSeq).toString(16).padStart(8, '0'),
        log_index: ++liSeq,
    };
}

// ═══════════ 1) 分类阈值场景 ═══════════
function section1() {
    console.log('── 1) 分类阈值场景 ──');

    // 1.1 合成闪崩 → wash：ramp 5K→10K（20s），8s 窗内 -80% 崩到 2K 后横盘（起不来）
    {
        const ticks = [];
        for (let i = 0; i <= 10; i++) ticks.push(slim(i * 2, pb(5000 + i * 500)));   // 0..20s → 10K 峰
        ticks.push(slim(22, pb(2000)));                                              // 崩盘（-80%，窗内）
        for (let t = 24; t <= 40; t += 4) ticks.push(slim(t, pb(2000)));              // 谷底横盘
        const r = classifyToken(ticks, { totalSupply: SUPPLY }, { diagnostic: true });
        ok(r.category === 'wash', '合成闪崩 → wash', r.category);
        ok(r.flashCrashPeriod !== null, 'wash 带 flash_crash_period');
        approx(r.maxMarketCap, 10000, 1, 'wash maxMarketCap=10K');
        ok(Array.isArray(r.violentCrashBlocks), 'violentCrashBlocks 数组');
    }

    // 1.2 慢拉横盘 → normal：5K→7K 缓涨（60s），无崩盘
    {
        const ticks = [];
        for (let i = 0; i <= 12; i++) ticks.push(slim(i * 5, pb(5000 + i * 166.7)));  // 0..60s → 7K
        const r = classifyToken(ticks, { totalSupply: SUPPLY }, { diagnostic: true });
        ok(r.category === 'normal', '慢拉横盘 → normal（6K-8K）', r.category);
        ok(r.flashCrashPeriod === null, 'normal 无闪崩');
    }

    // 1.3 high_mcap_wash 保留：mc 30K ≥15K + 扣前9s ratio=5 + 闪崩跨 6 block 逐块缓跌（每块 -11%，
    //     任意 2 连续块累计 -20.8% > -30% 不触块砸盘；单 block > -40 非暴力）
    //     （bsc-v3 前本场景用 3 块各 -22%——2 块累计 -39% 在 bsc-v3 属块砸盘 → wash，见 1.3b）
    {
        const ticks = [];
        for (let sec = 0; sec <= 8; sec += 2) ticks.push(slim(sec, pb(5000)));        // 前 9s 低位区（不计 ratio）
        ticks.push(slim(10, pb(6000)));                                               // afterFirst9s min 锚
        for (const [sec, mc] of [[14, 12000], [18, 18000], [22, 24000], [26, 27000], [30, 30000]]) {
            ticks.push(slim(sec, pb(mc)));
        }
        // 崩盘 6 个连续 block 各 -11%（30K×0.89^6=14.9K，累计 -50.3% → 闪崩判据成立）
        let mc = 30000;
        for (let k = 1; k <= 6; k++) { mc *= 0.89; ticks.push(slim(30 + k, pb(mc), { block: 10 + k })); }
        for (let t = 38, bi = 20; t <= 60; t += 4, bi++) ticks.push(slim(t, pb(mc), { block: bi }));   // 谷底横盘（显式 block，避开崩盘 block 11~16）
        const r = classifyToken(ticks, { totalSupply: SUPPLY }, { diagnostic: true });
        ok(r.category === 'high_mcap_wash', '高市值闪崩缓跌（ratio 5 + 无暴力 block + 无块砸盘）→ high_mcap_wash', r.category);
        ok(r.flashCrashPeriod !== null, 'high_mcap_wash 带闪崩段');
        ok(r.violentCrashBlocks.length === 0, '单 block -11% 非暴力（>-30）', r.violentCrashBlocks);
        ok(r.blockDump === null, '逐块 -11% 无块砸盘', r.blockDump);
    }

    // 1.3b 块砸盘不受高市值中性类豁免（bsc-v3 / T266）：30K 票闪崩跨 3 block 各 -22%——
    //     2 连续块累计 -39.2% ≤ -30% → wash（bsc-v2 为 high_mcap_wash 中性类，砸盘卖家不记案底）
    {
        const ticks = [];
        for (let sec = 0; sec <= 8; sec += 2) ticks.push(slim(sec, pb(5000)));
        ticks.push(slim(10, pb(6000)));
        for (const [sec, mc] of [[14, 12000], [18, 18000], [22, 24000], [26, 27000], [30, 30000]]) {
            ticks.push(slim(sec, pb(mc)));
        }
        ticks.push(slim(33, pb(23400), { block: 11 }));
        ticks.push(slim(36, pb(18252), { block: 12 }));
        ticks.push(slim(39, pb(14237), { block: 13 }));
        for (let t = 42; t <= 60; t += 6) ticks.push(slim(t, pb(14237)));
        const r = classifyToken(ticks, { totalSupply: SUPPLY }, { diagnostic: true });
        ok(r.category === 'wash', '高市值 2 块累计 -39% 块砸盘 → wash（不走 high_mcap_wash 中性类）', r.category);
        ok(!!r.blockDump && r.blockDump.blocks === 2, '块砸盘段=2 个连续 block', r.blockDump && r.blockDump.blocks);
        approx(r.blockDump.dropPct, (18252 / 30000 - 1) * 100, 1e-9, '块砸盘跌幅=-39.16%（30K→18.25K）');
        ok(r.blockDump.peakTime === s(30) && r.blockDump.floorTime === s(36), '块砸盘段时刻=上一 block 末 tick→窗口末 block 末 tick');
        // 闪崩段（-52.5% 起不来）同时存在：归因窗口取闪崩段（更深、更晚结束）
        ok(r.flashCrashPeriod.floorTime === s(39), '闪崩段优先作归因窗口（floor=39s）');
        ok(/blockDump/.test(r.reason || ''), 'reason 标注 blockDump', r.reason);
    }

    // 1.4 high_mcap_wash 暴力 block 降级 → wash：同 1.3 但崩盘集中在单 block（-55% ≤ -40）
    {
        const ticks = [];
        for (let sec = 0; sec <= 8; sec += 2) ticks.push(slim(sec, pb(5000)));
        ticks.push(slim(10, pb(6000)));
        for (const [sec, mc] of [[14, 12000], [18, 18000], [22, 24000], [26, 27000], [30, 30000]]) {
            ticks.push(slim(sec, pb(mc)));
        }
        ticks.push(slim(30.5, pb(13500), { block: 10 }));                             // 同 block 内 30K→13.5K（-55%）
        for (let t = 33; t <= 60; t += 6) ticks.push(slim(t, pb(13500)));
        const r = classifyToken(ticks, { totalSupply: SUPPLY }, { diagnostic: true });
        ok(r.category === 'wash', '暴力 block 降级 → wash', r.category);
        ok(r.violentCrashBlocks.length === 1 && r.violentCrashBlocks[0] === 10,
            '暴力 block 记录 block 10', r.violentCrashBlocks);
    }

    // 1.5 ratio null（全部分类数据在前 9s 内）→ 落 wash
    {
        const ticks = [];
        for (const [sec, mc] of [[0, 10000], [1, 16000], [2, 22000], [3, 30000],
            [4, 26000], [5, 20000], [6, 13500], [6.5, 13500], [7, 13500], [7.5, 13500],
            [8, 13500], [8.5, 13500]]) {
            ticks.push(slim(sec, pb(mc)));
        }
        const r = classifyToken(ticks, { totalSupply: SUPPLY }, { diagnostic: true });
        ok(r.category === 'wash', 'ratio null（9s 后零可靠 tick）→ wash', r.category);
    }

    // 1.6 graduation 断流收割 → pump_dump：<50 tick 急拉到 30K 后断流（末价≈峰、无闪崩）
    {
        const ticks = [];
        for (let i = 0; i < 20; i++) ticks.push(slim(i, pb(20000 + i * 526)));        // 0..19s → 30K，单调急拉
        const r = classifyToken(ticks, { totalSupply: SUPPLY }, { diagnostic: true });
        ok(r.category === 'pump_dump', 'graduation 断流 → pump_dump', r.category);
        ok(/graduation/.test(r.reason || ''), 'reason 标注 graduation 断流', r.reason);
    }

    // 1.7 内盘慢砸（无闪崩）→ pump_dump：峰在前 15s，慢跌 -80%（每 8s 窗 -15% 不触发闪崩）
    {
        const ticks = [];
        let mc = 20000;
        for (let sec = 5; sec <= 85; sec += 8) { ticks.push(slim(sec, pb(mc))); mc *= 0.85; }
        const r = classifyToken(ticks, { totalSupply: SUPPLY }, { diagnostic: true });
        ok(r.category === 'pump_dump', '内盘慢砸（峰 5s + dd -80%）→ pump_dump', r.category);
        ok(r.flashCrashPeriod === null, '慢砸无闪崩段');
    }

    // 1.8 quality：mc 10K（≥8K <15K）峰在 30s（>15s），无崩盘
    {
        const ticks = [];
        for (const [sec, mc] of [[0, 5000], [5, 8000], [10, 8500], [20, 9500], [30, 10000],
            [35, 10000], [40, 10000], [45, 10000], [50, 10000], [55, 10000], [60, 10000]]) {
            ticks.push(slim(sec, pb(mc)));
        }
        const r = classifyToken(ticks, { totalSupply: SUPPLY });
        ok(r.category === 'quality', 'mc 10K 晚峰 → quality', r.category);
    }

    // 1.9 8-9K 早峰 → normal（昙花一现不算 quality）
    {
        const ticks = [];
        for (const [sec, mc] of [[0, 5000], [5, 8500], [10, 8450], [15, 8400], [20, 8350],
            [25, 8300], [30, 8250], [35, 8200], [40, 8150], [45, 8100], [50, 8050], [55, 8000]]) {
            ticks.push(slim(sec, pb(mc)));
        }
        const r = classifyToken(ticks, { totalSupply: SUPPLY });
        ok(r.category === 'normal', '8.5K 早峰（≤15s）→ normal', r.category);
    }

    // 1.10 low_quality：mc 5K < 6K 无闪崩
    {
        const ticks = [];
        for (let i = 0; i < 12; i++) ticks.push(slim(i * 3, pb(4000 + i * 90)));      // → ~5K
        const r = classifyToken(ticks, { totalSupply: SUPPLY });
        ok(r.category === 'low_quality', 'mc 5K → low_quality', r.category);
    }

    // 1.11 low_activity：tick < MIN_TICKS
    {
        const ticks = [];
        for (let i = 0; i < MIN_TICKS - 1; i++) ticks.push(slim(i, pb(30000)));
        const r = classifyToken(ticks, { totalSupply: SUPPLY }, { diagnostic: true });
        ok(r.category === 'low_activity', `tick ${MIN_TICKS - 1} < MIN_TICKS → low_activity`, r.category);
    }

    // 1.12 totalSupply 缺失 → maxMarketCap 0 → low_quality（保守方向，不用尘价编市值）
    {
        const ticks = [];
        for (let i = 0; i <= 10; i++) ticks.push(slim(i * 2, pb(5000 + i * 500)));
        ticks.push(slim(22, pb(2000)));
        for (let t = 24; t <= 40; t += 4) ticks.push(slim(t, pb(2000)));
        const r = classifyToken(ticks, { totalSupply: 0 }, { diagnostic: true });
        ok(r.category === 'low_quality', 'totalSupply 缺失 → low_quality', r.category);
        ok(r.maxMarketCap === 0, 'maxMarketCap=0', r.maxMarketCap);
    }

    // ── 块砸盘判据（bsc-v3 / T266；2026-11-30 用户裁定「1-2 个 block 直线大幅度砸盘，不被回弹豁免」）──
    const ramp = () => {                                  // 0..20s 拉到 10K（block 0..6，末 tick block 6 @20s）
        const t = [];
        for (let i = 0; i <= 10; i++) t.push(slim(i * 2, pb(5000 + i * 500)));
        return t;
    };
    // 1.13 不看回弹：block 7 -16%、block 8 累计 -30.28%，随后涨到 20K 新高并横盘（无闪崩段）
    {
        const ticks = ramp();
        ticks.push(slim(21, pb(8400), { block: 7 }));
        ticks.push(slim(22, pb(6972), { block: 8 }));
        for (const [k, [sec, mc]] of ([[25, 15000], [28, 20000], [40, 20000], [60, 20000]]).entries()) {
            ticks.push(slim(sec, pb(mc), { block: 30 + k }));
        }
        const r = classifyToken(ticks, { totalSupply: SUPPLY }, { diagnostic: true });
        ok(r.category === 'wash', '块砸盘 → wash：砸后涨回新高不豁免（不看回弹）', r.category);
        ok(r.blockDump !== null, '带块砸盘段');
        approx(r.blockDump.dropPct, (6972 / 10000 - 1) * 100, 1e-9, '块砸盘跌幅 -30.28%');
        ok(r.blockDump.peakTime === s(20) && r.blockDump.floorTime === s(22), '块砸盘段=block 6 末 tick(20s)→block 8 末 tick(22s)');
        ok(r.flashCrashPeriod !== null && r.flashCrashPeriod.floorTime === s(22),
            '无闪崩段 → 归因窗口回落块砸盘段');
        ok(r.maxMarketCap === 20000, 'maxMarketCap 仍取全局峰 20K');
    }
    // 1.14 边界：2 块累计 -29.9% 不触发（严格 ≤ -30 才命中）→ 无闪崩、无块砸盘 → quality
    {
        const ticks = ramp();
        ticks.push(slim(21, pb(8600), { block: 7 }));
        ticks.push(slim(22, pb(7010), { block: 8 }));
        for (const [k, [sec, mc]] of ([[26, 7010], [32, 7010], [40, 7010], [55, 7010]]).entries()) ticks.push(slim(sec, pb(mc), { block: 30 + k }));
        const r = classifyToken(ticks, { totalSupply: SUPPLY }, { diagnostic: true });
        ok(r.blockDump === null, '2 块累计 -29.9% > -30% → 无块砸盘', r.blockDump);
        ok(r.category === 'quality', '缓跌 -30% 以内、晚峰 10K → quality', r.category);
        ok(r.flashCrashPeriod === null, '无砸盘归因窗口');
    }
    // 1.15 block 号不连续不串窗：block 7 与 block 9 各 -14%（中间 block 8 无 tick）→ 不构成 2 连续块
    {
        const ticks = ramp();
        ticks.push(slim(21, pb(8600), { block: 7 }));
        ticks.push(slim(24, pb(7400), { block: 9 }));
        for (const [k, [sec, mc]] of ([[28, 7400], [40, 7400], [55, 7400]]).entries()) ticks.push(slim(sec, pb(mc), { block: 30 + k }));
        const r = classifyToken(ticks, { totalSupply: SUPPLY });
        ok(r.blockDump === null, '非连续 block 不串窗（各 -14% 均未达线）', r.blockDump);
    }
    // 1.16 单 block -30% 即命中（≤2 块含 1 块）
    {
        const ticks = ramp();
        ticks.push(slim(21, pb(6999), { block: 7 }));
        for (const [k, [sec, mc]] of ([[24, 6999], [40, 6999], [55, 6999]]).entries()) ticks.push(slim(sec, pb(mc), { block: 30 + k }));
        const r = classifyToken(ticks, { totalSupply: SUPPLY });
        ok(r.category === 'wash' && r.blockDump && r.blockDump.blocks === 1, '单块 -30.01% → wash（blocks=1）', r.category);
    }
    // 1.17 块内链上真序：block 7 两笔 tick 输入序颠倒，块末价须取 logIndex 大者（6900）而非数组末位（9500）
    {
        const ticks = ramp();
        ticks.push({ ...slim(21, pb(6900), { block: 7 }), logIndex: 5 });
        ticks.push({ ...slim(21, pb(9500), { block: 7 }), logIndex: 2 });
        for (const [k, [sec, mc]] of ([[24, 6900], [40, 6900], [55, 6900]]).entries()) ticks.push(slim(sec, pb(mc), { block: 30 + k }));
        const r = classifyToken(ticks, { totalSupply: SUPPLY });
        ok(r.category === 'wash' && r.blockDump && r.blockDump.floorPrice === pb(6900),
            '块内按 logIndex 排序取末价（输入乱序不影响）', r.blockDump && r.blockDump.floorPrice);
        // 无 logIndex → 保持输入顺序（在线 _clsTicks=到达序）
        const noLi = ticks.map((t) => { const { logIndex, ...rest } = t; return rest; });
        ok(findBlockDump(noLi) === null, '无 logIndex 时按输入序：块末价=9500（-5%）不命中');
    }
    // 1.18 市值 <4K 的块砸盘：判据命中但不改类（washMinMarketCap 下界），归因窗口仍回落块砸盘段
    {
        const ticks = [];
        for (let i = 0; i <= 10; i++) ticks.push(slim(i * 2, pb(2000 + i * 190)));     // → 3.9K
        ticks.push(slim(22, pb(2600), { block: 7 }));
        for (const [k, [sec, mc]] of ([[26, 2600], [40, 2600], [55, 2600]]).entries()) ticks.push(slim(sec, pb(mc), { block: 30 + k }));
        const r = classifyToken(ticks, { totalSupply: SUPPLY }, { diagnostic: true });
        ok(r.category === 'low_quality', '市值 3.9K 块砸盘 → 仍 low_quality（<washMinMarketCap）', r.category);
        ok(!!r.blockDump && r.flashCrashPeriod && r.flashCrashPeriod.floorTime === s(22), '归因窗口=块砸盘段');
    }
    // 1.19 案源票 0x4651…7777（饺子，flap，2026-10-03）边界转写：首砸块 -23.3%、2 连续块累计 -26.7%、
    //     4 块累计 -34.9%（8 钱包各卖 0.125~0.197 BNB）——≤2 块 -30% 线下不命中（用户裁定「适当放松」取 30%）；
    //     线放到 -25% 才覆盖（留档：改线须同步台账）
    {
        const seq = [];
        for (const [sec, px, block] of [[60, 8.2544e-9, 9039], [77, 7.9596e-9, 9070], [92, 7.5067e-9, 9103],
            [92, 6.1034e-9, 9103], [92, 5.8503e-9, 9104], [92, 5.8346e-9, 9104], [93, 5.5130e-9, 9106], [93, 5.1833e-9, 9106]]) {
            seq.push(slim(sec, px, { block }));
        }
        seq.forEach((t, i) => { t.logIndex = i; });
        for (let k = 0; k < 4; k++) seq.push(slim(100 + k * 5, 5.18e-9, { block: 9200 + k }));   // 凑够 MIN_TICKS
        ok(findBlockDump(seq) === null, '案源票：2 块累计 -26.7% > -30% → 现行线不命中');
        const looser = findBlockDump(seq, { dropThreshold: -25 });
        ok(!!looser && looser.blocks === 2 && looser.floorPrice === 5.8346e-9, '线放到 -25%：2 块段 7.9596e-9→5.8346e-9 命中', looser);
    }

    ok(CLASSIFIER_VERSION === 'bsc-v3', 'CLASSIFIER_VERSION=bsc-v3（块砸盘判据）', CLASSIFIER_VERSION);
}

// ═══════════ 2) computeFirstIdleVisibleAt 双触发 ═══════════
function section2() {
    console.log('── 2) computeFirstIdleVisibleAt ──');

    // 2.1 idle 空窗触发：攒够 minTicks 后出现 ≥60s 空窗 → vis = 空窗前最后 tick + 60s
    {
        const ticks = [];
        for (let i = 0; i < 10; i++) ticks.push({ ts: s(i), bnbAmount: 0.01 });       // 0..9s（i=10 起过门）
        ticks.push({ ts: s(100), bnbAmount: 0.01 });                                   // 91s 空窗（i=10 ≥ minTicks）
        ticks.push({ ts: s(105), bnbAmount: 0.01 });
        const vis = computeFirstIdleVisibleAt(ticks);
        ok(vis === s(9) + 60000, 'idle 触发 vis=空窗前最后 tick(s9)+60s', vis);
    }

    // 2.2 bigIdle 见证触发（隔离 idle 路径）：大额 tick 后 30s 涓流压制空窗，600s 后有见证 tick
    //    → vis = 大额 tick + 600s（idle 路径无 ≥60s 空窗不参与）
    {
        const ticks = [];
        for (let i = 0; i < 9; i++) ticks.push({ ts: s(i), bnbAmount: 0.01 });        // 0..8s 小额
        ticks.push({ ts: s(100), bnbAmount: 0.06 });                                   // 大额（≥0.05）
        for (let sec = 130; sec <= 730; sec += 30) ticks.push({ ts: s(sec), bnbAmount: 0.01 }); // 涓流（无空窗）
        const vis = computeFirstIdleVisibleAt(ticks);
        ok(vis === s(700), 'bigIdle 触发 vis=大额 tick+600s（涓流压制 idle）', vis);
    }

    // 2.3 bigIdle 无见证 → 不外推（数据末端不虚构可见性；涓流压制 idle 同 2.2）
    {
        const ticks = [];
        for (let i = 0; i < 9; i++) ticks.push({ ts: s(i), bnbAmount: 0.01 });
        ticks.push({ ts: s(100), bnbAmount: 0.06 });
        for (let sec = 130; sec <= 400; sec += 30) ticks.push({ ts: s(sec), bnbAmount: 0.01 }); // 无 ≥s(700) 见证
        const vis = computeFirstIdleVisibleAt(ticks);
        ok(vis === null, 'bigIdle 无见证 → null（不外推）', vis);
    }

    // 2.4 bigIdle 被下一大额打破：第一段 400s < 600s 不算断流；第二段 fireAt 超数据末端无见证 → null
    {
        const ticks = [];
        for (let i = 0; i < 9; i++) ticks.push({ ts: s(i), bnbAmount: 0.01 });
        ticks.push({ ts: s(100), bnbAmount: 0.06 });
        for (let sec = 130; sec <= 470; sec += 30) ticks.push({ ts: s(sec), bnbAmount: 0.01 });
        ticks.push({ ts: s(500), bnbAmount: 0.06 });                                   // 400s < 600s 打破第一段断流
        for (let sec = 530; sec <= 980; sec += 30) ticks.push({ ts: s(sec), bnbAmount: 0.01 });
        const vis = computeFirstIdleVisibleAt(ticks);
        ok(vis === null, 'bigIdle 被下一大额打破 → null', vis);
    }

    // 2.5 tick 数 < minTicks → null
    {
        const ticks = [];
        for (let i = 0; i < 8; i++) ticks.push({ ts: s(i), bnbAmount: 0.01 });
        ticks.push({ ts: s(500), bnbAmount: 0.01 });                                   // 共 9 tick < 10
        const vis = computeFirstIdleVisibleAt(ticks);
        ok(vis === null, 'tick < minTicks → null', vis);
    }

    // 2.6 idle 空窗在 minTicks 之前出现 → 不计，等后续空窗
    {
        const ticks = [];
        for (let i = 0; i < 5; i++) ticks.push({ ts: s(i), bnbAmount: 0.01 });
        ticks.push({ ts: s(100), bnbAmount: 0.01 });                                   // 空窗 95s 但 i=5 < minTicks
        for (let i = 0; i < 6; i++) ticks.push({ ts: s(100 + i), bnbAmount: 0.01 });   // 攒够 12 tick 无空窗
        const vis = computeFirstIdleVisibleAt(ticks);
        ok(vis === null, 'minTicks 前的空窗不计', vis);
    }
}

// ═══════════ 3) FA 仪表对拍（在线标量 vs 离线单遍历）═══════════
function section3() {
    console.log('── 3) FA 仪表对拍 ──');

    const fa = new FourMemeFactorAggregator({}, null);
    fa.registerToken('TOK_PARITY', { createdAtMs: s(0), totalSupply: SUPPLY });

    // 序列：尘 tick + 毒价 + 9s 后拉 4× + 8s 窗内崩 -67% + 谷底横盘（含尾随尘 tick）
    const plan = [
        [0, 1.0e-8, 0.0005],   // 尘（<0.002 不可靠）
        [1, 1.0e-8, 0.01],
        [2, 1.05e-8, 0.01],
        [3, 1.1e-8, 0.01],
        [4, 5.0e-5, 0.01],     // 毒价（>1000× 中位 → 离群剔除）
        [5, 1.2e-8, 0.01],
        [7, 1.35e-8, 0.01],
        [9, 1.5e-8, 0.01],     // afterFirst9s min 锚
        [11, 2.5e-8, 0.01],
        [13, 3.5e-8, 0.01],
        [16, 4.5e-8, 0.01],
        [20, 6.0e-8, 0.01],    // BNB 峰（ratio 分子）
        [21, 2.0e-8, 0.01],    // 崩盘（-67%）
        [22, 2.0e-8, 0.0005],  // 尾随尘 tick（两侧都须排除在价格外）
        [23, 2.0e-8, 0.01],
    ];
    const slimSeq = [];
    for (const [sec, price, bnb] of plan) {
        const ret = fa.processTick(native(sec, price, { token: 'TOK_PARITY' }), { emitFactors: false });
        slimSeq.push({
            ts: s(sec), isBuy: true, bnbAmount: bnb, priceBnb: price,
            priceUsd: price * BNB_USD, blockNumber: Math.floor(sec / 3),
            priceReliable: !!ret && !!ret.priceAccepted && bnb >= 0.002,
        });
    }
    ok(slimSeq[0].priceReliable === false, '尘 tick 不可靠（对拍前提）');
    ok(slimSeq[4].priceReliable === false, '毒价 tick 不可靠（对拍前提）');

    const state = fa.getTokenState('TOK_PARITY');
    ok(state !== null, 'FA state 存在');

    // 离线单一真相
    const off = computeTickMetrics(slimSeq, SUPPLY);
    const offFlash = findFlashCrashPeriod(slimSeq, { peakTimeMs: slimSeq[off.peakIdx].ts });
    // 在线 OPB metrics（FA 标量构造）
    const opb = new OnlineProfileBuilder({}, null);
    const peakTimeSeconds = state._relHighestAt > 0 && state.firstTickAt !== null
        ? (state._relHighestAt - state.firstTickAt) / 1000 : Infinity;
    const onFlash = findFlashCrashPeriod(state._clsTicks, { peakTimeMs: state._relHighestAt || 0 });
    const onMetrics = opb._buildMetrics(state, onFlash !== null, peakTimeSeconds, onFlash);

    approx(onMetrics.maxMarketCap, off.maxMarketCap, 1e-9, '对拍 maxMarketCap');
    approx(onMetrics.drawdownFromHighestPct, off.drawdownFromHighestPct, 1e-9, '对拍 drawdownFromHighestPct');
    approx(onMetrics.beforePeakMaxMinRatio, off.beforePeakMaxMinRatio, 1e-9, '对拍 beforePeakMaxMinRatio');
    ok(Math.abs(peakTimeSeconds - off.peakTimeSeconds) < 1e-9, '对拍 peakTimeSeconds',
        `${peakTimeSeconds} vs ${off.peakTimeSeconds}`);
    ok(onMetrics.tickCount === off.tickCount, '对拍 tickCount', `${onMetrics.tickCount} vs ${off.tickCount}`);
    ok((onFlash !== null) === (offFlash !== null), '对拍 hasFlashCrash');
    if (onFlash && offFlash) {
        ok(onFlash.floorTime === offFlash.floorTime && onFlash.peakTime === offFlash.peakTime,
            '对拍闪崩段时段');
    }
    approx(off.beforePeakMaxMinRatio, 4.0, 1e-9, '离线 ratio=4.0（6e-8/1.5e-8）');
    approx(off.maxMarketCap, 36000, 1e-6, '离线 maxMarketCap=36K');

    // ═══ 4) FA 轨迹仪表 ═══
    console.log('── 4) FA _clsTicks/_lastBigTickAt/USD 快照 ──');
    {
        const fa2 = new FourMemeFactorAggregator({}, null);
        fa2.registerToken('TOK_RET', { createdAtMs: s(0), totalSupply: SUPPLY });
        fa2.processTick(native(5, 1e-8, { token: 'TOK_RET', bnb: 0.0005 }), { emitFactors: false }); // 尘
        for (let sec = 6; sec <= 9; sec++) {
            fa2.processTick(native(sec, 1e-8 + (sec - 6) * 2e-9, { token: 'TOK_RET' }), { emitFactors: false });
        }
        fa2.processTick(native(10, 5e-8, { token: 'TOK_RET', bnb: 0.06 }), { emitFactors: false });   // 峰 + 大额
        for (let sec = 11; sec <= 120; sec += 3) {
            fa2.processTick(native(sec, 3e-8, { token: 'TOK_RET', bnb: 0.01 }), { emitFactors: false });
        }
        const st = fa2.getTokenState('TOK_RET');
        ok(st._clsTicks.length > 0 && st._clsTicks[0].ts >= s(10),
            '动态保留：peak 前 tick（含 5s 尘）被裁剪，peak 起全留', st._clsTicks[0]?.ts - T0);
        ok(st._clsTicks.every(t => t.ts >= s(10)), '全部保留 tick ≥ peak 时刻');
        ok(st._lastBigTickAt === s(10), '_lastBigTickAt=大额 tick 时刻', st._lastBigTickAt - T0);
        fa2.processTick(native(121, 3e-8, { token: 'TOK_RET', bnb: 0.01 }), { emitFactors: false });
        ok(fa2.getTokenState('TOK_RET')._lastBigTickAt === s(10), '小额 tick 不改 _lastBigTickAt');

        // 1500 上限
        const fa3 = new FourMemeFactorAggregator({}, null);
        fa3.registerToken('TOK_CAP', { createdAtMs: s(0), totalSupply: SUPPLY });
        fa3.processTick(native(0, 1e-8, { token: 'TOK_CAP' }), { emitFactors: false }); // 峰（cutoff 锚）
        for (let i = 1; i <= 1700; i++) {
            fa3.processTick(native(i, 0.5e-8, { token: 'TOK_CAP' }), { emitFactors: false });
        }
        ok(fa3.getTokenState('TOK_CAP')._clsTicks.length <= 1500,
            '_clsTicks ≤1500 上限', fa3.getTokenState('TOK_CAP')._clsTicks.length);

        // 尘 tick 也进轨迹（活跃度判定需全量）
        const fa4 = new FourMemeFactorAggregator({}, null);
        fa4.registerToken('TOK_DUST', { createdAtMs: s(0), totalSupply: SUPPLY });
        fa4.processTick(native(1, 1e-8, { token: 'TOK_DUST', bnb: 0.0005 }), { emitFactors: false });
        ok(fa4.getTokenState('TOK_DUST')._clsTicks.length === 1, '尘 tick 记入 _clsTicks');
    }

    // USD 快照：仅在新 BNB 峰覆写（离线 computeTickMetrics 同口径）
    {
        const fa5 = new FourMemeFactorAggregator({}, null);
        fa5.registerToken('TOK_USD', { createdAtMs: s(0), totalSupply: SUPPLY });
        const st = () => fa5.getTokenState('TOK_USD');
        fa5.processTick(native(1, 1.0e-8, { token: 'TOK_USD', usd: 6e-6 }), { emitFactors: false });
        approx(st()._relHighestPriceUsd, 6e-6, 1e-12, 'USD 快照：首峰取 tick USD');
        fa5.processTick(native(2, 2.0e-8, { token: 'TOK_USD', usd: 0 }), { emitFactors: false });
        ok(st()._relHighestPriceUsd === 0, '新 BNB 峰缺 USD → 快照覆写为 0（保守）');
        fa5.processTick(native(3, 1.5e-8, { token: 'TOK_USD', usd: 9.9e-3 }), { emitFactors: false });
        ok(st()._relHighestPriceUsd === 0, '非峰 tick 不回填 USD（即使 USD 更高）');
        fa5.processTick(native(4, 3.0e-8, { token: 'TOK_USD', usd: 1.8e-5 }), { emitFactors: false });
        approx(st()._relHighestPriceUsd, 1.8e-5, 1e-12, '更高峰带 USD → 覆写快照');
    }
}

// ═══════════ 5) OnlineProfileBuilder 触发门（_classifyAndPersist 打桩，零 DB）═══════════
function section5() {
    console.log('── 5) OnlineProfileBuilder 触发门 ──');

    function makeOpb(config = {}) {
        const opb = new OnlineProfileBuilder({ enabled: true, ...config }, null);
        const calls = [];
        opb._classifyAndPersist = async (...a) => { calls.push(a); };
        return { opb, calls };
    }
    const mkState = (o = {}) => ({
        createdAtMs: s(0),
        registered: true, // create 已派发（FA 价格史完整）；未注册=重启过渡期，见 section 6
        tradeCount: 20,
        _clsTicks: [
            { ts: s(0), bnbAmount: 0.01 }, { ts: s(1), bnbAmount: 0.01 },
        ],
        _lastBigTickAt: null,
        _relHighestAt: 0, firstTickAt: s(0),
        _relHighestPriceBnb: 0, _relPriceBnb: 0, _relHighestPriceUsd: 0, totalSupply: 0,
        _afterFirst9sReliableCount: 0, _beforeFirst9sPeakMinBnb: Infinity,
        _afterFirst9sPeakPriceBnb: 0, _runningMinAfterFirst9sBnb: Infinity,
        uniqueTraders: new Set(), totalBuyBnb: 0, totalSellBnb: 0,
        firstPriceBnb: 0, buyCount: 0, sellCount: 0, lastTickAt: s(1),
        ...o,
    });

    // 5.1 enabled=false → 零触发
    {
        const opb = new OnlineProfileBuilder({ enabled: false }, null);
        let called = 0;
        opb._classifyAndPersist = async () => { called++; };
        opb.checkAndEnqueue('A', mkState(), s(1000));
        ok(called === 0, 'enabled=false 不触发');
    }

    // 5.2 minTicks 门
    {
        const { opb, calls } = makeOpb();
        opb.checkAndEnqueue('B', mkState({ tradeCount: 9 }), s(1000));
        ok(calls.length === 0, 'tradeCount < minTicks 不触发');
    }

    // 5.3 minAge 门（createdAtMs 锚）
    {
        const { opb, calls } = makeOpb();
        opb.checkAndEnqueue('C', mkState({ createdAtMs: s(995) }), s(1000)); // age=5s <10s
        ok(calls.length === 0, 'age < minAgeSeconds 不触发');
    }

    // 5.4 idle gap 触发（末两条 _clsTicks 间隔 >60s = 母版 timeSinceLastTrade 语义）
    {
        const { opb, calls } = makeOpb();
        opb.checkAndEnqueue('D', mkState({
            _clsTicks: [{ ts: s(0), bnbAmount: 0.01 }, { ts: s(62), bnbAmount: 0.01 }],
        }), s(62));
        ok(calls.length === 1, 'inter-tick gap 62s > 60s 触发');
    }

    // 5.5 gap 不足不触发
    {
        const { opb, calls } = makeOpb();
        opb.checkAndEnqueue('E', mkState({
            _clsTicks: [{ ts: s(0), bnbAmount: 0.01 }, { ts: s(59), bnbAmount: 0.01 }],
        }), s(59));
        ok(calls.length === 0, 'gap 59s ≤ 60s 不触发');
    }

    // 5.6 bigTickIdle 触发（gap 小但距最近大额 >600s）
    {
        const { opb, calls } = makeOpb();
        opb.checkAndEnqueue('F', mkState({
            _clsTicks: [{ ts: s(700), bnbAmount: 0.01 }, { ts: s(701), bnbAmount: 0.01 }],
            _lastBigTickAt: s(100),
        }), s(701));
        ok(calls.length === 1, '大额断流 601s > 600s 触发');
    }

    // 5.7 大额断流不足不触发
    {
        const { opb, calls } = makeOpb();
        opb.checkAndEnqueue('G', mkState({
            _clsTicks: [{ ts: s(650), bnbAmount: 0.01 }, { ts: s(651), bnbAmount: 0.01 }],
            _lastBigTickAt: s(100),
        }), s(651));
        ok(calls.length === 0, '大额断流 551s ≤ 600s 不触发');
    }

    // 5.8 profiled 去重（同 token 二连击只触发一次）
    {
        const { opb, calls } = makeOpb();
        const st = mkState({ _clsTicks: [{ ts: s(0), bnbAmount: 0.01 }, { ts: s(62), bnbAmount: 0.01 }] });
        opb.checkAndEnqueue('H', st, s(62));
        opb.checkAndEnqueue('H', st, s(200));
        ok(calls.length === 1, '_profiled 去重');
    }

    // 5.9 扫描入口：now-lastTickAt 判真实 idle（死后零 tick 补救）
    {
        const { opb, calls } = makeOpb();
        const st = mkState({ tradeCount: 15, lastTickAt: s(0) });
        const stubFa = {
            getTrackedTokens: () => ['SCAN1', 'SCAN2'],
            getTokenState: (a) => (a === 'SCAN1' ? st : mkState({ lastTickAt: Date.now() / 1 })),
        };
        opb._factorAggregator = stubFa;
        opb._scanIdleTokens();
        ok(calls.length === 1, '扫描补分类真实 idle token');
        opb.destroy();
        ok(opb._scanInterval === null && opb._profiled.size === 0, 'destroy 清理');
    }

    // 5.10 分类核心纯函数： fabricated state → category
    {
        const { opb } = makeOpb();
        // 慢拉横盘 state：峰 7K、末价 7K、无闪崩、ratio null（count<2）
        const st = mkState({
            _relHighestPriceBnb: pb(7000), _relPriceBnb: pb(7000),
            _relFirstPriceBnb: pb(5000), // 涨幅基准：base=5K → max/final = +40%
            _relHighestPriceUsd: pb(7000) * BNB_USD, totalSupply: SUPPLY,
            _relHighestAt: s(60), firstTickAt: s(0), tradeCount: 13,
            _afterFirst9sReliableCount: 5, _beforeFirst9sPeakMinBnb: pb(5000),
            _afterFirst9sPeakPriceBnb: pb(7000),
        });
        st._clsTicks = [];
        const flash = findFlashCrashPeriod(st._clsTicks, { peakTimeMs: st._relHighestAt });
        const { category, profile } = opb._classify(st, 'test', flash !== null, 60, flash);
        ok(category === 'normal', 'OPB._classify 慢拉横盘 → normal', category);
        ok(profile.source === 'online' && profile.classifier_version === 'bsc-v3',
            'profile source/classifier_version', `${profile.source}/${profile.classifier_version}`);
        ok(profile.category_visible_at === profile.classified_at, '在线 visible_at=写入时刻');
        approx(profile.max_market_cap_usd, 7000, 0.5, 'profile max_market_cap_usd=7K');
        approx(profile.max_change_percent, 40, 1e-6, 'profile max_change_percent=+40%（base 5K→峰 7K）');
        approx(profile.final_change_percent, 40, 1e-6, 'profile final_change_percent=+40%（base 5K→末 7K）');
    }

    // 5.10b 在线块砸盘接线（bsc-v3 / T266）：FA 真喂「拉到 10K → 2 连续 block -16%/-17% → 涨回 20K 新高」
    //      （无闪崩段：砸后回弹超 1.3×）→ _enqueueClassification 算出块砸盘段并透传（第 7 参）→ _classify=wash，
    //      归因窗口回落块砸盘段、profile.block_dump 落值——与离线 classifyToken 同源同判（在线/离线单一口径）
    {
        const { opb, calls } = makeOpb();
        const fa = new FourMemeFactorAggregator({}, null);
        fa.registerToken('TOK_BD', { createdAtMs: s(0), totalSupply: SUPPLY });
        for (let i = 0; i <= 10; i++) fa.processTick(native(i * 2, pb(5000 + i * 500), { token: 'TOK_BD' }), { emitFactors: false });
        fa.processTick(native(21, pb(8400), { token: 'TOK_BD', block: 7 }), { emitFactors: false });
        fa.processTick(native(22, pb(6972), { token: 'TOK_BD', block: 8 }), { emitFactors: false });
        for (const [sec, blk] of [[25, 9], [28, 10], [40, 13]]) {   // 显式 block（避开砸盘 block 7/8）
            fa.processTick(native(sec, pb(20000), { token: 'TOK_BD', block: blk }), { emitFactors: false });
        }
        const st = fa.getTokenState('TOK_BD');
        opb._enqueueClassification('TOK_BD', st, 'test');
        ok(calls.length === 1, '在线分类入队一次');
        const a = calls[0];
        ok(a.length === 7, '_classifyAndPersist 收 7 参（含 blockDump）', a.length);
        ok(a[3] === false && a[5] === null, '无闪崩段（砸后回弹）', `${a[3]}/${JSON.stringify(a[5])}`);
        const bd = a[6];
        ok(!!bd && bd.blocks === 2, '在线块砸盘段=2 个连续 block', bd && bd.blocks);
        approx(bd.dropPct, (6972 / 10000 - 1) * 100, 1e-6, '在线块砸盘跌幅 -30.28%');
        ok(bd.peakTime === s(20) && bd.floorTime === s(22), '在线块砸盘段时刻 20s→22s');
        const { category, profile } = opb._classify(st, 'test', a[3], a[4], a[5], bd);
        ok(category === 'wash', 'OPB._classify 块砸盘 → wash', category);
        ok(profile.block_dump === bd, 'profile.block_dump 落块砸盘段');
        ok(profile.flash_crash_period && profile.flash_crash_period.floorTime === s(22), 'profile.flash_crash_period 回落块砸盘段');
        ok(Array.isArray(profile.violent_crash_blocks) && profile.violent_crash_blocks.length === 0,
            '块内各 1 笔 tick：无首末价落差 → 无暴力 block', profile.violent_crash_blocks);
        // metrics 透传：_buildMetrics 带上 blockDump，归因窗口给 maxBlockDropPct
        const m = opb._buildMetrics(st, false, 20, null, bd);
        ok(m.blockDump === bd && m.hasFlashCrash === false, '_buildMetrics.blockDump 透传');
        // 无块砸盘（缺省参）→ 判据不启用、形状键仍恒在场
        const plain = opb._classify(st, 'test', false, 20, null);
        ok(plain.category !== 'wash' && plain.profile.block_dump === null && plain.profile.flash_crash_period === null,
            '无块砸盘：不判流水盘、profile.block_dump=null', `${plain.category}`);
    }

    // 5.11 OPB 涨幅 null：无 _relFirstPriceBnb（全尘 token）→ 两字段 null（不进分类门也安全）
    {
        const { opb } = makeOpb();
        const st = mkState({ _relHighestPriceBnb: pb(7000), _relPriceBnb: pb(7000) });
        st._clsTicks = [];
        const { profile } = opb._classify(st, 'test', false, 60, null);
        ok(profile.max_change_percent === null && profile.final_change_percent === null,
            'OPB 无基准价 → 涨幅 null', `${profile.max_change_percent}/${profile.final_change_percent}`);
    }
}

// ═══════════ 6) 重启过渡期全史路径（dbManager 打桩，零真实 DB）═══════════
async function section6() {
    console.log('── 6) 重启过渡期全史路径 ──');

    const { mapDbTickRow } = require('../scripts/shared/token-classifier');

    // 6.1 mapDbTickRow：DB 行 → slim tick（尘/outlier/毒价不可靠；缺地址/坏时间 → null）
    {
        const base = {
            token_address: 'T', trader_address: '0xt', trade_type: 'Buy',
            block_time: new Date(T0).toISOString(), block_number: '123',
            bnb_amount: 0.01, price_bnb: 1.5e-8, price_usd: 9e-6, price_outlier: false,
        };
        const slim = mapDbTickRow(base);
        ok(slim !== null && slim.isBuy === true && slim.ts === T0, 'mapDbTickRow 基本映射');
        ok(slim.blockNumber === 123 && slim.priceReliable === true, 'mapDbTickRow blockNumber 数值化 + 可靠');
        ok(slim.priceUsd === 9e-6, 'mapDbTickRow priceUsd');
        ok(mapDbTickRow({ ...base, bnb_amount: 0.0005 }).priceReliable === false, '尘(<0.001) 不可靠');
        ok(mapDbTickRow({ ...base, price_outlier: true }).priceReliable === false, 'outlier 不可靠');
        const zeroPx = mapDbTickRow({ ...base, price_bnb: 0 });
        ok(zeroPx.priceBnb === 0 && zeroPx.priceReliable === false, 'price_bnb≤0 → priceBnb=0 不可靠');
        ok(mapDbTickRow({ ...base, trader_address: null }) === null, '缺 trader → null');
        ok(mapDbTickRow({ ...base, block_time: 'not-a-date' }) === null, '坏 block_time → null');
    }

    // ── dbManager 打桩（watcher 架构测试同款：置 client/isInitialized，被测模块惰性取用）──
    const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
    const savedClient = dbManager.client, savedInit = dbManager.isInitialized;

    /** 合成 DB tick 行（重启前拉盘 + 重启后回落的失真场景） */
    function dbRow(id, sec, priceBnb, o = {}) {
        return {
            id,
            token_address: o.token ?? 'TOK_FH',
            trader_address: '0xt' + id,
            trade_type: o.isBuy === false ? 'sell' : 'buy',
            block_time: new Date(s(sec)).toISOString(),
            block_number: Math.floor(sec / 3),
            bnb_amount: o.bnb ?? 0.01,
            price_bnb: priceBnb,
            price_usd: priceBnb * BNB_USD,
            price_outlier: o.outlier ?? false,
        };
    }

    /**
     * 假 Supabase client：wss_events / wss_price_ticks / token_profiles 三表链式打桩。
     * ticksPages: [{data,error}] 依次出队（模拟分页）；tickQuery 计数器供"未查询"断言。
     */
    function stubDb({ createEvent, ticksPages, upsertError } = {}) {
        const db = { upserts: [], tickQueries: 0, eventQueries: 0 };
        db.client = {
            from(name) {
                if (name === 'wss_events') {
                    const chain = {
                        select: () => chain, eq: () => chain,
                        limit: () => { db.eventQueries++; return Promise.resolve(createEvent ?? { data: [], error: null }); },
                    };
                    return chain;
                }
                if (name === 'wss_price_ticks') {
                    const chain = {
                        select: () => chain, eq: () => chain, gt: () => chain, order: () => chain,
                        range: () => {
                            db.tickQueries++;
                            const page = (ticksPages && ticksPages.length) ? ticksPages.shift() : { data: [], error: null };
                            return Promise.resolve(page);
                        },
                    };
                    return chain;
                }
                if (name === 'token_profiles') {
                    return {
                        upsert: (row) => { db.upserts.push(row); return Promise.resolve({ error: upsertError ?? null }); },
                    };
                }
                throw new Error('测试未预期的表: ' + name);
            },
        };
        return db;
    }

    const mkUnregistered = (o = {}) => ({
        createdAtMs: s(0), registered: false, tradeCount: 61, totalSupply: 0,
        _clsTicks: [{ ts: s(0), bnbAmount: 0.01 }, { ts: s(62), bnbAmount: 0.01 }],
        _lastBigTickAt: null, _relHighestAt: 0, firstTickAt: s(0),
        _relHighestPriceBnb: 0, _relPriceBnb: 0, _relHighestPriceUsd: 0,
        ...o,
    });

    // 6.2 未注册 → 全史路径：base=真实首价 1e-8，全史峰 4e-8 → +300%（失真首例回归：
    //     FA 快照口径只会看到重启后 ~平盘段，涨幅 ≈0）
    {
        const ramp = [1.0, 1.2, 1.5, 1.8, 2.2, 2.6, 3.1, 3.6, 4.0];      // 0..40s 拉到峰（sec 间隔 5）
        const rows = ramp.map((p, i) => dbRow(i + 1, i * 5, p * 1e-8));
        rows.push(dbRow(10, 50, 3.6e-8), dbRow(11, 55, 3.6e-8), dbRow(12, 60, 3.6e-8)); // 回落 -10% 无闪崩
        const db = stubDb({
            createEvent: { data: [{ platform: 'flap', payload: {} }], error: null },  // flap → 1e9
            ticksPages: [{ data: rows, error: null }],
        });
        dbManager.isInitialized = true;
        dbManager.client = db.client;

        let cbRow = null;
        const opb = new OnlineProfileBuilder({ enabled: true }, null, (addr, row) => { cbRow = row; });
        const st = mkUnregistered(); // FA 视角：totalSupply=0、可靠价链只有重启后段
        await opb._classifyAndPersist('TOK_FH', st, 'idle: 93.0s > 60s', false, Infinity, null);

        ok(db.tickQueries === 1 && db.eventQueries === 1, '全史路径查 ticks+create 事件');
        ok(db.upserts.length === 1, '全史路径落库一行');
        const row = db.upserts[0];
        ok(row.source === 'online' && row.token_address === 'TOK_FH', '全史行 source=online');
        approx(row.max_change_percent, 300, 1e-6, '全史 max_change=+300%（base=真实首价 1e-8→峰 4e-8）');
        approx(row.final_change_percent, 260, 1e-6, '全史 final_change=+260%');
        approx(row.peak_mcap_usd, 4e-8 * BNB_USD * 1e9, 1e-4, 'flap totalSupply=1e9 → peak mcap=24K');
        ok(row.category === 'high_mcap', '全史分类 high_mcap（24K≥15K 无闪崩）', row.category);
        ok(/full_history/.test(row.profile.reason), 'reason 标注 full_history', row.profile.reason);
        ok(cbRow === row, 'onProfileClassified 收到全史行');
    }

    // 6.3 全史失败 → fail-closed：不写失真行 + 解除 _profiled（扫描 60s 后重试）
    {
        const db = stubDb({
            createEvent: { data: [{ platform: 'fourmeme', payload: { totalSupply: 1e9 } }], error: null },
            ticksPages: [{ data: null, error: { message: 'boom' } }],
        });
        dbManager.isInitialized = true;
        dbManager.client = db.client;

        const opb = new OnlineProfileBuilder({ enabled: true }, null);
        opb._profiled.add('TOK_FH2'); // 模拟 _enqueueClassification 已标记
        await opb._classifyAndPersist('TOK_FH2', mkUnregistered(), 'idle: 93.0s > 60s', false, Infinity, null);
        ok(db.upserts.length === 0, '查询失败不落库');
        ok(!opb._profiled.has('TOK_FH2'), '失败解除 _profiled（待扫描重试）');
    }

    // 6.4 registered=true → FA 快照路径不查全史（回归保护）
    {
        const db = stubDb(); // 无 ticksPages → 若被查询返回空页
        dbManager.isInitialized = true;
        dbManager.client = db.client;

        const opb = new OnlineProfileBuilder({ enabled: true }, null);
        const st = {
            createdAtMs: s(0), registered: true, tradeCount: 13, totalSupply: SUPPLY,
            _relHighestPriceBnb: pb(7000), _relPriceBnb: pb(7000), _relFirstPriceBnb: pb(5000),
            _relHighestPriceUsd: pb(7000) * BNB_USD,
            _relHighestAt: s(60), firstTickAt: s(0), lastTickAt: s(60),
            _afterFirst9sReliableCount: 5, _beforeFirst9sPeakMinBnb: pb(5000),
            _afterFirst9sPeakPriceBnb: pb(7000),
            uniqueTraders: new Set(['a']), totalBuyBnb: 0.1, totalSellBnb: 0.1,
            firstPriceBnb: pb(5000), buyCount: 7, sellCount: 6, _clsTicks: [],
        };
        await opb._classifyAndPersist('TOK_REG', st, 'idle: 62s > 60s', false, 60, null);
        ok(db.tickQueries === 0 && db.eventQueries === 0, 'registered 路径不查 ticks/事件表');
        ok(db.upserts.length === 1, 'registered 路径 FA 快照落库');
        approx(db.upserts[0].max_change_percent, 40, 1e-6, 'registered 路径涨幅来自 FA 标量（+40%）');
    }

    // 6.5 未注册 minTicks 门放行（FA tradeCount 只计重启后 tick；门交给 classifyToken 全史判）
    {
        const opb = new OnlineProfileBuilder({ enabled: true }, null);
        const calls = [];
        opb._classifyAndPersist = async (...a) => { calls.push(a); };
        opb.checkAndEnqueue('TOK_LOW', mkUnregistered({ tradeCount: 9 }), s(62));
        ok(calls.length === 1, '未注册 tradeCount<minTicks 仍触发（全史路径自有 MIN_TICKS 门）');

        const opb2 = new OnlineProfileBuilder({ enabled: true }, null);
        const calls2 = [];
        opb2._classifyAndPersist = async (...a) => { calls2.push(a); };
        opb2.checkAndEnqueue('TOK_LOW2', mkUnregistered({ tradeCount: 9, registered: true }), s(62));
        ok(calls2.length === 0, '已注册 tradeCount<minTicks 仍拦截（语义不变）');
    }

    // 还原打桩（防污染后续同进程测试）
    dbManager.client = savedClient;
    dbManager.isInitialized = savedInit;
}

// ═══════════ 运行 ═══════════
section1();
section2();
section3();
section5();
section6().then(() => {
    console.log(`\n结果：${passed} 通过 / ${failed} 失败${failed === 0 ? ' 全部通过 ✅' : ' ❌'}`);
    process.exit(failed === 0 ? 0 : 1);
});
