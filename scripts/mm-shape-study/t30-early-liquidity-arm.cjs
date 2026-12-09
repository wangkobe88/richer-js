#!/usr/bin/env node
// 「前期流动性充裕」买点臂——全市场按块重放（本地零 DB；读 logs/mmstudy-data 快照）。
// 理念（2026-12-09 用户）：不纠结流动性来源（庄操盘手段各异、流动性来自普通用户也未尝不可）——
//   代币创建后一段时间，流动性相当部分来自大户/捆绑，并且价格上涨一定幅度后不大降或持续慢速上涨，
//   尽可能在好的低价点位买入。
// 形状（满足即买，不等待回踩）：
//   ① 前期流动性充裕：大户∪等额捆绑合计买额占累计买额 >= S（launchBigBuyBnb ÷ buyVolumeBnb）∧ 累计买额 >= V
//   ② 已涨过一段：currentVsLaunchPct >= L
//   ③ 站得稳（「不大降」，可关）：距前期高点回撤 <= D（mcapFromPeakPct <= D）
//   ④ 票龄 >= T
// 首次全部成立的块 = 买点（与引擎「首次满足即触发」同语义）。
// 用法：node scripts/mm-shape-study/t30-early-liquidity-arm.cjs [--grid] [--out <file>]
const fs = require('fs');
const path = require('path');
const L = require('./lib.cjs');
const R = require('./replay-lib.cjs');
const FA = require('../../src/services/FourMemeFactorAggregator.js');

const OUT = path.join(L.DATA_DIR, 'out');
const WINS = [
  ['w1', Date.parse('2026-12-05T03:19:14Z'), Date.parse('2026-12-06T15:19:14Z')],
  ['w2', Date.parse('2026-12-06T15:19:14Z'), Date.parse('2026-12-08T03:19:14Z')],
];
const DUST_BNB = 0.001;
const STAKE = 0.2;          // 单票买入额（4 卡 × 0.05）
const MAX_AGE_SEC = 600;    // 只在发行后 10 分钟内找买点（「前期」）

// 买点后结局：以「买后 N 秒内的最高价」与「到期末价」两个口径；并模拟一个极简离场
// （硬止损 −30% 即走，否则持有到 min(5 分钟, 票末)）——只用来给线值定方向，真实盈亏以引擎 A/B 为准。
function outcome(rows, fireTs, firePrice) {
  const end = fireTs + 300000;
  let hi = 0, lo = 0, last = firePrice, stopped = false, stopRet = null, lastTs = fireTs;
  for (const r of rows) {
    if (r.price_outlier || Number(r.bnb_amount || 0) < 0.002) continue;
    const t = Date.parse(r.block_time);
    if (t <= fireTs) continue;
    if (t > end) break;
    const p = Number(r.price_bnb);
    if (!(p > 0)) continue;
    const ret = (p / firePrice - 1) * 100;
    if (ret > hi) hi = ret;
    if (ret < lo) lo = ret;
    last = p; lastTs = t;
    if (!stopped && ret <= -30) { stopped = true; stopRet = -30; }
  }
  const finalRet = stopped ? -30 : (last > 0 ? (last / firePrice - 1) * 100 : 0);
  return { hi, lo, finalRet, stopped, holdSec: (lastTs - fireTs) / 1000, net: finalRet / 100 * STAKE };
}

