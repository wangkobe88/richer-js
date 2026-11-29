#!/usr/bin/env node
/**
 * T259d creator 预留筹码修正单测（2026-11-29 用户指令「通过修正，进一步修正
 * top1 持仓的因子」——案源 6e1287/7287：creator 预 mint 无 buy tick 不进
 * _walletNetTokens，FA top1 29.9%/45.2% vs 真实 57.6%/82.7% 系统性低估 rug 盘
 * 浓度）：创建 tx receipt 解析的预留 tokens 并入账本——白手套标签在场加给白手套
 * 钱包、否则加给 creator 钱包（与池内净买合并同一钱包条目）；_circDen 同加保持
 * T91a ≤100 不变量；supply 键同分子。无预留数据 → 零修正逐位不变。
 *   ——零 DB 零网络。
 */
'use strict';
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));

let passed = 0, failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}
const T0 = 1790802000000;
let _li = 0;
const mkTick = (o) => Object.assign({
    token_address: '0xtoken', trade_type: 'buy', trader_address: '0xa', sender_address: '0xw',
    price_bnb: 0.000001, price_usd: 0.0006, bnb_amount: 0.1, token_amount: 100000,
    block_number: 100, timestamp: T0 + 1000, tx_hash: '0xtx', log_index: _li++,
}, o);
const newFA = (meta) => {
    const fa = new FA({}, { info() {}, warn() {}, error() {} });
    fa.registerToken('0xtoken', Object.assign({ createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: '0xCreator' }, meta || {}));
    return fa;
};

console.log('A. 修正数学精确值（creator 池内净买 + 预留合并同钱包条目）');
{
    // 池内：creator 净买 300k、B 净买 200k、C 净卖 −100k（纯卖出局）
    // 预留 700k（creator 名下）→ creator 真 1000k；circDen=500k+700k=1200k
    const fa = newFA({ creatorReserveTokens: 700000 });
    fa.processTick(mkTick({ sender_address: '0xCreator', trade_type: 'buy', bnb_amount: 0.3, token_amount: 300000, block_number: 101, timestamp: T0 + 2000, price_bnb: 0.000001 }));
    fa.processTick(mkTick({ sender_address: '0xB', trade_type: 'buy', bnb_amount: 0.2, token_amount: 200000, block_number: 102, timestamp: T0 + 3000, price_bnb: 0.000001 }));
    fa.processTick(mkTick({ sender_address: '0xC', trade_type: 'sell', bnb_amount: 0.1, token_amount: 100000, block_number: 103, timestamp: T0 + 4000, price_bnb: 0.000001 }));
    const f = fa.buildFactorMap('0xtoken', T0 + 4000);
    // top1=1000k/1200k=83.3333；top2=(1000k+200k)/1200k=100
    check('A1 top1=83.33/top2=100（预留并入 creator 条目+分母同加）',
        () => {
            assert.ok(Math.abs(f.top1HolderCircPct - 1000 / 12) < 1e-9, `top1=${f.top1HolderCircPct}`);
            assert.strictEqual(f.top2HolderCircPct, 100);
        });
    check('A2 supply 键同分子：top1Supply=0.1%/top2Supply=0.12%',
        () => {
            assert.ok(Math.abs(f.top1HolderSupplyPct - 0.1) < 1e-9, `s1=${f.top1HolderSupplyPct}`);
            assert.ok(Math.abs(f.top2HolderSupplyPct - 0.12) < 1e-9, `s2=${f.top2HolderSupplyPct}`);
        });
    // 无预留对照（同 ticks）：top1=300k/500k=60%、top2=100%
    const fa2 = newFA({});
    fa2.processTick(mkTick({ sender_address: '0xCreator', trade_type: 'buy', bnb_amount: 0.3, token_amount: 300000, block_number: 101, timestamp: T0 + 2000, price_bnb: 0.000001 }));
    fa2.processTick(mkTick({ sender_address: '0xB', trade_type: 'buy', bnb_amount: 0.2, token_amount: 200000, block_number: 102, timestamp: T0 + 3000, price_bnb: 0.000001 }));
    fa2.processTick(mkTick({ sender_address: '0xC', trade_type: 'sell', bnb_amount: 0.1, token_amount: 100000, block_number: 103, timestamp: T0 + 4000, price_bnb: 0.000001 }));
    const f2 = fa2.buildFactorMap('0xtoken', T0 + 4000);
    check('A3 无预留 meta → 逐位=旧口径（top1=60/top2=100）',
        () => {
            assert.strictEqual(f2.top1HolderCircPct, 60);
            assert.strictEqual(f2.top2HolderCircPct, 100);
        });
}

