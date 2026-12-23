#!/usr/bin/env node
/**
 * pumpfun 回迁批 1 因子测试（零 DB，合成 tick）
 *
 * 1) 存活键零 diff 回归：git show 7cbbdee（2026-10-13 因子清理前）的 FA 基线写入
 *    src/services/_fa_baseline_tmp.cjs（同目录使内部相对 require 可解析），同一确定性
 *    合成序列喂基线/新版，采样 buildFactorMap 对基线输出的每个【存活】键做 Object.is
 *    级对比（含中途 setBuyState/clearBuyState 的持仓键）——清理删除 68 死键后，
 *    存活 111 键因子行为零变化的硬门槛。
 * 2) 存活因子场景断言：K 组对敲/集中度/bigHolder/RSI 全量重算/warmup null/
 *    砸速/单块跌幅链结算时机/peakProfitPct/首块脉冲/null 语义矩阵/断流。
 * 3) getFactorKeys 差集：新增 0；丢失集精确 = 68 删除键（键拼写防回归）。
 *
 * 用法：node test/_test_fourmeme_fa_factors.cjs
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
// TPA 键清单随 tpa-factor-keys 模块删除（TPA 重构 2026-11-29）在此内联——DELETED_KEYS
// 对拍用：基线（7cbbdee）getFactorKeys 手动并入的 TPAPre_*/TPAAnalyzed 键，现行 FA 已整体删除
const TPA_DELETED_KEYS = [
  'TPAAnalyzed', 'TPAPre_retention', 'TPAPre_asofRelFirst',
  'TPAPre_walletHoldingPct', 'TPAPre_tokenScore',
  'TPAPre_analyzeDurationMs', 'TPAPre_analyzedAgeSec',
  'TPAPre_zhuangScore', 'TPAPre_retailScore', 'TPAPre_newWalletScore', 'TPAPre_neutralScore',
  'TPAPre_minZR', 'TPAPre_gapZR',
  'TPAPre_zhuangRetailRatio', 'TPAPre_zhuangRetailRatioInfinite',
  'TPAPre_zhuangPct', 'TPAPre_newWalletPct', 'TPAPre_retailPct', 'TPAPre_neutralPct',
  'TPAPre_zhuangHolderCount',
  'TPAPre_gmgnUserPct', 'TPAPre_gmgnExempt',
];

const ROOT = path.resolve(__dirname, '..');
const BASELINE_COMMIT = '7cbbdee'; // 2026-10-13 因子清理（删 68 死键）前的最后 commit（固定，勿随 HEAD 推进改）
const BASELINE_PATH = path.join(ROOT, 'src', 'services', '_fa_baseline_tmp.cjs');

// 2026-10-13 清理删除的 68 死键（DB 策略/实验零引用 + 观察快照白名单零引用；
// 裁定记录见 auto-memory）+ 2026-10-15 cycle 分桶路由机制删除的 5 键。
// scenarioFactorKeys 断言丢失集与此精确相等。
const DELETED_KEYS = [
    ...TPA_DELETED_KEYS, // TPA 键族（重构 2026-11-29 整体迁出 FA：TPA=统一门层独立门段）
    'bigHolderDumpBnb3s', 'bigHolderDumpBnb9s', 'bigHolderEarlyPresent', 'bigHolderEarlyShare',
    'bigHolderLatePresent', 'bigHolderLateShare', 'bigHolderPresentRatio',
    'blockLowMcapBnb', 'blockLowMcapUsd', 'blocksSinceHighest', 'bnbPerSecondSlide',
    'buySellVolumeRatio5m', 'buyVolumeBnb5m', 'buysPerMin',
    'creatorPriorCnt24h', 'creatorRecentHitRate3', 'cumBuyTop5Share', 'ddConfirmSellFlag',
    'cycleGapMedianMs', 'cycleTps30s',
    'klineBarReturn', 'klineBodyPct', 'klineBsRatio', 'klineConsecUp',
    'klineRange5', 'klineTrendSampleSize', 'klineTrendSlope', 'klineVolBnb',
    'lastSwingLowPrice', 'lastSwingLowRsi',
    'max3BlockDropPct', 'maxCumBuyShare', 'maxDdSinceHighestPct', 'maxSingleBuyBnb',
    'maxSingleSellBnb', 'msSinceHighest',
    'nBuysMa10', 'newTradersPerSecondSlide', 'newWalletsSlide',
    'peakFallSpeedPctPerSec', 'postPeakSlope', 'postPulseConsecUp',
    'prevSwingLowPrice', 'prevSwingLowRsi', 'recentDrawdownFromWindowHighPct',
    'riseFromBlockLowPct', 'riseFromLow6s',
    'rsi14', 'rsi14Bar15m', 'rsi14Bar15mRt', 'rsi14Bar15s', 'rsi14Bar5m', 'rsi14Bar5mRt',
    'rsi14PostProtect', 'rsi30Sec', 'rsi60Sec',
    'rsi9', 'rsi9Bar15m', 'rsi9Bar15mRt', 'rsi9Bar5m', 'rsi9PostProtect', 'rsi9Sec',
    'secondsSinceDeepDrop70', 'sellVolumeBnb5m', 'sellsPerMin', 'slopePct20',
    'spikeCurveRatio', 'tickFlowOk', 'tokenCycle', 'tokenCycleRaw',
    'tokenCycleAgeSec', 'tradesPerMin', 'tradesPerSecondSlide',
    // 2026-12-15 其它区域精简：无消费/已删类型 FA 键（基线存在的 3 键；其余 8 键为清理后新增，从 ADDED_KEYS 移除）
    'sellVolumeBnb', 'priceTrendSlope', 'recentRiseFromWindowLowPct',
];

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

function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

let txSeq = 0;
function mkTick(token, ts, isBuy, priceBnb, bnbAmount, trader, block, tokenAmount) {
    return {
        token_address: token,
        trade_type: isBuy ? 'buy' : 'sell',
        trader_address: trader,
        price_bnb: priceBnb,
        price_usd: priceBnb > 0 ? priceBnb * 600 : null,
        bnb_amount: bnbAmount,
        token_amount: tokenAmount,
        block_number: block,
        timestamp: ts,
        tx_hash: '0x' + (++txSeq).toString(16).padStart(8, '0'),
        // 真实 log_index 是块内全局严格递增（UNIQUE(tx_hash,log_index)）——合成数据用全局
        // 递增序对齐该不变量（2026-10-14 鸡蛋案 chainLate 判据上线后，恒 0 的旧形状会把
        // 同块第二笔误判迟到拦出价格链）；跨块时 block 比较先行短路，li 数值本身无约束
        log_index: txSeq,
    };
}

/** 确定性合成序列：3 token 随机走 + 尘门跨越 + 离群价 + 同秒/多秒间隔 */
function makeSyntheticSequence() {
    const rng = mulberry32(20260922);
    const tokens = ['TOK_AAAA', 'TOK_BBBB', 'TOK_CCCC'];
    const traders = Array.from({ length: 20 }, (_, i) => '0xtrader' + i.toString(16).padStart(2, '0'));
    const all = [];
    tokens.forEach((tok, ti) => {
        const n = [700, 200, 150][ti];
        let ts = 1758500000000 + ti * 1000;
        let block = 50000000 + ti * 1000;
        let price = 2e-7 * (1 + ti);
        for (let i = 0; i < n; i++) {
            const drift = (rng() - 0.48) * 0.12;
            price = Math.max(price * (1 + drift), 1e-9);
            let p = price;
            if (i > 5 && i % 97 === 0) p = price * 3000; // 离群毒价
            const bnb = Math.exp(Math.log(0.0005) + rng() * (Math.log(0.5) - Math.log(0.0005))); // log-uniform 跨 0.002 尘门
            const isBuy = rng() < 0.55;
            const amt = Math.round(bnb / Math.max(price, 1e-12) * 1e6) / 1e6;
            all.push(mkTick(tok, ts, isBuy, p, Math.round(bnb * 1e6) / 1e6,
                traders[Math.floor(rng() * traders.length)], block, amt));
            ts += Math.round(rng() < 0.15 ? rng() * 900 : 500 + rng() * 2500);
            if (rng() < 0.4) block += 1;
        }
    });
    all.sort((a, b) => a.timestamp - b.timestamp || a.tx_hash.localeCompare(b.tx_hash));
    return { ticks: all, tokens, traders };
}

// ─────────── 1) 存活键零 diff 回归 ───────────

