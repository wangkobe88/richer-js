#!/usr/bin/env node
// T315：某实验里「点位类型 = early_liquidity_entry」买信号的门链状态分布（按信号条数 / 按票去重）。
// ⚠ 按类型筛会把「P24 发出、但被前序类型先认领」的信号漏掉——腿级归因一律用 scripts/tmp-t315-p24.cjs（按 signalGate.legId）。
// PostgREST select 坑：返回对象的键 = 路径末段名，**同名键互相覆盖**（后者胜）——
//   表列 reason 与 factorCheck.reason / buyPoint.reason 同名；actFrontGate.status 与 buyPoint.status 同名。
//   首版把三者都选进来，打印的「fp 拒因」其实是买点门的 reason、「af 状态」其实是买点门的 status（主拒 primary.code 不受影响）。
//   现行：只选互不重名的键。
// 用法：node scripts/tmp-t315-gates.cjs <expId>
//       放在仓库外运行：cd <工作树> && RJ_ROOT=<工作树> node /tmp/tmp-t315-gates.cjs <expId>
'use strict';
const path = require('path');
const ROOT = process.env.RJ_ROOT || path.join(__dirname, '..');
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config', '.env') });
const { dbManager } = require(path.join(ROOT, 'src', 'services', 'dbManager.js'));
(async () => {
  const db = dbManager.getClient();
  const EXP = process.argv[2];
  if (!EXP) { console.error('用法：node tmp-t315-gates.cjs <expId>'); process.exit(2); }
  const rows = [];
  for (let off = 0; ; off += 1000) {
    const r = await db.from('strategy_signals')
      .select('token_address,executed,metadata->pointType->>type,metadata->gateLayer->primary,metadata->factorCheck->pass,metadata->factorCheck->reason,metadata->actFrontGate->path,metadata->buyPoint->status')
      .eq('experiment_id', EXP).eq('action', 'buy').order('id').range(off, off + 999);
    if (r.error) { console.error('ERR', r.error.message); process.exit(1); }
    rows.push(...r.data);
    if (r.data.length < 1000) break;
  }
  const el = rows.filter((x) => x.type === 'early_liquidity_entry');
  const ex = el.filter((x) => x.executed), nx = el.filter((x) => !x.executed);
  const toks = new Set(el.map((x) => x.token_address));
  console.log(`early_liquidity_entry 买信号 ${el.length} 条｜执行 ${ex.length}｜未执行 ${nx.length}｜涉及票 ${toks.size}`);
  const by = {};
  for (const x of nx) {
    const p = x.primary && x.primary.code ? `${x.primary.code}@${x.primary.gate || '?'}` : '(无 primary)';
    const k = [p, `fp=${x.pass == null ? '-' : x.pass}${x.reason ? '/' + x.reason : ''}`, `af=${x.path || '-'}`, `bp=${x.status || '-'}`].join(' | ');
    by[k] = (by[k] || 0) + 1;
  }
  console.log('未执行信号的门链状态（按信号条数）：');
  for (const [k, v] of Object.entries(by).sort((a, b) => b[1] - a[1])) console.log('  ', String(v).padStart(4), k);
  const tokPrim = {};
  for (const x of nx) { const p = x.primary && x.primary.code ? x.primary.code : '(无)'; (tokPrim[x.token_address] = tokPrim[x.token_address] || new Set()).add(p); }
  const tokK = {};
  for (const s of Object.values(tokPrim)) { const k = [...s].sort().join('+'); tokK[k] = (tokK[k] || 0) + 1; }
  console.log('未成交票（按票去重）被拒的门：');
  for (const [k, v] of Object.entries(tokK).sort((a, b) => b[1] - a[1])) console.log('  ', String(v).padStart(4), k);
  console.log('GATES_RESULT=' + JSON.stringify({ exp: EXP.slice(0, 8), signals: el.length, executed: ex.length, tokens: toks.size, neverBought: Object.keys(tokPrim).length, byTok: tokK }));
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
