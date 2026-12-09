#!/usr/bin/env node
'use strict';
// ticks 页 URL 直达时间窗（?within=<秒>）——真实 DOM 冒烟（零依赖：本机 Chrome headless + CDP over WebSocket）
// 用法：node scripts/tmp-token-ticks-within-smoke.cjs [token地址] [BASE]
// 断言：① 服务端 withinSeconds 窗口语义（以首 tick 时刻为基准的 N 秒上界）
//       ② 页面打开即应用窗口：输入框回填 N、/api/ticks 请求带 withinSeconds、统计总数=窗口内笔数、图可见
//       ③ 对照组：不带 ?within 时输入框为空、请求不带 withinSeconds、统计=全量笔数
//       ④ 非法值（?within=abc / 0 / -5）=忽略，等同不带参数
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9400 + Math.floor(Math.random() * 400);
const BASE = process.argv[3] || 'http://localhost:3010';
const TOK = process.argv[2] || '0x267ffd6fa690049b3680c1a156fbdca0d0f37777';
const WIN = 60;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, actual, expected) => {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}\n    期望 ${e}\n    实际 ${a}`); }
};
const j = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(`HTTP ${r.status} ${u}`); return r.json(); };

(async () => {
  // ── ① 服务端窗口语义 ──
  const allR = await j(`${BASE}/api/ticks?tokenAddress=${TOK}&limit=5000`);
  const winR = await j(`${BASE}/api/ticks?tokenAddress=${TOK}&limit=5000&withinSeconds=${WIN}`);
  const all = allR.data || [], win = winR.data || [];
  if (all.length < 200) throw new Error(`票 ${TOK} 全量仅 ${all.length} 笔——本冒烟需要生命周期足够长的票`);
  const t0 = Date.parse(all[0].block_time);
  const winSpan = win.length ? (Date.parse(win[win.length - 1].block_time) - t0) / 1000 : NaN;
  const allSpan = (Date.parse(all[all.length - 1].block_time) - t0) / 1000;
  console.log(`① 服务端窗口：全量 ${all.length} 笔 / 跨度 ${allSpan.toFixed(0)}s；withinSeconds=${WIN} → ${win.length} 笔 / 末笔距首笔 ${winSpan.toFixed(1)}s`);
  check('窗口内笔数 < 全量', win.length < all.length, true);
  check('窗口末笔距首 tick <= N+1s', winSpan <= WIN + 1, true);
  check('窗口 count 口径=窗口内笔数（分页 total 同步）', winR.pagination ? Number(winR.pagination.total) : win.length, win.length);

  // ── 真实 DOM ──
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-within-smoke-'));
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1440,1000', 'about:blank'], { stdio: 'ignore' });
  let ws = null;
  try {
    let target = null;
    for (let i = 0; i < 40 && !target; i++) {
      await sleep(250);
      try { const list = await j(`http://127.0.0.1:${PORT}/json/list`); target = list.find((t) => t.type === 'page'); } catch { /* Chrome 尚未起 */ }
    }
    if (!target) throw new Error('Chrome 调试端口未就绪');
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP WebSocket 连接失败')); });
    let seq = 0; const pending = new Map();
    const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
      // 记录页面发出的 /api/ticks 请求（Network 域）
      if (m.method === 'Network.requestWillBeSent' && m.params.request.url.includes('/api/ticks')) reqs.push(m.params.request.url);
    };
    let reqs = [];
    await send('Network.enable');
    const evalJs = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.result && r.result.exceptionDetails) throw new Error('页面求值异常: ' + JSON.stringify(r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description));
      return r.result.result.value;
    };
    const open = async (urlSuffix) => {
      reqs = [];
      await send('Page.navigate', { url: `${BASE}/token-ticks?token=${TOK}${urlSuffix}&_cb=${Date.now()}` });
      // 等「交易统计」卡片出数（_loadTableData 完成）——最多 30s
      const st = Date.now();
      let v = null;
      while (Date.now() - st < 30000) {
        await sleep(500);
        v = await evalJs(`(() => { const e = document.getElementById('stat-total'); return e ? e.textContent.trim() : null; })()`);
        if (v && v !== '0') break;
      }
      await sleep(800); // 让第二批请求（表格）也落网
      return evalJs(`(() => ({
        inputValue: (document.getElementById('tick-time-window') || {}).value,
        statTotal: document.getElementById('stat-total').textContent.trim(),
        chartVisible: document.getElementById('chart-wrapper').style.display,
        candleVisible: document.getElementById('candle-chart-wrapper').style.display,
      }))()`);
    };

    // ── ② ?within=60 ──
    const a = await open(`&within=${WIN}`);
    const aReqs = reqs.filter((u) => u.includes('withinSeconds='));
    console.log(`② ?within=${WIN}：统计 ${a.statTotal} 笔｜输入框="${a.inputValue}"｜/api/ticks 请求 ${reqs.length} 次，其中带 withinSeconds ${aReqs.length} 次`);
    check('输入框回填窗口秒数', a.inputValue, String(WIN));
    check('统计总数=窗口内笔数', Number(a.statTotal), win.length);
    check('图表与 K 线可见', [a.chartVisible, a.candleVisible], ['block', 'block']);
    check('首个 /api/ticks 请求带 withinSeconds（打开即应用，非先全量再筛）', reqs.length > 0 && reqs[0].includes(`withinSeconds=${WIN}`), true);
    check('全部 /api/ticks 请求都带 withinSeconds', aReqs.length === reqs.length && reqs.length >= 2, true);

    // ── ③ 对照：不带参数 ──
    const b = await open('');
    const bReqs = reqs.filter((u) => u.includes('withinSeconds='));
    const fullTotal = allR.pagination && Number.isFinite(Number(allR.pagination.total)) ? Number(allR.pagination.total) : all.length;
    console.log(`③ 不带参数：统计 ${b.statTotal} 笔｜输入框="${b.inputValue}"｜带 withinSeconds 请求 ${bReqs.length} 次`);
    check('输入框为空', b.inputValue, '');
    check('统计总数=全量', Number(b.statTotal), fullTotal);
    check('请求不带 withinSeconds', bReqs.length, 0);

    // ── ④ 非法值 ──
    for (const bad of ['abc', '0', '-5']) {
      const c = await open(`&within=${bad}`);
      check(`?within=${bad}（非法）→ 输入框为空、等同不带参数`, [c.inputValue, Number(c.statTotal)], ['', fullTotal]);
    }
  } finally {
    if (ws) { try { ws.close(); } catch { /* 已关闭 */ } }
    chrome.kill();
    await sleep(500);
    try { fs.rmSync(prof, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
  console.log(`\ntoken-ticks ?within= 真实 DOM 冒烟：${pass} 通过，${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('SMOKE_ERR', e.stack || e.message); process.exit(1); });
