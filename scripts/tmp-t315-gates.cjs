// T315：某实验里 early_liquidity_entry 买信号的门链状态分布。
// select 写法照抄已验证的 tmp-t313-collect.cjs：`metadata->pointType->>type`（->> 取标量、不加别名，返回键名就是 type）。
require('dotenv').config({ path: require('path').join(__dirname, '..', 'config', '.env') });
const { dbManager } = require(require('path').join(__dirname, '..', 'src', 'services', 'dbManager.js'));
(async () => {
  const db = dbManager.getClient();
  const EXP = process.argv[2];
  const rows = [];
  for (let off = 0; ; off += 1000) {
    const r = await db.from('strategy_signals')
      .select("token_address,executed,reason,metadata->pointType->>type,metadata->gateLayer->primary,metadata->factorCheck->pass,metadata->factorCheck->reason,metadata->actFrontGate->path,metadata->actFrontGate->status,metadata->buyPoint->status,metadata->buyPoint->reason")
      .eq('experiment_id', EXP).eq('action', 'buy').range(off, off + 999);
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
    const k = [p, `fp=${x.pass == null ? '-' : x.pass}${x.reason ? '/' + x.reason : ''}`, `af=${x.status || '-'}${x.path ? '/' + x.path : ''}`].join(' | ');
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
