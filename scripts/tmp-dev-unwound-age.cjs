// 临时研究：dev_unwound 臂拦的票的「票龄 × 事后走势」分布（T313 续 xx 前奏）
// 读 mm-audit 产物，筛 xr=factor_gate_dev_unwound，看票龄（tf.tokenAgeSec）能否把误伤赢家/真对倒亏家分开
// 本地零 DB 零网络；MM_AUDIT_DIR 指定数据目录（缺省 8arms=PT148 八条臂基线）
'use strict';
const { DATA, WIN, WINNAME } = require('./mm-gate-audit/lib.js');

const rows = WIN.flatMap((w) => DATA[w].filter((r) => r.xr === 'factor_gate_dev_unwound'));
// 按票去重：同票多条只保留第一条（fire 最早），用首见顺序
const byTok = new Map();
for (const r of rows) { if (!byTok.has(r.a)) byTok.set(r.a, r); }
const uniq = [...byTok.values()];
const srt = [...uniq].sort((a, b) => a.tf.tokenAgeSec - b.tf.tokenAgeSec);

const f1 = (x) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(1) : '  NaN');
const short = (a) => a.slice(0, 8) + '…' + a.slice(-4);

console.log(`\n被 dev_unwound 拦：${rows.length} 条信号 / ${uniq.length} 张票（去重后）\n`);
console.log('逐票清单（按票龄升序）：');
console.log('票龄(s) | devSelf% | devHold% | 留存比 | +5min | +10min | 10m峰值 | 10m谷值 | 类型 | 地址');
for (const r of srt) {
  const self = r.tf.devSelfBuySupplyPct, hold = r.tf.devHoldSupplyPct;
  const ratio = self > 0 ? (hold / self * 100) : null;
  const oc = r.oc || {};
  console.log(
    `${String(Math.round(r.tf.tokenAgeSec)).padStart(7)} | ${String(self.toFixed(1)).padStart(7)} | ${String(hold.toFixed(1)).padStart(7)} | ` +
    `${ratio == null ? '   n/a' : String(Math.round(ratio) + '%').padStart(5)} | ${f1(oc.ret300).padStart(6)} | ${f1(oc.ret600).padStart(6)} | ` +
    `${f1(oc.max600).padStart(6)} | ${f1(oc.min600).padStart(6)} | ${String(r.type || '').slice(0, 14).padStart(14)} | ${short(r.a)}`
  );
}

// 票龄分桶：看票龄和走势的关系
console.log('\n===== 按票龄分桶（w1+w2+coll 合并）=====');
const buckets = [
  [0, 60, '0-60s'], [60, 120, '60-120s'], [120, 180, '120-180s'],
  [180, 300, '180-300s'], [300, Infinity, '>300s'],
];
for (const [lo, hi, label] of buckets) {
  const g = srt.filter((r) => r.tf.tokenAgeSec >= lo && r.tf.tokenAgeSec < hi);
  if (!g.length) continue;
  const ret300 = g.reduce((s, r) => s + (r.oc.ret300 || 0), 0) / g.length;
  const max600 = g.reduce((s, r) => s + (r.oc.max600 || 0), 0) / g.length;
  const pos = g.filter((r) => (r.oc.ret300 || 0) > 0).length;
  const big50 = g.filter((r) => (r.oc.max600 || 0) >= 50).length;
  const big100 = g.filter((r) => (r.oc.max600 || 0) >= 100).length;
  console.log(
    `${label.padEnd(9)} ${String(g.length).padStart(3)} 票｜+5min均值 ${f1(ret300).padStart(7)}%｜10m峰值均值 ${f1(max600).padStart(7)}%｜` +
    `+5min为正 ${pos}/${g.length}｜10m涨≥50% ${big50}｜≥100% ${big100}`
  );
}

// 分隔线敏感性：票龄阈值 N，票龄>N 放行 / ≤N 仍拦，各组的走势构成
console.log('\n===== 分隔线敏感性（票龄 > N 放行，≤ N 仍拦；+5min 假设盈亏=Σ0.2×ret300/100，静态偏乐观）=====');
console.log('   N   | 放行票 | 放行+5min均值 | 放行为正 | 放行≥50% | 放行hyp300 | 仍拦票 | 仍拦+5min均值 | 仍拦hyp300');
for (const N of [120, 135, 140, 150, 160, 180, 200, 240, 300]) {
  const pass = srt.filter((r) => r.tf.tokenAgeSec > N);
  const hold = srt.filter((r) => r.tf.tokenAgeSec <= N);
  const m = (g) => (g.length ? g.reduce((s, r) => s + (r.oc.ret300 || 0), 0) / g.length : 0);
  const hyp = (g) => g.reduce((s, r) => s + 0.2 * (r.oc.ret300 || 0) / 100, 0);
  const pos = (g) => g.filter((r) => (r.oc.ret300 || 0) > 0).length;
  const big = (g) => g.filter((r) => (r.oc.max600 || 0) >= 50).length;
  console.log(
    `${String(N).padStart(5)} | ${String(pass.length).padStart(5)}  | ${f1(m(pass)).padStart(12)} | ${String(pos(pass)).padStart(4)}/${pass.length} | ` +
    `${String(big(pass)).padStart(6)} | ${String(hyp(pass).toFixed(3)).padStart(8)} B | ${String(hold.length).padStart(5)} | ${f1(m(hold)).padStart(12)} | ${String(hyp(hold).toFixed(3)).padStart(8)} B`
  );
}

// 留存比维度（用户「无论清仓还是持仓多少」）：看两个分支各自的票龄分布
console.log('\n===== 按留存比分（devHold/devSelf）=====');
const branches = [
  [0, 1, '已清仓 ≤1%'], [1, 50, '中间 1~50%'], [50, Infinity, '留存 ≥50%'],
];
for (const [lo, hi, label] of branches) {
  const g = srt.filter((r) => {
    const self = r.tf.devSelfBuySupplyPct, hold = r.tf.devHoldSupplyPct;
    const ratio = self > 0 ? hold / self * 100 : null;
    return ratio != null && ratio >= lo && ratio < hi;
  });
  if (!g.length) { console.log(`${label.padEnd(12)} 0 票`); continue; }
  const ages = g.map((r) => Math.round(r.tf.tokenAgeSec));
  const pos = g.filter((r) => (r.oc.ret300 || 0) > 0).length;
  const big50 = g.filter((r) => (r.oc.max600 || 0) >= 50).length;
  console.log(
    `${label.padEnd(12)} ${String(g.length).padStart(3)} 票｜票龄 [${Math.min(...ages)},${Math.max(...ages)}]｜+5min为正 ${pos}/${g.length}｜10m涨≥50% ${big50}`
  );
}
