'use strict';
// T319 续二 只读诊断（182 跑）：某实验里指定票（地址前缀）的买/卖信号与成交时间线——看早买腿与普通做市腿如何互相影响
// （早买被门拒后普通做市腿是否在其原买点发射 / 前提离场后是否买得回来）。
// 用法：node scripts/mm-early-study/token-timeline-confirm.cjs <实验id> <地址前缀> [...]
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../config/.env') });
const ROOT = path.join(__dirname, '..', '..');
const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
const [expId, ...addrs] = process.argv.slice(2);

(async () => {
  const db = await dbManager.getClient();
  for (const prefix of addrs) {
    const sg = await db.from('strategy_signals')
      .select('id,token_address,token_symbol,action,executed,created_at,reason,metadata')
      .eq('experiment_id', expId).like('token_address', prefix + '%')
      .order('id', { ascending: true }).limit(300);
    const tr = await db.from('trades')
      .select('id,trade_direction,input_amount,output_amount,created_at,signal_id,trade_status')
      .eq('experiment_id', expId).like('token_address', prefix + '%')
      .order('id', { ascending: true }).limit(300);
    if (sg.error) throw new Error(sg.error.message);
    if (tr.error) throw new Error(tr.error.message);
    const signals = sg.data || [];
    const trades = tr.data || [];
    console.log(`\n━━ ${prefix} signals=${signals.length} trades=${trades.length}${signals[0] ? ' ' + signals[0].token_address.slice(0, 12) + '… sym=' + signals[0].token_symbol : ''}`);
    let bi = 0;
    for (const s of signals) {
      const m = s.metadata || {};
      const tf = m.trendFactors || {};
      const gl = m.gateLayer;
      if (s.action === 'buy') {
        bi++;
        let reject = '';
        if (gl && gl.pass === false) {
          const bl = (gl.gates || []).find((g) => g.blocked);
          reject = ` 门层拒:[${gl.reason || (bl && (bl.code || bl.label)) || '?'}]`;
        } else if (m.factorCheck && m.factorCheck.pass === false) {
          reject = ` FP拒:[${m.factorCheck.reason || m.factorCheck.code}]`;
        } else if (m.execution_status && m.execution_status !== 'executed') {
          reject = ` 执行:${m.execution_status}${m.tradeResult && m.tradeResult.reason ? ' ' + String(m.tradeResult.reason).slice(0, 60) : ''}`;
        }
        console.log(`  BUY #${bi} ${s.created_at.slice(11, 23)} exec=${s.executed} type=${(m.pointType && m.pointType.type) || '-'} cv=${tf.currentVsLaunchPct != null ? Number(tf.currentVsLaunchPct).toFixed(1) : '-'}% age=${tf.tokenAgeSec != null ? Number(tf.tokenAgeSec).toFixed(1) : '-'}s${reject}`);
      } else if (s.executed) {
        console.log(`  SELL    ${s.created_at.slice(11, 23)} ${(s.reason || '').slice(0, 46)}`);
      }
    }
    for (const t of trades) {
      console.log(`  trade   ${t.created_at.slice(11, 23)} ${t.trade_direction} ${(Number(t.input_amount) || 0).toFixed(4)} B ${t.status || t.trade_status || ''}`);
    }
  }
  process.exit(0);
})().catch((e) => { console.error('ERR', e.stack || e); process.exit(1); });