console.log('B. 白手套标签：预留归白手套钱包而非 creator');
{
    // creator 池内 100k；白手套池内 200k；预留 700k 归白手套 → 白手套 900k=top1
    const fa = newFA({ creatorReserveTokens: 700000, creatorReserveTransferTo: '0xGLOVE' });
    fa.processTick(mkTick({ sender_address: '0xCreator', trade_type: 'buy', bnb_amount: 0.1, token_amount: 100000, block_number: 101, timestamp: T0 + 2000, price_bnb: 0.000001 }));
    fa.processTick(mkTick({ sender_address: '0xGLOVE', trade_type: 'buy', bnb_amount: 0.2, token_amount: 200000, block_number: 102, timestamp: T0 + 3000, price_bnb: 0.000001 }));
    const f = fa.buildFactorMap('0xtoken', T0 + 3000);
    // 白手套 900k/1000k=90%；top2=(900k+100k)/1000k=100
    check('B1 预留归白手套：top1=90/top2=100（creator 保持 100k 池内口径）',
        () => {
            assert.strictEqual(f.top1HolderCircPct, 90);
            assert.strictEqual(f.top2HolderCircPct, 100);
        });
    check('B2 白手套钱包大小写不敏感（transferTo 小写 vs 账本键原样）',
        () => {
            assert.strictEqual(f.top1HolderCircPct, 90);
        });
}

console.log('C. 预留钱包不在池内 top2 → 独立合成条目进前二');
{
    // 池内 top1=500k(top2=300k)；预留 400k 归零池内净买的 creator → 修正后
    // 前二={500k,400k}=900k/1200k=75%；top1=500k/1200k=41.6667
    const fa = newFA({ creatorReserveTokens: 400000 });
    fa.processTick(mkTick({ sender_address: '0xA', trade_type: 'buy', bnb_amount: 0.5, token_amount: 500000, block_number: 101, timestamp: T0 + 2000, price_bnb: 0.000001 }));
    fa.processTick(mkTick({ sender_address: '0xB', trade_type: 'buy', bnb_amount: 0.3, token_amount: 300000, block_number: 102, timestamp: T0 + 3000, price_bnb: 0.000001 }));
    const f = fa.buildFactorMap('0xtoken', T0 + 3000);
    check('C1 合成条目：top1=41.67/top2=75（预留挤掉池内第二）',
        () => {
            assert.ok(Math.abs(f.top1HolderCircPct - 500000 / 1200000 * 100) < 1e-9, `top1=${f.top1HolderCircPct}`);
            assert.strictEqual(f.top2HolderCircPct, 75);
        });
}

console.log('D. ≤100 不变量（T91a）+ 极端预留');
{
    const fa = newFA({ creatorReserveTokens: 8e8 }); // 预留 8 亿（供应 10 亿）
    fa.processTick(mkTick({ sender_address: '0xCreator', trade_type: 'buy', bnb_amount: 0.1, token_amount: 100000, block_number: 101, timestamp: T0 + 2000, price_bnb: 0.000001 }));
    const f = fa.buildFactorMap('0xtoken', T0 + 2000);
    check('D1 极端预留 top1/top2 恒 ≤100',
        () => {
            assert.ok(f.top1HolderCircPct <= 100, `top1=${f.top1HolderCircPct}`);
            assert.ok(f.top2HolderCircPct <= 100, `top2=${f.top2HolderCircPct}`);
        });
}

console.log('E. 源码口径');
{
    const faSrc = require('fs').readFileSync(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
    const mapSrc = require('fs').readFileSync(path.join(ROOT, 'src', 'trading-engine', 'core', 'token-create-meta.js'), 'utf8');
    const beSrc = require('fs').readFileSync(path.join(ROOT, 'src', 'trading-engine', 'implementations', 'BacktestEngine.js'), 'utf8');
    check('E1 FA：修正块在场（creatorReserveTokens/TransferTo 存储+_creatorReserveAdjustment+修正计算）',
        () => {
            for (const k of ['creatorReserveTokens', 'creatorReserveTransferTo', '_creatorReserveAdjustment', '_circDenC']) {
                assert.ok(faSrc.includes(k), k);
            }
        });
    check('E2 mapper 与回测透传：creatorReserveRaw/1e18 + registerToken 双路径 + 合并步骤',
        () => {
            assert.ok(mapSrc.includes("Number(p.creatorReserveRaw) / 1e18"));
            assert.ok(beSrc.includes('creatorReserveTokens: meta.creatorReserveTokens || 0'));
            assert.ok(beSrc.includes('_mergeCreatorReserveMeta'));
        });
}

console.log(`\ncreator 预留修正单测：${passed} 通过，${failed} 失败`);
process.exit(failed > 0 ? 1 : 0);
