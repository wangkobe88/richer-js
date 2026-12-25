#!/usr/bin/env node
// 回测实验删除一体化工具（替代 exp-cleanup-{list,archive,delete,readback} 四步手工流程；原四脚本保留可单独用）。
//
// 一条命令完成：候选清单（只读）→ 归档（整行含 config + md5）→ 派生数据导出（round-pnl / tokens，可 --skip-derived）
//   → 并发级联删除 → 独立回读。缺省 dry-run（只读清单+安全核对）；写库必须显式 --commit。
//
// 用法（182 跑；RJ_ROOT=<工作树>）：
//   node scripts/exp-cleanup.cjs --before <experimentId> [--match <正则>] [--keep <id,id,…>]
//        [--archive-dir <目录>] [--concurrency 8] [--http-concurrency 24] [--batch 400]
//        [--derived-concurrency 6] [--skip-derived] [--list <step1.json>] [--commit]
//   --before <id>    边界：清理 created_at 早于该实验的全部 backtest（目标实验本身与之后的实验自动保留）
//   --match <正则>   实验名过滤（忽略大小写，与 --before 取交集）
//   --keep <ids>     额外显式保留（不许与候选集相交）
//   --list <json>    复用既有清单（断点续跑用；已归档/已导出/已删除的自动跳过）
//   --commit         执行写库（缺省只读清单）
//   --skip-derived   跳过分类型盈亏+逐票明细导出（最快路径；归档整行仍做）
//   --concurrency    同时删除的实验数（缺省 8）；--http-concurrency 全局在途 DB 请求上限（缺省 24）
//   --batch          uuid `.in()` 每批行数（缺省 400；1000 ≈ 40KB URL 超长会 400 Bad Request）
//   --derived-concurrency 派生数据导出并发子进程数（缺省 6）
//
// 安全断言（任一不过即中止/不写库）：
//   候选全部 backtest 且非 running/initializing；wss_price_ticks 归属 0 行；无候选实验的引擎进程；
//   归档在位且行集=候选集（md5 打印/写入）；删除前按 id 精确断言；删除后独立回读 11 张子表残留与悬空引用。
//
// 提速要点：实验级 worker 池 + 同实验三张子表并行 + 单表 select 1000/删 400 且批内并行 + 全局 HTTP 信号量限流
//   + 瞬时错误（fetch failed / 5xx / PGRST002 / statement timeout）指数退避重试；可重入。
'use strict';
if (require.main === module) {
  const { runToolDispatch } = require('./lib/richer-tool-dispatch.cjs');
  const _dispatch = runToolDispatch({
    name: 'exp-cleanup',
    wt: require('path').join(__dirname, '..'),
    argv: process.argv.slice(2),
    rustArgs: (args) => ['exp-cleanup', ...args],
  });
  if (_dispatch.handled) process.exit(_dispatch.exitCode);
}
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const CHILDREN = [
    ['strategy_signals', 400],
    ['trades', 400],
    ['experiment_tokens', 400],
];
const READBACK_TABLES = [
    'strategy_signals', 'trades', 'experiment_tokens', 'token_holders', 'early_participant_trades',
    'experiment_events', 'portfolio_snapshots', 'experiment_time_series_data',
    'token_position_analyses', 'narrative_analysis_rounds', 'wss_price_ticks',
];
const SELECT_PAGE = 1000;
const mkLog = () => { };

