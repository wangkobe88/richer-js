#!/usr/bin/env node
// M2-T9 182 真实窗口 JS↔Rust 回测输出导出（DB 行 → compare.cjs --module backtest 输入）。
//
// 零隐藏放宽：直接导出回测实验落库行（仅剥 `experiment_id`，因为对拍两侧是
// 两个独立实验行）与日志中的确定性 metrics；随机 id / wall-clock 字段原样保留，
// 由 `compare.cjs --module backtest` 在 exact 模式如实报差异，或由调用方显式
// `--ignore-volatile` 做诊断对比（不得冒充 exact）。
//
// 用法（在 182 目标工作树根目录；依赖 dbManager service key）：
//   node scripts/rust-parity/export-backtest-parity.cjs \
//     --exp <experimentId> --out /tmp/m2parity/exp.json [--log <run.out|experiment-*.log>]
//
// 输出 top-level sections（compare-backtest 约定）：
//   experimentStats / signals / trades / snapshots / tokenRows / tokenStatuses /
//   perToken / experimentsWrites / metrics / observation
'use strict';

const fs = require('fs');
const path = require('path');

function parseArgs(argv) {
    const o = { exp: null, out: null, log: null };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const take = () => {
            if (i + 1 >= argv.length) throw new Error(`缺参数值: ${a}`);
            return argv[++i];
        };
        if (a === '--exp') o.exp = take();
        else if (a === '--out') o.out = take();
        else if (a === '--log') o.log = take();
        else if (a === '--help' || a === '-h') {
            console.log('用法: node scripts/rust-parity/export-backtest-parity.cjs --exp <id> --out <json> [--log <logfile>]');
            process.exit(0);
        } else if (a === '--json') {
            // accepted for symmetry; output is always JSON
        } else {
            throw new Error(`未知参数: ${a}`);
        }
    }
    if (!o.exp || !o.out) throw new Error('--exp 与 --out 必填');
    return o;
}

const PAGE = 1000; // Supabase PostgREST max rows per request

async function fetchAll(db, table, experimentId, orderCols) {
    const rows = [];
    for (let from = 0; ; from += PAGE) {
        let q = db.from(table).select('*').eq('experiment_id', experimentId);
        for (const [col, asc] of orderCols) q = q.order(col, { ascending: asc });
        const { data, error } = await q.range(from, from + PAGE - 1);
        if (error) throw new Error(`${table} 分页读取失败 (from=${from}): ${error.message}`);
        const page = data || [];
        rows.push(...page);
        if (page.length < PAGE) break;
        if (from > PAGE * 500) throw new Error(`${table} 分页超过上限`);
    }
    return rows;
}

function stripField(rows, field) {
    for (const r of rows) if (Object.prototype.hasOwnProperty.call(r, field)) delete r[field];
    return rows;
}

function sortKeys(v) {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v && typeof v === 'object') {
        const out = {};
        for (const k of Object.keys(v).sort()) out[k] = sortKeys(v[k]);
        return out;
    }
    return v;
}

function canonicalRow(row, omit) {
    const o = {};
    for (const k of Object.keys(row).sort()) {
        if (omit.includes(k)) continue;
        o[k] = row[k];
    }
    return JSON.stringify(sortKeys(o));
}

function sortRows(rows, keyFn) {
    rows.sort((a, b) => {
        const ka = keyFn(a);
        const kb = keyFn(b);
        for (let i = 0; i < ka.length; i++) {
            const x = ka[i];
            const y = kb[i];
            if (x === y) continue;
            if (typeof x === 'number' && typeof y === 'number') return x - y;
            return String(x) < String(y) ? -1 : 1;
        }
        return 0;
    });
    return rows;
}

function parseReplayMetrics(logText) {
    const lines = logText.split('\n');
    let line = null;
    for (let i = lines.length - 1; i >= 0; i--) {
        if (lines[i].includes('回放完成，耗时')) { line = lines[i]; break; }
    }
    if (!line) return { metrics: null, observation: null, replayLine: null };
    const m = line.match(
        /回放完成，耗时 (\d+)ms \| 初始 ([\d.]+) → 最终 ([\d.]+) BNB \| 收益 ([+-]?[\d.]+) \(([+-]?[\d.]+)%\) \| 信号 (\d+)\/(\d+) \| 交易 (\d+)（成功 (\d+) 失败 (\d+)）\| debounceFired=(\d+) \| narrativeBlocked=(\d+) \| memCacheHit=(\d+) \| earlyReplayHit=(\d+) \| preFilterSkipped=(\d+) \| faPruned=(\d+) \| 事件循环让出=(\d+)次\(最长占用(\d+)ms\)/
    );
    if (!m) {
        return { metrics: null, observation: null, replayLine: line.trim() };
    }
    const n = (i) => Number(m[i]);
    const metrics = {
        initialBalance: n(2),
        finalBalance: n(3),
        profitBnb: n(4),
        profitPct: n(5),
        signalCount: n(6),
        signalExecuted: n(7),
        tradesTotal: n(8),
        tradesSuccess: n(9),
        tradesFailed: n(10),
        debounceFired: n(11),
        narrativeBlocked: n(12),
        memCacheHit: n(13),
        earlyReplayHit: n(14),
        preFilterSkipped: n(15),
        faPruned: n(16),
    };
    const observation = {
        durationMs: n(1),
        replayYields: n(17),
        maxYieldMs: n(18),
    };
    return { metrics, observation, replayLine: line.trim() };
}

