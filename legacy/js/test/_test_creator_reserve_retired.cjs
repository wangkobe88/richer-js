#!/usr/bin/env node
/**
 * T302 creator 预留并入·退役反证单测（2026-12-05 用户裁定「1. 回撤」；前身为 T259d 的
 * `_test_creator_reserve_holding.cjs`）。
 *
 * 退役依据（台账 T302 续 / 续二）：T259d 把「创建交易内 creator 收到的本币」当成无 tick 的
 * 预留筹码并入 top1/top2——但逐张拉创建交易回执核实（现行三窗 353 张成交票 + 全市场等间隔
 * 抽样 300 个）：creator 收到的本币 = 同一交易里 creator 自己的 TokenBought /
 * TokenPurchase 买入量（dev 付了钱的自买，有事件、有 tick、已在 _walletNetTokens 里），
 * 「无买入事件的免费直得」0 张。并入 = 同一笔筹码计两次，且 dev 卖出后仍按创建时的量
 * 静态计入；真实 FA 重放：SILO 0x6e128724…7777 不带修正的池内 creator 持仓 64.62M =
 * 链上 fire 时刻余额，带修正 44.25% 是把自买 55.88M 算了两遍。实时 / 虚拟路径一直不带
 * 回填键（零修正），撤后回测 = 实盘 = 纯池内买家净持仓口径。
 *   ——零 DB 零网络。
 */
'use strict';
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const { tokenMetaFromCreatePayload } = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'token-create-meta.js'));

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
const feed = (fa) => {
    fa.processTick(mkTick({ sender_address: '0xCreator', trade_type: 'buy', bnb_amount: 0.3, token_amount: 300000, block_number: 101, timestamp: T0 + 2000, price_bnb: 0.000001 }));
    fa.processTick(mkTick({ sender_address: '0xB', trade_type: 'buy', bnb_amount: 0.2, token_amount: 200000, block_number: 102, timestamp: T0 + 3000, price_bnb: 0.000001 }));
    fa.processTick(mkTick({ sender_address: '0xC', trade_type: 'sell', bnb_amount: 0.1, token_amount: 100000, block_number: 103, timestamp: T0 + 4000, price_bnb: 0.000001 }));
    return fa.buildFactorMap('0xtoken', T0 + 4000);
};
const KEYS = ['top1HolderCircPct', 'top2HolderCircPct', 'top1HolderSupplyPct', 'top2HolderSupplyPct'];

console.log('A. 四键恒为纯池内买家净持仓口径（前单测 A 组同款 tick 夹具）');
{
    const f = feed(newFA({}));
    check('A1 top1HolderCircPct=60 / top2HolderCircPct=100（creator 净买 300k、B 200k、C 净卖 −100k → Σ正净 500k）',
        () => { assert.strictEqual(f.top1HolderCircPct, 60); assert.strictEqual(f.top2HolderCircPct, 100); });
    check('A2 supply 键同分子：top1HolderSupplyPct=0.03% / top2HolderSupplyPct=0.05%',
        () => { assert.ok(Math.abs(f.top1HolderSupplyPct - 0.03) < 1e-9, `s1=${f.top1HolderSupplyPct}`); assert.ok(Math.abs(f.top2HolderSupplyPct - 0.05) < 1e-9, `s2=${f.top2HolderSupplyPct}`); });
}

console.log('B. ★事故现场反证：registerToken 携带 T259d 两键不再改变任何输出（旧修正会把 700k 并进 creator 条目得 83.33 / 100）');
{
    const plain = feed(newFA({}));
    const withReserve = feed(newFA({ creatorReserveTokens: 700000 }));
    const withGlove = feed(newFA({ creatorReserveTokens: 700000, creatorReserveTransferTo: '0xGLOVE' }));
    check('B1 带 creatorReserveTokens（creator 归口）→ 四键与不携带逐位相同（旧值 83.33 / 100 / 0.1 / 0.12 不再出现）',
        () => { for (const k of KEYS) assert.strictEqual(withReserve[k], plain[k], `${k}: ${withReserve[k]} ≠ ${plain[k]}`); assert.strictEqual(withReserve.top1HolderCircPct, 60); });
    check('B2 带白手套标签 → 四键逐位相同',
        () => { for (const k of KEYS) assert.strictEqual(withGlove[k], plain[k], `${k}: ${withGlove[k]} ≠ ${plain[k]}`); });
    check('B3 token state 上不存预留字段（registerToken 忽略未知键）',
        () => { const fa = newFA({ creatorReserveTokens: 700000, creatorReserveTransferTo: '0xGLOVE' }); const st = fa._states.get('0xtoken'); assert.ok(!('creatorReserveTokens' in st)); assert.ok(!('creatorReserveTransferTo' in st)); });
}

