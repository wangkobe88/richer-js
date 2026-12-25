#!/usr/bin/env node
// 策略库条目 × 实验引用审计（只读；翻页取全 experiments 防 PostgREST max-rows）
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager');

async function fetchAll(table, select, orderCol) {
    const db = dbManager.getClient();
    const out = [];
    const PAGE = 200;
    for (let from = 0; ; from += PAGE) {
        let q = db.from(table).select(select).range(from, from + PAGE - 1);
        if (orderCol) q = q.order(orderCol, { ascending: true });
        const { data, error } = await q;
        if (error) throw new Error(`${table} 查询失败: ${error.message}`);
        out.push(...(data || []));
        if (!data || data.length < PAGE) break;
    }
    return out;
}

(async () => {
    const packs = await fetchAll('strategy_library', 'id, name, description, definition, version, created_at, updated_at', 'created_at');
    const exps = await fetchAll('experiments', 'id, experiment_name, status, trading_mode, config, created_at', 'created_at');
    const byPack = new Map();
    for (const e of exps) {
        const sid = e.config?.strategyId;
        if (typeof sid === 'string' && sid) {
            if (!byPack.has(sid)) byPack.set(sid, []);
            byPack.get(sid).push(e);
        }
    }
    console.log(`策略库条目 ${packs.length} 个；实验总行数 ${exps.length}；引用了策略包的实验 ${exps.filter(e => e.config?.strategyId).length} 个`);
    console.log('实验按状态:', Object.entries(exps.reduce((a, e) => { a[e.status] = (a[e.status] || 0) + 1; return a; }, {})).map(([k, v]) => `${k} ${v}`).join('，'));
    const used = packs.filter(p => (byPack.get(p.id) || []).length > 0);
    const unused = packs.filter(p => !(byPack.get(p.id) || []).length);
    console.log(`\n== 在用（${used.length} 个）==`);
    for (const p of used) {
        const refs = byPack.get(p.id);
        console.log(`${p.id.slice(0, 8)}  v${p.version}  引用 ${refs.length}  建于 ${p.created_at?.slice(0, 16)}  更新 ${p.updated_at?.slice(0, 16)}  ${p.name}`);
        for (const e of refs) {
            console.log(`      ← ${e.id.slice(0, 8)}  ${e.status}  ${e.trading_mode}  ${e.experiment_name}`);
        }
    }
    console.log(`\n== 当前没有任何实验引用（${unused.length} 个）==`);
    for (const p of unused) {
        const desc = String(p.description || '').replace(/\s+/g, ' ').slice(0, 100);
        console.log(`${p.id.slice(0, 8)}  v${p.version}  建于 ${p.created_at?.slice(0, 16)}  更新 ${p.updated_at?.slice(0, 16)}  ${p.name}  —— ${desc}`);
    }
    const len = (await fetchAll('experiments', 'id, config', 'created_at')).length;
    if (len !== exps.length) console.log(`⚠第二次计数不一致: ${len} vs ${exps.length}`);
})().catch(e => { console.error('❌', e.message); process.exit(1); });
