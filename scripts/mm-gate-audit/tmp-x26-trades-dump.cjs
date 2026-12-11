#!/usr/bin/env node
// T313 续二十六：离场归因原料（182 跑，只读）——若干实验的成功成交行（买 + 卖）与全部已执行 SELL 信号行，压成 jsonl.gz 拉回本地。
//   用途：给「新增买入是怎么离场的」配腿——卖出成交行的 signal_id → 卖信号行的腿位置 id / 卖出点位类型；按票内 FIFO 把卖出摊到买入回合上。
//   每条成交：{ exp, id, a, dir, at(虚拟时刻 created_at), in, out, sid(=metadata.signalId 或 signal_id), ppt, hold }
//   每条卖信号：{ exp, sig:1, id, a, at, leg(位置 id), spt(卖出点位类型 id), ppt, hold, forced(metadata.sellDebounce.forced) }
// 用法：RJ_ROOT=<工作树> node tmp-x26-trades-dump.cjs <实验id…> <输出 jsonl.gz>
'use strict';
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const R = process.env.RJ_ROOT || process.cwd();
require(require.resolve('dotenv', { paths: [R] })).config({ path: path.join(R, 'config/.env') });
const { dbManager } = require(path.join(R, 'src/services/dbManager.js'));
const ARGS = process.argv.slice(2);
const OUT = ARGS[ARGS.length - 1];
const EXPS = ARGS.slice(0, -1);
if (!EXPS.length || !OUT || !OUT.endsWith('.jsonl.gz')) { console.error('用法：tmp-x26-trades-dump.cjs <实验id…> <输出 jsonl.gz>'); process.exit(2); }
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
(async () => {
    const db = dbManager.getClient();
    const out = [];
    for (const EXP of EXPS) {
        let nt = 0, ns = 0;
        for (let off = 0; ; off += 1000) {
            const r = await db.from('trades').select('id,token_address,token_symbol,trade_direction,trade_status,input_amount,output_amount,created_at,signal_id,metadata').eq('experiment_id', EXP).eq('trade_status', 'success').order('id').limit(1000).range(off, off + 999);
            if (r.error) throw new Error(r.error.message);
            for (const t of r.data) {
                const dir = String(t.trade_direction).toLowerCase();
                if (dir !== 'buy' && dir !== 'sell') continue;
                const m = t.metadata || {};
                out.push({ exp: EXP, id: t.id, a: String(t.token_address).toLowerCase(), sym: t.token_symbol || null, dir, at: t.created_at, in: num(t.input_amount), out: num(t.output_amount), sid: (m.signalId ? String(m.signalId) : null) || t.signal_id || null, ppt: num(m.profitPercent), hold: num(m.holdDuration) });
                nt++;
            }
            if (r.data.length < 1000) break;
        }
        let lastId = null;
        for (;;) {
            let q = db.from('strategy_signals').select('id,token_address,created_at,executed,reason,metadata').eq('experiment_id', EXP).eq('signal_type', 'SELL').order('id', { ascending: true }).limit(500);
            if (lastId) q = q.gt('id', lastId);
            const r = await q;
            if (r.error) throw new Error(r.error.message);
            for (const x of r.data) {
                const m = x.metadata || {};
                out.push({ exp: EXP, sig: 1, id: x.id, a: String(x.token_address).toLowerCase(), at: x.created_at, ex: x.executed === true, leg: m.strategyId || (m.signalGate && m.signalGate.legId) || null, spt: m.sellPointType && (m.sellPointType.id || m.sellPointType) || null, ppt: num(m.profitPercent), hold: num(m.holdDuration), forced: !!(m.sellDebounce && m.sellDebounce.forced), reason: x.reason || null });
                ns++;
            }
            if (r.data.length < 500) break;
            lastId = r.data[r.data.length - 1].id;
        }
        console.log(`${EXP}：成交 ${nt} 行｜SELL 信号 ${ns} 行`);
    }
    fs.writeFileSync(OUT, zlib.gzipSync(Buffer.from(out.map((r) => JSON.stringify(r)).join('\n'))));
    console.log(`DUMP_OK ${OUT}｜${out.length} 行`);
    process.exit(0);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