function buildPerToken(trades) {
    const map = new Map();
    for (const t of trades) {
        const addr = t.token_address;
        if (!addr) continue;
        let e = map.get(addr);
        if (!e) {
            e = {
                token_address: addr,
                token_symbol: t.token_symbol || null,
                tradeCount: 0,
                buyCount: 0,
                sellCount: 0,
                buyBnb: 0,
                sellBnb: 0,
                successCount: 0,
                failedCount: 0,
                firstTradeAt: null,
                lastTradeAt: null,
            };
            map.set(addr, e);
        }
        e.tradeCount++;
        if (t.trade_direction === 'buy') {
            e.buyCount++;
            e.buyBnb += Number(t.input_amount) || 0;
        } else if (t.trade_direction === 'sell') {
            e.sellCount++;
            e.sellBnb += Number(t.output_amount) || 0;
        }
        if (t.success === true || t.trade_status === 'success') e.successCount++;
        else e.failedCount++;
        if (t.created_at) {
            if (e.firstTradeAt === null || String(t.created_at) < String(e.firstTradeAt)) e.firstTradeAt = t.created_at;
            if (e.lastTradeAt === null || String(t.created_at) > String(e.lastTradeAt)) e.lastTradeAt = t.created_at;
        }
    }
    const out = [];
    for (const e of map.values()) {
        e.netBnb = e.sellBnb - e.buyBnb;
        out.push(e);
    }
    sortRows(out, (r) => [r.token_address]);
    return out;
}

// Volatile columns are excluded only from the tie-break sort key (stability), never
// from the exported rows.
const SORT_OMIT = ['id', 'experiment_id', 'signal_id', 'executed_at', 'created_at', 'updated_at', 'stopped_at'];

async function main() {
    const args = parseArgs(process.argv.slice(2));
    // Resolve repo root from this script (scripts/rust-parity/../..).
    const ROOT = path.resolve(__dirname, '..', '..');
    process.chdir(ROOT);
    require('dotenv').config({ path: path.join(ROOT, 'config/.env') });
    const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
    const db = dbManager.getClient();

    const { data: expRows, error: eErr } = await db
        .from('experiments')
        .select('id,experiment_name,status,trading_mode,stats,started_at,stopped_at,updated_at')
        .eq('id', args.exp)
        .limit(1);
    if (eErr) throw new Error(`读取实验失败: ${eErr.message}`);
    if (!expRows || !expRows.length) throw new Error(`实验不存在: ${args.exp}`);
    const exp = expRows[0];

    const signals = await fetchAll(db, 'strategy_signals', args.exp, [['created_at', true], ['id', true]]);
    const trades = await fetchAll(db, 'trades', args.exp, [['created_at', true], ['id', true]]);
    const snapshots = await fetchAll(db, 'portfolio_snapshots', args.exp, [['snapshot_time', true], ['id', true]]);
    const tokenRows = await fetchAll(db, 'experiment_tokens', args.exp, [['token_address', true]]);

    stripField(signals, 'experiment_id');
    stripField(trades, 'experiment_id');
    stripField(snapshots, 'experiment_id');
    stripField(tokenRows, 'experiment_id');

    sortRows(signals, (r) => [
        String(r.created_at || ''), String(r.token_address || ''), String(r.signal_type || ''),
        String(r.action || ''), String(r.reason || ''),
        canonicalRow(r, ['id', 'executed_at']),
    ]);
    sortRows(trades, (r) => [
        String(r.created_at || ''), String(r.token_address || ''), String(r.trade_direction || ''),
        Number(r.input_amount) || 0, Number(r.output_amount) || 0, canonicalRow(r, SORT_OMIT),
    ]);
    sortRows(snapshots, (r) => [
        String(r.snapshot_time || ''), Number(r.total_value) || 0, Number(r.positions_count) || 0,
        canonicalRow(r, ['id', 'created_at']),
    ]);
    sortRows(tokenRows, (r) => [String(r.token_address || '')]);

    const tokenStatuses = tokenRows
        .map((r) => ({ token_address: r.token_address, status: r.status }))
        .sort((a, b) => (String(a.token_address) < String(b.token_address) ? -1 : String(a.token_address) > String(b.token_address) ? 1 : 0));

    const perToken = buildPerToken(trades);

    let metrics = null;
    let observation = null;
    let replayLine = null;
    if (args.log) {
        const text = fs.readFileSync(args.log, 'utf8');
        const parsed = parseReplayMetrics(text);
        metrics = parsed.metrics;
        observation = parsed.observation;
        replayLine = parsed.replayLine;
    }

    const out = {
        experimentStats: exp.stats || {},
        signals,
        trades,
        snapshots,
        tokenRows,
        tokenStatuses,
        perToken,
        experimentsWrites: [{ status: exp.status, stopped_at: exp.stopped_at, stats: exp.stats || {} }],
    };
    if (metrics) out.metrics = metrics;
    if (observation) out.observation = observation;

    fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
    fs.writeFileSync(args.out, JSON.stringify(out));

    const bytes = fs.statSync(args.out).size;
    console.log(JSON.stringify({
        ok: true,
        experimentId: exp.id,
        experimentName: exp.experiment_name,
        status: exp.status,
        tradingMode: exp.trading_mode,
        out: args.out,
        bytes,
        counts: {
            signals: signals.length,
            trades: trades.length,
            snapshots: snapshots.length,
            tokenRows: tokenRows.length,
            tokenStatuses: tokenStatuses.length,
            perToken: perToken.length,
        },
        experimentStats: exp.stats || {},
        metrics,
        observation,
        replayLine,
    }));
}

main().catch((e) => {
    console.error(`FATAL: ${e && e.message ? e.message : e}`);
    process.exit(1);
});
