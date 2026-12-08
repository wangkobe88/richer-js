// t21：T313 A2 臂做市买点的静态切分（本地零 DB）——两个 36h 窗 + 金狗集合里做市类型首买的每一票：
//   做市回合盈亏（引擎官方 FIFO，来自 tmp-t313-tokens.cjs）× 买点时刻的因子（tmp-t313-mmsnap.cjs 的触发快照 /
//   因子门层「只算不拦」命中 / 活跃度档位）× 本地 FA 重放补出的「旧买点过滤子句」取值（首块占比、早熟窗、famous、集中度、dev、庄无钱门）。
// ⚠静态切分：只看「买点那一帧子句真/假」的两边盈亏，不建模推迟触发、触发预算与换点——只定方向，不作落刀依据。
// 用法：node scripts/mm-shape-study/t21-mm-rounds-static.cjs
const fs = require('fs');
const path = require('path');
const L = require('./lib.cjs');
const R = require('./replay-lib.cjs');
const OUT = path.join(L.DATA_DIR, 'out');
const MM = 'market_maker_rhythm_pit';
const TOKEN_FILES = ['t313-tokens-stage1.txt', 't313-tokens-stage2.txt'];
const snapLines = (f, pre) => fs.readFileSync(path.join(OUT, f), 'utf8').split('\n').filter((l) => l.startsWith(pre)).map((l) => JSON.parse(l.slice(pre.length)));
const tokens = new Map();
for (const f of TOKEN_FILES) for (const r of snapLines(f, 'TOKENS_RESULT=')) tokens.set(r.exp.slice(0, 8), r.tokens);
const snaps = new Map();
for (const r of snapLines('t313-mmsnap.txt', 'MMSNAP_RESULT=')) snaps.set(r.exp.slice(0, 8), r.rows);
const SETS = [
  ['集合 68（A2）', ['5ca952eb']],
  ['w1（A2）', ['507b87ae']],
  ['w2（A2）', ['e45d8e90']],
  ['两窗合计', ['507b87ae', 'e45d8e90']],
];
const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
const stat = (rows) => ({ n: rows.length, w: rows.filter((r) => r.pnl > 0).length, pnl: rows.reduce((s, r) => s + r.pnl, 0) });
const line = (label, rows) => console.log(`  ${label.padEnd(30)} ${String(rows.length).padStart(3)} 票 ${String(rows.filter((r) => r.pnl > 0).length).padStart(2)} 胜 金狗 ${String(rows.filter((r) => r.g).length).padStart(2)}｜${f4(rows.reduce((s, r) => s + r.pnl, 0)).padStart(9)} B`);

