// t19：T313 A 臂对拍结果对账（本地零 DB）——读 tmp-t313-collect.cjs 的输出，与标签 / 形态分类 / 重放首中逐票对账
// 用法：node scripts/mm-shape-study/t19-ab-results.cjs <collect 输出文件> [coll|win]
const fs = require('fs');
const path = require('path');
const L = require('./lib.cjs');
const OUT = path.join(L.DATA_DIR, 'out');
const MODE = process.argv[3] || 'coll';
const MM = 'market_maker_rhythm_pit';
const members = L.readJsonlGz('members.jsonl.gz');
const col68 = members.filter((m) => m.collection_id.startsWith('afd3c34f'));
const noteBy = new Map(col68.map((m) => [m.token_address, m.note || '']));
const symBy = new Map(members.map((m) => [m.token_address, (m.token_meta.payload && m.token_meta.payload.symbol) || '']));
const SHAPE = new Set(['0x1e655ebf97a4b8077baa82a4e560fd4031ab7777', '0x5e2d4b9ad7282558364220369320cab425a07777', '0x659e7ea146b430c79306158302a26ee3c62a7777', '0xfb637553b4bd25632d58f45553b8cce4d2d37777']);
const mmLabel = new Set(col68.filter((m) => /做市/.test(m.note || '')).map((m) => m.token_address));
const SNarr = JSON.parse(fs.readFileSync(path.join(OUT, 'snap-new.json')));
const SN = new Map(SNarr.map((f) => [f.addr, f]));
const U = new Map(JSON.parse(fs.readFileSync(path.join(OUT, 'universe-replay.json'))).map((u) => [u.addr, u]));
const lab = JSON.parse(fs.readFileSync(path.join(OUT, 'replay-labels.json')));
const labBy = new Map(lab.map((x) => [x.addr, x]));
const clsOf = (a) => { // 形态四类（t17 同款规则）
  const x = labBy.get(a); const s = SN.get(a); if (!x || !s) return '';
  const h = x.firstHit.PT118; const n60 = (s.ages[60] || {}).n || 0;
  if (!h) { const f50 = Object.keys(s.ages).map(Number).filter((A) => s.ages[A].cv != null && s.ages[A].cv >= 50).sort((p, q) => p - q)[0]; return f50 == null || f50 >= 600 ? '④' : '③'; }
  if (h.age <= 10 && n60 >= 60) return '①'; if (h.age <= 10) return '③'; return '②';
};
const lines = fs.readFileSync(process.argv[2], 'utf8').split('\n').filter((l) => l.startsWith('COLLECT_RESULT='));
const res = lines.map((l) => JSON.parse(l.slice('COLLECT_RESULT='.length)));

if (MODE === 'coll') {
  for (const r of res) {
    const exec = new Set(r.mmExecutedTokens);
    const in68 = [...exec].filter((a) => noteBy.has(a));
    console.log(`\n━━ 实验 ${r.exp.slice(0, 8)}：BUY 信号 ${r.buySignalRows} 行｜成交过的 token ${r.tokensBoughtAny}｜做市类型成交 ${r.mmExecutedTokens.length}（其中 68 集合内 ${in68.length}/68，做市标签 ${[...exec].filter((a) => mmLabel.has(a)).length}/29，形态相似 ${[...exec].filter((a) => SHAPE.has(a)).length}/4）`);
    console.log('  首买类型分布：', JSON.stringify(r.byFirstType));
    if (r.mmSignalNotExecuted.length) console.log('  做市信号被拦/未成交：', r.mmSignalNotExecuted.map((x) => `${symBy.get(x.a) || x.a.slice(0, 8)}(${x.why.join('|')})`).join(' / '));
    if (r.mmBoughtThenOtherType.length) console.log('  ⚠做市买过但首买是别的类型：', r.mmBoughtThenOtherType.map((x) => `${symBy.get(x.a) || x.a.slice(0, 8)}→${x.firstType}`).join(' / '));
    const miss = col68.filter((m) => !exec.has(m.token_address) && mmLabel.has(m.token_address));
    const groups = { '无做市信号': [], '有做市信号被拦': [], '做市买过但首买是别的类型(不可能,做市先触发了?)': [] };
    for (const m of miss) {
      const a = m.token_address;
      const blocked = r.mmSignalNotExecuted.find((x) => x.a === a);
      (blocked ? groups['有做市信号被拦'] : groups['无做市信号']).push(`${symBy.get(a)}${clsOf(a)}(重放 a2=${U.get(a) && U.get(a).firstHit.V_ID2_BAND_SHAPE ? U.get(a).firstHit.V_ID2_BAND_SHAPE.age + 's' : '未中'})`);
    }
    for (const [k, v] of Object.entries(groups)) if (v.length) console.log(`  做市标签未召回·${k}（${v.length}）：${v.join(' / ')}`);
    const extra = r.mmExecutedTokens.filter((a) => !mmLabel.has(a) && !SHAPE.has(a));
    if (extra.length) console.log('  做市类型额外买到的非做市标签票：', extra.map((a) => `${symBy.get(a) || a.slice(0, 8)}${noteBy.has(a) ? '(68内:' + (noteBy.get(a) || '无备注').slice(0, 14) + ')' : '(68外)'}`).join(' / '));
  }
} else {
  for (const r of res) {
    const exec = r.mmExecutedTokens;
    const g = exec.filter((a) => (SN.get(a) || {}).mx >= 500);
    console.log(`\n━━ 实验 ${r.exp.slice(0, 8)}：BUY 信号 ${r.buySignalRows} 行｜成交过的 token ${r.tokensBoughtAny}｜做市类型成交 ${exec.length}（其中快照内最高涨幅 ≥500% 的 ${g.length}）`);
    console.log('  首买类型分布：', JSON.stringify(r.byFirstType));
    console.log('  做市成交票最高涨幅分布：', exec.map((a) => { const m = (SN.get(a) || {}).mx; return m == null ? 'x' : m >= 500 ? '≥500' : m >= 200 ? '200~500' : m >= 100 ? '100~200' : m >= 50 ? '50~100' : '<50'; }).reduce((h, k) => { h[k] = (h[k] || 0) + 1; return h; }, {}), '快照外:', exec.filter((a) => !SN.has(a)).length);
  }
}
