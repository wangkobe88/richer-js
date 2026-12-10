// 本臂拒因归因（182 跑，只读）：列出实验里被 mm_big_buyer_dumping 拦掉的买信号，以及这些票后来有没有被别的腿买走。
// 用法：node scripts/tmp-t313-bd-rejects.cjs <expId> [<expId> ...]
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', 'config/.env') });
const { dbManager } = require(path.join(__dirname, '..', 'src/services/dbManager.js'));
(async () => {
    const db = dbManager.getClient();
    for (const id of process.argv.slice(2)) {
        // 服务端按拒因过滤（★未成交 BUY 信号每实验上千行，整页拉会被 PostgREST 1000 行上限截住——只看第一页会得出「本臂零拦截」的假结论）
        const { data: rej, error } = await db.from('strategy_signals')
            .select('token_address,token_symbol,created_at,executed,metadata')
            .eq('experiment_id', id).eq('signal_type', 'BUY').eq('metadata->factorCheck->>reason', 'mm_big_buyer_dumping').limit(500); // ->> 取文本再等值（-> 会被当成 json 类型比较报 invalid input syntax）
        if (error) { console.log('ERR', id.slice(0, 8), error.message); continue; }
        console.log(`\n== ${id.slice(0, 8)}：拒因 = mm_big_buyer_dumping 的 BUY 信号 ${rej.length} 行`);
        for (const s of rej) {
            // 全因子代包的门行在 metadata.gateLayer.gates（factorCheck 段只有 pass / reason）；两处都认
            const m = s.metadata || {};
            const fc = m.factorCheck || {};
            const g = ((fc.gates || (m.gateLayer && m.gateLayer.gates) || []).find((x) => x.id === 'mm_big_buyer_dumping')) || null;
            const { data: tr } = await db.from('trades').select('trade_direction,trade_status,created_at,metadata').eq('experiment_id', id).eq('token_address', s.token_address).limit(10);
            const buys = (tr || []).filter((t) => t.trade_direction === 'buy' && t.trade_status === 'success').sort((p, q) => String(p.created_at).localeCompare(String(q.created_at)));
            const pt = buys.length ? ((buys[0].metadata || {}).pointType || {}) : {};
            const later = buys.length
                ? `后来被别的腿买走：${buys[0].created_at.slice(11, 23)}（${pt.type || (buys[0].metadata || {}).boughtByPointType || '?'}）`
                : '之后没再买';
            console.log(`  ${String(s.token_symbol).padEnd(10)} ${s.token_address}｜${String(s.created_at).slice(11, 23)}｜门行 ${g ? g.value : '-'} hit=${g && g.hit} blk=${g && g.blocked}｜${later}`);
        }
    }
})().catch((e) => { console.log('EXC', e.message); process.exit(1); });
