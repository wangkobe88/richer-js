#!/usr/bin/env node
/**
 * 早期做市形态 × famous 入场 只读扫描（T318 立项前的初值标定；182 跑，读回测 ticks 缓存 + wss_events，零写库）。
 *
 * 取数口径与回测同路径：每票新建 FA → registerToken(token_create 元数据) → 链上真序喂 tick（尘 tick 门
 * <0.001B 不进因子）→ 按块评估（块内末 tick 的因子表 = 引擎 200ms 去抖 < 块间隔的评估单位）。
 * 严格事前 as-of：每个评估点只读「该 tick 及之前」的因子（static-analysis-must-use-pre-asof）；后续价格
 * 只用于算结局（从命中帧往后看），不参与任何判据。
 *
 * 每票产出（JSONL 一行）：
 *   frames: 前 EARLY_SEC 秒内每个块末评估点的快照数组（列见 FRAME_KEYS）
 *   px:     [相对出生秒, BNB 价] 可靠价序列（非尘非 outlier），到出生后 PX_SEC 秒为止——算结局用
 *   regular: 现行普通做市币判据（注册表 market_maker_regular_pit）在前 REG_SEC 秒内的首个命中帧
 * 预筛（只为控体量，不参与任何结论）：前 EARLY_SEC 秒内存在一帧 bundle2WalletBnbSharePct >= PRE_B2W ∧
 *   actTotalBnb >= PRE_ACT ∧ currentVsLaunchPct 非空且 <= PRE_CV 的票才留。
 *
 * 用法：node scripts/mm-early-study/scan-early-famous.cjs --scope <缓存目录名> --start <ISO> --end <ISO> --out <jsonl> [--limit N]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');
const ROOT = path.join(__dirname, '..', '..');
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
const { tokenMetaFromCreatePayload } = require(path.join(ROOT, 'src/trading-engine/core/token-create-meta.js'));
const { POINT_TYPES } = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));

const arg = (k) => { const i = process.argv.indexOf('--' + k); return i >= 0 ? process.argv[i + 1] : undefined; };
const SCOPE = arg('scope'); const START = arg('start'); const END = arg('end'); const OUT = arg('out');
const LIMIT = Number(arg('limit') || 0);
if (!SCOPE || !START || !END || !OUT) { console.error('用法见文件头'); process.exit(1); }

const CACHE_DIR = process.env.TICK_CACHE_DIR || path.join(ROOT, 'data', 'tick-cache', 'backtest');
const DUST_BNB = 0.001;
const EARLY_SEC = Number(arg('early-sec') || 60);     // 帧快照记录窗
const REG_SEC = Number(arg('reg-sec') || 180);        // 现行做市判据回放窗
const PX_SEC = Number(arg('px-sec') || 1800);         // 价格序列窗（结局观测）
const PRE_B2W = 39, PRE_ACT = 0.39, PRE_CV = 79;      // 预筛（控体量）
const FRAME_KEYS = ['age', 'curVs', 'act', 'tps', 'gap16', 'b2w', 'fbSup', 'lbc', 'tbc', 'span', 'famN', 'famBnb', 'maxBlk', 'a15',
  'price', 'mcap', 'athVs', 'trades', 'density', 'holders', 'famShare', 'lbb', 'ts', 'buy'];

const r3 = (v) => (v == null || !Number.isFinite(v)) ? null : Math.round(v * 1000) / 1000;
// BNB 价是 1e-9 量级——不能用小数位取整（会把价取成 0），按有效数字保留
const p6 = (v) => (v == null || !Number.isFinite(v)) ? null : Number(v.toPrecision(6));
const g = (f, k) => (f && typeof f.get === 'function' ? f.get(k) : f ? f[k] : undefined);

async function loadRosters() {
  const out = {};
  for (const name of ['loadCopyWalletRoster', 'loadFamousCopyWallets', 'loadNotoriousWallets', 'loadSmartMoneyWallets', 'loadMachineWallets', 'loadSybilClusters', 'loadCheatCrewWallets', 'loadGmgnProfiledWallets']) {
    try { const r = await FA[name](); out[name] = Array.isArray(r) ? r.length : (r && r.size != null ? r.size : 'ok'); }
    catch (e) { out[name] = 'FAIL: ' + e.message; }
  }
  return out;
}

/** 窗口 token_create 事件 → token 元数据（BacktestEngine._loadTokenMetadataFromEvents 同款：count + 无序 limit + 中点二分，禁 ORDER BY） */
async function loadTokenMeta(supabase, startMs, endMs) {
  const PAGE = 1000; const meta = new Map();
  for (const platform of ['fourmeme', 'flap']) {
    const collected = new Map();
    const loadWindow = async (s, e) => {
      const res = await supabase.from('wss_events').select('id, token_address, platform, payload, block_time', { count: 'exact' })
        .eq('kind', 'token_create').eq('platform', platform)
        .gte('block_time', new Date(s).toISOString()).lte('block_time', new Date(e).toISOString()).limit(PAGE);
      if (res.error) throw new Error(`wss_events 读取失败 ${platform} ${new Date(s).toISOString()}~${new Date(e).toISOString()}: ${res.error.message}`);
      if (res.count == null) throw new Error('wss_events count 形状异常');
      const data = res.data || [];
      if (res.count === 0) return;
      if (res.count <= PAGE) {
        if (data.length !== res.count) throw new Error(`对账失配 ${data.length} ≠ ${res.count}`);
        for (const row of data) {
          const prev = collected.get(row.token_address);
          if (!prev || new Date(row.block_time) < new Date(prev.block_time)) collected.set(row.token_address, row);
        }
        return;
      }
      if (e - s < 1000) throw new Error(`窗口二分到 ≤1s 仍 ${res.count} 行 > 页上限`);
      const mid = Math.floor((s + e) / 2);
      await loadWindow(s, mid); await loadWindow(mid + 1, e);
    };
    await loadWindow(startMs, endMs);
    for (const [address, row] of collected) meta.set(address.toLowerCase(), tokenMetaFromCreatePayload(row.platform, row.payload, row.block_time));
  }
  return meta;
}

