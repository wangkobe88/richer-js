#!/usr/bin/env node
// T315：某实验里某票的买信号逐条（时间序）——对照两臂同一票的门链差异用。182 跑，只读。
// PostgREST select 只取互不重名的键（表列 reason 与 factorCheck.reason / buyPoint.reason 同名；
// actFrontGate.status 与 buyPoint.status 同名——同名键互相覆盖，后者胜）：腿标签取表列 reason，
// 因子拒因不取、看 gateLayer.primary；活跃度门只取 path；买点门取 status。
// 用法：node scripts/tmp-t315-sigs.cjs <expId> <tokenAddress> [<tokenAddress> ...]
//       放在仓库外运行：cd <工作树> && RJ_ROOT=<工作树> node /tmp/tmp-t315-sigs.cjs <expId> <tokenAddress>
'use strict';
const path = require('path');
const ROOT = process.env.RJ_ROOT || path.join(__dirname, '..');
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config', '.env') });
const { dbManager } = require(path.join(ROOT, 'src', 'services', 'dbManager.js'));

(async () => {
  const db = dbManager.getClient();
  const [EXP, ...TOKENS] = process.argv.slice(2);
  if (!EXP || !TOKENS.length) { console.error('用法：node tmp-t315-sigs.cjs <expId> <tokenAddress>...'); process.exit(2); }
  for (const tok of TOKENS) {
    const r = await db.from('strategy_signals')
      .select('created_at,executed,reason,metadata->signalGate->>legId,metadata->pointType->>type,metadata->gateLayer->primary,metadata->factorCheck->pass,metadata->actFrontGate->path,metadata->buyPoint->status')
      .eq('experiment_id', EXP).eq('action', 'buy').eq('token_address', tok).order('created_at').limit(60);
    if (r.error) { console.error('ERR', r.error.message); process.exit(1); }
    console.log(`\n[${EXP.slice(0, 8)}] ${tok} 买信号 ${r.data.length} 条`);
    for (const x of r.data) {
      const p = x.primary && x.primary.code ? `${x.primary.code}@${x.primary.gate || '?'}` : '-';
      console.log(`  ${x.created_at}  ${x.executed ? '✅成交' : '✗未成交'}  ${String(x.legId).padEnd(12)} ${String(x.type).padEnd(26)} ${String(x.reason || '').slice(0, 22).padEnd(22)} primary=${p} fp=${x.pass == null ? '-' : x.pass} af=${x.path || '-'} bp=${x.status}`);
    }
  }
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.stack || e.message); process.exit(1); });