function md5Hex(buf) { return crypto.createHash('md5').update(buf).digest('hex'); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function chunkArray(arr, size) {
    const n = Math.max(1, Math.floor(size) || 1);
    const out = [];
    for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
    return out;
}

/** 候选筛选（纯函数）：backtest 且 created_at < beforeCreatedAt（若给），名字匹配 match（若给），去掉 keep。 */
function selectCandidates(allRows, opts) {
    const match = opts.match ? new RegExp(opts.match, 'i') : null;
    const keepExplicit = new Set(opts.keep || []);
    const targetMs = opts.beforeCreatedAt ? Date.parse(opts.beforeCreatedAt) : null;
    if (opts.beforeCreatedAt && !Number.isFinite(targetMs)) throw new Error('beforeCreatedAt 非法：' + opts.beforeCreatedAt);
    const candidates = [];
    const keep = [];
    const kept = [];
    for (const r of allRows) {
        let isCand = String(r.trading_mode) === 'backtest';
        if (isCand && targetMs !== null) isCand = Number.isFinite(Date.parse(r.created_at)) && Date.parse(r.created_at) < targetMs;
        if (isCand && match) isCand = match.test(String(r.experiment_name || '').trim());
        if (isCand && keepExplicit.has(r.id)) { isCand = false; kept.push(r); }
        if (isCand) candidates.push(r); else keep.push(r);
    }
    // 显式 keep 若不在库里也要出现在 keep（readback 会报 ★不在库）
    const present = new Set(allRows.map((r) => r.id));
    for (const id of keepExplicit) if (!present.has(id)) keep.push({ id, experiment_name: '（不在库）' });
    return { candidates, keep, matchedButKept: kept };
}

const TRANSIENT_RE = /fetch failed|请求超时|timed out|timeout|aborted|ECONN|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket|network|502|503|504|PGRST002|schema cache|statement timeout|deadlock detected|40P01|could not serialize|40001|lock timeout|other side closed|terminated|\{\"message\":\s*\"\"\}/i;
function isTransientError(err) {
    const raw = err && typeof err === 'object' && 'message' in err ? err.message : err;
    const m = String(raw == null ? '' : raw).trim();
    if (!m) return true; // 空 error message（网关 5xx/瞬时断连常见）按瞬时重试
    if (/^\{"message":\s*""\}$/.test(m)) return true; // PostgREST 空 message 错误体
    return TRANSIENT_RE.test(m);
}

/** 全局在途请求上限（信号量）。 */
function createLimiter(max) {
    const cap = Math.max(1, Math.floor(max) || 1);
    let active = 0;
    const queue = [];
    const pump = () => {
        while (active < cap && queue.length) {
            const job = queue.shift();
            active++;
            Promise.resolve().then(job.fn).then(
                (v) => { active--; job.resolve(v); pump(); },
                (e) => { active--; job.reject(e); pump(); },
            );
        }
    };
    return (fn) => new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); pump(); });
}

/** 通用并发池：items 逐项交给 worker，最多 concurrency 个在跑；返回结果数组（保持顺序）。 */
async function runPool(items, concurrency, worker) {
    const results = new Array(items.length);
    let next = 0;
    const runOne = async () => {
        while (true) {
            const i = next++;
            if (i >= items.length) return;
            results[i] = await worker(items[i], i);
        }
    };
    await Promise.all(Array.from({ length: Math.min(items.length, Math.max(1, concurrency)) }, runOne));
    return results;
}

function parseArgs(argv) {
    const o = {
        before: null, match: null, keep: [], archiveDir: null, concurrency: 8, httpConcurrency: 24,
        batch: 400, derivedConcurrency: 6, skipDerived: false, list: null, commit: false,
    };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const take = () => { if (i + 1 >= argv.length) throw new Error('缺参数值：' + a); return argv[++i]; };
        if (a === '--before') o.before = take();
        else if (a === '--match') o.match = take();
        else if (a === '--keep') o.keep = String(take()).split(',').map((s) => s.trim()).filter(Boolean);
        else if (a === '--archive-dir') o.archiveDir = take();
        else if (a === '--concurrency') o.concurrency = Number(take());
        else if (a === '--http-concurrency') o.httpConcurrency = Number(take());
        else if (a === '--batch') o.batch = Number(take());
        else if (a === '--derived-concurrency') o.derivedConcurrency = Number(take());
        else if (a === '--skip-derived') o.skipDerived = true;
        else if (a === '--list') o.list = take();
        else if (a === '--commit') o.commit = true;
        else if (a === '--help' || a === '-h') o.help = true;
        else throw new Error('未知参数：' + a);
    }
    for (const k of ['concurrency', 'httpConcurrency', 'derivedConcurrency']) if (!(o[k] > 0)) throw new Error(`--${k} 须为正数`);
    if (!(o.batch > 0) || o.batch > 400) throw new Error('--batch 须为 1..400（uuid .in() URL 长度限制）');
    if (!o.help && !o.list && !o.before && !o.match) throw new Error('须给 --before <experimentId> 或 --match <正则>（或 --list <step1.json>）');
    return o;
}