function rowToTick(row) {
  return {
    token_address: row.token_address, trade_type: row.trade_type, trader_address: row.trader_address,
    sender_address: row.sender_address || null, price_bnb: Number(row.price_bnb),
    price_usd: row.price_usd != null ? Number(row.price_usd) : null, bnb_amount: Number(row.bnb_amount || 0),
    token_amount: Number(row.token_amount || 0), block_number: row.block_number != null ? Number(row.block_number) : null,
    timestamp: Date.parse(row.block_time), tx_hash: row.tx_hash, log_index: row.log_index != null ? Number(row.log_index) : null,
    price_outlier: row.price_outlier || false, platform: row.platform || null, quote_token: row.quote_token || null,
  };
}

/** 读一个 scope 的全部 tick（base gz + delta 明文），按 token 分组、链上真序 (block_number, log_index) 排序 */
async function loadTicks(scope) {
  const dir = path.join(CACHE_DIR, scope);
  const byToken = new Map();
  let rows = 0;
  const absorb = (line) => {
    if (!line) return;
    const row = JSON.parse(line);
    const k = String(row.token_address).toLowerCase();
    let arr = byToken.get(k); if (!arr) { arr = []; byToken.set(k, arr); }
    arr.push(row); rows++;
  };
  for (const platform of ['fourmeme', 'flap']) {
    const gz = path.join(dir, `${platform}.jsonl.gz`);
    if (fs.existsSync(gz)) {
      const rl = readline.createInterface({ input: fs.createReadStream(gz).pipe(zlib.createGunzip()), crlfDelay: Infinity });
      for await (const line of rl) absorb(line);
    }
    const delta = path.join(dir, `${platform}.delta.jsonl`);
    if (fs.existsSync(delta)) {
      const rl = readline.createInterface({ input: fs.createReadStream(delta), crlfDelay: Infinity });
      for await (const line of rl) absorb(line);
    }
  }
  // delta 可能与 base 重叠/重复：按 tx_hash:log_index 去重，再链上真序
  const seen = new Set();
  for (const [k, arr] of byToken) {
    const uniq = [];
    for (const r of arr) { const key = `${String(r.tx_hash).toLowerCase()}:${r.log_index}`; if (seen.has(key)) continue; seen.add(key); uniq.push(r); }
    uniq.sort((a, b) => (Number(a.block_number) - Number(b.block_number)) || (Number(a.log_index) - Number(b.log_index)));
    byToken.set(k, uniq);
  }
  return { byToken, rows };
}

