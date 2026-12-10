#!/usr/bin/env node
// T313 续十三 续二：信念坑关闭的逐票归因（182 对拍工作树内跑，只读）。
// 对照臂（信念坑开）里归到 famous_conviction_pit 的 BUY 信号 → 同一批票在实验臂（信念坑关）里的 BUY 信号逐条对照：
// 回落成了哪个类型 / 是否成交 / 被哪道门拒 / 是否被 normal 丢弃。两臂各票的回合盈亏一并打印。
// 用法：node scripts/tmp-noconv-conviction-signals.cjs <对照实验id> <实验臂id>
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', 'config/.env') });
const { dbManager } = require(path.join(__dirname, '..', 'src/services/dbManager.js'));
const CONV = 'famous_conviction_pit';
const hm = (iso) => String(iso).slice(5, 23).replace('T', ' ');
(async () => {
    const [EC, EA] = process.argv.slice(2);
    if (!EC || !EA) { console.error('用法：tmp-noconv-conviction-signals.cjs <对照实验id> <实验臂id>'); process.exit(2); }
    const db = dbManager.getClient();
    // 对照臂里归到信念坑的 BUY 信号（流式分页：按 id keyset）
    const convRows = [];
    let lastId = null;
    for (;;) {
        let q = db.from('strategy_signals').select('id,token_address,token_symbol,created_at,executed,reason,metadata').eq('experiment_id', EC).eq('signal_type', 'BUY').eq('metadata->pointType->>type', CONV).order('id', { ascending: true }).limit(500);
        if (lastId) q = q.gt('id', lastId);
        const r = await q;
        if (r.error) { console.error('查询失败（对照臂信念坑信号）：' + r.error.message); process.exit(4); }
        convRows.push(...r.data);
        if (r.data.length < 500) break;
        lastId = r.data[r.data.length - 1].id;
    }
    const tokens = [...new Set(convRows.map((x) => x.token_address))];
    console.log(`对照 ${EC.slice(0, 8)}：归到信念坑的 BUY 信号 ${convRows.length} 行 / ${tokens.length} 张票`);
    const roundPnl = async (E, a) => {
        const t = await db.from('trades').select('trade_direction,trade_status,input_amount,output_amount,metadata,created_at').eq('experiment_id', E).eq('token_address', a).eq('trade_status', 'success').limit(200);
        if (t.error) return '成交查询失败';
        let buy = 0, sell = 0, nb = 0;
        for (const x of t.data) {
            if (x.trade_direction === 'buy') { buy += Number(x.input_amount); nb++; }
            else if (x.trade_direction === 'sell') sell += Number(x.output_amount);
        }
        return nb ? `${nb} 次买入 ${t.data.filter((x) => x.trade_direction === 'sell').length} 次卖出 净额 ${(sell - buy).toFixed(4)} B` : '无成交';
    };
    const fmtBuy = (x) => {
        const m = x.metadata || {};
        const pt = m.pointType && m.pointType.type;
        const leg = (m.signalGate && m.signalGate.legId) || (m.strategyName) || '';
        const fc = m.factorCheck || {};
        const gl = m.gateLayer || {};
        const prim = gl.primary ? (gl.primary.code || gl.primary.gate) : (fc.reason || '');
        return `${hm(x.created_at)} ${leg} 类型=${pt} 成交=${x.executed ? '是' : '否'}${prim ? ' 拒因=' + prim : ''}${m.execution_reason ? ' 执行原因=' + String(m.execution_reason).slice(0, 50) : ''}`;
    };
    for (const a of tokens) {
        const sym = (convRows.find((x) => x.token_address === a) || {}).token_symbol;
        console.log(`\n━━ ${sym} ${a}`);
        console.log(`  对照盈亏：${await roundPnl(EC, a)}`);
        for (const x of convRows.filter((y) => y.token_address === a)) console.log('  对照信号 ' + fmtBuy(x));
        const s = await db.from('strategy_signals').select('id,created_at,executed,reason,metadata').eq('experiment_id', EA).eq('token_address', a).eq('signal_type', 'BUY').order('id', { ascending: true }).limit(120);
        if (s.error) { console.log('  实验臂信号查询失败：' + s.error.message); continue; }
        console.log(`  实验臂盈亏：${await roundPnl(EA, a)}｜BUY 信号 ${s.data.length} 行`);
        for (const x of s.data) console.log('  实验信号 ' + fmtBuy(x));
    }
})().catch((e) => { console.error('EXC ' + (e && e.stack ? e.stack : e)); process.exit(1); });