function usage() {
    console.log(`用法：RJ_ROOT=<工作树> node scripts/exp-cleanup.cjs --before <experimentId> [--match <正则>] [--keep <id,id,…>]
       [--archive-dir <目录>] [--concurrency 8] [--http-concurrency 24] [--batch 400]
       [--derived-concurrency 6] [--skip-derived] [--list <step1.json>] [--commit]
  缺省 dry-run（只读清单+安全核对）；--commit 才归档并删除。详见文件头。`);
}

async function main() {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) { usage(); return; }
    const R = process.env.RJ_ROOT || process.cwd();
    require(require.resolve('dotenv', { paths: [R] })).config({ path: path.join(R, 'config/.env') });
    const { dbManager } = require(path.join(R, 'src/services/dbManager.js'));
    const db = dbManager.getClient();
    const limit = createLimiter(opts.httpConcurrency);

    function dbCall(label, makeQuery) {
        const runOnce = async () => await limit(() => makeQuery());
        return withRetry(label, runOnce);
    }
    async function withRetry(label, fn, retries = 5) {
        let lastErr;
        for (let attempt = 0; attempt <= retries; attempt++) {
            try {
                const res = await fn();
                if (res && res.error) {
                    const e = new Error(`${label}: ${res.error.message || res.error.code || JSON.stringify(res.error)}`);
                    e.cause = res.error;
                    if (!isTransientError(e.message) || attempt === retries) throw e;
                    lastErr = e;
                } else return res;
            } catch (e) {
                if (!isTransientError(e && e.message) || attempt === retries) throw e;
                lastErr = e;
            }
            const delay = Math.min(8000, 400 * 2 ** attempt) + Math.floor(Math.random() * 200);
            console.log(`  ↻ 重试 ${label}（${attempt + 1}/${retries}）：${String(lastErr && lastErr.message).slice(0, 120)}｜${delay}ms 后`);
            await sleep(delay);
        }
        throw lastErr;
    }

    const fetchAllExperiments = async (selectCols) => {
        const out = [];
        for (let off = 0; ; off += 1000) {
            const r = await dbCall('experiments 分页', () => db.from('experiments').select(selectCols).order('id').range(off, off + 999));
            out.push(...r.data);
            if (r.data.length < 1000) break;
        }
        return out;
    };
    const fetchByIds = async (table, cols, ids) => {
        const chunks = chunkArray(ids, 50);
        const res = await Promise.all(chunks.map((c, i) => dbCall(`${table} .in() #${i}`, () => db.from(table).select(cols).in('id', c))));
        return res.flatMap((r) => r.data || []);
    };
    const countByExperiment = async (table, ids) => {
        const chunks = chunkArray(ids, 50);
        const res = await Promise.all(chunks.map((c, i) => dbCall(`${table} count #${i}`, () => db.from(table).select('id', { count: 'exact', head: true }).in('experiment_id', c))));
        return res.reduce((s, r) => s + Number(r.count || 0), 0);
    };

    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const archiveDir = opts.archiveDir || path.join(path.dirname(R), `exp-bt-cleanup-${stamp}`);
    let logFile = null;
    const log = (line) => { console.log(line); if (logFile) { try { fs.appendFileSync(logFile, line + '\n'); } catch (e) { /* */ } } };

    // ── 1. 清单 ────────────────────────────────────────────────────────────
    let listed;
    if (opts.list) {
        listed = JSON.parse(fs.readFileSync(opts.list, 'utf8'));
        if (!Array.isArray(listed.candidates)) throw new Error('清单缺少 candidates：' + opts.list);
        if (!Array.isArray(listed.keep)) listed.keep = [];
    } else {
        const all = await fetchAllExperiments('id,experiment_name,experiment_description,status,trading_mode,created_at,config->pointTypes->active,config->>strategyId');
        let beforeCreatedAt = null;
        if (opts.before) {
            const t = await dbCall('目标实验查询', () => db.from('experiments').select('id,experiment_name,created_at,trading_mode,status').eq('id', opts.before).limit(1));
            if (!t.data.length) throw new Error('--before 目标实验不在库：' + opts.before);
            beforeCreatedAt = t.data[0].created_at;
            log(`边界：${opts.before} = ${t.data[0].experiment_name}（${t.data[0].trading_mode}/${t.data[0].status}，created ${beforeCreatedAt}）`);
        }
        const sel = selectCandidates(all, { beforeCreatedAt, match: opts.match, keep: opts.keep });
        const cand = sel.candidates;
        // 给候补充成交/信号/近似净额（并发；与旧 list 脚本同口径，留档用）
        await runPool(cand, Math.min(opts.httpConcurrency, 8), async (x) => {
            const t = await dbCall(`trades ${x.id.slice(0, 8)}`, () => db.from('trades').select('id,trade_status,trade_direction,input_currency,input_amount,output_currency,output_amount').eq('experiment_id', x.id).limit(5000));
            const ok = (t.data || []).filter((v) => v.trade_status === 'success');
            let pnl = 0;
            for (const v of ok) {
                const buy = v.trade_direction === 'buy';
                const val = buy ? (v.input_currency === 'BNB' ? Number(v.input_amount || 0) : Number(v.output_amount || 0))
                    : (v.output_currency === 'BNB' ? Number(v.output_amount || 0) : Number(v.input_amount || 0));
                pnl += buy ? -val : val;
            }
            const s = await dbCall(`signals count ${x.id.slice(0, 8)}`, () => db.from('strategy_signals').select('id', { count: 'exact', head: true }).eq('experiment_id', x.id));
            Object.assign(x, { trades: ok.length, signals: Number(s.count || 0), pnlApprox: +pnl.toFixed(4) });
        });
        const notBacktest = cand.filter((x) => x.trading_mode !== 'backtest');
        const running = cand.filter((x) => ['running', 'initializing'].includes(x.status));
        listed = {
            at: new Date().toISOString(),
            match: opts.match || (opts.before ? `before:${opts.before}` : '.'),
            before: opts.before, beforeCreatedAt,
            total: all.length, candidates: cand, keep: sel.keep.map((x) => x.id), keptButMatched: sel.matchedButKept,
            tickRows: 0, notBacktest: notBacktest.length, running: running.length,
        };
    }
    const cand = listed.candidates;
    const wantIds = cand.map((x) => x.id).sort();
    if (!wantIds.length) { log('候选 0 行——无事可做'); return; }
    for (const k of listed.keep || []) if (wantIds.includes(k)) throw new Error('删除集里出现保留行 ' + k);

    // ── 2. 安全核对（只读）──────────────────────────────────────────────────
    const notBacktest = cand.filter((x) => x.trading_mode !== 'backtest');
    const running = cand.filter((x) => ['running', 'initializing'].includes(x.status));
    if (notBacktest.length) throw new Error('候选含非回测模式：' + notBacktest.map((x) => x.id + ' ' + x.trading_mode).join('；'));
    if (running.length) throw new Error('候选含在运行实验：' + running.map((x) => x.id + ' ' + x.status).join('；'));
    const tickRows = await countByExperiment('wss_price_ticks', wantIds);
    listed.tickRows = tickRows;
    log(`候选 ${cand.length} 行｜实验行共 ${listed.total ?? '?'}｜保留 ${listed.keep.length} 行｜非回测 ${notBacktest.length}｜在运行 ${running.length}｜wss_price_ticks 归属 ${tickRows} 行`);
    for (const x of cand.slice().sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))) {
        log(`  ${x.id}｜${String(x.trading_mode).padEnd(8)}｜${String(x.status).padEnd(9)}｜${String(x.created_at || '').slice(0, 16)}${x.trades !== undefined ? `｜成交 ${String(x.trades).padStart(3)} 信号 ${String(x.signals).padStart(5)}｜≈${x.pnlApprox} B` : ''}｜${x.experiment_name}`);
    }
    if (tickRows !== 0) throw new Error(`wss_price_ticks 有 ${tickRows} 行归属这些实验——中止`);
    if (opts.help || !opts.commit) {
        log(`DRY_RUN_OK 候选 ${cand.length} 行全部 backtest 且不在运行、ticks 归属 0；加 --commit 执行归档+删除（归档目录缺省 ${archiveDir}）`);
        return;
    }

    // ── 3. --commit：归档目录 + 清单 ───────────────────────────────────────
    fs.mkdirSync(archiveDir, { recursive: true });
    logFile = path.join(archiveDir, 'cleanup.log');
    if (!fs.existsSync(logFile)) fs.writeFileSync(logFile, ''); // 断点续跑追加，不抹掉前轮日志
    const listPath = path.join(archiveDir, 'cleanup-list-step1.json');
    if (!fs.existsSync(listPath)) fs.writeFileSync(listPath, JSON.stringify(listed, null, 1));
    log(`归档目录：${archiveDir}（${new Date().toISOString()}）`);

    // ── 4. 归档整行（含 config）──────────────────────────────────────────────
    const archFile = path.join(archiveDir, 'experiments-archive.json');
    let archiveMd5 = null;
    if (fs.existsSync(archFile)) {
        const prev = JSON.parse(fs.readFileSync(archFile, 'utf8'));
        const prevIds = (prev.experiments || []).map((x) => x.id).sort();
        if (JSON.stringify(prevIds) !== JSON.stringify(wantIds)) throw new Error('既有归档行集 ≠ 本次清单（换归档目录或换 --list）');
        archiveMd5 = md5Hex(fs.readFileSync(archFile));
        log(`归档已在位，复用：${archFile}｜${prevIds.length} 行｜md5 ${archiveMd5}`);
    } else {
        const rows = await fetchByIds('experiments', '*', wantIds);
        const got = rows.map((x) => x.id).sort();
        if (rows.length !== wantIds.length || JSON.stringify(got) !== JSON.stringify(wantIds)) {
            throw new Error(`归档行数 ${rows.length} ≠ 清单 ${wantIds.length}（可能部分已删；用 --list <既有清单> 断点续跑）`);
        }
        const body = JSON.stringify({ at: new Date().toISOString(), match: listed.match, count: rows.length, experiments: rows }, null, 1);
        fs.writeFileSync(archFile, body);
        if (!fs.existsSync(listPath)) fs.writeFileSync(listPath, JSON.stringify(listed, null, 1));
        archiveMd5 = md5Hex(fs.readFileSync(archFile));
        log(`ARCHIVE_OK ${rows.length} 行 → ${archFile}｜md5 ${archiveMd5}｜${fs.statSync(archFile).size} 字节`);
    }

    // ── 5. 派生数据导出（默认做；--skip-derived 跳过）────────────────────────
    if (!opts.skipDerived) {
        await exportDerived(R, opts, cand, archiveDir, log, withRetry);
    } else {
        log('跳过派生数据导出（--skip-derived）');
    }

    // ── 6. 删除前断言 + 并发删除 ──────────────────────────────────────────────
    let procs = '';
    try { procs = require('child_process').execFileSync('bash', ['-c', "ps -eo pid,args | grep -E 'node .*(run-engine|main\\.js)' | grep -v grep || true"]).toString(); } catch (e) { procs = ''; }
    const procHits = procs.split('\n').filter((l) => l && wantIds.some((id) => l.includes(id)));
    if (procHits.length) throw new Error('有引擎进程在跑候选实验：' + procHits.join(' | ').slice(0, 300));
    const leftRows = await fetchByIds('experiments', 'id,experiment_name,status,trading_mode', wantIds);
    const leftBad = leftRows.filter((x) => x.trading_mode !== 'backtest' || ['running', 'initializing'].includes(x.status));
    if (leftBad.length) throw new Error('存在非回测 / 在运行的行：' + leftBad.map((x) => `${x.id} ${x.trading_mode}/${x.status}`).join('；'));
    if ((await countByExperiment('wss_price_ticks', leftRows.map((x) => x.id))) !== 0) throw new Error('删除前复核 wss_price_ticks 归属非 0——中止');
    const totalBefore = Number((await dbCall('experiments count', () => db.from('experiments').select('id', { count: 'exact', head: true }))).count);
    log(`ASSERT_OK 待删 ${leftRows.length} 行（已删 ${cand.length - leftRows.length}）｜全部 backtest 且不在运行｜ticks 归属 0｜无候选引擎进程｜归档在位 md5 ${archiveMd5}｜实验表现存 ${totalBefore} 行`);

    // 按大小降序排（大行先起跑，收尾更短）
    await runPool(leftRows, opts.httpConcurrency, async (x) => {
        const s = await dbCall(`pre-count ${x.id.slice(0, 8)}`, () => db.from('strategy_signals').select('id', { count: 'exact', head: true }).eq('experiment_id', x.id));
        const t = await dbCall(`pre-count ${x.id.slice(0, 8)}`, () => db.from('experiment_tokens').select('id', { count: 'exact', head: true }).eq('experiment_id', x.id));
        x._n = Number(s.count || 0) + Number(t.count || 0);
    });
    const queue = leftRows.slice().sort((a, b) => b._n - a._n);

    const done = [], failed = [];
    const t0 = Date.now();
    let processed = 0;
    const total = queue.length;
    const formatMs = (ms) => `${(ms / 1000).toFixed(1)}s`;

    async function deleteOne(x) {
        const eid = x.id;
        const stats = {};
        await Promise.all(CHILDREN.map(async ([table, defaultBatch]) => {
            const batch = Math.min(opts.batch, defaultBatch);
            let n = 0;
            for (let guard = 0; guard < 100000; guard++) {
                const s = await dbCall(`${table} select ${eid.slice(0, 8)}`, () =>
                    db.from(table).select('id').eq('experiment_id', eid).limit(SELECT_PAGE));
                const rows = s.data || [];
                if (!rows.length) break;
                const ids = rows.map((r) => r.id);
                await Promise.all(chunkArray(ids, batch).map((ch, ci) =>
                    dbCall(`${table} delete ${eid.slice(0, 8)} #${ci}`, () =>
                        db.from(table).delete().eq('experiment_id', eid).in('id', ch).select('id')
                    ).then((d) => {
                        const got = (d.data || []).length;
                        n += got;
                        if (got !== ch.length) log(`  ⚠ ${table} ${eid.slice(0, 8)} 批删除返回 ${got}/${ch.length}（已重试/可重入，回读兜底）`);
                    })
                ));
            }
            stats[table] = n;
        }));
        const d = await dbCall(`experiments delete ${eid.slice(0, 8)}`, () =>
            db.from('experiments').delete().eq('id', eid).select('id'));
        if (!d.data || d.data.length === 0) {
            const c = await dbCall(`experiments verify ${eid.slice(0, 8)}`, () => db.from('experiments').select('id').eq('id', eid).limit(1));
            if ((c.data || []).length) throw new Error('实验行未删除（仍存在）');
        } else if (d.data.length !== 1) {
            throw new Error(`experiments delete 返回 ${d.data.length} 行`);
        }
        return { id: eid, name: x.experiment_name, stats };
    }

    await runPool(queue, opts.concurrency, async (x) => {
        const ts = Date.now();
        try {
            const r = await deleteOne(x);
            done.push(r.id);
            processed++;
            const elapsed = (Date.now() - t0) / 1000;
            const eta = processed ? (elapsed / processed) * (total - processed) : 0;
            log(`  ✓ ${r.id}｜${String(x.experiment_name).slice(0, 44)}｜${formatMs(Date.now() - ts)}｜已删 ${processed}/${total}｜累计 ${formatMs(Date.now() - t0)}｜ETA ${formatMs(eta * 1000)}`);
        } catch (e) {
            failed.push({ id: x.id, name: x.experiment_name, error: String(e && e.message || e).slice(0, 400) });
            processed++;
            log(`  ✗ ${x.id}｜${String(x.experiment_name).slice(0, 44)}｜${String(e && e.message || e).slice(0, 200)}`);
        }
    });

    const remainAfter = await countByExperimentByIds('experiments', wantIds);
    async function countByExperimentByIds(table, ids) {
        const chunks = chunkArray(ids, 50);
        const res = await Promise.all(chunks.map((c, i) => dbCall(`${table} remain #${i}`, () => db.from(table).select('id', { count: 'exact', head: true }).in('id', c))));
        return res.reduce((s, r) => s + Number(r.count || 0), 0);
    }
    const totalAfter = Number((await dbCall('experiments count', () => db.from('experiments').select('id', { count: 'exact', head: true }))).count);
    log(`READBACK 本次删除 ${done.length} 行｜失败 ${failed.length}${failed.length ? '：' + JSON.stringify(failed[0]).slice(0, 240) : ''}｜删除集（${wantIds.length}）剩余实验行 ${remainAfter}｜实验表 ${totalBefore} → ${totalAfter}｜耗时 ${formatMs(Date.now() - t0)}`);
    fs.writeFileSync(path.join(archiveDir, `delete-log-${Date.now()}.json`), JSON.stringify({
        at: new Date().toISOString(), archiveMd5, done, failed, remain: remainAfter, totalBefore, totalAfter,
        elapsedSec: +((Date.now() - t0) / 1000).toFixed(1),
    }, null, 1));

    // ── 7. 独立回读 ───────────────────────────────────────────────────────────
    const rb = await readback(db, dbCall, wantIds, listed.keep || [], listed.match || '', archiveDir, log);
    if (remainAfter !== 0 || failed.length !== 0 || rb.bad) process.exitCode = rb.bad ? 3 : 4;
}

