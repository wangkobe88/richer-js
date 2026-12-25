#!/usr/bin/env node
/**
 * T299 续五 FA famous 占比两键单测（零 DB 零网络；2026-12-04 用户「对 famous，也可以计算
 * 当前持仓比例，你可以试试这个指标」+「famous 占比 >20% … 也可以上」）
 *
 *   famousBuySharePct  = famous 名单钱包全史累计买入额 ÷ 全史总买入额 ×100（流量口径）
 *   famousHoldSharePct = famous 名单钱包合计正净持仓 ÷ 全部钱包正净持仓合计 ×100（存量口径）
 *
 * 离线口径出处：2026-12-04 用集合 case_ticks 重放各钱包净持仓算的「famous 当前持仓比例」
 * （R1@151 129 张：盈利票 vs 亏损票中位 8.7% vs 11.6%；>15% 的 36 张 −1.55 B）——本键把
 * 同一个除法搬进 FA，使它能进条件串（触发腿 + 类型判据两层同文）。
 *
 * 用法：node test/_test_famous_share_factors.cjs   （断言失败退出非零）
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FA_PATH = path.join(ROOT, 'src/services/FourMemeFactorAggregator.js');
const FourMemeFactorAggregator = require(FA_PATH);

let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exit(1); }
}

const T0 = 1700000000000;
const TOKEN = '0xtoken';
function resetRosters() { FourMemeFactorAggregator.setFamousCopyWalletsForTest(null); }
function newFA(famous) {
  const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
  fa.registerToken(TOKEN, { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
  FourMemeFactorAggregator.setFamousCopyWalletsForTest(famous ? new Set(famous) : null);
  return fa;
}
let tickSeq = 0;
function mkTick(o) {
  return {
    token_address: TOKEN, trade_type: o.side, trader_address: null, sender_address: o.w,
    price_bnb: o.px ?? 1e-9, price_usd: 5, bnb_amount: o.bnb, token_amount: o.tok ?? 1e8,
    block_number: o.bn ?? Math.floor((o.ts - T0) / 1000), log_index: o.li ?? (tickSeq++),
    timestamp: o.ts, tx_hash: '0xtx' + (tickSeq), price_outlier: false, price_accepted: true,
  };
}
const PX = 1e-9;
const feed = (fa, list) => { for (const t of list) fa.processTick(mkTick(t), {}); };

console.log('A. 0 语义（与 famousLifetimeBuyBnb / famousCopyWalletCircPct 族同款）');
{
  let fa = newFA(null);
  check('A1 名单未加载 → 两键恒 0（无买入）', () => {
    const f = fa.buildFactorMap(TOKEN, T0 + 500);
    assert.strictEqual(f.famousBuySharePct, 0); assert.strictEqual(f.famousHoldSharePct, 0);
  });
  feed(fa, [{ ts: T0 + 1000, side: 'buy', bnb: 0.3, tok: 2e8, px: PX, w: 'fa' }, { ts: T0 + 2000, side: 'buy', bnb: 0.5, tok: 3e8, px: PX, w: 'w1' }]);
  check('A2 名单未加载：有买入、钱包字面在名单里也 → 0（不冒充）', () => {
    const f = fa.buildFactorMap(TOKEN, T0 + 3000);
    assert.strictEqual(f.famousBuySharePct, 0); assert.strictEqual(f.famousHoldSharePct, 0);
  });
  resetRosters();
  fa = newFA([]);
  feed(fa, [{ ts: T0 + 1000, side: 'buy', bnb: 0.3, tok: 2e8, px: PX, w: 'fa' }]);
  check('A3 名单为空集 → 0', () => {
    const f = fa.buildFactorMap(TOKEN, T0 + 3000);
    assert.strictEqual(f.famousBuySharePct, 0); assert.strictEqual(f.famousHoldSharePct, 0);
  });
  resetRosters();
  fa = newFA(['fa', 'fb']);
  check('A4 名单启用但票还没有任何买入（分母为 0）→ 0', () => {
    const f = fa.buildFactorMap(TOKEN, T0 + 500);
    assert.strictEqual(f.famousBuySharePct, 0); assert.strictEqual(f.famousHoldSharePct, 0);
  });
  feed(fa, [{ ts: T0 + 1000, side: 'buy', bnb: 0.5, tok: 3e8, px: PX, w: 'w1' }]);
  check('A5 名单启用、只有非 famous 买入 → 两键 0（有证据零值）', () => {
    const f = fa.buildFactorMap(TOKEN, T0 + 3000);
    assert.strictEqual(f.famousBuySharePct, 0); assert.strictEqual(f.famousHoldSharePct, 0);
  });
  resetRosters();
}

console.log('B. 公式精确值（流量口径 vs 存量口径）');
{
  const fa = newFA(['fa', 'fb']);
  // 买入：fa 0.3B/2e8 + 0.2B/1e8 = 0.5B/3e8；w1 0.5B/3e8；w2 1.0B/6e8 → 总买 2.0B
  feed(fa, [
    { ts: T0 + 1000, side: 'buy', bnb: 0.3, tok: 2e8, px: PX, w: 'fa' },
    { ts: T0 + 2000, side: 'buy', bnb: 0.2, tok: 1e8, px: 1.5e-9, w: 'fa' },
    { ts: T0 + 3000, side: 'buy', bnb: 0.5, tok: 3e8, px: PX, w: 'w1' },
    { ts: T0 + 4000, side: 'buy', bnb: 1.0, tok: 6e8, px: PX, w: 'w2' },
  ]);
  check('B1 买额占比 = 0.5 ÷ 2.0 = 25（famous 买入额 ÷ 全史总买入额）', () => {
    const f = fa.buildFactorMap(TOKEN, T0 + 5000);
    assert.ok(Math.abs(f.buyVolumeBnb - 2.0) < 1e-9, `buyVolumeBnb=${f.buyVolumeBnb}`);
    assert.ok(Math.abs(f.famousLifetimeBuyBnb - 0.5) < 1e-9, `famousLifetimeBuyBnb=${f.famousLifetimeBuyBnb}`);
    assert.strictEqual(f.famousBuySharePct, 25);
  });
  check('B2 持仓占比 = 3e8 ÷ (3e8+3e8+6e8) = 25（famous 合计正净 ÷ Σ正净持仓）', () => {
    const f = fa.buildFactorMap(TOKEN, T0 + 5000);
    assert.strictEqual(f.famousHoldSharePct, 25);
  });
  // famous 卖出 2e8（净持仓 3e8 → 1e8）
  feed(fa, [{ ts: T0 + 6000, side: 'sell', bnb: 0.4, tok: 2e8, px: 2e-9, w: 'fa' }]);
  check('B3 ★流量不回退 / 存量随卖出下降：fa 卖掉 2e8 → 买额占比仍 25，持仓占比 1e8÷1e9 = 10', () => {
    const f = fa.buildFactorMap(TOKEN, T0 + 7000);
    assert.strictEqual(f.famousBuySharePct, 25);
    assert.strictEqual(f.famousHoldSharePct, 10);
  });
  // 两个 famous 钱包是**合计**口径：fb 再买 2e8（0.3B）→ famous 持仓 1e8 + 2e8 = 3e8；总买 2.3B
  feed(fa, [{ ts: T0 + 8000, side: 'buy', bnb: 0.3, tok: 2e8, px: PX, w: 'fb' }]);
  check('B4 ★合计口径（非单钱包 max）：fb 再买 2e8 → 持仓占比 3e8÷1.2e9 = 25；买额占比 0.8÷2.3', () => {
    const f = fa.buildFactorMap(TOKEN, T0 + 9000);
    assert.strictEqual(f.famousHoldSharePct, 25);
    assert.strictEqual(f.famousBuySharePct, parseFloat((0.8 / 2.3 * 100).toFixed(2)));
    // 与「单钱包最大」键的区别：此刻单钱包最大 famous 持仓 = fb 2e8 ÷ 流通 12e8 ≈ 16.67；合计口径 = 25
    assert.ok(Math.abs(f.famousCopyWalletCircPct - 16.67) < 0.05, `famousCopyWalletCircPct=${f.famousCopyWalletCircPct}`);
    assert.ok(f.famousCopyWalletCircPct < f.famousHoldSharePct);
  });
  // famous 全部清仓 → 持仓占比 0（买过但已离场不计）；买额占比不变
  feed(fa, [
    { ts: T0 + 10000, side: 'sell', bnb: 0.5, tok: 2e8, px: 2.5e-9, w: 'fb' },
    { ts: T0 + 11000, side: 'sell', bnb: 0.3, tok: 1e8, px: 3e-9, w: 'fa' },
  ]);
  check('B5 ★买过但已清仓的 famous 不计：fa/fb 全卖光 → 持仓占比 0；买额占比仍 34.78', () => {
    const f = fa.buildFactorMap(TOKEN, T0 + 12000);
    assert.strictEqual(f.famousHoldSharePct, 0);
    assert.strictEqual(f.famousBuySharePct, parseFloat((0.8 / 2.3 * 100).toFixed(2)));
  });
  resetRosters();
}

console.log('C. 分母口径（负/零净持仓的钱包不进分子分母）');
{
  const fa = newFA(['fa']);
  // fa 3e8；w1 3e8 后全部卖出（净 0）；w2 6e8
  feed(fa, [
    { ts: T0 + 1000, side: 'buy', bnb: 0.3, tok: 3e8, px: PX, w: 'fa' },
    { ts: T0 + 2000, side: 'buy', bnb: 0.3, tok: 3e8, px: PX, w: 'w1' },
    { ts: T0 + 3000, side: 'buy', bnb: 0.6, tok: 6e8, px: PX, w: 'w2' },
    { ts: T0 + 4000, side: 'sell', bnb: 0.3, tok: 3e8, px: PX, w: 'w1' },
  ]);
  check('C1 ★已清仓钱包不占分母：Σ正净 = 3e8+6e8（w1 净 0 不计）→ 持仓占比 3e8÷9e8 = 33.33', () => {
    const f = fa.buildFactorMap(TOKEN, T0 + 5000);
    assert.strictEqual(f.famousHoldSharePct, 33.33);
  });
  // 净卖者（没有买入只有卖出）不把分母拉低
  feed(fa, [{ ts: T0 + 6000, side: 'sell', bnb: 0.1, tok: 5e7, px: 2e-9, w: 'w3' }]);
  check('C2 ★净卖者（只卖不买，净持仓为负）不进分母 → 持仓占比仍 33.33', () => {
    const f = fa.buildFactorMap(TOKEN, T0 + 7000);
    assert.strictEqual(f.famousHoldSharePct, 33.33);
  });
  resetRosters();
}

console.log('D. 键域大小写 / 两位小数 / as-of 无关');
{
  const fa = newFA(['famous']); // 名单小写
  feed(fa, [
    { ts: T0 + 1000, side: 'buy', bnb: 1, tok: 1e8, px: 1e-8, w: 'FAMOUS' }, // tick 里大写
    { ts: T0 + 2000, side: 'buy', bnb: 3, tok: 3e8, px: 1e-8, w: 'w1' },
  ]);
  check('D1 tick 钱包大写、名单小写 → 命中（两侧 toLowerCase 对齐）：两键均 25', () => {
    const f = fa.buildFactorMap(TOKEN, T0 + 3000);
    assert.strictEqual(f.famousBuySharePct, 25); assert.strictEqual(f.famousHoldSharePct, 25);
  });
  resetRosters();
  const fa2 = newFA(['fa']);
  feed(fa2, [
    { ts: T0 + 1000, side: 'buy', bnb: 1, tok: 1e8, px: 1e-8, w: 'fa' },
    { ts: T0 + 2000, side: 'buy', bnb: 2, tok: 2e8, px: 1e-8, w: 'w1' },
    { ts: T0 + 3000, side: 'buy', bnb: 3, tok: 3e8, px: 1e-8, w: 'w2' },
  ]);
  check('D2 1÷6 = 16.67（两位小数）；as-of 传更晚的时刻不改变（累计量非窗口量）', () => {
    const a = fa2.buildFactorMap(TOKEN, T0 + 4000), b = fa2.buildFactorMap(TOKEN, T0 + 3600000);
    assert.strictEqual(a.famousBuySharePct, 16.67); assert.strictEqual(a.famousHoldSharePct, 16.67);
    assert.strictEqual(b.famousBuySharePct, 16.67); assert.strictEqual(b.famousHoldSharePct, 16.67);
  });
  resetRosters();
}

console.log('E. 条件串可用性（三防线认得 + 比较语义）');
{
  const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator'));
  const ev = new ConditionEvaluator();
  const fa = newFA(['fa']);
  feed(fa, [
    { ts: T0 + 1000, side: 'buy', bnb: 0.3, tok: 3e8, px: PX, w: 'fa' },
    { ts: T0 + 2000, side: 'buy', bnb: 0.3, tok: 3e8, px: PX, w: 'w1' },
    { ts: T0 + 3000, side: 'buy', bnb: 0.4, tok: 4e8, px: PX, w: 'w2' },
  ]);
  const f = fa.buildFactorMap(TOKEN, T0 + 4000);
  check('E1 validateCondition 认得两键（未知因子防线不报）', () => {
    const keys = new Set(new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} }).getFactorKeys());
    assert.ok(keys.has('famousBuySharePct') && keys.has('famousHoldSharePct'), 'getFactorKeys 探针没收键');
    for (const c of ['famousBuySharePct <= 20 AND famousHoldSharePct <= 20', 'famousBuySharePct > 20 OR famousHoldSharePct > 20']) {
      const v = ev.validateCondition(ev.parseCondition(c), keys);
      assert.ok(v.valid !== false && !(v.errors && v.errors.length), `校验失败: ${JSON.stringify(v)}`);
    }
    // 对照：键集外名字被防线拦下（证明上面两条不是恒过）
    const bad = ev.validateCondition(ev.parseCondition('famousBuySharePctX > 20'), keys);
    assert.ok(bad.valid === false || (bad.errors && bad.errors.length > 0), '未知因子没被拦');
  });
  check('E2 30% 占位：`<= 20` 假、`> 20` 真（极端控制的两个方向都可写）', () => {
    assert.strictEqual(f.famousBuySharePct, 30); assert.strictEqual(f.famousHoldSharePct, 30);
    assert.strictEqual(ev.evaluate(ev.parseCondition('famousBuySharePct <= 20'), f), false);
    assert.strictEqual(ev.evaluate(ev.parseCondition('famousBuySharePct > 20'), f), true);
    assert.strictEqual(ev.evaluate(ev.parseCondition('famousBuySharePct <= 20 AND famousHoldSharePct <= 20'), f), false);
  });
  resetRosters();
  const fa0 = newFA(null);
  const f0 = fa0.buildFactorMap(TOKEN, T0 + 500);
  check('E3 ★名单未加载（0）→ `> 20` 恒假=不拦（fail-open，与 famousCopyWalletCircPct 0 语义同侧）', () => {
    assert.strictEqual(ev.evaluate(ev.parseCondition('famousBuySharePct > 20 OR famousHoldSharePct > 20'), f0), false);
    assert.strictEqual(ev.evaluate(ev.parseCondition('famousBuySharePct <= 20 AND famousHoldSharePct <= 20'), f0), true);
  });
  resetRosters();
}

console.log('F. 源码锁（发射 + 公式口径；去掉任一处即失败）');
{
  const src = fs.readFileSync(FA_PATH, 'utf8');
  check('F1 因子表发射两键', () => {
    assert.ok(/famousBuySharePct,\s*famousHoldSharePct,/.test(src), '因子表缺发射');
  });
  check('F2 买额占比分子=_famousLifetimeBuyBnb、分母=state.totalBuyBnb（buyVolumeBnb 同源）', () => {
    assert.ok(/\(state\._famousLifetimeBuyBnb \|\| 0\) \/ state\.totalBuyBnb \* 100/.test(src), '买额占比公式被改');
    assert.ok(/buyVolumeBnb:\s*state\.totalBuyBnb,/.test(src), 'buyVolumeBnb 不再是 state.totalBuyBnb（口径分叉）');
  });
  check('F3 ★持仓占比分母=_posNetSum（T91a 同一个 Σ正净持仓），分子只累加正净持仓且名单命中', () => {
    assert.ok(/if \(_need\('famousHoldSharePct'\) && _posNetSum > 0\) \{\s*let _famousHoldNet = 0;\s*for \(const \[addr, v\] of state\._walletNetTokens\) \{\s*if \(v > 0 && _famousCopyWallets\.has\(addr\.toLowerCase\(\)\)\) _famousHoldNet \+= v;/.test(src), '持仓占比公式被改');
    assert.ok(/const _circDen = Math\.max\(state\._circTokens, _posNetSum\);/.test(src), '_posNetSum 不再是流通分母的 Σ正净持仓（口径分叉）');
  });
  check('F4 两键受名单启用守卫（名单未加载/空 → 不计算 → 0）', () => {
    assert.ok(/let famousBuySharePct = 0;\s*let famousHoldSharePct = 0;\s*if \(_famousCopyWallets && _famousCopyWallets\.size > 0\) \{/.test(src), '名单守卫被去掉（名单未加载时会除出 NaN/冒充）');
  });
}

console.log(`\n============================================================\nfamous 占比两键（T299 续五）单测：${passed} 通过，0 失败`);
