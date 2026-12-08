// t24：两个对拍臂逐票比较（本地零 DB）——同一条链上后一臂相对前一臂（如 B1 对 A2）在每个窗上：
//   做市类型买点集合的「同时刻仍买 / 买点推迟 / 不再买 / 新增」，各自的金狗数与做市回合盈亏；整体与金狗召回。
// 用法：node scripts/mm-shape-study/t24-arm-vs-arm.cjs <tokens 文件,逗号分隔> <窗标签> <前一臂 expId前8> <后一臂 expId前8> [<窗标签2> <X2> <Y2> ...]
//        窗标签 = w1 | w2 | coll（决定金狗范围：w1/w2 取窗内出生，coll 取 68 集合）
const fs = require('fs');
const path = require('path');
const L = require('./lib.cjs');
const OUT = path.join(L.DATA_DIR, 'out');
const MM = 'market_maker_rhythm_pit';
const files = process.argv[2].split(',').map((f) => f.trim()).filter(Boolean);
const lines = files.flatMap((f) => fs.readFileSync(path.join(OUT, f), 'utf8').split('\n').filter((l) => l.startsWith('TOKENS_RESULT=')).map((l) => JSON.parse(l.slice('TOKENS_RESULT='.length))));
const byPrefix = new Map(lines.map((r) => [r.exp.slice(0, 8), r.tokens]));
const members = L.readJsonlGz('members.jsonl.gz');
const col68 = new Set(members.filter((m) => m.collection_id.startsWith('afd3c34f')).map((m) => m.token_address));
const mmLabel = new Set(members.filter((m) => m.collection_id.startsWith('afd3c34f') && /做市/.test(m.note || '')).map((m) => m.token_address));
const SNarr = JSON.parse(fs.readFileSync(path.join(OUT, 'snap-new.json')));
const SN = new Map(SNarr.map((f) => [f.addr, f]));
const isG = (a) => (SN.get(a) || {}).mx >= 500;
const WIN = { w1: ['2026-12-05T03:19:14Z', '2026-12-06T15:19:14Z'], w2: ['2026-12-06T15:19:14Z', '2026-12-08T03:19:14Z'] };
const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
const med = (a) => { const b = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : NaN; };
const mmPnl = (t) => t.rounds.filter((r) => r.type === MM).reduce((s, r) => s + r.pnl, 0);
const row = (label, T) => console.log(`     ${label.padEnd(26)} ${String(T.length).padStart(3)} 票 ${String(T.filter((t) => t.pnl > 0).length).padStart(2)} 胜 金狗 ${String(T.filter((t) => isG(t.a)).length).padStart(2)}｜整票 ${f4(sum(T, (t) => t.pnl))} B｜做市回合 ${f4(sum(T, mmPnl))} B`);

