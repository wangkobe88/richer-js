// BP8：FA 键 bundle2WalletBnbSharePct（同块 ≥2 钱包买入块的买额占比）的「只数大额钱包」口径——
//   2026-12-10 用户：「原来的策略是『同块 ≥2 钱包一起买的占累计买额 ≥92%』……如果在这个块里将小额过滤掉后只有一个钱包，
//   那么这个块可能可以不算同块大于等于 2 钱包了」。raw = 现行口径（只看买入额 >=0.01 的买单）；bigV1 = 「≥2 钱包」只数买入额 >=0.09 的钱包（分母不变）。
//   ① 复算校验：raw 对引擎落库的 fire 快照值；② raw 与 bigV1 的差别（多少个「≥2 钱包块」靠小额买单凑成第二个钱包）；③ 两种口径下的候选 C 效果
const { WINNAME, DATA, f4, f1, shape } = require('./blib.js');
const { DATA: A } = require('./lib.js');
const auditOf = new Map(); for (const w of ['w1', 'w2', 'coll']) for (const x of A[w]) if (x.exec) auditOf.set(x.id, x);
const R = {}; for (const w of ['w1', 'w2', 'coll']) R[w] = DATA[w].filter((r) => r.type === 'market_maker_regular_pit').map((r) => ({ r, a: auditOf.get(r.id), b: r.b2w }));
const st = (xs) => xs.length ? `${String(xs.length).padStart(3)} 回合 盈 ${String(xs.filter((x) => x.r.pnl > 0).length).padStart(2)} Σ ${f4(xs.reduce((s, x) => s + x.r.pnl, 0)).padStart(8)}` : '   0 回合                ';
const all = [...R.w1, ...R.w2, ...R.coll];
console.log('■ ① 复算校验（做市币已成交回合，三窗合计 ' + all.length + '）：复算 raw 对引擎 fire 快照 bundle2WalletBnbSharePct');
let same = 0, off = 0, nullSnap = 0; const diffs = [];
for (const x of all) { const s = x.a.tf.bundle2WalletBnbSharePct; if (typeof s !== 'number') { nullSnap++; continue; } if (Math.abs(s - x.b.raw) < 0.05) same++; else { off++; diffs.push([x.r.sym, s, x.b.raw, x.b.closedBlocks, x.a.tf.tradedBlkCount]); } }
console.log(`   一致 ${same}｜不一致 ${off}｜快照无值 ${nullSnap}`); for (const d of diffs.slice(0, 8)) console.log('   不一致：', JSON.stringify(d));
console.log('■ ② 「≥2 钱包块」里有多少是靠小额买单凑成第二个钱包的（已闭合买入块口径，三窗合计）');
let closed = 0, n2raw = 0, n2big = 0; for (const x of all) { closed += x.b.closedBlocks; n2raw += x.b.n2Raw; n2big += x.b.n2Big; }
console.log(`   已闭合买入块 ${closed} 个｜现行口径「≥2 钱包」块 ${n2raw} 个｜只数 >=0.09 的钱包后仍是「≥2 钱包」的 ${n2big} 个（${(100 - 100 * n2big / Math.max(1, n2raw)).toFixed(1)}% 的「≥2 钱包块」靠小额买单凑数）`);
const med = (a) => { const b = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); const m = b.length >> 1; return b.length ? (b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2) : NaN; };
for (const w of ['w1', 'w2', 'coll']) console.log(`   ${WINNAME[w]}：占比中位 raw ${f1(med(R[w].map((x) => x.b.raw)))}% → bigV1 ${f1(med(R[w].map((x) => x.b.bigV1)))}%｜bigV2 ${f1(med(R[w].map((x) => x.b.bigV2)))}%｜raw≥92 的 ${R[w].filter((x) => x.b.raw >= 92).length} 个 → bigV1≥92 的 ${R[w].filter((x) => x.b.bigV1 >= 92).length} 个`);
console.log('■ ③ 候选 C：同块双钱包占比 ≥ 线 —— 两种口径');
for (const [nm, key] of [['raw（现行口径）', 'raw'], ['bigV1（只数 >=0.09 的钱包）', 'bigV1'], ['bigV2（分子分母都只算 >=0.09 的买入额）', 'bigV2']]) {
    for (const X of [80, 85, 90, 92, 94, 96]) {
        const f = (x) => x.b[key] !== null && x.b[key] >= X;
        const a = R.w1.filter(f), b = R.w2.filter(f), c = R.coll.filter(f);
        console.log(`   ${nm.padEnd(22)} ≥${X}｜w1 ${st(a)}｜w2 ${st(b)}｜金狗 ${st(c)}｜两窗拿掉后 Δ ${f4(-(a.reduce((s, x) => s + x.r.pnl, 0) + b.reduce((s, x) => s + x.r.pnl, 0)))} 金狗 Δ ${f4(-c.reduce((s, x) => s + x.r.pnl, 0))}`);
    }
}
console.log('■ ④ 两种口径在 92 线上的交叉（两窗 + 金狗）');
const cr = (p, q) => all.filter((x) => (x.b.raw >= 92) === p && (x.b.bigV1 >= 92) === q);
for (const [p, q] of [[true, true], [true, false], [false, true], [false, false]]) { const g = cr(p, q); console.log(`   raw${p ? '≥' : '<'}92 ∧ bigV1${q ? '≥' : '<'}92：${st(g)}` + (p !== q ? '｜' + g.map((x) => `${x.r.sym}(${x.b.raw}→${x.b.bigV1})`).join(' ') : '')); }
