#!/usr/bin/env node
// 列出名字匹配前缀的实验行（182 对拍工作树内跑，只读）：本次对拍新建的行 + 首次失败留下的未起跑行，供清理核对。
// 用法：node scripts/tmp-noconv-list-exps.cjs <名字前缀,逗号分隔>
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', 'config/.env') });
const { dbManager } = require(path.join(__dirname, '..', 'src/services/dbManager.js'));
(async () => {
    const prefixes = String(process.argv[2] || '').split(',').filter(Boolean);
    const db = dbManager.getClient();
    for (const p of prefixes) {
        const r = await db.from('experiments').select('id,experiment_name,status,trading_mode,created_at').like('experiment_name', p + '%').order('created_at', { ascending: true }).limit(200);
        if (r.error) { console.error('ERR ' + p + ' ' + r.error.message); continue; }
        console.log(`== 前缀 ${p}：${r.data.length} 行`);
        for (const x of r.data) {
            const t = await db.from('trades').select('id', { count: 'exact', head: true }).eq('experiment_id', x.id);
            const s = await db.from('strategy_signals').select('id', { count: 'exact', head: true }).eq('experiment_id', x.id);
            console.log(`  ${x.id} | ${x.experiment_name} | ${x.status} | ${x.trading_mode} | ${String(x.created_at).slice(0, 19)} | 成交 ${t.count === null ? '?' : t.count} 行 | 信号 ${s.count === null ? '?' : s.count} 行`);
        }
    }
})().catch((e) => { console.error('EXC ' + e.message); process.exit(1); });