const args = process.argv.slice(3);
for (let i = 0; i + 2 < args.length; i += 3) {
  const [tag, X8, Y8] = [args[i], args[i + 1], args[i + 2]];
  const X = byPrefix.get(X8); const Y = byPrefix.get(Y8);
  if (!X || !Y) throw new Error('缺实验：' + [X8, Y8].filter((p) => !byPrefix.has(p)).join(','));
  const xm = new Map(X.filter((t) => t.firstType === MM).map((t) => [t.a, t]));
  const ym = new Map(Y.filter((t) => t.firstType === MM).map((t) => [t.a, t]));
  console.log(`\n━━━━ ${tag}：${X8}（前）对 ${Y8}（后）`);
  console.log(`  整体：前 ${X.length} 票 ${X.filter((t) => t.pnl > 0).length} 胜 ${f4(sum(X, (t) => t.pnl))} B → 后 ${Y.length} 票 ${Y.filter((t) => t.pnl > 0).length} 胜 ${f4(sum(Y, (t) => t.pnl))} B（Δ ${f4(sum(Y, (t) => t.pnl) - sum(X, (t) => t.pnl))}）`);
  const gold = WIN[tag] ? SNarr.filter((f) => f.bornMs >= Date.parse(WIN[tag][0]) && f.bornMs < Date.parse(WIN[tag][1]) && isG(f.addr)) : SNarr.filter((f) => col68.has(f.addr) && isG(f.addr));
  const bx = new Map(X.map((t) => [t.a, t])); const by = new Map(Y.map((t) => [t.a, t]));
  console.log(`  金狗范围 ${gold.length} 只：前买到 ${gold.filter((f) => bx.has(f.addr)).length}（做市 ${gold.filter((f) => xm.has(f.addr)).length}）→ 后买到 ${gold.filter((f) => by.has(f.addr)).length}（做市 ${gold.filter((f) => ym.has(f.addr)).length}）${tag === 'coll' ? `｜做市标签 29：前 ${[...mmLabel].filter((a) => xm.has(a)).length} → 后 ${[...mmLabel].filter((a) => ym.has(a)).length}` : ''}`);
  console.log('  —— 做市类型买点集合');
  const both = [...xm.keys()].filter((a) => ym.has(a));
  const same = both.filter((a) => xm.get(a).firstAt === ym.get(a).firstAt);
  const delayed = both.filter((a) => xm.get(a).firstAt !== ym.get(a).firstAt);
  const dropped = [...xm.keys()].filter((a) => !ym.has(a));
  const added = [...ym.keys()].filter((a) => !xm.has(a));
  row('前臂做市买点（全部）', [...xm.values()]);
  row('后臂做市买点（全部）', [...ym.values()]);
  row('同时刻仍买', same.map((a) => xm.get(a)));
  row('买点推迟（前臂口径）', delayed.map((a) => xm.get(a)));
  row('买点推迟（后臂实买）', delayed.map((a) => ym.get(a)));
  if (delayed.length) {
    const dt = delayed.map((a) => (Date.parse(ym.get(a).firstAt) - Date.parse(xm.get(a).firstAt)) / 1000);
    console.log(`       推迟 ${delayed.length} 张：推迟中位 ${med(dt)}s（最小 ${Math.min(...dt)}s 最大 ${Math.max(...dt)}s）；这些票做市回合盈亏 前 ${f4(sum(delayed, (a) => mmPnl(xm.get(a))))} → 后 ${f4(sum(delayed, (a) => mmPnl(ym.get(a))))}`);
  }
  row('不再买（被新子句挡掉）', dropped.map((a) => xm.get(a)));
  if (dropped.length) console.log(`       挡掉的票里做市回合为负的 ${dropped.filter((a) => mmPnl(xm.get(a)) < 0).length} 张 ${f4(sum(dropped.filter((a) => mmPnl(xm.get(a)) < 0), (a) => mmPnl(xm.get(a))))} B，为正的 ${dropped.filter((a) => mmPnl(xm.get(a)) > 0).length} 张 ${f4(sum(dropped.filter((a) => mmPnl(xm.get(a)) > 0), (a) => mmPnl(xm.get(a))))} B；挡掉的金狗：${dropped.filter((a) => isG(a)).map((a) => xm.get(a).sym || a.slice(0, 8)).join(' / ') || '无'}`);
  row('新增的做市买点', added.map((a) => ym.get(a)));
  if (added.length) console.log('       新增：' + added.map((a) => `${ym.get(a).sym || a.slice(0, 8)}(前臂首买=${bx.get(a) ? bx.get(a).firstType.slice(0, 10) : '未买'})`).join(' / '));
  // 其它类型：整票盈亏变化（回补/换类型）
  const others = Y.filter((t) => t.firstType !== MM);
  const changed = others.filter((t) => bx.has(t.a) && (bx.get(t.a).pnl !== t.pnl || bx.get(t.a).firstAt !== t.firstAt));
  const gone = X.filter((t) => !by.has(t.a));
  if (changed.length || gone.length) console.log(`  非做市票：盈亏或首买时刻变了 ${changed.length} 张（整票 Δ ${f4(sum(changed, (t) => t.pnl - bx.get(t.a).pnl))} B）｜前臂有后臂没有 ${gone.length} 张（前臂 ${f4(sum(gone, (t) => t.pnl))} B）`);
}
