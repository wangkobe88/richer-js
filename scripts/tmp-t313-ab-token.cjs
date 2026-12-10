// 对拍异常归因（182 跑，只读）：同一张票在两个实验里的成交与卖信号逐条对照。用法：node rj-ab-token.cjs <expA> <expB> <token>
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', 'config/.env') });
const { dbManager } = require(path.join(__dirname, '..', 'src/services/dbManager.js'));
(async () => {
    const [EA, EB, TOK] = process.argv.slice(2);
    const db = dbManager.getClient();
    for (const [tag, E] of [['对照', EA], ['实验', EB]]) {
        const t = await db.from('trades').select('trade_direction,trade_status,created_at,executed_at,unit_price,input_amount,output_amount,metadata').eq('experiment_id', E).eq('token_address', TOK).limit(30);
        const s = await db.from('strategy_signals').select('signal_type,created_at,executed,reason,metadata').eq('experiment_id', E).eq('token_address', TOK).limit(80);
        if (t.error || s.error) { console.log('ERR', tag, t.error && t.error.message, s.error && s.error.message); continue; }
        console.log(`\n━━ ${tag} ${E.slice(0, 8)}：成交 ${t.data.length} 行 / 信号 ${s.data.length} 行`);
        for (const r of t.data.sort((p, q) => String(p.created_at).localeCompare(String(q.created_at)))) {
            const m = r.metadata || {};
            console.log(`  成交 ${String(r.created_at).slice(11, 23)} ${r.trade_direction} ${r.trade_status} in=${Number(r.input_amount).toPrecision(6)} out=${Number(r.output_amount).toPrecision(6)} 卡=${JSON.stringify(m.cardTrade || null)}`);
        }
        for (const r of s.data.sort((p, q) => String(p.created_at).localeCompare(String(q.created_at)))) {
            const m = r.metadata || {};
            const leg = (m.signalGate && m.signalGate.legId) || m.strategyId || '';
            if (r.signal_type === 'BUY') {
                const fc = m.factorCheck || {}; const gl = m.gateLayer || {};
                const bd = (fc.gates || gl.gates || []).find((g) => g.id === 'mm_big_buyer_dumping');
                console.log(`  信号 ${String(r.created_at).slice(11, 23)} BUY executed=${r.executed} leg=${leg} type=${m.pointType && m.pointType.type} pass=${fc.pass} reason=${fc.reason} ${bd ? '【本臂 ' + bd.value + ' hit=' + bd.hit + ' blk=' + bd.blocked + '】' : ''}`);
            } else {
                const gl = m.sellGateLayer || {};
                const rows = gl.rows || gl.gates || [];
                const blocked = rows.filter((g) => g.blocked).map((g) => g.id);
                const sd = m.sellDebounce || {};
                console.log(`  信号 ${String(r.created_at).slice(11, 23)} SELL executed=${r.executed} leg=${leg} type=${(m.sellPointType || {}).type} pass=${gl.pass} 拦=${blocked.join('+') || '—'} 窗=${JSON.stringify(sd)}`);
            }
        }
    }
})().catch((e) => { console.log('EXC', e.message); process.exit(1); });
