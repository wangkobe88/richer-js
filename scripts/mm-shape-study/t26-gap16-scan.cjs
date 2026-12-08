#!/usr/bin/env node
// t26：研究 blockGapLe1Pct16 >= 85 放松阈值（85/80/75/70/65/60/50/0）的效应（本地零 DB）
// 1) A2 瓶颈归因（谁把买点卡晚了）；2) 金狗集合 68（29 做市标签）；3) 全局两窗（原集提前 vs 新增集质量）
// 4) 对比 20 张最亏票的提前幅度；5) 「其它 9 条首次成立帧」上 gap16 / gap<=2 / gap<=3 分布（金狗 vs 非金狗）
const fs = require('fs');
const path = require('path');
const L = require('./lib.cjs');
const R = require('./replay-lib.cjs');
const FA = require('../../src/services/FourMemeFactorAggregator.js');
const { ConditionEvaluator } = require('../../src/strategies/ConditionEvaluator.js');

const OUT = path.join(L.DATA_DIR, 'out');
const THRESHOLDS = [85, 80, 75, 70, 65, 60, 50, 0];
const WINS = [
  ['w1', Date.parse('2026-12-05T03:19:14Z'), Date.parse('2026-12-06T15:19:14Z')],
  ['w2', Date.parse('2026-12-06T15:19:14Z'), Date.parse('2026-12-08T03:19:14Z')],
];
const A2_OTHER9 = [
  ['age3', 'tokenAgeSec >= 3'],
  ['act2.5', 'actTotalBnb >= 2.5'],
  ['tps1.5', 'tradesPerSecSinceLaunch >= 1.5'],
  ['bundle2', 'bundle2WalletBnbSharePct >= 60'],
  ['lbc40', 'launchBundleClusterSharePct <= 40'],
  ['cv80', 'currentVsLaunchPct >= 80'],
  ['cv600', 'currentVsLaunchPct <= 600'],
  ['blk8', 'tradedBlkCount >= 8'],
  ['span8', 'minMaxBlockSpan >= 8'],
];
const DUST_BNB = 0.001;
const med = (a) => { const b = a.filter((x) => x != null && Number.isFinite(x)).sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : NaN; };
const q = (a, p) => { const b = a.filter((x) => x != null && Number.isFinite(x)).sort((x, y) => x - y); return b.length ? b[Math.min(b.length - 1, Math.floor(b.length * p))] : NaN; };
const f1 = (x) => (Number.isNaN(x) ? '—' : x.toFixed(1));

function postOutcome(rows, fireTs, firePrice) {
  if (!firePrice || !(firePrice > 0)) return { hi15: null, lo15: null, hitUp50: false, hitDn30BeforeUp50: false, hitUp100: false };
  const end15 = fireTs + 15 * 60 * 1000;
  let hi = 0, lo = 0, hitUp50 = false, hitDn30BeforeUp50 = false, hitUp100 = false;
  for (const r of rows) {
    if (r.price_outlier || Number(r.bnb_amount || 0) < 0.002) continue;
    const t = Date.parse(r.block_time);
    if (t <= fireTs) continue;
    if (t > end15) break;
    const p = Number(r.price_bnb);
    if (!(p > 0)) continue;
    const ret = (p / firePrice - 1) * 100;
    if (ret > hi) hi = ret;
    if (ret < lo) lo = ret;
    if (!hitUp50 && ret <= -30) hitDn30BeforeUp50 = true;
    if (ret >= 50) hitUp50 = true;
    if (ret >= 100) hitUp100 = true;
  }
  return { hi15: hi, lo15: lo, hitUp50, hitDn30BeforeUp50, hitUp100 };
}

