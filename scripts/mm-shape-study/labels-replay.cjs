#!/usr/bin/env node
// 做市币识别·新旧形态差异研究——标签集重放报告（零 DB；读 logs/mmstudy-data 快照）
// 对每个标签票：逐版（T240 终版 PT69 → 采集版 → T298 → PT127~PT134 → 现行）首中年龄 + 现行原子子句首真年龄 +
// 「最接近点」仍不成立的子句（归因）。
// 用法：node scripts/mm-shape-study/labels-replay.cjs [--group NEW_MM|NEW_SHAPE|NEW_MWZ|NEW_OTHER|OLD_MM|OLD_OTHER|ALL] [--detail] [--no-assert]
const fs = require('fs');
const path = require('path');
const L = require('./lib.cjs');
const R = require('./replay-lib.cjs');

const args = process.argv.slice(2);
const has = (k) => args.includes(k);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const GROUP = opt('--group', 'ALL');
const DETAIL = has('--detail');
const OUT_DIR = path.join(L.DATA_DIR, 'out');
fs.mkdirSync(OUT_DIR, { recursive: true });

const SHAPE_LIKE = new Set(['0x1e655ebf97a4b8077baa82a4e560fd4031ab7777', '0x5e2d4b9ad7282558364220369320cab425a07777', '0x659e7ea146b430c79306158302a26ee3c62a7777', '0xfb637553b4bd25632d58f45553b8cce4d2d37777']);
const MWZ = new Set(['0x61000ad14b20f6089cb0704de5fce89732697777', '0xbcff1e00b2d91e3d77168ea9fb89fc1aea9d7777']);
const OLD_EXCLUDED = new Set(['0x4cc0027587bfdaf69520224ba43a02b3a5057777', '0xf5115dcfad4a2753cfb0f7ef7b1e9f0a40a27777', '0xf3c5a7d1840b650246299d4bdcfe3f277f667777']); // AgentS / SHEN / iphone use（T298 用户剔除）

function loadCollection(cid8) {
  const members = L.readJsonlGz('members.jsonl.gz').filter((m) => m.collection_id.startsWith(cid8));
  const ticks = L.readJsonlGz(`case-ticks-${cid8}.jsonl.gz`);
  const byTok = L.groupBy(ticks, (r) => r.token_address);
  return members.map((m) => {
    const rows = byTok.get(m.token_address) || [];
    L.chainSort(rows);
    const p = m.token_meta && m.token_meta.payload ? m.token_meta.payload : {};
    return {
      addr: m.token_address, symbol: p.symbol || '', note: m.note || '', platform: m.platform, ticksAsc: rows,
      meta: R.metaFromCreate(m.platform, p, m.token_meta.blockTimeIso),
    };
  });
}

function groupOf(addr, note, cid8) {
  if (cid8 === 'afd3c34f') {
    if (note.includes('做市')) return 'NEW_MM';
    if (SHAPE_LIKE.has(addr)) return 'NEW_SHAPE';
    if (MWZ.has(addr)) return 'NEW_MWZ';
    return 'NEW_OTHER';
  }
  if (cid8 === 'a8414632') {
    if (/做市痕迹/.test(note)) return OLD_EXCLUDED.has(addr) ? 'OLD_MM_EXCL' : 'OLD_MM';
    return 'OLD_OTHER';
  }
  return cid8;
}

const fmtAge = (h) => (h ? (h.age >= 100 ? h.age.toFixed(0) : h.age.toFixed(1)) : '—');

