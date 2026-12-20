#!/usr/bin/env node
'use strict';
/**
 * 金狗拦截明细扫描（182 只读）。
 *
 * 用途：对某个窗口的基线实验 + golden-dogs.json，把每只金狗（尤其 B 桶「有信号被门链拒」）
 * 的每条被拦信号展开为：pointType / legId / primaryGate / primaryArm / 全部 blockedGates
 * （arm、中文 label、因子实际值、category、是否 sole），并按拦截臂聚合「挡了多少金狗 vs
 * 普通代币、sole 票数、示例值」，为「能不能去掉 / 能不能豁免」评估提供量化底稿。
 *
 * 用法（在 182 工作树内，service key）：
 *   node plugins/strategy-loop/scripts/golden-block-scan.cjs \
 *     --golden <golden-dogs.json> --exp <基线实验id> --window-key w0 --out <out.json>
 *
 * 纯函数 normalizeBlockedSignal / aggregateArmBlocks 可在零 DB 零网络单测直接 require。
 */
const fs = require('fs');
const path = require('path');

const REPO_ROOT = process.env.RJ_ROOT || path.resolve(__dirname, '..', '..', '..');

function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function num(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }

/** strategy_signals 行 → 拦截明细（纯函数） */
function normalizeBlockedSignal(sig) {
  const m = (sig && sig.metadata) || {};
  const gl = isObj(m.gateLayer) ? m.gateLayer : null;
  const fc = isObj(m.factorCheck) ? m.factorCheck : null;
  const sg = isObj(m.signalGate) ? m.signalGate : {};
  const gates = Array.isArray(fc && fc.gates) ? fc.gates : [];
  const blockedGates = gates
    .filter((g) => g && g.blocked === true)
    .map((g) => ({
      arm: g.id || g.code || g.arm || '(unknown)',
      code: g.code || null,
      label: g.label || null,
      line: g.line || null,
      value: g.value ?? null,
      category: g.category || g.group || null,
      source: g.source || null,
      valueLine: g.valueLine || null,
    }));
  const pt = (m.pointType && m.pointType.type)
    || (gl && gl.pointType && gl.pointType.type)
    || null;
  const token = String(sig.token_address || '').toLowerCase();
  const pass = gl ? (gl.pass === true) : (blockedGates.length === 0 ? null : false);
  return {
    signalId: sig.id ?? null,
    token,
    tokenSymbol: sig.token_symbol || null,
    createdAt: sig.created_at || null,
    executed: sig.executed === true,
    pointType: pt,
    legId: sg.legId ?? null,
    triggerNo: sg.triggerNo ?? null,
    primaryGate: (gl && gl.primary && gl.primary.gate) || null,
    primaryCode: (gl && gl.primary && gl.primary.code) || null,
    primaryArm: (gl && gl.primary && gl.primary.code) ? String(gl.primary.code).replace(/^factor_gate_/, '') : null,
    pass,
    blockedCount: blockedGates.length,
    sole: blockedGates.length === 1,
    blockedGates,
  };
}

function median(arr) {
  const a = arr.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : +((a[m - 1] + a[m]) / 2).toFixed(2);
}

/**
 * 按拦截臂聚合（纯函数）。
 * @param {Array} normalizedSignals - normalizeBlockedSignal 产物
 * @param {Map<string,Object>|Object} goldenMap - token(lower) → {symbol,bucket,maxChangePct,...}
 * @param {Map<string,Object>|Object} profileMap - token(lower) → {category,max_change_percent}
 */
