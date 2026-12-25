'use strict';
// T290 对拍归因核对（182；只读）：node scripts/tmp-t290-ab-verify.cjs <实验id>   环境变量 TOKENS=地址前缀,地址前缀（逐条打印这些票的 BUY 信号帧：
//   时刻 / 腿 / 是否执行 / 类型 / 起点切·终点切·腿龄 / 门层结论与因子门拒因）；SIG=<信号id> 另查单条信号。
//   用途=解释「对拍臂为什么没买 / 早买」：如 CeBM 在放行臂里早 38 秒的放行帧触发、被因子门 late_reheat 拒、P19 触发预算被用掉。
//   ⚠ strategy_signals 没有 execution_reason 列（在 metadata 里）；回测引擎在跑时查询会撞 72s 超时，等库空闲再跑。
const path = require('path');
const ROOT = process.env.RICHER_ROOT || process.cwd();   // 182：从任一工作树里跑并设 RICHER_ROOT=$PWD
require(path.join(ROOT, 'node_modules/dotenv')).config({ path: path.join(ROOT, 'config/.env') });
const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
const db = dbManager.getClient();
const exp = process.argv[2];
const prefixes = String(process.env.TOKENS || '').split(',').filter(Boolean);
const SIG = process.env.SIG || '';
(async () => {
    if (SIG) { const r = await db.from('strategy_signals').select('id,token_symbol,action,signal_type,executed,created_at,metadata').eq('id', SIG).single(); console.log('信号', SIG.slice(0, 8), JSON.stringify(r.data || r.error)); }
    const out = []; let cur = null;
    for (;;) { let q = db.from('strategy_signals').select('id,token_address,token_symbol,action,signal_type,executed,created_at,metadata').eq('experiment_id', exp).order('id', { ascending: true }).limit(1000); if (cur) q = q.gt('id', cur); const r = await q; if (r.error) throw new Error(r.error.message); out.push(...(r.data || [])); if (!r.data || r.data.length < 1000) break; cur = r.data[r.data.length - 1].id; }
    console.log(`实验 ${exp.slice(0, 8)}：信号行 ${out.length}｜BUY ${out.filter((s) => s.action === 'buy').length}（已执行 ${out.filter((s) => s.action === 'buy' && s.executed === true).length}）`);
    for (const p of prefixes) {
        const rows = out.filter((s) => s.action === 'buy' && String(s.token_address).toLowerCase().startsWith(p.toLowerCase())).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
        console.log(`--- 票 ${p}：BUY 信号 ${rows.length} 行`);
        for (const s of rows) { const md = s.metadata || {}; const tf = md.trendFactors || {}; const gl = md.gateLayer || {}; const fc = md.factorCheck || {};
            console.log(`  ${String(s.created_at).slice(0, 19)}｜${(md.signalGate && md.signalGate.legId) || '?'}｜executed=${s.executed}｜${md.execution_reason || md.execution_status || ''}｜类型 ${(md.pointType && md.pointType.type) || '—'}｜起点切 ${tf.riseConcentrationPct} 终点切 ${tf.riseConcentrationEndPct} 腿龄 ${tf.riseLegSec}｜门层 ${gl.pass === undefined ? '—' : gl.pass}${fc.reason ? '｜因子门拒因 ' + fc.reason : ''}${fc.pass === false ? '｜factorCheck.pass=false' : ''}`); }
    }
    process.exit(0);
})().catch((e) => { console.error('FATAL', e && e.message); process.exit(1); });
