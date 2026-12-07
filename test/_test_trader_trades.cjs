#!/usr/bin/env node
/**
 * 交易者详情页（/trader/:address）单测——零 DB 零网络（2026-11-30 事故修复）
 *
 * 事故现场：页面「交易记录 / 实验分布」恒空、「画像」恒空。
 *   ① GET /api/trader/:address/trades 旧查询 `trader_address = X AND price_outlier = false
 *      ORDER BY block_time DESC LIMIT/OFFSET`：trader_address 无索引，wss_price_ticks 1100 万行下
 *      全表扫描 + 全表排序必撞 statement timeout（8s）→ 500。且 trader 口径漏掉经聚合路由的交易。
 *   ② 画像 = 近 14 天窗口实时统计（T264 起离线快照退役），久未活跃钱包窗口内零成交=全 0，
 *      页面照渲染一排 0 +「无离线 profile」空框，无任何口径说明。
 *   ③ 交易记录接口 500 时「实验分布」面板永远停在「加载中…」。
 *
 * 覆盖矩阵：
 *   A. 地址校验（地址拼入 PostgREST .or() 过滤串=注入面）+ 过滤串与画像取数逐字对锁
 *   B. 检索形状：id 倒序 keyset 分页（桩=内存迷你表，按过滤串解析语义筛行）——
 *      形状锁 / 事故现场反证（无 ORDER BY block_time、无 offset 分页）/ 翻页无重无漏 /
 *      不足一页即止 / 截断 / 排序 / 超时显式抛
 *   C. 路由接线源码锁（web-server.js）+ 画像窗口公式对锁（tpa-gate.js）
 *   D. analyzeWallet：window / empty / 查询失败不吞成空画像
 *   E. 前端 trader_detail.js（vm + 假 DOM）：画像空态 / 窗口明示 / 失败态 / 口径展示
 *
 * 用法：node test/_test_trader_trades.cjs
 */
'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const svc = require(path.join(ROOT, 'src/web/services/trader-trades.js'));

let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
async function checkAsync(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}

const ADDR = '0xd6dd33a78a164ff3df79e47b800562c6a51e15ff';
const OTHER = '0x1111111111111111111111111111111111111111';
const ROUTER = '0x1de460f363af910f51726def188f9004276bf4bc';

// ── supabase 链式桩：内存迷你表，忠实模拟 PostgREST 过滤/排序/limit 语义 ──
// wss_price_ticks：过滤语义从被测代码传入的 .or() 串解析得出（不硬编码答案）；出现未约定的调用形状直接抛错。
// 其它表（路由后半段补全用的 experiment_tokens / experiments）：原样返回夹具行。
// 形状 = `and(sender_address.is.null,trader_address.eq.X),sender_address.eq.X`（PostgREST 顶层 or 逗号分隔，第二臂无外层括号）
const OR_SHAPE = /^and\(sender_address\.is\.null,trader_address\.eq\.(0x[0-9a-fA-F]{40})\),sender_address\.eq\.(0x[0-9a-fA-F]{40})$/;
function makeSupabase(rows, { errorOnCall = null, tables = {} } = {}) {
  const calls = [];
  function execute(b) {
    if (b._from !== 'wss_price_ticks') throw new Error(`桩：非法表 ${b._from}`);
    const m = OR_SHAPE.exec(b._or || '');
    if (!m || m[1] !== m[2]) throw new Error(`桩：.or() 过滤串形状非法或两臂地址不一致: ${b._or}`);
    const addr = m[1];
    // 归户口径：sender 非空行归 sender，sender NULL 旧行按 trader 归
    const eq = b._eqs.find(([c]) => c === 'price_outlier');
    if (!eq || eq[1] !== false) throw new Error('桩：缺 price_outlier = false 过滤');
    let hit = rows.filter(r => (r.sender_address == null ? r.trader_address === addr : r.sender_address === addr)
      && r.price_outlier === false);
    if (b._lt) {
      if (b._lt[0] !== 'id') throw new Error(`桩：游标列非 id: ${b._lt[0]}`);
      hit = hit.filter(r => r.id < b._lt[1]);
    }
    if (b._order) {
      const [col, o] = b._order;
      if (col !== 'id' || o.ascending !== false) throw new Error(`桩：出现未约定的排序 ${col} ${JSON.stringify(o)}`);
      hit = hit.slice().sort((a, b2) => b2.id - a.id);
    } else {
      throw new Error('桩：缺 order(id desc)——keyset 分页依赖确定序');
    }
    if (b._limit == null) throw new Error('桩：缺 limit');
    const out = hit.slice(0, b._limit);
    // 只返回 select 的列（抓 select 漏列：游标依赖 id）
    const cols = b._select.split(',').map(s => s.trim());
    return { data: out.map(r => Object.fromEntries(cols.map(c => [c, r[c]]))), error: null };
  }
  const makeBuilder = (_from) => {
    const b = {
      _from, _select: null, _or: null, _eqs: [], _order: null, _limit: null, _lt: null,
      select(c) { this._select = c; return this; },
      or(f) { this._or = f; return this; },
      eq(c, v) { this._eqs.push([c, v]); return this; },
      in(c, v) { this._in = [c, v]; return this; },
      order(c, o) { this._order = [c, o]; return this; },
      limit(n) { this._limit = n; return this; },
      lt(c, v) { this._lt = [c, v]; return this; },
      then(res) {
        if (this._from !== 'wss_price_ticks') {
          calls.push({ table: this._from, in: this._in && this._in[1] });
          return res({ data: tables[this._from] || [], error: null });
        }
        calls.push({ or: this._or, lt: this._lt && this._lt[1], limit: this._limit, order: this._order });
        if (errorOnCall && errorOnCall(calls.length)) return res({ data: null, error: errorOnCall(calls.length) });
        res(execute(this));
      },
    };
    return b;
  };
  return { client: { from: (t) => makeBuilder(t) }, calls };
}

