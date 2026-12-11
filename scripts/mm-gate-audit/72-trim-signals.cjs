#!/usr/bin/env node
// 72：一个实验里指定卖腿的全部 SELL 信号留痕（182 跑，只读）——成交的 / 被拦的各是多少、拦的时候浮盈多少、被哪道门拦的。
//   T313 续二十三：缺省看「冲高落袋」两条腿（尖刺上涨 sell_6_5 / 收益100%止盈 sell_7_7）——做市币仓位上它们几乎都被 famous / 聪明钱在场门拦下。
//   每条输出：票 / 时刻 / 腿 / 浮盈 / chg5 / 是否成交 / 卖出点位类型 / 门层主拒因 / 买入点位类型（因子表里的 boughtByPointType，留痕里有就有）。
// 用法：RJ_ROOT=<工作树> node 72-trim-signals.cjs <实验id…> [腿位置id,…] <输出 jsonl.gz>
//   腿清单缺省 sell_6_5,sell_7_7；例：sell_2_1,sell_3_1,sell_9_1 = 下跌止损 A / B / F
'use strict';
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const R = process.env.RJ_ROOT || process.cwd();
require(require.resolve('dotenv', { paths: [R] })).config({ path: path.join(R, 'config/.env') });
const { dbManager } = require(path.join(R, 'src/services/dbManager.js'));
const ARGS = process.argv.slice(2);
const OUT = ARGS[ARGS.length - 1];
const HAS_LEGS = ARGS.length >= 3 && String(ARGS[ARGS.length - 2]).startsWith('sell_');
const LEGS_RAW = HAS_LEGS ? String(ARGS[ARGS.length - 2]) : 'sell_6_5,sell_7_7';
const EXPS = ARGS.slice(0, ARGS.length - (HAS_LEGS ? 2 : 1));
if (!EXPS.length || !OUT || !OUT.endsWith('.jsonl.gz')) { console.error('用法：72-trim-signals.cjs <实验id…> [腿id,…] <输出 jsonl.gz>'); process.exit(2); }
const LEGS = new Set(LEGS_RAW.split(','));
(async () => {
    const db = dbManager.getClient();
    const out = [];
    for (const EXP of EXPS) {
        let lastId = null, rows = 0;
        for (;;) {
            let q = db.from('strategy_signals').select('id,token_address,token_symbol,created_at,executed,metadata').eq('experiment_id', EXP).eq('signal_type', 'SELL').order('id', { ascending: true }).limit(500);
            if (lastId) q = q.gt('id', lastId);
            const r = await q;
            if (r.error) throw new Error(r.error.message);
            for (const x of r.data) {
                const m = x.metadata || {};
                if (!LEGS.has(m.strategyId)) continue;
                rows++;
                const gl = m.sellGateLayer || null;
                const tf = m.trendFactors || {};
                out.push({ exp: EXP, a: String(x.token_address).toLowerCase(), sym: x.token_symbol || null, at: x.created_at, leg: m.strategyId, pp: typeof m.profitPercent === 'number' ? +m.profitPercent.toFixed(2) : null, chg5: typeof tf.chg5Pct === 'number' ? +tf.chg5Pct.toFixed(2) : null, legSec: typeof tf.fallLegSecAfterEntry === 'number' ? +tf.fallLegSecAfterEntry.toFixed(1) : null, legDepth: typeof tf.fallLegDepthPctAfterEntry === 'number' ? +tf.fallLegDepthPctAfterEntry.toFixed(1) : null, exec: !!x.executed, spt: m.sellPointType && m.sellPointType.type ? m.sellPointType.type : null, primary: gl && gl.primary ? (gl.primary.code || gl.primary.id || null) : null, pass: gl ? gl.pass : null, reason: m.execution_reason || m.execution_status || null });
            }
            if (r.data.length < 500) break;
            lastId = r.data[r.data.length - 1].id;
        }
        console.log(`${EXP}：指定卖腿的 SELL 信号 ${rows} 条`);
    }
    fs.writeFileSync(OUT, zlib.gzipSync(Buffer.from(out.map((r) => JSON.stringify(r)).join('\n'))));
    console.log(`TRIM_OK ${OUT}｜${out.length} 条`);
    process.exit(0);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
