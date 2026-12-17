/**
 * 交易者详情页（/trader/:address）真实 DOM 核对（零依赖：本机 Chrome headless + CDP over WebSocket）。
 * 2026-11-30 事故修复冒烟：交易记录 / 实验分布 / 画像「空」。
 * 前置：本地 web 实例已在跑（严禁在远程服务器起 web）。页面模板与静态 JS 按请求读=即时生效；
 *       接口由 CDP Fetch 域拦截返回夹具（进程内路由代码新旧不影响本核对，零 DB 零落库）。
 * 用法：node scripts/tmp-trader-detail-realdom.cjs [baseUrl=http://localhost:3010]
 * 场景：S1 索引未建·久未活跃钱包（交易记录超时 + 画像窗口内零成交）
 *       S2 索引建好后（交易记录 6 笔 + 实验分布 + 非空画像）
 *       S3 画像接口超时（error+hint 上屏，不吞成空画像）
 *       S4 接口未返回统计窗口（旧进程形状）→ 显式提示
 */
'use strict';
const { spawn } = require('child_process');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9700 + Math.floor(Math.random() * 200);
const BASE = process.argv[2] || 'http://localhost:3010';
const ADDR = '0xd6dd33a78a164ff3df79e47b800562c6a51e15ff';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0; let fail = 0;
const check = (name, ok, detail) => { if (ok) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}${detail ? '\n    ' + detail : ''}`); } };

// ── 夹具（接口响应形状 = web-server.js 两个路由的现行契约）──
const TIMEOUT_HINT = '按钱包地址检索 wss_price_ticks 依赖 sender_address / trader_address 索引（scripts/sql/create-index-wss-ticks-wallet.sql）；索引缺失时，成交不在表尾附近的钱包会查询超时。';
const WIN = { days: 14, fromIso: '2026-11-16T02:55:00.000Z', toIso: '2026-11-30T02:55:00.000Z' };
const EXP_A = '11111111-1111-4111-8111-111111111111';
const EXP_B = '22222222-2222-4222-8222-222222222222';
const TOK1 = '0xtok-0001';
const TOK2 = '0xtok-0002';
const TRADES = [ // 2026-10-18~19，六笔：买 2 卖 4、2 个代币（形状参照离线画像表该钱包的统计量；金额为示意值）
  { id: 9000006, block_time: '2026-10-19T02:30:00+00:00', token_address: TOK2, trade_type: 'sell', bnb_amount: 0.4, price_usd: 0.000012, experiment_id: null, tx_hash: '0xh6', platform: 'flap' },
  { id: 9000005, block_time: '2026-10-19T01:10:00+00:00', token_address: TOK2, trade_type: 'sell', bnb_amount: 0.3, price_usd: 0.000011, experiment_id: EXP_B, tx_hash: '0xh5', platform: 'flap' },
  { id: 9000004, block_time: '2026-10-18T14:00:00+00:00', token_address: TOK1, trade_type: 'sell', bnb_amount: 0.2, price_usd: 0.000009, experiment_id: EXP_A, tx_hash: '0xh4', platform: 'fourmeme' },
  { id: 9000003, block_time: '2026-10-18T13:00:00+00:00', token_address: TOK1, trade_type: 'sell', bnb_amount: 0.1092865647725162, price_usd: 0.0000085, experiment_id: EXP_A, tx_hash: '0xh3', platform: 'fourmeme' },
  { id: 9000002, block_time: '2026-10-18T10:00:00+00:00', token_address: TOK2, trade_type: 'buy', bnb_amount: 0.5, price_usd: 0.000006, experiment_id: EXP_B, tx_hash: '0xh2', platform: 'flap' },
  { id: 9000001, block_time: '2026-10-18T09:00:00+00:00', token_address: TOK1, trade_type: 'buy', bnb_amount: 0.5, price_usd: 0.000005, experiment_id: EXP_A, tx_hash: '0xh1', platform: 'fourmeme' },
];
const PROFILE6 = { rawTotal: 2, tokenCount: 2, tickCount: 6, buyCount: 2, sellCount: 4, totalBnb: 1.0092865647725162, avgBnb: 0.1682, avgHoldSeconds: 0,
  buckets: { total: 2, dust: 0, tiny: 0, small: 0, medium: 2, big: 0 }, badAction: false, largeTradeCount: 0, effectiveTradeCount: 0, source: 'realtime', dataThroughMs: null };
const SCORE6 = { score: 1.85, breakdown: { volume: { raw: 1.0093, score: 0.6 }, avg: { raw: 0.1682, score: 1 }, bad: { raw: 0, score: 0 }, hold: { raw: 0, score: 0.25 } } };
const PROFILE0 = { rawTotal: 0, tokenCount: 0, tickCount: 0, buyCount: 0, sellCount: 0, totalBnb: 0, avgBnb: 0, avgHoldSeconds: 0, buckets: { total: 0 }, badAction: false, source: 'realtime' };

const SCENARIOS = {
  S1: {
    label: 'S1 索引未建·久未活跃钱包（交易记录超时 + 画像窗口内零成交）',
    trades: [500, { success: false, code: 'statement_timeout', error: '查询超时：按钱包地址检索交易记录未能按时完成', hint: TIMEOUT_HINT }],
    profile: [200, { success: true, data: { address: ADDR, window: WIN, empty: true, offline: null, incremental: PROFILE0, profile: PROFILE0, score: { score: 0.25, breakdown: {} }, nature: { bucket: 'new_wallet', dims: {} } } }],
    wallets: [200, { success: true, data: null }],
  },
  S2: {
    label: 'S2 索引建好后（交易记录 6 笔 + 实验分布 + 非空画像）',
    trades: [200, { success: true, traderAddress: ADDR, caliber: 'sender_address || trader_address', total: 6, truncated: false,
      tokenSymbols: { [TOK1]: 'ALPHA', [TOK2]: 'BETA' }, tokenPlatforms: { [TOK1]: 'fourmeme', [TOK2]: 'flap' },
      tokenClassifications: { [TOK1]: { category: 'wash', source: 'offline', maxMcap: 52000 } }, experimentInfo: { [EXP_A]: { name: '虚拟A', mode: 'virtual' }, [EXP_B]: { name: '回测B', mode: 'backtest' } },
      data: TRADES }],
    profile: [200, { success: true, data: { address: ADDR, window: WIN, empty: false, offline: null, incremental: PROFILE6, profile: PROFILE6, score: SCORE6, nature: { bucket: 'retail', dims: {} } } }],
    wallets: [200, { success: true, data: { name: '测试标注', category: '观察', chain: 'BSC' } }],
  },
  S3: {
    label: 'S3 画像接口超时（error+hint 上屏，不吞成空画像）',
    trades: [200, { success: true, traderAddress: ADDR, caliber: 'sender_address || trader_address', total: 0, truncated: false, tokenSymbols: {}, tokenPlatforms: {}, tokenClassifications: {}, experimentInfo: {}, data: [] }],
    profile: [500, { success: false, error: `fetchWalletTicks 失败 ${ADDR.slice(0, 10)}: canceling statement due to statement timeout`, code: 'statement_timeout', hint: TIMEOUT_HINT }],
    wallets: [200, { success: true, data: null }],
  },
  S4: {
    label: 'S4 接口未返回统计窗口（旧进程形状）→ 显式提示',
    trades: [500, { success: false, code: 'statement_timeout', error: '查询超时：按钱包地址检索交易记录未能按时完成', hint: TIMEOUT_HINT }],
    profile: [200, { success: true, data: { address: ADDR, offline: null, incremental: PROFILE0, profile: PROFILE0, score: { score: 0.25, breakdown: {} }, nature: { bucket: 'new_wallet', dims: {} } } }],
    wallets: [200, { success: true, data: null }],
  },
};

(async () => {
  require('fs').mkdirSync('/tmp/rj-cdp', { recursive: true });
  const prof = `/tmp/rj-cdp/prof-trader-${Date.now()}`;
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1440,1400', 'about:blank'], { stdio: 'ignore' });
  try {
    let target;
    for (let i = 0; i < 60 && !target; i++) {
      try { const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); target = list.find((t) => t.type === 'page'); } catch (e) { /* not up yet */ }
      if (!target) await sleep(250);
    }
    if (!target) throw new Error('Chrome 调试口未就绪');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let seq = 0; const pending = new Map(); const pageErrors = [];
    let scenario = null; const served = { trades: 0, profile: 0, wallets: 0, other: [] };
    const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
      if (m.method === 'Runtime.exceptionThrown') pageErrors.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
      if (m.method === 'Fetch.requestPaused' && scenario) {
        const url = m.params.request.url;
        let key = null;
        if (url.includes(`/api/trader/${ADDR}/trades`)) key = 'trades';
        else if (url.includes(`/api/trader/${ADDR}/analyze-position`)) key = 'profile';
        else if (url.includes(`/api/wallets/${ADDR}`)) key = 'wallets';
        if (!key) { served.other.push(url.replace(BASE, '')); send('Fetch.continueRequest', { requestId: m.params.requestId }); return; }
        served[key]++;
        const [code, body] = SCENARIOS[scenario][key];
        send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: code,
          responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body: Buffer.from(JSON.stringify(body)).toString('base64') });
      }
    };
    const ev = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.result.exceptionDetails) throw new Error('页面脚本异常: ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text));
      return r.result.result.value;
    };
    const waitFor = async (expression, label, timeoutMs = 30000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) { if (await ev(expression)) return true; await sleep(200); }
      throw new Error('等待超时: ' + label);
    };
    await send('Page.enable'); await send('Runtime.enable');
    await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }] });

    let scriptUrl = '';
    for (const name of Object.keys(SCENARIOS)) {
      scenario = name; served.trades = 0; served.profile = 0; served.wallets = 0; served.other = [];
      console.log(`\n${SCENARIOS[name].label}`);
      // 每场景不同 query：同 URL 再导航≠重载
      await send('Page.navigate', { url: `${BASE}/trader/${ADDR}?_cb=${name}-${Date.now()}` });
      await waitFor(`!!window.traderDetail`, 'traderDetail 实例');
      // 三条请求全部应答且渲染落定（实验分布面板离开「加载中…」、画像区离开「分析中/加载中」）
      await waitFor(`(() => {
        const b = document.getElementById('experiment-breakdown'), p = document.getElementById('tpa-analyze-result');
        return b && p && !/加载中/.test(b.textContent) && !/加载中|分析中/.test(p.textContent);
      })()`, '接口应答与渲染');
      await sleep(600);
      const dom = await ev(`(() => {
        const t = (id) => (document.getElementById(id) || {}).textContent || '';
        const rows = [...document.querySelectorAll('#trades-tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent.trim().replace(/\\s+/g, ' ')));
        return {
          script: (performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('trader_detail.js')) || '').replace(location.origin, ''),
          address: t('trader-address'), summary: t('trader-summary'),
          stats: ['stat-total', 'stat-buys', 'stat-sells', 'stat-volume', 'stat-tokens', 'table-info', 'page-info'].map(t),
          emptyHidden: document.getElementById('empty-state').classList.contains('hidden'), emptyHtml: document.getElementById('empty-state').innerHTML,
          breakdown: t('experiment-breakdown'), breakdownHtml: document.getElementById('experiment-breakdown').innerHTML,
          profileHtml: document.getElementById('tpa-analyze-result').innerHTML, profileMeta: t('wallet-profile-meta'),
          truncatedHidden: document.getElementById('truncated-notice').classList.contains('hidden'),
          rows, rowsHtml: document.getElementById('trades-tbody').innerHTML,
        };
      })()`);
      scriptUrl = dom.script;
      const P = dom.profileHtml, B = dom.breakdown, E = dom.emptyHtml;
      const noPending = !/加载中|分析中/.test(P + B + dom.summary + dom.rows.join(' '));
      if (name === 'S1') {
        check('交易记录：超时 error 上屏', /查询超时：按钱包地址检索交易记录未能按时完成/.test(E), E.slice(0, 200));
        check('交易记录：hint（索引依赖说明）上屏', /create-index-wss-ticks-wallet\.sql/.test(E));
        check('实验分布：失败态（不再停在「加载中…」）', /交易记录加载失败，无法聚合实验分布/.test(B), B.slice(0, 120));
        check('统计卡片：失败不冒充 0（显示 -）', dom.stats.slice(0, 5).every((s) => s === '-'), JSON.stringify(dom.stats));
        check('画像：明示统计窗口与「近 14 天内成交」', /统计窗口：/.test(P) && /近 14 天内成交，实时计算/.test(P) && /→/.test(P), P.slice(0, 300));
        check('画像：窗口内零成交的明确提示', /该钱包在统计窗口内没有成交记录，画像为空/.test(P));
        check('画像：不渲染评分 / 一排 0 / 离线空框', !/钱包评分|离线|实时画像|三段对比/.test(P), P.slice(0, 300));
      } else if (name === 'S2') {
        // 页面「BNB 总量」= 买卖 bnb_amount 直接求和 = 0.4+0.3+0.2+0.1093+0.5+0.5 = 2.009
        check('统计卡片：6 笔 / 买 2 / 卖 4 / BNB 2.009 / 2 代币', JSON.stringify(dom.stats.slice(0, 5)) === JSON.stringify(['6', '2', '4', '2.009', '2']), JSON.stringify(dom.stats));
        check('头部 summary：笔数 + 钱包口径说明', /共 6 条交易记录，涉及 2 个代币/.test(dom.summary) && /sender_address \|\| trader_address/.test(dom.summary), dom.summary);
        check('交易表 6 行、block_time 倒序（BETA BETA ALPHA ALPHA BETA ALPHA）',
          dom.rows.length === 6 && dom.rows.map((r) => (/ALPHA/.test(r[1]) ? 'A' : /BETA/.test(r[1]) ? 'B' : '?')).join('') === 'BBAABA',
          JSON.stringify(dom.rows.map((r) => r[1].slice(0, 24))));
        check('交易表：类型徽章 / 平台 badge / 分类 badge / 实验名+模式 / 代币 symbol 齐全',
          /买入/.test(dom.rows[5][2]) && /卖出/.test(dom.rows[0][2]) && /flap/.test(dom.rows[0][1]) && /fourmeme/.test(dom.rows[5][1]) && /流水盘/.test(dom.rows[5][1]) && /虚拟A/.test(dom.rows[5][5]) && /\[V\]/.test(dom.rows[5][5]) && /\[BT\]/.test(dom.rows[4][5]),
          JSON.stringify(dom.rows[5]));
        check('交易表：分类 badge title 带来源与峰值市值', /title="代币分类（离线 · 峰值 \$52\.0k）"/.test(dom.rowsHtml), (dom.rowsHtml.match(/title="代币分类[^"]*"/) || [''])[0]);
        check('交易表：每行时间是本地化日期时间（非原始 ISO 串）', dom.rows.every((r) => /\d{4}\/\d{1,2}\/\d{1,2}/.test(r[0])), JSON.stringify(dom.rows.map((r) => r[0])));
        check('交易表：无实验归属的行显示「-」实验列', dom.rows[0][5] === '-', JSON.stringify(dom.rows[0][5]));
        check('实验分布：两实验 + 「无实验」桶，笔数/占比正确', /虚拟A/.test(B) && /回测B/.test(B) && /\(无实验\)/.test(B) && /2 笔 \(33\.3%\)/.test(B) && /1 笔 \(16\.7%\)/.test(B), B);
        check('实验分布：各桶买/卖计数正确（虚拟A=买1卖2 / 回测B=买1卖1 / 无实验=卖1）',
          /虚拟A[\s\S]{0,160}?买1\s*卖2/.test(B) && /回测B[\s\S]{0,160}?买1\s*卖1/.test(B) && /\(无实验\)[\s\S]{0,80}?买0\s*卖1/.test(B), B);
        check('画像：窗口行 + 单栏「实时画像」+ 笔数', /统计窗口：/.test(P) && /实时画像/.test(P) && /窗口内 6 笔成交/.test(P), P.slice(0, 400));
        check('画像：钱包评分与庄散性质渲染', /钱包评分/.test(P) && /1\.85/.test(P) && /庄散性质/.test(P) && /散户/.test(P));
        check('画像：无离线/增量/汇总三栏残留', !/离线 profile|实时增量|汇总（最终）|三段对比/.test(P));
        check('画像：人工标注 meta 上屏', /名称: 测试标注/.test(dom.profileMeta) && /人工分类: 观察/.test(dom.profileMeta), dom.profileMeta);
        check('空状态隐藏 / 无截断提示', dom.emptyHidden && dom.truncatedHidden);
      } else if (name === 'S3') {
        check('画像：失败 error + hint 上屏', /画像分析失败/.test(P) && /statement timeout/.test(P) && /create-index-wss-ticks-wallet\.sql/.test(P), P.slice(0, 300));
        check('画像：不被渲染成「窗口内没有成交记录」', !/没有成交记录/.test(P));
        check('交易记录：零笔 → 空状态带口径说明', /该钱包暂无交易记录/.test(E) && /口径 sender_address \|\| trader_address/.test(E), E.slice(0, 200));
        check('实验分布：无交易记录', /无交易记录/.test(B));
        check('统计卡片：0（真实零，非失败）', JSON.stringify(dom.stats.slice(0, 5)) === JSON.stringify(['0', '0', '0', '0', '0']), JSON.stringify(dom.stats));
      } else if (name === 'S4') {
        check('画像：接口未返回统计窗口 → 显式提示（不静默猜窗口）', /接口未返回统计窗口/.test(P) && !/统计窗口：/.test(P), P.slice(0, 300));
      }
      check(`${name} 页面无「加载中/分析中」残留`, noPending);
      check(`${name} 三条接口均被请求（trades/profile/wallets）`, served.trades === 1 && served.profile === 1 && served.wallets === 1, JSON.stringify(served));
      check(`${name} 页面脚本版本号已 bump`, /\?v=1\.2/.test(dom.script), dom.script);
      check(`${name} 页面地址正确`, dom.address === ADDR, dom.address);
    }
    check('全程无页面异常', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
  } catch (e) {
    fail++; console.log('  ✗ 执行失败: ' + (e && e.stack || e));
  } finally {
    try { chrome.kill('SIGKILL'); } catch (e) { /* ignore */ }
  }
  console.log(`\n真实 DOM 核对：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})();