function replayGapThresholds(addr, meta, rows, ev, asts) {
  const fa = new FA({ fourmemeWs: { maxTrackedTokens: 100000 }, maintainClassifierTracks: false }, null);
  const bornMs = Number.isFinite(meta?.createdAtMs) ? meta.createdAtMs : Date.parse(rows[0].block_time);
  fa.registerToken(addr, {
    createdAtMs: bornMs, totalSupply: meta?.totalSupply || 0, symbol: meta?.symbol || '',
    creatorAddress: meta?.creatorAddress || null, platform: meta?.platform || rows[0].platform || null,
    graduationThresholdBnb: meta?.graduationThresholdBnb ?? null, createTxHash: meta?.createTxHash || null,
    launchPriceBnb: meta?.launchPriceBnb ?? null,
  });
  const firstHit = {}; // thr -> {age, ts, cv, gap16, gapLe2Pct16, gapLe3Pct16, act, price, other9TrueBefore85}
  for (const thr of THRESHOLDS) firstHit[thr] = null;
  let prevFailKeys = null;
  let bottleneck85 = null; // 85 命中前一帧（或最后一个缺席的原子）
  let lastSeenFalse = {}; // key -> last block idx where false before 85 hit
  let blkIdx = 0;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const ts = Date.parse(row.block_time);
    if (!Number.isFinite(ts)) continue;
    if (!(Number(row.bnb_amount || 0) < DUST_BNB)) fa.processTick(R.rowToTick(row), { emitFactors: false });
    const isBlkEnd = i === rows.length - 1 || Number(rows[i + 1].block_number) !== Number(row.block_number);
    if (!isBlkEnd) continue;
    const f = fa.buildFactorMap(addr, ts);
    if (!f) { blkIdx++; continue; }
    const g = (k) => (typeof f.get === 'function' ? f.get(k) : f[k]);

    const failKeys = [];
    for (const [k, ast] of asts) {
      let ok = false;
      try { ok = ev.evaluate(ast, f) === true; } catch { ok = false; }
      if (!ok) { failKeys.push(k); if (!firstHit[85]) lastSeenFalse[k] = blkIdx; }
    }
    const gap16 = g('blockGapLe1Pct16');
    const gap85Ok = gap16 != null && gap16 >= 85;
    if (!gap85Ok && !firstHit[85]) lastSeenFalse.gap16 = blkIdx;

    if (failKeys.length === 0) {
      // 其它 9 条全真！计算 ring 的 <=2 / <=3 比例
      const st = fa._states ? fa._states.get(addr) : null;
      const ring = st && st._blockGapRing ? st._blockGapRing.slice(-16) : [];
      const le2 = ring.length >= 2 ? 100 * ring.filter((x) => x <= 2).length / ring.length : null;
      const le3 = ring.length >= 2 ? 100 * ring.filter((x) => x <= 3).length / ring.length : null;
      const age = (ts - bornMs) / 1000;
      const price = Number(row.price_bnb);
      const rec = {
        age, ts, cv: g('currentVsLaunchPct'), gap16, le2, le3,
        act: g('actTotalBnb'), tps: g('tradesPerSecSinceLaunch'),
        fb: g('firstBlockBuyShare'), blk: g('tradedBlkCount'), span: g('minMaxBlockSpan'),
        b2: g('bundle2WalletBnbSharePct'), lbc: g('launchBundleClusterSharePct'),
        price,
      };
      for (const thr of THRESHOLDS) {
        if (firstHit[thr]) continue;
        if (thr === 0 || (gap16 != null && gap16 >= thr)) {
          firstHit[thr] = rec;
          if (thr === 85) {
            // 找最后翻真的键（lastSeenFalse 最大的键；平手全列）
            let mxIdx = -1;
            for (const v of Object.values(lastSeenFalse)) if (v > mxIdx) mxIdx = v;
            const lastKeys = Object.entries(lastSeenFalse).filter(([, v]) => v === mxIdx).map(([k]) => k);
            bottleneck85 = { prevFailKeys: prevFailKeys ? [...prevFailKeys] : [], lastKeys };
          }
        }
      }
      if (firstHit[85]) break; // 85 是最严的，85 命中后全部阈值都已命中
    }
    prevFailKeys = gap85Ok ? failKeys : [...failKeys, 'gap16'];
    blkIdx++;
  }
  return { bornMs, firstHit, bottleneck85 };
}