(async () => {
  await R.initRosters();
  R.ensureEvaluator();
  const neo = L.loadNewEra();
  const SNM = new Map(JSON.parse(fs.readFileSync(path.join(OUT, 'snap-new.json'))).map((f) => [f.addr, f]));
  const all = new Map(); // exp8 → rows
  for (const [exp8, rows] of snaps) {
    const tk = new Map((tokens.get(exp8) || []).map((t) => [t.a, t]));
    const out = [];
    for (const s of rows) {
      const t = tk.get(s.a);
      if (!t) continue;
      const mmRounds = t.rounds.filter((r) => r.type === MM);
      const rowsTick = neo.ticksByToken.get(s.a);
      const c = neo.createByAddr.get(s.a);
      if (!rowsTick || !rowsTick.length || !c) { out.push({ a: s.a, sym: s.sym, pnl: mmRounds.reduce((x, r) => x + r.pnl, 0), g: ((SNM.get(s.a) || {}).mx || -1) >= 500, snap: s.snap, fp: s.fpRawHits, af: s.afAct, old: null }); continue; }
      const meta = R.metaFromCreate(c.platform, c.payload || {}, c.block_time);
      const rep = R.replayToken({ addr: s.a, meta, ticksAsc: rowsTick }, { series: true, evals: false });
      const bornMs = rep.bornMs;
      const atAge = (Date.parse(s.at) - bornMs) / 1000;
      let idx = -1;
      for (let i = 0; i < rep.ser.age.length; i++) { if (rep.ser.age[i] <= atAge + 1e-6) idx = i; else break; }
      let old = null;
      if (idx >= 0) {
        const v = rep.ser.vals[idx]; const g = (k) => v[R.VAL_KEYS.indexOf(k)];
        const num = (k) => { const x = g(k); return x == null || Number.isNaN(x) ? null : x; };
        const old3 = num('devSelfBuySupplyPct'); const old3h = num('devHoldSupplyPct');
        old = {
          firstBlk: num('firstBlockBuyShare') != null && num('firstBlockBuyShare') < 0.25,
          early: num('sinceLaunchTrades') != null && num('sinceLaunchTrades') <= 80 && num('tradedBlkCount') != null && num('tradedBlkCount') <= 20,
          fam: num('famousBuySharePct') != null && num('famousBuySharePct') <= 20 && num('famousHoldSharePct') != null && num('famousHoldSharePct') <= 15,
          famOrCheap: num('famousLifetimeBuyN') != null && num('famousLifetimeBuyN') >= 1 || (num('currentVsLaunchPct') != null && num('currentVsLaunchPct') <= 100),
          top: num('top1HolderSupplyPct') != null && num('top1HolderSupplyPct') <= 15 && num('top2HolderCircPct') != null && num('top2HolderCircPct') <= 40,
          dev: old3 == null || old3 < 7.5 || old3h == null || old3h <= 0,
          rich: num('actTotalBnb') != null && num('actTotalBnb') >= 3.75 || (num('currentVsLaunchPct') != null && num('currentVsLaunchPct') <= 100),
          v: { cv: num('currentVsLaunchPct'), age: rep.ser.age[idx], trades: num('sinceLaunchTrades'), blk: num('tradedBlkCount'), firstBlk: num('firstBlockBuyShare'), famB: num('famousBuySharePct'), famH: num('famousHoldSharePct'), famN: num('famousLifetimeBuyN'), top1: num('top1HolderSupplyPct'), top2: num('top2HolderCircPct'), devS: old3, devH: old3h, act: num('actTotalBnb'), b2: num('bundle2WalletBnbSharePct') },
        };
      }
      out.push({ a: s.a, sym: s.sym, pnl: mmRounds.reduce((x, r) => x + r.pnl, 0), nRounds: mmRounds.length, g: ((SNM.get(s.a) || {}).mx || -1) >= 500, snap: s.snap, fp: s.fpRawHits, af: s.afAct, afSbw: s.afSbw, old });
    }
    all.set(exp8, out);
  }
  for (const [name, exps] of SETS) {
    const rows = exps.flatMap((e) => all.get(e) || []);
    console.log(`\n━━━━ ${name}：做市类型买点 ${rows.length} 个｜${rows.filter((r) => r.pnl > 0).length} 胜｜做市回合净额 ${f4(rows.reduce((s, r) => s + r.pnl, 0))} B`);
    const bucket = (label, fn, order) => {
      const g = rows.reduce((h, r) => { const k = fn(r); (h[k] = h[k] || []).push(r); return h; }, {});
      for (const k of order.filter((k) => g[k])) line(`${label} ${k}`, g[k]);
    };
    bucket('买点价格', (r) => { const cv = r.snap.currentVsLaunchPct; return cv == null ? '缺' : cv <= 100 ? '80~100%' : cv <= 150 ? '100~150%' : cv <= 300 ? '150~300%' : '300~600%'; }, ['80~100%', '100~150%', '150~300%', '300~600%', '缺']);
    bucket('买点票龄', (r) => { const a = r.snap.tokenAgeSec; return a == null ? '缺' : a < 10 ? '<10s' : a < 20 ? '10~20s' : a < 40 ? '20~40s' : '≥40s'; }, ['<10s', '10~20s', '20~40s', '≥40s', '缺']);
    bucket('活跃度门 AF3 档位', (r) => String(r.af), ['high', 'mid', 'low', 'ultra', 'null']);
    bucket('买点近10s成交额', (r) => { const x = r.snap.actTotalBnb; return x == null ? '缺' : x < 3.75 ? '<3.75B' : x < 7.5 ? '3.75~7.5B' : '≥7.5B'; }, ['<3.75B', '3.75~7.5B', '≥7.5B', '缺']);
    bucket('同块双钱包 BNB 占比', (r) => { const x = r.snap.bundle2WalletBnbSharePct; return x == null ? '缺' : x < 75 ? '60~75' : x < 90 ? '75~90' : '≥90'; }, ['60~75', '75~90', '≥90', '缺']);
    bucket('开盘捆绑簇占比', (r) => { const x = r.snap.launchBundleClusterSharePct; return x == null ? '缺' : x < 10 ? '<10' : x < 25 ? '10~25' : '25~40'; }, ['<10', '10~25', '25~40', '缺']);
    bucket('涨速=价格÷票龄', (r) => { const cv = r.snap.currentVsLaunchPct; const a = r.snap.tokenAgeSec; if (cv == null || !a) return '缺'; const v = cv / a; return v < 5 ? '<5%/s' : v < 15 ? '5~15%/s' : v >= 30 ? '≥30%/s' : '15~30%/s'; }, ['<5%/s', '5~15%/s', '15~30%/s', '≥30%/s', '缺']);
    const CLAUSES = [['firstBlk', '首块占比 <0.25'], ['early', '早熟窗 ≤80 笔 ∧ ≤20 块'], ['rich', '庄无钱门 act≥3.75 ∨ 价≤100'], ['fam', 'famous 双占比 ≤20/≤15'], ['famOrCheap', 'famous 买过 ∨ 价≤100'], ['top', 'top1≤15 ∧ top2≤40'], ['dev', 'dev 自买未清仓（放行臂）']];
    console.log('  —— 旧买点过滤子句（买点帧取值；「真」=该子句会留下这批票，「假」=会被它砍掉）');
    for (const [k, label] of CLAUSES) {
      const yes = rows.filter((r) => r.old && r.old[k]); const no = rows.filter((r) => r.old && !r.old[k]);
      console.log(`  ${label.padEnd(30)} 真 ${String(yes.length).padStart(3)} 票 ${String(yes.filter((r) => r.pnl > 0).length).padStart(2)} 胜 金狗 ${String(yes.filter((r) => r.g).length).padStart(2)} ${f4(yes.reduce((s, r) => s + r.pnl, 0)).padStart(9)} B ｜假 ${String(no.length).padStart(3)} 票 ${String(no.filter((r) => r.pnl > 0).length).padStart(2)} 胜 金狗 ${String(no.filter((r) => r.g).length).padStart(2)} ${f4(no.reduce((s, r) => s + r.pnl, 0)).padStart(9)} B`);
    }
    const allOld = rows.filter((r) => r.old && r.old.firstBlk && r.old.early && r.old.rich && r.old.fam && r.old.famOrCheap && r.old.top && r.old.dev);
    line('  全部旧子句都真（≈只删密度的 A0）', allOld);
    // 「买点帧门」语义的组合（买点那一帧判、拒了不再买=无推迟）：在识别层换口径的触发时刻叠加若干过滤
    if (process.argv.includes('--combos') && name === '两窗合计') {
      const ok = (r) => r.old && r.old.v.cv != null;
      const G = {
        '首块占比<0.25': (r) => r.old.firstBlk,
        '价格≥100%': (r) => r.old.v.cv >= 100,
        '价格≥150%': (r) => r.old.v.cv >= 150,
        '首块占比<0.25 ∧ 价格≥100%': (r) => r.old.firstBlk && r.old.v.cv >= 100,
        '首块占比<0.25 ∧ 价格≥150%': (r) => r.old.firstBlk && r.old.v.cv >= 150,
        '首块占比<0.25 ∧ 集中度 top1/top2': (r) => r.old.firstBlk && r.old.top,
        '首块占比<0.25 ∧ famous 双占比': (r) => r.old.firstBlk && r.old.fam,
        '首块占比<0.25 ∧ dev 放行': (r) => r.old.firstBlk && r.old.dev,
        '首块占比<0.25 ∧ 价格≥100% ∧ 集中度': (r) => r.old.firstBlk && r.old.v.cv >= 100 && r.old.top,
      };
      console.log('  —— 买点帧门语义（触发时刻判、拒=不买；静态，不建模被拒后别的类型会不会再买）');
      line('不设门（识别层换口径原样）', rows.filter(ok));
      for (const [k, fn] of Object.entries(G)) line('门：' + k, rows.filter((r) => ok(r) && fn(r)));
    }
    const noEarly = rows.filter((r) => r.old && !r.old.early); const yesEarly = rows.filter((r) => r.old && r.old.early);
    console.log(`  （早熟窗两边的大赢票〔做市回合 ≥ +0.15 B〕：窗内 ${yesEarly.filter((r) => r.pnl >= 0.15).length} 张｜窗外 ${noEarly.filter((r) => r.pnl >= 0.15).length} 张）`);
    // 因子门层「只算不拦」的命中臂
    const arms = new Map();
    for (const r of rows) for (const a of r.fp || []) { if (!arms.has(a)) arms.set(a, []); arms.get(a).push(r); }
    console.log('  —— 因子门层在买点帧的命中臂（做市类型 policy 全豁免=算了不拦；每臂一行=命中票的盈亏）');
    for (const [a, rs] of [...arms.entries()].sort((x, y) => y[1].length - x[1].length).slice(0, 14)) line(`臂 ${a}`, rs);
    line('无任何臂命中', rows.filter((r) => !(r.fp || []).length));
  }
})().catch((e) => { console.error('FATAL', e.stack || e.message); process.exit(1); });
