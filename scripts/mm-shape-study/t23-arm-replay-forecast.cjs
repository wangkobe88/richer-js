// t23：对拍臂的重放预估（本地零 DB）——某个判据变体在金狗集合 68 与两个 36h 窗上的触发面，
//   并与基准变体（缺省 V_ID2_BAND_SHAPE = 识别层换口径）逐票对比：还命中的里有多少买点被推迟、多少不再命中。
//   按块重放 = 与引擎「首次全部子句成立的那一帧触发」同语义，所以重放首中 ≈ 引擎的做市买点（被塞单门拦 / 被别的腿先买的除外）。
// 用法：node scripts/mm-shape-study/t23-arm-replay-forecast.cjs <变体键> [<变体键> ...]     （变体键 = replay-lib.cjs VARIANT_ATOMS 的键）
const fs = require('fs');
const path = require('path');
const L = require('./lib.cjs');
const OUT = path.join(L.DATA_DIR, 'out');
const U = JSON.parse(fs.readFileSync(path.join(OUT, 'universe-replay.json')));
const UM = new Map(U.map((u) => [u.addr, u]));
const SN = new Map(JSON.parse(fs.readFileSync(path.join(OUT, 'snap-new.json'))).map((f) => [f.addr, f]));
const members = L.readJsonlGz('members.jsonl.gz').filter((m) => m.collection_id.startsWith('afd3c34f'));
const sym = new Map(members.map((m) => [m.token_address, (m.token_meta.payload && m.token_meta.payload.symbol) || '']));
const mmLabel = new Set(members.filter((m) => /做市/.test(m.note || '')).map((m) => m.token_address));
const BASE = 'V_ID2_BAND_SHAPE';
const VARIANTS = [BASE, ...process.argv.slice(2)];
if (VARIANTS.length < 2) { console.error('用法：node scripts/mm-shape-study/t23-arm-replay-forecast.cjs <变体键> [...]'); process.exit(1); }
for (const v of VARIANTS) if (!UM.values().next().value.firstHit.hasOwnProperty(v)) { console.error('重放结果里没有变体 ' + v + '——先在 replay-lib.cjs VARIANT_ATOMS 里加上并重跑 universe-replay.cjs'); process.exit(1); }
const med = (a) => { const b = a.filter((x) => x != null && Number.isFinite(x)).sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : NaN; };
const f1 = (x) => (Number.isNaN(x) ? '—' : x.toFixed(1));
const g = (u) => ((SN.get(u.addr) || {}).mx || -1) >= 500;
const inWinHit = (u, v, E) => u.firstHit[v] && (u.bornMs + u.firstHit[v].age * 1000) <= E ? u.firstHit[v] : null;

console.log('== 金狗集合 68：变体 | 命中 | 其中做市标签 | 首中龄中位 | 首中价中位');
for (const v of VARIANTS) {
  const h = members.filter((m) => UM.get(m.token_address) && UM.get(m.token_address).firstHit[v]);
  const hv = h.map((m) => UM.get(m.token_address).firstHit[v]);
  console.log(`   ${v.replace('V_', '').padEnd(16)} | ${String(h.length).padStart(3)} | ${String(h.filter((m) => mmLabel.has(m.token_address)).length).padStart(3)} | ${f1(med(hv.map((x) => x.age)))}s | +${f1(med(hv.map((x) => x.cv)))}%`);
}
for (const v of VARIANTS.slice(1)) {
  const lost = members.filter((m) => mmLabel.has(m.token_address) && UM.get(m.token_address).firstHit[BASE] && !UM.get(m.token_address).firstHit[v]);
  const gained = members.filter((m) => mmLabel.has(m.token_address) && !UM.get(m.token_address).firstHit[BASE] && UM.get(m.token_address).firstHit[v]);
  console.log(`   ${v} 相对基准少认的做市标签票（${lost.length}）：${lost.map((m) => sym.get(m.token_address)).join(' / ') || '无'}${gained.length ? `｜多认：${gained.map((m) => sym.get(m.token_address)).join(' / ')}` : ''}`);
}
for (const [tag, s, e] of [['w1', '2026-12-05T03:19:14Z', '2026-12-06T15:19:14Z'], ['w2', '2026-12-06T15:19:14Z', '2026-12-08T03:19:14Z']]) {
  const S = Date.parse(s); const E = Date.parse(e);
  const inWin = U.filter((u) => u.bornMs >= S && u.bornMs < E);
  console.log(`== ${tag}：` + VARIANTS.map((v) => { const h = inWin.filter((u) => inWinHit(u, v, E)); return `${v.replace('V_', '')} ${h.length}（金狗 ${h.filter(g).length}）`; }).join(' ｜ '));
  const base = inWin.filter((u) => inWinHit(u, BASE, E));
  for (const v of VARIANTS.slice(1)) {
    const both = base.filter((u) => inWinHit(u, v, E));
    const cut = base.filter((u) => !inWinHit(u, v, E));
    const delayed = both.filter((u) => inWinHit(u, v, E).age > inWinHit(u, BASE, E).age + 0.01);
    console.log(`   ${v}：基准命中 ${base.length}（金狗 ${base.filter(g).length}）→ 仍命中 ${both.length}（金狗 ${both.filter(g).length}；买点推迟 ${delayed.length} 张，推迟中位 ${f1(med(delayed.map((u) => inWinHit(u, v, E).age - inWinHit(u, BASE, E).age)))}s、首中价变化中位 ${f1(med(delayed.map((u) => inWinHit(u, v, E).cv - inWinHit(u, BASE, E).cv)))}pt）｜不再命中 ${cut.length}（金狗 ${cut.filter(g).length}）`);
  }
}
