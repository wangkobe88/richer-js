/**
 * M6 Gate 6 补口：用 loopback fake PostgREST 小型 fixture 驱动现有 `tmp-signals-leg-lookup-realdom.cjs`，
 * 目标为真实 Rust `richer-web` 二进制（零真实 DB/外网；不替代真实数据集核对）。
 *
 * fixture：1 个虚拟实验（内嵌 strategiesConfig：1 买腿 buy_0_1 + 1 卖腿 sell_0_0，含条件串）+ 1 条
 * 带 position id（strategyId=buy_0_1）的买入信号 + 4 笔 ticks；fake PostgREST 仅内存应答。
 * 运行 `tmp-signals-leg-lookup-realdom.cjs`（R1 脚本版本 / R2 位置 id / R4 卡片条件 === 本腿条件 / R5 无漂移 / R7 无页面异常）。
 *
 * 用法：
 *   node scripts/tmp-signals-rust-leg-lookup-fixture.cjs --rust-bin rust/target/debug/richer-web \
 *        [--profile-dir <cached-chrome-profile>] [--no-external-net]
 * （leg-lookup 脚本自身只新增 CHROME_PROFILE_DIR / NO_EXTERNAL_NET 两个离线测试环境变量，其余口径不变。）
 */
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const { startFakePostgrest, startRustWeb } = require('./lib/rust-web-dom-fixture.cjs');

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
const SERVICE_KEY = 'dom-smoke-fake-service-key-not-real';
const ANON_KEY = 'dom-smoke-fake-anon-key-not-real';
const T0 = Date.parse('2026-12-25T00:00:00.000Z');

const state = {
    experiments: [{
        id: EXP, experiment_name: 'dom-leg-fixture', experiment_description: 'leg lookup fixture', status: 'stopped',
        trading_mode: 'virtual', strategy_type: 'fourmeme_earlyreturn', blockchain: 'bsc', kline_type: '1m',
        config: {
            name: 'dom-leg-fixture',
            strategiesConfig: {
                buyStrategies: [{ id: 'buy_0_1', name: '买入策略 P1', priority: 1, condition: 'tokenAgeSec >= 15 AND currentVsLaunchPct >= 5' }],
                sellStrategies: [{ id: 'sell_0_0', name: '卖出策略 S1', priority: 0, condition: 'profitPercent > 100' }],
            },
        },
        stats: null,
        started_at: '2026-12-25T00:00:00.000Z', stopped_at: '2026-12-25T00:05:00.000Z',
        created_at: '2026-12-25T00:00:00.000Z', updated_at: '2026-12-25T00:00:00.000Z',
    }],
    strategy_signals: [{
        id: '11111111-1111-4111-8111-111111111112', experiment_id: EXP, token_address: TOKEN, token_symbol: 'TST',
        chain: 'bsc', signal_type: 'BUY', action: 'buy', confidence: 0.8, reason: 'fixture',
        metadata: { strategyId: 'buy_0_1', strategyName: '买入策略 P1' }, executed: true,
        created_at: new Date(T0 + 5000).toISOString(),
    }],
    trades: [],
    wss_price_ticks: Array.from({ length: 4 }, (_, i) => ({
        token_address: TOKEN, block_time: new Date(T0 + i * 5000).toISOString(), block_number: 66000000 + i, log_index: 0,
        price_usd: 1e-6, price_bnb: 1e-9, bnb_amount: 0.02, token_amount: 2e7, trade_type: 'buy',
        trader_address: null, sender_address: TOKEN, tx_hash: '0x' + String(i + 1).padStart(64, '0'), price_outlier: false,
    })),
    wss_events: [], experiment_tokens: [], narrative_analysis_rounds: [], cheat_detection: [], token_narrative: [],
    strategy_library: [], gmgn_wallet_profiles: [],
};

(async () => {
    let fake = null, rust = null;
    let code = 1;
    try {
        fake = await startFakePostgrest(state);
        rust = await startRustWeb({ repoRoot: ROOT, bin: RUST_BIN, supabaseUrl: `http://127.0.0.1:${fake.port}`, serviceKey: SERVICE_KEY, anonKey: ANON_KEY });
        console.log(`服务：Rust richer-web 二进制 ${RUST_BIN} → ${rust.base}；fake PostgREST → http://127.0.0.1:${fake.port}`);
        const env = Object.assign({}, process.env);
        if (PROFILE_DIR) env.CHROME_PROFILE_DIR = PROFILE_DIR;
        if (NO_EXTERNAL_NET) env.NO_EXTERNAL_NET = '1';
        const child = spawn(process.execPath, ['scripts/tmp-signals-leg-lookup-realdom.cjs', rust.base, EXP, TOKEN], {
            cwd: ROOT, stdio: 'inherit', env,
        });
        code = await new Promise((resolve) => child.on('exit', (c) => resolve(c == null ? 1 : c)));
    } catch (e) {
        console.error('fixture 运行异常:', e.stack || e.message);
    } finally {
        if (rust) rust.stop();
        if (fake) fake.close();
        if (rust) await rust.waitExited(2000);
    }
    process.exit(code);
})();
