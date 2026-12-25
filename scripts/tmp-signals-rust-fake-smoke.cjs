/**
 * M6 Gate 6 补口：信号页真实 DOM 冒烟——真实 Rust `richer-web` 二进制 + loopback fake PostgREST（零真实 DB/外网）。
 *
 * 背景：`tmp-signals-window-ticks/trade-focus/leg-lookup-realdom.cjs` 需要真实实验数据集（真实 DB 或足够完整的
 * fixture PostgREST）。本脚本证明「Rust 二进制服务真实模板/静态 + 真实 PostgREST 适配器读小型 fixture」下
 * 信号页能完整打开、加载信号、建两张图且无未预期页面异常；**不替代**上述真实数据集三支脚本（它们断言窗口补拉/
 * 成交聚焦/腿条件对账细节），后者仍需 Gate 6 前 182/web 测试环境。
 *
 * 零依赖零 DB 零外网（共享夹具 `scripts/lib/rust-web-dom-fixture.cjs`）：
 *   - 真实二进制：`--rust-bin <path>`（缺省 rust/target/debug/richer-web）。临时 repo-root：templates/static
 *     符号链接到本仓库，default.json 的 ave.apiUrl 改指 loopback，复制真 roster；WEB_PORT=0 系统分配 loopback 端口。
 *   - loopback fake PostgREST（127.0.0.1:0）：仅内存 fixture（1 实验 / 1 买入信号 / 1 成交 / 12 笔 ticks）；
 *     记录并断言每个 /rest/v1 请求带 service key（apikey / Authorization Bearer）——与生产适配器真实走通。
 *   - 本机 Chrome headless + CDP over WebSocket；模板 CDN（chart.js 等）需要本机网络可达或复用已缓存 profile：
 *     `--profile-dir <dir>` 复用缓存 profile，`--no-external-net` 禁止解析非 loopback 主机（配合缓存=零外网）。
 *   - 预期降级：`/api/experiment/:id/narrative-rounds` 与 `POST /api/experiment/:id/narrative` 按 OQ-2 不迁→404，
 *     页面 console.error「获取叙事分析轮次/结论失败: HTTP 404」属已登记降级，单独计数、不算未预期异常。
 *
 * 用法：
 *   node scripts/tmp-signals-rust-fake-smoke.cjs --rust-bin rust/target/debug/richer-web \
 *        [--profile-dir <cached-chrome-profile>] [--no-external-net]
 * 核对：P1 页面加载/实例就绪/加载条隐藏；P2 实验头 = fixture 名；P3 信号=1 且选中 hash 代币；
 *       P4 散点图 + 区块 K 线建出且含 fixture 数据点；P5 DOM 渲染信号卡/代币名；P6 仅预期叙事 404 降级、无未预期异常；
 *       P7 fake PostgREST 收到 experiments/strategy_signals/wss_price_ticks/trades 查询且全带 service key；P8 子进程清理。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { startFakePostgrest, startRustWeb, spawnChrome, killChrome } = require('./lib/rust-web-dom-fixture.cjs');

const ROOT = path.join(__dirname, '..');
const ARGV = process.argv.slice(2);
const argOf = (name) => { const i = ARGV.indexOf(name); return i >= 0 ? ARGV[i + 1] : undefined; };
for (const name of ['--rust-bin', '--profile-dir']) {
    if (ARGV.includes(name) && (!argOf(name) || argOf(name).startsWith('--'))) { console.error(`${name} 需要一个参数`); process.exit(2); }
}
const RUST_BIN = path.resolve(argOf('--rust-bin') || path.join(ROOT, 'rust', 'target', 'debug', 'richer-web'));
const PROFILE_DIR = argOf('--profile-dir') || process.env.CHROME_PROFILE_DIR || '';
const NO_EXTERNAL_NET = ARGV.includes('--no-external-net') || process.env.NO_EXTERNAL_NET === '1';

const EXP = '11111111-1111-4111-8111-111111111111';
const TOKEN = '0x' + 'cc'.repeat(20);
const SIGNAL_ID = '11111111-1111-4111-8111-111111111112';
const TRADE_ID = '22222222-2222-4222-8222-222222222222';
const SERVICE_KEY = 'dom-smoke-fake-service-key-not-real';
const ANON_KEY = 'dom-smoke-fake-anon-key-not-real';
const T0_MS = Date.parse('2026-12-25T00:00:00.000Z');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, ok, detail) => { if (ok) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}${detail ? '\n    ' + detail : ''}`); } };

// ── 小型内存 fixture（表名 = Supabase 表名；行形状对齐 Rust W2/W6 投影）──
const TICKS = Array.from({ length: 12 }, (_, i) => {
    const bn = 0.02 + (i % 4) * 0.01;
    const p = 1e-9 * (1 + i * 0.01);
    return {
        token_address: TOKEN, block_time: new Date(T0_MS + i * 5000).toISOString(), block_number: 66000000 + i, log_index: 0,
        price_usd: p * 745, price_bnb: p, bnb_amount: bn, token_amount: bn / p,
        trade_type: i % 3 === 2 ? 'sell' : 'buy', trader_address: null,
        sender_address: '0x' + String((i % 3) + 1).repeat(40).slice(0, 40),
        tx_hash: '0x' + String(i + 1).padStart(64, '0'), price_outlier: false,
    };
});
const state = {
    experiments: [{
        id: EXP, experiment_name: 'dom-fixture-exp', experiment_description: 'Rust fake PostgREST DOM fixture',
        status: 'stopped', trading_mode: 'virtual', strategy_type: 'fourmeme_earlyreturn',
        blockchain: 'bsc', kline_type: '1m',
        config: { name: 'dom-fixture-exp', strategiesConfig: { buyStrategies: [], sellStrategies: [] } },
        stats: null,
        started_at: '2026-12-25T00:00:00.000Z', stopped_at: '2026-12-25T00:05:00.000Z',
        created_at: '2026-12-25T00:00:00.000Z', updated_at: '2026-12-25T00:00:00.000Z',
    }],
    strategy_signals: [{
        id: SIGNAL_ID, experiment_id: EXP, token_address: TOKEN, token_symbol: 'TST', chain: 'bsc',
        signal_type: 'BUY', action: 'buy', confidence: 0.8, reason: 'fixture buy signal',
        metadata: { strategyId: 'buy_0_1', strategyName: 'P1' }, executed: true,
        created_at: new Date(T0_MS + 5000).toISOString(),
    }],
    trades: [{
        id: TRADE_ID, experiment_id: EXP, token_address: TOKEN, token_symbol: 'TST', trade_direction: 'buy',
        trade_status: 'success', success: true, is_virtual_trade: true, metadata: {},
        created_at: new Date(T0_MS + 6000).toISOString(), executed_at: new Date(T0_MS + 6000).toISOString(),
    }],
    wss_price_ticks: TICKS,
    wss_events: [], experiment_tokens: [], narrative_analysis_rounds: [], cheat_detection: [], token_narrative: [],
    strategy_library: [], gmgn_wallet_profiles: [],
};

(async () => {
    let fake = null, rust = null, chrome = null, cdp = null;
    let exitCode = 1;
    let crashed = false;
    try {
        fake = await startFakePostgrest(state);
        rust = await startRustWeb({ repoRoot: ROOT, bin: RUST_BIN, supabaseUrl: `http://127.0.0.1:${fake.port}`, serviceKey: SERVICE_KEY, anonKey: ANON_KEY });
        console.log(`服务：Rust richer-web 二进制 ${RUST_BIN} → ${rust.base}；fake PostgREST → http://127.0.0.1:${fake.port}`);
        const cdpPort = 9800 + Math.floor(Math.random() * 150);
        fs.mkdirSync('/tmp/rj-cdp', { recursive: true });
        const profileDir = PROFILE_DIR || `/tmp/rj-cdp/prof-signals-rust-${Date.now()}`;
        fs.mkdirSync(path.dirname(profileDir), { recursive: true });
        chrome = spawnChrome({ cdpPort, profileDir, noExternalNet: NO_EXTERNAL_NET, windowSize: '1440,1400' });
        let target;
        for (let i = 0; i < 80 && !target; i++) {
            try { target = (await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json()).find((t) => t.type === 'page'); } catch (e) { /* not up yet */ }
            if (!target) await sleep(200);
        }
        if (!target) throw new Error('Chrome 调试口未就绪');
        cdp = new WebSocket(target.webSocketDebuggerUrl);
        await new Promise((res, rej) => { cdp.onopen = res; cdp.onerror = rej; });
        let seq = 0; const pending = new Map(); const errors = [];
        cdp.onmessage = (ev) => {
            const m = JSON.parse(ev.data);
            if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
            if (m.method === 'Runtime.exceptionThrown') errors.push('exception: ' + String(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text).slice(0, 300));
            if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
                errors.push('console.error: ' + (m.params.args || []).map((a) => a.value || a.description || '').join(' ').slice(0, 300));
            }
        };
        const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, res); cdp.send(JSON.stringify({ id, method, params })); });
        const ev = async (expression) => {
            const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
            if (r.result.exceptionDetails) throw new Error('页面脚本异常: ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text));
            return r.result.result.value;
        };
        const waitFor = async (expression, label, timeoutMs = 45000) => {
            const t0 = Date.now();
            while (Date.now() - t0 < timeoutMs) { if (await ev(expression)) return true; await sleep(200); }
            throw new Error('等待超时: ' + label);
        };
        await send('Page.enable'); await send('Runtime.enable');
        await send('Page.navigate', { url: `${rust.base}/experiment/${EXP}/signals#token=${TOKEN}` });
        await waitFor(`!!(window.experimentSignals && window.experimentSignals._experimentData && (window.experimentSignals.signals || []).length === 1)`, '页面数据就绪');
        await waitFor(`!!(window.experimentSignals.chart && window.experimentSignals.candleChart)`, '散点图与 K 线建出来');
        await sleep(600);
        const info = await ev(`(() => {
            const s = window.experimentSignals;
            const loading = document.getElementById('loading');
            const content = document.getElementById('signals-content');
            const ds = (s.chart && Array.isArray(s.chart.data && s.chart.data.datasets)) ? s.chart.data.datasets : [];
            const candleDs = (s.candleChart && Array.isArray(s.candleChart.data && s.candleChart.data.datasets)) ? s.candleChart.data.datasets : [];
            const countPts = (arr) => arr.reduce((n, d) => n + (Array.isArray(d.data) ? d.data.length : 0), 0);
            return {
                instance: !!s,
                loadingHidden: !!(loading && loading.classList.contains('hidden')),
                contentVisible: !!(content && !content.classList.contains('hidden')),
                expName: s._experimentData && s._experimentData.experimentName,
                header: (document.getElementById('experiment-name') || {}).textContent || '',
                signals: (s.signals || []).length,
                selectedToken: s.selectedToken,
                chart: !!s.chart, candle: !!s.candleChart,
                chartPts: countPts(ds), candlePts: countPts(candleDs),
                bodyText: (document.body.innerText || '').slice(0, 1200),
            };
        })()`);
        check('P1 页面加载：实例就绪、loading 隐藏、signals-content 可见', info.instance && info.loadingHidden && info.contentVisible, JSON.stringify({ instance: info.instance, loadingHidden: info.loadingHidden, contentVisible: info.contentVisible }));
        check('P2 实验头 = fixture 名（dom-fixture-exp）', info.expName === 'dom-fixture-exp' && info.bodyText.includes('dom-fixture-exp'), JSON.stringify({ expName: info.expName, header: info.header }));
        check('P3 信号加载=1 且 URL hash 选中 fixture 代币', info.signals === 1 && String(info.selectedToken).toLowerCase() === TOKEN, JSON.stringify({ signals: info.signals, selectedToken: info.selectedToken }));
        check(`P4 散点图与区块 K 线建出且含 fixture 数据点（散点 ${info.chartPts} 点 / K线 ${info.candlePts} 点）`, info.chart && info.candle && info.chartPts > 0 && info.candlePts > 0, JSON.stringify({ chart: info.chart, candle: info.candle, chartPts: info.chartPts, candlePts: info.candlePts }));
        check('P5 DOM 渲染信号与代币（信号数量: 1 / TST / 0xcccc…）', info.bodyText.includes('信号数量: 1') && info.bodyText.includes('TST') && info.bodyText.includes(TOKEN), info.bodyText.slice(0, 300));
        const narrativeExpected = errors.filter((e) => /获取叙事分析轮次失败|获取叙事分析结论失败/.test(e) && /HTTP 404/.test(e));
        const unexpected = errors.filter((e) => !(/获取叙事分析轮次失败|获取叙事分析结论失败/.test(e) && /HTTP 404/.test(e)));
        check(`P6 无未预期页面异常（预期叙事端点 404 降级 ${narrativeExpected.length} 条：narrative-rounds / narrative 按 OQ-2 不迁）`, unexpected.length === 0, unexpected.slice(0, 4).join('\n    '));
        const tables = new Set(fake.requests.map((r) => r.table));
        const badAuth = fake.requests.filter((r) => r.apikey !== SERVICE_KEY || r.auth !== `Bearer ${SERVICE_KEY}`);
        check('P7 fake PostgREST 收到 experiments/strategy_signals/wss_price_ticks/trades 查询且全部带 service key（apikey + Bearer）',
            ['experiments', 'strategy_signals', 'wss_price_ticks', 'trades'].every((t) => tables.has(t)) && fake.requests.length > 0 && badAuth.length === 0,
            JSON.stringify({ tables: [...tables], requests: fake.requests.length, badAuth: badAuth.length }));
    } catch (e) {
        crashed = true;
        console.error('冒烟异常:', e.stack || e.message);
    } finally {
        try { cdp && cdp.close(); } catch (e) { /* ignore */ }
        killChrome(chrome);
        if (rust) rust.stop();
        if (fake) fake.close();
        const exited = rust ? await rust.waitExited(2000) : true;
        await sleep(200);
        let rustAlive = false;
        if (rust) { try { process.kill(rust.pid, 0); rustAlive = true; } catch (e) { rustAlive = false; } }
        check('P8 子进程清理：Rust 进程已退出（Chrome 进程组已 SIGKILL）', exited && !rustAlive, JSON.stringify({ exited, rustAlive }));
    }
    if (!crashed) {
        exitCode = fail ? 1 : 0;
        console.log(fail === 0 ? `\n✅ ${pass} 项全绿` : `\n❌ ${fail} 失败 / ${pass} 通过`);
    }
    process.exit(exitCode);
})().catch((e) => { console.error('EXC', e.stack || e.message); process.exit(1); });
