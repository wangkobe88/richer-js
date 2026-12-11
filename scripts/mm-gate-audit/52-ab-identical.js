// 52：两个实验「逐票逐位相同」核对（输入同 50 / 51：tmp-noconv-tokens.cjs 的输出，各取对应窗口的那一行）
//   用法：node scripts/mm-gate-audit/52-ab-identical.js <甲输出> <乙输出> [窗口名,…]
//   对每一行：票集合（地址）、每票盈亏、首买时刻、首买类型逐项比对；不同则逐票列出。退出码 1 = 有差异。
//   典型用途：落地提交 vs 已验证的对拍提交（代码重构 / 修实时侧缺陷之后，回测结果必须不变）。
'use strict';
const fs = require('fs');
const load = (f) => fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.includes('TOKENS_RESULT=')).map((l) => JSON.parse(l.slice(l.indexOf('TOKENS_RESULT=') + 14)));
const A = load(process.argv[2]), B = load(process.argv[3]);
const NAME = (process.argv[4] || '窗口').split(',');
const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
let bad = 0;
for (let k = 0; k < Math.min(A.length, B.length); k++) {
  const a = A[k], b = B[k];
  const ma = new Map(a.tokens.map((t) => [t.a, t])), mb = new Map(b.tokens.map((t) => [t.a, t]));
  const onlyA = a.tokens.filter((t) => !mb.has(t.a)), onlyB = b.tokens.filter((t) => !ma.has(t.a));
  const diff = [];
  for (const [addr, ta] of ma) {
    const tb = mb.get(addr); if (!tb) continue;
    if (Math.abs(tb.pnl - ta.pnl) > 1e-9) diff.push(`${ta.sym || addr} ${addr}｜盈亏 ${f4(ta.pnl)} vs ${f4(tb.pnl)}`);
    else if (tb.firstAt !== ta.firstAt || tb.firstType !== ta.firstType) diff.push(`${ta.sym || addr} ${addr}｜首买 ${ta.firstAt} ${ta.firstType} vs ${tb.firstAt} ${tb.firstType}`);
  }
  const ok = onlyA.length === 0 && onlyB.length === 0 && diff.length === 0;
  if (!ok) bad++;
  console.log(`\n=== ${NAME[k] || k} ===\n甲 ${a.exp.slice(0, 8)} ${a.tokens.length} 票 ${f4(a.tokens.reduce((s, t) => s + t.pnl, 0))} B｜乙 ${b.exp.slice(0, 8)} ${b.tokens.length} 票 ${f4(b.tokens.reduce((s, t) => s + t.pnl, 0))} B → ${ok ? 'IDENTICAL（逐票逐位相同）' : 'DIFF'}`);
  if (!ok) {
    console.log(`  只在甲 ${onlyA.length} 张：${onlyA.slice(0, 20).map((t) => `${t.sym || t.a} ${f4(t.pnl)}`).join('；')}`);
    console.log(`  只在乙 ${onlyB.length} 张：${onlyB.slice(0, 20).map((t) => `${t.sym || t.a} ${f4(t.pnl)}`).join('；')}`);
    console.log(`  两边都买但有变化 ${diff.length} 张：${diff.slice(0, 30).join('；')}`);
  }
}
if (A.length !== B.length) { console.log(`⚠行数不同：甲 ${A.length} / 乙 ${B.length}`); bad++; }
console.log(bad ? `AB_IDENTICAL_FAIL ${bad}` : 'AB_IDENTICAL_OK');
process.exitCode = bad ? 1 : 0;
