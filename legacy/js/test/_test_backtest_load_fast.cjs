/**
 * 回测装载提速单测（2026-12-17）：frozen 只读 tick 缓存 + 窗口 token 元数据 /
 * graduation 事件 sidecar + 无 legacy preBuy 时跳过 PreBuyCheckService 初始化。
 * 零 DB 零网络：全桩（tmp cacheDir / fake supabase / 原型 stub）。
 *
 * 覆盖：
 *   A. BacktestTickCache frozen：只读 base+delta、零 probe/fetch/anchor、缓存文件不动；
 *      缺失/损坏 fail-loud（不删缓存不回落 DB）；frozen+forceRefresh 互斥；delta 侧车
 *      与 base 合并读数一致
 *   B. 窗口 token 元数据 sidecar：正常模式写、frozen 读（零 DB 查询，_tokenMeta 写入序
 *      与键值逐位相同）；缺失/损坏/形状不符 fail-loud；空窗口合法形状
 *   C. graduation 事件 sidecar：正常写、frozen 读（零 DB 查询，事件/排序/字段全等）；
 *      缺失 fail-loud
 *   D. 引擎 _loadRawTickRows frozen 透传：source=frozen、processedDataPoints 恰计一次、
 *      零拉取查询、_ticks 与正常模式逐位相同
 *   E. 无 legacy preBuy 买腿跳过 PreBuyCheckService.initialize 源码锁
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { mkdtempSync } = require('fs');

const { BacktestTickCache } = require('../src/trading-engine/core/BacktestTickCache');
const { BacktestEngine, buildWindowCacheScopeKey } = require('../src/trading-engine/implementations/BacktestEngine');
const ENGINE_PATH = path.join(__dirname, '..', 'src', 'trading-engine', 'implementations', 'BacktestEngine.js');
const engineSrc = fs.readFileSync(ENGINE_PATH, 'utf8');

let passed = 0;
function ok(cond, label) { assert.ok(cond, label); passed++; console.log(`  ✓ ${label}`); }

const T0 = Date.UTC(2026, 11, 14, 7, 50, 0);
const T1 = Date.UTC(2026, 11, 16, 7, 50, 0);

function mkRow(id, token, platform, tsMs, extra = {}) {
  return {
    id,
    token_address: token,
    trade_type: 'buy',
    trader_address: '0x' + 'a'.repeat(40),
    sender_address: '0x' + 'b'.repeat(40),
    price_bnb: '1.25e-8',
    price_usd: '0.0000075',
    bnb_amount: '0.01',
    token_amount: '800000',
    block_number: 1000000 + id,
    block_time: new Date(tsMs).toISOString(),
    tx_hash: '0x' + String(id).padStart(64, '0'),
    log_index: id % 7,
    price_outlier: false,
    platform,
    quote_token: null,
    ...extra,
  };
}

function mkTmpDir() { return mkdtempSync(path.join(os.tmpdir(), 'bt-load-fast-')); }

function mkLogger() {
  const logs = { info: [], warn: [], error: [] };
  return {
    logs,
    info: (_e, _t, m) => logs.info.push(m),
    warn: (_e, _t, m) => logs.warn.push(m),
    error: (_e, _t, m) => logs.error.push(m),
  };
}

async function main() {
  console.log('A. BacktestTickCache frozen 只读模式');
  {
    const dir = mkTmpDir();
    const logger = mkLogger();
    const cache = new BacktestTickCache({ logger, cacheDir: dir });
    const rows = [];
    for (let i = 1; i <= 40; i++) rows.push(mkRow(i, '0xAAA', 'fourmeme', T0 + i * 1000));
    const warm = await cache.getOrFetch({
      sourceExperimentId: 'scope-a', platform: 'fourmeme', addresses: ['0xAAA'],
      fetchRows: async () => rows.slice(), probeMaxId: async () => null, anchorExists: async () => true,
    });
    ok(warm.source === 'miss' && warm.rows.length === 40, 'A1 正常模式 MISS 落盘 40 行');
    const basePath = path.join(dir, 'scope-a', 'fourmeme.jsonl.gz');
    const metaPath = path.join(dir, 'scope-a', 'fourmeme.meta.json');
    const baseBufBefore = fs.readFileSync(basePath);
    const metaBefore = fs.readFileSync(metaPath, 'utf8');
    let calls = 0;
    const res = await cache.getOrFetch({
      sourceExperimentId: 'scope-a', platform: 'fourmeme', addresses: ['0xAAA'], frozen: true,
      fetchRows: async () => { calls++; throw new Error('frozen 不应 fetch'); },
      probeMaxId: async () => { calls++; throw new Error('frozen 不应 probe'); },
      anchorExists: async () => { calls++; throw new Error('frozen 不应 anchor'); },
    });
    ok(calls === 0, `A2 frozen 零 probe/fetch/anchor 调用（calls=${calls}）`);
    ok(res.source === 'frozen' && res.rows.length === 40, `A3 frozen source=frozen 40 行（${res.source}/${res.rows.length}）`);
    ok(JSON.stringify(res.rows) === JSON.stringify(rows), 'A4 frozen 行内容与原始 DB 行逐位相同');
    ok(fs.readFileSync(basePath).equals(baseBufBefore) && fs.readFileSync(metaPath, 'utf8') === metaBefore, 'A5 frozen 不改写 base/meta 文件');
    ok(logger.logs.info.some((m) => m.includes('frozen → 40 行')), 'A6 日志留痕 frozen → 40 行');

    // frozen+forceRefresh 互斥
    let threw = null;
    try {
      await cache.getOrFetch({
        sourceExperimentId: 'scope-a', platform: 'fourmeme', addresses: ['0xAAA'], frozen: true, forceRefresh: true,
        fetchRows: async () => [], probeMaxId: async () => null, anchorExists: async () => true,
      });
    } catch (e) { threw = e; }
    ok(threw && /互斥/.test(threw.message), `A7 frozen+forceRefresh 互斥 throw（${threw && threw.message.slice(0, 30)}）`);

    // missing frozen fail-loud 且不建目录/文件
    let threwMissing = null;
    try {
      await cache.getOrFetch({
        sourceExperimentId: 'scope-missing', platform: 'fourmeme', addresses: ['0xAAA'], frozen: true,
        fetchRows: async () => { throw new Error('不应调用'); }, probeMaxId: async () => null, anchorExists: async () => true,
      });
    } catch (e) { threwMissing = e; }
    ok(threwMissing && /frozen tick cache 不可用/.test(threwMissing.message), 'A8 缺失 frozen throw fail-loud');
    ok(!fs.existsSync(path.join(dir, 'scope-missing')), 'A9 缺失 frozen 不创建缓存目录');

    // 损坏 base frozen → throw 且不删文件
    const dirBad = mkTmpDir();
    const cacheBad = new BacktestTickCache({ logger: mkLogger(), cacheDir: dirBad });
    await cacheBad.getOrFetch({
      sourceExperimentId: 'scope-bad', platform: 'fourmeme', addresses: ['0xAAA'],
      fetchRows: async () => rows.slice(0, 5), probeMaxId: async () => null, anchorExists: async () => true,
    });
    const badPath = path.join(dirBad, 'scope-bad', 'fourmeme.jsonl.gz');
    fs.writeFileSync(badPath, Buffer.from('corrupt-gz'));
    // 让 meta.gzipBytes 与 corrupt 文件 size 一致，才能进到读损坏分支
    const badMetaPath = path.join(dirBad, 'scope-bad', 'fourmeme.meta.json');
    const badMeta = JSON.parse(fs.readFileSync(badMetaPath, 'utf8'));
    badMeta.gzipBytes = fs.statSync(badPath).size;
    fs.writeFileSync(badMetaPath, JSON.stringify(badMeta));
    let threwCorrupt = null;
    try {
      await cacheBad.getOrFetch({
        sourceExperimentId: 'scope-bad', platform: 'fourmeme', addresses: ['0xAAA'], frozen: true,
        fetchRows: async () => { throw new Error('不应调用'); }, probeMaxId: async () => null, anchorExists: async () => true,
      });
    } catch (e) { threwCorrupt = e; }
    ok(threwCorrupt && /frozen tick cache 读取失败/.test(threwCorrupt.message), 'A10 损坏 frozen throw 读取失败');
    ok(fs.existsSync(badPath) && fs.existsSync(badMetaPath), 'A11 损坏 frozen 不删缓存文件（不静默重建）');

    // delta 侧车：normal MISS → STALE 追加 delta → frozen 读 base+delta
    const dirD = mkTmpDir();
    const cacheD = new BacktestTickCache({ logger: mkLogger(), cacheDir: dirD });
    const r1 = [mkRow(1, '0xAAA', 'fourmeme', T0), mkRow(2, '0xAAA', 'fourmeme', T0 + 1000)];
    await cacheD.getOrFetch({
      sourceExperimentId: 'scope-d', platform: 'fourmeme', addresses: ['0xAAA'],
      fetchRows: async () => r1.slice(), probeMaxId: async () => null, anchorExists: async () => true,
    });
    const inc = [mkRow(4, '0xAAA', 'fourmeme', T0 + 4000), mkRow(3, '0xAAA', 'fourmeme', T0 + 3000)];
    const st = await cacheD.getOrFetch({
      sourceExperimentId: 'scope-d', platform: 'fourmeme', addresses: ['0xAAA'],
      fetchRows: async (afterId) => { assert.strictEqual(afterId, 2); return inc.slice(); },
      probeMaxId: async () => 4, anchorExists: async () => true,
    });
    ok(st.source === 'stale' && st.rows.length === 4, 'A12 STALE 追加 delta 侧车 4 行');
    let dCalls = 0;
    const fr = await cacheD.getOrFetch({
      sourceExperimentId: 'scope-d', platform: 'fourmeme', addresses: ['0xAAA'], frozen: true,
      fetchRows: async () => { dCalls++; return []; }, probeMaxId: async () => { dCalls++; return null; }, anchorExists: async () => { dCalls++; return true; },
    });
    ok(dCalls === 0 && fr.source === 'frozen' && fr.rows.length === 4, `A13 frozen 含 delta 读 4 行零 DB 调用（${fr.rows.length}/${dCalls}）`);
    ok(JSON.stringify(fr.rows) === JSON.stringify(st.rows), 'A14 frozen base+delta 结果 ≡ STALE 返回（升序一致）');
    // 删 delta 文件 → frozen 判失配 fail-loud
    fs.rmSync(path.join(dirD, 'scope-d', 'fourmeme.delta.jsonl'));
    let threwDelta = null;
    try {
      await cacheD.getOrFetch({
        sourceExperimentId: 'scope-d', platform: 'fourmeme', addresses: ['0xAAA'], frozen: true,
        fetchRows: async () => [], probeMaxId: async () => null, anchorExists: async () => true,
      });
    } catch (e) { threwDelta = e; }
    ok(threwDelta && /frozen tick cache 不可用/.test(threwDelta.message), 'A15 缺 delta 文件 frozen throw fail-loud');
  }

  console.log('B. 窗口 token 元数据 sidecar（正常写 / frozen 读）');
  {
    const dir = mkTmpDir();
    const logger = mkLogger();
    const scopeKey = buildWindowCacheScopeKey(T0, T1);
    const events = [
      { id: 1, token_address: '0xf1', platform: 'fourmeme', payload: { symbol: 'F1', name: 'Four1', creator: '0xc1', totalSupply: '1000000', txHash: '0xt1' }, block_time: new Date(T0 + 1000).toISOString(), kind: 'token_create' },
      { id: 2, token_address: '0xla', platform: 'flap', payload: { symbol: 'LA', name: 'FlapA', creator: '0xc2' }, block_time: new Date(T0 + 2000).toISOString(), kind: 'token_create' },
      { id: 3, token_address: '0xlb', platform: 'flap', payload: { symbol: 'LB', name: 'FlapB', creator: '0xc3' }, block_time: new Date(T0 + 3000).toISOString(), kind: 'token_create' },
    ];
    let queryCount = 0;
    const supabase = {
      from() {
        if (queryCount++ > 100) throw new Error('查询失控');
        const state = { eq: {}, gte: null, lte: null };
        const b = {};
        b.select = () => b;
        b.eq = (c, v) => { state.eq[c] = v; return b; };
        b.gte = (c, v) => { state.gte = [c, v]; return b; };
        b.lte = (c, v) => { state.lte = [c, v]; return b; };
        b.limit = (lim) => {
          const rows = events.filter((r) => {
            for (const [c, v] of Object.entries(state.eq)) if (r[c] !== v) return false;
            if (state.gte && !(r[state.gte[0]] >= state.gte[1])) return false;
            if (state.lte && !(r[state.lte[0]] <= state.lte[1])) return false;
            return true;
          });
          return Promise.resolve({ data: rows.slice(0, lim), count: rows.length, error: null });
        };
        return b;
      },
    };
    const stubNormal = {
      _platforms: ['fourmeme', 'flap'],
      _startTimeFilter: T0,
      _endTimeFilter: T1,
      _tokenMeta: new Map(),
      _tokenAddressFilter: null,
      _sourceExperimentId: null,
      _caseCollectionId: null,
      _experimentId: 'bt-meta',
      _tickCache: new BacktestTickCache({ logger, cacheDir: dir }),
      _tickCacheScopeKey: scopeKey,
      _frozenTickCache: false,
      logger,
      _loadTokenMetadataFromEvents: BacktestEngine.prototype._loadTokenMetadataFromEvents,
    };
    await stubNormal._loadTokenMetadataFromEvents(supabase);
    const normalEntries = [...stubNormal._tokenMeta.entries()];
    ok(normalEntries.length === 3, 'B1 正常模式收 3 票');
    const sidecarPath = fs.readdirSync(path.join(dir, scopeKey)).find((f) => f.startsWith('token-meta-'));
    ok(!!sidecarPath, `B2 正常模式写入 token-meta sidecar（${sidecarPath}）`);
    const sc = JSON.parse(fs.readFileSync(path.join(dir, scopeKey, sidecarPath), 'utf8'));
    ok(sc.version === 1 && sc.scopeKey === scopeKey && sc.entries.length === 3
      && sc.platformCounts.fourmeme === 1 && sc.platformCounts.flap === 2, 'B3 sidecar 形状（version/scope/counts/entries）');

    // frozen 读：fake supabase 任何调用都 throw
    const frozenStub = {
      _platforms: ['fourmeme', 'flap'],
      _startTimeFilter: T0,
      _endTimeFilter: T1,
      _tokenMeta: new Map(),
      _sourceExperimentId: null,
      _caseCollectionId: null,
      _experimentId: 'bt-meta',
      _tickCache: new BacktestTickCache({ logger, cacheDir: dir }),
      _tickCacheScopeKey: scopeKey,
      _frozenTickCache: true,
      logger,
      _loadTokenMetadataFromEvents: BacktestEngine.prototype._loadTokenMetadataFromEvents,
    };
    await frozenStub._loadTokenMetadataFromEvents({ from() { throw new Error('frozen 不应查 DB'); } });
    const frozenEntries = [...frozenStub._tokenMeta.entries()];
    ok(JSON.stringify(frozenEntries) === JSON.stringify(normalEntries), 'B4 frozen 读与正常模式 _tokenMeta 逐位相同（含写入序）');
    ok(logger.logs.info.some((m) => m.includes('token 元数据 frozen 快照命中: 3 票')), 'B5 frozen 命中日志留痕');
    ok(logger.logs.info.filter((m) => m.startsWith('时间范围通道 token 集')).length >= 4, 'B6 两模式都打出台级 token 集日志');

    // frozen 缺失 → throw
    const missingStub = { ...frozenStub, _tokenMeta: new Map(), _tickCacheScopeKey: buildWindowCacheScopeKey(T0, T1 + 1000), _loadTokenMetadataFromEvents: BacktestEngine.prototype._loadTokenMetadataFromEvents };
    let threwMissing = null;
    try { await missingStub._loadTokenMetadataFromEvents({ from() { throw new Error('不应查询'); } }); } catch (e) { threwMissing = e; }
    ok(threwMissing && /缺少窗口 token 元数据快照/.test(threwMissing.message), 'B7 frozen 缺 sidecar throw fail-loud');

    // 损坏 sidecar → throw
    fs.writeFileSync(path.join(dir, scopeKey, sidecarPath), '{bad json');
    let threwCorrupt = null;
    try { await frozenStub._loadTokenMetadataFromEvents({ from() { throw new Error('不应查询'); } }); } catch (e) { threwCorrupt = e; }
    ok(threwCorrupt && /装载元数据缓存损坏/.test(threwCorrupt.message), 'B8 sidecar JSON 损坏 throw fail-loud');

    // 形状不符（platformKey 不符）→ throw
    const badShape = { ...sc, platformKey: 'flap+gang' };
    fs.writeFileSync(path.join(dir, scopeKey, sidecarPath), JSON.stringify(badShape));
    let threwShape = null;
    try { await frozenStub._loadTokenMetadataFromEvents({ from() { throw new Error('不应查询'); } }); } catch (e) { threwShape = e; }
    ok(threwShape && /形状不符/.test(threwShape.message), 'B9 sidecar 形状不符 throw fail-loud');

    // 空窗口正常写 → frozen 读空（合法形状）
    const dirE = mkTmpDir();
    const scopeE = buildWindowCacheScopeKey(T0 + 5000, T1 + 5000);
    const loggerE = mkLogger();
    const emptySupa = {
      from() {
        const b = {};
        b.select = () => b; b.eq = () => b; b.gte = () => b; b.lte = () => b;
        b.limit = () => Promise.resolve({ data: [], count: 0, error: null });
        return b;
      },
    };
    const stubE = {
      _platforms: ['flap'], _startTimeFilter: T0 + 5000, _endTimeFilter: T1 + 5000,
      _tokenMeta: new Map(), _sourceExperimentId: null, _caseCollectionId: null,
      _experimentId: 'bt-empty', _tickCache: new BacktestTickCache({ logger: loggerE, cacheDir: dirE }),
      _tickCacheScopeKey: scopeE, _frozenTickCache: false, logger: loggerE,
      _loadTokenMetadataFromEvents: BacktestEngine.prototype._loadTokenMetadataFromEvents,
    };
    await stubE._loadTokenMetadataFromEvents(emptySupa);
    ok(stubE._tokenMeta.size === 0 && loggerE.logs.warn.some((m) => m.includes('空 token 集合法形状')), 'B10 空窗口正常模式 warn 不阻断');
    const stubE2 = { ...stubE, _tokenMeta: new Map(), _frozenTickCache: true };
    await stubE2._loadTokenMetadataFromEvents(null);
    ok(stubE2._tokenMeta.size === 0, 'B11 空窗口 frozen 读回空集');
  }

  console.log('C. graduation 事件 sidecar（正常写 / frozen 读）');
  {
    const dir = mkTmpDir();
    const logger = mkLogger();
    const scopeKey = buildWindowCacheScopeKey(T0, T1);
    const gradRows = [
      { token_address: '0xAAA', payload: { blockTimeMs: T0 + 5000, fundsBnb: 15.2, quoteToken: null }, block_time: new Date(T0 + 5000).toISOString() },
      { token_address: '0xBBB', payload: { blockTimeMs: T0 + 9000, fundsBnb: 16, quoteToken: '0xQ' }, block_time: new Date(T0 + 9000).toISOString() },
    ];
    let q = 0;
    const supabase = {
      from(t) {
        assert.strictEqual(t, 'wss_events');
        const st = { eq: {}, in: null };
        const b = {};
        b.select = () => b;
        b.eq = (c, v) => { st.eq[c] = v; return b; };
        b.in = (c, arr) => { st.in = [c, arr]; return b; };
        b.then = (resolve) => {
          q++;
          const rows = gradRows.filter((r) => st.in[1].includes(r.token_address));
          resolve({ data: rows, error: null });
        };
        return b;
      },
    };
    const mkGradStub = (frozen, extra = {}) => ({
      _tokenMeta: new Map([['0xAAA', {}], ['0xBBB', {}]]),
      _platforms: ['fourmeme'],
      _startTimeFilter: T0,
      _endTimeFilter: T1,
      _graduationEvents: [],
      _experimentId: 'bt-grad',
      _tickCache: new BacktestTickCache({ logger, cacheDir: dir }),
      _tickCacheScopeKey: scopeKey,
      _frozenTickCache: frozen,
      logger,
      _getClient: () => supabase,
      _mapPool: BacktestEngine.prototype._mapPool,
      _loadGraduationEvents: BacktestEngine.prototype._loadGraduationEvents,
      ...extra,
    });
    const gNormal = mkGradStub(false);
    await gNormal._loadGraduationEvents(supabase);
    ok(gNormal._graduationEvents.length === 2 && gNormal._graduationEvents[0].token === '0xAAA'
      && gNormal._graduationEvents[0].fundsBnb === 15.2 && gNormal._graduationEvents[1].quoteToken === '0xQ', 'C1 正常模式装载 2 个 graduation 事件');
    const gFile = fs.readdirSync(path.join(dir, scopeKey)).find((f) => f.startsWith('graduation-'));
    ok(!!gFile, `C2 正常模式写入 graduation sidecar（${gFile}）`);
    const gFrozen = mkGradStub(true, { _getClient: () => { throw new Error('frozen 不应获取 DB 客户端'); } });
    await gFrozen._loadGraduationEvents();
    ok(JSON.stringify(gFrozen._graduationEvents) === JSON.stringify(gNormal._graduationEvents), 'C3 frozen 读取事件与正常模式逐位相同（含排序）');
    ok(logger.logs.info.some((m) => m.includes('graduation 事件装载: 2 个') && m.includes('frozen 快照')), 'C4 frozen 日志留痕');
    // 缺失 sidecar → throw
    const gMissing = mkGradStub(true, { _tickCacheScopeKey: buildWindowCacheScopeKey(T0, T1 + 2000), _getClient: () => { throw new Error('不应获取'); } });
    let threw = null;
    try { await gMissing._loadGraduationEvents(); } catch (e) { threw = e; }
    ok(threw && /缺少 graduation 事件快照/.test(threw.message), 'C5 frozen 缺 sidecar throw fail-loud');
    // token 集变化 → digest 不符 → throw
    const gDiff = mkGradStub(true, { _tokenMeta: new Map([['0xAAA', {}]]), _getClient: () => { throw new Error('不应获取'); } });
    threw = null;
    try { await gDiff._loadGraduationEvents(); } catch (e) { threw = e; }
    ok(threw && /缺少 graduation 事件快照/.test(threw.message), 'C6 token 集不同 → digest 不同文件缺失 fail-loud');
  }

  console.log('D. 引擎 _loadRawTickRows / _loadWssTicks frozen 透传');
  {
    const dir = mkTmpDir();
    const logger = mkLogger();
    const rows = [];
    for (let i = 1; i <= 30; i++) {
      rows.push(mkRow(i, i % 2 ? '0xAAA' : '0xBBB', i % 3 ? 'fourmeme' : 'flap', T0 + i * 1000));
    }
    const mkStub = (frozen) => {
      const tokenMeta = new Map();
      for (const r of rows) tokenMeta.set(r.token_address, {});
      const sb = {
        _tokenMeta: tokenMeta,
        _platforms: ['fourmeme', 'flap'],
        _startTimeFilter: T0,
        _endTimeFilter: T1,
        _ticks: [],
        metrics: { processedDataPoints: 0 },
        _sourceExperimentId: 'exp-src',
        _tickCacheScopeKey: null,
        _tokenAddressFilter: null,
        _frozenTickCache: frozen,
        _experiment: { config: { backtest: { sourceExperimentId: 'exp-src' } } },
        logger,
        _tickCache: new BacktestTickCache({ logger, cacheDir: dir }),
        _loadRawTickRows: BacktestEngine.prototype._loadRawTickRows,
        _loadWssTicks: BacktestEngine.prototype._loadWssTicks,
        _getClient: () => ({}),
      };
      return sb;
    };
    // 正常模式先预热（fake supabase 返回 rows；一次拉全）
    let normalFetch = 0;
    const warm = mkStub(false);
    warm._fetchPlatformTicksRows = async (sb, addresses, platform) => {
      normalFetch++;
      return rows.filter((r) => r.platform === platform).sort((a, b) => a.id - b.id);
    };
    warm._probeIncrementalTickId = async () => null;
    warm._anchorRowExists = async () => true;
    await warm._loadWssTicks();
    ok(warm._ticks.length === 30, `D1 正常模式装载 30 tick（${warm._ticks.length}）`);
    ok(warm.metrics.processedDataPoints === 0, 'D2 MISS 走 fetchRows 已计数 → processedDataPoints 不双计（0）');

    // frozen 模式：所有 DB/拉取方法 throw，确认零调用
    const frozen = mkStub(true);
    let calls = 0;
    frozen._fetchPlatformTicksRows = async () => { calls++; throw new Error('frozen 不应 fetch'); };
    frozen._probeIncrementalTickId = async () => { calls++; throw new Error('frozen 不应 probe'); };
    frozen._anchorRowExists = async () => { calls++; throw new Error('frozen 不应 anchor'); };
    frozen._fetchHeadTickId = async () => { calls++; throw new Error('frozen 不应 head'); };
    await frozen._loadWssTicks();
    ok(calls === 0, `D3 frozen 零 DB 拉取/探针调用（calls=${calls}）`);
    ok(frozen._ticks.length === 30 && JSON.stringify(frozen._ticks) === JSON.stringify(warm._ticks), 'D4 frozen _ticks 与正常模式逐位相同');
    ok(frozen.metrics.processedDataPoints === 30, `D5 frozen processedDataPoints 恰计一次（${frozen.metrics.processedDataPoints}）`);
    ok(logger.logs.info.some((m) => m.includes('source=frozen')), 'D6 装载日志留痕 source=frozen');
  }

  console.log('E. 无 legacy preBuy 买腿跳过 PreBuyCheckService.initialize 源码锁');
  {
    ok(/if \(this\._usesLegacyPreBuy\(\)\) \{\s*\n\s*await this\._preBuyCheckService\.initialize\('bsc'\);/.test(engineSrc),
      'E1 initialize 仅在 _usesLegacyPreBuy() 为真时调用');
    const initCalls = (engineSrc.match(/this\._preBuyCheckService\.initialize\(/g) || []).length;
    ok(initCalls === 1, `E2 _preBuyCheckService.initialize 调用点恰一处（${initCalls}）`);
    ok(engineSrc.includes('跳过 PreBuyCheckService 钱包/标签缓存初始化'), 'E3 跳过日志留痕');
    ok(engineSrc.includes('performAllChecks/_evaluateKnownFalseTerm 均不可达'), 'E4 跳过依据注释在位');
  }

  console.log(`\n全部通过：${passed} 断言`);
}

main().catch((e) => { console.error('FAIL:', e); process.exit(1); });
