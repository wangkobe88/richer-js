/**
 * famous 标记浮框「分组」行——真实浏览器冒烟（T320 续，2026-12-15 用户「信号页和 ticks 页上 famous 标记的浮框要不要显示分组名：要」）。
 *
 * 零依赖零 DB：本机 Chrome headless + CDP over WebSocket。本脚本自带一个只服务「两个页面模板 + /static 静态文件」的本地 http 服务，
 * /api/* 一律在页面里打桩（Page.addScriptToEvaluateOnNewDocument 先于页面脚本装 fetch 桩）——不连库、不占 3010、不起 web-server 进程。
 *   famous 名单两段（behavior / behaviorTaxonomy）与身份档案取自仓库里的真文件，按 /api/rosters/famous-wallets 的同一形状组装
 *   （路由本身由 test/_test_famous_behavior_factors.cjs I6 源码锁盯着）；ticks = 合成夹具，里面有四笔真名单钱包的成交。
 *
 * 怎么读浮框：Chart.js 4 的浮框直接画在 canvas 上、没有 DOM 节点——真实鼠标移到点位上之后读两样：
 *   ① 浮框模型 chart.tooltip（title / body[].lines / footer——画到 canvas 上的就是这份文本，逐行）；
 *   ② canvas 位图（getImageData，不经合成器）：「鼠标不在」先存一张整幅底片，鼠标移上去后整幅位图哈希必须变，
 *      且浮框盒子区域内 ≥30% 的像素变掉 = 浮框真的画在盒子那儿了（像素证据，不是只看模型）。
 *     ⚠不用页面截图做证据：headless 只在有人要帧时才出帧，合成器对「帧外画上去的 canvas 内容」不一定刷新（位图已变、截图不变）；
 *      FB_SHOT_DIR=<目录> 时把悬停后的 canvas 位图原样导出成 PNG，可以肉眼核对。
 *
 * 核对：
 *   信号页 /experiment/<id>/signals：S1 口径模块先于页面脚本加载（window.FamousBehavior 在、版本号已涨）／
 *     S2 走真实 loadKlineForToken 建图／S3 ★悬停散点气泡图的 famous 点 → 浮框有「分组: 中短波段」且在推特名之后、钱包之前，
 *     且真画到了画布上／S4 ★区块 K 线同款／S5 悬停普通气泡不出分组行
 *   ticks 页 /token-ticks?token=…：T1 模块与版本／T2 ★气泡图／T3 ★K 线／T4 普通气泡不出分组行
 * 页面脚本未捕获异常 = 直接判失败（打桩 404 引起的预期报错除外）。
 *
 * 用法：node scripts/tmp-famous-group-tooltip-realdom.cjs     （需要本机能访问页面模板里的 CDN：chart.js / chartjs-chart-financial / tailwind）
 *   M6 Gate 6 真实二进制模式（默认行为不变；/api/* 页面内 fetch 桩保持不变）：
 *     --rust-bin <path>      启动真实 Rust `richer-web` 二进制（临时 repo-root：模板/静态符号链接到本仓库，
 *                            config/default.json 的 ave.apiUrl 改指 loopback，复制 roster 文件；WEB_PORT=0 系统分配端口），
 *                            页面与 /static 由 Rust 服务，并额外核对 Rust /api/rosters/famous-wallets 返回真名单
 *     --base-url <url>       直接指向已在运行的 richer-web 实例（不做本地静态服务）
 *     --profile-dir <dir>    复用已缓存的 Chrome profile（离线跑 CDN 脚本需要已缓存的 chart.js 等资源）
 *     --no-external-net      Chrome 禁止解析非 loopback 主机（配合已缓存 profile 实现零外网）
 *   离线示例：先用一次可联网/已缓存 profile 预热 CDN，再
 *     node scripts/tmp-famous-group-tooltip-realdom.cjs --rust-bin rust/target/debug/richer-web --profile-dir <cached-profile> --no-external-net
 */
'use strict';
const fs = require('fs');
const http = require('http');
const path = require('path');
const { startRustWeb, spawnChrome, killChrome } = require('./lib/rust-web-dom-fixture.cjs');