console.log('C. ★真实形状最小复刻：dev 创建交易内自买（有 tick）只计一份');
{
    // dev 自买 55.88M（= SILO 0x6e128724…7777 创建交易内 TokenBought 量）+ 另一买家 30M
    const fa = newFA({ creatorReserveTokens: 55880000 });
    fa.processTick(mkTick({ sender_address: '0xCreator', trade_type: 'buy', bnb_amount: 0.308, token_amount: 55880000, block_number: 1, timestamp: T0 + 1000, price_bnb: 5.5e-9 }));
    fa.processTick(mkTick({ sender_address: '0xB', trade_type: 'buy', bnb_amount: 0.2, token_amount: 30000000, block_number: 2, timestamp: T0 + 2000, price_bnb: 6e-9 }));
    const f = fa.buildFactorMap('0xtoken', T0 + 2000);
    check('C1 top1HolderSupplyPct=5.588%（自买一份）；旧修正=11.176%（两份）',
        () => { assert.ok(Math.abs(f.top1HolderSupplyPct - 5.588) < 1e-9, `top1s=${f.top1HolderSupplyPct}`); });
    check('C2 top2HolderSupplyPct=8.588%（自买一份 + 另一买家）；旧修正=14.176%',
        () => { assert.ok(Math.abs(f.top2HolderSupplyPct - 8.588) < 1e-9, `top2s=${f.top2HolderSupplyPct}`); });
    check('C3 流通口径分母不加预留：top1HolderCircPct=65.04%（55.88/85.88）；旧修正=(55.88+55.88)/(85.88+55.88)=78.61%',
        () => { assert.ok(Math.abs(f.top1HolderCircPct - 55.88 / 85.88 * 100) < 1e-9, `top1c=${f.top1HolderCircPct}`); });
}

console.log('D. 窗口通道映射：payload 带回填键也不再产出 T259d 两键（T304 起八键=原七键 + createTxHash）');
{
    const meta = tokenMetaFromCreatePayload('flap', { symbol: 'S', name: 'N', creator: '0xcc', txHash: '0xtx', creatorReserveRaw: '55884598109295630951647826', creatorReservePct: 5.5884, creatorReserveTransferTo: '0xglove', mintTotalSupply: '1e27' }, '2026-10-19T00:00:00Z');
    check('D1 恰九键（T304 起含 createTxHash；2026-12-07 起含 launchPriceBnb；T259d 前为七键）且不含 creatorReserveTokens / creatorReserveTransferTo',
        () => { assert.strictEqual(Object.keys(meta).length, 9); assert.ok(!('creatorReserveTokens' in meta)); assert.ok(!('creatorReserveTransferTo' in meta)); assert.strictEqual(meta.createTxHash, '0xtx'); });
}

console.log('E. 源码锁：并入整链不在场');
{
    const faSrc = fs.readFileSync(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
    const mapSrc = fs.readFileSync(path.join(ROOT, 'src', 'trading-engine', 'core', 'token-create-meta.js'), 'utf8');
    const beSrc = fs.readFileSync(path.join(ROOT, 'src', 'trading-engine', 'implementations', 'BacktestEngine.js'), 'utf8');
    check('E1 FA：无 creatorReserveTokens / creatorReserveTransferTo / _creatorReserveAdjustment / _circDenC / _reserveAdj / _top1NetC',
        () => { for (const k of ['creatorReserveTokens', 'creatorReserveTransferTo', '_creatorReserveAdjustment', '_circDenC', '_reserveAdj', '_top1NetC', '_top2NetC']) assert.ok(!faSrc.includes(k), k); });
    check('E2 FA 四键定义行逐字 = T259d 之前的形状',
        () => {
            assert.ok(faSrc.includes('const top1HolderCircPct = _circDen > 0 ? _top1Net / _circDen * 100 : 0;'));
            assert.ok(faSrc.includes('const top2HolderCircPct = _circDen > 0 ? (_nA + _nB) / _circDen * 100 : 0;'));
            assert.ok(faSrc.includes('const top1HolderSupplyPct = state.totalSupply > 0 ? _top1Net / state.totalSupply * 100 : null;'));
            assert.ok(faSrc.includes('const top2HolderSupplyPct = state.totalSupply > 0 ? (_nA + _nB) / state.totalSupply * 100 : null;'));
        });
    check('E3 mapper 与回测引擎：无两键映射 / 无 _mergeCreatorReserveMeta / 无 registerToken 透传',
        () => { for (const k of ['creatorReserveRaw', 'creatorReserveTokens', 'creatorReserveTransferTo']) assert.ok(!mapSrc.includes(k), 'mapper ' + k); for (const k of ['creatorReserveTokens', 'creatorReserveTransferTo', '_mergeCreatorReserveMeta']) assert.ok(!beSrc.includes(k), 'BacktestEngine ' + k); });
}

console.log(`\ncreator 预留并入·退役反证：${passed} 通过，${failed} 失败`);
process.exit(failed > 0 ? 1 : 0);
