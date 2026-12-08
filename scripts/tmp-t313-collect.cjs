#!/usr/bin/env node
// T313 对拍结果采集（182 跑，只读）：按实验拉全部 BUY 信号与成交（keyset 之外的分页：created_at+id 稳定序、页 1000），
// 输出每个 token 的首次买入类型、做市类型信号数/成交数/被拦原因，供本地与标签/重放对账。
// 用法（任意 richer-js 工作树）：node scripts/tmp-t313-collect.cjs <expId> [<expId> ...]
// 输出：每个实验一行 COLLECT_RESULT=<json>（只解析这一行；stdout 里混有 dbManager 的初始化提示）
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager.js');
const MM = 'market_maker_rhythm_pit';

async function page(build) {
  const out = [];
  for (let off = 0; ; off += 1000) {
    const r = await build(off);
    if (r.error) throw new Error(r.error.message);
    out.push(...r.data);
    if (r.data.length < 1000) break;
    if (off > 400000) throw new Error('分页上限');
  }
  return out;
}
const typeOf = (m) => {
  const p = m && m.pointType;
  if (!p) return '(无类型)';
  if (typeof p === 'string') return p;
  return p.type || '(类型缺 id)';
};
const blockCode = (s) => {
  const m = s.metadata || {};
  const g = m.gateLayer || {};
  const prim = g.primary ? (g.primary.code || JSON.stringify(g.primary).slice(0, 80)) : null;
  const bp = m.buyPoint || {};
  return prim || bp.decision || bp.bucket || (s.reason ? String(s.reason).slice(0, 80) : 'executed=false');
};

(async () => {
  const db = dbManager.getClient();
  for (const id of process.argv.slice(2)) {
    // 大实验（窗口回测 ~2300 条 BUY 信号、每条 metadata 几十 KB）整列拉会 statement timeout——
    // 只取 JSON 路径列（类型 id / 门层 primary / BP 评估），载荷小一个量级；分页按主键 id 稳定序
    const sig = await page((off) => db.from('strategy_signals')
      // PostgREST 的 JSON 路径列按路径最后一段命名（别名不生效）：type / primary / assessment
      .select("token_address,signal_type,executed,reason,created_at,metadata->pointType->>type,metadata->gateLayer->primary,metadata->buyPoint->assessment")
      .eq('experiment_id', id).eq('signal_type', 'BUY')
      .order('id').limit(1000).range(off, off + 999));
    for (const s of sig) {
      // 归一成与整列拉取相同的形状（typeOf / blockCode 复用）
      s.metadata = { pointType: s.type ? { type: s.type } : undefined, gateLayer: s.primary ? { primary: s.primary } : {}, buyPoint: s.assessment ? { assessment: s.assessment } : {} };
    }
    const trades = await page((off) => db.from('trades')
      .select('token_address,trade_direction,trade_status,created_at,input_amount,output_amount')
      .eq('experiment_id', id).order('created_at').order('id').limit(1000).range(off, off + 999));
    const per = new Map();
    const touch = (a) => { if (!per.has(a)) per.set(a, { mmExec: 0, mmSig: 0, mmBlocked: [], firstType: null, firstAt: null, buyExec: 0 }); return per.get(a); };
    for (const s of sig) {
      const a = s.token_address; const t = typeOf(s.metadata);
      const p = touch(a);
      if (t === MM) { p.mmSig++; if (s.executed) p.mmExec++; else if (p.mmBlocked.length < 3) p.mmBlocked.push(blockCode(s)); }
      if (s.executed) { p.buyExec++; if (!p.firstAt || s.created_at < p.firstAt) { p.firstAt = s.created_at; p.firstType = t; } }
    }
    const byType = {}; const boughtAny = [];
    for (const [a, p] of per) { if (p.buyExec > 0) { byType[p.firstType] = (byType[p.firstType] || 0) + 1; boughtAny.push(a); } }
    const res = {
      exp: id, buySignalRows: sig.length, tradeRows: trades.length,
      tokensBoughtAny: boughtAny.length, byFirstType: byType,
      mmExecutedTokens: [...per].filter(([, p]) => p.mmExec > 0).map(([a]) => a),
      mmSignalNotExecuted: [...per].filter(([, p]) => p.mmSig > 0 && p.mmExec === 0).map(([a, p]) => ({ a, n: p.mmSig, why: p.mmBlocked })),
      mmBoughtThenOtherType: [...per].filter(([, p]) => p.mmExec > 0 && p.firstType !== MM).map(([a, p]) => ({ a, firstType: p.firstType })),
      boughtAny,
    };
    console.log(`COLLECT_RESULT=${JSON.stringify(res)}`);
  }
})().then(() => process.exit(0)).catch((e) => { console.error('COLLECT_FATAL ' + (e.stack || e.message)); process.exit(1); });
