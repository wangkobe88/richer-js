#!/usr/bin/env node
// T315：某实验全部「成交」的卖出信号（182 跑，只读；只选互不重名的键）——用来看新腿的持仓是被哪条卖腿卖掉的。
// 输出：SELLS=<json> 行：每条 { a, at, leg（腿标签）, type（卖出点位类型）, profit（信号时刻浮盈 %）, sid（腿 id）}
// 用法：cd <工作树> && RJ_ROOT=<工作树> node scripts/tmp-t315-selllegs.cjs <expId>   → logs/t315-sells-<exp 前 8 位>.txt（OUT 环境变量可改路径）
'use strict';
const path = require('path');
const fs = require('fs');
const ROOT = process.env.RJ_ROOT || path.join(__dirname, '..');
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config', '.env') });
const { dbManager } = require(path.join(ROOT, 'src', 'services', 'dbManager.js'));
(async () => {
  const db = dbManager.getClient();
  const EXP = process.argv[2];
  if (!EXP) { console.error('用法：node tmp-t315-selllegs.cjs <expId>'); process.exit(2); }
  const rows = [];
  for (let off = 0; ; off += 1000) {
    const r = await db.from('strategy_signals')
      .select('token_address,created_at,reason,metadata->sellPointType->>type,metadata->trendFactors->profitPercent,metadata->strategyId')
      .eq('experiment_id', EXP).eq('signal_type', 'SELL').eq('executed', true).order('id').range(off, off + 999);
    if (r.error) throw new Error(r.error.message);
    rows.push(...r.data);
    if (r.data.length < 1000) break;
  }
  const out = rows.map((x) => ({ a: x.token_address, at: x.created_at, leg: x.reason, type: x.type, profit: x.profitPercent == null ? null : Number(x.profitPercent), sid: x.strategyId }));
  // 直接写文件：大输出经管道（| grep）会在 64KB 处被截断（2026-12-09 实犯：65537 字节、JSON 断在中间）
  const OUT = process.env.OUT || path.join(ROOT, 'logs', 't315-sells-' + EXP.slice(0, 8) + '.txt');
  fs.writeFileSync(OUT, 'SELLS=' + JSON.stringify(out) + '\n');
  console.log('成交卖出信号 ' + out.length + ' 条 → ' + OUT + '（' + fs.statSync(OUT).size + ' 字节）');
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.stack || e.message); process.exit(1); });
