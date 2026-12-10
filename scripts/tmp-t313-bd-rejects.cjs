// 因子门拒因归因（182 跑，只读）：列出实验里被某条因子门臂拦掉的买信号，以及这些票后来有没有被别的腿买走。
// 用法：node scripts/tmp-t313-bd-rejects.cjs <expId|expId 前缀> [...] [--reason <臂码>] [--gate <门行 id>]
//   缺省 --reason mm_big_buyer_dumping --gate mm_big_buyer_dumping（T313 续十 出货臂）；
//   T313 续十三 前期买家已跑光臂：--reason prior_buyers_gone --gate prior_buyers_gone
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', 'config/.env') });
const { dbManager } = require(path.join(__dirname, '..', 'src/services/dbManager.js'));

async function fetchAll(mk) {
    const out = [];
    let cur = null;
    for (;;) {
        let q = mk();
        if (cur) q = q.gt('id', cur);
        const { data, error } = await q.order('id', { ascending: true }).limit(1000);
        if (error) throw new Error(error.message);
        if (!data || !data.length) break;
        out.push(...data);
        if (data.length < 1000) break;
        cur = data[data.length - 1].id;
    }
    return out;
}
async function resolveId(db, id) {
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return id;
    const rows = await fetchAll(() => db.from('experiments').select('id'));
    const hit = rows.filter((r) => String(r.id).startsWith(id));
    if (hit.length !== 1) throw new Error(`实验前缀 ${id} 匹配 ${hit.length} 条`);
    return hit[0].id;
}

(async () => {
    const argv = process.argv.slice(2);
    const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
    const REASON = opt('--reason', 'mm_big_buyer_dumping');
    const GATE = opt('--gate', REASON);
    const ids = argv.filter((a, i) => /^[0-9a-f-]{8,}$/.test(a) && argv[i - 1] !== '--reason' && argv[i - 1] !== '--gate');
    const db = dbManager.getClient();
    for (const raw of ids) {
        const id = await resolveId(db, raw);
        // 服务端按拒因过滤（★未成交 BUY 信号每实验上千行，整页拉会被 PostgREST 1000 行上限截住——只看第一页会得出「本臂零拦截」的假结论）
        const { data: rej, error } = await db.from('strategy_signals')
            .select('id,token_address,token_symbol,created_at,executed,metadata')
            .eq('experiment_id', id).eq('signal_type', 'BUY').eq('metadata->factorCheck->>reason', REASON); // ->> 取文本再等值（-> 会被当成 json 类型比较报 invalid input syntax）
        if (error) { console.log('ERR', id.slice(0, 8), error.message); continue; }
        console.log(`\n== ${id}：拒因 = ${REASON} 的 BUY 信号 ${rej.length} 行`);
        for (const s of rej.slice().sort((p, q) => String(p.created_at).localeCompare(String(q.created_at)) || String(p.id).localeCompare(String(q.id)))) {
            const m = s.metadata || {};
            // 全因子代包的门行在 metadata.gateLayer.gates（factorCheck 段只有 pass / reason）；两处都认
            const fc = m.factorCheck || {};
            const g = ((fc.gates || (m.gateLayer && m.gateLayer.gates) || []).find((x) => x.id === GATE)) || null;
            const { data: tr } = await db.from('trades').select('trade_direction,trade_status,created_at,metadata').eq('experiment_id', id).eq('token_address', s.token_address).limit(10);
            const buys = (tr || []).filter((t) => t.trade_direction === 'buy' && t.trade_status === 'success').sort((p, q) => String(p.created_at).localeCompare(String(q.created_at)));
            const pt = buys.length ? ((buys[0].metadata || {}).pointType || {}) : {};
            const later = buys.length
                ? `后来被别的腿买走：${buys[0].created_at.slice(11, 23)}（${pt.type || (buys[0].metadata || {}).boughtByPointType || '?'}）`
                : '之后没再买';
            const leg = (m.signalGate && m.signalGate.legId) || m.strategyId || '';
            const ptype = (m.pointType || {}).type || '?';
            console.log(`  ${String(s.token_symbol).padEnd(10)} ${s.token_address}｜${String(s.created_at).slice(11, 23)}｜腿 ${leg}｜类型 ${ptype}｜门行 ${g ? g.value : '-'} hit=${g && g.hit} activated=${g && g.activated} blk=${g && g.blocked}｜${later}`);
        }
    }
})().catch((e) => { console.error('EXC', e.stack || e.message); process.exit(1); });