function aggregateArmBlocks(normalizedSignals, goldenMap, profileMap) {
  const gMap = goldenMap instanceof Map ? goldenMap : new Map(Object.entries(goldenMap || {}));
  const pMap = profileMap instanceof Map ? profileMap : new Map(Object.entries(profileMap || {}));
  const byArm = new Map();
  const tokenBlocks = new Map();
  let blockedSignals = 0;
  let executedSignals = 0;
  for (const s of normalizedSignals || []) {
    if (s.executed) executedSignals++;
    const isBlocked = s.pass === false || (s.blockedGates && s.blockedGates.length > 0);
    if (!isBlocked) continue;
    blockedSignals++;
    const golden = gMap.get(s.token) || null;
    for (const g of s.blockedGates || []) {
      if (!byArm.has(g.arm)) {
        byArm.set(g.arm, {
          arm: g.arm,
          label: g.label || null,
          category: g.category || null,
          line: g.line || null,
          totalBlockedSignals: 0,
          soleSignals: 0,
          blockedTokens: new Set(),
          goldenBlockedSignals: 0,
          goldenBlockedTokens: new Set(),
          goldenSoleTokens: new Set(),
          goldenPrimaryTokens: new Set(),
          nonGoldenBlockedTokens: new Set(),
          valuesSeen: new Map(),
          examples: [],
        });
      }
      const a = byArm.get(g.arm);
      a.totalBlockedSignals++;
      if (s.blockedGates.length === 1) a.soleSignals++;
      a.blockedTokens.add(s.token);
      if (golden) {
        a.goldenBlockedSignals++;
        a.goldenBlockedTokens.add(s.token);
        if (s.blockedGates.length === 1) a.goldenSoleTokens.add(s.token);
        if (s.primaryArm === g.arm) a.goldenPrimaryTokens.add(s.token);
        if (a.examples.length < 12) {
          a.examples.push({
            address: s.token,
            symbol: golden.symbol || s.tokenSymbol || null,
            bucket: golden.bucket || null,
            sub: golden.sub || null,
            maxChangePct: golden.maxChangePct ?? golden.max_change_percent ?? null,
            pointType: s.pointType,
            legId: s.legId,
            triggerNo: s.triggerNo,
            value: g.value ?? null,
            sole: s.blockedGates.length === 1,
            primary: s.primaryArm === g.arm,
          });
        }
      } else {
        a.nonGoldenBlockedTokens.add(s.token);
      }
      if (g.value != null) {
        const key = String(g.value);
        a.valuesSeen.set(key, (a.valuesSeen.get(key) || 0) + 1);
      }
    }
    // 逐金狗明细（含多臂共拦）
    if (golden) {
      if (!tokenBlocks.has(s.token)) {
        tokenBlocks.set(s.token, {
          address: s.token,
          symbol: golden.symbol || s.tokenSymbol || null,
          bucket: golden.bucket || null,
          sub: golden.sub || null,
          maxChangePct: golden.maxChangePct ?? golden.max_change_percent ?? null,
          primaryCode: golden.primary_code || null,
          signals: [],
        });
      }
      tokenBlocks.get(s.token).signals.push({
        signalId: s.signalId,
        createdAt: s.createdAt,
        pointType: s.pointType,
        legId: s.legId,
        triggerNo: s.triggerNo,
        primaryGate: s.primaryGate,
        primaryArm: s.primaryArm,
        primaryCode: s.primaryCode,
        blockedCount: s.blockedCount,
        sole: s.sole,
        blockedGates: s.blockedGates,
      });
    }
  }
  const arms = [];
  for (const a of byArm.values()) {
    const nonGoldenProfiles = [...a.nonGoldenBlockedTokens]
      .map((t) => pMap.get(t))
      .filter(Boolean);
    const nonGoldenMaxChanges = nonGoldenProfiles
      .map((p) => num(p.max_change_percent))
      .filter((x) => x !== null);
    const cats = {};
    for (const p of nonGoldenProfiles) {
      const c = p.category || 'unknown';
      cats[c] = (cats[c] || 0) + 1;
    }
    arms.push({
      arm: a.arm,
      label: a.label,
      category: a.category,
      line: a.line,
      totalBlockedSignals: a.totalBlockedSignals,
      soleSignals: a.soleSignals,
      blockedTokens: a.blockedTokens.size,
      goldenBlockedSignals: a.goldenBlockedSignals,
      goldenBlockedTokens: a.goldenBlockedTokens.size,
      goldenSoleTokens: a.goldenSoleTokens.size,
      goldenPrimaryTokens: a.goldenPrimaryTokens.size,
      goldenTokenSharePct: a.blockedTokens.size ? +((a.goldenBlockedTokens.size / a.blockedTokens.size) * 100).toFixed(2) : 0,
      nonGoldenBlockedTokens: a.nonGoldenBlockedTokens.size,
      nonGoldenProfileCoverage: nonGoldenProfiles.length,
      nonGoldenMaxChangeMedianPct: median(nonGoldenMaxChanges),
      nonGoldenMaxChangeMaxPct: nonGoldenMaxChanges.length ? +Math.max(...nonGoldenMaxChanges).toFixed(2) : null,
      nonGoldenCategoryCounts: cats,
      goldenExamples: a.examples,
      topValues: [...a.valuesSeen.entries()].sort((x, y) => y[1] - x[1]).slice(0, 10).map(([value, n]) => ({ value, n })),
      goldenTokens: [...a.goldenBlockedTokens].map((t) => {
        const gi = gMap.get(t) || {};
        return { address: t, symbol: gi.symbol || null, bucket: gi.bucket || null, sub: gi.sub || null, maxChangePct: gi.maxChangePct ?? gi.max_change_percent ?? null };
      }),
    });
  }
  arms.sort((x, y) => y.goldenBlockedTokens - x.goldenBlockedTokens
    || y.goldenSoleTokens - x.goldenSoleTokens
    || y.goldenBlockedSignals - x.goldenBlockedSignals
    || y.totalBlockedSignals - x.totalBlockedSignals);
  return {
    blockedSignals,
    executedSignals,
    arms,
    goldenTokenBlocks: [...tokenBlocks.values()],
  };
}

async function fetchAll(mk, label) {
  const out = [];
  let cur = null;
  for (;;) {
    let q = mk();
    if (cur != null) q = q.gt('id', cur);
    const { data, error } = await q.order('id', { ascending: true }).limit(1000);
    if (error) throw new Error(`${label || 'fetch'} 查询失败: ${error.message}`);
    if (!data || !data.length) break;
    out.push(...data);
    if (data.length < 1000) break;
    cur = data[data.length - 1].id;
  }
  return out;
}