async function main() {
  const t0 = Date.now();
  const ros = await R.initRosters();
  console.log('名单加载:', JSON.stringify(ros), `POINT_TYPE_VERSION=${R.POINT_TYPE_VERSION}`);
  if (!has('--no-assert')) {
    const n = R.assertAtomsEquivalent();
    console.log(`原子子句拼接 ≡ 注册表判据（暴力对锁 ${n} 组通过；各历史版本原子组合 ≡ 全文通过）`);
  }
  const toks = [...loadCollection('afd3c34f'), ...loadCollection('a8414632')];
  const newSet = new Set(loadNewAddrs());
  for (const t of toks) t.group = groupOf(t.addr, t.note, newSet.has(t.addr) ? 'afd3c34f' : 'a8414632');
  const groups = L.groupBy(toks, (t) => t.group);
  const results = [];
  const vers = ['PT69', 'PT118', 'PT121', 'PT126', 'PT127', 'PT128', 'PT129', 'PT130', 'PT131', 'PT132', 'PT133', 'PT134', 'CURRENT'];
  for (const gname of ['OLD_MM', 'OLD_MM_EXCL', 'NEW_MM', 'NEW_SHAPE', 'NEW_MWZ', 'NEW_OTHER', 'OLD_OTHER']) {
    const arr = groups.get(gname) || [];
    if (!arr.length) continue;
    if (GROUP !== 'ALL' && GROUP !== gname) continue;
    console.log(`\n━━━━ ${gname}（${arr.length} 张）━━━━`);
    console.log(`票 | 代号 | ticks | 生命s | 首中年龄(s)：${vers.join(' ')}`);
    let hitCount = Object.fromEntries(vers.map((v) => [v, 0]));
    for (const t of arr) {
      const r = R.replayToken(t);
      if (!r) { console.log(`${t.addr.slice(0, 10)} 无重放`); continue; }
      const life = r.evals.length ? r.evals[r.evals.length - 1].age : 0;
      const fh = vers.map((v) => fmtAge(r.firstHit[v])).join(' ').padEnd(10);
      console.log(`${t.addr.slice(0, 10)} ${(t.symbol || '').slice(0, 10).padEnd(10)} ${String(r.nTicks).padStart(5)} ${life.toFixed(0).padStart(6)} | ${fh}${r.firstHit.CURRENT ? '' : ''}`);
      for (const v of vers) if (r.firstHit[v]) hitCount[v]++;
      results.push({ addr: t.addr, symbol: t.symbol, note: t.note, group: gname, nTicks: r.nTicks, life, firstHit: r.firstHit, atomFirst: r.atomFirst, atomEver: r.atomEver, ser: r.ser, atomKeys: r.atomKeys });
      if (DETAIL) {
        // 现行原子子句首真年龄
        const af = r.atomKeys.map((k) => `${k}=${r.atomFirst[k] == null ? '—' : (r.atomFirst[k] >= 100 ? r.atomFirst[k].toFixed(0) : r.atomFirst[k].toFixed(1))}`).join(' ');
        console.log(`     原子首真：${af}`);
        // 节奏核（tps ∧ gap16 ∧ age≥3）成立的评估点
        const iAge = r.atomKeys.indexOf('age3'), iTps = r.atomKeys.indexOf('tps'), iGap = r.atomKeys.indexOf('gap16');
        const core = r.evals.filter((e) => e.bits[iAge] && e.bits[iTps] && e.bits[iGap]);
        const coreTpsOnly = r.evals.filter((e) => e.bits[iAge] && e.bits[iTps]);
        console.log(`     节奏核(tps∧gap16) 成立评估点=${core.length}${core.length ? `（龄 ${core[0].age.toFixed(1)}~${core[core.length - 1].age.toFixed(1)}）` : ''}；仅 tps≥1.5 ∧ age≥3 成立=${coreTpsOnly.length}${coreTpsOnly.length ? `（龄 ${coreTpsOnly[0].age.toFixed(1)}~${coreTpsOnly[coreTpsOnly.length - 1].age.toFixed(1)}）` : ''}`);
        // 最接近点：现行 20 原子里「为真个数」最多的评估点（前 60s 内与全史各取一个）
        const best = (lo, hi) => {
          let b = null;
          for (const e of r.evals) {
            if (e.age < lo || e.age > hi) continue;
            let n = 0; for (let a = 0; a < e.bits.length; a++) n += e.bits[a];
            if (!b || n > b.n) b = { n, e };
          }
          return b;
        };
        for (const [lo, hi] of [[0, 60], [0, 1e9]]) {
          const b = best(lo, hi);
          if (!b) continue;
          const fail = r.atomKeys.filter((k, a) => !b.e.bits[a]);
          const v = r.ser.vals[b.e.evalIdx == null ? r.evals.indexOf(b.e) : b.e.evalIdx];
          const vv = (k) => { const i = R.VAL_KEYS.indexOf(k); return v && v[i] != null ? v[i] : 'null'; };
          console.log(`     最接近点[龄${lo}~${hi === 1e9 ? '∞' : hi}]：龄 ${b.e.age.toFixed(1)}s 真子句 ${b.n}/${r.atomKeys.length}；不成立：${fail.join(',')}`);
          console.log(`        值：tps=${vv('tradesPerSecSinceLaunch')} gap16=${vv('blockGapLe1Pct16')} gap64=${vv('blockGapLe1Pct64')} density=${vv('bundleBlockDensityPct')} bundle2=${vv('bundle2WalletBnbSharePct')} firstBlk=${vv('firstBlockBuyShare')} blk=${vv('tradedBlkCount')} span=${vv('minMaxBlockSpan')} trades=${vv('sinceLaunchTrades')} cv=${vv('currentVsLaunchPct')} act=${vv('actTotalBnb')} lbc=${vv('launchBundleClusterSharePct')} famBuy=${vv('famousBuySharePct')} famHold=${vv('famousHoldSharePct')} famN=${vv('famousLifetimeBuyN')} top1=${vv('top1HolderSupplyPct')} top2=${vv('top2HolderCircPct')} devSelf=${vv('devSelfBuySupplyPct')} devHold=${vv('devHoldSupplyPct')} mcap=${vv('marketCap')}`);
        }
      }
    }
    const total = results.filter((x) => x.group === gname).length;
    console.log(`首中票数：${vers.map((v) => `${v}=${hitCount[v]}`).join('  ')}  / ${total}`);
  }
  // --group ALL 才写 replay-labels.json（下游 t02/t14/t17 读它）；单组运行落 replay-labels-<组>.json 防覆盖全量结果
  const outFile = GROUP === 'ALL' ? 'replay-labels.json' : `replay-labels-${GROUP}.json`;
  fs.writeFileSync(path.join(OUT_DIR, outFile), JSON.stringify(results));
  console.log(`\n写出 ${path.join(OUT_DIR, outFile)}（${results.length} 票，${((Date.now() - t0) / 1000).toFixed(1)}s）`);
}
function loadNewAddrs() { return L.readJsonlGz('members.jsonl.gz').filter((m) => m.collection_id.startsWith('afd3c34f')).map((m) => m.token_address); }
main().catch((e) => { console.error('FATAL', e.stack || e.message); process.exit(1); });
