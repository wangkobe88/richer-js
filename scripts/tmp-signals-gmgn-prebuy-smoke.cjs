#!/usr/bin/env node
/**
 * 信号页「GMGN 买前快照」卡（T316）——真实 DOM 冒烟（零依赖：本机 Chrome headless + CDP over WebSocket）。
 * 改 signals 页买前 GMGN 卡片渲染后必跑（前端真实 DOM 纪律：stub-DOM 的 _escapeHtml 不做实体转义，
 * raw JSON 的转义只能在真实浏览器里验证）。配套：零 DB 单测 test/_test_gmgn_prebuy.cjs（E9）+
 * stub-DOM 渲染 test/_test_factor_gate_categories.cjs（C9 段）。
 *
 * 前置：本地 web 实例已在跑（严禁在远程服务器起 web）。只读 GET，零落库。
 * 用法：node scripts/tmp-signals-gmgn-prebuy-smoke.cjs [baseUrl=http://localhost:3010] [expId]
 *       缺省实验=现行虚拟实验 7ffcee37（任意有信号的实验均可——卡片用注入的样例信号渲染，
 *       不依赖库里已有 gmgnPreBuy 数据）。
 * 覆盖：P0 页面脚本版本 v458 / P1 ok 卡片（标题·徽章·耗时·关键指标·注意力比值）/
 *       P2 ★raw JSON 经真实 _escapeHtml 转义（img onerror 注入零命中、pre 内文本原样可见）/
 *       P3 超时/未索引/异常三种放行徽章 / P4 无该段的历史行零痕迹 / P5 卡片位置（旧 GMGN 第三层块之后）/
 *       P6 全程无页面异常
 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9700 + Math.floor(Math.random() * 200);
const BASE = process.argv[2] || 'http://localhost:3010';
const EXP = process.argv[3] || '7ffcee37-7b81-409b-89a6-d9424043ad1a';
const VIEW = { width: 1440, height: 1000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, actual, expected) => {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}\n    期望 ${e}\n    实际 ${a}`); }
};

(async () => {
  fs.mkdirSync('/tmp/rj-cdp', { recursive: true });
  const prof = `/tmp/rj-cdp/prof-gmgn-${Date.now()}`;
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', `--window-size=${VIEW.width},${VIEW.height}`, 'about:blank'], { stdio: 'ignore' });
  try {
    let target;
    for (let i = 0; i < 80 && !target; i++) {
      try { const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); target = list.find((t) => t.type === 'page'); } catch (e) { /* not up yet */ }
      if (!target) await sleep(250);
    }
    if (!target) throw new Error('Chrome 调试口未就绪');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let seq = 0; const pending = new Map(); const pageErrors = [];
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
      if (m.method === 'Runtime.exceptionThrown') pageErrors.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') pageErrors.push('console.error: ' + m.params.args.map((a) => a.value ?? a.description).join(' '));
    };
    const send = (method, params = {}, timeoutMs = 20000) => new Promise((res, rej) => {
      const id = ++seq; pending.set(id, res);
      ws.send(JSON.stringify({ id, method, params }));
      // 页面主线程被慢请求/大列表渲染占住时 Runtime.evaluate 不回包——超时显式报错，不静默挂死
      setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error(`CDP ${method} ${timeoutMs}ms 未回包（页面主线程忙）`)); } }, timeoutMs).unref();
    });
    const ev = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.result.exceptionDetails) throw new Error('页面脚本异常: ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text));
      return r.result.result.value;
    };
    await send('Page.enable'); await send('Runtime.enable');
    await send('Page.navigate', { url: `${BASE}/experiment/${EXP}/signals` });
    // 就绪条件=页面实例已创建（DOMContentLoaded 即建）；卡片渲染不依赖信号数据——本地 web 直连
    // Supabase 慢，不等 signals 列表落位（等它会让冒烟挂死）
    let instReady = false;
    for (let i = 0; i < 60 && !instReady; i++) {
      instReady = await ev('!!window.experimentSignals').catch(() => false);
      if (!instReady) await sleep(500);
    }
    if (!instReady) throw new Error('页面实例未创建（experimentSignals 不存在）');

    const pre = (status, extra = {}) => ({ status, passed: true, reason: null, failReason: null, fetchedAt: 1, durationMs: 277, fromCache: false,
      summary: { visitingCount: 12, holderCount: 7, priceUsd: 2.35e-6, marketCapUsd: 23500000, hotLevel: 1, liquidity: 4.768, imageDupCount: 3,
        launchpad: 'flap', launchpadStatus: 0, launchpadProgress: 0.0003,
        walletTags: { topWallets: 17, bundlerWallets: 3, bundlerRatio: 17.6, sniperWallets: 14, freshWallets: 5, smartWallets: 1, whaleWallets: 0,
          renownedWallets: 1, ratTraderWallets: 0, creatorWallets: 1 },
        stat: { topRatTraderPct: 0, topBundlerTraderPct: 0.12, botDegenRate: 0.2353 },
        dev: { creatorTokenStatus: 'creator_close', creatorOpenCount: 35, issuerTokenCount: 0 }, link: {} },
      attention: { buyWallets: 3, buyVolumeBnb: 1.2, visitorsPerBuyer: 4, visitorsPerBuyBnb: 10 },
      raw: { visiting_count: 12, holder_count: 7, xss: '<img src=x onerror=alert(1)>', q: 'a"b' }, ...extra });

    const cases = {
      ok: { gmgnPreBuy: pre('ok') },
      timeout: { gmgnPreBuy: pre('timeout', { summary: null, attention: null, raw: null, failReason: 'timeout(3000ms)' }) },
      not_indexed: { gmgnPreBuy: pre('not_indexed', { summary: null, attention: null, raw: null }) },
      error: { gmgnPreBuy: pre('error', { summary: null, attention: null, raw: null, failReason: 'error: HTTP 500' }) },
      none: { signalGate: { legId: 't0', triggerNo: 1, maxTriggers: 1, bpPassLevels: ['good', 'neutral'] } },
      pos: { gmgnCheck: { passed: true, evaluated: true, factors: { gmgnRiskCovered: 1, gmgnBundlerWalletRatio: 20, gmgnVisitingCount: 4 }, reason: null },
        gmgnPreBuy: pre('ok') },
    };

    // 一次求值跑完全部场景（不与后台大列表渲染抢主线程；容器检查限定在 border-cyan-700 卡片内，
    // 避开信号卡本身的代币头像 img[onerror] 与外层整段 metadata 原始 JSON 折叠块）
    const RES = await ev(`(() => {
      const inst = window.experimentSignals;
      const scriptSrc = [...document.querySelectorAll('script')].map((s) => s.src).find((s) => s.includes('experiment_signals.js')) || null;
      const runOne = (md) => {
        const sig = { id: 'sig-gmgn-smoke', action: 'buy', signal_type: 'BUY', signal_timestamp: '2026-12-14T08:00:00Z',
          token_symbol: 'CI', token_address: '0x4136e492bc6bec2820ad5d62714a1f90f1c37777',
          executed: true, execution_status: 'executed', failure_message: null, strategy_name: 'P19', price: 2.35e-6, current_price: 2.35e-6,
          metadata: md };
        const el = inst.createSignalCard(sig);
        document.body.appendChild(el);
        const card = el.querySelector('.border-cyan-700');
        const txt = el.textContent;
        const ctxt = card ? card.textContent : '';
        const out = {
          hasCard: !!card,
          title: ctxt.includes('GMGN 买前快照（Token API · 下单前实时）'),
          badge: card ? [...card.querySelectorAll('span')].map((s) => s.textContent.trim()).filter((t) => /已获取|放行/.test(t)) : [],
          duration: /耗时 \\d+ms/.test(ctxt) ? (ctxt.match(/耗时 \\d+ms/) || [])[0] : null,
          vc: ctxt.includes('实时观看人数: 12'),
          holders: ctxt.includes('持有人数: 7'),
          bundler: ctxt.includes('3/17 (17.6%)'),
          sfr: ctxt.includes('14 / 5 / 0'),
          swk: ctxt.includes('1 / 0 / 1'),
          rates: ctxt.includes('0.0% / 12.0% / 23.5%'),
          dev: ctxt.includes('creator_close / 35 / 0'),
          att: ctxt.includes('访客/买家 4.0') && ctxt.includes('访客/BNB 10.0'),
          failReason: /📝/.test(ctxt) ? (ctxt.match(/📝[^\\n]*/) || [])[0].trim() : null,
          imgInject: card ? card.querySelectorAll('img').length : 0,
          scriptInject: card ? card.querySelectorAll('script').length : 0,
          preRawText: (card && card.querySelector('pre') ? card.querySelector('pre').textContent : ''),
          cardCount: (txt.match(/GMGN 买前快照/g) || []).length,
          idxOldGmgn: txt.indexOf('GMGN 风险检查（买前第三层实时）'),
          idxNew: txt.indexOf('GMGN 买前快照'),
        };
        el.remove();
        return out;
      };
      const cases = ${JSON.stringify(cases)};
      const results = {};
      for (const [k, md] of Object.entries(cases)) results[k] = runOne(md);
      return { scriptSrc, hasInst: !!inst, results };
    })()`);

    console.log(`实验 ${EXP} | 页面实例=${RES.hasInst} | 脚本=${RES.scriptSrc}`);

    console.log('P0 页面脚本版本');
    check('P0 experiment_signals.js?v=458', /experiment_signals\.js\?v=458$/.test(RES.scriptSrc || ''), true);

    console.log('P1 ok 卡片');
    const r1 = RES.results.ok;
    check('P1a 标题 + 已获取徽章 + 耗时', [r1.hasCard, r1.title, r1.badge.includes('✅ 已获取'), r1.duration], [true, true, true, '耗时 277ms']);
    check('P1b 关键指标（观看人数/持有人/bundler/sniper·fresh·rat/smart·whale·KOL/三率/dev）',
      [r1.vc, r1.holders, r1.bundler, r1.sfr, r1.swk, r1.rates, r1.dev], [true, true, true, true, true, true, true]);
    check('P1c 注意力比值行（访客/买家 4.0 · 访客/BNB 10.0）', r1.att, true);
    check('P1d 卡片恰一张', r1.cardCount, 1);

    console.log('P2 ★raw JSON 转义（真实 DOM）');
    check('P2a ★卡片内 img/script 注入零命中', [r1.imgInject, r1.scriptInject], [0, 0]);
    check('P2b pre 内原始文本原样可见（转义不丢字符）', r1.preRawText.includes('<img src=x onerror=alert(1)>') && r1.preRawText.includes('"holder_count": 7'), true);

    console.log('P3 三种放行徽章');
    const rt = RES.results.timeout;
    check('P3a 超时·放行 + 原因', [rt.badge.includes('⏱ 超时·放行'), /timeout\(3000ms\)/.test(rt.failReason || '')], [true, true]);
    check('P3a2 超时卡无指标区无 pre', [rt.vc, rt.preRawText], [false, '']);
    check('P3b 未索引·放行', RES.results.not_indexed.badge.includes('⚠️ 未索引·放行'), true);
    const re = RES.results.error;
    check('P3c 异常·放行 + 原因', [re.badge.includes('⚠️ error·放行'), (re.failReason || '').includes('HTTP 500')], [true, true]);

    console.log('P4 历史行（无该段）零痕迹');
    check('P4 无 gmgnPreBuy 段不渲染卡片', [RES.results.none.hasCard, RES.results.none.cardCount], [false, 0]);

    console.log('P5 卡片位置');
    const r5 = RES.results.pos;
    check('P5 旧 GMGN 第三层审计块在前、新买前快照卡在后', r5.idxOldGmgn > 0 && r5.idxOldGmgn < r5.idxNew, true);

    console.log('P6 页面异常');
    check('P6 全程无未预期页面异常', pageErrors, []);

    console.log(`\nGMGN 买前快照卡真实 DOM 冒烟：${pass} 通过 / ${fail} 失败`);
    ws.close();
    process.exitCode = fail ? 1 : 0;
  } finally {
    // 清理：先等 Chrome 退出再删 profile（直接删会与进程退出竞争 → EACCES Directory not empty）；清理失败不影响冒烟结论
    try { chrome.kill('SIGKILL'); await Promise.race([new Promise((r) => chrome.once('exit', r)), sleep(3000)]); } catch (e) { /* 已退出 */ }
    try { fs.rmSync(prof, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { console.warn(`⚠️ Chrome 临时 profile 未清干净（不影响结论）: ${e.message}`); }
  }
})().catch((e) => { console.error('❌ 冒烟脚本异常:', e.message); process.exitCode = 1; });