const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, ok, detail) => { if (ok) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}${detail ? '\n    ' + detail : ''}`); } };

const ARGV = process.argv.slice(2);
const argOf = (name) => { const i = ARGV.indexOf(name); return i >= 0 ? ARGV[i + 1] : undefined; };
for (const name of ['--rust-bin', '--base-url', '--profile-dir']) {
    if (ARGV.includes(name) && (!argOf(name) || argOf(name).startsWith('--'))) { console.error(`${name} 需要一个参数`); process.exit(2); }
}
const RUST_BIN = argOf('--rust-bin') ? path.resolve(argOf('--rust-bin')) : '';
const BASE_URL_ARG = argOf('--base-url') ? argOf('--base-url').replace(/\/+$/, '') : '';
const PROFILE_DIR = argOf('--profile-dir') || process.env.CHROME_PROFILE_DIR || '';
const NO_EXTERNAL_NET = ARGV.includes('--no-external-net') || process.env.NO_EXTERNAL_NET === '1';
const REMOTE_MODE = !!(RUST_BIN || BASE_URL_ARG);

// ── 真名单（地址从文件读，不手敲）──
const roster = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'rosters', 'famous-copy-wallets.json'), 'utf8'));
const profilesDoc = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'rosters', 'famous-wallet-profiles.json'), 'utf8'));
const walletOf = (group) => { const w = roster.wallets.find((x) => roster.behavior[String(x).toLowerCase()] === group); if (!w) throw new Error(`名单里没有 ${group} 组钱包`); return String(w).toLowerCase(); };
const W = { swing: walletOf('swing'), scalper: walletOf('scalper'), unknown: walletOf('unknown') };
const LBL = Object.fromEntries(Object.entries(roster.behaviorTaxonomy).map(([g, d]) => [g, d.label]));
// /api/rosters/famous-wallets 的响应形状（路由同款：wallets 小写 + profiles + behavior + behaviorTaxonomy）
const FAMOUS_PAYLOAD = { success: true, data: {
    version: roster.version,
    wallets: roster.wallets.map((w) => String(w).toLowerCase()),
    profiles: profilesDoc.profiles || {},
    behavior: roster.behavior,
    behaviorTaxonomy: roster.behaviorTaxonomy,
} };
// ticks 夹具：90 笔 / 30 个块 / 约 3 分钟；四笔真名单钱包成交（买额都过 0.005 门槛）+ 一个非名单钱包
const RETAIL = '0x' + '11'.repeat(20);
const T0 = Date.parse('2026-12-06T11:15:00Z');
const TICKS = [];
for (let b = 0; b < 30; b++) {
    for (let k = 0; k < 3; k++) {
        const i = TICKS.length;
        let w = RETAIL, type = k === 2 ? 'sell' : 'buy', bn = 0.01 + (i % 7) * 0.004;
        if (i === 7) { w = W.swing; type = 'buy'; bn = 0.2469; }          // 中短波段钱包买
        if (i === 19) { w = W.scalper; type = 'sell'; bn = 0.3634; }      // 极短收割钱包卖
        if (i === 40) { w = W.unknown; type = 'buy'; bn = 0.3; }          // 样本不足钱包买
        if (i === 57) { w = W.swing; type = 'buy'; bn = 0.3; }            // 中短波段钱包再买一笔（Famous买 数据集 index 1）
        const p = 1e-9 * (1 + i * 0.01);
        TICKS.push({ block_number: 66000000 + b, log_index: k, block_time: new Date(T0 + b * 6000 + k * 300).toISOString(), trade_type: type,
            trader_address: null, sender_address: w, price_bnb: p, price_usd: p * 745, bnb_amount: bn, token_amount: bn / p, price_outlier: false });
    }
}
const TOKEN = '0x' + 'cc'.repeat(20);

// ── 本地静态服务（只服务模板与 /static；/api 不在这里应答——页面里打桩）──
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
const WEB_ROOT = path.join(ROOT, 'src', 'web');
let server = null;
if (!REMOTE_MODE) {
    server = http.createServer((req, res) => {
        const u = String(req.url || '').split('?')[0];
        const sendFile = (file) => {
            if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end('not found'); return; }
            res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
            res.end(fs.readFileSync(file));
        };
        if (/^\/experiment\/[^/]+\/signals$/.test(u)) return sendFile(path.join(WEB_ROOT, 'templates', 'experiment_signals.html'));
        if (u === '/token-ticks') return sendFile(path.join(WEB_ROOT, 'templates', 'token_ticks.html'));
        if (u.startsWith('/static/')) {
            const file = path.normalize(path.join(WEB_ROOT, u));
            if (!file.startsWith(WEB_ROOT + path.sep)) { res.writeHead(403); res.end(); return; }
            return sendFile(file);
        }
        res.writeHead(404); res.end('not found');
    });
}

const PORT = 9700 + Math.floor(Math.random() * 200);

(async () => {
    let rust = null;
    let BASE;
    if (RUST_BIN) {
        rust = await startRustWeb({ repoRoot: ROOT, bin: RUST_BIN, supabaseUrl: 'http://127.0.0.1:9', serviceKey: 'dom-smoke-dummy-service-key', anonKey: 'dom-smoke-dummy-anon-key' });
        BASE = rust.base;
        console.log(`服务：Rust richer-web 二进制 ${RUST_BIN} → ${BASE}（临时 repo-root 模板/静态符号链接自本仓库）`);
    } else if (BASE_URL_ARG) {
        BASE = BASE_URL_ARG;
        console.log(`服务：外部 richer-web 实例 ${BASE}`);
    } else {
        await new Promise((r) => server.listen(0, '127.0.0.1', r));
        BASE = `http://127.0.0.1:${server.address().port}`;
        console.log(`服务：内置模板/静态本地服务 ${BASE}`);
    }
    if (RUST_BIN || BASE_URL_ARG) {
        try {
            const r = await fetch(`${BASE}/api/rosters/famous-wallets`);
            const j = await r.json();
            const d = (j && j.data) || {};
            const ok = r.status === 200 && j.success === true && Array.isArray(d.wallets) && d.wallets.length === roster.wallets.length
                && d.wallets.every((w) => String(w) === String(w).toLowerCase())
                && d.behavior && d.behavior[W.swing] === 'swing' && d.behavior[W.scalper] === 'scalper'
                && d.behaviorTaxonomy && d.behaviorTaxonomy.swing && d.behaviorTaxonomy.swing.label === LBL.swing
                && d.profiles && typeof d.profiles === 'object' && Object.keys(d.profiles).length === Object.keys(FAMOUS_PAYLOAD.data.profiles).length
                && d.version === roster.version;
            check(`H0 richer-web /api/rosters/famous-wallets 返回真名单（${roster.wallets.length} 址 / v${roster.version} / behavior+behaviorTaxonomy+profiles 在场）`, ok,
                JSON.stringify({ status: r.status, success: j && j.success, version: d.version, wallets: d.wallets && d.wallets.length, swing: d.behavior && d.behavior[W.swing], tax: d.behaviorTaxonomy && d.behaviorTaxonomy.swing }));
        } catch (e) {
            check('H0 richer-web /api/rosters/famous-wallets 返回真名单', false, String(e && e.message || e));
        }
    }
    fs.mkdirSync('/tmp/rj-cdp', { recursive: true });
    const profileDir = PROFILE_DIR || `/tmp/rj-cdp/prof-famousgrp-${Date.now()}`;
    fs.mkdirSync(path.dirname(profileDir), { recursive: true });
    const chrome = spawnChrome({ cdpPort: PORT, profileDir, noExternalNet: NO_EXTERNAL_NET, windowSize: '1440,1400' });
    let ws;
    let exitCode = 1;
    try {
        let target;
        for (let i = 0; i < 80 && !target; i++) {
            try { const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); target = list.find((t) => t.type === 'page'); } catch (e) { /* not up yet */ }
            if (!target) await sleep(250);
        }
        if (!target) throw new Error('Chrome 调试口未就绪');
        ws = new WebSocket(target.webSocketDebuggerUrl);
        await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
        let seq = 0; const pending = new Map(); const pageErrors = [];
        ws.onmessage = (evd) => {
            const m = JSON.parse(evd.data);
            if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
            if (m.method === 'Runtime.exceptionThrown') pageErrors.push('exception: ' + String(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text).slice(0, 300));
            if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') pageErrors.push('console.error: ' + (m.params.args || []).map((a) => a.value || a.description || '').join(' ').slice(0, 200));
        };
        const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
        const ev = async (expression) => {
            const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
            if (r.result.exceptionDetails) throw new Error('页面脚本异常: ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text));
            return r.result.result.value;
        };
        const waitFor = async (expression, label, timeoutMs = 60000) => {
            const t0 = Date.now();
            while (Date.now() - t0 < timeoutMs) { if (await ev(expression)) return true; await sleep(250); }
            throw new Error('等待超时: ' + label);
        };
        await send('Page.enable'); await send('Runtime.enable');
        // /api 打桩（先于页面脚本）：famous 名单 = 真文件按路由形状组装；ticks = 夹具；其余 /api = 404（页面各自 fail-open）
        await send('Page.addScriptToEvaluateOnNewDocument', { source: `
            (function () {
                const FIX = { famous: ${JSON.stringify(FAMOUS_PAYLOAD)}, ticks: ${JSON.stringify(TICKS)} };
                const realFetch = window.fetch.bind(window);
                window.fetch = async function (input, init) {
                    const u = typeof input === 'string' ? input : (input && input.url) || '';
                    const j = (obj, status) => ({ ok: status >= 200 && status < 300, status, json: async () => JSON.parse(JSON.stringify(obj)) });
                    if (u.includes('/api/rosters/famous-wallets')) return j(FIX.famous, 200);
                    if (u.includes('/api/rosters/smart-money-wallets')) return j({ success: true, data: { wallets: [], profiles: {}, meta: {} } }, 200);
                    if (u.includes('/api/rosters/arb-bot-wallets')) return j({ success: true, data: { wallets: [], profiles: {} } }, 200);
                    if (u.startsWith('/api/ticks')) return j({ success: true, data: FIX.ticks, pagination: { total: FIX.ticks.length, limit: 5000, offset: 0 } }, 200);
                    if (u.startsWith('/api/buy-point-sets')) return j({ success: true, data: [] }, 200);
                    if (u.startsWith('/api/token-ticks/info')) return j({ success: true, data: null }, 200);
                    if (u.startsWith('/api/')) return j({ success: false, error: 'stub 404' }, 404);
                    return realFetch(input, init);
                };
            })();` });

        // ── 悬停与读数 ──
        const moveMouse = async (x, y) => { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(x), y: Math.round(y) }); };
        const mouseAway = async () => { await moveMouse(2, 2); await sleep(500); };
        /** 浮框模型（画到 canvas 上的那份文本）+ 整张画布位图哈希；snapshot=true 时把整张画布像素存进 window.__tipAway 当「鼠标不在」的底片 */
        const readTip = (chartExpr, snapshot) => ev(`(() => {
            const ch = ${chartExpr}; const t = ch.tooltip;
            const flat = (a) => (Array.isArray(a) ? a.filter((x) => x != null).map((x) => String(x)) : []);
            const body = Array.isArray(t.body) ? t.body.flatMap((b) => [...flat(b.before), ...flat(b.lines), ...flat(b.after)]) : [];
            let bitmap = 0, full = null;
            try {
                full = ch.ctx.getImageData(0, 0, ch.canvas.width, ch.canvas.height).data;
                for (let i = 0; i < full.length; i += 37) bitmap = (bitmap * 31 + full[i] + full[i + 1] * 7 + full[i + 2] * 13) >>> 0;
            } catch (e) { bitmap = -1; }
            // 浮框盒子区域：相对「鼠标不在」底片，有多少比例的像素变了（浮框连底色一起画，整块盒子都会变）
            let boxDiff = null, box = null;
            if (t && t.opacity === 1 && full && window.__tipAway && window.__tipAway.w === ch.canvas.width) {
                const W = ch.canvas.width;
                const x0 = Math.max(0, Math.floor(t.x)), y0 = Math.max(0, Math.floor(t.y));
                const w = Math.max(0, Math.min(Math.ceil(t.width), W - x0)), h = Math.max(0, Math.min(Math.ceil(t.height), ch.canvas.height - y0));
                box = { x: t.x, y: t.y, w: t.width, h: t.height };
                if (w > 0 && h > 0) {
                    const off = window.__tipAway.d; let diff = 0;
                    for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) {
                        const iOn = ((y0 + yy) * W + (x0 + xx)) * 4, iOff = iOn;
                        if (Math.abs(full[iOn] - off[iOff]) + Math.abs(full[iOn + 1] - off[iOff + 1]) + Math.abs(full[iOn + 2] - off[iOff + 2]) + Math.abs(full[iOn + 3] - off[iOff + 3]) > 24) diff++;
                    }
                    boxDiff = diff / (w * h);
                }
            }
            if (${snapshot ? 'true' : 'false'} && full) window.__tipAway = { w: ch.canvas.width, h: ch.canvas.height, d: full };
            return { opacity: t ? t.opacity : -1, n: t && Array.isArray(t.dataPoints) ? t.dataPoints.length : -1,
                lines: [...flat(t && t.title), ...flat(t && t.beforeBody), ...body, ...flat(t && t.afterBody), ...flat(t && t.footer)], bitmap, boxDiff, box };
        })()`);
        /** 点位像素位置（先把图滚进视口、等布局稳定再量；点位上压着的必须就是这张 canvas） */
        const locate = async (chartExpr, pickJs) => {
            await ev(`(() => { const ch = ${chartExpr}; if (ch) ch.canvas.scrollIntoView({ block: 'center', behavior: 'instant' }); return !!ch; })()`);
            await sleep(700);
            return ev(`(() => {
                const ch = ${chartExpr};
                if (!ch) return { err: '图未建' };
                const pick = ${pickJs};
                if (!pick) return { err: '找不到点位 / 数据集：' + ch.data.datasets.map((d) => d.label).join(',') };
                const el = ch.getDatasetMeta(pick.di).data[pick.pj];
                if (!el || !Number.isFinite(el.x) || !Number.isFinite(el.y)) return { err: '点位没有像素坐标' };
                const r = ch.canvas.getBoundingClientRect();
                const x = r.left + el.x, y = r.top + el.y;
                const top = document.elementFromPoint(x, y);
                return { x, y, isCanvas: top === ch.canvas, top: top ? top.tagName + (top.id ? '#' + top.id : '') : null, w: r.width, h: r.height, group: pick.group };
            })()`);
        };
        /**
         * 真实悬停：鼠标挪开 → 存「鼠标不在」的画布底片；真实鼠标移到点位上 → 读浮框模型 + 画布位图。
         * painted = 整张画布位图变了；boxDiff = 浮框盒子区域内变掉的像素比例（浮框真的画在盒子那儿）。
         * FB_SHOT_DIR=<目录> 时把悬停后的 canvas 位图原样导出成 PNG（画上去的内容，可以肉眼核对）。
         */
        const hoverAndRead = async (chartExpr, pickJs) => {
            const pos = await locate(chartExpr, pickJs);
            if (pos.err || !(pos.w > 0) || !(pos.h > 0)) return { error: (pos && pos.err) || `图没建出来或尺寸为 0 ${JSON.stringify(pos)}` };
            if (!pos.isCanvas) return { error: `点位上压着别的元素（${pos.top}），鼠标事件到不了 canvas` };
            await mouseAway();
            const away = await readTip(chartExpr, true);
            for (const d of [0, 1, 0]) { await moveMouse(pos.x + d, pos.y + d); await sleep(250); }
            await sleep(900);
            const on = await readTip(chartExpr, false);
            if (process.env.FB_SHOT_DIR) {
                fs.mkdirSync(process.env.FB_SHOT_DIR, { recursive: true });
                const tag = `${chartExpr.replace(/[^A-Za-z0-9]+/g, '_').slice(-28)}_${(pos.group || 'plain')}`;
                const dataUrl = await ev(`(() => { const ch = ${chartExpr}; try { return ch.canvas.toDataURL('image/png'); } catch (e) { return null; } })()`);
                if (dataUrl) fs.writeFileSync(path.join(process.env.FB_SHOT_DIR, `${tag}.canvas.on.png`), Buffer.from(String(dataUrl).split(',')[1], 'base64'));
                fs.writeFileSync(path.join(process.env.FB_SHOT_DIR, `${tag}.json`), JSON.stringify({ pos, away: { opacity: away.opacity, bitmap: away.bitmap }, on: { opacity: on.opacity, n: on.n, bitmap: on.bitmap, boxDiff: on.boxDiff, box: on.box, lines: on.lines } }, null, 1));
            }
            return { pos, away, tip: on, painted: away.bitmap !== on.bitmap };
        };
        /** 选点：某个 famous 数据集里该钱包的第 nth 个点（nth 缺省 0）。K 线图的浮框按 index 取点（mode 'index'）——
         *  悬停 Famous买 的 index 1 时，Famous卖 数据集没有 index 1 的点，浮框里就只有这一个 famous 段 */
        const pickFamous = (wallet, side, nth = 0) => `(() => {
            const label = '⭐Famous' + ${JSON.stringify(side)};
            const di = ch.data.datasets.findIndex((d) => String(d.label || '').startsWith(label));
            if (di < 0) return null;
            const idx = ch.data.datasets[di].data.map((p, j) => (p._famous && p._famous.wallet === ${JSON.stringify(wallet)}) ? j : -1).filter((j) => j >= 0);
            const pj = idx[${JSON.stringify(nth)}];
            return pj == null ? null : { di, pj, group: ch.data.datasets[di].data[pj]._famous.group };
        })()`;
        const pickPlain = `(() => {
            let di = ch.data.datasets.findIndex((d) => /^Buy \\(/.test(String(d.label || '')));
            if (di < 0) di = ch.data.datasets.findIndex((d) => Array.isArray(d.data) && d.data.some((p) => p && p._raw));
            if (di < 0) return null;
            const pj = ch.data.datasets[di].data.findIndex((p) => p && p._raw);
            return pj < 0 ? null : { di, pj, group: null };
        })()`;
        const groupLines = (r) => (r.tip.lines || []).filter((l) => l.startsWith('分组: '));
        const fmt = (r) => (r.error ? r.error : JSON.stringify({ opacity: r.tip.opacity, n: r.tip.n, painted: r.painted, boxDiff: r.tip.boxDiff, lines: r.tip.lines }));
        /** 画出来的证据：整张画布位图变了 + 浮框盒子区域 ≥30% 像素变了 */
        const paintedOk = (r) => !r.error && r.painted && r.tip.boxDiff != null && r.tip.boxDiff >= 0.3;
        /** famous 点浮框断言：鼠标不在时浮框灭、移上去亮、恰好一条分组行、分组行在推特名之后 / 钱包之前、画出来了 */
        const famousOk = (r, group, side, bnb) => {
            if (r.error || !(r.away.opacity === 0) || !(r.tip.opacity === 1) || !(r.tip.n >= 1) || !paintedOk(r)) return false;
            const ls = r.tip.lines, gl = `分组: ${group}`;
            if (groupLines(r).join('|') !== gl) return false;
            const iG = ls.indexOf(gl), iW = ls.findIndex((l) => l.startsWith('钱包: ')), iName = ls.findIndex((l) => l.startsWith('@'));
            if (!(iG >= 0 && iW > iG)) return false;
            if (iName >= 0 && !(iName < iG)) return false;
            return ls.some((l) => l.startsWith(`⭐Famous ${side} | ${bnb} BNB`));
        };
        const plainOk = (r) => !r.error && r.away.opacity === 0 && r.tip.opacity === 1 && r.tip.lines.length > 0 && groupLines(r).length === 0 && paintedOk(r);
        /** K 线浮框按「段」看：每个以「⭐Famous 买/卖 | …」开头的段到下一段之前是一个 famous 点的全部行 */
        const sections = (lines) => { const out = []; for (const l of lines) { if (l.startsWith('⭐Famous ')) out.push([l]); else if (out.length) out[out.length - 1].push(l); } return out; };
        /** 一个 famous 段的断言：恰好一条分组行 = 给定的组、在推特名之后 / 钱包之前 */
        const sectionOk = (sec, group) => {
            if (!sec) return false;
            const gl = `分组: ${group}`;
            if (sec.filter((l) => l.startsWith('分组: ')).join('|') !== gl) return false;
            const iG = sec.indexOf(gl), iW = sec.findIndex((l) => l.startsWith('钱包: ')), iName = sec.findIndex((l) => l.startsWith('@'));
            return iG >= 1 && iW > iG && (iName < 0 || (iName >= 1 && iName < iG));
        };
        /** K 线浮框断言：悬停的那个 famous 点（首行 = head）的段分组正确；浮框里其余 famous 段（同 x 附近一并带出来的）也各恰好一条分组行 */
        const klineOk = (r, head, group) => {
            if (r.error || !(r.away.opacity === 0) || !(r.tip.opacity === 1) || !paintedOk(r)) return false;
            const secs = sections(r.tip.lines);
            if (!sectionOk(secs.find((x) => x[0] === head), group)) return false;
            return secs.every((x) => x.filter((l) => l.startsWith('分组: ')).length === 1 && x.some((l) => l.startsWith('钱包: ')) && x.indexOf(x.find((l) => l.startsWith('分组: '))) < x.findIndex((l) => l.startsWith('钱包: ')));
        };
        const pct = (x) => (x == null ? '—' : `${(x * 100).toFixed(0)}%`);

        // ══════════ 信号页 ══════════
        console.log('信号页 /experiment/x/signals');
        pageErrors.length = 0;
        await send('Page.navigate', { url: `${BASE}/experiment/11111111-1111-4111-8111-111111111111/signals` });
        await waitFor(`typeof Chart === 'function' && !!window.experimentSignals`, '页面脚本就绪');
        const s1 = await ev(`(() => ({
            module: typeof window.FamousBehavior === 'object' && typeof window.FamousBehavior.groupLabel === 'function',
            scripts: Array.from(document.scripts).map((s) => s.getAttribute('src') || '').filter((s) => /famous_behavior|experiment_signals|sell_debounce/.test(s)).map((s) => s.replace(/\\?v=.*$/, '')),
            signalsVer: (Array.from(document.scripts).map((s) => s.getAttribute('src') || '').find((s) => s.includes('experiment_signals.js')) || '').replace('/static/js/', ''),
        }))()`);
        check('S1 口径模块先于页面脚本加载：window.FamousBehavior 在；脚本顺序 famous_behavior → sell_debounce → experiment_signals；版本号已涨（> 458）', s1.module
            && s1.scripts.join(',') === '/static/js/famous_behavior.js,/static/js/sell_debounce.js,/static/js/experiment_signals.js' && +String(s1.signalsVer).split('v=')[1] > 458, JSON.stringify(s1));
        await ev(`(async () => { await window.experimentSignals.ensureFamousRoster(); })()`);
        const s2 = await ev(`(() => { const s = window.experimentSignals; return { table: !!s._famousBehavior, swing: s._famousGroup(${JSON.stringify(W.swing)}), unknown: s._famousGroup(${JSON.stringify(W.unknown)}), retail: s._famousGroup(${JSON.stringify(RETAIL)}) }; })()`);
        check(`S2 名单加载：分组查询表建起来（${W.swing.slice(0, 8)}… → ${s2.swing}；样本不足钱包 → ${s2.unknown}；非名单 → ${s2.retail}）`, s2.table && s2.swing === LBL.swing && s2.unknown === LBL.unknown && s2.retail === null, JSON.stringify(s2));
        await ev(`(async () => { const s = window.experimentSignals; s.selectedToken = ${JSON.stringify(TOKEN)}; await s.loadKlineForToken({ address: ${JSON.stringify(TOKEN)}, symbol: 'TST' }); })()`);
        await waitFor(`!!(window.experimentSignals.chart && window.experimentSignals.candleChart)`, '散点图与 K 线建出来');
        await sleep(800);
        const s3 = await hoverAndRead('window.experimentSignals.chart', pickFamous(W.swing, '买'));
        check(`S3 ★散点气泡图：真实悬停中短波段钱包的点（${s3.pos ? `${s3.pos.x.toFixed(0)},${s3.pos.y.toFixed(0)}` : '—'}）→ 鼠标移上去浮框亮、有且只有一条「分组: ${LBL.swing}」、在推特名之后钱包之前、画布上浮框盒子区域 ${pct(s3.tip && s3.tip.boxDiff)} 像素变了`, famousOk(s3, LBL.swing, '买', '0.2469'), fmt(s3));
        const s4 = await hoverAndRead('window.experimentSignals.candleChart', pickFamous(W.swing, '买'));
        check(`S4 ★区块 K 线：悬停中短波段钱包的点 → 它那一段有且只有一条「分组: ${LBL.swing}」（同一并带出的极短收割卖出段 =「分组: ${LBL.scalper}」${s4.tip && sections(s4.tip.lines || []).some((x) => x[0].startsWith('⭐Famous 卖')) ? '，已在场核对' : ''}）、画布上浮框盒子区域 ${pct(s4.tip && s4.tip.boxDiff)} 像素变了`, klineOk(s4, '⭐Famous 买 | 0.2469 BNB', LBL.swing), fmt(s4));
        const s3b = await hoverAndRead('window.experimentSignals.chart', pickFamous(W.scalper, '卖'));
        check(`S3b 散点气泡图：悬停极短收割钱包的点 → 「分组: ${LBL.scalper}」`, famousOk(s3b, LBL.scalper, '卖', '0.3634'), fmt(s3b));
        const s5 = await hoverAndRead('window.experimentSignals.chart', pickPlain);
        check('S5 散点气泡图：悬停普通气泡不出分组行', plainOk(s5), s5.error ? s5.error : JSON.stringify(s5.tip.lines));
        const sigErr = pageErrors.filter((e) => !/stub 404|加载失败|获取实验|HTTP 404|Failed to load resource|点位类型注册表|卖出点位类型注册表|fetchExperiment|loadData|数据加载|narrative|叙事/.test(e));
        check('信号页：无未预期的页面脚本异常（打桩 404 引起的预期报错除外）', sigErr.length === 0, sigErr.slice(0, 4).join('\n    '));

        // ══════════ ticks 页 ══════════
        console.log('ticks 页 /token-ticks');
        pageErrors.length = 0;
        await send('Page.navigate', { url: `${BASE}/token-ticks?token=${TOKEN}` });
        await waitFor(`typeof Chart === 'function' && !!Chart.getChart('tick-chart') && !!Chart.getChart('candle-chart')`, '气泡图与 K 线建出来');
        await sleep(800);
        const t1 = await ev(`(() => ({
            module: typeof window.FamousBehavior === 'object',
            ver: (Array.from(document.scripts).map((s) => s.getAttribute('src') || '').find((s) => s.includes('token-ticks.js')) || ''),
            order: Array.from(document.scripts).map((s) => s.getAttribute('src') || '').filter((s) => /famous_behavior|token-ticks/.test(s)).map((s) => s.replace(/\\?v=.*$/, '')).join(','),
        }))()`);
        check('T1 口径模块先于页面脚本加载；token-ticks.js 版本号已涨（> 1.14）', t1.module && t1.order === '/static/js/famous_behavior.js,/static/js/token-ticks.js' && +String(t1.ver).split('.').pop() > 14, JSON.stringify(t1));
        const t2 = await hoverAndRead(`Chart.getChart('tick-chart')`, pickFamous(W.swing, '买'));
        check(`T2 ★气泡图：真实悬停中短波段钱包的点 → 浮框亮、有且只有一条「分组: ${LBL.swing}」、画布上浮框盒子区域 ${pct(t2.tip && t2.tip.boxDiff)} 像素变了`, famousOk(t2, LBL.swing, '买', '0.2469'), fmt(t2));
        const t3 = await hoverAndRead(`Chart.getChart('candle-chart')`, pickFamous(W.swing, '买', 1));
        check(`T3 ★K 线：悬停同一笔 → 有且只有一条「分组: ${LBL.swing}」、画布上浮框盒子区域 ${pct(t3.tip && t3.tip.boxDiff)} 像素变了`, famousOk(t3, LBL.swing, '买', '0.3000'), fmt(t3));
        const t3b = await hoverAndRead(`Chart.getChart('tick-chart')`, pickFamous(W.unknown, '买'));
        check(`T3b 气泡图：样本不足钱包 → 「分组: ${LBL.unknown}」`, famousOk(t3b, LBL.unknown, '买', '0.3000'), fmt(t3b));
        const t4 = await hoverAndRead(`Chart.getChart('tick-chart')`, pickPlain);
        check('T4 气泡图：悬停普通气泡不出分组行', plainOk(t4), t4.error ? t4.error : JSON.stringify(t4.tip.lines));
        const tksErr = pageErrors.filter((e) => !/stub 404|HTTP 404|Failed to load resource/.test(e));
        check('ticks 页：无未预期的页面脚本异常', tksErr.length === 0, tksErr.slice(0, 4).join('\n    '));

        exitCode = fail ? 1 : 0;
        console.log(fail === 0 ? `\n✅ ${pass} 项全绿` : `\n❌ ${fail} 失败 / ${pass} 通过`);
    } catch (e) {
        console.error('冒烟异常:', e.stack || e.message);
        exitCode = 1;
    } finally {
        try { ws && ws.close(); } catch (e) { /* ignore */ }
        killChrome(chrome);
        if (server) server.close();
        if (rust) rust.stop();
        if (rust) await rust.waitExited(2000);
    }
    process.exit(exitCode);
})().catch((e) => { console.error('EXC', e.stack || e.message); if (server) server.close(); process.exit(1); });
