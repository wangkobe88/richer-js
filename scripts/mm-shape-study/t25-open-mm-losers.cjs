// t25：把某个（些）实验里「做市类型首买」的票按做市回合盈亏升序排队，取最亏的 N 张，生成信号页链接并（--open）在 Chrome 里逐张打开。
//   链接 = http://localhost:3010/experiment/<实验id>/signals#token=<地址>（本地 3010 须在跑）。
//   开法按 [[cd-review-open-signal-tabs]]：一条链接一次调用、显式 Chrome、每 5 张歇 6 秒（进程内 Atomics.wait，不起 sleep）。
// 用法：node scripts/mm-shape-study/t25-open-mm-losers.cjs --exp <前8>=<全id>[,<前8>=<全id>...] --n 20 [--skip 0] [--tag <名>] [--open]
//   数据 = logs/mmstudy-data/out/t313-tokens-stage*.txt（tmp-t313-tokens.cjs 的逐票采集）；清单落 data/type-study/out/open-tabs/<tag>-{rows.json,urls.txt}
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const L = require('./lib.cjs');
const OUT = path.join(L.DATA_DIR, 'out');
const MM = 'market_maker_rhythm_pit';
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const EXPS = String(arg('--exp', '')).split(',').map((s) => s.trim()).filter(Boolean).map((s) => { const [p, id] = s.split('='); if (!/^[0-9a-f]{8}$/.test(p) || !/^[0-9a-f-]{36}$/.test(id || '')) throw new Error('--exp 形状=<前8>=<全id>，收到 ' + s); return { p, id }; });
const N = Number(arg('--n', 20)); const SKIP = Number(arg('--skip', 0)); const TAG = arg('--tag', 'mm-losers'); const OPEN = argv.includes('--open');
if (!EXPS.length) { console.error('用法见文件头'); process.exit(1); }

const rows = [];
for (const f of fs.readdirSync(OUT).filter((x) => /^t313-tokens-stage.*\.txt$/.test(x))) {
  for (const l of fs.readFileSync(path.join(OUT, f), 'utf8').split('\n')) {
    if (!l.startsWith('TOKENS_RESULT=')) continue;
    const r = JSON.parse(l.slice('TOKENS_RESULT='.length));
    const e = EXPS.find((x) => r.exp.startsWith(x.p));
    if (!e) continue;
    for (const t of r.tokens) {
      if (t.firstType !== MM) continue;
      const mr = t.rounds.filter((x) => x.type === MM);
      rows.push({ exp: e.id, exp8: e.p, a: t.a, sym: t.sym, mmPnl: mr.reduce((s, x) => s + x.pnl, 0), mmRoi: mr.length ? mr[0].roi : null, nRounds: t.rounds.length, tokenPnl: t.pnl, firstAt: t.firstAt });
    }
  }
}
for (const e of EXPS) if (!rows.some((r) => r.exp8 === e.p)) throw new Error('实验 ' + e.p + ' 在采集文件里没有做市类型首买的票（或没采集）');
rows.sort((x, y) => x.mmPnl - y.mmPnl || (String(x.firstAt) < String(y.firstAt) ? -1 : 1));
const picked = rows.slice(SKIP, SKIP + N);
if (picked.length < N) console.error(`⚠ 池里只有 ${rows.length} 张做市首买票，取不足 ${N} 张（实际 ${picked.length}）`);
const dir = path.join(__dirname, '..', '..', 'data', 'type-study', 'out', 'open-tabs');
fs.mkdirSync(dir, { recursive: true });
const urls = picked.map((r) => `http://localhost:3010/experiment/${r.exp}/signals#token=${r.a}`);
// 自检：条数 / 地址唯一 / 地址形状 / 升序 / 链接前缀
if (new Set(picked.map((r) => r.a)).size !== picked.length) throw new Error('地址有重复');
if (picked.some((r) => !/^0x[0-9a-f]{40}$/.test(r.a))) throw new Error('地址形状不对');
for (let i = 1; i < picked.length; i++) if (picked[i].mmPnl < picked[i - 1].mmPnl) throw new Error('不是升序');
fs.writeFileSync(path.join(dir, `${TAG}-rows.json`), JSON.stringify({ exps: EXPS, pool: rows.length, skip: SKIP, rows: picked }, null, 1));
fs.writeFileSync(path.join(dir, `${TAG}-urls.txt`), urls.join('\n') + '\n');
const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
console.log(`池=${rows.length} 张做市首买票（${EXPS.map((e) => e.p).join(' + ')}），按做市回合盈亏升序取第 ${SKIP + 1}~${SKIP + picked.length} 名；合计 ${f4(picked.reduce((s, r) => s + r.mmPnl, 0))} B`);
console.log('名次 | 窗 | 代号 | 地址 | 做市回合盈亏(B) | 收益率 | 首买时刻(UTC) | 该票全部回合');
picked.forEach((r, i) => console.log(`${String(SKIP + i + 1).padStart(2)} | ${r.exp8} | ${r.sym || r.a.slice(0, 8)} | ${r.a} | ${f4(r.mmPnl)} | ${r.mmRoi == null ? '—' : r.mmRoi + '%'} | ${String(r.firstAt).slice(5, 19)} | ${r.tokenPnl >= 0 ? '+' : ''}${r.tokenPnl.toFixed(4)}（${r.nRounds}）`));
console.log(`清单：${path.join(dir, `${TAG}-rows.json`)}｜${path.join(dir, `${TAG}-urls.txt`)}`);

if (OPEN) {
  const start = new Date().toISOString().replace(/\.\d+Z$/, '.000Z');
  console.log(`OPEN_START_UTC=${start}`);
  for (let i = 0; i < urls.length; i++) {
    const r = spawnSync('open', ['-a', 'Google Chrome', urls[i]], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`open 失败（第 ${i + 1} 张 ${picked[i].sym}）：${r.stderr}`);
    if ((i + 1) % 5 === 0 && i + 1 < urls.length) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 6000);
  }
  console.log(`已逐张打开 ${urls.length} 个标签（标签顺序=上表从上到下）`);
}