function runZeroDiff(baselineMod, currentMod) {
    fs.writeFileSync(BASELINE_PATH, execSync(
        `git show ${BASELINE_COMMIT}:src/services/FourMemeFactorAggregator.js`,
        { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
    ));
    const BaselineFA = require(BASELINE_PATH);
    const CurrentFA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator'));

    // 存活键集（当前 FA 全量键探针）：零 diff 只对比基线输出中仍存活的键——
    // 删除键在当前输出恒缺席（其缺席由 scenarioFactorKeys 的丢失集断言锁定）
    const surviving = new CurrentFA({}).getFactorKeys();
    // 2026-10-14 holderTrend slot 化（用户裁定①原地改语义：10s 墙钟桶 → blockNumber 桶
    // ≈4s 窗）：11 键有意断代，不参与基线零 diff（本序列 tick 间隔 0.5-3s 与块推进
    // 不同步，两机制必产生不同序列）；行为契约由 _test_holder_trend_slot_series 专属锁定
    const HOLDER_TREND_KEYS = new Set([
        'holderTrendDataPoints', 'holderTrendGrowthRatio', 'holderTrendRiseRatio', 'holderTrendCV',
        'holderTrendRecentDecreaseCount', 'holderTrendRecentDecreaseRatio', 'holderTrendConsecutiveDecreases',
        'holderTrendHolderCountUp', 'holderTrendMedianUp', 'holderTrendSlope', 'holderTrendStrengthScore',
    ]);
    for (const k of HOLDER_TREND_KEYS) surviving.delete(k);
    // 2026-10-28 T84（722cd8e）市值量纲全局 BNB 切换：marketCap/fdv/peakMarketCapSinceLastBuy
    // 从 USD 域（priceBnb×totalSupply×bnbUsd）换 BNB 域（priceBnb×totalSupply，对齐 DB 行/回测口径），
    // 对基线（7cbbdee USD 域）恒差 bnbUsd 倍=有意断代；行为契约由 _test_mcap_bnb_domain.cjs
    // 专属锁定（T84 commit 时漏登记，2026-10-28 T87 批次补）
    surviving.delete('marketCap');
    surviving.delete('fdv');
    surviving.delete('peakMarketCapSinceLastBuy');

    const { ticks, tokens } = makeSyntheticSequence();
    const base = new BaselineFA({});
    const cur = new CurrentFA({});
    for (const t of tokens) {
        const info = { createdAtMs: 1758500000000 - 2000, totalSupply: 1e9, symbol: t.slice(4) };
        base.registerToken(t, info);
        cur.registerToken(t, info);
    }

    // 穿插持仓生命周期（触发 positionFactors 键路径），采样点固定
    const buyAt = { 250: [tokens[0]], 500: [tokens[1]] };
    const clearAt = { 600: [tokens[0]] };

    let diffs = 0;
    const diffKeys = new Set();
    const check = (label) => {
        for (const t of tokens) {
            const lastTs = lastTsByToken.get(t);
            if (lastTs === undefined) continue;
            const ob = base.buildFactorMap(t, lastTs);
            const oc = cur.buildFactorMap(t, lastTs);
            if (!ob) continue;
            for (const k of Object.keys(ob)) {
                if (!surviving.has(k)) continue; // 2026-10-13 清理删除键：基线有、当前无（预期缺席）
                const a = ob[k];
                const b = oc === null ? undefined : oc[k];
                // 2026-10-22 去 NULL 裁定：crashSpeedPctPerSec 无暴跌/横盘/反弹收复
                // 由 null → 0（「最低是 0」，门侧裸比较 crashSpeedPctPerSec > -10 放行
                // 与原 IS NULL 臂逐输入等价）——该形状豁免，其余任何 diff（数值变化）仍零容忍
                if (k === 'crashSpeedPctPerSec' && a === null && b === 0) continue;
                if (!Object.is(a, b)) {
                    diffs++;
                    diffKeys.add(`${label}:${t}:${k}(${a} → ${b})`);
                }
            }
        }
    };
    const lastTsByToken = new Map();

    ticks.forEach((tick, i) => {
        base.processTick(tick, { emitFactors: false });
        cur.processTick(tick, { emitFactors: false });
        lastTsByToken.set(tick.token_address, tick.timestamp);
        if (buyAt[i]) {
            for (const t of buyAt[i]) {
                const bs = { buyPriceBnb: 3e-7, buyPriceUsd: 2e-4, buyTime: tick.timestamp };
                base.setBuyState(t, bs);
                cur.setBuyState(t, bs);
            }
        }
        if (clearAt[i]) {
            for (const t of clearAt[i]) { base.clearBuyState(t); cur.clearBuyState(t); }
        }
        if (i % 50 === 0 || i === ticks.length - 1) check(`i${i}`);
    });

    if (diffs > 0) {
        for (const d of [...diffKeys].slice(0, 20)) console.error(`    diff: ${d}`);
    }
    ok(diffs === 0, `存活键零 diff 回归（${ticks.length} ticks，全程采样，含持仓生命周期）`, `${diffs} 处 diff`);
    return CurrentFA;
}

// ─────────── 2) 存活因子场景断言 ───────────

function scenarioKOverlap(FA) {
    const fa = new FA({});
    const T = 'T_KOVERLAP', t0 = 1758600000000;
    fa.registerToken(T, { createdAtMs: t0 - 1000, totalSupply: 1e9 });
    fa.processTick(mkTick(T, t0, true, 10, 1.0, '0xA', 100, 1000), { emitFactors: false });
    fa.processTick(mkTick(T, t0 + 1000, false, 10, 0.5, '0xA', 100, 500), { emitFactors: false });
    fa.processTick(mkTick(T, t0 + 2000, true, 10, 0.3, '0xB', 101, 300), { emitFactors: false });
    const f = fa.buildFactorMap(T, t0 + 2000);
    approx(f.counterpartyOverlapRate, 0.5, 1e-12, 'K组：两栖地址占比 1/2');
    approx(f.counterpartyOverlapVolume, 1.5 / 1.8, 1e-12, 'K组：双边量交集 1.5/1.8');
}

function scenarioConcentration(FA) {
    const fa = new FA({});
    const T = 'T_CONC', t0 = 1758600000000;
    fa.registerToken(T, { createdAtMs: t0 - 1000, totalSupply: 1000 });
    const nets = [['0x1', 300], ['0x2', 200], ['0x3', 100], ['0x4', 50], ['0x5', 50]];
    nets.forEach(([w, amt], i) => {
        fa.processTick(mkTick(T, t0 + i * 1000, true, 1, 0.01, w, 200 + i, amt), { emitFactors: false });
    });
    const f = fa.buildFactorMap(T, t0 + 5000);
    approx(f.top3HolderShare, 0.6, 1e-12, '集中度：top3 = 600/1000');
    approx(f.top5HolderShare, 0.7, 1e-12, '集中度：top5 = 700/1000');
    // totalSupply 缺失（=0）→ shares 族 null fail-closed
    const fa2 = new FA({});
    const T2 = 'T_NOSUPPLY';
    fa2.registerToken(T2, { createdAtMs: t0 - 1000, totalSupply: 0 });
    fa2.processTick(mkTick(T2, t0, true, 1, 0.01, '0x1', 300, 100), { emitFactors: false });
    const f2 = fa2.buildFactorMap(T2, t0);
    ok(f2.top3HolderShare === null && f2.top5HolderShare === null
        && f2.bigHolderShare === null, 'totalSupply=0 → shares 族全 null fail-closed',
        f2.top3HolderShare);
}

function scenarioBigHolder(FA) {
    const fa = new FA({});
    const T = 'T_BH', t0 = 1758600000000;
    fa.registerToken(T, { createdAtMs: t0 - 1000, totalSupply: 1e6 });
    // A 累计买 1.2（跨门槛）后清仓；B 累计买 1.5（跨门槛）在场
    fa.processTick(mkTick(T, t0, true, 10, 1.2, '0xA', 200, 600), { emitFactors: false });
    const tSell = t0 + 1000;
    fa.processTick(mkTick(T, tSell, false, 10, 1.0, '0xA', 201, 600), { emitFactors: false }); // A 清仓（净持仓 0，累计买入留痕）
    fa.processTick(mkTick(T, t0 + 2000, true, 10, 1.5, '0xB', 205, 700), { emitFactors: false });
    const f = fa.buildFactorMap(T, tSell + 1000);
    ok(f.bigHolderTotal === 2, '大户：W 群体总数=2（A、B 跨 1.0 门槛；只看累计买入）', f.bigHolderTotal);
    ok(f.bigHolderPresent === 1, '大户：在场=1（A 清仓净持仓 0）', f.bigHolderPresent);
}

function scenarioRsi(FA) {
    const fa = new FA({});
    const T = 'T_RSI', t0 = 1758600000000;
    fa.registerToken(T, { createdAtMs: t0 - 1000, totalSupply: 1e9 });
    const rng = mulberry32(42);
    let price = 100;
    const allSecCloses = [];
    let lastSec = null;
    for (let s = 0; s < 80; s++) {
        price = Math.max(price * (1 + (rng() - 0.5) * 0.1), 1);
        const ts = t0 + s * 1000 + 500;
        fa.processTick(mkTick(T, ts, true, price, 0.01, '0xR', 300 + s, 100), { emitFactors: false });
        fa.processTick(mkTick(T, ts + 200, false, price * 1.001, 0.01, '0xR2', 300 + s, 50), { emitFactors: false });
        // 下一秒的首 tick 会闭合上一秒——记录"已闭合秒收盘"全集（同秒末笔覆盖）
        const sec = Math.floor((ts + 200) / 1000);
        if (lastSec !== null && sec > lastSec) allSecCloses.push(lastClose);
        lastSec = sec; lastClose = price * 1.001;
    }
    // 收尾：闭合最后秒
    fa.processTick(mkTick(T, t0 + 80500, true, price, 0.01, '0xR', 400, 100), { emitFactors: false });
    if (lastSec !== null) allSecCloses.push(lastClose);
    // 同款环形窗（secRsiMaxBars=60）：FA 侧 _secCloses 超 60 即 shift，重建序列须同裁
    while (allSecCloses.length > fa._fp.secRsiMaxBars) allSecCloses.shift();

    const f = fa.buildFactorMap(T, t0 + 80500);
    const full14 = fa._rsi(allSecCloses, 14);
    ok(f.rsi14Sec !== null && full14 !== null, 'RSI：双方均已过 warmup', f.rsi14Sec);
    approx(f.rsi14Sec, full14, 1e-9, 'RSI 对拍：rsi14Sec = 全量重算（已闭合秒序列）');
    // warmup fail-closed：全新 token 少量收盘
    const fa2 = new FA({});
    const T2 = 'T_RSIWARM';
    fa2.registerToken(T2, { createdAtMs: t0, totalSupply: 1e9 });
    for (let s = 0; s < 3; s++) {
        fa2.processTick(mkTick(T2, t0 + s * 1000 + 100, true, 100 + s, 0.01, '0xW', 500 + s, 10), { emitFactors: false });
    }
    const f2 = fa2.buildFactorMap(T2, t0 + 3100);
    ok(f2.rsi14Sec === null, 'RSI warmup null fail-closed', f2.rsi14Sec);
}

function scenarioCrashSpeed(FA) {
    const fa = new FA({});
    const T = 'T_PEAK', t0 = 1758600000000;
    fa.registerToken(T, { createdAtMs: t0 - 1000, totalSupply: 1e9 });
    fa.processTick(mkTick(T, t0, true, 100, 0.01, '0xP', 600, 10), { emitFactors: false });
    const tCrash = t0 + 10000;
    fa.processTick(mkTick(T, tCrash, true, 25, 0.01, '0xP', 604, 10), { emitFactors: false }); // -75%
    const f = fa.buildFactorMap(T, tCrash);
    approx(f.crashSpeedPctPerSec, -7.5, 1e-6, '砸速：-75% / 10s（分母钳 3s 不生效）');
    // 新高重置
    const tNewHigh = t0 + 20000;
    fa.processTick(mkTick(T, tNewHigh, true, 120, 0.01, '0xP', 610, 10), { emitFactors: false });
    const f2 = fa.buildFactorMap(T, tNewHigh);
    ok(f2.crashSpeedPctPerSec === 0, '创新高 → crashSpeed 0（无暴跌=速度 0，2026-10-22 去 NULL）', f2.crashSpeedPctPerSec);
}

function scenarioMaxBlockDrop(FA) {
    const fa = new FA({});
    const T = 'T_BLKDROP', t0 = 1758600000000;
    fa.registerToken(T, { createdAtMs: t0 - 1000, totalSupply: 1e9 });
    fa.processTick(mkTick(T, t0, true, 100, 0.01, '0xD', 700, 10), { emitFactors: false });
    fa.processTick(mkTick(T, t0 + 1000, true, 110, 0.01, '0xD', 700, 10), { emitFactors: false }); // block700 close=110 high=110
    fa.processTick(mkTick(T, t0 + 4000, true, 66, 0.01, '0xD', 701, 10), { emitFactors: false });  // block701 首笔：结算 (null,110) 跳过；close=66
    const f1 = fa.buildFactorMap(T, t0 + 4000);
    ok(f1.maxBlockDropPct === null, '相邻对未结算（需下一块首 tick）→ null', f1.maxBlockDropPct);
    fa.processTick(mkTick(T, t0 + 5000, true, 60, 0.01, '0xD', 701, 10), { emitFactors: false }); // 同块第二笔 close=60 high=66 → intra 9.09%
    const f2 = fa.buildFactorMap(T, t0 + 5000);
    approx(f2.maxBlockDropPct, (66 - 60) / 66 * 100, 1e-9, '块内瞬时回落 (66→60)');
    fa.processTick(mkTick(T, t0 + 7000, true, 60, 0.01, '0xD', 702, 10), { emitFactors: false }); // block702 首笔：结算 (110,60) = 45.45%
    const f3 = fa.buildFactorMap(T, t0 + 7000);
    approx(f3.maxBlockDropPct, (110 - 60) / 110 * 100, 1e-9, '相邻块收盘对结算 (110→60)');
}

function scenarioPeakProfit(FA) {
    const fa = new FA({});
    const T = 'T_DDC', t0 = 1758600000000;
    fa.registerToken(T, { createdAtMs: t0 - 1000, totalSupply: 1e9 });
    fa.processTick(mkTick(T, t0, true, 100, 0.01, '0xD', 800, 10), { emitFactors: false });
    fa.setBuyState(T, { buyPriceBnb: 100, buyPriceUsd: 60000, buyTime: t0 });
    fa.processTick(mkTick(T, t0 + 1000, true, 120, 0.01, '0xD', 801, 10), { emitFactors: false }); // 峰 120
    const f1 = fa.buildFactorMap(T, t0 + 1000);
    approx(f1.peakProfitPct, 20, 1e-9, 'peakProfitPct=+20（先推进后读取）');
    fa.processTick(mkTick(T, t0 + 2000, true, 95, 0.01, '0xD', 802, 10), { emitFactors: false }); // -20.8%
    const f3 = fa.buildFactorMap(T, t0 + 2000);
    approx(f3.peakProfitPct, 20, 1e-9, '回撤不降低 peakProfitPct running max');
    // running max 跨清仓：新仓归零后重新推进
    fa.processTick(mkTick(T, t0 + 4000, true, 118, 0.01, '0xD', 804, 10), { emitFactors: false });
    const holder = fa.getHolderFactors(T, 'default', t0 + 4000);
    ok(holder !== null && holder.peakProfitPct === 20,
        'getHolderFactors 同步暴露 H 组 peakProfitPct', holder && holder.peakProfitPct);
}

function scenarioFirstBlockPulse(FA) {
    const fa = new FA({});
    const T = 'T_PULSE', t0 = 1758600000000;
    fa.registerToken(T, { createdAtMs: t0 - 1000, totalSupply: 1e9 });
    fa.processTick(mkTick(T, t0, true, 10, 0.5, '0xF', 900, 50), { emitFactors: false });  // 首买 anchor
    const f1 = fa.buildFactorMap(T, t0 + 500);
    ok(f1.firstBlockBuyShare === null, '首块脉冲：窗口未冻结 → null', f1.firstBlockBuyShare);
    fa.processTick(mkTick(T, t0 + 1000, true, 10, 0.3, '0xF', 900, 30), { emitFactors: false });  // 窗内
    fa.processTick(mkTick(T, t0 + 4000, true, 10, 0.2, '0xF2', 902, 20), { emitFactors: false }); // 窗外
    const f2 = fa.buildFactorMap(T, t0 + 4000);
    approx(f2.firstBlockBuyShare, 0.8, 1e-12, '首块脉冲：0.8 / 总买 1.0');
}

function scenarioOutOfOrderBlock(FA) {
    const fa = new FA({});
    const T = 'T_OOO', t0 = 1758600000000;
    fa.registerToken(T, { createdAtMs: t0 - 1000, totalSupply: 1e9 });
    fa.processTick(mkTick(T, t0, true, 100, 0.01, '0xO', 1200, 10), { emitFactors: false });        // block1200 close=100
    fa.processTick(mkTick(T, t0 + 500, true, 1, 0.01, '0xO', 1198, 10), { emitFactors: false });    // 回退 block：块链忽略
    fa.processTick(mkTick(T, t0 + 3500, true, 100, 0.01, '0xO', 1201, 10), { emitFactors: false }); // block1201：结算 (null,100) 跳过
    const f = fa.buildFactorMap(T, t0 + 3500);
    ok(f.maxBlockDropPct === null, '乱序 block：回退 tick 不污染单块跌幅链（无跌幅证据 → null）', f.maxBlockDropPct);
}

function scenarioIdle(FA) {
    const fa = new FA({});
    const T = 'T_IDLE', t0 = 1758600000000;
    fa.registerToken(T, { createdAtMs: t0, totalSupply: 1e9 });
    const f0 = fa.buildFactorMap(T, t0);
    ok(f0.idleSecSinceLastTick === null, '无 tick → 断流键 null（不误判）', f0.idleSecSinceLastTick);
    fa.processTick(mkTick(T, t0, true, 10, 0.01, '0xI', 1500, 10), { emitFactors: false });
    const f1 = fa.buildFactorMap(T, t0 + 5000);
    approx(f1.idleSecSinceLastTick, 5, 1e-9, 'idleSecSinceLastTick=5');
    const f2 = fa.buildFactorMap(T, t0 + 200000);
    approx(f2.idleSecSinceLastTick, 200, 1e-9, 'idleSecSinceLastTick=200');
}

// ─────────── 名单因子（回迁批 3.3）───────────

function scenarioListFactors(FA) {
    const t0 = 1758800000000;
    const PX = 10; // 价格恒定无离群；block 手写递增

    // ── T185 chg5/chg10/chg30 短窗动量三键（recoveryHold「正在回涨」判据载体）──
    // 口径=BP chgOf 同源：现价 vs W 秒前最近可靠价；窗内无更早价自序列首价起算；
    // cutoff 基准=序列末 ts（断流动量冻结）；尘 tick（<0.002）不进可靠价链不推键
    {
        const fa = new FA({});
        fa.registerToken('T_CHG', { createdAtMs: t0, totalSupply: 1e9 });
        const B = 2000, T = 0.001; // B=bnbAmount 过尘门, T=尘（<minPriceUpdateBnb 0.002）
        // 时间线（秒）: 0 价100 / 4 价110 / 9 价121 / 12 价109 / 16 价120 / 21 价132
        fa.processTick(mkTick('T_CHG', t0 + 0, true, 100, B, '0xA', 1000, 1000), { emitFactors: false });
        fa.processTick(mkTick('T_CHG', t0 + 4000, true, 110, B, '0xA', 1001, 1000), { emitFactors: false });
        fa.processTick(mkTick('T_CHG', t0 + 9000, true, 121, B, '0xA', 1002, 1000), { emitFactors: false });
        fa.processTick(mkTick('T_CHG', t0 + 12000, true, 109, B, '0xA', 1003, 1000), { emitFactors: false });
        fa.processTick(mkTick('T_CHG', t0 + 16000, true, 120, B, '0xA', 1004, 1000), { emitFactors: false });
        fa.processTick(mkTick('T_CHG', t0 + 21000, true, 132, B, '0xA', 1005, 1000), { emitFactors: false });
        const f = fa.buildFactorMap('T_CHG', t0 + 21000);
        // chg5：末 ts=21s，cutoff=16s → 16s 价 120 → (132/120-1)*100 = 10
        ok(f.chg5Pct === 10, `T185 chg5=现价 vs 5s 前最近可靠价（132/120 → 10）`, f.chg5Pct);
        // chg10：cutoff=11s → 9s 价 121 → (132/121-1)*100 ≈ 9.09
        ok(f.chg10Pct === 9.09, `T185 chg10=cutoff 11s 最近价=9s 的 121（→9.09）`, f.chg10Pct);
        // chg30：cutoff=-9s → 窗内无更早价 → 序列首价 100（→32）
        ok(f.chg30Pct === 32, 'T185 chg30=窗内无更早价自首价起算（132/100 → 32）', f.chg30Pct);
        // 尘 tick 不进链：序列末追加尘 tick（17s 价 90）——若进链末价=90、chg5=(90/109-1)
        // ≈-17.43；不进链则序列末仍 21s 的 132 → chg5=(132/120-1)*100=10
        fa.processTick(mkTick('T_CHG', t0 + 17000, true, 90, T, '0xD', 1006, 100), { emitFactors: false });
        const f2 = fa.buildFactorMap('T_CHG', t0 + 17000);
        ok(f2.chg5Pct === 10, 'T185 尘 tick 不进 _relPriceTrend（末价仍 132 vs 16s 的 120 → 10；若尘进链则 -17.43）', f2.chg5Pct);
    }
    {
        // 断流动量冻结：末 tick 后 60s 读数不变（cutoff 基准=序列末 ts 非 now）
        const fa = new FA({});
        fa.registerToken('T_CHG2', { createdAtMs: t0, totalSupply: 1e9 });
        fa.processTick(mkTick('T_CHG2', t0 + 0, true, 100, 1, '0xA', 1000, 1000), { emitFactors: false });
        fa.processTick(mkTick('T_CHG2', t0 + 2000, true, 105, 1, '0xA', 1001, 1000), { emitFactors: false });
        const fNow = fa.buildFactorMap('T_CHG2', t0 + 62000);
        // 序列末 ts=2s：cutoff=-3s 无更早价 → 首价 100 → 5（若误用 now=62s，cutoff=57s
        // 序列全空 → 仍回落首价——两形状在本夹具等价，换断言：值不随 now 漂移）
        ok(fNow.chg5Pct === 5 && fNow.chg10Pct === 5, 'T185 断流冻结：读数不随 now 漂移（末 ts 基准）', fNow.chg5Pct);
    }
    {
        // 空 token（未见任何可靠价）→ null fail-closed（裸比较恒 false 不拦）
        const fa = new FA({});
        fa.registerToken('T_CHG3', { createdAtMs: t0, totalSupply: 1e9 });
        const f = fa.buildFactorMap('T_CHG3', t0 + 1000);
        ok(f.chg5Pct === null && f.chg10Pct === null && f.chg30Pct === null, 'T185 无可靠价 → 三键 null', f.chg5Pct);
    }
    {
        // 摊销裁剪不伤三键：>64 点长序列推 300 tick 后 chg30 仍取真实 30s 前价
        const fa = new FA({});
        fa.registerToken('T_CHG4', { createdAtMs: t0, totalSupply: 1e9 });
        // 0~99s 每 0.5s 一笔 100~150 随机走 + 130s 处价 200（=末价；cutoff 100s → 99.5s 价）
        for (let i = 0; i < 200; i++) {
            const px = 100 + (i % 7) * 3 + (i % 3); // 100~118 波动
            fa.processTick(mkTick('T_CHG4', t0 + i * 500, true, px, 1, '0xA', 1000 + i, 1000), { emitFactors: false });
        }
        fa.processTick(mkTick('T_CHG4', t0 + 130000, true, 200, 1, '0xA', 1300, 1000), { emitFactors: false });
        const f = fa.buildFactorMap('T_CHG4', t0 + 130000);
        // 199 tick（i=199, ts=99.5s）价 = 100+(199%7)*3+(199%3)=100+9+1=110；chg30=(200/110-1)*100≈81.82
        ok(f.chg30Pct === 81.82, `T185 摊销裁剪后 chg30 仍真值（200 vs 99.5s 的 110）`, f.chg30Pct);
    }

    // ── smartBotCount：名单内累计可靠买额 ≥ smartBotMinBuyBnb(0.02) 的地址数 ──
    {
        const fa = new FA({});
        fa.registerToken('T_SB', { createdAtMs: t0, totalSupply: 1e9, creatorAddress: '0xC' });
        FA.setSmartBotWalletsForTest(new Set(['0xA', '0xB']));
        // A：0.012+0.012=0.024 ≥0.02 → 计；B：单笔恰 0.02（≥ 边界）→ 计；
        // Z：5 BNB 非名单 → 不计；尘 tick 0.001（<minPriceUpdateBnb 0.002）不进可靠价链不累计
        fa.processTick(mkTick('T_SB', t0 + 1000, true, PX, 0.012, '0xA', 1000, 120), { emitFactors: false });
        fa.processTick(mkTick('T_SB', t0 + 4000, true, PX, 0.012, '0xA', 1001, 120), { emitFactors: false });
        fa.processTick(mkTick('T_SB', t0 + 7000, true, PX, 0.02, '0xB', 1002, 200), { emitFactors: false });
        fa.processTick(mkTick('T_SB', t0 + 10000, true, PX, 5, '0xZ', 1003, 50000), { emitFactors: false });
        fa.processTick(mkTick('T_SB', t0 + 13000, true, PX, 0.001, '0xA', 1004, 10), { emitFactors: false });
        // A 清仓卖出：_smartBotBuyBnb 只累不减（参与留痕）→ 计数不变
        fa.processTick(mkTick('T_SB', t0 + 16000, false, PX, 0.03, '0xA', 1005, 240), { emitFactors: false });
        const f = fa.buildFactorMap('T_SB', t0 + 16000);
        ok(f.smartBotCount === 2, '名单：A 累计 0.024 + B 恰 0.02 → 2（Z 非名单/尘不计/卖不减）', f.smartBotCount);
    }
    {
        // 名单 null（未加载/加载失败）→ 恒 0 fail-open
        const fa = new FA({});
        FA.setSmartBotWalletsForTest(null);
        fa.registerToken('T_SB2', { createdAtMs: t0, totalSupply: 1e9 });
        fa.processTick(mkTick('T_SB2', t0 + 1000, true, PX, 1, '0xA', 1000, 10000), { emitFactors: false });
        const f = fa.buildFactorMap('T_SB2', t0 + 1000);
        ok(f.smartBotCount === 0, '名单：smart_bot 未加载 → 恒 0（fail-open 观察，不拦交易）', f.smartBotCount);
    }

    // ── sniperHolderShare：top20 净持仓 sniper 占比（creator 豁免；分母=_sum20 非 totalSupply）──
    {
        const fa = new FA({});
        FA.setSniperWalletsForTest(new Set(['0xSNIP']));
        // totalSupply 缺失(0) → top3/top5HolderShare null；sniperHolderShare 分母=_sum20 不受影响
        fa.registerToken('T_SN', { createdAtMs: t0, totalSupply: 0, creatorAddress: '0xC' });
        // 净持仓：0xC(creator) 1000 / 0xSNIP 500 / 0xX 500 / 0xY 买 400 卖 400 → 净 0 不进 top20
        fa.processTick(mkTick('T_SN', t0 + 1000, true, PX, 1, '0xC', 1000, 1000), { emitFactors: false });
        fa.processTick(mkTick('T_SN', t0 + 4000, true, PX, 1, '0xSNIP', 1001, 500), { emitFactors: false });
        fa.processTick(mkTick('T_SN', t0 + 7000, true, PX, 1, '0xX', 1002, 500), { emitFactors: false });
        fa.processTick(mkTick('T_SN', t0 + 10000, true, PX, 0.5, '0xY', 1003, 400), { emitFactors: false });
        fa.processTick(mkTick('T_SN', t0 + 13000, false, PX, 0.5, '0xY', 1004, 400), { emitFactors: false });
        const f = fa.buildFactorMap('T_SN', t0 + 13000);
        approx(f.sniperHolderShare, 25, 1e-9, '名单：top20=[C1000,SNIP500,X500] creator 豁免 → 500/2000=25%');
        ok(f.top5HolderShare === null, '名单：totalSupply=0 → top5 null（对照 sniperHolderShare 不依赖 totalSupply）', f.top5HolderShare);
    }
    {
        // 名单 null → 恒 null fail-closed；名单在但全清仓 _sum20=0 → null
        const fa = new FA({});
        FA.setSniperWalletsForTest(null);
        fa.registerToken('T_SN2', { createdAtMs: t0, totalSupply: 1e9, creatorAddress: '0xC' });
        fa.processTick(mkTick('T_SN2', t0 + 1000, true, PX, 1, '0xSNIP', 1000, 500), { emitFactors: false });
        const f = fa.buildFactorMap('T_SN2', t0 + 1000);
        ok(f.sniperHolderShare === null, '名单：sniper 未加载 → 恒 null（fail-closed，引用键的门不放行）', f.sniperHolderShare);

        FA.setSniperWalletsForTest(new Set(['0xSNIP']));
        fa.processTick(mkTick('T_SN2', t0 + 4000, false, PX, 1, '0xSNIP', 1001, 500), { emitFactors: false });
        const f2 = fa.buildFactorMap('T_SN2', t0 + 4000);
        ok(f2.sniperHolderShare === null, '名单：全清仓 _sum20=0 → null（无分母）', f2.sniperHolderShare);
    }

    // ── 复位（模块级单例跨场景/跨探针共享，防泄漏）──
    FA.setSmartBotWalletsForTest(null);
    FA.setSniperWalletsForTest(null);
}

function scenarioQuoteTokenFactor(FA) {
    // P-20261223-0157-near-grad-mm 新 FA 键 quoteToken 真值表：state.quoteToken 来自 processTick
    // 价格段 tick.quote_token 首个非空 write-once 小写；null=BNB 盘/缺失。
    const mkQ = (addr, o = {}) => Object.assign({
        token_address: addr, trade_type: 'buy', trader_address: '0xq1', sender_address: '0xq1',
        price_bnb: 1e-8, price_usd: 6e-6, bnb_amount: 1, token_amount: 1e6,
        block_number: 100, timestamp: 1790802001000, tx_hash: '0xq' + (++txSeq), log_index: txSeq, platform: 'flap',
    }, o);
    const t0 = 1790802000000;
    const fa = new FA({}, { info() {}, warn() {}, error() {} });
    const A = 'TOK_QUOTE_NULL', B = 'TOK_QUOTE_MAIN', C = 'TOK_QUOTE_MISS';
    for (const a of [A, B, C]) fa.registerToken(a, { createdAtMs: t0, totalSupply: 1e9, symbol: 'Q', platform: 'flap' });
    fa.processTick(mkQ(A, { quote_token: null }), { emitFactors: false });
    fa.processTick(mkQ(B, { quote_token: '0xAbCdEf0000000000000000000000000000000001' }), { emitFactors: false });
    fa.processTick(mkQ(B, { quote_token: '0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF', block_number: 101 }), { emitFactors: false });
    fa.processTick(mkQ(B, { quote_token: null, block_number: 102 }), { emitFactors: false });
    const miss = mkQ(C);
    delete miss.quote_token;
    fa.processTick(miss, { emitFactors: false });
    const fA = fa.buildFactorMap(A, t0 + 2000);
    const fB = fa.buildFactorMap(B, t0 + 2000);
    const fC = fa.buildFactorMap(C, t0 + 2000);
    ok(fA && Object.prototype.hasOwnProperty.call(fA, 'quoteToken') && fA.quoteToken === null,
        'quoteToken 真值表：tick.quote_token=null（BNB 盘）→ null', fA && fA.quoteToken);
    ok(fB && fB.quoteToken === '0xabcdef0000000000000000000000000000000001',
        'quoteToken 真值表：tick.quote_token 混合大小写 → 小写地址（write-once 首非空、后到不覆盖）', fB && fB.quoteToken);
    ok(fC && fC.quoteToken === null,
        'quoteToken 真值表：tick 缺 quote_token 键 → null', fC && fC.quoteToken);
}

function scenarioFactorKeys(FA, baselineKeys) {
    const fa = new FA({});
    const keys = fa.getFactorKeys();
    // 2026-10-13 清理后键集契约：相对删除前基线（7cbbdee），新增恰 = 白名单新键、丢失恰 = 68 删除键。
    // ADDED_KEYS：清理后新增因子（拼写防回归）——2026-10-14 gmgnUserPct（GMGN 用户实时占比，
    // 小王子案替换 TPAPre 快照口径，详见 _test_gmgn_user_pct_factor.cjs）；
    // 2026-10-15 act* 8 键（交易活跃度滑窗，取代同日删除的 cycle 分桶路由，
    // 详见 _test_activity_window_factors.cjs）；
    // 2026-10-15 双口径 5 键（0xc7fe…7777 案：holdDuration 重定义=信号口径 + realHoldDuration
    // 物理持有 + buySignalAt/buyExecutedAt/buyExecutedPriceBnb 执行口径透传，
    // 详见 _test_prebuy_peak_backfill.cjs；buyPriceBnb 同日补顶层映射供快照审计）；
    // 2026-10-16 bundle* 6 键（同 block 首买簇捆绑检测，BITCAT 案 Phase 1 观察键，
    // 详见 _test_bundle_cluster_factors.cjs）；同日 top1HolderCircPct（TOP1 持仓
    // 集中度门键，maxBlockBuyCircPct 的存量替代——用户裁定）；
    // 同日 maxCopyWalletHolderCircPct（最大跟单钱包持仓，FLY 案钱包标签方案，
    // 详见 _test_copy_wallet_roster_factors.cjs）；
    // 2026-10-17 C84 买腿链路重构：narrative 三键注入（narrativeRating/narrativeRounds/
    // narrativeRetryDue，_narrativeFactorOverrides 静态映射，叙事发起条件/单一买条件
    // 消费，详见 _test_fa_narrative_factors.cjs）。earlyTrades* 10 键原属本批迁入，
    // 已于 2026-10-26 T71 整族删除（冻结窗对慢热票失真，门换 tradesNetBuyRatio/
    // tradesRouterPct 全史实时载体，见文件尾 T70 段）——键从白名单移除即 getFactorKeys
    // 探针不再收键
    const ADDED_KEYS = [
        'gmgnUserPct',
        'actBuyBnb', 'actSellBnb', 'actNetBnb', 'actTrades',
        'actTraders', 'actBuyers', 'actSellers', 'actNewTraders',
        'buySignalAt', 'buyExecutedAt', 'buyExecutedPriceBnb', 'realHoldDuration',
        'buyPriceBnb',
        'bundleClusterSize', 'bundleClusterSharePct', 'bundleClusterAmountRatio',
        'bundleClusterEvenGap', 'bundleClusterSameTrader', 'maxBlockBuyCircPct',
        // 2026-10-25 T1 bundle 门存量口径（漏登记随 top2 键补）
        'bundleClusterHoldCircPct',
        // 2026-10-17 Agentum 案方向 C 出生锚定捆绑簇 4 键（10s 滑窗迟到 fire 漏创建块簇；
        // 详见 _test_bundle_cluster_factors.cjs M/N 段与 FA launch* 注释）
        'launchBundleClusterSize', 'launchBundleClusterSharePct',
        'launchEqualClusterWallets', 'launchEqualClusterBnb',
        // T141 2026-11-15 首两波两键（首块首买数/首块+≤2s 首个活跃块首买数；
        // 详见 _test_launch_bundle_factors.cjs I-Q 段）
        'launchFirstBlockWallets', 'launchFirstWaveWallets',
        // T177 2026-11-18 0x6510…7777 案（≥10 捆绑无论买入砸盘都不买）出生窗最大同块
        // 卖出簇钱包数——ladder v30 绝对 veto 载体（详见 _test_launch_bundle_factors.cjs Y 段）
        'launchSellBundleClusterSize',
        // T178 2026-11-18 0xa025…7777 案两波捆绑买入（2 次 ≥5 钱包同块买入且占流动性
        // 过高）波数+占流动性比两键——ladder v31 G4 绝对 veto 载体（详见
        // _test_launch_bundle_factors.cjs Z 段）
        'launchBuyBundleWaves', 'launchBuyBundleDominancePct',
        // T357 2026-12-17 回本猴案：最早两个捆绑波次块的最小钱包数 / 最大块买入额；
        // T391 2026-12-18 追加最早两波次块内单钱包最大买入额（mm_thin_main_blocks 载体；详见 _test_launch_bundle_factors.cjs T357/T391 段）
        'launchBundleWaveMinWallets', 'launchBundleWaveMaxBnb', 'launchBundleWaveMaxWalletBnb', 'launchFirstSecondBuyBnb', 'launchPostFirstSecondMaxWalletBuyBnb',
        // T395 单块价格涨幅两键（全史最大 + 近 30s 窗最大；做市买点帧门 mm_recent_block_rise 判据键）
        'maxBlockRisePct', 'recentMaxBlockRisePct',
        // T358 2026-12-17 幸运小羊案：最近 4/6 秒买单额 + 最近一个 tick 间隔块/秒
        // （mm_tail_quiet 载体；详见 _test_mm_tail_quiet_arm.cjs）
        'tailBuyBnb4s', 'tailBuyBnb6s', 'prevTickGapBlocks', 'prevTickGapSec',
        // T363 2026-12-17 做市币-后段做市（market_maker_late_pit）：窗内笔速 / 近 30s 有交易块数 /
        // 最近 16 个已闭合买入块双钱包买额占比（窗口化做市识别；详见 _test_mm_late_type.cjs）
        'actTradesPerSec', 'actTradesPerSec30s', 'tradedBlkWin30s', 'tradedBlkWin60s', 'bundle2WalletBnbShareWinPct', 'bundle2WalletBnbShareWin32Pct',
        // T179 2026-11-18 bt-v147 瞬时V案做市/作弊团队黑名单（roster 用户裁定集合）
        // 累计买入+命中成员数两键——ladder v32 G5 绝对 veto 载体（详见
        // _test_cheat_crew_roster.cjs）
        'cheatCrewBuyBnb', 'cheatCrewWallets',
        // 2026-10-18 用户点名集合（famous 门原料）+ C96/C97 叙事键（category 透传 +
        // superIP 注入键）——并行批次追加时未同步本白名单（2026-10-20 补）
        'famousCopyWalletCircPct', 'narrativeCategory',
        'narrativeSuperIp', 'narrativeSuperIpSlogan',
        'top1HolderCircPct',
        'maxCopyWalletHolderCircPct',
        // 2026-10-20 乌龟案：sybil 大簇合计持仓门原料（详见 _test_sybil_cluster_factor.cjs）
        'sybilClusterHolderCircPct',
        'narrativeRating', 'narrativeRounds', 'narrativeRetryDue',
        // 2026-10-22 C166 账号信息复检（宣告账号删号/删推卖臂因子，引擎 AccountHealthMonitor 回填）
        'issuerAccountState',
        // 2026-10-22 人气门去簇口径两键（簇钱包买入/持有者不计人气，
        // 详见 _test_sybil_cluster_factor.cjs H 段）
        'buyVolumeBnbExSybil', 'holdersExSybil',
        // 2026-10-25 AIFLY 案第二道存量门（最大两块买家并集去重，详见 _test_bundle_cluster_factors.cjs P 段）
        'top2BundleClusterHoldCircPct',
        // 2026-10-26 同族第三块观察键（最大三块并集去重，详见 _test_bundle_cluster_factors.cjs Q 段）
        'top3BundleClusterHoldCircPct',
        // 2026-10-26 T70 路由占比键（early 90s 冻结窗对慢热票失真——智子/币安1986 案
        // 买腿换实时载体；同族全史净比键 tradesNetBuyRatio 已随 T88 2026-10-28 断代
        // 换长窗尾 100 笔，见下方 T77/T88 段；详见 _test_fa_early_trades_factors.cjs）
        'tradesRouterPct',
        // 2026-10-26 T74 等额买簇三观察键（0x8c4a…7777 对倒案：跨块同额买入并集去重
        // 正净持仓 ÷ 流通；详见 _test_even_cluster_factors.cjs）
        'evenClusterHoldCircPct', 'evenClusterWallets', 'evenClusterGroups',
        // 2026-10-27 T76 注意力空转观测键原料（独立买入钱包数=K 组 _buyerAddresses
        // 全史 Set size；GMGN 层 gmgnVisitorsPerBuyer 分母，详见 _test_gmgn_attention_ratio.cjs）
        'buyWallets',
        // 2026-10-27 T77 立短窗 / T87 0xdf7a 案换轨最近 N 笔 / T88 全史键断代换长窗
        // 尾 100 笔（用户裁定「全量买卖比没必要，检测一个趋势」）：短窗净比+短窗买量
        // 观察键+长窗净比三键（旧 tradesNetBuyRatio/Win/Bnb 三键断代改名）；
        // 详见 _test_netbuy_window_factors.cjs）
        'tradesNetBuyRatioShortWin', 'tradesNetBuyShortWinBnb', 'tradesNetBuyRatioLongWin',
        // 2026-10-28 T84 市值量纲全局 BNB 切换新增入场锚（首买市值快照，市值地板卖臂
        // mcapFloor 冻结对照基准；commit 722cd8e 漏登记本白名单，T87 批次补）
        'entryMarketCap',
        // 2026-10-29 T94 占总量比例两观察键（÷totalSupply 不受流通进度污染；
        // 漏登记随 T98 批次补，详见 _test_top_holder_supply.cjs）
        'top1HolderSupplyPct', 'top2HolderSupplyPct',
        // 2026-10-29 T97 高点停滞减仓臂（距持仓期峰值秒数；详见 _test_sec_since_peak.cjs；
        // 漏登记随 T98 批次补）
        'secSincePeak',
        // 2026-10-29 T98 剔尘埃人气键（净持仓按首价折算 ≥ holderDustBnb 的钱包数；
        // 详见 _test_holders_ex_dust.cjs）
        'holdersExDust',
        // 2026-10-29 T93 top2 持有人门键（前两大净持仓合计 ÷ _circDen；漏登记随 T98
        // 批次补，详见 _test_top2_holder_circ.cjs）
        'top2HolderCircPct',
        // 2026-11-05 T117 信号源触发策略五键（recentBlockDropPct 块收盘环窗最深跌幅 /
        // mcapFromPeakPct 较峰回撤 / quiet 静默段三键——详见 _test_signal_source_factors.cjs）
        'recentBlockDropPct', 'mcapFromPeakPct',
        'quietSpanMs', 'quietSurgeBuyBnb', 'quietSurgeSec',
        // 2026-11-18 T184 聪明钱涌入状态机 ready 键（smart-inflow 备选策略：实体接力事件
        // 锁存 + ready 保持窗——详见 _test_smart_inflow_factors.cjs）
        'smartInflowReady',
        // ── 存量补登（2026-11-05 清点：前批加键未同步本白名单，共 73 键零漏登核对）──
        // T107 市值拱形三键（峰市值锚/距峰秒/半程秒）
        'mcapPeakBnb', 'secSinceMcapPeak', 'mcapRiseHalfSec',
        // T323 续二 首达 40 BNB 市值时 token 年龄秒数（SPT mega_cap 档子句载体）
        'tokenAgeAtMcap40Sec',
        // T116 GMGN 进场验证五键（2026-11-05）
        'gmgnEntryChecked', 'gmgnEntryPresent', 'gmgnEntrySmartWallets',
        'gmgnEntryWhaleWallets', 'gmgnEntryRenownedWallets',
        // holderTrend 两 ExSniper 键（剔狙击者口径）
        'holderTrendDataPointsExSniper', 'holderTrendSlopeExSniper',
        // T422 最近 4 个块桶持有者上涨步数（mm_holder_recent4_weak 臂判据）
        'holderTrendRecent4RiseCount',
        // T404 全史块级持有者形态七键（两门载体）
        'holderRecent4BlockNetChange', 'holderFastDrawdownHit', 'holderFastDrawdownAbs',
        'holderFastDrawdownDropBlocks', 'holderFastDrawdownRecoveryBlocks',
        'holderFastDrawdownRecoveryMs', 'holderFastDrawdownReboundJump',
        // CD1/CD158 cheat 投影族（grade 三键+16 题档位+数值锚族——键集真相源=
        // getFactorKeys 探针，此处白名单只防意外新增）
        'cheatGrade', 'cheatUnhealthyGrades', 'cheatBlocked',
        'cheatEqualAmountSplit', 'cheatCoordinatedSellBack', 'cheatCreatorFrontRun',
        'cheatSellDispersion', 'cheatStallBurstWave', 'cheatAmountTiering',
        'cheatSameBlockBuyWave', 'cheatInsiderSupplySell', 'cheatSlowGrindPump',
        'cheatWashPair', 'cheatHoldingsBalance', 'cheatBurstSpikeConcentration',
        'cheatStrongBackerPressure', 'cheatActivityLevel', 'cheatBundledDominance',
        'cheatSameBlockHoldPct', 'cheatEqualBandHoldPct',
        'cheatWashPairCount', 'cheatWashPairSellPct', 'cheatWashPairBuyPct',
        'cheatTop1HoldSupplyPct', 'cheatTop1HoldCircPct', 'cheatTop2HoldSupplyPct',
        'cheatTop1Top2HoldSupplyPct', 'cheatTop1Top2FirstBuyGapSec',
        'cheatClusterHoldSupplyPct', 'cheatT1PlusClusterSupplyPct',
        'cheatBurstMaxGapSec', 'cheatBurstWaveBuyBnb', 'cheatBurstWaveWallets',
        'cheatNoBuySellPct', 'cheatSpikeBuyPctInBurst', 'cheatSpikeHoldPctAll',
        'cheatAnchorBuySellRatio', 'cheatStrongbackerLike',
        'cheatExactEqualBlockBuyPct',
        // CD416（2026-11-17 cheat 门 famous 整链退役）cheatFamousDominance 两键已随批
        // 从 FA 发射面删除（历史行留档）——白名单同步移除（本件漏更的补登）
        'cheatAbnormalBehaviorRatio',
        'cheatMaxBlockBuyCount', 'cheatMaxBlockBuyPct', 'cheatMaxBlockPreGapSec',
        'cheatSameAmountWalletPct', 'cheatCreatorPeakHoldSupplyPct', 'cheatRouterEntryBuyPct',
        // 2026-11-07 T122 接近发行价臂（现价较首可靠价涨幅，BP near_launch 同口径；
        // 详见 _test_current_vs_launch_factor.cjs）
        'currentVsLaunchPct',
        // 2026-11-15 T142 破发豁免锚（现价 vs 常量——T145 起退出 ladder 门串纯观察；
        // T142 落地时本白名单漏登，T145 补）+ T145「经历过破发」历史锚（滚动最低
        // vs min(常量,首买价)，ladder v22 豁免臂主键；详见 _test_launch_bundle_factors S/T 段）
        'launchConstVsPct', 'launchMinVsFloorPct',
        // 2026-11-18 T170b 破发档断流延长锚（现价 vs min(常量,首买价) 无滚动最低
        // ——stallClose 破发档 180s 主键；旧机制已随 T233 腿化退役，键保留）
        'currentVsFloorPct',
        // 2026-11-15 T143 因子购买前检查门两键（FA 独立投影通道 setFactorPreBuyFactors；
        // 落地时本白名单漏登，T145 补）
        'factorPreBuyBlocked', 'factorPreBuyReason',
        // 2026-11-08 CD381 cheat 重检锚双键（详见 _test_cheat_gate_engine CD381 段）
        'preCheatResult', 'priceBackToAlmostLaunch',
        // 2026-11-10 T133 批两键漏登补登（actTotalBnb 第 9 键+sinceEntryFamousNearLaunchBuys；
        // 批次落码时白名单未同步——T134 落地时清点发现，非 T134 新键）
        'actTotalBnb', 'sinceEntryFamousNearLaunchBuys',
        // 2026-11-12 T136 金额累计键（卖臂 v2 金额门原料，bt-v106 来财案；
        // 详见 _test_since_entry_factors.cjs J8 段）
        'sinceEntryFamousNearLaunchBuyBnb',
        'sinceEntryEqualBundleWallets', // T147 bundle-wave-exit 卖臂主键
        // 2026-11-16 T149 首笔交易年龄因子（距首笔可靠买入成交的秒数；ladder v23
        // 首两波口袋门年龄臂载体——tokenAgeSec 按创建时刻计，晚开交易票 72s 绕门案）
        'sinceFirstTradeSec',
        'launchBigBuyBnb', // T151 前期买入太多载体（ladder v25 推迟臂主键）
        // 2026-11-13 T137 KOL HOLD 两键（famous 大买时刻/卖出窗合计——卡级 HOLD
        // 触发与释放臂载体；详见 _test_since_entry_factors.cjs K 段）
        'sinceLastFamousBigBuySec', 'recentFamousSellBnb',
        // 2026-11-18 T183 聪明钱流两键（smartHold 卖出过滤臂载体——名单=
        // smartmoney-accum.json GMGN smartmoney 流；详见 _test_since_entry_factors.cjs M 段）
        'sinceLastSmartBigBuySec', 'recentSmartSellBnb',
        // 2026-11-24 补登（T227d/T228/T228k 批次漏登白名单——T232 清点发现）：
        // famous 状态窗臂两键 + smart 状态臂两键 + 机器流键
        'sinceLastFamousAnyBuySec', 'famousSellPendingSec',
        'smartCopyWalletCircPct', 'sinceLastSmartAnyBuySec',
        'machineNetBuy180',
        // 2026-11-24 T233 stall 断流卖腿水位键（距上笔足额 tick 秒数——stallClose
        // 腿化：factorParams.substantialTickBnb 缺省 0.01 自注入）
        'idleSecSinceLastSubstantialTick',
        // 2026-11-17 T161 famous 发行价上方域 (10,60] 三键（Qmini 0x7008466b 案
        // famous-trim 两段减仓卖臂：A=Buy≥0.2 卖 2 卡 / B=Buy≥0.2 ∧ Net≤0 再卖 2 卡；
        // 详见 _test_since_entry_factors.cjs L 段）
        'sinceEntryFamousLaunchZoneBuyBnb', 'sinceEntryFamousLaunchZoneSellBnb',
        'sinceEntryFamousLaunchZoneNetBnb',
        // 2026-11-18 T185 价格动量短窗三键（recoveryHold「正在回涨」判据载体：
        // 可靠价链 _relPriceTrend 时序，现价 vs W 秒前最近可靠价；chg5 主判据、
        // chg10/30 观察——详见文件尾 T185 段）
        'chg5Pct', 'chg10Pct', 'chg30Pct',
        // 2026-11-22 T214 强庄胚子两键（LAB 0x1a08…7777 案 ladder v35 强庄重启臂
        // 原料：静默出口价 vs T130 地板 + 首笔大买家底仓留存——详见
        // _test_signal_source_factors.cjs I 段）
        'quietExitVsLaunchPct', 'firstBigBuyerHoldPct',
        // 2026-11-23 T225 出口时刻独舞四键（用户时序版：唯一大户/尾窗新买剔自买/
        // 卖收尾/latch 留仓——详见 _test_signal_source_factors.cjs J 段）
        'quietExitBigBuyers', 'quietExitOthersBuyBnb', 'quietExitTailBuyBnbEx', 'quietExitEndWithSell', 'quietExitLatchHoldPct', 'quietSurgeSellBnb',
        // 2026-11-23 T213 黄金坑三键（JG-41 用户形状：可靠价峰较首可靠价涨幅 +
        // 0.2B 买家队列两键——黄金坑买腿条件串主键；详见 _test_golden_pit_factors.cjs）
        'athVsLaunchPct', 'bigBuyersCount', 'bigBuyersHeldDust',
        // 2026-11-23 T225 段值键（用户口径「一分钟活跃度≈15秒活跃度」：拉盘点前
        // (15s,60s] 段成交合计——独舞腿死透判据，替代固定 180s 尾窗）
        'actTotalBnb60Ex15',
        // 2026-11-23 T218 多粒度冷窗四键（用户提案「分时间活跃度因子」：15/30/60s
        // 三窗均 low=冷却经过考验条件载体，300s=观察键；详见 _test_activity_window_multi.cjs）
        'actTotalBnb15s', 'actTotalBnb30s', 'actTotalBnb60s', 'actTotalBnb300s',
        'actTotalBnb90Ex60', // T232 段值键（90s−60s 差额上界载体）
        'actTotalBnb60Ex15Buy', 'actTotalBnb90Ex60Buy', // T232 补 3 买侧差额键（热度只计买入）
        // 2026-11-23 T218b/T220/T221 三键：90s 冷窗键（用户裁定「是否 1.5 分钟好
        // 一些」→≤1.0，与 15/30/60 同族）；famous 总供应占比观察键（3%/5% 帽已否证
        // 不进门）；famous 跟单拥挤键（famous 买后 2s 窗非 famous 买入钱包数全生命
        // 周期单调 max ≤8——详见 _test_famous_follow_slot.cjs）
        'actTotalBnb90s', 'famousCopyWalletSupplyPct', 'famousFollowSlotMaxWallets',
        // famousLifetimeBuyBnb=famous_departure_pit（PT37）臂 A 键（famous 名单全史
        // 累计买入额，0 语义——详见 _test_famous_departure_pit.cjs）
        'famousLifetimeBuyBnb', 'famousLifetimeBuyN',
        // PT43（2026-11-25 用户裁定「N 为 2 的话，看看聪明钱的购买数量」）：
        // smart 名单全史参与钱包数（famous N=2 豁免臂原料）
        'smartLifetimeBuyN',
        // PT45（2026-11-25 用户裁定「只控拉升斜率」）：陡升检测两键
        // （5s 窗历史最大涨幅+famous 早期买占比）
        'max5sRisePct', 'famousEarlyBuySharePct',
        // T279（2026-12-01 用户意见「在第二次购入前，出现了作弊式砸盘，不要买」）：全史急跌窗最大跌幅
        // （任意 ≤10 秒窗 窗内最高→末价；再点火回补腿判据——单块 maxBlockDropPct 挡不住跨块的几秒级急跌）
        'max10sDropPct',
        // 2026-11-25 存量补登（同批核对，共 8 键零漏登）：athVsFloorPct（T234 六修
        // 地板口径 ath 键）、sinceLaunchTrades/bundledAvgTradeBnb300/bundledEffBuyers300
        // （T236 三刀三键）、cheatSameBlockHoldCircPct/cheatEqualBandHoldCircPct/
        // cheatBuyerWalletCount（cheat 投影族后补三键）、bpHolderConcentration
        // （BP 维度观察键）——落键时均未同步本白名单
        'athVsFloorPct', 'sinceLaunchTrades', 'bundledAvgTradeBnb300', 'bundledEffBuyers300',
        // 2026-11-25 存量补登：priceMa60SlopePct（T239 steady_trend_climb 斜率键，
        // 落键时未同步本白名单）
        'priceMa60SlopePct',
        // T245 上涨趋势认知十键（2026-11-28 计划：zigzag 七键+密度三键）
        'riseLegSec', 'surgeStartSec', 'riseLegAmplPct', 'riseConcentrationPct', 'launchPullbackN',
        // PT131 从最低价块到买点前最高价块的块跨度（T299 续：破发后一秒爆拉票跨度小、慢涨票跨度大）
        'minMaxBlockSpan',
        'launchMaxPullbackPct', 'riseLegStartVsFirstPct', 'swingDirSwitchN',
        'actTradersPerBnb', 'actNewTradersRatio', 'actAvgTradeBnb',
        // 2026-11-28 存量补登 16 键（历轮落键时未同步本白名单，T245 落键时一并
        // 核对补登——T238 先例同款）：chg3Pct/chg60Pct/chg300Pct（T240 v6 长窗
        // 趋势三键）、lifetime{Buy,Sell,Trade}VolumeBnb（T239 V2 三键）、
        // freshWalletHoldPct（T239 V3.2 新钱包持仓刀）、boughtByPointType
        // （T240 做市形态破位卖腿）、gmgnProfiledBuyerPct（T240 PT69 散户画像
        // 保护）、tradesPerSecSinceLaunch/blockGapLe1Pct64（T240 节奏两键）、blockGapLe1Pct16（T298 近期节奏键）、
        // burst 波五键（T244 activity_burst 类型判据键）
        'chg3Pct', 'chg60Pct', 'chg300Pct',
        'lifetimeBuyVolumeBnb', 'lifetimeTradeVolumeBnb',
        'freshWalletHoldPct', 'boughtByPointType', 'gmgnProfiledBuyerPct',
        'tradesPerSecSinceLaunch', 'blockGapLe1Pct64',
        'blockGapLe1Pct16',
        // T298 做市同块等额捆绑块密度（2026-12-03 用户「同块等额捆绑现象很多、占据主导；
        //   tps 太重不是本质」——同块 ≥2 钱包同额块数 ÷ 买入块数）
        'bundleBlockDensityPct',
        // PT132 做市捆绑 BNB 占比（2026-12-03 用户「热票额度大但捆绑缺失→超活跃散户」：
        //   同块 ≥2 钱包块的合计 BNB ÷ 全部买入块 BNB，BNB 加权口径）
        'bundle2WalletBnbSharePct',
        'burstStallMs', 'burstWaveSec', 'burstWaveBuyBnb', 'burstWaveSellBnb', 'burstWaveBuyN',
        // 2026-11-28 T249 有交易块窗族五键（用户裁定「不能只看时间」——块窗涨幅
        // 三键+块版集中度+块数观察键；详见 _test_traded_block_chg.cjs）
        'tradedBlkChg5Pct', 'tradedBlkChg10Pct', 'tradedBlkChg20Pct', 'tradedBlkConcPct', 'tradedBlkCount',
        'gmgnRouterBuySharePct',
        'cheatSameBlockHoldCircPct', 'cheatEqualBandHoldCircPct', 'cheatBuyerWalletCount',
        'bpHolderConcentration',
        // 2026-11-23 T222 臭名昭著钱包总流通持仓占比（用户点名 bf00 大割集合合计
        // 正净持仓 ÷ 流通 ×100；0 语义——详见 _test_notorious_wallet.cjs）
        'notoriousWalletCircPct',
        // T407 臭名昭著钱包总供应量持仓占比（集合合计正净持仓 ÷ totalSupply ×100；门臂双条件用）
        'notoriousWalletSupplyPct',
        // 2026-11-23 T223 锚点买盘存在两键（锚 tick 是否买入 + 15s 窗最大单笔买额——
        // 「完全死寂不回弹点」对策；详见 _test_activity_window_multi.cjs A+ 段）
        'anchorTickIsBuy', 'anchor15sMaxBuyBnb',
        // 2026-11-24 FP47 影子（「A 档四题全搞」第二批）：insider 题判据代码化锚
        // 五键 + wash_pair/insider 代码档位两键（门侧零消费对拍用；详见
        // _test_cheat_shadow_judge.cjs / _test_cheat_detection_lib.cjs FP47 段）
        'cheatInsiderSellPct', 'cheatInsiderSellBuyPct', 'cheatInsiderSellWallets',
        'cheatNoBuySellWalletsExCreator', 'cheatNoBuySellVolumePctExCreator',
        'cheatWashPairCodeLevel', 'cheatInsiderSupplyCodeLevel',
        // T253b 反作弊识别臂两键（2026-11-28 用户裁定「买笔占比>80 ∧ ≥0.02B wash≥4」）
        'buyCountRatioPct', 'washWalletCount',
        // T259b 拆单撑盘带三键（2026-11-29 FP53 落键时未同步本白名单——补登）
        'splitBuyBnb90', 'splitBuyWallets90', 'splitBuySharePct90',
        // T257 下跌趋势认知两键（上涨腿镜像；卖腿「趋势丧失全清」原料）
        'fallLegSec', 'fallLegDepthPct',
        // T269 直线砸盘（2026-11-30）：下跌腿自确认高点起 3s 内最大跌幅——卖出过滤门第六门豁免判据源
        // （_test_uptrend_cognition_factors E 段）；T268 弱庄锁存键 entryWeakZhuangShape 落键时未同步本白名单——一并补登
        'fallLegMaxDrop3sPct', 'entryWeakZhuangShape',
        // T259b 空窗分界形状五键（2026-11-29 用户三步裁定「45s/75%/1.5×」——
        // 腿内最大块间空窗/占比/空窗前段买额/后段买额/前后买额比）
        'legMaxGapSec', 'legGapRatioPct', 'legPreGapBuyBnb', 'legPostGapBuyBnb', 'legPrePostBuyRatioPct',
        // T265 续二 买入点位活跃度锁存键（2026-11-30 用户裁定「增加一个低活跃度代币断流信号
        // 过滤门，如果代币在买入点位之前，活跃度就很低……」——买成交点锁存 fire 时刻前 30s
        // 成交额；卖出门层第七门 stall_quiet_hold 判据源；详见 _test_entry_activity_latch.cjs）
        'entryActTotalBnb30s',
        // ── 2026-12-02 清点补登（T277~T280g 落键时均未同步本白名单，T288 清点发现）──
        // T277 买入后有效腿两键（2026-12-01 用户裁定「买入点位不能在下跌腿里」；止损 A/B/F 与门判据现行键）
        'fallLegSecAfterEntry', 'fallLegDepthPctAfterEntry',
        // T280c 全史最长 tick 静默秒（冷寂坑「买前存在过 ≥5 分钟断流段」判据键）
        'maxTickGapSec',
        // T405 交易途中(空窗前累计交易>20笔)最长 tick 静默秒（high_hold_gap90 判据键；前20笔内空窗不计）
        'maxTickGapAfter20TradesSec',
        // T280d 剔 notorious 后的 famous 参与钱包数（冷寂坑「≥2 个 famous 参与」判据键）
        'famousParticipantWallets',
        // T280e 买前 30s 涌入钱包数（捆绑合一；FP59 crowd_buy_in 判据键）
        'crowdWallets30s',
        // T280g 入场后捆绑买入拉盘簇计数 + T288 相邻两簇最小间距（bundlePumpExit 卖腿两键）
        'entryBundleBuyClusters', 'entryBundlePairGapSec',
        // T443 买入后小额捆绑砸盘确认离场（entrySmallSellBundleExit 卖腿两键；事件后端 ts 秒数 + 观察钱包数）
        'secSinceEntrySmallSellBundle', 'entrySmallSellBundleWallets',
        // T289 买入前最后 3 秒完成的涨幅占当前上涨腿涨幅的百分比（FP62 spike_end_entry 判据键——「涨幅不平衡」）
        'riseLegTailJumpSharePct',
        // T290 涨幅聚焦度·终点切：桶自末价点往回切的最大桶涨幅占比（riseConcentrationPct 起点切的镜像）
        'riseConcentrationEndPct',
        // T293 买前最后 60s 买入笔数（原始笔数、≥ 尘线 0.0029B 才计）与其中超小额（<0.049B）占比（FP64 tiny_buy_crowd 判据键——「最后一分钟涌入的买单大多是超小额」）
        'buyCount60s', 'tinyBuySharePct60s',
        // 纠正过错式买入两键（2026-12-02 用户「止损卖出→涨势恢复买入 / 断流卖出→交易流恢复买入」）：
        // lastExitKind=最近一次策略卖出腿 kind（覆盖写）/ secSinceLastExit=卖出后秒数（现算）/ rebought=已回补标志（写一次，跨腿每票补一次去重）
        // / lastExitWeakZhuang=断流卖出时弱庄无承接门命中（覆盖写）
        'lastExitKind', 'secSinceLastExit', 'rebought', 'lastExitWeakZhuang',
        // T299 续五 famous 占比两键（2026-12-04 用户「对 famous，也可以计算当前持仓比例」+
        // 「famous 占比 >20% … 也可以上」）：买额流量口径 / 当前持仓存量口径——
        // 详见 _test_famous_share_factors.cjs
        'famousBuySharePct', 'famousHoldSharePct',
        // T299 续六 5 秒低点反弹幅度 %（2026-12-04 用户「止损的时候，价格已经回弹，并且是买入，这不行」）：
        // 详见 _test_rebound_from_low5s.cjs
        'reboundFromLow5sPct',
        // T304 dev 筹码两键（2026-12-05 用户裁定「两处都落」：创建交易内 dev 自买 ÷ 总量〔单调累计〕/
        // dev 钱包集合当前正净持仓 ÷ 总量〔随卖出下降〕）——详见 _test_dev_unwound_arm.cjs
        'devSelfBuySupplyPct', 'devHoldSupplyPct',
        // T313 续三 首块买入占总供应量 %（首个成交块内买入 token 量 ÷ totalSupply × 100；首块闭合即锁定）
        // ——详见 _test_first_block_buy_supply_pct.cjs
        'firstBlockBuySupplyPct',
        // T313 续六 块级柔性下跌腿四键（同块末价抗夹子 + 轻度回弹 <flexFallSwingPct 不重置）
        // ——详见 _test_flex_fall_leg.cjs
        'fallLegSecFlex', 'fallLegDepthPctFlex', 'fallLegSecFlexAfterEntry', 'fallLegDepthPctFlexAfterEntry',
        // T315 续七 流动性均匀释放：峰后流动性比 %（峰值秒之后有成交各秒成交额中位数 ÷ 峰值秒 ×100）
        // ——详见 _test_high_hold_gate_arms.cjs / _test_mm_burst_then_dry_arm.cjs（postPeakLiqPct 仍保留）
        'postPeakLiqPct',
        // T313 续七 全史单区块买入额最大值（BNB；巨大购买块臂 mm_giant_buy_block 的判据源）
        // ——详见 _test_mm_giant_buy_block_arm.cjs
        'maxBlockBuyBnb',
        // T313 续十 大单钱包出货两键（单笔最大买入之后又卖出 >=2 笔的钱包：单笔买入额 / 最近卖出距今秒数）
        // ——详见 _test_mm_big_buyer_dumping_arm.cjs
        'dumpingBuyerMaxBuyBnb', 'dumpingBuyerLastSellSec',
        // T313 续三十五 两个最大单块买入额之和（BNB；块号去重，同块多笔累加只算一个块；
        // 做市币「两个最大捆绑块买入总和」门 mm_double_giant_block 的判据源）
        // ——详见 _test_mm_double_giant_block.cjs
        'top2BlockBuyBnb',
        // T317 滚动窗口地板 6 键（180s / 300s 最低市值 BNB、最低较发行价涨幅 %、窗内可靠成交笔数；
        // 高点站住的散户票 high_hold_retail 载体）——详见 _test_high_hold_retail.cjs
        'minMcap180s', 'minCurVs180sPct', 'relTrades180s',
        'minMcap300s', 'minCurVs300sPct',
        // T317 续七 最近 60s 可靠成交笔数（高点站住臂因子门臂 high_hold_peak_dry 判据键）——详见 _test_high_hold_gate_arms.cjs
        'relTrades60s',
        // T317 续九 买点价较近 180s 可靠成交均笔价升水 %（高点站住臂因子门臂 high_hold_mean180_premium 判据键）——详见 _test_high_hold_gate_arms.cjs
        'priceVsMean180Pct',
        // T334 做市买点帧门·首块急拉后买盘衰减两键（首块末可靠价较发布价锚涨幅 % / 首块买入额占截至买点总买入额 %）
        // ——详见 _test_mm_first_block_pump_fade_arm.cjs
        'firstBlockRiseFromLaunchPct', 'firstBlockBuyAmountSharePct',
        // T382 修订 首块多钱包超小额捆绑两键（首块买单总额 BNB / 首块内单钱包最大买入额 BNB；强势做市币门 mm_first_block_small_bundle 判据键）——详见 _test_mm_first_block_small_bundle_arm.cjs
        'firstBlockBuyTotalBnb', 'firstBlockBuyMaxWalletBnb',
        // T318 smart 大持仓剩余比两键（大持仓钱包此刻 Σ正净持仓 ÷ Σ峰值净持仓 ×100〔null=缺证据〕/ 大持仓钱包数；
        // smartHold「大持仓基本卖完就放行」臂原料）——详见 _test_smart_unwound_release.cjs
        'smartBigPosRemainPct', 'smartBigPosWallets',
        // T317 续四 捆绑块扫筹 → 小单托价两键（全史单块买入钱包数最大值 / 钱包数最多的买入块之后各块买入额中位数；
        // high_hold_retail 判据载体）——详见 _test_high_hold_retail.cjs I 段
        'maxBlockBuyWallets', 'postSweepMedBlockBuyBnb',
        // T325 多钱包捆绑买盘钱包占比（买入钱包中在「同块 >=4 个买入钱包」的块里买过的钱包占比 %；
        // 做市买点帧门 mm_multi_wallet_bundle 判据键，仅普通做市币激活）——详见 _test_mm_multi_wallet_bundle_arm.cjs
        'bundle4WalletBuyerSharePct',
        // T366 多钱包块内每钱包买额中位 BNB（小额多钱包捆绑门 mm_multi_wallet_bundle 金额判据键）——详见 _test_mm_multi_wallet_bundle_arm.cjs
        'bundle4WalletPerWalletMedianBnb',
        'microBundleBlockStreak',
        'microBundleBlockCount',
        // T389 做市买点帧门·买单额度同区间（单庄分仓）两键（核心带买单笔数 / 核心带最大买额÷最小买额；
        // 做市买点帧门 mm_uniform_buy_amount 判据源）——详见 _test_mm_uniform_buy_amount.cjs
        'buyAmountCoreCount', 'buyAmountCoreRatio',
        // T367 买入前提失效因子（待确认∧未确认∧超时/门拒=1，否则 0；策略包因子卖腿 premiseFailExit 触发条件）——详见 _test_entry_premise.cjs
        'entryPremiseFailed',
        // T326 原数买回原数卖回三键（同钱包累计买卖相等钱包占比 / 卖单中「原数卖回」笔数占比 % / 跨地址同额配对卖单数；
        // 做市买点帧门 mm_exact_roundtrip 判据源，仅普通做市币激活）——详见 _test_mm_exact_roundtrip_arm.cjs
        'exactRoundTripWalletSharePct', 'exactRoundTripSellSharePct', 'crossWalletExactSellCount',
        // T320 famous 行为分组命中四键 × 四组（极短收割 scalper / 中短波段 swing / 长持 holder / 快进不清仓 partial；
        // 分组 = 名单 behavior 段；BuyN / BuyBnb / HoldSharePct / SinceBuySec）——详见 _test_famous_behavior_factors.cjs
        'famousScalperBuyN', 'famousScalperBuyBnb', 'famousScalperHoldSharePct', 'famousScalperSinceBuySec',
        'famousSwingBuyN', 'famousSwingBuyBnb', 'famousSwingHoldSharePct', 'famousSwingSinceBuySec',
        'famousHolderBuyN', 'famousHolderBuyBnb', 'famousHolderHoldSharePct', 'famousHolderSinceBuySec',
        'famousPartialBuyN', 'famousPartialBuyBnb', 'famousPartialHoldSharePct', 'famousPartialSinceBuySec',
        // T340 市场总体活跃度 10m 窗九键（全市场买/卖/总成交额 BNB、笔数、参与钱包/买方/卖方数、
        // 均笔额、人均额；观察版——audit 红线禁止 condition 引用 market*；详见 _test_market_regime.cjs S10）
        'marketBuyBnb10m', 'marketSellBnb10m', 'marketTotalBnb10m', 'marketTradeCount10m',
        'marketActiveWallets10m', 'marketActiveBuyers10m', 'marketActiveSellers10m',
        'marketAvgTradeBnb10m', 'marketBnbPerWallet10m',
        // T351 mm_pure_pair_share 豁免原料（典型做市票）：每块成交额中位（升序第 floor(n/2) 个）/ 块成交额 CV
        'blockLiquidityMedBnb', 'blockLiquidityCv', 'singleSellerBlockSellBnb',
        // T387 高市值后程票坑位反弹四键（FA 状态机：事件存活 / 触发跌幅 / 坑前 15s 高点市值 / 自坑底反弹 %；
        // T387 后段做市坑位反弹判据键）——详见 _test_mm_late_dip_entry.cjs
        'dipActive', 'dipTriggerDropPct', 'dipPreHighMcap', 'dipReboundPct', 'shakeoutReclaim',
        // T388 块窗净额失衡度（最近 netBuyWinBlocks=20 个块号 (Σ买−Σ卖)/(Σ买+Σ卖)×100；
        // 做市买点帧门 mm_heavy_sell_pressure 新判据键）——详见 _test_mm_heavy_sell_pressure_arm.cjs
        'blkNetBuyRatioPct',
        // T390 做市币形态持续监测·连续破位秒数（0=形态仍在/证据不足；famous 在场门豁免判据键）——详见 _test_mm_shape_monitor.cjs
        'mmShapeBrokenSec',
        // T399 强势做市币严格形态持续破位秒数（0=严格线内/证据不足；强势做市币形态失位卖腿判据键）
        'mmShapeBrokenStrictSec',
        // T392 最近一次 ≥300s tick 断档结束（恢复首笔 tick）距 now 秒数（高点站住臂 high_hold_long_gap
        // 恢复期豁免判据键；无长断档=null）——详见 _test_high_hold_gate_arms.cjs B4b
        'secSinceLastLongTickGap',
        // T402 续四 首个较大买入块锚定因子 0.5 / 0.8 BNB 两套各六键（见 FourMemeFactorAggregator
        // _firstBigBuySinceFactors；门 mm_first_big_buy_blocks 判据源）
        'tokenAgeSecSinceFirstBigBuy05', 'tradedBlkCountSinceFirstBigBuy05', 'tradesPerSecSinceFirstBigBuy05',
        'minMaxBlockSpanSinceFirstBigBuy05', 'launchToFirstBigBuy05Sec', 'buyVolumeBnbSinceFirstBigBuy05',
        'tokenAgeSecSinceFirstBigBuy08', 'tradedBlkCountSinceFirstBigBuy08', 'tradesPerSecSinceFirstBigBuy08',
        'minMaxBlockSpanSinceFirstBigBuy08', 'launchToFirstBigBuy08Sec', 'buyVolumeBnbSinceFirstBigBuy08',
        'minVsFirstPricePct',
        // T446 小额多钱包买入块占比两键（同块 >=5 买入钱包 ∧ 块内每钱包平均买入 < 0.2 BNB 的合格块买入钱包占比 % /
        // 全史单笔最大买入 BNB；做市买点帧门 mm_small_bundle_share_high 判据源）——详见 _test_mm_small_bundle_share_high_arm.cjs
        'smallBundle5WalletBuyerSharePct', 'maxSingleBuyTickBnb',
        // T448/T447 键集：main 峰后三键 + P-20261221-1208 六新键（early_pullback_hold_refined 判据载体）
        'postPeakBuyBnb', 'postPeakSmallBuyShareBnbPct', 'postPeakSmallBuyShareCntPct',
        'postPeakLowAgeSec', 'reboundFromPostPeakLowPct', 'maxDrawdownFromPeakPct',
        'upLegNetBnb', 'waveBuyerStillLongPct', 'buyTickBnb',
        // 2026-12-22 实验 Case 立门（E/Skill 0x238a0b30…7777，P-20261222-238a-postwash）：同块卖→买精确同额
        // BNB 对倒配对数 / 配对卖单占比 %（|ln|<=1e-6、块内 log_index 卖先于买；post-fill wash exit 观察/读点）
        'sbEqBnbPairCount', 'sbEqBnbPairSellSharePct',
        // P-20261222-0625-sellpoint-buy 当前块四键（mm_early_sellpoint_block 判据载体；详见 _test_sellpoint_cur_block_factors.cjs）
        'curBlockChgPct', 'curBlockTotalBnb', 'curBlockSellSharePct', 'curBlockSellBundleDump',
        // P-20261222-0625-sellpoint-buy Round0e 新四键（E1 peakcap / E3 absorption 判据载体）
        'peakMcapBnb', 'prevBlockSellSharePct', 'prevBlockChgPct', 'sellStreakBlocks',
        // P-20261222-0625-sellpoint-buy Round0f 新键（F1/F2 effective-buy / F2/F3 mm-absorption 判据载体）
        'curBlockBuyBnb',
        // P-20261223-0927-mm-early-organic-absorption 形状记忆键（organic 14 子句最近一次满足距 now 秒数）
        'secSinceOrganicShape',
        // P-20261223-0157-near-grad-mm 新键（near_graduation_mm 判据载体：flap BNB 盘=null / quote 盘=小写地址）
        'quoteToken',
    ];
    const added = [...keys].filter(k => !baselineKeys.has(k));
    // T71（2026-10-26）防复活反证：earlyTrades* 出生锚 90s 冻结窗十键整族已删
    ok(![...keys].some(k => k.startsWith('earlyTrades')),
        'T71 防复活：getFactorKeys 不含任何 earlyTrades* 键',
        [...keys].filter(k => k.startsWith('earlyTrades')));
    const addedOk = added.length === ADDED_KEYS.length && ADDED_KEYS.every(k => added.includes(k));
    // 失败详情给双向差集（T288 清点：此前只打全量 added，看不出缺哪几个）
    ok(addedOk, `键集新增恰 = ${ADDED_KEYS.length} 白名单键（无意外键）`,
        addedOk ? added : { 未登记: added.filter(k => !ADDED_KEYS.includes(k)), 白名单里已不存在: ADDED_KEYS.filter(k => !added.includes(k)) });
    const lost = [...baselineKeys].filter(k => !keys.has(k)).sort();
    const expect = [...DELETED_KEYS].sort();
    const same = lost.length === expect.length && lost.every((k, i) => k === expect[i]);
    ok(same, `丢失集精确 = ${DELETED_KEYS.length} 删除键（实际 ${lost.length}）`,
        { extraLost: lost.filter(k => !expect.includes(k)), missingLost: expect.filter(k => !lost.includes(k)) });
    // 存活抽查（清理时最易误删的活性键；完备性由零 diff + 丢失集双向锁定）
    const MUST_KEEP = [
        'tokenAgeSec', 'sinceFirstTradeSec', 'platform',
        'crashSpeedPctPerSec', 'risePct5m', 'riseVel5m',
        'rsi14Sec', 'rsi9Bar5mRt', 'graduationProgress',
        'peakProfitPct', 'peakMarketCapSinceLastBuy', 'maxBlockDropPct',
        'drawdownFromHighestSinceLastBuy', 'firstBlockBuyShare', 'idleSecSinceLastTick',
        'smartBotCount', 'sniperHolderShare', 'bigHolderPresent', 'bigHolderTotal',
        'counterpartyOverlapRate', 'top3HolderShare', 'top5HolderShare',
    ];
    const missing = MUST_KEEP.filter(k => !keys.has(k));
    ok(missing.length === 0, `存活抽查 ${MUST_KEEP.length} 活性键在册`, missing);
}

// ─────────── 主流程 ───────────

function main() {
    if (!fs.existsSync(path.join(ROOT, '.git'))) {
        console.error('不在 git 仓库内，无法取基线');
        process.exit(1);
    }
    console.log('═'.repeat(72));
    console.log('FA 因子测试（2026-10-13 清理后契约：存活键零 diff + 删除集精确）');
    console.log('═'.repeat(72));

    let CurrentFA = null;
    let baselineKeys = new Set();
    try {
        fs.writeFileSync(BASELINE_PATH, execSync(
            `git show ${BASELINE_COMMIT}:src/services/FourMemeFactorAggregator.js`,
            { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
        ));
        // TPA 重构（2026-11-29）删除 src/services/tpa-factor-keys.js——基线 FA 的相对
        // require 解析需要同目录文件在场，随基线一并物化（finally 清理）
        fs.writeFileSync(path.join(ROOT, 'src', 'services', 'tpa-factor-keys.js'), execSync(
            `git show ${BASELINE_COMMIT}:src/services/tpa-factor-keys.js`,
            { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
        ));
        const BaselineFA = require(BASELINE_PATH);
        baselineKeys = new (require(BASELINE_PATH))({}).getFactorKeys();
        CurrentFA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator'));

        console.log('\n[1] 存活键零 diff 回归（基线 = git 7cbbdee 清理前）');
        runZeroDiff(BaselineFA, CurrentFA);

        console.log('[2] 场景断言');
        scenarioKOverlap(CurrentFA);
        console.log('  ✓ K 组对敲重叠');
        scenarioConcentration(CurrentFA);
        console.log('  ✓ 持仓集中度 + totalSupply null 语义');
        scenarioBigHolder(CurrentFA);
        console.log('  ✓ bigHolder 群体（累计买入门 + 净持仓在场）');
        scenarioRsi(CurrentFA);
        console.log('  ✓ RSI 全量重算对拍 + warmup null');
        scenarioCrashSpeed(CurrentFA);
        console.log('  ✓ 砸速 + 新高重置');
        scenarioMaxBlockDrop(CurrentFA);
        console.log('  ✓ 单块跌幅链（块内瞬时 + 相邻对结算时机）');
        scenarioPeakProfit(CurrentFA);
        console.log('  ✓ peakProfitPct running max');
        scenarioFirstBlockPulse(CurrentFA);
        console.log('  ✓ 首块脉冲');
        scenarioOutOfOrderBlock(CurrentFA);
        console.log('  ✓ 乱序 block 忽略');
        scenarioIdle(CurrentFA);
        console.log('  ✓ 断流 idleSec');
        scenarioListFactors(CurrentFA);
        console.log('  ✓ 名单因子 smartBotCount/sniperHolderShare');
        scenarioQuoteTokenFactor(CurrentFA);
        console.log('  ✓ quoteToken 因子真值表（BNB null / quote 小写 write-once / 缺键 null）');
        scenarioFactorKeys(CurrentFA, baselineKeys);
        console.log('  ✓ getFactorKeys 删除集精确（68 键）+ 存活抽查');
    } finally {
        // 基线文件不存在（首行写入失败）时静默
        try { fs.unlinkSync(BASELINE_PATH); } catch (_) {}
        try { fs.unlinkSync(path.join(ROOT, 'src', 'services', 'tpa-factor-keys.js')); } catch (_) {}
    }

    console.log('\n' + '═'.repeat(72));
    console.log(`结果：${passed} 通过 / ${failed} 失败`);
    if (failed > 0) {
        process.exit(1);
    }
    console.log('全部通过 ✅');
}

main();