const bt = (sec) => new Date(Date.UTC(2026, 9, 18, 0, 0, sec)).toISOString(); // 2026-10-18 基准
function mkRow(id, { sender = ADDR, trader = ADDR, outlier = false, t = 0, type = 'buy' } = {}) {
  return { id, block_time: bt(t), token_address: `0xtoken${id}`, trade_type: type, bnb_amount: 0.5,
    price_usd: 1e-6, experiment_id: id % 2 ? null : 'exp-a', tx_hash: `0xhash${id}`, platform: 'flap',
    sender_address: sender, trader_address: trader, price_outlier: outlier };
}

(async () => {
  console.log('A. 地址校验 + 过滤串');
  check('A1 合法地址（小写/大写 hex）通过且原样返回', () => {
    assert.strictEqual(svc.assertEvmAddress(ADDR), ADDR);
    assert.strictEqual(svc.assertEvmAddress('0x' + ADDR.slice(2).toUpperCase()), '0x' + ADDR.slice(2).toUpperCase());
  });
  check('A2 非法地址 status=400（注入面：地址拼入 .or() 过滤串）', () => {
    const bad = ['', '0x123', ADDR + 'x', '0xzz' + ADDR.slice(4),
      `${ADDR}),sender_address.not.is.null`, `${ADDR}),or(trader_address.not.is.null`, `${ADDR.slice(2)},x`,
      null, undefined, 123, {}, ADDR + '.' + ROUTER];
    for (const b of bad) {
      let threw = null;
      try { svc.assertEvmAddress(b); } catch (e) { threw = e; }
      assert.ok(threw && threw.status === 400, `应 400 拒绝: ${JSON.stringify(b)}`);
    }
  });
  await checkAsync('A3 非法地址在发查询前即拒（零请求）', async () => {
    const db = makeSupabase([mkRow(1)]);
    await assert.rejects(() => svc.fetchWalletTrades(db.client, `${ADDR}),x`), /非法钱包地址/);
    assert.strictEqual(db.calls.length, 0);
  });
  check('A4 过滤串=归户口径，与画像取数 tpa-gate._fetchWalletTicks 逐字对锁', () => {
    assert.strictEqual(svc.walletTicksFilter(ADDR),
      `and(sender_address.is.null,trader_address.eq.${ADDR}),sender_address.eq.${ADDR}`);
    const src = read('src/market-analysis/tpa-gate.js');
    assert.ok(src.includes('.or(`and(sender_address.is.null,trader_address.eq.${address}),sender_address.eq.${address}`)'),
      'tpa-gate.js _fetchWalletTicks 的钱包口径过滤串变了——两处必须同一语义');
  });

  console.log('B. 检索形状（id 倒序 keyset 分页）');
  await checkAsync('B1 单页：形状锁（表/列/过滤/排序/limit/首页无上界）', async () => {
    const db = makeSupabase([mkRow(3, { t: 5 }), mkRow(9, { t: 9 })]);
    const r = await svc.fetchWalletTrades(db.client, ADDR);
    assert.deepStrictEqual(db.calls, [{ or: svc.walletTicksFilter(ADDR), lt: null, limit: 1000, order: ['id', { ascending: false }] }]);
    for (const col of ['id', 'block_time', 'token_address', 'trade_type', 'bnb_amount', 'price_usd', 'experiment_id', 'tx_hash', 'platform']) {
      assert.ok(svc.SELECT_COLS.includes(col), `select 缺列 ${col}`);
    }
    assert.deepStrictEqual(r.trades.map(t => t.id), [9, 3]);
    assert.strictEqual(r.truncated, false);
    assert.strictEqual(r.pages, 1);
  });
  await checkAsync('B2 事故现场反证：全链无 ORDER BY block_time、无 offset 分页（桩遇之即抛）', async () => {
    const db = makeSupabase([mkRow(1), mkRow(2)]);
    await svc.fetchWalletTrades(db.client, ADDR);
    for (const c of db.calls) {
      assert.deepStrictEqual(c.order, ['id', { ascending: false }], '排序必须是主键 id 倒序');
      assert.ok(Number.isInteger(c.limit), '必须 limit 分页');
    }
    // 反证①：旧形状的排序（ORDER BY block_time）喂给同一个桩 → 抛（证明桩抓得住事故形状）
    const badOrder = makeSupabase([mkRow(1)]);
    await assert.rejects(async () => {
      await badOrder.client.from('wss_price_ticks').select('id').or(svc.walletTicksFilter(ADDR))
        .eq('price_outlier', false).order('block_time', { ascending: false }).limit(100);
    }, /未约定的排序/);
    // 反证②：旧形状的口径（只按 trader_address 等值、无归户过滤串）→ 桩拒
    const badCaliber = makeSupabase([mkRow(1)]);
    await assert.rejects(async () => {
      await badCaliber.client.from('wss_price_ticks').select('id').eq('trader_address', ADDR)
        .eq('price_outlier', false).order('id', { ascending: false }).limit(100);
    }, /过滤串形状非法/);
  });
  await checkAsync('B3 钱包口径：经路由行（trader=路由）与旧行（sender NULL）都归本钱包；他人行不混入', async () => {
    const rows = [
      mkRow(1, { sender: ADDR, trader: ROUTER, t: 1 }),          // 经聚合路由（sender=EOA）
      mkRow(2, { sender: null, trader: ADDR, t: 2 }),            // 旧行：sender 未解析，按 trader 归
      mkRow(3, { sender: OTHER, trader: ADDR, t: 3 }),           // 本地址作为 msg.sender 被他人调用 → 归 OTHER
      mkRow(4, { sender: OTHER, trader: ROUTER, t: 4 }),         // 他人经路由
      mkRow(5, { sender: ADDR, trader: ROUTER, outlier: true }), // outlier 行剔除
    ];
    const r = await svc.fetchWalletTrades(makeSupabase(rows).client, ADDR);
    assert.deepStrictEqual(r.trades.map(t => t.id).sort(), [1, 2]);
    // 旧口径（只认 trader_address=ADDR）看不到第 1 行——经聚合路由的交易被漏
    const oldCaliber = rows.filter(x => x.trader_address === ADDR && !x.price_outlier).map(x => x.id);
    assert.ok(!oldCaliber.includes(1), '反证前提：旧口径确实漏掉经路由行');
  });
  await checkAsync('B4 多页 keyset：游标=上页末行 id，2500 行 3 页，无重无漏', async () => {
    const rows = [];
    for (let i = 1; i <= 2500; i++) rows.push(mkRow(i, { t: i % 97 }));
    for (let i = 1; i <= 700; i++) rows.push(mkRow(100000 + i, { sender: OTHER })); // 噪声行（更大 id）
    const db = makeSupabase(rows);
    const r = await svc.fetchWalletTrades(db.client, ADDR);
    assert.deepStrictEqual(db.calls.map(c => c.lt), [null, 2500 - 999, 2500 - 999 - 1000]);
    assert.strictEqual(db.calls.length, 3);
    const ids = r.trades.map(t => t.id);
    assert.strictEqual(new Set(ids).size, 2500, '无重复');
    assert.deepStrictEqual(ids.slice().sort((a, b) => a - b), Array.from({ length: 2500 }, (_, i) => i + 1), '无遗漏');
  });
  await checkAsync('B5 匹配行不足一页即止（只发 1 次请求）', async () => {
    const rows = [];
    for (let i = 1; i <= 3000; i++) rows.push(mkRow(i, { sender: i % 10 === 0 ? ADDR : OTHER }));
    const db = makeSupabase(rows);
    const r = await svc.fetchWalletTrades(db.client, ADDR);
    assert.strictEqual(db.calls.length, 1);
    assert.strictEqual(r.trades.length, 300);
    assert.strictEqual(r.truncated, false);
  });
  await checkAsync('B6 截断：maxRows=2500 → 恰 2500 行 + truncated（取 id 最大的 2500 行）', async () => {
    const rows = [];
    for (let i = 1; i <= 3000; i++) rows.push(mkRow(i));
    const r = await svc.fetchWalletTrades(makeSupabase(rows).client, ADDR, { maxRows: 2500 });
    assert.strictEqual(r.trades.length, 2500);
    assert.strictEqual(r.truncated, true);
    assert.strictEqual(Math.min(...r.trades.map(t => t.id)), 501);
  });
  await checkAsync('B7 maxRows 非页宽整数倍：末页只取余量；匹配行不足则不标截断', async () => {
    const rows = [];
    for (let i = 1; i <= 1200; i++) rows.push(mkRow(i));
    const db = makeSupabase(rows);
    const r = await svc.fetchWalletTrades(db.client, ADDR, { maxRows: 1500 });
    assert.deepStrictEqual(db.calls.map(c => c.limit), [1000, 500], '末页 limit=余量');
    assert.strictEqual(r.trades.length, 1200);
    assert.strictEqual(r.truncated, false);
  });
  await checkAsync('B8 排序：取回序 id 倒序 → 展示序 block_time 倒序（回放旧行 id 大时间旧）；同刻稳定', async () => {
    const rows = [
      mkRow(10, { t: 100 }), mkRow(11, { t: 50 }), mkRow(12, { t: 50 }), mkRow(13, { t: 300 }),
    ];
    const r = await svc.fetchWalletTrades(makeSupabase(rows).client, ADDR);
    assert.deepStrictEqual(r.trades.map(t => t.id), [13, 10, 12, 11], 'block_time 倒序；同刻 50s 保持 id 倒序(12,11)');
  });
  await checkAsync('B9 零匹配：[] / truncated=false / 不抛', async () => {
    const r = await svc.fetchWalletTrades(makeSupabase([mkRow(1, { sender: OTHER })]).client, ADDR);
    assert.deepStrictEqual(r.trades, []);
    assert.strictEqual(r.truncated, false);
  });
  await checkAsync('B10 statement timeout 显式抛（code+人话 message），不吞成空列表', async () => {
    const dbErr = { message: 'canceling statement due to statement timeout', code: '57014' };
    const db = makeSupabase([], { errorOnCall: () => dbErr });
    let err = null;
    try { await svc.fetchWalletTrades(db.client, ADDR); } catch (e) { err = e; }
    assert.ok(err, '必须抛');
    assert.strictEqual(err.code, 'statement_timeout');
    assert.match(err.message, /查询超时/);
    assert.strictEqual(err.cause, dbErr);
  });
  await checkAsync('B11 其它查询错误 message 原样抛（不带 statement_timeout code）', async () => {
    const db = makeSupabase([], { errorOnCall: () => ({ message: 'relation "x" does not exist' }) });
    await assert.rejects(() => svc.fetchWalletTrades(db.client, ADDR), (e) =>
      e.message === 'relation "x" does not exist' && e.code === undefined);
  });
  check('B12 isStatementTimeoutError 兼容字符串/Error/空值', () => {
    assert.strictEqual(svc.isStatementTimeoutError('canceling statement due to statement timeout'), true);
    assert.strictEqual(svc.isStatementTimeoutError(new Error('x: canceling statement due to statement timeout')), true);
    assert.strictEqual(svc.isStatementTimeoutError(new Error('other')), false);
    assert.strictEqual(svc.isStatementTimeoutError(null), false);
    assert.strictEqual(svc.isStatementTimeoutError(undefined), false);
  });

  console.log('C. 路由接线源码锁 + 画像窗口公式对锁');
  const web = read('src/web-server.js');
  const iProfile = web.indexOf("this.app.post('/api/trader/:address/analyze-position'");
  const iTrades = web.indexOf("this.app.get('/api/trader/:address/trades'");
  const iEnd = web.indexOf('// ============ API路由：K线数据');
  check('C1 两个路由都在，且顺序稳定', () => {
    assert.ok(iProfile > 0 && iTrades > iProfile && iEnd > iTrades);
  });
  const profileSeg = web.slice(iProfile, iTrades);
  const tradesSeg = web.slice(iTrades, iEnd);
  check('C2 trades 路由：地址先校验 → 走 fetchWalletTrades → 返回口径说明', () => {
    assert.ok(tradesSeg.includes('assertEvmAddress(req.params.address)'));
    assert.ok(tradesSeg.includes('await fetchWalletTrades(supabase, address)'));
    assert.ok(tradesSeg.includes('caliber: WALLET_CALIBER'));
  });
  check('C3 事故现场反证：trades 路由内已无旧查询形状（ORDER BY block_time / offset range / 仅 trader 口径）', () => {
    assert.ok(!/order\('block_time'/.test(tradesSeg), '仍存在 ORDER BY block_time（全表排序=超时根因）');
    assert.ok(!/\.range\(/.test(tradesSeg), '仍存在 offset 分页');
    assert.ok(!/\.eq\('trader_address', address\)/.test(tradesSeg), '仍是 trader 单一口径');
    assert.strictEqual((tradesSeg.match(/from\('wss_price_ticks'\)/g) || []).length, 0,
      '路由不应再内联 wss_price_ticks 查询（统一走 trader-trades.js）');
  });
  check('C4 超时不吞：两个路由的 statement_timeout 都带 hint（索引依赖说明）', () => {
    assert.ok(tradesSeg.includes("code: error.code") && tradesSeg.includes('hint: ADDR_INDEX_HINT'));
    assert.ok(profileSeg.includes('isStatementTimeoutError(result.error)') && profileSeg.includes('hint: ADDR_INDEX_HINT'));
    assert.match(svc.ADDR_INDEX_HINT, /create-index-wss-ticks-wallet\.sql/);
    assert.ok(fs.existsSync(path.join(ROOT, 'scripts/sql/create-index-wss-ticks-wallet.sql')), 'hint 指向的索引 DDL 文件须存在');
    assert.ok(fs.readFileSync(path.join(ROOT, 'scripts/sql/create-index-wss-ticks-wallet.sql'), 'utf8').includes('(sender_address, id)'));
  });
  check('C5 画像路由：地址拼入 .or() 过滤串前先校验', () => {
    assert.ok(profileSeg.includes('assertEvmAddress(req.params.address)'));
    assert.ok(/if \(e\.status\) return res\.status\(e\.status\)/.test(profileSeg), '400 须透出（不能落成 500）');
  });
  check('C6 画像窗口公式对锁：analyzeWallet 的 window 与 tpa-gate._fetchAndBuildProfile 同一公式', () => {
    const tpa = read('src/market-analysis/tpa-gate.js');
    const pos = read('src/web/services/PositionAnalysisService.js');
    assert.ok(tpa.includes('new Date(asOfTime - this._profileLookbackDays * 86400000).toISOString()'), 'tpa-gate 窗口起点公式变了');
    assert.ok(tpa.includes("const asOfIso = new Date(asOfTime).toISOString()"), 'tpa-gate 窗口终点公式变了');
    assert.ok(pos.includes('new Date(now - lookbackDays * 86400000).toISOString()'), 'analyzeWallet 窗口起点须同步');
    assert.ok(pos.includes('const lookbackDays = analyzer._profileLookbackDays'), '窗口天数须取自 analyzer（单一真相源）');
    assert.ok(tpa.includes('.gt(\'block_time\', sinceIso)'), 'tpa-gate 窗口为开区间起点（gt）');
  });

  console.log('D. analyzeWallet：window / empty / 查询失败不吞');
  const tpaGate = require(path.join(ROOT, 'src/market-analysis/tpa-gate.js'));
  const dbManagerMod = require(path.join(ROOT, 'src/services/dbManager.js'));
  const dbManager = dbManagerMod.dbManager || dbManagerMod;
  const { PositionAnalysisService } = require(path.join(ROOT, 'src/web/services/PositionAnalysisService.js'));
  const origFetch = tpaGate.TpaGateService.prototype._fetchAndBuildProfile;
  const origGetClient = dbManager.getClient;
  const walletProfile = (tickCount) => ({
    rawTotal: tickCount, tokenCount: Math.max(0, tickCount - 1), tickCount, buyCount: tickCount, sellCount: 0,
    totalBnb: tickCount * 0.5, avgBnb: tickCount ? 0.5 : 0, largeTradeCount: 0, effectiveTradeCount: tickCount,
    badAction: false, avgHoldSeconds: 0, buckets: { total: Math.max(0, tickCount - 1) },
  });
  const makeAnalysisService = () => {
    const s = Object.create(PositionAnalysisService.prototype); // 绕过 ctor（真实 ctor 无副作用，但保持桩注入惯例）
    return s;
  };
  try {
    dbManager.getClient = () => ({ from: () => ({ select: () => ({ eq: () => ({ limit: async () => ({ data: [], error: null }) }) }) }) });
    await checkAsync('D1 window = 近 14 天（tpaGate.profileLookbackDays 缺省），[from,to) 跨度恰 14 天', async () => {
      tpaGate.TpaGateService.prototype._fetchAndBuildProfile = async (address, asOf) =>
        ({ profile: walletProfile(6), breakdown: { offline: null, inc: walletProfile(6) } });
      const t0 = Date.now();
      const r = await makeAnalysisService().analyzeWallet(ADDR);
      const t1 = Date.now();
      assert.strictEqual(r.success, true);
      assert.strictEqual(r.data.window.days, 14);
      const from = Date.parse(r.data.window.fromIso), to = Date.parse(r.data.window.toIso);
      assert.strictEqual(to - from, 14 * 86400000);
      assert.ok(to >= t0 && to <= t1, '窗口终点=分析时刻');
      assert.ok(from >= t0 - 14 * 86400000 && from <= t1 - 14 * 86400000, '窗口起点=分析时刻-14 天');
      assert.strictEqual(r.data.empty, false);
      assert.strictEqual(r.data.offline, null, '离线栏已随 T264 退役恒 null');
    });
    await checkAsync('D2 窗口内零成交 → empty=true（画像为空的显式信号）', async () => {
      tpaGate.TpaGateService.prototype._fetchAndBuildProfile = async () =>
        ({ profile: walletProfile(0), breakdown: { offline: null, inc: walletProfile(0) } });
      const r = await makeAnalysisService().analyzeWallet(ADDR);
      assert.strictEqual(r.data.empty, true);
      assert.strictEqual(r.data.profile.tickCount, 0);
      assert.strictEqual(r.data.window.days, 14);
    });
    await checkAsync('D3 检索超时：_fetchAndBuildProfile 抛 → success:false + 原 message（不吞成「零成交」画像）', async () => {
      tpaGate.TpaGateService.prototype._fetchAndBuildProfile = async (address) => {
        throw new Error(`fetchWalletTicks 失败 ${address.slice(0, 10)}: canceling statement due to statement timeout`);
      };
      const r = await makeAnalysisService().analyzeWallet(ADDR);
      assert.strictEqual(r.success, false);
      assert.strictEqual(svc.isStatementTimeoutError(r.error), true);
      assert.strictEqual(r.data, undefined, '失败不得带空画像 data（防被前端当「零成交」渲染）');
    });
  } finally {
    tpaGate.TpaGateService.prototype._fetchAndBuildProfile = origFetch;
    dbManager.getClient = origGetClient;
  }

  console.log('E. 前端 trader_detail.js（vm + 假 DOM）');
  const js = read('src/web/static/js/trader_detail.js');
  function boot() {
    const els = {};
    const makeEl = (id) => {
      const el = { id, innerHTML: '', textContent: '',
        classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, contains(c) { return this._s.has(c); } } };
      return el;
    };
    const document = { getElementById: (id) => els[id] || (els[id] = makeEl(id)), addEventListener: () => {}, body: { appendChild() {} } };
    const state = { fetchResponses: [] };
    const sandbox = {
      document, console, setTimeout,
      window: { location: { pathname: `/trader/${ADDR}`, search: '' } },
      navigator: { clipboard: { writeText: async () => {} } },
      fetch: async (url, opts) => {
        const next = state.fetchResponses.shift();
        if (!next) throw new Error(`测试未提供 fetch 桩: ${url}`);
        const [status, body] = next;
        return { ok: status >= 200 && status < 300, status, json: async () => body };
      },
    };
    vm.createContext(sandbox);
    vm.runInContext(js, sandbox, { filename: 'trader_detail.js' });
    const Klass = vm.runInContext('TraderDetail', sandbox);
    const app = Object.create(Klass.prototype);
    app.traderAddress = ADDR; app.trades = []; app.tokenSymbols = {}; app.tokenPlatforms = {};
    app.tokenClassifications = {}; app.caliber = ''; app.experimentInfo = {}; app.pageSize = 100; app.currentPage = 1;
    return { app, els, state, Klass };
  }
  const flush = () => new Promise(r => setImmediate(r));
  const win = { days: 14, fromIso: '2026-11-16T02:55:00.000Z', toIso: '2026-11-30T02:55:00.000Z' };

  await checkAsync('E1 画像空态：明示窗口 + 「没有成交记录」，不渲染评分/一排 0/离线空框', async () => {
    const { app, els } = boot();
    app.renderAnalyzeResult({ profile: walletProfile(0), score: { score: 0.25, breakdown: {} }, window: win, empty: true });
    const html = els['tpa-analyze-result'].innerHTML;
    assert.match(html, /统计窗口：/);
    assert.match(html, /近 14 天内成交/);
    assert.match(html, /该钱包在统计窗口内没有成交记录/);
    assert.doesNotMatch(html, /钱包评分|离线|实时画像/);
  });
  await checkAsync('E2 接口未返回 window（旧进程形状）：显式提示而不是静默猜窗口', async () => {
    const { app, els } = boot();
    app.renderAnalyzeResult({ profile: walletProfile(0), empty: true });
    assert.match(els['tpa-analyze-result'].innerHTML, /接口未返回统计窗口/);
  });
  await checkAsync('E3 画像有数据：单栏「实时画像」+ 窗口行 + 评分；无离线/增量/汇总三栏', async () => {
    const { app, els } = boot();
    app.renderAnalyzeResult({ profile: walletProfile(6), score: { score: 2.5, breakdown: { volume: { raw: 3, score: 1 }, avg: { raw: 0.5, score: 1 }, bad: { raw: 0, score: 0 }, hold: { raw: 0, score: 0.25 } } },
      nature: { bucket: 'retail', dims: {} }, window: win, empty: false });
    const html = els['tpa-analyze-result'].innerHTML;
    assert.match(html, /钱包评分/);
    assert.match(html, /实时画像/);
    assert.match(html, /窗口内 6 笔成交/);
    assert.match(html, /统计窗口：/);
    assert.doesNotMatch(html, /离线|实时增量|汇总（最终）|三段对比/);
  });
  await checkAsync('E4 交易记录失败态：error+hint 上屏；实验分布不再停在「加载中…」；统计卡片为「-」', async () => {
    const { app, els, state } = boot();
    state.fetchResponses.push([500, { success: false, code: 'statement_timeout', error: '查询超时：按钱包地址检索交易记录未能按时完成', hint: '按钱包地址检索依赖索引' }]);
    await app.loadTrades();
    const emptyHtml = els['empty-state'].innerHTML;
    assert.match(emptyHtml, /查询超时/);
    assert.match(emptyHtml, /按钱包地址检索依赖索引/);
    assert.ok(els['empty-state'].classList.contains('hidden') === false);
    assert.match(els['experiment-breakdown'].innerHTML, /交易记录加载失败/);
    assert.doesNotMatch(els['experiment-breakdown'].innerHTML, /加载中/);
    for (const id of ['stat-total', 'stat-buys', 'stat-sells', 'stat-volume', 'stat-tokens']) {
      assert.strictEqual(els[id].textContent, '-', `${id} 应为 -`);
    }
  });
  await checkAsync('E5 交易记录成功：口径上屏；实验分布按 experiment_id 聚合（含「无实验」桶）', async () => {
    const { app, els, state } = boot();
    state.fetchResponses.push([200, { success: true, caliber: 'sender_address || trader_address', data: [
      { id: 3, block_time: bt(3), token_address: '0xt3', trade_type: 'buy', bnb_amount: 1, experiment_id: 'exp-a' },
      { id: 2, block_time: bt(2), token_address: '0xt2', trade_type: 'sell', bnb_amount: 2, experiment_id: null },
      { id: 1, block_time: bt(1), token_address: '0xt1', trade_type: 'buy', bnb_amount: 3, experiment_id: null },
    ], tokenSymbols: {}, tokenPlatforms: {}, tokenClassifications: {}, experimentInfo: { 'exp-a': { name: '实盘A', mode: 'virtual' } } }]);
    await app.loadTrades();
    assert.match(els['trader-summary'].textContent, /共 3 条交易记录，涉及 3 个代币/);
    assert.match(els['trader-summary'].textContent, /sender_address \|\| trader_address/);
    assert.strictEqual(els['stat-total'].textContent, 3);
    assert.strictEqual(els['stat-buys'].textContent, 2);
    assert.strictEqual(els['stat-sells'].textContent, 1);
    assert.strictEqual(els['trades-tbody'].innerHTML.match(/<tr /g).length, 3);
    const bd = els['experiment-breakdown'].innerHTML;
    assert.match(bd, /实盘A/);
    assert.match(bd, /\(无实验\)/);
    assert.strictEqual((bd.match(/copy-exp-btn/g) || []).length, 1, '仅 1 个真实实验带复制按钮');
    assert.ok(els['empty-state'].classList.contains('hidden'));
  });
  await checkAsync('E6 零交易：空状态带口径说明；实验分布=无交易记录', async () => {
    const { app, els, state } = boot();
    state.fetchResponses.push([200, { success: true, caliber: 'sender_address || trader_address', data: [] }]);
    await app.loadTrades();
    assert.match(els['empty-state'].innerHTML, /该钱包暂无交易记录/);
    assert.match(els['empty-state'].innerHTML, /口径 sender_address \|\| trader_address/);
    assert.match(els['experiment-breakdown'].innerHTML, /无交易记录/);
  });
  await checkAsync('E7 画像接口失败：error + hint 上屏（不吞成空画像）', async () => {
    const { app, els, state } = boot();
    state.fetchResponses.push([500, { success: false, error: 'fetchWalletTicks 失败 0xd6dd33a7: canceling statement due to statement timeout', hint: '按钱包地址检索依赖索引' }]);
    await app.analyzeWallet();
    const html = els['tpa-analyze-result'].innerHTML;
    assert.match(html, /画像分析失败/);
    assert.match(html, /statement timeout/);
    assert.match(html, /按钱包地址检索依赖索引/);
    assert.doesNotMatch(html, /没有成交记录/);
  });
  await checkAsync('E8 整页 init：三条请求并发驱动，失败互不牵连（交易记录失败不影响画像渲染）', async () => {
    const { app, els, state } = boot();
    // 请求发出序：loadProfile(wallets) → analyzeWallet → loadTrades
    state.fetchResponses.push([200, { success: true, data: null }]);
    state.fetchResponses.push([200, { success: true, data: { profile: walletProfile(0), window: win, empty: true } }]);
    state.fetchResponses.push([500, { success: false, code: 'statement_timeout', error: '查询超时', hint: '依赖索引' }]);
    await app.init();
    await flush();
    assert.match(els['tpa-analyze-result'].innerHTML, /该钱包在统计窗口内没有成交记录/);
    assert.match(els['experiment-breakdown'].innerHTML, /交易记录加载失败/);
    assert.strictEqual(els['trader-address'].textContent, ADDR);
  });
  check('E9 模板：JS 版本号已 bump（浏览器缓存键），旧「三段对比/离线」文案清除', () => {
    const html = read('src/web/templates/trader_detail.html');
    assert.ok(html.includes('/static/js/trader_detail.js?v=1.2'), '模板 script 版本号须与改码同步 bump');
    assert.doesNotMatch(html, /as-off|离线 profile|三段对比/);
  });

  console.log('F. 路由 handler 直调（web-server.js 路由段源码原文 vm 求值，非抄写）');
  // 截取「交易者（钱包）详情 API」整段路由注册源码，以桩 this（app/dataService/logger）求值，取真实 handler 直调
  const iApi = web.indexOf('// ============ 交易者（钱包）详情 API');
  check('F0 路由段锚点存在（源码切片范围有效）', () => { assert.ok(iApi > 0 && iEnd > iApi); });
  class PosStub {
    constructor() {}
    async analyzeWallet(a) { return PosStub.next(a); }
    async getTokenProfileByAddresses(addrs) { return Object.fromEntries(addrs.map(x => [x, { category: 'wash', source: 'offline' }])); }
  }
  function loadRoutes(supabase) {
    const handlers = {}; const logged = [];
    const self = {
      app: { get: (p, h) => { handlers['GET ' + p] = h; }, post: (p, h) => { handlers['POST ' + p] = h; } },
      dataService: { supabase },
      logger: { error: (...a) => logged.push(a), warn: () => {} },
    };
    const ctx = { ...svc, __self: self, require: () => ({ PositionAnalysisService: PosStub }) };
    vm.createContext(ctx);
    vm.runInContext(`(function () {\n${web.slice(iApi, iEnd)}\n}).call(globalThis.__self)`, ctx, { filename: 'web-server.js[trader routes]' });
    return { handlers, logged };
  }
  const fakeRes = () => {
    const out = { statusCode: 200, body: null };
    const res = { out, status(c) { out.statusCode = c; return res; }, json(j) { out.body = j; return res; } };
    return res;
  };
  // vm 上下文内创建的对象原型属于另一 realm：比较前归一化为纯数据
  const plain = (x) => JSON.parse(JSON.stringify(x));
  const T_TRADES = 'GET /api/trader/:address/trades';
  const T_PROFILE = 'POST /api/trader/:address/analyze-position';
  {
    const db = makeSupabase([]);
    const { handlers } = loadRoutes(db.client);
    check('F1 两个路由均已注册', () => { assert.ok(handlers[T_TRADES] && handlers[T_PROFILE]); });
    await checkAsync('F2 非法地址 → 400，且零查询（两个路由）', async () => {
      for (const key of [T_TRADES, T_PROFILE]) {
        const res = fakeRes();
        await handlers[key]({ params: { address: `${ADDR}),x` } }, res);
        assert.strictEqual(res.out.statusCode, 400, key);
        assert.strictEqual(res.out.body.success, false);
      }
      assert.strictEqual(db.calls.length, 0);
    });
  }
  await checkAsync('F3 trades 检索超时 → 500 + code + hint（不吞、不落成空列表 200）', async () => {
    const db = makeSupabase([], { errorOnCall: () => ({ message: 'canceling statement due to statement timeout' }) });
    const { handlers } = loadRoutes(db.client);
    const res = fakeRes();
    await handlers[T_TRADES]({ params: { address: ADDR } }, res);
    assert.strictEqual(res.out.statusCode, 500);
    assert.strictEqual(res.out.body.success, false);
    assert.strictEqual(res.out.body.code, 'statement_timeout');
    assert.match(res.out.body.error, /查询超时/);
    assert.strictEqual(res.out.body.hint, svc.ADDR_INDEX_HINT);
    assert.strictEqual(res.out.body.data, undefined);
  });
  await checkAsync('F4 trades 其它查询错误 → 500 + 原 message（记日志）', async () => {
    const db = makeSupabase([], { errorOnCall: () => ({ message: 'relation "wss_price_ticks" does not exist' }) });
    const { handlers, logged } = loadRoutes(db.client);
    const res = fakeRes();
    await handlers[T_TRADES]({ params: { address: ADDR } }, res);
    assert.strictEqual(res.out.statusCode, 500);
    assert.strictEqual(res.out.body.error, 'relation "wss_price_ticks" does not exist');
    assert.strictEqual(res.out.body.hint, undefined);
    assert.strictEqual(logged.length, 1, '非超时错误须记日志');
  });
  await checkAsync('F5 trades 成功：钱包口径行 + 口径说明 + 代币 symbol/平台/分类 + 实验名模式补全', async () => {
    const rows = [
      mkRow(7, { sender: ADDR, trader: ROUTER, t: 70 }), // 经路由
      mkRow(5, { sender: null, trader: ADDR, t: 50 }),   // 旧行
      mkRow(3, { sender: OTHER }),                        // 他人行不混入
    ];
    rows[0].experiment_id = 'exp-a'; rows[1].experiment_id = 'exp-a';
    const db = makeSupabase(rows, { tables: {
      experiments: [{ id: 'exp-a', experiment_name: '虚拟A', trading_mode: 'virtual' }],
      experiment_tokens: [{ token_address: '0xtoken7', token_symbol: 'AAA', platform: 'flap', discovered_at: '2026-10-18' }],
    } });
    const { handlers } = loadRoutes(db.client);
    const res = fakeRes();
    await handlers[T_TRADES]({ params: { address: ADDR } }, res);
    assert.strictEqual(res.out.statusCode, 200);
    assert.strictEqual(res.out.body.success, true);
    assert.strictEqual(res.out.body.caliber, 'sender_address || trader_address');
    assert.strictEqual(res.out.body.total, 2);
    assert.deepStrictEqual(plain(res.out.body.data.map(t => t.id)), [7, 5], 'block_time 倒序');
    assert.strictEqual(res.out.body.tokenSymbols['0xtoken7'], 'AAA');
    assert.strictEqual(res.out.body.tokenPlatforms['0xtoken7'], 'flap');
    assert.strictEqual(res.out.body.tokenClassifications['0xtoken7'].category, 'wash');
    assert.deepStrictEqual(plain(res.out.body.experimentInfo), { 'exp-a': { name: '虚拟A', mode: 'virtual' } });
    assert.strictEqual(res.out.body.truncated, false);
  });
  await checkAsync('F6 analyze-position：成功原样透传（含 window/empty）', async () => {
    PosStub.next = async (a) => ({ success: true, data: { address: a, window: win, empty: true, profile: { tickCount: 0 } } });
    const { handlers } = loadRoutes(makeSupabase([]).client);
    const res = fakeRes();
    await handlers[T_PROFILE]({ params: { address: ADDR } }, res);
    assert.strictEqual(res.out.statusCode, 200);
    assert.deepStrictEqual(plain(res.out.body.data.window), win);
    assert.strictEqual(res.out.body.data.empty, true);
  });
  await checkAsync('F7 analyze-position 检索超时 → 500 + code + hint（原 error 保留）', async () => {
    PosStub.next = async (a) => ({ success: false, error: `fetchWalletTicks 失败 ${a.slice(0, 10)}: canceling statement due to statement timeout` });
    const { handlers } = loadRoutes(makeSupabase([]).client);
    const res = fakeRes();
    await handlers[T_PROFILE]({ params: { address: ADDR } }, res);
    assert.strictEqual(res.out.statusCode, 500);
    assert.strictEqual(res.out.body.code, 'statement_timeout');
    assert.strictEqual(res.out.body.hint, svc.ADDR_INDEX_HINT);
    assert.match(res.out.body.error, /statement timeout/);
    assert.strictEqual(res.out.body.data, undefined);
  });
  await checkAsync('F8 analyze-position 非超时失败 → 500 原样（无 code/hint）', async () => {
    PosStub.next = async () => ({ success: false, error: 'address 必填' });
    const { handlers } = loadRoutes(makeSupabase([]).client);
    const res = fakeRes();
    await handlers[T_PROFILE]({ params: { address: ADDR } }, res);
    assert.strictEqual(res.out.statusCode, 500);
    assert.deepStrictEqual(plain(res.out.body), { success: false, error: 'address 必填' });
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
