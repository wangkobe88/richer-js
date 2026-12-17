#!/usr/bin/env node
// T336 续 对拍结果对比：t336bp-{c3,hot15,off}-w48-{1,2,3} vs t336-arm-w48-{1,2,3}
// 只读；输出各臂逐窗 stats + 合计 + Δ；以及 arm 里 bundlePumpExit 成交次数（确认生效）
'use strict';
const path = require('path');
const ROOT = process.env.RJ_ROOT || path.join(__dirname, '..');
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config', '.env') });
const { dbManager } = require(path.join(ROOT, 'src', 'services', 'dbManager.js'));

(async () => {
  const sb = dbManager.getClient();
  const names = [
    't336-arm-w48-1', 't336-arm-w48-2', 't336-arm-w48-3',
    't336bp-c3-w48-1', 't336bp-c3-w48-2', 't336bp-c3-w48-3',
    't336bp-hot15-w48-1', 't336bp-hot15-w48-2', 't336bp-hot15-w48-3',
    't336bp-off-w48-1', 't336bp-off-w48-2', 't336bp-off-w48-3',
  ];
  const { data: exps, error } = await sb.from('experiments').select('id,experiment_name,stats,status').in('experiment_name', names);
  if (error) throw error;
  const byName = Object.fromEntries((exps || []).map((e) => [e.experiment_name, e]));
  const fmt = (s) => `${s.tokenCount} 票 / 胜率 ${s.winRate.toFixed(2)}% / 净 ${s.bnbChange.toFixed(4)} B / ROI ${s.totalReturn.toFixed(2)}%`;
  const sum = (xs) => {
    const tok = xs.reduce((a, s) => a + s.tokenCount, 0);
    const win = xs.reduce((a, s) => a + s.profitCount, 0);
    const net = xs.reduce((a, s) => a + s.bnbChange, 0);
    const spent = xs.reduce((a, s) => a + s.totalSpent, 0);
    return { tok, win, net, spent, wr: win / tok * 100, roi: net / spent * 100 };
  };
  const groups = {
    base: [1, 2, 3].map((w) => byName['t336-arm-w48-' + w]?.stats),
    c3: [1, 2, 3].map((w) => byName['t336bp-c3-w48-' + w]?.stats),
    hot15: [1, 2, 3].map((w) => byName['t336bp-hot15-w48-' + w]?.stats),
    off: [1, 2, 3].map((w) => byName['t336bp-off-w48-' + w]?.stats),
  };
  for (const [g, xs] of Object.entries(groups)) {
    if (xs.some((x) => !x)) { console.log(g, '缺 stats（未跑完？）'); continue; }
    const s = sum(xs);
    console.log(`\n=== ${g} === 合计 ${s.tok} 票 / 胜率 ${s.wr.toFixed(2)}% / 净 ${s.net.toFixed(4)} B / ROI ${s.roi.toFixed(2)}%`);
    xs.forEach((x, i) => console.log(`  w48-${i + 1}: ${fmt(x)}`));
    if (g !== 'base') {
      const b = sum(groups.base);
      console.log(`  Δ vs base: 票 ${s.tok - b.tok} / 胜率 ${(s.wr - b.wr).toFixed(2)}pt / 净 ${(s.net - b.net).toFixed(4)} B / ROI ${(s.roi - b.roi).toFixed(2)}pt`);
      xs.forEach((x, i) => {
        const bx = groups.base[i];
        console.log(`    w48-${i + 1}: 票 ${x.tokenCount - bx.tokenCount} / 净 ${(x.bnbChange - bx.bnbChange).toFixed(4)} B / ROI ${(x.totalReturn - bx.totalReturn).toFixed(2)}pt`);
      });
    }
  }
  // arm 里 bundlePumpExit 成交次数 / 卖信号数
  for (const nm of names) {
    const e = byName[nm];
    if (!e) continue;
    let nExec = 0, nSig = 0;
    for (let off = 0; ; off += 500) {
      const r = await sb.from('strategy_signals')
        .select('id,executed,reason')
        .eq('experiment_id', e.id).eq('signal_type', 'SELL').ilike('reason', '%捆绑拉盘%')
        .order('id').range(off, off + 499);
      if (r.error) throw r.error;
      nSig += r.data.length;
      nExec += r.data.filter((x) => x.executed === true).length;
      if (r.data.length < 500) break;
    }
    console.log(`  [leg] ${nm}: 捆绑拉盘 SEG 信号 ${nSig}（成交 ${nExec}） status=${e.status}`);
  }
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.stack || e.message); process.exit(1); });
