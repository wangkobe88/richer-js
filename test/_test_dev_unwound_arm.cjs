#!/usr/bin/env node
/**
 * T304「dev 自买未清仓」单测（FP67 dev_unwound 显式激活臂 + PT137 做市判据子句 + FA 两键；2026-12-05 用户裁定
 * 「两处都落」；FP69 起臂改 U 型：留存 ≥50% ∧ ≤1% 两头拦、中间豁免，2026-12-07 用户裁定）——零 DB 零网络。
 *
 * 背景（交易台账 T302 / T304）：T259d「creator 预留并入」回撤后 top1/top2 四键=纯池内买家净持仓口径，旧口径
 * top1/top2 的判别力来自修正项把 dev 创建时自买叠进持仓——正确口径对应物=「dev 在创建交易里自买 ≥7.5% 总量
 * ∧ 到买点仍未清仓」（线值 7.5=旧 top1HolderSupplyPct<=15 的语义等价线：dev 未卖出时旧口径=2×自买）。
 *
 * 覆盖：
 *   A. FA 两键 devSelfBuySupplyPct / devHoldSupplyPct：创建交易内自买识别 / 经发币服务合约（creator=合约，真实 dev=买入
 *      sender）/ dev 清仓=0 且自买键单调 / 同交易其它买家并入 dev 集合 / 缺 createTxHash / totalSupply=0 → null /
 *      write-once 幂等 / prune 复流重注册 fail-open
 *   B. ★两阶段喂食（实时路径）：钱包段恰计一次、真实 sender 并入集合；与直推路径（回放）两键逐位相同
 *   C. ★不变式：新键不改任何既有键（同一 tick 序列，带 / 不带 createTxHash 注册，除两新键外全因子表逐位相同）
 *      ——T259d 事故（并入改写 top1/top2）的反向锁；读取点序无关（随机排列暴力对拍）
 *   D. 臂判据真值表 armDevUnwound（FP69 U 型：留存 ≥50% 拦 / ≤尘埃 1% 拦 / 中间豁免；null fail-open / 非数字）
 *   E. 激活范围与门层：仅 steady / 弱庄 激活（注册表全类型防线）；真门层分派拒 reason=dev_unwound；未激活=只展示不拦；
 *      突变撤激活 / 差集可撤=放行；链序（launch_bundle_dom 在前）；不变式 pass === !blocked
 *   F. ★做市判据子句 ≡ 二值版 NOT 臂（全输入域暴力对锁；与 U 型臂有意分叉）+ 两层同文（主包 P20 ≡ 注册表判据）+ 注册表启动防线
 *   G. 接线源码锁：FA 写点 / 读点 / 发射；三 collector + token-create-meta + BacktestEngine 三处 createTxHash 透传；
 *      FactorBuilder 白名单；门层读 fire 因子表；信号页镜像 / 模板版本
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const PTR = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src', 'strategies', 'ConditionEvaluator.js'));
const { tokenMetaFromCreatePayload } = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'token-create-meta.js'));
const { buildFactorValuesForTimeSeries } = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'FactorBuilder.js'));
const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));

let passed = 0, failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}
const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

// ─────────── FA 夹具 ───────────
const TOK = '0xtokendev';
const T0 = 1790802000000;
const DEV = '0xdev0000000000000000000000000000000000001';
const DEV2 = '0xdev0000000000000000000000000000000000002'; // 大小写混写形态（键域小写对齐）
const SVC = '0xservice000000000000000000000000000000000003'; // 发币服务合约（TokenCreated.creator）
const REAL = '0xreal00000000000000000000000000000000000004';
const BUDDY = '0xbuddy000000000000000000000000000000000005';
const RETAIL = '0xretail000000000000000000000000000000000006';
const CREATE = '0xcreate';
let _li = 0;
const mk = (o) => Object.assign({
    token_address: TOK, trade_type: 'buy', trader_address: RETAIL, sender_address: RETAIL,
    price_bnb: 1e-6, price_usd: 6e-4, bnb_amount: 0.1, token_amount: 1e6,
    block_number: 100, timestamp: T0 + 1000, tx_hash: '0xother', log_index: _li++,
}, o);
const newFA = (meta) => {
    const fa = new FA({}, { info() {}, warn() {}, error() {} });
    fa.registerToken(TOK, Object.assign({ createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: DEV }, meta || {}));
    return fa;
};
const buy = (w, amt, o) => mk(Object.assign({ sender_address: w, trade_type: 'buy', token_amount: amt }, o || {}));
const sell = (w, amt, o) => mk(Object.assign({ sender_address: w, trade_type: 'sell', token_amount: amt }, o || {}));
const mm = (fa, at) => fa.buildFactorMap(TOK, at || T0 + 5000);
const two = (f) => [f.devSelfBuySupplyPct, f.devHoldSupplyPct];

console.log('A. FA 两键：识别与口径');
{
    const fa = newFA({ createTxHash: CREATE });
    fa.processTick(buy(DEV, 90e6, { tx_hash: CREATE, bnb_amount: 0.5, block_number: 1, timestamp: T0 + 1000, log_index: 1 }));   // 创建交易内 dev 自买 9%
    fa.processTick(buy(BUDDY, 20e6, { tx_hash: CREATE, bnb_amount: 0.1, block_number: 1, timestamp: T0 + 1000, log_index: 2 })); // 同交易另一买家 2%
    fa.processTick(buy(RETAIL, 30e6, { bnb_amount: 0.2, block_number: 2, timestamp: T0 + 2000, log_index: 3 }));                // 普通买家 3%
    const f1 = mm(fa, T0 + 2000);
    check('A1 创建交易内自买两笔都计：devSelfBuySupplyPct = 11%（9% + 2%）', () => assert.ok(near(f1.devSelfBuySupplyPct, 11), `${f1.devSelfBuySupplyPct}`));
    check('A2 dev 钱包集合 = creator ∪ 创建交易内买入钱包 → devHoldSupplyPct = 11%；top1HolderSupplyPct 仍=9%（最大持仓者=dev 9%）',
        () => { assert.ok(near(f1.devHoldSupplyPct, 11), `${f1.devHoldSupplyPct}`); assert.ok(near(f1.top1HolderSupplyPct, 9), `${f1.top1HolderSupplyPct}`); });
    check('A3 读点大小写无关：dev 集合小写存储', () => { const st = fa._states.get(TOK); assert.deepStrictEqual([...st._devWallets], [DEV, BUDDY]); assert.strictEqual(st.createTxHash, CREATE); });

    fa.processTick(sell(BUDDY, 20e6, { block_number: 3, timestamp: T0 + 3000, log_index: 4 })); // 同交易买家清仓
    const f2 = mm(fa, T0 + 3000);
    check('A4 集合成员清仓 → devHoldSupplyPct = 9%；devSelfBuySupplyPct 仍 11%（单调、不随卖出回退）',
        () => assert.deepStrictEqual([near(f2.devHoldSupplyPct, 9), near(f2.devSelfBuySupplyPct, 11)], [true, true]));

    fa.processTick(buy(DEV, 10e6, { block_number: 4, timestamp: T0 + 4000, log_index: 5 })); // dev 在别的交易里再买
    const f3 = mm(fa, T0 + 4000);
    check('A5 创建交易之外的 dev 买入：只进持仓键（9% → 10%），不进自买键（仍 11%）',
        () => assert.deepStrictEqual([near(f3.devHoldSupplyPct, 10), near(f3.devSelfBuySupplyPct, 11)], [true, true]));

    fa.processTick(sell(DEV, 100e6, { block_number: 5, timestamp: T0 + 5000, log_index: 6 })); // dev 全部卖出
    const f4 = mm(fa);
    check('A6 ★dev 清仓 → devHoldSupplyPct = 0（负净持仓不计）；devSelfBuySupplyPct 仍 11%', () => assert.ok(near(f4.devHoldSupplyPct, 0) && near(f4.devSelfBuySupplyPct, 11), `${f4.devHoldSupplyPct} / ${f4.devSelfBuySupplyPct}`));

    check('A7 经发币服务合约创建：creator 字段=合约、真实 dev=创建交易内买入 sender → 真实 dev 的持仓计入、合约不计', () => {
        const fx = newFA({ creatorAddress: SVC, createTxHash: CREATE });
        fx.processTick(buy(SVC, 5e6, { block_number: 2, timestamp: T0 + 2000 }));            // 合约自己（不可能，但口径上）在别的交易里持有 0.5%
        fx.processTick(buy(REAL, 80e6, { tx_hash: CREATE, block_number: 1, timestamp: T0 + 1000, log_index: 1 }));
        const f = mm(fx, T0 + 2000);
        assert.ok(near(f.devSelfBuySupplyPct, 8)); assert.ok(near(f.devHoldSupplyPct, 8.5));
        assert.deepStrictEqual([...fx._states.get(TOK)._devWallets].sort(), [REAL, SVC].sort());
    });

    check('A8 缺 createTxHash（旧行 / 源实验通道无 txHash）：devSelfBuySupplyPct = 0（有证据零值）；devHoldSupplyPct 只认 creator 种子', () => {
        const fx = newFA({});
        fx.processTick(buy(DEV, 90e6, { tx_hash: CREATE }));
        fx.processTick(buy(BUDDY, 20e6, { tx_hash: CREATE }));
        const f = mm(fx);
        assert.strictEqual(f.devSelfBuySupplyPct, 0); assert.ok(near(f.devHoldSupplyPct, 9));
    });

    check('A9 totalSupply 缺失（=0）→ 两键 null（缺证据）', () => {
        const fx = newFA();
        fx.registerToken(TOK, { totalSupply: 0 });
        fx._states.get(TOK).totalSupply = 0;
        fx.processTick(buy(DEV, 90e6, { tx_hash: CREATE }));
        const f = mm(fx);
        assert.strictEqual(f.devSelfBuySupplyPct, null); assert.strictEqual(f.devHoldSupplyPct, null);
    });

    check('A10 write-once：重复注册不覆盖 createTxHash、不重复累计（同 tick 重放两次=两次计——去重在 collector (txHash,logIndex) 层，与其它流量口径同）', () => {
        const fx = newFA({ createTxHash: CREATE });
        fx.registerToken(TOK, { createdAtMs: T0, totalSupply: 1e9, creatorAddress: BUDDY, createTxHash: '0xanother' });
        assert.strictEqual(fx._states.get(TOK).createTxHash, CREATE);
        assert.deepStrictEqual([...fx._states.get(TOK)._devWallets], [DEV, BUDDY]);
    });

    check('A11 无自买（dev 没在创建交易里买）→ 两键：自买 0 / creator 持仓照认（=别的交易里买的量）', () => {
        const fx = newFA({ createTxHash: CREATE });
        fx.processTick(buy(DEV, 12e6));
        const f = mm(fx);
        assert.strictEqual(f.devSelfBuySupplyPct, 0); assert.ok(near(f.devHoldSupplyPct, 1.2));
    });

    check('A12 prune 复流重注册：_devSelfBuyTokens 从 0 起 → 自买键 0=规则不命中（fail-open 方向）', () => {
        const fx = newFA({ createTxHash: CREATE });
        fx.processTick(buy(DEV, 90e6, { tx_hash: CREATE, timestamp: T0 + 1000 }));
        assert.ok(near(mm(fx, T0 + 1000).devSelfBuySupplyPct, 9));
        const pruned = fx.pruneStaleTokens(60 * 1000, new Set(), T0 + 3600 * 1000);
        assert.strictEqual(pruned, 1);
        fx.registerToken(TOK, { createdAtMs: T0, totalSupply: 1e9, creatorAddress: DEV, createTxHash: CREATE }); // 回测复流路径同款重注册
        fx.processTick(buy(DEV, 10e6, { timestamp: T0 + 3600 * 1000, block_number: 200 })); // 复流后 dev 的新买入（非创建交易）
        const f = mm(fx, T0 + 3600 * 1000);
        assert.strictEqual(f.devSelfBuySupplyPct, 0); assert.ok(near(f.devHoldSupplyPct, 1));
        assert.strictEqual(FP.armDevUnwound(f).hit, false);
    });

    check('A13 因子键探针含两键；FactorBuilder 快照透传（不落库即丢）/ 旧输入 → null 不掩盖', () => {
        const keys = newFA().getFactorKeys();
        assert.ok(keys.has('devSelfBuySupplyPct') && keys.has('devHoldSupplyPct'));
        const snap = buildFactorValuesForTimeSeries({ devSelfBuySupplyPct: 9.1, devHoldSupplyPct: 0, currentPrice: 1 });
        assert.deepStrictEqual([snap.devSelfBuySupplyPct, snap.devHoldSupplyPct], [9.1, 0]);
        const old = buildFactorValuesForTimeSeries({ currentPrice: 1 });
        assert.deepStrictEqual([old.devSelfBuySupplyPct, old.devHoldSupplyPct], [null, null]);
    });
}

console.log('B. ★两阶段喂食（实时路径：价格段 deferWallet → 钱包段 applyWalletTick）');
{
    const seq = [
        // 创建交易：经服务合约，真实 dev 自买 90M；trader=合约
        buy(REAL, 90e6, { tx_hash: CREATE, trader_address: SVC, bnb_amount: 0.5, block_number: 1, timestamp: T0 + 1000, log_index: 1 }),
        buy(BUDDY, 20e6, { tx_hash: CREATE, trader_address: BUDDY, bnb_amount: 0.1, block_number: 1, timestamp: T0 + 1000, log_index: 2 }),
        buy(RETAIL, 30e6, { bnb_amount: 0.2, block_number: 2, timestamp: T0 + 2000, log_index: 3 }),
        sell(REAL, 90e6, { block_number: 3, timestamp: T0 + 3000, log_index: 4 }),
    ];
    _li = 100;
    const direct = newFA({ creatorAddress: SVC, createTxHash: CREATE });
    for (const t of seq) direct.processTick({ ...t });
    const fd = mm(direct, T0 + 3000);

    _li = 100;
    const twoPhase = newFA({ creatorAddress: SVC, createTxHash: CREATE });
    for (const t of seq) {
        const base = { ...t };
        twoPhase.processTick({ ...base, sender_address: null }, { deferWallet: true });   // 价格段：sender 未定值
        twoPhase.applyWalletTick(base);                                                   // 钱包段：sender 定值
    }
    const ft = mm(twoPhase, T0 + 3000);
    check('B1 ★钱包段恰计一次：两阶段下 devSelfBuySupplyPct = 11%（创建交易两笔 9% + 2%；两段都计=22%）——T259d 重复计数事故的反向锁', () => assert.ok(near(ft.devSelfBuySupplyPct, 11), `${ft.devSelfBuySupplyPct}`));
    check('B2 真实 sender 并入 dev 集合（不是 trader 合约）', () => assert.ok([...twoPhase._states.get(TOK)._devWallets].includes(REAL)));
    const KEYS = ['devSelfBuySupplyPct', 'devHoldSupplyPct', 'top1HolderSupplyPct', 'top2HolderSupplyPct', 'top1HolderCircPct', 'top2HolderCircPct'];
    check('B3 两阶段 ≡ 直推：两新键与 top 四键逐位相同（实时 = 回放口径）', () => {
        for (const k of KEYS) assert.ok(Object.is(fd[k], ft[k]), `${k}: 直推 ${fd[k]} ≠ 两阶段 ${ft[k]}`);
        assert.ok(near(fd.devHoldSupplyPct, 2) && near(fd.top1HolderSupplyPct, 3));
    });
}

console.log('C. ★不变式：新键不改任何既有键 + 读取点序无关');
{
    const seq = [
        buy(DEV, 90e6, { tx_hash: CREATE, block_number: 1, timestamp: T0 + 1000, log_index: 1 }),
        buy(BUDDY, 20e6, { tx_hash: CREATE, block_number: 1, timestamp: T0 + 1000, log_index: 2 }),
        buy(RETAIL, 30e6, { block_number: 2, timestamp: T0 + 2000, log_index: 3 }),
        sell(DEV, 40e6, { block_number: 3, timestamp: T0 + 3000, log_index: 4 }),
        buy(DEV2, 5e6, { block_number: 4, timestamp: T0 + 4000, log_index: 5 }), // 大小写混写地址=另一钱包（FA 键原样存储）
        sell(BUDDY, 15e6, { block_number: 5, timestamp: T0 + 5000, log_index: 6 }),
    ];
    const run = (meta, order) => {
        const fx = newFA(meta);
        for (const i of order) fx.processTick({ ...seq[i] });
        return mm(fx, T0 + 5000);
    };
    const identity = seq.map((_, i) => i);
    const withKey = run({ createTxHash: CREATE }, identity);
    const noKey = run({}, identity);
    check('C1 ★同一 tick 序列，带 / 不带 createTxHash：除两新键外全因子表逐位相同（top1/top2 四键不被改写）', () => {
        const diff = Object.keys(withKey).filter((k) => !Object.is(withKey[k], noKey[k]));
        assert.deepStrictEqual(diff.sort(), ['devHoldSupplyPct', 'devSelfBuySupplyPct']);
        assert.ok(near(withKey.top1HolderSupplyPct, 5) && near(noKey.top1HolderSupplyPct, 5));
    });
    check('C2 读点值：dev 净 90−40=50M（5%）+ Buddy 20−15=5M（0.5%）=5.5%；大小写混写钱包是另一钱包不计', () => {
        assert.ok(near(withKey.devSelfBuySupplyPct, 11)); assert.ok(near(withKey.devHoldSupplyPct, 5.5));
    });
    let seed = 0x304304;
    const rnd = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    let bad = null;
    for (let n = 0; n < 300 && !bad; n++) {
        const order = identity.slice();
        for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
        const f = run({ createTxHash: CREATE }, order);
        if (!near(f.devSelfBuySupplyPct, 11) || !near(f.devHoldSupplyPct, 5.5)) bad = [n, f.devSelfBuySupplyPct, f.devHoldSupplyPct];
    }
    check('C3 读取点序无关：300 组随机排列两键恒 11 / 5.5', () => assert.strictEqual(bad, null, JSON.stringify(bad)));
}

console.log('D. 臂判据真值表 armDevUnwound');
{
    const arm = FP.armDevUnwound;
    check('D1 常量 7.5 / 留存上界 50 / 尘埃 1；FP 版本 FP69；注册表版本 PT138（本臂落地时 PT137）', () => {
        assert.strictEqual(FP.DEV_UNWOUND_MIN_SELFBUY_PCT, 7.5); assert.strictEqual(FP.DEV_UNWOUND_RETAIN_HIGH_PCT, 50); assert.strictEqual(FP.DEV_UNWOUND_RETAIN_DUST_PCT, 1);
        assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP182'); assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT332');
    });
    check('D2 ★U 型真值表：留存 ≥50%（还没走）拦 / 中间（卖一部分仍留一部分）放 / 尘埃（≤1% 全卖光）拦', () => {
        // 留存比 = devHold/devSelfBuy；尘埃线 = devHoldSupplyPct ≤ 1%（总量）
        assert.strictEqual(arm({ devSelfBuySupplyPct: 7.5, devHoldSupplyPct: 7.5 }).hit, true, '留存 100% → 拦');
        assert.strictEqual(arm({ devSelfBuySupplyPct: 7.5, devHoldSupplyPct: 3.75 }).hit, true, '留存恰 50% → 拦');
        assert.strictEqual(arm({ devSelfBuySupplyPct: 7.5, devHoldSupplyPct: 3.0 }).hit, false, '留存 40% → 放（中间）');
        assert.strictEqual(arm({ devSelfBuySupplyPct: 7.5, devHoldSupplyPct: 1.1 }).hit, false, '持仓 1.1%（>尘埃 1%）→ 放（中间）');
        assert.strictEqual(arm({ devSelfBuySupplyPct: 7.5, devHoldSupplyPct: 1 }).hit, true, '持仓恰 1%（≤尘埃）→ 拦（全卖光）');
        assert.strictEqual(arm({ devSelfBuySupplyPct: 7.5, devHoldSupplyPct: 0 }).hit, true, '持仓 0 → 拦（全卖光）');
    });
    check('D3 自买 7.49 ∧ 持仓 30 → 不命中（持仓单独不预测）', () => assert.strictEqual(arm({ devSelfBuySupplyPct: 7.49, devHoldSupplyPct: 30 }).hit, false));
    check('D4 ★留存比字段：自买 20 ∧ 持仓 8 → 留存 40%（展示用）', () => assert.deepStrictEqual(arm({ devSelfBuySupplyPct: 20, devHoldSupplyPct: 8 }), { hit: false, selfBuyPct: 20, holdPct: 8, retainedPct: 40 }));
    check('D5 负持仓 / 自买 0 → 拦（负净=卖得比买的多，属全卖光族）', () => {
        assert.strictEqual(arm({ devSelfBuySupplyPct: 20, devHoldSupplyPct: -1 }).hit, true);
        assert.strictEqual(arm({ devSelfBuySupplyPct: 0, devHoldSupplyPct: 50 }).hit, false);
    });
    check('D6 null / undefined / NaN / 字符串 / Infinity → 不命中且值如实 null（fail-open）', () => {
        assert.deepStrictEqual(arm({ devSelfBuySupplyPct: null, devHoldSupplyPct: 9 }), { hit: false, selfBuyPct: null, holdPct: null, retainedPct: null });
        assert.deepStrictEqual(arm({ devSelfBuySupplyPct: undefined, devHoldSupplyPct: 9 }), { hit: false, selfBuyPct: null, holdPct: null, retainedPct: null });
        assert.deepStrictEqual(arm({ devSelfBuySupplyPct: NaN, devHoldSupplyPct: 9 }), { hit: false, selfBuyPct: null, holdPct: null, retainedPct: null });
        assert.deepStrictEqual(arm({ devSelfBuySupplyPct: '9', devHoldSupplyPct: 9 }), { hit: false, selfBuyPct: null, holdPct: null, retainedPct: null });
        assert.strictEqual(arm({ devSelfBuySupplyPct: Infinity, devHoldSupplyPct: 9 }).hit, false);
        assert.strictEqual(arm({ devSelfBuySupplyPct: 9, devHoldSupplyPct: null }).hit, false);
        assert.strictEqual(arm({ devSelfBuySupplyPct: 9, devHoldSupplyPct: NaN }).hit, false);
        assert.deepStrictEqual(arm(null), { hit: false, selfBuyPct: null, holdPct: null, retainedPct: null });
        assert.deepStrictEqual(arm(undefined), { hit: false, selfBuyPct: null, holdPct: null, retainedPct: null });
    });
    check('D7 持仓 null 时如实返回 null（非数字化）', () => assert.deepStrictEqual(arm({ devSelfBuySupplyPct: 9, devHoldSupplyPct: null }), { hit: false, selfBuyPct: 9, holdPct: null, retainedPct: null }));
}

console.log('E. 激活范围与门层');
{
    check('E1 注册：显式激活臂集 / 门码 / 类别=参与结构', () => {
        assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has('dev_unwound'));
        assert.deepStrictEqual(FP.GATE_ARM_CODES.dev_unwound, ['dev_unwound']);
        assert.strictEqual(FP.factorGateCategory('dev_unwound'), 'participation');
        assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID.dev_unwound, 'participation');
    });
    const clean = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} });
    const HIT = { devSelfBuySupplyPct: 9.1, devHoldSupplyPct: 9.1 };
    const row = (r, id) => r.gates.find((g) => g.id === id);
    const triple = (r, id) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
    const r0 = FP.evaluateFactorPreBuy(clean(), { trendFactors: HIT });
    check('E2 无激活（armClass 缺省=常规臂链）：命中照算展示，恒不激活不拦、pass=true', () => {
        assert.deepStrictEqual([r0.pass, ...triple(r0, 'dev_unwound'), row(r0, 'dev_unwound').category], [true, true, false, false, 'participation']);
        assert.strictEqual(r0.pass, !r0.gates.some((g) => g.blocked));
    });
    const r1 = FP.evaluateFactorPreBuy(clean(), { armAllow: ['dev_unwound'], trendFactors: HIT });
    check('E3 allow 激活：拒 reason=dev_unwound、门行三元组全真', () => assert.deepStrictEqual([r1.pass, r1.reason, r1.arms, ...triple(r1, 'dev_unwound')], [false, 'dev_unwound', ['dev_unwound'], true, true, true]));
    const r2 = FP.evaluateFactorPreBuy(clean(), { armClass: 'cheat', trendFactors: HIT });
    check('E4 cheatOnly 不激活（显式激活臂不进常规臂链）', () => assert.deepStrictEqual([...triple(r2, 'dev_unwound')], [true, false, false]));
    check('E5 门行位置链：dev_unwound 在 launch_bundle_dom 之后；链序：两臂同命中 → 领拒因 launch_bundle_dom', () => {
        const ids = r1.gates.map((g) => g.id);
        assert.strictEqual(ids[ids.length - (89)], 'launch_bundle_dom');
        assert.strictEqual(ids[ids.length - (88)], 'dev_unwound');
        assert.strictEqual(ids[ids.length - (87)], 'mm_heavy_sell_pressure');
        assert.strictEqual(ids[ids.length - (86)], 'mm_notorious_holder');
        assert.strictEqual(ids[ids.length - (85)], 'mm_giant_buy_block');
        assert.strictEqual(ids[ids.length - (84)], 'mm_double_giant_block');
        assert.strictEqual(ids[ids.length - (83)], 'mm_big_buyer_dumping');
        assert.strictEqual(ids[ids.length - (82)], 'prior_buyers_gone');
        assert.strictEqual(ids[ids.length - (81)], 'mm_pure_pair_share');
        assert.strictEqual(ids[ids.length - (80)], 'mm_fast_block_pull');
        assert.strictEqual(ids[ids.length - (79)], 'mm_pulse_leg');
        assert.strictEqual(ids[ids.length - (78)], 'mm_burst_then_dry');
        assert.strictEqual(ids[ids.length - (77)], 'mm_holder_stall');
        assert.strictEqual(ids[ids.length - (74)], 'mm_multi_wallet_bundle');
        const both = FP.evaluateFactorPreBuy({ ...clean(), buyDerived: { launchSquad: { domPct: 40, waveWallets: 1 } } }, { armAllow: ['dev_unwound', 'launch_bundle_dom'], trendFactors: HIT });
        assert.strictEqual(both.reason, 'launch_bundle_dom', '领拒因=链序在前的臂');
        assert.deepStrictEqual([...triple(both, 'dev_unwound')], [true, true, true], '因子门内命中臂全部计入拦截集（reason 取链序首臂）');
        assert.deepStrictEqual([...triple(both, 'launch_bundle_dom')], [true, true, true]);
    });
    check('E6 门行展示：值文案含自买 / 持仓百分比；判据线含 >=7.5%', () => {
        assert.ok(row(r1, 'dev_unwound').value.includes('自买9.1%') && row(r1, 'dev_unwound').value.includes('持仓9.1%'), row(r1, 'dev_unwound').value);
        assert.ok(row(r1, 'dev_unwound').line.includes(`>=${FP.DEV_UNWOUND_MIN_SELFBUY_PCT}%`));
        assert.strictEqual(row(r1, 'dev_unwound').label, '参与结构·dev 自买未清仓');
    });

    const engineOpts = (policy) => {
        const a = GL.resolveGateActivation(policy);
        const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
        if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
        return o;
    };
    const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(clean(), { ...engineOpts(policy), trendFactors: tf || HIT });
    const steady = PTR.POINT_TYPES.find((t) => t.id === 'steady_trend_climb').policy;
    const weak = PTR.POINT_TYPES.find((t) => t.id === 'suspected_weak_zhuang').policy;
    check('E7 ★激活范围=steady / 弱庄 / 聪明钱持续上涨 + T429 续一 B 类 high_momentum_cool_turnover 四类型（注册表全类型防线）；PT188 T339 market_newborn_hot 仅持续上涨激活 → steady 16 条末位=market_newborn_hot、弱庄 15 条末位=mm_holder_stall', () => {
        const who = PTR.POINT_TYPES.filter((t) => t && t.policy && (t.policy.factorCheckArmActivate || []).includes('dev_unwound')).map((t) => t.id).sort();
        assert.deepStrictEqual(who, ['high_momentum_cool_turnover', 'smart_money_trend_climb', 'steady_trend_climb', 'suspected_weak_zhuang']);
        assert.deepStrictEqual(weak, { ...steady, factorCheckArmActivate: steady.factorCheckArmActivate.filter((c) => c !== 'market_newborn_hot') }, '弱庄 = 持续上涨去掉仅持续上涨激活的臂（market_newborn_hot）');
        assert.strictEqual(weak.factorCheckArmActivate[weak.factorCheckArmActivate.length - 1], 'mm_holder_stall');
        assert.strictEqual(weak.factorCheckArmActivate.length, 15);
        assert.strictEqual(steady.factorCheckArmActivate[steady.factorCheckArmActivate.length - 1], 'market_newborn_hot');
        assert.strictEqual(steady.factorCheckArmActivate[steady.factorCheckArmActivate.length - 2], 'mm_holder_stall');
        assert.strictEqual(steady.factorCheckArmActivate.length, 16);
        const a = GL.resolveGateActivation(steady);
        assert.strictEqual(a.fp, 'skip'); assert.strictEqual(a.fpActiveArms[a.fpActiveArms.length - 1], 'market_newborn_hot');
    });
    const rs = viaReg(steady), rw = viaReg(weak);
    check('E8 ★注册表真 policy 经真门层分派：steady 拒 / 弱庄拒 reason=dev_unwound', () => assert.deepStrictEqual([rs.pass, rs.reason, rw.pass, rw.reason], [false, 'dev_unwound', false, 'dev_unwound']));
    const noAct = { ...steady, factorCheckArmActivate: steady.factorCheckArmActivate.filter((c) => c !== 'dev_unwound') };
    check('E9 突变：steady 清单撤掉本臂 → 同一帧放行（拦截完全来自注册表激活）', () => assert.strictEqual(viaReg(noAct).pass, true));
    check('E10 差集可撤：armExempt 列出本臂 → 命中也只展示', () => {
        const r = viaReg({ ...steady, factorCheckArmExempt: ['dev_unwound'] });
        assert.deepStrictEqual([r.pass, ...triple(r, 'dev_unwound')], [true, true, false, false]);
    });
    const others = PTR.POINT_TYPES.filter((t) => t && t.policy && t.id !== 'steady_trend_climb' && t.id !== 'suspected_weak_zhuang' && t.id !== 'smart_money_trend_climb' && t.id !== 'high_momentum_cool_turnover' && t.id !== 'mm_early_organic_momentum' && t.id !== 'mm_early_organic_absorption');
    check('E11 其余类型逐个经真门层分派：同一帧一律放行且本臂不激活（含 unfired 叠加式 / 做市 / normal）', () => {
        for (const t of others) {
            const r = viaReg(t.policy);
            assert.strictEqual(r.pass, true, `${t.id} 不应被本臂拦`);
            assert.strictEqual(row(r, 'dev_unwound').activated, false, `${t.id} 不应激活本臂`);
        }
    });
    check('E12 ★事故现场式反证：dev 自买 9.1% 仍在场的持续上涨帧——基线（因子表无两键）放行 → 本臂拦；中间留存 / 自买不足线放行；全卖光拦', () => {
        assert.strictEqual(viaReg(steady, {}).pass, true, '无两键=现行基线行为');
        assert.strictEqual(viaReg(steady, { devSelfBuySupplyPct: 9.1, devHoldSupplyPct: 0 }).pass, false, '全卖光（hold=0）→ 拦');
        assert.strictEqual(viaReg(steady, { devSelfBuySupplyPct: 9.1, devHoldSupplyPct: 3.5 }).pass, true, '中间留存（3.5/9.1≈38%）→ 放行');
        assert.strictEqual(viaReg(steady, { devSelfBuySupplyPct: 7.4, devHoldSupplyPct: 9 }).pass, true);
        assert.strictEqual(viaReg(steady, { devSelfBuySupplyPct: null, devHoldSupplyPct: null }).pass, true);
        assert.strictEqual(viaReg(steady, HIT).reason, 'dev_unwound');
    });
}

console.log('F. ★做市判据子句 ≡ NOT 臂 + 两层同文');
{
    const mmType = PTR.POINT_TYPES.find((t) => t.id === 'market_maker_rhythm_pit');
    const MM = { tokenAgeSec: 30, actTotalBnb: 4, tradesPerSecSinceLaunch: 2, blockGapLe1Pct16: 90, bundleBlockDensityPct: 55, firstBlockBuyAmountSharePct: 10,
        tradedBlkCount: 10, minMaxBlockSpan: 10, bundle2WalletBnbSharePct: 70, launchBundleClusterSharePct: 20, currentVsLaunchPct: 300, sinceLaunchTrades: 50,
        famousBuySharePct: 0, famousHoldSharePct: 0, famousLifetimeBuyN: 1, top1HolderSupplyPct: 5, top2HolderCircPct: 30, marketBnbPerWallet10m: 0.3 };
    const ev = new ConditionEvaluator();
    check('F1 ★暴力对锁：做市判据 ≡ 二值版 NOT（自买≥7.5 ∧ 持仓>0）——做市子句维持二值，与 U 型臂有意分叉（2026-12-07 用户裁定 B）', () => {
        const A = [null, undefined, 0, 0.001, 7.49, 7.5, 7.51, 9, 30, -1];
        const H = [null, undefined, 0, 0.0001, 5, 20, -3];
        const binaryHit = (a, h) => (typeof a === 'number' && Number.isFinite(a) && a >= 7.5) && (typeof h === 'number' && Number.isFinite(h) && h > 0);
        let n = 0;
        for (const a of A) for (const h of H) {
            const f = { ...MM, devSelfBuySupplyPct: a, devHoldSupplyPct: h };
            const pass = ev.evaluate(mmType.condition, f);
            const hit = binaryHit(a, h);
            assert.strictEqual(pass, !hit, `自买 ${a} / 持仓 ${h}: 子句 ${pass} vs 二值臂命中 ${hit}`);
            n++;
        }
        assert.strictEqual(n, 70);
        // 与门层同一求值器：分类结果同向
        const ok = ev.evaluate(mmType.condition, MM);
        assert.strictEqual(ok, true);
    });
    check('F2 ★两层同文：主包 P20.condition ≡ 注册表判据（逐字）；P20 绑定 market_maker_rhythm_pit', () => {
        const p20 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 20);
        assert.strictEqual(p20.pointType, 'market_maker_rhythm_pit');
        assert.strictEqual(p20.condition, mmType.condition);
        assert.ok(mmType.condition.endsWith('AND top1HolderSupplyPct <= 15 AND top2HolderCircPct <= 40 AND (devSelfBuySupplyPct IS NULL OR devSelfBuySupplyPct < 7.5 OR devHoldSupplyPct <= 0 OR devHoldSupplyPct IS NULL)'));
    });
    check('F3 注册表启动防线过 FA 真键集（两键在 condition 键域内）；分类：dev 自买未清仓帧不归做市（T362 起旧做市类型重新激活，缺省态下锁）', () => {
        PTR.assertPointTypesValid(newFA().getFactorKeys());
        const f = { ...MM, devSelfBuySupplyPct: 9, devHoldSupplyPct: 9 };
        assert.strictEqual(PTR.classifyPointType(f).type === 'market_maker_rhythm_pit', false);
        assert.strictEqual(PTR.classifyPointType(MM).type, 'market_maker_rhythm_pit');
        // 实验级停用旧做市类型 → 同一张帧不再归强势做市币
        const OFF = PTR.effectivePointTypeActive({ market_maker_rhythm_pit: false });
        assert.notStrictEqual(PTR.classifyPointType(MM, OFF).type, 'market_maker_rhythm_pit');
    });
}

console.log('G. 接线源码锁');
{
    const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
    const fa = read('src', 'services', 'FourMemeFactorAggregator.js');
    const fp = read('src', 'market-analysis', 'factor-pre-buy-check.js');
    check('G1 FA：注册 write-once + creator 种子 / 写点在 _applyWalletAggregation（直推·defer 唯一汇合点）/ 读点单趟 / 发射两键', () => {
        assert.ok(fa.includes("if (typeof info.createTxHash === 'string' && info.createTxHash && !state.createTxHash) {"));
        assert.ok(fa.includes("if (info.creatorAddress) state._devWallets.add(String(info.creatorAddress).toLowerCase());"));
        assert.ok(fa.includes("if (isBuy && state.createTxHash && tick.tx_hash === state.createTxHash) {"));
        assert.ok(fa.includes("state._devSelfBuyTokens += tokenAmount;"));
        assert.ok(fa.includes("const _hasDev = state._devWallets.size > 0;"));
        assert.ok(fa.includes("if (_hasDev && state._devWallets.has(String(addr).toLowerCase())) _devHoldNet += v;"));
        assert.ok(fa.includes("const devSelfBuySupplyPct = state.totalSupply > 0 ? state._devSelfBuyTokens / state.totalSupply * 100 : null;"));
        assert.ok(fa.includes("const devHoldSupplyPct = state.totalSupply > 0 ? _devHoldNet / state.totalSupply * 100 : null;"));
        assert.ok(fa.includes("devSelfBuySupplyPct, devHoldSupplyPct,"));
        assert.ok(fa.includes("_devSelfBuyTokens: 0,\n            _devWallets: new Set(),"));
    });
    check('G2 写点位置：只在 _applyWalletAggregation（直推 / defer 唯一汇合点）内、T280g 钱包段之后；processTick 价格段不写（两阶段契约——价格段写了=两阶段下计两次）', () => {
        const iPt = fa.indexOf('    processTick(tick, opts = {}) {');
        const iAgg = fa.indexOf('    _applyWalletAggregation(state, tick, vars) {');
        const iApply = fa.indexOf('    applyWalletTick(tick, opts = {}) {');
        assert.ok(iPt > 0 && iPt < iAgg && iAgg < iApply, '方法定位');
        const write = fa.indexOf("if (isBuy && state.createTxHash && tick.tx_hash === state.createTxHash) {");
        const t280 = fa.indexOf("const e = state._bundleBlocks && state._bundleBlocks.get(blockNumber);", iAgg);
        assert.ok(iAgg < t280 && t280 < write && write < iApply, '写点须在 _applyWalletAggregation 内、T280g 钱包段之后');
        assert.strictEqual(fa.split('_devSelfBuyTokens += ').length - 1, 1, '累计写点恰一处');
        assert.ok(!fa.slice(iPt, iAgg).includes('_devSelfBuyTokens'), 'processTick 价格段不得直接累计');
        assert.ok(fa.slice(iPt, iAgg).includes('if (!deferWallet) {\n            this._applyWalletAggregation(state, tick,'), '直推路径经同一汇合点');
    });
    check('G3 因子门：臂读 fire 因子表（trendFactors）/ 接线 onlyHits 与 buildFactorGates / 门行 / 导出', () => {
        assert.ok(fp.includes("const devUnwound = evalArm('dev_unwound', () => armDevUnwound(opts.trendFactors || null));"));
        assert.ok(fp.includes('...dustPaddedCrowdCode, ...launchBundleDomCode, ...devUnwoundCode, ...mmHeavySellPressureCode, ...mmNotoriousHolderCode, ...mmGiantBuyBlockCode, ...mmDoubleGiantBlockCode, ...mmBigBuyerDumpingCode, ...priorBuyersGoneCode, ...mmPurePairShareCode, ...mmFastBlockPullCode, ...mmPulseLegCode, ...mmBurstThenDryCode, ...mmHolderStallCode, ...highHoldPeakDryCode, ...highHoldLongGapCode, ...mmMultiWalletBundleCode, ...highHoldChg60BandCode, ...mmExactRoundtripCode, ...mmBigBlockBuyCode, ...highHoldMean180PremiumCode, ...mmFirstBlockPumpFadeCode, ...mmFamousHeavyCode, ...highHoldMachineNetBuyCode, ...mmEarlyHighAthCode, ...mmEarlyLowExactSellCode, ...marketNewbornHotCode, ...highHoldThinRoundtripCode, ...highHoldThinTurnoverCode, ...highHoldMa60DeepFallCode, ...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
        assert.ok(fp.includes('launchBundleDom, devUnwound, mmHeavySellPressure, mmNotoriousHolder, mmGiantBuyBlock, mmDoubleGiantBlock, mmBigBuyerDumping, priorBuyersGone, mmPurePairShare, mmFastBlockPull, mmPulseLeg, mmBurstThenDry, mmHolderStall, highHoldPeakDry, highHoldLongGap, mmMultiWalletBundle, highHoldChg60Band, mmExactRoundtrip, mmBigBlockBuy, highHoldMean180Premium, mmFirstBlockPumpFade, mmFamousHeavy, highHoldMachineNetBuy, mmEarlyHighAth, mmEarlyLowExactSell, marketNewbornHot, highHoldThinRoundtrip, highHoldThinTurnover, highHoldMa60DeepFall, highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, holderTrendLoss,'));
        assert.ok(fp.includes("dev_unwound: 'participation'") && fp.includes("dev_unwound: ['dev_unwound']"));
        assert.ok(fp.includes("id: 'dev_unwound', label: '参与结构·dev 自买未清仓',"));
        assert.ok(fp.includes('DEV_UNWOUND_MIN_SELFBUY_PCT, DEV_UNWOUND_RETAIN_HIGH_PCT, DEV_UNWOUND_RETAIN_DUST_PCT, armDevUnwound,'));
        assert.ok(fp.includes('FP69 改 U 型'));
    });
    check('G4 注册表版本注记 + 三类型臂码各恰出现 3 次（steady 家族共享一次 + 弱庄? 实为家族 + B）', () => {
        const r = read('src', 'market-analysis', 'point-type-router.js');
        assert.ok(/\/\/ PT137=T304/.test(r));
        assert.strictEqual((r.match(/'dev_unwound'/g) || []).length, 3);
    });
    check('G5 ★数据源跨文件对锁：三 collector registerToken meta + token-create-meta + BacktestEngine 三处透传 createTxHash', () => {
        for (const c of ['flap-ankr-ws-collector.js', 'fourmeme-ankr-ws-collector.js', 'gang-ankr-ws-collector.js']) {
            const s = read('src', 'collectors', c);
            assert.ok(s.includes('createTxHash: info.txHash || null,'), `${c} 缺 createTxHash 透传`);
        }
        assert.ok(read('src', 'trading-engine', 'core', 'token-create-meta.js').includes('createTxHash: p.txHash || null,'));
        const be = read('src', 'trading-engine', 'implementations', 'BacktestEngine.js');
        assert.ok(be.includes('createTxHash: row.raw_api_data?.txHash || null,'), '源实验通道');
        assert.strictEqual((be.match(/createTxHash: meta\.createTxHash \|\| null,/g) || []).length, 2, 'prune 复流重注册 + _registerToken');
        // live 重启恢复路径（_restoreHeldTokenPoolState）同口径透传
        assert.ok(read('src', 'trading-engine', 'implementations', 'FourMemeWssTradingEngine.js').includes("createTxHash: meta.raw_api_data?.txHash || null,"));
        assert.strictEqual((read('src', 'services', 'FourMemeFactorAggregator.js').match(/info\.createTxHash/g) || []).length, 3, 'FA 的 info.createTxHash 读取恰在 registerToken write-once 块（判空 + 赋值三处），别处不得再读');
        // token-create-meta 行为：八键、txHash 透传、缺键 null
        const m = tokenMetaFromCreatePayload('fourmeme', { symbol: 'S', txHash: '0xtx1', totalSupply: '1e9' }, '2026-12-05T00:00:00Z');
        assert.deepStrictEqual(Object.keys(m), ['symbol', 'name', 'platform', 'createdAtSec', 'totalSupply', 'creator', 'graduationThresholdBnb', 'createTxHash', 'launchPriceBnb']);
        assert.strictEqual(m.createTxHash, '0xtx1');
        assert.strictEqual(tokenMetaFromCreatePayload('flap', { symbol: 'S' }, null).createTxHash, null);
    });
    check('G6 FactorBuilder 白名单两处透传', () => {
        const s = read('src', 'trading-engine', 'core', 'FactorBuilder.js');
        assert.ok(s.includes('devSelfBuySupplyPct: factorResults.devSelfBuySupplyPct ?? null,') && s.includes('devHoldSupplyPct: factorResults.devHoldSupplyPct ?? null,'));
    });
    check('G7 信号页镜像 + 模板脚本版本已 bump（≥445）', () => {
        assert.ok(/dev_unwound:\s*'participation'/.test(read('src', 'web', 'static', 'js', 'experiment_signals.js')));
        const t = read('src', 'web', 'templates', 'experiment_signals.html');
        const v = Number((t.match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
        assert.ok(v >= 445, `模板版本 ${v}`);
    });
}

console.log(`\ndev 自买未清仓（T304）单测：${passed} 通过，${failed} 失败`);
process.exit(failed > 0 ? 1 : 0);
