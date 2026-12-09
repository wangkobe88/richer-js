#!/usr/bin/env node
// T315：P24 成交回合的买后价格路径（182 跑，只读；每票一个单票时间范围查询）。
// 用途：看「好票有没有被卖在低点」——买入后 60s / 5min / 30min 内相对买点价的最高 / 最低，以及见顶时刻。
// 输入：IN 环境变量（缺省 /tmp/t315-path-in.json）= [{ a, win, at(P24 信号 created_at) }]
// 输出：PATH=<json> 行：每票 { a, win, n, base（买点价 BNB）, max60, max300, max1800, min60, min300, min1800, atMax300, atMax1800, end300, end1800 }
//   base = 信号时刻（含）之前的最后一笔可靠价；各值为相对 base 的涨跌 %；atMax* = 见顶距买入的秒数
// 用法：cd <工作树> && RJ_ROOT=<工作树> node scripts/tmp-t315-path.cjs     → /tmp/t315-path-out.txt（OUT 环境变量可改路径）
'use strict';
const path = require('path');
const fs = require('fs');
const ROOT = process.env.RJ_ROOT || path.join(__dirname, '..');
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config', '.env') });
const { dbManager } = require(path.join(ROOT, 'src', 'services', 'dbManager.js'));
const num = (v) => (v == null ? null : Number(v));
const r1 = (v) => +v.toFixed(1);
const WIN = [60, 300, 1800];

(async () => {
  const db = dbManager.getClient();
  const IN = JSON.parse(fs.readFileSync(process.env.IN || '/tmp/t315-path-in.json', 'utf8'));
  const out = [];
  let done = 0, capped = 0;
  for (const t of IN) {
    const at = Date.parse(t.at);
    const from = new Date(at - 130 * 1000).toISOString(), to = new Date(at + 1810 * 1000).toISOString();
    const r = await db.from('wss_price_ticks')
      .select('block_time,block_number,log_index,price_bnb,price_outlier')
      .eq('token_address', t.a).gte('block_time', from).lte('block_time', to).limit(6000);
    if (r.error) throw new Error('ticks：' + r.error.message);
    const ticks = r.data.map((x) => ({ bn: x.block_number, li: x.log_index, p: num(x.price_bnb), ok: x.price_outlier === false, chain: Date.parse(x.block_time) }))
      .sort((a, b) => a.bn - b.bn || a.li - b.li);
    if (r.data.length >= 6000) capped++;
    const baseTick = [...ticks].reverse().find((k) => k.ok && k.p && k.chain <= at);
    const row = { a: t.a, win: t.win, n: ticks.length };
    if (!baseTick) { out.push(row); continue; }
    const base = baseTick.p;
    row.base = base;
    for (const W of WIN) {
      let hi = -Infinity, lo = Infinity, hiAt = null, last = null;
      for (const k of ticks) {
        if (!k.ok || !k.p || k.chain <= at) continue;
        const dt = (k.chain - at) / 1000;
        if (dt > W) break;
        if (k.p > hi) { hi = k.p; hiAt = r1(dt); }
        if (k.p < lo) lo = k.p;
        last = k.p;
      }
      row['max' + W] = hi > -Infinity ? r1((hi / base - 1) * 100) : null;
      row['min' + W] = lo < Infinity ? r1((lo / base - 1) * 100) : null;
      row['end' + W] = last ? r1((last / base - 1) * 100) : null;
      if (W !== 60) row['atMax' + W] = hiAt;
    }
    out.push(row);
    if (++done % 100 === 0) console.error('进度 ' + done + '/' + IN.length);
  }
  // 直接写文件：大输出经管道会在 64KB 处被截断（2026-12-09 实犯）
  const OUTP = process.env.OUT || '/tmp/t315-path-out.txt';
  fs.writeFileSync(OUTP, 'PATH=' + JSON.stringify(out) + '\n');
  console.error('完成 ' + out.length + '｜触顶 6000 行上限 ' + capped);
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.stack || e.message); process.exit(1); });
