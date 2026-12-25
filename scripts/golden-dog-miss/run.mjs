#!/usr/bin/env node
// ============================================================================
// 金狗漏买定位工具（2026-12-06）：
//   输入一个实验 ID 或一个时间段，圈出该范围内「最高涨幅」最大的金狗（剔作弊/流水盘），
//   逐只定位「哪个策略本应买它、为什么没买」——产出「该买没买」的正样本候选，
//   喂给 docs/金狗Case集合台账.md 的 JG 立法流程（发现系统性误拦 / 漏买）。
//
//   分两阶段（先轻后重）：
//     Phase 1 圈金狗：experiment_tokens（--exp）或 wss_events token_create 窗口（--window）
//       → token_profiles.max_change_percent/category（与代币页 /experiment/:id/tokens
//       「最高涨幅」「分类」列完全同源同值）→ 过滤 gain≥--min-gain 且分类∉--exclude-cat。
//     Phase 2 逐只归因（--exp 时）：
//       轻 = strategy_signals.metadata.gateLayer.primary / factorCheck.gates[] 三元组 → 分桶
//           A 已买入 / B 有信号被门链拒 / C 过门未成交 / D 零信号（D1 出生太晚 /
//           D2 prefilter 未达年龄 / D3_OR_D4 需重放）。
//       重（--deep）= scripts/buy-point/mine-ladder.mjs mineLadderPoints 零 DB 零网络
//           重放 FA，找「理论该买时刻 + 哪条腿/点位类型」→ D3（无腿命中）/ D4（理论命中未触发）。
//
//   只读分析，不写库。重查询须在 182 远程跑（本地 VPN 直连 Supabase 必超时）。
//   退出码：0 完成 / 1 致命错误或参数错 / 2 部分票失败（重放阶段）。
//
//   用法：
//     node scripts/golden-dog-miss/run.mjs --exp <expId> [--min-gain 500] [--exclude-cat wash,high_mcap_wash,pump_dump] [--deep] [--only <addr>] [--list] [--dry]
//     node scripts/golden-dog-miss/run.mjs --window <startIso> <endIso> [--pack trading-standard-v1] [--min-gain 500] [--deep] [--only <addr>] [--list] [--dry]
// ============================================================================
import { createRequire } from 'module';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const require_ = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

import {
  DEFAULT_MIN_GAIN,
  DEFAULT_EXCLUDE_CATEGORIES,
  FAST_GRADUATION_BELOW_BLOCKS,
  isFastGraduation,
  selectGoldenDogs,
  computeLegsAgeUnion,
  classifyMissBySignals,
  classifyZeroSignalSubBucket,
  normalizeSignal,
  legsForReplay,
  pickEarliestShouldBuy,
  toCsv,
  fmtGateRow,
} from './lib.mjs';
// mine-ladder 是 ESM（export），须静态 import，不能 createRequire（require 只吃 CJS）
import { mineLadderPoints } from '../buy-point/mine-ladder.mjs';

// 默认转调 Rust（richer-cli golden-dog-miss）；--engine=js / RICHER_TOOL_ENGINE=js 走原 JS 实现。
const { runToolDispatch } = require_('../lib/richer-tool-dispatch.cjs');
const _dispatch = runToolDispatch({
  name: 'golden-dog-miss',
  wt: path.resolve(__dirname, '..', '..'),
  argv: process.argv.slice(2),
  rustArgs: (args) => ['golden-dog-miss', ...args],
});
if (_dispatch.handled) process.exit(_dispatch.exitCode);

// dotenv 显式绝对路径加载（dbManager 内部 ./config/.env 依赖 CWD，这里兜底对齐 sibling 工具）
require_('dotenv').config({ path: path.join(__dirname, '../../config/.env') });

const { dbManager } = require_('../../src/services/dbManager.js');
const { tokenMetaFromCreatePayload } = require_('../../src/trading-engine/core/token-create-meta.js');
const PTR = require_('../../src/market-analysis/point-type-router.js');

