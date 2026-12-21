#!/usr/bin/env node
// exp-cleanup.cjs 纯函数单测（零 DB 零网络）：候选筛选 / 参数解析 / 分块 / 瞬时错误分类 / 限流与并发池 / md5。
'use strict';
const assert = require('assert');
const path = require('path');
const { selectCandidates, md5Hex, chunkArray, isTransientError, createLimiter, runPool, parseArgs } = require(path.join(__dirname, '..', 'scripts', 'exp-cleanup.cjs'));
process.exitCode = 1;

// A. selectCandidates：before 边界（严格小于）+ 仅 backtest + match 忽略大小写 + keep 显式保留 + 非回测进 keep
{
    const rows = [
        { id: 'a', experiment_name: 't1-w0', trading_mode: 'backtest', created_at: '2026-12-20T01:00:00+00:00' },
        { id: 'b', experiment_name: 't1-w1', trading_mode: 'backtest', created_at: '2026-12-20T02:00:00+00:00' },
        { id: 'c', experiment_name: 't1-w2', trading_mode: 'backtest', created_at: '2026-12-20T03:00:00+00:00' }, // == 边界 → 保留
        { id: 'd', experiment_name: 't2-w0', trading_mode: 'backtest', created_at: '2026-12-20T01:30:00+00:00' },
        { id: 'e', experiment_name: 'live-x', trading_mode: 'live', created_at: '2026-12-19T00:00:00+00:00' },
        { id: 'f', experiment_name: 't1-virtual', trading_mode: 'virtual', created_at: '2026-12-20T01:00:00+00:00' },
    ];
    const r = selectCandidates(rows, { beforeCreatedAt: '2026-12-20T03:00:00+00:00', match: '^T1', keep: ['b', 'zzz'] });
    assert.deepStrictEqual(r.candidates.map((x) => x.id), ['a']);
    assert.deepStrictEqual(r.keep.map((x) => x.id).sort(), ['b', 'c', 'd', 'e', 'f', 'zzz']);
    assert.deepStrictEqual(r.matchedButKept.map((x) => x.id), ['b']);
    // match 过滤：t2 不匹配
    const r2 = selectCandidates(rows, { beforeCreatedAt: '2026-12-20T05:00:00+00:00', match: 't2' });
    assert.deepStrictEqual(r2.candidates.map((x) => x.id), ['d']);
    // 无 before：全部 backtest 候选
    const r3 = selectCandidates(rows, { match: '.' });
    assert.deepStrictEqual(r3.candidates.map((x) => x.id).sort(), ['a', 'b', 'c', 'd']);
    // created_at 缺失：不入选（宁可不删）
    const r4 = selectCandidates([{ id: 'x', experiment_name: 't', trading_mode: 'backtest', created_at: null }], { beforeCreatedAt: '2026-12-20T03:00:00+00:00' });
    assert.deepStrictEqual(r4.candidates, []);
    // 非法 created_at 边界 throw
    assert.throws(() => selectCandidates(rows, { beforeCreatedAt: 'not-a-date' }), /beforeCreatedAt/);
}

// B. parseArgs：缺省值 / 必填校验 / batch 上限 / 未知参数
{
    const o = parseArgs(['--before', 'exp-id', '--keep', 'k1, k2 ,', '--commit', '--skip-derived']);
    assert.strictEqual(o.before, 'exp-id');
    assert.deepStrictEqual(o.keep, ['k1', 'k2']);
    assert.strictEqual(o.commit, true);
    assert.strictEqual(o.skipDerived, true);
    assert.strictEqual(o.concurrency, 8);
    assert.strictEqual(o.httpConcurrency, 24);
    assert.strictEqual(o.batch, 400);
    assert.strictEqual(parseArgs(['--help']).help, true);
    assert.throws(() => parseArgs([]), /须给/);
    assert.throws(() => parseArgs(['--before', 'x', '--batch', '401']), /batch/);
    assert.throws(() => parseArgs(['--before', 'x', '--concurrency', '0']), /concurrency/);
    assert.throws(() => parseArgs(['--before', 'x', '--bogus']), /未知参数/);
    assert.throws(() => parseArgs(['--before']), /缺参数值/);
}

// C. chunkArray：边界（整除/余数/空/非法 size 归一）
{
    assert.deepStrictEqual(chunkArray([1, 2, 3, 4, 5, 6, 7], 3), [[1, 2, 3], [4, 5, 6], [7]]);
    assert.deepStrictEqual(chunkArray([], 400), []);
    assert.deepStrictEqual(chunkArray([1, 2], 1), [[1], [2]]);
    assert.deepStrictEqual(chunkArray([1, 2], 0), [[1], [2]]);
}

// D. isTransientError：瞬时网络/DB 抖动重试；逻辑错误不重试
{
    for (const m of ['fetch failed', '请求超时（超过 72 秒）', '503 Service Unavailable', 'PGRST002 Could not query the database for the schema cache', 'canceling statement due to statement timeout', 'deadlock detected', 'ERROR: 40P01: deadlock detected', 'ECONNRESET', 'socket hang up']) {
        assert.strictEqual(isTransientError(m), true, '应判瞬时: ' + m);
    }
    for (const m of ['Bad Request', 'invalid input syntax for type uuid', 'duplicate key value violates unique constraint', 'permission denied']) {
        assert.strictEqual(isTransientError(m), false, '不应判瞬时: ' + m);
    }
    assert.strictEqual(isTransientError(new Error('fetch failed')), true);
    assert.strictEqual(isTransientError(''), true);
    assert.strictEqual(isTransientError({ message: '' }), true);
    assert.strictEqual(isTransientError('{"message":""}'), true);
    assert.strictEqual(isTransientError('experiment_tokens readback #0: {"message":""}'), true);
}

// E. createLimiter：在途数不超过上限，且全部完成
(async () => {
    const limit = createLimiter(3);
    let active = 0, peak = 0, done = 0;
    await Promise.all(Array.from({ length: 20 }, () => new Promise((resolve, reject) => {
        const schedule = () => limit(async () => {
            active++; peak = Math.max(peak, active);
            await new Promise((r) => setTimeout(r, 5));
            active--; done++;
        }).then(resolve, reject);
        schedule();
    })));
    assert.strictEqual(done, 20);
    assert.ok(peak <= 3, 'peak=' + peak);
    assert.ok(peak >= 2, '应实际并发，peak=' + peak);

    // F. runPool：结果按输入顺序回填 + 并发上限 + 异常向调用方抛出
    let active2 = 0, peak2 = 0;
    const res = await runPool([1, 2, 3, 4, 5], 2, async (x) => {
        active2++; peak2 = Math.max(peak2, active2);
        await new Promise((r) => setTimeout(r, x === 1 ? 15 : 2));
        active2--;
        return x * 10;
    });
    assert.deepStrictEqual(res, [10, 20, 30, 40, 50]);
    assert.ok(peak2 <= 2, 'peak2=' + peak2);
    await assert.rejects(() => runPool([1, 2], 2, async (x) => { if (x === 2) throw new Error('boom'); return x; }), /boom/);

    // G. md5Hex 与标准向量一致（与 md5sum 一致）
    assert.strictEqual(md5Hex(Buffer.from('abc')), '900150983cd24fb0d6963f7d28e17f72');

    console.log('PASS _test_exp_cleanup_tool');
    process.exitCode = 0;
})().catch((e) => { console.error(e); process.exitCode = 1; });
