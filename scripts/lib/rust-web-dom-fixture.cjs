/**
 * M6 Gate 6 真实 DOM 冒烟共享夹具（零真实 DB / 零外网）：
 *   - loopback fake PostgREST（内存表 + 最小 PostgREST 查询子集）
 *   - 启动真实 Rust `richer-web` 二进制（临时 repo-root：templates/static 符号链接到本仓库，
 *     default.json 的 ave.apiUrl 改指 loopback，复制真 roster；WEB_PORT=0 系统分配 loopback 端口）
 *   - Chrome headless CDP 启动参数/进程组清理辅助
 * 仅测试脚本使用，不参与生产。
 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ENV_CLEAR_KEYS = new Set(['SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'SUPABASE_ANON_KEY', 'WEB_PORT', 'API_TOKEN', 'ENCRYPTION_KEY',
    'ALLOWED_ORIGINS', 'LOG_LEVEL', 'WEB_BASE_URL', 'AVE_API_KEY', 'ANKR_WS_URL', 'GMGN_API_KEY', 'GMGN_API_SECRET', 'TELEGRAM_BOT_TOKEN']);
const ROSTER_FILES = ['famous-copy-wallets.json', 'famous-wallet-profiles.json', 'smartmoney-accum.json'];

function filterRows(rows, entries) {
    let out = rows.slice();
    for (const [k, v] of entries) {
        if (['select', 'order', 'limit', 'offset', 'on_conflict', 'columns', 'or', 'and'].includes(k)) continue;
        let m;
        if ((m = /^eq\.(.*)$/.exec(v))) out = out.filter((r) => String(r[k] == null ? '' : r[k]) === m[1]);
        else if ((m = /^neq\.(.*)$/.exec(v))) out = out.filter((r) => String(r[k] == null ? '' : r[k]) !== m[1]);
        else if (v === 'is.null') out = out.filter((r) => r[k] == null);
        else if (v === 'not.is.null') out = out.filter((r) => r[k] != null);
        else if ((m = /^in\.\((.*)\)$/.exec(v))) {
            const vals = m[1].split(',').map((s) => s.replace(/^"|"$/g, ''));
            out = out.filter((r) => vals.includes(String(r[k])));
        } else if ((m = /^gte\.(.*)$/.exec(v))) out = out.filter((r) => Number(r[k]) >= Number(m[1]));
        else if ((m = /^lte\.(.*)$/.exec(v))) out = out.filter((r) => Number(r[k]) <= Number(m[1]));
        else if ((m = /^gt\.(.*)$/.exec(v))) out = out.filter((r) => Number(r[k]) > Number(m[1]));
        else if ((m = /^lt\.(.*)$/.exec(v))) out = out.filter((r) => Number(r[k]) < Number(m[1]));
    }
    const order = entries.find(([k]) => k === 'order');
    if (order) {
        const [col, dir] = order[1].split(',')[0].split('.');
        out.sort((a, b) => {
            const av = a[col] == null ? '' : a[col];
            const bv = b[col] == null ? '' : b[col];
            const c = av < bv ? -1 : av > bv ? 1 : 0;
            return dir === 'desc' ? -c : c;
        });
    }
    const offset = Number((entries.find(([k]) => k === 'offset') || ['', '0'])[1]) || 0;
    const limit = Number((entries.find(([k]) => k === 'limit') || ['', '1e9'])[1]) || 1e9;
    return out.slice(offset, offset + limit);
}

/** 启动 loopback fake PostgREST；返回 { server, port, requests, close }。requests 记录 method/table/query/apikey/auth。 */
function startFakePostgrest(tables) {
    const requests = [];
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
            const u = new URL(req.url, 'http://127.0.0.1');
            if (!u.pathname.startsWith('/rest/v1/')) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{}'); return; }
            const table = u.pathname.slice('/rest/v1/'.length);
            const entries = [...u.searchParams.entries()];
            requests.push({ method: req.method, table, query: u.search, apikey: req.headers.apikey || '', auth: req.headers.authorization || '' });
            const rows = filterRows(tables[table] || [], entries);
            const single = (req.headers.accept || '').includes('application/vnd.pgrst.object+json');
            const countExact = (req.headers.prefer || '').includes('count=exact');
            const headers = { 'Content-Type': 'application/json' };
            if (countExact || req.method === 'HEAD') headers['Content-Range'] = rows.length ? `0-${rows.length - 1}/${rows.length}` : '*/0';
            if (single) {
                if (rows.length !== 1) {
                    res.writeHead(406, headers);
                    res.end(JSON.stringify({ code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' }));
                    return;
                }
                res.writeHead(200, headers); res.end(req.method === 'HEAD' ? '' : JSON.stringify(rows[0])); return;
            }
            res.writeHead(200, headers); res.end(req.method === 'HEAD' ? '' : JSON.stringify(rows));
        });
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
        server, port: server.address().port, requests, close: () => server.close(),
    })));
}

