#!/usr/bin/env node
// block-features.cjs 的自检（零 DB 零网络，临时目录里造 7 笔 tick 跑一遍真脚本）
//   ⚠首版事故现场：截止 tick 的倒序查找在命中后没有 break，cutIdx 一路被更早的 tick 覆盖 → 截止落到首笔、只取到 1 个块。
'use strict';
const assert = require('assert');
const fs = require('fs'); const zlib = require('zlib'); const os = require('os'); const path = require('path');
const { execFileSync } = require('child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-')); const cache = path.join(dir, 'cache'); fs.mkdirSync(cache);
const T0 = Date.parse('2026-12-06T09:06:18Z'); const A = '0x' + 'a'.repeat(40); const ticks = []; let li = 0;
const push = (sec, bn, price, bnb, buy) => ticks.push({ token_address: A, trade_type: buy ? 'BUY' : 'SELL', price_bnb: price, bnb_amount: bnb, token_amount: 1, block_number: bn, block_time: new Date(T0 + sec * 1000).toISOString(), log_index: li++, price_outlier: false, platform: 'fourmeme' });
push(0, 100, 1e-9, 0.5, true); push(0, 100, 1.1e-9, 0.0005, true); push(1, 101, 1.2e-9, 0.05, true); push(1, 102, 1.5e-9, 0.1, true);
push(2, 103, 1.4e-9, 0.2, false); push(2, 104, 1.6e-9, 0.0005, true); push(3, 105, 2e-9, 0.3, true); // 最后这笔在信号时刻之后
fs.writeFileSync(path.join(cache, 'fourmeme.jsonl.gz'), zlib.gzipSync(ticks.map((t) => JSON.stringify(t)).join('\n') + '\n'));
const at = new Date(T0 + 2500).toISOString();
const audit = path.join(dir, 'audit.jsonl.gz');
fs.writeFileSync(audit, zlib.gzipSync([
    { id: 's1', a: A, sym: 't', at, type: 'market_maker_regular_pit', pnl: -0.02, exec: true, oc: { entry: 1.6e-9 }, tf: { tokenAgeSec: 2.5 } },
    { id: 's2', a: A, sym: 't', at, type: 'steady_trend_climb', pnl: 0.01, exec: true },   // 类型不在筛选里
    { id: 's3', a: A, sym: 't', at: new Date(T0 + 9000).toISOString(), type: 'market_maker_regular_pit', pnl: 0.01, exec: true, oc: { entry: 2e-9 } }, // 截止在末笔：块 105 也取到
    { id: 's4', a: '0x' + 'b'.repeat(40), sym: 'u', at, type: 'market_maker_regular_pit', pnl: 0.01, exec: true }, // 没有 tick
].map((x) => JSON.stringify(x)).join('\n') + '\n'));
const out = path.join(dir, 'out.jsonl.gz');
const log = execFileSync('node', [path.join(__dirname, 'block-features.cjs'), audit, cache, out, '0.09', 'market_maker_regular_pit'], { encoding: 'utf8' });
assert.match(log, /BLOCK_FEATURES_OK .*｜2 条｜无截止 tick 1｜入场价与审计不一致 0/);
const recs = zlib.gunzipSync(fs.readFileSync(out)).toString().trim().split('\n').map((l) => JSON.parse(l));
assert.deepStrictEqual(recs.map((r) => r.id), ['s1', 's3']);
const r = recs[0];
assert.strictEqual(r.entry, 1.6e-9); assert.strictEqual(r.cutBn, 104); assert.strictEqual(r.dust, 2); assert.strictEqual(r.used, 4);
assert.deepStrictEqual(r.blocks.map((b) => b[0]), [100, 101, 102, 103]); // 块 105 在截止之后不取；块 104 只有尘 tick=不成为块
assert.deepStrictEqual(r.blocks[0], [100, T0, 1e-9, 1e-9, 0.5, 0, 1, 0, 0.5, 1, 0.5, 1e-9, 1]); // 同块第二笔是尘 tick：不计金额、不进价格
assert.deepStrictEqual(r.blocks[1], [101, T0 + 1000, 1.2e-9, 1.2e-9, 0.05, 0, 1, 0, 0, 0, 0.05, null, 0]); // 0.05 < 0.09：不算大额，过滤口径下整笔被剔（末价 null、保留 0 笔）
assert.deepStrictEqual(r.blocks[2], [102, T0 + 1000, 1.5e-9, 1.5e-9, 0.1, 0, 1, 0, 0.1, 1, 0.1, 1.5e-9, 1]);
assert.deepStrictEqual(r.blocks[3], [103, T0 + 2000, 1.4e-9, 1.4e-9, 0, 0.2, 0, 1, 0, 0, 0, 1.4e-9, 1]); // 卖出全留
assert.deepStrictEqual(r.tail, [[-2000, 1, 0.5, 1e-9, 100, 0], [-1000, 1, 0.1, 1.5e-9, 102, 3], [0, 0, 0.2, 1.4e-9, 103, 4]]); // 0.05 那笔与尘 tick 不在尾部
assert.deepStrictEqual(r.tailAll.slice(-3), [[-1000, 1, 0.05, 1.2e-9, 101, 2], [-1000, 1, 0.1, 1.5e-9, 102, 3], [0, 0, 0.2, 1.4e-9, 103, 4]]); // 全部非尘口径的尾部含 0.05 那笔小额买单、不含尘 tick
assert.strictEqual(r.tailAll.length, 4); // 截止前保留口径的最后几笔（相对截止 tick 的毫秒、买=1、额、价、块、logIndex）
assert.deepStrictEqual(recs[1].blocks.map((b) => b[0]), [100, 101, 102, 103, 105]); assert.strictEqual(recs[1].entry, 2e-9);
fs.rmSync(dir, { recursive: true, force: true });
console.log('BLOCK_FEATURES_SELFTEST_OK');