// ── 参数 ──
const args = process.argv.slice(2);
const argVal = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const has = (k) => args.includes(k);

const EXP = argVal('--exp');
const WIN_START = argVal('--window');
const WIN_END = WIN_START ? args[args.indexOf('--window') + 2] : null;
const PACK = argVal('--pack') || 'trading-standard-v1';
const MIN_GAIN = Number(argVal('--min-gain') || DEFAULT_MIN_GAIN);
const EXCLUDE = (argVal('--exclude-cat') || DEFAULT_EXCLUDE_CATEGORIES.join(',')).split(',').map((s) => s.trim()).filter(Boolean);
const ONLY = (argVal('--only') || '').toLowerCase() || null;
const LIST = has('--list');
const DEEP = has('--deep');
const DRY = has('--dry');

function usage() {
  console.error('用法见文件头注释。示例：');
  console.error('  node scripts/golden-dog-miss/run.mjs --exp <expId> [--min-gain 500] [--deep] [--list] [--dry]');
  console.error('  node scripts/golden-dog-miss/run.mjs --window <startIso> <endIso> [--pack trading-standard-v1] [--deep]');
  process.exit(1);
}
if (!EXP && !WIN_START) usage();
if (WIN_START && !WIN_END) usage();
if (EXP && WIN_START) { console.error('--exp 与 --window 互斥'); usage(); }

// ── 分页拉取（.range 循环；Supabase 单查缺省 1000 行上限） ──
async function paginate(buildQuery, pageSize = 1000, cap = 100000, label = '') {
  const out = [];
  let offset = 0;
  for (;;) {
    const { data, error } = await buildQuery().range(offset, offset + pageSize - 1);
    if (error) throw new Error(`${label} 分页失败: ${error.message}`);
    const rows = data || [];
    out.push(...rows);
    if (rows.length < pageSize) break;
    offset += pageSize;
    if (offset >= cap) { console.error(`⚠ ${label} 已达分页上限 ${cap}，可能截断`); break; }
  }
  return out;
}

// ── 代币宇宙 ──
async function universeExp(db) {
  // 回测实验的代币页走源实验（与 ExperimentDataService._getTargetExperimentIdForTokens 同口径）
  const { data: expRows, error: e1 } = await db.from('experiments')
    .select('config,status,stopped_at,experiment_name').eq('id', EXP).limit(1);
  if (e1) throw new Error(e1.message);
  if (!expRows || !expRows.length) throw new Error('实验不存在: ' + EXP);
  const exp = expRows[0];
  const cfg = exp.config || {};
  const tokensExpId = cfg.backtest && cfg.backtest.sourceExperimentId ? cfg.backtest.sourceExperimentId : EXP;
  const rows = await paginate(() => db.from('experiment_tokens')
    .select('token_address, token_symbol, platform, status, discovered_at')
    .eq('experiment_id', tokensExpId), 1000, 100000, 'experiment_tokens');
  return { exp, tokensExpId, tokens: rows };
}

async function universeWindow(db) {
  // token_create 时间窗 → 去重 token 地址（chain-order 无关，仅圈宇宙）
  const rows = await paginate(() => db.from('wss_events')
    .select('token_address, block_time, platform')
    .eq('kind', 'token_create')
    .gte('block_time', WIN_START)
    .lte('block_time', WIN_END), 1000, 500000, 'wss_events token_create');
  const seen = new Map();
  for (const r of rows) {
    if (!seen.has(r.token_address)) seen.set(r.token_address, r);
  }
  return { tokens: [...seen.values()].map((r) => ({ token_address: r.token_address, platform: r.platform, status: null })) };
}

// ── token_profiles（涨幅/分类，与代币页同源） ──
async function fetchProfiles(db, addresses) {
  const map = new Map();
  const BATCH = 200;
  for (let i = 0; i < addresses.length; i += BATCH) {
    const batch = addresses.slice(i, i + BATCH);
    const { data, error } = await db.from('token_profiles')
      .select('token_address, category, peak_mcap_usd, max_change_percent, final_change_percent, classifier_version')
      .in('token_address', batch);
    if (error) throw new Error(error.message);
    for (const r of data || []) map.set(r.token_address, r);
  }
  return map;
}

