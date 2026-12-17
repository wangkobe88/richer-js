/**
 * build-token-profiles.cjs 流式处理 / 时间窗全集分页 / 断点续跑单测（T266 2026-11-30）——零 DB 零网络
 *
 * 背景：T266 用 --days 45 重跑 token_profiles——42 万 token / 876 万 tick（占全表 86%）。首跑卡在取票阶段：
 *   旧分页 `.order('token_address')` 对全窗行排序，182 实测首屏 8s statement timeout、带游标 4.3s/页（429 页 ≈ 31 分钟）；
 *   改 (block_time, token_address) 复合 keyset 后均 ~480ms/页但每页都要排序「游标到窗尾」全部行（首屏 5s，库有负载时
 *   超 8s statement timeout——429 页任一页超时整轮即败），再改按天切片（单页候选行 ≤ 当日行）。同时旧「全量 ticks 驻留内存再统一分类」改为按块流式，
 *   并加 --resume 断点续跑（PostgREST PGRST002 瞬断一次即丢整轮）。本文件锁住这四处：
 *
 *   A. tokenCreateKeysetFilter：首屏 null / 游标串形状 / 逻辑树求值
 *   B. --days 全集分页（内存迷你 PostgREST 桩，按过滤语义求值）：按天切片 45 片 + 片内复合 keyset；同秒行组大于一页
 *      （1205 行同 block_time）页界落在组内不漏行；窗两端闭区间；窗外行 / 非 token_create 行不入集；非整数天单片；
 *      发行量三口径（flap/gang 哨兵常量、four.meme payload、缺 payload=0）
 *   C. 分块流式 = 旧全量：块大小 2000 / 7 / 1 三跑 upsert 行逐键相同；重票 2500 tick 多页全量装载；
 *      输出协议行经 daily 管线 parseTokenProfileRun 解析（token 全集 / ticks / 写入 / 分类分布）
 *   D. --experiment 口径：源实验解析 + experiment_tokens 多页 + 同 token 多行；涨幅基数 = raw_api_data.totalSupply
 *   E. 断点续跑：ticks 查询中途失败 → 已完成块号在文件、失败块不在；--resume 重启跳过已完成块（零重查）且终态 = 全量跑；
 *      块内 upsert 第二批失败 → 块号不记（半途块整块重做，幂等）
 *   F. 续跑文件防线：指纹不符（块大小变 / 全集变 / 分类器版本变）/ 缺首行 / 非块号行 → 拒跑且零写
 *
 * 打桩：require.cache 哨兵（dbManager / flap、gang collector 常量），惯例同 _test_backtest_case_channel.cjs。
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const FLAP_SENTINEL = 1111111111;
const GANG_SENTINEL = 2222222222;
function stubModule(p, exportsObj) {
  require.cache[p] = { id: p, filename: p, loaded: true, exports: exportsObj, children: [] };
}
stubModule(require.resolve('../src/collectors/flap-ankr-ws-collector'), { FLAP_TOTAL_SUPPLY: FLAP_SENTINEL });
stubModule(require.resolve('../src/collectors/gang-ankr-ws-collector'), { GANG_TOTAL_SUPPLY: GANG_SENTINEL });
let currentDb = null;
stubModule(require.resolve('../src/services/dbManager'), { dbManager: { getClient: () => currentDb } });

const SCRIPT = path.join(__dirname, '../scripts/build-token-profiles.cjs');
const script = require(SCRIPT);   // require.main !== module → 不自动执行
const { CLASSIFIER_VERSION } = require('../scripts/shared/token-classifier');
const { parseTokenProfileRun } = require('../scripts/daily-model-update/lib/parse');

let pass = 0, fail = 0;
function ok(cond, label) {
  if (cond) { pass++; console.log(`  ✓ ${label}`); }
  else { fail++; console.error(`  ✗ ${label}`); }
}

// ───────────────── 内存迷你 PostgREST 桩 ─────────────────
// 语义求值（不对脚本发出来的串做字符串比对）：eq/gte/gt/lt/in 过滤 + `.or()` 逻辑树（PostgREST 文法 and(...)/or(...) 嵌套，
// 叶 = 列.算子.值，取前两个 '.' 切分——值里的 '.' 不参与；.or(x) 的顶层各参数之间是 OR）+ 多键 order + range/limit/single + upsert(onConflict token_address)
function parseTree(s) {
  const m = /^(and|or)\((.*)\)$/.exec(s);
  if (!m) return null;
  const args = []; let depth = 0, cur = '';
  for (const ch of m[2]) {
    if (ch === '(') depth++; else if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { args.push(cur); cur = ''; } else cur += ch;
  }
  args.push(cur);
  return { op: m[1], args: args.map((a) => parseTree(a) || { leaf: a }) };
}
function cmp(a, op, b, col) {
  if (col === 'block_time' || col === 'created_at') { a = Date.parse(a); b = Date.parse(b); }   // Z / +00:00 两种写法按时刻比
  switch (op) {
    case 'eq': return a === b;
    case 'gt': return a > b;
    case 'gte': return a >= b;
    case 'lt': return a < b;
    default: throw new Error('fake db: 未实现算子 ' + op);
  }
}
function evalNode(node, row) {
  if (node.op) {
    const vals = node.args.map((a) => evalNode(a, row));
    return node.op === 'and' ? vals.every(Boolean) : vals.some(Boolean);
  }
  const i1 = node.leaf.indexOf('.'), i2 = node.leaf.indexOf('.', i1 + 1);
  const col = node.leaf.slice(0, i1), op = node.leaf.slice(i1 + 1, i2), val = node.leaf.slice(i2 + 1);
  return cmp(row[col], op, val, col);
}
function execQuery(q) {
  const F = q.fixture;
  if (q.table === 'token_profiles') {
    if (q.op !== 'upsert') throw new Error('fake db: token_profiles 只支持 upsert');
    F.upsertAttempts++;
    if (F.fail && F.fail.upsertAttempt === F.upsertAttempts) return { data: null, error: { message: '写入被注入失败' } };
    if (!q.opts || q.opts.onConflict !== 'token_address') throw new Error('fake db: upsert 须带 onConflict token_address');
    if (!(q.payload.length >= 1 && q.payload.length <= 100)) throw new Error('fake db: upsert 批大小须在 1..100，实际 ' + q.payload.length);
    for (const r of q.payload) {
      if (!r.token_address || !r.category || !r.profile || typeof r.profile !== 'object') throw new Error('fake db: upsert 行形状非法 ' + JSON.stringify(r).slice(0, 200));
      F.profiles.set(r.token_address, r);
      F.upsertedRows++;
    }
    return { data: null, error: null };
  }
  let rows = F.tables[q.table];
  if (!rows) throw new Error('fake db: 未知表 ' + q.table);
  const inFilter = q.f.find((f) => f.op === 'in');
  for (const f of q.f) {
    rows = rows.filter((r) => f.op === 'tree' ? evalNode(parseTree('or(' + f.tree + ')'), r)   // .or(x) = 顶层各参数 OR
      : f.op === 'in' ? f.v.includes(r[f.c]) : cmp(r[f.c], f.op, f.v, f.c));
  }
  // 多键 order：后指定的键先排（稳定排序叠加 = 复合排序）
  for (const o of [...q.o].reverse()) {
    const key = (x) => (o.c === 'block_time' ? Date.parse(x[o.c]) : x[o.c]);
    rows = [...rows].sort((x, y) => { const a = key(x), b = key(y); return (a < b ? -1 : a > b ? 1 : 0) * (o.asc ? 1 : -1); });
  }
  // experiment_tokens：模拟 PostgREST 对「排序键完全并列」行不保证跨页稳定——并列组按页偏移旋转；
  // 仅当查询缺次级排序键时才产生并列（回测窗口实验真实事故：created_at 全等单键排序 → range 翻页漏 131 票）
  if (q.table === 'experiment_tokens' && q.o.length) {
    const kv = (o, r) => (o.c === 'block_time' || o.c === 'created_at' ? Date.parse(r[o.c]) : r[o.c]);
    const eqAll = (x, y) => q.o.every((o) => kv(o, x) === kv(o, y));
    const off0 = q.rng ? q.rng[0] : 0;
    const out = []; let i = 0;
    while (i < rows.length) {
      let j = i + 1;
      while (j < rows.length && eqAll(rows[i], rows[j])) j++;
      const g = rows.slice(i, j);
      const sh = g.length > 1 ? (off0 * 131) % g.length : 0;
      for (let k = 0; k < g.length; k++) out.push(g[(k + sh) % g.length]);
      i = j;
    }
    rows = out;
  }
  if (q.table === 'wss_price_ticks' && inFilter) {
    if (F.fail && F.fail.tickQueryForToken && inFilter.v.includes(F.fail.tickQueryForToken)) {
      return { data: null, error: { message: 'canceling statement due to statement timeout' } };
    }
    F.tickPages++;
    F.tickPageLog.push({ tokens: inFilter.v, off: q.rng ? q.rng[0] : null, rows: Math.max(0, Math.min(rows.length, q.rng ? q.rng[1] + 1 : rows.length) - (q.rng ? q.rng[0] : 0)) });
  }
  if (q.rng) rows = rows.slice(q.rng[0], q.rng[1] + 1);
  if (q.lim != null) rows = rows.slice(0, q.lim);
  if (q.table === 'wss_events') { F.createPages++; F.createPageLog.push({ f: q.f.map((x) => x.op + (x.c ? ':' + x.c : '')), rows: rows.length }); }   // 本页实际返回行数
  return { data: q.isSingle ? (rows[0] || null) : rows, error: null };
}
class Q {
  constructor(table, fixture) { this.table = table; this.fixture = fixture; this.f = []; this.o = []; this.lim = null; this.rng = null; this.isSingle = false; this.op = 'select'; this.payload = null; this.opts = undefined; }
  select() { return this; }
  eq(c, v) { this.f.push({ op: 'eq', c, v }); return this; }
  gte(c, v) { this.f.push({ op: 'gte', c, v }); return this; }
  in(c, v) { this.f.push({ op: 'in', c, v }); return this; }
  lt(c, v) { this.f.push({ op: 'lt', c, v }); return this; }
  or(tree) { this.f.push({ op: 'tree', tree }); return this; }
  order(c, { ascending }) { this.o.push({ c, asc: ascending }); return this; }
  limit(n) { this.lim = n; return this; }
  range(a, b) { this.rng = [a, b]; return this; }
  single() { this.isSingle = true; return this; }
  upsert(rows, opts) { this.op = 'upsert'; this.payload = rows; this.opts = opts; return this; }
  then(res, rej) { return Promise.resolve().then(() => execQuery(this)).then(res, rej); }
}
function makeDb(fixture) { return { from: (table) => new Q(table, fixture) }; }

// ───────────────── 夹具 ─────────────────
const LATEST_MS = Date.parse('2026-11-16T08:00:31+00:00');   // 与 182 实测最新 tick 同值
const DAY_MS = 86400000;
const SINCE_MS = LATEST_MS - 45 * DAY_MS;   // --days 45 的窗下界（恰为整数天 → 45 片）
const addr = (i) => '0x' + ((Math.imul(i + 1, 2654435761) >>> 0).toString(16).padStart(8, '0')).repeat(5).slice(0, 40);
const iso = (ms) => new Date(ms).toISOString().replace('Z', '+00:00');   // PostgREST 行形状（+00:00）
const byAddr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const N_GENERAL = 36;
const generalKind = (i) => (i % 9 === 0 ? 'none' : i % 9 === 1 ? 'tiny' : i % 9 === 2 ? 'heavy' : 'normal');
const TIE_FIRST_IDX = 100, TIE_UNIQUE = 1200, TIE_DUP = 5;      // 同秒行组：1200 唯一 + 5 重复行 = 1205 行 > 一页 1000
const EXP_FIRST_IDX = 5000, EXP_UNIQUE = 1000, EXP_DUP = 50;    // --experiment 口径：1000 唯一 + 50 重复行 = 1050 行 > 一页
const universeAddrs = () => {
  const s = new Set();
  for (let i = 0; i < N_GENERAL; i++) s.add(addr(i));
  for (let j = 0; j < TIE_UNIQUE; j++) s.add(addr(TIE_FIRST_IDX + j));
  s.add(addr(4000)); s.add(addr(4001));
  return s;
};
const U = universeAddrs();
const N = U.size;   // 1238
const SORTED = [...U].sort(byAddr);

function buildFixture() {
  const F = {
    tables: { wss_price_ticks: [], wss_events: [], experiments: [], experiment_tokens: [] },
    profiles: new Map(), tickPages: 0, tickPageLog: [], createPages: 0, createPageLog: [], upsertAttempts: 0, upsertedRows: 0,
    nextId: 1, createMs: {}, maxUsd: {}, fail: null,
  };
  const rnd = mulberry32(20261130);
  const pushTick = (tok, ts, k, priceUsd, isBuy) => F.tables.wss_price_ticks.push({
    id: F.nextId++, token_address: tok, trader_address: addr(50000 + Math.floor(rnd() * 12)), trade_type: isBuy ? 'buy' : 'sell',
    block_time: iso(ts), block_number: 60000000 + Math.floor((ts - LATEST_MS) / 450), log_index: k % 3,
    bnb_amount: 0.02 + rnd() * 0.3, price_bnb: priceUsd / 745, price_usd: priceUsd, price_outlier: false,   // bnb ≥ 0.02 > 尘门 0.001 → 可用价
  });
  // ── 通用 36 票：0 tick / 3 tick / 2500 tick（重票）/ 30~80 tick ──
  for (let i = 0; i < N_GENERAL; i++) {
    const kind = generalKind(i);
    const c = LATEST_MS - (1 + Math.floor(rnd() * 44)) * 86400000;
    F.createMs[i] = c;
    const n = kind === 'none' ? 0 : kind === 'tiny' ? 3 : kind === 'heavy' ? 2500 : 30 + Math.floor(rnd() * 51);
    let ts = c + 1000, mx = 0;
    for (let k = 0; k < n; k++) {
      ts += 300 + Math.floor(rnd() * 900);
      if (kind === 'heavy' && k === 1500) ts += 40 * 1000;   // 重票内嵌 40s 空窗（首可见时刻走真实空窗而非 classified_at 回退）
      const priceUsd = 5e-6 * (1 + rnd() * 3);
      mx = Math.max(mx, priceUsd);
      pushTick(addr(i), ts, k, priceUsd, rnd() < 0.6);
    }
    F.maxUsd[i] = mx;
  }
  // ── wss_events：窗内 36 行（平台三口径 + four.meme 缺 payload）+ 同秒行组 + 窗外诱饵 + 非创建行诱饵 ──
  const ev = [];
  const sinceMs = SINCE_MS;
  for (let i = 0; i < N_GENERAL; i++) {
    const platform = i % 3 === 0 ? 'flap' : i % 3 === 1 ? 'gang' : 'fourmeme';
    ev.push({ kind: 'token_create', token_address: addr(i), platform, block_time: iso(F.createMs[i]),
      payload: platform === 'fourmeme' ? (i === 8 ? {} : { totalSupply: 1e9 }) : { foo: 1 } });
  }
  for (let j = 0; j < TIE_UNIQUE + TIE_DUP; j++) {
    ev.push({ kind: 'token_create', token_address: addr(TIE_FIRST_IDX + (j < TIE_UNIQUE ? j : j - TIE_UNIQUE)), platform: 'fourmeme', block_time: iso(LATEST_MS - 12 * 3600000), payload: { totalSupply: 1e9 } });
  }
  for (let j = 0; j < 30; j++) ev.push({ kind: 'token_create', token_address: addr(2000 + j), platform: 'fourmeme', block_time: iso(sinceMs - 60000), payload: { totalSupply: 1e9 } });   // 窗外（早于 since）
  ev.push({ kind: 'token_create', token_address: addr(4002), platform: 'fourmeme', block_time: iso(sinceMs - 1), payload: { totalSupply: 1e9 } });              // 紧邻 since 之前 1ms（窗外）
  ev.push({ kind: 'token_create', token_address: addr(4000), platform: 'fourmeme', block_time: iso(sinceMs), payload: { totalSupply: 1e9 } });                 // 恰在 since（窗内下界，闭）
  ev.push({ kind: 'token_create', token_address: addr(4001), platform: 'fourmeme', block_time: iso(LATEST_MS), payload: { totalSupply: 1e9 } });              // 恰在最新 tick 时刻（窗内上界，闭）
  for (let j = 0; j < 20; j++) ev.push({ kind: 'graduation', token_address: addr(3000 + j), platform: 'fourmeme', block_time: iso(LATEST_MS - 3600000), payload: {} });                 // 非创建行
  F.tables.wss_events = ev.reverse();   // 夹具逆序：桩按 order 排序，同秒行组内保持「任意序」
  // ── --experiment 口径：回测实验 → 源实验；experiment_tokens 1050 行（同 token 多行）──
  F.tables.experiments.push({ id: 'exp-bt-0001', config: { backtest: { sourceExperimentId: 'exp-src-0002' } } });
  for (let j = 0; j < EXP_UNIQUE + EXP_DUP; j++) {
    F.tables.experiment_tokens.push({ experiment_id: 'exp-src-0002', token_address: addr(EXP_FIRST_IDX + (j < EXP_DUP ? j : j - EXP_DUP)), raw_api_data: { totalSupply: 777 }, created_at: iso(LATEST_MS - 40 * 86400000) });   // 全部并列（回测窗口实验批量插入真实形状）；50 重复行在前（跨页并列失稳会漏掉尾部唯一票）
  }
  for (let j = 0; j < 5; j++) {   // 源实验前 5 票给 ticks（涨幅基数断言用）
    let ts = LATEST_MS - 39 * 86400000, mx = 0;
    for (let k = 0; k < 40; k++) {
      ts += 700;
      const priceUsd = 4e-6 * (1 + rnd() * 2);
      mx = Math.max(mx, priceUsd);
      pushTick(addr(EXP_FIRST_IDX + j), ts, k, priceUsd, k % 3 !== 2);
    }
    F.maxUsd[EXP_FIRST_IDX + j] = mx;
  }
  // 最新 ticks 行（id 最大）：block_time = LATEST_MS——--days 的「最新数据」锚；票在全集之外
  pushTick(addr(99999), LATEST_MS, 0, 5e-6, true);
  F.tables.wss_price_ticks[F.tables.wss_price_ticks.length - 1].id = 1e9;
  return F;
}

async function run(F, argv, chunkTokens) {
  currentDb = makeDb(F);
  const lines = [];
  const orig = console.log;
  console.log = (...a) => { lines.push(a.join(' ')); };
  try { await script.main({ argv, chunkTokens }); return { ok: true, lines }; }
  catch (e) { return { ok: false, lines, err: e }; }
  finally { console.log = orig; }
}
// 归一（去时间戳字段）：classified_at / category_visible_at 回退值随运行时刻变化
function norm(row) {
  const r = JSON.parse(JSON.stringify(row));
  if (r.category_visible_at === r.classified_at) r.category_visible_at = '<now>';
  delete r.classified_at;
  if (r.profile.category_visible_at === r.profile.classified_at) r.profile.category_visible_at = '<now>';
  delete r.profile.classified_at;
  return r;
}
const normMap = (F) => { const m = {}; for (const k of [...F.profiles.keys()].sort(byAddr)) m[k] = norm(F.profiles.get(k)); return m; };
const linesWith = (lines, prefix) => lines.filter((l) => l.startsWith(prefix));
const chunkOf = (i, ch) => SORTED.slice(i * ch, (i + 1) * ch);

(async function mainTest() {
  const freshTicks = buildFixture().tables.wss_price_ticks;
  const inUniverse = freshTicks.filter((t) => U.has(t.token_address));
  const withTicks = new Set(inUniverse.map((t) => t.token_address)).size;

  console.log('A. tokenCreateKeysetFilter');
  {
    ok(script.tokenCreateKeysetFilter(null) === null, 'A1 首屏（无游标）→ null（不加过滤）');
    const s = script.tokenCreateKeysetFilter({ bt: '2026-10-28T07:07:13.000+00:00', addr: '0xabc' });
    ok(s === 'block_time.gt.2026-10-28T07:07:13.000+00:00,and(block_time.eq.2026-10-28T07:07:13.000+00:00,token_address.gt.0xabc)', `A2 游标 → 复合键逻辑树: ${s}`);
    const tree = parseTree('or(' + s + ')');   // .or(x) 顶层 = OR
    const row = (bt, a) => ({ block_time: bt, token_address: a });
    ok(evalNode(tree, row('2026-10-28T07:07:14.000+00:00', '0x001')) === true
      && evalNode(tree, row('2026-10-28T07:07:13.000+00:00', '0xabd')) === true
      && evalNode(tree, row('2026-10-28T07:07:13.000+00:00', '0xabc')) === false
      && evalNode(tree, row('2026-10-28T07:07:13.000+00:00', '0xabb')) === false
      && evalNode(tree, row('2026-10-28T07:07:12.000+00:00', '0xfff')) === false, 'A3 逻辑树求值：晚于游标秒 / 同秒地址更大 → 取；游标行自身 / 同秒地址更小 / 更早秒 → 不取');
  }

  console.log('B. --days 全集分页（按天切片 + 片内复合 keyset）');
  const F0 = buildFixture();
  const R0 = await run(F0, ['--days', '45'], undefined);
  {
    ok(R0.ok, `B1 运行成功${R0.ok ? '' : '：' + R0.err.message}`);
    const tok = linesWith(R0.lines, 'token 全集 ');
    ok(tok.length === 1 && tok[0] === `token 全集 ${N}`, `B2 token 全集 = ${N}（36 通用 + 同秒组 1200 唯一 + 窗两端边界票 2；5 重复行去重）: ${tok[0]}`);
    // 期望查询次数：整数天 → 每天一片共 45 片（空片也发 1 次）+ 片内每满 1000 行多 1 页
    const evRows = F0.tables.wss_events.filter((r) => r.kind === 'token_create' && Date.parse(r.block_time) >= SINCE_MS);
    const sliceN = new Map();
    for (const r of evRows) { const k = Math.min(44, Math.floor((Date.parse(r.block_time) - SINCE_MS) / DAY_MS)); sliceN.set(k, (sliceN.get(k) || 0) + 1); }
    const expPages = 45 + [...sliceN.values()].reduce((acc, v) => acc + Math.floor(v / 1000), 0);
    const lastN = sliceN.get(44) || 0;
    ok(evRows.length === N_GENERAL + TIE_UNIQUE + TIE_DUP + 2 && lastN > 1000 && expPages === 46, `B3 夹具自检：窗内创建行 ${evRows.length}（末片 ${lastN} 行 > 一页）→ 期望 ${expPages} 次查询`);
    ok(F0.createPages === expPages, `B4 全集查询 ${expPages} 次（45 片 + 末片同秒行组跨 2 页）: 实际 ${F0.createPages} 次`);
    const last2 = F0.createPageLog.slice(-2);
    ok(last2.length === 2 && last2[0].rows === 1000 && !last2[0].f.includes('tree') && last2[0].f.includes('gte:block_time') && last2[0].f.includes('lt:block_time')
      && last2[1].rows === lastN - 1000 && last2[1].f.includes('tree') && last2[1].f.includes('gte:block_time') && last2[1].f.includes('lt:block_time'),
      `B5 末片：首页满 1000 行（带片上下界 gte/lt、无游标）→ 续页带片上下界 + 复合游标取余 ${lastN - 1000} 行——页界落在同秒行组内部，片内单键 block_time 分页在此必丢组内余行` + (last2.length === 2 && last2[0].rows === 1000 && last2[1].rows === lastN - 1000 ? '' : ' | 末两次查询 ' + JSON.stringify(last2.map((p) => p.rows)) + ' ' + JSON.stringify(last2.map((p) => p.f))));
    ok(F0.profiles.size === N, `B6 upsert 行数 = 全集 ${N}: 实际 ${F0.profiles.size}`);
    ok(F0.profiles.has(addr(4000)) && F0.profiles.has(addr(4001)), 'B7 窗两端闭区间：恰在 since 的创建行、恰在最新 tick 时刻的创建行都入集');
    let allTie = true;
    for (let j = 0; j < TIE_UNIQUE; j++) {
      const r = F0.profiles.get(addr(TIE_FIRST_IDX + j));
      if (!r || r.category !== 'low_activity' || r.profile.reason !== 'low_activity: 无 ticks') { allTie = false; break; }
    }
    ok(allTie, 'B8 同秒组 1200 票全部入集（无 tick → low_activity 占位行）');
    let decoy = 0;
    for (let j = 0; j < 30; j++) if (F0.profiles.has(addr(2000 + j))) decoy++;
    for (let j = 0; j < 20; j++) if (F0.profiles.has(addr(3000 + j))) decoy++;
    if (F0.profiles.has(addr(4002))) decoy++;
    ok(decoy === 0, 'B9 窗外行（早于 since，含紧邻前 1ms）与非 token_create 行不入集');
    // 发行量三口径：peak_mcap_usd = 可用价最高 priceUsd × 发行量
    const pm = (i) => F0.profiles.get(addr(i)).peak_mcap_usd;
    ok(generalKind(3) === 'normal' && pm(3) === F0.maxUsd[3] * FLAP_SENTINEL, `B10 flap 票发行量 = FLAP_TOTAL_SUPPLY 哨兵（${pm(3)}）`);
    ok(generalKind(4) === 'normal' && pm(4) === F0.maxUsd[4] * GANG_SENTINEL, `B11 gang 票发行量 = GANG_TOTAL_SUPPLY 哨兵（${pm(4)}）`);
    ok(generalKind(5) === 'normal' && pm(5) === F0.maxUsd[5] * 1e9, `B12 four.meme 票发行量 = payload.totalSupply（${pm(5)}）`);
    ok(generalKind(8) === 'normal' && pm(8) === 0 && F0.profiles.get(addr(8)).category === 'low_quality', `B13 four.meme 缺 payload.totalSupply → 发行量 0 → 峰值市值 0 → low_quality（${F0.profiles.get(addr(8)).category}）`);
    const d = linesWith(R0.lines, '--days ');
    ok(d.length === 1 && d[0].startsWith('--days 45：自最新 ticks 2026-11-16T08:00:31'), `B14 「最新数据」锚 = ticks 最大 id 行 block_time（非墙钟）: ${d[0]}`);
    ok(F0.upsertAttempts === Math.ceil(N / 100), `B15 upsert 按 100 行/批（${F0.upsertAttempts} 批）`);
    // 非整数天：半天窗 → 单片 [最新−12h, 最新+1ms)
    const Fh = buildFixture(); const Rh = await run(Fh, ['--days', '0.5'], undefined);
    const tokh = linesWith(Rh.lines, 'token 全集 ');
    ok(Rh.ok && tokh.length === 1 && tokh[0] === `token 全集 ${TIE_UNIQUE + 1}` && Fh.createPages === 2, `B16 --days 0.5（非整数天）→ 单片：同秒组 1200（恰在片下界）+ 上界票 1 = ${tokh[0]}，2 次查询（实际 ${Fh.createPages}）`);
  }

  console.log('C. 分块流式 = 全量；重票翻页；输出协议');
  {
    const P = parseTokenProfileRun(R0.lines.join('\n'));
    ok(P.tokens === N && P.written === N && P.classifier_version === CLASSIFIER_VERSION, `C1 协议行（daily 管线 parse.js）：token 全集 ${P.tokens} / 写入 ${P.written} / 版本 ${P.classifier_version}`);
    ok(P.ticks === inUniverse.length && P.tokens_with_ticks === withTicks && Number.isFinite(P.fetch_ms), `C2 协议行：ticks ${P.ticks}（夹具窗内 tick 行 ${inUniverse.length}）/ 有 tick token ${P.tokens_with_ticks}（期望 ${withTicks}）/ 装载耗时 ${P.fetch_ms}ms`);
    const catSum = Object.values(P.category_counts).reduce((s, v) => s + v, 0);
    ok(catSum === N, `C3 协议行：分类分布合计 ${catSum} = 全集（${JSON.stringify(P.category_counts)}）`);
    ok(linesWith(R0.lines, '[进度]').length === 1, 'C4 缺省块 2000 > 全集 → 单块跑完，出 1 行进度');
    // 重票：所在批翻页数 = floor(批内行数/1000)+1，offset 连续
    const heavy = addr(2);
    const batchLog = F0.tickPageLog.filter((p) => p.tokens.includes(heavy));
    const batchSet = new Set(batchLog[0].tokens);
    const batchRows = inUniverse.filter((t) => batchSet.has(t.token_address)).length;
    ok(batchLog.length === Math.floor(batchRows / 1000) + 1 && batchLog.every((p, i) => p.off === i * 1000) && batchLog.reduce((s, p) => s + p.rows, 0) === batchRows,
      `C5 重票所在批：${batchRows} 行 / ${batchLog.length} 页（offset 0 起 +1000 连续，页行数合计 = 批内行数）`);
    const hRow = F0.profiles.get(heavy).profile;
    const hTicks = inUniverse.filter((t) => t.token_address === heavy);
    ok(hTicks.length === 2500 && hRow.first_tick_time === new Date(hTicks[0].block_time).toISOString() && hRow.last_tick_time === new Date(hTicks[hTicks.length - 1].block_time).toISOString(), 'C6 重票 2500 tick：首尾 tick 时刻 = 夹具首尾行（多页全量装载，无页丢失）');
    // 分块 parity
    const F7 = buildFixture(); const R7 = await run(F7, ['--days', '45'], 7);
    const F1 = buildFixture(); const R1 = await run(F1, ['--days', '45'], 1);
    ok(R7.ok && R1.ok, `C7 块大小 7 / 1 两跑成功${R7.ok && R1.ok ? '' : '：' + (R7.ok ? R1.err.message : R7.err.message)}`);
    const m0 = normMap(F0), m7 = normMap(F7), m1 = normMap(F1);
    ok(JSON.stringify(m7) === JSON.stringify(m0) && JSON.stringify(m1) === JSON.stringify(m0), `C8 块 2000 / 7 / 1 三跑 upsert 行逐键逐值相同（${Object.keys(m0).length} 票）`);
    ok(linesWith(R7.lines, '[进度]').length === Math.ceil(N / 7) && linesWith(R1.lines, '[进度]').length === N, `C9 进度行数 = 块数（7/块 → ${linesWith(R7.lines, '[进度]').length} 行；1/块 → ${linesWith(R1.lines, '[进度]').length} 行）`);
    // 进度/留痕行不得撞 daily 管线分类行协议（^ {2}[a-z_]+ +(\d+)$）
    const catLines = R1.lines.filter((l) => /^ {2}[a-z_]+ +(\d+) *$/.test(l));
    const P1 = parseTokenProfileRun(R1.lines.join('\n'));
    ok(catLines.every((l) => /^ {2}(wash|high_mcap_wash|pump_dump|quality|high_mcap|normal|low_quality|low_activity) +\d+$/.test(l))
      && Object.values(P1.category_counts).reduce((s, v) => s + v, 0) === N && P1.written === N && P1.tokens === N && P1.ticks === inUniverse.length,
      `C10 1 token/块（${linesWith(R1.lines, '[进度]').length} 行进度）输出里，分类行协议只命中真分类行（分布合计仍 = 全集，其余协议行数值不变）`);
  }

  console.log('D. --experiment 口径');
  {
    const F = buildFixture();
    const R = await run(F, ['--experiment', 'exp-bt-0001'], undefined);
    ok(R.ok, `D1 运行成功${R.ok ? '' : '：' + R.err.message}`);
    const tok = linesWith(R.lines, 'token 全集 ');
    ok(tok.length === 1 && tok[0] === `token 全集 ${EXP_UNIQUE}`, `D2 回测实验 → 源实验 experiment_tokens：1050 行（50 重复）→ ${EXP_UNIQUE} token: ${tok[0]}`);
    ok(R.lines.some((l) => l.startsWith('实验 exp-bt-0 → 代币源实验 exp-src-')), 'D3 源实验解析留痕行保留');
    const r = F.profiles.get(addr(EXP_FIRST_IDX));
    ok(r && r.peak_mcap_usd === F.maxUsd[EXP_FIRST_IDX] * 777, `D4 涨幅基数 = raw_api_data.totalSupply（peak_mcap_usd ${r && r.peak_mcap_usd}）`);
    ok(F.createPages === 0 && !linesWith(R.lines, '--days ').length, 'D5 --experiment 单口径不触发时间窗取票');
    const P2 = parseTokenProfileRun(R.lines.join('\n'));
    ok(P2.tokens === EXP_UNIQUE && P2.written === EXP_UNIQUE && P2.ticks === 200 && P2.tokens_with_ticks === 5, `D6 协议行：${P2.tokens} token / ticks ${P2.ticks} / 有 tick ${P2.tokens_with_ticks} / 写入 ${P2.written}`);
    // D7 事故现场反证：experiment_tokens 1050 行 created_at 全等（真实回测窗口实验形状）→ 单键 created_at 排序
    // 跨页并列不稳定必漏行（桩按页偏移旋转并列组 → 漏走 50 行）；复合排序 (created_at, token_address) 全量不漏
    ok(P2.tokens === EXP_UNIQUE && P2.written === EXP_UNIQUE && tok[0] === `token 全集 ${EXP_UNIQUE}`,
      `D7 created_at 全并列 + 跨页：复合排序 (created_at, token_address) 全量不漏（${tok[0]}）`);
  }

  console.log('E. 断点续跑');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'btp-resume-'));
  {
    const CH = 7;
    const doneN = chunkOf(0, CH).length + chunkOf(1, CH).length;
    // E1：块 2 的 ticks 查询超时
    const F = buildFixture();
    const resume = path.join(tmpDir, 'r1.resume');
    F.fail = { tickQueryForToken: chunkOf(2, CH)[0] };
    const Ra = await run(F, ['--days', '45', '--resume', resume], CH);
    ok(!Ra.ok && /ticks 查询失败: canceling statement due to statement timeout/.test(Ra.err.message), `E1 块 2 的 ticks 查询失败 → 整轮失败并抛出（不吞）: ${Ra.ok ? '却成功' : Ra.err.message}`);
    const file = fs.readFileSync(resume, 'utf8').split('\n').filter(Boolean);
    ok(file[0] === `# universe=${N} first=${SORTED[0]} last=${SORTED[N - 1]} chunk=${CH} classifier=${CLASSIFIER_VERSION}`, `E2 续跑文件首行 = 全集指纹: ${file[0].slice(0, 70)}…`);
    ok(JSON.stringify(file.slice(1)) === JSON.stringify(['0', '1']), `E3 失败前已完成的块号 0、1 在文件；失败块 2 不在: ${JSON.stringify(file.slice(1))}`);
    ok(F.profiles.size === doneN, `E4 已写行 = 块 0+1 的 ${doneN} 票（失败块零写入）: ${F.profiles.size}`);
    // E5：续跑
    const F2 = buildFixture();
    const Rb = await run(F2, ['--days', '45', '--resume', resume], CH);
    ok(Rb.ok, `E5 --resume 重启成功${Rb.ok ? '' : '：' + Rb.err.message}`);
    ok(F2.createPages === F0.createPages && linesWith(Rb.lines, '[续报]').length === 0 && linesWith(Rb.lines, '[续跑]').length === 1 && linesWith(Rb.lines, '[续跑]')[0].includes(`已完成 2 块，跳过`), `E6 续跑仍重取全集（指纹校验需要）并留痕: ${linesWith(Rb.lines, '[续跑]')[0]}`);
    const doneSet = new Set([...chunkOf(0, CH), ...chunkOf(1, CH)]);
    const reQ = F2.tickPageLog.filter((p) => p.tokens.some((t) => doneSet.has(t))).length;
    ok(reQ === 0, `E7 已完成块的票零重查 ticks（命中批数 ${reQ}）`);
    ok(F2.profiles.size === N - doneN, `E8 续跑只写剩余块（${N - doneN} 票）`);
    const w = linesWith(Rb.lines, '写入 token_profiles ');
    ok(w.length === 1 && w[0] === `写入 token_profiles ${N - doneN} 行（source=offline, ${CLASSIFIER_VERSION}）`, `E9 续跑的汇总行只计本轮所写: ${w[0]}`);
    // 续跑终态 = 一次跑完的终态
    const Ff = buildFixture(); const Rf = await run(Ff, ['--days', '45'], CH);
    const merged = {};
    for (const [k, v] of F.profiles) merged[k] = norm(v);      // 首跑已写（块 0/1）
    for (const [k, v] of F2.profiles) merged[k] = norm(v);     // 续跑所写（块 2+）
    const fullNorm = normMap(Ff);
    const diffKey = Object.keys(merged).find((k) => JSON.stringify(merged[k]) !== JSON.stringify(fullNorm[k]));
    ok(Rf.ok && diffKey === undefined && Object.keys(merged).length === N, `E10 续跑终态（首跑块 0/1 + 续跑块 2+）与一次跑完逐键逐值相同（${Object.keys(merged).length} 票）` + (diffKey === undefined ? '' : ` | 首个差异键 ${diffKey} ${Rf.ok ? '' : Rf.err.message}\n    merged=${JSON.stringify(merged[diffKey]).slice(0, 500)}\n    full  =${JSON.stringify(fullNorm[diffKey]).slice(0, 500)}`));
    // E11：块内 upsert 第二批失败 → 块号不记
    const CH3 = 150;   // 块 150 票 → 2 个 upsert 批
    const F3 = buildFixture();
    const resume3 = path.join(tmpDir, 'r3.resume');
    F3.fail = { upsertAttempt: 2 };
    const Rc = await run(F3, ['--days', '45', '--resume', resume3], CH3);
    ok(!Rc.ok && /token_profiles 写入失败: 写入被注入失败/.test(Rc.err.message), `E11 块 0 的第 2 个 upsert 批失败 → 整轮失败并抛出: ${Rc.ok ? '却成功' : Rc.err.message}`);
    ok(F3.profiles.size === 100 && fs.readFileSync(resume3, 'utf8').split('\n').filter(Boolean).length === 1, `E12 半途块（批 1 已写 100 行、批 2 失败）块号不记入续跑文件（已写 ${F3.profiles.size} 行 / 文件仅指纹行）`);
    const F4 = buildFixture();
    const Rd = await run(F4, ['--days', '45', '--resume', resume3], CH3);
    ok(Rd.ok && F4.profiles.size === N && linesWith(Rd.lines, '[续跑]').length === 0, `E13 续跑从块 0 重做半途块（整块幂等重写）直至全集: ${F4.profiles.size}`);
    ok(JSON.stringify(normMap(F4)) === JSON.stringify(fullNorm), 'E14 半途块重做后的终态 = 一次跑完的终态');
    // E15：次块 ticks 查询失败（首块已写）
    const F5 = buildFixture();
    const resume5 = path.join(tmpDir, 'r5.resume');
    F5.fail = { tickQueryForToken: chunkOf(1, CH)[0] };
    const Re = await run(F5, ['--days', '45', '--resume', resume5], CH);
    ok(!Re.ok && fs.readFileSync(resume5, 'utf8').split('\n').filter(Boolean).length === 2 && F5.profiles.size === chunkOf(0, CH).length, 'E15 首块成功次块失败：文件 = 指纹 + 块 0；块 1 零写入');
    // E16：全部块已完成 → 续跑零查询零写入（幂等收尾）
    const F6 = buildFixture();
    const Rg = await run(F6, ['--days', '45', '--resume', resume], CH);
    ok(Rg.ok && F6.tickPageLog.length === 0 && F6.profiles.size === 0 && linesWith(Rg.lines, '写入 token_profiles ')[0] === `写入 token_profiles 0 行（source=offline, ${CLASSIFIER_VERSION}）`, `E16 已完成的续跑文件再跑：零 ticks 查询零写入（${linesWith(Rg.lines, '写入 token_profiles ')[0]}）`);
  }

  console.log('F. 续跑文件防线');
  {
    const resume = path.join(tmpDir, 'r7.resume');
    const F = buildFixture();
    const R = await run(F, ['--days', '45', '--resume', resume], 7);
    ok(R.ok && F.profiles.size === N && linesWith(R.lines, '[进度]').length === Math.ceil(N / 7), `F1 首跑成功（建立指纹，${linesWith(R.lines, '[进度]').length} 块）`);
    const Fb = buildFixture();
    const Rb = await run(Fb, ['--days', '45', '--resume', resume], 5);   // 块大小变
    ok(!Rb.ok && /指纹不符/.test(Rb.err.message) && Fb.profiles.size === 0 && Fb.tickPageLog.length === 0 && Fb.createPages === F0.createPages, `F2 块大小变（7→5）→ 指纹不符拒跑，零 ticks 查询零写入: ${Rb.ok ? '却成功' : Rb.err.message.split('\n')[0]}`);
    const Fc = buildFixture();
    const Rr = await run(Fc, ['--days', '20', '--resume', resume], 7);   // 全集变（窗口变）
    const u20 = new Set();
    for (let i = 0; i < N_GENERAL; i++) if (Fc.createMs[i] >= LATEST_MS - 20 * 86400000) u20.add(addr(i));
    for (let j = 0; j < TIE_UNIQUE; j++) u20.add(addr(TIE_FIRST_IDX + j));
    u20.add(addr(4001));
    ok(u20.size !== N && !Rr.ok && /指纹不符/.test(Rr.err.message) && Fc.profiles.size === 0 && Fc.tickPageLog.length === 0, `F3 全集变（--days 45→20：${N} → ${u20.size} 票）→ 指纹不符拒跑: ${Rr.ok ? '却成功' : Rr.err.message.split('\n')[0]}`);
    // 直接函数：分类器版本进指纹
    const lst = ['0xb', '0xa', '0xc'];
    const fp = script.universeFingerprint(lst, 7);
    ok(fp === `# universe=3 first=0xb last=0xc chunk=7 classifier=${CLASSIFIER_VERSION}`, `F4 指纹含 token 数/首尾地址（按传入序）/块大小/分类器版本: ${fp}`);
    const f5 = path.join(tmpDir, 'r8.resume');
    fs.writeFileSync(f5, fp.replace(`classifier=${CLASSIFIER_VERSION}`, 'classifier=bsc-v0') + '\n0\n');
    let threw = null;
    try { script.readResumeFile(f5, fp); } catch (e) { threw = e; }
    ok(threw && /指纹不符/.test(threw.message), 'F5 分类器版本变（首跑旧版、续跑新版）→ 拒跑');
    fs.writeFileSync(f5, '');
    threw = null;
    try { script.readResumeFile(f5, fp); } catch (e) { threw = e; }
    ok(threw && /缺首行指纹/.test(threw.message), 'F6 空文件（缺首行指纹）→ 拒跑');
    fs.writeFileSync(f5, fp + '\nabc\n');
    threw = null;
    try { script.readResumeFile(f5, fp); } catch (e) { threw = e; }
    ok(threw && /格式非法/.test(threw.message), 'F7 非块号行 → 拒跑');
    fs.writeFileSync(f5, fp + '\n\n0\n2\n');
    const d = script.readResumeFile(f5, fp);
    ok(d.size === 2 && d.has(0) && d.has(2), 'F8 合法文件 → 块号集合（空行忽略）');
    ok(script.readResumeFile(path.join(tmpDir, 'not-exist.resume'), fp).size === 0, 'F9 文件不存在 → 空集合（首跑）');
  }

  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log(`\n${fail === 0 ? '✅' : '❌'} build-token-profiles 单测：${pass} 通过 / ${fail} 失败`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