async function main() {
  const t0 = Date.now();
  await R.initRosters();
  const ev = new ConditionEvaluator();
  const asts = A2_OTHER9.map(([k, c]) => [k, ev.parseCondition(c)]);

  const U = JSON.parse(fs.readFileSync(path.join(OUT, 'universe-replay.json')));
  const UM = new Map(U.map((u) => [u.addr, u]));
  const SN = new Map(JSON.parse(fs.readFileSync(path.join(OUT, 'snap-new.json'))).map((f) => [f.addr, f]));
  const members = L.readJsonlGz('members.jsonl.gz').filter((m) => m.collection_id.startsWith('afd3c34f'));
  const goldenSet = new Set(members.map((m) => m.token_address));
  const mmLabel = new Set(members.filter((m) => /做市/.test(m.note || '')).map((m) => m.token_address));
  const symMap = new Map(members.map((m) => [m.token_address, (m.token_meta.payload && m.token_meta.payload.symbol) || '']));

  // 读 A2 全局两窗真实做市首买票（含 20 张最亏票；只取 A2 两个实验 507b87ae / e45d8e90）
  const A2_EXPS = new Set(['507b87ae', 'e45d8e90']);
  const a2Map = new Map();
  for (const l of fs.readFileSync(path.join(OUT, 't313-tokens-stage2.txt'), 'utf8').split('\n').filter((x) => x.startsWith('TOKENS_RESULT='))) {
    const r = JSON.parse(l.slice('TOKENS_RESULT='.length));
    if (!A2_EXPS.has(r.exp.slice(0, 8))) continue;
    for (const tok of r.tokens) {
      const mmR = (tok.rounds || []).filter((rd) => rd.type === 'market_maker_rhythm_pit');
      if (mmR.length) {
        const pnl = mmR.reduce((s, rd) => s + rd.pnl, 0);
        const cost = mmR.reduce((s, rd) => s + (rd.cost || 0.2), 0);
        a2Map.set(tok.a, { exp: r.exp.slice(0, 8), sym: tok.sym, pnl, roi: pnl / cost * 100, firstAt: tok.firstAt });
      }
    }
  }
  const worst20 = JSON.parse(fs.readFileSync('data/type-study/out/open-tabs/t313-a2-worst20-rows.json')).rows;

  // 严格超集初筛：8 个在 MM_ATOMS 里的必要原子都曾为真 ∪ 金狗集合 ∪ A2 已买票
  const MUST8 = ['age3', 'tps', 'blkCntGe8', 'span', 'bundle2', 'lbc', 'cvGe80', 'cvLe600'];
  const candSet = new Set([...goldenSet, ...a2Map.keys()]);
  for (const u of U) {
    if (MUST8.every((k) => u.atomEver && u.atomEver[k])) candSet.add(u.addr);
  }
  console.log(`候选超集：${candSet.size} 票（金狗集合 68 + A2 成交 ${a2Map.size} + 全量 8 必要原子曾真）；开始重放…`);

  const neo = L.loadNewEra();
  const results = new Map();
  for (const addr of candSet) {
    const rows = neo.ticksByToken.get(addr);
    if (!rows || rows.length < 8) continue;
    const c = neo.createByAddr.get(addr);
    const meta = c ? R.metaFromCreate(c.platform, c.payload || {}, c.block_time) : null;
    if (!symMap.has(addr) && meta?.symbol) symMap.set(addr, meta.symbol);
    const res = replayGapThresholds(addr, meta, rows, ev, asts);
    // 给每个命中的阈值算 15min 结局
    const outcomes = {};
    for (const thr of THRESHOLDS) {
      const h = res.firstHit[thr];
      outcomes[thr] = h ? postOutcome(rows, h.ts, h.price) : null;
    }
    results.set(addr, { ...res, outcomes, mx: (SN.get(addr) || {}).mx ?? (UM.get(addr) || {}).mx ?? -1 });
  }
  console.log(`重放完成：${results.size} 票，用时 ${((Date.now() - t0) / 1000).toFixed(1)}s\n`);

  // ── 一、瓶颈归因：在 A2 真实买成的 153 票 & 20 张最亏票上，谁是「最后翻真把买点卡晚的键」──
  const countBot = (addrs, label) => {
    const single = {}, multi = {};
    let nHit = 0, gapSolo = 0, gapInLast = 0;
    for (const a of addrs) {
      const r = results.get(a);
      if (!r || !r.bottleneck85) continue;
      nHit++;
      const lk = r.bottleneck85.lastKeys;
      if (lk.includes('gap16')) { gapInLast++; if (lk.length === 1) gapSolo++; }
      for (const k of lk) multi[k] = (multi[k] || 0) + 1;
      if (lk.length === 1) single[lk[0]] = (single[lk[0]] || 0) + 1;
    }
    console.log(`== 一、瓶颈归因（${label}，重放命中 85 共 ${nHit} 票）==`);
    console.log(`   gap16 是唯一最后门槛：${gapSolo}/${nHit}（${(100 * gapSolo / nHit).toFixed(1)}%）；并列最后门槛含 gap16：${gapInLast}/${nHit}（${(100 * gapInLast / nHit).toFixed(1)}%）`);
    console.log('   各键作为「唯一最后门槛」次数：', Object.entries(single).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(', '));
    console.log('   各键作为「最后门槛(含并列)」次数：', Object.entries(multi).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(', '));
  };
  countBot([...a2Map.keys()], 'A2 全局两窗 153 张做市首买');
  countBot(worst20.map((x) => x.a), '20 张最亏票');
  countBot([...a2Map.entries()].filter(([, v]) => v.pnl > 0).map(([a]) => a), 'A2 盈利票');
  countBot([...a2Map.entries()].filter(([, v]) => v.pnl <= 0).map(([a]) => a), 'A2 亏损票');

  // ── 二、20 张最亏票逐票看：gap16 降到 70 / 60 / 0 时，哪几张真的提前了？──
  console.log('\n== 二、20 张最亏票：放松 blockGapLe1Pct16 后买点变化 ==');
  console.log('名次 | 代号 | 实盘盈亏 | 85首中(龄/价) | 0(去gap16)首中(龄/价/当时gap16) | 提前秒 / 降价pt | 最后门槛');
  worst20.forEach((w, idx) => {
    const r = results.get(w.a);
    const h85 = r?.firstHit[85], h0 = r?.firstHit[0];
    const dt = h85 && h0 ? h85.age - h0.age : 0;
    const dcv = h85 && h0 ? h0.cv - h85.cv : 0;
    const mark = dt > 0.01 ? `提前 ${dt.toFixed(1)}s / 价 ${dcv >= 0 ? '+' : ''}${dcv.toFixed(0)}pt` : '无变化';
    console.log([
      String(idx + 1).padStart(2),
      (w.sym || '').padEnd(8),
      w.mmPnl.toFixed(4),
      h85 ? `${h85.age.toFixed(1)}s / +${h85.cv.toFixed(0)}%` : '未中',
      h0 ? `${h0.age.toFixed(1)}s / +${h0.cv.toFixed(0)}% (gap16=${h0.gap16 == null ? 'null' : h0.gap16.toFixed(0)})` : '未中',
      mark,
      r?.bottleneck85 ? r.bottleneck85.lastKeys.join('+') : '—',
    ].join(' | '));
  });

  // ── 三、金狗集合 68 票（含 29 做市标签）阈值扫描 ──
  console.log('\n== 三、金狗集合 68 票（29 做市标签）阈值扫描 ==');
  console.log('阈值 | 总命中 | 做市标签 | 首中龄中位 | 首中价中位 | 相对85提前票数(龄/价中位变) | 多认做市标签');
  for (const thr of THRESHOLDS) {
    const hits = members.filter((m) => results.get(m.token_address)?.firstHit[thr]);
    const mmH = hits.filter((m) => mmLabel.has(m.token_address));
    const hvs = hits.map((m) => results.get(m.token_address).firstHit[thr]);
    const earlier = members.filter((m) => {
      const r = results.get(m.token_address);
      return r?.firstHit[85] && r?.firstHit[thr] && r.firstHit[thr].age < r.firstHit[85].age - 0.01;
    });
    const dAges = earlier.map((m) => results.get(m.token_address).firstHit[85].age - results.get(m.token_address).firstHit[thr].age);
    const dCvs = earlier.map((m) => results.get(m.token_address).firstHit[thr].cv - results.get(m.token_address).firstHit[85].cv);
    const gainedMm = mmH.filter((m) => !results.get(m.token_address).firstHit[85]).map((m) => symMap.get(m.token_address));
    console.log([
      String(thr === 0 ? '去掉(0)' : '>=' + thr).padEnd(7),
      String(hits.length).padStart(3),
      String(mmH.length).padStart(3),
      (f1(med(hvs.map((x) => x.age))) + 's').padStart(7),
      ('+' + f1(med(hvs.map((x) => x.cv))) + '%').padStart(7),
      earlier.length ? `${earlier.length}张（提前${f1(med(dAges))}s / 价${f1(med(dCvs))}pt）` : '0',
      gainedMm.join(' / ') || '无',
    ].join(' | '));
  }

  // ── 四、全局两窗（w1 + w2 合并）阈值扫描：总量 / 金狗率 / 原集提前 vs 新增集质量 ──
  const inTwoWins = (addr, thr) => {
    const r = results.get(addr);
    if (!r || !r.firstHit[thr]) return false;
    for (const [, S, E] of WINS) {
      if (r.bornMs >= S && r.bornMs < E && r.firstHit[thr].ts <= E) return true;
    }
    return false;
  };
  const allAddrs = [...results.keys()];
  const base85 = allAddrs.filter((a) => inTwoWins(a, 85));
  console.log('\n== 四、全局两窗（w1+w2 合并）阈值扫描 ==');
  console.log('阈值    | 总命中 | 金狗(>=500%) | 金狗率 | 首中龄中位 | 首中价中位 | 15m最高中位 | 15m>=+100% | 先跌-30%占比');
  for (const thr of THRESHOLDS) {
    const hs = allAddrs.filter((a) => inTwoWins(a, thr));
    const ghs = hs.filter((a) => results.get(a).mx >= 500);
    const hvs = hs.map((a) => results.get(a).firstHit[thr]);
    const ocs = hs.map((a) => results.get(a).outcomes[thr]).filter(Boolean);
    const up100 = ocs.filter((o) => o.hitUp100).length;
    const dn30 = ocs.filter((o) => o.hitDn30BeforeUp50).length;
    console.log([
      String(thr === 0 ? '去掉(0)' : '>=' + thr).padEnd(7),
      String(hs.length).padStart(5),
      String(ghs.length).padStart(4),
      ((100 * ghs.length / Math.max(1, hs.length)).toFixed(1) + '%').padStart(6),
      (f1(med(hvs.map((x) => x.age))) + 's').padStart(7),
      ('+' + f1(med(hvs.map((x) => x.cv))) + '%').padStart(7),
      ('+' + f1(med(ocs.map((x) => x.hi15))) + '%').padStart(7),
      ((100 * up100 / Math.max(1, ocs.length)).toFixed(1) + '%').padStart(6),
      ((100 * dn30 / Math.max(1, ocs.length)).toFixed(1) + '%').padStart(6),
    ].join(' | '));
  }

  console.log('\n== 四(b)、相对 >=85 的两类变化拆分：【原集提前】vs【新增拉入】 ==');
  console.log('阈值    | 原集提前数 | 提前秒中位 | 价变中位 | 提前票15m高(原85→新) | 新增票数 | 新增金狗 | 新增金狗率 | 新增15m高 | 新增先跌-30%');
  for (const thr of THRESHOLDS.slice(1)) {
    const earlier = base85.filter((a) => results.get(a).firstHit[thr].age < results.get(a).firstHit[85].age - 0.01);
    const dAges = earlier.map((a) => results.get(a).firstHit[85].age - results.get(a).firstHit[thr].age);
    const dCvs = earlier.map((a) => results.get(a).firstHit[thr].cv - results.get(a).firstHit[85].cv);
    const hiOld = earlier.map((a) => results.get(a).outcomes[85]?.hi15);
    const hiNew = earlier.map((a) => results.get(a).outcomes[thr]?.hi15);
    const added = allAddrs.filter((a) => inTwoWins(a, thr) && !inTwoWins(a, 85));
    const addG = added.filter((a) => results.get(a).mx >= 500);
    const addOc = added.map((a) => results.get(a).outcomes[thr]).filter(Boolean);
    const addDn30 = addOc.filter((o) => o.hitDn30BeforeUp50).length;
    console.log([
      String(thr === 0 ? '去掉(0)' : '>=' + thr).padEnd(7),
      String(earlier.length).padStart(4) + '/' + base85.length,
      (f1(med(dAges)) + 's').padStart(6),
      (f1(med(dCvs)) + 'pt').padStart(7),
      `+${f1(med(hiOld))}%→+${f1(med(hiNew))}%`,
      String(added.length).padStart(4),
      String(addG.length).padStart(3),
      ((100 * addG.length / Math.max(1, added.length)).toFixed(1) + '%').padStart(6),
      ('+' + f1(med(addOc.map((x) => x.hi15))) + '%').padStart(6),
      ((100 * addDn30 / Math.max(1, addOc.length)).toFixed(1) + '%').padStart(6),
    ].join(' | '));
  }

  // ── 五、在 A2 已买 153 张里，盈家 vs 亏家有多少会被放松 gap16 提前？──
  console.log('\n== 五、A2 真实买成 153 张（盈 vs 亏）在 gap16=70 / 60 / 0 下的提前情况 ==');
  for (const thr of [75, 70, 60, 0]) {
    const wins = [...a2Map.entries()].filter(([, v]) => v.pnl > 0);
    const loss = [...a2Map.entries()].filter(([, v]) => v.pnl <= 0);
    const stat = (arr) => {
      const e = arr.filter(([a]) => {
        const r = results.get(a);
        return r?.firstHit[85] && r?.firstHit[thr] && r.firstHit[thr].age < r.firstHit[85].age - 0.01;
      });
      const dAge = e.map(([a]) => results.get(a).firstHit[85].age - results.get(a).firstHit[thr].age);
      const dCv = e.map(([a]) => results.get(a).firstHit[thr].cv - results.get(a).firstHit[85].cv);
      return `${e.length}/${arr.length}（提前中位${f1(med(dAge))}s, 价变${f1(med(dCv))}pt）`;
    };
    console.log(`   thr=${String(thr).padStart(2)} | 盈利票提前：${stat(wins)} ｜ 亏损票提前：${stat(loss)}`);
  }

  // ── 六、「其它 9 条首次成立帧（去掉 gap16）」上的 gap16 / gap<=2 / gap<=3 分布（金狗 vs 非金狗）──
  const all0 = allAddrs.filter((a) => inTwoWins(a, 0));
  const g0 = all0.filter((a) => results.get(a).mx >= 500);
  const ng0 = all0.filter((a) => results.get(a).mx < 500);
  const dist = (arr, fn) => {
    const v = arr.map(fn).filter((x) => x != null && Number.isFinite(x));
    return `p10=${f1(q(v, 0.1))} p25=${f1(q(v, 0.25))} p50=${f1(q(v, 0.5))} p75=${f1(q(v, 0.75))} (n=${v.length})`;
  };
  console.log('\n== 六、「其它 9 条首次成立帧」上三个块间隔口径的分布（两窗全体 vs 金狗 vs 非金狗） ==');
  for (const [name, fn] of [
    ['gap<=1 占比(gap16)', (a) => results.get(a).firstHit[0].gap16],
    ['gap<=2 占比(16笔)', (a) => results.get(a).firstHit[0].le2],
    ['gap<=3 占比(16笔)', (a) => results.get(a).firstHit[0].le3],
  ]) {
    console.log(`   ${name}:`);
    console.log(`     金狗(${g0.length})   : ${dist(g0, fn)}`);
    console.log(`     非金狗(${ng0.length}): ${dist(ng0, fn)}`);
  }
  // 新增票（gap16 < 85 且最终也没到 85）的分布
  const onlyLowGap = all0.filter((a) => !inTwoWins(a, 85));
  const olgG = onlyLowGap.filter((a) => results.get(a).mx >= 500);
  const olgNg = onlyLowGap.filter((a) => results.get(a).mx < 500);
  console.log(`\n   其中「全程从未达到 gap16>=85」的票（${onlyLowGap.length}：金狗 ${olgG.length} / 非金狗 ${olgNg.length}）：`);
  console.log(`     金狗   gap16: ${dist(olgG, (a) => results.get(a).firstHit[0].gap16)} ｜ gap<=2: ${dist(olgG, (a) => results.get(a).firstHit[0].le2)}`);
  console.log(`     非金狗 gap16: ${dist(olgNg, (a) => results.get(a).firstHit[0].gap16)} ｜ gap<=2: ${dist(olgNg, (a) => results.get(a).firstHit[0].le2)}`);

  // ── 七、>=80 的逐票拆解（提前的 35 张里买便宜 vs 买贵；新增 14 张明细）──
  const e80 = base85.filter((a) => results.get(a).firstHit[80].age < results.get(a).firstHit[85].age - 0.01);
  const cheaper = e80.filter((a) => results.get(a).firstHit[80].cv < results.get(a).firstHit[85].cv - 5);
  const pricier = e80.filter((a) => results.get(a).firstHit[80].cv > results.get(a).firstHit[85].cv + 5);
  const flat = e80.length - cheaper.length - pricier.length;
  console.log(`\n== 七、>=80 相对 >=85 的细节拆分 ==`);
  console.log(`   原集提前 ${e80.length} 张：买更便宜(<-5pt) ${cheaper.length} 张（中位 ${f1(med(cheaper.map((a) => results.get(a).firstHit[80].cv - results.get(a).firstHit[85].cv)))}pt）｜ 持平(±5pt) ${flat} 张 ｜ 买更贵(>+5pt) ${pricier.length} 张（中位 +${f1(med(pricier.map((a) => results.get(a).firstHit[80].cv - results.get(a).firstHit[85].cv)))}pt）`);
  const e80a2 = e80.filter((a) => a2Map.has(a));
  console.log(`   其中在 A2 已买成 ${e80a2.length} 张（盈 ${e80a2.filter((a) => a2Map.get(a).pnl > 0).length} / 亏 ${e80a2.filter((a) => a2Map.get(a).pnl <= 0).length}，A2 合计 ${e80a2.reduce((s, a) => s + a2Map.get(a).pnl, 0).toFixed(4)} B）`);
  const add80 = allAddrs.filter((a) => inTwoWins(a, 80) && !inTwoWins(a, 85));
  console.log(`   >=80 新增拉入 ${add80.length} 张（金狗 ${add80.filter((a) => results.get(a).mx >= 500).length}）：`);
  for (const a of add80.sort((x, y) => (results.get(y).mx || 0) - (results.get(x).mx || 0))) {
    const r = results.get(a), h = r.firstHit[80], oc = r.outcomes[80];
    console.log(`     ${(symMap.get(a) || a.slice(0, 8)).padEnd(10)} ${a} | 全史最高+${f1(r.mx)}% | 80首中 ${h.age.toFixed(1)}s/+${h.cv.toFixed(0)}% gap16=${h.gap16} le2=${f1(h.le2)} | 15m高+${f1(oc?.hi15)}% ${oc?.hitDn30BeforeUp50 ? '先跌-30%' : ''}`);
  }
}

main().catch((e) => { console.error('FATAL', e.stack || e.message); process.exit(1); });
