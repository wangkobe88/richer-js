// t22：T313 A2 臂两窗「金狗召回归因」（本地零 DB）——窗内金狗（快照最高涨幅 ≥500%、窗内出生）逐只对 A2 臂成交集：
//   已买（做市类型首买 / 其它类型首买）｜未买 → 用 FA 重放归因：全程无密集节奏（PT118 不成立）/ 有节奏但 A2 形状规则不满足
//   （记录最接近那一刻还差哪条）/ 重放 A2 曾成立但引擎没买（需人工看信号）。集合 68 票同口径。
// 用法：node scripts/mm-shape-study/t22-golden-recall.cjs
const fs = require('fs');
const path = require('path');
const L = require('./lib.cjs');
const R = require('./replay-lib.cjs');
const OUT = path.join(L.DATA_DIR, 'out');
const MM = 'market_maker_rhythm_pit';
const lines = (f, pre) => fs.readFileSync(path.join(OUT, f), 'utf8').split('\n').filter((l) => l.startsWith(pre)).map((l) => JSON.parse(l.slice(pre.length)));
const tokens = new Map();
for (const r of [...lines('t313-tokens-stage1.txt', 'TOKENS_RESULT='), ...lines('t313-tokens-stage2.txt', 'TOKENS_RESULT=')]) tokens.set(r.exp.slice(0, 8), new Map(r.tokens.map((t) => [t.a, t])));
const SNarr = JSON.parse(fs.readFileSync(path.join(OUT, 'snap-new.json')));
const SN = new Map(SNarr.map((f) => [f.addr, f]));
const members = L.readJsonlGz('members.jsonl.gz');
const noteBy = new Map(members.filter((m) => m.collection_id.startsWith('afd3c34f')).map((m) => [m.token_address, (m.note || '').slice(0, 16)]));
const symOf = (a) => { const t = (tokens.get('5ca952eb') || new Map()).get(a); return (t && t.sym) || ''; };
const SETS = [
  ['w1', '507b87ae', 'a086efe1', Date.parse('2026-12-05T03:19:14Z'), Date.parse('2026-12-06T15:19:14Z')],
  ['w2', 'e45d8e90', '6900e5f5', Date.parse('2026-12-06T15:19:14Z'), Date.parse('2026-12-08T03:19:14Z')],
  ['集合 68', '5ca952eb', 'a890427c', null, null],
];
const NAME = { age3: '票龄≥3', actOrCheap: '成交额≥3.75∨价≤100', actGe2_5: '成交额≥2.5', tps: '每秒≥1.5笔', gap16: '近期块间隔占比≥85', bundle2: '同块双钱包占比≥60', lbc: '开盘簇≤40', cvGe80: '价格≥80%', cvLe600: '价格≤600%', blkCntGe8: '有交易块数≥8', span: '块跨度≥8' };

(async () => {
  await R.initRosters(); R.ensureEvaluator();
  const neo = L.loadNewEra();
  let tot = { g: 0, mm: 0, other: 0, noRhythm: 0, shape: 0, replayOnly: 0 };
  for (const [tag, arm8, base8, S, E] of SETS) {
    const A = tokens.get(arm8); const B = tokens.get(base8);
    const scope = S ? SNarr.filter((f) => f.bornMs >= S && f.bornMs < E) : SNarr.filter((f) => noteBy.has(f.addr));
    const gold = scope.filter((f) => f.mx >= 500);
    const mm = gold.filter((f) => A.has(f.addr) && A.get(f.addr).firstType === MM);
    const other = gold.filter((f) => A.has(f.addr) && A.get(f.addr).firstType !== MM);
    const baseBought = gold.filter((f) => B.has(f.addr));
    console.log(`\n━━━━ ${tag}：金狗 ${gold.length} 只｜A2 臂买到 ${mm.length + other.length}（做市类型首买 ${mm.length}、其它类型首买 ${other.length}）｜基线买到 ${baseBought.length}｜做市类型买到的金狗盈亏 ${mm.map((f) => A.get(f.addr).pnl.toFixed(3)).join(' ')}`);
    const miss = gold.filter((f) => !A.has(f.addr));
    const cat = { noRhythm: [], shape: {}, replayOnly: [] };
    for (const f of miss) {
      const rows = neo.ticksByToken.get(f.addr); const c = neo.createByAddr.get(f.addr);
      if (!rows || !rows.length || !c) { cat.replayOnly.push(f.addr); continue; }
      const rep = R.replayToken({ addr: f.addr, meta: R.metaFromCreate(c.platform, c.payload || {}, c.block_time), ticksAsc: rows }, { series: false, evals: true });
      if (!rep.firstHit.PT118) { cat.noRhythm.push(f.addr); continue; }
      // 有节奏：在各评估点上数 A2 十个子句里不成立的个数，取最少的那一帧
      let best = null;
      for (const e of rep.evals) {
        if (S && (rep.bornMs + e.age * 1000 > E)) break;
        const fail = rep.atomKeys.filter((k, i) => ['age3', 'actGe2_5', 'tps', 'gap16', 'bundle2', 'lbc', 'cvGe80', 'cvLe600', 'blkCntGe8', 'span'].includes(k) && !e.bits[i]);
        if (!fail.length) { best = { fail: [], age: e.age }; break; }
        if (!best || fail.length < best.fail.length) best = { fail, age: e.age };
      }
      if (best.fail.length === 0) cat.replayOnly.push(f.addr); else (cat.shape[best.fail.map((k) => NAME[k]).join('+')] = cat.shape[best.fail.map((k) => NAME[k]).join('+')] || []).push(`${f.addr.slice(0, 8)}`);
    }
    console.log(`  未买到 ${miss.length} 只：全程无密集节奏 ${cat.noRhythm.length}｜有节奏但 A2 形状规则不满足 ${Object.values(cat.shape).reduce((s, v) => s + v.length, 0)}｜重放 A2 曾成立但引擎没买 ${cat.replayOnly.length}`);
    for (const [k, v] of Object.entries(cat.shape).sort((a, b) => b[1].length - a[1].length)) console.log(`     差：${k} ×${v.length}`);
    if (cat.replayOnly.length) console.log('     ⚠重放成立引擎未买：' + cat.replayOnly.map((a) => a.slice(0, 10)).join(' '));
    tot.g += gold.length; tot.mm += mm.length; tot.other += other.length; tot.noRhythm += cat.noRhythm.length; tot.shape += Object.values(cat.shape).reduce((s, v) => s + v.length, 0); tot.replayOnly += cat.replayOnly.length;
  }
  console.log(`\n合计：金狗 ${tot.g}｜做市类型首买 ${tot.mm}｜其它类型首买 ${tot.other}｜未买：无密集节奏 ${tot.noRhythm}、形状规则不满足 ${tot.shape}、重放成立引擎未买 ${tot.replayOnly}`);
})().catch((e) => { console.error('FATAL', e.stack || e.message); process.exit(1); });
