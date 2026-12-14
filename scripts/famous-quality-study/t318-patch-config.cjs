#!/usr/bin/env node
/**
 * T318 A/B 臂配置补丁（182 跑，写库）：给「刚克隆出来、从未跑过」的回测实验行写
 * fourmemeWs.factorSellFilter.smartHold.unwoundReleasePct（聪明钱大持仓基本卖完就放行；缺省 0=关）。
 *
 * 防呆（任一不满足即抛、不写库）：
 *   - trading_mode=backtest；实验名以 t318-su 开头（只许打在本案对拍臂上）
 *   - 零信号零成交（跑过的行不许改）
 *   - 写后回读（键序无关比较——jsonb 会重排对象键）：factorSellFilter 段 = 预期形状，其余顶层键逐键与写前相同；
 *     已是目标配置 = 幂等直接返回（2026-12-14 首跑事故：回读按字符串比、被 jsonb 键序误报，写库其实已成功）
 *
 * 用法：node scripts/famous-quality-study/t318-patch-config.cjs <expId> <pct> [--dry]
 */
'use strict';
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
require('dotenv').config({ path: path.join(ROOT, 'config/.env') });
const { dbManager } = require(path.join(ROOT, 'src/services/dbManager.js'));
const { normalizeFactorSellFilterConfig } = require(path.join(ROOT, 'src/trading-engine/core/factor-sell-filter.js'));

/** 键序无关的规范化（Postgres jsonb 会重排对象键——回读不能按字符串比） */
const canon = (v) => {
    if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
    return JSON.stringify(v);
};

(async () => {
    const argv = process.argv.slice(2);
    const id = argv[0];
    const pct = Number(argv[1]);
    const dry = argv.includes('--dry');
    if (!/^[0-9a-f-]{36}$/.test(String(id))) throw new Error(`实验 id 形状不对：${id}`);
    if (!(pct > 0 && pct <= 100)) throw new Error(`pct 须在 (0,100]：${argv[1]}`);
    const db = dbManager.getClient();
    const { data: row, error } = await db.from('experiments').select('id,experiment_name,status,trading_mode,config').eq('id', id).maybeSingle();
    if (error) throw new Error(error.message);
    if (!row) throw new Error(`实验不存在 ${id}`);
    if (row.trading_mode !== 'backtest') throw new Error(`不是回测实验：trading_mode=${row.trading_mode}`);
    if (!String(row.experiment_name).startsWith('t318-su')) throw new Error(`实验名须以 t318-su 开头（只许打在本案对拍臂上）：${row.experiment_name}`);
    for (const table of ['strategy_signals', 'trades']) {
        const { count, error: e2 } = await db.from(table).select('id', { count: 'exact', head: true }).eq('experiment_id', id);
        if (e2) throw new Error(`${table}: ${e2.message}`);
        if ((count || 0) !== 0) throw new Error(`${table} 已有 ${count} 行——跑过的实验不许改配置`);
    }
    const before = JSON.parse(JSON.stringify(row.config || {}));
    const after = JSON.parse(JSON.stringify(row.config || {}));
    after.fourmemeWs = after.fourmemeWs || {};
    const fsf = JSON.parse(JSON.stringify((after.fourmemeWs.factorSellFilter) || {}));
    fsf.smartHold = Object.assign({}, fsf.smartHold || {}, { unwoundReleasePct: pct });
    // 引擎启动同款归一化预检（非法形状在这里就拒，不留到 182 起跑时 throw）
    const norm = normalizeFactorSellFilterConfig(fsf);
    if (norm.error) throw new Error(`factorSellFilter 配置非法：${norm.error}`);
    if (norm.normalized.smartHold.unwoundReleasePct !== pct || norm.normalized.smartHold.enabled !== true) throw new Error('归一化结果与预期不符');
    after.fourmemeWs.factorSellFilter = fsf;
    console.log(`实验 ${id} ${row.experiment_name}（${row.status}）`);
    console.log(`  写前 fourmemeWs.factorSellFilter = ${JSON.stringify((before.fourmemeWs || {}).factorSellFilter)}`);
    console.log(`  写后 fourmemeWs.factorSellFilter = ${JSON.stringify(fsf)}`);
    if (canon((before.fourmemeWs || {}).factorSellFilter) === canon(fsf)) {
        // 幂等：上一次运行已写入（例如回读断言因 jsonb 键序误报而中止后的续跑）
        console.log('  ✅ 已是目标配置（幂等，未重复写库）');
        process.exit(0);
    }
    if (dry) { console.log('  --dry：未写库'); process.exit(0); }
    const { error: e3 } = await db.from('experiments').update({ config: after }).eq('id', id);
    if (e3) throw new Error(`update: ${e3.message}`);
    const { data: back } = await db.from('experiments').select('config').eq('id', id).maybeSingle();
    const got = back.config;
    if (canon(got.fourmemeWs.factorSellFilter) !== canon(fsf)) throw new Error(`回读不符：${JSON.stringify(got.fourmemeWs.factorSellFilter)}`);
    for (const k of Object.keys(before)) {
        if (k === 'fourmemeWs') continue;
        if (JSON.stringify(before[k]) !== JSON.stringify(got[k])) throw new Error(`顶层键 ${k} 被改动`);
    }
    for (const k of Object.keys(before.fourmemeWs || {})) {
        if (k === 'factorSellFilter') continue;
        if (JSON.stringify(before.fourmemeWs[k]) !== JSON.stringify(got.fourmemeWs[k])) throw new Error(`fourmemeWs.${k} 被改动`);
    }
    if (canon((before.fourmemeWs || {}).factorSellFilter) === canon(got.fourmemeWs.factorSellFilter)) throw new Error('写前后相同（未生效）');
    console.log('  ✅ 已写入并回读断言通过：只多了 fourmemeWs.factorSellFilter.smartHold.unwoundReleasePct，其余配置逐键不变');
    process.exit(0);
})().catch((e) => { console.error('EXC', e.stack || e.message); process.exit(1); });