async function exportDerived(R, opts, cand, archiveDir, log, withRetry) {
    const { execFile } = require('child_process');
    const run = (script, args) => new Promise((resolve) => {
        execFile(process.execPath, [path.join(R, 'scripts', script), ...args], { cwd: R, env: process.env, timeout: 300000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
            resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
        });
    });
    const ids = cand.map((x) => x.id);
    const fRound = path.join(archiveDir, 'round-pnl-by-type.txt');
    const fRoundErr = path.join(archiveDir, 'round-pnl-by-type.err');
    const fRoundFail = path.join(archiveDir, 'round-pnl-fail.txt');
    const fTok = path.join(archiveDir, 'tokens.jsonl');
    const fNFail = path.join(archiveDir, 'noconv-fail.txt');
    const fNErr = path.join(archiveDir, 'noconv-stderr.txt');
    for (const f of [fRound, fRoundErr, fRoundFail, fTok, fNFail, fNErr]) if (!fs.existsSync(f)) fs.writeFileSync(f, '');
    // 断点续跑：跳过已完成的
    const roundDone = new Set((fs.readFileSync(fRound, 'utf8').match(/━━ ([0-9a-f-]{36}) ━━/g) || []).map((s) => s.slice(3, 39)));
    const tokDone = new Set([
        ...(fs.readFileSync(fTok, 'utf8').match(/"exp":"[0-9a-f-]{36}"/g) || []).map((s) => s.slice(7, 43)),
        ...(fs.readFileSync(fNFail, 'utf8').match(/[0-9a-f-]{36}/g) || []),
    ]);
    const todo = ids.filter((id) => !roundDone.has(id) || !tokDone.has(id));
    log(`派生数据导出：共 ${ids.length} 行｜已完成 round-pnl ${roundDone.size} / tokens ${tokDone.size}｜待跑 ${todo.length}（并发 ${opts.derivedConcurrency}）`);
    let tokOk = 0, tokFail = 0, rOk = 0, rFail = 0;
    const t0 = Date.now();
    await runPool(todo, opts.derivedConcurrency, async (id) => {
        if (!roundDone.has(id)) {
            const r = await run('tmp-round-pnl.cjs', [id, '--by-type']);
            if (r.code === 0) { fs.appendFileSync(fRound, r.stdout); rOk++; }
            else { fs.appendFileSync(fRoundFail, `${id} rc=${r.code}\n`); fs.appendFileSync(fRoundErr, r.stderr); rFail++; }
        }
        if (!tokDone.has(id)) {
            const r = await run('tmp-noconv-tokens.cjs', [id]);
            fs.appendFileSync(fNErr, r.stderr);
            if (r.code === 0) {
                const line = (r.stdout.split('\n').find((l) => l.startsWith('TOKENS_RESULT=')) || '');
                if (line) { fs.appendFileSync(fTok, line + '\n'); tokOk++; } else { fs.appendFileSync(fNFail, `${id} rc=0 无 TOKENS_RESULT\n`); tokFail++; }
            } else { fs.appendFileSync(fNFail, `${id} rc=${r.code}\n`); tokFail++; }
        }
    });
    log(`派生数据导出完成：round-pnl 本轮成功 ${rOk} 失败 ${rFail}｜tokens 本轮成功 ${tokOk} 失败 ${tokFail}｜耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    const files = ['round-pnl-by-type.txt', 'tokens.jsonl', 'noconv-fail.txt', 'noconv-stderr.txt', 'round-pnl-fail.txt'].filter((f) => fs.existsSync(path.join(archiveDir, f)));
    try {
        require('child_process').execFileSync('tar', ['-czf', 'derived-data.tar.gz', ...files], { cwd: archiveDir });
        const md5 = md5Hex(fs.readFileSync(path.join(archiveDir, 'derived-data.tar.gz')));
        log(`DERIVED_ARCHIVE_OK derived-data.tar.gz｜md5 ${md5}`);
    } catch (e) {
        log('  ⚠ tar 打包失败（原始文件仍在归档目录）：' + (e && e.message));
    }
}

async function readback(db, dbCall, wantIds, keep, match, archiveDir, log) {
    // experiment_tokens 表膨胀后 `.in(50 ids)` 计数会走 seq scan 超 8s statement_timeout（实测 in10 正常）→ 小块查
    const CH = chunkArray(wantIds, 10);
    const rows = [];
    let totalCount = null;
    for (let off = 0; ; off += 1000) {
        const r = await dbCall('readback experiments', () => db.from('experiments').select('id,experiment_name,status,trading_mode,config', { count: off === 0 ? 'exact' : undefined }).order('id').range(off, off + 999));
        if (off === 0) totalCount = Number(r.count || 0);
        rows.push(...r.data);
        if (r.data.length < 1000) break;
    }
    const keepSet = new Set(keep);
    const out = { at: new Date().toISOString(), match };
    out.experiments = {
        total: totalCount,
        returned: rows.length,
        deletedSetRemaining: rows.filter((r) => wantIds.includes(r.id)).length,
        keep: keep.map((id) => {
            const r = rows.find((x) => x.id === id);
            return r ? `${id}｜${r.trading_mode}｜${r.status}｜${r.experiment_name}` : `${id}｜★不在库`;
        }),
        keepMissing: keep.filter((id) => !rows.find((x) => x.id === id)),
    };
    out.children = {};
    for (const table of READBACK_TABLES) {
        try {
            const rs = await Promise.all(CH.map((c, i) => dbCall(`${table} readback #${i}`, () => db.from(table).select('id', { count: 'exact', head: true }).in('experiment_id', c))));
            out.children[table] = { rows: rs.reduce((s, r) => s + Number(r.count || 0), 0) };
        } catch (e) {
            out.children[table] = { error: String(e && e.message || e).slice(0, 200) };
        }
    }
    out.byMode = rows.reduce((m, r) => { const k = `${r.trading_mode}/${r.status}`; m[k] = (m[k] || 0) + 1; return m; }, {});
    out.danglingRefs = rows.map((r) => {
        const s = JSON.stringify(r.config || {});
        const hit = wantIds.filter((i) => s.includes(i));
        return hit.length ? `${r.id} ${r.experiment_name} → ${hit.join(',')}` : null;
    }).filter(Boolean);
    out.all = rows.sort((a, b) => String(a.experiment_name).localeCompare(String(b.experiment_name), 'zh')).map((r) => `${r.id}｜${r.trading_mode}｜${r.status}｜${r.experiment_name}`);
    fs.writeFileSync(path.join(archiveDir, 'readback.json'), JSON.stringify(out, null, 1));
    const childBad = Object.entries(out.children).filter(([, v]) => v.error || v.rows !== 0);
    const bad = out.experiments.deletedSetRemaining !== 0 || childBad.length > 0 || out.danglingRefs.length > 0;
    log(JSON.stringify({
        experiments: out.experiments, children: out.children, byMode: out.byMode, danglingRefs: out.danglingRefs,
    }, null, 1));
    log(bad ? `READBACK_FAIL 残留=${out.experiments.deletedSetRemaining} 子表=${childBad.map(([k]) => k).join(',') || '0'} 悬空=${out.danglingRefs.length} keepMissing=${out.experiments.keepMissing.length}`
        : `READBACK_OK 删除集剩余 0｜11 张子表残留全 0｜悬空引用 0｜保留 ${keep.length} 行在位`);
    return { bad, out };
}

module.exports = { selectCandidates, md5Hex, chunkArray, isTransientError, createLimiter, runPool, parseArgs };

if (require.main === module) {
    main().then(() => { if (!process.exitCode) process.exit(0); }).catch((e) => {
        console.error('FATAL ' + (e && e.stack || e));
        process.exit(1);
    });
}