// ── 买腿（策略包） ──
async function resolveBuyLegs(db, packKey) {
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const base = db.from('strategy_library').select('id,name,version,definition').limit(1);
  const { data, error } = UUID_RE.test(packKey) ? await base.eq('id', packKey) : await base.eq('name', packKey);
  if (error) throw new Error(error.message);
  if (!data || !data.length) throw new Error('策略包不存在: ' + packKey);
  const def = data[0].definition || {};
  if (!Array.isArray(def.buyLegs) || !def.buyLegs.length) throw new Error(`策略包 ${packKey} 无买腿`);
  return { pack: data[0], buyLegs: def.buyLegs };
}

// ── 信号（exp 模式，轻归因） ──
async function fetchSignalsByToken(db, expId) {
  const rows = await paginate(() => db.from('strategy_signals')
    .select('token_address, metadata, reason, executed, created_at')
    .eq('experiment_id', expId).eq('signal_type', 'BUY')
    .order('created_at', { ascending: true }), 1000, 200000, 'strategy_signals');
  const byToken = new Map();
  for (const r of rows) {
    const a = r.token_address.toLowerCase();
    if (!byToken.has(a)) byToken.set(a, []);
    byToken.get(a).push(r);
  }
  return { byToken, lastSignalAt: rows.length ? rows[rows.length - 1].created_at : null };
}

// ── token_create 事件（出生锚 + 深挖 meta） ──
async function fetchTokenCreates(db, addresses) {
  const map = new Map();
  const BATCH = 200;
  for (let i = 0; i < addresses.length; i += BATCH) {
    const batch = addresses.slice(i, i + BATCH);
    const { data, error } = await db.from('wss_events')
      .select('token_address, platform, payload, block_time')
      .eq('kind', 'token_create').in('token_address', batch)
      .order('block_time', { ascending: true });
    if (error) throw new Error(error.message);
    for (const r of data || []) {
      if (!map.has(r.token_address)) map.set(r.token_address, r); // 最早行
    }
  }
  return map;
}

// ── 毕业事件（金狗定义排除「快出内盘」用；token_create 块 → graduation 块跨度）──
async function fetchGraduations(db, addresses) {
  const map = new Map();
  const BATCH = 200;
  for (let i = 0; i < addresses.length; i += BATCH) {
    const batch = addresses.slice(i, i + BATCH);
    const { data, error } = await db.from('wss_events')
      .select('token_address, block_time, payload')
      .eq('kind', 'graduation').in('token_address', batch)
      .order('block_time', { ascending: true });
    if (error) throw new Error(error.message);
    for (const r of data || []) {
      if (!map.has(r.token_address)) map.set(r.token_address, r); // 最早毕业行
    }
  }
  return map;
}

// ── 深挖：单 token 重放 ──
const TICK_COLS = 'token_address, trade_type, trader_address, sender_address, price_bnb, bnb_amount, token_amount, block_number, block_time, tx_hash, log_index, price_outlier, platform';
async function deepReplayToken(db, addr, createRow, legs) {
  const ticks = await paginate(() => db.from('wss_price_ticks')
    .select(TICK_COLS).eq('token_address', addr), 1000, 50000, `ticks ${addr.slice(0, 10)}`);
  // 链上真序（块号, log_index）内存排序——不依赖 DB order（缺 (token,block,log) 索引）
  ticks.sort((a, b) => (a.block_number - b.block_number) || (a.log_index - b.log_index));
  const metaRaw = createRow
    ? tokenMetaFromCreatePayload(createRow.platform, createRow.payload || {}, createRow.block_time)
    : {};
  const meta = {
    address: addr,
    createdAt: createRow ? createRow.block_time : null,
    totalSupply: metaRaw.totalSupply || 0,
    symbol: metaRaw.symbol || '',
    creatorAddress: metaRaw.creator || null,
    platform: metaRaw.platform || createRow?.platform || null,
  };
  const hits = mineLadderPoints({ rowsAsc: ticks, meta, legs });
  return { tickCount: ticks.length, hits };
}

