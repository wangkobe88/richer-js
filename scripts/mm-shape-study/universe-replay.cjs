#!/usr/bin/env node
// 做市币识别·新旧形态差异研究——新数据区全量 token 重放（零 DB；读 logs/mmstudy-data 快照）
// 对 12-05 起全部有 tick 的 token 逐票 FA 重放：各版本做市判据首中年龄 + 现行原子子句首真/最接近点。
// 用法：node scripts/mm-shape-study/universe-replay.cjs [--min-ticks 8] [--limit N]
const fs = require('fs');
const path = require('path');
const L = require('./lib.cjs');
const R = require('./replay-lib.cjs');
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const MIN_TICKS = Number(opt('--min-ticks', 8));
const LIMIT = Number(opt('--limit', 0));
const OUT_DIR = path.join(L.DATA_DIR, 'out');

async function main() {
  const t0 = Date.now();
  await R.initRosters();
  R.ensureEvaluator();
  const neo = L.loadNewEra();
  const out = [];
  let n = 0, skipped = 0;
  for (const [addr, rows] of neo.ticksByToken) {
    if (rows.length < MIN_TICKS) { skipped++; continue; }
    if (LIMIT && n >= LIMIT) break;
    const c = neo.createByAddr.get(addr);
    const meta = c ? R.metaFromCreate(c.platform, c.payload || {}, c.block_time) : null;
    const r = R.replayToken({ addr, meta, ticksAsc: rows }, { series: false, evals: false });
    n++;
    if (!r) continue;
    const p = neo.profileByAddr.get(addr) || null;
    out.push({
      addr, platform: rows[0].platform, bornMs: r.bornMs, lastMs: Date.parse(rows[rows.length - 1].block_time), nTicks: r.nTicks, nEvals: r.nEvals,
      hasCreate: !!c, p0: meta ? meta.launchPriceBnb : null,
      cat: p ? p.category : null, mx: p ? p.max_change_percent : null,
      firstHit: r.firstHit, atomFirst: r.atomFirst, atomEver: r.atomEver, best60: r.best60, bestAll: r.bestAll,
    });
    if (n % 2000 === 0) console.log(`  ${n} 票… ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, 'universe-replay.json');
  fs.writeFileSync(file, JSON.stringify(out));
  console.log(`重放 ${n} 票（<${MIN_TICKS} ticks 跳过 ${skipped}），写出 ${file}（${out.length} 行，${((Date.now() - t0) / 1000).toFixed(0)}s）`);
}
main().catch((e) => { console.error('FATAL', e.stack || e.message); process.exit(1); });
