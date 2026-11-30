#!/usr/bin/env node
// T270·单票对照（182 只读）：node logs/t270-one.cjs <实验id> <对照实验id> <symbol或addr前缀>
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const [EA, EB, KEY] = process.argv.slice(2);
const pct = (x) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(1) + '%' : '—');
const ID_LABEL = { stallStop: '断流止损', mmShapeBreak: '做市破位', downtrendStopA: '下跌止损A', downtrendStopB: '下跌止损B', downtrendStopF: '下跌止损F',
  hardStopLoss: '硬止损', graduationTakeProfit1: '毕业①', graduationTakeProfit2: '毕业②', spikeUpTrim: '尖刺上涨', profitTakeProfit100: '收益100%止盈' };
const LEGNAME = ['断流止损', '做市破位', '下跌止损A', '下跌止损B', '硬止损', '毕业①', '尖刺上涨', '收益100%止盈', '毕业②', '下跌止损F', '弱庄1min', '弱庄3min', '弱庄5min', '弱庄涨50%'];
async function fetchAll(makeQuery, key = 'id') {
  const out = []; let cursor = null;
  for (let page = 0; page < 400; page++) {
    let q = makeQuery().order(key, { ascending: true }).limit(1000);
    if (cursor) q = q.gt(key, cursor);
    const r = await q; if (r.error) throw new Error(r.error.message);
    const rows = r.data || []; out.push(...rows);
    if (rows.length < 1000) break;
    cursor = rows[rows.length - 1][key];
  }
  return out;
}
(async () => {
  const { dbManager } = require(path.join(__dirname, '../src/services/dbManager'));
  const db = dbManager.getClient();
  for (const [tag, E] of [['本实验', EA], ['对照  ', EB]]) {
    const sigs = await fetchAll(() => db.from('strategy_signals').select('id, token_address, token_symbol, created_at, action, executed, metadata').eq('experiment_id', E));
    const tok = sigs.find((s) => (s.token_symbol || '').toLowerCase() === String(KEY).toLowerCase() || String(s.token_address || '').toLowerCase().startsWith(String(KEY).toLowerCase()));
    if (!tok) { console.log(`${tag} ${E.slice(0, 8)}：未找到 ${KEY}`); continue; }
    const addr = String(tok.token_address).toLowerCase();
    const trades = await fetchAll(() => db.from('trades').select('id, token_address, trade_direction, input_amount, output_amount, success, created_at, signal_id').eq('experiment_id', E).eq('token_address', tok.token_address));
    let buy = 0; let sell = 0; const buys = [];
    for (const t of trades) { if (t.success !== true && t.success !== 'true') continue; if (t.trade_direction === 'buy') { buy += Number(t.input_amount); buys.push(t.created_at); } else sell += Number(t.output_amount); }
    const t0 = buys.length ? new Date(buys[0]).getTime() : null;
    const rel = (iso) => (t0 ? ((new Date(iso).getTime() - t0) / 1000).toFixed(0).padStart(5) + 's' : '     —');
    console.log(`\n━━ ${tag} ${E.slice(0, 8)} ${tok.token_symbol} ${addr}｜买入 ${buy.toFixed(4)} B ×${buys.length}｜卖出 ${sell.toFixed(4)} B｜盈亏 ${sell - buy >= 0 ? '+' : ''}${(sell - buy).toFixed(4)} B`);
    for (const s of sigs.filter((x) => String(x.token_address).toLowerCase() === addr).sort((x, y) => x.created_at.localeCompare(y.created_at))) {
      const m = s.metadata || {}; const d = m.sellDebounce || {}; const gl = m.sellGateLayer;
      const r = gl ? (gl.rows || []).find((x) => x.id === 'strong_downtrend_hold') : null;
      const st = m.execution_status || '';
      console.log(`  ${rel(s.created_at)} ${s.action === 'buy' ? '买入' : '卖出'} ${String(m.strategyName || '').padEnd(14)} ${st.padEnd(8)} ${s.action === 'sell' ? '浮盈 ' + pct(Number(m.profitPercent)) : ''}` +
        (s.action === 'sell' && d.mode === 'window' ? `｜窗 ${d.waitMs}ms·${d.ticks}tick${d.forced ? '·强制' : ''}${d.type ? '·' + d.type : ''}` : (s.action === 'sell' && d.mode === 'bypass' ? '｜立即卖' : '')) +
        (m.sellPointType ? '｜' + m.sellPointType.type : '') +
        (gl && gl.primary ? '｜拦 ' + gl.primary.code : '') +
        (r && r.value && r.value.includes('腿龄') ? '｜第六门 ' + r.value : '') +
        (m.pointType && s.action === 'buy' ? '｜买点 ' + m.pointType.type : ''));
    }
  }
  process.exit(0);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
