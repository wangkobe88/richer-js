#!/usr/bin/env node
/**
 * T265 续二·取样批次对照（一次性 tmp 脚本；182 跑，只读）：同一批票（scripts/tmp-t265-open-batch.cjs 的取样清单，
 * 每批 20 张）在旧 / 新两个实验里的盈亏与出场腿并排——用户「开一下新的回测实验的同一批代币的信号页面，我对照一下」
 * （2026-11-30）。出场缩写：断流 / A=下跌止损A / B=下跌止损B / F=下跌止损F / 尖刺 / 止盈100 / 毕业①② / 硬止损。
 * 用法：node scripts/tmp-t265b-batch-compare.cjs <旧实验id> <新实验id> <批号 1~5>
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(process.cwd(), 'config/.env') });
const [OLD, NEW, BATCH] = process.argv.slice(2);
const b = Number(BATCH);
if (!OLD || !NEW || !(b >= 1 && b <= 5)) { console.error('用法：<旧实验id> <新实验id> <批号 1~5>'); process.exit(2); }
// 票清单与批序=开页工具的 SAMPLE（单一来源，防止对照的票和打开的票不是同一批）
const opener = require('fs').readFileSync(path.join(__dirname, 'tmp-t265-open-batch.cjs'), 'utf8');
const m = /const SAMPLE = (\[[\s\S]*?\]);/.exec(opener);
if (!m) { console.error('取不到 tmp-t265-open-batch.cjs 的 SAMPLE'); process.exit(2); }
const list = JSON.parse(m[1]).slice((b - 1) * 20, b * 20);
const NAME = {
  sell_0_0: '断流', sell_1_1: '做市破位', sell_2_1: 'A', sell_3_1: 'B', sell_4_2: '硬止损', sell_5_3: '毕业①', sell_6_5: '尖刺', sell_7_7: '止盈100', sell_8_8: '毕业②', sell_9_1: 'F',
  graduationSell: '毕业全清', force_sell: '强平', stopLossPrice: '引擎止损', stopLossTime: '引擎时间止损',
};
(async () => {
  const { dbManager } = require(path.join(process.cwd(), 'src/services/dbManager'));
  const c = await dbManager.getClient();
  const addrs = list.map((x) => x.addr);
  async function load(exp) {
    const t = await c.from('trades').select('token_address, trade_direction, input_amount, output_amount, success, signal_id, created_at').eq('experiment_id', exp).in('token_address', addrs);
    if (t.error) throw new Error(t.error.message);
    const s = await c.from('strategy_signals').select('id, token_address, executed, metadata, created_at').eq('experiment_id', exp).eq('action', 'sell').in('token_address', addrs);
    if (s.error) throw new Error(s.error.message);
    const sig = new Map();
    for (const r of s.data) sig.set(r.id, r);
    const per = {};
    for (const tr of t.data) {
      if (tr.success !== true) continue;
      const a = tr.token_address.toLowerCase();
      const P = per[a] = per[a] || { buy: 0, sell: 0, sells: [] };
      if (tr.trade_direction === 'buy') P.buy += Number(tr.input_amount);
      else {
        P.sell += Number(tr.output_amount);
        const sg = tr.signal_id ? sig.get(tr.signal_id) : null;
        const id = sg ? (sg.metadata && sg.metadata.strategyId) : (tr.metadata && tr.metadata.signalId) || null;
        P.sells.push({ ts: tr.created_at, id: id || (sg ? '(无腿id)' : 'force_sell') });
      }
    }
    for (const P of Object.values(per)) {
      P.pnl = P.sell - P.buy;
      P.sells.sort((x, y) => x.ts.localeCompare(y.ts));
      const seq = [];
      for (const s of P.sells) { const n = NAME[s.id] || s.id; const last = seq[seq.length - 1]; if (last && last.n === n) last.c++; else seq.push({ n, c: 1 }); }
      P.seq = seq.map((x) => (x.c > 1 ? `${x.n}×${x.c}` : x.n)).join('→') || '(无卖出)';
    }
    return per;
  }
  const [o, n] = await Promise.all([load(OLD), load(NEW)]);
  const f = (v) => (v == null ? '   —    ' : (v >= 0 ? '+' : '') + v.toFixed(4));
  console.log(' #  票               旧基线盈亏  出场            | 新基线盈亏  出场            | 差');
  let so = 0; let sn = 0; let changed = 0;
  list.forEach((x, i) => {
    const a = x.addr.toLowerCase(); const po = o[a]; const pn = n[a];
    so += po ? po.pnl : 0; sn += pn ? pn.pnl : 0;
    const d = (pn && po) ? pn.pnl - po.pnl : NaN;
    const ch = !po || !pn || Math.abs(d) > 1e-9 || po.seq !== pn.seq; if (ch) changed++;
    console.log(`${String(i + 1).padStart(2)}  ${x.sym.slice(0, 14).padEnd(14)}  ${po ? f(po.pnl) : '   (未买) '}  ${(po ? po.seq : '').padEnd(14)} | ${pn ? f(pn.pnl) : '   (未买) '}  ${(pn ? pn.seq : '').padEnd(14)} | ${ch ? f(d) : '   不变'}`);
  });
  console.log(`批 ${b} 合计  旧 ${f(so)} B ｜ 新 ${f(sn)} B ｜ 差 ${f(sn - so)} B ｜ 20 张里 ${changed} 张有变化`);
  process.exit(0);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