function replayToken(tok, grid) {
  const rows = tok.ticksAsc;
  const addr = tok.addr, meta = tok.meta || {};
  const fa = new FA({ fourmemeWs: { maxTrackedTokens: 100000 }, maintainClassifierTracks: false }, null);
  const bornMs = Number.isFinite(meta.createdAtMs) ? meta.createdAtMs : Date.parse(rows[0].block_time);
  fa.registerToken(addr, {
    createdAtMs: bornMs, totalSupply: meta.totalSupply || 0, symbol: meta.symbol || '', creatorAddress: meta.creatorAddress || null,
    platform: meta.platform || rows[0].platform || null, graduationThresholdBnb: meta.graduationThresholdBnb ?? null,
    createTxHash: meta.createTxHash || null, launchPriceBnb: meta.launchPriceBnb ?? null,
  });
  // 每个候选参数组合 → 首中块（惰性：该块先算因子一次，逐组合判定）
  const firstHit = grid.map(() => null);
  const n = rows.length;
  for (let i = 0; i < n; i++) {
    const r = rows[i];
    const ts = Date.parse(r.block_time);
    if (!Number.isFinite(ts)) continue;
    if (!(Number(r.bnb_amount || 0) < DUST_BNB)) fa.processTick(R.rowToTick(r), { emitFactors: false });
    const isBlkEnd = i === n - 1 || Number(rows[i + 1].block_number) !== Number(r.block_number);
    if (!isBlkEnd) continue;
    if ((ts - bornMs) / 1000 > MAX_AGE_SEC) break;
    if ((ts - bornMs) / 1000 < 3) continue;
    const f = fa.buildFactorMap(addr, ts);
    if (!f) continue;
    const g = (k) => (typeof f.get === 'function' ? f.get(k) : f[k]);
    const age = g('tokenAgeSec'), cv = g('currentVsLaunchPct'), bb = g('launchBigBuyBnb'), bv = g('buyVolumeBnb');
    const dd = g('mcapFromPeakPct');
    if (!(cv > 0)) continue;
    const share = (typeof bb === 'number' && typeof bv === 'number' && bv > 0) ? bb / bv * 100 : null;
    let allDone = true;
    for (let k = 0; k < grid.length; k++) {
      if (firstHit[k]) continue;
      allDone = false;
      const c = grid[k];
      if (!(age >= c.T)) continue;
      if (!(cv >= c.L)) continue;
      if (!(share != null && share >= c.S)) continue;
      if (!(bv >= c.V)) continue;
      if (c.D != null && !(typeof dd === 'number' && dd <= c.D)) continue;
      const p = g('currentPriceBnb') || Number(r.price_bnb);
      const oc = outcome(rows, ts, p);
      firstHit[k] = { age, cv, share, bv, dd, p, ...oc };
    }
    if (allDone) break;
  }
  return { firstHit, p0: meta.launchPriceBnb ?? null };
}

async function main() {
  await R.initRosters(); // roster 依赖型因子（名单族）需要名单就位；零 DB
  const args = process.argv.slice(2);
  const gridMode = args.includes('--grid');
  const outIdx = args.indexOf('--out');
  const outFile = outIdx >= 0 ? args[outIdx + 1] : path.join(OUT, 't30-early-liq.json');

  const grid = gridMode
    // 线值网格（初扫）：涨幅下界 × 大户捆绑占比 × 回撤
    ? [40, 60, 80, 100].flatMap((Lx) => [30, 40, 50, 60].flatMap((S) => [null, 15, 30].map((D) => ({ T: 5, L: Lx, S, V: 1, D }))))
    : [{ T: 5, L: 40, S: 40, V: 1, D: null }];

  const U = JSON.parse(fs.readFileSync(path.join(OUT, 'universe-replay.json')));
  const inWin = new Set(U.filter((u) => WINS.some(([, s, e]) => u.bornMs >= s && u.bornMs < e)).map((u) => u.addr));
  const SN = new Map(JSON.parse(fs.readFileSync(path.join(OUT, 'snap-new.json'))).map((f) => [f.addr, f]));
  const neo = L.loadNewEra();
  const t0 = Date.now();
  const res = [];
  let n = 0;
  for (const [addr, rows] of neo.ticksByToken) {
    if (!inWin.has(addr) || rows.length < 8) continue;
    const c = neo.createByAddr.get(addr);
    const meta = c ? R.metaFromCreate(c.platform, c.payload || {}, c.block_time) : null;
    if (!meta || !Number.isFinite(meta.createdAtMs)) continue;
    const r = replayToken({ addr, meta, ticksAsc: rows }, grid);
    n++;
    const sn = SN.get(addr) || {};
    res.push({ addr, bornMs: meta.createdAtMs, p0: r.p0, mx: sn.mx ?? null, firstHit: r.firstHit });
    if (n % 500 === 0) console.error(`  ${n} 票… ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  }
  fs.writeFileSync(outFile, JSON.stringify({ grid, rows: res }));
  console.log(`重放 ${n} 票（${grid.length} 组参数），写出 ${outFile}，${((Date.now() - t0) / 1000).toFixed(0)}s`);
}
if (require.main === module) main().catch((e) => { console.error('FATAL', e.stack || e.message); process.exit(1); });
module.exports = { replayToken, outcome, WINS, STAKE, MAX_AGE_SEC };