function loadGoldenList(file) {
  const j = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
  const arr = Array.isArray(j) ? j : (j.goldenDogs || j.tokens || j.results || []);
  return arr;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--golden') out.golden = argv[++i];
    else if (a === '--exp') out.exp = argv[++i];
    else if (a === '--window-key') out.windowKey = argv[++i];
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`未知参数: ${a}`);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.golden || !args.exp) {
    console.log('用法：node golden-block-scan.cjs --golden <golden-dogs.json> --exp <expId> [--window-key w0] [--out out.json]');
    return;
  }
  require(require.resolve('dotenv', { paths: [REPO_ROOT] })).config({ path: path.join(REPO_ROOT, 'config/.env') });
  const { dbManager } = require(path.join(REPO_ROOT, 'src/services/dbManager.js'));
  const db = dbManager.getClient();
  const goldenArr = loadGoldenList(args.golden);
  const goldenMap = new Map();
  for (const g of goldenArr) {
    const addr = String(g.address || g.token_address || '').toLowerCase();
    if (!addr) continue;
    goldenMap.set(addr, {
      address: addr,
      symbol: g.symbol || null,
      bucket: g.bucket || null,
      sub: g.sub || null,
      maxChangePct: g.max_change_percent ?? g.maxChangePct ?? null,
      category: g.category || null,
      primaryCode: g.primary_code || null,
    });
  }
  const signals = await fetchAll(() => db.from('strategy_signals')
    .select('id,token_address,token_symbol,created_at,executed,metadata')
    .eq('experiment_id', args.exp).eq('signal_type', 'BUY'), 'strategy_signals');
  const normalized = signals.map(normalizeBlockedSignal);
  const blockedTokens = new Set();
  for (const s of normalized) {
    if ((s.pass === false || s.blockedGates.length > 0) && !goldenMap.has(s.token)) blockedTokens.add(s.token);
  }
  const profileMap = new Map();
  const allBlockedTokens = [...new Set(normalized
    .filter((s) => s.pass === false || s.blockedGates.length > 0)
    .map((s) => s.token))];
  const batches = [];
  for (let i = 0; i < allBlockedTokens.length; i += 100) batches.push(allBlockedTokens.slice(i, i + 100));
  for (const batch of batches) {
    if (!batch.length) continue;
    const q = await db.from('token_profiles').select('token_address,category,max_change_percent,peak_mcap_usd').in('token_address', batch);
    if (q.error) throw new Error(`token_profiles 查询失败: ${q.error.message}`);
    for (const p of q.data || []) profileMap.set(String(p.token_address).toLowerCase(), p);
  }
  const agg = aggregateArmBlocks(normalized, goldenMap, profileMap);
  const tokenDetails = goldenArr.map((g) => {
    const addr = String(g.address || g.token_address || '').toLowerCase();
    const found = agg.goldenTokenBlocks.find((t) => t.address === addr);
    return {
      address: addr,
      symbol: g.symbol || null,
      bucket: g.bucket || null,
      sub: g.sub || null,
      maxChangePct: g.max_change_percent ?? g.maxChangePct ?? null,
      category: g.category || null,
      primaryCode: g.primary_code || null,
      blockedSignals: found ? found.signals : [],
    };
  });
  const output = {
    generatedAt: new Date().toISOString(),
    windowKey: args.windowKey || null,
    expId: args.exp,
    goldenCount: goldenArr.length,
    signalCounts: {
      totalBuySignals: signals.length,
      executedSignals: agg.executedSignals,
      blockedSignals: agg.blockedSignals,
      blockedTokens: allBlockedTokens.length,
      goldenBlockedTokens: hybridCount(tokenDetails),
      nonGoldenBlockedTokens: blockedTokens.size,
    },
    arms: agg.arms,
    goldenTokens: tokenDetails,
    notes: [
      '只读扫描；arm 的精确条件表达式/阈值以 src/market-analysis/factor-pre-buy-check.js 与策略包 policy 为准。',
      'nonGoldenMaxChange 来自 token_profiles.max_change_percent（最高涨幅）；缺失=无画像行。',
      '「能不能去掉/豁免」须结合全信号池表现与五窗引擎 A/B，不能仅凭金狗个案放宽。',
    ],
  };
  const json = JSON.stringify(output, null, 2);
  if (args.out) {
    const abs = path.resolve(args.out);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, json + '\n');
    console.log(`GOLDEN_BLOCK_OK ${abs}`);
  } else {
    console.log(json);
  }
  console.log(`GOLDEN_BLOCK_SUMMARY window=${args.windowKey} goldens=${goldenArr.length} blockedSignals=${agg.blockedSignals} arms=${agg.arms.length} top=${agg.arms.slice(0, 5).map((a) => `${a.arm}(g${a.goldenBlockedTokens}/sole${a.goldenSoleTokens}/tot${a.totalBlockedSignals})`).join(' | ')}`);
}

function hybridCount(details) {
  return details.filter((t) => t.blockedSignals.length > 0).length;
}

module.exports = {
  normalizeBlockedSignal, aggregateArmBlocks, loadGoldenList, hybridCount,
};

if (require.main === module) {
  main().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
}
