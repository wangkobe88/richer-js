#!/usr/bin/env node
// block-features.cjs 的自检（零 DB 零网络，临时目录里造 13 笔 tick 跑一遍真脚本）
//   ⚠首版事故现场：截止 tick 的倒序查找在命中后没有 break，cutIdx 一路被更早的 tick 覆盖 → 截止落到首笔、只取到 1 个块。
//   ⚠三版修正：块数自检从「必须相等」改为「差 ≥ 0」——tradedBlkCount 只数可靠价 tick 所在的块，只含小额 tick 的块不开块，差是小正数是正常的；
//     差 < 0 才是状态被清过（prune 复流后笔数从 0 重计）→ 不认。
//   ⚠二版事故现场（2026-12-11）：按「时刻 ≤ 信号时刻的最后一笔」截止，同秒后面的块（买点之后）被算进买点——
//     现行截止 = fire tick（因子表 sinceLaunchTrades 第 N 笔非尘 tick + 方向自检，asis.js）；本文件 s6 / s11 是现场反证：
//     信号时刻晚于 fire tick 所在秒，按时刻截会多取后面的块，现行只取到 fire tick。定位不到的各形状回落时刻截并如实标 asis。
'use strict';
const assert = require('assert');
const fs = require('fs'); const zlib = require('zlib'); const os = require('os'); const path = require('path');
const { execFileSync } = require('child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-')); const cache = path.join(dir, 'cache'); fs.mkdirSync(cache);
const T0 = Date.parse('2026-12-06T09:06:18Z'); const A = '0x' + 'a'.repeat(40); const ticks = []; let li = 0;
const W = ['0x' + '1'.repeat(40), '0x' + '2'.repeat(40), '0x' + '3'.repeat(40), '0x' + '4'.repeat(40)];
const push = (sec, bn, price, bnb, buy, wallet) => ticks.push({ token_address: A, trade_type: buy ? 'BUY' : 'SELL', price_bnb: price, bnb_amount: bnb, token_amount: 1, block_number: bn, block_time: new Date(T0 + sec * 1000).toISOString(), log_index: li++, price_outlier: false, platform: 'fourmeme', trader_address: wallet || W[0], sender_address: null });
push(0, 100, 1e-9, 0.5, true); push(0, 100, 1.1e-9, 0.0005, true); push(1, 101, 1.2e-9, 0.05, true); push(1, 102, 1.5e-9, 0.1, true);
push(2, 103, 1.4e-9, 0.2, false); push(2, 104, 1.6e-9, 0.0005, true); push(3, 105, 2e-9, 0.3, true); // 非尘第 5 笔
push(10, 200, 2e-9, 0.2, true, W[0]); push(10, 200, 2.1e-9, 0.05, true, W[1]);
push(11, 201, 2.2e-9, 0.1, true, W[2]); push(11, 201, 2.3e-9, 0.1, true, W[3]);
push(12, 202, 2.4e-9, 0.004, true, W[1]); push(12, 202, 2.5e-9, 0.3, true, W[0]);
fs.writeFileSync(path.join(cache, 'fourmeme.jsonl.gz'), zlib.gzipSync(ticks.map((t) => JSON.stringify(t)).join('\n') + '\n'));
const at = new Date(T0 + 2500).toISOString();
const MM = 'market_maker_regular_pit';
const audit = path.join(dir, 'audit.jsonl.gz');
// 非尘 tick（喂 FA 的）按链上序：li 0（块100 买）/ 2（块101 买）/ 3（块102 买）/ 4（块103 卖）/ 6（块105 买）/ 7 / 8 / 9 / 10 / 11（块202 买）
const at35 = new Date(T0 + 3500).toISOString(), at15 = new Date(T0 + 1500).toISOString(), at05 = new Date(T0 + 500).toISOString();
fs.writeFileSync(audit, zlib.gzipSync([
    { id: 's1', a: A, sym: 't', at, type: MM, pnl: -0.02, exec: true, oc: { entry: 1.4e-9 }, tf: { tokenAgeSec: 2.5 } }, // 因子表不带笔数 → 时刻截
    { id: 's2', a: A, sym: 't', at, type: 'steady_trend_climb', pnl: 0.01, exec: true },   // 类型不在筛选里
    { id: 's3', a: A, sym: 't', at: new Date(T0 + 9000).toISOString(), type: MM, pnl: 0.01, exec: true, oc: { entry: 2e-9 } }, // 截止在末笔：块 105 也取到
    { id: 's4', a: '0x' + 'b'.repeat(40), sym: 'u', at, type: MM, pnl: 0.01, exec: true }, // 没有 tick
    { id: 's5', a: A, sym: 't5', at: new Date(T0 + 13000).toISOString(), type: MM, pnl: 0.02, exec: true, oc: { entry: 2.5e-9 }, tf: {} }, // b2w 夹具
    // ── fire tick 定位 ──
    { id: 's6', a: A, sym: 't6', at: at35, type: MM, pnl: 0.01, exec: true, oc: { entry: 1.5e-9 }, tf: { sinceLaunchTrades: 3, anchorTickIsBuy: 1, tradedBlkCount: 3 } }, // ★现场反证：信号时刻 T0+3.5s（按时刻截会取到块 105），fire tick=第 3 笔（块 102 买）
    { id: 's7', a: A, sym: 't7', at: at35, type: MM, pnl: 0.01, exec: true, oc: { entry: 2e-9 }, tf: { sinceLaunchTrades: 3, anchorTickIsBuy: 0 } }, // 方向不符 → 不认，回落时刻截
    { id: 's8', a: A, sym: 't8', at: at15, type: MM, pnl: 0.01, exec: true, oc: { entry: 1.5e-9 }, tf: { sinceLaunchTrades: 99, anchorTickIsBuy: 1 } }, // 笔数多于缓存 → nofed，回落时刻截
    { id: 's9', a: A, sym: 't9', at: at35, type: MM, pnl: 0.01, exec: true, oc: { entry: 2e-9 }, tf: { sinceLaunchTrades: 4, anchorTickIsBuy: 0, tradedBlkCount: 9 } }, // 方向过但块数差 <0（状态被清过）→ 不认，回落时刻截
    { id: 's10', a: A, sym: 't10', at: at15, type: MM, pnl: 0.01, exec: true, oc: { entry: 1.5e-9 }, tf: { sinceLaunchTrades: 2.5, anchorTickIsBuy: 1 } }, // 非整数 → timecut
    { id: 's11', a: A, sym: 't11', at: at05, type: MM, pnl: 0.01, exec: true, oc: { entry: 2e-9 }, tf: { sinceLaunchTrades: 5, anchorTickIsBuy: 1, tradedBlkCount: 5 } }, // ★信号时刻早于 fire tick：定位到了就不看时刻
    { id: 's12', a: A, sym: 't12', at: at35, type: MM, pnl: 0.01, exec: true, oc: { entry: 1.4e-9 }, tf: { sinceLaunchTrades: 4, anchorTickIsBuy: 0, tradedBlkCount: 3 } }, // 方向过、块数差 +1（只含小额 tick 的块不开块）→ verified
].map((x) => JSON.stringify(x)).join('\n') + '\n'));
const out = path.join(dir, 'out.jsonl.gz');
const log = execFileSync('node', [path.join(__dirname, 'block-features.cjs'), audit, cache, out, '0.09', MM], { encoding: 'utf8' });
assert.match(log, /BLOCK_FEATURES_OK .*｜10 条｜无截止 tick 1｜入场价与审计不一致 0｜.*｜买点定位 timecut 4｜verified 3｜mismatch 1｜nofed 1｜prune_suspect 1/);
const recs = zlib.gunzipSync(fs.readFileSync(out)).toString().trim().split('\n').map((l) => JSON.parse(l));
assert.deepStrictEqual(recs.map((r) => r.id), ['s1', 's3', 's5', 's6', 's7', 's8', 's9', 's10', 's11', 's12']);
const sum = JSON.parse(fs.readFileSync(out + '.summary.json'));
assert.deepStrictEqual(sum.asis, { timecut: 4, verified: 3, mismatch: 1, nofed: 1, prune_suspect: 1 });
const r = recs[0];
assert.strictEqual(r.asis, 'timecut');
assert.strictEqual(r.entry, 1.4e-9); assert.strictEqual(r.cutBn, 104); assert.strictEqual(r.dust, 2); assert.strictEqual(r.used, 4); // 入场价=最后一笔非尘可靠价（块 104 那笔是尘 tick，FA 不喂、不更新现价）
assert.deepStrictEqual(r.blocks.map((b) => b[0]), [100, 101, 102, 103]); // 块 105 在截止之后不取；块 104 只有尘 tick=不成为块
assert.deepStrictEqual(r.blocks[0], [100, T0, 1e-9, 1e-9, 0.5, 0, 1, 0, 0.5, 1, 0.5, 1e-9, 1, 1, 1]); // 末两位 = 买入额 >=0.01 的买家数 / 其中 >=0.09 的买家数 // 同块第二笔是尘 tick：不计金额、不进价格；钱包数 1（≥0.01 的买家 1 个）、其中 ≥0.09 的 1 个
assert.deepStrictEqual(r.blocks[1], [101, T0 + 1000, 1.2e-9, 1.2e-9, 0.05, 0, 1, 0, 0, 0, 0.05, null, 0, 1, 0]); // 0.05 < 0.09：不算大额，过滤口径下整笔被剔（末价 null、保留 0 笔）；钱包：>=0.01 的 1 个、>=0.09 的 0 个
assert.deepStrictEqual(r.blocks[2], [102, T0 + 1000, 1.5e-9, 1.5e-9, 0.1, 0, 1, 0, 0.1, 1, 0.1, 1.5e-9, 1, 1, 1]);
assert.deepStrictEqual(r.blocks[3], [103, T0 + 2000, 1.4e-9, 1.4e-9, 0, 0.2, 0, 1, 0, 0, 0, 1.4e-9, 1, 0, 0]); // 卖出全留；没有买单 → 钱包数 0 / 0
assert.deepStrictEqual(r.tail, [[-2000, 1, 0.5, 1e-9, 100, 0], [-1000, 1, 0.1, 1.5e-9, 102, 3], [0, 0, 0.2, 1.4e-9, 103, 4]]); // 0.05 那笔与尘 tick 不在尾部
assert.deepStrictEqual(r.tailAll.slice(-3), [[-1000, 1, 0.05, 1.2e-9, 101, 2], [-1000, 1, 0.1, 1.5e-9, 102, 3], [0, 0, 0.2, 1.4e-9, 103, 4]]); // 全部非尘口径的尾部含 0.05 那笔小额买单、不含尘 tick
assert.strictEqual(r.tailAll.length, 4); // 截止前保留口径的最后几笔（相对截止 tick 的毫秒、买=1、额、价、块、logIndex）
assert.deepStrictEqual(recs[1].blocks.map((b) => b[0]), [100, 101, 102, 103, 105]); assert.strictEqual(recs[1].entry, 2e-9);
// b2w（s1）：买入块 100（0.5）/ 101（0.05）/ 102（0.1）各只有 1 个钱包；卖出不开块、尘买单不开块；块 102 在截止时还开着不计
//   → 已闭合 2 块、没有「≥2 钱包」块：三种口径都是 0
assert.deepStrictEqual(r.b2w, { raw: 0, bigV1: 0, bigV2: 0, closedBlocks: 2, n2Raw: 0, n2Big: 0, openBlock: 102, openWallets: 1, openBigWallets: 1 });
const r5 = recs[2];
assert.strictEqual(r5.b2w.closedBlocks, 6); // 已闭合买入块：100（0.5）/ 101（0.05）/ 102（0.1）/ 105（0.3）/ 200（0.2+0.05）/ 201（0.1+0.1）；块 202 开着不计（它的 0.004 不到 0.01 线、不开块也不闭块）
assert.strictEqual(r5.b2w.raw, +(100 * (0.25 + 0.2) / (0.5 + 0.05 + 0.1 + 0.3 + 0.25 + 0.2)).toFixed(2)); // 现行口径：块 200、201 都算「同块 ≥2 钱包」
assert.strictEqual(r5.b2w.n2Raw, 2);
assert.strictEqual(r5.b2w.bigV1, +(100 * 0.2 / (0.5 + 0.05 + 0.1 + 0.3 + 0.25 + 0.2)).toFixed(2)); // ★只数 >=0.09 的钱包：块 200 只剩 1 个钱包，不再计入分子
assert.strictEqual(r5.b2w.n2Big, 1);
assert.strictEqual(r5.b2w.bigV2, +(100 * 0.2 / (0.5 + 0.1 + 0.3 + 0.2 + 0.2)).toFixed(2)); // 分子分母都只算 >=0.09 的买入额（已闭合块）：0.2 / 1.3
assert.deepStrictEqual(r5.blocks.slice(-3).map((b) => [b[13], b[14]]), [[2, 1], [2, 2], [1, 1]]); // 每块：>=0.01 的买家数 / 其中 >=0.09 的买家数（块 202 的 0.004 不到 0.01 线不算钱包）
assert.strictEqual(r5.b2w.openBlock, 202);
// ── fire tick 定位 ──
const [s6, s7, s8, s9, s10, s11, s12] = recs.slice(3);
assert.strictEqual(s6.asis, 'verified'); assert.deepStrictEqual(s6.fire, [102, 3, 1, 0.1, 1.5e-9]); // [块号, log序, 1买0卖, 额度, 价]
assert.deepStrictEqual(s6.blocks.map((b) => b[0]), [100, 101, 102]); assert.strictEqual(s6.entry, 1.5e-9); assert.strictEqual(s6.cutBn, 102);
assert.deepStrictEqual(s6.tailAll.slice(-1)[0], [0, 1, 0.1, 1.5e-9, 102, 3]); // ★末笔=fire tick 本身；块 103 的卖出、块 105 的买入都在它之后=不取（按信号时刻 T0+3.5s 截会取到块 105）
assert.strictEqual(s6.b2w.openBlock, 102);
// 事故现场反证：同一条信号按时刻截（把笔数拿掉）会多取 2 个块
const r7 = recs[4];
assert.strictEqual(s7.asis, 'mismatch'); assert.deepStrictEqual(s7.blocks.map((b) => b[0]), [100, 101, 102, 103, 105]); assert.strictEqual(s7.entry, 2e-9); // 回落时刻截
assert.strictEqual(r7.asis, 'mismatch');
assert.strictEqual(s8.asis, 'nofed'); assert.deepStrictEqual(s8.blocks.map((b) => b[0]), [100, 101, 102]); assert.strictEqual(s8.cutBn, 102); // 回落时刻截：时刻 T0+1.5s
assert.strictEqual(s9.asis, 'prune_suspect'); assert.deepStrictEqual(s9.blocks.map((b) => b[0]), [100, 101, 102, 103, 105]); assert.strictEqual(s9.entry, 2e-9); // 回落时刻截
assert.strictEqual(s12.asis, 'verified'); assert.deepStrictEqual(s12.fire, [103, 4, 0, 0.2, 1.4e-9]); assert.deepStrictEqual(s12.blocks.map((b) => b[0]), [100, 101, 102, 103]); assert.strictEqual(s12.entry, 1.4e-9);
assert.strictEqual(s10.asis, 'timecut'); assert.deepStrictEqual(s10.blocks.map((b) => b[0]), [100, 101, 102]);
assert.strictEqual(s11.asis, 'verified'); assert.deepStrictEqual(s11.fire, [105, 6, 1, 0.3, 2e-9]); assert.deepStrictEqual(s11.blocks.map((b) => b[0]), [100, 101, 102, 103, 105]); // ★信号时刻 T0+0.5s 早于 fire tick，定位到了就不看时刻
// asis.js 纯函数：方向缺席不设防（只认笔数）；笔数 0 / 负 / 因子表 null → timecut
const { locateFire } = require('./asis.js');
const arr = ticks.map((t, i) => ({ ms: Date.parse(t.block_time), p: t.price_bnb, out: false, bn: t.block_number, li: i, bnb: t.bnb_amount, buy: t.trade_type === 'BUY' }));
const l = locateFire(arr, { sinceLaunchTrades: 4 });
assert.strictEqual(l.asis, 'verified'); assert.deepStrictEqual([l.fire.bn, l.fire.buy], [103, false]); assert.strictEqual(l.blkDiff, null); // 没有 tradedBlkCount → 块数自检不做
assert.strictEqual(locateFire(arr, { sinceLaunchTrades: 4, tradedBlkCount: 4 }).blkDiff, 0); // 前 4 笔落在 4 个块里
assert.strictEqual(locateFire(arr, { sinceLaunchTrades: 4, tradedBlkCount: 3 }).asis, 'verified'); assert.strictEqual(locateFire(arr, { sinceLaunchTrades: 4, tradedBlkCount: 3 }).blkDiff, 1); // 块数差 +1：正常
assert.strictEqual(locateFire(arr, { sinceLaunchTrades: 4, tradedBlkCount: 5 }).asis, 'prune_suspect'); assert.strictEqual(locateFire(arr, { sinceLaunchTrades: 4, tradedBlkCount: 5 }).fire, null); // 块数差 <0：不认
for (const bad of [null, {}, { sinceLaunchTrades: 0 }, { sinceLaunchTrades: -3 }, { sinceLaunchTrades: NaN }, { sinceLaunchTrades: '4' }]) assert.strictEqual(locateFire(arr, bad).asis, 'timecut');
assert.strictEqual(locateFire(null, { sinceLaunchTrades: 1 }).asis, 'timecut');
fs.rmSync(dir, { recursive: true, force: true });
console.log('BLOCK_FEATURES_SELFTEST_OK');