(async () => {
  const t0 = Date.now();
  const rosters = await loadRosters();
  console.log('[rosters]', JSON.stringify(rosters));
  const startMs = Date.parse(START), endMs = Date.parse(END);
  const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
  const supabase = await dbManager.getClient();
  const meta = await loadTokenMeta(supabase, startMs, endMs);
  console.log(`[meta] token_create ${meta.size} 票 (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  const { byToken, rows } = await loadTicks(SCOPE);
  console.log(`[ticks] ${byToken.size} 票 ${rows} 行 (${((Date.now() - t0) / 1000).toFixed(1)}s)`);

  const ev = new ConditionEvaluator();
  const regularAst = ev.parseCondition(POINT_TYPES.find((t) => t.id === 'market_maker_regular_pit').condition);
  const evalOk = (ast, f) => { try { return ev.evaluate(ast, f) === true; } catch (e) { return false; } };

  const out = fs.createWriteStream(OUT);
  let nTok = 0, nKept = 0, nNoMeta = 0, nRegular = 0, nRegularKept = 0;
  const write = (obj) => new Promise((res) => { if (out.write(JSON.stringify(obj) + '\n')) res(); else out.once('drain', res); });
  for (const [addr, rowsArr] of byToken) {
    if (LIMIT && nTok >= LIMIT) break;
    nTok++;
    const m = meta.get(addr);
    if (!m) { nNoMeta++; continue; }
    const bornMs = Number.isFinite(m.createdAtSec) ? m.createdAtSec * 1000 : Date.parse(rowsArr[0].block_time);
    if (!Number.isFinite(bornMs)) { nNoMeta++; continue; }
    const cutoff = bornMs + REG_SEC * 1000;
    const pxT = [], pxP = [];
    let frames = null, regular = null, passPre = false;
    const fa = new FA({ fourmemeWs: { maxTrackedTokens: 100000 }, maintainClassifierTracks: false }, null);
    fa.registerToken(addr, {
      createdAtMs: bornMs, totalSupply: m.totalSupply || 0, symbol: m.symbol || '', creatorAddress: m.creator || null,
      platform: m.platform || rowsArr[0].platform || null, graduationThresholdBnb: m.graduationThresholdBnb ?? null,
      createTxHash: m.createTxHash || null, launchPriceBnb: m.launchPriceBnb ?? null,
    });
    const n = rowsArr.length;
    for (let i = 0; i < n; i++) {
      const row = rowsArr[i];
      const ts = Date.parse(row.block_time);
      if (!Number.isFinite(ts) || ts < bornMs - 2000) continue;
      const bnb = Number(row.bnb_amount || 0);
      const reliable = !row.price_outlier && bnb >= DUST_BNB && Number(row.price_bnb) > 0;
      if (ts <= bornMs + PX_SEC * 1000 && reliable && pxP.length < 8000) { pxT.push(ts); pxP.push(Number(row.price_bnb)); }
      if (ts > cutoff) break;
      if (!(bnb < DUST_BNB)) fa.processTick(rowToTick(row), { emitFactors: false });
      const isBlkEnd = i === n - 1 || Number(rowsArr[i + 1].block_number) !== Number(row.block_number) || Date.parse(rowsArr[i + 1].block_time) > cutoff;
      if (!isBlkEnd) continue;
      const f = fa.buildFactorMap(addr, ts);
      if (!f) continue;
      const age = (ts - bornMs) / 1000;
      if (regular === null && evalOk(regularAst, f)) { regular = { age: r3(age), cv: r3(g(f, 'currentVsLaunchPct')), price: g(f, 'currentPriceBnb'), blk: i }; nRegular++; }
      if (age <= EARLY_SEC) {
        const b2w = g(f, 'bundle2WalletBnbSharePct'), act = g(f, 'actTotalBnb'), cv = g(f, 'currentVsLaunchPct');
        if (b2w != null && b2w >= PRE_B2W && act != null && act >= PRE_ACT && cv != null && cv <= PRE_CV) passPre = true;
        if (frames === null) frames = [];
        frames.push([r3(age), r3(cv), r3(act), r3(g(f, 'tradesPerSecSinceLaunch')), r3(g(f, 'blockGapLe1Pct16')), r3(b2w),
          r3(g(f, 'firstBlockBuySupplyPct')), r3(g(f, 'launchBundleClusterSharePct')), g(f, 'tradedBlkCount'), g(f, 'minMaxBlockSpan'),
          g(f, 'famousLifetimeBuyN'), r3(g(f, 'famousLifetimeBuyBnb')), r3(g(f, 'maxBlockBuyBnb')), r3(g(f, 'anchor15sMaxBuyBnb')),
          p6(g(f, 'currentPriceBnb')), r3(g(f, 'marketCap')), r3(g(f, 'athVsLaunchPct')), g(f, 'sinceLaunchTrades'), g(f, 'bundleBlockDensityPct'),
          g(f, 'holdersExDust'), r3(g(f, 'famousBuySharePct')), r3(g(f, 'launchBigBuySharePct')), ts, row.trade_type === 'buy' ? 1 : 0]);
      }
    }
    fa._states.delete(addr);
    if (passPre) {
      nKept++; if (regular) nRegularKept++;
      await write({ a: addr, s: m.symbol, p: m.platform, b: bornMs, frames, px: [pxT.map((t) => Math.round((t - bornMs) / 10) / 100), pxP.map((v) => Number(v.toPrecision(6)))], regular });
    }
    if (nTok % 2000 === 0) console.log(`  … ${nTok} 票 processed, kept ${nKept} (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  }
  await new Promise((res) => out.end(res));
  fs.writeFileSync(OUT + '.summary.json', JSON.stringify({ scope: SCOPE, start: START, end: END, tokens: nTok, noMeta: nNoMeta, kept: nKept, regularFirstHit: nRegular, regularFirstHitAmongKept: nRegularKept, rows, frameKeys: FRAME_KEYS, earlySec: EARLY_SEC, regSec: REG_SEC, pxSec: PX_SEC, pre: { b2w: PRE_B2W, act: PRE_ACT, cv: PRE_CV }, seconds: Math.round((Date.now() - t0) / 1000), rosters }, null, 1));
  console.log(`[done] tokens=${nTok} noMeta=${nNoMeta} kept=${nKept} regularFirstHit=${nRegular} (${nRegularKept} in kept) rows=${rows} → ${OUT} (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  process.exit(0);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