// ── CSV 列 ──
const CSV_COLUMNS = [
  { key: 'address', label: '地址' },
  { key: 'symbol', label: '代号' },
  { key: 'max_change_percent', label: '最高涨幅%' },
  { key: 'final_change_percent', label: '最终涨幅%' },
  { key: 'category', label: '分类' },
  { key: 'peak_mcap_usd', label: '峰值市值USD' },
  { key: 'bucket', label: '漏买分桶' },
  { key: 'primary_code', label: '主拒门' },
  { key: 'signal_count', label: '信号数' },
  { key: 'should_buy_leg', label: '该买腿' },
  { key: 'should_buy_type', label: '该买类型' },
  { key: 'should_buy_ts', label: '该买时刻' },
];

// ── 主流程 ──
async function main() {
  const db = dbManager.getClient();
  const mode = EXP ? 'exp' : 'window';
  const packKey = EXP
    ? (await resolvePackKeyForExp(db, EXP) || PACK)
    : PACK;

  // 1) 宇宙
  const uni = EXP ? await universeExp(db) : await universeWindow(db);
  let tokens = uni.tokens;
  if (ONLY) tokens = tokens.filter((t) => t.token_address.toLowerCase() === ONLY);
  const addresses = [...new Set(tokens.map((t) => t.token_address.toLowerCase()))];
  console.log(`== 宇宙 == ${mode}${EXP ? ` 实验 ${EXP.slice(0, 8)}` : ` 窗口 ${WIN_START} → ${WIN_END}`}；token 数=${tokens.length}（去重 ${addresses.length}）`);

  // 2) 涨幅/分类
  const profileMap = await fetchProfiles(db, addresses);
  const tokenByAddr = new Map();
  for (const t of tokens) tokenByAddr.set(t.token_address.toLowerCase(), t);
  const profiles = addresses.map((a) => {
    const p = profileMap.get(a) || {};
    const t = tokenByAddr.get(a) || {};
    return {
      address: a,
      symbol: t.token_symbol || (p.symbol || ''),
      status: t.status ?? null,
      platform: t.platform ?? p.platform ?? null,
      category: p.category ?? null,
      max_change_percent: p.max_change_percent ?? null,
      final_change_percent: p.final_change_percent ?? null,
      peak_mcap_usd: p.peak_mcap_usd ?? null,
    };
  });

  // 3) 圈金狗（涨幅≥阈值 + 分类必在场且非 wash/high_mcap_wash/pump_dump + 非快出内盘）
  const candidateGolden = selectGoldenDogs(profiles, { minGain: MIN_GAIN, excludeCategories: EXCLUDE });
  const createMap = await fetchTokenCreates(db, candidateGolden.map((g) => g.address));
  const gradMap = await fetchGraduations(db, candidateGolden.map((g) => g.address));
  const goldenDogs = [];
  const fastGraduationExcluded = [];
  for (const g of candidateGolden) {
    const create = createMap.get(g.address);
    const grad = gradMap.get(g.address);
    const createBlock = create && create.payload ? create.payload.blockNumber : null;
    const graduationBlock = grad && grad.payload ? grad.payload.blockNumber : null;
    const span = (Number.isFinite(Number(createBlock)) && Number.isFinite(Number(graduationBlock)))
      ? Number(graduationBlock) - Number(createBlock) : null;
    if (isFastGraduation({ createBlock, graduationBlock, belowBlocks: FAST_GRADUATION_BELOW_BLOCKS })) {
      fastGraduationExcluded.push({ ...g, graduationBlock, createBlock, blocksToGraduation: span, excludeReason: 'fast_graduation' });
      continue;
    }
    goldenDogs.push(g);
  }
  console.log(`== 金狗 == 涨幅 ≥ ${MIN_GAIN}% 且 分类在场 ∉ {${EXCLUDE.join(',')}} 且 非快出内盘(<${FAST_GRADUATION_BELOW_BLOCKS}块)：${goldenDogs.length} 只（快出内盘剔除 ${fastGraduationExcluded.length} 只）`);
  for (const g of goldenDogs) {
    console.log(`   ${g.address}  ${String(g.symbol).padEnd(10)} ${g.max_change_percent}%  ${g.category ?? '-'}${g.status ? ' [' + g.status + ']' : ''}`);
  }
  for (const g of fastGraduationExcluded) {
    console.log(`   [剔除·快出内盘 ${g.blocksToGraduation}块] ${g.address}  ${String(g.symbol).padEnd(10)} ${g.max_change_percent}%  ${g.category}`);
  }

  if (LIST) {
    if (!DRY) {
      const ts0 = new Date().toISOString().replace(/[:.]/g, '-');
      const out0 = path.join(__dirname, 'data', ts0);
      fs.mkdirSync(out0, { recursive: true });
      fs.writeFileSync(path.join(out0, 'excluded-fast-graduation.json'), JSON.stringify(fastGraduationExcluded, null, 2));
      console.log(`\n== 快出内盘排除清单 == ${out0}/excluded-fast-graduation.json`);
    }
    console.log('\n[--list] 仅圈金狗，不做归因'); return;
  }
  if (mode === 'window' && !DEEP) { console.log('\n[window 模式无实验信号可归因] 仅圈金狗；加 --deep 用 --pack 重放「该买哪条腿」'); return; }

  // 4) 买腿 age 并集
  const { pack, buyLegs: packBuyLegs } = await resolveBuyLegs(db, packKey);
  // exp 模式按实验有效激活点位类型过滤重放买腿（未激活类型专属腿不参与 D3/D4 重放，避免误报 D4）
  let buyLegs = packBuyLegs;
  let expActiveTypeIds = null;
  if (mode === 'exp') {
    const cfgPointTypes = (uni.exp && uni.exp.config && uni.exp.config.pointTypes) || null;
    const activeTable = PTR.effectivePointTypeActive(PTR.resolvePointTypeOverride(cfgPointTypes));
    expActiveTypeIds = PTR.POINT_TYPES.map((t) => t.id).filter((id) => activeTable[id] === true);
    buyLegs = packBuyLegs.filter((l) => !l.pointType || activeTable[l.pointType] === true);
  }
  const ageUnion = computeLegsAgeUnion(buyLegs);
  const minEvaluableAgeMs = ageUnion ? (Number.isFinite(ageUnion.minAgeMinutes) ? ageUnion.minAgeMinutes * 60000 : 0) : 0;
  console.log(`== 策略包 == ${pack.name} v${pack.version}（买 ${buyLegs.length}/${packBuyLegs.length} 腿${mode === 'exp' ? '，已按实验有效激活类型过滤' : ''}）| age 并集=${ageUnion ? `[${ageUnion.minAgeMinutes}m, ${ageUnion.maxAgeMinutes}m]` : '无界'}${mode === 'exp' ? ` | 激活类型=${expActiveTypeIds.join(',')}` : ''}`);

  // 5) 信号（exp 模式）
  let signalsByToken = new Map();
  let horizonMs = null;
  if (mode === 'exp') {
    const { byToken, lastSignalAt } = await fetchSignalsByToken(db, EXP);
    signalsByToken = byToken;
    const stopMs = uni.exp.stopped_at ? Date.parse(uni.exp.stopped_at) : null;
    horizonMs = (lastSignalAt ? Date.parse(lastSignalAt) : null) || stopMs || Date.now();
  }

  // 6) token_create 出生锚（已在第 3 步加载：含快出内盘判定）

  // 7) 逐只归因
  const report = [];
  let partialFail = 0;
  const replayLegs = DEEP ? legsForReplay(buyLegs) : null; // 只算一次
  for (const g of goldenDogs) {
    const addr = g.address;
    const create = createMap.get(addr);
    const createdAtMs = create ? Date.parse(create.block_time) : null;
    if (!g.symbol && create && create.payload && create.payload.symbol) g.symbol = create.payload.symbol; // 窗口模式补 symbol

    const entry = {
      ...g,
      bucket: null,
      label: null,
      primary_code: null,
      signal_count: 0,
      should_buy_leg: null,
      should_buy_type: null,
      should_buy_ts: null,
      signals: [],
    };

    if (mode === 'exp') {
      const rawSignals = signalsByToken.get(addr) || [];
      const sigs = rawSignals.map(normalizeSignal);
      entry.signal_count = sigs.length;
      entry.signals = sigs;
      const bought = ['bought', 'exited', 'sold'].includes(g.status); // 三态均=已买入过（sold=已清仓）
      const cls = classifyMissBySignals({ bought, signals: sigs });
      entry.bucket = cls.bucket;
      entry.label = cls.label;
      entry.primary_code = cls.primaryCode || null;

      if (cls.bucket === 'D') {
        const observedAgeMs = (createdAtMs && horizonMs) ? Math.max(0, horizonMs - createdAtMs) : 0;
        const bornTooLate = createdAtMs != null && horizonMs != null && createdAtMs > horizonMs;
        const sub = classifyZeroSignalSubBucket({ bornTooLate, minEvaluableAgeMs, observedAgeMs });
        entry.sub = sub.sub;
        entry.label = cls.label + ' → ' + sub.label;
      }
    } else {
      // window 模式：无信号 trace，直接深挖
      entry.bucket = 'D';
    }

    // 深挖：仅对「需重放判定」的 D 桶（D3_OR_D4）或 window 模式（无信号 trace）——
    // D1（出生太晚）/D2（未达年龄）是独立结论，重放不覆盖（否则会把「生太晚」误标成 D3/D4）
    const needsReplay = mode === 'window' || (entry.bucket === 'D' && entry.sub === 'D3_OR_D4');
    if (DEEP && needsReplay) {
      try {
        const { tickCount, hits } = await deepReplayToken(db, addr, create, replayLegs.legs);
        entry.tickCount = tickCount;
        entry.replayHits = hits.map((h) => ({ legId: h.legId, priority: h.priority, tsIso: h.tsIso, priceBnb: h.priceBnb }));
        const sb = pickEarliestShouldBuy(hits, replayLegs.byId);
        if (sb) {
          entry.should_buy_leg = `P${sb.priority}`;
          entry.should_buy_type = sb.pointType || null;
          entry.should_buy_ts = sb.tsIso;
          entry.sub = 'D4';
          entry.label = `零信号但理论命中：${sb.legId}${sb.pointType ? `（${sb.pointType}）` : ''} @ ${sb.tsIso}`;
        } else {
          entry.sub = 'D3';
          entry.label = '零信号且无腿 condition 命中（重放零命中）';
        }
      } catch (e) {
        partialFail++;
        entry.replayError = e.message;
        console.error(`⚠ 深挖失败 ${addr.slice(0, 10)}: ${e.message}`);
      }
    }

    report.push(entry);
  }

  // 8) 输出
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = path.join(__dirname, 'data', ts);
  if (DRY) {
    console.log('\n[dry-run] 未写文件；输出目录 =', outDir);
    printSummary(report);
    return partialFail ? 2 : 0;
  }
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'excluded-fast-graduation.json'), JSON.stringify(fastGraduationExcluded, null, 2));
  fs.writeFileSync(path.join(outDir, 'golden-dogs.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(outDir, 'golden-dogs.csv'), toCsv(report, CSV_COLUMNS));
  fs.writeFileSync(path.join(outDir, 'report.md'), buildReportMarkdown(report, { mode, EXP, WIN_START, WIN_END, pack, MIN_GAIN, EXCLUDE, FAST_GRADUATION_BELOW_BLOCKS, fastGraduationExcluded }));
  console.log(`\n== 输出 == ${outDir}/`);
  console.log('   golden-dogs.json / golden-dogs.csv / report.md');
  printSummary(report);
  return partialFail ? 2 : 0;
}

async function resolvePackKeyForExp(db, expId) {
  const { data, error } = await db.from('experiments').select('config').eq('id', expId).limit(1);
  if (error || !data || !data.length) return null;
  const cfg = data[0].config || {};
  return cfg.strategyId || null;
}

function printSummary(report) {
  const count = new Map();
  for (const r of report) {
    const k = r.sub ? `${r.bucket}·${r.sub}` : r.bucket;
    count.set(k, (count.get(k) || 0) + 1);
  }
  console.log('\n== 分桶汇总 ==');
  for (const [k, n] of [...count.entries()].sort()) console.log(`   ${k}: ${n}`);
  const d4 = report.filter((r) => r.sub === 'D4');
  if (d4.length) console.log(`\n== 理论命中但未买（D4，重点 review） == ${d4.length} 只`);
  for (const r of d4) {
    console.log(`   ${r.address} ${String(r.symbol).padEnd(10)} ${r.max_change_percent}% → ${r.should_buy_leg} ${r.should_buy_type ?? ''} @ ${r.should_buy_ts}`);
  }
}

function buildReportMarkdown(report, ctx) {
  const L = [];
  L.push('# 金狗漏买定位报告');
  L.push('');
  L.push(`- 模式：${ctx.mode}${ctx.EXP ? ` 实验 \`${ctx.EXP}\`` : ` 窗口 \`${ctx.WIN_START}\` → \`${ctx.WIN_END}\``}`);
  L.push(`- 策略包：${ctx.pack.name} v${ctx.pack.version}`);
  L.push(`- 圈金狗：最高涨幅 ≥ ${ctx.MIN_GAIN}% 且 分类在场 ∉ {${ctx.EXCLUDE.join(', ')}} 且 非快出内盘（token_create块→graduation块跨度 < ${ctx.FAST_GRADUATION_BELOW_BLOCKS ?? FAST_GRADUATION_BELOW_BLOCKS} 块）`);
  if (ctx.fastGraduationExcluded && ctx.fastGraduationExcluded.length) L.push(`- 快出内盘剔除：${ctx.fastGraduationExcluded.map((g) => `${g.address}(${g.blocksToGraduation}块, ${g.max_change_percent}%)`).join('、')}`);
  L.push(`- 生成：${new Date().toISOString()}`);
  L.push('');
  for (const r of report) {
    L.push(`## ${r.symbol || r.address.slice(0, 10)} \`${r.address}\``);
    L.push('');
    L.push(`- 最高涨幅 ${r.max_change_percent}% / 最终 ${r.final_change_percent ?? '-'}% / 分类 ${r.category ?? '-'} / 峰值市值 $${r.peak_mcap_usd ?? '-'}`);
    L.push(`- 分桶：**${r.bucket}** ${r.label || ''}`);
    if (r.primary_code) L.push(`- 主拒门：\`${r.primary_code}\``);
    if (r.should_buy_leg) L.push(`- 该买腿：${r.should_buy_leg}${r.should_buy_type ? `（${r.should_buy_type}）` : ''} @ ${r.should_buy_ts}`);
    const blockedSig = (r.signals || []).find((s) => s.pass === false || s.blockedCount > 0);
    if (blockedSig && blockedSig.gates) {
      L.push(`- 门行三元组（首个被拦信号）：`);
      for (const g of blockedSig.gates) {
        if (g.hit === true || g.blocked === true) L.push(`  - ${fmtGateRow(g)}`);
      }
    }
    if (r.replayError) L.push(`- 深挖失败：${r.replayError}`);
    L.push('');
  }
  return L.join('\n');
}

main().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