/** 启动真实 Rust richer-web（临时 repo-root，零真实 DB/外网；仅 loopback）。 */
function startRustWeb({ repoRoot, bin, supabaseUrl, serviceKey, anonKey }) {
    if (!fs.existsSync(bin)) return Promise.reject(new Error(`richer-web 二进制不存在: ${bin}（先 cargo build -p richer-web --offline）`));
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'richer-web-dom-'));
    fs.mkdirSync(path.join(tmpRoot, 'src/web'), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, 'config/rosters'), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, 'logs'), { recursive: true });
    fs.symlinkSync(path.join(repoRoot, 'src/web/templates'), path.join(tmpRoot, 'src/web/templates'));
    fs.symlinkSync(path.join(repoRoot, 'src/web/static'), path.join(tmpRoot, 'src/web/static'));
    const cfg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'config/default.json'), 'utf8'));
    cfg.ave = Object.assign({}, cfg.ave || {}, { apiUrl: 'http://127.0.0.1:9', timeout: 5000 });
    fs.writeFileSync(path.join(tmpRoot, 'config/default.json'), JSON.stringify(cfg));
    for (const f of ROSTER_FILES) {
        const src = path.join(repoRoot, 'config/rosters', f);
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(tmpRoot, 'config/rosters', f));
    }
    const envFile = path.join(tmpRoot, 'test.env');
    fs.writeFileSync(envFile, [
        'WEB_PORT=0', `SUPABASE_URL=${supabaseUrl}`, `SUPABASE_SERVICE_KEY=${serviceKey}`, `SUPABASE_ANON_KEY=${anonKey}`,
    ].join('\n') + '\n');
    const env = {};
    for (const [k, v] of Object.entries(process.env)) if (!ENV_CLEAR_KEYS.has(k)) env[k] = v;
    const child = spawn(bin, ['--repo-root', tmpRoot, '--env-file', envFile, '--host', '127.0.0.1'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += String(d); });
    child.stderr.on('data', (d) => { out += String(d); });
    let exited = false;
    child.on('exit', () => { exited = true; });
    let stopped = false;
    const stop = () => {
        if (stopped) return;
        stopped = true;
        try { child.kill('SIGKILL'); } catch (e) { /* ignore */ }
        try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    };
    const waitExited = async (timeoutMs) => {
        const t0 = Date.now();
        while (!exited && Date.now() - t0 < timeoutMs) await new Promise((r) => setTimeout(r, 50));
        return exited;
    };
    return (async () => {
        let port = 0;
        const t0 = Date.now();
        while (Date.now() - t0 < 15000) {
            const m = out.match(/WEB_PORT=(\d+)/);
            if (m) { port = Number(m[1]); break; }
            if (exited) break;
            await new Promise((r) => setTimeout(r, 100));
        }
        if (!port) { stop(); throw new Error(`Rust richer-web 启动失败: ${out.slice(-1200)}`); }
        const base = `http://127.0.0.1:${port}`;
        let healthy = false;
        for (let i = 0; i < 60 && !healthy; i++) {
            try { const r = await fetch(`${base}/health`); healthy = r.status === 200 || r.status === 401; } catch (e) { /* not ready */ }
            if (!healthy) await new Promise((r) => setTimeout(r, 100));
        }
        if (!healthy) { stop(); throw new Error('Rust richer-web /health 未就绪'); }
        return { base, port, pid: child.pid, stop, waitExited };
    })();
}

/** Chrome headless + CDP 参数（可复用已缓存 CDN 的 profile；--no-external-net 禁止解析非 loopback 主机）。 */
function chromeLaunchArgs({ cdpPort, profileDir, noExternalNet, windowSize }) {
    const args = ['--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
        '--no-first-run', '--no-default-browser-check', '--disable-gpu', `--window-size=${windowSize || '1440,1400'}`];
    if (noExternalNet) args.push('--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1', '--disable-background-networking');
    args.push('about:blank');
    return args;
}

/** 启动 Chrome 并返回子进程（独立进程组，便于整组清理）。 */
function spawnChrome(opts) {
    return spawn(CHROME, chromeLaunchArgs(opts), { stdio: 'ignore', detached: process.platform !== 'win32' });
}

/** 杀掉 Chrome 整个进程组（含 renderer/helper）。 */
function killChrome(chrome) {
    if (!chrome) return;
    try {
        if (process.platform !== 'win32') process.kill(-chrome.pid, 'SIGKILL');
        else chrome.kill('SIGKILL');
    } catch (e) {
        try { chrome.kill('SIGKILL'); } catch (e2) { /* ignore */ }
    }
}

module.exports = { CHROME, filterRows, startFakePostgrest, startRustWeb, chromeLaunchArgs, spawnChrome, killChrome };
